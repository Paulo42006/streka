import type { BotPersonality } from '../ai/BotController';
import {
  ACHIEVEMENT_CATEGORIES,
  ACHIEVEMENT_TIER_META,
  type AchievementCategory,
} from '../data/achievements';
import { getKit } from '../data/kits';
import { DEFAULT_SKIN, highestEquippedRarity, type SkinLoadout } from '../data/skins';
import { normalizeXpCarryover, xpForLevel, type Profile } from '../data/storage';
import { computePose, drawStickman } from '../entities/Stickman';
import { WEAPONS } from '../entities/Weapon';
import type { NetworkClient } from '../network/NetworkClient';
import {
  buildAchievementViewForPublic,
  buildAchievementViewForSelf,
  type AchievementSummaryView,
} from '../services/achievements';
import {
  ADMIN_USERNAME,
  fetchAdminPlayerNetInfo,
  renderStyledNameHtml,
  type AdminNetInfo,
} from '../services/admin';
import { sendInboxGift } from '../services/inbox';
import {
  fetchPublicPlayerProfile,
  flushCloudProfileSync,
  removeFriendship,
  respondToFriendRequest,
  sendFriendRequest,
  type FriendshipsBundle,
  type PublicPlayerProfile,
} from '../services/supabase';
import { formatJoinDate, formatTimePlayed } from './SocialPanel';
import { strekasIconSvg } from './StrekasIcon';

export interface ProfileTarget {
  name: string;
  userId?: string;
  guestId?: string;
  isGuest?: boolean;
  level?: number;
  isBot?: boolean;
  isAdmin?: boolean;
  isSelf?: boolean;
  initialTab?: 'overview' | 'achievements';
  skin?: SkinLoadout;
  statusLabel?: string;
  botPersonality?: BotPersonality;
  matchStats?: {
    kills: number;
    deaths: number;
    headshots: number;
    streak?: number;
    weaponName?: string;
    kitName?: string;
  };
}

export interface ProfileModalDeps {
  profile: Profile;
  net: NetworkClient;
  getFriendships: () => FriendshipsBundle;
  isUserOnline: (userId: string) => boolean;
  refreshFriends: () => Promise<void>;
  onUiSound: () => void;
  onCoinSound?: () => void;
  onOpenChange?: (open: boolean) => void;
  isViewerAdmin?: () => boolean;
  getAdminAccessToken?: () => Promise<string>;
  getAccessToken?: () => Promise<string>;
  onGiftSent?: (info: { amount: number; senderBalance: number; recipientName: string }) => void;
  onVisitBunker?: (target: {
    userId: string;
    ownerName: string;
    ownerLevel: number;
    isOwner: boolean;
    unlockedAchievements?: string[];
  }) => void;
}

const PERSONALITY_META: Record<BotPersonality, { label: string; desc: string; color: string }> = {
  aggressive: { label: 'Aggressive', desc: 'Relentless pusher — closes distance fast.', color: '#f87171' },
  camper: { label: 'Camper', desc: 'Patient angle holder — anchors high ground.', color: '#fbbf24' },
  strategic: { label: 'Strategic', desc: 'Tactical cover fighter — plays angles & flanks.', color: '#38bdf8' },
  crazy: { label: 'Wildcard', desc: 'Unpredictable movement — chaotic pressure.', color: '#e879f9' },
  scavenger: { label: 'Scavenger', desc: 'Loot hunter — contests crates & airdrops.', color: '#4ade80' },
  demolition: { label: 'Demolition', desc: 'Explosives specialist — frag & power weapon fan.', color: '#fb923c' },
  shadow: { label: 'Shadow', desc: 'Silent flanker — ambushes from tight cover.', color: '#a78bfa' },
};

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function countryCodeToFlag(cc?: string): string {
  if (!cc || !/^[A-Za-z]{2}$/.test(cc)) return '';
  const up = cc.toUpperCase();
  return String.fromCodePoint(0x1f1e6 + up.charCodeAt(0) - 65, 0x1f1e6 + up.charCodeAt(1) - 65);
}

function fmtRelativeLastSeen(iso: string | null | undefined): { short: string; full: string } {
  if (!iso) return { short: 'Recorded', full: '' };
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return { short: 'Recorded', full: '' };
  const sec = Math.max(0, Math.round((Date.now() - ts) / 1000));
  let rel = 'Just now';
  if (sec >= 5 && sec < 60) rel = `${sec}s ago`;
  else if (sec >= 60 && sec < 3600) rel = `${Math.floor(sec / 60)}m ago`;
  else if (sec >= 3600 && sec < 48 * 3600) rel = `${Math.floor(sec / 3600)}h ago`;
  else if (sec >= 48 * 3600) rel = `${Math.floor(sec / 86400)}d ago`;
  const exact = new Date(ts).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
  return { short: `${rel} • ${exact}`, full: exact };
}

/**
 * Reusable dark-gold tactical Player Profile Modal.
 * Works identically from the Lobby and mid-match (without pausing or disrupting online gameplay).
 */
export class ProfileModal {
  private overlay: HTMLElement;
  private deps: ProfileModalDeps;
  private backdrop: HTMLDivElement | null = null;
  private currentTarget: ProfileTarget | null = null;
  private cloudData: PublicPlayerProfile | null = null;
  private loading = false;
  private actionBusy = false;
  private actionNotice = '';
  private activeTab: 'overview' | 'achievements' = 'overview';
  private achCategory: AchievementCategory | 'all' = 'all';
  private giftFormOpen = false;
  private giftAmountDraft = '100';
  private giftMsgDraft = '';
  private giftBusy = false;
  private giftCooldownUntil = 0;
  private giftCooldownTimer = 0;
  private giftFeedback = '';
  private giftFeedbackErr = false;
  private devInfoOpen = false;
  private devInfoLoading = false;
  private devInfoLoaded = false;
  private devInfoData: AdminNetInfo | null = null;
  private devIpCopied = false;
  private fetchToken = 0;
  private keyHandler: ((e: KeyboardEvent) => void) | null = null;

  constructor(overlay: HTMLElement, deps: ProfileModalDeps) {
    this.overlay = overlay;
    this.deps = deps;
  }

  get isOpen(): boolean {
    return this.backdrop !== null;
  }

  open(target: ProfileTarget): void {
    const cleanName = target.name.trim();
    if (!cleanName || cleanName === 'LAVA' || cleanName === 'SYSTEM') return;

    this.deps.onUiSound();
    this.currentTarget = { ...target, name: cleanName };
    this.cloudData = null;
    this.actionBusy = false;
    this.actionNotice = '';
    this.activeTab = target.initialTab === 'achievements' ? 'achievements' : 'overview';
    this.achCategory = 'all';
    this.giftFormOpen = false;
    this.giftAmountDraft = '100';
    this.giftMsgDraft = '';
    this.giftBusy = false;
    this.clearGiftCooldownTimer();
    this.giftCooldownUntil = 0;
    this.giftFeedback = '';
    this.giftFeedbackErr = false;
    this.devInfoOpen = false;
    this.devInfoLoading = false;
    this.devInfoLoaded = false;
    this.devInfoData = null;
    this.devIpCopied = false;

    const isKnownGuest = Boolean(target.isGuest && !target.userId);
    const isSelf =
      Boolean(target.isSelf) ||
      (!target.isBot &&
        ((Boolean(target.userId) && target.userId === this.deps.profile.userId) ||
          (Boolean(target.guestId) && this.deps.profile.isGuest && target.guestId === this.deps.profile.guestId) ||
          (!target.userId &&
            !target.guestId &&
            !isKnownGuest &&
            cleanName.toLowerCase() === this.deps.profile.data.name.trim().toLowerCase())));
    this.currentTarget.isSelf = isSelf;

    const token = ++this.fetchToken;
    this.loading = !target.isBot && !isSelf && !isKnownGuest;

    if (!this.backdrop) {
      this.backdrop = document.createElement('div');
      this.backdrop.className = 'pm-backdrop';
      this.backdrop.addEventListener('mousedown', (e) => {
        e.stopPropagation();
        if (e.target === this.backdrop) {
          this.close();
        }
      });
      this.backdrop.addEventListener('click', (e) => e.stopPropagation());
      this.backdrop.addEventListener(
        'wheel',
        (e) => {
          e.stopPropagation();
        },
        { passive: true },
      );
      this.overlay.appendChild(this.backdrop);

      this.keyHandler = (e: KeyboardEvent) => {
        if (!this.isOpen) return;
        if (e.code === 'Escape') {
          e.preventDefault();
          e.stopImmediatePropagation();
          this.close();
        }
      };
      window.addEventListener('keydown', this.keyHandler, true);
      this.deps.onOpenChange?.(true);
    }

    this.render();

    if (!target.isBot && !isSelf && !isKnownGuest) {
      void fetchPublicPlayerProfile({ userId: target.userId, username: cleanName })
        .then((res) => {
          if (token !== this.fetchToken || !this.isOpen) return;
          this.cloudData = res;
          this.loading = false;
          this.render();
        })
        .catch(() => {
          if (token !== this.fetchToken || !this.isOpen) return;
          this.loading = false;
          this.render();
        });
    }
  }

  close(): void {
    this.fetchToken++;
    this.clearGiftCooldownTimer();
    if (this.keyHandler) {
      window.removeEventListener('keydown', this.keyHandler, true);
      this.keyHandler = null;
    }
    if (this.backdrop) {
      this.backdrop.remove();
      this.backdrop = null;
      this.currentTarget = null;
      this.cloudData = null;
      this.deps.onOpenChange?.(false);
    }
  }

  private render(): void {
    if (!this.backdrop || !this.currentTarget) return;
    const t = this.currentTarget;

    if (t.isBot) {
      this.renderBotCard(t);
      return;
    }
    this.renderHumanCard(t);
  }

  private renderBotCard(t: ProfileTarget): void {
    if (!this.backdrop) return;
    const pMeta = t.botPersonality ? PERSONALITY_META[t.botPersonality] : null;
    const ms = t.matchStats;
    const kd = ms ? (ms.kills / Math.max(1, ms.deaths)).toFixed(2) : '—';

    this.backdrop.innerHTML = `
      <div class="pm-card pm-bot-card">
        <div class="pm-head">
          <div class="pm-avatar-wrap">
            <canvas class="pm-avatar-canvas" width="76" height="96"></canvas>
          </div>
          <div class="pm-identity">
            <div class="pm-name-row">
              <span class="pm-name">${esc(t.name)}</span>
              <span class="bot-tag">BOT</span>
              ${t.level ? `<span class="pm-lv-badge">LV. ${t.level}</span>` : ''}
            </div>
            ${
              pMeta
                ? `<div class="pm-personality-pill" style="--p-col:${pMeta.color}">
                    <b>${esc(pMeta.label)} AI</b>
                    <span>${esc(pMeta.desc)}</span>
                  </div>`
                : `<div class="pm-subline">Automated Tactical Combatant</div>`
            }
          </div>
          <button type="button" class="mkt-btn pm-close" data-pm-close title="Close (Esc)">✕</button>
        </div>

        <div class="pm-section-title">CURRENT MATCH STATS</div>
        <div class="pm-stats-grid pm-bot-grid">
          <div class="pm-stat"><span>Kills</span><b>${ms ? ms.kills : '—'}</b></div>
          <div class="pm-stat"><span>Deaths</span><b>${ms ? ms.deaths : '—'}</b></div>
          <div class="pm-stat"><span>K/D</span><b class="gold">${kd}</b></div>
          <div class="pm-stat"><span>Headshots</span><b>${ms ? ms.headshots : '—'}</b></div>
          <div class="pm-stat"><span>Loadout</span><b class="cyan">${esc(ms?.weaponName || ms?.kitName || '—')}</b></div>
          <div class="pm-stat"><span>Streak</span><b>${ms?.streak !== undefined ? ms.streak : '—'}</b></div>
        </div>
      </div>
    `;

    this.bindCommonEvents(t.skin ?? DEFAULT_SKIN);
  }

  private renderHumanCard(t: ProfileTarget): void {
    if (!this.backdrop) return;
    const p = this.deps.profile;
    const cloud = this.cloudData;
    const isSelf = Boolean(t.isSelf);

    const displayName = isSelf ? p.data.name : cloud?.username ?? t.name;
    const rawLevel = isSelf ? p.level : cloud?.level ?? t.level ?? 1;
    const rawXp = isSelf ? p.xp : cloud?.xp ?? 0;
    const normProg = normalizeXpCarryover(rawLevel, rawXp);
    const level = normProg.level;
    const xp = normProg.xp;
    const xpNeed = xpForLevel(level);
    const hasXp = isSelf || cloud !== null;
    const xpPct = hasXp ? Math.min(100, Math.round((xp / Math.max(1, xpNeed)) * 100)) : 0;

    const skin: SkinLoadout = isSelf ? p.data.equipped : cloud?.equipped ?? t.skin ?? DEFAULT_SKIN;
    const targetUserId = isSelf ? p.userId : cloud?.userId ?? t.userId ?? null;
    const targetGuestId = isSelf && p.isGuest ? p.guestId : t.guestId ?? null;
    const isAdmin =
      Boolean(t.isAdmin) ||
      (Boolean(targetUserId) && displayName.trim().toLowerCase() === ADMIN_USERNAME.toLowerCase());

    // Status pill
    let statusText = t.statusLabel || '';
    let statusClass = 'neutral';
    if (!statusText) {
      if (isSelf) {
        statusText = p.isGuest ? 'GUEST' : 'YOU • ONLINE';
        statusClass = p.isGuest ? 'guest' : 'online';
      } else if (targetUserId && this.deps.isUserOnline(targetUserId)) {
        statusText = 'ONLINE';
        statusClass = 'online';
      } else if (!this.loading && !cloud) {
        statusText = 'GUEST';
        statusClass = 'guest';
      } else {
        statusText = 'OFFLINE';
        statusClass = 'neutral';
      }
    } else if (statusText.includes('ONLINE') || statusText.includes('IN MATCH')) {
      statusClass = 'online';
    }

    // Stats (Self -> local profile; Other -> Supabase career stats; Guest fallback -> live match stats or '—')
    const selfStats = isSelf ? p.data.stats : null;
    const cloudStats = !isSelf ? cloud?.stats ?? null : null;
    const ms = t.matchStats;

    const kills = selfStats ? selfStats.kills : cloudStats ? cloudStats.kills : ms ? ms.kills : null;
    const deaths = selfStats ? selfStats.deaths : cloudStats ? cloudStats.deaths : ms ? ms.deaths : null;
    const wins = selfStats ? selfStats.wins : cloudStats ? cloudStats.wins : null;
    const headshots = selfStats ? selfStats.headshots : cloudStats ? cloudStats.headshots : ms ? ms.headshots : null;
    const kd = kills !== null && deaths !== null ? (kills / Math.max(1, deaths)).toFixed(2) : '—';
    const bestStreak = ms?.streak !== undefined && ms.streak > 0 ? String(ms.streak) : '—';

    const favKitId = selfStats
      ? selfStats.favoriteKit || p.data.kit
      : cloudStats
        ? cloudStats.favoriteKit
        : cloud?.selectedKit ?? null;
    const favWeapon = favKitId
      ? WEAPONS[getKit(favKitId).primary]?.name ?? getKit(favKitId).name
      : ms?.weaponName || '—';

    const metaBits: string[] = [];
    if (isSelf && p.data.createdAt) metaBits.push(`Joined ${formatJoinDate(p.data.createdAt)}`);
    else if (cloud?.createdAt) metaBits.push(`Joined ${formatJoinDate(cloud.createdAt)}`);
    const timeSec = selfStats ? selfStats.timePlayedSec : cloudStats ? cloudStats.timePlayedSec : null;
    if (timeSec !== null) metaBits.push(`Played ${formatTimePlayed(timeSec)}`);
    if (!selfStats && !cloudStats && ms) metaBits.push('Showing current match stats');

    // Friend action button (strictly hidden for self, guests, or unresolved guest targets)
    let friendActionHtml = '';
    const viewerSignedIn = !p.isGuest && Boolean(p.userId);
    if (viewerSignedIn && !isSelf && targetUserId && !this.loading) {
      const fb = this.deps.getFriendships();
      const acc = fb.accepted.find((f) => f.userId === targetUserId);
      const inc = fb.incoming.find((f) => f.userId === targetUserId);
      const out = fb.outgoing.find((f) => f.userId === targetUserId);
      if (acc) {
        friendActionHtml = `
          <span class="pm-friend-pill">✓ FRIENDS</span>
          <button type="button" class="mkt-btn pm-danger-btn" data-pm-act="remove" data-fid="${esc(acc.friendshipId)}" data-uid="${esc(targetUserId)}" ${this.actionBusy ? 'disabled' : ''}>Remove Friend</button>
        `;
      } else if (inc) {
        friendActionHtml = `
          <button type="button" class="mkt-btn buy" data-pm-act="accept" data-fid="${esc(inc.friendshipId)}" data-uid="${esc(targetUserId)}" ${this.actionBusy ? 'disabled' : ''}>Accept Friend Request</button>
        `;
      } else if (out) {
        friendActionHtml = `
          <span class="pm-pending-pill">REQUEST SENT</span>
          <button type="button" class="mkt-btn" data-pm-act="cancel" data-fid="${esc(out.friendshipId)}" data-uid="${esc(targetUserId)}" ${this.actionBusy ? 'disabled' : ''}>Cancel</button>
        `;
      } else {
        friendActionHtml = `
          <button type="button" class="play-btn pm-add-btn" data-pm-act="add" data-uid="${esc(targetUserId)}" ${this.actionBusy ? 'disabled' : ''}>+ Add Friend</button>
        `;
      }
    }

    const statsLabel = selfStats || cloudStats ? 'CAREER STATS' : ms ? 'MATCH STATS (GUEST)' : 'CAREER STATS';

    const canSendGift = viewerSignedIn && !isSelf && Boolean(targetUserId) && !this.loading;
    const giftActionBtnHtml = canSendGift
      ? `<button type="button" class="mkt-btn pm-gift-btn" data-pm-toggle-gift ${this.giftBusy ? 'disabled' : ''}>🎁 ${this.giftFormOpen ? 'Hide Gift' : 'Send Gift'}</button>`
      : '';

    const giftDrawerHtml =
      canSendGift && this.giftFormOpen
        ? (() => {
            const parsedAmt = Math.floor(Number(this.giftAmountDraft) || 0);
            const invalidAmt = !Number.isFinite(parsedAmt) || parsedAmt < 10 || parsedAmt > 5000;
            const cantAfford = !invalidAmt && parsedAmt > p.coins;
            const cooldownRemMs = Math.max(0, this.giftCooldownUntil - Date.now());
            const cooldownSec = cooldownRemMs > 0 ? Math.ceil(cooldownRemMs / 1000) : 0;
            const sendDisabled = this.giftBusy || cooldownRemMs > 0 || invalidAmt || cantAfford;
            const sendLabel = this.giftBusy
              ? 'Sending...'
              : cooldownRemMs >= 1000
                ? `Wait ${cooldownSec}s...`
                : cooldownRemMs > 0
                  ? 'Wait...'
                  : 'Send';
            return `<form class="pm-gift-drawer" id="pmGiftForm">
              <div class="pm-gift-drawer-head">
                <span>🎁 Send Strekas Gift to ${esc(displayName)}</span>
                <span class="pm-gift-bal">${strekasIconSvg(12)} Balance: ${p.coins.toLocaleString()}</span>
              </div>
              <div class="pm-gift-presets">
                <button type="button" class="pm-gift-preset" data-gift-preset="50">50</button>
                <button type="button" class="pm-gift-preset" data-gift-preset="250">250</button>
                <button type="button" class="pm-gift-preset" data-gift-preset="1000">1,000</button>
                <button type="button" class="pm-gift-preset" data-gift-preset="2500">2,500</button>
              </div>
              <div class="pm-gift-row">
                <input id="pmGiftAmount" class="text-input" type="number" min="10" max="5000" step="1" value="${esc(this.giftAmountDraft)}" placeholder="10 – 5000" style="width:120px;font-family:var(--font-mono);" />
                <input id="pmGiftMsg" class="text-input" type="text" maxlength="140" value="${esc(this.giftMsgDraft)}" placeholder="Optional note (max 140 chars)..." style="flex:1;" />
                <button type="submit" class="play-btn" data-pm-gift-submit style="padding:7px 14px;font-size:12.5px;" ${sendDisabled ? 'disabled' : ''}>${sendLabel}</button>
              </div>
              ${cantAfford ? `<div class="pm-gift-feedback err">Insufficient Strekas balance (${p.coins.toLocaleString()} available).</div>` : ''}
              ${this.giftFeedback ? `<div class="pm-gift-feedback ${this.giftFeedbackErr ? 'err' : 'ok'}">${esc(this.giftFeedback)}</div>` : ''}
            </form>`;
          })()
        : '';

    const achView: AchievementSummaryView | null = isSelf
      ? buildAchievementViewForSelf(p, this.achCategory)
      : cloud
        ? buildAchievementViewForPublic(cloud, this.achCategory)
        : null;

    const overviewTabHtml = `
      <div class="pm-section-title">${statsLabel}</div>
      <div class="pm-stats-grid">
        <div class="pm-stat"><span>Kills</span><b>${kills !== null ? kills.toLocaleString() : '—'}</b></div>
        <div class="pm-stat"><span>Deaths</span><b>${deaths !== null ? deaths.toLocaleString() : '—'}</b></div>
        <div class="pm-stat"><span>K/D</span><b class="gold">${kd}</b></div>
        <div class="pm-stat"><span>Wins</span><b>${wins !== null ? wins.toLocaleString() : '—'}</b></div>
        <div class="pm-stat"><span>Headshots</span><b>${headshots !== null ? headshots.toLocaleString() : '—'}</b></div>
        <div class="pm-stat"><span>Best Streak</span><b>${esc(bestStreak)}</b></div>
        <div class="pm-stat pm-stat-wide"><span>Favorite Weapon</span><b class="cyan">${esc(favWeapon)}</b></div>
      </div>
      ${giftDrawerHtml}
    `;

    const achievementsTabHtml = this.renderAchievementsSectionHtml(achView);

    // Admin-only collapsible "Dev Info" drawer (strictly hidden from non-admin viewers & bots; starts collapsed)
    const viewerIsAdmin = Boolean(this.deps.isViewerAdmin?.());
    let devInfoHtml = '';
    if (viewerIsAdmin) {
      let devBody = '';
      if (this.devInfoOpen) {
        if (this.devInfoLoading) {
          devBody = `<div class="pm-dev-box"><div class="pm-dev-muted">Fetching network telemetry...</div></div>`;
        } else if (this.devInfoData && this.devInfoData.found) {
          const d = this.devInfoData;
          const flag = countryCodeToFlag(d.countryCode);
          const countryDisplay = d.country
            ? `${flag ? `${flag} ` : ''}${d.country}${d.countryCode ? ` (${d.countryCode})` : ''}`
            : d.countryCode
              ? `${flag ? `${flag} ` : ''}${d.countryCode}`
              : 'Unknown';
          const cityDisplay = d.city || '—';
          const ipVal = d.ip || '—';
          const resolvedIsGuest = typeof d.isGuest === 'boolean' ? d.isGuest : Boolean(t.isGuest || !targetUserId);
          const resolvedId = d.id || targetUserId || targetGuestId || '';
          const seenFmt = fmtRelativeLastSeen(d.lastSeen || d.lastSeenAt);
          devBody = `<div class="pm-dev-box">
            <div class="pm-dev-row">
              <span class="pm-dev-lbl">Identity</span>
              <span class="pm-dev-val">
                <span class="dev-tag ${resolvedIsGuest ? 'guest' : 'acct'}">${resolvedIsGuest ? 'GUEST' : 'ACCOUNT'}</span>
                ${resolvedId ? `<code style="margin-left:5px;font-size:10.5px;opacity:0.8;" title="${esc(resolvedId)}">${esc(resolvedId.length > 18 ? `${resolvedId.slice(0, 18)}…` : resolvedId)}</code>` : ''}
              </span>
            </div>
            <div class="pm-dev-row">
              <span class="pm-dev-lbl">Last IP</span>
              <div class="pm-dev-ip-val">
                <code>${esc(ipVal)}</code>
                ${d.ip ? `<button type="button" class="mkt-btn pm-copy-ip" data-pm-copy-ip="${esc(d.ip)}">${this.devIpCopied ? 'Copied!' : 'Copy'}</button>` : ''}
              </div>
            </div>
            <div class="pm-dev-row">
              <span class="pm-dev-lbl">Country</span>
              <span class="pm-dev-val">${esc(countryDisplay)}</span>
            </div>
            <div class="pm-dev-row">
              <span class="pm-dev-lbl">City</span>
              <span class="pm-dev-val">${esc(cityDisplay)}</span>
            </div>
            <div class="pm-dev-row">
              <span class="pm-dev-lbl">Last Seen</span>
              <span class="pm-dev-val ${d.online ? 'live' : ''}" title="${esc(seenFmt.full)}">${d.online ? '● Online now' : esc(seenFmt.short)}</span>
            </div>
          </div>`;
        } else {
          devBody = `<div class="pm-dev-box"><div class="pm-dev-muted">No IP / location recorded for this player yet.</div></div>`;
        }
      }
      devInfoHtml = `<div class="pm-dev-wrap">
        <button type="button" class="pm-dev-toggle" data-pm-toggle-dev aria-expanded="${this.devInfoOpen ? 'true' : 'false'}">
          <span>🛡 Dev Info</span>
          <span>${this.devInfoOpen ? '▾' : '▸'}</span>
        </button>
        ${devBody}
      </div>`;
    }

    this.backdrop.innerHTML = `
      <div class="pm-card pm-card-wide ${this.activeTab === 'achievements' ? 'pm-tab-achievements' : ''}">
        <div class="pm-head">
          <div class="pm-avatar-wrap">
            <canvas class="pm-avatar-canvas" width="76" height="96"></canvas>
          </div>
          <div class="pm-identity">
            <div class="pm-name-row">
              <span class="pm-name">${renderStyledNameHtml(displayName, isAdmin)}</span>
              <span class="pm-lv-badge">LV. ${level}</span>
              <span class="pm-status ${statusClass}">${esc(statusText)}</span>
            </div>
            <div class="pm-xp-wrap">
              <div class="pm-xp-head">
                <span>${hasXp ? `${xp.toLocaleString()} / ${xpNeed.toLocaleString()} XP` : this.loading ? 'Loading profile...' : 'Unranked Guest'}</span>
                ${hasXp ? `<span>${xpPct}%</span>` : ''}
              </div>
              <div class="pm-xp-bar"><i style="width:${xpPct}%"></i></div>
            </div>
            ${metaBits.length > 0 ? `<div class="pm-subline">${esc(metaBits.join('  •  '))}</div>` : ''}
          </div>
          <button type="button" class="mkt-btn pm-close" data-pm-close title="Close (Esc)">✕</button>
        </div>

        <div class="pm-tabs">
          <button type="button" class="pm-tab-btn ${this.activeTab === 'overview' ? 'active' : ''}" data-pm-tab="overview">Overview</button>
          <button type="button" class="pm-tab-btn ${this.activeTab === 'achievements' ? 'active' : ''}" data-pm-tab="achievements">
            🏆 Achievements${achView ? ` (${achView.unlockedCount}/${achView.total})` : ''}
          </button>
        </div>

        ${this.activeTab === 'overview' ? overviewTabHtml : achievementsTabHtml}

        ${
          friendActionHtml || giftActionBtnHtml || this.actionNotice || Boolean(targetUserId)
            ? `<div class="pm-footer">
                <div class="pm-notice">${esc(this.actionNotice)}</div>
                <div class="pm-actions">
                  ${giftActionBtnHtml}
                  ${
                    targetUserId
                      ? `<button type="button" class="mkt-btn pm-bunker-btn" data-pm-visit-bunker="${esc(targetUserId)}">🏰 ${isSelf ? 'My Bunker' : 'Visit Bunker'}</button>`
                      : ''
                  }
                  ${friendActionHtml}
                </div>
              </div>`
            : ''
        }
        ${devInfoHtml}
      </div>
    `;

    this.bindCommonEvents(skin);
    this.bindTabAndAchievementEvents();
    this.bindGiftEvents(targetUserId, displayName);
    if (targetUserId) {
      const unlockedAchIds = isSelf
        ? Object.keys(p.data.unlockedAchievements || {})
        : cloud?.achievements?.unlocked
          ? Object.keys(cloud.achievements.unlocked)
          : undefined;
      this.backdrop.querySelector('[data-pm-visit-bunker]')?.addEventListener('click', () => {
        this.deps.onUiSound();
        this.deps.onVisitBunker?.({
          userId: targetUserId,
          ownerName: displayName,
          ownerLevel: level,
          isOwner: isSelf && !p.isGuest,
          unlockedAchievements: unlockedAchIds,
        });
      });
    }
    this.bindFriendActions();
    if (viewerIsAdmin) this.bindDevInfoEvents(targetUserId, targetGuestId, displayName);
  }

  private renderAchievementsSectionHtml(view: AchievementSummaryView | null): string {
    if (!view) {
      return `<div class="inb-empty" style="margin:8px 0;">${this.loading ? 'Loading achievements...' : 'Achievements are tracked for registered Streka accounts and your local profile.'}</div>`;
    }

    const filterBtns = [
      `<button type="button" class="pm-ach-pill ${this.achCategory === 'all' ? 'active' : ''}" data-ach-cat="all">All (${view.total})</button>`,
      ...ACHIEVEMENT_CATEGORIES.map(
        (c) =>
          `<button type="button" class="pm-ach-pill ${this.achCategory === c.id ? 'active' : ''}" data-ach-cat="${c.id}">${c.icon} ${c.label}</button>`,
      ),
    ].join('');

    const cardsHtml = view.entries
      .map((entry) => {
        const { def, current, target, pct, unlocked, unlockedAt } = entry;
        const tm = ACHIEVEMENT_TIER_META[def.tier];
        const dateStr = unlockedAt
          ? new Date(unlockedAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
          : '';
        const trophyBadge = def.bunkerTrophyId
          ? `<span class="pm-ach-trophy-badge" title="Unlocks Bunker Trophy: ${esc(def.bunkerTrophyName || def.bunkerTrophyId)}">🏆 Bunker Trophy</span>`
          : '';
        return `
          <div class="pm-ach-card ${unlocked ? 'unlocked' : 'locked'}" style="--tier-col:${tm.color};--tier-bg:${tm.bg}">
            <div class="pm-ach-icon">${esc(def.icon)}</div>
            <div class="pm-ach-body">
              <div class="pm-ach-top">
                <span class="pm-ach-title">${esc(def.title)}</span>
                <span class="pm-ach-tier">${tm.label}</span>
                ${trophyBadge}
              </div>
              <div class="pm-ach-desc">${esc(def.description)}</div>
              <div class="pm-ach-prog-row">
                <div class="pm-ach-bar"><i style="width:${pct}%"></i></div>
                <span class="pm-ach-frac">${current.toLocaleString()} / ${target.toLocaleString()}</span>
                ${unlocked ? `<span class="pm-ach-date">✓ ${esc(dateStr || 'Unlocked')}</span>` : ''}
              </div>
            </div>
          </div>
        `;
      })
      .join('');

    return `
      <div class="pm-ach-panel">
        <div class="pm-ach-summary">
          <span>Unlocked <b>${view.unlockedCount} / ${view.total}</b> Achievements</span>
          <span class="pm-ach-trophy-count">🏆 ${view.trophiesUnlocked} / ${view.trophiesTotal} Bunker Trophies</span>
        </div>
        <div class="pm-ach-filters">${filterBtns}</div>
        <div class="pm-ach-list">${cardsHtml}</div>
      </div>
    `;
  }

  private bindTabAndAchievementEvents(): void {
    if (!this.backdrop) return;
    this.backdrop.querySelectorAll<HTMLElement>('[data-pm-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const next = btn.dataset.pmTab as 'overview' | 'achievements';
        if (!next || next === this.activeTab) return;
        this.deps.onUiSound();
        this.activeTab = next;
        this.render();
      });
    });

    this.backdrop.querySelectorAll<HTMLElement>('[data-ach-cat]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const next = btn.dataset.achCat as AchievementCategory | 'all';
        if (!next || next === this.achCategory) return;
        this.deps.onUiSound();
        this.achCategory = next;
        this.render();
      });
    });
  }

  private bindGiftEvents(targetUserId: string | null, recipientName: string): void {
    if (!this.backdrop || !targetUserId) return;
    this.backdrop.querySelector('[data-pm-toggle-gift]')?.addEventListener('click', () => {
      this.deps.onUiSound();
      this.activeTab = 'overview';
      this.giftFormOpen = !this.giftFormOpen;
      this.giftFeedback = '';
      this.giftFeedbackErr = false;
      this.render();
    });

    this.backdrop.querySelectorAll<HTMLElement>('[data-gift-preset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.deps.onUiSound();
        this.giftAmountDraft = btn.dataset.giftPreset || '100';
        this.giftFeedback = '';
        this.render();
      });
    });

    const amtInp = this.backdrop.querySelector<HTMLInputElement>('#pmGiftAmount');
    amtInp?.addEventListener('input', () => {
      this.giftAmountDraft = amtInp.value;
    });
    const msgInp = this.backdrop.querySelector<HTMLInputElement>('#pmGiftMsg');
    msgInp?.addEventListener('input', () => {
      this.giftMsgDraft = msgInp.value;
    });

    this.backdrop.querySelector<HTMLFormElement>('#pmGiftForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (this.giftBusy || Date.now() < this.giftCooldownUntil) return;
      const amount = Math.floor(Number(this.giftAmountDraft));
      if (!Number.isFinite(amount) || amount < 10 || amount > 5000) {
        this.giftFeedback = 'Enter a whole amount between 10 and 5,000 Strekas.';
        this.giftFeedbackErr = true;
        this.render();
        return;
      }
      if (amount > this.deps.profile.coins) {
        this.giftFeedback = 'Insufficient Strekas balance.';
        this.giftFeedbackErr = true;
        this.render();
        return;
      }
      this.deps.onUiSound();
      this.giftBusy = true;
      this.giftFeedback = '';
      this.giftFeedbackErr = false;
      this.render();
      try {
        const prevCoins = Math.max(0, Math.round(Number(this.deps.profile.data.coins) || 0));
        const token = (await (this.deps.getAccessToken ?? this.deps.getAdminAccessToken)?.()) || '';
        const res = await sendInboxGift(token, {
          recipientUserId: targetUserId,
          recipientName,
          amount,
          message: this.giftMsgDraft.trim().slice(0, 140),
        });
        const expectedLocalNext = Math.max(0, prevCoins - amount);
        if (
          typeof res.senderBalance === 'number' &&
          Number.isFinite(res.senderBalance) &&
          res.senderBalance >= 0 &&
          !(prevCoins > amount && res.senderBalance === 0)
        ) {
          this.deps.profile.data.coins = Math.round(res.senderBalance);
        } else {
          this.deps.profile.data.coins = expectedLocalNext;
        }
        this.deps.profile.save();
        void flushCloudProfileSync(this.deps.profile);
        this.deps.onCoinSound?.();
        this.deps.onGiftSent?.({
          amount,
          senderBalance: this.deps.profile.data.coins,
          recipientName,
        });
        this.giftMsgDraft = '';
        this.giftFeedback = `Sent ${amount.toLocaleString()} Strekas to ${recipientName}! (${res.dailyGiftRemaining.toLocaleString()} daily limit remaining)`;
        this.giftFeedbackErr = false;
        this.startGiftCooldown(5000);
      } catch (err) {
        this.giftFeedback = err instanceof Error ? err.message : 'Gift transfer failed.';
        this.giftFeedbackErr = true;
        this.startGiftCooldown(600);
      } finally {
        this.giftBusy = false;
        if (this.isOpen) this.render();
      }
    });
  }

  private clearGiftCooldownTimer(): void {
    if (this.giftCooldownTimer) {
      window.clearInterval(this.giftCooldownTimer);
      this.giftCooldownTimer = 0;
    }
  }

  private startGiftCooldown(durationMs: number): void {
    this.clearGiftCooldownTimer();
    this.giftCooldownUntil = Date.now() + durationMs;
    const tick = (): void => {
      if (!this.isOpen) {
        this.clearGiftCooldownTimer();
        return;
      }
      const rem = Math.max(0, this.giftCooldownUntil - Date.now());
      const btn = this.backdrop?.querySelector<HTMLButtonElement>('[data-pm-gift-submit]');
      if (rem <= 0) {
        this.clearGiftCooldownTimer();
        this.giftCooldownUntil = 0;
        if (btn) {
          const parsedAmt = Math.floor(Number(this.giftAmountDraft) || 0);
          const invalidAmt = !Number.isFinite(parsedAmt) || parsedAmt < 10 || parsedAmt > 5000;
          const cantAfford = !invalidAmt && parsedAmt > this.deps.profile.coins;
          btn.textContent = 'Send';
          btn.disabled = this.giftBusy || invalidAmt || cantAfford;
        }
        return;
      }
      if (btn) {
        btn.disabled = true;
        btn.textContent = rem >= 1000 ? `Wait ${Math.ceil(rem / 1000)}s...` : 'Wait...';
      }
    };
    this.giftCooldownTimer = window.setInterval(tick, 250);
  }

  private bindDevInfoEvents(targetUserId: string | null, targetGuestId: string | null, callsign: string): void {
    if (!this.backdrop) return;
    this.backdrop.querySelector('[data-pm-toggle-dev]')?.addEventListener('click', () => {
      this.deps.onUiSound();
      this.devInfoOpen = !this.devInfoOpen;
      if (this.devInfoOpen && !this.devInfoLoaded && !this.devInfoLoading) {
        const token = this.fetchToken;
        this.devInfoLoading = true;
        this.render();
        void (async () => {
          try {
            const jwt = (await this.deps.getAdminAccessToken?.()) || '';
            const info = await fetchAdminPlayerNetInfo(jwt, {
              userId: targetUserId || undefined,
              guestId: targetGuestId || undefined,
              callsign,
            });
            if (token !== this.fetchToken || !this.isOpen) return;
            this.devInfoData = info;
            this.devInfoLoaded = true;
          } finally {
            if (token === this.fetchToken && this.isOpen) {
              this.devInfoLoading = false;
              this.render();
            }
          }
        })();
        return;
      }
      this.render();
    });

    const copyBtn = this.backdrop.querySelector<HTMLButtonElement>('[data-pm-copy-ip]');
    copyBtn?.addEventListener('click', () => {
      const ip = copyBtn.dataset.pmCopyIp || '';
      if (!ip) return;
      this.deps.onUiSound();
      void navigator.clipboard?.writeText(ip).catch(() => {});
      this.devIpCopied = true;
      this.render();
      const token = this.fetchToken;
      window.setTimeout(() => {
        if (token !== this.fetchToken || !this.isOpen) return;
        this.devIpCopied = false;
        this.render();
      }, 1500);
    });
  }

  private bindCommonEvents(skin: SkinLoadout): void {
    if (!this.backdrop) return;
    this.backdrop.querySelector('[data-pm-close]')?.addEventListener('click', () => {
      this.deps.onUiSound();
      this.close();
    });
    const canvas = this.backdrop.querySelector<HTMLCanvasElement>('.pm-avatar-canvas');
    if (canvas) this.paintAvatar(canvas, skin);
  }

  private bindFriendActions(): void {
    if (!this.backdrop) return;
    const myUid = this.deps.profile.userId;
    if (!myUid) return;

    this.backdrop.querySelectorAll<HTMLButtonElement>('[data-pm-act]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        if (this.actionBusy) return;
        const act = btn.dataset.pmAct;
        const targetUid = btn.dataset.uid || '';
        const fid = btn.dataset.fid || '';
        this.deps.onUiSound();
        this.actionBusy = true;
        this.actionNotice = '';
        this.render();
        try {
          if (act === 'add' && targetUid) {
            await sendFriendRequest(myUid, targetUid);
            this.deps.net.sendFriendSignal(targetUid, 'request');
            this.actionNotice = 'Friend request sent!';
          } else if (act === 'accept' && fid) {
            await respondToFriendRequest(fid, true);
            if (targetUid) this.deps.net.sendFriendSignal(targetUid, 'accepted');
            this.actionNotice = 'Friend request accepted!';
          } else if ((act === 'remove' || act === 'cancel') && fid) {
            await removeFriendship(fid);
            if (targetUid) this.deps.net.sendFriendSignal(targetUid, 'removed');
            this.actionNotice = act === 'remove' ? 'Removed from friends.' : 'Friend request cancelled.';
          }
          await this.deps.refreshFriends();
        } catch (err) {
          this.actionNotice = err instanceof Error ? err.message : 'Action failed.';
        } finally {
          this.actionBusy = false;
          if (this.isOpen) this.render();
        }
      });
    });
  }

  private paintAvatar(canvas: HTMLCanvasElement, skin: SkinLoadout): void {
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    // Subtle dark tactical vignette plate behind stickman (accented for Mythic / Legendary loadouts)
    const topRar = highestEquippedRarity(skin);
    const grad = ctx.createRadialGradient(canvas.width / 2, canvas.height * 0.48, 6, canvas.width / 2, canvas.height * 0.5, 48);
    if (topRar === 'mythic') {
      grad.addColorStop(0, 'rgba(155, 48, 255, 0.34)');
      grad.addColorStop(0.6, 'rgba(192, 132, 252, 0.14)');
      grad.addColorStop(1, 'rgba(14, 6, 28, 0.04)');
    } else if (topRar === 'legendary') {
      grad.addColorStop(0, 'rgba(255, 212, 77, 0.24)');
      grad.addColorStop(0.6, 'rgba(34, 211, 238, 0.14)');
      grad.addColorStop(1, 'rgba(10, 14, 22, 0.02)');
    } else {
      grad.addColorStop(0, 'rgba(56, 189, 248, 0.14)');
      grad.addColorStop(1, 'rgba(10, 14, 22, 0.02)');
    }
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    const pose = computePose({
      x: canvas.width / 2 + 2,
      y: canvas.height - 14,
      facing: 1,
      aim: -0.06,
      crouch: false,
      roll: -1,
      rollDir: 1,
      runPhase: 0,
      speed: 0,
      grounded: true,
      vx: 70,
      vy: 0,
      wall: 0,
      ladder: false,
      holster: false,
      climbPhase: 0,
      weapon: 'ar',
      heldGrenade: null,
      slash: 0,
      recoil: 0,
      reload: -1,
      switching: 0,
      jumpsUsed: 0,
      wallDetach: -1,
      wallDetachDir: 1,
      wallDetachJump: false,
      time: 0.7,
    });
    drawStickman(ctx, pose, { skin, team: 0 });
  }
}
