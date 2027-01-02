// ============================================================================
// STREKA BUNKER — Server API Routes (ESM, zero TypeScript runtime dependencies)
// Exported contract: registerBunkerRoutes(app, deps)
// ============================================================================
import { buildSupabaseHeaders } from './economy.js';

const BUNKER_MAX_OBJECTS = 160;
const BUNKER_VIEW_DWELL_MS = 5000;
const BUNKER_MIN_DWELL_MS = 4500;
const BUNKER_COOLDOWN_MS = 24 * 60 * 60 * 1000;
const MAX_MEM_BUNKERS = 2000;
const MAX_MEM_INTERACTIONS = 25000;

const DEFAULT_THEME_ID = 'theme_tactical_concrete';
const DEFAULT_LIGHTING_ID = 'tactical_warm';
const DEFAULT_BACKDROP_ID = 'underground';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const GUEST_ID_RE = /^[a-zA-Z0-9_-]{8,64}$/;

const FLOORS = Object.freeze({
  [-1]: Object.freeze({ id: -1, code: 'basement', name: 'Basement', unlockPrice: 1200, width: 1600, height: 560 }),
  [1]: Object.freeze({ id: 1, code: 'main', name: 'Main Floor', unlockPrice: 0, width: 1600, height: 640 }),
  [2]: Object.freeze({ id: 2, code: 'upper', name: 'Upper Floor', unlockPrice: 1800, width: 1600, height: 560 }),
});

const VALID_LIGHTING = new Set(['tactical_warm', 'led', 'neon', 'spotlight', 'alarm', 'cyber_pulse']);
const VALID_BACKDROPS = new Set(['underground', 'city', 'space', 'beach', 'tactical']);

const ALL_FLOORS = [-1, 1, 2];
const UPPER_AND_MAIN = [1, 2];
const BASEMENT_AND_MAIN = [-1, 1];

// Server-authoritative mirror of src/data/bunkerCatalog.ts (IDs, prices, dimensions, floor rules, unlock rules)
const CATALOG_ITEMS = [
  // Themes (7)
  { id: 'theme_tactical_concrete', category: 'theme', price: 0, width: 1600, height: 640, allowedFloors: ALL_FLOORS },
  { id: 'theme_cyber_neon', category: 'theme', price: 650, width: 1600, height: 640, allowedFloors: ALL_FLOORS },
  { id: 'theme_gold_vault', category: 'theme', price: 1200, width: 1600, height: 640, allowedFloors: ALL_FLOORS },
  { id: 'theme_orbital_deck', category: 'theme', price: 1100, width: 1600, height: 640, allowedFloors: ALL_FLOORS },
  { id: 'theme_sunset_villa', category: 'theme', price: 850, width: 1600, height: 640, allowedFloors: ALL_FLOORS },
  { id: 'theme_red_alert', category: 'theme', price: 900, width: 1600, height: 640, allowedFloors: ALL_FLOORS },
  { id: 'theme_midnight_arcade', category: 'theme', price: 750, width: 1600, height: 640, allowedFloors: ALL_FLOORS },

  // Structure & Multi-Level Pieces (12)
  { id: 'struct_catwalk_short', category: 'structure', price: 0, width: 140, height: 20, allowedFloors: ALL_FLOORS },
  { id: 'struct_catwalk_med', category: 'structure', price: 80, width: 260, height: 20, allowedFloors: ALL_FLOORS },
  { id: 'struct_catwalk_long', category: 'structure', price: 140, width: 400, height: 20, allowedFloors: ALL_FLOORS },
  { id: 'struct_wood_platform', category: 'structure', price: 60, width: 220, height: 22, allowedFloors: ALL_FLOORS },
  { id: 'struct_glass_bridge', category: 'structure', price: 160, width: 240, height: 18, allowedFloors: ALL_FLOORS },
  { id: 'struct_riser_block', category: 'structure', price: 0, width: 120, height: 80, allowedFloors: ALL_FLOORS },
  { id: 'struct_tactical_wall', category: 'structure', price: 90, width: 36, height: 180, allowedFloors: ALL_FLOORS },
  { id: 'struct_cover_crate', category: 'structure', price: 50, width: 64, height: 36, allowedFloors: ALL_FLOORS },
  { id: 'struct_stairs_lr', category: 'structure', price: 0, width: 160, height: 120, allowedFloors: ALL_FLOORS },
  { id: 'struct_stairs_rl', category: 'structure', price: 60, width: 160, height: 120, allowedFloors: ALL_FLOORS },
  { id: 'struct_ramp_lr', category: 'structure', price: 100, width: 180, height: 96, allowedFloors: ALL_FLOORS },
  { id: 'struct_ladder_tall', category: 'structure', price: 0, width: 48, height: 220, allowedFloors: ALL_FLOORS },

  // Sculptures (10)
  { id: 'sculp_maduro_bust', category: 'sculpture', price: 550, width: 112, height: 168, allowedFloors: ALL_FLOORS },
  { id: 'sculp_trump_gold_bust', category: 'sculpture', price: 650, width: 116, height: 172, allowedFloors: ALL_FLOORS },
  { id: 'sculp_golden_ar', category: 'sculpture', price: 780, width: 180, height: 130, allowedFloors: ALL_FLOORS },
  { id: 'sculp_golden_grenade', category: 'sculpture', price: 480, width: 108, height: 144, allowedFloors: ALL_FLOORS },
  { id: 'sculp_gigachad_bust', category: 'sculpture', price: 600, width: 116, height: 176, allowedFloors: ALL_FLOORS },
  { id: 'sculp_doge_tactical', category: 'sculpture', price: 520, width: 110, height: 152, allowedFloors: ALL_FLOORS },
  { id: 'sculp_diamond_skull', category: 'sculpture', price: 950, width: 120, height: 164, allowedFloors: ALL_FLOORS },
  { id: 'sculp_streka_fist', category: 'sculpture', price: 880, width: 128, height: 184, allowedFloors: ALL_FLOORS },
  { id: 'sculp_trollface_monolith', category: 'sculpture', price: 700, width: 114, height: 170, allowedFloors: ALL_FLOORS },
  { id: 'sculp_golden_nuke', category: 'sculpture', price: 920, width: 118, height: 196, allowedFloors: ALL_FLOORS },

  // Earned Rank Trophies (6) — price: 0, strictly earned via player level
  { id: 'trophy_rank_bronze', category: 'trophy', price: 0, width: 68, height: 104, allowedFloors: ALL_FLOORS, unlockBy: { type: 'rank', id: 'rank_bronze', minLevel: 5 } },
  { id: 'trophy_rank_silver', category: 'trophy', price: 0, width: 72, height: 112, allowedFloors: ALL_FLOORS, unlockBy: { type: 'rank', id: 'rank_silver', minLevel: 10 } },
  { id: 'trophy_rank_gold', category: 'trophy', price: 0, width: 76, height: 120, allowedFloors: ALL_FLOORS, unlockBy: { type: 'rank', id: 'rank_gold', minLevel: 20 } },
  { id: 'trophy_rank_platinum', category: 'trophy', price: 0, width: 80, height: 128, allowedFloors: ALL_FLOORS, unlockBy: { type: 'rank', id: 'rank_platinum', minLevel: 35 } },
  { id: 'trophy_rank_diamond', category: 'trophy', price: 0, width: 84, height: 136, allowedFloors: ALL_FLOORS, unlockBy: { type: 'rank', id: 'rank_diamond', minLevel: 50 } },
  { id: 'trophy_rank_legend', category: 'trophy', price: 0, width: 92, height: 148, allowedFloors: ALL_FLOORS, unlockBy: { type: 'rank', id: 'rank_legend', minLevel: 75 } },

  // Earned Achievement Trophies (12) — price: 0, strictly earned via canonical Track 1 achievement IDs
  { id: 'trophy_first_blood', category: 'trophy', price: 0, width: 64, height: 98, allowedFloors: ALL_FLOORS, unlockBy: { type: 'achievement', id: 'ach_first_blood' } },
  { id: 'trophy_centurion', category: 'trophy', price: 0, width: 72, height: 108, allowedFloors: ALL_FLOORS, unlockBy: { type: 'achievement', id: 'ach_centurion' } },
  { id: 'trophy_reaper', category: 'trophy', price: 0, width: 76, height: 120, allowedFloors: ALL_FLOORS, unlockBy: { type: 'achievement', id: 'ach_reaper' } },
  { id: 'trophy_headhunter', category: 'trophy', price: 0, width: 70, height: 106, allowedFloors: ALL_FLOORS, unlockBy: { type: 'achievement', id: 'ach_headhunter' } },
  { id: 'trophy_nuke_core', category: 'trophy', price: 0, width: 78, height: 118, allowedFloors: ALL_FLOORS, unlockBy: { type: 'achievement', id: 'ach_nuke_commander' } },
  { id: 'trophy_gungame_crown', category: 'trophy', price: 0, width: 74, height: 112, allowedFloors: ALL_FLOORS, unlockBy: { type: 'achievement', id: 'ach_gungame_victor' } },
  { id: 'trophy_mirror_prism', category: 'trophy', price: 0, width: 70, height: 114, allowedFloors: ALL_FLOORS, unlockBy: { type: 'achievement', id: 'ach_mirror_master' } },
  { id: 'trophy_ctf_banner', category: 'trophy', price: 0, width: 72, height: 128, allowedFloors: ALL_FLOORS, unlockBy: { type: 'achievement', id: 'ach_ctf_hero' } },
  { id: 'trophy_airdrop_chute', category: 'trophy', price: 0, width: 74, height: 112, allowedFloors: ALL_FLOORS, unlockBy: { type: 'achievement', id: 'ach_airdrop_ace' } },
  { id: 'trophy_jetpack_wings', category: 'trophy', price: 0, width: 82, height: 108, allowedFloors: ALL_FLOORS, unlockBy: { type: 'achievement', id: 'ach_jetpack_pilot' } },
  { id: 'trophy_golden_vault', category: 'trophy', price: 0, width: 78, height: 114, allowedFloors: ALL_FLOORS, unlockBy: { type: 'achievement', id: 'ach_tycoon' } },
  { id: 'trophy_architect_blueprint', category: 'trophy', price: 0, width: 84, height: 104, allowedFloors: ALL_FLOORS, unlockBy: { type: 'achievement', id: 'ach_bunker_architect' } },

  // Furniture & Interactive Props (14)
  { id: 'furn_tactical_bed', category: 'furniture', price: 220, width: 152, height: 68, allowedFloors: ALL_FLOORS },
  { id: 'furn_luxury_bed', category: 'furniture', price: 420, width: 184, height: 78, allowedFloors: UPPER_AND_MAIN },
  { id: 'furn_trampoline', category: 'furniture', price: 360, width: 136, height: 44, allowedFloors: ALL_FLOORS },
  { id: 'furn_tactical_sofa', category: 'furniture', price: 240, width: 164, height: 72, allowedFloors: ALL_FLOORS },
  { id: 'furn_arcade_cabinet', category: 'furniture', price: 440, width: 82, height: 146, allowedFloors: ALL_FLOORS },
  { id: 'furn_gaming_pc_desk', category: 'furniture', price: 520, width: 168, height: 112, allowedFloors: ALL_FLOORS },
  { id: 'furn_armored_safe', category: 'furniture', price: 620, width: 112, height: 128, allowedFloors: BASEMENT_AND_MAIN },
  { id: 'furn_neon_sign_streka', category: 'furniture', price: 280, width: 172, height: 62, allowedFloors: ALL_FLOORS },
  { id: 'furn_jukebox', category: 'furniture', price: 460, width: 88, height: 138, allowedFloors: ALL_FLOORS },
  { id: 'furn_light_switch', category: 'furniture', price: 300, width: 48, height: 76, allowedFloors: ALL_FLOORS },
  { id: 'furn_mannequin', category: 'furniture', price: 380, width: 78, height: 142, allowedFloors: ALL_FLOORS },
  { id: 'furn_vending_machine', category: 'furniture', price: 340, width: 92, height: 148, allowedFloors: ALL_FLOORS },
  { id: 'furn_weight_bench', category: 'furniture', price: 260, width: 144, height: 92, allowedFloors: BASEMENT_AND_MAIN },
  { id: 'furn_holo_war_table', category: 'furniture', price: 680, width: 192, height: 108, allowedFloors: UPPER_AND_MAIN },

  // Weapon Racks (15 — all WeaponId variants)
  { id: 'rack_pistol', category: 'weapon_rack', price: 150, width: 76, height: 64, allowedFloors: ALL_FLOORS },
  { id: 'rack_lpistol', category: 'weapon_rack', price: 180, width: 80, height: 64, allowedFloors: ALL_FLOORS },
  { id: 'rack_mpistol', category: 'weapon_rack', price: 220, width: 82, height: 66, allowedFloors: ALL_FLOORS },
  { id: 'rack_revolver', category: 'weapon_rack', price: 260, width: 84, height: 66, allowedFloors: ALL_FLOORS },
  { id: 'rack_deagle', category: 'weapon_rack', price: 320, width: 86, height: 68, allowedFloors: ALL_FLOORS },
  { id: 'rack_ar', category: 'weapon_rack', price: 300, width: 126, height: 74, allowedFloors: ALL_FLOORS },
  { id: 'rack_smg', category: 'weapon_rack', price: 280, width: 112, height: 72, allowedFloors: ALL_FLOORS },
  { id: 'rack_shotgun', category: 'weapon_rack', price: 340, width: 124, height: 74, allowedFloors: ALL_FLOORS },
  { id: 'rack_dmr', category: 'weapon_rack', price: 380, width: 136, height: 76, allowedFloors: ALL_FLOORS },
  { id: 'rack_lmg', category: 'weapon_rack', price: 440, width: 142, height: 80, allowedFloors: ALL_FLOORS },
  { id: 'rack_sniper', category: 'weapon_rack', price: 460, width: 152, height: 78, allowedFloors: ALL_FLOORS },
  { id: 'rack_knife', category: 'weapon_rack', price: 160, width: 72, height: 64, allowedFloors: ALL_FLOORS },
  { id: 'rack_gl', category: 'weapon_rack', price: 620, width: 134, height: 82, allowedFloors: ALL_FLOORS },
  { id: 'rack_flamer', category: 'weapon_rack', price: 640, width: 144, height: 84, allowedFloors: ALL_FLOORS },
  { id: 'rack_rpg', category: 'weapon_rack', price: 720, width: 158, height: 86, allowedFloors: ALL_FLOORS },

  // Shooting-Range Kit (9)
  { id: 'range_target_static', category: 'shooting_range', price: 160, width: 68, height: 122, allowedFloors: ALL_FLOORS },
  { id: 'range_target_moving', category: 'shooting_range', price: 360, width: 240, height: 128, allowedFloors: ALL_FLOORS },
  { id: 'range_dps_dummy', category: 'shooting_range', price: 450, width: 76, height: 132, allowedFloors: ALL_FLOORS },
  { id: 'range_sandbag_barrier', category: 'shooting_range', price: 140, width: 124, height: 62, allowedFloors: ALL_FLOORS },
  { id: 'range_cqb_wall', category: 'shooting_range', price: 220, width: 54, height: 176, allowedFloors: ALL_FLOORS },
  { id: 'range_explosive_barrel', category: 'shooting_range', price: 320, width: 60, height: 88, allowedFloors: ALL_FLOORS },
  { id: 'range_steel_popper', category: 'shooting_range', price: 240, width: 56, height: 110, allowedFloors: ALL_FLOORS },
  { id: 'range_ballistic_shield', category: 'shooting_range', price: 280, width: 44, height: 160, allowedFloors: ALL_FLOORS },
  { id: 'range_ammo_crate', category: 'shooting_range', price: 260, width: 96, height: 64, allowedFloors: ALL_FLOORS },
];

const CATALOG_MAP = new Map(CATALOG_ITEMS.map((item) => [item.id, item]));
const THEME_IDS = new Set(CATALOG_ITEMS.filter((i) => i.category === 'theme').map((i) => i.id));

function isValidAccountUserId(raw) {
  if (typeof raw !== 'string') return false;
  const s = raw.trim();
  if (!s || s.toLowerCase().startsWith('guest_')) return false;
  return UUID_RE.test(s);
}

function sanitizeGuestId(raw) {
  if (typeof raw !== 'string') return '';
  const s = raw.trim();
  if (!GUEST_ID_RE.test(s)) return '';
  return s.startsWith('guest_') ? s : `guest_${s}`;
}

function normalizeFloors(rawFloors) {
  const set = new Set([1]);
  if (Array.isArray(rawFloors)) {
    for (const f of rawFloors) {
      const n = Number(f);
      if (n === -1 || n === 1 || n === 2) set.add(n);
    }
  }
  return Array.from(set).sort((a, b) => a - b);
}

function normalizeOwnedItems(rawItems) {
  const set = new Set([DEFAULT_THEME_ID]);
  if (Array.isArray(rawItems)) {
    for (const id of rawItems) {
      if (typeof id === 'string' && CATALOG_MAP.has(id)) {
        set.add(id);
      }
    }
  }
  return Array.from(set);
}

function defaultBunker(userId) {
  return {
    userId,
    title: '',
    bio: '',
    unlockedFloors: [1],
    themeId: DEFAULT_THEME_ID,
    lightingPreset: DEFAULT_LIGHTING_ID,
    backdropId: DEFAULT_BACKDROP_ID,
    ownedItems: [DEFAULT_THEME_ID],
    objects: [],
    views: 0,
    likes: 0,
    updatedAt: new Date().toISOString(),
  };
}

function cloneBunker(b) {
  return {
    ...b,
    unlockedFloors: [...b.unlockedFloors],
    ownedItems: [...b.ownedItems],
    objects: b.objects.map((o) => ({ ...o, ...(o.meta ? { meta: { ...o.meta } } : {}) })),
  };
}

function rowToBunker(row, fallbackUserId) {
  const views = Math.max(0, Math.floor(Number(row.views ?? 0) || 0));
  const rawLikes = Math.max(0, Math.floor(Number(row.likes ?? 0) || 0));
  // Guarantee invariant: likes <= views
  const likes = Math.min(rawLikes, views);
  const themeId = typeof row.theme_id === 'string' && THEME_IDS.has(row.theme_id) ? row.theme_id : DEFAULT_THEME_ID;
  const lightingPreset =
    typeof row.lighting_preset === 'string' && VALID_LIGHTING.has(row.lighting_preset)
      ? row.lighting_preset
      : DEFAULT_LIGHTING_ID;
  const backdropId =
    typeof row.backdrop_id === 'string' && VALID_BACKDROPS.has(row.backdrop_id)
      ? row.backdrop_id
      : DEFAULT_BACKDROP_ID;

  return {
    userId: String(row.user_id || fallbackUserId),
    title: typeof row.title === 'string' ? row.title.slice(0, 48) : '',
    bio: typeof row.bio === 'string' ? row.bio.slice(0, 160) : '',
    unlockedFloors: normalizeFloors(row.unlocked_floors),
    themeId,
    lightingPreset,
    backdropId,
    ownedItems: normalizeOwnedItems(row.owned_items),
    objects: Array.isArray(row.objects) ? row.objects.slice(0, BUNKER_MAX_OBJECTS) : [],
    views,
    likes,
    updatedAt: row.updated_at ? String(row.updated_at) : new Date().toISOString(),
  };
}

export function registerBunkerRoutes(app, deps) {
  const verifyUserToken = deps?.verifyUserToken;
  const extractBearerToken = deps?.extractBearerToken || ((req) => {
    const auth = String(req.headers?.authorization || '');
    return auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
  });
  const sb = deps?.supabase || { url: '', serviceKey: '', key: '', configured: false, hasServiceRole: false };
  const economy = deps?.economy || {};
  const onBunkerUpdated = typeof deps?.onBunkerUpdated === 'function' ? deps.onBunkerUpdated : null;

  /** @type {Map<string, ReturnType<typeof defaultBunker>>} */
  const bunkerStore = new Map();
  /** @type {Map<string, number>} key: `${ownerId}|${visitorKey}|${kind}` -> lastAtMs */
  const interactionStore = new Map();
  /** @type {Map<string, Promise<unknown>>} */
  const userLocks = new Map();

  function withUserLock(key, fn) {
    const prev = userLocks.get(key) || Promise.resolve();
    const run = prev.then(fn, fn);
    const cleanup = run.finally(() => {
      if (userLocks.get(key) === cleanup) userLocks.delete(key);
    });
    userLocks.set(key, cleanup);
    return run;
  }

  function setMemBunker(userId, bunker) {
    if (bunkerStore.has(userId)) bunkerStore.delete(userId);
    bunkerStore.set(userId, cloneBunker(bunker));
    while (bunkerStore.size > MAX_MEM_BUNKERS) {
      const oldestKey = bunkerStore.keys().next().value;
      if (oldestKey === undefined) break;
      bunkerStore.delete(oldestKey);
    }
  }

  function setMemInteraction(ownerId, visitorKey, kind, tsMs) {
    const k = `${ownerId}|${visitorKey}|${kind}`;
    interactionStore.set(k, tsMs);
    if (interactionStore.size > MAX_MEM_INTERACTIONS) {
      const cutoff = Date.now() - BUNKER_COOLDOWN_MS;
      for (const [key, at] of interactionStore.entries()) {
        if (at < cutoff || interactionStore.size > MAX_MEM_INTERACTIONS) {
          interactionStore.delete(key);
        }
        if (interactionStore.size <= Math.floor(MAX_MEM_INTERACTIONS * 0.85)) break;
      }
    }
  }

  function getMemInteraction(ownerId, visitorKey, kind) {
    return interactionStore.get(`${ownerId}|${visitorKey}|${kind}`) ?? null;
  }

  function sbServiceHeaders(extra = {}) {
    return buildSupabaseHeaders(sb.serviceKey, sb.serviceKey, extra);
  }

  async function loadBunker(userId) {
    const cached = bunkerStore.get(userId);
    if (sb.hasServiceRole && sb.url && sb.serviceKey) {
      try {
        const resp = await fetch(
          `${sb.url}/rest/v1/player_bunkers?user_id=eq.${encodeURIComponent(userId)}&limit=1`,
          { headers: sbServiceHeaders() },
        );
        if (resp.ok) {
          const rows = await resp.json();
          if (Array.isArray(rows) && rows.length > 0) {
            const loaded = rowToBunker(rows[0], userId);
            setMemBunker(userId, loaded);
            return loaded;
          }
          // Not yet saved in DB: return cached memory copy if present, else starter Bunker
          if (cached) return cloneBunker(cached);
          const starter = defaultBunker(userId);
          setMemBunker(userId, starter);
          return starter;
        }
      } catch {
        // Fall back cleanly to memory store on transient network errors
      }
    }

    if (cached) return cloneBunker(cached);
    const starter = defaultBunker(userId);
    setMemBunker(userId, starter);
    return starter;
  }

  async function persistBunker(bunker) {
    // Enforce invariant before saving
    bunker.views = Math.max(0, Math.floor(bunker.views || 0));
    bunker.likes = Math.max(0, Math.min(bunker.views, Math.floor(bunker.likes || 0)));
    bunker.updatedAt = new Date().toISOString();
    setMemBunker(bunker.userId, bunker);

    if (sb.hasServiceRole && sb.url && sb.serviceKey) {
      try {
        const resp = await fetch(`${sb.url}/rest/v1/player_bunkers?on_conflict=user_id`, {
          method: 'POST',
          headers: sbServiceHeaders({
            'Content-Type': 'application/json',
            Prefer: 'resolution=merge-duplicates,return=minimal',
          }),
          body: JSON.stringify({
            user_id: bunker.userId,
            title: bunker.title,
            bio: bunker.bio,
            unlocked_floors: bunker.unlockedFloors,
            theme_id: bunker.themeId,
            lighting_preset: bunker.lightingPreset,
            backdrop_id: bunker.backdropId,
            owned_items: bunker.ownedItems,
            objects: bunker.objects,
            views: bunker.views,
            likes: bunker.likes,
          }),
        });
        if (!resp.ok) {
          // Keep memory store consistent even if migration hasn't been applied yet
          return false;
        }
        return true;
      } catch {
        return false;
      }
    }
    return true;
  }

  async function getLastInteractionMs(ownerId, visitorKey, kind) {
    const mem = getMemInteraction(ownerId, visitorKey, kind);
    if (sb.hasServiceRole && sb.url && sb.serviceKey) {
      try {
        const resp = await fetch(
          `${sb.url}/rest/v1/bunker_interactions?bunker_owner_id=eq.${encodeURIComponent(ownerId)}&visitor_key=eq.${encodeURIComponent(visitorKey)}&kind=eq.${encodeURIComponent(kind)}&select=last_at&limit=1`,
          { headers: sbServiceHeaders() },
        );
        if (resp.ok) {
          const rows = await resp.json();
          if (Array.isArray(rows) && rows.length > 0 && rows[0].last_at) {
            const dbMs = Date.parse(String(rows[0].last_at));
            if (!Number.isNaN(dbMs)) {
              const latest = mem ? Math.max(mem, dbMs) : dbMs;
              setMemInteraction(ownerId, visitorKey, kind, latest);
              return latest;
            }
          }
        }
      } catch {
        // Use memory fallback
      }
    }
    return mem;
  }

  async function recordInteractionMs(ownerId, visitorKey, kind, tsMs) {
    setMemInteraction(ownerId, visitorKey, kind, tsMs);
    if (sb.hasServiceRole && sb.url && sb.serviceKey) {
      try {
        await fetch(`${sb.url}/rest/v1/bunker_interactions?on_conflict=bunker_owner_id,visitor_key,kind`, {
          method: 'POST',
          headers: sbServiceHeaders({
            'Content-Type': 'application/json',
            Prefer: 'resolution=merge-duplicates,return=minimal',
          }),
          body: JSON.stringify({
            bunker_owner_id: ownerId,
            visitor_key: visitorKey,
            kind,
            last_at: new Date(tsMs).toISOString(),
          }),
        });
      } catch {
        // Memory store already recorded cooldown
      }
    }
  }

  async function fetchUnlockedAchievementsFromDb(userId) {
    if (!sb.hasServiceRole || !sb.url || !sb.serviceKey) return null;
    try {
      const resp = await fetch(
        `${sb.url}/rest/v1/player_achievements?user_id=eq.${encodeURIComponent(userId)}&select=achievement_id`,
        { headers: sbServiceHeaders() },
      );
      if (!resp.ok) return null;
      const rows = await resp.json();
      if (!Array.isArray(rows)) return null;
      return new Set(rows.map((r) => String(r.achievement_id || '')).filter(Boolean));
    } catch {
      return null;
    }
  }

  async function resolveAuthUser(req) {
    const token = extractBearerToken(req);
    if (!token || typeof verifyUserToken !== 'function') return { user: null, token: '' };
    try {
      const user = await verifyUserToken(token);
      if (user && isValidAccountUserId(user.userId)) {
        return { user, token };
      }
    } catch {
      // Invalid token
    }
    return { user: null, token: '' };
  }

  async function resolveVisitor(req, bodyGuestId) {
    const { user } = await resolveAuthUser(req);
    if (user) {
      return { visitorKey: `user:${user.userId}`, userId: user.userId, isGuest: false };
    }
    const rawGuest =
      typeof bodyGuestId === 'string' && bodyGuestId
        ? bodyGuestId
        : typeof req.query?.viewerGuestId === 'string'
          ? req.query.viewerGuestId
          : '';
    const gid = sanitizeGuestId(rawGuest);
    if (gid) {
      return { visitorKey: `guest:${gid}`, userId: null, isGuest: true };
    }
    return null;
  }

  async function buildViewerState(ownerId, visitor) {
    const now = Date.now();
    if (!visitor) {
      return {
        canViewNow: true,
        canLikeNow: true,
        viewedRecently: false,
        likedRecently: false,
        isOwner: false,
        nextViewEligibleAt: null,
        nextLikeEligibleAt: null,
      };
    }

    const [lastView, lastLike] = await Promise.all([
      getLastInteractionMs(ownerId, visitor.visitorKey, 'view'),
      getLastInteractionMs(ownerId, visitor.visitorKey, 'like'),
    ]);

    const viewedRecently = lastView !== null && now - lastView < BUNKER_COOLDOWN_MS;
    const likedRecently = lastLike !== null && now - lastLike < BUNKER_COOLDOWN_MS;

    const isOwner = Boolean(visitor.userId && visitor.userId.toLowerCase() === ownerId.toLowerCase());
    return {
      canViewNow: !viewedRecently,
      canLikeNow: !isOwner && !likedRecently,
      viewedRecently,
      likedRecently,
      isOwner,
      nextViewEligibleAt: viewedRecently ? lastView + BUNKER_COOLDOWN_MS : null,
      nextLikeEligibleAt: !isOwner && likedRecently ? lastLike + BUNKER_COOLDOWN_MS : null,
    };
  }

  // --------------------------------------------------------------------------
  // 1. GET /api/bunker/:userId
  // --------------------------------------------------------------------------
  app.get('/api/bunker/:userId', async (req, res) => {
    const targetUserId = String(req.params.userId || '').trim();
    if (!isValidAccountUserId(targetUserId)) {
      res.status(400).json({ ok: false, error: 'Guests do not own Bunkers. Valid account ID required.' });
      return;
    }

    try {
      const visitor = await resolveVisitor(req);
      const [bunker, ownerSummary, viewerState] = await Promise.all([
        loadBunker(targetUserId),
        typeof economy.getProfileSummary === 'function'
          ? economy.getProfileSummary(targetUserId).catch(() => null)
          : Promise.resolve(null),
        buildViewerState(targetUserId, visitor),
      ]);

      res.set('Cache-Control', 'no-store');
      res.json({
        ok: true,
        bunker: {
          ...bunker,
          ownerSummary,
          viewerState,
        },
        ownerSummary,
        viewerState,
      });
    } catch {
      res.status(500).json({ ok: false, error: 'Failed to load Bunker.' });
    }
  });

  // --------------------------------------------------------------------------
  // 2. POST /api/bunker/save
  // --------------------------------------------------------------------------
  app.post('/api/bunker/save', async (req, res) => {
    const { user } = await resolveAuthUser(req);
    if (!user) {
      res.status(401).json({ ok: false, error: 'Guests cannot own a Bunker. Sign in with an account.' });
      return;
    }

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const userId = user.userId;

    try {
      const result = await withUserLock(userId, async () => {
        const bunker = await loadBunker(userId);
        const ownedSet = new Set(bunker.ownedItems);
        const unlockedFloorSet = new Set(bunker.unlockedFloors);

        // Validate theme
        const nextThemeId = typeof body.themeId === 'string' ? body.themeId.trim() : bunker.themeId;
        if (!THEME_IDS.has(nextThemeId)) {
          return { status: 400, payload: { ok: false, error: `Unknown themeId: ${nextThemeId}` } };
        }
        const themeItem = CATALOG_MAP.get(nextThemeId);
        if (themeItem && themeItem.price > 0 && !ownedSet.has(nextThemeId)) {
          return { status: 403, payload: { ok: false, error: `Theme not owned: ${nextThemeId}` } };
        }

        // Validate lighting & backdrop
        const nextLighting =
          typeof body.lightingPreset === 'string' ? body.lightingPreset.trim() : bunker.lightingPreset;
        if (!VALID_LIGHTING.has(nextLighting)) {
          return { status: 400, payload: { ok: false, error: `Invalid lightingPreset: ${nextLighting}` } };
        }
        const nextBackdrop = typeof body.backdropId === 'string' ? body.backdropId.trim() : bunker.backdropId;
        if (!VALID_BACKDROPS.has(nextBackdrop)) {
          return { status: 400, payload: { ok: false, error: `Invalid backdropId: ${nextBackdrop}` } };
        }

        // Validate optional title / bio
        const nextTitle =
          typeof body.title === 'string' ? body.title.trim().slice(0, 48) : bunker.title;
        const nextBio =
          typeof body.bio === 'string' ? body.bio.trim().slice(0, 160) : bunker.bio;

        // Validate objects list
        if (!Array.isArray(body.objects)) {
          return { status: 400, payload: { ok: false, error: 'objects must be an array.' } };
        }
        if (body.objects.length > BUNKER_MAX_OBJECTS) {
          return {
            status: 400,
            payload: { ok: false, error: `Object cap exceeded (max ${BUNKER_MAX_OBJECTS} objects).` },
          };
        }

        // Lazy-load owner level & DB achievements only if objects contain earned trophies
        let ownerLevel = null;
        let dbAchievements = undefined; // undefined = not yet queried, null = unavailable, Set = queried
        const sanitizedObjects = [];
        const seenUids = new Set();

        for (let i = 0; i < body.objects.length; i++) {
          const raw = body.objects[i];
          if (!raw || typeof raw !== 'object') {
            return { status: 400, payload: { ok: false, error: `Invalid object at index ${i}.` } };
          }

          const itemId = typeof raw.itemId === 'string' ? raw.itemId.trim() : '';
          const catalogItem = CATALOG_MAP.get(itemId);
          if (!catalogItem || catalogItem.category === 'theme') {
            return { status: 400, payload: { ok: false, error: `Invalid placeable catalog item: ${itemId}` } };
          }

          const floor = Number(raw.floor);
          const floorDef = FLOORS[floor];
          if (!floorDef || !unlockedFloorSet.has(floor)) {
            return { status: 403, payload: { ok: false, error: `Floor ${floor} is not unlocked.` } };
          }
          if (!catalogItem.allowedFloors.includes(floor)) {
            return {
              status: 400,
              payload: { ok: false, error: `Item ${itemId} cannot be placed on floor ${floor}.` },
            };
          }

          const x = Number(raw.x);
          const y = Number(raw.y);
          const width = raw.width !== undefined ? Number(raw.width) : catalogItem.width;
          const height = raw.height !== undefined ? Number(raw.height) : catalogItem.height;

          if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(width) || !Number.isFinite(height)) {
            return { status: 400, payload: { ok: false, error: `Non-finite coordinates on object ${i}.` } };
          }
          const minW = Math.max(16, Math.floor(catalogItem.width * 0.5));
          const maxW = Math.min(floorDef.width, Math.ceil(catalogItem.width * 1.5));
          const minH = Math.max(16, Math.floor(catalogItem.height * 0.5));
          const maxH = Math.min(floorDef.height, Math.ceil(catalogItem.height * 1.5));
          if (width < minW || width > maxW || height < minH || height > maxH) {
            return { status: 400, payload: { ok: false, error: `Invalid dimensions for ${itemId}.` } };
          }
          if (x < 0 || y < 0 || x + width > floorDef.width || y + height > floorDef.height) {
            return {
              status: 400,
              payload: {
                ok: false,
                error: `Object ${itemId} is out of bounds for floor ${floor} (${floorDef.width}x${floorDef.height}).`,
              },
            };
          }

          // Ownership / Earned-Unlock Verification
          if (catalogItem.unlockBy) {
            if (catalogItem.unlockBy.type === 'rank') {
              if (ownerLevel === null) {
                const summary =
                  typeof economy.getProfileSummary === 'function'
                    ? await economy.getProfileSummary(userId).catch(() => null)
                    : null;
                ownerLevel = summary ? Math.max(1, Number(summary.level) || 1) : 1;
              }
              if (ownerLevel < catalogItem.unlockBy.minLevel && !ownedSet.has(itemId)) {
                return {
                  status: 403,
                  payload: {
                    ok: false,
                    error: `Rank trophy ${itemId} requires Level ${catalogItem.unlockBy.minLevel}.`,
                  },
                };
              }
            } else if (catalogItem.unlockBy.type === 'achievement') {
              if (!ownedSet.has(itemId)) {
                if (dbAchievements === undefined) {
                  dbAchievements = await fetchUnlockedAchievementsFromDb(userId);
                }
                if (dbAchievements !== null && !dbAchievements.has(catalogItem.unlockBy.id)) {
                  return {
                    status: 403,
                    payload: {
                      ok: false,
                      error: `Achievement trophy ${itemId} requires achievement ${catalogItem.unlockBy.id}.`,
                    },
                  };
                }
              }
            }
          } else if (catalogItem.price > 0 && !ownedSet.has(itemId)) {
            return { status: 403, payload: { ok: false, error: `Item not owned: ${itemId}` } };
          }

          let uid = typeof raw.uid === 'string' && raw.uid.trim().length > 0 ? raw.uid.trim().slice(0, 48) : `obj_${i + 1}`;
          if (seenUids.has(uid)) uid = `${uid}_${i}`;
          seenUids.add(uid);

          const cleanObj = {
            uid,
            itemId,
            floor,
            x: Math.round(x * 10) / 10,
            y: Math.round(y * 10) / 10,
            width: Math.round(width),
            height: Math.round(height),
          };
          if (raw.flipX === true) cleanObj.flipX = true;
          if (typeof raw.rotation === 'number' && Number.isFinite(raw.rotation)) {
            cleanObj.rotation = Math.max(-360, Math.min(360, Math.round(raw.rotation * 10) / 10));
          }
          if (raw.meta && typeof raw.meta === 'object' && !Array.isArray(raw.meta)) {
            const cleanMeta = {};
            let metaCount = 0;
            for (const [mk, mv] of Object.entries(raw.meta)) {
              if (metaCount >= 8) break;
              if (typeof mv === 'string' || typeof mv === 'number' || typeof mv === 'boolean') {
                cleanMeta[String(mk).slice(0, 24)] = typeof mv === 'string' ? mv.slice(0, 64) : mv;
                metaCount++;
              }
            }
            if (metaCount > 0) cleanObj.meta = cleanMeta;
          }
          sanitizedObjects.push(cleanObj);
        }

        bunker.title = nextTitle;
        bunker.bio = nextBio;
        bunker.themeId = nextThemeId;
        bunker.lightingPreset = nextLighting;
        bunker.backdropId = nextBackdrop;
        bunker.objects = sanitizedObjects;

        await persistBunker(bunker);
        const savedClone = cloneBunker(bunker);
        onBunkerUpdated?.(userId, savedClone);
        return { status: 200, payload: { ok: true, bunker: savedClone } };
      });

      res.status(result.status).json(result.payload);
    } catch {
      res.status(500).json({ ok: false, error: 'Failed to save Bunker.' });
    }
  });

  // --------------------------------------------------------------------------
  // 3. POST /api/bunker/unlock-floor
  // --------------------------------------------------------------------------
  app.post('/api/bunker/unlock-floor', async (req, res) => {
    const { user, token } = await resolveAuthUser(req);
    if (!user) {
      res.status(401).json({ ok: false, error: 'Guests cannot own a Bunker. Sign in with an account.' });
      return;
    }

    const floor = Number(req.body?.floor);
    if (floor !== -1 && floor !== 2) {
      res.status(400).json({ ok: false, error: 'Invalid floor. Only Basement (-1) or Upper Floor (2) can be unlocked.' });
      return;
    }

    const floorDef = FLOORS[floor];
    const userId = user.userId;

    try {
      const result = await withUserLock(userId, async () => {
        const bunker = await loadBunker(userId);
        if (bunker.unlockedFloors.includes(floor)) {
          return { status: 409, payload: { ok: false, error: `${floorDef.name} is already unlocked.` } };
        }

        if (typeof economy.adjustBalance !== 'function') {
          return { status: 503, payload: { ok: false, error: 'Economy service unavailable.' } };
        }

        const charge = await economy.adjustBalance(userId, -floorDef.unlockPrice, { userToken: token });
        if (!charge || !charge.ok || typeof charge.balance !== 'number' || !Number.isFinite(charge.balance) || charge.balance < 0) {
          return {
            status: charge?.balance === null ? 503 : 402,
            payload: {
              ok: false,
              error: charge?.error || `Need ${floorDef.unlockPrice} Strekas to unlock ${floorDef.name}.`,
              balance: typeof charge?.balance === 'number' && Number.isFinite(charge.balance) ? charge.balance : null,
            },
          };
        }

        bunker.unlockedFloors = normalizeFloors([...bunker.unlockedFloors, floor]);
        await persistBunker(bunker);
        const savedClone = cloneBunker(bunker);
        onBunkerUpdated?.(userId, savedClone);

        return {
          status: 200,
          payload: {
            ok: true,
            floor,
            bunker: savedClone,
            newBalance: charge.balance,
          },
        };
      });

      res.status(result.status).json(result.payload);
    } catch {
      res.status(500).json({ ok: false, error: 'Failed to unlock floor.' });
    }
  });

  // --------------------------------------------------------------------------
  // Companion: POST /api/bunker/buy-item (Server-validated Strekas purchase)
  // --------------------------------------------------------------------------
  app.post('/api/bunker/buy-item', async (req, res) => {
    const { user, token } = await resolveAuthUser(req);
    if (!user) {
      res.status(401).json({ ok: false, error: 'Guests cannot purchase Bunker items. Sign in with an account.' });
      return;
    }

    const itemId = typeof req.body?.itemId === 'string' ? req.body.itemId.trim() : '';
    const item = CATALOG_MAP.get(itemId);
    if (!item) {
      res.status(400).json({ ok: false, error: 'Unknown catalog item.' });
      return;
    }
    if (item.unlockBy) {
      res.status(400).json({ ok: false, error: 'Earned trophies cannot be purchased with Strekas.' });
      return;
    }
    if (item.price <= 0) {
      res.status(400).json({ ok: false, error: 'This item is already free.' });
      return;
    }

    const userId = user.userId;

    try {
      const result = await withUserLock(userId, async () => {
        const bunker = await loadBunker(userId);
        if (bunker.ownedItems.includes(itemId)) {
          return { status: 409, payload: { ok: false, error: 'Item already owned.' } };
        }

        if (typeof economy.adjustBalance !== 'function') {
          return { status: 503, payload: { ok: false, error: 'Economy service unavailable.' } };
        }

        const charge = await economy.adjustBalance(userId, -item.price, { userToken: token });
        if (!charge || !charge.ok || typeof charge.balance !== 'number' || !Number.isFinite(charge.balance) || charge.balance < 0) {
          return {
            status: charge?.balance === null ? 503 : 402,
            payload: {
              ok: false,
              error: charge?.error || `Need ${item.price} Strekas to purchase this item.`,
              balance: typeof charge?.balance === 'number' && Number.isFinite(charge.balance) ? charge.balance : null,
            },
          };
        }

        bunker.ownedItems = normalizeOwnedItems([...bunker.ownedItems, itemId]);
        await persistBunker(bunker);

        return {
          status: 200,
          payload: {
            ok: true,
            itemId,
            bunker: cloneBunker(bunker),
            newBalance: charge.balance,
          },
        };
      });

      res.status(result.status).json(result.payload);
    } catch {
      res.status(500).json({ ok: false, error: 'Failed to purchase Bunker item.' });
    }
  });

  // --------------------------------------------------------------------------
  // 4. POST /api/bunker/:userId/view (5s dwell + 1-per-24h cooldown)
  // --------------------------------------------------------------------------
  app.post('/api/bunker/:userId/view', async (req, res) => {
    const ownerId = String(req.params.userId || '').trim();
    if (!isValidAccountUserId(ownerId)) {
      res.status(400).json({ ok: false, error: 'Invalid Bunker owner ID.' });
      return;
    }

    const visitor = await resolveVisitor(req, req.body?.guestId);
    if (!visitor) {
      res.status(400).json({ ok: false, error: 'Visitor identity (account JWT or guestId) is required.' });
      return;
    }

    const dwellMs = Number(req.body?.dwellMs ?? 0);

    try {
      const result = await withUserLock(`social:${ownerId}`, async () => {
        const bunker = await loadBunker(ownerId);
        const now = Date.now();
        const lastView = await getLastInteractionMs(ownerId, visitor.visitorKey, 'view');

        if (lastView !== null && now - lastView < BUNKER_COOLDOWN_MS) {
          return {
            ok: true,
            counted: false,
            reason: 'cooldown',
            views: bunker.views,
            likes: bunker.likes,
            nextEligibleAt: lastView + BUNKER_COOLDOWN_MS,
          };
        }

        if (!Number.isFinite(dwellMs) || dwellMs < BUNKER_MIN_DWELL_MS) {
          return {
            ok: true,
            counted: false,
            reason: 'dwell_too_short',
            requiredDwellMs: BUNKER_VIEW_DWELL_MS,
            views: bunker.views,
            likes: bunker.likes,
            nextEligibleAt: null,
          };
        }

        bunker.views += 1;
        await recordInteractionMs(ownerId, visitor.visitorKey, 'view', now);
        await persistBunker(bunker);

        return {
          ok: true,
          counted: true,
          views: bunker.views,
          likes: bunker.likes,
          nextEligibleAt: now + BUNKER_COOLDOWN_MS,
        };
      });

      res.json(result);
    } catch {
      res.status(500).json({ ok: false, error: 'Failed to record Bunker view.' });
    }
  });

  // --------------------------------------------------------------------------
  // 5. POST /api/bunker/:userId/like (1-per-24h cooldown + auto-counts view first)
  // --------------------------------------------------------------------------
  app.post('/api/bunker/:userId/like', async (req, res) => {
    const ownerId = String(req.params.userId || '').trim();
    if (!isValidAccountUserId(ownerId)) {
      res.status(400).json({ ok: false, error: 'Invalid Bunker owner ID.' });
      return;
    }

    const visitor = await resolveVisitor(req, req.body?.guestId);
    if (!visitor) {
      res.status(400).json({ ok: false, error: 'Visitor identity (account JWT or guestId) is required.' });
      return;
    }

    if (visitor.userId && visitor.userId.toLowerCase() === ownerId.toLowerCase()) {
      res.status(403).json({ ok: false, error: 'You cannot like your own bunker.' });
      return;
    }

    try {
      const result = await withUserLock(`social:${ownerId}`, async () => {
        const bunker = await loadBunker(ownerId);
        const now = Date.now();
        const [lastLike, lastView] = await Promise.all([
          getLastInteractionMs(ownerId, visitor.visitorKey, 'like'),
          getLastInteractionMs(ownerId, visitor.visitorKey, 'view'),
        ]);

        if (lastLike !== null && now - lastLike < BUNKER_COOLDOWN_MS) {
          return {
            ok: true,
            liked: false,
            autoCountedView: false,
            reason: 'cooldown',
            views: bunker.views,
            likes: bunker.likes,
            nextEligibleAt: lastLike + BUNKER_COOLDOWN_MS,
          };
        }

        // CRITICAL INVARIANT: auto-register a view first if visitor hasn't logged one in 24h
        let autoCountedView = false;
        const viewedRecently = lastView !== null && now - lastView < BUNKER_COOLDOWN_MS;
        if (!viewedRecently) {
          bunker.views += 1;
          autoCountedView = true;
          await recordInteractionMs(ownerId, visitor.visitorKey, 'view', now);
        }

        // Guarantee likes <= views ALWAYS
        if (bunker.views < bunker.likes + 1) {
          bunker.views = bunker.likes + 1;
        }
        bunker.likes += 1;

        await recordInteractionMs(ownerId, visitor.visitorKey, 'like', now);
        await persistBunker(bunker);

        return {
          ok: true,
          liked: true,
          autoCountedView,
          views: bunker.views,
          likes: bunker.likes,
          nextEligibleAt: now + BUNKER_COOLDOWN_MS,
        };
      });

      res.json(result);
    } catch {
      res.status(500).json({ ok: false, error: 'Failed to like Bunker.' });
    }
  });
}
