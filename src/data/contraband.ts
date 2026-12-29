import { pick, rand, randInt } from '../core/types';
import { KITS } from './kits';
import { BOT_NAMES, RARITY_META, RARITY_ORDER, SKIN_ITEMS, type Rarity, type SkinItem } from './skins';
import { CONTRABAND_CRATE_PRICE, type MarketListing, type Profile } from './storage';

export type CrateDrop =
  | { kind: 'skin'; item: SkinItem; isNew: boolean; rarity: Rarity; label: string }
  | { kind: 'coins'; amount: number; rarity: Rarity; label: string }
  | { kind: 'xp'; amount: number; rarity: Rarity; label: string }
  | { kind: 'kit'; kitId: string; name: string; rarity: Rarity; label: string };

/**
 * Strictly rolls rarity with exact weights:
 * 58% Common, 25% Rare, 12% Epic, 3.5% Legendary, 1.5% Mythic.
 */
export function rollCrateRarity(): Rarity {
  const total = RARITY_ORDER.reduce((acc, rar) => acc + RARITY_META[rar].weight, 0);
  let r = Math.random() * total;
  for (const rar of RARITY_ORDER) {
    r -= RARITY_META[rar].weight;
    if (r <= 0) return rar;
  }
  return 'common';
}

function strekaAmountForRarity(rar: Rarity): number {
  return rar === 'mythic' ? 750 : rar === 'legendary' ? 450 : rar === 'epic' ? 195 : rar === 'rare' ? 95 : 45;
}

function xpAmountForRarity(rar: Rarity): number {
  return rar === 'mythic' ? 520 : rar === 'legendary' ? 360 : rar === 'epic' ? 220 : rar === 'rare' ? 140 : 80;
}

/**
 * Generates a visual decoy item for the CS-style horizontal roulette strip
 * following the exact same 58 / 25 / 12 / 3.5 / 1.5 rarity distribution (without mutating Profile).
 */
export function rollRouletteDecoyDrop(profile: Profile): CrateDrop {
  const rarity = rollCrateRarity();
  const sub = Math.random();
  const lockedKits = KITS.filter((k) => !profile.hasKit(k.id));

  if (rarity === 'epic' && lockedKits.length > 0 && sub < 0.16) {
    const kit = pick(lockedKits);
    return {
      kind: 'kit',
      kitId: kit.id,
      name: kit.name,
      rarity: 'epic',
      label: `KIT: ${kit.name.toUpperCase()}`,
    };
  }

  // Never waste a Mythic roll on a coin cache — Mythic always reveals a Mythic cosmetic!
  if (rarity !== 'mythic' && sub < 0.1) {
    const amount = strekaAmountForRarity(rarity);
    return { kind: 'coins', amount, rarity, label: `+${amount} STREKAS` };
  }

  if (sub < 0.17 && (rarity === 'common' || rarity === 'rare')) {
    const amount = xpAmountForRarity(rarity);
    return { kind: 'xp', amount, rarity, label: `+${amount} XP BOOST` };
  }

  let pool = SKIN_ITEMS.filter((s) => s.price > 0 && s.rarity === rarity);
  if (pool.length === 0) pool = SKIN_ITEMS.filter((s) => s.price > 0);
  const item = pick(pool);
  return {
    kind: 'skin',
    item,
    isNew: !profile.hasSkin(item.id),
    rarity,
    label: item.name,
  };
}

/**
 * Rolls one Contraband Crate (150 Strekas).
 * Rarity is selected FIRST so overall odds are strictly 58% Common, 25% Rare, 12% Epic, 3.5% Legendary, 1.5% Mythic.
 * Deducts Strekas and persists the EXACT awarded reward immediately (verified in inventory).
 */
export function openContrabandCrate(profile: Profile): CrateDrop | null {
  if (profile.freeCrates > 0) {
    profile.consumeFreeCrate();
  } else {
    if (profile.coins < CONTRABAND_CRATE_PRICE) return null;
    profile.addCoins(-CONTRABAND_CRATE_PRICE);
  }

  const rarity = rollCrateRarity();
  const sub = Math.random();
  const lockedKits = KITS.filter((k) => !profile.hasKit(k.id));

  // Within Epic rolls (12%), chance to unlock a locked Kit
  if (rarity === 'epic' && lockedKits.length > 0 && sub < 0.18) {
    const kit = pick(lockedKits);
    profile.unlockKit(kit.id);
    return {
      kind: 'kit',
      kitId: kit.id,
      name: kit.name,
      rarity: 'epic',
      label: `UNLOCKED KIT: ${kit.name.toUpperCase()}`,
    };
  }

  // Strekas cache drop (matching the rolled rarity; Mythic always guarantees a Mythic cosmetic)
  if (rarity !== 'mythic' && sub < 0.1) {
    const amount = strekaAmountForRarity(rarity);
    profile.addCoins(amount);
    return { kind: 'coins', amount, rarity, label: `+${amount} STREKAS` };
  }

  // XP boost drop (Common / Rare tiers)
  if (sub < 0.17 && (rarity === 'common' || rarity === 'rare')) {
    const amount = xpAmountForRarity(rarity);
    profile.addXp(amount);
    return { kind: 'xp', amount, rarity, label: `+${amount} XP BOOST` };
  }

  // Skin / Mask / Back Gear drop of the exact rolled rarity
  let pool = SKIN_ITEMS.filter((s) => s.price > 0 && s.rarity === rarity);
  if (pool.length === 0) pool = SKIN_ITEMS.filter((s) => s.price > 0);
  const item = pick(pool);
  const isNew = profile.grantSkin(item.id);
  const newCount = profile.skinCount(item.id);
  return {
    kind: 'skin',
    item,
    isNew,
    rarity: item.rarity,
    label: isNew ? `${item.name}` : `${item.name} (DUP ×${newCount})`,
  };
}

// ============================================================ BLACK MARKET

export const MARKET_SLOTS = 8;
/** Partial refresh cooldown: 10 minutes -> rotates 2 slots. */
export const MARKET_PARTIAL_COOLDOWN_MS = 10 * 60 * 1000;
export const MARKET_PARTIAL_ROTATE_COUNT = 2;
/** Full lineup reset window: 45 minutes -> rotates all 8 slots. */
export const MARKET_FULL_COOLDOWN_MS = 45 * 60 * 1000;

/** Low-population simulated buyer thresholds & timing guards. */
export const SIM_BUYER_MAX_ONLINE = 6;
export const SIM_BUYER_CHECK_COOLDOWN_MS = 90 * 1000;
export const SIM_BUYER_MIN_LISTING_AGE_MS = 2 * 60 * 1000;

/** Black Market trader spawn weights (47% Common, 29% Rare, 16% Epic, 5.5% Legendary, 2.5% Mythic). */
export const MARKET_RARITY_WEIGHTS: Record<Rarity, number> = {
  common: 47,
  rare: 29,
  epic: 16,
  legendary: 5.5,
  mythic: 2.5,
};

function rollMarketRarity(): Rarity {
  const total = RARITY_ORDER.reduce((acc, rar) => acc + MARKET_RARITY_WEIGHTS[rar], 0);
  let r = Math.random() * total;
  for (const rar of RARITY_ORDER) {
    r -= MARKET_RARITY_WEIGHTS[rar];
    if (r <= 0) return rar;
  }
  return 'common';
}

function makeTraderListing(excludeSkinIds: Set<string>, seller: string, now: number, salt: number): MarketListing {
  const rarity = rollMarketRarity();
  let pool = SKIN_ITEMS.filter((s) => s.price > 0 && s.rarity === rarity && !excludeSkinIds.has(s.id));
  if (pool.length === 0) pool = SKIN_ITEMS.filter((s) => s.price > 0 && s.rarity === rarity);
  if (pool.length === 0) pool = SKIN_ITEMS.filter((s) => s.price > 0);
  const skin = pick(pool);
  const mult = rand(0.88, 1.18);
  const price = Math.max(40, Math.round((skin.price * mult) / 5) * 5);
  return {
    id: `mkt_${now}_${salt}_${randInt(100, 999)}`,
    seller,
    skinId: skin.id,
    price,
    listedAt: now,
  };
}

export interface MarketRefreshStatus {
  canRefresh: boolean;
  mode: 'locked' | 'partial' | 'full';
  partialRemainingMs: number;
  fullRemainingMs: number;
}

export function getMarketRefreshStatus(profile: Profile, now = Date.now()): MarketRefreshStatus {
  const lastPartial = profile.data.marketRefreshedAt || 0;
  const lastFull = profile.data.marketFullResetAt || 0;
  if (profile.data.marketListings.length === 0 || lastFull <= 0) {
    return { canRefresh: true, mode: 'full', partialRemainingMs: 0, fullRemainingMs: 0 };
  }
  const fullRemainingMs = Math.max(0, MARKET_FULL_COOLDOWN_MS - (now - lastFull));
  const partialRemainingMs = Math.max(0, MARKET_PARTIAL_COOLDOWN_MS - (now - lastPartial));
  if (fullRemainingMs <= 0) {
    return { canRefresh: true, mode: 'full', partialRemainingMs: 0, fullRemainingMs: 0 };
  }
  if (partialRemainingMs <= 0) {
    return { canRefresh: true, mode: 'partial', partialRemainingMs: 0, fullRemainingMs };
  }
  return { canRefresh: false, mode: 'locked', partialRemainingMs, fullRemainingMs };
}

export interface MarketSyncResult {
  listings: MarketListing[];
  rotated: 'none' | 'init' | 'partial' | 'full';
  rotatedCount: number;
}

/**
 * Enforces real, persisted time-based Black Market shop rotation:
 * - Active listings stay locked during their cooldown (reloading or clicking Refresh cannot bypass).
 * - After 10 min: rotates 2 random slots (partial rotation).
 * - After 45 min: rotates the entire 8-slot lineup (full reset).
 */
export function syncMarketListings(profile: Profile, now = Date.now()): MarketSyncResult {
  const cur = profile.data.marketListings;
  const lastFull = profile.data.marketFullResetAt || 0;
  const lastPartial = profile.data.marketRefreshedAt || 0;
  const shuffledSellers = [...BOT_NAMES].sort(() => Math.random() - 0.5);

  // First initialization OR 45+ minutes elapsed -> Full 8-slot rotation
  const needsInit = cur.length === 0 || lastFull <= 0;
  const needsFull = !needsInit && now - lastFull >= MARKET_FULL_COOLDOWN_MS;
  if (needsInit || needsFull) {
    const listings: MarketListing[] = [];
    const usedIds = new Set<string>();
    for (let i = 0; i < MARKET_SLOTS; i++) {
      const l = makeTraderListing(usedIds, shuffledSellers[i % shuffledSellers.length], now, i);
      usedIds.add(l.skinId);
      listings.push(l);
    }
    profile.data.marketListings = listings;
    profile.data.marketRefreshedAt = now;
    profile.data.marketFullResetAt = now;
    profile.saveMarketState();
    return { listings, rotated: needsInit ? 'init' : 'full', rotatedCount: listings.length };
  }

  // 10+ minutes elapsed since last refresh -> Partial rotation (replace 2 slots or refill bought slots up to 8)
  if (now - lastPartial >= MARKET_PARTIAL_COOLDOWN_MS) {
    const next = [...cur];
    const existingSkinIds = new Set(next.map((l) => l.skinId));
    let changed = 0;

    // First refill any empty slots left by player purchases (up to MARKET_PARTIAL_ROTATE_COUNT)
    while (next.length < MARKET_SLOTS && changed < MARKET_PARTIAL_ROTATE_COUNT) {
      const l = makeTraderListing(existingSkinIds, shuffledSellers[changed % shuffledSellers.length], now, changed);
      existingSkinIds.add(l.skinId);
      next.push(l);
      changed++;
    }

    // Rotate remaining slots out of existing listings
    const slotsToSwap = Math.max(0, MARKET_PARTIAL_ROTATE_COUNT - changed);
    const candidateIndices = Array.from({ length: next.length }, (_, idx) => idx).sort(() => Math.random() - 0.5);
    for (let s = 0; s < slotsToSwap && s < candidateIndices.length; s++) {
      const idx = candidateIndices[s];
      const l = makeTraderListing(existingSkinIds, shuffledSellers[(changed + s) % shuffledSellers.length], now, changed + s);
      existingSkinIds.add(l.skinId);
      next[idx] = l;
      changed++;
    }

    profile.data.marketListings = next;
    profile.data.marketRefreshedAt = now;
    profile.saveMarketState();
    return { listings: next, rotated: 'partial', rotatedCount: changed };
  }

  return { listings: cur, rotated: 'none', rotatedCount: 0 };
}

/** Backwards-compatible entry point (never bypasses cooldowns). */
export function ensureMarketListings(profile: Profile): MarketListing[] {
  return syncMarketListings(profile).listings;
}

export interface QuicksellQuote {
  price: number;
  trend: 'up' | 'down' | 'flat';
  arrow: string;
}

/** Deterministic fluctuating quicksell price per 10-minute market window (reloading cannot game the quote). */
export function getQuicksellQuote(item: SkinItem, now = Date.now()): QuicksellQuote {
  const windowBucket = Math.floor(now / MARKET_PARTIAL_COOLDOWN_MS);
  const wave = Math.sin(windowBucket * 0.73 + item.price * 0.041 + item.id.length * 1.3) * 0.14;
  const mult = Math.max(0.45, Math.min(0.84, 0.64 + wave));
  const price = Math.max(25, Math.round((item.price * mult) / 5) * 5);
  const trend: QuicksellQuote['trend'] = wave > 0.045 ? 'up' : wave < -0.045 ? 'down' : 'flat';
  const arrow = trend === 'up' ? '▲' : trend === 'down' ? '▼' : '▬';
  return { price, trend, arrow };
}

function logHistory(profile: Profile, action: 'buy' | 'sale' | 'quicksell' | 'list', skinId: string, price: number): void {
  profile.data.marketHistory.unshift({
    id: `h_${Date.now()}_${randInt(100, 999)}`,
    action,
    skinId,
    price,
    at: Date.now(),
  });
  if (profile.data.marketHistory.length > 40) profile.data.marketHistory.length = 40;
}

export function listPlayerSkin(profile: Profile, skinId: string, price: number): boolean {
  const cleanPrice = Math.max(10, Math.round(price));
  if (!profile.removeSkinCopy(skinId)) return false;
  profile.data.playerListings.unshift({
    id: `pl_${Date.now()}_${randInt(100, 999)}`,
    seller: profile.data.name || 'Player_1',
    skinId,
    price: cleanPrice,
    isPlayer: true,
    listedAt: Date.now(),
  });
  logHistory(profile, 'list', skinId, cleanPrice);
  profile.save();
  return true;
}

export function recordQuicksell(profile: Profile, skinId: string, price: number): void {
  logHistory(profile, 'quicksell', skinId, price);
  profile.save();
}

export function cancelPlayerListing(profile: Profile, listingId: string): boolean {
  const idx = profile.data.playerListings.findIndex((l) => l.id === listingId);
  if (idx < 0) return false;
  const [removed] = profile.data.playerListings.splice(idx, 1);
  profile.grantSkin(removed.skinId);
  profile.save();
  return true;
}

export function buyMarketListing(profile: Profile, listingId: string): boolean {
  const idx = profile.data.marketListings.findIndex((l) => l.id === listingId);
  if (idx < 0) return false;
  const listing = profile.data.marketListings[idx];
  if (profile.coins < listing.price) return false;
  profile.addCoins(-listing.price);
  profile.grantSkin(listing.skinId);
  logHistory(profile, 'buy', listing.skinId, listing.price);
  profile.data.marketListings.splice(idx, 1);
  profile.save();
  return true;
}

/**
 * Computes low-population simulated buyer sale probability for one player listing.
 * Strongly prioritizes listings priced at or below fair rarity value; severely overpriced
 * listings (>1.50x fair value) have 0% automatic sale chance.
 */
export function getSimulatedBuyerChance(listingPrice: number, fairPrice: number, onlinePlayers: number): number {
  if (onlinePlayers > SIM_BUYER_MAX_ONLINE) return 0;
  const popScale = onlinePlayers <= 3 ? 1.0 : 0.55;
  const ratio = listingPrice / Math.max(1, fairPrice);
  let baseChance = 0;
  if (ratio <= 0.75) baseChance = 0.65;
  else if (ratio <= 0.9) baseChance = 0.42;
  else if (ratio <= 1.05) baseChance = 0.22;
  else if (ratio <= 1.25) baseChance = 0.07;
  else if (ratio <= 1.5) baseChance = 0.015;
  else baseChance = 0;
  return baseChance * popScale;
}

/**
 * Low-population simulated buyer pass for player-listed Black Market items:
 * - Runs only when online population <= 6 and respects a persisted 90s check cooldown.
 * - Requires each listing to have been on the market for at least 2 minutes.
 * - Evaluates cheapest-ratio listings FIRST so fairly priced / discounted offers sell first.
 * - Credits Strekas atomically and removes the listing cleanly (caller flushes to Supabase).
 */
export function simulateMarketSales(
  profile: Profile,
  onlinePlayers = 0,
  now = Date.now(),
): { soldSkin: SkinItem; price: number; buyerName: string } | null {
  if (onlinePlayers > SIM_BUYER_MAX_ONLINE) return null;
  if (profile.data.playerListings.length === 0) return null;
  if (now - (profile.data.lastBuyerCheckAt || 0) < SIM_BUYER_CHECK_COOLDOWN_MS) return null;

  profile.data.lastBuyerCheckAt = now;
  profile.saveMarketState();

  const eligible: { idx: number; listing: MarketListing; skin: SkinItem; ratio: number }[] = [];
  for (let i = 0; i < profile.data.playerListings.length; i++) {
    const l = profile.data.playerListings[i];
    if (now - (l.listedAt || 0) < SIM_BUYER_MIN_LISTING_AGE_MS) continue;
    const skin = SKIN_ITEMS.find((s) => s.id === l.skinId);
    if (!skin || skin.price <= 0) continue;
    eligible.push({ idx: i, listing: l, skin, ratio: l.price / Math.max(1, skin.price) });
  }
  if (eligible.length === 0) return null;

  // Price-priority ordering: evaluate the best deals (lowest price/fair-value ratio) first
  eligible.sort((a, b) => a.ratio - b.ratio);

  for (const cand of eligible) {
    const chance = getSimulatedBuyerChance(cand.listing.price, cand.skin.price, onlinePlayers);
    if (chance <= 0) continue;
    if (Math.random() < chance) {
      const liveIdx = profile.data.playerListings.findIndex((x) => x.id === cand.listing.id);
      if (liveIdx < 0) continue;
      profile.data.playerListings.splice(liveIdx, 1);
      profile.addCoins(cand.listing.price);
      logHistory(profile, 'sale', cand.listing.skinId, cand.listing.price);
      profile.save();
      return {
        soldSkin: cand.skin,
        price: cand.listing.price,
        buyerName: pick(BOT_NAMES),
      };
    }
  }
  return null;
}
