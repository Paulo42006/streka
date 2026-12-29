import type { Camera } from '../core/Camera';
import type { Rect, Solid, SolidKind } from '../core/Physics';
import type { PlayableMapId, Vec2 } from '../core/types';
import {
  CROUCH_COVER_HEIGHT,
  CROUCH_COVER_WIDTH,
  drawCrouchCoverRim,
  isPeekableCover,
  type CoverSpot,
  type EdgeType,
  type GameMap,
  type NavEdge,
  type NavNode,
  type PickupSpawn,
} from './MapBase';

export type { CoverSpot, EdgeType, NavEdge, NavNode };

interface Lamp {
  x: number;
  y: number;
  w: number;
  len: number;
  color: string;
  flicker?: boolean;
}

// deterministic PRNG for repeatable art
function mulberry(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const FAR_P = 0.25;
const MID_P = 0.55;

export class IndustrialMap implements GameMap {
  readonly id: PlayableMapId = 'industrial';
  readonly name = 'Industrial Complex';
  readonly width = 2400;
  readonly height = 1350;
  readonly hasLava = true;
  solids: Solid[] = [];
  ladders: Rect[] = [];
  lava: Rect = { x: 850, y: 1250, w: 700, h: 50 };
  spawns: Vec2[] = [];
  flagBases = { 1: { x: 135, y: 1000 }, 2: { x: 2265, y: 1000 } };
  breakableSpawns: Vec2[] = [];
  pickupSpawns: PickupSpawn[] = [];
  nodes: NavNode[] = [];
  edges: NavEdge[] = [];
  adj: NavEdge[][] = [];
  cover: CoverSpot[] = [];
  lamps: Lamp[] = [];

  private far: HTMLCanvasElement | null = null;
  private mid: HTMLCanvasElement | null = null;
  private staticMap: HTMLCanvasElement | null = null;
  private lavaGrad: CanvasGradient | null = null;
  private hazard: CanvasPattern | null = null;
  private grain: CanvasPattern | null = null;

  constructor() {
    this.buildGeometry();
    this.buildNav();
  }

  // =========================================================== geometry
  private add(x: number, y: number, w: number, h: number, kind: SolidKind, oneWay = false, climbable = false): void {
    this.solids.push({ x, y, w, h, kind, oneWay, climbable });
  }

  private buildGeometry(): void {
    const W = this.width;
    this.add(0, 0, 40, 1350, 'wall', false, true);
    this.add(W - 40, 0, 40, 1350, 'wall', false, true);
    this.add(0, 0, W, 40, 'ceiling');
    this.add(40, 1000, 810, 350, 'ground');
    this.add(1550, 1000, 810, 350, 'ground');
    this.add(850, 1300, 700, 50, 'ground');
    // catwalk over the pit
    this.add(1020, 1000, 360, 14, 'platform', true);
    // mid level
    this.add(40, 760, 620, 16, 'platform', true);
    this.add(1740, 760, 620, 16, 'platform', true);
    this.add(1050, 740, 300, 16, 'platform', true);
    // upper level
    this.add(40, 500, 520, 16, 'platform', true);
    this.add(1840, 500, 520, 16, 'platform', true);
    this.add(800, 360, 800, 18, 'platform', true);
    // hanging climbable steel columns
    this.add(790, 560, 44, 300, 'pillar', false, true);
    this.add(1566, 560, 44, 300, 'pillar', false, true);

    // crouch-peek cover crates (44x36) + stepped full-height double-stack at 294, mirrored left/right
    const CW = CROUCH_COVER_WIDTH;
    const CH = CROUCH_COVER_HEIGHT;
    const crates: [number, number][] = [
      [250, 1000 - CH],
      [294, 1000 - CH],
      [294, 1000 - 2 * CH],
      [690, 1000 - CH],
      [380, 760 - CH],
      [260, 500 - CH],
      [900, 360 - CH],
    ];
    for (const [x, y] of crates) {
      this.add(x, y, CW, CH, 'crate');
      const mx = W - x - CW;
      if (mx !== x) this.add(mx, y, CW, CH, 'crate');
    }

    // ladders: top sits 2px above the platform so climbers step onto it
    this.ladders = [
      { x: 596, y: 758, w: 28, h: 242 },
      { x: 470, y: 498, w: 28, h: 262 },
      { x: W - 596 - 28, y: 758, w: 28, h: 242 },
      { x: W - 470 - 28, y: 498, w: 28, h: 262 },
      { x: 1186, y: 738, w: 28, h: 262 },
      { x: 1110, y: 358, w: 28, h: 382 },
      { x: 1262, y: 358, w: 28, h: 382 },
    ];

    this.spawns = [
      { x: 120, y: 1000 },
      { x: 470, y: 1000 },
      { x: 1930, y: 1000 },
      { x: 2280, y: 1000 },
      { x: 200, y: 760 },
      { x: 2200, y: 760 },
      { x: 150, y: 500 },
      { x: 2250, y: 500 },
      { x: 1000, y: 360 },
      { x: 1400, y: 360 },
      { x: 1200, y: 740 },
      { x: 560, y: 760 },
      { x: 1840, y: 760 },
    ];

    // Destructible loot crates placed as extra tactical crouch-peek cover (kept clear of all ladder tops & bases)
    this.breakableSpawns = [
      { x: 520, y: 1000 - CH },
      { x: W - 520 - CW, y: 1000 - CH },
      { x: 1068, y: 1000 - CH },
      { x: 1020, y: 360 - CH },
      { x: 1178, y: 360 - CH },
      { x: 150, y: 760 - CH },
      { x: W - 150 - CW, y: 760 - CH },
    ];

    this.pickupSpawns = [{ x: 1200, y: 360, kind: 'jetpack' }];

    // cover spots beside single-height crouch-peek crates (standing cleanly shoots over 36px)
    const crateList = this.solids.filter((s) => s.kind === 'crate');
    const surfaces = [1000, 760, 500, 360, 740];
    for (const s of crateList) {
      if (!isPeekableCover(s, crateList)) continue;
      const fy = s.y + s.h;
      if (!surfaces.includes(fy)) continue;
      for (const [x, side] of [
        [s.x - 14, 1],
        [s.x + s.w + 14, -1],
      ]) {
        const blocked = crateList.some((o) => o.y + o.h === fy && x > o.x - 12 && x < o.x + o.w + 12);
        if (!blocked && this.sameSurface(x, x, fy)) this.cover.push({ x, y: fy, side, height: s.h });
      }
    }

    const warm = '255,196,130';
    const cool = '170,205,255';
    this.lamps = [
      { x: 300, y: 517, w: 320, len: 243, color: warm },
      { x: 330, y: 777, w: 340, len: 223, color: warm, flicker: true },
      { x: W - 300, y: 517, w: 320, len: 243, color: cool },
      { x: W - 330, y: 777, w: 340, len: 223, color: cool },
      { x: 1200, y: 42, w: 460, len: 318, color: '255,226,185' },
      { x: 960, y: 379, w: 300, len: 621, color: warm },
      { x: 1440, y: 379, w: 300, len: 621, color: cool },
      { x: 1200, y: 757, w: 260, len: 243, color: '255,210,160' },
    ];
  }

  isInLava(x: number, y: number): boolean {
    const l = this.lava;
    return (y > l.y + 6 && x > l.x && x < l.x + l.w) || y > this.height - 20;
  }

  // =========================================================== navigation
  private buildNav(): void {
    const W = this.width;
    const N = (x: number, y: number) => {
      this.nodes.push({ id: this.nodes.length, x, y });
      return this.nodes.length - 1;
    };
    // ground left 0-3, catwalk 4-6, ground right 7-10
    const gl = [N(70, 1000), N(420, 1000), N(610, 1000), N(830, 1000)];
    const cw = [N(1040, 1000), N(1200, 1000), N(1360, 1000)];
    const gr = [N(W - 830, 1000), N(W - 610, 1000), N(W - 420, 1000), N(W - 70, 1000)];
    // mid left/right
    const ml = [N(70, 760), N(484, 760), N(610, 760), N(645, 760)];
    const mr = [N(W - 645, 760), N(W - 610, 760), N(W - 484, 760), N(W - 70, 760)];
    // center mid
    const cm = [N(1070, 740), N(1124, 740), N(1200, 740), N(1276, 740), N(1330, 740)];
    // upper
    const ul = [N(70, 500), N(484, 500), N(545, 500)];
    const ur = [N(W - 545, 500), N(W - 484, 500), N(W - 70, 500)];
    // top center
    const tc = [N(820, 360), N(1124, 360), N(1276, 360), N(1580, 360)];

    const E = (a: number, b: number, type: EdgeType, both = true, extra = 0) => {
      const na = this.nodes[a];
      const nb = this.nodes[b];
      const cost = Math.hypot(na.x - nb.x, na.y - nb.y) + extra;
      this.edges.push({ from: a, to: b, type, cost });
      if (both) this.edges.push({ from: b, to: a, type, cost });
    };
    const chain = (ids: number[]) => {
      for (let i = 0; i < ids.length - 1; i++) E(ids[i], ids[i + 1], 'walk');
    };
    [gl, cw, gr, ml, mr, cm, ul, ur, tc].forEach(chain);

    // jumps over the lava gaps
    E(gl[3], cw[0], 'jump', true, 150);
    E(cw[2], gr[0], 'jump', true, 150);
    // upper <-> top center
    E(ul[2], tc[0], 'jump', true, 120);
    E(ur[0], tc[3], 'jump', true, 120);
    // ladders
    E(gl[2], ml[2], 'ladder', true, 40);
    E(ml[1], ul[1], 'ladder', true, 40);
    E(gr[1], mr[1], 'ladder', true, 40);
    E(mr[2], ur[1], 'ladder', true, 40);
    E(cw[1], cm[2], 'ladder', true, 40);
    E(cm[1], tc[1], 'ladder', true, 60);
    E(cm[3], tc[2], 'ladder', true, 60);
    // wall climbs (up) & drops (down)
    E(gl[0], ml[0], 'climb', false, 60);
    E(ml[0], ul[0], 'climb', false, 60);
    E(gr[3], mr[3], 'climb', false, 60);
    E(mr[3], ur[2], 'climb', false, 60);
    E(ml[0], gl[0], 'drop', false);
    E(ul[0], ml[0], 'drop', false);
    E(mr[3], gr[3], 'drop', false);
    E(ur[2], mr[3], 'drop', false);
    // walk-off drops
    E(ml[3], gl[3], 'drop', false);
    E(mr[0], gr[0], 'drop', false);
    E(ul[2], ml[2], 'drop', false);
    E(ur[0], mr[1], 'drop', false);
    // drop-through center mid -> catwalk
    E(cm[0], cw[0], 'drop', false);
    E(cm[4], cw[2], 'drop', false);

    this.adj = this.nodes.map(() => []);
    for (const e of this.edges) this.adj[e.from].push(e);
  }

  /** Nearest nav node on the same surface (fallback: nearest overall). */
  nearestNode(x: number, y: number): number {
    let best = -1;
    let bd = Infinity;
    for (const n of this.nodes) {
      if (Math.abs(n.y - y) > 26) continue;
      const d = Math.abs(n.x - x);
      if (d < bd && this.sameSurface(n.x, x, n.y)) {
        bd = d;
        best = n.id;
      }
    }
    if (best >= 0) return best;
    for (const n of this.nodes) {
      const d = Math.hypot(n.x - x, (n.y - y) * 1.5);
      if (d < bd) {
        bd = d;
        best = n.id;
      }
    }
    return best;
  }

  /** True if walking from x0 to x1 at feet level y stays on ground (no gap). */
  sameSurface(x0: number, x1: number, y: number): boolean {
    const a = Math.min(x0, x1);
    const b = Math.max(x0, x1);
    for (const s of this.solids) {
      if (s.kind === 'crate' || s.kind === 'pillar') continue;
      if (Math.abs(s.y - y) < 3 && s.x <= a + 4 && s.x + s.w >= b - 4) return true;
    }
    return false;
  }

  findPath(from: number, to: number): number[] {
    const n = this.nodes.length;
    const dist = new Array<number>(n).fill(Infinity);
    const prev = new Array<number>(n).fill(-1);
    const done = new Array<boolean>(n).fill(false);
    dist[from] = 0;
    for (let iter = 0; iter < n; iter++) {
      let u = -1;
      let bd = Infinity;
      for (let i = 0; i < n; i++) if (!done[i] && dist[i] < bd) {
        bd = dist[i];
        u = i;
      }
      if (u < 0 || u === to) break;
      done[u] = true;
      for (const e of this.adj[u]) {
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
  }

  edgeBetween(a: number, b: number): NavEdge | undefined {
    return this.adj[a]?.find((e) => e.to === b);
  }

  // =========================================================== rendering
  private ensureArt(): void {
    if (this.staticMap) return;
    this.hazard = makeHazardPattern();
    this.grain = makeGrainPattern();
    this.far = this.renderFar();
    this.mid = this.renderMid();
    this.staticMap = this.renderStaticMap();
  }

  get grainPattern(): CanvasPattern | null {
    this.ensureArt();
    return this.grain;
  }

  /**
   * Viewport-cropped blit helper: samples ONLY the visible camera rectangle from
   * an offscreen layer instead of blitting an entire 2400x1350 bitmap every frame.
   */
  private blitCropped(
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

  /**
   * Parallax backdrop + single pre-baked static industrial map (walls, lighting,
   * shafts, platforms, crates, trusses, ladders, grain, lamp halos).
   * Zero per-frame gradients and zero per-frame composite-op switches.
   */
  renderBackground(ctx: CanvasRenderingContext2D, cam: Camera): void {
    this.ensureArt();
    const l = cam.left;
    const t = cam.top;
    // Only fill behind parallax when the open center bay is visible in camera
    const centerVisible = l + cam.viewW > 765 && l < 1635;
    if (centerVisible) {
      ctx.fillStyle = '#0d0e11';
      ctx.fillRect(l - 2, t - 2, cam.viewW + 4, cam.viewH + 4);
      this.blitCropped(ctx, this.far!, l * (1 - FAR_P), t * (1 - FAR_P) - 60, cam);
      this.blitCropped(ctx, this.mid!, l * (1 - MID_P), t * (1 - MID_P) - 40, cam);
    }
    this.blitCropped(ctx, this.staticMap!, 0, 0, cam);
  }

  /** Static light shafts are pre-baked into staticMap; nothing needed per frame. */
  renderBackLight(_ctx: CanvasRenderingContext2D, _time: number): void {}

  /** Animated lava pit (viewport-culled so zero work when pit is offscreen). */
  renderGeometry(ctx: CanvasRenderingContext2D, time: number, cam?: Camera): void {
    this.ensureArt();
    const lv = this.lava;
    if (cam && (cam.top + cam.viewH < lv.y - 20 || cam.left + cam.viewW < lv.x || cam.left > lv.x + lv.w)) {
      return;
    }
    this.drawLava(ctx, time);
  }

  /** Static lamp halos & lava glow are pre-baked into staticMap; zero per-frame additive passes. */
  renderFrontLight(_ctx: CanvasRenderingContext2D, _time: number): void {}

  /** Combines back wall, volumetric light shafts, lava glow, foreground geometry and lamp halos ONCE. */
  private renderStaticMap(): HTMLCanvasElement {
    const c = canvas(this.width, this.height);
    const ctx = c.getContext('2d')!;

    // 1. Back wall, windows, trusses, chains, pipes, railings
    const back = this.renderBack();
    ctx.drawImage(back, 0, 0);

    // 2. Volumetric lamp cones, window light shafts & warm rising lava glow
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    for (const L of this.lamps) {
      const a = 0.16;
      const g = ctx.createLinearGradient(0, L.y, 0, L.y + L.len);
      g.addColorStop(0, `rgba(${L.color},${a})`);
      g.addColorStop(0.6, `rgba(${L.color},${a * 0.35})`);
      g.addColorStop(1, `rgba(${L.color},0)`);
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.moveTo(L.x - 30, L.y);
      ctx.lineTo(L.x + 30, L.y);
      ctx.lineTo(L.x + L.w / 2, L.y + L.len);
      ctx.lineTo(L.x - L.w / 2, L.y + L.len);
      ctx.closePath();
      ctx.fill();
    }
    const shaft = (x: number, y: number, w: number, h: number, dx: number, col: string) => {
      const g = ctx.createLinearGradient(x, y, x + dx, y + h);
      g.addColorStop(0, `rgba(${col},0.07)`);
      g.addColorStop(1, `rgba(${col},0)`);
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x + w, y);
      ctx.lineTo(x + w + dx, y + h);
      ctx.lineTo(x + dx, y + h);
      ctx.closePath();
      ctx.fill();
    };
    shaft(150, 130, 170, 380, 160, '255,190,120');
    shaft(420, 150, 120, 340, 140, '255,190,120');
    shaft(this.width - 320, 130, 170, 380, -160, '160,200,255');
    shaft(this.width - 540, 150, 120, 340, -140, '160,200,255');

    const lv = this.lava;
    const rg = ctx.createRadialGradient(lv.x + lv.w / 2, lv.y, 30, lv.x + lv.w / 2, lv.y - 100, 680);
    rg.addColorStop(0, 'rgba(255,110,30,0.40)');
    rg.addColorStop(0.4, 'rgba(255,80,20,0.13)');
    rg.addColorStop(1, 'rgba(255,60,10,0)');
    ctx.fillStyle = rg;
    ctx.fillRect(lv.x - 420, lv.y - 680, lv.w + 840, 760);
    ctx.restore();

    // 3. Ladders, solids, platforms, crates, pillars, baked surface grain & lamp fixtures
    for (const l of this.ladders) {
      ctx.strokeStyle = '#6f747c';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(l.x + 3, l.y - 10);
      ctx.lineTo(l.x + 3, l.y + l.h);
      ctx.moveTo(l.x + l.w - 3, l.y - 10);
      ctx.lineTo(l.x + l.w - 3, l.y + l.h);
      ctx.stroke();
      ctx.strokeStyle = '#575b62';
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      for (let y = l.y + 8; y < l.y + l.h; y += 15) {
        ctx.moveTo(l.x + 3, y);
        ctx.lineTo(l.x + l.w - 3, y);
      }
      ctx.stroke();
    }

    for (const s of this.solids) {
      switch (s.kind) {
        case 'ground':
          this.drawGround(ctx, s);
          break;
        case 'platform':
          this.drawPlatform(ctx, s);
          break;
        case 'crate':
          drawCrate(ctx, s, isPeekableCover(s, this.solids));
          break;
        case 'pillar':
          this.drawPillar(ctx, s);
          break;
        case 'wall':
        case 'ceiling':
          ctx.fillStyle = '#16171a';
          ctx.fillRect(s.x, s.y, s.w, s.h);
          ctx.fillStyle = '#24262b';
          if (s.kind === 'wall') ctx.fillRect(s.x < 100 ? s.x + s.w - 4 : s.x, s.y, 4, s.h);
          else ctx.fillRect(s.x, s.y + s.h - 4, s.w, 4);
          break;
      }
    }

    if (this.grain) {
      ctx.save();
      ctx.globalAlpha = 0.09;
      ctx.fillStyle = this.grain;
      for (const s of this.solids) if (s.kind !== 'wall' && s.kind !== 'ceiling') ctx.fillRect(s.x, s.y, s.w, s.h);
      ctx.restore();
    }

    for (const L of this.lamps) {
      ctx.fillStyle = '#2a2c31';
      ctx.fillRect(L.x - 34, L.y - 3, 68, 6);
      ctx.fillStyle = `rgba(${L.color},0.95)`;
      ctx.fillRect(L.x - 30, L.y + 2, 60, 2.5);
    }

    // 4. Lamp hotspot halos & lava surface bloom baked once
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    for (const L of this.lamps) {
      const g = ctx.createRadialGradient(L.x, L.y + 4, 0, L.x, L.y + 4, 58);
      g.addColorStop(0, `rgba(${L.color},0.34)`);
      g.addColorStop(1, `rgba(${L.color},0)`);
      ctx.fillStyle = g;
      ctx.fillRect(L.x - 58, L.y - 54, 116, 116);
    }
    const lb = ctx.createLinearGradient(0, lv.y - 90, 0, lv.y + 10);
    lb.addColorStop(0, 'rgba(255,120,40,0)');
    lb.addColorStop(1, 'rgba(255,140,50,0.28)');
    ctx.fillStyle = lb;
    ctx.fillRect(lv.x, lv.y - 90, lv.w, 100);
    ctx.restore();

    return c;
  }

  private drawGround(ctx: CanvasRenderingContext2D, s: Solid): void {
    const g = ctx.createLinearGradient(0, s.y, 0, s.y + s.h);
    g.addColorStop(0, '#2b2c30');
    g.addColorStop(1, '#141416');
    ctx.fillStyle = g;
    ctx.fillRect(s.x, s.y, s.w, s.h);
    // panel seams
    ctx.fillStyle = 'rgba(0,0,0,0.35)';
    for (let x = s.x + 60; x < s.x + s.w; x += 120) ctx.fillRect(x, s.y + 14, 2, s.h - 14);
    ctx.fillRect(s.x, s.y + 60, s.w, 2);
    // concrete top
    const tg = ctx.createLinearGradient(0, s.y, 0, s.y + 12);
    tg.addColorStop(0, '#7b7771');
    tg.addColorStop(1, '#4a4844');
    ctx.fillStyle = tg;
    ctx.fillRect(s.x, s.y, s.w, 12);
    ctx.fillStyle = '#9a958d';
    ctx.fillRect(s.x, s.y, s.w, 1.5);
    // hazard strips on pit edges
    if (this.hazard && s.y === 1000) {
      ctx.fillStyle = this.hazard;
      if (s.x + s.w === 850) ctx.fillRect(s.x + s.w - 90, s.y + 2, 90, 7);
      if (s.x === 1550) ctx.fillRect(s.x, s.y + 2, 90, 7);
    }
    // lava light on pit walls
    if (s.y === 1000) {
      const lg = ctx.createLinearGradient(0, 1300, 0, 1000);
      lg.addColorStop(0, 'rgba(255,100,30,0.45)');
      lg.addColorStop(1, 'rgba(255,100,30,0)');
      ctx.fillStyle = lg;
      if (s.x + s.w === 850) ctx.fillRect(s.x + s.w - 40, 1000, 40, 300);
      if (s.x === 1550) ctx.fillRect(s.x, 1000, 40, 300);
    }
  }

  private drawPlatform(ctx: CanvasRenderingContext2D, s: Solid): void {
    // truss underneath (visual only)
    ctx.strokeStyle = '#1f2125';
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    const depth = 20;
    for (let x = s.x + 4; x < s.x + s.w - 20; x += 26) {
      ctx.moveTo(x, s.y + s.h);
      ctx.lineTo(x + 13, s.y + s.h + depth);
      ctx.lineTo(x + 26, s.y + s.h);
    }
    ctx.moveTo(s.x + 4, s.y + s.h + depth);
    ctx.lineTo(s.x + s.w - 4, s.y + s.h + depth);
    ctx.stroke();
    // body
    const g = ctx.createLinearGradient(0, s.y, 0, s.y + s.h);
    g.addColorStop(0, '#4b4d52');
    g.addColorStop(1, '#25272b');
    ctx.fillStyle = g;
    ctx.fillRect(s.x, s.y, s.w, s.h);
    // hazard band
    if (this.hazard) {
      ctx.fillStyle = this.hazard;
      ctx.fillRect(s.x, s.y, s.w, 5);
    }
    ctx.fillStyle = 'rgba(255,255,255,0.18)';
    ctx.fillRect(s.x, s.y, s.w, 1);
    ctx.fillStyle = 'rgba(0,0,0,0.4)';
    for (let x = s.x + 40; x < s.x + s.w; x += 80) ctx.fillRect(x, s.y + 6, 1.5, s.h - 6);
  }

  private drawPillar(ctx: CanvasRenderingContext2D, s: Solid): void {
    ctx.fillStyle = '#2a2c31';
    ctx.fillRect(s.x, s.y, s.w, s.h);
    ctx.fillStyle = '#3a3d43';
    ctx.fillRect(s.x, s.y, 6, s.h);
    ctx.fillRect(s.x + s.w - 6, s.y, 6, s.h);
    ctx.fillStyle = '#1b1d21';
    ctx.fillRect(s.x + 14, s.y, s.w - 28, s.h);
    if (this.hazard) {
      ctx.fillStyle = this.hazard;
      ctx.fillRect(s.x, s.y, s.w, 14);
      ctx.fillRect(s.x, s.y + s.h - 14, s.w, 14);
    }
    ctx.fillStyle = '#555a61';
    for (let y = s.y + 24; y < s.y + s.h - 20; y += 30) {
      ctx.fillRect(s.x + 2, y, 2, 2);
      ctx.fillRect(s.x + s.w - 4, y, 2, 2);
    }
  }

  private drawLava(ctx: CanvasRenderingContext2D, t: number): void {
    const lv = this.lava;
    if (!this.lavaGrad) {
      const g = ctx.createLinearGradient(0, lv.y - 4, 0, lv.y + lv.h);
      g.addColorStop(0, '#ffe17a');
      g.addColorStop(0.18, '#ff8a24');
      g.addColorStop(0.55, '#d03a0c');
      g.addColorStop(1, '#5c1404');
      this.lavaGrad = g;
    }
    const surf = (x: number) => lv.y + Math.sin(x * 0.03 + t * 2) * 2.4;
    ctx.fillStyle = this.lavaGrad;
    ctx.fillRect(lv.x, lv.y - 1, lv.w, lv.h + 1);

    // Lightweight moving crust bars (no clip path needed)
    ctx.fillStyle = 'rgba(110,20,4,0.42)';
    for (let i = 0; i < 8; i++) {
      const dir = i % 2 ? 1 : -1;
      const cw = 36 + (i % 3) * 14;
      const cx = lv.x + ((((i * 119 + t * 14 * dir) % (lv.w - cw)) + (lv.w - cw)) % (lv.w - cw));
      const cy = lv.y + 12 + ((i * 29) % 28);
      ctx.fillRect(cx, cy, cw, 5);
    }
    ctx.fillStyle = 'rgba(255,240,170,0.5)';
    for (let i = 0; i < 6; i++) {
      const cx = lv.x + ((((i * 143 - t * 22) % (lv.w - 20)) + (lv.w - 20)) % (lv.w - 20));
      ctx.fillRect(cx, lv.y + 5 + (i % 3) * 7, 14 + (i % 3) * 6, 1.8);
    }
    ctx.strokeStyle = '#fff0b0';
    ctx.lineWidth = 2;
    ctx.beginPath();
    for (let x = lv.x; x <= lv.x + lv.w; x += 28) {
      if (x === lv.x) ctx.moveTo(x, surf(x));
      else ctx.lineTo(x, surf(x));
    }
    ctx.stroke();
  }

  // ------------------------------------------------- prerendered layers
  private renderFar(): HTMLCanvasElement {
    const W = Math.ceil(1050 + (this.width - 1050) * FAR_P) + 200;
    const H = this.height;
    const c = canvas(W, H);
    const ctx = c.getContext('2d')!;
    const r = mulberry(7);
    const g = ctx.createLinearGradient(0, 0, 0, H);
    g.addColorStop(0, '#0e1015');
    g.addColorStop(0.28, '#1c1e24');
    g.addColorStop(0.44, '#3b3532');
    g.addColorStop(0.5, '#5d4637');
    g.addColorStop(0.56, '#2c231f');
    g.addColorStop(1, '#120e0d');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);
    const hz = 660;
    const rg = ctx.createRadialGradient(W / 2, hz, 20, W / 2, hz, 800);
    rg.addColorStop(0, 'rgba(255,150,80,0.3)');
    rg.addColorStop(1, 'rgba(255,150,80,0)');
    ctx.fillStyle = rg;
    ctx.fillRect(0, 0, W, H);
    // smoke plumes
    for (let i = 0; i < 26; i++) {
      const x = r() * W;
      const y = 200 + r() * 380;
      const rad = 40 + r() * 120;
      const pg = ctx.createRadialGradient(x, y, 0, x, y, rad);
      pg.addColorStop(0, 'rgba(120,108,100,0.12)');
      pg.addColorStop(1, 'rgba(120,108,100,0)');
      ctx.fillStyle = pg;
      ctx.fillRect(x - rad, y - rad, rad * 2, rad * 2);
    }
    // stacks
    for (let i = 0; i < 16; i++) {
      const x = 30 + i * (W / 16) + r() * 40;
      const w = 16 + r() * 22;
      const h = 160 + r() * 300;
      ctx.fillStyle = '#26262b';
      ctx.fillRect(x, hz - h, w, h);
      ctx.fillStyle = '#34333a';
      ctx.fillRect(x - 2, hz - h, w + 4, 8);
      ctx.fillRect(x, hz - h + 40, w, 4);
      if (r() < 0.5) {
        ctx.fillStyle = 'rgba(255,80,40,0.8)';
        ctx.fillRect(x + w / 2 - 1.5, hz - h - 4, 3, 3);
      }
    }
    // buildings
    for (let x = 0; x < W; ) {
      const w = 60 + r() * 140;
      const h = 60 + r() * 170;
      ctx.fillStyle = r() < 0.5 ? '#202126' : '#1c1d22';
      ctx.fillRect(x, hz - h, w, h + 4);
      ctx.fillStyle = 'rgba(255,175,95,0.55)';
      for (let k = 0; k < 8; k++) if (r() < 0.6) ctx.fillRect(x + 6 + r() * (w - 14), hz - h + 10 + r() * (h - 20), 4, 3);
      x += w + r() * 20;
    }
    ctx.fillStyle = '#151314';
    ctx.fillRect(0, hz, W, H - hz);
    return c;
  }

  private renderMid(): HTMLCanvasElement {
    const W = Math.ceil(1050 + (this.width - 1050) * MID_P) + 200;
    const H = this.height;
    const c = canvas(W, H);
    const ctx = c.getContext('2d')!;
    const r = mulberry(21);
    const floor = 940;
    // silos / tanks
    for (let i = 0; i < 7; i++) {
      const x = 80 + i * (W / 7) + r() * 60;
      const w = 90 + r() * 80;
      const h = 260 + r() * 260;
      const y = floor - h;
      ctx.fillStyle = '#1d1f24';
      ctx.fillRect(x, y + 20, w, h - 20);
      ctx.beginPath();
      ctx.ellipse(x + w / 2, y + 20, w / 2, 20, 0, Math.PI, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = 'rgba(255,170,110,0.07)';
      ctx.fillRect(x, y + 20, 6, h - 20);
      ctx.fillStyle = '#25272d';
      for (let k = y + 60; k < floor; k += 70) ctx.fillRect(x, k, w, 3);
      // catwalk ring
      ctx.strokeStyle = '#2b2d33';
      ctx.lineWidth = 2;
      ctx.strokeRect(x - 10, y + 90, w + 20, 14);
    }
    // gantry truss
    ctx.strokeStyle = '#22242a';
    ctx.lineWidth = 6;
    ctx.beginPath();
    ctx.moveTo(0, 230);
    ctx.lineTo(W, 230);
    ctx.moveTo(0, 270);
    ctx.lineTo(W, 270);
    ctx.stroke();
    ctx.lineWidth = 3;
    ctx.beginPath();
    for (let x = 0; x < W; x += 40) {
      ctx.moveTo(x, 230);
      ctx.lineTo(x + 20, 270);
      ctx.lineTo(x + 40, 230);
    }
    ctx.stroke();
    // pipes
    ctx.lineWidth = 14;
    ctx.strokeStyle = '#1f2126';
    ctx.beginPath();
    ctx.moveTo(0, 820);
    ctx.lineTo(W * 0.4, 820);
    ctx.lineTo(W * 0.4 + 60, 760);
    ctx.lineTo(W, 760);
    ctx.stroke();
    ctx.fillStyle = '#17181b';
    ctx.fillRect(0, floor, W, H - floor);
    return c;
  }

  private renderBack(): HTMLCanvasElement {
    const W = this.width;
    const H = this.height;
    const c = canvas(W, H);
    const ctx = c.getContext('2d')!;
    const r = mulberry(99);

    const wallPanel = (x: number, y: number, w: number, h: number, base: string, dark: string, glass: [string, string], windows: Rect[]) => {
      const g = ctx.createLinearGradient(0, y, 0, y + h);
      g.addColorStop(0, dark);
      g.addColorStop(0.5, base);
      g.addColorStop(1, dark);
      ctx.fillStyle = g;
      ctx.fillRect(x, y, w, h);
      ctx.fillStyle = 'rgba(0,0,0,0.28)';
      for (let px = x + 90; px < x + w; px += 90) ctx.fillRect(px, y, 2, h);
      for (const py of [y + 260, y + 600]) ctx.fillRect(x, py, w, 3);
      ctx.fillStyle = 'rgba(255,255,255,0.08)';
      for (let px = x + 90; px < x + w; px += 90) for (let py = y + 20; py < y + h; py += 46) ctx.fillRect(px - 5, py, 2, 2);
      // grime
      for (let i = 0; i < 40; i++) {
        const gx = x + r() * w;
        const gy = y + r() * h;
        const rad = 20 + r() * 70;
        const gg = ctx.createRadialGradient(gx, gy, 0, gx, gy, rad);
        gg.addColorStop(0, 'rgba(10,6,4,0.22)');
        gg.addColorStop(1, 'rgba(10,6,4,0)');
        ctx.fillStyle = gg;
        ctx.fillRect(gx - rad, gy - rad, rad * 2, rad * 2);
      }
      for (const wnd of windows) {
        ctx.fillStyle = '#121112';
        ctx.fillRect(wnd.x - 6, wnd.y - 6, wnd.w + 12, wnd.h + 12);
        const wg = ctx.createLinearGradient(0, wnd.y, 0, wnd.y + wnd.h);
        wg.addColorStop(0, glass[0]);
        wg.addColorStop(1, glass[1]);
        ctx.fillStyle = wg;
        ctx.fillRect(wnd.x, wnd.y, wnd.w, wnd.h);
        ctx.fillStyle = '#1a1819';
        const cols = Math.max(2, Math.round(wnd.w / 32));
        const rows = Math.max(2, Math.round(wnd.h / 36));
        for (let i = 1; i < cols; i++) ctx.fillRect(wnd.x + (wnd.w / cols) * i - 2, wnd.y, 4, wnd.h);
        for (let i = 1; i < rows; i++) ctx.fillRect(wnd.x, wnd.y + (wnd.h / rows) * i - 2, wnd.w, 4);
        // a couple of broken panes
        ctx.fillStyle = 'rgba(20,18,18,0.75)';
        ctx.fillRect(wnd.x + 4, wnd.y + 4, wnd.w / cols - 6, wnd.h / rows - 6);
      }
    };

    const warmGlass: [string, string] = ['rgba(255,214,150,0.95)', 'rgba(214,128,58,0.85)'];
    const coolGlass: [string, string] = ['rgba(190,222,255,0.9)', 'rgba(80,128,190,0.8)'];
    wallPanel(40, 40, 740, 960, '#3c342f', '#221d1a', warmGlass, [
      { x: 150, y: 130, w: 170, h: 200 },
      { x: 420, y: 150, w: 120, h: 170 },
      { x: 170, y: 570, w: 120, h: 130 },
      { x: 370, y: 590, w: 90, h: 100 },
      { x: 520, y: 830, w: 110, h: 100 },
    ]);
    wallPanel(1620, 40, 740, 960, '#2c3238', '#181c20', coolGlass, [
      { x: W - 320, y: 130, w: 170, h: 200 },
      { x: W - 540, y: 150, w: 120, h: 170 },
      { x: W - 290, y: 570, w: 120, h: 130 },
      { x: W - 460, y: 590, w: 90, h: 100 },
      { x: W - 630, y: 830, w: 110, h: 100 },
    ]);

    // structural columns framing the open center
    for (const x of [770, W - 800]) {
      ctx.fillStyle = '#212328';
      ctx.fillRect(x, 40, 30, 960);
      ctx.fillStyle = '#2e3136';
      ctx.fillRect(x, 40, 5, 960);
      ctx.fillRect(x + 25, 40, 5, 960);
    }
    // top truss
    ctx.fillStyle = '#1d1f23';
    ctx.fillRect(780, 40, W - 1560, 24);
    ctx.strokeStyle = '#1d1f23';
    ctx.lineWidth = 4;
    ctx.beginPath();
    for (let x = 780; x < W - 780; x += 48) {
      ctx.moveTo(x, 64);
      ctx.lineTo(x + 24, 110);
      ctx.lineTo(x + 48, 64);
    }
    ctx.moveTo(780, 110);
    ctx.lineTo(W - 780, 110);
    ctx.stroke();

    // hanging chains
    const chain = (x: number, len: number) => {
      ctx.strokeStyle = '#2a2c30';
      ctx.lineWidth = 2;
      for (let y = 110; y < 110 + len; y += 9) {
        ctx.beginPath();
        if ((y / 9) % 2 < 1) ctx.ellipse(x, y, 2.4, 5, 0, 0, Math.PI * 2);
        else ctx.rect(x - 0.5, y - 4, 1, 8);
        ctx.stroke();
      }
    };
    chain(1010, 170);
    chain(1395, 240);
    chain(660, 120);
    chain(W - 660, 150);

    // pipes along walls
    const pipe = (pts: number[], rad: number, col: string) => {
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.strokeStyle = '#121315';
      ctx.lineWidth = rad * 2 + 4;
      ctx.beginPath();
      ctx.moveTo(pts[0], pts[1]);
      for (let i = 2; i < pts.length; i += 2) ctx.lineTo(pts[i], pts[i + 1]);
      ctx.stroke();
      ctx.strokeStyle = col;
      ctx.lineWidth = rad * 2;
      ctx.stroke();
      ctx.strokeStyle = 'rgba(255,255,255,0.08)';
      ctx.lineWidth = rad * 0.5;
      ctx.stroke();
    };
    pipe([40, 935, 700, 935, 700, 620, 740, 620], 11, '#34312f');
    pipe([W - 40, 935, W - 700, 935, W - 700, 620, W - 740, 620], 11, '#30353a');
    pipe([40, 470, 740, 470], 6, '#2e2b29');
    pipe([W - 40, 470, W - 740, 470], 6, '#2a2f34');

    // hazard columns near outer walls
    const hz = makeHazardPattern(ctx);
    if (hz) {
      ctx.fillStyle = hz;
      ctx.fillRect(40, 800, 22, 200);
      ctx.fillRect(W - 62, 800, 22, 200);
    }

    // pit background
    const pg = ctx.createLinearGradient(0, 1000, 0, 1300);
    pg.addColorStop(0, '#141011');
    pg.addColorStop(1, '#3a1608');
    ctx.fillStyle = pg;
    ctx.fillRect(850, 1000, 700, 300);
    ctx.fillStyle = 'rgba(0,0,0,0.3)';
    for (let y = 1010; y < 1300; y += 22) {
      ctx.fillRect(850, y, 700, 2);
      for (let x = 850 + ((y / 22) % 2) * 30; x < 1550; x += 60) ctx.fillRect(x, y, 2, 22);
    }
    pipe([850, 1110, 1550, 1110], 9, '#2b1d18');
    // catwalk support struts
    ctx.fillStyle = '#1c1a1a';
    for (const x of [1060, 1340]) ctx.fillRect(x - 5, 1014, 10, 240);
    ctx.strokeStyle = '#1c1a1a';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(1060, 1030);
    ctx.lineTo(1340, 1200);
    ctx.moveTo(1340, 1030);
    ctx.lineTo(1060, 1200);
    ctx.stroke();

    // railings behind platforms
    for (const s of this.solids) {
      if (!(s.kind === 'platform' || (s.kind === 'ground' && s.y === 1000))) continue;
      ctx.strokeStyle = 'rgba(160,126,48,0.85)';
      ctx.lineWidth = 2.5;
      const top = s.y - 26;
      ctx.beginPath();
      ctx.moveTo(s.x + 6, top);
      ctx.lineTo(s.x + s.w - 6, top);
      ctx.moveTo(s.x + 6, top + 12);
      ctx.lineTo(s.x + s.w - 6, top + 12);
      for (let x = s.x + 6; x <= s.x + s.w - 6; x += 58) {
        ctx.moveTo(x, top);
        ctx.lineTo(x, s.y);
      }
      ctx.stroke();
    }
    return c;
  }
}

// ---------------------------------------------------------------- helpers
function canvas(w: number, h: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

function makeHazardPattern(target?: CanvasRenderingContext2D): CanvasPattern | null {
  const c = canvas(16, 16);
  const x = c.getContext('2d')!;
  x.fillStyle = '#16161a';
  x.fillRect(0, 0, 16, 16);
  x.fillStyle = '#e0b12a';
  x.beginPath();
  x.moveTo(0, 0);
  x.lineTo(8, 0);
  x.lineTo(0, 8);
  x.closePath();
  x.moveTo(16, 0);
  x.lineTo(16, 8);
  x.lineTo(8, 16);
  x.lineTo(0, 16);
  x.closePath();
  x.fill();
  const ctx = target ?? x;
  return ctx.createPattern(c, 'repeat');
}

function makeGrainPattern(): CanvasPattern | null {
  const c = canvas(128, 128);
  const x = c.getContext('2d')!;
  const img = x.createImageData(128, 128);
  for (let i = 0; i < img.data.length; i += 4) {
    const v = Math.random() * 255;
    img.data[i] = img.data[i + 1] = img.data[i + 2] = v;
    img.data[i + 3] = 255;
  }
  x.putImageData(img, 0, 0);
  return x.createPattern(c, 'repeat');
}

function drawCrate(ctx: CanvasRenderingContext2D, s: Rect, peekable = false): void {
  ctx.fillStyle = '#5a3c1e';
  ctx.fillRect(s.x, s.y, s.w, s.h);
  ctx.fillStyle = '#9a6d3c';
  ctx.fillRect(s.x + 3, s.y + 3, s.w - 6, s.h - 6);
  ctx.fillStyle = '#86592d';
  for (let y = s.y + 9; y < s.y + s.h - 4; y += 8) ctx.fillRect(s.x + 4, y, s.w - 8, 1);
  ctx.strokeStyle = '#5a3c1e';
  ctx.lineWidth = 4;
  ctx.strokeRect(s.x + 2, s.y + 2, s.w - 4, s.h - 4);
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.moveTo(s.x + 5, s.y + 5);
  ctx.lineTo(s.x + s.w - 5, s.y + s.h - 5);
  ctx.moveTo(s.x + s.w - 5, s.y + 5);
  ctx.lineTo(s.x + 5, s.y + s.h - 5);
  ctx.stroke();
  if (peekable) {
    drawCrouchCoverRim(ctx, s, '#d8b47c', 'rgba(255,244,214,0.72)');
  } else {
    ctx.fillStyle = 'rgba(255,225,170,0.22)';
    ctx.fillRect(s.x, s.y, s.w, 2);
  }
  ctx.fillStyle = 'rgba(0,0,0,0.25)';
  ctx.fillRect(s.x, s.y + s.h - 3, s.w, 3);
}
