import { probeWall, segCircle, segRect } from '../core/Physics';
import { clamp, emptyCommand, rand, type BotDifficulty, type PlayerCommand, type Vec2 } from '../core/types';
import type { World } from '../core/World';
import type { Stickman } from '../entities/Stickman';
import { isPowerWeapon } from '../entities/Weapon';
import { GRENADE_THROW_SPEED, getAirdropBalloonPos } from '../entities/WorldObjects';
import { CROUCH_COVER_HEIGHT, type CoverSpot, type GameMap, type NavEdge } from '../maps/MapBase';

export type BotPersonality =
  | 'aggressive'
  | 'camper'
  | 'strategic'
  | 'crazy'
  | 'scavenger'
  | 'demolition'
  | 'shadow';

export const BOT_PERSONALITIES: BotPersonality[] = [
  'aggressive',
  'camper',
  'strategic',
  'crazy',
  'scavenger',
  'demolition',
  'shadow',
];

export function createShuffledPersonalities(): BotPersonality[] {
  const arr = [...BOT_PERSONALITIES];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    const tmp = arr[i];
    arr[i] = arr[j];
    arr[j] = tmp;
  }
  return arr;
}

export interface DifficultyTuning {
  reactionMin: number;
  reactionMax: number;
  trackRateMin: number;
  trackRateMax: number;
  jitterMin: number;
  jitterMax: number;
  headshotMin: number;
  headshotMax: number;
  burstMin: number;
  burstMax: number;
  burstPauseMin: number;
  burstPauseMax: number;
  semiExtraMin: number;
  semiExtraMax: number;
  mistakeRate: number;
  nadeAngleErr: number;
  rollChance: number;
}

export const BOT_DIFFICULTY_TUNING: Record<BotDifficulty, DifficultyTuning> = {
  easy: {
    reactionMin: 0.34,
    reactionMax: 0.48,
    trackRateMin: 4.5,
    trackRateMax: 6.2,
    jitterMin: 30,
    jitterMax: 44,
    headshotMin: 0.08,
    headshotMax: 0.14,
    burstMin: 0.18,
    burstMax: 0.32,
    burstPauseMin: 0.34,
    burstPauseMax: 0.56,
    semiExtraMin: 0.16,
    semiExtraMax: 0.3,
    mistakeRate: 0.3,
    nadeAngleErr: 0.14,
    rollChance: 0.45,
  },
  normal: {
    reactionMin: 0.22,
    reactionMax: 0.34,
    trackRateMin: 6.8,
    trackRateMax: 9.2,
    jitterMin: 18,
    jitterMax: 28,
    headshotMin: 0.16,
    headshotMax: 0.24,
    burstMin: 0.22,
    burstMax: 0.4,
    burstPauseMin: 0.22,
    burstPauseMax: 0.38,
    semiExtraMin: 0.08,
    semiExtraMax: 0.18,
    mistakeRate: 0.16,
    nadeAngleErr: 0.07,
    rollChance: 0.72,
  },
  hard: {
    reactionMin: 0.13,
    reactionMax: 0.21,
    trackRateMin: 10.5,
    trackRateMax: 13.8,
    jitterMin: 8,
    jitterMax: 15,
    headshotMin: 0.28,
    headshotMax: 0.38,
    burstMin: 0.24,
    burstMax: 0.44,
    burstPauseMin: 0.12,
    burstPauseMax: 0.24,
    semiExtraMin: 0.03,
    semiExtraMax: 0.09,
    mistakeRate: 0.06,
    nadeAngleErr: 0.03,
    rollChance: 0.92,
  },
};

type BotState = 'roam' | 'engage' | 'cover' | 'pursue' | 'loot';

interface BotProfile {
  skill: number; // 0..1 normalized within tier
  reactionBase: number;
  trackRate: number;
  headshotRate: number;
  aimJitter: number;
  strafeFreq: number;
  mistakeRate: number;
}

/**
 * Human-like AI controller for a single bot stickman.
 * Supports 3 difficulty tiers, 7 distinct personalities, active multi-mode objectives,
 * 36px crouch-peeking, dodge rolls, 1-bounce grenades, tactical smoke, knife throws,
 * and crate/airdrop hunting (strictly disabled in Gun Game).
 */
export class BotController {
  readonly id: number;
  readonly difficulty: BotDifficulty;
  readonly personality: BotPersonality;
  private tuning: DifficultyTuning;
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
  private overflickX = 0;
  private overflickY = 0;

  // Firing & utility cooldowns
  private semiCd = 0;
  private burstT = 0;
  private burstPauseT = 0;
  private lastHp = 100;
  private hurtTimer = 0;
  private delayedRollT = -1;
  private delayedRollDir = 1;
  private grenadeCd = rand(2.5, 6.0);
  private smokeCd = rand(3.5, 7.5);
  private knifeCd = rand(4.0, 8.0);
  private pendingSmokeT = 0;
  private pendingSmokeAim: Vec2 | null = null;
  private pendingKnifeT = 0;
  private pendingFragAim: Vec2 | null = null;
  private jetBurstT = 0;
  private jetBurstCd = rand(1.5, 4.0);
  private turretHoldT = 0;
  private turretDeployRetryCd = 0;

  // Navigation & anti-freeze watchdog
  private path: number[] = [];
  private pathTargetNode = -1;
  private repathT = 0;
  private roamNode = -1;
  private campHoldT = 0;
  private idleT = 0;
  private lastPos: Vec2 = { x: 0, y: 0 };
  private jumpLockT = 0;

  // Combat movement / cover
  private strafeDir = Math.random() < 0.5 ? -1 : 1;
  private strafeT = rand(0.4, 1.1);
  private coverSpot: CoverSpot | null = null;
  private peekT = 0;
  private peeking = false;
  private wrongPeekSide = false;

  // Non-combat crate/balloon target (strictly unused in Gun Game)
  private worldShootTarget: { x: number; y: number; kind: 'balloon' | 'airdrop' | 'crate' } | null = null;

  constructor(botId: number, difficulty: BotDifficulty = 'normal', personality?: BotPersonality) {
    this.id = botId;
    this.difficulty = difficulty;
    this.personality = personality ?? BOT_PERSONALITIES[Math.floor(Math.random() * BOT_PERSONALITIES.length)];
    const t = BOT_DIFFICULTY_TUNING[difficulty];
    this.tuning = t;
    const skill = rand(0.2, 0.85);
    this.profile = {
      skill,
      reactionBase: t.reactionMax - skill * (t.reactionMax - t.reactionMin),
      trackRate: t.trackRateMin + skill * (t.trackRateMax - t.trackRateMin),
      headshotRate: t.headshotMin + skill * (t.headshotMax - t.headshotMin),
      aimJitter: t.jitterMax - skill * (t.jitterMax - t.jitterMin),
      strafeFreq:
        this.personality === 'crazy' || this.personality === 'aggressive'
          ? rand(1.05, 1.45)
          : this.personality === 'camper'
            ? rand(0.5, 0.8)
            : rand(0.75, 1.15),
      mistakeRate: t.mistakeRate,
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
    const isGunGame = world.mode === 'gungame';
    if (!this.aimInit) {
      this.aimX = bot.x + bot.facing * 200;
      this.aimY = bot.y - 38;
      this.lastPos = { x: bot.x, y: bot.y };
      this.lastHp = bot.hp;
      this.aimInit = true;
    }

    // Track damage taken so the bot reacts quickly when shot
    if (bot.hp < this.lastHp - 1) {
      this.hurtTimer = 1.65;
      if (bot.lastAttacker >= 0) {
        const attacker = world.get(bot.lastAttacker);
        if (attacker && attacker.alive && world.hostile(bot, attacker)) {
          if (this.targetId !== attacker.id) {
            this.targetId = attacker.id;
            this.reactionT = Math.min(this.reactionT, this.profile.reactionBase * 0.65);
          }
          this.lastKnownPos = { x: attacker.x, y: attacker.y - attacker.h * 0.5 };
          this.lostSightT = 0;
        }
      }
    }
    this.lastHp = bot.hp;

    // Tick timers
    this.swayPhase += dt * (2.5 + this.profile.skill * 1.4);
    this.reactionT = Math.max(0, this.reactionT - dt);
    this.semiCd = Math.max(0, this.semiCd - dt);
    this.burstT = Math.max(0, this.burstT - dt);
    this.burstPauseT = Math.max(0, this.burstPauseT - dt);
    this.hurtTimer = Math.max(0, this.hurtTimer - dt);
    this.repathT = Math.max(0, this.repathT - dt);
    this.jumpLockT = Math.max(0, this.jumpLockT - dt);
    this.grenadeCd = Math.max(0, this.grenadeCd - dt);
    this.smokeCd = Math.max(0, this.smokeCd - dt);
    this.knifeCd = Math.max(0, this.knifeCd - dt);
    this.jetBurstT = Math.max(0, this.jetBurstT - dt);
    this.jetBurstCd = Math.max(0, this.jetBurstCd - dt);
    this.campHoldT = Math.max(0, this.campHoldT - dt);
    this.aimDecisionT -= dt;

    // Decay human over-flick impulse smoothly
    const flickDecay = Math.exp(-dt * 9.5);
    this.overflickX *= flickDecay;
    this.overflickY *= flickDecay;
    if (Math.abs(this.overflickX) < 0.4) this.overflickX = 0;
    if (Math.abs(this.overflickY) < 0.4) this.overflickY = 0;

    // 1. Perception: find best visible hostile (bots AND players equally, through one-way platforms, checking head+torso)
    const { target, visible } = this.perceive(world, bot);
    const dist = target ? Math.hypot(target.x - bot.x, target.y - bot.y) : Infinity;

    // 2. Non-Gun-Game loot / crate / airdrop awareness
    this.worldShootTarget = null;
    const lootGoal = !isGunGame ? this.pickLootGoal(world, bot, visible ? dist : Infinity) : null;
    if (!isGunGame && (!visible || (this.personality === 'scavenger' && dist > 300))) {
      this.worldShootTarget = this.pickWorldShootTarget(world, bot);
    }

    // 3. State selection
    const lowHpThresh =
      this.personality === 'strategic' ? 68 : this.personality === 'camper' ? 62 : this.personality === 'aggressive' ? 38 : 52;
    const lowHp = bot.hp < lowHpThresh || (this.hurtTimer > 0 && bot.hp < lowHpThresh + 16);
    const primaryEmpty = bot.weapons[0].ammo === 0 || bot.weapons[0].reloading;
    const secondaryReady = bot.weapons[1].ammo > 0 && !bot.weapons[1].reloading;
    const camperWantsCover = this.personality === 'camper' && dist > 200;

    if (visible && target) {
      this.lostSightT = 0;
      this.lastKnownPos = { x: target.x, y: target.y - target.h * 0.5 };
      if (lowHp || camperWantsCover || (primaryEmpty && !secondaryReady)) {
        const spot = this.findCover(map, bot, target);
        if (spot) {
          this.coverSpot = spot;
          this.state = 'cover';
        } else {
          this.coverSpot = null;
          this.state = 'engage';
        }
      } else {
        this.coverSpot = null;
        this.state = 'engage';
      }
    } else if (lootGoal && (this.personality === 'scavenger' || lowHp || lootGoal.urgent)) {
      this.coverSpot = null;
      this.state = 'loot';
    } else if (this.lastKnownPos && this.lostSightT < 4.2) {
      this.lostSightT += dt;
      this.coverSpot = null;
      this.state = 'pursue';
    } else if (lootGoal) {
      this.coverSpot = null;
      this.state = 'loot';
    } else {
      this.targetId = -1;
      this.lastKnownPos = null;
      this.coverSpot = null;
      this.state = 'roam';
    }

    // 4. Utility & gadget decisions (smoke, 1-bounce frag, knife throw — strictly disabled in Gun Game)
    this.pendingFragAim = null;
    if (!isGunGame) {
      this.updateTacticalUtility(world, bot, target, visible, dist, dt, cmd);
    } else {
      this.pendingSmokeT = 0;
      this.pendingKnifeT = 0;
    }

    // 5. Weapon management (unless mid smoke/knife utility throw)
    if (this.pendingSmokeT <= 0 && this.pendingKnifeT <= 0) {
      this.manageWeapons(bot, visible ? target : null, dist, cmd);
    }

    // 6. Movement & Navigation (always has an active objective across all 5 modes)
    const ctfGoal = world.mode === 'ctf' ? this.pickCtfObjective(world, bot) : null;
    const dangerRolled = this.checkDangerDodgeRoll(world, bot, map, dt, cmd);

    if (!dangerRolled) {
      if (ctfGoal && (bot.carryingFlag !== 0 || !visible || dist > (this.personality === 'strategic' ? 240 : 380))) {
        this.navigateTo(bot, map, ctfGoal.x, ctfGoal.y, dt, cmd);
      } else if (this.state === 'loot' && lootGoal) {
        this.navigateTo(bot, map, lootGoal.x, lootGoal.y, dt, cmd);
      } else if (this.state === 'cover' && this.coverSpot && target) {
        this.moveCover(bot, map, this.coverSpot, target, dt, cmd);
      } else if (this.state === 'engage' && target) {
        this.moveEngage(bot, map, target, dist, dt, cmd);
      } else if (this.state === 'pursue' && this.lastKnownPos) {
        this.navigateTo(bot, map, this.lastKnownPos.x, this.lastKnownPos.y + 26, dt, cmd);
      } else {
        this.moveRoam(world, bot, map, dt, cmd);
      }
    }

    // Crazy / tactical jetpack burst in combat
    if (!isGunGame && bot.hasJetpack && !bot.jetpackOverheated) {
      if (this.personality === 'crazy' && visible && target && this.jetBurstCd <= 0 && bot.jetpackHeat < 0.55) {
        this.jetBurstT = rand(0.45, 0.95);
        this.jetBurstCd = rand(2.2, 4.4);
      }
      if (this.jetBurstT > 0 && bot.y > 220) {
        if (bot.grounded) cmd.jump = true;
        cmd.jumpHeld = true;
        cmd.spaceHeld = true;
      }
    }

    // 7. Lava hazard safety override (never casually walk, roll, or fall into the pit)
    this.avoidLava(bot, map, cmd);

    // 8. Aiming & Firing (combat target OR non-combat crate/balloon)
    this.updateAimAndFire(world, bot, visible ? target : null, dist, dt, cmd);

    // 9. Global anti-freeze watchdog: catches ANY stalled state regardless of cmd.moveX!
    const moved = Math.hypot(bot.x - this.lastPos.x, bot.y - this.lastPos.y);
    const intentionalHold =
      (this.state === 'cover' && visible && !this.wrongPeekSide) ||
      (this.personality === 'camper' && this.campHoldT > 0 && !visible);
    if (!intentionalHold && moved < 14 * dt) {
      this.idleT += dt;
      if (this.idleT > 0.65) {
        this.unstuck(world, bot, map, cmd);
      }
    } else {
      this.idleT = 0;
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
    this.idleT = 0;
    this.hurtTimer = 0;
    this.pendingSmokeT = 0;
    this.pendingSmokeAim = null;
    this.pendingKnifeT = 0;
    this.pendingFragAim = null;
    this.turretHoldT = 0;
    this.turretDeployRetryCd = 0;
    this.delayedRollT = -1;
    this.worldShootTarget = null;
    this.overflickX = 0;
    this.overflickY = 0;
  }

  // ============================================================== LOS & perception
  /** Bullet-matching LOS: ignores one-way platforms (bullets pass through them!), blocks on walls/crates/smoke. */
  private hasSight(world: World, x0: number, y0: number, x1: number, y1: number): boolean {
    const solids = world.getSolids();
    for (let i = 0; i < solids.length; i++) {
      const s = solids[i];
      if (s.oneWay) continue;
      if (segRect(x0, y0, x1, y1, s)) return false;
    }
    for (let i = 0; i < world.smokes.length; i++) {
      const sc = world.smokes[i];
      if (sc.life <= 0.35) continue;
      const grow = Math.min(1, (sc.maxLife - sc.life) / 0.36);
      const curR = sc.r * (0.35 + 0.65 * grow) * 0.82;
      if (segCircle(x0, y0, x1, y1, sc.x, sc.y, curR) >= 0) return false;
    }
    return true;
  }

  private perceive(world: World, bot: Stickman): { target: Stickman | null; visible: boolean } {
    const sh = bot.shoulder();
    let best: Stickman | null = null;
    let bestScore = Infinity;

    for (const other of world.players) {
      if (!other.alive || other.disconnected || !world.hostile(bot, other)) continue;
      const center = other.center();
      const d = Math.hypot(center.x - sh.x, center.y - sh.y);
      if (d > 1600) continue;

      const hd = other.head();
      const canSeeCenter = this.hasSight(world, sh.x, sh.y, center.x, center.y);
      const canSeeHead = hd ? this.hasSight(world, sh.x, sh.y, hd.x, hd.y) : false;
      if (!canSeeCenter && !canSeeHead) continue;

      // Equal perception of bots AND players (zero artificial bot-vs-bot blindness)
      const inFront = Math.sign(center.x - bot.x) === bot.facing;
      let score = d;
      if (!inFront) score += 220;
      if (other.id === this.targetId) score -= 200;
      if (other.hp < 45) score -= this.personality === 'aggressive' ? 220 : 120;
      if (other.carryingFlag !== 0) score -= 240;

      if (score < bestScore) {
        bestScore = score;
        best = other;
      }
    }

    if (best) {
      if (best.id !== this.targetId) {
        const behind = Math.sign(best.x - bot.x) !== bot.facing;
        this.targetId = best.id;
        this.reactionT = this.profile.reactionBase * (behind ? 1.32 : 1.0) + rand(-0.03, 0.06);

        // Realistic human mistake: occasional initial over-flick when acquiring a new target
        if (Math.random() < this.profile.mistakeRate) {
          const dirX = Math.sign(best.x - bot.x) || 1;
          this.overflickX = dirX * rand(28, 70);
          this.overflickY = rand(-34, 34);
        }
      }
      return { target: best, visible: true };
    }

    const prev = this.targetId >= 0 ? world.get(this.targetId) : undefined;
    if (prev && prev.alive && !prev.disconnected) return { target: prev, visible: false };
    return { target: null, visible: false };
  }

  // ============================================================== loot & crate/balloon hunting
  private pickLootGoal(world: World, bot: Stickman, enemyDist: number): { x: number; y: number; urgent: boolean } | null {
    if (world.mode === 'gungame') return null;

    const wantHeal = bot.hp < (this.personality === 'strategic' ? 74 : 62);
    const wantShield = bot.shield < 40;
    const hasPower = bot.hasPrimary && isPowerWeapon(bot.weapons[0].def.id) && bot.weapons[0].ammo > 0;
    const isScav = this.personality === 'scavenger';

    let best: { x: number; y: number; score: number; urgent: boolean } | null = null;

    for (const pk of world.pickups) {
      if (pk.damaged) continue;
      if (pk.pickupCd > 0 && pk.dropOwnerId === bot.id) continue;
      const d = Math.hypot(pk.x - bot.x, pk.y - bot.y);
      const maxD = isScav ? 960 : pk.kind === 'turret' ? 640 : 520;
      if (d > maxD) continue;

      let priority = -1;
      let urgent = false;
      if (pk.kind === 'medkit' && wantHeal) {
        priority = d - (100 - bot.hp) * 6;
        urgent = bot.hp < 50;
      } else if (pk.kind === 'shield' && wantShield) {
        priority = d - (isScav || this.personality === 'strategic' ? 220 : 110);
        urgent = isScav && d < 320;
      } else if (pk.kind === 'rare_weapon' && pk.weaponId && isPowerWeapon(pk.weaponId) && !hasPower) {
        if (typeof pk.weaponAmmo === 'number' && pk.weaponAmmo <= 0) continue;
        priority = d - (isScav ? 460 : 280);
        urgent = d < (isScav ? 560 : 280);
      } else if (pk.kind === 'turret' && !bot.hasTurret) {
        priority = d - (isScav || this.personality === 'strategic' ? 480 : 380);
        urgent = d < (isScav ? 520 : 420);
      } else if (pk.kind === 'jetpack' && !bot.hasJetpack) {
        priority = d - (isScav || this.personality === 'crazy' ? 320 : 120);
        urgent = (isScav || this.personality === 'crazy') && d < 360;
      } else if (pk.kind === 'grenade' && bot.grenades < 2 && (this.personality === 'demolition' || this.personality === 'shadow' || isScav)) {
        priority = d - 160;
      }

      if (priority >= 0 && (!best || priority < best.score)) {
        best = { x: pk.x, y: pk.y, score: priority, urgent };
      }
    }

    // Scavenger also roams toward nearby unpopped crates/airdrops when no immediate close duel
    if (!best && isScav && enemyDist > 340) {
      for (const a of world.airdrops) {
        const d = Math.hypot(a.x - bot.x, a.y - bot.y);
        if (d < 900 && (!best || d < best.score)) {
          best = { x: a.x, y: Math.min(a.y, bot.y), score: d, urgent: true };
        }
      }
      if (!best) {
        for (const c of world.crates) {
          if (!c.alive) continue;
          const d = Math.hypot(c.x - bot.x, c.y - bot.y);
          if (d < 620 && (!best || d < best.score)) {
            best = { x: c.x + c.w / 2, y: c.y + c.h, score: d, urgent: false };
          }
        }
      }
    }

    return best ? { x: best.x, y: best.y, urgent: best.urgent } : null;
  }

  private pickWorldShootTarget(
    world: World,
    bot: Stickman,
  ): { x: number; y: number; kind: 'balloon' | 'airdrop' | 'crate' } | null {
    if (world.mode === 'gungame' || bot.weapon.isMelee || bot.weapon.def.powerWeapon) return null;
    const sh = bot.shoulder();
    const isScav = this.personality === 'scavenger';

    // 1. Shoot down visible blue airdrop balloons (or crack landed blue supply crates)
    for (const a of world.airdrops) {
      if (a.hp <= 0) continue;
      if (a.balloonAlive) {
        const bp = getAirdropBalloonPos(a, world.time);
        const d = Math.hypot(bp.x - sh.x, bp.y - sh.y);
        if (d < (isScav ? 780 : 520) && this.hasSight(world, sh.x, sh.y, bp.x, bp.y)) {
          return { x: bp.x, y: bp.y, kind: 'balloon' };
        }
      } else {
        const cx = a.x;
        const cy = a.y - a.h * 0.5;
        const d = Math.hypot(cx - sh.x, cy - sh.y);
        if (d < (isScav ? 620 : 420) && this.hasSight(world, sh.x, sh.y, cx, cy)) {
          return { x: cx, y: cy, kind: 'airdrop' };
        }
      }
    }

    // 2. Break nearby wooden loot crates
    const crateRange = isScav ? 460 : 250;
    let bestCrate: { x: number; y: number; d: number } | null = null;
    for (const c of world.crates) {
      if (!c.alive) continue;
      const cx = c.x + c.w / 2;
      const cy = c.y + c.h / 2;
      const d = Math.hypot(cx - sh.x, cy - sh.y);
      if (d > crateRange || d < 32) continue;
      // Check LOS up to crate surface
      const tx = cx - Math.sign(cx - sh.x) * (c.w * 0.55);
      if (this.hasSight(world, sh.x, sh.y, tx, cy)) {
        if (!bestCrate || d < bestCrate.d) bestCrate = { x: cx, y: cy, d };
      }
    }
    return bestCrate ? { x: bestCrate.x, y: bestCrate.y, kind: 'crate' } : null;
  }

  // ============================================================== tactical utility (frag, smoke, knife)
  private updateTacticalUtility(
    world: World,
    bot: Stickman,
    target: Stickman | null,
    visible: boolean,
    dist: number,
    dt: number,
    cmd: PlayerCommand,
  ): void {
    const sh = bot.shoulder();

    // Deploy carried Automatic Sentry Turret reliably when grounded on solid floor:
    // immediately when engaging/pressured, or after holding >= 2.8s so bots never hoard it indefinitely.
    if (bot.hasTurret) {
      this.turretHoldT += dt;
      this.turretDeployRetryCd = Math.max(0, this.turretDeployRetryCd - dt);
      if (
        bot.grounded &&
        bot.ground !== null &&
        !bot.rolling &&
        !bot.onLadder &&
        bot.onWall === 0 &&
        !world.map.isInLava(bot.x, bot.y + 4) &&
        this.turretDeployRetryCd <= 0 &&
        ((visible && dist < 680) || this.hurtTimer > 0 || this.turretHoldT >= 2.8)
      ) {
        cmd.deployTurret = true;
        this.turretDeployRetryCd = 0.35;
      }
    } else {
      this.turretHoldT = 0;
      this.turretDeployRetryCd = 0;
    }

    // Complete queued tactical smoke throw
    if (this.pendingSmokeT > 0) {
      this.pendingSmokeT = Math.max(0, this.pendingSmokeT - dt);
      if (bot.smokeGrenades <= 0 || bot.rolling || bot.holstered) {
        this.pendingSmokeT = 0;
        this.pendingSmokeAim = null;
      } else if (bot.slot !== 4) {
        cmd.switchSlot = 4;
      } else if (bot.switchT <= 0) {
        cmd.firePressed = true;
        this.pendingSmokeT = 0;
        this.smokeCd = this.personality === 'shadow' ? rand(5.5, 9.0) : rand(8.5, 13.5);
      }
      return;
    }

    // Complete queued knife throw
    if (this.pendingKnifeT > 0) {
      this.pendingKnifeT = Math.max(0, this.pendingKnifeT - dt);
      if (!bot.hasKnife || bot.rolling || bot.holstered || !target || !visible) {
        this.pendingKnifeT = 0;
      } else if (bot.slot !== 2) {
        cmd.switchSlot = 2;
      } else if (bot.switchT <= 0) {
        cmd.throwKnife = true;
        this.pendingKnifeT = 0;
        this.knifeCd = this.personality === 'crazy' || this.personality === 'shadow' ? rand(5.5, 9.5) : rand(9.0, 14.0);
      }
      return;
    }

    if (bot.rolling || bot.holstered) return;

    // 1. Tactical Smoke Grenade (Shadow flanks, Strategic crossings/CTF, or low-HP retreat)
    if (bot.smokeGrenades > 0 && this.smokeCd <= 0) {
      const lowRetreat = bot.hp < 54 && this.hurtTimer > 0.5 && visible && target;
      const shadowPush = this.personality === 'shadow' && visible && target && dist > 180 && dist < 560;
      const stratCross =
        this.personality === 'strategic' &&
        ((bot.carryingFlag !== 0 && visible && target) || (visible && target && dist > 320 && bot.hp < 80));
      if ((lowRetreat || shadowPush || stratCross) && target) {
        const midX = bot.x + (target.x - bot.x) * (lowRetreat ? 0.35 : 0.52);
        const midY = bot.y - 36 + (target.y - bot.y) * 0.35;
        this.pendingSmokeAim = { x: midX, y: midY };
        this.pendingSmokeT = 0.45;
        cmd.switchSlot = 4;
        return;
      }
    }

    // 2. 1-Bounce Frag Grenade (Demolition loves clusters & cover banks; all bots use against hidden/clustered foes)
    if (bot.grenades > 0 && this.grenadeCd <= 0) {
      let fragTarget: Vec2 | null = null;
      let wantFrag = false;

      // Check for clustered enemies (2+ hostiles within 160 px of each other)
      if (target && visible && dist >= 165 && dist <= 560) {
        let clusterCount = 1;
        for (const o of world.players) {
          if (o.id === target.id || !o.alive || !world.hostile(bot, o)) continue;
          if (Math.hypot(o.x - target.x, o.y - target.y) < 160) clusterCount++;
        }
        if (clusterCount >= 2 || this.personality === 'demolition' || (this.personality === 'crazy' && Math.random() < 0.35)) {
          fragTarget = { x: target.x + target.vx * 0.28, y: target.y - 12 };
          wantFrag = true;
        }
      } else if (!visible && this.lastKnownPos) {
        // Enemy ducked behind cover -> bank a 1-bounce frag around/over the obstacle!
        const ld = Math.hypot(this.lastKnownPos.x - sh.x, this.lastKnownPos.y - sh.y);
        const fragChance =
          this.personality === 'demolition' ? 0.85 : this.personality === 'crazy' ? 0.55 : 0.35;
        if (ld >= 150 && ld <= 510 && Math.random() < fragChance * dt * 3.5) {
          fragTarget = { x: this.lastKnownPos.x, y: this.lastKnownPos.y + 8 };
          wantFrag = true;
        }
      }

      if (wantFrag && fragTarget) {
        // Compute ballistic aim direction with slight human error (for realistic 1-bounce banks)
        const dx = fragTarget.x - sh.x;
        const dy = fragTarget.y - sh.y;
        const d = Math.max(80, Math.hypot(dx, dy));
        const baseAng = Math.atan2(dy - Math.min(180, d * 0.24), dx);
        const err = rand(-this.tuning.nadeAngleErr, this.tuning.nadeAngleErr);
        const ang = baseAng + err;
        this.pendingFragAim = { x: sh.x + Math.cos(ang) * 260, y: sh.y + Math.sin(ang) * 260 };
        cmd.throwGrenade = true;
        this.grenadeCd =
          this.personality === 'demolition' ? rand(3.2, 5.5) : this.personality === 'crazy' ? rand(4.5, 7.5) : rand(6.5, 11.0);
        return;
      }
    }

    // 3. Tactical Knife Throw (Crazy long-range trick shots, Shadow finishers, or empty-mag finishers)
    if (bot.hasKnife && this.knifeCd <= 0 && visible && target) {
      const crazyShot = this.personality === 'crazy' && dist >= 130 && dist <= 440 && Math.random() < dt * 1.4;
      const shadowFinisher = this.personality === 'shadow' && target.hp <= 75 && dist >= 85 && dist <= 320;
      const dryFinisher =
        target.hp <= 60 && dist >= 75 && dist <= 260 && bot.weapons[0].ammo === 0 && bot.weapons[1].ammo === 0;
      if (crazyShot || shadowFinisher || dryFinisher) {
        this.pendingKnifeT = 0.42;
        cmd.switchSlot = 2;
      }
    }
  }

  // ============================================================== danger dodge roll
  private checkDangerDodgeRoll(world: World, bot: Stickman, map: GameMap, dt: number, cmd: PlayerCommand): boolean {
    if (bot.rollCd > 0 || !bot.grounded || bot.onLadder || bot.onWall !== 0 || bot.rolling) {
      this.delayedRollT = -1;
      return false;
    }

    // Execute a delayed human-mistake dodge roll if pending
    if (this.delayedRollT >= 0) {
      this.delayedRollT -= dt;
      if (this.delayedRollT <= 0) {
        this.delayedRollT = -1;
        if (this.isSafeStep(map, bot.x + this.delayedRollDir * 115, bot.y)) {
          cmd.moveX = this.delayedRollDir;
          cmd.roll = true;
          return true;
        }
      }
      return false;
    }

    let dangerX: number | null = null;
    // Incoming enemy frag grenades
    for (const g of world.grenades) {
      if (g.kind !== 'frag') continue;
      if (Math.hypot(g.x - bot.x, g.y - (bot.y - 24)) < 165) {
        dangerX = g.x;
        break;
      }
    }
    // Incoming enemy RPG / GL explosives or close Flamer jets
    if (dangerX === null) {
      for (const pr of world.projectiles) {
        if (pr.ownerId === bot.id) continue;
        if ((world.mode === 'tdm' || world.mode === 'ctf') && pr.team === bot.team) continue;
        const isBig = pr.weaponId === 'rpg' || pr.weaponId === 'gl';
        const isFlame = pr.weaponId === 'flamer';
        if (!isBig && !isFlame) continue;
        const d = Math.hypot(pr.x - bot.x, pr.y - (bot.y - 28));
        if ((isBig && d < 185) || (isFlame && d < 220)) {
          dangerX = pr.x;
          break;
        }
      }
    }

    if (dangerX !== null) {
      const away = Math.sign(bot.x - dangerX) || this.strafeDir;
      const rollDir = this.isSafeStep(map, bot.x + away * 115, bot.y)
        ? away
        : this.isSafeStep(map, bot.x - away * 115, bot.y)
          ? -away
          : 0;
      if (rollDir !== 0 && Math.random() < this.tuning.rollChance) {
        // Human mistake: occasional slightly late dodge roll on Easy/Normal
        if (Math.random() < this.profile.mistakeRate) {
          this.delayedRollT = rand(0.14, 0.28);
          this.delayedRollDir = rollDir;
          return false;
        }
        cmd.moveX = rollDir;
        cmd.roll = true;
        return true;
      }
    }
    return false;
  }

  // =========================================================== weapon logic
  private manageWeapons(bot: Stickman, visibleTarget: Stickman | null, dist: number, cmd: PlayerCommand): void {
    const primary = bot.weapons[0];
    const secondary = bot.weapons[1];
    const current = bot.weapon;

    if (bot.gunGame) {
      if (!bot.hasPrimary) {
        if (bot.slot !== 2) cmd.switchSlot = 2;
        return;
      }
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

    // Never get stuck holding a grenade slot when not actively throwing smoke
    if (bot.isHoldingGrenade) {
      cmd.switchSlot = bot.hasPrimary && !(primary.def.powerWeapon && primary.ammo <= 0) ? 0 : 1;
      return;
    }

    // If holding a depleted non-reloadable Power Weapon, switch cleanly to Secondary or Knife
    if (bot.slot === 0 && primary.def.powerWeapon && primary.ammo <= 0) {
      cmd.switchSlot = secondary.ammo > 0 || secondary.reserve > 0 ? 1 : 2;
      return;
    }

    const primaryUsable = bot.hasPrimary && !(primary.def.powerWeapon && primary.ammo <= 0);

    if (visibleTarget) {
      if (dist < 56 && (!primaryUsable || primary.ammo === 0 || visibleTarget.hp <= 55) && bot.hasKnife && bot.slot !== 2) {
        cmd.switchSlot = 2;
        return;
      }
      if (bot.slot === 0 && (!primaryUsable || primary.ammo === 0 || primary.reloading) && secondary.ammo > 0 && dist < 620) {
        cmd.switchSlot = 1;
        return;
      }
      if (bot.slot === 2 && dist > 95) {
        cmd.switchSlot = primaryUsable && primary.ammo > 0 ? 0 : secondary.ammo > 0 ? 1 : primaryUsable ? 0 : 1;
        return;
      }
      if (bot.slot === 1 && secondary.ammo === 0 && primaryUsable && primary.ammo > 0) {
        cmd.switchSlot = 0;
        return;
      }
    } else {
      if (bot.slot !== 0 && primaryUsable && (primary.ammo > 0 || primary.reserve > 0)) {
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

    if (bot.carryingFlag !== 0) return { x: ownFlag.homeX, y: ownFlag.homeY };
    if (!ownFlag.atBase && ownFlag.carrierId < 0) return { x: ownFlag.x, y: ownFlag.y };
    if (ownFlag.carrierId >= 0) {
      const carrier = world.get(ownFlag.carrierId);
      if (carrier && carrier.alive) return { x: carrier.x, y: carrier.y };
    }
    if (enemyFlag.carrierId >= 0) {
      const mate = world.get(enemyFlag.carrierId);
      if (mate && mate.alive && mate.id !== bot.id) {
        return { x: mate.x + (bot.id % 2 === 0 ? 75 : -75), y: mate.y };
      }
    }
    return { x: enemyFlag.x, y: enemyFlag.y };
  }

  // ============================================================ combat move
  private preferredRange(bot: Stickman): [number, number] {
    if (bot.weapon.def.id === 'flamer') return [75, 460];
    if (bot.weapon.def.id === 'gl') return [220, 560];
    if (bot.weapon.def.id === 'rpg') return [280, 720];
    if (bot.gunGame) {
      const k = bot.weapon.def.kind;
      if (k === 'knife') return [0, 42];
      if (k === 'sniper') return [420, 860];
      if (k === 'shotgun') return [70, 220];
      if (k === 'smg' || k === 'pistol') return [130, 340];
      return [220, 480];
    }

    let minR = 220;
    let maxR = 500;
    switch (bot.kit.id) {
      case 'sniper':
        minR = 460;
        maxR = 900;
        break;
      case 'marksman':
        minR = 320;
        maxR = 700;
        break;
      case 'heavy':
        minR = 200;
        maxR = 470;
        break;
      case 'breacher':
        minR = 85;
        maxR = 255;
        break;
      case 'flanker':
      case 'recon':
        minR = 150;
        maxR = 365;
        break;
    }

    if (this.personality === 'aggressive' || this.personality === 'crazy') {
      minR *= 0.72;
      maxR *= 0.78;
    } else if (this.personality === 'camper') {
      minR *= 1.18;
      maxR *= 1.2;
    } else if (this.personality === 'shadow') {
      minR *= 0.85;
      maxR *= 0.88;
    }
    return [minR, maxR];
  }

  private moveEngage(bot: Stickman, map: GameMap, target: Stickman, dist: number, dt: number, cmd: PlayerCommand): void {
    const [minR, maxR] = this.preferredRange(bot);
    const dx = target.x - bot.x;
    const dy = target.y - bot.y;

    // Evasive dodge roll when taking active gunfire
    if (this.hurtTimer > 1.2 && bot.rollCd <= 0 && bot.grounded && !bot.onLadder && bot.onWall === 0) {
      const rollDir = dist < 240 ? -Math.sign(dx || 1) : this.strafeDir;
      if (this.isSafeStep(map, bot.x + rollDir * 115, bot.y) && Math.random() < this.tuning.rollChance) {
        cmd.moveX = rollDir;
        cmd.roll = true;
        return;
      }
    }

    // Aggressive bots rush wounded targets; otherwise navigate when outside preferred engagement range
    const rushWounded = (this.personality === 'aggressive' || this.personality === 'crazy') && target.hp < 50 && dist > 110;
    if (rushWounded || dist > maxR + 130 || (Math.abs(dy) > 180 && dist > maxR * 0.85)) {
      this.navigateTo(bot, map, target.x, target.y, dt, cmd);
      return;
    }

    this.strafeT -= dt;
    if (this.strafeT <= 0) {
      this.strafeT = rand(0.35, 0.95) / this.profile.strafeFreq;
      this.strafeDir = Math.random() < 0.5 ? -1 : 1;
    }

    let desiredX = 0;
    if (dist < minR) {
      desiredX = -Math.sign(dx || 1);
    } else if (dist > maxR) {
      desiredX = Math.sign(dx || 1);
    } else if ((bot.kit.id === 'sniper' || this.personality === 'camper' || this.personality === 'shadow') && bot.grounded && this.hurtTimer <= 0) {
      cmd.down = true;
      desiredX = this.personality === 'shadow' ? this.strafeDir : 0;
    } else {
      desiredX = this.strafeDir;
    }

    if (desiredX !== 0 && bot.grounded && !this.isSafeStep(map, bot.x + desiredX * 48, bot.y)) {
      this.strafeDir = -desiredX;
      desiredX = this.isSafeStep(map, bot.x + this.strafeDir * 48, bot.y) ? this.strafeDir : 0;
    }
    cmd.moveX = desiredX;

    if (desiredX !== 0 && bot.grounded) {
      const blocked = probeWall(bot, desiredX, map.solids, false, 8, 2);
      if (blocked && blocked.kind === 'crate') {
        cmd.jump = true;
        cmd.jumpHeld = true;
      } else {
        const jumpRate =
          this.personality === 'crazy' ? 1.8 : this.personality === 'aggressive' || bot.kit.id === 'flanker' ? 0.85 : 0.25;
        if (Math.random() < dt * jumpRate && dist < 380) {
          cmd.jump = true;
          cmd.jumpHeld = true;
        }
      }
    }
  }

  private findCover(map: GameMap, bot: Stickman, threat: Stickman): CoverSpot | null {
    let best: CoverSpot | null = null;
    let bestScore = Infinity;
    const maxCoverDist = this.personality === 'camper' ? 420 : 320;
    for (const c of map.cover) {
      if ((c.height ?? CROUCH_COVER_HEIGHT) > CROUCH_COVER_HEIGHT + 2) continue;
      if (Math.abs(c.y - bot.y) > 28) continue;
      if (!map.sameSurface(bot.x, c.x, c.y)) continue;
      const threatDir = Math.sign(threat.x - c.x);
      if (threatDir !== 0 && threatDir !== c.side) continue;
      const d = Math.abs(c.x - bot.x);
      if (d > maxCoverDist) continue;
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
      if (
        this.hurtTimer > 0.8 &&
        Math.abs(dx) > 75 &&
        bot.rollCd <= 0 &&
        bot.grounded &&
        this.isSafeStep(map, bot.x + dir * 120, bot.y)
      ) {
        cmd.roll = true;
      }
      const blocked = probeWall(bot, dir, map.solids, false, 8, 2);
      if (blocked && blocked.kind === 'crate' && bot.grounded) {
        cmd.jump = true;
        cmd.jumpHeld = true;
      }
      return;
    }

    // At 36px crouch-peek cover: crouch to shield full hitbox, stand to fire over the rim
    this.peekT -= dt;
    const mustHide = bot.weapon.reloading || bot.hp < 36;
    if (mustHide) {
      this.peeking = false;
      this.wrongPeekSide = false;
      this.peekT = rand(0.35, 0.75);
    } else if (this.peekT <= 0) {
      this.peeking = !this.peeking;
      // Human mistake: briefly peeking out the wrong side of cover on Easy/Normal
      this.wrongPeekSide = this.peeking && Math.random() < this.profile.mistakeRate * 0.65;
      const holdMult = this.personality === 'camper' ? 1.35 : 1.0;
      this.peekT = this.peeking ? rand(0.5, 0.95) * holdMult : rand(0.4, 0.82) * holdMult;
    }

    if (!this.peeking) {
      cmd.down = true;
    } else {
      cmd.down = false;
      if (this.wrongPeekSide) {
        const slipDir = -spot.side;
        if (this.isSafeStep(map, bot.x + slipDir * 36, bot.y)) cmd.moveX = slipDir;
      }
      if (Math.abs(threat.x - bot.x) > 40 && bot.weapon.canReload() && bot.weapon.ammo === 0) {
        cmd.reload = true;
      }
    }
  }

  // ============================================================== active roaming & hotspot seeking
  private moveRoam(world: World, bot: Stickman, map: GameMap, dt: number, cmd: PlayerCommand): void {
    if (this.roamNode < 0 || this.roamNode >= map.nodes.length) {
      this.pickRoamNode(world, bot, map);
    }
    const target = map.nodes[this.roamNode];
    const dist = Math.hypot(target.x - bot.x, target.y - bot.y);

    if (dist < 42) {
      // Only Camper briefly holds a high-ground vantage (2.0-3.2s) while scanning; all other bots immediately keep pushing!
      if (this.personality === 'camper') {
        if (this.campHoldT <= 0) {
          this.campHoldT = rand(2.0, 3.2);
          cmd.down = true;
          return;
        }
        cmd.down = true;
        if (this.campHoldT <= dt * 2) {
          this.pickRoamNode(world, bot, map);
        }
        return;
      }
      this.pickRoamNode(world, bot, map);
    }

    const goal = map.nodes[this.roamNode];
    this.navigateTo(bot, map, goal.x, goal.y, dt, cmd);
  }

  private pickRoamNode(world: World, bot: Stickman, map: GameMap): void {
    // Find nearest alive hostile (bot or player) so bots actively converge on fights instead of wandering empty corners!
    let nearestHostile: Stickman | null = null;
    let bestHostileDist = Infinity;
    for (const o of world.players) {
      if (!o.alive || o.disconnected || !world.hostile(bot, o)) continue;
      const d = Math.hypot(o.x - bot.x, o.y - bot.y);
      if (d < bestHostileDist) {
        bestHostileDist = d;
        nearestHostile = o;
      }
    }

    if (nearestHostile) {
      if (this.personality === 'aggressive' || this.personality === 'crazy' || this.personality === 'demolition') {
        // Push directly toward the enemy's neighborhood!
        const enemyNode = map.nearestNode(nearestHostile.x, nearestHostile.y);
        if (enemyNode !== this.roamNode && Math.hypot(map.nodes[enemyNode].x - bot.x, map.nodes[enemyNode].y - bot.y) > 90) {
          this.roamNode = enemyNode;
          this.path = [];
          return;
        }
      } else if (this.personality === 'camper' || bot.kit.id === 'sniper') {
        // Pick a high-ground vantage within sightline range of the action
        const high = map.nodes.filter(
          (n) =>
            n.y <= 620 &&
            Math.hypot(n.x - bot.x, n.y - bot.y) > 140 &&
            Math.hypot(n.x - nearestHostile!.x, n.y - nearestHostile!.y) < 920,
        );
        if (high.length > 0) {
          this.roamNode = high[Math.floor(Math.random() * high.length)].id;
          this.path = [];
          return;
        }
      } else if (this.personality === 'shadow') {
        // Pick an alternate-elevation flank node near the enemy
        const flank = map.nodes.filter(
          (n) =>
            Math.hypot(n.x - bot.x, n.y - bot.y) > 140 &&
            Math.hypot(n.x - nearestHostile!.x, n.y - nearestHostile!.y) < 650 &&
            Math.abs(n.y - nearestHostile!.y) > 80,
        );
        if (flank.length > 0) {
          this.roamNode = flank[Math.floor(Math.random() * flank.length)].id;
          this.path = [];
          return;
        }
      } else if (Math.random() < 0.72) {
        // Strategic & Scavenger converge toward action ~72% of the time
        const nearAction = map.nodes.filter(
          (n) =>
            Math.hypot(n.x - bot.x, n.y - bot.y) > 130 &&
            Math.hypot(n.x - nearestHostile!.x, n.y - nearestHostile!.y) < 580,
        );
        if (nearAction.length > 0) {
          this.roamNode = nearAction[Math.floor(Math.random() * nearAction.length)].id;
          this.path = [];
          return;
        }
      }
    }

    const candidates = map.nodes.filter((n) => Math.hypot(n.x - bot.x, n.y - bot.y) > 180);
    const list = candidates.length > 0 ? candidates : map.nodes;
    this.roamNode = list[Math.floor(Math.random() * list.length)].id;
    this.path = [];
  }

  private navigateTo(bot: Stickman, map: GameMap, tx: number, ty: number, _dt: number, cmd: PlayerCommand): void {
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
      this.repathT = 0.65;
    }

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
      if (Math.abs(dx) > 12 && !bot.onLadder) {
        cmd.moveX = Math.sign(dx);
      } else {
        cmd.moveX = Math.abs(dx) > 4 && !bot.onLadder ? Math.sign(dx) * 0.5 : 0;
        if (dy < -8) cmd.up = true;
        else if (dy > 8) {
          cmd.down = true;
          // If standing on a one-way platform above the ladder top, tap drop-through cleanly to enter descending ladder
          if (bot.grounded && bot.ground?.oneWay && !bot.onLadder) {
            cmd.dropDown = true;
          }
        }
      }
      return;
    }

    if (type === 'climb') {
      const wallDir = next.x < map.width / 2 ? -1 : 1;
      if (bot.onWall === wallDir) {
        cmd.moveX = wallDir;
        cmd.up = true;
      } else if (Math.abs(dx) > 18) {
        cmd.moveX = Math.sign(dx);
      } else {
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
        cmd.dropDown = true;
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
        const nearGap = !this.isSafeStep(map, bot.x + dir * 52, bot.y);
        if (nearGap || dy < -36) {
          cmd.jump = true;
          cmd.jumpHeld = true;
          this.jumpLockT = 0.18;
        }
      } else if (!bot.grounded) {
        cmd.jumpHeld = bot.vy < 0;
        if (bot.jumpsUsed < 2 && bot.vy > -60 && (bot.y > next.y - 20 || Math.abs(dx) > 80)) {
          cmd.jump = true;
          cmd.jumpHeld = true;
        }
      }
      return;
    }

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

  // ============================================================== lava avoidance (preserved intact)
  private isSafeStep(map: GameMap, x: number, y: number): boolean {
    if (x < 52 || x > map.width - 52) return false;
    return map.sameSurface(x - 4, x + 4, y);
  }

  private isAboveLavaGap(map: GameMap, x: number, y: number): boolean {
    if (!map.hasLava) return false;
    const lv = map.lava;
    if (x <= lv.x - 16 || x >= lv.x + lv.w + 16) return false;
    return !map.sameSurface(x - 4, x + 4, y);
  }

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

  private nearestSafeLedgeX(map: GameMap, x: number, y: number): number {
    const lavaY = map.hasLava ? map.lava.y : map.height;
    let bestX = x < map.width / 2 ? 120 : map.width - 120;
    let bestScore = Infinity;
    for (const s of map.solids) {
      if (s.kind === 'crate' || s.kind === 'pillar' || s.kind === 'wall' || s.kind === 'ceiling') continue;
      if (s.y >= lavaY - 40) continue;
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

    if (bot.grounded) {
      const moveDir = cmd.moveX !== 0 ? Math.sign(cmd.moveX) : Math.abs(bot.vx) > 90 ? Math.sign(bot.vx) : 0;
      if (moveDir !== 0) {
        const aheadX = bot.x + moveDir * (cmd.roll ? 120 : 44);
        if (this.isAboveLavaGap(map, aheadX, bot.y)) {
          if (cmd.roll) {
            cmd.roll = false;
            cmd.moveX = 0;
          } else if (!cmd.jump) {
            cmd.moveX = Math.abs(bot.vx) > 120 || this.isAboveLavaGap(map, bot.x + moveDir * 22, bot.y) ? -moveDir : 0;
          }
        }
      }
      return;
    }

    if (!bot.onLadder && overLavaX && !this.hasSurfaceBelow(map, bot.x, bot.y)) {
      const safeX = this.nearestSafeLedgeX(map, bot.x, bot.y);
      const steer = Math.sign(safeX - bot.x);
      if (steer !== 0) cmd.moveX = steer;

      if (cmd.down && bot.y > 720) cmd.down = false;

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

  private unstuck(world: World, bot: Stickman, map: GameMap, cmd: PlayerCommand): void {
    this.idleT = 0;
    this.campHoldT = 0;
    if (bot.onWall !== 0) {
      const away = -bot.onWall;
      if (!this.isAboveLavaGap(map, bot.x + away * 60, bot.y)) {
        cmd.jump = true;
        cmd.jumpHeld = true;
        cmd.moveX = away;
      } else {
        cmd.up = true;
      }
    } else if (bot.grounded) {
      const nudgeDir = this.isSafeStep(map, bot.x + this.strafeDir * 56, bot.y)
        ? this.strafeDir
        : this.isSafeStep(map, bot.x - this.strafeDir * 56, bot.y)
          ? -this.strafeDir
          : 0;
      if (nudgeDir !== 0) {
        cmd.moveX = nudgeDir;
        if (!this.isAboveLavaGap(map, bot.x + nudgeDir * 44, bot.y)) {
          cmd.jump = true;
          cmd.jumpHeld = true;
        }
      }
    }
    this.strafeDir = -this.strafeDir;
    this.path = [];
    this.repathT = 0;
    this.pickRoamNode(world, bot, map);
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
    // Immediate ballistic aim overrides for queued frag or smoke grenades
    if (this.pendingFragAim) {
      cmd.aimX = this.pendingFragAim.x;
      cmd.aimY = this.pendingFragAim.y;
      return;
    }
    if (this.pendingSmokeAim && (this.pendingSmokeT > 0 || bot.slot === 4)) {
      this.aimX = this.pendingSmokeAim.x;
      this.aimY = this.pendingSmokeAim.y;
      cmd.aimX = this.aimX;
      cmd.aimY = this.aimY;
      return;
    }

    let goalX = bot.x + (cmd.moveX || bot.facing) * 240;
    let goalY = bot.y - 38;

    if (target) {
      if (this.aimDecisionT <= 0) {
        this.aimDecisionT = rand(0.38, 0.88);
        const weaponHeadBonus = bot.weapon.def.id === 'sniper' || bot.weapon.def.id === 'revolver' || bot.weapon.def.id === 'deagle' ? 0.16 : 0;
        this.aimHead = Math.random() < this.profile.headshotRate + weaponHeadBonus;
      }

      const projSpeed = bot.weapon.def.speed || 2500;
      const leadT = clamp((dist / projSpeed) * (0.35 + this.profile.skill * 0.45), 0, 0.22);
      const hd = target.head();
      const sh = bot.shoulder();
      const center = target.center();
      const centerClear = this.hasSight(world, sh.x, sh.y, center.x, center.y);
      const useHead = Boolean(hd && (this.aimHead || !centerClear));

      const baseX = (useHead && hd ? hd.x : target.x) + target.vx * leadT;
      let baseY = (useHead && hd ? hd.y : target.y - target.h * 0.58) + target.vy * leadT * 0.4;

      // Slight arcing lift when firing GL at distance
      if (bot.weapon.def.id === 'gl') {
        baseY -= clamp(dist * 0.14, 10, 88);
      }

      const distScale = clamp(dist / 420, 0.45, 2.0);
      const jitter = this.profile.aimJitter * distScale * (bot.crouching ? 0.65 : 1);
      goalX = baseX + Math.sin(this.swayPhase * 1.3) * jitter + this.overflickX;
      goalY = baseY + Math.cos(this.swayPhase * 1.9 + 1.1) * jitter * 0.85 + this.overflickY;
    } else if (this.worldShootTarget) {
      goalX = this.worldShootTarget.x;
      goalY = this.worldShootTarget.y;
    } else if (this.lastKnownPos) {
      goalX = this.lastKnownPos.x;
      goalY = this.lastKnownPos.y;
    }

    const trackRate = target ? this.profile.trackRate : this.worldShootTarget ? this.profile.trackRate * 0.9 : 5.5;
    const k = 1 - Math.exp(-dt * trackRate);
    this.aimX += (goalX - this.aimX) * k;
    this.aimY += (goalY - this.aimY) * k;
    cmd.aimX = this.aimX;
    cmd.aimY = this.aimY;

    if (bot.rolling || bot.isHoldingGrenade) return;

    // Non-combat shooting: pop airdrop balloons and break wooden loot crates (strictly non-Gun Game)
    if (!target && this.worldShootTarget && world.mode !== 'gungame') {
      const sh = bot.shoulder();
      const wt = this.worldShootTarget;
      const desiredAng = Math.atan2(wt.y - sh.y, wt.x - sh.x);
      const curAng = Math.atan2(this.aimY - sh.y, this.aimX - sh.x);
      let angErr = Math.abs(desiredAng - curAng);
      if (angErr > Math.PI) angErr = Math.PI * 2 - angErr;
      if (angErr < 0.14 && !bot.weapon.isMelee && !bot.weapon.reloading && bot.weapon.ammo > 0) {
        if (bot.weapon.def.auto) {
          cmd.fire = true;
          cmd.firePressed = true;
        } else if (this.semiCd <= 0) {
          cmd.fire = true;
          cmd.firePressed = true;
          this.semiCd = bot.weapon.def.interval + 0.12;
        }
      }
      return;
    }

    // Combat firing
    if (!target || this.reactionT > 0) return;
    if (this.state === 'cover' && !this.peeking) return;

    const sh = bot.shoulder();
    const hd = target.head();
    const targetPt = this.hasSight(world, sh.x, sh.y, target.center().x, target.center().y)
      ? target.center()
      : hd
        ? { x: hd.x, y: hd.y }
        : target.center();

    const desiredAng = Math.atan2(targetPt.y - sh.y, targetPt.x - sh.x);
    const curAng = Math.atan2(this.aimY - sh.y, this.aimX - sh.x);
    let angErr = Math.abs(desiredAng - curAng);
    if (angErr > Math.PI) angErr = Math.PI * 2 - angErr;

    const w = bot.weapon;
    const def = w.def;

    if (w.isMelee) {
      if (dist <= def.range + 6) {
        cmd.fire = true;
        cmd.firePressed = true;
      }
      return;
    }

    if (dist > def.range * 0.94) return;
    if (def.kind === 'shotgun' && dist > 460) return;

    if (!this.hasSight(world, sh.x, sh.y, targetPt.x, targetPt.y)) return;

    const tolerance =
      def.id === 'sniper' ? 0.085 : def.kind === 'shotgun' || def.id === 'flamer' ? 0.25 : 0.17;
    if (angErr > tolerance) return;

    const t = this.tuning;
    if (def.auto) {
      if (def.id === 'flamer' || dist <= 340) {
        cmd.fire = true;
        cmd.firePressed = true;
      } else {
        if (this.burstPauseT > 0) return;
        if (this.burstT <= 0) {
          this.burstT = rand(t.burstMin, t.burstMax);
        }
        cmd.fire = true;
        cmd.firePressed = true;
        if (this.burstT <= dt * 1.5) {
          this.burstPauseT = rand(t.burstPauseMin, t.burstPauseMax);
        }
      }
    } else if (this.semiCd <= 0) {
      cmd.fire = true;
      cmd.firePressed = true;
      const extra = rand(t.semiExtraMin, t.semiExtraMax) * (def.id === 'sniper' ? 1.35 : 1.0);
      this.semiCd = def.interval + extra;
    }
  }
}

// Re-export GRENADE_THROW_SPEED reference check not needed externally; keep clean unused-free imports
void GRENADE_THROW_SPEED;
