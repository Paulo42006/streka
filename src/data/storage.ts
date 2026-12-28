import type { GameMode, KitId, MapId, MatchDuration } from '../core/types';
import { KITS } from './kits';
import { DEFAULT_SKIN, FREE_SKIN_IDS, SKIN_ITEMS, type SkinItem, type SkinLoadout } from './skins';

const KEY = 'streka.save.v1';

export const STARTING_STREKAS = 500;
export const CONTRABAND_CRATE_PRICE = 150;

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

export interface PlayerStatsData {
  kills: number;
  deaths: number;
  headshots: number;
  wins: number;
  matches: number;
  nukes: number;
  timePlayedSec: number;
  kitUsage: Record<KitId, number>;
  favoriteKit: KitId;
}

export interface SaveData {
  version: 1;
  name: string;
  createdAt: string;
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
  duration: MatchDuration;
  muted: boolean;
  masterVolume: number;
  sfxVolume: number;
  announcerVolume: number;
  marketListings: MarketListing[];
  playerListings: MarketListing[];
  marketHistory: MarketHistoryEntry[];
  stats: PlayerStatsData;
}

const clampUnit = (v: unknown, fallback = 1): number => {
  const n = typeof v === 'number' ? v : Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(0, Math.min(1, n));
};

export function xpForLevel(level: number): number {
  return Math.round(120 + (level - 1) * 55);
}

export function defaultKitUsage(): Record<KitId, number> {
  return { assault: 0, flanker: 0, sniper: 0, breacher: 0, vanguard: 0, recon: 0, demo: 0, marksman: 0, heavy: 0 };
}

export function computeFavoriteKit(usage: Partial<Record<KitId, number>>, fallback: KitId = 'assault'): KitId {
  let bestKit: KitId = fallback;
  let bestCount = -1;
  for (const k of KITS) {
    const c = usage[k.id] ?? 0;
    if (c > bestCount) {
      bestCount = c;
      bestKit = k.id;
    }
  }
  return bestCount > 0 ? bestKit : fallback;
}

export function createGuestSaveData(): SaveData {
  const skinCounts: Record<string, number> = {};
  for (const id of FREE_SKIN_IDS) skinCounts[id] = 1;
  return {
    version: 1,
    name: `Guest_${Math.floor(100 + Math.random() * 900)}`,
    createdAt: new Date().toISOString(),
    coins: STARTING_STREKAS,
    xp: 0,
    level: 1,
    unlockedKits: KITS.filter((k) => k.price === 0).map((k) => k.id),
    unlockedSkins: [...FREE_SKIN_IDS],
    skinCounts,
    equipped: { ...DEFAULT_SKIN },
    kit: 'assault',
    mode: 'tdm',
    map: 'industrial',
    duration: 120,
    muted: false,
    masterVolume: 1,
    sfxVolume: 1,
    announcerVolume: 1,
    marketListings: [],
    playerListings: [],
    marketHistory: [],
    stats: {
      kills: 0,
      deaths: 0,
      headshots: 0,
      wins: 0,
      matches: 0,
      nukes: 0,
      timePlayedSec: 0,
      kitUsage: defaultKitUsage(),
      favoriteKit: 'assault',
    },
  };
}

function defaults(): SaveData {
  const d = createGuestSaveData();
  d.name = 'Player_1';
  return d;
}

/**
 * Player profile (coins/strekas, XP/level, unlocks, cosmetics, stats, Black Market).
 * - Logged-in mode: syncs to Supabase (and caches locally).
 * - Guest mode (`isGuest = true`): ephemeral in-memory session; skips saving progress.
 */
export class Profile {
  data: SaveData;
  isGuest = false;
  userId: string | null = null;
  /** False only if `player_inventory` failed to load on login, preventing partial-read fallback from overwriting DB unlocks. */
  cloudInventoryHydrated = true;
  onSaveCloud?: () => void;

  constructor() {
    this.data = Profile.load();
  }

  static load(): SaveData {
    const d = defaults();
    try {
      const raw = localStorage.getItem(KEY);
      if (!raw) return d;
      const parsed = JSON.parse(raw) as Partial<SaveData>;
      const kitUsage: Record<KitId, number> = {
        ...defaultKitUsage(),
        ...(parsed.stats?.kitUsage ?? {}),
      };
      const merged: SaveData = {
        ...d,
        ...parsed,
        createdAt: parsed.createdAt || d.createdAt,
        stats: {
          ...d.stats,
          ...(parsed.stats ?? {}),
          nukes: parsed.stats?.nukes ?? 0,
          timePlayedSec: parsed.stats?.timePlayedSec ?? 0,
          kitUsage,
          favoriteKit: parsed.stats?.favoriteKit || computeFavoriteKit(kitUsage, parsed.kit ?? 'assault'),
        },
      };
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
      merged.duration = 120;
      merged.muted = Boolean(parsed.muted);
      merged.masterVolume = clampUnit(parsed.masterVolume, 1);
      merged.sfxVolume = clampUnit(parsed.sfxVolume, 1);
      merged.announcerVolume = clampUnit(parsed.announcerVolume, 1);
      return merged;
    } catch {
      return d;
    }
  }

  /** Switch into ephemeral Guest mode ("Play as Guest" skips saving progress). */
  enterGuestMode(): void {
    const muted = this.data.muted;
    const masterVolume = this.data.masterVolume;
    const sfxVolume = this.data.sfxVolume;
    const announcerVolume = this.data.announcerVolume;
    this.isGuest = true;
    this.userId = null;
    this.cloudInventoryHydrated = true;
    this.data = createGuestSaveData();
    this.data.muted = muted;
    this.data.masterVolume = masterVolume;
    this.data.sfxVolume = sfxVolume;
    this.data.announcerVolume = announcerVolume;
  }

  /** Hydrate profile from an authenticated Supabase account. */
  hydrateFromAccount(payload: {
    userId: string;
    username: string;
    createdAt: string;
    level: number;
    xp: number;
    coins: number;
    inventoryHydrated?: boolean;
    equipped?: Partial<SkinLoadout>;
    selectedKit?: string;
    unlockedKits?: string[];
    unlockedSkins?: string[];
    skinCounts?: Record<string, number>;
    playerListings?: MarketListing[];
    marketHistory?: MarketHistoryEntry[];
    stats?: Partial<PlayerStatsData>;
  }): void {
    const muted = this.data.muted;
    const masterVolume = this.data.masterVolume;
    const sfxVolume = this.data.sfxVolume;
    const announcerVolume = this.data.announcerVolume;
    const mode = this.data.mode;
    const map = this.data.map;
    const duration: MatchDuration = 120;
    const d = defaults();

    this.isGuest = false;
    this.userId = payload.userId;
    this.cloudInventoryHydrated = payload.inventoryHydrated ?? true;

    const freeKitIds = KITS.filter((k) => k.price === 0).map((k) => k.id);
    const unlockedKits =
      payload.unlockedKits !== undefined
        ? Array.from(
            new Set([
              ...freeKitIds,
              ...payload.unlockedKits.filter((k): k is KitId => KITS.some((x) => x.id === k)),
            ]),
          )
        : [...d.unlockedKits];
    if (unlockedKits.length === 0) unlockedKits.push('assault');

    const unlockedSkins =
      payload.unlockedSkins !== undefined
        ? Array.from(new Set(payload.unlockedSkins))
        : [...FREE_SKIN_IDS];
    const skinCounts: Record<string, number> = { ...(payload.skinCounts ?? {}) };
    for (const id of unlockedSkins) {
      if (!skinCounts[id] || skinCounts[id] < 1) skinCounts[id] = 1;
    }
    const reqKit = (payload.selectedKit as KitId | undefined) ?? 'assault';
    const validKit: KitId = unlockedKits.includes(reqKit) ? reqKit : unlockedKits[0] ?? 'assault';
    const kitUsage: Record<KitId, number> = {
      ...defaultKitUsage(),
      ...(payload.stats?.kitUsage ?? {}),
    };

    // If an equipped cosmetic was revoked by admin, fall back that slot cleanly to DEFAULT_SKIN
    const rawEq: SkinLoadout = { ...DEFAULT_SKIN, ...(payload.equipped ?? {}) };
    const hasEquippedVal = (cat: SkinItem['category'], val: string): boolean => {
      const match = SKIN_ITEMS.find((s) => s.category === cat && s.value === val);
      return !match || unlockedSkins.includes(match.id);
    };
    const safeEquipped: SkinLoadout = {
      color: hasEquippedVal('color', rawEq.color) ? rawEq.color : DEFAULT_SKIN.color,
      head: hasEquippedVal('head', rawEq.head) ? rawEq.head : DEFAULT_SKIN.head,
      visor: hasEquippedVal('visor', rawEq.visor) ? rawEq.visor : DEFAULT_SKIN.visor,
      weapon: hasEquippedVal('weapon', rawEq.weapon) ? rawEq.weapon : DEFAULT_SKIN.weapon,
    };

    this.data = {
      ...d,
      name: payload.username,
      createdAt: payload.createdAt || d.createdAt,
      level: Math.max(1, payload.level || 1),
      xp: Math.max(0, payload.xp || 0),
      coins: Math.max(0, payload.coins ?? STARTING_STREKAS),
      equipped: safeEquipped,
      kit: validKit,
      mode,
      map,
      duration,
      muted,
      masterVolume,
      sfxVolume,
      announcerVolume,
      unlockedKits,
      unlockedSkins,
      skinCounts,
      marketListings: this.data.marketListings,
      playerListings: Array.isArray(payload.playerListings) ? payload.playerListings : [],
      marketHistory: Array.isArray(payload.marketHistory) ? payload.marketHistory : [],
      stats: {
        kills: payload.stats?.kills ?? 0,
        deaths: payload.stats?.deaths ?? 0,
        headshots: payload.stats?.headshots ?? 0,
        wins: payload.stats?.wins ?? 0,
        matches: payload.stats?.matches ?? 0,
        nukes: payload.stats?.nukes ?? 0,
        timePlayedSec: payload.stats?.timePlayedSec ?? 0,
        kitUsage,
        favoriteKit: payload.stats?.favoriteKit || computeFavoriteKit(kitUsage, validKit),
      },
    };
    this.writeLocalCache();
  }

  private writeLocalCache(): void {
    try {
      localStorage.setItem(KEY, JSON.stringify(this.data));
    } catch {
      /* storage unavailable */
    }
  }

  save(): void {
    // Guest sessions intentionally skip saving progress
    if (this.isGuest) return;
    this.writeLocalCache();
    if (this.userId) {
      this.onSaveCloud?.();
    }
  }

  /** Persists device audio preferences in localStorage without overwriting cached account progress in guest mode. */
  saveAudioPrefs(): void {
    if (!this.isGuest) {
      this.save();
      return;
    }
    try {
      const raw = localStorage.getItem(KEY);
      const parsed = raw ? (JSON.parse(raw) as Partial<SaveData>) : {};
      const next = {
        ...parsed,
        muted: this.data.muted,
        masterVolume: this.data.masterVolume,
        sfxVolume: this.data.sfxVolume,
        announcerVolume: this.data.announcerVolume,
      };
      localStorage.setItem(KEY, JSON.stringify(next));
    } catch {
      /* storage unavailable */
    }
  }

  recordKitPlay(kit: KitId, durationSec: number, nukes = 0): void {
    this.data.stats.timePlayedSec = Math.max(0, Math.round(this.data.stats.timePlayedSec + durationSec));
    this.data.stats.nukes = Math.max(0, Math.round(this.data.stats.nukes + nukes));
    this.data.stats.kitUsage[kit] = (this.data.stats.kitUsage[kit] ?? 0) + 1;
    this.data.stats.favoriteKit = computeFavoriteKit(this.data.stats.kitUsage, kit);
    this.save();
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
