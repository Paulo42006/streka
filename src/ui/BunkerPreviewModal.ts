import type { BunkerEnterRequest } from '../bunker/bunkerTypes';
import {
  BUNKER_BACKDROP_MAP,
  BUNKER_CATALOG,
  BUNKER_CATEGORY_META,
  BUNKER_FLOORS,
  BUNKER_LIGHTING_MAP,
  BUNKER_MAX_OBJECTS,
  BUNKER_THEME_MAP,
  BUNKER_VIEW_DWELL_MS,
  getBunkerCatalogByCategory,
  getRankForLevel,
  type BunkerItemCategory,
  type BunkerRecord,
  type BunkerViewerState,
  type FloorId,
} from '../data/bunkerCatalog';
import type { Profile } from '../data/storage';
import {
  createDefaultBunkerRecord,
  fetchBunker,
  formatCooldownRemaining,
  getCachedBunker,
  isCatalogItemUnlocked,
  likeBunker,
  recordBunkerView,
  unlockBunkerFloor,
} from '../services/bunker';
import { strekasIconSvg } from './StrekasIcon';

export interface BunkerPreviewTarget {
  userId: string;
  ownerName?: string;
  ownerLevel?: number;
  isOwner?: boolean;
  unlockedAchievements?: string[];
}

export interface BunkerPreviewModalDeps {
  profile?: Profile;
  onUiSound?: () => void;
  onOpenChange?: (open: boolean) => void;
  onBalanceChanged?: (newBalance: number) => void;
  getUnlockedAchievements?: () => string[];
  onEnterBunker?: (req: BunkerEnterRequest) => void;
}

const PREVIEW_CATEGORIES: readonly BunkerItemCategory[] = [
  'structure',
  'trophy',
  'sculpture',
  'weapon_rack',
  'furniture',
  'shooting_range',
  'theme',
];

function esc(raw: string): string {
  return raw.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function defaultViewerState(isOwner: boolean): BunkerViewerState {
  return {
    canViewNow: true,
    canLikeNow: true,
    viewedRecently: false,
    likedRecently: false,
    isOwner,
    nextViewEligibleAt: null,
    nextLikeEligibleAt: null,
  };
}

/**
 * Phase 1 Profile Preview Modal for Streka's Bunker.
 * Displays live views, likes, unlocked floors, active theme/lighting/backdrop,
 * placed object count / 80, working 5s dwell view timer, Like button (with 24h cooldown
 * and auto-view invariant), owner floor unlocking, and compact catalog/trophy showcase.
 */
export class BunkerPreviewModal {
  private overlay: HTMLElement;
  private deps: BunkerPreviewModalDeps;
  private backdrop: HTMLDivElement | null = null;
  private target: BunkerPreviewTarget | null = null;
  private bunker: BunkerRecord | null = null;
  private viewerState: BunkerViewerState = defaultViewerState(false);
  private loading = false;
  private errorMsg = '';
  private noticeMsg = '';
  private noticeKind: 'info' | 'ok' | 'err' = 'info';
  private likeBusy = false;
  private unlockBusyFloor: FloorId | null = null;
  private activeCategory: BunkerItemCategory = 'trophy';

  // 5-second dwell view timer state
  private openedAtMs = 0;
  private dwellTimerId = 0;
  private viewSubmitted = false;
  private viewCountedThisVisit = false;

  private fetchToken = 0;
  private keyHandler: ((e: KeyboardEvent) => void) | null = null;

  constructor(overlay: HTMLElement, deps: BunkerPreviewModalDeps = {}) {
    this.overlay = overlay;
    this.deps = deps;
  }

  get isOpen(): boolean {
    return this.backdrop !== null;
  }

  open(target: BunkerPreviewTarget): void {
    const cleanUid = (target.userId || '').trim();
    if (!cleanUid || cleanUid.toLowerCase().startsWith('guest_')) {
      return;
    }

    this.deps.onUiSound?.();
    this.stopDwellTimer();

    const isOwner =
      Boolean(target.isOwner) ||
      Boolean(this.deps.profile && !this.deps.profile.isGuest && this.deps.profile.userId === cleanUid);

    this.target = { ...target, userId: cleanUid, isOwner };
    const cached = getCachedBunker(cleanUid);
    this.bunker = cached ?? createDefaultBunkerRecord(cleanUid);
    this.viewerState = cached?.viewerState ?? defaultViewerState(isOwner);
    this.loading = true;
    this.errorMsg = '';
    this.noticeMsg = '';
    this.noticeKind = 'info';
    this.likeBusy = false;
    this.unlockBusyFloor = null;
    this.viewSubmitted = false;
    this.viewCountedThisVisit = false;
    this.openedAtMs = Date.now();

    const token = ++this.fetchToken;

    if (!this.backdrop) {
      this.backdrop = document.createElement('div');
      this.backdrop.className = 'bkr-backdrop';
      this.backdrop.addEventListener('mousedown', (e) => {
        e.stopPropagation();
        if (e.target === this.backdrop) this.close();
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
    this.startDwellTimer(token);

    void fetchBunker(cleanUid)
      .then((res) => {
        if (token !== this.fetchToken || !this.isOpen) return;
        this.bunker = res.bunker;
        this.viewerState = res.viewerState ?? res.bunker.viewerState ?? defaultViewerState(isOwner);
        if (res.ownerSummary && this.target) {
          if (!this.target.ownerName) this.target.ownerName = res.ownerSummary.username;
          if (!this.target.ownerLevel) this.target.ownerLevel = res.ownerSummary.level;
        }
        this.loading = false;
        if (this.viewerState.viewedRecently) {
          this.stopDwellTimer();
        }
        this.render();
      })
      .catch((err: unknown) => {
        if (token !== this.fetchToken || !this.isOpen) return;
        this.loading = false;
        this.errorMsg = err instanceof Error ? err.message : 'Unable to reach Bunker server.';
        this.render();
      });
  }

  close(): void {
    this.fetchToken++;
    this.stopDwellTimer();
    if (this.keyHandler) {
      window.removeEventListener('keydown', this.keyHandler, true);
      this.keyHandler = null;
    }
    if (this.backdrop) {
      this.backdrop.remove();
      this.backdrop = null;
      this.target = null;
      this.bunker = null;
      this.deps.onOpenChange?.(false);
    }
  }

  private startDwellTimer(token: number): void {
    this.stopDwellTimer();
    this.dwellTimerId = window.setInterval(() => {
      if (token !== this.fetchToken || !this.isOpen || !this.target) {
        this.stopDwellTimer();
        return;
      }
      if (this.viewSubmitted || this.viewerState.viewedRecently) {
        this.stopDwellTimer();
        this.updateDwellDom();
        return;
      }

      const elapsed = Date.now() - this.openedAtMs;
      this.updateDwellDom();

      if (elapsed >= BUNKER_VIEW_DWELL_MS) {
        this.viewSubmitted = true;
        this.stopDwellTimer();
        void this.submitDwellView(token, this.target.userId, elapsed);
      }
    }, 100);
  }

  private stopDwellTimer(): void {
    if (this.dwellTimerId) {
      window.clearInterval(this.dwellTimerId);
      this.dwellTimerId = 0;
    }
  }

  private async submitDwellView(token: number, userId: string, elapsedMs: number): Promise<void> {
    try {
      const res = await recordBunkerView(userId, elapsedMs);
      if (token !== this.fetchToken || !this.isOpen || !this.bunker) return;
      this.bunker.views = res.views;
      this.bunker.likes = res.likes;
      this.viewerState = {
        ...this.viewerState,
        canViewNow: false,
        viewedRecently: true,
        nextViewEligibleAt: res.nextEligibleAt,
      };
      if (res.counted) {
        this.viewCountedThisVisit = true;
        this.setNotice('Visit counted (+1 Bunker View)!', 'ok');
      }
      this.render();
    } catch {
      // Non-fatal: keep preview usable even if offline
      if (token === this.fetchToken && this.isOpen) {
        this.updateDwellDom();
      }
    }
  }

  private updateDwellDom(): void {
    if (!this.backdrop) return;
    const fill = this.backdrop.querySelector<HTMLElement>('[data-bkr-dwell-fill]');
    const label = this.backdrop.querySelector<HTMLElement>('[data-bkr-dwell-label]');
    if (!fill || !label) return;

    if (this.viewCountedThisVisit) {
      fill.style.width = '100%';
      label.textContent = '✓ Visit counted (+1 View)';
      return;
    }
    if (this.viewerState.viewedRecently) {
      fill.style.width = '100%';
      const rem = formatCooldownRemaining(this.viewerState.nextViewEligibleAt);
      label.textContent = rem ? `✓ Visited • Next view in ${rem}` : '✓ Visited today';
      return;
    }
    const elapsed = Math.min(BUNKER_VIEW_DWELL_MS, Math.max(0, Date.now() - this.openedAtMs));
    const pct = Math.min(100, Math.round((elapsed / BUNKER_VIEW_DWELL_MS) * 100));
    fill.style.width = `${pct}%`;
    const sec = (elapsed / 1000).toFixed(1);
    label.textContent = elapsed >= BUNKER_VIEW_DWELL_MS ? 'Registering visit...' : `Counting visit… ${sec}s / 5.0s`;
  }

  private setNotice(msg: string, kind: 'info' | 'ok' | 'err'): void {
    this.noticeMsg = msg;
    this.noticeKind = kind;
  }

  private async handleLikeClick(): Promise<void> {
    if (!this.target || !this.bunker || this.likeBusy) return;
    if (this.viewerState.isOwner || this.target.isOwner) return;
    if (this.viewerState.likedRecently) {
      const rem = formatCooldownRemaining(this.viewerState.nextLikeEligibleAt);
      this.setNotice(rem ? `Already liked — next like available in ${rem}.` : 'Already liked in the last 24h.', 'info');
      this.render();
      return;
    }

    this.deps.onUiSound?.();
    this.likeBusy = true;
    const token = this.fetchToken;
    this.render();

    try {
      const res = await likeBunker(this.target.userId);
      if (token !== this.fetchToken || !this.isOpen || !this.bunker) return;
      this.bunker.views = res.views;
      this.bunker.likes = res.likes;
      this.viewerState = {
        ...this.viewerState,
        canLikeNow: false,
        likedRecently: true,
        nextLikeEligibleAt: res.nextEligibleAt,
        ...(res.autoCountedView
          ? { canViewNow: false, viewedRecently: true, nextViewEligibleAt: res.nextEligibleAt }
          : {}),
      };
      if (res.autoCountedView) {
        this.viewSubmitted = true;
        this.viewCountedThisVisit = true;
        this.stopDwellTimer();
      }

      if (res.liked) {
        this.setNotice(
          res.autoCountedView ? '👍 Bunker Liked! (+1 View auto-counted)' : '👍 Bunker Liked!',
          'ok',
        );
      } else {
        const rem = formatCooldownRemaining(res.nextEligibleAt);
        this.setNotice(rem ? `Already liked — next like in ${rem}.` : 'Already liked in the last 24h.', 'info');
      }
    } catch (err: unknown) {
      if (token !== this.fetchToken || !this.isOpen) return;
      this.setNotice(err instanceof Error ? err.message : 'Failed to like Bunker.', 'err');
    } finally {
      if (token === this.fetchToken && this.isOpen) {
        this.likeBusy = false;
        this.render();
      }
    }
  }

  private async handleUnlockFloor(floor: -1 | 2): Promise<void> {
    if (!this.target || !this.bunker || !this.viewerState.isOwner || this.unlockBusyFloor !== null) return;
    this.deps.onUiSound?.();
    this.unlockBusyFloor = floor;
    const token = this.fetchToken;
    this.render();

    try {
      const res = await unlockBunkerFloor(floor);
      if (token !== this.fetchToken || !this.isOpen) return;
      this.bunker = res.bunker;
      if (typeof res.newBalance === 'number' && Number.isFinite(res.newBalance) && res.newBalance >= 0) {
        if (this.deps.profile && !this.deps.profile.isGuest) {
          const prevCoins = Math.max(0, Math.round(Number(this.deps.profile.data.coins) || 0));
          const floorPrice = BUNKER_FLOORS.find((f) => f.id === floor)?.unlockPrice ?? 0;
          const safeBal =
            prevCoins > floorPrice && res.newBalance === 0
              ? Math.max(0, prevCoins - floorPrice)
              : Math.round(res.newBalance);
          this.deps.profile.data.coins = safeBal;
          this.deps.profile.save();
          this.deps.onBalanceChanged?.(safeBal);
        } else {
          this.deps.onBalanceChanged?.(Math.round(res.newBalance));
        }
      }
      const floorName = floor === -1 ? 'Basement' : 'Upper Floor';
      this.setNotice(`${floorName} unlocked! Ready for Phase 2 customization.`, 'ok');
    } catch (err: unknown) {
      if (token !== this.fetchToken || !this.isOpen) return;
      this.setNotice(err instanceof Error ? err.message : 'Could not unlock floor.', 'err');
    } finally {
      if (token === this.fetchToken && this.isOpen) {
        this.unlockBusyFloor = null;
        this.render();
      }
    }
  }

  private render(): void {
    if (!this.backdrop || !this.target || !this.bunker) return;

    const b = this.bunker;
    const ownerName = this.target.ownerName || b.ownerSummary?.username || 'Operator';
    const ownerLevel = this.target.ownerLevel ?? b.ownerSummary?.level ?? 1;
    const rank = getRankForLevel(ownerLevel);
    const isOwner = this.viewerState.isOwner || Boolean(this.target.isOwner);
    const viewerIsGuest = Boolean(this.deps.profile?.isGuest);

    const theme = BUNKER_THEME_MAP[b.themeId] ?? BUNKER_THEME_MAP['theme_tactical_concrete'];
    const lighting = BUNKER_LIGHTING_MAP[b.lightingPreset] ?? BUNKER_LIGHTING_MAP['tactical_warm'];
    const backdropDef = BUNKER_BACKDROP_MAP[b.backdropId] ?? BUNKER_BACKDROP_MAP['underground'];

    const objCount = b.objects.length;
    const objPct = Math.min(100, Math.round((objCount / BUNKER_MAX_OBJECTS) * 100));

    const likeCooldown = formatCooldownRemaining(this.viewerState.nextLikeEligibleAt);
    const likeDisabled = isOwner || this.likeBusy || this.viewerState.likedRecently;
    const likeLabel = isOwner
      ? '🏠 Your Bunker'
      : this.likeBusy
        ? 'Liking...'
        : this.viewerState.likedRecently
          ? `👍 Liked${likeCooldown ? ` (${likeCooldown})` : ''}`
          : '👍 Like Bunker';

    const unlockedAchievements =
      this.target.unlockedAchievements ?? (isOwner ? this.deps.getUnlockedAchievements?.() ?? [] : []);

    // Dwell bar initial text
    const elapsed = Math.min(BUNKER_VIEW_DWELL_MS, Math.max(0, Date.now() - this.openedAtMs));
    const dwellPct = this.viewCountedThisVisit || this.viewerState.viewedRecently
      ? 100
      : Math.min(100, Math.round((elapsed / BUNKER_VIEW_DWELL_MS) * 100));
    const viewCooldown = formatCooldownRemaining(this.viewerState.nextViewEligibleAt);
    const dwellText = this.viewCountedThisVisit
      ? '✓ Visit counted (+1 View)'
      : this.viewerState.viewedRecently
        ? viewCooldown
          ? `✓ Visited • Next view in ${viewCooldown}`
          : '✓ Visited today'
        : `Counting visit… ${(elapsed / 1000).toFixed(1)}s / 5.0s`;

    // Floor cards
    const floorsHtml = BUNKER_FLOORS.map((f) => {
      const unlocked = b.unlockedFloors.includes(f.id);
      const countOnFloor = b.objects.filter((o) => o.floor === f.id).length;
      const canBuy = isOwner && !unlocked && (f.id === -1 || f.id === 2);
      const busy = this.unlockBusyFloor === f.id;
      return `
        <div class="bkr-floor-card ${unlocked ? 'unlocked' : 'locked'}">
          <div class="bkr-floor-top">
            <div>
              <div class="bkr-floor-name">${esc(f.name)} <span class="bkr-floor-id">F${f.id > 0 ? `+${f.id}` : f.id}</span></div>
              <div class="bkr-floor-sub">${esc(f.subtitle)}</div>
            </div>
            <span class="bkr-floor-pill ${unlocked ? 'ok' : 'lock'}">${unlocked ? 'UNLOCKED' : 'LOCKED'}</span>
          </div>
          <div class="bkr-floor-foot">
            <span class="bkr-floor-meta">${f.width}×${f.height}px • ${countOnFloor} placed</span>
            ${
              canBuy
                ? `<button type="button" class="bkr-unlock-btn" data-bkr-unlock="${f.id}" ${busy ? 'disabled' : ''}>
                    ${busy ? 'Unlocking...' : `Unlock ${strekasIconSvg(13)} ${f.unlockPrice.toLocaleString()}`}
                  </button>`
                : !unlocked
                  ? `<span class="bkr-floor-cost">${strekasIconSvg(12)} ${f.unlockPrice.toLocaleString()}</span>`
                  : `<span class="bkr-floor-ready">Ready</span>`
            }
          </div>
        </div>
      `;
    }).join('');

    // Catalog preview tabs & items
    const tabsHtml = PREVIEW_CATEGORIES.map((cat) => {
      const meta = BUNKER_CATEGORY_META[cat];
      const count = getBunkerCatalogByCategory(cat).length;
      return `<button type="button" class="bkr-cat-tab ${this.activeCategory === cat ? 'active' : ''}" data-bkr-cat="${cat}">
        <span>${meta.icon} ${esc(meta.short)}</span>
        <span class="bkr-cat-count">${count}</span>
      </button>`;
    }).join('');

    const catItems = getBunkerCatalogByCategory(this.activeCategory);
    const itemsHtml = catItems
      .map((item) => {
        const unlocked = isCatalogItemUnlocked(item, {
          ownedItems: b.ownedItems,
          unlockedAchievements,
          level: ownerLevel,
        });
        let badgeHtml = '';
        if (item.unlockBy) {
          if (item.unlockBy.type === 'rank') {
            badgeHtml = unlocked
              ? `<span class="bkr-item-tag earned">✓ EARNED • FREE</span>`
              : `<span class="bkr-item-tag req">LV. ${item.unlockBy.minLevel} RANK</span>`;
          } else {
            badgeHtml = unlocked
              ? `<span class="bkr-item-tag earned">✓ EARNED • FREE</span>`
              : `<span class="bkr-item-tag req">ACHIEVEMENT</span>`;
          }
        } else if (item.price <= 0) {
          badgeHtml = `<span class="bkr-item-tag owned">STARTER</span>`;
        } else if (unlocked) {
          badgeHtml = `<span class="bkr-item-tag owned">✓ OWNED</span>`;
        } else {
          badgeHtml = `<span class="bkr-item-tag price">${strekasIconSvg(12)} ${item.price.toLocaleString()}</span>`;
        }

        const accent =
          typeof item.styleMeta?.accent === 'string'
            ? item.styleMeta.accent
            : typeof item.styleMeta?.primary === 'string'
              ? item.styleMeta.primary
              : theme.accentColor;

        return `
          <div class="bkr-item-card ${unlocked ? 'unlocked' : ''}" style="--item-accent:${esc(accent)}">
            <div class="bkr-item-head">
              <span class="bkr-item-name">${esc(item.name)}</span>
              ${badgeHtml}
            </div>
            <div class="bkr-item-desc">${esc(item.description)}</div>
            <div class="bkr-item-meta">
              <span>${item.width}×${item.height}</span>
              ${item.interactive ? `<span class="bkr-meta-chip">Interactive</span>` : ''}
              ${item.solid ? `<span class="bkr-meta-chip">Solid</span>` : ''}
            </div>
          </div>
        `;
      })
      .join('');

    const titleText = b.title ? `${b.title}` : `${ownerName}'s Bunker`;

    const prevBodyScroll = this.backdrop.querySelector<HTMLElement>('.bkr-body')?.scrollTop ?? 0;

    this.backdrop.innerHTML = `
      <div class="bkr-modal" style="--bkr-accent:${esc(theme.accentColor)};--bkr-glow:${esc(lighting.glowColor)}">
        <div class="bkr-header">
          <div class="bkr-title-block">
            <div class="bkr-title-row">
              <span class="bkr-title">${esc(titleText)}</span>
              <span class="bkr-rank-pill" style="color:${rank.color};background:${rank.badgeBg};border-color:${rank.color}55">
                LV. ${ownerLevel} • ${esc(rank.name.toUpperCase())}
              </span>
              <span class="bkr-role-pill ${isOwner ? 'owner' : 'visitor'}">${isOwner ? 'YOUR BUNKER' : 'VISITING'}</span>
            </div>
            <div class="bkr-sub">
              Owner: <b>${esc(ownerName)}</b> • ${b.unlockedFloors.length}/3 Floors Unlocked • ${BUNKER_CATALOG.length} Catalog Items Ready
            </div>
          </div>
          <button type="button" class="mkt-btn bkr-close" data-bkr-close title="Close (Esc)">✕</button>
        </div>

        <div class="bkr-body">
          <div class="bkr-hero" style="background:linear-gradient(155deg, ${esc(backdropDef.skyTop)} 0%, ${esc(theme.wallColor)} 58%, ${esc(theme.floorColor)} 100%)">
          <div class="bkr-hero-badges">
            <span class="bkr-env-badge">🎨 Theme: <b>${esc(theme.name)}</b></span>
            <span class="bkr-env-badge">💡 Lighting: <b>${esc(lighting.name)}</b></span>
            <span class="bkr-env-badge">🌄 Backdrop: <b>${esc(backdropDef.name)}</b></span>
          </div>

          <div class="bkr-metrics-row">
            <div class="bkr-metric">
              <span>Views</span>
              <b class="cyan">${b.views.toLocaleString()}</b>
            </div>
            <div class="bkr-metric">
              <span>Likes</span>
              <b class="gold">${b.likes.toLocaleString()}</b>
            </div>
            <div class="bkr-metric bkr-metric-cap">
              <div class="bkr-cap-head">
                <span>Placed Objects</span>
                <b>${objCount} / ${BUNKER_MAX_OBJECTS}</b>
              </div>
              <div class="bkr-cap-bar"><i style="width:${objPct}%"></i></div>
            </div>
            <button type="button" class="bkr-like-btn ${isOwner ? 'owner-muted' : this.viewerState.likedRecently ? 'liked' : ''}" data-bkr-like ${likeDisabled ? 'disabled' : ''} ${isOwner ? 'title="You cannot like your own bunker."' : ''}>
              ${esc(likeLabel)}
            </button>
          </div>

          <div class="bkr-dwell-wrap">
            <div class="bkr-dwell-track"><i data-bkr-dwell-fill style="width:${dwellPct}%"></i></div>
            <span class="bkr-dwell-label" data-bkr-dwell-label>${esc(dwellText)}</span>
          </div>

          <div class="bkr-hero-cta-row">
            <span class="bkr-enter-hint">
              ${isOwner ? 'Walk your 2D Bunker, test weapons at the range, or open Build Mode.' : 'Explore this live 2D Bunker, inspect trophies, or test weapons.'}
            </span>
            <button type="button" class="bkr-enter-btn" data-bkr-enter>
              🚪 Enter Bunker
            </button>
          </div>
        </div>

        ${
          this.errorMsg
            ? `<div class="bkr-banner err">${esc(this.errorMsg)}</div>`
            : this.noticeMsg
              ? `<div class="bkr-banner ${this.noticeKind}">${esc(this.noticeMsg)}</div>`
              : this.loading
                ? `<div class="bkr-banner info">Syncing live Bunker data…</div>`
                : ''
        }

        ${
          viewerIsGuest
            ? `<div class="bkr-banner guest">
                Visiting as <b>Guest</b> — your 5-second visit & Like still count! Create a free account to own and customize your own 3-floor Bunker.
              </div>`
            : ''
        }

        <div class="bkr-section">
          <div class="bkr-section-head">
            <span>BUNKER FLOORS BLUEPRINT</span>
            <span class="bkr-section-hint">Main Floor Free • Basement & Upper Unlockable with Strekas</span>
          </div>
          <div class="bkr-floors-grid">${floorsHtml}</div>
        </div>

        <div class="bkr-section">
          <div class="bkr-section-head">
            <span>CATALOG & TROPHY SHOWCASE PREVIEW</span>
            <span class="bkr-section-hint">Earned Rank & Achievement Trophies cost 0 Strekas</span>
          </div>
          <div class="bkr-cat-tabs">${tabsHtml}</div>
          <div class="bkr-catalog-grid">${itemsHtml}</div>
        </div>

          <div class="bkr-phase2-teaser">
            <span class="bkr-p2-badge">LIVE 2D</span>
            <span><b>Interactive 2D Bunker Room &amp; Real-Time Builder is live</b> — click <b>Enter Bunker</b> above to walk across unlocked floors, test weapons at the shooting range, inspect trophies, or customize up to ${BUNKER_MAX_OBJECTS} objects.</span>
          </div>
        </div>
      </div>
    `;

    const bodyEl = this.backdrop.querySelector<HTMLElement>('.bkr-body');
    if (bodyEl && prevBodyScroll > 0) bodyEl.scrollTop = prevBodyScroll;

    this.bindEvents();
  }

  private bindEvents(): void {
    if (!this.backdrop) return;

    this.backdrop.querySelector('[data-bkr-close]')?.addEventListener('click', () => {
      this.deps.onUiSound?.();
      this.close();
    });

    this.backdrop.querySelector('[data-bkr-like]')?.addEventListener('click', () => {
      void this.handleLikeClick();
    });

    this.backdrop.querySelector('[data-bkr-enter]')?.addEventListener('click', () => {
      this.handleEnterBunker();
    });

    this.backdrop.querySelectorAll<HTMLButtonElement>('[data-bkr-unlock]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const floor = Number(btn.dataset.bkrUnlock);
        if (floor === -1 || floor === 2) {
          void this.handleUnlockFloor(floor);
        }
      });
    });

    this.backdrop.querySelectorAll<HTMLButtonElement>('[data-bkr-cat]').forEach((tab) => {
      tab.addEventListener('click', () => {
        const cat = tab.dataset.bkrCat as BunkerItemCategory | undefined;
        if (!cat || cat === this.activeCategory) return;
        this.deps.onUiSound?.();
        this.activeCategory = cat;
        this.render();
      });
    });
  }

  private handleEnterBunker(): void {
    if (!this.target || !this.bunker) return;
    this.deps.onUiSound?.();
    const isOwner = this.viewerState.isOwner || Boolean(this.target.isOwner);
    const ownerName = this.target.ownerName || this.bunker.ownerSummary?.username || 'Operator';
    const ownerLevel = this.target.ownerLevel ?? this.bunker.ownerSummary?.level ?? 1;
    const unlockedAchievements =
      this.target.unlockedAchievements ?? (isOwner ? this.deps.getUnlockedAchievements?.() ?? [] : []);
    const req: BunkerEnterRequest = {
      bunker: this.bunker,
      ownerName,
      ownerLevel,
      isOwner,
      unlockedAchievements,
    };
    this.close();
    this.deps.onEnterBunker?.(req);
  }
}
