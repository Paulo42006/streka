import {
  ACHIEVEMENTS,
  ACHIEVEMENT_TIER_META,
  BUNKER_TROPHY_ACHIEVEMENTS,
  type AchievementCategory,
  type AchievementDef,
  type AchievementMetric,
} from '../data/achievements';
import type { Profile } from '../data/storage';
import type { PublicPlayerProfile } from './supabase';

const DERIVED_METRICS = new Set<AchievementMetric>([
  'kills',
  'headshots',
  'wins',
  'matches',
  'nukes',
  'time_played_sec',
  'level',
  'unlocked_kits',
  'unlocked_skins',
]);

/** Returns the current numeric progress for an achievement metric on the local Profile. */
export function getLocalMetricValue(profile: Profile, metric: AchievementMetric): number {
  const s = profile.data.stats;
  const p = profile.data.achievementProgress;
  switch (metric) {
    case 'kills':
      return Math.max(s.kills, p.kills ?? 0);
    case 'headshots':
      return Math.max(s.headshots, p.headshots ?? 0);
    case 'wins':
      return Math.max(s.wins, p.wins ?? 0);
    case 'matches':
      return Math.max(s.matches, p.matches ?? 0);
    case 'nukes':
      return Math.max(s.nukes, p.nukes ?? 0);
    case 'time_played_sec':
      return Math.max(s.timePlayedSec, p.time_played_sec ?? 0);
    case 'level':
      return Math.max(profile.level, p.level ?? 1);
    case 'unlocked_kits':
      return Math.max(profile.data.unlockedKits.length, p.unlocked_kits ?? 0);
    case 'unlocked_skins':
      return Math.max(profile.data.unlockedSkins.length, p.unlocked_skins ?? 0);
    case 'market_trades':
      return Math.max(profile.data.marketHistory.length, p.market_trades ?? 0);
    default:
      return Math.max(0, Math.floor(p[metric] ?? 0));
  }
}

/** Returns progress for another player's public profile using their stats + player_achievements data. */
export function getPublicMetricValue(pub: PublicPlayerProfile, metric: AchievementMetric): number {
  const s = pub.stats;
  const p = pub.achievements?.progress ?? {};
  switch (metric) {
    case 'kills':
      return Math.max(s?.kills ?? 0, p.kills ?? 0);
    case 'headshots':
      return Math.max(s?.headshots ?? 0, p.headshots ?? 0);
    case 'wins':
      return Math.max(s?.wins ?? 0, p.wins ?? 0);
    case 'matches':
      return Math.max(s?.matches ?? 0, p.matches ?? 0);
    case 'nukes':
      return Math.max(s?.nukes ?? 0, p.nukes ?? 0);
    case 'time_played_sec':
      return Math.max(s?.timePlayedSec ?? 0, p.time_played_sec ?? 0);
    case 'level':
      return Math.max(pub.level ?? 1, p.level ?? 1);
    default:
      return Math.max(0, Math.floor(p[metric] ?? 0));
  }
}

/**
 * Evaluates all 50 achievements against the local Profile's current career stats & counters.
 * Marks any newly completed achievements with an ISO unlock timestamp, saves once, and returns them.
 */
export function evaluateAchievements(profile: Profile): AchievementDef[] {
  const unlocked = profile.data.unlockedAchievements;
  const newlyUnlocked: AchievementDef[] = [];
  const nowIso = new Date().toISOString();

  for (let i = 0; i < ACHIEVEMENTS.length; i++) {
    const def = ACHIEVEMENTS[i];
    if (unlocked[def.id]) continue;
    const val = getLocalMetricValue(profile, def.metric);
    if (val >= def.target) {
      unlocked[def.id] = nowIso;
      newlyUnlocked.push(def);
    }
  }

  if (newlyUnlocked.length > 0) {
    profile.saveAchievements();
  }
  return newlyUnlocked;
}

/**
 * Increments a tracked counter metric on the local Profile, evaluates matching achievements,
 * persists once, and returns any newly unlocked achievements.
 */
export function recordAchievementMetric(
  profile: Profile,
  metric: AchievementMetric,
  delta = 1,
): AchievementDef[] {
  const add = Math.max(0, Math.round(delta));
  if (add <= 0) return [];

  let changed = false;
  if (!DERIVED_METRICS.has(metric)) {
    const prev = Math.max(0, Math.floor(profile.data.achievementProgress[metric] ?? 0));
    profile.data.achievementProgress[metric] = prev + add;
    changed = true;
  }

  const unlocked = profile.data.unlockedAchievements;
  const newlyUnlocked: AchievementDef[] = [];
  const nowIso = new Date().toISOString();

  for (let i = 0; i < ACHIEVEMENTS.length; i++) {
    const def = ACHIEVEMENTS[i];
    if (def.metric !== metric || unlocked[def.id]) continue;
    if (getLocalMetricValue(profile, metric) >= def.target) {
      unlocked[def.id] = nowIso;
      newlyUnlocked.push(def);
      changed = true;
    }
  }

  if (changed) {
    profile.saveAchievements();
  }
  return newlyUnlocked;
}

/**
 * Returns the list of Bunker Trophy IDs earned by a player via unlocked achievements
 * (used by Bunker Catalog so trophies have 0 Strekas cost and are strictly earned).
 */
export function getUnlockedBunkerTrophyIds(unlockedAchievements: Record<string, string>): string[] {
  const ids: string[] = [];
  for (const def of BUNKER_TROPHY_ACHIEVEMENTS) {
    if (def.bunkerTrophyId && unlockedAchievements[def.id]) {
      ids.push(def.bunkerTrophyId);
    }
  }
  return ids;
}

export interface AchievementViewEntry {
  def: AchievementDef;
  current: number;
  target: number;
  pct: number;
  unlocked: boolean;
  unlockedAt: string | null;
}

export interface AchievementSummaryView {
  total: number;
  unlockedCount: number;
  trophiesTotal: number;
  trophiesUnlocked: number;
  entries: AchievementViewEntry[];
}

export function buildAchievementViewForSelf(
  profile: Profile,
  category?: AchievementCategory | 'all',
): AchievementSummaryView {
  // Opportunistically evaluate derived stats (e.g., kills/wins/skins/level) without noisy side-effects
  evaluateAchievements(profile);
  const unlockedMap = profile.data.unlockedAchievements;
  let unlockedCount = 0;
  let trophiesUnlocked = 0;
  const entries: AchievementViewEntry[] = [];

  for (const def of ACHIEVEMENTS) {
    const unlockedAt = unlockedMap[def.id] ?? null;
    const isUnlocked = Boolean(unlockedAt);
    if (isUnlocked) {
      unlockedCount++;
      if (def.bunkerTrophyId) trophiesUnlocked++;
    }
    if (category && category !== 'all' && def.category !== category) continue;
    const rawCur = getLocalMetricValue(profile, def.metric);
    const current = isUnlocked ? Math.max(def.target, rawCur) : Math.min(def.target, rawCur);
    const pct = isUnlocked ? 100 : Math.min(100, Math.round((current / Math.max(1, def.target)) * 100));
    entries.push({ def, current, target: def.target, pct, unlocked: isUnlocked, unlockedAt });
  }

  return {
    total: ACHIEVEMENTS.length,
    unlockedCount,
    trophiesTotal: BUNKER_TROPHY_ACHIEVEMENTS.length,
    trophiesUnlocked,
    entries,
  };
}

export function buildAchievementViewForPublic(
  pub: PublicPlayerProfile,
  category?: AchievementCategory | 'all',
): AchievementSummaryView {
  const unlockedMap = pub.achievements?.unlocked ?? {};
  let unlockedCount = 0;
  let trophiesUnlocked = 0;
  const entries: AchievementViewEntry[] = [];

  for (const def of ACHIEVEMENTS) {
    const rawCur = getPublicMetricValue(pub, def.metric);
    const unlockedAt = unlockedMap[def.id] ?? null;
    const isUnlocked = Boolean(unlockedAt) || rawCur >= def.target;
    if (isUnlocked) {
      unlockedCount++;
      if (def.bunkerTrophyId) trophiesUnlocked++;
    }
    if (category && category !== 'all' && def.category !== category) continue;
    const current = isUnlocked ? Math.max(def.target, rawCur) : Math.min(def.target, rawCur);
    const pct = isUnlocked ? 100 : Math.min(100, Math.round((current / Math.max(1, def.target)) * 100));
    entries.push({ def, current, target: def.target, pct, unlocked: isUnlocked, unlockedAt });
  }

  return {
    total: ACHIEVEMENTS.length,
    unlockedCount,
    trophiesTotal: BUNKER_TROPHY_ACHIEVEMENTS.length,
    trophiesUnlocked,
    entries,
  };
}

function escHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/**
 * Lightweight, non-intrusive queued Achievement Unlock Toast (works in Lobby & mid-match).
 */
export class AchievementToast {
  private host: HTMLDivElement;
  private queue: AchievementDef[] = [];
  private active = false;
  private hideTimer = 0;
  private nextTimer = 0;

  constructor() {
    this.host = document.createElement('div');
    this.host.className = 'ach-toast-host';
    this.host.setAttribute('aria-live', 'polite');
    document.body.appendChild(this.host);
  }

  push(list: AchievementDef[]): void {
    if (!list || list.length === 0) return;
    for (const def of list) {
      if (this.queue.length < 10) this.queue.push(def);
    }
    if (!this.active) this.showNext();
  }

  private showNext(): void {
    const def = this.queue.shift();
    if (!def) {
      this.active = false;
      this.host.innerHTML = '';
      this.host.classList.remove('active');
      return;
    }
    this.active = true;
    const tier = ACHIEVEMENT_TIER_META[def.tier];
    const trophyLine = def.bunkerTrophyId
      ? `<div class="ach-toast-trophy">🏆 BUNKER TROPHY UNLOCKED: ${escHtml(def.bunkerTrophyName || 'Trophy')}</div>`
      : '';
    this.host.innerHTML = `
      <div class="ach-toast-card" style="--ach-col:${tier.color}">
        <div class="ach-toast-icon">${escHtml(def.icon)}</div>
        <div class="ach-toast-body">
          <div class="ach-toast-kicker">ACHIEVEMENT UNLOCKED • ${escHtml(tier.label.toUpperCase())}</div>
          <div class="ach-toast-title">${escHtml(def.title)}</div>
          <div class="ach-toast-desc">${escHtml(def.description)}</div>
          ${trophyLine}
        </div>
      </div>
    `;
    this.host.classList.remove('leaving');
    this.host.classList.add('active');

    this.hideTimer = window.setTimeout(() => {
      this.hideTimer = 0;
      this.host.classList.add('leaving');
      this.nextTimer = window.setTimeout(() => {
        this.nextTimer = 0;
        this.host.classList.remove('active', 'leaving');
        this.showNext();
      }, 280);
    }, 4200);
  }

  destroy(): void {
    if (this.hideTimer) window.clearTimeout(this.hideTimer);
    if (this.nextTimer) window.clearTimeout(this.nextTimer);
    this.host.remove();
  }
}
