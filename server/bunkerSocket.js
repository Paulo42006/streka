// ============================================================================
// STREKA BUNKER — Phase 2 Real-Time Visits, Live Layout Sync & Friendly Sparring
// Exported contract: registerBunkerSocket(io, deps)
//
// Strictly isolated from competitive match rooms (`rooms` Map), WebRTC P2P
// match transport, telemetry, and Phase 1 REST APIs.
// ============================================================================

const MAX_VISITORS_PER_BUNKER = 12;
const MAX_ACTIVE_BUNKER_ROOMS = 2000;
const STATE_MIN_INTERVAL_MS = 30; // ~33 Hz max per-socket relay cap
const SHOT_MIN_INTERVAL_MS = 35; // ~28 Hz max per-socket shot relay cap (supports flamer/smg streams)
const SPAR_HIT_WINDOW_MS = 1000;
const SPAR_HIT_MAX_PER_WINDOW = 36; // allows shotgun multi-pellet bursts, blocks DoS flood

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const GUEST_ID_RE = /^[a-zA-Z0-9_-]{6,64}$/;
const VALID_FLOORS = new Set([-1, 1, 2]);
const VALID_WEAPONS = new Set([
  'ar',
  'pistol',
  'smg',
  'lpistol',
  'sniper',
  'mpistol',
  'shotgun',
  'revolver',
  'deagle',
  'dmr',
  'lmg',
  'knife',
  'gl',
  'flamer',
  'rpg',
]);

const DEFAULT_SKIN = Object.freeze({
  color: '#3d8bff',
  head: 'bandana',
  visor: 'none',
  weapon: 'default',
  backGear: 'none',
});

function normalizeOwnerUserId(raw) {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed || trimmed.toLowerCase().startsWith('guest_')) return '';
  return UUID_RE.test(trimmed) ? trimmed.toLowerCase() : '';
}

function sanitizeGuestId(raw) {
  if (typeof raw !== 'string') return null;
  const s = raw.trim().slice(0, 64);
  return GUEST_ID_RE.test(s) ? s : null;
}

function sanitizeCallsign(raw, fallback = 'Guest') {
  if (typeof raw !== 'string') return fallback;
  const clean = raw.trim().replace(/[\r\n\t]+/g, ' ').slice(0, 24);
  return clean || fallback;
}

function sanitizeFloor(raw, fallback = 1) {
  const n = Number(raw);
  return VALID_FLOORS.has(n) ? n : fallback;
}

function sanitizeWeaponId(raw, fallback = 'ar') {
  if (typeof raw !== 'string') return fallback;
  const w = raw.trim().toLowerCase();
  return VALID_WEAPONS.has(w) ? w : fallback;
}

function sanitizeSkin(raw) {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_SKIN };
  const cleanStr = (val, fallback) => {
    if (typeof val !== 'string') return fallback;
    const s = val.trim().slice(0, 32);
    return s || fallback;
  };
  return {
    color: cleanStr(raw.color, DEFAULT_SKIN.color),
    head: cleanStr(raw.head, DEFAULT_SKIN.head),
    visor: cleanStr(raw.visor, DEFAULT_SKIN.visor),
    weapon: cleanStr(raw.weapon, DEFAULT_SKIN.weapon),
    backGear: cleanStr(raw.backGear, DEFAULT_SKIN.backGear),
  };
}

function clampFinite(val, min, max, fallback = 0) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function serializeVisitor(v) {
  return {
    socketId: v.socketId,
    userId: v.userId,
    guestId: v.guestId,
    callsign: v.callsign,
    level: v.level,
    skin: v.skin,
    floor: v.floor,
    weaponId: v.weaponId,
    sparring: v.sparring,
    isOwner: v.isOwner,
    isAdmin: v.isAdmin,
  };
}

function bunkerRoomName(ownerKey) {
  return `bunker:${ownerKey}`;
}

/**
 * Registers Socket.io listeners for real-time Bunker visits, layout broadcast,
 * and server-verified no-stakes friendly sparring.
 *
 * @param {import('socket.io').Server} io
 * @param {{
 *   socketIdentity?: Map<string, { userId: string; username: string }>;
 *   clientMeta?: Map<string, { callsign?: string; level?: number; guestId?: string; skin?: object }>;
 *   isSocketAdmin?: (socketId: string) => boolean;
 * }} deps
 */
export function registerBunkerSocket(io, deps = {}) {
  const socketIdentity = deps.socketIdentity;
  const clientMeta = deps.clientMeta;
  const isSocketAdmin = typeof deps.isSocketAdmin === 'function' ? deps.isSocketAdmin : () => false;

  /** @type {Map<string, Map<string, ReturnType<typeof serializeVisitor>>>} ownerUserId -> (socketId -> visitor) */
  const bunkerRooms = new Map();
  /** @type {Map<string, string>} socketId -> ownerUserId */
  const socketBunkerMap = new Map();
  /** @type {Map<string, number>} socketId -> last accepted bunker:state timestamp */
  const lastStateAt = new Map();
  /** @type {Map<string, number>} socketId -> last accepted bunker:shot timestamp */
  const lastShotAt = new Map();
  /** @type {Map<string, { start: number; count: number }>} socketId -> spar hit burst window */
  const sparHitWindow = new Map();

  function leaveCurrentBunker(socket) {
    const sid = socket.id;
    lastStateAt.delete(sid);
    lastShotAt.delete(sid);
    sparHitWindow.delete(sid);

    const ownerKey = socketBunkerMap.get(sid);
    if (!ownerKey) return false;
    socketBunkerMap.delete(sid);

    const roomName = bunkerRoomName(ownerKey);
    socket.leave(roomName);

    const roomMap = bunkerRooms.get(ownerKey);
    if (roomMap) {
      roomMap.delete(sid);
      if (roomMap.size === 0) {
        bunkerRooms.delete(ownerKey);
      } else {
        // Use io.to(roomName) after socket.leave(roomName) so this also notifies peers during disconnect.
        io.to(roomName).emit('bunker:visitor_left', { socketId: sid });
      }
    }
    return true;
  }

  function broadcastBunkerLayoutUpdate(ownerUserId, bunker) {
    const ownerKey = normalizeOwnerUserId(ownerUserId);
    if (!ownerKey || !bunker || typeof bunker !== 'object') return false;
    if (!bunkerRooms.has(ownerKey)) return false;
    io.to(bunkerRoomName(ownerKey)).emit('bunker:layout_updated', {
      ownerUserId: ownerKey,
      bunker,
    });
    return true;
  }

  function getBunkerVisitorCount(ownerUserId) {
    const ownerKey = normalizeOwnerUserId(ownerUserId);
    if (!ownerKey) return 0;
    return bunkerRooms.get(ownerKey)?.size || 0;
  }

  io.on('connection', (socket) => {
    // 1. Join a Bunker room (max 12 visitors, safe hangout with sparring=false by default)
    socket.on('bunker:join', (payload, ack) => {
      const reply = (res) => {
        if (typeof ack === 'function') ack(res);
      };

      const ownerKey = normalizeOwnerUserId(payload?.ownerUserId);
      if (!ownerKey) {
        reply({ ok: false, visitors: [], error: 'Invalid bunker owner ID.' });
        return;
      }

      // Leave any previously occupied bunker room first
      leaveCurrentBunker(socket);

      let roomMap = bunkerRooms.get(ownerKey);
      if (!roomMap) {
        if (bunkerRooms.size >= MAX_ACTIVE_BUNKER_ROOMS) {
          reply({ ok: false, visitors: [], error: 'Bunker room limit reached. Try again shortly.' });
          return;
        }
        roomMap = new Map();
        bunkerRooms.set(ownerKey, roomMap);
      } else if (!roomMap.has(socket.id) && roomMap.size >= MAX_VISITORS_PER_BUNKER) {
        reply({ ok: false, visitors: [], error: `Bunker is full (max ${MAX_VISITORS_PER_BUNKER} visitors).` });
        return;
      }

      const ident = socketIdentity?.get(socket.id) || null;
      const meta = clientMeta?.get(socket.id) || null;
      const userId = ident?.userId ? String(ident.userId).trim() : null;
      const guestId = userId ? null : sanitizeGuestId(payload?.guestId) || sanitizeGuestId(meta?.guestId);
      const isOwner = Boolean(userId && userId.toLowerCase() === ownerKey);
      const isAdmin = Boolean(isSocketAdmin(socket.id));

      const fallbackName = sanitizeCallsign(ident?.username || meta?.callsign, userId ? 'Operator' : 'Guest');
      const callsign = sanitizeCallsign(payload?.callsign, fallbackName);
      const rawLevel = Number(payload?.level ?? meta?.level);
      const level = Number.isFinite(rawLevel) ? Math.max(1, Math.min(999, Math.floor(rawLevel))) : 1;
      const floor = sanitizeFloor(payload?.floor, 1);
      const weaponId = sanitizeWeaponId(payload?.weaponId, 'ar');
      const skin = sanitizeSkin(payload?.skin || meta?.skin);

      const visitor = {
        socketId: socket.id,
        userId,
        guestId,
        callsign,
        level,
        skin,
        floor,
        weaponId,
        sparring: false, // Safe hangout zone by default
        isOwner,
        isAdmin,
      };

      const roomName = bunkerRoomName(ownerKey);
      roomMap.set(socket.id, visitor);
      socketBunkerMap.set(socket.id, ownerKey);
      socket.join(roomName);

      const publicVisitor = serializeVisitor(visitor);
      socket.to(roomName).emit('bunker:visitor_joined', { visitor: publicVisitor });

      const visitors = Array.from(roomMap.values(), serializeVisitor);
      reply({ ok: true, ownerUserId: ownerKey, visitors });
    });

    // 2. Leave current Bunker room
    socket.on('bunker:leave', (arg1, arg2) => {
      const ack = typeof arg1 === 'function' ? arg1 : typeof arg2 === 'function' ? arg2 : null;
      leaveCurrentBunker(socket);
      if (ack) ack({ ok: true });
    });

    // 3. Relayed avatar state (volatile broadcast, ~33 Hz per-socket throttle)
    socket.on('bunker:state', (payload) => {
      if (!payload || typeof payload !== 'object') return;
      const ownerKey = socketBunkerMap.get(socket.id);
      if (!ownerKey) return;
      const roomMap = bunkerRooms.get(ownerKey);
      const visitor = roomMap?.get(socket.id);
      if (!visitor) return;

      const x = Number(payload.x);
      const y = Number(payload.y);
      const vx = Number(payload.vx);
      const vy = Number(payload.vy);
      const aim = Number(payload.aim);
      if (
        !Number.isFinite(x) ||
        !Number.isFinite(y) ||
        !Number.isFinite(vx) ||
        !Number.isFinite(vy) ||
        !Number.isFinite(aim)
      ) {
        return;
      }

      const floor = sanitizeFloor(payload.floor, visitor.floor);
      const weaponId = sanitizeWeaponId(payload.weaponId, visitor.weaponId);
      const floorChanged = floor !== visitor.floor;

      const now = Date.now();
      const prevAt = lastStateAt.get(socket.id) || 0;
      if (!floorChanged && now - prevAt < STATE_MIN_INTERVAL_MS) return;
      lastStateAt.set(socket.id, now);

      visitor.floor = floor;
      visitor.weaponId = weaponId;

      const rawOnWall = Number(payload.onWall);
      const onWall = rawOnWall < 0 ? -1 : rawOnWall > 0 ? 1 : 0;
      const rawElevatorY = payload.elevatorY !== undefined ? Number(payload.elevatorY) : NaN;

      const sanitized = {
        socketId: socket.id,
        x: clampFinite(x, -500, 3000, 0),
        y: clampFinite(y, -100, 2100, 1248),
        vx: clampFinite(vx, -3000, 3000, 0),
        vy: clampFinite(vy, -3000, 3000, 0),
        aim: clampFinite(aim, -Math.PI * 4, Math.PI * 4, 0),
        facing: Number(payload.facing) < 0 ? -1 : 1,
        floor,
        crouching: Boolean(payload.crouching),
        grounded: Boolean(payload.grounded),
        rollT: clampFinite(payload.rollT, 0, 2, 0),
        onWall,
        onLadder: Boolean(payload.onLadder),
        ...(Number.isFinite(rawElevatorY) ? { elevatorY: clampFinite(rawElevatorY, 0, 2100, 1248) } : {}),
        weaponId,
        hp: clampFinite(payload.hp, 0, 500, 100),
        alive: Boolean(payload.alive),
        sparring: visitor.sparring,
      };

      socket.to(bunkerRoomName(ownerKey)).volatile.emit('bunker:state', sanitized);
    });

    // 4. Relayed weapon shot visuals (~22 Hz per-socket fire throttle)
    socket.on('bunker:shot', (payload) => {
      if (!payload || typeof payload !== 'object') return;
      const ownerKey = socketBunkerMap.get(socket.id);
      if (!ownerKey) return;
      const roomMap = bunkerRooms.get(ownerKey);
      const visitor = roomMap?.get(socket.id);
      if (!visitor) return;

      const now = Date.now();
      const prevAt = lastShotAt.get(socket.id) || 0;
      if (now - prevAt < SHOT_MIN_INTERVAL_MS) return;
      lastShotAt.set(socket.id, now);

      const x = Number(payload.x);
      const y = Number(payload.y);
      const angle = Number(payload.angle);
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(angle)) return;

      const floor = sanitizeFloor(payload.floor, visitor.floor);
      const weaponId = sanitizeWeaponId(payload.weaponId, visitor.weaponId);

      socket.to(bunkerRoomName(ownerKey)).emit('bunker:shot', {
        socketId: socket.id,
        floor,
        x: clampFinite(x, -500, 3000, 0),
        y: clampFinite(y, -100, 2100, 1200),
        angle: clampFinite(angle, -Math.PI * 4, Math.PI * 4, 0),
        weaponId,
      });
    });

    // 5. Mutual opt-in sparring toggle
    socket.on('bunker:spar_toggle', (payload, ack) => {
      const reply = (res) => {
        if (typeof ack === 'function') ack(res);
      };

      const ownerKey = socketBunkerMap.get(socket.id);
      if (!ownerKey) {
        reply({ ok: false, sparring: false, error: 'Not in a bunker.' });
        return;
      }
      const roomMap = bunkerRooms.get(ownerKey);
      const visitor = roomMap?.get(socket.id);
      if (!visitor) {
        reply({ ok: false, sparring: false, error: 'Not in a bunker.' });
        return;
      }

      visitor.sparring = Boolean(payload?.enabled);
      io.to(bunkerRoomName(ownerKey)).emit('bunker:spar_state', {
        socketId: socket.id,
        sparring: visitor.sparring,
      });
      reply({ ok: true, sparring: visitor.sparring });
    });

    // 6. Server-verified no-stakes friendly sparring hit
    // STRICT RULES: same bunker room, attacker !== target, BOTH have sparring === true.
    // NEVER writes to stats, XP, achievements, or Strekas.
    socket.on('bunker:spar_hit', (payload) => {
      if (!payload || typeof payload !== 'object') return;
      const ownerKey = socketBunkerMap.get(socket.id);
      if (!ownerKey) return;
      const roomMap = bunkerRooms.get(ownerKey);
      if (!roomMap) return;

      const attacker = roomMap.get(socket.id);
      if (!attacker || !attacker.sparring) return;

      const targetSocketId = typeof payload.targetSocketId === 'string' ? payload.targetSocketId.trim() : '';
      if (!targetSocketId || targetSocketId === socket.id) return;

      const target = roomMap.get(targetSocketId);
      if (!target || !target.sparring) return;

      // Soft per-second burst guard (permits multi-pellet shotgun hits, blocks packet floods)
      const now = Date.now();
      let win = sparHitWindow.get(socket.id);
      if (!win || now - win.start >= SPAR_HIT_WINDOW_MS) {
        win = { start: now, count: 0 };
        sparHitWindow.set(socket.id, win);
      }
      if (win.count >= SPAR_HIT_MAX_PER_WINDOW) return;
      win.count += 1;

      const rawDamage = Number(payload.damage);
      if (!Number.isFinite(rawDamage) || rawDamage <= 0) return;
      const damage = Math.max(1, Math.min(260, Math.round(rawDamage)));
      const weaponId = sanitizeWeaponId(payload.weaponId, attacker.weaponId);
      const headshot = Boolean(payload.headshot);
      const dirX = clampFinite(payload.dirX, -1, 1, 0);
      const dirY = clampFinite(payload.dirY, -1, 1, 0);

      io.to(bunkerRoomName(ownerKey)).emit('bunker:spar_damaged', {
        attackerSocketId: socket.id,
        attackerName: attacker.callsign,
        targetSocketId,
        damage,
        weaponId,
        headshot,
        dirX,
        dirY,
      });
    });

    // 7. Live layout broadcast from authenticated Bunker owner
    socket.on('bunker:layout_broadcast', (payload, ack) => {
      const reply = (res) => {
        if (typeof ack === 'function') ack(res);
      };

      const ownerKey = normalizeOwnerUserId(payload?.ownerUserId) || socketBunkerMap.get(socket.id) || '';
      if (!ownerKey) {
        reply({ ok: false, error: 'Invalid bunker owner ID.' });
        return;
      }

      const ident = socketIdentity?.get(socket.id);
      if (!ident?.userId || String(ident.userId).toLowerCase() !== ownerKey) {
        reply({ ok: false, error: 'Only the authenticated bunker owner can broadcast layout updates.' });
        return;
      }

      if (!payload?.bunker || typeof payload.bunker !== 'object') {
        reply({ ok: false, error: 'Missing bunker layout payload.' });
        return;
      }

      socket.to(bunkerRoomName(ownerKey)).emit('bunker:layout_updated', {
        ownerUserId: ownerKey,
        bunker: payload.bunker,
      });
      reply({ ok: true });
    });

    // Cleanup on disconnect (independent of competitive room cleanup in server/index.js)
    socket.on('disconnect', () => {
      leaveCurrentBunker(socket);
    });
  });

  return {
    broadcastBunkerLayoutUpdate,
    getBunkerVisitorCount,
  };
}
