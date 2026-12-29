import { probeWall } from '../core/Physics';
import { clamp, emptyCommand, rand, type PlayerCommand, type Vec2 } from '../core/types';
import type { World } from '../core/World';
import type { Stickman } from '../entities/Stickman';
import { CROUCH_COVER_HEIGHT, type CoverSpot, type GameMap, type NavEdge } from '../maps/MapBase';

type BotState = 'roam' | 'engage' | 'cover' | 'pursue';

interface BotProfile {
  skill: number; // 0.45..0.92
  aggression: number; // 0.35..0.85
  reactionBase: number; // seconds (0.16..0.34)
  headshotRate: number; // probability of aiming at head
  aimJitter: number; // base angular/pixel wobble
  strafeFreq: number;
}

/**
 * Human-like AI controller for a single bot stickman.
 * Produces a standard PlayerCommand each tick — identical to local or remote players.
 */
export class BotController {
  readonly id: number;
  private profile: BotProfile;

  private state: BotState = 'roam';
  private targetId = -1;
  private lastKnownPos: Vec2 | null = null;
  private lostSightT = 0;

  // Reaction & aiming state
  private reactionT = 0;
  private aimX = 0;
  private aimY = 0;
  private aimInit = false;
  private swayPhase = rand(0, Math.PI * 2);
  private aimHead = false;
  private aimDecisionT = 0;

  // Firing cadence
  private semiCd = 0;
  private burstT = 0;
  private burstPauseT = 0;
  private lastHp = 100;
  private hurtTimer = 0;

  // Navigation
  private path: number[] = [];
  private pathTargetNode = -1;
  private repathT = 0;
  private roamNode = -1;
  private roamWaitT = 0;
  private stuckT = 0;
  private lastPos: Vec2 = { x: 0, y: 0 };
  private jumpLockT = 0;

  // Combat movement / cover
  private strafeDir = Math.random() < 0.5 ? -1 : 1;
  private strafeT = rand(0.4, 1.2);
  private coverSpot: CoverSpot | null = null;
  private peekT = 0;
  private peeking = false;

  constructor(botId: number) {
    this.id = botId;
    const skill = rand(0.48, 0.9);
    this.profile = {
      skill,
      aggression: rand(0.35, 0.85),
      reactionBase: 0.34 - skill * 0.18, // ~0.18s..0.25s
      headshotRate: 0.14 + skill * 0.32,
      aimJitter: (1 - skill) * 28 + 5,
      strafeFreq: rand(0.55, 1.25),
    };
  }

  update(world: World, dt: number): PlayerCommand {
    const cmd = emptyCommand();
    const bot = world.get(this.id);
    if (!bot || !bot.alive) {
      this.resetTransient();
      return cmd;
    }

    const map = world.map;
    if (!this.aimInit) {
      this.aimX = bot.x + bot.facing * 200;
      this.aimY = bot.y - 38;
      this.lastPos = { x: bot.x, y: bot.y };
      this.lastHp = bot.hp;
      this.aimInit = true;
    }

    // Track damage taken so the bot reacts quickly when shot
    if (bot.hp < this.lastHp - 1) {
      this.hurtTimer = 1.6;
      if (bot.lastAttacker >= 0) {
        const attacker = world.get(bot.lastAttacker);
        if (attacker && attacker.alive && world.hostile(bot, attacker)) {
          if (this.targetId !== attacker.id) {
            this.targetId = attacker.id;
            this.reactionT = Math.min(this.reactionT, this.profile.reactionBase * 0.55);
          }
          this.lastKnownPos = { x: attacker.x, y: attacker.y - attacker.h * 0.5 };
          this.lostSightT = 0;
        }
      }
    }
    this.lastHp = bot.hp;

    // Tick timers
    this.swayPhase += dt * (2.6 + this.profile.skill * 1.4);
    this.reactionT = Math.max(0, this.reactionT - dt);
    this.semiCd = Math.max(0, this.semiCd - dt);
    this.burstT = Math.max(0, this.burstT - dt);
    this.burstPauseT = Math.max(0, this.burstPauseT - dt);
    this.hurtTimer = Math.max(0, this.hurtTimer - dt);
    this.repathT = Math.max(0, this.repathT - dt);
    this.roamWaitT = Math.max(0, this.roamWaitT - dt);
    this.jumpLockT = Math.max(0, this.jumpLockT - dt);
    this.aimDecisionT -= dt;

    // 1. Perception: find best visible enemy
    const { target, visible } = this.perceive(world, bot);

    // 2. State selection
    const dist = target ? Math.hypot(target.x - bot.x, target.y - bot.y) : Infinity;
    const lowHp = bot.hp < 52 || (this.hurtTimer > 0 && bot.hp < 75);
    const primaryEmpty = bot.weapons[0].ammo === 0 || bot.weapons[0].reloading;
    const secondaryReady = bot.weapons[1].ammo > 0 && !bot.weapons[1].reloading;

    if (visible && target) {
      this.lostSightT = 0;
      this.lastKnownPos = { x: target.x, y: target.y - target.h * 0.5 };
      if (lowHp || (primaryEmpty && !secondaryReady)) {
        const spot = this.findCover(map, bot, target);
        if (spot) {
          this.coverSpot = spot;
          this.state = 'cover';
        } else {
          this.state = 'engage';
        }
      } else {
        this.coverSpot = null;
        this.state = 'engage';
      }
    } else if (this.lastKnownPos && this.lostSightT < 3.2) {
      this.lostSightT += dt;
      this.coverSpot = null;
      this.state = 'pursue';
    } else {
      this.targetId = -1;
      this.lastKnownPos = null;
      this.coverSpot = null;
      this.state = 'roam';
    }

    // 3. Weapon management (secondary swap under pressure, melee, reload)
    this.manageWeapons(bot, visible ? target : null, dist, cmd);

    // 4. Movement & Navigation (CTF bots prioritize flag objectives while fighting along the way)
    const ctfGoal = world.mode === 'ctf' ? this.pickCtfObjective(world, bot) : null;
    if (ctfGoal && (bot.carryingFlag !== 0 || !visible || dist > 380)) {
      this.navigateTo(bot, map, ctfGoal.x, ctfGoal.y, dt, cmd);
    } else if (this.state === 'cover' && this.coverSpot && target) {
      this.moveCover(bot, map, this.coverSpot, target, dt, cmd);
    } else if (this.state === 'engage' && target) {
      this.moveEngage(bot, map, target, dist, dt, cmd);
    } else if (this.state === 'pursue' && this.lastKnownPos) {
      this.navigateTo(bot, map, this.lastKnownPos.x, this.lastKnownPos.y + 30, dt, cmd);
    } else {
      this.moveRoam(bot, map, dt, cmd);
    }

    // 5. Lava hazard safety override (never casually walk or fall into the pit)
    this.avoidLava(bot, map, cmd);

    // 6. Aiming & Firing
    this.updateAimAndFire(world, bot, visible ? target : null, dist, dt, cmd);

    // Track stuck state
    const moved = Math.hypot(bot.x - this.lastPos.x, bot.y - this.lastPos.y);
    if (moved < 18 * dt && (Math.abs(cmd.moveX) > 0.2 || cmd.up)) {
      this.stuckT += dt;
      if (this.stuckT > 0.65) {
        this.unstuck(bot, map, cmd);
      }
    } else {
      this.stuckT = 0;
    }
    this.lastPos.x = bot.x;
    this.lastPos.y = bot.y;

    return cmd;
  }

  private resetTransient(): void {
    this.targetId = -1;
    this.lastKnownPos = null;
    this.lostSightT = 0;
    this.path = [];
    this.coverSpot = null;
    this.aimInit = false;
    this.stuckT = 0;
    this.hurtTimer = 0;
  }

  // ============================================================== perception
  private perceive(world: World, bot: Stickman): { target: Stickman | null; visible: boolean } {
    const sh = bot.shoulder();
    let best: Stickman | null = null;
    let bestScore = Infinity;

    for (const other of world.players) {
      if (!other.alive || !world.hostile(bot, other)) continue;
      const aimPt = other.center();
      const d = Math.hypot(aimPt.x - sh.x, aimPt.y - sh.y);
      if (d > 1450) continue;

      const los = world.lineOfSight(sh.x, sh.y, aimPt.x, aimPt.y);
      if (!los) continue;

      // Slight preference for enemies in front and for current target (reduces target flickering)
      const inFront = Math.sign(aimPt.x - bot.x) === bot.facing;
      let score = d;
      if (!inFront) score += 260;
      if (other.id === this.targetId) score -= 220;
      if (other.hp < 40) score -= 120;

      if (score < bestScore) {
        bestScore = score;
        best = other;
      }
    }

    if (best) {
      if (best.id !== this.targetId) {
        const behind = Math.sign(best.x - bot.x) !== bot.facing;
        // Bot-vs-bot pacing balance: slightly longer reaction when fighting another bot
        const botVsBotDelay = best.isBot ? 0.18 : 0;
        this.targetId = best.id;
        this.reactionT = this.profile.reactionBase * (behind ? 1.35 : 1.0) + botVsBotDelay + rand(-0.04, 0.08);
      }
      return { target: best, visible: true };
    }

    const prev = this.targetId >= 0 ? world.get(this.targetId) : undefined;
    if (prev && prev.alive) return { target: prev, visible: false };
    return { target: null, visible: false };
  }

  // =========================================================== weapon logic
  private manageWeapons(bot: Stickman, visibleTarget: Stickman | null, dist: number, cmd: PlayerCommand): void {
    const primary = bot.weapons[0];
    const secondary = bot.weapons[1];
    const current = bot.weapon;

    if (bot.gunGame) {
      // Final knife tier: stay strictly on knife!
      if (!bot.hasPrimary) {
        if (bot.slot !== 2) cmd.switchSlot = 2;
        return;
      }
      // On firearm tiers: stick to tier firearm (opportunistic melee only if enemy is right in face & low HP)
      if (visibleTarget && dist < 46 && visibleTarget.hp <= 55 && bot.slot !== 2) {
        cmd.switchSlot = 2;
        return;
      }
      if (bot.slot !== 0 && (!visibleTarget || dist > 78)) {
        cmd.switchSlot = 0;
        return;
      }
      if (!visibleTarget && !current.isMelee && current.ammo < current.def.mag * 0.5 && current.canReload()) {
        cmd.reload = true;
      }
      return;
    }

    // If holding a depleted non-reloadable Power Weapon, switch cleanly to Secondary or Knife
    if (bot.slot === 0 && primary.def.powerWeapon && primary.ammo <= 0) {
      cmd.switchSlot = secondary.ammo > 0 || secondary.reserve > 0 ? 1 : 2;
      return;
    }

    if (visibleTarget) {
      // Very close range melee opportunity when primary is dry or enemy is hurt
      if (dist < 56 && (primary.ammo === 0 || visibleTarget.hp <= 55) && bot.slot !== 2) {
        cmd.switchSlot = 2;
        return;
      }
      // Under pressure: primary empty/reloading -> swap to secondary if it has rounds
      if (bot.slot === 0 && (primary.ammo === 0 || primary.reloading) && secondary.ammo > 0 && dist < 620) {
        cmd.switchSlot = 1;
        return;
      }
      // If holding knife but enemy backed away, switch back to a gun
      if (bot.slot === 2 && dist > 95) {
        cmd.switchSlot = primary.ammo > 0 ? 0 : secondary.ammo > 0 ? 1 : 0;
        return;
      }
      // If secondary ran dry and primary has ammo, switch back
      if (bot.slot === 1 && secondary.ammo === 0 && primary.ammo > 0) {
        cmd.switchSlot = 0;
        return;
      }
    } else {
      // Out of combat: prefer primary and top off magazines
      if (bot.slot !== 0 && (primary.ammo > 0 || primary.reserve > 0)) {
        cmd.switchSlot = 0;
        return;
      }
      if (!current.isMelee && current.ammo < current.def.mag * 0.55 && current.canReload()) {
        cmd.reload = true;
      }
    }
  }

  private pickCtfObjective(world: World, bot: Stickman): Vec2 | null {
    if (world.flags.length < 2 || bot.team === 0) return null;
    const ownFlag = world.flags.find((f) => f.team === bot.team);
    const enemyFlag = world.flags.find((f) => f.team !== bot.team);
    if (!ownFlag || !enemyFlag) return null;

    // 1. Carrying enemy flag -> sprint home to score!
    if (bot.carryingFlag !== 0) {
      return { x: ownFlag.homeX, y: ownFlag.homeY };
    }
    // 2. Own flag dropped away from base -> rush to return it
    if (!ownFlag.atBase && ownFlag.carrierId < 0) {
      return { x: ownFlag.x, y: ownFlag.y };
    }
    // 3. Own flag stolen by enemy -> chase & eliminate the carrier
    if (ownFlag.carrierId >= 0) {
      const carrier = world.get(ownFlag.carrierId);
      if (carrier && carrier.alive) {
        return { x: carrier.x, y: carrier.y };
      }
    }
    // 4. Teammate carrying enemy flag -> escort them back to base
    if (enemyFlag.carrierId >= 0) {
      const mate = world.get(enemyFlag.carrierId);
      if (mate && mate.alive && mate.id !== bot.id) {
        return { x: mate.x + (bot.id % 2 === 0 ? 75 : -75), y: mate.y };
      }
    }
    // 5. Default -> push to enemy flag to steal it!
    return { x: enemyFlag.x, y: enemyFlag.y };
  }

  // ============================================================ combat move
  private preferredRange(bot: Stickman): [number, number] {
    if (bot.weapon.def.id === 'flamer') return [80, 480];
    if (bot.weapon.def.id === 'gl') return [220, 560];
    if (bot.weapon.def.id === 'rpg') return [280, 740];
    if (bot.gunGame) {
      const k = bot.weapon.def.kind;
      if (k === 'knife') return [0, 42];
      if (k === 'sniper') return [440, 880];
      if (k === 'shotgun') return [70, 220];
      if (k === 'smg' || k === 'pistol') return [130, 340];
      return [220, 480];
    }
    switch (bot.kit.id) {
      case 'sniper':
        return [480, 920];
      case 'marksman':
        return [340, 720];
      case 'heavy':
        return [210, 480];
      case 'breacher':
        return [90, 260];
      case 'flanker':
      case 'recon':
        return [160, 380];
      default:
        return [240, 520];
    }
  }

  private moveEngage(bot: Stickman, map: GameMap, target: Stickman, dist: number, dt: number, cmd: PlayerCommand): void {
    const [minR, maxR] = this.preferredRange(bot);
    const dx = target.x - bot.x;
    const dy = target.y - bot.y;

    // Evasive dodge roll when under fire
    if (this.hurtTimer > 1.15 && bot.rollCd <= 0 && bot.grounded && !bot.onLadder && bot.onWall === 0) {
      const rollDir = dist < 240 ? -Math.sign(dx || 1) : this.strafeDir;
      if (this.isSafeStep(map, bot.x + rollDir * 110, bot.y)) {
        cmd.moveX = rollDir;
        cmd.roll = true;
        return;
      }
    }

    // If enemy is far away or on a different elevation and outside preferred range, navigate
    if (dist > maxR + 140 || (Math.abs(dy) > 190 && dist > maxR)) {
      this.navigateTo(bot, map, target.x, target.y, dt, cmd);
      return;
    }

    // Strafe / range control on current platform
    this.strafeT -= dt;
    if (this.strafeT <= 0) {
      this.strafeT = rand(0.35, 1.0) / this.profile.strafeFreq;
      this.strafeDir = Math.random() < 0.5 ? -1 : 1;
    }

    let desiredX = 0;
    if (dist < minR) {
      desiredX = -Math.sign(dx || 1); // back up
    } else if (dist > maxR) {
      desiredX = Math.sign(dx || 1); // close in
    } else if (bot.kit.id === 'sniper' && bot.grounded && this.hurtTimer <= 0) {
      // Snipers crouch to tighten spread when not actively taking hits
      cmd.down = true;
      desiredX = 0;
    } else {
      desiredX = this.strafeDir;
    }

    // Don't strafe off a ledge into the lava pit
    if (desiredX !== 0 && bot.grounded && !this.isSafeStep(map, bot.x + desiredX * 48, bot.y)) {
      this.strafeDir = -desiredX;
      desiredX = this.isSafeStep(map, bot.x + this.strafeDir * 48, bot.y) ? this.strafeDir : 0;
    }
    cmd.moveX = desiredX;

    // Occasional combat jump (flanker/breacher) or jumping over crates while strafing
    if (desiredX !== 0 && bot.grounded) {
      const blocked = probeWall(bot, desiredX, map.solids, false, 8, 2);
      if (blocked && blocked.kind === 'crate') {
        cmd.jump = true;
        cmd.jumpHeld = true;
      } else if (bot.kit.id === 'flanker' && Math.random() < dt * 0.7 && dist < 350) {
        cmd.jump = true;
        cmd.jumpHeld = true;
      }
    }
  }

  private findCover(map: GameMap, bot: Stickman, threat: Stickman): CoverSpot | null {
    let best: CoverSpot | null = null;
    let bestScore = Infinity;
    for (const c of map.cover) {
      if ((c.height ?? CROUCH_COVER_HEIGHT) > CROUCH_COVER_HEIGHT + 2) continue;
      if (Math.abs(c.y - bot.y) > 28) continue;
      if (!map.sameSurface(bot.x, c.x, c.y)) continue;
      // Crate must be on the side facing the threat
      const threatDir = Math.sign(threat.x - c.x);
      if (threatDir !== 0 && threatDir !== c.side) continue;
      const d = Math.abs(c.x - bot.x);
      if (d > 300) continue;
      if (d < bestScore) {
        bestScore = d;
        best = c;
      }
    }
    return best;
  }

  private moveCover(bot: Stickman, map: GameMap, spot: CoverSpot, threat: Stickman, dt: number, cmd: PlayerCommand): void {
    const dx = spot.x - bot.x;
    if (Math.abs(dx) > 12) {
      const dir = Math.sign(dx);
      if (bot.grounded && !this.isSafeStep(map, bot.x + dir * 36, bot.y)) {
        cmd.moveX = 0;
        return;
      }
      cmd.moveX = dir;
      // Roll into cover if hurt and far enough (only if full roll destination stays on safe ground)
      if (this.hurtTimer > 0.8 && Math.abs(dx) > 75 && bot.rollCd <= 0 && bot.grounded && this.isSafeStep(map, bot.x + dir * 120, bot.y)) {
        cmd.roll = true;
      }
      // Jump over intermediate crate if needed
      const blocked = probeWall(bot, dir, map.solids, false, 8, 2);
      if (blocked && blocked.kind === 'crate' && bot.grounded) {
        cmd.jump = true;
        cmd.jumpHeld = true;
      }
      return;
    }

    // At cover spot: crouch to heal/reload, peek periodically if healthy enough
    this.peekT -= dt;
    const mustHide = bot.weapon.reloading || bot.hp < 45;
    if (mustHide) {
      this.peeking = false;
      this.peekT = rand(0.4, 0.8);
    } else if (this.peekT <= 0) {
      this.peeking = !this.peeking;
      this.peekT = this.peeking ? rand(0.55, 1.05) : rand(0.45, 0.9);
    }

    if (!this.peeking) {
      cmd.down = true;
    } else {
      // Stand and peek slightly toward threat
      cmd.down = false;
      if (Math.abs(threat.x - bot.x) > 40 && bot.weapon.canReload() && bot.weapon.ammo === 0) {
        cmd.reload = true;
      }
    }
  }

  // ============================================================== navigation
  private moveRoam(bot: Stickman, map: GameMap, dt: number, cmd: PlayerCommand): void {
    if (this.roamNode < 0 || this.roamNode >= map.nodes.length) {
      this.pickRoamNode(bot, map);
    }
    const target = map.nodes[this.roamNode];
    const dist = Math.hypot(target.x - bot.x, target.y - bot.y);
    if (dist < 42) {
      if (this.roamWaitT <= 0) {
        this.roamWaitT = rand(0.25, 0.9);
        this.pickRoamNode(bot, map);
      }
      return;
    }
    this.navigateTo(bot, map, target.x, target.y, dt, cmd);
  }

  private pickRoamNode(bot: Stickman, map: GameMap): void {
    // Snipers prefer upper platforms (y <= 500); others roam across all levels
    const candidates = map.nodes.filter((n) => {
      if (Math.hypot(n.x - bot.x, n.y - bot.y) < 180) return false;
      if (bot.kit.id === 'sniper') return n.y <= 520 || Math.random() < 0.25;
      return true;
    });
    const list = candidates.length > 0 ? candidates : map.nodes;
    this.roamNode = list[Math.floor(Math.random() * list.length)].id;
    this.path = [];
  }

  private navigateTo(bot: Stickman, map: GameMap, tx: number, ty: number, _dt: number, cmd: PlayerCommand): void {
    // Direct walk if on the same continuous surface
    if (Math.abs(ty - bot.y) < 28 && map.sameSurface(bot.x, tx, bot.y)) {
      const dx = tx - bot.x;
      if (Math.abs(dx) > 14) {
        const dir = Math.sign(dx);
        cmd.moveX = dir;
        const blocked = probeWall(bot, dir, map.solids, false, 8, 2);
        if (blocked && blocked.kind === 'crate' && bot.grounded) {
          cmd.jump = true;
          cmd.jumpHeld = true;
        }
      }
      return;
    }

    const goalNode = map.nearestNode(tx, ty);
    if (this.repathT <= 0 || this.pathTargetNode !== goalNode || this.path.length === 0) {
      const startNode = map.nearestNode(bot.x, bot.y);
      this.path = map.findPath(startNode, goalNode);
      if (this.path.length === 0 && startNode !== goalNode) {
        this.path = [goalNode];
      }
      this.pathTargetNode = goalNode;
      this.repathT = 0.75;
    }

    // Advance waypoints when reached
    while (this.path.length > 0) {
      const wp = map.nodes[this.path[0]];
      const d = Math.hypot(wp.x - bot.x, wp.y - bot.y);
      if (d < 34) {
        this.path.shift();
      } else {
        break;
      }
    }

    if (this.path.length === 0) {
      // Final nudge toward goal (never step off a ledge over lava)
      if (Math.abs(tx - bot.x) > 16) {
        const dir = Math.sign(tx - bot.x);
        if (!bot.grounded || this.isSafeStep(map, bot.x + dir * 36, bot.y)) {
          cmd.moveX = dir;
        }
      }
      return;
    }

    const curNodeId = map.nearestNode(bot.x, bot.y);
    const nextNodeId = this.path[0];
    const next = map.nodes[nextNodeId];
    const edge: NavEdge | undefined = map.edgeBetween(curNodeId, nextNodeId);

    this.followEdge(bot, map, next, edge, cmd);
  }

  private followEdge(bot: Stickman, map: GameMap, next: Vec2, edge: NavEdge | undefined, cmd: PlayerCommand): void {
    const dx = next.x - bot.x;
    const dy = next.y - bot.y;
    const type = edge?.type ?? (dy < -70 ? 'jump' : dy > 70 ? 'drop' : 'walk');

    if (type === 'ladder') {
      // Align with ladder horizontally first, then climb straight up/down
      if (Math.abs(dx) > 12 && !bot.onLadder) {
        cmd.moveX = Math.sign(dx);
      } else {
        cmd.moveX = 0;
        if (dy < -8) cmd.up = true;
        else if (dy > 8) cmd.down = true;
      }
      return;
    }

    if (type === 'climb') {
      // Climbable outer walls are at x < 100 (left wall, dir = -1) or x > map.width - 100 (right wall, dir = +1)
      const wallDir = next.x < map.width / 2 ? -1 : 1;
      if (bot.onWall === wallDir) {
        cmd.moveX = wallDir;
        cmd.up = true;
      } else if (Math.abs(dx) > 18) {
        cmd.moveX = Math.sign(dx);
      } else {
        // Press into wall and jump to latch on
        cmd.moveX = wallDir;
        cmd.up = true;
        if (bot.grounded && this.jumpLockT <= 0) {
          cmd.jump = true;
          cmd.jumpHeld = true;
          this.jumpLockT = 0.2;
        }
      }
      return;
    }

    if (type === 'drop') {
      if (Math.abs(dx) > 22) {
        const dir = Math.sign(dx);
        if (!bot.grounded || this.isSafeStep(map, bot.x + dir * 34, bot.y)) {
          cmd.moveX = dir;
        }
      } else if (bot.grounded && bot.ground?.oneWay) {
        cmd.down = true;
        cmd.jump = true;
      } else {
        const dir = Math.sign(dx || (bot.x < map.width / 2 ? 1 : -1));
        if (!bot.grounded || !this.isAboveLavaGap(map, bot.x + dir * 32, bot.y)) {
          cmd.moveX = dir;
        }
      }
      return;
    }

    if (type === 'jump') {
      const dir = Math.sign(dx || 1);
      cmd.moveX = dir;
      if (bot.grounded && this.jumpLockT <= 0) {
        // Take off right near the lip (NOT 260 px back, which drops short into the lava pit!)
        const nearGap = !this.isSafeStep(map, bot.x + dir * 52, bot.y);
        if (nearGap || dy < -36) {
          cmd.jump = true;
          cmd.jumpHeld = true;
          this.jumpLockT = 0.18;
        }
      } else if (!bot.grounded) {
        cmd.jumpHeld = bot.vy < 0;
        // Double-jump at apex or when falling below destination
        if (bot.jumpsUsed < 2 && bot.vy > -60 && (bot.y > next.y - 20 || Math.abs(dx) > 80)) {
          cmd.jump = true;
          cmd.jumpHeld = true;
        }
      }
      return;
    }

    // Default: walk (never casually step off a ledge over lava)
    if (Math.abs(dx) > 10) {
      const dir = Math.sign(dx);
      if (bot.grounded && this.isAboveLavaGap(map, bot.x + dir * 38, bot.y)) {
        cmd.moveX = 0;
        return;
      }
      cmd.moveX = dir;
      if (bot.grounded) {
        const blocked = probeWall(bot, dir, map.solids, false, 8, 2);
        if (blocked && blocked.kind === 'crate') {
          cmd.jump = true;
          cmd.jumpHeld = true;
        }
      }
    }
  }

  private isSafeStep(map: GameMap, x: number, y: number): boolean {
    if (x < 52 || x > map.width - 52) return false;
    return map.sameSurface(x - 4, x + 4, y);
  }

  /** True when `(x, y)` sits horizontally inside the lava hazard band with no ground surface immediately underneath. */
  private isAboveLavaGap(map: GameMap, x: number, y: number): boolean {
    if (!map.hasLava) return false;
    const lv = map.lava;
    if (x <= lv.x - 16 || x >= lv.x + lv.w + 16) return false;
    return !map.sameSurface(x - 4, x + 4, y);
  }

  /** True when there is any walkable solid platform/ground directly below `(x, y)` above the lava surface. */
  private hasSurfaceBelow(map: GameMap, x: number, y: number): boolean {
    const lavaY = map.hasLava ? map.lava.y : map.height;
    for (const s of map.solids) {
      if (s.kind === 'crate' || s.kind === 'pillar' || s.kind === 'wall' || s.kind === 'ceiling') continue;
      if (s.y >= y - 6 && s.y < lavaY - 20 && x >= s.x + 6 && x <= s.x + s.w - 6) {
        return true;
      }
    }
    return false;
  }

  /** Returns the nearest safe platform/ground edge X coordinate derived directly from `map.solids` (zero hardcoded coords). */
  private nearestSafeLedgeX(map: GameMap, x: number, y: number): number {
    const lavaY = map.hasLava ? map.lava.y : map.height;
    let bestX = x < map.width / 2 ? 120 : map.width - 120;
    let bestScore = Infinity;
    for (const s of map.solids) {
      if (s.kind === 'crate' || s.kind === 'pillar' || s.kind === 'wall' || s.kind === 'ceiling') continue;
      if (s.y >= lavaY - 40) continue;
      // Only consider surfaces reachable vertically (above or slightly below the bot)
      if (s.y < y - 220) continue;
      const clampedX = clamp(x, s.x + 28, s.x + s.w - 28);
      const dx = Math.abs(clampedX - x);
      const dyPenalty = Math.max(0, y - s.y) * 1.4;
      const score = dx + dyPenalty;
      if (score < bestScore) {
        bestScore = score;
        bestX = clampedX;
      }
    }
    return bestX;
  }

  private avoidLava(bot: Stickman, map: GameMap, cmd: PlayerCommand): void {
    if (!map.hasLava) return;
    const lv = map.lava;
    const overLavaX = bot.x > lv.x - 16 && bot.x < lv.x + lv.w + 16;

    // 1. Forward lava-gap protection while grounded:
    //    Prevent accidental walks, strafes, momentum overshoots, or dodge rolls into the pit.
    //    Allow an intentional jump takeoff right at the lip (`cmd.jump === true`).
    if (bot.grounded) {
      const moveDir = cmd.moveX !== 0 ? Math.sign(cmd.moveX) : Math.abs(bot.vx) > 90 ? Math.sign(bot.vx) : 0;
      if (moveDir !== 0) {
        const aheadX = bot.x + moveDir * (cmd.roll ? 120 : 44);
        if (this.isAboveLavaGap(map, aheadX, bot.y)) {
          if (cmd.roll) {
            cmd.roll = false;
            cmd.moveX = 0;
          } else if (!cmd.jump) {
            // Gently step back away from the lip if right on top of it
            cmd.moveX = Math.abs(bot.vx) > 120 || this.isAboveLavaGap(map, bot.x + moveDir * 22, bot.y) ? -moveDir : 0;
          }
        }
      }
      return;
    }

    // 2. Airborne over the lava gap with no safe floor directly below (works from ANY height, not just y > 1005!)
    if (!bot.onLadder && overLavaX && !this.hasSurfaceBelow(map, bot.x, bot.y)) {
      const safeX = this.nearestSafeLedgeX(map, bot.x, bot.y);
      const steer = Math.sign(safeX - bot.x);
      if (steer !== 0) cmd.moveX = steer;

      // Cancel drop-through if falling toward lava
      if (cmd.down && bot.y > 720) cmd.down = false;

      // Fire upward jump / double-jump proactively when descending toward pit level or already below deck
      const fallingTowardPit = bot.y > 900 && bot.vy > 40;
      const belowDeck = bot.y > 985;
      if ((fallingTowardPit || belowDeck) && bot.jumpsUsed < 2) {
        cmd.jump = true;
        cmd.jumpHeld = true;
      } else if (bot.vy < 0) {
        cmd.jumpHeld = true;
      }
    }
  }

  private unstuck(bot: Stickman, map: GameMap, cmd: PlayerCommand): void {
    this.stuckT = 0;
    if (bot.onWall !== 0) {
      const away = -bot.onWall;
      if (!this.isAboveLavaGap(map, bot.x + away * 60, bot.y)) {
        cmd.jump = true;
        cmd.jumpHeld = true;
        cmd.moveX = away;
      } else {
        cmd.up = true;
      }
    } else if (bot.grounded && !this.isAboveLavaGap(map, bot.x + bot.facing * 44, bot.y)) {
      cmd.jump = true;
      cmd.jumpHeld = true;
    }
    this.path = [];
    this.repathT = 0;
    if (this.state === 'roam') this.pickRoamNode(bot, map);
  }

  // ========================================================== aiming & fire
  private updateAimAndFire(
    world: World,
    bot: Stickman,
    target: Stickman | null,
    dist: number,
    dt: number,
    cmd: PlayerCommand,
  ): void {
    let goalX = bot.x + (cmd.moveX || bot.facing) * 240;
    let goalY = bot.y - 38;

    if (target) {
      if (this.aimDecisionT <= 0) {
        this.aimDecisionT = rand(0.35, 0.85);
        const weaponHeadBonus = bot.weapon.def.id === 'sniper' || bot.weapon.def.id === 'revolver' ? 0.25 : 0;
        this.aimHead = Math.random() < this.profile.headshotRate + weaponHeadBonus;
      }

      // Lead fast-moving targets slightly based on projectile speed
      const projSpeed = bot.weapon.def.speed || 2500;
      const leadT = clamp((dist / projSpeed) * (0.45 + this.profile.skill * 0.45), 0, 0.22);
      const hd = target.head();
      const baseX = (this.aimHead && hd ? hd.x : target.x) + target.vx * leadT;
      const baseY = (this.aimHead && hd ? hd.y : target.y - target.h * 0.58) + target.vy * leadT * 0.4;

      // Human imperfection: organic wobble that grows slightly with distance
      // Slightly wider spray specifically against other bots for healthier round pacing
      const distScale = clamp(dist / 420, 0.4, 2.1);
      const bvbMult = target.isBot ? 1.48 : 1;
      const jitter = this.profile.aimJitter * distScale * bvbMult * (bot.crouching ? 0.65 : 1);
      goalX = baseX + Math.sin(this.swayPhase * 1.3) * jitter;
      goalY = baseY + Math.cos(this.swayPhase * 1.9 + 1.1) * jitter * 0.85;
    } else if (this.lastKnownPos) {
      goalX = this.lastKnownPos.x;
      goalY = this.lastKnownPos.y;
    }

    // Smooth human tracking speed (no instant aimbot snapping)
    const trackRate = target ? 6 + this.profile.skill * 9 : 5;
    const k = 1 - Math.exp(-dt * trackRate);
    this.aimX += (goalX - this.aimX) * k;
    this.aimY += (goalY - this.aimY) * k;
    cmd.aimX = this.aimX;
    cmd.aimY = this.aimY;

    // Decide whether to pull the trigger
    if (!target || this.reactionT > 0) return;
    if (this.state === 'cover' && !this.peeking) return;
    if (bot.rolling) return;

    const sh = bot.shoulder();
    const desiredAng = Math.atan2(target.center().y - sh.y, target.center().x - sh.x);
    const curAng = Math.atan2(this.aimY - sh.y, this.aimX - sh.x);
    let angErr = Math.abs(desiredAng - curAng);
    if (angErr > Math.PI) angErr = Math.PI * 2 - angErr;

    const w = bot.weapon;
    const def = w.def;

    // Melee slash when in range
    if (w.isMelee) {
      if (dist <= def.range + 6) {
        cmd.fire = true;
        cmd.firePressed = true;
      }
      return;
    }

    // Don't shoot outside effective range
    if (dist > def.range * 0.92) return;
    if (def.kind === 'shotgun' && dist > 480) return;

    // Check line of sight from shoulder to target so bots don't shoot into their own crate
    const targetPt = target.center();
    if (!world.lineOfSight(sh.x, sh.y, targetPt.x, targetPt.y)) return;

    const tolerance = def.id === 'sniper' ? 0.085 : def.kind === 'shotgun' ? 0.24 : 0.17;
    if (angErr > tolerance) return;

    if (def.auto) {
      // Burst fire at longer range (or bot-vs-bot), full-auto up close
      if (dist > 460 || (target.isBot && dist > 260)) {
        if (this.burstPauseT > 0) return;
        if (this.burstT <= 0) {
          this.burstT = rand(0.2, 0.42);
        }
        cmd.fire = true;
        cmd.firePressed = true;
        if (this.burstT <= dt * 1.5) {
          this.burstPauseT = rand(target.isBot ? 0.28 : 0.16, target.isBot ? 0.48 : 0.3);
        }
      } else {
        cmd.fire = true;
        cmd.firePressed = true;
      }
    } else if (this.semiCd <= 0) {
      cmd.fire = true;
      cmd.firePressed = true;
      // Slightly human-paced cadence on semi-auto / bolt-action
      const extra = def.id === 'sniper' ? rand(0.08, 0.25) : rand(0.04, 0.14);
      const bvbExtra = target.isBot ? 0.12 : 0;
      this.semiCd = def.interval + extra * (1.2 - this.profile.skill * 0.6) + bvbExtra;
    }
  }
}
