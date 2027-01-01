import { Projectile } from '../entities/Projectile';
import {
  Stickman,
  computeShotBloomStep,
  computeShotRecoil,
  computeWeaponSpread,
  type CollisionMap,
} from '../entities/Stickman';
import { GUN_GAME_LADDER, MIRROR_WEAPON_POOL, POWER_WEAPONS, WEAPONS, WeaponState, isPowerWeapon, isValidMirrorWeapon } from '../entities/Weapon';
import {
  AIRDROP_CRATE_H,
  AIRDROP_CRATE_MAX_HP,
  AIRDROP_CRATE_W,
  AIRDROP_FALL_IMPACT_DAMAGE,
  GRENADE_THROW_SPEED,
  TURRET_BURST_COUNT,
  TURRET_BURST_INTERVAL,
  TURRET_BURST_PAUSE,
  TURRET_DAMAGE,
  TURRET_DECAY_PER_SEC,
  TURRET_HEAD_Y_OFF,
  TURRET_HITBOX_H,
  TURRET_HITBOX_W,
  TURRET_LIFETIME,
  TURRET_LOCK_DELAY,
  TURRET_MAX_HP,
  TURRET_RANGE,
  getAirdropBalloonPos,
  type AirdropCrate,
  type BreakableCrate,
  type FlagState,
  type Grenade,
  type NukeBomb,
  type Pickup,
  type PickupKind,
  type SentryTurret,
  type SmokeCloud,
  type ThrownKnife,
} from '../entities/WorldObjects';
import type { KitDef } from '../data/kits';
import type { SkinLoadout } from '../data/skins';
import { CROUCH_COVER_HEIGHT, CROUCH_COVER_WIDTH, type GameMap } from '../maps/MapBase';
import type { NetWorldSnapshot } from '../network/NetworkClient';
import { Match } from './Match';
import { GRAVITY, pointInSolid, raycast, segCircle, segRect, type Solid } from './Physics';
import {
  clamp,
  emptyCommand,
  pick,
  rand,
  type GameEvent,
  type GameMode,
  type GrenadeKind,
  type KillCause,
  type MatchDuration,
  type PlayerCommand,
  type TeamId,
  type WeaponId,
} from './types';

interface PredictedInputFrame {
  seq: number;
  cmd: PlayerCommand;
  dt: number;
  x: number;
  y: number;
}

interface HitboxPoseSnap {
  id: number;
  x: number;
  y: number;
  h: number;
  facing: number;
  crouching: boolean;
  rolling: boolean;
  alive: boolean;
}

interface HitboxHistoryFrame {
  time: number;
  count: number;
  poses: HitboxPoseSnap[];
}

const RECONCILE_DEADZONE_PX = 6;
const RECONCILE_HARDSNAP_PX = 120;
const MAX_INPUT_HISTORY = 120;
/** ~366 ms hitbox ring buffer at 60 Hz for host-side lag compensation (>300 ms history). */
const MAX_HITBOX_HISTORY = 22;
/** Matches default adaptive EntityInterpBuffer delay (65 ms) for fallback rewind calculation. */
const REMOTE_INTERP_DELAY_SEC = 0.065;
/** Strict upper bound on lag-compensation rewind (220 ms) so 100–160 ms RTT shots register cleanly without behind-cover abuse. */
const MAX_LAG_COMP_SEC = 0.22;
/** Optimistic client action confirmation window (450 ms) before cleanly reconciling/restoring rejected state. */
const PENDING_ACTION_TTL_SEC = 0.45;
const NOOP_EMIT = (_e: GameEvent): void => {};
/** Shared ballistic physics & bounce rules for hand-thrown Frag grenades and `gl` 40mm grenades. */
const GRENADE_GRAVITY = 920;
// Modest, skill-rewarding swept collision thickness & headshot edge forgiveness for Bolt-Action Sniper only
const SNIPER_HEAD_FORGIVENESS = 3.0; // px added to 8.5 px head radius -> 11.5 px (upper neck/head graze)
const SNIPER_BODY_RADIUS = 2.0; // px added to body rect padding (x-2, y-2, w+4, h+4)
const GRENADE_BOUNCE_VX = 0.56;
const GRENADE_BOUNCE_VY = 0.48;
const GRENADE_MAX_BOUNCES = 1;
const GRENADE_FUSE_SEC = 1.85;
const FRAG_BLAST_RADIUS = 220;
const FRAG_CENTER_DAMAGE = 215;
const FRAG_SELF_DAMAGE_MULT = 0.42;
const FRAG_KNOCKBACK = 540;
const FRAG_KILL_FORCE = 1950;

/** Plain-data snapshot of the authoritative state (for Phase 2 netcode). */
export interface WorldSnapshot {
  time: number;
  phase: string;
  timeLeft: number;
  teamScore: [number, number];
  players: {
    id: number;
    x: number;
    y: number;
    vx: number;
    vy: number;
    h: number;
    aim: number;
    facing: number;
    hp: number;
    alive: boolean;
    slot: number;
    ammo: number;
    flags: number; // bit0 crouch, bit1 roll, bit2 wall, bit3 ladder, bit4 grounded
    kills: number;
    deaths: number;
  }[];
  projectiles: { x: number; y: number; vx: number; vy: number; w: WeaponId; o: number }[];
}

/**
 * Authoritative simulation. Pure state + rules: consumes PlayerCommands,
 * produces GameEvents. Contains no rendering, audio or DOM code, so the exact
 * same class can run on a Node/Socket.io server in Phase 2.
 */
export class World {
  map: GameMap;
  mode: GameMode;
  /** Active single locked weapon for every fighter in FFA Mirror (`null` in all other modes). */
  mirrorWeapon: WeaponId | null = null;
  players: Stickman[] = [];
  projectiles: Projectile[] = [];
  crates: BreakableCrate[] = [];
  airdrops: AirdropCrate[] = [];
  pickups: Pickup[] = [];
  knives: ThrownKnife[] = [];
  grenades: Grenade[] = [];
  smokes: SmokeCloud[] = [];
  nukeBombs: NukeBomb[] = [];
  flags: FlagState[] = [];
  turrets: SentryTurret[] = [];
  events: GameEvent[] = [];
  time = 0;
  tick = 0;
  match: Match;
  private nextId = 1;
  private nextObjId = 1;
  private activeSolids: Solid[] = [];
  private collisionMap: CollisionMap;
  private airdropT = 18;
  private jetpackRespawnT = 24;
  private mirrorPickupT = 9;
  private lastAckSeq = new Map<number, number>();
  private playerRewindSec = new Map<number, number>();
  private hitboxHistory: HitboxHistoryFrame[] = [];
  private hitboxHead = 0;
  private hitboxCount = 0;
  private savedPoses: {
    p: Stickman;
    x: number;
    y: number;
    h: number;
    facing: number;
    crouching: boolean;
    rolling: boolean;
  }[] = [];
  private inputHistory: PredictedInputFrame[] = [];
  private highestAckSeq = 0;
  /** Purely visual smoothing offset decayed each tick so physics reconciliation never micro-snaps on screen. */
  localVisualOffX = 0;
  localVisualOffY = 0;
  /** UTC epoch ms when the next online match starts (synced in snapshots for tab-safe countdowns). */
  nextMatchAt = 0;
  /** Non-host translucent preview of a locally deploying Sentry Turret until host confirms (or TTL expires). */
  pendingTurretPreview: SentryTurret | null = null;
  private pendingTurretUntil = 0;
  private pendingTurretBaselineIds = new Set<number>();

  // Non-host stale-snapshot guards (seq + TTL) so 100–160 ms old snapshots never flicker weapons/inventory backward
  private pendingSlotSeq = 0;
  private pendingSlotUntil = 0;
  private pendingReloadSeq = 0;
  private pendingReloadUntil = 0;
  private pendingFireSeq = 0;
  private pendingFireUntil = 0;
  private pendingInvSeq = 0;
  private pendingInvUntil = 0;
  private pendingHealUntil = 0;
  private pendingShieldUntil = 0;

  // Non-host optimistic world interaction maps (short confirmation TTL -> clean confirm or rejection restore)
  private pendingPickups = new Map<number, number>();
  private pendingKnifePickups = new Map<number, number>();
  private pendingCrateDmg = new Map<number, { hp: number; until: number }>();
  private pendingBrokenCrates = new Map<number, number>();
  private pendingBalloonPops = new Map<number, number>();
  private pendingAirdropDmg = new Map<number, { hp: number; until: number }>();
  private pendingBrokenAirdrops = new Map<number, number>();
  private localThrowNonce = 0;

  // Deduplication windows (ms wall-clock) so echoed host FX/SFX never double-play after 0 ms local feedback
  private dedupPickups = new Map<number, number>();
  private dedupCrateBreaks = new Map<number, number>();
  private dedupBalloonPops = new Map<number, number>();
  private dedupTurretDeployUntil = 0;
  private dedupLocalPickupUntil = 0;

  // Reusable scratch collections for applyNetSnapshot() (eliminates 120+ Set/Map GC allocations/sec at 30 Hz)
  private snapIdScratch = new Set<number>();
  private prevAirdropsScratch = new Map<number, AirdropCrate>();

  private readonly emit = (e: GameEvent) => this.events.push(e);

  constructor(map: GameMap, mode: GameMode, duration: MatchDuration = 120, mirrorWeapon?: WeaponId) {
    this.map = map;
    this.mode = mode;
    this.mirrorWeapon =
      mode === 'mirror'
        ? isValidMirrorWeapon(mirrorWeapon)
          ? mirrorWeapon
          : pick(MIRROR_WEAPON_POOL)
        : null;
    this.match = new Match(mode, duration);
    this.collisionMap = { solids: this.activeSolids, ladders: map.ladders };
    this.spawnInitialObjects();
  }

  getSolids(): Solid[] {
    return this.activeSolids;
  }

  private rebuildSolids(): void {
    this.activeSolids.length = 0;
    for (const s of this.map.solids) this.activeSolids.push(s);
    for (const c of this.crates) if (c.alive) this.activeSolids.push(c.solid);
  }

  private spawnInitialObjects(): void {
    this.crates.length = 0;
    this.airdrops.length = 0;
    this.pickups.length = 0;
    this.knives.length = 0;
    this.grenades.length = 0;
    this.smokes.length = 0;
    this.nukeBombs.length = 0;
    this.flags.length = 0;
    this.turrets.length = 0;
    this.hitboxHead = 0;
    this.hitboxCount = 0;
    this.playerRewindSec.clear();
    this.jetpackRespawnT = this.map.id === 'sandbox' ? 12 : 24;
    if (this.mode === 'ctf') {
      const bases = this.map.flagBases ?? {
        1: { x: 155, y: this.map.spawns[0]?.y ?? 1000 },
        2: { x: this.map.width - 155, y: this.map.spawns[0]?.y ?? 1000 },
      };
      this.flags.push(
        { team: 1, homeX: bases[1].x, homeY: bases[1].y, x: bases[1].x, y: bases[1].y, carrierId: -1, atBase: true, dropT: 0 },
        { team: 2, homeX: bases[2].x, homeY: bases[2].y, x: bases[2].x, y: bases[2].y, carrierId: -1, atBase: true, dropT: 0 },
      );
    }
    // Gun Game is strictly free of crates, airdrops, pickups, and Power Weapons.
    // FFA Mirror disables crates/airdrops/weapons/gadgets and spawns ONLY Health & Shield pickups.
    if (this.mode === 'mirror') {
      const spots =
        this.map.pickupSpawns.length >= 2
          ? this.map.pickupSpawns.map((ps) => ({ x: ps.x, y: ps.y }))
          : this.map.breakableSpawns.length > 0
            ? this.map.breakableSpawns.slice(0, 4).map((bs) => ({ x: bs.x + CROUCH_COVER_WIDTH / 2, y: bs.y }))
            : this.map.spawns.slice(0, 3);
      for (let i = 0; i < Math.min(4, spots.length); i++) {
        const pt = spots[i];
        this.spawnPickup(pt.x, pt.y, i % 2 === 0 ? 'medkit' : 'shield', false, false);
      }
    } else if (this.mode !== 'gungame') {
      for (const sp of this.map.breakableSpawns) {
        this.spawnCrate(sp.x, sp.y);
      }
      for (const ps of this.map.pickupSpawns) {
        this.spawnPickup(ps.x, ps.y, ps.kind, false, false);
      }
    }
    this.rebuildSolids();
  }

  /** Counts active instances of a Power Weapon across alive player hands, floor pickups, and active airdrops. */
  private countActivePowerWeapon(wid: WeaponId): number {
    let n = 0;
    for (const p of this.players) {
      if (p.alive && p.hasPrimary && p.weapons[0].def.id === wid && p.weapons[0].ammo > 0) n++;
    }
    for (const pk of this.pickups) {
      if (pk.kind === 'rare_weapon' && pk.weaponId === wid && (pk.weaponAmmo === undefined || pk.weaponAmmo > 0)) n++;
    }
    for (const a of this.airdrops) {
      if (a.lootKind === 'rare_weapon' && a.lootWeaponId === wid) n++;
    }
    return n;
  }

  /** Picks a random Power Weapon with < 1 active instance in the world (anti-spam cap). */
  private pickUncappedPowerWeapon(): WeaponId | null {
    const uncapped = POWER_WEAPONS.filter((w) => this.countActivePowerWeapon(w) < 1);
    if (uncapped.length === 0) return null;
    return pick(uncapped);
  }

  /** Crate table: 14% Jetpack, 14% Shield, 22% Grenades, 22% Medkit, 13% Power Weapon, 15% Sentry Turret. */
  private rollCrateLoot(): { kind: PickupKind; weaponId?: WeaponId } {
    const r = Math.random();
    if (r < 0.14) return { kind: 'jetpack' };
    if (r < 0.28) return { kind: 'shield' };
    if (r < 0.50) return { kind: 'grenade' };
    if (r < 0.72) return { kind: 'medkit' };
    if (r < 0.85) {
      const pw = this.pickUncappedPowerWeapon();
      if (pw) return { kind: 'rare_weapon', weaponId: pw };
      return { kind: Math.random() < 0.5 ? 'medkit' : 'shield' };
    }
    return { kind: 'turret' };
  }

  /** Airdrop table (no grenades): 20% Jetpack, 18% Shield, 20% Medkit, 22% Power Weapon, 20% Sentry Turret. */
  private rollAirdropLoot(): { kind: PickupKind; weaponId?: WeaponId } {
    const r = Math.random();
    if (r < 0.20) return { kind: 'jetpack' };
    if (r < 0.38) return { kind: 'shield' };
    if (r < 0.58) return { kind: 'medkit' };
    if (r < 0.80) {
      const pw = this.pickUncappedPowerWeapon();
      if (pw) return { kind: 'rare_weapon', weaponId: pw };
      return { kind: Math.random() < 0.5 ? 'medkit' : 'shield' };
    }
    return { kind: 'turret' };
  }

  spawnCrate(x: number, y: number): BreakableCrate {
    const w = CROUCH_COVER_WIDTH;
    const h = CROUCH_COVER_HEIGHT;
    const solid: Solid = { x, y, w, h, kind: 'crate', oneWay: false, climbable: false };
    const crate: BreakableCrate = { id: this.nextObjId++, x, y, w, h, hp: 55, maxHp: 55, alive: true, flash: 0, solid };
    if (this.mode !== 'gungame' && this.mode !== 'mirror') {
      this.crates.push(crate);
      this.rebuildSolids();
    }
    return crate;
  }

  spawnAirdrop(x: number): AirdropCrate | null {
    if (this.mode === 'gungame' || this.mode === 'mirror') return null;
    const loot = this.rollAirdropLoot();
    const drop: AirdropCrate = {
      id: this.nextObjId++,
      x,
      y: 86,
      vx: 0,
      vy: 66,
      w: AIRDROP_CRATE_W,
      h: AIRDROP_CRATE_H,
      hp: AIRDROP_CRATE_MAX_HP,
      maxHp: AIRDROP_CRATE_MAX_HP,
      balloonAlive: true,
      grounded: false,
      flash: 0,
      swayPhase: rand(0, Math.PI * 2),
      life: 32,
      lootKind: loot.kind,
      lootWeaponId: loot.weaponId,
    };
    this.airdrops.push(drop);
    return drop;
  }

  spawnPickup(
    x: number,
    y: number,
    kind: PickupKind,
    damaged = false,
    parachute = false,
    weaponId?: WeaponId,
    dropOwnerId = -1,
    tossVx?: number,
    weaponAmmo?: number,
  ): Pickup {
    const fallbackPower = this.pickUncappedPowerWeapon() ?? 'sniper';
    const resolvedWid = kind === 'rare_weapon' ? (weaponId ?? fallbackPower) : undefined;
    const isPower = Boolean(resolvedWid && isPowerWeapon(resolvedWid));
    const p: Pickup = {
      id: this.nextObjId++,
      x,
      y,
      vx: tossVx ?? (damaged ? rand(-90, 90) : rand(-40, 40)),
      vy: parachute ? 65 : damaged ? -180 : -160,
      kind,
      weaponId: resolvedWid,
      weaponAmmo,
      // Jetpacks & Power Weapons persist longer on the ground so players can reach/recover them; empty Power Weapons despawn immediately
      life: damaged ? 3.5 : kind === 'jetpack' ? 36 : isPower ? 28 : 18,
      bob: rand(0, Math.PI * 2),
      grounded: false,
      damaged,
      sparkT: 0.1,
      parachute,
      pickupCd: dropOwnerId >= 0 ? 0.8 : 0,
      dropOwnerId,
    };
    const emptyPowerDrop = isPower && typeof weaponAmmo === 'number' && weaponAmmo <= 0;
    const blockedByMirror = this.mode === 'mirror' && kind !== 'medkit' && kind !== 'shield';
    if (this.mode !== 'gungame' && !blockedByMirror && !emptyPowerDrop) this.pickups.push(p);
    return p;
  }

  respawnAllBots(): void {
    for (const p of this.players) {
      if (!p.isBot) continue;
      const sp = this.match.pickSpawn(this, p);
      p.spawn(sp.x, sp.y);
      this.emit({ type: 'spawn', id: p.id });
    }
  }

  addPlayer(name: string, team: TeamId, isBot: boolean, skin: SkinLoadout, kit: KitDef): Stickman {
    const s = new Stickman(this.nextId++, name, team, isBot, skin, kit);
    s.gunGame = this.mode === 'gungame';
    s.mirrorWeapon = this.mode === 'mirror' ? this.mirrorWeapon : null;
    this.players.push(s);
    return s;
  }

  get(id: number): Stickman | undefined {
    return this.players.find((p) => p.id === id);
  }

  hostile(a: Stickman, b: Stickman): boolean {
    if (a === b) return false;
    return (this.mode !== 'tdm' && this.mode !== 'ctf') || a.team !== b.team;
  }

  lineOfSight(x0: number, y0: number, x1: number, y1: number): boolean {
    if (raycast(this.activeSolids, x0, y0, x1, y1) !== null) return false;
    // Active smoke clouds block line of sight
    for (const sc of this.smokes) {
      if (sc.life <= 0.35) continue;
      const grow = Math.min(1, (sc.maxLife - sc.life) / 0.36);
      const curR = sc.r * (0.35 + 0.65 * grow) * 0.82;
      if (segCircle(x0, y0, x1, y1, sc.x, sc.y, curR) >= 0) return false;
    }
    return true;
  }

  /** Returns normalized [0..1] distance along segment where an active smoke cloud occludes a laser/sightline. */
  raycastSmoke(x0: number, y0: number, x1: number, y1: number): number {
    let bestT = 1;
    for (const sc of this.smokes) {
      if (sc.life <= 0.25) continue;
      const grow = Math.min(1, (sc.maxLife - sc.life) / 0.36);
      const curR = sc.r * (0.35 + 0.65 * grow) * 0.84;
      const t = segCircle(x0, y0, x1, y1, sc.x, sc.y, curR);
      if (t >= 0 && t < bestT) bestT = t;
    }
    return bestT;
  }

  start(): void {
    this.match.spawnAll(this);
  }

  setLastAckSeq(playerId: number, seq: number): void {
    if (seq > 0) this.lastAckSeq.set(playerId, seq);
  }

  resetClientPrediction(): void {
    this.inputHistory.length = 0;
    this.highestAckSeq = 0;
    this.localVisualOffX = 0;
    this.localVisualOffY = 0;
    this.pendingTurretPreview = null;
    this.pendingTurretUntil = 0;
    this.pendingTurretBaselineIds.clear();
    this.pendingSlotSeq = 0;
    this.pendingSlotUntil = 0;
    this.pendingReloadSeq = 0;
    this.pendingReloadUntil = 0;
    this.pendingFireSeq = 0;
    this.pendingFireUntil = 0;
    this.pendingInvSeq = 0;
    this.pendingInvUntil = 0;
    this.pendingHealUntil = 0;
    this.pendingShieldUntil = 0;
    this.pendingPickups.clear();
    this.pendingKnifePickups.clear();
    this.pendingCrateDmg.clear();
    this.pendingBrokenCrates.clear();
    this.pendingBalloonPops.clear();
    this.pendingAirdropDmg.clear();
    this.pendingBrokenAirdrops.clear();
    this.localThrowNonce = 0;
    this.dedupPickups.clear();
    this.dedupCrateBreaks.clear();
    this.dedupBalloonPops.clear();
    this.dedupTurretDeployUntil = 0;
    this.dedupLocalPickupUntil = 0;
  }

  /** Returns true (and consumes) if the local client already played 0 ms FX/audio for this pickup. */
  consumeDedupPickup(pickupId?: number): boolean {
    const now = performance.now();
    if (typeof pickupId === 'number' && pickupId > 0) {
      const exp = this.dedupPickups.get(pickupId);
      if (exp !== undefined) {
        this.dedupPickups.delete(pickupId);
        return now <= exp;
      }
    }
    if (now <= this.dedupLocalPickupUntil) {
      this.dedupLocalPickupUntil = 0;
      return true;
    }
    return false;
  }

  /** Returns true (and consumes) if the local client already played 0 ms break FX/audio for this crate/airdrop. */
  consumeDedupCrateBreak(crateId?: number): boolean {
    if (typeof crateId !== 'number' || crateId <= 0) return false;
    const exp = this.dedupCrateBreaks.get(crateId);
    if (exp === undefined) return false;
    this.dedupCrateBreaks.delete(crateId);
    return performance.now() <= exp;
  }

  /** Returns true (and consumes) if the local client already played 0 ms pop FX/audio for this airdrop balloon. */
  consumeDedupBalloonPop(airdropId?: number): boolean {
    if (typeof airdropId !== 'number' || airdropId <= 0) return false;
    const exp = this.dedupBalloonPops.get(airdropId);
    if (exp === undefined) return false;
    this.dedupBalloonPops.delete(airdropId);
    return performance.now() <= exp;
  }

  /** Returns true (and consumes) if the local client already played 0 ms Sentry Turret deploy FX/audio. */
  consumeDedupTurretDeploy(): boolean {
    if (performance.now() <= this.dedupTurretDeployUntil) {
      this.dedupTurretDeployUntil = 0;
      return true;
    }
    return false;
  }

  step(dt: number, commands: Map<number, PlayerCommand>): void {
    this.time += dt;
    this.tick++;
    this.match.update(this, dt);
    const live = this.match.phase === 'live';
    for (const p of this.players) {
      let cmd = commands.get(p.id) ?? emptyCommand();
      if (cmd.seq && cmd.seq > 0) {
        const prev = this.lastAckSeq.get(p.id) ?? 0;
        if (cmd.seq > prev) this.lastAckSeq.set(p.id, cmd.seq);
      }
      if (!p.isBot && cmd.seq && cmd.seq > 0) {
        // Prefer shooter's exact interpolated `viewTime` (accounts for snapshot transit + 85ms interp + input transit);
        // fall back cleanly to RTT + interp delay, strictly clamped to MAX_LAG_COMP_SEC (180 ms).
        let rewind = 0;
        if (typeof cmd.viewTime === 'number' && cmd.viewTime > 0 && cmd.viewTime <= this.time) {
          rewind = clamp(this.time - cmd.viewTime, 0, MAX_LAG_COMP_SEC);
        } else if (typeof cmd.rttMs === 'number') {
          const rttSec = clamp(cmd.rttMs, 0, 300) * 0.001;
          rewind = clamp(rttSec + REMOTE_INTERP_DELAY_SEC, 0, MAX_LAG_COMP_SEC);
        }
        this.playerRewindSec.set(p.id, rewind);
      } else {
        this.playerRewindSec.set(p.id, 0);
      }
      if (!live) {
        const c = emptyCommand();
        c.aimX = cmd.aimX;
        c.aimY = cmd.aimY;
        cmd = c;
      }
      p.update(cmd, dt, this.collisionMap, this.emit);
      if (!p.alive) continue;
      p.updateWeapons(dt, this.emit);
      if (live) {
        this.handleCombat(p, cmd);
        // Flamethrower burn DoT tick (11 dmg every 0.28s over 3.0s = ~118 total burn damage)
        if (p.burnT > 0 && p.alive) {
          p.burnT = Math.max(0, p.burnT - dt);
          p.burnTickT -= dt;
          if (p.burnTickT <= 0) {
            p.burnTickT = 0.28;
            if (p.spawnProtect <= 0) {
              this.damage(p, 11, p.burnAttackerId, 'flamer', false, 0, -0.5, p.x, p.y - 26, p.x, p.y - 18);
            }
          }
        }
      }
      if (this.map.isInLava(p.x, p.y)) {
        this.emit({ type: 'lava', id: p.id, x: p.x, y: Math.min(p.y, this.map.lava.y) });
        const credit = this.time - p.lastAttackerTime < 4 ? p.lastAttacker : -1;
        this.kill(p, credit, 'lava', false, 0, -1, 200);
      }
    }
    this.updateProjectiles(dt);
    this.updateWorldObjects(dt, live);
    if (live && this.mode === 'ctf') this.updateFlags(dt);
    this.recordHitboxSnapshot();
  }

  /** Records a zero-churn circular snapshot of player hitboxes for clamped host-side lag compensation. */
  private recordHitboxSnapshot(): void {
    let slot = this.hitboxHistory[this.hitboxHead];
    if (!slot) {
      slot = { time: this.time, count: 0, poses: [] };
      this.hitboxHistory[this.hitboxHead] = slot;
    }
    slot.time = this.time;
    slot.count = this.players.length;
    for (let i = 0; i < this.players.length; i++) {
      const p = this.players[i];
      let ps = slot.poses[i];
      if (!ps) {
        ps = {
          id: p.id,
          x: p.x,
          y: p.y,
          h: p.h,
          facing: p.facing,
          crouching: p.crouching,
          rolling: p.rolling,
          alive: p.alive,
        };
        slot.poses[i] = ps;
      } else {
        ps.id = p.id;
        ps.x = p.x;
        ps.y = p.y;
        ps.h = p.h;
        ps.facing = p.facing;
        ps.crouching = p.crouching;
        ps.rolling = p.rolling;
        ps.alive = p.alive;
      }
    }
    this.hitboxHead = (this.hitboxHead + 1) % MAX_HITBOX_HISTORY;
    if (this.hitboxCount < MAX_HITBOX_HISTORY) this.hitboxCount++;
  }

  /**
   * Temporarily rewinds OTHER alive players' hitboxes to `this.time - clamp(rewindSec, 0, 165ms)`
   * (interpolating between the two closest historical frames) while keeping map walls, crates,
   * and smoke clouds 100% static and authoritative, then restores live poses in `finally`.
   */
  private withRewoundHitboxes<T>(shooterId: number, rewindSec: number, fn: () => T): T {
    const clamped = clamp(rewindSec, 0, MAX_LAG_COMP_SEC);
    if (clamped <= 0.004 || this.hitboxCount < 2) return fn();

    const targetTime = this.time - clamped;
    const oldestIdx = (this.hitboxHead - this.hitboxCount + MAX_HITBOX_HISTORY) % MAX_HITBOX_HISTORY;
    const newestIdx = (this.hitboxHead - 1 + MAX_HITBOX_HISTORY) % MAX_HITBOX_HISTORY;

    let f0 = this.hitboxHistory[oldestIdx];
    let f1 = this.hitboxHistory[newestIdx];

    if (targetTime <= f0.time) {
      f1 = f0;
    } else if (targetTime >= f1.time) {
      return fn();
    } else {
      for (let i = 0; i < this.hitboxCount - 1; i++) {
        const idxA = (oldestIdx + i) % MAX_HITBOX_HISTORY;
        const idxB = (oldestIdx + i + 1) % MAX_HITBOX_HISTORY;
        const a = this.hitboxHistory[idxA];
        const b = this.hitboxHistory[idxB];
        if (a.time <= targetTime && targetTime <= b.time) {
          f0 = a;
          f1 = b;
          break;
        }
      }
    }

    const span = f1.time - f0.time;
    const alpha = span > 1e-5 ? clamp((targetTime - f0.time) / span, 0, 1) : 0;

    this.savedPoses.length = 0;
    try {
      for (const s of this.players) {
        if (s.id === shooterId || !s.alive || s.spawnProtect > 0) continue;
        let p0: HitboxPoseSnap | undefined;
        let p1: HitboxPoseSnap | undefined;
        for (let i = 0; i < f0.count; i++) {
          if (f0.poses[i].id === s.id) {
            p0 = f0.poses[i];
            break;
          }
        }
        for (let i = 0; i < f1.count; i++) {
          if (f1.poses[i].id === s.id) {
            p1 = f1.poses[i];
            break;
          }
        }
        if (!p0 || !p1 || !p0.alive || !p1.alive) continue;
        // Skip rewind across large respawn/teleport discontinuities
        if (Math.hypot(p1.x - p0.x, p1.y - p0.y) > 220) continue;

        this.savedPoses.push({
          p: s,
          x: s.x,
          y: s.y,
          h: s.h,
          facing: s.facing,
          crouching: s.crouching,
          rolling: s.rolling,
        });

        const pickLater = alpha >= 0.5;
        s.x = p0.x + (p1.x - p0.x) * alpha;
        s.y = p0.y + (p1.y - p0.y) * alpha;
        s.h = p0.h + (p1.h - p0.h) * alpha;
        s.facing = pickLater ? p1.facing : p0.facing;
        s.crouching = pickLater ? p1.crouching : p0.crouching;
        s.rolling = pickLater ? p1.rolling : p0.rolling;
      }
      return fn();
    } finally {
      for (let i = 0; i < this.savedPoses.length; i++) {
        const sv = this.savedPoses[i];
        sv.p.x = sv.x;
        sv.p.y = sv.y;
        sv.p.h = sv.h;
        sv.p.facing = sv.facing;
        sv.p.crouching = sv.crouching;
        sv.p.rolling = sv.rolling;
      }
      this.savedPoses.length = 0;
    }
  }

  /**
   * Non-host client-side prediction: immediately runs local movement, smooth
   * position reconciliation, weapon state timers, and cosmetic firing feedback
   * without applying any damage/kills client-side (host stays authoritative).
   */
  predictLocalClient(local: Stickman | undefined, rawCmd: PlayerCommand, dt: number): void {
    this.time += dt;
    if (this.match.phase === 'countdown') {
      this.match.countdown = Math.max(0, this.match.countdown - dt);
    } else if (this.match.phase === 'live') {
      this.match.timeLeft = Math.max(0, this.match.timeLeft - dt);
    }

    const live = this.match.phase === 'live';
    // Smoothly decay visual reconciliation offset without disturbing physics coordinates
    if (Math.abs(this.localVisualOffX) > 0.02 || Math.abs(this.localVisualOffY) > 0.02) {
      const decay = Math.exp(-dt * 15);
      this.localVisualOffX *= decay;
      this.localVisualOffY *= decay;
    } else {
      this.localVisualOffX = 0;
      this.localVisualOffY = 0;
    }

    if (local && local.alive) {
      let cmd = rawCmd;
      if (!live) {
        const c = emptyCommand();
        c.seq = rawCmd.seq;
        c.aimX = rawCmd.aimX;
        c.aimY = rawCmd.aimY;
        cmd = c;
      }

      local.update(cmd, dt, this.collisionMap, this.emit);
      local.updateWeapons(dt, this.emit);
      if (live) {
        this.predictLocalCombat(local, cmd);
        this.predictLocalPickups(local, cmd.seq ?? this.highestAckSeq);
      }

      if (rawCmd.seq && rawCmd.seq > 0) {
        if (this.inputHistory.length >= MAX_INPUT_HISTORY) this.inputHistory.shift();
        this.inputHistory.push({
          seq: rawCmd.seq,
          cmd: { ...cmd },
          dt,
          x: local.x,
          y: local.y,
        });
      }
    }

    // Decay crate/airdrop flashes & advance optimistic falling popped airdrops and predicted throwables smoothly
    for (const c of this.crates) if (c.flash > 0) c.flash = Math.max(0, c.flash - dt);
    for (const a of this.airdrops) {
      if (a.flash > 0) a.flash = Math.max(0, a.flash - dt);
      if (!a.grounded && !a.balloonAlive && this.pendingBalloonPops.has(a.id)) {
        a.vy = Math.min(a.vy + GRAVITY * 0.92 * dt, 860);
        const ny = a.y + a.vy * dt;
        const hitFloor = pointInSolid(this.activeSolids, a.x, ny, true);
        if (hitFloor && a.vy >= 0) {
          a.y = hitFloor.y;
          a.vy = 0;
          a.grounded = true;
        } else {
          a.y = ny;
        }
      }
    }
    if (this.pendingTurretPreview && this.time >= this.pendingTurretUntil) {
      this.pendingTurretPreview = null;
    }

    this.advanceCosmeticProjectiles(dt, local?.id ?? -1);
    this.advancePredictedThrowables(dt);
  }

  private markSlotGuard(seq: number): void {
    if (seq > this.pendingSlotSeq) this.pendingSlotSeq = seq;
    this.pendingSlotUntil = this.time + PENDING_ACTION_TTL_SEC;
  }

  private markInvGuard(seq: number): void {
    if (seq > this.pendingInvSeq) this.pendingInvSeq = seq;
    this.pendingInvUntil = this.time + PENDING_ACTION_TTL_SEC;
  }

  /** Optimistic 0 ms pickup feedback on non-host clients (deduplicated against host event, auto-reverted if rejected). */
  private predictLocalPickups(p: Stickman, seq: number): void {
    const nowWall = performance.now();
    for (let i = this.pickups.length - 1; i >= 0; i--) {
      const pk = this.pickups[i];
      if (pk.damaged || this.pendingPickups.has(pk.id)) continue;
      if (pk.pickupCd > 0 && pk.dropOwnerId === p.id) continue;
      if (Math.hypot(p.x - pk.x, p.y - 24 - (pk.y - 10)) >= 32) continue;

      let applied = false;
      let label = '';
      let color = '#f5b942';

      switch (pk.kind) {
        case 'jetpack':
          if (!p.hasJetpack) {
            p.hasJetpack = true;
            applied = true;
            label = 'JETPACK EQUIPPED!';
            color = '#22d3ee';
          }
          break;
        case 'medkit':
          if (p.hp < p.maxHp || p.burnT > 0) {
            p.hp = p.maxHp;
            p.burnT = 0;
            this.pendingHealUntil = this.time + PENDING_ACTION_TTL_SEC;
            applied = true;
            label = '+FULL HP';
            color = '#4ade80';
          }
          break;
        case 'shield':
          if (p.shield < p.maxShield) {
            p.shield = Math.min(p.maxShield, p.shield + 50);
            this.pendingShieldUntil = this.time + PENDING_ACTION_TTL_SEC;
            applied = true;
            label = '+50 SHIELD';
            color = '#38bdf8';
          }
          break;
        case 'turret':
          if (this.mode !== 'gungame' && this.mode !== 'mirror' && !p.hasTurret) {
            p.hasTurret = true;
            applied = true;
            label = 'SENTRY TURRET READY [E]';
            color = '#f59e0b';
          }
          break;
        case 'ammo':
          for (const w of p.weapons) {
            if (!w.isMelee && !w.def.powerWeapon) {
              w.ammo = w.def.mag;
              w.reserve = w.def.reserve;
            }
          }
          applied = true;
          label = '+AMMO FULL';
          color = '#f5b942';
          break;
        case 'grenade':
          if (p.grenades < 3 || p.smokeGrenades < 3) {
            p.grenades = Math.min(3, p.grenades + 1);
            p.smokeGrenades = Math.min(3, p.smokeGrenades + 1);
            applied = true;
            label = '+1 FRAG & SMOKE [4/5]';
            color = '#fb923c';
          }
          break;
        case 'rare_weapon': {
          const wid = pk.weaponId ?? 'sniper';
          const isPower = isPowerWeapon(wid);
          if (isPower && typeof pk.weaponAmmo === 'number' && pk.weaponAmmo <= 0) break;
          const curPrimary = p.weapons[0];
          if (
            p.hasPrimary &&
            curPrimary.def.id === wid &&
            (!isPower || curPrimary.ammo >= (pk.weaponAmmo ?? WEAPONS[wid].mag))
          ) {
            break;
          }
          const nextW = new WeaponState(wid);
          if (typeof pk.weaponAmmo === 'number') {
            nextW.ammo = clamp(Math.round(pk.weaponAmmo), 0, nextW.def.mag);
          }
          p.weapons[0] = nextW;
          p.hasPrimary = true;
          p.slot = 0;
          p.switchT = 0.2;
          this.markSlotGuard(seq);
          applied = true;
          label = `${WEAPONS[wid].name.toUpperCase()}!`;
          color = isPower ? '#fb923c' : '#ffd166';
          break;
        }
      }

      if (applied) {
        this.markInvGuard(seq);
        this.pendingPickups.set(pk.id, this.time + PENDING_ACTION_TTL_SEC);
        this.dedupPickups.set(pk.id, nowWall + 950);
        this.pickups.splice(i, 1);
        this.emit({ type: 'pickup', id: p.id, label, color, x: p.x, y: p.y - 56, pickupId: pk.id });
        break;
      }
    }

    // Optimistic thrown knife recovery when walking over a grounded/stuck knife
    if (!p.hasKnife) {
      for (let i = this.knives.length - 1; i >= 0; i--) {
        const k = this.knives[i];
        if (k.predicted || this.pendingKnifePickups.has(k.id)) continue;
        if (k.state !== 'stuck_world' && k.state !== 'dropped') continue;
        if (Math.hypot(p.x - k.x, p.y - 24 - k.y) < 32) {
          p.hasKnife = true;
          this.markInvGuard(seq);
          this.pendingKnifePickups.set(k.id, this.time + PENDING_ACTION_TTL_SEC);
          this.dedupLocalPickupUntil = nowWall + 950;
          this.knives.splice(i, 1);
          this.emit({ type: 'pickup', id: p.id, label: 'KNIFE RECOVERED', color: '#ffe082', x: p.x, y: p.y - 52 });
          break;
        }
      }
    }
  }

  /** Steps client-predicted grenades & thrown knives locally (visual only — detonation & damage stay host-authoritative). */
  private advancePredictedThrowables(dt: number): void {
    const solids = this.activeSolids;

    for (let i = this.grenades.length - 1; i >= 0; i--) {
      const g = this.grenades[i];
      if (!g.predicted) continue;
      g.age += dt;
      g.fuse -= dt;
      // Expire predicted visual grenade if host rejected or it outlived its confirmation/fuse window
      if (g.age > 2.4 || g.fuse < -0.55) {
        this.grenades.splice(i, 1);
        continue;
      }
      if (g.fuse <= 0) continue; // Hold quietly at impact point waiting for host detonation event
      g.vy = Math.min(g.vy + GRENADE_GRAVITY * dt, 1100);
      const x0 = g.x;
      const y0 = g.y;
      const x1 = x0 + g.vx * dt;
      const y1 = y0 + g.vy * dt;
      const wall = raycast(solids, x0, y0, x1, y1);
      if (wall) {
        const hx = x0 + (x1 - x0) * wall.t;
        const hy = y0 + (y1 - y0) * wall.t;
        if (g.kind === 'smoke') {
          const dot = g.vx * wall.nx + g.vy * wall.ny;
          g.vx = (g.vx - 2 * dot * wall.nx) * 0.42;
          g.vy = (g.vy - 2 * dot * wall.ny) * 0.32;
          g.x = hx + wall.nx * 3;
          g.y = hy + wall.ny * 3;
          g.fuse = Math.min(g.fuse, 0.25);
        } else if (g.bounces < GRENADE_MAX_BOUNCES) {
          g.bounces++;
          const dot = g.vx * wall.nx + g.vy * wall.ny;
          g.vx = (g.vx - 2 * dot * wall.nx) * GRENADE_BOUNCE_VX;
          g.vy = (g.vy - 2 * dot * wall.ny) * GRENADE_BOUNCE_VY;
          g.x = hx + wall.nx * 3;
          g.y = hy + wall.ny * 3;
          this.emit({ type: 'impact', x: hx, y: hy, nx: wall.nx, ny: wall.ny, fromX: hx, fromY: hy, weaponId: 'gl', shooterId: g.ownerId });
        } else {
          // Second contact: stop at detonation point and wait for authoritative host explosion (zero fake blasts)
          g.x = hx + wall.nx * 4;
          g.y = hy + wall.ny * 4;
          g.vx = 0;
          g.vy = 0;
          g.fuse = 0;
        }
      } else {
        g.x = x1;
        g.y = y1;
      }
      g.rot += g.vx * dt * 0.05;
    }

    for (let i = this.knives.length - 1; i >= 0; i--) {
      const k = this.knives[i];
      if (!k.predicted) continue;
      k.life -= dt;
      if (k.life <= 0) {
        this.knives.splice(i, 1);
        continue;
      }
      if (k.state === 'flying') {
        const x0 = k.x;
        const y0 = k.y;
        k.vy += 460 * dt;
        const x1 = x0 + k.vx * dt;
        const y1 = y0 + k.vy * dt;
        k.rot += (k.vx >= 0 ? 1 : -1) * 26 * dt;
        const wall = raycast(solids, x0, y0, x1, y1);
        if (wall) {
          const sp = Math.hypot(k.vx, k.vy) || 1;
          k.x = x0 + (x1 - x0) * wall.t;
          k.y = y0 + (y1 - y0) * wall.t;
          k.rot = Math.atan2(k.vy / sp, k.vx / sp);
          k.state = 'stuck_world';
          k.vx = 0;
          k.vy = 0;
        } else {
          k.x = x1;
          k.y = y1;
        }
      }
    }
  }

  private predictLocalCombat(p: Stickman, cmd: PlayerCommand): void {
    const isGunGame = this.mode === 'gungame';
    const isMirror = this.mode === 'mirror';
    const noUtility = isGunGame || isMirror;
    const seq = cmd.seq ?? this.highestAckSeq;

    if (!noUtility && cmd.callNuke && p.hasNuke) {
      p.hasNuke = false;
      p.killStreak = 0;
      this.markInvGuard(seq);
    }

    // Optimistic Sentry Turret deployment: immediate sound + translucent "DEPLOYING..." preview until host confirms
    if (!noUtility && cmd.deployTurret && p.hasTurret && !p.rolling && !p.onLadder && p.onWall === 0) {
      const frontX = clamp(p.x + p.facing * 36, 48, this.map.width - 48);
      let placeX = frontX;
      let floorY = this.findFloorYBelow(frontX, p.y - 24);
      if (floorY === null || this.map.isInLava(placeX, floorY)) {
        placeX = clamp(p.x, 48, this.map.width - 48);
        floorY = this.findFloorYBelow(placeX, p.y - 24);
      }
      if (floorY !== null && !this.map.isInLava(placeX, floorY)) {
        p.hasTurret = false;
        this.markInvGuard(seq);
        this.pendingTurretBaselineIds.clear();
        for (const tr of this.turrets) {
          if (tr.ownerId === p.id) this.pendingTurretBaselineIds.add(tr.id);
        }
        this.pendingTurretPreview = {
          id: -(++this.localThrowNonce),
          ownerId: p.id,
          team: p.team,
          x: placeX,
          y: floorY,
          aim: p.facing >= 0 ? 0 : Math.PI,
          hp: TURRET_MAX_HP,
          maxHp: TURRET_MAX_HP,
          life: TURRET_LIFETIME,
          maxLife: TURRET_LIFETIME,
          targetId: -1,
          lockT: 0,
          burstLeft: TURRET_BURST_COUNT,
          fireCd: 0.2,
          muzzleT: 0,
          flash: 0,
          smokeT: 0,
          laserEndX: 0,
          laserEndY: 0,
          locked: false,
        };
        this.pendingTurretUntil = this.time + 0.52;
        this.dedupTurretDeployUntil = performance.now() + 950;
        this.dedupLocalPickupUntil = performance.now() + 950;
        this.emit({ type: 'turretdeploy', ownerId: p.id, x: placeX, y: floorY });
      }
    }

    if (cmd.switchSlot >= 0) {
      if (isMirror) {
        const lockedSlot = p.mirrorWeapon === 'knife' ? 2 : 0;
        if (p.slot !== lockedSlot) {
          p.switchTo(lockedSlot, this.emit);
          this.markSlotGuard(seq);
        }
      } else if (isGunGame) {
        if (cmd.switchSlot === 0 && p.hasPrimary) {
          p.switchTo(0, this.emit);
          this.markSlotGuard(seq);
        } else if (cmd.switchSlot === 2 && p.hasKnife) {
          p.switchTo(2, this.emit);
          this.markSlotGuard(seq);
        }
      } else if (cmd.switchSlot === 0 && !p.hasPrimary) {
        // Primary dropped
      } else if (cmd.switchSlot === 2 && !p.hasKnife) {
        // Knife thrown
      } else if (cmd.switchSlot === 3 && p.grenades <= 0) {
        // Out of frag grenades
      } else if (cmd.switchSlot === 4 && p.smokeGrenades <= 0) {
        // Out of smoke grenades
      } else {
        p.switchTo(cmd.switchSlot, this.emit);
        this.markSlotGuard(seq);
      }
    }

    if (p.isHoldingGrenade) {
      if (noUtility || (p.slot === 3 && p.grenades <= 0) || (p.slot === 4 && p.smokeGrenades <= 0) || cmd.cancelGadget) {
        p.switchTo(p.hasPrimary ? 0 : noUtility ? 2 : 1, this.emit);
        this.markSlotGuard(seq);
        return;
      }
      if (cmd.firePressed && !p.rolling && !p.holstered && p.switchT <= 0) {
        const kind: GrenadeKind = p.slot === 3 ? 'frag' : 'smoke';
        this.spawnPredictedGrenade(p, kind, cmd.clientNonce || ++this.localThrowNonce);
        if (kind === 'frag') p.grenades = Math.max(0, p.grenades - 1);
        else p.smokeGrenades = Math.max(0, p.smokeGrenades - 1);
        p.switchTo(p.hasPrimary ? 0 : 1, this.emit);
        this.markInvGuard(seq);
        this.markSlotGuard(seq);
        this.emit({ type: 'knifethrow', id: p.id });
      }
      return;
    }

    if (!noUtility && cmd.dropWeapon && p.slot === 0 && p.hasPrimary && !p.rolling && !p.holstered) {
      const oldWid = p.weapons[0].def.id;
      p.hasPrimary = false;
      p.switchTo(1, this.emit);
      this.markInvGuard(seq);
      this.markSlotGuard(seq);
      this.dedupLocalPickupUntil = performance.now() + 950;
      this.emit({ type: 'pickup', id: p.id, label: `DROPPED ${WEAPONS[oldWid].name.toUpperCase()}`, color: '#cbd5e1', x: p.x, y: p.y - 52 });
      return;
    }

    if (noUtility && !p.weapon.isMelee && p.weapon.reserve < p.weapon.def.reserve) {
      p.weapon.reserve = p.weapon.def.reserve;
    }
    if (cmd.reload && p.weapon.startReload()) {
      if (seq > this.pendingReloadSeq) this.pendingReloadSeq = seq;
      this.pendingReloadUntil = this.time + PENDING_ACTION_TTL_SEC;
      this.emit({ type: 'reload', id: p.id });
    }
    if (cmd.firePressed) p.triggerBuf = 0.15;

    if (!noUtility && cmd.throwKnife && p.slot === 2 && p.hasKnife && !p.rolling && !p.holstered) {
      this.spawnPredictedKnife(p, cmd.clientNonce || ++this.localThrowNonce);
      p.hasKnife = false;
      p.switchTo(p.hasPrimary ? 0 : 1, this.emit);
      this.markInvGuard(seq);
      this.markSlotGuard(seq);
      this.emit({ type: 'knifethrow', id: p.id });
      return;
    }

    if (!noUtility && cmd.throwGrenade && p.grenades > 0 && !p.rolling && !p.holstered) {
      this.spawnPredictedGrenade(p, 'frag', cmd.clientNonce || ++this.localThrowNonce);
      p.grenades = Math.max(0, p.grenades - 1);
      this.markInvGuard(seq);
      this.emit({ type: 'knifethrow', id: p.id });
      return;
    }

    if (!p.canFire()) return;

    const w = p.weapon;
    if (w.isMelee) {
      if (!p.hasKnife) {
        p.switchTo(p.hasPrimary ? 0 : 1, this.emit);
        this.markSlotGuard(seq);
        return;
      }
      if ((cmd.firePressed || cmd.fire) && w.cooldown <= 0) {
        w.cooldown = w.def.interval;
        p.slashT = 0;
        this.emit({ type: 'slash', id: p.id });
        // Optimistic melee crate & blue airdrop hit feedback at 0 ms
        const sh = p.shoulder();
        for (const c of this.crates) {
          if (!c.alive) continue;
          const cx = Math.max(c.x, Math.min(sh.x, c.x + c.w));
          const cy = Math.max(c.y, Math.min(sh.y, c.y + c.h));
          if (Math.hypot(cx - sh.x, cy - sh.y) <= w.def.range + 8) {
            this.predictDamageCrate(c, 35, p.id);
          }
        }
        for (let i = this.airdrops.length - 1; i >= 0; i--) {
          const a = this.airdrops[i];
          const left = a.x - a.w / 2;
          const top = a.y - a.h;
          const cx = Math.max(left, Math.min(sh.x, left + a.w));
          const cy = Math.max(top, Math.min(sh.y, top + a.h));
          if (Math.hypot(cx - sh.x, cy - sh.y) <= w.def.range + 8) {
            this.predictDamageAirdrop(a, 40);
          }
        }
      }
      return;
    }
    if (w.reloading) return;
    if (w.ammo <= 0) {
      if (cmd.firePressed) this.emit({ type: 'dryfire', id: p.id });
      if (w.startReload()) {
        if (seq > this.pendingReloadSeq) this.pendingReloadSeq = seq;
        this.pendingReloadUntil = this.time + PENDING_ACTION_TTL_SEC;
        this.emit({ type: 'reload', id: p.id });
      }
      return;
    }
    const trigger = w.def.auto ? cmd.fire : p.triggerBuf > 0;
    if (trigger && w.cooldown <= 0) {
      p.triggerBuf = 0;
      const d = w.def;
      w.ammo--;
      w.cooldown = d.interval;
      p.spawnProtect = 0;
      if (seq > this.pendingFireSeq) this.pendingFireSeq = seq;
      this.pendingFireUntil = this.time + PENDING_ACTION_TTL_SEC;
      const sh = p.shoulder();
      const spread = computeWeaponSpread(p);
      for (let i = 0; i < d.pellets; i++) {
        const a = d.pellets > 1 ? p.aim + (Math.random() * 2 - 1) * spread : p.aim + (Math.random() + Math.random() - 1) * spread;
        this.projectiles.push(Projectile.acquire(p.id, p.team, sh.x, sh.y, a, d));
      }
      p.bloom = Math.min(d.maxBloom, p.bloom + computeShotBloomStep(p));
      p.recoil = computeShotRecoil(p);
      if (d.id === 'rpg') {
        p.vx -= Math.cos(p.aim) * 145;
        p.vy -= Math.sin(p.aim) * 85;
      }
      const m = p.muzzle();
      this.emit({ type: 'shot', shooterId: p.id, weaponId: d.id, x: m.x, y: m.y, angle: p.aim });
      if (w.ammo === 0 && !d.powerWeapon && w.startReload()) {
        if (seq > this.pendingReloadSeq) this.pendingReloadSeq = seq;
        this.pendingReloadUntil = this.time + PENDING_ACTION_TTL_SEC;
        this.emit({ type: 'reload', id: p.id });
      }
    }
  }

  private spawnPredictedGrenade(p: Stickman, kind: GrenadeKind, nonce: number): void {
    const sh = p.shoulder();
    this.grenades.push({
      id: -nonce,
      kind,
      x: sh.x + Math.cos(p.aim) * 12,
      y: sh.y + Math.sin(p.aim) * 12,
      vx: Math.cos(p.aim) * GRENADE_THROW_SPEED + p.vx * 0.25,
      vy: Math.sin(p.aim) * GRENADE_THROW_SPEED - 110,
      rot: 0,
      ownerId: p.id,
      team: p.team,
      fuse: kind === 'smoke' ? 1.15 : GRENADE_FUSE_SEC,
      age: 0,
      bounces: 0,
      clientNonce: nonce,
      predicted: true,
    });
  }

  private spawnPredictedKnife(p: Stickman, nonce: number): void {
    const sh = p.shoulder();
    const speed = 1180;
    this.knives.push({
      id: -nonce,
      x: sh.x + Math.cos(p.aim) * 14,
      y: sh.y + Math.sin(p.aim) * 14,
      vx: Math.cos(p.aim) * speed + p.vx * 0.25,
      vy: Math.sin(p.aim) * speed - 50,
      rot: p.aim,
      ownerId: p.id,
      team: p.team,
      state: 'flying',
      stuckPlayerId: -1,
      stuckCrateId: -1,
      offsetX: 0,
      offsetY: 0,
      life: 1.2,
      clientNonce: nonce,
      predicted: true,
    });
  }

  /** Optimistic 0 ms wooden crate crack/break preview on non-host clients (auto-reconciled with host). */
  private predictDamageCrate(c: BreakableCrate, amount: number, byPlayerId: number): void {
    if (!c.alive) return;
    c.hp = Math.max(0, c.hp - amount);
    c.flash = 0.08;
    if (c.hp <= 0) {
      c.alive = false;
      this.pendingCrateDmg.delete(c.id);
      this.pendingBrokenCrates.set(c.id, this.time + PENDING_ACTION_TTL_SEC);
      this.dedupCrateBreaks.set(c.id, performance.now() + 950);
      this.rebuildSolids();
      this.emit({ type: 'cratebreak', x: c.x + c.w / 2, y: c.y + c.h / 2, byPlayerId, crateId: c.id });
    } else {
      this.pendingCrateDmg.set(c.id, { hp: c.hp, until: this.time + PENDING_ACTION_TTL_SEC });
    }
  }

  /** Optimistic 0 ms balloon pop preview on non-host clients (deduplicated against host `balloonpop`). */
  private predictPopAirdropBalloon(a: AirdropCrate, byPlayerId: number): void {
    if (!a.balloonAlive) return;
    const bp = getAirdropBalloonPos(a, this.time);
    a.balloonAlive = false;
    a.vy = Math.max(a.vy, 130);
    this.pendingBalloonPops.set(a.id, this.time + PENDING_ACTION_TTL_SEC + 0.08);
    this.dedupBalloonPops.set(a.id, performance.now() + 950);
    this.emit({ type: 'balloonpop', x: bp.x, y: bp.y, byPlayerId, airdropId: a.id });
  }

  /** Optimistic 0 ms blue airdrop crate crack/break preview on non-host clients. */
  private predictDamageAirdrop(a: AirdropCrate, amount: number): void {
    if (a.hp <= 0) return;
    a.hp = Math.max(0, a.hp - amount);
    a.flash = 0.09;
    if (a.hp <= 0) {
      const idx = this.airdrops.indexOf(a);
      if (idx >= 0) this.airdrops.splice(idx, 1);
      this.pendingAirdropDmg.delete(a.id);
      this.pendingBrokenAirdrops.set(a.id, this.time + PENDING_ACTION_TTL_SEC);
      this.dedupCrateBreaks.set(a.id, performance.now() + 950);
      if (a.balloonAlive) {
        const bp = getAirdropBalloonPos(a, this.time);
        this.dedupBalloonPops.set(a.id, performance.now() + 950);
        this.emit({ type: 'balloonpop', x: bp.x, y: bp.y, airdropId: a.id });
      }
      this.emit({ type: 'cratebreak', x: a.x, y: a.y - a.h / 2, blue: true, crateId: a.id });
    } else {
      this.pendingAirdropDmg.set(a.id, { hp: a.hp, until: this.time + PENDING_ACTION_TTL_SEC });
    }
  }

  private advanceCosmeticProjectiles(dt: number, localId: number): void {
    const solids = this.activeSolids;
    for (const pr of this.projectiles) {
      if (!pr.alive) continue;
      const isLocalShot = pr.ownerId === localId;
      if (pr.weaponId === 'gl') pr.vy += GRENADE_GRAVITY * dt;
      else if (pr.weaponId === 'flamer') pr.vy -= 140 * dt;
      const rem = pr.def.range - pr.traveled;
      if (rem <= 0) {
        pr.alive = false;
        continue;
      }
      const x0 = pr.x;
      const y0 = pr.y;
      const dx = pr.vx * dt;
      const dy = pr.vy * dt;
      const rawLen = Math.hypot(dx, dy);
      const cap = rawLen > rem && rawLen > 0 ? rem / rawLen : 1;
      const x1 = x0 + dx * cap;
      const y1 = y0 + dy * cap;
      const wall = raycast(solids, x0, y0, x1, y1);
      let bestT = wall ? wall.t : 1;
      let hitBody = false;
      let hitBalloon: AirdropCrate | null = null;
      let hitAirdrop: AirdropCrate | null = null;

      // Test shootable airdrop balloons & blue supply crates so local shots give 0 ms feedback
      for (const a of this.airdrops) {
        if (a.balloonAlive) {
          const bp = getAirdropBalloonPos(a, this.time);
          const bt = segCircle(x0, y0, x1, y1, bp.x, bp.y, bp.r);
          if (bt >= 0 && bt < bestT) {
            bestT = bt;
            hitBalloon = a;
            hitAirdrop = null;
          }
        }
        const at = segRect(x0, y0, x1, y1, { x: a.x - a.w / 2, y: a.y - a.h, w: a.w, h: a.h });
        if (at && at.t < bestT) {
          bestT = at.t;
          hitAirdrop = a;
          hitBalloon = null;
        }
      }

      const isSniperCos = pr.weaponId === 'sniper';
      for (const s of this.players) {
        if (!s.alive || s.id === pr.ownerId) continue;
        if ((this.mode === 'tdm' || this.mode === 'ctf') && s.team === pr.team) continue;
        const hd = s.head();
        if (hd) {
          const t = segCircle(x0, y0, x1, y1, hd.x, hd.y, hd.r + (isSniperCos ? SNIPER_HEAD_FORGIVENESS : 0));
          if (t >= 0 && t < bestT) {
            bestT = t;
            hitBody = true;
            hitBalloon = null;
            hitAirdrop = null;
          }
        }
        const rawBody = s.bodyHit();
        const bodyRect = isSniperCos
          ? {
              x: rawBody.x - SNIPER_BODY_RADIUS,
              y: rawBody.y - SNIPER_BODY_RADIUS,
              w: rawBody.w + SNIPER_BODY_RADIUS * 2,
              h: rawBody.h + SNIPER_BODY_RADIUS * 2,
            }
          : rawBody;
        const hit = segRect(x0, y0, x1, y1, bodyRect);
        if (hit && hit.t < bestT - 1e-4) {
          bestT = hit.t;
          hitBody = true;
          hitBalloon = null;
          hitAirdrop = null;
        }
      }

      const segLen = rawLen * cap;
      if (hitBody && pr.weaponId !== 'flamer') {
        pr.x = x0 + (x1 - x0) * bestT;
        pr.y = y0 + (y1 - y0) * bestT;
        pr.alive = false;
        continue;
      }

      if (hitBalloon) {
        if (isLocalShot) this.predictPopAirdropBalloon(hitBalloon, pr.ownerId);
        pr.alive = false;
        continue;
      }

      if (hitAirdrop) {
        const hx = x0 + (x1 - x0) * bestT;
        const hy = y0 + (y1 - y0) * bestT;
        pr.traveled += segLen * bestT;
        if (isLocalShot) {
          this.predictDamageAirdrop(hitAirdrop, pr.damage());
          if (!isPowerWeapon(pr.weaponId)) {
            const sp = pr.speed || 1;
            const dirX = pr.vx / sp;
            const dirY = pr.vy / sp;
            const startOff = pr.def.grip + pr.def.muzzle;
            const tail = Math.max(0, Math.min(110, pr.traveled - startOff));
            this.emit({
              type: 'impact',
              x: hx,
              y: hy,
              nx: -dirX,
              ny: -dirY,
              fromX: hx - dirX * tail,
              fromY: hy - dirY * tail,
              weaponId: pr.weaponId,
              shooterId: pr.ownerId,
            });
          }
        }
        pr.alive = false;
        continue;
      }

      if (wall) {
        const hx = x0 + (x1 - x0) * wall.t;
        const hy = y0 + (y1 - y0) * wall.t;
        if (pr.weaponId === 'gl' && pr.bounces < GRENADE_MAX_BOUNCES) {
          pr.bounces++;
          const dot = pr.vx * wall.nx + pr.vy * wall.ny;
          pr.vx = (pr.vx - 2 * dot * wall.nx) * GRENADE_BOUNCE_VX;
          pr.vy = (pr.vy - 2 * dot * wall.ny) * GRENADE_BOUNCE_VY;
          pr.x = hx + wall.nx * 3;
          pr.y = hy + wall.ny * 3;
          pr.px = pr.x;
          pr.py = pr.y;
          continue;
        }
        if (pr.weaponId === 'flamer') {
          if (isLocalShot) {
            for (const c of this.crates) {
              if (c.alive && hx >= c.x - 1 && hx <= c.x + c.w + 1 && hy >= c.y - 1 && hy <= c.y + c.h + 1) {
                this.predictDamageCrate(c, pr.damage(), pr.ownerId);
                break;
              }
            }
          }
          if (pr.bounces < 1) {
            // Mild tangential flame wrap along crate/platform/wall edges (purely cosmetic on client)
            pr.bounces++;
            const tx = -wall.ny;
            const ty = wall.nx;
            const align = pr.vx * tx + pr.vy * ty;
            const sign = align >= 0 ? 1 : -1;
            const sp = Math.hypot(pr.vx, pr.vy) * 0.62;
            pr.vx = tx * sign * sp + wall.nx * 45;
            pr.vy = ty * sign * sp + wall.ny * 45 - 65;
            pr.x = hx + wall.nx * 4;
            pr.y = hy + wall.ny * 4;
            pr.px = pr.x;
            pr.py = pr.y;
            continue;
          }
          pr.alive = false;
          continue;
        }
        pr.traveled += segLen * wall.t;
        if (isLocalShot && !isPowerWeapon(pr.weaponId)) {
          for (const c of this.crates) {
            if (c.alive && hx >= c.x - 1 && hx <= c.x + c.w + 1 && hy >= c.y - 1 && hy <= c.y + c.h + 1) {
              this.predictDamageCrate(c, pr.damage(), pr.ownerId);
              break;
            }
          }
          const sp = pr.speed || 1;
          const dirX = pr.vx / sp;
          const dirY = pr.vy / sp;
          const startOff = pr.def.grip + pr.def.muzzle;
          const tail = Math.max(0, Math.min(110, pr.traveled - startOff));
          const fromX = hx - dirX * tail;
          const fromY = hy - dirY * tail;
          this.emit({
            type: 'impact',
            x: hx,
            y: hy,
            nx: wall.nx,
            ny: wall.ny,
            fromX,
            fromY,
            weaponId: pr.weaponId,
            shooterId: pr.ownerId,
          });
        }
        pr.alive = false;
        continue;
      }
      pr.px = x0;
      pr.py = y0;
      pr.x = x1;
      pr.y = y1;
      pr.traveled += segLen;
      if (cap < 1 || pr.traveled >= pr.def.range) pr.alive = false;
    }
    let writeIdx = 0;
    for (let i = 0; i < this.projectiles.length; i++) {
      const pr = this.projectiles[i];
      if (pr.alive) this.projectiles[writeIdx++] = pr;
      else Projectile.release(pr);
    }
    this.projectiles.length = writeIdx;
  }

  // ------------------------------------------------------------ combat
  private handleCombat(p: Stickman, cmd: PlayerCommand): void {
    const isGunGame = this.mode === 'gungame';
    const isMirror = this.mode === 'mirror';
    const noUtility = isGunGame || isMirror;

    // 5-kill streak Tactical Nuke activation (disabled in Gun Game & FFA Mirror)
    if (!noUtility && cmd.callNuke && p.hasNuke) {
      this.triggerNuke(p);
    }

    // Deployable Automatic Sentry Turret (E / Gamepad D-Pad Down) — disabled in Gun Game & FFA Mirror
    if (!noUtility && cmd.deployTurret && p.hasTurret && !p.rolling && !p.onLadder && p.onWall === 0) {
      this.deploySentryTurret(p);
    }

    if (cmd.switchSlot >= 0) {
      if (isMirror) {
        const lockedSlot = p.mirrorWeapon === 'knife' ? 2 : 0;
        if (p.slot !== lockedSlot) p.switchTo(lockedSlot, this.emit);
      } else if (isGunGame) {
        if (cmd.switchSlot === 0 && p.hasPrimary) p.switchTo(0, this.emit);
        else if (cmd.switchSlot === 2 && p.hasKnife) p.switchTo(2, this.emit);
      } else if (cmd.switchSlot === 0 && !p.hasPrimary) {
        // Primary dropped; stay on Secondary/Knife
      } else if (cmd.switchSlot === 2 && !p.hasKnife) {
        // Can't equip knife while thrown
      } else if (cmd.switchSlot === 3 && p.grenades <= 0) {
        // No frag grenades left
      } else if (cmd.switchSlot === 4 && p.smokeGrenades <= 0) {
        // No smoke grenades left
      } else {
        p.switchTo(cmd.switchSlot, this.emit);
      }
    }

    // Hand-held Frag [4] or Smoke [5] Grenade mode: disabled in Gun Game & FFA Mirror
    if (p.isHoldingGrenade) {
      if (noUtility || (p.slot === 3 && p.grenades <= 0) || (p.slot === 4 && p.smokeGrenades <= 0) || cmd.cancelGadget) {
        p.switchTo(p.hasPrimary ? 0 : noUtility ? 2 : 1, this.emit);
        return;
      }
      if (cmd.firePressed && !p.rolling && !p.holstered && p.switchT <= 0) {
        this.launchGrenade(p, p.slot === 3 ? 'frag' : 'smoke', cmd.clientNonce);
        p.switchTo(p.hasPrimary ? 0 : 1, this.emit);
      }
      return;
    }

    // Manual weapon drop (X): disabled in Gun Game & FFA Mirror
    if (!noUtility && cmd.dropWeapon && p.slot === 0 && p.hasPrimary && !p.rolling && !p.holstered) {
      const oldWid = p.weapons[0].def.id;
      const oldAmmo = p.weapons[0].ammo;
      if (!isPowerWeapon(oldWid) || oldAmmo > 0) {
        this.spawnPickup(p.x + p.facing * 14, p.y - 26, 'rare_weapon', false, false, oldWid, p.id, p.facing * 165, oldAmmo);
      }
      p.hasPrimary = false;
      p.switchTo(1, this.emit);
      this.emit({ type: 'pickup', id: p.id, label: `DROPPED ${WEAPONS[oldWid].name.toUpperCase()}`, color: '#cbd5e1', x: p.x, y: p.y - 52 });
      return;
    }

    // Infinite reserve ammo in Gun Game & FFA Mirror (normal mag size & reload timing intact)
    if (noUtility && !p.weapon.isMelee && p.weapon.reserve < p.weapon.def.reserve) {
      p.weapon.reserve = p.weapon.def.reserve;
    }
    if (cmd.reload && p.weapon.startReload()) this.emit({ type: 'reload', id: p.id });
    if (cmd.firePressed) p.triggerBuf = 0.15;

    // Dedicated throwable knife (Right-Click or G) — disabled in Gun Game & FFA Mirror
    if (!noUtility && cmd.throwKnife && p.slot === 2 && p.hasKnife && !p.rolling && !p.holstered) {
      this.throwKnife(p, cmd.clientNonce);
      return;
    }

    // Quick Frag throw (C) — disabled in Gun Game & FFA Mirror
    if (!noUtility && cmd.throwGrenade && p.grenades > 0 && !p.rolling && !p.holstered) {
      this.launchGrenade(p, 'frag', cmd.clientNonce);
      return;
    }

    if (!p.canFire()) return;
    const w = p.weapon;
    if (w.isMelee) {
      if (!p.hasKnife) {
        p.switchTo(p.hasPrimary ? 0 : 1, this.emit);
        return;
      }
      if ((cmd.firePressed || cmd.fire) && w.cooldown <= 0) this.slash(p);
      return;
    }
    if (w.reloading) return;
    if (w.ammo <= 0) {
      if (cmd.firePressed) this.emit({ type: 'dryfire', id: p.id });
      if (w.startReload()) this.emit({ type: 'reload', id: p.id });
      return;
    }
    const trigger = w.def.auto ? cmd.fire : p.triggerBuf > 0;
    if (trigger && w.cooldown <= 0) {
      this.fire(p);
      p.triggerBuf = 0;
    }
  }

  private fire(p: Stickman): void {
    const w = p.weapon;
    const d = w.def;
    w.ammo--;
    w.cooldown = d.interval;
    p.spawnProtect = 0;
    const sh = p.shoulder();
    const spread = computeWeaponSpread(p);
    const rewindSec = this.playerRewindSec.get(p.id) ?? 0;
    for (let i = 0; i < d.pellets; i++) {
      const a = d.pellets > 1 ? p.aim + (Math.random() * 2 - 1) * spread : p.aim + (Math.random() + Math.random() - 1) * spread;
      this.projectiles.push(Projectile.acquire(p.id, p.team, sh.x, sh.y, a, d, rewindSec));
    }
    p.bloom = Math.min(d.maxBloom, p.bloom + computeShotBloomStep(p));
    p.recoil = computeShotRecoil(p);
    const m = p.muzzle();
    if (d.id === 'rpg') {
      // Heavy rocket launch shoulder recoil kickback
      p.vx -= Math.cos(p.aim) * 145;
      p.vy -= Math.sin(p.aim) * 85;
    }
    this.emit({ type: 'shot', shooterId: p.id, weaponId: d.id, x: m.x, y: m.y, angle: p.aim });
    // Power Weapons stay empty in hand when depleted (no auto-reload or auto-swap)
    if (w.ammo === 0 && !d.powerWeapon && w.startReload()) this.emit({ type: 'reload', id: p.id });
  }

  private slash(p: Stickman): void {
    const w = p.weapon;
    const d = w.def;
    w.cooldown = d.interval;
    p.slashT = 0;
    p.spawnProtect = 0;
    this.emit({ type: 'slash', id: p.id });
    const sh = p.shoulder();
    const rewindSec = this.playerRewindSec.get(p.id) ?? 0;
    const meleeHits: { victim: Stickman; dmg: number; dirX: number; cx: number; cy: number }[] = [];
    this.withRewoundHitboxes(p.id, rewindSec, () => {
      for (const s of this.players) {
        if (!s.alive || !this.hostile(p, s)) continue;
        const r = s.bodyHit();
        const cx = Math.max(r.x, Math.min(sh.x, r.x + r.w));
        const cy = Math.max(r.y, Math.min(sh.y, r.y + r.h));
        const dx = cx - sh.x;
        const dy = cy - sh.y;
        const dist = Math.hypot(dx, dy);
        if (dist > d.range) continue;
        let diff = Math.abs(Math.atan2(dy, dx) - p.aim);
        if (diff > Math.PI) diff = Math.PI * 2 - diff;
        if (dist > 18 && diff > 1.15) continue;
        if (!this.lineOfSight(sh.x, sh.y, cx, cy)) continue;
        const backstab = s.facing === p.facing && Math.sign(s.x - p.x) === p.facing;
        const dirX = Math.sign(s.x - p.x) || p.facing;
        meleeHits.push({ victim: s, dmg: backstab ? 100 : d.damage, dirX, cx, cy });
      }
    });
    for (const h of meleeHits) {
      this.damage(h.victim, h.dmg, p.id, 'knife', false, h.dirX, -0.3, h.cx, h.cy, sh.x, sh.y);
    }
    for (const c of this.crates) {
      if (!c.alive) continue;
      const cx = Math.max(c.x, Math.min(sh.x, c.x + c.w));
      const cy = Math.max(c.y, Math.min(sh.y, c.y + c.h));
      if (Math.hypot(cx - sh.x, cy - sh.y) <= d.range + 8) {
        this.damageCrate(c, 35, p.id);
      }
    }
    for (let i = this.airdrops.length - 1; i >= 0; i--) {
      const a = this.airdrops[i];
      const left = a.x - a.w / 2;
      const top = a.y - a.h;
      const cx = Math.max(left, Math.min(sh.x, left + a.w));
      const cy = Math.max(top, Math.min(sh.y, top + a.h));
      if (Math.hypot(cx - sh.x, cy - sh.y) <= d.range + 8) {
        this.damageAirdropCrate(a, 40);
      }
    }
    for (let i = this.turrets.length - 1; i >= 0; i--) {
      const tr = this.turrets[i];
      const left = tr.x - TURRET_HITBOX_W / 2;
      const top = tr.y - TURRET_HITBOX_H;
      const cx = Math.max(left, Math.min(sh.x, left + TURRET_HITBOX_W));
      const cy = Math.max(top, Math.min(sh.y, top + TURRET_HITBOX_H));
      if (Math.hypot(cx - sh.x, cy - sh.y) <= d.range + 10) {
        this.damageTurret(tr, 45, p.id, p.team);
      }
    }
  }

  private throwKnife(p: Stickman, clientNonce?: number): void {
    p.hasKnife = false;
    p.spawnProtect = 0;
    // Automatically switch back to Primary if held, otherwise Secondary
    if (p.slot === 2) p.switchTo(p.hasPrimary ? 0 : 1, this.emit);
    const sh = p.shoulder();
    const speed = 1180;
    this.knives.push({
      id: this.nextObjId++,
      x: sh.x + Math.cos(p.aim) * 14,
      y: sh.y + Math.sin(p.aim) * 14,
      vx: Math.cos(p.aim) * speed + p.vx * 0.25,
      vy: Math.sin(p.aim) * speed - 50,
      rot: p.aim,
      ownerId: p.id,
      team: p.team,
      state: 'flying',
      stuckPlayerId: -1,
      stuckCrateId: -1,
      offsetX: 0,
      offsetY: 0,
      life: 28,
      clientNonce,
    });
    this.emit({ type: 'knifethrow', id: p.id });
  }

  private launchGrenade(p: Stickman, kind: GrenadeKind, clientNonce?: number): void {
    if (kind === 'frag') p.grenades = Math.max(0, p.grenades - 1);
    else p.smokeGrenades = Math.max(0, p.smokeGrenades - 1);
    p.spawnProtect = 0;
    const sh = p.shoulder();
    this.grenades.push({
      id: this.nextObjId++,
      kind,
      x: sh.x + Math.cos(p.aim) * 12,
      y: sh.y + Math.sin(p.aim) * 12,
      vx: Math.cos(p.aim) * GRENADE_THROW_SPEED + p.vx * 0.25,
      vy: Math.sin(p.aim) * GRENADE_THROW_SPEED - 110,
      rot: 0,
      ownerId: p.id,
      team: p.team,
      fuse: kind === 'smoke' ? 1.15 : GRENADE_FUSE_SEC,
      age: 0,
      bounces: 0,
      clientNonce,
    });
    this.emit({ type: 'knifethrow', id: p.id });
  }

  private triggerNuke(caller: Stickman): void {
    caller.hasNuke = false;
    caller.killStreak = 0;
    caller.nukesCalled++;
    this.spawnNukeStrike(caller.id, caller.name);
  }

  /** Admin God-Mode Nuke strike (`callerId = -1` strikes all alive players in the arena). */
  adminTriggerNuke(): void {
    this.spawnNukeStrike(-1, 'ADMIN');
  }

  /** Admin God-Mode immediate round end. */
  adminForceEndRound(): void {
    this.match.forceEnd(this);
  }

  private spawnNukeStrike(callerId: number, callerName: string): void {
    this.emit({ type: 'nukecalled', callerId, callerName });

    const bombCount = 9;
    const others = this.players.filter((s) => s.alive && s.id !== callerId);
    for (let i = 0; i < bombCount; i++) {
      const spanX = 160 + ((this.map.width - 320) * i) / (bombCount - 1);
      // Mix wide arena carpet-bombing with precision warheads aimed over live enemies
      const target = others.length > 0 && i % 2 === 1 ? others[(i >> 1) % others.length] : null;
      const bx = clamp(target ? target.x + rand(-45, 45) : spanX + rand(-65, 65), 110, this.map.width - 110);
      const vx = rand(-48, 48);
      const vy = 1080;
      this.nukeBombs.push({
        id: this.nextObjId++,
        x: bx,
        y: -50 - rand(0, 60),
        vx,
        vy,
        rot: Math.atan2(vy, vx),
        callerId,
        delay: 0.06 + i * 0.095,
        isFinal: i === bombCount - 1,
      });
    }
  }

  private damageCrate(c: BreakableCrate, amount: number, byPlayerId?: number): void {
    if (!c.alive) return;
    c.hp -= amount;
    c.flash = 0.08;
    if (c.hp <= 0) {
      c.alive = false;
      this.rebuildSolids();
      this.emit({ type: 'cratebreak', x: c.x + c.w / 2, y: c.y + c.h / 2, byPlayerId, crateId: c.id });
      for (const k of this.knives) {
        if (k.state === 'stuck_world' && k.stuckCrateId === c.id) {
          k.state = 'dropped';
          k.stuckCrateId = -1;
          k.vx = rand(-50, 50);
          k.vy = -120;
        }
      }
      if (this.mode === 'gungame') return;
      const loot = this.rollCrateLoot();
      this.spawnPickup(c.x + c.w / 2, c.y + c.h / 2, loot.kind, false, false, loot.weaponId);
    }
  }

  private popAirdropBalloon(a: AirdropCrate, byPlayerId?: number): void {
    if (!a.balloonAlive) return;
    const bp = getAirdropBalloonPos(a, this.time);
    a.balloonAlive = false;
    a.vy = Math.max(a.vy, 130);
    this.emit({ type: 'balloonpop', x: bp.x, y: bp.y, byPlayerId, airdropId: a.id });
  }

  private damageAirdropCrate(a: AirdropCrate, amount: number): void {
    if (a.hp <= 0) return;
    a.hp -= amount;
    a.flash = 0.09;
    if (a.hp <= 0) {
      const idx = this.airdrops.indexOf(a);
      if (idx >= 0) this.airdrops.splice(idx, 1);
      const cx = a.x;
      const cy = a.y - a.h / 2;
      if (a.balloonAlive) {
        const bp = getAirdropBalloonPos(a, this.time);
        this.emit({ type: 'balloonpop', x: bp.x, y: bp.y, airdropId: a.id });
      }
      this.emit({ type: 'cratebreak', x: cx, y: cy, blue: true, crateId: a.id });
      if (this.mode !== 'gungame') {
        // Re-check cap right at drop time if somehow another instance spawned while airborne
        let kind = a.lootKind;
        let wid = a.lootWeaponId;
        if (kind === 'rare_weapon' && wid && isPowerWeapon(wid) && this.countActivePowerWeapon(wid) >= 1) {
          const alt = this.pickUncappedPowerWeapon();
          if (alt) wid = alt;
          else {
            kind = Math.random() < 0.5 ? 'medkit' : 'shield';
            wid = undefined;
          }
        }
        this.spawnPickup(cx, cy, kind, false, false, wid);
      }
    }
  }

  private updateWorldObjects(dt: number, live: boolean): void {
    const solids = this.activeSolids;

    for (const c of this.crates) if (c.flash > 0) c.flash -= dt;
    this.updateTurrets(dt, live);

    if (live && this.mode === 'mirror') {
      // Keep Health & Shield pickups circulating cleanly in FFA Mirror (zero crates/airdrops/weapons)
      this.mirrorPickupT -= dt;
      if (this.mirrorPickupT <= 0) {
        this.mirrorPickupT = 9.5;
        if (this.pickups.length < 4) {
          const spots =
            this.map.pickupSpawns.length > 0
              ? this.map.pickupSpawns.map((ps) => ({ x: ps.x, y: ps.y }))
              : this.map.breakableSpawns.length > 0
                ? this.map.breakableSpawns.map((bs) => ({ x: bs.x + CROUCH_COVER_WIDTH / 2, y: bs.y }))
                : this.map.spawns;
          const pt = pick(spots);
          const medCount = this.pickups.filter((pk) => pk.kind === 'medkit').length;
          const shCount = this.pickups.filter((pk) => pk.kind === 'shield').length;
          const kind: PickupKind = medCount <= shCount ? 'medkit' : 'shield';
          this.spawnPickup(pt.x, pt.y, kind, false, false);
        }
      }
    } else if (live && this.mode !== 'gungame') {
      this.airdropT -= dt;
      if (this.airdropT <= 0) {
        this.airdropT = this.map.id === 'sandbox' ? 14 : 22;
        if (this.airdrops.length < 3 && this.pickups.length < 10) {
          const ax = rand(220, this.map.width - 220);
          this.spawnAirdrop(ax);
        }
      }
      // Periodically respawn designated map pickup pads (e.g. center Jetpacks) when cleared
      if (this.map.pickupSpawns.length > 0) {
        this.jetpackRespawnT -= dt;
        if (this.jetpackRespawnT <= 0) {
          this.jetpackRespawnT = this.map.id === 'sandbox' ? 12 : 24;
          for (const ps of this.map.pickupSpawns) {
            if (this.pickups.length >= 10) break;
            const occupied = this.pickups.some(
              (pk) => !pk.damaged && pk.kind === ps.kind && Math.hypot(pk.x - ps.x, pk.y - ps.y) < 85,
            );
            if (!occupied) {
              this.spawnPickup(ps.x, ps.y, ps.kind, false, false);
            }
          }
        }
      }
    }

    // Blue balloon airdrop crates: buoyant slow drift -> shoot balloon -> fast gravity fall -> partial impact damage
    for (let i = this.airdrops.length - 1; i >= 0; i--) {
      const a = this.airdrops[i];
      if (a.flash > 0) a.flash = Math.max(0, a.flash - dt);
      if (a.grounded) {
        a.life -= dt;
        if (a.life <= 0) {
          this.airdrops.splice(i, 1);
          continue;
        }
      } else {
        if (a.balloonAlive) {
          a.vy = 66;
          a.vx = Math.sin(this.time * 1.8 + a.swayPhase) * 18;
        } else {
          a.vy = Math.min(a.vy + GRAVITY * 0.92 * dt, 860);
          a.vx *= Math.max(0, 1 - dt * 1.5);
        }
        const nx = clamp(a.x + a.vx * dt, 60, this.map.width - 60);
        const ny = a.y + a.vy * dt;
        if (!pointInSolid(solids, nx, a.y - a.h * 0.5, false)) a.x = nx;
        const hitFloor = pointInSolid(solids, a.x, ny, true);
        if (hitFloor && a.vy >= 0) {
          const impactVy = a.vy;
          a.y = hitFloor.y;
          a.vy = 0;
          a.vx = 0;
          a.grounded = true;
          // Popped crate slamming ground takes partial impact damage (~44% of maxHp -> visibly cracked)
          if (!a.balloonAlive && impactVy >= 280) {
            this.damageAirdropCrate(a, AIRDROP_FALL_IMPACT_DAMAGE);
            if (a.hp <= 0) continue;
          }
        } else {
          a.y = ny;
          if (this.map.isInLava(a.x, a.y)) {
            this.airdrops.splice(i, 1);
            continue;
          }
        }
      }
    }

    for (let i = this.pickups.length - 1; i >= 0; i--) {
      const pk = this.pickups[i];
      pk.life -= dt;
      if (pk.pickupCd > 0) pk.pickupCd = Math.max(0, pk.pickupCd - dt);
      // Despawn ground pickups when their floor timer expires, if a Power Weapon has 0 ammo/fuel, or if lost in lava
      const emptyGroundPower =
        pk.kind === 'rare_weapon' &&
        Boolean(pk.weaponId && isPowerWeapon(pk.weaponId)) &&
        typeof pk.weaponAmmo === 'number' &&
        pk.weaponAmmo <= 0;
      if (pk.life <= 0 || emptyGroundPower || this.map.isInLava(pk.x, pk.y)) {
        this.pickups.splice(i, 1);
        continue;
      }
      if (!pk.grounded) {
        const grav = pk.parachute ? 0 : GRAVITY * 0.65;
        pk.vy = pk.parachute ? 95 : Math.min(pk.vy + grav * dt, 650);
        const nx = pk.x + pk.vx * dt;
        const ny = pk.y + pk.vy * dt;
        if (pointInSolid(solids, nx, pk.y - 6, false)) pk.vx = -pk.vx * 0.4;
        else pk.x = nx;
        const hitFloor = pointInSolid(solids, pk.x, ny, true);
        if (hitFloor && pk.vy >= 0) {
          pk.y = hitFloor.y;
          pk.vy = 0;
          pk.vx = 0;
          pk.grounded = true;
          pk.parachute = false;
        } else {
          pk.y = ny;
        }
      }
      if (pk.damaged) {
        pk.sparkT -= dt;
        if (pk.sparkT <= 0) {
          pk.sparkT = rand(0.12, 0.25);
          this.emit({ type: 'impact', x: pk.x + rand(-6, 6), y: pk.y - 8, nx: rand(-0.6, 0.6), ny: -1, fromX: pk.x, fromY: pk.y - 8, weaponId: 'pistol' });
        }
        continue;
      }
      for (const pl of this.players) {
        if (!pl.alive) continue;
        if (pk.pickupCd > 0 && pk.dropOwnerId === pl.id) continue;
        if (Math.hypot(pl.x - pk.x, pl.y - 24 - (pk.y - 10)) < 32) {
          if (this.applyPickup(pl, pk)) {
            this.pickups.splice(i, 1);
            break;
          }
        }
      }
    }

    for (let i = this.knives.length - 1; i >= 0; i--) {
      const k = this.knives[i];
      k.life -= dt;
      if (k.life <= 0) {
        this.knives.splice(i, 1);
        continue;
      }
      if (k.state === 'flying') {
        const x0 = k.x;
        const y0 = k.y;
        k.vy += 460 * dt;
        const x1 = x0 + k.vx * dt;
        const y1 = y0 + k.vy * dt;
        k.rot += (k.vx >= 0 ? 1 : -1) * 26 * dt;

        const wall = raycast(solids, x0, y0, x1, y1);
        let bestT = wall ? wall.t : 1;
        let victim: Stickman | null = null;
        let head = false;

        for (const s of this.players) {
          if (!s.alive || s.id === k.ownerId) continue;
          if ((this.mode === 'tdm' || this.mode === 'ctf') && s.team === k.team) continue;
          const hd = s.head();
          if (hd) {
            const t = segCircle(x0, y0, x1, y1, hd.x, hd.y, hd.r + 3);
            if (t >= 0 && t < bestT) {
              bestT = t;
              victim = s;
              head = true;
            }
          }
          const bh = segRect(x0, y0, x1, y1, s.bodyHit());
          if (bh && bh.t < bestT) {
            bestT = bh.t;
            victim = s;
            head = false;
          }
        }
        let hitTurretKnife: SentryTurret | null = null;
        for (const tr of this.turrets) {
          if (!this.isTurretHostileTo(tr, k.ownerId, k.team)) continue;
          const th = segRect(x0, y0, x1, y1, {
            x: tr.x - TURRET_HITBOX_W / 2,
            y: tr.y - TURRET_HITBOX_H,
            w: TURRET_HITBOX_W,
            h: TURRET_HITBOX_H,
          });
          if (th && th.t < bestT) {
            bestT = th.t;
            victim = null;
            hitTurretKnife = tr;
          }
        }

        const hx = x0 + (x1 - x0) * bestT;
        const hy = y0 + (y1 - y0) * bestT;
        const sp = Math.hypot(k.vx, k.vy) || 1;
        const dx = k.vx / sp;
        const dy = k.vy / sp;

        if (hitTurretKnife) {
          k.x = hx;
          k.y = hy;
          k.rot = Math.atan2(dy, dx);
          this.damageTurret(hitTurretKnife, 65, k.ownerId, k.team);
          k.state = 'dropped';
          k.vx = -dx * 90;
          k.vy = -120;
        } else if (victim) {
          const dmg = head ? 150 : 75;
          k.x = hx;
          k.y = hy;
          k.rot = Math.atan2(dy, dx);
          this.damage(victim, dmg, k.ownerId, 'knife', head, dx, dy, hx, hy, x0, y0);
          if (victim.alive) {
            k.state = 'stuck_player';
            k.stuckPlayerId = victim.id;
            k.offsetX = hx - victim.x;
            k.offsetY = hy - victim.y;
          } else {
            k.state = 'dropped';
            k.vx = dx * 80;
            k.vy = -120;
          }
        } else if (wall) {
          k.x = hx;
          k.y = hy;
          k.rot = Math.atan2(dy, dx);
          k.state = 'stuck_world';
          k.vx = 0;
          k.vy = 0;
          for (const c of this.crates) {
            if (c.alive && hx >= c.x - 2 && hx <= c.x + c.w + 2 && hy >= c.y - 2 && hy <= c.y + c.h + 2) {
              k.stuckCrateId = c.id;
              this.damageCrate(c, 35, k.ownerId);
              break;
            }
          }
          this.emit({ type: 'impact', x: hx, y: hy, nx: wall.nx, ny: wall.ny, fromX: x0, fromY: y0, weaponId: 'knife' });
        } else {
          k.x = x1;
          k.y = y1;
        }
      } else if (k.state === 'stuck_player') {
        const host = this.get(k.stuckPlayerId);
        if (!host || !host.alive) {
          k.state = 'dropped';
          k.stuckPlayerId = -1;
          k.vx = rand(-60, 60);
          k.vy = -130;
        } else {
          k.x = host.x + k.offsetX;
          k.y = host.y + k.offsetY;
        }
      } else if (k.state === 'dropped') {
        k.vy = Math.min(k.vy + GRAVITY * 0.7 * dt, 700);
        const ny = k.y + k.vy * dt;
        const floor = pointInSolid(solids, k.x, ny, true);
        if (floor && k.vy >= 0) {
          k.y = floor.y - 3;
          k.vy = 0;
          k.vx *= 0.6;
        } else {
          k.x += k.vx * dt;
          k.y = ny;
        }
      }

      if (k.state === 'stuck_world' || k.state === 'dropped') {
        for (const pl of this.players) {
          if (!pl.alive || pl.hasKnife) continue;
          if (Math.hypot(pl.x - k.x, pl.y - 24 - k.y) < 32) {
            pl.hasKnife = true;
            this.emit({ type: 'pickup', id: pl.id, label: 'KNIFE RECOVERED', color: '#ffe082', x: pl.x, y: pl.y - 52 });
            this.knives.splice(i, 1);
            break;
          }
        }
      }
    }

    for (let i = this.grenades.length - 1; i >= 0; i--) {
      const g = this.grenades[i];
      g.age += dt;
      g.fuse -= dt;
      g.vy = Math.min(g.vy + GRENADE_GRAVITY * dt, 1100);
      const x0 = g.x;
      const y0 = g.y;
      const x1 = x0 + g.vx * dt;
      const y1 = y0 + g.vy * dt;

      let explode = g.fuse <= 0;
      const wall = raycast(solids, x0, y0, x1, y1);
      if (!explode && g.kind === 'frag' && g.age > 0.14) {
        for (const s of this.players) {
          if (!s.alive || s.id === g.ownerId) continue;
          if ((this.mode === 'tdm' || this.mode === 'ctf') && s.team === g.team) continue;
          if (Math.hypot(s.x - x1, s.y - 28 - y1) < 26) {
            g.x = x1;
            g.y = y1;
            explode = true;
            break;
          }
        }
      }

      if (!explode && wall) {
        const hx = x0 + (x1 - x0) * wall.t;
        const hy = y0 + (y1 - y0) * wall.t;
        if (g.kind === 'smoke') {
          const dot = g.vx * wall.nx + g.vy * wall.ny;
          g.vx = (g.vx - 2 * dot * wall.nx) * 0.42;
          g.vy = (g.vy - 2 * dot * wall.ny) * 0.32;
          g.x = hx + wall.nx * 3;
          g.y = hy + wall.ny * 3;
          g.fuse = Math.min(g.fuse, 0.25);
        } else if (g.bounces < GRENADE_MAX_BOUNCES) {
          // Shared rule with `gl`: ALWAYS bounce exactly once on first surface contact
          g.bounces++;
          const dot = g.vx * wall.nx + g.vy * wall.ny;
          g.vx = (g.vx - 2 * dot * wall.nx) * GRENADE_BOUNCE_VX;
          g.vy = (g.vy - 2 * dot * wall.ny) * GRENADE_BOUNCE_VY;
          g.x = hx + wall.nx * 3;
          g.y = hy + wall.ny * 3;
          this.emit({ type: 'impact', x: hx, y: hy, nx: wall.nx, ny: wall.ny, fromX: hx, fromY: hy, weaponId: 'gl', shooterId: g.ownerId });
        } else {
          // Second contact detonates immediately
          g.x = hx + wall.nx * 4;
          g.y = hy + wall.ny * 4;
          explode = true;
        }
      } else if (!explode) {
        g.x = x1;
        g.y = y1;
      }

      g.rot += g.vx * dt * 0.05;

      if (explode) {
        this.detonateGrenade(g);
        this.grenades.splice(i, 1);
      }
    }

    for (let i = this.smokes.length - 1; i >= 0; i--) {
      this.smokes[i].life -= dt;
      if (this.smokes[i].life <= 0) this.smokes.splice(i, 1);
    }

    for (let i = this.nukeBombs.length - 1; i >= 0; i--) {
      const b = this.nukeBombs[i];
      if (b.delay > 0) {
        b.delay -= dt;
        continue;
      }
      b.vy = Math.min(b.vy + 1450 * dt, 1750);
      b.rot = Math.atan2(b.vy, b.vx);
      const x0 = b.x;
      const y0 = b.y;
      const x1 = x0 + b.vx * dt;
      const y1 = y0 + b.vy * dt;
      const hit = y1 > 40 ? raycast(solids, x0, Math.max(0, y0), x1, y1) : null;
      const hitBottom = y1 >= this.map.height - 95 || this.map.isInLava(x1, y1);

      if (hit || hitBottom) {
        const hx = hit ? hit.x : x1;
        const hy = hit ? hit.y : Math.min(y1, this.map.height - 95);
        this.detonateNukeBomb(b, hx, hy);
        this.nukeBombs.splice(i, 1);
      } else {
        b.x = x1;
        b.y = y1;
      }
    }
  }

  private detonateNukeBomb(b: NukeBomb, hx: number, hy: number): void {
    this.emit({ type: 'explosion', x: hx, y: hy, r: 260 });
    for (const c of this.crates) {
      if (c.alive && Math.hypot(c.x + c.w / 2 - hx, c.y + c.h / 2 - hy) < 260) {
        this.damageCrate(c, 200);
      }
    }
    for (const s of this.players) {
      if (!s.alive || s.id === b.callerId) continue;
      const dx = s.x - hx;
      const dy = s.y - 28 - hy;
      const d = Math.hypot(dx, dy);
      if (d < 360 || b.isFinal) {
        if (d >= 360 && b.isFinal) {
          this.emit({ type: 'explosion', x: s.x, y: s.y - 24, r: 230 });
        }
        const nx = d > 1 ? dx / d : rand(-0.5, 0.5);
        const ny = d > 1 ? dy / d - 0.45 : -1;
        s.spawnProtect = 0;
        s.shield = 0;
        this.kill(s, b.callerId, 'nuke', false, nx, ny, 1650);
      }
    }
  }

  private applyPickup(p: Stickman, pk: Pickup): boolean {
    if (this.mode === 'mirror' && pk.kind !== 'medkit' && pk.kind !== 'shield') return false;
    switch (pk.kind) {
      case 'jetpack':
        if (p.hasJetpack) return false;
        p.hasJetpack = true;
        this.emit({ type: 'pickup', id: p.id, label: 'JETPACK EQUIPPED!', color: '#22d3ee', x: p.x, y: p.y - 56, pickupId: pk.id });
        return true;
      case 'medkit':
        if (p.hp >= p.maxHp && p.burnT <= 0) return false;
        p.hp = p.maxHp;
        p.burnT = 0;
        this.emit({ type: 'pickup', id: p.id, label: '+FULL HP', color: '#4ade80', x: p.x, y: p.y - 56, pickupId: pk.id });
        return true;
      case 'shield':
        if (p.shield >= p.maxShield) return false;
        p.shield = Math.min(p.maxShield, p.shield + 50);
        this.emit({ type: 'pickup', id: p.id, label: '+50 SHIELD', color: '#38bdf8', x: p.x, y: p.y - 56, pickupId: pk.id });
        return true;
      case 'turret':
        if (this.mode === 'gungame' || p.hasTurret) return false;
        p.hasTurret = true;
        this.emit({ type: 'pickup', id: p.id, label: 'SENTRY TURRET READY [E]', color: '#f59e0b', x: p.x, y: p.y - 56, pickupId: pk.id });
        return true;
      case 'ammo':
        for (const w of p.weapons) {
          // Finite Power Weapons never refill from ammo packs
          if (!w.isMelee && !w.def.powerWeapon) {
            w.ammo = w.def.mag;
            w.reserve = w.def.reserve;
          }
        }
        this.emit({ type: 'pickup', id: p.id, label: '+AMMO FULL', color: '#f5b942', x: p.x, y: p.y - 56, pickupId: pk.id });
        return true;
      case 'grenade':
        if (p.grenades >= 3 && p.smokeGrenades >= 3) return false;
        p.grenades = Math.min(3, p.grenades + 1);
        p.smokeGrenades = Math.min(3, p.smokeGrenades + 1);
        this.emit({ type: 'pickup', id: p.id, label: '+1 FRAG & SMOKE [4/5]', color: '#fb923c', x: p.x, y: p.y - 56, pickupId: pk.id });
        return true;
      case 'rare_weapon': {
        const wid = pk.weaponId ?? 'sniper';
        const isPower = isPowerWeapon(wid);
        // Never pick up a depleted (0 ammo/fuel) Power Weapon
        if (isPower && typeof pk.weaponAmmo === 'number' && pk.weaponAmmo <= 0) return false;

        const curPrimary = p.weapons[0];
        const holdingLoadedPower = p.hasPrimary && isPowerWeapon(curPrimary.def.id) && curPrimary.ammo > 0;
        // Bots holding a loaded Power Weapon keep it instead of accidentally swapping back to dropped standard kit rifles
        if (p.isBot && holdingLoadedPower && !isPower) return false;
        // Avoid redundant drop-swap loops on the exact same weapon
        if (p.hasPrimary && curPrimary.def.id === wid && (!isPower || curPrimary.ammo >= (pk.weaponAmmo ?? WEAPONS[wid].mag))) {
          return false;
        }

        // Primary-slot swap drops the previous primary onto the ground (preserving remaining ammo/fuel; empty Power Weapons despawn)
        if (p.hasPrimary) {
          const oldWid = curPrimary.def.id;
          const oldAmmo = curPrimary.ammo;
          if (!isPowerWeapon(oldWid) || oldAmmo > 0) {
            this.spawnPickup(p.x - p.facing * 12, p.y - 26, 'rare_weapon', false, false, oldWid, p.id, -p.facing * 125, oldAmmo);
          }
        }
        const nextW = new WeaponState(wid);
        if (typeof pk.weaponAmmo === 'number') {
          nextW.ammo = clamp(Math.round(pk.weaponAmmo), 0, nextW.def.mag);
        }
        p.weapons[0] = nextW;
        p.hasPrimary = true;
        p.slot = 0;
        p.switchT = 0.2;
        const labelCol = isPower ? '#fb923c' : '#ffd166';
        this.emit({ type: 'pickup', id: p.id, label: `${WEAPONS[wid].name.toUpperCase()}!`, color: labelCol, x: p.x, y: p.y - 56, pickupId: pk.id });
        return true;
      }
    }
  }

  private detonateGrenade(g: Grenade): void {
    if (g.kind === 'smoke') {
      const r = 128;
      this.smokes.push({
        id: this.nextObjId++,
        x: g.x,
        y: g.y - 18,
        r,
        life: 7.5,
        maxLife: 7.5,
      });
      this.emit({ type: 'smokepop', x: g.x, y: g.y - 18, r });
      return;
    }

    // High-lethality Frag Grenade blast (unified with GL bounce rules, moderate self-damage)
    const r = FRAG_BLAST_RADIUS;
    this.emit({ type: 'explosion', x: g.x, y: g.y, r });
    for (const c of this.crates) {
      if (!c.alive) continue;
      if (Math.hypot(c.x + c.w / 2 - g.x, c.y + c.h / 2 - g.y) < r) {
        this.damageCrate(c, 160, g.ownerId);
      }
    }
    for (let i = this.airdrops.length - 1; i >= 0; i--) {
      const a = this.airdrops[i];
      if (a.balloonAlive) {
        const bp = getAirdropBalloonPos(a, this.time);
        if (Math.hypot(bp.x - g.x, bp.y - g.y) < r + bp.r) this.popAirdropBalloon(a, g.ownerId);
      }
      if (Math.hypot(a.x - g.x, a.y - a.h / 2 - g.y) < r) {
        this.damageAirdropCrate(a, 160);
      }
    }
    for (let i = this.turrets.length - 1; i >= 0; i--) {
      const tr = this.turrets[i];
      if (Math.hypot(tr.x - g.x, tr.y - TURRET_HITBOX_H * 0.5 - g.y) < r) {
        this.damageTurret(tr, 175, g.ownerId, g.team);
      }
    }
    for (const s of this.players) {
      if (!s.alive || s.spawnProtect > 0) continue;
      const isSelf = s.id === g.ownerId;
      if (!isSelf && (this.mode === 'tdm' || this.mode === 'ctf') && s.team === g.team) continue;
      const dx = s.x - g.x;
      const dy = s.y - 28 - g.y;
      const d = Math.hypot(dx, dy);
      if (d > r) continue;
      const falloff = clamp(1 - (d / r) * 0.52, 0.48, 1);
      const rawDmg = FRAG_CENTER_DAMAGE * falloff;
      const dmg = Math.max(1, Math.round(isSelf ? rawDmg * FRAG_SELF_DAMAGE_MULT : rawDmg));
      const nx = d > 1 ? dx / d : 0;
      const ny = d > 1 ? dy / d - 0.35 : -1;
      const absorbed = Math.min(s.shield, dmg);
      s.shield -= absorbed;
      s.hp -= dmg - absorbed;
      s.lastHitTime = s.time;
      s.flash = 0.16;
      const kb = FRAG_KNOCKBACK * falloff * (isSelf ? 0.72 : 1);
      s.vx += nx * kb;
      s.vy += ny * kb * 0.92;
      if (!isSelf) {
        s.lastAttacker = g.ownerId;
        s.lastAttackerTime = this.time;
      }
      this.emit({
        type: 'hit',
        victimId: s.id,
        attackerId: g.ownerId,
        weaponId: 'gl',
        headshot: false,
        damage: dmg,
        shieldHit: absorbed > 0,
        x: s.x,
        y: s.y - 28,
        dirX: nx,
        dirY: ny,
        fromX: g.x,
        fromY: g.y,
      });
      if (s.hp <= 0) {
        this.kill(s, isSelf ? -1 : g.ownerId, 'grenade', false, nx, ny, FRAG_KILL_FORCE * falloff);
      }
    }
  }

  /** Splash detonation for explosive Power Weapons (`gl` 40mm grenade and `rpg` rocket) with calibrated self-damage. */
  private detonatePowerExplosive(x: number, y: number, ownerId: number, team: TeamId, weaponId: 'gl' | 'rpg'): void {
    const def = WEAPONS[weaponId];
    const r = def.splashRadius ?? (weaponId === 'rpg' ? 245 : 195);
    const selfMult = def.selfDamageMult ?? 0.38;
    this.emit({ type: 'explosion', x, y, r });

    const structDmg = def.damage * 1.25;
    for (const c of this.crates) {
      if (!c.alive) continue;
      if (Math.hypot(c.x + c.w / 2 - x, c.y + c.h / 2 - y) < r) {
        this.damageCrate(c, structDmg, ownerId);
      }
    }
    for (let i = this.airdrops.length - 1; i >= 0; i--) {
      const a = this.airdrops[i];
      if (a.balloonAlive) {
        const bp = getAirdropBalloonPos(a, this.time);
        if (Math.hypot(bp.x - x, bp.y - y) < r + bp.r) this.popAirdropBalloon(a, ownerId);
      }
      if (Math.hypot(a.x - x, a.y - a.h / 2 - y) < r) {
        this.damageAirdropCrate(a, structDmg);
      }
    }
    for (let i = this.turrets.length - 1; i >= 0; i--) {
      const tr = this.turrets[i];
      if (Math.hypot(tr.x - x, tr.y - TURRET_HITBOX_H * 0.5 - y) < r) {
        this.damageTurret(tr, structDmg, ownerId, team);
      }
    }

    for (const s of this.players) {
      if (!s.alive || s.spawnProtect > 0) continue;
      const isSelf = s.id === ownerId;
      if (!isSelf && (this.mode === 'tdm' || this.mode === 'ctf') && s.team === team) continue;
      const dx = s.x - x;
      const dy = s.y - 28 - y;
      const d = Math.hypot(dx, dy);
      if (d > r) continue;
      const falloff = weaponId === 'rpg' ? clamp(1 - (d / r) * 0.5, 0.5, 1) : clamp(1 - (d / r) * 0.52, 0.48, 1);
      const rawDmg = def.damage * falloff;
      const dmg = Math.max(1, Math.round(isSelf ? rawDmg * selfMult : rawDmg));
      const nx = d > 1 ? dx / d : 0;
      const ny = d > 1 ? dy / d - 0.35 : -1;
      const absorbed = Math.min(s.shield, dmg);
      s.shield -= absorbed;
      s.hp -= dmg - absorbed;
      s.lastHitTime = s.time;
      s.flash = 0.16;
      const kb = def.knockback * falloff * (isSelf ? 0.72 : 1);
      s.vx += nx * kb;
      s.vy += ny * kb * 0.92;
      if (!isSelf) {
        s.lastAttacker = ownerId;
        s.lastAttackerTime = this.time;
      }
      this.emit({
        type: 'hit',
        victimId: s.id,
        attackerId: ownerId,
        weaponId,
        headshot: false,
        damage: dmg,
        shieldHit: absorbed > 0,
        x: s.x,
        y: s.y - 28,
        dirX: nx,
        dirY: ny,
        fromX: x,
        fromY: y,
      });
      if (s.hp <= 0) {
        this.kill(s, isSelf ? -1 : ownerId, weaponId, false, nx, ny, def.killForce * falloff);
      }
    }
  }

  private updateProjectiles(dt: number): void {
    const solids = this.activeSolids;
    for (const pr of this.projectiles) {
      if (!pr.alive) continue;
      pr.age += dt;
      const isGl = pr.weaponId === 'gl';
      const isRpg = pr.weaponId === 'rpg';
      const isFlamer = pr.weaponId === 'flamer';

      if (isGl) {
        pr.vy += GRENADE_GRAVITY * dt;
        if (pr.age >= GRENADE_FUSE_SEC) {
          this.detonatePowerExplosive(pr.x, pr.y, pr.ownerId, pr.team, 'gl');
          pr.alive = false;
          continue;
        }
      } else if (isFlamer) {
        pr.vy -= 140 * dt;
      }

      const rem = pr.def.range - pr.traveled;
      if (rem <= 0) {
        if (isRpg) this.detonatePowerExplosive(pr.x, pr.y, pr.ownerId, pr.team, 'rpg');
        pr.alive = false;
        continue;
      }
      const x0 = pr.x;
      const y0 = pr.y;
      const dx = pr.vx * dt;
      const dy = pr.vy * dt;
      const rawLen = Math.hypot(dx, dy);
      const cap = rawLen > rem && rawLen > 0 ? rem / rawLen : 1;
      const x1 = x0 + dx * cap;
      const y1 = y0 + dy * cap;
      const wall = raycast(solids, x0, y0, x1, y1);
      let bestT = wall ? wall.t : 1;
      let victim: Stickman | null = null;
      let head = false;
      let hitBalloon: AirdropCrate | null = null;
      let hitAirdrop: AirdropCrate | null = null;
      let hitTurret: SentryTurret | null = null;

      // Test shootable airdrop balloons & blue supply crates along the projectile segment
      for (const a of this.airdrops) {
        if (a.balloonAlive) {
          const bp = getAirdropBalloonPos(a, this.time);
          const bt = segCircle(x0, y0, x1, y1, bp.x, bp.y, bp.r);
          if (bt >= 0 && bt < bestT) {
            bestT = bt;
            hitBalloon = a;
            hitAirdrop = null;
            hitTurret = null;
          }
        }
        const at = segRect(x0, y0, x1, y1, { x: a.x - a.w / 2, y: a.y - a.h, w: a.w, h: a.h });
        if (at && at.t < bestT) {
          bestT = at.t;
          hitAirdrop = a;
          hitBalloon = null;
          hitTurret = null;
        }
      }

      // Test enemy Sentry Turrets along the projectile segment (never takes friendly/owner fire)
      for (const tr of this.turrets) {
        if (!this.isTurretHostileTo(tr, pr.ownerId, pr.team)) continue;
        const tt = segRect(x0, y0, x1, y1, {
          x: tr.x - TURRET_HITBOX_W / 2,
          y: tr.y - TURRET_HITBOX_H,
          w: TURRET_HITBOX_W,
          h: TURRET_HITBOX_H,
        });
        if (tt && tt.t < bestT) {
          bestT = tt.t;
          hitTurret = tr;
          hitBalloon = null;
          hitAirdrop = null;
        }
      }

      const isSniper = pr.weaponId === 'sniper';
      this.withRewoundHitboxes(pr.ownerId, pr.rewindSec, () => {
        for (const s of this.players) {
          if (!s.alive || s.id === pr.ownerId) continue;
          if ((this.mode === 'tdm' || this.mode === 'ctf') && s.team === pr.team) continue;
          if (isFlamer && pr.hitIds?.has(s.id)) continue;
          const hd = s.head();
          if (hd && !isFlamer && !isGl && !isRpg) {
            const t = segCircle(x0, y0, x1, y1, hd.x, hd.y, hd.r + (isSniper ? SNIPER_HEAD_FORGIVENESS : 0));
            if (t >= 0 && t < bestT) {
              bestT = t;
              victim = s;
              head = true;
              hitBalloon = null;
              hitAirdrop = null;
              hitTurret = null;
            }
          }
          const rawBody = s.bodyHit();
          const bodyRect = isFlamer
            ? { x: rawBody.x - 10, y: rawBody.y - 8, w: rawBody.w + 20, h: rawBody.h + 14 }
            : isSniper
              ? {
                  x: rawBody.x - SNIPER_BODY_RADIUS,
                  y: rawBody.y - SNIPER_BODY_RADIUS,
                  w: rawBody.w + SNIPER_BODY_RADIUS * 2,
                  h: rawBody.h + SNIPER_BODY_RADIUS * 2,
                }
              : rawBody;
          const hit = segRect(x0, y0, x1, y1, bodyRect);
          if (hit && hit.t < bestT - 1e-4) {
            bestT = hit.t;
            victim = s;
            head = false;
            hitBalloon = null;
            hitAirdrop = null;
            hitTurret = null;
          }
        }
      });

      const hx = x0 + (x1 - x0) * bestT;
      const hy = y0 + (y1 - y0) * bestT;
      const segLen = rawLen * cap;
      pr.traveled += segLen * bestT;
      const sp = pr.speed || 1;
      const dirX = pr.vx / sp;
      const dirY = pr.vy / sp;
      const startOff = pr.def.grip + pr.def.muzzle;
      const tail = Math.max(0, Math.min(110, pr.traveled - startOff));
      const fromX = hx - dirX * tail;
      const fromY = hy - dirY * tail;
      const hitVictim = victim as Stickman | null;

      if (hitVictim) {
        if (isGl || isRpg) {
          this.detonatePowerExplosive(hx, hy, pr.ownerId, pr.team, isRpg ? 'rpg' : 'gl');
          pr.alive = false;
        } else if (isFlamer) {
          if (!pr.hitIds) pr.hitIds = new Set();
          pr.hitIds.add(hitVictim.id);
          hitVictim.burnT = 3.0;
          if (hitVictim.burnTickT <= 0) hitVictim.burnTickT = 0.28;
          hitVictim.burnAttackerId = pr.ownerId;
          this.damage(hitVictim, pr.damage(), pr.ownerId, 'flamer', false, dirX, dirY, hx, hy, fromX, fromY);
          pr.px = x0;
          pr.py = y0;
          pr.x = x1;
          pr.y = y1;
          if (cap < 1 || pr.traveled >= pr.def.range) pr.alive = false;
        } else {
          const dmg = pr.damage() * (head ? pr.def.headMult : 1);
          this.damage(hitVictim, dmg, pr.ownerId, pr.weaponId, head, dirX, dirY, hx, hy, fromX, fromY);
          pr.alive = false;
        }
      } else if (hitBalloon) {
        this.popAirdropBalloon(hitBalloon, pr.ownerId);
        if (isGl || isRpg) {
          this.detonatePowerExplosive(hx, hy, pr.ownerId, pr.team, isRpg ? 'rpg' : 'gl');
        }
        pr.alive = false;
      } else if (hitTurret) {
        if (isGl || isRpg) {
          this.detonatePowerExplosive(hx, hy, pr.ownerId, pr.team, isRpg ? 'rpg' : 'gl');
        } else {
          this.damageTurret(hitTurret, pr.damage(), pr.ownerId, pr.team);
          if (!isFlamer) {
            this.emit({ type: 'impact', x: hx, y: hy, nx: -dirX, ny: -dirY, fromX, fromY, weaponId: pr.weaponId, shooterId: pr.ownerId });
          }
        }
        pr.alive = false;
      } else if (hitAirdrop) {
        if (isGl || isRpg) {
          this.detonatePowerExplosive(hx, hy, pr.ownerId, pr.team, isRpg ? 'rpg' : 'gl');
        } else {
          this.damageAirdropCrate(hitAirdrop, pr.damage());
          if (!isFlamer) {
            this.emit({ type: 'impact', x: hx, y: hy, nx: -dirX, ny: -dirY, fromX, fromY, weaponId: pr.weaponId, shooterId: pr.ownerId });
          }
        }
        pr.alive = false;
      } else if (wall) {
        if (isGl) {
          if (pr.bounces < GRENADE_MAX_BOUNCES) {
            pr.bounces++;
            const dot = pr.vx * wall.nx + pr.vy * wall.ny;
            pr.vx = (pr.vx - 2 * dot * wall.nx) * GRENADE_BOUNCE_VX;
            pr.vy = (pr.vy - 2 * dot * wall.ny) * GRENADE_BOUNCE_VY;
            pr.x = hx + wall.nx * 3;
            pr.y = hy + wall.ny * 3;
            pr.px = pr.x;
            pr.py = pr.y;
            this.emit({ type: 'impact', x: hx, y: hy, nx: wall.nx, ny: wall.ny, fromX: hx, fromY: hy, weaponId: 'gl', shooterId: pr.ownerId });
          } else {
            this.detonatePowerExplosive(hx + wall.nx * 4, hy + wall.ny * 4, pr.ownerId, pr.team, 'gl');
            pr.alive = false;
          }
        } else if (isRpg) {
          this.detonatePowerExplosive(hx + wall.nx * 4, hy + wall.ny * 4, pr.ownerId, pr.team, 'rpg');
          pr.alive = false;
        } else if (isFlamer) {
          // Damage crate if clipped, then let flames gently wrap around edges/corners once
          for (const c of this.crates) {
            if (c.alive && hx >= c.x - 1 && hx <= c.x + c.w + 1 && hy >= c.y - 1 && hy <= c.y + c.h + 1) {
              this.damageCrate(c, pr.damage(), pr.ownerId);
              break;
            }
          }
          if (pr.bounces < 1) {
            pr.bounces++;
            const tx = -wall.ny;
            const ty = wall.nx;
            const align = pr.vx * tx + pr.vy * ty;
            const sign = align >= 0 ? 1 : -1;
            const sp = Math.hypot(pr.vx, pr.vy) * 0.62;
            pr.vx = tx * sign * sp + wall.nx * 45;
            pr.vy = ty * sign * sp + wall.ny * 45 - 65;
            pr.x = hx + wall.nx * 4;
            pr.y = hy + wall.ny * 4;
            pr.px = pr.x;
            pr.py = pr.y;
          } else {
            pr.alive = false;
          }
        } else {
          for (const c of this.crates) {
            if (c.alive && hx >= c.x - 1 && hx <= c.x + c.w + 1 && hy >= c.y - 1 && hy <= c.y + c.h + 1) {
              this.damageCrate(c, pr.damage(), pr.ownerId);
              break;
            }
          }
          this.emit({ type: 'impact', x: hx, y: hy, nx: wall.nx, ny: wall.ny, fromX, fromY, weaponId: pr.weaponId, shooterId: pr.ownerId });
          pr.alive = false;
        }
      } else {
        pr.px = x0;
        pr.py = y0;
        pr.x = x1;
        pr.y = y1;
        if (cap < 1 || pr.traveled >= pr.def.range) {
          if (isRpg) this.detonatePowerExplosive(x1, y1, pr.ownerId, pr.team, 'rpg');
          pr.alive = false;
        }
      }
    }
    let writeIdx = 0;
    for (let i = 0; i < this.projectiles.length; i++) {
      const pr = this.projectiles[i];
      if (pr.alive) this.projectiles[writeIdx++] = pr;
      else Projectile.release(pr);
    }
    this.projectiles.length = writeIdx;
  }

  // ------------------------------------------------------------ sentry turrets
  private isTurretHostileTo(t: SentryTurret, actorId: number, actorTeam: TeamId): boolean {
    if (actorId === t.ownerId) return false;
    if ((this.mode === 'tdm' || this.mode === 'ctf') && actorTeam !== 0 && actorTeam === t.team) return false;
    return true;
  }

  private findFloorYBelow(x: number, fromY: number): number | null {
    let bestY = Infinity;
    for (const s of this.activeSolids) {
      if (x < s.x + 2 || x > s.x + s.w - 2) continue;
      if (s.y >= fromY - 2 && s.y < bestY && s.y <= fromY + 420) {
        bestY = s.y;
      }
    }
    return bestY < Infinity ? bestY : null;
  }

  private deploySentryTurret(p: Stickman): void {
    const frontX = clamp(p.x + p.facing * 36, 48, this.map.width - 48);
    let placeX = frontX;
    let floorY = this.findFloorYBelow(frontX, p.y - 24);
    if (floorY === null || this.map.isInLava(placeX, floorY)) {
      placeX = clamp(p.x, 48, this.map.width - 48);
      floorY = this.findFloorYBelow(placeX, p.y - 24);
    }
    if (floorY === null || this.map.isInLava(placeX, floorY)) return;

    // No per-owner active turret cap: players & bots can deploy as many Sentry Turrets as they find
    p.hasTurret = false;
    const tr: SentryTurret = {
      id: this.nextObjId++,
      ownerId: p.id,
      team: p.team,
      x: placeX,
      y: floorY,
      aim: p.facing >= 0 ? 0 : Math.PI,
      hp: TURRET_MAX_HP,
      maxHp: TURRET_MAX_HP,
      life: TURRET_LIFETIME,
      maxLife: TURRET_LIFETIME,
      targetId: -1,
      lockT: 0,
      burstLeft: TURRET_BURST_COUNT,
      fireCd: 0.2,
      muzzleT: 0,
      flash: 0,
      smokeT: 0,
      laserEndX: 0,
      laserEndY: 0,
      locked: false,
    };
    this.turrets.push(tr);
    this.emit({ type: 'turretdeploy', ownerId: p.id, x: placeX, y: floorY });
    this.emit({ type: 'pickup', id: p.id, label: `SENTRY DEPLOYED (${Math.round(TURRET_LIFETIME)}s)`, color: '#4ade80', x: placeX, y: floorY - 54 });
  }

  private damageTurret(t: SentryTurret, amount: number, attackerId: number, attackerTeam: TeamId): void {
    if (t.hp <= 0) return;
    if (!this.isTurretHostileTo(t, attackerId, attackerTeam)) return;
    t.hp -= amount;
    t.flash = 0.09;
    if (t.hp <= 0) {
      const idx = this.turrets.indexOf(t);
      if (idx >= 0) this.turrets.splice(idx, 1);
      this.emit({ type: 'turretdestroy', x: t.x, y: t.y - TURRET_HEAD_Y_OFF });
    }
  }

  private updateTurrets(dt: number, live: boolean): void {
    for (let i = this.turrets.length - 1; i >= 0; i--) {
      const t = this.turrets[i];
      t.life -= dt;
      // HP decays proportionally as the 20s timer runs down (150 HP / 20s = 7.5 HP/s)
      t.hp -= TURRET_DECAY_PER_SEC * dt;
      if (t.flash > 0) t.flash = Math.max(0, t.flash - dt);
      if (t.muzzleT > 0) t.muzzleT = Math.max(0, t.muzzleT - dt);
      if (t.fireCd > 0) t.fireCd = Math.max(0, t.fireCd - dt);

      if (t.hp <= 0 || t.life <= 0 || this.map.isInLava(t.x, t.y)) {
        this.emit({ type: 'turretdestroy', x: t.x, y: t.y - TURRET_HEAD_Y_OFF });
        this.turrets.splice(i, 1);
        continue;
      }

      const hx = t.x;
      const hy = t.y - TURRET_HEAD_Y_OFF;

      if (!live) {
        t.locked = false;
        t.targetId = -1;
        t.lockT = 0;
        continue;
      }

      // Scan for nearest living hostile player with clear line-of-sight (respects walls & smoke)
      let bestTarget: Stickman | null = null;
      let bestDist = TURRET_RANGE;
      for (const s of this.players) {
        if (!s.alive || s.spawnProtect > 0) continue;
        if (!this.isTurretHostileTo(t, s.id, s.team)) continue;
        const tx = s.x;
        const ty = s.y - (s.crouching ? 18 : 30);
        const d = Math.hypot(tx - hx, ty - hy);
        if (d > bestDist) continue;
        if (!this.lineOfSight(hx, hy, tx, ty)) continue;
        bestDist = d;
        bestTarget = s;
      }

      if (!bestTarget) {
        t.targetId = -1;
        t.lockT = 0;
        t.locked = false;
        t.laserEndX = 0;
        t.laserEndY = 0;
        t.burstLeft = TURRET_BURST_COUNT;
        // Gentle idle patrol scan
        const baseDir = Math.cos(t.aim) >= 0 ? 0 : Math.PI;
        const desired = baseDir + Math.sin(this.time * 1.4 + t.id) * 0.24;
        let diff = desired - t.aim;
        while (diff > Math.PI) diff -= Math.PI * 2;
        while (diff < -Math.PI) diff += Math.PI * 2;
        t.aim += clamp(diff, -1.6 * dt, 1.6 * dt);
        continue;
      }

      const tx = bestTarget.x;
      const ty = bestTarget.y - (bestTarget.crouching ? 18 : 30);
      const desiredAim = Math.atan2(ty - hy, tx - hx);
      let diff = desiredAim - t.aim;
      while (diff > Math.PI) diff -= Math.PI * 2;
      while (diff < -Math.PI) diff += Math.PI * 2;
      const maxTurn = 5.8 * dt;
      t.aim += clamp(diff, -maxTurn, maxTurn);

      if (t.targetId !== bestTarget.id) {
        t.targetId = bestTarget.id;
        t.lockT = 0;
        t.burstLeft = TURRET_BURST_COUNT;
      }

      const aligned = Math.abs(diff) <= 0.26;
      if (aligned) {
        t.lockT += dt;
        t.locked = true;
        // Compute laser glint end point clipped by solids & target
        const rayX = hx + Math.cos(t.aim) * bestDist;
        const rayY = hy + Math.sin(t.aim) * bestDist;
        const wall = raycast(this.activeSolids, hx, hy, rayX, rayY);
        t.laserEndX = wall ? Math.round(hx + (rayX - hx) * wall.t) : Math.round(rayX);
        t.laserEndY = wall ? Math.round(hy + (rayY - hy) * wall.t) : Math.round(rayY);

        if (t.lockT >= TURRET_LOCK_DELAY && t.fireCd <= 0) {
          this.fireTurretRound(t, hx, hy);
          t.burstLeft--;
          if (t.burstLeft <= 0) {
            t.burstLeft = TURRET_BURST_COUNT;
            t.fireCd = TURRET_BURST_PAUSE;
          } else {
            t.fireCd = TURRET_BURST_INTERVAL;
          }
        }
      } else {
        t.locked = false;
        t.laserEndX = 0;
        t.laserEndY = 0;
      }
    }
  }

  private fireTurretRound(t: SentryTurret, hx: number, hy: number): void {
    const spread = (Math.random() + Math.random() - 1) * 0.045;
    const angle = t.aim + spread;
    const mx = hx + Math.cos(angle) * 26;
    const my = hy + Math.sin(angle) * 26;
    const ex = mx + Math.cos(angle) * (TURRET_RANGE + 40);
    const ey = my + Math.sin(angle) * (TURRET_RANGE + 40);

    const wall = raycast(this.activeSolids, mx, my, ex, ey);
    let bestT = wall ? wall.t : 1;
    let victim: Stickman | null = null;
    for (const s of this.players) {
      if (!s.alive || s.spawnProtect > 0) continue;
      if (!this.isTurretHostileTo(t, s.id, s.team)) continue;
      const hit = segRect(mx, my, ex, ey, s.bodyHit());
      if (hit && hit.t < bestT) {
        bestT = hit.t;
        victim = s;
      }
    }

    const hitX = mx + (ex - mx) * bestT;
    const hitY = my + (ey - my) * bestT;
    t.muzzleT = 0.07;
    this.emit({ type: 'turretshot', ownerId: t.ownerId, x: mx, y: my, angle, toX: hitX, toY: hitY });

    if (victim) {
      const dirX = Math.cos(angle);
      const dirY = Math.sin(angle);
      const owner = this.get(t.ownerId);
      const absorbed = Math.min(victim.shield, TURRET_DAMAGE);
      victim.shield -= absorbed;
      victim.hp -= TURRET_DAMAGE - absorbed;
      victim.lastHitTime = victim.time;
      victim.flash = 0.12;
      victim.lastAttacker = t.ownerId;
      victim.lastAttackerTime = this.time;
      if (victim.onWall === 0 && !victim.onLadder) {
        victim.vx += dirX * 95;
        victim.vy += dirY * 35;
      }
      if (owner) owner.damageDealt += TURRET_DAMAGE;
      this.emit({
        type: 'hit',
        victimId: victim.id,
        attackerId: t.ownerId,
        weaponId: 'smg',
        headshot: false,
        damage: TURRET_DAMAGE,
        shieldHit: absorbed > 0,
        x: hitX,
        y: hitY,
        dirX,
        dirY,
        fromX: mx,
        fromY: my,
      });
      if (victim.hp <= 0) {
        this.kill(victim, t.ownerId, 'turret', false, dirX, dirY, 540);
      }
    } else if (wall) {
      this.emit({
        type: 'impact',
        x: hitX,
        y: hitY,
        nx: wall.nx,
        ny: wall.ny,
        fromX: mx,
        fromY: my,
        weaponId: 'smg',
        shooterId: t.ownerId,
      });
    }
  }

  damage(
    victim: Stickman,
    amount: number,
    attackerId: number,
    weapon: WeaponId,
    headshot: boolean,
    dirX: number,
    dirY: number,
    x: number,
    y: number,
    fromX: number,
    fromY: number,
  ): void {
    if (!victim.alive || victim.spawnProtect > 0) return;
    const def = WEAPONS[weapon];
    const attacker = this.get(attackerId);
    amount = Math.round(amount);
    const absorbed = Math.min(victim.shield, amount);
    victim.shield -= absorbed;
    victim.hp -= amount - absorbed;
    victim.lastHitTime = victim.time;
    victim.flash = 0.12;
    victim.lastAttacker = attackerId;
    victim.lastAttackerTime = this.time;
    if (victim.onWall === 0 && !victim.onLadder) {
      victim.vx += dirX * def.knockback;
      victim.vy += dirY * def.knockback * 0.4;
    }
    if (attacker) attacker.damageDealt += amount;
    this.emit({
      type: 'hit',
      victimId: victim.id,
      attackerId,
      weaponId: weapon,
      headshot,
      damage: amount,
      shieldHit: absorbed > 0,
      x,
      y,
      dirX,
      dirY,
      fromX,
      fromY,
    });
    if (victim.hp <= 0) this.kill(victim, attackerId, weapon, headshot, dirX, dirY, def.killForce * (headshot ? 1.25 : 1));
  }

  kill(victim: Stickman, killerId: number, cause: KillCause, headshot: boolean, dirX: number, dirY: number, force: number): void {
    if (!victim.alive) return;
    victim.alive = false;
    victim.hp = 0;
    victim.shield = 0;
    victim.killStreak = 0;
    victim.deaths++;
    victim.killedBy = killerId;
    if (victim.hasJetpack) {
      victim.hasJetpack = false;
      victim.jetpacking = false;
      this.spawnPickup(victim.x, victim.y - 16, 'jetpack', true, false);
    }
    // Drop loaded Power Weapons on death (preserving exact remaining ammo/fuel); disabled in Gun Game & FFA Mirror
    if (
      this.mode !== 'gungame' &&
      this.mode !== 'mirror' &&
      victim.hasPrimary &&
      isPowerWeapon(victim.weapons[0].def.id) &&
      victim.weapons[0].ammo > 0
    ) {
      const dropWid = victim.weapons[0].def.id;
      const dropAmmo = victim.weapons[0].ammo;
      victim.hasPrimary = false;
      this.spawnPickup(victim.x, victim.y - 24, 'rare_weapon', false, false, dropWid, -1, rand(-95, 95), dropAmmo);
    }
    if (victim.carryingFlag !== 0) {
      const fl = this.flags.find((f) => f.carrierId === victim.id);
      if (fl) this.dropFlag(fl, victim);
      victim.carryingFlag = 0;
    }
    const killer = killerId >= 0 ? this.get(killerId) : undefined;
    if (killer && killer !== victim) {
      killer.kills++;
      if (headshot) killer.headshots++;
      if (this.mode !== 'gungame' && this.mode !== 'mirror' && cause !== 'nuke') {
        killer.killStreak++;
        if (killer.killStreak >= 5 && killer.killStreak % 5 === 0 && !killer.hasNuke) {
          killer.hasNuke = true;
          this.emit({ type: 'nukeready', id: killer.id });
        }
      }
    }
    this.match.onKill(killer && killer !== victim ? killer : undefined, victim);
    this.emit({ type: 'kill', victimId: victim.id, killerId: killer ? killerId : -1, cause, headshot, dirX, dirY, force });

    // Gun Game progression: 1 kill = +1 tier; tiers NEVER demote on death (victim respawns on current tier)
    if (this.mode === 'gungame') {
      const totalTiers = GUN_GAME_LADDER.length;
      if (killer && killer !== victim) {
        if (killer.gunTier >= totalTiers - 1) {
          killer.gunTier = totalTiers;
          this.match.endWithWinner(this, killer);
        } else {
          const nextTier = killer.gunTier + 1;
          killer.applyGunGameTier(nextTier, true);
          this.emit({
            type: 'gungame',
            id: killer.id,
            tier: nextTier,
            total: totalTiers,
            delta: 1,
            weaponId: GUN_GAME_LADDER[nextTier],
          });
        }
      }
    }
  }

  private dropFlag(flag: FlagState, carrier: Stickman): void {
    flag.carrierId = -1;
    carrier.carryingFlag = 0;
    if (this.map.isInLava(carrier.x, carrier.y + 10)) {
      // Dropped over lava -> return straight to base so it never gets unreachable
      flag.x = flag.homeX;
      flag.y = flag.homeY;
      flag.atBase = true;
      flag.dropT = 0;
      this.emit({ type: 'flag', action: 'return', team: flag.team, playerId: -1, playerName: '', x: flag.homeX, y: flag.homeY });
      return;
    }
    const groundHit = raycast(this.activeSolids, carrier.x, carrier.y - 12, carrier.x, carrier.y + 420);
    flag.x = clamp(carrier.x, 70, this.map.width - 70);
    flag.y = groundHit ? groundHit.y : carrier.y;
    flag.atBase = false;
    flag.dropT = 14;
    this.emit({ type: 'flag', action: 'drop', team: flag.team, playerId: carrier.id, playerName: carrier.name, x: flag.x, y: flag.y });
  }

  private updateFlags(dt: number): void {
    if (this.flags.length < 2) return;
    for (const flag of this.flags) {
      if (flag.carrierId >= 0) {
        const carrier = this.get(flag.carrierId);
        if (!carrier || !carrier.alive) {
          flag.carrierId = -1;
          flag.atBase = false;
          flag.dropT = 14;
          continue;
        }
        carrier.carryingFlag = flag.team;
        flag.x = carrier.x;
        flag.y = carrier.y - 26;

        // Check capture at carrier's own base (own flag must be safely at base)
        const ownFlag = this.flags.find((f) => f.team === carrier.team);
        if (ownFlag && ownFlag.atBase && Math.hypot(carrier.x - ownFlag.homeX, carrier.y - ownFlag.homeY) < 48) {
          this.match.teamScore[carrier.team as 1 | 2]++;
          carrier.carryingFlag = 0;
          flag.carrierId = -1;
          flag.x = flag.homeX;
          flag.y = flag.homeY;
          flag.atBase = true;
          flag.dropT = 0;
          this.emit({
            type: 'flag',
            action: 'capture',
            team: flag.team,
            playerId: carrier.id,
            playerName: carrier.name,
            x: ownFlag.homeX,
            y: ownFlag.homeY,
          });
        }
        continue;
      }

      // Auto-return timer when dropped away from base
      if (!flag.atBase) {
        flag.dropT -= dt;
        if (flag.dropT <= 0 || this.map.isInLava(flag.x, flag.y + 6)) {
          flag.x = flag.homeX;
          flag.y = flag.homeY;
          flag.atBase = true;
          flag.dropT = 0;
          this.emit({ type: 'flag', action: 'return', team: flag.team, playerId: -1, playerName: '', x: flag.homeX, y: flag.homeY });
          continue;
        }
      }

      // Check player touch for pickup (enemy) or instant return (friendly dropped flag)
      for (const p of this.players) {
        if (!p.alive || p.team === 0) continue;
        if (Math.hypot(p.x - flag.x, p.y - 20 - (flag.y - 20)) > 40) continue;
        if (p.team !== flag.team && p.carryingFlag === 0) {
          flag.carrierId = p.id;
          flag.atBase = false;
          flag.dropT = 0;
          p.carryingFlag = flag.team;
          this.emit({ type: 'flag', action: 'pickup', team: flag.team, playerId: p.id, playerName: p.name, x: flag.x, y: flag.y });
          break;
        } else if (p.team === flag.team && !flag.atBase) {
          flag.x = flag.homeX;
          flag.y = flag.homeY;
          flag.atBase = true;
          flag.dropT = 0;
          this.emit({ type: 'flag', action: 'return', team: flag.team, playerId: p.id, playerName: p.name, x: flag.homeX, y: flag.homeY });
          break;
        }
      }
    }
  }

  /** Compact authoritative snapshot broadcast at ~25 Hz in online rooms. */
  serializeNet(): NetWorldSnapshot {
    return {
      t: this.time,
      phase: this.match.phase,
      countdown: this.match.countdown,
      timeLeft: this.match.timeLeft,
      round: this.match.round,
      teamScore: [this.match.teamScore[1], this.match.teamScore[2]],
      nextMatchAt: this.nextMatchAt > 0 ? this.nextMatchAt : undefined,
      mirrorWeapon: this.mirrorWeapon ?? undefined,
      result: this.match.result,
      players: this.players.map((p) => {
        // Bots never run remote client reconciliation, so omit client-only physics timers to trim snapshot bytes
        const isBot = p.isBot;
        return {
          id: p.id,
          ackSeq: isBot ? 0 : (this.lastAckSeq.get(p.id) ?? 0),
          x: Math.round(p.x * 10) / 10,
          y: Math.round(p.y * 10) / 10,
          vx: Math.round(p.vx),
          vy: Math.round(p.vy),
          aim: Math.round(p.aim * 100) / 100,
          facing: p.facing,
          hp: Math.ceil(p.hp),
          shield: Math.ceil(p.shield),
          alive: p.alive,
          slot: p.slot,
          ammo: p.weapon.ammo,
          reserve: p.weapon.reserve,
          reloading: p.weapon.reloading,
          reloadT: Math.round(p.weapon.reloadT * 100) / 100,
          rollT: Math.round(p.rollT * 100) / 100,
          rollDir: p.rollDir,
          rollCd: isBot ? 0 : Math.round(p.rollCd * 100) / 100,
          onWall: p.onWall,
          onLadder: p.onLadder,
          wallDetachT: Math.round(p.wallDetachT * 100) / 100,
          wallDetachDir: p.wallDetachDir,
          wallDetachJump: p.wallDetachJump,
          crouching: p.crouching,
          grounded: p.grounded,
          jumpsUsed: isBot ? 0 : p.jumpsUsed,
          jumpCut: isBot ? false : p.jumpCut,
          coyote: isBot ? 0 : Math.round(Math.max(0, p.coyote) * 1000) / 1000,
          wallCoyote: isBot ? 0 : Math.round(Math.max(0, p.wallCoyote) * 1000) / 1000,
          lastWallDir: isBot ? 0 : p.lastWallDir,
          wallJumpLock: isBot ? 0 : Math.round(Math.max(0, p.wallJumpLock) * 1000) / 1000,
          wallJumpLockDir: isBot ? 0 : p.wallJumpLockDir,
          dropT: isBot ? 0 : Math.round(Math.max(0, p.dropT) * 1000) / 1000,
          hasJetpack: p.hasJetpack,
          jetpacking: p.jetpacking,
          jetpackHeat: Math.round(p.jetpackHeat * 100) / 100,
          jetpackOverheated: p.jetpackOverheated,
          hasPrimary: p.hasPrimary,
          hasKnife: p.hasKnife,
          hasTurret: p.hasTurret,
          grenades: p.grenades,
          smokeGrenades: p.smokeGrenades,
          killStreak: p.killStreak,
          gunTier: p.gunTier,
          hasNuke: p.hasNuke,
          carryingFlag: p.carryingFlag,
          primaryWeaponId: p.weapons[0].def.id,
          kills: p.kills,
          deaths: p.deaths,
          headshots: p.headshots,
          nukesCalled: p.nukesCalled,
          respawnT: Math.round(p.respawnT * 10) / 10,
          spawnProtect: Math.round(p.spawnProtect * 10) / 10,
          flash: Math.round(p.flash * 100) / 100,
          slashT: Math.round(p.slashT * 100) / 100,
          recoil: Math.round(p.recoil * 100) / 100,
          switchT: Math.round(Math.max(0, p.switchT) * 100) / 100,
        };
      }),
      projectiles: this.projectiles.map((pr) => ({
        x: Math.round(pr.x),
        y: Math.round(pr.y),
        vx: Math.round(pr.vx),
        vy: Math.round(pr.vy),
        w: pr.weaponId,
        o: pr.ownerId,
      })),
      crates: this.crates.map((c) => ({
        id: c.id,
        x: Math.round(c.x),
        y: Math.round(c.y),
        hp: Math.round(c.hp),
        alive: c.alive,
        flash: c.flash,
      })),
      pickups: this.pickups.map((pk) => ({
        id: pk.id,
        x: Math.round(pk.x),
        y: Math.round(pk.y),
        kind: pk.kind,
        weaponId: pk.weaponId,
        weaponAmmo: pk.weaponAmmo,
        life: Math.round(pk.life * 10) / 10,
        bob: pk.bob,
        grounded: pk.grounded,
        damaged: pk.damaged,
        parachute: pk.parachute,
      })),
      knives: this.knives.map((k) => ({
        id: k.id,
        x: Math.round(k.x),
        y: Math.round(k.y),
        rot: Math.round(k.rot * 100) / 100,
        state: k.state,
        ownerId: k.ownerId,
        nonce: k.clientNonce,
      })),
      grenades: this.grenades.map((g) => ({
        id: g.id,
        kind: g.kind,
        x: Math.round(g.x),
        y: Math.round(g.y),
        rot: Math.round(g.rot * 100) / 100,
        fuse: Math.round(g.fuse * 100) / 100,
        ownerId: g.ownerId,
        nonce: g.clientNonce,
      })),
      smokes: this.smokes.map((sc) => ({
        id: sc.id,
        x: Math.round(sc.x),
        y: Math.round(sc.y),
        r: sc.r,
        life: Math.round(sc.life * 100) / 100,
        maxLife: sc.maxLife,
      })),
      nukeBombs: this.nukeBombs
        .filter((b) => b.delay <= 0)
        .map((b) => ({
          id: b.id,
          x: Math.round(b.x),
          y: Math.round(b.y),
          rot: Math.round(b.rot * 100) / 100,
        })),
      flags: this.flags.map((f) => ({
        team: f.team,
        homeX: f.homeX,
        homeY: f.homeY,
        x: Math.round(f.x),
        y: Math.round(f.y),
        carrierId: f.carrierId,
        atBase: f.atBase,
        dropT: Math.round(f.dropT * 10) / 10,
      })),
      airdrops: this.airdrops.map((a) => ({
        id: a.id,
        x: Math.round(a.x),
        y: Math.round(a.y),
        hp: Math.max(0, Math.round(a.hp)),
        balloonAlive: a.balloonAlive,
        grounded: a.grounded,
        flash: Math.round(a.flash * 100) / 100,
        swayPhase: Math.round(a.swayPhase * 100) / 100,
      })),
      turrets: this.turrets.map((t) => ({
        id: t.id,
        ownerId: t.ownerId,
        team: t.team,
        x: Math.round(t.x),
        y: Math.round(t.y),
        aim: Math.round(t.aim * 100) / 100,
        hp: Math.max(0, Math.round(t.hp)),
        life: Math.round(Math.max(0, t.life) * 10) / 10,
        locked: t.locked,
        muzzleT: Math.round(t.muzzleT * 100) / 100,
        flash: Math.round(t.flash * 100) / 100,
        laserEndX: Math.round(t.laserEndX),
        laserEndY: Math.round(t.laserEndY),
      })),
    };
  }

  /** Applies an authoritative host snapshot on a non-host client (seq-matched replay reconciliation + remote interpolation). */
  applyNetSnapshot(snap: NetWorldSnapshot, localId = -1, forceSnap = false): void {
    this.time = snap.t;
    this.match.phase = snap.phase;
    this.match.countdown = snap.countdown;
    this.match.timeLeft = snap.timeLeft;
    this.match.round = snap.round;
    this.match.teamScore[1] = snap.teamScore[0];
    this.match.teamScore[2] = snap.teamScore[1];
    if (snap.nextMatchAt && snap.nextMatchAt > 0) this.nextMatchAt = snap.nextMatchAt;
    if (this.mode === 'mirror' && snap.mirrorWeapon && isValidMirrorWeapon(snap.mirrorWeapon)) {
      if (this.mirrorWeapon !== snap.mirrorWeapon) {
        this.mirrorWeapon = snap.mirrorWeapon;
        for (const pl of this.players) {
          pl.applyMirrorWeapon(snap.mirrorWeapon);
        }
      }
    }
    this.match.result = snap.result;

    // Sync breakable crates first so activeSolids is up to date for replay reconciliation,
    // respecting short optimistic damage/break windows so local crate shots never flicker backward
    let solidsDirty = false;
    for (const cs of snap.crates) {
      let c = this.crates.find((x) => x.id === cs.id);
      const pendingBreakUntil = this.pendingBrokenCrates.get(cs.id);
      const pendingDmg = this.pendingCrateDmg.get(cs.id);
      let effAlive = cs.alive;
      let effHp = cs.hp;

      if (!cs.alive) {
        // Host confirmed crate broken -> clear optimistic pending entries
        if (pendingBreakUntil !== undefined) this.pendingBrokenCrates.delete(cs.id);
        if (pendingDmg !== undefined) this.pendingCrateDmg.delete(cs.id);
      } else {
        if (pendingBreakUntil !== undefined) {
          if (this.time < pendingBreakUntil) {
            effAlive = false;
            effHp = 0;
          } else {
            // Host rejected break (TTL expired) -> restore authoritative crate cleanly
            this.pendingBrokenCrates.delete(cs.id);
          }
        }
        if (effAlive && pendingDmg !== undefined) {
          if (this.time < pendingDmg.until) {
            effHp = Math.min(cs.hp, pendingDmg.hp);
          } else {
            this.pendingCrateDmg.delete(cs.id);
          }
        }
      }

      if (!c) {
        const solid: Solid = { x: cs.x, y: cs.y, w: CROUCH_COVER_WIDTH, h: CROUCH_COVER_HEIGHT, kind: 'crate', oneWay: false, climbable: false };
        c = { id: cs.id, x: cs.x, y: cs.y, w: CROUCH_COVER_WIDTH, h: CROUCH_COVER_HEIGHT, hp: effHp, maxHp: 55, alive: effAlive, flash: cs.flash, solid };
        this.crates.push(c);
        solidsDirty = true;
      } else {
        if (c.alive !== effAlive) solidsDirty = true;
        c.hp = effHp;
        c.alive = effAlive;
        c.flash = Math.max(c.flash, cs.flash);
      }
    }
    if (solidsDirty) this.rebuildSolids();

    for (const ps of snap.players) {
      const p = this.get(ps.id);
      if (!p) continue;

      if (ps.id === localId) {
        // --- Local predicted non-host player: seq-matched history comparison, stale-snapshot guards & replay reconciliation
        const wasAlive = p.alive;
        const guardSlot = !forceSnap && ps.alive && wasAlive && ps.ackSeq < this.pendingSlotSeq && this.time < this.pendingSlotUntil;
        const guardInv = !forceSnap && ps.alive && wasAlive && ps.ackSeq < this.pendingInvSeq && this.time < this.pendingInvUntil;
        const guardReload = !forceSnap && ps.alive && wasAlive && ps.ackSeq < this.pendingReloadSeq && this.time < this.pendingReloadUntil;
        const guardFire = !forceSnap && ps.alive && wasAlive && ps.ackSeq < this.pendingFireSeq && this.time < this.pendingFireUntil;

        // Authoritative health/shield (preserve optimistic medkit/shield preview only briefly while unacked & undamaged)
        if (!(this.time < this.pendingHealUntil && guardInv && ps.hp < p.hp && ps.flash <= 0)) {
          p.hp = ps.hp;
        }
        if (!(this.time < this.pendingShieldUntil && guardInv && ps.shield < p.shield && ps.flash <= 0)) {
          p.shield = ps.shield;
        }
        p.alive = ps.alive;
        p.kills = ps.kills;
        p.deaths = ps.deaths;
        p.headshots = ps.headshots;
        if ((ps.nukesCalled ?? 0) > p.nukesCalled) p.nukesCalled = ps.nukesCalled!;
        p.killStreak = ps.killStreak;
        const prevGunTier = p.gunTier;
        p.gunTier = ps.gunTier;
        if (!guardInv) p.hasNuke = ps.hasNuke;
        p.carryingFlag = ps.carryingFlag;
        p.respawnT = ps.respawnT;
        p.spawnProtect = ps.spawnProtect;
        if (ps.flash > p.flash) p.flash = ps.flash;

        if (!guardInv) {
          p.hasJetpack = ps.hasJetpack;
          p.hasPrimary = ps.hasPrimary;
          p.hasKnife = ps.hasKnife;
          p.hasTurret = Boolean(ps.hasTurret);
          p.grenades = ps.grenades;
          p.smokeGrenades = ps.smokeGrenades;
        }
        if (this.mode === 'gungame' && prevGunTier !== ps.gunTier) {
          p.applyGunGameTier(ps.gunTier, true);
        } else if (!guardSlot && !guardInv && p.weapons[0].def.id !== ps.primaryWeaponId) {
          p.weapons[0] = new WeaponState(ps.primaryWeaponId);
          p.slot = ps.slot;
        }
        if (
          !guardSlot &&
          !guardInv &&
          ((!ps.hasPrimary && p.slot === 0) ||
            (!ps.hasKnife && p.slot === 2) ||
            (ps.grenades <= 0 && p.slot === 3) ||
            (ps.smokeGrenades <= 0 && p.slot === 4))
        ) {
          p.slot = ps.slot;
        }
        if (!guardSlot && !guardReload && !guardInv) {
          p.weapon.reserve = ps.reserve;
        }
        if (!guardSlot && !guardReload && !guardFire && !guardInv && !p.weapon.reloading && !ps.reloading && ps.slot === p.slot) {
          p.weapon.ammo = ps.ammo;
        } else if (!guardSlot && !guardReload && !guardFire && !p.weapon.reloading) {
          if (ps.ammo > p.weapon.ammo + 3 || (ps.ammo === p.weapon.def.mag && p.weapon.ammo === 0)) {
            p.weapon.ammo = ps.ammo;
          }
        }

        if (forceSnap || !ps.alive || !wasAlive) {
          if (!wasAlive && ps.alive) {
            p.spawn(ps.x, ps.y);
            p.spawnProtect = ps.spawnProtect;
            p.switchT = 0;
          } else {
            p.x = ps.x;
            p.y = ps.y;
            p.vx = ps.vx;
            p.vy = ps.vy;
          }
          this.inputHistory.length = 0;
          this.highestAckSeq = Math.max(this.highestAckSeq, ps.ackSeq);
          this.localVisualOffX = 0;
          this.localVisualOffY = 0;
          this.pendingSlotSeq = 0;
          this.pendingInvSeq = 0;
          this.pendingReloadSeq = 0;
          this.pendingFireSeq = 0;
          continue;
        }

        this.reconcileLocalPlayer(p, ps);
        continue;
      }

      // --- Remote player / bot: snap only on respawn or huge teleport; otherwise interpolate smoothly
      const wasAlive = p.alive;
      const dist = Math.hypot(ps.x - p.x, ps.y - p.y);
      if (forceSnap || !ps.alive || !wasAlive || dist > 220) {
        p.x = ps.x;
        p.y = ps.y;
        p.aim = ps.aim;
      }
      p.vx = ps.vx;
      p.vy = ps.vy;
      p.facing = ps.facing;
      p.hp = ps.hp;
      p.shield = ps.shield;
      p.alive = ps.alive;
      if (p.weapons[0].def.id !== ps.primaryWeaponId) {
        p.weapons[0] = new WeaponState(ps.primaryWeaponId);
      }
      p.slot = ps.slot;
      p.weapon.ammo = ps.ammo;
      p.weapon.reserve = ps.reserve;
      p.weapon.reloading = ps.reloading;
      p.weapon.reloadT = ps.reloadT;
      p.rolling = ps.rollT > 0;
      p.rollT = ps.rollT;
      p.rollDir = ps.rollDir;
      p.rollCd = ps.rollCd;
      p.onWall = ps.onWall;
      p.onLadder = ps.onLadder;
      p.wallDetachT = ps.wallDetachT;
      p.wallDetachDir = ps.wallDetachDir;
      p.wallDetachJump = ps.wallDetachJump;
      p.crouching = ps.crouching;
      p.grounded = ps.grounded;
      p.hasJetpack = ps.hasJetpack;
      p.jetpacking = ps.jetpacking;
      p.jetpackHeat = ps.jetpackHeat;
      p.jetpackOverheated = ps.jetpackOverheated;
      p.hasPrimary = ps.hasPrimary;
      p.hasKnife = ps.hasKnife;
      p.hasTurret = Boolean(ps.hasTurret);
      p.grenades = ps.grenades;
      p.smokeGrenades = ps.smokeGrenades;
      p.killStreak = ps.killStreak;
      p.gunTier = ps.gunTier;
      p.hasNuke = ps.hasNuke;
      p.carryingFlag = ps.carryingFlag;
      p.kills = ps.kills;
      p.deaths = ps.deaths;
      p.headshots = ps.headshots;
      if ((ps.nukesCalled ?? 0) > p.nukesCalled) p.nukesCalled = ps.nukesCalled!;
      p.respawnT = ps.respawnT;
      p.spawnProtect = ps.spawnProtect;
      p.flash = ps.flash;
      p.slashT = ps.slashT;
      p.recoil = ps.recoil;
      p.switchT = ps.switchT;
      p.h = ps.crouching || ps.rollT > 0 ? 32 : 60;
    }

    // Keep local player's predicted cosmetic projectiles in-place; release old remote projectiles back to the pool
    let keepCount = 0;
    for (let i = 0; i < this.projectiles.length; i++) {
      const pr = this.projectiles[i];
      if (localId >= 0 && pr.ownerId === localId && pr.alive) {
        this.projectiles[keepCount++] = pr;
      } else {
        Projectile.release(pr);
      }
    }
    this.projectiles.length = keepCount;
    for (let i = 0; i < snap.projectiles.length; i++) {
      const pr = snap.projectiles[i];
      if (pr.o === localId) continue;
      const proj = Projectile.acquire(pr.o, 0, pr.x, pr.y, Math.atan2(pr.vy, pr.vx), WEAPONS[pr.w]);
      proj.vx = pr.vx;
      proj.vy = pr.vy;
      this.projectiles.push(proj);
    }

    // Sync pickups (hide optimistically collected IDs while pending; auto-restore if host rejected after TTL)
    const snapPickupIds = this.snapIdScratch;
    snapPickupIds.clear();
    const nextPickups: Pickup[] = [];
    for (const pk of snap.pickups) {
      snapPickupIds.add(pk.id);
      const pendingUntil = this.pendingPickups.get(pk.id);
      if (pendingUntil !== undefined) {
        if (this.time < pendingUntil) continue;
        this.pendingPickups.delete(pk.id);
      }
      nextPickups.push({
        ...pk,
        vx: 0,
        vy: 0,
        sparkT: 0.2,
        pickupCd: 0,
        dropOwnerId: -1,
      });
    }
    for (const id of this.pendingPickups.keys()) {
      if (!snapPickupIds.has(id)) this.pendingPickups.delete(id);
    }
    this.pickups = nextPickups;

    // Sync thrown knives (seamlessly promote predicted local knives when host twin arrives; hide optimistically recovered)
    const predictedKnives = this.knives.filter((k) => k.predicted && k.life > 0);
    const snapKnifeIds = this.snapIdScratch;
    snapKnifeIds.clear();
    const nextKnives: ThrownKnife[] = [];
    for (const k of snap.knives) {
      snapKnifeIds.add(k.id);
      const pendingRec = this.pendingKnifePickups.get(k.id);
      if (pendingRec !== undefined) {
        if (this.time < pendingRec) continue;
        this.pendingKnifePickups.delete(k.id);
      }
      if (k.ownerId === localId && predictedKnives.length > 0) {
        const matchIdx = predictedKnives.findIndex(
          (pk) =>
            (k.nonce && pk.clientNonce === k.nonce) ||
            Math.hypot(pk.x - k.x, pk.y - k.y) < 160,
        );
        if (matchIdx >= 0) predictedKnives.splice(matchIdx, 1);
      }
      nextKnives.push({
        ...k,
        vx: 0,
        vy: 0,
        ownerId: k.ownerId ?? -1,
        team: 0,
        stuckPlayerId: -1,
        stuckCrateId: -1,
        offsetX: 0,
        offsetY: 0,
        life: 10,
      });
    }
    for (const id of this.pendingKnifePickups.keys()) {
      if (!snapKnifeIds.has(id)) this.pendingKnifePickups.delete(id);
    }
    for (const pk of predictedKnives) {
      if (pk.life > 0.72) nextKnives.push(pk); // Keep unconfirmed predicted knife up to ~480 ms
    }
    this.knives = nextKnives;

    // Sync grenades (seamlessly promote predicted local grenades when host twin arrives; never duplicate)
    const predictedGrenades = this.grenades.filter((g) => g.predicted && g.age < 0.55);
    const nextGrenades: Grenade[] = [];
    for (const g of snap.grenades) {
      if (g.ownerId === localId && predictedGrenades.length > 0) {
        const matchIdx = predictedGrenades.findIndex(
          (pg) =>
            (g.nonce && pg.clientNonce === g.nonce) ||
            (pg.kind === g.kind && Math.hypot(pg.x - g.x, pg.y - g.y) < 170),
        );
        if (matchIdx >= 0) predictedGrenades.splice(matchIdx, 1);
      }
      nextGrenades.push({
        ...g,
        vx: 0,
        vy: 0,
        ownerId: g.ownerId ?? -1,
        team: 0,
        age: 0.2,
        bounces: 0,
      });
    }
    for (const pg of predictedGrenades) nextGrenades.push(pg);
    this.grenades = nextGrenades;

    this.smokes = snap.smokes.map((sc) => ({ ...sc }));
    this.nukeBombs = snap.nukeBombs.map((b) => ({
      ...b,
      vx: 0,
      vy: 1100,
      callerId: -1,
      delay: 0,
      isFinal: false,
    }));
    this.flags = (snap.flags ?? []).map((f) => ({ ...f }));

    // Sync blue balloon airdrops (respecting short optimistic pop/damage/break windows)
    const prevAirdrops = this.prevAirdropsScratch;
    prevAirdrops.clear();
    for (const pa of this.airdrops) prevAirdrops.set(pa.id, pa);
    const snapAirdropIds = this.snapIdScratch;
    snapAirdropIds.clear();
    const nextAirdrops: AirdropCrate[] = [];
    for (const a of snap.airdrops ?? []) {
      snapAirdropIds.add(a.id);
      const breakUntil = this.pendingBrokenAirdrops.get(a.id);
      if (breakUntil !== undefined) {
        if (this.time < breakUntil) continue;
        this.pendingBrokenAirdrops.delete(a.id);
      }

      let effBalloon = a.balloonAlive;
      const popUntil = this.pendingBalloonPops.get(a.id);
      if (!a.balloonAlive) {
        if (popUntil !== undefined) this.pendingBalloonPops.delete(a.id);
      } else if (popUntil !== undefined) {
        if (this.time < popUntil) effBalloon = false;
        else this.pendingBalloonPops.delete(a.id);
      }

      let effHp = a.hp;
      const dmgPend = this.pendingAirdropDmg.get(a.id);
      if (dmgPend !== undefined) {
        if (this.time < dmgPend.until) effHp = Math.min(a.hp, dmgPend.hp);
        else this.pendingAirdropDmg.delete(a.id);
      }

      const prevA = prevAirdrops.get(a.id);
      const keepFall = !effBalloon && a.balloonAlive && prevA;
      nextAirdrops.push({
        id: a.id,
        x: a.x,
        y: keepFall ? Math.max(a.y, prevA.y) : a.y,
        vx: 0,
        vy: keepFall ? prevA.vy : 0,
        w: AIRDROP_CRATE_W,
        h: AIRDROP_CRATE_H,
        hp: effHp,
        maxHp: AIRDROP_CRATE_MAX_HP,
        balloonAlive: effBalloon,
        grounded: a.grounded,
        flash: Math.max(a.flash, prevA?.flash ?? 0),
        swayPhase: a.swayPhase,
        life: 32,
        lootKind: 'medkit',
      });
    }
    for (const id of this.pendingBrokenAirdrops.keys()) {
      if (!snapAirdropIds.has(id)) this.pendingBrokenAirdrops.delete(id);
    }
    for (const id of this.pendingBalloonPops.keys()) {
      if (!snapAirdropIds.has(id)) this.pendingBalloonPops.delete(id);
    }
    this.airdrops = nextAirdrops;

    // Sync Sentry Turrets & clear optimistic deploy preview once host confirms a new turret owned by localId
    const nextTurrets: SentryTurret[] = (snap.turrets ?? []).map((t) => ({
      id: t.id,
      ownerId: t.ownerId,
      team: t.team,
      x: t.x,
      y: t.y,
      aim: t.aim,
      hp: t.hp,
      maxHp: TURRET_MAX_HP,
      life: t.life,
      maxLife: TURRET_LIFETIME,
      targetId: -1,
      lockT: 0,
      burstLeft: TURRET_BURST_COUNT,
      fireCd: 0,
      muzzleT: t.muzzleT,
      flash: t.flash,
      smokeT: 0,
      laserEndX: t.laserEndX,
      laserEndY: t.laserEndY,
      locked: t.locked,
    }));
    if (this.pendingTurretPreview) {
      const confirmed = nextTurrets.some(
        (t) => t.ownerId === localId && !this.pendingTurretBaselineIds.has(t.id),
      );
      if (confirmed || this.time >= this.pendingTurretUntil) {
        this.pendingTurretPreview = null;
      }
    }
    this.turrets = nextTurrets;
  }

  /**
   * Reconciles local predicted player against host state at `ps.ackSeq`:
   * 1. Drops acknowledged inputs (`seq <= ps.ackSeq`).
   * 2. Compares host `(ps.x, ps.y)` against historical predicted `(hist.x, hist.y)` at the exact same `seq`.
   * 3. Ignores tiny quantization diffs within `RECONCILE_DEADZONE_PX` (7 px).
   * 4. On real desync, replays unacknowledged inputs from `ps` and absorbs the visual delta into `localVisualOffX/Y`
   *    (hard-snapping only when `>= 115 px`).
   */
  private reconcileLocalPlayer(p: Stickman, ps: NetWorldSnapshot['players'][number]): void {
    if (ps.ackSeq <= 0) return;

    // Locate predicted frame matching `ps.ackSeq` before pruning `seq <= ps.ackSeq`
    let matched: PredictedInputFrame | undefined;
    if (ps.ackSeq > this.highestAckSeq) {
      this.highestAckSeq = ps.ackSeq;
      for (let i = 0; i < this.inputHistory.length; i++) {
        if (this.inputHistory[i].seq === ps.ackSeq) {
          matched = this.inputHistory[i];
          break;
        }
      }
      while (this.inputHistory.length > 0 && this.inputHistory[0].seq <= ps.ackSeq) {
        this.inputHistory.shift();
      }
    } else if (this.inputHistory.length > 0) {
      // Duplicate / older ackSeq while unacknowledged inputs are still in flight: skip redundant check
      return;
    }

    // Fast path 1: matched exact seq in history and true desync is within deadzone -> touch nothing!
    if (matched) {
      const histErr = Math.hypot(ps.x - matched.x, ps.y - matched.y);
      if (histErr <= RECONCILE_DEADZONE_PX) return;
    } else if (this.inputHistory.length === 0) {
      // Fast path 2: completely idle (all inputs acknowledged) and resting position is within deadzone
      const idleErr = Math.hypot(ps.x - p.x, ps.y - p.y);
      if (idleErr <= RECONCILE_DEADZONE_PX) return;
    }

    // True desync detected (e.g. knockback, broken crate collision, packet drop):
    // preserve visual continuity, restore authoritative movement state at `ps.ackSeq`, and replay unacked frames.
    const prevVisX = p.x + this.localVisualOffX;
    const prevVisY = p.y + this.localVisualOffY;
    const prevPredX = p.x;
    const prevPredY = p.y;

    // Save purely visual / local-only timers so replay doesn't perturb animations or cursor aim
    const savedTime = p.time;
    const savedRunPhase = p.runPhase;
    const savedClimbPhase = p.climbPhase;
    const savedRollGhosts = p.rollGhosts.slice();
    const savedRollRecover = p.rollRecoverT;
    const savedWallDetachT = p.wallDetachT;
    const savedWallDetachDir = p.wallDetachDir;
    const savedWallDetachJump = p.wallDetachJump;
    const savedAim = p.aim;
    const savedFacing = p.facing;
    const savedHp = p.hp;
    const savedFlash = p.flash;
    const savedSlot = p.slot;

    // Load authoritative movement state at `ps.ackSeq` (including slot for weapon-weight speed parity)
    p.x = ps.x;
    p.y = ps.y;
    p.vx = ps.vx;
    p.vy = ps.vy;
    p.slot = ps.slot;
    p.grounded = ps.grounded;
    p.crouching = ps.crouching;
    p.rolling = ps.rollT > 0;
    p.rollT = ps.rollT;
    p.rollDir = ps.rollDir;
    p.rollCd = ps.rollCd;
    p.onWall = ps.onWall;
    p.onLadder = ps.onLadder;
    p.jumpsUsed = ps.jumpsUsed;
    p.jumpCut = ps.jumpCut;
    p.coyote = ps.coyote;
    p.wallCoyote = ps.wallCoyote;
    p.lastWallDir = ps.lastWallDir;
    p.wallJumpLock = ps.wallJumpLock;
    p.wallJumpLockDir = ps.wallJumpLockDir;
    p.dropT = ps.dropT;
    p.jetpacking = ps.jetpacking;
    p.jetpackHeat = ps.jetpackHeat;
    p.jetpackOverheated = ps.jetpackOverheated;
    p.h = ps.crouching || ps.rollT > 0 ? 32 : 60;

    // Replay unacknowledged frames (`seq > ps.ackSeq`) using exact fixed-step physics
    for (const frame of this.inputHistory) {
      if (frame.cmd.switchSlot >= 0 && frame.cmd.switchSlot <= 4) p.slot = frame.cmd.switchSlot;
      else if (frame.cmd.cancelGadget && (p.slot === 3 || p.slot === 4)) p.slot = p.hasPrimary ? 0 : 1;
      p.update(frame.cmd, frame.dt, this.collisionMap, NOOP_EMIT);
      frame.x = p.x;
      frame.y = p.y;
    }

    // Restore visual/aim state
    p.slot = savedSlot;
    p.time = savedTime;
    p.runPhase = savedRunPhase;
    p.climbPhase = savedClimbPhase;
    p.rollGhosts = savedRollGhosts;
    p.rollRecoverT = savedRollRecover;
    p.wallDetachT = savedWallDetachT;
    p.wallDetachDir = savedWallDetachDir;
    p.wallDetachJump = savedWallDetachJump;
    p.aim = savedAim;
    p.facing = savedFacing;
    p.hp = savedHp;
    p.flash = savedFlash;

    const finalDiff = Math.hypot(p.x - prevPredX, p.y - prevPredY);
    if (finalDiff <= RECONCILE_DEADZONE_PX) {
      // Replayed trajectory converged back to predicted position (e.g. against same wall/floor)
      p.x = prevPredX;
      p.y = prevPredY;
      return;
    }

    const visJump = Math.hypot(prevVisX - p.x, prevVisY - p.y);
    if (visJump >= RECONCILE_HARDSNAP_PX) {
      // Huge teleport / major knockback >= 115 px: snap cleanly
      this.localVisualOffX = 0;
      this.localVisualOffY = 0;
    } else {
      // Absorb delta into visual offset so the character shifts by 0.0 px on this frame and glides smoothly
      this.localVisualOffX = prevVisX - p.x;
      this.localVisualOffY = prevVisY - p.y;
    }
  }

  snapshot(): WorldSnapshot {
    return {
      time: this.time,
      phase: this.match.phase,
      timeLeft: this.match.timeLeft,
      teamScore: [this.match.teamScore[1], this.match.teamScore[2]],
      players: this.players.map((p) => ({
        id: p.id,
        x: p.x,
        y: p.y,
        vx: p.vx,
        vy: p.vy,
        h: p.h,
        aim: p.aim,
        facing: p.facing,
        hp: p.hp,
        alive: p.alive,
        slot: p.slot,
        ammo: p.weapon.ammo,
        flags:
          (p.crouching ? 1 : 0) | (p.rolling ? 2 : 0) | (p.onWall ? 4 : 0) | (p.onLadder ? 8 : 0) | (p.grounded ? 16 : 0),
        kills: p.kills,
        deaths: p.deaths,
      })),
      projectiles: this.projectiles.map((p) => ({ x: p.x, y: p.y, vx: p.vx, vy: p.vy, w: p.weaponId, o: p.ownerId })),
    };
  }
}
