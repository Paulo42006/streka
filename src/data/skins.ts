export type Rarity = 'common' | 'rare' | 'epic' | 'legendary' | 'mythic';
export type SkinCategory = 'color' | 'head' | 'visor' | 'weapon' | 'back';

export type HeadGear =
  | 'none'
  | 'bandana'
  | 'cap'
  | 'helmet'
  | 'headset'
  | 'nvg'
  | 'beanie'
  | 'beret'
  | 'crown'
  | 'trollface'
  | 'ghostface'
  | 'blonde_girl'
  | 'trump'
  | 'backwards_cap'
  | 'folded_beanie'
  | 'balaclava'
  | 'cowboy'
  | 'cardboard_box'
  | 'gas_mask'
  | 'propeller_cap'
  | 'tricorne'
  | 'knight_helm'
  | 'hazmat_hood'
  | 'oni_mask'
  | 'astronaut'
  | 'maduro';

export type VisorGear =
  | 'none'
  | 'shades'
  | 'visor'
  | 'goggles'
  | 'cyclops'
  | 'mono'
  | 'rainbow_visor'
  | 'aviators'
  | 'safety_glasses'
  | 'pixel_shades'
  | 'welding_goggles'
  | 'disguise'
  | 'cyber_scan'
  | 'laser_monocle'
  | 'ski_mirror'
  | 'holo_prism';

export type BackGear =
  | 'none'
  | 'olive_pack'
  | 'ranger_bandana'
  | 'slate_scarf'
  | 'tracksuit_wrap'
  | 'crimson_ninja_scarf'
  | 'desert_shemagh'
  | 'striped_wool_scarf'
  | 'hazard_o2_tank'
  | 'nomad_cape'
  | 'hero_cape'
  | 'katana_sheath'
  | 'schoolboy_pack'
  | 'vampire_cloak'
  | 'holo_wings'
  | 'royal_velvet_cape'
  | 'phantom_void_scarf';

export const RARITY_ORDER: readonly Rarity[] = ['common', 'rare', 'epic', 'legendary', 'mythic'];

export function isFullFaceMask(head: HeadGear | string): boolean {
  return (
    head === 'trollface' ||
    head === 'ghostface' ||
    head === 'blonde_girl' ||
    head === 'trump' ||
    head === 'maduro' ||
    head === 'oni_mask'
  );
}

/** True for headgear that fully covers the stickman's face/eye area when no separate visor is layered on top. */
export function hidesDefaultEye(head: HeadGear | string): boolean {
  return (
    isFullFaceMask(head) ||
    head === 'balaclava' ||
    head === 'cardboard_box' ||
    head === 'gas_mask' ||
    head === 'knight_helm' ||
    head === 'hazmat_hood' ||
    head === 'astronaut'
  );
}

export interface RarityInfo {
  label: string;
  color: string;
  accent?: string;
  bg: string;
  weight: number;
}

/**
 * Contraband Crate drop weights (sum = 100%):
 * 58% Common, 25% Rare, 12% Epic, 3.5% Legendary (rainbow), 1.5% Mythic (imperial purple).
 */
export const RARITY_META: Record<Rarity, RarityInfo> = {
  common: { label: 'Common', color: '#4ade80', bg: 'rgba(74,222,128,0.12)', weight: 58 },
  rare: { label: 'Rare', color: '#3b82f6', bg: 'rgba(59,130,246,0.13)', weight: 25 },
  epic: { label: 'Epic', color: '#ec4899', bg: 'rgba(236,72,153,0.14)', weight: 12 },
  legendary: { label: 'Legendary', color: '#ffd44d', accent: '#22d3ee', bg: 'rgba(255,212,77,0.16)', weight: 3.5 },
  mythic: { label: 'Mythic', color: '#c084fc', accent: '#9b30ff', bg: 'rgba(155,48,255,0.22)', weight: 1.5 },
};

export interface SkinItem {
  id: string;
  name: string;
  category: SkinCategory;
  rarity: Rarity;
  /** Base market value in Strekas (0 = free starter item). */
  price: number;
  /** Hex color or special finish key for 'color'/'weapon', or gear/mask/back id. */
  value: string;
}

export interface SkinLoadout {
  color: string; // accent hex or special animated key ('rainbow', 'solar_flare', 'royal_amethyst', etc.)
  head: HeadGear;
  visor: VisorGear;
  weapon: string; // weapon finish hex, 'default', 'rainbow', or pattern finish key
  backGear?: BackGear; // optional for backwards-compatibility; defaults to 'none'
}

export const SKIN_ITEMS: SkinItem[] = [
  // ==================== ACCENT COLOR (20 total: 14 existing + 6 new) ====================
  // Common (6)
  { id: 'c_crimson', name: 'Crimson', category: 'color', rarity: 'common', price: 0, value: '#ff3b47' },
  { id: 'c_cobalt', name: 'Cobalt', category: 'color', rarity: 'common', price: 0, value: '#3d8bff' },
  { id: 'c_toxic', name: 'Toxic', category: 'color', rarity: 'common', price: 0, value: '#45e07a' },
  { id: 'c_ivory', name: 'Ivory Ghost', category: 'color', rarity: 'common', price: 65, value: '#eceae4' },
  { id: 'c_slate', name: 'Slate Steel', category: 'color', rarity: 'common', price: 60, value: '#7e8fa6' },
  { id: 'c_olive', name: 'Field Olive', category: 'color', rarity: 'common', price: 70, value: '#78924d' },
  // Rare (6)
  { id: 'c_amber', name: 'Amber Hazard', category: 'color', rarity: 'rare', price: 180, value: '#ffaa1f' },
  { id: 'c_cyan', name: 'Neon Cyan', category: 'color', rarity: 'rare', price: 210, value: '#22e1ff' },
  { id: 'c_coral', name: 'Coral Strike', category: 'color', rarity: 'rare', price: 190, value: '#ff6f61' },
  { id: 'c_emerald', name: 'Emerald Pulse', category: 'color', rarity: 'rare', price: 215, value: '#10b981' },
  { id: 'c_navy', name: 'Midnight Navy', category: 'color', rarity: 'rare', price: 205, value: '#1e3a8a' },
  { id: 'c_sand', name: 'Desert Sand', category: 'color', rarity: 'rare', price: 195, value: '#d4b483' },
  // Epic (5)
  { id: 'c_violet', name: 'Synth Violet', category: 'color', rarity: 'epic', price: 480, value: '#a66bff' },
  { id: 'c_gold', name: 'Gold Rush', category: 'color', rarity: 'epic', price: 580, value: '#ffd44d' },
  { id: 'c_magenta', name: 'Laser Magenta', category: 'color', rarity: 'epic', price: 540, value: '#ff3ec8' },
  { id: 'c_bloodmoon', name: 'Blood Moon', category: 'color', rarity: 'epic', price: 560, value: 'blood_moon' },
  { id: 'c_glacier', name: 'Glacier Ice', category: 'color', rarity: 'epic', price: 530, value: 'glacier_ice' },
  // Legendary (2)
  { id: 'c_prism', name: 'Prismatic Overdrive', category: 'color', rarity: 'legendary', price: 1500, value: 'rainbow' },
  { id: 'c_solar', name: 'Solar Flare', category: 'color', rarity: 'legendary', price: 1380, value: 'solar_flare' },
  // Mythic (1)
  { id: 'c_amethyst', name: 'Royal Amethyst', category: 'color', rarity: 'mythic', price: 2150, value: 'royal_amethyst' },

  // ==================== HEAD GEAR & MASKS (26 total: 13 existing + 13 new) ====================
  // Common (6)
  { id: 'h_none', name: 'Bare', category: 'head', rarity: 'common', price: 0, value: 'none' },
  { id: 'h_bandana', name: 'Bandana', category: 'head', rarity: 'common', price: 0, value: 'bandana' },
  { id: 'h_cap', name: 'Field Cap', category: 'head', rarity: 'common', price: 85, value: 'cap' },
  { id: 'h_beanie', name: 'Scout Beanie', category: 'head', rarity: 'common', price: 80, value: 'beanie' },
  { id: 'h_bcap', name: 'Backwards Cap', category: 'head', rarity: 'common', price: 85, value: 'backwards_cap' },
  { id: 'h_fbeanie', name: 'Folded Beanie', category: 'head', rarity: 'common', price: 75, value: 'folded_beanie' },
  // Rare (6)
  { id: 'h_headset', name: 'Comms Headset', category: 'head', rarity: 'rare', price: 220, value: 'headset' },
  { id: 'h_beret', name: 'Spec-Ops Beret', category: 'head', rarity: 'rare', price: 245, value: 'beret' },
  { id: 'h_balaclava', name: 'Heist Balaclava', category: 'head', rarity: 'rare', price: 250, value: 'balaclava' },
  { id: 'h_cowboy', name: 'Cowboy Hat', category: 'head', rarity: 'rare', price: 260, value: 'cowboy' },
  { id: 'h_cardboard', name: 'Cardboard Box Head', category: 'head', rarity: 'rare', price: 240, value: 'cardboard_box' },
  { id: 'h_gasmask', name: 'Gas Mask', category: 'head', rarity: 'rare', price: 275, value: 'gas_mask' },
  // Epic (7)
  { id: 'h_helmet', name: 'Combat Helmet', category: 'head', rarity: 'epic', price: 520, value: 'helmet' },
  { id: 'h_ghostface', name: 'Ghostface Mask', category: 'head', rarity: 'epic', price: 620, value: 'ghostface' },
  { id: 'h_troll', name: 'Trollface Mask', category: 'head', rarity: 'epic', price: 680, value: 'trollface' },
  { id: 'h_propeller', name: 'Propeller Cap', category: 'head', rarity: 'epic', price: 560, value: 'propeller_cap' },
  { id: 'h_tricorne', name: 'Pirate Tricorne', category: 'head', rarity: 'epic', price: 590, value: 'tricorne' },
  { id: 'h_knight', name: 'Knight Helm', category: 'head', rarity: 'epic', price: 650, value: 'knight_helm' },
  { id: 'h_hazmat', name: 'Hazmat Hood', category: 'head', rarity: 'epic', price: 580, value: 'hazmat_hood' },
  // Legendary (4)
  { id: 'h_nvg', name: 'Ops Helmet + NVG', category: 'head', rarity: 'legendary', price: 1350, value: 'nvg' },
  { id: 'h_blonde', name: 'Blonde Girl', category: 'head', rarity: 'legendary', price: 1480, value: 'blonde_girl' },
  { id: 'h_oni', name: 'Samurai Oni Mask', category: 'head', rarity: 'legendary', price: 1550, value: 'oni_mask' },
  { id: 'h_astro', name: 'Astronaut Helmet', category: 'head', rarity: 'legendary', price: 1420, value: 'astronaut' },
  // Mythic (3)
  { id: 'h_crown', name: 'Apex Crown', category: 'head', rarity: 'mythic', price: 2250, value: 'crown' },
  { id: 'h_trump', name: 'Trump Mask', category: 'head', rarity: 'mythic', price: 2450, value: 'trump' },
  { id: 'h_maduro', name: 'Maduro Mask', category: 'head', rarity: 'mythic', price: 2450, value: 'maduro' },

  // ==================== OPTICS / VISOR (16 total: 7 existing + 9 new) ====================
  // Common (5)
  { id: 'v_none', name: 'None', category: 'visor', rarity: 'common', price: 0, value: 'none' },
  { id: 'v_shades', name: 'Shades', category: 'visor', rarity: 'common', price: 0, value: 'shades' },
  { id: 'v_mono', name: 'Tactical Monocle', category: 'visor', rarity: 'common', price: 95, value: 'mono' },
  { id: 'v_aviators', name: 'Tinted Aviators', category: 'visor', rarity: 'common', price: 80, value: 'aviators' },
  { id: 'v_safety', name: 'Clear Safety Glasses', category: 'visor', rarity: 'common', price: 70, value: 'safety_glasses' },
  // Rare (5)
  { id: 'v_visor', name: 'Tactical Visor', category: 'visor', rarity: 'rare', price: 195, value: 'visor' },
  { id: 'v_cyclops', name: 'Cyclops Strip', category: 'visor', rarity: 'rare', price: 225, value: 'cyclops' },
  { id: 'v_pixel', name: 'Pixel Thug Shades', category: 'visor', rarity: 'rare', price: 250, value: 'pixel_shades' },
  { id: 'v_welding', name: 'Welding Goggles', category: 'visor', rarity: 'rare', price: 230, value: 'welding_goggles' },
  { id: 'v_disguise', name: 'Disguise Nose & Stache', category: 'visor', rarity: 'rare', price: 265, value: 'disguise' },
  // Epic (4)
  { id: 'v_goggles', name: 'Ballistic Goggles', category: 'visor', rarity: 'epic', price: 500, value: 'goggles' },
  { id: 'v_cyberscan', name: 'Cyber Scan Visor', category: 'visor', rarity: 'epic', price: 610, value: 'cyber_scan' },
  { id: 'v_lasermono', name: 'Red Laser Monocle', category: 'visor', rarity: 'epic', price: 570, value: 'laser_monocle' },
  { id: 'v_skimirror', name: 'Ski Mirror Goggles', category: 'visor', rarity: 'epic', price: 540, value: 'ski_mirror' },
  // Legendary (2)
  { id: 'v_rainbow', name: 'Rainbow Optics', category: 'visor', rarity: 'legendary', price: 1400, value: 'rainbow_visor' },
  { id: 'v_holoprism', name: 'Holo-Prism Shades', category: 'visor', rarity: 'legendary', price: 1520, value: 'holo_prism' },

  // ==================== WEAPON FINISH (22 total: 11 existing + 11 new) ====================
  // Common (6)
  { id: 'w_default', name: 'Factory Matte', category: 'weapon', rarity: 'common', price: 0, value: 'default' },
  { id: 'w_olive', name: 'Ranger Olive', category: 'weapon', rarity: 'common', price: 65, value: '#5c6b48' },
  { id: 'w_desert', name: 'Dune Tan', category: 'weapon', rarity: 'common', price: 75, value: '#c4a472' },
  { id: 'w_charcoal', name: 'Carbon Slate', category: 'weapon', rarity: 'common', price: 70, value: '#424b57' },
  { id: 'w_urbangrey', name: 'Urban Grey', category: 'weapon', rarity: 'common', price: 65, value: '#6b7280' },
  { id: 'w_woodland', name: 'Woodland Camo', category: 'weapon', rarity: 'common', price: 85, value: 'woodland_camo' },
  // Rare (6)
  { id: 'w_arctic', name: 'Arctic White', category: 'weapon', rarity: 'rare', price: 200, value: '#dce3ec' },
  { id: 'w_crimson', name: 'Bloodline Red', category: 'weapon', rarity: 'rare', price: 240, value: '#d93843' },
  { id: 'w_cobalt', name: 'Cobalt Steel', category: 'weapon', rarity: 'rare', price: 220, value: '#2f6fde' },
  { id: 'w_tiger', name: 'Tiger Stripe', category: 'weapon', rarity: 'rare', price: 245, value: 'tiger_stripe' },
  { id: 'w_sunset', name: 'Sunset Orange', category: 'weapon', rarity: 'rare', price: 210, value: '#f97316' },
  { id: 'w_arcticdigi', name: 'Arctic Digital', category: 'weapon', rarity: 'rare', price: 255, value: 'arctic_digital' },
  // Epic (6)
  { id: 'w_cyber', name: 'Cyber Pulse', category: 'weapon', rarity: 'epic', price: 560, value: '#8e5aff' },
  { id: 'w_gold', name: 'Cartel Gold', category: 'weapon', rarity: 'epic', price: 680, value: '#e8b93a' },
  { id: 'w_emerald', name: 'Venom Fade', category: 'weapon', rarity: 'epic', price: 600, value: '#15c97a' },
  { id: 'w_damascus', name: 'Damascus Steel', category: 'weapon', rarity: 'epic', price: 640, value: 'damascus_steel' },
  { id: 'w_circuit', name: 'Neon Circuit', category: 'weapon', rarity: 'epic', price: 660, value: 'neon_circuit' },
  { id: 'w_magma', name: 'Magma Cracks', category: 'weapon', rarity: 'epic', price: 690, value: 'magma_cracks' },
  // Legendary (3)
  { id: 'w_prism', name: 'Chroma Spectrum', category: 'weapon', rarity: 'legendary', price: 1600, value: 'rainbow' },
  { id: 'w_galaxy', name: 'Galaxy Swirl', category: 'weapon', rarity: 'legendary', price: 1520, value: 'galaxy_swirl' },
  { id: 'w_aurora', name: 'Aurora Pulse', category: 'weapon', rarity: 'legendary', price: 1480, value: 'aurora_pulse' },
  // Mythic (1)
  { id: 'w_voidsov', name: 'Void Sovereign', category: 'weapon', rarity: 'mythic', price: 2350, value: 'void_sovereign' },

  // ==================== BACK / NECK GEAR (16 total: all new) ====================
  // Common (4)
  { id: 'b_olivepack', name: 'Olive Tactical Pack', category: 'back', rarity: 'common', price: 80, value: 'olive_pack' },
  { id: 'b_bandana', name: 'Ranger Bandana', category: 'back', rarity: 'common', price: 75, value: 'ranger_bandana' },
  { id: 'b_slatescarf', name: 'Slate Scarf', category: 'back', rarity: 'common', price: 85, value: 'slate_scarf' },
  { id: 'b_trackwrap', name: 'Tracksuit Zip Wrap', category: 'back', rarity: 'common', price: 90, value: 'tracksuit_wrap' },
  // Rare (4)
  { id: 'b_ninjascarf', name: 'Crimson Ninja Scarf', category: 'back', rarity: 'rare', price: 260, value: 'crimson_ninja_scarf' },
  { id: 'b_shemagh', name: 'Desert Shemagh Wrap', category: 'back', rarity: 'rare', price: 235, value: 'desert_shemagh' },
  { id: 'b_woolscarf', name: 'Striped Wool Scarf', category: 'back', rarity: 'rare', price: 220, value: 'striped_wool_scarf' },
  { id: 'b_o2tank', name: 'Hazard O2 Tank', category: 'back', rarity: 'rare', price: 250, value: 'hazard_o2_tank' },
  // Epic (4)
  { id: 'b_nomadcape', name: 'Nomad Torn Cape', category: 'back', rarity: 'epic', price: 580, value: 'nomad_cape' },
  { id: 'b_herocape', name: 'Hero Scarlet Cape', category: 'back', rarity: 'epic', price: 640, value: 'hero_cape' },
  { id: 'b_katana', name: 'Tactical Katana Sheath', category: 'back', rarity: 'epic', price: 670, value: 'katana_sheath' },
  { id: 'b_schoolbag', name: 'Schoolboy Meme Backpack', category: 'back', rarity: 'epic', price: 560, value: 'schoolboy_pack' },
  // Legendary (2)
  { id: 'b_vampire', name: 'Vampire Cloak', category: 'back', rarity: 'legendary', price: 1500, value: 'vampire_cloak' },
  { id: 'b_holowings', name: 'Holo-Wings Pack', category: 'back', rarity: 'legendary', price: 1620, value: 'holo_wings' },
  // Mythic (2)
  { id: 'b_royalcape', name: 'Royal Velvet Cape', category: 'back', rarity: 'mythic', price: 2300, value: 'royal_velvet_cape' },
  { id: 'b_voidscarf', name: 'Phantom Void Scarf', category: 'back', rarity: 'mythic', price: 2200, value: 'phantom_void_scarf' },
];

export const DEFAULT_SKIN: SkinLoadout = {
  color: '#ff3b47',
  head: 'bandana',
  visor: 'none',
  weapon: 'default',
  backGear: 'none',
};

export const FREE_SKIN_IDS = SKIN_ITEMS.filter((s) => s.price === 0).map((s) => s.id);

/** Fast lightweight color resolver for solid, animated rainbow, solar, glacial, blood moon, and mythic imperial finishes. */
export function resolveSkinColor(value: string, time: number): string {
  switch (value) {
    case 'rainbow': {
      const hue = Math.floor(time * 340) % 360;
      return `hsl(${hue}, 100%, 56%)`;
    }
    case 'solar_flare': {
      const pulse = 0.5 + 0.5 * Math.sin(time * 5.2);
      const hue = Math.round(24 + pulse * 26); // orange -> blazing gold
      const light = Math.round(52 + pulse * 14);
      return `hsl(${hue}, 100%, ${light}%)`;
    }
    case 'royal_amethyst': {
      const pulse = 0.5 + 0.5 * Math.sin(time * 4.4);
      const hue = Math.round(271 + Math.sin(time * 2.1) * 9);
      const light = Math.round(54 + pulse * 18);
      return `hsl(${hue}, 96%, ${light}%)`;
    }
    case 'blood_moon': {
      const pulse = 0.5 + 0.5 * Math.sin(time * 3.2);
      return `hsl(352, 86%, ${Math.round(36 + pulse * 11)}%)`;
    }
    case 'glacier_ice': {
      const pulse = 0.5 + 0.5 * Math.sin(time * 3.0);
      return `hsl(198, 92%, ${Math.round(68 + pulse * 12)}%)`;
    }
    case 'woodland_camo':
      return '#4d6237';
    case 'tiger_stripe':
      return '#ea781c';
    case 'arctic_digital':
      return '#dbeafe';
    case 'damascus_steel':
      return '#64748b';
    case 'neon_circuit':
      return '#06b6d4';
    case 'magma_cracks': {
      const pulse = 0.5 + 0.5 * Math.sin(time * 5.5);
      return `hsl(${Math.round(14 + pulse * 18)}, 96%, ${Math.round(46 + pulse * 10)}%)`;
    }
    case 'galaxy_swirl': {
      const hue = Math.round(248 + Math.sin(time * 2.8) * 32);
      return `hsl(${hue}, 82%, 52%)`;
    }
    case 'aurora_pulse': {
      const hue = Math.round(158 + Math.sin(time * 3.0) * 58);
      return `hsl(${hue}, 92%, 56%)`;
    }
    case 'void_sovereign': {
      const pulse = 0.5 + 0.5 * Math.sin(time * 4.2);
      return `hsl(${Math.round(274 + Math.sin(time * 1.8) * 8)}, 94%, ${Math.round(48 + pulse * 18)}%)`;
    }
    default:
      return value;
  }
}

/** CSS background swatch for Collection / Market cards (supports patterned & animated finishes). */
export function skinSwatchStyle(value: string): string {
  switch (value) {
    case 'default':
      return 'background:#2c323b';
    case 'blood_moon':
      return 'background:linear-gradient(135deg,#7f1d1d,#dc2626,#450a0a)';
    case 'glacier_ice':
      return 'background:linear-gradient(135deg,#e0f2fe,#38bdf8,#0284c7)';
    case 'solar_flare':
      return 'background:linear-gradient(135deg,#ff4500,#f59e0b,#fef08a)';
    case 'royal_amethyst':
      return 'background:linear-gradient(135deg,#581c87,#9b30ff,#e9d5ff)';
    case 'woodland_camo':
      return 'background:repeating-linear-gradient(135deg,#3f532c 0 4px,#5c4033 4px 7px,#6b8045 7px 10px)';
    case 'tiger_stripe':
      return 'background:repeating-linear-gradient(125deg,#ea781c 0 4px,#1c1917 4px 7px,#f59e0b 7px 10px)';
    case 'arctic_digital':
      return 'background:repeating-linear-gradient(90deg,#f8fafc 0 4px,#94a3b8 4px 7px,#bae6fd 7px 10px)';
    case 'damascus_steel':
      return 'background:repeating-linear-gradient(135deg,#334155 0 3px,#cbd5e1 3px 5px,#1e293b 5px 8px)';
    case 'neon_circuit':
      return 'background:linear-gradient(135deg,#0f172a 35%,#22d3ee 50%,#0f172a 65%)';
    case 'magma_cracks':
      return 'background:linear-gradient(135deg,#1c1917 20%,#ff4500 50%,#facc15 62%,#1c1917 85%)';
    case 'galaxy_swirl':
      return 'background:linear-gradient(135deg,#1e1b4b,#7c3aed,#ec4899,#22d3ee)';
    case 'aurora_pulse':
      return 'background:linear-gradient(135deg,#0f766e,#34d399,#38bdf8,#a855f7)';
    case 'void_sovereign':
      return 'background:linear-gradient(135deg,#1e0738,#9b30ff,#c084fc,#1e0738)';
    default:
      return `background:${value}`;
  }
}

export function isAnimatedRainbowValue(value: string): boolean {
  return value === 'rainbow' || value === 'rainbow_visor' || value === 'holo_prism' || value === 'holo_wings';
}

export function isMythicValue(value: string): boolean {
  return (
    value === 'royal_amethyst' ||
    value === 'void_sovereign' ||
    value === 'royal_velvet_cape' ||
    value === 'phantom_void_scarf'
  );
}

/** Highest rarity among a player's equipped cosmetics (useful for subtle profile/lobby accents). */
export function highestEquippedRarity(skin: SkinLoadout): Rarity {
  const rank: Record<Rarity, number> = { common: 0, rare: 1, epic: 2, legendary: 3, mythic: 4 };
  let best: Rarity = 'common';
  const checks: [SkinCategory, string | undefined][] = [
    ['color', skin.color],
    ['head', skin.head],
    ['visor', skin.visor],
    ['weapon', skin.weapon],
    ['back', skin.backGear],
  ];
  for (const [cat, val] of checks) {
    if (!val || val === 'none' || val === 'default') continue;
    const item = skinItemFor(cat, val);
    if (item && rank[item.rarity] > rank[best]) best = item.rarity;
  }
  return best;
}

export function skinItemFor(category: SkinCategory, value: string): SkinItem | undefined {
  return SKIN_ITEMS.find((s) => s.category === category && s.value === value);
}

export function getSkinById(id: string): SkinItem | undefined {
  return SKIN_ITEMS.find((s) => s.id === id);
}

export function randomSkin(): SkinLoadout {
  const by = (c: SkinCategory) =>
    SKIN_ITEMS.filter(
      (s) =>
        s.category === c &&
        s.rarity !== 'mythic' &&
        s.value !== 'rainbow' &&
        !isFullFaceMask(s.value),
    );
  const pickOne = (c: SkinCategory) => {
    const list = by(c);
    return list[Math.floor(Math.random() * list.length)].value;
  };
  const backPool = by('back');
  const backGear: BackGear =
    Math.random() < 0.45 && backPool.length > 0
      ? (backPool[Math.floor(Math.random() * backPool.length)].value as BackGear)
      : 'none';
  return {
    color: pickOne('color'),
    head: pickOne('head') as HeadGear,
    visor: pickOne('visor') as VisorGear,
    weapon: 'default',
    backGear,
  };
}

export const BOT_NAMES = [
  'nicolasmaduro3000',
  'rosamelano',
  'elvergalarga',
  'Xxx_Gaybriel_xxX',
  'anthowix',
  'elpepe_hd',
  'xX_TilinPro_Xx',
  'chayanne_oficial',
  'don_ramon_4k',
  'papu_misterioso',
  'pancho_villa99',
  'goku_ssj4_bolivia',
  'el_bicho_siuu7',
  'messi_chiquito',
  'cheems_tactico',
  'la_chancla_op',
  'pepe_el_mago',
  'juan_perez_2009',
  'xX_DarkSasuke_Xx',
  'NoScope_Mateo',
  'LagSwitch_Luis',
  'SweatyTaco69',
  'Ping999ms',
  'TouchGrassPlz',
  'SkillIssue_01',
  'AimBot_NotFound',
  'CrouchSpammer',
  'WifiDelVecino',
  'CiberCafe_2008',
  'FpsDrop_Enjoyer',
  'PotatoPC_King',
  'SoloMidOrFeed',
  'GorditoBachatero',
  'ArepasConQueso',
  'EmpanadaTactica',
  'Churro_Sniper',
  'pro_player_777',
  'zZz_Duerme_zZz',
  'Tryhard_Carlos',
  'Manquito_Pro',
  'SinManos_GG',
  'BalaPerdida',
  'PanConPalta',
  'TacoBell_CEO',
  'el_pana_miguel',
  'DonPollo_King',
  'ElBananero_69',
  'McLovin_420',
];
