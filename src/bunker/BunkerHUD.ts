import { getAchievementDef } from '../data/achievements';
import {
  BUNKER_BACKDROPS,
  BUNKER_FLOORS,
  BUNKER_LIGHTING_PRESETS,
  BUNKER_MAX_OBJECTS,
  BUNKER_THEMES,
  getBunkerCatalogByCategory,
  getBunkerCatalogItem,
  type BunkerItemCategory,
  type BunkerRecord,
  type FloorId,
} from '../data/bunkerCatalog';
import type { WeaponId } from '../core/types';
import type { Profile } from '../data/storage';
import { WEAPONS } from '../entities/Weapon';
import { isCatalogItemUnlocked } from '../services/bunker';
import { strekasIconSvg } from '../ui/StrekasIcon';
import type { BunkerEditorController } from './BunkerEditorController';
import type { BunkerSceneHudSnapshot } from './bunkerTypes';

export interface BunkerHudDeps {
  editor: BunkerEditorController;
  onSwitchFloor: (floor: FloorId) => void;
  onCallElevator?: () => void;
  onToggleSparring: (enabled: boolean) => void;
  onExitBunker: () => void;
  onTriggerInteract: () => void;
  onCloseInspect: () => void;
  onResetRangeStats: () => void;
  onLayoutSaved?: (bunker: BunkerRecord) => void;
  onBalanceChanged?: (newBalance: number) => void;
  onUiSound?: () => void;
  onEditorChanged?: () => void;
}

const DRAWER_TABS: readonly { id: BunkerItemCategory; icon: string; label: string; featured?: boolean }[] = [
  { id: 'structure', icon: '🧱', label: 'Structure', featured: true },
  { id: 'trophy', icon: '🏆', label: 'Trophies' },
  { id: 'sculpture', icon: '🗿', label: 'Sculptures' },
  { id: 'weapon_rack', icon: '🔫', label: 'Weapons' },
  { id: 'furniture', icon: '🛋', label: 'Furniture' },
  { id: 'shooting_range', icon: '🎯', label: 'Range' },
  { id: 'theme', icon: '🎨', label: 'Themes' },
];

const ELEVATOR_FLOORS: readonly { id: FloorId; code: string; name: string; key: string }[] = [
  { id: 2, code: 'F+2', name: 'Upper', key: '3' },
  { id: 1, code: 'F+1', name: 'Main', key: '2' },
  { id: -1, code: 'F-1', name: 'Basement', key: '1' },
];

function esc(raw: string): string {
  return raw.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function floorShortLabel(f: FloorId): string {
  return f === 2 ? 'F+2' : f === -1 ? 'F-1' : 'F+1';
}

function floorBadgeLabel(f: FloorId): string {
  return f === 2 ? 'F+2 UPPER' : f === -1 ? 'F-1 BASEMENT' : 'F+1 MAIN';
}

function compactWeaponSvg(weaponId: WeaponId): string {
  if (weaponId === 'knife') {
    return `<svg viewBox="0 0 28 14" width="22" height="11" aria-hidden="true"><path d="M3 9L14 9L25 4L16 11L3 11Z" fill="currentColor"/><rect x="1" y="8" width="5" height="3.5" rx="1" fill="#f5b942"/></svg>`;
  }
  if (weaponId === 'rpg' || weaponId === 'gl') {
    return `<svg viewBox="0 0 32 14" width="24" height="11" aria-hidden="true"><rect x="3" y="4.5" width="22" height="5" rx="1.5" fill="currentColor"/><path d="M25 3L31 7L25 11Z" fill="#f5b942"/><rect x="9" y="9" width="4" height="4" rx="1" fill="currentColor"/></svg>`;
  }
  if (weaponId === 'pistol') {
    return `<svg viewBox="0 0 26 14" width="20" height="11" aria-hidden="true"><rect x="5" y="3" width="16" height="4.5" rx="1" fill="currentColor"/><path d="M7 7.5H12L10.5 13H6Z" fill="currentColor"/></svg>`;
  }
  return `<svg viewBox="0 0 32 14" width="24" height="11" aria-hidden="true"><rect x="2" y="4.5" width="23" height="3.8" rx="1" fill="currentColor"/><rect x="24" y="5.5" width="7" height="1.8" rx="0.6" fill="#f5b942"/><path d="M14 8.3H18L19 13H15.5Z" fill="currentColor"/><path d="M6 8.3H10L8.5 12.5H5.5Z" fill="currentColor"/></svg>`;
}

function stopCanvasProp(el: HTMLElement): void {
  const stop = (e: Event) => e.stopPropagation();
  el.addEventListener('mousedown', stop);
  el.addEventListener('pointerdown', stop);
  el.addEventListener('click', stop);
  el.addEventListener('contextmenu', stop);
  el.addEventListener('wheel', stop, { passive: true });
}

/**
 * Phase 2.1 Tactical Live 2D Bunker HUD Overlay.
 * Ultra-slim perimeter chrome (90%+ unobstructed viewport), diegetic elevator panel,
 * collapsible controls popover, strict touch-only hiding on desktop, and zero CSS blur filters.
 */
export class BunkerHUD {
  private overlay: HTMLElement;
  private deps: BunkerHudDeps;

  private root: HTMLDivElement | null = null;
  private isCoarsePointer = false;

  // Slim top bar references
  private titleEl!: HTMLElement;
  private floorBadgeEl!: HTMLElement;
  private visitorsEl!: HTMLElement;
  private otherFloorsEl!: HTMLElement;
  private controlsToggleBtn!: HTMLButtonElement;
  private controlsPopoverEl!: HTMLElement;
  private sparBtn!: HTMLButtonElement;
  private ownerClusterEl!: HTMLElement;
  private buildBtn!: HTMLButtonElement;
  private unsavedWrapEl!: HTMLElement;
  private saveBtn!: HTMLButtonElement;
  private discardBtn!: HTMLButtonElement;

  // Top-right Shooting Range slim pill
  private rangeCardEl!: HTMLElement;
  private rangeTotalEl!: HTMLElement;
  private rangeDpsEl!: HTMLElement;
  private rangeHitsEl!: HTMLElement;
  private rangeBullEl!: HTMLElement;

  // Left-center Diegetic Elevator Panel
  private elevPanelEl!: HTMLElement;
  private elevCabinBoxEl!: HTMLElement;
  private elevStatusEl!: HTMLElement;
  private elevFloorBtns = new Map<FloorId, HTMLButtonElement>();
  private elevCallBoxEl!: HTMLElement;
  private elevCallSubEl!: HTMLElement;

  // Bottom-right razor-slim Weapon Pill (~46px)
  private weaponIconEl!: HTMLElement;
  private weaponNameEl!: HTMLElement;
  private weaponAmmoEl!: HTMLElement;
  private reloadFillEl!: HTMLElement;
  private hpInlineEl!: HTMLElement;
  private hpFillEl!: HTMLElement;
  private hpTextEl!: HTMLElement;

  // Strictly touch-only interact & quick floor controls (.bkr-touch-only)
  private touchWrapEl!: HTMLElement;
  private interactBtn!: HTMLButtonElement;
  private interactLabelEl!: HTMLElement;
  private interactSubEl!: HTMLElement;
  private floorQuickWrapEl!: HTMLElement;
  private quickUpBtn!: HTMLButtonElement;
  private quickDownBtn!: HTMLButtonElement;

  // Trophy / Sculpture Inspect card
  private inspectCardEl!: HTMLElement;
  private inspectCatEl!: HTMLElement;
  private inspectNameEl!: HTMLElement;
  private inspectDescEl!: HTMLElement;
  private inspectEarnedEl!: HTMLElement;
  private inspectDetailEl!: HTMLElement;

  // Toast banner
  private toastEl!: HTMLElement;

  // Owner Build Mode Inventory Drawer
  private drawerEl!: HTMLElement;
  private drawerCollapseBtn!: HTMLButtonElement;
  private drawerCapTextEl!: HTMLElement;
  private drawerCapFillEl!: HTMLElement;
  private drawerCoinsEl!: HTMLElement;
  private drawerSnapBtn!: HTMLButtonElement;
  private drawerHitboxBtn!: HTMLButtonElement;
  private drawerStatusEl!: HTMLElement;
  private drawerSelectionBarEl!: HTMLElement;
  private drawerTabsEl!: HTMLElement;
  private drawerListEl!: HTMLElement;

  // Unsaved exit confirmation modal
  private confirmModalEl!: HTMLElement;

  // Local UI state
  private activeCategory: BunkerItemCategory = 'structure';
  private drawerCollapsed = false;
  private controlsOpen = false;
  private buyingItemId: string | null = null;
  private confirmExitOpen = false;
  private lastSnap: BunkerSceneHudSnapshot | null = null;
  private lastBunker: BunkerRecord | null = null;
  private lastProfile: Profile | null = null;
  private lastUnlockedAchievements: string[] = [];

  // Dirty-check keys so per-frame updates never thrash the DOM
  private kTitle = '';
  private kFloorBadge = '';
  private kVisitors = '';
  private kSpar = '';
  private kOwnerBar = '';
  private kRange = '';
  private kElevator = '';
  private kWeapon = '';
  private kReload = '';
  private kHp = '';
  private kTouch = '';
  private kInspect = '';
  private kToast = '';
  private kDrawerShell = '';
  private kDrawerSelection = '';
  private kDrawerList = '';
  private kConfirm = '';

  constructor(overlay: HTMLElement, deps: BunkerHudDeps) {
    this.overlay = overlay;
    this.deps = deps;
    if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
      this.isCoarsePointer = window.matchMedia('(pointer: coarse)').matches;
    }
  }

  get isMounted(): boolean {
    return this.root !== null;
  }

  mount(): void {
    if (this.root) return;
    this.resetDirtyKeys();
    this.confirmExitOpen = false;
    this.controlsOpen = false;
    this.buyingItemId = null;

    const root = document.createElement('div');
    root.className = 'bks-root';
    root.innerHTML = `
      <header class="bks-topbar" data-bks-interactive>
        <div class="bks-top-left">
          <span class="bks-title" data-bks-title>Bunker</span>
          <span class="bks-floor-badge" data-bks-floor-badge>F+1 MAIN</span>
          <span class="bks-visitors-pill" data-bks-visitors>👥 1</span>
          <span class="bks-other-floors" data-bks-other-floors hidden></span>
        </div>

        <div class="bks-top-right">
          <div class="bks-controls-anchor">
            <button type="button" class="bks-btn bks-help-btn" data-bks-controls-toggle aria-expanded="false" title="Show keyboard controls">
              <span class="bks-help-q">?</span><span class="bks-help-lbl">Controls</span>
            </button>
            <div class="bks-controls-popover" data-bks-controls-pop hidden>
              <div class="bks-pop-head">
                <span>CONTROLS</span>
                <button type="button" class="bks-mini-btn" data-bks-controls-close title="Close">✕</button>
              </div>
              <div class="bks-pop-grid">
                <div><kbd>A/D</kbd> Move</div>
                <div><kbd>Space</kbd> Jump</div>
                <div><kbd>Shift</kbd> Roll</div>
                <div><kbd>W/S</kbd> Climb / Drop</div>
                <div><kbd>LMB</kbd> Fire</div>
                <div><kbd>R</kbd> Reload</div>
                <div><kbd>E</kbd> Interact / Call Lift</div>
                <div><kbd>1/2/3</kbd> Elevator Floors (in cabin)</div>
              </div>
              <div class="bks-pop-build">
                <span>BUILD:</span>
                <kbd>F</kbd> Flip · <kbd>G</kbd> Grid · <kbd>H</kbd> Hitboxes · <kbd>Del</kbd> Remove
              </div>
            </div>
          </div>

          <button type="button" class="bks-btn bks-spar-btn" data-bks-spar
            title="Friendly Sparring: Opt-in duel with other sparring players. Zero impact on ranked K/D, XP, achievements, or Strekas.">
            🕊 Safe
          </button>

          <div class="bks-owner-cluster" data-bks-owner-cluster hidden>
            <button type="button" class="bks-btn bks-build-btn" data-bks-build>🛠 Build</button>
            <div class="bks-unsaved-wrap" data-bks-unsaved hidden>
              <span class="bks-unsaved-badge">● Unsaved</span>
              <button type="button" class="bks-btn bks-save-btn" data-bks-save>💾 Save</button>
              <button type="button" class="bks-btn bks-discard-btn" data-bks-discard>↩ Discard</button>
            </div>
          </div>

          <button type="button" class="bks-btn bks-exit-btn" data-bks-exit>✕ Exit</button>
        </div>
      </header>

      <div class="bks-range-pill" data-bks-range data-bks-interactive hidden>
        <span class="bks-range-tag">🎯</span>
        <span class="bks-rstat">DMG <b class="gold" data-r-total>0</b></span>
        <span class="bks-rstat">DPS <b class="cyan" data-r-dps>0</b></span>
        <span class="bks-rstat">HITS <b data-r-hits>0</b></span>
        <span class="bks-rstat">BULL <b class="green" data-r-bull>0</b></span>
        <button type="button" class="bks-mini-btn" data-bks-range-reset title="Reset shooting range stats">Reset</button>
      </div>

      <div class="bks-elevator-panel" data-bks-elevator data-bks-interactive hidden>
        <div class="bks-elev-cabin" data-bks-elev-cabin hidden>
          <div class="bks-elev-head">
            <span class="bks-elev-title">ELEVATOR</span>
            <span class="bks-elev-status" data-bks-elev-status>READY</span>
          </div>
          <div class="bks-elev-btns">
            ${ELEVATOR_FLOORS.map(
              (f) => `<button type="button" class="bks-elev-btn" data-bks-elev-floor="${f.id}">
                <span class="bks-elev-led"></span>
                <span class="bks-elev-code">${f.code}</span>
                <span class="bks-elev-name">${f.name}</span>
                <span class="bks-elev-badge" data-elev-badge>${f.key}</span>
              </button>`,
            ).join('')}
          </div>
        </div>

        <div class="bks-elev-call" data-bks-elev-call hidden>
          <button type="button" class="bks-elev-call-btn" data-bks-elev-call-btn>
            <kbd class="bks-key-cap">E</kbd>
            <span class="bks-elev-call-copy">
              <b>Call Elevator</b>
              <small data-bks-elev-call-sub>Lift at F+1</small>
            </span>
          </button>
        </div>
      </div>

      <aside class="bks-drawer" data-bks-drawer data-bks-interactive hidden>
        <div class="bks-drawer-head">
          <div class="bks-drawer-title-row">
            <span class="bks-drawer-title">🛠 BUILD MODE</span>
            <span class="bks-drawer-coins" data-d-coins></span>
            <button type="button" class="bks-mini-btn bks-collapse-btn" data-d-collapse title="Collapse drawer">◀</button>
          </div>
          <div class="bks-drawer-meta-row">
            <div class="bks-cap-wrap">
              <span class="bks-cap-label" data-d-cap-text>0 / ${BUNKER_MAX_OBJECTS}</span>
              <div class="bks-cap-track"><i data-d-cap-fill style="width:0%"></i></div>
            </div>
            <button type="button" class="bks-mini-btn bks-toggle-btn" data-d-snap title="Toggle 16px Snap-to-Grid (G)">Grid: ON</button>
            <button type="button" class="bks-mini-btn bks-toggle-btn" data-d-hitboxes title="Toggle Hitbox Debug Overlay (H)">Hitboxes: OFF</button>
          </div>
        </div>

        <div class="bks-drawer-body">
          <div class="bks-drawer-status" data-d-status hidden></div>
          <div class="bks-drawer-selection" data-d-selection hidden></div>
          <div class="bks-drawer-tabs" data-d-tabs>
            ${DRAWER_TABS.map(
              (t) => `<button type="button" class="bks-tab-btn ${t.featured ? 'featured' : ''}" data-d-tab="${t.id}" title="${t.label}">
                <span>${t.icon}</span>
                <span>${t.label}</span>
              </button>`,
            ).join('')}
          </div>
          <div class="bks-drawer-list" data-d-list></div>
        </div>
      </aside>

      <div class="bks-inspect-card" data-bks-inspect data-bks-interactive hidden>
        <div class="bks-inspect-head">
          <span class="bks-inspect-cat" data-i-cat>TROPHY</span>
          <button type="button" class="bks-mini-btn" data-i-close title="Close (Esc)">✕</button>
        </div>
        <div class="bks-inspect-name" data-i-name></div>
        <div class="bks-inspect-desc" data-i-desc></div>
        <div class="bks-inspect-earned">
          <span class="bks-inspect-badge" data-i-earned></span>
          <span class="bks-inspect-detail" data-i-detail></span>
        </div>
      </div>

      <div class="bks-toast" data-bks-toast hidden></div>

      <div class="bks-touch-controls bkr-touch-only" data-bks-touch data-bks-interactive>
        <div class="bks-quick-floors" data-bks-quick-floors hidden>
          <button type="button" class="bks-action-btn bks-quick-floor-btn" data-bks-quick-up>▲ Up</button>
          <button type="button" class="bks-action-btn bks-quick-floor-btn" data-bks-quick-down>▼ Down</button>
        </div>
        <button type="button" class="bks-action-btn bks-interact-btn" data-bks-interact hidden>
          <span class="bks-key-cap">E</span>
          <span class="bks-interact-copy">
            <b data-bks-interact-label>Interact</b>
            <small data-bks-interact-sub></small>
          </span>
        </button>
      </div>

      <div class="bks-weapon-dock" data-bks-interactive>
        <div class="bks-hp-inline" data-bks-hp-inline hidden>
          <span class="bks-hp-track"><i data-bks-hp-fill style="width:100%"></i></span>
          <span class="bks-hp-text" data-bks-hp-text>100</span>
        </div>
        <div class="bks-weapon-pill">
          <span class="bks-weapon-icon" data-bks-weapon-icon></span>
          <span class="bks-weapon-name" data-bks-weapon-name>Assault Rifle</span>
          <span class="bks-weapon-ammo" data-bks-weapon-ammo>30 / 30</span>
          <span class="bks-reload-track"><i data-bks-reload-fill style="width:0%"></i></span>
        </div>
      </div>

      <div class="bks-confirm-backdrop" data-bks-confirm data-bks-interactive hidden>
        <div class="bks-confirm-box">
          <div class="bks-confirm-title">Unsaved Bunker Layout</div>
          <div class="bks-confirm-text">
            You have unsaved changes in Build Mode. Save your layout before leaving or discard your draft?
          </div>
          <div class="bks-confirm-actions">
            <button type="button" class="bks-btn bks-save-btn" data-c-save>💾 Save &amp; Exit</button>
            <button type="button" class="bks-btn bks-discard-btn" data-c-discard>↩ Discard &amp; Exit</button>
            <button type="button" class="bks-btn" data-c-cancel>Stay</button>
          </div>
        </div>
      </div>
    `;

    this.overlay.appendChild(root);
    this.root = root;

    // Prevent canvas pointer/wheel events through HUD interactive elements
    root.querySelectorAll<HTMLElement>('[data-bks-interactive]').forEach(stopCanvasProp);

    // Cache element references
    this.titleEl = root.querySelector('[data-bks-title]')!;
    this.floorBadgeEl = root.querySelector('[data-bks-floor-badge]')!;
    this.visitorsEl = root.querySelector('[data-bks-visitors]')!;
    this.otherFloorsEl = root.querySelector('[data-bks-other-floors]')!;
    this.controlsToggleBtn = root.querySelector('[data-bks-controls-toggle]')!;
    this.controlsPopoverEl = root.querySelector('[data-bks-controls-pop]')!;
    this.sparBtn = root.querySelector('[data-bks-spar]')!;
    this.ownerClusterEl = root.querySelector('[data-bks-owner-cluster]')!;
    this.buildBtn = root.querySelector('[data-bks-build]')!;
    this.unsavedWrapEl = root.querySelector('[data-bks-unsaved]')!;
    this.saveBtn = root.querySelector('[data-bks-save]')!;
    this.discardBtn = root.querySelector('[data-bks-discard]')!;

    this.rangeCardEl = root.querySelector('[data-bks-range]')!;
    this.rangeTotalEl = root.querySelector('[data-r-total]')!;
    this.rangeDpsEl = root.querySelector('[data-r-dps]')!;
    this.rangeHitsEl = root.querySelector('[data-r-hits]')!;
    this.rangeBullEl = root.querySelector('[data-r-bull]')!;

    this.elevPanelEl = root.querySelector('[data-bks-elevator]')!;
    this.elevCabinBoxEl = root.querySelector('[data-bks-elev-cabin]')!;
    this.elevStatusEl = root.querySelector('[data-bks-elev-status]')!;
    this.elevFloorBtns.clear();
    root.querySelectorAll<HTMLButtonElement>('[data-bks-elev-floor]').forEach((btn) => {
      const f = Number(btn.dataset.bksElevFloor) as FloorId;
      this.elevFloorBtns.set(f, btn);
    });
    this.elevCallBoxEl = root.querySelector('[data-bks-elev-call]')!;
    this.elevCallSubEl = root.querySelector('[data-bks-elev-call-sub]')!;

    this.weaponIconEl = root.querySelector('[data-bks-weapon-icon]')!;
    this.weaponNameEl = root.querySelector('[data-bks-weapon-name]')!;
    this.weaponAmmoEl = root.querySelector('[data-bks-weapon-ammo]')!;
    this.reloadFillEl = root.querySelector('[data-bks-reload-fill]')!;
    this.hpInlineEl = root.querySelector('[data-bks-hp-inline]')!;
    this.hpFillEl = root.querySelector('[data-bks-hp-fill]')!;
    this.hpTextEl = root.querySelector('[data-bks-hp-text]')!;

    this.touchWrapEl = root.querySelector('[data-bks-touch]')!;
    this.interactBtn = root.querySelector('[data-bks-interact]')!;
    this.interactLabelEl = root.querySelector('[data-bks-interact-label]')!;
    this.interactSubEl = root.querySelector('[data-bks-interact-sub]')!;
    this.floorQuickWrapEl = root.querySelector('[data-bks-quick-floors]')!;
    this.quickUpBtn = root.querySelector('[data-bks-quick-up]')!;
    this.quickDownBtn = root.querySelector('[data-bks-quick-down]')!;

    this.inspectCardEl = root.querySelector('[data-bks-inspect]')!;
    this.inspectCatEl = root.querySelector('[data-i-cat]')!;
    this.inspectNameEl = root.querySelector('[data-i-name]')!;
    this.inspectDescEl = root.querySelector('[data-i-desc]')!;
    this.inspectEarnedEl = root.querySelector('[data-i-earned]')!;
    this.inspectDetailEl = root.querySelector('[data-i-detail]')!;

    this.toastEl = root.querySelector('[data-bks-toast]')!;

    this.drawerEl = root.querySelector('[data-bks-drawer]')!;
    this.drawerCollapseBtn = root.querySelector('[data-d-collapse]')!;
    this.drawerCapTextEl = root.querySelector('[data-d-cap-text]')!;
    this.drawerCapFillEl = root.querySelector('[data-d-cap-fill]')!;
    this.drawerCoinsEl = root.querySelector('[data-d-coins]')!;
    this.drawerSnapBtn = root.querySelector('[data-d-snap]')!;
    this.drawerHitboxBtn = root.querySelector('[data-d-hitboxes]')!;
    this.drawerStatusEl = root.querySelector('[data-d-status]')!;
    this.drawerSelectionBarEl = root.querySelector('[data-d-selection]')!;
    this.drawerTabsEl = root.querySelector('[data-d-tabs]')!;
    this.drawerListEl = root.querySelector('[data-d-list]')!;

    this.confirmModalEl = root.querySelector('[data-bks-confirm]')!;

    this.bindStaticEvents(root);
  }

  unmount(): void {
    if (this.root) {
      this.root.remove();
      this.root = null;
    }
    this.elevFloorBtns.clear();
    this.lastSnap = null;
    this.lastBunker = null;
    this.lastProfile = null;
    this.confirmExitOpen = false;
    this.controlsOpen = false;
    this.buyingItemId = null;
    this.resetDirtyKeys();
  }

  update(
    snap: BunkerSceneHudSnapshot,
    bunker: BunkerRecord,
    profile: Profile,
    unlockedAchievements: string[],
  ): void {
    if (!this.root) return;

    this.lastSnap = snap;
    this.lastBunker = bunker;
    this.lastProfile = profile;
    this.lastUnlockedAchievements = unlockedAchievements;

    // 1. Slim Top Bar: Title
    const displayTitle = snap.bunkerTitle || `${snap.ownerName}'s Bunker`;
    const kTitle = `${displayTitle}|${snap.ownerName}|${snap.ownerLevel}`;
    if (kTitle !== this.kTitle) {
      this.kTitle = kTitle;
      this.titleEl.textContent = displayTitle;
      this.titleEl.title = `${snap.ownerName} • LV.${snap.ownerLevel}${snap.isOwner ? ' • OWNER' : ''}`;
    }

    // 2. Slim Top Bar: Compact floor indicator badge
    const kFloorBadge = `${snap.currentFloor}`;
    if (kFloorBadge !== this.kFloorBadge) {
      this.kFloorBadge = kFloorBadge;
      this.floorBadgeEl.textContent = floorBadgeLabel(snap.currentFloor);
    }

    // 3. Slim Top Bar: Visitors pill & other floors indicator
    const otherStr = snap.visitorsOnOtherFloors
      .filter((v) => v.count > 0)
      .map((v) => `${floorShortLabel(v.floor)}:${v.count}`)
      .join(' ');
    const kVisitors = `${snap.visitorCount}|${otherStr}`;
    if (kVisitors !== this.kVisitors) {
      this.kVisitors = kVisitors;
      this.visitorsEl.textContent = `👥 ${snap.visitorCount}`;
      this.visitorsEl.title = `${snap.visitorCount} player${snap.visitorCount === 1 ? '' : 's'} in Bunker`;
      if (otherStr) {
        this.otherFloorsEl.hidden = false;
        this.otherFloorsEl.textContent = otherStr;
      } else {
        this.otherFloorsEl.hidden = true;
      }
    }

    // 4. Slim Top Bar: Sparring toggle
    const kSpar = snap.sparringEnabled ? '1' : '0';
    if (kSpar !== this.kSpar) {
      this.kSpar = kSpar;
      this.sparBtn.classList.toggle('sparring-on', snap.sparringEnabled);
      this.sparBtn.textContent = snap.sparringEnabled ? '⚔ Sparring ON' : '🕊 Safe';
    }

    // 5. Slim Top Bar: Owner Build / Unsaved / Save / Discard
    const ed = snap.editor;
    const kOwnerBar = `${snap.isOwner ? 1 : 0}|${ed.editing ? 1 : 0}|${ed.dirty ? 1 : 0}|${ed.saving ? 1 : 0}`;
    if (kOwnerBar !== this.kOwnerBar) {
      this.kOwnerBar = kOwnerBar;
      this.ownerClusterEl.hidden = !snap.isOwner;
      this.buildBtn.classList.toggle('active', ed.editing);
      this.buildBtn.textContent = ed.editing ? '🛠 Editing' : '🛠 Build';
      this.unsavedWrapEl.hidden = !ed.dirty;
      this.saveBtn.disabled = ed.saving;
      this.discardBtn.disabled = ed.saving;
      this.saveBtn.textContent = ed.saving ? 'Saving…' : '💾 Save';
    }

    // 6. Dynamic Shooting Range Pill (shown ONLY when actively hitting targets)
    const rs = snap.rangeStats;
    const showRange = rs.shotsHit > 0;
    const kRange = showRange
      ? `1|${Math.round(rs.totalDamage)}|${Math.round(rs.rollingDps)}|${rs.shotsHit}|${rs.bullseyes}`
      : '0';
    if (kRange !== this.kRange) {
      this.kRange = kRange;
      this.rangeCardEl.hidden = !showRange;
      if (showRange) {
        this.rangeTotalEl.textContent = Math.round(rs.totalDamage).toLocaleString();
        this.rangeDpsEl.textContent = `${Math.round(rs.rollingDps).toLocaleString()}/s`;
        this.rangeHitsEl.textContent = rs.shotsHit.toLocaleString();
        this.rangeBullEl.textContent = rs.bullseyes.toLocaleString();
      }
    }

    // 7. Diegetic Elevator Panel (shown ONLY when playerInside or nearShaft+canCall, and NOT in Build Mode)
    const elev = snap.elevator;
    const showCabin = Boolean(elev && !ed.editing && elev.playerInside);
    const showCall = Boolean(elev && !ed.editing && !elev.playerInside && elev.nearShaft && elev.canCall);
    const showElevPanel = showCabin || showCall;
    const kElev = showElevPanel && elev
      ? `${showCabin ? 'C' : 'K'}|${elev.currentFloor}|${elev.targetFloor}|${elev.moving ? 1 : 0}|${snap.unlockedFloors.join(',')}`
      : '0';
    if (kElev !== this.kElevator) {
      this.kElevator = kElev;
      this.elevPanelEl.hidden = !showElevPanel;
      this.elevCabinBoxEl.hidden = !showCabin;
      this.elevCallBoxEl.hidden = !showCall;

      if (showCabin && elev) {
        this.elevStatusEl.textContent = elev.moving ? `→ ${floorShortLabel(elev.targetFloor)}` : 'READY';
        this.elevStatusEl.classList.toggle('moving', elev.moving);

        for (const f of ELEVATOR_FLOORS) {
          const btn = this.elevFloorBtns.get(f.id);
          if (!btn) continue;
          const unlocked = snap.unlockedFloors.includes(f.id);
          const isCurrent = elev.currentFloor === f.id && !elev.moving;
          const isTarget = elev.moving && elev.targetFloor === f.id;
          btn.disabled = !unlocked;
          btn.classList.toggle('active', isCurrent);
          btn.classList.toggle('moving-target', isTarget);
          btn.classList.toggle('locked', !unlocked);
          const badge = btn.querySelector<HTMLElement>('[data-elev-badge]');
          if (badge) {
            badge.textContent = unlocked ? f.key : '🔒';
            badge.className = unlocked ? 'bks-elev-badge key' : 'bks-elev-badge lock';
          }
          btn.title = unlocked
            ? `Go to ${f.name} (${f.code}) [Key ${f.key}]`
            : `${f.name} is locked`;
        }
      } else if (showCall && elev) {
        this.elevCallSubEl.textContent = elev.moving
          ? `En route to ${floorShortLabel(elev.targetFloor)}`
          : `Lift at ${floorShortLabel(elev.currentFloor)}`;
      }
    }

    // 8. Razor-Slim Bottom-Right Weapon Pill (~46px height) + inline reload bar & HP bar
    const wDef = WEAPONS[snap.equippedWeaponId];
    const wName = wDef?.name ?? snap.equippedWeaponId.toUpperCase();
    const isMelee = snap.equippedWeaponId === 'knife';
    const ammoText = isMelee
      ? 'MELEE'
      : snap.reloading
        ? 'RELOAD'
        : `${snap.ammo} / ${snap.magSize}`;
    const kWeapon = `${snap.equippedWeaponId}|${wName}|${ammoText}|${snap.reloading ? 1 : 0}`;
    if (kWeapon !== this.kWeapon) {
      this.kWeapon = kWeapon;
      this.weaponIconEl.innerHTML = compactWeaponSvg(snap.equippedWeaponId);
      this.weaponNameEl.textContent = wName;
      this.weaponAmmoEl.textContent = ammoText;
      this.weaponAmmoEl.classList.toggle('reloading', snap.reloading);
    }

    const reloadPct = snap.reloading
      ? Math.max(0, Math.min(100, Math.round((Number.isFinite(snap.reloadProgress) ? snap.reloadProgress : 0) * 100)))
      : 0;
    const kReload = `${snap.reloading ? 1 : 0}|${reloadPct}`;
    if (kReload !== this.kReload) {
      this.kReload = kReload;
      this.reloadFillEl.style.width = `${reloadPct}%`;
      this.reloadFillEl.classList.toggle('active', snap.reloading);
    }

    const showHp = snap.sparringEnabled || !snap.localAlive || snap.localHp < snap.localMaxHp;
    const hpPct = snap.localMaxHp > 0 ? Math.max(0, Math.min(100, Math.round((snap.localHp / snap.localMaxHp) * 100))) : 100;
    const respawnRounded = snap.localAlive ? 0 : Math.ceil(snap.respawnSec * 10) / 10;
    const kHp = showHp ? `1|${hpPct}|${Math.ceil(snap.localHp)}|${snap.localMaxHp}|${snap.localAlive ? 1 : 0}|${respawnRounded}` : '0';
    if (kHp !== this.kHp) {
      this.kHp = kHp;
      this.hpInlineEl.hidden = !showHp;
      if (showHp) {
        this.hpFillEl.style.width = `${snap.localAlive ? hpPct : 0}%`;
        this.hpTextEl.textContent = snap.localAlive
          ? `${Math.max(0, Math.ceil(snap.localHp))}/${snap.localMaxHp}`
          : `${respawnRounded.toFixed(1)}s`;
      }
    }

    // 9. Touch-only Interact & Quick Floor Controls (strictly hidden on desktop via CSS + JS)
    const hint = !ed.editing ? snap.interactHint : null;
    const upFloor = this.getAdjacentFloor(snap.currentFloor, 1, snap.unlockedFloors);
    const downFloor = this.getAdjacentFloor(snap.currentFloor, -1, snap.unlockedFloors);
    const showTouchQuick = this.isCoarsePointer && !ed.editing && Boolean(elev && (elev.playerInside || elev.nearShaft));
    const showTouchInteract = this.isCoarsePointer && Boolean(hint);
    const kTouch = this.isCoarsePointer
      ? `1|${showTouchInteract ? `${hint?.label ?? ''}|${hint?.sublabel ?? ''}` : '0'}|${showTouchQuick ? `${upFloor ?? 'x'}|${downFloor ?? 'x'}` : '0'}`
      : 'desktop';
    if (kTouch !== this.kTouch) {
      this.kTouch = kTouch;
      this.touchWrapEl.hidden = !this.isCoarsePointer || (!showTouchInteract && !showTouchQuick);
      this.interactBtn.hidden = !showTouchInteract;
      if (showTouchInteract && hint) {
        this.interactLabelEl.textContent = hint.label;
        this.interactSubEl.textContent = hint.sublabel ?? '';
        this.interactSubEl.hidden = !hint.sublabel;
      }
      this.floorQuickWrapEl.hidden = !showTouchQuick;
      if (showTouchQuick) {
        this.quickUpBtn.disabled = upFloor === null;
        this.quickUpBtn.textContent = upFloor !== null ? `▲ ${floorShortLabel(upFloor)}` : '▲ Top';
        this.quickDownBtn.disabled = downFloor === null;
        this.quickDownBtn.textContent = downFloor !== null ? `▼ ${floorShortLabel(downFloor)}` : '▼ Bottom';
      }
    }

    // 10. Trophy / Sculpture Inspect Card
    const insp = snap.inspecting;
    const kInspect = insp
      ? `1|${insp.obj.uid}|${insp.item.id}|${insp.earnedLabel}|${insp.earnedDetail}`
      : '0';
    if (kInspect !== this.kInspect) {
      this.kInspect = kInspect;
      this.inspectCardEl.hidden = !insp;
      if (insp) {
        this.inspectCatEl.textContent = insp.item.category.replace('_', ' ').toUpperCase();
        this.inspectNameEl.textContent = insp.item.name;
        this.inspectDescEl.textContent = insp.item.description;
        this.inspectEarnedEl.textContent = insp.earnedLabel;
        this.inspectDetailEl.textContent = insp.earnedDetail;
        this.inspectDetailEl.hidden = !insp.earnedDetail;
      }
    }

    // 11. Toast notification
    const kToast = snap.toast ? `${snap.toast.kind}|${snap.toast.text}` : '';
    if (kToast !== this.kToast) {
      this.kToast = kToast;
      this.toastEl.hidden = !snap.toast;
      if (snap.toast) {
        this.toastEl.className = `bks-toast ${snap.toast.kind}`;
        this.toastEl.textContent = snap.toast.text;
      }
    }

    // 12. Owner Build Mode Inventory Drawer
    this.updateDrawer(snap, bunker, profile, unlockedAchievements);

    // 13. Exit Confirm Modal
    const kConfirm = this.confirmExitOpen ? '1' : '0';
    if (kConfirm !== this.kConfirm) {
      this.kConfirm = kConfirm;
      this.confirmModalEl.hidden = !this.confirmExitOpen;
    }
  }

  private updateDrawer(
    snap: BunkerSceneHudSnapshot,
    bunker: BunkerRecord,
    profile: Profile,
    unlockedAchievements: string[],
  ): void {
    const ed = snap.editor;
    const showDrawer = snap.isOwner && ed.editing;
    const coins = Math.max(0, Math.round(Number(profile.data.coins) || 0));

    const kShell = showDrawer
      ? `1|${this.drawerCollapsed ? 1 : 0}|${ed.objectCount}|${ed.maxObjects}|${ed.snapToGrid ? 1 : 0}|${ed.showHitboxes ? 1 : 0}|${coins}|${ed.statusErr ? 1 : 0}|${ed.statusMsg}|${this.activeCategory}`
      : '0';

    if (kShell !== this.kDrawerShell) {
      this.kDrawerShell = kShell;
      this.drawerEl.hidden = !showDrawer;
      if (showDrawer) {
        this.drawerEl.classList.toggle('collapsed', this.drawerCollapsed);
        this.drawerCollapseBtn.textContent = this.drawerCollapsed ? '▶' : '◀';
        this.drawerCollapseBtn.title = this.drawerCollapsed ? 'Expand drawer' : 'Collapse drawer';
        this.drawerCapTextEl.textContent = `${ed.objectCount} / ${ed.maxObjects}`;
        const capPct = Math.min(100, Math.round((ed.objectCount / Math.max(1, ed.maxObjects)) * 100));
        this.drawerCapFillEl.style.width = `${capPct}%`;
        this.drawerCapFillEl.classList.toggle('near-cap', ed.objectCount >= ed.maxObjects - 10);
        this.drawerCoinsEl.innerHTML = `${strekasIconSvg(12)} <span>${coins.toLocaleString()}</span>`;

        this.drawerSnapBtn.classList.toggle('on', ed.snapToGrid);
        this.drawerSnapBtn.textContent = ed.snapToGrid ? 'Grid: ON' : 'Grid: OFF';

        this.drawerHitboxBtn.classList.toggle('on-hitbox', ed.showHitboxes);
        this.drawerHitboxBtn.textContent = ed.showHitboxes ? 'Hitboxes: ON' : 'Hitboxes: OFF';

        if (ed.statusMsg) {
          this.drawerStatusEl.hidden = false;
          this.drawerStatusEl.className = `bks-drawer-status ${ed.statusErr ? 'err' : 'ok'}`;
          this.drawerStatusEl.textContent = ed.statusMsg;
        } else {
          this.drawerStatusEl.hidden = true;
        }

        this.drawerTabsEl.querySelectorAll<HTMLButtonElement>('[data-d-tab]').forEach((tab) => {
          tab.classList.toggle('active', tab.dataset.dTab === this.activeCategory);
        });
      }
    }

    if (!showDrawer || this.drawerCollapsed) return;

    // Selected-object / active-placement quick action bar
    const selObj = ed.selectedUid ? this.deps.editor.getSelectedObject() : null;
    const selItem = selObj ? getBunkerCatalogItem(selObj.itemId) : null;
    const placingItem = ed.placingItemId ? getBunkerCatalogItem(ed.placingItemId) : null;
    const kSel = selObj
      ? `sel|${selObj.uid}|${selObj.floor}|${selObj.flipX ? 1 : 0}|${selItem?.name ?? ''}`
      : placingItem
        ? `place|${placingItem.id}`
        : 'none';

    if (kSel !== this.kDrawerSelection) {
      this.kDrawerSelection = kSel;
      if (selObj && selItem) {
        this.drawerSelectionBarEl.hidden = false;
        this.drawerSelectionBarEl.innerHTML = `
          <div class="bks-sel-info">
            <span class="bks-sel-tag">SELECTED</span>
            <b class="bks-sel-name">${esc(selItem.name)}</b>
            <span class="bks-sel-floor">${floorShortLabel(selObj.floor)}</span>
          </div>
          <div class="bks-sel-btns">
            <button type="button" class="bks-mini-btn" data-sel-flip>Flip [F]</button>
            <button type="button" class="bks-mini-btn danger" data-sel-remove>Delete [Del]</button>
            <button type="button" class="bks-mini-btn" data-sel-cancel>Deselect</button>
          </div>
        `;
      } else if (placingItem) {
        this.drawerSelectionBarEl.hidden = false;
        this.drawerSelectionBarEl.innerHTML = `
          <div class="bks-sel-info">
            <span class="bks-sel-tag placing">PLACING</span>
            <b class="bks-sel-name">${esc(placingItem.name)}</b>
          </div>
          <div class="bks-sel-btns">
            <button type="button" class="bks-mini-btn" data-sel-cancel>Cancel [Esc]</button>
          </div>
        `;
      } else {
        this.drawerSelectionBarEl.hidden = true;
        this.drawerSelectionBarEl.innerHTML = '';
      }
    }

    // Drawer item list
    const ownedItems = this.deps.editor.getSavedBunker()?.ownedItems ?? bunker.ownedItems;
    const kList = [
      this.activeCategory,
      snap.currentFloor,
      ed.placingItemId ?? '',
      ed.draftThemeId,
      ed.draftLighting,
      ed.draftBackdrop,
      ownedItems.length,
      unlockedAchievements.length,
      snap.ownerLevel,
      coins,
      this.buyingItemId ?? '',
      ed.objectCount >= ed.maxObjects ? 1 : 0,
    ].join('|');

    if (kList !== this.kDrawerList) {
      this.kDrawerList = kList;
      const prevScroll = this.drawerListEl.scrollTop;
      if (this.activeCategory === 'theme') {
        this.drawerListEl.innerHTML = this.renderThemesTab(ed, ownedItems, coins);
      } else {
        this.drawerListEl.innerHTML = this.renderCatalogTab(
          this.activeCategory,
          snap,
          ownedItems,
          unlockedAchievements,
          coins,
        );
      }
      this.drawerListEl.scrollTop = prevScroll;
    }
  }

  private renderCatalogTab(
    category: BunkerItemCategory,
    snap: BunkerSceneHudSnapshot,
    ownedItems: readonly string[],
    unlockedAchievements: readonly string[],
    coins: number,
  ): string {
    const items = getBunkerCatalogByCategory(category);
    const ctx = {
      ownedItems,
      unlockedAchievements,
      level: snap.ownerLevel,
    };

    // Sort unlocked/earned items first, then locked items by price
    const sorted = [...items].sort((a, b) => {
      const ua = isCatalogItemUnlocked(a, ctx) ? 0 : 1;
      const ub = isCatalogItemUnlocked(b, ctx) ? 0 : 1;
      if (ua !== ub) return ua - ub;
      return a.price - b.price;
    });

    const capReached = snap.editor.objectCount >= snap.editor.maxObjects;

    return sorted
      .map((item) => {
        const unlocked = isCatalogItemUnlocked(item, ctx);
        const floorAllowed = item.allowedFloors.includes(snap.currentFloor);
        const isPlacing = snap.editor.placingItemId === item.id;
        const isBuying = this.buyingItemId === item.id;
        const accent =
          typeof item.styleMeta?.accent === 'string'
            ? item.styleMeta.accent
            : typeof item.styleMeta?.primary === 'string'
              ? item.styleMeta.primary
              : '#f5b942';

        let actionHtml = '';
        const statusClass = unlocked ? 'unlocked' : 'locked';

        if (item.unlockBy) {
          if (unlocked) {
            actionHtml = `<span class="bks-item-badge earned">${isPlacing ? 'PLACING' : 'EARNED • FREE'}</span>`;
          } else {
            const reqText =
              item.unlockBy.type === 'rank'
                ? `LOCKED (Lv ${item.unlockBy.minLevel})`
                : `LOCKED (${getAchievementDef(item.unlockBy.id)?.title ?? 'Achievement'})`;
            actionHtml = `<span class="bks-item-badge req">${esc(reqText)}</span>`;
          }
        } else if (unlocked) {
          const freeTag = item.price <= 0 ? 'FREE' : 'OWNED';
          actionHtml = `<span class="bks-item-badge owned">${isPlacing ? 'PLACING' : freeTag}</span>`;
        } else {
          const canAfford = coins >= item.price;
          actionHtml = `<button type="button" class="bks-buy-btn ${canAfford ? '' : 'cant-afford'}" data-d-buy="${esc(item.id)}" ${isBuying ? 'disabled' : ''}>
            ${isBuying ? 'Buying…' : `Buy ${strekasIconSvg(11)} ${item.price.toLocaleString()}`}
          </button>`;
        }

        // Collider type chip for structural pieces
        let structChip = '';
        if (item.category === 'structure' && item.colliders && item.colliders.length > 0) {
          const k = item.colliders[0].kind;
          const label =
            k === 'oneWay' ? 'Platform' : k === 'ladder' ? 'Ladder' : k === 'ramp_lr' || k === 'ramp_rl' ? 'Ramp/Stairs' : 'Solid Block';
          structChip = `<span class="bks-chip struct">${label}</span>`;
        }

        const floorHint = !floorAllowed
          ? `<span class="bks-floor-warn">Only ${item.allowedFloors.map(floorShortLabel).join('/')}</span>`
          : '';

        const clickable = unlocked && !capReached;

        return `
          <div class="bks-item-row ${statusClass} ${isPlacing ? 'placing' : ''}"
               style="--item-accent:${esc(accent)}"
               ${clickable || isPlacing ? `data-d-place="${esc(item.id)}"` : ''}>
            <div class="bks-item-main">
              <div class="bks-item-top">
                <span class="bks-item-name">${esc(item.name)}</span>
                ${actionHtml}
              </div>
              <div class="bks-item-desc">${esc(item.description)}</div>
              <div class="bks-item-foot">
                <span>${item.width}×${item.height}px</span>
                ${structChip}
                ${item.interactive ? `<span class="bks-chip">Interactive</span>` : ''}
                ${floorHint}
              </div>
            </div>
          </div>
        `;
      })
      .join('');
  }

  private renderThemesTab(
    ed: BunkerSceneHudSnapshot['editor'],
    ownedItems: readonly string[],
    coins: number,
  ): string {
    const themesHtml = BUNKER_THEMES.map((t) => {
      const owned = Boolean(t.defaultUnlocked) || t.price <= 0 || ownedItems.includes(t.id);
      const active = ed.draftThemeId === t.id;
      const isBuying = this.buyingItemId === t.id;
      const canAfford = coins >= t.price;

      return `
        <div class="bks-theme-row ${active ? 'active' : ''} ${owned ? 'owned' : 'locked'}"
             ${owned ? `data-d-theme="${esc(t.id)}"` : ''}>
          <span class="bks-swatch" style="background:linear-gradient(135deg, ${esc(t.wallColor)} 45%, ${esc(t.floorColor)} 45%, ${esc(t.accentColor)} 100%)"></span>
          <div class="bks-theme-info">
            <div class="bks-item-top">
              <span class="bks-item-name">${esc(t.name)}</span>
              ${
                active
                  ? `<span class="bks-item-badge earned">ACTIVE</span>`
                  : owned
                    ? `<span class="bks-item-badge owned">APPLY</span>`
                    : `<button type="button" class="bks-buy-btn ${canAfford ? '' : 'cant-afford'}" data-d-buy="${esc(t.id)}" ${isBuying ? 'disabled' : ''}>
                        ${isBuying ? 'Buying…' : `Buy ${strekasIconSvg(11)} ${t.price.toLocaleString()}`}
                      </button>`
              }
            </div>
            <div class="bks-item-desc">${esc(t.description)}</div>
          </div>
        </div>
      `;
    }).join('');

    const lightingHtml = BUNKER_LIGHTING_PRESETS.map((l) => {
      const active = ed.draftLighting === l.id;
      return `
        <button type="button" class="bks-preset-pill ${active ? 'active' : ''}" data-d-lighting="${esc(l.id)}" title="${esc(l.description)}">
          <i class="bks-dot" style="background:${esc(l.accentColor)}"></i>
          <span>${esc(l.name)}</span>
        </button>
      `;
    }).join('');

    const backdropsHtml = BUNKER_BACKDROPS.map((b) => {
      const active = ed.draftBackdrop === b.id;
      return `
        <button type="button" class="bks-preset-pill ${active ? 'active' : ''}" data-d-backdrop="${esc(b.id)}" title="${esc(b.description)}">
          <i class="bks-dot" style="background:linear-gradient(180deg, ${esc(b.skyTop)}, ${esc(b.horizonColor)})"></i>
          <span>${esc(b.name)}</span>
        </button>
      `;
    }).join('');

    return `
      <div class="bks-subhead">WALL &amp; FLOOR THEMES</div>
      <div class="bks-theme-list">${themesHtml}</div>
      <div class="bks-subhead">LIGHTING PRESET (FREE)</div>
      <div class="bks-preset-grid">${lightingHtml}</div>
      <div class="bks-subhead">EXTERIOR BACKDROP (FREE)</div>
      <div class="bks-preset-grid">${backdropsHtml}</div>
    `;
  }

  private setControlsOpen(open: boolean): void {
    this.controlsOpen = open;
    this.controlsPopoverEl.hidden = !open;
    this.controlsToggleBtn.classList.toggle('active', open);
    this.controlsToggleBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
  }

  private bindStaticEvents(root: HTMLElement): void {
    // Collapsible ? Controls popover
    this.controlsToggleBtn.addEventListener('click', () => {
      this.deps.onUiSound?.();
      this.setControlsOpen(!this.controlsOpen);
    });
    root.querySelector('[data-bks-controls-close]')?.addEventListener('click', () => {
      this.deps.onUiSound?.();
      this.setControlsOpen(false);
    });

    // Diegetic Elevator floor buttons (when inside cabin)
    this.elevFloorBtns.forEach((btn, floorId) => {
      btn.addEventListener('click', () => {
        if (btn.disabled) return;
        this.deps.onUiSound?.();
        this.deps.onSwitchFloor(floorId);
      });
    });

    // Diegetic Call Elevator button (when near shaft)
    root.querySelector('[data-bks-elev-call-btn]')?.addEventListener('click', () => {
      this.deps.onUiSound?.();
      if (this.deps.onCallElevator) this.deps.onCallElevator();
      else this.deps.onTriggerInteract();
    });

    // Sparring toggle
    this.sparBtn.addEventListener('click', () => {
      if (!this.lastSnap) return;
      this.deps.onUiSound?.();
      this.deps.onToggleSparring(!this.lastSnap.sparringEnabled);
    });

    // Owner Build Mode toggle
    this.buildBtn.addEventListener('click', () => {
      this.deps.onUiSound?.();
      this.setControlsOpen(false);
      this.deps.editor.toggleEditing();
      this.deps.onEditorChanged?.();
    });

    // Save Layout
    this.saveBtn.addEventListener('click', () => {
      this.deps.onUiSound?.();
      void this.deps.editor
        .save((saved) => {
          this.deps.onLayoutSaved?.(saved);
        })
        .finally(() => {
          this.deps.onEditorChanged?.();
        });
    });

    // Discard changes
    this.discardBtn.addEventListener('click', () => {
      this.deps.onUiSound?.();
      this.deps.editor.discard();
      this.deps.onEditorChanged?.();
    });

    // Exit Bunker (prompt if unsaved changes exist)
    root.querySelector('[data-bks-exit]')?.addEventListener('click', () => {
      this.deps.onUiSound?.();
      if (this.lastSnap?.isOwner && this.deps.editor.dirty) {
        this.confirmExitOpen = true;
        this.kConfirm = '';
        this.confirmModalEl.hidden = false;
      } else {
        this.deps.onExitBunker();
      }
    });

    // Confirm Exit modal actions
    root.querySelector('[data-c-save]')?.addEventListener('click', () => {
      this.deps.onUiSound?.();
      void this.deps.editor
        .save((saved) => {
          this.deps.onLayoutSaved?.(saved);
        })
        .then((ok) => {
          this.deps.onEditorChanged?.();
          this.confirmExitOpen = false;
          this.confirmModalEl.hidden = true;
          if (ok) {
            this.deps.onExitBunker();
          }
        });
    });

    root.querySelector('[data-c-discard]')?.addEventListener('click', () => {
      this.deps.onUiSound?.();
      this.deps.editor.discard();
      this.deps.onEditorChanged?.();
      this.confirmExitOpen = false;
      this.confirmModalEl.hidden = true;
      this.deps.onExitBunker();
    });

    root.querySelector('[data-c-cancel]')?.addEventListener('click', () => {
      this.deps.onUiSound?.();
      this.confirmExitOpen = false;
      this.confirmModalEl.hidden = true;
      this.kConfirm = '0';
    });

    // Shooting Range reset
    root.querySelector('[data-bks-range-reset]')?.addEventListener('click', () => {
      this.deps.onUiSound?.();
      this.deps.onResetRangeStats();
    });

    // Inspect close
    root.querySelector('[data-i-close]')?.addEventListener('click', () => {
      this.deps.onUiSound?.();
      this.deps.onCloseInspect();
    });

    // Touch-only interact button
    this.interactBtn.addEventListener('click', () => {
      this.deps.onUiSound?.();
      this.deps.onTriggerInteract();
    });

    // Touch-only quick up/down elevator buttons
    this.quickUpBtn.addEventListener('click', () => {
      if (!this.lastSnap) return;
      const target = this.getAdjacentFloor(this.lastSnap.currentFloor, 1, this.lastSnap.unlockedFloors);
      if (target !== null) {
        this.deps.onUiSound?.();
        this.deps.onSwitchFloor(target);
      }
    });

    this.quickDownBtn.addEventListener('click', () => {
      if (!this.lastSnap) return;
      const target = this.getAdjacentFloor(this.lastSnap.currentFloor, -1, this.lastSnap.unlockedFloors);
      if (target !== null) {
        this.deps.onUiSound?.();
        this.deps.onSwitchFloor(target);
      }
    });

    // Drawer collapse toggle
    this.drawerCollapseBtn.addEventListener('click', () => {
      this.deps.onUiSound?.();
      this.drawerCollapsed = !this.drawerCollapsed;
      this.kDrawerShell = '';
      if (this.lastSnap && this.lastBunker && this.lastProfile) {
        this.updateDrawer(this.lastSnap, this.lastBunker, this.lastProfile, this.lastUnlockedAchievements);
      }
    });

    // Snap-to-Grid toggle
    this.drawerSnapBtn.addEventListener('click', () => {
      this.deps.onUiSound?.();
      this.deps.editor.setSnapToGrid(!this.deps.editor.snapToGrid);
      this.deps.onEditorChanged?.();
    });

    // Hitbox Debug Overlay toggle
    this.drawerHitboxBtn.addEventListener('click', () => {
      this.deps.onUiSound?.();
      this.deps.editor.toggleShowHitboxes();
      this.deps.onEditorChanged?.();
    });

    // Drawer category tabs (delegated)
    this.drawerTabsEl.addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-d-tab]');
      if (!btn) return;
      const cat = btn.dataset.dTab as BunkerItemCategory | undefined;
      if (!cat || cat === this.activeCategory) return;
      this.deps.onUiSound?.();
      this.activeCategory = cat;
      this.kDrawerShell = '';
      this.kDrawerList = '';
      if (this.lastSnap && this.lastBunker && this.lastProfile) {
        this.updateDrawer(this.lastSnap, this.lastBunker, this.lastProfile, this.lastUnlockedAchievements);
      }
    });

    // Drawer selected-object bar (delegated)
    this.drawerSelectionBarEl.addEventListener('click', (e) => {
      const target = e.target as HTMLElement;
      if (target.closest('[data-sel-flip]')) {
        this.deps.onUiSound?.();
        this.deps.editor.flipSelected();
        this.deps.onEditorChanged?.();
      } else if (target.closest('[data-sel-remove]')) {
        this.deps.onUiSound?.();
        this.deps.editor.removeSelected();
        this.deps.onEditorChanged?.();
      } else if (target.closest('[data-sel-cancel]')) {
        this.deps.onUiSound?.();
        this.deps.editor.selectPlacingItem(null);
        this.deps.editor.selectObject(null);
        this.deps.onEditorChanged?.();
      }
    });

    // Drawer list actions (delegated: buy, place, apply theme/lighting/backdrop)
    this.drawerListEl.addEventListener('click', (e) => {
      const target = e.target as HTMLElement;

      const buyBtn = target.closest<HTMLButtonElement>('[data-d-buy]');
      if (buyBtn) {
        e.stopPropagation();
        const itemId = buyBtn.dataset.dBuy;
        if (!itemId || !this.lastProfile || this.buyingItemId) return;
        this.deps.onUiSound?.();
        this.buyingItemId = itemId;
        this.kDrawerList = '';
        void this.deps.editor
          .buyItem(itemId, this.lastProfile, this.deps.onBalanceChanged)
          .finally(() => {
            this.buyingItemId = null;
            this.kDrawerList = '';
            this.deps.onEditorChanged?.();
          });
        return;
      }

      const themeRow = target.closest<HTMLElement>('[data-d-theme]');
      if (themeRow?.dataset.dTheme) {
        this.deps.onUiSound?.();
        this.deps.editor.setDraftTheme(themeRow.dataset.dTheme);
        this.deps.onEditorChanged?.();
        return;
      }

      const lightingBtn = target.closest<HTMLButtonElement>('[data-d-lighting]');
      if (lightingBtn?.dataset.dLighting) {
        this.deps.onUiSound?.();
        this.deps.editor.setDraftLighting(lightingBtn.dataset.dLighting as BunkerRecord['lightingPreset']);
        this.deps.onEditorChanged?.();
        return;
      }

      const backdropBtn = target.closest<HTMLButtonElement>('[data-d-backdrop]');
      if (backdropBtn?.dataset.dBackdrop) {
        this.deps.onUiSound?.();
        this.deps.editor.setDraftBackdrop(backdropBtn.dataset.dBackdrop as BunkerRecord['backdropId']);
        this.deps.onEditorChanged?.();
        return;
      }

      const placeRow = target.closest<HTMLElement>('[data-d-place]');
      if (placeRow?.dataset.dPlace) {
        const itemId = placeRow.dataset.dPlace;
        this.deps.onUiSound?.();
        if (this.deps.editor.placingItemId === itemId) {
          this.deps.editor.selectPlacingItem(null);
        } else {
          this.deps.editor.selectPlacingItem(itemId);
        }
        this.deps.onEditorChanged?.();
      }
    });
  }

  private getAdjacentFloor(current: FloorId, dir: 1 | -1, unlockedFloors: readonly FloorId[]): FloorId | null {
    const ordered = BUNKER_FLOORS.map((f) => f.id); // [2, 1, -1]
    const idx = ordered.indexOf(current);
    if (idx < 0) return null;
    const step = dir === 1 ? -1 : 1;
    for (let i = idx + step; i >= 0 && i < ordered.length; i += step) {
      if (unlockedFloors.includes(ordered[i])) {
        return ordered[i];
      }
    }
    return null;
  }

  private resetDirtyKeys(): void {
    this.kTitle = '';
    this.kFloorBadge = '';
    this.kVisitors = '';
    this.kSpar = '';
    this.kOwnerBar = '';
    this.kRange = '';
    this.kElevator = '';
    this.kWeapon = '';
    this.kReload = '';
    this.kHp = '';
    this.kTouch = '';
    this.kInspect = '';
    this.kToast = '';
    this.kDrawerShell = '';
    this.kDrawerSelection = '';
    this.kDrawerList = '';
    this.kConfirm = '';
  }
}
