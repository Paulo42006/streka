import type { GameMode, KitId, MapId } from '../core/types';
import { KITS } from './kits';
import { DEFAULT_SKIN, FREE_SKIN_IDS, SKIN_ITEMS, type SkinItem, type SkinLoadout } from './skins';

const KEY = 'streka.save.v1';

export const CONTRABAND_CRATE_PRICE = 200;

export interface MarketListing {
  id: string;
  seller: string;
  skinId: string;
  price: number;
  isPlayer?: boolean;
  listedAt: number;
}

export interface MarketHistoryEntry {
  id: string;
  action: 'buy' | 'sale' | 'quicksell' | 'list';
  skinId: string;
  price: number;
  at: number;
}

export interface SaveData {
  version: 1;
  name: string;
  coins: number;
  xp: number;
  level: number;
  unlockedKits: KitId[];
  unlockedSkins: string[];
  skinCounts: Record<string, number>;
  equipped: SkinLoadout;
  kit: KitId;
  mode: GameMode;
  map: MapId;
  muted: boolean;
  marketListings: MarketListing[];
  playerListings: MarketListing[];
  marketHistory: MarketHistoryEntry[];
  stats: { kills: number; deaths: number; headshots: number; wins: number; matches: number };
}

export function xpForLevel(level: number): number {
  return Math.round(120 + (level - 1) * 55);
}

function defaults(): SaveData {
  const skinCounts: Record<string, number> = {};
  for (const id of FREE_SKIN_IDS) skinCounts[id] = 1;
  return {
    version: 1,
    name: 'Player_1',
    coins: 250,
    xp: 0,
    level: 1,
    unlockedKits: KITS.filter((k) => k.price === 0).map((k) => k.id),
    unlockedSkins: [...FREE_SKIN_IDS],
    skinCounts,
    equipped: { ...DEFAULT_SKIN },
    kit: 'assault',
    mode: 'tdm',
    map: 'industrial',
    muted: false,
    marketListings: [],
    playerListings: [],
    marketHistory: [],
    stats: { kills: 0, deaths: 0, headshots: 0, wins: 0, matches: 0 },
  };
}

/** Persistent player profile (coins, XP/level, unlocks, cosmetics, Black Market) backed by localStorage. */
export class Profile {
  data: SaveData;

  constructor() {
    this.data = Profile.load();
  }

  static load(): SaveData {
    const d = defaults();
    try {
      const raw = localStorage.getItem(KEY);
      if (!raw) return d;
      const parsed = JSON.parse(raw) as Partial<SaveData>;
      const merged: SaveData = { ...d, ...parsed, stats: { ...d.stats, ...(parsed.stats ?? {}) } };
      merged.equipped = { ...d.equipped, ...(parsed.equipped ?? {}) };
      merged.unlockedSkins = Array.from(new Set([...FREE_SKIN_IDS, ...(merged.unlockedSkins ?? [])]));
      merged.unlockedKits = Array.from(new Set([...d.unlockedKits, ...(merged.unlockedKits ?? [])]));
      merged.skinCounts = { ...(parsed.skinCounts ?? {}) };
      for (const id of merged.unlockedSkins) {
        if (!merged.skinCounts[id] || merged.skinCounts[id] < 1) merged.skinCounts[id] = 1;
      }
      if (!merged.level || merged.level < 1) merged.level = 1;
      if (typeof merged.xp !== 'number' || merged.xp < 0) merged.xp = 0;
      if (!Array.isArray(merged.marketListings)) merged.marketListings = [];
      if (!Array.isArray(merged.playerListings)) merged.playerListings = [];
      if (!Array.isArray(merged.marketHistory)) merged.marketHistory = [];
      if (!merged.unlockedKits.includes(merged.kit)) merged.kit = 'assault';
      return merged;
    } catch {
      return d;
    }
  }

  save(): void {
    try {
      localStorage.setItem(KEY, JSON.stringify(this.data));
    } catch {
      /* storage unavailable */
    }
  }

  get coins(): number {
    return this.data.coins;
  }

  get level(): number {
    return this.data.level;
  }

  get xp(): number {
    return this.data.xp;
  }

  get xpNeeded(): number {
    return xpForLevel(this.data.level);
  }

  addCoins(n: number): void {
    this.data.coins = Math.max(0, Math.round(this.data.coins + n));
    this.save();
  }

  addXp(n: number): { levelsGained: number; newLevel: number } {
    let levelsGained = 0;
    this.data.xp = Math.max(0, Math.round(this.data.xp + n));
    while (this.data.xp >= xpForLevel(this.data.level)) {
      this.data.xp -= xpForLevel(this.data.level);
      this.data.level++;
      levelsGained++;
    }
    this.save();
    return { levelsGained, newLevel: this.data.level };
  }

  hasKit(id: KitId): boolean {
    return this.data.unlockedKits.includes(id);
  }

  unlockKit(id: KitId): boolean {
    if (this.hasKit(id)) return false;
    this.data.unlockedKits.push(id);
    this.save();
    return true;
  }

  buyKit(id: KitId): boolean {
    const kit = KITS.find((k) => k.id === id);
    if (!kit || this.hasKit(id) || this.data.coins < kit.price) return false;
    this.data.coins -= kit.price;
    this.data.unlockedKits.push(id);
    this.data.kit = id;
    this.save();
    return true;
  }

  selectKit(id: KitId): void {
    if (!this.hasKit(id)) return;
    this.data.kit = id;
    this.save();
  }

  hasSkin(id: string): boolean {
    return this.data.unlockedSkins.includes(id) && (this.data.skinCounts[id] ?? 0) > 0;
  }

  skinCount(id: string): number {
    return this.data.skinCounts[id] ?? 0;
  }

  grantSkin(id: string): boolean {
    const isNew = !this.hasSkin(id);
    if (!this.data.unlockedSkins.includes(id)) this.data.unlockedSkins.push(id);
    this.data.skinCounts[id] = (this.data.skinCounts[id] ?? 0) + 1;
    this.save();
    return isNew;
  }

  removeSkinCopy(id: string): boolean {
    const count = this.skinCount(id);
    if (count <= 0) return false;
    const item = SKIN_ITEMS.find((s) => s.id === id);
    if (!item || item.price === 0) return false; // Protect free starter skins
    this.data.skinCounts[id] = count - 1;
    if (this.data.skinCounts[id] <= 0) {
      delete this.data.skinCounts[id];
      this.data.unlockedSkins = this.data.unlockedSkins.filter((sid) => sid !== id);
      if (this.isEquipped(item)) {
        const e = this.data.equipped;
        if (item.category === 'color') e.color = DEFAULT_SKIN.color;
        else if (item.category === 'head') e.head = DEFAULT_SKIN.head;
        else if (item.category === 'visor') e.visor = DEFAULT_SKIN.visor;
        else e.weapon = DEFAULT_SKIN.weapon;
      }
    }
    this.save();
    return true;
  }

  buySkin(item: SkinItem): boolean {
    if (this.data.coins < item.price) return false;
    this.data.coins -= item.price;
    this.grantSkin(item.id);
    this.equip(item);
    return true;
  }

  equip(item: SkinItem): void {
    if (!this.hasSkin(item.id)) return;
    const e = this.data.equipped;
    if (item.category === 'color') e.color = item.value;
    else if (item.category === 'head') e.head = item.value as SkinLoadout['head'];
    else if (item.category === 'visor') e.visor = item.value as SkinLoadout['visor'];
    else e.weapon = item.value;
    this.save();
  }

  isEquipped(item: SkinItem): boolean {
    const e = this.data.equipped;
    return (
      (item.category === 'color' && e.color === item.value) ||
      (item.category === 'head' && e.head === item.value) ||
      (item.category === 'visor' && e.visor === item.value) ||
      (item.category === 'weapon' && e.weapon === item.value)
    );
  }

  allSkins(): SkinItem[] {
    return SKIN_ITEMS;
  }
}
