import type { WeaponId } from '../core/types';
import { resolveSkinColor } from '../data/skins';

export type WeaponKind = 'rifle' | 'smg' | 'sniper' | 'shotgun' | 'pistol' | 'knife' | 'launcher' | 'flamer';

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
  /** True for limited-ammo map-pickup Power Weapons (non-reloadable, never auto-swapped when empty). */
  powerWeapon?: boolean;
  /** Splash explosion radius (px) for explosive power weapons (`gl`, `rpg`). */
  splashRadius?: number;
  /** Self-damage multiplier on splash (0..1) for explosive power weapons. */
  selfDamageMult?: number;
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
    grip: 10, fore: 11, muzzle: 30, moveMult: 0.94, shake: 0.12,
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
    grip: 10, fore: 9, muzzle: 23, moveMult: 1.11, shake: 0.08,
  },
  lpistol: {
    ...base, id: 'lpistol', name: 'Silenced Pistol', kind: 'pistol', damage: 26, interval: 0.12,
    mag: 15, reserve: 75, reload: 0.9, draw: 0.18, spread: 0.025, moveSpread: 0.024, bloom: 0.011, maxBloom: 0.056,
    speed: 2500, range: 820, falloffStart: 300, falloffEnd: 780, falloffMin: 0.5, knockback: 25, killForce: 500,
    grip: 16, fore: 0, muzzle: 19, moveMult: 1.13, shake: 0.07,
  },
  sniper: {
    ...base, id: 'sniper', name: 'Bolt-Action Sniper', kind: 'sniper', damage: 80, headMult: 3, interval: 1.15,
    mag: 5, reserve: 20, reload: 2.3, draw: 0.5, spread: 0.004, moveSpread: 0.088, bloom: 0.046, maxBloom: 0.095,
    speed: 4200, range: 2350, falloffStart: 1350, falloffEnd: 2300, falloffMin: 0.78, knockback: 160, killForce: 1500,
    grip: 10, fore: 14, muzzle: 47, moveMult: 0.8, shake: 0.35,
  },
  mpistol: {
    ...base, id: 'mpistol', name: 'Machine Pistol', kind: 'pistol', damage: 21, interval: 0.075, auto: true,
    mag: 18, reserve: 72, reload: 1.2, draw: 0.2, spread: 0.051, moveSpread: 0.026, bloom: 0.009, maxBloom: 0.084,
    speed: 2400, range: 640, falloffStart: 220, falloffEnd: 610, falloffMin: 0.46, knockback: 20, killForce: 500,
    grip: 16, fore: 0, muzzle: 17, moveMult: 1.07, shake: 0.07,
  },
  shotgun: {
    ...base, id: 'shotgun', name: 'Tactical Shotgun', kind: 'shotgun', damage: 16, headMult: 1.6, interval: 0.72,
    mag: 6, reserve: 30, reload: 2.1, draw: 0.4, spread: 0.124, moveSpread: 0.02, bloom: 0, maxBloom: 0, pellets: 8,
    speed: 2300, range: 540, falloffStart: 180, falloffEnd: 520, falloffMin: 0.3, knockback: 30, killForce: 1400,
    grip: 9, fore: 15, muzzle: 33, moveMult: 0.96, shake: 0.4,
  },
  revolver: {
    ...base, id: 'revolver', name: 'Heavy Revolver', kind: 'pistol', damage: 55, headMult: 2, interval: 0.42,
    mag: 6, reserve: 30, reload: 1.8, draw: 0.28, spread: 0.0155, moveSpread: 0.038, bloom: 0.035, maxBloom: 0.072,
    speed: 3000, range: 1180, falloffStart: 520, falloffEnd: 1120, falloffMin: 0.62, knockback: 100, killForce: 1000,
    grip: 16, fore: 0, muzzle: 21, moveMult: 0.96, shake: 0.25,
  },
  deagle: {
    ...base, id: 'deagle', name: 'Desert Eagle', kind: 'pistol', damage: 52, headMult: 2.3, interval: 0.34,
    mag: 7, reserve: 35, reload: 1.55, draw: 0.27, spread: 0.017, moveSpread: 0.042, bloom: 0.036, maxBloom: 0.08,
    speed: 3150, range: 1120, falloffStart: 480, falloffEnd: 1080, falloffMin: 0.58, knockback: 110, killForce: 1150,
    grip: 16, fore: 0, muzzle: 22, moveMult: 0.99, shake: 0.28,
  },
  dmr: {
    ...base, id: 'dmr', name: 'Marksman DMR', kind: 'rifle', damage: 46, headMult: 2.35, interval: 0.29,
    mag: 10, reserve: 50, reload: 1.85, draw: 0.38, spread: 0.011, moveSpread: 0.052, bloom: 0.022, maxBloom: 0.078,
    speed: 3400, range: 1720, falloffStart: 880, falloffEnd: 1660, falloffMin: 0.68, knockback: 90, killForce: 1050,
    grip: 10, fore: 13, muzzle: 36, moveMult: 0.9, shake: 0.22,
  },
  lmg: {
    ...base, id: 'lmg', name: 'Heavy LMG', kind: 'rifle', damage: 24, headMult: 2.1, interval: 0.088, auto: true,
    mag: 50, reserve: 150, reload: 2.5, draw: 0.48, spread: 0.044, moveSpread: 0.058, bloom: 0.008, maxBloom: 0.095,
    speed: 2650, range: 1220, falloffStart: 500, falloffEnd: 1180, falloffMin: 0.54, knockback: 45, killForce: 820,
    grip: 9, fore: 14, muzzle: 36, moveMult: 0.82, shake: 0.16,
  },
  knife: {
    ...base, id: 'knife', name: 'Tactical Knife', kind: 'knife', damage: 55, headMult: 1, interval: 0.42,
    mag: 0, reserve: 0, reload: 0, draw: 0.15, spread: 0, moveSpread: 0, bloom: 0, maxBloom: 0,
    speed: 0, range: 52, knockback: 260, killForce: 900, grip: 14, fore: 0, muzzle: 20, moveMult: 1.18, shake: 0.15,
  },
  // ---- Map-Loot Power Weapons (non-kit, finite non-reloadable ammo, excluded from Gun Game) ----
  gl: {
    ...base, id: 'gl', name: 'Grenade Launcher', kind: 'launcher', damage: 145, headMult: 1, interval: 0.85,
    mag: 5, reserve: 0, reload: 0, draw: 0.42, spread: 0.018, moveSpread: 0.024, bloom: 0.018, maxBloom: 0.045,
    speed: 1080, range: 1750, falloffStart: 1750, falloffEnd: 1750, falloffMin: 1, knockback: 500, killForce: 1800,
    grip: 10, fore: 13, muzzle: 29, moveMult: 0.88, shake: 0.38, powerWeapon: true, splashRadius: 195, selfDamageMult: 0.38,
  },
  flamer: {
    ...base, id: 'flamer', name: 'Flamethrower', kind: 'flamer', damage: 19, headMult: 1, interval: 0.055, auto: true,
    mag: 100, reserve: 0, reload: 0, draw: 0.4, spread: 0.185, moveSpread: 0.04, bloom: 0, maxBloom: 0,
    speed: 1140, range: 540, falloffStart: 320, falloffEnd: 540, falloffMin: 0.78, knockback: 26, killForce: 720,
    grip: 10, fore: 14, muzzle: 34, moveMult: 1.06, shake: 0.07, powerWeapon: true, selfDamageMult: 0,
  },
  rpg: {
    ...base, id: 'rpg', name: 'Rocket Launcher', kind: 'launcher', damage: 165, headMult: 1, interval: 1.05,
    mag: 4, reserve: 0, reload: 0, draw: 0.48, spread: 0.006, moveSpread: 0.016, bloom: 0.018, maxBloom: 0.036,
    speed: 1480, range: 2350, falloffStart: 2350, falloffEnd: 2350, falloffMin: 1, knockback: 680, killForce: 2150,
    grip: 8, fore: 14, muzzle: 39, moveMult: 0.86, shake: 0.62, powerWeapon: true, splashRadius: 245, selfDamageMult: 0.36,
  },
};

/** Exclusive map-pickup Power Weapons (never in Kits, never in Gun Game). */
export const POWER_WEAPONS: readonly WeaponId[] = ['gl', 'flamer', 'rpg'] as const;

export function isPowerWeapon(id: WeaponId): boolean {
  return Boolean(WEAPONS[id]?.powerWeapon);
}

/**
 * 12-tier Gun Game progression ladder ordered from lightest/smallest sidearm
 * up to heaviest precision/support weapons, finishing strictly on Tactical Knife.
 */
export const GUN_GAME_LADDER: readonly WeaponId[] = [
  'lpistol',  // Tier 1: Silenced Pistol
  'pistol',   // Tier 2: 9mm Pistol
  'mpistol',  // Tier 3: Machine Pistol
  'smg',      // Tier 4: SMG
  'deagle',   // Tier 5: Desert Eagle
  'revolver', // Tier 6: Heavy Revolver
  'ar',       // Tier 7: Assault Rifle
  'dmr',      // Tier 8: Marksman DMR
  'shotgun',  // Tier 9: Tactical Shotgun
  'lmg',      // Tier 10: Heavy LMG
  'sniper',   // Tier 11: Bolt-Action Sniper
  'knife',    // Tier 12 (Final): Tactical Knife
];

/** Standard weapon pool for FFA Mirror (excludes Power Weapons gl/flamer/rpg). */
export const MIRROR_WEAPON_POOL: readonly WeaponId[] = [
  'sniper',
  'deagle',
  'shotgun',
  'revolver',
  'dmr',
  'smg',
  'ar',
  'lmg',
  'pistol',
  'lpistol',
  'mpistol',
  'knife',
];

export function isValidMirrorWeapon(id: string | undefined | null): id is WeaponId {
  return typeof id === 'string' && MIRROR_WEAPON_POOL.includes(id as WeaponId);
}

/** Picks `count` unique random weapons from `MIRROR_WEAPON_POOL`, excluding `exclude` when possible. */
export function pickMirrorWeaponOptions(exclude?: WeaponId | null, count = 4): WeaponId[] {
  const candidates = MIRROR_WEAPON_POOL.filter((w) => w !== exclude);
  const src = candidates.length >= count ? [...candidates] : [...MIRROR_WEAPON_POOL];
  for (let i = src.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    const tmp = src[i];
    src[i] = src[j];
    src[j] = tmp;
  }
  return src.slice(0, Math.min(count, src.length));
}

export function mirrorWeaponShortName(id: WeaponId): string {
  switch (id) {
    case 'sniper':
      return 'SNIPER';
    case 'deagle':
      return 'DEAGLE';
    case 'shotgun':
      return 'SHOTGUN';
    case 'revolver':
      return 'REVOLVER';
    case 'dmr':
      return 'DMR';
    case 'smg':
      return 'SMG';
    case 'ar':
      return 'ASSAULT RIFLE';
    case 'lmg':
      return 'HEAVY LMG';
    case 'pistol':
      return '9MM PISTOL';
    case 'lpistol':
      return 'SILENCED';
    case 'mpistol':
      return 'AUTO PISTOL';
    case 'knife':
      return 'KNIFE ONLY';
    default:
      return WEAPONS[id].name.toUpperCase();
  }
}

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
    return !this.isMelee && !this.def.powerWeapon && !this.reloading && this.ammo < this.def.mag && this.reserve > 0;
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

const PATTERN_CACHE = new Map<string, CanvasPattern | null>();
const SHARED_PAT_MATRIX = typeof DOMMatrix !== 'undefined' ? new DOMMatrix() : null;

function buildWeaponPattern(ctx: CanvasRenderingContext2D, key: string): CanvasPattern | null {
  if (PATTERN_CACHE.has(key)) return PATTERN_CACHE.get(key) ?? null;
  if (typeof document === 'undefined') return null;
  const c = document.createElement('canvas');
  c.width = key === 'rainbow' ? 48 : 24;
  c.height = key === 'rainbow' ? 8 : 24;
  const p = c.getContext('2d');
  if (!p) return null;

  switch (key) {
    case 'rainbow': {
      const g = p.createLinearGradient(0, 0, 48, 0);
      g.addColorStop(0, '#ff3b47');
      g.addColorStop(0.2, '#ffd44d');
      g.addColorStop(0.4, '#22e56b');
      g.addColorStop(0.6, '#00d8ff');
      g.addColorStop(0.8, '#b14dff');
      g.addColorStop(1, '#ff3b47');
      p.fillStyle = g;
      p.fillRect(0, 0, 48, 8);
      break;
    }
    case 'woodland_camo':
      p.fillStyle = '#4d6237';
      p.fillRect(0, 0, 24, 24);
      p.fillStyle = '#2d3a1e';
      p.beginPath();
      p.ellipse(5, 6, 6, 3.5, 0.3, 0, Math.PI * 2);
      p.ellipse(18, 18, 6.5, 4, -0.4, 0, Math.PI * 2);
      p.fill();
      p.fillStyle = '#6b4f35';
      p.beginPath();
      p.ellipse(17, 6, 5, 3, -0.2, 0, Math.PI * 2);
      p.ellipse(6, 18, 5, 3.2, 0.4, 0, Math.PI * 2);
      p.fill();
      p.fillStyle = '#7c8f53';
      p.fillRect(9, 10, 6, 4);
      break;
    case 'tiger_stripe':
      p.fillStyle = '#ea781c';
      p.fillRect(0, 0, 24, 24);
      p.fillStyle = '#f59e0b';
      p.fillRect(0, 4, 24, 4);
      p.fillRect(0, 16, 24, 4);
      p.strokeStyle = '#181412';
      p.lineWidth = 3.2;
      p.beginPath();
      p.moveTo(-4, 6);
      p.lineTo(10, -2);
      p.moveTo(4, 24);
      p.lineTo(24, 8);
      p.moveTo(-2, 18);
      p.lineTo(16, 6);
      p.stroke();
      break;
    case 'arctic_digital':
      p.fillStyle = '#e2e8f0';
      p.fillRect(0, 0, 24, 24);
      p.fillStyle = '#94a3b8';
      p.fillRect(0, 0, 8, 6);
      p.fillRect(14, 10, 10, 6);
      p.fillRect(4, 18, 8, 6);
      p.fillStyle = '#7dd3fc';
      p.fillRect(10, 2, 6, 6);
      p.fillRect(2, 10, 6, 6);
      p.fillStyle = '#475569';
      p.fillRect(18, 18, 6, 4);
      p.fillRect(8, 12, 4, 4);
      break;
    case 'damascus_steel':
      p.fillStyle = '#334155';
      p.fillRect(0, 0, 24, 24);
      p.strokeStyle = '#cbd5e1';
      p.lineWidth = 1.6;
      for (let y = -4; y < 28; y += 5) {
        p.beginPath();
        p.moveTo(0, y);
        p.bezierCurveTo(8, y - 3, 16, y + 3, 24, y);
        p.stroke();
      }
      p.strokeStyle = '#0f172a';
      p.lineWidth = 1.2;
      for (let y = -2; y < 28; y += 5) {
        p.beginPath();
        p.moveTo(0, y);
        p.bezierCurveTo(8, y - 3, 16, y + 3, 24, y);
        p.stroke();
      }
      break;
    case 'neon_circuit':
      p.fillStyle = '#0f172a';
      p.fillRect(0, 0, 24, 24);
      p.strokeStyle = '#22d3ee';
      p.lineWidth = 1.3;
      p.beginPath();
      p.moveTo(0, 6);
      p.lineTo(9, 6);
      p.lineTo(13, 10);
      p.lineTo(24, 10);
      p.moveTo(4, 20);
      p.lineTo(12, 20);
      p.lineTo(16, 16);
      p.lineTo(24, 16);
      p.stroke();
      p.fillStyle = '#67e8f9';
      p.fillRect(8, 5, 2.5, 2.5);
      p.fillRect(15, 15, 2.5, 2.5);
      break;
    case 'magma_cracks':
      p.fillStyle = '#1c1514';
      p.fillRect(0, 0, 24, 24);
      p.strokeStyle = '#ff4500';
      p.lineWidth = 2.2;
      p.beginPath();
      p.moveTo(0, 5);
      p.lineTo(8, 9);
      p.lineTo(15, 3);
      p.lineTo(24, 8);
      p.moveTo(6, 24);
      p.lineTo(12, 14);
      p.lineTo(24, 18);
      p.stroke();
      p.strokeStyle = '#facc15';
      p.lineWidth = 0.9;
      p.stroke();
      break;
    case 'galaxy_swirl': {
      const g = p.createLinearGradient(0, 0, 24, 24);
      g.addColorStop(0, '#1e1b4b');
      g.addColorStop(0.4, '#6d28d9');
      g.addColorStop(0.75, '#db2777');
      g.addColorStop(1, '#0891b2');
      p.fillStyle = g;
      p.fillRect(0, 0, 24, 24);
      p.fillStyle = '#ffffff';
      p.fillRect(4, 5, 1.5, 1.5);
      p.fillRect(16, 3, 1.2, 1.2);
      p.fillRect(11, 14, 1.6, 1.6);
      p.fillRect(20, 19, 1.3, 1.3);
      p.fillRect(3, 18, 1.2, 1.2);
      break;
    }
    case 'aurora_pulse': {
      const g = p.createLinearGradient(0, 0, 24, 16);
      g.addColorStop(0, '#0f766e');
      g.addColorStop(0.35, '#34d399');
      g.addColorStop(0.7, '#38bdf8');
      g.addColorStop(1, '#a855f7');
      p.fillStyle = g;
      p.fillRect(0, 0, 24, 24);
      p.fillStyle = 'rgba(255,255,255,0.22)';
      p.fillRect(0, 6, 24, 3);
      p.fillRect(0, 15, 24, 2);
      break;
    }
    case 'void_sovereign': {
      const g = p.createLinearGradient(0, 0, 24, 24);
      g.addColorStop(0, '#190530');
      g.addColorStop(0.38, '#581c87');
      g.addColorStop(0.62, '#9b30ff');
      g.addColorStop(0.82, '#c084fc');
      g.addColorStop(1, '#190530');
      p.fillStyle = g;
      p.fillRect(0, 0, 24, 24);
      p.strokeStyle = 'rgba(250, 204, 21, 0.55)';
      p.lineWidth = 0.9;
      p.beginPath();
      p.moveTo(0, 12);
      p.lineTo(12, 4);
      p.lineTo(24, 12);
      p.stroke();
      p.fillStyle = '#f5d0fe';
      p.fillRect(6, 17, 1.4, 1.4);
      p.fillRect(18, 7, 1.4, 1.4);
      break;
    }
    default:
      PATTERN_CACHE.set(key, null);
      return null;
  }

  const pat = ctx.createPattern(c, 'repeat');
  PATTERN_CACHE.set(key, pat);
  return pat;
}

function resolveWeaponStyle(
  ctx: CanvasRenderingContext2D,
  fill: string,
  finishKey: string | undefined,
  time: number,
): string | CanvasPattern {
  const key = finishKey && finishKey !== 'default' ? finishKey : fill;
  if (key === 'rainbow') {
    const pat = buildWeaponPattern(ctx, 'rainbow');
    if (pat) {
      if (SHARED_PAT_MATRIX) {
        SHARED_PAT_MATRIX.e = (time * 38) % 48;
        SHARED_PAT_MATRIX.f = 0;
        pat.setTransform(SHARED_PAT_MATRIX);
      }
      return pat;
    }
    return resolveSkinColor('rainbow', time);
  }
  if (
    key === 'woodland_camo' ||
    key === 'tiger_stripe' ||
    key === 'arctic_digital' ||
    key === 'damascus_steel' ||
    key === 'neon_circuit' ||
    key === 'magma_cracks' ||
    key === 'galaxy_swirl' ||
    key === 'aurora_pulse' ||
    key === 'void_sovereign'
  ) {
    const pat = buildWeaponPattern(ctx, key);
    if (pat) {
      if (
        SHARED_PAT_MATRIX &&
        (key === 'magma_cracks' || key === 'galaxy_swirl' || key === 'aurora_pulse' || key === 'void_sovereign')
      ) {
        const speed = key === 'void_sovereign' ? 16 : key === 'aurora_pulse' ? 18 : 11;
        SHARED_PAT_MATRIX.e = (time * speed) % 24;
        SHARED_PAT_MATRIX.f = (time * speed * 0.5) % 24;
        pat.setTransform(SHARED_PAT_MATRIX);
      }
      return pat;
    }
    return resolveSkinColor(key, time);
  }
  return fill;
}

export function drawWeapon(
  ctx: CanvasRenderingContext2D,
  id: WeaponId,
  fill = '#15171c',
  detail = '#3d434d',
  monoIcon = false,
  finishKey?: string,
  time = 0,
): void {
  const isDefaultFinish = !monoIcon && fill === '#15171c' && (!finishKey || finishKey === 'default');
  const resolvedMain: string | CanvasPattern | CanvasGradient = monoIcon
    ? finishKey && finishKey !== 'default'
      ? resolveWeaponStyle(ctx, fill, finishKey, time)
      : fill
    : isDefaultFinish
      ? '#1c2029'
      : resolveWeaponStyle(ctx, fill, finishKey, time);
  const main = resolvedMain;
  const dark = monoIcon ? (finishKey ? resolvedMain : fill) : '#12151c';
  const steel = monoIcon ? (finishKey ? resolvedMain : fill) : isDefaultFinish ? '#525b6b' : '#3a414e';
  const hi = monoIcon
    ? detail
    : finishKey === 'void_sovereign'
      ? '#e9d5ff'
      : finishKey === 'neon_circuit'
        ? '#67e8f9'
        : isDefaultFinish
          ? '#94a3b8'
          : 'rgba(255,255,255,0.42)';
  const cut = monoIcon ? detail : 'rgba(0,0,0,0.42)';

  switch (id) {
    case 'pistol': {
      // 9mm Pistol: compact matte-black tactical sidearm, slim short slide
      ctx.fillStyle = dark;
      ctx.beginPath();
      poly(ctx, [-2.5, 0.2, 2.8, 0.2, 1.4, 8.5, -4, 8.5]); // polymer grip
      ctx.rect(-2, -0.4, 11, 2.3); // lower dustcover
      ctx.fill();
      ctx.fillStyle = isDefaultFinish ? '#252a35' : main;
      ctx.fillRect(-3.2, -4.1, 18.2, 4.2); // slim slide
      ctx.fillStyle = hi;
      ctx.fillRect(-2.4, -4.1, 16.4, 0.9); // top bevel
      ctx.fillRect(13.2, -4.9, 1.4, 0.9); // front sight
      ctx.fillStyle = cut;
      for (let i = 0; i < 3; i++) ctx.fillRect(-1.8 + i * 1.6, -3.4, 0.8, 2.6); // slide serrations
      break;
    }

    case 'lpistol': {
      // Silenced Pistol: compact frame + distinct slender suppressor tube out front
      ctx.fillStyle = dark;
      ctx.beginPath();
      poly(ctx, [-2.2, 0.2, 2.4, 0.2, 1.1, 7.6, -3.4, 7.6]); // compact grip
      ctx.rect(-1.8, -0.4, 9.5, 2.1); // lower frame
      ctx.fill();
      ctx.fillStyle = isDefaultFinish ? '#2b3240' : main;
      ctx.fillRect(-2.8, -3.7, 13.4, 3.6); // short slide
      // Slender matte-titanium suppressor tube
      ctx.fillStyle = isDefaultFinish ? '#64748b' : steel;
      ctx.fillRect(10.4, -3.3, 8.8, 2.6);
      ctx.fillStyle = hi;
      ctx.fillRect(10.6, -3.3, 8.2, 0.75);
      ctx.fillStyle = cut;
      ctx.fillRect(13.4, -3.3, 0.9, 2.6);
      ctx.fillRect(16.6, -3.3, 0.9, 2.6);
      break;
    }

    case 'mpistol': {
      // Machine Pistol: ported compensator + long angled extended magazine
      ctx.fillStyle = dark;
      ctx.beginPath();
      poly(ctx, [-2.6, 0.2, 2.6, 0.2, 1.3, 8.2, -3.8, 8.2]); // grip
      poly(ctx, [-3.4, 7.8, 1.0, 7.8, -0.6, 15.8, -4.9, 15.4]); // long extended stick mag
      ctx.rect(-2.2, -0.4, 11.2, 2.4);
      ctx.fill();
      ctx.fillStyle = isDefaultFinish ? '#333b4a' : main;
      ctx.fillRect(-3.6, -4.3, 16.4, 4.4); // blocky slide
      // Front ported compensator
      ctx.fillStyle = steel;
      ctx.fillRect(12.8, -3.8, 4.4, 3.4);
      ctx.fillStyle = hi;
      ctx.fillRect(-2.8, -4.3, 14.8, 0.95);
      if (!monoIcon) {
        ctx.fillStyle = '#94a3b8';
        ctx.fillRect(-4.9, 14.6, 4.4, 1.3); // metallic mag baseplate
      }
      ctx.fillStyle = cut;
      ctx.fillRect(14.0, -3.6, 1.0, 1.4); // compensator port
      ctx.fillRect(15.6, -3.6, 1.0, 1.4);
      break;
    }

    case 'revolver': {
      // Heavy Revolver: long ribbed barrel, bright metallic cylinder, warm walnut wood grip
      ctx.fillStyle = isDefaultFinish ? '#7c4a26' : monoIcon ? fill : '#6e4223';
      ctx.beginPath();
      poly(ctx, [-3.2, 0.4, 2.2, 0.4, -0.6, 9.2, -5.8, 8.6]); // classic swept wooden grip
      ctx.fill();
      if (!monoIcon) {
        ctx.fillStyle = '#523017';
        ctx.fillRect(-3.8, 3.2, 3.6, 1.1); // wood grip grain accent
      }
      // Frame + exposed hammer + long barrel
      ctx.fillStyle = isDefaultFinish ? '#384152' : main;
      ctx.beginPath();
      ctx.rect(-3.6, -4.4, 11, 5.2); // frame
      ctx.rect(6.8, -4.0, 14.4, 3.2); // long barrel
      ctx.rect(6.8, -1.0, 10.5, 1.5); // under-barrel ejector shroud
      ctx.rect(-5.6, -6.2, 2.8, 2.5); // hammer spur
      ctx.fill();
      // Bright brushed-steel fluted cylinder bulge
      ctx.fillStyle = isDefaultFinish ? '#94a3b8' : monoIcon ? fill : '#b0bac9';
      ctx.beginPath();
      ctx.roundRect(0.2, -5.1, 7.6, 6.2, 2);
      ctx.fill();
      ctx.fillStyle = cut;
      ctx.fillRect(1.4, -3.8, 5.2, 1.1); // cylinder flute
      ctx.fillRect(1.4, -1.5, 5.2, 1.1);
      ctx.fillStyle = hi;
      ctx.fillRect(7.4, -4.0, 13.4, 0.9); // top barrel rib
      ctx.fillRect(19.6, -5.2, 1.5, 1.3); // raised front sight blade
      break;
    }

    case 'deagle': {
      // Desert Eagle: chunky oversized chrome/steel slide, long blocky front profile, heavy rubber grip
      ctx.fillStyle = dark;
      ctx.beginPath();
      poly(ctx, [-3.4, 0.8, 3.4, 0.8, 1.6, 9.8, -4.8, 9.6]); // thick heavy grip
      ctx.rect(-2.4, -0.2, 13, 2.8); // heavy lower frame & trigger guard
      ctx.fill();
      // Chunky brushed-chrome / satin-silver upper slide & iconic trapezoidal barrel block
      ctx.fillStyle = isDefaultFinish ? '#cbd5e1' : main;
      ctx.beginPath();
      poly(ctx, [-4.4, -5.6, 18.6, -5.6, 22.0, -4.2, 22.0, 0.2, -4.0, 0.2]);
      ctx.fill();
      // Specular silver top edge & ejection port / barrel flute
      ctx.fillStyle = isDefaultFinish ? '#f8fafc' : hi;
      ctx.fillRect(-3.6, -5.6, 21.8, 1.3);
      ctx.fillStyle = isDefaultFinish ? '#64748b' : cut;
      ctx.fillRect(11.0, -3.6, 9.8, 1.4); // signature barrel side rib
      ctx.fillRect(2.4, -5.2, 5.4, 2.2); // ejection cutout
      ctx.fillStyle = cut;
      for (let i = 0; i < 4; i++) ctx.fillRect(-3.2 + i * 1.5, -4.6, 0.8, 3.6); // deep slide serrations
      ctx.fillStyle = dark;
      ctx.fillRect(19.8, -6.5, 1.8, 1.1); // combat front sight
      break;
    }

    case 'smg': {
      // SMG: wire stock, compact receiver, vertical foregrip, angled stick mag
      ctx.fillStyle = dark;
      ctx.beginPath();
      ctx.rect(-13.5, -2.2, 9.5, 1.6); // wire stock bar
      ctx.rect(-13.5, -2.2, 2.2, 6.2); // buttpad
      poly(ctx, [-2.4, 2.4, 2.0, 2.4, 0.8, 9.0, -3.4, 8.6]); // pistol grip
      poly(ctx, [5.0, 2.8, 8.6, 2.8, 10.6, 13.6, 7.0, 13.8]); // angled stick mag
      ctx.rect(12.2, 2.5, 2.8, 5.2); // vertical foregrip
      ctx.fill();
      ctx.fillStyle = isDefaultFinish ? '#2c3340' : main;
      ctx.fillRect(-4.2, -3.6, 19.6, 6.6); // compact receiver
      ctx.fillStyle = steel;
      ctx.fillRect(15.2, -2.0, 7.8, 2.6); // barrel + flash hider
      ctx.fillRect(2.0, -5.4, 7.2, 1.9); // top sight rail
      ctx.fillStyle = hi;
      ctx.fillRect(-3.4, -3.6, 18.0, 1.1);
      ctx.fillStyle = cut;
      ctx.fillRect(8.5, -2.2, 5.2, 1.4);
      break;
    }

    case 'ar': {
      // Assault Rifle: 2-tone tactical carbine, ribbed handguard, curved banana mag, holo optic
      ctx.fillStyle = dark;
      ctx.beginPath();
      poly(ctx, [-18.5, -2.2, -6.2, -3.4, -6.2, 2.8, -18.5, 5.2]); // tactical buttstock
      poly(ctx, [-3.4, 2.2, 1.0, 2.2, -0.2, 9.2, -4.4, 8.8]); // angled grip
      poly(ctx, [3.2, 2.6, 8.4, 2.6, 11.4, 12.2, 6.2, 12.8]); // curved banana mag
      ctx.fill();
      ctx.fillStyle = isDefaultFinish ? '#282f3c' : main;
      ctx.fillRect(-6.4, -3.8, 18.4, 6.4); // upper/lower receiver
      // Ribbed tactical handguard
      ctx.fillStyle = isDefaultFinish ? '#3b4454' : steel;
      ctx.fillRect(10.5, -3.6, 11.2, 5.4);
      ctx.fillStyle = steel;
      ctx.fillRect(21.5, -2.0, 8.5, 2.4); // barrel
      ctx.fillRect(28.0, -2.8, 2.4, 4.0); // muzzle brake
      // Compact holographic sight
      ctx.fillStyle = dark;
      ctx.fillRect(0.2, -6.8, 8.2, 3.0);
      if (!monoIcon) {
        ctx.fillStyle = '#f59e0b';
        ctx.fillRect(3.6, -5.8, 1.6, 1.2); // subtle amber holo glass glint
      }
      ctx.fillStyle = hi;
      ctx.fillRect(-5.6, -3.8, 26.2, 1.0);
      ctx.fillStyle = cut;
      for (let i = 0; i < 4; i++) ctx.fillRect(12.0 + i * 2.2, -2.4, 1.1, 3.0); // handguard vents
      break;
    }

    case 'dmr': {
      // Marksman DMR: visibly more compact than Bolt Sniper, distinct tactical olive/FDE receiver & low-profile optic
      ctx.fillStyle = dark;
      ctx.beginPath();
      poly(ctx, [-18.0, -2.2, -6.5, -3.2, -6.5, 2.8, -18.0, 4.8]); // light skeletal stock
      poly(ctx, [-3.6, 2.2, 0.8, 2.2, -0.4, 8.8, -4.6, 8.4]); // grip
      ctx.rect(3.4, 2.6, 5.8, 7.6); // straight 10-rnd DMR mag
      ctx.fill();
      // Distinct tactical olive-tan FDE receiver & ventilated rail handguard
      ctx.fillStyle = isDefaultFinish ? '#788062' : main;
      ctx.fillRect(-6.8, -3.6, 21.0, 6.0);
      ctx.fillStyle = isDefaultFinish ? '#60684d' : steel;
      ctx.fillRect(12.2, -3.4, 12.6, 4.8); // medium rail shroud
      // Barrel & compensator
      ctx.fillStyle = dark;
      ctx.fillRect(24.6, -1.9, 11.4, 2.3);
      ctx.fillRect(34.0, -2.6, 2.6, 3.7);
      // Low-profile compact ACOG optic (clearly smaller than Sniper's huge scope)
      ctx.fillStyle = dark;
      ctx.fillRect(0.6, -7.2, 10.6, 2.8);
      ctx.fillRect(3.2, -4.6, 1.8, 1.2);
      ctx.fillRect(7.6, -4.6, 1.8, 1.2);
      ctx.fillStyle = isDefaultFinish ? '#a9b38e' : hi;
      ctx.fillRect(-6.0, -3.6, 29.8, 1.05);
      ctx.fillStyle = cut;
      for (let i = 0; i < 4; i++) ctx.fillRect(13.6 + i * 2.6, -1.8, 1.4, 1.8); // rail slots
      break;
    }

    case 'shotgun': {
      // Tactical Shotgun: blued-steel receiver, over-under barrel & mag tube, ribbed walnut/wood pump forend
      ctx.fillStyle = isDefaultFinish ? '#6e4322' : dark;
      ctx.beginPath();
      poly(ctx, [-18.5, -1.6, -5.2, -3.4, -5.2, 3.2, -18.5, 5.6]); // solid wood/tactical stock
      ctx.fill();
      ctx.fillStyle = dark;
      ctx.beginPath();
      poly(ctx, [-3.6, 2.6, 0.8, 2.6, -0.4, 9.0, -4.6, 8.6]);
      ctx.fill();
      ctx.fillStyle = isDefaultFinish ? '#252b36' : main;
      ctx.fillRect(-5.6, -4.0, 15.2, 7.0); // heavy receiver
      ctx.fillStyle = steel;
      ctx.fillRect(9.4, -3.6, 23.8, 3.0); // thick upper barrel
      ctx.fillRect(9.4, -0.2, 18.6, 2.4); // under-barrel shell tube
      // Chunky ribbed wooden pump forend
      ctx.fillStyle = isDefaultFinish ? '#8b572a' : monoIcon ? fill : '#7a4b24';
      ctx.fillRect(13.0, -0.8, 10.5, 4.8);
      ctx.fillStyle = cut;
      for (let i = 0; i < 4; i++) ctx.fillRect(14.2 + i * 2.3, -0.5, 1.0, 4.2); // pump grip ribs
      ctx.fillStyle = hi;
      ctx.fillRect(-4.8, -4.0, 36.8, 0.95);
      if (!monoIcon) {
        // Red shotgun shell side-saddle dots on receiver
        ctx.fillStyle = '#dc2626';
        for (let i = 0; i < 3; i++) ctx.fillRect(-2.6 + i * 2.8, -1.2, 1.8, 2.8);
      }
      break;
    }

    case 'lmg': {
      // Heavy LMG: bulky wide receiver, vented barrel shroud, olive ammo box drum + gold brass ammo belt
      ctx.fillStyle = dark;
      ctx.beginPath();
      poly(ctx, [-18.5, -2.8, -6.2, -3.8, -6.2, 3.8, -18.5, 5.4]); // heavy support stock
      poly(ctx, [-4.2, 2.8, 0.2, 2.8, -1.0, 9.6, -5.2, 9.2]); // grip
      ctx.fill();
      // Bulky heavy receiver + carry handle
      ctx.fillStyle = isDefaultFinish ? '#262d38' : main;
      ctx.fillRect(-6.4, -4.8, 25.0, 8.2);
      ctx.fillStyle = dark;
      ctx.fillRect(-2.6, -7.2, 13.0, 2.4); // carry handle / top rail
      // Vented barrel shroud + heavy barrel + folded bipod
      ctx.fillStyle = isDefaultFinish ? '#3f4858' : steel;
      ctx.fillRect(14.4, -4.0, 14.0, 6.0);
      ctx.fillStyle = steel;
      ctx.fillRect(28.2, -2.4, 8.2, 3.0);
      ctx.fillRect(34.2, -3.2, 2.6, 4.6); // heavy flash hider
      ctx.fillRect(22.5, 2.0, 6.0, 2.0); // folded bipod stub
      // Olive-drab box ammo drum
      ctx.fillStyle = isDefaultFinish ? '#4a5d3a' : monoIcon ? fill : '#3f5032';
      ctx.fillRect(1.8, 3.4, 12.6, 10.2);
      if (!monoIcon) {
        // Gold brass ammo belt links feeding into receiver
        ctx.fillStyle = '#eab308';
        for (let i = 0; i < 4; i++) ctx.fillRect(3.2 + i * 2.6, 2.0, 1.7, 2.6);
      }
      ctx.fillStyle = hi;
      ctx.fillRect(-5.6, -4.8, 23.6, 1.2);
      ctx.fillStyle = cut;
      for (let i = 0; i < 4; i++) ctx.fillRect(16.0 + i * 2.8, -2.6, 1.5, 3.2); // barrel cooling vents
      ctx.fillRect(3.4, 6.2, 9.4, 1.2); // drum rib
      break;
    }

    case 'sniper': {
      // Bolt-Action Sniper: visibly longest weapon, chunky dark scope with lens glint, silver bolt knob, heavy brake
      ctx.fillStyle = dark;
      ctx.beginPath();
      poly(ctx, [-22.5, -2.2, -8.2, -3.4, -8.2, 3.4, -14.8, 3.4, -22.5, 6.2]); // heavy sniper stock
      poly(ctx, [-4.2, 2.4, 0.2, 2.4, -1.0, 9.0, -5.2, 8.6]); // grip
      ctx.rect(3.6, 2.6, 5.4, 4.2); // flush 5-rnd mag
      ctx.fill();
      ctx.fillStyle = isDefaultFinish ? '#1f2530' : main;
      ctx.fillRect(-8.6, -3.6, 25.4, 6.2); // long precision receiver
      // Extra-long free-float heavy barrel + oversized fluted muzzle brake
      ctx.fillStyle = steel;
      ctx.fillRect(16.6, -2.0, 27.2, 2.6);
      ctx.fillStyle = dark;
      ctx.fillRect(42.5, -3.2, 5.0, 5.0); // heavy anti-materiel brake
      ctx.fillRect(20.0, 1.4, 5.6, 1.8); // bipod mount
      // Chunky oversized dark sniper scope block
      ctx.fillStyle = dark;
      ctx.fillRect(-1.8, -10.8, 17.6, 4.6); // main scope tube
      ctx.fillRect(-4.4, -10.3, 3.2, 3.6); // eyepiece bell
      ctx.fillRect(15.2, -11.4, 4.2, 5.8); // large objective bell
      ctx.fillRect(1.6, -6.2, 2.2, 2.8); // front ring mount
      ctx.fillRect(10.0, -6.2, 2.2, 2.8); // rear ring mount
      ctx.fillStyle = hi;
      ctx.fillRect(-7.6, -3.6, 24.0, 1.0);
      ctx.fillRect(-1.0, -10.8, 18.8, 1.0);
      if (!monoIcon) {
        // Silver bolt-action handle knob + cyan scope lens glint
        ctx.fillStyle = '#e2e8f0';
        ctx.fillRect(-4.0, -1.2, 2.6, 2.6);
        ctx.fillStyle = '#38bdf8';
        ctx.fillRect(18.6, -10.6, 1.1, 4.2);
      }
      break;
    }

    case 'knife': {
      // Tactical Knife: dark serrated handle, crossguard, bevelled 2-tone steel tanto blade
      ctx.fillStyle = dark;
      ctx.fillRect(-7.5, -2.0, 9.5, 4.0);
      ctx.fillRect(1.8, -3.6, 1.8, 7.2); // guard
      ctx.fillStyle = monoIcon ? resolvedMain : isDefaultFinish ? '#cbd5e1' : resolvedMain;
      ctx.beginPath();
      poly(ctx, [3.6, -2.2, 17.6, -1.8, 22.0, 0.4, 17.2, 2.0, 3.6, 2.2]);
      ctx.fill();
      ctx.fillStyle = monoIcon ? detail : '#f8fafc';
      ctx.beginPath();
      poly(ctx, [4.2, -1.9, 17.2, -1.6, 21.0, 0.2, 4.2, -0.4]); // razor bevel highlight
      ctx.fill();
      break;
    }

    case 'gl': {
      // Grenade Launcher: chunky rotary drum cylinder, heavy 40mm barrel, hazard amber bands
      ctx.fillStyle = dark;
      ctx.beginPath();
      poly(ctx, [-16.5, -2.2, -5.5, -3.2, -5.5, 3.2, -16.5, 5.4]); // sturdy stock
      poly(ctx, [-3.4, 2.6, 1.0, 2.6, -0.2, 9.2, -4.4, 8.8]); // pistol grip
      ctx.rect(14.5, 3.0, 3.4, 5.2); // stubby foregrip
      ctx.fill();
      // Upper receiver frame + sight leaf
      ctx.fillStyle = isDefaultFinish ? '#2b3240' : main;
      ctx.fillRect(-6.0, -4.6, 22.0, 6.2);
      ctx.fillStyle = dark;
      ctx.fillRect(1.0, -7.2, 6.0, 2.6); // raised range-ladder sight
      // Chunky rotary 6-round drum cylinder
      ctx.fillStyle = isDefaultFinish ? '#3f4959' : steel;
      ctx.beginPath();
      ctx.roundRect(1.2, -3.2, 12.2, 10.6, 3.2);
      ctx.fill();
      // Hazard amber accent bands on rotary drum
      if (!monoIcon) {
        ctx.fillStyle = '#f59e0b';
        ctx.fillRect(2.6, -2.2, 9.4, 1.8);
        ctx.fillRect(2.6, 4.6, 9.4, 1.8);
      }
      ctx.fillStyle = cut;
      ctx.fillRect(4.8, -0.2, 1.6, 4.6); // cylinder flute
      ctx.fillRect(8.4, -0.2, 1.6, 4.6);
      // Wide-bore 40mm barrel + muzzle lip
      ctx.fillStyle = steel;
      ctx.fillRect(15.6, -3.8, 12.6, 5.6);
      ctx.fillStyle = dark;
      ctx.fillRect(26.6, -4.4, 2.6, 6.8);
      ctx.fillStyle = hi;
      ctx.fillRect(-5.2, -4.6, 32.8, 1.05);
      break;
    }

    case 'flamer': {
      // Flamethrower: red & yellow pressurized fuel tank, dark nozzle pipe, brass igniter tip
      ctx.fillStyle = dark;
      ctx.beginPath();
      poly(ctx, [-13.5, -1.8, -4.5, -2.8, -4.5, 2.6, -13.5, 4.4]); // rear support brace
      poly(ctx, [-3.0, 2.4, 1.4, 2.4, 0.2, 9.2, -4.0, 8.8]); // grip
      ctx.rect(13.8, 3.2, 3.0, 5.0); // forward valve handle
      ctx.fill();
      // Dark steel feed pipe & upper manifold
      ctx.fillStyle = isDefaultFinish ? '#252c38' : main;
      ctx.fillRect(-5.0, -3.8, 25.0, 5.4);
      // Pressurized red & hazard-yellow underslung fuel canister
      ctx.fillStyle = isDefaultFinish ? '#dc2626' : monoIcon ? fill : '#b91c1c';
      ctx.beginPath();
      ctx.roundRect(0.6, 1.8, 13.6, 9.4, 3.8);
      ctx.fill();
      if (!monoIcon) {
        ctx.fillStyle = '#facc15';
        ctx.fillRect(3.2, 2.0, 2.6, 9.0); // yellow hazard band
        ctx.fillRect(9.2, 2.0, 2.6, 9.0);
        ctx.fillStyle = '#fef08a';
        ctx.fillRect(2.2, 2.6, 10.4, 1.2); // tank highlight
      }
      // Extended heat-shielded nozzle shroud + brass igniter pilot cone
      ctx.fillStyle = steel;
      ctx.fillRect(19.6, -3.2, 11.4, 4.4);
      ctx.fillStyle = isDefaultFinish ? '#d97706' : monoIcon ? fill : '#b45309';
      ctx.fillRect(30.4, -3.9, 3.6, 5.8); // brass nozzle bell
      if (!monoIcon) {
        ctx.fillStyle = '#fb923c';
        ctx.fillRect(33.2, 0.8, 2.2, 2.0); // tiny pilot igniter spark tip
      }
      ctx.fillStyle = hi;
      ctx.fillRect(-4.2, -3.8, 34.4, 1.0);
      ctx.fillStyle = cut;
      for (let i = 0; i < 3; i++) ctx.fillRect(21.2 + i * 2.8, -2.0, 1.4, 2.0); // nozzle vents
      break;
    }

    case 'rpg': {
      // Rocket Launcher: long olive/dark-steel shoulder tube, flared rear exhaust, protruding warhead cone
      ctx.fillStyle = dark;
      ctx.beginPath();
      poly(ctx, [-2.8, 2.8, 1.6, 2.8, 0.4, 9.6, -3.8, 9.2]); // trigger grip
      ctx.rect(10.6, 2.8, 3.2, 5.4); // foregrip
      ctx.fill();
      // Flared rear venturi exhaust bell behind shoulder
      ctx.fillStyle = dark;
      ctx.beginPath();
      poly(ctx, [-23.8, -5.8, -17.4, -3.6, -17.4, 3.0, -23.8, 5.2]);
      ctx.fill();
      // Main olive-drab / dark-steel launch tube
      ctx.fillStyle = isDefaultFinish ? '#47553b' : main;
      ctx.fillRect(-17.8, -3.8, 45.2, 7.0);
      // Dark steel reinforcing rings & sight mount
      ctx.fillStyle = dark;
      ctx.fillRect(-10.0, -4.4, 3.0, 8.2);
      ctx.fillRect(4.4, -4.4, 3.2, 8.2);
      ctx.fillRect(23.8, -4.5, 3.8, 8.4); // muzzle collar
      ctx.fillRect(1.0, -7.8, 6.2, 3.6); // optical iron sight
      // Protruding olive-bronze RPG warhead tip + fuse cap
      ctx.fillStyle = isDefaultFinish ? '#65754e' : steel;
      ctx.beginPath();
      poly(ctx, [27.4, -3.4, 33.4, -5.6, 38.8, -0.3, 33.4, 5.0, 27.4, 2.8]);
      ctx.fill();
      if (!monoIcon) {
        ctx.fillStyle = '#f59e0b';
        ctx.fillRect(32.0, -4.4, 2.2, 8.2); // yellow warhead band
        ctx.fillStyle = '#cbd5e1';
        ctx.fillRect(37.6, -1.2, 2.0, 1.8); // nose fuse tip
      }
      ctx.fillStyle = hi;
      ctx.fillRect(-17.0, -3.8, 44.0, 1.15);
      break;
    }
  }
}

/** Bounding box (local units) per weapon for HUD/menu icon fitting. */
export const WEAPON_BOUNDS: Record<WeaponId, [number, number, number, number]> = {
  ar: [-18.5, -7, 30.5, 13],
  smg: [-13.5, -5.5, 23, 14],
  sniper: [-22.5, -11.5, 47.5, 9.5],
  shotgun: [-18.5, -4.5, 33.5, 9.5],
  pistol: [-4, -5, 15.5, 9],
  lpistol: [-3.5, -4, 19.5, 8],
  mpistol: [-5, -4.5, 17.5, 16],
  revolver: [-6, -6.5, 21.5, 9.5],
  deagle: [-5, -6.5, 22.5, 10],
  dmr: [-18, -7.5, 37, 10.5],
  lmg: [-18.5, -7.5, 37, 14],
  knife: [-7.5, -3.8, 22.2, 3.8],
  gl: [-17, -7.5, 29.5, 10],
  flamer: [-14, -4.5, 35.5, 11.5],
  rpg: [-24, -8, 40, 10],
};

export function drawWeaponIcon(
  ctx: CanvasRenderingContext2D,
  id: WeaponId,
  cx: number,
  cy: number,
  maxW: number,
  maxH: number,
  color = '#e9edf2',
  finishKey?: string,
  time = 0.4,
): void {
  const [x0, y0, x1, y1] = WEAPON_BOUNDS[id];
  const s = Math.min(maxW / (x1 - x0), maxH / (y1 - y0));
  ctx.save();
  ctx.translate(cx - ((x0 + x1) / 2) * s, cy - ((y0 + y1) / 2) * s);
  ctx.scale(s, s);
  if (color === 'rich') {
    drawWeapon(ctx, id, '#15171c', '#94a3b8', false, finishKey, time);
  } else if (finishKey && finishKey !== 'default') {
    drawWeapon(ctx, id, resolveSkinColor(finishKey, time), 'rgba(0,0,0,0.28)', false, finishKey, time);
  } else {
    drawWeapon(ctx, id, color, 'rgba(0,0,0,0.28)', true);
  }
  ctx.restore();
}
