// Minimal arcade physics: axis-separated AABB vs static solids, one-way
// platforms, wall probes and ray/segment queries for bullets and line of sight.

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export type SolidKind = 'wall' | 'ground' | 'platform' | 'crate' | 'pillar' | 'ceiling';

export interface Solid extends Rect {
  kind: SolidKind;
  oneWay: boolean;
  climbable: boolean;
}

/** x = horizontal center, y = feet (bottom). */
export interface Body {
  x: number;
  y: number;
  w: number;
  h: number;
  vx: number;
  vy: number;
}

export interface MoveResult {
  grounded: boolean;
  ground: Solid | null;
  hitX: number;
  hitCeil: boolean;
}

export interface RayHit {
  t: number;
  x: number;
  y: number;
  nx: number;
  ny: number;
}

export const GRAVITY = 2300;
export const MAX_FALL = 1150;

export function rectsOverlap(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

export function bodyRect(b: Body): Rect {
  return { x: b.x - b.w / 2, y: b.y - b.h, w: b.w, h: b.h };
}

export function moveBody(b: Body, dt: number, solids: Solid[], ignoreOneWay: boolean): MoveResult {
  const res: MoveResult = { grounded: false, ground: null, hitX: 0, hitCeil: false };

  // --- X axis
  const dx = b.vx * dt;
  b.x += dx;
  let r = bodyRect(b);
  for (const s of solids) {
    if (s.oneWay || !rectsOverlap(r, s)) continue;
    if (dx > 0) {
      b.x = s.x - b.w / 2 - 0.01;
      res.hitX = 1;
    } else if (dx < 0) {
      b.x = s.x + s.w + b.w / 2 + 0.01;
      res.hitX = -1;
    } else {
      const cx = s.x + s.w / 2;
      b.x = b.x < cx ? s.x - b.w / 2 - 0.01 : s.x + s.w + b.w / 2 + 0.01;
    }
    b.vx = 0;
    r = bodyRect(b);
  }

  // --- Y axis
  const prevY = b.y;
  const dy = b.vy * dt;
  b.y += dy;
  r = bodyRect(b);
  for (const s of solids) {
    if (s.oneWay) {
      if (ignoreOneWay || dy < 0) continue;
      if (r.x < s.x + s.w && r.x + r.w > s.x && prevY <= s.y + 0.5 && b.y >= s.y) {
        b.y = s.y;
        b.vy = 0;
        res.grounded = true;
        res.ground = s;
        r = bodyRect(b);
      }
      continue;
    }
    if (!rectsOverlap(r, s)) continue;
    if (dy > 0) {
      b.y = s.y;
      b.vy = 0;
      res.grounded = true;
      res.ground = s;
    } else if (dy < 0) {
      b.y = s.y + s.h + b.h + 0.01;
      b.vy = 0;
      res.hitCeil = true;
    }
    r = bodyRect(b);
  }
  return res;
}

/** Returns the solid touching the body's side in `dir`, if any. */
export function probeWall(
  b: Body,
  dir: number,
  solids: Solid[],
  climbableOnly: boolean,
  insetTop = 4,
  insetBottom = 4,
): Solid | null {
  const r = bodyRect(b);
  const pr: Rect = { x: dir > 0 ? r.x + r.w : r.x - 2, y: r.y + insetTop, w: 2, h: r.h - insetTop - insetBottom };
  if (pr.h <= 0) return null;
  for (const s of solids) {
    if (s.oneWay) continue;
    if (climbableOnly && !s.climbable) continue;
    if (rectsOverlap(pr, s)) return s;
  }
  return null;
}

export function rectFree(r: Rect, solids: Solid[]): boolean {
  for (const s of solids) if (!s.oneWay && rectsOverlap(r, s)) return false;
  return true;
}

export function pointInSolid(solids: Solid[], x: number, y: number, includeOneWay = true): Solid | null {
  for (const s of solids) {
    if (!includeOneWay && s.oneWay) continue;
    if (x >= s.x && x <= s.x + s.w && y >= s.y && y <= s.y + s.h) return s;
  }
  return null;
}

/** Segment vs AABB (slab method). Returns entry t in [0,1] with normal, or null. */
export function segRect(x0: number, y0: number, x1: number, y1: number, s: Rect): RayHit | null {
  const dx = x1 - x0;
  const dy = y1 - y0;
  let tmin = 0;
  let tmax = 1;
  let nx = 0;
  let ny = 0;
  if (Math.abs(dx) < 1e-9) {
    if (x0 < s.x || x0 > s.x + s.w) return null;
  } else {
    let t1 = (s.x - x0) / dx;
    let t2 = (s.x + s.w - x0) / dx;
    let n = -1;
    if (t1 > t2) {
      const tmp = t1;
      t1 = t2;
      t2 = tmp;
      n = 1;
    }
    if (t1 > tmin) {
      tmin = t1;
      nx = n;
      ny = 0;
    }
    if (t2 < tmax) tmax = t2;
    if (tmin > tmax) return null;
  }
  if (Math.abs(dy) < 1e-9) {
    if (y0 < s.y || y0 > s.y + s.h) return null;
  } else {
    let t1 = (s.y - y0) / dy;
    let t2 = (s.y + s.h - y0) / dy;
    let n = -1;
    if (t1 > t2) {
      const tmp = t1;
      t1 = t2;
      t2 = tmp;
      n = 1;
    }
    if (t1 > tmin) {
      tmin = t1;
      nx = 0;
      ny = n;
    }
    if (t2 < tmax) tmax = t2;
    if (tmin > tmax) return null;
  }
  return { t: tmin, x: x0 + dx * tmin, y: y0 + dy * tmin, nx, ny };
}

export function raycast(solids: Solid[], x0: number, y0: number, x1: number, y1: number): RayHit | null {
  let best: RayHit | null = null;
  for (const s of solids) {
    const h = segRect(x0, y0, x1, y1, s);
    if (h && (best === null || h.t < best.t)) best = h;
  }
  return best;
}

export function segCircle(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  cx: number,
  cy: number,
  r: number,
): number {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const fx = x0 - cx;
  const fy = y0 - cy;
  const a = dx * dx + dy * dy;
  const b = 2 * (fx * dx + fy * dy);
  const c = fx * fx + fy * fy - r * r;
  if (c <= 0) return 0;
  const disc = b * b - 4 * a * c;
  if (disc < 0 || a < 1e-9) return -1;
  const t = (-b - Math.sqrt(disc)) / (2 * a);
  return t >= 0 && t <= 1 ? t : -1;
}
