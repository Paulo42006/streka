import type { PerfBudget } from '../core/PerfGovernor';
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

const MAX_PARTICLES_HARD = 240;
const MAX_BLOOD_DECALS = 42;
const MAX_SCORCH_DECALS = 14;
const BLOOD_DECAL_LIFE = 14;
const SCORCH_DECAL_LIFE = 12;

interface BloodBlob {
  x: number;
  y: number;
  r: number;
}

interface BloodDecal {
  x: number;
  y: number;
  life: number;
  count: number;
  b0: BloodBlob;
  b1: BloodBlob;
  b2: BloodBlob;
}

interface ScorchDecal {
  x: number;
  y: number;
  rx: number;
  ry: number;
  life: number;
}

/**
 * Client-side visual effects: never affects simulation.
 * - Uses object pooling to avoid GC spikes during heavy firefights.
 * - Uses zero-GC capped ring buffers for blood/scorch decals batched into single
 *   ctx.fill() calls (avoids 13 MB offscreen decal texture upload/compositing penalties on iGPUs).
 * - Respects live PerfGovernor visual budgets (caps, spawn rate, glow/ambient toggles).
 */
export class ParticleSystem {
  list: Particle[] = [];
  private pool: Particle[] = [];
  private solids: Solid[];
  private glowSprites = new Map<string, HTMLCanvasElement>();
  private scorchSprite: HTMLCanvasElement | null = null;

  // Zero-GC capped ring buffers for persistent blood splatters & explosion scorches
  private bloodRing: BloodDecal[] = [];
  private bloodCount = 0;
  private bloodWrite = 0;
  private scorchRing: ScorchDecal[] = [];
  private scorchCount = 0;
  private scorchWrite = 0;

  // Live PerfGovernor budgets (default = BALANCED/FULL)
  private maxParticles = MAX_PARTICLES_HARD;
  private spawnRate = 1.0;
  private enableGlow = true;
  private ambientRate = 1.0;
  private maxBloodDecals = MAX_BLOOD_DECALS;
  private maxScorchDecals = MAX_SCORCH_DECALS;

  constructor(solids: Solid[], _mapW = 2400, _mapH = 1350) {
    this.solids = solids;
    // Pre-allocate ring buffers once (zero heap allocations on hits/explosions)
    for (let i = 0; i < MAX_BLOOD_DECALS; i++) {
      this.bloodRing.push({
        x: 0,
        y: 0,
        life: 0,
        count: 0,
        b0: { x: 0, y: 0, r: 2 },
        b1: { x: 0, y: 0, r: 2 },
        b2: { x: 0, y: 0, r: 2 },
      });
    }
    for (let i = 0; i < MAX_SCORCH_DECALS; i++) {
      this.scorchRing.push({ x: 0, y: 0, rx: 0, ry: 0, life: 0 });
    }
    // Pre-warm common dynamic glow sprites once at load
    this.getGlowSprite('255,190,90');
    this.getGlowSprite('255,200,120');
    this.getGlowSprite('255,120,40');
    this.getGlowSprite('255,50,65');
    this.getGlowSprite('56,189,248');
  }

  /** Applies live user GraphicsSettings budgets without disrupting active gameplay. */
  applyBudget(b: PerfBudget): void {
    this.maxParticles = b.particleCap;
    this.spawnRate = b.particleRate;
    this.enableGlow = b.enableGlow;
    this.ambientRate = b.ambientRate;
    this.maxBloodDecals = Math.min(MAX_BLOOD_DECALS, Math.max(0, b.maxBloodDecals));
    this.maxScorchDecals = Math.min(MAX_SCORCH_DECALS, Math.max(0, b.maxScorchDecals));
    if (this.bloodCount > this.maxBloodDecals) {
      for (let i = this.maxBloodDecals; i < this.bloodRing.length; i++) {
        this.bloodRing[i].life = 0;
        this.bloodRing[i].count = 0;
      }
      this.bloodCount = this.maxBloodDecals;
      this.bloodWrite = this.maxBloodDecals > 0 ? this.bloodWrite % this.maxBloodDecals : 0;
    }
    if (this.scorchCount > this.maxScorchDecals) {
      for (let i = this.maxScorchDecals; i < this.scorchRing.length; i++) {
        this.scorchRing[i].life = 0;
        this.scorchRing[i].rx = 0;
        this.scorchRing[i].ry = 0;
      }
      this.scorchCount = this.maxScorchDecals;
      this.scorchWrite = this.maxScorchDecals > 0 ? this.scorchWrite % this.maxScorchDecals : 0;
    }
    // Trim excess low-priority particles cleanly if cap stepped down
    while (this.list.length > this.maxParticles) {
      const removed = this.list.pop()!;
      if (this.pool.length < MAX_PARTICLES_HARD) this.pool.push(removed);
    }
  }

  private scaledCount(n: number, min = 1): number {
    if (this.spawnRate >= 0.99) return n;
    return Math.max(min, Math.round(n * this.spawnRate));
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

  private getScorchSprite(): HTMLCanvasElement | null {
    if (!this.scorchSprite && typeof document !== 'undefined') {
      const spr = document.createElement('canvas');
      spr.width = 64;
      spr.height = 64;
      const sctx = spr.getContext('2d')!;
      const g = sctx.createRadialGradient(32, 32, 2, 32, 32, 31);
      g.addColorStop(0, 'rgba(18, 13, 10, 0.34)');
      g.addColorStop(0.45, 'rgba(20, 15, 12, 0.16)');
      g.addColorStop(1, 'rgba(18, 13, 10, 0)');
      sctx.fillStyle = g;
      sctx.fillRect(0, 0, 64, 64);
      this.scorchSprite = spr;
    }
    return this.scorchSprite;
  }

  clear(): void {
    for (let i = 0; i < this.list.length; i++) {
      if (this.pool.length < MAX_PARTICLES_HARD) this.pool.push(this.list[i]);
    }
    this.list.length = 0;
    this.bloodCount = 0;
    this.bloodWrite = 0;
    this.scorchCount = 0;
    this.scorchWrite = 0;
    for (let i = 0; i < this.bloodRing.length; i++) {
      this.bloodRing[i].life = 0;
      this.bloodRing[i].count = 0;
    }
    for (let i = 0; i < this.scorchRing.length; i++) {
      this.scorchRing[i].life = 0;
      this.scorchRing[i].rx = 0;
      this.scorchRing[i].ry = 0;
    }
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

    if (this.list.length >= this.maxParticles) {
      const evicted = this.list[0];
      if (this.pool.length < MAX_PARTICLES_HARD) this.pool.push(evicted);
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
    const heavy = kind === 'shotgun' || kind === 'sniper' || kind === 'launcher';
    const rifle = kind === 'rifle';
    // Deterministic per-shot flash variation stored in vr (scale) & drag (0=compact, 1=twin-vent, 2=starburst)
    const flashStyle = heavy ? 2 : rifle ? 1 : 0;
    const flashScale = (heavy ? 1.55 : kind === 'pistol' ? 0.84 : kind === 'smg' ? 0.94 : 1.15) * rand(0.84, 1.2);
    this.add({
      kind: 'flash',
      x,
      y,
      rot: angle + rand(-0.07, 0.07),
      vr: flashScale,
      drag: flashStyle,
      life: heavy ? 0.068 : 0.048,
      size: flashScale,
    });
    if (this.enableGlow) {
      this.add({ kind: 'glow', x, y, life: heavy ? 0.09 : 0.065, size: heavy ? 92 : 56, color: '255,190,90' });
    }
    const n = this.scaledCount(heavy ? 4 : 2, 1);
    for (let i = 0; i < n; i++) {
      this.add({
        kind: 'smoke',
        x,
        y,
        vx: Math.cos(angle) * rand(30, 95) + rand(-15, 15),
        vy: Math.sin(angle) * rand(30, 95) - rand(10, 30),
        life: rand(0.36, 0.72),
        size: rand(3.6, 6.5),
        drag: 2.2,
        color: '200,200,205',
      });
    }
    if (heavy) {
      const spk = this.scaledCount(5, 2);
      for (let i = 0; i < spk; i++) {
        const a = angle + rand(-0.38, 0.38);
        const sp = rand(320, 720);
        this.add({ kind: 'spark', x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, life: rand(0.05, 0.12), size: 1.4, color: '#ffd27a' });
      }
    }
  }

  /** Barrel-synced shell casing ejection arc (ejects crisply up-and-back from receiver port). */
  shell(x: number, y: number, facing: number, kind: WeaponKind, aimAngle?: number): void {
    if (kind === 'knife' || kind === 'flamer' || kind === 'launcher') return;
    if (this.spawnRate < 1 && Math.random() > this.spawnRate) return;
    const shotgun = kind === 'shotgun';
    const heavy = kind === 'sniper';
    // Eject back along receiver & slightly upward relative to barrel orientation
    let evx: number;
    let evy: number;
    if (aimAngle !== undefined) {
      const bx = Math.cos(aimAngle);
      const by = Math.sin(aimAngle);
      const backSpd = shotgun ? rand(75, 145) : heavy ? rand(90, 155) : rand(55, 130);
      const upSpd = shotgun ? rand(185, 285) : rand(175, 290);
      evx = -bx * backSpd - facing * rand(20, 55);
      evy = -Math.abs(by) * 45 - upSpd;
    } else {
      evx = -facing * rand(65, 155);
      evy = -rand(180, 310);
    }
    this.add({
      kind: 'shell',
      x,
      y,
      vx: evx,
      vy: evy,
      life: 2.0,
      size: shotgun ? 3.2 : heavy ? 2.7 : 2.1,
      color: shotgun ? '#d4372c' : '#e4b84d',
      rot: aimAngle ?? rand(0, 6),
      vr: -facing * rand(14, 28),
      grav: 1500,
    });
  }

  impact(x: number, y: number, nx: number, ny: number): void {
    const base = Math.atan2(ny, nx);
    const sparkN = this.scaledCount(7, 2);
    for (let i = 0; i < sparkN; i++) {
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
    if (this.enableGlow && this.spawnRate >= 0.75) {
      this.add({ kind: 'glow', x, y, life: 0.06, size: 26, color: '255,200,120' });
    }
    const smokeN = this.scaledCount(2, 0);
    for (let i = 0; i < smokeN; i++) {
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
    const n = this.scaledCount(amount, 3);
    for (let i = 0; i < n; i++) {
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
    const count = this.scaledCount(lethal ? 32 : 22, 8);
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

  /** Twin-foot landing impact dust puff scaled cleanly by landing vertical velocity. */
  landingDust(x: number, y: number, speed: number): void {
    const hard = speed > 520;
    const n = this.scaledCount(hard ? 6 : 3, 1);
    for (let i = 0; i < n; i++) {
      const side = i % 2 === 0 ? -1 : 1;
      this.add({
        kind: 'smoke',
        x: x + side * rand(3, 9),
        y: y - 1.5,
        vx: side * rand(hard ? 55 : 22, hard ? 135 : 65),
        vy: -rand(8, hard ? 44 : 24),
        life: rand(0.24, hard ? 0.5 : 0.36),
        size: rand(2.6, hard ? 5.6 : 4.0),
        drag: 3.4,
        color: '172,168,162',
      });
    }
  }

  /** Crisp spark & dust burst when planting a Sentry Turret. */
  turretDeployFX(x: number, y: number): void {
    this.landingDust(x, y, 600);
    const spk = this.scaledCount(7, 3);
    for (let i = 0; i < spk; i++) {
      const a = -Math.PI * 0.5 + rand(-1.25, 1.25);
      const sp = rand(95, 260);
      this.add({
        kind: 'spark',
        x: x + rand(-6, 6),
        y: y - 4,
        vx: Math.cos(a) * sp,
        vy: Math.sin(a) * sp,
        life: rand(0.12, 0.25),
        size: rand(1.2, 1.9),
        color: i % 2 === 0 ? '#4ade80' : '#fef08a',
        grav: 620,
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
    if (this.enableGlow) this.add({ kind: 'glow', x, y, life: 0.08, size: 70, color: '255,120,40' });
    const count = this.scaledCount(4, 2);
    for (let i = 0; i < count; i++) {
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
    const sp = Math.sqrt(vx * vx + vy * vy) || 1;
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

  /** Reactive jetpack exhaust sparks + downwash smoke plume aligned to movement vector. */
  jetpackExhaust(x: number, y: number, vx = 0, vy = 0): void {
    const trailVx = -vx * 0.22;
    const baseVy = Math.max(130, 180 - vy * 0.18);
    const emberN = this.scaledCount(2, 1);
    for (let i = 0; i < emberN; i++) {
      this.add({
        kind: 'ember',
        x: x + rand(-2.5, 2.5),
        y,
        vx: trailVx + rand(-34, 34),
        vy: baseVy + rand(20, 120),
        life: rand(0.12, 0.24),
        size: rand(2.1, 3.5),
        color: i === 0 ? '#ffae42' : Math.random() < 0.55 ? '#38bdf8' : '#fef08a',
        grav: 160,
      });
    }
    this.add({
      kind: 'smoke',
      x: x + rand(-3, 3),
      y: y + 5,
      vx: trailVx * 0.7 + rand(-24, 24),
      vy: baseVy * 0.55 + rand(15, 60),
      life: rand(0.24, 0.42),
      size: rand(3.4, 5.8),
      drag: 2.6,
      color: '192,198,210',
    });
  }

  /** Grenade blast sparks, smoke, cached glow sprite, and persistent offscreen scorch decal. */
  explosion(x: number, y: number): void {
    this.addScorch(x, y, 36);
    if (this.enableGlow) this.add({ kind: 'glow', x, y, life: 0.22, size: 120, color: '255,120,40' });
    const sparkN = this.scaledCount(18, 6);
    for (let i = 0; i < sparkN; i++) {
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
    const smokeN = this.scaledCount(7, 2);
    for (let i = 0; i < smokeN; i++) {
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
    if (this.ambientRate <= 0) return;
    if (Math.random() < dt * 7 * this.ambientRate) {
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
    if (this.ambientRate <= 0 || !this.enableGlow) return;
    if (Math.random() < dt * 2.5 * this.ambientRate) {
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

  /** Records a lightweight blood splatter in the pre-allocated ring buffer (zero GC, zero GPU texture upload). */
  private addDecal(x: number, y: number): void {
    if (this.maxBloodDecals <= 0) return;
    const d = this.bloodRing[this.bloodWrite];
    this.bloodWrite = (this.bloodWrite + 1) % this.maxBloodDecals;
    if (this.bloodCount < this.maxBloodDecals) this.bloodCount++;
    d.x = x;
    d.y = y;
    d.life = BLOOD_DECAL_LIFE;
    d.count = Math.random() < 0.5 ? 2 : 3;
    d.b0.x = x + rand(-3, 3);
    d.b0.y = y + rand(-2, 2);
    d.b0.r = rand(1.4, 3.2);
    d.b1.x = x + rand(-3.5, 3.5);
    d.b1.y = y + rand(-2.5, 2.5);
    d.b1.r = rand(1.2, 2.6);
    if (d.count === 3) {
      d.b2.x = x + rand(-3.5, 3.5);
      d.b2.y = y + rand(-2.5, 2.5);
      d.b2.r = rand(1.0, 2.2);
    }
  }

  /**
   * Records a surface-snapped, soft-feathered explosion scorch mark in the pre-allocated ring buffer.
   * Snaps strictly onto permanent solid floor/wall surfaces so scorch marks never float in mid-air.
   */
  addScorch(x: number, y: number, radius = 34): void {
    if (this.maxScorchDecals <= 0) return;
    const floor = pointInSolid(this.solids, x, y + 14, false) ?? pointInSolid(this.solids, x, y + 4, false);
    if (floor && floor.w >= 20) {
      const rx = Math.min(radius * 0.72, floor.w * 0.44);
      const ry = Math.min(radius * 0.18, 6.5);
      const sx = Math.max(floor.x + rx * 0.65, Math.min(floor.x + floor.w - rx * 0.65, x));
      const s = this.scorchRing[this.scorchWrite];
      this.scorchWrite = (this.scorchWrite + 1) % this.maxScorchDecals;
      if (this.scorchCount < this.maxScorchDecals) this.scorchCount++;
      s.x = sx;
      s.y = floor.y + 1.5;
      s.rx = rx;
      s.ry = ry;
      s.life = SCORCH_DECAL_LIFE;
      return;
    }
    const leftWall = pointInSolid(this.solids, x - 14, y, false);
    const rightWall = !leftWall ? pointInSolid(this.solids, x + 14, y, false) : null;
    const wall = leftWall ?? rightWall;
    if (wall && wall.h >= 24) {
      const rx = Math.min(radius * 0.18, 6.5);
      const ry = Math.min(radius * 0.6, wall.h * 0.42);
      const sy = Math.max(wall.y + ry * 0.65, Math.min(wall.y + wall.h - ry * 0.65, y));
      const s = this.scorchRing[this.scorchWrite];
      this.scorchWrite = (this.scorchWrite + 1) % this.maxScorchDecals;
      if (this.scorchCount < this.maxScorchDecals) this.scorchCount++;
      s.x = leftWall ? wall.x + wall.w - 1.5 : wall.x + 1.5;
      s.y = sy;
      s.rx = rx;
      s.ry = ry;
      s.life = SCORCH_DECAL_LIFE;
    }
  }

  update(dt: number): void {
    const solids = this.solids;
    let w = 0;
    for (let i = 0; i < this.list.length; i++) {
      const p = this.list[i];
      p.life -= dt;
      if (p.life <= 0) {
        if (this.pool.length < MAX_PARTICLES_HARD) this.pool.push(p);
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
          if (this.pool.length < MAX_PARTICLES_HARD) this.pool.push(p);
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
    for (let i = 0; i < this.scorchCount; i++) {
      if (this.scorchRing[i].life > 0) this.scorchRing[i].life = Math.max(0, this.scorchRing[i].life - dt);
    }
    for (let i = 0; i < this.bloodCount; i++) {
      if (this.bloodRing[i].life > 0) this.bloodRing[i].life = Math.max(0, this.bloodRing[i].life - dt);
    }
  }

  /** Viewport-culled soft scorch sprites & batched blood splatters (zero GC, clean alpha isolation). */
  renderDecals(ctx: CanvasRenderingContext2D, vl = -1e9, vt = -1e9, vr = 1e9, vb = 1e9): void {
    if (this.scorchCount <= 0 && this.bloodCount <= 0) return;
    ctx.save();
    if (this.scorchCount > 0) {
      const spr = this.getScorchSprite();
      if (spr) {
        for (let i = 0; i < this.scorchCount; i++) {
          const s = this.scorchRing[i];
          if (s.life <= 0 || s.rx <= 0 || s.ry <= 0) continue;
          if (s.x + s.rx < vl || s.x - s.rx > vr || s.y + s.ry < vt || s.y - s.ry > vb) continue;
          ctx.globalAlpha = Math.min(1, s.life / 2.5);
          ctx.drawImage(spr, s.x - s.rx, s.y - s.ry, s.rx * 2, s.ry * 2);
        }
      }
    }
    if (this.bloodCount > 0) {
      ctx.globalAlpha = 1;
      let drewBlood = false;
      ctx.beginPath();
      for (let i = 0; i < this.bloodCount; i++) {
        const d = this.bloodRing[i];
        if (d.life <= 0 || d.count <= 0) continue;
        if (d.x < vl || d.x > vr || d.y < vt || d.y > vb) continue;
        const b0 = d.b0;
        ctx.moveTo(b0.x + b0.r, b0.y);
        ctx.arc(b0.x, b0.y, b0.r, 0, Math.PI * 2);
        const b1 = d.b1;
        ctx.moveTo(b1.x + b1.r, b1.y);
        ctx.arc(b1.x, b1.y, b1.r, 0, Math.PI * 2);
        if (d.count === 3) {
          const b2 = d.b2;
          ctx.moveTo(b2.x + b2.r, b2.y);
          ctx.arc(b2.x, b2.y, b2.r, 0, Math.PI * 2);
        }
        drewBlood = true;
      }
      if (drewBlood) {
        ctx.fillStyle = 'rgba(143, 13, 23, 0.72)';
        ctx.fill();
      }
    }
    ctx.restore();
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
          if (!this.enableGlow) break;
          ctx.globalAlpha = t;
          const spr = this.getGlowSprite(p.color);
          ctx.drawImage(spr, p.x - p.size, p.y - p.size, p.size * 2, p.size * 2);
          break;
        }
        case 'flash': {
          ctx.globalAlpha = Math.min(1, t * 1.4);
          ctx.save();
          ctx.translate(p.x, p.y);
          ctx.rotate(p.rot);
          const s = p.size * (0.78 + 0.32 * t);
          const style = p.drag; // 0=compact pistol/smg, 1=rifle twin-vent, 2=heavy starburst
          if (style >= 2) {
            // Wide fiery starburst for shotgun / sniper / launcher
            ctx.fillStyle = '#ff9824';
            ctx.beginPath();
            ctx.moveTo(-1, 0);
            ctx.lineTo(7 * s, -9.5 * s);
            ctx.lineTo(13 * s, -3 * s);
            ctx.lineTo(26 * s, 0);
            ctx.lineTo(13 * s, 3 * s);
            ctx.lineTo(7 * s, 9.5 * s);
            ctx.closePath();
            ctx.fill();
            ctx.fillStyle = '#fff9df';
            ctx.beginPath();
            ctx.moveTo(0, 0);
            ctx.lineTo(6 * s, -4.5 * s);
            ctx.lineTo(19 * s, 0);
            ctx.lineTo(6 * s, 4.5 * s);
            ctx.closePath();
            ctx.fill();
          } else if (style >= 1) {
            // Rifle / DMR / LMG crisp compensator side-vents + forward spear
            ctx.fillStyle = '#ffb030';
            ctx.beginPath();
            ctx.moveTo(1, 0);
            ctx.lineTo(5 * s, -8.5 * s);
            ctx.lineTo(9 * s, -2.5 * s);
            ctx.lineTo(20 * s, 0);
            ctx.lineTo(9 * s, 2.5 * s);
            ctx.lineTo(5 * s, 8.5 * s);
            ctx.closePath();
            ctx.fill();
            ctx.fillStyle = '#fff7da';
            ctx.beginPath();
            ctx.moveTo(-1, 0);
            ctx.lineTo(6 * s, -3.2 * s);
            ctx.lineTo(17 * s, 0);
            ctx.lineTo(6 * s, 3.2 * s);
            ctx.closePath();
            ctx.fill();
          } else {
            // Compact snappy cone for pistols / SMGs
            ctx.fillStyle = '#ffb030';
            ctx.beginPath();
            ctx.moveTo(1, 0);
            ctx.lineTo(7 * s, -5.8 * s);
            ctx.lineTo(14 * s, 0);
            ctx.lineTo(7 * s, 5.8 * s);
            ctx.closePath();
            ctx.fill();
            ctx.fillStyle = '#fff6d8';
            ctx.beginPath();
            ctx.moveTo(-1, 0);
            ctx.lineTo(5 * s, -3.2 * s);
            ctx.lineTo(16 * s, 0);
            ctx.lineTo(5 * s, 3.2 * s);
            ctx.closePath();
            ctx.fill();
          }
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
