import { MODE_INFO, type GameMode, type KitId, type MapId, type MatchDuration } from '../core/types';
import {
  buyMarketListing,
  cancelPlayerListing,
  ensureMarketListings,
  getQuicksellQuote,
  listPlayerSkin,
  openContrabandCrate,
  recordQuicksell,
  rollRouletteDecoyDrop,
  simulateMarketSales,
  type CrateDrop,
} from '../data/contraband';
import { KITS, getKit } from '../data/kits';
import {
  DEFAULT_SKIN,
  RARITY_META,
  SKIN_ITEMS,
  getSkinById,
  isFullFaceMask,
  type HeadGear,
  type Rarity,
  type SkinCategory,
  type VisorGear,
} from '../data/skins';
import { CONTRABAND_CRATE_PRICE, type Profile } from '../data/storage';
import { computePose, drawBlondeBackHair, drawStickman, drawStickmanMask } from '../entities/Stickman';
import { drawWeaponIcon } from '../entities/Weapon';
import { MAP_LIST } from '../maps/MapBase';
import { isValidRoomCode } from '../net/NetAdapter';
import type { NetworkClient } from '../network/NetworkClient';
import { isAdminAccount } from '../services/admin';
import { flushCloudProfileSync, type AccountSummary } from '../services/supabase';
import { SocialPanel } from './SocialPanel';
import { drawStrekasBadge, strekasIconSvg } from './StrekasIcon';

export interface MenuCallbacks {
  onPlay: () => void;
  onStartOnline: () => void;
  onToggleMute: () => boolean;
  onUiSound: () => void;
  onCoinSound: () => void;
  onRouletteTick: (progress: number) => void;
  onCrateReveal: (rarity: Rarity) => void;
  onOpenAdmin?: () => void;
  onIdentityChanged?: () => void;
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
  private roomMsg = 'Create a room code or join a friend online.';
  private roomCodeInput = '';
  private roomBusy = false;
  private previewRaf = 0;
  private previewT = 0;

  // CS-style horizontal crate roulette & reveal state
  private openingCrate = false;
  private lastDrop: CrateDrop | null = null;
  private rouletteItems: CrateDrop[] = [];
  private rouletteJitter = 0;
  private rouletteRaf = 0;

  // Black Market state
  private marketSubTab: MarketSubTab = 'market';
  private marketMsg = '';
  private marketSeed = 1;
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
    });
    void this.social.init().then(() => {
      this.syncLobbyPresence();
    });
  }

  private syncLobbyPresence(): void {
    this.net.syncLobbyClient({
      callsign: this.profile.data.name || 'Player_1',
      isGuest: this.profile.isGuest,
      level: this.profile.level,
      kit: this.profile.data.kit,
      skin: { ...this.profile.data.equipped },
    });
  }

  getAccount(): AccountSummary | null {
    return this.social.account;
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

  refresh(): void {
    if (this.visible) this.render();
  }

  get visible(): boolean {
    return this.root !== null;
  }

  show(): void {
    this.hide();
    // Simulate occasional trader purchases when returning to lobby
    const sale = simulateMarketSales(this.profile);
    if (sale) {
      this.marketMsg = `SOLD ${sale.soldSkin.name} on Black Market for +${sale.price} Strekas!`;
      this.cb.onCoinSound();
    }
    this.marketSeed++;
    ensureMarketListings(this.profile);
    this.syncLobbyPresence();
    this.render();
  }

  hide(): void {
    cancelAnimationFrame(this.previewRaf);
    this.previewRaf = 0;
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

  private render(): void {
    // Save scroll positions across re-renders so equipping skins never jumps to the top
    const prevLeftScroll = this.root?.querySelector<HTMLElement>('.panel')?.scrollTop ?? 0;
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
    const curDur: MatchDuration = room ? room.duration : p.data.duration ?? 60;
    const rawMap = room ? room.map : p.data.map ?? 'industrial';
    const curMap: MapId = mode === 'ctf' && rawMap === 'sandbox' ? 'industrial' : rawMap;
    const muted = p.data.muted;
    const xpPct = Math.min(100, Math.round((p.xp / Math.max(1, p.xpNeeded)) * 100));

    const modeButtons = (['tdm', 'ctf', 'ffa', 'lms'] as GameMode[])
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

    const durButtons = ([60, 90, 120] as MatchDuration[])
      .map((d) => `<button class="dur-btn ${curDur === d ? 'active' : ''}" data-dur="${d}">${d}s</button>`)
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

    const roomPanelHtml = room
      ? `
        <div class="panel-title"><span>Private Room</span><span class="mode-tag" style="color:#4ade80">${this.net.pingMs ? `${this.net.pingMs}ms` : 'ONLINE'}</span></div>
        <div class="room-code-bar">
          <span class="room-code-val">${room.code}</span>
          <div style="display:flex;gap:4px;">
            <button class="mkt-btn" data-act="copy-code">Copy</button>
            <button class="mkt-btn" data-act="leave-room" style="color:#f87171;">Leave</button>
          </div>
        </div>
        <div class="room-players">
          ${room.players
            .map(
              (m) => `<div class="room-player-row">
                <span><span class="chat-lv">[Lv.${m.level}]</span> ${escapeAttr(m.name)}</span>
                <span class="mode-tag" style="color:${m.isHost ? '#f5b942' : m.spectator ? '#38bdf8' : '#4ade80'}">${m.isHost ? 'HOST' : m.spectator ? 'SPEC' : 'READY'}</span>
              </div>`,
            )
            .join('')}
        </div>
        ${
          isHost
            ? `<label class="room-toggle" data-act="toggle-bots">
                <span>Fill with Bots</span>
                <span style="color:${room.fillBots ? '#4ade80' : '#f87171'}">${room.fillBots ? 'ON' : 'OFF (PvP)'}</span>
              </label>`
            : `<div class="room-status">Fill with Bots: <strong>${room.fillBots ? 'ON' : 'OFF'}</strong> • Waiting for host to start...</div>`
        }
      `
      : `
        <div class="panel-title"><span>Private Room (Code)</span><span class="mode-tag">ONLINE</span></div>
        <div class="room-row">
          <input id="roomCode" class="text-input" maxlength="8" value="${escapeAttr(this.roomCodeInput)}" placeholder="ROOM CODE" style="text-transform:uppercase;letter-spacing:0.1em;font-family:var(--font-mono)" />
        </div>
        <div class="room-row">
          <button class="btn-secondary" data-act="create-room" ${this.roomBusy ? 'disabled' : ''}>Create Room</button>
          <button class="btn-secondary" data-act="join-room" ${this.roomBusy ? 'disabled' : ''}>Join Room</button>
        </div>
        <div class="room-status">${this.roomMsg}</div>
      `;

    const playBtnHtml = room
      ? isHost
        ? `<button class="play-btn" data-act="start-online">Start Online Match</button>`
        : `<button class="play-btn" disabled style="opacity:0.6;cursor:default;">Waiting for Host...</button>`
      : `<button class="play-btn" data-act="play">Play Match</button>`;

    this.root.innerHTML = `
      <div class="menu-topbar">
        <div>
          <div class="brand-title">STRE<span>KA</span></div>
          <div class="brand-sub">2D Tactical Stickman Shooter</div>
        </div>
        <div class="top-right-bar">
          ${this.isAdmin() ? `<button type="button" class="dev-pill-btn" data-act="open-dev" title="Developer &amp; God Mode Console (F9)">⚙ DEV</button>` : ''}
          ${this.social.renderTopBarAccountHtml()}
          <div class="xp-pill">
            <div class="xp-pill-head"><span>LV. ${p.level}</span><span>${p.xp}/${p.xpNeeded} XP</span></div>
            <div class="xp-bar"><i style="width:${xpPct}%"></i></div>
          </div>
          <div class="coin-pill" title="Strekas">${strekasIconSvg(18)}<span>${p.coins}</span><small class="streka-unit">STREKAS</small></div>
          <button class="icon-btn" data-act="mute">${muted ? 'SFX: OFF' : 'SFX: ON'}</button>
        </div>
      </div>

      <div class="menu-grid">
        <div class="panel panel-left">
          <div class="panel-title"><span>Game Mode</span><span>${room && !isHost ? 'HOST PICKS' : `${curDur}s Round`}</span></div>
          <div class="mode-list">${modeButtons}</div>
          <div class="panel-title" style="margin-top:0;"><span>Match Length</span><span>${curDur}s</span></div>
          <div class="dur-row">${durButtons}</div>
          <div class="panel-title" style="margin-top:0;"><span>Arena Map</span><span>${mode === 'ctf' ? '3 CTF Maps' : '4 Maps'}</span></div>
          <div class="map-grid-compact">${mapButtons}</div>
        </div>

        <div class="panel">
          <div class="center-tabs">
            <button class="tab-btn ${this.tab === 'kits' ? 'active' : ''}" data-tab="kits">Kits</button>
            <button class="tab-btn ${this.tab === 'crates' ? 'active' : ''}" data-tab="crates">Crates</button>
            <button class="tab-btn ${this.tab === 'collection' ? 'active' : ''}" data-tab="collection">Collection</button>
            <button class="tab-btn ${this.tab === 'market' ? 'active' : ''}" data-tab="market">Market</button>
            <button class="tab-btn ${this.tab === 'profile' ? 'active' : ''}" data-tab="profile">Profile</button>
            <button class="tab-btn ${this.tab === 'friends' ? 'active' : ''}" data-tab="friends">Friends${this.social.badgeCount > 0 ? `<span class="tab-badge">${this.social.badgeCount}</span>` : ''}</button>
          </div>
          ${centerContent}
        </div>

        <div class="panel">
          <div class="panel-title"><span>Operator</span><span>${p.isGuest ? 'GUEST' : `Lv. ${p.level}`}</span></div>
          <div>
            <label class="field-label" for="callsign">${p.isGuest ? 'Guest Callsign' : 'Account Username'}</label>
            <input id="callsign" class="text-input" maxlength="16" value="${escapeAttr(p.data.name)}" placeholder="Player_1" ${!p.isGuest && this.social.account ? 'readonly title="Signed-in account username"' : ''} />
          </div>

          ${roomPanelHtml}

          <div class="controls-mini">
            <kbd>A / D</kbd><span>Move &amp; Wall-Climb</span>
            <kbd>Space</kbd><span>Jump / Wall-Jump</span>
            <kbd>S×2</kbd><span>Crouch / Drop Platform</span>
            <kbd>Shift</kbd><span>Dodge Roll</span>
            <kbd>4 / 5</kbd><span>Frag / Smoke Grenade</span>
            <kbd>G / X</kbd><span>Throw Knife / Drop Gun</span>
            <kbd>N</kbd><span>Call Nuke (5-Streak)</span>
            <kbd>Tab</kbd><span>Scoreboard • Y Chat</span>
          </div>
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
            <span class="mr-mode">${MODE_INFO[mode].short} • ${curDur}s</span>
            <span class="mr-sep">/</span>
            <span class="mr-map">${escapeAttr(MAP_LIST.find((m) => m.id === curMap)?.name ?? 'Arena')}</span>
            <span class="mr-sep">/</span>
            <span class="mr-kit">★ ${escapeAttr(getKit(p.data.kit).name)}</span>
          </div>
          ${playBtnHtml}
        </div>
      </div>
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

    // Restore scroll positions
    const leftEl = this.root.querySelector<HTMLElement>('.panel');
    const skinEl = this.root.querySelector<HTMLElement>('.skin-lists');
    const marketEl = this.root.querySelector<HTMLElement>('.market-wrap');
    const kitEl = this.root.querySelector<HTMLElement>('.kits-grid');
    const profEl = this.root.querySelector<HTMLElement>('.profile-wrap');
    const friendsEl = this.root.querySelector<HTMLElement>('.friends-list-scroll');
    const dmEl = this.root.querySelector<HTMLElement>('.dm-messages');
    if (leftEl) leftEl.scrollTop = prevLeftScroll;
    if (skinEl) skinEl.scrollTop = prevSkinScroll;
    if (marketEl) marketEl.scrollTop = prevMarketScroll;
    if (kitEl) kitEl.scrollTop = prevKitScroll;
    if (profEl) profEl.scrollTop = prevProfileScroll;
    if (friendsEl) friendsEl.scrollTop = prevFriendsScroll;
    if (dmEl && prevDmScroll > 0) dmEl.scrollTop = prevDmScroll;

    cancelAnimationFrame(this.previewRaf);
    if (this.tab === 'collection' || this.tab === 'profile') this.startSkinPreview();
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
      return `<div class="kit-card ${active ? 'active' : ''}" data-kit="${k.id}">
        <div class="kit-card-head">
          <span class="kit-name" style="color:${active ? '#ffd166' : '#eef1f5'}">${k.name}</span>
          <span class="kit-role">${k.role}</span>
        </div>
        <canvas class="kit-weapon-canvas" data-weapon="${k.primary}" width="220" height="44"></canvas>
        <div class="kit-desc">${k.desc}</div>
        ${k.perkTag ? `<div class="kit-perk">${k.perkTag}</div>` : ''}
        <div class="kit-foot">
          <span style="color:#8b94a3;font-size:11px;">+ ${k.secondary.toUpperCase()}</span>
          ${actionBtn}
        </div>
      </div>`;
    }).join('');
    return `<div class="kits-grid">${cards}</div>`;
  }

  private ensureIdleRouletteItems(): void {
    if (this.rouletteItems.length === ROULETTE_TOTAL_CARDS) return;
    const showcaseIds = [
      'h_trump',
      'h_troll',
      'h_blonde',
      'h_ghostface',
      'c_prism',
      'w_prism',
      'v_rainbow',
      'h_crown',
      'w_gold',
      'c_violet',
      'h_helmet',
      'c_cyan',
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

  private buildCratesHtml(): string {
    this.ensureIdleRouletteItems();
    const canAfford = this.profile.coins >= CONTRABAND_CRATE_PRICE;
    const settledWinner = !this.openingCrate && this.lastDrop !== null;

    const cardsHtml = this.rouletteItems
      .map((drop, idx) => {
        const meta = RARITY_META[drop.rarity];
        const isLeg = drop.rarity === 'legendary';
        const isWin = settledWinner && idx === ROULETTE_WIN_INDEX;
        const subTag =
          drop.kind === 'skin'
            ? drop.item.category === 'head' && isFullFaceMask(drop.item.value)
              ? 'MASK'
              : drop.item.category.toUpperCase()
            : drop.kind === 'coins'
              ? 'STREKAS'
              : drop.kind.toUpperCase();
        return `<div class="roulette-card rarity-${drop.rarity} ${isWin ? 'winner' : ''}" data-ridx="${idx}" style="--rar-col:${meta.color};--rar-bg:${meta.bg};">
          <div class="rcard-top ${isLeg ? 'rainbow-bar' : ''}" style="${isLeg ? '' : `background:${meta.color}`}"></div>
          <canvas class="rcard-canvas" data-rcanvas="${idx}" width="88" height="56"></canvas>
          <div class="rcard-name ${isLeg ? 'rarity-legendary-text' : ''}">${escapeAttr(drop.kind === 'skin' ? drop.item.name : drop.label)}</div>
          <div class="rcard-sub" style="color:${meta.color}">${meta.label} • ${subTag}</div>
        </div>`;
      })
      .join('');

    let revealHtml = '';
    if (this.lastDrop && !this.openingCrate) {
      const meta = RARITY_META[this.lastDrop.rarity];
      const nameClass = this.lastDrop.rarity === 'legendary' ? 'rarity-legendary-text' : '';
      const equipBtn =
        this.lastDrop.kind === 'skin'
          ? `<button class="mkt-btn buy" data-equip="${this.lastDrop.item.id}" style="margin-left:10px;">${this.profile.isEquipped(this.lastDrop.item) ? 'Equipped ★' : 'Equip Now'}</button>`
          : this.lastDrop.kind === 'kit'
            ? `<button class="mkt-btn buy" data-equip-kit="${this.lastDrop.kitId}" style="margin-left:10px;">Select Kit</button>`
            : '';
      revealHtml = `<div class="crate-reveal rarity-pulse-${this.lastDrop.rarity}" style="--rar-col:${meta.color};border-color:${meta.color};background:${meta.bg}">
        <div class="crate-reveal-main">
          <div>
            <div style="font-size:10.5px;font-weight:700;letter-spacing:0.15em;text-transform:uppercase;color:${meta.color}" class="${nameClass}">${meta.label} Unboxed</div>
            <div style="font-size:18px;font-weight:700;margin-top:1px;" class="${nameClass}">${escapeAttr(this.lastDrop.label)}</div>
            ${this.lastDrop.kind === 'skin' && !this.lastDrop.isNew ? '<div style="font-size:11px;color:#cbd5e1;">Duplicate stored — list or quicksell on Black Market!</div>' : ''}
          </div>
          ${equipBtn}
        </div>
      </div>`;
    }

    return `<div class="crate-panel roulette-mode">
      <div class="crate-head-row">
        <div>
          <div class="crate-head-title">CONTRABAND SUPPLY CASE</div>
          <div class="crate-head-sub">Masks, Stickman &amp; Weapon Finishes, Strekas, XP Boosts &amp; Locked Kits</div>
        </div>
        <div class="crate-odds">
          <span style="color:#4ade80">Common 60%</span>
          <span style="color:#3b82f6">Rare 25%</span>
          <span style="color:#a855f7">Epic 12%</span>
          <span class="rarity-legendary-text">Legendary 3%</span>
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
        <button class="play-btn crate-spin-btn" data-act="open-crate" ${!canAfford || this.openingCrate ? 'disabled' : ''}>
          ${
            this.openingCrate
              ? 'ROLLING CONTRABAND...'
              : `OPEN CRATE • ${strekasIconSvg(16)} ${CONTRABAND_CRATE_PRICE} STREKAS`
          }
        </button>
        ${!canAfford && !this.openingCrate ? `<div style="font-size:11.5px;color:#f87171;font-weight:600;">Need ${CONTRABAND_CRATE_PRICE - this.profile.coins} more Strekas</div>` : ''}
      </div>
      ${revealHtml}
    </div>`;
  }

  private buildCollectionHtml(): string {
    const p = this.profile;
    const section = (cat: SkinCategory, title: string) => {
      const items = SKIN_ITEMS.filter((s) => s.category === cat);
      const ownedCat = items.filter((s) => p.hasSkin(s.id)).length;
      const cards = items
        .map((item) => {
          const owned = p.hasSkin(item.id);
          const count = p.skinCount(item.id);
          const active = p.isEquipped(item);
          const meta = RARITY_META[item.rarity];
          const isLeg = item.rarity === 'legendary';
          const isMask = cat === 'head' && isFullFaceMask(item.value);
          const swatch =
            cat === 'color' || cat === 'weapon' || item.value === 'rainbow_visor'
              ? `<span class="swatch ${item.value === 'rainbow' || item.value === 'rainbow_visor' ? 'rainbow' : ''}" style="${item.value === 'rainbow' || item.value === 'rainbow_visor' ? '' : `background:${item.value === 'default' ? '#2c323b' : item.value}`}"></span>`
              : isMask
                ? `<span class="mask-mini-tag">MASK</span>`
                : '';
          const tag = active
            ? '<span class="col-tag eq">★</span>'
            : owned
              ? count > 1
                ? `<span class="col-tag dup">×${count}</span>`
                : '<span class="col-tag own">✓</span>'
              : '<span class="col-tag lck">🔒</span>';
          return `<button class="collection-card ${owned ? 'owned' : 'locked'} ${active ? 'active' : ''}" style="--rar-col:${meta.color};--rar-bg:${meta.bg};border-left-color:${meta.color}" data-equip="${item.id}" title="${meta.label}${owned ? ' • Click to equip' : ' • Unlock in Contraband Crates or Black Market'}">
            ${swatch}
            <span class="${isLeg ? 'rarity-legendary-text' : ''}">${item.name}</span>
            ${tag}
          </button>`;
        })
        .join('');
      return `<div><div class="skin-cat-title"><span>${title}</span><span class="skin-cat-count">${ownedCat}/${items.length}</span></div><div class="skin-chips">${cards}</div></div>`;
    };

    const ownedTotal = SKIN_ITEMS.filter((s) => p.hasSkin(s.id)).length;
    const eqHead = SKIN_ITEMS.find((s) => s.category === 'head' && s.value === p.data.equipped.head)?.name ?? 'Bare';
    const eqVisor = SKIN_ITEMS.find((s) => s.category === 'visor' && s.value === p.data.equipped.visor)?.name ?? 'None';
    return `<div class="skin-layout">
      <div class="skin-preview-box">
        <canvas id="skinPreview" width="132" height="172"></canvas>
        <div class="skin-preview-label">${ownedTotal} / ${SKIN_ITEMS.length} OWNED</div>
        <div class="skin-equipped-mini">
          <span>Head: <b>${escapeAttr(eqHead)}</b></span>
          <span>Optic: <b>${escapeAttr(eqVisor)}</b></span>
        </div>
      </div>
      <div class="skin-lists">
        ${section('color', 'Accent Color')}
        ${section('head', 'Head Gear & Masks')}
        ${section('visor', 'Optics / Visor')}
        ${section('weapon', 'Weapon Finish')}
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
          return `<div class="market-row" style="border-left-color:${meta.color}">
            <div class="market-row-info">
              <span class="${item.rarity === 'legendary' ? 'rarity-legendary-text' : ''}" style="font-weight:700">${item.name}</span>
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
      const sellRows = sellable
        .map((item) => {
          const meta = RARITY_META[item.rarity];
          const q = getQuicksellQuote(item, this.marketSeed);
          const draft = this.sellPriceDraft[item.id] ?? String(item.price);
          return `<div class="market-row" style="border-left-color:${meta.color}">
            <div class="market-row-info">
              <span class="${item.rarity === 'legendary' ? 'rarity-legendary-text' : ''}" style="font-weight:700">${item.name} <small style="color:#94a3b8">×${p.skinCount(item.id)}</small></span>
              <span class="market-row-sub">Quicksell: ${q.price} <span class="trend-${q.trend}">${q.arrow}</span> • Base ${item.price}</span>
            </div>
            <div class="market-actions">
              <input type="number" min="10" max="99999" class="text-input" data-price-for="${item.id}" value="${escapeAttr(draft)}" style="width:68px;padding:3px 6px;font-size:12px;font-family:var(--font-mono)" />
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
          return `<div class="market-row" style="border-left-color:${meta.color}">
            <div class="market-row-info">
              <span class="${item.rarity === 'legendary' ? 'rarity-legendary-text' : ''}" style="font-weight:700">${item.name}</span>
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
          return `<div class="market-row" style="border-left-color:${meta.color}">
            <div class="market-row-info">
              <span class="${item.rarity === 'legendary' ? 'rarity-legendary-text' : ''}" style="font-weight:700">${item.name}</span>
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

    return `<div class="market-wrap">
      <div class="market-banner">
        <span>BLACK MARKET</span>
        <button class="mkt-btn" data-act="refresh-market">Refresh</button>
      </div>
      <div class="mkt-subtabs">
        <button class="mkt-subtab ${this.marketSubTab === 'owned' ? 'active' : ''}" data-mkt-sub="owned">Owned (${sellable.length})</button>
        <button class="mkt-subtab ${this.marketSubTab === 'market' ? 'active' : ''}" data-mkt-sub="market">Market (${listings.length})</button>
        <button class="mkt-subtab ${this.marketSubTab === 'listings' ? 'active' : ''}" data-mkt-sub="listings">My Listings (${myListings.length})</button>
        <button class="mkt-subtab ${this.marketSubTab === 'history' ? 'active' : ''}" data-mkt-sub="history">History</button>
      </div>
      ${this.marketMsg ? `<div style="font-size:12px;color:#4ade80;font-weight:700;">${escapeAttr(this.marketMsg)}</div>` : ''}
      <div style="display:flex;flex-direction:column;gap:5px;">${body}</div>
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

    r.querySelectorAll<HTMLElement>('[data-dur]').forEach((el) => {
      el.addEventListener('click', () => {
        if (this.net.inRoom && !this.net.isHost) return;
        const d = Number(el.dataset.dur) as MatchDuration;
        if (d !== 60 && d !== 90 && d !== 120) return;
        this.profile.data.duration = d;
        this.profile.save();
        if (this.net.isHost) this.net.updateRoomSettings({ duration: d });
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
        this.tab = el.dataset.tab as MenuTab;
        if (this.tab === 'market') ensureMarketListings(this.profile);
        if (this.tab === 'friends') void this.social.refreshFriends();
        this.cb.onUiSound();
        this.render();
      });
    });

    const handleKitPick = (id: KitId) => {
      if (this.profile.hasKit(id)) {
        this.profile.selectKit(id);
        void flushCloudProfileSync(this.profile);
        if (this.net.inRoom) this.net.updateMember({ kit: id });
        this.cb.onUiSound();
      } else if (this.profile.buyKit(id)) {
        void flushCloudProfileSync(this.profile);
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
      if (this.openingCrate || this.profile.coins < CONTRABAND_CRATE_PRICE) return;
      const drop = openContrabandCrate(this.profile);
      if (!drop) return;

      // Flush Strekas deduction + unlocked drop immediately (don't wait for debounce timer)
      void flushCloudProfileSync(this.profile);

      this.openingCrate = true;
      this.lastDrop = drop;
      this.rouletteItems = [];
      for (let i = 0; i < ROULETTE_TOTAL_CARDS; i++) {
        this.rouletteItems.push(i === ROULETTE_WIN_INDEX ? drop : rollRouletteDecoyDrop(this.profile));
      }
      // Sub-card landing offset (±34px within 114px card) for authentic CS near-edge suspense
      this.rouletteJitter = (Math.random() * 2 - 1) * 34;

      this.cb.onUiSound();
      this.render();
      this.runRouletteAnimation(drop);
    });

    r.querySelectorAll<HTMLElement>('[data-equip-kit]').forEach((el) => {
      el.addEventListener('click', () => {
        const kid = el.dataset.equipKit as KitId;
        if (this.profile.hasKit(kid)) {
          this.profile.selectKit(kid);
          if (this.net.inRoom) this.net.updateMember({ kit: kid });
          this.cb.onUiSound();
          this.render();
        }
      });
    });

    // Collection equip (owned only)
    r.querySelectorAll<HTMLElement>('[data-equip]').forEach((el) => {
      el.addEventListener('click', () => {
        const item = SKIN_ITEMS.find((s) => s.id === el.dataset.equip);
        if (!item) return;
        if (this.profile.hasSkin(item.id)) {
          this.profile.equip(item);
          void flushCloudProfileSync(this.profile);
          if (this.net.inRoom) this.net.updateMember({ skin: { ...this.profile.data.equipped } });
          this.cb.onUiSound();
          this.render();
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

    r.querySelector('[data-act="refresh-market"]')?.addEventListener('click', () => {
      this.marketSeed++;
      ensureMarketListings(this.profile, true);
      this.marketMsg = 'Market refreshed.';
      this.cb.onUiSound();
      this.render();
    });

    r.querySelectorAll<HTMLElement>('[data-mkt-buy]').forEach((el) => {
      el.addEventListener('click', () => {
        const ok = buyMarketListing(this.profile, el.dataset.mktBuy!);
        this.marketMsg = ok ? 'Item purchased and added to Collection!' : 'Not enough Strekas.';
        ok ? this.cb.onCoinSound() : this.cb.onUiSound();
        this.render();
      });
    });

    r.querySelectorAll<HTMLElement>('[data-mkt-cancel]').forEach((el) => {
      el.addEventListener('click', () => {
        cancelPlayerListing(this.profile, el.dataset.mktCancel!);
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
        const quote = getQuicksellQuote(item, this.marketSeed);
        if (this.profile.removeSkinCopy(id)) {
          this.profile.addCoins(quote.price);
          recordQuicksell(this.profile, id, quote.price);
          this.marketMsg = `Quicksold ${item.name} for +${quote.price} Strekas.`;
          this.cb.onCoinSound();
        }
        this.render();
      });
    });

    const nameInput = r.querySelector<HTMLInputElement>('#callsign');
    nameInput?.addEventListener('input', () => {
      if (!this.profile.isGuest && this.social.account) return;
      const cleaned = nameInput.value.trim().slice(0, 16);
      this.profile.data.name = cleaned || 'Player_1';
      this.profile.save();
      this.syncLobbyPresence();
      if (this.net.inRoom) this.net.updateMember({ name: this.profile.data.name });
    });

    const roomInput = r.querySelector<HTMLInputElement>('#roomCode');
    roomInput?.addEventListener('input', () => {
      this.roomCodeInput = roomInput.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
      roomInput.value = this.roomCodeInput;
    });

    r.querySelector('[data-act="create-room"]')?.addEventListener('click', async () => {
      this.cb.onUiSound();
      this.roomBusy = true;
      this.roomMsg = 'Connecting to server...';
      this.render();
      try {
        const mapChoice =
          this.profile.data.mode === 'ctf' && this.profile.data.map === 'sandbox'
            ? 'industrial'
            : (this.profile.data.map ?? 'industrial');
        const room = await this.net.createRoom({
          name: this.profile.data.name || 'Player_1',
          level: this.profile.level,
          kit: this.profile.data.kit,
          skin: { ...this.profile.data.equipped },
          mode: this.profile.data.mode,
          map: mapChoice,
          duration: this.profile.data.duration ?? 60,
          fillBots: true,
        });
        this.roomCodeInput = room.code;
        this.roomMsg = `Room <strong>${room.code}</strong> ready!`;
      } catch (err) {
        this.roomMsg = err instanceof Error ? err.message : 'Could not connect to server.';
      } finally {
        this.roomBusy = false;
        this.render();
      }
    });

    r.querySelector('[data-act="join-room"]')?.addEventListener('click', async () => {
      this.cb.onUiSound();
      if (!isValidRoomCode(this.roomCodeInput)) {
        this.roomMsg = 'Enter a valid 4–8 character room code.';
        this.render();
        return;
      }
      this.roomBusy = true;
      this.roomMsg = `Joining ${this.roomCodeInput}...`;
      this.render();
      try {
        await this.net.joinRoom({
          code: this.roomCodeInput,
          name: this.profile.data.name || 'Player_1',
          level: this.profile.level,
          kit: this.profile.data.kit,
          skin: { ...this.profile.data.equipped },
        });
      } catch (err) {
        this.roomMsg = err instanceof Error ? err.message : 'Failed to join room.';
      } finally {
        this.roomBusy = false;
        this.render();
      }
    });

    r.querySelector('[data-act="copy-code"]')?.addEventListener('click', () => {
      if (!this.net.room) return;
      void navigator.clipboard?.writeText(this.net.room.code);
      this.cb.onUiSound();
    });

    r.querySelector('[data-act="leave-room"]')?.addEventListener('click', () => {
      this.net.leaveRoom();
      this.roomMsg = 'Left room. Offline play ready.';
      this.cb.onUiSound();
      this.render();
    });

    r.querySelector('[data-act="toggle-bots"]')?.addEventListener('click', () => {
      if (!this.net.room || !this.net.isHost) return;
      this.net.updateRoomSettings({ fillBots: !this.net.room.fillBots });
      this.cb.onUiSound();
    });

    r.querySelector('[data-act="start-online"]')?.addEventListener('click', () => {
      this.cb.onUiSound();
      this.cb.onStartOnline();
    });

    r.querySelector('[data-act="mute"]')?.addEventListener('click', () => {
      const muted = this.cb.onToggleMute();
      this.profile.data.muted = muted;
      this.profile.save();
      this.render();
    });

    r.querySelector('[data-act="open-dev"]')?.addEventListener('click', () => {
      if (!this.isAdmin()) return;
      this.cb.onUiSound();
      this.cb.onOpenAdmin?.();
    });

    r.querySelector('[data-act="play"]')?.addEventListener('click', () => {
      this.cb.onUiSound();
      this.cb.onPlay();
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
      drawWeaponIcon(ctx, id, c.width / 2, c.height / 2, c.width - 24, c.height - 12, '#eef1f5');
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
        const col = item.value === 'rainbow' ? '#ff4ecd' : item.value === 'default' ? '#cbd5e1' : item.value;
        drawWeaponIcon(ctx, 'ar', cx, cy, 68, 26, col);
        return;
      }
      if (item.category === 'color') {
        ctx.save();
        ctx.translate(cx, cy);
        const col = item.value === 'rainbow' ? '#a855f7' : item.value;
        ctx.fillStyle = col;
        ctx.strokeStyle = '#ffffff';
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
        }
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
      const tempSkin = {
        ...DEFAULT_SKIN,
        color: '#f5b942',
        head: (item.category === 'head' ? item.value : 'none') as HeadGear,
        visor: (item.category === 'visor' ? item.value : 'none') as VisorGear,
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

    // Position strip when idle or settled on a completed winner
    if (!this.openingCrate && viewport && strip) {
      const vw = viewport.clientWidth || 560;
      const idx = this.lastDrop ? ROULETTE_WIN_INDEX : 3;
      const jitter = this.lastDrop ? this.rouletteJitter : 0;
      const tx = vw / 2 - (idx * ROULETTE_PITCH + ROULETTE_CARD_W / 2 + jitter);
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
    const startX = vw / 2 - (1 * ROULETTE_PITCH + ROULETTE_CARD_W / 2);
    const targetX = vw / 2 - (ROULETTE_WIN_INDEX * ROULETTE_PITCH + ROULETTE_CARD_W / 2 + this.rouletteJitter);
    const t0 = performance.now();
    let lastCardIdx = 1;
    let needleDeflect = 0;

    const step = (now: number) => {
      if (!this.root || this.tab !== 'crates') {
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

    const tick = () => {
      if (!this.root || (this.tab !== 'collection' && this.tab !== 'profile')) return;
      this.previewT += 0.016;
      ctx.clearRect(0, 0, c.width, c.height);

      const floorY = c.height - 22;
      const sc = c.height < 165 ? 1.88 : 2.15;

      ctx.fillStyle = 'rgba(0,0,0,0.4)';
      ctx.beginPath();
      ctx.ellipse(c.width / 2, floorY + 2, 26, 5.5, 0, 0, Math.PI * 2);
      ctx.fill();

      const kit = getKit(this.profile.data.kit);
      const pose = computePose({
        x: 0,
        y: 0,
        facing: 1,
        aim: Math.sin(this.previewT * 1.4) * 0.12 - 0.06,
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
        time: this.previewT,
        vx: 0,
      });

      ctx.save();
      ctx.translate(c.width / 2 - 4, floorY);
      ctx.scale(sc, sc);
      drawStickman(ctx, pose, { skin: this.profile.data.equipped, team: 0 });
      ctx.restore();

      this.previewRaf = requestAnimationFrame(tick);
    };
    this.previewRaf = requestAnimationFrame(tick);
  }
}

function escapeAttr(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
