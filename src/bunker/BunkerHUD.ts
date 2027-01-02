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
import type { Profile } from '../data/storage';
import { WEAPONS } from '../entities/Weapon';
import { isCatalogItemUnlocked } from '../services/bunker';
import { strekasIconSvg } from '../ui/StrekasIcon';
import type { BunkerEditorController } from './BunkerEditorController';
import type { BunkerSceneHudSnapshot } from './bunkerTypes';

export interface BunkerHudDeps {
  editor: BunkerEditorController;
  onSwitchFloor: (floor: FloorId) => void;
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

const DRAWER_TABS: readonly { id: BunkerItemCategory; icon: string; label: string }[] = [
  { id: 'trophy', icon: '🏆', label: 'Trophies' },
  { id: 'sculpture', icon: '🗿', label: 'Sculptures' },
  { id: 'furniture', icon: '🛋', label: 'Furniture' },
  { id: 'weapon_rack', icon: '🔫', label: 'Weapons' },
  { id: 'shooting_range', icon: '🎯', label: 'Range' },
  { id: 'theme', icon: '🎨', label: 'Themes' },
];

const FLOOR_PILLS: readonly { id: FloorId; code: string; label: string }[] = [
  { id: 2, code: 'F+2', label: 'Upper' },
  { id: 1, code: 'F+1', label: 'Main' },
  { id: -1, code: 'F-1', label: 'Basement' },
];

function esc(raw: string): string {
  return raw.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function floorShortLabel(f: FloorId): string {
  return f === 2 ? 'F+2' : f === -1 ? 'F-1' : 'F+1';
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
 * Live 2D Bunker HUD Overlay (Phase 2).
 * Uses dirty-checked incremental DOM updates and zero CSS blur filters for 60 FPS over the canvas.
 */
export class BunkerHUD {
  private overlay: HTMLElement;
  private deps: BunkerHudDeps;

  private root: HTMLDivElement | null = null;
  private isCoarsePointer = false;

  // Persistent DOM references (updated incrementally)
  private titleEl!: HTMLElement;
  private ownerSubEl!: HTMLElement;
  private visitorsEl!: HTMLElement;
  private otherFloorsEl!: HTMLElement;
  private floorBtns = new Map<FloorId, HTMLButtonElement>();
  private sparBtn!: HTMLButtonElement;
  private ownerClusterEl!: HTMLElement;
  private buildBtn!: HTMLButtonElement;
  private unsavedWrapEl!: HTMLElement;
  private saveBtn!: HTMLButtonElement;
  private discardBtn!: HTMLButtonElement;

  // Top-right Shooting Range DPS widget
  private rangeCardEl!: HTMLElement;
  private rangeTotalEl!: HTMLElement;
  private rangeDpsEl!: HTMLElement;
  private rangeBestEl!: HTMLElement;
  private rangeHitsEl!: HTMLElement;
  private rangeBullEl!: HTMLElement;

  // Bottom-left Weapon, HP & Controls pill
  private weaponNameEl!: HTMLElement;
  private weaponAmmoEl!: HTMLElement;
  private hpWrapEl!: HTMLElement;
  private hpFillEl!: HTMLElement;
  private hpTextEl!: HTMLElement;
  private controlsHintEl!: HTMLElement;

  // Bottom-right / Mobile interact & elevator controls
  private interactBtn!: HTMLButtonElement;
  private interactLabelEl!: HTMLElement;
  private interactSubEl!: HTMLElement;
  private floorQuickWrapEl!: HTMLElement;
  private quickUpBtn!: HTMLButtonElement;
  private quickDownBtn!: HTMLButtonElement;

  // Centered/bottom Trophy & Sculpture Inspect card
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
  private drawerStatusEl!: HTMLElement;
  private drawerSelectionBarEl!: HTMLElement;
  private drawerTabsEl!: HTMLElement;
  private drawerListEl!: HTMLElement;

  // Unsaved exit confirmation modal
  private confirmModalEl!: HTMLElement;

  // Local UI state
  private activeCategory: BunkerItemCategory = 'trophy';
  private drawerCollapsed = false;
  private buyingItemId: string | null = null;
  private confirmExitOpen = false;
  private lastSnap: BunkerSceneHudSnapshot | null = null;
  private lastBunker: BunkerRecord | null = null;
  private lastProfile: Profile | null = null;
  private lastUnlockedAchievements: string[] = [];

  // Dirty-check keys so per-frame updates never thrash the DOM
  private kTitle = '';
  private kVisitors = '';
  private kFloors = '';
  private kSpar = '';
  private kOwnerBar = '';
  private kRange = '';
  private kWeapon = '';
  private kHp = '';
  private kControls = '';
  private kInteract = '';
  private kQuickFloors = '';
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
    this.buyingItemId = null;

    const root = document.createElement('div');
    root.className = 'bks-root';
    root.innerHTML = `
      <div class="bks-topbar" data-bks-interactive>
        <div class="bks-top-left">
          <div class="bks-brand">
            <span class="bks-title" data-bks-title>Bunker</span>
            <span class="bks-owner-sub" data-bks-owner-sub></span>
          </div>
          <div class="bks-visitors-pill" data-bks-visitors>👥 1 inside</div>
          <div class="bks-other-floors" data-bks-other-floors hidden></div>
        </div>

        <div class="bks-floor-switcher" role="group" aria-label="Bunker floors">
          ${FLOOR_PILLS.map(
            (f) => `<button type="button" class="bks-floor-btn" data-bks-floor="${f.id}">
              <span class="bks-floor-code">${f.code}</span>
              <span class="bks-floor-name">${f.label}</span>
            </button>`,
          ).join('')}
        </div>

        <div class="bks-top-right">
          <button type="button" class="bks-btn bks-spar-btn" data-bks-spar
            title="Friendly Sparring: Opt-in duel with other sparring players. Zero impact on ranked K/D, XP, achievements, or Strekas.">
            🕊 Safe Zone
          </button>

          <div class="bks-owner-cluster" data-bks-owner-cluster hidden>
            <button type="button" class="bks-btn bks-build-btn" data-bks-build>🛠 Build Mode</button>
            <div class="bks-unsaved-wrap" data-bks-unsaved hidden>
              <span class="bks-unsaved-badge">● Unsaved</span>
              <button type="button" class="bks-btn bks-save-btn" data-bks-save>💾 Save Layout</button>
              <button type="button" class="bks-btn bks-discard-btn" data-bks-discard>↩ Discard</button>
            </div>
          </div>

          <button type="button" class="bks-btn bks-exit-btn" data-bks-exit>← Exit Bunker</button>
        </div>
      </div>

      <div class="bks-range-card" data-bks-range data-bks-interactive hidden>
        <div class="bks-range-head">
          <span>🎯 SHOOTING RANGE</span>
          <button type="button" class="bks-mini-btn" data-bks-range-reset title="Reset range stats">Reset</button>
        </div>
        <div class="bks-range-grid">
          <div class="bks-stat"><span>Total DMG</span><b class="gold" data-r-total>0</b></div>
          <div class="bks-stat"><span>Rolling DPS</span><b class="cyan" data-r-dps>0</b></div>
          <div class="bks-stat"><span>Best Hit</span><b data-r-best>0</b></div>
          <div class="bks-stat"><span>Hits</span><b data-r-hits>0</b></div>
          <div class="bks-stat"><span>Bullseyes</span><b class="green" data-r-bull>0</b></div>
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
              <span class="bks-cap-label" data-d-cap-text>0 / ${BUNKER_MAX_OBJECTS} Placed</span>
              <div class="bks-cap-track"><i data-d-cap-fill style="width:0%"></i></div>
            </div>
            <button type="button" class="bks-mini-btn bks-snap-btn" data-d-snap title="Toggle 16px Snap-to-Grid (G)">Grid: ON</button>
          </div>
        </div>

        <div class="bks-drawer-body">
          <div class="bks-drawer-status" data-d-status hidden></div>
          <div class="bks-drawer-selection" data-d-selection hidden></div>
          <div class="bks-drawer-tabs" data-d-tabs>
            ${DRAWER_TABS.map(
              (t) => `<button type="button" class="bks-tab-btn" data-d-tab="${t.id}" title="${t.label}">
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

      <div class="bks-bottom-left" data-bks-interactive>
        <div class="bks-hp-bar" data-bks-hp-wrap hidden>
          <div class="bks-hp-track"><i data-bks-hp-fill style="width:100%"></i></div>
          <span class="bks-hp-text" data-bks-hp-text>100 / 100 HP</span>
        </div>
        <div class="bks-weapon-pill">
          <span class="bks-weapon-name" data-bks-weapon-name>Assault Rifle</span>
          <span class="bks-weapon-ammo" data-bks-weapon-ammo>30 / 30</span>
        </div>
        <div class="bks-controls-hint" data-bks-controls>
          A/D Move • W/Space Jump • LMB Shoot • E Interact • R Reload
        </div>
      </div>

      <div class="bks-actions" data-bks-interactive>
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
    this.ownerSubEl = root.querySelector('[data-bks-owner-sub]')!;
    this.visitorsEl = root.querySelector('[data-bks-visitors]')!;
    this.otherFloorsEl = root.querySelector('[data-bks-other-floors]')!;
    this.floorBtns.clear();
    root.querySelectorAll<HTMLButtonElement>('[data-bks-floor]').forEach((btn) => {
      const f = Number(btn.dataset.bksFloor) as FloorId;
      this.floorBtns.set(f, btn);
    });
    this.sparBtn = root.querySelector('[data-bks-spar]')!;
    this.ownerClusterEl = root.querySelector('[data-bks-owner-cluster]')!;
    this.buildBtn = root.querySelector('[data-bks-build]')!;
    this.unsavedWrapEl = root.querySelector('[data-bks-unsaved]')!;
    this.saveBtn = root.querySelector('[data-bks-save]')!;
    this.discardBtn = root.querySelector('[data-bks-discard]')!;

    this.rangeCardEl = root.querySelector('[data-bks-range]')!;
    this.rangeTotalEl = root.querySelector('[data-r-total]')!;
    this.rangeDpsEl = root.querySelector('[data-r-dps]')!;
    this.rangeBestEl = root.querySelector('[data-r-best]')!;
    this.rangeHitsEl = root.querySelector('[data-r-hits]')!;
    this.rangeBullEl = root.querySelector('[data-r-bull]')!;

    this.weaponNameEl = root.querySelector('[data-bks-weapon-name]')!;
    this.weaponAmmoEl = root.querySelector('[data-bks-weapon-ammo]')!;
    this.hpWrapEl = root.querySelector('[data-bks-hp-wrap]')!;
    this.hpFillEl = root.querySelector('[data-bks-hp-fill]')!;
    this.hpTextEl = root.querySelector('[data-bks-hp-text]')!;
    this.controlsHintEl = root.querySelector('[data-bks-controls]')!;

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
    this.floorBtns.clear();
    this.lastSnap = null;
    this.lastBunker = null;
    this.lastProfile = null;
    this.confirmExitOpen = false;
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

    // 1. Top bar: Title + owner callsign
    const displayTitle = snap.bunkerTitle || `${snap.ownerName}'s Bunker`;
    const kTitle = `${displayTitle}|${snap.ownerName}|${snap.ownerLevel}|${snap.isOwner ? 1 : 0}`;
    if (kTitle !== this.kTitle) {
      this.kTitle = kTitle;
      this.titleEl.textContent = displayTitle;
      this.ownerSubEl.textContent = `${snap.ownerName} • LV.${snap.ownerLevel}${snap.isOwner ? ' • OWNER' : ''}`;
    }

    // 2. Top bar: Visitors count & other floors pill
    const otherStr = snap.visitorsOnOtherFloors
      .filter((v) => v.count > 0)
      .map((v) => `${floorShortLabel(v.floor)}: ${v.count}`)
      .join(' • ');
    const kVisitors = `${snap.visitorCount}|${otherStr}`;
    if (kVisitors !== this.kVisitors) {
      this.kVisitors = kVisitors;
      this.visitorsEl.textContent = `👥 ${snap.visitorCount} inside`;
      if (otherStr) {
        this.otherFloorsEl.hidden = false;
        this.otherFloorsEl.textContent = otherStr;
      } else {
        this.otherFloorsEl.hidden = true;
      }
    }

    // 3. Top bar: Floor switcher pills
    const kFloors = `${snap.currentFloor}|${snap.unlockedFloors.join(',')}`;
    if (kFloors !== this.kFloors) {
      this.kFloors = kFloors;
      for (const f of FLOOR_PILLS) {
        const btn = this.floorBtns.get(f.id);
        if (!btn) continue;
        const unlocked = snap.unlockedFloors.includes(f.id);
        const active = snap.currentFloor === f.id;
        btn.disabled = !unlocked;
        btn.classList.toggle('active', active);
        btn.classList.toggle('locked', !unlocked);
        btn.title = unlocked ? `Switch to ${f.label} (${f.code})` : `${f.label} is locked`;
        const codeEl = btn.querySelector('.bks-floor-code');
        if (codeEl) codeEl.textContent = unlocked ? f.code : `🔒 ${f.code}`;
      }
    }

    // 4. Top bar: Sparring toggle
    const kSpar = snap.sparringEnabled ? '1' : '0';
    if (kSpar !== this.kSpar) {
      this.kSpar = kSpar;
      this.sparBtn.classList.toggle('sparring-on', snap.sparringEnabled);
      this.sparBtn.textContent = snap.sparringEnabled ? '⚔ Sparring ON' : '🕊 Safe Zone';
    }

    // 5. Top bar: Owner build / save / discard controls
    const ed = snap.editor;
    const kOwnerBar = `${snap.isOwner ? 1 : 0}|${ed.editing ? 1 : 0}|${ed.dirty ? 1 : 0}|${ed.saving ? 1 : 0}`;
    if (kOwnerBar !== this.kOwnerBar) {
      this.kOwnerBar = kOwnerBar;
      this.ownerClusterEl.hidden = !snap.isOwner;
      this.buildBtn.classList.toggle('active', ed.editing);
      this.buildBtn.textContent = ed.editing ? '🛠 Editing ON' : '🛠 Build Mode';
      this.unsavedWrapEl.hidden = !ed.dirty;
      this.saveBtn.disabled = ed.saving;
      this.discardBtn.disabled = ed.saving;
      this.saveBtn.textContent = ed.saving ? 'Saving...' : '💾 Save Layout';
    }

    // 6. Top-right Shooting Range DPS Card
    const rs = snap.rangeStats;
    const showRange = rs.shotsHit > 0;
    const kRange = showRange
      ? `1|${Math.round(rs.totalDamage)}|${Math.round(rs.rollingDps)}|${Math.round(rs.bestHit)}|${rs.shotsHit}|${rs.bullseyes}`
      : '0';
    if (kRange !== this.kRange) {
      this.kRange = kRange;
      this.rangeCardEl.hidden = !showRange;
      if (showRange) {
        this.rangeTotalEl.textContent = Math.round(rs.totalDamage).toLocaleString();
        this.rangeDpsEl.textContent = `${Math.round(rs.rollingDps).toLocaleString()}/s`;
        this.rangeBestEl.textContent = Math.round(rs.bestHit).toLocaleString();
        this.rangeHitsEl.textContent = rs.shotsHit.toLocaleString();
        this.rangeBullEl.textContent = rs.bullseyes.toLocaleString();
      }
    }

    // 7. Bottom-left Weapon & Controls Pill
    const wDef = WEAPONS[snap.equippedWeaponId];
    const wName = wDef?.name ?? snap.equippedWeaponId.toUpperCase();
    const isMelee = snap.equippedWeaponId === 'knife';
    const ammoText = isMelee
      ? 'MELEE'
      : snap.reloading
        ? 'RELOADING…'
        : `${snap.ammo} / ${snap.magSize}`;
    const kWeapon = `${wName}|${ammoText}|${snap.reloading ? 1 : 0}`;
    if (kWeapon !== this.kWeapon) {
      this.kWeapon = kWeapon;
      this.weaponNameEl.textContent = wName;
      this.weaponAmmoEl.textContent = ammoText;
      this.weaponAmmoEl.classList.toggle('reloading', snap.reloading);
    }

    const showHp = snap.sparringEnabled || !snap.localAlive || snap.localHp < snap.localMaxHp;
    const hpPct = snap.localMaxHp > 0 ? Math.max(0, Math.min(100, Math.round((snap.localHp / snap.localMaxHp) * 100))) : 100;
    const respawnRounded = snap.localAlive ? 0 : Math.ceil(snap.respawnSec * 10) / 10;
    const kHp = showHp ? `1|${hpPct}|${Math.ceil(snap.localHp)}|${snap.localMaxHp}|${snap.localAlive ? 1 : 0}|${respawnRounded}` : '0';
    if (kHp !== this.kHp) {
      this.kHp = kHp;
      this.hpWrapEl.hidden = !showHp;
      if (showHp) {
        this.hpFillEl.style.width = `${snap.localAlive ? hpPct : 0}%`;
        this.hpTextEl.textContent = snap.localAlive
          ? `${Math.max(0, Math.ceil(snap.localHp))} / ${snap.localMaxHp} HP`
          : `RESPAWNING IN ${respawnRounded.toFixed(1)}s`;
      }
    }

    const kControls = ed.editing ? 'edit' : 'play';
    if (kControls !== this.kControls) {
      this.kControls = kControls;
      this.controlsHintEl.textContent = ed.editing
        ? 'LMB Place / Drag • RMB Cancel • F Flip • Del Remove • G Grid Snap'
        : 'A/D Move • W/Space Jump • LMB Shoot • E Interact • R Reload';
    }

    // 8. Mobile / Touch Interact & Quick Elevator buttons
    const hint = snap.interactHint;
    const kInteract = hint ? `1|${hint.label}|${hint.sublabel ?? ''}` : '0';
    if (kInteract !== this.kInteract) {
      this.kInteract = kInteract;
      this.interactBtn.hidden = !hint;
      if (hint) {
        this.interactLabelEl.textContent = hint.label;
        this.interactSubEl.textContent = hint.sublabel ?? '';
        this.interactSubEl.hidden = !hint.sublabel;
      }
    }

    const nearElevator = hint?.kind === 'elevator_up' || hint?.kind === 'elevator_down';
    const showQuickFloors = !ed.editing && (this.isCoarsePointer || nearElevator);
    const upFloor = this.getAdjacentFloor(snap.currentFloor, 1, snap.unlockedFloors);
    const downFloor = this.getAdjacentFloor(snap.currentFloor, -1, snap.unlockedFloors);
    const kQuickFloors = `${showQuickFloors ? 1 : 0}|${upFloor ?? 'x'}|${downFloor ?? 'x'}`;
    if (kQuickFloors !== this.kQuickFloors) {
      this.kQuickFloors = kQuickFloors;
      this.floorQuickWrapEl.hidden = !showQuickFloors;
      if (showQuickFloors) {
        this.quickUpBtn.disabled = upFloor === null;
        this.quickUpBtn.textContent = upFloor !== null ? `▲ ${floorShortLabel(upFloor)}` : '▲ Top';
        this.quickDownBtn.disabled = downFloor === null;
        this.quickDownBtn.textContent = downFloor !== null ? `▼ ${floorShortLabel(downFloor)}` : '▼ Bottom';
      }
    }

    // 9. Trophy / Sculpture Inspect Card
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

    // 10. Toast notification
    const kToast = snap.toast ? `${snap.toast.kind}|${snap.toast.text}` : '';
    if (kToast !== this.kToast) {
      this.kToast = kToast;
      this.toastEl.hidden = !snap.toast;
      if (snap.toast) {
        this.toastEl.className = `bks-toast ${snap.toast.kind}`;
        this.toastEl.textContent = snap.toast.text;
      }
    }

    // 11. Owner Build Mode Inventory Drawer
    this.updateDrawer(snap, bunker, profile, unlockedAchievements);

    // 12. Exit Confirm Modal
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
      ? `1|${this.drawerCollapsed ? 1 : 0}|${ed.objectCount}|${ed.maxObjects}|${ed.snapToGrid ? 1 : 0}|${coins}|${ed.statusErr ? 1 : 0}|${ed.statusMsg}|${this.activeCategory}`
      : '0';

    if (kShell !== this.kDrawerShell) {
      this.kDrawerShell = kShell;
      this.drawerEl.hidden = !showDrawer;
      if (showDrawer) {
        this.drawerEl.classList.toggle('collapsed', this.drawerCollapsed);
        this.drawerCollapseBtn.textContent = this.drawerCollapsed ? '▶' : '◀';
        this.drawerCollapseBtn.title = this.drawerCollapsed ? 'Expand drawer' : 'Collapse drawer';
        this.drawerCapTextEl.textContent = `${ed.objectCount} / ${ed.maxObjects} Placed`;
        const capPct = Math.min(100, Math.round((ed.objectCount / Math.max(1, ed.maxObjects)) * 100));
        this.drawerCapFillEl.style.width = `${capPct}%`;
        this.drawerCapFillEl.classList.toggle('near-cap', ed.objectCount >= ed.maxObjects - 5);
        this.drawerCoinsEl.innerHTML = `${strekasIconSvg(13)} <span>${coins.toLocaleString()}</span>`;
        this.drawerSnapBtn.classList.toggle('on', ed.snapToGrid);
        this.drawerSnapBtn.textContent = ed.snapToGrid ? 'Grid: ON' : 'Grid: OFF';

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

    // Selected-object / active-placement bar
    const selObj = ed.selectedUid ? this.deps.editor.getSelectedObject() : null;
    const selItem = selObj ? getBunkerCatalogItem(selObj.itemId) : null;
    const placingItem = ed.placingItemId ? getBunkerCatalogItem(ed.placingItemId) : null;
    const kSel = selObj
      ? `sel|${selObj.uid}|${selObj.flipX ? 1 : 0}|${selItem?.name ?? ''}`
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
          </div>
          <div class="bks-sel-btns">
            <button type="button" class="bks-mini-btn" data-sel-flip>Flip [F]</button>
            <button type="button" class="bks-mini-btn danger" data-sel-remove>Remove [Del]</button>
            <button type="button" class="bks-mini-btn" data-sel-cancel>Cancel</button>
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

    // Sort unlocked/earned items first, then locked items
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
        let statusClass = unlocked ? 'unlocked' : 'locked';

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
          actionHtml = `<span class="bks-item-badge owned">${isPlacing ? 'PLACING' : 'OWNED'}</span>`;
        } else {
          const canAfford = coins >= item.price;
          actionHtml = `<button type="button" class="bks-buy-btn ${canAfford ? '' : 'cant-afford'}" data-d-buy="${esc(item.id)}" ${isBuying ? 'disabled' : ''}>
            ${isBuying ? 'Buying…' : `Buy ${strekasIconSvg(11)} ${item.price.toLocaleString()}`}
          </button>`;
        }

        const floorHint = !floorAllowed
          ? `<span class="bks-floor-warn">Only ${item.allowedFloors.map(floorShortLabel).join('/')}</span>`
          : '';

        const clickable = unlocked && floorAllowed && !capReached;

        return `
          <div class="bks-item-row ${statusClass} ${isPlacing ? 'placing' : ''} ${!floorAllowed ? 'wrong-floor' : ''}"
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

  private bindStaticEvents(root: HTMLElement): void {
    // Floor switcher
    this.floorBtns.forEach((btn, floorId) => {
      btn.addEventListener('click', () => {
        if (btn.disabled) return;
        this.deps.onUiSound?.();
        this.deps.onSwitchFloor(floorId);
      });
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
      this.deps.editor.toggleEditing();
      this.deps.onEditorChanged?.();
    });

    // Save Layout
    this.saveBtn.addEventListener('click', () => {
      this.deps.onUiSound?.();
      void this.deps.editor.save((saved) => {
        this.deps.onLayoutSaved?.(saved);
      }).finally(() => {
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
      void this.deps.editor.save((saved) => {
        this.deps.onLayoutSaved?.(saved);
      }).then((ok) => {
        this.deps.onEditorChanged?.();
        if (ok) {
          this.confirmExitOpen = false;
          this.confirmModalEl.hidden = true;
          this.deps.onExitBunker();
        } else {
          this.confirmExitOpen = false;
          this.confirmModalEl.hidden = true;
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

    // Mobile / Touch interact button
    this.interactBtn.addEventListener('click', () => {
      this.deps.onUiSound?.();
      this.deps.onTriggerInteract();
    });

    // Quick Up / Down floor buttons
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
    // Ordered top-to-bottom: 2 -> 1 -> -1 (BUNKER_FLOORS is sorted top to bottom)
    const ordered = BUNKER_FLOORS.map((f) => f.id); // [2, 1, -1]
    const idx = ordered.indexOf(current);
    if (idx < 0) return null;
    // dir === 1 means go UP (smaller index in [2, 1, -1]); dir === -1 means go DOWN (larger index)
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
    this.kVisitors = '';
    this.kFloors = '';
    this.kSpar = '';
    this.kOwnerBar = '';
    this.kRange = '';
    this.kWeapon = '';
    this.kHp = '';
    this.kControls = '';
    this.kInteract = '';
    this.kQuickFloors = '';
    this.kInspect = '';
    this.kToast = '';
    this.kDrawerShell = '';
    this.kDrawerSelection = '';
    this.kDrawerList = '';
    this.kConfirm = '';
  }
}
