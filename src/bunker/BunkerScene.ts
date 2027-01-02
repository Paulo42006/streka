import { ACHIEVEMENT_MAP } from '../data/achievements';
import {
  BUNKER_CATALOG_MAP,
  BUNKER_DEFAULT_BACKDROP_ID,
  BUNKER_DEFAULT_LIGHTING_ID,
  BUNKER_DEFAULT_THEME_ID,
  BUNKER_FLOOR_MAP,
  BUNKER_LIGHTING_MAP,
  BUNKER_LIGHTING_PRESETS,
  BUNKER_MAX_OBJECTS,
  BUNKER_RANK_TIERS,
  type BunkerBackdropId,
  type BunkerCatalogItem,
  type BunkerLightingPresetId,
  type BunkerPlacedObject,
  type BunkerRecord,
  type FloorId,
} from '../data/bunkerCatalog';
import { getKit } from '../data/kits';
import { DEFAULT_SKIN, type SkinLoadout } from '../data/skins';
import type { Profile } from '../data/storage';
import type { AudioSys } from '../core/Audio';
import { Camera } from '../core/Camera';
import { raycast, segCircle, segRect, type Rect, type Solid } from '../core/Physics';
import { clamp, emptyCommand, rand, type GameEvent, type PlayerCommand, type WeaponId } from '../core/types';
import { computePose, Stickman, type CollisionMap } from '../entities/Stickman';
import { WEAPONS, WeaponState } from '../entities/Weapon';
import {
  renderBunkerWorld,
  type BunkerBlastRing,
  type BunkerFloatingNumber,
  type BunkerGhostPreview,
  type BunkerMuzzleFlash,
  type BunkerRangePropVisual,
  type BunkerRenderCharacter,
  type BunkerSpark,
  type BunkerTracer,
} from './BunkerRenderer';
import type {
  BunkerEditorSnapshot,
  BunkerEnterRequest,
  BunkerInspectInfo,
  BunkerInteractHint,
  BunkerRangeStats,
  BunkerRemoteShotPacket,
  BunkerRemoteStatePacket,
  BunkerSceneHudSnapshot,
  BunkerSparDamagedPacket,
  BunkerSparHitPacket,
  BunkerVisitorInfo,
} from './bunkerTypes';

// ============================================================================
// TYPES & INTERNAL RUNTIME STRUCTURES
// ============================================================================

export interface BunkerSceneDeps {
  profile: Profile;
  audio: AudioSys;
  getViewport: () => { cssW: number; cssH: number };
  onHudUpdate?: (snap: BunkerSceneHudSnapshot) => void;
  onLocalStateSync?: (pkt: BunkerRemoteStatePacket) => void;
  onLocalShot?: (pkt: BunkerRemoteShotPacket) => void;
  onSparHit?: (pkt: BunkerSparHitPacket) => void;
  onExitRequested?: () => void;
  onLightSwitchCycle?: (nextLighting: BunkerLightingPresetId) => void;
}

export interface BunkerEditorOverrides {
  objects?: BunkerPlacedObject[];
  themeId?: string;
  lightingPreset?: BunkerLightingPresetId;
  backdropId?: BunkerBackdropId;
  ghostWorldPos?: BunkerGhostPreview | null;
}

export interface BunkerMouseInput {
  x: number;
  y: number;
  down: boolean;
  pressed: boolean;
  wheel: number;
}

interface RangePropRuntime extends BunkerRangePropVisual {
  uid: string;
  itemId: string;
  wobbleVel: number;
  phase: number;
  hp: number;
  resetTimer: number;
  respawnTimer: number;
  bounceCd: number;
}

interface RemoteVisitorRuntime {
  info: BunkerVisitorInfo;
  stickman: Stickman;
  targetX: number;
  targetY: number;
  targetVx: number;
  targetVy: number;
  targetAim: number;
  targetFacing: number;
  floor: FloorId;
  sparring: boolean;
  hasPacket: boolean;
}

interface DamageWindowSample {
  at: number;
  damage: number;
}

const ELEVATOR_SPAWN_X = 182;
const ELEVATOR_INTERACT_MAX_X = 185;
const BARREL_MAX_HP = 45;
const BARREL_RESPAWN_SEC = 4.0;
const POPPER_RESET_SEC = 2.2;
const SPAR_RESPAWN_SEC = 1.8;
const DPS_WINDOW_SEC = 4.0;

function defaultEditorSnapshot(bunker?: BunkerRecord): BunkerEditorSnapshot {
  return {
    editing: false,
    dirty: false,
    saving: false,
    snapToGrid: true,
    gridSize: 16,
    selectedUid: null,
    placingItemId: null,
    objectCount: bunker?.objects.length ?? 0,
    maxObjects: BUNKER_MAX_OBJECTS,
    draftThemeId: bunker?.themeId ?? BUNKER_DEFAULT_THEME_ID,
    draftLighting: bunker?.lightingPreset ?? BUNKER_DEFAULT_LIGHTING_ID,
    draftBackdrop: bunker?.backdropId ?? BUNKER_DEFAULT_BACKDROP_ID,
    statusMsg: '',
    statusErr: false,
  };
}

function emptyRangeStats(): BunkerRangeStats {
  return {
    shotsHit: 0,
    totalDamage: 0,
    rollingDps: 0,
    bestHit: 0,
    bullseyes: 0,
    targetsDowned: 0,
    lastHitAt: 0,
  };
}

function fallbackBunker(): BunkerRecord {
  return {
    userId: '',
    title: 'Tactical Bunker',
    bio: '',
    unlockedFloors: [1],
    themeId: BUNKER_DEFAULT_THEME_ID,
    lightingPreset: BUNKER_DEFAULT_LIGHTING_ID,
    backdropId: BUNKER_DEFAULT_BACKDROP_ID,
    ownedItems: [BUNKER_DEFAULT_THEME_ID],
    objects: [],
    views: 0,
    likes: 0,
    updatedAt: '',
  };
}

// ============================================================================
// BUNKER SCENE RUNTIME
// ============================================================================

export class BunkerScene {
  private deps: BunkerSceneDeps;
  private active = false;
  private time = 0;

  private bunker: BunkerRecord = fallbackBunker();
  private ownerName = 'Operative';
  private ownerLevel = 1;
  private isOwner = false;
  private ownerSkin: SkinLoadout = { ...DEFAULT_SKIN };
  private localSocketId: string | null = null;

  private currentFloor: FloorId = 1;
  private localLightingOverride: BunkerLightingPresetId | null = null;
  private jukeboxPlaying = false;
  private jukeboxBeatT = 0;

  private localPlayer: Stickman;
  private sparringEnabled = false;
  private localRespawnT = 0;
  private wasGroundedBeforeMove = true;
  private preMoveVy = 0;
  private lastDownTapAt = -99;

  private camera = new Camera();
  private lastPxW = 1280;
  private lastPxH = 720;
  private lastCssW = 1280;
  private lastCssH = 720;

  // Collision & prop state for current floor
  private moveSolids: Solid[] = [];
  private bulletSolids: Solid[] = [];
  private solidToObjectUid = new Map<Solid, string>();
  private collisionMap: CollisionMap = { solids: [], ladders: [] };
  private rangeProps = new Map<string, RangePropRuntime>();
  private lastObjectsSig = '';

  // Combat & visual effects
  private tracers: BunkerTracer[] = [];
  private muzzleFlashes: BunkerMuzzleFlash[] = [];
  private sparks: BunkerSpark[] = [];
  private blastRings: BunkerBlastRing[] = [];
  private floatingNumbers: BunkerFloatingNumber[] = [];

  // Shooting range analytics (strictly local, zero ranked impact)
  private rangeStats: BunkerRangeStats = emptyRangeStats();
  private dpsSamples: DamageWindowSample[] = [];

  // Interaction & UI state
  private interactHint: BunkerInteractHint | null = null;
  private inspecting: BunkerInspectInfo | null = null;
  private toast: { text: string; kind: 'info' | 'ok' | 'err'; ttl: number } | null = null;

  // Editor bridge
  private editorSnapshot: BunkerEditorSnapshot = defaultEditorSnapshot();
  private editorOverrides: BunkerEditorOverrides = {};

  // Remote visitors
  private visitors = new Map<string, RemoteVisitorRuntime>();
  private stateSyncTimer = 0;
  private hudEmitTimer = 0;

  constructor(deps: BunkerSceneDeps) {
    this.deps = deps;
    const kit = getKit(deps.profile.data.kit);
    this.localPlayer = new Stickman(
      0,
      deps.profile.data.name || 'Operative',
      0,
      false,
      { ...deps.profile.data.equipped },
      kit,
    );
  }

  // ==========================================================================
  // LIFECYCLE
  // ==========================================================================

  enter(req: BunkerEnterRequest): void {
    this.active = true;
    this.time = 0;
    this.bunker = {
      ...req.bunker,
      unlockedFloors: [...req.bunker.unlockedFloors],
      ownedItems: [...req.bunker.ownedItems],
      objects: req.bunker.objects.map((o) => ({ ...o })),
    };
    this.ownerName = req.ownerName || req.bunker.ownerSummary?.username || 'Operative';
    this.ownerLevel = Math.max(1, req.ownerLevel || req.bunker.ownerSummary?.level || 1);
    this.isOwner = Boolean(req.isOwner);
    this.ownerSkin = req.isOwner ? { ...this.deps.profile.data.equipped } : { ...DEFAULT_SKIN };

    this.currentFloor = 1;
    this.localLightingOverride = null;
    this.jukeboxPlaying = false;
    this.sparringEnabled = false;
    this.localRespawnT = 0;
    this.inspecting = null;
    this.interactHint = null;
    this.toast = null;

    this.editorSnapshot = defaultEditorSnapshot(this.bunker);
    this.editorOverrides = {};

    this.tracers.length = 0;
    this.muzzleFlashes.length = 0;
    this.sparks.length = 0;
    this.blastRings.length = 0;
    this.floatingNumbers.length = 0;
    this.visitors.clear();
    this.resetRangeStats();

    // Initialize local player Stickman from current profile kit & skin
    const kit = getKit(this.deps.profile.data.kit);
    this.localPlayer = new Stickman(
      0,
      this.deps.profile.data.name || 'Operative',
      0,
      false,
      { ...this.deps.profile.data.equipped },
      kit,
    );
    const floorDef = BUNKER_FLOOR_MAP[this.currentFloor];
    this.localPlayer.spawn(ELEVATOR_SPAWN_X, floorDef.height);
    this.localPlayer.spawnProtect = 0;
    this.localPlayer.grenades = 0;
    this.localPlayer.smokeGrenades = 0;
    this.refillLocalAmmo(false);

    // Snap camera immediately to local player
    const vp = this.deps.getViewport();
    this.syncCameraViewport(vp.cssW, vp.cssH, vp.cssW, vp.cssH);
    this.camera.x = clamp(this.localPlayer.x + 120, this.camera.viewW / 2, Math.max(this.camera.viewW / 2, floorDef.width - this.camera.viewW / 2));
    this.camera.y = floorDef.height * 0.5;

    this.lastObjectsSig = '';
    this.rebuildFloorState();
    this.emitHudNow();
    this.emitLocalStateNow();
  }

  exit(): void {
    this.active = false;
    this.jukeboxPlaying = false;
    this.inspecting = null;
    this.interactHint = null;
    this.toast = null;
    this.visitors.clear();
    this.tracers.length = 0;
    this.muzzleFlashes.length = 0;
    this.sparks.length = 0;
    this.blastRings.length = 0;
    this.floatingNumbers.length = 0;
    this.rangeProps.clear();
  }

  // ==========================================================================
  // FLOOR TRAVERSAL & PUBLIC GETTERS / EDITOR BRIDGE
  // ==========================================================================

  getCurrentFloor(): FloorId {
    return this.currentFloor;
  }

  getBunker(): BunkerRecord {
    return this.bunker;
  }

  getActiveObjectsOnFloor(floor: FloorId): BunkerPlacedObject[] {
    const src = this.getActiveAllObjects();
    return src.filter((o) => o.floor === floor);
  }

  applyLayoutUpdate(bunker: BunkerRecord): void {
    this.bunker = {
      ...bunker,
      unlockedFloors: [...bunker.unlockedFloors],
      ownedItems: [...bunker.ownedItems],
      objects: bunker.objects.map((o) => ({ ...o })),
    };
    this.localLightingOverride = null;
    if (!this.bunker.unlockedFloors.includes(this.currentFloor)) {
      this.currentFloor = 1;
      const fd = BUNKER_FLOOR_MAP[1];
      this.localPlayer.x = ELEVATOR_SPAWN_X;
      this.localPlayer.y = fd.height;
      this.localPlayer.vx = 0;
      this.localPlayer.vy = 0;
    }
    this.lastObjectsSig = '';
    this.rebuildFloorState();
    this.emitHudNow();
  }

  setEditorBridge(snapshot: BunkerEditorSnapshot, overrides?: BunkerEditorOverrides): void {
    const wasEditing = this.editorSnapshot.editing;
    this.editorSnapshot = { ...snapshot };
    this.editorOverrides = overrides ? { ...overrides } : {};
    if (overrides?.lightingPreset) {
      this.localLightingOverride = null;
    }
    if (snapshot.editing && !wasEditing) {
      this.inspecting = null;
    }
    this.syncObjectsIfChanged();
  }

  switchFloor(targetFloor: FloorId): boolean {
    if (!this.bunker.unlockedFloors.includes(targetFloor)) {
      const fName = BUNKER_FLOOR_MAP[targetFloor]?.name ?? `Floor ${targetFloor}`;
      this.showToast(`${fName} is locked — unlock it in the Bunker menu.`, 'err');
      this.deps.audio.dry();
      return false;
    }
    if (targetFloor === this.currentFloor) return true;

    this.currentFloor = targetFloor;
    const fd = BUNKER_FLOOR_MAP[targetFloor];
    this.localPlayer.x = ELEVATOR_SPAWN_X;
    this.localPlayer.y = fd.height;
    this.localPlayer.vx = 0;
    this.localPlayer.vy = 0;
    this.localPlayer.grounded = true;
    this.localPlayer.jumpsUsed = 0;
    this.localPlayer.onWall = 0;
    this.localPlayer.rolling = false;
    this.localPlayer.backSim.reset();
    this.inspecting = null;

    this.tracers.length = 0;
    this.muzzleFlashes.length = 0;
    this.sparks.length = 0;
    this.blastRings.length = 0;
    this.floatingNumbers.length = 0;

    this.lastObjectsSig = '';
    this.rebuildFloorState();
    this.deps.audio.ui();
    this.deps.audio.whoosh(0.25, 0);
    this.showToast(`Arrived at ${fd.name}`, 'info');
    this.emitLocalStateNow();
    this.emitHudNow();
    return true;
  }

  screenToWorld(cssX: number, cssY: number): { x: number; y: number } {
    const vp = this.deps.getViewport();
    const cw = Math.max(1, vp.cssW || this.lastCssW);
    const ch = Math.max(1, vp.cssH || this.lastCssH);
    const px = (cssX / cw) * this.lastPxW;
    const py = (cssY / ch) * this.lastPxH;
    return {
      x: this.camera.left + px / this.camera.zoom,
      y: this.camera.top + py / this.camera.zoom,
    };
  }

  resetRangeStats(): void {
    this.rangeStats = emptyRangeStats();
    this.dpsSamples.length = 0;
    this.emitHudNow();
  }

  triggerInteract(): void {
    if (!this.active || this.editorSnapshot.editing) return;
    if (this.inspecting) {
      this.closeInspect();
      return;
    }
    const hint = this.interactHint;
    if (!hint) return;

    switch (hint.kind) {
      case 'elevator_up':
      case 'elevator_down': {
        if (hint.targetFloor !== undefined) {
          this.switchFloor(hint.targetFloor);
        } else {
          this.showToast('Adjacent floors are locked — unlock them in the Bunker menu.', 'err');
          this.deps.audio.dry();
        }
        break;
      }

      case 'weapon_rack': {
        const wid = hint.item?.weaponId;
        if (!wid || !WEAPONS[wid]) return;
        this.equipBunkerWeapon(wid);
        break;
      }

      case 'ammo': {
        this.refillLocalAmmo(true);
        break;
      }

      case 'light_switch': {
        const cur = this.getActiveLighting();
        const idx = BUNKER_LIGHTING_PRESETS.findIndex((p) => p.id === cur);
        const next = BUNKER_LIGHTING_PRESETS[(idx + 1) % BUNKER_LIGHTING_PRESETS.length];
        this.localLightingOverride = next.id;
        this.deps.audio.ui();
        this.deps.onLightSwitchCycle?.(next.id);
        this.showToast(`Lighting: ${next.name}`, 'info');
        this.emitHudNow();
        break;
      }

      case 'jukebox': {
        this.jukeboxPlaying = !this.jukeboxPlaying;
        this.jukeboxBeatT = 0;
        if (this.jukeboxPlaying) {
          this.deps.audio.gunTierUp();
          this.showToast('Jukebox: Synth Radio ON', 'ok');
        } else {
          this.deps.audio.ui();
          this.showToast('Jukebox: OFF', 'info');
        }
        break;
      }

      case 'inspect': {
        if (hint.obj && hint.item) {
          if (
            hint.item.category === 'trophy' ||
            hint.item.category === 'sculpture' ||
            hint.item.interactionKind === 'inspect_trophy' ||
            hint.item.interactionKind === 'inspect_statue'
          ) {
            this.openInspect(hint.obj, hint.item);
          } else {
            this.interactFlavorProp(hint.item);
          }
        }
        break;
      }
    }
  }

  closeInspect(): void {
    if (!this.inspecting) return;
    this.inspecting = null;
    this.deps.audio.ui();
    this.emitHudNow();
  }

  showToast(text: string, kind: 'info' | 'ok' | 'err' = 'info'): void {
    this.toast = { text, kind, ttl: 2.8 };
    this.emitHudNow();
  }

  setLocalSocketId(socketId: string | null): void {
    this.localSocketId = socketId;
    if (socketId && this.visitors.has(socketId)) {
      this.visitors.delete(socketId);
    }
  }

  // ==========================================================================
  // REAL-TIME VISITORS & NO-STAKES FRIENDLY SPARRING
  // ==========================================================================

  setVisitors(list: BunkerVisitorInfo[]): void {
    const keep = new Set<string>();
    for (const v of list) {
      if (this.localSocketId && v.socketId === this.localSocketId) continue;
      if (v.isOwner && v.skin) {
        this.ownerSkin = { ...v.skin };
      }
      keep.add(v.socketId);
      const existing = this.visitors.get(v.socketId);
      if (existing) {
        existing.info = { ...v };
        existing.floor = v.floor;
        existing.sparring = v.sparring;
        existing.stickman.skin = { ...v.skin };
        existing.stickman.name = v.callsign;
        existing.stickman.isAdmin = Boolean(v.isAdmin);
      } else {
        this.visitors.set(v.socketId, this.createVisitorRuntime(v));
      }
    }
    for (const sid of this.visitors.keys()) {
      if (!keep.has(sid)) this.visitors.delete(sid);
    }
    this.emitHudNow();
  }

  onVisitorJoined(v: BunkerVisitorInfo): void {
    if (this.localSocketId && v.socketId === this.localSocketId) return;
    if (v.isOwner && v.skin) {
      this.ownerSkin = { ...v.skin };
    }
    this.visitors.set(v.socketId, this.createVisitorRuntime(v));
    this.showToast(`${v.callsign} entered the Bunker`, 'info');
    this.emitHudNow();
  }

  onVisitorLeft(socketId: string): void {
    const existing = this.visitors.get(socketId);
    if (!existing) return;
    this.visitors.delete(socketId);
    this.showToast(`${existing.info.callsign} left the Bunker`, 'info');
    this.emitHudNow();
  }

  onRemoteState(pkt: BunkerRemoteStatePacket): void {
    if (this.localSocketId && pkt.socketId === this.localSocketId) return;
    const v = this.visitors.get(pkt.socketId);
    if (!v) return;
    v.floor = pkt.floor;
    v.sparring = pkt.sparring;
    v.targetX = pkt.x;
    v.targetY = pkt.y;
    v.targetVx = pkt.vx;
    v.targetVy = pkt.vy;
    v.targetAim = pkt.aim;
    v.targetFacing = pkt.facing >= 0 ? 1 : -1;

    const s = v.stickman;
    if (!v.hasPacket) {
      s.x = pkt.x;
      s.y = pkt.y;
      v.hasPacket = true;
    }
    s.crouching = pkt.crouching;
    s.grounded = pkt.grounded;
    s.h = pkt.crouching ? 32 : 60;
    s.rolling = pkt.rollT > 0;
    s.rollT = pkt.rollT;
    s.hp = pkt.hp;
    s.alive = pkt.alive;
    if (s.weapon.def.id !== pkt.weaponId && WEAPONS[pkt.weaponId]) {
      s.weapons[0] = new WeaponState(pkt.weaponId);
      s.slot = 0;
    }
  }

  onRemoteShot(pkt: BunkerRemoteShotPacket): void {
    if (this.localSocketId && pkt.socketId === this.localSocketId) return;
    if (pkt.floor !== this.currentFloor) return;
    const wid: WeaponId = WEAPONS[pkt.weaponId] ? pkt.weaponId : 'ar';
    const def = WEAPONS[wid];
    const v = this.visitors.get(pkt.socketId);
    if (v) {
      v.stickman.recoil = Math.min(1.1, v.stickman.recoil + 0.55);
    }

    const endX = pkt.x + Math.cos(pkt.angle) * Math.min(def.range, 960);
    const endY = pkt.y + Math.sin(pkt.angle) * Math.min(def.range, 960);
    const wallHit = raycast(this.bulletSolids, pkt.x, pkt.y, endX, endY);
    const hx = wallHit ? wallHit.x : endX;
    const hy = wallHit ? wallHit.y : endY;

    this.spawnTracer(pkt.x, pkt.y, hx, hy, wid);
    this.spawnMuzzleFlash(pkt.x, pkt.y, pkt.angle, wid);
    if (wallHit) this.spawnSparks(hx, hy, wallHit.nx, wallHit.ny, 4, '#facc15');

    const dx = pkt.x - this.localPlayer.x;
    const pan = clamp(dx / 600, -0.85, 0.85);
    const vol = clamp(1 - Math.abs(dx) / 1400, 0.15, 0.65);
    this.deps.audio.shot(wid, vol, pan);
  }

  onRemoteSparState(socketId: string, enabled: boolean): void {
    if (this.localSocketId && socketId === this.localSocketId) {
      this.sparringEnabled = enabled;
      this.emitHudNow();
      return;
    }
    const v = this.visitors.get(socketId);
    if (!v) return;
    v.sparring = enabled;
    v.info.sparring = enabled;
    this.emitHudNow();
  }

  onRemoteSparDamaged(pkt: BunkerSparDamagedPacket): void {
    // Check if damage is on another visitor we can visually flash
    const targetVisitor = this.visitors.get(pkt.targetSocketId);
    if (targetVisitor) {
      targetVisitor.stickman.flash = 0.25;
      if (targetVisitor.floor === this.currentFloor) {
        const cy = targetVisitor.stickman.y - targetVisitor.stickman.h * 0.6;
        this.spawnSparks(targetVisitor.stickman.x, cy, pkt.dirX, pkt.dirY, pkt.headshot ? 10 : 6, pkt.headshot ? '#facc15' : '#ef4444');
      }
      return;
    }

    // Otherwise, if this targets the local player (and local sparring is ON)
    if (!this.sparringEnabled || !this.localPlayer.alive) return;
    if (this.localSocketId && pkt.targetSocketId !== this.localSocketId) return;

    const dmg = clamp(Math.round(pkt.damage), 1, 260);
    this.localPlayer.hp = Math.max(0, this.localPlayer.hp - dmg);
    this.localPlayer.lastHitTime = this.localPlayer.time;
    this.localPlayer.flash = 0.25;
    this.localPlayer.vx += pkt.dirX * 140;
    this.localPlayer.vy += pkt.dirY * 60 - 40;
    this.camera.kick(pkt.dirX, pkt.dirY, 2.2);
    this.deps.audio.flesh(0.65, 0);

    const cy = this.localPlayer.y - this.localPlayer.h * 0.6;
    this.spawnSparks(this.localPlayer.x, cy, pkt.dirX, pkt.dirY, pkt.headshot ? 12 : 7, '#ef4444');
    this.spawnDamageNumber(
      this.localPlayer.x,
      this.localPlayer.y - this.localPlayer.h - 10,
      `-${dmg}`,
      pkt.headshot ? '#facc15' : '#f87171',
      pkt.headshot,
    );

    if (this.localPlayer.hp <= 0) {
      this.localPlayer.alive = false;
      this.localRespawnT = SPAR_RESPAWN_SEC;
      this.deps.audio.kill();
      this.spawnSparks(this.localPlayer.x, cy, 0, -1, 18, '#f87171');
      this.showToast(`Tagged by ${pkt.attackerName || 'Sparring Partner'}! Respawning...`, 'info');
      this.emitLocalStateNow();
    }
    this.emitHudNow();
  }

  setLocalSparring(enabled: boolean): void {
    const next = Boolean(enabled);
    if (this.sparringEnabled === next) return;
    this.sparringEnabled = next;
    this.deps.audio.ui();
    this.showToast(
      next
        ? 'Friendly Sparring ON — no ranked K/D, XP, or Strekas impact'
        : 'Safe Zone ON — friendly sparring disabled',
      next ? 'info' : 'ok',
    );
    this.emitLocalStateNow();
    this.emitHudNow();
  }

  // ==========================================================================
  // MAIN SIMULATION LOOP
  // ==========================================================================

  update(
    rawDt: number,
    keys: ReadonlySet<string>,
    pressed: ReadonlySet<string>,
    mouse: BunkerMouseInput,
  ): void {
    if (!this.active) return;
    const dt = clamp(rawDt, 0.001, 0.05);
    this.time += dt;

    // Keep floor solids/range props synced if editor mutated objects
    this.syncObjectsIfChanged();

    // Update toast TTL
    if (this.toast) {
      this.toast.ttl -= dt;
      if (this.toast.ttl <= 0) {
        this.toast = null;
        this.emitHudNow();
      }
    }

    // Handle Escape to close inspect modal (or request exit if nothing open & not editing)
    if (pressed.has('Escape')) {
      if (this.inspecting) {
        this.closeInspect();
      } else if (!this.editorSnapshot.editing) {
        this.deps.onExitRequested?.();
      }
    }

    const editing = this.editorSnapshot.editing;
    const floorDef = BUNKER_FLOOR_MAP[this.currentFloor];

    // Respawn countdown if knocked out during friendly sparring
    if (!this.localPlayer.alive) {
      this.localRespawnT = Math.max(0, this.localRespawnT - dt);
      if (this.localRespawnT <= 0) {
        this.localPlayer.alive = true;
        this.localPlayer.hp = this.localPlayer.maxHp;
        this.localPlayer.x = ELEVATOR_SPAWN_X;
        this.localPlayer.y = floorDef.height;
        this.localPlayer.vx = 0;
        this.localPlayer.vy = 0;
        this.localPlayer.flash = 0;
        this.deps.audio.ui();
        this.emitLocalStateNow();
        this.emitHudNow();
      }
    }

    // Update local player movement & controls
    const aimWorld = this.screenToWorld(mouse.x, mouse.y);
    if (this.localPlayer.alive) {
      let consumedJumpForElevator = false;

      // Quick elevator traversal with ArrowUp/ArrowDown or W/S when inside elevator alcove
      if (!editing && !this.inspecting && this.localPlayer.x <= 156 && this.localPlayer.y > floorDef.height - 210) {
        const upFloor: FloorId | null = this.currentFloor === -1 ? 1 : this.currentFloor === 1 ? 2 : null;
        const downFloor: FloorId | null = this.currentFloor === 2 ? 1 : this.currentFloor === 1 ? -1 : null;

        if (
          upFloor !== null &&
          (pressed.has('ArrowUp') ||
            (pressed.has('KeyW') &&
              this.localPlayer.x <= 138 &&
              this.localPlayer.grounded &&
              this.bunker.unlockedFloors.includes(upFloor)))
        ) {
          if (this.switchFloor(upFloor)) {
            consumedJumpForElevator = true;
          }
        } else if (
          downFloor !== null &&
          this.localPlayer.grounded &&
          (pressed.has('ArrowDown') || (pressed.has('KeyS') && this.localPlayer.x <= 138))
        ) {
          this.switchFloor(downFloor);
        }
      }

      const cmd = this.buildLocalCommand(keys, pressed, mouse, aimWorld, editing || this.inspecting !== null, consumedJumpForElevator);

      // Handle weapon slot switching (1/2/3 or scroll wheel)
      if (cmd.switchSlot >= 0 && cmd.switchSlot <= 2) {
        this.localPlayer.switchTo(cmd.switchSlot, (ev) => this.handleStickmanEvent(ev));
      }

      // Reload (R) — also allows reloading power weapons in Bunker for endless testing!
      if (cmd.reload && !this.localPlayer.weapon.isMelee) {
        const w = this.localPlayer.weapon;
        if (!w.reloading && w.ammo < w.def.mag) {
          if (w.reserve <= 0) w.reserve = Math.max(w.def.mag * 4, 24);
          w.reloading = true;
          w.reloadT = Math.max(0.85, w.def.reload || 1.25);
          this.deps.audio.reload(w.reloadT, w.def.id);
        }
      }

      this.wasGroundedBeforeMove = this.localPlayer.grounded;
      this.preMoveVy = this.localPlayer.vy;

      this.localPlayer.update(cmd, dt, this.collisionMap, (ev) => this.handleStickmanEvent(ev));
      this.localPlayer.updateWeapons(dt, (ev) => this.handleStickmanEvent(ev));
      this.localPlayer.stepVisualAnim(dt);
      const localPose = computePose(this.localPlayer.poseInput());
      this.localPlayer.backSim.step(
        this.localPlayer.skin.backGear,
        localPose.neck,
        localPose.hip,
        this.localPlayer.facing,
        this.localPlayer.vx,
        this.localPlayer.vy,
        this.localPlayer.time,
        dt,
        {
          rolling: this.localPlayer.rolling,
          recoil: this.localPlayer.visualRecoil,
          squash: this.localPlayer.visualSquash,
        },
      );

      // Check bouncy furniture (Beds & Trampolines)
      this.checkBouncyProps(cmd.jump);

      // Firing (strictly suppressed in Build Mode or while inspecting)
      if (!editing && !this.inspecting) {
        const w = this.localPlayer.weapon;
        const wantFire = w.def.auto ? cmd.fire : cmd.firePressed;
        if (wantFire && this.localPlayer.canFire() && w.cooldown <= 0 && !w.reloading) {
          this.fireLocalWeapon();
        }
      }

      // [E] Interact
      if (!editing && pressed.has('KeyE')) {
        this.triggerInteract();
      }
    }

    // Update interactive hint
    this.interactHint = editing ? null : this.computeInteractHint();

    // Update shooting-range props (moving rail, wobble springs, popper reset, barrel respawn, bed flex)
    this.updateRangeProps(dt);

    // Update rolling DPS window
    this.updateRollingDps();

    // Update remote visitors interpolation & animation
    this.updateRemoteVisitors(dt);

    // Update particles / tracers / floating damage numbers
    this.updateFx(dt);

    // Subtle jukebox rhythm synth chime pulse when active
    if (this.jukeboxPlaying) {
      this.jukeboxBeatT -= dt;
      if (this.jukeboxBeatT <= 0) {
        this.jukeboxBeatT = 1.6;
        this.deps.audio.broadcastChime();
      }
    }

    // Update follow camera
    this.updateCamera(dt, aimWorld, editing);

    // Throttled local state network sync (~25 Hz)
    this.stateSyncTimer -= dt;
    if (this.stateSyncTimer <= 0) {
      this.stateSyncTimer = 0.04;
      this.emitLocalStateNow();
    }

    // Throttled HUD snapshot notification (~20 Hz)
    this.hudEmitTimer -= dt;
    if (this.hudEmitTimer <= 0) {
      this.hudEmitTimer = 0.05;
      this.emitHudNow();
    }
  }

  // ==========================================================================
  // RENDER
  // ==========================================================================

  render(ctx: CanvasRenderingContext2D, cssW: number, cssH: number): void {
    if (!this.active) return;

    const pxW = ctx.canvas.width || Math.max(1, Math.round(cssW));
    const pxH = ctx.canvas.height || Math.max(1, Math.round(cssH));
    this.syncCameraViewport(pxW, pxH, cssW, cssH);

    ctx.save();
    this.camera.apply(ctx);

    const characters: BunkerRenderCharacter[] = [];
    for (const rv of this.visitors.values()) {
      if (rv.floor !== this.currentFloor) continue;
      characters.push({
        stickman: rv.stickman,
        isLocal: false,
        sparring: rv.sparring,
        isOwner: rv.info.isOwner,
      });
    }
    characters.push({
      stickman: this.localPlayer,
      isLocal: true,
      sparring: this.sparringEnabled,
      isOwner: this.isOwner,
    });

    const floorDef = BUNKER_FLOOR_MAP[this.currentFloor];
    const nearElevator =
      this.localPlayer.alive &&
      this.localPlayer.x < ELEVATOR_INTERACT_MAX_X &&
      this.localPlayer.y > floorDef.height - 210;

    renderBunkerWorld(ctx, {
      time: this.time,
      floor: this.currentFloor,
      unlockedFloors: this.bunker.unlockedFloors,
      themeId: this.getActiveThemeId(),
      lightingPreset: this.getActiveLighting(),
      backdropId: this.getActiveBackdrop(),
      objects: this.getActiveObjectsOnFloor(this.currentFloor),
      rangeProps: this.rangeProps,
      characters,
      ownerSkin: this.ownerSkin,
      jukeboxPlaying: this.jukeboxPlaying,
      nearElevator,
      tracers: this.tracers,
      muzzleFlashes: this.muzzleFlashes,
      sparks: this.sparks,
      blastRings: this.blastRings,
      floatingNumbers: this.floatingNumbers,
      interactHint: this.interactHint,
      editor: this.editorSnapshot,
      ghostPreview: this.editorOverrides.ghostWorldPos ?? null,
      cameraLeft: this.camera.left,
      cameraTop: this.camera.top,
      viewW: this.camera.viewW,
      viewH: this.camera.viewH,
    });

    ctx.restore();
  }

  getHudSnapshot(): BunkerSceneHudSnapshot {
    const otherMap = new Map<FloorId, number>();
    for (const rv of this.visitors.values()) {
      if (rv.floor !== this.currentFloor) {
        otherMap.set(rv.floor, (otherMap.get(rv.floor) ?? 0) + 1);
      }
    }
    const visitorsOnOtherFloors: { floor: FloorId; count: number }[] = [];
    for (const [floor, count] of otherMap.entries()) {
      visitorsOnOtherFloors.push({ floor, count });
    }

    const w = this.localPlayer.weapon;
    return {
      ownerUserId: this.bunker.userId,
      ownerName: this.ownerName,
      ownerLevel: this.ownerLevel,
      bunkerTitle: this.bunker.title || `${this.ownerName}'s Bunker`,
      isOwner: this.isOwner,
      currentFloor: this.currentFloor,
      unlockedFloors: [...this.bunker.unlockedFloors],
      visitorCount: 1 + this.visitors.size,
      visitorsOnOtherFloors,
      sparringEnabled: this.sparringEnabled,
      localHp: Math.ceil(this.localPlayer.hp),
      localMaxHp: this.localPlayer.maxHp,
      localAlive: this.localPlayer.alive,
      respawnSec: Number(this.localRespawnT.toFixed(1)),
      equippedWeaponId: w.def.id,
      ammo: w.isMelee ? 0 : w.ammo,
      magSize: w.isMelee ? 0 : w.def.mag,
      reloading: w.reloading,
      rangeStats: { ...this.rangeStats },
      interactHint: this.interactHint ? { ...this.interactHint } : null,
      inspecting: this.inspecting ? { ...this.inspecting } : null,
      editor: { ...this.editorSnapshot },
      toast: this.toast ? { text: this.toast.text, kind: this.toast.kind } : null,
    };
  }

  // ==========================================================================
  // INTERNAL HELPERS: INPUT, PHYSICS & PROPS
  // ==========================================================================

  private buildLocalCommand(
    keys: ReadonlySet<string>,
    pressed: ReadonlySet<string>,
    mouse: BunkerMouseInput,
    aimWorld: { x: number; y: number },
    suppressCombat: boolean,
    consumedJumpForElevator: boolean,
  ): PlayerCommand {
    const cmd = emptyCommand();
    const left = keys.has('KeyA') || keys.has('ArrowLeft');
    const right = keys.has('KeyD') || keys.has('ArrowRight');
    cmd.moveX = (right ? 1 : 0) - (left ? 1 : 0);
    cmd.up = keys.has('KeyW') || keys.has('ArrowUp');
    cmd.down = keys.has('KeyS') || keys.has('ArrowDown');

    const downEdge = pressed.has('KeyS') || pressed.has('ArrowDown');
    if (downEdge) {
      if (this.time - this.lastDownTapAt <= 0.28) {
        cmd.dropDown = true;
        this.lastDownTapAt = -99;
      } else {
        this.lastDownTapAt = this.time;
      }
    }

    const spaceEdge = pressed.has('Space');
    const upEdge = pressed.has('KeyW') || pressed.has('ArrowUp');
    cmd.jump = !consumedJumpForElevator && (spaceEdge || upEdge);
    cmd.upPressed = !consumedJumpForElevator && upEdge;
    cmd.jumpHeld = keys.has('Space') || keys.has('KeyW') || keys.has('ArrowUp');
    cmd.spaceHeld = keys.has('Space');
    cmd.roll = pressed.has('ShiftLeft') || pressed.has('ShiftRight');

    cmd.aimX = aimWorld.x;
    cmd.aimY = aimWorld.y;

    if (!suppressCombat) {
      cmd.fire = mouse.down;
      cmd.firePressed = mouse.pressed;
      cmd.reload = pressed.has('KeyR');
      if (pressed.has('Digit1')) cmd.switchSlot = 0;
      else if (pressed.has('Digit2')) cmd.switchSlot = 1;
      else if (pressed.has('Digit3')) cmd.switchSlot = 2;
      else if (mouse.wheel !== 0) {
        const cur = this.localPlayer.slot <= 2 ? this.localPlayer.slot : 0;
        cmd.switchSlot = (cur + (mouse.wheel > 0 ? 1 : 2)) % 3;
      }
    }

    return cmd;
  }

  private handleStickmanEvent(ev: GameEvent): void {
    switch (ev.type) {
      case 'jump':
        this.deps.audio.whoosh(ev.double ? 0.28 : 0.2, 0);
        break;
      case 'roll':
        this.deps.audio.whoosh(0.32, 0);
        break;
      case 'land':
        this.deps.audio.thud(clamp(ev.speed / 1100, 0.12, 0.45), 0);
        break;
      case 'reload':
        this.deps.audio.ui();
        break;
      case 'switch':
        this.deps.audio.ui();
        break;
    }
  }

  private checkBouncyProps(jumpPressed: boolean): void {
    const p = this.localPlayer;
    const objs = this.getActiveObjectsOnFloor(this.currentFloor);

    for (const obj of objs) {
      const item = BUNKER_CATALOG_MAP[obj.itemId];
      if (!item) continue;
      if (item.interactionKind !== 'bounce_high' && item.interactionKind !== 'bounce_soft') continue;

      const prop = this.rangeProps.get(obj.uid);
      if (prop && prop.bounceCd > 0) continue;

      const inX = p.x >= obj.x - 4 && p.x <= obj.x + obj.width + 4;
      if (!inX) continue;

      if (item.interactionKind === 'bounce_high') {
        // High kinetic trampoline bounce (vy = -940) on landing OR stepping onto pad
        const onPadY = p.y >= obj.y + 4 && p.y <= obj.y + obj.height + 6;
        if (onPadY && p.vy >= -20) {
          p.vy = -940;
          p.grounded = false;
          p.jumpsUsed = 1;
          p.jumpCut = true;
          p.visualSquash = -0.28;
          if (prop) {
            prop.bounceFlex = 1.0;
            prop.bounceCd = 0.14;
          }
          this.spawnSparks(p.x, obj.y + 12, 0, -1, 10, '#22d3ee');
          this.deps.audio.whoosh(0.55, 0);
          this.deps.audio.ui();
          return;
        }
      } else if (item.interactionKind === 'bounce_soft') {
        // Soft mattress bounce when landing from a jump OR pressing jump while standing on the bed
        const landedOnBed =
          p.grounded &&
          p.ground !== null &&
          this.solidToObjectUid.get(p.ground) === obj.uid &&
          ((!this.wasGroundedBeforeMove && this.preMoveVy > 150) || jumpPressed);
        if (landedOnBed) {
          const impulse = Number(item.styleMeta?.bounceImpulse) || 540;
          p.vy = -impulse;
          p.grounded = false;
          p.jumpsUsed = 1;
          p.jumpCut = true;
          p.visualSquash = -0.18;
          if (prop) {
            prop.bounceFlex = 1.0;
            prop.bounceCd = 0.14;
          }
          this.deps.audio.thud(0.32, 0);
          return;
        }
      }
    }
  }

  private equipBunkerWeapon(wid: WeaponId): void {
    if (wid === 'knife') {
      this.localPlayer.slot = 2;
      this.localPlayer.switchT = 0.15;
    } else {
      const ws = new WeaponState(wid);
      ws.ammo = ws.def.mag;
      ws.reserve = Math.max(ws.def.reserve, ws.def.mag * 8, 40);
      this.localPlayer.weapons[0] = ws;
      this.localPlayer.slot = 0;
      this.localPlayer.switchT = ws.def.draw * 0.6;
    }
    this.deps.audio.reload(0.65, wid);
    this.showToast(`Equipped ${WEAPONS[wid].name} (Bunker Range)`, 'ok');
    this.emitLocalStateNow();
    this.emitHudNow();
  }

  private refillLocalAmmo(notify: boolean): void {
    for (const w of this.localPlayer.weapons) {
      if (w.isMelee) continue;
      w.ammo = w.def.mag;
      w.reserve = Math.max(w.def.reserve, w.def.mag * 8, 40);
      w.cancelReload();
    }
    if (notify) {
      this.deps.audio.coin();
      this.showToast('All magazines refilled!', 'ok');
      this.emitHudNow();
    }
  }

  private openInspect(obj: BunkerPlacedObject, item: BunkerCatalogItem): void {
    let earnedLabel = item.category === 'sculpture' ? 'Bunker Sculpture' : 'Catalog Item';
    let earnedDetail =
      item.price > 0
        ? `Available in Bunker Catalog for ${item.price.toLocaleString()} Strekas.`
        : 'Starter Bunker Item.';

    if (item.unlockBy?.type === 'achievement') {
      const ach = ACHIEVEMENT_MAP.get(item.unlockBy.id);
      earnedLabel = 'Earned Achievement Trophy (0 Strekas)';
      earnedDetail = ach
        ? `Achievement: ${ach.title} — ${ach.description}`
        : `Unlocked by achievement: ${item.unlockBy.id}`;
    } else if (item.unlockBy?.type === 'rank') {
      const tier = BUNKER_RANK_TIERS.find((t) => t.id === item.unlockBy?.id);
      const minLv = item.unlockBy.minLevel;
      earnedLabel = `${tier ? tier.name : 'Rank'} Trophy (0 Strekas)`;
      earnedDetail = `Earned automatically upon reaching Career Level ${minLv}.`;
    }

    this.inspecting = {
      obj: { ...obj },
      item,
      earnedLabel,
      earnedDetail,
    };
    this.deps.audio.ui();
    this.emitHudNow();
  }

  private interactFlavorProp(item: BunkerCatalogItem): void {
    switch (item.interactionKind) {
      case 'vending_machine':
        this.deps.audio.coin();
        this.showToast('Dispensed an ice-cold Nitro-Cola!', 'ok');
        break;
      case 'arcade':
        this.deps.audio.gunTierUp();
        this.showToast('STREKA Arcade — Insert Coin!', 'info');
        break;
      case 'safe':
        this.deps.audio.ui();
        this.showToast('Armored Strekas Vault — Triple-locked & secure.', 'info');
        break;
      case 'gaming_pc':
        this.deps.audio.ui();
        this.showToast('Pro Gaming Rig humming at locked 240 FPS.', 'info');
        break;
      case 'war_table':
        this.deps.audio.broadcastChime();
        this.showToast('Holographic War Table scanning Streka arenas...', 'info');
        break;
      case 'mannequin':
        this.deps.audio.ui();
        this.showToast(`Displaying ${this.ownerName}'s tactical loadout.`, 'info');
        break;
      default:
        this.deps.audio.ui();
        this.showToast(item.name, 'info');
        break;
    }
  }

  private computeInteractHint(): BunkerInteractHint | null {
    const p = this.localPlayer;
    if (!p.alive) return null;
    const pc = p.center();
    const objs = this.getActiveObjectsOnFloor(this.currentFloor);

    let bestHint: BunkerInteractHint | null = null;
    let bestDistSq = Infinity;

    for (const obj of objs) {
      const item = BUNKER_CATALOG_MAP[obj.itemId];
      if (!item || !item.interactive) continue;
      if (
        item.interactionKind === 'bounce_soft' ||
        item.interactionKind === 'bounce_high' ||
        item.interactionKind === 'target_static' ||
        item.interactionKind === 'target_moving' ||
        item.interactionKind === 'dps_dummy' ||
        item.interactionKind === 'target_popper' ||
        item.interactionKind === 'explosive_barrel'
      ) {
        continue;
      }

      // Expanded AABB reach test
      const pad = 34;
      if (
        pc.x < obj.x - pad ||
        pc.x > obj.x + obj.width + pad ||
        pc.y < obj.y - pad ||
        pc.y > obj.y + obj.height + pad
      ) {
        continue;
      }

      const ox = obj.x + obj.width / 2;
      const oy = obj.y + obj.height / 2;
      const dSq = (pc.x - ox) * (pc.x - ox) + (pc.y - oy) * (pc.y - oy);
      if (dSq >= bestDistSq) continue;
      bestDistSq = dSq;

      const worldX = ox;
      const worldY = obj.y;

      if (item.category === 'weapon_rack' && item.weaponId) {
        bestHint = {
          kind: 'weapon_rack',
          label: `Equip ${WEAPONS[item.weaponId].name}`,
          sublabel: 'Free Range Test Weapon',
          worldX,
          worldY,
          obj,
          item,
        };
      } else if (item.interactionKind === 'ammo_crate') {
        bestHint = {
          kind: 'ammo',
          label: 'Refill Ammo',
          sublabel: 'Instant Full Magazines',
          worldX,
          worldY,
          obj,
          item,
        };
      } else if (item.interactionKind === 'light_switch') {
        const curName = BUNKER_LIGHTING_MAP[this.getActiveLighting()]?.name ?? 'Lighting';
        bestHint = {
          kind: 'light_switch',
          label: 'Switch Lighting',
          sublabel: `Active: ${curName}`,
          worldX,
          worldY,
          obj,
          item,
        };
      } else if (item.interactionKind === 'jukebox') {
        bestHint = {
          kind: 'jukebox',
          label: this.jukeboxPlaying ? 'Stop Jukebox' : 'Play Jukebox',
          sublabel: 'Bunker Synth Radio',
          worldX,
          worldY,
          obj,
          item,
        };
      } else {
        bestHint = {
          kind: 'inspect',
          label: item.category === 'trophy' || item.category === 'sculpture' ? `Inspect ${item.name}` : `Use ${item.name}`,
          sublabel: item.unlockBy ? 'View Earned Condition' : undefined,
          worldX,
          worldY,
          obj,
          item,
        };
      }
    }

    if (bestHint) return bestHint;

    // Elevator shaft proximity prompt
    const fd = BUNKER_FLOOR_MAP[this.currentFloor];
    if (p.x < ELEVATOR_INTERACT_MAX_X && p.y > fd.height - 210) {
      const upFloor: FloorId | null = this.currentFloor === -1 ? 1 : this.currentFloor === 1 ? 2 : null;
      const downFloor: FloorId | null = this.currentFloor === 2 ? 1 : this.currentFloor === 1 ? -1 : null;
      const upUnlocked = upFloor !== null && this.bunker.unlockedFloors.includes(upFloor);
      const downUnlocked = downFloor !== null && this.bunker.unlockedFloors.includes(downFloor);

      if (upUnlocked && upFloor !== null) {
        return {
          kind: 'elevator_up',
          label: `Go to ${BUNKER_FLOOR_MAP[upFloor].name}`,
          sublabel: downUnlocked && downFloor !== null ? `W/E Up • S Down (${BUNKER_FLOOR_MAP[downFloor].name})` : 'Press E or W',
          worldX: 90,
          worldY: fd.height - 196,
          targetFloor: upFloor,
        };
      }
      if (downUnlocked && downFloor !== null) {
        return {
          kind: 'elevator_down',
          label: `Go to ${BUNKER_FLOOR_MAP[downFloor].name}`,
          sublabel: 'Press E or S',
          worldX: 90,
          worldY: fd.height - 196,
          targetFloor: downFloor,
        };
      }
      return {
        kind: 'elevator_up',
        label: 'Elevator (Floors Locked)',
        sublabel: 'Unlock Upper / Basement in Bunker Menu',
        worldX: 90,
        worldY: fd.height - 196,
      };
    }

    return null;
  }

  // ==========================================================================
  // WEAPON FIRING, SHOOTING RANGE & FRIENDLY SPARRING BALLISTICS
  // ==========================================================================

  private fireLocalWeapon(): void {
    const p = this.localPlayer;
    const w = p.weapon;
    const def = w.def;

    if (w.isMelee) {
      w.cooldown = def.interval;
      p.slashT = 0;
      this.deps.audio.whoosh(0.45, 0);
      this.performMeleeCheck(def.damage, def.id);
      return;
    }

    if (w.ammo <= 0) {
      if (w.reserve <= 0) w.reserve = Math.max(def.mag * 4, 24);
      w.reloading = true;
      w.reloadT = Math.max(0.85, def.reload || 1.25);
      this.deps.audio.dry();
      this.deps.audio.reload(w.reloadT, def.id);
      return;
    }

    w.ammo = Math.max(0, w.ammo - 1);
    w.cooldown = def.interval;
    p.recoil = Math.min(1.2, p.recoil + 0.55);
    p.bloom = Math.min(def.maxBloom, p.bloom + def.bloom);

    const muzzle = p.muzzle();
    const baseAngle = p.aim;
    this.deps.audio.shot(def.id, 0.72, 0);
    this.camera.kick(-Math.cos(baseAngle), -Math.sin(baseAngle), def.shake * 4.2);
    this.spawnMuzzleFlash(muzzle.x, muzzle.y, baseAngle, def.id);

    this.deps.onLocalShot?.({
      socketId: this.localSocketId ?? '',
      floor: this.currentFloor,
      x: muzzle.x,
      y: muzzle.y,
      angle: baseAngle,
      weaponId: def.id,
    });

    const spread = def.spread + p.bloom;
    const pellets = Math.max(1, def.pellets);

    for (let i = 0; i < pellets; i++) {
      const ang = baseAngle + (Math.random() * 2 - 1) * spread;
      this.traceBunkerBullet(muzzle.x, muzzle.y, ang, def.id);
    }

    // Auto-reload when magazine hits 0
    if (w.ammo <= 0) {
      if (w.reserve <= 0) w.reserve = Math.max(def.mag * 4, 24);
      w.reloading = true;
      w.reloadT = Math.max(0.85, def.reload || 1.25);
      this.deps.audio.reload(w.reloadT, def.id);
    }
  }

  private performMeleeCheck(damage: number, weaponId: WeaponId): void {
    const p = this.localPlayer;
    const reachX = p.x + Math.cos(p.aim) * 44;
    const reachY = p.y - p.h * 0.55 + Math.sin(p.aim) * 44;

    // Check shooting-range targets within melee arc
    const objs = this.getActiveObjectsOnFloor(this.currentFloor);
    for (const obj of objs) {
      const hitInfo = this.getRangePropHitbox(obj);
      if (!hitInfo) continue;
      const cx = hitInfo.body.x + hitInfo.body.w * 0.5;
      const cy = hitInfo.body.y + hitInfo.body.h * 0.5;
      if (Math.hypot(cx - reachX, cy - reachY) <= 58) {
        this.applyRangePropHit(obj, damage, false, cx, cy, Math.cos(p.aim), Math.sin(p.aim));
      }
    }

    // Check friendly sparring targets within melee arc
    if (this.sparringEnabled) {
      for (const rv of this.visitors.values()) {
        if (rv.floor !== this.currentFloor || !rv.sparring || !rv.stickman.alive) continue;
        const c = rv.stickman.center();
        if (Math.hypot(c.x - reachX, c.y - reachY) <= 52) {
          this.applySparHitOnRemote(rv, damage, weaponId, false, c.x, c.y, Math.cos(p.aim), Math.sin(p.aim));
        }
      }
    }
  }

  private traceBunkerBullet(x0: number, y0: number, angle: number, weaponId: WeaponId): void {
    const def = WEAPONS[weaponId];
    const dirX = Math.cos(angle);
    const dirY = Math.sin(angle);
    const maxDist = Math.min(def.range, 1650);
    const x1 = x0 + dirX * maxDist;
    const y1 = y0 + dirY * maxDist;

    const wallHit = raycast(this.bulletSolids, x0, y0, x1, y1);
    let bestT = wallHit ? wallHit.t : 1;
    let hitX = wallHit ? wallHit.x : x1;
    let hitY = wallHit ? wallHit.y : y1;
    let hitNx = wallHit ? wallHit.nx : -dirX;
    let hitNy = wallHit ? wallHit.ny : -dirY;

    let hitProp: { obj: BunkerPlacedObject; bullseye: boolean } | null = null;
    let hitVisitor: { rv: RemoteVisitorRuntime; headshot: boolean } | null = null;

    // 1. Test shootable range props on current floor
    const objs = this.getActiveObjectsOnFloor(this.currentFloor);
    for (const obj of objs) {
      const box = this.getRangePropHitbox(obj);
      if (!box) continue;

      if (box.bullseye) {
        const bt = segCircle(x0, y0, x1, y1, box.bullseye.x, box.bullseye.y, box.bullseye.r);
        if (bt >= 0 && bt < bestT) {
          bestT = bt;
          hitX = x0 + (x1 - x0) * bt;
          hitY = y0 + (y1 - y0) * bt;
          hitProp = { obj, bullseye: true };
          hitVisitor = null;
        }
      }

      const bodyHit = segRect(x0, y0, x1, y1, box.body);
      if (bodyHit && bodyHit.t < bestT) {
        bestT = bodyHit.t;
        hitX = bodyHit.x;
        hitY = bodyHit.y;
        hitNx = bodyHit.nx;
        hitNy = bodyHit.ny;
        hitProp = { obj, bullseye: false };
        hitVisitor = null;
      }
    }

    // 2. Test friendly sparring visitors on current floor (ONLY when BOTH have sparring === true)
    if (this.sparringEnabled) {
      for (const rv of this.visitors.values()) {
        if (rv.floor !== this.currentFloor || !rv.sparring || !rv.stickman.alive) continue;
        const head = rv.stickman.head();
        if (head) {
          const ht = segCircle(x0, y0, x1, y1, head.x, head.y, head.r + 1.5);
          if (ht >= 0 && ht < bestT) {
            bestT = ht;
            hitX = x0 + (x1 - x0) * ht;
            hitY = y0 + (y1 - y0) * ht;
            hitVisitor = { rv, headshot: true };
            hitProp = null;
          }
        }
        const bHit = segRect(x0, y0, x1, y1, rv.stickman.bodyHit());
        if (bHit && bHit.t < bestT) {
          bestT = bHit.t;
          hitX = bHit.x;
          hitY = bHit.y;
          hitVisitor = { rv, headshot: false };
          hitProp = null;
        }
      }
    }

    // Spawn bullet tracer
    this.spawnTracer(x0, y0, hitX, hitY, weaponId);

    // Explosive launcher splash (GL / RPG)
    if (def.splashRadius && def.splashRadius > 0) {
      this.spawnExplosionVisual(hitX, hitY, def.splashRadius * 0.65);
      this.applySplashDamage(hitX, hitY, def.splashRadius * 0.72, def.damage, weaponId);
      return;
    }

    if (hitVisitor) {
      const dmg = Math.round(def.damage * (hitVisitor.headshot ? def.headMult : 1));
      this.applySparHitOnRemote(hitVisitor.rv, dmg, weaponId, hitVisitor.headshot, hitX, hitY, dirX, dirY);
    } else if (hitProp) {
      const dmg = Math.round(def.damage * (hitProp.bullseye ? def.headMult : 1));
      this.applyRangePropHit(hitProp.obj, dmg, hitProp.bullseye, hitX, hitY, dirX, dirY);
    } else if (wallHit) {
      this.spawnSparks(hitX, hitY, hitNx, hitNy, 5, '#facc15');
      this.deps.audio.impact(0.45, clamp((hitX - this.localPlayer.x) / 600, -0.8, 0.8));
    }
  }

  private getRangePropHitbox(
    obj: BunkerPlacedObject,
  ): { body: Rect; bullseye?: { x: number; y: number; r: number } } | null {
    const prop = this.rangeProps.get(obj.uid);

    switch (obj.itemId) {
      case 'range_target_static': {
        const boardW = obj.width - 12;
        const boardH = obj.height - 52;
        const bx = obj.x + 6;
        const by = obj.y + 2;
        return {
          body: { x: bx, y: by, w: boardW, h: boardH },
          bullseye: { x: obj.x + obj.width * 0.5, y: by + boardH * 0.44, r: 10 },
        };
      }
      case 'range_target_moving': {
        const offX = prop ? prop.movingOffsetX : (obj.width - 56) * 0.5;
        const carCx = obj.flipX ? obj.x + obj.width - (28 + offX) : obj.x + 28 + offX;
        const topY = obj.y + obj.height - 118;
        return {
          body: { x: carCx - 20, y: topY, w: 40, h: 68 },
          bullseye: { x: carCx, y: topY + 28, r: 9.5 },
        };
      }
      case 'range_dps_dummy': {
        const cx = obj.x + obj.width * 0.5;
        const base = obj.y + obj.height - 14;
        return {
          body: { x: cx - 17, y: base - 86, w: 34, h: 66 },
          bullseye: { x: cx, y: base - 101, r: 13.5 },
        };
      }
      case 'range_steel_popper': {
        if (prop?.knockedDown) return null;
        const cx = obj.x + obj.width * 0.5;
        const base = obj.y + obj.height - 10;
        return {
          body: { x: cx - 16, y: base - 94, w: 32, h: 92 },
          bullseye: { x: cx, y: base - 82, r: 10 },
        };
      }
      case 'range_explosive_barrel': {
        if (prop?.detonated) return null;
        return {
          body: { x: obj.x + 6, y: obj.y + 4, w: obj.width - 12, h: obj.height - 4 },
        };
      }
      default:
        return null;
    }
  }

  private applyRangePropHit(
    obj: BunkerPlacedObject,
    damage: number,
    bullseye: boolean,
    hitX: number,
    hitY: number,
    dirX: number,
    dirY: number,
  ): void {
    const prop = this.rangeProps.get(obj.uid);
    if (!prop) return;

    prop.hitFlash = 0.16;
    prop.wobbleVel += (dirX >= 0 ? 1 : -1) * clamp(damage * 0.08, 2.2, 7.5);

    // Record shooting range metrics (strictly local, zero ranked impact)
    this.rangeStats.shotsHit += 1;
    this.rangeStats.totalDamage += damage;
    if (damage > this.rangeStats.bestHit) this.rangeStats.bestHit = damage;
    if (bullseye) this.rangeStats.bullseyes += 1;
    this.rangeStats.lastHitAt = this.time;
    this.dpsSamples.push({ at: this.time, damage });
    this.updateRollingDps();

    this.deps.audio.hit(bullseye, 0.65);
    this.spawnSparks(hitX, hitY, -dirX, -dirY, bullseye ? 10 : 6, bullseye ? '#facc15' : '#f8fafc');
    this.spawnDamageNumber(
      hitX,
      hitY - 10,
      bullseye ? `${damage}!` : `${damage}`,
      bullseye ? '#facc15' : '#f8fafc',
      bullseye,
    );

    if (obj.itemId === 'range_steel_popper' && !prop.knockedDown) {
      prop.knockedDown = true;
      prop.resetTimer = POPPER_RESET_SEC;
      this.rangeStats.targetsDowned += 1;
      this.deps.audio.metalCrateBreak(0.5, clamp((hitX - this.localPlayer.x) / 600, -0.8, 0.8));
    } else if (obj.itemId === 'range_explosive_barrel' && !prop.detonated) {
      prop.hp -= damage;
      if (prop.hp <= 0) {
        this.detonateBarrel(obj, prop);
      }
    }
    this.emitHudNow();
  }

  private detonateBarrel(obj: BunkerPlacedObject, prop: RangePropRuntime): void {
    prop.detonated = true;
    prop.respawnTimer = BARREL_RESPAWN_SEC;
    prop.respawnProgress = 0;
    this.rangeStats.targetsDowned += 1;

    const cx = obj.x + obj.width / 2;
    const cy = obj.y + obj.height / 2;
    this.spawnExplosionVisual(cx, cy, 118);
    this.spawnDamageNumber(cx, obj.y - 12, 'BOOM!', '#fb923c', true);

    // Rebuild bullet solids so detonated barrel doesn't block movement/shots while respawning
    this.rebuildFloorSolidsOnly();
  }

  private applySplashDamage(
    cx: number,
    cy: number,
    radius: number,
    baseDamage: number,
    weaponId: WeaponId,
  ): void {
    const objs = this.getActiveObjectsOnFloor(this.currentFloor);
    for (const obj of objs) {
      const box = this.getRangePropHitbox(obj);
      if (!box) continue;
      const ox = box.body.x + box.body.w / 2;
      const oy = box.body.y + box.body.h / 2;
      const dist = Math.hypot(ox - cx, oy - cy);
      if (dist <= radius) {
        const dmg = Math.max(12, Math.round(baseDamage * (1 - (dist / radius) * 0.55)));
        this.applyRangePropHit(obj, dmg, false, ox, oy, Math.sign(ox - cx) || 1, -0.4);
      }
    }

    if (this.sparringEnabled) {
      for (const rv of this.visitors.values()) {
        if (rv.floor !== this.currentFloor || !rv.sparring || !rv.stickman.alive) continue;
        const c = rv.stickman.center();
        const dist = Math.hypot(c.x - cx, c.y - cy);
        if (dist <= radius) {
          const dmg = Math.max(15, Math.round(baseDamage * (1 - (dist / radius) * 0.55)));
          const dx = dist > 1 ? (c.x - cx) / dist : 1;
          const dy = dist > 1 ? (c.y - cy) / dist : -0.5;
          this.applySparHitOnRemote(rv, dmg, weaponId, false, c.x, c.y, dx, dy);
        }
      }
    }
  }

  private applySparHitOnRemote(
    rv: RemoteVisitorRuntime,
    damage: number,
    weaponId: WeaponId,
    headshot: boolean,
    hitX: number,
    hitY: number,
    dirX: number,
    dirY: number,
  ): void {
    rv.stickman.flash = 0.25;
    this.deps.audio.hit(headshot, 0.72);
    this.spawnSparks(hitX, hitY, -dirX, -dirY, headshot ? 11 : 6, headshot ? '#facc15' : '#ef4444');
    this.spawnDamageNumber(
      hitX,
      hitY - 12,
      headshot ? `${damage} HS` : `${damage}`,
      headshot ? '#facc15' : '#fb7185',
      headshot,
    );
    this.deps.onSparHit?.({
      targetSocketId: rv.info.socketId,
      damage,
      weaponId,
      headshot,
      dirX,
      dirY,
    });
  }

  private updateRangeProps(dt: number): void {
    let solidsDirty = false;
    const objs = this.getActiveObjectsOnFloor(this.currentFloor);
    const objMap = new Map<string, BunkerPlacedObject>(objs.map((o) => [o.uid, o]));

    for (const prop of this.rangeProps.values()) {
      const obj = objMap.get(prop.uid);
      if (!obj) continue;

      if (prop.hitFlash > 0) prop.hitFlash = Math.max(0, prop.hitFlash - dt);
      if (prop.bounceFlex > 0) prop.bounceFlex = Math.max(0, prop.bounceFlex - dt * 4.5);
      if (prop.bounceCd > 0) prop.bounceCd = Math.max(0, prop.bounceCd - dt);

      // Spring-damped hit wobble
      if (Math.abs(prop.wobbleAngle) > 0.001 || Math.abs(prop.wobbleVel) > 0.001) {
        prop.wobbleVel += (-prop.wobbleAngle * 145 - prop.wobbleVel * 11) * dt;
        prop.wobbleAngle = clamp(prop.wobbleAngle + prop.wobbleVel * dt, -0.45, 0.45);
      }

      // Moving rail target oscillation
      if (prop.itemId === 'range_target_moving') {
        const travel = Math.max(20, obj.width - 56);
        const speed = Number(BUNKER_CATALOG_MAP[prop.itemId]?.styleMeta?.railSpeed) || 180;
        const omega = (speed * 2) / travel;
        prop.phase += dt * omega;
        prop.movingOffsetX = (0.5 + 0.5 * Math.sin(prop.phase)) * travel;
      }

      // Steel popper knockdown & auto-reset (2.2s)
      if (prop.itemId === 'range_steel_popper') {
        const targetAngle = prop.knockedDown ? Math.PI * 0.46 : 0;
        prop.knockAngle += (targetAngle - prop.knockAngle) * (1 - Math.exp(-dt * 16));
        if (prop.knockedDown) {
          prop.resetTimer -= dt;
          prop.resetProgress = clamp(1 - prop.resetTimer / POPPER_RESET_SEC, 0, 1);
          if (prop.resetTimer <= 0) {
            prop.knockedDown = false;
            prop.resetProgress = 0;
            this.deps.audio.ui();
          }
        }
      }

      // Explosive barrel respawn (4.0s)
      if (prop.itemId === 'range_explosive_barrel' && prop.detonated) {
        prop.respawnTimer -= dt;
        prop.respawnProgress = clamp(1 - prop.respawnTimer / BARREL_RESPAWN_SEC, 0, 1);
        if (prop.respawnTimer <= 0) {
          prop.detonated = false;
          prop.hp = BARREL_MAX_HP;
          prop.respawnProgress = 0;
          solidsDirty = true;
          this.spawnSparks(obj.x + obj.width / 2, obj.y + obj.height / 2, 0, -1, 8, '#facc15');
        }
      }
    }

    if (solidsDirty) {
      this.rebuildFloorSolidsOnly();
    }
  }

  private updateRollingDps(): void {
    const cutoff = this.time - DPS_WINDOW_SEC;
    while (this.dpsSamples.length > 0 && this.dpsSamples[0].at < cutoff) {
      this.dpsSamples.shift();
    }
    if (this.dpsSamples.length === 0) {
      this.rangeStats.rollingDps = 0;
      return;
    }
    let sum = 0;
    for (const s of this.dpsSamples) sum += s.damage;
    const span = clamp(this.time - this.dpsSamples[0].at, 1.0, DPS_WINDOW_SEC);
    this.rangeStats.rollingDps = Math.round(sum / span);
  }

  // ==========================================================================
  // FLOOR SOLIDS, CAMERA, VISITORS & FX HELPERS
  // ==========================================================================

  private getActiveAllObjects(): readonly BunkerPlacedObject[] {
    if (this.editorOverrides.objects) return this.editorOverrides.objects;
    return this.bunker.objects;
  }

  private getActiveThemeId(): string {
    return this.editorOverrides.themeId ?? this.bunker.themeId ?? BUNKER_DEFAULT_THEME_ID;
  }

  private getActiveLighting(): BunkerLightingPresetId {
    return (
      this.localLightingOverride ??
      this.editorOverrides.lightingPreset ??
      this.bunker.lightingPreset ??
      BUNKER_DEFAULT_LIGHTING_ID
    );
  }

  private getActiveBackdrop(): BunkerBackdropId {
    return this.editorOverrides.backdropId ?? this.bunker.backdropId ?? BUNKER_DEFAULT_BACKDROP_ID;
  }

  private syncObjectsIfChanged(): void {
    const objs = this.getActiveObjectsOnFloor(this.currentFloor);
    let sig = `${this.currentFloor}|${objs.length}`;
    for (let i = 0; i < objs.length; i++) {
      const o = objs[i];
      sig += `|${o.uid}:${o.x},${o.y},${o.flipX ? 1 : 0}`;
    }
    if (sig !== this.lastObjectsSig) {
      this.lastObjectsSig = sig;
      this.rebuildFloorState();
    }
  }

  private rebuildFloorState(): void {
    const objs = this.getActiveObjectsOnFloor(this.currentFloor);
    const keepUids = new Set<string>();

    for (const obj of objs) {
      keepUids.add(obj.uid);
      if (!this.rangeProps.has(obj.uid)) {
        this.rangeProps.set(obj.uid, {
          uid: obj.uid,
          itemId: obj.itemId,
          hitFlash: 0,
          wobbleAngle: 0,
          wobbleVel: 0,
          movingOffsetX: Math.max(0, (obj.width - 56) * 0.5),
          phase: 0,
          knockedDown: false,
          knockAngle: 0,
          resetProgress: 0,
          detonated: false,
          respawnProgress: 0,
          bounceFlex: 0,
          hp: BARREL_MAX_HP,
          resetTimer: 0,
          respawnTimer: 0,
          bounceCd: 0,
        });
      }
    }
    for (const uid of this.rangeProps.keys()) {
      if (!keepUids.has(uid)) this.rangeProps.delete(uid);
    }

    this.rebuildFloorSolidsOnly();
  }

  private rebuildFloorSolidsOnly(): void {
    const fd = BUNKER_FLOOR_MAP[this.currentFloor];
    const fw = fd.width;
    const fh = fd.height;

    const moveSolids: Solid[] = [
      // Room bounding shell
      { x: -48, y: -48, w: fw + 96, h: 48, kind: 'ceiling', oneWay: false, climbable: false },
      { x: -48, y: fh, w: fw + 96, h: 64, kind: 'ground', oneWay: false, climbable: false },
      { x: -48, y: 0, w: 48, h: fh, kind: 'wall', oneWay: false, climbable: true },
      { x: fw, y: 0, w: 48, h: fh, kind: 'wall', oneWay: false, climbable: true },
    ];
    const bulletSolids: Solid[] = [...moveSolids];
    this.solidToObjectUid.clear();

    const objs = this.getActiveObjectsOnFloor(this.currentFloor);
    for (const obj of objs) {
      const item = BUNKER_CATALOG_MAP[obj.itemId];
      if (!item || !item.solid) continue;

      // Detonated explosive barrel doesn't block movement or bullets while respawning
      if (obj.itemId === 'range_explosive_barrel') {
        const prop = this.rangeProps.get(obj.uid);
        if (prop?.detonated) continue;
        const barrelSolid: Solid = {
          x: obj.x + 6,
          y: obj.y + 4,
          w: obj.width - 12,
          h: obj.height - 4,
          kind: 'crate',
          oneWay: true,
          climbable: false,
        };
        moveSolids.push(barrelSolid);
        this.solidToObjectUid.set(barrelSolid, obj.uid);
        continue;
      }

      // Tactical shooting-range cover walls stop both movement & bullets
      if (
        obj.itemId === 'range_cqb_wall' ||
        obj.itemId === 'range_ballistic_shield' ||
        obj.itemId === 'range_sandbag_barrier' ||
        obj.itemId === 'range_ammo_crate'
      ) {
        const isTall = obj.height >= 120;
        const coverSolid: Solid = {
          x: obj.x + 2,
          y: obj.y + 2,
          w: Math.max(8, obj.width - 4),
          h: Math.max(8, obj.height - 2),
          kind: isTall ? 'wall' : 'crate',
          oneWay: !isTall,
          climbable: isTall,
        };
        moveSolids.push(coverSolid);
        bulletSolids.push(coverSolid);
        this.solidToObjectUid.set(coverSolid, obj.uid);
        continue;
      }

      // Beds, trampolines, furniture & sculptures act as smooth walkable one-way top perches
      const topInset =
        item.interactionKind === 'bounce_high'
          ? 12
          : item.interactionKind === 'bounce_soft'
            ? 18
            : item.category === 'sculpture'
              ? 10
              : 10;
      const plat: Solid = {
        x: obj.x + 4,
        y: obj.y + topInset,
        w: Math.max(12, obj.width - 8),
        h: Math.max(12, obj.height - topInset),
        kind: 'platform',
        oneWay: true,
        climbable: false,
      };
      moveSolids.push(plat);
      this.solidToObjectUid.set(plat, obj.uid);
    }

    this.moveSolids = moveSolids;
    this.bulletSolids = bulletSolids;
    this.collisionMap = { solids: this.moveSolids, ladders: [] };
  }

  private createVisitorRuntime(info: BunkerVisitorInfo): RemoteVisitorRuntime {
    const kit = getKit('assault');
    const st = new Stickman(
      100 + this.visitors.size,
      info.callsign || 'Visitor',
      0,
      false,
      { ...(info.skin ?? DEFAULT_SKIN) },
      kit,
    );
    const fd = BUNKER_FLOOR_MAP[info.floor] ?? BUNKER_FLOOR_MAP[1];
    st.spawn(ELEVATOR_SPAWN_X + 26, fd.height);
    st.isAdmin = Boolean(info.isAdmin);
    if (WEAPONS[info.weaponId]) {
      st.weapons[0] = new WeaponState(info.weaponId);
      st.slot = 0;
    }
    return {
      info: { ...info },
      stickman: st,
      targetX: st.x,
      targetY: st.y,
      targetVx: 0,
      targetVy: 0,
      targetAim: 0,
      targetFacing: 1,
      floor: info.floor,
      sparring: info.sparring,
      hasPacket: false,
    };
  }

  private updateRemoteVisitors(dt: number): void {
    const k = 1 - Math.exp(-dt * 16);
    for (const rv of this.visitors.values()) {
      const s = rv.stickman;
      s.time += dt;
      if (s.flash > 0) s.flash = Math.max(0, s.flash - dt);
      if (s.recoil > 0) s.recoil = Math.max(0, s.recoil - dt * 9);

      s.x += (rv.targetX - s.x) * k;
      s.y += (rv.targetY - s.y) * k;
      s.vx = rv.targetVx;
      s.vy = rv.targetVy;
      s.facing = rv.targetFacing;

      // Shortest-angle aim interpolation
      let da = rv.targetAim - s.aim;
      while (da > Math.PI) da -= Math.PI * 2;
      while (da < -Math.PI) da += Math.PI * 2;
      s.aim += da * k;

      if (s.grounded && !s.crouching && !s.rolling) {
        s.runPhase += Math.abs(s.vx) * dt * 0.052;
      }
      s.stepVisualAnim(dt);
      const rvPose = computePose(s.poseInput());
      s.backSim.step(
        s.skin.backGear,
        rvPose.neck,
        rvPose.hip,
        s.facing,
        s.vx,
        s.vy,
        s.time,
        dt,
        {
          rolling: s.rolling,
          recoil: s.visualRecoil,
          squash: s.visualSquash,
        },
      );
    }
  }

  private syncCameraViewport(pxW: number, pxH: number, cssW: number, cssH: number): void {
    this.lastPxW = Math.max(1, pxW);
    this.lastPxH = Math.max(1, pxH);
    this.lastCssW = Math.max(1, cssW);
    this.lastCssH = Math.max(1, cssH);

    const fd = BUNKER_FLOOR_MAP[this.currentFloor];
    const desiredH = fd.height + 160;
    const aspect = this.lastPxW / this.lastPxH;
    this.camera.setViewWidth(clamp(desiredH * aspect, 840, 1280));
    this.camera.resize(this.lastPxW, this.lastPxH, this.lastCssW, this.lastCssH);
  }

  private updateCamera(dt: number, aimWorld: { x: number; y: number }, editing: boolean): void {
    const fd = BUNKER_FLOOR_MAP[this.currentFloor];
    const p = this.localPlayer;
    this.camera.update(
      dt,
      p.x,
      p.y - 30,
      aimWorld.x,
      aimWorld.y,
      fd.width,
      fd.height + 48,
      !editing,
      0,
    );

    // Keep room vertically centered cleanly with breathing space below the top HUD bar
    const roomSpanH = fd.height + 100;
    if (this.camera.viewH >= roomSpanH) {
      const targetCenterY = fd.height * 0.5 - 12;
      this.camera.y += (targetCenterY - this.camera.y) * (1 - Math.exp(-dt * 10));
    } else {
      const minY = this.camera.viewH * 0.5 - 56;
      const maxY = fd.height + 64 - this.camera.viewH * 0.5;
      this.camera.y = clamp(this.camera.y, minY, Math.max(minY, maxY));
    }

    // Clamp horizontal view with subtle room framing margin
    if (this.camera.viewW >= fd.width + 88) {
      this.camera.x = fd.width * 0.5;
    } else {
      this.camera.x = clamp(
        this.camera.x,
        this.camera.viewW * 0.5 - 44,
        fd.width + 44 - this.camera.viewW * 0.5,
      );
    }
  }

  private spawnTracer(x0: number, y0: number, x1: number, y1: number, wid: WeaponId): void {
    const color =
      wid === 'flamer'
        ? '#fb923c'
        : wid === 'sniper'
          ? '#38bdf8'
          : wid === 'rpg' || wid === 'gl'
            ? '#facc15'
            : '#fef08a';
    const width = wid === 'sniper' ? 2.6 : wid === 'flamer' ? 4.5 : 1.7;
    if (this.tracers.length > 48) this.tracers.shift();
    this.tracers.push({ x0, y0, x1, y1, life: 0.09, maxLife: 0.09, color, width });
  }

  private spawnMuzzleFlash(x: number, y: number, angle: number, wid: WeaponId): void {
    const size = wid === 'shotgun' || wid === 'sniper' || wid === 'rpg' ? 16 : 11;
    const color = wid === 'flamer' ? '#fb923c' : '#fde047';
    if (this.muzzleFlashes.length > 24) this.muzzleFlashes.shift();
    this.muzzleFlashes.push({ x, y, angle, life: 0.055, maxLife: 0.055, size, color });
  }

  private spawnSparks(
    x: number,
    y: number,
    nx: number,
    ny: number,
    count: number,
    color: string,
  ): void {
    for (let i = 0; i < count; i++) {
      if (this.sparks.length > 140) this.sparks.shift();
      const baseAng = Math.atan2(ny, nx);
      const ang = baseAng + rand(-1.1, 1.1);
      const spd = rand(90, 290);
      const life = rand(0.16, 0.38);
      this.sparks.push({
        x,
        y,
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd - rand(20, 90),
        life,
        maxLife: life,
        size: rand(2.2, 4.2),
        color,
        gravity: 680,
      });
    }
  }

  private spawnExplosionVisual(x: number, y: number, radius: number): void {
    const pan = clamp((x - this.localPlayer.x) / 600, -0.85, 0.85);
    this.deps.audio.explosion(0.75, pan);
    this.camera.shake(0.32);
    this.blastRings.push({ x, y, maxR: radius, life: 0.36, maxLife: 0.36, color: '#fb923c' });
    this.blastRings.push({ x, y, maxR: radius * 0.62, life: 0.24, maxLife: 0.24, color: '#fef08a' });
    this.spawnSparks(x, y, 0, -1, 18, '#fb923c');
    this.spawnSparks(x, y, 0, -1, 10, '#facc15');
  }

  private spawnDamageNumber(x: number, y: number, text: string, color: string, big = false): void {
    if (this.floatingNumbers.length > 36) this.floatingNumbers.shift();
    this.floatingNumbers.push({
      x: x + rand(-8, 8),
      y,
      vy: big ? -58 : -44,
      text,
      color,
      life: big ? 0.95 : 0.72,
      maxLife: big ? 0.95 : 0.72,
      big,
    });
  }

  private updateFx(dt: number): void {
    for (let i = this.tracers.length - 1; i >= 0; i--) {
      this.tracers[i].life -= dt;
      if (this.tracers[i].life <= 0) this.tracers.splice(i, 1);
    }
    for (let i = this.muzzleFlashes.length - 1; i >= 0; i--) {
      this.muzzleFlashes[i].life -= dt;
      if (this.muzzleFlashes[i].life <= 0) this.muzzleFlashes.splice(i, 1);
    }
    for (let i = this.blastRings.length - 1; i >= 0; i--) {
      this.blastRings[i].life -= dt;
      if (this.blastRings[i].life <= 0) this.blastRings.splice(i, 1);
    }
    for (let i = this.sparks.length - 1; i >= 0; i--) {
      const s = this.sparks[i];
      s.life -= dt;
      if (s.life <= 0) {
        this.sparks.splice(i, 1);
        continue;
      }
      s.vy += s.gravity * dt;
      s.x += s.vx * dt;
      s.y += s.vy * dt;
    }
    for (let i = this.floatingNumbers.length - 1; i >= 0; i--) {
      const f = this.floatingNumbers[i];
      f.life -= dt;
      if (f.life <= 0) {
        this.floatingNumbers.splice(i, 1);
        continue;
      }
      f.y += f.vy * dt;
      f.vy *= 0.94;
    }
  }

  private emitLocalStateNow(): void {
    if (!this.deps.onLocalStateSync) return;
    const p = this.localPlayer;
    this.deps.onLocalStateSync({
      socketId: this.localSocketId ?? '',
      x: Math.round(p.x * 10) / 10,
      y: Math.round(p.y * 10) / 10,
      vx: Math.round(p.vx),
      vy: Math.round(p.vy),
      aim: Number(p.aim.toFixed(3)),
      facing: p.facing,
      floor: this.currentFloor,
      crouching: p.crouching,
      grounded: p.grounded,
      rollT: p.rolling ? Number(p.rollT.toFixed(3)) : 0,
      weaponId: p.weapon.def.id,
      hp: Math.ceil(p.hp),
      alive: p.alive,
      sparring: this.sparringEnabled,
    });
  }

  private emitHudNow(): void {
    if (!this.deps.onHudUpdate) return;
    this.deps.onHudUpdate(this.getHudSnapshot());
  }
}
