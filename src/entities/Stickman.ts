import {
  GRAVITY,
  MAX_FALL,
  bodyRect,
  moveBody,
  probeWall,
  rectFree,
  type Body,
  type Rect,
  type Solid,
} from '../core/Physics';
import {
  TEAM_COLORS,
  clamp,
  type GameEvent,
  type GrenadeKind,
  type PlayerCommand,
  type TeamId,
  type Vec2,
  type WeaponId,
} from '../core/types';
import type { KitDef } from '../data/kits';
import { hidesDefaultEye, resolveSkinColor, type HeadGear, type SkinLoadout } from '../data/skins';
import { BackGearSim, drawBackGearBehind, drawBackGearCollar } from './BackGear';
import { GUN_GAME_LADDER, WEAPONS, WeaponState, drawWeapon } from './Weapon';
import { drawCarriedFlag } from './WorldObjects';

export const STAND_H = 60;
export const CROUCH_H = 32;
export const BODY_W = 20;
export const RUN_SPEED = 330;
const CROUCH_SPEED = 125;
const JUMP_V = 830;
const DJUMP_V = 770;
const COYOTE = 0.09;
const JUMP_BUFFER = 0.1;
const ROLL_TIME = 0.38;
const ROLL_RECOVER_TIME = 0.1;
const ROLL_SPEED = 590;
export const ROLL_CD = 1.0;
export const ADS_MOVE_MULT = 0.88;
export const CROUCH_SPREAD_MULT = 0.72;
export const ADS_SPREAD_MULT = 0.6;
export const CROUCH_ADS_SPREAD_MULT = 0.34;
export const AIR_ADS_SPREAD_MULT = 0.84;

/** Shared WYSIWYG weapon spread calculation (Normal > Crouch > ADS > Crouch + ADS; airborne stays looser). */
export function computeWeaponSpread(p: Stickman): number {
  const d = p.weapon.def;
  const speedN = Math.min(1, Math.abs(p.vx) / RUN_SPEED);
  let spread = d.spread + p.bloom + d.moveSpread * speedN;
  const airborne = !p.grounded && p.onWall === 0 && !p.onLadder;
  if (airborne) {
    spread += d.moveSpread * 0.8 + 0.014;
    if (p.aiming) spread *= AIR_ADS_SPREAD_MULT;
    return spread;
  }
  if (p.crouching && p.aiming) return spread * CROUCH_ADS_SPREAD_MULT;
  if (p.aiming) return spread * ADS_SPREAD_MULT;
  if (p.crouching) return spread * CROUCH_SPREAD_MULT;
  return spread;
}

/** Per-shot bloom buildup multiplier (lowest when Crouch + ADS grounded for crisp tap-fire & peek bursts). */
export function computeShotBloomStep(p: Stickman): number {
  const d = p.weapon.def;
  const groundedAds = p.aiming && p.grounded;
  if (p.crouching && groundedAds) return d.bloom * 0.45;
  if (groundedAds) return d.bloom * 0.74;
  if (p.crouching) return d.bloom * 0.78;
  return d.bloom;
}

/** Visual recoil kick factor scaled by stance. */
export function computeShotRecoil(p: Stickman): number {
  const groundedAds = p.aiming && p.grounded;
  if (p.crouching && groundedAds) return 0.5;
  if (p.crouching || groundedAds) return 0.72;
  return 1;
}
const WALL_COYOTE = 0.12;
const WALL_JUMP_LOCK = 0.15;
const WALL_DETACH_JUMP_TIME = 0.22;
const WALL_DETACH_DROP_TIME = 0.18;
const CLIMB_SPEED = 210;
const LADDER_SPEED = 230;
const WALLJUMP_X = 480;
const WALLJUMP_Y = 790;
export const SLASH_TIME = 0.26;
export const REGEN_DELAY = 4;
const REGEN_RATE = 45;

export interface CollisionMap {
  solids: Solid[];
  ladders: Rect[];
}

type Emit = (e: GameEvent) => void;

export class Stickman implements Body {
  id: number;
  name: string;
  team: TeamId;
  isBot: boolean;
  skin: SkinLoadout;
  kit: KitDef;

  x = 0;
  y = 0;
  w = BODY_W;
  h = STAND_H;
  vx = 0;
  vy = 0;

  alive = false;
  disconnected = false;
  isAdmin = false;
  hp = 100;
  maxHp = 100;
  shield = 0;
  maxShield = 100;
  lastHitTime = -99;
  spawnProtect = 0;
  respawnT = 0;
  flash = 0;

  grounded = false;
  ground: Solid | null = null;
  coyote = 0;
  jumpBuf = 0;
  jumpsUsed = 0;
  jumpCut = true;
  crouching = false;
  aiming = false;
  rolling = false;
  rollT = 0;
  rollDir = 1;
  rollCd = 0;
  rollRecoverT = 0;
  rollGhostCd = 0;
  rollGhosts: { pose: Pose; life: number; maxLife: number }[] = [];
  onWall = 0;
  wallAnchorT = 0;
  wallCoyote = 0;
  lastWallDir = 0;
  wallJumpLockDir = 0;
  wallDetachT = 0;
  wallDetachDur = WALL_DETACH_JUMP_TIME;
  wallDetachDir = 0;
  wallDetachJump = false;
  onLadder = false;
  dropT = 0;
  wallJumpLock = 0;
  climbPhase = 0;

  hasJetpack = false;
  jetpacking = false;
  jetpackHeat = 0; // 0..1 continuous thrust heat
  jetpackOverheated = false;
  private jetpackEmitT = 0;
  hasPrimary = true;
  hasKnife = true;
  hasTurret = false;
  grenades = 1;
  smokeGrenades = 1;
  killStreak = 0;
  hasNuke = false;
  gunGame = false;
  gunTier = 0;
  mirrorWeapon: WeaponId | null = null;
  carryingFlag: 0 | 1 | 2 = 0;
  /** Remaining Flamethrower burn DoT duration (sec), tick timer, and attacker ID. */
  burnT = 0;
  burnTickT = 0;
  burnAttackerId = -1;

  facing = 1;
  aim = 0;
  aimX = 0;
  aimY = 0;

  weapons: WeaponState[];
  slot = 0;
  switchT = 0;
  slashT = -1;
  slashHitDone = true;
  triggerBuf = 0;
  recoil = 0;
  bloom = 0;

  runPhase = 0;
  time = 0;
  backSim = new BackGearSim();

  // Purely visual procedural animation state (zero impact on physics, hitboxes, or netcode)
  visualSquash = 0; // <0 = jump stretch, >0 = landing squash
  private squashV = 0;
  leanSmooth = 0;
  visualRecoil = 0;
  private visualRecoilV = 0;
  private prevVisualRecoilSrc = 0;
  private prevAnimGrounded = true;
  private prevAnimVy = 0;
  jetpackSmooth = 0;
  deployT = 0; // 0.34 -> 0 turret deploy crouch/plant gesture
  throwT = 0; // 0.28 -> 0 grenade / knife throw follow-through
  private readonly _poseIn: PoseInput = {
    x: 0,
    y: 0,
    facing: 1,
    aim: 0,
    crouch: false,
    roll: -1,
    rollDir: 1,
    rollRecover: 0,
    wallDetach: 0,
    wallDetachDir: 0,
    wallDetachJump: false,
    runPhase: 0,
    speed: 0,
    grounded: true,
    vy: 0,
    wall: 0,
    ladder: false,
    holster: false,
    climbPhase: 0,
    weapon: 'ar',
    heldGrenade: null,
    slash: -1,
    recoil: 0,
    visualRecoil: 0,
    reload: -1,
    switching: 0,
    jumpsUsed: 0,
    time: 0,
    vx: 0,
    squash: 0,
    lean: 0,
    jetpack: 0,
    deploy: 0,
    throwProg: 0,
  };

  kills = 0;
  deaths = 0;
  headshots = 0;
  nukesCalled = 0;
  damageDealt = 0;
  lastAttacker = -1;
  lastAttackerTime = -99;
  killedBy = -1;

  constructor(id: number, name: string, team: TeamId, isBot: boolean, skin: SkinLoadout, kit: KitDef) {
    this.id = id;
    this.name = name;
    this.team = team;
    this.isBot = isBot;
    this.skin = skin;
    this.kit = kit;
    this.weapons = [new WeaponState(kit.primary), new WeaponState(kit.secondary), new WeaponState('knife')];
  }

  get weapon(): WeaponState {
    return this.weapons[this.slot <= 2 ? this.slot : 0];
  }

  get isHoldingGrenade(): boolean {
    return this.slot === 3 || this.slot === 4;
  }

  get heldGrenadeKind(): GrenadeKind | null {
    return this.slot === 3 ? 'frag' : this.slot === 4 ? 'smoke' : null;
  }

  get moveSpeedMult(): number {
    const base = this.isHoldingGrenade ? 1.08 : this.weapon.def.moveMult;
    const kitBonus = this.gunGame || this.mirrorWeapon !== null ? 1 : (this.kit.speedBonus ?? 1);
    const flagPenalty = this.carryingFlag !== 0 ? 0.9 : 1;
    return base * kitBonus * flagPenalty;
  }

  /** Equips the single mirrored weapon for FFA Mirror, stripping secondary/gadgets/shield for pure gunplay. */
  applyMirrorWeapon(wid: WeaponId): void {
    this.mirrorWeapon = wid;
    this.shield = 0;
    this.grenades = 0;
    this.smokeGrenades = 0;
    this.hasNuke = false;
    this.hasJetpack = false;
    this.jetpacking = false;
    this.hasTurret = false;
    this.bloom = 0;
    if (wid === 'knife') {
      this.hasPrimary = false;
      this.hasKnife = true;
      this.weapons = [new WeaponState('knife'), new WeaponState('knife'), new WeaponState('knife')];
      this.slot = 2;
    } else {
      this.hasPrimary = true;
      this.hasKnife = false;
      this.weapons = [new WeaponState(wid), new WeaponState(wid), new WeaponState('knife')];
      this.slot = 0;
    }
    this.switchT = 0.14;
  }

  /** Equips the exact Gun Game ladder weapon for `tier` (0..GUN_GAME_LADDER.length-1), stripping grenades/shield/nukes. */
  applyGunGameTier(tier: number, instant = false): void {
    const clamped = Math.max(0, Math.min(GUN_GAME_LADDER.length - 1, tier));
    this.gunTier = clamped;
    const wid = GUN_GAME_LADDER[clamped];
    this.grenades = 0;
    this.smokeGrenades = 0;
    this.hasNuke = false;
    this.hasJetpack = false;
    this.jetpacking = false;
    this.hasTurret = false;
    this.hasKnife = true;
    this.bloom = 0;
    if (wid === 'knife') {
      this.hasPrimary = false;
      this.weapons = [new WeaponState('knife'), new WeaponState('knife'), new WeaponState('knife')];
      this.slot = 2;
    } else {
      this.hasPrimary = true;
      this.weapons = [new WeaponState(wid), new WeaponState(wid), new WeaponState('knife')];
      this.slot = 0;
    }
    this.switchT = instant ? 0.06 : 0.18;
  }

  spawn(x: number, y: number): void {
    this.x = x;
    this.y = y;
    this.vx = 0;
    this.vy = 0;
    this.alive = true;
    this.hp = this.maxHp;
    this.shield = this.kit.startShield ?? 0;
    this.spawnProtect = 1.5;
    this.h = STAND_H;
    this.crouching = false;
    this.aiming = false;
    this.rolling = false;
    this.rollRecoverT = 0;
    this.rollGhosts.length = 0;
    this.onWall = 0;
    this.wallCoyote = 0;
    this.lastWallDir = 0;
    this.wallJumpLockDir = 0;
    this.wallDetachT = 0;
    this.onLadder = false;
    this.rollCd = 0;
    this.slot = 0;
    this.switchT = 0.2;
    this.slashT = -1;
    this.bloom = 0;
    this.hasJetpack = false;
    this.jetpacking = false;
    this.jetpackHeat = 0;
    this.jetpackOverheated = false;
    this.hasPrimary = true;
    this.hasKnife = true;
    this.hasTurret = false;
    this.grenades = this.gunGame || this.mirrorWeapon !== null ? 0 : (this.kit.startFrags ?? 1);
    this.smokeGrenades = this.gunGame || this.mirrorWeapon !== null ? 0 : (this.kit.startSmokes ?? 1);
    this.killStreak = 0;
    this.carryingFlag = 0;
    this.burnT = 0;
    this.burnTickT = 0;
    this.burnAttackerId = -1;
    this.visualSquash = -0.14;
    this.squashV = 0;
    this.leanSmooth = 0;
    this.visualRecoil = 0;
    this.visualRecoilV = 0;
    this.prevVisualRecoilSrc = 0;
    this.prevAnimGrounded = false;
    this.prevAnimVy = 0;
    this.jetpackSmooth = 0;
    this.deployT = 0;
    this.throwT = 0;
    this.backSim.reset();
    if (this.gunGame) {
      this.shield = 0;
      this.applyGunGameTier(this.gunTier, false);
    } else if (this.mirrorWeapon !== null) {
      this.applyMirrorWeapon(this.mirrorWeapon);
    } else {
      this.weapons = [new WeaponState(this.kit.primary), new WeaponState(this.kit.secondary), new WeaponState('knife')];
    }
  }

  // ------------------------------------------------------------- geometry
  shoulder(): Vec2 {
    if (this.rolling) return { x: this.x, y: this.y - 16 };
    return { x: this.x, y: this.y - (this.crouching ? 16 : 41) };
  }

  /** Head hitbox (null while rolling – tucked). */
  head(): { x: number; y: number; r: number } | null {
    if (this.rolling) return null;
    return { x: this.x + this.facing * (this.crouching ? 4 : 1), y: this.y - this.h + 8, r: 8.5 };
  }

  bodyHit(): Rect {
    if (this.rolling) return { x: this.x - 10, y: this.y - 30, w: 20, h: 30 };
    return { x: this.x - 9, y: this.y - this.h + 15, w: 18, h: this.h - 15 };
  }

  center(): Vec2 {
    return { x: this.x, y: this.y - this.h / 2 };
  }

  muzzle(): Vec2 {
    const s = this.shoulder();
    const d = this.weapon.def;
    const len = d.grip + d.muzzle;
    return { x: s.x + Math.cos(this.aim) * len, y: s.y + Math.sin(this.aim) * len };
  }

  /** Weapons remain unholstered on both ladders and walls for full 360° aiming & shooting while climbing. */
  get holstered(): boolean {
    return false;
  }

  canFire(): boolean {
    return this.alive && !this.rolling && this.switchT <= 0 && !this.holstered;
  }

  /** Soft ADS is eligible for ranged firearms/launchers, never Knife, Flamethrower, Grenades, or during Dodge Rolls. */
  canAds(): boolean {
    return !this.rolling && !this.isHoldingGrenade && !this.weapon.isMelee && this.weapon.def.id !== 'flamer';
  }

  private canStand(solids: Solid[]): boolean {
    return rectFree({ x: this.x - this.w / 2, y: this.y - STAND_H, w: this.w, h: STAND_H }, solids);
  }

  private findLadder(ladders: Rect[]): Rect | null {
    for (const l of ladders) {
      if (this.x >= l.x - 4 && this.x <= l.x + l.w + 4 && this.y >= l.y - 2 && this.y - this.h <= l.y + l.h) return l;
    }
    return null;
  }

  // ------------------------------------------------------------- movement
  update(cmd: PlayerCommand, dt: number, map: CollisionMap, emit: Emit): void {
    this.time += dt;
    if (!this.alive) return;
    const solids = map.solids;

    this.coyote -= dt;
    this.jumpBuf -= dt;
    this.rollCd -= dt;
    this.rollRecoverT = Math.max(0, this.rollRecoverT - dt);
    this.wallDetachT = Math.max(0, this.wallDetachT - dt);
    this.wallCoyote = Math.max(0, this.wallCoyote - dt);
    this.dropT -= dt;
    this.spawnProtect -= dt;
    this.wallAnchorT -= dt;
    this.wallJumpLock = Math.max(0, this.wallJumpLock - dt);
    this.flash -= dt;

    // Update lightweight dodge-roll afterimage ghosts
    for (let i = this.rollGhosts.length - 1; i >= 0; i--) {
      this.rollGhosts[i].life -= dt;
      if (this.rollGhosts[i].life <= 0) this.rollGhosts.splice(i, 1);
    }

    // regen
    if (this.hp < this.maxHp && this.time - this.lastHitTime > REGEN_DELAY) {
      this.hp = Math.min(this.maxHp, this.hp + REGEN_RATE * dt);
    }

    // aim
    this.aimX = cmd.aimX;
    this.aimY = cmd.aimY;
    const sh = this.shoulder();
    this.aim = Math.atan2(cmd.aimY - sh.y, cmd.aimX - sh.x);
    if (!this.rolling) this.facing = cmd.aimX >= this.x ? 1 : -1;
    // Soft ADS stays active through hops/falls (no jarring snap) but pauses during rolls, knife, flamer, or held grenades
    this.aiming = Boolean(cmd.ads) && this.canAds();

    const ladder = this.findLadder(map.ladders);
    const moveDir = Math.sign(cmd.moveX);
    const wallSolid = moveDir !== 0 && !this.onLadder && !this.rolling ? probeWall(this, moveDir, solids, true) : null;
    const ladderAbove = ladder !== null && this.y > ladder.y + 4;
    const pushingAwayFromWall = (this.onWall !== 0 || this.wallCoyote > 0) && moveDir === -this.lastWallDir;
    const jumpReq =
      cmd.jump ||
      (cmd.upPressed && !ladderAbove && !this.onLadder && ((!wallSolid && this.onWall === 0) || pushingAwayFromWall));
    if (jumpReq) this.jumpBuf = JUMP_BUFFER;

    // dodge roll
    if (cmd.roll && this.rollCd <= 0 && !this.rolling && !this.onLadder) {
      this.rolling = true;
      this.aiming = false;
      this.rollT = ROLL_TIME;
      this.rollDir = moveDir || this.facing;
      this.facing = this.rollDir;
      this.rollCd = ROLL_TIME + ROLL_CD;
      this.rollRecoverT = 0;
      this.rollGhostCd = 0.03;
      this.onWall = 0;
      this.wallDetachT = 0;
      this.h = CROUCH_H;
      this.slashT = -1;
      emit({ type: 'roll', id: this.id });
    }

    let ignoreOneWay = this.dropT > 0;
    const prevWall = this.onWall;

    if (this.rolling) {
      this.rollT -= dt;
      this.rollGhostCd -= dt;
      if (this.rollGhostCd <= 0 && this.rollT > 0.08) {
        this.rollGhostCd = 0.095;
        if (this.rollGhosts.length >= 2) this.rollGhosts.shift();
        this.rollGhosts.push({ pose: computePose(this.poseInput()), life: 0.14, maxLife: 0.14 });
      }
      const p = 1 - this.rollT / ROLL_TIME;
      this.vx = this.rollDir * ROLL_SPEED * (1 - 0.45 * p);
      this.vy = Math.min(this.vy + GRAVITY * dt, MAX_FALL);
      if (this.rollT <= 0) {
        this.rolling = false;
        this.rollRecoverT = ROLL_RECOVER_TIME;
        this.vx *= 0.55;
        if (this.canStand(solids) && !cmd.down) {
          this.h = STAND_H;
          this.crouching = false;
        } else {
          this.crouching = true;
        }
        emit({ type: 'rollend', id: this.id });
      }
    } else {
      // ---- ladder transitions
      if (this.onLadder && !ladder) this.onLadder = false;
      if (!this.onLadder && ladder) {
        if ((cmd.up && this.y > ladder.y + 4) || (cmd.down && this.grounded && ladder.y + ladder.h > this.y + 4)) {
          this.onLadder = true;
          if (this.crouching && this.canStand(solids)) {
            this.crouching = false;
            this.h = STAND_H;
          }
        }
      }
      if (this.onLadder) {
        if (this.jumpBuf > 0 && cmd.jump) {
          this.onLadder = false;
        } else if (moveDir !== 0 && !cmd.up && !cmd.down) {
          this.onLadder = false;
        }
      }

      // ---- wall transitions
      const canLatchWall = !this.onLadder && wallSolid && (!this.grounded || cmd.up) && (this.wallJumpLock <= 0 || moveDir !== this.wallJumpLockDir);
      if (canLatchWall) {
        if (this.onWall !== moveDir) {
          this.onWall = moveDir;
          this.wallDetachT = 0;
          this.jumpsUsed = 0;
          if (this.crouching && this.canStand(solids)) {
            this.crouching = false;
            this.h = STAND_H;
          }
        }
        this.lastWallDir = this.onWall;
        this.wallCoyote = WALL_COYOTE;
      } else {
        if (prevWall !== 0 && !this.grounded) {
          // Keep wall-jump coyote grace window alive so pressing away then Jump still kicks off!
          this.lastWallDir = prevWall;
          this.wallCoyote = WALL_COYOTE;
          if (this.jumpBuf <= 0) {
            this.wallDetachDir = -prevWall;
            this.wallDetachDur = WALL_DETACH_DROP_TIME;
            this.wallDetachT = WALL_DETACH_DROP_TIME;
            this.wallDetachJump = false;
            this.vx = -prevWall * 145;
            emit({ type: 'wallpush', id: this.id, wallDir: prevWall, jump: false });
          }
        }
        this.onWall = 0;
      }

      // Execute crisp diagonal sideways wall-jump (from wall OR within 0.12s wall-coyote grace window)
      const doWallJump = !this.onLadder && !this.grounded && this.jumpBuf > 0 && (this.onWall !== 0 || this.wallCoyote > 0);
      if (doWallJump) {
        const wDir = this.onWall !== 0 ? this.onWall : this.lastWallDir;
        this.vx = -wDir * WALLJUMP_X;
        this.vy = -WALLJUMP_Y;
        this.onWall = 0;
        this.wallCoyote = 0;
        this.jumpsUsed = 1;
        this.jumpBuf = 0;
        this.jumpCut = false;
        this.wallJumpLock = WALL_JUMP_LOCK;
        this.wallJumpLockDir = wDir;
        this.wallDetachDir = -wDir;
        this.wallDetachDur = WALL_DETACH_JUMP_TIME;
        this.wallDetachT = WALL_DETACH_JUMP_TIME;
        this.wallDetachJump = true;
        this.facing = -wDir;
        emit({ type: 'wallpush', id: this.id, wallDir: wDir, jump: true });
        emit({ type: 'jump', id: this.id, double: false });
      } else if (this.onLadder && ladder) {
        const cx = ladder.x + ladder.w / 2;
        this.vy = cmd.up ? -LADDER_SPEED : cmd.down ? LADDER_SPEED : 0;
        this.vx = moveDir === 0 ? (cx - this.x) * 12 : moveDir * 60;
        if (this.vy !== 0) this.climbPhase += dt * 14;
        this.jumpsUsed = 0;
        this.jumpCut = true;
        const bottom = ladder.y + ladder.h;
        ignoreOneWay = this.y < bottom - 2;
        if (this.y <= ladder.y + 1 && cmd.up) {
          this.y = ladder.y;
          this.vy = 0;
          this.onLadder = false;
        }
      } else if (this.onWall !== 0) {
        const dir = this.onWall;
        const upper = probeWall(this, dir, solids, false, 0, this.h - 14);
        this.jumpCut = true;
        if (cmd.up && !upper) {
          // mantle over the top of the wall
          this.vy = -560;
          this.vx = dir * 170;
          this.onWall = 0;
          this.wallCoyote = 0;
          this.jumpsUsed = 1;
          this.wallJumpLock = 0.14;
          this.wallJumpLockDir = -dir;
        } else {
          this.vy = cmd.up ? -CLIMB_SPEED : cmd.down ? CLIMB_SPEED * 1.4 : 0;
          this.vx = dir * 40;
          if (this.vy !== 0) this.climbPhase += dt * 12;
        }
      } else {
        // ---- regular ground / air movement
        if (cmd.down && this.grounded) {
          if (!this.crouching) {
            this.crouching = true;
            this.h = CROUCH_H;
          }
        } else if (this.crouching && this.canStand(solids)) {
          this.crouching = false;
          this.h = STAND_H;
        }

        const crouchMult = this.gunGame || this.mirrorWeapon !== null ? 1 : (this.kit.crouchSpeedBonus ?? 1);
        const adsMove = this.aiming && this.grounded && !this.crouching ? ADS_MOVE_MULT : 1;
        const speed = (this.crouching ? CROUCH_SPEED * crouchMult : RUN_SPEED * adsMove) * this.moveSpeedMult;
        // Briefly dampen air-control BACK toward the kicked wall so the wall-jump arc clears cleanly
        const pushingBackToWall = this.wallJumpLock > 0 && moveDir === this.wallJumpLockDir;
        const target = pushingBackToWall ? this.vx : cmd.moveX * speed;
        let accel: number;
        if (this.grounded) {
          accel = target !== 0 && Math.sign(target) === Math.sign(this.vx) && Math.abs(target) >= Math.abs(this.vx) ? 3600 : 5600;
        } else {
          accel = pushingBackToWall ? 400 : target === 0 ? 900 : 2600;
        }
        const dv = target - this.vx;
        const step = accel * dt;
        this.vx += Math.abs(dv) <= step ? dv : Math.sign(dv) * step;

        this.vy = Math.min(this.vy + GRAVITY * dt, MAX_FALL);

        // Jetpack thrust: hold Space AFTER double jump (infinite fuel, with overheat)
        if (this.hasJetpack) {
          if (this.jetpackOverheated) {
            this.jetpacking = false;
            this.jetpackHeat = Math.max(0, this.jetpackHeat - dt * 0.56); // ~1.8s lockout cool
            this.jetpackEmitT -= dt;
            if (this.jetpackEmitT <= 0) {
              this.jetpackEmitT = 0.14;
              emit({ type: 'jetpack', id: this.id, x: this.x - this.facing * 6, y: this.y - 26 });
            }
            if (this.jetpackHeat <= 0) this.jetpackOverheated = false;
          } else if (!this.grounded && this.jumpsUsed >= 2 && cmd.spaceHeld) {
            this.jetpacking = true;
            this.vy = Math.max(this.vy - 3100 * dt, -430);
            this.jumpCut = true;
            this.jetpackHeat = Math.min(1, this.jetpackHeat + dt * 0.37); // ~2.7s continuous thrust
            if (this.jetpackHeat >= 1) this.jetpackOverheated = true;
            this.jetpackEmitT -= dt;
            if (this.jetpackEmitT <= 0) {
              this.jetpackEmitT = 0.045;
              emit({ type: 'jetpack', id: this.id, x: this.x - this.facing * 6, y: this.y - 24 });
            }
          } else {
            this.jetpacking = false;
            this.jetpackHeat = Math.max(0, this.jetpackHeat - dt * 0.38);
          }
        } else {
          this.jetpacking = false;
        }

        if (this.vy < -200 && !cmd.jumpHeld && !this.jumpCut) {
          this.vy *= 0.5;
          this.jumpCut = true;
        }

        // Double-tap S drop-through on one-way platforms (keeps classic S + Space right below intact!)
        if (cmd.dropDown && this.grounded && this.ground?.oneWay) {
          this.dropT = 0.22;
          this.y += 1;
          ignoreOneWay = true;
          this.crouching = false;
          this.h = STAND_H;
        }

        if (this.jumpBuf > 0) {
          if (this.grounded && cmd.down && this.ground?.oneWay) {
            this.dropT = 0.22;
            this.jumpBuf = 0;
            this.y += 1;
            ignoreOneWay = true;
            this.crouching = false;
            this.h = STAND_H;
          } else if (this.grounded || this.coyote > 0) {
            if (this.crouching && this.canStand(solids)) {
              this.crouching = false;
              this.h = STAND_H;
            }
            this.vy = -JUMP_V;
            this.jumpsUsed = 1;
            this.coyote = 0;
            this.jumpBuf = 0;
            this.jumpCut = false;
            this.grounded = false;
            emit({ type: 'jump', id: this.id, double: false });
          } else if (this.jumpsUsed < 2) {
            this.vy = -DJUMP_V;
            this.jumpsUsed = 2;
            this.jumpBuf = 0;
            this.jumpCut = false;
            emit({ type: 'jump', id: this.id, double: true });
          }
        }
      }
    }

    const wasGrounded = this.grounded;
    const prevVy = this.vy;
    const res = moveBody(this, dt, solids, ignoreOneWay);
    this.grounded = res.grounded;
    this.ground = res.ground;
    if (this.grounded) {
      this.coyote = COYOTE;
      this.jumpsUsed = 0;
      this.jetpacking = false;
      this.wallDetachT = 0;
      if (this.onLadder && cmd.down) this.onLadder = false;
      if (!wasGrounded && prevVy > 340) emit({ type: 'land', id: this.id, speed: prevVy });
    } else if (this.coyote <= 0 && this.jumpsUsed === 0 && !this.onLadder && this.onWall === 0) {
      this.jumpsUsed = 1;
    }
    if (this.grounded && !this.crouching && !this.rolling) this.runPhase += Math.abs(this.vx) * dt * 0.052;
  }

  updateWeapons(dt: number, emit: Emit): void {
    for (const w of this.weapons) w.cooldown -= dt;
    this.switchT -= dt;
    this.triggerBuf -= dt;
    if (this.slashT >= 0) {
      this.slashT += dt / SLASH_TIME;
      if (this.slashT >= 1) this.slashT = -1;
    }
    const groundedAds = this.aiming && this.grounded;
    const recoilRec = this.crouching && groundedAds ? 14 : this.crouching || groundedAds ? 11.5 : 9;
    const bloomRec = this.crouching && groundedAds ? 0.3 : this.crouching ? 0.21 : groundedAds ? 0.2 : 0.14;
    this.recoil = Math.max(0, this.recoil - dt * recoilRec);
    this.bloom = Math.max(0, this.bloom - dt * bloomRec);
    if (this.isHoldingGrenade) return;
    const w = this.weapon;
    if (w.reloading) {
      const reloadRate = this.mirrorWeapon !== null ? 1 : 1 / (this.kit.reloadMult ?? 1);
      w.reloadT -= dt * reloadRate;
      if (w.reloadT <= 0) {
        w.finishReload();
        if (this.mirrorWeapon !== null && !w.isMelee) {
          w.reserve = w.def.reserve;
        }
        emit({ type: 'reload', id: this.id });
      }
    }
  }

  switchTo(slot: number, emit: Emit): void {
    if (slot === this.slot || slot < 0 || slot > 4) return;
    if (slot === 3 && this.grenades <= 0) return;
    if (slot === 4 && this.smokeGrenades <= 0) return;
    if (!this.isHoldingGrenade) this.weapon.cancelReload();
    this.slot = slot;
    this.switchT = slot >= 3 ? 0.15 : this.weapon.def.draw;
    this.slashT = -1;
    emit({ type: 'switch', id: this.id });
  }

  /**
   * Advances purely visual procedural motion springs (squash/stretch, velocity lean,
   * snappy per-weapon recoil spring, jetpack tilt, turret deploy & throw arcs).
   * Safe to run for local, bot, and remote stickmen; zero allocations, zero hitbox impact.
   */
  stepVisualAnim(dt: number): void {
    const sDt = clamp(dt, 1 / 240, 1 / 25);

    // Detect jump takeoff & landing transitions automatically (works for local, bots & remote snapshots)
    if (this.prevAnimGrounded && !this.grounded && this.vy < -180 && !this.onLadder && this.onWall === 0) {
      // Elastic vertical stretch on jump takeoff
      this.visualSquash = Math.min(this.visualSquash, -0.2);
      this.squashV = Math.min(this.squashV, -1.7);
    } else if (!this.prevAnimGrounded && this.grounded && this.prevAnimVy > 160) {
      // Landing squash scaled by impact velocity
      const impact = clamp((this.prevAnimVy - 140) / 860, 0.07, 0.34);
      this.visualSquash = Math.max(this.visualSquash, impact);
      this.squashV = Math.max(this.squashV, impact * 5.5);
    } else if (!this.grounded && this.jumpsUsed >= 2 && this.prevAnimVy > -120 && this.vy < -420) {
      // Double-jump air kick stretch
      this.visualSquash = -0.22;
      this.squashV = -1.9;
    }
    this.prevAnimGrounded = this.grounded;
    this.prevAnimVy = this.vy;

    // Damped elastic spring back to neutral squash=0
    this.squashV += (-this.visualSquash * 210 - this.squashV * 17) * sDt;
    this.visualSquash = clamp(this.visualSquash + this.squashV * sDt, -0.32, 0.38);
    if (Math.abs(this.visualSquash) < 0.002 && Math.abs(this.squashV) < 0.01) {
      this.visualSquash = 0;
      this.squashV = 0;
    }

    // Smooth torso lean tracking horizontal velocity (including air momentum & jetpack vector)
    const speedNorm = clamp(this.vx / RUN_SPEED, -1.25, 1.25);
    const targetLean = this.onLadder || this.onWall !== 0 || this.crouching || this.rolling
      ? 0
      : this.jetpacking
        ? speedNorm * 1.45
        : this.grounded
          ? speedNorm
          : speedNorm * 0.72;
    const leanK = 1 - Math.exp(-sDt * (this.grounded ? 14 : 9));
    this.leanSmooth += (targetLean - this.leanSmooth) * leanK;

    // Smooth jetpack thrust posture blend
    const jpTarget = this.jetpacking ? 1 : 0;
    this.jetpackSmooth += (jpTarget - this.jetpackSmooth) * (1 - Math.exp(-sDt * 13));
    if (this.jetpackSmooth < 0.005 && jpTarget === 0) this.jetpackSmooth = 0;

    // Per-weapon visual recoil spring (auto-detects shots via recoil rise for both local & remote players)
    const rProf = weaponRecoilVisual(this.weapon.def.id);
    if (this.recoil > this.prevVisualRecoilSrc + 0.04) {
      const kick = clamp(this.recoil, 0.35, 1.15);
      this.visualRecoil = Math.min(1.4, this.visualRecoil * 0.45 + kick);
      this.visualRecoilV = Math.max(this.visualRecoilV, kick * 10);
    }
    this.prevVisualRecoilSrc = this.recoil;
    this.visualRecoilV += (-this.visualRecoil * rProf.stiffness - this.visualRecoilV * rProf.damping) * sDt;
    this.visualRecoil = clamp(this.visualRecoil + this.visualRecoilV * sDt, -0.18, 1.45);
    if (Math.abs(this.visualRecoil) < 0.003 && Math.abs(this.visualRecoilV) < 0.02 && this.recoil <= 0) {
      this.visualRecoil = 0;
      this.visualRecoilV = 0;
    }

    if (this.deployT > 0) this.deployT = Math.max(0, this.deployT - sDt);
    if (this.throwT > 0) this.throwT = Math.max(0, this.throwT - sDt);
  }

  /** Trigger snappy Sentry Turret crouch-and-plant gesture. */
  triggerDeployAnim(): void {
    this.deployT = 0.34;
    this.visualSquash = Math.max(this.visualSquash, 0.16);
    this.squashV = Math.max(this.squashV, 2.2);
  }

  /** Trigger snappy grenade / throwing-knife arm follow-through gesture. */
  triggerThrowAnim(): void {
    this.throwT = 0.28;
  }

  poseInput(): PoseInput {
    const w = this.weapon;
    const drawDur = this.isHoldingGrenade ? 0.15 : w.def.draw;
    const p = this._poseIn;
    p.x = this.x;
    p.y = this.y;
    p.facing = this.facing;
    p.aim = this.aim;
    p.crouch = this.crouching;
    p.roll = this.rolling ? 1 - this.rollT / ROLL_TIME : -1;
    p.rollDir = this.rollDir;
    p.rollRecover = this.rollRecoverT > 0 ? clamp(this.rollRecoverT / ROLL_RECOVER_TIME, 0, 1) : 0;
    p.wallDetach = this.wallDetachT > 0 ? clamp(this.wallDetachT / this.wallDetachDur, 0, 1) : 0;
    p.wallDetachDir = this.wallDetachDir;
    p.wallDetachJump = this.wallDetachJump;
    p.runPhase = this.runPhase;
    p.speed = clamp(Math.abs(this.vx) / RUN_SPEED, 0, 1.3);
    p.grounded = this.grounded;
    p.vy = this.vy;
    p.wall = this.onWall;
    p.ladder = this.onLadder;
    p.holster = this.holstered;
    p.climbPhase = this.climbPhase;
    p.weapon = w.def.id;
    p.heldGrenade = !this.holstered && !this.rolling ? this.heldGrenadeKind : null;
    p.slash = this.slashT;
    p.recoil = this.recoil;
    p.visualRecoil = this.visualRecoil > 0 || this.visualRecoil < -0.005 ? this.visualRecoil : this.recoil;
    p.reload = !this.isHoldingGrenade && w.reloading ? w.reloadProgress : -1;
    p.switching = this.switchT > 0 ? clamp(this.switchT / drawDur, 0, 1) : 0;
    p.jumpsUsed = this.jumpsUsed;
    p.time = this.time;
    p.vx = this.vx;
    p.squash = this.visualSquash;
    p.lean = this.leanSmooth;
    p.jetpack = this.jetpackSmooth;
    p.deploy = this.deployT > 0 ? clamp(1 - this.deployT / 0.34, 0, 1) : 0;
    p.throwProg = this.throwT > 0 ? clamp(1 - this.throwT / 0.28, 0, 1) : 0;
    return p;
  }

  rect(): Rect {
    return bodyRect(this);
  }
}

// ============================================================ pose & render

export interface PoseInput {
  x: number;
  y: number;
  facing: number;
  aim: number;
  crouch: boolean;
  roll: number;
  rollDir: number;
  rollRecover?: number; // 1 -> 0 post-roll unfurl blend
  wallDetach?: number; // 1 -> 0 post wall-jump / wall-detach blend
  wallDetachDir?: number; // +1 pushing right, -1 pushing left
  wallDetachJump?: boolean;
  runPhase: number;
  speed: number;
  grounded: boolean;
  vy: number;
  wall: number;
  ladder: boolean;
  holster: boolean;
  climbPhase: number;
  weapon: WeaponId;
  heldGrenade?: GrenadeKind | null;
  slash: number;
  recoil: number;
  visualRecoil?: number;
  reload: number;
  switching: number;
  jumpsUsed: number;
  time: number;
  vx: number;
  squash?: number; // <0 jump stretch, >0 landing squash
  lean?: number; // smooth horizontal velocity lean (-1.3..1.3)
  jetpack?: number; // 0..1 active jetpack thrust blend
  deploy?: number; // 0..1 turret deploy gesture progress (0 = inactive)
  throwProg?: number; // 0..1 grenade/knife throw follow-through progress (0 = inactive)
}

interface WeaponRecoilVisual {
  kickPx: number;
  riseRad: number;
  shoulderPush: number;
  stiffness: number;
  damping: number;
}

const DEFAULT_RECOIL_VIS: WeaponRecoilVisual = { kickPx: 4.6, riseRad: 0.14, shoulderPush: 1.2, stiffness: 280, damping: 19 };

const WEAPON_RECOIL_VIS: Partial<Record<WeaponId, WeaponRecoilVisual>> = {
  pistol: { kickPx: 4.6, riseRad: 0.22, shoulderPush: 0.7, stiffness: 325, damping: 20 },
  lpistol: { kickPx: 3.6, riseRad: 0.17, shoulderPush: 0.5, stiffness: 350, damping: 21 },
  mpistol: { kickPx: 3.4, riseRad: 0.15, shoulderPush: 0.65, stiffness: 360, damping: 22 },
  smg: { kickPx: 3.4, riseRad: 0.12, shoulderPush: 0.85, stiffness: 355, damping: 22 },
  ar: { kickPx: 4.8, riseRad: 0.14, shoulderPush: 1.35, stiffness: 285, damping: 19 },
  lmg: { kickPx: 5.2, riseRad: 0.15, shoulderPush: 1.7, stiffness: 255, damping: 18 },
  dmr: { kickPx: 6.4, riseRad: 0.22, shoulderPush: 1.9, stiffness: 235, damping: 17 },
  revolver: { kickPx: 6.0, riseRad: 0.34, shoulderPush: 1.65, stiffness: 215, damping: 16 },
  deagle: { kickPx: 6.4, riseRad: 0.36, shoulderPush: 1.8, stiffness: 220, damping: 16 },
  shotgun: { kickPx: 8.4, riseRad: 0.29, shoulderPush: 2.9, stiffness: 185, damping: 15 },
  sniper: { kickPx: 9.2, riseRad: 0.31, shoulderPush: 3.1, stiffness: 170, damping: 14 },
  gl: { kickPx: 8.2, riseRad: 0.24, shoulderPush: 2.8, stiffness: 175, damping: 15 },
  rpg: { kickPx: 9.2, riseRad: 0.2, shoulderPush: 3.4, stiffness: 160, damping: 14 },
  flamer: { kickPx: 1.5, riseRad: 0.04, shoulderPush: 0.65, stiffness: 260, damping: 22 },
};

function weaponRecoilVisual(id: WeaponId): WeaponRecoilVisual {
  return WEAPON_RECOIL_VIS[id] ?? DEFAULT_RECOIL_VIS;
}

export interface Pose {
  head: Vec2;
  neck: Vec2;
  hip: Vec2;
  shoulder: Vec2;
  elbowF: Vec2;
  handF: Vec2;
  elbowB: Vec2;
  handB: Vec2;
  kneeL: Vec2;
  footL: Vec2;
  kneeR: Vec2;
  footR: Vec2;
  facing: number;
  showGun: boolean;
  gun: Vec2;
  gunAngle: number;
  weapon: WeaponId;
  heldGrenade?: GrenadeKind | null;
  vx: number;
  vy?: number;
  time: number;
}

const v = (x: number, y: number): Vec2 => ({ x, y });

/** Two-bone IK; returns the middle joint. bend = +1/-1 picks the solution side. */
export function ik(a: Vec2, b: Vec2, l1: number, l2: number, bend: number): Vec2 {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const dSq = dx * dx + dy * dy;
  let d = dSq > 1e-8 ? Math.sqrt(dSq) : 0.01;
  d = clamp(d, 0.01, l1 + l2 - 0.01);
  const ang = Math.atan2(dy, dx);
  const c = clamp((l1 * l1 + d * d - l2 * l2) / (2 * l1 * d), -1, 1);
  const t = ang + Math.acos(c) * bend;
  return v(a.x + Math.cos(t) * l1, a.y + Math.sin(t) * l1);
}

function reach(a: Vec2, b: Vec2, max: number): Vec2 {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const dSq = dx * dx + dy * dy;
  if (dSq <= max * max) return b;
  const inv = max / Math.sqrt(dSq);
  return v(a.x + dx * inv, a.y + dy * inv);
}

function smoothstep(e0: number, e1: number, x: number): number {
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
}

function lerpV(a: Vec2, b: Vec2, t: number): Vec2 {
  return v(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t);
}

function lerpPose(a: Pose, b: Pose, t: number): Pose {
  return {
    head: lerpV(a.head, b.head, t),
    neck: lerpV(a.neck, b.neck, t),
    hip: lerpV(a.hip, b.hip, t),
    shoulder: lerpV(a.shoulder, b.shoulder, t),
    elbowF: lerpV(a.elbowF, b.elbowF, t),
    handF: lerpV(a.handF, b.handF, t),
    elbowB: lerpV(a.elbowB, b.elbowB, t),
    handB: lerpV(a.handB, b.handB, t),
    kneeL: lerpV(a.kneeL, b.kneeL, t),
    footL: lerpV(a.footL, b.footL, t),
    kneeR: lerpV(a.kneeR, b.kneeR, t),
    footR: lerpV(a.footR, b.footR, t),
    facing: t < 0.5 ? a.facing : b.facing,
    showGun: b.showGun && t > 0.35,
    gun: lerpV(a.gun, b.gun, t),
    gunAngle: b.gunAngle,
    weapon: b.weapon,
    heldGrenade: b.heldGrenade,
    vx: b.vx,
    vy: b.vy,
    time: b.time,
  };
}

/** Full-size athletic parkour shoulder-roll pose rotated by `ang` around center `c`. */
function buildRollCorePose(x: number, y: number, rd: number, ang: number, lift: number, p: PoseInput): Pose {
  // Full consistent bone lengths & open, readable silhouette (no shrinking/scrunching):
  // hip->neck = 19.5px, neck->head = 8.2px (head outside tuck center), legs & arms open around torso
  const hipL = v(-9.5 * rd, 7);
  const neckL = v(8.5 * rd, -2.5);
  const headL = v(16.5 * rd, -0.5);
  const shL = v(6.5 * rd, -1);

  const footLL = v(-12.5 * rd, 20);
  const footRL = v(-3.5 * rd, 21);
  const kneeLL = ik(hipL, reach(hipL, footLL, 25.8), 13, 13.5, -rd);
  const kneeRL = ik(hipL, reach(hipL, footRL, 25.8), 13, 13.5, -rd);

  const handFL = v(15 * rd, 11.5);
  const handBL = v(4 * rd, 13.5);
  const elbowFL = ik(shL, reach(shL, handFL, 21.5), 11, 11, rd);
  const elbowBL = ik(shL, reach(shL, handBL, 21.5), 11, 11, rd);

  const c = v(x, y - 24 - lift);
  const ca = Math.cos(ang);
  const sa = Math.sin(ang);
  const rot = (pt: Vec2): Vec2 => v(c.x + pt.x * ca - pt.y * sa, c.y + pt.x * sa + pt.y * ca);

  const shoulder = rot(shL);
  return {
    head: rot(headL),
    neck: rot(neckL),
    hip: rot(hipL),
    shoulder,
    elbowF: rot(elbowFL),
    handF: rot(handFL),
    elbowB: rot(elbowBL),
    handB: rot(handBL),
    kneeL: rot(kneeLL),
    footL: rot(footLL),
    kneeR: rot(kneeRL),
    footR: rot(footRL),
    facing: rd,
    showGun: false,
    gun: shoulder,
    gunAngle: 0,
    weapon: p.weapon,
    vx: p.vx,
    time: p.time,
  };
}

/** Athletic full-size dive-in / stand-up transition stance for seamless roll blending. */
function buildRollEndStance(x: number, y: number, rd: number, isEntry: boolean, p: PoseInput): Pose {
  // Full 19px torso, 8px head, full 26.5px legs
  const hip = v(x - rd * 2, y - (isEntry ? 22 : 21));
  const neck = v(x + rd * (isEntry ? 11 : 8), y - (isEntry ? 36 : 37));
  const head = v(neck.x + rd * (isEntry ? 6 : 3.5), neck.y - (isEntry ? 5.5 : 7));
  const shoulder = v(neck.x - rd * 1, neck.y + 3);
  const footL = v(x + rd * (isEntry ? 11 : 12), y);
  const footR = v(x - rd * (isEntry ? 12 : 10), y - (isEntry ? 2 : 0));
  const handF = v(shoulder.x + rd * (isEntry ? 14 : 13), shoulder.y + (isEntry ? 10 : 5));
  const handB = v(shoulder.x + rd * (isEntry ? 5 : -6), shoulder.y + (isEntry ? 13 : 8));
  return {
    head,
    neck,
    hip,
    shoulder,
    elbowF: ik(shoulder, reach(shoulder, handF, 21.5), 11, 11, rd),
    handF: reach(shoulder, handF, 21.5),
    elbowB: ik(shoulder, reach(shoulder, handB, 21.5), 11, 11, rd),
    handB: reach(shoulder, handB, 21.5),
    kneeL: ik(hip, footL, 13, 13.5, -rd),
    footL,
    kneeR: ik(hip, footR, 13, 13.5, -rd),
    footR,
    facing: rd,
    showGun: false,
    gun: shoulder,
    gunAngle: 0,
    weapon: p.weapon,
    vx: p.vx,
    time: p.time,
  };
}

export function computePose(p: PoseInput): Pose {
  const f = p.facing;
  const { x, y } = p;
  const dir = v(Math.cos(p.aim), Math.sin(p.aim));
  const def = WEAPONS[p.weapon];
  const rProf = weaponRecoilVisual(p.weapon);
  const vRec = p.visualRecoil ?? p.recoil;
  const sq = p.squash ?? 0;
  const jp = p.jetpack ?? 0;
  const deploy = p.deploy ?? 0;
  const throwProg = p.throwProg ?? 0;

  // ---- full-size parkour shoulder dodge roll (20% dive-in -> 360° open roll -> 25% smooth unroll)
  if (p.roll >= 0) {
    const rd = p.rollDir;
    const t = clamp(p.roll, 0, 1);
    const lift = Math.sin(t * Math.PI) * 4;
    // Smooth ease-in-out full 360° arc
    const spin = smoothstep(0.06, 0.94, t) * Math.PI * 2 * rd;
    const core = buildRollCorePose(x, y, rd, spin, lift, p);

    if (t < 0.2) {
      const entry = buildRollEndStance(x, y, rd, true, p);
      return lerpPose(entry, core, smoothstep(0, 0.2, t));
    }
    if (t > 0.75) {
      const exit = buildRollEndStance(x, y, rd, false, p);
      return lerpPose(core, exit, smoothstep(0.75, 1, t));
    }
    return core;
  }

  // ---- wall climb / ladder
  if (p.wall !== 0 || p.ladder) {
    const d = p.wall !== 0 ? p.wall : 0;
    const side = d !== 0 ? d : f;
    const c = Math.sin(p.climbPhase);
    const recPushX = -dir.x * vRec * rProf.shoulderPush * 0.65;
    const hip = v(x - d * 1, y - 25);
    const neck = v(x + d * 1.5 + recPushX, y - 44);
    const head = v(x + d * 2 + recPushX * 0.8 + (d === 0 ? f * 0.5 : 0), y - 52);
    const shoulder = v(neck.x, neck.y + 3);
    const reachX = d !== 0 ? d * 10 : 0;
    const footL = v(x + reachX * 0.8 - (d === 0 ? 5 : 0), y - 4 - 7 * Math.max(0, c));
    const footR = v(x + reachX * 0.8 + (d === 0 ? 5 : 0), y - 11 + 7 * Math.min(0, c));
    const kneeBend = d !== 0 ? -d : 1;
    const armBend = Math.cos(p.aim) >= 0 ? 1 : -1;
    let handF: Vec2;
    let handB: Vec2;
    let showGun = false;
    let gun = shoulder;
    let gunAngle = p.aim;

    if (p.holster) {
      handF = v(x + reachX - (d === 0 ? 6 : 0), y - 61 - 5 * c);
      handB = v(x + reachX + (d === 0 ? 6 : 0), y - 55 + 5 * c);
    } else if (p.heldGrenade) {
      // One hand holds ladder rung while the other cocks back the grenade
      handB = v(x + reachX - (d === 0 ? f * 5 : 0), y - 56 + 5 * c);
      handF = v(shoulder.x - dir.x * 5 - f * 5, shoulder.y - 7 - dir.y * 3);
      gun = handF;
    } else if (def.kind === 'knife') {
      handB = v(x + reachX - (d === 0 ? f * 5 : 0), y - 56 + 5 * c);
      if (p.slash >= 0) {
        const e = 1 - Math.pow(1 - p.slash, 3);
        const sa = p.aim + (-1.7 + 3.2 * e) * armBend;
        handF = v(shoulder.x + Math.cos(sa) * 20, shoulder.y + Math.sin(sa) * 20);
        gunAngle = sa;
      } else {
        handF = v(shoulder.x + dir.x * 14, shoulder.y + dir.y * 14 + 2);
        gunAngle = p.aim - 0.5 * armBend;
      }
      gun = handF;
      showGun = true;
    } else {
      // Back arm grips & climbs the wall/ladder while front arm aims & fires 360° cleanly aligned with muzzle()
      handB = v(x + reachX - (d === 0 ? f * 5 : 0), y - 56 + 5 * c);
      let grip = def.grip - vRec * rProf.kickPx * 0.85;
      let ang = p.aim - vRec * rProf.riseRad * 0.85 * armBend;
      if (p.reload >= 0) {
        ang = p.aim - Math.sin(p.reload * Math.PI) * 0.62 * armBend;
        grip = def.grip - 3;
      }
      if (p.switching > 0) {
        const sw = p.switching * p.switching;
        ang = p.aim + sw * 1.15 * armBend;
      }
      gunAngle = ang;
      gun = v(shoulder.x + Math.cos(ang) * grip, shoulder.y + Math.sin(ang) * grip);
      handF = gun;
      showGun = true;
    }
    return {
      head,
      neck,
      hip,
      shoulder,
      elbowF: ik(shoulder, reach(shoulder, handF, 21.5), 11, 11, showGun ? armBend : -side),
      handF: reach(shoulder, handF, 21.5),
      elbowB: ik(shoulder, reach(shoulder, handB, 21.5), 11, 11, -side),
      handB: reach(shoulder, handB, 21.5),
      kneeL: ik(hip, footL, 13, 13, kneeBend),
      footL,
      kneeR: ik(hip, footR, 13, 13, kneeBend),
      footR,
      facing: f,
      showGun,
      gun,
      gunAngle,
      weapon: p.weapon,
      heldGrenade: p.heldGrenade,
      vx: p.vx,
      vy: p.vy,
      time: p.time,
    };
  }

  // ---- standing / crouching / airborne (with smooth momentum lean, squash/stretch, air blend & jetpack tilt)
  let hip: Vec2;
  let neck: Vec2;
  let head: Vec2;
  let footL: Vec2;
  let footR: Vec2;

  const deployDip = deploy > 0 ? Math.sin(deploy * Math.PI) : 0;
  const recPushX = -dir.x * vRec * rProf.shoulderPush;
  const recPushY = -dir.y * vRec * rProf.shoulderPush * 0.45;

  if (p.crouch) {
    const cBob = p.grounded && p.speed > 0.05 ? Math.abs(Math.sin(p.runPhase * 2)) * 1.1 : Math.sin(p.time * 3.1) * 0.35;
    const cLean = clamp(p.vx / RUN_SPEED, -0.6, 0.6) * 2.5;
    const sqDrop = Math.max(0, sq) * 3.2;
    hip = v(x - f * 1, y - 9 + sqDrop * 0.5 + cBob * 0.4);
    neck = v(x + f * 3 + cLean + recPushX * 0.6, y - 18 + sqDrop + cBob + recPushY * 0.5);
    head = v(neck.x + f * 1.2 + recPushX * 0.25, neck.y - 6);
    if (p.grounded && p.speed > 0.06) {
      const m = Math.sign(p.vx) || f;
      const ph = p.runPhase * 2.2;
      footL = v(x + f * 6 + m * Math.sin(ph) * 4.5, y - Math.max(0, Math.cos(ph)) * 2.5);
      footR = v(x - f * 8 - m * Math.sin(ph) * 4.5, y - Math.max(0, -Math.cos(ph)) * 2.5);
    } else {
      footL = v(x + f * 9, y);
      footR = v(x - f * 11, y);
    }
  } else {
    const speedC = Math.min(1.25, p.speed);
    const runEnv = p.grounded ? smoothstep(0.05, 0.25, speedC) : 0;
    const strideBob = runEnv * Math.abs(Math.sin(p.runPhase * 2)) * 2.35 * Math.min(1.1, speedC);
    const idleBreath = (1 - runEnv) * (p.grounded ? Math.sin(p.time * 3.0) * 0.55 : 0);
    const bob = strideBob + idleBreath;

    // Elastic squash (>0 compresses down & widens stance) & jump stretch (<0 elongates)
    const sqHipY = sq > 0 ? sq * 7.2 : sq * 4.5;
    const sqNeckY = sq > 0 ? sq * 11.2 : sq * 8.2;
    const deployHipY = deployDip * 8.5;
    const deployNeckY = deployDip * 11.5;

    // Smooth velocity lean (forward sprint tilt, mid-air momentum follow-through, jetpack thrust vector)
    const leanSrc = p.lean ?? (p.grounded ? Math.sign(p.vx) * Math.min(1, p.speed) : clamp(p.vx / RUN_SPEED, -0.7, 0.7));
    const leanX = leanSrc * 5.0 + jp * clamp(p.vx / 260, -1, 1) * 4.2 + deployDip * f * 4.5;
    const jpLift = jp * 2.4;

    hip = v(x - leanSrc * 0.8, y - 25 + bob * 0.45 + sqHipY + deployHipY - jpLift);
    neck = v(x + leanX + recPushX, y - 44 + bob + sqNeckY + deployNeckY - jpLift + recPushY);
    // Subtle head bob & forward counterbalance follow-through
    const headBob = runEnv * Math.sin(p.runPhase * 4 - 0.5) * 0.55;
    head = v(neck.x + f * 1.1 + leanSrc * 0.7 + recPushX * 0.3, neck.y - 8 + headBob);

    if (p.grounded) {
      if (p.speed > 0.06) {
        const m = Math.sign(p.vx) || f;
        const amp = 13.0 * Math.min(1.12, p.speed * 1.25);
        const ph = p.runPhase * 2;
        const liftL = Math.max(0, Math.cos(ph));
        const liftR = Math.max(0, -Math.cos(ph));
        const strideLift = 9.4 * Math.min(1.08, p.speed);
        // Snappy high-knee run cycle with clean ground contact
        footL = v(x + m * Math.sin(ph) * amp, y - Math.pow(liftL, 0.85) * strideLift);
        footR = v(x - m * Math.sin(ph) * amp, y - Math.pow(liftR, 0.85) * strideLift);
      } else {
        const stanceWide = 1 + Math.max(0, sq) * 0.55 + deployDip * 0.45;
        footL = v(x + f * (6.2 * stanceWide), y);
        footR = v(x - f * (5.2 * stanceWide), y);
      }
    } else {
      // Fluid vy-driven air pose (tucked ascent -> poised apex -> landing-prep descent) + jetpack leg trail
      const airDir = clamp(p.vx / 260, -1, 1);
      const trailX = -airDir * 4.5;
      const ascT = smoothstep(80, -520, p.vy);
      const descT = smoothstep(60, 640, p.vy);

      // Base apex pose blended smoothly toward ascent tuck & descent landing extension
      let lx = x + f * (6.5 + 2.5 * ascT - 1.5 * descT) + trailX * (0.4 + 0.45 * ascT);
      let ly = y - (4.5 + 6.5 * ascT - 3.8 * descT);
      let rx = x - f * (4.5 - 1.5 * ascT + 1.0 * descT) + trailX * (0.7 + 0.4 * ascT);
      let ry = y - (3.0 + 3.2 * ascT - 3.6 * descT);

      // Double-jump athletic knee tuck
      if (p.jumpsUsed >= 2 && p.vy < 140 && jp < 0.3) {
        const djT = smoothstep(140, -240, p.vy);
        lx += f * 2.5 * djT;
        ly -= 5.2 * djT;
        rx += f * 3.0 * djT;
        ry -= 6.0 * djT;
      }

      // Jetpack active: dynamic trailing legs fluttering slightly in thruster wash
      if (jp > 0.01) {
        const flut = Math.sin(p.time * 20) * 1.6 * jp;
        const jTrail = -f * 4.5 - airDir * 6.5;
        lx += (x + jTrail + f * 3.5 + flut - lx) * jp;
        ly += (y - 3.5 - Math.abs(airDir) * 3.5 - ly) * jp;
        rx += (x + jTrail - f * 4.5 - flut - rx) * jp;
        ry += (y - 1.5 - Math.abs(airDir) * 2.5 - ry) * jp;
      }

      footL = reach(hip, v(lx, ly), 26.2);
      footR = reach(hip, v(rx, ry), 26.2);
    }
  }
  const shoulder = v(neck.x, neck.y + 3);

  let handF: Vec2;
  let handB: Vec2;
  let gun: Vec2;
  let gunAngle = p.aim;
  let showGun = true;
  const armBend = Math.cos(p.aim) >= 0 ? 1 : -1;

  if (deploy > 0) {
    // Brief tactical turret-plant arm swing toward the ground while keeping gun tucked cleanly
    showGun = deploy > 0.65;
    const plant = Math.sin(deploy * Math.PI);
    handF = v(shoulder.x + f * (10 + 7 * plant), shoulder.y + 4 + 13 * plant);
    handB = v(shoulder.x + f * (4 + 5 * plant), shoulder.y + 7 + 8 * plant);
    gun = v(shoulder.x + dir.x * (def.grip - 3), shoulder.y + dir.y * (def.grip - 3));
    gunAngle = p.aim + (1 - deploy) * 0.6 * armBend;
  } else if (throwProg > 0 && !p.heldGrenade) {
    // Crisp overhand throw follow-through arc (grenade / throwing knife)
    const whip = smoothstep(0, 0.45, throwProg);
    const recover = smoothstep(0.55, 1.0, throwProg);
    const throwAng = p.aim + (-1.35 + 2.15 * whip) * armBend;
    const tHand = v(shoulder.x + Math.cos(throwAng) * 19.5, shoulder.y + Math.sin(throwAng) * 19.5);
    const readyHand = v(shoulder.x + dir.x * def.grip, shoulder.y + dir.y * def.grip);
    handF = lerpV(tHand, readyHand, recover);
    handB = lerpV(v(shoulder.x - dir.x * 8, shoulder.y + 6), readyHand, recover);
    gun = readyHand;
    showGun = recover > 0.45;
    gunAngle = p.aim + (1 - recover) * 0.45 * armBend;
  } else if (p.heldGrenade) {
    showGun = false;
    // Throwing hand cocked back holding the grenade; lead hand sighting along throw vector
    const sway = Math.sin(p.time * 5.2) * 0.8;
    handF = v(shoulder.x - dir.x * 6 - f * 5, shoulder.y - 7.5 - dir.y * 3 + sway);
    handB = v(shoulder.x + dir.x * 16.5, shoulder.y + dir.y * 16.5);
    gun = handF;
  } else if (def.kind === 'knife') {
    if (p.slash >= 0) {
      // Snappy wind-up anticipation + rapid slash follow-through
      const e = p.slash < 0.16 ? -0.25 * smoothstep(0, 0.16, p.slash) : 1 - Math.pow(1 - (p.slash - 0.16) / 0.84, 3);
      const sa = p.aim + (-1.75 + 3.45 * e) * armBend;
      handF = v(shoulder.x + Math.cos(sa) * 20.5, shoulder.y + Math.sin(sa) * 20.5);
      gunAngle = sa;
    } else {
      const sway = Math.sin(p.time * 4.5) * 0.7;
      handF = v(shoulder.x + dir.x * 14, shoulder.y + dir.y * 14 + 2 + sway);
      gunAngle = p.aim - 0.5 * armBend;
    }
    gun = handF;
    // Counter-swinging balance arm during sprints / slashes
    const armSwing = p.grounded && p.speed > 0.1 ? -Math.sign(p.vx) * Math.sin(p.runPhase * 2) * 6 * Math.min(1, p.speed) : 0;
    handB = v(hip.x - f * 5 + armSwing, hip.y - 2.5);
  } else {
    let grip = def.grip - vRec * rProf.kickPx;
    let ang = p.aim - vRec * rProf.riseRad * armBend;
    if (p.reload >= 0) {
      // Clear 3-phase tactical reload gesture: tilt up -> mag dip to hip -> seat mag & rack
      const tilt = Math.sin(p.reload * Math.PI);
      ang = p.aim - tilt * 0.68 * armBend;
      grip = def.grip - 3.2 - tilt * 1.2;
    }
    if (p.switching > 0) {
      // Eased draw-from-sling arc
      const sw = p.switching * p.switching;
      ang = p.aim + sw * 1.25 * armBend;
      grip = def.grip - sw * 3.5;
    }
    gunAngle = ang;
    const gd = v(Math.cos(ang), Math.sin(ang));
    gun = v(shoulder.x + gd.x * grip, shoulder.y + gd.y * grip);
    handB = gun;
    if (def.fore > 0) {
      handF = v(gun.x + gd.x * def.fore, gun.y + gd.y * def.fore);
      if (p.reload >= 0) {
        const u = p.reload;
        if (u < 0.38) {
          // Drop spent mag / reach down toward belt pouch
          const t1 = smoothstep(0, 0.38, u);
          handF = lerpV(handF, v(hip.x + f * 3, hip.y - 2), t1);
        } else if (u < 0.78) {
          // Bring fresh mag cleanly up into receiver
          const t2 = smoothstep(0.38, 0.78, u);
          handF = lerpV(v(hip.x + f * 3, hip.y - 2), v(gun.x + gd.x * 5, gun.y + gd.y * 5 + 3), t2);
        } else {
          // Snappy bolt-rack / return to foregrip
          const t3 = smoothstep(0.78, 1.0, u);
          const rack = Math.sin(t3 * Math.PI) * 3.5;
          handF = lerpV(v(gun.x + gd.x * (5 - rack), gun.y + gd.y * (5 - rack)), handF, t3);
        }
      }
    } else {
      handF = v(gun.x + gd.x * 1 - gd.y * 1.5, gun.y + gd.y * 1 + 1.5);
      if (p.reload >= 0) {
        const dip = Math.sin(p.reload * Math.PI);
        handF = lerpV(handF, v(hip.x + f * 2, hip.y - 1), dip * 0.85);
      }
    }
  }

  const basePose: Pose = {
    head,
    neck,
    hip,
    shoulder,
    elbowF: ik(shoulder, reach(shoulder, handF, 21.5), 11, 11, armBend),
    handF: reach(shoulder, handF, 21.5),
    elbowB: ik(shoulder, reach(shoulder, handB, 21.5), 11, 11, armBend),
    handB: reach(shoulder, handB, 21.5),
    kneeL: ik(hip, footL, 13, 13.5, -f),
    footL,
    kneeR: ik(hip, footR, 13, 13.5, -f),
    footR,
    facing: f,
    showGun,
    gun,
    gunAngle,
    weapon: p.weapon,
    heldGrenade: p.heldGrenade,
    vx: p.vx,
    vy: p.vy,
    time: p.time,
  };

  // ---- smooth post-roll unfurl into standing/running/aiming stance
  if (p.rollRecover && p.rollRecover > 0) {
    const exit = buildRollEndStance(x, y, p.rollDir, false, p);
    const blend = smoothstep(0, 1, 1 - p.rollRecover);
    const out = lerpPose(exit, basePose, blend);
    out.showGun = basePose.showGun;
    out.facing = basePose.facing;
    return out;
  }

  // ---- unmistakable wall-detach / sideways wall-jump peel-off animation
  if (!p.grounded && p.wallDetach && p.wallDetach > 0 && p.wallDetachDir) {
    const d = p.wallDetachDir; // direction away from the wall
    const u = 1 - p.wallDetach; // 0 -> 1 over ~0.18–0.22s
    const strong = !!p.wallDetachJump;
    const kick = strong ? 1 : 0.65;

    // 0..0.16: brief braced contact push; 0.16..0.60: dramatic peel-off & leg extension; 0.60..1: smooth blend to airborne
    const ext = smoothstep(0.06, 0.34, u);
    const lean = d * (strong ? 11.5 : 7.5) * (1 - u * 0.4);
    const wHip = v(x - d * 3 * (1 - u), y - 24);
    const wNeck = v(wHip.x + lean, wHip.y - 16);
    const wHead = v(wNeck.x + d * 3.5, wNeck.y - 7.5);
    const wSh = v(wNeck.x, wNeck.y + 3);

    // Back leg pushes off straight behind toward the wall; front knee drives high & forward
    const backFootX = x - d * (12 + 7 * ext) * kick;
    const backFootY = y - (strong ? 5 - 9 * ext : 3 - 5 * ext);
    const leadFootX = x + d * (10 + 4 * ext) * kick;
    const leadFootY = y - (strong ? 18 : 11);

    // Back hand braced/pushing off wall, front arm swinging open for momentum
    const pushHandB = v(wSh.x - d * (16 * kick), wSh.y + 4 + 4 * ext);
    const swingHandF = v(wSh.x + d * (16 * kick), wSh.y - 7 * ext);

    const pushPose: Pose = {
      head: wHead,
      neck: wNeck,
      hip: wHip,
      shoulder: wSh,
      elbowF: ik(wSh, reach(wSh, swingHandF, 21.5), 11, 11, -d),
      handF: reach(wSh, swingHandF, 21.5),
      elbowB: ik(wSh, reach(wSh, pushHandB, 21.5), 11, 11, d),
      handB: reach(wSh, pushHandB, 21.5),
      kneeL: ik(wHip, reach(wHip, v(leadFootX, leadFootY), 26.2), 13, 13.5, -d),
      footL: reach(wHip, v(leadFootX, leadFootY), 26.2),
      kneeR: ik(wHip, reach(wHip, v(backFootX, backFootY), 26.2), 13, 13.5, -d),
      footR: reach(wHip, v(backFootX, backFootY), 26.2),
      facing: f,
      showGun: basePose.showGun,
      gun: basePose.gun,
      gunAngle: basePose.gunAngle,
      weapon: p.weapon,
      vx: p.vx,
      vy: p.vy,
      time: p.time,
    };

    const blend = smoothstep(0.45, 1.0, u);
    const blended = lerpPose(pushPose, basePose, blend);
    blended.showGun = basePose.showGun;
    if (basePose.showGun && u > 0.2) {
      const armT = smoothstep(0.2, 0.55, u);
      blended.handF = lerpV(pushPose.handF, basePose.handF, armT);
      blended.elbowF = lerpV(pushPose.elbowF, basePose.elbowF, armT);
      blended.handB = lerpV(pushPose.handB, basePose.handB, armT);
      blended.elbowB = lerpV(pushPose.elbowB, basePose.elbowB, armT);
    }
    return blended;
  }

  return basePose;
}

/** Ultra-lightweight silhouette afterimage for dodge roll motion blur (zero headgear/clips). */
export function drawStickmanGhost(ctx: CanvasRenderingContext2D, pose: Pose, color: string, alpha: number): void {
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.strokeStyle = color;
  ctx.lineWidth = 4.6;
  seg3(ctx, pose.hip, pose.kneeR, pose.footR);
  seg3(ctx, pose.hip, pose.kneeL, pose.footL);
  ctx.lineWidth = 4;
  seg3(ctx, pose.shoulder, pose.elbowB, pose.handB);
  seg3(ctx, pose.shoulder, pose.elbowF, pose.handF);
  ctx.lineWidth = 5.6;
  seg2(ctx, pose.hip, pose.neck);
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.arc(pose.head.x, pose.head.y, 7.6, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

export interface Look {
  skin: SkinLoadout;
  team: TeamId;
  alpha?: number;
  flash?: number; // 0..1 hit flash
  body?: string;
  charred?: number;
  hasJetpack?: boolean;
  jetpacking?: boolean;
  carryingFlag?: 0 | 1 | 2;
  backSim?: BackGearSim;
}

const BODY = '#0b0c0f';

function line(ctx: CanvasRenderingContext2D, pts: Vec2[]): void {
  ctx.beginPath();
  ctx.moveTo(pts[0].x, pts[0].y);
  for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
  ctx.stroke();
}

function seg2(ctx: CanvasRenderingContext2D, a: Vec2, b: Vec2): void {
  ctx.beginPath();
  ctx.moveTo(a.x, a.y);
  ctx.lineTo(b.x, b.y);
  ctx.stroke();
}

function seg3(ctx: CanvasRenderingContext2D, a: Vec2, b: Vec2, c: Vec2): void {
  ctx.beginPath();
  ctx.moveTo(a.x, a.y);
  ctx.lineTo(b.x, b.y);
  ctx.lineTo(c.x, c.y);
  ctx.stroke();
}

export function drawStickman(ctx: CanvasRenderingContext2D, pose: Pose, look: Look): void {
  const isRainbowBody = look.skin.color === 'rainbow';
  const isMythicBody = look.skin.color === 'royal_amethyst';
  const accent = resolveSkinColor(look.skin.color, pose.time);
  const wFill = look.skin.weapon && look.skin.weapon !== 'default' ? resolveSkinColor(look.skin.weapon, pose.time) : '#15171c';
  // Legendary rainbow applies boldly to the entire stickman body; Royal Amethyst gives a deep imperial cosmic body tint
  const baseBody = isRainbowBody ? accent : isMythicBody ? '#1d0836' : BODY;
  const flashAmt = look.flash && look.flash > 0 ? clamp(look.flash, 0, 1) : 0;
  const body =
    look.body ??
    (flashAmt > 0.55
      ? mixHex('#ff5a5a', '#ffffff', (flashAmt - 0.55) / 0.45 * 0.72)
      : flashAmt > 0
        ? mixHex('#0b0c0f', '#ff5a5a', flashAmt / 0.55)
        : baseBody);
  ctx.save();
  ctx.globalAlpha = look.alpha ?? 1;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  // Ultra-brief tactile impact silhouette micro-pop (purely visual, never moves hitboxes)
  if (flashAmt > 0.35) {
    const pop = 1 + ((flashAmt - 0.35) / 0.65) * 0.055;
    const cx = (pose.hip.x + pose.neck.x) * 0.5;
    const cy = (pose.hip.y + pose.neck.y) * 0.5;
    ctx.translate(cx, cy);
    ctx.scale(pop, pop);
    ctx.translate(-cx, -cy);
  }

  // Back / Neck Gear behind-torso layer (capes, scarves, packs, wings — never blocks weapon silhouette or crosshair)
  drawBackGearBehind(
    ctx,
    look.skin.backGear,
    pose.neck,
    pose.hip,
    pose.facing,
    accent,
    pose.vx,
    pose.vy ?? 0,
    pose.time,
    look.backSim,
  );

  ctx.strokeStyle = body;

  // legs
  ctx.lineWidth = 5.2;
  seg3(ctx, pose.hip, pose.kneeR, pose.footR);
  seg3(ctx, pose.hip, pose.kneeL, pose.footL);
  // back arm
  ctx.lineWidth = 4.6;
  seg3(ctx, pose.shoulder, pose.elbowB, pose.handB);
  // torso
  ctx.lineWidth = 6.4;
  seg2(ctx, pose.hip, pose.neck);

  // Subtle collar / clasp layer anchoring scarves, capes, and neck wraps cleanly to the neck
  drawBackGearCollar(ctx, look.skin.backGear, pose.neck, pose.facing, pose.time);

  // CTF carried flag mounted on the carrier stickman's back
  if (look.carryingFlag) {
    drawCarriedFlag(ctx, pose.neck, pose.hip, pose.facing, look.carryingFlag, pose.vx, pose.time);
  }

  // tactical jetpack silhouette aligned to torso tilt + dynamic dual-core flame cone
  if (look.hasJetpack) {
    const jtx = pose.neck.x - pose.hip.x;
    const jty = pose.neck.y - pose.hip.y;
    const jAng = Math.atan2(jty, jtx) + Math.PI / 2;
    const px = (pose.hip.x + pose.neck.x) * 0.5 - pose.facing * 6.5;
    const py = (pose.hip.y + pose.neck.y) * 0.5;
    ctx.save();
    ctx.translate(px, py);
    ctx.rotate(jAng);
    ctx.fillStyle = '#262e39';
    ctx.fillRect(-3.6, -7.2, 7.2, 13.4);
    ctx.fillStyle = '#475569';
    ctx.fillRect(-2.6, -6.2, 5.2, 2.2);
    ctx.fillStyle = look.jetpacking ? '#38bdf8' : '#22d3ee';
    ctx.fillRect(-2.6, -2.5, 5.2, 2.4);
    // Thruster nozzle bell
    ctx.fillStyle = '#1e293b';
    ctx.fillRect(-2.8, 5.8, 5.6, 1.8);
    if (look.jetpacking) {
      const pulse = 0.8 + 0.25 * Math.sin(pose.time * 48) + 0.12 * Math.cos(pose.time * 73);
      const sway = Math.sin(pose.time * 36) * 1.1;
      const flameLen = 13.5 * pulse;
      // Outer orange-amber thruster plume
      ctx.fillStyle = '#ff7b29';
      ctx.beginPath();
      ctx.moveTo(-2.7, 7.2);
      ctx.lineTo(2.7, 7.2);
      ctx.lineTo(sway, 7.2 + flameLen);
      ctx.closePath();
      ctx.fill();
      // Hot cyan-white plasma core
      ctx.fillStyle = '#e0f2fe';
      ctx.beginPath();
      ctx.moveTo(-1.4, 7.2);
      ctx.lineTo(1.4, 7.2);
      ctx.lineTo(sway * 0.5, 7.2 + flameLen * 0.55);
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();
  }
  // belt accent
  ctx.strokeStyle = accent;
  ctx.lineWidth = 2;
  const tx = pose.neck.x - pose.hip.x;
  const ty = pose.neck.y - pose.hip.y;
  const tl = Math.sqrt(tx * tx + ty * ty) || 1;
  const invTl = 1 / tl;
  const bx = pose.hip.x + tx * invTl * 3;
  const by = pose.hip.y + ty * invTl * 3;
  const bnx = ty * invTl * 3.4;
  const bny = tx * invTl * 3.4;
  ctx.beginPath();
  ctx.moveTo(bx - bnx, by + bny);
  ctx.lineTo(bx + bnx, by - bny);
  ctx.stroke();

  // weapon
  if (pose.showGun) {
    ctx.save();
    ctx.translate(pose.gun.x, pose.gun.y);
    ctx.rotate(pose.gunAngle);
    if (Math.cos(pose.gunAngle) < 0) ctx.scale(1, -1);
    drawWeapon(ctx, pose.weapon, wFill, '#3d434d', false, look.skin.weapon, pose.time);
    ctx.restore();
  }

  // front arm with accent armband
  ctx.strokeStyle = body;
  ctx.lineWidth = 4.8;
  seg3(ctx, pose.shoulder, pose.elbowF, pose.handF);
  ctx.strokeStyle = accent;
  ctx.lineWidth = 5;
  const ax = pose.elbowF.x - pose.shoulder.x;
  const ay = pose.elbowF.y - pose.shoulder.y;
  ctx.beginPath();
  ctx.moveTo(pose.shoulder.x + ax * 0.35, pose.shoulder.y + ay * 0.35);
  ctx.lineTo(pose.shoulder.x + ax * 0.7, pose.shoulder.y + ay * 0.7);
  ctx.stroke();

  // gloves
  ctx.fillStyle = accent.startsWith('#') ? mixHex(accent, '#000000', 0.35) : '#1f242c';
  ctx.beginPath();
  ctx.arc(pose.handF.x, pose.handF.y, 2.6, 0, Math.PI * 2);
  ctx.arc(pose.handB.x, pose.handB.y, 2.6, 0, Math.PI * 2);
  ctx.fill();

  // Held Frag [4] or Smoke [5] grenade in throwing hand
  if (pose.heldGrenade) {
    const gx = pose.handF.x;
    const gy = pose.handF.y - 1.5;
    if (pose.heldGrenade === 'smoke') {
      ctx.fillStyle = '#334155';
      ctx.fillRect(gx - 3.2, gy - 5, 6.4, 10);
      ctx.fillStyle = '#38bdf8';
      ctx.fillRect(gx - 3.2, gy - 1.2, 6.4, 2.4);
    } else {
      ctx.fillStyle = '#36472e';
      ctx.beginPath();
      ctx.arc(gx, gy, 4.6, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#f5b942';
      ctx.fillRect(gx - 3.2, gy - 0.9, 6.4, 1.8);
    }
  }

  // Blonde Girl back-hair layer drapes naturally behind neck & shoulders before head circle draws
  if (look.skin.head === 'blonde_girl') {
    drawBlondeBackHair(ctx, pose.head.x, pose.head.y, pose.facing, pose.vx, pose.vy ?? 0, pose.time);
  }

  // head
  ctx.fillStyle = body;
  ctx.beginPath();
  ctx.arc(pose.head.x, pose.head.y, 8, 0, Math.PI * 2);
  ctx.fill();
  drawHeadGear(ctx, pose, look);

  ctx.restore();
}

/** Animated flowing golden-blonde back hair reacting to horizontal speed, air motion, and idle sway. */
export function drawBlondeBackHair(
  ctx: CanvasRenderingContext2D,
  hx: number,
  hy: number,
  f: number,
  vx: number,
  vy: number,
  t: number,
): void {
  const speedN = Math.min(1.5, Math.abs(vx) / 220);
  const trail = clamp((-f * vx) / 210, -1.35, 1.65);
  const lift = clamp(vy / 520, -0.8, 1.15);
  const wave = Math.sin(t * 7.2 + speedN * 1.4) * (0.85 + speedN * 0.9);
  const wave2 = Math.cos(t * 6.4) * (0.65 + speedN * 0.7);

  ctx.save();
  ctx.translate(hx, hy);
  ctx.scale(f, 1);

  const tipX = -7.8 - trail * 6.8 + wave * 1.15;
  const tipY = 17.5 - Math.abs(trail) * 2.4 - lift * 3.2;

  // Deep golden under-lock
  ctx.fillStyle = '#c8921c';
  ctx.beginPath();
  ctx.moveTo(-1.5, -7.8);
  ctx.quadraticCurveTo(-9.6 - trail * 2.5, 1.5 - lift * 1.2, tipX + 2.4, tipY - 1.2);
  ctx.quadraticCurveTo(-3.2 - trail * 2.2, 11.5, 1.6, 4.2);
  ctx.closePath();
  ctx.fill();

  // Main rich blonde cascade
  ctx.fillStyle = '#f2c649';
  ctx.beginPath();
  ctx.moveTo(1.2, -8.3);
  ctx.bezierCurveTo(
    -7.8 - trail * 1.8,
    -6.4,
    -10.6 - trail * 4.2 + wave2,
    4.6 - lift * 1.8,
    tipX,
    tipY,
  );
  ctx.bezierCurveTo(
    -4.6 - trail * 3.5 + wave,
    14.6 - lift * 1.5,
    -3.2 - trail * 1.6,
    6.4,
    0.8,
    1.5,
  );
  ctx.closePath();
  ctx.fill();

  // Sunlit blonde highlight ribbon
  ctx.strokeStyle = '#fde68a';
  ctx.lineWidth = 1.35;
  ctx.beginPath();
  ctx.moveTo(-2.4, -5.8);
  ctx.quadraticCurveTo(-8.2 - trail * 3.1 + wave * 0.7, 4.2 - lift * 1.4, tipX + 1.5, tipY - 2.4);
  ctx.stroke();

  ctx.restore();
}

/**
 * Vector artwork for the 4 equippable full-face masks, fitted cleanly to the 8px-radius stickman head.
 * Exported so the Crate Roulette cards and Collection preview can also render crisp mask thumbnails.
 */
export function drawStickmanMask(
  ctx: CanvasRenderingContext2D,
  mask: HeadGear,
  hx: number,
  hy: number,
  f: number,
  vx = 0,
  vy = 0,
  t = 0,
): void {
  ctx.save();
  ctx.translate(hx, hy);
  ctx.scale(f, 1);

  switch (mask) {
    case 'trollface': {
      // Crisp black-and-white vector Trollface with protruding smug chin & wide toothy grin
      ctx.fillStyle = '#f8fafc';
      ctx.strokeStyle = '#0b0c0f';
      ctx.lineWidth = 1.25;
      ctx.beginPath();
      ctx.moveTo(-6.8, -6.2);
      ctx.quadraticCurveTo(0.2, -8.8, 6.4, -5.8);
      ctx.quadraticCurveTo(8.6, -3.2, 7.6, -0.6);
      // Cheek bulge + protruding smug troll chin
      ctx.quadraticCurveTo(9.4, 2.2, 7.4, 6.2);
      ctx.quadraticCurveTo(4.0, 9.2, -1.6, 7.5);
      ctx.quadraticCurveTo(-7.2, 5.4, -7.8, 0.2);
      ctx.quadraticCurveTo(-8.2, -3.8, -6.8, -6.2);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      // Wide crescent toothy grin
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.moveTo(-4.8, 0.4);
      ctx.quadraticCurveTo(1.4, 1.5, 6.8, 0.3);
      ctx.quadraticCurveTo(5.6, 6.1, 0.6, 5.9);
      ctx.quadraticCurveTo(-4.1, 5.5, -4.8, 0.4);
      ctx.closePath();
      ctx.fill();
      ctx.lineWidth = 1.05;
      ctx.stroke();

      // Teeth grid lines (middle horizontal + vertical teeth)
      ctx.lineWidth = 0.75;
      ctx.beginPath();
      ctx.moveTo(-4.2, 3.1);
      ctx.quadraticCurveTo(1.2, 3.8, 6.1, 2.8);
      for (const tx of [-2.1, 0.1, 2.3, 4.3]) {
        ctx.moveTo(tx, 1.0);
        ctx.lineTo(tx - 0.2, 5.5);
      }
      ctx.stroke();

      // Squinted mischievous eyes & smug brows
      ctx.fillStyle = '#0b0c0f';
      ctx.beginPath();
      ctx.ellipse(-1.8, -2.5, 1.55, 0.9, -0.15, 0, Math.PI * 2);
      ctx.ellipse(3.7, -2.6, 1.65, 0.95, 0.12, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(-1.5, -2.8, 0.8, 0.6);
      ctx.fillRect(4.0, -2.9, 0.8, 0.6);

      ctx.strokeStyle = '#0b0c0f';
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      ctx.moveTo(-4.2, -4.1);
      ctx.quadraticCurveTo(-1.8, -5.6, 0.2, -4.2);
      ctx.moveTo(1.8, -4.3);
      ctx.quadraticCurveTo(4.2, -5.8, 6.2, -4.0);
      // Smug cheek/dimple wrinkle
      ctx.moveTo(-5.8, -0.6);
      ctx.quadraticCurveTo(-5.4, 1.0, -4.3, 1.8);
      ctx.stroke();
      break;
    }

    case 'ghostface': {
      // Matte black reaper hood/shroud wrapping head & neck
      ctx.fillStyle = '#090a0e';
      ctx.beginPath();
      ctx.moveTo(-8.8, 2.5);
      ctx.quadraticCurveTo(-9.4, -8.8, 0.4, -9.4);
      ctx.quadraticCurveTo(8.5, -9.0, 8.2, -0.5);
      ctx.quadraticCurveTo(8.0, 6.8, 3.4, 10.6);
      ctx.quadraticCurveTo(-4.6, 10.6, -8.2, 6.6);
      ctx.closePath();
      ctx.fill();

      // Elongated stark white peanut-shaped Ghostface mask
      ctx.fillStyle = '#f4f6f9';
      ctx.strokeStyle = '#090a0e';
      ctx.lineWidth = 1.15;
      ctx.beginPath();
      ctx.moveTo(-4.4, -6.4);
      ctx.quadraticCurveTo(1.2, -7.8, 5.8, -5.6);
      ctx.quadraticCurveTo(7.4, -3.2, 5.8, -0.4);
      // Pinched hollow cheek -> long drooping screaming chin
      ctx.quadraticCurveTo(4.7, 1.8, 5.1, 5.6);
      ctx.quadraticCurveTo(4.8, 9.9, 1.5, 10.1);
      ctx.quadraticCurveTo(-1.8, 9.8, -2.5, 5.5);
      ctx.quadraticCurveTo(-2.9, 1.8, -4.5, -0.6);
      ctx.quadraticCurveTo(-6.0, -3.5, -4.4, -6.4);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      // Drooping dark hollow eyes
      ctx.fillStyle = '#090a0e';
      ctx.beginPath();
      ctx.ellipse(-1.4, -2.2, 1.8, 2.4, 0.34, 0, Math.PI * 2);
      ctx.ellipse(3.7, -2.1, 1.85, 2.45, -0.32, 0, Math.PI * 2);
      ctx.fill();

      // Dark nasal slit
      ctx.beginPath();
      ctx.moveTo(1.2, -0.1);
      ctx.lineTo(0.4, 1.6);
      ctx.lineTo(2.0, 1.6);
      ctx.closePath();
      ctx.fill();

      // Iconic long vertical screaming "O" mouth
      ctx.beginPath();
      ctx.ellipse(1.3, 5.8, 1.55, 3.2, 0.03, 0, Math.PI * 2);
      ctx.fill();
      break;
    }

    case 'blonde_girl': {
      const trail = clamp((-f * vx) / 230, -1.1, 1.3);
      const sway = Math.sin(t * 7.2) * 0.7 - liftClamp(vy) * 0.5;

      // Soft warm peach face
      ctx.fillStyle = '#fcd5b8';
      ctx.strokeStyle = '#c88d6c';
      ctx.lineWidth = 0.9;
      ctx.beginPath();
      ctx.arc(0.3, 0, 7.6, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      // Subtle rosy blush on cheek
      ctx.fillStyle = 'rgba(244, 124, 146, 0.55)';
      ctx.beginPath();
      ctx.ellipse(2.6, 1.9, 1.8, 1.0, 0, 0, Math.PI * 2);
      ctx.fill();

      // Expressive blue eyes + dark upper eyelash wing
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.ellipse(3.6, -1.1, 1.95, 1.75, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#2ea8e6';
      ctx.beginPath();
      ctx.arc(4.0, -1.1, 1.25, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#0f172a';
      ctx.beginPath();
      ctx.arc(4.2, -1.1, 0.65, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(3.6, -1.8, 0.75, 0.75);

      ctx.strokeStyle = '#18181b';
      ctx.lineWidth = 1.15;
      ctx.beginPath();
      ctx.moveTo(1.5, -2.2);
      ctx.quadraticCurveTo(3.6, -3.1, 5.7, -2.0);
      ctx.stroke();

      // Rose lips / gentle smile
      ctx.strokeStyle = '#dc4c6e';
      ctx.lineWidth = 1.25;
      ctx.beginPath();
      ctx.moveTo(2.4, 3.3);
      ctx.quadraticCurveTo(4.0, 4.1, 5.3, 3.1);
      ctx.stroke();

      // Swept golden-blonde crown, side-parted bangs & animated front lock
      ctx.fillStyle = '#f6cf55';
      ctx.strokeStyle = '#b98318';
      ctx.lineWidth = 0.9;
      ctx.beginPath();
      ctx.moveTo(-7.8, 1.2);
      ctx.quadraticCurveTo(-8.4, -8.6, 0.6, -8.8);
      ctx.quadraticCurveTo(7.4, -8.5, 8.2, -3.1);
      // Parted bangs sweeping across forehead
      ctx.quadraticCurveTo(4.0, -5.2, 0.2, -3.5);
      ctx.quadraticCurveTo(-2.2, -1.2, -2.5 - trail * 2.2 + sway, 10.6);
      ctx.quadraticCurveTo(-5.8 - trail * 1.8 + sway, 8.6, -6.2, 2.2);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      // Blonde highlight arc on crown
      ctx.strokeStyle = '#fef08a';
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      ctx.moveTo(-4.4, -6.4);
      ctx.quadraticCurveTo(1.2, -7.7, 5.8, -5.0);
      ctx.stroke();
      break;
    }

    case 'trump': {
      // Navy suit collar + signature red tie tip under chin
      ctx.fillStyle = '#162138';
      ctx.beginPath();
      ctx.moveTo(-5.2, 6.4);
      ctx.lineTo(4.8, 6.4);
      ctx.lineTo(3.2, 9.8);
      ctx.lineTo(-4.0, 9.8);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.moveTo(-0.4, 6.4);
      ctx.lineTo(3.2, 6.4);
      ctx.lineTo(1.6, 9.6);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = '#e62439';
      ctx.beginPath();
      ctx.moveTo(0.8, 6.6);
      ctx.lineTo(2.3, 6.6);
      ctx.lineTo(1.8, 10.5);
      ctx.lineTo(0.6, 9.7);
      ctx.closePath();
      ctx.fill();

      // Bronzed orange-tan caricature face & full jowl
      ctx.fillStyle = '#ee8b3e';
      ctx.strokeStyle = '#b65816';
      ctx.lineWidth = 1.05;
      ctx.beginPath();
      ctx.moveTo(-6.8, -4.6);
      ctx.quadraticCurveTo(0.5, -7.2, 6.8, -4.5);
      ctx.quadraticCurveTo(8.3, -0.6, 7.6, 3.6);
      ctx.quadraticCurveTo(6.8, 7.8, 1.4, 8.0);
      ctx.quadraticCurveTo(-5.8, 7.8, -7.2, 2.8);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      // Pale peach under-eye goggle rings
      ctx.fillStyle = '#fbd6b6';
      ctx.beginPath();
      ctx.ellipse(-0.8, -1.6, 1.9, 1.25, 0, 0, Math.PI * 2);
      ctx.ellipse(4.2, -1.6, 2.0, 1.25, 0, 0, Math.PI * 2);
      ctx.fill();

      // Narrow intense squinted eyes
      ctx.strokeStyle = '#18181b';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(-2.2, -1.6);
      ctx.lineTo(0.5, -1.5);
      ctx.moveTo(2.8, -1.5);
      ctx.lineTo(5.6, -1.6);
      ctx.stroke();

      // Angled blonde eyebrows
      ctx.strokeStyle = '#f6d565';
      ctx.lineWidth = 1.45;
      ctx.beginPath();
      ctx.moveTo(-2.6, -3.1);
      ctx.lineTo(0.7, -2.5);
      ctx.moveTo(2.5, -2.5);
      ctx.lineTo(5.8, -3.2);
      ctx.stroke();

      // Pursed caricature "O" mouth & chin fold
      ctx.fillStyle = '#b94e30';
      ctx.beginPath();
      ctx.ellipse(3.3, 3.3, 1.55, 1.15, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#f8b49a';
      ctx.beginPath();
      ctx.ellipse(3.4, 3.3, 0.85, 0.55, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#c4621c';
      ctx.lineWidth = 0.85;
      ctx.beginPath();
      ctx.arc(2.6, 5.5, 1.7, Math.PI * 1.15, Math.PI * 1.85);
      ctx.stroke();

      // Signature cantilevered golden-yellow swept pompadour hairpiece
      ctx.fillStyle = '#f6d352';
      ctx.strokeStyle = '#b88914';
      ctx.lineWidth = 1.0;
      ctx.beginPath();
      ctx.moveTo(-8.4, 2.2);
      ctx.quadraticCurveTo(-9.5, -3.5, -6.8, -7.6);
      ctx.quadraticCurveTo(-1.2, -10.6, 6.6, -8.8);
      // Dramatic forward overhang wave + swept fold back
      ctx.quadraticCurveTo(10.8, -7.8, 9.8, -5.0);
      ctx.quadraticCurveTo(6.2, -3.6, 0.4, -4.6);
      ctx.quadraticCurveTo(-4.4, -5.0, -5.6, 1.8);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      // Feathered side-comb & bright top highlight
      ctx.strokeStyle = '#fff3ad';
      ctx.lineWidth = 1.15;
      ctx.beginPath();
      ctx.moveTo(-4.5, -7.2);
      ctx.quadraticCurveTo(2.4, -8.9, 8.3, -6.7);
      ctx.stroke();
      ctx.strokeStyle = '#d39f1d';
      ctx.lineWidth = 0.9;
      ctx.beginPath();
      ctx.moveTo(-7.2, -2.2);
      ctx.quadraticCurveTo(-2.5, -5.8, 5.4, -5.2);
      ctx.stroke();
      break;
    }

    case 'maduro': {
      // FACE ONLY (no jacket, no collar, no cap) — crisp 2D vector style matching Trump Mask:
      // Warm olive-tan face with strong square jaw & full cheeks
      ctx.fillStyle = '#d99e73';
      ctx.strokeStyle = '#8b5732';
      ctx.lineWidth = 1.05;
      ctx.beginPath();
      ctx.moveTo(-6.8, -4.4);
      ctx.quadraticCurveTo(0.2, -7.2, 6.6, -4.2);
      ctx.quadraticCurveTo(8.1, -0.4, 7.6, 4.0);
      ctx.quadraticCurveTo(6.6, 8.2, 0.8, 8.2);
      ctx.quadraticCurveTo(-6.2, 8.0, -7.2, 2.8);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      // Combed-back thick dark charcoal hair with clean sideburns (no hat/cap)
      ctx.fillStyle = '#18181c';
      ctx.strokeStyle = '#09090b';
      ctx.lineWidth = 0.9;
      ctx.beginPath();
      ctx.moveTo(-7.6, 1.8);
      ctx.quadraticCurveTo(-8.8, -4.2, -5.6, -7.8);
      ctx.quadraticCurveTo(0.2, -9.8, 6.4, -7.2);
      ctx.quadraticCurveTo(7.4, -5.6, 5.8, -4.3);
      ctx.quadraticCurveTo(0.6, -5.4, -3.4, -4.2);
      // Distinct dark sideburn down the cheek
      ctx.lineTo(-3.6, 1.2);
      ctx.lineTo(-5.8, 2.2);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      // Subtle swept-back silver-grey hair comb sheen at temple
      ctx.strokeStyle = '#6b7280';
      ctx.lineWidth = 0.95;
      ctx.beginPath();
      ctx.moveTo(-5.5, -5.2);
      ctx.quadraticCurveTo(-1.0, -7.4, 4.6, -6.2);
      ctx.stroke();

      // Thick expressive dark eyebrows
      ctx.strokeStyle = '#111115';
      ctx.lineWidth = 1.65;
      ctx.beginPath();
      ctx.moveTo(-1.6, -3.0);
      ctx.quadraticCurveTo(0.4, -3.7, 1.8, -2.9);
      ctx.moveTo(3.0, -2.9);
      ctx.quadraticCurveTo(4.6, -3.7, 6.3, -2.8);
      ctx.stroke();

      // Focused dark eyes with subtle whites
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.ellipse(0.3, -1.4, 1.45, 0.95, 0, 0, Math.PI * 2);
      ctx.ellipse(4.6, -1.4, 1.45, 0.95, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#111115';
      ctx.beginPath();
      ctx.arc(0.7, -1.4, 0.72, 0, Math.PI * 2);
      ctx.arc(4.9, -1.4, 0.72, 0, Math.PI * 2);
      ctx.fill();

      // Subtle nose bridge line
      ctx.strokeStyle = '#9c6640';
      ctx.lineWidth = 0.95;
      ctx.beginPath();
      ctx.moveTo(2.9, -1.0);
      ctx.lineTo(3.6, 1.2);
      ctx.lineTo(2.4, 1.5);
      ctx.stroke();

      // Iconic thick dark mustache extending slightly past the face profile
      ctx.fillStyle = '#121216';
      ctx.strokeStyle = '#050507';
      ctx.lineWidth = 0.85;
      ctx.beginPath();
      ctx.moveTo(-0.9, 3.8);
      ctx.quadraticCurveTo(-0.4, 1.5, 3.4, 1.7);
      ctx.quadraticCurveTo(7.4, 1.6, 9.1, 3.6);
      ctx.quadraticCurveTo(8.3, 5.1, 5.6, 4.7);
      ctx.quadraticCurveTo(2.8, 4.2, -0.4, 4.9);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      // Subtle lower lip & chin crease beneath mustache
      ctx.strokeStyle = '#8b5732';
      ctx.lineWidth = 0.9;
      ctx.beginPath();
      ctx.moveTo(1.8, 5.8);
      ctx.quadraticCurveTo(3.6, 6.2, 5.0, 5.7);
      ctx.stroke();
      break;
    }

    case 'oni_mask': {
      // Legendary Samurai Oni Mask with animated rainbow metallic horn & crest accents
      const prism = resolveSkinColor('rainbow', t * 0.65);
      const prism2 = resolveSkinColor('rainbow', t * 0.65 + 0.35);

      // Dark obsidian-crimson sculpted demonic faceplate
      ctx.fillStyle = '#991b1b';
      ctx.strokeStyle = '#18181b';
      ctx.lineWidth = 1.15;
      ctx.beginPath();
      ctx.moveTo(-7.4, -4.5);
      ctx.quadraticCurveTo(0.2, -8.5, 7.2, -4.5);
      ctx.quadraticCurveTo(8.6, 0.4, 7.2, 5.8);
      ctx.quadraticCurveTo(2.5, 9.2, -3.5, 7.8);
      ctx.quadraticCurveTo(-8.2, 4.5, -7.4, -4.5);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      // Swept curved twin Oni horns with animated rainbow metallic sheen
      ctx.fillStyle = prism;
      ctx.strokeStyle = '#111827';
      ctx.lineWidth = 0.95;
      ctx.beginPath();
      ctx.moveTo(-2.5, -6.5);
      ctx.quadraticCurveTo(-5.8, -11.8, -1.6, -13.5);
      ctx.quadraticCurveTo(-2.0, -9.8, 0.5, -6.8);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = prism2;
      ctx.beginPath();
      ctx.moveTo(2.8, -6.2);
      ctx.quadraticCurveTo(7.4, -11.5, 5.2, -13.6);
      ctx.quadraticCurveTo(4.6, -9.6, 1.2, -6.8);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      // Metallic forehead brow crest
      ctx.strokeStyle = prism;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(-4.8, -4.2);
      ctx.quadraticCurveTo(1.2, -6.2, 6.4, -4.0);
      ctx.stroke();

      // Fierce glowing golden-white slanted eyes
      ctx.fillStyle = '#09090b';
      ctx.beginPath();
      ctx.moveTo(-2.6, -2.5);
      ctx.lineTo(1.0, -1.2);
      ctx.lineTo(-1.8, -0.4);
      ctx.closePath();
      ctx.moveTo(2.5, -1.2);
      ctx.lineTo(6.4, -2.6);
      ctx.lineTo(5.6, -0.3);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = '#fef08a';
      ctx.fillRect(-1.1, -1.7, 1.3, 0.9);
      ctx.fillRect(3.8, -1.8, 1.4, 0.9);

      // Snarling dark mouth with curved ivory Oni fangs
      ctx.fillStyle = '#111115';
      ctx.beginPath();
      ctx.moveTo(-2.2, 3.0);
      ctx.quadraticCurveTo(2.4, 1.4, 6.6, 3.2);
      ctx.quadraticCurveTo(5.4, 6.4, 1.6, 6.2);
      ctx.quadraticCurveTo(-1.8, 6.0, -2.2, 3.0);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = '#f8fafc';
      ctx.beginPath();
      ctx.moveTo(-0.5, 5.4);
      ctx.lineTo(0.4, 1.8);
      ctx.lineTo(1.5, 5.5);
      ctx.moveTo(4.0, 5.4);
      ctx.lineTo(5.0, 1.6);
      ctx.lineTo(5.8, 5.2);
      ctx.closePath();
      ctx.fill();
      break;
    }

    default:
      break;
  }

  ctx.restore();
}

function liftClamp(vy: number): number {
  return clamp(vy / 500, -0.8, 0.8);
}

function drawHeadGear(ctx: CanvasRenderingContext2D, pose: Pose, look: Look): void {
  const { head } = pose;
  const f = pose.facing;
  const r = 8;
  const accent = resolveSkinColor(look.skin.color, pose.time);
  const hx = head.x;
  const hy = head.y;
  const t = pose.time;

  const clipHead = (fn: () => void) => {
    ctx.save();
    ctx.beginPath();
    ctx.arc(hx, hy, r + 0.2, 0, Math.PI * 2);
    ctx.clip();
    fn();
    ctx.restore();
  };

  // 1. Draw HEADGEAR FIRST so helmets/caps never completely hide the visor
  switch (look.skin.head) {
    case 'bandana': {
      clipHead(() => {
        ctx.fillStyle = accent;
        ctx.fillRect(hx - r, hy - 6.8, r * 2, 3.2);
      });
      const wave = Math.sin(t * 14) * 1.6;
      const sx = hx - f * (r - 1);
      const sy = hy - 5;
      const trail = -f * Math.min(6, Math.abs(pose.vx) / 60);
      ctx.strokeStyle = accent;
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.moveTo(sx, sy);
      ctx.quadraticCurveTo(sx - f * 5, sy + wave, sx - f * 9 + trail, sy + 2 + wave);
      ctx.moveTo(sx, sy + 1);
      ctx.quadraticCurveTo(sx - f * 4, sy + 4 - wave, sx - f * 8 + trail, sy + 6 - wave);
      ctx.stroke();
      break;
    }
    case 'cap':
      clipHead(() => {
        ctx.fillStyle = accent;
        ctx.fillRect(hx - r, hy - r, r * 2, r * 0.62);
      });
      ctx.strokeStyle = accent.startsWith('#') ? mixHex(accent, '#000000', 0.3) : '#1f242c';
      ctx.lineWidth = 2.2;
      line(ctx, [v(hx + f * 2, hy - 3.6), v(hx + f * (r + 5), hy - 3.1)]);
      break;
    case 'backwards_cap':
      // Generic baseball cap turned backwards (brim points behind, front snapback cutout)
      clipHead(() => {
        ctx.fillStyle = accent;
        ctx.fillRect(hx - r, hy - r, r * 2, r * 0.62);
      });
      // Top button + front snapback strap slot
      ctx.fillStyle = '#18181b';
      ctx.beginPath();
      ctx.arc(hx, hy - r - 0.5, 1.3, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#1f242c';
      ctx.fillRect(f > 0 ? hx + 3.5 : hx - 6.5, hy - 4.4, 3.0, 1.8);
      // Backward-pointing brim
      ctx.strokeStyle = accent.startsWith('#') ? mixHex(accent, '#000000', 0.28) : '#1f242c';
      ctx.lineWidth = 2.4;
      line(ctx, [v(hx - f * 2, hy - 3.6), v(hx - f * (r + 5.2), hy - 2.9)]);
      break;
    case 'beanie':
      ctx.fillStyle = accent;
      ctx.beginPath();
      ctx.arc(hx, hy - 2.6, r + 0.6, Math.PI, Math.PI * 2);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = '#1d222a';
      ctx.fillRect(hx - r - 0.5, hy - 4.4, r * 2 + 1, 2);
      break;
    case 'folded_beanie':
      // Ribbed knit skull-cap with thick contrasting folded cuff
      ctx.fillStyle = accent;
      ctx.beginPath();
      ctx.arc(hx, hy - 3.0, r + 0.9, Math.PI, Math.PI * 2);
      ctx.closePath();
      ctx.fill();
      // Knit vertical rib highlights
      ctx.strokeStyle = 'rgba(255,255,255,0.28)';
      ctx.lineWidth = 0.9;
      for (const ox of [-4, 0, 4]) {
        line(ctx, [v(hx + ox, hy - 10.5), v(hx + ox, hy - 5.2)]);
      }
      // Thick rolled knit cuff
      ctx.fillStyle = accent.startsWith('#') ? mixHex(accent, '#000000', 0.25) : '#334155';
      ctx.beginPath();
      ctx.roundRect(hx - r - 1.2, hy - 5.6, (r + 1.2) * 2, 3.2, 1.4);
      ctx.fill();
      break;
    case 'balaclava':
      // Heist Balaclava: matte charcoal knit ski mask with peach eye-slit & mouth stitch
      ctx.fillStyle = '#181b22';
      ctx.beginPath();
      ctx.arc(hx, hy, r + 0.7, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillRect(hx - 5.2, hy + 5.5, 10.4, 4.2);
      // Exposed eye slit around brow/eyes
      ctx.fillStyle = '#f1c29b';
      ctx.beginPath();
      ctx.roundRect(f > 0 ? hx + 0.2 : hx - 7.4, hy - 3.4, 7.2, 3.2, 1.5);
      ctx.fill();
      // Focused dark eye inside slit
      ctx.fillStyle = '#0f172a';
      ctx.beginPath();
      ctx.arc(hx + f * 4.5, hy - 1.8, 1.25, 0, Math.PI * 2);
      ctx.fill();
      // Subtle stitched mouth opening
      ctx.fillStyle = '#334155';
      ctx.fillRect(f > 0 ? hx + 2.0 : hx - 5.2, hy + 2.6, 3.2, 1.4);
      break;
    case 'cowboy':
      // Wide-brim saddle-brown cowboy Stetson with pinched crown & gold-buckled leather band
      ctx.fillStyle = '#8b5a2b';
      ctx.strokeStyle = '#4a2e14';
      ctx.lineWidth = 1.05;
      // Pinched high crown
      ctx.beginPath();
      ctx.moveTo(hx - 7.5, hy - 4.2);
      ctx.lineTo(hx - 5.8, hy - 12.6);
      ctx.quadraticCurveTo(hx, hy - 10.4, hx + 5.8, hy - 12.6);
      ctx.lineTo(hx + 7.5, hy - 4.2);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      // Dark leather hatband + gold buckle
      ctx.fillStyle = '#2c180a';
      ctx.fillRect(hx - 7.2, hy - 6.6, 14.4, 2.2);
      ctx.fillStyle = '#facc15';
      ctx.fillRect(hx + f * 2.2 - 1.2, hy - 6.4, 2.4, 1.8);
      // Sweeping upturned brim
      ctx.strokeStyle = '#734820';
      ctx.lineWidth = 2.8;
      ctx.beginPath();
      ctx.moveTo(hx - 13.5, hy - 5.4);
      ctx.quadraticCurveTo(hx, hy - 2.6, hx + 13.5, hy - 5.4);
      ctx.stroke();
      break;
    case 'cardboard_box':
      // Corrugated kraft-brown cardboard box over head with tape seam & hand-cut eye holes
      ctx.fillStyle = '#c28e54';
      ctx.strokeStyle = '#6b4722';
      ctx.lineWidth = 1.2;
      ctx.fillRect(hx - 9.2, hy - 10.2, 18.4, 18.2);
      ctx.strokeRect(hx - 9.2, hy - 10.2, 18.4, 18.2);
      // Top packing tape stripe
      ctx.fillStyle = '#e6cca4';
      ctx.fillRect(hx - 9.0, hy - 10.0, 18.0, 2.4);
      ctx.fillStyle = '#a3713c';
      ctx.fillRect(hx - 9.0, hy + 5.2, 18.0, 2.6);
      // Two crude cut-out dark eye holes + doodle mouth
      ctx.fillStyle = '#111115';
      ctx.beginPath();
      ctx.arc(hx + f * 2.0, hy - 1.6, 1.75, 0, Math.PI * 2);
      ctx.arc(hx + f * 6.2, hy - 1.6, 1.75, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#3f2812';
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      ctx.moveTo(hx + f * 1.6, hy + 2.8);
      ctx.lineTo(hx + f * 6.4, hy + 2.4);
      ctx.stroke();
      break;
    case 'gas_mask':
      // Tactical rubber respirator hood, twin emerald lenses & protruding side filter canister
      ctx.fillStyle = '#1f2429';
      ctx.strokeStyle = '#0b0d10';
      ctx.lineWidth = 1.0;
      ctx.beginPath();
      ctx.arc(hx, hy, r + 0.8, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      // Protruding snout + ribbed round filter canister
      ctx.fillStyle = '#2d343d';
      ctx.beginPath();
      ctx.roundRect(f > 0 ? hx + 3.5 : hx - 10.8, hy + 0.4, 7.3, 6.2, 2.0);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#475569';
      ctx.fillRect(f > 0 ? hx + 9.2 : hx - 11.4, hy + 1.4, 2.2, 4.2);
      // Twin glowing emerald circular goggle lenses
      ctx.fillStyle = '#10b981';
      ctx.strokeStyle = '#64748b';
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      ctx.arc(hx + f * 4.2, hy - 1.8, 2.8, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = 'rgba(255,255,255,0.65)';
      ctx.fillRect(hx + f * 4.2 - 1.1, hy - 3.2, 1.3, 1.1);
      break;
    case 'propeller_cap': {
      // Multi-color beanie panels + animated spinning top propeller (faster with horizontal speed!)
      const colors = ['#ef4444', '#facc15', '#3b82f6', '#22c55e'];
      for (let i = 0; i < 4; i++) {
        ctx.fillStyle = colors[i];
        ctx.beginPath();
        ctx.moveTo(hx, hy - 3.2);
        ctx.arc(hx, hy - 3.2, r + 0.6, Math.PI + (i * Math.PI) / 4, Math.PI + ((i + 1) * Math.PI) / 4);
        ctx.closePath();
        ctx.fill();
      }
      // Small front bill
      ctx.strokeStyle = '#2563eb';
      ctx.lineWidth = 2.0;
      line(ctx, [v(hx + f * 3, hy - 3.4), v(hx + f * (r + 3.5), hy - 3.0)]);
      // Brass stem + top hub
      ctx.strokeStyle = '#eab308';
      ctx.lineWidth = 1.8;
      line(ctx, [v(hx, hy - r - 2.6), v(hx, hy - r - 6.8)]);
      // Animated propeller blade width oscillates smoothly faster as movement speed increases
      const spinSpeed = 10 + Math.abs(pose.vx) * 0.09;
      const bladeW = 2.2 + Math.abs(Math.cos(t * spinSpeed)) * 7.8;
      ctx.fillStyle = '#facc15';
      ctx.strokeStyle = '#991b1b';
      ctx.lineWidth = 0.85;
      ctx.beginPath();
      ctx.ellipse(hx, hy - r - 7.0, bladeW, 1.75, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#ef4444';
      ctx.beginPath();
      ctx.arc(hx, hy - r - 7.0, 1.5, 0, Math.PI * 2);
      ctx.fill();
      break;
    }
    case 'tricorne':
      // Pirate Tricorne: dark 3-cornered captain hat with gold trim & white skull emblem
      ctx.fillStyle = '#1c1411';
      ctx.strokeStyle = '#f5b942';
      ctx.lineWidth = 1.25;
      ctx.beginPath();
      ctx.moveTo(hx - 12.2, hy - 4.2);
      ctx.quadraticCurveTo(hx - 6.5, hy - 14.2, hx + f * 1.5, hy - 11.4);
      ctx.quadraticCurveTo(hx + 7.5, hy - 14.0, hx + 12.2, hy - 4.2);
      ctx.quadraticCurveTo(hx, hy - 2.4, hx - 12.2, hy - 4.2);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      // Tiny white skull emblem on front
      ctx.fillStyle = '#f8fafc';
      ctx.beginPath();
      ctx.arc(hx + f * 3.0, hy - 7.8, 1.7, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillRect(hx + f * 3.0 - 1.1, hy - 6.4, 2.2, 1.0);
      break;
    case 'knight_helm': {
      // Steel medieval helm with cross-slit visor & animated flowing feather plume!
      const plumeTrail = clamp((-f * pose.vx) / 200, -0.7, 1.5);
      const wave = Math.sin(t * 9.5) * 1.8;
      // Animated flowing red/accent crest plume behind crown
      ctx.fillStyle = '#dc2626';
      ctx.beginPath();
      ctx.moveTo(hx - f * 1.5, hy - r - 1.5);
      ctx.quadraticCurveTo(hx - f * (8 + plumeTrail * 4), hy - r - 7.2 + wave, hx - f * (13 + plumeTrail * 6), hy - r - 1.5 + wave * 1.3);
      ctx.quadraticCurveTo(hx - f * (7 + plumeTrail * 3), hy - r - 2.2, hx - f * 1.0, hy - r + 1.0);
      ctx.closePath();
      ctx.fill();
      // Forged steel armet dome & chinplate
      ctx.fillStyle = '#94a3b8';
      ctx.strokeStyle = '#1e293b';
      ctx.lineWidth = 1.15;
      ctx.beginPath();
      ctx.arc(hx, hy - 0.5, r + 1.4, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      // Specular steel highlight
      ctx.fillStyle = '#e2e8f0';
      ctx.fillRect(hx - 4.5, hy - 7.2, 5.5, 2.2);
      // Dark medieval T-cross visor slit
      ctx.fillStyle = '#09090b';
      ctx.fillRect(f > 0 ? hx + 0.5 : hx - 8.5, hy - 2.6, 8.0, 2.1);
      ctx.fillRect(hx + f * 4.2 - 0.9, hy - 2.6, 1.8, 7.6);
      break;
    }
    case 'hazmat_hood':
      // Bright yellow biohazard containment hood + wide cyan curved shield
      ctx.fillStyle = '#facc15';
      ctx.strokeStyle = '#854d0e';
      ctx.lineWidth = 1.15;
      ctx.beginPath();
      ctx.arc(hx, hy, r + 1.4, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.fillRect(hx - 6.0, hy + 5.8, 12.0, 3.8);
      // Sealed dark rubber gasket + wide curved cyan faceplate
      ctx.fillStyle = '#1e293b';
      ctx.beginPath();
      ctx.roundRect(f > 0 ? hx - 0.5 : hx - 8.9, hy - 5.0, 9.4, 8.6, 3.2);
      ctx.fill();
      ctx.fillStyle = '#38bdf8';
      ctx.beginPath();
      ctx.roundRect(f > 0 ? hx + 0.6 : hx - 7.8, hy - 3.9, 7.2, 6.4, 2.4);
      ctx.fill();
      ctx.fillStyle = 'rgba(255,255,255,0.65)';
      ctx.fillRect(f > 0 ? hx + 2.2 : hx - 6.2, hy - 3.0, 3.4, 1.2);
      break;
    case 'astronaut':
      // Oversized glossy white EVA space helmet with gold-reflective faceplate & comms antenna
      ctx.strokeStyle = '#94a3b8';
      ctx.lineWidth = 1.3;
      line(ctx, [v(hx - f * 7.5, hy - 4), v(hx - f * 9.5, hy - 13.5)]);
      ctx.fillStyle = '#38bdf8';
      ctx.beginPath();
      ctx.arc(hx - f * 9.5, hy - 13.5, 1.3, 0, Math.PI * 2);
      ctx.fill();
      // White pressurized shell
      ctx.fillStyle = '#f8fafc';
      ctx.strokeStyle = '#475569';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.arc(hx, hy - 0.4, r + 2.1, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      // Metallic neck collar ring
      ctx.fillStyle = '#cbd5e1';
      ctx.fillRect(hx - 6.6, hy + 6.8, 13.2, 2.6);
      // Iconic curved gold-mirrored EVA visor
      ctx.fillStyle = '#f59e0b';
      ctx.strokeStyle = '#1e293b';
      ctx.lineWidth = 1.0;
      ctx.beginPath();
      ctx.roundRect(f > 0 ? hx - 0.8 : hx - 9.4, hy - 5.4, 10.2, 8.8, 4.0);
      ctx.fill();
      ctx.stroke();
      // Bright sun-glint arc on gold faceplate
      ctx.fillStyle = '#fef08a';
      ctx.beginPath();
      ctx.ellipse(hx + f * 5.2, hy - 2.6, 2.4, 1.2, -0.35 * f, 0, Math.PI * 2);
      ctx.fill();
      break;
    case 'beret':
      ctx.fillStyle = accent;
      ctx.beginPath();
      ctx.ellipse(hx - f * 1.5, hy - 6.6, r + 1.8, 3.8, -f * 0.16, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#14171d';
      ctx.fillRect(hx - r, hy - 5.2, r * 2, 1.8);
      break;
    case 'crown': {
      // Mythic Apex Crown — gleaming gold crown with imperial purple jewel centerpiece
      ctx.fillStyle = '#ffd44d';
      ctx.beginPath();
      ctx.moveTo(hx - 6.8, hy - 5.5);
      ctx.lineTo(hx - 7.4, hy - 12.8);
      ctx.lineTo(hx - 3.2, hy - 8.6);
      ctx.lineTo(hx, hy - 14.5);
      ctx.lineTo(hx + 3.2, hy - 8.6);
      ctx.lineTo(hx + 7.4, hy - 12.8);
      ctx.lineTo(hx + 6.8, hy - 5.5);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = '#9b6b08';
      ctx.lineWidth = 1;
      ctx.stroke();
      // Imperial purple Mythic gem in center of crown
      ctx.fillStyle = resolveSkinColor('royal_amethyst', t);
      ctx.beginPath();
      ctx.arc(hx, hy - 8.0, 1.5, 0, Math.PI * 2);
      ctx.fill();
      break;
    }
    case 'helmet':
    case 'nvg':
      // Raised rim so the visor slit underneath stays clearly readable
      ctx.fillStyle = '#2a3038';
      ctx.beginPath();
      ctx.arc(hx, hy - 2.2, r + 1.9, Math.PI, Math.PI * 2);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = '#171b21';
      ctx.lineWidth = 1.8;
      line(ctx, [v(hx - r - 2.2, hy - 2.4), v(hx + r + 2.2, hy - 2.4)]);
      ctx.strokeStyle = accent;
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.arc(hx, hy - 2.2, r - 1, Math.PI * 1.15, Math.PI * 1.55);
      ctx.stroke();
      if (look.skin.head === 'nvg') {
        ctx.fillStyle = '#20252c';
        ctx.fillRect(f > 0 ? hx + 4 : hx - 10, hy - 10.5, 6, 3.6);
        ctx.fillStyle = accent;
        ctx.fillRect(f > 0 ? hx + 9 : hx - 10.5, hy - 9.9, 1.5, 2.4);
      }
      break;
    case 'headset':
      ctx.strokeStyle = '#2a3038';
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.arc(hx, hy, r + 1.2, Math.PI * 1.08, Math.PI * 1.92);
      ctx.stroke();
      ctx.fillStyle = accent;
      ctx.beginPath();
      ctx.arc(hx - f * 1.5, hy + 0.5, 3.4, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#2a3038';
      ctx.lineWidth = 1.2;
      line(ctx, [v(hx - f * 1.5, hy + 2), v(hx + f * 5, hy + 4.5)]);
      break;
    case 'trollface':
    case 'ghostface':
    case 'blonde_girl':
    case 'trump':
    case 'maduro':
    case 'oni_mask':
      drawStickmanMask(ctx, look.skin.head, hx, hy, f, pose.vx, pose.vy ?? 0, t);
      break;
  }

  // 2. Draw VISOR / OPTICS ON TOP of headgear front edge so both stay clearly distinguishable
  const rainbowVisor =
    look.skin.visor === 'rainbow_visor' || look.skin.visor === 'holo_prism'
      ? resolveSkinColor('rainbow', t + 0.2)
      : accent;
  switch (look.skin.visor) {
    case 'visor':
    case 'rainbow_visor':
      ctx.fillStyle = '#141820';
      ctx.fillRect(f > 0 ? hx - 0.5 : hx - r - 0.5, hy - 3.6, r + 1.2, 4.4);
      ctx.fillStyle = rainbowVisor;
      ctx.fillRect(f > 0 ? hx + 0.6 : hx - r + 0.1, hy - 2.9, r - 0.3, 3.0);
      ctx.fillStyle = 'rgba(255,255,255,0.6)';
      ctx.fillRect(f > 0 ? hx + 2.5 : hx - 5.5, hy - 2.6, 3.2, 0.9);
      break;
    case 'cyclops':
      ctx.fillStyle = '#141820';
      ctx.fillRect(hx - r - 0.4, hy - 3.2, r * 2 + 0.8, 3.4);
      ctx.fillStyle = accent;
      ctx.fillRect(hx - r + 0.4, hy - 2.4, r * 2 - 0.8, 1.8);
      break;
    case 'mono':
      ctx.fillStyle = '#1a1f26';
      ctx.beginPath();
      ctx.arc(hx + f * 4.4, hy - 1.4, 3.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = accent;
      ctx.beginPath();
      ctx.arc(hx + f * 4.4, hy - 1.4, 2.0, 0, Math.PI * 2);
      ctx.fill();
      break;
    case 'goggles':
      ctx.strokeStyle = '#2b3038';
      ctx.lineWidth = 1.6;
      ctx.fillStyle = '#2b3038';
      ctx.fillRect(hx - r, hy - 2.6, r * 2, 2);
      ctx.fillStyle = accent;
      ctx.beginPath();
      ctx.arc(hx + f * 5, hy - 1.5, 3.1, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = 'rgba(255,255,255,0.72)';
      ctx.fillRect(hx + f * 5 - 1.2, hy - 3.1, 1.2, 1.2);
      break;
    case 'shades':
      ctx.fillStyle = '#050506';
      ctx.fillRect(f > 0 ? hx - 1 : hx - r, hy - 3.2, r + 1.2, 3.2);
      ctx.fillStyle = 'rgba(255,255,255,0.58)';
      ctx.fillRect(f > 0 ? hx + 3 : hx - 6, hy - 2.8, 2.6, 0.9);
      break;
    case 'aviators':
      // Gold wire-frame teardrop tinted aviators
      ctx.strokeStyle = '#eab308';
      ctx.lineWidth = 1.05;
      line(ctx, [v(hx - f * 2.5, hy - 2.4), v(hx + f * 8.2, hy - 2.4)]);
      ctx.fillStyle = '#14332a';
      ctx.beginPath();
      ctx.ellipse(hx + f * 5.0, hy - 0.8, 3.2, 2.4, 0.15 * f, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.strokeStyle = 'rgba(253,224,71,0.55)';
      ctx.lineWidth = 0.9;
      line(ctx, [v(hx + f * 3.4, hy - 1.8), v(hx + f * 5.4, hy + 0.4)]);
      break;
    case 'safety_glasses':
      // Clear icy-blue polycarbonate wrap-around safety glasses
      ctx.strokeStyle = '#e2e8f0';
      ctx.lineWidth = 1.1;
      line(ctx, [v(hx - f * 3.5, hy - 2.2), v(hx + f * 2.0, hy - 2.2)]);
      ctx.fillStyle = 'rgba(186, 230, 253, 0.56)';
      ctx.strokeStyle = '#94a3b8';
      ctx.lineWidth = 1.0;
      ctx.beginPath();
      ctx.roundRect(f > 0 ? hx + 0.4 : hx - 8.8, hy - 3.6, 8.4, 4.2, 1.5);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = 'rgba(255,255,255,0.85)';
      ctx.fillRect(f > 0 ? hx + 2.4 : hx - 6.8, hy - 2.9, 3.4, 0.95);
      break;
    case 'pixel_shades':
      // Iconic chunky stepped 8-bit black pixel thug shades with crisp white pixel glint squares
      ctx.fillStyle = '#050506';
      ctx.fillRect(f > 0 ? hx - 1.5 : hx - 8.8, hy - 3.4, 10.3, 2.2);
      ctx.fillRect(f > 0 ? hx + 1.2 : hx - 8.2, hy - 1.2, 7.0, 2.0);
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(f > 0 ? hx + 2.4 : hx - 7.0, hy - 2.6, 1.5, 1.4);
      ctx.fillRect(f > 0 ? hx + 4.4 : hx - 5.0, hy - 1.2, 1.5, 1.4);
      break;
    case 'welding_goggles':
      // Heavy bronze industrial welding cups + dark emerald glass + leather strap
      ctx.fillStyle = '#3f2e21';
      ctx.fillRect(hx - r - 0.3, hy - 2.8, r * 2 + 0.6, 2.4);
      ctx.fillStyle = '#78350f';
      ctx.strokeStyle = '#d97706';
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      ctx.arc(hx + f * 5.2, hy - 1.5, 3.4, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#065f46';
      ctx.beginPath();
      ctx.arc(hx + f * 5.2, hy - 1.5, 2.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#34d399';
      ctx.fillRect(hx + f * 5.2 - 1.0, hy - 2.7, 1.2, 1.0);
      break;
    case 'disguise':
      // Classic Groucho novelty disguise: horn-rimmed glasses, bushy brow, bulbous nose & novelty stache
      ctx.fillStyle = '#18181b';
      ctx.fillRect(f > 0 ? hx + 1.0 : hx - 8.4, hy - 5.2, 7.4, 1.6); // bushy eyebrow
      ctx.strokeStyle = '#111115';
      ctx.lineWidth = 1.3;
      ctx.fillStyle = 'rgba(255,255,255,0.22)';
      ctx.beginPath();
      ctx.arc(hx + f * 4.8, hy - 1.8, 2.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      // Bulbous comedic peach nose
      ctx.fillStyle = '#f5b895';
      ctx.strokeStyle = '#b46f4e';
      ctx.lineWidth = 0.85;
      ctx.beginPath();
      ctx.ellipse(hx + f * 7.6, hy + 0.8, 2.6, 2.0, 0.2 * f, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      // Hanging dark novelty mustache
      ctx.fillStyle = '#18181b';
      ctx.beginPath();
      ctx.ellipse(hx + f * 6.2, hy + 3.4, 3.6, 1.45, 0, 0, Math.PI * 2);
      ctx.fill();
      break;
    case 'cyber_scan': {
      // Sleek neon-cyan HUD targeting visor with animated sweeping scanner dot
      ctx.fillStyle = '#09141f';
      ctx.strokeStyle = '#22d3ee';
      ctx.lineWidth = 1.0;
      ctx.beginPath();
      ctx.moveTo(hx + f * 0.2, hy - 3.8);
      ctx.lineTo(hx + f * 9.6, hy - 2.6);
      ctx.lineTo(hx + f * 8.4, hy + 1.0);
      ctx.lineTo(hx + f * 0.2, hy + 0.2);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      const scanPos = 0.5 + 0.5 * Math.sin(t * 7.5);
      ctx.fillStyle = '#f43f5e';
      ctx.fillRect(hx + f * (1.4 + scanPos * 6.4) - 0.9, hy - 2.3, 1.8, 2.2);
      break;
    }
    case 'laser_monocle': {
      // Tactical cybernetic monocle with pulsing red laser emitter
      const pulse = 0.65 + 0.35 * Math.sin(t * 9.0);
      ctx.fillStyle = '#1e293b';
      ctx.beginPath();
      ctx.arc(hx + f * 4.8, hy - 1.4, 3.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = `rgba(239, 68, 68, ${pulse})`;
      ctx.beginPath();
      ctx.arc(hx + f * 4.8, hy - 1.4, 2.0, 0, Math.PI * 2);
      ctx.fill();
      // Subtle short red laser emitter glint out front
      ctx.strokeStyle = `rgba(248, 113, 113, ${pulse * 0.6})`;
      ctx.lineWidth = 1.1;
      line(ctx, [v(hx + f * 6.5, hy - 1.4), v(hx + f * 15.5, hy - 1.4)]);
      break;
    }
    case 'ski_mirror': {
      // Wide curved athletic ski goggles with vibrant orange-magenta-cyan mirror bands (zero per-frame gradients)
      ctx.fillStyle = '#f8fafc';
      ctx.fillRect(hx - r - 0.4, hy - 2.8, r * 2 + 0.8, 2.6);
      const gx = f > 0 ? hx - 0.6 : hx - 8.6;
      ctx.fillStyle = '#ec4899';
      ctx.strokeStyle = '#0f172a';
      ctx.lineWidth = 1.15;
      ctx.beginPath();
      ctx.roundRect(gx, hy - 4.2, 9.2, 5.2, 2.3);
      ctx.fill();
      ctx.fillStyle = '#f97316';
      ctx.fillRect(gx + 0.8, hy - 3.6, 3.0, 4.0);
      ctx.fillStyle = '#22d3ee';
      ctx.fillRect(gx + 5.8, hy - 3.6, 2.6, 4.0);
      ctx.stroke();
      ctx.fillStyle = 'rgba(255,255,255,0.72)';
      ctx.fillRect(gx + 2.0, hy - 3.3, 4.4, 1.0);
      break;
    }
    case 'holo_prism': {
      // Legendary angular wrap shades with animated dual-prism rainbow lens (zero per-frame gradients)
      const colA = resolveSkinColor('rainbow', t * 0.75);
      const colB = resolveSkinColor('rainbow', t * 0.75 + 0.35);
      ctx.fillStyle = colA;
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 1.0;
      ctx.beginPath();
      ctx.moveTo(hx - f * 1.0, hy - 3.6);
      ctx.lineTo(hx + f * 9.8, hy - 3.2);
      ctx.lineTo(hx + f * 8.2, hy + 0.8);
      ctx.lineTo(hx + f * 0.8, hy + 0.3);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = colB;
      ctx.beginPath();
      ctx.moveTo(hx + f * 4.4, hy - 3.4);
      ctx.lineTo(hx + f * 9.6, hy - 3.1);
      ctx.lineTo(hx + f * 8.1, hy + 0.7);
      ctx.lineTo(hx + f * 3.8, hy + 0.5);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = 'rgba(255,255,255,0.82)';
      ctx.fillRect(f > 0 ? hx + 3.2 : hx - 6.6, hy - 2.6, 3.2, 0.9);
      break;
    }
    default: {
      // Full-face masks & sealed helmets have their own custom eyes/features unless an optic is layered over them
      if (hidesDefaultEye(look.skin.head)) break;
      // simple white eye for facing readability (dark outline so it pops on rainbow head too)
      ctx.fillStyle = '#0b0c0f';
      ctx.beginPath();
      ctx.ellipse(hx + f * 4.3, hy - 1.2, 2.2, 2.8, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#f4f4f4';
      ctx.beginPath();
      ctx.ellipse(hx + f * 4.3, hy - 1.2, 1.5, 2.1, 0, 0, Math.PI * 2);
      ctx.fill();
    }
  }
}

/** Overhead tag: name (with animated rainbow + purple ADMIN badge for verified admin), team chevron and tiny HP bar. */
export function drawNameTag(
  ctx: CanvasRenderingContext2D,
  s: Stickman,
  showTeam: boolean,
  isLocal: boolean,
  hostile: boolean,
): void {
  const h = s.head();
  const top = h ? h.y - 14 : s.y - 40;
  const col = showTeam ? TEAM_COLORS[s.team] : isLocal ? '#ffd166' : '#e8eaee';
  ctx.save();
  ctx.textAlign = 'center';
  ctx.textBaseline = 'alphabetic';
  ctx.font = '700 10.5px "Chakra Petch", Rajdhani, sans-serif';

  if (s.isAdmin) {
    // Verified Admin nameplate: crisp purple ADMIN badge + zero-allocation animated rainbow wave text
    const badgeText = 'ADMIN';
    ctx.font = '700 8px "Chakra Petch", sans-serif';
    const bw = ctx.measureText(badgeText).width + 8;
    ctx.font = '700 10.5px "Chakra Petch", Rajdhani, sans-serif';
    const nw = ctx.measureText(s.name).width;
    const gap = 4;
    const totalW = bw + gap + nw;
    const startX = s.x - totalW / 2;
    const baseY = top - 7;

    // Purple ADMIN pill
    ctx.fillStyle = '#7c3aed';
    ctx.fillRect(startX, baseY - 8.5, bw, 10.5);
    ctx.strokeStyle = '#d8b4fe';
    ctx.lineWidth = 0.9;
    ctx.strokeRect(startX, baseY - 8.5, bw, 10.5);
    ctx.font = '700 8px "Chakra Petch", sans-serif';
    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'center';
    ctx.fillText(badgeText, startX + bw / 2, baseY - 0.6);

    // Animated rainbow gradient username (per-character HSL wave — zero createLinearGradient calls)
    ctx.font = '700 10.5px "Chakra Petch", Rajdhani, sans-serif';
    ctx.textAlign = 'left';
    let cx = startX + bw + gap;
    const hueBase = (s.time * 210) % 360;
    for (let i = 0; i < s.name.length; i++) {
      const ch = s.name[i];
      ctx.fillStyle = 'rgba(0,0,0,0.75)';
      ctx.fillText(ch, cx + 0.8, baseY + 0.8);
      ctx.fillStyle = `hsl(${(hueBase + i * 28) % 360}, 100%, 66%)`;
      ctx.fillText(ch, cx, baseY);
      cx += ctx.measureText(ch).width;
    }
    ctx.textAlign = 'center';
  } else if (!isLocal) {
    if (s.isBot) {
      // Discrete muted BOT badge next to bot's overhead name
      ctx.font = '700 10.5px "Chakra Petch", Rajdhani, sans-serif';
      const nw = ctx.measureText(s.name).width;
      ctx.font = '700 7px "Chakra Petch", sans-serif';
      const bw = ctx.measureText('BOT').width + 6;
      const gap = 3;
      const totalW = nw + gap + bw;
      const startX = s.x - totalW / 2;
      const baseY = top - 7;

      ctx.textAlign = 'left';
      ctx.font = '700 10.5px "Chakra Petch", Rajdhani, sans-serif';
      ctx.fillStyle = 'rgba(0,0,0,0.55)';
      ctx.fillText(s.name, startX + 0.8, baseY + 0.8);
      ctx.fillStyle = col;
      ctx.globalAlpha = hostile ? 0.9 : 0.75;
      ctx.fillText(s.name, startX, baseY);

      const bx = startX + nw + gap;
      ctx.globalAlpha = 0.78;
      ctx.fillStyle = 'rgba(15,23,42,0.78)';
      ctx.fillRect(bx, baseY - 7.5, bw, 9);
      ctx.strokeStyle = 'rgba(148,163,184,0.48)';
      ctx.lineWidth = 0.8;
      ctx.strokeRect(bx, baseY - 7.5, bw, 9);
      ctx.font = '700 7px "Chakra Petch", sans-serif';
      ctx.fillStyle = '#94a3b8';
      ctx.textAlign = 'center';
      ctx.fillText('BOT', bx + bw / 2, baseY - 0.8);
    } else {
      ctx.fillStyle = 'rgba(0,0,0,0.55)';
      ctx.fillText(s.name, s.x + 0.8, top - 6.2);
      ctx.fillStyle = col;
      ctx.globalAlpha = hostile ? 0.9 : 0.75;
      ctx.fillText(s.name, s.x, top - 7);
    }
  }
  ctx.globalAlpha = 1;
  ctx.fillStyle = s.isAdmin ? '#c084fc' : col;
  ctx.beginPath();
  ctx.moveTo(s.x - 4, top - 3);
  ctx.lineTo(s.x + 4, top - 3);
  ctx.lineTo(s.x, top + 1.5);
  ctx.closePath();
  ctx.fill();
  if ((s.hp < s.maxHp || s.shield > 0) && !isLocal) {
    ctx.fillStyle = 'rgba(0,0,0,0.6)';
    ctx.fillRect(s.x - 13, top - 22, 26, 3);
    ctx.fillStyle = s.hp > 50 ? '#4ade80' : s.hp > 25 ? '#ffb020' : '#ff4d4f';
    ctx.fillRect(s.x - 13, top - 22, 26 * (s.hp / s.maxHp), 3);
    if (s.shield > 0) {
      ctx.fillStyle = 'rgba(0,0,0,0.6)';
      ctx.fillRect(s.x - 13, top - 26, 26, 2.5);
      ctx.fillStyle = '#38bdf8';
      ctx.fillRect(s.x - 13, top - 26, 26 * Math.min(1, s.shield / s.maxShield), 2.5);
    }
  }
  ctx.restore();
}

export function mixHex(a: string, b: string, t: number): string {
  const pa = parseInt(a.slice(1), 16);
  const pb = parseInt(b.slice(1), 16);
  const r = Math.round(((pa >> 16) & 255) * (1 - t) + ((pb >> 16) & 255) * t);
  const g = Math.round(((pa >> 8) & 255) * (1 - t) + ((pb >> 8) & 255) * t);
  const bl = Math.round((pa & 255) * (1 - t) + (pb & 255) * t);
  return `rgb(${r},${g},${bl})`;
}
