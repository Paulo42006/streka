import type { TeamId, WeaponId } from '../core/types';
import type { WeaponDef } from './Weapon';

const MAX_PROJ_POOL = 256;
const PROJ_POOL: Projectile[] = [];

/** Fast ballistic projectile with swept collision and zero-GC object pooling (see World.updateProjectiles). */
export class Projectile {
  x: number;
  y: number;
  px: number;
  py: number;
  vx: number;
  vy: number;
  ownerId: number;
  team: TeamId;
  weaponId: WeaponId;
  def: WeaponDef;
  traveled = 0;
  alive = true;
  age = 0;
  /** Surface bounces performed so far (used by Grenade Launcher 40mm arcing rounds). */
  bounces = 0;
  /** Lightweight trail emission timer (rockets / flame stream). */
  trailT = 0;
  /** Tracks targets already damaged by this flame stream puff so each puff hits once (reused via clear()). */
  hitIds?: Set<number>;
  /** Clamped host lag-compensation rewind offset (seconds) for remote non-host shooters; 0 for host/bots. */
  rewindSec = 0;

  constructor(ownerId: number, team: TeamId, x: number, y: number, angle: number, def: WeaponDef, rewindSec = 0) {
    this.ownerId = ownerId;
    this.team = team;
    this.x = this.px = x;
    this.y = this.py = y;
    const sp = def.speed * (def.pellets > 1 ? 0.9 + Math.random() * 0.2 : 1);
    this.vx = Math.cos(angle) * sp;
    this.vy = Math.sin(angle) * sp;
    this.weaponId = def.id;
    this.def = def;
    this.rewindSec = rewindSec;
  }

  /** Reuses a pooled Projectile instance when available to prevent GC pauses during heavy gunfights. */
  static acquire(
    ownerId: number,
    team: TeamId,
    x: number,
    y: number,
    angle: number,
    def: WeaponDef,
    rewindSec = 0,
  ): Projectile {
    const p = PROJ_POOL.pop();
    if (!p) {
      return new Projectile(ownerId, team, x, y, angle, def, rewindSec);
    }
    p.ownerId = ownerId;
    p.team = team;
    p.x = p.px = x;
    p.y = p.py = y;
    const sp = def.speed * (def.pellets > 1 ? 0.9 + Math.random() * 0.2 : 1);
    p.vx = Math.cos(angle) * sp;
    p.vy = Math.sin(angle) * sp;
    p.weaponId = def.id;
    p.def = def;
    p.traveled = 0;
    p.alive = true;
    p.age = 0;
    p.bounces = 0;
    p.trailT = 0;
    p.rewindSec = rewindSec;
    if (p.hitIds) p.hitIds.clear();
    return p;
  }

  /** Returns a finished Projectile to the pool for reuse. */
  static release(p: Projectile): void {
    p.alive = false;
    if (p.hitIds) p.hitIds.clear();
    if (PROJ_POOL.length < MAX_PROJ_POOL) {
      PROJ_POOL.push(p);
    }
  }

  /** Damage after range falloff. */
  damage(): number {
    const d = this.def;
    if (this.traveled <= d.falloffStart) return d.damage;
    const t = Math.min(1, (this.traveled - d.falloffStart) / (d.falloffEnd - d.falloffStart));
    return d.damage * (1 - t * (1 - d.falloffMin));
  }

  get speed(): number {
    return Math.sqrt(this.vx * this.vx + this.vy * this.vy);
  }
}
