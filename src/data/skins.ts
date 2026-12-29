export type Rarity = 'common' | 'rare' | 'epic' | 'legendary';
export type SkinCategory = 'color' | 'head' | 'visor' | 'weapon';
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
  | 'trump';
export type VisorGear = 'none' | 'shades' | 'visor' | 'goggles' | 'cyclops' | 'mono' | 'rainbow_visor';

export function isFullFaceMask(head: HeadGear | string): boolean {
  return head === 'trollface' || head === 'ghostface' || head === 'blonde_girl' || head === 'trump';
}

export interface RarityInfo {
  label: string;
  color: string;
  bg: string;
  weight: number;
}

/** Strict Contraband Crate drop weights: 60% Common, 25% Rare, 12% Epic, 3% Legendary. */
export const RARITY_META: Record<Rarity, RarityInfo> = {
  common: { label: 'Common', color: '#4ade80', bg: 'rgba(74,222,128,0.12)', weight: 60 },
  rare: { label: 'Rare', color: '#3b82f6', bg: 'rgba(59,130,246,0.13)', weight: 25 },
  epic: { label: 'Epic', color: '#a855f7', bg: 'rgba(168,85,247,0.14)', weight: 12 },
  legendary: { label: 'Legendary', color: '#ffd44d', bg: 'rgba(255,212,77,0.16)', weight: 3 },
};

export interface SkinItem {
  id: string;
  name: string;
  category: SkinCategory;
  rarity: Rarity;
  /** Base market value in Strekas (0 = free starter item). */
  price: number;
  /** Hex color for 'color'/'weapon', 'rainbow' for animated legendary, or gear/mask id. */
  value: string;
}

export interface SkinLoadout {
  color: string; // accent hex or 'rainbow'
  head: HeadGear;
  visor: VisorGear;
  weapon: string; // weapon finish hex or 'default' or 'rainbow'
}

export const SKIN_ITEMS: SkinItem[] = [
  // Accent colors (existing IDs preserved; Common 60-95, Rare 180-280, Epic 480-720, Legendary 1450-2200)
  { id: 'c_crimson', name: 'Crimson', category: 'color', rarity: 'common', price: 0, value: '#ff3b47' },
  { id: 'c_cobalt', name: 'Cobalt', category: 'color', rarity: 'common', price: 0, value: '#3d8bff' },
  { id: 'c_toxic', name: 'Toxic', category: 'color', rarity: 'common', price: 0, value: '#45e07a' },
  { id: 'c_ivory', name: 'Ivory Ghost', category: 'color', rarity: 'common', price: 65, value: '#eceae4' },
  { id: 'c_slate', name: 'Slate Steel', category: 'color', rarity: 'common', price: 60, value: '#7e8fa6' },
  { id: 'c_olive', name: 'Field Olive', category: 'color', rarity: 'common', price: 70, value: '#78924d' },
  { id: 'c_amber', name: 'Amber Hazard', category: 'color', rarity: 'rare', price: 180, value: '#ffaa1f' },
  { id: 'c_cyan', name: 'Neon Cyan', category: 'color', rarity: 'rare', price: 210, value: '#22e1ff' },
  { id: 'c_coral', name: 'Coral Strike', category: 'color', rarity: 'rare', price: 190, value: '#ff6f61' },
  { id: 'c_emerald', name: 'Emerald Pulse', category: 'color', rarity: 'rare', price: 215, value: '#10b981' },
  { id: 'c_violet', name: 'Synth Violet', category: 'color', rarity: 'epic', price: 480, value: '#a66bff' },
  { id: 'c_gold', name: 'Gold Rush', category: 'color', rarity: 'epic', price: 580, value: '#ffd44d' },
  { id: 'c_magenta', name: 'Laser Magenta', category: 'color', rarity: 'epic', price: 540, value: '#ff3ec8' },
  { id: 'c_prism', name: 'Prismatic Overdrive', category: 'color', rarity: 'legendary', price: 1900, value: 'rainbow' },

  // Head gear & Equippable Masks (existing IDs preserved + 4 masks)
  { id: 'h_none', name: 'Bare', category: 'head', rarity: 'common', price: 0, value: 'none' },
  { id: 'h_bandana', name: 'Bandana', category: 'head', rarity: 'common', price: 0, value: 'bandana' },
  { id: 'h_cap', name: 'Field Cap', category: 'head', rarity: 'common', price: 85, value: 'cap' },
  { id: 'h_beanie', name: 'Scout Beanie', category: 'head', rarity: 'common', price: 80, value: 'beanie' },
  { id: 'h_headset', name: 'Comms Headset', category: 'head', rarity: 'rare', price: 220, value: 'headset' },
  { id: 'h_beret', name: 'Spec-Ops Beret', category: 'head', rarity: 'rare', price: 245, value: 'beret' },
  { id: 'h_ghostface', name: 'Ghostface Mask', category: 'head', rarity: 'rare', price: 280, value: 'ghostface' },
  { id: 'h_helmet', name: 'Combat Helmet', category: 'head', rarity: 'epic', price: 520, value: 'helmet' },
  { id: 'h_blonde', name: 'Blonde Girl', category: 'head', rarity: 'epic', price: 640, value: 'blonde_girl' },
  { id: 'h_troll', name: 'Trollface Mask', category: 'head', rarity: 'epic', price: 720, value: 'trollface' },
  { id: 'h_nvg', name: 'Ops Helmet + NVG', category: 'head', rarity: 'legendary', price: 1450, value: 'nvg' },
  { id: 'h_crown', name: 'Apex Crown', category: 'head', rarity: 'legendary', price: 1750, value: 'crown' },
  { id: 'h_trump', name: 'Trump Mask', category: 'head', rarity: 'legendary', price: 2050, value: 'trump' },

  // Visors / Optics (existing IDs preserved)
  { id: 'v_none', name: 'None', category: 'visor', rarity: 'common', price: 0, value: 'none' },
  { id: 'v_shades', name: 'Shades', category: 'visor', rarity: 'common', price: 0, value: 'shades' },
  { id: 'v_mono', name: 'Tactical Monocle', category: 'visor', rarity: 'common', price: 95, value: 'mono' },
  { id: 'v_visor', name: 'Tactical Visor', category: 'visor', rarity: 'rare', price: 195, value: 'visor' },
  { id: 'v_cyclops', name: 'Cyclops Strip', category: 'visor', rarity: 'rare', price: 225, value: 'cyclops' },
  { id: 'v_goggles', name: 'Ballistic Goggles', category: 'visor', rarity: 'epic', price: 500, value: 'goggles' },
  { id: 'v_rainbow', name: 'Rainbow Optics', category: 'visor', rarity: 'legendary', price: 1600, value: 'rainbow_visor' },

  // Weapon finishes (existing IDs preserved)
  { id: 'w_default', name: 'Factory Matte', category: 'weapon', rarity: 'common', price: 0, value: 'default' },
  { id: 'w_olive', name: 'Ranger Olive', category: 'weapon', rarity: 'common', price: 65, value: '#5c6b48' },
  { id: 'w_desert', name: 'Dune Tan', category: 'weapon', rarity: 'common', price: 75, value: '#c4a472' },
  { id: 'w_charcoal', name: 'Carbon Slate', category: 'weapon', rarity: 'common', price: 70, value: '#424b57' },
  { id: 'w_arctic', name: 'Arctic White', category: 'weapon', rarity: 'rare', price: 200, value: '#dce3ec' },
  { id: 'w_crimson', name: 'Bloodline Red', category: 'weapon', rarity: 'rare', price: 240, value: '#d93843' },
  { id: 'w_cobalt', name: 'Cobalt Steel', category: 'weapon', rarity: 'rare', price: 220, value: '#2f6fde' },
  { id: 'w_cyber', name: 'Cyber Pulse', category: 'weapon', rarity: 'epic', price: 560, value: '#8e5aff' },
  { id: 'w_gold', name: 'Cartel Gold', category: 'weapon', rarity: 'epic', price: 680, value: '#e8b93a' },
  { id: 'w_emerald', name: 'Venom Fade', category: 'weapon', rarity: 'epic', price: 600, value: '#15c97a' },
  { id: 'w_prism', name: 'Chroma Spectrum', category: 'weapon', rarity: 'legendary', price: 2200, value: 'rainbow' },
];

export const DEFAULT_SKIN: SkinLoadout = { color: '#ff3b47', head: 'bandana', visor: 'none', weapon: 'default' };

export const FREE_SKIN_IDS = SKIN_ITEMS.filter((s) => s.price === 0).map((s) => s.id);

/** Fast lightweight color resolver: bold, rapid animated rainbow for Legendary skins (zero filters). */
export function resolveSkinColor(value: string, time: number): string {
  if (value === 'rainbow') {
    const hue = Math.floor(time * 340) % 360;
    return `hsl(${hue}, 100%, 56%)`;
  }
  return value;
}

export function skinItemFor(category: SkinCategory, value: string): SkinItem | undefined {
  return SKIN_ITEMS.find((s) => s.category === category && s.value === value);
}

export function getSkinById(id: string): SkinItem | undefined {
  return SKIN_ITEMS.find((s) => s.id === id);
}

export function randomSkin(): SkinLoadout {
  const by = (c: SkinCategory) =>
    SKIN_ITEMS.filter((s) => s.category === c && s.value !== 'rainbow' && !isFullFaceMask(s.value));
  const pickOne = (c: SkinCategory) => {
    const list = by(c);
    return list[Math.floor(Math.random() * list.length)].value;
  };
  return {
    color: pickOne('color'),
    head: pickOne('head') as HeadGear,
    visor: pickOne('visor') as VisorGear,
    weapon: 'default',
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
