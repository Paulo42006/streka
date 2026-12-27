import type { Solid } from '../core/Physics';
import type { GrenadeKind, TeamId, WeaponId } from '../core/types';
import { drawWeaponIcon } from './Weapon';

export type PickupKind = 'jetpack' | 'medkit' | 'ammo' | 'grenade' | 'rare_weapon' | 'shield';

export const GRENADE_THROW_SPEED = 700;

export interface BreakableCrate {
  id: number;
  x: number;
  y: number;
  w: number;
  h: number;
  hp: number;
  maxHp: number;
  alive: boolean;
  flash: number;
  solid: Solid;
}

export interface Pickup {
  id: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  kind: PickupKind;
  weaponId?: WeaponId;
  life: number;
  bob: number;
  grounded: boolean;
  /** True for Jetpacks dropped on death: sparks for 3.5s, non-collectible, then disappears. */
  damaged: boolean;
  sparkT: number;
  parachute: boolean;
  /** Seconds before pickup can be collected (prevents instant re-pickup after drop/swap). */
  pickupCd: number;
  /** Owner ID ignored during pickupCd. */
  dropOwnerId: number;
}

export type KnifeState = 'flying' | 'stuck_world' | 'stuck_player' | 'dropped';

export interface ThrownKnife {
  id: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  rot: number;
  ownerId: number;
  team: TeamId;
  state: KnifeState;
  stuckPlayerId: number;
  stuckCrateId: number;
  offsetX: number;
  offsetY: number;
  life: number;
}

export interface Grenade {
  id: number;
  kind: GrenadeKind;
  x: number;
  y: number;
  vx: number;
  vy: number;
  rot: number;
  ownerId: number;
  team: TeamId;
  fuse: number;
  age: number;
}

export interface SmokeCloud {
  id: number;
  x: number;
  y: number;
  r: number;
  life: number;
  maxLife: number;
}

export interface NukeBomb {
  id: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  rot: number;
  callerId: number;
  delay: number;
  isFinal: boolean;
}

// =============================================================== rendering
// All renderers use crisp, lightweight Canvas 2D primitives & pre-baked sprites —
// zero shadowBlur, zero per-frame gradients, zero globalCompositeOperation switches.

let smokePuffCanvas: HTMLCanvasElement | null = null;

function getSmokePuffSprite(): HTMLCanvasElement {
  if (!smokePuffCanvas) {
    smokePuffCanvas = document.createElement('canvas');
    smokePuffCanvas.width = 96;
    smokePuffCanvas.height = 96;
    const sctx = smokePuffCanvas.getContext('2d')!;
    const g = sctx.createRadialGradient(48, 48, 8, 48, 48, 47);
    g.addColorStop(0, 'rgba(208, 216, 226, 0.96)');
    g.addColorStop(0.52, 'rgba(168, 178, 192, 0.88)');
    g.addColorStop(0.82, 'rgba(130, 140, 154, 0.45)');
    g.addColorStop(1, 'rgba(110, 120, 134, 0)');
    sctx.fillStyle = g;
    sctx.fillRect(0, 0, 96, 96);
  }
  return smokePuffCanvas;
}

export function drawBreakableCrate(ctx: CanvasRenderingContext2D, c: BreakableCrate): void {
  if (!c.alive) return;
  const { x, y, w, h } = c;
  ctx.fillStyle = c.flash > 0 ? '#e8c48d' : '#6c4924';
  ctx.fillRect(x, y, w, h);
  ctx.fillStyle = c.flash > 0 ? '#f6dfb2' : '#b28046';
  ctx.fillRect(x + 3, y + 3, w - 6, h - 6);

  // Horizontal planks
  ctx.fillStyle = '#8b5e2e';
  ctx.fillRect(x + 3, y + 14, w - 6, 1.5);
  ctx.fillRect(x + 3, y + 28, w - 6, 1.5);

  // Diagonal brace & border
  ctx.strokeStyle = '#5c3b1a';
  ctx.lineWidth = 3;
  ctx.strokeRect(x + 1.5, y + 1.5, w - 3, h - 3);
  ctx.beginPath();
  ctx.moveTo(x + 5, y + 5);
  ctx.lineTo(x + w - 5, y + h - 5);
  ctx.stroke();

  // Subtle gold corner studs so players immediately recognize destructible loot crates
  ctx.fillStyle = '#e5b94c';
  ctx.fillRect(x + 3, y + 3, 4, 4);
  ctx.fillRect(x + w - 7, y + 3, 4, 4);
  ctx.fillRect(x + 3, y + h - 7, 4, 4);
  ctx.fillRect(x + w - 7, y + h - 7, 4, 4);

  // Cracks when damaged
  const dmg = 1 - c.hp / c.maxHp;
  if (dmg > 0.25) {
    ctx.strokeStyle = '#25170a';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(x + w * 0.3, y + h * 0.2);
    ctx.lineTo(x + w * 0.52, y + h * 0.5);
    ctx.lineTo(x + w * 0.4, y + h * 0.8);
    if (dmg > 0.55) {
      ctx.moveTo(x + w * 0.72, y + h * 0.24);
      ctx.lineTo(x + w * 0.52, y + h * 0.5);
      ctx.lineTo(x + w * 0.78, y + h * 0.72);
    }
    ctx.stroke();
  }
}

export function drawPickup(ctx: CanvasRenderingContext2D, p: Pickup, time: number): void {
  const by = p.grounded && !p.damaged ? Math.sin(time * 4 + p.bob) * 3.5 : 0;
  const cx = p.x;
  const cy = p.y - 12 + by;

  ctx.save();
  if (p.damaged) {
    ctx.globalAlpha = Math.min(1, p.life / 0.8) * (0.65 + 0.35 * Math.sin(time * 28));
  } else if (p.life < 3) {
    // Subtle blink/fade warning during final 3 seconds before despawn
    const blink = 0.35 + 0.65 * Math.abs(Math.sin(time * 12));
    ctx.globalAlpha = Math.min(1, p.life / 0.6) * blink;
  }

  // Parachute if airdropping
  if (p.parachute && !p.grounded) {
    ctx.strokeStyle = 'rgba(220,225,232,0.7)';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(cx - 14, cy - 22);
    ctx.lineTo(cx - 4, cy - 6);
    ctx.moveTo(cx + 14, cy - 22);
    ctx.lineTo(cx + 4, cy - 6);
    ctx.stroke();
    ctx.fillStyle = '#e5e7eb';
    ctx.beginPath();
    ctx.arc(cx, cy - 20, 16, Math.PI, Math.PI * 2);
    ctx.closePath();
    ctx.fill();
  }

  // Ground shadow
  if (p.grounded) {
    ctx.fillStyle = 'rgba(0,0,0,0.32)';
    ctx.fillRect(cx - 11, p.y - 2, 22, 3);
  }

  switch (p.kind) {
    case 'jetpack': {
      ctx.fillStyle = p.damaged ? '#52565e' : '#2f3742';
      ctx.fillRect(cx - 9, cy - 10, 7, 17);
      ctx.fillRect(cx + 2, cy - 10, 7, 17);
      ctx.fillStyle = p.damaged ? '#ff6a33' : '#22d3ee';
      ctx.fillRect(cx - 8, cy - 5, 5, 3);
      ctx.fillRect(cx + 3, cy - 5, 5, 3);
      ctx.fillStyle = '#181b20';
      ctx.fillRect(cx - 8, cy + 7, 5, 3);
      ctx.fillRect(cx + 3, cy + 7, 5, 3);
      if (!p.damaged) drawPickupLabel(ctx, cx, cy - 17, 'JETPACK', '#22d3ee');
      break;
    }
    case 'medkit': {
      ctx.fillStyle = '#f3f5f8';
      ctx.fillRect(cx - 10, cy - 8, 20, 16);
      ctx.strokeStyle = '#333b45';
      ctx.lineWidth = 1.5;
      ctx.strokeRect(cx - 10, cy - 8, 20, 16);
      ctx.fillStyle = '#ef4444';
      ctx.fillRect(cx - 2, cy - 5, 4, 10);
      ctx.fillRect(cx - 5, cy - 2, 10, 4);
      drawPickupLabel(ctx, cx, cy - 16, 'MEDKIT', '#4ade80');
      break;
    }
    case 'shield': {
      // Tactical Blue Shield crest (+50 Shield)
      ctx.fillStyle = '#1d4ed8';
      ctx.strokeStyle = '#7dd3fc';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(cx, cy - 10);
      ctx.lineTo(cx + 9, cy - 6);
      ctx.lineTo(cx + 7.5, cy + 3);
      ctx.lineTo(cx, cy + 10);
      ctx.lineTo(cx - 7.5, cy + 3);
      ctx.lineTo(cx - 9, cy - 6);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = '#38bdf8';
      ctx.beginPath();
      ctx.moveTo(cx, cy - 6.8);
      ctx.lineTo(cx + 5.5, cy - 4);
      ctx.lineTo(cx + 4.4, cy + 1.8);
      ctx.lineTo(cx, cy + 6.5);
      ctx.closePath();
      ctx.fill();

      ctx.fillStyle = '#e0f2fe';
      ctx.fillRect(cx - 1.2, cy - 3.5, 2.4, 7);
      ctx.fillRect(cx - 3.5, cy - 1.2, 7, 2.4);
      drawPickupLabel(ctx, cx, cy - 16, 'SHIELD +50', '#38bdf8');
      break;
    }
    case 'ammo': {
      ctx.fillStyle = '#3f4e32';
      ctx.fillRect(cx - 11, cy - 7, 22, 14);
      ctx.strokeStyle = '#1f2618';
      ctx.lineWidth = 1.5;
      ctx.strokeRect(cx - 11, cy - 7, 22, 14);
      ctx.fillStyle = '#f5b942';
      ctx.fillRect(cx - 7, cy - 2, 14, 3);
      drawPickupLabel(ctx, cx, cy - 15, 'AMMO', '#f5b942');
      break;
    }
    case 'grenade': {
      ctx.fillStyle = '#3c4c34';
      ctx.beginPath();
      ctx.arc(cx - 4, cy + 1, 6.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#182015';
      ctx.lineWidth = 1.4;
      ctx.stroke();
      ctx.fillStyle = '#f5b942';
      ctx.fillRect(cx - 8, cy, 8, 2);

      // Smoke canister companion icon
      ctx.fillStyle = '#334155';
      ctx.fillRect(cx + 2, cy - 6, 7, 13);
      ctx.fillStyle = '#38bdf8';
      ctx.fillRect(cx + 2, cy - 1, 7, 2.4);
      drawPickupLabel(ctx, cx, cy - 16, 'GRENADES [4/5]', '#fb923c');
      break;
    }
    case 'rare_weapon': {
      const wid = p.weaponId ?? 'sniper';
      ctx.fillStyle = 'rgba(15,18,24,0.82)';
      ctx.fillRect(cx - 20, cy - 9, 40, 18);
      ctx.strokeStyle = '#f5b942';
      ctx.lineWidth = 1.4;
      ctx.strokeRect(cx - 20, cy - 9, 40, 18);
      drawWeaponIcon(ctx, wid, cx, cy, 34, 14, '#ffe596');
      drawPickupLabel(ctx, cx, cy - 16, wid.toUpperCase(), '#ffd166');
      break;
    }
  }

  ctx.restore();
}

function drawPickupLabel(ctx: CanvasRenderingContext2D, x: number, y: number, text: string, color: string): void {
  ctx.font = '700 9px "Chakra Petch", Rajdhani, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'bottom';
  ctx.fillStyle = 'rgba(0,0,0,0.75)';
  ctx.fillText(text, x + 0.8, y + 0.8);
  ctx.fillStyle = color;
  ctx.fillText(text, x, y);
}

export function drawThrownKnife(ctx: CanvasRenderingContext2D, k: ThrownKnife, time: number): void {
  ctx.save();
  ctx.translate(k.x, k.y);
  ctx.rotate(k.rot);
  ctx.fillStyle = '#1c1f24';
  ctx.fillRect(-10, -2, 8, 4);
  ctx.fillStyle = '#f5b942';
  ctx.fillRect(-2, -3.5, 2, 7);
  ctx.fillStyle = '#e5ebf2';
  ctx.beginPath();
  ctx.moveTo(0, -2.2);
  ctx.lineTo(13, -1.5);
  ctx.lineTo(17, 0.2);
  ctx.lineTo(12, 2);
  ctx.lineTo(0, 2.2);
  ctx.closePath();
  ctx.fill();
  ctx.restore();

  if (k.state === 'stuck_world' || k.state === 'dropped') {
    const pulse = 0.45 + 0.45 * Math.sin(time * 7 + k.id);
    ctx.save();
    ctx.globalAlpha = pulse;
    ctx.strokeStyle = '#ffe082';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.arc(k.x, k.y, 10, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }
}

export function drawGrenade(ctx: CanvasRenderingContext2D, g: Grenade): void {
  ctx.save();
  ctx.translate(g.x, g.y);
  ctx.rotate(g.rot);
  if (g.kind === 'smoke') {
    ctx.fillStyle = '#334155';
    ctx.fillRect(-4, -6.5, 8, 13);
    ctx.strokeStyle = '#0f172a';
    ctx.lineWidth = 1.1;
    ctx.strokeRect(-4, -6.5, 8, 13);
    ctx.fillStyle = '#38bdf8';
    ctx.fillRect(-4, -1.5, 8, 3);
  } else {
    ctx.fillStyle = '#36472e';
    ctx.beginPath();
    ctx.arc(0, 0, 5.8, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#141d11';
    ctx.lineWidth = 1.1;
    ctx.stroke();
    ctx.fillStyle = g.fuse < 0.45 && Math.floor(g.fuse * 18) % 2 === 0 ? '#ff3b30' : '#f5b942';
    ctx.fillRect(-4, -1.1, 8, 2.2);
  }
  ctx.restore();
}

/**
 * Dense, 60 FPS smoke cloud using 6 blits of a single pre-baked radial puff canvas.
 * Drawn AFTER stickmen & name-tags so it physically obscures enemy silhouettes.
 */
export function drawSmokeCloud(ctx: CanvasRenderingContext2D, sc: SmokeCloud, time: number): void {
  const spr = getSmokePuffSprite();
  const age = sc.maxLife - sc.life;
  const grow = Math.min(1, age / 0.36);
  const fade = Math.min(1, sc.life / 1.35);
  const curR = sc.r * (0.35 + 0.65 * grow);
  if (curR <= 2 || fade <= 0.01) return;

  ctx.save();
  ctx.globalAlpha = fade * 0.96;

  // Dense core puff
  const coreD = curR * 2.15;
  ctx.drawImage(spr, sc.x - coreD * 0.5, sc.y - coreD * 0.5, coreD, coreD);

  // 5 slowly drifting outer lobes
  const lobes = 5;
  for (let i = 0; i < lobes; i++) {
    const baseA = (i * Math.PI * 2) / lobes + sc.id * 0.9;
    const a = baseA + Math.sin(time * 0.7 + i * 1.4) * 0.22;
    const dist = curR * (0.42 + 0.08 * Math.cos(time * 1.1 + i));
    const lx = sc.x + Math.cos(a) * dist;
    const ly = sc.y + Math.sin(a) * dist * 0.78;
    const d = curR * 1.62;
    ctx.drawImage(spr, lx - d * 0.5, ly - d * 0.5, d, d);
  }
  ctx.restore();
}

/** Falling tactical nuke warhead during a 5-kill-streak Nuke strike. */
export function drawNukeBomb(ctx: CanvasRenderingContext2D, b: NukeBomb): void {
  if (b.delay > 0) return;
  ctx.save();
  ctx.translate(b.x, b.y);
  ctx.rotate(b.rot);

  // Supersonic exhaust plume
  ctx.fillStyle = '#ff9f1c';
  ctx.beginPath();
  ctx.moveTo(-14, -3.5);
  ctx.lineTo(-28 - Math.random() * 10, 0);
  ctx.lineTo(-14, 3.5);
  ctx.closePath();
  ctx.fill();

  // Tail fins
  ctx.fillStyle = '#ef233c';
  ctx.beginPath();
  ctx.moveTo(-15, -4);
  ctx.lineTo(-19, -9.5);
  ctx.lineTo(-9, -4.5);
  ctx.closePath();
  ctx.fill();
  ctx.beginPath();
  ctx.moveTo(-15, 4);
  ctx.lineTo(-19, 9.5);
  ctx.lineTo(-9, 4.5);
  ctx.closePath();
  ctx.fill();

  // Heavy warhead body
  ctx.fillStyle = '#1e242d';
  ctx.strokeStyle = '#0b0d12';
  ctx.lineWidth = 1.4;
  ctx.beginPath();
  ctx.moveTo(-14, -5.5);
  ctx.lineTo(6, -5.5);
  ctx.quadraticCurveTo(17, -4.5, 19, 0);
  ctx.quadraticCurveTo(17, 4.5, 6, 5.5);
  ctx.lineTo(-14, 5.5);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  // Hazard nose stripe
  ctx.fillStyle = '#f5b942';
  ctx.fillRect(4, -5, 4.5, 10);

  ctx.restore();
}
