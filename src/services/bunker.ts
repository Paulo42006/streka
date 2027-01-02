import {
  BUNKER_DEFAULT_BACKDROP_ID,
  BUNKER_DEFAULT_LIGHTING_ID,
  BUNKER_DEFAULT_THEME_ID,
  getRankForLevel,
  STARTER_OWNED_BUNKER_ITEMS,
  type BunkerBackdropId,
  type BunkerCatalogItem,
  type BunkerLightingPresetId,
  type BunkerOwnerSummary,
  type BunkerPlacedObject,
  type BunkerRecord,
  type BunkerViewerState,
  type FloorId,
} from '../data/bunkerCatalog';
import { getOrCreateGuestId } from '../data/storage';
import { SERVER_URL } from '../network/NetworkClient';
import { getSupabase } from './supabase';

export { getRankForLevel };

const CACHE_KEY = 'streka.bunker.cache.v1';
const CACHE_TTL_MS = 10 * 60 * 1000;
const MAX_CACHED_BUNKERS = 40;

interface CachedBunkerEntry {
  savedAt: number;
  bunker: BunkerRecord;
}

export interface BunkerUnlockCheckContext {
  ownedItems: readonly string[];
  unlockedAchievements: readonly string[];
  level: number;
}

export interface BunkerFetchResponse {
  ok: boolean;
  bunker: BunkerRecord;
  ownerSummary: BunkerOwnerSummary | null;
  viewerState: BunkerViewerState;
}

export interface BunkerSavePayload {
  themeId: string;
  lightingPreset: BunkerLightingPresetId;
  backdropId: BunkerBackdropId;
  objects: BunkerPlacedObject[];
  title?: string;
  bio?: string;
}

export interface BunkerUnlockFloorResponse {
  ok: boolean;
  floor: FloorId;
  bunker: BunkerRecord;
  newBalance: number;
}

export interface BunkerBuyItemResponse {
  ok: boolean;
  itemId: string;
  bunker: BunkerRecord;
  newBalance: number;
}

export interface BunkerViewResponse {
  ok: boolean;
  counted: boolean;
  reason?: string;
  views: number;
  likes: number;
  nextEligibleAt: number | null;
}

export interface BunkerLikeResponse {
  ok: boolean;
  liked: boolean;
  autoCountedView: boolean;
  reason?: string;
  views: number;
  likes: number;
  nextEligibleAt: number | null;
}

export interface BunkerRequestOpts {
  accessToken?: string;
  guestId?: string;
}

// ----------------------------------------------------------------------------
// HELPERS: AUTH / GUEST IDENTITY & UNLOCK EVALUATION
// ----------------------------------------------------------------------------

function apiBase(): string {
  return SERVER_URL.replace(/\/+$/, '');
}

async function resolveAccessToken(explicit?: string): Promise<string> {
  if (explicit && explicit.trim().length > 0) return explicit.trim();
  const sb = getSupabase();
  if (!sb) return '';
  try {
    const { data } = await sb.auth.getSession();
    return data.session?.access_token || '';
  } catch {
    return '';
  }
}

function resolveGuestId(explicit?: string): string {
  if (explicit && explicit.trim().length > 0) return explicit.trim();
  return getOrCreateGuestId();
}

export function isCatalogItemUnlocked(
  item: BunkerCatalogItem,
  ctx: BunkerUnlockCheckContext,
): boolean {
  if (item.unlockBy) {
    if (item.unlockBy.type === 'rank') {
      const lv = Math.max(1, Math.floor(Number.isFinite(ctx.level) ? ctx.level : 1));
      return lv >= item.unlockBy.minLevel;
    }
    if (item.unlockBy.type === 'achievement') {
      return ctx.unlockedAchievements.includes(item.unlockBy.id);
    }
  }
  if (item.price <= 0) return true;
  return ctx.ownedItems.includes(item.id);
}

export function createDefaultBunkerRecord(userId: string): BunkerRecord {
  return {
    userId,
    title: '',
    bio: '',
    unlockedFloors: [1],
    themeId: BUNKER_DEFAULT_THEME_ID,
    lightingPreset: BUNKER_DEFAULT_LIGHTING_ID,
    backdropId: BUNKER_DEFAULT_BACKDROP_ID,
    ownedItems: [...STARTER_OWNED_BUNKER_ITEMS],
    objects: [],
    views: 0,
    likes: 0,
    updatedAt: new Date().toISOString(),
  };
}

export function formatCooldownRemaining(nextEligibleAt: number | null | undefined): string {
  if (!nextEligibleAt || !Number.isFinite(nextEligibleAt)) return '';
  const diffMs = Math.max(0, nextEligibleAt - Date.now());
  if (diffMs <= 0) return 'now';
  const totalMin = Math.ceil(diffMs / 60_000);
  const hours = Math.floor(totalMin / 60);
  const mins = totalMin % 60;
  if (hours > 0 && mins > 0) return `${hours}h ${mins}m`;
  if (hours > 0) return `${hours}h`;
  return `${Math.max(1, mins)}m`;
}

// ----------------------------------------------------------------------------
// LOCALSTORAGE CACHE (`streka.bunker.cache.v1`) FOR INSTANT UI PREVIEW
// ----------------------------------------------------------------------------

function readCacheMap(): Record<string, CachedBunkerEntry> {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return parsed as Record<string, CachedBunkerEntry>;
  } catch {
    return {};
  }
}

function writeCacheMap(map: Record<string, CachedBunkerEntry>): void {
  try {
    const entries = Object.entries(map).sort((a, b) => (b[1]?.savedAt ?? 0) - (a[1]?.savedAt ?? 0));
    const trimmed = Object.fromEntries(entries.slice(0, MAX_CACHED_BUNKERS));
    localStorage.setItem(CACHE_KEY, JSON.stringify(trimmed));
  } catch {
    // Ignore storage quota errors
  }
}

export function getCachedBunker(userId: string): BunkerRecord | null {
  if (!userId) return null;
  const map = readCacheMap();
  const entry = map[userId];
  if (!entry || !entry.bunker) return null;
  if (Date.now() - entry.savedAt > CACHE_TTL_MS) return null;
  return entry.bunker;
}

export function setCachedBunker(bunker: BunkerRecord): void {
  if (!bunker?.userId) return;
  const map = readCacheMap();
  map[bunker.userId] = { savedAt: Date.now(), bunker };
  writeCacheMap(map);
}

export function clearBunkerCache(): void {
  try {
    localStorage.removeItem(CACHE_KEY);
  } catch {
    // Ignore
  }
}

// ----------------------------------------------------------------------------
// SERVER API CLIENT
// ----------------------------------------------------------------------------

async function parseJsonOrThrow<T>(resp: Response): Promise<T> {
  const data = (await resp.json().catch(() => ({}))) as Record<string, unknown>;
  if (!resp.ok || data.ok === false) {
    const msg = typeof data.error === 'string' && data.error ? data.error : `Request failed (HTTP ${resp.status})`;
    throw new Error(msg);
  }
  return data as unknown as T;
}

export async function fetchBunker(userId: string, opts?: BunkerRequestOpts): Promise<BunkerFetchResponse> {
  const token = await resolveAccessToken(opts?.accessToken);
  const headers: Record<string, string> = {};
  const qs = new URLSearchParams();
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  } else {
    qs.set('viewerGuestId', resolveGuestId(opts?.guestId));
  }
  const suffix = qs.toString() ? `?${qs.toString()}` : '';
  const resp = await fetch(`${apiBase()}/api/bunker/${encodeURIComponent(userId)}${suffix}`, { headers });
  const data = await parseJsonOrThrow<BunkerFetchResponse>(resp);
  if (data.bunker) {
    setCachedBunker({
      ...data.bunker,
      ownerSummary: data.ownerSummary ?? data.bunker.ownerSummary ?? null,
      viewerState: data.viewerState ?? data.bunker.viewerState,
    });
  }
  return data;
}

export async function saveBunker(
  payload: BunkerSavePayload,
  opts?: BunkerRequestOpts,
): Promise<{ ok: true; bunker: BunkerRecord }> {
  const token = await resolveAccessToken(opts?.accessToken);
  if (!token) throw new Error('Guests cannot own a Bunker. Sign in with an account.');
  const resp = await fetch(`${apiBase()}/api/bunker/save`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(payload),
  });
  const data = await parseJsonOrThrow<{ ok: true; bunker: BunkerRecord }>(resp);
  if (data.bunker) setCachedBunker(data.bunker);
  return data;
}

export async function unlockBunkerFloor(
  floor: -1 | 2,
  opts?: BunkerRequestOpts,
): Promise<BunkerUnlockFloorResponse> {
  const token = await resolveAccessToken(opts?.accessToken);
  if (!token) throw new Error('Guests cannot unlock Bunker floors. Sign in with an account.');
  const resp = await fetch(`${apiBase()}/api/bunker/unlock-floor`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ floor }),
  });
  const data = await parseJsonOrThrow<BunkerUnlockFloorResponse>(resp);
  if (data.bunker) setCachedBunker(data.bunker);
  return data;
}

export async function buyBunkerItem(
  itemId: string,
  opts?: BunkerRequestOpts,
): Promise<BunkerBuyItemResponse> {
  const token = await resolveAccessToken(opts?.accessToken);
  if (!token) throw new Error('Guests cannot purchase Bunker items. Sign in with an account.');
  const resp = await fetch(`${apiBase()}/api/bunker/buy-item`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ itemId }),
  });
  const data = await parseJsonOrThrow<BunkerBuyItemResponse>(resp);
  if (data.bunker) setCachedBunker(data.bunker);
  return data;
}

export async function recordBunkerView(
  userId: string,
  dwellMs: number,
  opts?: BunkerRequestOpts,
): Promise<BunkerViewResponse> {
  const token = await resolveAccessToken(opts?.accessToken);
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  const body: Record<string, unknown> = { dwellMs: Math.round(dwellMs) };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  } else {
    body.guestId = resolveGuestId(opts?.guestId);
  }
  const resp = await fetch(`${apiBase()}/api/bunker/${encodeURIComponent(userId)}/view`, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });
  const data = await parseJsonOrThrow<BunkerViewResponse>(resp);
  const cached = getCachedBunker(userId);
  if (cached) {
    setCachedBunker({ ...cached, views: data.views, likes: data.likes });
  }
  return data;
}

export async function likeBunker(
  userId: string,
  opts?: BunkerRequestOpts,
): Promise<BunkerLikeResponse> {
  const token = await resolveAccessToken(opts?.accessToken);
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  const body: Record<string, unknown> = {};
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  } else {
    body.guestId = resolveGuestId(opts?.guestId);
  }
  const resp = await fetch(`${apiBase()}/api/bunker/${encodeURIComponent(userId)}/like`, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });
  const data = await parseJsonOrThrow<BunkerLikeResponse>(resp);
  const cached = getCachedBunker(userId);
  if (cached) {
    setCachedBunker({ ...cached, views: data.views, likes: data.likes });
  }
  return data;
}
