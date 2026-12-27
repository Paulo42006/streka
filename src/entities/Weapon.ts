import type { WeaponId } from '../core/types';

export type WeaponKind = 'rifle' | 'smg' | 'sniper' | 'shotgun' | 'pistol' | 'knife';

export interface WeaponDef {
  id: WeaponId;
  name: string;
  kind: WeaponKind;
  damage: number;
  headMult: number;
  interval: number; // seconds between shots
  auto: boolean;
  mag: number;
  reserve: number;
  reload: number;
  draw: number; // switch-in time
  spread: number; // base half-angle (rad)
  moveSpread: number; // extra at full run speed
  bloom: number; // added per shot
  maxBloom: number;
  pellets: number;
  speed: number; // projectile px/s
  range: number;
  falloffStart: number;
  falloffEnd: number;
  falloffMin: number;
  knockback: number; // velocity pushed into victim per hit
  killForce: number; // ragdoll impulse
  grip: number; // shoulder -> grip distance
  fore: number; // grip -> fore hand
  muzzle: number; // grip -> muzzle tip
  moveMult: number;
  shake: number;
  laser?: boolean;
}

const base = {
  headMult: 2.2,
  auto: false,
  pellets: 1,
  falloffStart: 600,
  falloffEnd: 1300,
  falloffMin: 0.7,
  moveMult: 1,
};

export const WEAPONS: Record<WeaponId, WeaponDef> = {
  ar: {
    ...base, id: 'ar', name: 'Assault Rifle', kind: 'rifle', damage: 28, headMult: 2.5, interval: 0.1, auto: true,
    mag: 30, reserve: 120, reload: 1.6, draw: 0.35, spread: 0.023, moveSpread: 0.038, bloom: 0.009, maxBloom: 0.072,
    speed: 2700, range: 1280, falloffStart: 540, falloffEnd: 1220, falloffMin: 0.56, knockback: 40, killForce: 700,
    grip: 10, fore: 11, muzzle: 28, moveMult: 0.94, shake: 0.12,
  },
  pistol: {
    ...base, id: 'pistol', name: '9mm Pistol', kind: 'pistol', damage: 34, interval: 0.17,
    mag: 12, reserve: 60, reload: 1.1, draw: 0.22, spread: 0.026, moveSpread: 0.032, bloom: 0.014, maxBloom: 0.06,
    speed: 2500, range: 920, falloffStart: 360, falloffEnd: 880, falloffMin: 0.54, knockback: 35, killForce: 600,
    grip: 16, fore: 0, muzzle: 15, moveMult: 1.06, shake: 0.1,
  },
  smg: {
    ...base, id: 'smg', name: 'SMG', kind: 'smg', damage: 25, interval: 0.065, auto: true,
    mag: 35, reserve: 140, reload: 1.45, draw: 0.3, spread: 0.041, moveSpread: 0.028, bloom: 0.007, maxBloom: 0.084,
    speed: 2500, range: 760, falloffStart: 260, falloffEnd: 720, falloffMin: 0.48, knockback: 25, killForce: 550,
    grip: 10, fore: 9, muzzle: 22, moveMult: 1.11, shake: 0.08,
  },
  lpistol: {
    ...base, id: 'lpistol', name: 'Light Pistol', kind: 'pistol', damage: 26, interval: 0.12,
    mag: 15, reserve: 75, reload: 0.9, draw: 0.18, spread: 0.028, moveSpread: 0.026, bloom: 0.012, maxBloom: 0.06,
    speed: 2500, range: 820, falloffStart: 300, falloffEnd: 780, falloffMin: 0.5, knockback: 25, killForce: 500,
    grip: 16, fore: 0, muzzle: 13, moveMult: 1.13, shake: 0.08,
  },
  sniper: {
    ...base, id: 'sniper', name: 'Bolt-Action Sniper', kind: 'sniper', damage: 80, headMult: 3, interval: 1.15,
    mag: 5, reserve: 20, reload: 2.3, draw: 0.5, spread: 0.004, moveSpread: 0.088, bloom: 0.046, maxBloom: 0.095,
    speed: 4200, range: 2350, falloffStart: 1350, falloffEnd: 2300, falloffMin: 0.78, knockback: 160, killForce: 1500,
    grip: 10, fore: 14, muzzle: 44, moveMult: 0.8, shake: 0.35, laser: true,
  },
  mpistol: {
    ...base, id: 'mpistol', name: 'Machine Pistol', kind: 'pistol', damage: 21, interval: 0.075, auto: true,
    mag: 18, reserve: 72, reload: 1.2, draw: 0.2, spread: 0.051, moveSpread: 0.026, bloom: 0.009, maxBloom: 0.084,
    speed: 2400, range: 640, falloffStart: 220, falloffEnd: 610, falloffMin: 0.46, knockback: 20, killForce: 500,
    grip: 16, fore: 0, muzzle: 15, moveMult: 1.07, shake: 0.07,
  },
  shotgun: {
    ...base, id: 'shotgun', name: 'Tactical Shotgun', kind: 'shotgun', damage: 15, headMult: 1.6, interval: 0.8,
    mag: 6, reserve: 30, reload: 2.1, draw: 0.4, spread: 0.146, moveSpread: 0.025, bloom: 0, maxBloom: 0, pellets: 8,
    speed: 2300, range: 460, falloffStart: 130, falloffEnd: 440, falloffMin: 0.22, knockback: 30, killForce: 1400,
    grip: 9, fore: 15, muzzle: 31, moveMult: 0.87, shake: 0.4,
  },
  revolver: {
    ...base, id: 'revolver', name: 'Heavy Revolver', kind: 'pistol', damage: 55, headMult: 2, interval: 0.42,
    mag: 6, reserve: 30, reload: 1.8, draw: 0.28, spread: 0.0155, moveSpread: 0.038, bloom: 0.035, maxBloom: 0.072,
    speed: 3000, range: 1180, falloffStart: 520, falloffEnd: 1120, falloffMin: 0.62, knockback: 100, killForce: 1000,
    grip: 16, fore: 0, muzzle: 20, moveMult: 0.96, shake: 0.25,
  },
  knife: {
    ...base, id: 'knife', name: 'Tactical Knife', kind: 'knife', damage: 55, headMult: 1, interval: 0.42,
    mag: 0, reserve: 0, reload: 0, draw: 0.15, spread: 0, moveSpread: 0, bloom: 0, maxBloom: 0,
    speed: 0, range: 52, knockback: 260, killForce: 900, grip: 14, fore: 0, muzzle: 20, moveMult: 1.18, shake: 0.15,
  },
};

export class WeaponState {
  def: WeaponDef;
  ammo: number;
  reserve: number;
  cooldown = 0;
  reloading = false;
  reloadT = 0;

  constructor(id: WeaponId) {
    this.def = WEAPONS[id];
    this.ammo = this.def.mag;
    this.reserve = this.def.reserve;
  }

  get isMelee(): boolean {
    return this.def.kind === 'knife';
  }

  canReload(): boolean {
    return !this.isMelee && !this.reloading && this.ammo < this.def.mag && this.reserve > 0;
  }

  startReload(): boolean {
    if (!this.canReload()) return false;
    this.reloading = true;
    this.reloadT = this.def.reload;
    return true;
  }

  finishReload(): void {
    const need = this.def.mag - this.ammo;
    const take = Math.min(need, this.reserve);
    this.ammo += take;
    this.reserve -= take;
    this.reloading = false;
  }

  cancelReload(): void {
    this.reloading = false;
  }

  get reloadProgress(): number {
    return this.reloading ? 1 - this.reloadT / this.def.reload : 0;
  }
}

// ---------------------------------------------------------------------------
// Weapon art: drawn in local space, origin at the grip, +x = barrel direction.
// Shared by the in-world renderer, HUD and menu icons.

type Poly = number[];

function poly(ctx: CanvasRenderingContext2D, p: Poly): void {
  ctx.moveTo(p[0], p[1]);
  for (let i = 2; i < p.length; i += 2) ctx.lineTo(p[i], p[i + 1]);
  ctx.closePath();
}

export function drawWeapon(ctx: CanvasRenderingContext2D, id: WeaponId, fill = '#15171c', detail = '#3d434d'): void {
  ctx.fillStyle = fill;
  ctx.beginPath();
  switch (id) {
    case 'ar':
      poly(ctx, [-17, -2, -6, -3.2, -6, 2.6, -17, 4.2]); // stock
      ctx.rect(-6, -3.5, 22, 6); // receiver
      ctx.rect(10, -3.3, 10, 5); // handguard
      ctx.rect(16, -2, 11, 2.4); // barrel
      ctx.rect(26, -2.6, 2.5, 3.6); // muzzle
      poly(ctx, [3, 2.4, 8, 2.4, 10.5, 11, 5.5, 11.6]); // mag
      poly(ctx, [-3, 2, 1, 2, 0, 8.5, -4, 8]); // grip
      ctx.rect(0, -5.6, 10, 2.2); // rail/sight
      break;
    case 'smg':
      ctx.rect(-12, -2, 8, 1.6);
      ctx.rect(-12, -2, 1.8, 5.5);
      ctx.rect(-4, -3, 18, 6);
      ctx.rect(14, -1.8, 8, 2.4);
      ctx.rect(5, 2.8, 3.6, 10);
      poly(ctx, [-2, 2.5, 2, 2.5, 1, 8.5, -3, 8]);
      ctx.rect(2, -4.8, 6, 2);
      break;
    case 'sniper':
      poly(ctx, [-21, -2, -8, -3, -8, 3, -14, 3, -21, 5.5]);
      ctx.rect(-8, -3, 24, 5.5);
      ctx.rect(16, -1.6, 25, 2.2);
      ctx.rect(40, -2.5, 4.5, 3.9);
      ctx.rect(-1, -9.5, 15, 4); // scope
      ctx.rect(-3, -9, 2.5, 3);
      ctx.rect(13, -9, 2.5, 3);
      ctx.rect(2, -5.6, 2, 2.6);
      ctx.rect(9, -5.6, 2, 2.6);
      ctx.rect(4, 2.4, 5, 4);
      poly(ctx, [-4, 2, 0, 2, -1, 8.5, -5, 8]);
      break;
    case 'shotgun':
      poly(ctx, [-17, -1.5, -5, -3.2, -5, 3, -17, 5]);
      ctx.rect(-5, -3.6, 14, 6.6);
      ctx.rect(9, -3.2, 21, 2.8);
      ctx.rect(9, 0, 16, 2.4);
      ctx.rect(13, -0.6, 9, 4.4); // pump
      poly(ctx, [-3, 2.5, 1, 2.5, 0, 8.5, -4, 8]);
      break;
    case 'pistol':
      ctx.rect(-3, -4, 18, 4.6);
      ctx.rect(-2, 0, 10, 2.4);
      poly(ctx, [-2.5, 0.5, 3, 0.5, 1.5, 8.5, -4, 8.5]);
      break;
    case 'lpistol':
      ctx.rect(-2, -3.6, 15, 4);
      ctx.rect(-1.5, 0, 8, 2);
      poly(ctx, [-2, 0.3, 2.5, 0.3, 1.2, 7.5, -3.2, 7.5]);
      break;
    case 'mpistol':
      ctx.rect(-3, -4, 17, 4.6);
      ctx.rect(13, -3, 3, 2.4);
      ctx.rect(-2, 0, 9, 2.4);
      poly(ctx, [-2.5, 0.5, 3, 0.5, 1.5, 8.5, -4, 8.5]);
      ctx.rect(-3, 8, 4.4, 6.5); // extended mag
      break;
    case 'revolver':
      ctx.rect(5, -3.4, 16, 3.4);
      ctx.rect(-3, -4.2, 9, 5);
      ctx.roundRect(0, -5, 8, 6.4, 2);
      poly(ctx, [-3, 0, 2, 0, -0.5, 8.5, -5.5, 8]);
      ctx.rect(-5, -6, 3, 2.5); // hammer
      break;
    case 'knife':
      ctx.rect(-7, -1.8, 9, 3.6);
      ctx.rect(2, -3.2, 1.6, 6.4);
      break;
  }
  ctx.fill();

  if (id === 'knife') {
    ctx.fillStyle = fill === '#15171c' ? '#cfd6de' : fill;
    ctx.beginPath();
    poly(ctx, [3.6, -1.9, 17, -1.6, 21, 0.4, 17, 1.6, 3.6, 1.9]);
    ctx.fill();
    return;
  }
  // subtle top highlight
  ctx.fillStyle = detail;
  if (id === 'ar') ctx.fillRect(-5, -3.5, 20, 1);
  else if (id === 'smg') ctx.fillRect(-3, -3, 16, 1);
  else if (id === 'sniper') {
    ctx.fillRect(-7, -3, 22, 1);
    ctx.fillRect(0, -9.5, 13, 1);
  } else if (id === 'shotgun') {
    ctx.fillRect(-4, -3.6, 12, 1);
    for (let i = 0; i < 3; i++) ctx.fillRect(14.5 + i * 2.5, -0.4, 1, 4);
  } else ctx.fillRect(-2, -4, 14, 1);
}

/** Bounding box (local units) per weapon for HUD/menu icon fitting. */
export const WEAPON_BOUNDS: Record<WeaponId, [number, number, number, number]> = {
  ar: [-17, -6, 29, 12],
  smg: [-12, -5, 22, 13],
  sniper: [-21, -10, 45, 9],
  shotgun: [-17, -4, 30, 9],
  pistol: [-4, -4, 15, 9],
  lpistol: [-3.5, -4, 13, 8],
  mpistol: [-4, -4, 16, 15],
  revolver: [-5.5, -6, 21, 9],
  knife: [-7, -3.5, 21, 3.5],
};

export function drawWeaponIcon(
  ctx: CanvasRenderingContext2D,
  id: WeaponId,
  cx: number,
  cy: number,
  maxW: number,
  maxH: number,
  color = '#e9edf2',
): void {
  const [x0, y0, x1, y1] = WEAPON_BOUNDS[id];
  const s = Math.min(maxW / (x1 - x0), maxH / (y1 - y0));
  ctx.save();
  ctx.translate(cx - ((x0 + x1) / 2) * s, cy - ((y0 + y1) / 2) * s);
  ctx.scale(s, s);
  drawWeapon(ctx, id, color, 'rgba(0,0,0,0.25)');
  ctx.restore();
}
