import type { Rect, Solid } from '../core/Physics';
import { clamp, type KillCause, type Vec2 } from '../core/types';
import { drawStickman, type Look, type Pose } from './Stickman';

interface Pt {
  x: number;
  y: number;
  px: number;
  py: number;
  invMass: number;
}

// Joint indices
const J = {
  head: 0,
  neck: 1,
  hip: 2,
  elbowF: 3,
  handF: 4,
  elbowB: 5,
  handB: 6,
  kneeL: 7,
  footL: 8,
  kneeR: 9,
  footR: 10,
} as const;

// Relative inverse masses: heavier torso/hips drive lighter extremities cleanly
const INV_MASS: readonly number[] = [
  0.95, // head
  0.78, // neck
  0.68, // hip
  1.05, // elbowF
  1.28, // handF
  1.05, // elbowB
  1.28, // handB
  1.02, // kneeL
  1.22, // footL
  1.02, // kneeR
  1.22, // footR
];

// Rigid structural bone constraints
const BONES: readonly [number, number][] = [
  [J.head, J.neck],
  [J.neck, J.hip],
  [J.neck, J.elbowF],
  [J.elbowF, J.handF],
  [J.neck, J.elbowB],
  [J.elbowB, J.handB],
  [J.hip, J.kneeL],
  [J.kneeL, J.footL],
  [J.hip, J.kneeR],
  [J.kneeR, J.footR],
];

const DT_SUB = 1 / 60;
const MAX_JOINT_STEP = 28; // prevents tunneling through thin floors/walls on extreme nuke/RPG blasts

function isExplosiveCause(cause?: KillCause): boolean {
  return cause === 'grenade' || cause === 'rpg' || cause === 'gl' || cause === 'nuke';
}

function isPrecisionCause(cause?: KillCause): boolean {
  return cause === 'sniper' || cause === 'deagle' || cause === 'revolver' || cause === 'dmr';
}

/**
 * Verlet ragdoll spawned on death with directional & weapon-scaled impulses,
 * anti-fold joint constraints, surface bounce/friction settling, sleep culling,
 * and zero per-frame allocations.
 */
export class Ragdoll {
  pts: Pt[];
  private boneRest: number[];
  private spineMin: number;
  private spineMax: number;
  private neckKneeMin: number;
  life = 6;
  facing: number;
  burning = 0;
  sleeping = false;
  private stillTimer = 0;
  private time = 0;

  // Pre-allocated render structures (zero GC in render())
  private readonly shoulderScratch: Vec2 = { x: 0, y: 0 };
  private readonly renderPose: Pose;
  private readonly renderLook: Look;

  constructor(
    pose: Pose,
    look: Look,
    vx: number,
    vy: number,
    dirX: number,
    dirY: number,
    force: number,
    headshot: boolean,
    cause?: KillCause,
  ) {
    this.facing = pose.facing;
    this.renderLook = { ...look, flash: 0, alpha: 1, body: undefined, backSim: undefined };

    // Normalize impact direction safely
    const dLen = Math.sqrt(dirX * dirX + dirY * dirY);
    const nx = dLen > 1e-4 ? dirX / dLen : -pose.facing;
    const ny = dLen > 1e-4 ? dirY / dLen : -0.2;

    const src: Vec2[] = [
      pose.head,
      pose.neck,
      pose.hip,
      pose.elbowF,
      pose.handF,
      pose.elbowB,
      pose.handB,
      pose.kneeL,
      pose.footL,
      pose.kneeR,
      pose.footR,
    ];

    // Center of mass for natural rotational spin / tumble torque
    const cx = (pose.neck.x + pose.hip.x) * 0.5;
    const cy = (pose.neck.y + pose.hip.y) * 0.5;

    const explosive = isExplosiveCause(cause);
    const shotgun = cause === 'shotgun';
    const precision = headshot || isPrecisionCause(cause);
    const hitSign = nx >= 0 ? 1 : -1;

    // Weapon-scaled velocity inheritance, upward launch, tumble spin, and scatter
    const velInherit = explosive ? 0.45 : shotgun ? 0.58 : 0.74;
    const cappedForce = clamp(force, 220, explosive ? 2200 : 1550);
    const baseLift = explosive
      ? Math.max(430, cappedForce * 0.44)
      : shotgun
        ? Math.max(190, cappedForce * 0.23)
        : precision
          ? Math.max(85, cappedForce * 0.14)
          : Math.max(45, cappedForce * 0.08);
    const omega = explosive
      ? hitSign * (11.5 + Math.random() * 5.5)
      : shotgun
        ? hitSign * (7.2 + Math.random() * 3.0)
        : headshot
          ? hitSign * (6.8 + Math.random() * 2.4)
          : precision
            ? hitSign * (4.6 + Math.random() * 1.8)
            : hitSign * (2.2 + Math.random() * 1.4);
    const jitter = explosive ? 140 : shotgun ? 85 : 42;

    this.pts = new Array<Pt>(src.length);
    for (let i = 0; i < src.length; i++) {
      const p = src[i];

      // Hit-zone & weapon focus multiplier per joint
      let focus: number;
      if (explosive) {
        // Blast flings torso & fans extremities outward dramatically
        focus = i === J.neck || i === J.hip ? 1.0 : i === J.head ? 1.08 : 0.92 + (i % 2) * 0.16;
      } else if (headshot) {
        // Snappy backward head-whip & upper-torso snap while legs buckle underneath
        focus =
          i === J.head
            ? 2.15
            : i === J.neck
              ? 1.32
              : i === J.elbowF || i === J.elbowB || i === J.handF || i === J.handB
                ? 0.85
                : i === J.hip
                  ? 0.56
                  : 0.18;
      } else if (precision) {
        // High-caliber sniper/deagle/DMR upper-body snap
        focus =
          i === J.head
            ? 1.55
            : i === J.neck
              ? 1.35
              : i === J.hip
                ? 0.85
                : i === J.footL || i === J.footR
                  ? 0.28
                  : 0.82;
      } else if (shotgun) {
        // Heavy close-range torso knockback blowing target off their feet
        focus =
          i === J.neck || i === J.hip
            ? 1.42
            : i === J.head
              ? 1.22
              : i === J.footL || i === J.footR
                ? 0.68
                : 1.08;
      } else {
        // Grounded rifle/SMG/pistol stumble & momentum-following collapse
        focus =
          i === J.neck
            ? 1.02
            : i === J.head
              ? 0.95
              : i === J.hip
                ? 0.84
                : i === J.footL || i === J.footR
                  ? 0.2
                  : 0.68;
      }

      // Tangential velocity from angular tumble around center of mass
      const rx = p.x - cx;
      const ry = p.y - cy;
      const tanVx = -ry * omega;
      const tanVy = rx * omega;

      // Extra upward whip on headshots so the head snaps dramatically back/up
      const headWhipY = headshot && i === J.head ? -160 : 0;

      const ivx = vx * velInherit + nx * cappedForce * focus + tanVx + (Math.random() - 0.5) * jitter;
      const ivy = vy * velInherit + ny * cappedForce * focus - baseLift + headWhipY + tanVy + (Math.random() - 0.5) * jitter;

      // Clamp initial per-step displacement to guarantee zero first-frame floor/wall tunneling
      const stepX = clamp(ivx * DT_SUB, -MAX_JOINT_STEP, MAX_JOINT_STEP);
      const stepY = clamp(ivy * DT_SUB, -MAX_JOINT_STEP, MAX_JOINT_STEP);

      this.pts[i] = {
        x: p.x,
        y: p.y,
        px: p.x - stepX,
        py: p.y - stepY,
        invMass: INV_MASS[i],
      };
    }

    // Store natural rest lengths from the exact death pose (clamped to sane anatomical ranges)
    this.boneRest = new Array<number>(BONES.length);
    for (let i = 0; i < BONES.length; i++) {
      const a = src[BONES[i][0]];
      const b = src[BONES[i][1]];
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      this.boneRest[i] = Math.max(5.5, Math.sqrt(dx * dx + dy * dy));
    }

    const shDx = src[J.head].x - src[J.hip].x;
    const shDy = src[J.head].y - src[J.hip].y;
    const spineRest = Math.max(20, Math.sqrt(shDx * shDx + shDy * shDy));
    this.spineMin = spineRest * 0.82;
    this.spineMax = spineRest * 1.04;
    this.neckKneeMin = 15;

    const P = this.pts;
    this.shoulderScratch.x = P[J.neck].x + (P[J.hip].x - P[J.neck].x) * 0.14;
    this.shoulderScratch.y = P[J.neck].y + (P[J.hip].y - P[J.neck].y) * 0.14;
    this.renderPose = {
      head: P[J.head],
      neck: P[J.neck],
      hip: P[J.hip],
      shoulder: this.shoulderScratch,
      elbowF: P[J.elbowF],
      handF: P[J.handF],
      elbowB: P[J.elbowB],
      handB: P[J.handB],
      kneeL: P[J.kneeL],
      footL: P[J.footL],
      kneeR: P[J.kneeR],
      footR: P[J.footR],
      facing: this.facing,
      showGun: false,
      gun: P[J.neck],
      gunAngle: 0,
      weapon: 'knife',
      vx: 0,
      vy: 0,
      time: 0,
    };
  }

  get dead(): boolean {
    return this.life <= 0;
  }

  update(dt: number, solids: Solid[], lava: Rect, iterations = 6): void {
    this.life -= dt;
    this.time += dt;
    if (this.sleeping) return;

    const stepDt = clamp(dt, 1 / 240, 1 / 30);
    const g = 1880 * stepDt * stepDt;
    const P = this.pts;
    let maxMoveSq = 0;
    let anyInLava = false;

    for (let i = 0; i < P.length; i++) {
      const p = P[i];
      const inLava = p.y > lava.y && p.x > lava.x && p.x < lava.x + lava.w;
      if (inLava) {
        anyInLava = true;
        this.burning = Math.min(1, this.burning + stepDt * 0.85);
      }
      const damp = inLava ? 0.62 : 0.991;
      let vx = (p.x - p.px) * damp;
      let vy = (p.y - p.py) * damp;
      // Micro-velocity deadband eliminates subtle resting creep
      if (vx * vx + vy * vy < 0.0025) {
        vx = 0;
        vy = 0;
      }
      vx = clamp(vx, -MAX_JOINT_STEP, MAX_JOINT_STEP);
      vy = clamp(vy, -MAX_JOINT_STEP, MAX_JOINT_STEP);
      p.px = p.x;
      p.py = p.y;
      p.x += vx;
      p.y += vy + (inLava ? g * 0.06 : g);
    }

    const iters = Math.max(3, iterations);
    for (let it = 0; it < iters; it++) {
      // 1. Rigid structural bones (mass-weighted, scalar Math.sqrt)
      for (let i = 0; i < BONES.length; i++) {
        const a = P[BONES[i][0]];
        const b = P[BONES[i][1]];
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const dSq = dx * dx + dy * dy;
        const d = dSq > 1e-6 ? Math.sqrt(dSq) : 0.001;
        const err = (d - this.boneRest[i]) / d;
        const wSum = a.invMass + b.invMass;
        const wa = a.invMass / wSum;
        const wb = b.invMass / wSum;
        a.x += dx * err * wa;
        a.y += dy * err * wa;
        b.x -= dx * err * wb;
        b.y -= dy * err * wb;
      }

      // 2. Spine anti-fold & stretch clamp (head <-> hip)
      this.solveRangeConstraint(P[J.head], P[J.hip], this.spineMin, this.spineMax, 0.65);

      // 3. Soft knee-to-neck anti-fold & dual-foot separation so limbs settle cleanly
      this.solveMinConstraint(P[J.neck], P[J.kneeL], this.neckKneeMin, 0.32);
      this.solveMinConstraint(P[J.neck], P[J.kneeR], this.neckKneeMin, 0.32);
      this.solveMinConstraint(P[J.footL], P[J.footR], 4.5, 0.16);

      // 4. Solid floor/platform/wall collision with bounce on final pass
      const applyBounce = it === iters - 1;
      for (let i = 0; i < P.length; i++) {
        this.collide(P[i], solids, applyBounce);
      }
    }

    // Track resting motion to sleep settled ragdolls cleanly (zero CPU cost once settled)
    if (!anyInLava) {
      for (let i = 0; i < P.length; i++) {
        const p = P[i];
        const mx = p.x - p.px;
        const my = p.y - p.py;
        const mSq = mx * mx + my * my;
        if (mSq > maxMoveSq) maxMoveSq = mSq;
      }
      if (maxMoveSq < 0.04) {
        this.stillTimer += stepDt;
        if (this.stillTimer > 0.36) this.sleeping = true;
      } else {
        this.stillTimer = 0;
      }
    }
  }

  private solveRangeConstraint(a: Pt, b: Pt, minD: number, maxD: number, stiffness: number): void {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const dSq = dx * dx + dy * dy;
    const d = dSq > 1e-6 ? Math.sqrt(dSq) : 0.001;
    let target = d;
    if (d < minD) target = minD;
    else if (d > maxD) target = maxD;
    else return;
    const err = ((d - target) / d) * stiffness;
    const wSum = a.invMass + b.invMass;
    const wa = a.invMass / wSum;
    const wb = b.invMass / wSum;
    a.x += dx * err * wa;
    a.y += dy * err * wa;
    b.x -= dx * err * wb;
    b.y -= dy * err * wb;
  }

  private solveMinConstraint(a: Pt, b: Pt, minD: number, stiffness: number): void {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const dSq = dx * dx + dy * dy;
    if (dSq >= minD * minD) return;
    const d = dSq > 1e-6 ? Math.sqrt(dSq) : 0.001;
    const err = ((d - minD) / d) * stiffness;
    const wSum = a.invMass + b.invMass;
    const wa = a.invMass / wSum;
    const wb = b.invMass / wSum;
    a.x += dx * err * wa;
    a.y += dy * err * wa;
    b.x -= dx * err * wb;
    b.y -= dy * err * wb;
  }

  private collide(p: Pt, solids: Solid[], applyBounce: boolean): void {
    const r = 2.6;
    for (let i = 0; i < solids.length; i++) {
      const s = solids[i];
      if (p.x + r <= s.x || p.x - r >= s.x + s.w || p.y + r <= s.y || p.y - r >= s.y + s.h) continue;

      if (s.oneWay) {
        if (p.py + r <= s.y + 3.5) {
          const vx = p.x - p.px;
          const vy = p.y - p.py;
          p.y = s.y - r;
          if (applyBounce && vy > 3.2) {
            p.py = p.y + vy * 0.24;
          } else {
            p.py = p.y;
          }
          const fx = Math.abs(vx) < 0.14 ? 0 : vx * 0.7;
          p.px = p.x - fx;
        }
        continue;
      }

      const left = p.x + r - s.x;
      const right = s.x + s.w - (p.x - r);
      const top = p.y + r - s.y;
      const bottom = s.y + s.h - (p.y - r);
      const m = Math.min(left, right, top, bottom);
      const vx = p.x - p.px;
      const vy = p.y - p.py;

      if (m === top) {
        p.y = s.y - r;
        if (applyBounce && vy > 3.2) {
          p.py = p.y + vy * 0.24;
        } else {
          p.py = p.y;
        }
        const fx = Math.abs(vx) < 0.14 ? 0 : vx * 0.7;
        p.px = p.x - fx;
      } else if (m === bottom) {
        p.y = s.y + s.h + r;
        if (applyBounce && vy < -2.2) {
          p.py = p.y + vy * 0.2;
        } else {
          p.py = p.y;
        }
      } else if (m === left) {
        p.x = s.x - r;
        if (applyBounce && vx > 2.5) {
          p.px = p.x + vx * 0.34;
        } else {
          p.px = p.x;
        }
        p.py = p.y - vy * 0.82;
      } else {
        p.x = s.x + s.w + r;
        if (applyBounce && vx < -2.5) {
          p.px = p.x + vx * 0.34;
        } else {
          p.px = p.x;
        }
        p.py = p.y - vy * 0.82;
      }
    }
  }

  render(ctx: CanvasRenderingContext2D): void {
    const P = this.pts;
    const neck = P[J.neck];
    const hip = P[J.hip];
    this.shoulderScratch.x = neck.x + (hip.x - neck.x) * 0.14;
    this.shoulderScratch.y = neck.y + (hip.y - neck.y) * 0.14;

    const rp = this.renderPose;
    rp.vx = (neck.x - neck.px) * 60;
    rp.vy = (neck.y - neck.py) * 60;
    rp.time = this.time;

    const rl = this.renderLook;
    rl.alpha = Math.min(1, this.life / 1.2);
    rl.body =
      this.burning > 0
        ? `rgb(${Math.round(11 + this.burning * 50)},${Math.round(12 + this.burning * 14)},15)`
        : undefined;
    drawStickman(ctx, rp, rl);
  }
}
