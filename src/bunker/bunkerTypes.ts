import type { SkinLoadout } from '../data/skins';
import type {
  BunkerBackdropId,
  BunkerCatalogItem,
  BunkerLightingPresetId,
  BunkerPlacedObject,
  BunkerRecord,
  FloorId,
} from '../data/bunkerCatalog';
import type { WeaponId } from '../core/types';

export interface BunkerEnterRequest {
  bunker: BunkerRecord;
  ownerName: string;
  ownerLevel: number;
  isOwner: boolean;
  unlockedAchievements?: string[];
}

export interface BunkerVisitorInfo {
  socketId: string;
  userId: string | null;
  guestId: string | null;
  callsign: string;
  level: number;
  skin: SkinLoadout;
  floor: FloorId;
  weaponId: WeaponId;
  sparring: boolean;
  isOwner: boolean;
  isAdmin?: boolean;
}

export interface BunkerRemoteStatePacket {
  socketId: string;
  x: number;
  y: number;
  vx: number;
  vy: number;
  aim: number;
  facing: number;
  floor: FloorId;
  crouching: boolean;
  grounded: boolean;
  rollT: number;
  weaponId: WeaponId;
  hp: number;
  alive: boolean;
  sparring: boolean;
}

export interface BunkerRemoteShotPacket {
  socketId: string;
  floor: FloorId;
  x: number;
  y: number;
  angle: number;
  weaponId: WeaponId;
}

export interface BunkerSparHitPacket {
  targetSocketId: string;
  damage: number;
  weaponId: WeaponId;
  headshot: boolean;
  dirX: number;
  dirY: number;
}

export interface BunkerSparDamagedPacket {
  attackerSocketId: string;
  attackerName: string;
  targetSocketId: string;
  damage: number;
  weaponId: WeaponId;
  headshot: boolean;
  dirX: number;
  dirY: number;
}

export interface BunkerRangeStats {
  shotsHit: number;
  totalDamage: number;
  rollingDps: number;
  bestHit: number;
  bullseyes: number;
  targetsDowned: number;
  lastHitAt: number;
}

export interface BunkerInspectInfo {
  obj: BunkerPlacedObject;
  item: BunkerCatalogItem;
  earnedLabel: string;
  earnedDetail: string;
}

export interface BunkerInteractHint {
  kind: 'elevator_up' | 'elevator_down' | 'inspect' | 'weapon_rack' | 'light_switch' | 'jukebox' | 'ammo';
  label: string;
  sublabel?: string;
  worldX: number;
  worldY: number;
  targetFloor?: FloorId;
  obj?: BunkerPlacedObject;
  item?: BunkerCatalogItem;
}

export interface BunkerEditorSnapshot {
  editing: boolean;
  dirty: boolean;
  saving: boolean;
  snapToGrid: boolean;
  gridSize: number;
  selectedUid: string | null;
  placingItemId: string | null;
  objectCount: number;
  maxObjects: number;
  draftThemeId: string;
  draftLighting: BunkerLightingPresetId;
  draftBackdrop: BunkerBackdropId;
  statusMsg: string;
  statusErr: boolean;
}

export interface BunkerSceneHudSnapshot {
  ownerUserId: string;
  ownerName: string;
  ownerLevel: number;
  bunkerTitle: string;
  isOwner: boolean;
  currentFloor: FloorId;
  unlockedFloors: FloorId[];
  visitorCount: number;
  visitorsOnOtherFloors: { floor: FloorId; count: number }[];
  sparringEnabled: boolean;
  localHp: number;
  localMaxHp: number;
  localAlive: boolean;
  respawnSec: number;
  equippedWeaponId: WeaponId;
  ammo: number;
  magSize: number;
  reloading: boolean;
  rangeStats: BunkerRangeStats;
  interactHint: BunkerInteractHint | null;
  inspecting: BunkerInspectInfo | null;
  editor: BunkerEditorSnapshot;
  toast: { text: string; kind: 'info' | 'ok' | 'err' } | null;
}
