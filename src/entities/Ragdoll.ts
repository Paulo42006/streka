import type { Rect, Solid } from '../core/Physics';
import type { Vec2 } from '../core/types';
import { drawStickman, type Look, type Pose } from './Stickman';

interface Pt {
  x: number;
  y: number;
  px: number;
  py: number;
}

// joint order
const J = { head: 0, neck: 1, hip: 2, elbowF: 3, handF: 4, elbowB: 5, handB: 6, kneeL: 7, footL: 8, kneeR: 9, footR: 10 };
const LINKS: [number, number][] = [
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
  [J.head, J.hip], // spine stiffener
];

const DT_SUB = 1 / 60;

/** Verlet ragdoll spawned on death, inheriting the killing blow's momentum. */
export class Ragdoll {
  pts: Pt[];
  rest: number[];
  life = 6;
  look: Look;
  facing: number;
  burning = 0;
  private time = 0;

  constructor(pose: Pose, look: Look, vx: number, vy: number, dirX: number, dirY: number, force: number, headshot: boolean) {
    this.look = { ...look, flash: 0 };
    this.facing = pose.facing;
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
    this.pts = src.map((p, i) => {
      // body velocity plus impulse, stronger on the hit area
      const focus = headshot ? (i === J.head ? 1.6 : i === J.neck ? 1.1 : 0.55) : i === J.neck || i === J.hip ? 1.2 : 0.75;
      const ivx = vx * 0.6 + dirX * force * focus + (Math.random() - 0.5) * 60;
      const ivy = vy * 0.6 + dirY * force * focus - force * 0.18 + (Math.random() - 0.5) * 60;
      return { x: p.x, y: p.y, px: p.x - ivx * DT_SUB, py: p.y - ivy * DT_SUB };
    });
    this.rest = LINKS.map(([a, b]) => Math.max(4, Math.hypot(src[a].x - src[b].x, src[a].y - src[b].y)));
  }

  get dead(): boolean {
    return this.life <= 0;
  }

  update(dt: number, solids: Solid[], lava: Rect): void {
    this.life -= dt;
    this.time += dt;
    const g = 1900 * dt * dt;
    for (const p of this.pts) {
      const inLava = p.y > lava.y && p.x > lava.x && p.x < lava.x + lava.w;
      const damp = inLava ? 0.6 : 0.993;
      const vx = (p.x - p.px) * damp;
      const vy = (p.y - p.py) * damp;
      p.px = p.x;
      p.py = p.y;
      p.x += vx;
      p.y += vy + (inLava ? g * 0.05 : g);
      if (inLava) this.burning = Math.min(1, this.burning + dt * 0.8);
    }
    for (let it = 0; it < 5; it++) {
      for (let i = 0; i < LINKS.length; i++) {
        const [ai, bi] = LINKS[i];
        const a = this.pts[ai];
        const b = this.pts[bi];
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const d = Math.hypot(dx, dy) || 0.001;
        const diff = ((d - this.rest[i]) / d) * 0.5;
        a.x += dx * diff;
        a.y += dy * diff;
        b.x -= dx * diff;
        b.y -= dy * diff;
      }
      for (const p of this.pts) this.collide(p, solids);
    }
  }

  private collide(p: Pt, solids: Solid[]): void {
    const r = 2.5;
    for (const s of solids) {
      if (p.x + r <= s.x || p.x - r >= s.x + s.w || p.y + r <= s.y || p.y - r >= s.y + s.h) continue;
      if (s.oneWay) {
        if (p.py + r <= s.y + 1) {
          p.y = s.y - r;
          p.px = p.x - (p.x - p.px) * 0.6; // friction
        }
        continue;
      }
      const left = p.x + r - s.x;
      const right = s.x + s.w - (p.x - r);
      const top = p.y + r - s.y;
      const bottom = s.y + s.h - (p.y - r);
      const m = Math.min(left, right, top, bottom);
      if (m === top) {
        p.y = s.y - r;
        p.px = p.x - (p.x - p.px) * 0.6;
      } else if (m === bottom) p.y = s.y + s.h + r;
      else if (m === left) p.x = s.x - r;
      else p.x = s.x + s.w + r;
    }
  }

  render(ctx: CanvasRenderingContext2D): void {
    const P = this.pts;
    const neck = { x: P[J.neck].x, y: P[J.neck].y };
    const hip = { x: P[J.hip].x, y: P[J.hip].y };
    const pose: Pose = {
      head: P[J.head],
      neck,
      hip,
      shoulder: { x: neck.x + (hip.x - neck.x) * 0.12, y: neck.y + (hip.y - neck.y) * 0.12 },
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
      gun: neck,
      gunAngle: 0,
      weapon: 'knife',
      vx: 0,
      time: this.time,
    };
    const alpha = Math.min(1, this.life / 1.2);
    const body = this.burning > 0 ? `rgb(${Math.round(11 + this.burning * 50)},${Math.round(12 + this.burning * 14)},${15})` : undefined;
    drawStickman(ctx, pose, { ...this.look, alpha, body });
  }
}
