import { KITS } from '../data/kits';
import { SKIN_ITEMS } from '../data/skins';
import { SERVER_URL } from '../network/NetworkClient';
import { getSupabase, type AccountSummary } from './supabase';

export const ADMIN_USERNAME = 'Paulo42006';

/**
 * UI-gate helper only — real security is enforced by Supabase RLS / SECURITY DEFINER RPCs
 * (`auth.uid() = '<MY_PAULO42006_UUID>'`) and Render JWT verification (`process.env.ADMIN_USER_ID`).
 */
export function isAdminAccount(account: AccountSummary | null | undefined, isGuest: boolean): boolean {
  if (!account || isGuest) return false;
  return account.username.trim().toLowerCase() === ADMIN_USERNAME.toLowerCase();
}

function escapeNameHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** Renders a player's name with the verified rainbow gradient + purple ADMIN badge when `isAdmin` is true. */
export function renderStyledNameHtml(name: string, isAdmin?: boolean, badgeBefore = true): string {
  const safe = escapeNameHtml(name);
  if (!isAdmin) return safe;
  const badge = `<span class="admin-purple-badge">ADMIN</span>`;
  const rainbow = `<span class="admin-rainbow-name">${safe}</span>`;
  return badgeBefore ? `${badge} ${rainbow}` : `${rainbow} ${badge}`;
}

export interface LiveRoomChatEntry {
  level: number;
  author: string;
  text: string;
  system?: boolean;
  isAdmin?: boolean;
  color?: string;
  at?: number;
}

export interface LiveRoomPlayerStat {
  socketId: string;
  userId: string | null;
  callsign: string;
  isGuest: boolean;
  isAdmin?: boolean;
  level: number;
  ping: number;
  kit: string;
  kills: number;
  hp: number | null;
  isHost: boolean;
  ready?: boolean;
  spectator: boolean;
  ghost?: boolean;
  ip?: string;
  country?: string;
  countryCode?: string;
  city?: string;
}

export interface LiveRoomStat {
  code: string;
  name?: string;
  isPublic?: boolean;
  mode: string;
  map: string;
  duration: number;
  inMatch: boolean;
  isHiddenSolo?: boolean;
  fillBots: boolean;
  players: LiveRoomPlayerStat[];
  chatLog?: LiveRoomChatEntry[];
}

export interface ConnectedClientStat {
  socketId: string;
  userId: string | null;
  callsign: string;
  isGuest: boolean;
  isAdmin: boolean;
  source: 'itch' | 'web';
  connectedAt: string;
  ping: number;
  status: 'IN_ROOM' | 'LOBBY';
  roomCode: string | null;
  isHiddenSolo?: boolean;
  ip?: string;
  country?: string;
  countryCode?: string;
  city?: string;
}

export interface LiveServerStats {
  onlinePlayers: number;
  onlineNonAdmin?: number;
  activeRooms: number;
  connectedClients?: ConnectedClientStat[];
  rooms: LiveRoomStat[];
  idlePlayers?: { socketId: string; userId: string; callsign: string }[];
}

export interface SessionRow {
  id: string;
  userId: string | null;
  callsign: string;
  isGuest: boolean;
  source: 'itch' | 'web';
  mode: string;
  map: string;
  kit: string;
  startedAt: string;
  lastSeenAt: string;
  durationSeconds: number;
  ip?: string;
  country?: string;
  countryCode?: string;
  city?: string;
}

export interface AnalyticsSummary {
  sessionsToday: number;
  totalSampled: number;
  guestCount: number;
  accountCount: number;
  itchCount: number;
  webCount: number;
  avgPlaytimeSec: number;
  topMaps: { key: string; count: number }[];
  topModes: { key: string; count: number }[];
  topKits: { key: string; count: number }[];
  recentSessions: SessionRow[];
}

export interface AdminPlayerRecord {
  userId: string;
  username: string;
  level: number;
  xp: number;
  strekas: number;
  unlockedSkins: string[];
  unlockedKits: string[];
  kills: number;
  deaths: number;
  wins: number;
  matchesPlayed: number;
  lastSeen: string | null;
  banned: boolean;
  banReason: string;
  createdAt: string;
  ip?: string;
  country?: string;
  countryCode?: string;
  city?: string;
}

export interface AdminNetInfo {
  found: boolean;
  online: boolean;
  ip: string;
  country: string;
  countryCode: string;
  city: string;
  lastSeenAt: string | null;
}

function rankCounts(items: string[], max = 4): { key: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const raw of items) {
    const k = raw.trim();
    if (!k) continue;
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([key, count]) => ({ key, count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, max);
}

export async function fetchLiveServerStats(accessToken: string): Promise<LiveServerStats> {
  const resp = await fetch(`${SERVER_URL.replace(/\/+$/, '')}/admin/stats`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!resp.ok) {
    const body = (await resp.json().catch(() => ({}))) as { error?: string };
    throw new Error(body.error || `Server returned HTTP ${resp.status}`);
  }
  return (await resp.json()) as LiveServerStats;
}

export async function fetchAdminAnalytics(): Promise<AnalyticsSummary> {
  const sb = getSupabase();
  if (!sb) throw new Error('Supabase is not configured.');

  const [sessRes, netRes] = await Promise.all([
    sb
      .from('player_sessions')
      .select('id, user_id, callsign, is_guest, source, mode, map, kit, started_at, last_seen_at, duration_seconds')
      .order('started_at', { ascending: false })
      .limit(400),
    sb
      .from('player_network_info')
      .select('user_id, callsign, is_guest, last_ip, last_country, last_country_code, last_city, last_seen_at')
      .order('last_seen_at', { ascending: false })
      .limit(400),
  ]);

  if (sessRes.error) throw new Error(sessRes.error.message);

  // Build admin-only lookup maps from player_network_info (gracefully empty if migration not yet run)
  const netByUser = new Map<string, { ip: string; country: string; countryCode: string; city: string }>();
  const netByCallsign = new Map<string, { ip: string; country: string; countryCode: string; city: string }>();
  if (!netRes.error && Array.isArray(netRes.data)) {
    for (const nr of netRes.data as Record<string, unknown>[]) {
      const entry = {
        ip: String(nr.last_ip || ''),
        country: String(nr.last_country || ''),
        countryCode: String(nr.last_country_code || ''),
        city: String(nr.last_city || ''),
      };
      if (nr.user_id && !netByUser.has(String(nr.user_id))) {
        netByUser.set(String(nr.user_id), entry);
      }
      const cs = String(nr.callsign || '').trim().toLowerCase();
      if (cs && !netByCallsign.has(cs)) {
        netByCallsign.set(cs, entry);
      }
    }
  }

  const rows: SessionRow[] = ((sessRes.data ?? []) as Record<string, unknown>[]).map((r) => {
    const uid = r.user_id ? String(r.user_id) : null;
    const callsign = String(r.callsign || 'Guest');
    const net = (uid ? netByUser.get(uid) : undefined) ?? netByCallsign.get(callsign.trim().toLowerCase());
    return {
      id: String(r.id),
      userId: uid,
      callsign,
      isGuest: Boolean(r.is_guest),
      source: r.source === 'itch' ? 'itch' : 'web',
      mode: String(r.mode || ''),
      map: String(r.map || ''),
      kit: String(r.kit || ''),
      startedAt: String(r.started_at || ''),
      lastSeenAt: String(r.last_seen_at || ''),
      durationSeconds: Math.max(0, Number(r.duration_seconds ?? 0)),
      ip: net?.ip || '',
      country: net?.country || '',
      countryCode: net?.countryCode || '',
      city: net?.city || '',
    };
  });

  const startOfToday = new Date();
  startOfToday.setHours(0, 0, 0, 0);
  const todayMs = startOfToday.getTime();

  let sessionsToday = 0;
  let guestCount = 0;
  let accountCount = 0;
  let itchCount = 0;
  let webCount = 0;
  let totalDur = 0;

  for (const r of rows) {
    const t = Date.parse(r.startedAt);
    if (!Number.isNaN(t) && t >= todayMs) sessionsToday++;
    if (r.isGuest) guestCount++;
    else accountCount++;
    if (r.source === 'itch') itchCount++;
    else webCount++;
    totalDur += r.durationSeconds;
  }

  return {
    sessionsToday,
    totalSampled: rows.length,
    guestCount,
    accountCount,
    itchCount,
    webCount,
    avgPlaytimeSec: rows.length > 0 ? Math.round(totalDur / rows.length) : 0,
    topMaps: rankCounts(rows.map((r) => r.map)),
    topModes: rankCounts(rows.map((r) => r.mode)),
    topKits: rankCounts(rows.map((r) => r.kit)),
    recentSessions: rows.slice(0, 30),
  };
}

export async function adminListPlayers(search: string): Promise<AdminPlayerRecord[]> {
  const sb = getSupabase();
  if (!sb) throw new Error('Supabase is not configured.');
  const { data, error } = await sb.rpc('admin_list_players', { search: search.trim() });
  if (error) throw new Error(error.message);

  return ((data ?? []) as Record<string, unknown>[]).map((r) => ({
    userId: String(r.user_id),
    username: String(r.username || 'Operator'),
    level: Number(r.level ?? 1),
    xp: Number(r.xp ?? 0),
    strekas: Number(r.strekas ?? 0),
    unlockedSkins: Array.isArray(r.unlocked_skins) ? (r.unlocked_skins as string[]) : [],
    unlockedKits: Array.isArray(r.unlocked_kits) ? (r.unlocked_kits as string[]) : [],
    kills: Number(r.kills ?? 0),
    deaths: Number(r.deaths ?? 0),
    wins: Number(r.wins ?? 0),
    matchesPlayed: Number(r.matches_played ?? 0),
    lastSeen: r.last_seen ? String(r.last_seen) : null,
    banned: Boolean(r.banned),
    banReason: String(r.ban_reason || ''),
    createdAt: String(r.created_at || ''),
    ip: String(r.last_ip || ''),
    country: String(r.last_country || ''),
    countryCode: String(r.last_country_code || ''),
    city: String(r.last_city || ''),
  }));
}

/**
 * Admin-only lookup of a player's latest IP/country/city (works for both accounts and guests).
 * Checks live streka-server first (protected by verifyAdminToken), falling back to admin-only Supabase RPC.
 */
export async function fetchAdminPlayerNetInfo(
  accessToken: string,
  target: { userId?: string; callsign?: string },
): Promise<AdminNetInfo> {
  const empty: AdminNetInfo = {
    found: false,
    online: false,
    ip: '',
    country: '',
    countryCode: '',
    city: '',
    lastSeenAt: null,
  };
  if (!accessToken) return empty;

  // 1. Query streka-server admin endpoint (live socket -> in-memory history -> Supabase RPC)
  try {
    const qs = new URLSearchParams();
    if (target.userId) qs.set('userId', target.userId);
    if (target.callsign) qs.set('callsign', target.callsign);
    const resp = await fetch(`${SERVER_URL.replace(/\/+$/, '')}/admin/net-info?${qs.toString()}`, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (resp.ok) {
      const data = (await resp.json()) as Partial<AdminNetInfo>;
      if (data?.found) {
        return {
          found: true,
          online: Boolean(data.online),
          ip: String(data.ip || ''),
          country: String(data.country || ''),
          countryCode: String(data.countryCode || ''),
          city: String(data.city || ''),
          lastSeenAt: data.lastSeenAt ? String(data.lastSeenAt) : null,
        };
      }
    }
  } catch {
    /* fall through to direct Supabase RPC */
  }

  // 2. Fallback: direct admin-only Supabase SECURITY DEFINER RPC
  const sb = getSupabase();
  if (!sb) return empty;
  try {
    const { data, error } = await sb.rpc('admin_get_network_info', {
      p_user_id: target.userId || null,
      p_callsign: target.callsign || null,
    });
    if (!error && Array.isArray(data) && data.length > 0) {
      const row = data[0] as Record<string, unknown>;
      return {
        found: true,
        online: false,
        ip: String(row.last_ip || ''),
        country: String(row.last_country || ''),
        countryCode: String(row.last_country_code || ''),
        city: String(row.last_city || ''),
        lastSeenAt: row.last_seen_at ? String(row.last_seen_at) : null,
      };
    }
  } catch {
    /* ignore */
  }
  return empty;
}

export async function adminGiveCurrency(targetUserId: string, amount: number): Promise<number> {
  const sb = getSupabase();
  if (!sb) throw new Error('Supabase is not configured.');
  const { data, error } = await sb.rpc('admin_give_currency', {
    target_user_id: targetUserId,
    amount: Math.round(amount),
  });
  if (error) throw new Error(error.message);
  return Number(data ?? 0);
}

export async function adminUnlockSkin(targetUserId: string, skinId: string, unlockAll: boolean): Promise<number> {
  const sb = getSupabase();
  if (!sb) throw new Error('Supabase is not configured.');
  const catalog = unlockAll ? SKIN_ITEMS.map((s) => s.id) : null;
  const { data, error } = await sb.rpc('admin_unlock_skin', {
    target_user_id: targetUserId,
    skin_id: skinId,
    unlock_all: unlockAll,
    catalog,
  });
  if (error) throw new Error(error.message);
  return Number(data ?? 0);
}

export async function adminUnlockKit(targetUserId: string, kitId: string, unlockAll: boolean): Promise<number> {
  const sb = getSupabase();
  if (!sb) throw new Error('Supabase is not configured.');
  const catalog = unlockAll ? KITS.map((k) => k.id) : null;
  const { data, error } = await sb.rpc('admin_unlock_kit', {
    target_user_id: targetUserId,
    kit_id: kitId,
    unlock_all: unlockAll,
    catalog,
  });
  if (error) throw new Error(error.message);
  return Number(data ?? 0);
}

export async function adminSetSkins(targetUserId: string, skinIds: string[]): Promise<string[]> {
  const sb = getSupabase();
  if (!sb) throw new Error('Supabase is not configured.');
  const { data, error } = await sb.rpc('admin_set_skins', {
    target_user_id: targetUserId,
    skin_ids: skinIds,
  });
  if (error) throw new Error(error.message);
  return Array.isArray(data) ? (data as string[]) : skinIds;
}

export async function adminSetKits(targetUserId: string, kitIds: string[]): Promise<string[]> {
  const sb = getSupabase();
  if (!sb) throw new Error('Supabase is not configured.');
  const { data, error } = await sb.rpc('admin_set_kits', {
    target_user_id: targetUserId,
    kit_ids: kitIds,
  });
  if (error) throw new Error(error.message);
  return Array.isArray(data) ? (data as string[]) : kitIds;
}

export async function adminUpdateStats(
  targetUserId: string,
  patch: { level?: number | null; xp?: number | null; kills?: number | null; wins?: number | null },
): Promise<void> {
  const sb = getSupabase();
  if (!sb) throw new Error('Supabase is not configured.');
  const { error } = await sb.rpc('admin_update_stats', {
    target_user_id: targetUserId,
    level: patch.level ?? null,
    xp: patch.xp ?? null,
    kills: patch.kills ?? null,
    wins: patch.wins ?? null,
  });
  if (error) throw new Error(error.message);
}

export async function adminSetBan(targetUserId: string, banned: boolean, reason: string): Promise<boolean> {
  const sb = getSupabase();
  if (!sb) throw new Error('Supabase is not configured.');
  const { data, error } = await sb.rpc('admin_set_ban', {
    target_user_id: targetUserId,
    banned,
    reason: reason.trim(),
  });
  if (error) throw new Error(error.message);
  return Boolean(data);
}
