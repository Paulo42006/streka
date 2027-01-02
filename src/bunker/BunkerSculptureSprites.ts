import type { BunkerCatalogItem, BunkerPlacedObject } from '../data/bunkerCatalog';

// ============================================================================
// STREKA BUNKER — Phase 2.1 High-Detail Sculpture Renderer & Opt-In PNG Hook
// ============================================================================

/**
 * Opt-in PNG/WebP sprite override manifest for Bunker sculptures.
 *
 * HOW TO DROP IN CUSTOM SCULPTURE ART (ZERO 404 CONSOLE SPAM):
 * 1. Place your transparent PNG or WebP artwork inside:
 *      `public/assets/bunker/sculptures/<itemId>.png`
 *    (for example: `public/assets/bunker/sculptures/sculp_maduro_bust.png`
 *     or `public/assets/bunker/sculptures/sculp_trump_gold_bust.png`).
 * 2. Register that item ID below, e.g.:
 *      `sculp_maduro_bust: '/assets/bunker/sculptures/sculp_maduro_bust.png',`
 *
 * Kept intentionally empty by default so the browser fires ZERO speculative
 * network requests and produces ZERO 404 console errors until an artist
 * explicitly registers an override file.
 */
export const SCULPTURE_SPRITE_OVERRIDES: Readonly<Record<string, string>> = {};

interface CachedOverrideImage {
  img: HTMLImageElement;
  state: 'loading' | 'ready' | 'failed';
}

const OVERRIDE_IMAGE_CACHE = new Map<string, CachedOverrideImage>();

/**
 * Returns a loaded `HTMLImageElement` override for `itemId` if and only if
 * it has been explicitly registered in `SCULPTURE_SPRITE_OVERRIDES` and has
 * finished loading cleanly. Never fetches unregistered IDs (zero 404 spam).
 */
export function getSculptureOverrideSprite(itemId: string): HTMLImageElement | null {
  const src = SCULPTURE_SPRITE_OVERRIDES[itemId];
  if (!src || typeof Image === 'undefined') return null;

  let entry = OVERRIDE_IMAGE_CACHE.get(itemId);
  if (!entry) {
    const img = new Image();
    img.decoding = 'async';
    entry = { img, state: 'loading' };
    OVERRIDE_IMAGE_CACHE.set(itemId, entry);
    img.onload = () => {
      if (entry) entry.state = img.naturalWidth > 0 ? 'ready' : 'failed';
    };
    img.onerror = () => {
      if (entry) entry.state = 'failed';
    };
    img.src = src;
  }

  return entry.state === 'ready' && entry.img.naturalWidth > 0 ? entry.img : null;
}

// ============================================================================
// SHARED GALLERY PEDESTAL, SPOTLIGHT CONE & CARVED PLAQUE (ZERO shadowBlur!)
// ============================================================================

const PLAQUE_TITLES: Readonly<Record<string, string>> = {
  sculp_maduro_bust: 'MADURO',
  sculp_trump_gold_bust: 'TRUMP 24K',
  sculp_golden_ar: 'GOLDEN AR',
  sculp_golden_grenade: 'FRAG 24K',
  sculp_gigachad_bust: 'GIGACHAD',
  sculp_doge_tactical: 'TAC DOGE',
  sculp_diamond_skull: 'DIAMOND',
  sculp_streka_fist: 'STREKA',
  sculp_trollface_monolith: 'TROLL',
  sculp_golden_nuke: 'NUKE MK-I',
};

interface PedestalStyle {
  bodyTop: string;
  bodyBot: string;
  capColor: string;
  trimColor: string;
  veinColor: string;
  plaqueBg: string;
  plaqueText: string;
  spotlightColor: string;
}

function getPedestalStyle(item: BunkerCatalogItem, accentColor: string): PedestalStyle {
  switch (item.id) {
    case 'sculp_maduro_bust':
      return {
        bodyTop: '#2a3342',
        bodyBot: '#151b26',
        capColor: '#475569',
        trimColor: '#d4a373',
        veinColor: 'rgba(255,255,255,0.06)',
        plaqueBg: '#d97706',
        plaqueText: '#1c1205',
        spotlightColor: '#fde68a',
      };
    case 'sculp_trump_gold_bust':
      return {
        bodyTop: '#1b2030',
        bodyBot: '#0b0e17',
        capColor: '#334155',
        trimColor: '#f5b942',
        veinColor: 'rgba(253,224,71,0.09)',
        plaqueBg: '#fbbf24',
        plaqueText: '#1a1204',
        spotlightColor: '#fef08a',
      };
    case 'sculp_golden_ar':
    case 'sculp_golden_grenade':
      return {
        bodyTop: '#1c1917',
        bodyBot: '#0c0a09',
        capColor: '#292524',
        trimColor: '#f5b942',
        veinColor: 'rgba(251,191,36,0.08)',
        plaqueBg: '#f59e0b',
        plaqueText: '#1c1205',
        spotlightColor: '#fde047',
      };
    case 'sculp_gigachad_bust':
      return {
        bodyTop: '#334155',
        bodyBot: '#111827',
        capColor: '#64748b',
        trimColor: '#cbd5e1',
        veinColor: 'rgba(241,245,249,0.09)',
        plaqueBg: '#cbd5e1',
        plaqueText: '#0f172a',
        spotlightColor: '#e2e8f0',
      };
    case 'sculp_doge_tactical':
      return {
        bodyTop: '#3b2f24',
        bodyBot: '#1f1812',
        capColor: '#475569',
        trimColor: '#4ade80',
        veinColor: 'rgba(255,255,255,0.05)',
        plaqueBg: '#d97706',
        plaqueText: '#0f172a',
        spotlightColor: '#bbf7d0',
      };
    case 'sculp_diamond_skull':
      return {
        bodyTop: '#0f172a',
        bodyBot: '#060a14',
        capColor: '#1e293b',
        trimColor: '#38bdf8',
        veinColor: 'rgba(56,189,248,0.12)',
        plaqueBg: '#38bdf8',
        plaqueText: '#082f49',
        spotlightColor: '#7dd3fc',
      };
    case 'sculp_streka_fist':
      return {
        bodyTop: '#111827',
        bodyBot: '#06080f',
        capColor: '#1f2937',
        trimColor: '#f5b942',
        veinColor: 'rgba(34,211,238,0.10)',
        plaqueBg: '#f5b942',
        plaqueText: '#090d14',
        spotlightColor: '#f5b942',
      };
    case 'sculp_trollface_monolith':
      return {
        bodyTop: '#18181b',
        bodyBot: '#09090b',
        capColor: '#27272a',
        trimColor: '#d4af37',
        veinColor: 'rgba(255,255,255,0.05)',
        plaqueBg: '#d4af37',
        plaqueText: '#09090b',
        spotlightColor: '#f8fafc',
      };
    case 'sculp_golden_nuke':
      return {
        bodyTop: '#1e242e',
        bodyBot: '#0e1117',
        capColor: '#334155',
        trimColor: '#facc15',
        veinColor: 'rgba(239,68,68,0.09)',
        plaqueBg: '#facc15',
        plaqueText: '#18181b',
        spotlightColor: '#fde047',
      };
    default:
      return {
        bodyTop: '#242c3a',
        bodyBot: '#111620',
        capColor: '#334155',
        trimColor: accentColor,
        veinColor: 'rgba(255,255,255,0.06)',
        plaqueBg: '#f5b942',
        plaqueText: '#0f172a',
        spotlightColor: accentColor,
      };
  }
}

function drawSpotlightCone(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  color: string,
  time: number,
): void {
  const pulse = 0.055 + 0.015 * Math.sin(time * 2.1 + w);
  ctx.save();
  ctx.fillStyle = color;
  ctx.globalAlpha = pulse;
  ctx.beginPath();
  ctx.moveTo(w * 0.32, -8);
  ctx.lineTo(w * 0.68, -8);
  ctx.lineTo(w * 0.96, h - 18);
  ctx.lineTo(w * 0.04, h - 18);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

function drawGalleryPedestal(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  plinthH: number,
  style: PedestalStyle,
  plaqueTitle: string,
): void {
  const py = h - plinthH;
  const cx = w * 0.5;

  // Ground contact shadow (no shadowBlur)
  ctx.fillStyle = 'rgba(0,0,0,0.42)';
  ctx.beginPath();
  ctx.ellipse(cx, h - 1, w * 0.48, 4.5, 0, 0, Math.PI * 2);
  ctx.fill();

  // Bottom stepped plinth foot
  ctx.fillStyle = style.bodyBot;
  ctx.fillRect(3, h - 8, w - 6, 8);
  ctx.fillStyle = 'rgba(255,255,255,0.08)';
  ctx.fillRect(4, h - 8, w - 8, 1.5);

  // Main marble/obsidian column block with vertical depth gradient
  const grad = ctx.createLinearGradient(8, py, w - 8, h - 8);
  grad.addColorStop(0, style.bodyTop);
  grad.addColorStop(0.55, style.bodyBot);
  grad.addColorStop(1, '#07090f');
  ctx.fillStyle = grad;
  ctx.fillRect(8, py + 4, w - 16, plinthH - 12);

  // Subtle left rim highlight & right ambient occlusion
  ctx.fillStyle = 'rgba(255,255,255,0.09)';
  ctx.fillRect(8, py + 4, 3, plinthH - 12);
  ctx.fillStyle = 'rgba(0,0,0,0.28)';
  ctx.fillRect(w - 13, py + 4, 5, plinthH - 12);

  // Delicate diagonal marble veining
  ctx.strokeStyle = style.veinColor;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(12, py + plinthH * 0.65);
  ctx.lineTo(w * 0.42, py + plinthH * 0.34);
  ctx.lineTo(w - 14, py + plinthH * 0.18);
  ctx.moveTo(w * 0.32, py + plinthH * 0.78);
  ctx.lineTo(w * 0.72, py + plinthH * 0.52);
  ctx.stroke();

  // Stepped top marble cap cornice
  ctx.fillStyle = style.capColor;
  ctx.fillRect(5, py, w - 10, 6);
  ctx.fillStyle = 'rgba(255,255,255,0.18)';
  ctx.fillRect(5, py, w - 10, 1.8);
  ctx.fillStyle = 'rgba(0,0,0,0.36)';
  ctx.fillRect(7, py + 5.5, w - 14, 2);

  // Recessed metallic inlay border on front panel
  ctx.strokeStyle = style.trimColor;
  ctx.lineWidth = 1.2;
  ctx.strokeRect(12.5, py + 9.5, w - 25, plinthH - 21);

  // Carved brass nameplate plaque with tiny corner rivets
  const pw = Math.min(w - 30, Math.max(46, plaqueTitle.length * 6.2 + 12));
  const ph = 11;
  const px = cx - pw * 0.5;
  const ply = py + Math.round((plinthH - ph) * 0.52);

  ctx.fillStyle = 'rgba(0,0,0,0.5)';
  ctx.fillRect(px + 1, ply + 1.5, pw, ph);

  const plaqueG = ctx.createLinearGradient(px, ply, px + pw, ply + ph);
  plaqueG.addColorStop(0, style.plaqueBg);
  plaqueG.addColorStop(0.5, '#fef08a');
  plaqueG.addColorStop(1, style.plaqueBg);
  ctx.fillStyle = plaqueG;
  ctx.fillRect(px, ply, pw, ph);

  ctx.strokeStyle = 'rgba(0,0,0,0.45)';
  ctx.lineWidth = 0.9;
  ctx.strokeRect(px + 0.5, ply + 0.5, pw - 1, ph - 1);

  // Corner brass rivets
  ctx.fillStyle = 'rgba(0,0,0,0.45)';
  ctx.fillRect(px + 2, ply + 2, 1.4, 1.4);
  ctx.fillRect(px + pw - 3.4, ply + 2, 1.4, 1.4);
  ctx.fillRect(px + 2, ply + ph - 3.4, 1.4, 1.4);
  ctx.fillRect(px + pw - 3.4, ply + ph - 3.4, 1.4, 1.4);

  // Engraved plaque lettering
  ctx.fillStyle = style.plaqueText;
  ctx.font = '800 6.8px "Chakra Petch", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(plaqueTitle, cx, ply + ph * 0.55);
}

// ============================================================================
// MAIN SCULPTURE RENDERER ENTRYPOINT (ALL 10 SCULPTURES)
// ============================================================================

/**
 * Draws any of the 10 Bunker sculptures in local item space `(0..obj.width, 0..obj.height)`.
 * Uses an opt-in PNG/WebP override sprite when registered in `SCULPTURE_SPRITE_OVERRIDES`,
 * otherwise renders multi-layered vector/Canvas 2D museum-grade artwork with zero `shadowBlur`.
 */
export function drawDetailedSculpture(
  ctx: CanvasRenderingContext2D,
  item: BunkerCatalogItem,
  obj: BunkerPlacedObject,
  time: number,
  accentColor = '#f5b942',
): void {
  const w = obj.width;
  const h = obj.height;
  const cx = w * 0.5;
  const plinthH = Math.min(42, Math.max(32, Math.round(h * 0.24)));
  const style = getPedestalStyle(item, accentColor);
  const plaque = PLAQUE_TITLES[item.id] ?? item.name.slice(0, 10).toUpperCase();

  // Subtle top gallery spotlight cone behind sculpture
  drawSpotlightCone(ctx, w, h, style.spotlightColor, time);

  // Stepped marble/obsidian pedestal + carved brass nameplate
  drawGalleryPedestal(ctx, w, h, plinthH, style, plaque);

  // Opt-in PNG/WebP sprite override (never triggers 404 unless explicitly registered)
  const overrideImg = getSculptureOverrideSprite(item.id);
  if (overrideImg) {
    const availW = w - 6;
    const availH = h - plinthH - 2;
    const scale = Math.min(availW / overrideImg.naturalWidth, availH / overrideImg.naturalHeight);
    const dw = overrideImg.naturalWidth * scale;
    const dh = overrideImg.naturalHeight * scale;
    ctx.drawImage(overrideImg, cx - dw * 0.5, h - plinthH - dh + 1, dw, dh);
    return;
  }

  const baseY = h - plinthH;

  switch (item.id) {
    case 'sculp_maduro_bust':
      drawMaduroBust(ctx, w, baseY, time);
      break;
    case 'sculp_trump_gold_bust':
      drawTrumpGoldBust(ctx, w, baseY, time);
      break;
    case 'sculp_golden_ar':
      drawGoldenArMonument(ctx, w, baseY, time);
      break;
    case 'sculp_golden_grenade':
      drawGoldenGrenade(ctx, w, baseY, time);
      break;
    case 'sculp_gigachad_bust':
      drawGigachadBust(ctx, w, baseY);
      break;
    case 'sculp_doge_tactical':
      drawDogeTacticalStatue(ctx, w, baseY);
      break;
    case 'sculp_diamond_skull':
      drawDiamondSkull(ctx, w, baseY, time);
      break;
    case 'sculp_streka_fist':
      drawStrekaNeonFist(ctx, w, baseY, time);
      break;
    case 'sculp_trollface_monolith':
      drawTrollfaceMonolith(ctx, w, baseY);
      break;
    case 'sculp_golden_nuke':
      drawGoldenNukeTotem(ctx, w, baseY, time);
      break;
    default: {
      ctx.fillStyle = String(item.styleMeta?.primary ?? '#cbd5e1');
      ctx.fillRect(w * 0.24, 14, w * 0.52, baseY - 14);
      break;
    }
  }
}

// ----------------------------------------------------------------------------
// 1. MADURO BUST — Warm bronze/stone presidential bust + tricolor sash
// ----------------------------------------------------------------------------

function drawMaduroBust(ctx: CanvasRenderingContext2D, w: number, baseY: number, time: number): void {
  const cx = w * 0.5;

  // Pedestal bronze collar ring
  ctx.fillStyle = '#5c3d24';
  ctx.fillRect(cx - 24, baseY - 5, 48, 5);
  ctx.fillStyle = '#d4a373';
  ctx.fillRect(cx - 20, baseY - 7, 40, 2.5);

  // Broad tailored presidential suit torso
  const suitG = ctx.createLinearGradient(12, baseY - 54, w - 12, baseY);
  suitG.addColorStop(0, '#334155');
  suitG.addColorStop(0.45, '#1e293b');
  suitG.addColorStop(1, '#0f172a');
  ctx.fillStyle = suitG;
  ctx.beginPath();
  ctx.moveTo(10, baseY - 5);
  ctx.quadraticCurveTo(12, baseY - 38, 28, baseY - 46);
  ctx.lineTo(w - 28, baseY - 46);
  ctx.quadraticCurveTo(w - 12, baseY - 38, w - 10, baseY - 5);
  ctx.closePath();
  ctx.fill();

  // Warm bronze rim highlight on left shoulder
  ctx.strokeStyle = 'rgba(253,230,138,0.42)';
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  ctx.moveTo(11, baseY - 8);
  ctx.quadraticCurveTo(13, baseY - 37, 29, baseY - 45);
  ctx.stroke();

  // Crisp white dress shirt V-neck & burgundy/crimson tie
  ctx.fillStyle = '#f1f5f9';
  ctx.beginPath();
  ctx.moveTo(cx - 12, baseY - 46);
  ctx.lineTo(cx + 12, baseY - 46);
  ctx.lineTo(cx, baseY - 22);
  ctx.closePath();
  ctx.fill();

  ctx.fillStyle = '#991b1b';
  ctx.beginPath();
  ctx.moveTo(cx - 3.5, baseY - 42);
  ctx.lineTo(cx + 3.5, baseY - 42);
  ctx.lineTo(cx + 4.5, baseY - 26);
  ctx.lineTo(cx, baseY - 21);
  ctx.lineTo(cx - 4.5, baseY - 26);
  ctx.closePath();
  ctx.fill();

  // Structured suit lapels
  ctx.fillStyle = '#1e293b';
  ctx.strokeStyle = 'rgba(148,163,184,0.35)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(cx - 14, baseY - 46);
  ctx.lineTo(cx - 21, baseY - 34);
  ctx.lineTo(cx - 4, baseY - 19);
  ctx.lineTo(cx - 11, baseY - 46);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(cx + 14, baseY - 46);
  ctx.lineTo(cx + 21, baseY - 34);
  ctx.lineTo(cx + 4, baseY - 19);
  ctx.lineTo(cx + 11, baseY - 46);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  // Vivid Tricolor Venezuelan Presidential Sash (Yellow / Blue / Red diagonal band)
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(10, baseY - 5);
  ctx.quadraticCurveTo(12, baseY - 38, 28, baseY - 46);
  ctx.lineTo(w - 28, baseY - 46);
  ctx.quadraticCurveTo(w - 12, baseY - 38, w - 10, baseY - 5);
  ctx.closePath();
  ctx.clip();

  const drawSashStripe = (offset: number, color: string) => {
    ctx.strokeStyle = color;
    ctx.lineWidth = 5.2;
    ctx.beginPath();
    ctx.moveTo(20 + offset, baseY - 50);
    ctx.lineTo(w - 22 + offset, baseY - 2);
    ctx.stroke();
  };
  drawSashStripe(-5, '#facc15'); // Gold Yellow
  drawSashStripe(0, '#1d4ed8');  // Royal Blue
  drawSashStripe(5, '#dc2626');  // Crimson Red

  // Tiny white star arc inside the blue sash band + golden emblem crest
  ctx.fillStyle = '#ffffff';
  for (let i = -2; i <= 2; i++) {
    ctx.fillRect(cx - 2 + i * 2.6, baseY - 28 + Math.abs(i) * 0.9, 1.4, 1.4);
  }
  ctx.fillStyle = '#fde047';
  ctx.beginPath();
  ctx.arc(cx + 9, baseY - 18, 4.4, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = '#92400e';
  ctx.lineWidth = 0.9;
  ctx.stroke();
  ctx.restore();

  // Solid sculpted neck
  const neckG = ctx.createLinearGradient(cx - 12, baseY - 60, cx + 12, baseY - 44);
  neckG.addColorStop(0, '#d8a678');
  neckG.addColorStop(1, '#8c5a34');
  ctx.fillStyle = neckG;
  ctx.fillRect(cx - 11, baseY - 58, 22, 16);

  // Ears
  const headY = baseY - 82;
  ctx.fillStyle = '#b98255';
  ctx.beginPath();
  ctx.ellipse(cx - 24, headY + 2, 4.8, 8.5, -0.1, 0, Math.PI * 2);
  ctx.ellipse(cx + 24, headY + 2, 4.8, 8.5, 0.1, 0, Math.PI * 2);
  ctx.fill();

  // Rounded authoritative bronze/stone head silhouette with wide jaw
  const faceG = ctx.createLinearGradient(cx - 24, headY - 26, cx + 26, headY + 28);
  faceG.addColorStop(0, '#efc59a');
  faceG.addColorStop(0.45, '#cfa073');
  faceG.addColorStop(0.85, '#9d6b43');
  faceG.addColorStop(1, '#6f4526');
  ctx.fillStyle = faceG;
  ctx.beginPath();
  ctx.moveTo(cx - 23, headY - 14);
  ctx.quadraticCurveTo(cx - 26, headY + 14, cx - 16, headY + 25);
  ctx.quadraticCurveTo(cx, headY + 32, cx + 16, headY + 25);
  ctx.quadraticCurveTo(cx + 26, headY + 14, cx + 23, headY - 14);
  ctx.quadraticCurveTo(cx, headY - 34, cx - 23, headY - 14);
  ctx.closePath();
  ctx.fill();

  // Sculpted bronze rim highlight on left temple & cheek
  ctx.strokeStyle = 'rgba(255,245,220,0.48)';
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  ctx.moveTo(cx - 21, headY - 10);
  ctx.quadraticCurveTo(cx - 23, headY + 10, cx - 15, headY + 22);
  ctx.stroke();

  // Subtle cheekbone & nose bridge sculpting
  ctx.fillStyle = 'rgba(84,48,22,0.28)';
  ctx.beginPath();
  ctx.moveTo(cx + 1, headY - 8);
  ctx.lineTo(cx + 5.5, headY + 5);
  ctx.lineTo(cx - 1.5, headY + 7);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = 'rgba(255,237,213,0.34)';
  ctx.fillRect(cx - 2, headY - 8, 2.6, 12);

  // Slicked-back thick dark wavy hair with crisp side part & greying temple touches
  const hairG = ctx.createLinearGradient(cx - 26, headY - 36, cx + 26, headY - 6);
  hairG.addColorStop(0, '#27272a');
  hairG.addColorStop(0.5, '#111114');
  hairG.addColorStop(1, '#09090b');
  ctx.fillStyle = hairG;
  ctx.beginPath();
  ctx.moveTo(cx - 24, headY - 4);
  ctx.quadraticCurveTo(cx - 28, headY - 26, cx - 10, headY - 33);
  ctx.quadraticCurveTo(cx + 6, headY - 37, cx + 22, headY - 25);
  ctx.quadraticCurveTo(cx + 28, headY - 16, cx + 24, headY - 2);
  ctx.lineTo(cx + 20, headY - 12);
  ctx.quadraticCurveTo(cx + 4, headY - 22, cx - 10, headY - 19);
  ctx.lineTo(cx - 13, headY - 25); // distinct side part notch
  ctx.lineTo(cx - 20, headY - 14);
  ctx.closePath();
  ctx.fill();

  // Subtle side-part sheen & temple silver flecks
  ctx.strokeStyle = 'rgba(226,232,240,0.28)';
  ctx.lineWidth = 1.4;
  ctx.beginPath();
  ctx.moveTo(cx - 10, headY - 28);
  ctx.quadraticCurveTo(cx + 5, headY - 31, cx + 17, headY - 23);
  ctx.stroke();
  ctx.fillStyle = 'rgba(203,213,225,0.45)';
  ctx.fillRect(cx - 24, headY - 9, 2.5, 6);
  ctx.fillRect(cx + 21.5, headY - 9, 2.5, 6);

  // Stern furrowed dark eyebrows & intense eyes
  ctx.fillStyle = '#141210';
  ctx.beginPath();
  ctx.moveTo(cx - 16, headY - 9);
  ctx.lineTo(cx - 4, headY - 6.5);
  ctx.lineTo(cx - 4, headY - 3.5);
  ctx.lineTo(cx - 16, headY - 5.5);
  ctx.closePath();
  ctx.moveTo(cx + 16, headY - 9);
  ctx.lineTo(cx + 4, headY - 6.5);
  ctx.lineTo(cx + 4, headY - 3.5);
  ctx.lineTo(cx + 16, headY - 5.5);
  ctx.closePath();
  ctx.fill();

  // Eyes with crisp glint
  ctx.fillStyle = '#f8fafc';
  ctx.fillRect(cx - 13, headY - 3, 7, 3.6);
  ctx.fillRect(cx + 6, headY - 3, 7, 3.6);
  ctx.fillStyle = '#18181b';
  ctx.fillRect(cx - 11, headY - 2.8, 3.5, 3.4);
  ctx.fillRect(cx + 7.5, headY - 2.8, 3.5, 3.4);
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(cx - 10.5, headY - 2.3, 1.2, 1.2);
  ctx.fillRect(cx + 8, headY - 2.3, 1.2, 1.2);

  // SIGNATURE THICK DARK MUSTACHE (bold, wide, unmistakable silhouette!)
  ctx.fillStyle = '#111115';
  ctx.beginPath();
  ctx.moveTo(cx - 21, headY + 15);
  ctx.quadraticCurveTo(cx - 18, headY + 7, cx, headY + 8);
  ctx.quadraticCurveTo(cx + 18, headY + 7, cx + 21, headY + 15);
  ctx.quadraticCurveTo(cx + 11, headY + 19, cx, headY + 16.5);
  ctx.quadraticCurveTo(cx - 11, headY + 19, cx - 21, headY + 15);
  ctx.closePath();
  ctx.fill();

  // Mustache bristle sheen lines
  ctx.strokeStyle = 'rgba(148,163,184,0.22)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(cx - 13, headY + 11);
  ctx.lineTo(cx - 4, headY + 10.5);
  ctx.moveTo(cx + 4, headY + 10.5);
  ctx.lineTo(cx + 13, headY + 11);
  ctx.stroke();

  // Firm lower lip & chin cleft
  ctx.fillStyle = '#7c4a2a';
  ctx.fillRect(cx - 7, headY + 19, 14, 2.2);
  ctx.fillStyle = 'rgba(0,0,0,0.22)';
  ctx.fillRect(cx - 4, headY + 23, 8, 2);

  // Subtle bronze museum gleam pulse
  const glintA = 0.14 + 0.1 * Math.sin(time * 2.2);
  ctx.fillStyle = `rgba(254,243,199,${glintA.toFixed(2)})`;
  ctx.beginPath();
  ctx.ellipse(cx - 10, headY - 14, 4, 7, -0.3, 0, Math.PI * 2);
  ctx.fill();
}

// ----------------------------------------------------------------------------
// 2. TRUMP GOLDEN BUST — 24K multi-stop gold bust, iconic swoop & crimson tie
// ----------------------------------------------------------------------------

function drawTrumpGoldBust(ctx: CanvasRenderingContext2D, w: number, baseY: number, time: number): void {
  const cx = w * 0.5;

  // Polished 24K gold collar mount
  ctx.fillStyle = '#92400e';
  ctx.fillRect(cx - 24, baseY - 5, 48, 5);
  ctx.fillStyle = '#fde047';
  ctx.fillRect(cx - 20, baseY - 7, 40, 2.5);

  // Tailored dark navy & gilded suit shoulders
  const suitG = ctx.createLinearGradient(10, baseY - 50, w - 10, baseY);
  suitG.addColorStop(0, '#1e3a5f');
  suitG.addColorStop(0.55, '#0f172a');
  suitG.addColorStop(1, '#090d16');
  ctx.fillStyle = suitG;
  ctx.beginPath();
  ctx.moveTo(9, baseY - 5);
  ctx.quadraticCurveTo(12, baseY - 38, 26, baseY - 47);
  ctx.lineTo(w - 26, baseY - 47);
  ctx.quadraticCurveTo(w - 12, baseY - 38, w - 9, baseY - 5);
  ctx.closePath();
  ctx.fill();

  // Metallic gold suit trim & lapel edging
  ctx.strokeStyle = '#fbbf24';
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  ctx.moveTo(11, baseY - 7);
  ctx.quadraticCurveTo(13, baseY - 36, 27, baseY - 46);
  ctx.stroke();

  // Crisp white shirt collar
  ctx.fillStyle = '#f8fafc';
  ctx.beginPath();
  ctx.moveTo(cx - 13, baseY - 47);
  ctx.lineTo(cx + 13, baseY - 47);
  ctx.lineTo(cx, baseY - 18);
  ctx.closePath();
  ctx.fill();

  // Bold Crimson Power Tie (with silk highlight)
  const tieG = ctx.createLinearGradient(cx - 7, baseY - 44, cx + 7, baseY - 6);
  tieG.addColorStop(0, '#ef4444');
  tieG.addColorStop(0.5, '#dc2626');
  tieG.addColorStop(1, '#991b1b');
  ctx.fillStyle = tieG;
  ctx.beginPath();
  ctx.moveTo(cx - 5, baseY - 44);
  ctx.lineTo(cx + 5, baseY - 44);
  ctx.lineTo(cx + 4, baseY - 37);
  ctx.lineTo(cx + 8, baseY - 10);
  ctx.lineTo(cx, baseY - 5);
  ctx.lineTo(cx - 8, baseY - 10);
  ctx.lineTo(cx - 4, baseY - 37);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = 'rgba(255,255,255,0.28)';
  ctx.fillRect(cx - 2.5, baseY - 36, 2.2, 24);

  // Tailored suit lapels + gold lapel pin
  ctx.fillStyle = '#172554';
  ctx.beginPath();
  ctx.moveTo(cx - 13, baseY - 47);
  ctx.lineTo(cx - 23, baseY - 33);
  ctx.lineTo(cx - 6, baseY - 12);
  ctx.closePath();
  ctx.moveTo(cx + 13, baseY - 47);
  ctx.lineTo(cx + 23, baseY - 33);
  ctx.lineTo(cx + 6, baseY - 12);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = '#fde047';
  ctx.fillRect(cx + 14, baseY - 33, 5, 3); // gold flag lapel pin

  // 24K Gold Neck
  const neckG = ctx.createLinearGradient(cx - 11, baseY - 60, cx + 11, baseY - 46);
  neckG.addColorStop(0, '#fef08a');
  neckG.addColorStop(0.5, '#f59e0b');
  neckG.addColorStop(1, '#92400e');
  ctx.fillStyle = neckG;
  ctx.fillRect(cx - 11, baseY - 58, 22, 13);

  // 24K Gilded Ears
  const headY = baseY - 82;
  ctx.fillStyle = '#d97706';
  ctx.beginPath();
  ctx.ellipse(cx - 23, headY + 3, 4.5, 8, -0.1, 0, Math.PI * 2);
  ctx.ellipse(cx + 23, headY + 3, 4.5, 8, 0.1, 0, Math.PI * 2);
  ctx.fill();

  // Lustrous 24K Multi-Stop Gold Head
  const goldHeadG = ctx.createLinearGradient(cx - 24, headY - 26, cx + 26, headY + 28);
  goldHeadG.addColorStop(0, '#fef9c3');
  goldHeadG.addColorStop(0.28, '#fde047');
  goldHeadG.addColorStop(0.62, '#f59e0b');
  goldHeadG.addColorStop(0.88, '#b45309');
  goldHeadG.addColorStop(1, '#78350f');
  ctx.fillStyle = goldHeadG;
  ctx.beginPath();
  ctx.moveTo(cx - 22, headY - 14);
  ctx.quadraticCurveTo(cx - 25, headY + 14, cx - 15, headY + 25);
  ctx.quadraticCurveTo(cx, headY + 31, cx + 15, headY + 25);
  ctx.quadraticCurveTo(cx + 25, headY + 14, cx + 22, headY - 14);
  ctx.quadraticCurveTo(cx, headY - 30, cx - 22, headY - 14);
  ctx.closePath();
  ctx.fill();

  // Crisp gold rim lighting along left profile & jaw
  ctx.strokeStyle = 'rgba(255,253,230,0.75)';
  ctx.lineWidth = 1.8;
  ctx.beginPath();
  ctx.moveTo(cx - 20, headY - 10);
  ctx.quadraticCurveTo(cx - 22, headY + 10, cx - 13, headY + 22);
  ctx.stroke();

  // Sculpted nose & metallic cheek gleam
  ctx.fillStyle = 'rgba(255,251,235,0.52)';
  ctx.beginPath();
  ctx.ellipse(cx - 9, headY + 2, 5.5, 9, -0.18, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = 'rgba(120,53,15,0.34)';
  ctx.beginPath();
  ctx.moveTo(cx + 1, headY - 7);
  ctx.lineTo(cx + 5, headY + 6);
  ctx.lineTo(cx - 1.5, headY + 7.5);
  ctx.closePath();
  ctx.fill();

  // Expressive Raised Brow, Confident Squint & Signature Smirk
  ctx.fillStyle = '#78350f';
  // Left eyebrow slightly arched upward
  ctx.beginPath();
  ctx.moveTo(cx - 16, headY - 8);
  ctx.quadraticCurveTo(cx - 10, headY - 13, cx - 4, headY - 8);
  ctx.lineTo(cx - 4, headY - 5.5);
  ctx.quadraticCurveTo(cx - 10, headY - 9.5, cx - 16, headY - 5.5);
  ctx.closePath();
  // Right brow firm
  ctx.moveTo(cx + 4, headY - 8);
  ctx.lineTo(cx + 16, headY - 9.5);
  ctx.lineTo(cx + 16, headY - 6.5);
  ctx.lineTo(cx + 4, headY - 5.5);
  ctx.closePath();
  ctx.fill();

  // Squinting confident eyes
  ctx.fillStyle = '#451a03';
  ctx.fillRect(cx - 13, headY - 3, 7, 2.6);
  ctx.fillRect(cx + 6, headY - 3, 7, 2.6);
  ctx.fillStyle = '#fef9c3';
  ctx.fillRect(cx - 11.5, headY - 2.6, 2, 1.4);
  ctx.fillRect(cx + 7.5, headY - 2.6, 2, 1.4);

  // Confident pursed smirk
  ctx.strokeStyle = '#78350f';
  ctx.lineWidth = 2.2;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(cx - 9, headY + 14);
  ctx.quadraticCurveTo(cx, headY + 16.5, cx + 10, headY + 11.5);
  ctx.stroke();
  ctx.fillStyle = 'rgba(255,251,235,0.45)';
  ctx.fillRect(cx - 5, headY + 17.5, 10, 2);

  // ICONIC SWEPT GOLDEN POMPADOUR SWOOP SILHOUETTE (3-layer sculpted hair!)
  const swoopG = ctx.createLinearGradient(cx - 28, headY - 42, cx + 34, headY - 8);
  swoopG.addColorStop(0, '#fef9c3');
  swoopG.addColorStop(0.35, '#fde047');
  swoopG.addColorStop(0.72, '#eab308');
  swoopG.addColorStop(1, '#a16207');
  ctx.fillStyle = swoopG;
  ctx.beginPath();
  ctx.moveTo(cx - 25, headY - 4);
  ctx.quadraticCurveTo(cx - 32, headY - 26, cx - 12, headY - 38);
  ctx.quadraticCurveTo(cx + 8, headY - 46, cx + 34, headY - 28);
  ctx.quadraticCurveTo(cx + 28, headY - 12, cx + 22, headY - 6);
  ctx.quadraticCurveTo(cx + 12, headY - 16, cx - 14, headY - 14);
  ctx.quadraticCurveTo(cx - 20, headY - 11, cx - 25, headY - 4);
  ctx.closePath();
  ctx.fill();

  // Sculpted upper pompadour wave ridge & dark gold undercut
  ctx.strokeStyle = '#92400e';
  ctx.lineWidth = 1.5;
  ctx.stroke();

  ctx.strokeStyle = '#fefce8';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(cx - 18, headY - 24);
  ctx.quadraticCurveTo(cx + 2, headY - 38, cx + 26, headY - 26);
  ctx.stroke();

  ctx.strokeStyle = 'rgba(180,83,9,0.55)';
  ctx.lineWidth = 1.3;
  ctx.beginPath();
  ctx.moveTo(cx - 14, headY - 18);
  ctx.quadraticCurveTo(cx + 6, headY - 26, cx + 24, headY - 18);
  ctx.stroke();

  // Animated 24K specular star glint on swoop crest
  const glint = 0.35 + 0.65 * Math.max(0, Math.sin(time * 2.8));
  if (glint > 0.4) {
    const gx = cx + 8;
    const gy = headY - 31;
    const gr = 5.5 * glint;
    ctx.strokeStyle = `rgba(255,255,255,${glint.toFixed(2)})`;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(gx - gr, gy);
    ctx.lineTo(gx + gr, gy);
    ctx.moveTo(gx, gy - gr);
    ctx.lineTo(gx, gy + gr);
    ctx.stroke();
  }
}

// ----------------------------------------------------------------------------
// 3. GOLDEN AR MONUMENT — Detailed vector golden AR on dual brass cradles
// ----------------------------------------------------------------------------

function drawGoldenArMonument(ctx: CanvasRenderingContext2D, w: number, baseY: number, time: number): void {
  const cx = w * 0.5;

  // Dual sculpted brass cradle mounts rising from obsidian plinth
  for (const sx of [w * 0.31, w * 0.69]) {
    ctx.fillStyle = '#92400e';
    ctx.fillRect(sx - 6, baseY - 6, 12, 6);
    ctx.fillStyle = '#d97706';
    ctx.fillRect(sx - 3, baseY - 36, 6, 30);
    ctx.fillStyle = '#fde047';
    ctx.fillRect(sx - 2, baseY - 36, 2, 30);
    // U-shaped rubberized brass yoke
    ctx.fillStyle = '#f59e0b';
    ctx.fillRect(sx - 7, baseY - 40, 14, 5);
    ctx.fillStyle = '#18181b';
    ctx.fillRect(sx - 5, baseY - 41, 10, 2.5);
  }

  // Detailed Golden Assault Rifle angled diagonally across cradles
  ctx.save();
  ctx.translate(cx, baseY - 50);
  ctx.rotate(-0.11);

  const goldBody = ctx.createLinearGradient(-72, -16, 74, 20);
  goldBody.addColorStop(0, '#92400e');
  goldBody.addColorStop(0.25, '#f59e0b');
  goldBody.addColorStop(0.5, '#fef08a');
  goldBody.addColorStop(0.75, '#d97706');
  goldBody.addColorStop(1, '#78350f');

  // Buttstock & buffer tube
  ctx.fillStyle = goldBody;
  ctx.beginPath();
  ctx.moveTo(-72, -6);
  ctx.lineTo(-42, -8);
  ctx.lineTo(-42, 4);
  ctx.lineTo(-66, 14);
  ctx.lineTo(-72, 12);
  ctx.closePath();
  ctx.fill();
  ctx.strokeStyle = '#78350f';
  ctx.lineWidth = 1.2;
  ctx.stroke();

  // Rubber buttpad
  ctx.fillStyle = '#1c1917';
  ctx.fillRect(-74, -6, 3.5, 19);

  // Pistol grip
  ctx.fillStyle = '#292524';
  ctx.beginPath();
  ctx.moveTo(-36, 5);
  ctx.lineTo(-26, 5);
  ctx.lineTo(-30, 24);
  ctx.lineTo(-41, 22);
  ctx.closePath();
  ctx.fill();
  ctx.strokeStyle = '#f59e0b';
  ctx.lineWidth = 1;
  ctx.stroke();

  // Curved 30-round golden magazine with ribs
  ctx.fillStyle = goldBody;
  ctx.beginPath();
  ctx.moveTo(-12, 6);
  ctx.lineTo(4, 6);
  ctx.quadraticCurveTo(8, 22, 14, 30);
  ctx.lineTo(-1, 32);
  ctx.quadraticCurveTo(-8, 22, -12, 6);
  ctx.closePath();
  ctx.fill();
  ctx.strokeStyle = '#78350f';
  ctx.stroke();

  // Upper & lower receiver
  ctx.fillStyle = goldBody;
  ctx.fillRect(-42, -10, 56, 17);
  ctx.strokeStyle = '#78350f';
  ctx.strokeRect(-42, -10, 56, 17);
  // Ejection port & charging handle
  ctx.fillStyle = '#451a03';
  ctx.fillRect(-20, -6, 14, 5);
  ctx.fillStyle = '#fef08a';
  ctx.fillRect(-45, -9, 5, 3);

  // Ventilated tactical handguard rail
  ctx.fillStyle = goldBody;
  ctx.fillRect(14, -9, 36, 13);
  ctx.strokeStyle = '#78350f';
  ctx.strokeRect(14, -9, 36, 13);
  ctx.fillStyle = '#292524';
  for (let vx = 18; vx <= 42; vx += 7) {
    ctx.fillRect(vx, -4, 4.5, 4);
  }

  // Top picatinny rail teeth
  ctx.fillStyle = '#b45309';
  for (let rx = -38; rx <= 46; rx += 5) {
    ctx.fillRect(rx, -12, 3, 2);
  }

  // Tactical holographic reflex optic with glowing cyan lens
  ctx.fillStyle = '#1f2937';
  ctx.fillRect(-24, -22, 22, 10);
  ctx.strokeStyle = '#f5b942';
  ctx.lineWidth = 1.2;
  ctx.strokeRect(-24, -22, 22, 10);
  ctx.fillStyle = '#22d3ee';
  ctx.fillRect(-7, -20, 3.5, 6);

  // Fluted barrel & ported muzzle brake
  ctx.fillStyle = '#d97706';
  ctx.fillRect(50, -5.5, 20, 5);
  ctx.fillStyle = '#fef08a';
  ctx.fillRect(50, -5.5, 20, 1.8);
  ctx.fillStyle = '#92400e';
  ctx.fillRect(70, -7, 9, 8);
  ctx.fillStyle = '#18181b';
  ctx.fillRect(72, -5, 2, 4);
  ctx.fillRect(75.5, -5, 2, 4);

  // Animated specular gold sheen sweeping along rifle
  const sweep = -60 + ((time * 48) % 150);
  ctx.fillStyle = 'rgba(255,255,240,0.48)';
  ctx.beginPath();
  ctx.moveTo(sweep, -12);
  ctx.lineTo(sweep + 8, -12);
  ctx.lineTo(sweep - 2, 10);
  ctx.lineTo(sweep - 10, 10);
  ctx.closePath();
  ctx.fill();

  ctx.restore();
}

// ----------------------------------------------------------------------------
// 4. GIANT GOLDEN GRENADE — Faceted 24K pineapple frag with spoon & pin
// ----------------------------------------------------------------------------

function drawGoldenGrenade(ctx: CanvasRenderingContext2D, w: number, baseY: number, time: number): void {
  const cx = w * 0.5;
  const gy = baseY - 46;

  // Brass display collar cup on plinth
  ctx.fillStyle = '#92400e';
  ctx.beginPath();
  ctx.ellipse(cx, baseY - 4, 24, 6, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#f59e0b';
  ctx.fillRect(cx - 18, baseY - 10, 36, 6);

  // 24K faceted oval grenade body
  const bodyG = ctx.createLinearGradient(cx - 32, gy - 36, cx + 32, gy + 36);
  bodyG.addColorStop(0, '#fef9c3');
  bodyG.addColorStop(0.28, '#fde047');
  bodyG.addColorStop(0.62, '#d97706');
  bodyG.addColorStop(1, '#78350f');
  ctx.fillStyle = bodyG;
  ctx.beginPath();
  ctx.ellipse(cx, gy, 31, 39, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = '#78350f';
  ctx.lineWidth = 2;
  ctx.stroke();

  // Clip pineapple fragmentation grid facets inside body
  ctx.save();
  ctx.beginPath();
  ctx.ellipse(cx, gy, 29.5, 37.5, 0, 0, Math.PI * 2);
  ctx.clip();

  // Individual raised gold facet pillows
  const rows = 5;
  const cols = 4;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const fx = cx - 26 + c * 13.5;
      const fy = gy - 33 + r * 13.5;
      ctx.fillStyle = (r + c) % 2 === 0 ? 'rgba(255,251,235,0.22)' : 'rgba(120,53,15,0.18)';
      ctx.fillRect(fx + 1, fy + 1, 11, 11);
      ctx.strokeStyle = 'rgba(120,53,15,0.62)';
      ctx.lineWidth = 1.4;
      ctx.strokeRect(fx + 0.5, fy + 0.5, 12.5, 12.5);
    }
  }

  // Left vertical specular rim band
  ctx.fillStyle = 'rgba(255,255,240,0.34)';
  ctx.beginPath();
  ctx.ellipse(cx - 13, gy - 4, 7, 28, -0.1, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  // Fuse assembly neck & striker cap
  ctx.fillStyle = '#b45309';
  ctx.fillRect(cx - 11, gy - 48, 22, 12);
  ctx.fillStyle = '#fef08a';
  ctx.fillRect(cx - 13, gy - 54, 26, 8);
  ctx.strokeStyle = '#78350f';
  ctx.lineWidth = 1.4;
  ctx.strokeRect(cx - 13, gy - 54, 26, 8);

  // Curved steel-gold safety spoon lever down right side
  ctx.strokeStyle = '#fde047';
  ctx.lineWidth = 5;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(cx + 6, gy - 51);
  ctx.lineTo(cx + 28, gy - 42);
  ctx.quadraticCurveTo(cx + 38, gy - 20, cx + 36, gy + 12);
  ctx.stroke();
  ctx.strokeStyle = '#92400e';
  ctx.lineWidth = 1.4;
  ctx.stroke();

  // Welded pull-ring pin on left
  ctx.strokeStyle = '#fef9c3';
  ctx.lineWidth = 2.8;
  ctx.beginPath();
  ctx.arc(cx - 21, gy - 47, 9, 0, Math.PI * 2);
  ctx.stroke();
  ctx.fillStyle = '#78350f';
  ctx.fillRect(cx - 13, gy - 49, 5, 4);

  // Specular sparkle pulse
  const sp = Math.max(0, Math.sin(time * 3.1));
  if (sp > 0.5) {
    ctx.fillStyle = `rgba(255,255,255,${((sp - 0.5) * 1.8).toFixed(2)})`;
    ctx.fillRect(cx - 15, gy - 18, 4, 4);
  }
}

// ----------------------------------------------------------------------------
// 5. GIGACHAD BUST — Chiseled monochrome marble jawline & chiaroscuro rim
// ----------------------------------------------------------------------------

function drawGigachadBust(ctx: CanvasRenderingContext2D, w: number, baseY: number): void {
  const cx = w * 0.5;

  // Classical broad granite traps & heroic collarbones
  const torsoG = ctx.createLinearGradient(8, baseY - 52, w - 8, baseY);
  torsoG.addColorStop(0, '#e2e8f0');
  torsoG.addColorStop(0.45, '#94a3b8');
  torsoG.addColorStop(0.8, '#475569');
  torsoG.addColorStop(1, '#1e293b');
  ctx.fillStyle = torsoG;
  ctx.beginPath();
  ctx.moveTo(8, baseY);
  ctx.lineTo(16, baseY - 38);
  ctx.lineTo(cx - 14, baseY - 50);
  ctx.lineTo(cx + 14, baseY - 50);
  ctx.lineTo(w - 16, baseY - 38);
  ctx.lineTo(w - 8, baseY);
  ctx.closePath();
  ctx.fill();

  // Chiaroscuro pecs & clavicle shadows
  ctx.fillStyle = 'rgba(15,23,42,0.34)';
  ctx.beginPath();
  ctx.moveTo(cx, baseY - 46);
  ctx.lineTo(w - 16, baseY - 38);
  ctx.lineTo(w - 8, baseY);
  ctx.lineTo(cx, baseY);
  ctx.closePath();
  ctx.fill();
  ctx.strokeStyle = 'rgba(255,255,255,0.45)';
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  ctx.moveTo(11, baseY - 4);
  ctx.lineTo(17, baseY - 37);
  ctx.lineTo(cx - 12, baseY - 48);
  ctx.stroke();

  // Thick muscular marble neck
  ctx.fillStyle = '#94a3b8';
  ctx.fillRect(cx - 13, baseY - 64, 26, 18);
  ctx.fillStyle = 'rgba(15,23,42,0.36)';
  ctx.fillRect(cx, baseY - 64, 13, 18);

  // Monumental chiseled angular jawline & cheekbones
  const headY = baseY - 92;
  ctx.fillStyle = '#e2e8f0';
  ctx.beginPath();
  ctx.moveTo(cx - 24, headY - 22);
  ctx.lineTo(cx + 24, headY - 22);
  ctx.lineTo(cx + 27, headY - 2);
  ctx.lineTo(cx + 23, headY + 14);
  ctx.lineTo(cx + 12, headY + 30); // razor jaw corner
  ctx.lineTo(cx - 12, headY + 30); // monolithic square chin
  ctx.lineTo(cx - 23, headY + 14);
  ctx.lineTo(cx - 27, headY - 2);
  ctx.closePath();
  ctx.fill();

  // Dramatic chiaroscuro shadow right half + carved cheekbone planes
  ctx.fillStyle = 'rgba(30,41,59,0.46)';
  ctx.beginPath();
  ctx.moveTo(cx + 1, headY - 22);
  ctx.lineTo(cx + 24, headY - 22);
  ctx.lineTo(cx + 27, headY - 2);
  ctx.lineTo(cx + 23, headY + 14);
  ctx.lineTo(cx + 12, headY + 30);
  ctx.lineTo(cx + 1, headY + 30);
  ctx.closePath();
  ctx.fill();

  // Sharp hollow cheekbone shadows
  ctx.fillStyle = 'rgba(15,23,42,0.28)';
  ctx.beginPath();
  ctx.moveTo(cx - 23, headY + 4);
  ctx.lineTo(cx - 10, headY + 10);
  ctx.lineTo(cx - 17, headY + 18);
  ctx.closePath();
  ctx.fill();

  // Sculpted beard & jaw stubble shadow
  ctx.fillStyle = 'rgba(15,23,42,0.34)';
  ctx.beginPath();
  ctx.moveTo(cx - 22, headY + 10);
  ctx.lineTo(cx - 10, headY + 14);
  ctx.lineTo(cx + 10, headY + 14);
  ctx.lineTo(cx + 22, headY + 10);
  ctx.lineTo(cx + 12, headY + 30);
  ctx.lineTo(cx - 12, headY + 30);
  ctx.closePath();
  ctx.fill();

  // Crisp nose ridge highlight
  ctx.fillStyle = '#f8fafc';
  ctx.fillRect(cx - 2.2, headY - 12, 3.2, 17);

  // Swept sculpted granite hair
  ctx.fillStyle = '#334155';
  ctx.beginPath();
  ctx.moveTo(cx - 26, headY - 14);
  ctx.lineTo(cx - 22, headY - 38);
  ctx.quadraticCurveTo(cx + 2, headY - 45, cx + 26, headY - 32);
  ctx.lineTo(cx + 26, headY - 14);
  ctx.lineTo(cx + 18, headY - 22);
  ctx.lineTo(cx - 18, headY - 22);
  ctx.closePath();
  ctx.fill();
  ctx.strokeStyle = 'rgba(241,245,249,0.5)';
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  ctx.moveTo(cx - 20, headY - 34);
  ctx.quadraticCurveTo(cx, headY - 40, cx + 18, headY - 32);
  ctx.stroke();

  // Intense brow & stoic eyes
  ctx.fillStyle = '#0f172a';
  ctx.fillRect(cx - 18, headY - 12, 13, 3.4);
  ctx.fillRect(cx + 5, headY - 12, 13, 3.4);
  ctx.fillRect(cx - 14, headY - 7, 6, 2.6);
  ctx.fillRect(cx + 8, headY - 7, 6, 2.6);
  // Confident stoic mouth line
  ctx.fillStyle = '#1e293b';
  ctx.fillRect(cx - 8, headY + 18, 16, 2.4);

  // Bright left marble rim highlight
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  ctx.moveTo(cx - 24, headY - 18);
  ctx.lineTo(cx - 26, headY - 2);
  ctx.lineTo(cx - 22, headY + 14);
  ctx.lineTo(cx - 12, headY + 29);
  ctx.stroke();
}

// ----------------------------------------------------------------------------
// 6. DOGE TACTICAL STATUE — Shiba bust, tilted green beret, NVG strap & dog-tags
// ----------------------------------------------------------------------------

function drawDogeTacticalStatue(ctx: CanvasRenderingContext2D, w: number, baseY: number): void {
  const cx = w * 0.5;

  // Shiba furry torso & tactical chest harness
  const furG = ctx.createLinearGradient(cx - 28, baseY - 46, cx + 28, baseY);
  furG.addColorStop(0, '#f59e0b');
  furG.addColorStop(0.55, '#d97706');
  furG.addColorStop(1, '#92400e');
  ctx.fillStyle = furG;
  ctx.beginPath();
  ctx.moveTo(14, baseY);
  ctx.quadraticCurveTo(18, baseY - 38, cx, baseY - 42);
  ctx.quadraticCurveTo(w - 18, baseY - 38, w - 14, baseY);
  ctx.closePath();
  ctx.fill();

  // Cream chest fur patch
  ctx.fillStyle = '#fef3c7';
  ctx.beginPath();
  ctx.ellipse(cx, baseY - 12, 17, 16, 0, Math.PI, Math.PI * 2);
  ctx.fill();

  // Olive tactical collar & brass dog-tags on chain
  ctx.fillStyle = '#14532d';
  ctx.fillRect(cx - 25, baseY - 33, 50, 8);
  ctx.strokeStyle = '#4ade80';
  ctx.lineWidth = 1;
  ctx.strokeRect(cx - 25, baseY - 33, 50, 8);

  // Brass dog-tags
  ctx.strokeStyle = '#cbd5e1';
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  ctx.moveTo(cx - 9, baseY - 25);
  ctx.lineTo(cx, baseY - 15);
  ctx.lineTo(cx + 9, baseY - 25);
  ctx.stroke();
  ctx.fillStyle = '#fbbf24';
  ctx.fillRect(cx - 4.5, baseY - 16, 6, 9);
  ctx.fillStyle = '#d97706';
  ctx.fillRect(cx - 1, baseY - 14, 6, 9);

  const headY = baseY - 62;

  // Pointy Shiba ears peeking beneath beret
  ctx.fillStyle = '#ca8a04';
  ctx.beginPath();
  ctx.moveTo(cx - 25, headY - 8);
  ctx.lineTo(cx - 34, headY - 31);
  ctx.lineTo(cx - 10, headY - 18);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = '#fde68a';
  ctx.beginPath();
  ctx.moveTo(cx - 24, headY - 11);
  ctx.lineTo(cx - 30, headY - 25);
  ctx.lineTo(cx - 15, headY - 16);
  ctx.closePath();
  ctx.fill();

  ctx.fillStyle = '#ca8a04';
  ctx.beginPath();
  ctx.moveTo(cx + 25, headY - 8);
  ctx.lineTo(cx + 34, headY - 28);
  ctx.lineTo(cx + 12, headY - 16);
  ctx.closePath();
  ctx.fill();

  // Adorable rounded Shiba head with fluffy cheeks
  const headG = ctx.createLinearGradient(cx - 28, headY - 24, cx + 28, headY + 24);
  headG.addColorStop(0, '#fcd34d');
  headG.addColorStop(0.55, '#eab308');
  headG.addColorStop(1, '#b45309');
  ctx.fillStyle = headG;
  ctx.beginPath();
  ctx.ellipse(cx, headY, 29, 25, 0, 0, Math.PI * 2);
  ctx.fill();

  // Creamy white Shiba cheek fur & muzzle
  ctx.fillStyle = '#fef9c3';
  ctx.beginPath();
  ctx.ellipse(cx, headY + 8, 24, 15, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.ellipse(cx - 11, headY - 7, 5, 3, -0.2, 0, Math.PI * 2);
  ctx.ellipse(cx + 11, headY - 7, 5, 3, 0.2, 0, Math.PI * 2);
  ctx.fill();

  // Iconic side-eye Doge eyes + sparkle
  ctx.fillStyle = '#ffffff';
  ctx.beginPath();
  ctx.ellipse(cx - 11, headY - 2, 5.2, 4.4, 0, 0, Math.PI * 2);
  ctx.ellipse(cx + 11, headY - 2, 5.2, 4.4, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#0f172a';
  ctx.beginPath();
  ctx.arc(cx - 9, headY - 2, 3.2, 0, Math.PI * 2);
  ctx.arc(cx + 13, headY - 2, 3.2, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(cx - 10.5, headY - 3.6, 1.6, 1.6);
  ctx.fillRect(cx + 11.5, headY - 3.6, 1.6, 1.6);

  // Cute button nose & subtle "much tactics" smirk
  ctx.fillStyle = '#111827';
  ctx.beginPath();
  ctx.ellipse(cx + 1, headY + 7, 5.5, 3.8, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = '#78350f';
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  ctx.moveTo(cx + 1, headY + 10.5);
  ctx.quadraticCurveTo(cx - 5, headY + 15, cx - 10, headY + 12);
  ctx.moveTo(cx + 1, headY + 10.5);
  ctx.quadraticCurveTo(cx + 7, headY + 15, cx + 12, headY + 12);
  ctx.stroke();

  // Tilted Tactical Green Beret + NVG Visor Strap
  ctx.save();
  ctx.translate(cx + 2, headY - 19);
  ctx.rotate(0.14);
  const beretG = ctx.createLinearGradient(-28, -14, 28, 8);
  beretG.addColorStop(0, '#22c55e');
  beretG.addColorStop(0.45, '#15803d');
  beretG.addColorStop(1, '#14532d');
  ctx.fillStyle = beretG;
  ctx.beginPath();
  ctx.moveTo(-28, 4);
  ctx.quadraticCurveTo(-24, -18, 4, -15);
  ctx.quadraticCurveTo(32, -12, 32, 6);
  ctx.quadraticCurveTo(4, 9, -28, 4);
  ctx.closePath();
  ctx.fill();
  ctx.strokeStyle = '#052e16';
  ctx.lineWidth = 1.4;
  ctx.stroke();

  // Matte black NVG headband strap & tactical flash insignia
  ctx.fillStyle = '#0f172a';
  ctx.fillRect(-27, 1, 56, 5.5);
  ctx.fillStyle = '#f5b942';
  ctx.fillRect(-14, -7, 8, 7);
  // Folded mini NVG lens mount on strap
  ctx.fillStyle = '#334155';
  ctx.fillRect(6, -3, 12, 9);
  ctx.fillStyle = '#4ade80';
  ctx.beginPath();
  ctx.arc(10, 1.5, 2.2, 0, Math.PI * 2);
  ctx.arc(15, 1.5, 2.2, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

// ----------------------------------------------------------------------------
// 7. DIAMOND SKULL — Prismatic faceted crystal planes & glowing cyan eyes
// ----------------------------------------------------------------------------

function drawDiamondSkull(ctx: CanvasRenderingContext2D, w: number, baseY: number, time: number): void {
  const cx = w * 0.5;
  const sy = baseY - 56;

  // Prismatic base aura glow (alpha triangle, zero shadowBlur)
  ctx.fillStyle = 'rgba(56,189,248,0.14)';
  ctx.beginPath();
  ctx.ellipse(cx, baseY - 2, 32, 6, 0, 0, Math.PI * 2);
  ctx.fill();

  // Outer crystal cranium polygon
  ctx.fillStyle = '#0369a1';
  ctx.beginPath();
  ctx.moveTo(cx - 32, sy - 16);
  ctx.lineTo(cx - 18, sy - 42);
  ctx.lineTo(cx, sy - 48);
  ctx.lineTo(cx + 18, sy - 42);
  ctx.lineTo(cx + 32, sy - 16);
  ctx.lineTo(cx + 27, sy + 14);
  ctx.lineTo(cx + 18, sy + 30);
  ctx.lineTo(cx + 14, sy + 46);
  ctx.lineTo(cx - 14, sy + 46);
  ctx.lineTo(cx - 18, sy + 30);
  ctx.lineTo(cx - 27, sy + 14);
  ctx.closePath();
  ctx.fill();

  // Individual prismatic diamond facets (cyan, indigo, ice-white)
  const facet = (pts: number[], col: string) => {
    ctx.fillStyle = col;
    ctx.beginPath();
    ctx.moveTo(pts[0], pts[1]);
    for (let i = 2; i < pts.length; i += 2) ctx.lineTo(pts[i], pts[i + 1]);
    ctx.closePath();
    ctx.fill();
  };

  facet([cx - 32, sy - 16, cx - 18, sy - 42, cx, sy - 20, cx - 18, sy + 2], '#38bdf8');
  facet([cx - 18, sy - 42, cx, sy - 48, cx + 18, sy - 42, cx, sy - 20], '#e0f2fe');
  facet([cx + 18, sy - 42, cx + 32, sy - 16, cx + 18, sy + 2, cx, sy - 20], '#6366f1');
  facet([cx - 32, sy - 16, cx - 18, sy + 2, cx - 27, sy + 14], '#0284c7');
  facet([cx + 32, sy - 16, cx + 27, sy + 14, cx + 18, sy + 2], '#4338ca');
  facet([cx - 18, sy + 2, cx, sy - 20, cx + 18, sy + 2, cx, sy + 18], '#7dd3fc');
  facet([cx - 18, sy + 30, cx, sy + 18, cx + 18, sy + 30, cx + 14, sy + 46, cx - 14, sy + 46], '#bae6fd');

  // Crisp facet wireframe edge highlights
  ctx.strokeStyle = 'rgba(240,249,255,0.68)';
  ctx.lineWidth = 1.1;
  ctx.beginPath();
  ctx.moveTo(cx - 18, sy - 42);
  ctx.lineTo(cx, sy - 20);
  ctx.lineTo(cx + 18, sy - 42);
  ctx.moveTo(cx - 32, sy - 16);
  ctx.lineTo(cx - 18, sy + 2);
  ctx.lineTo(cx, sy - 20);
  ctx.lineTo(cx + 18, sy + 2);
  ctx.lineTo(cx + 32, sy - 16);
  ctx.stroke();

  // Deep obsidian eye sockets with glowing cyan inner iris core
  ctx.fillStyle = '#082f49';
  facet([cx - 21, sy - 6, cx - 6, sy - 11, cx - 7, sy + 7, cx - 19, sy + 6], '#082f49');
  facet([cx + 21, sy - 6, cx + 6, sy - 11, cx + 7, sy + 7, cx + 19, sy + 6], '#082f49');

  const eyeGlow = 0.65 + 0.35 * Math.sin(time * 4.2);
  ctx.fillStyle = `rgba(34,211,238,${eyeGlow.toFixed(2)})`;
  ctx.beginPath();
  ctx.arc(cx - 13, sy - 1, 3.2, 0, Math.PI * 2);
  ctx.arc(cx + 13, sy - 1, 3.2, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#ffffff';
  ctx.beginPath();
  ctx.arc(cx - 13, sy - 1, 1.4, 0, Math.PI * 2);
  ctx.arc(cx + 13, sy - 1, 1.4, 0, Math.PI * 2);
  ctx.fill();

  // Nasal cavity & carved jaw teeth
  facet([cx, sy + 7, cx - 5, sy + 18, cx + 5, sy + 18], '#082f49');
  ctx.fillStyle = '#0c4a6e';
  for (let i = -2; i <= 2; i++) {
    ctx.fillRect(cx + i * 5.2 - 1, sy + 28, 2, 16);
  }
  ctx.fillRect(cx - 14, sy + 35, 28, 1.6);

  // Prismatic rotating sparkle on forehead crystal
  const spark = Math.max(0, Math.sin(time * 3.4 + 1));
  if (spark > 0.35) {
    const r = 6 * spark;
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(cx - 6 - r, sy - 32);
    ctx.lineTo(cx - 6 + r, sy - 32);
    ctx.moveTo(cx - 6, sy - 32 - r);
    ctx.lineTo(cx - 6, sy - 32 + r);
    ctx.stroke();
  }
}

// ----------------------------------------------------------------------------
// 8. STREKA NEON FIST — Monumental obsidian & neon-gold armored gauntlet
// ----------------------------------------------------------------------------

function drawStrekaNeonFist(ctx: CanvasRenderingContext2D, w: number, baseY: number, time: number): void {
  const cx = w * 0.5;
  const pulse = 0.55 + 0.45 * Math.sin(time * 4.4);

  // Armored obsidian forearm rising from plinth
  const cuffG = ctx.createLinearGradient(cx - 24, baseY - 52, cx + 24, baseY);
  cuffG.addColorStop(0, '#334155');
  cuffG.addColorStop(0.5, '#111827');
  cuffG.addColorStop(1, '#090d14');
  ctx.fillStyle = cuffG;
  ctx.beginPath();
  ctx.moveTo(cx - 25, baseY);
  ctx.lineTo(cx - 21, baseY - 50);
  ctx.lineTo(cx + 21, baseY - 50);
  ctx.lineTo(cx + 25, baseY);
  ctx.closePath();
  ctx.fill();
  ctx.strokeStyle = '#f5b942';
  ctx.lineWidth = 1.8;
  ctx.stroke();

  // Glowing Streka Neon Wrist Band
  ctx.fillStyle = `rgba(34,211,238,${(0.28 + pulse * 0.45).toFixed(2)})`;
  ctx.fillRect(cx - 23, baseY - 30, 46, 10);
  ctx.fillStyle = '#f5b942';
  ctx.fillRect(cx - 23, baseY - 31, 46, 2);
  ctx.fillRect(cx - 23, baseY - 20, 46, 2);

  // Monumental clenched hexagonal gauntlet fist
  const fistG = ctx.createLinearGradient(cx - 38, baseY - 122, cx + 38, baseY - 46);
  fistG.addColorStop(0, '#fef08a');
  fistG.addColorStop(0.35, '#f5b942');
  fistG.addColorStop(0.75, '#b45309');
  fistG.addColorStop(1, '#1e293b');
  ctx.fillStyle = fistG;
  ctx.beginPath();
  ctx.moveTo(cx - 29, baseY - 48);
  ctx.lineTo(cx - 38, baseY - 88);
  ctx.lineTo(cx - 32, baseY - 114);
  ctx.lineTo(cx - 14, baseY - 124);
  ctx.lineTo(cx + 20, baseY - 124);
  ctx.lineTo(cx + 36, baseY - 108);
  ctx.lineTo(cx + 34, baseY - 76);
  ctx.lineTo(cx + 26, baseY - 48);
  ctx.closePath();
  ctx.fill();
  ctx.strokeStyle = '#0f172a';
  ctx.lineWidth = 2.2;
  ctx.stroke();

  // Articulated dark obsidian finger armor segments
  for (let i = 0; i < 4; i++) {
    const fx = cx - 29 + i * 15;
    ctx.fillStyle = '#111827';
    ctx.fillRect(fx, baseY - 116, 12.5, 32);
    ctx.strokeStyle = '#f5b942';
    ctx.lineWidth = 1.4;
    ctx.strokeRect(fx, baseY - 116, 12.5, 32);
    // Gold knuckle plate highlight
    ctx.fillStyle = '#fde047';
    ctx.fillRect(fx + 2, baseY - 114, 8.5, 7);
  }

  // Heavy plated thumb locking across front of fist
  ctx.fillStyle = '#f5b942';
  ctx.beginPath();
  ctx.roundRect(cx - 34, baseY - 84, 48, 17, 4);
  ctx.fill();
  ctx.strokeStyle = '#78350f';
  ctx.lineWidth = 1.8;
  ctx.stroke();
  ctx.fillStyle = '#fef08a';
  ctx.fillRect(cx - 30, baseY - 82, 38, 4);

  // Crackling cyan energy vein across gauntlet knuckles
  ctx.strokeStyle = `rgba(34,211,238,${(0.55 + pulse * 0.45).toFixed(2)})`;
  ctx.lineWidth = 2.4;
  ctx.beginPath();
  ctx.moveTo(cx - 34, baseY - 96);
  ctx.lineTo(cx - 12, baseY - 92);
  ctx.lineTo(cx + 4, baseY - 100);
  ctx.lineTo(cx + 32, baseY - 95);
  ctx.stroke();
}

// ----------------------------------------------------------------------------
// 9. TROLLFACE MONOLITH — Carved granite stele with gold inlay & iconic grin
// ----------------------------------------------------------------------------

function drawTrollfaceMonolith(ctx: CanvasRenderingContext2D, w: number, baseY: number): void {
  const cx = w * 0.5;

  // Towering tapered granite/basalt stele monolith
  const slabG = ctx.createLinearGradient(12, 10, w - 12, baseY);
  slabG.addColorStop(0, '#27272a');
  slabG.addColorStop(0.5, '#18181b');
  slabG.addColorStop(1, '#09090b');
  ctx.fillStyle = slabG;
  ctx.beginPath();
  ctx.moveTo(12, baseY);
  ctx.lineTo(18, 16);
  ctx.lineTo(26, 8);
  ctx.lineTo(w - 26, 8);
  ctx.lineTo(w - 18, 16);
  ctx.lineTo(w - 12, baseY);
  ctx.closePath();
  ctx.fill();

  // Left stone bevel highlight + gold inlay border frame
  ctx.strokeStyle = 'rgba(255,255,255,0.16)';
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  ctx.moveTo(13, baseY - 2);
  ctx.lineTo(19, 16);
  ctx.lineTo(26, 9);
  ctx.lineTo(w - 26, 9);
  ctx.stroke();

  ctx.strokeStyle = '#d4af37';
  ctx.lineWidth = 1.6;
  ctx.strokeRect(21, 18, w - 42, baseY - 28);
  ctx.strokeStyle = 'rgba(212,175,55,0.35)';
  ctx.lineWidth = 1;
  ctx.strokeRect(25, 22, w - 50, baseY - 36);

  // Subtle carved antiquity stone crack
  ctx.strokeStyle = 'rgba(0,0,0,0.65)';
  ctx.lineWidth = 1.4;
  ctx.beginPath();
  ctx.moveTo(w - 18, 28);
  ctx.lineTo(w - 29, 40);
  ctx.lineTo(w - 24, 52);
  ctx.stroke();

  // Iconic Stylized Mischievous Grin Relief (alabaster white carved face)
  const fy = baseY * 0.54;
  ctx.fillStyle = '#f8fafc';
  ctx.beginPath();
  ctx.moveTo(cx - 28, fy - 4);
  ctx.quadraticCurveTo(cx - 26, fy - 26, cx + 2, fy - 24);
  ctx.quadraticCurveTo(cx + 28, fy - 22, cx + 28, fy - 4);
  ctx.quadraticCurveTo(cx + 27, fy + 16, cx + 10, fy + 24);
  ctx.quadraticCurveTo(cx - 6, fy + 29, cx - 22, fy + 16);
  ctx.quadraticCurveTo(cx - 30, fy + 8, cx - 28, fy - 4);
  ctx.closePath();
  ctx.fill();
  ctx.strokeStyle = '#18181b';
  ctx.lineWidth = 2.2;
  ctx.stroke();

  // Sculpted forehead wrinkle lines & raised smug brows
  ctx.strokeStyle = '#3f3f46';
  ctx.lineWidth = 1.3;
  ctx.beginPath();
  ctx.moveTo(cx - 14, fy - 17);
  ctx.quadraticCurveTo(cx, fy - 20, cx + 14, fy - 17);
  ctx.moveTo(cx - 20, fy - 11);
  ctx.quadraticCurveTo(cx - 10, fy - 15, cx - 2, fy - 10);
  ctx.moveTo(cx + 3, fy - 11);
  ctx.quadraticCurveTo(cx + 12, fy - 15, cx + 21, fy - 10);
  ctx.stroke();

  // Narrow squinted mischievous eyes
  ctx.fillStyle = '#09090b';
  ctx.beginPath();
  ctx.ellipse(cx - 11, fy - 7, 7, 2.5, -0.08, 0, Math.PI * 2);
  ctx.ellipse(cx + 12, fy - 7, 7, 2.5, 0.08, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(cx - 14, fy - 8, 2.2, 1.8);
  ctx.fillRect(cx + 9, fy - 8, 2.2, 1.8);

  // Cheekbone crease & nose hook
  ctx.strokeStyle = '#18181b';
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  ctx.moveTo(cx, fy - 6);
  ctx.lineTo(cx + 4, fy + 1);
  ctx.lineTo(cx - 2, fy + 2);
  ctx.stroke();

  // Wide toothy iconic grin with segmented teeth grid
  ctx.fillStyle = '#09090b';
  ctx.beginPath();
  ctx.moveTo(cx - 23, fy + 4);
  ctx.quadraticCurveTo(cx + 2, fy + 24, cx + 24, fy + 1);
  ctx.quadraticCurveTo(cx + 22, fy + 17, cx + 2, fy + 21);
  ctx.quadraticCurveTo(cx - 18, fy + 19, cx - 23, fy + 4);
  ctx.closePath();
  ctx.fill();

  ctx.fillStyle = '#ffffff';
  ctx.beginPath();
  ctx.moveTo(cx - 19, fy + 6);
  ctx.quadraticCurveTo(cx + 2, fy + 16, cx + 20, fy + 4);
  ctx.quadraticCurveTo(cx + 16, fy + 15, cx + 2, fy + 17);
  ctx.quadraticCurveTo(cx - 13, fy + 15, cx - 19, fy + 6);
  ctx.closePath();
  ctx.fill();

  // Vertical teeth grid lines
  ctx.strokeStyle = '#09090b';
  ctx.lineWidth = 1.1;
  ctx.beginPath();
  for (let tx = -12; tx <= 12; tx += 6) {
    ctx.moveTo(cx + tx, fy + 7);
    ctx.lineTo(cx + tx, fy + 16);
  }
  ctx.moveTo(cx - 15, fy + 12);
  ctx.lineTo(cx + 15, fy + 11);
  ctx.stroke();
}

// ----------------------------------------------------------------------------
// 10. GOLDEN NUKE TOTEM — Brass/gold tactical warhead, hazard bands & glowing core
// ----------------------------------------------------------------------------

function drawGoldenNukeTotem(ctx: CanvasRenderingContext2D, w: number, baseY: number, time: number): void {
  const cx = w * 0.5;
  const glow = 0.55 + 0.45 * Math.sin(time * 3.8);

  // Heavy steel launch cradle struts
  ctx.fillStyle = '#334155';
  ctx.fillRect(14, baseY - 34, 9, 34);
  ctx.fillRect(w - 23, baseY - 34, 9, 34);
  ctx.fillStyle = '#64748b';
  ctx.fillRect(12, baseY - 36, 13, 5);
  ctx.fillRect(w - 25, baseY - 36, 13, 5);

  // Swept stabilizing tail fins with crimson trim
  ctx.fillStyle = '#991b1b';
  ctx.beginPath();
  ctx.moveTo(cx - 22, baseY - 6);
  ctx.lineTo(cx - 42, baseY - 2);
  ctx.lineTo(cx - 42, baseY - 22);
  ctx.lineTo(cx - 22, baseY - 52);
  ctx.closePath();
  ctx.fill();
  ctx.beginPath();
  ctx.moveTo(cx + 22, baseY - 6);
  ctx.lineTo(cx + 42, baseY - 2);
  ctx.lineTo(cx + 42, baseY - 22);
  ctx.lineTo(cx + 22, baseY - 52);
  ctx.closePath();
  ctx.fill();
  ctx.strokeStyle = '#facc15';
  ctx.lineWidth = 1.4;
  ctx.stroke();

  // Gleaming 24K Brass & Gold Ogive Warhead Body
  const nukeG = ctx.createLinearGradient(cx - 26, 12, cx + 26, baseY);
  nukeG.addColorStop(0, '#fef9c3');
  nukeG.addColorStop(0.28, '#fde047');
  nukeG.addColorStop(0.65, '#d97706');
  nukeG.addColorStop(1, '#78350f');
  ctx.fillStyle = nukeG;
  ctx.beginPath();
  ctx.moveTo(cx - 24, baseY - 6);
  ctx.lineTo(cx - 24, 58);
  ctx.quadraticCurveTo(cx - 24, 14, cx, 8);
  ctx.quadraticCurveTo(cx + 24, 14, cx + 24, 58);
  ctx.lineTo(cx + 24, baseY - 6);
  ctx.closePath();
  ctx.fill();
  ctx.strokeStyle = '#78350f';
  ctx.lineWidth = 1.8;
  ctx.stroke();

  // Chrome-gold nosecone tip cap
  ctx.fillStyle = '#e2e8f0';
  ctx.beginPath();
  ctx.moveTo(cx - 10, 22);
  ctx.quadraticCurveTo(cx, 6, cx + 10, 22);
  ctx.closePath();
  ctx.fill();

  // Diagonal yellow/black hazard stripe collar
  ctx.save();
  ctx.beginPath();
  ctx.rect(cx - 24, 54, 48, 13);
  ctx.clip();
  ctx.fillStyle = '#18181b';
  ctx.fillRect(cx - 24, 54, 48, 13);
  ctx.fillStyle = '#facc15';
  for (let hx = cx - 32; hx < cx + 32; hx += 12) {
    ctx.beginPath();
    ctx.moveTo(hx, 67);
    ctx.lineTo(hx + 6, 67);
    ctx.lineTo(hx + 12, 54);
    ctx.lineTo(hx + 6, 54);
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();

  // Radioactive trefoil medallion
  const ty = 94;
  ctx.fillStyle = '#18181b';
  ctx.beginPath();
  ctx.arc(cx, ty, 15, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = '#facc15';
  ctx.lineWidth = 1.5;
  ctx.stroke();

  ctx.fillStyle = '#facc15';
  for (let i = 0; i < 3; i++) {
    const a = (i * Math.PI * 2) / 3 - Math.PI * 0.5;
    ctx.beginPath();
    ctx.moveTo(cx, ty);
    ctx.arc(cx, ty, 11.5, a - 0.46, a + 0.46);
    ctx.closePath();
    ctx.fill();
  }
  ctx.fillStyle = '#18181b';
  ctx.beginPath();
  ctx.arc(cx, ty, 3.6, 0, Math.PI * 2);
  ctx.fill();

  // Glowing reactor core vent slits near lower hull
  const ventY = baseY - 30;
  ctx.fillStyle = '#18181b';
  ctx.fillRect(cx - 16, ventY, 32, 16);
  ctx.fillStyle = `rgba(34,211,238,${(0.45 + glow * 0.55).toFixed(2)})`;
  for (let v = 0; v < 3; v++) {
    ctx.fillRect(cx - 12 + v * 9, ventY + 3, 5.5, 10);
  }

  // Vertical metallic specular sheen
  ctx.fillStyle = 'rgba(255,255,240,0.28)';
  ctx.fillRect(cx - 15, 30, 5, baseY - 42);
}
