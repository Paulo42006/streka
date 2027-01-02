// ============================================================================
// STREKA SERVER ECONOMY — Safe, Atomic Strekas Balance Operations
// Guarantees:
//  - Never fabricates a fallback balance (e.g. 500 or 0) when Supabase is active
//  - Aborts on missing/non-finite balance or failed persistence write
//  - Serializes concurrent debits/credits per user via an async mutex
// ============================================================================

const MAX_MEM_BALANCES = 2000;

/**
 * Parses a numeric Strekas balance strictly; rejects null, undefined, NaN,
 * Infinity, booleans, empty strings, and negative numbers.
 */
export function parseStrictBalance(raw) {
  if (raw === null || raw === undefined || typeof raw === 'boolean') return null;
  if (typeof raw === 'string' && raw.trim() === '') return null;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return null;
  const rounded = Math.round(n);
  if (!Number.isSafeInteger(rounded) || rounded < 0) return null;
  return rounded;
}

export function createEconomyService(config = {}) {
  const supabaseUrl = String(config.supabaseUrl || '').trim().replace(/\/+$/, '');
  const serviceRoleKey = String(config.serviceRoleKey || '').trim();
  const anonOrFallbackKey = String(config.supabaseKey || serviceRoleKey || '').trim();
  const fetchImpl = config.fetchImpl || globalThis.fetch;
  const hasSupabase = Boolean(supabaseUrl && anonOrFallbackKey);
  const getLiveProfileSummary = config.getLiveProfileSummary || null;

  /** Bounded in-memory balance store (cache when Supabase is configured; primary only in offline/test mode). */
  const memBalances = new Map();
  /** Per-user async mutex to guarantee atomic debits/credits. */
  const userLocks = new Map();

  function withUserLock(userId, fn) {
    const prev = userLocks.get(userId) || Promise.resolve();
    const run = prev.then(fn, fn);
    const cleanup = run.finally(() => {
      if (userLocks.get(userId) === cleanup) userLocks.delete(userId);
    });
    userLocks.set(userId, cleanup);
    return run;
  }

  function setMemBalance(userId, val) {
    const clean = parseStrictBalance(val);
    if (clean === null) return null;
    if (memBalances.has(userId)) memBalances.delete(userId);
    memBalances.set(userId, clean);
    if (memBalances.size > MAX_MEM_BALANCES) {
      const oldest = memBalances.keys().next().value;
      if (oldest !== undefined) memBalances.delete(oldest);
    }
    return clean;
  }

  async function fetchSupabaseBalance(userId, authBearer) {
    if (!hasSupabase || !authBearer) {
      return { ok: false, balance: null, error: 'Missing Supabase credentials for balance lookup.' };
    }
    const headers = {
      apikey: serviceRoleKey || anonOrFallbackKey,
      Authorization: `Bearer ${authBearer}`,
    };

    let invBalance = null;
    let profBalance = null;

    try {
      const invResp = await fetchImpl(
        `${supabaseUrl}/rest/v1/player_inventory?user_id=eq.${encodeURIComponent(userId)}&select=strekas&limit=1`,
        { headers },
      );
      if (invResp.ok) {
        const rows = await invResp.json();
        if (Array.isArray(rows) && rows[0] && Object.prototype.hasOwnProperty.call(rows[0], 'strekas')) {
          invBalance = parseStrictBalance(rows[0].strekas);
        }
      }
    } catch {
      /* checked below */
    }

    if (invBalance !== null) {
      return { ok: true, balance: invBalance, source: 'player_inventory' };
    }

    try {
      const profResp = await fetchImpl(
        `${supabaseUrl}/rest/v1/profiles?id=eq.${encodeURIComponent(userId)}&select=coins&limit=1`,
        { headers },
      );
      if (profResp.ok) {
        const rows = await profResp.json();
        if (Array.isArray(rows) && rows[0] && Object.prototype.hasOwnProperty.call(rows[0], 'coins')) {
          profBalance = parseStrictBalance(rows[0].coins);
        }
      }
    } catch {
      /* checked below */
    }

    if (profBalance !== null) {
      return { ok: true, balance: profBalance, source: 'profiles' };
    }

    return {
      ok: false,
      balance: null,
      error: 'Could not read verified Strekas balance from database.',
    };
  }

  async function writeSupabaseBalance(userId, newBalance, authBearer) {
    const clean = parseStrictBalance(newBalance);
    if (clean === null || !hasSupabase || !authBearer) return false;

    const headers = {
      'Content-Type': 'application/json',
      apikey: serviceRoleKey || anonOrFallbackKey,
      Authorization: `Bearer ${authBearer}`,
      Prefer: 'return=representation',
    };

    let invOk = false;
    let profOk = false;

    try {
      const r1 = await fetchImpl(
        `${supabaseUrl}/rest/v1/player_inventory?user_id=eq.${encodeURIComponent(userId)}`,
        { method: 'PATCH', headers, body: JSON.stringify({ strekas: clean }) },
      );
      if (r1.ok) {
        const rows = await r1.json().catch(() => null);
        invOk = !Array.isArray(rows) || rows.length > 0;
      }
    } catch {
      invOk = false;
    }

    try {
      const r2 = await fetchImpl(
        `${supabaseUrl}/rest/v1/profiles?id=eq.${encodeURIComponent(userId)}`,
        { method: 'PATCH', headers, body: JSON.stringify({ coins: clean }) },
      );
      if (r2.ok) {
        const rows = await r2.json().catch(() => null);
        profOk = !Array.isArray(rows) || rows.length > 0;
      }
    } catch {
      profOk = false;
    }

    return invOk || profOk;
  }

  return {
    /** Exposed for unit tests / offline dev seeding only. */
    _setMemBalanceForTest(userId, amount) {
      return setMemBalance(userId, amount);
    },

    async getBalance(userId, userToken) {
      if (!userId || typeof userId !== 'string') return null;
      if (hasSupabase) {
        const bearer = serviceRoleKey || userToken || '';
        const res = await fetchSupabaseBalance(userId, bearer);
        if (res.ok && res.balance !== null) {
          setMemBalance(userId, res.balance);
          return res.balance;
        }
        return null;
      }
      return memBalances.has(userId) ? memBalances.get(userId) : null;
    },

    /**
     * Atomically applies an integer `delta` (negative = debit, positive = credit)
     * to a verified current Strekas balance.
     * NEVER fabricates a default `500` or `0` balance if lookup fails — aborts cleanly instead.
     */
    async adjustBalance(userId, delta, opts = {}) {
      if (!userId || typeof userId !== 'string' || !userId.trim()) {
        return { ok: false, balance: null, error: 'Invalid user ID for balance adjustment.' };
      }
      if (typeof delta !== 'number' || !Number.isFinite(delta) || !Number.isInteger(delta)) {
        return { ok: false, balance: null, error: 'Invalid non-integer Strekas delta.' };
      }
      if (!Number.isSafeInteger(delta)) {
        return { ok: false, balance: null, error: 'Strekas delta out of safe range.' };
      }

      return withUserLock(userId, async () => {
        const bearer = serviceRoleKey || opts.userToken || '';
        let current = null;

        if (hasSupabase) {
          const readRes = await fetchSupabaseBalance(userId, bearer);
          if (!readRes.ok || readRes.balance === null) {
            return {
              ok: false,
              balance: null,
              error: readRes.error || 'Unable to verify Strekas balance. Transaction aborted.',
            };
          }
          current = readRes.balance;
        } else {
          if (!memBalances.has(userId)) {
            return {
              ok: false,
              balance: null,
              error: 'Account balance not found in local store. Transaction aborted.',
            };
          }
          current = parseStrictBalance(memBalances.get(userId));
          if (current === null) {
            return {
              ok: false,
              balance: null,
              error: 'Corrupted account balance detected. Transaction aborted.',
            };
          }
        }

        const next = current + delta;
        if (!Number.isSafeInteger(next)) {
          return { ok: false, balance: current, error: 'Resulting Strekas balance is invalid.' };
        }
        if (next < 0) {
          return { ok: false, balance: current, error: 'Insufficient Strekas balance.' };
        }

        if (hasSupabase) {
          const persisted = await writeSupabaseBalance(userId, next, bearer);
          if (!persisted) {
            return {
              ok: false,
              balance: current,
              error: 'Could not save updated Strekas balance. Transaction aborted.',
            };
          }
        }

        setMemBalance(userId, next);
        return { ok: true, balance: next, previousBalance: current };
      });
    },

    async getProfileSummary(userId) {
      if (!userId) return null;
      if (typeof getLiveProfileSummary === 'function') {
        const live = getLiveProfileSummary(userId);
        if (live) return live;
      }
      if (hasSupabase) {
        try {
          const resp = await fetchImpl(
            `${supabaseUrl}/rest/v1/profiles?id=eq.${encodeURIComponent(userId)}&select=id,username,level&limit=1`,
            {
              headers: {
                apikey: serviceRoleKey || anonOrFallbackKey,
                Authorization: `Bearer ${serviceRoleKey || anonOrFallbackKey}`,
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
      return null;
    },
  };
}
