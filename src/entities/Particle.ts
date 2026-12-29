import { pointInSolid, type Rect, type Solid } from '../core/Physics';
import { rand } from '../core/types';
import type { WeaponKind } from './Weapon';

export type PKind = 'spark' | 'blood' | 'shell' | 'smoke' | 'ember' | 'flash' | 'dust' | 'tracer' | 'text' | 'mote' | 'glow';

export interface Particle {
  kind: PKind;
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  max: number;
  size: number;
  color: string;
  rgbColor?: string;
  rot: number;
  vr: number;
  grav: number;
  drag: number;
  text?: string;
  x2?: number;
  y2?: number;
  big?: boolean;
  resting?: boolean;
}

interface Decal {
  x: number;
  y: number;
  life: number;
  max: number;
  blobs: { dx: number; dy: number; r: number }[];
}

const MAX_PARTICLES = 240;
const MAX_DECALS = 36;

/** Client-side visual effects: never affects simulation. Uses object pooling to avoid GC spikes. */
export class ParticleSystem {
  list: Particle[] = [];
  decals: Decal[] = [];
  private pool: Particle[] = [];
  private solids: Solid[];
  private glowSprites = new Map<string, HTMLCanvasElement>();

  constructor(solids: Solid[]) {
    this.solids = solids;
    // Pre-warm common dynamic glow sprites once at load
    this.getGlowSprite('255,190,90');
    this.getGlowSprite('255,200,120');
    this.getGlowSprite('255,120,40');
    this.getGlowSprite('255,50,65');
    this.getGlowSprite('56,189,248');
  }

  private getGlowSprite(rgb: string): HTMLCanvasElement {
    let spr = this.glowSprites.get(rgb);
    if (!spr) {
      spr = document.createElement('canvas');
      spr.width = 48;
      spr.height = 48;
      const gctx = spr.getContext('2d')!;
      const g = gctx.createRadialGradient(24, 24, 0, 24, 24, 24);
      g.addColorStop(0, `rgba(${rgb},0.48)`);
      g.addColorStop(0.45, `rgba(${rgb},0.18)`);
      g.addColorStop(1, `rgba(${rgb},0)`);
      gctx.fillStyle = g;
      gctx.fillRect(0, 0, 48, 48);
      this.glowSprites.set(rgb, spr);
    }
    return spr;
  }

  clear(): void {
    for (let i = 0; i < this.list.length; i++) {
      if (this.pool.length < MAX_PARTICLES) this.pool.push(this.list[i]);
    }
    this.list.length = 0;
    this.decals.length = 0;
  }

  add(p: Partial<Particle> & { kind: PKind; x: number; y: number }): Particle {
    const life = p.life ?? 1;
    const color = p.color ?? '#fff';
    const part: Particle = this.pool.pop() ?? ({} as Particle);
    part.kind = p.kind;
    part.x = p.x;
    part.y = p.y;
    part.vx = p.vx ?? 0;
    part.vy = p.vy ?? 0;
    part.life = life;
    part.max = life;
    part.size = p.size ?? 2;
    part.color = color;
    part.rgbColor = p.kind === 'smoke' || p.kind === 'tracer' ? `rgb(${color})` : undefined;
    part.rot = p.rot ?? 0;
    part.vr = p.vr ?? 0;
    part.grav = p.grav ?? 0;
    part.drag = p.drag ?? 0;
    part.text = p.text;
    part.x2 = p.x2;
    part.y2 = p.y2;
    part.big = p.big;
    part.resting = false;

    if (this.list.length >= MAX_PARTICLES) {
      const evicted = this.list[0];
      if (this.pool.length < MAX_PARTICLES) this.pool.push(evicted);
      this.list[0] = part;
      return part;
    }
    this.list.push(part);
    return part;
  }

  muzzle(x: number, y: number, angle: number, kind: WeaponKind): void {
    if (kind === 'flamer') {
      this.flameStream(x, y, angle);
      return;
    }
    const big = kind === 'shotgun' || kind === 'sniper' || kind === 'launcher';
    this.add({ kind: 'flash', x, y, rot: angle, life: big ? 0.07 : 0.05, size: big ? 1.6 : kind === 'pistol' ? 0.85 : 1.1 });
    this.add({ kind: 'glow', x, y, life: 0.08, size: big ? 90 : 60, color: '255,190,90' });
    const n = big ? 4 : 2;
    for (let i = 0; i < n; i++) {
      this.add({
        kind: 'smoke',
        x,
        y,
        vx: Math.cos(angle) * rand(30, 90) + rand(-15, 15),
        vy: Math.sin(angle) * rand(30, 90) - rand(10, 30),
        life: rand(0.4, 0.8),
        size: rand(4, 7),
        drag: 2,
        color: '200,200,205',
      });
    }
    if (big) {
      for (let i = 0; i < 5; i++) {
        const a = angle + rand(-0.35, 0.35);
        const sp = rand(300, 700);
        this.add({ kind: 'spark', x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, life: rand(0.05, 0.12), size: 1.4, color: '#ffd27a' });
      }
    }
  }

  shell(x: number, y: number, facing: number, kind: WeaponKind): void {
    if (kind === 'knife' || kind === 'flamer' || kind === 'launcher') return;
    const shotgun = kind === 'shotgun';
    this.add({
      kind: 'shell',
      x,
      y,
      vx: -facing * rand(60, 160),
      vy: -rand(180, 320),
      life: 2.2,
      size: shotgun ? 3.2 : 2.2,
      color: shotgun ? '#d4372c' : '#e0b04a',
      rot: rand(0, 6),
      vr: rand(-25, 25),
      grav: 1500,
    });
  }

  impact(x: number, y: number, nx: number, ny: number): void {
    const base = Math.atan2(ny, nx);
    for (let i = 0; i < 7; i++) {
      const a = base + rand(-1.1, 1.1);
      const sp = rand(180, 520);
      this.add({
        kind: 'spark',
        x,
        y,
        vx: Math.cos(a) * sp,
        vy: Math.sin(a) * sp,
        life: rand(0.08, 0.22),
        size: rand(1, 1.8),
        color: Math.random() < 0.5 ? '#fff3c4' : '#ffb347',
        grav: 900,
      });
    }
    this.add({ kind: 'glow', x, y, life: 0.06, size: 26, color: '255,200,120' });
    for (let i = 0; i < 2; i++) {
      this.add({
        kind: 'smoke',
        x: x + nx * 3,
        y: y + ny * 3,
        vx: nx * rand(20, 60) + rand(-20, 20),
        vy: ny * rand(20, 60) - rand(5, 25),
        life: rand(0.35, 0.7),
        size: rand(3, 6),
        drag: 2.5,
        color: '170,165,160',
      });
    }
  }

  blood(x: number, y: number, dx: number, dy: number, amount: number): void {
    const base = Math.atan2(dy, dx);
    for (let i = 0; i < amount; i++) {
      const a = base + rand(-0.6, 0.6);
      const sp = rand(90, 420);
      this.add({
        kind: 'blood',
        x,
        y,
        vx: Math.cos(a) * sp,
        vy: Math.sin(a) * sp - rand(0, 80),
        life: rand(0.5, 1.1),
        size: rand(1.4, 3),
        color: Math.random() < 0.6 ? '#d4141f' : '#ff2b38',
        grav: 1300,
        drag: 0.6,
      });
    }
    // small mist puff
    for (let i = 0; i < 3; i++) {
      this.add({
        kind: 'smoke',
        x,
        y,
        vx: dx * rand(20, 60),
        vy: dy * rand(20, 60),
        life: rand(0.2, 0.35),
        size: rand(3, 5),
        drag: 3,
        color: '200,20,30',
      });
    }
  }

  /** High-impact headshot arterial splatter burst, crimson mist, and crisp spark flash. */
  headshotBurst(x: number, y: number, dx: number, dy: number, lethal: boolean): void {
    const base = Math.atan2(dy, dx);
    const count = lethal ? 36 : 26;
    for (let i = 0; i < count; i++) {
      const omni = i % 4 === 0;
      const a = omni ? rand(0, Math.PI * 2) : base + rand(-0.78, 0.78);
      const sp = omni ? rand(120, 320) : rand(160, 580);
      this.add({
        kind: 'blood',
        x: x + rand(-2, 2),
        y: y + rand(-2, 2),
        vx: Math.cos(a) * sp,
        vy: Math.sin(a) * sp - rand(25, 130),
        life: rand(0.65, 1.35),
        size: rand(1.8, 3.8),
        color: i % 3 === 0 ? '#ff1e32' : i % 3 === 1 ? '#c80e1b' : '#ff4d5a',
        grav: 1320,
        drag: 0.52,
      });
    }
    for (let i = 0; i < 6; i++) {
      const a = base + rand(-1.3, 1.3);
      const sp = rand(240, 540);
      this.add({
        kind: 'spark',
        x,
        y,
        vx: Math.cos(a) * sp,
        vy: Math.sin(a) * sp,
        life: rand(0.08, 0.19),
        size: rand(1.4, 2.2),
        color: i % 2 === 0 ? '#ffd166' : '#ff4d5a',
        grav: 600,
      });
    }
    this.add({ kind: 'glow', x, y, life: 0.12, size: lethal ? 58 : 44, color: '255,50,65' });
    for (let i = 0; i < 5; i++) {
      this.add({
        kind: 'smoke',
        x,
        y,
        vx: dx * rand(30, 110) + rand(-35, 35),
        vy: dy * rand(30, 110) - rand(15, 55),
        life: rand(0.28, 0.5),
        size: rand(4.5, 8),
        drag: 2.8,
        color: '215,18,32',
      });
    }
  }

  /** Crisp cobalt/cyan energy sparks when a Blue Shield absorbs incoming fire. */
  shieldHit(x: number, y: number, dx: number, dy: number): void {
    const base = Math.atan2(dy, dx);
    for (let i = 0; i < 9; i++) {
      const a = base + Math.PI + rand(-1.2, 1.2);
      const sp = rand(150, 420);
      this.add({
        kind: 'spark',
        x,
        y,
        vx: Math.cos(a) * sp,
        vy: Math.sin(a) * sp,
        life: rand(0.09, 0.22),
        size: rand(1.3, 2.1),
        color: i % 2 === 0 ? '#38bdf8' : '#e0f2fe',
        grav: 450,
      });
    }
    this.add({ kind: 'glow', x, y, life: 0.09, size: 38, color: '56,189,248' });
  }

  /** Initial burst of expanding smoke puffs when a Smoke Grenade canister pops. */
  smokePop(x: number, y: number): void {
    for (let i = 0; i < 10; i++) {
      const a = rand(0, Math.PI * 2);
      const sp = rand(40, 165);
      this.add({
        kind: 'smoke',
        x: x + rand(-8, 8),
        y: y + rand(-8, 8),
        vx: Math.cos(a) * sp,
        vy: Math.sin(a) * sp - rand(10, 40),
        life: rand(0.6, 1.2),
        size: rand(10, 18),
        drag: 2.4,
        color: '195,205,216',
      });
    }
  }

  dust(x: number, y: number, n: number, dir = 0): void {
    for (let i = 0; i < n; i++) {
      this.add({
        kind: 'smoke',
        x: x + rand(-6, 6),
        y: y - 2,
        vx: dir * rand(25, 90) + rand(-45, 45),
        vy: -rand(10, 50),
        life: rand(0.32, 0.55),
        size: rand(3, 5.5),
        drag: 3,
        color: '165,160,155',
      });
    }
  }

  /** Crisp puff of dust + subtle boot sparks kicked off a vertical wall on wall-jump / wall-detach. */
  wallDust(x: number, y: number, awayDir: number, strong: boolean): void {
    const n = strong ? 6 : 3;
    for (let i = 0; i < n; i++) {
      this.add({
        kind: 'smoke',
        x: x + rand(-2, 2),
        y: y + rand(-10, 6),
        vx: awayDir * rand(strong ? 70 : 25, strong ? 155 : 70),
        vy: rand(-55, 30),
        life: rand(0.28, 0.5),
        size: rand(2.8, strong ? 5.2 : 4),
        drag: 3.6,
        color: '185,180,172',
      });
    }
    if (strong) {
      for (let i = 0; i < 4; i++) {
        this.add({
          kind: 'spark',
          x,
          y: y + rand(-4, 4),
          vx: awayDir * rand(110, 240),
          vy: rand(-90, 40),
          life: rand(0.09, 0.18),
          size: 1.3,
          color: '#ffd996',
          grav: 700,
        });
      }
    }
  }

  text(x: number, y: number, str: string, color: string, big = false): void {
    this.add({ kind: 'text', x, y, vy: -45, life: big ? 1.4 : 1.0, text: str, color, big, drag: 1.5 });
  }

  tracer(x0: number, y0: number, x1: number, y1: number, heavy: boolean): void {
    this.add({ kind: 'tracer', x: x0, y: y0, x2: x1, y2: y1, life: heavy ? 0.14 : 0.07, size: heavy ? 2.2 : 1.3, color: heavy ? '255,240,200' : '255,215,140' });
  }

  /** Wood splinters & dust when a breakable crate shatters. */
  woodSplinters(x: number, y: number): void {
    for (let i = 0; i < 14; i++) {
      const a = rand(0, Math.PI * 2);
      const sp = rand(90, 340);
      this.add({
        kind: 'shell',
        x: x + rand(-12, 12),
        y: y + rand(-12, 12),
        vx: Math.cos(a) * sp,
        vy: Math.sin(a) * sp - rand(60, 140),
        life: rand(0.55, 1.1),
        size: rand(2.4, 4.4),
        color: Math.random() < 0.5 ? '#b37d42' : '#7b4f23',
        rot: rand(0, 6),
        vr: rand(-18, 18),
        grav: 1200,
      });
    }
    this.dust(x, y + 10, 5);
  }

  /** Blue steel shards & cyan sparks when an airdrop supply crate shatters. */
  blueCrateShatter(x: number, y: number): void {
    this.add({ kind: 'glow', x, y, life: 0.14, size: 70, color: '56,189,248' });
    for (let i = 0; i < 16; i++) {
      const a = rand(0, Math.PI * 2);
      const sp = rand(110, 380);
      this.add({
        kind: 'shell',
        x: x + rand(-14, 14),
        y: y + rand(-12, 12),
        vx: Math.cos(a) * sp,
        vy: Math.sin(a) * sp - rand(70, 160),
        life: rand(0.55, 1.05),
        size: rand(2.6, 4.6),
        color: i % 3 === 0 ? '#93c5fd' : i % 2 === 0 ? '#2563eb' : '#1e3a8a',
        rot: rand(0, 6),
        vr: rand(-20, 20),
        grav: 1250,
      });
    }
    this.dust(x, y + 8, 5);
  }

  /** Bright rubber shreds + air puff when an airdrop balloon is popped. */
  balloonPop(x: number, y: number): void {
    for (let i = 0; i < 12; i++) {
      const a = rand(0, Math.PI * 2);
      const sp = rand(80, 290);
      this.add({
        kind: 'spark',
        x: x + rand(-8, 8),
        y: y + rand(-8, 8),
        vx: Math.cos(a) * sp,
        vy: Math.sin(a) * sp - rand(20, 80),
        life: rand(0.18, 0.42),
        size: rand(2.0, 3.6),
        color: i % 3 === 0 ? '#f8fafc' : '#ef4444',
        grav: 520,
      });
    }
    for (let i = 0; i < 4; i++) {
      this.add({
        kind: 'smoke',
        x: x + rand(-8, 8),
        y: y + rand(-8, 8),
        vx: rand(-55, 55),
        vy: rand(-55, 35),
        life: rand(0.24, 0.44),
        size: rand(6, 11),
        drag: 3.2,
        color: '235,240,248',
      });
    }
  }

  /** Mid-to-long range pressurized flame cone puffs aligned to the Flamethrower's 540 px reach. */
  flameStream(x: number, y: number, angle: number): void {
    this.add({ kind: 'glow', x, y, life: 0.08, size: 70, color: '255,120,40' });
    for (let i = 0; i < 4; i++) {
      const a = angle + rand(-0.24, 0.24);
      const sp = rand(980, 1420);
      this.add({
        kind: 'ember',
        x,
        y,
        vx: Math.cos(a) * sp,
        vy: Math.sin(a) * sp - rand(10, 44),
        life: rand(0.4, 0.56),
        size: rand(4.4, 9.2),
        color: i === 0 ? '#fef08a' : i <= 2 ? '#fb923c' : '#ef4444',
        grav: -165,
        drag: 0.9,
      });
    }
    if (Math.random() < 0.5) {
      this.add({
        kind: 'smoke',
        x: x + Math.cos(angle) * 26,
        y: y + Math.sin(angle) * 26,
        vx: Math.cos(angle) * rand(210, 360),
        vy: Math.sin(angle) * rand(210, 360) - 48,
        life: rand(0.34, 0.56),
        size: rand(6, 12),
        drag: 1.9,
        color: '120,115,110',
      });
    }
  }

  /** Crisp rocket exhaust smoke puff + bright orange ember tail. */
  rocketTrail(x: number, y: number, vx: number, vy: number): void {
    const sp = Math.hypot(vx, vy) || 1;
    const bx = -vx / sp;
    const by = -vy / sp;
    this.add({
      kind: 'smoke',
      x,
      y,
      vx: bx * rand(30, 80) + rand(-18, 18),
      vy: by * rand(30, 80) + rand(-18, 18),
      life: rand(0.32, 0.58),
      size: rand(5, 9),
      drag: 2.8,
      color: '210,214,222',
    });
    this.add({
      kind: 'ember',
      x,
      y,
      vx: bx * rand(70, 140) + rand(-22, 22),
      vy: by * rand(70, 140) + rand(-22, 22),
      life: rand(0.08, 0.16),
      size: rand(2.2, 3.8),
      color: Math.random() < 0.5 ? '#fde047' : '#f97316',
    });
  }

  /** Lightweight jetpack exhaust sparks + puff. */
  jetpackExhaust(x: number, y: number): void {
    this.add({
      kind: 'ember',
      x: x + rand(-3, 3),
      y,
      vx: rand(-35, 35),
      vy: rand(120, 240),
      life: rand(0.12, 0.24),
      size: rand(2, 3.2),
      color: Math.random() < 0.5 ? '#ffae42' : '#22d3ee',
      grav: 180,
    });
    this.add({
      kind: 'smoke',
      x: x + rand(-3, 3),
      y: y + 4,
      vx: rand(-20, 20),
      vy: rand(50, 110),
      life: rand(0.22, 0.36),
      size: rand(3, 5),
      drag: 2.5,
      color: '190,195,205',
    });
  }

  /** Grenade blast sparks, smoke, and cached glow sprite. */
  explosion(x: number, y: number): void {
    this.add({ kind: 'glow', x, y, life: 0.22, size: 120, color: '255,120,40' });
    for (let i = 0; i < 18; i++) {
      const a = rand(0, Math.PI * 2);
      const sp = rand(180, 560);
      this.add({
        kind: 'spark',
        x,
        y,
        vx: Math.cos(a) * sp,
        vy: Math.sin(a) * sp,
        life: rand(0.18, 0.42),
        size: rand(1.4, 2.6),
        color: Math.random() < 0.5 ? '#ffe082' : '#ff7034',
        grav: 850,
      });
    }
    for (let i = 0; i < 7; i++) {
      this.add({
        kind: 'smoke',
        x: x + rand(-12, 12),
        y: y + rand(-12, 12),
        vx: rand(-90, 90),
        vy: rand(-120, 40),
        life: rand(0.45, 0.9),
        size: rand(8, 16),
        drag: 2.2,
        color: '110,105,100',
      });
    }
  }

  lavaSplash(x: number, y: number): void {
    for (let i = 0; i < 26; i++) {
      const a = -Math.PI / 2 + rand(-0.9, 0.9);
      const sp = rand(150, 520);
      this.add({
        kind: 'ember',
        x: x + rand(-10, 10),
        y,
        vx: Math.cos(a) * sp,
        vy: Math.sin(a) * sp,
        life: rand(0.6, 1.3),
        size: rand(1.5, 3.5),
        color: Math.random() < 0.5 ? '#ffcf5a' : '#ff6a1f',
        grav: 1100,
      });
    }
    this.add({ kind: 'glow', x, y, life: 0.5, size: 160, color: '255,120,40' });
    for (let i = 0; i < 6; i++) {
      this.add({ kind: 'smoke', x: x + rand(-15, 15), y: y - 5, vx: rand(-30, 30), vy: -rand(40, 110), life: rand(0.8, 1.6), size: rand(6, 12), drag: 1, color: '90,80,75' });
    }
  }

  lavaAmbient(lava: Rect, dt: number): void {
    if (Math.random() < dt * 7) {
      this.add({
        kind: 'ember',
        x: rand(lava.x, lava.x + lava.w),
        y: lava.y + rand(0, 8),
        vx: rand(-20, 20),
        vy: -rand(40, 140),
        life: rand(1.0, 2.4),
        size: rand(1, 2.2),
        color: Math.random() < 0.5 ? '#ffb347' : '#ff7a2a',
        grav: -10,
        drag: 0.2,
      });
    }
  }

  motes(view: Rect, dt: number): void {
    if (Math.random() < dt * 2.5) {
      this.add({
        kind: 'mote',
        x: rand(view.x, view.x + view.w),
        y: rand(view.y, view.y + view.h),
        vx: rand(-8, 8),
        vy: rand(-6, 4),
        life: rand(3, 6),
        size: rand(0.6, 1.4),
        color: '255,235,200',
      });
    }
  }

  private addDecal(x: number, y: number): void {
    // merge into a nearby decal to keep counts low
    for (const d of this.decals) {
      if (Math.abs(d.x - x) < 10 && Math.abs(d.y - y) < 10 && d.blobs.length < 14) {
        d.blobs.push({ dx: x - d.x, dy: y - d.y, r: rand(1.2, 3) });
        d.life = d.max;
        return;
      }
    }
    if (this.decals.length >= MAX_DECALS) {
      this.decals[0] = this.decals[this.decals.length - 1];
      this.decals.pop();
    }
    const blobs = [];
    const n = 2 + Math.floor(Math.random() * 3);
    for (let i = 0; i < n; i++) blobs.push({ dx: rand(-3, 3), dy: rand(-2, 2), r: rand(1.2, 3.4) });
    this.decals.push({ x, y, life: 9, max: 9, blobs });
  }

  update(dt: number): void {
    const solids = this.solids;
    let w = 0;
    for (let i = 0; i < this.list.length; i++) {
      const p = this.list[i];
      p.life -= dt;
      if (p.life <= 0) {
        if (this.pool.length < MAX_PARTICLES) this.pool.push(p);
        continue;
      }
      if (p.drag) {
        const k = Math.max(0, 1 - p.drag * dt);
        p.vx *= k;
        p.vy *= k;
      }
      p.vy += p.grav * dt;
      if (p.kind === 'shell') {
        if (!p.resting) {
          const nx = p.x + p.vx * dt;
          const ny = p.y + p.vy * dt;
          if (pointInSolid(solids, p.x, ny)) {
            if (p.vy > 0 && Math.abs(p.vy) < 90) {
              p.vy = 0;
              p.vx *= 0.5;
              if (Math.abs(p.vx) < 10) p.resting = true;
            } else p.vy = -p.vy * 0.42;
            p.vx *= 0.7;
            p.vr *= 0.6;
          } else p.y = ny;
          if (pointInSolid(solids, nx, p.y)) p.vx = -p.vx * 0.5;
          else p.x += p.vx * dt;
          p.rot += p.vr * dt;
        }
      } else if (p.kind === 'blood') {
        const nx = p.x + p.vx * dt;
        const ny = p.y + p.vy * dt;
        if (pointInSolid(solids, nx, ny)) {
          this.addDecal(nx, ny);
          if (this.pool.length < MAX_PARTICLES) this.pool.push(p);
          continue;
        }
        p.x = nx;
        p.y = ny;
      } else {
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.rot += p.vr * dt;
      }
      this.list[w++] = p;
    }
    this.list.length = w;

    let d = 0;
    for (let i = 0; i < this.decals.length; i++) {
      const dc = this.decals[i];
      dc.life -= dt;
      if (dc.life > 0) this.decals[d++] = dc;
    }
    this.decals.length = d;
  }

  renderDecals(ctx: CanvasRenderingContext2D, vl = -1e9, vt = -1e9, vr = 1e9, vb = 1e9): void {
    ctx.fillStyle = '#8f0d17';
    for (const d of this.decals) {
      if (d.x < vl || d.x > vr || d.y < vt || d.y > vb) continue;
      ctx.globalAlpha = Math.min(1, d.life / 2) * 0.85;
      ctx.beginPath();
      for (const b of d.blobs) {
        ctx.moveTo(d.x + b.dx + b.r, d.y + b.dy);
        ctx.arc(d.x + b.dx, d.y + b.dy, b.r, 0, Math.PI * 2);
      }
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }

  /** Normal-blended particles (smoke, blood, shells) with zero per-frame string allocations & viewport culling. */
  render(ctx: CanvasRenderingContext2D, vl = -1e9, vt = -1e9, vr = 1e9, vb = 1e9): void {
    for (let i = 0; i < this.list.length; i++) {
      const p = this.list[i];
      if (p.x < vl || p.x > vr || p.y < vt || p.y > vb) continue;
      const t = p.life / p.max;
      switch (p.kind) {
        case 'smoke': {
          const r = p.size * (1 + (1 - t) * 2.2);
          ctx.globalAlpha = 0.22 * t;
          ctx.fillStyle = p.rgbColor ?? '#c8c8cd';
          ctx.beginPath();
          ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
          ctx.fill();
          break;
        }
        case 'blood':
          ctx.globalAlpha = 1;
          ctx.fillStyle = p.color;
          ctx.fillRect(p.x - p.size * 0.5, p.y - p.size * 0.5, p.size, p.size);
          break;
        case 'shell':
          ctx.save();
          ctx.globalAlpha = Math.min(1, p.life * 2);
          ctx.translate(p.x, p.y);
          ctx.rotate(p.rot);
          ctx.fillStyle = p.color;
          ctx.fillRect(-p.size, -p.size * 0.4, p.size * 2, p.size * 0.8);
          ctx.restore();
          break;
      }
    }
    ctx.globalAlpha = 1;
  }

  /** Bright FX (sparks, flashes, tracers, embers, cached glow sprites) — zero composite-op switches. */
  renderGlow(ctx: CanvasRenderingContext2D, vl = -1e9, vt = -1e9, vr = 1e9, vb = 1e9): void {
    ctx.save();
    ctx.lineCap = 'round';
    for (let i = 0; i < this.list.length; i++) {
      const p = this.list[i];
      if (p.kind !== 'tracer' && (p.x < vl || p.x > vr || p.y < vt || p.y > vb)) continue;
      const t = p.life / p.max;
      switch (p.kind) {
        case 'spark':
          ctx.strokeStyle = p.color;
          ctx.globalAlpha = t;
          ctx.lineWidth = p.size;
          ctx.beginPath();
          ctx.moveTo(p.x, p.y);
          ctx.lineTo(p.x - p.vx * 0.018, p.y - p.vy * 0.018);
          ctx.stroke();
          break;
        case 'ember':
          ctx.globalAlpha = Math.min(1, t * 1.4);
          ctx.fillStyle = p.color;
          ctx.fillRect(p.x - p.size * 0.5, p.y - p.size * 0.5, p.size, p.size);
          break;
        case 'mote': {
          const a = Math.sin(t * Math.PI) * 0.3;
          ctx.globalAlpha = a;
          ctx.fillStyle = '#ffebc8';
          ctx.fillRect(p.x, p.y, p.size, p.size);
          break;
        }
        case 'tracer': {
          const mx = (p.x + p.x2!) * 0.5;
          const my = (p.y + p.y2!) * 0.5;
          ctx.strokeStyle = p.rgbColor ?? '#ffd78c';
          ctx.lineWidth = p.size;
          ctx.globalAlpha = t * 0.38;
          ctx.beginPath();
          ctx.moveTo(p.x, p.y);
          ctx.lineTo(mx, my);
          ctx.stroke();
          ctx.globalAlpha = t * 0.92;
          ctx.beginPath();
          ctx.moveTo(mx, my);
          ctx.lineTo(p.x2!, p.y2!);
          ctx.stroke();
          break;
        }
        case 'glow': {
          ctx.globalAlpha = t;
          const spr = this.getGlowSprite(p.color);
          ctx.drawImage(spr, p.x - p.size, p.y - p.size, p.size * 2, p.size * 2);
          break;
        }
        case 'flash': {
          ctx.globalAlpha = 1;
          ctx.save();
          ctx.translate(p.x, p.y);
          ctx.rotate(p.rot);
          const s = p.size * (0.75 + Math.random() * 0.45);
          ctx.fillStyle = '#fff6d8';
          ctx.beginPath();
          ctx.moveTo(-1, 0);
          ctx.lineTo(6 * s, -4 * s);
          ctx.lineTo(22 * s, 0);
          ctx.lineTo(6 * s, 4 * s);
          ctx.closePath();
          ctx.fill();
          ctx.fillStyle = '#ffb030';
          ctx.beginPath();
          ctx.moveTo(2, 0);
          ctx.lineTo(9 * s, -7 * s);
          ctx.lineTo(14 * s, 0);
          ctx.lineTo(9 * s, 7 * s);
          ctx.closePath();
          ctx.fill();
          ctx.restore();
          break;
        }
      }
    }
    ctx.restore();
  }

  renderText(ctx: CanvasRenderingContext2D): void {
    ctx.save();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineWidth = 3;
    ctx.strokeStyle = 'rgba(10,8,6,0.85)';
    for (const p of this.list) {
      if (p.kind !== 'text') continue;
      const t = p.life / p.max;
      const age = p.max - p.life;
      const pop = age < 0.12 ? 0.65 + (age / 0.12) * 0.5 : 1.15 - Math.min(0.15, (age - 0.12) * 0.6);
      ctx.save();
      ctx.globalAlpha = Math.min(1, t * 2.5);
      ctx.translate(p.x, p.y);
      ctx.scale(pop, pop);
      ctx.font = p.big ? '700 17px Rajdhani, "Arial Narrow", sans-serif' : '700 13px Rajdhani, "Arial Narrow", sans-serif';
      ctx.strokeText(p.text!, 0, 0);
      ctx.fillStyle = p.color;
      ctx.fillText(p.text!, 0, 0);
      ctx.restore();
    }
    ctx.restore();
  }
}
