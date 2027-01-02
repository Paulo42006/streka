import { KITS } from '../data/kits';
import { RARITY_META, SKIN_ITEMS, type SkinCategory } from '../data/skins';
import type { Profile } from '../data/storage';
import type { NetworkClient } from '../network/NetworkClient';
import {
  adminGiveCurrency,
  adminListPlayers,
  adminSetBan,
  adminSetKits,
  adminSetSkins,
  adminUpdateStats,
  fetchAdminAnalytics,
  fetchAdminTelemetry,
  fetchLiveServerStats,
  isAdminAccount,
  renderStyledNameHtml,
  type AdminPlayerRecord,
  type AdminTelemetrySummary,
  type AnalyticsSummary,
  type LiveServerStats,
} from '../services/admin';
import {
  fetchUpdates,
  publishAdminUpdate,
  type DevUpdate,
  type DevUpdateTag,
} from '../services/inbox';
import type { AccountSummary } from '../services/supabase';
import type { ProfileTarget } from './ProfileModal';
import { strekasIconSvg } from './StrekasIcon';

type DevTab = 'analytics' | 'rooms' | 'players' | 'updates';

export interface AdminPanelCallbacks {
  getAccount: () => AccountSummary | null;
  getFreshAccessToken: () => Promise<string>;
  rehydrateSelf: () => Promise<void>;
  onUiSound: () => void;
  onOpenChange: (open: boolean) => void;
  onLocalMatchCmd: (cmd: 'nuke' | 'end_round') => void;
  onOpenPlayerProfile?: (target: ProfileTarget) => void;
}

function esc(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function fmtDur(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  const rem = s % 60;
  if (m < 60) return rem > 0 ? `${m}m ${rem}s` : `${m}m`;
  const h = Math.floor(m / 60);
  return `${h}h ${m % 60}m`;
}

function fmtAgo(iso: string | null): string {
  if (!iso) return '—';
  const ms = Date.now() - Date.parse(iso);
  if (Number.isNaN(ms)) return '—';
  const sec = Math.max(0, Math.round(ms / 1000));
  if (sec < 5) return 'Just now';
  if (sec < 60) return `${sec}s ago`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 48) return `${hr}h ago`;
  return `${Math.floor(hr / 24)}d ago`;
}

function fmtExactTime(iso: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function fmtConnectedFor(iso: string): string {
  const ms = Date.now() - Date.parse(iso);
  if (Number.isNaN(ms) || ms < 0) return '0s';
  return fmtDur(Math.round(ms / 1000));
}

function countryCodeToFlag(cc?: string): string {
  if (!cc || !/^[A-Za-z]{2}$/.test(cc)) return '';
  const up = cc.toUpperCase();
  return String.fromCodePoint(0x1f1e6 + up.charCodeAt(0) - 65, 0x1f1e6 + up.charCodeAt(1) - 65);
}

function fmtGeoLocation(c: { city?: string; country?: string; countryCode?: string }): { short: string; full: string } {
  const flag = countryCodeToFlag(c.countryCode);
  const cc = c.countryCode ? c.countryCode.toUpperCase() : '';
  const city = (c.city || '').trim();
  const country = (c.country || '').trim();
  if (city && country) {
    return {
      short: `${flag ? `${flag} ` : ''}${city}, ${country}`,
      full: `${city}, ${country}${cc ? ` (${cc})` : ''}`,
    };
  }
  if (city && cc) {
    return {
      short: `${flag ? `${flag} ` : ''}${city}, ${cc}`,
      full: `${city} (${cc})`,
    };
  }
  if (country) {
    return {
      short: `${flag ? `${flag} ` : ''}${country}`,
      full: `${country}${cc ? ` (${cc})` : ''}`,
    };
  }
  if (cc) {
    return {
      short: `${flag ? `${flag} ` : ''}${cc}`,
      full: cc,
    };
  }
  if (city) {
    return { short: city, full: city };
  }
  return { short: 'Unknown', full: 'Unknown location' };
}

/**
 * In-game Developer & "God Mode" Admin Panel (`DEV` topbar button + `F9`).
 * Shown only when authenticated as `Paulo42006`; every operation is independently
 * verified by Supabase RLS / `SECURITY DEFINER` RPCs and Render JWT middleware.
 */
export class AdminPanel {
  private overlay: HTMLElement;
  private profile: Profile;
  private net: NetworkClient;
  private cb: AdminPanelCallbacks;

  private root: HTMLDivElement | null = null;
  private tab: DevTab = 'analytics';
  private busy = false;
  private statusMsg = '';
  private statusErr = false;

  private liveStats: LiveServerStats | null = null;
  private analytics: AnalyticsSummary | null = null;
  private telemetry: AdminTelemetrySummary | null = null;
  private telemetryFilter: 'all' | 'guests' | 'accounts' = 'all';
  private players: AdminPlayerRecord[] = [];
  private playerSearch = '';
  private announceTarget = 'ALL';
  private announceDraft = '';
  private roomChatDraft: Record<string, string> = {};
  private moveDestDraft: Record<string, string> = {};
  private banReasonDraft: Record<string, string> = {};
  private publishedUpdates: DevUpdate[] = [];
  private updTitleDraft = '';
  private updTagDraft: DevUpdateTag = 'patch';
  private updBodyDraft = '';
  private manageModal: {
    mode: 'skins' | 'kits';
    userId: string;
    username: string;
    selected: Set<string>;
  } | null = null;

  constructor(overlay: HTMLElement, profile: Profile, net: NetworkClient, cb: AdminPanelCallbacks) {
    this.overlay = overlay;
    this.profile = profile;
    this.net = net;
    this.cb = cb;
  }

  get isOpen(): boolean {
    return this.root !== null;
  }

  isAuthorized(): boolean {
    return isAdminAccount(this.cb.getAccount(), this.profile.isGuest);
  }

  toggle(): void {
    if (this.isOpen) this.close();
    else this.open();
  }

  open(tab?: DevTab): void {
    if (!this.isAuthorized()) return;
    if (tab) this.tab = tab;
    if (!this.root) {
      this.root = document.createElement('div');
      this.root.className = 'dev-backdrop';
      this.overlay.appendChild(this.root);
      this.cb.onOpenChange(true);
    }
    this.statusMsg = '';
    this.statusErr = false;
    this.render();
    void this.refreshActiveTab();
  }

  close(): void {
    if (!this.root) return;
    this.root.remove();
    this.root = null;
    this.cb.onOpenChange(false);
  }

  private setNotice(msg: string, isError = false): void {
    this.statusMsg = msg;
    this.statusErr = isError;
    this.render();
  }

  private async refreshActiveTab(): Promise<void> {
    if (!this.isAuthorized()) {
      this.close();
      return;
    }
    this.busy = true;
    this.render();
    try {
      const token = await this.cb.getFreshAccessToken();
      if (this.tab === 'analytics') {
        const [analyticsRes, liveRes, telemetryRes] = await Promise.allSettled([
          fetchAdminAnalytics(),
          token ? fetchLiveServerStats(token) : Promise.reject(new Error('Missing JWT')),
          token ? fetchAdminTelemetry(token) : Promise.reject(new Error('Missing JWT')),
        ]);
        if (analyticsRes.status === 'fulfilled') {
          this.analytics = analyticsRes.value;
        }
        if (liveRes.status === 'fulfilled') {
          this.liveStats = liveRes.value;
        }
        if (telemetryRes.status === 'fulfilled') {
          this.telemetry = telemetryRes.value;
        }
        if (analyticsRes.status === 'rejected' && telemetryRes.status === 'rejected') {
          this.statusErr = true;
          this.statusMsg = `Analytics query failed: ${analyticsRes.reason instanceof Error ? analyticsRes.reason.message : String(analyticsRes.reason)}`;
        }
      } else if (this.tab === 'rooms') {
        if (!token) throw new Error('Missing Supabase access token.');
        this.liveStats = await fetchLiveServerStats(token);
      } else if (this.tab === 'updates') {
        this.publishedUpdates = await fetchUpdates();
      } else {
        const [playersRes, liveRes, telemetryRes] = await Promise.allSettled([
          adminListPlayers(this.playerSearch),
          token ? fetchLiveServerStats(token) : Promise.reject(new Error('Missing JWT')),
          token ? fetchAdminTelemetry(token) : Promise.reject(new Error('Missing JWT')),
        ]);
        if (playersRes.status === 'fulfilled') {
          this.players = playersRes.value;
        } else {
          throw playersRes.reason;
        }
        if (liveRes.status === 'fulfilled') {
          this.liveStats = liveRes.value;
        }
        if (telemetryRes.status === 'fulfilled') {
          this.telemetry = telemetryRes.value;
        }
      }
    } catch (err) {
      this.statusErr = true;
      this.statusMsg = err instanceof Error ? err.message : 'Request failed.';
    } finally {
      this.busy = false;
      if (this.isOpen) this.render();
    }
  }

  private render(): void {
    if (!this.root) return;
    if (!this.isAuthorized()) {
      this.close();
      return;
    }

    const prevScroll = this.root.querySelector<HTMLElement>('.dev-body')?.scrollTop ?? 0;

    const bodyHtml =
      this.tab === 'analytics'
        ? this.renderAnalyticsHtml()
        : this.tab === 'rooms'
          ? this.renderRoomsHtml()
          : this.tab === 'updates'
            ? this.renderUpdatesHtml()
            : this.renderPlayersHtml();

    const transportTag = this.net.inRoom ? ` • ${this.net.transportMode.toUpperCase()}` : '';
    const myRoomTag = this.net.room ? `IN ROOM ${esc(this.net.room.code)}${transportTag}` : 'OFFLINE / SOLO';

    this.root.innerHTML = `
      <div class="dev-modal" role="dialog" aria-label="Developer & God Mode Admin Panel">
        <div class="dev-head">
          <div class="dev-head-left">
            <span class="dev-chip">GOD MODE</span>
            <div>
              <div class="dev-title">STREKA DEVELOPER CONSOLE</div>
              <div class="dev-sub">Authenticated: ${renderStyledNameHtml('Paulo42006', true)} • ${myRoomTag} • <kbd>F9</kbd> Toggle</div>
            </div>
          </div>
          <div class="dev-head-actions">
            <button type="button" class="mkt-btn" data-dev-act="refresh" ${this.busy ? 'disabled' : ''}>${this.busy ? 'Syncing...' : '↻ Refresh'}</button>
            <button type="button" class="mkt-btn" data-dev-act="close" style="color:#f87171;">✕ Close</button>
          </div>
        </div>

        <div class="dev-tabs">
          <button type="button" class="dev-tab ${this.tab === 'analytics' ? 'active' : ''}" data-dev-tab="analytics">Analytics</button>
          <button type="button" class="dev-tab ${this.tab === 'rooms' ? 'active' : ''}" data-dev-tab="rooms">Live Rooms${this.liveStats ? ` <span class="dev-count">${this.liveStats.onlineNonAdmin ?? this.liveStats.onlinePlayers} online • ${this.liveStats.activeRooms} rm</span>` : ''}</button>
          <button type="button" class="dev-tab ${this.tab === 'players' ? 'active' : ''}" data-dev-tab="players">Players${this.players.length ? ` <span class="dev-count">${this.players.length}</span>` : ''}</button>
          <button type="button" class="dev-tab ${this.tab === 'updates' ? 'active' : ''}" data-dev-tab="updates">Updates${this.publishedUpdates.length ? ` <span class="dev-count">${this.publishedUpdates.length}</span>` : ''}</button>
        </div>

        ${
          this.statusMsg
            ? `<div class="dev-notice ${this.statusErr ? 'err' : 'ok'}">${esc(this.statusMsg)}</div>`
            : ''
        }

        <div class="dev-body">${bodyHtml}</div>
      </div>
      ${this.renderManageModalHtml()}
    `;

    const bodyEl = this.root.querySelector<HTMLElement>('.dev-body');
    if (bodyEl && prevScroll > 0) bodyEl.scrollTop = prevScroll;

    this.bindEvents();
  }

  private renderAnalyticsHtml(): string {
    const a = this.analytics;
    const live = this.liveStats;
    const tel = this.telemetry;
    const nonAdmin = live ? (live.onlineNonAdmin ?? live.onlinePlayers) : null;
    const onlineNow = nonAdmin !== null ? String(nonAdmin) : tel ? String(tel.onlineCount) : '—';
    const onlineSub = live
      ? `Excl. Admin • ${live.onlinePlayers} Total Socket${live.onlinePlayers === 1 ? '' : 's'}`
      : 'Render Socket.io';
    const activeRooms = live ? String(live.activeRooms) : '—';
    const sessionsToday = a ? String(a.sessionsToday) : '—';
    const guestSplit = a
      ? `${a.guestCount}G / ${a.accountCount}A`
      : tel
        ? `${tel.guestCount}G / ${tel.accountCount}A`
        : '—';
    const sourceSplit = a
      ? `itch ${a.itchCount} • web ${a.webCount} (last ${a.totalSampled})`
      : tel
        ? `${tel.totalCount} tracked (server telemetry)`
        : 'Run migration_admin_panel.sql';
    const avgPlay = a ? fmtDur(a.avgPlaytimeSec) : '—';

    const rankBlock = (title: string, list: { key: string; count: number }[]) => {
      const top = list[0]?.count ?? 1;
      const items =
        list.length === 0
          ? `<div class="dev-empty-sm">No sessions recorded yet</div>`
          : list
              .map((it) => {
                const pct = Math.max(8, Math.round((it.count / top) * 100));
                return `<div class="dev-bar-row">
                  <div class="dev-bar-meta"><span>${esc(it.key.toUpperCase())}</span><b>${it.count}</b></div>
                  <div class="dev-bar-track"><i style="width:${pct}%"></i></div>
                </div>`;
              })
              .join('');
      return `<div class="dev-card">
        <div class="dev-card-title">${title}</div>
        ${items}
      </div>`;
    };

    const liveClients = live?.connectedClients ?? [];
    const telPlayers = tel?.players ?? [];
    const findNetRecord = (uid: string | null, callsign: string) => {
      const lower = callsign.trim().toLowerCase();
      const liveHit = liveClients.find(
        (c) => (uid && c.userId && c.userId === uid) || (lower && c.callsign.trim().toLowerCase() === lower),
      );
      if (liveHit && (liveHit.ip || liveHit.country || liveHit.city)) {
        return {
          ip: liveHit.ip || '',
          city: liveHit.city || '',
          country: liveHit.country || '',
          countryCode: liveHit.countryCode || '',
          guestId: liveHit.guestId || null,
          lastSeen: null as string | null,
        };
      }
      const telHit = telPlayers.find(
        (p) => (uid && p.userId && p.userId === uid) || (lower && p.displayName.trim().toLowerCase() === lower),
      );
      if (telHit) {
        return {
          ip: telHit.ip || '',
          city: telHit.city || '',
          country: telHit.country || '',
          countryCode: telHit.countryCode || '',
          guestId: telHit.guestId || null,
          lastSeen: telHit.lastSeen || null,
        };
      }
      return null;
    };

    const filteredTel = telPlayers.filter((p) => {
      if (this.telemetryFilter === 'guests') return p.isGuest;
      if (this.telemetryFilter === 'accounts') return !p.isGuest;
      return true;
    });

    const telemetryRowsHtml =
      filteredTel.length === 0
        ? `<tr><td colspan="6" class="dev-empty-cell">${
            tel
              ? 'No matching players captured yet.'
              : 'Waiting for streka-server telemetry...'
          }</td></tr>`
        : filteredTel
            .slice(0, 80)
            .map((p) => {
              const loc = fmtGeoLocation(p);
              const locShort = p.ip || loc.short !== 'Unknown' ? loc.short : '—';
              const statusLabel = p.online
                ? p.status === 'IN_ROOM'
                  ? 'IN ROOM'
                  : 'ONLINE'
                : p.isGuest
                  ? 'GUEST'
                  : 'OFFLINE';
              const idHint = p.isGuest ? p.guestId || p.id : p.userId || p.id;
              return `<tr class="${p.isAdmin ? 'dev-row-admin' : ''}">
                <td>
                  <b class="clickable-name" data-dev-prof-name="${esc(p.displayName)}" data-dev-prof-uid="${esc(p.userId ?? '')}" data-dev-prof-gid="${esc(p.guestId ?? '')}" data-dev-prof-guest="${p.isGuest ? '1' : '0'}" data-dev-prof-admin="${p.isAdmin ? '1' : '0'}" data-dev-prof-status="${esc(statusLabel)}" title="View Profile (${esc(idHint)})">${p.isAdmin ? renderStyledNameHtml(p.displayName, true) : esc(p.displayName)}</b>
                  ${p.online ? '<span class="dev-tag live">LIVE</span>' : ''}
                </td>
                <td><span class="dev-tag ${p.isGuest ? 'guest' : 'acct'}">${p.isGuest ? 'GUEST' : 'ACCOUNT'}</span></td>
                <td><span class="dev-tag ${p.source === 'itch' ? 'gold' : ''}">${esc(p.source.toUpperCase())}</span></td>
                <td class="dev-loc-cell" title="${esc(loc.full)}">${esc(locShort)}</td>
                <td class="mono dev-ip-cell" title="${esc(p.ip || '—')}">${esc(p.ip || '—')}</td>
                <td class="mono" title="${esc(fmtExactTime(p.lastSeen))}">${p.online ? '<span style="color:#4ade80;">Online</span> • ' : ''}${esc(fmtAgo(p.lastSeen))}</td>
              </tr>`;
            })
            .join('');

    const rowsHtml =
      !a || a.recentSessions.length === 0
        ? `<tr><td colspan="8" class="dev-empty-cell">No non-admin sessions logged yet (Paulo42006 is excluded from tracking).</td></tr>`
        : a.recentSessions
            .map((r) => {
              const netHit = findNetRecord(r.userId, r.callsign);
              const ip = netHit?.ip || r.ip || '';
              const loc = fmtGeoLocation({
                city: netHit?.city || r.city,
                country: netHit?.country || r.country,
                countryCode: netHit?.countryCode || r.countryCode,
              });
              const locShort = ip || loc.short !== 'Unknown' ? loc.short : '—';
              const bestLastSeen = netHit?.lastSeen && netHit.lastSeen > r.lastSeenAt ? netHit.lastSeen : r.lastSeenAt;
              return `<tr>
                <td><b class="clickable-name" data-dev-prof-name="${esc(r.callsign)}" data-dev-prof-uid="${esc(r.userId ?? '')}" data-dev-prof-gid="${esc(netHit?.guestId ?? '')}" data-dev-prof-guest="${r.isGuest ? '1' : '0'}" data-dev-prof-status="${r.isGuest ? 'GUEST' : ''}" title="View Profile">${esc(r.callsign)}</b></td>
                <td><span class="dev-tag ${r.isGuest ? 'guest' : 'acct'}">${r.isGuest ? 'GUEST' : 'ACCOUNT'}</span></td>
                <td><span class="dev-tag">${r.source.toUpperCase()}</span></td>
                <td class="dev-loc-cell" title="${esc(loc.full)}">${esc(locShort)}</td>
                <td class="mono dev-ip-cell" title="${esc(ip || '—')}">${esc(ip || '—')}</td>
                <td class="mono">${esc((r.mode || '—').toUpperCase())} • ${esc(r.map || '—')} • ${esc(r.kit || '—')}</td>
                <td class="mono">${fmtDur(r.durationSeconds)}</td>
                <td class="mono" title="${esc(fmtExactTime(bestLastSeen))}">${esc(fmtAgo(bestLastSeen))}</td>
              </tr>`;
            })
            .join('');

    return `
      <div class="dev-kpi-grid">
        <div class="dev-kpi"><div class="dev-kpi-lbl">Online Now</div><div class="dev-kpi-val green">${onlineNow}</div><div class="dev-kpi-sub">${esc(onlineSub)}</div></div>
        <div class="dev-kpi"><div class="dev-kpi-lbl">Active Rooms</div><div class="dev-kpi-val gold">${activeRooms}</div><div class="dev-kpi-sub">Private &amp; Live</div></div>
        <div class="dev-kpi"><div class="dev-kpi-lbl">Sessions Today</div><div class="dev-kpi-val">${sessionsToday}</div><div class="dev-kpi-sub">Local Midnight+</div></div>
        <div class="dev-kpi"><div class="dev-kpi-lbl">Guests vs Accounts</div><div class="dev-kpi-val cyan">${guestSplit}</div><div class="dev-kpi-sub">${esc(sourceSplit)}</div></div>
        <div class="dev-kpi"><div class="dev-kpi-lbl">Avg Playtime</div><div class="dev-kpi-val">${avgPlay}</div><div class="dev-kpi-sub">Per Session</div></div>
      </div>

      <div class="dev-rank-grid">
        ${rankBlock('Top Maps', a?.topMaps ?? [])}
        ${rankBlock('Top Modes', a?.topModes ?? [])}
        ${rankBlock('Top Kits', a?.topKits ?? [])}
      </div>

      <div class="dev-section-head dev-row-between" style="margin-top:6px;">
        <span>Player Network Telemetry — Accounts &amp; Guests (${filteredTel.length})</span>
        <div class="dev-btn-group">
          <button type="button" class="dev-act-btn ${this.telemetryFilter === 'all' ? 'primary' : ''}" data-tel-filter="all">All (${tel?.totalCount ?? 0})</button>
          <button type="button" class="dev-act-btn ${this.telemetryFilter === 'guests' ? 'primary' : ''}" data-tel-filter="guests">Guests (${tel?.guestCount ?? 0})</button>
          <button type="button" class="dev-act-btn ${this.telemetryFilter === 'accounts' ? 'primary' : ''}" data-tel-filter="accounts">Accounts (${tel?.accountCount ?? 0})</button>
        </div>
      </div>
      <div class="dev-table-wrap" style="margin-bottom:14px;">
        <table class="dev-table compact">
          <thead>
            <tr>
              <th>Player</th>
              <th>Type</th>
              <th>Source</th>
              <th>Location</th>
              <th>IP</th>
              <th>Last Seen</th>
            </tr>
          </thead>
          <tbody>${telemetryRowsHtml}</tbody>
        </table>
      </div>

      <div class="dev-section-head">Recent Player Sessions (Last 30)</div>
      <div class="dev-table-wrap">
        <table class="dev-table">
          <thead>
            <tr>
              <th>Callsign</th>
              <th>Type</th>
              <th>Source</th>
              <th>Location</th>
              <th>IP</th>
              <th>Mode / Map / Kit</th>
              <th>Playtime</th>
              <th>Last Seen</th>
            </tr>
          </thead>
          <tbody>${rowsHtml}</tbody>
        </table>
      </div>
    `;
  }

  private renderRoomsHtml(): string {
    const live = this.liveStats;
    const rooms = live?.rooms ?? [];
    const mySid = this.net.socketId;
    const myRoomCode = this.net.room?.code ?? '';

    const roomOptions = [
      `<option value="ALL" ${this.announceTarget === 'ALL' ? 'selected' : ''}>ALL SERVERS / ROOMS</option>`,
      ...rooms.map(
        (r) =>
          `<option value="${esc(r.code)}" ${this.announceTarget === r.code ? 'selected' : ''}>ROOM ${esc(r.code)} (${r.players.length})</option>`,
      ),
    ].join('');

    const localArenaControls = !this.net.inRoom
      ? `<div class="dev-card dev-row-between" style="margin-bottom:10px;">
          <div>
            <div class="dev-card-title" style="margin-bottom:2px;">Local / Offline Match Controls</div>
            <div class="dev-sub">Trigger instant God-Mode actions in your current local match</div>
          </div>
          <div class="dev-btn-group">
            <button type="button" class="dev-act-btn warn" data-dev-local="nuke">☢ Trigger Nuke</button>
            <button type="button" class="dev-act-btn" data-dev-local="end_round">⏹ End Round</button>
          </div>
        </div>`
      : '';

    const roomsHtml =
      rooms.length === 0
        ? `<div class="dev-empty">No active multiplayer rooms on <code>streka-server</code> right now.${
            live ? ` (${live.onlinePlayers} socket(s) online)` : ' Ensure ADMIN_USER_ID, SUPABASE_URL, and SUPABASE_ANON_KEY are set on Render.'
          }</div>`
        : rooms
            .map((rm) => {
              const isMine = rm.code === myRoomCode;
              const destChoices = rooms
                .filter((x) => x.code !== rm.code)
                .map(
                  (x) =>
                    `<option value="${esc(x.code)}" ${this.moveDestDraft[rm.code] === x.code ? 'selected' : ''}>${esc(x.code)}</option>`,
                )
                .join('');

              const pRows = rm.players
                .map((pl) => {
                  const isSelf = pl.socketId === mySid;
                  const plLoc = fmtGeoLocation(pl);
                  const plIp = pl.ip || '—';
                  return `<tr class="${pl.isAdmin ? 'dev-row-admin' : ''}">
                    <td>
                      <span class="clickable-name" data-dev-prof-name="${esc(pl.callsign)}" data-dev-prof-uid="${esc(pl.userId ?? '')}" data-dev-prof-gid="${esc(pl.guestId ?? '')}" data-dev-prof-guest="${pl.isGuest ? '1' : '0'}" data-dev-prof-lv="${pl.level}" data-dev-prof-admin="${pl.isAdmin ? '1' : '0'}" data-dev-prof-status="${rm.inMatch ? `IN MATCH • ${rm.mode.toUpperCase()}` : 'IN ROOM'}" title="View Profile">${pl.isAdmin ? renderStyledNameHtml(pl.callsign, true) : `<b>${esc(pl.callsign)}</b>`}</span>
                      <span class="chat-lv">Lv.${pl.level}</span>
                      ${pl.isHost ? '<span class="dev-tag gold">HOST</span>' : ''}
                      ${pl.ghost ? '<span class="dev-tag purple">GHOST</span>' : pl.spectator ? '<span class="dev-tag">SPEC</span>' : ''}
                      ${isSelf ? '<span class="dev-tag acct">YOU</span>' : ''}
                    </td>
                    <td><span class="dev-tag ${pl.isGuest ? 'guest' : 'acct'}">${pl.isGuest ? 'GUEST' : 'ACCT'}</span></td>
                    <td class="dev-loc-cell" title="${esc(plLoc.full)}">${esc(plLoc.short)}</td>
                    <td class="mono dev-ip-cell" title="${esc(plIp)}">${esc(plIp)}</td>
                    <td class="mono">${esc(pl.kit.toUpperCase())}</td>
                    <td class="mono">${pl.hp !== null ? `${pl.hp} HP` : '—'}</td>
                    <td class="mono">${pl.kills}</td>
                    <td class="mono">${pl.ping ? `${pl.ping}ms` : '—'}</td>
                    <td class="dev-actions-cell">
                      ${
                        isSelf
                          ? '<span class="dev-muted">—</span>'
                          : `<button type="button" class="dev-act-btn" data-pull-sid="${esc(pl.socketId)}" ${!myRoomCode || isMine ? 'disabled title="Join/create another room first"' : ''}>Pull to Me</button>
                             ${
                               destChoices
                                 ? `<select class="dev-select-sm" data-move-sel="${esc(pl.socketId)}">${destChoices}</select>
                                    <button type="button" class="dev-act-btn" data-move-sid="${esc(pl.socketId)}">Move</button>`
                                 : ''
                             }
                             <button type="button" class="dev-act-btn danger" data-kick-sid="${esc(pl.socketId)}" data-kick-name="${esc(pl.callsign)}">Kick</button>`
                      }
                    </td>
                  </tr>`;
                })
                .join('');

              const chatLog = rm.chatLog ?? [];
              const chatLines =
                chatLog.length === 0
                  ? `<div class="dev-muted" style="font-size:11px;">No messages in this room yet.</div>`
                  : chatLog
                      .slice(-8)
                      .map((m) =>
                        m.system
                          ? `<div class="dev-rchat-line sys">${esc(m.text)}</div>`
                          : `<div class="dev-rchat-line"><span class="chat-lv">[Lv.${m.level}]</span> <span class="clickable-name" data-dev-prof-name="${esc(m.author)}" data-dev-prof-lv="${m.level}" data-dev-prof-admin="${m.isAdmin ? '1' : '0'}" title="View Profile">${
                              m.isAdmin ? renderStyledNameHtml(m.author, true) : `<b>${esc(m.author)}</b>`
                            }</span>: ${esc(m.text)}</div>`,
                      )
                      .join('');

              return `<div class="dev-room-card ${isMine ? 'mine' : ''} ${rm.isHiddenSolo ? 'solo' : ''}">
                <div class="dev-room-head">
                  <div>
                    <span class="dev-room-code">${esc(rm.code)}</span>
                    ${rm.isHiddenSolo ? '<span class="dev-tag purple">SOLO / BOT MATCH</span>' : ''}
                    <span class="dev-tag ${rm.inMatch ? 'live' : ''}">${rm.inMatch ? 'LIVE MATCH' : 'WAITING ROOM'}</span>
                    <span class="dev-room-meta">${esc(rm.mode.toUpperCase())} • ${esc(rm.map.toUpperCase())} • ${rm.duration}s • ${rm.players.filter((x) => !x.ghost).length} human(s)${rm.fillBots ? ' + bots' : ''}</span>
                  </div>
                  <div class="dev-btn-group">
                    ${
                      isMine
                        ? `<span class="dev-tag acct">CURRENT ROOM</span>`
                        : `<button type="button" class="dev-act-btn primary" data-join-room="${esc(rm.code)}">Join</button>
                           <button type="button" class="dev-act-btn purple" data-ghost-room="${esc(rm.code)}" title="Spectate silently (invisible to players &amp; chat)">👁 Ghost</button>`
                    }
                    <button type="button" class="dev-act-btn warn" data-nuke-room="${esc(rm.code)}" ${rm.inMatch ? '' : 'disabled'}>☢ Nuke</button>
                    <button type="button" class="dev-act-btn" data-end-room="${esc(rm.code)}" ${rm.inMatch ? '' : 'disabled'}>⏹ End Round</button>
                  </div>
                </div>
                <table class="dev-table compact">
                  <thead>
                    <tr>
                      <th>Player</th>
                      <th>Auth</th>
                      <th>Location</th>
                      <th>IP</th>
                      <th>Kit</th>
                      <th>HP</th>
                      <th>Kills</th>
                      <th>Ping</th>
                      <th style="text-align:right;">Controls</th>
                    </tr>
                  </thead>
                  <tbody>${pRows}</tbody>
                </table>
                <div class="dev-rchat-box">
                  <div class="dev-rchat-feed">${chatLines}</div>
                  <form class="dev-rchat-form" data-rchat-form="${esc(rm.code)}">
                    <input type="text" class="dev-rchat-inp" maxlength="120" data-rchat-inp="${esc(rm.code)}" value="${esc(this.roomChatDraft[rm.code] ?? '')}" placeholder="Send remote message to room ${esc(rm.code)}..." />
                    <button type="submit" class="dev-act-btn purple">Send</button>
                  </form>
                </div>
              </div>`;
            })
            .join('');

    const clients = live?.connectedClients ?? [];
    const totalConns = live?.onlinePlayers ?? clients.length;
    const nonAdminConns = live?.onlineNonAdmin ?? clients.filter((c) => !c.isAdmin).length;

    const connectedRowsHtml =
      clients.length === 0
        ? `<tr><td colspan="9" class="dev-empty-cell">${
            live
              ? 'No active Socket.io connections.'
              : 'Waiting for streka-server... Ensure ADMIN_USER_ID, SUPABASE_URL, and SUPABASE_ANON_KEY are set on Render.'
          }</td></tr>`
        : clients
            .map((c) => {
              const isSelf = c.socketId === mySid;
              const canJoin = c.status === 'IN_ROOM' && Boolean(c.roomCode) && c.roomCode !== myRoomCode;
              const canPull = !isSelf && Boolean(myRoomCode) && c.roomCode !== myRoomCode;
              const loc = fmtGeoLocation(c);
              const ipDisplay = c.ip || '—';
              const statusBadge =
                c.status === 'IN_ROOM' && c.roomCode
                  ? c.isHiddenSolo
                    ? `<span class="dev-tag purple">SOLO / BOT: ${esc(c.roomCode)}</span>`
                    : `<span class="dev-tag live">IN ROOM: ${esc(c.roomCode)}</span>`
                  : `<span class="dev-tag">LOBBY</span>`;

              return `<tr class="${c.isAdmin ? 'dev-row-admin' : ''}">
                <td>
                  <span class="clickable-name" data-dev-prof-name="${esc(c.callsign)}" data-dev-prof-uid="${esc(c.userId ?? '')}" data-dev-prof-gid="${esc(c.guestId ?? '')}" data-dev-prof-guest="${c.isGuest ? '1' : '0'}" data-dev-prof-admin="${c.isAdmin ? '1' : '0'}" data-dev-prof-status="${c.status === 'IN_ROOM' ? 'IN ROOM' : 'ONLINE'}" title="View Profile">${c.isAdmin ? renderStyledNameHtml(c.callsign, true) : `<b>${esc(c.callsign)}</b>`}</span>
                  ${isSelf ? '<span class="dev-tag acct">YOU</span>' : ''}
                </td>
                <td><span class="dev-tag ${c.isGuest ? 'guest' : 'acct'}">${c.isGuest ? 'GUEST' : 'ACCOUNT'}</span></td>
                <td>${statusBadge}</td>
                <td><span class="dev-tag ${c.source === 'itch' ? 'gold' : ''}">${esc(c.source)}</span></td>
                <td class="dev-loc-cell" title="${esc(loc.full)}">${esc(loc.short)}</td>
                <td class="mono dev-ip-cell" title="${esc(ipDisplay)}">${esc(ipDisplay)}</td>
                <td class="mono">${c.ping > 0 ? `${c.ping}ms` : '—'}</td>
                <td class="mono">${fmtConnectedFor(c.connectedAt)}</td>
                <td class="dev-actions-cell">
                  ${
                    isSelf
                      ? '<span class="dev-muted">Active Admin Tab</span>'
                      : `${
                          c.status === 'IN_ROOM' && c.roomCode
                            ? `<button type="button" class="dev-act-btn primary" data-join-room="${esc(c.roomCode)}" ${canJoin ? '' : 'disabled'}>Join</button>
                               <button type="button" class="dev-act-btn purple" data-ghost-room="${esc(c.roomCode)}" ${canJoin ? '' : 'disabled'}>Ghost</button>`
                            : ''
                        }
                        <button type="button" class="dev-act-btn" data-pull-sid="${esc(c.socketId)}" ${canPull ? '' : `disabled title="${myRoomCode ? 'Already in your room' : 'Create or join a room first'}"`}>Pull to Me</button>
                        <button type="button" class="dev-act-btn danger" data-kick-sid="${esc(c.socketId)}" data-kick-name="${esc(c.callsign)}">Kick</button>`
                  }
                </td>
              </tr>`;
            })
            .join('');

    const connectedNowHtml = `
      <div class="dev-section-head dev-row-between">
        <span>Connected Now — <b style="color:#4ade80">${nonAdminConns}</b> Player${nonAdminConns === 1 ? '' : 's'} <span class="dev-muted">(${totalConns} total incl. Admin)</span></span>
        <span class="dev-muted">${live ? `${live.activeRooms} Active Room${live.activeRooms === 1 ? '' : 's'}` : ''}</span>
      </div>
      <div class="dev-table-wrap" style="margin-bottom:14px;">
        <table class="dev-table compact">
          <thead>
            <tr>
              <th>Callsign</th>
              <th>Type</th>
              <th>Status</th>
              <th>Source</th>
              <th>Location</th>
              <th>IP</th>
              <th>Ping</th>
              <th>Connected</th>
              <th style="text-align:right;">Quick Actions</th>
            </tr>
          </thead>
          <tbody>${connectedRowsHtml}</tbody>
        </table>
      </div>
    `;

    return `
      <form class="dev-announce-bar" id="devAnnounceForm">
        <select id="devAnnounceTarget" class="dev-select">${roomOptions}</select>
        <input id="devAnnounceInput" class="text-input" maxlength="160" value="${esc(this.announceDraft)}" placeholder="Broadcast highlighted admin banner to ALL or a room..." />
        <button type="submit" class="dev-act-btn gold" ${this.busy ? 'disabled' : ''}>⚡ Broadcast</button>
      </form>
      ${localArenaControls}
      ${connectedNowHtml}
      <div class="dev-section-head">Active Rooms (${rooms.length})</div>
      ${roomsHtml}
    `;
  }

  private renderPlayersHtml(): string {
    const totalSkins = SKIN_ITEMS.length;
    const totalKits = KITS.length;
    const liveClients = this.liveStats?.connectedClients ?? [];
    const telPlayers = this.telemetry?.players ?? [];

    const listHtml =
      this.players.length === 0
        ? `<div class="dev-empty">No matching accounts found.</div>`
        : this.players
            .map((u) => {
              const reasonVal = this.banReasonDraft[u.userId] ?? u.banReason ?? '';
              const liveMatch = liveClients.find((c) => c.userId === u.userId);
              const telMatch = telPlayers.find((t) => t.userId === u.userId);
              const ip = liveMatch?.ip || telMatch?.ip || u.ip || '';
              const loc = fmtGeoLocation({
                city: liveMatch?.city || telMatch?.city || u.city,
                country: liveMatch?.country || telMatch?.country || u.country,
                countryCode: liveMatch?.countryCode || telMatch?.countryCode || u.countryCode,
              });
              const seenIso = telMatch?.lastSeen && (!u.lastSeen || telMatch.lastSeen > u.lastSeen) ? telMatch.lastSeen : u.lastSeen;
              const netDisplay =
                ip || loc.short !== 'Unknown'
                  ? `<span class="dev-player-net" title="${esc(`${loc.full}${ip ? ` • ${ip}` : ''}`)}">${esc(loc.short)}${ip ? ` • <span class="mono">${esc(ip)}</span>` : ''}</span>`
                  : `<span class="dev-player-net muted">Location/IP: —</span>`;
              return `<div class="dev-player-card ${u.banned ? 'banned' : ''}" data-uid="${esc(u.userId)}">
                <div class="dev-player-top">
                  <div>
                    <span class="dev-player-name clickable-name" data-dev-prof-name="${esc(u.username)}" data-dev-prof-uid="${esc(u.userId)}" data-dev-prof-lv="${u.level}" title="View Profile">${esc(u.username)}</span>
                    <span class="dev-tag acct">Lv. ${u.level} (${u.xp} XP)</span>
                    ${liveMatch ? '<span class="dev-tag live">ONLINE</span>' : ''}
                    ${u.banned ? `<span class="dev-tag danger">BANNED${u.banReason ? `: ${esc(u.banReason)}` : ''}</span>` : ''}
                    <span class="dev-room-meta" title="${esc(fmtExactTime(seenIso))}">Kills ${u.kills} • Wins ${u.wins} • Skins ${u.unlockedSkins.length}/${totalSkins} • Kits ${u.unlockedKits.length}/${totalKits} • Seen ${fmtAgo(seenIso)}</span>
                    ${netDisplay}
                  </div>
                  <div class="dev-streka-readout">${strekasIconSvg(15)} <b>${u.strekas.toLocaleString()}</b></div>
                </div>

                <div class="dev-player-controls">
                  <div class="dev-btn-group">
                    <button type="button" class="dev-act-btn gold" data-grant-uid="${esc(u.userId)}" data-grant-amt="1000">+1k</button>
                    <button type="button" class="dev-act-btn gold" data-grant-uid="${esc(u.userId)}" data-grant-amt="10000">+10k</button>
                    <button type="button" class="dev-act-btn gold" data-grant-uid="${esc(u.userId)}" data-grant-amt="100000">+100k Strekas</button>
                    <button type="button" class="dev-act-btn primary" data-mgr-skins="${esc(u.userId)}">Manage Skins (${u.unlockedSkins.length}/${totalSkins})</button>
                    <button type="button" class="dev-act-btn purple" data-mgr-kits="${esc(u.userId)}">Manage Kits (${u.unlockedKits.length}/${totalKits})</button>
                  </div>

                  <div class="dev-stat-edit" data-stat-box="${esc(u.userId)}">
                    <label>Lv <input type="number" min="1" max="999" data-f="level" value="${u.level}" /></label>
                    <label>XP <input type="number" min="0" max="9999999" data-f="xp" value="${u.xp}" /></label>
                    <label>Kills <input type="number" min="0" max="9999999" data-f="kills" value="${u.kills}" /></label>
                    <label>Wins <input type="number" min="0" max="9999999" data-f="wins" value="${u.wins}" /></label>
                    <button type="button" class="dev-act-btn" data-save-stats="${esc(u.userId)}">Save Stats</button>
                  </div>

                  <div class="dev-ban-row">
                    <input type="text" class="dev-ban-input" maxlength="120" placeholder="Ban reason (optional)" data-ban-reason="${esc(u.userId)}" value="${esc(reasonVal)}" />
                    ${
                      u.banned
                        ? `<button type="button" class="dev-act-btn primary" data-ban-uid="${esc(u.userId)}" data-ban-set="0">Unban</button>`
                        : `<button type="button" class="dev-act-btn danger" data-ban-uid="${esc(u.userId)}" data-ban-set="1">Ban Account</button>`
                    }
                  </div>
                </div>
              </div>`;
            })
            .join('');

    return `
      <form class="dev-announce-bar" id="devPlayerSearchForm">
        <input id="devPlayerSearchInput" class="text-input" maxlength="24" value="${esc(this.playerSearch)}" placeholder="Search account by callsign (leave blank to list recent accounts)..." />
        <button type="submit" class="dev-act-btn primary" ${this.busy ? 'disabled' : ''}>Search</button>
        <button type="button" class="dev-act-btn" data-dev-act="clear-search" ${this.busy ? 'disabled' : ''}>All</button>
      </form>
      <div class="dev-players-list">${listHtml}</div>
    `;
  }

  private renderUpdatesHtml(): string {
    const tags: { value: DevUpdateTag; label: string }[] = [
      { value: 'patch', label: 'Patch Notes' },
      { value: 'feature', label: 'New Feature' },
      { value: 'balance', label: 'Balance' },
      { value: 'event', label: 'Event' },
      { value: 'notice', label: 'Notice' },
    ];
    const tagOpts = tags
      .map((t) => `<option value="${t.value}" ${this.updTagDraft === t.value ? 'selected' : ''}>${t.label}</option>`)
      .join('');

    const recentHtml =
      this.publishedUpdates.length === 0
        ? `<div class="dev-empty">No published updates loaded yet.</div>`
        : this.publishedUpdates
            .map((u) => {
              const bodySafe = esc(u.body).replace(/\n/g, '<br/>');
              return `<div class="inb-update-card">
                <div class="inb-update-head">
                  <span class="inb-update-tag ${esc(u.tag)}">${esc(u.tag.toUpperCase())}</span>
                  <span class="inb-update-title">${esc(u.title)}</span>
                  <span class="inb-time">${esc(fmtAgo(u.createdAt))}</span>
                </div>
                <div class="inb-update-meta">By <b>${esc(u.author)}</b> • ${esc(fmtExactTime(u.createdAt))}</div>
                <div class="inb-update-body">${bodySafe}</div>
              </div>`;
            })
            .join('');

    return `
      <div class="dev-section-head">Publish Dev Update / Patch Notes (Broadcasts to All Players &amp; Guests)</div>
      <form class="dev-upd-form" id="devPublishUpdateForm">
        <div class="dev-upd-row">
          <input id="devUpdTitle" class="text-input" maxlength="80" value="${esc(this.updTitleDraft)}" placeholder="Update title (2–80 characters)..." style="flex:1;" />
          <select id="devUpdTag" class="dev-select">${tagOpts}</select>
        </div>
        <textarea id="devUpdBody" class="dev-upd-textarea" maxlength="1500" placeholder="Write patch notes, balance changes, or community announcements (4–1,500 chars)...">${esc(this.updBodyDraft)}</textarea>
        <div class="dev-row-between">
          <span class="dev-muted" style="font-size:11.5px;">Visible in Unified Inbox → Updates for everyone including Guests. Protected by fail-closed Admin JWT.</span>
          <button type="submit" class="dev-act-btn gold" ${this.busy ? 'disabled' : ''}>📰 Publish Update</button>
        </div>
      </form>

      <div class="dev-section-head">Recent Published Updates (${this.publishedUpdates.length})</div>
      <div class="inb-updates-list">${recentHtml}</div>
    `;
  }

  private bindEvents(): void {
    const r = this.root;
    if (!r) return;

    r.addEventListener('mousedown', (e) => {
      if (e.target === r) {
        this.cb.onUiSound();
        this.close();
      }
    });

    r.querySelectorAll<HTMLElement>('[data-tel-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const next = btn.dataset.telFilter as 'all' | 'guests' | 'accounts';
        if (!next || next === this.telemetryFilter) return;
        this.cb.onUiSound();
        this.telemetryFilter = next;
        this.render();
      });
    });

    r.querySelectorAll<HTMLElement>('[data-dev-prof-name]').forEach((el) => {
      el.addEventListener('click', (e) => {
        e.stopPropagation();
        const name = el.dataset.devProfName || '';
        if (!name) return;
        this.cb.onOpenPlayerProfile?.({
          name,
          userId: el.dataset.devProfUid || undefined,
          guestId: el.dataset.devProfGid || undefined,
          isGuest: el.dataset.devProfGuest === '1' ? true : undefined,
          level: el.dataset.devProfLv ? Number(el.dataset.devProfLv) : undefined,
          isAdmin: el.dataset.devProfAdmin === '1',
          statusLabel: el.dataset.devProfStatus || undefined,
        });
      });
    });

    r.querySelector('[data-dev-act="close"]')?.addEventListener('click', () => {
      this.cb.onUiSound();
      this.close();
    });

    r.querySelector('[data-dev-act="refresh"]')?.addEventListener('click', () => {
      this.cb.onUiSound();
      void this.refreshActiveTab();
    });

    r.querySelectorAll<HTMLElement>('[data-dev-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const next = btn.dataset.devTab as DevTab;
        if (!next || next === this.tab) return;
        this.cb.onUiSound();
        this.tab = next;
        this.statusMsg = '';
        this.render();
        void this.refreshActiveTab();
      });
    });

    // --- Live Rooms handlers ---
    const annSel = r.querySelector<HTMLSelectElement>('#devAnnounceTarget');
    annSel?.addEventListener('change', () => {
      this.announceTarget = annSel.value;
    });
    const annInp = r.querySelector<HTMLInputElement>('#devAnnounceInput');
    annInp?.addEventListener('input', () => {
      this.announceDraft = annInp.value;
    });
    r.querySelector<HTMLFormElement>('#devAnnounceForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const msg = this.announceDraft.trim();
      if (!msg) return;
      this.cb.onUiSound();
      await this.runAction(async (token) => {
        await this.net.adminAnnounce(token, this.announceTarget, msg);
        this.announceDraft = '';
        return `Broadcast sent to ${this.announceTarget}.`;
      });
    });

    r.querySelectorAll<HTMLElement>('[data-dev-local]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const cmd = btn.dataset.devLocal as 'nuke' | 'end_round';
        this.cb.onUiSound();
        this.cb.onLocalMatchCmd(cmd);
        this.close();
      });
    });

    r.querySelectorAll<HTMLElement>('[data-join-room]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const roomCode = btn.dataset.joinRoom!;
        this.cb.onUiSound();
        await this.runAction(async (token) => {
          await this.net.adminJoinRoom(token, {
            roomCode,
            spectate: false,
            name: this.profile.data.name || 'Paulo42006',
            level: this.profile.level,
            kit: this.profile.data.kit,
            skin: { ...this.profile.data.equipped },
          });
          this.close();
          return `Joined room ${roomCode}.`;
        });
      });
    });

    r.querySelectorAll<HTMLElement>('[data-ghost-room]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const roomCode = btn.dataset.ghostRoom!;
        this.cb.onUiSound();
        await this.runAction(async (token) => {
          await this.net.adminJoinRoom(token, {
            roomCode,
            spectate: true,
            ghost: true,
            name: this.profile.data.name || 'Paulo42006',
            level: this.profile.level,
            kit: this.profile.data.kit,
            skin: { ...this.profile.data.equipped },
          });
          this.close();
          return `Ghost spectating room ${roomCode}.`;
        });
      });
    });

    r.querySelectorAll<HTMLInputElement>('[data-rchat-inp]').forEach((inp) => {
      inp.addEventListener('input', () => {
        this.roomChatDraft[inp.dataset.rchatInp!] = inp.value;
      });
    });
    r.querySelectorAll<HTMLFormElement>('[data-rchat-form]').forEach((form) => {
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const code = form.dataset.rchatForm!;
        const text = (this.roomChatDraft[code] ?? '').trim();
        if (!text) return;
        this.cb.onUiSound();
        await this.runAction(async (token) => {
          const log = await this.net.adminRoomChat(token, code, text, this.profile.level);
          this.roomChatDraft[code] = '';
          const rm = this.liveStats?.rooms.find((x) => x.code === code);
          if (rm) rm.chatLog = log;
          return `Sent message to room ${code}.`;
        });
      });
    });

    r.querySelectorAll<HTMLElement>('[data-nuke-room]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const code = btn.dataset.nukeRoom!;
        this.cb.onUiSound();
        await this.runAction(async (token) => {
          await this.net.adminTriggerNuke(token, code);
          return `☢ Nuke triggered in room ${code}!`;
        });
      });
    });

    r.querySelectorAll<HTMLElement>('[data-end-room]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const code = btn.dataset.endRoom!;
        this.cb.onUiSound();
        await this.runAction(async (token) => {
          await this.net.adminForceEndRound(token, code);
          return `Forced round end in room ${code}.`;
        });
      });
    });

    r.querySelectorAll<HTMLElement>('[data-pull-sid]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const sid = btn.dataset.pullSid!;
        this.cb.onUiSound();
        await this.runAction(async (token) => {
          await this.net.adminMovePlayer(token, sid, 'ME');
          this.liveStats = await fetchLiveServerStats(token);
          return 'Pulled player into your room.';
        });
      });
    });

    r.querySelectorAll<HTMLElement>('[data-move-sid]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const sid = btn.dataset.moveSid!;
        const sel = r.querySelector<HTMLSelectElement>(`[data-move-sel="${CSS.escape(sid)}"]`);
        const dest = sel?.value?.trim();
        if (!dest) return;
        this.cb.onUiSound();
        await this.runAction(async (token) => {
          await this.net.adminMovePlayer(token, sid, dest);
          this.liveStats = await fetchLiveServerStats(token);
          return `Moved player to room ${dest}.`;
        });
      });
    });

    r.querySelectorAll<HTMLElement>('[data-kick-sid]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const sid = btn.dataset.kickSid!;
        const name = btn.dataset.kickName || 'player';
        this.cb.onUiSound();
        await this.runAction(async (token) => {
          await this.net.adminKickPlayer(token, { targetSocketId: sid }, 'Kicked by admin.');
          this.liveStats = await fetchLiveServerStats(token);
          return `Kicked ${name}.`;
        });
      });
    });

    // --- Dev Updates Publisher handlers ---
    const updTitleInp = r.querySelector<HTMLInputElement>('#devUpdTitle');
    updTitleInp?.addEventListener('input', () => {
      this.updTitleDraft = updTitleInp.value;
    });
    const updTagSel = r.querySelector<HTMLSelectElement>('#devUpdTag');
    updTagSel?.addEventListener('change', () => {
      this.updTagDraft = updTagSel.value as DevUpdateTag;
    });
    const updBodyTa = r.querySelector<HTMLTextAreaElement>('#devUpdBody');
    updBodyTa?.addEventListener('input', () => {
      this.updBodyDraft = updBodyTa.value;
    });
    r.querySelector<HTMLFormElement>('#devPublishUpdateForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const title = this.updTitleDraft.trim();
      const body = this.updBodyDraft.trim();
      if (title.length < 2) {
        this.setNotice('Update title must be at least 2 characters.', true);
        return;
      }
      if (body.length < 4) {
        this.setNotice('Update body must be at least 4 characters.', true);
        return;
      }
      this.cb.onUiSound();
      await this.runAction(async (token) => {
        const created = await publishAdminUpdate(token, {
          title,
          body,
          tag: this.updTagDraft,
        });
        this.updTitleDraft = '';
        this.updBodyDraft = '';
        this.publishedUpdates = [created, ...this.publishedUpdates.filter((u) => u.id !== created.id)];
        return `Published "${created.title}" to Unified Inbox → Updates.`;
      });
    });

    // --- Players handlers ---
    const searchInp = r.querySelector<HTMLInputElement>('#devPlayerSearchInput');
    searchInp?.addEventListener('input', () => {
      this.playerSearch = searchInp.value;
    });
    r.querySelector<HTMLFormElement>('#devPlayerSearchForm')?.addEventListener('submit', (e) => {
      e.preventDefault();
      this.cb.onUiSound();
      void this.refreshActiveTab();
    });
    r.querySelector('[data-dev-act="clear-search"]')?.addEventListener('click', () => {
      this.playerSearch = '';
      this.cb.onUiSound();
      void this.refreshActiveTab();
    });

    r.querySelectorAll<HTMLElement>('[data-grant-uid]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const uid = btn.dataset.grantUid!;
        const amt = Number(btn.dataset.grantAmt || 0);
        this.cb.onUiSound();
        await this.runPlayerMutation(uid, async (token) => {
          const nextBal = await adminGiveCurrency(uid, amt);
          await this.net.adminRefreshUser(token, uid);
          return `Granted +${amt.toLocaleString()} Strekas (new balance: ${nextBal.toLocaleString()}).`;
        });
      });
    });

    r.querySelectorAll<HTMLElement>('[data-mgr-skins]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const uid = btn.dataset.mgrSkins!;
        const pl = this.players.find((x) => x.userId === uid);
        if (!pl) return;
        this.cb.onUiSound();
        this.manageModal = {
          mode: 'skins',
          userId: pl.userId,
          username: pl.username,
          selected: new Set(pl.unlockedSkins),
        };
        this.render();
      });
    });

    r.querySelectorAll<HTMLElement>('[data-mgr-kits]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const uid = btn.dataset.mgrKits!;
        const pl = this.players.find((x) => x.userId === uid);
        if (!pl) return;
        this.cb.onUiSound();
        this.manageModal = {
          mode: 'kits',
          userId: pl.userId,
          username: pl.username,
          selected: new Set(pl.unlockedKits),
        };
        this.render();
      });
    });

    // Granular Skins / Kits Manager Modal handlers
    r.querySelector('[data-mgr-act="close"]')?.addEventListener('click', () => {
      this.manageModal = null;
      this.cb.onUiSound();
      this.render();
    });
    r.querySelector('.dev-mgr-backdrop')?.addEventListener('mousedown', (e) => {
      if (e.target === e.currentTarget) {
        this.manageModal = null;
        this.render();
      }
    });
    r.querySelector('[data-mgr-act="all"]')?.addEventListener('click', () => {
      if (!this.manageModal) return;
      this.cb.onUiSound();
      const ids = this.manageModal.mode === 'skins' ? SKIN_ITEMS.map((s) => s.id) : KITS.map((k) => k.id);
      this.manageModal.selected = new Set(ids);
      this.render();
    });
    r.querySelector('[data-mgr-act="none"]')?.addEventListener('click', () => {
      if (!this.manageModal) return;
      this.cb.onUiSound();
      this.manageModal.selected = new Set();
      this.render();
    });
    r.querySelectorAll<HTMLElement>('[data-mgr-toggle]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (!this.manageModal) return;
        const id = btn.dataset.mgrToggle!;
        if (this.manageModal.selected.has(id)) this.manageModal.selected.delete(id);
        else this.manageModal.selected.add(id);
        this.cb.onUiSound();
        this.render();
      });
    });
    r.querySelector('[data-mgr-act="save"]')?.addEventListener('click', async () => {
      const m = this.manageModal;
      if (!m) return;
      this.cb.onUiSound();
      const ids = [...m.selected];
      const uid = m.userId;
      const mode = m.mode;
      this.manageModal = null;
      await this.runPlayerMutation(uid, async (token) => {
        if (mode === 'skins') {
          const saved = await adminSetSkins(uid, ids);
          await this.net.adminRefreshUser(token, uid);
          return `Saved ${saved.length}/${SKIN_ITEMS.length} skins for ${m.username}.`;
        } else {
          const saved = await adminSetKits(uid, ids);
          await this.net.adminRefreshUser(token, uid);
          return `Saved ${saved.length}/${KITS.length} kits for ${m.username}.`;
        }
      });
    });

    r.querySelectorAll<HTMLElement>('[data-save-stats]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const uid = btn.dataset.saveStats!;
        const box = r.querySelector<HTMLElement>(`[data-stat-box="${CSS.escape(uid)}"]`);
        if (!box) return;
        const readInt = (f: string) => {
          const raw = box.querySelector<HTMLInputElement>(`[data-f="${f}"]`)?.value ?? '';
          const n = Number(raw);
          return Number.isFinite(n) ? Math.round(n) : null;
        };
        this.cb.onUiSound();
        await this.runPlayerMutation(uid, async (token) => {
          await adminUpdateStats(uid, {
            level: readInt('level'),
            xp: readInt('xp'),
            kills: readInt('kills'),
            wins: readInt('wins'),
          });
          await this.net.adminRefreshUser(token, uid);
          return 'Updated player Level / XP / Kills / Wins.';
        });
      });
    });

    r.querySelectorAll<HTMLInputElement>('[data-ban-reason]').forEach((inp) => {
      inp.addEventListener('input', () => {
        const uid = inp.dataset.banReason!;
        this.banReasonDraft[uid] = inp.value;
      });
    });

    r.querySelectorAll<HTMLElement>('[data-ban-uid]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const uid = btn.dataset.banUid!;
        const ban = btn.dataset.banSet === '1';
        const reason = this.banReasonDraft[uid] ?? '';
        this.cb.onUiSound();
        await this.runPlayerMutation(uid, async (token) => {
          await adminSetBan(uid, ban, reason);
          if (ban && token) {
            try {
              await this.net.adminKickPlayer(token, { targetUserId: uid }, reason || 'Account suspended.');
            } catch {
              /* offline or server unconfigured */
            }
          }
          await this.net.adminRefreshUser(token, uid);
          return ban ? 'Account banned and removed from active rooms.' : 'Account unbanned.';
        });
      });
    });
  }

  private async runAction(fn: (token: string) => Promise<string>): Promise<void> {
    if (!this.isAuthorized()) return;
    this.busy = true;
    this.render();
    try {
      const token = await this.cb.getFreshAccessToken();
      const msg = await fn(token);
      if (this.isOpen) this.setNotice(msg, false);
    } catch (err) {
      if (this.isOpen) this.setNotice(err instanceof Error ? err.message : 'Action failed.', true);
    } finally {
      this.busy = false;
      if (this.isOpen) this.render();
    }
  }

  private async runPlayerMutation(targetUid: string, fn: (token: string) => Promise<string>): Promise<void> {
    await this.runAction(async (token) => {
      const msg = await fn(token);
      this.players = await adminListPlayers(this.playerSearch);
      const myUid = this.cb.getAccount()?.userId;
      if (myUid && myUid === targetUid) {
        await this.cb.rehydrateSelf();
      }
      return msg;
    });
  }

  private renderManageModalHtml(): string {
    const m = this.manageModal;
    if (!m) return '';

    let contentHtml = '';
    let totalCount = 0;

    if (m.mode === 'skins') {
      totalCount = SKIN_ITEMS.length;
      const groups: { cat: SkinCategory; label: string }[] = [
        { cat: 'color', label: 'Accent Colors' },
        { cat: 'head', label: 'Hats & Masks' },
        { cat: 'visor', label: 'Visors & Optics' },
        { cat: 'weapon', label: 'Weapon Finishes' },
        { cat: 'back', label: 'Back / Neck Gear' },
      ];
      contentHtml = groups
        .map((g) => {
          const items = SKIN_ITEMS.filter((s) => s.category === g.cat);
          const chips = items
            .map((s) => {
              const on = m.selected.has(s.id);
              const rmeta = RARITY_META[s.rarity];
              return `<button type="button" class="dev-toggle-chip ${on ? 'on' : ''}" data-mgr-toggle="${esc(s.id)}" style="border-left-color:${rmeta.color}">
                <span class="dev-chip-name">${esc(s.name)}</span>
                <span class="dev-chip-state">${on ? 'ON' : 'OFF'}</span>
              </button>`;
            })
            .join('');
          return `<div class="dev-mgr-group">
            <div class="dev-mgr-gtitle">${g.label} (${items.filter((s) => m.selected.has(s.id)).length}/${items.length})</div>
            <div class="dev-mgr-grid">${chips}</div>
          </div>`;
        })
        .join('');
    } else {
      totalCount = KITS.length;
      const chips = KITS.map((k) => {
        const on = m.selected.has(k.id);
        return `<button type="button" class="dev-toggle-chip kit ${on ? 'on' : ''}" data-mgr-toggle="${esc(k.id)}">
          <div>
            <div class="dev-chip-name">${esc(k.name)} <span class="dev-muted">(${esc(k.role)})</span></div>
            <div class="dev-muted" style="font-size:10.5px;">${esc(k.primary.toUpperCase())} + ${esc(k.secondary.toUpperCase())}</div>
          </div>
          <span class="dev-chip-state">${on ? 'ON' : 'OFF'}</span>
        </button>`;
      }).join('');
      contentHtml = `<div class="dev-mgr-grid kits">${chips}</div>`;
    }

    return `
      <div class="dev-mgr-backdrop">
        <div class="dev-mgr-card" role="dialog" aria-label="Manage Player Inventory">
          <div class="dev-head">
            <div>
              <div class="dev-title">${m.mode === 'skins' ? 'MANAGE SKINS' : 'MANAGE KITS'} — ${esc(m.username)}</div>
              <div class="dev-sub">Toggle individual unlocks ON or OFF (${m.selected.size}/${totalCount} enabled)</div>
            </div>
            <div class="dev-btn-group">
              <button type="button" class="dev-act-btn primary" data-mgr-act="all">All</button>
              <button type="button" class="dev-act-btn danger" data-mgr-act="none">None</button>
              <button type="button" class="mkt-btn" data-mgr-act="close">✕</button>
            </div>
          </div>
          <div class="dev-mgr-body">${contentHtml}</div>
          <div class="dev-mgr-foot">
            <button type="button" class="btn-secondary" data-mgr-act="close" style="padding:7px 14px;font-size:12.5px;">Cancel</button>
            <button type="button" class="play-btn" data-mgr-act="save" style="padding:8px 22px;font-size:14px;">Save Changes</button>
          </div>
        </div>
      </div>
    `;
  }
}
