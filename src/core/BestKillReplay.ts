import type { SkinLoadout } from '../data/skins';
import { Ragdoll } from '../entities/Ragdoll';
import { computePose, drawNameTag, drawStickman, type PoseInput, type Stickman } from '../entities/Stickman';
import { WEAPONS } from '../entities/Weapon';
import {
  drawGrenade,
  drawSmokeCloud,
  drawThrownKnife,
  type Grenade,
  type SmokeCloud,
  type ThrownKnife,
} from '../entities/WorldObjects';
import type { GameMap } from '../maps/MapBase';
import { renderStyledNameHtml } from '../services/admin';
import type { Camera } from './Camera';
import {
  TEAM_COLORS,
  clamp,
  type GrenadeKind,
  type KillCause,
  type TeamId,
  type WeaponId,
} from './types';
import type { World } from './World';

/** Rolling capture rate: 25 Hz (40 ms/frame), ~3.68 s window (92 frames). */
export const REPLAY_SAMPLE_HZ = 25;
const SAMPLE_INTERVAL = 1 / REPLAY_SAMPLE_HZ;
const RING_CAPACITY = 92;

const LEAD_IN_CLOSE_SEC = 2.0;
const LEAD_IN_LONG_SEC = 1.25;
const AFTERMATH_SEC = 0.95;

const HITSTOP_DURATION = 0.11;
const SKIP_GUARD_SEC = 0.45;
const LONG_RANGE_DIST_PX = 560;
const BULLET_CHASE_REAL_SEC = 1.18;
const MIN_PLAYBACK_SEC = 4.0;
const MAX_PLAYBACK_SEC = 5.8;

interface ReplayPlayerSnap {
  id: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  aim: number;
  facing: number;
  crouching: boolean;
  rolling: boolean;
  rollProg: number;
  rollDir: number;
  grounded: boolean;
  onWall: number;
  onLadder: boolean;
  climbPhase: number;
  runPhase: number;
  weaponId: WeaponId;
  heldGrenade: GrenadeKind | null;
  slash: number;
  recoil: number;
  alive: boolean;
  team: TeamId;
  isBot: boolean;
  isAdmin: boolean;
  name: string;
  skin: SkinLoadout;
  hasJetpack: boolean;
  jetpacking: boolean;
  carryingFlag: TeamId;
  hp: number;
  maxHp: number;
  shield: number;
  maxShield: number;
}

interface ReplayProjSnap {
  x: number;
  y: number;
  vx: number;
  vy: number;
  weaponId: WeaponId;
  traveled: number;
  range: number;
}

interface ReplayGrenadeSnap {
  kind: GrenadeKind;
  x: number;
  y: number;
  rot: number;
}

interface ReplayKnifeSnap {
  x: number;
  y: number;
  rot: number;
}

interface ReplaySmokeSnap {
  id: number;
  x: number;
  y: number;
  r: number;
  life: number;
  maxLife: number;
}

interface ReplayTracerSnap {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  heavy: boolean;
  life: number;
  maxLife: number;
}

interface ReplayExplosionSnap {
  x: number;
  y: number;
  r: number;
  age: number;
  maxAge: number;
}

interface ReplayBloodSnap {
  x: number;
  y: number;
  dx: number;
  dy: number;
  headshot: boolean;
  age: number;
  maxAge: number;
}

interface ReplayFrame {
  /** Strictly monotonic local replay clock (immune to online snapshot time jitter). */
  t: number;
  players: ReplayPlayerSnap[];
  projectiles: ReplayProjSnap[];
  grenades: ReplayGrenadeSnap[];
  knives: ReplayKnifeSnap[];
  smokes: ReplaySmokeSnap[];
  tracers: ReplayTracerSnap[];
  explosions: ReplayExplosionSnap[];
  bloods: ReplayBloodSnap[];
}

export interface PotgKillMeta {
  score: number;
  killTime: number;
  shotTime: number;
  killerId: number;
  killerName: string;
  killerIsBot: boolean;
  killerIsAdmin: boolean;
  killerTeam: TeamId;
  victimId: number;
  victimName: string;
  cause: KillCause;
  headshot: boolean;
  isThrownKnife: boolean;
  isLongRange: boolean;
  killDist: number;
  weaponLabel: string;
  tags: string[];
  muzzleX: number;
  muzzleY: number;
  killX: number;
  killY: number;
  killerX: number;
  killerY: number;
  dirX: number;
  dirY: number;
  killForce: number;
}

interface FrozenPotgClip {
  meta: PotgKillMeta;
  frames: ReplayFrame[];
  startTime: number;
  endTime: number;
}

function wrapAngleLerp(a: number, b: number, t: number): number {
  let d = b - a;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return a + d * t;
}

function smoothstep(u: number): number {
  const c = clamp(u, 0, 1);
  return c * c * (3 - 2 * c);
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function causeToLabel(cause: KillCause): string {
  if (cause === 'grenade') return 'FRAG GRENADE';
  if (cause === 'nuke') return 'TACTICAL NUKE';
  if (cause === 'lava') return 'LAVA HAZARD';
  if (cause === 'turret') return 'SENTRY TURRET';
  return WEAPONS[cause]?.name.toUpperCase() ?? String(cause).toUpperCase();
}

/**
 * Lightweight client-side "PLAY OF THE GAME" ring-buffer recorder, excitement scorer,
 * slow-motion interpolated renderer (with 3-phase long-range bullet-follow camera),
 * and sleek cinema-mode overlay. Strictly capped between 4.0 and 6.0 seconds.
 */
export class BestKillReplay {
  private ring: (ReplayFrame | null)[] = new Array(RING_CAPACITY).fill(null);
  private ringHead = 0;
  private ringCount = 0;
  private sampleAcc = 0;
  /** Strictly monotonic local capture clock so online snapshot jitter never breaks frame slicing. */
  private clock = 0;

  // Short-lived visual FX mirrored into captured snapshots
  private liveTracers: ReplayTracerSnap[] = [];
  private liveExplosions: ReplayExplosionSnap[] = [];
  private liveBloods: ReplayBloodSnap[] = [];

  // Multi-kill tracking per killer during the match (1.8 s window)
  private killerWindow = new Map<number, { count: number; lastAt: number }>();

  // Best moment state (only ONE frozen clip kept in memory per match)
  private bestScore = -1;
  private pendingCapture: { meta: PotgKillMeta; captureEndTime: number } | null = null;
  private frozenClip: FrozenPotgClip | null = null;

  // Playback state
  active = false;
  private playTime = 0;
  private hitstopLeft = 0;
  private hitstopFired = false;
  private elapsedReal = 0;
  private estTotalReal = 4.8;
  /** Long-range 3-phase bullet-follow state: 'shooter' -> 'bullet' -> 'impact'. */
  private longPhase: 'none' | 'shooter' | 'bullet' | 'impact' = 'none';
  private bulletChaseT = 0;
  private bulletX = 0;
  private bulletY = 0;
  private muzzleFlashT = 0;
  private victimRagdoll: Ragdoll | null = null;

  private camX = 1200;
  private camY = 760;
  private camZoom = 1;
  private camInit = false;

  // Cinema overlay DOM
  private rootEl: HTMLDivElement;
  private progressFillEl: HTMLDivElement;
  private skipHintEl: HTMLSpanElement;
  private badgeEl: HTMLDivElement;
  private onComplete: (() => void) | null = null;
  onKillerClick: ((meta: PotgKillMeta) => void) | null = null;

  constructor(overlay: HTMLElement) {
    this.rootEl = document.createElement('div');
    this.rootEl.className = 'potg-overlay';
    this.rootEl.innerHTML = `
      <div class="potg-bar potg-bar-top">
        <div class="potg-badge"></div>
      </div>
      <div class="potg-bar potg-bar-bottom">
        <div class="potg-progress-track"><div class="potg-progress-fill"></div></div>
        <span class="potg-skip-hint">SPACE / CLICK TO SKIP</span>
      </div>
    `;
    this.badgeEl = this.rootEl.querySelector('.potg-badge') as HTMLDivElement;
    this.progressFillEl = this.rootEl.querySelector('.potg-progress-fill') as HTMLDivElement;
    this.skipHintEl = this.rootEl.querySelector('.potg-skip-hint') as HTMLSpanElement;
    this.rootEl.addEventListener('mousedown', (e) => {
      if (e.button === 0 && this.active && this.elapsedReal >= SKIP_GUARD_SEC) {
        e.preventDefault();
        e.stopPropagation();
        this.finish();
      }
    });
    overlay.appendChild(this.rootEl);
  }

  /** Resets all ring buffers, scores, and active playback cleanly for a fresh match or lobby return. */
  reset(): void {
    this.stopPlayback(false);
    this.ring.fill(null);
    this.ringHead = 0;
    this.ringCount = 0;
    this.sampleAcc = 0;
    this.clock = 0;
    this.liveTracers.length = 0;
    this.liveExplosions.length = 0;
    this.liveBloods.length = 0;
    this.killerWindow.clear();
    this.bestScore = -1;
    this.pendingCapture = null;
    this.frozenClip = null;
  }

  hasClip(): boolean {
    if (this.pendingCapture) this.finalizePendingCapture();
    return Boolean(this.frozenClip && this.frozenClip.meta.cause !== 'nuke' && this.frozenClip.frames.length >= 2);
  }

  recordTracer(x0: number, y0: number, x1: number, y1: number, heavy: boolean): void {
    if (this.active) return;
    if (this.liveTracers.length >= 16) this.liveTracers.shift();
    const maxLife = heavy ? 0.16 : 0.11;
    this.liveTracers.push({ x0, y0, x1, y1, heavy, life: maxLife, maxLife });
  }

  recordExplosion(x: number, y: number, r: number): void {
    if (this.active) return;
    if (this.liveExplosions.length >= 6) this.liveExplosions.shift();
    this.liveExplosions.push({ x, y, r, age: 0, maxAge: 0.48 });
  }

  /** Advances monotonic capture clock, decays live FX, and samples world state at 25 Hz. */
  recordTick(world: World, dt: number): void {
    if (this.active) return;
    this.clock += dt;

    for (let i = this.liveTracers.length - 1; i >= 0; i--) {
      this.liveTracers[i].life -= dt;
      if (this.liveTracers[i].life <= 0) this.liveTracers.splice(i, 1);
    }
    for (let i = this.liveExplosions.length - 1; i >= 0; i--) {
      this.liveExplosions[i].age += dt;
      if (this.liveExplosions[i].age >= this.liveExplosions[i].maxAge) this.liveExplosions.splice(i, 1);
    }
    for (let i = this.liveBloods.length - 1; i >= 0; i--) {
      this.liveBloods[i].age += dt;
      if (this.liveBloods[i].age >= this.liveBloods[i].maxAge) this.liveBloods.splice(i, 1);
    }

    this.sampleAcc += dt;
    if (this.sampleAcc >= SAMPLE_INTERVAL) {
      this.sampleAcc -= SAMPLE_INTERVAL;
      if (this.sampleAcc > SAMPLE_INTERVAL) this.sampleAcc = 0;
      this.pushFrame(world, this.clock);
    }

    if (this.pendingCapture && this.clock >= this.pendingCapture.captureEndTime) {
      this.finalizePendingCapture();
    }
  }

  /** Scores a kill and schedules/freezes the surrounding clip if it beats the match's best score. */
  recordKill(
    world: World,
    killer: Stickman | undefined,
    victim: Stickman,
    cause: KillCause,
    headshot: boolean,
    dirX: number,
    dirY: number,
    force: number,
    prevVictimStreak: number,
  ): void {
    if (this.active) return;

    // Hard-exclude Nuke kills from POTG scoring, multi-kill windows, and highlight capture
    if (cause === 'nuke') return;

    if (cause !== 'lava') {
      if (this.liveBloods.length >= 6) this.liveBloods.shift();
      this.liveBloods.push({
        x: victim.x,
        y: victim.y - (headshot ? 48 : 30),
        dx: dirX,
        dy: dirY,
        headshot,
        age: 0,
        maxAge: 0.55,
      });
    }

    // Require a valid killer (skip lava suicides / self-eliminations)
    if (!killer || killer.id === victim.id || cause === 'lava') return;

    // Multi-kill tracking within 1.8 s window using monotonic clock
    const prev = this.killerWindow.get(killer.id);
    const multiCount = prev && this.clock - prev.lastAt <= 1.8 ? prev.count + 1 : 1;
    this.killerWindow.set(killer.id, { count: multiCount, lastAt: this.clock });

    const dist = Math.hypot(victim.x - killer.x, victim.y - killer.y);
    const tags: string[] = [];

    let score = 100;

    if (multiCount >= 2) {
      score += (multiCount - 1) * 120;
      tags.push(
        multiCount === 2 ? 'DOUBLE KILL' : multiCount === 3 ? 'TRIPLE KILL' : multiCount === 4 ? 'QUAD KILL' : `${multiCount}× MULTI`,
      );
    }

    const isThrownKnife = cause === 'knife' && (dist > 72 || !killer.hasKnife);
    if (isThrownKnife) {
      score += 150;
      tags.push('KNIFE THROW');
    } else if (cause === 'knife') {
      score += 60;
      tags.push('MELEE');
    }

    if (headshot) {
      score += 80;
      tags.push('HEADSHOT');
      if (cause === 'sniper' && dist >= 420) {
        score += 110;
        tags.push('LONGSHOT');
      }
    }

    const killerAir = !killer.grounded && killer.onWall === 0 && !killer.onLadder;
    const victimAir = !victim.grounded && victim.onWall === 0 && !victim.onLadder;
    if (killerAir || victimAir) {
      score += 90;
      tags.push(killer.jetpacking || victim.jetpacking ? 'JETPACK' : 'AIRBORNE');
    }

    if (cause === 'rpg') {
      score += 90;
      tags.push('ROCKET');
    } else if (cause === 'grenade') {
      score += 75;
      tags.push('FRAG');
    } else if (cause === 'gl') {
      score += 70;
      tags.push('GRENADE LAUNCHER');
    } else if (cause === 'flamer') {
      score += 60;
      tags.push('FLAMETHROWER');
    }

    if (killer.alive && killer.hp <= 25) {
      score += 70;
      tags.push('CLUTCH');
    }

    if (prevVictimStreak >= 3) {
      score += 50;
      tags.push('SHUTDOWN');
    }

    // Modest human tie-breaker (+18) when scores are close
    if (!killer.isBot) score += 18;

    if (score <= this.bestScore) return;

    // Guarantee monotonic kill timestamp & sample exact kill impact frame immediately
    this.clock += 0.002;
    const killTime = this.clock;
    this.pushFrame(world, killTime);

    const muzzle = killer.muzzle();
    const isLongRange =
      cause !== 'flamer' &&
      (dist >= LONG_RANGE_DIST_PX ||
        (cause === 'sniper' && dist >= 420) ||
        (isThrownKnife && dist >= 260) ||
        ((cause === 'rpg' || cause === 'gl') && dist >= 420));

    // Estimate exact shot departure time so Phase 1 ends right when the killer pulls the trigger
    const projSpeed =
      isThrownKnife
        ? 1180
        : cause === 'grenade'
          ? 690
          : cause === 'turret'
            ? 2400
            : WEAPONS[cause]?.speed || 2600;
    const estTravel = clamp(dist / Math.max(400, projSpeed), 0.04, 0.65);
    const shotTime = Math.max(0, killTime - estTravel);

    this.bestScore = score;
    const weaponLabel = isThrownKnife ? 'THROWING KNIFE' : causeToLabel(cause);
    this.pendingCapture = {
      meta: {
        score,
        killTime,
        shotTime,
        killerId: killer.id,
        killerName: killer.name,
        killerIsBot: killer.isBot,
        killerIsAdmin: killer.isAdmin,
        killerTeam: killer.team,
        victimId: victim.id,
        victimName: victim.name,
        cause,
        headshot,
        isThrownKnife,
        isLongRange,
        killDist: dist,
        weaponLabel,
        tags: tags.slice(0, 3),
        muzzleX: muzzle.x,
        muzzleY: muzzle.y,
        killX: victim.x,
        killY: victim.y - (headshot ? 48 : 30),
        killerX: killer.x,
        killerY: killer.y - 30,
        dirX,
        dirY,
        killForce: force,
      },
      captureEndTime: killTime + AFTERMATH_SEC,
    };
  }

  private pushFrame(world: World, stamp: number): void {
    const players: ReplayPlayerSnap[] = world.players.map((p) => ({
      id: p.id,
      x: p.x,
      y: p.y,
      vx: p.vx,
      vy: p.vy,
      aim: p.aim,
      facing: p.facing,
      crouching: p.crouching,
      rolling: p.rolling,
      rollProg: p.rolling ? 1 - p.rollT / 0.38 : -1,
      rollDir: p.rollDir,
      grounded: p.grounded,
      onWall: p.onWall,
      onLadder: p.onLadder,
      climbPhase: p.climbPhase,
      runPhase: p.runPhase,
      weaponId: p.weapon.def.id,
      heldGrenade: !p.holstered && !p.rolling ? p.heldGrenadeKind : null,
      slash: p.slashT,
      recoil: p.recoil,
      alive: p.alive,
      team: p.team,
      isBot: p.isBot,
      isAdmin: p.isAdmin,
      name: p.name,
      skin: { ...p.skin },
      hasJetpack: p.hasJetpack,
      jetpacking: p.jetpacking,
      carryingFlag: p.carryingFlag,
      hp: p.hp,
      maxHp: p.maxHp,
      shield: p.shield,
      maxShield: p.maxShield,
    }));

    const projectiles: ReplayProjSnap[] = world.projectiles.map((pr) => ({
      x: pr.x,
      y: pr.y,
      vx: pr.vx,
      vy: pr.vy,
      weaponId: pr.weaponId,
      traveled: pr.traveled,
      range: pr.def.range,
    }));

    const grenades: ReplayGrenadeSnap[] = world.grenades.map((g) => ({
      kind: g.kind,
      x: g.x,
      y: g.y,
      rot: g.rot,
    }));

    const knives: ReplayKnifeSnap[] = world.knives.map((k) => ({
      x: k.x,
      y: k.y,
      rot: k.rot,
    }));

    const smokes: ReplaySmokeSnap[] = world.smokes.map((s) => ({
      id: s.id,
      x: s.x,
      y: s.y,
      r: s.r,
      life: s.life,
      maxLife: s.maxLife,
    }));

    const frame: ReplayFrame = {
      t: stamp,
      players,
      projectiles,
      grenades,
      knives,
      smokes,
      tracers: this.liveTracers.map((tr) => ({ ...tr })),
      explosions: this.liveExplosions.map((ex) => ({ ...ex })),
      bloods: this.liveBloods.map((bl) => ({ ...bl })),
    };

    this.ring[this.ringHead] = frame;
    this.ringHead = (this.ringHead + 1) % RING_CAPACITY;
    if (this.ringCount < RING_CAPACITY) this.ringCount++;
  }

  private finalizePendingCapture(): void {
    const pend = this.pendingCapture;
    this.pendingCapture = null;
    if (!pend || this.ringCount === 0) return;

    const leadSec = pend.meta.isLongRange ? LEAD_IN_LONG_SEC : LEAD_IN_CLOSE_SEC;
    const minT = pend.meta.killTime - leadSec;
    const maxT = pend.captureEndTime + 0.08;
    const ordered: ReplayFrame[] = [];
    const startIdx = (this.ringHead - this.ringCount + RING_CAPACITY) % RING_CAPACITY;
    for (let i = 0; i < this.ringCount; i++) {
      const f = this.ring[(startIdx + i) % RING_CAPACITY];
      if (f && f.t >= minT && f.t <= maxT) {
        ordered.push(f);
      }
    }
    if (ordered.length === 0) return;

    // Guarantee at least 2 frames + post-kill hold room even if the winning kill ended the match instantly (LMS/Gun Game)
    const last = ordered[ordered.length - 1];
    if (last.t < pend.meta.killTime + AFTERMATH_SEC) {
      ordered.push({
        ...last,
        t: pend.meta.killTime + AFTERMATH_SEC,
        tracers: [],
      });
    }
    if (ordered.length < 2) {
      ordered.unshift({ ...ordered[0], t: Math.max(0, ordered[0].t - 0.5) });
    }

    // Refine exact shot muzzle position from the recorded frame nearest to shotTime
    const shotFrame = this.findNearestFrame(ordered, pend.meta.shotTime);
    const kSnap = shotFrame?.players.find((p) => p.id === pend.meta.killerId);
    if (kSnap) {
      const shY = kSnap.y - (kSnap.crouching ? 16 : 41);
      const wDef = WEAPONS[kSnap.weaponId];
      const len = wDef ? wDef.grip + wDef.muzzle : 28;
      pend.meta.muzzleX = kSnap.x + Math.cos(kSnap.aim) * len;
      pend.meta.muzzleY = shY + Math.sin(kSnap.aim) * len;
      pend.meta.killerX = kSnap.x;
      pend.meta.killerY = kSnap.y - 30;
    }

    this.frozenClip = {
      meta: pend.meta,
      frames: ordered,
      startTime: ordered[0].t,
      endTime: ordered[ordered.length - 1].t,
    };
  }

  private findNearestFrame(frames: ReplayFrame[], t: number): ReplayFrame | null {
    if (frames.length === 0) return null;
    let best = frames[0];
    let bestD = Math.abs(best.t - t);
    for (let i = 1; i < frames.length; i++) {
      const d = Math.abs(frames[i].t - t);
      if (d < bestD) {
        bestD = d;
        best = frames[i];
      }
    }
    return best;
  }

  /** Starts cinematic slow-motion playback of the winning clip; returns false only if no kill occurred. */
  startPlayback(isGamepad: boolean, onComplete: () => void): boolean {
    if (this.pendingCapture) this.finalizePendingCapture();
    if (!this.frozenClip || this.frozenClip.frames.length < 2) return false;

    const clip = this.frozenClip;
    this.active = true;
    this.playTime = clip.startTime;
    this.hitstopLeft = 0;
    this.hitstopFired = false;
    this.elapsedReal = 0;
    this.camInit = false;
    this.victimRagdoll = null;
    this.muzzleFlashT = 0;
    this.bulletChaseT = 0;
    this.longPhase = clip.meta.isLongRange ? 'shooter' : 'none';
    this.estTotalReal = clip.meta.isLongRange ? 5.15 : 4.75;
    this.onComplete = onComplete;

    const m = clip.meta;
    const nameCol = m.killerTeam ? TEAM_COLORS[m.killerTeam] : '#f8fafc';
    const nameHtml = m.killerIsAdmin
      ? renderStyledNameHtml(m.killerName, true)
      : `<span style="color:${nameCol}">${escapeHtml(m.killerName)}</span>`;
    const botHtml = m.killerIsBot ? `<span class="bot-tag">BOT</span>` : '';
    const tagsHtml = m.tags.map((t) => `<span class="potg-pill">${escapeHtml(t)}</span>`).join('');

    this.badgeEl.innerHTML = `
      <div class="potg-eyebrow">PLAY OF THE GAME</div>
      <div class="potg-killer-row">
        <span class="potg-killer-name clickable-name" data-potg-killer title="View Profile">${nameHtml}${botHtml}</span>
        <span class="potg-sep">•</span>
        <span class="potg-weapon">${escapeHtml(m.weaponLabel)}</span>
      </div>
      ${tagsHtml ? `<div class="potg-pills">${tagsHtml}</div>` : ''}
    `;
    const killerEl = this.badgeEl.querySelector<HTMLElement>('[data-potg-killer]');
    if (killerEl) {
      killerEl.addEventListener('mousedown', (e) => {
        e.preventDefault();
        e.stopPropagation();
        this.onKillerClick?.(m);
      });
      killerEl.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
      });
    }
    this.skipHintEl.textContent = isGamepad ? 'A / START TO SKIP' : 'SPACE / CLICK TO SKIP';
    this.progressFillEl.style.width = '0%';
    this.rootEl.classList.add('active');
    return true;
  }

  /** Skips immediately if past the brief 0.45 s anti-accidental-skip guard. */
  trySkip(): boolean {
    if (!this.active || this.elapsedReal < SKIP_GUARD_SEC) return false;
    this.finish();
    return true;
  }

  /** Force-stops playback cleanly (e.g. returning to lobby or online rematch start). */
  stopPlayback(invokeCallback = false): void {
    const cb = this.onComplete;
    this.active = false;
    this.onComplete = null;
    this.victimRagdoll = null;
    this.longPhase = 'none';
    this.rootEl.classList.remove('active');
    if (invokeCallback && cb) cb();
  }

  private finish(): void {
    this.stopPlayback(true);
  }

  /** Variable cinematic slow-motion speed curve for close/mid-range kills (~4.5–5.0 s real). */
  private closeSpeedAt(relSec: number): number {
    if (relSec < -0.5) return 1.0;
    if (relSec < -0.18) {
      return 1.0 - (1.0 - 0.34) * smoothstep((relSec - -0.5) / 0.32);
    }
    if (relSec <= 0.34) return 0.34;
    if (relSec < 0.72) {
      return 0.34 + (0.72 - 0.34) * smoothstep((relSec - 0.34) / 0.38);
    }
    return 0.72;
  }

  private spawnVictimRagdoll(clip: FrozenPotgClip): void {
    if (this.victimRagdoll) return;
    const preFrame = this.findNearestFrame(clip.frames, clip.meta.killTime - 0.04) ?? clip.frames[0];
    const v = preFrame?.players.find((p) => p.id === clip.meta.victimId);
    if (!v) return;
    const poseIn: PoseInput = {
      x: clip.meta.killX,
      y: v.y,
      facing: v.facing,
      aim: v.aim,
      crouch: v.crouching,
      roll: v.rolling ? v.rollProg : -1,
      rollDir: v.rollDir,
      runPhase: v.runPhase,
      speed: clamp(Math.abs(v.vx) / 330, 0, 1.3),
      grounded: v.grounded,
      vy: v.vy,
      wall: v.onWall,
      ladder: v.onLadder,
      holster: false,
      climbPhase: v.climbPhase,
      weapon: v.weaponId,
      heldGrenade: v.heldGrenade,
      slash: v.slash,
      recoil: v.recoil,
      reload: -1,
      switching: 0,
      jumpsUsed: 0,
      time: clip.meta.killTime,
      vx: v.vx,
    };
    const pose = computePose(poseIn);
    this.victimRagdoll = new Ragdoll(
      pose,
      { skin: v.skin, team: v.team },
      v.vx,
      v.vy,
      clip.meta.dirX,
      clip.meta.dirY,
      Math.max(700, clip.meta.killForce),
      clip.meta.headshot,
      clip.meta.cause,
    );
  }

  updatePlayback(dt: number, isGamepad: boolean, map: GameMap): void {
    if (!this.active || !this.frozenClip) return;
    const clip = this.frozenClip;
    const m = clip.meta;
    this.elapsedReal += dt;
    this.skipHintEl.textContent = isGamepad ? 'A / START TO SKIP' : 'SPACE / CLICK TO SKIP';
    if (this.muzzleFlashT > 0) this.muzzleFlashT = Math.max(0, this.muzzleFlashT - dt);

    // Hard 5.8 s ceiling guarantees every replay stays strictly within 4–6 seconds
    if (this.elapsedReal >= MAX_PLAYBACK_SEC) {
      this.finish();
      return;
    }

    if (this.hitstopLeft > 0) {
      this.hitstopLeft = Math.max(0, this.hitstopLeft - dt);
      const prog = clamp(this.elapsedReal / this.estTotalReal, 0, 1);
      this.progressFillEl.style.width = `${(prog * 100).toFixed(1)}%`;
      return;
    }

    let worldStepDt = 0;

    if (this.longPhase !== 'none') {
      // ---- LONG-RANGE 3-PHASE BULLET-FOLLOW TIMELINE ----
      if (this.longPhase === 'shooter') {
        // Phase 1: Shooter Focus lead-in (~1.2 s real) right up to trigger pull
        const remToShot = m.shotTime - this.playTime;
        const speed = remToShot < 0.25 ? 0.65 : 0.95;
        worldStepDt = dt * speed;
        this.playTime += worldStepDt;
        if (this.playTime >= m.shotTime) {
          this.playTime = m.shotTime;
          this.longPhase = 'bullet';
          this.bulletChaseT = 0;
          this.muzzleFlashT = 0.2;
          this.bulletX = m.muzzleX;
          this.bulletY = m.muzzleY;
        }
      } else if (this.longPhase === 'bullet') {
        // Phase 2: Dramatic Bullet Follow across the arena (~1.18 s real)
        this.bulletChaseT += dt;
        const u = clamp(this.bulletChaseT / BULLET_CHASE_REAL_SEC, 0, 1);
        // Smoothly interpolate world time from shotTime -> killTime across the chase
        const prevT = this.playTime;
        this.playTime = m.shotTime + (m.killTime - m.shotTime) * u;
        worldStepDt = Math.max(0, this.playTime - prevT);

        // Compute exact cinematic flight curve (parabolic arc for thrown knife / GL / frag, laser-straight for sniper/RPG)
        const arcLift = m.isThrownKnife ? 38 : m.cause === 'gl' || m.cause === 'grenade' ? 68 : 0;
        const easeU = u < 0.85 ? u : 0.85 + (u - 0.85);
        this.bulletX = m.muzzleX + (m.killX - m.muzzleX) * easeU;
        this.bulletY = m.muzzleY + (m.killY - m.muzzleY) * easeU - Math.sin(easeU * Math.PI) * arcLift;

        if (u >= 1) {
          this.longPhase = 'impact';
          this.playTime = m.killTime;
          this.hitstopFired = true;
          this.hitstopLeft = HITSTOP_DURATION;
          this.spawnVictimRagdoll(clip);
        }
      } else {
        // Phase 3: Victim Impact & Slow-Mo Fall (~0.32x -> 0.65x)
        const rel = this.playTime - m.killTime;
        const speed = rel <= 0.42 ? 0.32 : 0.32 + (0.65 - 0.32) * smoothstep((rel - 0.42) / 0.45);
        worldStepDt = dt * speed;
        this.playTime += worldStepDt;
      }
    } else {
      // ---- CLOSE / MID-RANGE KILLER->MIDPOINT TIMELINE ----
      const rel = this.playTime - m.killTime;
      const speed = this.closeSpeedAt(rel);
      const prevPlay = this.playTime;
      worldStepDt = dt * speed;
      this.playTime += worldStepDt;

      if (!this.hitstopFired && prevPlay <= m.killTime && this.playTime >= m.killTime) {
        this.hitstopFired = true;
        this.playTime = m.killTime;
        this.hitstopLeft = HITSTOP_DURATION;
        this.spawnVictimRagdoll(clip);
      }
    }

    if (this.victimRagdoll && worldStepDt > 0) {
      this.victimRagdoll.update(worldStepDt, map.solids, map.lava);
    }

    const prog = clamp(this.elapsedReal / this.estTotalReal, 0, 1);
    this.progressFillEl.style.width = `${(prog * 100).toFixed(1)}%`;

    // End cleanly once clip reaches endTime AND minimum 4.0 s cinematic feel is satisfied
    if (this.playTime >= clip.endTime && this.elapsedReal >= MIN_PLAYBACK_SEC) {
      this.finish();
    } else if (this.playTime > clip.endTime) {
      this.playTime = clip.endTime;
    }
  }

  /** Renders the interpolated slow-motion replay with dynamic close or 3-phase bullet-follow camera. */
  render(
    ctx: CanvasRenderingContext2D,
    canvas: HTMLCanvasElement,
    map: GameMap,
    camera: Camera,
    showTeam: boolean,
    dt: number,
  ): void {
    const clip = this.frozenClip;
    if (!this.active || !clip || clip.frames.length === 0) return;

    const frames = clip.frames;
    let f0 = frames[0];
    let f1 = frames[frames.length - 1];
    if (this.playTime <= f0.t) {
      f1 = f0;
    } else if (this.playTime >= f1.t) {
      f0 = f1;
    } else {
      for (let i = 0; i < frames.length - 1; i++) {
        if (frames[i].t <= this.playTime && this.playTime <= frames[i + 1].t) {
          f0 = frames[i];
          f1 = frames[i + 1];
          break;
        }
      }
    }
    const fSpan = f1.t - f0.t;
    const alpha = fSpan > 1e-5 ? clamp((this.playTime - f0.t) / fSpan, 0, 1) : 0;

    const p1Map = new Map<number, ReplayPlayerSnap>();
    for (const p of f1.players) p1Map.set(p.id, p);

    let killerPos: { x: number; y: number } | null = null;
    let victimPos: { x: number; y: number } | null = null;
    const interpPlayers: ReplayPlayerSnap[] = [];

    for (const p0 of f0.players) {
      const p1 = p1Map.get(p0.id);
      if (p1 && Math.hypot(p1.x - p0.x, p1.y - p0.y) < 220) {
        const ip: ReplayPlayerSnap = {
          ...p0,
          x: p0.x + (p1.x - p0.x) * alpha,
          y: p0.y + (p1.y - p0.y) * alpha,
          vx: p0.vx + (p1.vx - p0.vx) * alpha,
          vy: p0.vy + (p1.vy - p0.vy) * alpha,
          aim: wrapAngleLerp(p0.aim, p1.aim, alpha),
          runPhase: p0.runPhase + (p1.runPhase - p0.runPhase) * alpha,
          climbPhase: p0.climbPhase + (p1.climbPhase - p0.climbPhase) * alpha,
          recoil: p0.recoil + (p1.recoil - p0.recoil) * alpha,
          rollProg: p0.rolling && p1.rolling ? p0.rollProg + (p1.rollProg - p0.rollProg) * alpha : p0.rollProg,
          alive: alpha < 0.5 ? p0.alive : p1.alive,
          facing: alpha < 0.5 ? p0.facing : p1.facing,
          crouching: alpha < 0.5 ? p0.crouching : p1.crouching,
          rolling: alpha < 0.5 ? p0.rolling : p1.rolling,
          weaponId: alpha < 0.5 ? p0.weaponId : p1.weaponId,
        };
        interpPlayers.push(ip);
        if (ip.id === clip.meta.killerId) killerPos = { x: ip.x, y: ip.y - 30 };
        if (ip.id === clip.meta.victimId) victimPos = { x: ip.x, y: ip.y - 30 };
      } else {
        interpPlayers.push(p0);
        if (p0.id === clip.meta.killerId) killerPos = { x: p0.x, y: p0.y - 30 };
        if (p0.id === clip.meta.victimId) victimPos = { x: p0.x, y: p0.y - 30 };
      }
    }

    const m = clip.meta;
    const rel = this.playTime - m.killTime;
    const kPt = killerPos ?? { x: m.killerX, y: m.killerY };
    // After killTime, track the falling victim ragdoll's torso if available!
    const ragPt = this.victimRagdoll ? { x: this.victimRagdoll.pts[2].x, y: this.victimRagdoll.pts[2].y } : null;
    const vPt = ragPt ?? victimPos ?? { x: m.killX, y: m.killY };

    let goalX: number;
    let goalY: number;
    let targetZoom: number;
    let camFollowRate = 7.5;
    let zoomRate = 4.8;

    if (this.longPhase === 'shooter') {
      // Phase 1: Tight shooter framing as they line up & fire
      goalX = kPt.x + (m.killX - kPt.x) * 0.08;
      goalY = kPt.y - 8;
      targetZoom = 1.16;
      camFollowRate = 8;
    } else if (this.longPhase === 'bullet') {
      // Phase 2: Smooth dramatic bullet-follow across the arena -> lead into victim right before impact
      const u = clamp(this.bulletChaseT / BULLET_CHASE_REAL_SEC, 0, 1);
      if (u > 0.84) {
        const snapU = smoothstep((u - 0.84) / 0.16);
        goalX = this.bulletX + (vPt.x - this.bulletX) * snapU;
        goalY = this.bulletY + (vPt.y - this.bulletY) * snapU;
        targetZoom = 1.05 + (1.3 - 1.05) * snapU;
      } else {
        goalX = this.bulletX;
        goalY = this.bulletY;
        targetZoom = 1.05;
      }
      camFollowRate = 16;
      zoomRate = 6.5;
    } else if (this.longPhase === 'impact') {
      // Phase 3: Dramatic zoomed-in slow-mo victim impact & fall
      goalX = vPt.x;
      goalY = vPt.y - 4;
      targetZoom = rel <= 0.45 ? 1.32 : 1.24;
      camFollowRate = 10;
      zoomRate = 5.5;
    } else {
      // Close/mid-range killer -> midpoint tracking
      const midBlend = clamp((rel + 1.05) / 0.8, 0.22, 0.58);
      goalX = kPt.x + (vPt.x - kPt.x) * midBlend;
      goalY = kPt.y + (vPt.y - kPt.y) * midBlend - 10;
      targetZoom = rel < -0.55 ? 1.08 : rel <= 0.38 ? 1.26 : 1.16;
    }

    if (!this.camInit) {
      this.camX = goalX;
      this.camY = goalY;
      this.camZoom = targetZoom;
      this.camInit = true;
    } else {
      const kCam = 1 - Math.exp(-dt * camFollowRate);
      this.camX += (goalX - this.camX) * kCam;
      this.camY += (goalY - this.camY) * kCam;
      this.camZoom += (targetZoom - this.camZoom) * (1 - Math.exp(-dt * zoomRate));
    }

    const prevX = camera.x;
    const prevY = camera.y;
    const prevZoom = camera.zoom;
    const prevViewW = camera.viewW;
    const prevViewH = camera.viewH;
    const prevOffX = camera.offX;
    const prevOffY = camera.offY;

    try {
      const effZoom = prevZoom * this.camZoom;
      const effViewW = canvas.width / effZoom;
      const effViewH = canvas.height / effZoom;
      camera.zoom = effZoom;
      camera.viewW = effViewW;
      camera.viewH = effViewH;
      camera.offX = 0;
      camera.offY = 0;
      camera.x = clamp(this.camX, effViewW / 2, Math.max(effViewW / 2, map.width - effViewW / 2));
      camera.y = clamp(this.camY, effViewH / 2, Math.max(effViewH / 2, map.height - effViewH / 2));

      camera.apply(ctx);
      map.renderBackground(ctx, camera);
      map.renderGeometry(ctx, this.playTime, camera);

      // Captured bullet tracers
      ctx.save();
      ctx.lineCap = 'round';
      for (const tr of f0.tracers) {
        const a = clamp(tr.life / tr.maxLife, 0, 1);
        ctx.globalAlpha = a * 0.85;
        ctx.strokeStyle = tr.heavy ? '#d9f4ff' : '#ffd88a';
        ctx.lineWidth = tr.heavy ? 2.6 : 1.5;
        ctx.beginPath();
        ctx.moveTo(tr.x0, tr.y0);
        ctx.lineTo(tr.x1, tr.y1);
        ctx.stroke();
      }
      ctx.restore();

      // Active projectiles
      const projDt = alpha * fSpan;
      ctx.save();
      ctx.lineCap = 'round';
      for (const pr of f0.projectiles) {
        const px = pr.x + pr.vx * projDt;
        const py = pr.y + pr.vy * projDt;
        if (pr.weaponId === 'flamer') {
          const lifeN = Math.min(1, pr.traveled / Math.max(1, pr.range));
          const r = 8 + lifeN * 21;
          ctx.globalAlpha = Math.max(0.24, 0.9 * (1 - lifeN * 0.62));
          ctx.fillStyle = lifeN > 0.55 ? '#ef4444' : '#f97316';
          ctx.beginPath();
          ctx.arc(px, py, r, 0, Math.PI * 2);
          ctx.fill();
          ctx.globalAlpha = 1;
        } else if (pr.weaponId === 'rpg' || pr.weaponId === 'gl') {
          ctx.fillStyle = pr.weaponId === 'rpg' ? '#fb923c' : '#f59e0b';
          ctx.beginPath();
          ctx.arc(px, py, pr.weaponId === 'rpg' ? 6 : 4.5, 0, Math.PI * 2);
          ctx.fill();
        } else {
          const sp = Math.hypot(pr.vx, pr.vy) || 1;
          const len = pr.weaponId === 'sniper' ? 74 : pr.weaponId === 'dmr' ? 46 : 34;
          const tx = px - (pr.vx / sp) * len;
          const ty = py - (pr.vy / sp) * len;
          ctx.strokeStyle = pr.weaponId === 'sniper' ? 'rgba(200,242,255,0.95)' : 'rgba(255,220,130,0.92)';
          ctx.lineWidth = pr.weaponId === 'sniper' ? 3.4 : 1.7;
          ctx.beginPath();
          ctx.moveTo(tx, ty);
          ctx.lineTo(px, py);
          ctx.stroke();
        }
      }
      ctx.restore();

      // Grenades
      for (const g of f0.grenades) {
        drawGrenade(ctx, {
          id: 0,
          kind: g.kind,
          x: g.x,
          y: g.y,
          vx: 0,
          vy: 0,
          rot: g.rot,
          ownerId: -1,
          team: 0,
          fuse: 1,
          age: 0,
          bounces: 0,
        } as Grenade);
      }

      // Stickmen (skip dead victim once live slow-mo Ragdoll takes over!)
      for (const p of interpPlayers) {
        if (!p.alive) continue;
        if (this.victimRagdoll && p.id === m.victimId) continue;
        const poseIn: PoseInput = {
          x: p.x,
          y: p.y,
          facing: p.facing,
          aim: p.aim,
          crouch: p.crouching,
          roll: p.rolling ? p.rollProg : -1,
          rollDir: p.rollDir,
          runPhase: p.runPhase,
          speed: clamp(Math.abs(p.vx) / 330, 0, 1.3),
          grounded: p.grounded,
          vy: p.vy,
          wall: p.onWall,
          ladder: p.onLadder,
          holster: false,
          climbPhase: p.climbPhase,
          weapon: p.weaponId,
          heldGrenade: p.heldGrenade,
          slash: p.slash,
          recoil: p.recoil,
          reload: -1,
          switching: 0,
          jumpsUsed: 0,
          time: this.playTime,
          vx: p.vx,
        };
        const pose = computePose(poseIn);
        drawStickman(ctx, pose, {
          skin: p.skin,
          team: p.team,
          alpha: 1,
          flash: 0,
          hasJetpack: p.hasJetpack,
          jetpacking: p.jetpacking,
          carryingFlag: p.carryingFlag,
        });
        const tagProxy = {
          x: p.x,
          y: p.y,
          facing: p.facing,
          crouching: p.crouching,
          rolling: p.rolling,
          h: p.crouching ? 32 : 60,
          name: p.name,
          team: p.team,
          isBot: p.isBot,
          isAdmin: p.isAdmin,
          time: this.playTime,
          hp: p.hp,
          maxHp: p.maxHp,
          shield: p.shield,
          maxShield: p.maxShield,
          head: () => (p.rolling ? null : { x: p.x + p.facing * (p.crouching ? 4 : 1), y: p.y - (p.crouching ? 32 : 60) + 8, r: 8.5 }),
        } as unknown as Stickman;
        drawNameTag(ctx, tagProxy, showTeam, false, p.id === m.victimId);
      }

      // Live slow-motion tumbling victim ragdoll!
      if (this.victimRagdoll) {
        this.victimRagdoll.render(ctx);
      }

      // Phase 2 cinematic bullet/knife/rocket chase visual + muzzle flash
      if (this.muzzleFlashT > 0) {
        const fa = clamp(this.muzzleFlashT / 0.2, 0, 1);
        ctx.save();
        ctx.globalAlpha = fa;
        ctx.fillStyle = '#fef08a';
        ctx.beginPath();
        ctx.arc(m.muzzleX, m.muzzleY, 10 * fa + 3, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
      if (this.longPhase === 'bullet') {
        this.renderCinematicProjectile(ctx, m);
      }

      // Thrown knives
      for (const k of f0.knives) {
        drawThrownKnife(
          ctx,
          {
            id: 0,
            x: k.x,
            y: k.y,
            vx: 0,
            vy: 0,
            rot: k.rot,
            ownerId: -1,
            team: 0,
            state: 'flying',
            stuckPlayerId: -1,
            stuckCrateId: -1,
            offsetX: 0,
            offsetY: 0,
            life: 5,
          } as ThrownKnife,
          this.playTime,
        );
      }

      // Smoke clouds
      for (const s of f0.smokes) {
        drawSmokeCloud(ctx, s as SmokeCloud, this.playTime);
      }

      // Explosions & blood bursts
      for (const ex of f0.explosions) {
        const u = clamp(ex.age / ex.maxAge, 0, 1);
        const rad = ex.r * (0.25 + 0.75 * u);
        ctx.save();
        ctx.globalAlpha = (1 - u) * 0.75;
        ctx.fillStyle = u < 0.35 ? '#fef08a' : '#f97316';
        ctx.beginPath();
        ctx.arc(ex.x, ex.y, rad * 0.65, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = '#fde68a';
        ctx.lineWidth = 3 * (1 - u) + 1;
        ctx.beginPath();
        ctx.arc(ex.x, ex.y, rad, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }

      for (const bl of f0.bloods) {
        const u = clamp(bl.age / bl.maxAge, 0, 1);
        ctx.save();
        ctx.globalAlpha = (1 - u) * 0.92;
        ctx.fillStyle = bl.headshot ? '#ff2a3c' : '#dc2626';
        const count = bl.headshot ? 12 : 8;
        const baseAng = Math.atan2(bl.dy, bl.dx);
        for (let i = 0; i < count; i++) {
          const spread = (i / (count - 1) - 0.5) * (bl.headshot ? 1.8 : 1.2);
          const dist = (18 + (i % 4) * 14) * u;
          const bx = bl.x + Math.cos(baseAng + spread) * dist;
          const by = bl.y + Math.sin(baseAng + spread) * dist + u * u * 26;
          ctx.beginPath();
          ctx.arc(bx, by, bl.headshot ? 3.2 - u * 1.4 : 2.5 - u * 1.1, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();
      }

      // Crisp golden hit-stop impact ring on exact killing blow
      if (this.hitstopLeft > 0) {
        ctx.save();
        ctx.globalAlpha = (this.hitstopLeft / HITSTOP_DURATION) * 0.78;
        ctx.strokeStyle = '#fde68a';
        ctx.lineWidth = 2.8;
        ctx.beginPath();
        ctx.arc(m.killX, m.killY, 24, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }
    } finally {
      camera.x = prevX;
      camera.y = prevY;
      camera.zoom = prevZoom;
      camera.viewW = prevViewW;
      camera.viewH = prevViewH;
      camera.offX = prevOffX;
      camera.offY = prevOffY;
    }
  }

  /** Renders the hero lethal projectile/knife/rocket during Phase 2 Bullet Follow. */
  private renderCinematicProjectile(ctx: CanvasRenderingContext2D, m: PotgKillMeta): void {
    const ang = Math.atan2(m.killY - m.muzzleY, m.killX - m.muzzleX);
    ctx.save();
    if (m.isThrownKnife) {
      drawThrownKnife(
        ctx,
        {
          id: 0,
          x: this.bulletX,
          y: this.bulletY,
          vx: 0,
          vy: 0,
          rot: ang + this.bulletChaseT * 24,
          ownerId: -1,
          team: 0,
          state: 'flying',
          stuckPlayerId: -1,
          stuckCrateId: -1,
          offsetX: 0,
          offsetY: 0,
          life: 5,
        } as ThrownKnife,
        this.playTime,
      );
    } else if (m.cause === 'rpg') {
      ctx.translate(this.bulletX, this.bulletY);
      ctx.rotate(ang);
      ctx.fillStyle = '#fb923c';
      ctx.beginPath();
      ctx.moveTo(-12, -4);
      ctx.lineTo(-28, 0);
      ctx.lineTo(-12, 4);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = '#334155';
      ctx.fillRect(-11, -2.8, 15, 5.6);
      ctx.fillStyle = '#65754e';
      ctx.beginPath();
      ctx.moveTo(4, -4);
      ctx.lineTo(14, 0);
      ctx.lineTo(4, 4);
      ctx.closePath();
      ctx.fill();
    } else if (m.cause === 'gl' || m.cause === 'grenade') {
      ctx.fillStyle = '#f59e0b';
      ctx.beginPath();
      ctx.arc(this.bulletX, this.bulletY, 5.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#fef08a';
      ctx.lineWidth = 1.6;
      ctx.stroke();
    } else {
      // High-velocity sniper / rifle hero bolt + luminous wake
      const len = m.cause === 'sniper' ? 92 : 64;
      const ux = Math.cos(ang);
      const uy = Math.sin(ang);
      const tx = this.bulletX - ux * len;
      const ty = this.bulletY - uy * len;
      ctx.lineCap = 'round';
      ctx.strokeStyle = m.cause === 'sniper' ? 'rgba(186,238,255,0.92)' : 'rgba(255,224,140,0.92)';
      ctx.lineWidth = m.cause === 'sniper' ? 4.2 : 2.8;
      ctx.beginPath();
      ctx.moveTo(tx, ty);
      ctx.lineTo(this.bulletX, this.bulletY);
      ctx.stroke();
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.moveTo(this.bulletX - ux * (len * 0.55), this.bulletY - uy * (len * 0.55));
      ctx.lineTo(this.bulletX, this.bulletY);
      ctx.stroke();
    }
    ctx.restore();
  }

  destroy(): void {
    this.stopPlayback(false);
    this.rootEl.remove();
  }
}
