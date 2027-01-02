// ============================================================================
// STREKA SERVER ECONOMY — Safe, Atomic Strekas Balance Operations
// Guarantees:
//  - Never fabricates a fallback balance (e.g. 500 or 0) when Supabase is active
//  - Aborts on missing/non-finite balance or failed persistence write
//  - Serializes concurrent debits/credits per user via an async mutex
// ============================================================================

const MAX_MEM_BALANCES = 2000;

/**
 * Returns true if a token looks like a 3-segment JWT (e.g. legacy Supabase anon/service_role
 * keys or user access tokens). New Supabase `sb_secret_...` / `sb_publishable_...` keys are
 * opaque strings and MUST NOT be sent in `Authorization: Bearer ...` (PostgREST rejects them
 * with 401 CompactDecodeError).
 */
export function isJwtLike(token) {
  if (typeof token !== 'string') return false;
  const trimmed = token.trim();
  if (trimmed.length < 20 || !trimmed.startsWith('eyJ')) return false;
  return trimmed.split('.').length === 3;
}

/**
 * Builds PostgREST headers compatible with BOTH legacy JWT keys and new `sb_secret_`/`sb_publishable_` keys.
 */
export function buildSupabaseHeaders(apiKey, bearerToken, extra = {}) {
  const headers = { apikey: apiKey, ...extra };
  if (bearerToken && isJwtLike(bearerToken)) {
    headers.Authorization = `Bearer ${bearerToken}`;
  }
  return headers;
}

function describeAuthMode(apiKey, bearerToken) {
  if (bearerToken && isJwtLike(bearerToken) && bearerToken !== apiKey) return 'user_jwt';
  if (typeof apiKey === 'string' && apiKey.startsWith('sb_secret_')) return 'sb_secret';
  if (typeof apiKey === 'string' && apiKey.startsWith('sb_publishable_')) return 'sb_publishable';
  if (isJwtLike(apiKey)) return 'jwt_key';
  return apiKey ? 'opaque_key' : 'none';
}

async function readErrorSnippet(resp) {
  try {
    const txt = await resp.text();
    return txt.replace(/\s+/g, ' ').trim().slice(0, 240);
  } catch {
    return '';
  }
}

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

  async function queryBalanceWithHeaders(userId, apiKey, bearerToken) {
    const headers = buildSupabaseHeaders(apiKey, bearerToken);
    const mode = describeAuthMode(apiKey, bearerToken);

    // 1. Primary source of truth (matches src/services/supabase.ts): player_inventory.strekas
    try {
      const invResp = await fetchImpl(
        `${supabaseUrl}/rest/v1/player_inventory?user_id=eq.${encodeURIComponent(userId)}&select=strekas&limit=1`,
        { headers },
      );
      if (invResp.ok) {
        const rows = await invResp.json();
        if (Array.isArray(rows) && rows[0] && Object.prototype.hasOwnProperty.call(rows[0], 'strekas')) {
          const invBalance = parseStrictBalance(rows[0].strekas);
          if (invBalance !== null) {
            return { ok: true, balance: invBalance, source: 'player_inventory' };
          }
          console.error(
            `[streka-economy] Non-numeric player_inventory.strekas for user=${userId} (auth=${mode})`,
          );
        } else {
          console.warn(
            `[streka-economy] Empty player_inventory lookup for user=${userId} (auth=${mode}, rows=${Array.isArray(rows) ? rows.length : 'non-array'})`,
          );
        }
      } else {
        const snippet = await readErrorSnippet(invResp);
        console.error(
          `[streka-economy] GET player_inventory failed: HTTP ${invResp.status} (auth=${mode}, user=${userId}) ${snippet}`,
        );
      }
    } catch (err) {
      console.error(
        `[streka-economy] GET player_inventory threw (auth=${mode}, user=${userId}): ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    // 2. Fallback source of truth (matches src/services/supabase.ts): profiles.coins
    try {
      const profResp = await fetchImpl(
        `${supabaseUrl}/rest/v1/profiles?id=eq.${encodeURIComponent(userId)}&select=coins&limit=1`,
        { headers },
      );
      if (profResp.ok) {
        const rows = await profResp.json();
        if (Array.isArray(rows) && rows[0] && Object.prototype.hasOwnProperty.call(rows[0], 'coins')) {
          const profBalance = parseStrictBalance(rows[0].coins);
          if (profBalance !== null) {
            return { ok: true, balance: profBalance, source: 'profiles' };
          }
          console.error(
            `[streka-economy] Non-numeric profiles.coins for user=${userId} (auth=${mode})`,
          );
        } else {
          console.warn(
            `[streka-economy] Empty profiles lookup for user=${userId} (auth=${mode}, rows=${Array.isArray(rows) ? rows.length : 'non-array'})`,
          );
        }
      } else {
        const snippet = await readErrorSnippet(profResp);
        console.error(
          `[streka-economy] GET profiles failed: HTTP ${profResp.status} (auth=${mode}, user=${userId}) ${snippet}`,
        );
      }
    } catch (err) {
      console.error(
        `[streka-economy] GET profiles threw (auth=${mode}, user=${userId}): ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    return {
      ok: false,
      balance: null,
      error: 'Could not read verified Strekas balance from database.',
    };
  }

  async function fetchSupabaseBalance(userId, userToken) {
    if (!hasSupabase) {
      console.error(`[streka-economy] Missing SUPABASE_URL or key for balance lookup (user=${userId})`);
      return { ok: false, balance: null, error: 'Missing Supabase credentials for balance lookup.' };
    }

    // Attempt 1: service role key when configured (supports both legacy eyJ... JWT and new sb_secret_... keys)
    if (serviceRoleKey) {
      const res = await queryBalanceWithHeaders(userId, serviceRoleKey, serviceRoleKey);
      if (res.ok) return { ...res, usedUserToken: false };
    }

    // Attempt 2: caller's verified Supabase user JWT with anon/publishable/fallback apikey (satisfies RLS auth.uid() = user_id)
    if (userToken && isJwtLike(userToken)) {
      const res = await queryBalanceWithHeaders(userId, anonOrFallbackKey, userToken);
      if (res.ok) return { ...res, usedUserToken: true };
    }

    return {
      ok: false,
      balance: null,
      error: 'Could not read verified Strekas balance from database.',
    };
  }

  async function patchBalanceWithHeaders(userId, clean, apiKey, bearerToken) {
    const headers = buildSupabaseHeaders(apiKey, bearerToken, {
      'Content-Type': 'application/json',
      Prefer: 'return=representation',
    });
    const mode = describeAuthMode(apiKey, bearerToken);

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
        if (!invOk) {
          console.warn(`[streka-economy] PATCH player_inventory matched 0 rows (auth=${mode}, user=${userId})`);
        }
      } else {
        const snippet = await readErrorSnippet(r1);
        console.error(
          `[streka-economy] PATCH player_inventory failed: HTTP ${r1.status} (auth=${mode}, user=${userId}) ${snippet}`,
        );
      }
    } catch (err) {
      console.error(
        `[streka-economy] PATCH player_inventory threw (auth=${mode}, user=${userId}): ${err instanceof Error ? err.message : String(err)}`,
      );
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
        if (!profOk) {
          console.warn(`[streka-economy] PATCH profiles matched 0 rows (auth=${mode}, user=${userId})`);
        }
      } else {
        const snippet = await readErrorSnippet(r2);
        console.error(
          `[streka-economy] PATCH profiles failed: HTTP ${r2.status} (auth=${mode}, user=${userId}) ${snippet}`,
        );
      }
    } catch (err) {
      console.error(
        `[streka-economy] PATCH profiles threw (auth=${mode}, user=${userId}): ${err instanceof Error ? err.message : String(err)}`,
      );
      profOk = false;
    }

    return invOk || profOk;
  }

  async function writeSupabaseBalance(userId, newBalance, userToken, preferUserToken = false) {
    const clean = parseStrictBalance(newBalance);
    if (clean === null || !hasSupabase) return false;

    if (!preferUserToken && serviceRoleKey) {
      const ok = await patchBalanceWithHeaders(userId, clean, serviceRoleKey, serviceRoleKey);
      if (ok) return true;
    }

    if (userToken && isJwtLike(userToken)) {
      const ok = await patchBalanceWithHeaders(userId, clean, anonOrFallbackKey, userToken);
      if (ok) return true;
    }

    if (preferUserToken && serviceRoleKey) {
      return patchBalanceWithHeaders(userId, clean, serviceRoleKey, serviceRoleKey);
    }

    return false;
  }

  return {
    /** Exposed for unit tests / offline dev seeding only. */
    _setMemBalanceForTest(userId, amount) {
      return setMemBalance(userId, amount);
    },

    async getBalance(userId, userToken) {
      if (!userId || typeof userId !== 'string') return null;
      if (hasSupabase) {
        const res = await fetchSupabaseBalance(userId, userToken);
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
        let current = null;
        let usedUserToken = false;

        if (hasSupabase) {
          const readRes = await fetchSupabaseBalance(userId, opts.userToken);
          if (!readRes.ok || readRes.balance === null) {
            return {
              ok: false,
              balance: null,
              error: readRes.error || 'Unable to verify Strekas balance. Transaction aborted.',
            };
          }
          current = readRes.balance;
          usedUserToken = Boolean(readRes.usedUserToken);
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
          const persisted = await writeSupabaseBalance(userId, next, opts.userToken, usedUserToken);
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
          const key = serviceRoleKey || anonOrFallbackKey;
          const resp = await fetchImpl(
            `${supabaseUrl}/rest/v1/profiles?id=eq.${encodeURIComponent(userId)}&select=id,username,level&limit=1`,
            {
              headers: buildSupabaseHeaders(key, key),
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
