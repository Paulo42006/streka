import type { Profile } from '../data/storage';
import {
  claimInboxGift,
  computeTotalInboxUnread,
  countUnreadUpdates,
  fetchInbox,
  markUpdatesRead,
  respondInboxRequest,
  type DevUpdateTag,
  type InboxBundle,
} from '../services/inbox';
import { flushCloudProfileSync } from '../services/supabase';
import { strekasIconSvg } from './StrekasIcon';

export type InboxTab = 'gifts' | 'requests' | 'updates';

export interface InboxModalDeps {
  profile: Profile;
  getAccessToken: () => Promise<string>;
  onUiSound: () => void;
  onCoinSound: () => void;
  onUnreadChanged: (unreadCount: number) => void;
  onBalanceChanged: () => void;
  onGiftClaimed?: (amount: number) => void;
  onUpdatesRead?: () => void;
  onOpenChange?: (open: boolean) => void;
}

const TAG_META: Record<DevUpdateTag, { label: string; cls: string }> = {
  patch: { label: 'PATCH', cls: 'patch' },
  event: { label: 'EVENT', cls: 'event' },
  balance: { label: 'BALANCE', cls: 'balance' },
  feature: { label: 'FEATURE', cls: 'feature' },
  notice: { label: 'NOTICE', cls: 'notice' },
};

function esc(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function fmtRelTime(iso: string): string {
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return '';
  const sec = Math.max(0, Math.round((Date.now() - ts) / 1000));
  if (sec < 60) return 'Just now';
  if (sec < 3600) return `${Math.floor(sec / 60)}m ago`;
  if (sec < 48 * 3600) return `${Math.floor(sec / 3600)}h ago`;
  return new Date(ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

/**
 * Unified Social Inbox Modal:
 * - Gifts tab: claimable Strekas gifts + claimed history + daily sent quota
 * - Requests tab: friend / room / bunker requests with Accept / Decline
 * - Updates tab: public Dev Patch Notes & announcements readable by all players including guests
 */
export class InboxModal {
  private overlay: HTMLElement;
  private deps: InboxModalDeps;
  private backdrop: HTMLDivElement | null = null;
  private tab: InboxTab = 'gifts';
  private loading = false;
  private busyId = '';
  private notice = '';
  private noticeErr = false;
  private bundle: InboxBundle = {
    gifts: [],
    requests: [],
    updates: [],
    unreadCount: 0,
    dailyGiftSentToday: 0,
    dailyGiftLimit: 5000,
  };
  private keyHandler: ((e: KeyboardEvent) => void) | null = null;

  constructor(overlay: HTMLElement, deps: InboxModalDeps) {
    this.overlay = overlay;
    this.deps = deps;
  }

  get isOpen(): boolean {
    return this.backdrop !== null;
  }

  /** Quietly fetches inbox state & pushes total unread count to the Menu topbar badge. */
  async refreshUnreadCount(): Promise<number> {
    try {
      const token = !this.deps.profile.isGuest && this.deps.profile.userId ? await this.deps.getAccessToken() : '';
      this.bundle = await fetchInbox(token || undefined);
      const total = computeTotalInboxUnread(this.bundle);
      this.deps.onUnreadChanged(total);
      if (this.isOpen) this.render();
      return total;
    } catch {
      return computeTotalInboxUnread(this.bundle);
    }
  }

  open(initialTab?: InboxTab): void {
    this.deps.onUiSound();
    if (initialTab) {
      this.tab = initialTab;
    } else if (this.deps.profile.isGuest) {
      this.tab = 'updates';
    } else {
      const pendingGifts = this.bundle.gifts.filter((g) => g.status === 'pending').length;
      const pendingReqs = this.bundle.requests.filter((r) => r.status === 'pending').length;
      if (pendingGifts > 0) this.tab = 'gifts';
      else if (pendingReqs > 0) this.tab = 'requests';
      else if (countUnreadUpdates(this.bundle.updates) > 0) this.tab = 'updates';
    }

    this.notice = '';
    this.noticeErr = false;

    if (!this.backdrop) {
      this.backdrop = document.createElement('div');
      this.backdrop.className = 'inb-backdrop';
      this.backdrop.addEventListener('mousedown', (e) => {
        e.stopPropagation();
        if (e.target === this.backdrop) this.close();
      });
      this.backdrop.addEventListener('click', (e) => e.stopPropagation());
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
    void this.loadInbox();
  }

  close(): void {
    if (this.keyHandler) {
      window.removeEventListener('keydown', this.keyHandler, true);
      this.keyHandler = null;
    }
    if (this.backdrop) {
      this.backdrop.remove();
      this.backdrop = null;
      this.deps.onOpenChange?.(false);
    }
  }

  private async loadInbox(): Promise<void> {
    this.loading = true;
    if (this.isOpen) this.render();
    try {
      const token = !this.deps.profile.isGuest && this.deps.profile.userId ? await this.deps.getAccessToken() : '';
      this.bundle = await fetchInbox(token || undefined);
      if (this.tab === 'updates') {
        this.markUpdatesViewed();
      }
      this.deps.onUnreadChanged(computeTotalInboxUnread(this.bundle));
    } catch (err) {
      this.notice = err instanceof Error ? err.message : 'Unable to reach Streka inbox server.';
      this.noticeErr = true;
    } finally {
      this.loading = false;
      if (this.isOpen) this.render();
    }
  }

  private markUpdatesViewed(): void {
    if (this.bundle.updates.length > 0) {
      markUpdatesRead(this.bundle.updates);
      this.deps.onUpdatesRead?.();
      this.deps.onUnreadChanged(computeTotalInboxUnread(this.bundle));
    }
  }

  private render(): void {
    if (!this.backdrop) return;
    const isGuest = this.deps.profile.isGuest || !this.deps.profile.userId;
    const pendingGifts = this.bundle.gifts.filter((g) => g.status === 'pending');
    const pendingReqs = this.bundle.requests.filter((r) => r.status === 'pending');
    const unreadUpdates = countUnreadUpdates(this.bundle.updates);

    const bodyHtml =
      this.tab === 'gifts'
        ? this.renderGiftsTab(isGuest)
        : this.tab === 'requests'
          ? this.renderRequestsTab(isGuest)
          : this.renderUpdatesTab();

    this.backdrop.innerHTML = `
      <div class="inb-modal" role="dialog" aria-label="Unified Inbox">
        <div class="inb-head">
          <div>
            <div class="inb-kicker">STREKA COMMS CENTER</div>
            <div class="inb-title">✉ UNIFIED INBOX</div>
          </div>
          <div class="inb-head-actions">
            <button type="button" class="mkt-btn" data-inb-act="refresh" ${this.loading ? 'disabled' : ''}>${this.loading ? 'Syncing...' : '↻ Refresh'}</button>
            <button type="button" class="mkt-btn" data-inb-act="close" style="color:#f87171;">✕ Close</button>
          </div>
        </div>

        <div class="inb-tabs">
          <button type="button" class="inb-tab ${this.tab === 'gifts' ? 'active' : ''}" data-inb-tab="gifts">
            🎁 Gifts ${pendingGifts.length > 0 ? `<span class="inb-tab-pill gold">${pendingGifts.length}</span>` : ''}
          </button>
          <button type="button" class="inb-tab ${this.tab === 'requests' ? 'active' : ''}" data-inb-tab="requests">
            ⚑ Requests ${pendingReqs.length > 0 ? `<span class="inb-tab-pill red">${pendingReqs.length}</span>` : ''}
          </button>
          <button type="button" class="inb-tab ${this.tab === 'updates' ? 'active' : ''}" data-inb-tab="updates">
            📰 Updates ${unreadUpdates > 0 ? `<span class="inb-tab-pill cyan">${unreadUpdates}</span>` : ''}
          </button>
        </div>

        ${this.notice ? `<div class="inb-notice ${this.noticeErr ? 'err' : 'ok'}">${esc(this.notice)}</div>` : ''}

        <div class="inb-body">
          ${this.loading && this.bundle.updates.length === 0 && this.bundle.gifts.length === 0 ? `<div class="inb-empty">Loading inbox...</div>` : bodyHtml}
        </div>
      </div>
    `;

    this.bindEvents();
  }

  private renderGiftsTab(isGuest: boolean): string {
    if (isGuest) {
      return `
        <div class="inb-guest-card">
          <div class="inb-guest-icon">🎁</div>
          <div class="inb-guest-title">Sign In to Send &amp; Claim Strekas Gifts</div>
          <div class="inb-guest-desc">
            Create or sign into a Streka account to receive Strekas gifts from other players, claim them here, or send up to 5,000 Strekas/day from any player's Profile card.
          </div>
        </div>
      `;
    }

    const pending = this.bundle.gifts.filter((g) => g.status === 'pending');
    const claimed = this.bundle.gifts.filter((g) => g.status === 'claimed');
    const remaining = Math.max(0, this.bundle.dailyGiftLimit - this.bundle.dailyGiftSentToday);

    const quotaHtml = `
      <div class="inb-quota-bar">
        <span>Daily Gift Limit</span>
        <b>Sent ${this.bundle.dailyGiftSentToday.toLocaleString()} / ${this.bundle.dailyGiftLimit.toLocaleString()} Strekas</b>
        <span class="inb-quota-rem">(${remaining.toLocaleString()} left today)</span>
      </div>
    `;

    const pendingHtml =
      pending.length === 0
        ? `<div class="inb-empty">No unclaimed Strekas gifts right now.<br/><small>Tip: Open any player's Profile to send them a Strekas gift.</small></div>`
        : pending
            .map((g) => {
              const busy = this.busyId === g.id;
              return `
                <div class="inb-gift-card pending">
                  <div class="inb-gift-main">
                    <div class="inb-gift-top">
                      <span class="inb-gift-sender">From <b>${esc(g.senderName)}</b></span>
                      <span class="inb-time">${esc(fmtRelTime(g.createdAt))}</span>
                    </div>
                    <div class="inb-gift-amt">${strekasIconSvg(16)} <b>+${g.amount.toLocaleString()}</b> <span>STREKAS</span></div>
                    ${g.message ? `<div class="inb-gift-msg">"${esc(g.message)}"</div>` : ''}
                  </div>
                  <button type="button" class="play-btn inb-claim-btn" data-claim-gift="${esc(g.id)}" ${busy ? 'disabled' : ''}>
                    ${busy ? 'Claiming...' : 'Claim'}
                  </button>
                </div>
              `;
            })
            .join('');

    const claimedHtml =
      claimed.length === 0
        ? ''
        : `
          <div class="inb-section-lbl">CLAIMED HISTORY (${claimed.length})</div>
          <div class="inb-history-list">
            ${claimed
              .slice(0, 20)
              .map(
                (g) => `
                  <div class="inb-gift-card claimed">
                    <div class="inb-gift-main">
                      <div class="inb-gift-top">
                        <span class="inb-gift-sender">From <b>${esc(g.senderName)}</b></span>
                        <span class="inb-time">${esc(fmtRelTime(g.claimedAt || g.createdAt))}</span>
                      </div>
                      <div class="inb-gift-amt muted">${strekasIconSvg(13)} +${g.amount.toLocaleString()} Strekas ${g.message ? `• "${esc(g.message)}"` : ''}</div>
                    </div>
                    <span class="inb-claimed-pill">✓ CLAIMED</span>
                  </div>
                `,
              )
              .join('')}
          </div>
        `;

    return `
      ${quotaHtml}
      <div class="inb-section-lbl">CLAIMABLE GIFTS (${pending.length})</div>
      <div class="inb-list">${pendingHtml}</div>
      ${claimedHtml}
    `;
  }

  private renderRequestsTab(isGuest: boolean): string {
    if (isGuest) {
      return `
        <div class="inb-guest-card">
          <div class="inb-guest-icon">⚑</div>
          <div class="inb-guest-title">Account Required for Social Requests</div>
          <div class="inb-guest-desc">
            Sign into your Streka account to receive friend requests, room invites, and Bunker visit requests in one place.
          </div>
        </div>
      `;
    }

    const pending = this.bundle.requests.filter((r) => r.status === 'pending');
    const handled = this.bundle.requests.filter((r) => r.status !== 'pending');

    const kindLabel = (k: string) =>
      k === 'bunker' ? 'BUNKER' : k === 'room' ? 'ROOM INVITE' : 'FRIEND';

    const pendingHtml =
      pending.length === 0
        ? `<div class="inb-empty">No pending requests right now.<br/><small>Friend invites, room invites, and Bunker visit requests will appear here.</small></div>`
        : pending
            .map((r) => {
              const busy = this.busyId === r.id;
              const note =
                typeof r.payload?.message === 'string' && r.payload.message
                  ? r.payload.message
                  : r.kind === 'room' && typeof r.payload?.roomCode === 'string'
                    ? `Invited you to room ${r.payload.roomCode}`
                    : r.kind === 'bunker'
                      ? 'Requested to visit your Bunker'
                      : 'Sent you a social request';
              return `
                <div class="inb-req-card">
                  <div class="inb-req-main">
                    <div class="inb-gift-top">
                      <span class="inb-kind-pill ${esc(r.kind)}">${kindLabel(r.kind)}</span>
                      <b>${esc(r.senderName)}</b>
                      <span class="inb-time">${esc(fmtRelTime(r.createdAt))}</span>
                    </div>
                    <div class="inb-req-desc">${esc(note)}</div>
                  </div>
                  <div class="inb-req-actions">
                    <button type="button" class="mkt-btn buy" data-req-id="${esc(r.id)}" data-req-act="accept" ${busy ? 'disabled' : ''}>Accept</button>
                    <button type="button" class="mkt-btn pm-danger-btn" data-req-id="${esc(r.id)}" data-req-act="decline" ${busy ? 'disabled' : ''}>Decline</button>
                  </div>
                </div>
              `;
            })
            .join('');

    const handledHtml =
      handled.length === 0
        ? ''
        : `
          <div class="inb-section-lbl">RECENT ACTIVITY (${handled.length})</div>
          <div class="inb-history-list">
            ${handled
              .slice(0, 10)
              .map(
                (r) => `
                  <div class="inb-req-card handled">
                    <div class="inb-req-main">
                      <span class="inb-kind-pill ${esc(r.kind)}">${kindLabel(r.kind)}</span>
                      <b>${esc(r.senderName)}</b>
                      <span class="inb-time">${esc(fmtRelTime(r.respondedAt || r.createdAt))}</span>
                    </div>
                    <span class="inb-status-tag ${esc(r.status)}">${r.status.toUpperCase()}</span>
                  </div>
                `,
              )
              .join('')}
          </div>
        `;

    return `
      <div class="inb-section-lbl">INCOMING REQUESTS (${pending.length})</div>
      <div class="inb-list">${pendingHtml}</div>
      ${handledHtml}
    `;
  }

  private renderUpdatesTab(): string {
    if (this.bundle.updates.length === 0) {
      return `<div class="inb-empty">No developer updates published yet. Check back soon!</div>`;
    }

    return `
      <div class="inb-updates-list">
        ${this.bundle.updates
          .map((u) => {
            const tm = TAG_META[u.tag] ?? TAG_META.patch;
            const safeBody = esc(u.body).replace(/\n/g, '<br/>');
            return `
              <article class="inb-update-card">
                <div class="inb-update-head">
                  <span class="inb-update-tag ${tm.cls}">${tm.label}</span>
                  <h3 class="inb-update-title">${esc(u.title)}</h3>
                </div>
                <div class="inb-update-meta">
                  <span>By <b>${esc(u.author)}</b></span>
                  <span>•</span>
                  <span>${esc(fmtRelTime(u.createdAt))}</span>
                </div>
                <div class="inb-update-body">${safeBody}</div>
              </article>
            `;
          })
          .join('')}
      </div>
    `;
  }

  private bindEvents(): void {
    const b = this.backdrop;
    if (!b) return;

    b.querySelector('[data-inb-act="close"]')?.addEventListener('click', () => {
      this.deps.onUiSound();
      this.close();
    });

    b.querySelector('[data-inb-act="refresh"]')?.addEventListener('click', () => {
      this.deps.onUiSound();
      void this.loadInbox();
    });

    b.querySelectorAll<HTMLElement>('[data-inb-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const next = btn.dataset.inbTab as InboxTab;
        if (!next || next === this.tab) return;
        this.deps.onUiSound();
        this.tab = next;
        this.notice = '';
        if (next === 'updates') {
          this.markUpdatesViewed();
        }
        this.render();
      });
    });

    b.querySelectorAll<HTMLButtonElement>('[data-claim-gift]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const giftId = btn.dataset.claimGift;
        if (!giftId || this.busyId) return;
        this.deps.onUiSound();
        this.busyId = giftId;
        this.notice = '';
        this.noticeErr = false;
        this.render();
        try {
          const token = await this.deps.getAccessToken();
          const res = await claimInboxGift(token, giftId);
          // Update local gift record & balance immediately
          const idx = this.bundle.gifts.findIndex((g) => g.id === giftId);
          if (idx >= 0) this.bundle.gifts[idx] = res.gift;
          const prevCoins = Math.max(0, Math.round(Number(this.deps.profile.data.coins) || 0));
          const expectedMin = prevCoins + Math.max(0, Math.round(res.gift.amount));
          if (typeof res.newBalance === 'number' && Number.isFinite(res.newBalance) && res.newBalance >= res.gift.amount) {
            this.deps.profile.data.coins = Math.max(0, Math.round(res.newBalance));
          } else {
            this.deps.profile.data.coins = expectedMin;
          }
          this.deps.profile.save();
          void flushCloudProfileSync(this.deps.profile);
          this.deps.onCoinSound();
          this.deps.onBalanceChanged();
          this.deps.onGiftClaimed?.(res.gift.amount);
          this.deps.onUnreadChanged(computeTotalInboxUnread(this.bundle));
          this.notice = `Claimed +${res.gift.amount.toLocaleString()} Strekas from ${res.gift.senderName}!`;
          this.noticeErr = false;
        } catch (err) {
          this.notice = err instanceof Error ? err.message : 'Failed to claim gift.';
          this.noticeErr = true;
        } finally {
          this.busyId = '';
          if (this.isOpen) this.render();
        }
      });
    });

    b.querySelectorAll<HTMLButtonElement>('[data-req-id]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const reqId = btn.dataset.reqId;
        const act = btn.dataset.reqAct as 'accept' | 'decline';
        if (!reqId || (act !== 'accept' && act !== 'decline') || this.busyId) return;
        this.deps.onUiSound();
        this.busyId = reqId;
        this.notice = '';
        this.noticeErr = false;
        this.render();
        try {
          const token = await this.deps.getAccessToken();
          const updated = await respondInboxRequest(token, reqId, act);
          const idx = this.bundle.requests.findIndex((r) => r.id === reqId);
          if (idx >= 0) this.bundle.requests[idx] = updated;
          this.deps.onUnreadChanged(computeTotalInboxUnread(this.bundle));
          this.notice = act === 'accept' ? 'Request accepted.' : 'Request declined.';
          this.noticeErr = false;
        } catch (err) {
          this.notice = err instanceof Error ? err.message : 'Failed to respond to request.';
          this.noticeErr = true;
        } finally {
          this.busyId = '';
          if (this.isOpen) this.render();
        }
      });
    });
  }
}
