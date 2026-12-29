import type { Camera } from '../core/Camera';
import type { Rect, Solid, SolidKind } from '../core/Physics';
import type { PlayableMapId, Vec2 } from '../core/types';
import {
  CROUCH_COVER_HEIGHT,
  CROUCH_COVER_WIDTH,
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

abstract class NewPrebakedMap implements GameMap {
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

    // Auto-compute crouch-peek cover spots beside single-height 36px peekable cover props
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
// MAP 5: COURTYARD VILLA (Mediterranean 2-Story Villas + Central Courtyard)
// ============================================================================
export class VillaMap extends NewPrebakedMap {
  readonly id: PlayableMapId = 'villa';
  readonly name = 'Courtyard Villa';

  constructor() {
    super();
    const W = this.width;
    const F = 1040;
    const CW = CROUCH_COVER_WIDTH;
    const CH = CROUCH_COVER_HEIGHT;

    // Outer arena bounds + continuous limestone courtyard floor
    this.add(0, 0, 40, 1350, 'wall', false, true);
    this.add(W - 40, 0, 40, 1350, 'wall', false, true);
    this.add(0, 0, W, 40, 'ceiling');
    this.add(40, F, W - 80, 310, 'ground');

    // Two symmetrical 2-story villa houses (interior floors + balconies + terracotta roof decks)
    // Every room/floor has >= 2 exits (left archway, courtyard archway, ladder, & one-way floor drop/jump)
    this.add(120, 780, 700, 16, 'platform', true); // Left villa 2nd floor + balcony
    this.add(W - 820, 780, 700, 16, 'platform', true); // Right villa 2nd floor + balcony
    this.add(160, 540, 560, 16, 'platform', true); // Left villa roof terrace
    this.add(W - 720, 540, 560, 16, 'platform', true); // Right villa roof terrace

    // Upper interior lintels (leaves wide 115px doorways out to balconies + crisp 1-bounce grenade banks)
    this.add(684, 570, 22, 94, 'wall');
    this.add(W - 706, 570, 22, 94, 'wall');

    // Central raised fountain/planter deck & upper sunlit pergola arch
    this.add(960, 850, 480, 16, 'platform', true);
    this.add(980, 590, 440, 16, 'platform', true);

    // Climbable olive-draped stone courtyard columns
    this.add(874, 560, 34, 290, 'pillar', false, true);
    this.add(W - 908, 560, 34, 290, 'pillar', false, true);

    // Standardized 36px limestone parapet & planter crouch-peek cover (clear of ladders & spawns)
    for (const [x, y] of [
      [520, F - CH],
      [840, F - CH],
      [W - 884, F - CH],
      [W - 564, F - CH],
      [1020, 850 - CH],
      [1336, 850 - CH],
      [740, 780 - CH], // Left balcony crouch-peek parapet
      [W - 784, 780 - CH], // Right balcony crouch-peek parapet
      [604, 540 - CH], // Left roof parapet
      [W - 648, 540 - CH], // Right roof parapet
      [1060, 590 - CH], // Center pergola left parapet (clear of ladder)
      [1296, 590 - CH], // Center pergola right parapet (clear of ladder)
    ]) {
      this.add(x, y, CW, CH, 'crate');
    }

    // Ladders (2 per villa + central fountain deck)
    this.ladders = [
      { x: 340, y: 778, w: 28, h: F - 778 },
      { x: 220, y: 538, w: 28, h: 242 },
      { x: W - 368, y: 778, w: 28, h: F - 778 },
      { x: W - 248, y: 538, w: 28, h: 242 },
      { x: 1186, y: 848, w: 28, h: F - 848 },
      { x: 1186, y: 588, w: 28, h: 262 },
    ];

    this.spawns = [
      { x: 160, y: F },
      { x: 640, y: F },
      { x: 1200, y: F },
      { x: W - 640, y: F },
      { x: W - 160, y: F },
      { x: 440, y: 780 },
      { x: W - 440, y: 780 },
      { x: 380, y: 540 },
      { x: W - 380, y: 540 },
      { x: 1120, y: 850 },
      { x: 1280, y: 850 },
    ];

    this.breakableSpawns = [
      { x: 250, y: F - CH },
      { x: 1086, y: F - CH },
      { x: W - 294, y: F - CH },
      { x: 480, y: 780 - CH },
      { x: W - 524, y: 780 - CH },
      { x: 1096, y: 850 - CH },
    ];

    this.pickupSpawns = [{ x: 1200, y: 590, kind: 'jetpack' }];
    this.flagBases = { 1: { x: 160, y: F }, 2: { x: W - 160, y: F } };

    // Complete symmetrical navigation graph
    const g = [
      this.addNode(100, F),
      this.addNode(354, F),
      this.addNode(780, F),
      this.addNode(1200, F),
      this.addNode(W - 780, F),
      this.addNode(W - 354, F),
      this.addNode(W - 100, F),
    ];
    const l1 = [this.addNode(150, 780), this.addNode(234, 780), this.addNode(354, 780), this.addNode(640, 780), this.addNode(800, 780)];
    const r1 = [
      this.addNode(W - 800, 780),
      this.addNode(W - 640, 780),
      this.addNode(W - 354, 780),
      this.addNode(W - 234, 780),
      this.addNode(W - 150, 780),
    ];
    const l2 = [this.addNode(234, 540), this.addNode(480, 540), this.addNode(680, 540)];
    const r2 = [this.addNode(W - 680, 540), this.addNode(W - 480, 540), this.addNode(W - 234, 540)];
    const cf = [this.addNode(990, 850), this.addNode(1200, 850), this.addNode(1410, 850)];
    const cp = [this.addNode(1010, 590), this.addNode(1200, 590), this.addNode(1390, 590)];

    [g, l1, r1, l2, r2, cf, cp].forEach((arr) => this.chain(arr));
    this.link(g[1], l1[2], 'ladder');
    this.link(l1[1], l2[0], 'ladder');
    this.link(g[5], r1[2], 'ladder');
    this.link(r1[3], r2[2], 'ladder');
    this.link(g[3], cf[1], 'ladder');
    this.link(cf[1], cp[1], 'ladder');
    // Balcony <-> Fountain & Roof <-> Pergola jumps (comfortable 160-200px gaps)
    this.link(l1[4], cf[0], 'jump', true, 70);
    this.link(cf[2], r1[0], 'jump', true, 70);
    this.link(l2[2], cp[0], 'jump', true, 100);
    this.link(cp[2], r2[0], 'jump', true, 100);
    // Clean drops
    this.link(l1[0], g[0], 'drop', false);
    this.link(r1[4], g[6], 'drop', false);
    this.link(cf[0], g[2], 'drop', false);
    this.link(cf[2], g[4], 'drop', false);
    this.link(l2[2], l1[3], 'drop', false);
    this.link(r2[0], r1[1], 'drop', false);

    this.finalizeNav([F, 780, 540, 850, 590]);
  }

  protected bakeStaticMap(): HTMLCanvasElement {
    const W = this.width;
    const H = this.height;
    const F = 1040;
    const c = mkCanvas(W, H);
    const ctx = c.getContext('2d')!;

    // Bright Mediterranean cobalt-to-warm-horizon daylight sky
    const sky = ctx.createLinearGradient(0, 0, 0, F);
    sky.addColorStop(0, '#4c94d8');
    sky.addColorStop(0.58, '#8ec6f2');
    sky.addColorStop(1, '#e8efe6');
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, W, H);

    // Sunlit Mediterranean sea & coastal hills in far background
    ctx.fillStyle = '#79a8c9';
    ctx.fillRect(0, 845, W, 80);
    ctx.fillStyle = '#89a374';
    ctx.beginPath();
    ctx.moveTo(0, F);
    for (let x = 0; x <= W; x += 100) {
      ctx.lineTo(x, 860 + Math.sin(x * 0.0032 + 0.5) * 44);
    }
    ctx.lineTo(W, F);
    ctx.closePath();
    ctx.fill();

    // Olive & cypress tree silhouettes behind courtyard
    const drawCypress = (cx: number, baseY: number, h: number) => {
      ctx.fillStyle = '#476139';
      ctx.beginPath();
      ctx.ellipse(cx, baseY - h * 0.55, 16, h * 0.52, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#5d7c4a';
      ctx.beginPath();
      ctx.ellipse(cx - 4, baseY - h * 0.58, 8, h * 0.42, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#5c422c';
      ctx.fillRect(cx - 3, baseY - 22, 6, 22);
    };
    for (const [cx, h] of [
      [860, 150],
      [940, 185],
      [1460, 185],
      [1540, 150],
      [1050, 125],
      [1350, 125],
    ]) {
      drawCypress(cx, F, h);
    }

    // Two symmetrical 2-story Villa cross-section interiors (bright cream plaster for high stickman contrast!)
    const drawVillaHouse = (x: number, w: number) => {
      // Cream limestone interior plaster backing
      ctx.fillStyle = '#e8dec9';
      ctx.fillRect(x, 540, w, F - 540);
      // Warm interior ambient floor shading
      ctx.fillStyle = '#d7cab0';
      ctx.fillRect(x, 540, w, 24);
      ctx.fillRect(x, 780, w, 22);
      // Arched courtyard windows with olive shutters
      for (const wx of [x + 70, x + 270, x + 440]) {
        for (const wy of [615, 855]) {
          // Olive shutters
          ctx.fillStyle = '#566d42';
          ctx.fillRect(wx - 16, wy, 14, 78);
          ctx.fillRect(wx + 54, wy, 14, 78);
          // Sunlit window arch
          ctx.fillStyle = '#b9d8ec';
          ctx.fillRect(wx, wy + 12, 52, 66);
          ctx.beginPath();
          ctx.arc(wx + 26, wy + 14, 26, Math.PI, Math.PI * 2);
          ctx.fill();
          ctx.strokeStyle = '#9c8668';
          ctx.lineWidth = 3;
          ctx.strokeRect(wx, wy + 12, 52, 66);
        }
      }
      // Terracotta pitched roofline gable accent along roof edge
      ctx.fillStyle = '#be5636';
      ctx.fillRect(x - 16, 526, w + 32, 18);
      ctx.fillStyle = '#d8704a';
      for (let rx = x - 12; rx < x + w + 10; rx += 22) {
        ctx.fillRect(rx, 524, 16, 8);
      }
    };
    drawVillaHouse(140, 560);
    drawVillaHouse(W - 700, 560);

    // Central ornamental fountain backdrop beneath the raised deck
    ctx.fillStyle = '#d8cdb8';
    ctx.fillRect(1020, 866, 360, F - 866);
    ctx.fillStyle = '#8bc4df';
    ctx.fillRect(1056, 986, 288, 36);
    ctx.fillStyle = '#c5b79d';
    ctx.fillRect(1046, 980, 308, 12);
    ctx.fillStyle = '#e7dec9';
    ctx.fillRect(1176, 892, 48, 96);

    // Pergola timber rafters behind center upper bridge
    ctx.fillStyle = '#8b5e38';
    for (let px = 995; px <= 1405; px += 38) {
      ctx.fillRect(px, 578, 10, 14);
    }

    // Ladders
    for (const l of this.ladders) {
      ctx.strokeStyle = '#6f4c2b';
      ctx.lineWidth = 3.4;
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
        ctx.fillStyle = '#b9a68a';
        ctx.fillRect(s.x, s.y, s.w, s.h);
        ctx.fillStyle = '#dfd2bc';
        ctx.fillRect(s.x, s.y, s.w, 16);
        ctx.fillStyle = '#9c886c';
        for (let gx = s.x + 48; gx < s.x + s.w; gx += 72) ctx.fillRect(gx, s.y, 2, 16);
      } else if (s.kind === 'platform') {
        ctx.fillStyle = '#c9b89c';
        ctx.fillRect(s.x, s.y, s.w, s.h);
        ctx.fillStyle = '#c55b38'; // Terracotta trim strip
        ctx.fillRect(s.x, s.y, s.w, 5);
        ctx.fillStyle = '#8b775c';
        ctx.fillRect(s.x, s.y + s.h - 3, s.w, 3);
      } else if (s.kind === 'pillar') {
        ctx.fillStyle = '#d4c6ae';
        ctx.fillRect(s.x, s.y, s.w, s.h);
        ctx.fillStyle = '#ede4d4';
        ctx.fillRect(s.x + 4, s.y, 7, s.h);
        // Climbing olive vine accents
        ctx.fillStyle = '#53733e';
        for (let py = s.y + 24; py < s.y + s.h - 20; py += 42) {
          ctx.fillRect(s.x + 2, py, s.w - 4, 5);
        }
      } else if (s.kind === 'crate') {
        // Carved limestone parapet / olive planter crouch-peek cover
        ctx.fillStyle = '#a39278';
        ctx.fillRect(s.x, s.y, s.w, s.h);
        ctx.fillStyle = '#d4c6ae';
        ctx.fillRect(s.x + 3, s.y + 4, s.w - 6, s.h - 7);
        ctx.fillStyle = '#5b7644'; // Subtle olive accent stripe
        ctx.fillRect(s.x + 5, s.y + 14, s.w - 10, 5);
        if (isPeekableCover(s, this.solids)) {
          drawCrouchCoverRim(ctx, s, '#e8d7b8', 'rgba(255,252,240,0.85)');
        }
      } else {
        ctx.fillStyle = '#9c8a72';
        ctx.fillRect(s.x, s.y, s.w, s.h);
      }
    }
    return c;
  }
}

// ============================================================================
// MAP 6: SHATTERED TOWN (War-Torn Ruins, Under-Center Alley & Bank Angles)
// ============================================================================
export class TownMap extends NewPrebakedMap {
  readonly id: PlayableMapId = 'town';
  readonly name = 'Shattered Town';

  constructor() {
    super();
    const W = this.width;
    const ALLEY_Y = 1090;
    const STREET_Y = 950;
    const CW = CROUCH_COVER_WIDTH;
    const CH = CROUCH_COVER_HEIGHT;

    this.add(0, 0, 40, 1350, 'wall', false, true);
    this.add(W - 40, 0, 40, 1350, 'wall', false, true);
    this.add(0, 0, W, 40, 'ceiling');
    // Continuous lower alleyway cutting under the central ruined plaza
    this.add(40, ALLEY_Y, W - 80, 260, 'ground');

    // Raised street terraces (left & right) + central ruined plaza spanning the under-alley
    this.add(40, STREET_Y, 680, 18, 'platform', true);
    this.add(W - 720, STREET_Y, 680, 18, 'platform', true);
    this.add(840, 890, 720, 18, 'platform', true);

    // Uneven war-torn house 2nd floors & partially collapsed roofs (accessible from above & doorways, >=2 exits each)
    this.add(140, 710, 520, 16, 'platform', true);
    this.add(180, 490, 360, 16, 'platform', true); // Left collapsed roof (open drop-in on right)
    this.add(W - 680, 730, 540, 16, 'platform', true);
    this.add(W - 560, 500, 380, 16, 'platform', true); // Right collapsed clocktower roof
    this.add(960, 630, 480, 16, 'platform', true); // Center ruined archway loft

    // Broken stone archway buttresses above plaza (120px tall doorway beneath -> ideal 1-bounce grenade/GL walls!)
    this.add(860, 650, 24, 118, 'wall');
    this.add(W - 884, 650, 24, 118, 'wall');

    // Climbable splintered timber columns
    this.add(742, 520, 32, 260, 'pillar', false, true);
    this.add(W - 774, 520, 32, 260, 'pillar', false, true);

    // Standardized 36px stepped rubble crouch-peek blocks across alley, street, plaza, and roofs
    for (const [x, y] of [
      [980, ALLEY_Y - CH],
      [1376, ALLEY_Y - CH],
      [340, STREET_Y - CH],
      [584, STREET_Y - CH],
      [W - 628, STREET_Y - CH],
      [W - 384, STREET_Y - CH],
      [1040, 890 - CH],
      [1316, 890 - CH],
      [460, 710 - CH],
      [W - 504, 730 - CH],
      [1048, 630 - CH],
      [1308, 630 - CH],
      [390, 490 - CH],
      [W - 434, 500 - CH],
    ]) {
      this.add(x, y, CW, CH, 'crate');
    }

    // Ladders connecting alley <-> street <-> ruined floors <-> roofs
    this.ladders = [
      { x: 676, y: STREET_Y - 2, w: 28, h: ALLEY_Y - (STREET_Y - 2) },
      { x: W - 704, y: STREET_Y - 2, w: 28, h: ALLEY_Y - (STREET_Y - 2) },
      { x: 240, y: 708, w: 28, h: STREET_Y - 708 },
      { x: 240, y: 488, w: 28, h: 222 },
      { x: W - 268, y: 728, w: 28, h: STREET_Y - 728 },
      { x: W - 268, y: 498, w: 28, h: 232 },
      { x: 1186, y: 888, w: 28, h: ALLEY_Y - 888 },
      { x: 1186, y: 628, w: 28, h: 262 },
    ];

    this.spawns = [
      { x: 150, y: STREET_Y },
      { x: 500, y: STREET_Y },
      { x: W - 500, y: STREET_Y },
      { x: W - 150, y: STREET_Y },
      { x: 1200, y: ALLEY_Y },
      { x: 1120, y: 890 },
      { x: 1280, y: 890 },
      { x: 380, y: 710 },
      { x: W - 380, y: 730 },
      { x: 310, y: 490 },
      { x: W - 310, y: 500 },
    ];

    this.breakableSpawns = [
      { x: 1094, y: ALLEY_Y - CH },
      { x: 470, y: STREET_Y - CH },
      { x: W - 514, y: STREET_Y - CH },
      { x: 920, y: 890 - CH },
      { x: 570, y: 710 - CH },
      { x: W - 614, y: 730 - CH },
    ];

    this.pickupSpawns = [{ x: 1200, y: 630, kind: 'jetpack' }];
    this.flagBases = { 1: { x: 155, y: STREET_Y }, 2: { x: W - 155, y: STREET_Y } };

    // Navigation graph covering lower alley, terraces, central plaza, houses, and roofs
    const al = [
      this.addNode(120, ALLEY_Y),
      this.addNode(690, ALLEY_Y),
      this.addNode(1200, ALLEY_Y),
      this.addNode(W - 690, ALLEY_Y),
      this.addNode(W - 120, ALLEY_Y),
    ];
    const ls = [this.addNode(120, STREET_Y), this.addNode(254, STREET_Y), this.addNode(690, STREET_Y)];
    const rs = [this.addNode(W - 690, STREET_Y), this.addNode(W - 254, STREET_Y), this.addNode(W - 120, STREET_Y)];
    const cp = [this.addNode(880, 890), this.addNode(1200, 890), this.addNode(1520, 890)];
    const l1 = [this.addNode(254, 710), this.addNode(620, 710)];
    const r1 = [this.addNode(W - 620, 730), this.addNode(W - 254, 730)];
    const l2 = [this.addNode(254, 490), this.addNode(500, 490)];
    const r2 = [this.addNode(W - 500, 500), this.addNode(W - 254, 500)];
    const cl = [this.addNode(1000, 630), this.addNode(1200, 630), this.addNode(1400, 630)];

    [al, ls, rs, cp, l1, r1, l2, r2, cl].forEach((arr) => this.chain(arr));
    this.link(al[1], ls[2], 'ladder');
    this.link(al[3], rs[0], 'ladder');
    this.link(al[2], cp[1], 'ladder');
    this.link(ls[1], l1[0], 'ladder');
    this.link(l1[0], l2[0], 'ladder');
    this.link(rs[1], r1[1], 'ladder');
    this.link(r1[1], r2[1], 'ladder');
    this.link(cp[1], cl[1], 'ladder');
    // Clean street <-> plaza & upper house <-> center loft jumps
    this.link(ls[2], cp[0], 'jump', true, 75);
    this.link(cp[2], rs[0], 'jump', true, 75);
    this.link(l1[1], cl[0], 'jump', true, 120);
    this.link(cl[2], r1[0], 'jump', true, 120);
    this.link(l2[1], cl[0], 'drop', false);
    this.link(r2[0], cl[2], 'drop', false);
    this.link(ls[0], al[0], 'drop', false);
    this.link(rs[2], al[4], 'drop', false);

    this.finalizeNav([ALLEY_Y, STREET_Y, 890, 710, 730, 630, 490, 500]);
  }

  protected bakeStaticMap(): HTMLCanvasElement {
    const W = this.width;
    const H = this.height;
    const ALLEY_Y = 1090;
    const c = mkCanvas(W, H);
    const ctx = c.getContext('2d')!;

    // Clear dusty-blue sky over sandstone haze (high contrast for stickmen)
    const sky = ctx.createLinearGradient(0, 0, 0, ALLEY_Y);
    sky.addColorStop(0, '#788ea8');
    sky.addColorStop(0.52, '#b9c6d2');
    sky.addColorStop(0.84, '#dfd3be');
    sky.addColorStop(1, '#c9b69a');
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, W, H);

    // Distant shattered town skyline silhouettes
    ctx.fillStyle = '#9aa0a8';
    const bldgs = [
      [80, 660, 220],
      [340, 590, 180],
      [620, 680, 240],
      [960, 620, 210],
      [1240, 560, 190],
      [1520, 660, 260],
      [1860, 600, 210],
      [2120, 670, 220],
    ];
    for (const [bx, by, bw] of bldgs) {
      ctx.beginPath();
      ctx.moveTo(bx, ALLEY_Y);
      ctx.lineTo(bx, by + 30);
      ctx.lineTo(bx + bw * 0.35, by);
      ctx.lineTo(bx + bw * 0.58, by + 42);
      ctx.lineTo(bx + bw * 0.8, by + 16);
      ctx.lineTo(bx + bw, by + 54);
      ctx.lineTo(bx + bw, ALLEY_Y);
      ctx.closePath();
      ctx.fill();
    }

    // Broken sandstone townhouse cross-section backdrops
    const drawRuinWall = (x: number, y: number, w: number, h: number) => {
      ctx.fillStyle = '#c8b89f';
      ctx.fillRect(x, y, w, h);
      // Exposed broken brick patches
      ctx.fillStyle = '#a78f73';
      for (let rx = x + 28; rx < x + w - 40; rx += 92) {
        ctx.fillRect(rx, y + 36, 42, 16);
        ctx.fillRect(rx + 18, y + 130, 52, 18);
      }
      // Shattered window openings
      ctx.fillStyle = '#5f6773';
      for (let wx = x + 64; wx < x + w - 80; wx += 145) {
        ctx.fillRect(wx, y + 62, 54, 72);
        ctx.fillStyle = '#b9c6d2';
        ctx.fillRect(wx + 5, y + 67, 44, 62);
        ctx.fillStyle = '#5f6773';
      }
    };
    drawRuinWall(150, 490, 490, 460);
    drawRuinWall(W - 660, 500, 500, 450);

    // Arched stone underpass wall behind the lower alley (kept mid-light slate so stickmen stay crisp!)
    ctx.fillStyle = '#7b828e';
    ctx.fillRect(840, 908, 720, ALLEY_Y - 908);
    ctx.fillStyle = '#9aa2ae';
    for (const ax of [930, 1130, 1330]) {
      ctx.beginPath();
      ctx.arc(ax + 70, 980, 62, Math.PI, Math.PI * 2);
      ctx.lineTo(ax + 132, ALLEY_Y);
      ctx.lineTo(ax + 8, ALLEY_Y);
      ctx.closePath();
      ctx.fill();
    }

    // Ladders
    for (const l of this.ladders) {
      ctx.strokeStyle = '#5c4128';
      ctx.lineWidth = 3.4;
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
        ctx.fillStyle = '#575c65';
        ctx.fillRect(s.x, s.y, s.w, s.h);
        ctx.fillStyle = '#8b8882';
        ctx.fillRect(s.x, s.y, s.w, 14);
        ctx.fillStyle = '#424750';
        for (let sx = s.x + 24; sx < s.x + s.w; sx += 54) ctx.fillRect(sx, s.y + 2, 2, 10);
      } else if (s.kind === 'platform') {
        ctx.fillStyle = '#6f6b64';
        ctx.fillRect(s.x, s.y, s.w, s.h);
        ctx.fillStyle = '#b4a58c';
        ctx.fillRect(s.x, s.y, s.w, 5);
        ctx.fillStyle = '#47433e';
        ctx.fillRect(s.x, s.y + s.h - 3, s.w, 3);
      } else if (s.kind === 'pillar') {
        ctx.fillStyle = '#684a2d';
        ctx.fillRect(s.x, s.y, s.w, s.h);
        ctx.fillStyle = '#8a643f';
        ctx.fillRect(s.x + 4, s.y, 6, s.h);
      } else if (s.kind === 'crate') {
        // Stepped sandstone & slate rubble crouch-peek block
        ctx.fillStyle = '#5b616b';
        ctx.fillRect(s.x, s.y, s.w, s.h);
        ctx.fillStyle = '#8e8679';
        ctx.fillRect(s.x + 3, s.y + 4, s.w - 6, s.h - 7);
        ctx.fillStyle = '#666b74';
        ctx.fillRect(s.x + 4, s.y + 17, s.w - 8, 2);
        ctx.fillRect(s.x + 20, s.y + 6, 2, s.h - 10);
        if (isPeekableCover(s, this.solids)) {
          drawCrouchCoverRim(ctx, s, '#d3c4aa', 'rgba(255,248,232,0.78)');
        }
      } else {
        ctx.fillStyle = '#6e6559';
        ctx.fillRect(s.x, s.y, s.w, s.h);
        ctx.fillStyle = '#9b8f7d';
        ctx.fillRect(s.x, s.y, 4, s.h);
      }
    }
    return c;
  }
}

// ============================================================================
// MAP 7: BLACKOUT DOCKS (Atmospheric Night Dockyard with High-Contrast Floodlights)
// ============================================================================
export class DocksMap extends NewPrebakedMap {
  readonly id: PlayableMapId = 'docks';
  readonly name = 'Blackout Docks';

  constructor() {
    super();
    const W = this.width;
    const F = 1040;
    const CW = CROUCH_COVER_WIDTH;
    const CH = CROUCH_COVER_HEIGHT;

    // Safe continuous concrete pier (zero instant-death pit traps for bots!)
    this.add(0, 0, 40, 1350, 'wall', false, true);
    this.add(W - 40, 0, 40, 1350, 'wall', false, true);
    this.add(0, 0, W, 40, 'ceiling');
    this.add(40, F, W - 80, 310, 'ground');

    // Shipping container roofs, steel loading gantry, and elevated crane control booths
    this.add(140, 820, 540, 16, 'platform', true); // Left shipping container deck
    this.add(W - 680, 820, 540, 16, 'platform', true); // Right shipping container deck
    this.add(860, 760, 680, 16, 'platform', true); // Central steel gantry catwalk
    this.add(200, 560, 460, 16, 'platform', true); // Left crane control booth deck
    this.add(W - 660, 560, 460, 16, 'platform', true); // Right crane control booth deck
    this.add(920, 480, 560, 16, 'platform', true); // Overhead floodlight crane bridge

    // Climbable steel crane legs
    this.add(760, 520, 36, 320, 'pillar', false, true);
    this.add(W - 796, 520, 36, 320, 'pillar', false, true);

    // Standardized 36px cargo crates & pier steel barricades
    for (const [x, y] of [
      [420, F - CH],
      [920, F - CH],
      [W - 964, F - CH],
      [W - 464, F - CH],
      [500, 820 - CH],
      [W - 544, 820 - CH],
      [1040, 760 - CH],
      [1316, 760 - CH],
      [460, 560 - CH],
      [W - 504, 560 - CH],
      [1060, 480 - CH],
      [1296, 480 - CH],
    ]) {
      this.add(x, y, CW, CH, 'crate');
    }

    this.ladders = [
      { x: 610, y: 818, w: 28, h: F - 818 },
      { x: 260, y: 558, w: 28, h: 262 },
      { x: W - 638, y: 818, w: 28, h: F - 818 },
      { x: W - 288, y: 558, w: 28, h: 262 },
      { x: 1186, y: 758, w: 28, h: F - 758 },
      { x: 1186, y: 478, w: 28, h: 282 },
    ];

    this.spawns = [
      { x: 150, y: F },
      { x: 560, y: F },
      { x: 1200, y: F },
      { x: W - 560, y: F },
      { x: W - 150, y: F },
      { x: 380, y: 820 },
      { x: W - 380, y: 820 },
      { x: 1120, y: 760 },
      { x: 1280, y: 760 },
      { x: 360, y: 560 },
      { x: W - 360, y: 560 },
    ];

    this.breakableSpawns = [
      { x: 700, y: F - CH },
      { x: 1084, y: F - CH },
      { x: W - 744, y: F - CH },
      { x: 340, y: 820 - CH },
      { x: W - 384, y: 820 - CH },
      { x: 960, y: 480 - CH },
    ];

    this.pickupSpawns = [{ x: 1200, y: 480, kind: 'jetpack' }];
    this.flagBases = { 1: { x: 155, y: F }, 2: { x: W - 155, y: F } };

    const g = [this.addNode(110, F), this.addNode(624, F), this.addNode(1200, F), this.addNode(W - 624, F), this.addNode(W - 110, F)];
    const l1 = [this.addNode(180, 820), this.addNode(274, 820), this.addNode(624, 820)];
    const r1 = [this.addNode(W - 624, 820), this.addNode(W - 274, 820), this.addNode(W - 180, 820)];
    const l2 = [this.addNode(274, 560), this.addNode(610, 560)];
    const r2 = [this.addNode(W - 610, 560), this.addNode(W - 274, 560)];
    const c1 = [this.addNode(900, 760), this.addNode(1200, 760), this.addNode(1500, 760)];
    const c2 = [this.addNode(960, 480), this.addNode(1200, 480), this.addNode(1440, 480)];

    [g, l1, r1, l2, r2, c1, c2].forEach((arr) => this.chain(arr));
    this.link(g[1], l1[2], 'ladder');
    this.link(l1[1], l2[0], 'ladder');
    this.link(g[3], r1[0], 'ladder');
    this.link(r1[1], r2[1], 'ladder');
    this.link(g[2], c1[1], 'ladder');
    this.link(c1[1], c2[1], 'ladder');
    this.link(l1[2], c1[0], 'jump', true, 75);
    this.link(c1[2], r1[0], 'jump', true, 75);
    this.link(l2[1], c2[0], 'jump', true, 110);
    this.link(c2[2], r2[0], 'jump', true, 110);
    this.link(l1[0], g[0], 'drop', false);
    this.link(r1[2], g[4], 'drop', false);
    this.link(c1[0], g[1], 'drop', false);
    this.link(c1[2], g[3], 'drop', false);

    this.finalizeNav([F, 820, 760, 560, 480]);
  }

  protected bakeStaticMap(): HTMLCanvasElement {
    const W = this.width;
    const H = this.height;
    const F = 1040;
    const c = mkCanvas(W, H);
    const ctx = c.getContext('2d')!;

    // Luminous night-harbor slate-blue backdrop (carefully calibrated mid-tones so dark stickmen stay 100% readable!)
    const sky = ctx.createLinearGradient(0, 0, 0, F);
    sky.addColorStop(0, '#1e2c44');
    sky.addColorStop(0.45, '#2d415e');
    sky.addColorStop(0.82, '#415977');
    sky.addColorStop(1, '#506784');
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, W, H);

    // Moonlit harbor haze behind combat lanes
    const moonGlow = ctx.createRadialGradient(1200, 340, 20, 1200, 340, 760);
    moonGlow.addColorStop(0, 'rgba(186,220,255,0.28)');
    moonGlow.addColorStop(0.5, 'rgba(125,172,222,0.12)');
    moonGlow.addColorStop(1, 'rgba(30,44,68,0)');
    ctx.fillStyle = moonGlow;
    ctx.fillRect(0, 0, W, F);

    // Distant cargo ship cranes & harbor skyline
    ctx.fillStyle = '#24344c';
    ctx.fillRect(0, 780, W, 260);
    ctx.strokeStyle = '#334866';
    ctx.lineWidth = 4;
    for (const cx of [380, 920, 1480, 2020]) {
      ctx.beginPath();
      ctx.moveTo(cx, 790);
      ctx.lineTo(cx, 380);
      ctx.lineTo(cx + 210, 350);
      ctx.moveTo(cx, 440);
      ctx.lineTo(cx + 150, 360);
      ctx.stroke();
    }

    // Illuminated shipping container backdrops (corrugated steel in mid-bright steel/rust/teal for figure-ground pop)
    const drawContainer = (x: number, y: number, w: number, h: number, baseCol: string, ribCol: string) => {
      ctx.fillStyle = baseCol;
      ctx.fillRect(x, y, w, h);
      ctx.fillStyle = ribCol;
      for (let rx = x + 12; rx < x + w - 10; rx += 22) ctx.fillRect(rx, y + 6, 6, h - 12);
      ctx.strokeStyle = '#1e293b';
      ctx.lineWidth = 3;
      ctx.strokeRect(x + 1.5, y + 1.5, w - 3, h - 3);
    };
    drawContainer(160, 836, 500, F - 836, '#7a4542', '#955854');
    drawContainer(W - 660, 836, 500, F - 836, '#3f6c78', '#528594');
    // Lit crane control booths on upper decks
    const drawBooth = (x: number, y: number, w: number, h: number) => {
      ctx.fillStyle = '#4c5c70';
      ctx.fillRect(x, y, w, h);
      ctx.fillStyle = 'rgba(255,222,148,0.82)'; // Warm illuminated control-room glass
      ctx.fillRect(x + 28, y + 26, w - 56, 72);
      ctx.fillStyle = '#334155';
      for (let mx = x + 90; mx < x + w - 60; mx += 82) ctx.fillRect(mx, y + 26, 6, 72);
    };
    drawBooth(230, 410, 380, 150);
    drawBooth(W - 610, 410, 380, 150);

    // Overhead sodium floodlight & cool gantry light cones (baked once -> zero frame cost, great contrast!)
    const floodCone = (lx: number, ly: number, spread: number, len: number, rgb: string) => {
      const g = ctx.createLinearGradient(0, ly, 0, ly + len);
      g.addColorStop(0, `rgba(${rgb},0.38)`);
      g.addColorStop(0.55, `rgba(${rgb},0.16)`);
      g.addColorStop(1, `rgba(${rgb},0)`);
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.moveTo(lx - 26, ly);
      ctx.lineTo(lx + 26, ly);
      ctx.lineTo(lx + spread, ly + len);
      ctx.lineTo(lx - spread, ly + len);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = `rgba(${rgb},0.95)`;
      ctx.fillRect(lx - 22, ly - 3, 44, 6);
    };
    floodCone(420, 576, 260, 464, '255,208,125');
    floodCone(W - 420, 576, 260, 464, '255,208,125');
    floodCone(1200, 496, 360, 544, '168,225,255');
    floodCone(1200, 776, 280, 264, '255,214,138');
    floodCone(850, 78, 280, 680, '180,224,255');
    floodCone(W - 850, 78, 280, 680, '180,224,255');

    // Ladders
    for (const l of this.ladders) {
      ctx.strokeStyle = '#94a3b8';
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
        // Concrete dock pier + nighttime harbor water shimmer beneath
        ctx.fillStyle = '#3b4758';
        ctx.fillRect(s.x, s.y, s.w, 68);
        ctx.fillStyle = '#64748b';
        ctx.fillRect(s.x, s.y, s.w, 12);
        ctx.fillStyle = '#f5b942';
        for (let sx = s.x + 20; sx < s.x + s.w - 20; sx += 90) ctx.fillRect(sx, s.y + 16, 46, 4);
        ctx.fillStyle = '#18283e';
        ctx.fillRect(s.x, s.y + 68, s.w, s.h - 68);
        ctx.fillStyle = 'rgba(255,212,130,0.22)';
        for (let wx = s.x + 60; wx < s.x + s.w - 80; wx += 140) ctx.fillRect(wx, s.y + 84, 62, 3);
      } else if (s.kind === 'platform') {
        ctx.fillStyle = '#334155';
        ctx.fillRect(s.x, s.y, s.w, s.h);
        ctx.fillStyle = '#94a3b8';
        ctx.fillRect(s.x, s.y, s.w, 4);
        ctx.fillStyle = '#f59e0b';
        ctx.fillRect(s.x, s.y + 4, s.w, 2);
      } else if (s.kind === 'pillar') {
        ctx.fillStyle = '#475569';
        ctx.fillRect(s.x, s.y, s.w, s.h);
        ctx.fillStyle = '#64748b';
        ctx.fillRect(s.x + 4, s.y, 6, s.h);
        ctx.fillStyle = '#f59e0b';
        ctx.fillRect(s.x, s.y, s.w, 8);
        ctx.fillRect(s.x, s.y + s.h - 8, s.w, 8);
      } else if (s.kind === 'crate') {
        // Steel dockside cargo crate / barricade with high-visibility amber-slate peek rim
        ctx.fillStyle = '#334155';
        ctx.fillRect(s.x, s.y, s.w, s.h);
        ctx.fillStyle = '#52657d';
        ctx.fillRect(s.x + 3, s.y + 4, s.w - 6, s.h - 7);
        ctx.fillStyle = '#f59e0b';
        ctx.fillRect(s.x + 5, s.y + 15, s.w - 10, 4);
        if (isPeekableCover(s, this.solids)) {
          drawCrouchCoverRim(ctx, s, '#cbd5e1', 'rgba(255,255,255,0.85)');
        }
      } else {
        ctx.fillStyle = '#273447';
        ctx.fillRect(s.x, s.y, s.w, s.h);
      }
    }
    return c;
  }
}

// ============================================================================
// MAP 8: ROOFTOPS (Elevated Skyline Bridges, AC Parapets & Lower Maintenance Deck)
// ============================================================================
export class RooftopsMap extends NewPrebakedMap {
  readonly id: PlayableMapId = 'rooftops';
  readonly name = 'Rooftops';

  constructor() {
    super();
    const W = this.width;
    const DECK_Y = 1040;
    const CW = CROUCH_COVER_WIDTH;
    const CH = CROUCH_COVER_HEIGHT;

    this.add(0, 0, 40, 1350, 'wall', false, true);
    this.add(W - 40, 0, 40, 1350, 'wall', false, true);
    this.add(0, 0, W, 40, 'ceiling');
    // Lower maintenance deck / steel scaffolding connecting all building flanks safely
    this.add(40, DECK_Y, W - 80, 310, 'ground');

    // Three adjacent elevated building rooftops (clean 140px jump gaps across the skyline)
    this.add(60, 800, 660, 18, 'platform', true); // Left office rooftop
    this.add(860, 760, 680, 18, 'platform', true); // Center skybridge tower roof
    this.add(W - 720, 800, 660, 18, 'platform', true); // Right office rooftop

    // Upper penthouse decks & glass skylight level
    this.add(120, 540, 440, 16, 'platform', true); // Left penthouse
    this.add(960, 500, 480, 16, 'platform', true); // Center skylight penthouse
    this.add(W - 560, 540, 440, 16, 'platform', true); // Right penthouse

    // Climbable rooftop elevator-shaft / scaffolding columns
    this.add(768, 520, 34, 320, 'pillar', false, true);
    this.add(W - 802, 520, 34, 320, 'pillar', false, true);

    // Standardized 36px AC units & rooftop vent parapets (CROUCH_COVER_HEIGHT)
    for (const [x, y] of [
      [560, DECK_Y - CH],
      [1080, DECK_Y - CH],
      [1276, DECK_Y - CH],
      [W - 604, DECK_Y - CH],
      [320, 800 - CH],
      [610, 800 - CH],
      [W - 654, 800 - CH],
      [W - 364, 800 - CH],
      [960, 760 - CH],
      [1396, 760 - CH],
      [430, 540 - CH],
      [W - 474, 540 - CH],
      [1086, 500 - CH],
      [1270, 500 - CH],
    ]) {
      this.add(x, y, CW, CH, 'crate');
    }

    // Ladders connecting lower maintenance scaffolding <-> office roofs <-> penthouses
    this.ladders = [
      { x: 240, y: 798, w: 28, h: DECK_Y - 798 },
      { x: 240, y: 538, w: 28, h: 262 },
      { x: W - 268, y: 798, w: 28, h: DECK_Y - 798 },
      { x: W - 268, y: 538, w: 28, h: 262 },
      { x: 1186, y: 758, w: 28, h: DECK_Y - 758 },
      { x: 1186, y: 498, w: 28, h: 262 },
    ];

    this.spawns = [
      { x: 150, y: 800 },
      { x: 480, y: 800 },
      { x: W - 480, y: 800 },
      { x: W - 150, y: 800 },
      { x: 1100, y: 760 },
      { x: 1300, y: 760 },
      { x: 340, y: 540 },
      { x: W - 340, y: 540 },
      { x: 1080, y: 500 },
      { x: 1320, y: 500 },
      { x: 820, y: DECK_Y },
      { x: W - 820, y: DECK_Y },
    ];

    this.breakableSpawns = [
      { x: 440, y: 800 - CH },
      { x: W - 484, y: 800 - CH },
      { x: 1066, y: 760 - CH },
      { x: 990, y: 500 - CH },
      { x: 1366, y: 500 - CH },
      { x: 920, y: DECK_Y - CH },
      { x: W - 964, y: DECK_Y - CH },
    ];

    this.pickupSpawns = [{ x: 1200, y: 500, kind: 'jetpack' }];
    // Symmetrical rooftop CTF flags with both rooftop bridge & lower scaffolding flank routes
    this.flagBases = { 1: { x: 150, y: 800 }, 2: { x: W - 150, y: 800 } };

    const dk = [
      this.addNode(120, DECK_Y),
      this.addNode(254, DECK_Y),
      this.addNode(780, DECK_Y),
      this.addNode(1200, DECK_Y),
      this.addNode(W - 780, DECK_Y),
      this.addNode(W - 254, DECK_Y),
      this.addNode(W - 120, DECK_Y),
    ];
    const lr = [this.addNode(120, 800), this.addNode(254, 800), this.addNode(680, 800)];
    const rr = [this.addNode(W - 680, 800), this.addNode(W - 254, 800), this.addNode(W - 120, 800)];
    const cr = [this.addNode(900, 760), this.addNode(1200, 760), this.addNode(1500, 760)];
    const lp = [this.addNode(254, 540), this.addNode(520, 540)];
    const rp = [this.addNode(W - 520, 540), this.addNode(W - 254, 540)];
    const cp = [this.addNode(1000, 500), this.addNode(1200, 500), this.addNode(1400, 500)];

    [dk, lr, rr, cr, lp, rp, cp].forEach((arr) => this.chain(arr));
    this.link(dk[1], lr[1], 'ladder');
    this.link(lr[1], lp[0], 'ladder');
    this.link(dk[5], rr[1], 'ladder');
    this.link(rr[1], rp[1], 'ladder');
    this.link(dk[3], cr[1], 'ladder');
    this.link(cr[1], cp[1], 'ladder');
    // Clean rooftop jump bridges & penthouse drops
    this.link(lr[2], cr[0], 'jump', true, 70);
    this.link(cr[2], rr[0], 'jump', true, 70);
    this.link(lp[1], cr[0], 'drop', false);
    this.link(rp[0], cr[2], 'drop', false);
    this.link(lr[0], dk[0], 'drop', false);
    this.link(rr[2], dk[6], 'drop', false);
    this.link(cr[0], dk[2], 'drop', false);
    this.link(cr[2], dk[4], 'drop', false);

    this.finalizeNav([DECK_Y, 800, 760, 540, 500]);
  }

  protected bakeStaticMap(): HTMLCanvasElement {
    const W = this.width;
    const H = this.height;
    const DECK_Y = 1040;
    const c = mkCanvas(W, H);
    const ctx = c.getContext('2d')!;

    // Crisp golden-hour urban skyline gradient (high stickman figure-ground readability)
    const sky = ctx.createLinearGradient(0, 0, 0, DECK_Y);
    sky.addColorStop(0, '#3a68a0');
    sky.addColorStop(0.45, '#7cb0dc');
    sky.addColorStop(0.8, '#d2dce6');
    sky.addColorStop(1, '#ecc8a4');
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, W, H);

    // Far city high-rise silhouettes
    ctx.fillStyle = '#6f87a3';
    const towers = [
      [60, 420, 150],
      [250, 340, 180],
      [490, 460, 140],
      [710, 310, 190],
      [960, 410, 160],
      [1180, 290, 210],
      [1460, 390, 170],
      [1690, 330, 190],
      [1940, 440, 160],
      [2150, 370, 190],
    ];
    for (const [tx, ty, tw] of towers) {
      ctx.fillRect(tx, ty, tw, DECK_Y - ty);
      ctx.fillStyle = 'rgba(255,232,190,0.28)';
      for (let wy = ty + 24; wy < DECK_Y - 80; wy += 32) {
        for (let wx = tx + 14; wx < tx + tw - 20; wx += 26) {
          ctx.fillRect(wx, wy, 12, 16);
        }
      }
      ctx.fillStyle = '#6f87a3';
    }

    // Foreground building masonry facades beneath the 3 rooftops
    const drawFacade = (x: number, y: number, w: number, baseCol: string) => {
      ctx.fillStyle = baseCol;
      ctx.fillRect(x, y, w, DECK_Y - y);
      ctx.fillStyle = '#9ec5e2';
      for (let wx = x + 36; wx < x + w - 60; wx += 96) {
        ctx.fillRect(wx, y + 48, 52, 74);
        ctx.fillStyle = 'rgba(255,255,255,0.28)';
        ctx.fillRect(wx, y + 48, 20, 74);
        ctx.fillStyle = '#9ec5e2';
      }
    };
    drawFacade(72, 818, 636, '#58677a');
    drawFacade(874, 778, 652, '#4d5d70');
    drawFacade(W - 708, 818, 636, '#58677a');

    // Center penthouse glass skylight arch
    ctx.fillStyle = 'rgba(186,230,253,0.72)';
    ctx.beginPath();
    ctx.moveTo(1010, 500);
    ctx.lineTo(1065, 442);
    ctx.lineTo(1335, 442);
    ctx.lineTo(1390, 500);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = '#334155';
    ctx.lineWidth = 3;
    ctx.stroke();

    // Ladders
    for (const l of this.ladders) {
      ctx.strokeStyle = '#475569';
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
        // Steel maintenance scaffolding deck
        ctx.fillStyle = '#334155';
        ctx.fillRect(s.x, s.y, s.w, s.h);
        ctx.fillStyle = '#64748b';
        ctx.fillRect(s.x, s.y, s.w, 12);
        ctx.fillStyle = '#f59e0b';
        ctx.fillRect(s.x, s.y, s.w, 3);
      } else if (s.kind === 'platform') {
        ctx.fillStyle = '#475569';
        ctx.fillRect(s.x, s.y, s.w, s.h);
        ctx.fillStyle = '#cbd5e1';
        ctx.fillRect(s.x, s.y, s.w, 5);
        ctx.fillStyle = '#1e293b';
        ctx.fillRect(s.x, s.y + s.h - 3, s.w, 3);
      } else if (s.kind === 'pillar') {
        ctx.fillStyle = '#475569';
        ctx.fillRect(s.x, s.y, s.w, s.h);
        ctx.fillStyle = '#94a3b8';
        ctx.fillRect(s.x + 4, s.y, 6, s.h);
      } else if (s.kind === 'crate') {
        // Rooftop HVAC / AC unit & concrete vent parapet (CROUCH_COVER_HEIGHT = 36px)
        ctx.fillStyle = '#475569';
        ctx.fillRect(s.x, s.y, s.w, s.h);
        ctx.fillStyle = '#7c8b9e';
        ctx.fillRect(s.x + 3, s.y + 4, s.w - 6, s.h - 7);
        // Louvered AC fan grille lines
        ctx.fillStyle = '#334155';
        for (let gy = s.y + 11; gy < s.y + s.h - 6; gy += 5) {
          ctx.fillRect(s.x + 7, gy, s.w - 14, 2.2);
        }
        if (isPeekableCover(s, this.solids)) {
          drawCrouchCoverRim(ctx, s, '#e2e8f0', 'rgba(255,255,255,0.88)');
        }
      } else {
        ctx.fillStyle = '#334155';
        ctx.fillRect(s.x, s.y, s.w, s.h);
      }
    }
    return c;
  }
}
