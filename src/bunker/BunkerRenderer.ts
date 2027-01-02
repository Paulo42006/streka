import {
  BUNKER_BACKDROP_MAP,
  BUNKER_CATALOG_MAP,
  BUNKER_FLOOR_MAP,
  BUNKER_LIGHTING_MAP,
  BUNKER_THEME_MAP,
  type BunkerBackdropDef,
  type BunkerBackdropId,
  type BunkerCatalogItem,
  type BunkerFloorDef,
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
import type { BunkerEditorSnapshot, BunkerInteractHint } from './bunkerTypes';

// ============================================================================
// PUBLIC RENDER STATE INTERFACES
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
  nearElevator: boolean;
  tracers: readonly BunkerTracer[];
  muzzleFlashes: readonly BunkerMuzzleFlash[];
  sparks: readonly BunkerSpark[];
  blastRings: readonly BunkerBlastRing[];
  floatingNumbers: readonly BunkerFloatingNumber[];
  interactHint: BunkerInteractHint | null;
  editor: BunkerEditorSnapshot;
  ghostPreview: BunkerGhostPreview | null;
  cameraLeft: number;
  cameraTop: number;
  viewW: number;
  viewH: number;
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
  const size = theme.wallPattern === 'hex_grid' ? 64 : 64;
  tile.width = size;
  tile.height = size;
  const p = tile.getContext('2d');
  if (!p) return null;

  p.fillStyle = theme.wallColor;
  p.fillRect(0, 0, size, size);

  switch (theme.wallPattern) {
    case 'concrete': {
      p.strokeStyle = 'rgba(255,255,255,0.04)';
      p.lineWidth = 1;
      p.strokeRect(0.5, 0.5, size - 1, size / 2 - 1);
      p.strokeRect(size / 2 + 0.5, size / 2 + 0.5, size / 2 - 1, size / 2 - 1);
      p.fillStyle = 'rgba(0,0,0,0.22)';
      p.fillRect(0, size / 2 - 1, size, 1.5);
      // Tie-rod dimples
      p.fillStyle = 'rgba(0,0,0,0.35)';
      p.fillRect(10, 14, 3, 3);
      p.fillRect(50, 14, 3, 3);
      p.fillRect(26, 46, 3, 3);
      p.fillStyle = 'rgba(255,255,255,0.05)';
      p.fillRect(10, 13, 3, 1);
      p.fillRect(26, 45, 3, 1);
      break;
    }
    case 'hex_grid': {
      p.strokeStyle = 'rgba(34,211,238,0.10)';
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
      p.fillStyle = 'rgba(236,72,153,0.14)';
      p.fillRect(15, 15, 2, 2);
      p.fillRect(47, 47, 2, 2);
      break;
    }
    case 'gold_panel': {
      p.strokeStyle = 'rgba(251,191,36,0.16)';
      p.lineWidth = 1;
      p.strokeRect(4.5, 4.5, size - 9, size - 9);
      p.strokeStyle = 'rgba(251,191,36,0.07)';
      p.strokeRect(9.5, 9.5, size - 19, size - 19);
      // Diagonal subtle marble vein
      p.strokeStyle = 'rgba(254,240,138,0.05)';
      p.beginPath();
      p.moveTo(0, 48);
      p.lineTo(28, 22);
      p.lineTo(64, 8);
      p.stroke();
      break;
    }
    case 'hull_plate': {
      p.strokeStyle = 'rgba(148,163,184,0.11)';
      p.lineWidth = 1;
      p.strokeRect(1.5, 1.5, size - 3, size - 3);
      p.fillStyle = 'rgba(0,0,0,0.28)';
      p.fillRect(0, 0, size, 1.5);
      p.fillRect(0, 0, 1.5, size);
      // Corner rivets
      p.fillStyle = 'rgba(148,163,184,0.22)';
      p.fillRect(6, 6, 2.5, 2.5);
      p.fillRect(size - 9, 6, 2.5, 2.5);
      p.fillRect(6, size - 9, 2.5, 2.5);
      p.fillRect(size - 9, size - 9, 2.5, 2.5);
      break;
    }
    case 'stucco': {
      p.fillStyle = 'rgba(251,146,60,0.04)';
      p.fillRect(0, 0, size, size / 2);
      p.strokeStyle = 'rgba(255,237,213,0.06)';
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
      p.strokeStyle = 'rgba(239,68,68,0.10)';
      p.lineWidth = 1;
      p.strokeRect(0.5, 0.5, size - 1, size - 1);
      p.strokeStyle = 'rgba(255,255,255,0.04)';
      p.beginPath();
      p.moveTo(0, size);
      p.lineTo(size, 0);
      p.stroke();
      p.fillStyle = 'rgba(0,0,0,0.28)';
      p.fillRect(4, 4, 3, 3);
      p.fillRect(size - 7, size - 7, 3, 3);
      break;
    }
    case 'arcade_tile': {
      p.strokeStyle = 'rgba(232,121,249,0.12)';
      p.lineWidth = 1;
      p.beginPath();
      p.moveTo(0, 32.5);
      p.lineTo(size, 32.5);
      p.moveTo(32.5, 0);
      p.lineTo(32.5, size);
      p.stroke();
      p.fillStyle = 'rgba(34,211,238,0.05)';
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
// MAIN RENDER ENTRYPOINT
// ============================================================================

export function renderBunkerWorld(ctx: CanvasRenderingContext2D, state: BunkerRenderState): void {
  const floorDef = BUNKER_FLOOR_MAP[state.floor] ?? BUNKER_FLOOR_MAP[1];
  const theme = BUNKER_THEME_MAP[state.themeId] ?? BUNKER_THEME_MAP.theme_tactical_concrete;
  const lighting = BUNKER_LIGHTING_MAP[state.lightingPreset] ?? BUNKER_LIGHTING_MAP.tactical_warm;
  const rawBackdrop = BUNKER_BACKDROP_MAP[state.backdropId] ?? BUNKER_BACKDROP_MAP.underground;
  const backdrop = rawBackdrop.allowedFloors.includes(state.floor)
    ? rawBackdrop
    : BUNKER_BACKDROP_MAP.underground;

  const fw = floorDef.width;
  const fh = floorDef.height;

  // 1. Exterior void / structural surround behind the bunker room
  drawOuterSurround(ctx, state, fw, fh, theme);

  // 2. Interior walls with cached theme pattern
  drawRoomWalls(ctx, fw, fh, theme);

  // 3. Panoramic Observation Windows / Bedrock Vent Bays showing active Backdrop
  drawBackdropWindows(ctx, state, fw, fh, theme, backdrop);

  // 4. Floor deck, baseboard trim, ceiling beam & side bulkheads
  drawRoomArchitecture(ctx, fw, fh, theme, state.floor);

  // 5. Left-side Elevator / Stairway Shaft (x = 46..134)
  drawElevatorShaft(ctx, state, floorDef, theme);

  // 6. Subtle Editor Snap Grid (behind props)
  if (state.editor.editing && state.editor.snapToGrid) {
    drawEditorGrid(ctx, fw, fh, state.editor.gridSize || 16, theme.accentColor);
  }

  // 7. Placed Objects (non-solid background / racks / trophies / sculptures / furniture / range props)
  const vl = state.cameraLeft - 240;
  const vr = state.cameraLeft + state.viewW + 240;

  for (const obj of state.objects) {
    if (obj.floor !== state.floor) continue;
    if (obj.x + obj.width < vl || obj.x > vr) continue;
    const item = BUNKER_CATALOG_MAP[obj.itemId];
    if (!item) continue;
    const propVis = state.rangeProps.get(obj.uid);
    drawPlacedObject(ctx, obj, item, state, propVis);
  }

  // 8. Stickmen (remote visitors & local player on current floor)
  for (const ch of state.characters) {
    if (!ch.stickman.alive) continue;
    drawBunkerCharacter(ctx, ch, state.time);
  }

  // 9. Live Combat & Range FX (tracers, muzzle flashes, blast rings, sparks, damage numbers)
  drawCombatFx(ctx, state);

  // 10. Active Lighting Preset (ceiling fixtures, light cones, ambient tint — zero shadowBlur!)
  drawLightingOverlay(ctx, state, fw, fh, lighting);

  // 11. Editor Selection Outline & Placement Ghost Preview
  if (state.editor.editing) {
    drawEditorOverlays(ctx, state, fw, fh);
  }

  // 12. World-space [E] Interact Prompt Badge (suppressed in Build Mode)
  if (!state.editor.editing && state.interactHint) {
    drawInteractPrompt(ctx, state.interactHint, state.time);
  }
}

// ============================================================================
// ENVIRONMENT, BACKDROPS & ARCHITECTURE
// ============================================================================

function drawOuterSurround(
  ctx: CanvasRenderingContext2D,
  state: BunkerRenderState,
  fw: number,
  fh: number,
  theme: BunkerThemeDef,
): void {
  const padL = Math.min(-260, state.cameraLeft - 120);
  const padT = Math.min(-260, state.cameraTop - 120);
  const padW = Math.max(fw + 520, state.viewW + 400);
  const padH = Math.max(fh + 520, state.viewH + 400);

  ctx.fillStyle = '#07090e';
  ctx.fillRect(padL, padT, padW, padH);

  // Subtle architectural concrete/earth crosshatch outside room hull
  ctx.fillStyle = 'rgba(255,255,255,0.018)';
  for (let gx = -240; gx < fw + 240; gx += 48) {
    ctx.fillRect(gx, -180, 1, fh + 360);
  }
  ctx.strokeStyle = theme.floorTrimColor;
  ctx.globalAlpha = 0.16;
  ctx.lineWidth = 2;
  ctx.strokeRect(-42, -42, fw + 84, fh + 98);
  ctx.globalAlpha = 1;
}

function drawRoomWalls(
  ctx: CanvasRenderingContext2D,
  fw: number,
  fh: number,
  theme: BunkerThemeDef,
): void {
  const pat = getWallPattern(ctx, theme);
  ctx.fillStyle = pat ?? theme.wallColor;
  ctx.fillRect(0, 0, fw, fh);

  // Subtle vertical depth vignette (darker ceiling corner & baseboard contact shadow)
  const topShade = ctx.createLinearGradient(0, 0, 0, 96);
  topShade.addColorStop(0, 'rgba(0,0,0,0.42)');
  topShade.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = topShade;
  ctx.fillRect(0, 0, fw, 96);

  const botShade = ctx.createLinearGradient(0, fh - 110, 0, fh);
  botShade.addColorStop(0, 'rgba(0,0,0,0)');
  botShade.addColorStop(1, 'rgba(0,0,0,0.34)');
  ctx.fillStyle = botShade;
  ctx.fillRect(0, fh - 110, fw, 110);

  // Horizontal dado rail / structural wall stripe
  const dadoY = fh - 132;
  ctx.fillStyle = 'rgba(0,0,0,0.28)';
  ctx.fillRect(0, dadoY, fw, 8);
  ctx.fillStyle = theme.accentColor;
  ctx.globalAlpha = 0.25;
  ctx.fillRect(0, dadoY + 2, fw, 2);
  ctx.globalAlpha = 1;

  // Structural vertical support columns along back wall
  for (let cx = 200; cx <= fw - 120; cx += 320) {
    ctx.fillStyle = 'rgba(0,0,0,0.22)';
    ctx.fillRect(cx - 14, 0, 28, fh);
    ctx.fillStyle = 'rgba(255,255,255,0.04)';
    ctx.fillRect(cx - 12, 0, 3, fh);
    ctx.fillRect(cx + 9, 0, 2, fh);
  }
}

function drawBackdropWindows(
  ctx: CanvasRenderingContext2D,
  state: BunkerRenderState,
  fw: number,
  fh: number,
  theme: BunkerThemeDef,
  backdrop: BunkerBackdropDef,
): void {
  // 3 wide panoramic bays positioned cleanly between structural columns
  const bayY = 58;
  const bayH = Math.max(150, fh - 245);
  const bays = [
    { x: 244, w: 256 },
    { x: 564, w: 256 },
    { x: 884, w: 256 },
    { x: 1204, w: 256 },
  ];

  const parallax = (state.cameraLeft - 200) * 0.14;
  const t = state.time;

  for (let bi = 0; bi < bays.length; bi++) {
    const bay = bays[bi];
    if (bay.x + bay.w > fw - 36) continue;

    ctx.save();
    // Recessed window frame shadow
    ctx.fillStyle = 'rgba(0,0,0,0.58)';
    ctx.fillRect(bay.x - 6, bayY - 6, bay.w + 12, bayH + 12);

    ctx.beginPath();
    ctx.rect(bay.x, bayY, bay.w, bayH);
    ctx.clip();

    // Base sky / rock gradient
    const skyG = ctx.createLinearGradient(0, bayY, 0, bayY + bayH);
    skyG.addColorStop(0, backdrop.skyTop);
    skyG.addColorStop(1, backdrop.skyBottom);
    ctx.fillStyle = skyG;
    ctx.fillRect(bay.x, bayY, bay.w, bayH);

    const px = -parallax;

    switch (backdrop.id) {
      case 'underground': {
        // Layered jagged subterranean bedrock strata + rotating ventilation turbine
        ctx.fillStyle = '#141820';
        ctx.beginPath();
        ctx.moveTo(bay.x, bayY + bayH);
        for (let sx = 0; sx <= bay.w + 32; sx += 32) {
          const ridge = Math.sin((sx + bi * 77 + px * 0.4) * 0.045) * 18 + Math.cos((sx + bi * 23) * 0.11) * 8;
          ctx.lineTo(bay.x + sx, bayY + bayH * 0.56 + ridge);
        }
        ctx.lineTo(bay.x + bay.w, bayY + bayH);
        ctx.closePath();
        ctx.fill();

        // Industrial vent slats & slow fan blades
        const fcx = bay.x + bay.w * 0.5;
        const fcy = bayY + bayH * 0.48;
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
        // Distant glowing magenta/cyan horizon haze
        ctx.fillStyle = 'rgba(236,72,153,0.16)';
        ctx.fillRect(bay.x, bayY + bayH * 0.62, bay.w, bayH * 0.38);

        // Far skyline towers
        ctx.fillStyle = '#121530';
        for (let i = -1; i < 9; i++) {
          const tx = bay.x + ((i * 38 + px * 0.45) % (bay.w + 80)) - 20;
          const th = 58 + ((i * 37 + bi * 29) & 63);
          ctx.fillRect(tx, bayY + bayH - th, 28, th);
        }
        // Foreground neon skyscrapers + lit windows + blinking beacons
        for (let i = 0; i < 6; i++) {
          const tx = bay.x + i * 46 + ((px * 0.8) % 46) - 10;
          const tw = 34;
          const th = 72 + ((i * 53 + bi * 41) % 86);
          const ty = bayY + bayH - th;
          ctx.fillStyle = '#090c1c';
          ctx.fillRect(tx, ty, tw, th);
          // Lit window strips
          ctx.fillStyle = i % 2 === 0 ? 'rgba(34,211,238,0.45)' : 'rgba(245,185,66,0.42)';
          for (let wy = ty + 8; wy < bayY + bayH - 10; wy += 12) {
            ctx.fillRect(tx + 5, wy, 9, 4);
            ctx.fillRect(tx + 19, wy, 9, 4);
          }
          // Rooftop beacon
          if ((i + bi) % 2 === 0) {
            const blink = 0.4 + 0.6 * Math.sin(t * 3.5 + i + bi);
            ctx.fillStyle = `rgba(239,68,68,${blink.toFixed(2)})`;
            ctx.fillRect(tx + tw * 0.5 - 2, ty - 6, 4, 4);
          }
        }
        break;
      }

      case 'space': {
        // Twinkling starfield
        for (let s = 0; s < 26; s++) {
          const sx = bay.x + ((s * 67 + bi * 43 + px * 0.2) % bay.w + bay.w) % bay.w;
          const sy = bayY + ((s * 31 + bi * 19) % (bayH - 30)) + 8;
          const twk = 0.4 + 0.6 * Math.sin(t * 2.4 + s * 1.7);
          ctx.fillStyle = s % 5 === 0 ? `rgba(56,189,248,${twk.toFixed(2)})` : `rgba(248,250,252,${twk.toFixed(2)})`;
          const sz = s % 7 === 0 ? 2.4 : 1.5;
          ctx.fillRect(sx, sy, sz, sz);
        }
        // Glowing planetary horizon rim
        const planetX = bay.x + bay.w * 0.62 + px * 0.25;
        const planetY = bayY + bayH + 135;
        ctx.fillStyle = '#0c2344';
        ctx.beginPath();
        ctx.arc(planetX, planetY, 196, Math.PI, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = 'rgba(56,189,248,0.65)';
        ctx.lineWidth = 4;
        ctx.beginPath();
        ctx.arc(planetX, planetY, 196, Math.PI * 1.15, Math.PI * 1.85);
        ctx.stroke();
        // Distant orbital ring silhouette on bay 1 & 2
        if (bi === 1) {
          ctx.strokeStyle = 'rgba(148,163,184,0.35)';
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.ellipse(bay.x + 110, bayY + 58, 44, 10, -0.22, 0, Math.PI * 2);
          ctx.stroke();
        }
        break;
      }

      case 'beach': {
        // Warm glowing sunset sun disc
        const sunX = bay.x + bay.w * 0.55 + px * 0.2;
        const sunY = bayY + bayH * 0.6;
        ctx.fillStyle = 'rgba(251,191,36,0.22)';
        ctx.beginPath();
        ctx.arc(sunX, sunY, 46, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#fde047';
        ctx.beginPath();
        ctx.arc(sunX, sunY, 24, 0, Math.PI * 2);
        ctx.fill();

        // Ocean horizon band + golden water shimmer
        const seaY = bayY + bayH * 0.66;
        ctx.fillStyle = '#1e293b';
        ctx.fillRect(bay.x, seaY, bay.w, bayH - (seaY - bayY));
        ctx.fillStyle = 'rgba(251,191,36,0.42)';
        for (let r = 0; r < 5; r++) {
          const rw = 44 - r * 7 + Math.sin(t * 2.5 + r) * 5;
          ctx.fillRect(sunX - rw * 0.5, seaY + 5 + r * 9, rw, 2.5);
        }

        // Palm tree silhouette on bay edges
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
        // Foggy alpine mountain ridge (2 parallax layers)
        ctx.fillStyle = '#16242d';
        ctx.beginPath();
        ctx.moveTo(bay.x, bayY + bayH);
        ctx.lineTo(bay.x + 30, bayY + bayH * 0.52);
        ctx.lineTo(bay.x + 95, bayY + bayH * 0.36);
        ctx.lineTo(bay.x + 170, bayY + bayH * 0.58);
        ctx.lineTo(bay.x + 230, bayY + bayH * 0.40);
        ctx.lineTo(bay.x + bay.w, bayY + bayH * 0.62);
        ctx.lineTo(bay.x + bay.w, bayY + bayH);
        ctx.closePath();
        ctx.fill();

        // Sweeping searchlight beam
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

        // Foreground tactical ridge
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

    // Diagonal ballistic glass sheen
    ctx.fillStyle = 'rgba(255,255,255,0.04)';
    ctx.beginPath();
    ctx.moveTo(bay.x + 24, bayY);
    ctx.lineTo(bay.x + 64, bayY);
    ctx.lineTo(bay.x + 20, bayY + bayH);
    ctx.lineTo(bay.x - 20, bayY + bayH);
    ctx.closePath();
    ctx.fill();

    ctx.restore();

    // Crisp armored mullions & metallic trim border
    ctx.strokeStyle = 'rgba(255,255,255,0.12)';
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

function drawRoomArchitecture(
  ctx: CanvasRenderingContext2D,
  fw: number,
  fh: number,
  theme: BunkerThemeDef,
  floor: FloorId,
): void {
  // Ceiling structural slab (-44..0)
  ctx.fillStyle = '#0d1118';
  ctx.fillRect(-44, -44, fw + 88, 44);
  ctx.fillStyle = '#1b2230';
  ctx.fillRect(0, -10, fw, 10);
  ctx.fillStyle = theme.accentColor;
  ctx.globalAlpha = 0.4;
  ctx.fillRect(0, -2, fw, 2);
  ctx.globalAlpha = 1;

  // Left & Right reinforced bulkhead walls
  ctx.fillStyle = '#0d1118';
  ctx.fillRect(-44, 0, 44, fh + 56);
  ctx.fillRect(fw, 0, 44, fh + 56);
  ctx.fillStyle = '#222b3a';
  ctx.fillRect(-6, 0, 6, fh);
  ctx.fillRect(fw, 0, 6, fh);

  // Walkable Floor Deck (fh .. fh + 56)
  ctx.fillStyle = theme.floorColor;
  ctx.fillRect(0, fh, fw, 56);

  // Crisp top trim & subtle deck tile seams
  ctx.fillStyle = theme.floorTrimColor;
  ctx.fillRect(0, fh, fw, 4);
  ctx.fillStyle = 'rgba(0,0,0,0.32)';
  ctx.fillRect(0, fh + 4, fw, 3);
  ctx.strokeStyle = 'rgba(255,255,255,0.06)';
  ctx.lineWidth = 1;
  for (let tx = 64; tx < fw; tx += 64) {
    ctx.beginPath();
    ctx.moveTo(tx + 0.5, fh + 6);
    ctx.lineTo(tx + 0.5, fh + 54);
    ctx.stroke();
  }

  // Hazard stripe edge on Red Alert or Basement floor
  if (theme.wallPattern === 'hazard_steel' || floor === -1) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, fh + 44, fw, 10);
    ctx.clip();
    ctx.fillStyle = '#141418';
    ctx.fillRect(0, fh + 44, fw, 10);
    ctx.fillStyle = '#f59e0b';
    for (let hx = -16; hx < fw + 16; hx += 28) {
      ctx.beginPath();
      ctx.moveTo(hx, fh + 54);
      ctx.lineTo(hx + 12, fh + 54);
      ctx.lineTo(hx + 20, fh + 44);
      ctx.lineTo(hx + 8, fh + 44);
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();
  }
}

function drawElevatorShaft(
  ctx: CanvasRenderingContext2D,
  state: BunkerRenderState,
  floorDef: BunkerFloorDef,
  theme: BunkerThemeDef,
): void {
  const fh = floorDef.height;
  const sx = 46;
  const sw = 88; // x = 46..134
  const sh = 192;
  const sy = fh - sh;

  // Vertical shaft rails extending all the way to ceiling
  ctx.fillStyle = 'rgba(7,10,16,0.72)';
  ctx.fillRect(sx - 6, 0, sw + 12, fh);
  ctx.fillStyle = '#1e2533';
  ctx.fillRect(sx - 6, 0, 5, fh);
  ctx.fillRect(sx + sw + 1, 0, 5, fh);

  // Elevator steel cables running overhead
  ctx.strokeStyle = 'rgba(148,163,184,0.28)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(sx + 26, 0);
  ctx.lineTo(sx + 26, sy);
  ctx.moveTo(sx + sw - 26, 0);
  ctx.lineTo(sx + sw - 26, sy);
  ctx.stroke();

  // Elevator cabin frame
  ctx.fillStyle = '#121824';
  ctx.fillRect(sx, sy, sw, sh);

  // Twin brushed steel doors (slightly parted if player is standing near elevator)
  const openGap = state.nearElevator ? 10 : 1.5;
  const doorW = sw / 2 - openGap - 2;
  // Interior warm cabin glow behind doors
  ctx.fillStyle = '#253144';
  ctx.fillRect(sx + 4, sy + 6, sw - 8, sh - 6);
  ctx.fillStyle = theme.accentColor;
  ctx.globalAlpha = 0.22;
  ctx.fillRect(sx + 8, sy + 10, sw - 16, 12);
  ctx.globalAlpha = 1;

  // Left & right sliding doors
  ctx.fillStyle = '#2a3342';
  ctx.fillRect(sx + 2, sy + 4, doorW, sh - 4);
  ctx.fillRect(sx + sw - 2 - doorW, sy + 4, doorW, sh - 4);
  ctx.strokeStyle = 'rgba(255,255,255,0.14)';
  ctx.lineWidth = 1;
  ctx.strokeRect(sx + 2.5, sy + 4.5, doorW - 1, sh - 5);
  ctx.strokeRect(sx + sw - 1.5 - doorW, sy + 4.5, doorW - 1, sh - 5);

  // Outer elevator frame casing
  ctx.strokeStyle = state.nearElevator ? theme.accentColor : '#475569';
  ctx.lineWidth = 2.5;
  ctx.strokeRect(sx, sy, sw, sh);

  // Floor indicator LED header sign
  const signLabel =
    state.floor === 2 ? 'F+2 UPPER' : state.floor === -1 ? 'F-1 BASEMENT' : 'F+1 MAIN';
  ctx.fillStyle = '#090d14';
  ctx.fillRect(sx - 6, sy - 34, sw + 12, 26);
  ctx.strokeStyle = theme.accentColor;
  ctx.lineWidth = 1.5;
  ctx.strokeRect(sx - 6, sy - 34, sw + 12, 26);
  ctx.font = '700 10.5px "Chakra Petch", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = theme.accentColor;
  ctx.fillText(signLabel, sx + sw / 2, sy - 21);

  // Directional UP / DOWN Call Panel right beside elevator (x = 140..176)
  const px = sx + sw + 10;
  const py = sy + 44;
  const pw = 42;
  const ph = 86;
  ctx.fillStyle = '#0f141e';
  ctx.fillRect(px, py, pw, ph);
  ctx.strokeStyle = '#334155';
  ctx.lineWidth = 1.5;
  ctx.strokeRect(px, py, pw, ph);

  const upFloor: FloorId | null = state.floor === -1 ? 1 : state.floor === 1 ? 2 : null;
  const downFloor: FloorId | null = state.floor === 2 ? 1 : state.floor === 1 ? -1 : null;
  const upUnlocked = upFloor !== null && state.unlockedFloors.includes(upFloor);
  const downUnlocked = downFloor !== null && state.unlockedFloors.includes(downFloor);

  // UP button
  drawElevatorArrowBadge(ctx, px + pw / 2, py + 23, true, upFloor !== null, upUnlocked, theme.accentColor);
  // DOWN button
  drawElevatorArrowBadge(ctx, px + pw / 2, py + 63, false, downFloor !== null, downUnlocked, theme.accentColor);
}

function drawElevatorArrowBadge(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  isUp: boolean,
  exists: boolean,
  unlocked: boolean,
  accent: string,
): void {
  if (!exists) {
    ctx.fillStyle = 'rgba(148,163,184,0.14)';
    ctx.fillRect(cx - 12, cy - 11, 24, 22);
    ctx.fillStyle = 'rgba(148,163,184,0.35)';
    ctx.font = '700 9px "Chakra Petch", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('—', cx, cy);
    return;
  }

  ctx.fillStyle = unlocked ? 'rgba(34,197,94,0.18)' : 'rgba(239,68,68,0.16)';
  ctx.fillRect(cx - 14, cy - 13, 28, 26);
  ctx.strokeStyle = unlocked ? accent : '#ef4444';
  ctx.lineWidth = 1.2;
  ctx.strokeRect(cx - 14, cy - 13, 28, 26);

  if (unlocked) {
    ctx.fillStyle = '#4ade80';
    ctx.beginPath();
    if (isUp) {
      ctx.moveTo(cx, cy - 7);
      ctx.lineTo(cx + 7, cy + 4);
      ctx.lineTo(cx - 7, cy + 4);
    } else {
      ctx.moveTo(cx, cy + 7);
      ctx.lineTo(cx + 7, cy - 4);
      ctx.lineTo(cx - 7, cy - 4);
    }
    ctx.closePath();
    ctx.fill();
  } else {
    // Crisp lock icon badge
    ctx.strokeStyle = '#f87171';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(cx, cy - 3.5, 4, Math.PI, Math.PI * 2);
    ctx.stroke();
    ctx.fillStyle = '#ef4444';
    ctx.fillRect(cx - 5.5, cy - 3, 11, 8.5);
    ctx.fillStyle = '#090d14';
    ctx.fillRect(cx - 1.2, cy - 0.5, 2.4, 3.5);
  }
}

// ============================================================================
// PLACED OBJECTS RENDERER (ALL 66 PLACEABLE ITEMS ACROSS 5 CATEGORIES)
// ============================================================================

function drawPlacedObject(
  ctx: CanvasRenderingContext2D,
  obj: BunkerPlacedObject,
  item: BunkerCatalogItem,
  state: BunkerRenderState,
  propVis?: BunkerRangePropVisual,
): void {
  const { x, y, width: w, height: h } = obj;
  ctx.save();
  ctx.translate(x + w / 2, y + h / 2);
  if (obj.flipX) ctx.scale(-1, 1);
  if (obj.rotation) ctx.rotate(obj.rotation);
  ctx.translate(-w / 2, -h / 2);

  switch (item.category) {
    case 'sculpture':
      drawSculpture(ctx, item, w, h, state.time);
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

// ----------------------------------------------------------------------------
// 1. SCULPTURES (10)
// ----------------------------------------------------------------------------

function drawPlinth(ctx: CanvasRenderingContext2D, w: number, h: number, plinthH: number, color: string, accent: string): void {
  const py = h - plinthH;
  ctx.fillStyle = 'rgba(0,0,0,0.34)';
  ctx.fillRect(4, h - 4, w - 8, 5);
  ctx.fillStyle = color;
  ctx.fillRect(8, py, w - 16, plinthH);
  ctx.fillStyle = 'rgba(255,255,255,0.08)';
  ctx.fillRect(6, py - 4, w - 12, 6);
  ctx.fillStyle = color;
  ctx.fillRect(4, h - 8, w - 8, 8);
  ctx.strokeStyle = accent;
  ctx.lineWidth = 1.4;
  ctx.strokeRect(10.5, py + 4.5, w - 21, plinthH - 13);
  // Gold plaque
  ctx.fillStyle = '#f5b942';
  ctx.fillRect(w * 0.5 - 16, py + plinthH * 0.45, 32, 7);
}

function drawSculpture(
  ctx: CanvasRenderingContext2D,
  item: BunkerCatalogItem,
  w: number,
  h: number,
  t: number,
): void {
  const primary = String(item.styleMeta?.primary ?? '#cbd5e1');
  const accent = String(item.styleMeta?.accent ?? '#f5b942');
  const plinth = String(item.styleMeta?.plinth ?? '#1e293b');
  const cx = w / 2;

  switch (item.id) {
    case 'sculp_maduro_bust': {
      drawPlinth(ctx, w, h, 46, plinth, accent);
      // Broad shoulders & jacket
      ctx.fillStyle = '#334155';
      ctx.beginPath();
      ctx.moveTo(14, h - 48);
      ctx.quadraticCurveTo(cx, h - 88, w - 14, h - 48);
      ctx.closePath();
      ctx.fill();
      // Red ceremonial sash
      ctx.strokeStyle = '#dc2626';
      ctx.lineWidth = 9;
      ctx.beginPath();
      ctx.moveTo(28, h - 72);
      ctx.lineTo(w - 28, h - 48);
      ctx.stroke();
      // Bust head (stone/bronze warm tone)
      ctx.fillStyle = primary;
      ctx.beginPath();
      ctx.ellipse(cx, h - 108, 25, 30, 0, 0, Math.PI * 2);
      ctx.fill();
      // Thick wavy dark hair
      ctx.fillStyle = '#1e1b18';
      ctx.beginPath();
      ctx.arc(cx, h - 118, 26, Math.PI * 0.95, Math.PI * 2.05);
      ctx.fill();
      // Eyes & thick brow
      ctx.fillStyle = '#18181b';
      ctx.fillRect(cx - 14, h - 114, 10, 3);
      ctx.fillRect(cx + 4, h - 114, 10, 3);
      ctx.fillRect(cx - 11, h - 108, 4, 4);
      ctx.fillRect(cx + 7, h - 108, 4, 4);
      // Signature oversized dark handlebar mustache
      ctx.fillStyle = '#111115';
      ctx.beginPath();
      ctx.ellipse(cx, h - 95, 19, 6.5, 0, 0, Math.PI * 2);
      ctx.fill();
      break;
    }

    case 'sculp_trump_gold_bust': {
      drawPlinth(ctx, w, h, 46, plinth, primary);
      // Golden suit shoulders + red tie
      ctx.fillStyle = '#d97706';
      ctx.beginPath();
      ctx.moveTo(14, h - 48);
      ctx.lineTo(24, h - 82);
      ctx.lineTo(w - 24, h - 82);
      ctx.lineTo(w - 14, h - 48);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = '#dc2626';
      ctx.beginPath();
      ctx.moveTo(cx - 5, h - 80);
      ctx.lineTo(cx + 5, h - 80);
      ctx.lineTo(cx + 8, h - 50);
      ctx.lineTo(cx, h - 46);
      ctx.lineTo(cx - 8, h - 50);
      ctx.closePath();
      ctx.fill();
      // 24K gilded face
      ctx.fillStyle = primary;
      ctx.beginPath();
      ctx.ellipse(cx, h - 109, 24, 29, 0, 0, Math.PI * 2);
      ctx.fill();
      // Specular gleam facet
      ctx.fillStyle = accent;
      ctx.beginPath();
      ctx.ellipse(cx - 7, h - 116, 7, 12, -0.2, 0, Math.PI * 2);
      ctx.fill();
      // Dramatic sweeping golden swoop hair
      ctx.fillStyle = '#fde047';
      ctx.beginPath();
      ctx.moveTo(cx - 26, h - 120);
      ctx.quadraticCurveTo(cx - 10, h - 154, cx + 32, h - 134);
      ctx.quadraticCurveTo(cx + 22, h - 116, cx - 18, h - 118);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = '#b45309';
      ctx.lineWidth = 1.6;
      ctx.stroke();
      // Confident brow & smirk
      ctx.fillStyle = '#78350f';
      ctx.fillRect(cx - 12, h - 112, 8, 2.5);
      ctx.fillRect(cx + 4, h - 112, 8, 2.5);
      ctx.fillRect(cx - 6, h - 94, 12, 2.5);
      break;
    }

    case 'sculp_golden_ar': {
      drawPlinth(ctx, w, h, 38, plinth, primary);
      // Twin mounting struts
      ctx.fillStyle = '#b45309';
      ctx.fillRect(w * 0.34, h - 76, 6, 38);
      ctx.fillRect(w * 0.66 - 6, h - 76, 6, 38);
      // Gleaming tilted Golden AR centerpiece
      ctx.save();
      ctx.translate(cx, h - 84);
      ctx.rotate(-0.14);
      drawWeaponIcon(ctx, 'ar', 0, 0, w - 26, 68, '#f5b942');
      // Subtle specular glint line
      const glint = (Math.sin(t * 2.2) * 0.5 + 0.5) * 80 - 40;
      ctx.fillStyle = 'rgba(255,251,235,0.65)';
      ctx.fillRect(glint, -16, 8, 28);
      ctx.restore();
      break;
    }

    case 'sculp_golden_grenade': {
      drawPlinth(ctx, w, h, 38, plinth, primary);
      const gy = h - 82;
      // Colossal gilded frag body
      ctx.fillStyle = primary;
      ctx.beginPath();
      ctx.ellipse(cx, gy, 30, 38, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#92400e';
      ctx.lineWidth = 2;
      ctx.stroke();
      // Waffle fragmentation grooves
      ctx.strokeStyle = 'rgba(120,53,15,0.55)';
      ctx.lineWidth = 1.6;
      for (let i = -2; i <= 2; i++) {
        ctx.beginPath();
        ctx.moveTo(cx - 24, gy + i * 11);
        ctx.lineTo(cx + 24, gy + i * 11);
        ctx.stroke();
      }
      for (let i = -1; i <= 1; i++) {
        ctx.beginPath();
        ctx.moveTo(cx + i * 12, gy - 32);
        ctx.lineTo(cx + i * 12, gy + 32);
        ctx.stroke();
      }
      // Fuse cap, spoon lever & welded ring pin
      ctx.fillStyle = '#fde68a';
      ctx.fillRect(cx - 10, gy - 50, 20, 14);
      ctx.strokeStyle = '#fbbf24';
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.moveTo(cx + 8, gy - 46);
      ctx.lineTo(cx + 34, gy - 34);
      ctx.lineTo(cx + 36, gy + 6);
      ctx.stroke();
      ctx.strokeStyle = '#fef3c7';
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.arc(cx - 16, gy - 44, 8, 0, Math.PI * 2);
      ctx.stroke();
      break;
    }

    case 'sculp_gigachad_bust': {
      drawPlinth(ctx, w, h, 46, plinth, '#94a3b8');
      // Sculpted granite shoulders
      ctx.fillStyle = '#64748b';
      ctx.beginPath();
      ctx.moveTo(12, h - 48);
      ctx.lineTo(24, h - 84);
      ctx.lineTo(w - 24, h - 84);
      ctx.lineTo(w - 12, h - 48);
      ctx.closePath();
      ctx.fill();
      // Monolithic chiseled square jawline
      ctx.fillStyle = primary;
      ctx.beginPath();
      ctx.moveTo(cx - 24, h - 134);
      ctx.lineTo(cx + 24, h - 134);
      ctx.lineTo(cx + 26, h - 98);
      ctx.lineTo(cx + 14, h - 78);
      ctx.lineTo(cx - 14, h - 78);
      ctx.lineTo(cx - 26, h - 98);
      ctx.closePath();
      ctx.fill();
      // Dramatic monochrome shading half
      ctx.fillStyle = 'rgba(15,23,42,0.28)';
      ctx.beginPath();
      ctx.moveTo(cx, h - 134);
      ctx.lineTo(cx + 24, h - 134);
      ctx.lineTo(cx + 26, h - 98);
      ctx.lineTo(cx + 14, h - 78);
      ctx.lineTo(cx, h - 78);
      ctx.closePath();
      ctx.fill();
      // Sculpted swept hair & stubble beard
      ctx.fillStyle = '#334155';
      ctx.beginPath();
      ctx.moveTo(cx - 26, h - 130);
      ctx.lineTo(cx - 18, h - 154);
      ctx.lineTo(cx + 22, h - 148);
      ctx.lineTo(cx + 26, h - 130);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = 'rgba(30,41,59,0.45)';
      ctx.fillRect(cx - 20, h - 96, 40, 16);
      // Stoic eyes
      ctx.fillStyle = '#0f172a';
      ctx.fillRect(cx - 16, h - 118, 12, 3.5);
      ctx.fillRect(cx + 4, h - 118, 12, 3.5);
      break;
    }

    case 'sculp_doge_tactical': {
      drawPlinth(ctx, w, h, 42, plinth, accent);
      // Shiba chest & collar
      ctx.fillStyle = '#d97706';
      ctx.beginPath();
      ctx.ellipse(cx, h - 62, 30, 22, 0, Math.PI, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#15803d';
      ctx.fillRect(cx - 26, h - 68, 52, 8);
      // Shiba head + cheeks
      ctx.fillStyle = primary;
      ctx.beginPath();
      ctx.ellipse(cx, h - 96, 28, 25, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#fef3c7';
      ctx.beginPath();
      ctx.ellipse(cx, h - 88, 22, 14, 0, 0, Math.PI * 2);
      ctx.fill();
      // Pointy ears poking out under helmet
      ctx.fillStyle = '#ca8a04';
      ctx.beginPath();
      ctx.moveTo(cx - 24, h - 112);
      ctx.lineTo(cx - 34, h - 132);
      ctx.lineTo(cx - 12, h - 118);
      ctx.moveTo(cx + 24, h - 112);
      ctx.lineTo(cx + 34, h - 132);
      ctx.lineTo(cx + 12, h - 118);
      ctx.fill();
      // Green combat helmet
      ctx.fillStyle = '#166534';
      ctx.beginPath();
      ctx.arc(cx, h - 106, 28, Math.PI, Math.PI * 2);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = accent;
      ctx.fillRect(cx - 28, h - 110, 56, 5);
      // Side-eye Doge expression + nose
      ctx.fillStyle = '#0f172a';
      ctx.beginPath();
      ctx.arc(cx - 10, h - 98, 3.6, 0, Math.PI * 2);
      ctx.arc(cx + 12, h - 98, 3.6, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(cx - 12, h - 100, 2, 2);
      ctx.fillRect(cx + 10, h - 100, 2, 2);
      ctx.fillStyle = '#111827';
      ctx.beginPath();
      ctx.ellipse(cx + 2, h - 89, 5, 3.5, 0, 0, Math.PI * 2);
      ctx.fill();
      break;
    }

    case 'sculp_diamond_skull': {
      drawPlinth(ctx, w, h, 44, plinth, primary);
      const sy = h - 104;
      // Faceted crystalline cranium
      ctx.fillStyle = '#0284c7';
      ctx.beginPath();
      ctx.moveTo(cx - 28, sy - 20);
      ctx.lineTo(cx, sy - 42);
      ctx.lineTo(cx + 28, sy - 20);
      ctx.lineTo(cx + 24, sy + 14);
      ctx.lineTo(cx + 14, sy + 36);
      ctx.lineTo(cx - 14, sy + 36);
      ctx.lineTo(cx - 24, sy + 14);
      ctx.closePath();
      ctx.fill();
      // Bright diamond facets
      ctx.fillStyle = primary;
      ctx.beginPath();
      ctx.moveTo(cx - 28, sy - 20);
      ctx.lineTo(cx, sy - 42);
      ctx.lineTo(cx, sy + 6);
      ctx.lineTo(cx - 24, sy + 14);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = accent;
      ctx.beginPath();
      ctx.moveTo(cx - 16, sy - 26);
      ctx.lineTo(cx, sy - 40);
      ctx.lineTo(cx + 12, sy - 22);
      ctx.lineTo(cx - 4, sy - 10);
      ctx.closePath();
      ctx.fill();
      // Dark eye sockets & jaw teeth
      ctx.fillStyle = '#082f49';
      ctx.beginPath();
      ctx.moveTo(cx - 19, sy - 4);
      ctx.lineTo(cx - 5, sy - 8);
      ctx.lineTo(cx - 7, sy + 6);
      ctx.lineTo(cx - 18, sy + 5);
      ctx.closePath();
      ctx.moveTo(cx + 19, sy - 4);
      ctx.lineTo(cx + 5, sy - 8);
      ctx.lineTo(cx + 7, sy + 6);
      ctx.lineTo(cx + 18, sy + 5);
      ctx.closePath();
      ctx.fill();
      for (let i = -2; i <= 2; i++) {
        ctx.fillRect(cx + i * 5 - 1, sy + 20, 2, 12);
      }
      break;
    }

    case 'sculp_streka_fist': {
      drawPlinth(ctx, w, h, 46, plinth, primary);
      const pulse = 0.55 + 0.45 * Math.sin(t * 4.2);
      // Armored forearm cuff
      ctx.fillStyle = '#1f2937';
      ctx.fillRect(cx - 22, h - 88, 44, 42);
      ctx.strokeStyle = accent;
      ctx.lineWidth = 2;
      ctx.strokeRect(cx - 22, h - 88, 44, 42);
      // Hexagonal golden gauntlet fist
      ctx.fillStyle = primary;
      ctx.beginPath();
      ctx.moveTo(cx - 32, h - 88);
      ctx.lineTo(cx - 36, h - 134);
      ctx.lineTo(cx - 18, h - 156);
      ctx.lineTo(cx + 22, h - 156);
      ctx.lineTo(cx + 36, h - 132);
      ctx.lineTo(cx + 30, h - 88);
      ctx.closePath();
      ctx.fill();
      // Knuckle ridges & thumb armor
      ctx.strokeStyle = '#78350f';
      ctx.lineWidth = 2.4;
      for (let k = 0; k < 3; k++) {
        ctx.beginPath();
        ctx.moveTo(cx - 18 + k * 17, h - 154);
        ctx.lineTo(cx - 18 + k * 17, h - 118);
        ctx.stroke();
      }
      ctx.fillStyle = '#fde68a';
      ctx.fillRect(cx - 30, h - 118, 44, 14);
      // Glowing cyan plasma seam
      ctx.strokeStyle = `rgba(34,211,238,${pulse.toFixed(2)})`;
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.moveTo(cx - 28, h - 136);
      ctx.lineTo(cx + 28, h - 136);
      ctx.stroke();
      break;
    }

    case 'sculp_trollface_monolith': {
      drawPlinth(ctx, w, h, 36, plinth, '#64748b');
      // Towering matte-black basalt slab
      ctx.fillStyle = '#111318';
      ctx.beginPath();
      ctx.moveTo(16, h - 38);
      ctx.lineTo(22, 16);
      ctx.lineTo(w - 22, 16);
      ctx.lineTo(w - 16, h - 38);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = '#475569';
      ctx.lineWidth = 2;
      ctx.stroke();
      // Iconic mischievous etched grin
      const fy = h * 0.44;
      ctx.fillStyle = '#f8fafc';
      ctx.beginPath();
      ctx.ellipse(cx, fy, 26, 20, -0.06, 0, Math.PI * 2);
      ctx.fill();
      // Wide toothy smirk
      ctx.fillStyle = '#09090b';
      ctx.beginPath();
      ctx.moveTo(cx - 21, fy + 2);
      ctx.quadraticCurveTo(cx + 2, fy + 18, cx + 22, fy - 2);
      ctx.quadraticCurveTo(cx + 4, fy + 8, cx - 21, fy + 2);
      ctx.fill();
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(cx - 12, fy + 5, 24, 3);
      // Squinting eyes
      ctx.strokeStyle = '#09090b';
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.moveTo(cx - 16, fy - 6);
      ctx.lineTo(cx - 4, fy - 8);
      ctx.moveTo(cx + 4, fy - 9);
      ctx.lineTo(cx + 17, fy - 6);
      ctx.stroke();
      break;
    }

    case 'sculp_golden_nuke': {
      drawPlinth(ctx, w, h, 36, plinth, accent);
      // Steel launch cradle struts
      ctx.fillStyle = '#334155';
      ctx.fillRect(20, h - 72, 10, 36);
      ctx.fillRect(w - 30, h - 72, 10, 36);
      // Upright tail fins
      ctx.fillStyle = '#b91c1c';
      ctx.beginPath();
      ctx.moveTo(cx - 24, h - 42);
      ctx.lineTo(cx - 38, h - 38);
      ctx.lineTo(cx - 22, h - 76);
      ctx.moveTo(cx + 24, h - 42);
      ctx.lineTo(cx + 38, h - 38);
      ctx.lineTo(cx + 22, h - 76);
      ctx.fill();
      // Chrome & gold warhead body
      ctx.fillStyle = primary;
      ctx.beginPath();
      ctx.moveTo(cx - 24, h - 42);
      ctx.lineTo(cx - 24, 62);
      ctx.quadraticCurveTo(cx - 24, 14, cx, 10);
      ctx.quadraticCurveTo(cx + 24, 14, cx + 24, 62);
      ctx.lineTo(cx + 24, h - 42);
      ctx.closePath();
      ctx.fill();
      // Hazard red band & trefoil badge
      ctx.fillStyle = '#dc2626';
      ctx.fillRect(cx - 24, 58, 48, 14);
      ctx.fillStyle = '#18181b';
      ctx.beginPath();
      ctx.arc(cx, 102, 14, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#facc15';
      for (let i = 0; i < 3; i++) {
        const a = (i * Math.PI * 2) / 3 - Math.PI / 2;
        ctx.beginPath();
        ctx.moveTo(cx, 102);
        ctx.arc(cx, 102, 11, a - 0.45, a + 0.45);
        ctx.closePath();
        ctx.fill();
      }
      ctx.fillStyle = '#18181b';
      ctx.beginPath();
      ctx.arc(cx, 102, 3.2, 0, Math.PI * 2);
      ctx.fill();
      break;
    }

    default: {
      drawPlinth(ctx, w, h, 40, plinth, primary);
      ctx.fillStyle = primary;
      ctx.fillRect(w * 0.25, 18, w * 0.5, h - 62);
      break;
    }
  }
}

// ----------------------------------------------------------------------------
// 2. EARNED RANK & ACHIEVEMENT TROPHIES (18)
// ----------------------------------------------------------------------------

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
    // Trophy stem
    ctx.fillStyle = primary;
    ctx.fillRect(cx - 5, py - 14, 10, 14);
    ctx.fillRect(cx - 12, py - 5, 24, 5);

    // Sweeping wings for Platinum / Diamond / Legend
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

    // Chalice cup body
    ctx.fillStyle = primary;
    ctx.beginPath();
    ctx.moveTo(cx - 18, emblemY - 16);
    ctx.lineTo(cx + 18, emblemY - 16);
    ctx.quadraticCurveTo(cx + 15, emblemY + 12, cx, emblemY + 18);
    ctx.quadraticCurveTo(cx - 15, emblemY + 12, cx - 18, emblemY - 16);
    ctx.closePath();
    ctx.fill();

    // Cup handles
    ctx.strokeStyle = accent;
    ctx.lineWidth = 2.6;
    ctx.beginPath();
    ctx.arc(cx - 18, emblemY - 4, 7, Math.PI * 0.5, Math.PI * 1.5);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(cx + 18, emblemY - 4, 7, -Math.PI * 0.5, Math.PI * 0.5);
    ctx.stroke();

    // Highlight stripe & top crown for Gold/Diamond/Legend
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

  // Achievement Trophies (12 distinct iconic emblems)
  ctx.fillStyle = '#334155';
  ctx.fillRect(cx - 3, py - 10, 6, 10);

  switch (item.id) {
    case 'trophy_first_blood': {
      // Crimson ceremonial dagger standing upright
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
      // Crested shield & helm emblem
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
      // Violet crescent scythe & skull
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
      // Glowing crimson sniper crosshair reticle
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
      // Contained radioactive nuclear core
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
      // Gleaming 5-point gold crown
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
      // Dual-tone cyan/magenta faceted crystal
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
      // Red/Blue split vanguard pennant on gold pole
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
      // Emerald parachute canopy over supply crate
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
      // Swept cyan wings + orange twin jets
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
      // 24K mini vault door with spoked wheel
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
      // Cyan drafting blueprint frame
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

// ----------------------------------------------------------------------------
// 3. FURNITURE & INTERACTIVE PROPS (14)
// ----------------------------------------------------------------------------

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
      // Steel bunk legs & headboard
      ctx.fillStyle = '#1e293b';
      ctx.fillRect(4, 8, 8, h - 8);
      ctx.fillRect(w - 12, 22, 8, h - 22);
      ctx.fillRect(4, h - 20, w - 8, 8);
      // Mattress
      ctx.fillStyle = primary;
      ctx.fillRect(12, 22 + dip, w - 24, 24 - dip * 0.5);
      // Pillow & amber tactical blanket stripe
      ctx.fillStyle = '#cbd5e1';
      ctx.fillRect(16, 14 + dip, 28, 11);
      ctx.fillStyle = accent;
      ctx.fillRect(w * 0.45, 22 + dip, w * 0.42, 22 - dip * 0.5);
      break;
    }

    case 'furn_luxury_bed': {
      const dip = flex * 9;
      // Ornate gilded headboard & posts
      ctx.fillStyle = '#450a0a';
      ctx.fillRect(4, 4, 18, h - 4);
      ctx.strokeStyle = accent;
      ctx.lineWidth = 2;
      ctx.strokeRect(5, 5, 16, h - 18);
      ctx.fillStyle = '#292524';
      ctx.fillRect(4, h - 22, w - 8, 22);
      // Plush crimson velvet mattress & gold trim
      ctx.fillStyle = primary;
      ctx.fillRect(20, 24 + dip, w - 28, 32 - dip * 0.5);
      ctx.fillStyle = accent;
      ctx.fillRect(20, 24 + dip, w - 28, 5);
      // Dual plush pillows
      ctx.fillStyle = '#fef3c7';
      ctx.fillRect(24, 12 + dip, 30, 14);
      ctx.fillRect(44, 16 + dip, 24, 10);
      break;
    }

    case 'furn_trampoline': {
      const dip = flex * 11;
      // Heavy steel angled legs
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
      // Kinetic bounce mat (flexes down on jump!)
      ctx.fillStyle = '#0f172a';
      ctx.beginPath();
      ctx.moveTo(6, 12);
      ctx.quadraticCurveTo(w / 2, 12 + dip * 2, w - 6, 12);
      ctx.lineTo(w - 6, 22);
      ctx.quadraticCurveTo(w / 2, 22 + dip * 2, 6, 22);
      ctx.closePath();
      ctx.fill();
      // Glowing cyan kinetic rim + upward chevron indicator
      ctx.strokeStyle = primary;
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(8, 13);
      ctx.quadraticCurveTo(w / 2, 13 + dip * 2, w - 8, 13);
      ctx.stroke();
      // Subtle floating upward chevron above pad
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
      // Steel legs
      ctx.fillStyle = '#64748b';
      ctx.fillRect(10, h - 10, 8, 10);
      ctx.fillRect(w - 18, h - 10, 8, 10);
      // Backrest & seat frame
      ctx.fillStyle = primary;
      ctx.fillRect(8, 10, w - 16, h - 22);
      // 3 stitched cushions
      ctx.fillStyle = '#2d3748';
      const cw = (w - 40) / 3;
      for (let i = 0; i < 3; i++) {
        ctx.fillRect(20 + i * cw + 2, 34, cw - 4, 22);
        ctx.strokeStyle = 'rgba(255,255,255,0.08)';
        ctx.strokeRect(20 + i * cw + 2, 14, cw - 4, 18);
      }
      // Armrests
      ctx.fillStyle = '#111827';
      ctx.fillRect(2, 22, 18, h - 30);
      ctx.fillRect(w - 20, 22, 18, h - 30);
      break;
    }

    case 'furn_arcade_cabinet': {
      // Classic arcade body silhouette
      ctx.fillStyle = '#1e1b4b';
      ctx.fillRect(6, 0, w - 12, h);
      ctx.strokeStyle = primary;
      ctx.lineWidth = 2.5;
      ctx.strokeRect(6, 1, w - 12, h - 2);
      // Glowing marquee header
      ctx.fillStyle = accent;
      ctx.fillRect(12, 8, w - 24, 18);
      ctx.fillStyle = '#ffffff';
      ctx.font = '700 8px "Chakra Petch", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('STREKA', w / 2, 20);
      // Animated CRT screen
      ctx.fillStyle = '#090d16';
      ctx.fillRect(12, 32, w - 24, 42);
      const px = 18 + ((t * 40) % (w - 40));
      ctx.fillStyle = '#22d3ee';
      ctx.fillRect(px, 46, 8, 8);
      ctx.fillStyle = '#facc15';
      ctx.fillRect(w - px, 58, 6, 6);
      // Control deck with joystick & buttons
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
      // Coin slot
      ctx.fillStyle = '#ef4444';
      ctx.fillRect(w / 2 - 10, 108, 8, 10);
      ctx.fillRect(w / 2 + 2, 108, 8, 10);
      break;
    }

    case 'furn_gaming_pc_desk': {
      // Desk legs & tabletop
      ctx.fillStyle = '#1f2937';
      ctx.fillRect(8, 54, 10, h - 54);
      ctx.fillRect(w - 18, 54, 10, h - 54);
      ctx.fillStyle = primary;
      ctx.fillRect(2, 48, w - 4, 10);
      ctx.fillStyle = accent;
      ctx.fillRect(2, 56, w - 4, 2);
      // Triple glowing monitors
      const monW = 36;
      for (let m = 0; m < 3; m++) {
        const mx = 10 + m * (monW + 4);
        ctx.fillStyle = '#090d16';
        ctx.fillRect(mx, 10, monW, 28);
        ctx.strokeStyle = '#475569';
        ctx.lineWidth = 1.5;
        ctx.strokeRect(mx, 10, monW, 28);
        // Animated monitor bar
        ctx.fillStyle = m === 1 ? '#22d3ee' : '#a855f7';
        const bh = 8 + Math.sin(t * 4 + m * 2) * 5;
        ctx.fillRect(mx + 4, 34 - bh, monW - 8, bh);
        ctx.fillStyle = '#334155';
        ctx.fillRect(mx + monW / 2 - 3, 38, 6, 10);
      }
      // Glass RGB PC Tower on right side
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
      // Heavy vault door inset
      ctx.fillStyle = '#1e293b';
      ctx.fillRect(16, 16, w - 32, h - 28);
      // Spoked gold vault wheel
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
      // Green security LED keypad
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
      // Arched retro jukebox silhouette
      ctx.fillStyle = primary;
      ctx.beginPath();
      ctx.arc(w / 2, 34, w / 2 - 4, Math.PI, Math.PI * 2);
      ctx.lineTo(w - 4, h);
      ctx.lineTo(4, h);
      ctx.closePath();
      ctx.fill();
      // Glowing neon arch trim
      ctx.strokeStyle = playing ? '#ec4899' : accent;
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.arc(w / 2, 34, w / 2 - 7, Math.PI, Math.PI * 2);
      ctx.stroke();
      // Equalizer display window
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
      // Speaker grille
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
      // Status LED matching active lighting preset
      ctx.fillStyle = activeLight.accentColor;
      ctx.beginPath();
      ctx.arc(w / 2, 18, 6, 0, Math.PI * 2);
      ctx.fill();
      // Industrial breaker switch slot + lever
      ctx.fillStyle = '#090d14';
      ctx.fillRect(w / 2 - 7, 32, 14, 32);
      ctx.fillStyle = '#cbd5e1';
      ctx.fillRect(w / 2 - 11, 40, 22, 10);
      ctx.fillStyle = accent;
      ctx.fillRect(w / 2 - 9, 42, 18, 6);
      break;
    }

    case 'furn_mannequin': {
      // Illuminated armor pedestal
      ctx.fillStyle = '#1e293b';
      ctx.fillRect(6, h - 22, w - 12, 22);
      ctx.fillStyle = accent;
      ctx.fillRect(10, h - 24, w - 20, 3);
      // Subtle upward showcase beam
      ctx.fillStyle = 'rgba(245,185,66,0.09)';
      ctx.beginPath();
      ctx.moveTo(14, h - 24);
      ctx.lineTo(w - 14, h - 24);
      ctx.lineTo(w - 4, 8);
      ctx.lineTo(4, 8);
      ctx.closePath();
      ctx.fill();
      // Actual Stickman rendered wearing owner's skin!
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
      // Glass display window with colorful nitro-cola cans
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
      // Keypad & glowing NITRO label
      ctx.fillStyle = '#1e293b';
      ctx.fillRect(w - 20, 26, 12, 42);
      ctx.fillStyle = '#38bdf8';
      ctx.fillRect(w - 18, 30, 8, 8);
      // Dispenser chute
      ctx.fillStyle = '#090d14';
      ctx.fillRect(12, h - 34, w - 24, 22);
      break;
    }

    case 'furn_weight_bench': {
      // Bench legs & padded cushion
      ctx.fillStyle = '#475569';
      ctx.fillRect(14, h - 32, 8, 32);
      ctx.fillRect(w - 30, h - 32, 8, 32);
      ctx.fillStyle = '#1e293b';
      ctx.fillRect(10, h - 42, w - 32, 12);
      // Upright barbell rack
      ctx.fillStyle = '#64748b';
      ctx.fillRect(w - 34, 18, 8, h - 18);
      // Barbell bar & heavy weighted plates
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
      // Heavy pedestal base & beveled tabletop
      ctx.fillStyle = '#1e293b';
      ctx.fillRect(36, h - 44, w - 72, 44);
      ctx.fillStyle = primary;
      ctx.fillRect(6, h - 54, w - 12, 16);
      ctx.strokeStyle = accent;
      ctx.lineWidth = 2;
      ctx.strokeRect(6, h - 54, w - 12, 16);
      // Animated holographic wireframe projection above table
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
      // Pulsing tactical objective dots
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

// ----------------------------------------------------------------------------
// 4. WEAPON RACKS (15 — Actual drawWeaponIcon!)
// ----------------------------------------------------------------------------

function drawWeaponRack(
  ctx: CanvasRenderingContext2D,
  item: BunkerCatalogItem,
  w: number,
  h: number,
  t: number,
): void {
  const accent = String(item.styleMeta?.accent ?? '#f5b942');

  // Tactical dark steel pegboard backing
  ctx.fillStyle = '#111620';
  ctx.fillRect(0, 0, w, h);
  ctx.strokeStyle = '#334155';
  ctx.lineWidth = 2;
  ctx.strokeRect(1, 1, w - 2, h - 2);

  // Pegboard perforation dots
  ctx.fillStyle = 'rgba(148,163,184,0.16)';
  for (let gx = 10; gx < w - 8; gx += 12) {
    for (let gy = 14; gy < h - 16; gy += 12) {
      ctx.fillRect(gx, gy, 2, 2);
    }
  }

  // Tier LED accent bar along top edge
  ctx.fillStyle = accent;
  ctx.fillRect(4, 4, w - 8, 3);

  // Mounting hooks
  ctx.fillStyle = '#64748b';
  ctx.fillRect(w * 0.28, h * 0.52, 4, 8);
  ctx.fillRect(w * 0.72 - 4, h * 0.52, 4, 8);

  // Actual crisp Streka weapon silhouette via drawWeaponIcon!
  if (item.weaponId) {
    drawWeaponIcon(ctx, item.weaponId, w / 2, h * 0.48, w - 18, h - 28, 'rich', undefined, t);
  }

  // Bottom nameplate strip
  ctx.fillStyle = 'rgba(7,10,16,0.85)';
  ctx.fillRect(4, h - 15, w - 8, 11);
  ctx.font = '700 7.5px "Chakra Petch", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#e2e8f0';
  const shortName = item.weaponId ? WEAPONS[item.weaponId].name.toUpperCase() : item.name.toUpperCase();
  ctx.fillText(shortName.slice(0, 18), w / 2, h - 9.5);
}

// ----------------------------------------------------------------------------
// 5. SHOOTING-RANGE KIT (9)
// ----------------------------------------------------------------------------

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
      // Steel tripod base
      ctx.fillStyle = '#334155';
      ctx.fillRect(8, h - 10, w - 16, 10);
      ctx.fillRect(cx - 4, h - 54, 8, 46);
      // Target board with hit wobble
      ctx.save();
      ctx.translate(cx, h - 50);
      ctx.rotate(wobble);
      const boardW = w - 12;
      const boardH = h - 52;
      ctx.fillStyle = flash > 0 ? '#fecaca' : '#f8fafc';
      ctx.fillRect(-boardW / 2, -boardH, boardW, boardH);
      ctx.strokeStyle = '#334155';
      ctx.lineWidth = 2;
      ctx.strokeRect(-boardW / 2, -boardH, boardW, boardH);
      // Concentric bullseye rings
      const by = -boardH * 0.56;
      ctx.fillStyle = '#ef4444';
      ctx.beginPath();
      ctx.arc(0, by, 21, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#f8fafc';
      ctx.beginPath();
      ctx.arc(0, by, 14, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#ef4444';
      ctx.beginPath();
      ctx.arc(0, by, 8, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#facc15';
      ctx.beginPath();
      ctx.arc(0, by, 3.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
      break;
    }

    case 'range_target_moving': {
      // Horizontal motorized steel track rail
      ctx.fillStyle = '#1e293b';
      ctx.fillRect(0, h - 14, w, 14);
      ctx.fillStyle = '#475569';
      ctx.fillRect(4, h - 10, w - 8, 4);
      // Track end bumpers
      ctx.fillStyle = '#f59e0b';
      ctx.fillRect(0, h - 22, 8, 22);
      ctx.fillRect(w - 8, h - 22, 8, 22);
      // Live sliding carriage at movingOffsetX
      const offX = propVis ? propVis.movingOffsetX : (w - 56) * 0.5;
      const carCx = 28 + offX;
      ctx.save();
      ctx.translate(carCx, h - 14);
      ctx.rotate(wobble);
      // Motorized trolley
      ctx.fillStyle = '#38bdf8';
      ctx.fillRect(-16, -8, 32, 8);
      ctx.fillStyle = '#64748b';
      ctx.fillRect(-3, -38, 6, 30);
      // Silhouette target board
      ctx.fillStyle = flash > 0 ? '#fecaca' : '#e2e8f0';
      ctx.fillRect(-20, -104, 40, 68);
      ctx.strokeStyle = '#0f172a';
      ctx.lineWidth = 2;
      ctx.strokeRect(-20, -104, 40, 68);
      // Bullseye rings on moving target
      ctx.fillStyle = '#ef4444';
      ctx.beginPath();
      ctx.arc(0, -76, 15, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#f8fafc';
      ctx.beginPath();
      ctx.arc(0, -76, 9, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#facc15';
      ctx.beginPath();
      ctx.arc(0, -76, 3.8, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
      break;
    }

    case 'range_dps_dummy': {
      // Weighted steel base plate
      ctx.fillStyle = '#1e293b';
      ctx.fillRect(8, h - 12, w - 16, 12);
      ctx.fillStyle = '#f59e0b';
      ctx.fillRect(14, h - 15, w - 28, 3);
      // Spring-mounted ballistic stickman dummy
      ctx.save();
      ctx.translate(cx, h - 14);
      ctx.rotate(wobble);
      // Coil spring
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
      // Legs & Torso armor
      ctx.strokeStyle = darkCol;
      ctx.lineWidth = 6;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(-10, -22);
      ctx.lineTo(-5, -48);
      ctx.lineTo(5, -48);
      ctx.lineTo(10, -22);
      ctx.stroke();
      // Ballistic torso vest
      ctx.fillStyle = bodyCol;
      ctx.fillRect(-15, -86, 30, 40);
      ctx.strokeStyle = '#0f172a';
      ctx.lineWidth = 2;
      ctx.strokeRect(-15, -86, 30, 40);
      // Cyan crash-test cross on chest
      ctx.fillStyle = '#0f172a';
      ctx.fillRect(-15, -72, 30, 6);
      ctx.fillStyle = '#22d3ee';
      ctx.beginPath();
      ctx.arc(0, -69, 6, 0, Math.PI * 2);
      ctx.fill();
      // Dummy arms
      ctx.strokeStyle = darkCol;
      ctx.lineWidth = 5;
      ctx.beginPath();
      ctx.moveTo(-16, -82);
      ctx.lineTo(-26, -54);
      ctx.moveTo(16, -82);
      ctx.lineTo(26, -54);
      ctx.stroke();
      // Crash-test head with black/yellow quadrant mark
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
      // Stacked burlap sandbags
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
      // Plywood shoot-house partition with peek window cutout
      ctx.fillStyle = '#78350f';
      ctx.fillRect(4, 0, w - 8, h);
      ctx.fillStyle = '#92400e';
      ctx.fillRect(8, 4, w - 16, h - 8);
      // Peek cutout
      ctx.fillStyle = 'rgba(0,0,0,0.45)';
      ctx.fillRect(10, 42, w - 20, 42);
      ctx.strokeStyle = '#d97706';
      ctx.lineWidth = 2;
      ctx.strokeRect(10, 42, w - 20, 42);
      // Base stabilization foot
      ctx.fillStyle = '#451a03';
      ctx.fillRect(0, h - 10, w, 10);
      break;
    }

    case 'range_explosive_barrel': {
      if (propVis?.detonated) {
        // Scorched crater mark + circular respawn ring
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
      // Intact bright red explosive barrel
      ctx.fillStyle = flash > 0 ? '#ffffff' : '#dc2626';
      ctx.beginPath();
      ctx.roundRect(6, 4, w - 12, h - 4, 6);
      ctx.fill();
      // Ribbed steel bands
      ctx.fillStyle = '#991b1b';
      ctx.fillRect(4, 18, w - 8, 6);
      ctx.fillRect(4, h - 24, w - 8, 6);
      // Hazard yellow warning band & flame icon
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
      // Hinged steel base
      ctx.fillStyle = '#334155';
      ctx.fillRect(4, h - 12, w - 8, 12);
      const tilt = propVis ? propVis.knockAngle : 0;
      ctx.save();
      ctx.translate(cx, h - 10);
      ctx.rotate(tilt);
      // AR500 reactive steel popper plate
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
      // Gold center hit zone
      ctx.fillStyle = '#f5b942';
      ctx.beginPath();
      ctx.arc(0, -82, 6, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      // Subtle reset progress bar when knocked down
      if (propVis?.knockedDown) {
        ctx.fillStyle = 'rgba(15,23,42,0.8)';
        ctx.fillRect(6, h - 22, w - 12, 5);
        ctx.fillStyle = '#f5b942';
        ctx.fillRect(6, h - 22, (w - 12) * clamp(propVis.resetProgress, 0, 1), 5);
      }
      break;
    }

    case 'range_ballistic_shield': {
      // Heavy steel base + armored side frame
      ctx.fillStyle = '#334155';
      ctx.fillRect(0, h - 14, w, 14);
      ctx.fillRect(2, 4, 6, h - 18);
      ctx.fillRect(w - 8, 4, 6, h - 18);
      ctx.fillRect(2, 4, w - 4, 6);
      // Translucent cyan armored ballistic glass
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
      // Olive military ammo resupply chest
      ctx.fillStyle = '#3f6212';
      ctx.fillRect(4, 8, w - 8, h - 8);
      ctx.fillStyle = '#4d7c0f';
      ctx.fillRect(2, 4, w - 4, 14);
      ctx.strokeStyle = '#1a2e05';
      ctx.lineWidth = 2;
      ctx.strokeRect(4, 8, w - 8, h - 8);
      // Yellow stencil stripes & latches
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
// STICKMEN, SPARRING AURA & COMBAT FX
// ============================================================================

function drawBunkerCharacter(
  ctx: CanvasRenderingContext2D,
  ch: BunkerRenderCharacter,
  time: number,
): void {
  const s = ch.stickman;

  // Subtle sparring aura ring beneath feet & overhead badge when sparring is ON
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

  // Compact sparring tag or owner crown micro-indicator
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
  // Blast rings (explosive barrel / GL / RPG)
  for (const br of state.blastRings) {
    const u = 1 - br.life / br.maxLife;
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

  // Bullet tracers
  ctx.save();
  ctx.lineCap = 'round';
  for (const tr of state.tracers) {
    const a = clamp(tr.life / tr.maxLife, 0, 1);
    ctx.globalAlpha = a;
    ctx.strokeStyle = tr.color;
    ctx.lineWidth = tr.width;
    ctx.beginPath();
    ctx.moveTo(tr.x0, tr.y0);
    ctx.lineTo(tr.x1, tr.y1);
    ctx.stroke();
  }
  ctx.restore();

  // Muzzle flashes
  for (const mf of state.muzzleFlashes) {
    const a = clamp(mf.life / mf.maxLife, 0, 1);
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

  // Sparks
  ctx.save();
  for (const sp of state.sparks) {
    const a = clamp(sp.life / sp.maxLife, 0, 1);
    ctx.globalAlpha = a;
    ctx.fillStyle = sp.color;
    ctx.fillRect(sp.x - sp.size * 0.5, sp.y - sp.size * 0.5, sp.size, sp.size);
  }
  ctx.restore();

  // Floating damage numbers
  ctx.save();
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (const fn of state.floatingNumbers) {
    const a = clamp(fn.life / fn.maxLife, 0, 1);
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

// ============================================================================
// LIGHTING PRESET OVERLAYS (Zero shadowBlur — crisp alpha strips & cones)
// ============================================================================

function drawLightingOverlay(
  ctx: CanvasRenderingContext2D,
  state: BunkerRenderState,
  fw: number,
  fh: number,
  lighting: BunkerLightingPreset,
): void {
  const t = state.time;

  // Ambient tint wash (subtle, keeps stickmen and props crisp)
  let ambientAlpha = lighting.ambientAlpha * 0.55;
  if (lighting.id === 'alarm') {
    ambientAlpha = 0.14 + 0.16 * (0.5 + 0.5 * Math.sin(t * 5.2));
  }
  if (ambientAlpha > 0.01) {
    ctx.fillStyle = lighting.ambientTint;
    ctx.globalAlpha = ambientAlpha;
    ctx.fillRect(0, 0, fw, fh);
    ctx.globalAlpha = 1;
  }

  // Overhead light fixtures & downward light cones (zero shadowBlur!)
  const fixtures = [260, 560, 860, 1160, 1420];
  for (let i = 0; i < fixtures.length; i++) {
    const lx = fixtures[i];
    if (lx > fw - 60) continue;

    let barColor = lighting.accentColor;
    let coneAlpha = 0.09;

    if (lighting.id === 'neon') {
      barColor = i % 2 === 0 ? '#ec4899' : '#22d3ee';
      coneAlpha = 0.11;
    } else if (lighting.id === 'alarm') {
      const pulse = 0.5 + 0.5 * Math.sin(t * 5.2 + i * 0.6);
      coneAlpha = 0.05 + pulse * 0.13;
    } else if (lighting.id === 'cyber_pulse') {
      const wave = 0.5 + 0.5 * Math.sin(t * 3.4 - i * 0.9);
      coneAlpha = 0.06 + wave * 0.11;
    } else if (lighting.id === 'spotlight') {
      coneAlpha = 0.14;
    }

    // Ceiling fixture housing + bright tube
    ctx.fillStyle = '#0f172a';
    ctx.fillRect(lx - 34, 0, 68, 7);
    ctx.fillStyle = barColor;
    ctx.fillRect(lx - 28, 5, 56, 3.5);

    // Lightweight translucent trapezoid cone
    ctx.fillStyle = barColor;
    ctx.globalAlpha = coneAlpha;
    ctx.beginPath();
    ctx.moveTo(lx - 26, 8);
    ctx.lineTo(lx + 26, 8);
    ctx.lineTo(lx + (lighting.id === 'spotlight' ? 92 : 128), fh);
    ctx.lineTo(lx - (lighting.id === 'spotlight' ? 92 : 128), fh);
    ctx.closePath();
    ctx.fill();
    ctx.globalAlpha = 1;
  }

  // Extra museum spotlight beams directly over trophies & sculptures in spotlight mode
  if (lighting.id === 'spotlight') {
    ctx.fillStyle = '#fde047';
    ctx.globalAlpha = 0.08;
    for (const obj of state.objects) {
      if (obj.floor !== state.floor) continue;
      const item = BUNKER_CATALOG_MAP[obj.itemId];
      if (!item || (item.category !== 'trophy' && item.category !== 'sculpture')) continue;
      const ox = obj.x + obj.width / 2;
      ctx.beginPath();
      ctx.moveTo(ox - 16, 0);
      ctx.lineTo(ox + 16, 0);
      ctx.lineTo(ox + obj.width * 0.72, obj.y + obj.height);
      ctx.lineTo(ox - obj.width * 0.72, obj.y + obj.height);
      ctx.closePath();
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }
}

// ============================================================================
// EDITOR OVERLAYS & WORLD-SPACE [E] INTERACT PROMPT
// ============================================================================

function drawEditorGrid(
  ctx: CanvasRenderingContext2D,
  fw: number,
  fh: number,
  gridSize: number,
  accent: string,
): void {
  const step = Math.max(8, gridSize);
  ctx.save();
  ctx.lineWidth = 1;
  ctx.strokeStyle = 'rgba(255,255,255,0.05)';
  ctx.beginPath();
  for (let x = step; x < fw; x += step) {
    ctx.moveTo(x + 0.5, 0);
    ctx.lineTo(x + 0.5, fh);
  }
  for (let y = step; y < fh; y += step) {
    ctx.moveTo(0, y + 0.5);
    ctx.lineTo(fw, y + 0.5);
  }
  ctx.stroke();

  // Major 64px grid lines
  const major = step * 4;
  ctx.strokeStyle = accent;
  ctx.globalAlpha = 0.12;
  ctx.beginPath();
  for (let x = major; x < fw; x += major) {
    ctx.moveTo(x + 0.5, 0);
    ctx.lineTo(x + 0.5, fh);
  }
  for (let y = major; y < fh; y += major) {
    ctx.moveTo(0, y + 0.5);
    ctx.lineTo(fw, y + 0.5);
  }
  ctx.stroke();
  ctx.restore();
}

function drawEditorOverlays(
  ctx: CanvasRenderingContext2D,
  state: BunkerRenderState,
  fw: number,
  fh: number,
): void {
  // Subtle room boundary guide in Build Mode
  ctx.save();
  ctx.strokeStyle = 'rgba(34,211,238,0.35)';
  ctx.lineWidth = 1.5;
  ctx.setLineDash([8, 6]);
  ctx.strokeRect(1, 1, fw - 2, fh - 2);
  ctx.setLineDash([]);

  // Selection outline + corner handles around selectedUid
  if (state.editor.selectedUid) {
    const sel = state.objects.find(
      (o) => o.uid === state.editor.selectedUid && o.floor === state.floor,
    );
    if (sel) {
      ctx.strokeStyle = '#f5b942';
      ctx.lineWidth = 2.2;
      ctx.strokeRect(sel.x - 2, sel.y - 2, sel.width + 4, sel.height + 4);

      // 4 crisp corner handles
      const hs = 7;
      ctx.fillStyle = '#fef08a';
      ctx.strokeStyle = '#0f172a';
      ctx.lineWidth = 1.2;
      const corners = [
        [sel.x - 2, sel.y - 2],
        [sel.x + sel.width + 2, sel.y - 2],
        [sel.x - 2, sel.y + sel.height + 2],
        [sel.x + sel.width + 2, sel.y + sel.height + 2],
      ];
      for (const [cx, cy] of corners) {
        ctx.fillRect(cx - hs / 2, cy - hs / 2, hs, hs);
        ctx.strokeRect(cx - hs / 2, cy - hs / 2, hs, hs);
      }

      // Selected item label tag
      const item = BUNKER_CATALOG_MAP[sel.itemId];
      if (item) {
        const tag = `${item.name}  [F] Flip • [Del] Remove`;
        ctx.font = '700 10px "Chakra Petch", sans-serif';
        const tw = ctx.measureText(tag).width + 14;
        const tx = clamp(sel.x + sel.width / 2, tw / 2 + 6, fw - tw / 2 - 6);
        const ty = Math.max(18, sel.y - 16);
        ctx.fillStyle = 'rgba(10,14,22,0.9)';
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

  // Placement ghost preview at cursor world coords
  if (state.ghostPreview) {
    const ghost = state.ghostPreview;
    const item = BUNKER_CATALOG_MAP[ghost.itemId];
    if (item && item.category !== 'theme') {
      const dummyObj: BunkerPlacedObject = {
        uid: '__ghost__',
        itemId: item.id,
        floor: state.floor,
        x: ghost.x,
        y: ghost.y,
        width: item.width,
        height: item.height,
      };
      ctx.save();
      ctx.globalAlpha = 0.52;
      drawPlacedObject(ctx, dummyObj, item, state, undefined);
      ctx.restore();

      const col = ghost.valid ? '#22c55e' : '#ef4444';
      ctx.fillStyle = ghost.valid ? 'rgba(34,197,94,0.14)' : 'rgba(239,68,68,0.18)';
      ctx.fillRect(ghost.x, ghost.y, item.width, item.height);
      ctx.strokeStyle = col;
      ctx.lineWidth = 2.2;
      ctx.setLineDash([6, 4]);
      ctx.strokeRect(ghost.x, ghost.y, item.width, item.height);
      ctx.setLineDash([]);

      const label = ghost.valid ? `PLACE ${item.name.toUpperCase()}` : 'INVALID PLACEMENT';
      ctx.font = '700 10px "Chakra Petch", sans-serif';
      const lw = ctx.measureText(label).width + 14;
      const lx = clamp(ghost.x + item.width / 2, lw / 2 + 4, fw - lw / 2 - 4);
      const ly = Math.max(16, ghost.y - 14);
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
  const y = Math.max(36, hint.worldY - 22 + bob);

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

  // [E] Keycap badge
  ctx.fillStyle = '#f5b942';
  ctx.beginPath();
  ctx.roundRect(px + 5, py + (pillH - 18) / 2, 18, 18, 4);
  ctx.fill();
  ctx.fillStyle = '#090d14';
  ctx.font = '800 11px "Chakra Petch", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('E', px + 14, py + pillH / 2 + 0.5);

  // Action text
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
