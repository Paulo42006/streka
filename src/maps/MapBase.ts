import type { Camera } from '../core/Camera';
import type { Rect, Solid } from '../core/Physics';
import type { MapId, PlayableMapId, Vec2 } from '../core/types';
import type { PickupKind } from '../entities/WorldObjects';

/**
 * Single source of truth for tactical crouch-peek cover dimensions:
 * - Crouched stickman hitbox top: CROUCH_H (32) + head top (32.5 px above floor) -> fully shielded behind 36 px.
 * - Standing stickman shoulder / horizontal muzzle Y: 41 px above floor -> cleanly clears 36 px by 5 px.
 */
export const CROUCH_COVER_HEIGHT = 36;
export const CROUCH_COVER_WIDTH = 44;

/** True when `s` is a single-height peekable cover piece (no stacked crate resting directly on top). */
export function isPeekableCover(s: Solid, solids: readonly Solid[]): boolean {
  if (s.kind !== 'crate' || s.h > CROUCH_COVER_HEIGHT + 2) return false;
  for (const o of solids) {
    if (o === s || o.kind !== 'crate') continue;
    const horizOverlap = o.x < s.x + s.w - 4 && o.x + o.w > s.x + 4;
    const sitsOnTop = Math.abs(o.y + o.h - s.y) <= 4;
    if (horizOverlap && sitsOnTop) return false;
  }
  return true;
}

/**
 * Crisp visual cue along the top edge of crouch-peek cover props (zero runtime perf cost on baked maps):
 * clean tactical top bevel cap + bright highlight rim + subtle dark underside crease.
 */
export function drawCrouchCoverRim(
  ctx: CanvasRenderingContext2D,
  s: Rect,
  capColor = '#d4b483',
  hiColor = 'rgba(255,244,218,0.68)',
): void {
  ctx.fillStyle = capColor;
  ctx.fillRect(s.x + 1, s.y, s.w - 2, 3.5);
  ctx.fillStyle = hiColor;
  ctx.fillRect(s.x + 2, s.y, s.w - 4, 1.4);
  ctx.fillStyle = 'rgba(0,0,0,0.34)';
  ctx.fillRect(s.x + 1, s.y + 3.5, s.w - 2, 1.2);
}

export interface NavNode {
  id: number;
  x: number;
  y: number;
}

export type EdgeType = 'walk' | 'jump' | 'drop' | 'ladder' | 'climb';

export interface NavEdge {
  from: number;
  to: number;
  type: EdgeType;
  cost: number;
}

export interface CoverSpot {
  x: number;
  y: number;
  side: number;
  height?: number;
}

export interface PickupSpawn {
  x: number;
  y: number;
  kind: PickupKind;
}

export interface MapMeta {
  id: MapId;
  name: string;
  tag: string;
  desc: string;
}

export const MAP_LIST: MapMeta[] = [
  {
    id: 'industrial',
    name: 'Industrial Complex',
    tag: 'FACTORY',
    desc: 'Multi-level platforms, ladders, climbable walls, crates & molten lava pit.',
  },
  {
    id: 'desert',
    name: 'Wild West Desert',
    tag: 'OUTPOST',
    desc: 'Sun-baked saloon, balconies, climbable timber beams, barrels & rolling tumbleweeds.',
  },
  {
    id: 'meadow',
    name: 'Green Meadow',
    tag: 'DAYLIGHT',
    desc: 'Bright sunlit field with hay bales, barn ledges & razor-sharp silhouette contrast.',
  },
  {
    id: 'sandbox',
    name: 'Open Sandbox',
    tag: 'TESTING',
    desc: 'Spacious flat & tiered range with breakable crates, jetpacks & quick bot resets.',
  },
  {
    id: 'villa',
    name: 'Courtyard Villa',
    tag: 'MEDITERRANEAN',
    desc: 'Two-story terracotta villas flanking a sunlit fountain courtyard & balcony cover.',
  },
  {
    id: 'town',
    name: 'Shattered Town',
    tag: 'RUINS',
    desc: 'War-torn rubble terraces, collapsed roofs, wall-bounce arches & lower underpass.',
  },
  {
    id: 'docks',
    name: 'Blackout Docks',
    tag: 'NIGHT PIER',
    desc: 'Floodlit harbor containers, overhead gantry & crisp high-contrast night visibility.',
  },
  {
    id: 'rooftops',
    name: 'Rooftops',
    tag: 'SKYLINE',
    desc: 'Three linked urban rooftops, AC crouch cover, skylights & lower scaffolding flank.',
  },
  {
    id: 'random',
    name: 'Random Map',
    tag: 'SHUFFLE',
    desc: 'Picks a different arena every match.',
  },
];

export const PLAYABLE_MAPS: PlayableMapId[] = [
  'industrial',
  'desert',
  'meadow',
  'sandbox',
  'villa',
  'town',
  'docks',
  'rooftops',
];

export const CTF_MAPS: PlayableMapId[] = PLAYABLE_MAPS.filter((m) => m !== 'sandbox');

export interface GameMap {
  readonly id: PlayableMapId;
  readonly name: string;
  readonly width: number;
  readonly height: number;
  readonly hasLava: boolean;
  solids: Solid[];
  ladders: Rect[];
  lava: Rect;
  spawns: Vec2[];
  flagBases?: { 1: Vec2; 2: Vec2 };
  breakableSpawns: Vec2[];
  pickupSpawns: PickupSpawn[];
  nodes: NavNode[];
  edges: NavEdge[];
  adj: NavEdge[][];
  cover: CoverSpot[];

  isInLava(x: number, y: number): boolean;
  nearestNode(x: number, y: number): number;
  sameSurface(x0: number, x1: number, y: number): boolean;
  findPath(from: number, to: number): number[];
  edgeBetween(a: number, b: number): NavEdge | undefined;
  renderBackground(ctx: CanvasRenderingContext2D, cam: Camera): void;
  renderGeometry(ctx: CanvasRenderingContext2D, time: number, cam?: Camera): void;
}

/** Shared viewport-cropped blit helper (zero offscreen pixel waste). */
export function blitCropped(
  ctx: CanvasRenderingContext2D,
  img: HTMLCanvasElement,
  destX: number,
  destY: number,
  cam: Camera,
): void {
  const vx0 = cam.left - 2;
  const vy0 = cam.top - 2;
  const vx1 = cam.left + cam.viewW + 2;
  const vy1 = cam.top + cam.viewH + 2;
  const x0 = Math.max(vx0, destX);
  const y0 = Math.max(vy0, destY);
  const x1 = Math.min(vx1, destX + img.width);
  const y1 = Math.min(vy1, destY + img.height);
  const w = x1 - x0;
  const h = y1 - y0;
  if (w <= 0 || h <= 0) return;
  ctx.drawImage(img, x0 - destX, y0 - destY, w, h, x0, y0, w, h);
}

/** Shared nav-graph Dijkstra + surface helpers so all maps stay concise. */
export function buildNavHelpers(
  solids: Solid[],
  nodes: NavNode[],
  adj: NavEdge[][],
): Pick<GameMap, 'nearestNode' | 'sameSurface' | 'findPath' | 'edgeBetween'> {
  const sameSurface = (x0: number, x1: number, y: number): boolean => {
    const a = Math.min(x0, x1);
    const b = Math.max(x0, x1);
    for (const s of solids) {
      if (s.kind === 'crate' || s.kind === 'pillar') continue;
      if (Math.abs(s.y - y) < 3 && s.x <= a + 4 && s.x + s.w >= b - 4) return true;
    }
    return false;
  };

  const nearestNode = (x: number, y: number): number => {
    let best = -1;
    let bd = Infinity;
    for (const n of nodes) {
      if (Math.abs(n.y - y) > 26) continue;
      const d = Math.abs(n.x - x);
      if (d < bd && sameSurface(n.x, x, n.y)) {
        bd = d;
        best = n.id;
      }
    }
    if (best >= 0) return best;
    for (const n of nodes) {
      const d = Math.hypot(n.x - x, (n.y - y) * 1.5);
      if (d < bd) {
        bd = d;
        best = n.id;
      }
    }
    return Math.max(0, best);
  };

  const findPath = (from: number, to: number): number[] => {
    const n = nodes.length;
    const dist = new Array<number>(n).fill(Infinity);
    const prev = new Array<number>(n).fill(-1);
    const done = new Array<boolean>(n).fill(false);
    dist[from] = 0;
    for (let iter = 0; iter < n; iter++) {
      let u = -1;
      let bd = Infinity;
      for (let i = 0; i < n; i++) {
        if (!done[i] && dist[i] < bd) {
          bd = dist[i];
          u = i;
        }
      }
      if (u < 0 || u === to) break;
      done[u] = true;
      for (const e of adj[u]) {
        const nd = dist[u] + e.cost;
        if (nd < dist[e.to]) {
          dist[e.to] = nd;
          prev[e.to] = u;
        }
      }
    }
    if (from !== to && prev[to] < 0) return [];
    const path: number[] = [];
    for (let c = to; c !== from && c >= 0; c = prev[c]) path.unshift(c);
    return path;
  };

  const edgeBetween = (a: number, b: number): NavEdge | undefined => adj[a]?.find((e) => e.to === b);

  return { nearestNode, sameSurface, findPath, edgeBetween };
}
