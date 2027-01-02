import type { AimAssistMode, ControllerBrand } from '../core/GamepadInput';
import {
  createPresetGraphics,
  detectGraphicsPreset,
  type ClothSetting,
  type DecalsSetting,
  type GraphicsPreset,
  type ParticlesSetting,
  type RagdollLimitSetting,
  type ResolutionScaleSetting,
} from '../core/PerfGovernor';
import { MODE_INFO, type BotDifficulty, type GameMode, type KitId, type MapId } from '../core/types';
import {
  buyMarketListing,
  cancelPlayerListing,
  ensureMarketListings,
  getMarketRefreshStatus,
  getQuicksellQuote,
  listPlayerSkin,
  openContrabandCrate,
  recordQuicksell,
  rollRouletteDecoyDrop,
  simulateMarketSales,
  syncMarketListings,
  type CrateDrop,
} from '../data/contraband';
import { KITS, getKit } from '../data/kits';
import {
  DEFAULT_SKIN,
  RARITY_META,
  SKIN_ITEMS,
  getSkinById,
  isAnimatedRainbowValue,
  isFullFaceMask,
  isMythicValue,
  resolveSkinColor,
  skinSwatchStyle,
  type BackGear,
  type HeadGear,
  type Rarity,
  type SkinCategory,
  type SkinLoadout,
  type VisorGear,
} from '../data/skins';
import { getMissionDef } from '../data/missions';
import {
  CONTRABAND_CRATE_PRICE,
  levelUpStrekasReward,
  type LevelUpResult,
  type Profile,
} from '../data/storage';
import { BackGearSim } from '../entities/BackGear';
import { computePose, drawBlondeBackHair, drawStickman, drawStickmanMask } from '../entities/Stickman';
import { WEAPONS, drawWeaponIcon } from '../entities/Weapon';
import { CTF_MAPS, MAP_LIST, PLAYABLE_MAPS } from '../maps/MapBase';
import { isValidRoomCode } from '../net/NetAdapter';
import type { NetworkClient, OnlineRoom, PublicRoomSummary } from '../network/NetworkClient';
import { isAdminAccount, renderStyledNameHtml } from '../services/admin';
import { flushCloudProfileSync, type AccountSummary, type FriendshipsBundle } from '../services/supabase';
import type { ChatMessage } from './Chat';
import { SocialPanel } from './SocialPanel';
import { drawStrekasBadge, strekasIconSvg } from './StrekasIcon';

export interface MenuCallbacks {
  onPlay: () => void;
  onStartOnline: () => void;
  onToggleMute: () => boolean;
  onAudioSettingsChange: () => void;
  onPerfModeChange?: () => void;
  onAnnouncerPreview: () => void;
  onUiSound: () => void;
  onCoinSound: () => void;
  onRouletteTick: (progress: number) => void;
  onCrateReveal: (rarity: Rarity) => void;
  onOpenAdmin?: () => void;
  onOpenInbox?: () => void;
  onIdentityChanged?: () => void;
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

const ROULETTE_TOTAL_CARDS = 46;
const ROULETTE_WIN_INDEX = 37;
const ROULETTE_CARD_W = 114;
const ROULETTE_CARD_GAP = 8;
const ROULETTE_PITCH = ROULETTE_CARD_W + ROULETTE_CARD_GAP;
const ROULETTE_DURATION_MS = 4050;

type MenuTab = 'kits' | 'crates' | 'collection' | 'market' | 'profile' | 'friends';
type MarketSubTab = 'owned' | 'market' | 'listings' | 'history';

/**
 * Main Menu / Lobby overlay:
 * - Logo, XP/Level bar, coins, mode & map selectors
 * - Tabs: Loadout Kits, Contraband Crates, Skin Collection, Black Market ("Contrabando")
 * - Private Room (Code) stub ready for Phase 2 Socket.io networking
 */
export class Menu {
  private overlay: HTMLElement;
  private profile: Profile;
  private net: NetworkClient;
  private cb: MenuCallbacks;
  private root: HTMLElement | null = null;
  private tab: MenuTab = 'kits';
  private roomMsg = 'Browse public rooms, host your own, or join by code.';
  private roomCodeInput = '';
  private roomBusy = false;
  private waitingRoomOpen = false;
  private serverBrowserOpen = false;
  private publicRooms: PublicRoomSummary[] = [];
  private browserLoading = false;
  private browserError = '';
  private roomChatLog: ChatMessage[] = [];
  private roomChatDraft = '';
  private movedBanner = '';
  private copiedCodeFlash = false;
  private settingsOpen = false;
  private controlsTab: 'kbm' | 'gamepad' = 'kbm';
  private gamepadConnected = false;
  private gamepadBrand: ControllerBrand = 'generic';
  private gamepadName = '';
  private pendingSpectateRoom: OnlineRoom | null = null;
  private previewRaf = 0;
  private previewT = 0;
  private previewBackSim = new BackGearSim();
  private marketPreviewSkinId: string | null = null;

  // CS-style horizontal crate roulette & reveal state
  private openingCrate = false;
  private crateSyncWarning = '';
  private lastDrop: CrateDrop | null = null;
  private rouletteItems: CrateDrop[] = [];
  private rouletteJitter = 0;
  private rouletteRaf = 0;

  // Black Market state
  private marketSubTab: MarketSubTab = 'market';
  private marketMsg = '';
  private marketSaleToast = '';
  private inboxUnreadCount = 0;
  private inboxToast = '';
  private inboxToastTimer = 0;
  private levelUpToast = '';
  private levelUpToastTimer = 0;
  private marketTimer = 0;
  private sellPriceDraft: Record<string, string> = {};
  private social: SocialPanel;

  constructor(overlay: HTMLElement, profile: Profile, net: NetworkClient, cb: MenuCallbacks) {
    this.overlay = overlay;
    this.profile = profile;
    this.net = net;
    this.cb = cb;
    this.social = new SocialPanel(profile, net, {
      onRender: () => {
        if (this.visible) this.render();
      },
      onUiSound: () => this.cb.onUiSound(),
      onAccountChanged: () => {
        ensureMarketListings(this.profile);
        this.syncLobbyPresence();
        this.cb.onIdentityChanged?.();
      },
      onOpenPlayerProfile: (target) => {
        this.cb.onOpenPlayerProfile?.(target);
      },
    });
    void this.social.init().then(() => {
      this.syncLobbyPresence();
      this.cb.onIdentityChanged?.();
    });
  }

  private syncLobbyPresence(): void {
    this.net.syncLobbyClient({
      callsign: this.profile.data.name || 'Player_1',
      isGuest: this.profile.isGuest,
      guestId: this.profile.guestId,
      level: this.profile.level,
      kit: this.profile.data.kit,
      skin: { ...this.profile.data.equipped },
    });
  }

  getAccount(): AccountSummary | null {
    return this.social.account;
  }

  getFriendships(): FriendshipsBundle {
    return this.social.friends;
  }

  isUserOnline(userId: string): boolean {
    return this.social.onlineUserIds.has(userId);
  }

  refreshFriends(): Promise<void> {
    return this.social.refreshFriends();
  }

  isAdmin(): boolean {
    return isAdminAccount(this.social.account, this.profile.isGuest);
  }

  getFreshAccessToken(): Promise<string> {
    return this.social.getFreshAccessToken();
  }

  async rehydrateAccount(): Promise<void> {
    await this.social.rehydrateFromCloud();
  }

  setRoomMessage(msg: string): void {
    this.roomMsg = msg;
    if (this.visible) this.render();
  }

  setGamepadStatus(connected: boolean, brand: ControllerBrand, name: string): void {
    const changed =
      this.gamepadConnected !== connected || this.gamepadBrand !== brand || this.gamepadName !== name;
    this.gamepadConnected = connected;
    this.gamepadBrand = brand;
    this.gamepadName = name;
    if (connected && this.settingsOpen) this.controlsTab = 'gamepad';
    if (changed && this.visible) this.render();
  }

  onRoomUpdated(room: OnlineRoom | null): void {
    if (!room) {
      this.waitingRoomOpen = false;
      this.roomChatLog = [];
    } else if (Array.isArray(room.chatLog) && room.chatLog.length > 0 && this.roomChatLog.length === 0) {
      this.roomChatLog = [...room.chatLog];
    }
    if (this.visible) this.render();
  }

  openWaitingRoomWithBanner(banner: string): void {
    if (banner) this.movedBanner = banner;
    if (this.net.room) {
      this.waitingRoomOpen = true;
      if (Array.isArray(this.net.room.chatLog)) this.roomChatLog = [...this.net.room.chatLog];
    }
    if (this.visible) this.render();
  }

  pushRoomChat(msg: ChatMessage): void {
    this.roomChatLog.push(msg);
    if (this.roomChatLog.length > 40) this.roomChatLog.shift();
    if (this.visible && this.waitingRoomOpen) {
      const box = this.root?.querySelector<HTMLElement>('.wr-chat-list');
      if (box) {
        box.innerHTML = this.renderRoomChatLinesHtml();
        box.scrollTop = box.scrollHeight;
      }
    }
  }

  refresh(): void {
    if (this.visible) this.render();
  }

  setInboxUnreadCount(count: number): void {
    const next = Math.max(0, Math.floor(count));
    if (next === this.inboxUnreadCount) return;
    this.inboxUnreadCount = next;
    if (this.visible && !this.openingCrate) this.render();
  }

  showInboxToast(message: string): void {
    if (!message) return;
    this.inboxToast = message;
    if (this.inboxToastTimer) window.clearTimeout(this.inboxToastTimer);
    this.inboxToastTimer = window.setTimeout(() => {
      this.inboxToast = '';
      this.inboxToastTimer = 0;
      if (this.visible && !this.openingCrate) this.render();
    }, 8500);
    if (this.visible && !this.openingCrate) this.render();
  }

  /** Displays a crisp celebratory Level-Up notification banner in the Lobby (Strekas-only). */
  showLevelUpToast(res: LevelUpResult): void {
    if (!res || res.levelsGained <= 0) return;
    this.levelUpToast = `LV. ${res.newLevel}  •  +${res.strekasAwarded} STREKAS`;
    if (this.levelUpToastTimer) window.clearTimeout(this.levelUpToastTimer);
    this.levelUpToastTimer = window.setTimeout(() => {
      this.levelUpToast = '';
      this.levelUpToastTimer = 0;
      if (this.visible && !this.openingCrate) this.render();
    }, 7500);
    if (this.visible && !this.openingCrate) this.render();
  }

  get visible(): boolean {
    return this.root !== null;
  }

  show(): void {
    this.hide();
    // Enforce real time-based market rotation & check low-population simulated buyers (with cooldown)
    ensureMarketListings(this.profile);
    this.checkSimulatedMarketBuyer(false);
    this.syncLobbyPresence();
    this.render();
    this.startMarketTimer();
  }

  hide(): void {
    cancelAnimationFrame(this.previewRaf);
    this.previewRaf = 0;
    this.stopMarketTimer();
    if (this.levelUpToastTimer) {
      window.clearTimeout(this.levelUpToastTimer);
      this.levelUpToastTimer = 0;
    }
    if (this.inboxToastTimer) {
      window.clearTimeout(this.inboxToastTimer);
      this.inboxToastTimer = 0;
    }
    if (this.rouletteRaf) {
      cancelAnimationFrame(this.rouletteRaf);
      this.rouletteRaf = 0;
      this.openingCrate = false;
    }
    if (this.root) {
      this.root.remove();
      this.root = null;
    }
  }

  private checkSimulatedMarketBuyer(rerenderOnSale = true): boolean {
    if (!this.social.sessionReady) return false;
    const online = this.net.connected ? this.net.onlinePlayersCount : 0;
    const sale = simulateMarketSales(this.profile, online);
    if (!sale) return false;
    // Immediately flush balance + listing removal to Supabase so page reloads can never double-credit
    void flushCloudProfileSync(this.profile);
    const notice = `SOLD ${sale.soldSkin.name} to ${sale.buyerName} for +${sale.price} Strekas!`;
    this.marketMsg = notice;
    this.marketSaleToast = notice;
    this.cb.onCoinSound();
    if (rerenderOnSale && this.visible && !this.openingCrate) {
      this.render();
    }
    return true;
  }

  private startMarketTimer(): void {
    this.stopMarketTimer();
    this.marketTimer = window.setInterval(() => {
      if (!this.visible) return;
      // Gently patch Market countdown text in-place (zero full DOM rebuilds)
      if (this.tab === 'market' && this.root && !this.openingCrate) {
        const status = getMarketRefreshStatus(this.profile);
        const cdEl = this.root.querySelector<HTMLElement>('#mktCooldownText');
        const btnEl = this.root.querySelector<HTMLButtonElement>('[data-act="refresh-market"]');
        if (cdEl) {
          cdEl.textContent = formatMarketCooldownLabel(status);
        }
        if (btnEl) {
          btnEl.disabled = !status.canRefresh;
          btnEl.textContent =
            status.mode === 'full'
              ? 'Full Refresh (8)'
              : status.mode === 'partial'
                ? 'Rotate 2 Slots'
                : `Locked (${formatMmSs(status.partialRemainingMs)})`;
        }
      }
      // Periodic low-population buyer check (internally throttled by persisted 90s cooldown)
      if (!this.openingCrate && this.profile.data.playerListings.length > 0) {
        this.checkSimulatedMarketBuyer(true);
      }
    }, 1000);
  }

  private stopMarketTimer(): void {
    if (this.marketTimer) {
      window.clearInterval(this.marketTimer);
      this.marketTimer = 0;
    }
  }

  private render(allowDuringSpin = false): void {
    // NEVER tear down the active roulette DOM mid-spin on background presence/room updates!
    if (this.openingCrate && !allowDuringSpin) return;
    // Save scroll positions across re-renders so equipping skins or claiming missions never jumps to the top
    const prevLeftScroll = this.root?.querySelector<HTMLElement>('.panel')?.scrollTop ?? 0;
    const prevRightScroll = this.root?.querySelector<HTMLElement>('.panel-right-clean')?.scrollTop ?? 0;
    const prevSkinScroll = this.root?.querySelector<HTMLElement>('.skin-lists')?.scrollTop ?? 0;
    const prevMarketScroll = this.root?.querySelector<HTMLElement>('.market-wrap')?.scrollTop ?? 0;
    const prevKitScroll = this.root?.querySelector<HTMLElement>('.kits-grid')?.scrollTop ?? 0;
    const prevProfileScroll = this.root?.querySelector<HTMLElement>('.profile-wrap')?.scrollTop ?? 0;
    const prevFriendsScroll = this.root?.querySelector<HTMLElement>('.friends-list-scroll')?.scrollTop ?? 0;
    const prevDmScroll = this.root?.querySelector<HTMLElement>('.dm-messages')?.scrollTop ?? 0;

    if (!this.root) {
      this.root = document.createElement('div');
      this.root.className = 'menu-root';
      this.overlay.appendChild(this.root);
    }

    const p = this.profile;
    const room = this.net.room;
    const isHost = this.net.isHost;
    const mode = room ? room.mode : p.data.mode;
    const rawMap = room ? room.map : p.data.map ?? 'industrial';
    const curMap: MapId = mode === 'ctf' && rawMap === 'sandbox' ? 'industrial' : rawMap;
    const muted = p.data.muted;
    const xpPct = Math.min(100, Math.round((p.xp / Math.max(1, p.xpNeeded)) * 100));

    const modeButtons = (['tdm', 'ctf', 'ffa', 'mirror', 'lms', 'gungame'] as GameMode[])
      .map((m) => {
        const info = MODE_INFO[m];
        return `<button class="mode-btn ${mode === m ? 'active' : ''}" data-mode="${m}">
          <div class="mode-btn-head">
            <span>${info.name}</span>
            <span class="mode-tag">${info.short}</span>
          </div>
          <div class="mode-desc">${info.desc}</div>
        </button>`;
      })
      .join('');

    const visibleMaps = mode === 'ctf' ? MAP_LIST.filter((m) => m.id !== 'sandbox') : MAP_LIST;
    const mapButtons = visibleMaps.map((m) => {
      return `<button class="mode-btn map-card-btn ${curMap === m.id ? 'active' : ''}" data-map="${m.id}">
        <div class="mode-btn-head">
          <span class="map-card-name">${m.name}</span>
        </div>
        <span class="mode-tag map-card-tag">${m.tag}</span>
      </button>`;
    }).join('');

    const centerContent =
      this.tab === 'kits'
        ? this.buildKitsHtml()
        : this.tab === 'crates'
          ? this.buildCratesHtml()
          : this.tab === 'collection'
            ? this.buildCollectionHtml()
            : this.tab === 'market'
              ? this.buildMarketHtml()
              : this.tab === 'profile'
                ? this.social.renderProfileTabHtml()
                : this.social.renderFriendsTabHtml();

    const s = p.data.stats;
    const kd = (s.kills / Math.max(1, s.deaths)).toFixed(2);

    const roomMax = room?.maxPlayers || 8;
    const roomPanelHtml = room
      ? `
        <div class="panel-title"><span>Active Room</span><span class="mode-tag" style="color:${room.isPublic ? '#4ade80' : '#f5b942'}">${room.isPublic ? 'PUBLIC' : 'PRIVATE'}</span></div>
        <div class="room-active-name">${escapeAttr(room.name || `${room.code}`)}</div>
        <div class="room-code-bar">
          <span class="room-code-val">${room.code}</span>
          <div style="display:flex;gap:4px;">
            <button class="mkt-btn" data-act="copy-code">${this.copiedCodeFlash ? 'Copied!' : 'Copy'}</button>
            <button class="mkt-btn" data-act="leave-room" style="color:#f87171;">Leave</button>
          </div>
        </div>
        <div class="room-status">${room.players.length}/${roomMax} players • ${MODE_INFO[room.mode].short} • 2:00</div>
        <button class="btn-secondary" data-act="open-waiting-room" style="width:100%;border-color:rgba(245,185,66,0.55);color:#fde68a;">Open Waiting Room</button>
      `
      : `
        <div class="panel-title"><span>Multiplayer Rooms</span><span class="mode-tag">ONLINE</span></div>
        <button class="btn-secondary sb-browse-btn" data-act="open-browser" ${this.roomBusy ? 'disabled' : ''}>🌐 Browse Public Servers</button>
        <div class="room-row">
          <button class="btn-secondary room-pub-btn" data-act="create-public-room" ${this.roomBusy ? 'disabled' : ''}>Create Public Room</button>
          <button class="btn-secondary" data-act="create-private-room" ${this.roomBusy ? 'disabled' : ''}>Create Private Room</button>
        </div>
        <div class="room-row room-join-row">
          <input id="roomCode" class="text-input" maxlength="8" value="${escapeAttr(this.roomCodeInput)}" placeholder="ROOM CODE" style="text-transform:uppercase;letter-spacing:0.1em;font-family:var(--font-mono)" />
          <button class="btn-secondary" data-act="join-room" ${this.roomBusy ? 'disabled' : ''} style="flex:0 0 auto;padding:7px 12px;">Join</button>
        </div>
        <div class="room-status">${this.roomMsg}</div>
      `;

    const playBtnHtml = room
      ? isHost
        ? `<button class="play-btn" data-act="start-online">Start Online Match</button>`
        : `<button class="play-btn" data-act="open-waiting-room">Open Waiting Room</button>`
      : `<button class="play-btn" data-act="play">Play Match</button>`;

    this.root.innerHTML = `
      <div class="menu-topbar">
        <div>
          <div class="brand-title">STRE<span>KA</span></div>
          <div class="brand-sub">2D Tactical Stickman Shooter</div>
        </div>
        <div class="top-right-bar">
          ${this.isAdmin() ? `<button type="button" class="dev-pill-btn" data-act="open-dev" title="Developer &amp; God Mode Console (F9)">⚙ DEV</button>` : ''}
          <button type="button" class="icon-btn inbox-topbar-btn" data-act="open-inbox" title="Unified Inbox (Gifts, Requests &amp; Updates)">
            <span>✉ Inbox</span>
            ${this.inboxUnreadCount > 0 ? `<span class="inbox-unread-badge">${this.inboxUnreadCount > 99 ? '99+' : this.inboxUnreadCount}</span>` : ''}
          </button>
          ${this.social.renderTopBarAccountHtml()}
          <div class="xp-pill">
            <div class="xp-pill-head"><span>LV. ${p.level}</span><span>${p.xp}/${p.xpNeeded} XP</span></div>
            <div class="xp-bar"><i style="width:${xpPct}%"></i></div>
          </div>
          <div class="coin-pill" title="Strekas">${strekasIconSvg(18)}<span>${p.coins}</span><small class="streka-unit">STREKAS</small></div>
          ${this.gamepadConnected ? `<button type="button" class="icon-btn gp-topbar-pill" data-act="open-settings" title="${escapeAttr(this.gamepadName || 'Controller Connected')}">🎮 ${this.gamepadBrand === 'playstation' ? 'PS' : 'XBOX'}</button>` : ''}
          <button class="icon-btn" data-act="open-settings" title="Audio, Controller &amp; Game Controls">⚙ Settings</button>
          <button class="icon-btn" data-act="mute">${muted ? 'SFX: OFF' : 'SFX: ON'}</button>
        </div>
      </div>

      ${this.renderFloatingRoomBarHtml()}
      ${
        this.inboxToast
          ? `<div class="inbox-live-toast">
              <span>${escapeAttr(this.inboxToast)}</span>
              <div class="inbox-live-toast-acts">
                <button type="button" class="mkt-btn buy" data-act="open-inbox" style="padding:3px 10px;">Open Inbox</button>
                <button type="button" class="mkt-btn" data-act="dismiss-inbox-toast" style="padding:2px 8px;">✕</button>
              </div>
            </div>`
          : ''
      }
      ${
        this.levelUpToast
          ? `<div class="levelup-toast">
              <span>★ LEVEL UP! ${escapeAttr(this.levelUpToast)}</span>
              <button type="button" class="mkt-btn" data-act="dismiss-lvl-toast" style="padding:2px 8px;">✕</button>
            </div>`
          : ''
      }
      ${
        this.marketSaleToast
          ? `<div style="display:flex;align-items:center;justify-content:space-between;gap:12px;margin:4px 0 6px;padding:7px 14px;border-radius:7px;background:rgba(16,185,129,0.16);border:1px solid rgba(74,222,128,0.55);color:#bbf7d0;font-size:12.5px;font-weight:700;">
              <span>💰 BLACK MARKET: ${escapeAttr(this.marketSaleToast)}</span>
              <button type="button" class="mkt-btn" data-act="dismiss-sale-toast" style="padding:2px 8px;">✕</button>
            </div>`
          : ''
      }

      <div class="menu-grid">
        <div class="panel panel-left">
          <div class="panel-title"><span>Game Mode</span><span>${room && !isHost ? 'HOST PICKS' : '2:00 Round'}</span></div>
          <div class="mode-list">${modeButtons}</div>
          <div class="panel-title" style="margin-top:0;"><span>Arena Map</span><span>${mode === 'ctf' ? `${CTF_MAPS.length} CTF Maps` : `${PLAYABLE_MAPS.length} Maps`}</span></div>
          <div class="map-grid-compact">${mapButtons}</div>
        </div>

        <div class="panel">
          <div class="center-tabs">
            <button class="tab-btn ${this.tab === 'kits' ? 'active' : ''}" data-tab="kits">Kits</button>
            <button class="tab-btn ${this.tab === 'crates' ? 'active' : ''}" data-tab="crates">Crates${p.freeCrates > 0 ? `<span class="tab-badge free-crate-tab-badge">🎁 ${p.freeCrates}</span>` : ''}</button>
            <button class="tab-btn ${this.tab === 'collection' ? 'active' : ''}" data-tab="collection">Collection</button>
            <button class="tab-btn ${this.tab === 'market' ? 'active' : ''}" data-tab="market">Market</button>
            <button class="tab-btn ${this.tab === 'profile' ? 'active' : ''}" data-tab="profile">Profile</button>
            <button class="tab-btn ${this.tab === 'friends' ? 'active' : ''}" data-tab="friends">Friends${this.social.badgeCount > 0 ? `<span class="tab-badge">${this.social.badgeCount}</span>` : ''}</button>
          </div>
          ${centerContent}
        </div>

        <div class="panel panel-right-clean">
          ${this.buildRightProgressionAndMissionsHtml(xpPct)}

          <div class="bot-diff-row">
            <span class="field-label" style="margin:0;">Bot Difficulty</span>
            <div class="aa-seg-group" role="group" aria-label="Bot Difficulty">
              <button type="button" class="aa-seg-btn ${(p.data.botDifficulty ?? 'normal') === 'easy' ? 'active' : ''}" data-bot-diff="easy" ${room && !isHost ? 'disabled' : ''}>Easy</button>
              <button type="button" class="aa-seg-btn ${(p.data.botDifficulty ?? 'normal') === 'normal' ? 'active' : ''}" data-bot-diff="normal" ${room && !isHost ? 'disabled' : ''}>Normal</button>
              <button type="button" class="aa-seg-btn ${(p.data.botDifficulty ?? 'normal') === 'hard' ? 'active' : ''}" data-bot-diff="hard" ${room && !isHost ? 'disabled' : ''}>Hard</button>
            </div>
          </div>

          ${roomPanelHtml}
        </div>
      </div>

      <div class="menu-bottom">
        <div class="stat-strip">
          <span>Matches <b>${s.matches}</b></span>
          <span>Wins <b>${s.wins}</b></span>
          <span>Kills <b>${s.kills}</b></span>
          <span>HS <b>${s.headshots}</b></span>
          <span>K/D <b>${kd}</b></span>
          ${p.isGuest ? `<span class="guest-strip-tag">GUEST • NO SAVE</span>` : ''}
        </div>
        <div class="play-cluster">
          <div class="match-ready-pill" title="Current match configuration">
            <span class="mr-mode">${MODE_INFO[mode].short} • 2:00</span>
            <span class="mr-sep">/</span>
            <span class="mr-map">${escapeAttr(MAP_LIST.find((m) => m.id === curMap)?.name ?? 'Arena')}</span>
            <span class="mr-sep">/</span>
            <span class="mr-kit">★ ${escapeAttr(getKit(p.data.kit).name)}</span>
          </div>
          ${playBtnHtml}
        </div>
      </div>
      ${this.renderServerBrowserModalHtml()}
      ${this.renderWaitingRoomModalHtml()}
      ${this.renderSpectateChoiceModalHtml()}
      ${this.renderSettingsModalHtml()}
      ${this.social.renderAuthModalHtml()}
    `;

    this.bindEvents();
    this.social.bindEvents(this.root, (t) => {
      this.tab = t;
      if (t === 'friends') void this.social.refreshFriends();
      this.render();
    });
    this.paintKitIcons();
    if (this.tab === 'crates') this.paintRouletteIcons();
    if (this.waitingRoomOpen && this.net.room) this.paintWaitingRoomSkins();

    // Restore scroll positions
    const leftEl = this.root.querySelector<HTMLElement>('.panel');
    const rightEl = this.root.querySelector<HTMLElement>('.panel-right-clean');
    const skinEl = this.root.querySelector<HTMLElement>('.skin-lists');
    const marketEl = this.root.querySelector<HTMLElement>('.market-wrap');
    const kitEl = this.root.querySelector<HTMLElement>('.kits-grid');
    const profEl = this.root.querySelector<HTMLElement>('.profile-wrap');
    const friendsEl = this.root.querySelector<HTMLElement>('.friends-list-scroll');
    const dmEl = this.root.querySelector<HTMLElement>('.dm-messages');
    if (leftEl) leftEl.scrollTop = prevLeftScroll;
    if (rightEl) rightEl.scrollTop = prevRightScroll;
    if (skinEl) skinEl.scrollTop = prevSkinScroll;
    if (marketEl) marketEl.scrollTop = prevMarketScroll;
    if (kitEl) kitEl.scrollTop = prevKitScroll;
    if (profEl) profEl.scrollTop = prevProfileScroll;
    if (friendsEl) friendsEl.scrollTop = prevFriendsScroll;
    if (dmEl && prevDmScroll > 0) dmEl.scrollTop = prevDmScroll;

    cancelAnimationFrame(this.previewRaf);
    if (this.tab === 'collection' || this.tab === 'market' || this.tab === 'profile') this.startSkinPreview();
  }

  private buildRightProgressionAndMissionsHtml(xpPct: number): string {
    const p = this.profile;
    const dm = p.ensureDailyMissions();
    const nextLvReward = levelUpStrekasReward(p.level + 1);
    let readyCount = 0;
    let claimedCount = 0;

    const missionRows = dm.missions
      .map((m) => {
        const def = getMissionDef(m.id);
        if (!def) return '';
        const done = m.progress >= def.target;
        if (m.claimed) claimedCount++;
        else if (done) readyCount++;
        const pct = Math.min(100, Math.round((m.progress / Math.max(1, def.target)) * 100));
        const tierLabel = def.tier === 'easy' ? 'EASY' : def.tier === 'medium' ? 'MED' : 'HARD';
        const rewardHtml = `<span class="mission-rew-xp">+${def.xpReward} XP</span>${
          def.strekasReward > 0 ? `<span class="mission-rew-s">+${def.strekasReward} S</span>` : ''
        }`;
        const actionHtml = m.claimed
          ? `<span class="mission-claimed-tag">✓ CLAIMED</span>`
          : done
            ? `<button type="button" class="mission-claim-btn" data-claim-mission="${def.id}">CLAIM</button>`
            : `<span class="mission-frac">${m.progress}/${def.target}</span>`;
        return `<div class="mission-row ${m.claimed ? 'claimed' : done ? 'ready' : ''}" title="${escapeAttr(def.desc)}">
          <div class="mission-row-top">
            <span class="mission-tier ${def.tier}">${tierLabel}</span>
            <span class="mission-title">${escapeAttr(def.title)}</span>
            ${actionHtml}
          </div>
          <div class="mission-desc">${escapeAttr(def.desc)}</div>
          <div class="mission-row-bot">
            <div class="mission-bar"><i style="width:${pct}%"></i></div>
            <div class="mission-rew">${rewardHtml}</div>
          </div>
        </div>`;
      })
      .join('');

    const badgeText = readyCount > 0 ? `${readyCount} READY` : `${claimedCount}/${dm.missions.length}`;
    return `
      <div class="prog-card">
        <div class="prog-card-head">
          <div class="prog-id-wrap">
            <span class="prog-lv-badge">LV. ${p.level}</span>
            <span class="prog-name">${renderStyledNameHtml(p.data.name, this.isAdmin())}</span>
          </div>
          <span class="prog-role-tag">${p.isGuest ? 'GUEST' : 'RANKED'}</span>
        </div>
        <div class="prog-xp-meta">
          <span>${p.xp.toLocaleString()} / ${p.xpNeeded.toLocaleString()} XP</span>
          <span>${xpPct}%</span>
        </div>
        <div class="prog-xp-bar"><i style="width:${xpPct}%"></i></div>
        <div class="prog-milestone-row">
          ${
            p.freeCrates > 0
              ? `<button type="button" class="prog-free-crate-btn" data-act="goto-crates">🎁 ${p.freeCrates} Free Crate${p.freeCrates > 1 ? 's' : ''} Ready →</button>`
              : `<span class="prog-milestone-hint">★ Lv. ${p.level + 1} Reward</span>`
          }
          <span class="prog-next-rew" style="color:#fde68a;font-weight:700;">+${nextLvReward} Strekas</span>
        </div>
      </div>

      <div class="missions-card">
        <div class="missions-head">
          <span>DAILY MISSIONS</span>
          <span class="missions-badge ${readyCount > 0 ? 'ready' : ''}">${badgeText}</span>
        </div>
        <div class="missions-list">${missionRows}</div>
      </div>
    `;
  }

  private buildKitsHtml(): string {
    const p = this.profile;
    const cards = KITS.map((k) => {
      const owned = p.hasKit(k.id);
      const active = p.data.kit === k.id;
      const canBuy = p.coins >= k.price;
      const actionBtn = active
        ? `<button type="button" class="kit-act-btn equipped" disabled>★ EQUIPPED</button>`
        : owned
          ? `<button type="button" class="kit-act-btn equip" data-kit-act="${k.id}">EQUIP</button>`
          : `<button type="button" class="kit-act-btn buy ${canBuy ? '' : 'cant'}" data-kit-act="${k.id}">${strekasIconSvg(12)} BUY ${k.price}</button>`;
      const secName = WEAPONS[k.secondary].name;
      return `<div class="kit-card ${active ? 'active' : ''}" data-kit="${k.id}">
        <div class="kit-card-head">
          <span class="kit-name" style="color:${active ? '#ffd166' : '#eef1f5'}">${k.name}</span>
          <span class="kit-role">${k.role}</span>
        </div>
        <div class="kit-weapon-stage">
          <canvas class="kit-weapon-canvas" data-weapon="${k.primary}" width="220" height="48"></canvas>
        </div>
        <div class="kit-desc">${k.desc}</div>
        ${k.perkTag ? `<div class="kit-perk">${k.perkTag}</div>` : ''}
        <div class="kit-foot">
          <span style="color:#8b94a3;font-size:11px;">+ ${secName.toUpperCase()}</span>
          ${actionBtn}
        </div>
      </div>`;
    }).join('');
    return `<div class="kits-grid">${cards}</div>`;
  }

  private ensureIdleRouletteItems(): void {
    if (this.rouletteItems.length === ROULETTE_TOTAL_CARDS) return;
    const showcaseIds = [
      'h_maduro',
      'h_trump',
      'b_royalcape',
      'b_voidscarf',
      'h_crown',
      'w_voidsov',
      'c_amethyst',
      'h_oni',
      'b_vampire',
      'b_holowings',
      'h_blonde',
      'c_prism',
      'w_prism',
      'v_rainbow',
      'h_ghostface',
      'h_troll',
    ];
    this.rouletteItems = [];
    for (let i = 0; i < ROULETTE_TOTAL_CARDS; i++) {
      if (i < showcaseIds.length) {
        const s = getSkinById(showcaseIds[i]);
        if (s) {
          this.rouletteItems.push({
            kind: 'skin',
            item: s,
            isNew: !this.profile.hasSkin(s.id),
            rarity: s.rarity,
            label: s.name,
          });
          continue;
        }
      }
      this.rouletteItems.push(rollRouletteDecoyDrop(this.profile));
    }
  }

  private rarityTextClass(r: Rarity): string {
    return r === 'mythic' ? 'rarity-mythic-text' : r === 'legendary' ? 'rarity-legendary-text' : '';
  }

  private rarityCardClass(r: Rarity): string {
    return r === 'mythic' ? 'rarity-mythic' : r === 'legendary' ? 'rarity-legendary' : '';
  }

  private rarityPrefix(r: Rarity): string {
    return r === 'mythic' ? '<span class="mythic-crown-ic" aria-hidden="true">♛</span>' : '';
  }

  private buildCratesHtml(): string {
    this.ensureIdleRouletteItems();
    const freeCount = this.profile.freeCrates;
    const hasFree = freeCount > 0;
    const canAfford = hasFree || this.profile.coins >= CONTRABAND_CRATE_PRICE;
    const settledWinner = !this.openingCrate && this.lastDrop !== null;

    const cardsHtml = this.rouletteItems
      .map((drop, idx) => {
        const meta = RARITY_META[drop.rarity];
        const isLeg = drop.rarity === 'legendary';
        const isMyth = drop.rarity === 'mythic';
        const isWin = settledWinner && idx === ROULETTE_WIN_INDEX;
        const subTag =
          drop.kind === 'skin'
            ? drop.item.category === 'head' && isFullFaceMask(drop.item.value)
              ? 'MASK'
              : drop.item.category === 'back'
                ? 'BACK'
                : drop.item.category.toUpperCase()
            : drop.kind === 'coins'
              ? 'STREKAS'
              : drop.kind.toUpperCase();
        const topBarClass = isMyth ? 'mythic-bar' : isLeg ? 'rainbow-bar' : '';
        const textCls = this.rarityTextClass(drop.rarity);
        return `<div class="roulette-card rarity-${drop.rarity} ${isWin ? 'winner' : ''}" data-ridx="${idx}" style="--rar-col:${meta.color};--rar-bg:${meta.bg};">
          <div class="rcard-top ${topBarClass}" style="${topBarClass ? '' : `background:${meta.color}`}"></div>
          <canvas class="rcard-canvas" data-rcanvas="${idx}" width="88" height="56"></canvas>
          <div class="rcard-name ${textCls}">${isMyth ? '♛ ' : ''}${escapeAttr(drop.kind === 'skin' ? drop.item.name : drop.label)}</div>
          <div class="rcard-sub ${textCls}" style="${textCls ? '' : `color:${meta.color}`}">${isMyth ? '♛ ' : ''}${meta.label} • ${subTag}</div>
        </div>`;
      })
      .join('');

    let revealHtml = '';
    if (this.lastDrop && !this.openingCrate) {
      const meta = RARITY_META[this.lastDrop.rarity];
      const isMyth = this.lastDrop.rarity === 'mythic';
      const nameClass = this.rarityTextClass(this.lastDrop.rarity);
      const equipBtn =
        this.lastDrop.kind === 'skin'
          ? `<button class="mkt-btn buy" data-equip="${this.lastDrop.item.id}" style="margin-left:10px;">${this.profile.isEquipped(this.lastDrop.item) ? 'Equipped ★' : 'Equip Now'}</button>`
          : this.lastDrop.kind === 'kit'
            ? `<button class="mkt-btn buy" data-equip-kit="${this.lastDrop.kitId}" style="margin-left:10px;">Select Kit</button>`
            : '';
      revealHtml = `<div class="crate-reveal rarity-pulse-${this.lastDrop.rarity} ${this.rarityCardClass(this.lastDrop.rarity)}" style="--rar-col:${meta.color};border-color:${meta.color};background:${meta.bg}">
        <div class="crate-reveal-main">
          <div>
            <div style="font-size:10.5px;font-weight:700;letter-spacing:0.15em;text-transform:uppercase;color:${meta.color}" class="${nameClass}">${isMyth ? '♛ ' : ''}${meta.label} Unboxed</div>
            <div style="font-size:18px;font-weight:700;margin-top:1px;" class="${nameClass}">${escapeAttr(this.lastDrop.label)}</div>
            ${
              this.lastDrop.kind === 'skin' && !this.lastDrop.isNew
                ? `<div style="font-size:11px;color:#cbd5e1;">Duplicate stored (×${this.profile.skinCount(this.lastDrop.item.id)} owned) — list or quicksell on Black Market!</div>`
                : ''
            }
            ${
              this.crateSyncWarning
                ? `<div style="font-size:11px;color:#fca5a5;margin-top:2px;">⚠ ${escapeAttr(this.crateSyncWarning)}</div>`
                : ''
            }
          </div>
          ${equipBtn}
        </div>
      </div>`;
    }

    const spinBlocked = !canAfford || this.openingCrate || !this.social.sessionReady;
    return `<div class="crate-panel roulette-mode">
      <div class="crate-head-row">
        <div>
          <div class="crate-head-title">CONTRABAND SUPPLY CASE</div>
          <div class="crate-head-sub">Masks, Back Gear, Stickman &amp; Weapon Finishes, Strekas, XP Boosts &amp; Locked Kits</div>
        </div>
        <div class="crate-odds">
          <span style="color:#4ade80">Common 58%</span>
          <span style="color:#3b82f6">Rare 25%</span>
          <span style="color:#ec4899">Epic 12%</span>
          <span class="rarity-legendary-text">Legendary 3.5%</span>
          <span class="rarity-mythic-text">♛ Mythic 1.5%</span>
        </div>
      </div>

      <div id="rouletteFrame" class="roulette-frame ${this.openingCrate ? 'spinning' : ''}">
        <div class="roulette-needle-top"></div>
        <div id="rouletteNeedle" class="roulette-needle"></div>
        <div class="roulette-needle-bot"></div>
        <div class="roulette-edge left"></div>
        <div class="roulette-edge right"></div>
        <div id="rouletteViewport" class="roulette-viewport">
          <div id="rouletteStrip" class="roulette-strip">
            ${cardsHtml}
          </div>
        </div>
      </div>

      <div class="crate-action-row">
        <button class="play-btn crate-spin-btn ${hasFree ? 'free-crate-ready' : ''}" data-act="open-crate" ${spinBlocked ? 'disabled' : ''}>
          ${
            !this.social.sessionReady
              ? 'SYNCING ACCOUNT...'
              : this.openingCrate
                ? 'ROLLING CONTRABAND...'
                : hasFree
                  ? `🎁 OPEN FREE CRATE (${freeCount} AVAILABLE)`
                  : `OPEN CRATE • ${strekasIconSvg(16)} ${CONTRABAND_CRATE_PRICE} STREKAS`
          }
        </button>
        ${this.social.sessionReady && !canAfford && !this.openingCrate ? `<div style="font-size:11.5px;color:#f87171;font-weight:600;">Need ${CONTRABAND_CRATE_PRICE - this.profile.coins} more Strekas</div>` : ''}
      </div>
      ${revealHtml}
    </div>`;
  }

  private buildCollectionHtml(): string {
    const p = this.profile;
    const section = (cat: SkinCategory, title: string, includeBackNone = false) => {
      const items = SKIN_ITEMS.filter((s) => s.category === cat);
      const ownedCat = items.filter((s) => p.hasSkin(s.id)).length;
      const noneActive = (p.data.equipped.backGear ?? 'none') === 'none';
      const noneCard = includeBackNone
        ? `<button class="collection-card owned ${noneActive ? 'active' : ''}" style="--rar-col:#94a3b8;--rar-bg:rgba(148,163,184,0.10);border-left-color:#94a3b8" data-unequip-back="true" title="Unequip Back / Neck Gear">
            <span>None</span>
            ${noneActive ? '<span class="col-tag eq">★</span>' : '<span class="col-tag own">✓</span>'}
          </button>`
        : '';
      const cards = items
        .map((item) => {
          const owned = p.hasSkin(item.id);
          const count = p.skinCount(item.id);
          const active = p.isEquipped(item);
          const meta = RARITY_META[item.rarity];
          const textCls = this.rarityTextClass(item.rarity);
          const cardCls = this.rarityCardClass(item.rarity);
          const isMask = cat === 'head' && isFullFaceMask(item.value);
          const isRain = isAnimatedRainbowValue(item.value);
          const isMyth = isMythicValue(item.value);
          const swatch =
            cat === 'color' || cat === 'weapon' || isRain
              ? `<span class="swatch ${isRain ? 'rainbow' : isMyth ? 'mythic' : ''}" style="${isRain ? '' : skinSwatchStyle(item.value)}"></span>`
              : isMask
                ? `<span class="mask-mini-tag ${item.rarity === 'mythic' ? 'mythic' : ''}">MASK</span>`
                : '';
          const tag = active
            ? '<span class="col-tag eq">★</span>'
            : owned
              ? count > 1
                ? `<span class="col-tag dup">×${count}</span>`
                : '<span class="col-tag own">✓</span>'
              : '<span class="col-tag lck">🔒</span>';
          return `<button class="collection-card ${owned ? 'owned' : 'locked'} ${active ? 'active' : ''} ${cardCls}" style="--rar-col:${meta.color};--rar-bg:${meta.bg};border-left-color:${meta.color}" data-equip="${item.id}" title="${meta.label}${owned ? ' • Click to equip' : ' • Unlock in Contraband Crates or Black Market'}">
            ${this.rarityPrefix(item.rarity)}${swatch}
            <span class="${textCls}">${item.name}</span>
            ${tag}
          </button>`;
        })
        .join('');
      return `<div class="skin-cat-block"><div class="skin-cat-title"><span>${title}</span><span class="skin-cat-count">${ownedCat}/${items.length}</span></div><div class="skin-chips">${noneCard}${cards}</div></div>`;
    };

    const ownedTotal = SKIN_ITEMS.filter((s) => p.hasSkin(s.id)).length;
    const eqHead = SKIN_ITEMS.find((s) => s.category === 'head' && s.value === p.data.equipped.head)?.name ?? 'Bare';
    const eqVisor = SKIN_ITEMS.find((s) => s.category === 'visor' && s.value === p.data.equipped.visor)?.name ?? 'None';
    const eqBackVal = p.data.equipped.backGear ?? 'none';
    const eqBack =
      eqBackVal === 'none'
        ? 'None'
        : SKIN_ITEMS.find((s) => s.category === 'back' && s.value === eqBackVal)?.name ?? 'None';
    return `<div class="skin-layout">
      <div class="skin-preview-box">
        <canvas id="skinPreview" width="132" height="172"></canvas>
        <div class="skin-preview-label">${ownedTotal} / ${SKIN_ITEMS.length} OWNED</div>
        <div class="skin-equipped-mini">
          <span>Head: <b>${escapeAttr(eqHead)}</b></span>
          <span>Optic: <b>${escapeAttr(eqVisor)}</b></span>
          <span>Back: <b>${escapeAttr(eqBack)}</b></span>
        </div>
      </div>
      <div class="skin-lists">
        ${section('color', 'Accent Color')}
        ${section('head', 'Head Gear & Masks')}
        ${section('visor', 'Optics / Visor')}
        ${section('weapon', 'Weapon Finish')}
        ${section('back', 'Back / Neck Gear', true)}
      </div>
    </div>`;
  }

  private buildMarketHtml(): string {
    const p = this.profile;
    const listings = p.data.marketListings;
    const myListings = p.data.playerListings;
    const history = p.data.marketHistory;
    const sellable = SKIN_ITEMS.filter((s) => s.price > 0 && p.hasSkin(s.id));

    let body = '';
    if (this.marketSubTab === 'market') {
      const buyRows = listings
        .map((l) => {
          const item = getSkinById(l.skinId);
          if (!item) return '';
          const meta = RARITY_META[item.rarity];
          const canBuy = p.coins >= l.price;
          const textCls = this.rarityTextClass(item.rarity);
          const rowCls = this.rarityCardClass(item.rarity);
          return `<div class="market-row ${rowCls}" data-preview-skin="${item.id}" style="border-left-color:${meta.color}">
            <div class="market-row-info">
              <span class="${textCls}" style="font-weight:700">${this.rarityPrefix(item.rarity)}${item.name}</span>
              <span class="market-row-sub">Seller: ${escapeAttr(l.seller)} • ${meta.label}</span>
            </div>
            <div class="market-actions">
              <span class="streka-inline">${strekasIconSvg(13)}${l.price}</span>
              <button class="mkt-btn buy" data-mkt-buy="${l.id}" ${canBuy ? '' : 'disabled'}>Buy</button>
            </div>
          </div>`;
        })
        .join('');
      body = buyRows || '<div class="mode-desc">No trader listings right now. Click Refresh.</div>';
    } else if (this.marketSubTab === 'owned') {
      const now = Date.now();
      const sellRows = sellable
        .map((item) => {
          const meta = RARITY_META[item.rarity];
          const q = getQuicksellQuote(item, now);
          const draft = this.sellPriceDraft[item.id] ?? String(item.price);
          const textCls = this.rarityTextClass(item.rarity);
          const rowCls = this.rarityCardClass(item.rarity);
          return `<div class="market-row ${rowCls}" data-preview-skin="${item.id}" style="border-left-color:${meta.color}">
            <div class="market-row-info">
              <span class="${textCls}" style="font-weight:700">${this.rarityPrefix(item.rarity)}${item.name} <small style="color:#94a3b8">×${p.skinCount(item.id)}</small></span>
              <span class="market-row-sub">Quicksell: ${q.price} <span class="trend-${q.trend}">${q.arrow}</span> • Fair Value ${item.price}</span>
            </div>
            <div class="market-actions">
              <input type="number" min="10" max="99999" class="text-input" data-price-for="${item.id}" value="${escapeAttr(draft)}" style="width:70px;padding:3px 6px;font-size:12px;font-family:var(--font-mono)" />
              <button class="mkt-btn" data-mkt-list="${item.id}">List</button>
              <button class="mkt-btn buy" data-mkt-qs="${item.id}">Quick ${q.price}</button>
            </div>
          </div>`;
        })
        .join('');
      body = sellRows || '<div class="mode-desc">Open Contraband Crates to get tradable skins.</div>';
    } else if (this.marketSubTab === 'listings') {
      const activeRows = myListings
        .map((l) => {
          const item = getSkinById(l.skinId);
          if (!item) return '';
          const meta = RARITY_META[item.rarity];
          const textCls = this.rarityTextClass(item.rarity);
          const rowCls = this.rarityCardClass(item.rarity);
          return `<div class="market-row ${rowCls}" data-preview-skin="${item.id}" style="border-left-color:${meta.color}">
            <div class="market-row-info">
              <span class="${textCls}" style="font-weight:700">${this.rarityPrefix(item.rarity)}${item.name}</span>
              <span class="market-row-sub">Listed for ${l.price} Strekas • ${meta.label}</span>
            </div>
            <button class="mkt-btn" data-mkt-cancel="${l.id}">Cancel</button>
          </div>`;
        })
        .join('');
      body = activeRows || '<div class="mode-desc">No active listings. List a skin from the Owned tab.</div>';
    } else {
      const histRows = history
        .map((h) => {
          const item = getSkinById(h.skinId);
          if (!item) return '';
          const meta = RARITY_META[item.rarity];
          const timeStr = new Date(h.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
          const actLabel = h.action === 'buy' ? 'BOUGHT' : h.action === 'sale' ? 'SOLD' : h.action === 'quicksell' ? 'QUICKSELL' : 'LISTED';
          const actCol = h.action === 'buy' ? '#60a5fa' : h.action === 'sale' || h.action === 'quicksell' ? '#4ade80' : '#f5b942';
          const textCls = this.rarityTextClass(item.rarity);
          const rowCls = this.rarityCardClass(item.rarity);
          return `<div class="market-row ${rowCls}" data-preview-skin="${item.id}" style="border-left-color:${meta.color}">
            <div class="market-row-info">
              <span class="${textCls}" style="font-weight:700">${this.rarityPrefix(item.rarity)}${item.name}</span>
              <span class="market-row-sub">${meta.label} • ${timeStr}</span>
            </div>
            <div class="market-actions">
              <span style="font-size:10px;font-weight:700;color:${actCol};letter-spacing:0.06em;">${actLabel}</span>
              <span class="streka-inline">${strekasIconSvg(13)}${h.price}</span>
            </div>
          </div>`;
        })
        .join('');
      body = histRows || '<div class="mode-desc">No Black Market transactions yet.</div>';
    }

    const status = getMarketRefreshStatus(p);
    const refreshBtnLabel =
      status.mode === 'full'
        ? 'Full Refresh (8)'
        : status.mode === 'partial'
          ? 'Rotate 2 Slots'
          : `Locked (${formatMmSs(status.partialRemainingMs)})`;
    const previewItem = this.marketPreviewSkinId ? getSkinById(this.marketPreviewSkinId) : undefined;
    const previewMeta = previewItem ? RARITY_META[previewItem.rarity] : null;

    return `<div class="market-layout">
      <div class="skin-preview-box market-preview-box">
        <canvas id="skinPreview" width="124" height="164"></canvas>
        <div id="mktPreviewTitle" class="skin-preview-label ${previewItem ? this.rarityTextClass(previewItem.rarity) : ''}" style="${previewMeta && !this.rarityTextClass(previewItem!.rarity) ? `color:${previewMeta.color}` : ''}">${previewItem ? escapeAttr(previewItem.name) : 'LIVE PREVIEW'}</div>
        <div id="mktPreviewSub" class="market-preview-sub">${previewItem ? `${previewMeta?.label ?? ''} • Hover item` : 'Hover any item to try'}</div>
      </div>
      <div class="market-wrap">
        <div class="market-banner">
          <div>
            <span>BLACK MARKET</span>
            <div id="mktCooldownText" style="font-size:10.5px;color:#94a3b8;font-weight:600;letter-spacing:0.04em;margin-top:2px;">${formatMarketCooldownLabel(status)}</div>
          </div>
          <button class="mkt-btn" data-act="refresh-market" ${status.canRefresh ? '' : 'disabled'}>${refreshBtnLabel}</button>
        </div>
        <div class="mkt-subtabs">
          <button class="mkt-subtab ${this.marketSubTab === 'owned' ? 'active' : ''}" data-mkt-sub="owned">Owned (${sellable.length})</button>
          <button class="mkt-subtab ${this.marketSubTab === 'market' ? 'active' : ''}" data-mkt-sub="market">Market (${listings.length})</button>
          <button class="mkt-subtab ${this.marketSubTab === 'listings' ? 'active' : ''}" data-mkt-sub="listings">My Listings (${myListings.length})</button>
          <button class="mkt-subtab ${this.marketSubTab === 'history' ? 'active' : ''}" data-mkt-sub="history">History</button>
        </div>
        ${this.marketMsg ? `<div style="font-size:12px;color:#4ade80;font-weight:700;">${escapeAttr(this.marketMsg)}</div>` : ''}
        <div style="display:flex;flex-direction:column;gap:5px;">${body}</div>
      </div>
    </div>`;
  }

  private bindEvents(): void {
    const r = this.root;
    if (!r) return;

    r.querySelectorAll<HTMLElement>('[data-mode]').forEach((el) => {
      el.addEventListener('click', () => {
        if (this.net.inRoom && !this.net.isHost) return;
        const m = el.dataset.mode as GameMode;
        this.profile.data.mode = m;
        // Skip Open Sandbox cleanly when switching to CTF
        if (m === 'ctf' && this.profile.data.map === 'sandbox') {
          this.profile.data.map = 'industrial';
        }
        this.profile.save();
        if (this.net.isHost) {
          this.net.updateRoomSettings({
            mode: m,
            ...(m === 'ctf' && this.net.room?.map === 'sandbox' ? { map: 'industrial' } : {}),
          });
        }
        this.cb.onUiSound();
        this.render();
      });
    });

    r.querySelectorAll<HTMLElement>('[data-map]').forEach((el) => {
      el.addEventListener('click', () => {
        if (this.net.inRoom && !this.net.isHost) return;
        const mp = el.dataset.map as MapId;
        this.profile.data.map = mp;
        this.profile.save();
        if (this.net.isHost) this.net.updateRoomSettings({ map: mp });
        this.cb.onUiSound();
        this.render();
      });
    });

    r.querySelectorAll<HTMLElement>('[data-tab]').forEach((el) => {
      el.addEventListener('click', () => {
        if (this.openingCrate) return;
        this.tab = el.dataset.tab as MenuTab;
        if (this.tab === 'market') {
          ensureMarketListings(this.profile);
          this.checkSimulatedMarketBuyer(false);
        }
        if (this.tab === 'friends') void this.social.refreshFriends();
        this.cb.onUiSound();
        this.render();
      });
    });

    const handleKitPick = (id: KitId) => {
      if (this.profile.hasKit(id)) {
        this.profile.selectKit(id);
        void flushCloudProfileSync(this.profile);
        this.syncLobbyPresence();
        if (this.net.inRoom) this.net.updateMember({ kit: id });
        this.cb.onUiSound();
      } else if (this.profile.buyKit(id)) {
        void flushCloudProfileSync(this.profile);
        this.syncLobbyPresence();
        if (this.net.inRoom) this.net.updateMember({ kit: id });
        this.cb.onCoinSound();
      } else {
        this.cb.onUiSound();
      }
      this.render();
    };

    r.querySelectorAll<HTMLElement>('[data-kit]').forEach((el) => {
      el.addEventListener('click', () => {
        handleKitPick(el.dataset.kit as KitId);
      });
    });

    r.querySelectorAll<HTMLElement>('[data-kit-act]').forEach((el) => {
      el.addEventListener('click', (e) => {
        e.stopPropagation();
        handleKitPick(el.dataset.kitAct as KitId);
      });
    });

    // CS-style Contraband Crate horizontal roulette spin (~4.05s easing deceleration)
    r.querySelector('[data-act="open-crate"]')?.addEventListener('click', () => {
      if (
        !this.social.sessionReady ||
        this.openingCrate ||
        (this.profile.freeCrates <= 0 && this.profile.coins < CONTRABAND_CRATE_PRICE)
      ) {
        return;
      }
      const prevLevel = this.profile.level;
      const drop = openContrabandCrate(this.profile);
      if (!drop) return;
      if (this.profile.level > prevLevel) {
        this.syncLobbyPresence();
        if (this.net.inRoom) this.net.updateMember({ level: this.profile.level });
      }

      // Defensive verification: guarantee the exact rolled skin is present in local inventory before animating
      if (drop.kind === 'skin' && !this.profile.hasSkin(drop.item.id)) {
        this.profile.grantSkin(drop.item.id);
      }

      this.crateSyncWarning = '';
      // Flush Strekas deduction + unlocked drop immediately (serialized queue with retry in supabase.ts)
      if (!this.profile.isGuest && this.profile.userId) {
        void flushCloudProfileSync(this.profile).then((ok) => {
          if (!ok) {
            this.crateSyncWarning = 'Cloud sync delayed — item saved locally; retrying on next action.';
            if (this.visible && !this.openingCrate) this.render();
          }
        });
      }

      this.openingCrate = true;
      this.lastDrop = drop;
      this.rouletteItems = [];
      for (let i = 0; i < ROULETTE_TOTAL_CARDS; i++) {
        this.rouletteItems.push(i === ROULETTE_WIN_INDEX ? drop : rollRouletteDecoyDrop(this.profile));
      }
      // Sub-card landing offset (±16px within 114px card) — suspenseful yet unmistakably centered inside the winning card
      this.rouletteJitter = (Math.random() * 2 - 1) * 16;

      this.cb.onUiSound();
      this.render(true);
      this.runRouletteAnimation(drop);
    });

    r.querySelectorAll<HTMLElement>('[data-equip-kit]').forEach((el) => {
      el.addEventListener('click', () => {
        const kid = el.dataset.equipKit as KitId;
        if (this.profile.hasKit(kid)) {
          this.profile.selectKit(kid);
          this.syncLobbyPresence();
          if (this.net.inRoom) this.net.updateMember({ kit: kid });
          this.cb.onUiSound();
          this.render();
        }
      });
    });

    // Collection equip (owned only) + Back Gear None unequip
    r.querySelector('[data-unequip-back]')?.addEventListener('click', () => {
      this.profile.unequipBackGear();
      void flushCloudProfileSync(this.profile);
      this.syncLobbyPresence();
      if (this.net.inRoom) this.net.updateMember({ skin: { ...this.profile.data.equipped } });
      this.cb.onUiSound();
      this.render();
    });

    r.querySelectorAll<HTMLElement>('[data-equip]').forEach((el) => {
      el.addEventListener('click', () => {
        const item = SKIN_ITEMS.find((s) => s.id === el.dataset.equip);
        if (!item) return;
        if (this.profile.hasSkin(item.id)) {
          this.profile.equip(item);
          void flushCloudProfileSync(this.profile);
          this.syncLobbyPresence();
          if (this.net.inRoom) this.net.updateMember({ skin: { ...this.profile.data.equipped } });
          this.cb.onUiSound();
          this.render();
        }
      });
    });

    // Live hover preview on Black Market rows (updates canvas preview smoothly without full re-render)
    r.querySelectorAll<HTMLElement>('[data-preview-skin]').forEach((row) => {
      row.addEventListener('mouseenter', () => {
        const sid = row.dataset.previewSkin || null;
        if (!sid || sid === this.marketPreviewSkinId) return;
        this.marketPreviewSkinId = sid;
        const item = getSkinById(sid);
        const titleEl = this.root?.querySelector<HTMLElement>('#mktPreviewTitle');
        const subEl = this.root?.querySelector<HTMLElement>('#mktPreviewSub');
        if (item && titleEl && subEl) {
          const meta = RARITY_META[item.rarity];
          titleEl.className = `skin-preview-label ${this.rarityTextClass(item.rarity)}`;
          titleEl.style.color = this.rarityTextClass(item.rarity) ? '' : meta.color;
          titleEl.textContent = item.name;
          subEl.textContent = `${meta.label} • Previewing`;
        }
      });
    });

    // Black Market sub-tabs & handlers
    r.querySelectorAll<HTMLElement>('[data-mkt-sub]').forEach((el) => {
      el.addEventListener('click', () => {
        this.marketSubTab = el.dataset.mktSub as MarketSubTab;
        this.cb.onUiSound();
        this.render();
      });
    });

    r.querySelector('[data-act="dismiss-sale-toast"]')?.addEventListener('click', () => {
      this.marketSaleToast = '';
      this.render();
    });

    r.querySelector('[data-act="dismiss-lvl-toast"]')?.addEventListener('click', () => {
      this.levelUpToast = '';
      if (this.levelUpToastTimer) {
        window.clearTimeout(this.levelUpToastTimer);
        this.levelUpToastTimer = 0;
      }
      this.render();
    });

    r.querySelector('[data-act="goto-crates"]')?.addEventListener('click', () => {
      this.tab = 'crates';
      this.cb.onUiSound();
      this.render();
    });

    r.querySelectorAll<HTMLElement>('[data-claim-mission]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.claimMission;
        if (!id) return;
        const res = this.profile.claimDailyMission(id);
        if (!res.ok) return;
        if (!this.profile.isGuest && this.profile.userId) {
          void flushCloudProfileSync(this.profile);
        }
        this.cb.onCoinSound();
        this.syncLobbyPresence();
        if (this.net.inRoom) this.net.updateMember({ level: this.profile.level });
        if (res.levelUp && res.levelUp.levelsGained > 0) {
          this.showLevelUpToast(res.levelUp);
        } else {
          this.render();
        }
      });
    });

    r.querySelector('[data-act="refresh-market"]')?.addEventListener('click', () => {
      const res = syncMarketListings(this.profile);
      if (res.rotated === 'full') {
        this.marketMsg = `Full Black Market rotation — ${res.rotatedCount} fresh offers!`;
      } else if (res.rotated === 'partial') {
        this.marketMsg = `Rotated ${res.rotatedCount} market slots with new offers.`;
      } else {
        const status = getMarketRefreshStatus(this.profile);
        this.marketMsg = `Market rotation locked — next refresh in ${formatMmSs(status.partialRemainingMs)}.`;
      }
      this.cb.onUiSound();
      this.render();
    });

    r.querySelectorAll<HTMLElement>('[data-mkt-buy]').forEach((el) => {
      el.addEventListener('click', () => {
        const ok = buyMarketListing(this.profile, el.dataset.mktBuy!);
        if (ok) void flushCloudProfileSync(this.profile);
        this.marketMsg = ok ? 'Item purchased and added to Collection!' : 'Not enough Strekas.';
        ok ? this.cb.onCoinSound() : this.cb.onUiSound();
        this.render();
      });
    });

    r.querySelectorAll<HTMLElement>('[data-mkt-cancel]').forEach((el) => {
      el.addEventListener('click', () => {
        cancelPlayerListing(this.profile, el.dataset.mktCancel!);
        void flushCloudProfileSync(this.profile);
        this.marketMsg = 'Listing cancelled — item returned.';
        this.cb.onUiSound();
        this.render();
      });
    });

    r.querySelectorAll<HTMLInputElement>('[data-price-for]').forEach((inp) => {
      inp.addEventListener('input', () => {
        this.sellPriceDraft[inp.dataset.priceFor!] = inp.value;
      });
    });

    r.querySelectorAll<HTMLElement>('[data-mkt-list]').forEach((el) => {
      el.addEventListener('click', () => {
        const id = el.dataset.mktList!;
        const val = parseInt(this.sellPriceDraft[id] ?? '', 10);
        const item = getSkinById(id);
        const price = Number.isFinite(val) && val >= 10 ? val : item?.price ?? 100;
        if (listPlayerSkin(this.profile, id, price)) {
          void flushCloudProfileSync(this.profile);
          this.marketMsg = `Listed ${item?.name ?? id} for ${price} Strekas.`;
          this.cb.onUiSound();
        }
        this.render();
      });
    });

    r.querySelectorAll<HTMLElement>('[data-mkt-qs]').forEach((el) => {
      el.addEventListener('click', () => {
        const id = el.dataset.mktQs!;
        const item = getSkinById(id);
        if (!item) return;
        const quote = getQuicksellQuote(item, Date.now());
        if (this.profile.removeSkinCopy(id)) {
          this.profile.addCoins(quote.price);
          recordQuicksell(this.profile, id, quote.price);
          void flushCloudProfileSync(this.profile);
          this.marketMsg = `Quicksold ${item.name} for +${quote.price} Strekas.`;
          this.cb.onCoinSound();
        }
        this.render();
      });
    });

    const roomInput = r.querySelector<HTMLInputElement>('#roomCode');
    roomInput?.addEventListener('input', () => {
      this.roomCodeInput = roomInput.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
      roomInput.value = this.roomCodeInput;
    });

    r.querySelectorAll<HTMLElement>('[data-act="create-public-room"]').forEach((btn) => {
      btn.addEventListener('click', () => {
        void this.handleCreateRoom(true);
      });
    });

    r.querySelectorAll<HTMLElement>('[data-act="create-private-room"]').forEach((btn) => {
      btn.addEventListener('click', () => {
        void this.handleCreateRoom(false);
      });
    });

    r.querySelector('[data-act="open-browser"]')?.addEventListener('click', () => {
      this.cb.onUiSound();
      this.serverBrowserOpen = true;
      this.render();
      void this.refreshPublicRooms();
    });

    r.querySelector('[data-act="refresh-browser"]')?.addEventListener('click', () => {
      this.cb.onUiSound();
      void this.refreshPublicRooms();
    });

    r.querySelectorAll<HTMLElement>('[data-act="close-browser"]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.serverBrowserOpen = false;
        this.cb.onUiSound();
        this.render();
      });
    });

    r.querySelector('.sb-backdrop')?.addEventListener('mousedown', (e) => {
      if (e.target === e.currentTarget) {
        this.serverBrowserOpen = false;
        this.render();
      }
    });

    r.querySelectorAll<HTMLElement>('[data-join-public]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const code = btn.dataset.joinPublic || '';
        if (code) void this.handleJoinRoomByCode(code);
      });
    });

    r.querySelector('[data-act="join-room"]')?.addEventListener('click', () => {
      void this.handleJoinRoomByCode(this.roomCodeInput);
    });

    r.querySelectorAll<HTMLElement>('[data-act="copy-code"]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (!this.net.room) return;
        void navigator.clipboard?.writeText(this.net.room.code);
        this.copiedCodeFlash = true;
        this.cb.onUiSound();
        this.render();
        window.setTimeout(() => {
          this.copiedCodeFlash = false;
          if (this.visible) this.render();
        }, 1400);
      });
    });

    r.querySelectorAll<HTMLElement>('[data-act="leave-room"]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.net.leaveRoom();
        this.waitingRoomOpen = false;
        this.movedBanner = '';
        this.roomChatLog = [];
        this.roomMsg = 'Left room. Offline play ready.';
        this.cb.onUiSound();
        this.render();
      });
    });

    r.querySelectorAll<HTMLElement>('[data-act="open-waiting-room"]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (!this.net.room) return;
        this.waitingRoomOpen = true;
        this.cb.onUiSound();
        this.render();
      });
    });

    r.querySelector('[data-act="min-waiting-room"]')?.addEventListener('click', () => {
      this.waitingRoomOpen = false;
      this.cb.onUiSound();
      this.render();
    });

    r.querySelector('[data-act="dismiss-moved"]')?.addEventListener('click', () => {
      this.movedBanner = '';
      this.render();
    });

    r.querySelector('[data-act="toggle-ready"]')?.addEventListener('click', () => {
      const rm = this.net.room;
      if (!rm || this.net.isHost) return;
      const me = rm.players.find((m) => m.socketId === this.net.socketId);
      if (!me) return;
      this.net.updateMember({ ready: !me.ready, level: this.profile.level });
      this.cb.onUiSound();
    });

    r.querySelectorAll<HTMLElement>('[data-wr-kick]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const sid = btn.dataset.wrKick!;
        this.cb.onUiSound();
        try {
          await this.net.roomKickPlayer(sid);
        } catch (err) {
          this.roomMsg = err instanceof Error ? err.message : 'Failed to kick player.';
          this.render();
        }
      });
    });

    const wrModeSel = r.querySelector<HTMLSelectElement>('#wrModeSel');
    wrModeSel?.addEventListener('change', () => {
      if (!this.net.isHost) return;
      const m = wrModeSel.value as GameMode;
      this.profile.data.mode = m;
      const fixMap = m === 'ctf' && this.net.room?.map === 'sandbox' ? 'industrial' : undefined;
      if (fixMap) this.profile.data.map = fixMap;
      this.profile.save();
      this.net.updateRoomSettings({ mode: m, ...(fixMap ? { map: fixMap } : {}) });
      this.cb.onUiSound();
    });
    const wrMapSel = r.querySelector<HTMLSelectElement>('#wrMapSel');
    wrMapSel?.addEventListener('change', () => {
      if (!this.net.isHost) return;
      const mp = wrMapSel.value as MapId;
      this.profile.data.map = mp;
      this.profile.save();
      this.net.updateRoomSettings({ map: mp });
      this.cb.onUiSound();
    });

    const wrKitSel = r.querySelector<HTMLSelectElement>('#wrKitSel');
    wrKitSel?.addEventListener('change', () => {
      const kid = wrKitSel.value as KitId;
      if (!this.profile.hasKit(kid)) return;
      this.profile.selectKit(kid);
      void flushCloudProfileSync(this.profile);
      this.syncLobbyPresence();
      if (this.net.inRoom) this.net.updateMember({ kit: kid });
      this.cb.onUiSound();
      this.render();
    });

    const wrChatInp = r.querySelector<HTMLInputElement>('#wrChatInput');
    wrChatInp?.addEventListener('input', () => {
      this.roomChatDraft = wrChatInp.value;
    });
    r.querySelector<HTMLFormElement>('#wrChatForm')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const text = this.roomChatDraft.trim();
      if (!text || !this.net.inRoom) return;
      this.roomChatDraft = '';
      if (wrChatInp) wrChatInp.value = '';
      this.net.sendChat({
        level: this.profile.level,
        author: this.profile.data.name || 'Player_1',
        text,
        isAdmin: this.isAdmin(),
        color: this.isAdmin() ? '#c084fc' : '#f5b942',
      });
    });

    // In-progress room choice overlay (SPECTATE / BACK TO LOBBY for ALL players)
    r.querySelector('[data-act="spec-confirm"]')?.addEventListener('click', async () => {
      const target = this.pendingSpectateRoom;
      if (!target) return;
      this.cb.onUiSound();
      this.pendingSpectateRoom = null;
      this.roomBusy = true;
      this.render();
      try {
        await this.net.joinRoom({
          code: target.code,
          name: this.profile.data.name || 'Player_1',
          level: this.profile.level,
          kit: this.profile.data.kit,
          skin: { ...this.profile.data.equipped },
          spectate: true,
        });
      } catch (err) {
        this.roomMsg = err instanceof Error ? err.message : 'Failed to spectate room.';
      } finally {
        this.roomBusy = false;
        if (this.visible) this.render();
      }
    });
    r.querySelector('[data-act="spec-cancel"]')?.addEventListener('click', () => {
      this.pendingSpectateRoom = null;
      this.cb.onUiSound();
      this.render();
    });

    // Settings Modal (Audio + Game Controls)
    r.querySelectorAll<HTMLElement>('[data-act="open-settings"]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.settingsOpen = true;
        this.cb.onUiSound();
        this.render();
      });
    });
    r.querySelectorAll<HTMLElement>('[data-aim-assist]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const mode = btn.dataset.aimAssist as AimAssistMode;
        if (mode !== 'off' && mode !== 'standard' && mode !== 'strong') return;
        this.profile.data.aimAssist = mode;
        this.profile.saveAudioPrefs();
        this.cb.onUiSound();
        this.render();
      });
    });
    r.querySelectorAll<HTMLElement>('[data-gfx-preset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const preset = btn.dataset.gfxPreset as Exclude<GraphicsPreset, 'custom'>;
        if (preset !== 'low' && preset !== 'balanced' && preset !== 'hd' && preset !== 'ultra') return;
        this.profile.data.graphics = createPresetGraphics(preset, this.profile.data.graphics.cameraShake);
        this.profile.saveAudioPrefs();
        this.cb.onPerfModeChange?.();
        this.cb.onUiSound();
        this.render();
      });
    });
    const applyCustomGfx = (patch: Partial<typeof this.profile.data.graphics>) => {
      const next = { ...this.profile.data.graphics, ...patch };
      next.preset = detectGraphicsPreset(next);
      this.profile.data.graphics = next;
      this.profile.saveAudioPrefs();
      this.cb.onPerfModeChange?.();
      this.cb.onUiSound();
      this.render();
    };
    r.querySelectorAll<HTMLElement>('[data-gfx-res]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const v = btn.dataset.gfxRes as ResolutionScaleSetting;
        if (v !== '75' && v !== '100' && v !== '125' && v !== 'native') return;
        applyCustomGfx({ resolution: v });
      });
    });
    r.querySelectorAll<HTMLElement>('[data-gfx-particles]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const v = btn.dataset.gfxParticles as ParticlesSetting;
        if (v !== 'low' && v !== 'medium' && v !== 'high' && v !== 'max') return;
        applyCustomGfx({ particles: v });
      });
    });
    r.querySelectorAll<HTMLElement>('[data-gfx-glow]').forEach((btn) => {
      btn.addEventListener('click', () => {
        applyCustomGfx({ glow: btn.dataset.gfxGlow === 'on' });
      });
    });
    r.querySelectorAll<HTMLElement>('[data-gfx-cloth]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const v = btn.dataset.gfxCloth as ClothSetting;
        if (v !== 'simple' && v !== 'standard' && v !== 'full') return;
        applyCustomGfx({ cloth: v });
      });
    });
    r.querySelectorAll<HTMLElement>('[data-gfx-decals]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const v = btn.dataset.gfxDecals as DecalsSetting;
        if (v !== 'off' && v !== 'low' && v !== 'full') return;
        applyCustomGfx({ decals: v });
      });
    });
    r.querySelectorAll<HTMLElement>('[data-gfx-ragdolls]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const n = Number(btn.dataset.gfxRagdolls) as RagdollLimitSetting;
        if (n !== 0 && n !== 4 && n !== 8 && n !== 12) return;
        applyCustomGfx({ ragdollLimit: n });
      });
    });
    r.querySelectorAll<HTMLElement>('[data-camera-shake]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const next = { ...this.profile.data.graphics, cameraShake: btn.dataset.cameraShake === 'on' };
        this.profile.data.graphics = next;
        this.profile.saveAudioPrefs();
        this.cb.onPerfModeChange?.();
        this.cb.onUiSound();
        this.render();
      });
    });
    r.querySelectorAll<HTMLElement>('[data-controls-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tab = btn.dataset.controlsTab;
        if (tab !== 'kbm' && tab !== 'gamepad') return;
        this.controlsTab = tab;
        this.cb.onUiSound();
        this.render();
      });
    });
    r.querySelectorAll<HTMLElement>('[data-act="close-settings"]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.settingsOpen = false;
        this.cb.onUiSound();
        this.render();
      });
    });
    r.querySelector('.settings-backdrop')?.addEventListener('mousedown', (e) => {
      if (e.target === e.currentTarget) {
        this.settingsOpen = false;
        this.render();
      }
    });

    r.querySelectorAll<HTMLElement>('[data-bot-diff]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (this.net.room && !this.net.isHost) return;
        const diff = btn.dataset.botDiff as BotDifficulty;
        if (diff !== 'easy' && diff !== 'normal' && diff !== 'hard') return;
        this.profile.data.botDifficulty = diff;
        this.profile.saveAudioPrefs();
        this.cb.onUiSound();
        this.render();
      });
    });

    const wrBotDiffSel = r.querySelector<HTMLSelectElement>('#wrBotDiffSel');
    wrBotDiffSel?.addEventListener('change', () => {
      if (!this.net.isHost) return;
      const diff = wrBotDiffSel.value as BotDifficulty;
      if (diff !== 'easy' && diff !== 'normal' && diff !== 'hard') return;
      this.profile.data.botDifficulty = diff;
      this.profile.saveAudioPrefs();
      this.cb.onUiSound();
      this.render();
    });

    r.querySelectorAll<HTMLElement>('[data-act="toggle-bots"]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (!this.net.room || !this.net.isHost) return;
        this.net.updateRoomSettings({ fillBots: !this.net.room.fillBots });
        this.cb.onUiSound();
      });
    });

    r.querySelectorAll<HTMLElement>('[data-act="start-online"]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.cb.onUiSound();
        this.cb.onStartOnline();
      });
    });

    r.querySelectorAll<HTMLElement>('[data-act="mute"]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.cb.onToggleMute();
        this.profile.saveAudioPrefs();
        this.render();
      });
    });

    const bindVolSlider = (id: string, key: 'masterVolume' | 'sfxVolume' | 'announcerVolume', previewKind: 'ui' | 'announcer') => {
      const inp = r.querySelector<HTMLInputElement>(`#${id}`);
      const valEl = r.querySelector<HTMLElement>(`[data-vol-val="${key}"]`);
      if (!inp) return;
      inp.addEventListener('input', () => {
        const pct = Math.max(0, Math.min(100, Math.round(Number(inp.value) || 0)));
        this.profile.data[key] = pct / 100;
        if (valEl) valEl.textContent = `${pct}%`;
        this.cb.onAudioSettingsChange();
      });
      inp.addEventListener('change', () => {
        this.profile.saveAudioPrefs();
        if (!this.profile.data.muted && this.profile.data[key] > 0) {
          if (previewKind === 'announcer') this.cb.onAnnouncerPreview();
          else this.cb.onUiSound();
        }
      });
    };
    bindVolSlider('volMaster', 'masterVolume', 'ui');
    bindVolSlider('volSfx', 'sfxVolume', 'ui');
    bindVolSlider('volAnnouncer', 'announcerVolume', 'announcer');

    r.querySelector('[data-act="reset-audio"]')?.addEventListener('click', () => {
      this.profile.data.muted = false;
      this.profile.data.masterVolume = 1;
      this.profile.data.sfxVolume = 1;
      this.profile.data.announcerVolume = 1;
      this.profile.saveAudioPrefs();
      this.cb.onAudioSettingsChange();
      this.cb.onUiSound();
      this.render();
    });

    r.querySelector('[data-act="open-dev"]')?.addEventListener('click', () => {
      if (!this.isAdmin()) return;
      this.cb.onUiSound();
      this.cb.onOpenAdmin?.();
    });

    r.querySelectorAll<HTMLElement>('[data-act="open-inbox"]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.inboxToast = '';
        if (this.inboxToastTimer) {
          window.clearTimeout(this.inboxToastTimer);
          this.inboxToastTimer = 0;
        }
        this.cb.onOpenInbox?.();
      });
    });

    r.querySelector('[data-act="dismiss-inbox-toast"]')?.addEventListener('click', () => {
      this.inboxToast = '';
      if (this.inboxToastTimer) {
        window.clearTimeout(this.inboxToastTimer);
        this.inboxToastTimer = 0;
      }
      this.render();
    });

    r.querySelector('[data-act="play"]')?.addEventListener('click', () => {
      this.cb.onUiSound();
      this.cb.onPlay();
    });
  }

  private renderRoomChatLinesHtml(): string {
    if (this.roomChatLog.length === 0) {
      return `<div class="wr-chat-empty">Room chat ready. System events &amp; messages appear here.</div>`;
    }
    return this.roomChatLog
      .map((m) => {
        if (m.system) return `<div class="wr-chat-line sys">${escapeAttr(m.text)}</div>`;
        const author = m.isAdmin
          ? `${renderStyledNameHtml(m.author, true)}:`
          : `<span style="color:${m.color || '#f5b942'};font-weight:700;">${escapeAttr(m.author)}:</span>`;
        return `<div class="wr-chat-line"><span class="chat-lv">[Lv.${m.level}]</span> ${author} <span>${escapeAttr(m.text)}</span></div>`;
      })
      .join('');
  }

  private async refreshPublicRooms(): Promise<void> {
    this.browserLoading = true;
    this.browserError = '';
    if (this.visible) this.render();
    try {
      this.publicRooms = await this.net.listPublicRooms();
    } catch (err) {
      this.browserError = err instanceof Error ? err.message : 'Unable to reach server.';
    } finally {
      this.browserLoading = false;
      if (this.visible) this.render();
    }
  }

  private async handleCreateRoom(isPublic: boolean): Promise<void> {
    if (this.roomBusy) return;
    this.cb.onUiSound();
    this.roomBusy = true;
    this.serverBrowserOpen = false;
    this.roomMsg = 'Connecting to server...';
    this.render();
    try {
      const callsign = this.profile.data.name || 'Player_1';
      const mapChoice =
        this.profile.data.mode === 'ctf' && this.profile.data.map === 'sandbox'
          ? 'industrial'
          : (this.profile.data.map ?? 'industrial');
      const room = await this.net.createRoom({
        name: callsign,
        roomName: `${callsign}'s room`,
        isPublic,
        level: this.profile.level,
        kit: this.profile.data.kit,
        skin: { ...this.profile.data.equipped },
        mode: this.profile.data.mode,
        map: mapChoice,
        duration: 120,
        fillBots: true,
      });
      this.roomCodeInput = room.code;
      this.roomMsg = `${isPublic ? 'Public' : 'Private'} room <strong>${room.code}</strong> ready!`;
      this.roomChatLog = Array.isArray(room.chatLog) ? [...room.chatLog] : [];
      this.waitingRoomOpen = true;
    } catch (err) {
      this.roomMsg = err instanceof Error ? err.message : 'Could not connect to server.';
    } finally {
      this.roomBusy = false;
      if (this.visible) this.render();
    }
  }

  private async handleJoinRoomByCode(rawCode: string): Promise<void> {
    if (this.roomBusy) return;
    this.cb.onUiSound();
    const code = rawCode.trim().toUpperCase();
    if (!isValidRoomCode(code)) {
      this.roomMsg = 'Enter a valid 4–8 character room code.';
      this.render();
      return;
    }
    this.roomCodeInput = code;
    this.roomBusy = true;
    this.roomMsg = `Joining ${code}...`;
    this.render();
    try {
      const res = await this.net.joinRoom({
        code,
        name: this.profile.data.name || 'Player_1',
        level: this.profile.level,
        kit: this.profile.data.kit,
        skin: { ...this.profile.data.equipped },
      });
      this.serverBrowserOpen = false;
      if (res.inProgress) {
        this.pendingSpectateRoom = res.room;
        this.roomMsg = `Room ${res.room.code} is currently in a match.`;
      } else if (res.autoSpawning) {
        this.roomChatLog = Array.isArray(res.room.chatLog) ? [...res.room.chatLog] : [];
        this.waitingRoomOpen = false;
        this.roomMsg = `Joining ${res.room.code} — spawning into match...`;
      } else {
        this.roomChatLog = Array.isArray(res.room.chatLog) ? [...res.room.chatLog] : [];
        this.waitingRoomOpen = true;
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to join room.';
      this.roomMsg = msg;
      if (this.serverBrowserOpen) this.browserError = msg;
    } finally {
      this.roomBusy = false;
      if (this.visible) this.render();
    }
  }

  private renderFloatingRoomBarHtml(): string {
    const room = this.net.room;
    if (!room || this.waitingRoomOpen) return '';
    const maxP = room.maxPlayers || 8;
    const statusTxt = room.inMatch ? 'IN MATCH' : 'WAITING';
    return `
      <div class="floating-room-bar">
        <div class="frb-left">
          <span class="frb-dot ${room.inMatch ? 'live' : ''}"></span>
          <span class="frb-text">
            IN ROOM: <b>${escapeAttr(room.code)}</b>
            <span class="frb-sep">•</span>
            <span class="frb-name">${escapeAttr(room.name || room.code)}</span>
            <span class="frb-sep">•</span>
            <span>${room.players.length}/${maxP}</span>
            <span class="frb-sep">•</span>
            <span class="frb-status ${room.inMatch ? 'live' : ''}">${statusTxt}</span>
          </span>
        </div>
        <div class="frb-actions">
          <button type="button" class="frb-btn primary" data-act="open-waiting-room">Back to Room</button>
          <button type="button" class="frb-btn leave" data-act="leave-room">Leave</button>
        </div>
      </div>
    `;
  }

  private renderServerBrowserModalHtml(): string {
    if (!this.serverBrowserOpen) return '';

    const modeBadge = (m: string): string => {
      if (m === 'ffa') return 'DM';
      return m.toUpperCase();
    };
    const mapLabel = (mp: string): string => {
      if (mp === 'random') return 'Random';
      return MAP_LIST.find((x) => x.id === mp)?.name ?? mp;
    };

    const rowsHtml = this.browserLoading
      ? `<tr><td colspan="6" class="sb-empty">Scanning active public rooms...</td></tr>`
      : this.publicRooms.length === 0
        ? `<tr><td colspan="6" class="sb-empty">No public rooms live right now — click <b>Create Public Room</b> to open one!</td></tr>`
        : this.publicRooms
            .map((rm) => {
              const isMine = this.net.room?.code === rm.code;
              const isFull = !rm.inMatch && rm.players >= rm.maxPlayers;
              return `<tr class="${isMine ? 'sb-row-mine' : ''}">
                <td>
                  <div class="sb-room-name">${escapeAttr(rm.name)}</div>
                  <div class="sb-room-sub">${rm.fillBots ? 'Bots ON' : 'PvP Only'} • Code ${escapeAttr(rm.code)}</div>
                </td>
                <td><span class="sb-mode-pill">${escapeAttr(modeBadge(rm.mode))}</span></td>
                <td class="sb-map-cell">${escapeAttr(mapLabel(rm.map))}</td>
                <td class="mono"><b>${rm.players}</b>/${rm.maxPlayers}</td>
                <td><span class="wr-status-pill ${rm.inMatch ? 'live' : ''}">${rm.inMatch ? 'IN MATCH' : 'WAITING'}</span></td>
                <td style="text-align:right;">
                  ${
                    isMine
                      ? `<button type="button" class="mkt-btn" data-act="open-waiting-room" style="color:#fde68a;">In Room</button>`
                      : `<button type="button" class="sb-join-btn" data-join-public="${escapeAttr(rm.code)}" ${isFull || this.roomBusy ? 'disabled' : ''}>${isFull ? 'FULL' : 'JOIN'}</button>`
                  }
                </td>
              </tr>`;
            })
            .join('');

    return `
      <div class="sb-backdrop">
        <div class="sb-modal" role="dialog" aria-label="Public Server Browser">
          <div class="wr-header">
            <div>
              <div class="wr-kicker">ONLINE MATCHMAKING</div>
              <div class="sb-title">PUBLIC SERVER BROWSER</div>
            </div>
            <div class="wr-header-actions">
              <button type="button" class="play-btn sb-create-btn" data-act="create-public-room" ${this.roomBusy ? 'disabled' : ''}>+ Create Public Room</button>
              <button type="button" class="btn-secondary" data-act="refresh-browser" ${this.browserLoading ? 'disabled' : ''} style="padding:7px 12px;font-size:12px;">↻ Refresh</button>
              <button type="button" class="mkt-btn" data-act="close-browser" style="color:#f87171;">✕ Close</button>
            </div>
          </div>
          ${this.browserError ? `<div class="sb-error">${escapeAttr(this.browserError)}</div>` : ''}
          <div class="sb-body">
            <table class="sb-table">
              <thead>
                <tr>
                  <th>Room Name</th>
                  <th>Mode</th>
                  <th>Map</th>
                  <th>Players</th>
                  <th>Status</th>
                  <th style="text-align:right;">Action</th>
                </tr>
              </thead>
              <tbody>${rowsHtml}</tbody>
            </table>
          </div>
          <div class="sb-footer">
            <span>Showing ${this.publicRooms.length} public room${this.publicRooms.length === 1 ? '' : 's'} • Fixed 2:00 rounds • Joining an in-match room lets you spectate</span>
          </div>
        </div>
      </div>
    `;
  }

  private renderWaitingRoomModalHtml(): string {
    const room = this.net.room;
    if (!this.waitingRoomOpen || !room) return '';
    const isHost = this.net.isHost;
    const isAdmin = this.isAdmin();
    const mySid = this.net.socketId;
    const me = room.players.find((m) => m.socketId === mySid);
    const nonHost = room.players.filter((m) => !m.isHost && !m.spectator);
    const readyCount = room.players.filter((m) => m.isHost || m.ready).length;
    const allReady = nonHost.every((m) => m.ready);
    const maxP = room.maxPlayers || 8;

    const modeOpts = (['tdm', 'ctf', 'ffa', 'mirror', 'lms', 'gungame'] as GameMode[])
      .map((m) => `<option value="${m}" ${room.mode === m ? 'selected' : ''}>${MODE_INFO[m].name}</option>`)
      .join('');
    const mapPool = room.mode === 'ctf' ? MAP_LIST.filter((m) => m.id !== 'sandbox') : MAP_LIST;
    const mapOpts = mapPool
      .map((mp) => `<option value="${mp.id}" ${room.map === mp.id ? 'selected' : ''}>${mp.name}</option>`)
      .join('');
    const myKitOpts = KITS.filter((k) => this.profile.hasKit(k.id))
      .map((k) => `<option value="${k.id}" ${this.profile.data.kit === k.id ? 'selected' : ''}>${escapeAttr(k.name)} (${escapeAttr(k.role)})</option>`)
      .join('');

    const playerCards = room.players
      .map((m, idx) => {
        const isSelf = m.socketId === mySid;
        const canKick = !isSelf && (isHost || isAdmin);
        const kitDef = getKit(m.kit);
        const statusHtml = m.isHost
          ? `<span class="wr-pill host">★ HOST</span>`
          : m.spectator
            ? `<span class="wr-pill spec">SPEC</span>`
            : m.ready
              ? `<span class="wr-pill ready">✓ READY</span>`
              : `<span class="wr-pill wait">NOT READY</span>`;

        return `<div class="wr-player-card ${isSelf ? 'self' : ''} ${m.isAdmin ? 'is-admin' : ''}">
          <canvas class="wr-skin-canvas" data-wr-idx="${idx}" width="64" height="78"></canvas>
          <div class="wr-player-info">
            <div class="wr-player-name">${renderStyledNameHtml(m.name, m.isAdmin)}</div>
            <div class="wr-player-meta">
              <span class="chat-lv">Lv. ${m.level}</span>
              <span>•</span>
              <span>${escapeAttr(kitDef.name)}</span>
            </div>
            <div class="wr-player-badges">
              ${statusHtml}
              ${canKick ? `<button type="button" class="wr-kick-btn" data-wr-kick="${escapeAttr(m.socketId)}">Kick</button>` : ''}
            </div>
          </div>
        </div>`;
      })
      .join('');

    const mapName = MAP_LIST.find((m) => m.id === room.map)?.name ?? room.map;

    return `
      <div class="wr-backdrop">
        <div class="wr-modal" role="dialog" aria-label="Waiting Room">
          <div class="wr-header">
            <div class="wr-header-left">
              <div>
                <div class="wr-kicker">${room.isPublic ? 'PUBLIC ROOM' : 'PRIVATE ROOM'} • ${escapeAttr(room.name || room.code)}</div>
                <div class="wr-code-row">
                  <span class="wr-code">${escapeAttr(room.code)}</span>
                  <button type="button" class="mkt-btn" data-act="copy-code">${this.copiedCodeFlash ? '✓ Copied!' : 'Copy Code'}</button>
                  <span class="wr-status-pill ${room.inMatch ? 'live' : ''}">${room.inMatch ? 'LIVE MATCH' : 'WAITING'}</span>
                </div>
              </div>
              <div class="wr-summary-pills">
                <span>${MODE_INFO[room.mode].short}</span>
                <span>${escapeAttr(mapName)}</span>
                <span>2:00</span>
                <span>${room.fillBots ? 'Bots ON' : 'PvP Only'}</span>
              </div>
            </div>
            <div class="wr-header-actions">
              <button type="button" class="btn-secondary" data-act="min-waiting-room" style="padding:7px 12px;font-size:12px;">Back to Lobby</button>
              <button type="button" class="btn-secondary" data-act="leave-room" style="padding:7px 12px;font-size:12px;color:#fca5a5;border-color:rgba(248,113,113,0.4);">Leave Room</button>
            </div>
          </div>

          ${
            this.movedBanner
              ? `<div class="wr-moved-banner">
                  <span>⚡ ${escapeAttr(this.movedBanner)}</span>
                  <button type="button" class="mkt-btn" data-act="dismiss-moved">✕</button>
                </div>`
              : ''
          }

          <div class="wr-host-bar">
            ${
              isHost
                ? `<label>Mode <select id="wrModeSel" class="dev-select">${modeOpts}</select></label>
                   <label>Map <select id="wrMapSel" class="dev-select">${mapOpts}</select></label>
                   <button type="button" class="mkt-btn" data-act="toggle-bots">Bots: <b style="color:${room.fillBots ? '#4ade80' : '#f87171'}">${room.fillBots ? 'ON' : 'OFF'}</b></button>
                   ${
                     room.fillBots
                       ? `<label>Skill <select id="wrBotDiffSel" class="dev-select">
                            <option value="easy" ${(this.profile.data.botDifficulty ?? 'normal') === 'easy' ? 'selected' : ''}>Easy</option>
                            <option value="normal" ${(this.profile.data.botDifficulty ?? 'normal') === 'normal' ? 'selected' : ''}>Normal</option>
                            <option value="hard" ${(this.profile.data.botDifficulty ?? 'normal') === 'hard' ? 'selected' : ''}>Hard</option>
                          </select></label>`
                       : ''
                   }`
                : ''
            }
            <label style="${isHost ? 'margin-left:auto;' : ''}">Your Kit
              <select id="wrKitSel" class="dev-select" ${room.mode === 'gungame' ? 'disabled title="Weapons follow the Gun Game ladder"' : room.mode === 'mirror' ? 'disabled title="Everyone spawns with the same mirrored weapon"' : ''}>${myKitOpts}</select>
            </label>
          </div>

          <div class="wr-body">
            <div class="wr-players-col">
              <div class="wr-col-head"><span>Squad (${room.players.length}/${maxP})</span><span>${readyCount}/${room.players.length} Ready</span></div>
              <div class="wr-players-grid">${playerCards}</div>
            </div>

            <div class="wr-chat-col">
              <div class="wr-col-head"><span>Room Chat</span><span style="color:#4ade80">LIVE</span></div>
              <div class="wr-chat-list">${this.renderRoomChatLinesHtml()}</div>
              <form class="wr-chat-form" id="wrChatForm">
                <input id="wrChatInput" class="text-input" maxlength="120" value="${escapeAttr(this.roomChatDraft)}" placeholder="Message room..." />
                <button type="submit" class="mkt-btn">Send</button>
              </form>
            </div>
          </div>

          <div class="wr-footer">
            <div class="wr-footer-hint">
              ${
                isHost
                  ? allReady
                    ? 'All players ready — launch whenever you are set!'
                    : 'Waiting on players to Ready Up (Host can still Force Start).'
                  : me?.ready
                    ? 'You are READY — waiting for Host to launch the match...'
                    : 'Click READY UP when your kit and skin are set.'
              }
            </div>
            <div class="wr-footer-actions">
              ${
                isHost
                  ? `<button type="button" class="play-btn" data-act="start-online" style="padding:11px 28px;font-size:16px;">${allReady ? `Start Match (${readyCount}/${room.players.length})` : `Force Start (${readyCount}/${room.players.length} Ready)`}</button>`
                  : `<button type="button" class="play-btn ${me?.ready ? 'wr-ready-cancel' : ''}" data-act="toggle-ready" style="padding:11px 28px;font-size:16px;">${me?.ready ? '✓ Ready (Click to Cancel)' : 'Ready Up'}</button>`
              }
            </div>
          </div>
        </div>
      </div>
    `;
  }

  private renderSpectateChoiceModalHtml(): string {
    const rm = this.pendingSpectateRoom;
    if (!rm) return '';
    const mapName = MAP_LIST.find((m) => m.id === rm.map)?.name ?? rm.map;
    return `
      <div class="settings-backdrop">
        <div class="spec-choice-card" role="dialog" aria-label="Match In Progress">
          <div class="wr-kicker">MATCH IN PROGRESS</div>
          <div class="spec-choice-title">ROOM ${escapeAttr(rm.code)}</div>
          <div class="spec-choice-sub">${MODE_INFO[rm.mode].name} • ${escapeAttr(mapName)} • ${rm.players.length} Player${rm.players.length === 1 ? '' : 's'}</div>
          <p class="spec-choice-desc">This match is already underway. You can jump in immediately to watch live and automatically join the next round.</p>
          <div class="spec-choice-actions">
            <button type="button" class="btn-secondary" data-act="spec-cancel">Back to Lobby</button>
            <button type="button" class="play-btn" data-act="spec-confirm" style="padding:10px 24px;font-size:15px;">👁 Spectate Live</button>
          </div>
        </div>
      </div>
    `;
  }

  private renderSettingsModalHtml(): string {
    if (!this.settingsOpen) return '';
    const d = this.profile.data;
    const muted = d.muted;
    const masterPct = Math.round((d.masterVolume ?? 1) * 100);
    const sfxPct = Math.round((d.sfxVolume ?? 1) * 100);
    const annPct = Math.round((d.announcerVolume ?? 1) * 100);
    const assist: AimAssistMode = d.aimAssist ?? 'strong';
    const gfx = d.graphics;
    const presetLabelMap: Record<GraphicsPreset, string> = {
      low: 'LOW',
      balanced: 'BALANCED',
      hd: 'HD',
      ultra: 'ULTRA',
      custom: 'CUSTOM',
    };
    const gfxPresetBadge = presetLabelMap[gfx.preset] ?? 'CUSTOM';
    const gpLabel = this.gamepadConnected
      ? `${this.gamepadBrand === 'playstation' ? 'PlayStation' : this.gamepadBrand === 'xbox' ? 'Xbox' : 'Gamepad'} Connected`
      : 'No Controller Detected — Press any button';
    const controlsGrid =
      this.controlsTab === 'gamepad'
        ? `
            <div class="controls-grid-modal">
              <kbd>Left Stick</kbd><span>Move, Wall-Climb &amp; Pull Down to Crouch (Flick ×2 Drop)</span>
              <kbd>Right Stick</kbd><span>360° Manual Aim (with Controller Aim Assist)</span>
              <kbd>R2 / RT</kbd><span>Fire Weapon / Throw Held Grenade</span>
              <kbd>L2 / LT (or L3)</kbd><span>Hold Crouch (36 px Crouch-Peek Cover)</span>
              <kbd>✕ / A</kbd><span>Jump / Double Jump / Wall-Jump / Hold Jetpack</span>
              <kbd>○ / B</kbd><span>Tactical Dodge Roll (or Cancel Held Grenade)</span>
              <kbd>□ / X</kbd><span>Reload (Tap) • Drop Primary Weapon (Hold)</span>
              <kbd>△ / Y</kbd><span>Swap Weapon (Primary / Secondary / Knife)</span>
              <kbd>R1 / RB</kbd><span>Frag Grenade (Hold for Arc → Release to Throw)</span>
              <kbd>L1 / LB</kbd><span>Smoke Grenade (Hold for Arc → Release to Throw)</span>
              <kbd>R3</kbd><span>Equip Knife • Throw Knife (when Knife equipped)</span>
              <kbd>▲ / ▼ (D-Pad)</kbd><span>Call Tactical Nuke (5-Streak) / Drop Weapon</span>
              <kbd>OPTIONS / START</kbd><span>Pause / Match Menu • SHARE/VIEW: Scoreboard</span>
            </div>
          `
        : `
            <div class="controls-grid-modal">
              <kbd>A / D</kbd><span>Move &amp; Wall-Climb</span>
              <kbd>Space</kbd><span>Jump / Double Jump / Wall-Jump / Jetpack</span>
              <kbd>S / ↓</kbd><span>Crouch (tightens weapon accuracy)</span>
              <kbd>S×2 / S+Space</kbd><span>Drop Through One-Way Platforms</span>
              <kbd>Shift</kbd><span>Tactical Dodge Roll</span>
              <kbd>LMB</kbd><span>Fire Weapon / Throw Equipped Grenade</span>
              <kbd>1 / 2 / 3 / F</kbd><span>Primary / Secondary / Tactical Knife</span>
              <kbd>4 / 5</kbd><span>Hold Frag / Smoke Grenade (RMB Cancels)</span>
              <kbd>G / RMB</kbd><span>Throw Knife (when Knife is equipped)</span>
              <kbd>R / X</kbd><span>Reload / Drop Primary Weapon</span>
              <kbd>N</kbd><span>Call Tactical Nuke (5-Kill Streak)</span>
              <kbd>Tab / Y / Esc</kbd><span>Scoreboard / Chat / Pause Menu</span>
            </div>
          `;
    return `
      <div class="settings-backdrop">
        <div class="settings-card" role="dialog" aria-label="Settings & Controls">
          <div class="settings-head">
            <div>
              <div class="wr-kicker">OPERATOR CONFIG</div>
              <div class="settings-title">SETTINGS &amp; CONTROLS</div>
            </div>
            <button type="button" class="mkt-btn" data-act="close-settings" style="color:#f87171;">✕ Close</button>
          </div>

          <div class="settings-section">
            <div class="settings-sec-head">
              <div class="settings-sec-title" style="margin-bottom:0;">Audio</div>
              <button type="button" class="audio-reset-link" data-act="reset-audio">Reset Audio Defaults</button>
            </div>
            <div class="settings-audio-box">
              <div class="settings-row settings-row-plain">
                <span>All Game Audio</span>
                <button type="button" class="icon-btn" data-act="mute">${muted ? 'SFX: OFF' : 'SFX: ON'}</button>
              </div>
              <label class="vol-row ${muted ? 'is-muted' : ''}" for="volMaster">
                <span class="vol-label">Master Volume</span>
                <input id="volMaster" class="vol-slider" type="range" min="0" max="100" step="1" value="${masterPct}" />
                <span class="vol-val" data-vol-val="masterVolume">${masterPct}%</span>
              </label>
              <label class="vol-row ${muted ? 'is-muted' : ''}" for="volSfx">
                <span class="vol-label">SFX Volume</span>
                <input id="volSfx" class="vol-slider" type="range" min="0" max="100" step="1" value="${sfxPct}" />
                <span class="vol-val" data-vol-val="sfxVolume">${sfxPct}%</span>
              </label>
              <label class="vol-row ${muted ? 'is-muted' : ''}" for="volAnnouncer">
                <span class="vol-label">Announcer Volume</span>
                <input id="volAnnouncer" class="vol-slider" type="range" min="0" max="100" step="1" value="${annPct}" />
                <span class="vol-val" data-vol-val="announcerVolume">${annPct}%</span>
              </label>
            </div>
          </div>

          <div class="settings-section">
            <div class="settings-sec-head">
              <div class="settings-sec-title" style="margin-bottom:0;">Controller &amp; Aim Assist</div>
              <span class="gp-status-badge ${this.gamepadConnected ? 'connected' : ''}">${this.gamepadConnected ? '●' : '○'} ${escapeAttr(gpLabel)}</span>
            </div>
            <div class="settings-audio-box">
              <div class="settings-row settings-row-plain">
                <span>Controller Aim Assist</span>
                <div class="aa-seg-group" role="group" aria-label="Controller Aim Assist Strength">
                  <button type="button" class="aa-seg-btn ${assist === 'off' ? 'active' : ''}" data-aim-assist="off">Off</button>
                  <button type="button" class="aa-seg-btn ${assist === 'standard' ? 'active' : ''}" data-aim-assist="standard">Standard</button>
                  <button type="button" class="aa-seg-btn ${assist === 'strong' ? 'active' : ''}" data-aim-assist="strong">Strong</button>
                </div>
              </div>
              <div class="gp-assist-note">Active strictly when using a PlayStation / Xbox controller — Mouse &amp; Keyboard aiming is completely unaffected.</div>
            </div>
          </div>

          <div class="settings-section">
            <div class="settings-sec-head">
              <div class="settings-sec-title" style="margin-bottom:0;">Graphics Settings</div>
              <span class="gfx-preset-badge ${gfx.preset === 'custom' ? 'is-custom' : ''}">${gfxPresetBadge}</span>
            </div>
            <div class="settings-audio-box gfx-settings-box">
              <div class="settings-row settings-row-plain">
                <span>Quick Preset</span>
                <div class="aa-seg-group" role="group" aria-label="Graphics Quick Presets">
                  <button type="button" class="aa-seg-btn ${gfx.preset === 'low' ? 'active' : ''}" data-gfx-preset="low">Low (Max FPS)</button>
                  <button type="button" class="aa-seg-btn ${gfx.preset === 'balanced' ? 'active' : ''}" data-gfx-preset="balanced">Balanced</button>
                  <button type="button" class="aa-seg-btn ${gfx.preset === 'hd' ? 'active' : ''}" data-gfx-preset="hd">HD (High)</button>
                  <button type="button" class="aa-seg-btn ${gfx.preset === 'ultra' ? 'active' : ''}" data-gfx-preset="ultra">Ultra</button>
                </div>
              </div>
              <div class="gfx-divider"></div>
              <div class="settings-row settings-row-plain">
                <span>Resolution Scale</span>
                <div class="aa-seg-group" role="group" aria-label="Resolution Scale">
                  <button type="button" class="aa-seg-btn ${gfx.resolution === '75' ? 'active' : ''}" data-gfx-res="75">75%</button>
                  <button type="button" class="aa-seg-btn ${gfx.resolution === '100' ? 'active' : ''}" data-gfx-res="100">100% (1.0×)</button>
                  <button type="button" class="aa-seg-btn ${gfx.resolution === '125' ? 'active' : ''}" data-gfx-res="125">125%</button>
                  <button type="button" class="aa-seg-btn ${gfx.resolution === 'native' ? 'active' : ''}" data-gfx-res="native">Native HD</button>
                </div>
              </div>
              <div class="settings-row settings-row-plain">
                <span>Particles &amp; FX</span>
                <div class="aa-seg-group" role="group" aria-label="Particles and Effects">
                  <button type="button" class="aa-seg-btn ${gfx.particles === 'low' ? 'active' : ''}" data-gfx-particles="low">Low</button>
                  <button type="button" class="aa-seg-btn ${gfx.particles === 'medium' ? 'active' : ''}" data-gfx-particles="medium">Medium</button>
                  <button type="button" class="aa-seg-btn ${gfx.particles === 'high' ? 'active' : ''}" data-gfx-particles="high">High</button>
                  <button type="button" class="aa-seg-btn ${gfx.particles === 'max' ? 'active' : ''}" data-gfx-particles="max">Max</button>
                </div>
              </div>
              <div class="settings-row settings-row-plain">
                <span>Glow &amp; Muzzle FX</span>
                <div class="aa-seg-group" role="group" aria-label="Glow and Muzzle Effects">
                  <button type="button" class="aa-seg-btn ${!gfx.glow ? 'active' : ''}" data-gfx-glow="off">Off</button>
                  <button type="button" class="aa-seg-btn ${gfx.glow ? 'active' : ''}" data-gfx-glow="on">On</button>
                </div>
              </div>
              <div class="settings-row settings-row-plain">
                <span>Cloth Physics</span>
                <div class="aa-seg-group" role="group" aria-label="BackGear Cloth Physics">
                  <button type="button" class="aa-seg-btn ${gfx.cloth === 'simple' ? 'active' : ''}" data-gfx-cloth="simple">Simple (3)</button>
                  <button type="button" class="aa-seg-btn ${gfx.cloth === 'standard' ? 'active' : ''}" data-gfx-cloth="standard">Standard (4)</button>
                  <button type="button" class="aa-seg-btn ${gfx.cloth === 'full' ? 'active' : ''}" data-gfx-cloth="full">Full (6)</button>
                </div>
              </div>
              <div class="settings-row settings-row-plain">
                <span>Blood &amp; Scorch Decals</span>
                <div class="aa-seg-group" role="group" aria-label="Blood and Scorch Decals">
                  <button type="button" class="aa-seg-btn ${gfx.decals === 'off' ? 'active' : ''}" data-gfx-decals="off">Off</button>
                  <button type="button" class="aa-seg-btn ${gfx.decals === 'low' ? 'active' : ''}" data-gfx-decals="low">Low</button>
                  <button type="button" class="aa-seg-btn ${gfx.decals === 'full' ? 'active' : ''}" data-gfx-decals="full">Full</button>
                </div>
              </div>
              <div class="settings-row settings-row-plain">
                <span>Ragdoll Limit</span>
                <div class="aa-seg-group" role="group" aria-label="Ragdoll Limit">
                  <button type="button" class="aa-seg-btn ${gfx.ragdollLimit === 0 ? 'active' : ''}" data-gfx-ragdolls="0">Off</button>
                  <button type="button" class="aa-seg-btn ${gfx.ragdollLimit === 4 ? 'active' : ''}" data-gfx-ragdolls="4">4</button>
                  <button type="button" class="aa-seg-btn ${gfx.ragdollLimit === 8 ? 'active' : ''}" data-gfx-ragdolls="8">8</button>
                  <button type="button" class="aa-seg-btn ${gfx.ragdollLimit === 12 ? 'active' : ''}" data-gfx-ragdolls="12">12</button>
                </div>
              </div>
              <div class="settings-row settings-row-plain">
                <span>Camera Kick &amp; Shake</span>
                <div class="aa-seg-group" role="group" aria-label="Camera Kick and Screen Shake">
                  <button type="button" class="aa-seg-btn ${!gfx.cameraShake ? 'active' : ''}" data-camera-shake="off">Off</button>
                  <button type="button" class="aa-seg-btn ${gfx.cameraShake ? 'active' : ''}" data-camera-shake="on">On</button>
                </div>
              </div>
              <div class="gp-assist-note">100% (1.0×) keeps 1:1 sharpness without 2×–4× HiDPI fill-rate drops. Zero hidden automatic downgrades — every visual option stays exactly where you set it.</div>
            </div>
          </div>

          <div class="settings-section">
            <div class="settings-sec-head">
              <div class="settings-sec-title" style="margin-bottom:0;">Controls</div>
              <div class="aa-seg-group">
                <button type="button" class="aa-seg-btn ${this.controlsTab === 'kbm' ? 'active' : ''}" data-controls-tab="kbm">Keyboard + Mouse</button>
                <button type="button" class="aa-seg-btn ${this.controlsTab === 'gamepad' ? 'active' : ''}" data-controls-tab="gamepad">Controller (PS / Xbox)</button>
              </div>
            </div>
            ${controlsGrid}
          </div>
        </div>
      </div>
    `;
  }

  private paintWaitingRoomSkins(): void {
    const r = this.root;
    const room = this.net.room;
    if (!r || !room) return;
    const chatBox = r.querySelector<HTMLElement>('.wr-chat-list');
    if (chatBox) chatBox.scrollTop = chatBox.scrollHeight;

    r.querySelectorAll<HTMLCanvasElement>('.wr-skin-canvas').forEach((c) => {
      const idx = Number(c.dataset.wrIdx);
      const m = room.players[idx];
      const ctx = c.getContext('2d');
      if (!ctx || !m) return;
      ctx.clearRect(0, 0, c.width, c.height);
      const kit = getKit(m.kit);
      const pose = computePose({
        x: 0,
        y: 0,
        facing: 1,
        aim: -0.06,
        crouch: false,
        roll: -1,
        rollDir: 1,
        runPhase: 0,
        speed: 0,
        grounded: true,
        vy: 0,
        wall: 0,
        ladder: false,
        holster: false,
        climbPhase: 0,
        weapon: kit.primary,
        slash: -1,
        recoil: 0,
        reload: -1,
        switching: 0,
        jumpsUsed: 0,
        time: 0.4,
        vx: 0,
      });
      ctx.save();
      ctx.translate(c.width / 2 - 4, c.height - 9);
      ctx.scale(1.12, 1.12);
      drawStickman(ctx, pose, { skin: m.skin, team: 0 });
      ctx.restore();
    });
  }

  private paintKitIcons(): void {
    const r = this.root;
    if (!r) return;
    r.querySelectorAll<HTMLCanvasElement>('.kit-weapon-canvas').forEach((c) => {
      const ctx = c.getContext('2d');
      const id = c.dataset.weapon as Parameters<typeof drawWeaponIcon>[1];
      if (!ctx || !id) return;
      ctx.clearRect(0, 0, c.width, c.height);
      drawWeaponIcon(ctx, id, c.width / 2, c.height / 2, c.width - 26, c.height - 10, 'rich');
    });
  }

  private paintRouletteIcons(): void {
    const r = this.root;
    if (!r) return;
    const viewport = r.querySelector<HTMLElement>('#rouletteViewport');
    const strip = r.querySelector<HTMLElement>('#rouletteStrip');

    r.querySelectorAll<HTMLCanvasElement>('.rcard-canvas').forEach((c) => {
      const idx = Number(c.dataset.rcanvas);
      const drop = this.rouletteItems[idx];
      const ctx = c.getContext('2d');
      if (!ctx || !drop) return;
      ctx.clearRect(0, 0, c.width, c.height);
      const cx = c.width / 2;
      const cy = c.height / 2;

      if (drop.kind === 'coins') {
        drawStrekasBadge(ctx, cx, cy, 17);
        return;
      }
      if (drop.kind === 'xp') {
        ctx.save();
        ctx.translate(cx, cy);
        ctx.fillStyle = '#38bdf8';
        ctx.beginPath();
        ctx.moveTo(0, -16);
        ctx.lineTo(15, 2);
        ctx.lineTo(7, 2);
        ctx.lineTo(7, 15);
        ctx.lineTo(-7, 15);
        ctx.lineTo(-7, 2);
        ctx.lineTo(-15, 2);
        ctx.closePath();
        ctx.fill();
        ctx.restore();
        return;
      }
      if (drop.kind === 'kit') {
        const kit = getKit(drop.kitId as KitId);
        drawWeaponIcon(ctx, kit.primary, cx, cy, 68, 28, '#f8fafc');
        return;
      }

      const item = drop.item;
      if (item.category === 'weapon') {
        const col = item.value === 'default' ? '#cbd5e1' : resolveSkinColor(item.value, 0.5);
        drawWeaponIcon(ctx, 'ar', cx, cy, 68, 26, col, item.value, 0.5);
        return;
      }
      if (item.category === 'color') {
        ctx.save();
        ctx.translate(cx, cy);
        const col = resolveSkinColor(item.value, 0.45);
        ctx.fillStyle = col;
        ctx.strokeStyle = item.rarity === 'mythic' ? '#e9d5ff' : '#ffffff';
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.moveTo(0, -16);
        ctx.lineTo(15, 0);
        ctx.lineTo(0, 16);
        ctx.lineTo(-15, 0);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
        if (item.value === 'rainbow') {
          ctx.fillStyle = '#22d3ee';
          ctx.beginPath();
          ctx.arc(-5, -3, 4.5, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = '#ffd44d';
          ctx.beginPath();
          ctx.arc(5, 3, 4.5, 0, Math.PI * 2);
          ctx.fill();
        } else if (item.value === 'royal_amethyst') {
          ctx.fillStyle = '#f5d0fe';
          ctx.beginPath();
          ctx.arc(0, 0, 4.5, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();
        return;
      }

      // Back / Neck Gear: full stickman torso preview with breezy cape/scarf/pack motion
      if (item.category === 'back') {
        const tempSkin: SkinLoadout = {
          ...DEFAULT_SKIN,
          color: '#f5b942',
          head: 'none',
          visor: 'none',
          backGear: item.value as BackGear,
        };
        const pose = computePose({
          x: 0,
          y: 0,
          facing: 1,
          aim: -0.05,
          crouch: false,
          roll: -1,
          rollDir: 1,
          runPhase: 0,
          speed: 0.4,
          grounded: true,
          vy: 0,
          wall: 0,
          ladder: false,
          holster: true,
          climbPhase: 0,
          weapon: 'knife',
          slash: -1,
          recoil: 0,
          reload: -1,
          switching: 0,
          jumpsUsed: 0,
          time: 0.85,
          vx: 155,
        });
        ctx.save();
        ctx.beginPath();
        ctx.rect(0, 0, c.width, c.height);
        ctx.clip();
        ctx.translate(cx + 9, cy + 28);
        ctx.scale(1.1, 1.1);
        drawStickman(ctx, pose, { skin: tempSkin, team: 0 });
        ctx.restore();
        return;
      }

      // Head gear, Masks, or Visors: draw crisp magnified head silhouette
      if (item.category === 'head' && isFullFaceMask(item.value)) {
        ctx.save();
        ctx.translate(cx + 1, cy + 1);
        ctx.scale(1.9, 1.9);
        if (item.value === 'blonde_girl') {
          drawBlondeBackHair(ctx, 0, -1, 1, 0, 0, 0.5);
        }
        ctx.fillStyle = '#0b0c0f';
        ctx.beginPath();
        ctx.arc(0, -1, 8, 0, Math.PI * 2);
        ctx.fill();
        drawStickmanMask(ctx, item.value as HeadGear, 0, -1, 1, 0, 0, 0.5);
        ctx.restore();
        return;
      }

      // Tactical helmet/cap/crown/visor head preview
      const tempSkin: SkinLoadout = {
        ...DEFAULT_SKIN,
        color: '#f5b942',
        head: (item.category === 'head' ? item.value : 'none') as HeadGear,
        visor: (item.category === 'visor' ? item.value : 'none') as VisorGear,
        backGear: 'none',
      };
      const pose = computePose({
        x: 0,
        y: 0,
        facing: 1,
        aim: 0,
        crouch: false,
        roll: -1,
        rollDir: 1,
        runPhase: 0,
        speed: 0,
        grounded: true,
        vy: 0,
        wall: 0,
        ladder: false,
        holster: true,
        climbPhase: 0,
        weapon: 'knife',
        slash: -1,
        recoil: 0,
        reload: -1,
        switching: 0,
        jumpsUsed: 0,
        time: 0.6,
        vx: 0,
      });
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, c.width, c.height);
      ctx.clip();
      ctx.translate(cx - pose.head.x * 2.0, cy + 3 - pose.head.y * 2.0);
      ctx.scale(2.0, 2.0);
      drawStickman(ctx, pose, { skin: tempSkin, team: 0 });
      ctx.restore();
    });

    // Position strip when idle or settled on a completed winner using exact DOM card offset
    if (!this.openingCrate && viewport && strip) {
      const vw = viewport.clientWidth || 560;
      const idx = this.lastDrop ? ROULETTE_WIN_INDEX : 3;
      const jitter = this.lastDrop ? this.rouletteJitter : 0;
      const cardEl = strip.querySelector<HTMLElement>(`[data-ridx="${idx}"]`);
      const cardCenter = cardEl
        ? cardEl.offsetLeft + cardEl.offsetWidth / 2
        : idx * ROULETTE_PITCH + ROULETTE_CARD_W / 2;
      const tx = vw / 2 - (cardCenter + jitter);
      strip.style.transform = `translate3d(${tx.toFixed(2)}px, 0, 0)`;
    }
  }

  private runRouletteAnimation(drop: CrateDrop): void {
    cancelAnimationFrame(this.rouletteRaf);
    const r = this.root;
    if (!r) return;
    const viewport = r.querySelector<HTMLElement>('#rouletteViewport');
    const strip = r.querySelector<HTMLElement>('#rouletteStrip');
    const frame = r.querySelector<HTMLElement>('#rouletteFrame');
    const needle = r.querySelector<HTMLElement>('#rouletteNeedle');
    if (!viewport || !strip) {
      this.openingCrate = false;
      this.render();
      return;
    }

    const vw = viewport.clientWidth || 560;
    const startCard = strip.querySelector<HTMLElement>('[data-ridx="1"]');
    const winCard = strip.querySelector<HTMLElement>(`[data-ridx="${ROULETTE_WIN_INDEX}"]`);
    const startCenter = startCard
      ? startCard.offsetLeft + startCard.offsetWidth / 2
      : 1 * ROULETTE_PITCH + ROULETTE_CARD_W / 2;
    const winCenter = winCard
      ? winCard.offsetLeft + winCard.offsetWidth / 2
      : ROULETTE_WIN_INDEX * ROULETTE_PITCH + ROULETTE_CARD_W / 2;
    const startX = vw / 2 - startCenter;
    const targetX = vw / 2 - (winCenter + this.rouletteJitter);
    const t0 = performance.now();
    let lastCardIdx = 1;
    let needleDeflect = 0;

    const step = (now: number) => {
      if (!this.root || this.tab !== 'crates' || !strip.isConnected) {
        this.openingCrate = false;
        this.rouletteRaf = 0;
        return;
      }

      const u = Math.min(1, (now - t0) / ROULETTE_DURATION_MS);
      // Smooth quintic deceleration (~4.05s total): fast initial burst, long suspenseful crawl at end
      const ease = 1 - Math.pow(1 - u, 4.7);
      const curX = startX + (targetX - startX) * ease;
      strip.style.transform = `translate3d(${curX.toFixed(2)}px, 0, 0)`;

      const needlePosInStrip = vw / 2 - curX;
      const cardIdx = Math.floor(needlePosInStrip / ROULETTE_PITCH);
      if (cardIdx > lastCardIdx) {
        lastCardIdx = cardIdx;
        this.cb.onRouletteTick(u);
        needleDeflect = Math.min(1, (1 - u) * 1.15 + 0.25);
      }

      needleDeflect *= 0.82;
      if (needle) {
        needle.style.transform = `translateX(-50%) rotate(${(-needleDeflect * 7).toFixed(2)}deg)`;
      }

      // Subtle decaying mechanical shake (zero harsh flashes)
      if (frame) {
        const shakeAmp = Math.max(0, 1 - u * 1.25) * 1.45;
        if (shakeAmp > 0.06) {
          const sx = (Math.sin(now * 0.09) * shakeAmp).toFixed(2);
          const sy = (Math.cos(now * 0.12) * shakeAmp * 0.7).toFixed(2);
          frame.style.transform = `translate3d(${sx}px, ${sy}px, 0)`;
        } else {
          frame.style.transform = 'none';
        }
      }

      if (u < 1) {
        this.rouletteRaf = requestAnimationFrame(step);
      } else {
        this.rouletteRaf = 0;
        this.openingCrate = false;
        if (frame) frame.style.transform = 'none';
        if (needle) needle.style.transform = 'translateX(-50%)';
        this.cb.onCrateReveal(drop.rarity);
        this.render();
      }
    };

    this.rouletteRaf = requestAnimationFrame(step);
  }

  private startSkinPreview(): void {
    const c = this.root?.querySelector<HTMLCanvasElement>('#skinPreview');
    if (!c) return;
    const ctx = c.getContext('2d');
    if (!ctx) return;

    let lastPaint = 0;
    const previewSkin: SkinLoadout = { ...this.profile.data.equipped };

    const tick = (now: number) => {
      if (!this.root || !c.isConnected || (this.tab !== 'collection' && this.tab !== 'market' && this.tab !== 'profile')) {
        this.previewRaf = 0;
        return;
      }

      // Pause preview canvas work when tab is backgrounded or covered by a full-screen modal
      if (document.hidden || this.waitingRoomOpen || this.serverBrowserOpen || this.settingsOpen) {
        lastPaint = now;
        this.previewRaf = requestAnimationFrame(tick);
        return;
      }

      // Pace live lobby preview smoothly at ~30 FPS across 60/120/144 Hz monitors to keep Lobby UI ultra-responsive
      const elapsedMs = lastPaint === 0 ? 33 : now - lastPaint;
      if (elapsedMs < 32) {
        this.previewRaf = requestAnimationFrame(tick);
        return;
      }
      lastPaint = now;
      const stepDt = Math.min(0.05, elapsedMs / 1000);
      this.previewT += stepDt;

      ctx.clearRect(0, 0, c.width, c.height);

      const floorY = c.height - 20;
      const sc = c.height < 166 ? 1.85 : 2.1;

      ctx.fillStyle = 'rgba(0,0,0,0.4)';
      ctx.beginPath();
      ctx.ellipse(c.width / 2, floorY + 2, 26, 5.5, 0, 0, Math.PI * 2);
      ctx.fill();

      // Reuse previewSkin object (zero per-frame allocations) and composite hovered Black Market item
      const eq = this.profile.data.equipped;
      previewSkin.color = eq.color;
      previewSkin.head = eq.head;
      previewSkin.visor = eq.visor;
      previewSkin.weapon = eq.weapon;
      previewSkin.backGear = eq.backGear ?? 'none';
      if (this.tab === 'market' && this.marketPreviewSkinId) {
        const previewItem = getSkinById(this.marketPreviewSkinId);
        if (previewItem) {
          if (previewItem.category === 'color') previewSkin.color = previewItem.value;
          else if (previewItem.category === 'head') previewSkin.head = previewItem.value as HeadGear;
          else if (previewItem.category === 'visor') previewSkin.visor = previewItem.value as VisorGear;
          else if (previewItem.category === 'weapon') previewSkin.weapon = previewItem.value;
          else if (previewItem.category === 'back') previewSkin.backGear = previewItem.value as BackGear;
        }
      }

      const kit = getKit(this.profile.data.kit);
      // Gentle breathing sway + virtual lobby breeze so capes, scarves, wings & plumes visibly billow
      const breezeVx = 58 + Math.sin(this.previewT * 1.8) * 44;
      const breathBob = Math.sin(this.previewT * 2.2) * 0.5;
      const pose = computePose({
        x: 0,
        y: breathBob,
        facing: 1,
        aim: Math.sin(this.previewT * 1.4) * 0.12 - 0.06,
        crouch: false,
        roll: -1,
        rollDir: 1,
        runPhase: 0,
        speed: 0,
        grounded: true,
        vy: Math.cos(this.previewT * 2.2) * 14,
        wall: 0,
        ladder: false,
        holster: false,
        climbPhase: 0,
        weapon: kit.primary,
        slash: -1,
        recoil: 0,
        reload: -1,
        switching: 0,
        jumpsUsed: 0,
        time: this.previewT,
        vx: breezeVx,
      });

      this.previewBackSim.step(
        previewSkin.backGear,
        pose.neck,
        pose.hip,
        pose.facing,
        breezeVx,
        pose.vy ?? 0,
        this.previewT,
        stepDt,
        { previewBreeze: 1.4 },
      );

      ctx.save();
      ctx.translate(c.width / 2 - 2, floorY);
      ctx.scale(sc, sc);
      drawStickman(ctx, pose, { skin: previewSkin, team: 0, backSim: this.previewBackSim });
      ctx.restore();

      this.previewRaf = requestAnimationFrame(tick);
    };
    this.previewRaf = requestAnimationFrame(tick);
  }
}

function formatMmSs(ms: number): string {
  const totalSec = Math.max(0, Math.ceil(ms / 1000));
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function formatMarketCooldownLabel(status: ReturnType<typeof getMarketRefreshStatus>): string {
  if (status.mode === 'full') return 'Full 8-slot lineup rotation ready';
  if (status.mode === 'partial') return `2-slot rotation ready • Full reset in ${formatMmSs(status.fullRemainingMs)}`;
  return `Next 2-slot rotation: ${formatMmSs(status.partialRemainingMs)} • Full reset: ${formatMmSs(status.fullRemainingMs)}`;
}

function escapeAttr(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
