import { randomUUID } from 'node:crypto';
import { buildSupabaseHeaders, isJwtLike } from './economy.js';

const MIN_GIFT = 10;
const MAX_GIFT = 5000;
const DAILY_GIFT_LIMIT = 5000;
const GIFT_COOLDOWN_MS = 5000;
const GIFT_BURST_WINDOW_MS = 60_000;
const GIFT_BURST_MAX = 5;
const MAX_MESSAGE_LEN = 140;
const MAX_MEM_GIFTS = 2000;
const MAX_MEM_REQUESTS = 2000;
const MAX_MEM_UPDATES = 100;

const VALID_UPDATE_TAGS = new Set(['patch', 'event', 'balance', 'feature', 'notice']);
const VALID_REQUEST_KINDS = new Set(['friend', 'room', 'bunker']);

const SEED_UPDATE = Object.freeze({
  id: 'seed-welcome-inbox-v1',
  title: 'Welcome to Streka Social Hub & Achievements',
  body: 'The Unified Inbox is now live! Claim Strekas gifts sent by friends, manage incoming requests, and track 50 career achievements—including 12 exclusive Bunker Trophies earned purely through gameplay.',
  tag: 'feature',
  author: 'Streka Dev',
  createdAt: '2025-05-01T12:00:00.000Z',
});

function utcDayKey(date = new Date()) {
  return date.toISOString().slice(0, 10);
}

function sanitizeText(raw, maxLen) {
  return String(raw ?? '')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .replace(/\r\n?/g, '\n')
    .trim()
    .slice(0, maxLen);
}

function sanitizeSingleLine(raw, maxLen) {
  return sanitizeText(raw, maxLen).replace(/\s+/g, ' ').trim().slice(0, maxLen);
}

function mapGiftRow(row) {
  return {
    id: String(row.id),
    senderId: String(row.sender_id ?? row.senderId ?? ''),
    senderName: String(row.sender_name ?? row.senderName ?? 'Operator'),
    recipientId: String(row.recipient_id ?? row.recipientId ?? ''),
    recipientName: String(row.recipient_name ?? row.recipientName ?? 'Operator'),
    amount: Math.max(0, Math.round(Number(row.amount) || 0)),
    message: String(row.message ?? ''),
    status: row.status === 'claimed' ? 'claimed' : 'pending',
    utcDay: String(row.utc_day ?? row.utcDay ?? utcDayKey()),
    createdAt: String(row.created_at ?? row.createdAt ?? new Date().toISOString()),
    claimedAt: row.claimed_at ?? row.claimedAt ?? null,
  };
}

function mapRequestRow(row) {
  const kind = VALID_REQUEST_KINDS.has(row.kind) ? row.kind : 'friend';
  const status =
    row.status === 'accepted' || row.status === 'declined' ? row.status : 'pending';
  return {
    id: String(row.id),
    senderId: row.sender_id ?? row.senderId ?? null,
    senderName: String(row.sender_name ?? row.senderName ?? 'Operator'),
    recipientId: String(row.recipient_id ?? row.recipientId ?? ''),
    kind,
    payload: row.payload && typeof row.payload === 'object' ? row.payload : {},
    status,
    createdAt: String(row.created_at ?? row.createdAt ?? new Date().toISOString()),
    respondedAt: row.responded_at ?? row.respondedAt ?? null,
  };
}

function mapUpdateRow(row) {
  const tag = VALID_UPDATE_TAGS.has(row.tag) ? row.tag : 'patch';
  return {
    id: String(row.id),
    title: String(row.title ?? ''),
    body: String(row.body ?? ''),
    tag,
    author: String(row.author ?? 'Streka Dev'),
    createdAt: String(row.created_at ?? row.createdAt ?? new Date().toISOString()),
  };
}

function isMissingTableResponse(status, text) {
  if (status === 404) return true;
  if (status >= 400 && status < 500) {
    return /42P01|PGRST205|does not exist|schema cache/i.test(text || '');
  }
  return false;
}

function isMissingRpcResponse(status, text) {
  if (status === 404) return true;
  if (status >= 400 && status < 500) {
    return /PGRST202|42883|could not find the function|does not exist/i.test(text || '');
  }
  return false;
}

function describeKeyMode(apiKey, bearerToken) {
  if (bearerToken && isJwtLike(bearerToken) && bearerToken !== apiKey) return 'user_jwt';
  if (typeof apiKey === 'string' && apiKey.startsWith('sb_secret_')) return 'sb_secret';
  if (typeof apiKey === 'string' && apiKey.startsWith('sb_publishable_')) return 'sb_publishable';
  if (isJwtLike(apiKey)) return 'jwt_key';
  return apiKey ? 'opaque_key' : 'none';
}

function extractPgErrorMessage(errorText) {
  if (!errorText) return '';
  try {
    const parsed = JSON.parse(errorText);
    if (parsed && typeof parsed.message === 'string') return parsed.message;
    if (parsed && typeof parsed.error === 'string') return parsed.error;
  } catch {
    /* raw text */
  }
  return String(errorText).replace(/\s+/g, ' ').trim();
}

function parseRpcDomainError(rawMessage) {
  const msg = String(rawMessage || '');
  const match = msg.match(
    /\b(FORBIDDEN|INVALID_INPUT|SELF_GIFT|INVALID_AMOUNT|RECIPIENT_NOT_FOUND|SENDER_NOT_FOUND|BALANCE_UNAVAILABLE|DAILY_LIMIT_EXCEEDED|INSUFFICIENT_BALANCE|GIFT_NOT_FOUND|GIFT_FORBIDDEN|GIFT_ALREADY_CLAIMED|GIFT_COOLDOWN|GIFT_RATE_LIMIT):(.*)$/,
  );
  if (!match) return null;
  const code = match[1];
  const clean = match[2].trim() || msg;
  const status =
    code === 'GIFT_NOT_FOUND' || code === 'RECIPIENT_NOT_FOUND' || code === 'SENDER_NOT_FOUND'
      ? 404
      : code === 'FORBIDDEN' || code === 'GIFT_FORBIDDEN'
        ? 403
        : code === 'GIFT_ALREADY_CLAIMED'
          ? 409
          : code === 'GIFT_COOLDOWN' || code === 'GIFT_RATE_LIMIT'
            ? 429
            : code === 'BALANCE_UNAVAILABLE'
              ? 503
              : 400;
  let retryAfterSec;
  if (code === 'GIFT_COOLDOWN') {
    const secMatch = clean.match(/(\d+)\s*s\b/i);
    retryAfterSec = secMatch ? Math.max(1, Number(secMatch[1])) : 5;
  } else if (code === 'GIFT_RATE_LIMIT') {
    retryAfterSec = 15;
  }
  return { code, message: clean, status, retryAfterSec };
}

function logInboxFailure(op, target, status, authMode, errorText, extra = '') {
  const snippet = String(errorText || '').replace(/\s+/g, ' ').trim().slice(0, 260);
  console.error(
    `[streka-inbox] ${op} ${target} failed: HTTP ${status} (auth=${authMode}${extra ? `, ${extra}` : ''}) ${snippet}`,
  );
}

/**
 * Registers Unified Inbox (Gifts, Requests, Updates) HTTP routes on the Express app.
 * Uses Supabase REST persistence when `deps.supabase.hasServiceRole` is true,
 * with bounded in-memory Maps as seamless fallback/cache.
 */
export function registerInboxRoutes(app, deps) {
  const {
    io,
    userSockets,
    verifyAdminToken,
    verifyUserToken,
    extractBearerToken,
    supabase,
    economy,
  } = deps;

  /** @type {Map<string, ReturnType<typeof mapGiftRow>>} */
  const memGifts = new Map();
  /** @type {Map<string, ReturnType<typeof mapRequestRow>>} */
  const memRequests = new Map();
  /** @type {Array<ReturnType<typeof mapUpdateRow>>} */
  const memUpdates = [{ ...SEED_UPDATE }];
  /** @type {Map<string, number>} key = `${senderId}:${utcDay}` */
  const memDailySent = new Map();
  /** @type {Map<string, number[]>} per-sender recent gift timestamps (rolling 60s burst guard) */
  const memSenderGiftTimes = new Map();

  function checkSenderBurstLimit(senderId, now = Date.now()) {
    const cutoff = now - GIFT_BURST_WINDOW_MS;
    const raw = memSenderGiftTimes.get(senderId);
    if (!raw || raw.length === 0) return null;
    const recent = raw.filter((ts) => ts > cutoff);
    if (recent.length !== raw.length) {
      if (recent.length > 0) memSenderGiftTimes.set(senderId, recent);
      else memSenderGiftTimes.delete(senderId);
    }
    if (recent.length === 0) return null;
    const latest = recent[recent.length - 1];
    if (now - latest < GIFT_COOLDOWN_MS) {
      const retryAfterSec = Math.max(1, Math.ceil((GIFT_COOLDOWN_MS - (now - latest)) / 1000));
      return {
        error: `Please wait ${retryAfterSec}s before sending another gift.`,
        retryAfterSec,
      };
    }
    if (recent.length >= GIFT_BURST_MAX) {
      const oldestInWindow = recent[0];
      const retryAfterSec = Math.max(1, Math.ceil((GIFT_BURST_WINDOW_MS - (now - oldestInWindow)) / 1000));
      return {
        error: `Too many gifts sent recently (max ${GIFT_BURST_MAX} per minute). Please wait ${retryAfterSec}s.`,
        retryAfterSec,
      };
    }
    return null;
  }

  function recordSenderGiftTime(senderId, now = Date.now()) {
    const cutoff = now - GIFT_BURST_WINDOW_MS;
    const prev = memSenderGiftTimes.get(senderId) || [];
    const next = prev.filter((ts) => ts > cutoff);
    next.push(now);
    memSenderGiftTimes.set(senderId, next);
    if (memSenderGiftTimes.size > 2000) {
      const oldestKey = memSenderGiftTimes.keys().next().value;
      if (oldestKey) memSenderGiftTimes.delete(oldestKey);
    }
  }

  // Per-gift atomic claim lock & per-sender send lock to prevent concurrent double-claims or cap bypass
  const claimingGiftIds = new Set();
  const sendingUserIds = new Set();

  // Track if a Supabase table or RPC isn't provisioned yet so we fall back cleanly without log spam
  const missingTables = new Set();
  const missingRpcs = new Set();

  function canUseTable(tableName) {
    return Boolean(supabase?.hasServiceRole && supabase?.url && supabase?.serviceKey && !missingTables.has(tableName));
  }

  function canUseRpc(fnName) {
    return Boolean(supabase?.configured && supabase?.url && (supabase?.serviceKey || supabase?.key) && !missingRpcs.has(fnName));
  }

  async function sbRest(tableName, queryPath, options = {}) {
    if (!canUseTable(tableName)) return { ok: false, missing: false, data: null, status: 0 };
    const method = options.method || 'GET';
    const mode = describeKeyMode(supabase.serviceKey, supabase.serviceKey);
    try {
      const headers = buildSupabaseHeaders(supabase.serviceKey, supabase.serviceKey, {
        'Content-Type': 'application/json',
        ...(options.headers || {}),
      });
      const resp = await fetch(`${supabase.url}/rest/v1/${tableName}${queryPath}`, {
        method,
        headers,
        body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      });
      const text = await resp.text();
      if (!resp.ok) {
        if (isMissingTableResponse(resp.status, text)) {
          missingTables.add(tableName);
          console.warn(`[streka-inbox] Table ${tableName} not provisioned (HTTP ${resp.status}); using in-memory fallback.`);
          return { ok: false, missing: true, data: null, status: resp.status };
        }
        logInboxFailure(method, tableName, resp.status, mode, text);
        return { ok: false, missing: false, data: null, status: resp.status, errorText: text };
      }
      if (!text) return { ok: true, missing: false, data: null, status: resp.status };
      try {
        return { ok: true, missing: false, data: JSON.parse(text), status: resp.status };
      } catch {
        return { ok: true, missing: false, data: null, status: resp.status };
      }
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      logInboxFailure(method, tableName, 0, mode, errMsg);
      return {
        ok: false,
        missing: false,
        data: null,
        status: 0,
        errorText: errMsg,
      };
    }
  }

  /**
   * Calls an atomic SECURITY DEFINER PostgreSQL RPC via PostgREST (`/rest/v1/rpc/<fnName>`).
   * Tries `serviceKey` first (using `buildSupabaseHeaders` so `sb_secret_...` works), then falls
   * back to the caller's verified user JWT if service-role auth is unavailable or rejected.
   */
  async function sbRpc(fnName, params, userToken = '') {
    if (!canUseRpc(fnName)) return { ok: false, missing: true, data: null, status: 0 };

    const attempts = [];
    if (supabase.serviceKey) {
      attempts.push({ apiKey: supabase.serviceKey, bearer: supabase.serviceKey });
    }
    if (userToken && isJwtLike(userToken) && (supabase.key || supabase.serviceKey)) {
      attempts.push({ apiKey: supabase.key || supabase.serviceKey, bearer: userToken });
    }

    let lastFailure = { ok: false, missing: false, data: null, status: 0, errorText: '' };

    for (const att of attempts) {
      const mode = describeKeyMode(att.apiKey, att.bearer);
      try {
        const headers = buildSupabaseHeaders(att.apiKey, att.bearer, {
          'Content-Type': 'application/json',
        });
        const resp = await fetch(`${supabase.url}/rest/v1/rpc/${fnName}`, {
          method: 'POST',
          headers,
          body: JSON.stringify(params),
        });
        const text = await resp.text();
        if (resp.ok) {
          try {
            return { ok: true, missing: false, data: text ? JSON.parse(text) : null, status: resp.status };
          } catch {
            return { ok: true, missing: false, data: null, status: resp.status };
          }
        }
        if (isMissingRpcResponse(resp.status, text)) {
          missingRpcs.add(fnName);
          console.warn(
            `[streka-inbox] RPC ${fnName} not found (HTTP ${resp.status}, auth=${mode}); run supabase/migration_atomic_gifts.sql. Falling back to REST.`,
          );
          return { ok: false, missing: true, data: null, status: resp.status, errorText: text };
        }
        const pgMsg = extractPgErrorMessage(text);
        const domainErr = parseRpcDomainError(pgMsg);
        if (domainErr) {
          return { ok: false, missing: false, data: null, status: domainErr.status, domainError: domainErr, errorText: pgMsg };
        }
        logInboxFailure('RPC', fnName, resp.status, mode, text);
        lastFailure = { ok: false, missing: false, data: null, status: resp.status, errorText: pgMsg };
        // Retry with userToken ONLY on auth/permission rejection (401/403)
        if (resp.status !== 401 && resp.status !== 403) {
          return lastFailure;
        }
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        logInboxFailure('RPC', fnName, 0, mode, errMsg);
        lastFailure = { ok: false, missing: false, data: null, status: 0, errorText: errMsg };
      }
    }

    return lastFailure;
  }

  function rememberGift(gift) {
    memGifts.set(gift.id, gift);
    if (memGifts.size > MAX_MEM_GIFTS) {
      // Evict oldest claimed gift first, else oldest entry
      let evicted = false;
      for (const [k, v] of memGifts) {
        if (v.status === 'claimed') {
          memGifts.delete(k);
          evicted = true;
          break;
        }
      }
      if (!evicted) {
        const firstKey = memGifts.keys().next().value;
        if (firstKey) memGifts.delete(firstKey);
      }
    }
  }

  function rememberRequest(reqObj) {
    memRequests.set(reqObj.id, reqObj);
    if (memRequests.size > MAX_MEM_REQUESTS) {
      const firstKey = memRequests.keys().next().value;
      if (firstKey) memRequests.delete(firstKey);
    }
  }

  function rememberUpdate(upd) {
    const idx = memUpdates.findIndex((u) => u.id === upd.id);
    if (idx >= 0) memUpdates[idx] = upd;
    else memUpdates.unshift(upd);
    memUpdates.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
    if (memUpdates.length > MAX_MEM_UPDATES) memUpdates.length = MAX_MEM_UPDATES;
  }

  function addMemDailySent(senderId, day, amount) {
    const k = `${senderId}:${day}`;
    memDailySent.set(k, (memDailySent.get(k) || 0) + amount);
    if (memDailySent.size > 2000) {
      for (const key of memDailySent.keys()) {
        if (!key.endsWith(`:${day}`)) memDailySent.delete(key);
      }
    }
  }

  async function getDailySentTotal(senderId, day) {
    const memTotal = memDailySent.get(`${senderId}:${day}`) || 0;
    if (canUseTable('inbox_gifts')) {
      const res = await sbRest(
        'inbox_gifts',
        `?sender_id=eq.${encodeURIComponent(senderId)}&utc_day=eq.${encodeURIComponent(day)}&select=amount`,
      );
      if (res.ok && Array.isArray(res.data)) {
        let sum = 0;
        for (const r of res.data) sum += Math.max(0, Math.round(Number(r.amount) || 0));
        return Math.max(sum, memTotal);
      }
    }
    return memTotal;
  }

  async function listUpdates() {
    if (canUseTable('dev_updates')) {
      const res = await sbRest('dev_updates', `?select=*&order=created_at.desc&limit=${MAX_MEM_UPDATES}`);
      if (res.ok && Array.isArray(res.data)) {
        if (res.data.length > 0) {
          return res.data.map(mapUpdateRow);
        }
        return [{ ...SEED_UPDATE }];
      }
    }
    if (memUpdates.length === 0) memUpdates.push({ ...SEED_UPDATE });
    return memUpdates.slice(0, MAX_MEM_UPDATES);
  }

  async function listUserGifts(userId) {
    if (canUseTable('inbox_gifts')) {
      const res = await sbRest(
        'inbox_gifts',
        `?recipient_id=eq.${encodeURIComponent(userId)}&select=*&order=created_at.desc&limit=80`,
      );
      if (res.ok && Array.isArray(res.data)) {
        const mapped = res.data.map(mapGiftRow);
        for (const g of mapped) rememberGift(g);
        return sortGifts(mapped);
      }
    }
    const list = [];
    for (const g of memGifts.values()) {
      if (g.recipientId === userId) list.push(g);
    }
    return sortGifts(list).slice(0, 80);
  }

  function sortGifts(list) {
    return list.sort((a, b) => {
      if (a.status !== b.status) return a.status === 'pending' ? -1 : 1;
      return Date.parse(b.createdAt) - Date.parse(a.createdAt);
    });
  }

  async function listUserRequests(userId) {
    if (canUseTable('inbox_requests')) {
      const res = await sbRest(
        'inbox_requests',
        `?recipient_id=eq.${encodeURIComponent(userId)}&select=*&order=created_at.desc&limit=50`,
      );
      if (res.ok && Array.isArray(res.data)) {
        const mapped = res.data.map(mapRequestRow);
        for (const r of mapped) rememberRequest(r);
        return sortRequests(mapped);
      }
    }
    const list = [];
    for (const r of memRequests.values()) {
      if (r.recipientId === userId) list.push(r);
    }
    return sortRequests(list).slice(0, 50);
  }

  function sortRequests(list) {
    return list.sort((a, b) => {
      if (a.status !== b.status) return a.status === 'pending' ? -1 : 1;
      return Date.parse(b.createdAt) - Date.parse(a.createdAt);
    });
  }

  function emitToUser(userId, eventName, payload) {
    if (!io || !userSockets || !userId) return;
    const sids = userSockets.get(userId);
    if (!sids) return;
    for (const sid of sids) {
      io.to(sid).emit(eventName, payload);
    }
  }

  async function requireAuthUser(req, res) {
    const token = extractBearerToken(req);
    if (!token) {
      res.status(401).json({ error: 'Authentication required.' });
      return null;
    }
    const authUser = await verifyUserToken(token);
    if (!authUser || !authUser.userId) {
      res.status(401).json({ error: 'Invalid or expired session token.' });
      return null;
    }
    return { ...authUser, token };
  }

  // --------------------------------------------------------------------------
  // 1. GET /api/inbox — Unified Inbox bundle (optional auth; guests get updates)
  // --------------------------------------------------------------------------
  app.get('/api/inbox', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
      const token = extractBearerToken(req);
      const authUser = token ? await verifyUserToken(token) : null;
      const updates = await listUpdates();

      if (!authUser || !authUser.userId) {
        res.json({
          gifts: [],
          requests: [],
          updates,
          unreadCount: 0,
          dailyGiftSentToday: 0,
          dailyGiftLimit: DAILY_GIFT_LIMIT,
        });
        return;
      }

      const day = utcDayKey();
      const [gifts, requests, dailyGiftSentToday] = await Promise.all([
        listUserGifts(authUser.userId),
        listUserRequests(authUser.userId),
        getDailySentTotal(authUser.userId, day),
      ]);

      const pendingGifts = gifts.filter((g) => g.status === 'pending').length;
      const pendingRequests = requests.filter((r) => r.status === 'pending').length;

      res.json({
        gifts,
        requests,
        updates,
        unreadCount: pendingGifts + pendingRequests,
        dailyGiftSentToday,
        dailyGiftLimit: DAILY_GIFT_LIMIT,
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load inbox.' });
    }
  });

  // --------------------------------------------------------------------------
  // 2. POST /api/inbox/gifts/send — Send claimable Strekas gift
  // --------------------------------------------------------------------------
  app.post('/api/inbox/gifts/send', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const caller = await requireAuthUser(req, res);
    if (!caller) return;

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const senderId = String(caller.userId);
    const recipientUserId = sanitizeSingleLine(body.recipientUserId, 64);
    const rawAmount = Number(body.amount);
    const message = sanitizeSingleLine(body.message, MAX_MESSAGE_LEN);

    if (!recipientUserId) {
      res.status(400).json({ error: 'Recipient user ID is required.' });
      return;
    }
    if (recipientUserId === senderId) {
      res.status(400).json({ error: 'You cannot send a Strekas gift to yourself.' });
      return;
    }
    if (!Number.isFinite(rawAmount) || !Number.isInteger(rawAmount)) {
      res.status(400).json({ error: 'Gift amount must be a whole number.' });
      return;
    }
    if (rawAmount < MIN_GIFT) {
      res.status(400).json({ error: `Minimum gift amount is ${MIN_GIFT} Strekas.` });
      return;
    }
    if (rawAmount > MAX_GIFT) {
      res.status(400).json({ error: `Maximum single gift is ${MAX_GIFT.toLocaleString()} Strekas.` });
      return;
    }

    if (sendingUserIds.has(senderId)) {
      res.status(429).json({
        error: 'Another gift transfer is currently processing. Please wait a moment.',
        retryAfterSec: 2,
      });
      return;
    }

    const burstBlocked = checkSenderBurstLimit(senderId);
    if (burstBlocked) {
      res.status(429).json(burstBlocked);
      return;
    }

    sendingUserIds.add(senderId);
    try {
      const day = utcDayKey();
      const sentToday = await getDailySentTotal(senderId, day);
      const remainingBefore = Math.max(0, DAILY_GIFT_LIMIT - sentToday);
      if (sentToday + rawAmount > DAILY_GIFT_LIMIT) {
        res.status(400).json({
          error: `Daily gift limit (${DAILY_GIFT_LIMIT.toLocaleString()} Strekas/day) exceeded. Remaining today: ${remainingBefore.toLocaleString()} Strekas.`,
          dailyGiftSentToday: sentToday,
          dailyGiftRemaining: remainingBefore,
          dailyGiftLimit: DAILY_GIFT_LIMIT,
        });
        return;
      }

      const [senderSummary, recipientSummary] = await Promise.all([
        economy.getProfileSummary ? economy.getProfileSummary(senderId).catch(() => null) : Promise.resolve(null),
        economy.getProfileSummary ? economy.getProfileSummary(recipientUserId).catch(() => null) : Promise.resolve(null),
      ]);

      const senderName = sanitizeSingleLine(
        senderSummary?.username || caller.username || 'Operator',
        24,
      );
      const recipientName = sanitizeSingleLine(
        recipientSummary?.username || body.recipientName || 'Operator',
        24,
      );

      // Primary path: single atomic PostgreSQL transaction via send_streka_gift RPC
      if (canUseRpc('send_streka_gift')) {
        const rpcRes = await sbRpc(
          'send_streka_gift',
          {
            p_sender_id: senderId,
            p_recipient_id: recipientUserId,
            p_amount: rawAmount,
            p_message: message,
            p_sender_name: senderName,
            p_recipient_name: recipientName,
          },
          caller.token,
        );
        if (rpcRes.ok && rpcRes.data && rpcRes.data.gift) {
          const gift = mapGiftRow(rpcRes.data.gift);
          const senderBalance = Number(rpcRes.data.sender_balance);
          const dailyGiftSentToday = Number(rpcRes.data.daily_gift_sent_today) || sentToday + rawAmount;
          const dailyGiftRemaining =
            typeof rpcRes.data.daily_gift_remaining === 'number'
              ? Math.max(0, rpcRes.data.daily_gift_remaining)
              : Math.max(0, DAILY_GIFT_LIMIT - dailyGiftSentToday);
          rememberGift(gift);
          addMemDailySent(senderId, day, rawAmount);
          recordSenderGiftTime(senderId);
          emitToUser(recipientUserId, 'inbox_gift_received', { gift });
          res.json({
            ok: true,
            gift,
            senderBalance: Number.isFinite(senderBalance) ? senderBalance : undefined,
            dailyGiftSentToday,
            dailyGiftRemaining,
          });
          return;
        }
        if (rpcRes.domainError) {
          res.status(rpcRes.domainError.status).json({
            error: rpcRes.domainError.message,
            ...(typeof rpcRes.domainError.retryAfterSec === 'number'
              ? { retryAfterSec: rpcRes.domainError.retryAfterSec }
              : {}),
          });
          return;
        }
        if (!rpcRes.missing) {
          res.status(500).json({ error: 'Could not complete gift transfer. Please try again.' });
          return;
        }
      }

      // Fallback path (when migration_atomic_gifts.sql has not been applied yet):
      // Atomically validate & deduct from sender balance first
      const deduct = await economy.adjustBalance(senderId, -rawAmount, { userToken: caller.token });
      if (!deduct || !deduct.ok || typeof deduct.balance !== 'number' || !Number.isFinite(deduct.balance) || deduct.balance < 0) {
        const status = deduct?.balance === null ? 503 : 400;
        res.status(status).json({
          error: deduct?.error || 'Could not verify or deduct Strekas balance.',
          senderBalance: typeof deduct?.balance === 'number' && Number.isFinite(deduct.balance) ? deduct.balance : undefined,
        });
        return;
      }

      const nowIso = new Date().toISOString();
      const giftId = randomUUID();
      let gift = mapGiftRow({
        id: giftId,
        sender_id: senderId,
        sender_name: senderName,
        recipient_id: recipientUserId,
        recipient_name: recipientName,
        amount: rawAmount,
        message,
        status: 'pending',
        utc_day: day,
        created_at: nowIso,
        claimed_at: null,
      });

      if (canUseTable('inbox_gifts')) {
        const ins = await sbRest('inbox_gifts', '', {
          method: 'POST',
          headers: { Prefer: 'return=representation' },
          body: {
            id: giftId,
            sender_id: senderId,
            sender_name: senderName,
            recipient_id: recipientUserId,
            recipient_name: recipientName,
            amount: rawAmount,
            message,
            status: 'pending',
            utc_day: day,
            created_at: nowIso,
          },
        });
        if (ins.ok && Array.isArray(ins.data) && ins.data[0]) {
          gift = mapGiftRow(ins.data[0]);
        } else if (!ins.ok && !ins.missing) {
          logInboxFailure(
            'INSERT_ROLLBACK',
            'inbox_gifts',
            ins.status || 0,
            describeKeyMode(supabase.serviceKey, supabase.serviceKey),
            ins.errorText || 'unknown insert failure',
            `sender=${senderId}, recipient=${recipientUserId}, amount=${rawAmount}`,
          );
          // Database write failed (not missing table) -> refund sender atomically
          await economy.adjustBalance(senderId, rawAmount, { userToken: caller.token }).catch(() => {});
          res.status(500).json({ error: 'Could not record gift transfer. Your Strekas were refunded.' });
          return;
        }
      }

      rememberGift(gift);
      addMemDailySent(senderId, day, rawAmount);
      recordSenderGiftTime(senderId);
      const dailyGiftSentToday = sentToday + rawAmount;
      const dailyGiftRemaining = Math.max(0, DAILY_GIFT_LIMIT - dailyGiftSentToday);

      emitToUser(recipientUserId, 'inbox_gift_received', { gift });

      res.json({
        ok: true,
        gift,
        senderBalance: deduct.balance,
        dailyGiftSentToday,
        dailyGiftRemaining,
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Gift transfer failed.' });
    } finally {
      sendingUserIds.delete(senderId);
    }
  });

  // --------------------------------------------------------------------------
  // 3. POST /api/inbox/gifts/:giftId/claim — Atomic, duplicate-proof gift claim
  // --------------------------------------------------------------------------
  app.post('/api/inbox/gifts/:giftId/claim', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const caller = await requireAuthUser(req, res);
    if (!caller) return;

    const userId = String(caller.userId);
    const giftId = sanitizeSingleLine(req.params.giftId, 64);
    if (!giftId) {
      res.status(400).json({ error: 'Invalid gift ID.' });
      return;
    }

    if (claimingGiftIds.has(giftId)) {
      res.status(409).json({ error: 'This gift is already being claimed.' });
      return;
    }

    claimingGiftIds.add(giftId);
    try {
      // Primary path: single atomic PostgreSQL transaction via claim_streka_gift RPC
      if (canUseRpc('claim_streka_gift')) {
        const rpcRes = await sbRpc(
          'claim_streka_gift',
          {
            p_gift_id: giftId,
            p_recipient_id: userId,
          },
          caller.token,
        );
        if (rpcRes.ok && rpcRes.data && rpcRes.data.gift) {
          const claimedGift = mapGiftRow(rpcRes.data.gift);
          const newBalance = Number(rpcRes.data.new_balance);
          rememberGift(claimedGift);
          res.json({
            ok: true,
            gift: claimedGift,
            newBalance: Number.isFinite(newBalance) ? newBalance : undefined,
          });
          return;
        }
        if (rpcRes.domainError) {
          res.status(rpcRes.domainError.status).json({ error: rpcRes.domainError.message });
          return;
        }
        if (!rpcRes.missing) {
          res.status(500).json({ error: 'Could not claim gift right now. Please try again.' });
          return;
        }
      }

      const nowIso = new Date().toISOString();
      let claimedGift = null;
      let persistedInDb = false;

      if (canUseTable('inbox_gifts')) {
        // Atomic conditional UPDATE: only transitions pending -> claimed for matching recipient
        const patch = await sbRest(
          'inbox_gifts',
          `?id=eq.${encodeURIComponent(giftId)}&recipient_id=eq.${encodeURIComponent(userId)}&status=eq.pending`,
          {
            method: 'PATCH',
            headers: { Prefer: 'return=representation' },
            body: { status: 'claimed', claimed_at: nowIso },
          },
        );
        if (patch.ok && Array.isArray(patch.data)) {
          if (patch.data.length === 1) {
            claimedGift = mapGiftRow(patch.data[0]);
            persistedInDb = true;
          } else {
            // Inspect why conditional update matched 0 rows
            const check = await sbRest('inbox_gifts', `?id=eq.${encodeURIComponent(giftId)}&select=*&limit=1`);
            const existing = check.ok && Array.isArray(check.data) ? check.data[0] : null;
            if (!existing) {
              res.status(404).json({ error: 'Gift not found.' });
              return;
            }
            if (String(existing.recipient_id) !== userId) {
              res.status(403).json({ error: 'You do not own this gift.' });
              return;
            }
            res.status(409).json({ error: 'Gift has already been claimed.' });
            return;
          }
        } else if (!patch.missing) {
          res.status(500).json({ error: 'Could not claim gift right now. Please try again.' });
          return;
        }
      }

      if (!claimedGift) {
        // In-memory fallback with mark-before-credit & rollback
        const mem = memGifts.get(giftId);
        if (!mem) {
          res.status(404).json({ error: 'Gift not found.' });
          return;
        }
        if (mem.recipientId !== userId) {
          res.status(403).json({ error: 'You do not own this gift.' });
          return;
        }
        if (mem.status !== 'pending') {
          res.status(409).json({ error: 'Gift has already been claimed.' });
          return;
        }
        mem.status = 'claimed';
        mem.claimedAt = nowIso;
        claimedGift = mem;
      }

      // Credit recipient AFTER exclusively transitioning status to claimed
      const credit = await economy.adjustBalance(userId, claimedGift.amount, { userToken: caller.token });
      if (!credit || !credit.ok || typeof credit.balance !== 'number' || !Number.isFinite(credit.balance) || credit.balance < 0) {
        // Roll back claim status on credit error
        if (persistedInDb && canUseTable('inbox_gifts')) {
          await sbRest('inbox_gifts', `?id=eq.${encodeURIComponent(giftId)}`, {
            method: 'PATCH',
            body: { status: 'pending', claimed_at: null },
          }).catch(() => {});
        }
        const mem = memGifts.get(giftId);
        if (mem) {
          mem.status = 'pending';
          mem.claimedAt = null;
        }
        res.status(500).json({ error: credit?.error || 'Failed to credit Strekas balance. Please retry.' });
        return;
      }

      rememberGift(claimedGift);
      res.json({
        ok: true,
        gift: claimedGift,
        newBalance: credit.balance,
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to claim gift.' });
    } finally {
      claimingGiftIds.delete(giftId);
    }
  });

  // --------------------------------------------------------------------------
  // 4. POST /api/inbox/requests/create & POST /api/inbox/requests/:requestId/respond
  // --------------------------------------------------------------------------
  app.post('/api/inbox/requests/create', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const caller = await requireAuthUser(req, res);
    if (!caller) return;

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const senderId = String(caller.userId);
    const recipientUserId = sanitizeSingleLine(body.recipientUserId, 64);
    const kind = String(body.kind || '').trim().toLowerCase();
    const payload = body.payload && typeof body.payload === 'object' ? body.payload : {};

    if (!recipientUserId || recipientUserId === senderId) {
      res.status(400).json({ error: 'Valid recipient user ID is required.' });
      return;
    }
    if (!VALID_REQUEST_KINDS.has(kind)) {
      res.status(400).json({ error: 'Request kind must be friend, room, or bunker.' });
      return;
    }

    const senderSummary = economy.getProfileSummary
      ? await economy.getProfileSummary(senderId).catch(() => null)
      : null;
    const senderName = sanitizeSingleLine(senderSummary?.username || caller.username || 'Operator', 24);
    const nowIso = new Date().toISOString();
    const reqId = randomUUID();

    let requestObj = mapRequestRow({
      id: reqId,
      sender_id: senderId,
      sender_name: senderName,
      recipient_id: recipientUserId,
      kind,
      payload,
      status: 'pending',
      created_at: nowIso,
      responded_at: null,
    });

    if (canUseTable('inbox_requests')) {
      const ins = await sbRest('inbox_requests', '', {
        method: 'POST',
        headers: { Prefer: 'return=representation' },
        body: {
          id: reqId,
          sender_id: senderId,
          sender_name: senderName,
          recipient_id: recipientUserId,
          kind,
          payload,
          status: 'pending',
          created_at: nowIso,
        },
      });
      if (ins.ok && Array.isArray(ins.data) && ins.data[0]) {
        requestObj = mapRequestRow(ins.data[0]);
      }
    }

    rememberRequest(requestObj);
    emitToUser(recipientUserId, 'inbox_request_received', { request: requestObj });
    res.json({ ok: true, request: requestObj });
  });

  app.post('/api/inbox/requests/:requestId/respond', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const caller = await requireAuthUser(req, res);
    if (!caller) return;

    const userId = String(caller.userId);
    const requestId = sanitizeSingleLine(req.params.requestId, 64);
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const action = String(body.action || '').trim().toLowerCase();

    if (!requestId) {
      res.status(400).json({ error: 'Invalid request ID.' });
      return;
    }
    if (action !== 'accept' && action !== 'decline') {
      res.status(400).json({ error: 'Action must be "accept" or "decline".' });
      return;
    }

    const nextStatus = action === 'accept' ? 'accepted' : 'declined';
    const nowIso = new Date().toISOString();
    let updated = null;

    if (canUseTable('inbox_requests')) {
      const patch = await sbRest(
        'inbox_requests',
        `?id=eq.${encodeURIComponent(requestId)}&recipient_id=eq.${encodeURIComponent(userId)}&status=eq.pending`,
        {
          method: 'PATCH',
          headers: { Prefer: 'return=representation' },
          body: { status: nextStatus, responded_at: nowIso },
        },
      );
      if (patch.ok && Array.isArray(patch.data)) {
        if (patch.data.length === 1) {
          updated = mapRequestRow(patch.data[0]);
        } else {
          const check = await sbRest('inbox_requests', `?id=eq.${encodeURIComponent(requestId)}&select=*&limit=1`);
          const existing = check.ok && Array.isArray(check.data) ? check.data[0] : null;
          if (!existing) {
            res.status(404).json({ error: 'Request not found.' });
            return;
          }
          if (String(existing.recipient_id) !== userId) {
            res.status(403).json({ error: 'You do not own this request.' });
            return;
          }
          res.status(409).json({ error: 'Request was already handled.' });
          return;
        }
      }
    }

    if (!updated) {
      const mem = memRequests.get(requestId);
      if (!mem) {
        res.status(404).json({ error: 'Request not found.' });
        return;
      }
      if (mem.recipientId !== userId) {
        res.status(403).json({ error: 'You do not own this request.' });
        return;
      }
      if (mem.status !== 'pending') {
        res.status(409).json({ error: 'Request was already handled.' });
        return;
      }
      mem.status = nextStatus;
      mem.respondedAt = nowIso;
      updated = mem;
    }

    rememberRequest(updated);
    res.json({ ok: true, request: updated });
  });

  // --------------------------------------------------------------------------
  // 5. GET /api/updates — Public patch notes / announcements (all players + guests)
  // --------------------------------------------------------------------------
  app.get('/api/updates', async (_req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
      const updates = await listUpdates();
      res.json({ updates });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load updates.' });
    }
  });

  // --------------------------------------------------------------------------
  // 6. POST /api/admin/updates — Admin-only Dev Updates publisher (fail-closed 403)
  // --------------------------------------------------------------------------
  app.post('/api/admin/updates', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const token = extractBearerToken(req);
    if (!(await verifyAdminToken(token))) {
      res.status(403).json({ error: 'Forbidden' });
      return;
    }

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const title = sanitizeSingleLine(body.title, 80);
    const content = sanitizeText(body.body, 1500);
    const tag = String(body.tag || 'patch').trim().toLowerCase();
    const author = sanitizeSingleLine(body.author || 'Streka Dev', 32) || 'Streka Dev';

    if (title.length < 2 || title.length > 80) {
      res.status(400).json({ error: 'Title must be between 2 and 80 characters.' });
      return;
    }
    if (content.length < 4 || content.length > 1500) {
      res.status(400).json({ error: 'Body must be between 4 and 1,500 characters.' });
      return;
    }
    if (!VALID_UPDATE_TAGS.has(tag)) {
      res.status(400).json({ error: 'Invalid tag. Allowed: patch, event, balance, feature, notice.' });
      return;
    }

    const nowIso = new Date().toISOString();
    const updateId = randomUUID();
    let update = mapUpdateRow({
      id: updateId,
      title,
      body: content,
      tag,
      author,
      created_at: nowIso,
    });

    if (canUseTable('dev_updates')) {
      const ins = await sbRest('dev_updates', '', {
        method: 'POST',
        headers: { Prefer: 'return=representation' },
        body: {
          id: updateId,
          title,
          body: content,
          tag,
          author,
          created_at: nowIso,
        },
      });
      if (ins.ok && Array.isArray(ins.data) && ins.data[0]) {
        update = mapUpdateRow(ins.data[0]);
      }
    }

    // Remove the placeholder seed once a real update has been published in-memory
    const seedIdx = memUpdates.findIndex((u) => u.id === SEED_UPDATE.id);
    if (seedIdx >= 0) memUpdates.splice(seedIdx, 1);
    rememberUpdate(update);

    io?.emit('inbox_update_published', { update });
    res.json({ ok: true, update });
  });
}
