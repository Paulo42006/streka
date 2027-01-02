import {
  BUNKER_BACKDROP_MAP,
  BUNKER_DEFAULT_BACKDROP_ID,
  BUNKER_DEFAULT_LIGHTING_ID,
  BUNKER_DEFAULT_THEME_ID,
  BUNKER_FLOOR_MAP,
  BUNKER_LIGHTING_MAP,
  BUNKER_MAX_OBJECTS,
  BUNKER_SHAFT_W,
  BUNKER_SHAFT_X,
  BUNKER_THEME_MAP,
  getBunkerCatalogItem,
  getFloorAtWorldY,
  getFloorWorldY,
  type BunkerBackdropId,
  type BunkerCatalogItem,
  type BunkerLightingPresetId,
  type BunkerPlacedObject,
  type BunkerRecord,
  type FloorId,
} from '../data/bunkerCatalog';
import type { Profile } from '../data/storage';
import { buyBunkerItem, isCatalogItemUnlocked, saveBunker } from '../services/bunker';
import type { BunkerEditorSnapshot } from './bunkerTypes';

export interface BunkerPlacementGhost {
  x: number;
  y: number;
  valid: boolean;
  itemId: string;
}

export interface BunkerEditorDraftOverrides {
  objects: BunkerPlacedObject[];
  themeId: string;
  lightingPreset: BunkerLightingPresetId;
  backdropId: BunkerBackdropId;
  ghostWorldPos: BunkerPlacementGhost | null;
}

const MIN_PLACE_X = BUNKER_SHAFT_X + BUNKER_SHAFT_W + 4; // 152px — keeps left elevator shaft clear

function clonePlacedObject(obj: BunkerPlacedObject): BunkerPlacedObject {
  return {
    ...obj,
    ...(obj.meta ? { meta: { ...obj.meta } } : {}),
  };
}

function cloneBunkerRecord(bunker: BunkerRecord): BunkerRecord {
  return {
    ...bunker,
    unlockedFloors: [...bunker.unlockedFloors],
    ownedItems: [...bunker.ownedItems],
    objects: bunker.objects.map(clonePlacedObject),
    ...(bunker.ownerSummary ? { ownerSummary: { ...bunker.ownerSummary } } : {}),
    ...(bunker.viewerState ? { viewerState: { ...bunker.viewerState } } : {}),
  };
}

function objectsEqual(a: readonly BunkerPlacedObject[], b: readonly BunkerPlacedObject[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const oa = a[i];
    const ob = b[i];
    if (
      oa.uid !== ob.uid ||
      oa.itemId !== ob.itemId ||
      oa.floor !== ob.floor ||
      oa.x !== ob.x ||
      oa.y !== ob.y ||
      oa.width !== ob.width ||
      oa.height !== ob.height ||
      Boolean(oa.flipX) !== Boolean(ob.flipX) ||
      (oa.rotation ?? 0) !== (ob.rotation ?? 0)
    ) {
      return false;
    }
  }
  return true;
}

/**
 * Owner-only persistent Bunker editor state & canvas pointer/keyboard controller.
 * Operates on continuous 3-floor vertical world coordinates (0..1856) while storing
 * floor-local object coordinates for 100% backward compatibility.
 * Strictly disabled whenever `isOwner === false`.
 */
export class BunkerEditorController {
  editing = false;
  dirty = false;
  saving = false;
  snapToGrid = true;
  showHitboxes = false;
  readonly gridSize = 16;

  draftObjects: BunkerPlacedObject[] = [];
  draftThemeId: string = BUNKER_DEFAULT_THEME_ID;
  draftLighting: BunkerLightingPresetId = BUNKER_DEFAULT_LIGHTING_ID;
  draftBackdrop: BunkerBackdropId = BUNKER_DEFAULT_BACKDROP_ID;

  selectedUid: string | null = null;
  placingItemId: string | null = null;
  statusMsg = '';
  statusErr = false;

  private isOwner = false;
  private ownerLevel = 1;
  private unlockedAchievements: string[] = [];
  private savedBunker: BunkerRecord | null = null;
  private draftTitle = '';
  private draftBio = '';

  // Dragging & ghost preview state
  private draggingUid: string | null = null;
  private dragOffsetX = 0;
  private dragOffsetY = 0;
  private dragMoved = false;
  private ghostWorldPos: BunkerPlacementGhost | null = null;

  private uidSeq = 0;
  private onChange?: () => void;

  constructor(onChange?: () => void) {
    this.onChange = onChange;
  }

  setOnChange(cb: (() => void) | undefined): void {
    this.onChange = cb;
  }

  get ownerMode(): boolean {
    return this.isOwner;
  }

  get isDragging(): boolean {
    return this.draggingUid !== null;
  }

  getSavedBunker(): BunkerRecord | null {
    return this.savedBunker;
  }

  getOwnedItems(): readonly string[] {
    return this.savedBunker?.ownedItems ?? [];
  }

  getSelectedObject(): BunkerPlacedObject | null {
    if (!this.selectedUid) return null;
    return this.draftObjects.find((o) => o.uid === this.selectedUid) ?? null;
  }

  isFloorUnlocked(floor: FloorId): boolean {
    return Boolean(this.savedBunker?.unlockedFloors.includes(floor));
  }

  isItemUnlocked(item: BunkerCatalogItem): boolean {
    if (!this.savedBunker) return false;
    return isCatalogItemUnlocked(item, {
      ownedItems: this.savedBunker.ownedItems,
      unlockedAchievements: this.unlockedAchievements,
      level: this.ownerLevel,
    });
  }

  loadFromBunker(
    bunker: BunkerRecord,
    isOwner: boolean,
    unlockedAchievements: string[],
    ownerLevel: number,
  ): void {
    this.savedBunker = cloneBunkerRecord(bunker);
    this.isOwner = Boolean(isOwner);
    this.unlockedAchievements = [...unlockedAchievements];
    this.ownerLevel = Math.max(1, Math.floor(Number.isFinite(ownerLevel) ? ownerLevel : 1));

    this.draftObjects = this.savedBunker.objects.map(clonePlacedObject);
    this.draftThemeId = this.savedBunker.themeId || BUNKER_DEFAULT_THEME_ID;
    this.draftLighting = this.savedBunker.lightingPreset || BUNKER_DEFAULT_LIGHTING_ID;
    this.draftBackdrop = this.savedBunker.backdropId || BUNKER_DEFAULT_BACKDROP_ID;
    this.draftTitle = this.savedBunker.title || '';
    this.draftBio = this.savedBunker.bio || '';

    this.editing = false;
    this.dirty = false;
    this.saving = false;
    this.showHitboxes = false;
    this.selectedUid = null;
    this.placingItemId = null;
    this.draggingUid = null;
    this.dragMoved = false;
    this.ghostWorldPos = null;
    this.statusMsg = '';
    this.statusErr = false;

    this.notify();
  }

  /**
   * Updates base saved record (e.g. after remote layout update or floor unlock)
   * without clobbering unsaved local edits if owner is actively editing.
   */
  syncSavedBunker(bunker: BunkerRecord): void {
    const prev = this.savedBunker;
    this.savedBunker = cloneBunkerRecord(bunker);
    if (!this.dirty || !this.isOwner || !prev) {
      this.draftObjects = this.savedBunker.objects.map(clonePlacedObject);
      this.draftThemeId = this.savedBunker.themeId || BUNKER_DEFAULT_THEME_ID;
      this.draftLighting = this.savedBunker.lightingPreset || BUNKER_DEFAULT_LIGHTING_ID;
      this.draftBackdrop = this.savedBunker.backdropId || BUNKER_DEFAULT_BACKDROP_ID;
      this.draftTitle = this.savedBunker.title || '';
      this.draftBio = this.savedBunker.bio || '';
      this.dirty = false;
    }
    this.notify();
  }

  setEditing(on: boolean): void {
    if (!this.isOwner) {
      if (this.editing) {
        this.editing = false;
        this.notify();
      }
      return;
    }
    const next = Boolean(on);
    if (this.editing === next) return;
    this.editing = next;
    if (!next) {
      this.placingItemId = null;
      this.selectedUid = null;
      this.draggingUid = null;
      this.dragMoved = false;
      this.ghostWorldPos = null;
    }
    this.notify();
  }

  toggleEditing(): void {
    this.setEditing(!this.editing);
  }

  setSnapToGrid(on: boolean): void {
    const next = Boolean(on);
    if (this.snapToGrid === next) return;
    this.snapToGrid = next;
    this.notify();
  }

  setShowHitboxes(on: boolean): void {
    const next = Boolean(on);
    if (this.showHitboxes === next) return;
    this.showHitboxes = next;
    this.notify();
  }

  toggleShowHitboxes(): void {
    this.setShowHitboxes(!this.showHitboxes);
  }

  selectPlacingItem(itemId: string | null): void {
    if (!this.isOwner || !this.editing || !this.savedBunker) {
      this.placingItemId = null;
      this.ghostWorldPos = null;
      return;
    }
    if (!itemId) {
      this.placingItemId = null;
      this.ghostWorldPos = null;
      this.notify();
      return;
    }
    const item = getBunkerCatalogItem(itemId);
    if (!item || item.category === 'theme') {
      this.setStatus('Select a placeable item from the catalog.', true);
      return;
    }
    if (!this.isItemUnlocked(item)) {
      this.setStatus(
        item.unlockBy ? `${item.name} must be earned before placing.` : `Purchase ${item.name} first.`,
        true,
      );
      return;
    }
    this.placingItemId = item.id;
    this.selectedUid = null;
    this.draggingUid = null;
    this.dragMoved = false;
    this.ghostWorldPos = null;
    if (this.draftObjects.length >= BUNKER_MAX_OBJECTS) {
      this.setStatus(`Object cap reached (${BUNKER_MAX_OBJECTS}/${BUNKER_MAX_OBJECTS}). Remove an item first.`, true);
      return;
    }
    this.clearStatus();
    this.notify();
  }

  selectObject(uid: string | null): void {
    if (!this.isOwner || !this.editing) {
      this.selectedUid = null;
      this.draggingUid = null;
      return;
    }
    if (!uid) {
      this.selectedUid = null;
      this.draggingUid = null;
      this.notify();
      return;
    }
    const found = this.draftObjects.find((o) => o.uid === uid);
    this.selectedUid = found ? found.uid : null;
    if (found) {
      this.placingItemId = null;
      this.ghostWorldPos = null;
    }
    this.notify();
  }

  setDraftTheme(themeId: string): void {
    if (!this.isOwner || !this.savedBunker) return;
    const theme = BUNKER_THEME_MAP[themeId];
    const item = getBunkerCatalogItem(themeId);
    if (!theme || !item) {
      this.setStatus('Unknown Bunker theme.', true);
      return;
    }
    if (!theme.defaultUnlocked && !this.isItemUnlocked(item)) {
      this.setStatus(`Purchase ${theme.name} first.`, true);
      return;
    }
    this.draftThemeId = themeId;
    this.clearStatus();
    this.recomputeDirty();
    this.notify();
  }

  setDraftLighting(id: BunkerLightingPresetId): void {
    if (!this.isOwner || !this.savedBunker) return;
    if (!BUNKER_LIGHTING_MAP[id]) return;
    this.draftLighting = id;
    this.clearStatus();
    this.recomputeDirty();
    this.notify();
  }

  setDraftBackdrop(id: BunkerBackdropId): void {
    if (!this.isOwner || !this.savedBunker) return;
    if (!BUNKER_BACKDROP_MAP[id]) return;
    this.draftBackdrop = id;
    this.clearStatus();
    this.recomputeDirty();
    this.notify();
  }

  flipSelected(): void {
    if (!this.isOwner || !this.editing || !this.selectedUid) return;
    const obj = this.draftObjects.find((o) => o.uid === this.selectedUid);
    if (!obj) return;
    obj.flipX = !obj.flipX;
    this.clearStatus();
    this.recomputeDirty();
    this.notify();
  }

  removeSelected(): void {
    if (!this.isOwner || !this.editing || !this.selectedUid) return;
    const idx = this.draftObjects.findIndex((o) => o.uid === this.selectedUid);
    if (idx < 0) return;
    const [removed] = this.draftObjects.splice(idx, 1);
    this.selectedUid = null;
    this.draggingUid = null;
    this.dragMoved = false;
    const item = getBunkerCatalogItem(removed.itemId);
    this.recomputeDirty();
    this.setStatus(`${item?.name ?? 'Item'} returned to inventory.`, false);
  }

  handlePointerDown(worldX: number, worldY: number, _activeFloor: FloorId, button: number): boolean {
    if (!this.isOwner || !this.editing || !this.savedBunker) return false;

    // Right-click cancels placement or deselects
    if (button === 2) {
      if (this.placingItemId) {
        this.placingItemId = null;
        this.ghostWorldPos = null;
        this.clearStatus();
        this.notify();
        return true;
      }
      if (this.selectedUid) {
        this.selectedUid = null;
        this.draggingUid = null;
        this.dragMoved = false;
        this.notify();
        return true;
      }
      return false;
    }

    if (button !== 0) return false;

    const targetFloor = getFloorAtWorldY(worldY);
    const localY = worldY - getFloorWorldY(targetFloor);

    // Left-click while placing a catalog item
    if (this.placingItemId) {
      const item = getBunkerCatalogItem(this.placingItemId);
      if (!item || item.category === 'theme') {
        this.placingItemId = null;
        this.ghostWorldPos = null;
        this.notify();
        return true;
      }
      const check = this.validatePlacement(item, targetFloor);
      if (!check.valid) {
        this.setStatus(check.reason, true);
        return true;
      }

      const pos = this.clampObjectPos(
        worldX - item.width / 2,
        localY - item.height / 2,
        item.width,
        item.height,
        targetFloor,
      );

      const newObj: BunkerPlacedObject = {
        uid: this.generateUid(),
        itemId: item.id,
        floor: targetFloor,
        x: pos.x,
        y: pos.y,
        width: item.width,
        height: item.height,
      };

      this.draftObjects.push(newObj);
      this.dirty = true;
      this.selectedUid = newObj.uid;
      this.placingItemId = null;
      this.ghostWorldPos = null;
      this.draggingUid = null;
      this.clearStatus();
      this.notify();
      return true;
    }

    // Left-click without active placement: hit-test existing objects on the pointed floor (topmost first)
    for (let i = this.draftObjects.length - 1; i >= 0; i--) {
      const obj = this.draftObjects[i];
      if (obj.floor !== targetFloor) continue;
      const objLocalY = worldY - getFloorWorldY(obj.floor);
      if (
        worldX >= obj.x &&
        worldX <= obj.x + obj.width &&
        objLocalY >= obj.y &&
        objLocalY <= obj.y + obj.height
      ) {
        this.selectedUid = obj.uid;
        this.draggingUid = obj.uid;
        this.dragOffsetX = worldX - obj.x;
        this.dragOffsetY = objLocalY - obj.y;
        this.dragMoved = false;
        this.clearStatus();
        this.notify();
        return true;
      }
    }

    // Clicked empty space: deselect
    if (this.selectedUid !== null) {
      this.selectedUid = null;
      this.draggingUid = null;
      this.dragMoved = false;
      this.notify();
    }
    return false;
  }

  handlePointerMove(worldX: number, worldY: number, _activeFloor: FloorId): void {
    if (!this.isOwner || !this.editing || !this.savedBunker) return;

    const targetFloor = getFloorAtWorldY(worldY);

    if (this.draggingUid) {
      const obj = this.draftObjects.find((o) => o.uid === this.draggingUid);
      if (!obj) {
        this.draggingUid = null;
        return;
      }
      const item = getBunkerCatalogItem(obj.itemId);
      let destFloor: FloorId = obj.floor;
      if (targetFloor !== obj.floor) {
        const floorAllowed = !item || item.allowedFloors.includes(targetFloor);
        if (this.isFloorUnlocked(targetFloor) && floorAllowed) {
          destFloor = targetFloor;
        }
      }

      const localY = worldY - getFloorWorldY(destFloor);
      const pos = this.clampObjectPos(
        worldX - this.dragOffsetX,
        localY - this.dragOffsetY,
        obj.width,
        obj.height,
        destFloor,
      );
      if (destFloor !== obj.floor || pos.x !== obj.x || pos.y !== obj.y) {
        obj.floor = destFloor;
        obj.x = pos.x;
        obj.y = pos.y;
        this.dragMoved = true;
        this.dirty = true;
        this.notify();
      }
      return;
    }

    if (this.placingItemId) {
      const item = getBunkerCatalogItem(this.placingItemId);
      if (!item || item.category === 'theme') {
        this.ghostWorldPos = null;
        return;
      }
      const floorTopY = getFloorWorldY(targetFloor);
      const localY = worldY - floorTopY;
      const pos = this.clampObjectPos(
        worldX - item.width / 2,
        localY - item.height / 2,
        item.width,
        item.height,
        targetFloor,
      );
      const check = this.validatePlacement(item, targetFloor);
      const ghostX = pos.x;
      const ghostY = floorTopY + pos.y;
      const prev = this.ghostWorldPos;
      if (!prev || prev.x !== ghostX || prev.y !== ghostY || prev.valid !== check.valid || prev.itemId !== item.id) {
        this.ghostWorldPos = {
          x: ghostX,
          y: ghostY,
          valid: check.valid,
          itemId: item.id,
        };
        this.notify();
      }
    }
  }

  handlePointerUp(): void {
    if (!this.draggingUid) return;
    this.draggingUid = null;
    if (this.dragMoved) {
      this.recomputeDirty();
    }
    this.dragMoved = false;
    this.notify();
  }

  handleKeyDown(code: string): boolean {
    if (!this.isOwner || !this.editing) return false;
    if (code === 'KeyF') {
      if (this.selectedUid) {
        this.flipSelected();
        return true;
      }
      return false;
    }
    if (code === 'Delete' || code === 'Backspace') {
      if (this.selectedUid) {
        this.removeSelected();
        return true;
      }
      return false;
    }
    if (code === 'KeyG') {
      this.setSnapToGrid(!this.snapToGrid);
      this.setStatus(`Snap to Grid: ${this.snapToGrid ? 'ON (16px)' : 'OFF'}`, false);
      return true;
    }
    if (code === 'KeyH') {
      this.toggleShowHitboxes();
      this.setStatus(`Hitbox Debug Overlay: ${this.showHitboxes ? 'ON' : 'OFF'}`, false);
      return true;
    }
    if (code === 'Escape') {
      if (this.placingItemId) {
        this.selectPlacingItem(null);
        return true;
      }
      if (this.selectedUid) {
        this.selectObject(null);
        return true;
      }
      return false;
    }
    return false;
  }

  async save(onSaved?: (bunker: BunkerRecord) => void): Promise<boolean> {
    if (!this.isOwner || !this.savedBunker || this.saving) return false;

    this.saving = true;
    this.statusMsg = 'Saving layout...';
    this.statusErr = false;
    this.notify();

    try {
      const res = await saveBunker({
        themeId: this.draftThemeId,
        lightingPreset: this.draftLighting,
        backdropId: this.draftBackdrop,
        objects: this.draftObjects.map(clonePlacedObject),
        title: this.draftTitle,
        bio: this.draftBio,
      });

      const merged: BunkerRecord = {
        ...res.bunker,
        ownerSummary: res.bunker.ownerSummary ?? this.savedBunker.ownerSummary ?? null,
        viewerState: res.bunker.viewerState ?? this.savedBunker.viewerState,
      };
      this.savedBunker = cloneBunkerRecord(merged);
      this.draftObjects = this.savedBunker.objects.map(clonePlacedObject);
      this.draftThemeId = this.savedBunker.themeId;
      this.draftLighting = this.savedBunker.lightingPreset;
      this.draftBackdrop = this.savedBunker.backdropId;
      this.draftTitle = this.savedBunker.title;
      this.draftBio = this.savedBunker.bio;

      if (this.selectedUid && !this.draftObjects.some((o) => o.uid === this.selectedUid)) {
        this.selectedUid = null;
      }

      this.dirty = false;
      this.saving = false;
      this.statusMsg = 'Layout saved!';
      this.statusErr = false;
      onSaved?.(cloneBunkerRecord(this.savedBunker));
      this.notify();
      return true;
    } catch (err: unknown) {
      this.saving = false;
      this.statusMsg = err instanceof Error ? err.message : 'Failed to save Bunker layout.';
      this.statusErr = true;
      this.notify();
      return false;
    }
  }

  discard(): void {
    if (!this.savedBunker) return;
    this.draftObjects = this.savedBunker.objects.map(clonePlacedObject);
    this.draftThemeId = this.savedBunker.themeId || BUNKER_DEFAULT_THEME_ID;
    this.draftLighting = this.savedBunker.lightingPreset || BUNKER_DEFAULT_LIGHTING_ID;
    this.draftBackdrop = this.savedBunker.backdropId || BUNKER_DEFAULT_BACKDROP_ID;
    this.draftTitle = this.savedBunker.title || '';
    this.draftBio = this.savedBunker.bio || '';

    this.dirty = false;
    this.selectedUid = null;
    this.placingItemId = null;
    this.draggingUid = null;
    this.dragMoved = false;
    this.ghostWorldPos = null;
    this.statusMsg = 'Unsaved changes discarded.';
    this.statusErr = false;
    this.notify();
  }

  async buyItem(
    itemId: string,
    profile: Profile,
    onBalanceChanged?: (bal: number) => void,
  ): Promise<boolean> {
    if (!this.isOwner || !this.savedBunker) return false;
    if (profile.isGuest) {
      this.setStatus('Sign in with an account to purchase Bunker items.', true);
      return false;
    }
    const item = getBunkerCatalogItem(itemId);
    if (!item) {
      this.setStatus('Unknown catalog item.', true);
      return false;
    }
    if (item.unlockBy) {
      this.setStatus(`${item.name} is an earned trophy and cannot be bought with Strekas.`, true);
      return false;
    }
    if (this.savedBunker.ownedItems.includes(item.id) || item.price <= 0) {
      if (item.category === 'theme') this.setDraftTheme(item.id);
      else if (this.editing) this.selectPlacingItem(item.id);
      return true;
    }

    try {
      const res = await buyBunkerItem(item.id);

      // Update profile balance safely with defensive guard so a bad response never wipes balance
      if (typeof res.newBalance === 'number' && Number.isFinite(res.newBalance) && res.newBalance >= 0) {
        const prevCoins = Math.max(0, Math.round(Number(profile.data.coins) || 0));
        const safeBal =
          prevCoins > item.price && res.newBalance === 0
            ? Math.max(0, prevCoins - item.price)
            : Math.round(res.newBalance);
        profile.data.coins = safeBal;
        profile.save();
        onBalanceChanged?.(safeBal);
      }

      // Merge newly owned item(s) without overwriting unsaved draft layout
      const ownedSet = new Set<string>(this.savedBunker.ownedItems);
      if (Array.isArray(res.bunker?.ownedItems)) {
        for (const id of res.bunker.ownedItems) ownedSet.add(id);
      }
      ownedSet.add(item.id);
      this.savedBunker.ownedItems = Array.from(ownedSet);

      if (item.category === 'theme') {
        this.draftThemeId = item.id;
        this.recomputeDirty();
        this.setStatus(`Purchased & applied ${item.name}! Save Layout to persist.`, false);
      } else {
        if (this.editing) {
          this.placingItemId = item.id;
          this.selectedUid = null;
          this.ghostWorldPos = null;
        }
        this.setStatus(`Purchased ${item.name}! Click canvas to place.`, false);
      }
      return true;
    } catch (err: unknown) {
      this.setStatus(err instanceof Error ? err.message : 'Purchase failed.', true);
      return false;
    }
  }

  getSnapshot(): BunkerEditorSnapshot {
    return {
      editing: this.editing,
      dirty: this.dirty,
      saving: this.saving,
      snapToGrid: this.snapToGrid,
      showHitboxes: this.showHitboxes,
      gridSize: this.gridSize,
      selectedUid: this.selectedUid,
      placingItemId: this.placingItemId,
      objectCount: this.draftObjects.length,
      maxObjects: BUNKER_MAX_OBJECTS,
      draftThemeId: this.draftThemeId,
      draftLighting: this.draftLighting,
      draftBackdrop: this.draftBackdrop,
      statusMsg: this.statusMsg,
      statusErr: this.statusErr,
    };
  }

  getDraftOverrides(): BunkerEditorDraftOverrides {
    return {
      objects: this.draftObjects,
      themeId: this.draftThemeId,
      lightingPreset: this.draftLighting,
      backdropId: this.draftBackdrop,
      ghostWorldPos: this.ghostWorldPos,
    };
  }

  private validatePlacement(item: BunkerCatalogItem, targetFloor: FloorId): { valid: boolean; reason: string } {
    if (!this.isOwner || !this.savedBunker) {
      return { valid: false, reason: 'Only the Bunker owner can edit.' };
    }
    if (!this.isFloorUnlocked(targetFloor)) {
      const floorName = BUNKER_FLOOR_MAP[targetFloor]?.name ?? `Floor ${targetFloor}`;
      return { valid: false, reason: `${floorName} is locked — unlock it before placing items here.` };
    }
    if (!item.allowedFloors.includes(targetFloor)) {
      const floorName = BUNKER_FLOOR_MAP[targetFloor]?.name ?? `Floor ${targetFloor}`;
      return { valid: false, reason: `${item.name} cannot be placed on ${floorName}.` };
    }
    if (this.draftObjects.length >= BUNKER_MAX_OBJECTS) {
      return { valid: false, reason: `Object cap reached (${BUNKER_MAX_OBJECTS}/${BUNKER_MAX_OBJECTS}).` };
    }
    if (!this.isItemUnlocked(item)) {
      return { valid: false, reason: `${item.name} is not unlocked yet.` };
    }
    return { valid: true, reason: '' };
  }

  private clampObjectPos(
    rawX: number,
    rawY: number,
    width: number,
    height: number,
    floor: FloorId,
  ): { x: number; y: number } {
    const floorDef = BUNKER_FLOOR_MAP[floor];
    const minX = MIN_PLACE_X;
    const maxX = Math.max(minX, floorDef.width - width);
    const maxY = Math.max(0, floorDef.height - height);
    let x = Number.isFinite(rawX) ? rawX : minX;
    let y = Number.isFinite(rawY) ? rawY : 0;
    if (this.snapToGrid && this.gridSize > 1) {
      x = Math.round(x / this.gridSize) * this.gridSize;
      y = Math.round(y / this.gridSize) * this.gridSize;
    } else {
      x = Math.round(x);
      y = Math.round(y);
    }
    x = Math.max(minX, Math.min(maxX, x));
    y = Math.max(0, Math.min(maxY, y));
    return { x, y };
  }

  private recomputeDirty(): void {
    if (!this.savedBunker) {
      this.dirty = false;
      return;
    }
    this.dirty =
      this.draftThemeId !== this.savedBunker.themeId ||
      this.draftLighting !== this.savedBunker.lightingPreset ||
      this.draftBackdrop !== this.savedBunker.backdropId ||
      this.draftTitle !== this.savedBunker.title ||
      this.draftBio !== this.savedBunker.bio ||
      !objectsEqual(this.draftObjects, this.savedBunker.objects);
  }

  private generateUid(): string {
    this.uidSeq += 1;
    const rand = Math.random().toString(36).slice(2, 7);
    const uid = `bkr_${Date.now().toString(36)}_${this.uidSeq}_${rand}`;
    return uid.slice(0, 44);
  }

  private setStatus(msg: string, err: boolean): void {
    this.statusMsg = msg;
    this.statusErr = err;
    this.notify();
  }

  private clearStatus(): void {
    this.statusMsg = '';
    this.statusErr = false;
  }

  private notify(): void {
    this.onChange?.();
  }
}
