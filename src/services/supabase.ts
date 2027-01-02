import { createClient, type RealtimeChannel, type SupabaseClient } from '@supabase/supabase-js';
import type { KitId } from '../core/types';
import { KITS, normalizeKitId } from '../data/kits';
import type { DailyMissionsState } from '../data/missions';
import { DEFAULT_SKIN, FREE_SKIN_IDS, type SkinLoadout } from '../data/skins';
import {
  STARTING_STREKAS,
  computeFavoriteKit,
  migrateKitUsage,
  sanitizeAchievementProgress,
  sanitizeUnlockedAchievements,
  type MarketHistoryEntry,
  type MarketListing,
  type Profile,
} from '../data/storage';

const SUPABASE_URL = ((import.meta.env.VITE_SUPABASE_URL as string | undefined) || '').trim();
const SUPABASE_ANON_KEY = ((import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined) || '').trim();

export function isSupabaseConfigured(): boolean {
  return (
    SUPABASE_URL.length > 0 &&
    SUPABASE_ANON_KEY.length > 0 &&
    !SUPABASE_URL.includes('your-project-ref') &&
    !SUPABASE_ANON_KEY.includes('your-supabase-anon')
  );
}

let client: SupabaseClient | null = null;
/** Flip to true if `player_achievements` table has not been migrated yet so we never break login or spam requests. */
let achievementsTableUnavailable = false;

function isMissingTableError(err: { code?: string; message?: string } | null | undefined): boolean {
  if (!err) return false;
  const code = String(err.code || '');
  const msg = String(err.message || '');
  return code === '42P01' || code === 'PGRST205' || /does not exist|schema cache|404/i.test(msg);
}

export function getSupabase(): SupabaseClient | null {
  if (!isSupabaseConfigured()) return null;
  if (!client) {
    client = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: false,
      },
    });
  }
  return client;
}

const USERNAME_RE = /^[A-Za-z0-9_-]{3,16}$/;

/** Safely parses Postgres integer / bigint / numeric values (which PostgREST may return as strings). */
function parseBalance(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.max(0, Math.round(value));
  if (typeof value === 'string' && value.trim() !== '') {
    const n = Number(value);
    if (Number.isFinite(n)) return Math.max(0, Math.round(n));
  }
  return null;
}

export function validateUsername(raw: string): string | null {
  const u = raw.trim();
  if (u.length < 3 || u.length > 16) return 'Username must be 3–16 characters.';
  if (!USERNAME_RE.test(u)) return 'Use only letters, numbers, underscores (_), or hyphens (-).';
  return null;
}

/** Deterministic internal email so users register/login purely with username + password. */
function usernameToEmail(username: string): string {
  return `${username.trim().toLowerCase()}@auth.streka.app`;
}

export interface AccountSummary {
  userId: string;
  username: string;
  accessToken: string;
  createdAt: string;
}

export interface FriendProfile {
  userId: string;
  username: string;
  level: number;
}

export interface AcceptedFriend extends FriendProfile {
  friendshipId: string;
  since: string;
}

export interface FriendRequestItem extends FriendProfile {
  friendshipId: string;
  createdAt: string;
}

export interface FriendshipsBundle {
  accepted: AcceptedFriend[];
  incoming: FriendRequestItem[];
  outgoing: FriendRequestItem[];
}

export interface DirectMessage {
  id: string;
  senderId: string;
  receiverId: string;
  body: string;
  readAt: string | null;
  createdAt: string;
}

export interface SearchUserResult extends FriendProfile {
  relation: 'none' | 'friends' | 'outgoing' | 'incoming';
  friendshipId?: string;
}

export interface OnlineMatchStatsPayload {
  kills: number;
  deaths: number;
  headshots: number;
  nukes: number;
  timePlayedSec: number;
  kit: KitId;
  won: boolean;
}

// ---------------------------------------------------------------------------
// AUTH & PROFILE HYDRATION
// ---------------------------------------------------------------------------

async function loadAndHydrateAccount(
  sb: SupabaseClient,
  userId: string,
  fallbackUsername: string,
  accessToken: string,
  profile: Profile,
  forceCloudOverride = false,
): Promise<AccountSummary> {
  // Fetch profile, stats, inventory, ban status, and optional achievements in parallel
  const [profRes, statsRes, invRes, banRes, achRes] = await Promise.all([
    sb.from('profiles').select('*').eq('id', userId).maybeSingle(),
    sb.from('player_stats').select('*').eq('user_id', userId).maybeSingle(),
    sb.from('player_inventory').select('*').eq('user_id', userId).maybeSingle(),
    sb.from('player_bans').select('reason').eq('user_id', userId).maybeSingle(),
    achievementsTableUnavailable
      ? Promise.resolve({ data: null, error: null })
      : sb.from('player_achievements').select('progress, unlocked').eq('user_id', userId).maybeSingle(),
  ]);

  if (achRes.error && isMissingTableError(achRes.error)) {
    achievementsTableUnavailable = true;
  }

  if (!banRes.error && banRes.data) {
    const reason = String((banRes.data as { reason?: string }).reason || '').trim();
    await sb.auth.signOut();
    throw new Error(reason ? `Account suspended: ${reason}` : 'This account has been suspended.');
  }

  if (profRes.error) {
    console.error('[Streka Supabase] Failed to load profiles row:', profRes.error);
    throw new Error(`Could not load profile from Supabase: ${profRes.error.message}`);
  }
  if (statsRes.error) {
    console.warn('[Streka Supabase] Failed to load player_stats row:', statsRes.error);
  }
  if (invRes.error) {
    console.warn('[Streka Supabase] Failed to load player_inventory row:', invRes.error);
  }

  let prof = profRes.data as Record<string, unknown> | null;
  if (!prof) {
    // Only provision a new row when the SELECT succeeded and truly returned no row
    const cleanName = fallbackUsername.slice(0, 16) || `Op_${userId.slice(0, 6)}`;
    const ins = await sb
      .from('profiles')
      .insert({
        id: userId,
        username: cleanName,
        level: 1,
        xp: 0,
        coins: STARTING_STREKAS,
        equipped: DEFAULT_SKIN,
        selected_kit: 'assault',
      })
      .select('*')
      .maybeSingle();
    if (ins.error) {
      console.error('[Streka Supabase] Failed to provision profiles row:', ins.error);
    }
    prof = (ins.data as Record<string, unknown> | null) ?? {
      id: userId,
      username: cleanName,
      level: 1,
      xp: 0,
      coins: STARTING_STREKAS,
      equipped: DEFAULT_SKIN,
      selected_kit: 'assault',
      created_at: new Date().toISOString(),
    };
  }

  let statsRow = statsRes.data as Record<string, unknown> | null;
  if (!statsRow && !statsRes.error) {
    const sIns = await sb.from('player_stats').upsert({ user_id: userId }, { onConflict: 'user_id' });
    if (sIns.error) console.warn('[Streka Supabase] Failed to provision player_stats row:', sIns.error);
    statsRow = {};
  } else if (!statsRow) {
    statsRow = {};
  }

  let invRow = invRes.data as Record<string, unknown> | null;
  let inventoryHydrated = !invRes.error;
  const profCoins = parseBalance(prof.coins);
  if (!invRow && !invRes.error) {
    // Only create player_inventory when the SELECT succeeded and genuinely had no row
    const starterCounts: Record<string, number> = {};
    for (const id of FREE_SKIN_IDS) starterCounts[id] = 1;
    const initStrekas = profCoins ?? STARTING_STREKAS;
    const iIns = await sb
      .from('player_inventory')
      .insert({
        user_id: userId,
        strekas: initStrekas,
        unlocked_kits: ['assault', 'flanker'],
        unlocked_skins: [...FREE_SKIN_IDS],
        skin_counts: starterCounts,
      })
      .select('*')
      .maybeSingle();
    if (iIns.error) {
      console.warn('[Streka Supabase] Failed to provision player_inventory row:', iIns.error);
      inventoryHydrated = false;
    }
    invRow = (iIns.data as Record<string, unknown> | null) ?? {
      strekas: initStrekas,
      unlocked_kits: ['assault', 'flanker'],
      unlocked_skins: [...FREE_SKIN_IDS],
      skin_counts: starterCounts,
    };
  } else if (!invRow) {
    // SELECT errored (e.g. RLS or transient network hiccup) — NEVER overwrite DB with starter inventory!
    invRow = {};
    inventoryHydrated = false;
  }

  const username = String(prof.username || fallbackUsername || 'Operator');
  const createdAt = String(prof.created_at || new Date().toISOString());
  const kitUsage = migrateKitUsage(statsRow.kit_usage as Record<string, unknown> | null);
  const favRaw = String(statsRow.favorite_kit || '');
  const favoriteKit: KitId = favRaw
    ? normalizeKitId(favRaw)
    : computeFavoriteKit(kitUsage, 'assault');

  const invStrekas = parseBalance(invRow.strekas);
  if (invStrekas !== null && profCoins !== null && invStrekas !== profCoins) {
    console.warn(
      `[Streka Supabase] Balance mismatch for ${username}: player_inventory.strekas=${invStrekas}, profiles.coins=${profCoins}. Using player_inventory.strekas.`,
    );
  }
  const coinsVal = invStrekas ?? profCoins ?? STARTING_STREKAS;
  if (import.meta.env.DEV) {
    console.info(
      `[Streka Supabase] Hydrated ${username}: strekas=${coinsVal} (inventory=${invStrekas ?? 'null'}, profile=${profCoins ?? 'null'})`,
    );
  }

  // Extract reserved progression metadata stored inside `player_inventory.skin_counts` JSONB without polluting skins
  const rawInvCounts = (invRow.skin_counts as Record<string, unknown> | null) ?? null;
  let cloudFreeCrates: number | undefined;
  let cloudDailyMissions: DailyMissionsState | undefined;
  let invAchProg: Record<string, number> = {};
  let invAchUnlocked: Record<string, string> = {};
  let cleanSkinCounts: Record<string, number> | undefined;
  if (rawInvCounts && typeof rawInvCounts === 'object') {
    cleanSkinCounts = {};
    for (const [k, v] of Object.entries(rawInvCounts)) {
      if (k === '__free_crates') {
        const n = Number(v);
        if (Number.isFinite(n) && n >= 0) cloudFreeCrates = Math.floor(n);
      } else if (k === '__daily_missions' && v && typeof v === 'object') {
        cloudDailyMissions = v as DailyMissionsState;
      } else if (k === '__achv_progress' && v && typeof v === 'object') {
        invAchProg = sanitizeAchievementProgress(v);
      } else if (k === '__achv_unlocked' && v && typeof v === 'object') {
        invAchUnlocked = sanitizeUnlockedAchievements(v);
      } else if (typeof v === 'number' && Number.isFinite(v)) {
        cleanSkinCounts[k] = v;
      }
    }
  }

  // Merge achievements from `player_achievements` table (when present) and fallback inventory metadata
  const achRow = (!achRes.error && achRes.data ? (achRes.data as Record<string, unknown>) : null);
  const mergedAchProg: Record<string, number> = { ...invAchProg };
  for (const [k, v] of Object.entries(sanitizeAchievementProgress(achRow?.progress))) {
    mergedAchProg[k] = Math.max(mergedAchProg[k] ?? 0, v);
  }
  const mergedAchUnlocked: Record<string, string> = {
    ...invAchUnlocked,
    ...sanitizeUnlockedAchievements(achRow?.unlocked),
  };

  profile.hydrateFromAccount({
    userId,
    username,
    createdAt,
    level: Number(prof.level ?? 1),
    xp: Number(prof.xp ?? 0),
    coins: Number(coinsVal),
    freeCrates: cloudFreeCrates,
    dailyMissions: cloudDailyMissions,
    inventoryHydrated,
    forceCloudOverride,
    equipped: (prof.equipped as Partial<SkinLoadout> | null) ?? DEFAULT_SKIN,
    selectedKit: String(prof.selected_kit || 'assault'),
    unlockedKits: Array.isArray(invRow.unlocked_kits) ? (invRow.unlocked_kits as string[]) : undefined,
    unlockedSkins: Array.isArray(invRow.unlocked_skins) ? (invRow.unlocked_skins as string[]) : undefined,
    skinCounts: cleanSkinCounts,
    playerListings: Array.isArray(invRow.player_listings) ? (invRow.player_listings as MarketListing[]) : [],
    marketHistory: Array.isArray(invRow.market_history) ? (invRow.market_history as MarketHistoryEntry[]) : [],
    stats: {
      matches: Number(statsRow.matches_played ?? 0),
      wins: Number(statsRow.wins ?? 0),
      kills: Number(statsRow.kills ?? 0),
      deaths: Number(statsRow.deaths ?? 0),
      headshots: Number(statsRow.headshots ?? 0),
      nukes: Number(statsRow.nukes_called ?? 0),
      timePlayedSec: Number(statsRow.time_played_seconds ?? 0),
      kitUsage,
      favoriteKit,
    },
    achievementProgress: mergedAchProg,
    unlockedAchievements: mergedAchUnlocked,
  });

  if (profile.needsCloudStatsReconcile) {
    profile.needsCloudStatsReconcile = false;
    void syncCareerStatsToCloud(profile);
  }

  return { userId, username, accessToken, createdAt };
}

export async function registerWithUsername(
  rawUsername: string,
  password: string,
  profile: Profile,
): Promise<AccountSummary> {
  const sb = getSupabase();
  if (!sb) throw new Error('Supabase is not configured. Add VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY to .env.');

  const username = rawUsername.trim();
  const uErr = validateUsername(username);
  if (uErr) throw new Error(uErr);
  if (password.length < 6) throw new Error('Password must be at least 6 characters.');

  // Check case-insensitive username availability before creating auth user
  const availRpc = await sb.rpc('is_username_available', { p_username: username });
  if (!availRpc.error && availRpc.data === false) {
    throw new Error('That username is already taken.');
  } else if (availRpc.error) {
    const existing = await sb
      .from('profiles')
      .select('id')
      .ilike('username', username)
      .limit(1);
    if (existing.data && existing.data.length > 0) {
      throw new Error('That username is already taken.');
    }
  }

  const email = usernameToEmail(username);
  const { data, error } = await sb.auth.signUp({
    email,
    password,
    options: {
      data: { username },
    },
  });

  if (error) {
    if (/already registered|already exists/i.test(error.message)) {
      throw new Error('That username is already registered. Try logging in instead.');
    }
    throw new Error(error.message);
  }

  if (!data.user) {
    throw new Error('Registration failed. Please try again.');
  }

  if (!data.session) {
    throw new Error(
      'Account created, but "Confirm email" is still ON in Supabase Auth settings. Disable "Confirm email" under Authentication -> Providers -> Email.',
    );
  }

  return loadAndHydrateAccount(sb, data.user.id, username, data.session.access_token, profile);
}

export async function loginWithUsername(
  rawUsername: string,
  password: string,
  profile: Profile,
): Promise<AccountSummary> {
  const sb = getSupabase();
  if (!sb) throw new Error('Supabase is not configured. Add VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY to .env.');

  const username = rawUsername.trim();
  if (!username || !password) throw new Error('Enter both username and password.');

  const email = usernameToEmail(username);
  const { data, error } = await sb.auth.signInWithPassword({ email, password });
  if (error || !data.user || !data.session) {
    throw new Error('Invalid username or password.');
  }

  const metaName = (data.user.user_metadata?.username as string | undefined) || username;
  return loadAndHydrateAccount(sb, data.user.id, metaName, data.session.access_token, profile);
}

export async function restoreAccountSession(
  profile: Profile,
  forceCloudOverride = false,
): Promise<AccountSummary | null> {
  const sb = getSupabase();
  if (!sb) return null;
  try {
    const { data } = await sb.auth.getSession();
    const session = data.session;
    if (!session?.user) return null;
    const metaName = (session.user.user_metadata?.username as string | undefined) || 'Operator';
    return await loadAndHydrateAccount(sb, session.user.id, metaName, session.access_token, profile, forceCloudOverride);
  } catch (err) {
    console.warn('[Streka Supabase] Session restore failed:', err);
    return null;
  }
}

export async function logoutAccount(): Promise<void> {
  const sb = getSupabase();
  if (!sb) return;
  await sb.auth.signOut();
}

// ---------------------------------------------------------------------------
// CLOUD SYNC (INVENTORY, STREKAS, COSMETICS & MATCH STATS)
// ---------------------------------------------------------------------------

let syncTimer = 0;
let syncChain: Promise<boolean> = Promise.resolve(true);

export function scheduleCloudProfileSync(profile: Profile): void {
  if (profile.isGuest || !profile.userId || !isSupabaseConfigured()) return;
  if (syncTimer) window.clearTimeout(syncTimer);
  syncTimer = window.setTimeout(() => {
    syncTimer = 0;
    void flushCloudProfileSync(profile);
  }, 380);
}

async function performCloudProfileSync(profile: Profile): Promise<boolean> {
  const sb = getSupabase();
  const uid = profile.userId;
  if (!sb || !uid || profile.isGuest) return false;

  // If initial inventory read failed transiently on login, recover & union-merge before writing
  // so newly unboxed skins (e.g. Trollface) are NEVER silently dropped!
  if (!profile.cloudInventoryHydrated) {
    const recovery = await sb.from('player_inventory').select('*').eq('user_id', uid).maybeSingle();
    if (!recovery.error && recovery.data) {
      const row = recovery.data as Record<string, unknown>;
      const cloudSkins = Array.isArray(row.unlocked_skins) ? (row.unlocked_skins as string[]) : [];
      const cloudCounts = (row.skin_counts as Record<string, number> | null) ?? {};
      const cloudKits = Array.isArray(row.unlocked_kits) ? (row.unlocked_kits as string[]) : [];
      profile.data.unlockedSkins = Array.from(new Set([...FREE_SKIN_IDS, ...cloudSkins, ...profile.data.unlockedSkins]));
      for (const [sid, cnt] of Object.entries(cloudCounts)) {
        profile.data.skinCounts[sid] = Math.max(profile.data.skinCounts[sid] ?? 0, Number(cnt) || 0);
      }
      for (const sid of profile.data.unlockedSkins) {
        if (!profile.data.skinCounts[sid] || profile.data.skinCounts[sid] < 1) profile.data.skinCounts[sid] = 1;
      }
      profile.data.unlockedKits = Array.from(
        new Set([
          ...KITS.filter((k) => k.price === 0).map((k) => k.id),
          ...cloudKits.map((k) => normalizeKitId(k)),
          ...profile.data.unlockedKits,
        ]),
      );
      profile.cloudInventoryHydrated = true;
    }
  }

  const d = profile.data;
  const serializedCounts: Record<string, unknown> = {
    ...d.skinCounts,
    __free_crates: d.freeCrates,
    __daily_missions: d.dailyMissions,
    __achv_progress: d.achievementProgress,
    __achv_unlocked: d.unlockedAchievements,
  };
  const invOp = sb.from('player_inventory').upsert(
    {
      user_id: uid,
      strekas: d.coins,
      unlocked_kits: d.unlockedKits,
      unlocked_skins: d.unlockedSkins,
      skin_counts: serializedCounts,
      player_listings: d.playerListings,
      market_history: d.marketHistory.slice(0, 40),
    },
    { onConflict: 'user_id' },
  );

  const achOp = achievementsTableUnavailable
    ? Promise.resolve({ error: null })
    : sb.from('player_achievements').upsert(
        {
          user_id: uid,
          progress: d.achievementProgress,
          unlocked: d.unlockedAchievements,
        },
        { onConflict: 'user_id' },
      );

  const [profRes, invRes, achUpsertRes] = await Promise.all([
    sb
      .from('profiles')
      .update({
        level: d.level,
        xp: d.xp,
        coins: d.coins,
        equipped: d.equipped,
        selected_kit: d.kit,
      })
      .eq('id', uid),
    invOp,
    achOp,
  ]);

  if (achUpsertRes.error && isMissingTableError(achUpsertRes.error)) {
    achievementsTableUnavailable = true;
  }

  let ok = true;
  if (profRes.error) {
    ok = false;
    console.error('[Streka Supabase] Failed to sync profiles:', profRes.error);
  }
  if (invRes.error) {
    ok = false;
    console.error('[Streka Supabase] Failed to sync player_inventory:', invRes.error);
  }
  return ok;
}

export function flushCloudProfileSync(profile: Profile): Promise<boolean> {
  if (syncTimer) {
    window.clearTimeout(syncTimer);
    syncTimer = 0;
  }
  const run = async (): Promise<boolean> => {
    const ok = await performCloudProfileSync(profile);
    if (!ok && !profile.isGuest && profile.userId) {
      await new Promise((res) => window.setTimeout(res, 1100));
      return performCloudProfileSync(profile);
    }
    return ok;
  };
  syncChain = syncChain.then(run, run);
  return syncChain;
}

/**
 * Persists the player's authoritative monotonic career stats (kills, deaths, headshots,
 * nukes, time played, matches, wins, kit usage) to Supabase for BOTH online and solo/bot matches,
 * including partial/early-leave flushes so progress is never dropped.
 */
export function syncCareerStatsToCloud(profile: Profile): Promise<boolean> {
  const run = async (): Promise<boolean> => {
    const sb = getSupabase();
    const uid = profile.userId;
    if (!sb || !uid || profile.isGuest) return false;

    const s = profile.data.stats;
    // Fetch current cloud stats first so we never regress monotonic counters across devices
    const curRes = await sb.from('player_stats').select('*').eq('user_id', uid).maybeSingle();
    const cur = (curRes.data as Record<string, unknown> | null) ?? {};

    const cloudUsage = migrateKitUsage(cur.kit_usage as Record<string, unknown> | null);
    const mergedUsage = migrateKitUsage(s.kitUsage as Record<string, unknown>);
    for (const k of KITS) {
      mergedUsage[k.id] = Math.max(mergedUsage[k.id] ?? 0, cloudUsage[k.id] ?? 0);
    }

    const mergedMatches = Math.max(s.matches, Number(cur.matches_played ?? 0) || 0);
    const mergedWins = Math.max(s.wins, Number(cur.wins ?? 0) || 0);
    const mergedKills = Math.max(s.kills, Number(cur.kills ?? 0) || 0);
    const mergedDeaths = Math.max(s.deaths, Number(cur.deaths ?? 0) || 0);
    const mergedHeadshots = Math.max(s.headshots, Number(cur.headshots ?? 0) || 0);
    const mergedNukes = Math.max(s.nukes, Number(cur.nukes_called ?? 0) || 0);
    const mergedTime = Math.max(s.timePlayedSec, Number(cur.time_played_seconds ?? 0) || 0);
    const favKit = computeFavoriteKit(mergedUsage, normalizeKitId(s.favoriteKit || profile.data.kit));

    // Keep local in sync if another tab/device had higher counters
    s.matches = mergedMatches;
    s.wins = mergedWins;
    s.kills = mergedKills;
    s.deaths = mergedDeaths;
    s.headshots = mergedHeadshots;
    s.nukes = mergedNukes;
    s.timePlayedSec = mergedTime;
    s.kitUsage = mergedUsage;
    s.favoriteKit = favKit;

    const [statsRes, profOk] = await Promise.all([
      sb.from('player_stats').upsert(
        {
          user_id: uid,
          matches_played: mergedMatches,
          wins: mergedWins,
          kills: mergedKills,
          deaths: mergedDeaths,
          headshots: mergedHeadshots,
          nukes_called: mergedNukes,
          time_played_seconds: mergedTime,
          kit_usage: mergedUsage,
          favorite_kit: favKit,
        },
        { onConflict: 'user_id' },
      ),
      performCloudProfileSync(profile),
    ]);

    if (statsRes.error) {
      console.error('[Streka Supabase] Failed to sync player_stats:', statsRes.error);
      return false;
    }
    return profOk;
  };

  syncChain = syncChain.then(run, run);
  return syncChain;
}

/** Backwards-compatible wrapper that persists career stats cleanly via `syncCareerStatsToCloud`. */
export async function persistOnlineMatchStats(
  profile: Profile,
  _payload: OnlineMatchStatsPayload,
): Promise<void> {
  await syncCareerStatsToCloud(profile);
}

// ---------------------------------------------------------------------------
// FRIENDS SYSTEM
// ---------------------------------------------------------------------------

export async function fetchFriendships(myUserId: string): Promise<FriendshipsBundle> {
  const sb = getSupabase();
  if (!sb || !myUserId) return { accepted: [], incoming: [], outgoing: [] };

  const { data: rows, error } = await sb
    .from('friendships')
    .select('id, requester_id, addressee_id, status, created_at')
    .or(`requester_id.eq.${myUserId},addressee_id.eq.${myUserId}`)
    .neq('status', 'declined')
    .order('created_at', { ascending: false });

  if (error || !rows || rows.length === 0) {
    return { accepted: [], incoming: [], outgoing: [] };
  }

  const otherIds = Array.from(
    new Set(
      rows.map((r) => (r.requester_id === myUserId ? (r.addressee_id as string) : (r.requester_id as string))),
    ),
  );

  const profMap = new Map<string, { username: string; level: number }>();
  if (otherIds.length > 0) {
    const { data: profs } = await sb.from('profiles').select('id, username, level').in('id', otherIds);
    for (const p of profs ?? []) {
      profMap.set(p.id as string, {
        username: String(p.username || 'Operator'),
        level: Number(p.level ?? 1),
      });
    }
  }

  const accepted: AcceptedFriend[] = [];
  const incoming: FriendRequestItem[] = [];
  const outgoing: FriendRequestItem[] = [];

  for (const r of rows) {
    const isRequester = r.requester_id === myUserId;
    const otherId = (isRequester ? r.addressee_id : r.requester_id) as string;
    const info = profMap.get(otherId) ?? { username: 'Operator', level: 1 };

    if (r.status === 'accepted') {
      accepted.push({
        friendshipId: r.id as string,
        userId: otherId,
        username: info.username,
        level: info.level,
        since: r.created_at as string,
      });
    } else if (r.status === 'pending') {
      if (isRequester) {
        outgoing.push({
          friendshipId: r.id as string,
          userId: otherId,
          username: info.username,
          level: info.level,
          createdAt: r.created_at as string,
        });
      } else {
        incoming.push({
          friendshipId: r.id as string,
          userId: otherId,
          username: info.username,
          level: info.level,
          createdAt: r.created_at as string,
        });
      }
    }
  }

  accepted.sort((a, b) => a.username.localeCompare(b.username));
  return { accepted, incoming, outgoing };
}

export async function searchPlayersByUsername(
  rawQuery: string,
  myUserId: string,
  currentFriends: FriendshipsBundle,
): Promise<SearchUserResult[]> {
  const sb = getSupabase();
  const q = rawQuery.trim();
  if (!sb || !myUserId || q.length < 2) return [];

  const { data, error } = await sb
    .from('profiles')
    .select('id, username, level')
    .neq('id', myUserId)
    .ilike('username', `%${q}%`)
    .order('level', { ascending: false })
    .limit(12);

  if (error || !data) return [];

  return data.map((row) => {
    const uid = row.id as string;
    const acc = currentFriends.accepted.find((f) => f.userId === uid);
    const inc = currentFriends.incoming.find((f) => f.userId === uid);
    const out = currentFriends.outgoing.find((f) => f.userId === uid);

    let relation: SearchUserResult['relation'] = 'none';
    let friendshipId: string | undefined;
    if (acc) {
      relation = 'friends';
      friendshipId = acc.friendshipId;
    } else if (inc) {
      relation = 'incoming';
      friendshipId = inc.friendshipId;
    } else if (out) {
      relation = 'outgoing';
      friendshipId = out.friendshipId;
    }

    return {
      userId: uid,
      username: String(row.username || 'Operator'),
      level: Number(row.level ?? 1),
      relation,
      friendshipId,
    };
  });
}

export async function sendFriendRequest(myUserId: string, targetUserId: string): Promise<void> {
  const sb = getSupabase();
  if (!sb) throw new Error('Supabase is not configured.');
  if (myUserId === targetUserId) throw new Error('Cannot add yourself.');

  // Check if a pair row already exists (e.g., declined or simultaneous incoming request)
  const { data: existing } = await sb
    .from('friendships')
    .select('id, requester_id, addressee_id, status')
    .or(
      `and(requester_id.eq.${myUserId},addressee_id.eq.${targetUserId}),and(requester_id.eq.${targetUserId},addressee_id.eq.${myUserId})`,
    )
    .maybeSingle();

  if (existing) {
    if (existing.status === 'accepted') return;
    if (existing.status === 'pending' && existing.addressee_id === myUserId) {
      // Mutual request -> auto-accept!
      const { error } = await sb.from('friendships').update({ status: 'accepted' }).eq('id', existing.id);
      if (error) throw new Error(error.message);
      return;
    }
    if (existing.status === 'declined') {
      await sb.from('friendships').delete().eq('id', existing.id);
    } else {
      return;
    }
  }

  const { error } = await sb.from('friendships').insert({
    requester_id: myUserId,
    addressee_id: targetUserId,
    status: 'pending',
  });
  if (error) throw new Error(error.message);
}

export async function respondToFriendRequest(friendshipId: string, accept: boolean): Promise<void> {
  const sb = getSupabase();
  if (!sb) throw new Error('Supabase is not configured.');
  if (accept) {
    const { error } = await sb.from('friendships').update({ status: 'accepted' }).eq('id', friendshipId);
    if (error) throw new Error(error.message);
  } else {
    // Delete declined request so either player can send a fresh request in the future
    const { error } = await sb.from('friendships').delete().eq('id', friendshipId);
    if (error) throw new Error(error.message);
  }
}

export async function removeFriendship(friendshipId: string): Promise<void> {
  const sb = getSupabase();
  if (!sb) return;
  await sb.from('friendships').delete().eq('id', friendshipId);
}

// ---------------------------------------------------------------------------
// PUBLIC PLAYER PROFILE LOOKUP (CACHED FOR CLICKABLE PROFILES)
// ---------------------------------------------------------------------------

export interface PublicPlayerProfile {
  userId: string;
  username: string;
  level: number;
  xp: number;
  equipped: SkinLoadout;
  selectedKit: KitId;
  createdAt: string;
  stats: {
    matches: number;
    wins: number;
    kills: number;
    deaths: number;
    headshots: number;
    nukes: number;
    timePlayedSec: number;
    favoriteKit: KitId;
  } | null;
  achievements?: {
    progress: Record<string, number>;
    unlocked: Record<string, string>;
  } | null;
}

const PUBLIC_PROFILE_TTL_MS = 45_000;
const publicProfileCache = new Map<string, { at: number; data: PublicPlayerProfile | null }>();

export async function fetchPublicPlayerProfile(opts: {
  userId?: string;
  username?: string;
}): Promise<PublicPlayerProfile | null> {
  const sb = getSupabase();
  if (!sb) return null;

  const uid = opts.userId?.trim() || '';
  const uname = opts.username?.trim() || '';
  if (!uid && !uname) return null;

  const cacheKey = uid ? `id:${uid}` : `name:${uname.toLowerCase()}`;
  const now = Date.now();
  const cached = publicProfileCache.get(cacheKey);
  if (cached && now - cached.at < PUBLIC_PROFILE_TTL_MS) {
    return cached.data;
  }

  let profQuery = sb
    .from('profiles')
    .select('id, username, level, xp, equipped, selected_kit, created_at');
  profQuery = uid ? profQuery.eq('id', uid) : profQuery.eq('username_lower', uname.toLowerCase());

  const { data: profRow, error: profErr } = await profQuery.maybeSingle();
  if (profErr || !profRow) {
    publicProfileCache.set(cacheKey, { at: now, data: null });
    return null;
  }

  const resolvedId = String(profRow.id);
  const [{ data: statsRow }, achPubRes] = await Promise.all([
    sb
      .from('player_stats')
      .select('matches_played, wins, kills, deaths, headshots, nukes_called, time_played_seconds, favorite_kit')
      .eq('user_id', resolvedId)
      .maybeSingle(),
    achievementsTableUnavailable
      ? Promise.resolve({ data: null, error: null })
      : sb.from('player_achievements').select('progress, unlocked').eq('user_id', resolvedId).maybeSingle(),
  ]);
  if (achPubRes.error && isMissingTableError(achPubRes.error)) {
    achievementsTableUnavailable = true;
  }
  const achPubRow = !achPubRes.error && achPubRes.data ? (achPubRes.data as Record<string, unknown>) : null;

  const eqRaw = (profRow.equipped ?? {}) as Partial<SkinLoadout>;
  const equipped: SkinLoadout = {
    color: typeof eqRaw.color === 'string' ? eqRaw.color : DEFAULT_SKIN.color,
    head: (eqRaw.head as SkinLoadout['head']) ?? DEFAULT_SKIN.head,
    visor: (eqRaw.visor as SkinLoadout['visor']) ?? DEFAULT_SKIN.visor,
    weapon: typeof eqRaw.weapon === 'string' ? eqRaw.weapon : DEFAULT_SKIN.weapon,
    backGear: (eqRaw.backGear as SkinLoadout['backGear']) ?? 'none',
  };
  const selectedKit = normalizeKitId(profRow.selected_kit);

  const result: PublicPlayerProfile = {
    userId: resolvedId,
    username: String(profRow.username || uname || 'Operator'),
    level: Math.max(1, Number(profRow.level ?? 1) || 1),
    xp: Math.max(0, Number(profRow.xp ?? 0) || 0),
    equipped,
    selectedKit,
    createdAt: String(profRow.created_at || ''),
    stats: statsRow
      ? {
          matches: Math.max(0, Number(statsRow.matches_played ?? 0) || 0),
          wins: Math.max(0, Number(statsRow.wins ?? 0) || 0),
          kills: Math.max(0, Number(statsRow.kills ?? 0) || 0),
          deaths: Math.max(0, Number(statsRow.deaths ?? 0) || 0),
          headshots: Math.max(0, Number(statsRow.headshots ?? 0) || 0),
          nukes: Math.max(0, Number(statsRow.nukes_called ?? 0) || 0),
          timePlayedSec: Math.max(0, Number(statsRow.time_played_seconds ?? 0) || 0),
          favoriteKit: normalizeKitId(statsRow.favorite_kit || selectedKit),
        }
      : null,
    achievements: achPubRow
      ? {
          progress: sanitizeAchievementProgress(achPubRow.progress),
          unlocked: sanitizeUnlockedAchievements(achPubRow.unlocked),
        }
      : null,
  };

  publicProfileCache.set(`id:${resolvedId}`, { at: now, data: result });
  publicProfileCache.set(`name:${result.username.toLowerCase()}`, { at: now, data: result });
  return result;
}

// ---------------------------------------------------------------------------
// 1-ON-1 PRIVATE MESSAGES (DM)
// ---------------------------------------------------------------------------

function mapMessageRow(row: Record<string, unknown>): DirectMessage {
  return {
    id: String(row.id),
    senderId: String(row.sender_id),
    receiverId: String(row.receiver_id),
    body: String(row.body || ''),
    readAt: row.read_at ? String(row.read_at) : null,
    createdAt: String(row.created_at || new Date().toISOString()),
  };
}

export async function fetchDirectMessages(
  myUserId: string,
  friendUserId: string,
  limit = 80,
): Promise<DirectMessage[]> {
  const sb = getSupabase();
  if (!sb || !myUserId || !friendUserId) return [];

  const { data, error } = await sb
    .from('private_messages')
    .select('id, sender_id, receiver_id, body, read_at, created_at')
    .or(
      `and(sender_id.eq.${myUserId},receiver_id.eq.${friendUserId}),and(sender_id.eq.${friendUserId},receiver_id.eq.${myUserId})`,
    )
    .order('created_at', { ascending: false })
    .limit(limit);

  if (error || !data) return [];
  return (data as Record<string, unknown>[]).map(mapMessageRow).reverse();
}

export async function fetchUnreadCounts(myUserId: string): Promise<Record<string, number>> {
  const sb = getSupabase();
  if (!sb || !myUserId) return {};

  const { data, error } = await sb
    .from('private_messages')
    .select('sender_id')
    .eq('receiver_id', myUserId)
    .is('read_at', null);

  if (error || !data) return {};
  const counts: Record<string, number> = {};
  for (const r of data) {
    const sid = String(r.sender_id);
    counts[sid] = (counts[sid] ?? 0) + 1;
  }
  return counts;
}

export async function sendDirectMessage(
  myUserId: string,
  friendUserId: string,
  rawBody: string,
): Promise<DirectMessage> {
  const sb = getSupabase();
  if (!sb) throw new Error('Supabase is not configured.');
  const body = rawBody.trim().slice(0, 500);
  if (!body) throw new Error('Message cannot be empty.');

  const { data, error } = await sb
    .from('private_messages')
    .insert({
      sender_id: myUserId,
      receiver_id: friendUserId,
      body,
    })
    .select('id, sender_id, receiver_id, body, read_at, created_at')
    .single();

  if (error || !data) {
    throw new Error(error?.message || 'Failed to send private message.');
  }
  return mapMessageRow(data as Record<string, unknown>);
}

export async function markThreadRead(myUserId: string, friendUserId: string): Promise<void> {
  const sb = getSupabase();
  if (!sb || !myUserId || !friendUserId) return;
  await sb
    .from('private_messages')
    .update({ read_at: new Date().toISOString() })
    .eq('receiver_id', myUserId)
    .eq('sender_id', friendUserId)
    .is('read_at', null);
}

// ---------------------------------------------------------------------------
// SUPABASE REALTIME SUBSCRIPTION (Backup alongside Socket.io live delivery)
// ---------------------------------------------------------------------------

export function subscribeSocialRealtime(
  myUserId: string,
  callbacks: {
    onIncomingMessage: (msg: DirectMessage) => void;
    onFriendshipsChanged: () => void;
  },
): () => void {
  const sb = getSupabase();
  if (!sb || !myUserId) return () => {};

  const channel: RealtimeChannel = sb
    .channel(`streka-social-${myUserId}`)
    .on(
      'postgres_changes',
      {
        event: 'INSERT',
        schema: 'public',
        table: 'private_messages',
        filter: `receiver_id=eq.${myUserId}`,
      },
      (payload) => {
        if (payload.new) {
          callbacks.onIncomingMessage(mapMessageRow(payload.new as Record<string, unknown>));
        }
      },
    )
    .on(
      'postgres_changes',
      {
        event: '*',
        schema: 'public',
        table: 'friendships',
        filter: `addressee_id=eq.${myUserId}`,
      },
      () => callbacks.onFriendshipsChanged(),
    )
    .on(
      'postgres_changes',
      {
        event: '*',
        schema: 'public',
        table: 'friendships',
        filter: `requester_id=eq.${myUserId}`,
      },
      () => callbacks.onFriendshipsChanged(),
    )
    .subscribe();

  return () => {
    void sb.removeChannel(channel);
  };
}
