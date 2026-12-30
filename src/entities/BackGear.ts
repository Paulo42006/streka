import { clamp, type Vec2 } from '../core/types';
import { resolveSkinColor, type BackGear } from '../data/skins';

interface ClothNode {
  x: number;
  y: number;
  px: number;
  py: number;
}

interface ClothSpec {
  count: number; // 4..6 nodes
  segLen: number;
  gravity: number;
  drag: number;
  windBias: number;
  breezeAmp: number;
}

const CLOTH_SPECS: Partial<Record<BackGear, ClothSpec>> = {
  ranger_bandana: { count: 4, segLen: 4.5, gravity: 380, drag: 0.87, windBias: 155, breezeAmp: 34 },
  slate_scarf: { count: 5, segLen: 5.2, gravity: 430, drag: 0.88, windBias: 145, breezeAmp: 36 },
  crimson_ninja_scarf: { count: 6, segLen: 6.2, gravity: 290, drag: 0.9, windBias: 215, breezeAmp: 55 },
  desert_shemagh: { count: 5, segLen: 4.8, gravity: 460, drag: 0.86, windBias: 130, breezeAmp: 30 },
  striped_wool_scarf: { count: 5, segLen: 5.4, gravity: 440, drag: 0.88, windBias: 140, breezeAmp: 36 },
  nomad_cape: { count: 5, segLen: 6.4, gravity: 510, drag: 0.88, windBias: 165, breezeAmp: 42 },
  hero_cape: { count: 5, segLen: 6.8, gravity: 450, drag: 0.89, windBias: 185, breezeAmp: 48 },
  vampire_cloak: { count: 5, segLen: 7.1, gravity: 470, drag: 0.89, windBias: 175, breezeAmp: 46 },
  royal_velvet_cape: { count: 5, segLen: 7.2, gravity: 520, drag: 0.88, windBias: 160, breezeAmp: 40 },
  phantom_void_scarf: { count: 6, segLen: 6.1, gravity: 210, drag: 0.91, windBias: 210, breezeAmp: 62 },
};

export function isClothBackGear(gear: BackGear | undefined): boolean {
  return Boolean(gear && CLOTH_SPECS[gear]);
}

/**
 * Lightweight Verlet chain + damped spring prop simulator for Back / Neck Gear.
 * Purely visual — zero impact on combat hitboxes or physics.
 */
export class BackGearSim {
  nodes: ClothNode[] = [];
  private gear: BackGear = 'none';
  private initialized = false;
  private prevAnchorX = 0;
  private prevAnchorY = 0;
  private prevVy = 0;
  private prevVx = 0;
  private prevFacing = 1;

  /** Secondary spring bounce offset (px) & tilt (rad) for backpacks / solid props. */
  bounceY = 0;
  private bounceVy = 0;
  tilt = 0;
  private tiltV = 0;

  reset(): void {
    this.initialized = false;
    this.nodes.length = 0;
    this.bounceY = 0;
    this.bounceVy = 0;
    this.tilt = 0;
    this.tiltV = 0;
  }

  step(
    gear: BackGear | undefined,
    neck: Vec2,
    hip: Vec2,
    facing: number,
    vx: number,
    vy: number,
    time: number,
    dt: number,
    opts?: {
      rolling?: boolean;
      recoil?: number;
      previewBreeze?: number;
      maxNodes?: number;
      skipSim?: boolean;
      squash?: number;
      jetpacking?: boolean;
    },
  ): void {
    const g: BackGear = gear ?? 'none';
    if (g === 'none') {
      if (this.initialized) this.reset();
      return;
    }

    const stepDt = clamp(dt, 1 / 240, 1 / 25);
    const anchorX = neck.x - facing * 1.4;
    const anchorY = neck.y + 1.5;

    if (this.gear !== g) {
      this.gear = g;
      this.reset();
    }

    const spec = CLOTH_SPECS[g];
    const targetCount = spec ? Math.max(4, Math.min(spec.count, opts?.maxNodes ?? spec.count)) : 0;

    // On alternate-frame skip (BALANCED/LOW PerfGovernor tiers), keep root pinned cleanly with zero detachment
    if (opts?.skipSim && this.initialized) {
      if (spec && this.nodes.length >= 2) {
        const dx = anchorX - this.nodes[0].x;
        const dy = anchorY - this.nodes[0].y;
        this.nodes[0].x = anchorX;
        this.nodes[0].y = anchorY;
        this.nodes[0].px = anchorX;
        this.nodes[0].py = anchorY;
        for (let i = 1; i < this.nodes.length; i++) {
          this.nodes[i].x += dx * 0.55;
          this.nodes[i].y += dy * 0.55;
        }
      }
      return;
    }

    // ---- Secondary spring bounce / tilt for backpacks, tanks, sheaths, wings ----
    if (!this.initialized) {
      this.prevAnchorX = anchorX;
      this.prevAnchorY = anchorY;
      this.prevVx = vx;
      this.prevVy = vy;
      this.prevFacing = facing;
    }

    const dVy = vy - this.prevVy;
    const dVx = vx - this.prevVx;
    const flipped = facing !== this.prevFacing;
    const recoilKick = (opts?.recoil ?? 0) * 0.9;
    const squash = opts?.squash ?? 0;
    const jetpacking = Boolean(opts?.jetpacking);

    // Spring-damper vertical bounce (reacts to jump takeoff, landing squash impulse, jetpack lift, running bob)
    const targetBounce = clamp(vy * 0.0032 + squash * 4.2 + (jetpacking ? 1.1 : 0), -2.4, 2.8);
    this.bounceVy += (-dVy * 0.048 + squash * 18 + (targetBounce - this.bounceY) * 145 - this.bounceVy * 10.5) * stepDt;
    this.bounceY = clamp(this.bounceY + this.bounceVy * stepDt, -3.5, 3.6);

    // Spring-damper tilt sway (reacts to horizontal movement, turning, jetpack vector, recoil)
    const targetTilt = clamp((-facing * vx) * 0.00042 + recoilKick * 0.075 + (jetpacking ? -facing * 0.08 : 0), -0.22, 0.22);
    const flipKick = flipped ? -facing * 0.95 : 0;
    this.tiltV += ((-facing * dVx) * 0.00065 + flipKick + (targetTilt - this.tilt) * 115 - this.tiltV * 9.2) * stepDt;
    this.tilt = clamp(this.tilt + this.tiltV * stepDt, -0.28, 0.28);

    if (!spec) {
      this.initialized = true;
      this.prevAnchorX = anchorX;
      this.prevAnchorY = anchorY;
      this.prevVx = vx;
      this.prevVy = vy;
      this.prevFacing = facing;
      return;
    }

    // ---- Multi-segment Verlet chain for capes & scarves ----
    const adx = anchorX - this.prevAnchorX;
    const ady = anchorY - this.prevAnchorY;
    const teleported =
      !this.initialized ||
      this.nodes.length !== targetCount ||
      adx * adx + ady * ady > 14400;

    if (teleported) {
      this.nodes = [];
      for (let i = 0; i < targetCount; i++) {
        const nx = anchorX - facing * i * spec.segLen * 0.72;
        const ny = anchorY + i * spec.segLen * 0.65;
        this.nodes.push({ x: nx, y: ny, px: nx, py: ny });
      }
      this.initialized = true;
      this.prevAnchorX = anchorX;
      this.prevAnchorY = anchorY;
      this.prevVx = vx;
      this.prevVy = vy;
      this.prevFacing = facing;
      return;
    }

    const dt2 = stepDt * stepDt;
    const isRolling = Boolean(opts?.rolling);
    const breezeScale = opts?.previewBreeze ?? 1;
    const damp = isRolling ? 0.8 : spec.drag;

    // Pin root node to neck/shoulders
    this.nodes[0].x = anchorX;
    this.nodes[0].y = anchorY;
    this.nodes[0].px = anchorX;
    this.nodes[0].py = anchorY;

    // Directional flip imparts a snappy whip impulse behind the new facing direction
    const flipWhip = flipped ? -facing * 320 : 0;
    const recoilWhip = -facing * recoilKick * 145;
    // Landing squash billows cloth briefly back & upward; jetpack thruster blasts cloth downward/behind
    const squashBillowX = squash > 0.03 ? -facing * squash * 380 : 0;
    const squashBillowY = squash > 0.03 ? -squash * 520 : squash < -0.03 ? -squash * 260 : 0;
    const jetWashX = jetpacking ? -facing * 170 : 0;
    const jetWashY = jetpacking ? 460 : 0;

    for (let i = 1; i < this.nodes.length; i++) {
      const n = this.nodes[i];
      const ivx = (n.x - n.px) * damp;
      const ivy = (n.y - n.py) * damp;
      n.px = n.x;
      n.py = n.y;

      const phase = time * (jetpacking ? 16.5 : 5.8) - i * 0.85;
      const flutter = Math.sin(phase) * spec.breezeAmp * breezeScale * (jetpacking ? 1.85 : 1);
      const gust = Math.cos(time * 2.3 + i * 0.5) * (spec.breezeAmp * 0.55) * breezeScale;

      // Air drag pushes cloth opposite velocity; subtle back-bias keeps silhouette behind torso
      const ax =
        -vx * 1.48 -
        facing * (spec.windBias * (0.45 + 0.3 * breezeScale)) +
        flipWhip +
        recoilWhip +
        squashBillowX +
        jetWashX +
        gust;
      const ay = spec.gravity - vy * 0.4 + squashBillowY + jetWashY + flutter * 0.72;

      n.x += ivx + ax * dt2;
      n.y += ivy + ay * dt2;
    }

    // Distance constraint relaxation (3 iterations — fast scalar sqrt, zero allocations)
    const seg = isRolling ? spec.segLen * 0.78 : spec.segLen;
    for (let iter = 0; iter < 3; iter++) {
      this.nodes[0].x = anchorX;
      this.nodes[0].y = anchorY;
      for (let i = 1; i < this.nodes.length; i++) {
        const a = this.nodes[i - 1];
        const b = this.nodes[i];
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const dSq = dx * dx + dy * dy;
        const d = dSq > 1e-6 ? Math.sqrt(dSq) : 0.001;
        const diff = (d - seg) / d;
        if (i === 1) {
          b.x -= dx * diff;
          b.y -= dy * diff;
        } else {
          a.x += dx * diff * 0.35;
          a.y += dy * diff * 0.35;
          b.x -= dx * diff * 0.65;
          b.y -= dy * diff * 0.65;
        }
      }
    }

    // Keep trailing cloth cleanly behind the front weapon silhouette when upright
    if (!isRolling) {
      const torsoMidX = (neck.x + hip.x) * 0.5;
      for (let i = 1; i < this.nodes.length; i++) {
        const n = this.nodes[i];
        const forwardDist = (n.x - torsoMidX) * facing;
        if (forwardDist > 2.5) {
          n.x -= facing * (forwardDist - 2.5) * 0.55;
        }
      }
    }

    this.prevAnchorX = anchorX;
    this.prevAnchorY = anchorY;
    this.prevVx = vx;
    this.prevVy = vy;
    this.prevFacing = facing;
  }
}

// Reusable zero-allocation scratch buffers for procedural cloth chains & ribbon extrusion
const PROC_CHAIN: Vec2[] = Array.from({ length: 6 }, () => ({ x: 0, y: 0 }));
const RIBBON_LX = new Float64Array(8);
const RIBBON_LY = new Float64Array(8);
const RIBBON_RX = new Float64Array(8);
const RIBBON_RY = new Float64Array(8);

/** Procedural fallback chain when rendering static thumbnails, replays, or ragdolls without a live BackGearSim. */
function proceduralChain(
  gear: BackGear,
  neck: Vec2,
  facing: number,
  vx: number,
  vy: number,
  time: number,
): { pts: Vec2[]; len: number } {
  const spec = CLOTH_SPECS[gear] ?? { count: 5, segLen: 5.5, gravity: 450, drag: 0.88, windBias: 150, breezeAmp: 35 };
  const count = Math.min(spec.count, PROC_CHAIN.length);
  const rootX = neck.x - facing * 1.4;
  const rootY = neck.y + 1.5;
  PROC_CHAIN[0].x = rootX;
  PROC_CHAIN[0].y = rootY;
  const trail = clamp((-facing * vx) / 210, -0.8, 1.55);
  const posTrail = trail > 0 ? trail : 0;
  const rise = clamp(vy / 520, -0.7, 1.0);
  const invLast = 1 / Math.max(1, count - 1);
  for (let i = 1; i < count; i++) {
    const u = i * invLast;
    const wave = Math.sin(time * 6.2 - i * 0.9) * (1.4 + u * 2.2);
    PROC_CHAIN[i].x = rootX - facing * (i * spec.segLen * (0.58 + 0.34 * posTrail)) + wave * 0.45;
    PROC_CHAIN[i].y = rootY + i * spec.segLen * (0.72 - 0.25 * posTrail - 0.24 * rise) + wave * 0.7;
  }
  return { pts: PROC_CHAIN, len: count };
}

function getChain(
  gear: BackGear,
  neck: Vec2,
  facing: number,
  vx: number,
  vy: number,
  time: number,
  sim?: BackGearSim,
): { pts: Vec2[]; len: number } {
  if (sim && sim.nodes.length >= 2) {
    return { pts: sim.nodes, len: sim.nodes.length };
  }
  return proceduralChain(gear, neck, facing, vx, vy, time);
}

/** Draw a tapered ribbon polygon along a Verlet node chain (zero per-frame heap allocations). */
function fillRibbon(ctx: CanvasRenderingContext2D, pts: Vec2[], len: number, widthStart: number, widthEnd: number): void {
  if (len < 2) return;
  const last = len - 1;
  const invLast = 1 / last;
  for (let i = 0; i <= last; i++) {
    const prev = pts[i > 0 ? i - 1 : 0];
    const next = pts[i < last ? i + 1 : last];
    const tx = next.x - prev.x;
    const ty = next.y - prev.y;
    const dSq = tx * tx + ty * ty;
    const inv = dSq > 1e-6 ? 1 / Math.sqrt(dSq) : 1;
    const nx = -ty * inv;
    const ny = tx * inv;
    const w = (widthStart + (widthEnd - widthStart) * (i * invLast)) * 0.5;
    RIBBON_LX[i] = pts[i].x + nx * w;
    RIBBON_LY[i] = pts[i].y + ny * w;
    RIBBON_RX[i] = pts[i].x - nx * w;
    RIBBON_RY[i] = pts[i].y - ny * w;
  }
  ctx.beginPath();
  ctx.moveTo(RIBBON_LX[0], RIBBON_LY[0]);
  for (let i = 1; i <= last; i++) ctx.lineTo(RIBBON_LX[i], RIBBON_LY[i]);
  for (let i = last; i >= 0; i--) ctx.lineTo(RIBBON_RX[i], RIBBON_RY[i]);
  ctx.closePath();
  ctx.fill();
}

/**
 * Draws the BEHIND-TORSO layer of Back / Neck Gear so it never obscures the weapon silhouette or crosshair.
 */
export function drawBackGearBehind(
  ctx: CanvasRenderingContext2D,
  gear: BackGear | undefined,
  neck: Vec2,
  hip: Vec2,
  facing: number,
  accent: string,
  vx: number,
  vy: number,
  time: number,
  sim?: BackGearSim,
): void {
  if (!gear || gear === 'none') return;

  const bounce = sim ? sim.bounceY : Math.sin(time * 4.5) * 0.5;
  const tilt = sim ? sim.tilt : Math.sin(time * 3.1) * 0.04;
  const tx = neck.x - hip.x;
  const ty = neck.y - hip.y;
  const torsoAngle = Math.atan2(ty, tx) + Math.PI / 2;
  const midX = (neck.x + hip.x) * 0.5;
  const midY = (neck.y + hip.y) * 0.5;

  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  switch (gear) {
    // ==================== COMMON ====================
    case 'olive_pack': {
      ctx.translate(midX - facing * 5.8, midY + bounce * 0.65);
      ctx.rotate(torsoAngle + tilt);
      ctx.scale(facing, 1);
      // Radio antenna whip sticking out top with extra sway
      const whip = Math.sin(time * 9 + vx * 0.02) * 1.8 - tilt * 14;
      ctx.strokeStyle = '#1f2937';
      ctx.lineWidth = 1.25;
      ctx.beginPath();
      ctx.moveTo(-2.5, -7);
      ctx.quadraticCurveTo(-3.5 + whip * 0.5, -13, -3.2 + whip, -18.5);
      ctx.stroke();
      ctx.fillStyle = '#4ade80';
      ctx.beginPath();
      ctx.arc(-3.2 + whip, -18.5, 1.1, 0, Math.PI * 2);
      ctx.fill();
      // Main olive tactical rucksack body
      ctx.fillStyle = '#4d5d3b';
      ctx.strokeStyle = '#1f2917';
      ctx.lineWidth = 1.15;
      ctx.beginPath();
      ctx.roundRect(-5.5, -7.2, 8.8, 14.4, 2.2);
      ctx.fill();
      ctx.stroke();
      // Top flap + lower MOLLE pouch
      ctx.fillStyle = '#3b492d';
      ctx.fillRect(-5.2, -7.0, 8.2, 3.6);
      ctx.fillStyle = '#5e7147';
      ctx.fillRect(-6.4, 0.2, 4.4, 5.4);
      // Tan buckle clasps
      ctx.fillStyle = '#c8a96e';
      ctx.fillRect(-4.6, -4.1, 1.8, 1.5);
      ctx.fillRect(-1.0, -4.1, 1.8, 1.5);
      break;
    }

    case 'ranger_bandana': {
      const { pts, len } = getChain(gear, neck, facing, vx, vy, time, sim);
      // Twin short trailing knot tails behind neck
      ctx.strokeStyle = '#7f2f25';
      ctx.lineWidth = 3.2;
      ctx.beginPath();
      ctx.moveTo(pts[0].x, pts[0].y + 1);
      for (let i = 1; i < len; i++) ctx.lineTo(pts[i].x, pts[i].y + i * 0.7);
      ctx.stroke();

      ctx.fillStyle = '#b84233';
      fillRibbon(ctx, pts, len, 4.4, 1.6);
      ctx.strokeStyle = '#f5d0a9';
      ctx.lineWidth = 0.85;
      ctx.beginPath();
      ctx.moveTo(pts[1].x, pts[1].y);
      ctx.lineTo(pts[len - 1].x, pts[len - 1].y);
      ctx.stroke();
      break;
    }

    case 'slate_scarf': {
      const { pts, len } = getChain(gear, neck, facing, vx, vy, time, sim);
      ctx.fillStyle = '#475569';
      fillRibbon(ctx, pts, len, 5.2, 3.6);
      ctx.strokeStyle = '#94a3b8';
      ctx.lineWidth = 1.0;
      ctx.beginPath();
      ctx.moveTo(pts[0].x, pts[0].y);
      for (let i = 1; i < len; i++) ctx.lineTo(pts[i].x, pts[i].y);
      ctx.stroke();
      // Subtle knit end fringe
      const tip = pts[len - 1];
      ctx.strokeStyle = '#cbd5e1';
      ctx.lineWidth = 0.9;
      ctx.beginPath();
      ctx.moveTo(tip.x, tip.y - 1.2);
      ctx.lineTo(tip.x - facing * 2.5, tip.y - 0.8);
      ctx.moveTo(tip.x, tip.y + 1.2);
      ctx.lineTo(tip.x - facing * 2.5, tip.y + 1.8);
      ctx.stroke();
      break;
    }

    case 'tracksuit_wrap': {
      // Sleek generic tricolor athletic collar & back shoulder jacket flap (no character name)
      ctx.translate(midX - facing * 1.4, midY + bounce * 0.35);
      ctx.rotate(torsoAngle + tilt * 0.35);
      ctx.scale(facing, 1);
      // Yellow upper yoke
      ctx.fillStyle = '#facc15';
      ctx.beginPath();
      ctx.roundRect(-5.2, -9.8, 8.6, 6.2, [2.4, 2.4, 0, 0]);
      ctx.fill();
      // Deep royal blue middle chest band with subtle white arc dots
      ctx.fillStyle = '#1d4ed8';
      ctx.fillRect(-5.2, -3.7, 8.6, 6.2);
      ctx.fillStyle = '#ffffff';
      for (let i = 0; i < 4; i++) {
        ctx.fillRect(-4.1 + i * 1.9, -1.2 + Math.abs(i - 1.5) * 0.5, 1.0, 1.0);
      }
      // Red lower hem band
      ctx.fillStyle = '#dc2626';
      ctx.beginPath();
      ctx.roundRect(-5.2, 2.5, 8.6, 5.4, [0, 0, 2.2, 2.2]);
      ctx.fill();
      // Crisp dark athletic piping outline
      ctx.strokeStyle = '#0f172a';
      ctx.lineWidth = 1.0;
      ctx.strokeRect(-5.2, -9.8, 8.6, 17.7);
      break;
    }

    // ==================== RARE ====================
    case 'crimson_ninja_scarf': {
      const { pts, len } = getChain(gear, neck, facing, vx, vy, time, sim);
      // Shadow under-tail for split shinobi look
      ctx.strokeStyle = '#7f1d1d';
      ctx.lineWidth = 3.2;
      ctx.beginPath();
      ctx.moveTo(pts[0].x, pts[0].y + 1.5);
      for (let i = 1; i < len; i++) {
        ctx.lineTo(pts[i].x + Math.sin(time * 7 + i) * 1.2, pts[i].y + 2.4 + i * 0.5);
      }
      ctx.stroke();

      // Main vivid crimson flowing shinobi ribbon
      ctx.fillStyle = '#dc2626';
      fillRibbon(ctx, pts, len, 5.4, 1.4);
      ctx.strokeStyle = '#fca5a5';
      ctx.lineWidth = 0.85;
      ctx.beginPath();
      ctx.moveTo(pts[0].x, pts[0].y - 1);
      for (let i = 1; i < len - 1; i++) ctx.lineTo(pts[i].x, pts[i].y - 0.8);
      ctx.stroke();
      break;
    }

    case 'desert_shemagh': {
      const { pts, len } = getChain(gear, neck, facing, vx, vy, time, sim);
      ctx.fillStyle = '#d6c29f';
      fillRibbon(ctx, pts, len, 6.2, 4.4);
      // Checkered desert keffiyeh dark stitch ticks
      ctx.strokeStyle = '#3f3428';
      ctx.lineWidth = 1.1;
      for (let i = 1; i < len; i++) {
        ctx.beginPath();
        ctx.moveTo(pts[i].x - 1.5, pts[i].y - 1.4);
        ctx.lineTo(pts[i].x + 1.5, pts[i].y + 1.4);
        ctx.stroke();
      }
      break;
    }

    case 'striped_wool_scarf': {
      const { pts, len } = getChain(gear, neck, facing, vx, vy, time, sim);
      ctx.fillStyle = '#9f1239';
      fillRibbon(ctx, pts, len, 5.6, 4.6);
      // Alternating gold & cream wool stripes
      for (let i = 1; i < len; i++) {
        ctx.strokeStyle = i % 2 === 1 ? '#facc15' : '#fef3c7';
        ctx.lineWidth = 2.0;
        const p = pts[i];
        const prev = pts[i - 1];
        const dx = p.x - prev.x;
        const dy = p.y - prev.y;
        const dSq = dx * dx + dy * dy;
        const inv = dSq > 1e-6 ? 2.1 / Math.sqrt(dSq) : 2.1;
        const nx = -dy * inv;
        const ny = dx * inv;
        ctx.beginPath();
        ctx.moveTo(p.x - nx, p.y - ny);
        ctx.lineTo(p.x + nx, p.y + ny);
        ctx.stroke();
      }
      break;
    }

    case 'hazard_o2_tank': {
      ctx.translate(midX - facing * 5.8, midY + bounce * 0.75);
      ctx.rotate(torsoAngle + tilt);
      ctx.scale(facing, 1);
      // Flexing black air hose looping up to collar
      ctx.strokeStyle = '#1e293b';
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.moveTo(-1.2, -8.5);
      ctx.quadraticCurveTo(-5.5, -13.5, 4.5, -9.2);
      ctx.stroke();
      // Main hazard yellow pressurized cylinder
      ctx.fillStyle = '#eab308';
      ctx.strokeStyle = '#18181b';
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      ctx.roundRect(-4.6, -7.8, 7.6, 15.6, 3.6);
      ctx.fill();
      ctx.stroke();
      // Diagonal black hazard stripes
      ctx.fillStyle = '#18181b';
      ctx.fillRect(-4.4, -2.5, 7.2, 2.1);
      ctx.fillRect(-4.4, 2.0, 7.2, 2.1);
      // Silver top valve & pressure gauge dial
      ctx.fillStyle = '#cbd5e1';
      ctx.fillRect(-2.6, -10.2, 3.6, 2.6);
      ctx.fillStyle = '#38bdf8';
      ctx.beginPath();
      ctx.arc(-0.8, -5.2, 1.4, 0, Math.PI * 2);
      ctx.fill();
      break;
    }

    // ==================== EPIC ====================
    case 'nomad_cape': {
      const { pts, len } = getChain(gear, neck, facing, vx, vy, time, sim);
      // Wide weathered desert nomad cloak with torn ragged bottom hem
      ctx.fillStyle = '#574c3d';
      fillRibbon(ctx, pts, len, 7.5, 13.5);
      ctx.fillStyle = '#786851';
      fillRibbon(ctx, pts, Math.max(2, len - 1), 5.8, 9.2);
      // Ragged tattered hem strips at tip
      const tip = pts[len - 1];
      ctx.strokeStyle = '#3e352a';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(tip.x - 2, tip.y - 3);
      ctx.lineTo(tip.x - facing * 4.5, tip.y + 1.5);
      ctx.moveTo(tip.x + 1, tip.y + 2);
      ctx.lineTo(tip.x - facing * 3.5, tip.y + 5.2);
      ctx.stroke();
      break;
    }

    case 'hero_cape': {
      const { pts, len } = getChain(gear, neck, facing, vx, vy, time, sim);
      // Dark scarlet inner fold
      ctx.fillStyle = '#991b1b';
      fillRibbon(ctx, pts, len, 7.2, 14.5);
      // Vibrant heroic crimson outer cape
      ctx.fillStyle = '#ef4444';
      fillRibbon(ctx, pts, len, 6.2, 11.4);
      // Crisp gold trim along bottom hem
      const prev = pts[len - 2];
      const tip = pts[len - 1];
      const dx = tip.x - prev.x;
      const dy = tip.y - prev.y;
      const dSq = dx * dx + dy * dy;
      const inv = dSq > 1e-6 ? 5.2 / Math.sqrt(dSq) : 5.2;
      const nx = -dy * inv;
      const ny = dx * inv;
      ctx.strokeStyle = '#facc15';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(tip.x - nx, tip.y - ny);
      ctx.lineTo(tip.x + nx, tip.y + ny);
      ctx.stroke();
      break;
    }

    case 'katana_sheath': {
      ctx.translate(midX - facing * 2.5, midY + bounce * 0.6);
      ctx.rotate(torsoAngle + tilt * 1.15);
      ctx.scale(facing, 1);
      // Diagonal matte-black scabbard extending past shoulder & hip
      ctx.rotate(-0.62);
      ctx.fillStyle = '#111827';
      ctx.strokeStyle = '#475569';
      ctx.lineWidth = 0.9;
      ctx.fillRect(-2.1, -11.5, 3.6, 29.5);
      ctx.strokeRect(-2.1, -11.5, 3.6, 29.5);
      // Gold kojiri cap & habaki collar
      ctx.fillStyle = '#eab308';
      ctx.fillRect(-2.2, 15.5, 3.8, 2.6);
      ctx.fillRect(-3.6, -12.6, 6.6, 1.8); // tsuba guard
      // Crimson diamond-wrapped tsuka hilt above shoulder
      ctx.fillStyle = '#dc2626';
      ctx.fillRect(-1.7, -21.2, 2.9, 8.6);
      ctx.fillStyle = '#f8fafc';
      for (let i = 0; i < 3; i++) ctx.fillRect(-1.1, -19.8 + i * 2.5, 1.6, 1.1);
      // Swaying crimson hilt tassel
      const sway = Math.sin(time * 8) * 2.2 - tilt * 12;
      ctx.strokeStyle = '#ef4444';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(-0.3, -21.2);
      ctx.quadraticCurveTo(-2.5 + sway, -18.5, -3.8 + sway, -15.2);
      ctx.stroke();
      break;
    }

    case 'schoolboy_pack': {
      ctx.translate(midX - facing * 6.4, midY + bounce * 0.95);
      ctx.rotate(torsoAngle + tilt * 1.25);
      ctx.scale(facing, 1);
      // Oversized comical bright-blue school backpack
      ctx.fillStyle = '#2563eb';
      ctx.strokeStyle = '#1e3a8a';
      ctx.lineWidth = 1.25;
      ctx.beginPath();
      ctx.roundRect(-6.8, -8.8, 10.6, 16.5, 3.4);
      ctx.fill();
      ctx.stroke();
      // Bright yellow front pocket & smile patch
      ctx.fillStyle = '#facc15';
      ctx.beginPath();
      ctx.roundRect(-7.8, -0.8, 6.4, 7.2, 2.0);
      ctx.fill();
      ctx.stroke();
      // Zipper line + dangling red keychain charm
      ctx.fillStyle = '#e2e8f0';
      ctx.fillRect(-7.4, -0.2, 5.2, 1.1);
      const charmSway = Math.sin(time * 10) * 1.6;
      ctx.fillStyle = '#ef4444';
      ctx.beginPath();
      ctx.arc(-8.0 + charmSway * 0.4, 2.4, 1.5, 0, Math.PI * 2);
      ctx.fill();
      // Side water bottle poking out top
      ctx.fillStyle = '#38bdf8';
      ctx.fillRect(-3.2, -11.4, 2.8, 3.2);
      ctx.fillStyle = '#f8fafc';
      ctx.fillRect(-3.0, -12.4, 2.4, 1.2);
      break;
    }

    // ==================== LEGENDARY ====================
    case 'vampire_cloak': {
      const { pts, len } = getChain(gear, neck, facing, vx, vy, time, sim);
      const sheen = resolveSkinColor('rainbow', time * 0.45);
      // Dramatic tall pointed black-and-crimson high collar behind neck/head
      ctx.fillStyle = '#0f0a14';
      ctx.strokeStyle = '#dc2626';
      ctx.lineWidth = 1.15;
      ctx.beginPath();
      ctx.moveTo(neck.x - facing * 2, neck.y + 3);
      ctx.lineTo(neck.x - facing * 9.5, neck.y - 10.5);
      ctx.lineTo(neck.x - facing * 1.5, neck.y - 6.5);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      // Wide dramatic dark cloak with glowing crimson inner lining
      ctx.fillStyle = '#7f1d1d';
      fillRibbon(ctx, pts, len, 8.8, 16.5);
      ctx.fillStyle = '#120d18';
      fillRibbon(ctx, pts, len, 7.6, 13.8);
      // Subtle animated prismatic trim along the trailing edge
      ctx.strokeStyle = sheen;
      ctx.lineWidth = 1.15;
      ctx.beginPath();
      ctx.moveTo(pts[0].x, pts[0].y);
      for (let i = 1; i < len; i++) ctx.lineTo(pts[i].x, pts[i].y);
      ctx.stroke();
      break;
    }

    case 'holo_wings': {
      ctx.translate(midX - facing * 4.5, midY - 2 + bounce * 0.8);
      ctx.rotate(torsoAngle + tilt * 0.85);
      ctx.scale(facing, 1);
      const colA = resolveSkinColor('rainbow', time * 0.7);
      const colB = resolveSkinColor('rainbow', time * 0.7 + 0.35);
      // Subtle wing flap faster when airborne / jumping
      const flap = Math.sin(time * (Math.abs(vy) > 40 ? 18 : 6.2)) * (Math.abs(vy) > 40 ? 0.22 : 0.09);

      // Compact dark metallic wing-pack core
      ctx.fillStyle = '#1e293b';
      ctx.strokeStyle = '#94a3b8';
      ctx.lineWidth = 1.0;
      ctx.beginPath();
      ctx.roundRect(-4.0, -5.6, 5.8, 11.2, 2.0);
      ctx.fill();
      ctx.stroke();

      // Upper articulated holographic wing blade
      ctx.save();
      ctx.translate(-2.4, -3.2);
      ctx.rotate(-0.22 + flap);
      ctx.fillStyle = 'rgba(34, 211, 238, 0.26)';
      ctx.strokeStyle = colA;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(-15.5, -9.5);
      ctx.lineTo(-19.5, -3.2);
      ctx.lineTo(-6.5, 2.2);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.restore();

      // Lower secondary holographic winglet
      ctx.save();
      ctx.translate(-2.4, 1.4);
      ctx.rotate(0.18 - flap * 0.8);
      ctx.fillStyle = 'rgba(168, 85, 247, 0.26)';
      ctx.strokeStyle = colB;
      ctx.lineWidth = 1.35;
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(-13.5, 4.2);
      ctx.lineTo(-10.2, 8.8);
      ctx.lineTo(-2.5, 3.2);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.restore();
      break;
    }

    // ==================== MYTHIC ====================
    case 'royal_velvet_cape': {
      const { pts, len } = getChain(gear, neck, facing, vx, vy, time, sim);
      const imperialGlow = resolveSkinColor('royal_amethyst', time);
      // Rich deep imperial purple outer velvet cape
      ctx.fillStyle = '#3b0764';
      fillRibbon(ctx, pts, len, 9.2, 17.0);
      ctx.fillStyle = '#6d28d9';
      fillRibbon(ctx, pts, len, 7.6, 14.2);
      // Animated cosmic purple shimmer stripe down center fold
      ctx.strokeStyle = imperialGlow;
      ctx.lineWidth = 2.0;
      ctx.beginPath();
      ctx.moveTo(pts[0].x, pts[0].y);
      for (let i = 1; i < len; i++) ctx.lineTo(pts[i].x, pts[i].y);
      ctx.stroke();
      // Gleaming gold brocade bottom hem border
      const prev = pts[len - 2];
      const tip = pts[len - 1];
      const dx = tip.x - prev.x;
      const dy = tip.y - prev.y;
      const dSq = dx * dx + dy * dy;
      const inv = dSq > 1e-6 ? 6.8 / Math.sqrt(dSq) : 6.8;
      const nx = -dy * inv;
      const ny = dx * inv;
      ctx.strokeStyle = '#ffd44d';
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.moveTo(tip.x - nx, tip.y - ny);
      ctx.lineTo(tip.x + nx, tip.y + ny);
      ctx.stroke();
      // Royal white-and-black ermine collar shoulder puff
      ctx.fillStyle = '#f8fafc';
      ctx.strokeStyle = '#ffd44d';
      ctx.lineWidth = 1.0;
      ctx.beginPath();
      ctx.ellipse(neck.x - facing * 2.2, neck.y + 1.8, 5.2, 2.8, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      break;
    }

    case 'phantom_void_scarf': {
      const { pts, len } = getChain(gear, neck, facing, vx, vy, time, sim);
      // Outer cosmic purple aura glow
      ctx.fillStyle = 'rgba(155, 48, 255, 0.34)';
      fillRibbon(ctx, pts, len, 8.2, 4.5);
      // Deep void obsidian-violet core scarf
      ctx.fillStyle = '#1b0736';
      fillRibbon(ctx, pts, len, 5.6, 2.2);
      // Luminous lavender-purple edge filament
      ctx.strokeStyle = '#c084fc';
      ctx.lineWidth = 1.25;
      ctx.beginPath();
      ctx.moveTo(pts[0].x, pts[0].y - 1);
      for (let i = 1; i < len; i++) ctx.lineTo(pts[i].x, pts[i].y - 0.8);
      ctx.stroke();
      // Subtle animated cosmic stardust motes drifting off the scarf tail
      for (let k = 0; k < 4; k++) {
        const idx = Math.min(len - 1, 2 + (k % Math.max(1, len - 2)));
        const p = pts[idx];
        const phase = (time * 2.4 + k * 1.7) % 1;
        const px = p.x - facing * phase * 9 + Math.sin(time * 5 + k * 2.1) * 2.5;
        const py = p.y - phase * 5.5 + Math.cos(time * 4 + k * 1.9) * 2.5;
        ctx.fillStyle = k % 2 === 0 ? '#c084fc' : '#f5d0fe';
        ctx.globalAlpha = (1 - phase) * 0.92;
        ctx.beginPath();
        ctx.arc(px, py, 1.35 * (1 - phase * 0.45), 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalAlpha = 1;
      break;
    }

    default:
      void accent;
      break;
  }

  ctx.restore();
}

/**
 * Draws the subtle FRONT neck/collar clasp layer over the torso neck so scarves/capes/wraps feel anchored.
 */
export function drawBackGearCollar(
  ctx: CanvasRenderingContext2D,
  gear: BackGear | undefined,
  neck: Vec2,
  facing: number,
  time: number,
): void {
  if (!gear || gear === 'none') return;
  ctx.save();
  ctx.lineCap = 'round';

  switch (gear) {
    case 'ranger_bandana':
      ctx.fillStyle = '#b84233';
      ctx.beginPath();
      ctx.moveTo(neck.x - 4.2, neck.y + 0.5);
      ctx.lineTo(neck.x + 4.2, neck.y + 0.5);
      ctx.lineTo(neck.x + facing * 1.8, neck.y + 5.8);
      ctx.closePath();
      ctx.fill();
      break;
    case 'slate_scarf':
      ctx.strokeStyle = '#64748b';
      ctx.lineWidth = 3.2;
      ctx.beginPath();
      ctx.moveTo(neck.x - 3.8, neck.y + 1.5);
      ctx.lineTo(neck.x + 3.8, neck.y + 1.5);
      ctx.stroke();
      break;
    case 'tracksuit_wrap':
      // Crisp popped tricolor athletic zip collar
      ctx.fillStyle = '#facc15';
      ctx.fillRect(neck.x - 3.8, neck.y - 1.2, 7.6, 3.4);
      ctx.strokeStyle = '#e2e8f0';
      ctx.lineWidth = 1.0;
      ctx.beginPath();
      ctx.moveTo(neck.x + facing * 1.4, neck.y - 0.8);
      ctx.lineTo(neck.x + facing * 1.4, neck.y + 5.2);
      ctx.stroke();
      break;
    case 'crimson_ninja_scarf':
      ctx.strokeStyle = '#dc2626';
      ctx.lineWidth = 3.4;
      ctx.beginPath();
      ctx.moveTo(neck.x - 4.1, neck.y + 1.2);
      ctx.lineTo(neck.x + 4.1, neck.y + 1.2);
      ctx.stroke();
      break;
    case 'desert_shemagh':
      ctx.fillStyle = '#d6c29f';
      ctx.strokeStyle = '#3f3428';
      ctx.lineWidth = 0.8;
      ctx.beginPath();
      ctx.ellipse(neck.x, neck.y + 1.8, 4.6, 2.4, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      break;
    case 'striped_wool_scarf':
      ctx.strokeStyle = '#9f1239';
      ctx.lineWidth = 3.4;
      ctx.beginPath();
      ctx.moveTo(neck.x - 4.0, neck.y + 1.5);
      ctx.lineTo(neck.x + 4.0, neck.y + 1.5);
      ctx.stroke();
      ctx.fillStyle = '#facc15';
      ctx.fillRect(neck.x - 1.0, neck.y, 2.0, 3.0);
      break;
    case 'hero_cape':
      ctx.fillStyle = '#facc15';
      ctx.beginPath();
      ctx.arc(neck.x + facing * 1.5, neck.y + 2.2, 2.1, 0, Math.PI * 2);
      ctx.fill();
      break;
    case 'vampire_cloak':
      ctx.fillStyle = '#dc2626';
      ctx.strokeStyle = '#ffd44d';
      ctx.lineWidth = 0.8;
      ctx.beginPath();
      ctx.arc(neck.x + facing * 1.4, neck.y + 2.0, 2.0, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      break;
    case 'royal_velvet_cape':
      // Golden imperial medallion clasp
      ctx.fillStyle = '#ffd44d';
      ctx.beginPath();
      ctx.arc(neck.x + facing * 1.6, neck.y + 2.2, 2.4, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#9b30ff';
      ctx.beginPath();
      ctx.arc(neck.x + facing * 1.6, neck.y + 2.2, 1.15, 0, Math.PI * 2);
      ctx.fill();
      break;
    case 'phantom_void_scarf': {
      const glow = resolveSkinColor('royal_amethyst', time);
      ctx.strokeStyle = '#1b0736';
      ctx.lineWidth = 3.8;
      ctx.beginPath();
      ctx.moveTo(neck.x - 4.2, neck.y + 1.3);
      ctx.lineTo(neck.x + 4.2, neck.y + 1.3);
      ctx.stroke();
      ctx.strokeStyle = glow;
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(neck.x - 3.6, neck.y + 1.3);
      ctx.lineTo(neck.x + 3.6, neck.y + 1.3);
      ctx.stroke();
      break;
    }
    default:
      break;
  }

  ctx.restore();
}
