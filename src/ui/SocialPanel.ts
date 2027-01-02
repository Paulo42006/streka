import { KITS, getKit } from '../data/kits';
import type { Profile } from '../data/storage';
import type { NetworkClient } from '../network/NetworkClient';
import { buildAchievementViewForSelf } from '../services/achievements';
import { isAdminAccount, renderStyledNameHtml } from '../services/admin';
import {
  fetchDirectMessages,
  fetchFriendships,
  fetchUnreadCounts,
  flushCloudProfileSync,
  getSupabase,
  isSupabaseConfigured,
  loginWithUsername,
  logoutAccount,
  markThreadRead,
  registerWithUsername,
  removeFriendship,
  respondToFriendRequest,
  restoreAccountSession,
  scheduleCloudProfileSync,
  searchPlayersByUsername,
  sendDirectMessage,
  sendFriendRequest,
  subscribeSocialRealtime,
  type AccountSummary,
  type DirectMessage,
  type FriendshipsBundle,
  type SearchUserResult,
} from '../services/supabase';

export interface SocialCallbacks {
  onRender: () => void;
  onUiSound: () => void;
  onAccountChanged: () => void;
  onOpenPlayerProfile?: (target: {
    userId?: string;
    guestId?: string;
    isGuest?: boolean;
    isSelf?: boolean;
    initialTab?: 'overview' | 'achievements';
    name: string;
    level?: number;
    statusLabel?: string;
  }) => void;
}

export function formatTimePlayed(totalSec: number): string {
  const s = Math.max(0, Math.floor(totalSec));
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = s % 60;
  if (hrs > 0) return `${hrs}h ${mins}m`;
  if (mins > 0) return `${mins}m ${secs}s`;
  return `${secs}s`;
}

export function formatJoinDate(iso: string): string {
  if (!iso) return 'Today';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'Today';
  return d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

function formatMsgTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/**
 * Manages Account Auth (Username + Password + Play as Guest),
 * Player Profile view, Friends list (with live Socket.io online indicators),
 * and 1-on-1 real-time Private Chat (DMs).
 */
export class SocialPanel {
  private profile: Profile;
  private net: NetworkClient;
  private cb: SocialCallbacks;

  account: AccountSummary | null = null;
  authModalOpen = false;
  authMode: 'login' | 'register' = 'login';
  authUsername = '';
  authPassword = '';
  authConfirm = '';
  authBusy = false;
  authError = '';
  sessionReady = false;

  friends: FriendshipsBundle = { accepted: [], incoming: [], outgoing: [] };
  onlineUserIds = new Set<string>();
  searchQuery = '';
  searchResults: SearchUserResult[] = [];
  searchBusy = false;
  socialNotice = '';

  activeFriendId: string | null = null;
  threads = new Map<string, DirectMessage[]>();
  unreadCounts: Record<string, number> = {};
  dmDraft = '';
  dmBusy = false;

  private unsubRealtime: (() => void) | null = null;
  private activeRoot: HTMLElement | null = null;

  constructor(profile: Profile, net: NetworkClient, cb: SocialCallbacks) {
    this.profile = profile;
    this.net = net;
    this.cb = cb;

    this.profile.onSaveCloud = () => {
      scheduleCloudProfileSync(this.profile);
    };

    this.net.setSocialHandlers({
      onPresenceUpdate: (userId, online) => {
        if (online) this.onlineUserIds.add(userId);
        else this.onlineUserIds.delete(userId);
        this.patchOrRenderPresence();
      },
      onDirectMessage: (msg) => {
        this.ingestIncomingMessage(msg);
      },
      onFriendUpdate: () => {
        void this.refreshFriends();
      },
    });
  }

  get badgeCount(): number {
    const unreadTotal = Object.values(this.unreadCounts).reduce((acc, n) => acc + n, 0);
    return this.friends.incoming.length + unreadTotal;
  }

  async init(): Promise<void> {
    if (!isSupabaseConfigured()) {
      console.warn(
        '[Streka Supabase] VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY are missing or placeholders. Entering Guest Mode (500 Strekas, no cloud save).',
      );
      // Allow playing immediately; show Auth gate once so user sees Login / Play as Guest
      this.profile.enterGuestMode();
      this.authModalOpen = true;
      this.sessionReady = true;
      this.cb.onRender();
      return;
    }

    const restored = await restoreAccountSession(this.profile);
    this.sessionReady = true;
    if (restored) {
      await this.onAuthenticated(restored);
    } else {
      this.profile.enterGuestMode();
      this.authModalOpen = true;
      this.cb.onRender();
    }
  }

  private async onAuthenticated(acc: AccountSummary): Promise<void> {
    this.account = acc;
    this.authModalOpen = false;
    this.authPassword = '';
    this.authConfirm = '';
    this.authError = '';

    this.unsubRealtime?.();
    this.unsubRealtime = subscribeSocialRealtime(acc.userId, {
      onIncomingMessage: (msg) => this.ingestIncomingMessage(msg),
      onFriendshipsChanged: () => void this.refreshFriends(),
    });

    await this.net.connectSocial({
      userId: acc.userId,
      username: acc.username,
      accessToken: acc.accessToken,
      level: this.profile.level,
    });
    if (this.net.inRoom) {
      this.net.updateMember({
        name: this.profile.data.name,
        level: this.profile.level,
        kit: this.profile.data.kit,
        skin: { ...this.profile.data.equipped },
      });
    }

    await Promise.all([this.refreshFriends(), this.refreshUnreadCounts()]);
    this.cb.onAccountChanged();
    this.cb.onRender();
  }

  /** Returns the latest Supabase JWT access token (refreshing cached token if Supabase rotated it). */
  async getFreshAccessToken(): Promise<string> {
    const sb = getSupabase();
    if (sb) {
      const { data } = await sb.auth.getSession();
      const tok = data.session?.access_token;
      if (tok) {
        if (this.account) this.account.accessToken = tok;
        return tok;
      }
    }
    return this.account?.accessToken ?? '';
  }

  /** Re-hydrates profile from Supabase after a live admin grant or ban update. */
  async rehydrateFromCloud(): Promise<void> {
    if (this.profile.isGuest || !this.account) return;
    const restored = await restoreAccountSession(this.profile, true);
    if (restored) {
      this.account = restored;
      this.cb.onAccountChanged();
      this.cb.onRender();
    } else {
      // Session invalidated or account suspended
      this.unsubRealtime?.();
      this.unsubRealtime = null;
      this.account = null;
      this.net.clearSocialIdentity();
      this.profile.enterGuestMode();
      this.cb.onAccountChanged();
      this.cb.onRender();
    }
  }

  async refreshFriends(): Promise<void> {
    if (!this.account) return;
    this.friends = await fetchFriendships(this.account.userId);
    const ids = this.friends.accepted.map((f) => f.userId);
    if (ids.length > 0) {
      const online = await this.net.queryOnlineUsers(ids);
      this.onlineUserIds = new Set(online);
    } else {
      this.onlineUserIds.clear();
    }

    if (this.activeFriendId && !this.friends.accepted.some((f) => f.userId === this.activeFriendId)) {
      this.activeFriendId = null;
    }
    if (!this.activeFriendId && this.friends.accepted.length > 0) {
      void this.selectFriendThread(this.friends.accepted[0].userId, false);
    }
    this.patchOrRenderPresence();
  }

  async refreshUnreadCounts(): Promise<void> {
    if (!this.account) return;
    this.unreadCounts = await fetchUnreadCounts(this.account.userId);
  }

  async selectFriendThread(friendUserId: string, triggerRender = true): Promise<void> {
    if (!this.account) return;
    this.activeFriendId = friendUserId;
    if (this.unreadCounts[friendUserId]) {
      delete this.unreadCounts[friendUserId];
      void markThreadRead(this.account.userId, friendUserId);
    }
    const msgs = await fetchDirectMessages(this.account.userId, friendUserId);
    this.threads.set(friendUserId, msgs);
    if (triggerRender) this.cb.onRender();
    this.scrollThreadToBottom();
  }

  private ingestIncomingMessage(msg: DirectMessage): void {
    if (!this.account) return;
    const myId = this.account.userId;
    const otherId = msg.senderId === myId ? msg.receiverId : msg.senderId;

    const list = this.threads.get(otherId) ?? [];
    if (list.some((m) => m.id === msg.id)) return; // Deduplicate Socket.io + Supabase Realtime
    list.push(msg);
    this.threads.set(otherId, list);

    const isViewingThisThread =
      this.activeFriendId === otherId &&
      Boolean(this.activeRoot?.querySelector('.friends-split'));

    if (msg.receiverId === myId) {
      if (isViewingThisThread) {
        void markThreadRead(myId, otherId);
      } else {
        this.unreadCounts[otherId] = (this.unreadCounts[otherId] ?? 0) + 1;
      }
    }

    // If user is actively typing in DM or search input, patch DOM in place so focus isn't lost
    const activeEl = document.activeElement;
    if (
      activeEl instanceof HTMLInputElement &&
      (activeEl.id === 'dmInput' || activeEl.id === 'friendSearchInput') &&
      this.activeRoot
    ) {
      const threadBox = this.activeRoot.querySelector<HTMLElement>('.dm-messages');
      if (threadBox && this.activeFriendId === otherId) {
        threadBox.innerHTML = this.buildMessagesListHtml(otherId);
        threadBox.scrollTop = threadBox.scrollHeight;
      }
      return;
    }

    this.cb.onRender();
    this.scrollThreadToBottom();
  }

  private patchOrRenderPresence(): void {
    const activeEl = document.activeElement;
    if (
      activeEl instanceof HTMLInputElement &&
      (activeEl.id === 'dmInput' || activeEl.id === 'friendSearchInput') &&
      this.activeRoot
    ) {
      this.activeRoot.querySelectorAll<HTMLElement>('[data-presence-uid]').forEach((el) => {
        const uid = el.dataset.presenceUid!;
        const on = this.onlineUserIds.has(uid);
        el.classList.toggle('online', on);
        el.title = on ? 'Online' : 'Offline';
      });
      return;
    }
    this.cb.onRender();
  }

  private scrollThreadToBottom(): void {
    requestAnimationFrame(() => {
      const box = this.activeRoot?.querySelector<HTMLElement>('.dm-messages');
      if (box) box.scrollTop = box.scrollHeight;
    });
  }

  openAuthModal(mode: 'login' | 'register' = 'login'): void {
    this.authMode = mode;
    this.authError = '';
    this.authModalOpen = true;
    this.cb.onRender();
  }

  // -------------------------------------------------------------------------
  // HTML RENDERERS
  // -------------------------------------------------------------------------

  renderTopBarAccountHtml(): string {
    if (this.account && !this.profile.isGuest) {
      const admin = isAdminAccount(this.account, false);
      return `
        <button class="acct-pill logged-in ${admin ? 'is-admin' : ''}" data-social-act="goto-profile" title="View Operator Profile">
          <span class="presence-dot online"></span>
          <span>${renderStyledNameHtml(this.account.username, admin)}</span>
        </button>
      `;
    }
    return `
      <button class="acct-pill guest" data-social-act="open-auth" title="Sign in or register to save progress">
        <span class="guest-tag">GUEST</span>
        <span>Sign In</span>
      </button>
    `;
  }

  renderAuthModalHtml(): string {
    if (!this.authModalOpen) return '';
    const configured = isSupabaseConfigured();
    const isReg = this.authMode === 'register';

    return `
      <div class="auth-backdrop">
        <div class="auth-card">
          <div class="auth-header">
            <div>
              <div class="auth-title">OPERATOR ACCESS</div>
              <div class="auth-sub">Username + Password • Cloud Profile, Stats &amp; Friends</div>
            </div>
            <button class="mkt-btn" data-social-act="play-guest" title="Skip sign-in">✕</button>
          </div>

          <div class="mkt-subtabs">
            <button class="mkt-subtab ${!isReg ? 'active' : ''}" data-auth-tab="login">Log In</button>
            <button class="mkt-subtab ${isReg ? 'active' : ''}" data-auth-tab="register">Create Account</button>
          </div>

          ${
            !configured
              ? `<div class="auth-warn">
                  Supabase env keys (<code>VITE_SUPABASE_URL</code>, <code>VITE_SUPABASE_ANON_KEY</code>) are not set yet. You can play right now via <strong>Play as Guest</strong>.
                </div>`
              : ''
          }

          <form id="strekaAuthForm" class="auth-form">
            <div>
              <label class="field-label" for="authUser">Username</label>
              <input id="authUser" class="text-input" maxlength="16" autocomplete="username" value="${esc(this.authUsername)}" placeholder="e.g. Novak_99" ${this.authBusy ? 'disabled' : ''} />
            </div>
            <div>
              <label class="field-label" for="authPass">Password</label>
              <input id="authPass" type="password" class="text-input" maxlength="64" autocomplete="${isReg ? 'new-password' : 'current-password'}" value="${esc(this.authPassword)}" placeholder="Min. 6 characters" ${this.authBusy ? 'disabled' : ''} />
            </div>
            ${
              isReg
                ? `<div>
                    <label class="field-label" for="authConfirm">Confirm Password</label>
                    <input id="authConfirm" type="password" class="text-input" maxlength="64" autocomplete="new-password" value="${esc(this.authConfirm)}" placeholder="Repeat password" ${this.authBusy ? 'disabled' : ''} />
                  </div>`
                : ''
            }

            ${this.authError ? `<div class="auth-error">${esc(this.authError)}</div>` : ''}

            <button type="submit" class="play-btn auth-submit" ${this.authBusy || !configured ? 'disabled' : ''}>
              ${this.authBusy ? 'AUTHENTICATING...' : isReg ? 'REGISTER & DEPLOY' : 'LOG IN'}
            </button>
          </form>

          <div class="auth-divider"><span>OR</span></div>

          <button type="button" class="btn-secondary guest-btn" data-social-act="play-guest">
            Play as Guest <small>(Skips Saving Progress)</small>
          </button>
        </div>
      </div>
    `;
  }

  renderProfileTabHtml(): string {
    const p = this.profile;
    const s = p.data.stats;
    const xpPct = Math.min(100, Math.round((p.xp / Math.max(1, p.xpNeeded)) * 100));
    const kd = (s.kills / Math.max(1, s.deaths)).toFixed(2);
    const hsPct = s.kills > 0 ? `${((s.headshots / s.kills) * 100).toFixed(1)}%` : '0.0%';
    const favKit = getKit(s.favoriteKit || p.data.kit);
    const joined = formatJoinDate(this.account?.createdAt || p.data.createdAt);
    const played = formatTimePlayed(s.timePlayedSec);
    const achSummary = buildAchievementViewForSelf(p, 'all');

    const kitBreakdown = KITS.map((k) => {
      const count = s.kitUsage?.[k.id] ?? 0;
      const isFav = k.id === favKit.id;
      return `<div class="prof-kit-pill ${isFav ? 'fav' : ''}">
        <span>${k.name}</span>
        <b>${count}</b>
      </div>`;
    }).join('');

    return `
      <div class="profile-wrap">
        <div class="profile-hero">
          <div class="profile-avatar-box">
            <canvas id="skinPreview" width="112" height="156"></canvas>
          </div>
          <div class="profile-hero-main">
            <div class="profile-name-row">
              <div>
                <div class="profile-username">${esc(p.data.name)}</div>
                <div class="profile-meta">
                  ${
                    p.isGuest
                      ? `<span class="status-chip guest">GUEST • UNSAVED SESSION</span>`
                      : `<span class="status-chip verified">VERIFIED CLOUD ACCOUNT</span>`
                  }
                  <span>Joined <b>${esc(joined)}</b></span>
                  <span>Time Played <b>${esc(played)}</b></span>
                </div>
              </div>
              <div>
                ${
                  p.isGuest
                    ? `<button class="mkt-btn buy" data-social-act="open-auth">Sign In / Register</button>`
                    : `<button class="mkt-btn" data-social-act="logout" style="color:#f87171;">Log Out</button>`
                }
              </div>
            </div>

            <div class="profile-xp-card">
              <div class="profile-xp-head">
                <span class="profile-lv">LEVEL ${p.level}</span>
                <span class="profile-xp-nums">${p.xp} / ${p.xpNeeded} XP (${xpPct}%)</span>
              </div>
              <div class="xp-bar large"><i style="width:${xpPct}%"></i></div>
            </div>

            <div class="profile-kit-row">
              <span class="field-label" style="margin:0;">Kit Deployments:</span>
              <div class="prof-kit-list">${kitBreakdown}</div>
            </div>
          </div>
        </div>

        <div class="profile-ach-bar">
          <div class="profile-ach-summary">
            <span>🏆 Achievements: <b>${achSummary.unlockedCount} / ${achSummary.total}</b></span>
            <span class="pm-ach-trophy-count">🏆 ${achSummary.trophiesUnlocked}/${achSummary.trophiesTotal} Bunker Trophies</span>
          </div>
          <div class="profile-ach-actions">
            <button type="button" class="mkt-btn pm-gift-btn" data-social-act="open-self-achievements">🏆 View Achievements</button>
            <button type="button" class="mkt-btn pm-bunker-btn" data-social-act="open-self-profile">${p.isGuest ? '👤 Full Profile' : '🏰 Full Profile & My Bunker'}</button>
          </div>
        </div>

        <div class="profile-stats-grid">
          <div class="pstat-card">
            <span class="pstat-label">Kills</span>
            <span class="pstat-val">${s.kills}</span>
          </div>
          <div class="pstat-card">
            <span class="pstat-label">Deaths</span>
            <span class="pstat-val">${s.deaths}</span>
          </div>
          <div class="pstat-card highlight">
            <span class="pstat-label">K / D Ratio</span>
            <span class="pstat-val gold">${kd}</span>
          </div>
          <div class="pstat-card">
            <span class="pstat-label">Headshot %</span>
            <span class="pstat-val">${hsPct}</span>
          </div>
          <div class="pstat-card">
            <span class="pstat-label">Nukes Called</span>
            <span class="pstat-val red">${s.nukes}</span>
          </div>
          <div class="pstat-card highlight">
            <span class="pstat-label">Favorite Kit</span>
            <span class="pstat-val cyan">${esc(favKit.name)}</span>
          </div>
          <div class="pstat-card">
            <span class="pstat-label">Time Played</span>
            <span class="pstat-val">${esc(played)}</span>
          </div>
          <div class="pstat-card">
            <span class="pstat-label">Wins / Matches</span>
            <span class="pstat-val">${s.wins} / ${s.matches}</span>
          </div>
        </div>
      </div>
    `;
  }

  renderFriendsTabHtml(): string {
    if (this.profile.isGuest || !this.account) {
      return `
        <div class="crate-panel" style="justify-content:center;">
          <div style="font-family:var(--font-display);font-size:20px;font-weight:700;letter-spacing:0.1em;color:var(--gold);">
            FRIENDS &amp; PRIVATE COMMS LOCKED
          </div>
          <div style="font-size:13.5px;color:var(--muted);max-width:390px;">
            Log in or create a username + password account to add friends, see who is online in real time, and send 1-on-1 private messages.
          </div>
          <button class="play-btn" data-social-act="open-auth" style="padding:10px 26px;font-size:14px;">
            Sign In / Create Account
          </button>
        </div>
      `;
    }

    const incomingHtml =
      this.friends.incoming.length > 0
        ? `<div class="friends-sec">
            <div class="friends-sec-title">Incoming Requests (${this.friends.incoming.length})</div>
            ${this.friends.incoming
              .map(
                (req) => `<div class="friend-row">
                  <div class="friend-info">
                    <span class="chat-lv">[Lv.${req.level}]</span>
                    <span class="friend-name clickable-name" data-prof-uid="${esc(req.userId)}" data-prof-name="${esc(req.username)}" data-prof-lv="${req.level}" title="View Profile">${esc(req.username)}</span>
                  </div>
                  <div class="friend-actions">
                    <button class="mkt-btn buy" data-req-accept="${req.friendshipId}" data-req-uid="${req.userId}">Accept</button>
                    <button class="mkt-btn" data-req-decline="${req.friendshipId}" style="color:#f87171;">Decline</button>
                  </div>
                </div>`,
              )
              .join('')}
          </div>`
        : '';

    const outgoingHtml =
      this.friends.outgoing.length > 0
        ? `<div class="friends-sec">
            <div class="friends-sec-title">Sent Requests (${this.friends.outgoing.length})</div>
            ${this.friends.outgoing
              .map(
                (req) => `<div class="friend-row">
                  <div class="friend-info">
                    <span class="chat-lv">[Lv.${req.level}]</span>
                    <span class="friend-name clickable-name" data-prof-uid="${esc(req.userId)}" data-prof-name="${esc(req.username)}" data-prof-lv="${req.level}" title="View Profile">${esc(req.username)}</span>
                  </div>
                  <button class="mkt-btn" data-req-decline="${req.friendshipId}">Cancel</button>
                </div>`,
              )
              .join('')}
          </div>`
        : '';

    const searchHtml =
      this.searchResults.length > 0
        ? `<div class="friends-sec">
            <div class="friends-sec-title">Search Results</div>
            ${this.searchResults
              .map((u) => {
                let btn = `<button class="mkt-btn buy" data-friend-add="${u.userId}">+ Add</button>`;
                if (u.relation === 'friends') btn = `<span class="mode-tag" style="color:#4ade80;">FRIENDS</span>`;
                else if (u.relation === 'outgoing') btn = `<span class="mode-tag">PENDING</span>`;
                else if (u.relation === 'incoming' && u.friendshipId) {
                  btn = `<button class="mkt-btn buy" data-req-accept="${u.friendshipId}" data-req-uid="${u.userId}">Accept</button>`;
                }
                return `<div class="friend-row">
                  <div class="friend-info">
                    <span class="chat-lv">[Lv.${u.level}]</span>
                    <span class="friend-name clickable-name" data-prof-uid="${esc(u.userId)}" data-prof-name="${esc(u.username)}" data-prof-lv="${u.level}" title="View Profile">${esc(u.username)}</span>
                  </div>
                  ${btn}
                </div>`;
              })
              .join('')}
          </div>`
        : this.searchQuery.trim().length >= 2 && !this.searchBusy
          ? `<div class="mode-desc" style="padding:4px 2px;">No players matching "${esc(this.searchQuery.trim())}".</div>`
          : '';

    const friendsRows =
      this.friends.accepted.length > 0
        ? this.friends.accepted
            .map((f) => {
              const online = this.onlineUserIds.has(f.userId);
              const active = this.activeFriendId === f.userId;
              const unread = this.unreadCounts[f.userId] ?? 0;
              return `<div class="friend-row clickable ${active ? 'active' : ''}" data-select-friend="${f.userId}">
                <div class="friend-info">
                  <span class="presence-dot ${online ? 'online' : ''}" data-presence-uid="${f.userId}" title="${online ? 'Online' : 'Offline'}"></span>
                  <span class="chat-lv">[Lv.${f.level}]</span>
                  <span class="friend-name clickable-name" data-prof-uid="${esc(f.userId)}" data-prof-name="${esc(f.username)}" data-prof-lv="${f.level}" data-prof-status="${online ? 'ONLINE' : 'OFFLINE'}" title="View Profile">${esc(f.username)}</span>
                </div>
                <div class="friend-actions">
                  ${unread > 0 ? `<span class="unread-pill">${unread}</span>` : ''}
                  <button class="mkt-btn" data-friend-remove="${f.friendshipId}" data-friend-uid="${f.userId}" title="Remove friend" style="padding:2px 6px;color:#94a3b8;">✕</button>
                </div>
              </div>`;
            })
            .join('')
        : `<div class="mode-desc" style="padding:8px 2px;">No friends yet. Search a username above to send a request!</div>`;

    const activeFriend = this.friends.accepted.find((f) => f.userId === this.activeFriendId) ?? null;
    const activeOnline = activeFriend ? this.onlineUserIds.has(activeFriend.userId) : false;

    const dmPaneHtml = activeFriend
      ? `
        <div class="dm-head">
          <div class="friend-info">
            <span class="presence-dot ${activeOnline ? 'online' : ''}" data-presence-uid="${activeFriend.userId}"></span>
            <span class="clickable-name" data-prof-uid="${esc(activeFriend.userId)}" data-prof-name="${esc(activeFriend.username)}" data-prof-lv="${activeFriend.level}" data-prof-status="${activeOnline ? 'ONLINE' : 'OFFLINE'}" style="font-weight:700;font-size:14px;" title="View Profile">${esc(activeFriend.username)}</span>
            <span class="chat-lv">[Lv.${activeFriend.level}]</span>
          </div>
          <span class="mode-tag" style="color:${activeOnline ? '#4ade80' : '#94a3b8'}">${activeOnline ? 'ONLINE' : 'OFFLINE'}</span>
        </div>
        <div class="dm-messages">
          ${this.buildMessagesListHtml(activeFriend.userId)}
        </div>
        <form id="dmSendForm" class="dm-input-row">
          <input id="dmInput" class="text-input" maxlength="500" value="${esc(this.dmDraft)}" placeholder="Message ${esc(activeFriend.username)}..." autocomplete="off" ${this.dmBusy ? 'disabled' : ''} />
          <button type="submit" class="mkt-btn buy" style="padding:0 14px;" ${this.dmBusy ? 'disabled' : ''}>Send</button>
        </form>
      `
      : `
        <div class="dm-empty">
          <div style="font-family:var(--font-display);font-weight:700;letter-spacing:0.1em;color:var(--muted);">PRIVATE CHANNEL</div>
          <div style="font-size:12.5px;color:var(--muted);">Select an accepted friend on the left to start a 1-on-1 encrypted chat.</div>
        </div>
      `;

    return `
      <div class="friends-split">
        <div class="friends-left">
          <form id="friendSearchForm" class="room-row">
            <input id="friendSearchInput" class="text-input" maxlength="16" value="${esc(this.searchQuery)}" placeholder="Search username..." style="padding:6px 9px;font-size:13px;" />
            <button type="submit" class="mkt-btn" style="padding:0 10px;">${this.searchBusy ? '...' : 'Find'}</button>
          </form>
          ${this.socialNotice ? `<div class="social-notice">${esc(this.socialNotice)}</div>` : ''}
          <div class="friends-list-scroll">
            ${searchHtml}
            ${incomingHtml}
            ${outgoingHtml}
            <div class="friends-sec">
              <div class="friends-sec-title" style="display:flex;justify-content:space-between;align-items:center;">
                <span>Friends (${this.friends.accepted.length})</span>
                <button type="button" class="mkt-btn" data-social-act="refresh-friends" style="padding:1px 6px;font-size:10px;">Sync</button>
              </div>
              ${friendsRows}
            </div>
          </div>
        </div>
        <div class="friends-right">
          ${dmPaneHtml}
        </div>
      </div>
    `;
  }

  private buildMessagesListHtml(friendUserId: string): string {
    const msgs = this.threads.get(friendUserId) ?? [];
    if (msgs.length === 0) {
      return `<div class="mode-desc" style="margin:auto;text-align:center;">No messages yet. Say hello!</div>`;
    }
    const myId = this.account?.userId ?? '';
    return msgs
      .map((m) => {
        const mine = m.senderId === myId;
        return `<div class="dm-bubble-row ${mine ? 'mine' : 'theirs'}">
          <div class="dm-bubble">
            <div class="dm-body">${esc(m.body)}</div>
            <div class="dm-time">${esc(formatMsgTime(m.createdAt))}</div>
          </div>
        </div>`;
      })
      .join('');
  }

  // -------------------------------------------------------------------------
  // DOM EVENT BINDINGS
  // -------------------------------------------------------------------------

  bindEvents(root: HTMLElement, switchTab: (tab: 'profile' | 'friends') => void): void {
    this.activeRoot = root;

    root.querySelectorAll<HTMLElement>('[data-prof-name]').forEach((el) => {
      el.addEventListener('click', (e) => {
        e.stopPropagation();
        const name = el.dataset.profName || '';
        if (!name) return;
        this.cb.onOpenPlayerProfile?.({
          userId: el.dataset.profUid || undefined,
          name,
          level: el.dataset.profLv ? Number(el.dataset.profLv) : undefined,
          statusLabel: el.dataset.profStatus || undefined,
        });
      });
    });

    root.querySelectorAll<HTMLElement>('[data-social-act="open-auth"]').forEach((el) => {
      el.addEventListener('click', () => {
        this.cb.onUiSound();
        this.openAuthModal('login');
      });
    });

    root.querySelector('[data-social-act="goto-profile"]')?.addEventListener('click', () => {
      this.cb.onUiSound();
      switchTab('profile');
    });

    root.querySelectorAll<HTMLElement>('[data-social-act="play-guest"]').forEach((el) => {
      el.addEventListener('click', () => {
        this.cb.onUiSound();
        if (!this.account) {
          this.profile.enterGuestMode();
        }
        this.authModalOpen = false;
        this.authError = '';
        this.cb.onAccountChanged();
        this.cb.onRender();
      });
    });

    root.querySelector('[data-social-act="logout"]')?.addEventListener('click', async () => {
      this.cb.onUiSound();
      await flushCloudProfileSync(this.profile);
      await logoutAccount();
      this.unsubRealtime?.();
      this.unsubRealtime = null;
      this.net.clearSocialIdentity();
      this.account = null;
      this.friends = { accepted: [], incoming: [], outgoing: [] };
      this.threads.clear();
      this.unreadCounts = {};
      this.onlineUserIds.clear();
      this.activeFriendId = null;
      this.profile.enterGuestMode();
      this.authModalOpen = true;
      this.cb.onAccountChanged();
      this.cb.onRender();
    });

    root.querySelectorAll<HTMLElement>('[data-auth-tab]').forEach((el) => {
      el.addEventListener('click', () => {
        this.authMode = el.dataset.authTab as 'login' | 'register';
        this.authError = '';
        this.cb.onUiSound();
        this.cb.onRender();
      });
    });

    const authUser = root.querySelector<HTMLInputElement>('#authUser');
    authUser?.addEventListener('input', () => {
      this.authUsername = authUser.value;
    });
    const authPass = root.querySelector<HTMLInputElement>('#authPass');
    authPass?.addEventListener('input', () => {
      this.authPassword = authPass.value;
    });
    const authConfirm = root.querySelector<HTMLInputElement>('#authConfirm');
    authConfirm?.addEventListener('input', () => {
      this.authConfirm = authConfirm.value;
    });

    root.querySelector<HTMLFormElement>('#strekaAuthForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (this.authBusy) return;
      this.cb.onUiSound();
      this.authError = '';

      if (this.authMode === 'register' && this.authPassword !== this.authConfirm) {
        this.authError = 'Passwords do not match.';
        this.cb.onRender();
        return;
      }

      this.authBusy = true;
      this.cb.onRender();
      try {
        const acc =
          this.authMode === 'register'
            ? await registerWithUsername(this.authUsername, this.authPassword, this.profile)
            : await loginWithUsername(this.authUsername, this.authPassword, this.profile);
        await this.onAuthenticated(acc);
      } catch (err) {
        this.authError = err instanceof Error ? err.message : 'Authentication failed.';
      } finally {
        this.authBusy = false;
        this.cb.onRender();
      }
    });

    // Friends Search
    const searchInp = root.querySelector<HTMLInputElement>('#friendSearchInput');
    searchInp?.addEventListener('input', () => {
      this.searchQuery = searchInp.value;
      if (!this.searchQuery.trim()) {
        this.searchResults = [];
      }
    });

    root.querySelector<HTMLFormElement>('#friendSearchForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!this.account) return;
      this.cb.onUiSound();
      const q = this.searchQuery.trim();
      if (q.length < 2) {
        this.socialNotice = 'Enter at least 2 characters to search.';
        this.cb.onRender();
        return;
      }
      this.searchBusy = true;
      this.socialNotice = '';
      this.cb.onRender();
      try {
        this.searchResults = await searchPlayersByUsername(q, this.account.userId, this.friends);
      } finally {
        this.searchBusy = false;
        this.cb.onRender();
      }
    });

    root.querySelector('[data-social-act="open-self-achievements"]')?.addEventListener('click', () => {
      this.cb.onUiSound();
      this.cb.onOpenPlayerProfile?.({
        name: this.profile.data.name,
        userId: this.account?.userId,
        guestId: this.profile.isGuest ? this.profile.guestId : undefined,
        isGuest: this.profile.isGuest,
        isSelf: true,
        level: this.profile.level,
        initialTab: 'achievements',
      });
    });

    root.querySelector('[data-social-act="open-self-profile"]')?.addEventListener('click', () => {
      this.cb.onUiSound();
      this.cb.onOpenPlayerProfile?.({
        name: this.profile.data.name,
        userId: this.account?.userId,
        guestId: this.profile.isGuest ? this.profile.guestId : undefined,
        isGuest: this.profile.isGuest,
        isSelf: true,
        level: this.profile.level,
        initialTab: 'overview',
      });
    });

    root.querySelector('[data-social-act="refresh-friends"]')?.addEventListener('click', () => {
      this.cb.onUiSound();
      void this.refreshFriends();
    });

    root.querySelectorAll<HTMLElement>('[data-friend-add]').forEach((el) => {
      el.addEventListener('click', async () => {
        if (!this.account) return;
        const targetId = el.dataset.friendAdd!;
        this.cb.onUiSound();
        try {
          await sendFriendRequest(this.account.userId, targetId);
          this.net.sendFriendSignal(targetId, 'request');
          this.socialNotice = 'Friend request sent!';
          await this.refreshFriends();
          if (this.searchQuery.trim().length >= 2) {
            this.searchResults = await searchPlayersByUsername(this.searchQuery, this.account.userId, this.friends);
          }
        } catch (err) {
          this.socialNotice = err instanceof Error ? err.message : 'Could not send request.';
        }
        this.cb.onRender();
      });
    });

    root.querySelectorAll<HTMLElement>('[data-req-accept]').forEach((el) => {
      el.addEventListener('click', async () => {
        if (!this.account) return;
        const fid = el.dataset.reqAccept!;
        const requesterUid = el.dataset.reqUid;
        this.cb.onUiSound();
        try {
          await respondToFriendRequest(fid, true);
          if (requesterUid) this.net.sendFriendSignal(requesterUid, 'accepted');
          this.socialNotice = 'Friend request accepted!';
          await this.refreshFriends();
          if (requesterUid) await this.selectFriendThread(requesterUid, false);
          if (this.searchQuery.trim().length >= 2) {
            this.searchResults = await searchPlayersByUsername(this.searchQuery, this.account.userId, this.friends);
          }
        } catch (err) {
          this.socialNotice = err instanceof Error ? err.message : 'Failed to accept request.';
        }
        this.cb.onRender();
      });
    });

    root.querySelectorAll<HTMLElement>('[data-req-decline]').forEach((el) => {
      el.addEventListener('click', async () => {
        const fid = el.dataset.reqDecline!;
        this.cb.onUiSound();
        await respondToFriendRequest(fid, false);
        await this.refreshFriends();
      });
    });

    root.querySelectorAll<HTMLElement>('[data-friend-remove]').forEach((el) => {
      el.addEventListener('click', async (e) => {
        e.stopPropagation();
        const fid = el.dataset.friendRemove!;
        const uid = el.dataset.friendUid;
        this.cb.onUiSound();
        await removeFriendship(fid);
        if (uid) this.net.sendFriendSignal(uid, 'removed');
        if (this.activeFriendId === uid) this.activeFriendId = null;
        await this.refreshFriends();
      });
    });

    root.querySelectorAll<HTMLElement>('[data-select-friend]').forEach((el) => {
      el.addEventListener('click', () => {
        const uid = el.dataset.selectFriend!;
        this.cb.onUiSound();
        void this.selectFriendThread(uid, true);
      });
    });

    const dmInp = root.querySelector<HTMLInputElement>('#dmInput');
    dmInp?.addEventListener('input', () => {
      this.dmDraft = dmInp.value;
    });

    root.querySelector<HTMLFormElement>('#dmSendForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!this.account || !this.activeFriendId || this.dmBusy) return;
      const text = this.dmDraft.trim();
      if (!text) return;

      const friendId = this.activeFriendId;
      this.dmBusy = true;
      try {
        const msg = await sendDirectMessage(this.account.userId, friendId, text);
        this.dmDraft = '';
        const list = this.threads.get(friendId) ?? [];
        if (!list.some((m) => m.id === msg.id)) {
          list.push(msg);
          this.threads.set(friendId, list);
        }
        // Deliver immediately over Socket.io if friend is online
        this.net.relayDirectMessage(friendId, msg);
      } catch (err) {
        this.socialNotice = err instanceof Error ? err.message : 'Could not send message.';
      } finally {
        this.dmBusy = false;
        this.cb.onRender();
        const nextInput = this.activeRoot?.querySelector<HTMLInputElement>('#dmInput');
        nextInput?.focus();
        this.scrollThreadToBottom();
      }
    });
  }
}
