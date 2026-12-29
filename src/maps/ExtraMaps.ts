import type { Camera } from '../core/Camera';
import type { Rect, Solid, SolidKind } from '../core/Physics';
import type { MapId, PlayableMapId, Vec2 } from '../core/types';
import { IndustrialMap } from './IndustrialMap';
import { DocksMap, RooftopsMap, TownMap, VillaMap } from './NewMaps';
import {
  CROUCH_COVER_HEIGHT,
  CROUCH_COVER_WIDTH,
  PLAYABLE_MAPS,
  blitCropped,
  buildNavHelpers,
  drawCrouchCoverRim,
  isPeekableCover,
  type CoverSpot,
  type EdgeType,
  type GameMap,
  type NavEdge,
  type NavNode,
  type PickupSpawn,
} from './MapBase';

function mkCanvas(w: number, h: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

abstract class PrebakedMap implements GameMap {
  abstract readonly id: PlayableMapId;
  abstract readonly name: string;
  readonly width = 2400;
  readonly height = 1350;
  readonly hasLava = false;
  solids: Solid[] = [];
  ladders: Rect[] = [];
  lava: Rect = { x: 0, y: 9999, w: 0, h: 0 };
  spawns: Vec2[] = [];
  flagBases?: { 1: Vec2; 2: Vec2 };
  breakableSpawns: Vec2[] = [];
  pickupSpawns: PickupSpawn[] = [];
  nodes: NavNode[] = [];
  edges: NavEdge[] = [];
  adj: NavEdge[][] = [];
  cover: CoverSpot[] = [];

  protected staticMap: HTMLCanvasElement | null = null;
  private nav!: ReturnType<typeof buildNavHelpers>;

  protected add(x: number, y: number, w: number, h: number, kind: SolidKind, oneWay = false, climbable = false): void {
    this.solids.push({ x, y, w, h, kind, oneWay, climbable });
  }

  protected finalizeNav(surfaces: number[]): void {
    this.adj = this.nodes.map(() => []);
    for (const e of this.edges) this.adj[e.from].push(e);
    this.nav = buildNavHelpers(this.solids, this.nodes, this.adj);

    // Auto-compute crouch-peek cover spots beside single-height peekable crates
    const crates = this.solids.filter((s) => s.kind === 'crate');
    for (const s of crates) {
      if (!isPeekableCover(s, crates)) continue;
      const fy = s.y + s.h;
      if (!surfaces.includes(fy)) continue;
      for (const [x, side] of [
        [s.x - 14, 1],
        [s.x + s.w + 14, -1],
      ]) {
        const blocked = crates.some((o) => o.y + o.h === fy && x > o.x - 12 && x < o.x + o.w + 12);
        if (!blocked && this.nav.sameSurface(x, x, fy)) this.cover.push({ x, y: fy, side, height: s.h });
      }
    }
  }

  protected addNode(x: number, y: number): number {
    this.nodes.push({ id: this.nodes.length, x, y });
    return this.nodes.length - 1;
  }

  protected link(a: number, b: number, type: EdgeType, both = true, extra = 0): void {
    const na = this.nodes[a];
    const nb = this.nodes[b];
    const cost = Math.hypot(na.x - nb.x, na.y - nb.y) + extra;
    this.edges.push({ from: a, to: b, type, cost });
    if (both) this.edges.push({ from: b, to: a, type, cost });
  }

  protected chain(ids: number[]): void {
    for (let i = 0; i < ids.length - 1; i++) this.link(ids[i], ids[i + 1], 'walk');
  }

  isInLava(_x: number, y: number): boolean {
    return y > this.height - 10;
  }

  nearestNode(x: number, y: number): number {
    return this.nav.nearestNode(x, y);
  }
  sameSurface(x0: number, x1: number, y: number): boolean {
    return this.nav.sameSurface(x0, x1, y);
  }
  findPath(from: number, to: number): number[] {
    return this.nav.findPath(from, to);
  }
  edgeBetween(a: number, b: number): NavEdge | undefined {
    return this.nav.edgeBetween(a, b);
  }

  protected abstract bakeStaticMap(): HTMLCanvasElement;

  renderBackground(ctx: CanvasRenderingContext2D, cam: Camera): void {
    if (!this.staticMap) this.staticMap = this.bakeStaticMap();
    blitCropped(ctx, this.staticMap, 0, 0, cam);
  }

  renderGeometry(_ctx: CanvasRenderingContext2D, _time: number, _cam?: Camera): void {}
}

// ============================================================================
// MAP 2: WILD WEST DESERT
// ============================================================================
export class DesertMap extends PrebakedMap {
  readonly id: PlayableMapId = 'desert';
  readonly name = 'Wild West Desert';
  private weeds = [
    { startX: 160, r: 16, speed: 54, life: 13, phase: 0.4, seed: 1.1 },
    { startX: 980, r: 19, speed: 46, life: 15, phase: 5.2, seed: 2.7 },
    { startX: 1740, r: 14, speed: 62, life: 11, phase: 9.1, seed: 4.3 },
    { startX: 2150, r: 17, speed: 50, life: 14, phase: 3.0, seed: 6.2 },
  ];

  constructor() {
    super();
    const W = this.width;
    const F = 1040; // desert floor
    this.add(0, 0, 40, 1350, 'wall', false, true);
    this.add(W - 40, 0, 40, 1350, 'wall', false, true);
    this.add(0, 0, W, 40, 'ceiling');
    this.add(40, F, W - 80, 310, 'ground');

    // Saloon balconies (left & right) + central water tower / bridge
    this.add(120, 800, 580, 18, 'platform', true);
    this.add(W - 700, 800, 580, 18, 'platform', true);
    this.add(200, 560, 440, 18, 'platform', true);
    this.add(W - 640, 560, 440, 18, 'platform', true);
    this.add(880, 740, 640, 18, 'platform', true);
    this.add(1020, 480, 360, 18, 'platform', true);

    // Climbable wooden support beams
    this.add(760, 560, 36, 320, 'pillar', false, true);
    this.add(W - 796, 560, 36, 320, 'pillar', false, true);

    // Static barrels/crates standardized to CROUCH_COVER_HEIGHT (36px) for clean crouch-peek duels
    const CW = CROUCH_COVER_WIDTH;
    const CH = CROUCH_COVER_HEIGHT;
    for (const [x, y] of [
      [420, F - CH],
      [940, F - CH],
      [1416, F - CH],
      [1936, F - CH],
      [340, 800 - CH],
      [W - 384, 800 - CH],
      [450, 560 - CH],
      [W - 494, 560 - CH],
      [1040, 740 - CH],
      [1316, 740 - CH],
      [1092, 480 - CH],
      [1264, 480 - CH],
    ]) {
      this.add(x, y, CW, CH, 'crate');
    }

    this.ladders = [
      { x: 640, y: 798, w: 28, h: F - 798 },
      { x: 260, y: 558, w: 28, h: 242 },
      { x: W - 668, y: 798, w: 28, h: F - 798 },
      { x: W - 288, y: 558, w: 28, h: 242 },
      { x: 1186, y: 738, w: 28, h: F - 738 },
      { x: 1186, y: 478, w: 28, h: 262 },
    ];

    this.spawns = [
      { x: 140, y: F },
      { x: 560, y: F },
      { x: 1200, y: F },
      { x: 1840, y: F },
      { x: 2260, y: F },
      { x: 420, y: 800 },
      { x: 1980, y: 800 },
      { x: 400, y: 560 },
      { x: 2000, y: 560 },
      { x: 1200, y: 480 },
    ];

    this.breakableSpawns = [
      { x: 720, y: F - CH },
      { x: 1090, y: F - CH },
      { x: 1266, y: F - CH },
      { x: 1636, y: F - CH },
      { x: 500, y: 800 - CH },
      { x: W - 544, y: 800 - CH },
    ];

    this.pickupSpawns = [{ x: 1200, y: 480, kind: 'jetpack' }];
    this.flagBases = { 1: { x: 155, y: F }, 2: { x: W - 155, y: F } };

    // Nav graph
    const g = [this.addNode(100, F), this.addNode(654, F), this.addNode(1200, F), this.addNode(W - 654, F), this.addNode(W - 100, F)];
    const l1 = [this.addNode(160, 800), this.addNode(274, 800), this.addNode(654, 800)];
    const r1 = [this.addNode(W - 654, 800), this.addNode(W - 274, 800), this.addNode(W - 160, 800)];
    const l2 = [this.addNode(274, 560), this.addNode(580, 560)];
    const r2 = [this.addNode(W - 580, 560), this.addNode(W - 274, 560)];
    const c1 = [this.addNode(920, 740), this.addNode(1200, 740), this.addNode(1480, 740)];
    const c2 = [this.addNode(1060, 480), this.addNode(1200, 480), this.addNode(1340, 480)];

    [g, l1, r1, l2, r2, c1, c2].forEach((arr) => this.chain(arr));
    this.link(g[1], l1[2], 'ladder');
    this.link(l1[1], l2[0], 'ladder');
    this.link(g[3], r1[0], 'ladder');
    this.link(r1[1], r2[1], 'ladder');
    this.link(g[2], c1[1], 'ladder');
    this.link(c1[1], c2[1], 'ladder');
    this.link(l1[2], c1[0], 'jump', true, 80);
    this.link(c1[2], r1[0], 'jump', true, 80);
    this.link(l2[1], c2[0], 'jump', true, 120);
    this.link(c2[2], r2[0], 'jump', true, 120);
    this.link(l1[0], g[0], 'drop', false);
    this.link(r1[2], g[4], 'drop', false);
    this.link(c1[0], g[1], 'drop', false);
    this.link(c1[2], g[3], 'drop', false);

    this.finalizeNav([F, 800, 560, 740, 480]);
  }

  protected bakeStaticMap(): HTMLCanvasElement {
    const W = this.width;
    const H = this.height;
    const F = 1040;
    const c = mkCanvas(W, H);
    const ctx = c.getContext('2d')!;

    // Warm dry desert sky gradient
    const sky = ctx.createLinearGradient(0, 0, 0, F);
    sky.addColorStop(0, '#c89e70');
    sky.addColorStop(0.45, '#e2be8f');
    sky.addColorStop(0.85, '#ecd2a8');
    sky.addColorStop(1, '#d8b27c');
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, W, H);

    // Sun disc + soft dry haze
    ctx.fillStyle = 'rgba(255,244,210,0.65)';
    ctx.beginPath();
    ctx.arc(1780, 220, 62, 0, Math.PI * 2);
    ctx.fill();

    // Distant desert mesas
    ctx.fillStyle = '#bd8f60';
    ctx.beginPath();
    ctx.moveTo(0, F);
    ctx.lineTo(0, 760);
    ctx.lineTo(240, 760);
    ctx.lineTo(310, 650);
    ctx.lineTo(540, 650);
    ctx.lineTo(620, 770);
    ctx.lineTo(1060, 770);
    ctx.lineTo(1160, 610);
    ctx.lineTo(1460, 610);
    ctx.lineTo(1550, 750);
    ctx.lineTo(1960, 750);
    ctx.lineTo(2050, 640);
    ctx.lineTo(2320, 640);
    ctx.lineTo(W, 740);
    ctx.lineTo(W, F);
    ctx.closePath();
    ctx.fill();

    // Mid-distance dunes
    ctx.fillStyle = '#c89b6b';
    ctx.beginPath();
    ctx.moveTo(0, F);
    for (let x = 0; x <= W; x += 120) {
      ctx.lineTo(x, 895 + Math.sin(x * 0.0045) * 32);
    }
    ctx.lineTo(W, F);
    ctx.closePath();
    ctx.fill();

    // Wooden Saloon facades behind left & right balconies
    const drawSaloon = (x: number, w: number, label: string) => {
      ctx.fillStyle = '#7b5333';
      ctx.fillRect(x, 470, w, F - 470);
      ctx.fillStyle = '#684326';
      ctx.fillRect(x - 10, 445, w + 20, 32);
      // Plank lines
      ctx.fillStyle = 'rgba(35,18,6,0.22)';
      for (let py = 490; py < F; py += 26) ctx.fillRect(x, py, w, 2);
      // Warm saloon windows
      ctx.fillStyle = '#3c2514';
      for (let wx = x + 46; wx < x + w - 80; wx += 130) {
        ctx.fillRect(wx - 4, 620, 68, 92);
        ctx.fillRect(wx - 4, 860, 68, 92);
        ctx.fillStyle = '#d4a35e';
        ctx.fillRect(wx, 624, 60, 84);
        ctx.fillRect(wx, 864, 60, 84);
        ctx.fillStyle = '#3c2514';
      }
      // Signboard
      ctx.fillStyle = '#4a2e19';
      ctx.fillRect(x + w * 0.25, 488, w * 0.5, 40);
      ctx.strokeStyle = '#c99c58';
      ctx.lineWidth = 2;
      ctx.strokeRect(x + w * 0.25, 488, w * 0.5, 40);
      ctx.fillStyle = '#f3d49b';
      ctx.font = '700 22px "Chakra Petch", serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, x + w * 0.5, 509);
    };
    drawSaloon(140, 520, 'SALOON');
    drawSaloon(W - 660, 520, 'GENERAL STORE');

    // Central water tower struts
    ctx.strokeStyle = '#6c492a';
    ctx.lineWidth = 8;
    ctx.beginPath();
    ctx.moveTo(1050, 496);
    ctx.lineTo(1010, F);
    ctx.moveTo(1350, 496);
    ctx.lineTo(1390, F);
    ctx.stroke();

    // Subtle warm sand haze near horizon
    const haze = ctx.createLinearGradient(0, 740, 0, F);
    haze.addColorStop(0, 'rgba(242,216,170,0)');
    haze.addColorStop(1, 'rgba(242,216,170,0.22)');
    ctx.fillStyle = haze;
    ctx.fillRect(0, 740, W, F - 740);

    // Ladders
    for (const l of this.ladders) {
      ctx.strokeStyle = '#5c3b1e';
      ctx.lineWidth = 3.5;
      ctx.beginPath();
      ctx.moveTo(l.x + 3, l.y - 8);
      ctx.lineTo(l.x + 3, l.y + l.h);
      ctx.moveTo(l.x + l.w - 3, l.y - 8);
      ctx.lineTo(l.x + l.w - 3, l.y + l.h);
      for (let y = l.y + 10; y < l.y + l.h; y += 16) {
        ctx.moveTo(l.x + 3, y);
        ctx.lineTo(l.x + l.w - 3, y);
      }
      ctx.stroke();
    }

    // Solids
    for (const s of this.solids) {
      if (s.kind === 'ground') {
        ctx.fillStyle = '#c4935a';
        ctx.fillRect(s.x, s.y, s.w, s.h);
        ctx.fillStyle = '#ddb078';
        ctx.fillRect(s.x, s.y, s.w, 16);
        ctx.fillStyle = '#996d3c';
        ctx.fillRect(s.x, s.y + 16, s.w, 4);
      } else if (s.kind === 'platform') {
        // Wooden balcony railing behind
        ctx.strokeStyle = '#6c4727';
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        ctx.moveTo(s.x + 6, s.y - 24);
        ctx.lineTo(s.x + s.w - 6, s.y - 24);
        for (let rx = s.x + 12; rx < s.x + s.w - 6; rx += 42) {
          ctx.moveTo(rx, s.y - 24);
          ctx.lineTo(rx, s.y);
        }
        ctx.stroke();
        ctx.fillStyle = '#754b28';
        ctx.fillRect(s.x, s.y, s.w, s.h);
        ctx.fillStyle = '#9b683b';
        ctx.fillRect(s.x, s.y, s.w, 5);
        ctx.fillStyle = '#472c16';
        ctx.fillRect(s.x, s.y + s.h - 3, s.w, 3);
      } else if (s.kind === 'pillar') {
        ctx.fillStyle = '#6b4423';
        ctx.fillRect(s.x, s.y, s.w, s.h);
        ctx.fillStyle = '#8b5b31';
        ctx.fillRect(s.x + 4, s.y, 7, s.h);
        ctx.fillStyle = '#3d2511';
        for (let py = s.y + 20; py < s.y + s.h - 10; py += 38) ctx.fillRect(s.x, py, s.w, 3);
      } else if (s.kind === 'crate') {
        // Wooden barrel / crate (crouch-peek cover with crisp top bevel rim)
        ctx.fillStyle = '#5c381a';
        ctx.fillRect(s.x, s.y, s.w, s.h);
        ctx.fillStyle = '#8c5a2f';
        ctx.fillRect(s.x + 3, s.y + 3, s.w - 6, s.h - 6);
        ctx.fillStyle = '#373b42';
        ctx.fillRect(s.x, s.y + 9, s.w, 3.5);
        ctx.fillRect(s.x, s.y + s.h - 11, s.w, 3.5);
        if (isPeekableCover(s, this.solids)) {
          drawCrouchCoverRim(ctx, s, '#d8b077', 'rgba(255,244,218,0.74)');
        }
      } else {
        ctx.fillStyle = '#5d3e24';
        ctx.fillRect(s.x, s.y, s.w, s.h);
      }
    }
    return c;
  }

  override renderGeometry(ctx: CanvasRenderingContext2D, time: number, cam?: Camera): void {
    // Layered, tangled dry-twig tumbleweeds with finite lifetime & smooth fade-in/out
    const F = 1040;
    ctx.save();
    ctx.lineCap = 'round';
    for (const w of this.weeds) {
      const cycle = ((time + w.phase) % w.life) / w.life; // 0 -> 1 over lifetime
      const fadeIn = Math.min(1, cycle / 0.14);
      const fadeOut = Math.min(1, (1 - cycle) / 0.18);
      const alpha = Math.min(fadeIn, fadeOut) * 0.85;
      if (alpha <= 0.02) continue;

      const x = ((w.startX + (time + w.phase) * w.speed) % (this.width + 160)) - 80;
      if (cam && (x + w.r + 12 < cam.left || x - w.r - 12 > cam.left + cam.viewW || F - w.r * 2 - 12 > cam.top + cam.viewH)) {
        continue;
      }
      const bounce = Math.abs(Math.sin(time * 3.1 + w.seed)) * 5.5;
      const y = F - w.r - bounce + 2;
      const rot = (x / w.r) * 0.72;

      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.translate(x, y);
      // Soft ground shadow
      ctx.fillStyle = 'rgba(72,46,20,0.22)';
      ctx.fillRect(-w.r * 0.65, w.r + bounce - 3, w.r * 1.3, 3);
      ctx.rotate(rot);

      const r = w.r;
      // Outer tangled twig silhouette
      ctx.strokeStyle = '#6f4e2b';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      for (let i = 0; i < 6; i++) {
        const a0 = i * 1.05 + w.seed;
        const r0 = r * (0.68 + 0.3 * Math.sin(i * 2.3 + w.seed));
        const a1 = a0 + 1.85;
        const r1 = r * (0.62 + 0.34 * Math.cos(i * 1.7 + w.seed));
        const mx = Math.cos(a0 + 0.9) * r * 0.35;
        const my = Math.sin(a0 + 0.9) * r * 0.35;
        ctx.moveTo(Math.cos(a0) * r0, Math.sin(a0) * r0);
        ctx.quadraticCurveTo(mx, my, Math.cos(a1) * r1, Math.sin(a1) * r1);
      }
      ctx.stroke();

      // Lighter inner dry brush twigs
      ctx.strokeStyle = '#9c7546';
      ctx.lineWidth = 1.15;
      ctx.beginPath();
      for (let i = 0; i < 5; i++) {
        const a = i * 1.26 + w.seed * 1.4;
        const rad = r * (0.48 + 0.35 * Math.sin(i * 3.1));
        ctx.moveTo(Math.cos(a) * rad, Math.sin(a) * rad);
        ctx.lineTo(Math.cos(a + 2.3) * r * 0.85, Math.sin(a + 2.3) * r * 0.85);
        ctx.moveTo(Math.cos(a + 0.5) * r * 0.45, Math.sin(a + 0.5) * r * 0.45);
        ctx.lineTo(Math.cos(a + 1.3) * r * 0.96, Math.sin(a + 1.3) * r * 0.96);
      }
      ctx.stroke();
      ctx.restore();
    }
    ctx.restore();
  }
}

// ============================================================================
// MAP 3: GREEN MEADOW (Vibrant sunlit daylight contrast)
// ============================================================================
export class MeadowMap extends PrebakedMap {
  readonly id: PlayableMapId = 'meadow';
  readonly name = 'Green Meadow';

  constructor() {
    super();
    const W = this.width;
    const F = 1050;
    this.add(0, 0, 40, 1350, 'wall', false, true);
    this.add(W - 40, 0, 40, 1350, 'wall', false, true);
    this.add(0, 0, W, 40, 'ceiling');
    this.add(40, F, W - 80, 300, 'ground');

    // Timber barn decks & orchard platforms
    this.add(100, 810, 520, 16, 'platform', true);
    this.add(W - 620, 810, 520, 16, 'platform', true);
    this.add(840, 770, 720, 16, 'platform', true);
    this.add(300, 550, 420, 16, 'platform', true);
    this.add(W - 720, 550, 420, 16, 'platform', true);
    this.add(980, 490, 440, 16, 'platform', true);

    // Climbable wooden windmill / barn posts
    this.add(740, 550, 34, 300, 'pillar', false, true);
    this.add(W - 774, 550, 34, 300, 'pillar', false, true);

    // Hay bales (crates) standardized to CROUCH_COVER_HEIGHT (36px) for crouch-peek cover
    const CW = CROUCH_COVER_WIDTH;
    const CH = CROUCH_COVER_HEIGHT;
    for (const [x, y] of [
      [340, F - CH],
      [880, F - CH],
      [1476, F - CH],
      [2016, F - CH],
      [1060, 770 - CH],
      [1296, 770 - CH],
      [460, 810 - CH],
      [W - 504, 810 - CH],
      [560, 550 - CH],
      [W - 604, 550 - CH],
    ]) {
      this.add(x, y, CW, CH, 'crate');
    }

    this.ladders = [
      { x: 560, y: 808, w: 28, h: F - 808 },
      { x: W - 588, y: 808, w: 28, h: F - 808 },
      { x: 350, y: 548, w: 28, h: 262 },
      { x: W - 378, y: 548, w: 28, h: 262 },
      { x: 1186, y: 768, w: 28, h: F - 768 },
      { x: 1186, y: 488, w: 28, h: 282 },
    ];

    this.spawns = [
      { x: 140, y: F },
      { x: 640, y: F },
      { x: 1200, y: F },
      { x: 1760, y: F },
      { x: 2260, y: F },
      { x: 300, y: 810 },
      { x: 2100, y: 810 },
      { x: 510, y: 550 },
      { x: 1890, y: 550 },
      { x: 1200, y: 490 },
    ];

    this.breakableSpawns = [
      { x: 468, y: F - CH },
      { x: 1086, y: F - CH },
      { x: 1888, y: F - CH },
      { x: 940, y: 770 - CH },
      { x: 1416, y: 770 - CH },
      { x: 1060, y: 490 - CH },
    ];

    this.pickupSpawns = [{ x: 1200, y: 490, kind: 'jetpack' }];
    this.flagBases = { 1: { x: 155, y: F }, 2: { x: W - 155, y: F } };

    const g = [this.addNode(100, F), this.addNode(574, F), this.addNode(1200, F), this.addNode(W - 574, F), this.addNode(W - 100, F)];
    const l1 = [this.addNode(140, 810), this.addNode(364, 810), this.addNode(574, 810)];
    const r1 = [this.addNode(W - 574, 810), this.addNode(W - 364, 810), this.addNode(W - 140, 810)];
    const l2 = [this.addNode(364, 550), this.addNode(660, 550)];
    const r2 = [this.addNode(W - 660, 550), this.addNode(W - 364, 550)];
    const c1 = [this.addNode(880, 770), this.addNode(1200, 770), this.addNode(1520, 770)];
    const c2 = [this.addNode(1020, 490), this.addNode(1200, 490), this.addNode(1380, 490)];

    [g, l1, r1, l2, r2, c1, c2].forEach((arr) => this.chain(arr));
    this.link(g[1], l1[2], 'ladder');
    this.link(g[3], r1[0], 'ladder');
    this.link(l1[1], l2[0], 'ladder');
    this.link(r1[1], r2[1], 'ladder');
    this.link(g[2], c1[1], 'ladder');
    this.link(c1[1], c2[1], 'ladder');
    this.link(l1[2], c1[0], 'jump', true, 70);
    this.link(c1[2], r1[0], 'jump', true, 70);
    this.link(l2[1], c2[0], 'jump', true, 100);
    this.link(c2[2], r2[0], 'jump', true, 100);
    this.link(l1[0], g[0], 'drop', false);
    this.link(r1[2], g[4], 'drop', false);

    this.finalizeNav([F, 810, 770, 550, 490]);
  }

  protected bakeStaticMap(): HTMLCanvasElement {
    const W = this.width;
    const H = this.height;
    const F = 1050;
    const c = mkCanvas(W, H);
    const ctx = c.getContext('2d')!;

    // Bright sunlit sky
    const sky = ctx.createLinearGradient(0, 0, 0, F);
    sky.addColorStop(0, '#58a8ea');
    sky.addColorStop(0.55, '#9ed4fa');
    sky.addColorStop(1, '#dcf2ff');
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, W, H);

    // Soft bright clouds
    ctx.fillStyle = 'rgba(255,255,255,0.82)';
    const cloud = (cx: number, cy: number, s: number) => {
      ctx.beginPath();
      ctx.arc(cx, cy, 34 * s, 0, Math.PI * 2);
      ctx.arc(cx + 32 * s, cy - 10 * s, 40 * s, 0, Math.PI * 2);
      ctx.arc(cx + 68 * s, cy, 30 * s, 0, Math.PI * 2);
      ctx.fill();
    };
    cloud(260, 210, 1.2);
    cloud(820, 160, 1.5);
    cloud(1480, 200, 1.3);
    cloud(2020, 175, 1.1);

    // Distant lush rolling hills
    ctx.fillStyle = '#7ec96c';
    ctx.beginPath();
    ctx.moveTo(0, F);
    for (let x = 0; x <= W; x += 80) {
      ctx.lineTo(x, 825 + Math.sin(x * 0.0028) * 58 + Math.cos(x * 0.0055) * 22);
    }
    ctx.lineTo(W, F);
    ctx.closePath();
    ctx.fill();

    // Closer meadow hill
    ctx.fillStyle = '#5eb44d';
    ctx.beginPath();
    ctx.moveTo(0, F);
    for (let x = 0; x <= W; x += 80) {
      ctx.lineTo(x, 910 + Math.cos(x * 0.0036 + 1) * 40);
    }
    ctx.lineTo(W, F);
    ctx.closePath();
    ctx.fill();

    // Windmill tower silhouette in the center background
    ctx.fillStyle = '#7c5f48';
    ctx.beginPath();
    ctx.moveTo(1164, 620);
    ctx.lineTo(1236, 620);
    ctx.lineTo(1264, F);
    ctx.lineTo(1136, F);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = '#5e4431';
    ctx.beginPath();
    ctx.arc(1200, 620, 38, Math.PI, Math.PI * 2);
    ctx.fill();

    // Wooden farm fence along the meadow floor
    ctx.strokeStyle = '#9c7850';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(40, F - 30);
    ctx.lineTo(W - 40, F - 30);
    ctx.moveTo(40, F - 14);
    ctx.lineTo(W - 40, F - 14);
    for (let fx = 60; fx < W - 40; fx += 72) {
      ctx.moveTo(fx, F - 40);
      ctx.lineTo(fx, F);
    }
    ctx.stroke();

    // Ladders
    for (const l of this.ladders) {
      ctx.strokeStyle = '#755334';
      ctx.lineWidth = 3.2;
      ctx.beginPath();
      ctx.moveTo(l.x + 3, l.y - 8);
      ctx.lineTo(l.x + 3, l.y + l.h);
      ctx.moveTo(l.x + l.w - 3, l.y - 8);
      ctx.lineTo(l.x + l.w - 3, l.y + l.h);
      for (let y = l.y + 10; y < l.y + l.h; y += 16) {
        ctx.moveTo(l.x + 3, y);
        ctx.lineTo(l.x + l.w - 3, y);
      }
      ctx.stroke();
    }

    // Solids
    for (const s of this.solids) {
      if (s.kind === 'ground') {
        ctx.fillStyle = '#4e3b29';
        ctx.fillRect(s.x, s.y, s.w, s.h);
        ctx.fillStyle = '#49a83c';
        ctx.fillRect(s.x, s.y, s.w, 18);
        ctx.fillStyle = '#73d45c';
        ctx.fillRect(s.x, s.y, s.w, 6);
      } else if (s.kind === 'platform') {
        ctx.fillStyle = '#7a5738';
        ctx.fillRect(s.x, s.y, s.w, s.h);
        ctx.fillStyle = '#a3794e';
        ctx.fillRect(s.x, s.y, s.w, 5);
        ctx.fillStyle = '#4c341f';
        ctx.fillRect(s.x, s.y + s.h - 3, s.w, 3);
      } else if (s.kind === 'pillar') {
        ctx.fillStyle = '#715134';
        ctx.fillRect(s.x, s.y, s.w, s.h);
        ctx.fillStyle = '#946e48';
        ctx.fillRect(s.x + 4, s.y, 6, s.h);
      } else if (s.kind === 'crate') {
        // Golden hay bale cover (standardized crouch-peek height + bright straw top rim)
        ctx.fillStyle = '#c29232';
        ctx.fillRect(s.x, s.y, s.w, s.h);
        ctx.fillStyle = '#e0b34c';
        ctx.fillRect(s.x + 3, s.y + 3, s.w - 6, s.h - 6);
        ctx.fillStyle = '#9c6e20';
        ctx.fillRect(s.x + 11, s.y, 3, s.h);
        ctx.fillRect(s.x + s.w - 14, s.y, 3, s.h);
        if (isPeekableCover(s, this.solids)) {
          drawCrouchCoverRim(ctx, s, '#f2d06b', 'rgba(255,252,228,0.82)');
        }
      } else {
        ctx.fillStyle = '#4e6f45';
        ctx.fillRect(s.x, s.y, s.w, s.h);
      }
    }
    return c;
  }

  override renderGeometry(ctx: CanvasRenderingContext2D, time: number, cam?: Camera): void {
    // Slowly turning windmill sails (4 simple lines — zero perf cost)
    const cx = 1200;
    const cy = 620;
    if (cam && (cx + 120 < cam.left || cx - 120 > cam.left + cam.viewW || cy + 120 < cam.top || cy - 120 > cam.top + cam.viewH)) {
      return;
    }
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(time * 0.45);
    ctx.strokeStyle = 'rgba(72,52,36,0.75)';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(-98, 0);
    ctx.lineTo(98, 0);
    ctx.moveTo(0, -98);
    ctx.lineTo(0, 98);
    ctx.stroke();
    ctx.fillStyle = 'rgba(235,222,196,0.65)';
    for (let i = 0; i < 4; i++) {
      ctx.rotate(Math.PI / 2);
      ctx.fillRect(18, 2, 74, 14);
    }
    ctx.restore();
  }
}

// ============================================================================
// MAP 4: OPEN SANDBOX (Spacious testing ground with jetpacks & breakable crates)
// ============================================================================
export class SandboxMap extends PrebakedMap {
  readonly id: PlayableMapId = 'sandbox';
  readonly name = 'Open Sandbox';

  constructor() {
    super();
    const W = this.width;
    const F = 1080;
    this.add(0, 0, 40, 1350, 'wall', false, true);
    this.add(W - 40, 0, 40, 1350, 'wall', false, true);
    this.add(0, 0, W, 40, 'ceiling');
    this.add(40, F, W - 80, 270, 'ground');

    // Clean spacious testing tiers
    this.add(220, 860, 480, 16, 'platform', true);
    this.add(960, 820, 480, 16, 'platform', true);
    this.add(1700, 860, 480, 16, 'platform', true);
    this.add(620, 580, 1160, 16, 'platform', true);

    // Tall central climbable wall-jump test pillars
    this.add(820, 620, 36, 360, 'pillar', false, true);
    this.add(1544, 620, 36, 360, 'pillar', false, true);

    const CW = CROUCH_COVER_WIDTH;
    const CH = CROUCH_COVER_HEIGHT;
    // Symmetrical crouch-peek barricades on main range floor & center deck
    for (const [x, y] of [
      [520, F - CH],
      [740, F - CH],
      [W - 784, F - CH],
      [1836, F - CH],
      [1040, 820 - CH],
      [1316, 820 - CH],
    ]) {
      this.add(x, y, CW, CH, 'crate');
    }

    this.ladders = [
      { x: 260, y: 858, w: 28, h: F - 858 },
      { x: 1186, y: 818, w: 28, h: F - 818 },
      { x: 1186, y: 578, w: 28, h: 242 },
      { x: 2110, y: 858, w: 28, h: F - 858 },
    ];

    this.spawns = [
      { x: 1080, y: F },
      { x: 340, y: F },
      { x: 2060, y: F },
      { x: 460, y: 860 },
      { x: 1940, y: 860 },
      { x: 1200, y: 580 },
      { x: 740, y: 580 },
      { x: 1660, y: 580 },
    ];

    // Lots of breakable crates for easy testing (exact CROUCH_COVER_HEIGHT)
    this.breakableSpawns = [
      { x: 980, y: F - CH },
      { x: 1030, y: F - CH },
      { x: 1326, y: F - CH },
      { x: 1376, y: F - CH },
      { x: 1094, y: 580 - CH },
      { x: 960, y: 580 - CH },
      { x: 1400, y: 580 - CH },
      { x: 440, y: 860 - CH },
      { x: 1920, y: 860 - CH },
    ];

    // Guaranteed Jetpack & weapon/grenade spawns right near the center
    this.pickupSpawns = [
      { x: 1120, y: F, kind: 'jetpack' },
      { x: 1280, y: F, kind: 'jetpack' },
      { x: 1200, y: 580, kind: 'jetpack' },
      { x: 1200, y: F, kind: 'grenade' },
      { x: 1040, y: F, kind: 'shield' },
    ];

    const g = [this.addNode(120, F), this.addNode(274, F), this.addNode(1200, F), this.addNode(2124, F), this.addNode(2280, F)];
    const l1 = [this.addNode(274, 860), this.addNode(640, 860)];
    const c1 = [this.addNode(1000, 820), this.addNode(1200, 820), this.addNode(1400, 820)];
    const r1 = [this.addNode(1760, 860), this.addNode(2124, 860)];
    const top = [this.addNode(680, 580), this.addNode(1200, 580), this.addNode(1720, 580)];

    [g, l1, c1, r1, top].forEach((arr) => this.chain(arr));
    this.link(g[1], l1[0], 'ladder');
    this.link(g[2], c1[1], 'ladder');
    this.link(c1[1], top[1], 'ladder');
    this.link(g[3], r1[1], 'ladder');
    this.link(l1[1], c1[0], 'jump', true, 70);
    this.link(c1[2], r1[0], 'jump', true, 70);
    this.link(l1[1], top[0], 'jump', true, 90);
    this.link(r1[0], top[2], 'jump', true, 90);
    this.link(top[0], l1[1], 'drop', false);
    this.link(top[2], r1[0], 'drop', false);

    this.finalizeNav([F, 860, 820, 580]);
  }

  protected bakeStaticMap(): HTMLCanvasElement {
    const W = this.width;
    const H = this.height;
    const F = 1080;
    const c = mkCanvas(W, H);
    const ctx = c.getContext('2d')!;

    // Clean bright tactical test-range backdrop (great silhouette visibility)
    const bg = ctx.createLinearGradient(0, 0, 0, H);
    bg.addColorStop(0, '#cfd6df');
    bg.addColorStop(0.75, '#dde3eb');
    bg.addColorStop(1, '#bcc4cf');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, W, H);

    // Subtle metric grid lines
    ctx.strokeStyle = 'rgba(40,52,68,0.08)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let x = 40; x < W; x += 80) {
      ctx.moveTo(x, 40);
      ctx.lineTo(x, F);
    }
    for (let y = 40; y < F; y += 80) {
      ctx.moveTo(40, y);
      ctx.lineTo(W - 40, y);
    }
    ctx.stroke();

    // Subtle range marker text
    ctx.fillStyle = 'rgba(40,52,68,0.16)';
    ctx.font = '700 32px "Chakra Petch", sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('STREKA  //  OPEN SANDBOX RANGE', W / 2, 260);

    // Ladders
    for (const l of this.ladders) {
      ctx.strokeStyle = '#525b68';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(l.x + 3, l.y - 8);
      ctx.lineTo(l.x + 3, l.y + l.h);
      ctx.moveTo(l.x + l.w - 3, l.y - 8);
      ctx.lineTo(l.x + l.w - 3, l.y + l.h);
      for (let y = l.y + 10; y < l.y + l.h; y += 16) {
        ctx.moveTo(l.x + 3, y);
        ctx.lineTo(l.x + l.w - 3, y);
      }
      ctx.stroke();
    }

    // Solids
    for (const s of this.solids) {
      if (s.kind === 'ground') {
        ctx.fillStyle = '#474f5c';
        ctx.fillRect(s.x, s.y, s.w, s.h);
        ctx.fillStyle = '#6c7686';
        ctx.fillRect(s.x, s.y, s.w, 12);
        ctx.fillStyle = '#f5b942';
        ctx.fillRect(s.x, s.y, s.w, 3);
      } else if (s.kind === 'platform') {
        ctx.fillStyle = '#3f4754';
        ctx.fillRect(s.x, s.y, s.w, s.h);
        ctx.fillStyle = '#f5b942';
        ctx.fillRect(s.x, s.y, s.w, 4);
      } else if (s.kind === 'pillar') {
        ctx.fillStyle = '#3d4552';
        ctx.fillRect(s.x, s.y, s.w, s.h);
        ctx.fillStyle = '#f5b942';
        ctx.fillRect(s.x, s.y, s.w, 10);
        ctx.fillRect(s.x, s.y + s.h - 10, s.w, 10);
      } else if (s.kind === 'crate') {
        ctx.fillStyle = '#5d6675';
        ctx.fillRect(s.x, s.y, s.w, s.h);
        ctx.strokeStyle = '#2d333d';
        ctx.lineWidth = 3;
        ctx.strokeRect(s.x + 1.5, s.y + 1.5, s.w - 3, s.h - 3);
        if (isPeekableCover(s, this.solids)) {
          drawCrouchCoverRim(ctx, s, '#f5b942', 'rgba(255,244,210,0.85)');
        }
      } else {
        ctx.fillStyle = '#2e343e';
        ctx.fillRect(s.x, s.y, s.w, s.h);
      }
    }
    return c;
  }
}

export function createMap(id: MapId): GameMap {
  const chosen: PlayableMapId = id === 'random' ? PLAYABLE_MAPS[Math.floor(Math.random() * PLAYABLE_MAPS.length)] : id;
  switch (chosen) {
    case 'desert':
      return new DesertMap();
    case 'meadow':
      return new MeadowMap();
    case 'sandbox':
      return new SandboxMap();
    case 'villa':
      return new VillaMap();
    case 'town':
      return new TownMap();
    case 'docks':
      return new DocksMap();
    case 'rooftops':
      return new RooftopsMap();
    default:
      return new IndustrialMap();
  }
}
