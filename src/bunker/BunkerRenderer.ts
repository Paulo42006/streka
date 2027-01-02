import {
  BUNKER_BACKDROP_MAP,
  BUNKER_CABIN_DECK_H,
  BUNKER_CABIN_H,
  BUNKER_CABIN_W,
  BUNKER_CATALOG_MAP,
  BUNKER_FLOORS,
  BUNKER_LIGHTING_MAP,
  BUNKER_SHAFT_W,
  BUNKER_SHAFT_X,
  BUNKER_SLAB_H,
  BUNKER_THEME_MAP,
  BUNKER_WORLD_HEIGHT,
  BUNKER_WORLD_WIDTH,
  getFloorDeckWorldY,
  getFloorWorldY,
  type BunkerBackdropDef,
  type BunkerBackdropId,
  type BunkerCatalogItem,
  type BunkerLightingPreset,
  type BunkerLightingPresetId,
  type BunkerPlacedObject,
  type BunkerThemeDef,
  type FloorId,
} from '../data/bunkerCatalog';
import { DEFAULT_SKIN, type SkinLoadout } from '../data/skins';
import { clamp } from '../core/types';
import { computePose, drawNameTag, drawStickman, type PoseInput, type Stickman } from '../entities/Stickman';
import { drawWeaponIcon, WEAPONS } from '../entities/Weapon';
import { drawDetailedSculpture } from './BunkerSculptureSprites';
import type {
  BunkerDebugCollider,
  BunkerEditorSnapshot,
  BunkerElevatorState,
  BunkerInteractHint,
  BunkerProjectileVisual,
  BunkerRangeZone,
  BunkerShellCasing,
  BunkerSmokePuff,
} from './bunkerTypes';

// ============================================================================
// PUBLIC RENDER STATE INTERFACES (100% Backward Compatible + Phase 2.1)
// ============================================================================

export interface BunkerTracer {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  life: number;
  maxLife: number;
  color: string;
  width: number;
}

export interface BunkerMuzzleFlash {
  x: number;
  y: number;
  angle: number;
  life: number;
  maxLife: number;
  size: number;
  color: string;
}

export interface BunkerSpark {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  maxLife: number;
  size: number;
  color: string;
  gravity: number;
}

export interface BunkerBlastRing {
  x: number;
  y: number;
  maxR: number;
  life: number;
  maxLife: number;
  color: string;
}

export interface BunkerFloatingNumber {
  x: number;
  y: number;
  vy: number;
  text: string;
  color: string;
  life: number;
  maxLife: number;
  big?: boolean;
}

export interface BunkerRangePropVisual {
  hitFlash: number;
  wobbleAngle: number;
  movingOffsetX: number;
  knockedDown: boolean;
  knockAngle: number;
  resetProgress: number; // 0..1 while resetting popper
  detonated: boolean;
  respawnProgress: number; // 0..1 while respawning barrel
  bounceFlex: number; // 0..1 visual flex on beds/trampolines
  /** Phase 2.1: last vertical scoring band hit on side-view shooting targets. */
  lastHitZone?: BunkerRangeZone;
  /** Phase 2.1: remaining flash intensity (0..1) on the struck scoring band. */
  lastHitZoneFlash?: number;
}

export interface BunkerGhostPreview {
  x: number;
  y: number;
  valid: boolean;
  itemId: string;
}

export interface BunkerRenderCharacter {
  stickman: Stickman;
  isLocal: boolean;
  sparring: boolean;
  isOwner: boolean;
}

export interface BunkerRenderState {
  time: number;
  floor: FloorId;
  unlockedFloors: readonly FloorId[];
  themeId: string;
  lightingPreset: BunkerLightingPresetId;
  backdropId: BunkerBackdropId;
  objects: readonly BunkerPlacedObject[];
  rangeProps: ReadonlyMap<string, BunkerRangePropVisual>;
  characters: readonly BunkerRenderCharacter[];
  ownerSkin: SkinLoadout;
  jukeboxPlaying: boolean;
  nearElevator?: boolean;
  tracers: readonly BunkerTracer[];
  muzzleFlashes: readonly BunkerMuzzleFlash[];
  sparks: readonly BunkerSpark[];
  blastRings: readonly BunkerBlastRing[];
  floatingNumbers: readonly BunkerFloatingNumber[];
  interactHint: BunkerInteractHint | null;
  editor: BunkerEditorSnapshot;
  ghostPreview?: BunkerGhostPreview | null;
  ghost?: BunkerGhostPreview | null;
  cameraLeft: number;
  cameraTop: number;
  viewW: number;
  viewH: number;
  worldWidth?: number;
  worldHeight?: number;
  // Phase 2.1 continuous multi-floor & ballistic fields
  elevator?: BunkerElevatorState;
  projectiles?: readonly BunkerProjectileVisual[];
  smokePuffs?: readonly BunkerSmokePuff[];
  shellCasings?: readonly BunkerShellCasing[];
  debugColliders?: readonly BunkerDebugCollider[];
}

// ============================================================================
// CACHED PROCEDURAL WALL PATTERNS (Zero per-frame canvas allocations)
// ============================================================================

const WALL_PATTERN_CACHE = new Map<string, CanvasPattern | null>();

function getWallPattern(
  ctx: CanvasRenderingContext2D,
  theme: BunkerThemeDef,
): CanvasPattern | null {
  const key = `${theme.id}:${theme.wallPattern}:${theme.wallColor}:${theme.accentColor}`;
  if (WALL_PATTERN_CACHE.has(key)) return WALL_PATTERN_CACHE.get(key) ?? null;
  if (typeof document === 'undefined') return null;

  const tile = document.createElement('canvas');
  const size = 64;
  tile.width = size;
  tile.height = size;
  const p = tile.getContext('2d');
  if (!p) return null;

  p.fillStyle = theme.wallColor;
  p.fillRect(0, 0, size, size);

  switch (theme.wallPattern) {
    case 'concrete': {
      p.strokeStyle = 'rgba(255,255,255,0.045)';
      p.lineWidth = 1;
      p.strokeRect(0.5, 0.5, size - 1, size / 2 - 1);
      p.strokeRect(size / 2 + 0.5, size / 2 + 0.5, size / 2 - 1, size / 2 - 1);
      p.fillStyle = 'rgba(0,0,0,0.24)';
      p.fillRect(0, size / 2 - 1, size, 1.5);
      // Recessed concrete tie-rod dimples + subtle highlight
      p.fillStyle = 'rgba(0,0,0,0.38)';
      p.fillRect(10, 14, 3, 3);
      p.fillRect(50, 14, 3, 3);
      p.fillRect(26, 46, 3, 3);
      p.fillStyle = 'rgba(255,255,255,0.06)';
      p.fillRect(10, 13, 3, 1);
      p.fillRect(50, 13, 3, 1);
      p.fillRect(26, 45, 3, 1);
      break;
    }
    case 'hex_grid': {
      p.strokeStyle = 'rgba(34,211,238,0.11)';
      p.lineWidth = 1;
      const drawHex = (cx: number, cy: number, r: number) => {
        p.beginPath();
        for (let i = 0; i < 6; i++) {
          const a = (Math.PI / 3) * i;
          const hx = cx + Math.cos(a) * r;
          const hy = cy + Math.sin(a) * r;
          if (i === 0) p.moveTo(hx, hy);
          else p.lineTo(hx, hy);
        }
        p.closePath();
        p.stroke();
      };
      drawHex(16, 16, 13);
      drawHex(48, 48, 13);
      drawHex(48, 16, 13);
      drawHex(16, 48, 13);
      p.fillStyle = 'rgba(236,72,153,0.16)';
      p.fillRect(15, 15, 2, 2);
      p.fillRect(47, 47, 2, 2);
      break;
    }
    case 'gold_panel': {
      p.strokeStyle = 'rgba(251,191,36,0.18)';
      p.lineWidth = 1;
      p.strokeRect(4.5, 4.5, size - 9, size - 9);
      p.strokeStyle = 'rgba(251,191,36,0.08)';
      p.strokeRect(9.5, 9.5, size - 19, size - 19);
      p.strokeStyle = 'rgba(254,240,138,0.06)';
      p.beginPath();
      p.moveTo(0, 48);
      p.lineTo(28, 22);
      p.lineTo(64, 8);
      p.stroke();
      break;
    }
    case 'hull_plate': {
      p.strokeStyle = 'rgba(148,163,184,0.12)';
      p.lineWidth = 1;
      p.strokeRect(1.5, 1.5, size - 3, size - 3);
      p.fillStyle = 'rgba(0,0,0,0.3)';
      p.fillRect(0, 0, size, 1.5);
      p.fillRect(0, 0, 1.5, size);
      p.fillStyle = 'rgba(148,163,184,0.24)';
      p.fillRect(6, 6, 2.5, 2.5);
      p.fillRect(size - 9, 6, 2.5, 2.5);
      p.fillRect(6, size - 9, 2.5, 2.5);
      p.fillRect(size - 9, size - 9, 2.5, 2.5);
      break;
    }
    case 'stucco': {
      p.fillStyle = 'rgba(251,146,60,0.045)';
      p.fillRect(0, 0, size, size / 2);
      p.strokeStyle = 'rgba(255,237,213,0.065)';
      p.lineWidth = 1;
      p.beginPath();
      p.moveTo(0, 21.5);
      p.lineTo(size, 21.5);
      p.moveTo(0, 43.5);
      p.lineTo(size, 43.5);
      p.moveTo(32.5, 0);
      p.lineTo(32.5, 21.5);
      p.moveTo(16.5, 21.5);
      p.lineTo(16.5, 43.5);
      p.moveTo(48.5, 43.5);
      p.lineTo(48.5, size);
      p.stroke();
      break;
    }
    case 'hazard_steel': {
      p.strokeStyle = 'rgba(239,68,68,0.12)';
      p.lineWidth = 1;
      p.strokeRect(0.5, 0.5, size - 1, size - 1);
      p.strokeStyle = 'rgba(255,255,255,0.045)';
      p.beginPath();
      p.moveTo(0, size);
      p.lineTo(size, 0);
      p.stroke();
      p.fillStyle = 'rgba(0,0,0,0.3)';
      p.fillRect(4, 4, 3, 3);
      p.fillRect(size - 7, size - 7, 3, 3);
      break;
    }
    case 'arcade_tile': {
      p.strokeStyle = 'rgba(232,121,249,0.13)';
      p.lineWidth = 1;
      p.beginPath();
      p.moveTo(0, 32.5);
      p.lineTo(size, 32.5);
      p.moveTo(32.5, 0);
      p.lineTo(32.5, size);
      p.stroke();
      p.fillStyle = 'rgba(34,211,238,0.055)';
      p.fillRect(1, 1, 31, 31);
      p.fillRect(33, 33, 31, 31);
      break;
    }
  }

  const pat = ctx.createPattern(tile, 'repeat');
  WALL_PATTERN_CACHE.set(key, pat);
  return pat;
}

// ============================================================================
// MAIN RENDER ENTRYPOINT — CONTINUOUS 3-FLOOR VERTICAL BUNKER WORLD
// ============================================================================

export function renderBunkerWorld(ctx: CanvasRenderingContext2D, state: BunkerRenderState): void {
  const theme = BUNKER_THEME_MAP[state.themeId] ?? BUNKER_THEME_MAP.theme_tactical_concrete;
  const lighting = BUNKER_LIGHTING_MAP[state.lightingPreset] ?? BUNKER_LIGHTING_MAP.tactical_warm;
  const rawBackdrop = BUNKER_BACKDROP_MAP[state.backdropId] ?? BUNKER_BACKDROP_MAP.underground;

  const worldW = state.worldWidth ?? BUNKER_WORLD_WIDTH;
  const worldH = state.worldHeight ?? BUNKER_WORLD_HEIGHT;

  const viewL = state.cameraLeft - 260;
  const viewR = state.cameraLeft + state.viewW + 260;
  const viewT = state.cameraTop - 220;
  const viewB = state.cameraTop + state.viewH + 220;

  // 1. Exterior subterranean rock / concrete surround across the full 3-floor stack
  drawOuterSurround(ctx, state, worldW, worldH, theme);

  // 2. Render each visible floor's interior walls, ceiling trusses, conduits & parallax windows
  for (const floorDef of BUNKER_FLOORS) {
    const fy = getFloorWorldY(floorDef.id);
    const fh = floorDef.height;
    if (fy + fh < viewT || fy > viewB) continue;

    const unlocked = state.unlockedFloors.includes(floorDef.id);
    const backdrop = rawBackdrop.allowedFloors.includes(floorDef.id)
      ? rawBackdrop
      : BUNKER_BACKDROP_MAP.underground;

    drawRoomWalls(ctx, fy, floorDef.width, fh, theme, floorDef.id, state.time);
    drawBackdropWindows(ctx, state, fy, floorDef.width, fh, theme, backdrop);

    // Moody security shadow inside locked floors so player sees the unowned vault behind the shutter
    if (!unlocked) {
      ctx.fillStyle = 'rgba(5, 8, 14, 0.56)';
      ctx.fillRect(BUNKER_SHAFT_X + BUNKER_SHAFT_W, fy, floorDef.width - (BUNKER_SHAFT_X + BUNKER_SHAFT_W), fh);
    }
  }

  // 3. Continuous multi-floor hull: outer bulkheads, roof, bedrock & 48px reinforced concrete floor slabs
  drawContinuousArchitecture(ctx, worldW, worldH, theme);

  // 4. Continuous vertical Elevator Shaft (x = 36..148, y = 0..1856): rails, cables, counterweight, landing indicators, call panels & locked shutters
  const cabinDeckY = state.elevator?.cabinDeckY ?? getFloorDeckWorldY(state.floor);
  const doorOpen = clamp(state.elevator?.doorOpen ?? (state.nearElevator ? 0.85 : 0.08), 0, 1);
  drawContinuousElevatorShaft(ctx, state, worldH, theme, cabinDeckY);

  // 5. Physical Elevator Cabin BACK interior (drawn behind stickmen so riders sit inside cabin!)
  drawElevatorCabinBack(ctx, cabinDeckY, theme, state.elevator);

  // 6. Subtle Editor Snap Grid across visible unlocked floors (behind props)
  if (state.editor.editing && state.editor.snapToGrid) {
    for (const floorDef of BUNKER_FLOORS) {
      if (!state.unlockedFloors.includes(floorDef.id)) continue;
      const fy = getFloorWorldY(floorDef.id);
      if (fy + floorDef.height < viewT || fy > viewB) continue;
      drawEditorGrid(ctx, fy, floorDef.width, floorDef.height, state.editor.gridSize || 16, theme.accentColor);
    }
  }

  // 7. Placed Objects in Continuous World Coordinates — Pass A: Structures (behind foreground props)
  for (const obj of state.objects) {
    const item = BUNKER_CATALOG_MAP[obj.itemId];
    if (!item || item.category !== 'structure') continue;
    const wy = getFloorWorldY(obj.floor) + obj.y;
    if (obj.x + obj.width < viewL || obj.x > viewR || wy + obj.height < viewT || wy > viewB) continue;
    drawPlacedObject(ctx, obj, wy, item, state, theme, state.rangeProps.get(obj.uid));
  }

  // 7b. Placed Objects — Pass B: Sculptures, Trophies, Weapon Racks, Furniture, Shooting Range Props
  for (const obj of state.objects) {
    const item = BUNKER_CATALOG_MAP[obj.itemId];
    if (!item || item.category === 'structure') continue;
    const wy = getFloorWorldY(obj.floor) + obj.y;
    if (obj.x + obj.width < viewL || obj.x > viewR || wy + obj.height < viewT || wy > viewB) continue;
    drawPlacedObject(ctx, obj, wy, item, state, theme, state.rangeProps.get(obj.uid));
  }

  // 8. Stickmen (remote visitors & local player across continuous world)
  for (const ch of state.characters) {
    if (!ch.stickman.alive) continue;
    drawBunkerCharacter(ctx, ch, state.time);
  }

  // 9. Physical Elevator Cabin FRONT frame & animated sliding steel doors (in front of cabin riders!)
  drawElevatorCabinFront(ctx, cabinDeckY, doorOpen, theme, state.elevator);

  // 10. Live Match Projectiles & Combat FX (smoke, brass shell casings, gl/rpg/flamer/bullets, tracers, muzzle flashes, sparks, damage numbers)
  drawCombatFx(ctx, state);

  // 11. Active Lighting Preset per visible floor (ceiling fixtures, light cones, ambient tint — ZERO shadowBlur!)
  for (const floorDef of BUNKER_FLOORS) {
    const fy = getFloorWorldY(floorDef.id);
    const fh = floorDef.height;
    if (fy + fh < viewT || fy > viewB) continue;
    drawLightingOverlay(ctx, state, fy, floorDef.width, fh, lighting, floorDef.id);
  }

  // 12. Build Mode Editor Overlays (selection handles, ghost preview, optional Hitbox Debug Overlay)
  if (state.editor.editing) {
    drawEditorOverlays(ctx, state, worldW, worldH);
  }

  // 13. World-space [E] Interact Prompt Badge (suppressed in Build Mode)
  if (!state.editor.editing && state.interactHint) {
    drawInteractPrompt(ctx, state.interactHint, state.time);
  }
}

// ============================================================================
// ENVIRONMENT, CONTINUOUS ARCHITECTURE & PARALLAX BACKDROPS
// ============================================================================

function drawOuterSurround(
  ctx: CanvasRenderingContext2D,
  state: BunkerRenderState,
  worldW: number,
  worldH: number,
  theme: BunkerThemeDef,
): void {
  const padL = Math.min(-280, state.cameraLeft - 140);
  const padT = Math.min(-240, state.cameraTop - 140);
  const padW = Math.max(worldW + 560, state.viewW + 440);
  const padH = Math.max(worldH + 520, state.viewH + 440);

  ctx.fillStyle = '#07090e';
  ctx.fillRect(padL, padT, padW, padH);

  // Subtle architectural structural steel cross-grid outside hull
  ctx.fillStyle = 'rgba(255,255,255,0.016)';
  for (let gx = -240; gx <= worldW + 240; gx += 64) {
    ctx.fillRect(gx, -160, 1, worldH + 320);
  }
  ctx.strokeStyle = theme.floorTrimColor;
  ctx.globalAlpha = 0.14;
  ctx.lineWidth = 2;
  ctx.strokeRect(-44, -48, worldW + 88, worldH + 108);
  ctx.globalAlpha = 1;
}

function drawRoomWalls(
  ctx: CanvasRenderingContext2D,
  fy: number,
  fw: number,
  fh: number,
  theme: BunkerThemeDef,
  floorId: FloorId,
  time: number,
): void {
  const pat = getWallPattern(ctx, theme);
  ctx.save();
  ctx.translate(0, fy);
  ctx.fillStyle = pat ?? theme.wallColor;
  ctx.fillRect(0, 0, fw, fh);
  ctx.restore();

  // Ceiling corner depth gradient & floor baseboard ambient occlusion
  const topShade = ctx.createLinearGradient(0, fy, 0, fy + 92);
  topShade.addColorStop(0, 'rgba(0,0,0,0.48)');
  topShade.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = topShade;
  ctx.fillRect(0, fy, fw, 92);

  const botShade = ctx.createLinearGradient(0, fy + fh - 104, 0, fy + fh);
  botShade.addColorStop(0, 'rgba(0,0,0,0)');
  botShade.addColorStop(1, 'rgba(0,0,0,0.36)');
  ctx.fillStyle = botShade;
  ctx.fillRect(0, fy + fh - 104, fw, 104);

  // Exposed Ceiling I-Beam Truss & Overhead Industrial Conduits
  ctx.fillStyle = 'rgba(11, 15, 23, 0.72)';
  ctx.fillRect(BUNKER_SHAFT_X + BUNKER_SHAFT_W, fy, fw - (BUNKER_SHAFT_X + BUNKER_SHAFT_W), 20);
  ctx.strokeStyle = 'rgba(148,163,184,0.16)';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  for (let tx = 180; tx < fw - 40; tx += 48) {
    ctx.moveTo(tx, fy + 2);
    ctx.lineTo(tx + 24, fy + 18);
    ctx.lineTo(tx + 48, fy + 2);
  }
  ctx.stroke();

  // Horizontal steel conduit pipes running beneath ceiling truss
  ctx.fillStyle = 'rgba(100,116,139,0.28)';
  ctx.fillRect(160, fy + 22, fw - 170, 3);
  ctx.fillStyle = theme.accentColor;
  ctx.globalAlpha = 0.22;
  ctx.fillRect(160, fy + 27, fw - 170, 1.5);
  ctx.globalAlpha = 1;

  // Horizontal dado rail + baseboard molding
  const dadoY = fy + fh - 132;
  ctx.fillStyle = 'rgba(0,0,0,0.3)';
  ctx.fillRect(BUNKER_SHAFT_X + BUNKER_SHAFT_W, dadoY, fw - (BUNKER_SHAFT_X + BUNKER_SHAFT_W), 8);
  ctx.fillStyle = theme.accentColor;
  ctx.globalAlpha = 0.26;
  ctx.fillRect(BUNKER_SHAFT_X + BUNKER_SHAFT_W, dadoY + 2, fw - (BUNKER_SHAFT_X + BUNKER_SHAFT_W), 2);
  ctx.globalAlpha = 1;

  // Baseboard molding trim right above deck
  ctx.fillStyle = 'rgba(15,23,42,0.75)';
  ctx.fillRect(BUNKER_SHAFT_X + BUNKER_SHAFT_W, fy + fh - 12, fw - (BUNKER_SHAFT_X + BUNKER_SHAFT_W), 12);
  ctx.fillStyle = 'rgba(255,255,255,0.08)';
  ctx.fillRect(BUNKER_SHAFT_X + BUNKER_SHAFT_W, fy + fh - 12, fw - (BUNKER_SHAFT_X + BUNKER_SHAFT_W), 1.5);

  // Structural vertical I-beam columns with rivet rows along back wall
  for (let cx = 200; cx <= fw - 120; cx += 320) {
    ctx.fillStyle = 'rgba(0,0,0,0.26)';
    ctx.fillRect(cx - 15, fy + 20, 30, fh - 20);
    ctx.fillStyle = 'rgba(255,255,255,0.05)';
    ctx.fillRect(cx - 13, fy + 20, 3, fh - 20);
    ctx.fillRect(cx + 10, fy + 20, 2, fh - 20);
    // Rivets
    ctx.fillStyle = 'rgba(203,213,225,0.16)';
    for (let ry = fy + 40; ry < fy + fh - 20; ry += 44) {
      ctx.fillRect(cx - 10, ry, 2, 2);
      ctx.fillRect(cx + 8, ry, 2, 2);
    }
  }

  // Subtle stenciled floor code watermark on back wall
  ctx.save();
  ctx.font = '800 42px "Chakra Petch", sans-serif';
  ctx.fillStyle = 'rgba(255,255,255,0.028)';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  const code = floorId === 2 ? 'LEVEL +2 // PENTHOUSE' : floorId === -1 ? 'LEVEL -1 // VAULT RANGE' : 'LEVEL +1 // MAIN ARMORY';
  ctx.fillText(code, 214, fy + fh - 118);
  ctx.restore();

  // Subtle drifting ambient bunker dust motes (deterministic, lightweight, zero GC)
  ctx.fillStyle = theme.accentColor;
  for (let m = 0; m < 12; m++) {
    const mx = 190 + ((m * 127 + floorId * 53 + time * (6 + (m % 4) * 2.5)) % (fw - 230));
    const my = fy + 54 + ((m * 71 + Math.sin(time * 0.7 + m * 1.9) * 24) % Math.max(80, fh - 100));
    ctx.globalAlpha = 0.08 + 0.08 * Math.sin(time * 1.8 + m);
    ctx.fillRect(mx, my, 2, 2);
  }
  ctx.globalAlpha = 1;
}

function drawBackdropWindows(
  ctx: CanvasRenderingContext2D,
  state: BunkerRenderState,
  fy: number,
  fw: number,
  fh: number,
  theme: BunkerThemeDef,
  backdrop: BunkerBackdropDef,
): void {
  const bayY = fy + 56;
  const bayH = Math.max(146, fh - 236);
  const bays = [
    { x: 244, w: 256 },
    { x: 564, w: 256 },
    { x: 884, w: 256 },
    { x: 1204, w: 256 },
  ];

  const parallaxX = (state.cameraLeft - 200) * 0.14;
  const parallaxY = (state.cameraTop - fy) * 0.06;
  const t = state.time;

  for (let bi = 0; bi < bays.length; bi++) {
    const bay = bays[bi];
    if (bay.x + bay.w > fw - 36) continue;
    if (bay.x + bay.w < state.cameraLeft - 120 || bay.x > state.cameraLeft + state.viewW + 120) continue;

    ctx.save();
    ctx.fillStyle = 'rgba(0,0,0,0.6)';
    ctx.fillRect(bay.x - 6, bayY - 6, bay.w + 12, bayH + 12);

    ctx.beginPath();
    ctx.rect(bay.x, bayY, bay.w, bayH);
    ctx.clip();

    const skyG = ctx.createLinearGradient(0, bayY, 0, bayY + bayH);
    skyG.addColorStop(0, backdrop.skyTop);
    skyG.addColorStop(1, backdrop.skyBottom);
    ctx.fillStyle = skyG;
    ctx.fillRect(bay.x, bayY, bay.w, bayH);

    const px = -parallaxX;
    const py = -parallaxY;

    switch (backdrop.id) {
      case 'underground': {
        ctx.fillStyle = '#141820';
        ctx.beginPath();
        ctx.moveTo(bay.x, bayY + bayH);
        for (let sx = 0; sx <= bay.w + 32; sx += 32) {
          const ridge = Math.sin((sx + bi * 77 + px * 0.4) * 0.045) * 18 + Math.cos((sx + bi * 23) * 0.11) * 8;
          ctx.lineTo(bay.x + sx, bayY + bayH * 0.56 + ridge + py * 0.35);
        }
        ctx.lineTo(bay.x + bay.w, bayY + bayH);
        ctx.closePath();
        ctx.fill();

        const fcx = bay.x + bay.w * 0.5;
        const fcy = bayY + bayH * 0.48 + py * 0.2;
        ctx.fillStyle = 'rgba(0,0,0,0.35)';
        ctx.beginPath();
        ctx.arc(fcx, fcy, 44, 0, Math.PI * 2);
        ctx.fill();
        ctx.save();
        ctx.translate(fcx, fcy);
        ctx.rotate(t * 0.7 + bi * 1.1);
        ctx.fillStyle = '#252d3a';
        for (let b = 0; b < 4; b++) {
          ctx.rotate(Math.PI / 2);
          ctx.fillRect(-5, 4, 10, 34);
        }
        ctx.restore();
        ctx.strokeStyle = 'rgba(255,255,255,0.06)';
        ctx.lineWidth = 2;
        for (let sy = bayY + 18; sy < bayY + bayH; sy += 22) {
          ctx.beginPath();
          ctx.moveTo(bay.x, sy);
          ctx.lineTo(bay.x + bay.w, sy);
          ctx.stroke();
        }
        break;
      }

      case 'city': {
        ctx.fillStyle = 'rgba(236,72,153,0.16)';
        ctx.fillRect(bay.x, bayY + bayH * 0.62, bay.w, bayH * 0.38);
        ctx.fillStyle = '#121530';
        for (let i = -1; i < 9; i++) {
          const tx = bay.x + ((i * 38 + px * 0.45) % (bay.w + 80)) - 20;
          const th = 58 + ((i * 37 + bi * 29) & 63);
          ctx.fillRect(tx, bayY + bayH - th + py * 0.25, 28, th + 20);
        }
        for (let i = 0; i < 6; i++) {
          const tx = bay.x + i * 46 + ((px * 0.8) % 46) - 10;
          const tw = 34;
          const th = 72 + ((i * 53 + bi * 41) % 86);
          const ty = bayY + bayH - th + py * 0.35;
          ctx.fillStyle = '#090c1c';
          ctx.fillRect(tx, ty, tw, th + 24);
          ctx.fillStyle = i % 2 === 0 ? 'rgba(34,211,238,0.45)' : 'rgba(245,185,66,0.42)';
          for (let wy = ty + 8; wy < bayY + bayH - 10; wy += 12) {
            ctx.fillRect(tx + 5, wy, 9, 4);
            ctx.fillRect(tx + 19, wy, 9, 4);
          }
          if ((i + bi) % 2 === 0) {
            const blink = 0.4 + 0.6 * Math.sin(t * 3.5 + i + bi);
            ctx.fillStyle = `rgba(239,68,68,${blink.toFixed(2)})`;
            ctx.fillRect(tx + tw * 0.5 - 2, ty - 6, 4, 4);
          }
        }
        break;
      }

      case 'space': {
        for (let s = 0; s < 26; s++) {
          const sx = bay.x + (((s * 67 + bi * 43 + px * 0.2) % bay.w) + bay.w) % bay.w;
          const sy = bayY + (((s * 31 + bi * 19 + py * 0.2) % (bayH - 30)) + (bayH - 30)) % (bayH - 30) + 8;
          const twk = 0.4 + 0.6 * Math.sin(t * 2.4 + s * 1.7);
          ctx.fillStyle = s % 5 === 0 ? `rgba(56,189,248,${twk.toFixed(2)})` : `rgba(248,250,252,${twk.toFixed(2)})`;
          const sz = s % 7 === 0 ? 2.4 : 1.5;
          ctx.fillRect(sx, sy, sz, sz);
        }
        const planetX = bay.x + bay.w * 0.62 + px * 0.25;
        const planetY = bayY + bayH + 135 + py * 0.25;
        ctx.fillStyle = '#0c2344';
        ctx.beginPath();
        ctx.arc(planetX, planetY, 196, Math.PI, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = 'rgba(56,189,248,0.65)';
        ctx.lineWidth = 4;
        ctx.beginPath();
        ctx.arc(planetX, planetY, 196, Math.PI * 1.15, Math.PI * 1.85);
        ctx.stroke();
        if (bi === 1) {
          ctx.strokeStyle = 'rgba(148,163,184,0.35)';
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.ellipse(bay.x + 110, bayY + 58 + py * 0.2, 44, 10, -0.22, 0, Math.PI * 2);
          ctx.stroke();
        }
        break;
      }

      case 'beach': {
        const sunX = bay.x + bay.w * 0.55 + px * 0.2;
        const sunY = bayY + bayH * 0.6 + py * 0.2;
        ctx.fillStyle = 'rgba(251,191,36,0.22)';
        ctx.beginPath();
        ctx.arc(sunX, sunY, 46, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#fde047';
        ctx.beginPath();
        ctx.arc(sunX, sunY, 24, 0, Math.PI * 2);
        ctx.fill();

        const seaY = bayY + bayH * 0.66;
        ctx.fillStyle = '#1e293b';
        ctx.fillRect(bay.x, seaY, bay.w, bayH - (seaY - bayY));
        ctx.fillStyle = 'rgba(251,191,36,0.42)';
        for (let r = 0; r < 5; r++) {
          const rw = 44 - r * 7 + Math.sin(t * 2.5 + r) * 5;
          ctx.fillRect(sunX - rw * 0.5, seaY + 5 + r * 9, rw, 2.5);
        }

        const palmX = bay.x + (bi % 2 === 0 ? 34 : bay.w - 34);
        ctx.strokeStyle = '#110c14';
        ctx.lineWidth = 6;
        ctx.beginPath();
        ctx.moveTo(palmX, bayY + bayH);
        ctx.quadraticCurveTo(palmX + (bi % 2 === 0 ? 12 : -12), bayY + bayH * 0.55, palmX + (bi % 2 === 0 ? 22 : -22), bayY + bayH * 0.36);
        ctx.stroke();
        const crownX = palmX + (bi % 2 === 0 ? 22 : -22);
        const crownY = bayY + bayH * 0.36;
        ctx.lineWidth = 3;
        for (let f = -2; f <= 2; f++) {
          const ang = -Math.PI * 0.5 + f * 0.62 + Math.sin(t * 1.4 + f) * 0.04;
          ctx.beginPath();
          ctx.moveTo(crownX, crownY);
          ctx.quadraticCurveTo(
            crownX + Math.cos(ang) * 20,
            crownY + Math.sin(ang) * 14 - 6,
            crownX + Math.cos(ang) * 34,
            crownY + Math.sin(ang) * 18 + 10,
          );
          ctx.stroke();
        }
        break;
      }

      case 'tactical': {
        ctx.fillStyle = '#16242d';
        ctx.beginPath();
        ctx.moveTo(bay.x, bayY + bayH);
        ctx.lineTo(bay.x + 30, bayY + bayH * 0.52 + py * 0.25);
        ctx.lineTo(bay.x + 95, bayY + bayH * 0.36 + py * 0.25);
        ctx.lineTo(bay.x + 170, bayY + bayH * 0.58 + py * 0.25);
        ctx.lineTo(bay.x + 230, bayY + bayH * 0.40 + py * 0.25);
        ctx.lineTo(bay.x + bay.w, bayY + bayH * 0.62 + py * 0.25);
        ctx.lineTo(bay.x + bay.w, bayY + bayH);
        ctx.closePath();
        ctx.fill();

        const sweep = Math.sin(t * 0.8 + bi * 1.4) * 0.45;
        ctx.save();
        ctx.translate(bay.x + bay.w * 0.5, bayY + bayH);
        ctx.rotate(sweep);
        ctx.fillStyle = 'rgba(74,222,128,0.11)';
        ctx.beginPath();
        ctx.moveTo(-6, 0);
        ctx.lineTo(-42, -bayH * 1.2);
        ctx.lineTo(42, -bayH * 1.2);
        ctx.lineTo(6, 0);
        ctx.closePath();
        ctx.fill();
        ctx.restore();

        ctx.fillStyle = '#0c151c';
        ctx.beginPath();
        ctx.moveTo(bay.x, bayY + bayH);
        ctx.lineTo(bay.x + 70, bayY + bayH * 0.72);
        ctx.lineTo(bay.x + 160, bayY + bayH * 0.78);
        ctx.lineTo(bay.x + bay.w, bayY + bayH * 0.66);
        ctx.lineTo(bay.x + bay.w, bayY + bayH);
        ctx.closePath();
        ctx.fill();
        break;
      }
    }

    // Diagonal ballistic glass reflection sheen
    ctx.fillStyle = 'rgba(255,255,255,0.045)';
    ctx.beginPath();
    ctx.moveTo(bay.x + 24, bayY);
    ctx.lineTo(bay.x + 64, bayY);
    ctx.lineTo(bay.x + 20, bayY + bayH);
    ctx.lineTo(bay.x - 20, bayY + bayH);
    ctx.closePath();
    ctx.fill();

    ctx.restore();

    // Armored mullions & metallic trim border
    ctx.strokeStyle = 'rgba(255,255,255,0.13)';
    ctx.lineWidth = 2;
    ctx.strokeRect(bay.x, bayY, bay.w, bayH);
    ctx.fillStyle = theme.wallColor;
    ctx.fillRect(bay.x + bay.w * 0.5 - 3, bayY, 6, bayH);
    ctx.fillStyle = theme.accentColor;
    ctx.globalAlpha = 0.45;
    ctx.fillRect(bay.x, bayY + bayH + 3, bay.w, 2);
    ctx.globalAlpha = 1;
  }
}

function drawContinuousArchitecture(
  ctx: CanvasRenderingContext2D,
  worldW: number,
  worldH: number,
  theme: BunkerThemeDef,
): void {
  const shaftRight = BUNKER_SHAFT_X + BUNKER_SHAFT_W; // 148

  // 1. Top Roof Slab (y = -48..0)
  ctx.fillStyle = '#0c1018';
  ctx.fillRect(-44, -48, worldW + 88, 48);
  ctx.fillStyle = '#1b2333';
  ctx.fillRect(0, -10, worldW, 10);
  ctx.fillStyle = theme.accentColor;
  ctx.globalAlpha = 0.42;
  ctx.fillRect(0, -2, worldW, 2);
  ctx.globalAlpha = 1;

  // 2. Outer Reinforced Left & Right Bulkhead Walls spanning all 3 floors
  ctx.fillStyle = '#0c1018';
  ctx.fillRect(-44, 0, 44, worldH + 60);
  ctx.fillRect(worldW, 0, 44, worldH + 60);
  ctx.fillStyle = '#222b3a';
  ctx.fillRect(-6, 0, 6, worldH);
  ctx.fillRect(worldW, 0, 6, worldH);
  // Left elevator shaft outer concrete wall (x = 0..36)
  ctx.fillStyle = '#131924';
  ctx.fillRect(0, 0, BUNKER_SHAFT_X, worldH);
  ctx.fillStyle = '#263042';
  ctx.fillRect(BUNKER_SHAFT_X - 4, 0, 4, worldH);

  // 3. Intermediate 48px Reinforced Concrete Floor Slabs (x = 148..1600, leaving shaft open!)
  const interSlabs = [
    { y: getFloorDeckWorldY(2), hasHazardBottom: false }, // y = 560..608
    { y: getFloorDeckWorldY(1), hasHazardBottom: true },  // y = 1248..1296
  ];
  for (const slab of interSlabs) {
    drawConcreteFloorSlab(ctx, shaftRight, slab.y, worldW - shaftRight, BUNKER_SLAB_H, theme, slab.hasHazardBottom);
  }

  // 4. Bottom Basement Floor Deck & Subterranean Bedrock (y = 1856..1916)
  drawConcreteFloorSlab(ctx, 0, worldH, worldW, 60, theme, true);
}

function drawConcreteFloorSlab(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  theme: BunkerThemeDef,
  hazardEdge: boolean,
): void {
  // Reinforced concrete slab body
  ctx.fillStyle = '#181e29';
  ctx.fillRect(x, y, w, h);

  // Walkable top deck surface matching theme
  ctx.fillStyle = theme.floorColor;
  ctx.fillRect(x, y, w, 14);
  ctx.fillStyle = theme.floorTrimColor;
  ctx.fillRect(x, y, w, 3.5);
  ctx.fillStyle = 'rgba(0,0,0,0.35)';
  ctx.fillRect(x, y + 3.5, w, 2.5);

  // Deck tile seams
  ctx.strokeStyle = 'rgba(255,255,255,0.07)';
  ctx.lineWidth = 1;
  for (let tx = Math.ceil(x / 64) * 64; tx < x + w; tx += 64) {
    ctx.beginPath();
    ctx.moveTo(tx + 0.5, y + 5);
    ctx.lineTo(tx + 0.5, y + 14);
    ctx.stroke();
  }

  // Internal reinforced concrete rebar & steel I-beam cross-section core
  ctx.fillStyle = '#10151e';
  ctx.fillRect(x, y + 15, w, h - 22);
  ctx.fillStyle = 'rgba(148,163,184,0.16)';
  ctx.fillRect(x + 12, y + 21, w - 24, 2);
  ctx.fillRect(x + 12, y + h - 14, w - 24, 2);

  // Repeating steel truss web rivets inside slab
  ctx.fillStyle = 'rgba(255,255,255,0.06)';
  for (let rx = x + 28; rx < x + w - 20; rx += 48) {
    ctx.fillRect(rx, y + 18, 8, h - 28);
    ctx.fillStyle = 'rgba(245,185,66,0.18)';
    ctx.fillRect(rx + 3, y + 25, 2, 2);
    ctx.fillStyle = 'rgba(255,255,255,0.06)';
  }

  // Ceiling steel cap underside
  ctx.fillStyle = '#242e40';
  ctx.fillRect(x, y + h - 6, w, 6);
  ctx.fillStyle = theme.accentColor;
  ctx.globalAlpha = 0.28;
  ctx.fillRect(x, y + h - 2, w, 2);
  ctx.globalAlpha = 1;

  // Yellow/black hazard edge cap facing the open elevator shaft (x = 148..166)
  if (x > 0) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(x, y, 16, h);
    ctx.clip();
    ctx.fillStyle = '#141418';
    ctx.fillRect(x, y, 16, h);
    ctx.fillStyle = '#f59e0b';
    for (let hy = y - 16; hy < y + h + 16; hy += 14) {
      ctx.beginPath();
      ctx.moveTo(x, hy);
      ctx.lineTo(x + 16, hy + 8);
      ctx.lineTo(x + 16, hy + 14);
      ctx.lineTo(x, hy + 6);
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();
    ctx.strokeStyle = '#090d14';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(x + 0.5, y + 0.5, 15, h - 1);
  }

  // Optional hazard strip along basement / Red Alert deck edge
  if (hazardEdge || theme.wallPattern === 'hazard_steel') {
    ctx.save();
    ctx.beginPath();
    ctx.rect(x + 18, y + h - 14, w - 24, 7);
    ctx.clip();
    ctx.fillStyle = '#141418';
    ctx.fillRect(x + 18, y + h - 14, w - 24, 7);
    ctx.fillStyle = '#f59e0b';
    for (let hx = x; hx < x + w + 24; hx += 28) {
      ctx.beginPath();
      ctx.moveTo(hx, y + h - 7);
      ctx.lineTo(hx + 11, y + h - 7);
      ctx.lineTo(hx + 17, y + h - 14);
      ctx.lineTo(hx + 6, y + h - 14);
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();
  }
}

// ============================================================================
// CONTINUOUS ELEVATOR SHAFT, COUNTERWEIGHT, SHUTTERS & MOVING CABIN
// ============================================================================

function drawContinuousElevatorShaft(
  ctx: CanvasRenderingContext2D,
  state: BunkerRenderState,
  worldH: number,
  theme: BunkerThemeDef,
  cabinDeckY: number,
): void {
  const sx = BUNKER_SHAFT_X; // 36
  const sw = BUNKER_SHAFT_W; // 112
  const cabinTopY = cabinDeckY - BUNKER_CABIN_H;

  // Deep recessed vertical shaft void (y = 0..1856)
  ctx.fillStyle = '#090d15';
  ctx.fillRect(sx, 0, sw, worldH);

  // Repeating steel horizontal cross-braces inside shaft
  ctx.fillStyle = '#121824';
  for (let by = 40; by < worldH; by += 80) {
    ctx.fillRect(sx + 6, by, sw - 12, 6);
    ctx.strokeStyle = 'rgba(148,163,184,0.08)';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(sx + 8, by + 6);
    ctx.lineTo(sx + sw - 8, by + 78);
    ctx.stroke();
  }

  // Twin vertical brushed steel T-guide rails
  ctx.fillStyle = '#1f2937';
  ctx.fillRect(sx + 2, 0, 6, worldH);
  ctx.fillRect(sx + sw - 8, 0, 6, worldH);
  ctx.fillStyle = 'rgba(203,213,225,0.22)';
  ctx.fillRect(sx + 6, 0, 1.5, worldH);
  ctx.fillRect(sx + sw - 8, 0, 1.5, worldH);

  // Top Hoist Motor & Sheave Pulley Assembly (y = 0..28)
  ctx.fillStyle = '#1e293b';
  ctx.fillRect(sx + 8, 2, sw - 16, 20);
  ctx.strokeStyle = '#475569';
  ctx.lineWidth = 1.5;
  ctx.strokeRect(sx + 8, 2, sw - 16, 20);
  // Sheave wheel
  ctx.fillStyle = '#334155';
  ctx.beginPath();
  ctx.arc(sx + sw * 0.5, 14, 10, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = '#f5b942';
  ctx.lineWidth = 1.5;
  ctx.stroke();

  // Moving Counterweight traveling inversely along back-left rail!
  const minDeck = getFloorDeckWorldY(2);
  const maxDeck = getFloorDeckWorldY(-1);
  const travelU = clamp((cabinDeckY - minDeck) / Math.max(1, maxDeck - minDeck), 0, 1);
  const cwH = 92;
  const cwY = 120 + (1 - travelU) * (worldH - 260);
  const cwX = sx + 12;
  const cwW = 18;

  // Counterweight hoist cable
  ctx.strokeStyle = 'rgba(148,163,184,0.38)';
  ctx.lineWidth = 1.8;
  ctx.beginPath();
  ctx.moveTo(cwX + cwW * 0.5, 18);
  ctx.lineTo(cwX + cwW * 0.5, cwY);
  ctx.stroke();

  // Stacked cast-iron counterweight plates
  ctx.fillStyle = '#273244';
  ctx.fillRect(cwX, cwY, cwW, cwH);
  ctx.strokeStyle = '#475569';
  ctx.lineWidth = 1.2;
  ctx.strokeRect(cwX, cwY, cwW, cwH);
  ctx.fillStyle = '#111827';
  for (let wy = cwY + 12; wy < cwY + cwH - 6; wy += 12) {
    ctx.fillRect(cwX + 1, wy, cwW - 2, 2);
  }
  ctx.fillStyle = '#f59e0b';
  ctx.fillRect(cwX + 2, cwY + 3, cwW - 4, 3);

  // Twin braided steel Hoist Cables connected directly to moving cabin roof hitch
  const hitchY = Math.max(22, cabinTopY - 8);
  ctx.strokeStyle = 'rgba(203,213,225,0.45)';
  ctx.lineWidth = 2.2;
  ctx.beginPath();
  ctx.moveTo(sx + sw * 0.5 - 12, 18);
  ctx.lineTo(sx + sw * 0.5 - 12, hitchY);
  ctx.moveTo(sx + sw * 0.5 + 12, 18);
  ctx.lineTo(sx + sw * 0.5 + 12, hitchY);
  ctx.stroke();

  // Bottom Pit Hydraulic Buffer Springs (y = worldH - 18 .. worldH)
  for (const bx of [sx + 28, sx + sw - 28]) {
    ctx.fillStyle = '#334155';
    ctx.fillRect(bx - 7, worldH - 6, 14, 6);
    ctx.strokeStyle = '#f59e0b';
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.moveTo(bx - 5, worldH - 6);
    ctx.lineTo(bx + 5, worldH - 11);
    ctx.lineTo(bx - 5, worldH - 16);
    ctx.lineTo(bx + 5, worldH - 20);
    ctx.stroke();
  }

  // Per-Floor Landing Doorway Headers, Brass/Amber Floor LEDs, Call Buttons & Locked Security Shutters
  for (const floorDef of BUNKER_FLOORS) {
    const deckY = getFloorDeckWorldY(floorDef.id);
    const doorTop = deckY - BUNKER_CABIN_H - 6;
    const unlocked = state.unlockedFloors.includes(floorDef.id);
    const isTarget = state.elevator?.targetFloor === floorDef.id;
    const isHere = Math.abs(cabinDeckY - deckY) < 16;

    // Right-side shaft landing arch column above doorway (seals shaft above door height)
    const fy = getFloorWorldY(floorDef.id);
    ctx.fillStyle = '#18202e';
    ctx.fillRect(sx + sw - 4, fy, 8, Math.max(0, doorTop - fy));
    ctx.fillStyle = '#2d394f';
    ctx.fillRect(sx + sw + 2, fy, 2, Math.max(0, doorTop - fy));

    // Brass / Amber Floor Indicator LED Sign above landing doorway
    const signX = sx + sw + 8;
    const signY = doorTop - 28;
    const signW = 74;
    const signH = 22;
    ctx.fillStyle = '#090d14';
    ctx.fillRect(signX, signY, signW, signH);
    ctx.strokeStyle = isHere ? '#4ade80' : isTarget ? '#f5b942' : unlocked ? '#475569' : '#ef4444';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(signX, signY, signW, signH);

    // Status LED pip
    ctx.fillStyle = !unlocked ? '#ef4444' : isHere ? '#4ade80' : isTarget ? '#f5b942' : '#334155';
    ctx.beginPath();
    ctx.arc(signX + 9, signY + signH * 0.5, 3, 0, Math.PI * 2);
    ctx.fill();

    const label = floorDef.id === 2 ? 'F+2 UPPER' : floorDef.id === -1 ? 'F-1 VAULT' : 'F+1 MAIN';
    ctx.font = '800 9.5px "Chakra Petch", sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = !unlocked ? '#fca5a5' : isHere ? '#bbf7d0' : '#f5b942';
    ctx.fillText(label, signX + 16, signY + signH * 0.5 + 0.5);

    if (unlocked) {
      // Diegetic Wall Call-Button Panel beside open landing doorway
      const bx = sx + sw + 14;
      const by = deckY - 76;
      ctx.fillStyle = '#0f1622';
      ctx.fillRect(bx, by, 22, 38);
      ctx.strokeStyle = isHere ? '#4ade80' : theme.accentColor;
      ctx.lineWidth = 1.3;
      ctx.strokeRect(bx, by, 22, 38);

      // Illuminated brass/amber call button
      const pulse = 0.65 + 0.35 * Math.sin(state.time * 4.5);
      ctx.fillStyle = isHere ? '#22c55e' : `rgba(245,185,66,${pulse.toFixed(2)})`;
      ctx.beginPath();
      ctx.arc(bx + 11, by + 13, 4.5, 0, Math.PI * 2);
      ctx.fill();

      // Tiny [E] call stencil
      ctx.fillStyle = '#94a3b8';
      ctx.font = '700 8px "Chakra Petch", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('CALL', bx + 11, by + 29);
    } else {
      // HEAVY WELDED STEEL SECURITY SHUTTER sealing locked floor doorway!
      drawLockedFloorShutter(ctx, sx + sw - 6, doorTop, 18, BUNKER_CABIN_H + 6);
    }
  }
}

function drawLockedFloorShutter(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
): void {
  // Heavy welded armored steel gate across shaft doorway
  ctx.fillStyle = '#1e2430';
  ctx.fillRect(x, y, w, h);

  // Horizontal armored blast slats
  ctx.fillStyle = '#2d3748';
  for (let sy = y + 4; sy < y + h - 4; sy += 12) {
    ctx.fillRect(x + 2, sy, w - 4, 8);
    ctx.fillStyle = 'rgba(0,0,0,0.45)';
    ctx.fillRect(x + 2, sy + 8, w - 4, 2);
    ctx.fillStyle = '#2d3748';
  }

  // Diagonal yellow/black warning stripes band across center
  ctx.save();
  ctx.beginPath();
  ctx.rect(x + 1, y + h * 0.36, w - 2, 26);
  ctx.clip();
  ctx.fillStyle = '#111115';
  ctx.fillRect(x + 1, y + h * 0.36, w - 2, 26);
  ctx.fillStyle = '#f59e0b';
  for (let hy = y + h * 0.36 - 20; hy < y + h * 0.36 + 44; hy += 10) {
    ctx.beginPath();
    ctx.moveTo(x, hy);
    ctx.lineTo(x + w, hy + 8);
    ctx.lineTo(x + w, hy + 13);
    ctx.lineTo(x, hy + 5);
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();

  // Welded heavy steel frame & padlock emblem outside shutter
  ctx.strokeStyle = '#ef4444';
  ctx.lineWidth = 1.6;
  ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);

  // Padlock badge mounted to right of shutter
  const lx = x + w + 18;
  const ly = y + h * 0.5;
  ctx.fillStyle = 'rgba(15, 23, 42, 0.92)';
  ctx.beginPath();
  ctx.roundRect(lx - 14, ly - 16, 28, 32, 4);
  ctx.fill();
  ctx.strokeStyle = '#ef4444';
  ctx.lineWidth = 1.4;
  ctx.stroke();

  ctx.strokeStyle = '#fca5a5';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(lx, ly - 5, 5, Math.PI, Math.PI * 2);
  ctx.stroke();
  ctx.fillStyle = '#ef4444';
  ctx.fillRect(lx - 7, ly - 5, 14, 11);
  ctx.fillStyle = '#090d14';
  ctx.fillRect(lx - 1.5, ly - 2, 3, 4.5);
}

function drawElevatorCabinBack(
  ctx: CanvasRenderingContext2D,
  cabinDeckY: number,
  theme: BunkerThemeDef,
  elevator?: BunkerElevatorState,
): void {
  const cx = BUNKER_SHAFT_X + (BUNKER_SHAFT_W - BUNKER_CABIN_W) * 0.5; // 40
  const cw = BUNKER_CABIN_W; // 104
  const ch = BUNKER_CABIN_H; // 128
  const topY = cabinDeckY - ch;

  // Hoist hitch crossbar on top of cabin
  ctx.fillStyle = '#334155';
  ctx.fillRect(cx + 16, topY - 10, cw - 32, 10);
  ctx.fillStyle = '#f5b942';
  ctx.fillRect(cx + cw * 0.5 - 16, topY - 12, 32, 4);

  // Warm cabin back interior wall
  const intG = ctx.createLinearGradient(cx, topY, cx, cabinDeckY);
  intG.addColorStop(0, '#2a3345');
  intG.addColorStop(0.4, '#1b2230');
  intG.addColorStop(1, '#121722');
  ctx.fillStyle = intG;
  ctx.fillRect(cx + 3, topY + 4, cw - 6, ch - 4);

  // Warm overhead interior dome light + soft alpha illumination cone (zero shadowBlur!)
  ctx.fillStyle = '#fef08a';
  ctx.fillRect(cx + 22, topY + 5, cw - 44, 4);
  ctx.fillStyle = 'rgba(253, 224, 71, 0.13)';
  ctx.beginPath();
  ctx.moveTo(cx + 20, topY + 9);
  ctx.lineTo(cx + cw - 20, topY + 9);
  ctx.lineTo(cx + cw - 4, cabinDeckY);
  ctx.lineTo(cx + 4, cabinDeckY);
  ctx.closePath();
  ctx.fill();

  // Interior brushed steel wall seams & brass handrail
  ctx.strokeStyle = 'rgba(255,255,255,0.08)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(cx + cw * 0.33, topY + 12);
  ctx.lineTo(cx + cw * 0.33, cabinDeckY);
  ctx.moveTo(cx + cw * 0.67, topY + 12);
  ctx.lineTo(cx + cw * 0.67, cabinDeckY);
  ctx.stroke();

  // Interior brass safety handrail
  ctx.fillStyle = '#d97706';
  ctx.fillRect(cx + 10, cabinDeckY - 46, cw - 20, 4);
  ctx.fillStyle = '#fde047';
  ctx.fillRect(cx + 10, cabinDeckY - 46, cw - 20, 1.5);

  // Interior floor indicator LED bar on back wall
  const floorTag = elevator
    ? elevator.targetFloor === 2
      ? 'F+2'
      : elevator.targetFloor === -1
        ? 'F-1'
        : 'F+1'
    : 'F+1';
  ctx.fillStyle = '#090d14';
  ctx.fillRect(cx + cw * 0.5 - 18, topY + 16, 36, 15);
  ctx.strokeStyle = elevator?.moving ? '#f5b942' : theme.accentColor;
  ctx.lineWidth = 1;
  ctx.strokeRect(cx + cw * 0.5 - 18, topY + 16, 36, 15);
  ctx.fillStyle = elevator?.moving ? '#fde047' : '#4ade80';
  ctx.font = '800 9.5px "Chakra Petch", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(floorTag, cx + cw * 0.5, topY + 24);

  // Solid Elevator Floor Deck Platform (BUNKER_CABIN_DECK_H = 14px below feet!)
  ctx.fillStyle = '#334155';
  ctx.fillRect(cx, cabinDeckY, cw, BUNKER_CABIN_DECK_H);
  ctx.fillStyle = '#f5b942';
  ctx.fillRect(cx, cabinDeckY, cw, 3);
  ctx.fillStyle = '#111827';
  ctx.fillRect(cx + 4, cabinDeckY + 6, cw - 8, 5);
}

function drawElevatorCabinFront(
  ctx: CanvasRenderingContext2D,
  cabinDeckY: number,
  doorOpen: number,
  theme: BunkerThemeDef,
  elevator?: BunkerElevatorState,
): void {
  const cx = BUNKER_SHAFT_X + (BUNKER_SHAFT_W - BUNKER_CABIN_W) * 0.5;
  const cw = BUNKER_CABIN_W;
  const ch = BUNKER_CABIN_H;
  const topY = cabinDeckY - ch;

  // Animated twin sliding steel cabin doors (part cleanly outward as doorOpen goes 0 -> 1)
  const closedLeafW = (cw - 8) * 0.5;
  const leafW = Math.max(0, closedLeafW * (1 - doorOpen * 0.92));

  if (leafW > 2) {
    // Semi-translucent brushed steel leaves with vertical glass vision slits so riders stay visible!
    const drawLeaf = (lx: number) => {
      ctx.fillStyle = 'rgba(42, 52, 68, 0.78)';
      ctx.fillRect(lx, topY + 6, leafW, ch - 6);
      ctx.strokeStyle = 'rgba(203,213,225,0.28)';
      ctx.lineWidth = 1;
      ctx.strokeRect(lx + 0.5, topY + 6.5, leafW - 1, ch - 7);
      // Narrow armored glass vision slit
      if (leafW > 14) {
        ctx.fillStyle = 'rgba(186, 230, 253, 0.16)';
        ctx.fillRect(lx + leafW * 0.35, topY + 18, Math.max(5, leafW * 0.3), ch * 0.44);
      }
    };
    drawLeaf(cx + 4);
    drawLeaf(cx + cw - 4 - leafW);
  }

  // Heavy Outer Steel Cabin Structural Frame (left/right posts & top header beam)
  ctx.fillStyle = '#1e293b';
  ctx.fillRect(cx, topY, cw, 6); // roof beam
  ctx.fillRect(cx, topY, 5, ch); // left steel post
  ctx.fillRect(cx + cw - 5, topY, 5, ch); // right steel post

  ctx.strokeStyle = elevator?.moving
    ? '#f5b942'
    : elevator?.playerInside
      ? '#4ade80'
      : theme.accentColor;
  ctx.lineWidth = 1.8;
  ctx.strokeRect(cx + 0.5, topY + 0.5, cw - 1, ch + BUNKER_CABIN_DECK_H - 1);
}

// ============================================================================
// PLACED OBJECTS DISPATCHER (CONTINUOUS WORLD Y)
// ============================================================================

function drawPlacedObject(
  ctx: CanvasRenderingContext2D,
  obj: BunkerPlacedObject,
  worldY: number,
  item: BunkerCatalogItem,
  state: BunkerRenderState,
  theme: BunkerThemeDef,
  propVis?: BunkerRangePropVisual,
): void {
  const { x, width: w, height: h } = obj;
  ctx.save();
  ctx.translate(x + w * 0.5, worldY + h * 0.5);
  if (obj.flipX) ctx.scale(-1, 1);
  if (obj.rotation) ctx.rotate(obj.rotation);
  ctx.translate(-w * 0.5, -h * 0.5);

  switch (item.category) {
    case 'structure':
      drawStructurePiece(ctx, item, w, h, state.time);
      break;
    case 'sculpture':
      drawDetailedSculpture(ctx, item, obj, state.time, theme.accentColor);
      break;
    case 'trophy':
      drawTrophy(ctx, item, w, h, state.time);
      break;
    case 'furniture':
      drawFurniture(ctx, item, w, h, state, propVis);
      break;
    case 'weapon_rack':
      drawWeaponRack(ctx, item, w, h, state.time);
      break;
    case 'shooting_range':
      drawShootingRangeProp(ctx, item, w, h, state.time, propVis);
      break;
    default:
      ctx.fillStyle = '#334155';
      ctx.fillRect(0, 0, w, h);
      break;
  }

  ctx.restore();
}

// ============================================================================
// 0. STRUCTURE PIECES (ALL 12 ARCHITECTURAL / TRAVERSAL ITEMS)
// ============================================================================

function drawStructurePiece(
  ctx: CanvasRenderingContext2D,
  item: BunkerCatalogItem,
  w: number,
  h: number,
  time: number,
): void {
  const primary = String(item.styleMeta?.primary ?? '#475569');
  const accent = String(item.styleMeta?.accent ?? '#f5b942');

  switch (item.id) {
    case 'struct_catwalk_short':
    case 'struct_catwalk_med':
    case 'struct_catwalk_long': {
      // Perforated industrial steel catwalk with open-web truss bracing
      ctx.fillStyle = '#1e293b';
      ctx.fillRect(0, 4, w, h - 4);
      // Perforated top steel grate deck
      ctx.fillStyle = primary;
      ctx.fillRect(0, 0, w, 7);
      ctx.fillStyle = accent;
      ctx.fillRect(0, 0, w, 2.5);
      // Perforation holes
      ctx.fillStyle = '#090d14';
      for (let gx = 8; gx < w - 8; gx += 12) {
        ctx.fillRect(gx, 3.5, 6, 2);
      }
      // Open-web zig-zag steel truss underneath
      ctx.strokeStyle = '#64748b';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      for (let tx = 4; tx < w - 16; tx += 20) {
        ctx.moveTo(tx, 7);
        ctx.lineTo(tx + 10, h - 2);
        ctx.lineTo(tx + 20, 7);
      }
      ctx.stroke();
      // Riveted steel end brackets
      ctx.fillStyle = '#334155';
      ctx.fillRect(0, 0, 7, h);
      ctx.fillRect(w - 7, 0, 7, h);
      ctx.fillStyle = '#cbd5e1';
      ctx.fillRect(2.5, h - 6, 2, 2);
      ctx.fillRect(w - 4.5, h - 6, 2, 2);
      break;
    }

    case 'struct_wood_platform': {
      // Warm timber loft deck with forged-iron corner brackets
      const woodG = ctx.createLinearGradient(0, 0, 0, 14);
      woodG.addColorStop(0, '#b45309');
      woodG.addColorStop(0.5, '#92400e');
      woodG.addColorStop(1, '#6b2f0b');
      ctx.fillStyle = woodG;
      ctx.fillRect(0, 0, w, 13);
      // Highlight bevel & wood plank seams
      ctx.fillStyle = '#f59e0b';
      ctx.globalAlpha = 0.35;
      ctx.fillRect(0, 0, w, 2.5);
      ctx.globalAlpha = 1;
      ctx.strokeStyle = 'rgba(45,18,5,0.55)';
      ctx.lineWidth = 1.2;
      for (let px = 36; px < w - 12; px += 36) {
        ctx.beginPath();
        ctx.moveTo(px, 0);
        ctx.lineTo(px, 13);
        ctx.stroke();
      }
      // Subtle grain lines
      ctx.fillStyle = 'rgba(254,243,199,0.12)';
      ctx.fillRect(10, 4, w - 20, 1.5);
      ctx.fillRect(24, 9, w - 48, 1);
      // Heavy forged-iron support brackets underneath
      ctx.fillStyle = '#1e293b';
      ctx.fillRect(6, 13, 18, h - 13);
      ctx.fillRect(w - 24, 13, 18, h - 13);
      ctx.fillRect(w * 0.5 - 8, 13, 16, h - 15);
      ctx.fillStyle = '#94a3b8';
      ctx.fillRect(12, 16, 2.5, 2.5);
      ctx.fillRect(w - 15, 16, 2.5, 2.5);
      break;
    }

    case 'struct_glass_bridge': {
      // Translucent ballistic glass walkway with glowing cyan LED edge trim
      ctx.fillStyle = 'rgba(56, 189, 248, 0.24)';
      ctx.fillRect(6, 2, w - 12, h - 4);
      // Diagonal glass light streaks
      ctx.fillStyle = 'rgba(224, 242, 254, 0.28)';
      for (let sx = 18; sx < w - 24; sx += 44) {
        ctx.beginPath();
        ctx.moveTo(sx, 2);
        ctx.lineTo(sx + 14, 2);
        ctx.lineTo(sx + 6, h - 2);
        ctx.lineTo(sx - 8, h - 2);
        ctx.closePath();
        ctx.fill();
      }
      // Cyan LED edge strips (pulsing subtly)
      const pulse = 0.72 + 0.28 * Math.sin(time * 3.5);
      ctx.fillStyle = `rgba(56,189,248,${pulse.toFixed(2)})`;
      ctx.fillRect(4, 0, w - 8, 3);
      ctx.fillStyle = 'rgba(186,230,253,0.75)';
      ctx.fillRect(4, h - 3, w - 8, 2);
      // Titanium mounting end clamps
      ctx.fillStyle = '#334155';
      ctx.fillRect(0, 0, 10, h);
      ctx.fillRect(w - 10, 0, 10, h);
      ctx.fillStyle = '#bae6fd';
      ctx.fillRect(3, 4, 4, h - 8);
      ctx.fillRect(w - 7, 4, 4, h - 8);
      break;
    }

    case 'struct_riser_block': {
      // Beveled reinforced concrete riser block (solid & climbable)
      ctx.fillStyle = '#2b3444';
      ctx.fillRect(0, 0, w, h);
      // Top walkable beveled slab edge
      ctx.fillStyle = '#475569';
      ctx.fillRect(0, 0, w, 10);
      ctx.fillStyle = accent;
      ctx.fillRect(0, 0, w, 3);
      // Recessed central architectural concrete panel
      ctx.fillStyle = '#1e2533';
      ctx.fillRect(10, 14, w - 20, h - 24);
      ctx.strokeStyle = 'rgba(255,255,255,0.1)';
      ctx.lineWidth = 1.5;
      ctx.strokeRect(10.5, 14.5, w - 21, h - 25);
      // Corner bolt plates
      ctx.fillStyle = '#64748b';
      for (const [bx, by] of [[14, 18], [w - 19, 18], [14, h - 19], [w - 19, h - 19]]) {
        ctx.fillRect(bx, by, 5, 5);
      }
      // Side wall-climb grip ridges
      ctx.fillStyle = 'rgba(245,185,66,0.45)';
      for (let gy = 18; gy < h - 14; gy += 14) {
        ctx.fillRect(1, gy, 3, 6);
        ctx.fillRect(w - 4, gy, 3, 6);
      }
      break;
    }

    case 'struct_tactical_wall': {
      // Climbable reinforced partition wall with steel caps & side grip bars
      ctx.fillStyle = primary;
      ctx.fillRect(2, 0, w - 4, h);
      ctx.fillStyle = '#1e293b';
      ctx.fillRect(7, 8, w - 14, h - 16);
      // Horizontal concrete formwork seams
      ctx.fillStyle = 'rgba(0,0,0,0.35)';
      for (let sy = 36; sy < h - 12; sy += 36) {
        ctx.fillRect(4, sy, w - 8, 2);
      }
      // Top & bottom armored steel caps
      ctx.fillStyle = '#64748b';
      ctx.fillRect(0, 0, w, 6);
      ctx.fillRect(0, h - 6, w, 6);
      ctx.fillStyle = accent;
      ctx.fillRect(0, 0, w, 2.5);
      // Tactile climbable side grip bars
      ctx.fillStyle = '#cbd5e1';
      for (let gy = 20; gy < h - 20; gy += 22) {
        ctx.fillRect(0, gy, 3.5, 10);
        ctx.fillRect(w - 3.5, gy, 3.5, 10);
      }
      break;
    }

    case 'struct_cover_crate': {
      // Exact 36px Streka crouch-peek tactical cover block with amber top rim
      ctx.fillStyle = '#334155';
      ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = '#1e293b';
      ctx.fillRect(5, 6, w - 10, h - 11);
      // Reinforced X-rib steel bracing
      ctx.strokeStyle = '#475569';
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.moveTo(6, 7);
      ctx.lineTo(w - 6, h - 6);
      ctx.moveTo(w - 6, 7);
      ctx.lineTo(6, h - 6);
      ctx.stroke();
      // Streka signature bright amber crouch-height top rim
      ctx.fillStyle = accent;
      ctx.fillRect(0, 0, w, 4);
      ctx.fillStyle = 'rgba(255,255,255,0.28)';
      ctx.fillRect(0, 0, w, 1.5);
      // Corner steel bumpers
      ctx.fillStyle = '#94a3b8';
      ctx.fillRect(0, h - 5, 6, 5);
      ctx.fillRect(w - 6, h - 5, 6, 5);
      break;
    }

    case 'struct_stairs_lr':
    case 'struct_stairs_rl': {
      const isRL = item.styleMeta?.dir === 'rl';
      ctx.save();
      if (isRL) {
        ctx.translate(w, 0);
        ctx.scale(-1, 1);
      }
      // Ascending left-to-right (bottom-left (0, h) -> top-right (w, 0))
      // Handrail balusters & diagonal steel tubular handrail
      ctx.strokeStyle = '#64748b';
      ctx.lineWidth = 2.4;
      const posts = 4;
      for (let i = 0; i <= posts; i++) {
        const u = i / posts;
        const px = 8 + u * (w - 16);
        const py = h - u * h;
        ctx.beginPath();
        ctx.moveTo(px, py);
        ctx.lineTo(px, Math.max(-24, py - 26));
        ctx.stroke();
      }
      ctx.strokeStyle = '#cbd5e1';
      ctx.lineWidth = 3.2;
      ctx.beginPath();
      ctx.moveTo(6, h - 26);
      ctx.lineTo(w - 6, -24);
      ctx.stroke();

      // Heavy angled diagonal steel stringer beam
      ctx.fillStyle = '#1e293b';
      ctx.beginPath();
      ctx.moveTo(0, h);
      ctx.lineTo(w, 0);
      ctx.lineTo(w, 16);
      ctx.lineTo(18, h);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = '#475569';
      ctx.lineWidth = 1.6;
      ctx.stroke();

      // Vertical back support column under top landing
      ctx.fillStyle = '#273244';
      ctx.fillRect(w - 8, 12, 8, h - 12);

      // Crisp individual steel treads with amber/cyan anti-slip nosing
      const steps = 8;
      const stepW = w / steps;
      const stepH = h / steps;
      for (let s = 0; s < steps; s++) {
        const sx = s * stepW;
        const sy = h - (s + 1) * stepH;
        ctx.fillStyle = primary;
        ctx.fillRect(sx, sy, stepW + 3, 6);
        ctx.fillStyle = accent;
        ctx.fillRect(sx, sy, stepW + 2, 2.2);
        ctx.fillStyle = 'rgba(0,0,0,0.4)';
        ctx.fillRect(sx, sy + 6, stepW + 2, 2);
      }
      ctx.restore();
      break;
    }

    case 'struct_ramp_lr': {
      // Low-profile sloped tactical ramp ascending left-to-right (flipX handles rl)
      // Main steel wedge body
      const rampG = ctx.createLinearGradient(0, h, w, 0);
      rampG.addColorStop(0, '#1e293b');
      rampG.addColorStop(0.6, primary);
      rampG.addColorStop(1, '#475569');
      ctx.fillStyle = rampG;
      ctx.beginPath();
      ctx.moveTo(0, h);
      ctx.lineTo(w, 0);
      ctx.lineTo(w, h);
      ctx.closePath();
      ctx.fill();

      // Internal recessed structural triangular gussets
      ctx.fillStyle = 'rgba(9,13,20,0.45)';
      ctx.beginPath();
      ctx.moveTo(46, h - 10);
      ctx.lineTo(w - 14, 24);
      ctx.lineTo(w - 14, h - 10);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = '#64748b';
      ctx.lineWidth = 1.5;
      ctx.stroke();

      // Diagonal yellow/black caution stripe fascia along bottom base
      ctx.save();
      ctx.beginPath();
      ctx.rect(14, h - 10, w - 16, 10);
      ctx.clip();
      ctx.fillStyle = '#111115';
      ctx.fillRect(14, h - 10, w - 16, 10);
      ctx.fillStyle = accent;
      for (let hx = 8; hx < w + 16; hx += 18) {
        ctx.beginPath();
        ctx.moveTo(hx, h);
        ctx.lineTo(hx + 8, h);
        ctx.lineTo(hx + 14, h - 10);
        ctx.lineTo(hx + 6, h - 10);
        ctx.closePath();
        ctx.fill();
      }
      ctx.restore();

      // High-grip steel slope surface rim
      ctx.strokeStyle = accent;
      ctx.lineWidth = 3.5;
      ctx.beginPath();
      ctx.moveTo(1, h - 1);
      ctx.lineTo(w - 1, 1);
      ctx.stroke();
      break;
    }

    case 'struct_ladder_tall': {
      // Vertical steel climb ladder with wall standoffs & welded steel rungs
      const railL = 9;
      const railR = w - 14;

      // Wall standoff mounting brackets
      ctx.fillStyle = '#334155';
      for (const my of [26, h * 0.5, h - 26]) {
        ctx.fillRect(4, my - 3, w - 8, 6);
      }

      // Twin vertical brushed steel side rails
      ctx.fillStyle = '#475569';
      ctx.fillRect(railL, 0, 5, h);
      ctx.fillRect(railR, 0, 5, h);
      ctx.fillStyle = '#cbd5e1';
      ctx.fillRect(railL + 1, 0, 1.5, h);
      ctx.fillRect(railR + 1, 0, 1.5, h);

      // Welded cylindrical steel rungs every 22px
      let idx = 0;
      for (let ry = 14; ry <= h - 12; ry += 22) {
        ctx.fillStyle = idx === 0 ? accent : '#94a3b8';
        ctx.fillRect(railL + 4, ry, railR - railL - 4, 4.5);
        ctx.fillStyle = 'rgba(255,255,255,0.45)';
        ctx.fillRect(railL + 4, ry, railR - railL - 4, 1.4);
        ctx.fillStyle = 'rgba(0,0,0,0.42)';
        ctx.fillRect(railL + 4, ry + 4.5, railR - railL - 4, 1.5);
        idx++;
      }
      break;
    }

    default: {
      ctx.fillStyle = primary;
      ctx.fillRect(0, 0, w, h);
      ctx.strokeStyle = accent;
      ctx.lineWidth = 2;
      ctx.strokeRect(1, 1, w - 2, h - 2);
      break;
    }
  }
}

// ============================================================================
// 2. EARNED RANK & ACHIEVEMENT TROPHIES (18)
// ============================================================================

function drawTrophy(
  ctx: CanvasRenderingContext2D,
  item: BunkerCatalogItem,
  w: number,
  h: number,
  t: number,
): void {
  const primary = String(item.styleMeta?.primary ?? '#f5b942');
  const accent = String(item.styleMeta?.glow ?? item.styleMeta?.accent ?? '#fef08a');
  const cx = w / 2;
  const pedH = Math.round(h * 0.34);
  const py = h - pedH;

  // Soft floor reflection glow (no shadowBlur)
  ctx.fillStyle = primary;
  ctx.globalAlpha = 0.14;
  ctx.beginPath();
  ctx.ellipse(cx, h - 2, w * 0.46, 5, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.globalAlpha = 1;

  // Tiered dark metallic pedestal
  ctx.fillStyle = '#151b26';
  ctx.fillRect(6, py + 4, w - 12, pedH - 4);
  ctx.fillStyle = '#242e40';
  ctx.fillRect(3, py, w - 6, 7);
  ctx.fillRect(2, h - 7, w - 4, 7);
  ctx.strokeStyle = primary;
  ctx.lineWidth = 1.3;
  ctx.strokeRect(7.5, py + 7.5, w - 15, pedH - 15);

  // Gold nameplate on pedestal front
  ctx.fillStyle = '#f5b942';
  ctx.fillRect(cx - w * 0.28, py + pedH * 0.42, w * 0.56, 9);
  ctx.fillStyle = '#0f172a';
  ctx.font = '700 6.5px "Chakra Petch", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const shortTag = item.id.startsWith('trophy_rank_')
    ? item.id.replace('trophy_rank_', '').toUpperCase()
    : 'EARNED';
  ctx.fillText(shortTag, cx, py + pedH * 0.42 + 4.8);

  const emblemY = py * 0.54;

  // Subtle animated glint halo behind emblem
  const haloAlpha = 0.12 + 0.06 * Math.sin(t * 3.1 + cx);
  ctx.fillStyle = primary;
  ctx.globalAlpha = haloAlpha;
  ctx.beginPath();
  ctx.arc(cx, emblemY, Math.min(w, py) * 0.42, 0, Math.PI * 2);
  ctx.fill();
  ctx.globalAlpha = 1;

  // Rank Trophies (6)
  if (item.id.startsWith('trophy_rank_')) {
    const tier = String(item.styleMeta?.tier ?? 'gold');
    ctx.fillStyle = primary;
    ctx.fillRect(cx - 5, py - 14, 10, 14);
    ctx.fillRect(cx - 12, py - 5, 24, 5);

    if (tier === 'platinum' || tier === 'diamond' || tier === 'legend') {
      ctx.fillStyle = accent;
      ctx.beginPath();
      ctx.moveTo(cx - 12, emblemY + 6);
      ctx.lineTo(cx - 32, emblemY - 12);
      ctx.lineTo(cx - 26, emblemY + 8);
      ctx.moveTo(cx + 12, emblemY + 6);
      ctx.lineTo(cx + 32, emblemY - 12);
      ctx.lineTo(cx + 26, emblemY + 8);
      ctx.fill();
    }

    ctx.fillStyle = primary;
    ctx.beginPath();
    ctx.moveTo(cx - 18, emblemY - 16);
    ctx.lineTo(cx + 18, emblemY - 16);
    ctx.quadraticCurveTo(cx + 15, emblemY + 12, cx, emblemY + 18);
    ctx.quadraticCurveTo(cx - 15, emblemY + 12, cx - 18, emblemY - 16);
    ctx.closePath();
    ctx.fill();

    ctx.strokeStyle = accent;
    ctx.lineWidth = 2.6;
    ctx.beginPath();
    ctx.arc(cx - 18, emblemY - 4, 7, Math.PI * 0.5, Math.PI * 1.5);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(cx + 18, emblemY - 4, 7, -Math.PI * 0.5, Math.PI * 0.5);
    ctx.stroke();

    ctx.fillStyle = accent;
    ctx.fillRect(cx - 12, emblemY - 14, 5, 20);
    if (tier === 'gold' || tier === 'diamond' || tier === 'legend') {
      ctx.beginPath();
      ctx.moveTo(cx - 11, emblemY - 18);
      ctx.lineTo(cx - 13, emblemY - 29);
      ctx.lineTo(cx - 4, emblemY - 22);
      ctx.lineTo(cx, emblemY - 32);
      ctx.lineTo(cx + 4, emblemY - 22);
      ctx.lineTo(cx + 13, emblemY - 29);
      ctx.lineTo(cx + 11, emblemY - 18);
      ctx.closePath();
      ctx.fill();
    }
    return;
  }

  // Achievement Trophies (12)
  ctx.fillStyle = '#334155';
  ctx.fillRect(cx - 3, py - 10, 6, 10);

  switch (item.id) {
    case 'trophy_first_blood': {
      ctx.fillStyle = accent;
      ctx.beginPath();
      ctx.moveTo(cx, emblemY - 26);
      ctx.lineTo(cx + 8, emblemY + 2);
      ctx.lineTo(cx, emblemY + 8);
      ctx.lineTo(cx - 8, emblemY + 2);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = primary;
      ctx.fillRect(cx - 14, emblemY + 2, 28, 4.5);
      ctx.fillRect(cx - 3.5, emblemY + 6, 7, 12);
      break;
    }
    case 'trophy_centurion': {
      ctx.fillStyle = primary;
      ctx.beginPath();
      ctx.moveTo(cx - 19, emblemY - 18);
      ctx.lineTo(cx + 19, emblemY - 18);
      ctx.lineTo(cx + 16, emblemY + 6);
      ctx.lineTo(cx, emblemY + 22);
      ctx.lineTo(cx - 16, emblemY + 6);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = accent;
      ctx.fillRect(cx - 3, emblemY - 14, 6, 28);
      ctx.fillRect(cx - 13, emblemY - 4, 26, 5);
      break;
    }
    case 'trophy_reaper': {
      ctx.strokeStyle = primary;
      ctx.lineWidth = 3.2;
      ctx.beginPath();
      ctx.moveTo(cx - 8, emblemY + 22);
      ctx.lineTo(cx + 10, emblemY - 22);
      ctx.stroke();
      ctx.fillStyle = accent;
      ctx.beginPath();
      ctx.moveTo(cx + 10, emblemY - 22);
      ctx.quadraticCurveTo(cx - 18, emblemY - 24, cx - 22, emblemY - 2);
      ctx.quadraticCurveTo(cx - 8, emblemY - 14, cx + 8, emblemY - 14);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = '#f8fafc';
      ctx.beginPath();
      ctx.arc(cx, emblemY + 6, 8, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#0f172a';
      ctx.fillRect(cx - 4, emblemY + 4, 2.5, 2.5);
      ctx.fillRect(cx + 1.5, emblemY + 4, 2.5, 2.5);
      break;
    }
    case 'trophy_headhunter': {
      ctx.strokeStyle = primary;
      ctx.lineWidth = 2.6;
      ctx.beginPath();
      ctx.arc(cx, emblemY, 18, 0, Math.PI * 2);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(cx - 24, emblemY);
      ctx.lineTo(cx + 24, emblemY);
      ctx.moveTo(cx, emblemY - 24);
      ctx.lineTo(cx, emblemY + 24);
      ctx.stroke();
      ctx.fillStyle = accent;
      ctx.beginPath();
      ctx.arc(cx, emblemY, 4.5, 0, Math.PI * 2);
      ctx.fill();
      break;
    }
    case 'trophy_nuke_core': {
      ctx.fillStyle = '#18181b';
      ctx.beginPath();
      ctx.arc(cx, emblemY, 20, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = accent;
      ctx.lineWidth = 2.5;
      ctx.stroke();
      ctx.fillStyle = primary;
      for (let i = 0; i < 3; i++) {
        const a = (i * Math.PI * 2) / 3 - Math.PI / 2;
        ctx.beginPath();
        ctx.moveTo(cx, emblemY);
        ctx.arc(cx, emblemY, 14, a - 0.45, a + 0.45);
        ctx.closePath();
        ctx.fill();
      }
      ctx.fillStyle = '#18181b';
      ctx.beginPath();
      ctx.arc(cx, emblemY, 4, 0, Math.PI * 2);
      ctx.fill();
      break;
    }
    case 'trophy_gungame_crown': {
      ctx.fillStyle = primary;
      ctx.beginPath();
      ctx.moveTo(cx - 20, emblemY + 14);
      ctx.lineTo(cx - 24, emblemY - 12);
      ctx.lineTo(cx - 10, emblemY);
      ctx.lineTo(cx, emblemY - 20);
      ctx.lineTo(cx + 10, emblemY);
      ctx.lineTo(cx + 24, emblemY - 12);
      ctx.lineTo(cx + 20, emblemY + 14);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = accent;
      ctx.fillRect(cx - 20, emblemY + 8, 40, 5);
      break;
    }
    case 'trophy_mirror_prism': {
      ctx.fillStyle = primary;
      ctx.beginPath();
      ctx.moveTo(cx, emblemY - 25);
      ctx.lineTo(cx - 16, emblemY);
      ctx.lineTo(cx, emblemY + 23);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = accent;
      ctx.beginPath();
      ctx.moveTo(cx, emblemY - 25);
      ctx.lineTo(cx + 16, emblemY);
      ctx.lineTo(cx, emblemY + 23);
      ctx.closePath();
      ctx.fill();
      break;
    }
    case 'trophy_ctf_banner': {
      ctx.fillStyle = '#f5b942';
      ctx.fillRect(cx - 16, emblemY - 26, 3.5, 48);
      ctx.fillStyle = primary;
      ctx.beginPath();
      ctx.moveTo(cx - 12, emblemY - 24);
      ctx.lineTo(cx + 20, emblemY - 14);
      ctx.lineTo(cx - 12, emblemY - 4);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = accent;
      ctx.beginPath();
      ctx.moveTo(cx - 12, emblemY - 4);
      ctx.lineTo(cx + 20, emblemY + 6);
      ctx.lineTo(cx - 12, emblemY + 16);
      ctx.closePath();
      ctx.fill();
      break;
    }
    case 'trophy_airdrop_chute': {
      ctx.fillStyle = primary;
      ctx.beginPath();
      ctx.arc(cx, emblemY - 4, 20, Math.PI, Math.PI * 2);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = accent;
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(cx - 18, emblemY - 4);
      ctx.lineTo(cx - 6, emblemY + 12);
      ctx.moveTo(cx + 18, emblemY - 4);
      ctx.lineTo(cx + 6, emblemY + 12);
      ctx.stroke();
      ctx.fillStyle = '#38bdf8';
      ctx.fillRect(cx - 9, emblemY + 10, 18, 12);
      break;
    }
    case 'trophy_jetpack_wings': {
      ctx.fillStyle = primary;
      ctx.beginPath();
      ctx.moveTo(cx - 5, emblemY);
      ctx.lineTo(cx - 32, emblemY - 16);
      ctx.lineTo(cx - 24, emblemY + 6);
      ctx.lineTo(cx - 5, emblemY + 10);
      ctx.moveTo(cx + 5, emblemY);
      ctx.lineTo(cx + 32, emblemY - 16);
      ctx.lineTo(cx + 24, emblemY + 6);
      ctx.lineTo(cx + 5, emblemY + 10);
      ctx.fill();
      ctx.fillStyle = '#334155';
      ctx.fillRect(cx - 8, emblemY - 10, 16, 20);
      ctx.fillStyle = accent;
      ctx.fillRect(cx - 6, emblemY + 10, 4, 9);
      ctx.fillRect(cx + 2, emblemY + 10, 4, 9);
      break;
    }
    case 'trophy_golden_vault': {
      ctx.fillStyle = primary;
      ctx.fillRect(cx - 20, emblemY - 18, 40, 36);
      ctx.strokeStyle = '#92400e';
      ctx.lineWidth = 2;
      ctx.strokeRect(cx - 20, emblemY - 18, 40, 36);
      ctx.strokeStyle = accent;
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      ctx.arc(cx, emblemY, 10, 0, Math.PI * 2);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(cx - 10, emblemY);
      ctx.lineTo(cx + 10, emblemY);
      ctx.moveTo(cx, emblemY - 10);
      ctx.lineTo(cx, emblemY + 10);
      ctx.stroke();
      break;
    }
    case 'trophy_architect_blueprint': {
      ctx.fillStyle = '#0c4a6e';
      ctx.fillRect(cx - 26, emblemY - 18, 52, 34);
      ctx.strokeStyle = accent;
      ctx.lineWidth = 2;
      ctx.strokeRect(cx - 26, emblemY - 18, 52, 34);
      ctx.strokeStyle = 'rgba(224,242,254,0.45)';
      ctx.lineWidth = 1;
      for (let gx = -18; gx <= 18; gx += 9) {
        ctx.beginPath();
        ctx.moveTo(cx + gx, emblemY - 16);
        ctx.lineTo(cx + gx, emblemY + 14);
        ctx.stroke();
      }
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 1.6;
      ctx.strokeRect(cx - 14, emblemY - 10, 28, 18);
      break;
    }
    default: {
      ctx.fillStyle = primary;
      ctx.beginPath();
      ctx.arc(cx, emblemY, 16, 0, Math.PI * 2);
      ctx.fill();
    }
  }
}

// ============================================================================
// 3. FURNITURE & INTERACTIVE PROPS (14)
// ============================================================================

function drawFurniture(
  ctx: CanvasRenderingContext2D,
  item: BunkerCatalogItem,
  w: number,
  h: number,
  state: BunkerRenderState,
  propVis?: BunkerRangePropVisual,
): void {
  const primary = String(item.styleMeta?.primary ?? '#334155');
  const accent = String(item.styleMeta?.accent ?? '#f5b942');
  const t = state.time;
  const flex = propVis?.bounceFlex ?? 0;

  switch (item.id) {
    case 'furn_tactical_bed': {
      const dip = flex * 8;
      ctx.fillStyle = '#1e293b';
      ctx.fillRect(4, 8, 8, h - 8);
      ctx.fillRect(w - 12, 22, 8, h - 22);
      ctx.fillRect(4, h - 20, w - 8, 8);
      ctx.fillStyle = primary;
      ctx.fillRect(12, 22 + dip, w - 24, 24 - dip * 0.5);
      ctx.fillStyle = '#cbd5e1';
      ctx.fillRect(16, 14 + dip, 28, 11);
      ctx.fillStyle = accent;
      ctx.fillRect(w * 0.45, 22 + dip, w * 0.42, 22 - dip * 0.5);
      break;
    }

    case 'furn_luxury_bed': {
      const dip = flex * 9;
      ctx.fillStyle = '#450a0a';
      ctx.fillRect(4, 4, 18, h - 4);
      ctx.strokeStyle = accent;
      ctx.lineWidth = 2;
      ctx.strokeRect(5, 5, 16, h - 18);
      ctx.fillStyle = '#292524';
      ctx.fillRect(4, h - 22, w - 8, 22);
      ctx.fillStyle = primary;
      ctx.fillRect(20, 24 + dip, w - 28, 32 - dip * 0.5);
      ctx.fillStyle = accent;
      ctx.fillRect(20, 24 + dip, w - 28, 5);
      ctx.fillStyle = '#fef3c7';
      ctx.fillRect(24, 12 + dip, 30, 14);
      ctx.fillRect(44, 16 + dip, 24, 10);
      break;
    }

    case 'furn_trampoline': {
      const dip = flex * 11;
      ctx.strokeStyle = '#64748b';
      ctx.lineWidth = 5;
      ctx.beginPath();
      ctx.moveTo(16, 16);
      ctx.lineTo(8, h);
      ctx.moveTo(w - 16, 16);
      ctx.lineTo(w - 8, h);
      ctx.moveTo(w * 0.5, 16);
      ctx.lineTo(w * 0.5, h);
      ctx.stroke();
      ctx.fillStyle = '#0f172a';
      ctx.beginPath();
      ctx.moveTo(6, 12);
      ctx.quadraticCurveTo(w / 2, 12 + dip * 2, w - 6, 12);
      ctx.lineTo(w - 6, 22);
      ctx.quadraticCurveTo(w / 2, 22 + dip * 2, 6, 22);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = primary;
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(8, 13);
      ctx.quadraticCurveTo(w / 2, 13 + dip * 2, w - 8, 13);
      ctx.stroke();
      const bob = Math.sin(t * 6) * 3;
      ctx.strokeStyle = 'rgba(34,211,238,0.65)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(w / 2 - 10, 4 + bob);
      ctx.lineTo(w / 2, -4 + bob);
      ctx.lineTo(w / 2 + 10, 4 + bob);
      ctx.stroke();
      break;
    }

    case 'furn_tactical_sofa': {
      ctx.fillStyle = '#64748b';
      ctx.fillRect(10, h - 10, 8, 10);
      ctx.fillRect(w - 18, h - 10, 8, 10);
      ctx.fillStyle = primary;
      ctx.fillRect(8, 10, w - 16, h - 22);
      ctx.fillStyle = '#2d3748';
      const cw = (w - 40) / 3;
      for (let i = 0; i < 3; i++) {
        ctx.fillRect(20 + i * cw + 2, 34, cw - 4, 22);
        ctx.strokeStyle = 'rgba(255,255,255,0.08)';
        ctx.strokeRect(20 + i * cw + 2, 14, cw - 4, 18);
      }
      ctx.fillStyle = '#111827';
      ctx.fillRect(2, 22, 18, h - 30);
      ctx.fillRect(w - 20, 22, 18, h - 30);
      break;
    }

    case 'furn_arcade_cabinet': {
      ctx.fillStyle = '#1e1b4b';
      ctx.fillRect(6, 0, w - 12, h);
      ctx.strokeStyle = primary;
      ctx.lineWidth = 2.5;
      ctx.strokeRect(6, 1, w - 12, h - 2);
      ctx.fillStyle = accent;
      ctx.fillRect(12, 8, w - 24, 18);
      ctx.fillStyle = '#ffffff';
      ctx.font = '700 8px "Chakra Petch", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('STREKA', w / 2, 20);
      ctx.fillStyle = '#090d16';
      ctx.fillRect(12, 32, w - 24, 42);
      const px = 18 + ((t * 40) % (w - 40));
      ctx.fillStyle = '#22d3ee';
      ctx.fillRect(px, 46, 8, 8);
      ctx.fillStyle = '#facc15';
      ctx.fillRect(w - px, 58, 6, 6);
      ctx.fillStyle = '#312e81';
      ctx.fillRect(4, 78, w - 8, 16);
      ctx.fillStyle = '#ef4444';
      ctx.beginPath();
      ctx.arc(24, 78, 4.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#22c55e';
      ctx.fillRect(44, 82, 6, 4);
      ctx.fillStyle = '#facc15';
      ctx.fillRect(54, 82, 6, 4);
      ctx.fillStyle = '#ef4444';
      ctx.fillRect(w / 2 - 10, 108, 8, 10);
      ctx.fillRect(w / 2 + 2, 108, 8, 10);
      break;
    }

    case 'furn_gaming_pc_desk': {
      ctx.fillStyle = '#1f2937';
      ctx.fillRect(8, 54, 10, h - 54);
      ctx.fillRect(w - 18, 54, 10, h - 54);
      ctx.fillStyle = primary;
      ctx.fillRect(2, 48, w - 4, 10);
      ctx.fillStyle = accent;
      ctx.fillRect(2, 56, w - 4, 2);
      const monW = 36;
      for (let m = 0; m < 3; m++) {
        const mx = 10 + m * (monW + 4);
        ctx.fillStyle = '#090d16';
        ctx.fillRect(mx, 10, monW, 28);
        ctx.strokeStyle = '#475569';
        ctx.lineWidth = 1.5;
        ctx.strokeRect(mx, 10, monW, 28);
        ctx.fillStyle = m === 1 ? '#22d3ee' : '#a855f7';
        const bh = 8 + Math.sin(t * 4 + m * 2) * 5;
        ctx.fillRect(mx + 4, 34 - bh, monW - 8, bh);
        ctx.fillStyle = '#334155';
        ctx.fillRect(mx + monW / 2 - 3, 38, 6, 10);
      }
      const tx = w - 38;
      ctx.fillStyle = '#0f172a';
      ctx.fillRect(tx, 10, 28, 38);
      ctx.strokeStyle = accent;
      ctx.strokeRect(tx, 10, 28, 38);
      const fanCol = Math.sin(t * 3) > 0 ? '#22d3ee' : '#ec4899';
      ctx.strokeStyle = fanCol;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(tx + 14, 22, 6, 0, Math.PI * 2);
      ctx.arc(tx + 14, 37, 6, 0, Math.PI * 2);
      ctx.stroke();
      break;
    }

    case 'furn_armored_safe': {
      ctx.fillStyle = primary;
      ctx.fillRect(4, 4, w - 8, h - 4);
      ctx.strokeStyle = '#64748b';
      ctx.lineWidth = 4;
      ctx.strokeRect(6, 6, w - 12, h - 10);
      ctx.fillStyle = '#1e293b';
      ctx.fillRect(16, 16, w - 32, h - 28);
      const cx = w / 2;
      const cy = h / 2 + 4;
      ctx.strokeStyle = accent;
      ctx.lineWidth = 3.5;
      ctx.beginPath();
      ctx.arc(cx, cy, 18, 0, Math.PI * 2);
      ctx.stroke();
      for (let i = 0; i < 4; i++) {
        const a = (i * Math.PI) / 4;
        ctx.beginPath();
        ctx.moveTo(cx - Math.cos(a) * 18, cy - Math.sin(a) * 18);
        ctx.lineTo(cx + Math.cos(a) * 18, cy + Math.sin(a) * 18);
        ctx.stroke();
      }
      ctx.fillStyle = '#090d14';
      ctx.fillRect(w - 34, 22, 14, 18);
      ctx.fillStyle = '#22c55e';
      ctx.fillRect(w - 31, 25, 8, 4);
      break;
    }

    case 'furn_neon_sign_streka': {
      const flick = 0.88 + 0.12 * Math.sin(t * 7.5);
      ctx.fillStyle = '#090c14';
      ctx.fillRect(0, 0, w, h);
      ctx.strokeStyle = '#22d3ee';
      ctx.lineWidth = 2.5;
      ctx.strokeRect(3, 3, w - 6, h - 6);
      ctx.strokeStyle = primary;
      ctx.lineWidth = 1.5;
      ctx.strokeRect(8, 8, w - 16, h - 16);
      ctx.globalAlpha = flick;
      ctx.font = '800 26px "Chakra Petch", sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = primary;
      ctx.fillText('STREKA', w / 2, h / 2 + 2);
      ctx.globalAlpha = 1;
      break;
    }

    case 'furn_jukebox': {
      const playing = state.jukeboxPlaying;
      ctx.fillStyle = primary;
      ctx.beginPath();
      ctx.arc(w / 2, 34, w / 2 - 4, Math.PI, Math.PI * 2);
      ctx.lineTo(w - 4, h);
      ctx.lineTo(4, h);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = playing ? '#ec4899' : accent;
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.arc(w / 2, 34, w / 2 - 7, Math.PI, Math.PI * 2);
      ctx.stroke();
      ctx.fillStyle = '#090d16';
      ctx.fillRect(14, 34, w - 28, 34);
      const speed = playing ? 11 : 2.2;
      for (let b = 0; b < 7; b++) {
        const bh = playing
          ? 6 + Math.abs(Math.sin(t * speed + b * 1.1)) * 24
          : 5 + Math.abs(Math.sin(t * speed + b)) * 6;
        ctx.fillStyle = b % 2 === 0 ? '#22d3ee' : '#f5b942';
        ctx.fillRect(18 + b * 8, 65 - bh, 5, bh);
      }
      ctx.fillStyle = '#1e293b';
      ctx.fillRect(14, 76, w - 28, h - 88);
      ctx.fillStyle = '#f5b942';
      for (let gy = 84; gy < h - 18; gy += 9) {
        ctx.fillRect(18, gy, w - 36, 2);
      }
      break;
    }

    case 'furn_light_switch': {
      const activeLight = BUNKER_LIGHTING_MAP[state.lightingPreset] ?? BUNKER_LIGHTING_MAP.tactical_warm;
      ctx.fillStyle = primary;
      ctx.fillRect(2, 2, w - 4, h - 4);
      ctx.strokeStyle = '#64748b';
      ctx.lineWidth = 2;
      ctx.strokeRect(2, 2, w - 4, h - 4);
      ctx.fillStyle = activeLight.accentColor;
      ctx.beginPath();
      ctx.arc(w / 2, 18, 6, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#090d14';
      ctx.fillRect(w / 2 - 7, 32, 14, 32);
      ctx.fillStyle = '#cbd5e1';
      ctx.fillRect(w / 2 - 11, 40, 22, 10);
      ctx.fillStyle = accent;
      ctx.fillRect(w / 2 - 9, 42, 18, 6);
      break;
    }

    case 'furn_mannequin': {
      ctx.fillStyle = '#1e293b';
      ctx.fillRect(6, h - 22, w - 12, 22);
      ctx.fillStyle = accent;
      ctx.fillRect(10, h - 24, w - 20, 3);
      ctx.fillStyle = 'rgba(245,185,66,0.09)';
      ctx.beginPath();
      ctx.moveTo(14, h - 24);
      ctx.lineTo(w - 14, h - 24);
      ctx.lineTo(w - 4, 8);
      ctx.lineTo(4, 8);
      ctx.closePath();
      ctx.fill();
      const poseIn: PoseInput = {
        x: w / 2,
        y: h - 24,
        facing: 1,
        aim: -0.08,
        crouch: false,
        roll: -1,
        rollDir: 1,
        runPhase: 0,
        speed: 0,
        grounded: true,
        vy: 0,
        wall: 0,
        ladder: false,
        holster: false,
        climbPhase: 0,
        weapon: 'ar',
        slash: -1,
        recoil: 0,
        reload: -1,
        switching: 0,
        jumpsUsed: 0,
        time: t,
        vx: 0,
      };
      const pose = computePose(poseIn);
      drawStickman(ctx, pose, { skin: state.ownerSkin ?? DEFAULT_SKIN, team: 0 });
      break;
    }

    case 'furn_vending_machine': {
      ctx.fillStyle = primary;
      ctx.fillRect(4, 2, w - 8, h - 2);
      ctx.strokeStyle = '#991b1b';
      ctx.lineWidth = 2;
      ctx.strokeRect(4, 2, w - 8, h - 2);
      ctx.fillStyle = '#0f172a';
      ctx.fillRect(10, 14, w - 34, 84);
      const canCols = ['#22d3ee', '#facc15', '#4ade80', '#f43f5e'];
      for (let row = 0; row < 4; row++) {
        ctx.fillStyle = '#334155';
        ctx.fillRect(12, 30 + row * 19, w - 38, 2);
        for (let col = 0; col < 4; col++) {
          ctx.fillStyle = canCols[(row + col) % canCols.length];
          ctx.fillRect(15 + col * 11, 20 + row * 19, 7, 10);
        }
      }
      ctx.fillStyle = '#1e293b';
      ctx.fillRect(w - 20, 26, 12, 42);
      ctx.fillStyle = '#38bdf8';
      ctx.fillRect(w - 18, 30, 8, 8);
      ctx.fillStyle = '#090d14';
      ctx.fillRect(12, h - 34, w - 24, 22);
      break;
    }

    case 'furn_weight_bench': {
      ctx.fillStyle = '#475569';
      ctx.fillRect(14, h - 32, 8, 32);
      ctx.fillRect(w - 30, h - 32, 8, 32);
      ctx.fillStyle = '#1e293b';
      ctx.fillRect(10, h - 42, w - 32, 12);
      ctx.fillStyle = '#64748b';
      ctx.fillRect(w - 34, 18, 8, h - 18);
      ctx.fillStyle = '#cbd5e1';
      ctx.fillRect(w - 58, 26, 56, 5);
      ctx.fillStyle = '#0f172a';
      ctx.fillRect(w - 56, 10, 12, 36);
      ctx.fillRect(w - 14, 10, 12, 36);
      ctx.fillStyle = accent;
      ctx.fillRect(w - 54, 16, 8, 24);
      ctx.fillRect(w - 12, 16, 8, 24);
      break;
    }

    case 'furn_holo_war_table': {
      ctx.fillStyle = '#1e293b';
      ctx.fillRect(36, h - 44, w - 72, 44);
      ctx.fillStyle = primary;
      ctx.fillRect(6, h - 54, w - 12, 16);
      ctx.strokeStyle = accent;
      ctx.lineWidth = 2;
      ctx.strokeRect(6, h - 54, w - 12, 16);
      const cx = w / 2;
      const py = h - 56;
      ctx.fillStyle = 'rgba(34,211,238,0.12)';
      ctx.beginPath();
      ctx.moveTo(24, py);
      ctx.lineTo(w - 24, py);
      ctx.lineTo(w - 10, 8);
      ctx.lineTo(10, 8);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = accent;
      ctx.lineWidth = 1.4;
      const spin = Math.sin(t * 1.4) * 14;
      ctx.strokeRect(cx - 48 + spin * 0.4, 20, 96, 22);
      ctx.beginPath();
      ctx.moveTo(cx - 48 + spin * 0.4, 31);
      ctx.lineTo(cx + 48 + spin * 0.4, 31);
      ctx.moveTo(cx + spin * 0.4, 20);
      ctx.lineTo(cx + spin * 0.4, 42);
      ctx.stroke();
      ctx.fillStyle = '#facc15';
      ctx.beginPath();
      ctx.arc(cx - 18 + spin * 0.4, 28, 3, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#ef4444';
      ctx.beginPath();
      ctx.arc(cx + 22 + spin * 0.4, 35, 3, 0, Math.PI * 2);
      ctx.fill();
      break;
    }

    default: {
      ctx.fillStyle = primary;
      ctx.fillRect(0, 0, w, h);
      ctx.strokeStyle = accent;
      ctx.strokeRect(1, 1, w - 2, h - 2);
    }
  }
}

// ============================================================================
// 4. PHYSICALLY GROUNDED ARMORY WEAPON DISPLAYS (ALL 15 WEAPONS)
// ============================================================================

function drawWeaponRack(
  ctx: CanvasRenderingContext2D,
  item: BunkerCatalogItem,
  w: number,
  h: number,
  t: number,
): void {
  const tier = String(item.styleMeta?.tier ?? 'primary');
  const accent = String(item.styleMeta?.accent ?? '#f5b942');
  const wid = item.weaponId;

  // Grounded drop shadow baseplate (zero shadowBlur!)
  ctx.fillStyle = 'rgba(0,0,0,0.44)';
  ctx.fillRect(3, 4, w - 2, h - 1);
  ctx.beginPath();
  ctx.ellipse(w * 0.5, h, w * 0.48, 3.2, 0, 0, Math.PI * 2);
  ctx.fill();

  if (tier === 'sidearm' || tier === 'melee') {
    // --- ILLUMINATED BALLISTIC GLASS ARMORY CASE ---
    // Heavy machined aluminum case body
    ctx.fillStyle = '#101622';
    ctx.fillRect(0, 0, w, h - 2);
    ctx.strokeStyle = '#475569';
    ctx.lineWidth = 2;
    ctx.strokeRect(1, 1, w - 2, h - 4);

    // Recessed velvet / matte steel interior backplate
    ctx.fillStyle = tier === 'melee' ? '#0b1824' : '#161d2b';
    ctx.fillRect(4, 5, w - 8, h - 18);

    // Subtle overhead LED illumination wash (pure alpha, zero shadowBlur)
    ctx.fillStyle = accent;
    ctx.fillRect(6, 5, w - 12, 2.5);
    ctx.globalAlpha = 0.12;
    ctx.beginPath();
    ctx.moveTo(6, 7.5);
    ctx.lineTo(w - 6, 7.5);
    ctx.lineTo(w - 4, h - 16);
    ctx.lineTo(4, h - 16);
    ctx.closePath();
    ctx.fill();
    ctx.globalAlpha = 1;

    // Angled rubberized polymer display cradles gripping the weapon
    const cradleY = h * 0.53;
    for (const cx of [w * 0.34, w * 0.66]) {
      ctx.fillStyle = '#334155';
      ctx.fillRect(cx - 2, cradleY, 4, 9);
      ctx.fillStyle = '#090d14';
      ctx.fillRect(cx - 5, cradleY - 2, 10, 4);
      ctx.fillStyle = '#64748b';
      ctx.fillRect(cx - 5, cradleY - 3, 2, 4);
      ctx.fillRect(cx + 3, cradleY - 3, 2, 4);
    }

    // Scaled crisp vector weapon seated securely inside cradles
    if (wid) {
      drawWeaponIcon(ctx, wid, w * 0.5, h * 0.43, w - 18, h - 30, 'rich', undefined, t);
    }

    // Lower interior shelf with spare mags / brass cartridges
    const shelfY = h - 19;
    ctx.fillStyle = '#1f2937';
    ctx.fillRect(4, shelfY, w - 8, 6);
    if (tier === 'melee') {
      // Whetstone & paracord lanyard accent
      ctx.fillStyle = '#38bdf8';
      ctx.fillRect(10, shelfY + 1, 14, 3.5);
      ctx.fillStyle = '#94a3b8';
      ctx.fillRect(w - 24, shelfY + 1, 14, 3.5);
    } else {
      // Spare magazines + tiny gleaming brass rounds
      ctx.fillStyle = '#334155';
      ctx.fillRect(9, shelfY - 1, 6, 6);
      ctx.fillRect(17, shelfY - 1, 6, 6);
      ctx.fillStyle = '#f59e0b';
      ctx.fillRect(10, shelfY - 2, 4, 1.8);
      ctx.fillRect(18, shelfY - 2, 4, 1.8);
      for (let b = 0; b < 4; b++) {
        ctx.fillStyle = '#fbbf24';
        ctx.fillRect(w - 26 + b * 4.5, shelfY + 1, 2.5, 4);
      }
    }

    // Front glass cover diagonal reflection highlight
    ctx.fillStyle = 'rgba(224,242,254,0.08)';
    ctx.beginPath();
    ctx.moveTo(8, 5);
    ctx.lineTo(24, 5);
    ctx.lineTo(10, h - 14);
    ctx.lineTo(4, h - 14);
    ctx.closePath();
    ctx.fill();
  } else if (tier === 'power') {
    // --- HEAVY STEEL A-FRAME ORDNANCE RACK ---
    // Reinforced dark steel backframe + angled A-frame support legs
    ctx.fillStyle = '#11151d';
    ctx.fillRect(2, 2, w - 4, h - 6);
    ctx.strokeStyle = '#475569';
    ctx.lineWidth = 2.4;
    ctx.strokeRect(2, 2, w - 4, h - 6);

    // Side structural A-frame legs & heavy bolted floor baseplate
    ctx.fillStyle = '#273244';
    ctx.fillRect(0, h - 8, w, 8);
    ctx.fillStyle = '#1e293b';
    ctx.fillRect(4, 4, 7, h - 12);
    ctx.fillRect(w - 11, 4, 7, h - 12);

    // Hazard stripe warning bar along top + crimson power-weapon LED
    ctx.save();
    ctx.beginPath();
    ctx.rect(11, 4, w - 22, 6);
    ctx.clip();
    ctx.fillStyle = '#141418';
    ctx.fillRect(11, 4, w - 22, 6);
    ctx.fillStyle = '#ef4444';
    for (let hx = 4; hx < w; hx += 14) {
      ctx.beginPath();
      ctx.moveTo(hx, 10);
      ctx.lineTo(hx + 6, 10);
      ctx.lineTo(hx + 10, 4);
      ctx.lineTo(hx + 4, 4);
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();

    // Subtle crimson LED light wash
    ctx.fillStyle = 'rgba(239,68,68,0.11)';
    ctx.fillRect(11, 10, w - 22, h - 30);

    // Heavy rubberized steel yoke cradles supporting the launcher/flamer
    const cradleY = h * 0.50;
    for (const cx of [w * 0.28, w * 0.72]) {
      ctx.fillStyle = '#475569';
      ctx.fillRect(cx - 3.5, cradleY, 7, 14);
      ctx.fillStyle = '#090d14';
      ctx.fillRect(cx - 7, cradleY - 3, 14, 5);
      ctx.fillStyle = '#ef4444';
      ctx.fillRect(cx - 7, cradleY - 4, 2.5, 5);
      ctx.fillRect(cx + 4.5, cradleY - 4, 2.5, 5);
    }

    // Crisp vector Power Weapon seated in yokes
    if (wid) {
      drawWeaponIcon(ctx, wid, w * 0.5, h * 0.42, w - 20, h - 34, 'rich', undefined, t);
    }

    // Ordnance munitions stowed underneath on lower steel tray!
    const trayY = h - 22;
    ctx.fillStyle = '#1e293b';
    ctx.fillRect(10, trayY + 6, w - 20, 4);
    if (wid === 'gl') {
      // 40mm golden grenades lined up
      for (let g = 0; g < 5; g++) {
        const gx = 20 + g * 12;
        ctx.fillStyle = '#475569';
        ctx.fillRect(gx, trayY + 1, 7, 6);
        ctx.fillStyle = '#facc15';
        ctx.beginPath();
        ctx.arc(gx + 3.5, trayY + 1, 3.5, Math.PI, Math.PI * 2);
        ctx.fill();
      }
    } else if (wid === 'flamer') {
      // Spare pressurized red/yellow fuel tank canister
      ctx.fillStyle = '#dc2626';
      ctx.beginPath();
      ctx.roundRect(18, trayY - 1, 36, 9, 3);
      ctx.fill();
      ctx.fillStyle = '#facc15';
      ctx.fillRect(25, trayY - 1, 5, 9);
      ctx.fillRect(42, trayY - 1, 5, 9);
    } else {
      // Spare olive RPG warhead rocket tube
      ctx.fillStyle = '#4d5d3b';
      ctx.fillRect(18, trayY + 1, 46, 5);
      ctx.fillStyle = '#65754e';
      ctx.beginPath();
      ctx.moveTo(64, trayY);
      ctx.lineTo(74, trayY + 3.5);
      ctx.lineTo(64, trayY + 7);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = '#f59e0b';
      ctx.fillRect(63, trayY + 0.5, 2.5, 6);
    }
  } else {
    // --- PRIMARY RIFLE HEAVY STEEL PEGBOARD ARMORY RACK ---
    // Chamfered steel pegboard chassis
    ctx.fillStyle = '#121824';
    ctx.fillRect(0, 0, w, h - 2);
    ctx.strokeStyle = '#3b485e';
    ctx.lineWidth = 2;
    ctx.strokeRect(1, 1, w - 2, h - 4);

    // Corner wall-mounting hex bolts
    ctx.fillStyle = '#64748b';
    for (const [bx, by] of [[4, 4], [w - 7, 4], [4, h - 18], [w - 7, h - 18]]) {
      ctx.fillRect(bx, by, 3, 3);
    }

    // Precision perforated pegboard matrix
    ctx.fillStyle = 'rgba(148,163,184,0.17)';
    for (let gx = 10; gx < w - 8; gx += 10) {
      for (let gy = 13; gy < h - 22; gy += 10) {
        ctx.fillRect(gx, gy, 2, 2);
      }
    }

    // Top amber/gold LED strip + subtle downward light wash
    ctx.fillStyle = accent;
    ctx.fillRect(8, 3.5, w - 16, 2.6);
    ctx.globalAlpha = 0.09;
    ctx.fillRect(6, 6, w - 12, h - 26);
    ctx.globalAlpha = 1;

    // Dual cushioned rubberized U-cradle wall hooks
    const cradleY = h * 0.50;
    for (const cx of [w * 0.27, w * 0.72]) {
      ctx.fillStyle = '#475569';
      ctx.fillRect(cx - 2.5, cradleY, 5, 11);
      ctx.fillStyle = '#090d14';
      ctx.fillRect(cx - 6, cradleY - 2, 12, 4);
      ctx.fillStyle = accent;
      ctx.fillRect(cx - 6, cradleY - 3, 2, 4);
      ctx.fillRect(cx + 4, cradleY - 3, 2, 4);
    }

    // Crisp scaled vector Primary Weapon mounted cleanly on cradles
    if (wid) {
      drawWeaponIcon(ctx, wid, w * 0.5, h * 0.43, w - 18, h - 30, 'rich', undefined, t);
    }

    // Grounded lower steel ammo shelf with ammo box & spare magazines!
    const shelfY = h - 20;
    ctx.fillStyle = '#253042';
    ctx.fillRect(4, shelfY + 5, w - 8, 4);
    // Olive military ammo box on left
    ctx.fillStyle = '#3f6212';
    ctx.fillRect(9, shelfY - 2, 22, 8);
    ctx.fillStyle = '#facc15';
    ctx.fillRect(13, shelfY + 1, 14, 2);
    // Stacked spare magazines on right
    for (let m = 0; m < 3; m++) {
      ctx.fillStyle = '#1e293b';
      ctx.fillRect(w - 34 + m * 8, shelfY - 3, 5.5, 9);
      ctx.fillStyle = '#f5b942';
      ctx.fillRect(w - 33 + m * 8, shelfY - 4, 3.5, 1.8);
    }
  }

  // Engraved metallic bottom weapon nameplate bar
  ctx.fillStyle = 'rgba(7,10,16,0.92)';
  ctx.fillRect(3, h - 13, w - 6, 11);
  ctx.fillStyle = accent;
  ctx.fillRect(3, h - 13, 3, 11);
  ctx.font = '700 7.5px "Chakra Petch", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#f1f5f9';
  const shortName = wid ? WEAPONS[wid].name.toUpperCase() : item.name.toUpperCase();
  ctx.fillText(shortName.slice(0, 18), w * 0.5 + 1, h - 7.5);
}

// ============================================================================
// 5. SHOOTING-RANGE KIT (9 — WITH 2D SIDE-VIEW VERTICAL SCORING BANDS!)
// ============================================================================

/**
 * Draws a 3/4-angled 2D side-view tactical target board with unmistakably visible
 * glowing vertical scoring bands matching exact horizontal-shot Y ratios:
 * - Headshot Gold Star:  0.06..0.24
 * - Amber Inner Ring:    0.24..0.38 & 0.54..0.68
 * - Red Bullseye Core:   0.38..0.54
 * - White Outer Edge:    0.00..0.06 & 0.68..1.00
 */
function drawSideViewTargetBoard(
  ctx: CanvasRenderingContext2D,
  bx: number,
  topY: number,
  bw: number,
  bh: number,
  fullTargetH: number,
  propVis?: BunkerRangePropVisual,
): void {
  const flash = propVis ? propVis.hitFlash : 0;
  const zoneFlash = propVis ? (propVis.lastHitZoneFlash ?? propVis.hitFlash) : 0;
  const hitZone = propVis?.lastHitZone;

  // Map exact normalized Y (0..1 of full target height) into board Y space
  const yAt = (u: number) => clamp(u * fullTargetH, topY, topY + bh);

  const zOuterTop0 = topY;
  const zHead0 = yAt(0.06);
  const zHead1 = yAt(0.24);
  const zInnerTop1 = yAt(0.38);
  const zBull1 = yAt(0.54);
  const zInnerBot1 = yAt(0.68);
  const zBottom = topY + bh;

  // 3/4 side-view angled backing panel (gives depth so target faces player!)
  ctx.fillStyle = '#1e293b';
  ctx.fillRect(bx + 6, topY, bw - 6, bh);
  ctx.fillStyle = flash > 0.05 ? '#f8fafc' : '#cbd5e1';
  ctx.fillRect(bx + 10, topY + 2, bw - 14, bh - 4);

  // Subtle silhouette torso & head markings on angled face
  ctx.fillStyle = '#1e293b';
  ctx.beginPath();
  ctx.arc(bx + bw * 0.62, (zHead0 + zHead1) * 0.5, Math.min(9, bw * 0.2), 0, Math.PI * 2);
  ctx.fill();
  ctx.fillRect(bx + bw * 0.36, zHead1 + 4, bw * 0.52, zInnerBot1 - zHead1 - 2);

  // Mini bullseye visual cue on the angled silhouette chest
  const chestCx = bx + bw * 0.62;
  const chestCy = (zInnerTop1 + zBull1) * 0.5;
  ctx.fillStyle = '#ef4444';
  ctx.beginPath();
  ctx.ellipse(chestCx, chestCy, 7, 11, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#facc15';
  ctx.beginPath();
  ctx.ellipse(chestCx, chestCy, 3, 5, 0, 0, Math.PI * 2);
  ctx.fill();

  // --- GLOWING VERTICAL SIDE-VIEW SCORING BANDS (100% readable from the side!) ---
  const stripX = bx;
  const stripW = 12;

  const drawBand = (
    y0: number,
    y1: number,
    baseColor: string,
    glowColor: string,
    zone: BunkerRangeZone,
  ) => {
    const segH = Math.max(1, y1 - y0);
    const active = hitZone === zone && zoneFlash > 0.02;
    ctx.fillStyle = active ? '#ffffff' : baseColor;
    ctx.fillRect(stripX, y0, stripW, segH);

    // Subtle glowing forward aura rim along the impact edge (zero shadowBlur!)
    ctx.fillStyle = glowColor;
    ctx.globalAlpha = active ? 0.85 : 0.24;
    ctx.fillRect(stripX - (active ? 6 : 3), y0, active ? 6 : 3, segH);
    ctx.globalAlpha = 1;

    // Crisp horizontal band divider tick
    ctx.fillStyle = 'rgba(9,13,20,0.65)';
    ctx.fillRect(stripX, y0, stripW, 1);
  };

  // Outer White top & bottom
  drawBand(zOuterTop0, zHead0, '#e2e8f0', '#ffffff', 'outer');
  drawBand(zInnerBot1, zBottom, '#e2e8f0', '#ffffff', 'outer');

  // Amber Inner Rings (upper & lower chest)
  drawBand(zHead1, zInnerTop1, '#f59e0b', '#fbbf24', 'inner');
  drawBand(zBull1, zInnerBot1, '#f59e0b', '#fbbf24', 'inner');

  // GOLD HEADSHOT STAR BAND (0.06..0.24)
  drawBand(zHead0, zHead1, '#facc15', '#fde047', 'headshot');
  // Crisp tiny 5-point gold star marker on headshot band
  const starY = (zHead0 + zHead1) * 0.5;
  ctx.fillStyle = '#0f172a';
  ctx.beginPath();
  ctx.arc(stripX + stripW * 0.5, starY, 3.8, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#fef08a';
  ctx.beginPath();
  for (let i = 0; i < 5; i++) {
    const a1 = -Math.PI / 2 + (i * Math.PI * 2) / 5;
    const a2 = a1 + Math.PI / 5;
    const rOut = 3.2;
    const rIn = 1.4;
    if (i === 0) ctx.moveTo(stripX + stripW * 0.5 + Math.cos(a1) * rOut, starY + Math.sin(a1) * rOut);
    else ctx.lineTo(stripX + stripW * 0.5 + Math.cos(a1) * rOut, starY + Math.sin(a1) * rOut);
    ctx.lineTo(stripX + stripW * 0.5 + Math.cos(a2) * rIn, starY + Math.sin(a2) * rIn);
  }
  ctx.closePath();
  ctx.fill();

  // BRIGHT RED BULLSEYE CORE BAND (0.38..0.54)
  drawBand(zInnerTop1, zBull1, '#ef4444', '#f87171', 'bullseye');
  // Center bullseye white/gold dot
  const bullY = (zInnerTop1 + zBull1) * 0.5;
  ctx.fillStyle = '#fef08a';
  ctx.beginPath();
  ctx.arc(stripX + stripW * 0.5, bullY, 3.2, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#dc2626';
  ctx.beginPath();
  ctx.arc(stripX + stripW * 0.5, bullY, 1.4, 0, Math.PI * 2);
  ctx.fill();

  // Outer steel board border
  ctx.strokeStyle = '#0f172a';
  ctx.lineWidth = 1.6;
  ctx.strokeRect(bx + 0.5, topY + 0.5, bw - 1, bh - 1);
}

function drawShootingRangeProp(
  ctx: CanvasRenderingContext2D,
  item: BunkerCatalogItem,
  w: number,
  h: number,
  t: number,
  propVis?: BunkerRangePropVisual,
): void {
  const flash = propVis ? propVis.hitFlash : 0;
  const wobble = propVis ? propVis.wobbleAngle : 0;
  const cx = w / 2;

  switch (item.id) {
    case 'range_target_static': {
      // Heavy steel base plate & support post
      ctx.fillStyle = '#1e293b';
      ctx.fillRect(6, h - 10, w - 12, 10);
      ctx.fillStyle = '#475569';
      ctx.fillRect(cx - 5, h - 22, 10, 14);
      ctx.fillStyle = '#f59e0b';
      ctx.fillRect(10, h - 10, w - 20, 2.5);

      // Side-view tactical target board pivoting on spring base
      ctx.save();
      ctx.translate(cx, h - 16);
      ctx.rotate(wobble);
      const boardW = w - 16;
      const boardH = h - 20;
      // Draw board in local coordinates where top of item is y = -(h - 16)
      ctx.translate(-cx, -(h - 16));
      drawSideViewTargetBoard(ctx, (w - boardW) * 0.5, 4, boardW, boardH, h, propVis);
      ctx.restore();
      break;
    }

    case 'range_target_moving': {
      // Horizontal motorized steel track rail
      ctx.fillStyle = '#1e293b';
      ctx.fillRect(0, h - 14, w, 14);
      ctx.fillStyle = '#475569';
      ctx.fillRect(4, h - 10, w - 8, 4);
      ctx.fillStyle = '#f59e0b';
      ctx.fillRect(0, h - 22, 8, 22);
      ctx.fillRect(w - 8, h - 22, 8, 22);

      // Live sliding carriage at movingOffsetX
      const offX = propVis ? propVis.movingOffsetX : (w - 56) * 0.5;
      const carCx = 28 + offX;
      ctx.save();
      ctx.translate(carCx, h - 14);
      ctx.rotate(wobble);
      // Motorized trolley base
      ctx.fillStyle = '#38bdf8';
      ctx.fillRect(-16, -8, 32, 8);
      ctx.fillStyle = '#0f172a';
      ctx.fillRect(-12, -6, 24, 4);
      // Side-view scoring target mounted directly onto trolley
      const boardW = 40;
      const boardH = h - 24;
      ctx.translate(-carCx, -(h - 14));
      drawSideViewTargetBoard(ctx, carCx - boardW * 0.5, 4, boardW, boardH, h, propVis);
      ctx.restore();
      break;
    }

    case 'range_dps_dummy': {
      ctx.fillStyle = '#1e293b';
      ctx.fillRect(8, h - 12, w - 16, 12);
      ctx.fillStyle = '#f59e0b';
      ctx.fillRect(14, h - 15, w - 28, 3);
      ctx.save();
      ctx.translate(cx, h - 14);
      ctx.rotate(wobble);
      ctx.strokeStyle = '#94a3b8';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(-6, -8);
      ctx.lineTo(6, -15);
      ctx.lineTo(0, -22);
      ctx.stroke();

      const bodyCol = flash > 0 ? '#ffffff' : '#fbbf24';
      const darkCol = flash > 0 ? '#fecaca' : '#1e293b';
      ctx.strokeStyle = darkCol;
      ctx.lineWidth = 6;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(-10, -22);
      ctx.lineTo(-5, -48);
      ctx.lineTo(5, -48);
      ctx.lineTo(10, -22);
      ctx.stroke();
      ctx.fillStyle = bodyCol;
      ctx.fillRect(-15, -86, 30, 40);
      ctx.strokeStyle = '#0f172a';
      ctx.lineWidth = 2;
      ctx.strokeRect(-15, -86, 30, 40);
      ctx.fillStyle = '#0f172a';
      ctx.fillRect(-15, -72, 30, 6);
      ctx.fillStyle = '#22d3ee';
      ctx.beginPath();
      ctx.arc(0, -69, 6, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = darkCol;
      ctx.lineWidth = 5;
      ctx.beginPath();
      ctx.moveTo(-16, -82);
      ctx.lineTo(-26, -54);
      ctx.moveTo(16, -82);
      ctx.lineTo(26, -54);
      ctx.stroke();
      ctx.fillStyle = bodyCol;
      ctx.beginPath();
      ctx.arc(0, -101, 13, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#0f172a';
      ctx.beginPath();
      ctx.moveTo(0, -101);
      ctx.arc(0, -101, 13, 0, Math.PI / 2);
      ctx.moveTo(0, -101);
      ctx.arc(0, -101, 13, Math.PI, Math.PI * 1.5);
      ctx.fill();
      ctx.strokeStyle = '#0f172a';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(0, -101, 13, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
      break;
    }

    case 'range_sandbag_barrier': {
      const rows = [
        { y: h - 20, count: 3, inset: 2 },
        { y: h - 38, count: 3, inset: 6 },
        { y: h - 56, count: 2, inset: 16 },
      ];
      for (const row of rows) {
        const bw = (w - row.inset * 2) / row.count;
        for (let i = 0; i < row.count; i++) {
          const bx = row.inset + i * bw;
          ctx.fillStyle = (i + row.y) % 2 === 0 ? '#a89f81' : '#958b6f';
          ctx.beginPath();
          ctx.roundRect(bx + 1, row.y, bw - 2, 20, 8);
          ctx.fill();
          ctx.strokeStyle = '#57534e';
          ctx.lineWidth = 1.6;
          ctx.stroke();
        }
      }
      break;
    }

    case 'range_cqb_wall': {
      ctx.fillStyle = '#78350f';
      ctx.fillRect(4, 0, w - 8, h);
      ctx.fillStyle = '#92400e';
      ctx.fillRect(8, 4, w - 16, h - 8);
      ctx.fillStyle = 'rgba(0,0,0,0.45)';
      ctx.fillRect(10, 42, w - 20, 42);
      ctx.strokeStyle = '#d97706';
      ctx.lineWidth = 2;
      ctx.strokeRect(10, 42, w - 20, 42);
      ctx.fillStyle = '#451a03';
      ctx.fillRect(0, h - 10, w, 10);
      break;
    }

    case 'range_explosive_barrel': {
      if (propVis?.detonated) {
        ctx.fillStyle = 'rgba(15,23,42,0.75)';
        ctx.beginPath();
        ctx.ellipse(cx, h - 6, w * 0.44, 6, 0, 0, Math.PI * 2);
        ctx.fill();
        const prog = clamp(propVis.respawnProgress, 0, 1);
        ctx.strokeStyle = 'rgba(148,163,184,0.28)';
        ctx.lineWidth = 4;
        ctx.beginPath();
        ctx.arc(cx, h - 42, 18, 0, Math.PI * 2);
        ctx.stroke();
        ctx.strokeStyle = '#facc15';
        ctx.lineWidth = 4;
        ctx.beginPath();
        ctx.arc(cx, h - 42, 18, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * prog);
        ctx.stroke();
        ctx.font = '700 8.5px "Chakra Petch", sans-serif';
        ctx.textAlign = 'center';
        ctx.fillStyle = '#fde047';
        ctx.fillText('RESPAWN', cx, h - 14);
        break;
      }
      ctx.fillStyle = flash > 0 ? '#ffffff' : '#dc2626';
      ctx.beginPath();
      ctx.roundRect(6, 4, w - 12, h - 4, 6);
      ctx.fill();
      ctx.fillStyle = '#991b1b';
      ctx.fillRect(4, 18, w - 8, 6);
      ctx.fillRect(4, h - 24, w - 8, 6);
      ctx.fillStyle = '#facc15';
      ctx.fillRect(6, h * 0.42, w - 12, 18);
      ctx.fillStyle = '#18181b';
      ctx.beginPath();
      ctx.moveTo(cx, h * 0.44);
      ctx.lineTo(cx + 7, h * 0.58);
      ctx.lineTo(cx - 7, h * 0.58);
      ctx.closePath();
      ctx.fill();
      break;
    }

    case 'range_steel_popper': {
      ctx.fillStyle = '#334155';
      ctx.fillRect(4, h - 12, w - 8, 12);
      const tilt = propVis ? propVis.knockAngle : 0;
      ctx.save();
      ctx.translate(cx, h - 10);
      ctx.rotate(tilt);
      ctx.fillStyle = flash > 0 ? '#ffffff' : propVis?.knockedDown ? '#64748b' : '#cbd5e1';
      ctx.beginPath();
      ctx.moveTo(-12, 0);
      ctx.lineTo(-16, -56);
      ctx.lineTo(-8, -68);
      ctx.arc(0, -82, 12, Math.PI * 0.75, Math.PI * 2.25);
      ctx.lineTo(8, -68);
      ctx.lineTo(16, -56);
      ctx.lineTo(12, 0);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = '#1e293b';
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.fillStyle = '#f5b942';
      ctx.beginPath();
      ctx.arc(0, -82, 6, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      if (propVis?.knockedDown) {
        ctx.fillStyle = 'rgba(15,23,42,0.8)';
        ctx.fillRect(6, h - 22, w - 12, 5);
        ctx.fillStyle = '#f5b942';
        ctx.fillRect(6, h - 22, (w - 12) * clamp(propVis.resetProgress, 0, 1), 5);
      }
      break;
    }

    case 'range_ballistic_shield': {
      ctx.fillStyle = '#334155';
      ctx.fillRect(0, h - 14, w, 14);
      ctx.fillRect(2, 4, 6, h - 18);
      ctx.fillRect(w - 8, 4, 6, h - 18);
      ctx.fillRect(2, 4, w - 4, 6);
      ctx.fillStyle = 'rgba(56,189,248,0.22)';
      ctx.fillRect(8, 10, w - 16, h - 24);
      ctx.fillStyle = 'rgba(224,242,254,0.22)';
      ctx.beginPath();
      ctx.moveTo(8, 36);
      ctx.lineTo(w - 8, 18);
      ctx.lineTo(w - 8, 32);
      ctx.lineTo(8, 50);
      ctx.closePath();
      ctx.fill();
      break;
    }

    case 'range_ammo_crate': {
      ctx.fillStyle = '#3f6212';
      ctx.fillRect(4, 8, w - 8, h - 8);
      ctx.fillStyle = '#4d7c0f';
      ctx.fillRect(2, 4, w - 4, 14);
      ctx.strokeStyle = '#1a2e05';
      ctx.lineWidth = 2;
      ctx.strokeRect(4, 8, w - 8, h - 8);
      ctx.fillStyle = '#facc15';
      ctx.fillRect(14, 28, w - 28, 4);
      ctx.fillRect(16, 12, 8, 10);
      ctx.fillRect(w - 24, 12, 8, 10);
      ctx.font = '700 10px "Chakra Petch", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('AMMO', w / 2, h - 14);
      break;
    }

    default: {
      ctx.fillStyle = '#475569';
      ctx.fillRect(0, 0, w, h);
    }
  }
  void t;
}

// ============================================================================
// STICKMEN, SPARRING AURA, REAL PROJECTILES & COMBAT FX
// ============================================================================

function drawBunkerCharacter(
  ctx: CanvasRenderingContext2D,
  ch: BunkerRenderCharacter,
  time: number,
): void {
  const s = ch.stickman;

  if (ch.sparring) {
    const pulse = 0.5 + 0.5 * Math.sin(time * 7.5);
    ctx.save();
    ctx.strokeStyle = `rgba(239,68,68,${(0.45 + pulse * 0.35).toFixed(2)})`;
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.ellipse(s.x, s.y - 1, 18 + pulse * 3, 5, 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.fillStyle = 'rgba(239,68,68,0.12)';
    ctx.fill();
    ctx.restore();
  }

  const pose = computePose(s.poseInput());
  drawStickman(ctx, pose, {
    skin: s.skin,
    team: 0,
    flash: s.flash > 0 ? clamp(s.flash / 0.25, 0, 1) : 0,
    backSim: s.backSim,
  });

  drawNameTag(ctx, s, false, ch.isLocal, ch.sparring && !ch.isLocal);

  const h = s.head();
  const topY = h ? h.y - 32 : s.y - 56;
  if (ch.sparring) {
    ctx.save();
    ctx.font = '700 8.5px "Chakra Petch", sans-serif';
    ctx.textAlign = 'center';
    ctx.fillStyle = '#fca5a5';
    ctx.fillText('⚔ SPAR', s.x, ch.isLocal ? topY + 6 : topY - 4);
    ctx.restore();
  }
}

function drawCombatFx(ctx: CanvasRenderingContext2D, state: BunkerRenderState): void {
  // 1. Expanding Smoke Puffs (RPG exhaust / GL detonation / fire smoke — zero shadowBlur)
  if (state.smokePuffs && state.smokePuffs.length > 0) {
    ctx.save();
    for (const sm of state.smokePuffs) {
      const u = clamp(sm.life / Math.max(0.001, sm.maxLife), 0, 1);
      ctx.globalAlpha = u * 0.45;
      ctx.fillStyle = sm.color;
      ctx.beginPath();
      ctx.arc(sm.x, sm.y, sm.r * (1.45 - u * 0.55), 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  // 2. Spinning Brass Shell Casings
  if (state.shellCasings && state.shellCasings.length > 0) {
    ctx.save();
    for (const c of state.shellCasings) {
      const a = clamp(c.life * 2.5, 0, 1);
      ctx.save();
      ctx.translate(c.x, c.y);
      ctx.rotate(c.rot);
      ctx.globalAlpha = a;
      ctx.fillStyle = c.color || '#f5b942';
      ctx.fillRect(-2.6, -1.2, 5.2, 2.4);
      ctx.fillStyle = '#fef9c3';
      ctx.fillRect(-2.0, -1.2, 3.6, 0.9);
      ctx.restore();
    }
    ctx.restore();
  }

  // 3. Blast Rings (explosive barrel / GL / RPG)
  for (const br of state.blastRings) {
    const u = 1 - br.life / Math.max(0.001, br.maxLife);
    const r = br.maxR * (0.2 + 0.8 * u);
    ctx.save();
    ctx.globalAlpha = clamp(1 - u, 0, 1) * 0.72;
    ctx.strokeStyle = br.color;
    ctx.lineWidth = Math.max(1.5, 8 * (1 - u));
    ctx.beginPath();
    ctx.arc(br.x, br.y, r, 0, Math.PI * 2);
    ctx.stroke();
    ctx.fillStyle = br.color;
    ctx.globalAlpha = clamp(1 - u, 0, 1) * 0.18;
    ctx.fill();
    ctx.restore();
  }

  // 4. Bullet Tracers
  ctx.save();
  ctx.lineCap = 'round';
  for (const tr of state.tracers) {
    const a = clamp(tr.life / Math.max(0.001, tr.maxLife), 0, 1);
    ctx.globalAlpha = a;
    ctx.strokeStyle = tr.color;
    ctx.lineWidth = tr.width;
    ctx.beginPath();
    ctx.moveTo(tr.x0, tr.y0);
    ctx.lineTo(tr.x1, tr.y1);
    ctx.stroke();
  }
  ctx.restore();

  // 5. Real Match Projectiles (GL 40mm grenades, RPG rockets, Flamer stream puffs, live rounds)
  if (state.projectiles && state.projectiles.length > 0) {
    drawProjectiles(ctx, state.projectiles);
  }

  // 6. Muzzle Flashes
  for (const mf of state.muzzleFlashes) {
    const a = clamp(mf.life / Math.max(0.001, mf.maxLife), 0, 1);
    ctx.save();
    ctx.translate(mf.x, mf.y);
    ctx.rotate(mf.angle);
    ctx.globalAlpha = a;
    ctx.fillStyle = mf.color;
    ctx.beginPath();
    ctx.moveTo(0, -mf.size * 0.4);
    ctx.lineTo(mf.size * 1.6, 0);
    ctx.lineTo(0, mf.size * 0.4);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(mf.size * 0.3, 0, mf.size * 0.25, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  // 7. Sparks
  ctx.save();
  for (const sp of state.sparks) {
    const a = clamp(sp.life / Math.max(0.001, sp.maxLife), 0, 1);
    ctx.globalAlpha = a;
    ctx.fillStyle = sp.color;
    ctx.fillRect(sp.x - sp.size * 0.5, sp.y - sp.size * 0.5, sp.size, sp.size);
  }
  ctx.restore();

  // 8. Floating Damage Numbers
  ctx.save();
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (const fn of state.floatingNumbers) {
    const a = clamp(fn.life / Math.max(0.001, fn.maxLife), 0, 1);
    ctx.globalAlpha = a;
    ctx.font = fn.big
      ? '800 16px "Chakra Petch", sans-serif'
      : '700 12.5px "Chakra Petch", sans-serif';
    ctx.lineWidth = 3;
    ctx.strokeStyle = 'rgba(7,10,16,0.9)';
    ctx.strokeText(fn.text, fn.x, fn.y);
    ctx.fillStyle = fn.color;
    ctx.fillText(fn.text, fn.x, fn.y);
  }
  ctx.restore();
}

function drawProjectiles(
  ctx: CanvasRenderingContext2D,
  projectiles: readonly BunkerProjectileVisual[],
): void {
  for (const p of projectiles) {
    if (p.weaponId === 'gl') {
      // Tumbling 40mm Grenade Launcher round with golden ogive warhead & blinking fuse LED
      const rot = p.age * 14 + p.bounces * 1.8;
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(rot);
      // Olive cylindrical 40mm body
      ctx.fillStyle = '#3f6212';
      ctx.fillRect(-5.5, -3.5, 7, 7);
      // Brass driving band
      ctx.fillStyle = '#d97706';
      ctx.fillRect(-2, -3.8, 2.4, 7.6);
      // Golden rounded nose warhead
      ctx.fillStyle = '#facc15';
      ctx.beginPath();
      ctx.arc(1.5, 0, 3.6, -Math.PI * 0.5, Math.PI * 0.5);
      ctx.fill();
      // Armed blinking crimson fuse pip
      if (Math.sin(p.age * 28) > 0) {
        ctx.fillStyle = '#ef4444';
        ctx.beginPath();
        ctx.arc(4.2, 0, 1.8, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    } else if (p.weaponId === 'rpg') {
      // Directional RPG-7 warhead rocket with multi-layer glowing thruster plume
      const ang = Math.atan2(p.vy, p.vx);
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(ang);

      // Multi-layer thruster flame cone (zero shadowBlur)
      const flicker = 0.8 + 0.35 * Math.sin(p.age * 60);
      ctx.fillStyle = 'rgba(239,68,68,0.65)';
      ctx.beginPath();
      ctx.moveTo(-10, -4.5);
      ctx.lineTo(-26 * flicker, 0);
      ctx.lineTo(-10, 4.5);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = '#f97316';
      ctx.beginPath();
      ctx.moveTo(-9, -3.2);
      ctx.lineTo(-19 * flicker, 0);
      ctx.lineTo(-9, 3.2);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = '#fef08a';
      ctx.beginPath();
      ctx.moveTo(-9, -1.6);
      ctx.lineTo(-14 * flicker, 0);
      ctx.lineTo(-9, 1.6);
      ctx.closePath();
      ctx.fill();

      // Tail stabilizer fins
      ctx.fillStyle = '#334155';
      ctx.fillRect(-11, -5, 5, 10);
      // Rocket tube body
      ctx.fillStyle = '#47553b';
      ctx.fillRect(-10, -2.5, 15, 5);
      // Olive/gold shaped-charge warhead cone
      ctx.fillStyle = '#65754e';
      ctx.beginPath();
      ctx.moveTo(4, -3.5);
      ctx.lineTo(10, -5);
      ctx.lineTo(16, 0);
      ctx.lineTo(10, 5);
      ctx.lineTo(4, 3.5);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = '#f59e0b';
      ctx.fillRect(8.5, -4, 2, 8);
      ctx.restore();
    } else if (p.weaponId === 'flamer') {
      // Rising layered fire stream puff (hot white/gold -> orange -> deep crimson)
      const u = clamp(p.age / 0.48, 0, 1);
      const r = 7 + u * 16;
      ctx.save();
      ctx.globalAlpha = (1 - u * 0.72) * 0.78;
      ctx.fillStyle = '#dc2626';
      ctx.beginPath();
      ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#f97316';
      ctx.beginPath();
      ctx.arc(p.x, p.y, r * 0.72, 0, Math.PI * 2);
      ctx.fill();
      if (u < 0.72) {
        ctx.fillStyle = '#fde047';
        ctx.beginPath();
        ctx.arc(p.x, p.y, r * 0.44, 0, Math.PI * 2);
        ctx.fill();
      }
      if (u < 0.35) {
        ctx.fillStyle = '#ffffff';
        ctx.beginPath();
        ctx.arc(p.x, p.y, r * 0.22, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    } else {
      // Crisp high-velocity firearm projectile streak
      ctx.save();
      ctx.strokeStyle = p.weaponId === 'sniper' || p.weaponId === 'dmr' ? '#fef08a' : '#f5b942';
      ctx.lineWidth = p.weaponId === 'sniper' ? 2.6 : 1.8;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(p.px, p.py);
      ctx.lineTo(p.x, p.y);
      ctx.stroke();
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.arc(p.x, p.y, 1.8, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  }
}

// ============================================================================
// LIGHTING PRESET OVERLAYS (PER FLOOR — ZERO shadowBlur!)
// ============================================================================

function drawLightingOverlay(
  ctx: CanvasRenderingContext2D,
  state: BunkerRenderState,
  fy: number,
  fw: number,
  fh: number,
  lighting: BunkerLightingPreset,
  floorId: FloorId,
): void {
  const t = state.time;

  let ambientAlpha = lighting.ambientAlpha * 0.52;
  if (lighting.id === 'alarm') {
    ambientAlpha = 0.14 + 0.16 * (0.5 + 0.5 * Math.sin(t * 5.2));
  }
  if (ambientAlpha > 0.01) {
    ctx.fillStyle = lighting.ambientTint;
    ctx.globalAlpha = ambientAlpha;
    ctx.fillRect(0, fy, fw, fh);
    ctx.globalAlpha = 1;
  }

  const fixtures = [260, 560, 860, 1160, 1420];
  for (let i = 0; i < fixtures.length; i++) {
    const lx = fixtures[i];
    if (lx > fw - 60) continue;
    if (lx + 150 < state.cameraLeft || lx - 150 > state.cameraLeft + state.viewW) continue;

    let barColor = lighting.accentColor;
    let coneAlpha = 0.085;

    if (lighting.id === 'neon') {
      barColor = i % 2 === 0 ? '#ec4899' : '#22d3ee';
      coneAlpha = 0.105;
    } else if (lighting.id === 'alarm') {
      const pulse = 0.5 + 0.5 * Math.sin(t * 5.2 + i * 0.6);
      coneAlpha = 0.05 + pulse * 0.12;
    } else if (lighting.id === 'cyber_pulse') {
      const wave = 0.5 + 0.5 * Math.sin(t * 3.4 - i * 0.9);
      coneAlpha = 0.06 + wave * 0.105;
    } else if (lighting.id === 'spotlight') {
      coneAlpha = 0.13;
    }

    ctx.fillStyle = '#0f172a';
    ctx.fillRect(lx - 34, fy, 68, 7);
    ctx.fillStyle = barColor;
    ctx.fillRect(lx - 28, fy + 5, 56, 3.5);

    ctx.fillStyle = barColor;
    ctx.globalAlpha = coneAlpha;
    ctx.beginPath();
    ctx.moveTo(lx - 26, fy + 8);
    ctx.lineTo(lx + 26, fy + 8);
    ctx.lineTo(lx + (lighting.id === 'spotlight' ? 92 : 128), fy + fh);
    ctx.lineTo(lx - (lighting.id === 'spotlight' ? 92 : 128), fy + fh);
    ctx.closePath();
    ctx.fill();
    ctx.globalAlpha = 1;
  }

  // Extra museum spotlight beams directly over trophies & sculptures in spotlight mode
  if (lighting.id === 'spotlight') {
    ctx.fillStyle = '#fde047';
    ctx.globalAlpha = 0.08;
    for (const obj of state.objects) {
      if (obj.floor !== floorId) continue;
      const item = BUNKER_CATALOG_MAP[obj.itemId];
      if (!item || (item.category !== 'trophy' && item.category !== 'sculpture')) continue;
      const ox = obj.x + obj.width * 0.5;
      const wy = fy + obj.y;
      ctx.beginPath();
      ctx.moveTo(ox - 16, fy);
      ctx.lineTo(ox + 16, fy);
      ctx.lineTo(ox + obj.width * 0.72, wy + obj.height);
      ctx.lineTo(ox - obj.width * 0.72, wy + obj.height);
      ctx.closePath();
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }
}

// ============================================================================
// BUILD MODE EDITOR OVERLAYS, HITBOX DEBUG WIREFRAME & [E] INTERACT PROMPT
// ============================================================================

function drawEditorGrid(
  ctx: CanvasRenderingContext2D,
  fy: number,
  fw: number,
  fh: number,
  gridSize: number,
  accent: string,
): void {
  const step = Math.max(8, gridSize);
  const minX = BUNKER_SHAFT_X + BUNKER_SHAFT_W;
  ctx.save();
  ctx.lineWidth = 1;
  ctx.strokeStyle = 'rgba(255,255,255,0.045)';
  ctx.beginPath();
  for (let x = Math.ceil(minX / step) * step; x < fw; x += step) {
    ctx.moveTo(x + 0.5, fy);
    ctx.lineTo(x + 0.5, fy + fh);
  }
  for (let y = step; y < fh; y += step) {
    ctx.moveTo(minX, fy + y + 0.5);
    ctx.lineTo(fw, fy + y + 0.5);
  }
  ctx.stroke();

  const major = step * 4;
  ctx.strokeStyle = accent;
  ctx.globalAlpha = 0.12;
  ctx.beginPath();
  for (let x = Math.ceil(minX / major) * major; x < fw; x += major) {
    ctx.moveTo(x + 0.5, fy);
    ctx.lineTo(x + 0.5, fy + fh);
  }
  for (let y = major; y < fh; y += major) {
    ctx.moveTo(minX, fy + y + 0.5);
    ctx.lineTo(fw, fy + y + 0.5);
  }
  ctx.stroke();
  ctx.restore();
}

function drawHitboxDebugOverlay(
  ctx: CanvasRenderingContext2D,
  colliders: readonly BunkerDebugCollider[],
): void {
  ctx.save();
  ctx.font = '800 8px "Chakra Petch", monospace';
  ctx.textBaseline = 'top';

  for (const col of colliders) {
    let stroke = '#ef4444';
    let fill = 'rgba(239, 68, 68, 0.14)';
    let tag = 'SOLID';

    switch (col.kind) {
      case 'oneWay':
        stroke = '#38bdf8';
        fill = 'rgba(56, 189, 248, 0.16)';
        tag = '1-WAY';
        break;
      case 'ramp_lr':
        stroke = '#f5b942';
        fill = 'rgba(245, 185, 66, 0.16)';
        tag = 'RAMP ↗';
        break;
      case 'ramp_rl':
        stroke = '#f5b942';
        fill = 'rgba(245, 185, 66, 0.16)';
        tag = 'RAMP ↖';
        break;
      case 'ladder':
        stroke = '#4ade80';
        fill = 'rgba(74, 222, 128, 0.14)';
        tag = 'LADDER';
        break;
      case 'elevator':
        stroke = '#a855f7';
        fill = 'rgba(168, 85, 247, 0.18)';
        tag = 'LIFT';
        break;
    }

    ctx.fillStyle = fill;
    ctx.strokeStyle = stroke;
    ctx.lineWidth = 1.6;

    if (col.kind === 'ramp_lr') {
      ctx.beginPath();
      ctx.moveTo(col.x, col.y + col.h);
      ctx.lineTo(col.x + col.w, col.y);
      ctx.lineTo(col.x + col.w, col.y + col.h);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    } else if (col.kind === 'ramp_rl') {
      ctx.beginPath();
      ctx.moveTo(col.x, col.y);
      ctx.lineTo(col.x + col.w, col.y + col.h);
      ctx.lineTo(col.x, col.y + col.h);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    } else if (col.kind === 'oneWay') {
      ctx.fillRect(col.x, col.y, col.w, col.h);
      ctx.fillStyle = stroke;
      ctx.fillRect(col.x, col.y, col.w, 3);
      ctx.setLineDash([4, 3]);
      ctx.strokeRect(col.x + 0.5, col.y + 0.5, col.w - 1, col.h - 1);
      ctx.setLineDash([]);
    } else if (col.kind === 'ladder') {
      ctx.fillRect(col.x, col.y, col.w, col.h);
      ctx.setLineDash([5, 3]);
      ctx.strokeRect(col.x + 0.5, col.y + 0.5, col.w - 1, col.h - 1);
      ctx.setLineDash([]);
    } else {
      ctx.fillRect(col.x, col.y, col.w, col.h);
      ctx.strokeRect(col.x + 0.5, col.y + 0.5, col.w - 1, col.h - 1);
    }

    // Crisp kind badge when collider is big enough to read
    if (col.w >= 26 && col.h >= 12) {
      ctx.textAlign = 'left';
      ctx.fillStyle = 'rgba(7, 10, 16, 0.78)';
      const tw = ctx.measureText(tag).width + 6;
      const lx = col.kind === 'ramp_lr' ? col.x + col.w - tw - 2 : col.x + 2;
      const ly = col.kind === 'ramp_lr' ? col.y + col.h - 12 : col.y + 2;
      ctx.fillRect(lx, ly, tw, 10);
      ctx.fillStyle = stroke;
      ctx.fillText(tag, lx + 3, ly + 1);
    }
  }
  ctx.restore();
}

function drawEditorOverlays(
  ctx: CanvasRenderingContext2D,
  state: BunkerRenderState,
  worldW: number,
  worldH: number,
): void {
  const theme = BUNKER_THEME_MAP[state.themeId] ?? BUNKER_THEME_MAP.theme_tactical_concrete;
  const ghost = state.ghostPreview ?? state.ghost ?? null;

  // Optional Build Mode Hitbox Debug Overlay
  if (state.editor.showHitboxes && state.debugColliders && state.debugColliders.length > 0) {
    drawHitboxDebugOverlay(ctx, state.debugColliders);
  }

  ctx.save();
  // Subtle buildable zone boundary per unlocked floor (excluding left elevator shaft)
  ctx.strokeStyle = 'rgba(34,211,238,0.28)';
  ctx.lineWidth = 1.5;
  ctx.setLineDash([8, 6]);
  for (const floorDef of BUNKER_FLOORS) {
    if (!state.unlockedFloors.includes(floorDef.id)) continue;
    const fy = getFloorWorldY(floorDef.id);
    const minX = BUNKER_SHAFT_X + BUNKER_SHAFT_W + 4;
    ctx.strokeRect(minX, fy + 2, floorDef.width - minX - 2, floorDef.height - 4);
  }
  ctx.setLineDash([]);

  // Selection outline + corner handles around selectedUid (in continuous world coords!)
  if (state.editor.selectedUid) {
    const sel = state.objects.find((o) => o.uid === state.editor.selectedUid);
    if (sel) {
      const sy = getFloorWorldY(sel.floor) + sel.y;
      ctx.strokeStyle = '#f5b942';
      ctx.lineWidth = 2.2;
      ctx.strokeRect(sel.x - 2, sy - 2, sel.width + 4, sel.height + 4);

      const hs = 7;
      ctx.fillStyle = '#fef08a';
      ctx.strokeStyle = '#0f172a';
      ctx.lineWidth = 1.2;
      const corners = [
        [sel.x - 2, sy - 2],
        [sel.x + sel.width + 2, sy - 2],
        [sel.x - 2, sy + sel.height + 2],
        [sel.x + sel.width + 2, sy + sel.height + 2],
      ];
      for (const [cx, cy] of corners) {
        ctx.fillRect(cx - hs / 2, cy - hs / 2, hs, hs);
        ctx.strokeRect(cx - hs / 2, cy - hs / 2, hs, hs);
      }

      const item = BUNKER_CATALOG_MAP[sel.itemId];
      if (item) {
        const tag = `${item.name}  [F] Flip • [Del] Remove`;
        ctx.font = '700 10px "Chakra Petch", sans-serif';
        const tw = ctx.measureText(tag).width + 14;
        const tx = clamp(sel.x + sel.width / 2, tw / 2 + 6, worldW - tw / 2 - 6);
        const ty = Math.max(18, sy - 16);
        ctx.fillStyle = 'rgba(10,14,22,0.92)';
        ctx.fillRect(tx - tw / 2, ty - 10, tw, 18);
        ctx.strokeStyle = '#f5b942';
        ctx.lineWidth = 1;
        ctx.strokeRect(tx - tw / 2, ty - 10, tw, 18);
        ctx.fillStyle = '#fef08a';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(tag, tx, ty - 1);
      }
    }
  }

  // Placement ghost preview at continuous world coordinates (ghost.x, ghost.y)
  if (ghost) {
    const item = BUNKER_CATALOG_MAP[ghost.itemId];
    if (item && item.category !== 'theme') {
      const dummyObj: BunkerPlacedObject = {
        uid: '__ghost__',
        itemId: item.id,
        floor: state.floor,
        x: ghost.x,
        y: 0,
        width: item.width,
        height: item.height,
      };
      ctx.save();
      ctx.globalAlpha = 0.54;
      drawPlacedObject(ctx, dummyObj, ghost.y, item, state, theme, undefined);
      ctx.restore();

      const col = ghost.valid ? '#22c55e' : '#ef4444';
      ctx.fillStyle = ghost.valid ? 'rgba(34,197,94,0.14)' : 'rgba(239,68,68,0.18)';
      ctx.fillRect(ghost.x, ghost.y, item.width, item.height);
      ctx.strokeStyle = col;
      ctx.lineWidth = 2.2;
      ctx.setLineDash([6, 4]);
      ctx.strokeRect(ghost.x, ghost.y, item.width, item.height);
      ctx.setLineDash([]);

      const label = ghost.valid ? `PLACE ${item.name.toUpperCase()}` : 'INVALID / LOCKED ZONE';
      ctx.font = '700 10px "Chakra Petch", sans-serif';
      const lw = ctx.measureText(label).width + 14;
      const lx = clamp(ghost.x + item.width / 2, lw / 2 + 4, worldW - lw / 2 - 4);
      const ly = clamp(ghost.y - 14, 16, worldH - 16);
      ctx.fillStyle = 'rgba(9,13,20,0.92)';
      ctx.fillRect(lx - lw / 2, ly - 9, lw, 18);
      ctx.strokeStyle = col;
      ctx.lineWidth = 1.2;
      ctx.strokeRect(lx - lw / 2, ly - 9, lw, 18);
      ctx.fillStyle = col;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, lx, ly);
    }
  }

  ctx.restore();
}

function drawInteractPrompt(
  ctx: CanvasRenderingContext2D,
  hint: BunkerInteractHint,
  time: number,
): void {
  const bob = Math.sin(time * 5.2) * 2.5;
  const x = hint.worldX;
  const y = Math.max(24, hint.worldY - 22 + bob);

  ctx.save();
  ctx.font = '700 11px "Chakra Petch", sans-serif';
  const mainW = ctx.measureText(hint.label).width;
  ctx.font = '600 9.5px "Chakra Petch", sans-serif';
  const subW = hint.sublabel ? ctx.measureText(hint.sublabel).width : 0;

  const keyBoxW = 22;
  const contentW = Math.max(mainW, subW);
  const pillW = keyBoxW + contentW + 22;
  const pillH = hint.sublabel ? 32 : 24;
  const px = x - pillW / 2;
  const py = y - pillH / 2;

  ctx.fillStyle = 'rgba(10,14,22,0.92)';
  ctx.beginPath();
  ctx.roundRect(px, py, pillW, pillH, 6);
  ctx.fill();
  ctx.strokeStyle = '#f5b942';
  ctx.lineWidth = 1.5;
  ctx.stroke();

  ctx.fillStyle = '#f5b942';
  ctx.beginPath();
  ctx.roundRect(px + 5, py + (pillH - 18) / 2, 18, 18, 4);
  ctx.fill();
  ctx.fillStyle = '#090d14';
  ctx.font = '800 11px "Chakra Petch", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('E', px + 14, py + pillH / 2 + 0.5);

  ctx.textAlign = 'left';
  ctx.font = '700 11px "Chakra Petch", sans-serif';
  ctx.fillStyle = '#f8fafc';
  ctx.fillText(hint.label, px + 29, hint.sublabel ? py + 11 : py + pillH / 2 + 0.5);
  if (hint.sublabel) {
    ctx.font = '600 9.5px "Chakra Petch", sans-serif';
    ctx.fillStyle = '#94a3b8';
    ctx.fillText(hint.sublabel, px + 29, py + 23);
  }
  ctx.restore();
}
