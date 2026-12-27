import { pick, rand, randInt } from '../core/types';
import { KITS } from './kits';
import { BOT_NAMES, RARITY_META, SKIN_ITEMS, type Rarity, type SkinItem } from './skins';
import { CONTRABAND_CRATE_PRICE, type MarketListing, type Profile } from './storage';

export type CrateDrop =
  | { kind: 'skin'; item: SkinItem; isNew: boolean; rarity: Rarity; label: string }
  | { kind: 'coins'; amount: number; rarity: Rarity; label: string }
  | { kind: 'xp'; amount: number; rarity: Rarity; label: string }
  | { kind: 'kit'; kitId: string; name: string; rarity: Rarity; label: string };

/**
 * Strictly rolls rarity with exact weights:
 * 60% Common, 25% Rare, 12% Epic, 3% Legendary.
 */
export function rollCrateRarity(): Rarity {
  const total =
    RARITY_META.common.weight +
    RARITY_META.rare.weight +
    RARITY_META.epic.weight +
    RARITY_META.legendary.weight;
  let r = Math.random() * total;
  for (const rar of ['common', 'rare', 'epic', 'legendary'] as Rarity[]) {
    r -= RARITY_META[rar].weight;
    if (r <= 0) return rar;
  }
  return 'common';
}

function strekaAmountForRarity(rar: Rarity): number {
  return rar === 'legendary' ? 260 : rar === 'epic' ? 140 : rar === 'rare' ? 85 : 45;
}

function xpAmountForRarity(rar: Rarity): number {
  return rar === 'legendary' ? 320 : rar === 'epic' ? 210 : rar === 'rare' ? 135 : 80;
}

/**
 * Generates a visual decoy item for the CS-style horizontal roulette strip
 * following the exact same 60 / 25 / 12 / 3 rarity distribution (without mutating Profile).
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

  if (sub < 0.1) {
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
 * Rarity is selected FIRST so overall odds are strictly 60% Common, 25% Rare, 12% Epic, 3% Legendary.
 * Deducts Strekas and persists the unlocked reward immediately.
 */
export function openContrabandCrate(profile: Profile): CrateDrop | null {
  if (profile.coins < CONTRABAND_CRATE_PRICE) return null;
  profile.addCoins(-CONTRABAND_CRATE_PRICE);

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

  // Strekas cache drop (matching the rolled rarity)
  if (sub < 0.1) {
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

  // Skin / Mask drop of the exact rolled rarity
  let pool = SKIN_ITEMS.filter((s) => s.price > 0 && s.rarity === rarity);
  if (pool.length === 0) pool = SKIN_ITEMS.filter((s) => s.price > 0);
  const item = pick(pool);
  const isNew = profile.grantSkin(item.id);
  return {
    kind: 'skin',
    item,
    isNew,
    rarity: item.rarity,
    label: isNew ? `${item.name}` : `${item.name} (DUP)`,
  };
}

// ============================================================ BLACK MARKET

export function ensureMarketListings(profile: Profile, forceRefresh = false): MarketListing[] {
  if (!forceRefresh && profile.data.marketListings.length >= 6) {
    return profile.data.marketListings;
  }
  const paidSkins = SKIN_ITEMS.filter((s) => s.price > 0);
  const listings: MarketListing[] = [];
  const usedNames = [...BOT_NAMES].sort(() => Math.random() - 0.5);
  for (let i = 0; i < 8; i++) {
    const skin = pick(paidSkins);
    const mult = rand(0.78, 1.32);
    listings.push({
      id: `mkt_${Date.now()}_${i}_${randInt(100, 999)}`,
      seller: usedNames[i % usedNames.length],
      skinId: skin.id,
      price: Math.max(40, Math.round((skin.price * mult) / 5) * 5),
      listedAt: Date.now(),
    });
  }
  profile.data.marketListings = listings;
  profile.save();
  return listings;
}

export interface QuicksellQuote {
  price: number;
  trend: 'up' | 'down' | 'flat';
  arrow: string;
}

/** Deterministic-ish fluctuating quicksell price skewed slightly below average value. */
export function getQuicksellQuote(item: SkinItem, seed: number): QuicksellQuote {
  const wave = Math.sin(seed * 0.7 + item.price * 0.13) * 0.16;
  const mult = Math.max(0.45, Math.min(0.92, 0.68 + wave));
  const price = Math.max(25, Math.round((item.price * mult) / 5) * 5);
  const trend: QuicksellQuote['trend'] = wave > 0.05 ? 'up' : wave < -0.05 ? 'down' : 'flat';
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

/** Occasionally simulates a trader buying one of the player's reasonably priced listings. */
export function simulateMarketSales(profile: Profile): { soldSkin: SkinItem; price: number } | null {
  for (let i = 0; i < profile.data.playerListings.length; i++) {
    const l = profile.data.playerListings[i];
    const skin = SKIN_ITEMS.find((s) => s.id === l.skinId);
    if (!skin) continue;
    const fairness = skin.price / Math.max(1, l.price);
    const chance = fairness >= 1.15 ? 0.55 : fairness >= 0.9 ? 0.3 : fairness >= 0.7 ? 0.14 : 0.04;
    if (Math.random() < chance) {
      profile.data.playerListings.splice(i, 1);
      profile.addCoins(l.price);
      logHistory(profile, 'sale', l.skinId, l.price);
      profile.save();
      return { soldSkin: skin, price: l.price };
    }
  }
  return null;
}
