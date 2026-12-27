import { KITS } from '../data/kits';
import { SKIN_ITEMS } from '../data/skins';
import type { Profile } from '../data/storage';
import type { NetworkClient } from '../network/NetworkClient';
import {
  adminGiveCurrency,
  adminListPlayers,
  adminSetBan,
  adminUnlockKit,
  adminUnlockSkin,
  adminUpdateStats,
  fetchAdminAnalytics,
  fetchLiveServerStats,
  isAdminAccount,
  type AdminPlayerRecord,
  type AnalyticsSummary,
  type LiveServerStats,
} from '../services/admin';
import type { AccountSummary } from '../services/supabase';
import { strekasIconSvg } from './StrekasIcon';

type DevTab = 'analytics' | 'rooms' | 'players';

export interface AdminPanelCallbacks {
  getAccount: () => AccountSummary | null;
  getFreshAccessToken: () => Promise<string>;
  rehydrateSelf: () => Promise<void>;
  onUiSound: () => void;
  onOpenChange: (open: boolean) => void;
  onLocalMatchCmd: (cmd: 'nuke' | 'end_round') => void;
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
  if (sec < 60) return `${sec}s ago`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 48) return `${hr}h ago`;
  return `${Math.floor(hr / 24)}d ago`;
}

function fmtConnectedFor(iso: string): string {
  const ms = Date.now() - Date.parse(iso);
  if (Number.isNaN(ms) || ms < 0) return '0s';
  return fmtDur(Math.round(ms / 1000));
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
  private players: AdminPlayerRecord[] = [];
  private playerSearch = '';
  private announceTarget = 'ALL';
  private announceDraft = '';
  private moveDestDraft: Record<string, string> = {};
  private banReasonDraft: Record<string, string> = {};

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
        const [analyticsRes, liveRes] = await Promise.allSettled([
          fetchAdminAnalytics(),
          token ? fetchLiveServerStats(token) : Promise.reject(new Error('Missing JWT')),
        ]);
        if (analyticsRes.status === 'fulfilled') {
          this.analytics = analyticsRes.value;
        } else {
          this.statusErr = true;
          this.statusMsg = `Analytics query failed: ${analyticsRes.reason instanceof Error ? analyticsRes.reason.message : String(analyticsRes.reason)}`;
        }
        if (liveRes.status === 'fulfilled') {
          this.liveStats = liveRes.value;
        }
      } else if (this.tab === 'rooms') {
        if (!token) throw new Error('Missing Supabase access token.');
        this.liveStats = await fetchLiveServerStats(token);
      } else {
        this.players = await adminListPlayers(this.playerSearch);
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
          : this.renderPlayersHtml();

    const myRoomTag = this.net.room ? `IN ROOM ${esc(this.net.room.code)}` : 'OFFLINE / SOLO';

    this.root.innerHTML = `
      <div class="dev-modal" role="dialog" aria-label="Developer & God Mode Admin Panel">
        <div class="dev-head">
          <div class="dev-head-left">
            <span class="dev-chip">GOD MODE</span>
            <div>
              <div class="dev-title">STREKA DEVELOPER CONSOLE</div>
              <div class="dev-sub">Authenticated: <b>Paulo42006</b> • ${myRoomTag} • <kbd>F9</kbd> Toggle</div>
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
        </div>

        ${
          this.statusMsg
            ? `<div class="dev-notice ${this.statusErr ? 'err' : 'ok'}">${esc(this.statusMsg)}</div>`
            : ''
        }

        <div class="dev-body">${bodyHtml}</div>
      </div>
    `;

    const bodyEl = this.root.querySelector<HTMLElement>('.dev-body');
    if (bodyEl && prevScroll > 0) bodyEl.scrollTop = prevScroll;

    this.bindEvents();
  }

  private renderAnalyticsHtml(): string {
    const a = this.analytics;
    const live = this.liveStats;
    const nonAdmin = live ? (live.onlineNonAdmin ?? live.onlinePlayers) : null;
    const onlineNow = nonAdmin !== null ? String(nonAdmin) : '—';
    const onlineSub = live
      ? `Excl. Admin • ${live.onlinePlayers} Total Socket${live.onlinePlayers === 1 ? '' : 's'}`
      : 'Render Socket.io';
    const activeRooms = live ? String(live.activeRooms) : '—';
    const sessionsToday = a ? String(a.sessionsToday) : '—';
    const guestSplit = a ? `${a.guestCount}G / ${a.accountCount}A` : '—';
    const sourceSplit = a ? `itch ${a.itchCount} • web ${a.webCount} (last ${a.totalSampled})` : 'Run migration_admin_panel.sql';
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

    const rowsHtml =
      !a || a.recentSessions.length === 0
        ? `<tr><td colspan="6" class="dev-empty-cell">No non-admin sessions logged yet (Paulo42006 is excluded from tracking).</td></tr>`
        : a.recentSessions
            .map(
              (r) => `<tr>
                <td><b>${esc(r.callsign)}</b></td>
                <td><span class="dev-tag ${r.isGuest ? 'guest' : 'acct'}">${r.isGuest ? 'GUEST' : 'ACCOUNT'}</span></td>
                <td><span class="dev-tag">${r.source.toUpperCase()}</span></td>
                <td class="mono">${esc((r.mode || '—').toUpperCase())} • ${esc(r.map || '—')} • ${esc(r.kit || '—')}</td>
                <td class="mono">${fmtDur(r.durationSeconds)}</td>
                <td class="mono">${fmtAgo(r.lastSeenAt)}</td>
              </tr>`,
            )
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

      <div class="dev-section-head">Recent Player Sessions (Last 30)</div>
      <div class="dev-table-wrap">
        <table class="dev-table">
          <thead>
            <tr>
              <th>Callsign</th>
              <th>Type</th>
              <th>Source</th>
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
                  return `<tr>
                    <td>
                      <b>${esc(pl.callsign)}</b>
                      ${pl.isHost ? '<span class="dev-tag gold">HOST</span>' : ''}
                      ${pl.spectator ? '<span class="dev-tag">SPEC</span>' : ''}
                      ${isSelf ? '<span class="dev-tag acct">YOU</span>' : ''}
                    </td>
                    <td><span class="dev-tag ${pl.isGuest ? 'guest' : 'acct'}">${pl.isGuest ? 'GUEST' : 'ACCT'}</span></td>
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

              return `<div class="dev-room-card ${isMine ? 'mine' : ''}">
                <div class="dev-room-head">
                  <div>
                    <span class="dev-room-code">${esc(rm.code)}</span>
                    <span class="dev-tag ${rm.inMatch ? 'live' : ''}">${rm.inMatch ? 'LIVE MATCH' : 'IN LOBBY'}</span>
                    <span class="dev-room-meta">${esc(rm.mode.toUpperCase())} • ${esc(rm.map.toUpperCase())} • ${rm.duration}s • ${rm.players.length} human(s)${rm.fillBots ? ' + bots' : ''}</span>
                  </div>
                  <div class="dev-btn-group">
                    ${
                      isMine
                        ? `<span class="dev-tag acct">CURRENT ROOM</span>`
                        : `<button type="button" class="dev-act-btn primary" data-join-room="${esc(rm.code)}">Join</button>
                           <button type="button" class="dev-act-btn" data-spec-room="${esc(rm.code)}">Spectate</button>`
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
                      <th>Kit</th>
                      <th>HP</th>
                      <th>Kills</th>
                      <th>Ping</th>
                      <th style="text-align:right;">Controls</th>
                    </tr>
                  </thead>
                  <tbody>${pRows}</tbody>
                </table>
              </div>`;
            })
            .join('');

    const clients = live?.connectedClients ?? [];
    const totalConns = live?.onlinePlayers ?? clients.length;
    const nonAdminConns = live?.onlineNonAdmin ?? clients.filter((c) => !c.isAdmin).length;

    const connectedRowsHtml =
      clients.length === 0
        ? `<tr><td colspan="7" class="dev-empty-cell">${
            live
              ? 'No active Socket.io connections.'
              : 'Waiting for streka-server... Ensure ADMIN_USER_ID, SUPABASE_URL, and SUPABASE_ANON_KEY are set on Render.'
          }</td></tr>`
        : clients
            .map((c) => {
              const isSelf = c.socketId === mySid;
              const canJoin = c.status === 'IN_ROOM' && Boolean(c.roomCode) && c.roomCode !== myRoomCode;
              const canPull = !isSelf && Boolean(myRoomCode) && c.roomCode !== myRoomCode;
              const statusBadge =
                c.status === 'IN_ROOM' && c.roomCode
                  ? `<span class="dev-tag live">IN ROOM: ${esc(c.roomCode)}</span>`
                  : `<span class="dev-tag">LOBBY</span>`;

              return `<tr class="${c.isAdmin ? 'dev-row-admin' : ''}">
                <td>
                  <b>${esc(c.callsign)}</b>
                  ${c.isAdmin ? '<span class="dev-tag admin">ADMIN</span>' : ''}
                  ${isSelf ? '<span class="dev-tag acct">YOU</span>' : ''}
                </td>
                <td><span class="dev-tag ${c.isGuest ? 'guest' : 'acct'}">${c.isGuest ? 'GUEST' : 'ACCOUNT'}</span></td>
                <td>${statusBadge}</td>
                <td><span class="dev-tag ${c.source === 'itch' ? 'gold' : ''}">${esc(c.source)}</span></td>
                <td class="mono">${c.ping > 0 ? `${c.ping}ms` : '—'}</td>
                <td class="mono">${fmtConnectedFor(c.connectedAt)}</td>
                <td class="dev-actions-cell">
                  ${
                    isSelf
                      ? '<span class="dev-muted">Active Admin Tab</span>'
                      : `${
                          c.status === 'IN_ROOM' && c.roomCode
                            ? `<button type="button" class="dev-act-btn primary" data-join-room="${esc(c.roomCode)}" ${canJoin ? '' : 'disabled'}>Join</button>`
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

    const listHtml =
      this.players.length === 0
        ? `<div class="dev-empty">No matching accounts found.</div>`
        : this.players
            .map((u) => {
              const reasonVal = this.banReasonDraft[u.userId] ?? u.banReason ?? '';
              return `<div class="dev-player-card ${u.banned ? 'banned' : ''}" data-uid="${esc(u.userId)}">
                <div class="dev-player-top">
                  <div>
                    <span class="dev-player-name">${esc(u.username)}</span>
                    <span class="dev-tag acct">Lv. ${u.level} (${u.xp} XP)</span>
                    ${u.banned ? `<span class="dev-tag danger">BANNED${u.banReason ? `: ${esc(u.banReason)}` : ''}</span>` : ''}
                    <span class="dev-room-meta">Kills ${u.kills} • Wins ${u.wins} • Skins ${u.unlockedSkins.length}/${totalSkins} • Kits ${u.unlockedKits.length}/${totalKits} • Seen ${fmtAgo(u.lastSeen)}</span>
                  </div>
                  <div class="dev-streka-readout">${strekasIconSvg(15)} <b>${u.strekas.toLocaleString()}</b></div>
                </div>

                <div class="dev-player-controls">
                  <div class="dev-btn-group">
                    <button type="button" class="dev-act-btn gold" data-grant-uid="${esc(u.userId)}" data-grant-amt="1000">+1k</button>
                    <button type="button" class="dev-act-btn gold" data-grant-uid="${esc(u.userId)}" data-grant-amt="10000">+10k</button>
                    <button type="button" class="dev-act-btn gold" data-grant-uid="${esc(u.userId)}" data-grant-amt="100000">+100k Strekas</button>
                    <button type="button" class="dev-act-btn primary" data-all-skins="${esc(u.userId)}">Unlock All Skins</button>
                    <button type="button" class="dev-act-btn primary" data-all-kits="${esc(u.userId)}">Unlock All Kits</button>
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

  private bindEvents(): void {
    const r = this.root;
    if (!r) return;

    r.addEventListener('mousedown', (e) => {
      if (e.target === r) {
        this.cb.onUiSound();
        this.close();
      }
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

    r.querySelectorAll<HTMLElement>('[data-spec-room]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const roomCode = btn.dataset.specRoom!;
        this.cb.onUiSound();
        await this.runAction(async (token) => {
          await this.net.adminJoinRoom(token, {
            roomCode,
            spectate: true,
            name: this.profile.data.name || 'Paulo42006',
            level: this.profile.level,
            kit: this.profile.data.kit,
            skin: { ...this.profile.data.equipped },
          });
          this.close();
          return `Spectating room ${roomCode}.`;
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

    r.querySelectorAll<HTMLElement>('[data-all-skins]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const uid = btn.dataset.allSkins!;
        this.cb.onUiSound();
        await this.runPlayerMutation(uid, async (token) => {
          const count = await adminUnlockSkin(uid, '', true);
          await this.net.adminRefreshUser(token, uid);
          return `Unlocked all ${count} skins!`;
        });
      });
    });

    r.querySelectorAll<HTMLElement>('[data-all-kits]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const uid = btn.dataset.allKits!;
        this.cb.onUiSound();
        await this.runPlayerMutation(uid, async (token) => {
          const count = await adminUnlockKit(uid, '', true);
          await this.net.adminRefreshUser(token, uid);
          return `Unlocked all ${count} tactical kits!`;
        });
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
}
