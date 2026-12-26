import cors from 'cors';
import express from 'express';
import { createServer } from 'node:http';
import { Server } from 'socket.io';

const PORT = Number(process.env.PORT) || 3001;
const CLIENT_ORIGIN = process.env.CLIENT_ORIGIN || '*';
const MAX_ROOM_PLAYERS = 6;
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

const app = express();
app.use(cors({ origin: CLIENT_ORIGIN === '*' ? true : CLIENT_ORIGIN.split(',').map((s) => s.trim()) }));

app.get('/health', (_req, res) => {
  res.json({
    ok: true,
    service: 'streka-server',
    rooms: rooms.size,
    uptimeSec: Math.round(process.uptime()),
  });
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
    })),
  };
}

function broadcastRoom(room) {
  io.to(room.code).emit('room_update', serializeRoom(room));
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
    room.inMatch = false;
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
      text: `${member.name} ${reason === 'disconnect' ? 'disconnected' : 'left the room'}.`,
      system: true,
    });
  }
  io.to(code).emit('player_left', { socketId: socket.id });
  broadcastRoom(room);
}

io.on('connection', (socket) => {
  socket.on('ping_req', (ts, ack) => {
    if (typeof ack === 'function') ack(ts);
  });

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
    /** @type {Room} */
    const room = {
      code,
      hostId: socket.id,
      mode: String(payload?.mode || 'tdm'),
      map: String(payload?.map || 'industrial'),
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
    if (typeof payload?.fillBots === 'boolean') room.fillBots = payload.fillBots;
    broadcastRoom(room);
  });

  socket.on('start_match', (payload) => {
    const room = rooms.get(socket.data.roomCode);
    if (!room || room.hostId !== socket.id) return;
    room.inMatch = true;
    const resolvedMap = String(payload?.resolvedMap || room.map);
    io.to(room.code).emit('match_started', {
      room: serializeRoom(room),
      resolvedMap,
      roster: payload?.roster || [],
    });
    broadcastRoom(room);
  });

  socket.on('end_match_lobby', () => {
    const room = rooms.get(socket.data.roomCode);
    if (!room || room.hostId !== socket.id) return;
    room.inMatch = false;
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

  socket.on('disconnect', () => {
    removeFromRoom(socket, 'disconnect');
  });
});

httpServer.listen(PORT, () => {
  console.log(`[streka-server] listening on http://localhost:${PORT} (CORS: ${CLIENT_ORIGIN})`);
});
