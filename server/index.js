import cors from 'cors';
import express from 'express';
import { createServer } from 'node:http';
import { Server } from 'socket.io';
import { registerBunkerRoutes } from './bunkerRoutes.js';
import { registerInboxRoutes } from './inboxRoutes.js';

const PORT = Number(process.env.PORT) || 3001;
const CLIENT_ORIGIN = process.env.CLIENT_ORIGIN || '*';
const SUPABASE_URL = (process.env.SUPABASE_URL || '').trim().replace(/\/+$/, '');
const SUPABASE_SERVICE_ROLE_KEY = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
const SUPABASE_KEY = (SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_ANON_KEY || '').trim();
/** Supabase auth UUID of the single admin account (Paulo42006). Admin features fail closed when unset. */
const ADMIN_USER_ID = (process.env.ADMIN_USER_ID || '').trim().toLowerCase();
/** Optional TURN server config (e.g. Cloudflare Realtime TURN); never hardcode credentials. */
const TURN_URLS = (process.env.TURN_URLS || '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);
const TURN_USERNAME = (process.env.TURN_USERNAME || '').trim();
const TURN_CREDENTIAL = (process.env.TURN_CREDENTIAL || '').trim();
const MAX_ROOM_PLAYERS = 8;
/** Fixed 2-minute round duration (120 seconds) across all rooms and matches. */
const FIXED_ROUND_DURATION = 120;
const VALID_MODES = new Set(['tdm', 'ffa', 'lms', 'ctf', 'gungame', 'mirror']);
function sanitizeMode(raw) {
  const m = String(raw || 'tdm').toLowerCase();
  return VALID_MODES.has(m) ? m : 'tdm';
}
/** Server-side cap on relayed world_state broadcasts (~30 Hz = 33 ms min interval) to prevent Render congestion. */
const MIN_SNAPSHOT_RELAY_MS = 33;
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
let nextJoinOrder = 1;

const app = express();
app.use(cors({ origin: CLIENT_ORIGIN === '*' ? true : CLIENT_ORIGIN.split(',').map((s) => s.trim()) }));
app.use(express.json({ limit: '64kb' }));

app.get('/health', (_req, res) => {
  res.json({
    ok: true,
    service: 'streka-server',
    rooms: rooms.size,
    onlineUsers: userSockets.size,
    uptimeSec: Math.round(process.uptime()),
  });
});

// ----------------------------------------------------------------------------
// Admin auth: every admin HTTP route + socket event re-verifies the caller's Supabase JWT
// against ADMIN_USER_ID (results cached briefly per token, never beyond the JWT's own expiry).
// ----------------------------------------------------------------------------
/** @type {Map<string, { ok: boolean; until: number }>} */
const adminTokenCache = new Map();

function jwtExpMs(token) {
  try {
    const part = token.split('.')[1];
    if (!part) return 0;
    const json = JSON.parse(Buffer.from(part.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'));
    return typeof json.exp === 'number' ? json.exp * 1000 : 0;
  } catch {
    return 0;
  }
}

async function verifyAdminToken(token) {
  if (!ADMIN_USER_ID || !SUPABASE_URL || !SUPABASE_KEY) return false;
  if (typeof token !== 'string' || token.length < 20 || token.length > 4096) return false;
  const now = Date.now();
  const cached = adminTokenCache.get(token);
  if (cached && cached.until > now) return cached.ok;

  let ok = false;
  try {
    const resp = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
      headers: { Authorization: `Bearer ${token}`, apikey: SUPABASE_KEY },
    });
    if (resp.ok) {
      const user = await resp.json();
      ok = Boolean(user && String(user.id).toLowerCase() === ADMIN_USER_ID);
    }
  } catch {
    ok = false;
  }

  let until = now + (ok ? 60_000 : 10_000);
  const exp = jwtExpMs(token);
  if (exp) until = Math.min(until, exp);
  if (adminTokenCache.size > 200) adminTokenCache.clear();
  adminTokenCache.set(token, { ok, until });
  return ok;
}

function detectSocketSource(socket) {
  const raw = `${socket.handshake?.headers?.origin || ''} ${socket.handshake?.headers?.referer || ''}`.toLowerCase();
  if (raw.includes('itch.zone') || raw.includes('itch.io') || raw.includes('hwcdn.net')) return 'itch';
  return 'web';
}

function isSocketAdmin(socketId) {
  if (!ADMIN_USER_ID) return false;
  const ident = socketIdentity.get(socketId);
  return Boolean(ident && String(ident.userId).toLowerCase() === ADMIN_USER_ID);
}

function pushRoomChat(room, msg) {
  if (!room.chatLog) room.chatLog = [];
  const entry = {
    level: Math.max(0, Number(msg.level) || 0),
    author: String(msg.author || 'SYSTEM').slice(0, 20),
    text: String(msg.text || '').slice(0, 140),
    system: Boolean(msg.system),
    isAdmin: Boolean(msg.isAdmin),
    color: msg.color || undefined,
    at: Date.now(),
  };
  room.chatLog.push(entry);
  if (room.chatLog.length > 30) room.chatLog.shift();
  io.to(room.code).emit('chat_message', entry);
  return entry;
}

function buildAdminStats() {
  const roomList = [...rooms.values()].map((r) => ({
    code: r.code,
    name: r.name || `${r.code}`,
    isPublic: Boolean(r.isPublic),
    mode: r.mode,
    map: r.map,
    duration: FIXED_ROUND_DURATION,
    inMatch: r.inMatch,
    isHiddenSolo: Boolean(r.isHiddenSolo),
    fillBots: r.fillBots,
    chatLog: (r.chatLog || []).slice(-20),
    players: r.members.map((m) => {
      const ident = socketIdentity.get(m.socketId);
      const meta = clientMeta.get(m.socketId);
      return {
        socketId: m.socketId,
        userId: ident?.userId ?? null,
        guestId: !ident ? (meta?.guestId || null) : null,
        callsign: m.name,
        isGuest: !ident,
        isAdmin: isSocketAdmin(m.socketId),
        level: m.level,
        ping: m.ping || meta?.ping || 0,
        kit: m.kit,
        kills: m.kills ?? 0,
        hp: typeof m.hp === 'number' ? m.hp : null,
        isHost: m.socketId === r.hostId,
        ready: Boolean(m.ready),
        spectator: Boolean(m.spectator),
        ghost: Boolean(m.ghost),
        // Admin-only transient network metadata (never exposed outside verifyAdminToken)
        ip: meta?.ip || '',
        country: meta?.country || '',
        countryCode: meta?.countryCode || '',
        city: meta?.city || '',
      };
    }),
  }));

  const connectedClients = [];
  for (const sock of io.sockets.sockets.values()) {
    const meta = clientMeta.get(sock.id);
    const ident = socketIdentity.get(sock.id);
    const rawCode = sock.data.roomCode || null;
    const room = rawCode ? rooms.get(rawCode) : null;
    const member = room ? room.members.find((m) => m.socketId === sock.id) : null;
    const userId = ident?.userId ?? null;
    const isGuest = !ident;
    const isAdmin = isSocketAdmin(sock.id);
    const callsign =
      member?.name ||
      ident?.username ||
      (meta?.callsign ? meta.callsign : isGuest ? 'Guest' : 'Operator');

    connectedClients.push({
      socketId: sock.id,
      userId,
      guestId: isGuest ? (meta?.guestId || null) : null,
      callsign,
      isGuest,
      isAdmin,
      source: meta?.source === 'itch' ? 'itch' : 'web',
      connectedAt: new Date(meta?.connectedAt || Date.now()).toISOString(),
      ping: member?.ping || meta?.ping || 0,
      status: room ? 'IN_ROOM' : 'LOBBY',
      roomCode: room ? room.code : null,
      isHiddenSolo: Boolean(room?.isHiddenSolo),
      // Admin-only transient network metadata (never broadcast to non-admin sockets or persisted)
      ip: meta?.ip || '',
      country: meta?.country || '',
      countryCode: meta?.countryCode || '',
      city: meta?.city || '',
    });
  }

  // Sort real non-admin players first (IN_ROOM -> LOBBY -> oldest connected), admin rows last
  connectedClients.sort((a, b) => {
    if (a.isAdmin !== b.isAdmin) return a.isAdmin ? 1 : -1;
    if (a.status !== b.status) return a.status === 'IN_ROOM' ? -1 : 1;
    return a.connectedAt.localeCompare(b.connectedAt);
  });

  const onlinePlayers = connectedClients.length;
  const onlineNonAdmin = connectedClients.filter((c) => !c.isAdmin).length;

  return {
    onlinePlayers,
    onlineNonAdmin,
    activeRooms: rooms.size,
    connectedClients,
    rooms: roomList,
  };
}

app.get('/admin/stats', async (req, res) => {
  const auth = String(req.headers.authorization || '');
  const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
  if (!(await verifyAdminToken(token))) {
    res.status(403).json({ error: 'Forbidden' });
    return;
  }
  res.set('Cache-Control', 'no-store');
  res.json(buildAdminStats());
});

// Universal lightweight telemetry ping (accounts + persistent guests) triggered immediately on app load/entry.
// Captures real client IP server-side, resolves geo headers + cached async geo-IP fallback, and never stalls.
app.post('/api/telemetry/ping', async (req, res) => {
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const ip = extractIpFromHeaders(req.headers, req.socket?.remoteAddress || req.ip || '');
  const headerGeo = extractProxyGeo(req.headers);

  const auth = String(req.headers.authorization || '');
  const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';

  let rawUserId = sanitizeTelemetryId(body.userId);
  const rawGuestId = sanitizeTelemetryId(body.guestId || (body.isGuest ? body.id : ''));
  let isGuest = Boolean(body.isGuest) || !rawUserId;

  // Prevent userId spoofing when Supabase auth is configured; fall back cleanly to guestId if unverified
  if (rawUserId && !isGuest) {
    const valid = await verifyUserTokenForTelemetry(rawUserId, token);
    if (!valid) {
      rawUserId = '';
      isGuest = true;
    }
  }

  const displayName = String(body.displayName || body.callsign || (isGuest ? 'Guest' : 'Operator'))
    .trim()
    .slice(0, 24);
  const source = body.source === 'itch' ? 'itch' : detectRequestSource(req.headers);
  const mode = String(body.mode || '').trim().slice(0, 16);
  const map = String(body.map || '').trim().slice(0, 24);
  const kit = String(body.kit || '').trim().slice(0, 24);
  const promoteFromGuest = Boolean(body.promoteFromGuest);

  const instantGeo = getInstantGeo(ip, headerGeo);
  const record = recordPlayerTelemetry({
    userId: isGuest ? null : rawUserId,
    guestId: rawGuestId || null,
    isGuest,
    displayName,
    source,
    mode,
    map,
    kit,
    ip,
    geo: instantGeo,
    promoteFromGuest,
  });

  res.set('Cache-Control', 'no-store');
  res.json({
    ok: true,
    id: record?.id || rawUserId || rawGuestId || '',
    isGuest: Boolean(record?.isGuest ?? isGuest),
    lastSeen: record?.lastSeen || new Date().toISOString(),
  });

  // Trigger non-blocking geo-IP fallback when IP is public and city/country are still incomplete
  if (record && ip && !isPrivateOrLocalIp(ip) && (!instantGeo.city || !instantGeo.country)) {
    void resolveApproxGeo(ip, headerGeo).then((geo) => {
      if (!geo.country && !geo.countryCode && !geo.city) return;
      const cur = lastSeenNetInfo.get(record.identityKey);
      if (!cur || cur.ip !== ip) return;
      if (geo.country) cur.country = geo.country;
      if (geo.countryCode) cur.countryCode = geo.countryCode;
      if (geo.city) cur.city = geo.city;
      upsertSupabaseNetworkInfo(cur, true);
    });
  }
});

// Admin-only unified player telemetry list (registered accounts + guests) combining live sockets,
// server in-memory telemetry store, and optional persistent Supabase `player_network_info`.
app.get('/admin/telemetry', async (req, res) => {
  const auth = String(req.headers.authorization || '');
  const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
  if (!(await verifyAdminToken(token))) {
    res.status(403).json({ error: 'Forbidden' });
    return;
  }
  res.set('Cache-Control', 'no-store');
  const payload = await buildAdminTelemetryPayload(token);
  res.json(payload);
});

// Admin-only single-player last IP / geo lookup (live socket -> in-memory telemetry -> Supabase player_network_info)
app.get('/admin/net-info', async (req, res) => {
  const auth = String(req.headers.authorization || '');
  const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
  if (!(await verifyAdminToken(token))) {
    res.status(403).json({ error: 'Forbidden' });
    return;
  }
  const userId = String(req.query.userId || '').trim();
  const guestId = sanitizeTelemetryId(req.query.guestId);
  const rawId = sanitizeTelemetryId(req.query.id);
  const callsign = String(req.query.callsign || '').trim();
  const cleanLower = callsign.toLowerCase();
  res.set('Cache-Control', 'no-store');

  // 1. Check currently connected live sockets first
  for (const sock of io.sockets.sockets.values()) {
    const ident = socketIdentity.get(sock.id);
    const meta = clientMeta.get(sock.id);
    const room = sock.data.roomCode ? rooms.get(sock.data.roomCode) : null;
    const member = room ? room.members.find((m) => m.socketId === sock.id) : null;
    const liveName = (member?.name || ident?.username || meta?.callsign || '').trim();
    const uidMatch = Boolean(userId && ident?.userId && ident.userId === userId);
    const gidMatch = Boolean(guestId && meta?.guestId && meta.guestId === guestId);
    const idMatch = Boolean(rawId && ((ident?.userId && ident.userId === rawId) || (meta?.guestId && meta.guestId === rawId)));
    const nameMatch = Boolean(cleanLower && liveName.toLowerCase() === cleanLower);
    if (uidMatch || gidMatch || idMatch || nameMatch) {
      const nowIso = new Date().toISOString();
      const resolvedId = ident?.userId || meta?.guestId || rawId || '';
      res.json({
        found: true,
        online: true,
        id: resolvedId,
        userId: ident?.userId ?? null,
        guestId: meta?.guestId || null,
        displayName: liveName || callsign,
        callsign: liveName || callsign,
        isGuest: !ident,
        ip: meta?.ip || '',
        country: meta?.country || '',
        countryCode: meta?.countryCode || '',
        city: meta?.city || '',
        lastSeen: nowIso,
        lastSeenAt: nowIso,
      });
      return;
    }
  }

  // 2. Check server in-memory recent telemetry store (supports userId, guestId, id, or callsign)
  const memHit = findInMemoryTelemetry({ userId, guestId, id: rawId, callsign: cleanLower });
  if (memHit) {
    res.json({ found: true, online: false, ...memHit });
    return;
  }

  // 3. Fallback to persistent Supabase table (direct RLS query by identity_key + admin_get_network_info RPC)
  if (SUPABASE_URL && SUPABASE_KEY) {
    try {
      const candidateKey = userId
        ? `user:${userId}`
        : guestId
          ? `guest:${guestId}`
          : rawId
            ? rawId.startsWith('guest_')
              ? `guest:${rawId}`
              : `user:${rawId}`
            : '';
      if (candidateKey) {
        const directResp = await fetch(
          `${SUPABASE_URL}/rest/v1/player_network_info?identity_key=eq.${encodeURIComponent(candidateKey)}&limit=1`,
          {
            headers: {
              apikey: SUPABASE_KEY,
              Authorization: `Bearer ${token}`,
            },
          },
        );
        if (directResp.ok) {
          const rows = await directResp.json();
          const row = Array.isArray(rows) ? rows[0] : null;
          if (row) {
            const parsedId = row.user_id || String(row.identity_key || '').replace(/^guest:/, '');
            const seen = row.last_seen_at || null;
            res.json({
              found: true,
              online: false,
              id: parsedId,
              userId: row.user_id || null,
              guestId: row.is_guest ? parsedId : null,
              displayName: row.callsign || callsign,
              callsign: row.callsign || callsign,
              isGuest: Boolean(row.is_guest),
              ip: row.last_ip || '',
              country: row.last_country || '',
              countryCode: row.last_country_code || '',
              city: row.last_city || '',
              lastSeen: seen,
              lastSeenAt: seen,
            });
            return;
          }
        }
      }

      const resp = await fetch(`${SUPABASE_URL}/rest/v1/rpc/admin_get_network_info`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          apikey: SUPABASE_KEY,
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          p_user_id: userId || null,
          p_callsign: callsign || null,
        }),
      });
      if (resp.ok) {
        const rows = await resp.json();
        const row = Array.isArray(rows) ? rows[0] : null;
        if (row) {
          const parsedId = row.user_id || String(row.identity_key || '').replace(/^guest:/, '');
          const seen = row.last_seen_at || null;
          res.json({
            found: true,
            online: false,
            id: parsedId,
            userId: row.user_id || null,
            guestId: row.is_guest ? parsedId : null,
            displayName: row.callsign || callsign,
            callsign: row.callsign || callsign,
            isGuest: Boolean(row.is_guest),
            ip: row.last_ip || '',
            country: row.last_country || '',
            countryCode: row.last_country_code || '',
            city: row.last_city || '',
            lastSeen: seen,
            lastSeenAt: seen,
          });
          return;
        }
      }
    } catch {
      /* fail closed/empty */
    }
  }

  res.json({ found: false, online: false });
});

app.get('/rooms/public', (_req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json({ rooms: serializePublicRooms(), onlinePlayers: io.sockets.sockets.size });
});

app.get('/net/ice-servers', (_req, res) => {
  // Minimal, low-latency STUN list (regional Cloudflare Anycast + Google) for fast P2P hole-punching
  const iceServers = [
    { urls: ['stun:stun.cloudflare.com:3478', 'stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] },
  ];
  if (TURN_URLS.length > 0) {
    const turnEntry = { urls: TURN_URLS.length === 1 ? TURN_URLS[0] : TURN_URLS };
    if (TURN_USERNAME) turnEntry.username = TURN_USERNAME;
    if (TURN_CREDENTIAL) turnEntry.credential = TURN_CREDENTIAL;
    iceServers.push(turnEntry);
  }
  res.set('Cache-Control', 'private, max-age=300');
  res.json({ iceServers });
});

const httpServer = createServer(app);
const io = new Server(httpServer, {
  cors: {
    origin: CLIENT_ORIGIN === '*' ? true : CLIENT_ORIGIN.split(',').map((s) => s.trim()),
    methods: ['GET', 'POST'],
  },
  transports: ['websocket', 'polling'],
  perMessageDeflate: false,
});

/**
 * @typedef {{
 *   socketId: string;
 *   name: string;
 *   level: number;
 *   kit: string;
 *   skin: { color: string; head: string; visor: string; weapon: string; backGear?: string };
 *   ready: boolean;
 * }} RoomMember
 *
 * @typedef {{
 *   code: string;
 *   hostId: string;
 *   mode: string;
 *   map: string;
 *   fillBots: boolean;
 *   inMatch: boolean;
 *   members: RoomMember[];
 * }} Room
 */

/** @type {Map<string, Room>} */
const rooms = new Map();

/**
 * Social Presence Maps (userId <-> active socketIds)
 * Used for real-time Friends online indicators and instant 1-on-1 DM delivery.
 */
/** @type {Map<string, Set<string>>} */
const userSockets = new Map();
/** @type {Map<string, { userId: string; username: string }>} */
const socketIdentity = new Map();
/**
 * Per-socket live metadata for EVERY connected Socket.io client (Guest or Account, Lobby or Room).
 * @type {Map<string, {
 *   connectedAt: number;
 *   callsign: string;
 *   source: 'itch' | 'web';
 *   ping: number;
 *   level: number;
 *   kit: string;
 *   skin: { color: string; head: string; visor: string; weapon: string; backGear?: string };
 *   ip: string;
 *   country: string;
 *   countryCode: string;
 *   city: string;
 * }>}
 */
const clientMeta = new Map();

/** In-memory IP -> approximate geo cache (12h TTL for hits, 5m for misses, max 1000 entries). */
const IP_GEO_TTL_MS = 12 * 60 * 60 * 1000;
const IP_GEO_MISS_TTL_MS = 5 * 60 * 1000;
const ipGeoCache = new Map();
/** Deduplicates concurrent outbound geo-IP lookups for the same IP. */
const ipGeoInflight = new Map();
/** Short-lived cache for verified user tokens on /api/telemetry/ping (60s TTL, max 500 entries). */
const userTokenCache = new Map();
/**
 * Unified server telemetry store (accounts + persistent guests).
 * Keyed by `user:<userId>`, `guest:<guestId>`, or legacy `guest-name:<callsign_lower>`.
 * Survives disconnects and works even when SUPABASE_SERVICE_ROLE_KEY is not configured;
 * also mirrors asynchronously to Supabase `public.player_network_info` when configured.
 */
const MAX_TELEMETRY_RECORDS = 2000;
const lastSeenNetInfo = new Map();
const supabasePersistMeta = new Map();

let regionDisplayNames = null;
try {
  regionDisplayNames = new Intl.DisplayNames(['en'], { type: 'region' });
} catch {
  regionDisplayNames = null;
}

function countryNameFromCode(code) {
  if (!code || !/^[A-Z]{2}$/.test(code) || !regionDisplayNames) return '';
  try {
    return String(regionDisplayNames.of(code) || '').slice(0, 48);
  } catch {
    return '';
  }
}

function sanitizeTelemetryId(raw) {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!/^[a-zA-Z0-9_-]{4,64}$/.test(trimmed)) return '';
  return trimmed;
}

function detectRequestSource(headers) {
  const raw = `${headers?.origin || ''} ${headers?.referer || ''}`.toLowerCase();
  if (raw.includes('itch.zone') || raw.includes('itch.io') || raw.includes('hwcdn.net')) return 'itch';
  return 'web';
}

function decodeHeaderValue(raw) {
  if (!raw) return '';
  const str = String(Array.isArray(raw) ? raw[0] : raw).trim();
  if (!str) return '';
  try {
    return decodeURIComponent(str.replace(/\+/g, ' ')).trim();
  } catch {
    return str;
  }
}

function normalizeIp(raw) {
  if (!raw) return '';
  let str = String(Array.isArray(raw) ? raw[0] : raw).split(',')[0].trim();
  if (!str) return '';
  if (str.startsWith('::ffff:')) str = str.slice(7);
  // Strip IPv6 brackets and optional port (e.g. [::1]:12345 or 1.2.3.4:5678)
  if (str.startsWith('[')) {
    const end = str.indexOf(']');
    if (end > 1) str = str.slice(1, end);
  } else if (/^\d{1,3}(\.\d{1,3}){3}:\d+$/.test(str)) {
    str = str.slice(0, str.lastIndexOf(':'));
  }
  return str.slice(0, 64);
}

function extractIpFromHeaders(headers, fallbackAddr) {
  const h = headers || {};
  const candidates = [
    h['cf-connecting-ip'],
    h['true-client-ip'],
    h['x-forwarded-for'],
    h['x-real-ip'],
    fallbackAddr,
  ];
  for (const c of candidates) {
    const ip = normalizeIp(c);
    if (ip) return ip;
  }
  return '';
}

function extractClientIp(socket) {
  return extractIpFromHeaders(socket?.handshake?.headers, socket?.handshake?.address);
}

function extractProxyGeo(headers) {
  const h = headers || {};
  const rawCode = String(
    h['cf-ipcountry'] ||
      h['x-vercel-ip-country'] ||
      h['cloudfront-viewer-country'] ||
      h['x-country-code'] ||
      '',
  )
    .trim()
    .toUpperCase();
  const countryCode = /^[A-Z]{2}$/.test(rawCode) && rawCode !== 'XX' && rawCode !== 'T1' ? rawCode : '';
  const rawCountryName = decodeHeaderValue(
    h['x-vercel-ip-country-name'] || h['cloudfront-viewer-country-name'] || '',
  ).slice(0, 48);
  const country = rawCountryName || countryNameFromCode(countryCode);
  const city = decodeHeaderValue(
    h['cf-ipcity'] || h['x-vercel-ip-city'] || h['cloudfront-viewer-city'] || '',
  ).slice(0, 48);
  return { country, countryCode, city };
}

function isLoopbackIp(ip) {
  return ip === '::1' || ip === '127.0.0.1' || ip === 'localhost' || ip.startsWith('127.');
}

function isPrivateOrLocalIp(ip) {
  if (!ip) return true;
  if (isLoopbackIp(ip)) return true;
  if (ip.startsWith('10.') || ip.startsWith('192.168.')) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(ip)) return true;
  if (ip.startsWith('fc') || ip.startsWith('fd') || ip.startsWith('fe80:')) return true;
  return false;
}

function localGeoLabel(ip) {
  if (!ip) return { country: '', countryCode: '', city: '' };
  if (isLoopbackIp(ip)) return { country: 'Localhost', countryCode: '', city: '' };
  return { country: 'Local Network', countryCode: '', city: '' };
}

/** Synchronously returns best-available geo (local label, proxy headers, or cached geo-IP) without stalling. */
function getInstantGeo(ip, headerGeo) {
  const base = headerGeo || { country: '', countryCode: '', city: '' };
  if (!ip) return base;
  if (isPrivateOrLocalIp(ip)) return localGeoLabel(ip);

  const cached = ipGeoCache.get(ip);
  if (cached && Date.now() - cached.at < cached.ttl) {
    const g = cached.geo;
    const countryCode = g.countryCode || base.countryCode;
    return {
      country: g.country || base.country || countryNameFromCode(countryCode),
      countryCode,
      city: g.city || base.city,
    };
  }
  return {
    country: base.country || countryNameFromCode(base.countryCode),
    countryCode: base.countryCode || '',
    city: base.city || '',
  };
}

/** Non-blocking approximate IP geolocation with header priority, in-memory cache, dedupe & 2.5s timeout. */
async function resolveApproxGeo(ip, headerGeoInput) {
  const headerGeo =
    typeof headerGeoInput === 'string'
      ? { country: countryNameFromCode(headerGeoInput), countryCode: headerGeoInput, city: '' }
      : headerGeoInput || { country: '', countryCode: '', city: '' };

  if (!ip) return { country: '', countryCode: '', city: '' };
  if (isPrivateOrLocalIp(ip)) return localGeoLabel(ip);

  // If proxy headers already supplied both country and city, skip external HTTP lookup completely
  if (headerGeo.city && (headerGeo.country || headerGeo.countryCode)) {
    return {
      country: headerGeo.country || countryNameFromCode(headerGeo.countryCode),
      countryCode: headerGeo.countryCode || '',
      city: headerGeo.city,
    };
  }

  const now = Date.now();
  const cached = ipGeoCache.get(ip);
  if (cached && now - cached.at < cached.ttl) {
    const g = cached.geo;
    const countryCode = g.countryCode || headerGeo.countryCode || '';
    return {
      country: g.country || headerGeo.country || countryNameFromCode(countryCode),
      countryCode,
      city: g.city || headerGeo.city || '',
    };
  }

  if (ipGeoInflight.has(ip)) {
    return ipGeoInflight.get(ip);
  }

  const lookupPromise = (async () => {
    let geo = { country: '', countryCode: '', city: '' };

    // Provider 1: ipwho.is (fast, free, JSON)
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 2500);
      const resp = await fetch(
        `https://ipwho.is/${encodeURIComponent(ip)}?fields=success,country,country_code,city,region`,
        { signal: controller.signal },
      );
      clearTimeout(timer);
      if (resp.ok) {
        const data = await resp.json();
        if (data && data.success !== false) {
          geo.country = typeof data.country === 'string' ? data.country.trim().slice(0, 48) : '';
          geo.countryCode =
            typeof data.country_code === 'string' && /^[A-Za-z]{2}$/.test(data.country_code)
              ? data.country_code.toUpperCase()
              : '';
          geo.city =
            typeof data.city === 'string' && data.city.trim()
              ? data.city.trim().slice(0, 48)
              : typeof data.region === 'string'
                ? data.region.trim().slice(0, 48)
                : '';
        }
      }
    } catch {
      /* try fallback provider */
    }

    // Provider 2 fallback: get.geojs.io (if provider 1 failed or missed country/city)
    if (!geo.country && !geo.city) {
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 2500);
        const resp = await fetch(`https://get.geojs.io/v1/ip/geo/${encodeURIComponent(ip)}.json`, {
          signal: controller.signal,
        });
        clearTimeout(timer);
        if (resp.ok) {
          const data = await resp.json();
          if (data && typeof data === 'object') {
            geo.country = typeof data.country === 'string' ? data.country.trim().slice(0, 48) : '';
            geo.countryCode =
              typeof data.country_code === 'string' && /^[A-Za-z]{2}$/.test(data.country_code)
                ? data.country_code.toUpperCase()
                : '';
            geo.city =
              typeof data.city === 'string' && data.city.trim()
                ? data.city.trim().slice(0, 48)
                : typeof data.region === 'string'
                  ? data.region.trim().slice(0, 48)
                  : '';
          }
        }
      } catch {
        /* fall back cleanly to headerGeo */
      }
    }

    const countryCode = geo.countryCode || headerGeo.countryCode || '';
    const merged = {
      country: geo.country || headerGeo.country || countryNameFromCode(countryCode),
      countryCode,
      city: geo.city || headerGeo.city || '',
    };

    const hasHit = Boolean(merged.country || merged.countryCode || merged.city);
    if (ipGeoCache.size >= 1000) {
      const oldestKey = ipGeoCache.keys().next().value;
      if (oldestKey) ipGeoCache.delete(oldestKey);
    }
    ipGeoCache.set(ip, { at: Date.now(), ttl: hasHit ? IP_GEO_TTL_MS : IP_GEO_MISS_TTL_MS, geo: merged });
    return merged;
  })();

  ipGeoInflight.set(ip, lookupPromise);
  try {
    return await lookupPromise;
  } finally {
    ipGeoInflight.delete(ip);
  }
}

function upsertSupabaseNetworkInfo(record, force = false) {
  if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY || !record || !record.identityKey || !record.ip) return;
  const dedupSig = `${record.identityKey}|${record.displayName}|${record.ip}|${record.countryCode}|${record.city}`;
  const prev = supabasePersistMeta.get(record.identityKey);
  const now = Date.now();
  if (!force && prev && prev.sig === dedupSig && now - prev.at < 45_000) return;
  if (supabasePersistMeta.size > 2500) supabasePersistMeta.clear();
  supabasePersistMeta.set(record.identityKey, { sig: dedupSig, at: now });

  void fetch(`${SUPABASE_URL}/rest/v1/player_network_info?on_conflict=identity_key`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      apikey: SUPABASE_SERVICE_ROLE_KEY,
      Authorization: `Bearer ${SUPABASE_SERVICE_ROLE_KEY}`,
      Prefer: 'resolution=merge-duplicates,return=minimal',
    },
    body: JSON.stringify({
      identity_key: record.identityKey.slice(0, 80),
      user_id: record.userId || null,
      callsign: String(record.displayName || 'Guest').slice(0, 24),
      is_guest: Boolean(record.isGuest),
      last_ip: String(record.ip || '').slice(0, 64),
      last_country: String(record.country || '').slice(0, 64),
      last_country_code: String(record.countryCode || '').slice(0, 8),
      last_city: String(record.city || '').slice(0, 64),
      last_seen_at: record.lastSeen || new Date().toISOString(),
    }),
  }).catch(() => {});
}

function recordPlayerTelemetry(input) {
  const userId = input.userId && !input.isGuest ? String(input.userId).trim() : null;
  const guestId = sanitizeTelemetryId(input.guestId || '');
  const isGuest = !userId;
  const cleanName = String(input.displayName || input.callsign || '').trim().slice(0, 24);

  let identityKey = '';
  let id = '';
  if (userId) {
    identityKey = `user:${userId}`;
    id = userId;
  } else if (guestId) {
    identityKey = `guest:${guestId}`;
    id = guestId;
  } else if (cleanName) {
    identityKey = `guest-name:${cleanName.toLowerCase()}`;
    id = identityKey;
  } else {
    return null;
  }

  // If a returning account just finished restoring its session right after initial guest load ping,
  // clean up the transient <20s guest record from the same IP so reloads don't leave phantom guests.
  if (userId && input.promoteFromGuest && guestId) {
    const tempKey = `guest:${guestId}`;
    const tempRec = lastSeenNetInfo.get(tempKey);
    if (tempRec) {
      const ageMs = Date.now() - Date.parse(tempRec.firstSeen || tempRec.lastSeen || '');
      if (Number.isFinite(ageMs) && ageMs >= 0 && ageMs < 20_000 && (!input.ip || tempRec.ip === input.ip)) {
        lastSeenNetInfo.delete(tempKey);
      }
    }
  }

  const existing = lastSeenNetInfo.get(identityKey);
  const nowIso = new Date().toISOString();
  const nextIp = String(input.ip || existing?.ip || '').slice(0, 64);
  const sameIp = Boolean(existing && existing.ip && existing.ip === nextIp);
  const geo = input.geo || {};
  const countryCode = geo.countryCode || (sameIp ? existing.countryCode : '') || '';
  const country = geo.country || (sameIp ? existing.country : '') || countryNameFromCode(countryCode);
  const city = geo.city || (sameIp ? existing.city : '') || '';

  const displayName = cleanName || existing?.displayName || (isGuest ? 'Guest' : 'Operator');
  const record = {
    identityKey,
    id,
    userId,
    guestId: guestId || existing?.guestId || null,
    isGuest,
    displayName,
    callsign: displayName,
    source: input.source === 'itch' ? 'itch' : existing?.source === 'itch' && !input.source ? 'itch' : 'web',
    mode: input.mode || existing?.mode || '',
    map: input.map || existing?.map || '',
    kit: input.kit || existing?.kit || '',
    ip: nextIp,
    country,
    countryCode,
    city,
    firstSeen: existing?.firstSeen || nowIso,
    lastSeen: nowIso,
    lastSeenAt: nowIso,
  };

  if (lastSeenNetInfo.has(identityKey)) {
    lastSeenNetInfo.delete(identityKey);
  } else if (lastSeenNetInfo.size >= MAX_TELEMETRY_RECORDS) {
    const oldest = lastSeenNetInfo.keys().next().value;
    if (oldest) lastSeenNetInfo.delete(oldest);
  }
  lastSeenNetInfo.set(identityKey, record);

  upsertSupabaseNetworkInfo(record, false);
  return record;
}

function findInMemoryTelemetry({ userId, guestId, id, callsign }) {
  if (userId) {
    const hit = lastSeenNetInfo.get(`user:${userId}`);
    if (hit) return hit;
  }
  if (guestId) {
    const hit = lastSeenNetInfo.get(`guest:${guestId}`);
    if (hit) return hit;
  }
  if (id) {
    const hit =
      lastSeenNetInfo.get(`user:${id}`) ||
      lastSeenNetInfo.get(`guest:${id}`) ||
      [...lastSeenNetInfo.values()].find((v) => v.id === id);
    if (hit) return hit;
  }
  if (callsign) {
    const lower = callsign.toLowerCase();
    const legacy = lastSeenNetInfo.get(`guest-name:${lower}`) || lastSeenNetInfo.get(`guest:${lower}`);
    if (legacy) return legacy;
    let latest = null;
    for (const v of lastSeenNetInfo.values()) {
      if ((v.displayName || '').toLowerCase() === lower) {
        if (!latest || String(v.lastSeen) > String(latest.lastSeen)) latest = v;
      }
    }
    if (latest) return latest;
  }
  return null;
}

async function buildAdminTelemetryPayload(adminToken) {
  const merged = new Map();

  // 1. Seed with server in-memory telemetry (both accounts & guests)
  for (const rec of lastSeenNetInfo.values()) {
    merged.set(rec.identityKey, {
      id: rec.id,
      identityKey: rec.identityKey,
      userId: rec.userId,
      guestId: rec.guestId,
      isGuest: rec.isGuest,
      displayName: rec.displayName,
      callsign: rec.displayName,
      source: rec.source || 'web',
      mode: rec.mode || '',
      map: rec.map || '',
      kit: rec.kit || '',
      ip: rec.ip || '',
      country: rec.country || '',
      countryCode: rec.countryCode || '',
      city: rec.city || '',
      lastSeen: rec.lastSeen,
      lastSeenAt: rec.lastSeen,
      online: false,
      status: 'OFFLINE',
      roomCode: null,
      isAdmin: Boolean(ADMIN_USER_ID && rec.userId && String(rec.userId).toLowerCase() === ADMIN_USER_ID),
    });
  }

  // 2. Overlay live connected Socket.io clients so active sessions show LIVE status + freshest metadata
  for (const sock of io.sockets.sockets.values()) {
    const meta = clientMeta.get(sock.id);
    const ident = socketIdentity.get(sock.id);
    const room = sock.data.roomCode ? rooms.get(sock.data.roomCode) : null;
    const member = room ? room.members.find((m) => m.socketId === sock.id) : null;
    const userId = ident?.userId ?? null;
    const guestId = meta?.guestId || null;
    const isGuest = !userId;
    const displayName = (member?.name || ident?.username || meta?.callsign || (isGuest ? 'Guest' : 'Operator')).trim();
    const key = userId
      ? `user:${userId}`
      : guestId
        ? `guest:${guestId}`
        : `guest-name:${displayName.toLowerCase()}`;
    const existing = merged.get(key);
    const nowIso = new Date().toISOString();
    merged.set(key, {
      id: userId || guestId || existing?.id || sock.id,
      identityKey: key,
      userId,
      guestId: guestId || existing?.guestId || null,
      isGuest,
      displayName,
      callsign: displayName,
      source: meta?.source === 'itch' ? 'itch' : existing?.source || 'web',
      mode: room?.mode || existing?.mode || '',
      map: room?.map || existing?.map || '',
      kit: member?.kit || meta?.kit || existing?.kit || '',
      ip: meta?.ip || existing?.ip || '',
      country: meta?.country || existing?.country || '',
      countryCode: meta?.countryCode || existing?.countryCode || '',
      city: meta?.city || existing?.city || '',
      lastSeen: nowIso,
      lastSeenAt: nowIso,
      online: true,
      status: room ? 'IN_ROOM' : 'LOBBY',
      roomCode: room ? room.code : null,
      isAdmin: isSocketAdmin(sock.id),
    });
  }

  // 3. Supplement with historical Supabase `player_network_info` rows if configured (survives server restarts)
  if (SUPABASE_URL && SUPABASE_KEY && adminToken) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 3000);
      const resp = await fetch(
        `${SUPABASE_URL}/rest/v1/player_network_info?select=identity_key,user_id,callsign,is_guest,last_ip,last_country,last_country_code,last_city,last_seen_at&order=last_seen_at.desc&limit=250`,
        {
          headers: {
            apikey: SUPABASE_KEY,
            Authorization: `Bearer ${adminToken}`,
          },
          signal: controller.signal,
        },
      );
      clearTimeout(timer);
      if (resp.ok) {
        const rows = await resp.json();
        if (Array.isArray(rows)) {
          for (const row of rows) {
            const key = String(row.identity_key || '').trim();
            if (!key) continue;
            const prev = merged.get(key);
            const rowSeen = String(row.last_seen_at || '');
            if (prev) {
              // Fill in any missing geo/ip without overwriting fresher in-memory data
              if (!prev.ip && row.last_ip) prev.ip = String(row.last_ip);
              if (!prev.country && row.last_country) prev.country = String(row.last_country);
              if (!prev.countryCode && row.last_country_code) prev.countryCode = String(row.last_country_code);
              if (!prev.city && row.last_city) prev.city = String(row.last_city);
              continue;
            }
            const uid = row.user_id ? String(row.user_id) : null;
            const isGuest = Boolean(row.is_guest) || !uid;
            const parsedId = uid || key.replace(/^guest:/, '');
            const displayName = String(row.callsign || (isGuest ? 'Guest' : 'Operator'));
            merged.set(key, {
              id: parsedId,
              identityKey: key,
              userId: uid,
              guestId: isGuest ? parsedId : null,
              isGuest,
              displayName,
              callsign: displayName,
              source: 'web',
              mode: '',
              map: '',
              kit: '',
              ip: String(row.last_ip || ''),
              country: String(row.last_country || ''),
              countryCode: String(row.last_country_code || ''),
              city: String(row.last_city || ''),
              lastSeen: rowSeen,
              lastSeenAt: rowSeen,
              online: false,
              status: 'OFFLINE',
              roomCode: null,
              isAdmin: Boolean(ADMIN_USER_ID && uid && uid.toLowerCase() === ADMIN_USER_ID),
            });
          }
        }
      }
    } catch {
      /* fail silently — server in-memory telemetry is still returned */
    }
  }

  const players = [...merged.values()].sort((a, b) => {
    if (a.online !== b.online) return a.online ? -1 : 1;
    return String(b.lastSeen || '').localeCompare(String(a.lastSeen || ''));
  });

  let guestCount = 0;
  let accountCount = 0;
  let onlineCount = 0;
  for (const p of players) {
    if (p.isGuest) guestCount++;
    else accountCount++;
    if (p.online) onlineCount++;
  }

  return {
    players: players.slice(0, 300),
    totalCount: players.length,
    guestCount,
    accountCount,
    onlineCount,
  };
}

/**
 * Persists only the latest IP/country/city for an account or guest in memory and
 * (non-blocking) to Supabase `public.player_network_info` via SUPABASE_SERVICE_ROLE_KEY.
 */
function persistSocketNetInfo(socketId) {
  const meta = clientMeta.get(socketId);
  if (!meta || !meta.ip) return;
  const ident = socketIdentity.get(socketId);
  const userId = ident?.userId ?? null;
  const isGuest = !userId;
  const callsign = String(ident?.username || meta.callsign || '').trim().slice(0, 24);
  if (!userId && !meta.guestId && !callsign) return;

  recordPlayerTelemetry({
    userId,
    guestId: meta.guestId || null,
    isGuest,
    displayName: callsign || 'Guest',
    source: meta.source || 'web',
    kit: meta.kit || '',
    ip: meta.ip,
    geo: {
      country: meta.country || '',
      countryCode: meta.countryCode || '',
      city: meta.city || '',
    },
  });
}

async function verifyUserTokenForTelemetry(expectedUserId, accessToken) {
  if (!SUPABASE_URL || !SUPABASE_KEY) return true;
  if (!accessToken || typeof accessToken !== 'string' || accessToken.length < 20) return false;
  const cacheKey = `${expectedUserId}:${accessToken.slice(-24)}`;
  const now = Date.now();
  const cached = userTokenCache.get(cacheKey);
  if (cached && cached.until > now) return cached.ok;

  const ok = await verifySupabaseUser(expectedUserId, accessToken);
  if (userTokenCache.size > 500) userTokenCache.clear();
  userTokenCache.set(cacheKey, { ok, until: now + (ok ? 60_000 : 10_000) });
  return ok;
}

/**
 * Optional server-side Supabase JWT validation when SUPABASE_URL + SUPABASE_ANON_KEY
 * (or SUPABASE_SERVICE_ROLE_KEY) are set in Render environment variables.
 */
async function verifySupabaseUser(expectedUserId, accessToken) {
  if (!SUPABASE_URL || !SUPABASE_KEY) return true;
  if (!accessToken) return false;
  try {
    const resp = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
      headers: {
        Authorization: `Bearer ${accessToken}`,
        apikey: SUPABASE_KEY,
      },
    });
    if (!resp.ok) return false;
    const user = await resp.json();
    return Boolean(user && user.id === expectedUserId);
  } catch {
    return false;
  }
}

function detachPresence(socketId) {
  const ident = socketIdentity.get(socketId);
  if (!ident) return;
  socketIdentity.delete(socketId);

  const set = userSockets.get(ident.userId);
  if (!set) return;
  set.delete(socketId);
  if (set.size === 0) {
    userSockets.delete(ident.userId);
    io.emit('presence_update', { userId: ident.userId, online: false });
  }
}

function makeCode() {
  for (let tries = 0; tries < 40; tries++) {
    let code = '';
    for (let i = 0; i < 5; i++) code += CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)];
    if (!rooms.has(code)) return code;
  }
  return String(Date.now()).slice(-5);
}

function defaultRoomName(callsign) {
  const clean = String(callsign || 'Player_1').trim().slice(0, 16) || 'Player_1';
  return `${clean}'s room`;
}

function serializePublicRooms() {
  const list = [];
  for (const r of rooms.values()) {
    if (!r.isPublic || r.isHiddenSolo) continue;
    const visible = r.members.filter((m) => !m.ghost);
    if (visible.length === 0) continue;
    const host = visible.find((m) => m.socketId === r.hostId) || visible[0];
    list.push({
      code: r.code,
      name: r.name || defaultRoomName(host?.name),
      hostName: host?.name || 'Operator',
      mode: r.mode,
      map: r.map,
      duration: FIXED_ROUND_DURATION,
      players: visible.length,
      maxPlayers: MAX_ROOM_PLAYERS,
      inMatch: Boolean(r.inMatch),
      fillBots: Boolean(r.fillBots),
    });
  }
  list.sort((a, b) => {
    if (a.inMatch !== b.inMatch) return a.inMatch ? 1 : -1;
    return b.players - a.players;
  });
  return list;
}

function serializeRoom(room) {
  const visible = room.members.filter((m) => !m.ghost);
  const host = visible.find((m) => m.socketId === room.hostId) || visible[0];
  return {
    code: room.code,
    name: room.name || defaultRoomName(host?.name),
    isPublic: Boolean(room.isPublic),
    maxPlayers: MAX_ROOM_PLAYERS,
    hostId: room.hostId,
    mode: room.mode,
    map: room.map,
    duration: FIXED_ROUND_DURATION,
    fillBots: room.fillBots,
    inMatch: room.inMatch,
    isHiddenSolo: Boolean(room.isHiddenSolo),
    chatLog: (room.chatLog || []).slice(-25),
    // Ghost spectators are completely invisible to regular room members & scoreboards
    players: visible.map((m) => ({
      socketId: m.socketId,
      name: m.name,
      level: m.level,
      kit: m.kit,
      skin: m.skin,
      ready: Boolean(m.ready),
      isHost: m.socketId === room.hostId,
      isAdmin: isSocketAdmin(m.socketId),
      spectator: Boolean(m.spectator),
    })),
  };
}

function broadcastRoom(room) {
  if (room.isHiddenSolo) return;
  io.to(room.code).emit('room_update', serializeRoom(room));
}

/** Adds a member to a room (admin paths bypass code/lock/cap). Mid-match joiners spectate unless spawning live. */
function addMemberToRoom(sock, room, member, announce = true, emitMatchImmediately = true) {
  if (!member.joinedAt) member.joinedAt = Date.now();
  if (!member.joinOrder) member.joinOrder = nextJoinOrder++;
  if (room.inMatch && !member.liveSpawn) member.spectator = true;
  room.members.push(member);
  sock.data.roomCode = room.code;
  sock.join(room.code);
  if (announce && !member.ghost) {
    pushRoomChat(room, {
      level: 0,
      author: 'SYSTEM',
      text: `${member.name} [Lv. ${member.level}] ${member.spectator ? 'started spectating' : 'joined the room'}.`,
      system: true,
    });
  }
  if (!member.ghost) broadcastRoom(room);
  if (emitMatchImmediately && room.inMatch && room.matchInfo) {
    sock.emit('match_started', { room: serializeRoom(room), ...room.matchInfo, ghost: Boolean(member.ghost) });
  }
}

function resetRoomAfterMatch(room) {
  room.inMatch = false;
  room.matchInfo = null;
  for (const m of room.members) {
    // Only Admin Ghost Spectators stay permanently hidden/spectating; all regular spectators become active players
    if (m.ghost) {
      m.spectator = true;
    } else {
      m.spectator = false;
      m.stickySpectate = false;
    }
    m.ready = m.socketId === room.hostId;
  }
}

function sanitizeMember(socket, payload, fallbackName, defaultReady = true) {
  return {
    socketId: socket.id,
    name: String(payload?.name || fallbackName || 'Player_1').slice(0, 14),
    level: Math.max(1, Number(payload?.level) || 1),
    kit: String(payload?.kit || 'assault'),
    skin: payload?.skin || { color: '#3d8bff', head: 'bandana', visor: 'none', weapon: 'default', backGear: 'none' },
    ready: Boolean(defaultReady),
    joinedAt: Date.now(),
    joinOrder: nextJoinOrder++,
  };
}

function removeFromRoom(socket, reason = 'left') {
  const code = socket.data.roomCode;
  if (!code) return;
  socket.data.roomCode = null;
  socket.leave(code);

  const room = rooms.get(code);
  if (!room) return;

  const member = room.members.find((m) => m.socketId === socket.id);
  const wasHost = room.hostId === socket.id;
  room.members = room.members.filter((m) => m.socketId !== socket.id);

  // If a ghost leaves a room, vanish completely silently (and stop solo bridge if no observers remain)
  if (member?.ghost) {
    if (room.isHiddenSolo && room.bridged && room.members.length <= 1) {
      room.bridged = false;
      io.to(room.hostId).emit('solo_bridge_stop');
    }
    if (room.members.length === 0) rooms.delete(code);
    return;
  }

  if (room.members.length === 0) {
    rooms.delete(code);
    return;
  }

  // If the solo host closes/disconnects a hidden solo room, notify any bridged ghosts and delete the room
  if (wasHost && room.isHiddenSolo) {
    rooms.delete(code);
    io.to(code).emit('match_aborted', { reason: 'Solo player ended their match.' });
    for (const m of room.members) {
      const s = io.sockets.sockets.get(m.socketId);
      if (s) {
        s.data.roomCode = null;
        s.leave(code);
      }
    }
    return;
  }

  // Never transfer host to a ghost spectator
  const visibleMembers = room.members.filter((m) => !m.ghost);
  if (visibleMembers.length === 0) {
    rooms.delete(code);
    io.to(code).emit('match_aborted', { reason: 'All players left the room.' });
    for (const m of room.members) {
      const s = io.sockets.sockets.get(m.socketId);
      if (s) {
        s.data.roomCode = null;
        s.leave(code);
      }
    }
    return;
  }

  // Automatic Host Migration (arrival order, excluding ghost spectators)
  let migratedTo = null;
  if (wasHost) {
    const ordered = [...visibleMembers].sort(
      (a, b) => (a.joinOrder || 0) - (b.joinOrder || 0) || (a.joinedAt || 0) - (b.joinedAt || 0),
    );
    // During a live match prefer the earliest-joined active player; fall back to earliest visible member
    const nextHost = (room.inMatch ? ordered.find((m) => !m.spectator) : null) || ordered[0];
    room.hostId = nextHost.socketId;
    nextHost.ready = true;
    migratedTo = nextHost;
  }

  if (member) {
    pushRoomChat(room, {
      level: 0,
      author: 'SYSTEM',
      text: `${member.name} ${
        reason === 'disconnect'
          ? 'disconnected'
          : reason === 'kicked'
            ? 'was kicked from the room'
            : reason === 'moved'
              ? 'was moved to another room'
              : 'left the room'
      }.`,
      system: true,
    });
  }
  io.to(code).emit('player_left', { socketId: socket.id });

  if (migratedTo) {
    pushRoomChat(room, {
      level: 0,
      author: 'SYSTEM',
      text: `${migratedTo.name} is now the HOST`,
      system: true,
    });
    io.to(code).emit('host_migrated', {
      room: serializeRoom(room),
      previousHostId: socket.id,
      newHostId: migratedTo.socketId,
      newHostName: migratedTo.name,
      inMatch: Boolean(room.inMatch),
    });
  }
  broadcastRoom(room);
}

io.on('connection', (socket) => {
  const clientIp = extractClientIp(socket);
  const headerGeo = extractProxyGeo(socket?.handshake?.headers);
  const instantGeo = getInstantGeo(clientIp, headerGeo);

  const initialMeta = {
    connectedAt: Date.now(),
    callsign: '',
    guestId: '',
    source: detectSocketSource(socket),
    ping: 0,
    level: 1,
    kit: 'assault',
    skin: { color: '#3d8bff', head: 'bandana', visor: 'none', weapon: 'default', backGear: 'none' },
    ip: clientIp,
    country: instantGeo.country,
    countryCode: instantGeo.countryCode,
    city: instantGeo.city,
  };
  clientMeta.set(socket.id, initialMeta);

  // Fire-and-forget non-blocking geo resolution (admin-only metadata; never delays connection)
  if (clientIp && !isPrivateOrLocalIp(clientIp) && (!instantGeo.city || !instantGeo.country)) {
    void resolveApproxGeo(clientIp, headerGeo).then((geo) => {
      const cur = clientMeta.get(socket.id);
      if (!cur) return;
      cur.country = geo.country || cur.country;
      cur.countryCode = geo.countryCode || cur.countryCode;
      cur.city = geo.city || cur.city;
      persistSocketNetInfo(socket.id);
    });
  }

  socket.on('ping_req', (payload, ack) => {
    const isObj = payload && typeof payload === 'object';
    const ts = isObj ? payload.t0 : payload;
    if (isObj && typeof payload.ping === 'number' && payload.ping > 0) {
      const p = Math.max(1, Math.min(5000, Math.round(payload.ping)));
      const meta = clientMeta.get(socket.id);
      if (meta) meta.ping = p;
      const room = rooms.get(socket.data.roomCode);
      const member = room?.members.find((x) => x.socketId === socket.id);
      if (member) member.ping = p;
    }
    // Emit dedicated `ping_res` timestamp reply for accurate client RTT measurement (+ live online count)
    socket.emit('ping_res', { t0: ts, serverNow: Date.now(), online: io.sockets.sockets.size });
    if (typeof ack === 'function') ack(ts);
  });

  socket.on('client_hello', (payload) => {
    const meta = clientMeta.get(socket.id);
    if (!meta) return;
    if (payload?.source === 'itch' || payload?.source === 'web') meta.source = payload.source;
    if (payload?.callsign) meta.callsign = String(payload.callsign).trim().slice(0, 16);
    const gid = sanitizeTelemetryId(payload?.guestId);
    if (gid) meta.guestId = gid;
    if (payload?.level) meta.level = Math.max(1, Number(payload.level) || 1);
    if (payload?.kit) meta.kit = String(payload.kit).slice(0, 20);
    if (payload?.skin && typeof payload.skin === 'object') meta.skin = payload.skin;
    if (typeof payload?.ping === 'number' && payload.ping > 0) {
      meta.ping = Math.max(0, Math.min(5000, Math.round(payload.ping)));
    }
    persistSocketNetInfo(socket.id);
  });

  // --------------------------------------------------------------------------
  // Social Presence & Real-Time 1-on-1 DM / Friend Request Relay
  // --------------------------------------------------------------------------
  socket.on('presence_identify', async (payload, ack) => {
    const userId = String(payload?.userId || '').trim();
    const username = String(payload?.username || 'Operator').slice(0, 16);
    const accessToken = String(payload?.accessToken || '');
    if (!userId) {
      if (typeof ack === 'function') ack({ ok: false });
      return;
    }

    const valid = await verifySupabaseUser(userId, accessToken);
    if (!valid) {
      if (typeof ack === 'function') ack({ ok: false, error: 'Invalid session token.' });
      return;
    }

    detachPresence(socket.id);
    socketIdentity.set(socket.id, { userId, username });
    const meta = clientMeta.get(socket.id);
    if (meta) {
      meta.callsign = username;
      if (payload?.level) meta.level = Math.max(1, Number(payload.level) || 1);
      if (payload?.source === 'itch' || payload?.source === 'web') meta.source = payload.source;
    }
    persistSocketNetInfo(socket.id);
    const activeRoom = rooms.get(socket.data.roomCode);
    if (activeRoom && !activeRoom.isHiddenSolo) {
      const m = activeRoom.members.find((x) => x.socketId === socket.id);
      if (m) {
        m.name = username;
        if (payload?.level) m.level = Math.max(1, Number(payload.level) || 1);
        broadcastRoom(activeRoom);
      }
    }

    let set = userSockets.get(userId);
    const wasOffline = !set || set.size === 0;
    if (!set) {
      set = new Set();
      userSockets.set(userId, set);
    }
    set.add(socket.id);

    if (wasOffline) {
      io.emit('presence_update', { userId, online: true });
    }
    if (typeof ack === 'function') ack({ ok: true });
  });

  socket.on('presence_logout', () => {
    detachPresence(socket.id);
  });

  socket.on('presence_query', (payload, ack) => {
    const ids = Array.isArray(payload?.userIds) ? payload.userIds : [];
    const onlineIds = ids.filter((id) => {
      const s = userSockets.get(String(id));
      return Boolean(s && s.size > 0);
    });
    if (typeof ack === 'function') ack({ onlineIds });
  });

  socket.on('dm_relay', (payload) => {
    const sender = socketIdentity.get(socket.id);
    if (!sender) return;
    const toUserId = String(payload?.toUserId || '').trim();
    const msg = payload?.message;
    if (!toUserId || !msg || msg.senderId !== sender.userId) return;

    const targetSockets = userSockets.get(toUserId);
    if (targetSockets) {
      for (const sid of targetSockets) {
        io.to(sid).emit('dm_incoming', msg);
      }
    }
    // Also keep any second open tab of the sender synced
    const mySockets = userSockets.get(sender.userId);
    if (mySockets) {
      for (const sid of mySockets) {
        if (sid !== socket.id) io.to(sid).emit('dm_incoming', msg);
      }
    }
  });

  socket.on('friend_signal', (payload) => {
    const sender = socketIdentity.get(socket.id);
    if (!sender) return;
    const toUserId = String(payload?.toUserId || '').trim();
    const kind = String(payload?.kind || 'refresh');
    if (!toUserId) return;
    const targetSockets = userSockets.get(toUserId);
    if (targetSockets) {
      for (const sid of targetSockets) {
        io.to(sid).emit('friend_update', {
          fromUserId: sender.userId,
          fromUsername: sender.username,
          kind,
        });
      }
    }
  });

  // --------------------------------------------------------------------------
  // Public & Private Rooms + Server Browser + Host-Authoritative Match Flow
  // --------------------------------------------------------------------------
  socket.on('list_public_rooms', (ack) => {
    if (typeof ack === 'function') {
      ack({ ok: true, rooms: serializePublicRooms(), onlinePlayers: io.sockets.sockets.size });
    }
  });

  socket.on('create_room', (payload, ack) => {
    removeFromRoom(socket);
    const code = makeCode();
    const member = {
      socketId: socket.id,
      name: String(payload?.name || 'Player_1').slice(0, 14),
      level: Math.max(1, Number(payload?.level) || 1),
      kit: String(payload?.kit || 'assault'),
      skin: payload?.skin || { color: '#ff3b47', head: 'bandana', visor: 'none', weapon: 'default', backGear: 'none' },
      ready: true,
      joinedAt: Date.now(),
      joinOrder: nextJoinOrder++,
    };
    const meta = clientMeta.get(socket.id);
    if (meta) {
      meta.callsign = member.name;
      meta.level = member.level;
      meta.kit = member.kit;
      meta.skin = member.skin;
    }
    const isPublic = Boolean(payload?.isPublic);
    const rawName = String(payload?.roomName || '').trim().slice(0, 32);
    const roomName = rawName || defaultRoomName(member.name);
    const room = {
      code,
      name: roomName,
      isPublic,
      hostId: socket.id,
      mode: sanitizeMode(payload?.mode),
      map: String(payload?.map || 'industrial'),
      duration: FIXED_ROUND_DURATION,
      fillBots: payload?.fillBots !== false,
      inMatch: false,
      isHiddenSolo: false,
      chatLog: [],
      members: [member],
    };
    rooms.set(code, room);
    socket.data.roomCode = code;
    socket.join(code);
    pushRoomChat(room, {
      level: 0,
      author: 'SYSTEM',
      text: `${isPublic ? 'Public' : 'Private'} room "${roomName}" (${code}) created by ${member.name} [Lv. ${member.level}].`,
      system: true,
    });
    const dto = serializeRoom(room);
    if (typeof ack === 'function') ack({ ok: true, room: dto });
    broadcastRoom(room);
  });

  socket.on('join_room', (payload, ack) => {
    const code = String(payload?.code || '').trim().toUpperCase();
    const room = rooms.get(code);
    if (!room || room.isHiddenSolo) {
      if (typeof ack === 'function') ack({ ok: false, error: 'Room not found.' });
      return;
    }
    const wantSpectate = Boolean(payload?.spectate);
    const visibleCount = room.members.filter((m) => !m.ghost).length;

    // Determine whether an in-progress match is currently frozen waiting for players (< 2 active fighters)
    const botFighters = Array.isArray(room.matchInfo?.roster)
      ? room.matchInfo.roster.filter((r) => r && r.isBot).length
      : 0;
    const activeHumanFighters = room.members.filter((m) => !m.ghost && !m.spectator).length;
    const isWaitingFrozen = room.inMatch && botFighters + activeHumanFighters < 2;

    // Reserve SPECTATE / BACK TO LOBBY strictly for already-active matches (>= 2 fighters running)
    if (room.inMatch && !wantSpectate && !isWaitingFrozen) {
      if (typeof ack === 'function') {
        ack({ ok: true, inProgress: true, room: serializeRoom(room) });
      }
      return;
    }

    const cap = wantSpectate ? MAX_ROOM_PLAYERS + 6 : MAX_ROOM_PLAYERS;
    if (visibleCount >= cap) {
      if (typeof ack === 'function') ack({ ok: false, error: 'Room is full.' });
      return;
    }

    removeFromRoom(socket);
    const autoSpawnNow = isWaitingFrozen && !wantSpectate;
    const member = {
      socketId: socket.id,
      name: String(payload?.name || 'Player_1').slice(0, 14),
      level: Math.max(1, Number(payload?.level) || 1),
      kit: String(payload?.kit || 'assault'),
      skin: payload?.skin || { color: '#3d8bff', head: 'bandana', visor: 'none', weapon: 'default', backGear: 'none' },
      ready: autoSpawnNow ? true : false,
      spectator: autoSpawnNow ? false : wantSpectate || room.inMatch,
      liveSpawn: autoSpawnNow,
      joinedAt: Date.now(),
      joinOrder: nextJoinOrder++,
    };
    const meta = clientMeta.get(socket.id);
    if (meta) {
      meta.callsign = member.name;
      meta.level = member.level;
      meta.kit = member.kit;
      meta.skin = member.skin;
    }
    addMemberToRoom(socket, room, member, true, !autoSpawnNow);
    if (autoSpawnNow) {
      // Spawn joiner directly as an active fighter to unfreeze the 2:00 match immediately
      io.to(room.hostId).emit('host_spawn_midmatch', {
        member: { ...member, isAdmin: isSocketAdmin(socket.id) },
      });
    }

    const dto = serializeRoom(room);
    if (typeof ack === 'function') {
      ack({ ok: true, room: dto, spectating: Boolean(member.spectator), autoSpawning: autoSpawnNow });
    }
  });

  // Host (or verified Admin) kicks a player from their Waiting Room / match
  socket.on('room_kick_player', (payload, ack) => {
    const reply = typeof ack === 'function' ? ack : () => {};
    const room = rooms.get(socket.data.roomCode);
    if (!room) {
      reply({ ok: false, error: 'Not in a room.' });
      return;
    }
    const allowed = room.hostId === socket.id || isSocketAdmin(socket.id);
    if (!allowed) {
      reply({ ok: false, error: 'Only the room host or an admin can kick players.' });
      return;
    }
    const targetId = String(payload?.targetSocketId || '');
    if (!targetId || targetId === socket.id) {
      reply({ ok: false, error: 'Invalid target.' });
      return;
    }
    const target = io.sockets.sockets.get(targetId);
    if (!target || target.data.roomCode !== room.code) {
      reply({ ok: false, error: 'Player is not in this room.' });
      return;
    }
    const reason = String(payload?.reason || (isSocketAdmin(socket.id) ? 'Kicked by ADMIN Paulo42006.' : 'Kicked by room host.')).slice(0, 120);
    target.emit('admin_kicked', { reason, disconnect: false });
    removeFromRoom(target, 'kicked');
    reply({ ok: true });
  });

  // Silent Solo / Bot room registration (bot physics stay 100% local on player's client; zero Render CPU)
  socket.on('register_hidden_solo', (payload, ack) => {
    const existing = rooms.get(socket.data.roomCode);
    if (existing && !existing.isHiddenSolo) {
      if (typeof ack === 'function') ack({ ok: false });
      return;
    }
    if (existing && existing.isHiddenSolo) {
      removeFromRoom(socket, 'left');
    }
    const code = makeCode();
    const meta = clientMeta.get(socket.id);
    const member = {
      socketId: socket.id,
      name: String(payload?.name || meta?.callsign || 'Player_1').slice(0, 14),
      level: Math.max(1, Number(payload?.level) || meta?.level || 1),
      kit: String(payload?.kit || meta?.kit || 'assault'),
      skin: payload?.skin || meta?.skin || { color: '#ff3b47', head: 'bandana', visor: 'none', weapon: 'default', backGear: 'none' },
      ready: true,
      joinedAt: Date.now(),
      joinOrder: nextJoinOrder++,
    };
    if (meta) {
      meta.callsign = member.name;
      meta.level = member.level;
      meta.kit = member.kit;
      meta.skin = member.skin;
    }
    const resolvedMap = String(payload?.map || 'industrial');
    const room = {
      code,
      name: defaultRoomName(member.name),
      isPublic: false,
      hostId: socket.id,
      mode: sanitizeMode(payload?.mode),
      map: resolvedMap,
      duration: FIXED_ROUND_DURATION,
      fillBots: true,
      inMatch: true,
      isHiddenSolo: true,
      bridged: false,
      chatLog: [],
      matchInfo: { resolvedMap, roster: Array.isArray(payload?.roster) ? payload.roster : [] },
      members: [member],
    };
    rooms.set(code, room);
    socket.data.roomCode = code;
    socket.join(code);
    if (typeof ack === 'function') ack({ ok: true, code });
  });

  socket.on('close_hidden_solo', () => {
    const room = rooms.get(socket.data.roomCode);
    if (room && room.isHiddenSolo && room.hostId === socket.id) {
      removeFromRoom(socket, 'left');
    }
  });

  // Host finishes spawning a mid-match pulled/joined player and confirms updated roster
  socket.on('host_midmatch_ready', (payload) => {
    const room = rooms.get(socket.data.roomCode);
    if (!room || !room.inMatch || room.hostId !== socket.id) return;
    const targetSocketId = String(payload?.targetSocketId || '');
    const roster = Array.isArray(payload?.roster) ? payload.roster : room.matchInfo?.roster || [];
    const entry = payload?.entry || null;
    if (room.matchInfo) room.matchInfo.roster = roster;
    if (entry) {
      for (const m of room.members) {
        if (m.socketId !== socket.id && m.socketId !== targetSocketId) {
          io.to(m.socketId).emit('roster_player_added', { entry });
        }
      }
    }
    const target = io.sockets.sockets.get(targetSocketId);
    if (target && target.data.roomCode === room.code && room.matchInfo) {
      target.emit('match_started', {
        room: serializeRoom(room),
        resolvedMap: room.matchInfo.resolvedMap,
        roster,
        mirrorWeapon: room.matchInfo.mirrorWeapon,
      });
    }
  });

  socket.on('leave_room', () => {
    removeFromRoom(socket, 'left');
  });

  socket.on('update_member', (payload) => {
    const meta = clientMeta.get(socket.id);
    if (meta) {
      if (payload?.name) meta.callsign = String(payload.name).slice(0, 14);
      if (payload?.level) meta.level = Math.max(1, Number(payload.level) || 1);
      if (payload?.kit) meta.kit = String(payload.kit);
      if (payload?.skin) meta.skin = payload.skin;
    }
    const room = rooms.get(socket.data.roomCode);
    if (!room) return;
    const m = room.members.find((x) => x.socketId === socket.id);
    if (!m) return;
    if (payload?.name) m.name = String(payload.name).slice(0, 14);
    if (payload?.level) m.level = Math.max(1, Number(payload.level) || 1);
    if (payload?.kit) m.kit = String(payload.kit);
    if (payload?.skin) m.skin = payload.skin;
    if (typeof payload?.ready === 'boolean') m.ready = payload.ready;
    broadcastRoom(room);
  });

  socket.on('update_room_settings', (payload) => {
    const room = rooms.get(socket.data.roomCode);
    if (!room || room.hostId !== socket.id || room.inMatch) return;
    if (payload?.mode) room.mode = sanitizeMode(payload.mode);
    if (payload?.map) room.map = String(payload.map);
    room.duration = FIXED_ROUND_DURATION;
    if (typeof payload?.fillBots === 'boolean') room.fillBots = payload.fillBots;
    broadcastRoom(room);
  });

  socket.on('start_match', (payload) => {
    const room = rooms.get(socket.data.roomCode);
    if (!room || room.hostId !== socket.id) return;
    room.inMatch = true;
    // Automatically clear spectating flag for every regular (non-ghost) spectator when a new match starts;
    // keep Admin Ghost Spectators strictly hidden and spectating across match transitions.
    for (const m of room.members) {
      if (m.ghost) {
        m.spectator = true;
      } else {
        m.spectator = false;
        m.stickySpectate = false;
      }
    }
    const resolvedMap = String(payload?.resolvedMap || room.map);
    const mirrorWeapon = payload?.mirrorWeapon ? String(payload.mirrorWeapon) : undefined;
    room.matchInfo = { resolvedMap, roster: payload?.roster || [], mirrorWeapon };
    const dto = serializeRoom(room);
    for (const m of room.members) {
      io.to(m.socketId).emit('match_started', {
        room: dto,
        resolvedMap,
        roster: room.matchInfo.roster,
        mirrorWeapon,
        ghost: Boolean(m.ghost),
      });
    }
    broadcastRoom(room);
  });

  socket.on('end_match_lobby', () => {
    const room = rooms.get(socket.data.roomCode);
    if (!room || room.hostId !== socket.id) return;
    resetRoomAfterMatch(room);
    io.to(room.code).emit('return_to_room', serializeRoom(room));
    broadcastRoom(room);
  });

  // Post-match Map Voting: Client -> Host vote submission (human non-ghost members only)
  socket.on('map_vote', (payload) => {
    const room = rooms.get(socket.data.roomCode);
    if (!room || !room.inMatch) return;
    const member = room.members.find((m) => m.socketId === socket.id);
    if (!member || member.ghost) return;
    const mapId = String(payload?.mapId || '').trim();
    if (!mapId) return;
    const hostSock = io.sockets.sockets.get(room.hostId);
    if (hostSock) {
      hostSock.emit('map_vote', { socketId: socket.id, mapId });
    }
  });

  // Post-match FFA Mirror Weapon Voting: Client -> Host vote submission (human non-ghost members only)
  socket.on('weapon_vote', (payload) => {
    const room = rooms.get(socket.data.roomCode);
    if (!room || !room.inMatch) return;
    const member = room.members.find((m) => m.socketId === socket.id);
    if (!member || member.ghost) return;
    const weaponId = String(payload?.weaponId || '').trim();
    if (!weaponId) return;
    const hostSock = io.sockets.sockets.get(room.hostId);
    if (hostSock) {
      hostSock.emit('weapon_vote', { socketId: socket.id, weaponId });
    }
  });

  // Post-match Map (+ optional FFA Mirror Weapon) Voting: Host -> Room authoritative tally & wall-clock deadline
  socket.on('map_vote_state', (payload) => {
    const room = rooms.get(socket.data.roomCode);
    if (!room || !room.inMatch || socket.id !== room.hostId) return;
    socket.to(room.code).emit('map_vote_state', {
      counts: payload?.counts && typeof payload.counts === 'object' ? payload.counts : {},
      nextMatchAt: Number(payload?.nextMatchAt) || 0,
      totalVoters: Math.max(0, Number(payload?.totalVoters) || 0),
      winningMap: payload?.winningMap ? String(payload.winningMap) : null,
      weaponOptions: Array.isArray(payload?.weaponOptions) ? payload.weaponOptions.map((w) => String(w)) : undefined,
      weaponCounts: payload?.weaponCounts && typeof payload.weaponCounts === 'object' ? payload.weaponCounts : undefined,
      winningWeapon: payload?.winningWeapon ? String(payload.winningWeapon) : null,
    });
  });

  // Client -> Host: high-frequency player inputs use volatile relay for transient move/aim packets
  // (so one delayed TCP packet never stalls newer updates), while edge-triggered actions (shot/jump/roll) stay reliable.
  socket.on('player_input', (cmd) => {
    const room = rooms.get(socket.data.roomCode);
    if (!room || !room.inMatch || socket.id === room.hostId) return;
    const hostSock = io.sockets.sockets.get(room.hostId);
    if (!hostSock) return;
    const hasEdge = Boolean(
      cmd &&
        (cmd.e === 1 ||
          cmd.jump ||
          cmd.roll ||
          cmd.firePressed ||
          cmd.dropDown ||
          cmd.throwKnife ||
          cmd.throwGrenade ||
          cmd.dropWeapon ||
          cmd.deployTurret ||
          cmd.callNuke ||
          cmd.reload ||
          cmd.cancelGadget ||
          (typeof cmd.switchSlot === 'number' && cmd.switchSlot >= 0)),
    );
    if (hasEdge) {
      hostSock.emit('remote_input', { socketId: socket.id, cmd });
    } else {
      hostSock.volatile.emit('remote_input', { socketId: socket.id, cmd });
    }
  });

  // Host -> Clients: volatile authoritative world snapshots capped at <= 30 Hz (never drops match-end phase).
  // Supports optional `{ d, skip }` envelope and lightweight `{ probe: 1, skip }` P2P check so hosts skip uploading
  // redundant 30 Hz snapshots to Render when every peer (including any Ghost Spectator) is already served via P2P.
  socket.on('world_state', (raw) => {
    const room = rooms.get(socket.data.roomCode);
    if (!room || !room.inMatch || socket.id !== room.hostId) return;

    // Lightweight 1 Hz relay-demand probe from P2P-only host: wakes relay immediately if a non-P2P/Ghost member exists
    if (raw && typeof raw === 'object' && raw.probe === 1 && Array.isArray(raw.skip)) {
      const skipSet = new Set(raw.skip);
      let needsRelay = false;
      for (const m of room.members) {
        if (m.socketId !== socket.id && !skipSet.has(m.socketId)) {
          needsRelay = true;
          break;
        }
      }
      if (needsRelay || room.lastRelayHint !== false || room.lastRelayHintHostId !== socket.id) {
        room.lastRelayHint = needsRelay;
        room.lastRelayHintHostId = socket.id;
        socket.emit('relay_hint', { active: needsRelay });
      }
      return;
    }

    const isWrapped = Boolean(raw && typeof raw === 'object' && 'd' in raw && Array.isArray(raw.skip));
    const snap = isWrapped ? raw.d : raw;
    const skipList = isWrapped ? raw.skip : null;

    const now = Date.now();
    const isEnded = snap && (snap.ph === 2 || snap.phase === 'ended');
    if (!isEnded && room.lastSnapRelayAt && now - room.lastSnapRelayAt < MIN_SNAPSHOT_RELAY_MS) {
      return;
    }
    room.lastSnapRelayAt = now;

    if (skipList && skipList.length > 0) {
      const skipSet = new Set(skipList);
      let relayedCount = 0;
      for (const m of room.members) {
        if (m.socketId === socket.id || skipSet.has(m.socketId)) continue;
        const dst = io.sockets.sockets.get(m.socketId);
        if (!dst) continue;
        relayedCount++;
        if (isEnded) dst.emit('world_state', snap);
        else dst.volatile.emit('world_state', snap);
      }
      const needsRelay = relayedCount > 0;
      if (room.lastRelayHint !== needsRelay || room.lastRelayHintHostId !== socket.id) {
        room.lastRelayHint = needsRelay;
        room.lastRelayHintHostId = socket.id;
        socket.emit('relay_hint', { active: needsRelay });
      }
      return;
    }

    // If host is the only member left in the room (zero remote players and zero Ghost Spectators),
    // clear relay_hint so the host stops uploading redundant 30 Hz snapshots to Render.
    if (room.members.length <= 1) {
      if (room.lastRelayHint !== false || room.lastRelayHintHostId !== socket.id) {
        room.lastRelayHint = false;
        room.lastRelayHintHostId = socket.id;
        socket.emit('relay_hint', { active: false });
      }
      return;
    }
    if (room.lastRelayHint !== true || room.lastRelayHintHostId !== socket.id) {
      room.lastRelayHint = true;
      room.lastRelayHintHostId = socket.id;
    }

    if (isEnded) {
      socket.to(room.code).emit('world_state', snap);
    } else {
      socket.to(room.code).volatile.emit('world_state', snap);
    }
  });

  // Host -> Clients: reliable combat / FX events (shots, hits, kills, pickups, explosions)
  socket.on('world_events', (raw) => {
    const room = rooms.get(socket.data.roomCode);
    if (!room || !room.inMatch || socket.id !== room.hostId) return;
    const isWrapped = Boolean(raw && typeof raw === 'object' && 'd' in raw && Array.isArray(raw.skip));
    const events = isWrapped ? raw.d : raw;
    const skipList = isWrapped ? raw.skip : null;

    if (skipList && skipList.length > 0) {
      const skipSet = new Set(skipList);
      for (const m of room.members) {
        if (m.socketId === socket.id || skipSet.has(m.socketId)) continue;
        io.to(m.socketId).emit('world_events', events);
      }
      return;
    }
    socket.to(room.code).emit('world_events', events);
  });

  // Room-scoped WebRTC P2P signaling (strictly validates same active room and blocks Ghost Spectators)
  const relayWebRtcSignal = (eventName, payload) => {
    const code = socket.data.roomCode;
    if (!code) return;
    const room = rooms.get(code);
    if (!room || room.isHiddenSolo) return;
    const targetId = String(payload?.to || '');
    if (!targetId || targetId === socket.id) return;
    const target = io.sockets.sockets.get(targetId);
    if (!target || target.data.roomCode !== code) return;
    const senderMem = room.members.find((m) => m.socketId === socket.id);
    const targetMem = room.members.find((m) => m.socketId === targetId);
    if (!senderMem || !targetMem || senderMem.ghost || targetMem.ghost) return;

    if (eventName === 'webrtc_ice') {
      if (!payload?.candidate) return;
      target.emit('webrtc_ice', { from: socket.id, candidate: payload.candidate });
    } else {
      if (!payload?.sdp) return;
      target.emit(eventName, { from: socket.id, sdp: payload.sdp });
    }
  };
  socket.on('webrtc_offer', (p) => relayWebRtcSignal('webrtc_offer', p));
  socket.on('webrtc_answer', (p) => relayWebRtcSignal('webrtc_answer', p));
  socket.on('webrtc_ice', (p) => relayWebRtcSignal('webrtc_ice', p));

  // Room-wide live chat (lobby & in-game) with verified level & admin tag
  socket.on('chat_message', (msg) => {
    const room = rooms.get(socket.data.roomCode);
    if (!room) return;
    const text = String(msg?.text || '').trim().slice(0, 120);
    if (!text) return;
    const m = room.members.find((x) => x.socketId === socket.id);
    const meta = clientMeta.get(socket.id);
    const isAdmin = isSocketAdmin(socket.id);
    pushRoomChat(room, {
      level: m?.level ?? meta?.level ?? Math.max(1, Number(msg?.level) || 1),
      author: m?.name ?? String(msg?.author || 'Player').slice(0, 14),
      text,
      isAdmin,
      color: isAdmin ? '#c084fc' : msg?.color || '#f5b942',
    });
  });

  // Lightweight per-client telemetry for the admin Live Rooms & Connected Now views (stored only, never broadcast)
  socket.on('client_telemetry', (payload) => {
    const ping = Math.max(0, Math.min(5000, Math.round(Number(payload?.ping) || 0)));
    const meta = clientMeta.get(socket.id);
    if (meta) {
      if (ping > 0) meta.ping = ping;
      if (payload?.source === 'itch' || payload?.source === 'web') meta.source = payload.source;
      if (payload?.callsign) meta.callsign = String(payload.callsign).trim().slice(0, 16);
      if (payload?.level) meta.level = Math.max(1, Number(payload.level) || 1);
    }
    const room = rooms.get(socket.data.roomCode);
    if (!room) return;
    const m = room.members.find((x) => x.socketId === socket.id);
    if (!m) return;
    m.ping = ping;
    if (payload?.level) m.level = Math.max(1, Number(payload.level) || 1);
    m.kills = Math.max(0, Math.min(9999, Math.round(Number(payload?.kills) || 0)));
    m.hp = typeof payload?.hp === 'number' ? Math.max(0, Math.min(250, Math.round(payload.hp))) : null;
  });

  // --------------------------------------------------------------------------
  // ADMIN / GOD MODE EVENTS — each event re-verifies the Supabase JWT against ADMIN_USER_ID
  // --------------------------------------------------------------------------
  const onAdmin = (event, handler) => {
    socket.on(event, async (payload, ack) => {
      const reply = typeof ack === 'function' ? ack : () => {};
      const ok = await verifyAdminToken(payload?.accessToken);
      if (!ok) {
        reply({ ok: false, error: 'Forbidden' });
        return;
      }
      try {
        reply((await handler(payload || {})) ?? { ok: true });
      } catch (err) {
        reply({ ok: false, error: String(err?.message || err) });
      }
    });
  };

  onAdmin('admin:join_room', (p) => {
    const code = String(p.roomCode || '').trim().toUpperCase();
    const room = rooms.get(code);
    if (!room) throw new Error('Room not found.');
    const isGhost = Boolean(p.ghost);
    const isSpec = isGhost || Boolean(p.spectate);
    if (socket.data.roomCode === code) return { ok: true, room: serializeRoom(room), ghost: isGhost };
    removeFromRoom(socket, 'left');

    const meta = clientMeta.get(socket.id);
    const ident = socketIdentity.get(socket.id);
    const member = sanitizeMember(
      socket,
      {
        name: ident?.username || p.name || meta?.callsign,
        level: Number(p.level) || meta?.level || 1,
        kit: p.kit || meta?.kit,
        skin: p.skin || meta?.skin,
      },
      'Paulo42006',
      true,
    );
    member.ghost = isGhost;
    member.spectator = isSpec;
    member.stickySpectate = isGhost;

    // Bridge hidden solo/bot room when Admin clicks GHOST or JOIN
    if (room.isHiddenSolo) {
      if (isGhost) {
        room.bridged = true;
        addMemberToRoom(socket, room, member, false, true);
        io.to(room.hostId).emit('solo_bridge_start', { silent: true, room: serializeRoom(room) });
        return { ok: true, room: serializeRoom(room), ghost: true };
      } else {
        // Promote solo match into a live bridged room so Admin can join/play/chat in real time!
        room.isHiddenSolo = false;
        room.bridged = true;
        const canSpawnLive = !isSpec && room.mode !== 'lms';
        member.liveSpawn = canSpawnLive;
        member.spectator = !canSpawnLive;
        addMemberToRoom(socket, room, member, true, !canSpawnLive);
        io.to(room.hostId).emit('solo_bridge_start', {
          silent: false,
          room: serializeRoom(room),
          spawnMember: canSpawnLive ? { ...member, isAdmin: true } : null,
        });
        return { ok: true, room: serializeRoom(room), ghost: false };
      }
    }

    // Normal public/private room
    const canSpawnLive = room.inMatch && !isSpec && room.mode !== 'lms';
    member.liveSpawn = canSpawnLive;
    addMemberToRoom(socket, room, member, !isGhost, !canSpawnLive);
    if (canSpawnLive) {
      io.to(room.hostId).emit('host_spawn_midmatch', { member: { ...member, isAdmin: true } });
    }
    return { ok: true, room: serializeRoom(room), ghost: isGhost };
  });

  onAdmin('admin:move_player', (p) => {
    const target = io.sockets.sockets.get(String(p.targetSocketId || ''));
    if (!target) throw new Error('Target player is not connected.');
    const rawDest = String(p.destinationRoomCode || 'ME').trim().toUpperCase();
    const destCode = rawDest === 'ME' ? socket.data.roomCode : rawDest;
    if (!destCode) throw new Error('Join or create a room first to pull players to you.');
    const dest = rooms.get(destCode);
    if (!dest) throw new Error('Destination room not found.');
    if (target.data.roomCode === destCode) return { ok: true };

    const prevRoom = rooms.get(target.data.roomCode);
    const prev = prevRoom?.members.find((m) => m.socketId === target.id);
    const ident = socketIdentity.get(target.id);
    const meta = clientMeta.get(target.id);
    removeFromRoom(target, 'moved');

    // Preserve the player's REAL level, callsign, kit, and skin (fixes Lv.1 default bug)
    const realLevel = Math.max(1, Number(prev?.level ?? meta?.level) || 1);
    const realName = prev?.name || ident?.username || meta?.callsign || 'Guest';
    const member = {
      socketId: target.id,
      name: String(realName).slice(0, 14),
      level: realLevel,
      kit: String(prev?.kit || meta?.kit || 'assault'),
      skin: prev?.skin || meta?.skin || { color: '#3d8bff', head: 'bandana', visor: 'none', weapon: 'default', backGear: 'none' },
      ready: dest.inMatch ? true : false,
      spectator: false,
      liveSpawn: false,
    };

    const banner = `You were moved to room ${dest.code} by ADMIN Paulo42006`;

    // Flow 2: Destination match is ALREADY IN PROGRESS
    if (dest.inMatch) {
      const spawnLive = dest.mode !== 'lms';
      member.liveSpawn = spawnLive;
      member.spectator = !spawnLive;
      // Tell target first so it cleanly resets out of any previous solo/online match
      target.emit('admin_moved', {
        room: serializeRoom(dest),
        reason: banner,
        banner,
        inMatch: true,
        spectating: !spawnLive,
      });
      addMemberToRoom(target, dest, member, false, !spawnLive);
      pushRoomChat(dest, {
        level: 0,
        author: 'SYSTEM',
        text: `${member.name} [Lv. ${member.level}] was pulled into the match by ADMIN Paulo42006.`,
        system: true,
      });
      if (spawnLive) {
        io.to(dest.hostId).emit('host_spawn_midmatch', {
          member: { ...member, isAdmin: isSocketAdmin(target.id) },
        });
      }
      return { ok: true };
    }

    // Flow 1: Destination is in Waiting Room
    target.emit('admin_moved', {
      room: serializeRoom(dest),
      reason: banner,
      banner,
      inMatch: false,
      spectating: false,
    });
    addMemberToRoom(target, dest, member, false, false);
    pushRoomChat(dest, {
      level: 0,
      author: 'SYSTEM',
      text: `${member.name} [Lv. ${member.level}] was moved to the room by ADMIN Paulo42006.`,
      system: true,
    });
    return { ok: true };
  });

  onAdmin('admin:room_chat', (p) => {
    const code = String(p.roomCode || '').trim().toUpperCase();
    const message = String(p.message || '').trim().slice(0, 120);
    if (!message) throw new Error('Message is empty.');
    const room = rooms.get(code);
    if (!room) throw new Error('Room not found.');
    const meta = clientMeta.get(socket.id);
    const level = Math.max(1, Number(p.level) || meta?.level || 1);
    pushRoomChat(room, {
      level,
      author: 'Paulo42006',
      text: message,
      isAdmin: true,
      color: '#c084fc',
    });
    return { ok: true, chatLog: (room.chatLog || []).slice(-20) };
  });

  onAdmin('admin:kick_player', (p) => {
    const reason = String(p.reason || 'Removed by an admin.').slice(0, 120);
    const targets = new Map();
    const bySocket = io.sockets.sockets.get(String(p.targetSocketId || ''));
    if (bySocket) targets.set(bySocket.id, bySocket);
    const userSet = p.targetUserId ? userSockets.get(String(p.targetUserId)) : null;
    if (userSet) {
      for (const sid of userSet) {
        const s = io.sockets.sockets.get(sid);
        if (s) targets.set(sid, s);
      }
    }
    targets.delete(socket.id);
    for (const t of targets.values()) {
      const hadRoom = Boolean(t.data.roomCode);
      t.emit('admin_kicked', { reason, disconnect: !hadRoom });
      removeFromRoom(t, 'kicked');
      if (!hadRoom) {
        setTimeout(() => t.disconnect(true), 120);
      }
    }
    return { ok: true, kicked: targets.size };
  });

  onAdmin('admin:announce', (p) => {
    const message = String(p.message || '').trim().slice(0, 160);
    if (!message) throw new Error('Message is empty.');
    const code = String(p.roomCode || 'ALL').trim().toUpperCase();
    // Strictly anonymized payload — never expose personal admin username in public broadcasts
    const payload = { message, from: 'MESSAGE FROM ADMIN', at: Date.now() };
    if (code === 'ALL') io.emit('admin_announce', payload);
    else if (rooms.has(code)) io.to(code).emit('admin_announce', payload);
    else throw new Error('Room not found.');
    return { ok: true };
  });

  const relayMatchCmd = (p, cmd) => {
    const room = rooms.get(String(p.roomCode || '').trim().toUpperCase());
    if (!room) throw new Error('Room not found.');
    if (!room.inMatch) throw new Error('Room is not in a live match.');
    io.to(room.hostId).emit('admin_match_cmd', { cmd });
    return { ok: true };
  };
  onAdmin('admin:trigger_nuke', (p) => relayMatchCmd(p, 'nuke'));
  onAdmin('admin:force_end_round', (p) => relayMatchCmd(p, 'end_round'));

  // Ask a target account's open clients to re-hydrate from Supabase after an admin edit
  onAdmin('admin:refresh_user', (p) => {
    const set = userSockets.get(String(p.targetUserId || ''));
    if (set) for (const sid of set) io.to(sid).emit('admin_refresh_profile');
    return { ok: true };
  });

  socket.on('disconnect', () => {
    clientMeta.delete(socket.id);
    detachPresence(socket.id);
    removeFromRoom(socket, 'disconnect');
  });
});

// ----------------------------------------------------------------------------
// Phase 1 Modular API Routes: Unified Inbox (Gifts/Requests/Updates) & Bunker
// ----------------------------------------------------------------------------
function extractBearerToken(req) {
  const auth = String(req?.headers?.authorization || '');
  return auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
}

/** @type {Map<string, { user: { userId: string; username?: string } | null; until: number }>} */
const verifiedJwtUserCache = new Map();

async function verifyUserToken(token) {
  if (typeof token !== 'string' || token.length < 20 || token.length > 4096) return null;
  if (!SUPABASE_URL || !SUPABASE_KEY) return null;
  const now = Date.now();
  const cached = verifiedJwtUserCache.get(token);
  if (cached && cached.until > now) return cached.user;

  let resolved = null;
  try {
    const resp = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
      headers: { Authorization: `Bearer ${token}`, apikey: SUPABASE_KEY },
    });
    if (resp.ok) {
      const u = await resp.json();
      if (u && typeof u.id === 'string' && u.id.trim()) {
        const metaName =
          typeof u.user_metadata?.username === 'string' ? u.user_metadata.username.trim().slice(0, 24) : undefined;
        resolved = { userId: u.id.trim(), username: metaName };
      }
    }
  } catch {
    resolved = null;
  }

  let until = now + (resolved ? 60_000 : 10_000);
  const exp = jwtExpMs(token);
  if (exp) until = Math.min(until, exp);
  if (verifiedJwtUserCache.size > 500) verifiedJwtUserCache.clear();
  verifiedJwtUserCache.set(token, { user: resolved, until });
  return resolved;
}

/** Bounded fallback Strekas ledger (used only when SUPABASE_SERVICE_ROLE_KEY is unset). */
const MAX_MEM_BALANCES = 2000;
const memEconomyBalances = new Map();
/** Per-user async mutex to guarantee atomic Streka balance debits/credits. */
const economyUserLocks = new Map();

function withEconomyLock(userId, fn) {
  const prev = economyUserLocks.get(userId) || Promise.resolve();
  const run = prev.then(fn, fn);
  const cleanup = run.finally(() => {
    if (economyUserLocks.get(userId) === cleanup) economyUserLocks.delete(userId);
  });
  economyUserLocks.set(userId, cleanup);
  return run;
}

function setMemBalance(userId, val) {
  const clean = Math.max(0, Math.round(Number(val) || 0));
  if (memEconomyBalances.has(userId)) memEconomyBalances.delete(userId);
  memEconomyBalances.set(userId, clean);
  if (memEconomyBalances.size > MAX_MEM_BALANCES) {
    const oldest = memEconomyBalances.keys().next().value;
    if (oldest !== undefined) memEconomyBalances.delete(oldest);
  }
  return clean;
}

async function fetchSupabaseBalance(userId, authBearer) {
  if (!SUPABASE_URL || !SUPABASE_KEY || !authBearer) return null;
  const headers = { apikey: SUPABASE_SERVICE_ROLE_KEY || SUPABASE_KEY, Authorization: `Bearer ${authBearer}` };
  try {
    const invResp = await fetch(
      `${SUPABASE_URL}/rest/v1/player_inventory?user_id=eq.${encodeURIComponent(userId)}&select=strekas&limit=1`,
      { headers },
    );
    if (invResp.ok) {
      const rows = await invResp.json();
      if (Array.isArray(rows) && rows[0] && rows[0].strekas != null) {
        const n = Number(rows[0].strekas);
        if (Number.isFinite(n)) return Math.max(0, Math.round(n));
      }
    }
    const profResp = await fetch(
      `${SUPABASE_URL}/rest/v1/profiles?id=eq.${encodeURIComponent(userId)}&select=coins&limit=1`,
      { headers },
    );
    if (profResp.ok) {
      const rows = await profResp.json();
      if (Array.isArray(rows) && rows[0] && rows[0].coins != null) {
        const n = Number(rows[0].coins);
        if (Number.isFinite(n)) return Math.max(0, Math.round(n));
      }
    }
  } catch {
    /* ignore */
  }
  return null;
}

async function writeSupabaseBalance(userId, newBalance, authBearer) {
  if (!SUPABASE_URL || !SUPABASE_KEY || !authBearer) return false;
  const headers = {
    'Content-Type': 'application/json',
    apikey: SUPABASE_SERVICE_ROLE_KEY || SUPABASE_KEY,
    Authorization: `Bearer ${authBearer}`,
    Prefer: 'return=minimal',
  };
  let anyOk = false;
  try {
    const r1 = await fetch(
      `${SUPABASE_URL}/rest/v1/player_inventory?user_id=eq.${encodeURIComponent(userId)}`,
      { method: 'PATCH', headers, body: JSON.stringify({ strekas: newBalance }) },
    );
    if (r1.ok) anyOk = true;
  } catch {
    /* ignore */
  }
  try {
    const r2 = await fetch(
      `${SUPABASE_URL}/rest/v1/profiles?id=eq.${encodeURIComponent(userId)}`,
      { method: 'PATCH', headers, body: JSON.stringify({ coins: newBalance }) },
    );
    if (r2.ok) anyOk = true;
  } catch {
    /* ignore */
  }
  return anyOk;
}

const sharedEconomy = {
  async getBalance(userId, userToken) {
    if (!userId) return null;
    const bearer = SUPABASE_SERVICE_ROLE_KEY || userToken || '';
    if (bearer) {
      const sbBal = await fetchSupabaseBalance(userId, bearer);
      if (sbBal !== null) return setMemBalance(userId, sbBal);
    }
    if (memEconomyBalances.has(userId)) return memEconomyBalances.get(userId);
    return 500;
  },

  async adjustBalance(userId, delta, opts = {}) {
    const cleanDelta = Math.round(Number(delta));
    if (!userId || !Number.isFinite(cleanDelta)) {
      return { ok: false, balance: 0, error: 'Invalid balance adjustment.' };
    }
    return withEconomyLock(userId, async () => {
      const bearer = SUPABASE_SERVICE_ROLE_KEY || opts.userToken || '';
      let current = null;
      if (bearer) {
        current = await fetchSupabaseBalance(userId, bearer);
      }
      if (current === null) {
        current = memEconomyBalances.has(userId) ? memEconomyBalances.get(userId) : 500;
      }
      const next = current + cleanDelta;
      if (next < 0) {
        return { ok: false, balance: current, error: 'Insufficient Strekas balance.' };
      }
      if (bearer) {
        await writeSupabaseBalance(userId, next, bearer);
      }
      setMemBalance(userId, next);
      return { ok: true, balance: next };
    });
  },

  async getProfileSummary(userId) {
    if (!userId) return null;
    // Check live connected sockets first for freshest username/level
    const sids = userSockets.get(userId);
    if (sids) {
      for (const sid of sids) {
        const ident = socketIdentity.get(sid);
        const meta = clientMeta.get(sid);
        if (ident) {
          return {
            userId,
            username: ident.username || meta?.callsign || 'Operator',
            level: Math.max(1, Number(meta?.level) || 1),
          };
        }
      }
    }
    if (SUPABASE_URL && SUPABASE_KEY) {
      try {
        const resp = await fetch(
          `${SUPABASE_URL}/rest/v1/profiles?id=eq.${encodeURIComponent(userId)}&select=id,username,level&limit=1`,
          {
            headers: {
              apikey: SUPABASE_SERVICE_ROLE_KEY || SUPABASE_KEY,
              Authorization: `Bearer ${SUPABASE_SERVICE_ROLE_KEY || SUPABASE_KEY}`,
            },
          },
        );
        if (resp.ok) {
          const rows = await resp.json();
          if (Array.isArray(rows) && rows[0]) {
            return {
              userId: String(rows[0].id || userId),
              username: String(rows[0].username || 'Operator'),
              level: Math.max(1, Number(rows[0].level) || 1),
            };
          }
        }
      } catch {
        /* fallback */
      }
    }
    const tel = lastSeenNetInfo.get(`user:${userId}`);
    if (tel) {
      return { userId, username: tel.displayName || 'Operator', level: 1 };
    }
    return null;
  },
};

const sharedRouteDeps = {
  io,
  userSockets,
  socketIdentity,
  verifyAdminToken,
  verifyUserToken,
  extractBearerToken,
  supabase: {
    url: SUPABASE_URL,
    serviceKey: SUPABASE_SERVICE_ROLE_KEY,
    key: SUPABASE_KEY,
    configured: Boolean(SUPABASE_URL && SUPABASE_KEY),
    hasServiceRole: Boolean(SUPABASE_URL && SUPABASE_SERVICE_ROLE_KEY),
  },
  economy: sharedEconomy,
};

registerInboxRoutes(app, sharedRouteDeps);
registerBunkerRoutes(app, sharedRouteDeps);

httpServer.listen(PORT, () => {
  console.log(`[streka-server] listening on http://localhost:${PORT} (CORS: ${CLIENT_ORIGIN})`);
});
