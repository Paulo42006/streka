import type { GamepadGlyphs, InputMode } from '../core/GamepadInput';
import type { MatchResult } from '../core/Match';
import { TEAM_COLORS, clamp, type BotDifficulty, type GameMode, type KillCause, type KitId, type MapId, type PlayableMapId, type TeamId, type WeaponId } from '../core/types';
import type { World } from '../core/World';
import { KITS } from '../data/kits';
import { ROLL_CD, computeWeaponSpread, type Stickman } from '../entities/Stickman';
import { GUN_GAME_LADDER, WEAPONS, drawWeaponIcon, mirrorWeaponShortName } from '../entities/Weapon';
import { MAP_LIST } from '../maps/MapBase';
import type { TransportMode } from '../network/NetworkClient';
import { renderStyledNameHtml } from '../services/admin';
import { drawStrekasBadge, strekasIconSvg } from './StrekasIcon';

const MAP_VOTE_ACCENT: Record<MapId, string> = {
  industrial: '#f59e0b',
  desert: '#d97706',
  meadow: '#4ade80',
  sandbox: '#38bdf8',
  villa: '#fb7185',
  town: '#94a3b8',
  docks: '#22d3ee',
  rooftops: '#a855f7',
  random: '#f5b942',
};

export interface MapVoteInit {
  currentMap: PlayableMapId;
  mode: GameMode;
  counts: Partial<Record<MapId, number>>;
  localVote: MapId | null;
  totalVoters: number;
  canVote: boolean;
  onVote: (mapId: MapId) => void;
}

export interface WeaponVoteInit {
  currentWeapon: WeaponId;
  options: WeaponId[];
  counts: Partial<Record<WeaponId, number>>;
  localVote: WeaponId | null;
  totalVoters: number;
  canVote: boolean;
  onVote: (weaponId: WeaponId) => void;
}

export interface KillFeedEntry {
  killerId?: number;
  killer: string;
  killerTeam: TeamId;
  killerIsBot?: boolean;
  victimId?: number;
  victim: string;
  victimTeam: TeamId;
  victimIsBot?: boolean;
  cause: KillCause;
  headshot: boolean;
  life: number;
  maxLife: number;
}

export interface HudPlayerClickInfo {
  playerId?: number;
  name: string;
  isBot?: boolean;
}

interface KillFeedHitRect {
  x: number;
  y: number;
  w: number;
  h: number;
  playerId?: number;
  name: string;
  isBot?: boolean;
}

export interface CoinBreakdown {
  spectated?: boolean;
  invalidReason?: string;
  isBotOnly?: boolean;
  botDifficulty?: BotDifficulty;
  rewardMult?: number;
  activeSec: number;
  timeCoins: number;
  kills: number;
  killCoins: number;
  headshots: number;
  headshotCoins: number;
  kdRatio: number;
  kdBonus: number;
  winBonus: number;
  total: number;
  xpEarned?: number;
  newLevel?: number;
  levelsGained?: number;
  levelUpStrekas?: number;
  levelUpFreeCrates?: number;
  multiKills?: number;
}

export interface EndOverlayCallbacks {
  onPlayAgain: () => void;
  onLobby: () => void;
  onQuickKitChange?: (kit: KitId) => void;
}

export interface HudInputState {
  gamepadConnected: boolean;
  inputMode: InputMode;
  glyphs: GamepadGlyphs;
  compactMobile: boolean;
}

/**
 * In-game HUD rendered on the canvas for crisp 60 FPS feedback, plus a small
 * DOM overlay for the end-of-round scoreboard / pause modal.
 */
export class HUD {
  feed: KillFeedEntry[] = [];
  private hitMarkerT = 0;
  private hitMarkerHead = false;
  private hitMarkerKill = false;
  private damageFlash = 0;
  private crosshairSpread = 0;
  private killBannerT = 0;
  private killBannerText = '';
  private killBannerHead = false;
  private nukeBannerT = 0;
  private nukeBannerText = '';
  private nukeBannerIncoming = false;
  private modalEl: HTMLElement | null = null;
  private endCountdownEl: HTMLElement | null = null;
  private lastEndCountdownShown = -1;
  private overlay: HTMLElement;
  private vigGrad: CanvasGradient | null = null;
  private vigW = 0;
  private vigH = 0;
  private tabEl: HTMLDivElement;
  private deathTintEl: HTMLDivElement;
  private nukeBtnEl: HTMLButtonElement;
  private nukeBtnVisible = false;
  private lastNukeHint = 'N';
  private specLobbyBtnEl: HTMLButtonElement;
  private specLobbyBtnVisible = false;
  private netBadgeEl: HTMLDivElement;
  private netBadgeVisible = false;
  private lastNetBadgeKey = '';
  private startBannerEl: HTMLDivElement;
  private startBannerTimer = 0;
  private calloutStackEl: HTMLDivElement;
  private mapVoteCards = new Map<MapId, HTMLButtonElement>();
  private mapVoteOrder: MapId[] = [];
  private mapVoteSummaryEl: HTMLElement | null = null;
  private mapVoteFocusIdx = -1;
  private mapVoteCanVote = false;
  private mapVoteCb: ((mapId: MapId) => void) | null = null;
  private mapVoteKeyHandler: ((e: KeyboardEvent) => void) | null = null;
  private weaponVoteCards = new Map<WeaponId, HTMLButtonElement>();
  private weaponVoteGridEl: HTMLElement | null = null;
  private weaponVoteSummaryEl: HTMLElement | null = null;
  private weaponVoteCanVote = false;
  private weaponVoteCb: ((weaponId: WeaponId) => void) | null = null;
  private weaponVoteOptionsKey = '';
  private kfHitLayerEl: HTMLDivElement;
  private kfInteractive = false;
  private lastKfHitKey = '';
  onNukeClick: (() => void) | null = null;
  onSpectateBack: (() => void) | null = null;
  onPlayerClick: ((info: HudPlayerClickInfo) => void) | null = null;

  constructor(overlay: HTMLElement) {
    this.overlay = overlay;
    this.deathTintEl = document.createElement('div');
    this.deathTintEl.className = 'death-tint';
    this.overlay.appendChild(this.deathTintEl);

    this.netBadgeEl = document.createElement('div');
    this.netBadgeEl.className = 'hud-net-pill';
    this.overlay.appendChild(this.netBadgeEl);

    this.startBannerEl = document.createElement('div');
    this.startBannerEl.className = 'match-start-banner';
    this.overlay.appendChild(this.startBannerEl);

    this.calloutStackEl = document.createElement('div');
    this.calloutStackEl.className = 'hud-callout-stack';
    this.overlay.appendChild(this.calloutStackEl);

    this.tabEl = document.createElement('div');
    this.tabEl.className = 'tab-board';
    this.tabEl.addEventListener('mousedown', (e) => {
      const target = (e.target as HTMLElement | null)?.closest<HTMLElement>('[data-prof-name]');
      if (!target) return;
      e.preventDefault();
      e.stopPropagation();
      const pid = target.dataset.profPid !== undefined ? Number(target.dataset.profPid) : undefined;
      this.onPlayerClick?.({
        playerId: Number.isFinite(pid) ? pid : undefined,
        name: target.dataset.profName || '',
        isBot: target.dataset.profBot === '1',
      });
    });
    this.overlay.appendChild(this.tabEl);

    this.kfHitLayerEl = document.createElement('div');
    this.kfHitLayerEl.className = 'kf-hit-layer';
    this.overlay.appendChild(this.kfHitLayerEl);

    this.nukeBtnEl = document.createElement('button');
    this.nukeBtnEl.type = 'button';
    this.nukeBtnEl.className = 'hud-nuke-btn';
    this.nukeBtnEl.innerHTML = `<span class="nuke-icon">☢</span><span>CALL NUKE <b>[N]</b></span>`;
    this.nukeBtnEl.addEventListener('mousedown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.onNukeClick?.();
    });
    this.overlay.appendChild(this.nukeBtnEl);

    this.specLobbyBtnEl = document.createElement('button');
    this.specLobbyBtnEl.type = 'button';
    this.specLobbyBtnEl.className = 'hud-spec-back-btn';
    this.specLobbyBtnEl.textContent = '← BACK TO LOBBY';
    this.specLobbyBtnEl.addEventListener('mousedown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.onSpectateBack?.();
    });
    this.overlay.appendChild(this.specLobbyBtnEl);
  }

  showMatchStartBanner(mode: GameMode, mapName: string, mirrorWeapon?: WeaponId | null): void {
    if (this.startBannerTimer) {
      clearTimeout(this.startBannerTimer);
      this.startBannerTimer = 0;
    }
    const labels: Record<GameMode, string> = {
      tdm: 'TEAM DEATHMATCH',
      ffa: 'DEATHMATCH',
      mirror: 'FFA MIRROR',
      ctf: 'CAPTURE THE FLAG',
      lms: 'LAST MAN STANDING',
      gungame: 'GUN GAME',
    };
    const mirrorLabel = mirrorWeapon ? mirrorWeaponShortName(mirrorWeapon) : 'SAME WEAPON';
    const ruleSub: Record<GameMode, string> = {
      tdm: '2:00 • TEAM ELIMINATION',
      ffa: '2:00 • FREE FOR ALL',
      mirror: `2:00 • ALL ${mirrorLabel} • HP/SHIELD ONLY`,
      ctf: '2:00 • CAPTURE TO SCORE',
      lms: '2:00 • ONE LIFE',
      gungame: `2:00 • ${GUN_GAME_LADDER.length}-TIER LADDER`,
    };
    if (!this.startBannerEl.isConnected) {
      this.overlay.appendChild(this.startBannerEl);
    }
    this.startBannerEl.className = `match-start-banner mode-${mode}`;
    this.startBannerEl.innerHTML = `
      <div class="msb-glass">
        <span class="msb-corner tl"></span>
        <span class="msb-corner tr"></span>
        <span class="msb-corner bl"></span>
        <span class="msb-corner br"></span>
        <div class="msb-eyebrow">MATCH START</div>
        <div class="msb-mode"><span class="msb-chev">»</span> ${labels[mode]} <span class="msb-chev">«</span></div>
        <div class="msb-sub">${escapeHtml(mapName.toUpperCase())} <span class="msb-dot">•</span> ${ruleSub[mode]}</div>
      </div>
    `;
    void this.startBannerEl.offsetWidth;
    this.startBannerEl.classList.add('active');
    this.startBannerTimer = window.setTimeout(() => {
      this.startBannerEl.classList.remove('active');
      this.startBannerTimer = 0;
    }, 2150);
  }

  /** Shows a crisp, compact translucent upper-center callout badge (multi-kills, streaks, special feats). */
  pushCallout(title: string, sub = '', color = '#f5b942'): void {
    const el = document.createElement('div');
    el.className = 'hud-callout-badge';
    el.style.setProperty('--co-col', color);
    el.innerHTML = `<span class="co-title">${escapeHtml(title)}</span>${sub ? `<span class="co-sub">${escapeHtml(sub)}</span>` : ''}`;
    this.calloutStackEl.appendChild(el);
    while (this.calloutStackEl.children.length > 3) {
      this.calloutStackEl.firstElementChild?.remove();
    }
    window.setTimeout(() => {
      el.remove();
    }, 2150);
  }

  announceNuke(text: string, incoming: boolean): void {
    this.nukeBannerText = text;
    this.nukeBannerIncoming = incoming;
    this.nukeBannerT = incoming ? 3.8 : 2.8;
  }

  setNukeButtonVisible(show: boolean, keyLabel = 'N'): void {
    if (keyLabel !== this.lastNukeHint) {
      this.lastNukeHint = keyLabel;
      this.nukeBtnEl.innerHTML = `<span class="nuke-icon">☢</span><span>CALL NUKE <b>[${escapeHtml(keyLabel)}]</b></span>`;
    }
    if (this.nukeBtnVisible === show) return;
    this.nukeBtnVisible = show;
    this.nukeBtnEl.classList.toggle('active', show);
  }

  setSpectateBackVisible(show: boolean): void {
    if (this.specLobbyBtnVisible === show) return;
    this.specLobbyBtnVisible = show;
    this.specLobbyBtnEl.classList.toggle('active', show);
  }

  setNetBadgeVisible(show: boolean): void {
    if (this.netBadgeVisible === show) return;
    this.netBadgeVisible = show;
    this.netBadgeEl.classList.toggle('active', show);
  }

  private updateNetBadge(
    mode: GameMode,
    pingMs: number,
    transport: TransportMode,
    isHost: boolean,
    inputState?: HudInputState,
  ): void {
    this.setNetBadgeVisible(true);
    const isOnline = isHost || transport !== 'local';
    const shownMs = isHost ? 0 : Math.max(0, Math.round(pingMs));
    const gpTag = inputState?.gamepadConnected ? inputState.glyphs.shortTag : '';
    const gpActive = inputState?.inputMode === 'gamepad' ? 1 : 0;
    const key = `${mode}|${isOnline ? 1 : 0}|${isHost ? 1 : 0}|${transport}|${shownMs}|${gpTag}|${gpActive}`;
    if (key === this.lastNetBadgeKey) return;
    this.lastNetBadgeKey = key;

    const gpHtml = gpTag
      ? `<span class="hud-ping-sep">•</span><span class="hud-gp-pill ${gpActive ? 'active' : ''}" title="${gpActive ? 'Gamepad active (Controller Aim Assist enabled)' : 'Gamepad connected — press any button to switch'}">🎮 ${gpTag}</span>`
      : '';

    if (!isOnline) {
      this.netBadgeEl.title = 'Local Match';
      this.netBadgeEl.innerHTML = `<span class="hud-ping-mode">LOCAL • ${mode.toUpperCase()}</span>${gpHtml}`;
      return;
    }

    const col = pingColor(isHost, shownMs);
    this.netBadgeEl.title = transportTooltip(transport, isHost);
    this.netBadgeEl.innerHTML =
      `<span class="hud-ping-dot" style="background:${col}"></span>` +
      `<span class="hud-ping-ms" style="color:${col}">${shownMs}ms</span>` +
      `<span class="hud-ping-sep">•</span>` +
      `<span class="hud-ping-mode">${mode.toUpperCase()}</span>${gpHtml}`;
  }

  private deathTintActive = false;
  private tabVisible = false;
  private lastTabKey = '';
  private kfHitScratch: KillFeedHitRect[] = [];
  private _reticleState = { spread: 6, hitAlpha: 0, hitRed: false, hitKill: false };

  setDeathTint(active: boolean): void {
    if (this.deathTintActive === active) return;
    this.deathTintActive = active;
    this.deathTintEl.classList.toggle('active', active);
  }

  /** Enables clickable Kill Feed name overlays strictly when cursor is unlocked (Chat / TAB open). */
  setKillFeedInteractive(active: boolean): void {
    if (this.kfInteractive === active) return;
    this.kfInteractive = active;
    this.kfHitLayerEl.classList.toggle('active', active);
    if (!active) {
      this.kfHitLayerEl.innerHTML = '';
      this.lastKfHitKey = '';
    }
  }

  setTabBoard(
    show: boolean,
    world?: World,
    localId?: number,
    localLevel = 1,
    pingMs = 0,
    levelMap?: Map<number, number>,
    transport: TransportMode = 'local',
    isHost = false,
  ): void {
    const visible = show && !!world;
    if (visible !== this.tabVisible) {
      this.tabVisible = visible;
      this.tabEl.classList.toggle('active', visible);
      if (!visible) this.lastTabKey = '';
    }
    if (!visible || !world) return;
    const secs = Math.max(0, Math.ceil(world.match.timeLeft));
    const shownMs = isHost ? 0 : Math.max(0, Math.round(pingMs));
    // Strict dirty-check before rebuilding Tab Scoreboard DOM
    let sig = `${world.map.id}|${world.mode}|${world.match.round}|${secs}|${shownMs}`;
    for (let i = 0; i < world.players.length; i++) {
      const p = world.players[i];
      sig += `;${p.id},${p.alive ? 1 : 0},${p.kills},${p.deaths},${p.headshots},${p.gunTier}`;
    }
    if (sig === this.lastTabKey) return;
    this.lastTabKey = sig;

    const isGunGame = world.mode === 'gungame';
    const sorted = isGunGame
      ? [...world.players].sort((a, b) => b.gunTier - a.gunTier || b.kills - a.kills || a.deaths - b.deaths)
      : [...world.players].sort((a, b) => b.kills - a.kills || a.deaths - b.deaths || b.damageDealt - a.damageDealt);
    const mm = Math.floor(secs / 60);
    const ss = String(secs % 60).padStart(2, '0');
    const totalTiers = GUN_GAME_LADDER.length;
    const rows = sorted
      .map((p) => {
        const kd = (p.kills / Math.max(1, p.deaths)).toFixed(2);
        const lv = p.id === localId ? localLevel : levelMap?.get(p.id) ?? Math.max(1, ((p.id * 3) % 7) + 1);
        const score = p.kills * 100 + p.headshots * 50;
        const dot =
          world.mode === 'tdm' || world.mode === 'ctf'
            ? `<span class="team-dot" style="background:${TEAM_COLORS[p.team]}"></span>`
            : `<span class="team-dot" style="background:${p.skin.color === 'rainbow' ? '#ffd44d' : p.skin.color}"></span>`;
        const status = p.alive ? '<span style="color:#4ade80;font-size:11px;">ALIVE</span>' : '<span style="color:#f87171;font-size:11px;">DEAD</span>';
        const tierCell = isGunGame
          ? `<td class="num" style="color:#a3e635;font-weight:700;">${Math.min(totalTiers, p.gunTier + 1)}/${totalTiers}</td>`
          : '';
        const botPill = p.isBot ? ' <span class="bot-tag">BOT</span>' : '';
        return `<tr class="${p.id === localId ? 'me' : ''}">
          <td>${dot}<span class="chat-lv">[Lv.${lv}]</span> <span class="clickable-name" data-prof-pid="${p.id}" data-prof-name="${escapeHtml(p.name)}" data-prof-bot="${p.isBot ? '1' : '0'}" title="View Profile">${renderStyledNameHtml(p.name, p.isAdmin)}</span>${botPill}</td>
          <td>${status}</td>
          ${tierCell}
          <td class="num">${p.kills}</td>
          <td class="num">${p.deaths}</td>
          <td class="num">${kd}</td>
          <td class="num">${p.headshots}</td>
          <td class="num" style="color:#f5b942">${score}</td>
        </tr>`;
      })
      .join('');

    const isOnline = isHost || transport !== 'local';
    let pingTag = '';
    if (isOnline) {
      const shownMs = isHost ? 0 : Math.max(0, Math.round(pingMs));
      const col = pingColor(isHost, shownMs);
      const tip = transportTooltip(transport, isHost);
      pingTag = ` • <span class="tab-ping-badge" title="${tip}" style="color:${col};font-weight:700;">● ${shownMs}ms</span>`;
    }
    this.tabEl.innerHTML = `<div class="tab-board-card">
      <div class="tab-board-head">
        <div class="tab-board-title">${escapeHtml(world.map.name.toUpperCase())} • ${world.mode.toUpperCase()}</div>
        <div class="tab-board-sub">ROUND ${world.match.round} • ${mm}:${ss}${pingTag}</div>
      </div>
      <table class="scoreboard">
        <thead>
          <tr>
            <th>Player</th>
            <th>Status</th>
            ${isGunGame ? '<th class="num">Tier</th>' : ''}
            <th class="num">K</th>
            <th class="num">D</th>
            <th class="num">K/D</th>
            <th class="num">HS</th>
            <th class="num">Score</th>
          </tr>
        </thead>
        <tbody>${rows}</tbody>
      </table>
    </div>`;
  }

  /** Exposed so Game can sync the zero-lag GPU crosshair without per-frame allocations. */
  get reticleState(): { spread: number; hitAlpha: number; hitRed: boolean; hitKill: boolean } {
    const rs = this._reticleState;
    rs.spread = this.crosshairSpread;
    rs.hitAlpha = this.hitMarkerT > 0 ? Math.min(1, this.hitMarkerT / 0.14) : 0;
    rs.hitRed = this.hitMarkerHead || this.hitMarkerKill;
    rs.hitKill = this.hitMarkerKill;
    return rs;
  }

  reset(): void {
    this.feed = [];
    this.setKillFeedInteractive(false);
    this.hitMarkerT = 0;
    this.damageFlash = 0;
    this.killBannerT = 0;
    this.nukeBannerT = 0;
    this.setNukeButtonVisible(false);
    this.setSpectateBackVisible(false);
    this.setNetBadgeVisible(false);
    if (this.startBannerTimer) {
      clearTimeout(this.startBannerTimer);
      this.startBannerTimer = 0;
    }
    this.startBannerEl.classList.remove('active');
    this.calloutStackEl.innerHTML = '';
    this.hideModal();
  }

  pushKill(entry: Omit<KillFeedEntry, 'life' | 'maxLife'>): void {
    this.feed.unshift({ ...entry, life: 6.5, maxLife: 6.5 });
    if (this.feed.length > 5) this.feed.length = 5;
  }

  hitMarker(head: boolean, kill: boolean): void {
    this.hitMarkerT = kill ? 0.34 : head ? 0.28 : 0.2;
    this.hitMarkerHead = head;
    this.hitMarkerKill = kill;
  }

  onLocalDamaged(amount: number): void {
    this.damageFlash = Math.min(1, this.damageFlash + clamp(amount / 45, 0.22, 0.75));
  }

  onLocalKill(victimName: string, head: boolean): void {
    this.killBannerT = 1.6;
    this.killBannerText = head ? `HEADSHOT  •  ${victimName}` : `ELIMINATED  •  ${victimName}`;
    this.killBannerHead = head;
  }

  update(dt: number, local: Stickman | undefined): void {
    this.hitMarkerT = Math.max(0, this.hitMarkerT - dt);
    this.damageFlash = Math.max(0, this.damageFlash - dt * 1.9);
    this.killBannerT = Math.max(0, this.killBannerT - dt);
    this.nukeBannerT = Math.max(0, this.nukeBannerT - dt);
    for (let i = this.feed.length - 1; i >= 0; i--) {
      this.feed[i].life -= dt;
      if (this.feed[i].life <= 0) this.feed.splice(i, 1);
    }

    if (local && local.alive) {
      const spread = computeWeaponSpread(local);
      const peakFocus = local.crouching && local.aiming && local.grounded;
      const baseGap = peakFocus ? 1.8 : local.aiming ? 2.6 : local.crouching ? 3.2 : 4.2;
      const rawSpread = spread * 310 + baseGap;
      const k = 1 - Math.exp(-dt * 12);
      this.crosshairSpread += (Math.max(2.6, Math.min(40, rawSpread)) - this.crosshairSpread) * k;
    }
  }

  render(
    ctx: CanvasRenderingContext2D,
    cssW: number,
    cssH: number,
    world: World,
    local: Stickman | undefined,
    mouseX: number,
    mouseY: number,
    coins: number,
    showCrosshair: boolean,
    infiniteAmmo = false,
    spectateName = '',
    onlinePingMs = 0,
    transport: TransportMode = 'local',
    isHost = false,
    inputState?: HudInputState,
  ): void {
    ctx.save();
    const compact = Boolean(inputState?.compactMobile);
    const hudScale = compact ? clamp(Math.min(cssW / 940, cssH / 470), 0.72, 0.88) : 1;
    const isGp = inputState?.inputMode === 'gamepad';
    const glyphs = inputState?.glyphs;

    // Damage & low-HP vignette (cached gradient)
    const lowHp = local && local.alive && local.hp < 35 ? (35 - local.hp) / 35 : 0;
    const vig = Math.max(this.damageFlash * 0.55, lowHp * 0.35);
    if (vig > 0.01) {
      if (!this.vigGrad || this.vigW !== cssW || this.vigH !== cssH) {
        const g = ctx.createRadialGradient(cssW / 2, cssH / 2, cssH * 0.25, cssW / 2, cssH / 2, cssW * 0.72);
        g.addColorStop(0, 'rgba(200,20,25,0)');
        g.addColorStop(1, 'rgba(200,20,25,1)');
        this.vigGrad = g;
        this.vigW = cssW;
        this.vigH = cssH;
      }
      ctx.save();
      ctx.globalAlpha = vig;
      ctx.fillStyle = this.vigGrad;
      ctx.fillRect(0, 0, cssW, cssH);
      ctx.restore();
    }

    // Minimal top-left ping dot + mode pill (HTML element with hover tooltip for P2P vs RELAY; updates only on change)
    this.updateNetBadge(world.mode, onlinePingMs, transport, isHost, inputState);

    // Subtle high-contrast corner pills (readable on dark Industrial AND bright Meadow/Sandbox)
    ctx.font = '700 11.5px "Chakra Petch", Rajdhani, sans-serif';
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';

    if (world.map.id === 'sandbox') {
      const sbTxt = isGp ? '[◀] SPAWN CRATE  •  [▶] RESPAWN BOTS' : '[B] SPAWN CRATE  •  [M] RESPAWN BOTS';
      const sbW = ctx.measureText(sbTxt).width + 14;
      ctx.fillStyle = 'rgba(10,12,18,0.78)';
      ctx.fillRect(10, 48, sbW, 18);
      ctx.fillStyle = '#f5b942';
      ctx.fillText(sbTxt, 17, 57.5);
    }

    const mapTxt = world.map.name.toUpperCase();
    const mapW = ctx.measureText(mapTxt).width + 16;
    ctx.fillStyle = 'rgba(10,12,18,0.74)';
    ctx.fillRect(cssW - 18 - mapW, 12, mapW, 20);
    ctx.strokeStyle = 'rgba(255,255,255,0.12)';
    ctx.strokeRect(cssW - 18 - mapW, 12, mapW, 20);
    ctx.fillStyle = 'rgba(236,240,245,0.88)';
    ctx.textAlign = 'right';
    ctx.fillText(mapTxt, cssW - 26, 22.5);

    if (hudScale < 1) {
      // Compact mobile + controller layout: anchor each HUD corner cleanly without clipping
      ctx.save();
      ctx.translate(cssW / 2, 0);
      ctx.scale(hudScale, hudScale);
      ctx.translate(-cssW / 2, 0);
      this.drawTopCenter(ctx, cssW, world, local);
      ctx.restore();

      ctx.save();
      ctx.translate(cssW, 0);
      ctx.scale(hudScale, hudScale);
      ctx.translate(-cssW, 0);
      this.drawKillFeed(ctx, cssW);
      ctx.restore();

      if (local) {
        ctx.save();
        ctx.translate(0, cssH);
        ctx.scale(hudScale, hudScale);
        ctx.translate(0, -cssH);
        this.drawBottomLeft(ctx, cssH, local, infiniteAmmo, world.time, isGp ? glyphs : undefined);
        ctx.restore();

        ctx.save();
        ctx.translate(cssW, cssH);
        ctx.scale(hudScale, hudScale);
        ctx.translate(-cssW, -cssH);
        this.drawBottomRight(ctx, cssW, cssH, local, coins, isGp ? glyphs : undefined);
        ctx.restore();
      }
    } else {
      this.drawTopCenter(ctx, cssW, world, local);
      this.drawKillFeed(ctx, cssW);

      if (local) {
        this.drawBottomLeft(ctx, cssH, local, infiniteAmmo, world.time, isGp ? glyphs : undefined);
        this.drawBottomRight(ctx, cssW, cssH, local, coins, isGp ? glyphs : undefined);
      }
    }
    this.setNukeButtonVisible(
      Boolean(!this.modalEl && local && local.alive && local.hasNuke && world.match.phase === 'live'),
      isGp && glyphs ? glyphs.nuke : 'N',
    );
    this.setSpectateBackVisible(Boolean(!this.modalEl && !local && world.match.phase !== 'ended'));

    const waitingForPlayers =
      world.match.phase === 'live' &&
      world.players.filter((p) => !p.disconnected).length < 2;
    if (waitingForPlayers) {
      const txt = 'WAITING FOR PLAYERS • TIMER FROZEN AT 2:00 (NEED 2+ FIGHTERS)';
      ctx.save();
      ctx.font = '700 13px "Chakra Petch", sans-serif';
      const bw = Math.max(410, ctx.measureText(txt).width + 32);
      const bh = 30;
      const bx = cssW / 2 - bw / 2;
      const by = world.mode === 'ctf' ? 108 : 88;
      ctx.fillStyle = 'rgba(18, 22, 32, 0.9)';
      ctx.fillRect(bx, by, bw, bh);
      ctx.strokeStyle = 'rgba(245, 185, 66, 0.72)';
      ctx.lineWidth = 1.4;
      ctx.strokeRect(bx, by, bw, bh);
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = '#fde68a';
      ctx.fillText(txt, cssW / 2, by + bh / 2 + 0.5);
      ctx.restore();
    }

    if (this.nukeBannerT > 0) {
      const a = Math.min(1, this.nukeBannerT * 2.2);
      ctx.save();
      ctx.globalAlpha = a;
      ctx.font = '700 13.5px "Chakra Petch", sans-serif';
      const txtW = ctx.measureText(this.nukeBannerText).width;
      const bw = Math.min(cssW - 32, Math.max(430, txtW + 34));
      const bh = 32;
      const bx = cssW / 2 - bw / 2;
      const by = world.mode === 'ctf' ? 108 : 88;
      ctx.fillStyle = this.nukeBannerIncoming ? 'rgba(127, 18, 22, 0.9)' : 'rgba(20, 24, 32, 0.92)';
      ctx.fillRect(bx, by, bw, bh);
      ctx.strokeStyle = this.nukeBannerIncoming ? '#ff4d4f' : '#f5b942';
      ctx.lineWidth = 1.5;
      ctx.strokeRect(bx, by, bw, bh);
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = this.nukeBannerIncoming ? '#fecaca' : '#fde68a';
      ctx.fillText(this.nukeBannerText, cssW / 2, by + bh / 2 + 0.5);
      ctx.restore();
    }

    // Countdown (3... 2... 1...) shown ONLY after the 1.6s Mode Intro banner window
    if (world.match.phase === 'countdown' && world.match.countdown <= 3.0 && world.match.countdown > 0) {
      const n = Math.max(1, Math.min(3, Math.ceil(world.match.countdown)));
      ctx.save();
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.font = '700 72px "Chakra Petch", sans-serif';
      ctx.fillStyle = 'rgba(0,0,0,0.55)';
      ctx.fillText(String(n), cssW / 2 + 2, cssH * 0.36 + 3);
      ctx.fillStyle = '#f5b942';
      ctx.fillText(String(n), cssW / 2, cssH * 0.36);
      ctx.font = '700 15px Rajdhani, sans-serif';
      ctx.fillStyle = 'rgba(255,255,255,0.8)';
      ctx.fillText('GET READY', cssW / 2, cssH * 0.36 + 48);
      ctx.restore();
    } else if (world.match.phase !== 'countdown' && this.killBannerT > 0) {
      const a = Math.min(1, this.killBannerT * 2.5);
      ctx.save();
      ctx.globalAlpha = a;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.font = '700 16px "Chakra Petch", Rajdhani, sans-serif';
      ctx.fillStyle = 'rgba(0,0,0,0.65)';
      ctx.fillText(this.killBannerText, cssW / 2 + 1, cssH * 0.22 + 1);
      ctx.fillStyle = this.killBannerHead ? '#ff4d4f' : '#f5b942';
      ctx.fillText(this.killBannerText, cssW / 2, cssH * 0.22);
      ctx.restore();
    }

    // Respawn / eliminated notice + Spectating target indicator
    if (local && !local.alive && world.match.phase === 'live') {
      ctx.save();
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      const msg = world.mode === 'lms' ? 'ELIMINATED' : `RESPAWNING IN ${Math.max(0.1, local.respawnT).toFixed(1)}s`;
      ctx.fillStyle = 'rgba(10,12,16,0.78)';
      ctx.fillRect(cssW / 2 - 170, cssH - 76, 340, 48);
      ctx.strokeStyle = 'rgba(255,77,79,0.55)';
      ctx.strokeRect(cssW / 2 - 170, cssH - 76, 340, 48);
      ctx.font = '700 14px "Chakra Petch", sans-serif';
      ctx.fillStyle = '#ff6b6d';
      ctx.fillText(msg, cssW / 2, cssH - 61);
      if (spectateName) {
        ctx.font = '600 12px "JetBrains Mono", monospace';
        ctx.fillStyle = '#e5e7eb';
        ctx.fillText(`SPECTATING: ${spectateName} (${isGp ? 'D-Pad ◀ ▶' : '← / →'})`, cssW / 2, cssH - 42);
      }
      ctx.restore();
    } else if (!local && spectateName) {
      ctx.save();
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = 'rgba(10,12,16,0.84)';
      ctx.fillRect(cssW / 2 - 190, cssH - 96, 380, 32);
      ctx.strokeStyle = 'rgba(245,185,66,0.55)';
      ctx.strokeRect(cssW / 2 - 190, cssH - 96, 380, 32);
      ctx.font = '700 12.5px "JetBrains Mono", monospace';
      ctx.fillStyle = '#fde68a';
      ctx.fillText(`SPECTATING: ${spectateName} (${isGp ? 'D-Pad ◀ ▶' : '← / →'})`, cssW / 2, cssH - 80);
      ctx.restore();
    }

    if (showCrosshair && local && local.alive && world.match.phase !== 'ended') {
      this.drawCrosshair(ctx, mouseX, mouseY, local);
    }

    ctx.restore();
  }

  private drawTopCenter(ctx: CanvasRenderingContext2D, cssW: number, world: World, local: Stickman | undefined): void {
    const cx = cssW / 2;
    const m = world.match;
    const secs = Math.max(0, Math.ceil(m.timeLeft));
    const mm = Math.floor(secs / 60);
    const ss = String(secs % 60).padStart(2, '0');
    const timeStr = `${mm}:${ss}`;

    ctx.save();
    // Round label
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.font = '700 11px "Chakra Petch", sans-serif';
    ctx.fillStyle = 'rgba(232,236,242,0.72)';
    ctx.fillText(`ROUND ${m.round}`, cx, 8);

    // Timer center box
    const tw = 90;
    const th = 36;
    const ty = 22;
    ctx.fillStyle = 'rgba(12,14,19,0.88)';
    ctx.strokeStyle = 'rgba(255,255,255,0.18)';
    ctx.lineWidth = 1;
    ctx.fillRect(cx - tw / 2, ty, tw, th);
    ctx.strokeRect(cx - tw / 2, ty, tw, th);

    ctx.font = '700 24px "Chakra Petch", sans-serif';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = secs <= 10 ? '#ff5555' : '#f4f6f8';
    ctx.fillText(timeStr, cx, ty + th / 2 + 1);

    if (world.mode === 'tdm' || world.mode === 'ctf') {
      // Red slanted wing
      ctx.fillStyle = 'rgba(210,48,50,0.88)';
      ctx.beginPath();
      ctx.moveTo(cx - tw / 2 - 86, ty + 4);
      ctx.lineTo(cx - tw / 2, ty + 4);
      ctx.lineTo(cx - tw / 2, ty + th - 4);
      ctx.lineTo(cx - tw / 2 - 74, ty + th - 4);
      ctx.closePath();
      ctx.fill();

      // Blue slanted wing
      ctx.fillStyle = 'rgba(42,118,225,0.88)';
      ctx.beginPath();
      ctx.moveTo(cx + tw / 2, ty + 4);
      ctx.lineTo(cx + tw / 2 + 86, ty + 4);
      ctx.lineTo(cx + tw / 2 + 74, ty + th - 4);
      ctx.lineTo(cx + tw / 2, ty + th - 4);
      ctx.closePath();
      ctx.fill();

      ctx.font = '700 14px "Chakra Petch", sans-serif';
      ctx.fillStyle = '#fff';
      ctx.fillText('RED', cx - tw / 2 - 42, ty + th / 2 + 1);
      ctx.fillText('BLUE', cx + tw / 2 + 42, ty + th / 2 + 1);

      // Score pill beneath timer
      ctx.fillStyle = 'rgba(10,12,16,0.82)';
      ctx.fillRect(cx - 46, ty + th + 2, 92, 22);
      ctx.font = '700 17px "Chakra Petch", sans-serif';
      ctx.textAlign = 'right';
      ctx.fillStyle = TEAM_COLORS[1];
      ctx.fillText(String(m.teamScore[1]), cx - 8, ty + th + 13);
      ctx.textAlign = 'center';
      ctx.fillStyle = 'rgba(255,255,255,0.5)';
      ctx.fillText('-', cx, ty + th + 13);
      ctx.textAlign = 'left';
      ctx.fillStyle = TEAM_COLORS[2];
      ctx.fillText(String(m.teamScore[2]), cx + 8, ty + th + 13);

      // CTF Flag Status & Carrier Indicators beneath score
      if (world.mode === 'ctf' && world.flags.length === 2) {
        const fy = ty + th + 28;
        ctx.font = '700 10.5px "Chakra Petch", sans-serif';
        ctx.textBaseline = 'middle';
        for (const fl of world.flags) {
          const isRed = fl.team === 1;
          const carrier = fl.carrierId >= 0 ? world.get(fl.carrierId) : undefined;
          const status = carrier
            ? `TAKEN: ${carrier.name.slice(0, 10)}`
            : fl.atBase
              ? 'AT BASE'
              : `DROPPED ${Math.ceil(fl.dropT)}s`;
          const label = `${isRed ? 'RED' : 'BLUE'} FLAG • ${status}`;
          const pw = 148;
          const px = isRed ? cx - pw - 6 : cx + 6;
          ctx.fillStyle = 'rgba(10,12,16,0.78)';
          ctx.fillRect(px, fy, pw, 18);
          ctx.fillStyle = isRed ? '#ff4d4f' : '#3d8bff';
          ctx.fillRect(isRed ? px : px + pw - 3, fy, 3, 18);
          ctx.textAlign = 'center';
          ctx.fillStyle = carrier ? '#fde68a' : fl.atBase ? '#cbd5e1' : '#fb923c';
          ctx.fillText(label, px + pw / 2, fy + 9.5);
        }
      }
    } else if (world.mode === 'gungame') {
      const totalTiers = GUN_GAME_LADDER.length;
      const sorted = [...world.players].sort((a, b) => b.gunTier - a.gunTier || b.kills - a.kills);
      const leader = sorted[0];
      const lTier = leader ? Math.min(totalTiers, leader.gunTier + 1) : 1;
      const myTier = local ? Math.min(totalTiers, local.gunTier + 1) : 1;
      ctx.fillStyle = 'rgba(12,14,19,0.86)';
      ctx.fillRect(cx - 134, ty + th + 2, 268, 22);
      ctx.strokeStyle = 'rgba(163,230,53,0.45)';
      ctx.strokeRect(cx - 134, ty + th + 2, 268, 22);
      ctx.font = '700 12.5px "Chakra Petch", sans-serif';
      ctx.fillStyle = '#a3e635';
      ctx.textAlign = 'center';
      const youTxt = myTier >= totalTiers ? 'YOU: FINAL KNIFE!' : `YOU: TIER ${myTier}/${totalTiers}`;
      ctx.fillText(`LEAD: ${leader ? `${leader.name.slice(0, 10)} (T${lTier})` : '—'}  •  ${youTxt}`, cx, ty + th + 13.5);
    } else if (world.mode === 'ffa' || world.mode === 'mirror') {
      const sorted = [...world.players].sort((a, b) => b.kills - a.kills || a.deaths - b.deaths);
      const leader = sorted[0];
      const mine = local?.kills ?? 0;
      ctx.fillStyle = 'rgba(12,14,19,0.82)';
      ctx.fillRect(cx - 108, ty + th + 2, 216, 22);
      ctx.font = '700 13px Rajdhani, sans-serif';
      ctx.fillStyle = '#f5b942';
      ctx.textAlign = 'center';
      ctx.fillText(`LEADER: ${leader ? `${leader.name} (${leader.kills})` : '—'}   •   YOU: ${mine}`, cx, ty + th + 13);

      if (world.mode === 'mirror' && world.mirrorWeapon) {
        const badgeText = `MIRROR: ${mirrorWeaponShortName(world.mirrorWeapon)}`;
        ctx.font = '700 11.5px "Chakra Petch", sans-serif';
        const bw = Math.max(128, Math.ceil(ctx.measureText(badgeText).width) + 22);
        const by = ty + th + 27;
        ctx.fillStyle = 'rgba(10,16,26,0.88)';
        ctx.fillRect(cx - bw / 2, by, bw, 20);
        ctx.strokeStyle = 'rgba(56,189,248,0.65)';
        ctx.lineWidth = 1;
        ctx.strokeRect(cx - bw / 2, by, bw, 20);
        ctx.fillStyle = '#38bdf8';
        ctx.fillRect(cx - bw / 2, by, 3, 20);
        ctx.fillStyle = '#e0f2fe';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(badgeText, cx + 1, by + 10.5);
      }
    } else {
      const activeTotal = world.players.filter((p) => !p.disconnected).length;
      const alive = world.players.filter((p) => p.alive && !p.disconnected).length;
      const waiting = activeTotal < 2;
      ctx.fillStyle = 'rgba(12,14,19,0.82)';
      ctx.fillRect(cx - 88, ty + th + 2, 176, 22);
      ctx.font = '700 12.5px "Chakra Petch", sans-serif';
      ctx.fillStyle = waiting ? '#f5b942' : alive <= 2 ? '#ff5c5c' : '#e8eaee';
      ctx.textAlign = 'center';
      ctx.fillText(waiting ? 'WAITING FOR PLAYERS' : `${alive} ALIVE`, cx, ty + th + 13);
    }

    ctx.restore();
  }

  private drawKillFeed(ctx: CanvasRenderingContext2D, cssW: number): void {
    let y = 40;
    const xRight = cssW - 18;
    if (this.kfInteractive) {
      this.kfHitScratch.length = 0;
    }
    const hitRects: KillFeedHitRect[] | null = this.kfInteractive ? this.kfHitScratch : null;
    ctx.save();
    for (const e of this.feed) {
      const alpha = Math.min(1, e.life / 1.0);
      ctx.globalAlpha = alpha;
      const killerTxt = e.killer;
      const victimTxt = e.victim;
      const hsTxt = e.headshot ? ' (HS)' : '';
      ctx.font = '700 13px Rajdhani, sans-serif';
      const kw = ctx.measureText(killerTxt).width;
      const vw = ctx.measureText(victimTxt).width;
      const hsw = hsTxt ? ctx.measureText(hsTxt).width : 0;
      const botTagW = 24;
      const kBotExtra = e.killerIsBot ? botTagW + 4 : 0;
      const vBotExtra = e.victimIsBot ? botTagW + 4 : 0;
      const iconW = 42;
      const pad = 10;
      const w = pad + kw + kBotExtra + 8 + iconW + 8 + vw + vBotExtra + hsw + pad;
      const h = 24;
      const x = xRight - w;

      ctx.fillStyle = 'rgba(12,14,19,0.78)';
      ctx.fillRect(x, y, w, h);
      ctx.fillStyle = e.headshot ? '#ff4d4f' : 'rgba(255,255,255,0.18)';
      ctx.fillRect(xRight - 2, y, 2, h);

      const drawMicroBotTag = (bx: number, by: number) => {
        ctx.fillStyle = 'rgba(30,41,59,0.85)';
        ctx.fillRect(bx, by - 6, botTagW, 12);
        ctx.strokeStyle = 'rgba(148,163,184,0.45)';
        ctx.lineWidth = 0.8;
        ctx.strokeRect(bx, by - 6, botTagW, 12);
        ctx.font = '700 8px "Chakra Petch", sans-serif';
        ctx.fillStyle = '#94a3b8';
        ctx.textAlign = 'center';
        ctx.fillText('BOT', bx + botTagW / 2, by + 0.5);
        ctx.font = '700 13px Rajdhani, sans-serif';
        ctx.textAlign = 'left';
      };

      ctx.textBaseline = 'middle';
      ctx.textAlign = 'left';
      let cx = x + pad;
      if (hitRects && killerTxt !== 'LAVA') {
        hitRects.push({
          x: Math.round(cx - 2),
          y: Math.round(y),
          w: Math.round(kw + kBotExtra + 4),
          h,
          playerId: e.killerId,
          name: killerTxt,
          isBot: e.killerIsBot,
        });
      }
      ctx.fillStyle = e.killer === 'LAVA' ? '#ff8a24' : e.killerTeam ? TEAM_COLORS[e.killerTeam] : '#f5b942';
      ctx.fillText(killerTxt, cx, y + h / 2 + 0.5);
      cx += kw;
      if (e.killerIsBot) {
        drawMicroBotTag(cx + 4, y + h / 2);
        cx += kBotExtra;
      }
      cx += 8;

      if (e.cause === 'lava' || e.cause === 'grenade' || e.cause === 'nuke' || e.cause === 'turret') {
        ctx.fillStyle =
          e.cause === 'nuke' ? '#facc15' : e.cause === 'lava' ? '#ff7a2a' : e.cause === 'turret' ? '#f59e0b' : '#fb923c';
        ctx.textAlign = 'center';
        ctx.font = '700 10.5px "Chakra Petch", sans-serif';
        ctx.fillText(
          e.cause === 'nuke' ? '☢ NUKE' : e.cause === 'lava' ? 'LAVA' : e.cause === 'turret' ? 'SENTRY' : 'FRAG',
          cx + iconW / 2,
          y + h / 2 + 0.5,
        );
        ctx.font = '700 13px Rajdhani, sans-serif';
        ctx.textAlign = 'left';
      } else {
        drawWeaponIcon(ctx, e.cause, cx + iconW / 2, y + h / 2, iconW - 4, 14, e.headshot ? '#ffcfcf' : '#e6ebf2');
      }
      cx += iconW + 8;

      if (hitRects && victimTxt) {
        hitRects.push({
          x: Math.round(cx - 2),
          y: Math.round(y),
          w: Math.round(vw + vBotExtra + 4),
          h,
          playerId: e.victimId,
          name: victimTxt,
          isBot: e.victimIsBot,
        });
      }
      ctx.fillStyle = e.victimTeam ? TEAM_COLORS[e.victimTeam] : '#e8eaee';
      ctx.fillText(victimTxt, cx, y + h / 2 + 0.5);
      cx += vw;
      if (e.victimIsBot) {
        drawMicroBotTag(cx + 4, y + h / 2);
        cx += vBotExtra;
      }
      if (hsTxt) {
        ctx.fillStyle = '#ff5254';
        ctx.fillText(hsTxt, cx, y + h / 2 + 0.5);
      }

      y += h + 5;
    }
    ctx.restore();

    if (hitRects) {
      this.syncKillFeedHitOverlay(hitRects);
    }
  }

  private syncKillFeedHitOverlay(rects: KillFeedHitRect[]): void {
    const key = rects.map((r) => `${r.x},${r.y},${r.w},${r.name}`).join('|');
    if (key === this.lastKfHitKey) return;
    this.lastKfHitKey = key;
    this.kfHitLayerEl.innerHTML = '';
    for (const r of rects) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'kf-hit-btn';
      btn.title = `View ${r.name}'s Profile`;
      btn.style.left = `${r.x}px`;
      btn.style.top = `${r.y}px`;
      btn.style.width = `${r.w}px`;
      btn.style.height = `${r.h}px`;
      btn.addEventListener('mousedown', (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        this.onPlayerClick?.({ playerId: r.playerId, name: r.name, isBot: r.isBot });
      });
      this.kfHitLayerEl.appendChild(btn);
    }
  }

  private drawBottomLeft(
    ctx: CanvasRenderingContext2D,
    cssH: number,
    local: Stickman,
    infiniteAmmo: boolean,
    time = 0,
    gp?: GamepadGlyphs,
  ): void {
    const x = 20;
    const y = cssH - 96;
    ctx.save();

    // High-contrast backing strip behind HP & Shield bars (stays sharp on Meadow/Desert/Sandbox)
    const barW = 160;
    const barH = 14;
    const hasSh = local.shield > 0;
    const vitTop = hasSh ? y - 16 : y - 4;
    const vitH = hasSh ? 36 : 22;
    ctx.fillStyle = 'rgba(10,12,18,0.8)';
    ctx.fillRect(x - 4, vitTop, 286, vitH);
    ctx.strokeStyle = 'rgba(255,255,255,0.12)';
    ctx.strokeRect(x - 4, vitTop, 286, vitH);

    // Blue Shield bar (above HP bar when shield > 0)
    if (hasSh) {
      const shRatio = clamp(local.shield / local.maxShield, 0, 1);
      ctx.fillStyle = '#38bdf8';
      ctx.beginPath();
      ctx.moveTo(x + 6, y - 14);
      ctx.lineTo(x + 11, y - 12);
      ctx.lineTo(x + 10, y - 7);
      ctx.lineTo(x + 6, y - 4);
      ctx.lineTo(x + 2, y - 7);
      ctx.lineTo(x + 1, y - 12);
      ctx.closePath();
      ctx.fill();

      ctx.fillStyle = 'rgba(12,14,19,0.9)';
      ctx.fillRect(x + 20, y - 12, barW, 8);
      ctx.fillStyle = '#38bdf8';
      ctx.fillRect(x + 20, y - 12, barW * shRatio, 8);
      ctx.strokeStyle = 'rgba(125,211,252,0.55)';
      ctx.strokeRect(x + 20, y - 12, barW, 8);

      ctx.font = '700 11.5px "Chakra Petch", sans-serif';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = '#7dd3fc';
      ctx.fillText(`+${Math.ceil(local.shield)} SHIELD`, x + 188, y - 7.5);
    }

    // HP bar row
    const hpRatio = clamp(local.hp / local.maxHp, 0, 1);
    ctx.fillStyle = '#4ade80';
    ctx.fillRect(x, y + 6, 12, 3);
    ctx.fillRect(x + 4.5, y + 1.5, 3, 12);

    ctx.fillStyle = 'rgba(12,14,19,0.85)';
    ctx.fillRect(x + 20, y, barW, barH);
    ctx.fillStyle = hpRatio > 0.55 ? '#45d66b' : hpRatio > 0.25 ? '#f5b942' : '#ff4d4f';
    ctx.fillRect(x + 20, y, barW * hpRatio, barH);
    ctx.strokeStyle = 'rgba(255,255,255,0.2)';
    ctx.strokeRect(x + 20, y, barW, barH);

    ctx.font = '700 15px "Chakra Petch", sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#eef1f5';
    ctx.fillText(`${Math.ceil(local.hp)}/${local.maxHp} HP`, x + 190, y + barH / 2 + 0.5);

    // Weapon slots + ammo panel
    const sy = y + 22;
    const slotH = 54;
    const primaryW = 166;
    const sideW = 50;
    const cur = local.weapon;

    // Main active ammo + kit/tier block with low-ammo pulsing warning
    const isPower = Boolean(cur.def.powerWeapon);
    const lowThresh = cur.def.mag > 0 ? Math.max(isPower && cur.def.id !== 'flamer' ? 1 : 2, Math.ceil(cur.def.mag * 0.25)) : 0;
    const isLowAmmo = !infiniteAmmo && !local.isHoldingGrenade && !cur.isMelee && !cur.reloading && cur.ammo <= lowThresh;
    const lowPulse = isLowAmmo ? 0.55 + 0.45 * Math.sin(time * 12) : 0;

    ctx.fillStyle = isLowAmmo ? `rgba(${cur.ammo === 0 ? '48,12,16' : '38,22,10'},0.92)` : 'rgba(12,14,19,0.9)';
    ctx.fillRect(x, sy, primaryW, slotH);
    ctx.strokeStyle = isLowAmmo
      ? cur.ammo === 0
        ? `rgba(255,77,79,${0.55 + lowPulse * 0.45})`
        : `rgba(245,158,11,${0.5 + lowPulse * 0.45})`
      : isPower && !local.isHoldingGrenade
        ? 'rgba(251,146,60,0.82)'
        : local.gunGame
          ? 'rgba(163,230,53,0.65)'
          : local.mirrorWeapon !== null
            ? 'rgba(56,189,248,0.72)'
            : local.slot === 4
              ? 'rgba(56,189,248,0.65)'
              : local.slot === 3
                ? 'rgba(251,146,60,0.65)'
                : 'rgba(245,185,66,0.45)';
    ctx.strokeRect(x, sy, primaryW, slotH);

    // Subtle weapon-switch draw bar along the top edge of the active panel
    if (local.switchT > 0) {
      const drawDur = local.isHoldingGrenade ? 0.15 : Math.max(0.12, cur.def.draw);
      const drawProg = clamp(1 - local.switchT / drawDur, 0, 1);
      ctx.fillStyle = local.gunGame ? '#a3e635' : isPower ? '#fb923c' : '#f5b942';
      ctx.fillRect(x + 1, sy + 1, (primaryW - 2) * drawProg, 2.5);
    }

    if (isLowAmmo) {
      const tag =
        cur.ammo === 0
          ? isPower
            ? gp
              ? `EMPTY • SWAP [${gp.swap}]`
              : 'EMPTY • SWAP [2/3]'
            : gp
              ? `RELOAD [${gp.reload}]`
              : 'RELOAD [R]'
          : cur.def.id === 'flamer'
            ? 'LOW FUEL'
            : 'LOW AMMO';
      const tagW = cur.ammo === 0 && isPower ? 104 : 68;
      ctx.save();
      ctx.globalAlpha = 0.72 + lowPulse * 0.28;
      ctx.fillStyle = cur.ammo === 0 ? '#ef4444' : '#f59e0b';
      ctx.fillRect(x + 4, sy - 13, tagW, 12);
      ctx.font = '700 9px "Chakra Petch", sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = '#0b0e14';
      ctx.fillText(tag, x + 4 + tagW / 2, sy - 6.5);
      ctx.restore();
    }

    if (local.isHoldingGrenade) {
      const isSmoke = local.slot === 4;
      const gx = x + 32;
      const gy = sy + 24;
      if (isSmoke) {
        ctx.fillStyle = '#334155';
        ctx.fillRect(gx - 7, gy - 11, 14, 22);
        ctx.fillStyle = '#38bdf8';
        ctx.fillRect(gx - 7, gy - 2.5, 14, 5);
      } else {
        ctx.fillStyle = '#3c4c34';
        ctx.beginPath();
        ctx.arc(gx, gy, 10, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#f5b942';
        ctx.fillRect(gx - 7, gy - 2, 14, 4);
      }
      ctx.textAlign = 'right';
      ctx.textBaseline = 'alphabetic';
      ctx.font = '700 16px "Chakra Petch", sans-serif';
      ctx.fillStyle = isSmoke ? '#38bdf8' : '#fb923c';
      ctx.fillText(isSmoke ? `SMOKE ×${local.smokeGrenades}` : `FRAG ×${local.grenades}`, x + primaryW - 10, sy + 26);
      ctx.font = '700 10.5px Rajdhani, sans-serif';
      ctx.fillStyle = '#cbd5e1';
      ctx.fillText(gp ? `${gp.fire} THROW • ${gp.roll} CANCEL` : 'LMB THROW • RMB CANCEL', x + primaryW - 10, sy + 44);
    } else {
      drawWeaponIcon(ctx, cur.def.id, x + 46, sy + 24, 74, 28, 'rich');
      ctx.textAlign = 'right';
      ctx.textBaseline = 'alphabetic';
      if (cur.isMelee) {
        ctx.font = '700 18px "Chakra Petch", sans-serif';
        ctx.fillStyle = '#e8eaee';
        ctx.fillText('MELEE', x + primaryW - 10, sy + 28);
      } else if (infiniteAmmo) {
        ctx.font = '700 28px "Chakra Petch", sans-serif';
        ctx.fillStyle = '#4ade80';
        ctx.fillText('∞', x + primaryW - 10, sy + 30);
      } else if (cur.reloading) {
        ctx.font = '700 13px "Chakra Petch", sans-serif';
        ctx.fillStyle = '#f5b942';
        ctx.fillText('RELOAD', x + primaryW - 10, sy + 28);
      } else if (cur.def.powerWeapon) {
        if (cur.ammo === 0) {
          ctx.font = '700 16px "Chakra Petch", sans-serif';
          ctx.fillStyle = '#ff4d4f';
          ctx.fillText('EMPTY', x + primaryW - 10, sy + 28);
        } else if (cur.def.id === 'flamer') {
          const fuelRatio = clamp(cur.ammo / Math.max(1, cur.def.mag), 0, 1);
          const fbw = 62;
          const fbx = x + primaryW - 10 - fbw;
          const fby = sy + 22;
          ctx.fillStyle = 'rgba(0,0,0,0.6)';
          ctx.fillRect(fbx, fby, fbw, 7);
          ctx.fillStyle = fuelRatio < 0.25 ? '#ef4444' : '#fb923c';
          ctx.fillRect(fbx, fby, fbw * fuelRatio, 7);
          ctx.strokeStyle = 'rgba(251,146,60,0.55)';
          ctx.strokeRect(fbx, fby, fbw, 7);
          ctx.font = '700 12px "Chakra Petch", sans-serif';
          ctx.fillStyle = '#fde68a';
          ctx.fillText(`FUEL ${cur.ammo}%`, x + primaryW - 10, sy + 18);
        } else {
          ctx.font = '700 22px "Chakra Petch", sans-serif';
          ctx.fillStyle = isLowAmmo ? '#fbbf24' : '#fb923c';
          ctx.fillText(`${cur.ammo}`, x + primaryW - 10, sy + 28);
        }
      } else {
        ctx.font = '700 22px "Chakra Petch", sans-serif';
        ctx.fillStyle = cur.ammo === 0 ? '#ff4d4f' : '#ffffff';
        const ammoStr = String(cur.ammo);
        const resStr = local.mirrorWeapon !== null ? ' / ∞' : ` / ${cur.reserve}`;
        const resW = (() => {
          ctx.font = '600 14px "Chakra Petch", sans-serif';
          return ctx.measureText(resStr).width;
        })();
        ctx.font = '600 14px "Chakra Petch", sans-serif';
        ctx.fillStyle = local.mirrorWeapon !== null ? '#38bdf8' : '#8b94a3';
        ctx.fillText(resStr, x + primaryW - 10, sy + 28);
        ctx.font = '700 22px "Chakra Petch", sans-serif';
        ctx.fillStyle = cur.ammo === 0 ? '#ff4d4f' : isLowAmmo ? '#fbbf24' : '#ffffff';
        ctx.fillText(ammoStr, x + primaryW - 10 - resW, sy + 28);
      }
      ctx.font = '700 11px Rajdhani, sans-serif';
      ctx.fillStyle = local.gunGame
        ? '#a3e635'
        : local.mirrorWeapon !== null
          ? '#38bdf8'
          : cur.def.powerWeapon
            ? '#fb923c'
            : '#9aa3b2';
      ctx.textAlign = 'right';
      const subLabel = local.gunGame
        ? `TIER ${Math.min(GUN_GAME_LADDER.length, local.gunTier + 1)}/${GUN_GAME_LADDER.length} • ${cur.def.name.toUpperCase()}`
        : local.mirrorWeapon !== null
          ? `MIRROR • ${mirrorWeaponShortName(local.mirrorWeapon)}`
          : cur.def.powerWeapon
            ? cur.def.name.toUpperCase()
            : `KIT: ${local.kit.name.toUpperCase()}`;
      ctx.fillText(subLabel, x + primaryW - 10, sy + 45);
    }

    // Slot mini-boxes: in FFA Mirror show only the single locked weapon slot; in Gun Game show Tier Weapon + Knife; otherwise all 5
    const labels = ['1', '2', '3', '4', '5'];
    let sx = x + primaryW + 8;
    for (let i = 0; i < 5; i++) {
      if (local.mirrorWeapon !== null) {
        const lockedSlot = local.mirrorWeapon === 'knife' ? 2 : 0;
        if (i !== lockedSlot) continue;
      }
      if (local.gunGame && (i === 1 || i === 3 || i === 4)) continue;
      if (local.gunGame && i === 0 && !local.hasPrimary) continue;
      const active = local.slot === i;
      const primaryDropped = i === 0 && !local.hasPrimary;
      const knifeGone = i === 2 && !local.hasKnife;
      const fragGone = i === 3 && local.grenades <= 0;
      const smokeGone = i === 4 && local.smokeGrenades <= 0;
      const empty = primaryDropped || knifeGone || fragGone || smokeGone;

      ctx.fillStyle = active
        ? i === 4
          ? 'rgba(56,189,248,0.2)'
          : i === 3
            ? 'rgba(251,146,60,0.2)'
            : 'rgba(245,185,66,0.18)'
        : 'rgba(12,14,19,0.78)';
      ctx.fillRect(sx, sy, sideW, slotH);
      ctx.strokeStyle = active
        ? i === 4
          ? '#38bdf8'
          : i === 3
            ? '#fb923c'
            : '#f5b942'
        : empty
          ? 'rgba(255,90,90,0.28)'
          : 'rgba(255,255,255,0.16)';
      ctx.strokeRect(sx, sy, sideW, slotH);

      if (i <= 2) {
        drawWeaponIcon(
          ctx,
          local.weapons[i].def.id,
          sx + sideW / 2,
          sy + 26,
          sideW - 10,
          20,
          empty ? 'rgba(139,148,163,0.28)' : active ? '#ffffff' : '#8b94a3',
        );
      } else if (i === 3) {
        // Frag icon
        ctx.fillStyle = empty ? 'rgba(139,148,163,0.25)' : '#4d6142';
        ctx.beginPath();
        ctx.arc(sx + sideW / 2, sy + 24, 7.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = empty ? 'rgba(139,148,163,0.25)' : '#fb923c';
        ctx.fillRect(sx + sideW / 2 - 5.5, sy + 23, 11, 2.2);
      } else {
        // Smoke canister icon
        ctx.fillStyle = empty ? 'rgba(139,148,163,0.25)' : '#475569';
        ctx.fillRect(sx + sideW / 2 - 5, sy + 16, 10, 15);
        ctx.fillStyle = empty ? 'rgba(139,148,163,0.25)' : '#38bdf8';
        ctx.fillRect(sx + sideW / 2 - 5, sy + 22, 10, 3);
      }

      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.font = '700 10px "Chakra Petch", sans-serif';
      ctx.fillStyle = active ? '#f5b942' : '#7b8494';
      ctx.fillText(labels[i], sx + 4, sy + 3);

      ctx.textAlign = 'center';
      ctx.textBaseline = 'bottom';
      ctx.font = '700 9px Rajdhani, sans-serif';
      if (i === 0 && primaryDropped) {
        ctx.fillStyle = '#ff6b6d';
        ctx.fillText('EMPTY', sx + sideW / 2, sy + slotH - 3);
      } else if (i === 2) {
        ctx.fillStyle = local.hasKnife ? '#4ade80' : '#ff6b6d';
        ctx.fillText(local.hasKnife ? (gp ? gp.melee : 'G / RMB') : 'THROWN', sx + sideW / 2, sy + slotH - 3);
      } else if (i === 3) {
        ctx.fillStyle = local.grenades > 0 ? '#fb923c' : '#64748b';
        ctx.fillText(`FRAG ×${local.grenades}`, sx + sideW / 2, sy + slotH - 3);
      } else if (i === 4) {
        ctx.fillStyle = local.smokeGrenades > 0 ? '#38bdf8' : '#64748b';
        ctx.fillText(`SMOKE ×${local.smokeGrenades}`, sx + sideW / 2, sy + slotH - 3);
      }
      sx += sideW + 5;
    }
    ctx.restore();
  }

  private drawBottomRight(
    ctx: CanvasRenderingContext2D,
    cssW: number,
    cssH: number,
    local: Stickman,
    coins: number,
    gp?: GamepadGlyphs,
  ): void {
    const xRight = cssW - 20;
    const y = cssH - 74;
    ctx.save();

    // High-contrast Strekas & Nuke Streak pill above roll box
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    ctx.font = '700 17px "Chakra Petch", sans-serif';
    const coinText = String(coins);
    const cw = ctx.measureText(coinText).width;
    const showStreak = local.killStreak > 0 && !local.hasNuke;
    const streakTxt = showStreak ? `☢ ${local.killStreak}/5` : '';
    ctx.font = '700 12px "Chakra Petch", sans-serif';
    const sw = showStreak ? ctx.measureText(streakTxt).width + 14 : 0;
    const pillW = cw + 34 + sw;
    const pillX = xRight - pillW;
    const pillY = y - 28;
    ctx.fillStyle = 'rgba(10,12,18,0.82)';
    ctx.fillRect(pillX, pillY, pillW, 22);
    ctx.strokeStyle = 'rgba(245,185,66,0.34)';
    ctx.strokeRect(pillX, pillY, pillW, 22);

    ctx.font = '700 17px "Chakra Petch", sans-serif';
    ctx.fillStyle = '#f5b942';
    ctx.fillText(coinText, xRight - 7, pillY + 11.5);
    drawStrekasBadge(ctx, xRight - cw - 19, pillY + 11, 8);

    if (showStreak) {
      ctx.font = '700 12px "Chakra Petch", sans-serif';
      ctx.fillStyle = local.killStreak >= 4 ? '#facc15' : '#cbd5e1';
      ctx.fillText(streakTxt, xRight - cw - 34, pillY + 11.5);
    }

    // Dodge Roll indicator
    const boxW = 152;
    const boxH = 52;
    const bx = xRight - boxW;
    const ready = local.rollCd <= 0 && !local.rolling;
    const cdTotal = ROLL_CD + 0.38;
    const progress = ready ? 1 : clamp(1 - local.rollCd / cdTotal, 0, 1);

    ctx.fillStyle = 'rgba(12,14,19,0.88)';
    ctx.fillRect(bx, y, boxW, boxH);
    if (!ready) {
      ctx.fillStyle = 'rgba(74,222,128,0.16)';
      ctx.fillRect(bx, y, boxW * progress, boxH);
    }
    ctx.strokeStyle = ready ? 'rgba(74,222,128,0.7)' : 'rgba(255,255,255,0.18)';
    ctx.strokeRect(bx, y, boxW, boxH);

    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.font = '700 14px "Chakra Petch", sans-serif';
    ctx.fillStyle = '#eef1f5';
    ctx.fillText('DODGE ROLL', bx + 12, y + 10);

    ctx.font = '700 12px Rajdhani, sans-serif';
    ctx.fillStyle = ready ? '#4ade80' : '#f5b942';
    ctx.fillText(ready ? `[READY]  ${gp ? gp.roll : 'SHIFT'}` : `${local.rollCd.toFixed(1)}s`, bx + 12, y + 29);

    // Small status dot/chevron
    ctx.fillStyle = ready ? '#4ade80' : '#555d6b';
    ctx.beginPath();
    ctx.arc(xRight - 18, y + boxH / 2, 7, 0, Math.PI * 2);
    ctx.fill();

    // Compact equipment badges (Sentry Turret, Jetpack & Grenades) left of Dodge Roll box
    let badgeX = bx - 8;
    if (local.hasTurret) {
      const bw = 96;
      badgeX -= bw;
      ctx.fillStyle = 'rgba(24,18,10,0.92)';
      ctx.fillRect(badgeX, y, bw, boxH);
      ctx.strokeStyle = '#f59e0b';
      ctx.strokeRect(badgeX, y, bw, boxH);
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.font = '700 12px "Chakra Petch", sans-serif';
      ctx.fillStyle = '#fbbf24';
      ctx.fillText('SENTRY', badgeX + bw / 2, y + 10);
      ctx.font = '700 10px Rajdhani, sans-serif';
      ctx.fillStyle = '#fde68a';
      ctx.fillText(gp ? 'D-PAD ▼' : 'DEPLOY [E]', badgeX + bw / 2, y + 29);
      badgeX -= 8;
    }
    if (local.hasJetpack) {
      const bw = 96;
      badgeX -= bw;
      const hot = local.jetpackOverheated;
      ctx.fillStyle = 'rgba(12,14,19,0.88)';
      ctx.fillRect(badgeX, y, bw, boxH);
      // Subtle heat fill bar inside badge
      if (local.jetpackHeat > 0.01) {
        ctx.fillStyle = hot ? 'rgba(255,77,79,0.32)' : 'rgba(255,174,66,0.22)';
        ctx.fillRect(badgeX, y, bw * local.jetpackHeat, boxH);
      }
      ctx.strokeStyle = hot ? '#ff4d4f' : local.jetpacking ? '#ffae42' : '#22d3ee';
      ctx.strokeRect(badgeX, y, bw, boxH);
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.font = '700 12px "Chakra Petch", sans-serif';
      ctx.fillStyle = hot ? '#ff6b6d' : '#22d3ee';
      ctx.fillText(hot ? 'OVERHEAT' : 'JETPACK', badgeX + bw / 2, y + 10);
      ctx.font = '700 10px Rajdhani, sans-serif';
      ctx.fillStyle = hot ? '#ff8b8d' : local.jetpacking ? '#ffae42' : '#9aa3b2';
      ctx.fillText(hot ? 'COOLING...' : gp ? `HOLD ${gp.jump}` : 'HOLD SPACE', badgeX + bw / 2, y + 29);
      badgeX -= 8;
    }
    if (local.grenades > 0) {
      const bw = 74;
      badgeX -= bw;
      ctx.fillStyle = 'rgba(12,14,19,0.88)';
      ctx.fillRect(badgeX, y, bw, boxH);
      ctx.strokeStyle = '#fb923c';
      ctx.strokeRect(badgeX, y, bw, boxH);
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.font = '700 13px "Chakra Petch", sans-serif';
      ctx.fillStyle = '#fb923c';
      ctx.fillText(`FRAG ×${local.grenades}`, badgeX + bw / 2, y + 10);
      ctx.font = '700 10px Rajdhani, sans-serif';
      ctx.fillStyle = '#9aa3b2';
      ctx.fillText(gp ? `HOLD ${gp.frag}` : 'KEY [C]', badgeX + bw / 2, y + 29);
    }
    ctx.restore();
  }

  private drawCrosshair(ctx: CanvasRenderingContext2D, mx: number, my: number, local: Stickman): void {
    const gap = this.crosshairSpread;
    const len = 7;
    ctx.save();
    ctx.translate(mx, my);

    // Outer subtle dark outline + crisp white ticks
    const drawTicks = (stroke: string, width: number) => {
      ctx.strokeStyle = stroke;
      ctx.lineWidth = width;
      ctx.beginPath();
      ctx.moveTo(-gap - len, 0);
      ctx.lineTo(-gap, 0);
      ctx.moveTo(gap, 0);
      ctx.lineTo(gap + len, 0);
      ctx.moveTo(0, -gap - len);
      ctx.lineTo(0, -gap);
      ctx.moveTo(0, gap);
      ctx.lineTo(0, gap + len);
      ctx.stroke();
    };
    drawTicks('rgba(0,0,0,0.75)', 4);
    drawTicks(local.rolling ? 'rgba(255,100,100,0.6)' : '#f8fafc', 1.8);

    // Center dot
    ctx.fillStyle = local.rolling ? '#ff5555' : '#f5b942';
    ctx.beginPath();
    ctx.arc(0, 0, 1.8, 0, Math.PI * 2);
    ctx.fill();

    // Reload arc
    const w = local.weapon;
    if (w.reloading) {
      const r = gap + len + 7;
      ctx.strokeStyle = 'rgba(0,0,0,0.5)';
      ctx.lineWidth = 3.5;
      ctx.beginPath();
      ctx.arc(0, 0, r, 0, Math.PI * 2);
      ctx.stroke();
      ctx.strokeStyle = '#f5b942';
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.arc(0, 0, r, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * w.reloadProgress);
      ctx.stroke();
    }

    // Hitmarker X
    if (this.hitMarkerT > 0) {
      const a = Math.min(1, this.hitMarkerT / 0.14);
      const col = this.hitMarkerHead || this.hitMarkerKill ? '#ff3b47' : '#ffffff';
      const inner = this.hitMarkerKill ? 5 : 4;
      const outer = this.hitMarkerKill ? 14 : 11;
      ctx.globalAlpha = a;
      ctx.strokeStyle = col;
      ctx.lineWidth = this.hitMarkerHead || this.hitMarkerKill ? 2.6 : 2;
      ctx.beginPath();
      for (const sx of [-1, 1]) {
        for (const sy of [-1, 1]) {
          ctx.moveTo(sx * inner, sy * inner);
          ctx.lineTo(sx * outer, sy * outer);
        }
      }
      ctx.stroke();
    }

    ctx.restore();
  }

  // ==================== DOM End-of-Round / Pause ====================
  showEndOverlay(
    world: World,
    result: MatchResult,
    localId: number,
    coins: CoinBreakdown,
    cb: EndOverlayCallbacks,
    netRole: 'offline' | 'host' | 'client' = 'offline',
    autoNextSec = 0,
    quickKit?: { current: KitId; unlocked: KitId[] },
    mapVote?: MapVoteInit,
    weaponVote?: WeaponVoteInit,
  ): void {
    this.hideModal();
    const isOnline = netRole === 'host' || netRole === 'client';
    const isOnlineClient = netRole === 'client';
    const wrap = document.createElement('div');
    wrap.className = 'modal-backdrop';

    const titleClass = result.winnerTeam === 1 ? 'red' : result.winnerTeam === 2 ? 'blue' : 'gold';
    const isGunGame = world.mode === 'gungame';
    const sorted = isGunGame
      ? [...world.players].sort((a, b) => b.gunTier - a.gunTier || b.kills - a.kills || a.deaths - b.deaths)
      : [...world.players].sort((a, b) => b.kills - a.kills || a.deaths - b.deaths || b.damageDealt - a.damageDealt);
    const mvp = world.get(result.mvpId) ?? sorted[0];
    const totalTiers = GUN_GAME_LADDER.length;

    const rows = sorted
      .map((p) => {
        const kd = (p.kills / Math.max(1, p.deaths)).toFixed(2);
        const dot =
          world.mode === 'tdm' || world.mode === 'ctf'
            ? `<span class="team-dot" style="background:${TEAM_COLORS[p.team]}"></span>`
            : `<span class="team-dot" style="background:${p.skin.color}"></span>`;
        const isMe = p.id === localId;
        const isMvp = mvp && p.id === mvp.id;
        const botPill = p.isBot ? ' <span class="bot-tag">BOT</span>' : '';
        return `<tr class="${isMe ? 'me' : ''}">
          <td>${dot}<span class="clickable-name" data-prof-pid="${p.id}" data-prof-name="${escapeHtml(p.name)}" data-prof-bot="${p.isBot ? '1' : '0'}" title="View Profile">${renderStyledNameHtml(p.name, p.isAdmin)}</span>${botPill}${isMvp ? ' <span style="color:#f5b942;font-size:11px;margin-left:4px;">MVP</span>' : ''}</td>
          ${isGunGame ? `<td class="num" style="color:#a3e635;font-weight:700;">${Math.min(totalTiers, p.gunTier + 1)}/${totalTiers}</td>` : ''}
          <td class="num">${p.kills}</td>
          <td class="num">${p.deaths}</td>
          <td class="num">${p.headshots}</td>
          <td class="num">${kd}</td>
        </tr>`;
      })
      .join('');

    const isMirror = world.mode === 'mirror';
    const scoreSub =
      world.mode === 'tdm' || world.mode === 'ctf'
        ? `RED ${world.match.teamScore[1]} — ${world.match.teamScore[2]} BLUE${world.mode === 'ctf' ? ' • CAPTURE THE FLAG' : ''}`
        : world.mode === 'gungame'
          ? `GUN GAME • ${totalTiers}-TIER LADDER`
          : isMirror
            ? `FFA MIRROR • ${mirrorWeaponShortName(world.mirrorWeapon ?? 'ar')}`
            : world.mode === 'ffa'
              ? 'DEATHMATCH'
              : 'LAST MAN STANDING';

    const diffBadgeHtml =
      coins.botDifficulty && coins.rewardMult !== undefined
        ? `<span class="end-diff-badge diff-${coins.botDifficulty}" title="Match XP &amp; Strekas scaled by Bot Difficulty">${coins.botDifficulty.toUpperCase()} ${coins.rewardMult}×</span>`
        : '';

    const breakdownHtml = coins.spectated
      ? `<div class="coin-breakdown">
          <span style="color:#94a3b8;">SPECTATED — 0 match rewards (you will auto-join as a player next match)</span>
          <span class="total" style="display:inline-flex;align-items:center;gap:6px;">${strekasIconSvg(16)} +0 STREKAS</span>
        </div>`
      : `<div class="coin-breakdown">
          ${diffBadgeHtml}
          <span>Time Played (${coins.activeSec}s) <b>+${coins.timeCoins}</b></span>
          <span>Kills (${coins.kills}) <b>+${coins.killCoins}</b></span>
          <span>Headshots (${coins.headshots}) <b>+${coins.headshotCoins}</b></span>
          <span>K/D Bonus (${coins.kdRatio.toFixed(2)}) <b>+${coins.kdBonus}</b></span>
          <span>Win Bonus <b>+${coins.winBonus}</b></span>
          ${coins.xpEarned ? `<span>XP <b style="color:#60a5fa">+${coins.xpEarned}${coins.levelsGained ? ` (LV. ${coins.newLevel}!)` : ''}</b></span>` : ''}
          <span class="total" style="display:inline-flex;align-items:center;gap:6px;">${strekasIconSvg(16)} TOTAL +${coins.total} STREKAS</span>
        </div>${
          coins.levelsGained && coins.levelsGained > 0
            ? `<div class="end-levelup-banner">★ LEVEL UP! LV. ${coins.newLevel} &nbsp;•&nbsp; +${coins.levelUpStrekas ?? 0} STREKAS</div>`
            : ''
        }${
          coins.invalidReason
            ? `<div style="margin-top:-6px;margin-bottom:6px;font-size:11.5px;color:#fbbf24;text-align:center;">${escapeHtml(coins.invalidReason)}</div>`
            : coins.isBotOnly
              ? `<div style="margin-top:-6px;margin-bottom:6px;font-size:11px;color:#94a3b8;text-align:center;">Solo Bot Match (${coins.botDifficulty ? `${coins.botDifficulty.toUpperCase()} ${coins.rewardMult}× XP &amp; Strekas` : '50% Strekas'} • Daily Mission progress intact • Play PvP for full Strekas &amp; Win Bonus)</div>`
              : ''
        }`;

    const weaponVoteHtml = weaponVote
      ? `<div class="mv-panel wv-panel">
          <div class="mv-head">
            <div class="mv-head-left">
              <span class="mv-title wv-title">NEXT WEAPON VOTE</span>
              <span class="mv-summary" data-wvote-summary>Pick next mirrored weapon</span>
            </div>
            <span class="wv-prev-pill">JUST PLAYED: ${escapeHtml(mirrorWeaponShortName(weaponVote.currentWeapon))}</span>
          </div>
          <div class="wv-grid" data-wvote-grid></div>
        </div>`
      : '';

    const voteSectionHtml = mapVote
      ? (() => {
          const cardsHtml = MAP_LIST.map((m, idx) => {
            const isLast = m.id === mapVote.currentMap;
            const disabled = !mapVote.canVote || (mapVote.mode === 'ctf' && m.id === 'sandbox');
            const accent = MAP_VOTE_ACCENT[m.id] ?? '#f5b942';
            const badgeHtml =
              mapVote.mode === 'ctf' && m.id === 'sandbox'
                ? `<span class="mv-pill muted">NO CTF</span>`
                : isLast
                  ? `<span class="mv-pill last">LAST PLAYED</span>`
                  : `<span class="mv-pill">${escapeHtml(m.tag)}</span>`;
            return `<button type="button" class="mv-card ${isLast ? 'is-last' : ''} ${m.id === 'random' ? 'is-random' : ''}" data-vote-map="${m.id}" style="--mv-accent:${accent}" ${disabled ? 'disabled' : ''}>
              <div class="mv-fill" data-vote-bar></div>
              <div class="mv-top">
                <span class="mv-key">${idx + 1}</span>
                <span class="mv-name">${escapeHtml(m.name)}</span>
                <span class="mv-count" data-vote-count></span>
              </div>
              <div class="mv-bot">${badgeHtml}</div>
            </button>`;
          }).join('');

          return `<div class="mv-panel">
            <div class="mv-head">
              <div class="mv-head-left">
                <span class="mv-title">NEXT MAP VOTE</span>
                <span class="mv-summary" data-vote-summary>Click or press 1–9 to vote</span>
              </div>
              <span class="mv-timer" data-end-countdown>${autoNextSec > 0 ? `NEXT MATCH IN ${autoNextSec}s` : 'STARTING...'}</span>
            </div>
            <div class="mv-grid">${cardsHtml}</div>
          </div>`;
        })()
      : autoNextSec > 0
        ? `<div class="end-countdown-bar" data-end-countdown style="margin:6px 0 8px;padding:7px 12px;border-radius:6px;background:rgba(245,185,66,0.12);border:1px solid rgba(245,185,66,0.45);color:#fde68a;font-family:var(--font-display);font-size:13px;font-weight:700;letter-spacing:0.1em;text-align:center;">NEXT MATCH IN ${autoNextSec}s...</div>`
        : '';

    wrap.innerHTML = `
      <div class="modal-card ${mapVote ? 'end-modal-card' : ''}">
        <div class="end-banner">
          <div class="end-title ${titleClass}">${escapeHtml(result.title)}</div>
          <div class="end-sub">${scoreSub} • ${escapeHtml(world.map.name)}</div>
        </div>
        ${
          mvp
            ? `<div class="mvp-strip">
                <div><span class="mvp-badge">MVP</span><span class="clickable-name" data-prof-pid="${mvp.id}" data-prof-name="${escapeHtml(mvp.name)}" data-prof-bot="${mvp.isBot ? '1' : '0'}" title="View Profile">${escapeHtml(mvp.name)}</span></div>
                <div>${mvp.kills} K / ${mvp.deaths} D / ${mvp.headshots} HS</div>
              </div>`
            : ''
        }
        <table class="scoreboard">
          <thead>
            <tr>
              <th>Player</th>
              ${isGunGame ? '<th class="num">Tier</th>' : ''}
              <th class="num">Kills</th>
              <th class="num">Deaths</th>
              <th class="num">HS</th>
              <th class="num">K/D</th>
            </tr>
          </thead>
          <tbody>${rows}</tbody>
        </table>
        ${breakdownHtml}
        ${
          isOnline && quickKit && !isGunGame && !isMirror && cb.onQuickKitChange
            ? `<div class="end-kit-row">
                <label for="endKitSel">Next Match Kit</label>
                <select id="endKitSel" class="dev-select">
                  ${KITS.filter((k) => quickKit.unlocked.includes(k.id))
                    .map((k) => `<option value="${k.id}" ${k.id === quickKit.current ? 'selected' : ''}>${escapeHtml(k.name)} (${escapeHtml(k.role)})</option>`)
                    .join('')}
                </select>
              </div>`
            : ''
        }
        ${weaponVoteHtml}
        ${voteSectionHtml}
        <div class="modal-actions">
          <button class="btn-secondary" data-act="lobby" style="flex:0 0 auto;padding:9px 18px;">${netRole === 'host' ? 'Return to Room' : isOnlineClient ? 'Back to Lobby' : 'Lobby'}</button>
          ${
            !isOnlineClient
              ? `<button class="play-btn" data-act="again" style="padding:9px 26px;font-size:15px;">⚡ Force Start</button>`
              : ''
          }
        </div>
      </div>
    `;

    wrap.querySelectorAll<HTMLElement>('[data-prof-name]').forEach((el) => {
      el.addEventListener('click', (e) => {
        e.stopPropagation();
        const pid = el.dataset.profPid !== undefined ? Number(el.dataset.profPid) : undefined;
        this.onPlayerClick?.({
          playerId: Number.isFinite(pid) ? pid : undefined,
          name: el.dataset.profName || '',
          isBot: el.dataset.profBot === '1',
        });
      });
    });

    const kitSel = wrap.querySelector<HTMLSelectElement>('#endKitSel');
    kitSel?.addEventListener('change', () => {
      cb.onQuickKitChange?.(kitSel.value as KitId);
    });

    if (!isOnlineClient) {
      wrap.querySelector('[data-act="again"]')?.addEventListener('click', () => {
        cb.onPlayAgain();
      });
    }
    wrap.querySelector('[data-act="lobby"]')?.addEventListener('click', () => {
      this.hideModal();
      cb.onLobby();
    });

    this.overlay.appendChild(wrap);
    this.modalEl = wrap;
    this.endCountdownEl = wrap.querySelector<HTMLElement>('[data-end-countdown]');
    this.lastEndCountdownShown = autoNextSec;

    if (weaponVote) {
      this.weaponVoteGridEl = wrap.querySelector<HTMLElement>('[data-wvote-grid]');
      this.weaponVoteSummaryEl = wrap.querySelector<HTMLElement>('[data-wvote-summary]');
      this.weaponVoteCanVote = weaponVote.canVote;
      this.weaponVoteCb = weaponVote.onVote;
      this.weaponVoteOptionsKey = '';
      this.updateWeaponVoteUI(weaponVote.options, weaponVote.counts, weaponVote.localVote, weaponVote.totalVoters, null);
    }

    if (mapVote) {
      this.mapVoteCards.clear();
      this.mapVoteOrder = [];
      this.mapVoteSummaryEl = wrap.querySelector<HTMLElement>('[data-vote-summary]');
      this.mapVoteCanVote = mapVote.canVote;
      this.mapVoteCb = mapVote.onVote;
      this.mapVoteFocusIdx = -1;

      wrap.querySelectorAll<HTMLButtonElement>('[data-vote-map]').forEach((btn) => {
        const id = btn.dataset.voteMap as MapId;
        this.mapVoteCards.set(id, btn);
        if (!btn.disabled) this.mapVoteOrder.push(id);
        btn.addEventListener('click', () => {
          if (btn.disabled || !this.mapVoteCanVote) return;
          this.mapVoteFocusIdx = this.mapVoteOrder.indexOf(id);
          this.applyMapVoteFocusVisual();
          this.mapVoteCb?.(id);
        });
      });

      this.updateMapVoteUI(mapVote.counts, mapVote.localVote, mapVote.totalVoters, null);

      if (mapVote.canVote) {
        this.mapVoteKeyHandler = (e: KeyboardEvent) => {
          const target = e.target as HTMLElement | null;
          if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')) {
            return;
          }
          if (e.key >= '1' && e.key <= '9') {
            const idx = Number(e.key) - 1;
            const meta = MAP_LIST[idx];
            if (meta) {
              const btn = this.mapVoteCards.get(meta.id);
              if (btn && !btn.disabled) {
                e.preventDefault();
                this.mapVoteFocusIdx = this.mapVoteOrder.indexOf(meta.id);
                this.applyMapVoteFocusVisual();
                this.mapVoteCb?.(meta.id);
              }
            }
            return;
          }
          if (e.key === 'ArrowRight') {
            e.preventDefault();
            this.moveMapVoteFocus(1);
          } else if (e.key === 'ArrowLeft') {
            e.preventDefault();
            this.moveMapVoteFocus(-1);
          } else if (e.key === 'ArrowDown') {
            e.preventDefault();
            this.moveMapVoteFocus(3);
          } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            this.moveMapVoteFocus(-3);
          } else if ((e.key === 'Enter' || e.key === ' ') && this.mapVoteFocusIdx >= 0) {
            e.preventDefault();
            this.confirmMapVoteFocus();
          }
        };
        window.addEventListener('keydown', this.mapVoteKeyHandler);
      }
    }
  }

  get isMapVoteOpen(): boolean {
    return this.modalEl !== null && this.mapVoteCards.size > 0;
  }

  moveMapVoteFocus(delta: number): void {
    const n = this.mapVoteOrder.length;
    if (n === 0 || !this.mapVoteCanVote) return;
    if (this.mapVoteFocusIdx < 0) {
      this.mapVoteFocusIdx = delta >= 0 ? 0 : n - 1;
    } else {
      this.mapVoteFocusIdx = ((this.mapVoteFocusIdx + delta) % n + n) % n;
    }
    this.applyMapVoteFocusVisual();
  }

  confirmMapVoteFocus(): void {
    if (!this.mapVoteCanVote || this.mapVoteFocusIdx < 0 || this.mapVoteFocusIdx >= this.mapVoteOrder.length) return;
    const id = this.mapVoteOrder[this.mapVoteFocusIdx];
    this.mapVoteCb?.(id);
  }

  private applyMapVoteFocusVisual(): void {
    const focusedId = this.mapVoteFocusIdx >= 0 ? this.mapVoteOrder[this.mapVoteFocusIdx] : null;
    for (const [id, btn] of this.mapVoteCards) {
      btn.classList.toggle('mv-focused', id === focusedId);
    }
  }

  updateMapVoteUI(
    counts: Partial<Record<MapId, number>>,
    localVote: MapId | null,
    totalVoters: number,
    winningMap?: PlayableMapId | null,
  ): void {
    if (this.mapVoteCards.size === 0) return;
    let totalCast = 0;
    let maxVotes = 0;
    for (const id of this.mapVoteCards.keys()) {
      const c = counts[id] ?? 0;
      totalCast += c;
      if (c > maxVotes) maxVotes = c;
    }
    const denom = Math.max(1, totalVoters, totalCast);

    for (const [id, btn] of this.mapVoteCards) {
      const c = counts[id] ?? 0;
      const pct = c > 0 ? Math.min(100, Math.round((c / denom) * 100)) : 0;
      const isLeading = maxVotes > 0 && c === maxVotes;
      btn.classList.toggle('voted', localVote === id);
      btn.classList.toggle('leading', isLeading);
      btn.classList.toggle('winner', winningMap != null && id === winningMap);
      const countEl = btn.querySelector<HTMLElement>('[data-vote-count]');
      if (countEl) {
        countEl.textContent = c > 0 ? `${c}` : '';
        countEl.classList.toggle('has-votes', c > 0);
      }
      const barEl = btn.querySelector<HTMLElement>('[data-vote-bar]');
      if (barEl) {
        barEl.style.width = `${pct}%`;
      }
    }

    if (this.mapVoteSummaryEl) {
      if (winningMap) {
        const winMeta = MAP_LIST.find((m) => m.id === winningMap);
        this.mapVoteSummaryEl.textContent = `LOCKED: ${(winMeta?.name ?? winningMap).toUpperCase()}`;
        this.mapVoteSummaryEl.classList.add('locked');
      } else {
        this.mapVoteSummaryEl.classList.remove('locked');
        this.mapVoteSummaryEl.textContent =
          totalCast > 0
            ? `${totalCast} / ${Math.max(totalCast, totalVoters)} voted`
            : this.mapVoteCanVote
              ? 'Click, press 1–9, or use D-Pad to vote'
              : 'Spectating — waiting for map vote';
      }
    }
  }

  updateWeaponVoteUI(
    options: readonly WeaponId[],
    counts: Partial<Record<WeaponId, number>>,
    localVote: WeaponId | null,
    totalVoters: number,
    winningWeapon?: WeaponId | null,
  ): void {
    if (!this.weaponVoteGridEl || options.length === 0) return;
    const optKey = options.join(',');
    if (optKey !== this.weaponVoteOptionsKey) {
      this.weaponVoteOptionsKey = optKey;
      this.weaponVoteCards.clear();
      this.weaponVoteGridEl.innerHTML = '';
      for (const wid of options) {
        const def = WEAPONS[wid];
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'mv-card wv-card';
        btn.dataset.voteWeapon = wid;
        btn.disabled = !this.weaponVoteCanVote;
        btn.innerHTML = `
          <div class="mv-fill wv-fill" data-wvote-bar></div>
          <div class="wv-top">
            <canvas class="wv-icon" width="76" height="26"></canvas>
            <span class="mv-count" data-wvote-count></span>
          </div>
          <div class="wv-bot">
            <span class="mv-name">${escapeHtml(mirrorWeaponShortName(wid))}</span>
            <span class="mv-pill">${escapeHtml(def.kind.toUpperCase())}</span>
          </div>
        `;
        const cvs = btn.querySelector<HTMLCanvasElement>('.wv-icon');
        if (cvs) {
          const c2d = cvs.getContext('2d');
          if (c2d) drawWeaponIcon(c2d, wid, 38, 13, 66, 22, 'rich');
        }
        btn.addEventListener('click', () => {
          if (btn.disabled || !this.weaponVoteCanVote) return;
          this.weaponVoteCb?.(wid);
        });
        this.weaponVoteGridEl.appendChild(btn);
        this.weaponVoteCards.set(wid, btn);
      }
    }

    let totalCast = 0;
    let maxVotes = 0;
    for (const id of this.weaponVoteCards.keys()) {
      const c = counts[id] ?? 0;
      totalCast += c;
      if (c > maxVotes) maxVotes = c;
    }
    const denom = Math.max(1, totalVoters, totalCast);

    for (const [id, btn] of this.weaponVoteCards) {
      const c = counts[id] ?? 0;
      const pct = c > 0 ? Math.min(100, Math.round((c / denom) * 100)) : 0;
      const isLeading = maxVotes > 0 && c === maxVotes;
      btn.classList.toggle('voted', localVote === id);
      btn.classList.toggle('leading', isLeading);
      btn.classList.toggle('winner', winningWeapon != null && id === winningWeapon);
      const countEl = btn.querySelector<HTMLElement>('[data-wvote-count]');
      if (countEl) {
        countEl.textContent = c > 0 ? `${c}` : '';
        countEl.classList.toggle('has-votes', c > 0);
      }
      const barEl = btn.querySelector<HTMLElement>('[data-wvote-bar]');
      if (barEl) barEl.style.width = `${pct}%`;
    }

    if (this.weaponVoteSummaryEl) {
      if (winningWeapon) {
        this.weaponVoteSummaryEl.textContent = `LOCKED: ${mirrorWeaponShortName(winningWeapon)}`;
        this.weaponVoteSummaryEl.classList.add('locked');
      } else {
        this.weaponVoteSummaryEl.classList.remove('locked');
        this.weaponVoteSummaryEl.textContent =
          totalCast > 0
            ? `${totalCast} / ${Math.max(totalCast, totalVoters)} voted`
            : this.weaponVoteCanVote
              ? 'Click a weapon for the next match'
              : 'Spectating — waiting for weapon vote';
      }
    }
  }

  updateEndCountdown(secsLeft: number): void {
    if (!this.endCountdownEl) return;
    const clamped = Math.max(0, Math.ceil(secsLeft));
    if (clamped === this.lastEndCountdownShown) return;
    this.lastEndCountdownShown = clamped;
    this.endCountdownEl.textContent = clamped > 0 ? `NEXT MATCH IN ${clamped}s` : 'STARTING NEXT MATCH...';
  }

  showPauseOverlay(
    cb: { onResume: () => void; onRestart: () => void; onLobby: () => void },
    netRole: 'offline' | 'host' | 'client' = 'offline',
  ): void {
    this.hideModal();
    const wrap = document.createElement('div');
    wrap.className = 'modal-backdrop';
    const lobbyLabel =
      netRole === 'client' ? 'Leave Room' : netRole === 'host' ? 'Return to Room' : 'Back to Lobby';
    wrap.innerHTML = `
      <div class="modal-card" style="width:min(380px,90vw);text-align:center;">
        <div class="end-title gold" style="font-size:32px;">${netRole === 'offline' ? 'PAUSED' : 'MATCH MENU'}</div>
        <div class="modal-actions" style="flex-direction:column;gap:8px;margin-top:6px;">
          <button class="play-btn" data-act="resume" style="width:100%;padding:11px;font-size:17px;">Resume</button>
          ${netRole === 'offline' ? '<button class="btn-secondary" data-act="restart" style="padding:10px;">Restart Round</button>' : ''}
          <button class="btn-secondary" data-act="lobby" style="padding:10px;">${lobbyLabel}</button>
        </div>
      </div>
    `;
    wrap.querySelector('[data-act="resume"]')?.addEventListener('click', () => {
      this.hideModal();
      cb.onResume();
    });
    wrap.querySelector('[data-act="restart"]')?.addEventListener('click', () => {
      this.hideModal();
      cb.onRestart();
    });
    wrap.querySelector('[data-act="lobby"]')?.addEventListener('click', () => {
      this.hideModal();
      cb.onLobby();
    });
    this.overlay.appendChild(wrap);
    this.modalEl = wrap;
  }

  hideModal(): void {
    if (this.mapVoteKeyHandler) {
      window.removeEventListener('keydown', this.mapVoteKeyHandler);
      this.mapVoteKeyHandler = null;
    }
    this.mapVoteCards.clear();
    this.mapVoteOrder = [];
    this.mapVoteSummaryEl = null;
    this.mapVoteFocusIdx = -1;
    this.mapVoteCanVote = false;
    this.mapVoteCb = null;
    this.weaponVoteCards.clear();
    this.weaponVoteGridEl = null;
    this.weaponVoteSummaryEl = null;
    this.weaponVoteCanVote = false;
    this.weaponVoteCb = null;
    this.weaponVoteOptionsKey = '';
    if (this.modalEl) {
      this.modalEl.remove();
      this.modalEl = null;
    }
    this.endCountdownEl = null;
    this.lastEndCountdownShown = -1;
  }
}

function pingColor(isHost: boolean, pingMs: number): string {
  if (isHost || pingMs < 50) return '#4ade80';
  if (pingMs <= 100) return '#fbbf24';
  return '#f87171';
}

function transportTooltip(transport: TransportMode, isHost: boolean): string {
  const modeLabel = transport === 'p2p' ? 'P2P (WebRTC)' : 'RELAY (Socket.io)';
  return isHost ? `Host • Transport: ${modeLabel}` : `Transport: ${modeLabel}`;
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export type { GameMode };
