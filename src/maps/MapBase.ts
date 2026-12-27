import type { Camera } from '../core/Camera';
import type { Rect, Solid } from '../core/Physics';
import type { MapId, PlayableMapId, Vec2 } from '../core/types';
import type { PickupKind } from '../entities/WorldObjects';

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
    id: 'random',
    name: 'Random Map',
    tag: 'SHUFFLE',
    desc: 'Picks a different arena every match.',
  },
];

export const PLAYABLE_MAPS: PlayableMapId[] = ['industrial', 'desert', 'meadow', 'sandbox'];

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
