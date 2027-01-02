import { ACHIEVEMENT_MAP } from '../data/achievements';
import {
  BUNKER_CABIN_DECK_H,
  BUNKER_CABIN_H,
  BUNKER_CATALOG_MAP,
  BUNKER_DEFAULT_BACKDROP_ID,
  BUNKER_DEFAULT_LIGHTING_ID,
  BUNKER_DEFAULT_THEME_ID,
  BUNKER_FLOOR_MAP,
  BUNKER_LIGHTING_MAP,
  BUNKER_LIGHTING_PRESETS,
  BUNKER_MAX_OBJECTS,
  BUNKER_RANK_TIERS,
  BUNKER_SHAFT_W,
  BUNKER_SHAFT_X,
  BUNKER_SLAB_H,
  BUNKER_WORLD_HEIGHT,
  BUNKER_WORLD_WIDTH,
  getFloorAtWorldY,
  getFloorDeckWorldY,
  getFloorWorldY,
  getItemColliders,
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
import { Projectile } from '../entities/Projectile';
import {
  computePose,
  computeShotBloomStep,
  computeShotRecoil,
  computeWeaponSpread,
  Stickman,
  type CollisionMap,
} from '../entities/Stickman';
import { WEAPONS, WeaponState } from '../entities/Weapon';
import {
  renderBunkerWorld,
  type BunkerBlastRing,
  type BunkerFloatingNumber,
  type BunkerGhostPreview,
  type BunkerMuzzleFlash,
  type BunkerRangePropVisual,
  type BunkerRenderCharacter,
  type BunkerRenderState,
  type BunkerSpark,
  type BunkerTracer,
} from './BunkerRenderer';
import type {
  BunkerDebugCollider,
  BunkerEditorSnapshot,
  BunkerElevatorState,
  BunkerEnterRequest,
  BunkerInspectInfo,
  BunkerInteractHint,
  BunkerProjectileVisual,
  BunkerRangeStats,
  BunkerRangeZone,
  BunkerRemoteShotPacket,
  BunkerRemoteStatePacket,
  BunkerSceneHudSnapshot,
  BunkerShellCasing,
  BunkerSmokePuff,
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
  floor: FloorId;
  wobbleVel: number;
  phase: number;
  hp: number;
  resetTimer: number;
  respawnTimer: number;
  bounceCd: number;
  burnT: number;
  burnTickT: number;
  lastHitZone?: BunkerRangeZone;
  lastHitZoneFlash?: number;
}

interface BunkerRampRuntime {
  uid: string;
  x: number;
  y: number;
  w: number;
  h: number;
  kind: 'ramp_lr' | 'ramp_rl';
}

interface BunkerProjectileRuntime {
  proj: Projectile;
  isLocal: boolean;
  hitUids?: Set<string>;
  hitSocketIds?: Set<string>;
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

type Phase21RenderState = BunkerRenderState & {
  elevator: BunkerElevatorState;
  projectiles: readonly BunkerProjectileVisual[];
  smokePuffs: readonly BunkerSmokePuff[];
  shellCasings: readonly BunkerShellCasing[];
  debugColliders?: readonly BunkerDebugCollider[];
  worldWidth: number;
  worldHeight: number;
};

// ============================================================================
// CONSTANTS (Match-parity physics & continuous 3-floor bunker geometry)
// ============================================================================

const ALL_FLOOR_IDS: readonly FloorId[] = [2, 1, -1];
const SHAFT_RIGHT_X = BUNKER_SHAFT_X + BUNKER_SHAFT_W; // 148
const ELEVATOR_SPAWN_X = 196;
const ELEVATOR_NEAR_MAX_X = 220;
const ELEVATOR_MAX_SPEED = 380;
const ELEVATOR_ACCEL = 760;
const ELEVATOR_DOOR_SPEED = 3.2;

const GL_GRAVITY = 980;
const GL_FUSE_SEC = 1.8;
const GL_MAX_BOUNCES = 3;
const GL_BOUNCE_RESTITUTION = 0.58;
const FLAMER_LIFT_ACCEL = 140;
const FLAMER_BURN_DUR = 2.6;
const FLAMER_BURN_TICK_SEC = 0.32;
const FLAMER_BURN_TICK_DMG = 11;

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
    showHitboxes: false,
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

function defaultElevatorState(): BunkerElevatorState {
  return {
    cabinDeckY: getFloorDeckWorldY(1),
    currentFloor: 1,
    targetFloor: 1,
    moving: false,
    doorOpen: 1,
    playerInside: false,
    nearShaft: false,
    canCall: false,
  };
}

function evaluateTargetBand(relY: number): {
  zone: BunkerRangeZone;
  points: number;
  label: string;
  color: string;
  big: boolean;
  isCrit: boolean;
} {
  if (relY >= 0.06 && relY <= 0.24) {
    return {
      zone: 'headshot',
      points: 150,
      label: 'HEADSHOT! 150',
      color: '#fde047',
      big: true,
      isCrit: true,
    };
  }
  if (relY >= 0.38 && relY <= 0.54) {
    return {
      zone: 'bullseye',
      points: 100,
      label: 'BULLSEYE! 100',
      color: '#ef4444',
      big: true,
      isCrit: true,
    };
  }
  if ((relY > 0.24 && relY < 0.38) || (relY > 0.54 && relY <= 0.68)) {
    return {
      zone: 'inner',
      points: 50,
      label: 'INNER 50',
      color: '#fbbf24',
      big: false,
      isCrit: false,
    };
  }
  return {
    zone: 'outer',
    points: 20,
    label: 'EDGE 20',
    color: '#e2e8f0',
    big: false,
    isCrit: false,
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

  // Physical continuous elevator state
  private elevator: BunkerElevatorState = defaultElevatorState();
  private elevatorVelY = 0;

  private localPlayer: Stickman;
  private sparringEnabled = false;
  private localRespawnT = 0;
  private wasGroundedBeforeMove = true;
  private preMoveVy = 0;
  private wasOnRamp = false;
  private lastDownTapAt = -99;
  private activeReloadDur = 1.4;

  private camera = new Camera();
  private lastPxW = 1280;
  private lastPxH = 720;
  private lastCssW = 1280;
  private lastCssH = 720;

  // Continuous 3-floor world geometry & dynamic elevator colliders
  private staticMoveSolids: Solid[] = [];
  private staticBulletSolids: Solid[] = [];
  private staticLadders: Rect[] = [];
  private staticDebugColliders: BunkerDebugCollider[] = [];
  private ramps: BunkerRampRuntime[] = [];
  private moveSolids: Solid[] = [];
  private bulletSolids: Solid[] = [];
  private solidToObjectUid = new Map<Solid, string>();
  private collisionMap: CollisionMap = { solids: [], ladders: [] };
  private rangeProps = new Map<string, RangePropRuntime>();
  private lastWorldSig = '';

  // Real projectile simulation & visual effects
  private projectiles: BunkerProjectileRuntime[] = [];
  private projectileVisuals: BunkerProjectileVisual[] = [];
  private tracers: BunkerTracer[] = [];
  private muzzleFlashes: BunkerMuzzleFlash[] = [];
  private sparks: BunkerSpark[] = [];
  private smokePuffs: BunkerSmokePuff[] = [];
  private shellCasings: BunkerShellCasing[] = [];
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
    this.clearProjectiles();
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
    this.wasOnRamp = false;
    this.inspecting = null;
    this.interactHint = null;
    this.toast = null;

    this.elevator = defaultElevatorState();
    this.elevatorVelY = 0;

    this.editorSnapshot = defaultEditorSnapshot(this.bunker);
    this.editorOverrides = {};

    this.tracers.length = 0;
    this.muzzleFlashes.length = 0;
    this.sparks.length = 0;
    this.smokePuffs.length = 0;
    this.shellCasings.length = 0;
    this.blastRings.length = 0;
    this.floatingNumbers.length = 0;
    this.visitors.clear();
    this.resetRangeStats();

    // Initialize local player Stickman from current profile kit & skin on Main Floor deck (world Y = 1248)
    const kit = getKit(this.deps.profile.data.kit);
    this.localPlayer = new Stickman(
      0,
      this.deps.profile.data.name || 'Operative',
      0,
      false,
      { ...this.deps.profile.data.equipped },
      kit,
    );
    const mainDeckY = getFloorDeckWorldY(1);
    this.localPlayer.spawn(ELEVATOR_SPAWN_X, mainDeckY);
    this.localPlayer.spawnProtect = 0;
    this.localPlayer.grenades = 0;
    this.localPlayer.smokeGrenades = 0;
    this.refillLocalAmmo(false);

    // Snap camera immediately to local player in continuous world coordinates
    const vp = this.deps.getViewport();
    this.syncCameraViewport(vp.cssW, vp.cssH, vp.cssW, vp.cssH);
    this.camera.x = clamp(
      this.localPlayer.x + 120,
      this.camera.viewW / 2,
      Math.max(this.camera.viewW / 2, BUNKER_WORLD_WIDTH - this.camera.viewW / 2),
    );
    this.camera.y = clamp(
      mainDeckY - 260,
      this.camera.viewH * 0.5 - 40,
      Math.max(this.camera.viewH * 0.5 - 40, BUNKER_WORLD_HEIGHT + 40 - this.camera.viewH * 0.5),
    );

    this.lastWorldSig = '';
    this.rebuildWorldState();
    this.refreshDynamicSolids();
    this.updateElevatorProximityFlags();
    this.emitHudNow();
    this.emitLocalStateNow();
  }

  exit(): void {
    this.clearProjectiles();
    this.active = false;
    this.jukeboxPlaying = false;
    this.inspecting = null;
    this.interactHint = null;
    this.toast = null;
    this.visitors.clear();
    this.tracers.length = 0;
    this.muzzleFlashes.length = 0;
    this.sparks.length = 0;
    this.smokePuffs.length = 0;
    this.shellCasings.length = 0;
    this.blastRings.length = 0;
    this.floatingNumbers.length = 0;
    this.rangeProps.clear();
  }

  // ==========================================================================
  // ELEVATOR & PUBLIC GETTERS / EDITOR BRIDGE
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

    // Ensure elevator target & player remain on unlocked floors
    if (!this.bunker.unlockedFloors.includes(this.elevator.targetFloor)) {
      this.elevator.targetFloor = 1;
    }
    if (!this.bunker.unlockedFloors.includes(this.currentFloor)) {
      this.currentFloor = 1;
      const mainDeckY = getFloorDeckWorldY(1);
      this.localPlayer.x = ELEVATOR_SPAWN_X;
      this.localPlayer.y = mainDeckY;
      this.localPlayer.vx = 0;
      this.localPlayer.vy = 0;
      this.elevator = defaultElevatorState();
      this.elevatorVelY = 0;
    }

    this.lastWorldSig = '';
    this.rebuildWorldState();
    this.refreshDynamicSolids();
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

  /** Smoothly dispatches the physical elevator cabin to `targetFloor` (ZERO teleportation!). */
  requestElevatorFloor(targetFloor: FloorId): boolean {
    if (!this.bunker.unlockedFloors.includes(targetFloor)) {
      const fName = BUNKER_FLOOR_MAP[targetFloor]?.name ?? `Floor ${targetFloor}`;
      this.showToast(`${fName} is locked — unlock it in the Bunker menu.`, 'err');
      this.deps.audio.dry();
      return false;
    }

    const targetY = getFloorDeckWorldY(targetFloor);
    const alreadyDocked = !this.elevator.moving && Math.abs(this.elevator.cabinDeckY - targetY) < 1.5;
    if (alreadyDocked && this.elevator.targetFloor === targetFloor) {
      this.elevator.currentFloor = targetFloor;
      return true;
    }

    this.elevator.targetFloor = targetFloor;
    this.inspecting = null;
    this.deps.audio.ui();
    const fName = BUNKER_FLOOR_MAP[targetFloor].name;
    this.showToast(
      this.elevator.playerInside ? `Elevator departing for ${fName}...` : `Elevator dispatched to ${fName}`,
      'info',
    );
    this.emitHudNow();
    return true;
  }

  /** Summons the physical elevator cabin to the player's current floor. */
  callElevatorToCurrentFloor(): boolean {
    const playerFloor = getFloorAtWorldY(this.localPlayer.y - 20);
    return this.requestElevatorFloor(playerFloor);
  }

  /** Public alias retained for HUD/Game compatibility — dispatches the physical elevator smoothly. */
  switchFloor(targetFloor: FloorId): boolean {
    return this.requestElevatorFloor(targetFloor);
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
      case 'elevator_call': {
        this.callElevatorToCurrentFloor();
        break;
      }

      case 'elevator_panel': {
        // Convenience: pressing E inside cabin cycles to the next unlocked floor
        const ordered: FloorId[] = [-1, 1, 2].filter((f): f is FloorId => this.bunker.unlockedFloors.includes(f as FloorId));
        if (ordered.length <= 1) {
          this.showToast('Unlock Upper Floor or Basement in the Bunker menu to travel.', 'err');
          this.deps.audio.dry();
        } else {
          const idx = ordered.indexOf(this.elevator.targetFloor);
          const next = ordered[(idx + 1) % ordered.length];
          this.requestElevatorFloor(next);
        }
        break;
      }

      case 'elevator_up':
      case 'elevator_down': {
        if (hint.targetFloor !== undefined) {
          this.requestElevatorFloor(hint.targetFloor);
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
    if (!v.hasPacket || Math.abs(pkt.y - s.y) > 520) {
      s.x = pkt.x;
      s.y = pkt.y;
      v.hasPacket = true;
    }
    s.crouching = pkt.crouching;
    s.grounded = pkt.grounded;
    s.h = pkt.crouching ? 32 : 60;
    s.rolling = pkt.rollT > 0;
    s.rollT = pkt.rollT;
    s.onWall = pkt.onWall === -1 ? -1 : pkt.onWall === 1 ? 1 : 0;
    s.onLadder = Boolean(pkt.onLadder);
    s.hp = pkt.hp;
    s.alive = pkt.alive;
    if (s.weapon.def.id !== pkt.weaponId && WEAPONS[pkt.weaponId]) {
      s.weapons[0] = new WeaponState(pkt.weaponId);
      s.slot = 0;
    }
  }

  onRemoteShot(pkt: BunkerRemoteShotPacket): void {
    if (this.localSocketId && pkt.socketId === this.localSocketId) return;
    const wid: WeaponId = WEAPONS[pkt.weaponId] ? pkt.weaponId : 'ar';
    const def = WEAPONS[wid];
    const v = this.visitors.get(pkt.socketId);
    if (v) {
      v.stickman.recoil = Math.min(1.1, v.stickman.recoil + 0.55);
    }

    this.spawnMuzzleFlash(pkt.x, pkt.y, pkt.angle, wid);
    this.ejectShellCasing(pkt.x, pkt.y, pkt.angle, wid);

    // Spawn matching real visual projectiles (gl arcing grenades, rpg rockets, flamer puffs, firearms!)
    const pellets = Math.max(1, def.pellets);
    for (let i = 0; i < pellets; i++) {
      const ang = pellets > 1 ? pkt.angle + (Math.random() * 2 - 1) * def.spread : pkt.angle;
      const proj = Projectile.acquire(-1, 0, pkt.x, pkt.y, ang, def, 0);
      this.projectiles.push({ proj, isLocal: false });
    }

    const dx = pkt.x - this.localPlayer.x;
    const dy = pkt.y - this.localPlayer.y;
    const dist = Math.hypot(dx, dy);
    const pan = clamp(dx / 600, -0.85, 0.85);
    const vol = clamp(1 - dist / 1600, 0.12, 0.65);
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
    const targetVisitor = this.visitors.get(pkt.targetSocketId);
    if (targetVisitor) {
      targetVisitor.stickman.flash = 0.25;
      const cy = targetVisitor.stickman.y - targetVisitor.stickman.h * 0.6;
      this.spawnSparks(
        targetVisitor.stickman.x,
        cy,
        pkt.dirX,
        pkt.dirY,
        pkt.headshot ? 10 : 6,
        pkt.headshot ? '#facc15' : '#ef4444',
      );
      return;
    }

    // Incoming friendly-sparring damage on local player (ONLY when local sparring is ON)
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

    // Keep continuous 3-floor world colliders synced if editor mutated objects
    this.syncObjectsIfChanged();

    // Update toast TTL
    if (this.toast) {
      this.toast.ttl -= dt;
      if (this.toast.ttl <= 0) {
        this.toast = null;
        this.emitHudNow();
      }
    }

    // Escape closes inspect modal (or requests exit if not editing)
    if (pressed.has('Escape')) {
      if (this.inspecting) {
        this.closeInspect();
      } else if (!this.editorSnapshot.editing) {
        this.deps.onExitRequested?.();
      }
    }

    const editing = this.editorSnapshot.editing;

    // 1. Update physical moving elevator cabin & carry player cleanly BEFORE player movement
    this.updateElevator(dt);
    this.refreshDynamicSolids();

    // Respawn countdown if knocked out during friendly sparring
    if (!this.localPlayer.alive) {
      this.localRespawnT = Math.max(0, this.localRespawnT - dt);
      if (this.localRespawnT <= 0) {
        const respawnFloor: FloorId = this.bunker.unlockedFloors.includes(this.currentFloor) ? this.currentFloor : 1;
        this.localPlayer.alive = true;
        this.localPlayer.hp = this.localPlayer.maxHp;
        this.localPlayer.x = ELEVATOR_SPAWN_X;
        this.localPlayer.y = getFloorDeckWorldY(respawnFloor);
        this.localPlayer.vx = 0;
        this.localPlayer.vy = 0;
        this.localPlayer.flash = 0;
        this.deps.audio.ui();
        this.emitLocalStateNow();
        this.emitHudNow();
      }
    }

    const aimWorld = this.screenToWorld(mouse.x, mouse.y);

    // 2. Local player movement, elevator controls & combat
    if (this.localPlayer.alive) {
      // Dedicated inside-cabin elevator keys: Digit1 = Basement (F-1), Digit2 = Main (F+1), Digit3 = Upper (F+2)
      // NEVER hijacks W/S/ArrowUp/ArrowDown; outside cabin Digit1/2/3 switch weapons normally!
      const inCabinControl = !editing && !this.inspecting && this.elevator.playerInside;
      if (inCabinControl) {
        if (pressed.has('Digit1')) this.requestElevatorFloor(-1);
        else if (pressed.has('Digit2')) this.requestElevatorFloor(1);
        else if (pressed.has('Digit3')) this.requestElevatorFloor(2);
      }

      const cmd = this.buildLocalCommand(keys, pressed, mouse, aimWorld, editing || this.inspecting !== null, inCabinControl);

      // Handle weapon slot switching (1/2/3 outside cabin, Q toggle, or mouse wheel)
      if (cmd.switchSlot >= 0 && cmd.switchSlot <= 2) {
        this.localPlayer.switchTo(cmd.switchSlot, (ev) => this.handleStickmanEvent(ev));
      }

      // Reload (R) — also allows reloading power weapons (`gl`, `rpg`, `flamer`) in Bunker for endless range testing
      if (cmd.reload && !this.localPlayer.weapon.isMelee) {
        this.startBunkerReload(this.localPlayer.weapon);
      }

      const prevPlayerY = this.localPlayer.y;
      const prevWasOnRamp = this.wasOnRamp;
      this.wasGroundedBeforeMove = this.localPlayer.grounded;
      this.preMoveVy = this.localPlayer.vy;

      // Exact match movement parity via Stickman.update (run, air control, coyote, jump buffer,
      // crouch, dodge roll, wall-slide, wall-jump, wall-climb/mantle, ladders, one-way drop-through)
      this.localPlayer.update(cmd, dt, this.collisionMap, (ev) => this.handleStickmanEvent(ev));

      // Smooth sloped stairs & ramps resolution right after Stickman.update
      this.resolveRamps(prevPlayerY, prevWasOnRamp, dt);

      // Keep local player safely inside moving cabin walls if riding
      if (this.elevator.playerInside && (this.elevator.moving || this.elevator.doorOpen < 0.7)) {
        this.localPlayer.x = clamp(this.localPlayer.x, BUNKER_SHAFT_X + 12, SHAFT_RIGHT_X - 14);
        if (this.localPlayer.y > this.elevator.cabinDeckY) {
          this.localPlayer.y = this.elevator.cabinDeckY;
          this.localPlayer.vy = Math.min(0, this.localPlayer.vy);
          this.localPlayer.grounded = true;
        }
      }

      // Update current floor continuously from player's world Y
      this.currentFloor = getFloorAtWorldY(this.localPlayer.y - 20);

      // Refresh elevator proximity flags after movement
      this.updateElevatorProximityFlags();

      // Weapons & visual procedural animations (including dodge-roll ghosts & back gear)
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

      // Check bouncy furniture (Beds & Trampolines) across all unlocked floors
      this.checkBouncyProps(cmd.jump);

      // Firing (strictly suppressed in Build Mode or while inspecting)
      if (!editing && !this.inspecting) {
        const w = this.localPlayer.weapon;
        const wantFire = w.def.auto ? cmd.fire : cmd.firePressed;
        if (wantFire && this.localPlayer.canFire() && w.cooldown <= 0 && !w.reloading) {
          this.fireLocalWeapon();
        }
      }

      // [E] Interact / Call Elevator
      if (!editing && pressed.has('KeyE')) {
        this.triggerInteract();
      }
    } else {
      this.updateElevatorProximityFlags();
    }

    // 3. Simulate active projectiles (`gl`, `rpg`, `flamer`, firearms)
    this.updateProjectiles(dt);

    // 4. Update interactive hint
    this.interactHint = editing ? null : this.computeInteractHint();

    // 5. Update shooting-range props (moving rail, wobble, popper reset, barrel respawn, flamer burn DoT)
    this.updateRangeProps(dt);

    // 6. Update rolling DPS window
    this.updateRollingDps();

    // 7. Update remote visitors interpolation & animation
    this.updateRemoteVisitors(dt);

    // 8. Update visual FX (tracers, smoke puffs, brass shell casings, sparks, blast rings, floating numbers)
    this.updateFx(dt);

    // Subtle jukebox rhythm synth pulse when active
    if (this.jukeboxPlaying) {
      this.jukeboxBeatT -= dt;
      if (this.jukeboxBeatT <= 0) {
        this.jukeboxBeatT = 1.6;
        this.deps.audio.broadcastChime();
      }
    }

    // 9. Update smooth continuous follow camera
    this.updateCamera(dt, aimWorld, editing);

    // 10. Throttled local state network sync (~25 Hz)
    this.stateSyncTimer -= dt;
    if (this.stateSyncTimer <= 0) {
      this.stateSyncTimer = 0.04;
      this.emitLocalStateNow();
    }

    // 11. Throttled HUD snapshot notification (~20 Hz)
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

    // Include ALL visitors across all unlocked floors in the continuous 3-floor stack
    const unlockedSet = new Set<FloorId>(this.bunker.unlockedFloors);
    const characters: BunkerRenderCharacter[] = [];
    for (const rv of this.visitors.values()) {
      if (!unlockedSet.has(rv.floor)) continue;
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

    // Export active projectile visuals cleanly without extra allocations
    this.projectileVisuals.length = 0;
    for (let i = 0; i < this.projectiles.length; i++) {
      const pr = this.projectiles[i].proj;
      if (!pr.alive) continue;
      this.projectileVisuals.push({
        x: pr.x,
        y: pr.y,
        px: pr.px,
        py: pr.py,
        vx: pr.vx,
        vy: pr.vy,
        weaponId: pr.weaponId,
        age: pr.age,
        bounces: pr.bounces,
      });
    }

    const debugColliders =
      this.editorSnapshot.editing && this.editorSnapshot.showHitboxes
        ? this.buildDebugCollidersSnapshot()
        : undefined;

    const renderState: Phase21RenderState = {
      time: this.time,
      floor: this.currentFloor,
      unlockedFloors: this.bunker.unlockedFloors,
      themeId: this.getActiveThemeId(),
      lightingPreset: this.getActiveLighting(),
      backdropId: this.getActiveBackdrop(),
      // ALL objects across ALL unlocked floors (floor-local coords converted via getFloorWorldY in renderer)
      objects: this.getActiveUnlockedObjects(),
      rangeProps: this.rangeProps,
      characters,
      ownerSkin: this.ownerSkin,
      jukeboxPlaying: this.jukeboxPlaying,
      nearElevator: this.elevator.playerInside || this.elevator.nearShaft,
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
      // Phase 2.1 continuous world, elevator, real projectiles & hitbox debug fields
      elevator: { ...this.elevator },
      projectiles: this.projectileVisuals,
      smokePuffs: this.smokePuffs,
      shellCasings: this.shellCasings,
      ...(debugColliders ? { debugColliders } : {}),
      worldWidth: BUNKER_WORLD_WIDTH,
      worldHeight: BUNKER_WORLD_HEIGHT,
    };

    renderBunkerWorld(ctx, renderState);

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
    const reloadProgress =
      w.reloading && this.activeReloadDur > 0 ? clamp(1 - w.reloadT / this.activeReloadDur, 0, 1) : 0;

    return {
      ownerUserId: this.bunker.userId,
      ownerName: this.ownerName,
      ownerLevel: this.ownerLevel,
      bunkerTitle: this.bunker.title || `${this.ownerName}'s Bunker`,
      isOwner: this.isOwner,
      currentFloor: this.currentFloor,
      unlockedFloors: [...this.bunker.unlockedFloors],
      elevator: { ...this.elevator },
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
      reloadProgress,
      rangeStats: { ...this.rangeStats },
      interactHint: this.interactHint ? { ...this.interactHint } : null,
      inspecting: this.inspecting ? { ...this.inspecting } : null,
      editor: { ...this.editorSnapshot },
      toast: this.toast ? { text: this.toast.text, kind: this.toast.kind } : null,
    };
  }

  // ==========================================================================
  // PHYSICAL ELEVATOR SIMULATION
  // ==========================================================================

  private isPlayerInsideCabin(cabinDeckY: number): boolean {
    const p = this.localPlayer;
    if (!p.alive) return false;
    return (
      p.x >= BUNKER_SHAFT_X - 2 &&
      p.x <= SHAFT_RIGHT_X - 2 &&
      p.y <= cabinDeckY + 14 &&
      p.y >= cabinDeckY - BUNKER_CABIN_H + 14
    );
  }

  private updateElevator(dt: number): void {
    // Clamp target floor strictly to unlocked floors
    if (!this.bunker.unlockedFloors.includes(this.elevator.targetFloor)) {
      this.elevator.targetFloor = 1;
    }

    const prevCabinY = this.elevator.cabinDeckY;
    const wasInside = this.isPlayerInsideCabin(prevCabinY);
    const targetY = getFloorDeckWorldY(this.elevator.targetFloor);
    const dist = targetY - this.elevator.cabinDeckY;

    if (Math.abs(dist) > 0.75) {
      // Smoothly slide doors shut before accelerating cabin
      if (this.elevator.doorOpen > 0.02) {
        this.elevator.doorOpen = Math.max(0, this.elevator.doorOpen - ELEVATOR_DOOR_SPEED * dt);
        this.elevator.moving = false;
        this.elevatorVelY = 0;
      } else {
        this.elevator.doorOpen = 0;
        this.elevator.moving = true;

        // Ease-in / ease-out speed curve up to 380 px/s
        const brakingSpeed = Math.sqrt(2 * ELEVATOR_ACCEL * Math.abs(dist)) + 26;
        const targetVel = Math.sign(dist) * Math.min(ELEVATOR_MAX_SPEED, brakingSpeed);
        const dv = targetVel - this.elevatorVelY;
        const maxDv = ELEVATOR_ACCEL * dt;
        this.elevatorVelY += Math.abs(dv) <= maxDv ? dv : Math.sign(dv) * maxDv;

        const step = this.elevatorVelY * dt;
        if (Math.abs(step) >= Math.abs(dist) || Math.abs(dist) <= 1.6) {
          this.elevator.cabinDeckY = targetY;
          this.elevatorVelY = 0;
          this.elevator.moving = false;
          this.elevator.currentFloor = this.elevator.targetFloor;
          this.deps.audio.broadcastChime();
          if (wasInside) {
            this.showToast(`Arrived at ${BUNKER_FLOOR_MAP[this.elevator.currentFloor].name}`, 'info');
          }
        } else {
          this.elevator.cabinDeckY += step;
          this.elevator.currentFloor = getFloorAtWorldY(this.elevator.cabinDeckY - 40);
        }
      }
    } else {
      this.elevator.cabinDeckY = targetY;
      this.elevatorVelY = 0;
      this.elevator.moving = false;
      this.elevator.currentFloor = this.elevator.targetFloor;
      this.elevator.doorOpen = Math.min(1, this.elevator.doorOpen + ELEVATOR_DOOR_SPEED * dt);
    }

    const deltaCabinY = this.elevator.cabinDeckY - prevCabinY;

    // Carry player vertically with cabin with zero jitter
    if (wasInside && deltaCabinY !== 0) {
      this.localPlayer.y += deltaCabinY;
      // Keep grounded player cleanly flush on the cabin floor when descending
      if (this.localPlayer.grounded && deltaCabinY > 0 && Math.abs(this.localPlayer.y - this.elevator.cabinDeckY) < 12) {
        this.localPlayer.y = this.elevator.cabinDeckY;
        this.localPlayer.vy = Math.max(0, this.localPlayer.vy);
      }
      // Prevent clipping cabin ceiling when ascending quickly
      const minY = this.elevator.cabinDeckY - BUNKER_CABIN_H + 12 + this.localPlayer.h;
      if (this.localPlayer.y < minY) {
        this.localPlayer.y = minY;
        this.localPlayer.vy = Math.max(0, this.localPlayer.vy);
      }
    }

    this.updateElevatorProximityFlags();
  }

  private updateElevatorProximityFlags(): void {
    const p = this.localPlayer;
    const inside = this.isPlayerInsideCabin(this.elevator.cabinDeckY);
    const nearShaft = p.alive && !inside && p.x <= ELEVATOR_NEAR_MAX_X;
    const playerFloor = getFloorAtWorldY(p.y - 20);
    const playerDeckY = getFloorDeckWorldY(playerFloor);
    const dockedHere =
      !this.elevator.moving &&
      this.elevator.targetFloor === playerFloor &&
      Math.abs(this.elevator.cabinDeckY - playerDeckY) < 2 &&
      this.elevator.doorOpen >= 0.7;

    this.elevator.playerInside = inside;
    this.elevator.nearShaft = nearShaft;
    this.elevator.canCall = nearShaft && !dockedHere && this.bunker.unlockedFloors.includes(playerFloor);
  }

  // ==========================================================================
  // INPUT, MOVEMENT PARITY & SMOOTH SLOPED RAMPS
  // ==========================================================================

  private buildLocalCommand(
    keys: ReadonlySet<string>,
    pressed: ReadonlySet<string>,
    mouse: BunkerMouseInput,
    aimWorld: { x: number; y: number },
    suppressCombat: boolean,
    suppressDigitSlotsForElevator: boolean,
  ): PlayerCommand {
    const cmd = emptyCommand();
    const left = keys.has('KeyA') || keys.has('ArrowLeft');
    const right = keys.has('KeyD') || keys.has('ArrowRight');
    cmd.moveX = (right ? 1 : 0) - (left ? 1 : 0);
    cmd.up = keys.has('KeyW') || keys.has('ArrowUp');
    cmd.down = keys.has('KeyS') || keys.has('ArrowDown') || keys.has('ControlLeft');

    // Double-tap S / Down Arrow drops through one-way platforms (alongside classic S + Space in Stickman.update)
    if (pressed.has('KeyS') || pressed.has('ArrowDown')) {
      if (this.time - this.lastDownTapAt <= 0.28) {
        cmd.dropDown = true;
        this.lastDownTapAt = -99;
      } else {
        this.lastDownTapAt = this.time;
      }
    }

    // Match Input.ts parity: Space jumps / wall-jumps / double-jumps; W climbs ladders & walls without jumping off
    cmd.jump = pressed.has('Space');
    cmd.upPressed = false;
    cmd.jumpHeld = keys.has('Space');
    cmd.spaceHeld = keys.has('Space');
    cmd.roll = pressed.has('ShiftLeft') || pressed.has('ShiftRight');

    cmd.aimX = aimWorld.x;
    cmd.aimY = aimWorld.y;

    if (!suppressCombat) {
      cmd.fire = mouse.down;
      cmd.firePressed = mouse.pressed;
      cmd.reload = pressed.has('KeyR');

      if (!suppressDigitSlotsForElevator) {
        if (pressed.has('Digit1')) cmd.switchSlot = 0;
        else if (pressed.has('Digit2')) cmd.switchSlot = 1;
        else if (pressed.has('Digit3')) cmd.switchSlot = 2;
      }
      if (cmd.switchSlot < 0) {
        if (pressed.has('KeyQ')) {
          cmd.switchSlot = this.localPlayer.slot === 0 ? 1 : 0;
        } else if (mouse.wheel !== 0) {
          const cur = this.localPlayer.slot <= 2 ? this.localPlayer.slot : 0;
          cmd.switchSlot = (cur + (mouse.wheel > 0 ? 1 : 2)) % 3;
        }
      }
    }

    return cmd;
  }

  private resolveRamps(prevY: number, prevWasOnRamp: boolean, dt: number): void {
    const p = this.localPlayer;
    this.wasOnRamp = false;

    if (!p.alive || this.ramps.length === 0) return;
    if (p.onLadder || p.onWall !== 0) return;
    // Allow clean jump launch and intentional drop-through
    if (p.vy < -50 || p.dropT > 0) return;

    let bestRamp: BunkerRampRuntime | null = null;
    let bestSurfaceY = Infinity;

    for (let i = 0; i < this.ramps.length; i++) {
      const r = this.ramps[i];
      if (p.x < r.x - 6 || p.x > r.x + r.w + 6) continue;
      const frac = clamp((p.x - r.x) / Math.max(1, r.w), 0, 1);
      const surfaceY = r.kind === 'ramp_lr' ? r.y + r.h - frac * r.h : r.y + frac * r.h;

      // Step-up / landing check: player feet were near or above the slope surface and crossed onto it
      const stepUpTol = prevWasOnRamp ? 24 : 18;
      const stickDownTol = prevWasOnRamp ? 20 : 4;
      const wasAboveOrNear = prevY <= surfaceY + stepUpTol;
      const nowAtOrPast = p.y >= surfaceY - stickDownTol && p.y <= surfaceY + stepUpTol + 8;

      if (wasAboveOrNear && nowAtOrPast && surfaceY < bestSurfaceY) {
        bestSurfaceY = surfaceY;
        bestRamp = r;
      }
    }

    if (!bestRamp) return;

    const wasGrounded = this.wasGroundedBeforeMove || prevWasOnRamp;
    const fallSpeed = this.preMoveVy;

    p.y = bestSurfaceY;
    p.vy = 0;
    p.grounded = true;
    p.ground = null;
    p.coyote = 0.09;
    p.jumpsUsed = 0;
    p.wallDetachT = 0;
    this.wasOnRamp = true;

    if (!wasGrounded && fallSpeed > 340) {
      this.handleStickmanEvent({ type: 'land', id: p.id, speed: fallSpeed });
    }
    if (!p.crouching && !p.rolling && !this.wasGroundedBeforeMove) {
      p.runPhase += Math.abs(p.vx) * dt * 0.052;
    }
  }

  private handleStickmanEvent(ev: GameEvent): void {
    const p = this.localPlayer;
    switch (ev.type) {
      case 'jump':
        this.deps.audio.whoosh(ev.double ? 0.28 : 0.2, 0);
        this.spawnSmokePuff(p.x, p.y - 3, rand(-35, 35), rand(-20, -5), ev.double ? 9 : 7, 0.28, 'rgba(226,232,240,0.42)');
        this.spawnSparks(p.x, p.y - 2, 0, -1, ev.double ? 6 : 4, ev.double ? '#bae6fd' : '#cbd5e1');
        break;
      case 'roll':
        this.deps.audio.whoosh(0.32, 0);
        this.spawnSmokePuff(p.x - p.rollDir * 8, p.y - 4, -p.rollDir * 60, -18, 10, 0.34, 'rgba(203,213,225,0.48)');
        this.spawnSparks(p.x - p.rollDir * 6, p.y - 3, -p.rollDir, -0.35, 7, '#cbd5e1');
        break;
      case 'wallpush':
        this.deps.audio.thud(ev.jump ? 0.26 : 0.16, 0);
        this.spawnSparks(p.x + ev.wallDir * 10, p.y - 26, -ev.wallDir, -0.3, ev.jump ? 8 : 5, '#e2e8f0');
        this.spawnSmokePuff(p.x + ev.wallDir * 9, p.y - 24, -ev.wallDir * 35, -14, 8, 0.3, 'rgba(226,232,240,0.45)');
        break;
      case 'land': {
        const intensity = clamp(ev.speed / 1100, 0.12, 0.45);
        this.deps.audio.thud(intensity, 0);
        const count = ev.speed > 680 ? 8 : 4;
        this.spawnSparks(p.x, p.y - 2, 0, -1, count, '#cbd5e1');
        this.spawnSmokePuff(p.x - 6, p.y - 3, -45, -12, 8, 0.32, 'rgba(203,213,225,0.42)');
        this.spawnSmokePuff(p.x + 6, p.y - 3, 45, -12, 8, 0.32, 'rgba(203,213,225,0.42)');
        break;
      }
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
    const objs = this.getActiveUnlockedObjects();

    for (const obj of objs) {
      const item = BUNKER_CATALOG_MAP[obj.itemId];
      if (!item) continue;
      if (item.interactionKind !== 'bounce_high' && item.interactionKind !== 'bounce_soft') continue;

      const prop = this.rangeProps.get(obj.uid);
      if (prop && prop.bounceCd > 0) continue;

      const objWorldY = getFloorWorldY(obj.floor) + obj.y;
      const inX = p.x >= obj.x - 4 && p.x <= obj.x + obj.width + 4;
      if (!inX) continue;

      if (item.interactionKind === 'bounce_high') {
        const padTop = objWorldY + obj.height - 24;
        const onPadY = p.y >= padTop && p.y <= objWorldY + obj.height + 6;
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
          this.spawnSparks(p.x, padTop + 4, 0, -1, 10, '#22d3ee');
          this.deps.audio.whoosh(0.55, 0);
          this.deps.audio.ui();
          return;
        }
      } else if (item.interactionKind === 'bounce_soft') {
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

  private startBunkerReload(w: WeaponState): void {
    if (w.isMelee || w.reloading || w.ammo >= w.def.mag) return;
    if (w.reserve <= 0) w.reserve = Math.max(w.def.mag * 4, 24);
    const dur =
      w.def.reload > 0
        ? w.def.reload
        : w.def.id === 'rpg'
          ? 1.65
          : w.def.id === 'gl'
            ? 1.45
            : 1.35;
    this.activeReloadDur = dur;
    w.reloading = true;
    w.reloadT = dur;
    this.deps.audio.reload(dur, w.def.id);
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
    const objs = this.getActiveUnlockedObjects();

    let bestHint: BunkerInteractHint | null = null;
    let bestDistSq = Infinity;

    for (const obj of objs) {
      const item = BUNKER_CATALOG_MAP[obj.itemId];
      if (!item || !item.interactive) continue;
      if (
        item.interactionKind === 'bounce_soft' ||
        item.interactionKind === 'bounce_high' ||
        item.interactionKind === 'ladder' ||
        item.interactionKind === 'target_static' ||
        item.interactionKind === 'target_moving' ||
        item.interactionKind === 'dps_dummy' ||
        item.interactionKind === 'target_popper' ||
        item.interactionKind === 'explosive_barrel'
      ) {
        continue;
      }

      const objWorldY = getFloorWorldY(obj.floor) + obj.y;
      const pad = 34;
      if (
        pc.x < obj.x - pad ||
        pc.x > obj.x + obj.width + pad ||
        pc.y < objWorldY - pad ||
        pc.y > objWorldY + obj.height + pad
      ) {
        continue;
      }

      const ox = obj.x + obj.width / 2;
      const oy = objWorldY + obj.height / 2;
      const dSq = (pc.x - ox) * (pc.x - ox) + (pc.y - oy) * (pc.y - oy);
      if (dSq >= bestDistSq) continue;
      bestDistSq = dSq;

      const worldX = ox;
      const worldY = objWorldY;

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
          label:
            item.category === 'trophy' || item.category === 'sculpture'
              ? `Inspect ${item.name}`
              : `Use ${item.name}`,
          sublabel: item.unlockBy ? 'View Earned Condition' : undefined,
          worldX,
          worldY,
          obj,
          item,
        };
      }
    }

    if (bestHint) return bestHint;

    // Physical elevator shaft & cabin prompts
    if (this.elevator.playerInside && !this.elevator.moving) {
      return {
        kind: 'elevator_panel',
        label: 'Elevator Panel',
        sublabel: '1 Basement • 2 Main • 3 Upper',
        worldX: BUNKER_SHAFT_X + BUNKER_SHAFT_W * 0.5,
        worldY: this.elevator.cabinDeckY - BUNKER_CABIN_H - 12,
      };
    }

    if (this.elevator.nearShaft && this.elevator.canCall) {
      const pFloor = getFloorAtWorldY(p.y - 20);
      const pDeckY = getFloorDeckWorldY(pFloor);
      return {
        kind: 'elevator_call',
        label: 'Call Elevator',
        sublabel: 'Press E to summon lift',
        worldX: SHAFT_RIGHT_X + 22,
        worldY: pDeckY - 114,
        targetFloor: pFloor,
      };
    }

    return null;
  }

  // ==========================================================================
  // REAL MATCH WEAPONS, PROJECTILES (`gl`, `rpg`, `flamer`, FIREARMS) & RANGE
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
      this.deps.audio.dry();
      this.startBunkerReload(w);
      return;
    }

    w.ammo = Math.max(0, w.ammo - 1);
    w.cooldown = def.interval;
    const recoilScale = computeShotRecoil(p);
    p.recoil = Math.min(1.2, p.recoil + 0.55 * recoilScale);
    const spread = computeWeaponSpread(p);
    p.bloom = Math.min(def.maxBloom, p.bloom + computeShotBloomStep(p));

    const muzzle = p.muzzle();
    const baseAngle = p.aim;
    this.deps.audio.shot(def.id, 0.72, 0);
    this.camera.kick(-Math.cos(baseAngle), -Math.sin(baseAngle), def.shake * 4.2 * recoilScale);
    this.spawnMuzzleFlash(muzzle.x, muzzle.y, baseAngle, def.id);
    this.ejectShellCasing(p.shoulder().x + Math.cos(baseAngle) * (def.grip + 4), p.shoulder().y + Math.sin(baseAngle) * (def.grip + 4), baseAngle, def.id);

    // Subtle backblast puff when firing RPG or GL
    if (def.id === 'rpg') {
      this.spawnSmokePuff(
        muzzle.x - Math.cos(baseAngle) * 38,
        muzzle.y - Math.sin(baseAngle) * 38,
        -Math.cos(baseAngle) * 120,
        -Math.sin(baseAngle) * 120 - 20,
        14,
        0.55,
        'rgba(226,232,240,0.65)',
      );
    } else if (def.id === 'gl') {
      this.spawnSmokePuff(muzzle.x, muzzle.y, Math.cos(baseAngle) * 40, Math.sin(baseAngle) * 40 - 15, 9, 0.35, 'rgba(203,213,225,0.55)');
    }

    this.deps.onLocalShot?.({
      socketId: this.localSocketId ?? '',
      floor: this.currentFloor,
      x: Math.round(muzzle.x * 10) / 10,
      y: Math.round(muzzle.y * 10) / 10,
      angle: Number(baseAngle.toFixed(4)),
      weaponId: def.id,
    });

    const pellets = Math.max(1, def.pellets);
    for (let i = 0; i < pellets; i++) {
      const ang = baseAngle + (Math.random() * 2 - 1) * spread;
      const proj = Projectile.acquire(p.id, p.team, muzzle.x, muzzle.y, ang, def, 0);
      this.projectiles.push({ proj, isLocal: true });
    }

    // Auto-reload when magazine hits 0
    if (w.ammo <= 0) {
      this.startBunkerReload(w);
    }
  }

  private performMeleeCheck(damage: number, weaponId: WeaponId): void {
    const p = this.localPlayer;
    const reachX = p.x + Math.cos(p.aim) * 44;
    const reachY = p.y - p.h * 0.55 + Math.sin(p.aim) * 44;

    const objs = this.getActiveUnlockedObjects();
    for (const obj of objs) {
      const hitInfo = this.getRangePropHitbox(obj);
      if (!hitInfo) continue;
      const cx = hitInfo.body.x + hitInfo.body.w * 0.5;
      const cy = hitInfo.body.y + hitInfo.body.h * 0.5;
      if (Math.hypot(cx - reachX, cy - reachY) <= 58) {
        this.applyRangePropHit(obj, damage, false, cx, cy, Math.cos(p.aim), Math.sin(p.aim), weaponId);
      }
    }

    if (this.sparringEnabled) {
      for (const rv of this.visitors.values()) {
        if (!rv.sparring || !rv.stickman.alive) continue;
        const c = rv.stickman.center();
        if (Math.hypot(c.x - reachX, c.y - reachY) <= 52) {
          this.applySparHitOnRemote(rv, damage, weaponId, false, c.x, c.y, Math.cos(p.aim), Math.sin(p.aim));
        }
      }
    }
  }

  private updateProjectiles(dt: number): void {
    const objs = this.getActiveUnlockedObjects();

    for (let i = this.projectiles.length - 1; i >= 0; i--) {
      const entry = this.projectiles[i];
      const pr = entry.proj;
      if (!pr.alive) {
        Projectile.release(pr);
        this.projectiles.splice(i, 1);
        continue;
      }

      pr.age += dt;
      const isGl = pr.weaponId === 'gl';
      const isRpg = pr.weaponId === 'rpg';
      const isFlamer = pr.weaponId === 'flamer';

      // Match gravity / lift / fuse behavior
      if (isGl) {
        pr.vy += GL_GRAVITY * dt;
        pr.trailT -= dt;
        if (pr.trailT <= 0) {
          pr.trailT = 0.032;
          this.spawnSmokePuff(pr.x, pr.y, rand(-14, 14), rand(-18, -4), 5.5, 0.32, 'rgba(203,213,225,0.45)');
        }
        if (pr.age >= GL_FUSE_SEC) {
          this.detonateBunkerExplosive(pr.x, pr.y, 'gl', entry.isLocal);
          Projectile.release(pr);
          this.projectiles.splice(i, 1);
          continue;
        }
      } else if (isRpg) {
        pr.trailT -= dt;
        if (pr.trailT <= 0) {
          pr.trailT = 0.016;
          this.spawnSmokePuff(
            pr.x - pr.vx * 0.008,
            pr.y - pr.vy * 0.008,
            rand(-24, 24),
            rand(-30, -6),
            rand(6.5, 10.5),
            0.48,
            'rgba(226,232,240,0.58)',
          );
          this.spawnSparks(pr.x, pr.y, -pr.vx / (pr.speed || 1), -pr.vy / (pr.speed || 1), 1, '#fb923c');
        }
      } else if (isFlamer) {
        pr.vy -= FLAMER_LIFT_ACCEL * dt;
        pr.vx *= Math.max(0.5, 1 - dt * 1.45);
        pr.trailT -= dt;
        if (pr.trailT <= 0) {
          pr.trailT = 0.038;
          this.spawnSmokePuff(
            pr.x,
            pr.y,
            pr.vx * 0.12 + rand(-18, 18),
            -42 + rand(-18, 6),
            rand(7, 13),
            0.34,
            pr.age < 0.14 ? 'rgba(251,146,60,0.55)' : 'rgba(148,163,184,0.32)',
          );
        }
      }

      const rem = pr.def.range - pr.traveled;
      if (rem <= 0) {
        if (isRpg) {
          this.detonateBunkerExplosive(pr.x, pr.y, 'rpg', entry.isLocal);
        }
        Projectile.release(pr);
        this.projectiles.splice(i, 1);
        continue;
      }

      const x0 = pr.x;
      const y0 = pr.y;
      const dx = pr.vx * dt;
      const dy = pr.vy * dt;
      const rawLen = Math.hypot(dx, dy);
      const cap = rawLen > rem && rawLen > 0 ? rem / rawLen : 1;
      const x1 = x0 + dx * cap;
      const y1 = y0 + dy * cap;

      const wall = raycast(this.bulletSolids, x0, y0, x1, y1);
      let bestT = wall ? wall.t : 1;
      let hitProp: { obj: BunkerPlacedObject; headshot: boolean } | null = null;
      let hitVisitor: { rv: RemoteVisitorRuntime; headshot: boolean } | null = null;

      // 1. Test shootable range props across all unlocked floors
      for (let j = 0; j < objs.length; j++) {
        const obj = objs[j];
        if (isFlamer && entry.hitUids?.has(obj.uid)) continue;
        const box = this.getRangePropHitbox(obj);
        if (!box) continue;

        if (box.headCircle && !isFlamer && !isGl && !isRpg) {
          const ht = segCircle(x0, y0, x1, y1, box.headCircle.x, box.headCircle.y, box.headCircle.r);
          if (ht >= 0 && ht < bestT) {
            bestT = ht;
            hitProp = { obj, headshot: true };
            hitVisitor = null;
          }
        }

        const bodyRect = isFlamer
          ? { x: box.body.x - 10, y: box.body.y - 8, w: box.body.w + 20, h: box.body.h + 16 }
          : box.body;
        const bh = segRect(x0, y0, x1, y1, bodyRect);
        if (bh && bh.t < bestT) {
          bestT = bh.t;
          hitProp = { obj, headshot: false };
          hitVisitor = null;
        }
      }

      // 2. Test friendly sparring visitors (ONLY local shots & BOTH have sparring === true)
      if (entry.isLocal && this.sparringEnabled) {
        for (const rv of this.visitors.values()) {
          if (!rv.sparring || !rv.stickman.alive) continue;
          if (isFlamer && entry.hitSocketIds?.has(rv.info.socketId)) continue;

          const head = rv.stickman.head();
          if (head && !isFlamer && !isGl && !isRpg) {
            const ht = segCircle(x0, y0, x1, y1, head.x, head.y, head.r + 1.5);
            if (ht >= 0 && ht < bestT) {
              bestT = ht;
              hitVisitor = { rv, headshot: true };
              hitProp = null;
            }
          }
          const rawBody = rv.stickman.bodyHit();
          const bodyRect = isFlamer
            ? { x: rawBody.x - 10, y: rawBody.y - 8, w: rawBody.w + 20, h: rawBody.h + 14 }
            : rawBody;
          const bHit = segRect(x0, y0, x1, y1, bodyRect);
          if (bHit && bHit.t < bestT) {
            bestT = bHit.t;
            hitVisitor = { rv, headshot: false };
            hitProp = null;
          }
        }
      }

      const hx = x0 + (x1 - x0) * bestT;
      const hy = y0 + (y1 - y0) * bestT;
      const segLen = rawLen * cap;
      pr.traveled += segLen * bestT;
      const sp = pr.speed || 1;
      const dirX = pr.vx / sp;
      const dirY = pr.vy / sp;

      // Crisp firearm tracers along traveled segment
      if (!isGl && !isRpg && !isFlamer) {
        this.spawnTracer(x0, y0, hx, hy, pr.weaponId);
      }

      if (hitVisitor) {
        if (isGl || isRpg) {
          this.detonateBunkerExplosive(hx, hy, isRpg ? 'rpg' : 'gl', entry.isLocal);
          pr.alive = false;
        } else if (isFlamer) {
          if (!entry.hitSocketIds) entry.hitSocketIds = new Set();
          entry.hitSocketIds.add(hitVisitor.rv.info.socketId);
          this.applySparHitOnRemote(
            hitVisitor.rv,
            Math.round(pr.damage()),
            'flamer',
            false,
            hx,
            hy,
            dirX,
            dirY,
          );
          pr.px = x0;
          pr.py = y0;
          pr.x = x1;
          pr.y = y1;
          if (cap < 1 || pr.traveled >= pr.def.range) pr.alive = false;
        } else {
          const dmg = Math.round(pr.damage() * (hitVisitor.headshot ? pr.def.headMult : 1));
          this.applySparHitOnRemote(
            hitVisitor.rv,
            dmg,
            pr.weaponId,
            hitVisitor.headshot,
            hx,
            hy,
            dirX,
            dirY,
          );
          pr.alive = false;
        }
      } else if (hitProp) {
        if (isGl || isRpg) {
          this.detonateBunkerExplosive(hx, hy, isRpg ? 'rpg' : 'gl', entry.isLocal);
          pr.alive = false;
        } else if (isFlamer) {
          if (!entry.hitUids) entry.hitUids = new Set();
          entry.hitUids.add(hitProp.obj.uid);
          if (entry.isLocal) {
            this.applyRangePropHit(hitProp.obj, Math.round(pr.damage()), false, hx, hy, dirX, dirY, 'flamer');
            this.igniteRangeProp(hitProp.obj.uid);
          } else {
            this.spawnSparks(hx, hy, -dirX, -dirY, 4, '#fb923c');
          }
          pr.px = x0;
          pr.py = y0;
          pr.x = x1;
          pr.y = y1;
          if (cap < 1 || pr.traveled >= pr.def.range) pr.alive = false;
        } else {
          if (entry.isLocal) {
            const dmg = Math.round(pr.damage() * (hitProp.headshot ? pr.def.headMult : 1));
            this.applyRangePropHit(hitProp.obj, dmg, hitProp.headshot, hx, hy, dirX, dirY, pr.weaponId);
          } else {
            this.spawnSparks(hx, hy, -dirX, -dirY, 5, '#facc15');
          }
          pr.alive = false;
        }
      } else if (wall) {
        if (isGl) {
          if (pr.bounces < GL_MAX_BOUNCES) {
            pr.bounces += 1;
            const dot = pr.vx * wall.nx + pr.vy * wall.ny;
            pr.vx = (pr.vx - 2 * dot * wall.nx) * GL_BOUNCE_RESTITUTION;
            pr.vy = (pr.vy - 2 * dot * wall.ny) * GL_BOUNCE_RESTITUTION;
            pr.x = hx + wall.nx * 3.5;
            pr.y = hy + wall.ny * 3.5;
            pr.px = pr.x;
            pr.py = pr.y;
            this.spawnSparks(hx, hy, wall.nx, wall.ny, 5, '#facc15');
            const pan = clamp((hx - this.localPlayer.x) / 600, -0.8, 0.8);
            this.deps.audio.thud(0.32, pan);
          } else {
            this.detonateBunkerExplosive(hx + wall.nx * 4, hy + wall.ny * 4, 'gl', entry.isLocal);
            pr.alive = false;
          }
        } else if (isRpg) {
          this.detonateBunkerExplosive(hx + wall.nx * 4, hy + wall.ny * 4, 'rpg', entry.isLocal);
          pr.alive = false;
        } else if (isFlamer) {
          this.spawnSmokePuff(hx + wall.nx * 4, hy + wall.ny * 4, wall.nx * 40, -35, 11, 0.36, 'rgba(251,146,60,0.48)');
          pr.alive = false;
        } else {
          this.spawnSparks(hx, hy, wall.nx, wall.ny, 5, '#facc15');
          const pan = clamp((hx - this.localPlayer.x) / 600, -0.8, 0.8);
          this.deps.audio.impact(0.42, pan);
          pr.alive = false;
        }
      } else {
        pr.px = x0;
        pr.py = y0;
        pr.x = x1;
        pr.y = y1;
        if (cap < 1 || pr.traveled >= pr.def.range) {
          if (isRpg) {
            this.detonateBunkerExplosive(pr.x, pr.y, 'rpg', entry.isLocal);
          }
          pr.alive = false;
        }
      }

      if (!pr.alive) {
        Projectile.release(pr);
        this.projectiles.splice(i, 1);
      }
    }
  }

  private detonateBunkerExplosive(x: number, y: number, weaponId: 'gl' | 'rpg', applyGameplayDamage: boolean): void {
    const def = WEAPONS[weaponId];
    const radius = def.splashRadius ?? (weaponId === 'rpg' ? 245 : 195);
    this.spawnExplosionVisual(x, y, radius * 0.72, weaponId === 'rpg' ? 0.44 : 0.32);

    // Subtle blast impulse on local player if standing close (purely fun physics feel, zero safe-zone HP damage)
    const p = this.localPlayer;
    if (p.alive) {
      const dx = p.x - x;
      const dy = p.y - 28 - y;
      const d = Math.hypot(dx, dy);
      if (d < radius) {
        const falloff = clamp(1 - d / radius, 0.15, 1);
        const nx = d > 1 ? dx / d : 0;
        const ny = d > 1 ? dy / d - 0.4 : -1;
        const kb = (weaponId === 'rpg' ? 320 : 240) * falloff;
        p.vx += nx * kb;
        p.vy += ny * kb;
      }
    }

    if (applyGameplayDamage) {
      this.applySplashDamage(x, y, radius, def.damage, weaponId);
    }
  }

  private getRangePropHitbox(
    obj: BunkerPlacedObject,
  ): { body: Rect; headCircle?: { x: number; y: number; r: number }; isSideViewBandTarget?: boolean } | null {
    const prop = this.rangeProps.get(obj.uid);
    const worldY = getFloorWorldY(obj.floor) + obj.y;

    switch (obj.itemId) {
      case 'range_target_static': {
        const boardW = obj.width - 12;
        const boardH = obj.height - 52;
        const bx = obj.x + 6;
        const by = worldY + 2;
        return {
          body: { x: bx, y: by, w: boardW, h: boardH },
          isSideViewBandTarget: true,
        };
      }
      case 'range_target_moving': {
        const offX = prop ? prop.movingOffsetX : (obj.width - 56) * 0.5;
        const carCx = obj.flipX ? obj.x + obj.width - (28 + offX) : obj.x + 28 + offX;
        const topY = worldY + obj.height - 118;
        return {
          body: { x: carCx - 20, y: topY, w: 40, h: 68 },
          isSideViewBandTarget: true,
        };
      }
      case 'range_dps_dummy': {
        const cx = obj.x + obj.width * 0.5;
        const base = worldY + obj.height - 14;
        return {
          body: { x: cx - 17, y: base - 86, w: 34, h: 66 },
          headCircle: { x: cx, y: base - 101, r: 13.5 },
        };
      }
      case 'range_steel_popper': {
        if (prop?.knockedDown) return null;
        const cx = obj.x + obj.width * 0.5;
        const base = worldY + obj.height - 10;
        return {
          body: { x: cx - 16, y: base - 94, w: 32, h: 92 },
          headCircle: { x: cx, y: base - 82, r: 10 },
        };
      }
      case 'range_explosive_barrel': {
        if (prop?.detonated) return null;
        return {
          body: { x: obj.x + 6, y: worldY + 4, w: obj.width - 12, h: obj.height - 4 },
        };
      }
      default:
        return null;
    }
  }

  private igniteRangeProp(uid: string): void {
    const prop = this.rangeProps.get(uid);
    if (!prop) return;
    prop.burnT = FLAMER_BURN_DUR;
    if (prop.burnTickT <= 0) prop.burnTickT = FLAMER_BURN_TICK_SEC;
  }

  private applyRangePropHit(
    obj: BunkerPlacedObject,
    damage: number,
    headshot: boolean,
    hitX: number,
    hitY: number,
    dirX: number,
    dirY: number,
    weaponId: WeaponId,
    isBurnTick = false,
  ): void {
    const prop = this.rangeProps.get(obj.uid);
    if (!prop) return;

    prop.hitFlash = 0.16;
    if (!isBurnTick) {
      prop.wobbleVel += (dirX >= 0 ? 1 : -1) * clamp(damage * 0.08, 2.2, 7.5);
    }

    // 2D Side-View Vertical Y Scoring Bands for static & moving shooting range targets!
    const isBandTarget = obj.itemId === 'range_target_static' || obj.itemId === 'range_target_moving';
    let displayText = headshot ? `${damage}!` : `${damage}`;
    let displayColor = isBurnTick ? '#fb923c' : headshot ? '#facc15' : '#f8fafc';
    let isBig = headshot;
    let isCrit = headshot;
    let recordedDmg = damage;

    if (isBandTarget && !isBurnTick && weaponId !== 'gl' && weaponId !== 'rpg' && weaponId !== 'flamer' && weaponId !== 'knife') {
      const box = this.getRangePropHitbox(obj);
      if (box && box.body.h > 0) {
        const relY = clamp((hitY - box.body.y) / box.body.h, 0, 1);
        const band = evaluateTargetBand(relY);
        prop.lastHitZone = band.zone;
        prop.lastHitZoneFlash = 0.45;
        displayText = band.label;
        displayColor = band.color;
        isBig = band.big;
        isCrit = band.isCrit;
        recordedDmg = band.points;
      }
    } else if (isBandTarget && (weaponId === 'gl' || weaponId === 'rpg' || weaponId === 'flamer')) {
      prop.lastHitZone = 'bullseye';
      prop.lastHitZoneFlash = 0.45;
      displayText = weaponId === 'flamer' ? `${damage}` : `${damage}!`;
      displayColor = '#fb923c';
      isBig = weaponId !== 'flamer';
    }

    // Record shooting range metrics (strictly local, zero ranked impact)
    this.rangeStats.shotsHit += 1;
    this.rangeStats.totalDamage += recordedDmg;
    if (recordedDmg > this.rangeStats.bestHit) this.rangeStats.bestHit = recordedDmg;
    if (isCrit) this.rangeStats.bullseyes += 1;
    this.rangeStats.lastHitAt = this.time;
    this.dpsSamples.push({ at: this.time, damage: recordedDmg });
    this.updateRollingDps();

    if (!isBurnTick) {
      this.deps.audio.hit(isCrit, 0.65);
      this.spawnSparks(hitX, hitY, -dirX, -dirY, isCrit ? 10 : 6, displayColor);
    }
    this.spawnDamageNumber(hitX, hitY - 10, displayText, displayColor, isBig);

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
    prop.burnT = 0;
    prop.respawnTimer = BARREL_RESPAWN_SEC;
    prop.respawnProgress = 0;
    this.rangeStats.targetsDowned += 1;

    const worldY = getFloorWorldY(obj.floor) + obj.y;
    const cx = obj.x + obj.width / 2;
    const cy = worldY + obj.height / 2;
    this.spawnExplosionVisual(cx, cy, 128, 0.34);
    this.spawnDamageNumber(cx, worldY - 12, 'BOOM!', '#fb923c', true);

    // Rebuild static world colliders so detonated barrel doesn't block movement while respawning
    this.rebuildStaticWorldColliders();
    this.refreshDynamicSolids();
  }

  private applySplashDamage(
    cx: number,
    cy: number,
    radius: number,
    baseDamage: number,
    weaponId: WeaponId,
  ): void {
    const objs = this.getActiveUnlockedObjects();
    for (const obj of objs) {
      const box = this.getRangePropHitbox(obj);
      if (!box) continue;
      const ox = box.body.x + box.body.w / 2;
      const oy = box.body.y + box.body.h / 2;
      const dist = Math.hypot(ox - cx, oy - cy);
      if (dist <= radius) {
        const falloff = clamp(1 - (dist / radius) * 0.52, 0.45, 1);
        const dmg = Math.max(15, Math.round(baseDamage * falloff));
        this.applyRangePropHit(obj, dmg, false, ox, oy, Math.sign(ox - cx) || 1, -0.4, weaponId);
      }
    }

    if (this.sparringEnabled) {
      for (const rv of this.visitors.values()) {
        if (!rv.sparring || !rv.stickman.alive) continue;
        const c = rv.stickman.center();
        const dist = Math.hypot(c.x - cx, c.y - cy);
        if (dist <= radius) {
          const falloff = clamp(1 - (dist / radius) * 0.52, 0.45, 1);
          const dmg = Math.max(15, Math.round(baseDamage * falloff));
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
    const objs = this.getActiveUnlockedObjects();
    const objMap = new Map<string, BunkerPlacedObject>(objs.map((o) => [o.uid, o]));

    for (const prop of this.rangeProps.values()) {
      const obj = objMap.get(prop.uid);
      if (!obj) continue;

      if (prop.hitFlash > 0) prop.hitFlash = Math.max(0, prop.hitFlash - dt);
      if (prop.lastHitZoneFlash && prop.lastHitZoneFlash > 0) {
        prop.lastHitZoneFlash = Math.max(0, prop.lastHitZoneFlash - dt);
      }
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

      // Flamer burn DoT ticks on range targets / dummies / poppers / barrels
      if (prop.burnT > 0 && !prop.detonated && !prop.knockedDown) {
        prop.burnT = Math.max(0, prop.burnT - dt);
        prop.burnTickT -= dt;
        if (prop.burnTickT <= 0) {
          prop.burnTickT = FLAMER_BURN_TICK_SEC;
          const box = this.getRangePropHitbox(obj);
          if (box) {
            const bx = box.body.x + box.body.w * 0.5;
            const by = box.body.y + box.body.h * 0.4;
            this.spawnSmokePuff(bx + rand(-8, 8), by, rand(-16, 16), -45, 9, 0.35, 'rgba(251,146,60,0.58)');
            this.applyRangePropHit(obj, FLAMER_BURN_TICK_DMG, false, bx, by, 0, -1, 'flamer', true);
          }
        }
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
          const wy = getFloorWorldY(obj.floor) + obj.y;
          this.spawnSparks(obj.x + obj.width / 2, wy + obj.height / 2, 0, -1, 8, '#facc15');
        }
      }
    }

    if (solidsDirty) {
      this.rebuildStaticWorldColliders();
      this.refreshDynamicSolids();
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
  // CONTINUOUS 3-FLOOR WORLD GEOMETRY & COMPOSITE HITBOXES
  // ==========================================================================

  private getActiveAllObjects(): readonly BunkerPlacedObject[] {
    if (this.editorOverrides.objects) return this.editorOverrides.objects;
    return this.bunker.objects;
  }

  private getActiveUnlockedObjects(): BunkerPlacedObject[] {
    const unlockedSet = new Set<FloorId>(this.bunker.unlockedFloors);
    return this.getActiveAllObjects().filter((o) => unlockedSet.has(o.floor));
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
    const objs = this.getActiveAllObjects();
    let sig = `${this.bunker.unlockedFloors.join(',')}|${objs.length}`;
    for (let i = 0; i < objs.length; i++) {
      const o = objs[i];
      sig += `|${o.uid}:${o.floor},${o.x},${o.y},${o.flipX ? 1 : 0}`;
    }
    if (sig !== this.lastWorldSig) {
      this.lastWorldSig = sig;
      this.rebuildWorldState();
      this.refreshDynamicSolids();
    }
  }

  private rebuildWorldState(): void {
    const objs = this.getActiveUnlockedObjects();
    const keepUids = new Set<string>();

    for (const obj of objs) {
      keepUids.add(obj.uid);
      const existing = this.rangeProps.get(obj.uid);
      if (existing) {
        existing.floor = obj.floor;
      } else {
        this.rangeProps.set(obj.uid, {
          uid: obj.uid,
          itemId: obj.itemId,
          floor: obj.floor,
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
          burnT: 0,
          burnTickT: 0,
        });
      }
    }
    for (const uid of this.rangeProps.keys()) {
      if (!keepUids.has(uid)) this.rangeProps.delete(uid);
    }

    this.rebuildStaticWorldColliders();
  }

  private rebuildStaticWorldColliders(): void {
    const unlockedSet = new Set<FloorId>(this.bunker.unlockedFloors);
    const moveSolids: Solid[] = [
      // Continuous vertical outer walls (climbable!)
      { x: -40, y: -60, w: 40, h: BUNKER_WORLD_HEIGHT + 120, kind: 'wall', oneWay: false, climbable: true },
      { x: BUNKER_WORLD_WIDTH, y: -60, w: 40, h: BUNKER_WORLD_HEIGHT + 120, kind: 'wall', oneWay: false, climbable: true },
      // Top roof slab & bottom bedrock
      { x: -40, y: -48, w: BUNKER_WORLD_WIDTH + 80, h: 48, kind: 'ceiling', oneWay: false, climbable: false },
      { x: -40, y: BUNKER_WORLD_HEIGHT, w: BUNKER_WORLD_WIDTH + 80, h: 54, kind: 'ground', oneWay: false, climbable: false },
      // Left elevator shaft outer wall (x = 0..36, full height)
      { x: 0, y: 0, w: BUNKER_SHAFT_X, h: BUNKER_WORLD_HEIGHT, kind: 'wall', oneWay: false, climbable: false },
      // Concrete floor slabs between F+2/F+1 (y = 560..608) and F+1/F-1 (y = 1248..1296), leaving shaft x=36..148 open!
      { x: SHAFT_RIGHT_X, y: 560, w: BUNKER_WORLD_WIDTH - SHAFT_RIGHT_X, h: BUNKER_SLAB_H, kind: 'ground', oneWay: false, climbable: false },
      { x: SHAFT_RIGHT_X, y: 1248, w: BUNKER_WORLD_WIDTH - SHAFT_RIGHT_X, h: BUNKER_SLAB_H, kind: 'ground', oneWay: false, climbable: false },
    ];
    const bulletSolids: Solid[] = [...moveSolids];
    const ladders: Rect[] = [];
    const ramps: BunkerRampRuntime[] = [];
    const debugColliders: BunkerDebugCollider[] = [
      // Show slabs in debug overlay
      { x: SHAFT_RIGHT_X, y: 560, w: BUNKER_WORLD_WIDTH - SHAFT_RIGHT_X, h: BUNKER_SLAB_H, kind: 'solid' },
      { x: SHAFT_RIGHT_X, y: 1248, w: BUNKER_WORLD_WIDTH - SHAFT_RIGHT_X, h: BUNKER_SLAB_H, kind: 'solid' },
    ];

    // Shaft wall lintels above unlocked doorways & permanent welded security shutters on locked floors
    for (const f of ALL_FLOOR_IDS) {
      const fTop = getFloorWorldY(f);
      const fDeck = getFloorDeckWorldY(f);
      if (!unlockedSet.has(f)) {
        const shutter: Solid = {
          x: SHAFT_RIGHT_X - 4, // 144..158
          y: fTop,
          w: 14,
          h: fDeck - fTop,
          kind: 'wall',
          oneWay: false,
          climbable: false,
        };
        moveSolids.push(shutter);
        bulletSolids.push(shutter);
        debugColliders.push({ x: shutter.x, y: shutter.y, w: shutter.w, h: shutter.h, kind: 'solid' });
      } else {
        // Upper shaft wall above the 128px cabin doorway so player cannot jump over cabin roof into shaft
        const lintelH = Math.max(0, fDeck - BUNKER_CABIN_H - fTop);
        if (lintelH > 4) {
          const lintel: Solid = {
            x: SHAFT_RIGHT_X - 4,
            y: fTop,
            w: 10,
            h: lintelH,
            kind: 'wall',
            oneWay: false,
            climbable: true,
          };
          moveSolids.push(lintel);
          bulletSolids.push(lintel);
        }
      }
    }

    this.solidToObjectUid.clear();

    // Composite / stepped item colliders via getItemColliders(item, Boolean(obj.flipX))
    const objs = this.getActiveUnlockedObjects();
    for (const obj of objs) {
      const item = BUNKER_CATALOG_MAP[obj.itemId];
      if (!item) continue;

      // Detonated explosive barrel doesn't block movement while respawning
      if (obj.itemId === 'range_explosive_barrel' && this.rangeProps.get(obj.uid)?.detonated) {
        continue;
      }

      const defs = getItemColliders(item, Boolean(obj.flipX));
      if (defs.length === 0) continue;

      const floorWorldY = getFloorWorldY(obj.floor);
      for (const c of defs) {
        const wx = obj.x + c.x;
        const wy = floorWorldY + obj.y + c.y;

        if (c.kind === 'solid') {
          const solid: Solid = {
            x: wx,
            y: wy,
            w: c.w,
            h: c.h,
            kind: c.climbable ? 'wall' : 'crate',
            oneWay: false,
            climbable: Boolean(c.climbable),
          };
          moveSolids.push(solid);
          this.solidToObjectUid.set(solid, obj.uid);
          // Explosive barrels are hit directly via range prop hitbox (don't occlude them with wall raycast)
          if (obj.itemId !== 'range_explosive_barrel') {
            bulletSolids.push(solid);
          }
          debugColliders.push({ x: wx, y: wy, w: c.w, h: c.h, kind: 'solid' });
        } else if (c.kind === 'oneWay') {
          const plat: Solid = {
            x: wx,
            y: wy,
            w: c.w,
            h: c.h,
            kind: 'platform',
            oneWay: true,
            climbable: false,
          };
          moveSolids.push(plat);
          this.solidToObjectUid.set(plat, obj.uid);
          debugColliders.push({ x: wx, y: wy, w: c.w, h: c.h, kind: 'oneWay' });
        } else if (c.kind === 'ladder') {
          ladders.push({ x: wx, y: wy, w: c.w, h: c.h });
          debugColliders.push({ x: wx, y: wy, w: c.w, h: c.h, kind: 'ladder' });
        } else if (c.kind === 'ramp_lr' || c.kind === 'ramp_rl') {
          ramps.push({ uid: obj.uid, x: wx, y: wy, w: c.w, h: c.h, kind: c.kind });
          debugColliders.push({ x: wx, y: wy, w: c.w, h: c.h, kind: c.kind });
        }
      }
    }

    this.staticMoveSolids = moveSolids;
    this.staticBulletSolids = bulletSolids;
    this.staticLadders = ladders;
    this.staticDebugColliders = debugColliders;
    this.ramps = ramps;
  }

  /** Appends current-frame physical elevator cabin & landing safety door solids cleanly. */
  private refreshDynamicSolids(): void {
    const move = this.staticMoveSolids.slice();
    const bullet = this.staticBulletSolids.slice();
    const cabinDeckY = this.elevator.cabinDeckY;

    // Physical elevator cabin floor deck (flush across shaft 36..148 so zero threshold gap!)
    const cabinDeck: Solid = {
      x: BUNKER_SHAFT_X,
      y: cabinDeckY,
      w: BUNKER_SHAFT_W,
      h: BUNKER_CABIN_DECK_H,
      kind: 'ground',
      oneWay: false,
      climbable: false,
    };
    // Physical elevator cabin roof
    const cabinRoof: Solid = {
      x: BUNKER_SHAFT_X,
      y: cabinDeckY - BUNKER_CABIN_H,
      w: BUNKER_SHAFT_W,
      h: 10,
      kind: 'ceiling',
      oneWay: false,
      climbable: false,
    };
    move.push(cabinDeck, cabinRoof);
    bullet.push(cabinDeck, cabinRoof);

    // Temporary right-side cabin door solid while moving or doors closed
    if (this.elevator.moving || this.elevator.doorOpen < 0.7) {
      const cabinDoor: Solid = {
        x: SHAFT_RIGHT_X - 8,
        y: cabinDeckY - BUNKER_CABIN_H,
        w: 8,
        h: BUNKER_CABIN_H,
        kind: 'wall',
        oneWay: false,
        climbable: false,
      };
      move.push(cabinDoor);
    }

    // Automatic landing safety doors on unlocked floors whenever cabin is NOT docked & open at that floor
    // Prevents falling down an empty shaft or getting trapped beneath the elevator cabin!
    for (const f of this.bunker.unlockedFloors) {
      const deckY = getFloorDeckWorldY(f);
      const cabinDockedOpenHere =
        !this.elevator.moving && Math.abs(cabinDeckY - deckY) < 6 && this.elevator.doorOpen >= 0.65;
      if (!cabinDockedOpenHere) {
        const landingGate: Solid = {
          x: SHAFT_RIGHT_X - 4,
          y: deckY - BUNKER_CABIN_H,
          w: 8,
          h: BUNKER_CABIN_H,
          kind: 'wall',
          oneWay: false,
          climbable: false,
        };
        move.push(landingGate);
      }
    }

    this.moveSolids = move;
    this.bulletSolids = bullet;
    this.collisionMap = { solids: this.moveSolids, ladders: this.staticLadders };
  }

  private buildDebugCollidersSnapshot(): BunkerDebugCollider[] {
    const out = this.staticDebugColliders.slice();
    const cabinDeckY = this.elevator.cabinDeckY;
    out.push(
      { x: BUNKER_SHAFT_X, y: cabinDeckY, w: BUNKER_SHAFT_W, h: BUNKER_CABIN_DECK_H, kind: 'elevator' },
      { x: BUNKER_SHAFT_X, y: cabinDeckY - BUNKER_CABIN_H, w: BUNKER_SHAFT_W, h: 10, kind: 'elevator' },
    );
    if (this.elevator.moving || this.elevator.doorOpen < 0.7) {
      out.push({ x: SHAFT_RIGHT_X - 8, y: cabinDeckY - BUNKER_CABIN_H, w: 8, h: BUNKER_CABIN_H, kind: 'elevator' });
    }
    return out;
  }

  // ==========================================================================
  // VISITORS, CAMERA & VISUAL FX HELPERS
  // ==========================================================================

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
    const deckY = getFloorDeckWorldY(info.floor ?? 1);
    st.spawn(ELEVATOR_SPAWN_X + 26, deckY);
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

      let da = rv.targetAim - s.aim;
      while (da > Math.PI) da -= Math.PI * 2;
      while (da < -Math.PI) da += Math.PI * 2;
      s.aim += da * k;

      if (s.grounded && !s.crouching && !s.rolling) {
        s.runPhase += Math.abs(s.vx) * dt * 0.052;
      }
      if ((s.onLadder || s.onWall !== 0) && Math.abs(s.vy) > 5) {
        s.climbPhase += dt * 13;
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

    // Show a clean floor + glimpses of adjacent vertical slabs & elevator shaft
    const desiredH = 740;
    const aspect = this.lastPxW / this.lastPxH;
    this.camera.setViewWidth(clamp(desiredH * aspect, 880, 1340));
    this.camera.resize(this.lastPxW, this.lastPxH, this.lastCssW, this.lastCssH);
  }

  private updateCamera(dt: number, aimWorld: { x: number; y: number }, editing: boolean): void {
    const p = this.localPlayer;
    this.camera.update(
      dt,
      p.x,
      p.y - 44,
      aimWorld.x,
      aimWorld.y,
      BUNKER_WORLD_WIDTH,
      BUNKER_WORLD_HEIGHT + 48,
      !editing && !this.elevator.moving,
      0,
    );

    // Clamp cleanly to continuous 3-floor world bounds
    const minY = this.camera.viewH * 0.5 - 52;
    const maxY = BUNKER_WORLD_HEIGHT + 56 - this.camera.viewH * 0.5;
    if (minY <= maxY) {
      this.camera.y = clamp(this.camera.y, minY, maxY);
    } else {
      this.camera.y = BUNKER_WORLD_HEIGHT * 0.5;
    }

    if (this.camera.viewW >= BUNKER_WORLD_WIDTH + 88) {
      this.camera.x = BUNKER_WORLD_WIDTH * 0.5;
    } else {
      this.camera.x = clamp(
        this.camera.x,
        this.camera.viewW * 0.5 - 44,
        BUNKER_WORLD_WIDTH + 44 - this.camera.viewW * 0.5,
      );
    }
  }

  private clearProjectiles(): void {
    for (let i = 0; i < this.projectiles.length; i++) {
      Projectile.release(this.projectiles[i].proj);
    }
    this.projectiles.length = 0;
    this.projectileVisuals.length = 0;
  }

  private spawnTracer(x0: number, y0: number, x1: number, y1: number, wid: WeaponId): void {
    const color =
      wid === 'sniper'
        ? '#38bdf8'
        : wid === 'shotgun'
          ? '#fde047'
          : '#fef08a';
    const width = wid === 'sniper' ? 2.5 : 1.6;
    if (this.tracers.length > 56) this.tracers.shift();
    this.tracers.push({ x0, y0, x1, y1, life: 0.085, maxLife: 0.085, color, width });
  }

  private spawnMuzzleFlash(x: number, y: number, angle: number, wid: WeaponId): void {
    const size = wid === 'shotgun' || wid === 'sniper' || wid === 'rpg' ? 16 : 11;
    const color = wid === 'flamer' ? '#fb923c' : '#fde047';
    if (this.muzzleFlashes.length > 24) this.muzzleFlashes.shift();
    this.muzzleFlashes.push({ x, y, angle, life: 0.055, maxLife: 0.055, size, color });
  }

  private ejectShellCasing(x: number, y: number, aimAngle: number, wid: WeaponId): void {
    if (wid === 'knife' || wid === 'flamer' || wid === 'rpg' || wid === 'revolver') return;
    if (this.shellCasings.length > 48) this.shellCasings.shift();
    const backDir = Math.cos(aimAngle) >= 0 ? -1 : 1;
    const color = wid === 'shotgun' ? '#dc2626' : wid === 'gl' ? '#f59e0b' : '#eab308';
    this.shellCasings.push({
      x,
      y,
      vx: backDir * rand(65, 145) + rand(-25, 25),
      vy: rand(-190, -110),
      rot: rand(0, Math.PI * 2),
      vrot: rand(-18, 18),
      life: rand(1.1, 1.7),
      color,
    });
  }

  private spawnSmokePuff(
    x: number,
    y: number,
    vx: number,
    vy: number,
    r: number,
    life: number,
    color: string,
  ): void {
    if (this.smokePuffs.length > 120) this.smokePuffs.shift();
    this.smokePuffs.push({ x, y, vx, vy, r, life, maxLife: life, color });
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
      if (this.sparks.length > 160) this.sparks.shift();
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

  private spawnExplosionVisual(x: number, y: number, radius: number, shakeAmt = 0.34): void {
    const pan = clamp((x - this.localPlayer.x) / 600, -0.85, 0.85);
    this.deps.audio.explosion(0.78, pan);
    this.camera.shake(shakeAmt);
    this.blastRings.push({ x, y, maxR: radius, life: 0.38, maxLife: 0.38, color: '#fb923c' });
    this.blastRings.push({ x, y, maxR: radius * 0.62, life: 0.25, maxLife: 0.25, color: '#fef08a' });
    this.spawnSparks(x, y, 0, -1, 20, '#fb923c');
    this.spawnSparks(x, y, 0, -1, 12, '#facc15');
    for (let i = 0; i < 8; i++) {
      const ang = (Math.PI * 2 * i) / 8 + rand(-0.25, 0.25);
      const spd = rand(45, 135);
      this.spawnSmokePuff(
        x + Math.cos(ang) * rand(4, 18),
        y + Math.sin(ang) * rand(4, 18),
        Math.cos(ang) * spd,
        Math.sin(ang) * spd - 35,
        rand(14, 24),
        rand(0.45, 0.8),
        i % 2 === 0 ? 'rgba(71,85,105,0.62)' : 'rgba(251,146,60,0.45)',
      );
    }
  }

  private spawnDamageNumber(x: number, y: number, text: string, color: string, big = false): void {
    if (this.floatingNumbers.length > 40) this.floatingNumbers.shift();
    this.floatingNumbers.push({
      x: x + rand(-8, 8),
      y,
      vy: big ? -60 : -46,
      text,
      color,
      life: big ? 0.98 : 0.74,
      maxLife: big ? 0.98 : 0.74,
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
    for (let i = this.smokePuffs.length - 1; i >= 0; i--) {
      const sm = this.smokePuffs[i];
      sm.life -= dt;
      if (sm.life <= 0) {
        this.smokePuffs.splice(i, 1);
        continue;
      }
      sm.x += sm.vx * dt;
      sm.y += sm.vy * dt;
      sm.vx *= Math.max(0.5, 1 - dt * 2.4);
      sm.vy -= 18 * dt;
      sm.r += dt * 14;
    }
    for (let i = this.shellCasings.length - 1; i >= 0; i--) {
      const c = this.shellCasings[i];
      c.life -= dt;
      if (c.life <= 0) {
        this.shellCasings.splice(i, 1);
        continue;
      }
      c.vy += 980 * dt;
      const nx = c.x + c.vx * dt;
      const ny = c.y + c.vy * dt;
      const deckY = getFloorDeckWorldY(getFloorAtWorldY(c.y));
      if (ny >= deckY - 2 && c.y <= deckY + 4 && c.vy > 0) {
        c.y = deckY - 2;
        c.vy = -c.vy * 0.42;
        c.vx *= 0.65;
        c.vrot *= 0.6;
      } else {
        c.x = nx;
        c.y = ny;
      }
      c.rot += c.vrot * dt;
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
      onWall: p.onWall,
      onLadder: p.onLadder,
      elevatorY: Math.round(this.elevator.cabinDeckY * 10) / 10,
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
