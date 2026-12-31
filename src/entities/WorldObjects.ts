import type { Solid } from '../core/Physics';
import type { GrenadeKind, TeamId, Vec2, WeaponId } from '../core/types';
import { drawCrouchCoverRim } from '../maps/MapBase';
import { drawWeaponIcon, isPowerWeapon } from './Weapon';

export type PickupKind = 'jetpack' | 'medkit' | 'ammo' | 'grenade' | 'rare_weapon' | 'shield' | 'turret';

export const TURRET_LIFETIME = 20.0;
export const TURRET_MAX_HP = 150;
export const TURRET_DECAY_PER_SEC = TURRET_MAX_HP / TURRET_LIFETIME; // 7.5 HP/s proportional to 20s timer
export const TURRET_RANGE = 540;
export const TURRET_DAMAGE = 20;
export const TURRET_LOCK_DELAY = 0.35;
export const TURRET_BURST_COUNT = 3;
export const TURRET_BURST_INTERVAL = 0.14;
export const TURRET_BURST_PAUSE = 0.42;
export const TURRET_HEAD_Y_OFF = 28;
export const TURRET_HITBOX_W = 34;
export const TURRET_HITBOX_H = 38;

export interface SentryTurret {
  id: number;
  ownerId: number;
  team: TeamId;
  /** Horizontal center X; bottom tripod feet rest at Y. */
  x: number;
  y: number;
  aim: number;
  hp: number;
  maxHp: number;
  life: number;
  maxLife: number;
  targetId: number;
  lockT: number;
  burstLeft: number;
  fireCd: number;
  muzzleT: number;
  flash: number;
  smokeT: number;
  laserEndX: number;
  laserEndY: number;
  locked: boolean;
}

export const GRENADE_THROW_SPEED = 700;
export const AIRDROP_CRATE_W = 40;
export const AIRDROP_CRATE_H = 36;
export const AIRDROP_CRATE_MAX_HP = 90;
export const AIRDROP_BALLOON_OFFSET_Y = 38;
export const AIRDROP_BALLOON_RADIUS = 21;
export const AIRDROP_FALL_IMPACT_DAMAGE = 40; // ~44% of maxHp when popped crate slams ground

export interface AirdropCrate {
  id: number;
  /** Horizontal center X. */
  x: number;
  /** Bottom Y (rests on ground at y; crate box is [x - w/2, y - h, w, h]). */
  y: number;
  vx: number;
  vy: number;
  w: number;
  h: number;
  hp: number;
  maxHp: number;
  balloonAlive: boolean;
  grounded: boolean;
  flash: number;
  swayPhase: number;
  life: number;
  lootKind: PickupKind;
  lootWeaponId?: WeaponId;
}

export function getAirdropBalloonPos(a: AirdropCrate, time: number): { x: number; y: number; r: number } {
  const sway = a.balloonAlive && !a.grounded ? Math.sin(time * 2.6 + a.swayPhase) * 6 : 0;
  return {
    x: a.x + sway,
    y: a.y - a.h - AIRDROP_BALLOON_OFFSET_Y,
    r: AIRDROP_BALLOON_RADIUS,
  };
}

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
  /** Preserved ammo/fuel count when a player drops or swaps a weapon onto the floor. */
  weaponAmmo?: number;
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
  /** Optional client-side correlation nonce for optimistic non-host knife prediction. */
  clientNonce?: number;
  /** True only for a non-host client's local predicted visual knife before host confirmation. */
  predicted?: boolean;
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
  bounces: number;
  /** Optional client-side correlation nonce for optimistic non-host grenade prediction. */
  clientNonce?: number;
  /** True only for a non-host client's local predicted visual grenade before host confirmation. */
  predicted?: boolean;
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

export interface FlagState {
  team: 1 | 2;
  homeX: number;
  homeY: number;
  x: number;
  y: number;
  carrierId: number; // -1 when at base or dropped
  atBase: boolean;
  dropT: number; // countdown seconds until auto-return when dropped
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

  // Horizontal planks scaled cleanly to CROUCH_COVER_HEIGHT (36px)
  ctx.fillStyle = '#8b5e2e';
  ctx.fillRect(x + 3, y + Math.round(h * 0.35), w - 6, 1.5);
  ctx.fillRect(x + 3, y + Math.round(h * 0.68), w - 6, 1.5);

  // Diagonal brace & border
  ctx.strokeStyle = '#5c3b1a';
  ctx.lineWidth = 3;
  ctx.strokeRect(x + 1.5, y + 1.5, w - 3, h - 3);
  ctx.beginPath();
  ctx.moveTo(x + 5, y + 5);
  ctx.lineTo(x + w - 5, y + h - 5);
  ctx.stroke();

  // Crisp top peek-cover bevel rim + subtle gold corner studs for destructible loot crates
  drawCrouchCoverRim(ctx, c, '#e2be78', 'rgba(255,248,224,0.82)');
  ctx.fillStyle = '#e5b94c';
  ctx.fillRect(x + 3, y + 4, 4, 4);
  ctx.fillRect(x + w - 7, y + 4, 4, 4);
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

/** Blue tactical airdrop supply crate suspended from a shootable buoyant balloon. */
export function drawAirdropCrate(ctx: CanvasRenderingContext2D, a: AirdropCrate, time: number): void {
  const left = a.x - a.w / 2;
  const top = a.y - a.h;
  const dmg = 1 - Math.max(0, a.hp) / a.maxHp;

  ctx.save();
  if (a.grounded && a.life < 4) {
    ctx.globalAlpha = 0.4 + 0.6 * Math.abs(Math.sin(time * 10));
  }

  // Shootable buoyant balloon + taut suspension cords when intact
  if (a.balloonAlive) {
    const bp = getAirdropBalloonPos(a, time);
    const knotY = bp.y + bp.r - 1;

    // Taut cords tied from balloon knot to the crate's upper corners
    ctx.strokeStyle = 'rgba(226, 232, 240, 0.82)';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(bp.x - 2, knotY);
    ctx.lineTo(left + 5, top + 2);
    ctx.moveTo(bp.x + 2, knotY);
    ctx.lineTo(left + a.w - 5, top + 2);
    ctx.stroke();

    // Balloon knot
    ctx.fillStyle = '#e2e8f0';
    ctx.fillRect(bp.x - 3, knotY - 1, 6, 3);

    // Buoyant balloon envelope (high-contrast bright crimson-orange with crisp white vertical stripe & specular)
    ctx.fillStyle = '#ef4444';
    ctx.beginPath();
    ctx.ellipse(bp.x, bp.y, bp.r * 0.92, bp.r * 1.06, 0, 0, Math.PI * 2);
    ctx.fill();

    // Center white panel stripe so balloon pops against every map sky (Industrial, Desert, Meadow, Sandbox)
    ctx.fillStyle = '#f8fafc';
    ctx.beginPath();
    ctx.ellipse(bp.x, bp.y, bp.r * 0.36, bp.r * 1.03, 0, 0, Math.PI * 2);
    ctx.fill();

    // Dark outline + crisp highlight crescent
    ctx.strokeStyle = '#7f1d1d';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.ellipse(bp.x, bp.y, bp.r * 0.92, bp.r * 1.06, 0, 0, Math.PI * 2);
    ctx.stroke();

    ctx.fillStyle = 'rgba(255,255,255,0.55)';
    ctx.beginPath();
    ctx.ellipse(bp.x - bp.r * 0.36, bp.y - bp.r * 0.36, 4.2, 7.2, -0.35, 0, Math.PI * 2);
    ctx.fill();
  }

  // Ground shadow
  if (a.grounded) {
    ctx.fillStyle = 'rgba(0,0,0,0.34)';
    ctx.fillRect(left - 2, a.y - 2, a.w + 4, 4);
  }

  // Blue tactical supply crate body
  ctx.fillStyle = a.flash > 0 ? '#bfdbfe' : '#1e3a8a';
  ctx.fillRect(left, top, a.w, a.h);
  ctx.fillStyle = a.flash > 0 ? '#eff6ff' : '#2563eb';
  ctx.fillRect(left + 3, top + 3, a.w - 6, a.h - 6);

  // Recessed armored center plate
  ctx.fillStyle = a.flash > 0 ? '#dbeafe' : '#1d4ed8';
  ctx.fillRect(left + 6, top + 6, a.w - 12, a.h - 12);

  // Tactical white/sky-blue supply chevron & horizontal latch bar
  ctx.fillStyle = '#93c5fd';
  ctx.fillRect(left + 3, top + a.h * 0.47, a.w - 6, 3);
  ctx.fillStyle = '#f8fafc';
  ctx.fillRect(a.x - 4, top + a.h * 0.42, 8, 6);

  // Corner steel brackets
  ctx.fillStyle = '#38bdf8';
  ctx.fillRect(left + 2, top + 2, 5, 5);
  ctx.fillRect(left + a.w - 7, top + 2, 5, 5);
  ctx.fillRect(left + 2, top + a.h - 7, 5, 5);
  ctx.fillRect(left + a.w - 7, top + a.h - 7, 5, 5);

  ctx.strokeStyle = '#0f172a';
  ctx.lineWidth = 2;
  ctx.strokeRect(left + 1, top + 1, a.w - 2, a.h - 2);

  // Visible damage cracks (after balloon-pop fall impact or direct gunfire)
  if (dmg > 0.18) {
    ctx.strokeStyle = '#0b1120';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(left + a.w * 0.25, top + 5);
    ctx.lineTo(left + a.w * 0.48, top + a.h * 0.48);
    ctx.lineTo(left + a.w * 0.34, top + a.h - 5);
    if (dmg > 0.4) {
      ctx.moveTo(left + a.w * 0.78, top + 6);
      ctx.lineTo(left + a.w * 0.52, top + a.h * 0.52);
      ctx.lineTo(left + a.w * 0.82, top + a.h - 6);
    }
    if (dmg > 0.65) {
      ctx.moveTo(left + 6, top + a.h * 0.62);
      ctx.lineTo(left + a.w * 0.52, top + a.h * 0.52);
    }
    ctx.stroke();

    // Compact HP bar above crate once damaged
    const bw = 34;
    const bx = a.x - bw / 2;
    const by = top - 8;
    ctx.fillStyle = 'rgba(0,0,0,0.72)';
    ctx.fillRect(bx, by, bw, 4);
    ctx.fillStyle = dmg > 0.6 ? '#f87171' : '#38bdf8';
    ctx.fillRect(bx, by, bw * Math.max(0, a.hp / a.maxHp), 4);
  }

  ctx.restore();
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
    if (p.kind === 'rare_weapon') {
      const shadowScale = 1 - Math.max(0, by + 3.5) * 0.03;
      ctx.fillStyle = 'rgba(0,0,0,0.28)';
      ctx.beginPath();
      ctx.ellipse(cx, p.y - 1, 16 * shadowScale, 2.8 * shadowScale, 0, 0, Math.PI * 2);
      ctx.fill();
    } else {
      ctx.fillStyle = 'rgba(0,0,0,0.32)';
      ctx.fillRect(cx - 11, p.y - 2, 22, 3);
    }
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
    case 'turret': {
      // Deployable Automatic Sentry Turret pickup icon
      ctx.strokeStyle = '#64748b';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(cx, cy + 1);
      ctx.lineTo(cx - 8, cy + 9);
      ctx.moveTo(cx, cy + 1);
      ctx.lineTo(cx + 8, cy + 9);
      ctx.moveTo(cx, cy + 1);
      ctx.lineTo(cx, cy + 9);
      ctx.stroke();
      ctx.fillStyle = '#1e293b';
      ctx.strokeStyle = '#94a3b8';
      ctx.lineWidth = 1.3;
      ctx.fillRect(cx - 8, cy - 7, 15, 9);
      ctx.strokeRect(cx - 8, cy - 7, 15, 9);
      ctx.fillStyle = '#f59e0b';
      ctx.fillRect(cx - 6, cy - 5, 6, 2.5);
      ctx.fillStyle = '#cbd5e1';
      ctx.fillRect(cx + 7, cy - 4.5, 7, 3.2);
      ctx.fillStyle = '#ef4444';
      ctx.fillRect(cx + 1, cy - 5.5, 3, 2);
      drawPickupLabel(ctx, cx, cy - 16, 'SENTRY TURRET', '#f59e0b');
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
      const isPower = isPowerWeapon(wid);
      drawWeaponIcon(ctx, wid, cx, cy, isPower ? 52 : 46, isPower ? 22 : 20, 'rich');
      const shortName =
        wid === 'gl' ? 'GRENADE LAUNCHER' :
        wid === 'flamer' ? 'FLAMETHROWER' :
        wid === 'rpg' ? 'ROCKET LAUNCHER' :
        wid === 'lpistol' ? 'SILENCED' :
        wid === 'mpistol' ? 'AUTO PISTOL' :
        wid === 'deagle' ? 'DEAGLE' :
        wid.toUpperCase();
      drawPickupLabel(ctx, cx, cy - 16, shortName, isPower ? '#fb923c' : '#ffd166');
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

/** Glowing CTF team base pad & vertical beacon (zero shadowBlur/per-frame gradients). */
export function drawFlagBase(ctx: CanvasRenderingContext2D, flag: FlagState, time: number): void {
  const col = flag.team === 1 ? '#ff4d4f' : '#3d8bff';
  const soft = flag.team === 1 ? 'rgba(255,77,79,0.16)' : 'rgba(61,139,255,0.16)';
  const pulse = 0.72 + 0.28 * Math.sin(time * 4.2 + flag.team);
  const bx = flag.homeX;
  const by = flag.homeY;

  ctx.save();
  // Soft vertical team beacon
  ctx.globalAlpha = flag.atBase ? 0.85 * pulse : 0.42 * pulse;
  ctx.fillStyle = soft;
  ctx.fillRect(bx - 22, by - 72, 44, 72);
  ctx.fillRect(bx - 12, by - 96, 24, 96);

  // Base steel pad
  ctx.globalAlpha = 1;
  ctx.fillStyle = '#181c24';
  ctx.fillRect(bx - 26, by - 5, 52, 5);
  ctx.fillStyle = col;
  ctx.fillRect(bx - 22, by - 3, 44, 2.5);

  // Base label
  ctx.font = '700 9.5px "Chakra Petch", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'bottom';
  ctx.fillStyle = col;
  ctx.fillText(flag.team === 1 ? 'RED BASE' : 'BLUE BASE', bx, by - 74);
  ctx.restore();
}

/** Waving CTF flag in the world (either planted at base or dropped on the ground). */
export function drawWorldFlag(ctx: CanvasRenderingContext2D, flag: FlagState, time: number): void {
  if (flag.carrierId >= 0) return;
  const col = flag.team === 1 ? '#ff4d4f' : '#3d8bff';
  const hi = flag.team === 1 ? '#ff8587' : '#7ab8ff';
  const x = flag.x;
  const y = flag.y;
  const wave1 = Math.sin(time * 8 + flag.team) * 3.2;
  const wave2 = Math.cos(time * 9.5 + flag.team) * 4.4;
  const dir = flag.team === 1 ? 1 : -1;

  ctx.save();
  // Pole
  ctx.strokeStyle = '#d4dae4';
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.lineTo(x, y - 54);
  ctx.stroke();

  // Gold finial orb
  ctx.fillStyle = '#f5b942';
  ctx.beginPath();
  ctx.arc(x, y - 55.5, 3.2, 0, Math.PI * 2);
  ctx.fill();

  // Waving pennant cloth
  ctx.fillStyle = col;
  ctx.beginPath();
  ctx.moveTo(x, y - 52);
  ctx.quadraticCurveTo(x + dir * 16, y - 54 + wave1, x + dir * 34, y - 48 + wave2);
  ctx.lineTo(x + dir * 27, y - 40 + wave2 * 0.8);
  ctx.lineTo(x + dir * 34, y - 32 + wave2);
  ctx.quadraticCurveTo(x + dir * 16, y - 34 + wave1, x, y - 32);
  ctx.closePath();
  ctx.fill();

  // Inner highlight stripe
  ctx.strokeStyle = hi;
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  ctx.moveTo(x + dir * 2, y - 42);
  ctx.quadraticCurveTo(x + dir * 14, y - 43 + wave1, x + dir * 25, y - 40 + wave2 * 0.8);
  ctx.stroke();

  // Auto-return ring & countdown if dropped away from base
  if (!flag.atBase && flag.dropT > 0) {
    const pct = Math.max(0, Math.min(1, flag.dropT / 14));
    ctx.strokeStyle = 'rgba(0,0,0,0.6)';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(x, y - 66, 9, 0, Math.PI * 2);
    ctx.stroke();
    ctx.strokeStyle = col;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(x, y - 66, 9, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * pct);
    ctx.stroke();
  }
  ctx.restore();
}

/** Enemy flag visually mounted on the carrier stickman's back, fluttering with movement. */
export function drawCarriedFlag(
  ctx: CanvasRenderingContext2D,
  neck: Vec2,
  hip: Vec2,
  facing: number,
  team: 1 | 2,
  vx: number,
  time: number,
): void {
  const col = team === 1 ? '#ff4d4f' : '#3d8bff';
  const hi = team === 1 ? '#ff8e90' : '#80bcff';
  const bx = (neck.x + hip.x) * 0.5 - facing * 4;
  const by = (neck.y + hip.y) * 0.5 + 2;
  const topX = bx - facing * 10;
  const topY = by - 36;
  const trail = -facing * (14 + Math.min(14, Math.abs(vx) / 22));
  const wave = Math.sin(time * 12) * 3.5;

  ctx.save();
  ctx.strokeStyle = '#e2e8f0';
  ctx.lineWidth = 2.4;
  ctx.beginPath();
  ctx.moveTo(bx, by + 4);
  ctx.lineTo(topX, topY);
  ctx.stroke();

  ctx.fillStyle = '#f5b942';
  ctx.beginPath();
  ctx.arc(topX, topY - 1.5, 2.5, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = col;
  ctx.beginPath();
  ctx.moveTo(topX, topY + 1);
  ctx.quadraticCurveTo(topX + trail * 0.55, topY + wave, topX + trail, topY + 5 + wave);
  ctx.lineTo(topX + trail * 0.8, topY + 11 + wave * 0.7);
  ctx.lineTo(topX + trail, topY + 17 + wave);
  ctx.quadraticCurveTo(topX + trail * 0.55, topY + 15 + wave, topX + facing * 1.5, topY + 16);
  ctx.closePath();
  ctx.fill();

  ctx.strokeStyle = hi;
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  ctx.moveTo(topX, topY + 9);
  ctx.quadraticCurveTo(topX + trail * 0.5, topY + 8 + wave, topX + trail * 0.78, topY + 11 + wave * 0.7);
  ctx.stroke();
  ctx.restore();
}

/**
 * Renders a crisp 2D tactical tripod + rotating barrel Automatic Sentry Turret
 * with team-colored accent/LED, lock-on laser glint, muzzle flash, and diegetic HP/timer bar.
 * Zero shadowBlur / zero per-frame gradients.
 */
export function drawSentryTurret(
  ctx: CanvasRenderingContext2D,
  t: SentryTurret,
  time: number,
  isFriendly: boolean,
  preview = false,
): void {
  const accent = t.team === 1 ? '#ff4d4f' : t.team === 2 ? '#3d8bff' : isFriendly ? '#4ade80' : '#f59e0b';
  const hx = t.x;
  const hy = t.y - TURRET_HEAD_Y_OFF;

  ctx.save();
  if (preview) {
    ctx.globalAlpha = 0.56 + 0.14 * Math.sin(time * 16);
  }

  // Subtle targeting laser glint when locking onto or firing at an enemy
  if (t.locked && (t.laserEndX !== 0 || t.laserEndY !== 0)) {
    ctx.strokeStyle = t.team === 1 ? 'rgba(255,77,79,0.42)' : t.team === 2 ? 'rgba(61,139,255,0.42)' : 'rgba(245,185,66,0.42)';
    ctx.lineWidth = 1.3;
    ctx.beginPath();
    ctx.moveTo(hx + Math.cos(t.aim) * 24, hy + Math.sin(t.aim) * 24);
    ctx.lineTo(t.laserEndX, t.laserEndY);
    ctx.stroke();

    // Small crisp glint dot on lock point
    ctx.fillStyle = accent;
    ctx.beginPath();
    ctx.arc(t.laserEndX, t.laserEndY, 2.4, 0, Math.PI * 2);
    ctx.fill();
  }

  // Ground contact shadow
  ctx.fillStyle = 'rgba(0,0,0,0.34)';
  ctx.beginPath();
  ctx.ellipse(t.x, t.y - 1, 19.5, 3.4, 0, 0, Math.PI * 2);
  ctx.fill();

  // Taller armored tripod legs planted cleanly on ground y
  ctx.strokeStyle = t.flash > 0 ? '#e2e8f0' : '#334155';
  ctx.lineWidth = 3.4;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(hx, hy + 6);
  ctx.lineTo(t.x - 16, t.y - 1);
  ctx.moveTo(hx, hy + 6);
  ctx.lineTo(t.x + 16, t.y - 1);
  ctx.moveTo(hx, hy + 7);
  ctx.lineTo(t.x, t.y - 1);
  ctx.stroke();

  // Tripod cross-brace
  ctx.strokeStyle = '#475569';
  ctx.lineWidth = 1.8;
  ctx.beginPath();
  ctx.moveTo(t.x - 9.5, t.y - 11);
  ctx.lineTo(t.x + 9.5, t.y - 11);
  ctx.stroke();

  // Foot pads
  ctx.fillStyle = '#0f172a';
  ctx.fillRect(t.x - 18.5, t.y - 3, 5.5, 3);
  ctx.fillRect(t.x + 13, t.y - 3, 5.5, 3);
  ctx.fillRect(t.x - 2.75, t.y - 3, 5.5, 3);

  // Swivel neck collar
  ctx.fillStyle = '#475569';
  ctx.fillRect(hx - 5, hy + 2, 10, 7);
  ctx.fillStyle = accent;
  ctx.fillRect(hx - 4, hy + 4.5, 8, 2.2);

  // Rotating turret head & twin-rail barrel
  ctx.save();
  ctx.translate(hx, hy);
  ctx.rotate(t.aim);

  // Recoil kick when muzzleT > 0
  const kick = t.muzzleT > 0 ? -3.0 : 0;

  // Main housing
  ctx.fillStyle = t.flash > 0 ? '#f8fafc' : '#1e293b';
  ctx.strokeStyle = '#64748b';
  ctx.lineWidth = 1.4;
  ctx.fillRect(-12 + kick, -8, 22, 14.5);
  ctx.strokeRect(-12 + kick, -8, 22, 14.5);

  // Team accent armor plate
  ctx.fillStyle = accent;
  ctx.fillRect(-10 + kick, -5.8, 10, 3.6);

  // Ammo drum underneath
  ctx.fillStyle = '#0f172a';
  ctx.fillRect(-5.5 + kick, 5, 11, 5);

  // Barrel shroud + muzzle brake
  ctx.fillStyle = '#475569';
  ctx.fillRect(10 + kick, -3.8, 14, 6);
  ctx.fillStyle = '#cbd5e1';
  ctx.fillRect(11 + kick, -2.2, 15, 2.6);
  ctx.fillStyle = '#1e293b';
  ctx.fillRect(24 + kick, -4.2, 3.2, 6.8);

  // Sensor optic LED (blinks steadily while scanning, bright solid when locked)
  const ledOn = t.locked || Math.sin(time * 8 + t.id) > 0;
  ctx.fillStyle = ledOn ? (t.locked ? '#ff3b47' : accent) : '#1e293b';
  ctx.fillRect(4.5 + kick, -6.2, 3.8, 2.6);

  // Crisp muzzle flash burst
  if (t.muzzleT > 0) {
    ctx.fillStyle = '#fef08a';
    ctx.beginPath();
    ctx.moveTo(27 + kick, -1);
    ctx.lineTo(41 + kick, -6.5);
    ctx.lineTo(36.5 + kick, -1);
    ctx.lineTo(42 + kick, 4.8);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(27 + kick, -2.2, 6.5, 3);
  }
  ctx.restore();

  // Diegetic compact HP & timer bar directly above taller turret head
  const bw = 40;
  const bx = t.x - bw / 2;
  const by = hy - 20;
  const hpFrac = Math.max(0, Math.min(1, t.hp / Math.max(1, t.maxHp)));
  ctx.fillStyle = 'rgba(10,12,18,0.82)';
  ctx.fillRect(bx - 1, by - 1, bw + 2, 6);
  ctx.fillStyle = hpFrac > 0.45 ? accent : hpFrac > 0.22 ? '#f59e0b' : '#ef4444';
  ctx.fillRect(bx, by, bw * hpFrac, 4);

  // Compact remaining seconds tag (or DEPLOYING cue for optimistic non-host preview)
  ctx.font = '700 9px "Chakra Petch", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'bottom';
  if (preview) {
    ctx.fillStyle = '#fde047';
    ctx.fillText('DEPLOYING...', t.x, by - 2);
  } else {
    ctx.fillStyle = t.life <= 4.0 ? '#fca5a5' : '#cbd5e1';
    ctx.fillText(`${Math.ceil(Math.max(0, t.life))}s`, t.x, by - 2);
  }

  ctx.restore();
}
