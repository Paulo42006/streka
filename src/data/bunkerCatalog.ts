import type { WeaponId } from '../core/types';

// ============================================================================
// STREKA BUNKER — Phase 1 Data Model & Rich Predefined Catalog
// ============================================================================

export type FloorId = -1 | 1 | 2;

export type BunkerItemCategory =
  | 'theme'
  | 'structure'
  | 'sculpture'
  | 'trophy'
  | 'furniture'
  | 'weapon_rack'
  | 'shooting_range';

export type BunkerColliderKind = 'solid' | 'oneWay' | 'ramp_lr' | 'ramp_rl' | 'ladder';

export interface BunkerColliderDef {
  /** Relative to placed item top-left (x, y) in px. Automatically mirrored when `obj.flipX === true`. */
  x: number;
  y: number;
  w: number;
  h: number;
  kind: BunkerColliderKind;
  climbable?: boolean;
}

export type BunkerLightingPresetId =
  | 'tactical_warm'
  | 'led'
  | 'neon'
  | 'spotlight'
  | 'alarm'
  | 'cyber_pulse';

export type BunkerBackdropId =
  | 'underground'
  | 'city'
  | 'space'
  | 'beach'
  | 'tactical';

export type BunkerUnlockRule =
  | { type: 'achievement'; id: string }
  | { type: 'rank'; id: string; minLevel: number };

export interface BunkerFloorDef {
  id: FloorId;
  code: 'basement' | 'main' | 'upper';
  name: string;
  subtitle: string;
  unlockPrice: number;
  defaultUnlocked: boolean;
  width: number;
  height: number;
  /** Display order from top (Upper) to bottom (Basement). */
  displayOrder: number;
}

export interface BunkerLightingPreset {
  id: BunkerLightingPresetId;
  name: string;
  description: string;
  accentColor: string;
  glowColor: string;
  ambientTint: string;
  ambientAlpha: number;
}

export interface BunkerBackdropDef {
  id: BunkerBackdropId;
  name: string;
  description: string;
  skyTop: string;
  skyBottom: string;
  horizonColor: string;
  allowedFloors: FloorId[];
}

export interface BunkerThemeDef {
  id: string;
  name: string;
  description: string;
  price: number;
  defaultUnlocked?: boolean;
  wallColor: string;
  wallPattern: 'concrete' | 'hex_grid' | 'gold_panel' | 'hull_plate' | 'stucco' | 'hazard_steel' | 'arcade_tile';
  floorColor: string;
  floorTrimColor: string;
  accentColor: string;
  defaultLighting: BunkerLightingPresetId;
  defaultBackdrop: BunkerBackdropId;
}

export interface BunkerCatalogItem {
  id: string;
  category: BunkerItemCategory;
  name: string;
  description: string;
  /** Strekas cost. STRICTLY 0 whenever `unlockBy` is defined (earned trophies cost no Strekas). */
  price: number;
  unlockBy?: BunkerUnlockRule;
  /** Footprint dimensions in world px (used for Phase 2 placement & server bounds validation). */
  width: number;
  height: number;
  solid: boolean;
  interactive: boolean;
  interactionKind?: string;
  /** Optional explicit silhouette-matched sub-colliders (relative to item top-left). */
  colliders?: readonly BunkerColliderDef[];
  allowedFloors: FloorId[];
  /** Weapon ID for `weapon_rack` items (enables equipping in Phase 2). */
  weaponId?: WeaponId;
  /** Theme ID for `theme` items. */
  themeId?: string;
  /** Vector/SVG key for Phase 2 renderer. */
  svgKey?: string;
  /** Visual styling hints for SVG/Canvas rendering. */
  styleMeta?: Record<string, string | number>;
}

export interface BunkerPlacedObject {
  uid: string;
  itemId: string;
  floor: FloorId;
  x: number;
  y: number;
  width: number;
  height: number;
  flipX?: boolean;
  rotation?: number;
  meta?: Record<string, string | number | boolean>;
}

export interface BunkerOwnerSummary {
  userId: string;
  username: string;
  level: number;
}

export interface BunkerViewerState {
  canViewNow: boolean;
  canLikeNow: boolean;
  viewedRecently: boolean;
  likedRecently: boolean;
  isOwner: boolean;
  nextViewEligibleAt: number | null;
  nextLikeEligibleAt: number | null;
}

export interface BunkerRecord {
  userId: string;
  title: string;
  bio: string;
  unlockedFloors: FloorId[];
  themeId: string;
  lightingPreset: BunkerLightingPresetId;
  backdropId: BunkerBackdropId;
  ownedItems: string[];
  objects: BunkerPlacedObject[];
  views: number;
  likes: number;
  updatedAt: string;
  ownerSummary?: BunkerOwnerSummary | null;
  viewerState?: BunkerViewerState;
}

export interface BunkerRankTier {
  id: 'rank_recruit' | 'rank_bronze' | 'rank_silver' | 'rank_gold' | 'rank_platinum' | 'rank_diamond' | 'rank_legend';
  name: string;
  minLevel: number;
  color: string;
  badgeBg: string;
}

// ----------------------------------------------------------------------------
// CORE CONSTANTS & FLOOR DEFINITIONS
// ----------------------------------------------------------------------------

export const BUNKER_MAX_OBJECTS = 160;
export const BUNKER_VIEW_DWELL_MS = 5000;
export const BUNKER_COOLDOWN_MS = 24 * 60 * 60 * 1000;

// Continuous vertical multi-floor world geometry (saved layouts stay floor-local & 100% backward compatible)
export const BUNKER_WORLD_WIDTH = 1600;
export const BUNKER_SLAB_H = 48;
export const BUNKER_SHAFT_X = 36;
export const BUNKER_SHAFT_W = 112;
export const BUNKER_CABIN_W = 104;
export const BUNKER_CABIN_H = 128;
export const BUNKER_CABIN_DECK_H = 14;
/** World Y top of each floor in the continuous vertical stack: F+2 (0..560), F+1 (608..1248), F-1 (1296..1856). */
export const BUNKER_FLOOR_WORLD_TOP: Readonly<Record<FloorId, number>> = {
  [2]: 0,
  [1]: 560 + BUNKER_SLAB_H, // 608
  [-1]: 560 + BUNKER_SLAB_H + 640 + BUNKER_SLAB_H, // 1296
};
export const BUNKER_WORLD_HEIGHT = BUNKER_FLOOR_WORLD_TOP[-1] + 560; // 1856

export function getFloorWorldY(floor: FloorId): number {
  return BUNKER_FLOOR_WORLD_TOP[floor] ?? BUNKER_FLOOR_WORLD_TOP[1];
}

export function getFloorDeckWorldY(floor: FloorId): number {
  const def = BUNKER_FLOOR_MAP[floor] ?? BUNKER_FLOOR_MAP[1];
  return getFloorWorldY(floor) + def.height;
}

export function getFloorAtWorldY(worldY: number): FloorId {
  if (worldY < BUNKER_FLOOR_WORLD_TOP[1] - BUNKER_SLAB_H * 0.5) return 2;
  if (worldY < BUNKER_FLOOR_WORLD_TOP[-1] - BUNKER_SLAB_H * 0.5) return 1;
  return -1;
}

export const BUNKER_DEFAULT_THEME_ID = 'theme_tactical_concrete';
export const BUNKER_DEFAULT_LIGHTING_ID: BunkerLightingPresetId = 'tactical_warm';
export const BUNKER_DEFAULT_BACKDROP_ID: BunkerBackdropId = 'underground';
export const STARTER_OWNED_BUNKER_ITEMS: readonly string[] = [BUNKER_DEFAULT_THEME_ID] as const;

export const BUNKER_FLOORS: readonly BunkerFloorDef[] = [
  {
    id: 2,
    code: 'upper',
    name: 'Upper Floor',
    subtitle: 'Penthouse observation deck & skyline lounge',
    unlockPrice: 1800,
    defaultUnlocked: false,
    width: 1600,
    height: 560,
    displayOrder: 0,
  },
  {
    id: 1,
    code: 'main',
    name: 'Main Floor',
    subtitle: 'Primary command hall & armory showcase',
    unlockPrice: 0,
    defaultUnlocked: true,
    width: 1600,
    height: 640,
    displayOrder: 1,
  },
  {
    id: -1,
    code: 'basement',
    name: 'Basement',
    subtitle: 'Subterranean vault & reinforced shooting range',
    unlockPrice: 1200,
    defaultUnlocked: false,
    width: 1600,
    height: 560,
    displayOrder: 2,
  },
] as const;

export const BUNKER_FLOOR_MAP: Readonly<Record<FloorId, BunkerFloorDef>> = {
  [-1]: BUNKER_FLOORS[2],
  [1]: BUNKER_FLOORS[1],
  [2]: BUNKER_FLOORS[0],
};

export function getBunkerFloor(id: FloorId): BunkerFloorDef {
  return BUNKER_FLOOR_MAP[id];
}

// ----------------------------------------------------------------------------
// RANK TIERS (Used for Rank Trophies & Profile Preview Badge)
// ----------------------------------------------------------------------------

export const BUNKER_RANK_TIERS: readonly BunkerRankTier[] = [
  { id: 'rank_recruit', name: 'Recruit', minLevel: 1, color: '#94a3b8', badgeBg: 'rgba(148,163,184,0.16)' },
  { id: 'rank_bronze', name: 'Bronze', minLevel: 5, color: '#d97742', badgeBg: 'rgba(217,119,66,0.18)' },
  { id: 'rank_silver', name: 'Silver', minLevel: 10, color: '#cbd5e1', badgeBg: 'rgba(203,213,225,0.2)' },
  { id: 'rank_gold', name: 'Gold', minLevel: 20, color: '#f5b942', badgeBg: 'rgba(245,185,66,0.2)' },
  { id: 'rank_platinum', name: 'Platinum', minLevel: 35, color: '#38bdf8', badgeBg: 'rgba(56,189,248,0.2)' },
  { id: 'rank_diamond', name: 'Diamond', minLevel: 50, color: '#a78bfa', badgeBg: 'rgba(167,139,250,0.22)' },
  { id: 'rank_legend', name: 'Legend', minLevel: 75, color: '#f43f5e', badgeBg: 'rgba(244,63,94,0.22)' },
] as const;

export function getRankForLevel(level: number): BunkerRankTier {
  const lv = Math.max(1, Math.floor(Number.isFinite(level) ? level : 1));
  let best = BUNKER_RANK_TIERS[0];
  for (const tier of BUNKER_RANK_TIERS) {
    if (lv >= tier.minLevel) best = tier;
  }
  return best;
}

// ----------------------------------------------------------------------------
// LIGHTING PRESETS, EXTERIOR BACKDROPS & COMPLETE THEMES
// ----------------------------------------------------------------------------

export const BUNKER_LIGHTING_PRESETS: readonly BunkerLightingPreset[] = [
  {
    id: 'tactical_warm',
    name: 'Tactical Warm',
    description: 'Amber overhead halogen strips with crisp shadows.',
    accentColor: '#f5b942',
    glowColor: 'rgba(245, 185, 66, 0.28)',
    ambientTint: '#1a1712',
    ambientAlpha: 0.24,
  },
  {
    id: 'led',
    name: 'Studio LED',
    description: 'Clean high-contrast daylight LED bars for gallery clarity.',
    accentColor: '#e2e8f0',
    glowColor: 'rgba(226, 232, 240, 0.26)',
    ambientTint: '#101824',
    ambientAlpha: 0.16,
  },
  {
    id: 'neon',
    name: 'Neon Lounge',
    description: 'Magenta and cyan accent tubes with vibrant floor reflections.',
    accentColor: '#ec4899',
    glowColor: 'rgba(236, 72, 153, 0.34)',
    ambientTint: '#1d0d29',
    ambientAlpha: 0.32,
  },
  {
    id: 'spotlight',
    name: 'Museum Spotlight',
    description: 'Focused overhead museum beams highlighting trophies & busts.',
    accentColor: '#fde047',
    glowColor: 'rgba(253, 224, 71, 0.30)',
    ambientTint: '#0b0d12',
    ambientAlpha: 0.42,
  },
  {
    id: 'alarm',
    name: 'Red Alert',
    description: 'Pulsing crimson bunker klaxon beacons.',
    accentColor: '#ef4444',
    glowColor: 'rgba(239, 68, 68, 0.36)',
    ambientTint: '#240b0d',
    ambientAlpha: 0.35,
  },
  {
    id: 'cyber_pulse',
    name: 'Cyber Pulse',
    description: 'Electric cyan wave lighting tuned for synthwave chambers.',
    accentColor: '#22d3ee',
    glowColor: 'rgba(34, 211, 238, 0.34)',
    ambientTint: '#071b24',
    ambientAlpha: 0.3,
  },
] as const;

export const BUNKER_BACKDROPS: readonly BunkerBackdropDef[] = [
  {
    id: 'underground',
    name: 'Subterranean Rock',
    description: 'Reinforced bedrock shaft with ventilation ducts.',
    skyTop: '#0d1016',
    skyBottom: '#1a1f28',
    horizonColor: '#2a313f',
    allowedFloors: [-1, 1, 2],
  },
  {
    id: 'city',
    name: 'Neon Metropolis',
    description: 'Midnight skyline towers and distant rooftop beacons.',
    skyTop: '#090d1f',
    skyBottom: '#1e1b4b',
    horizonColor: '#ec4899',
    allowedFloors: [1, 2],
  },
  {
    id: 'space',
    name: 'Low-Orbit Space',
    description: 'Starfield viewport overlooking a glowing planetary rim.',
    skyTop: '#02040a',
    skyBottom: '#0b1630',
    horizonColor: '#38bdf8',
    allowedFloors: [1, 2],
  },
  {
    id: 'beach',
    name: 'Sunset Coastline',
    description: 'Golden ocean horizon with palm silhouettes.',
    skyTop: '#1e1b4b',
    skyBottom: '#c2410c',
    horizonColor: '#fbbf24',
    allowedFloors: [1, 2],
  },
  {
    id: 'tactical',
    name: 'Mountain Outpost',
    description: 'Foggy alpine radar ridge with searchlight sweeps.',
    skyTop: '#0c151c',
    skyBottom: '#1f2e38',
    horizonColor: '#4ade80',
    allowedFloors: [-1, 1, 2],
  },
] as const;

export const BUNKER_THEMES: readonly BunkerThemeDef[] = [
  {
    id: 'theme_tactical_concrete',
    name: 'Tactical Concrete',
    description: 'Reinforced brushed concrete walls, steel catwalk trim, and warm bunker lighting.',
    price: 0,
    defaultUnlocked: true,
    wallColor: '#1b2029',
    wallPattern: 'concrete',
    floorColor: '#282f3b',
    floorTrimColor: '#f5b942',
    accentColor: '#f5b942',
    defaultLighting: 'tactical_warm',
    defaultBackdrop: 'underground',
  },
  {
    id: 'theme_cyber_neon',
    name: 'Cyber Neon Grid',
    description: 'Obsidian carbon panels interlaced with glowing cyan & magenta circuit conduits.',
    price: 650,
    wallColor: '#0e1120',
    wallPattern: 'hex_grid',
    floorColor: '#161b33',
    floorTrimColor: '#22d3ee',
    accentColor: '#22d3ee',
    defaultLighting: 'cyber_pulse',
    defaultBackdrop: 'city',
  },
  {
    id: 'theme_gold_vault',
    name: 'Gilded Vault',
    description: 'Polished obsidian marble and 24K bullion trim designed for elite trophy halls.',
    price: 1200,
    wallColor: '#19140e',
    wallPattern: 'gold_panel',
    floorColor: '#292116',
    floorTrimColor: '#fbbf24',
    accentColor: '#fde047',
    defaultLighting: 'spotlight',
    defaultBackdrop: 'underground',
  },
  {
    id: 'theme_orbital_deck',
    name: 'Orbital Command Deck',
    description: 'Titanium starship bulkheads paired with panoramic deep-space viewport framing.',
    price: 1100,
    wallColor: '#111827',
    wallPattern: 'hull_plate',
    floorColor: '#1e293b',
    floorTrimColor: '#38bdf8',
    accentColor: '#38bdf8',
    defaultLighting: 'led',
    defaultBackdrop: 'space',
  },
  {
    id: 'theme_sunset_villa',
    name: 'Coastal Safehouse',
    description: 'Warm sandstone masonry, cedar floor decking, and golden coastal sunset windows.',
    price: 850,
    wallColor: '#291e1a',
    wallPattern: 'stucco',
    floorColor: '#3f2c22',
    floorTrimColor: '#fb923c',
    accentColor: '#fb923c',
    defaultLighting: 'tactical_warm',
    defaultBackdrop: 'beach',
  },
  {
    id: 'theme_red_alert',
    name: 'Red Alert Silo',
    description: 'Blast-door armor plating with yellow/black hazard chevrons and klaxon lighting.',
    price: 900,
    wallColor: '#1c1215',
    wallPattern: 'hazard_steel',
    floorColor: '#2a1a1d',
    floorTrimColor: '#ef4444',
    accentColor: '#ef4444',
    defaultLighting: 'alarm',
    defaultBackdrop: 'tactical',
  },
  {
    id: 'theme_midnight_arcade',
    name: 'Midnight Arcade Lounge',
    description: 'Retro synthwave grid flooring and ultraviolet accent trims for hangout bunkers.',
    price: 750,
    wallColor: '#160d26',
    wallPattern: 'arcade_tile',
    floorColor: '#22133a',
    floorTrimColor: '#e879f9',
    accentColor: '#ec4899',
    defaultLighting: 'neon',
    defaultBackdrop: 'city',
  },
] as const;

export const BUNKER_THEME_MAP: Readonly<Record<string, BunkerThemeDef>> = Object.fromEntries(
  BUNKER_THEMES.map((t) => [t.id, t]),
);

export const BUNKER_LIGHTING_MAP: Readonly<Record<BunkerLightingPresetId, BunkerLightingPreset>> = Object.fromEntries(
  BUNKER_LIGHTING_PRESETS.map((l) => [l.id, l]),
) as Record<BunkerLightingPresetId, BunkerLightingPreset>;

export const BUNKER_BACKDROP_MAP: Readonly<Record<BunkerBackdropId, BunkerBackdropDef>> = Object.fromEntries(
  BUNKER_BACKDROPS.map((b) => [b.id, b]),
) as Record<BunkerBackdropId, BunkerBackdropDef>;

// ----------------------------------------------------------------------------
// PREDEFINED CATALOG ITEMS BY CATEGORY
// ----------------------------------------------------------------------------

const ALL_FLOORS: FloorId[] = [-1, 1, 2];
const UPPER_AND_MAIN: FloorId[] = [1, 2];
const BASEMENT_AND_MAIN: FloorId[] = [-1, 1];

const THEME_ITEMS: BunkerCatalogItem[] = BUNKER_THEMES.map((t) => ({
  id: t.id,
  category: 'theme',
  name: t.name,
  description: t.description,
  price: t.price,
  width: 1600,
  height: 640,
  solid: false,
  interactive: false,
  allowedFloors: [...ALL_FLOORS],
  themeId: t.id,
  svgKey: `theme_${t.wallPattern}`,
  styleMeta: { wall: t.wallColor, floor: t.floorColor, accent: t.accentColor },
}));

const SCULPTURE_ITEMS: BunkerCatalogItem[] = [
  {
    id: 'sculp_maduro_bust',
    category: 'sculpture',
    name: 'Maduro Bust',
    description: 'Giant stylized stone & brass caricature bust on a ceremonial plinth.',
    price: 550,
    width: 112,
    height: 168,
    solid: true,
    interactive: true,
    interactionKind: 'inspect_statue',
    allowedFloors: [...ALL_FLOORS],
    svgKey: 'bust_maduro',
    styleMeta: { primary: '#d4a373', accent: '#ef4444', plinth: '#334155' },
  },
  {
    id: 'sculp_trump_gold_bust',
    category: 'sculpture',
    name: 'Trump Golden Bust',
    description: 'Oversized 24K plated parody bust with dramatic sculpted swoop.',
    price: 650,
    width: 116,
    height: 172,
    solid: true,
    interactive: true,
    interactionKind: 'inspect_statue',
    allowedFloors: [...ALL_FLOORS],
    svgKey: 'bust_trump_gold',
    styleMeta: { primary: '#f5b942', accent: '#fef08a', plinth: '#1e293b' },
  },
  {
    id: 'sculp_golden_ar',
    category: 'sculpture',
    name: 'Golden AR Monument',
    description: 'Towering chrome-and-gold Assault Rifle centerpiece mounted on marble.',
    price: 780,
    width: 180,
    height: 130,
    solid: true,
    interactive: false,
    allowedFloors: [...ALL_FLOORS],
    svgKey: 'statue_golden_ar',
    styleMeta: { primary: '#fbbf24', accent: '#fffbeb', plinth: '#1f2937' },
  },
  {
    id: 'sculp_golden_grenade',
    category: 'sculpture',
    name: 'Giant Golden Grenade',
    description: 'Colossal gilded frag grenade sculpture — pin securely welded.',
    price: 480,
    width: 108,
    height: 144,
    solid: true,
    interactive: false,
    allowedFloors: [...ALL_FLOORS],
    svgKey: 'statue_golden_grenade',
    styleMeta: { primary: '#f59e0b', accent: '#fde68a', plinth: '#27272a' },
  },
  {
    id: 'sculp_gigachad_bust',
    category: 'sculpture',
    name: 'Gigachad Operator Bust',
    description: 'Monolithic chiseled-granite jawline carved for absolute legends.',
    price: 600,
    width: 116,
    height: 176,
    solid: true,
    interactive: true,
    interactionKind: 'inspect_statue',
    allowedFloors: [...ALL_FLOORS],
    svgKey: 'bust_gigachad',
    styleMeta: { primary: '#cbd5e1', accent: '#64748b', plinth: '#0f172a' },
  },
  {
    id: 'sculp_doge_tactical',
    category: 'sculpture',
    name: 'Doge Tactical Statue',
    description: 'Stylized combat-helmeted Shiba monument. Much tactics, very bunker.',
    price: 520,
    width: 110,
    height: 152,
    solid: true,
    interactive: true,
    interactionKind: 'inspect_statue',
    allowedFloors: [...ALL_FLOORS],
    svgKey: 'statue_doge_tactical',
    styleMeta: { primary: '#eab308', accent: '#4ade80', plinth: '#1e293b' },
  },
  {
    id: 'sculp_diamond_skull',
    category: 'sculpture',
    name: 'Diamond Skull Monument',
    description: 'Faceted crystalline skull refracting bunker lights into prism beams.',
    price: 950,
    width: 120,
    height: 164,
    solid: true,
    interactive: false,
    allowedFloors: [...ALL_FLOORS],
    svgKey: 'statue_diamond_skull',
    styleMeta: { primary: '#38bdf8', accent: '#e0f2fe', plinth: '#0f172a' },
  },
  {
    id: 'sculp_streka_fist',
    category: 'sculpture',
    name: 'Streka Neon Fist',
    description: 'Giant hexagonal armored gauntlet crackling with signature gold plasma.',
    price: 880,
    width: 128,
    height: 184,
    solid: true,
    interactive: false,
    allowedFloors: [...ALL_FLOORS],
    svgKey: 'statue_streka_fist',
    styleMeta: { primary: '#f5b942', accent: '#22d3ee', plinth: '#111827' },
  },
  {
    id: 'sculp_trollface_monolith',
    category: 'sculpture',
    name: 'Trollface Monolith',
    description: 'Iconic grin etched into towering matte-black basalt.',
    price: 700,
    width: 114,
    height: 170,
    solid: true,
    interactive: true,
    interactionKind: 'inspect_statue',
    allowedFloors: [...ALL_FLOORS],
    svgKey: 'statue_trollface',
    styleMeta: { primary: '#f8fafc', accent: '#94a3b8', plinth: '#09090b' },
  },
  {
    id: 'sculp_golden_nuke',
    category: 'sculpture',
    name: 'Tactical Nuke Totem',
    description: 'Decommissioned chrome warhead standing upright in a steel cradle.',
    price: 920,
    width: 118,
    height: 196,
    solid: true,
    interactive: false,
    allowedFloors: [...ALL_FLOORS],
    svgKey: 'statue_nuke_totem',
    styleMeta: { primary: '#facc15', accent: '#ef4444', plinth: '#18181b' },
  },
];

// ALL trophies have price: 0 — strictly earned via Rank or Achievement (zero Strekas cost!)
const RANK_TROPHY_ITEMS: BunkerCatalogItem[] = [
  {
    id: 'trophy_rank_bronze',
    category: 'trophy',
    name: 'Bronze Rank Trophy',
    description: 'Earned automatically upon reaching Level 5. Free to place in your Bunker.',
    price: 0,
    unlockBy: { type: 'rank', id: 'rank_bronze', minLevel: 5 },
    width: 68,
    height: 104,
    solid: false,
    interactive: true,
    interactionKind: 'inspect_trophy',
    allowedFloors: [...ALL_FLOORS],
    svgKey: 'trophy_rank_bronze',
    styleMeta: { tier: 'bronze', primary: '#d97742', glow: '#fb923c' },
  },
  {
    id: 'trophy_rank_silver',
    category: 'trophy',
    name: 'Silver Rank Trophy',
    description: 'Earned automatically upon reaching Level 10. Free to place in your Bunker.',
    price: 0,
    unlockBy: { type: 'rank', id: 'rank_silver', minLevel: 10 },
    width: 72,
    height: 112,
    solid: false,
    interactive: true,
    interactionKind: 'inspect_trophy',
    allowedFloors: [...ALL_FLOORS],
    svgKey: 'trophy_rank_silver',
    styleMeta: { tier: 'silver', primary: '#cbd5e1', glow: '#f8fafc' },
  },
  {
    id: 'trophy_rank_gold',
    category: 'trophy',
    name: 'Gold Rank Trophy',
    description: 'Earned automatically upon reaching Level 20. Free to place in your Bunker.',
    price: 0,
    unlockBy: { type: 'rank', id: 'rank_gold', minLevel: 20 },
    width: 76,
    height: 120,
    solid: false,
    interactive: true,
    interactionKind: 'inspect_trophy',
    allowedFloors: [...ALL_FLOORS],
    svgKey: 'trophy_rank_gold',
    styleMeta: { tier: 'gold', primary: '#f5b942', glow: '#fef08a' },
  },
  {
    id: 'trophy_rank_platinum',
    category: 'trophy',
    name: 'Platinum Rank Trophy',
    description: 'Earned automatically upon reaching Level 35. Free to place in your Bunker.',
    price: 0,
    unlockBy: { type: 'rank', id: 'rank_platinum', minLevel: 35 },
    width: 80,
    height: 128,
    solid: false,
    interactive: true,
    interactionKind: 'inspect_trophy',
    allowedFloors: [...ALL_FLOORS],
    svgKey: 'trophy_rank_platinum',
    styleMeta: { tier: 'platinum', primary: '#38bdf8', glow: '#bae6fd' },
  },
  {
    id: 'trophy_rank_diamond',
    category: 'trophy',
    name: 'Diamond Rank Trophy',
    description: 'Earned automatically upon reaching Level 50. Free to place in your Bunker.',
    price: 0,
    unlockBy: { type: 'rank', id: 'rank_diamond', minLevel: 50 },
    width: 84,
    height: 136,
    solid: false,
    interactive: true,
    interactionKind: 'inspect_trophy',
    allowedFloors: [...ALL_FLOORS],
    svgKey: 'trophy_rank_diamond',
    styleMeta: { tier: 'diamond', primary: '#a78bfa', glow: '#ddd6fe' },
  },
  {
    id: 'trophy_rank_legend',
    category: 'trophy',
    name: 'Legend Rank Trophy',
    description: 'Earned automatically upon reaching Level 75. The pinnacle of Streka mastery.',
    price: 0,
    unlockBy: { type: 'rank', id: 'rank_legend', minLevel: 75 },
    width: 92,
    height: 148,
    solid: false,
    interactive: true,
    interactionKind: 'inspect_trophy',
    allowedFloors: [...ALL_FLOORS],
    svgKey: 'trophy_rank_legend',
    styleMeta: { tier: 'legend', primary: '#f43f5e', glow: '#fda4af' },
  },
];

// Canonical 12 Achievement Trophies matching Track 1 IDs (price: 0, strictly earned!)
const ACHIEVEMENT_TROPHY_ITEMS: BunkerCatalogItem[] = [
  {
    id: 'trophy_first_blood',
    category: 'trophy',
    name: 'First Blood Blade',
    description: 'Earned by unlocking the First Blood achievement.',
    price: 0,
    unlockBy: { type: 'achievement', id: 'ach_first_blood' },
    width: 64,
    height: 98,
    solid: false,
    interactive: true,
    interactionKind: 'inspect_trophy',
    allowedFloors: [...ALL_FLOORS],
    svgKey: 'trophy_first_blood',
    styleMeta: { primary: '#ef4444', accent: '#fca5a5' },
  },
  {
    id: 'trophy_centurion',
    category: 'trophy',
    name: 'Centurion Crest',
    description: 'Earned by unlocking the Centurion achievement.',
    price: 0,
    unlockBy: { type: 'achievement', id: 'ach_centurion' },
    width: 72,
    height: 108,
    solid: false,
    interactive: true,
    interactionKind: 'inspect_trophy',
    allowedFloors: [...ALL_FLOORS],
    svgKey: 'trophy_centurion',
    styleMeta: { primary: '#f59e0b', accent: '#fde68a' },
  },
  {
    id: 'trophy_reaper',
    category: 'trophy',
    name: 'Reaper Scythe Trophy',
    description: 'Earned by unlocking the Reaper achievement.',
    price: 0,
    unlockBy: { type: 'achievement', id: 'ach_reaper' },
    width: 76,
    height: 120,
    solid: false,
    interactive: true,
    interactionKind: 'inspect_trophy',
    allowedFloors: [...ALL_FLOORS],
    svgKey: 'trophy_reaper',
    styleMeta: { primary: '#c084fc', accent: '#f3e8ff' },
  },
  {
    id: 'trophy_headhunter',
    category: 'trophy',
    name: 'Headhunter Crosshair',
    description: 'Earned by unlocking the Headhunter achievement.',
    price: 0,
    unlockBy: { type: 'achievement', id: 'ach_headhunter' },
    width: 70,
    height: 106,
    solid: false,
    interactive: true,
    interactionKind: 'inspect_trophy',
    allowedFloors: [...ALL_FLOORS],
    svgKey: 'trophy_headhunter',
    styleMeta: { primary: '#fb7185', accent: '#ffe4e6' },
  },
  {
    id: 'trophy_nuke_core',
    category: 'trophy',
    name: 'Tactical Nuke Core',
    description: 'Earned by unlocking the Nuke Commander achievement.',
    price: 0,
    unlockBy: { type: 'achievement', id: 'ach_nuke_commander' },
    width: 78,
    height: 118,
    solid: false,
    interactive: true,
    interactionKind: 'inspect_trophy',
    allowedFloors: [...ALL_FLOORS],
    svgKey: 'trophy_nuke_core',
    styleMeta: { primary: '#facc15', accent: '#ef4444' },
  },
  {
    id: 'trophy_gungame_crown',
    category: 'trophy',
    name: 'Gun Game Crown',
    description: 'Earned by unlocking the Gun Game Victor achievement.',
    price: 0,
    unlockBy: { type: 'achievement', id: 'ach_gungame_victor' },
    width: 74,
    height: 112,
    solid: false,
    interactive: true,
    interactionKind: 'inspect_trophy',
    allowedFloors: [...ALL_FLOORS],
    svgKey: 'trophy_gungame_crown',
    styleMeta: { primary: '#f5b942', accent: '#fef9c3' },
  },
  {
    id: 'trophy_mirror_prism',
    category: 'trophy',
    name: 'Mirror Prism Relic',
    description: 'Earned by unlocking the Mirror Master achievement.',
    price: 0,
    unlockBy: { type: 'achievement', id: 'ach_mirror_master' },
    width: 70,
    height: 114,
    solid: false,
    interactive: true,
    interactionKind: 'inspect_trophy',
    allowedFloors: [...ALL_FLOORS],
    svgKey: 'trophy_mirror_prism',
    styleMeta: { primary: '#22d3ee', accent: '#ec4899' },
  },
  {
    id: 'trophy_ctf_banner',
    category: 'trophy',
    name: 'CTF Vanguard Banner',
    description: 'Earned by unlocking the CTF Hero achievement.',
    price: 0,
    unlockBy: { type: 'achievement', id: 'ach_ctf_hero' },
    width: 72,
    height: 128,
    solid: false,
    interactive: true,
    interactionKind: 'inspect_trophy',
    allowedFloors: [...ALL_FLOORS],
    svgKey: 'trophy_ctf_banner',
    styleMeta: { primary: '#3d8bff', accent: '#ff4d4f' },
  },
  {
    id: 'trophy_airdrop_chute',
    category: 'trophy',
    name: 'Airdrop Parachute Crest',
    description: 'Earned by unlocking the Airdrop Ace achievement.',
    price: 0,
    unlockBy: { type: 'achievement', id: 'ach_airdrop_ace' },
    width: 74,
    height: 112,
    solid: false,
    interactive: true,
    interactionKind: 'inspect_trophy',
    allowedFloors: [...ALL_FLOORS],
    svgKey: 'trophy_airdrop_chute',
    styleMeta: { primary: '#4ade80', accent: '#bbf7d0' },
  },
  {
    id: 'trophy_jetpack_wings',
    category: 'trophy',
    name: 'Jetpack Thruster Wings',
    description: 'Earned by unlocking the Jetpack Pilot achievement.',
    price: 0,
    unlockBy: { type: 'achievement', id: 'ach_jetpack_pilot' },
    width: 82,
    height: 108,
    solid: false,
    interactive: true,
    interactionKind: 'inspect_trophy',
    allowedFloors: [...ALL_FLOORS],
    svgKey: 'trophy_jetpack_wings',
    styleMeta: { primary: '#38bdf8', accent: '#f97316' },
  },
  {
    id: 'trophy_golden_vault',
    category: 'trophy',
    name: 'Golden Vault Emblem',
    description: 'Earned by unlocking the Tycoon achievement.',
    price: 0,
    unlockBy: { type: 'achievement', id: 'ach_tycoon' },
    width: 78,
    height: 114,
    solid: false,
    interactive: true,
    interactionKind: 'inspect_trophy',
    allowedFloors: [...ALL_FLOORS],
    svgKey: 'trophy_golden_vault',
    styleMeta: { primary: '#fbbf24', accent: '#fef08a' },
  },
  {
    id: 'trophy_architect_blueprint',
    category: 'trophy',
    name: 'Architect Blueprint Plaque',
    description: 'Earned by unlocking the Bunker Architect achievement.',
    price: 0,
    unlockBy: { type: 'achievement', id: 'ach_bunker_architect' },
    width: 84,
    height: 104,
    solid: false,
    interactive: true,
    interactionKind: 'inspect_trophy',
    allowedFloors: [...ALL_FLOORS],
    svgKey: 'trophy_architect_blueprint',
    styleMeta: { primary: '#38bdf8', accent: '#e0f2fe' },
  },
];

const FURNITURE_ITEMS: BunkerCatalogItem[] = [
  {
    id: 'furn_tactical_bed',
    category: 'furniture',
    name: 'Tactical Cot Bed',
    description: 'Reinforced operator bunk with springy mattress — soft bounce when jumped on.',
    price: 220,
    width: 152,
    height: 68,
    solid: true,
    interactive: true,
    interactionKind: 'bounce_soft',
    allowedFloors: [...ALL_FLOORS],
    svgKey: 'furn_tactical_bed',
    styleMeta: { bounceImpulse: 520, primary: '#475569', accent: '#f5b942' },
  },
  {
    id: 'furn_luxury_bed',
    category: 'furniture',
    name: 'Penthouse King Bed',
    description: 'Plush velvet king bed with memory-foam soft bounce.',
    price: 420,
    width: 184,
    height: 78,
    solid: true,
    interactive: true,
    interactionKind: 'bounce_soft',
    allowedFloors: [...UPPER_AND_MAIN],
    svgKey: 'furn_luxury_bed',
    styleMeta: { bounceImpulse: 560, primary: '#7f1d1d', accent: '#fbbf24' },
  },
  {
    id: 'furn_trampoline',
    category: 'furniture',
    name: 'Kinetic Trampoline',
    description: 'High-tension stunt pad that launches operators sky-high across floors.',
    price: 360,
    width: 136,
    height: 44,
    solid: true,
    interactive: true,
    interactionKind: 'bounce_high',
    allowedFloors: [...ALL_FLOORS],
    svgKey: 'furn_trampoline',
    styleMeta: { bounceImpulse: 920, primary: '#22d3ee', accent: '#0f172a' },
  },
  {
    id: 'furn_tactical_sofa',
    category: 'furniture',
    name: 'Tactical Lounge Sofa',
    description: 'Stitched obsidian leather couch for squad debriefs.',
    price: 240,
    width: 164,
    height: 72,
    solid: true,
    interactive: false,
    allowedFloors: [...ALL_FLOORS],
    svgKey: 'furn_tactical_sofa',
    styleMeta: { primary: '#1f2937', accent: '#94a3b8' },
  },
  {
    id: 'furn_arcade_cabinet',
    category: 'furniture',
    name: 'Retro Arcade Cabinet',
    description: 'Glowing CRT cabinet humming with classic 8-bit chiptunes.',
    price: 440,
    width: 82,
    height: 146,
    solid: true,
    interactive: true,
    interactionKind: 'arcade',
    allowedFloors: [...ALL_FLOORS],
    svgKey: 'furn_arcade_cabinet',
    styleMeta: { primary: '#6366f1', accent: '#ec4899' },
  },
  {
    id: 'furn_gaming_pc_desk',
    category: 'furniture',
    name: 'Pro Gaming PC Desk',
    description: 'Triple-monitor RGB command battlestation with liquid-cooled tower.',
    price: 520,
    width: 168,
    height: 112,
    solid: true,
    interactive: true,
    interactionKind: 'gaming_pc',
    allowedFloors: [...ALL_FLOORS],
    svgKey: 'furn_gaming_pc_desk',
    styleMeta: { primary: '#111827', accent: '#22d3ee' },
  },
  {
    id: 'furn_armored_safe',
    category: 'furniture',
    name: 'Armored Strekas Safe',
    description: 'Heavy blast-locked vault door stacked with hexagonal Strekas bullion.',
    price: 620,
    width: 112,
    height: 128,
    solid: true,
    interactive: true,
    interactionKind: 'safe',
    allowedFloors: [...BASEMENT_AND_MAIN],
    svgKey: 'furn_armored_safe',
    styleMeta: { primary: '#334155', accent: '#f5b942' },
  },
  {
    id: 'furn_neon_sign_streka',
    category: 'furniture',
    name: 'STREKA Neon Sign',
    description: 'Wall-mounted glowing glass tube sign radiating tactical gold.',
    price: 280,
    width: 172,
    height: 62,
    solid: false,
    interactive: true,
    interactionKind: 'neon_sign',
    allowedFloors: [...ALL_FLOORS],
    svgKey: 'furn_neon_sign',
    styleMeta: { primary: '#f5b942', glow: '#22d3ee' },
  },
  {
    id: 'furn_jukebox',
    category: 'furniture',
    name: 'Bunker Jukebox Radio',
    description: 'Interactive synth-tactical stereo cycling lobby & battle tracks.',
    price: 460,
    width: 88,
    height: 138,
    solid: true,
    interactive: true,
    interactionKind: 'jukebox',
    allowedFloors: [...ALL_FLOORS],
    svgKey: 'furn_jukebox',
    styleMeta: { primary: '#b45309', accent: '#38bdf8' },
  },
  {
    id: 'furn_light_switch',
    category: 'furniture',
    name: 'Disco / Alarm Light Switch',
    description: 'Wall-mounted breaker panel that toggles bunker lighting modes live.',
    price: 300,
    width: 48,
    height: 76,
    solid: false,
    interactive: true,
    interactionKind: 'light_switch',
    allowedFloors: [...ALL_FLOORS],
    svgKey: 'furn_light_switch',
    styleMeta: { primary: '#1e293b', accent: '#ef4444' },
  },
  {
    id: 'furn_mannequin',
    category: 'furniture',
    name: 'Skin Display Mannequin',
    description: 'Illuminated armor stand that showcases any unlocked skin loadout.',
    price: 380,
    width: 78,
    height: 142,
    solid: false,
    interactive: true,
    interactionKind: 'mannequin',
    allowedFloors: [...ALL_FLOORS],
    svgKey: 'furn_mannequin',
    styleMeta: { primary: '#475569', accent: '#f5b942' },
  },
  {
    id: 'furn_vending_machine',
    category: 'furniture',
    name: 'Tactical Vending Machine',
    description: 'Dispenses chilled nitro-cola cans on interaction.',
    price: 340,
    width: 92,
    height: 148,
    solid: true,
    interactive: true,
    interactionKind: 'vending_machine',
    allowedFloors: [...ALL_FLOORS],
    svgKey: 'furn_vending_machine',
    styleMeta: { primary: '#dc2626', accent: '#f8fafc' },
  },
  {
    id: 'furn_weight_bench',
    category: 'furniture',
    name: 'Heavy Weight Bench',
    description: 'Steel barbell rack for pre-match operator conditioning.',
    price: 260,
    width: 144,
    height: 92,
    solid: true,
    interactive: false,
    allowedFloors: [...BASEMENT_AND_MAIN],
    svgKey: 'furn_weight_bench',
    styleMeta: { primary: '#334155', accent: '#f59e0b' },
  },
  {
    id: 'furn_holo_war_table',
    category: 'furniture',
    name: 'Holographic War Table',
    description: 'Projects a rotating 3D tactical map of Streka arenas.',
    price: 680,
    width: 192,
    height: 108,
    solid: true,
    interactive: true,
    interactionKind: 'war_table',
    allowedFloors: [...UPPER_AND_MAIN],
    svgKey: 'furn_holo_war_table',
    styleMeta: { primary: '#0f172a', accent: '#22d3ee' },
  },
];

// ALL 15 weapons from src/core/types.ts (`WeaponId`)
const WEAPON_RACK_SPECS: ReadonlyArray<{
  weaponId: WeaponId;
  name: string;
  price: number;
  width: number;
  height: number;
  tier: 'sidearm' | 'primary' | 'melee' | 'power';
}> = [
  { weaponId: 'pistol', name: '9mm Pistol Rack', price: 150, width: 76, height: 64, tier: 'sidearm' },
  { weaponId: 'lpistol', name: 'Silenced Pistol Rack', price: 180, width: 80, height: 64, tier: 'sidearm' },
  { weaponId: 'mpistol', name: 'Machine Pistol Rack', price: 220, width: 82, height: 66, tier: 'sidearm' },
  { weaponId: 'revolver', name: 'Heavy Revolver Rack', price: 260, width: 84, height: 66, tier: 'sidearm' },
  { weaponId: 'deagle', name: 'Desert Eagle Rack', price: 320, width: 86, height: 68, tier: 'sidearm' },
  { weaponId: 'ar', name: 'Assault Rifle Rack', price: 300, width: 126, height: 74, tier: 'primary' },
  { weaponId: 'smg', name: 'SMG Rack', price: 280, width: 112, height: 72, tier: 'primary' },
  { weaponId: 'shotgun', name: 'Tactical Shotgun Rack', price: 340, width: 124, height: 74, tier: 'primary' },
  { weaponId: 'dmr', name: 'Marksman DMR Rack', price: 380, width: 136, height: 76, tier: 'primary' },
  { weaponId: 'lmg', name: 'Heavy LMG Rack', price: 440, width: 142, height: 80, tier: 'primary' },
  { weaponId: 'sniper', name: 'Bolt-Action Sniper Rack', price: 460, width: 152, height: 78, tier: 'primary' },
  { weaponId: 'knife', name: 'Tactical Knife Display', price: 160, width: 72, height: 64, tier: 'melee' },
  { weaponId: 'gl', name: 'Grenade Launcher Rack', price: 620, width: 134, height: 82, tier: 'power' },
  { weaponId: 'flamer', name: 'Flamethrower Rack', price: 640, width: 144, height: 84, tier: 'power' },
  { weaponId: 'rpg', name: 'Rocket Launcher Rack', price: 720, width: 158, height: 86, tier: 'power' },
];

const WEAPON_RACK_ITEMS: BunkerCatalogItem[] = WEAPON_RACK_SPECS.map((w) => ({
  id: `rack_${w.weaponId}`,
  category: 'weapon_rack',
  name: w.name,
  description: `Wall-mounted armory rack. Equip the ${w.name.replace(/ Rack$| Display$/, '')} inside your Bunker to test at the shooting range.`,
  price: w.price,
  width: w.width,
  height: w.height,
  solid: false,
  interactive: true,
  interactionKind: 'weapon_rack',
  allowedFloors: [...ALL_FLOORS],
  weaponId: w.weaponId,
  svgKey: `rack_${w.weaponId}`,
  styleMeta: {
    tier: w.tier,
    accent: w.tier === 'power' ? '#ef4444' : w.tier === 'primary' ? '#f5b942' : w.tier === 'melee' ? '#22d3ee' : '#94a3b8',
  },
}));

const SHOOTING_RANGE_ITEMS: BunkerCatalogItem[] = [
  {
    id: 'range_target_static',
    category: 'shooting_range',
    name: 'Bullseye Static Target',
    description: 'Paper-and-steel bullseye stand that scores center hits and headshots.',
    price: 160,
    width: 68,
    height: 122,
    solid: false,
    interactive: true,
    interactionKind: 'target_static',
    allowedFloors: [...ALL_FLOORS],
    svgKey: 'range_target_static',
    styleMeta: { primary: '#f8fafc', accent: '#ef4444' },
  },
  {
    id: 'range_target_moving',
    category: 'shooting_range',
    name: 'Moving Rail Target',
    description: 'Motorized horizontal track with a pop-up silhouette for tracking drills.',
    price: 360,
    width: 240,
    height: 128,
    solid: false,
    interactive: true,
    interactionKind: 'target_moving',
    allowedFloors: [...ALL_FLOORS],
    svgKey: 'range_target_moving',
    styleMeta: { primary: '#38bdf8', accent: '#ef4444', railSpeed: 180 },
  },
  {
    id: 'range_dps_dummy',
    category: 'shooting_range',
    name: 'Ragdoll DPS Dummy',
    description: 'Armored ballistic test stickman displaying live damage & DPS readouts.',
    price: 450,
    width: 76,
    height: 132,
    solid: false,
    interactive: true,
    interactionKind: 'dps_dummy',
    allowedFloors: [...ALL_FLOORS],
    svgKey: 'range_dps_dummy',
    styleMeta: { primary: '#fbbf24', accent: '#22d3ee' },
  },
  {
    id: 'range_sandbag_barrier',
    category: 'shooting_range',
    name: 'Sandbag Cover Barrier',
    description: 'Stacked burlap cover wall for crouch-peek drills.',
    price: 140,
    width: 124,
    height: 62,
    solid: true,
    interactive: false,
    allowedFloors: [...ALL_FLOORS],
    svgKey: 'range_sandbag',
    styleMeta: { primary: '#a89f81', accent: '#78716c' },
  },
  {
    id: 'range_cqb_wall',
    category: 'shooting_range',
    name: 'Shoot-House CQB Wall',
    description: 'Plywood tactical partition with peek-cutout for custom killhouse courses.',
    price: 220,
    width: 54,
    height: 176,
    solid: true,
    interactive: false,
    allowedFloors: [...ALL_FLOORS],
    svgKey: 'range_cqb_wall',
    styleMeta: { primary: '#92400e', accent: '#d97706' },
  },
  {
    id: 'range_explosive_barrel',
    category: 'shooting_range',
    name: 'Respawning Explosive Barrel',
    description: 'Detonates dramatically when shot, then auto-respawns 5 seconds later.',
    price: 320,
    width: 60,
    height: 88,
    solid: true,
    interactive: true,
    interactionKind: 'explosive_barrel',
    allowedFloors: [...ALL_FLOORS],
    svgKey: 'range_explosive_barrel',
    styleMeta: { primary: '#dc2626', accent: '#facc15', respawnSec: 5 },
  },
  {
    id: 'range_steel_popper',
    category: 'shooting_range',
    name: 'Steel Popper Target',
    description: 'Reactive AR500 steel plate that clangs and drops on impact before resetting.',
    price: 240,
    width: 56,
    height: 110,
    solid: false,
    interactive: true,
    interactionKind: 'target_popper',
    allowedFloors: [...ALL_FLOORS],
    svgKey: 'range_steel_popper',
    styleMeta: { primary: '#cbd5e1', accent: '#f5b942' },
  },
  {
    id: 'range_ballistic_shield',
    category: 'shooting_range',
    name: 'Ballistic Glass Barrier',
    description: 'Transparent armored range divider that stops stray rounds cleanly.',
    price: 280,
    width: 44,
    height: 160,
    solid: true,
    interactive: false,
    allowedFloors: [...ALL_FLOORS],
    svgKey: 'range_ballistic_shield',
    styleMeta: { primary: '#38bdf8', accent: '#64748b' },
  },
  {
    id: 'range_ammo_crate',
    category: 'shooting_range',
    name: 'Range Ammo Resupply Crate',
    description: 'Instant infinite-ammo refill crate for marathon shooting-range sessions.',
    price: 260,
    width: 96,
    height: 64,
    solid: true,
    interactive: true,
    interactionKind: 'ammo_crate',
    allowedFloors: [...ALL_FLOORS],
    svgKey: 'range_ammo_crate',
    styleMeta: { primary: '#3f6212', accent: '#facc15' },
  },
];

const STRUCTURE_ITEMS: BunkerCatalogItem[] = [
  {
    id: 'struct_catwalk_short',
    category: 'structure',
    name: 'Steel Catwalk (Short)',
    description: 'Drop-through perforated steel catwalk for elevated walkways and mezzanines.',
    price: 0,
    width: 140,
    height: 20,
    solid: true,
    interactive: false,
    colliders: [{ x: 0, y: 0, w: 140, h: 16, kind: 'oneWay' }],
    allowedFloors: [...ALL_FLOORS],
    svgKey: 'struct_catwalk',
    styleMeta: { material: 'steel', primary: '#475569', accent: '#f5b942' },
  },
  {
    id: 'struct_catwalk_med',
    category: 'structure',
    name: 'Steel Catwalk (Medium)',
    description: 'Reinforced industrial steel catwalk platform; jump up through or double-tap S to drop.',
    price: 80,
    width: 260,
    height: 20,
    solid: true,
    interactive: false,
    colliders: [{ x: 0, y: 0, w: 260, h: 16, kind: 'oneWay' }],
    allowedFloors: [...ALL_FLOORS],
    svgKey: 'struct_catwalk',
    styleMeta: { material: 'steel', primary: '#475569', accent: '#38bdf8' },
  },
  {
    id: 'struct_catwalk_long',
    category: 'structure',
    name: 'Steel Catwalk (Long)',
    description: 'Wide second-story gantry deck spanning across your bunker hall.',
    price: 140,
    width: 400,
    height: 20,
    solid: true,
    interactive: false,
    colliders: [{ x: 0, y: 0, w: 400, h: 16, kind: 'oneWay' }],
    allowedFloors: [...ALL_FLOORS],
    svgKey: 'struct_catwalk',
    styleMeta: { material: 'steel', primary: '#334155', accent: '#f5b942' },
  },
  {
    id: 'struct_wood_platform',
    category: 'structure',
    name: 'Timber Loft Deck',
    description: 'Warm timber loft platform with steel brackets for lounge mezzanines.',
    price: 60,
    width: 220,
    height: 22,
    solid: true,
    interactive: false,
    colliders: [{ x: 0, y: 0, w: 220, h: 16, kind: 'oneWay' }],
    allowedFloors: [...ALL_FLOORS],
    svgKey: 'struct_wood_platform',
    styleMeta: { material: 'wood', primary: '#92400e', accent: '#d97706' },
  },
  {
    id: 'struct_glass_bridge',
    category: 'structure',
    name: 'Ballistic Glass Bridge',
    description: 'Sleek translucent armored walkway with cyan LED edge strips.',
    price: 160,
    width: 240,
    height: 18,
    solid: true,
    interactive: false,
    colliders: [{ x: 0, y: 0, w: 240, h: 14, kind: 'oneWay' }],
    allowedFloors: [...ALL_FLOORS],
    svgKey: 'struct_glass_bridge',
    styleMeta: { material: 'glass', primary: '#38bdf8', accent: '#bae6fd' },
  },
  {
    id: 'struct_riser_block',
    category: 'structure',
    name: 'Concrete Riser Block',
    description: 'Solid 4-sided reinforced block for raised stages, sniper nests, and climbable pillars.',
    price: 0,
    width: 120,
    height: 80,
    solid: true,
    interactive: false,
    colliders: [{ x: 0, y: 0, w: 120, h: 80, kind: 'solid', climbable: true }],
    allowedFloors: [...ALL_FLOORS],
    svgKey: 'struct_riser_block',
    styleMeta: { primary: '#475569', accent: '#94a3b8' },
  },
  {
    id: 'struct_tactical_wall',
    category: 'structure',
    name: 'Reinforced Partition Wall',
    description: 'Climbable structural concrete wall for building interior rooms and wall-jump lanes.',
    price: 90,
    width: 36,
    height: 180,
    solid: true,
    interactive: false,
    colliders: [{ x: 0, y: 0, w: 36, h: 180, kind: 'solid', climbable: true }],
    allowedFloors: [...ALL_FLOORS],
    svgKey: 'struct_tactical_wall',
    styleMeta: { primary: '#334155', accent: '#f5b942' },
  },
  {
    id: 'struct_cover_crate',
    category: 'structure',
    name: 'Tactical Crouch Block',
    description: 'Exact 36px crouch-peek cover block matching Streka arena cover height.',
    price: 50,
    width: 64,
    height: 36,
    solid: true,
    interactive: false,
    colliders: [{ x: 0, y: 0, w: 64, h: 36, kind: 'solid', climbable: false }],
    allowedFloors: [...ALL_FLOORS],
    svgKey: 'struct_cover_crate',
    styleMeta: { primary: '#64748b', accent: '#f5b942' },
  },
  {
    id: 'struct_stairs_lr',
    category: 'structure',
    name: 'Steel Stairs (Up Right ↗)',
    description: 'Smooth walk-up industrial staircase ascending left-to-right (press F to flip direction).',
    price: 0,
    width: 160,
    height: 120,
    solid: true,
    interactive: false,
    colliders: [{ x: 0, y: 0, w: 160, h: 120, kind: 'ramp_lr' }],
    allowedFloors: [...ALL_FLOORS],
    svgKey: 'struct_stairs',
    styleMeta: { primary: '#475569', accent: '#f5b942', dir: 'lr' },
  },
  {
    id: 'struct_stairs_rl',
    category: 'structure',
    name: 'Steel Stairs (Up Left ↖)',
    description: 'Smooth walk-up industrial staircase ascending right-to-left.',
    price: 60,
    width: 160,
    height: 120,
    solid: true,
    interactive: false,
    colliders: [{ x: 0, y: 0, w: 160, h: 120, kind: 'ramp_rl' }],
    allowedFloors: [...ALL_FLOORS],
    svgKey: 'struct_stairs',
    styleMeta: { primary: '#475569', accent: '#38bdf8', dir: 'rl' },
  },
  {
    id: 'struct_ramp_lr',
    category: 'structure',
    name: 'Tactical Sloped Ramp',
    description: 'Low-profile steel ramp for smooth sprint/roll traversal (press F to flip slope).',
    price: 100,
    width: 180,
    height: 96,
    solid: true,
    interactive: false,
    colliders: [{ x: 0, y: 0, w: 180, h: 96, kind: 'ramp_lr' }],
    allowedFloors: [...ALL_FLOORS],
    svgKey: 'struct_ramp',
    styleMeta: { primary: '#334155', accent: '#f5b942', dir: 'lr' },
  },
  {
    id: 'struct_ladder_tall',
    category: 'structure',
    name: 'Vertical Steel Ladder',
    description: 'Climbable steel rung ladder — hold W/S or ↑/↓ to climb cleanly between platforms.',
    price: 0,
    width: 48,
    height: 220,
    solid: false,
    interactive: true,
    interactionKind: 'ladder',
    colliders: [{ x: 8, y: 0, w: 32, h: 220, kind: 'ladder' }],
    allowedFloors: [...ALL_FLOORS],
    svgKey: 'struct_ladder',
    styleMeta: { primary: '#94a3b8', accent: '#f5b942' },
  },
];

// ----------------------------------------------------------------------------
// UNIFIED CATALOG EXPORTS & LOOKUPS
// ----------------------------------------------------------------------------

export const BUNKER_CATALOG: readonly BunkerCatalogItem[] = [
  ...THEME_ITEMS,
  ...STRUCTURE_ITEMS,
  ...SCULPTURE_ITEMS,
  ...RANK_TROPHY_ITEMS,
  ...ACHIEVEMENT_TROPHY_ITEMS,
  ...FURNITURE_ITEMS,
  ...WEAPON_RACK_ITEMS,
  ...SHOOTING_RANGE_ITEMS,
] as const;

export const BUNKER_CATALOG_MAP: Readonly<Record<string, BunkerCatalogItem>> = Object.fromEntries(
  BUNKER_CATALOG.map((item) => [item.id, item]),
);

export function getBunkerCatalogItem(id: string): BunkerCatalogItem | undefined {
  return BUNKER_CATALOG_MAP[id];
}

export function getBunkerCatalogByCategory(category: BunkerItemCategory): BunkerCatalogItem[] {
  return BUNKER_CATALOG.filter((item) => item.category === category);
}

/**
 * Returns silhouette-matched sub-colliders for any placed catalog item (relative to item top-left).
 * Handles horizontal flip mirroring (`flipX`) including `ramp_lr` <-> `ramp_rl`.
 * Prevents stickmen from floating in mid-air on uneven decorative sculptures/trophies/props.
 */
export function getItemColliders(item: BunkerCatalogItem, flipX = false): BunkerColliderDef[] {
  let base: readonly BunkerColliderDef[];
  if (item.colliders && item.colliders.length > 0) {
    base = item.colliders;
  } else if (item.category === 'sculpture') {
    // Pedestal-only solid top so decorative upper busts/statues never cause mid-air floating
    const plinthH = Math.min(40, Math.round(item.height * 0.24));
    const insetX = Math.round(item.width * 0.16);
    base = [{ x: insetX, y: item.height - plinthH, w: item.width - insetX * 2, h: plinthH, kind: 'solid' }];
  } else if (item.category === 'trophy' || item.category === 'weapon_rack' || item.category === 'theme') {
    base = [];
  } else if (item.category === 'furniture') {
    switch (item.id) {
      case 'furn_tactical_bed':
      case 'furn_luxury_bed':
        base = [{ x: 6, y: item.height - 30, w: item.width - 12, h: 30, kind: 'oneWay' }];
        break;
      case 'furn_trampoline':
        base = [{ x: 8, y: item.height - 18, w: item.width - 16, h: 18, kind: 'oneWay' }];
        break;
      case 'furn_tactical_sofa':
        base = [{ x: 8, y: item.height - 34, w: item.width - 16, h: 34, kind: 'oneWay' }];
        break;
      case 'furn_gaming_pc_desk':
        base = [{ x: 4, y: item.height - 52, w: item.width - 8, h: 14, kind: 'oneWay' }];
        break;
      case 'furn_holo_war_table':
        base = [{ x: 8, y: item.height - 46, w: item.width - 16, h: 46, kind: 'solid' }];
        break;
      case 'furn_weight_bench':
        base = [{ x: 18, y: item.height - 32, w: item.width - 36, h: 14, kind: 'oneWay' }];
        break;
      case 'furn_armored_safe':
      case 'furn_vending_machine':
      case 'furn_arcade_cabinet':
      case 'furn_jukebox':
        base = [{ x: 6, y: 10, w: item.width - 12, h: item.height - 10, kind: 'solid', climbable: true }];
        break;
      default:
        // Neon signs, light switches, display mannequins are non-solid decorative/interactive
        base = [];
        break;
    }
  } else if (item.category === 'shooting_range') {
    switch (item.id) {
      case 'range_sandbag_barrier':
        base = [{ x: 6, y: item.height - 36, w: item.width - 12, h: 36, kind: 'solid' }];
        break;
      case 'range_cqb_wall':
      case 'range_ballistic_shield':
        base = [{ x: 4, y: 0, w: item.width - 8, h: item.height, kind: 'solid', climbable: true }];
        break;
      case 'range_ammo_crate':
        base = [{ x: 4, y: item.height - 46, w: item.width - 8, h: 46, kind: 'solid' }];
        break;
      case 'range_explosive_barrel':
        base = [{ x: 8, y: 8, w: item.width - 16, h: item.height - 8, kind: 'solid' }];
        break;
      default:
        base = [];
        break;
    }
  } else if (item.solid) {
    base = [{ x: 0, y: 0, w: item.width, h: item.height, kind: 'solid' }];
  } else {
    base = [];
  }

  if (!flipX) return base.map((c) => ({ ...c }));
  return base.map((c) => ({
    ...c,
    x: item.width - (c.x + c.w),
    kind: c.kind === 'ramp_lr' ? 'ramp_rl' : c.kind === 'ramp_rl' ? 'ramp_lr' : c.kind,
  }));
}

export const BUNKER_CATEGORY_META: Readonly<
  Record<BunkerItemCategory, { label: string; short: string; icon: string }>
> = {
  structure: { label: 'Structure & Levels', short: 'Structure', icon: '🧱' },
  trophy: { label: 'Earned Trophies', short: 'Trophies', icon: '🏆' },
  sculpture: { label: 'Giant Sculptures', short: 'Sculptures', icon: '🗿' },
  weapon_rack: { label: 'Weapon Racks', short: 'Weapons', icon: '🔫' },
  furniture: { label: 'Furniture & Props', short: 'Furniture', icon: '🛋' },
  shooting_range: { label: 'Shooting Range', short: 'Range', icon: '🎯' },
  theme: { label: 'Bunker Themes', short: 'Themes', icon: '🎨' },
};
