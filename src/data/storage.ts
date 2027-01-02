import type { AimAssistMode } from '../core/GamepadInput';
import {
  defaultGraphicsSettings,
  parseGraphicsSettings,
  type GraphicsSettings,
  type PerfMode,
} from '../core/PerfGovernor';
import type { BotDifficulty, GameMode, KitId, MapId, MatchDuration } from '../core/types';
import { KITS, normalizeKitId } from './kits';
import {
  advanceDailyMissions,
  getLocalDayKey,
  getMissionDef,
  normalizeDailyMissions,
  rollDailyMissions,
  type DailyMissionDef,
  type DailyMissionsState,
  type MissionMetric,
} from './missions';
import { DEFAULT_SKIN, FREE_SKIN_IDS, SKIN_ITEMS, type SkinItem, type SkinLoadout } from './skins';

const KEY = 'streka.save.v1';
const GUEST_PROG_KEY = 'streka.guest.prog.v1';
const GUEST_ID_KEY = 'streka_guest_id';

let fallbackGuestId = '';

function generateGuestId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `guest_${crypto.randomUUID()}`;
  }
  const rand = 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
  return `guest_${rand}`;
}

/**
 * Returns a persistent, stable guest identifier stored in localStorage (`streka_guest_id`)
 * so returning guests update their existing telemetry record instead of creating duplicates.
 */
export function getOrCreateGuestId(): string {
  try {
    const existing = localStorage.getItem(GUEST_ID_KEY);
    if (existing && /^[a-zA-Z0-9_-]{8,64}$/.test(existing.trim())) {
      return existing.trim();
    }
    const created = generateGuestId();
    localStorage.setItem(GUEST_ID_KEY, created);
    return created;
  } catch {
    if (!fallbackGuestId) fallbackGuestId = generateGuestId();
    return fallbackGuestId;
  }
}

function stableGuestTag(guestId: string): number {
  let h = 2166136261;
  for (let i = 0; i < guestId.length; i++) {
    h ^= guestId.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return 100 + (Math.abs(h) % 900);
}

export const STARTING_STREKAS = 500;
export const CONTRABAND_CRATE_PRICE = 150;

export interface LevelUpResult {
  levelsGained: number;
  newLevel: number;
  strekasAwarded: number;
  freeCratesAwarded: number;
  reachedLevels: number[];
}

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
  ownerUserId?: string | null;
  name: string;
  createdAt: string;
  coins: number;
  xp: number;
  level: number;
  freeCrates: number;
  dailyMissions: DailyMissionsState;
  unlockedKits: KitId[];
  unlockedSkins: string[];
  skinCounts: Record<string, number>;
  equipped: SkinLoadout;
  kit: KitId;
  mode: GameMode;
  map: MapId;
  duration: MatchDuration;
  botDifficulty: BotDifficulty;
  muted: boolean;
  masterVolume: number;
  sfxVolume: number;
  announcerVolume: number;
  aimAssist: AimAssistMode;
  perfMode?: PerfMode;
  cameraShake?: boolean;
  graphics: GraphicsSettings;
  marketListings: MarketListing[];
  marketRefreshedAt: number;
  marketFullResetAt: number;
  lastBuyerCheckAt: number;
  playerListings: MarketListing[];
  marketHistory: MarketHistoryEntry[];
  stats: PlayerStatsData;
  achievementProgress: Record<string, number>;
  unlockedAchievements: Record<string, string>;
}

const clampUnit = (v: unknown, fallback = 1): number => {
  const n = typeof v === 'number' ? v : Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(0, Math.min(1, n));
};

const parseAimAssist = (v: unknown): AimAssistMode => {
  if (v === 'off' || v === 'standard' || v === 'strong') return v;
  return 'strong';
};

const parseBotDifficulty = (v: unknown): BotDifficulty => {
  if (v === 'easy' || v === 'normal' || v === 'hard') return v;
  return 'normal';
};

export function sanitizeAchievementProgress(raw: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const n = typeof v === 'number' ? v : Number(v);
    if (typeof k === 'string' && k.length > 0 && k.length <= 48 && Number.isFinite(n) && n > 0) {
      out[k] = Math.floor(n);
    }
  }
  return out;
}

export function sanitizeUnlockedAchievements(raw: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof k === 'string' && k.length > 0 && k.length <= 48 && typeof v === 'string' && v.length > 0) {
      out[k] = v.slice(0, 40);
    }
  }
  return out;
}

/**
 * Realistic, steadily increasing XP curve with no max cap:
 * - Fast early levels (Lv 1->2: 220, Lv 5->6: 638)
 * - Smooth mid-game ramp (Lv 10->11: 973, Lv 20->21: 1,563)
 * - Achievable high levels (Lv 45->46: 2,897, Lv 60->61: 3,658)
 */
export function xpForLevel(level: number): number {
  const lv = Math.max(1, Math.floor(level));
  return Math.round(220 + (lv - 1) * 42 + Math.sqrt(lv - 1) * 125);
}

/**
 * Strekas-only level-up reward (no free crates), scaled against 150-Streka crates:
 * Lv 2: 140, Lv 5: 175, Lv 10: 220, Lv 20: 295, Lv 45+: 450 (capped cleanly at 450).
 */
export function levelUpStrekasReward(newLevel: number): number {
  const lv = Math.max(1, Math.floor(newLevel));
  return Math.min(450, Math.round((90 + Math.sqrt(lv) * 28 + lv * 4) / 5) * 5);
}

/** Safely carries over any excess XP (e.g. from older steeper curves) so `0 <= xp < xpForLevel(level)` without losing levels. */
export function normalizeXpCarryover(level: number, xp: number): { level: number; xp: number } {
  let lv = Math.max(1, Math.floor(Number.isFinite(level) ? level : 1));
  let cur = Math.max(0, Math.floor(Number.isFinite(xp) ? xp : 0));
  while (cur >= xpForLevel(lv)) {
    cur -= xpForLevel(lv);
    lv++;
  }
  return { level: lv, xp: cur };
}

export function defaultKitUsage(): Record<KitId, number> {
  return { assault: 0, flanker: 0, sniper: 0, breacher: 0, vanguard: 0, recon: 0, marksman: 0, heavy: 0 };
}

/** Migrates raw/legacy kit usage maps (folding retired `'demo'` Sapper counts into `'breacher'`). */
export function migrateKitUsage(raw: Record<string, unknown> | null | undefined): Record<KitId, number> {
  const out = defaultKitUsage();
  if (!raw || typeof raw !== 'object') return out;
  for (const [k, v] of Object.entries(raw)) {
    const n = typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.round(v)) : 0;
    if (n <= 0) continue;
    const target = normalizeKitId(k);
    out[target] = (out[target] ?? 0) + n;
  }
  return out;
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

export function createGuestSaveData(guestId?: string): SaveData {
  const skinCounts: Record<string, number> = {};
  for (const id of FREE_SKIN_IDS) skinCounts[id] = 1;
  const gid = guestId || getOrCreateGuestId();
  return {
    version: 1,
    name: `Guest_${stableGuestTag(gid)}`,
    createdAt: new Date().toISOString(),
    coins: STARTING_STREKAS,
    xp: 0,
    level: 1,
    freeCrates: 0,
    dailyMissions: rollDailyMissions(getLocalDayKey(), 'guest'),
    unlockedKits: KITS.filter((k) => k.price === 0).map((k) => k.id),
    unlockedSkins: [...FREE_SKIN_IDS],
    skinCounts,
    equipped: { ...DEFAULT_SKIN },
    kit: 'assault',
    mode: 'tdm',
    map: 'industrial',
    duration: 120,
    botDifficulty: 'normal',
    muted: false,
    masterVolume: 1,
    sfxVolume: 1,
    announcerVolume: 1,
    aimAssist: 'strong',
    graphics: defaultGraphicsSettings(),
    marketListings: [],
    marketRefreshedAt: 0,
    marketFullResetAt: 0,
    lastBuyerCheckAt: 0,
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
    achievementProgress: {},
    unlockedAchievements: {},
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
  /** Persistent browser-scoped guest identifier (`localStorage['streka_guest_id']`). */
  readonly guestId: string = getOrCreateGuestId();
  /** False only if `player_inventory` failed to load on login, preventing partial-read fallback from overwriting DB unlocks. */
  cloudInventoryHydrated = true;
  /** True if local same-account career stats were ahead of cloud during monotonic hydration and should be pushed up. */
  needsCloudStatsReconcile = false;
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
      const kitUsage = migrateKitUsage(parsed.stats?.kitUsage as Record<string, unknown> | undefined);
      const safeKit = normalizeKitId(parsed.kit);
      const merged: SaveData = {
        ...d,
        ...parsed,
        ownerUserId: typeof parsed.ownerUserId === 'string' ? parsed.ownerUserId : null,
        createdAt: parsed.createdAt || d.createdAt,
        kit: safeKit,
        marketRefreshedAt: typeof parsed.marketRefreshedAt === 'number' && Number.isFinite(parsed.marketRefreshedAt) ? parsed.marketRefreshedAt : 0,
        marketFullResetAt: typeof parsed.marketFullResetAt === 'number' && Number.isFinite(parsed.marketFullResetAt) ? parsed.marketFullResetAt : 0,
        lastBuyerCheckAt: typeof parsed.lastBuyerCheckAt === 'number' && Number.isFinite(parsed.lastBuyerCheckAt) ? parsed.lastBuyerCheckAt : 0,
        stats: {
          ...d.stats,
          ...(parsed.stats ?? {}),
          nukes: Math.max(0, Number(parsed.stats?.nukes ?? 0) || 0),
          timePlayedSec: Math.max(0, Number(parsed.stats?.timePlayedSec ?? 0) || 0),
          kitUsage,
          favoriteKit: normalizeKitId(parsed.stats?.favoriteKit || computeFavoriteKit(kitUsage, safeKit)),
        },
      };
      merged.equipped = { ...d.equipped, ...(parsed.equipped ?? {}) };
      if (!merged.equipped.backGear) merged.equipped.backGear = 'none';
      merged.skinCounts = { ...(parsed.skinCounts ?? {}) };
      const countPositiveSkins = Object.entries(merged.skinCounts)
        .filter(([, c]) => typeof c === 'number' && c > 0)
        .map(([id]) => id);
      merged.unlockedSkins = Array.from(new Set([...FREE_SKIN_IDS, ...(merged.unlockedSkins ?? []), ...countPositiveSkins]));
      merged.unlockedKits = Array.from(
        new Set([
          ...d.unlockedKits,
          ...(merged.unlockedKits ?? []).map((k) => normalizeKitId(k)),
        ]),
      );
      for (const id of merged.unlockedSkins) {
        if (!merged.skinCounts[id] || merged.skinCounts[id] < 1) merged.skinCounts[id] = 1;
      }
      const normProg = normalizeXpCarryover(merged.level || 1, typeof merged.xp === 'number' ? merged.xp : 0);
      merged.level = normProg.level;
      merged.xp = normProg.xp;
      merged.freeCrates = Math.max(0, Math.floor(Number(parsed.freeCrates ?? 0) || 0));
      merged.dailyMissions = normalizeDailyMissions(parsed.dailyMissions, merged.ownerUserId || merged.name || 'local');
      if (!Array.isArray(merged.marketListings)) merged.marketListings = [];
      if (!Array.isArray(merged.playerListings)) merged.playerListings = [];
      if (!Array.isArray(merged.marketHistory)) merged.marketHistory = [];
      if (!merged.unlockedKits.includes(merged.kit)) merged.kit = 'assault';
      merged.duration = 120;
      merged.botDifficulty = parseBotDifficulty(parsed.botDifficulty);
      merged.muted = Boolean(parsed.muted);
      merged.masterVolume = clampUnit(parsed.masterVolume, 1);
      merged.sfxVolume = clampUnit(parsed.sfxVolume, 1);
      merged.announcerVolume = clampUnit(parsed.announcerVolume, 1);
      merged.aimAssist = parseAimAssist(parsed.aimAssist);
      merged.graphics = parseGraphicsSettings(parsed.graphics, parsed.perfMode, parsed.cameraShake);
      merged.achievementProgress = sanitizeAchievementProgress(parsed.achievementProgress);
      merged.unlockedAchievements = sanitizeUnlockedAchievements(parsed.unlockedAchievements);
      return merged;
    } catch {
      return d;
    }
  }

  /** Switch into ephemeral Guest mode (persists local Guest XP, Level, Free Crates & Daily Missions). */
  enterGuestMode(): void {
    const muted = this.data.muted;
    const masterVolume = this.data.masterVolume;
    const sfxVolume = this.data.sfxVolume;
    const announcerVolume = this.data.announcerVolume;
    const aimAssist = this.data.aimAssist;
    const graphics: GraphicsSettings = { ...this.data.graphics };
    const botDifficulty = this.data.botDifficulty;
    const cached = Profile.load();
    this.isGuest = true;
    this.userId = null;
    this.cloudInventoryHydrated = true;
    this.data = createGuestSaveData(this.guestId);
    this.data.muted = muted;
    this.data.masterVolume = masterVolume;
    this.data.sfxVolume = sfxVolume;
    this.data.announcerVolume = announcerVolume;
    this.data.aimAssist = aimAssist;
    this.data.graphics = graphics;
    this.data.botDifficulty = botDifficulty;
    // Restore local Guest XP, Level, Free Crates & Daily Missions across reloads
    try {
      const rawGp = localStorage.getItem(GUEST_PROG_KEY);
      if (rawGp) {
        const gp = JSON.parse(rawGp) as Partial<{
          level: number;
          xp: number;
          freeCrates: number;
          coins: number;
          dailyMissions: DailyMissionsState;
          achievementProgress: Record<string, number>;
          unlockedAchievements: Record<string, string>;
        }>;
        if (typeof gp.level === 'number' && gp.level >= 1) this.data.level = Math.floor(gp.level);
        if (typeof gp.xp === 'number' && gp.xp >= 0) this.data.xp = Math.floor(gp.xp);
        const normGuest = normalizeXpCarryover(this.data.level, this.data.xp);
        this.data.level = normGuest.level;
        this.data.xp = normGuest.xp;
        if (typeof gp.freeCrates === 'number' && gp.freeCrates >= 0) this.data.freeCrates = Math.floor(gp.freeCrates);
        if (typeof gp.coins === 'number' && gp.coins >= 0) this.data.coins = Math.floor(gp.coins);
        this.data.dailyMissions = normalizeDailyMissions(gp.dailyMissions, 'guest');
        this.data.achievementProgress = sanitizeAchievementProgress(gp.achievementProgress);
        this.data.unlockedAchievements = sanitizeUnlockedAchievements(gp.unlockedAchievements);
      } else {
        this.data.dailyMissions = rollDailyMissions(getLocalDayKey(), 'guest');
      }
    } catch {
      this.data.dailyMissions = rollDailyMissions(getLocalDayKey(), 'guest');
    }
    // Keep timed market state intact so switching to Guest cannot bypass shop cooldowns
    this.data.marketListings = cached.marketListings;
    this.data.marketRefreshedAt = cached.marketRefreshedAt;
    this.data.marketFullResetAt = cached.marketFullResetAt;
    this.data.lastBuyerCheckAt = cached.lastBuyerCheckAt;
  }

  private saveGuestProgression(): void {
    if (!this.isGuest) return;
    try {
      localStorage.setItem(
        GUEST_PROG_KEY,
        JSON.stringify({
          level: this.data.level,
          xp: this.data.xp,
          freeCrates: this.data.freeCrates,
          coins: this.data.coins,
          dailyMissions: this.data.dailyMissions,
          achievementProgress: this.data.achievementProgress,
          unlockedAchievements: this.data.unlockedAchievements,
        }),
      );
    } catch {
      /* storage unavailable */
    }
  }

  /** Persists achievement progress/unlocks for both signed-in accounts (cloud sync) and guests (local guest cache). */
  saveAchievements(): void {
    if (this.isGuest) {
      this.saveGuestProgression();
    } else {
      this.save();
    }
  }

  /** Hydrate profile from an authenticated Supabase account. */
  hydrateFromAccount(payload: {
    userId: string;
    username: string;
    createdAt: string;
    level: number;
    xp: number;
    coins: number;
    freeCrates?: number;
    dailyMissions?: DailyMissionsState;
    inventoryHydrated?: boolean;
    forceCloudOverride?: boolean;
    equipped?: Partial<SkinLoadout>;
    selectedKit?: string;
    unlockedKits?: string[];
    unlockedSkins?: string[];
    skinCounts?: Record<string, number>;
    playerListings?: MarketListing[];
    marketHistory?: MarketHistoryEntry[];
    stats?: Partial<PlayerStatsData>;
    achievementProgress?: Record<string, number>;
    unlockedAchievements?: Record<string, string>;
  }): void {
    const muted = this.data.muted;
    const masterVolume = this.data.masterVolume;
    const sfxVolume = this.data.sfxVolume;
    const announcerVolume = this.data.announcerVolume;
    const aimAssist = this.data.aimAssist;
    const graphics: GraphicsSettings = { ...this.data.graphics };
    const botDifficulty = this.data.botDifficulty;
    const mode = this.data.mode;
    const map = this.data.map;
    const duration: MatchDuration = 120;
    const d = defaults();

    // Load persisted local cache (for market cooldown preservation and same-account monotonic stat/unlock merge)
    const cached = Profile.load();
    const sameUserCache = !payload.forceCloudOverride && cached.ownerUserId === payload.userId;

    this.isGuest = false;
    this.userId = payload.userId;
    this.cloudInventoryHydrated = payload.inventoryHydrated ?? true;
    this.needsCloudStatsReconcile = false;

    const freeKitIds = KITS.filter((k) => k.price === 0).map((k) => k.id);
    const cloudKits =
      payload.unlockedKits !== undefined
        ? payload.unlockedKits.map((k) => normalizeKitId(k))
        : [...d.unlockedKits];
    const unlockedKits = Array.from(
      new Set([
        ...freeKitIds,
        ...cloudKits,
        ...(sameUserCache && !this.cloudInventoryHydrated ? cached.unlockedKits : []),
      ]),
    );
    if (unlockedKits.length === 0) unlockedKits.push('assault');

    const rawSkinCounts: Record<string, number> = { ...(payload.skinCounts ?? {}) };
    if (sameUserCache && !this.cloudInventoryHydrated) {
      for (const [sid, cnt] of Object.entries(cached.skinCounts)) {
        rawSkinCounts[sid] = Math.max(rawSkinCounts[sid] ?? 0, cnt);
      }
    }
    const countPositiveSkins = Object.entries(rawSkinCounts)
      .filter(([, c]) => typeof c === 'number' && c > 0)
      .map(([id]) => id);
    const unlockedSkins = Array.from(
      new Set([
        ...FREE_SKIN_IDS,
        ...(payload.unlockedSkins ?? []),
        ...countPositiveSkins,
        ...(sameUserCache && !this.cloudInventoryHydrated ? cached.unlockedSkins : []),
      ]),
    );
    const skinCounts: Record<string, number> = { ...rawSkinCounts };
    for (const id of unlockedSkins) {
      if (!skinCounts[id] || skinCounts[id] < 1) skinCounts[id] = 1;
    }

    const reqKit = normalizeKitId(payload.selectedKit);
    const validKit: KitId = unlockedKits.includes(reqKit) ? reqKit : unlockedKits[0] ?? 'assault';

    // Cloud stats + defensive monotonic merge with same-account local cache so progress is never lost
    const cloudUsage = migrateKitUsage(payload.stats?.kitUsage as Record<string, unknown> | undefined);
    const kitUsage: Record<KitId, number> = { ...cloudUsage };
    if (sameUserCache) {
      for (const k of KITS) {
        const localVal = cached.stats.kitUsage[k.id] ?? 0;
        if (localVal > (kitUsage[k.id] ?? 0)) {
          kitUsage[k.id] = localVal;
          this.needsCloudStatsReconcile = true;
        }
      }
    }

    const mergeStat = (cloudVal: number | undefined, localVal: number): number => {
      const c = Math.max(0, Math.round(Number(cloudVal ?? 0) || 0));
      if (!sameUserCache) return c;
      const l = Math.max(0, Math.round(Number(localVal) || 0));
      if (l > c) {
        this.needsCloudStatsReconcile = true;
        return l;
      }
      return c;
    };

    const stats: PlayerStatsData = {
      kills: mergeStat(payload.stats?.kills, cached.stats.kills),
      deaths: mergeStat(payload.stats?.deaths, cached.stats.deaths),
      headshots: mergeStat(payload.stats?.headshots, cached.stats.headshots),
      wins: mergeStat(payload.stats?.wins, cached.stats.wins),
      matches: mergeStat(payload.stats?.matches, cached.stats.matches),
      nukes: mergeStat(payload.stats?.nukes, cached.stats.nukes),
      timePlayedSec: mergeStat(payload.stats?.timePlayedSec, cached.stats.timePlayedSec),
      kitUsage,
      favoriteKit: computeFavoriteKit(kitUsage, normalizeKitId(payload.stats?.favoriteKit || validKit)),
    };

    // If an equipped cosmetic was revoked by admin, fall back that slot cleanly to DEFAULT_SKIN
    const rawEq: SkinLoadout = { ...DEFAULT_SKIN, ...(payload.equipped ?? {}) };
    if (!rawEq.backGear) rawEq.backGear = 'none';
    const hasEquippedVal = (cat: SkinItem['category'], val: string): boolean => {
      if (cat === 'back' && val === 'none') return true;
      const match = SKIN_ITEMS.find((s) => s.category === cat && s.value === val);
      return !match || unlockedSkins.includes(match.id);
    };
    const safeEquipped: SkinLoadout = {
      color: hasEquippedVal('color', rawEq.color) ? rawEq.color : DEFAULT_SKIN.color,
      head: hasEquippedVal('head', rawEq.head) ? rawEq.head : DEFAULT_SKIN.head,
      visor: hasEquippedVal('visor', rawEq.visor) ? rawEq.visor : DEFAULT_SKIN.visor,
      weapon: hasEquippedVal('weapon', rawEq.weapon) ? rawEq.weapon : DEFAULT_SKIN.weapon,
      backGear: hasEquippedVal('back', rawEq.backGear ?? 'none') ? rawEq.backGear ?? 'none' : 'none',
    };

    // Preserve active timed market rotation across logins/reloads so reloading never resets cooldowns
    const keepMarketListings = this.data.marketListings.length > 0 ? this.data.marketListings : cached.marketListings;
    const keepMarketRefreshedAt = Math.max(this.data.marketRefreshedAt || 0, cached.marketRefreshedAt || 0);
    const keepMarketFullResetAt = Math.max(this.data.marketFullResetAt || 0, cached.marketFullResetAt || 0);
    const keepLastBuyerCheckAt = Math.max(this.data.lastBuyerCheckAt || 0, cached.lastBuyerCheckAt || 0);

    const keepFreeCrates =
      typeof payload.freeCrates === 'number'
        ? Math.max(0, Math.floor(payload.freeCrates))
        : sameUserCache
          ? Math.max(0, Math.floor(cached.freeCrates ?? 0))
          : 0;
    const rawMissions =
      payload.dailyMissions ?? (sameUserCache ? cached.dailyMissions : undefined);
    const syncedMissions = normalizeDailyMissions(rawMissions, payload.userId);

    // Monotonic union merge for achievement progress & unlocks (never regress local same-account progress)
    const mergedAchProg = sanitizeAchievementProgress(payload.achievementProgress);
    const mergedAchUnlocked = sanitizeUnlockedAchievements(payload.unlockedAchievements);
    if (sameUserCache) {
      for (const [k, v] of Object.entries(cached.achievementProgress ?? {})) {
        const cur = mergedAchProg[k] ?? 0;
        if (v > cur) {
          mergedAchProg[k] = v;
          this.needsCloudStatsReconcile = true;
        }
      }
      for (const [id, iso] of Object.entries(cached.unlockedAchievements ?? {})) {
        if (!mergedAchUnlocked[id]) {
          mergedAchUnlocked[id] = iso;
          this.needsCloudStatsReconcile = true;
        }
      }
    }

    const normAccount = normalizeXpCarryover(Math.max(1, payload.level || 1), Math.max(0, payload.xp || 0));
    this.data = {
      ...d,
      ownerUserId: payload.userId,
      name: payload.username,
      createdAt: payload.createdAt || d.createdAt,
      level: normAccount.level,
      xp: normAccount.xp,
      coins: Math.max(0, payload.coins ?? STARTING_STREKAS),
      freeCrates: keepFreeCrates,
      dailyMissions: syncedMissions,
      equipped: safeEquipped,
      kit: validKit,
      mode,
      map,
      duration,
      botDifficulty,
      muted,
      masterVolume,
      sfxVolume,
      announcerVolume,
      aimAssist,
      graphics,
      unlockedKits,
      unlockedSkins,
      skinCounts,
      marketListings: keepMarketListings,
      marketRefreshedAt: keepMarketRefreshedAt,
      marketFullResetAt: keepMarketFullResetAt,
      lastBuyerCheckAt: keepLastBuyerCheckAt,
      playerListings: Array.isArray(payload.playerListings) ? payload.playerListings : [],
      marketHistory: Array.isArray(payload.marketHistory) ? payload.marketHistory : [],
      stats,
      achievementProgress: mergedAchProg,
      unlockedAchievements: mergedAchUnlocked,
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
        aimAssist: this.data.aimAssist,
        graphics: this.data.graphics,
        botDifficulty: this.data.botDifficulty,
      };
      localStorage.setItem(KEY, JSON.stringify(next));
    } catch {
      /* storage unavailable */
    }
  }

  /** Persists market shop timers/listings locally even in guest mode so reloading cannot bypass refresh cooldowns. */
  saveMarketState(): void {
    if (!this.isGuest) {
      this.save();
      return;
    }
    try {
      const raw = localStorage.getItem(KEY);
      const parsed = raw ? (JSON.parse(raw) as Partial<SaveData>) : {};
      const next = {
        ...parsed,
        marketListings: this.data.marketListings,
        marketRefreshedAt: this.data.marketRefreshedAt,
        marketFullResetAt: this.data.marketFullResetAt,
        lastBuyerCheckAt: this.data.lastBuyerCheckAt,
      };
      localStorage.setItem(KEY, JSON.stringify(next));
    } catch {
      /* storage unavailable */
    }
  }

  recordStatsDelta(delta: {
    kills: number;
    deaths: number;
    headshots: number;
    nukes: number;
    timePlayedSec: number;
    matches?: number;
    wins?: number;
    kit?: KitId;
    recordKitDeployment?: boolean;
  }): void {
    const s = this.data.stats;
    s.kills = Math.max(0, s.kills + Math.max(0, Math.round(delta.kills)));
    s.deaths = Math.max(0, s.deaths + Math.max(0, Math.round(delta.deaths)));
    s.headshots = Math.max(0, s.headshots + Math.max(0, Math.round(delta.headshots)));
    s.nukes = Math.max(0, s.nukes + Math.max(0, Math.round(delta.nukes)));
    s.timePlayedSec = Math.max(0, s.timePlayedSec + Math.max(0, Math.round(delta.timePlayedSec)));
    if (delta.matches && delta.matches > 0) s.matches += Math.round(delta.matches);
    if (delta.wins && delta.wins > 0) s.wins += Math.round(delta.wins);
    if (delta.recordKitDeployment && delta.kit) {
      const cleanKit = normalizeKitId(delta.kit);
      s.kitUsage[cleanKit] = (s.kitUsage[cleanKit] ?? 0) + 1;
      s.favoriteKit = computeFavoriteKit(s.kitUsage, cleanKit);
    }
    this.save();
  }

  recordKitPlay(kit: KitId, durationSec: number, nukes = 0): void {
    this.recordStatsDelta({
      kills: 0,
      deaths: 0,
      headshots: 0,
      nukes,
      timePlayedSec: durationSec,
      kit,
      recordKitDeployment: true,
    });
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

  get freeCrates(): number {
    return Math.max(0, Math.floor(this.data.freeCrates || 0));
  }

  consumeFreeCrate(): boolean {
    if (this.freeCrates <= 0) return false;
    this.data.freeCrates = this.freeCrates - 1;
    if (this.isGuest) this.saveGuestProgression();
    else this.save();
    return true;
  }

  ensureDailyMissions(): DailyMissionsState {
    const seed = this.userId || (this.isGuest ? 'guest' : this.data.name || 'local');
    const prevKey = this.data.dailyMissions?.dayKey;
    this.data.dailyMissions = normalizeDailyMissions(this.data.dailyMissions, seed);
    if (prevKey !== this.data.dailyMissions.dayKey) {
      if (this.isGuest) this.saveGuestProgression();
      else this.save();
    }
    return this.data.dailyMissions;
  }

  recordMissionProgress(metric: MissionMetric, delta: number): DailyMissionDef[] {
    const st = this.ensureDailyMissions();
    const res = advanceDailyMissions(st, metric, delta);
    if (res.changed) {
      if (this.isGuest) this.saveGuestProgression();
      else this.save();
    }
    return res.newlyCompleted;
  }

  claimDailyMission(
    missionId: string,
  ): { ok: boolean; def?: DailyMissionDef; xpEarned: number; strekasEarned: number; levelUp?: LevelUpResult } {
    const st = this.ensureDailyMissions();
    const entry = st.missions.find((m) => m.id === missionId);
    const def = getMissionDef(missionId);
    if (!entry || !def || entry.claimed || entry.progress < def.target) {
      return { ok: false, xpEarned: 0, strekasEarned: 0 };
    }
    entry.claimed = true;
    if (def.strekasReward > 0) {
      this.data.coins = Math.max(0, Math.round(this.data.coins + def.strekasReward));
    }
    const levelUp = this.addXp(def.xpReward);
    return { ok: true, def, xpEarned: def.xpReward, strekasEarned: def.strekasReward, levelUp };
  }

  addCoins(n: number): void {
    this.data.coins = Math.max(0, Math.round(this.data.coins + n));
    if (this.isGuest) this.saveGuestProgression();
    else this.save();
  }

  addXp(n: number): LevelUpResult {
    let levelsGained = 0;
    let strekasAwarded = 0;
    const reachedLevels: number[] = [];
    this.data.xp = Math.max(0, Math.round(this.data.xp + n));
    while (this.data.xp >= xpForLevel(this.data.level)) {
      this.data.xp -= xpForLevel(this.data.level);
      this.data.level++;
      levelsGained++;
      reachedLevels.push(this.data.level);
      const rewardCoins = levelUpStrekasReward(this.data.level);
      this.data.coins += rewardCoins;
      strekasAwarded += rewardCoins;
    }
    if (this.isGuest) this.saveGuestProgression();
    else this.save();
    return {
      levelsGained,
      newLevel: this.data.level,
      strekasAwarded,
      freeCratesAwarded: 0,
      reachedLevels,
    };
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
        else if (item.category === 'back') e.backGear = 'none';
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
    else if (item.category === 'back') e.backGear = item.value as SkinLoadout['backGear'];
    else e.weapon = item.value;
    this.save();
  }

  unequipBackGear(): void {
    this.data.equipped.backGear = 'none';
    this.save();
  }

  isEquipped(item: SkinItem): boolean {
    const e = this.data.equipped;
    return (
      (item.category === 'color' && e.color === item.value) ||
      (item.category === 'head' && e.head === item.value) ||
      (item.category === 'visor' && e.visor === item.value) ||
      (item.category === 'back' && (e.backGear ?? 'none') === item.value) ||
      (item.category === 'weapon' && e.weapon === item.value)
    );
  }

  allSkins(): SkinItem[] {
    return SKIN_ITEMS;
  }
}
