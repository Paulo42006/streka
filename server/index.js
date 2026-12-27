import cors from 'cors';
import express from 'express';
import { createServer } from 'node:http';
import { Server } from 'socket.io';

const PORT = Number(process.env.PORT) || 3001;
const CLIENT_ORIGIN = process.env.CLIENT_ORIGIN || '*';
const SUPABASE_URL = (process.env.SUPABASE_URL || '').trim().replace(/\/+$/, '');
const SUPABASE_KEY = (process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_ANON_KEY || '').trim();
/** Supabase auth UUID of the single admin account (Paulo42006). Admin features fail closed when unset. */
const ADMIN_USER_ID = (process.env.ADMIN_USER_ID || '').trim().toLowerCase();
const MAX_ROOM_PLAYERS = 6;
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

const app = express();
app.use(cors({ origin: CLIENT_ORIGIN === '*' ? true : CLIENT_ORIGIN.split(',').map((s) => s.trim()) }));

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

function buildAdminStats() {
  const roomList = [...rooms.values()].map((r) => ({
    code: r.code,
    mode: r.mode,
    map: r.map,
    duration: r.duration || 60,
    inMatch: r.inMatch,
    fillBots: r.fillBots,
    players: r.members.map((m) => {
      const ident = socketIdentity.get(m.socketId);
      const meta = clientMeta.get(m.socketId);
      return {
        socketId: m.socketId,
        userId: ident?.userId ?? null,
        callsign: m.name,
        isGuest: !ident,
        level: m.level,
        ping: m.ping || meta?.ping || 0,
        kit: m.kit,
        kills: m.kills ?? 0,
        hp: typeof m.hp === 'number' ? m.hp : null,
        isHost: m.socketId === r.hostId,
        spectator: Boolean(m.spectator),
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
    const isAdmin = Boolean(ADMIN_USER_ID && userId && userId.toLowerCase() === ADMIN_USER_ID);
    const callsign =
      member?.name ||
      ident?.username ||
      (meta?.callsign ? meta.callsign : isGuest ? 'Guest' : 'Operator');

    connectedClients.push({
      socketId: sock.id,
      userId,
      callsign,
      isGuest,
      isAdmin,
      source: meta?.source === 'itch' ? 'itch' : 'web',
      connectedAt: new Date(meta?.connectedAt || Date.now()).toISOString(),
      ping: member?.ping || meta?.ping || 0,
      status: room ? 'IN_ROOM' : 'LOBBY',
      roomCode: room ? room.code : null,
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
 *   skin: { color: string; head: string; visor: string; weapon: string };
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
 *   skin: { color: string; head: string; visor: string; weapon: string };
 * }>}
 */
const clientMeta = new Map();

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

function serializeRoom(room) {
  return {
    code: room.code,
    hostId: room.hostId,
    mode: room.mode,
    map: room.map,
    duration: room.duration || 60,
    fillBots: room.fillBots,
    inMatch: room.inMatch,
    players: room.members.map((m) => ({
      socketId: m.socketId,
      name: m.name,
      level: m.level,
      kit: m.kit,
      skin: m.skin,
      ready: m.ready,
      isHost: m.socketId === room.hostId,
      spectator: Boolean(m.spectator),
    })),
  };
}

function broadcastRoom(room) {
  io.to(room.code).emit('room_update', serializeRoom(room));
}

/** Adds a member to a room (admin paths bypass code/lock/cap). Mid-match joiners spectate the live match. */
function addMemberToRoom(sock, room, member, announce = true) {
  if (room.inMatch) member.spectator = true;
  room.members.push(member);
  sock.data.roomCode = room.code;
  sock.join(room.code);
  if (announce) {
    io.to(room.code).emit('chat_message', {
      level: 0,
      author: 'SYSTEM',
      text: `${member.name} [Lv. ${member.level}] joined the room.`,
      system: true,
    });
  }
  broadcastRoom(room);
  if (room.inMatch && room.matchInfo) {
    sock.emit('match_started', { room: serializeRoom(room), ...room.matchInfo });
  }
}

function resetRoomAfterMatch(room) {
  room.inMatch = false;
  room.matchInfo = null;
  for (const m of room.members) {
    if (!m.stickySpectate) m.spectator = false;
  }
}

function sanitizeMember(socket, payload, fallbackName) {
  return {
    socketId: socket.id,
    name: String(payload?.name || fallbackName || 'Player_1').slice(0, 14),
    level: Math.max(1, Number(payload?.level) || 1),
    kit: String(payload?.kit || 'assault'),
    skin: payload?.skin || { color: '#3d8bff', head: 'bandana', visor: 'none', weapon: 'default' },
    ready: true,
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

  if (room.members.length === 0) {
    rooms.delete(code);
    return;
  }

  if (wasHost && room.inMatch) {
    // Host was running the active match simulation; cleanly return remaining players to room lobby
    resetRoomAfterMatch(room);
    room.hostId = room.members[0].socketId;
    io.to(code).emit('match_aborted', { reason: 'Host disconnected. Returned to room lobby.' });
    broadcastRoom(room);
    return;
  }

  if (wasHost) {
    room.hostId = room.members[0].socketId;
  }

  if (member) {
    io.to(code).emit('chat_message', {
      level: 0,
      author: 'SYSTEM',
      text: `${member.name} ${
        reason === 'disconnect'
          ? 'disconnected'
          : reason === 'kicked'
            ? 'was removed by an admin'
            : reason === 'moved'
              ? 'was moved to another room'
              : 'left the room'
      }.`,
      system: true,
    });
  }
  io.to(code).emit('player_left', { socketId: socket.id });
  broadcastRoom(room);
}

io.on('connection', (socket) => {
  clientMeta.set(socket.id, {
    connectedAt: Date.now(),
    callsign: '',
    source: detectSocketSource(socket),
    ping: 0,
    level: 1,
    kit: 'assault',
    skin: { color: '#3d8bff', head: 'bandana', visor: 'none', weapon: 'default' },
  });

  socket.on('ping_req', (payload, ack) => {
    const isObj = payload && typeof payload === 'object';
    const ts = isObj ? payload.t0 : payload;
    if (isObj && typeof payload.ping === 'number') {
      const p = Math.max(0, Math.min(5000, Math.round(payload.ping)));
      const meta = clientMeta.get(socket.id);
      if (meta) meta.ping = p;
      const room = rooms.get(socket.data.roomCode);
      const member = room?.members.find((x) => x.socketId === socket.id);
      if (member) member.ping = p;
    }
    if (typeof ack === 'function') ack(ts);
  });

  socket.on('client_hello', (payload) => {
    const meta = clientMeta.get(socket.id);
    if (!meta) return;
    if (payload?.source === 'itch' || payload?.source === 'web') meta.source = payload.source;
    if (payload?.callsign) meta.callsign = String(payload.callsign).trim().slice(0, 16);
    if (payload?.level) meta.level = Math.max(1, Number(payload.level) || 1);
    if (payload?.kit) meta.kit = String(payload.kit).slice(0, 20);
    if (payload?.skin && typeof payload.skin === 'object') meta.skin = payload.skin;
    if (typeof payload?.ping === 'number' && payload.ping > 0) {
      meta.ping = Math.max(0, Math.min(5000, Math.round(payload.ping)));
    }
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
      if (payload?.source === 'itch' || payload?.source === 'web') meta.source = payload.source;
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
  // Private Rooms & Host-Authoritative Match Flow (Untouched)
  // --------------------------------------------------------------------------
  socket.on('create_room', (payload, ack) => {
    removeFromRoom(socket);
    const code = makeCode();
    const member = {
      socketId: socket.id,
      name: String(payload?.name || 'Player_1').slice(0, 14),
      level: Math.max(1, Number(payload?.level) || 1),
      kit: String(payload?.kit || 'assault'),
      skin: payload?.skin || { color: '#ff3b47', head: 'bandana', visor: 'none', weapon: 'default' },
      ready: true,
    };
    const meta = clientMeta.get(socket.id);
    if (meta) {
      meta.callsign = member.name;
      meta.level = member.level;
      meta.kit = member.kit;
      meta.skin = member.skin;
    }
    const rawDur = Number(payload?.duration);
    const duration = rawDur === 90 || rawDur === 120 ? rawDur : 60;
    /** @type {Room} */
    const room = {
      code,
      hostId: socket.id,
      mode: String(payload?.mode || 'tdm'),
      map: String(payload?.map || 'industrial'),
      duration,
      fillBots: payload?.fillBots !== false,
      inMatch: false,
      members: [member],
    };
    rooms.set(code, room);
    socket.data.roomCode = code;
    socket.join(code);
    const dto = serializeRoom(room);
    if (typeof ack === 'function') ack({ ok: true, room: dto });
    broadcastRoom(room);
  });

  socket.on('join_room', (payload, ack) => {
    const code = String(payload?.code || '').trim().toUpperCase();
    const room = rooms.get(code);
    if (!room) {
      if (typeof ack === 'function') ack({ ok: false, error: 'Room not found.' });
      return;
    }
    if (room.inMatch) {
      if (typeof ack === 'function') ack({ ok: false, error: 'Match already in progress.' });
      return;
    }
    if (room.members.length >= MAX_ROOM_PLAYERS) {
      if (typeof ack === 'function') ack({ ok: false, error: 'Room is full (max 6 players).' });
      return;
    }

    removeFromRoom(socket);
    const member = {
      socketId: socket.id,
      name: String(payload?.name || 'Player_1').slice(0, 14),
      level: Math.max(1, Number(payload?.level) || 1),
      kit: String(payload?.kit || 'assault'),
      skin: payload?.skin || { color: '#3d8bff', head: 'bandana', visor: 'none', weapon: 'default' },
      ready: true,
    };
    const meta = clientMeta.get(socket.id);
    if (meta) {
      meta.callsign = member.name;
      meta.level = member.level;
      meta.kit = member.kit;
      meta.skin = member.skin;
    }
    room.members.push(member);
    socket.data.roomCode = code;
    socket.join(code);

    const dto = serializeRoom(room);
    if (typeof ack === 'function') ack({ ok: true, room: dto });
    io.to(code).emit('chat_message', {
      level: 0,
      author: 'SYSTEM',
      text: `${member.name} [Lv. ${member.level}] joined the room.`,
      system: true,
    });
    broadcastRoom(room);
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
    if (payload?.mode) room.mode = String(payload.mode);
    if (payload?.map) room.map = String(payload.map);
    if (payload?.duration === 60 || payload?.duration === 90 || payload?.duration === 120) {
      room.duration = payload.duration;
    }
    if (typeof payload?.fillBots === 'boolean') room.fillBots = payload.fillBots;
    broadcastRoom(room);
  });

  socket.on('start_match', (payload) => {
    const room = rooms.get(socket.data.roomCode);
    if (!room || room.hostId !== socket.id) return;
    room.inMatch = true;
    const resolvedMap = String(payload?.resolvedMap || room.map);
    room.matchInfo = { resolvedMap, roster: payload?.roster || [] };
    io.to(room.code).emit('match_started', {
      room: serializeRoom(room),
      resolvedMap,
      roster: room.matchInfo.roster,
    });
    broadcastRoom(room);
  });

  socket.on('end_match_lobby', () => {
    const room = rooms.get(socket.data.roomCode);
    if (!room || room.hostId !== socket.id) return;
    resetRoomAfterMatch(room);
    io.to(room.code).emit('return_to_room', serializeRoom(room));
    broadcastRoom(room);
  });

  // Client -> Host: player input commands
  socket.on('player_input', (cmd) => {
    const room = rooms.get(socket.data.roomCode);
    if (!room || !room.inMatch || socket.id === room.hostId) return;
    io.to(room.hostId).emit('remote_input', { socketId: socket.id, cmd });
  });

  // Host -> Clients: throttled authoritative world snapshot (~25 Hz)
  socket.on('world_state', (snap) => {
    const room = rooms.get(socket.data.roomCode);
    if (!room || !room.inMatch || socket.id !== room.hostId) return;
    socket.to(room.code).volatile.emit('world_state', snap);
  });

  // Host -> Clients: reliable combat / FX events (shots, hits, kills, pickups, explosions)
  socket.on('world_events', (events) => {
    const room = rooms.get(socket.data.roomCode);
    if (!room || !room.inMatch || socket.id !== room.hostId) return;
    socket.to(room.code).emit('world_events', events);
  });

  // Room-wide live chat (lobby & in-game) with level tag
  socket.on('chat_message', (msg) => {
    const room = rooms.get(socket.data.roomCode);
    if (!room) return;
    const text = String(msg?.text || '').trim().slice(0, 90);
    if (!text) return;
    const m = room.members.find((x) => x.socketId === socket.id);
    io.to(room.code).emit('chat_message', {
      level: m?.level ?? Math.max(1, Number(msg?.level) || 1),
      author: m?.name ?? String(msg?.author || 'Player').slice(0, 14),
      text,
      color: msg?.color || '#f5b942',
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
    }
    const room = rooms.get(socket.data.roomCode);
    if (!room) return;
    const m = room.members.find((x) => x.socketId === socket.id);
    if (!m) return;
    m.ping = ping;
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
    if (socket.data.roomCode === code) return { ok: true, room: serializeRoom(room) };
    removeFromRoom(socket, 'left');
    const member = sanitizeMember(socket, p, 'Admin');
    member.spectator = Boolean(p.spectate);
    member.stickySpectate = Boolean(p.spectate);
    addMemberToRoom(socket, room, member, !p.spectate);
    return { ok: true, room: serializeRoom(room) };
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
    const member = prev
      ? { socketId: target.id, name: prev.name, level: prev.level, kit: prev.kit, skin: prev.skin, ready: true }
      : sanitizeMember(
          target,
          { name: ident?.username || meta?.callsign, level: meta?.level, kit: meta?.kit, skin: meta?.skin },
          ident?.username || meta?.callsign || 'Guest',
        );
    // Tell the target first so it leaves any running match before the destination's match_started arrives
    target.emit('admin_moved', { room: serializeRoom(dest), reason: `Moved to room ${dest.code} by an admin.` });
    addMemberToRoom(target, dest, member);
    return { ok: true };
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
    if (code === 'ALL') io.emit('admin_announce', { message });
    else if (rooms.has(code)) io.to(code).emit('admin_announce', { message });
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

httpServer.listen(PORT, () => {
  console.log(`[streka-server] listening on http://localhost:${PORT} (CORS: ${CLIENT_ORIGIN})`);
});
