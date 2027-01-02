import type { Socket } from 'socket.io-client';
import type {
  BunkerRemoteShotPacket,
  BunkerRemoteStatePacket,
  BunkerSparDamagedPacket,
  BunkerSparHitPacket,
  BunkerVisitorInfo,
} from '../bunker/bunkerTypes';
import type { WeaponId } from '../core/types';
import type { BunkerRecord, FloorId } from '../data/bunkerCatalog';
import type { SkinLoadout } from '../data/skins';

const CLIENT_STATE_MIN_INTERVAL_MS = 40; // ~25 Hz client-side throttle
const CLIENT_SHOT_MIN_INTERVAL_MS = 35; // supports flamer/smg rapid fire streams
const ACK_TIMEOUT_MS = 5000;

export interface BunkerNetHandlers {
  onVisitorJoined?: (visitor: BunkerVisitorInfo) => void;
  onVisitorLeft?: (socketId: string) => void;
  onRemoteState?: (state: BunkerRemoteStatePacket) => void;
  onRemoteShot?: (shot: BunkerRemoteShotPacket) => void;
  onSparStateChanged?: (socketId: string, sparring: boolean) => void;
  onSparDamaged?: (event: BunkerSparDamagedPacket) => void;
  onLayoutUpdated?: (ownerUserId: string, bunker: BunkerRecord) => void;
  onDisconnected?: () => void;
}

export interface BunkerJoinParams {
  ownerUserId: string;
  callsign: string;
  level: number;
  skin: SkinLoadout;
  floor: FloorId;
  weaponId: WeaponId;
  isGuest: boolean;
  guestId?: string;
}

export interface BunkerJoinResult {
  ok: boolean;
  visitors: BunkerVisitorInfo[];
  error?: string;
}

interface JoinAckPayload {
  ok?: boolean;
  ownerUserId?: string;
  visitors?: BunkerVisitorInfo[];
  error?: string;
}

interface SparToggleAckPayload {
  ok?: boolean;
  sparring?: boolean;
  error?: string;
}

function nowMs(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}

/**
 * Real-time Socket.io client layer for Streka Phase 2 Bunkers.
 *
 * Reuses the app's existing Socket.io connection via `getSocket()` and binds/unbinds
 * only `bunker:*` listeners by exact reference so competitive match, social, and
 * inbox listeners on the same socket are never disturbed.
 */
export class BunkerNetClient {
  private readonly getSocket: () => Socket | null;
  private attachedSocket: Socket | null = null;
  private handlers: BunkerNetHandlers = {};
  private _activeOwnerUserId: string | null = null;
  private lastStateSentAt = 0;
  private lastSentFloor: FloorId | null = null;
  private lastShotSentAt = 0;

  // Bound event listener references so detach() removes only our handlers.
  private readonly handleVisitorJoined = (data: { visitor?: BunkerVisitorInfo }): void => {
    if (data?.visitor) this.handlers.onVisitorJoined?.(data.visitor);
  };

  private readonly handleVisitorLeft = (data: { socketId?: string }): void => {
    if (typeof data?.socketId === 'string' && data.socketId) {
      this.handlers.onVisitorLeft?.(data.socketId);
    }
  };

  private readonly handleRemoteState = (packet: BunkerRemoteStatePacket): void => {
    if (packet && typeof packet.socketId === 'string') {
      const normalized: BunkerRemoteStatePacket = {
        ...packet,
        onWall: packet.onWall === -1 ? -1 : packet.onWall === 1 ? 1 : 0,
        onLadder: Boolean(packet.onLadder),
        ...(typeof packet.elevatorY === 'number' && Number.isFinite(packet.elevatorY)
          ? { elevatorY: packet.elevatorY }
          : {}),
      };
      this.handlers.onRemoteState?.(normalized);
    }
  };

  private readonly handleRemoteShot = (packet: BunkerRemoteShotPacket): void => {
    if (packet && typeof packet.socketId === 'string') {
      this.handlers.onRemoteShot?.(packet);
    }
  };

  private readonly handleSparState = (data: { socketId?: string; sparring?: boolean }): void => {
    if (typeof data?.socketId === 'string' && data.socketId) {
      this.handlers.onSparStateChanged?.(data.socketId, Boolean(data.sparring));
    }
  };

  private readonly handleSparDamaged = (packet: BunkerSparDamagedPacket): void => {
    if (packet && typeof packet.targetSocketId === 'string') {
      this.handlers.onSparDamaged?.(packet);
    }
  };

  private readonly handleLayoutUpdated = (data: { ownerUserId?: string; bunker?: BunkerRecord }): void => {
    if (typeof data?.ownerUserId === 'string' && data.bunker) {
      this.handlers.onLayoutUpdated?.(data.ownerUserId, data.bunker);
    }
  };

  private readonly handleDisconnect = (): void => {
    const wasInBunker = this._activeOwnerUserId !== null;
    this._activeOwnerUserId = null;
    this.lastStateSentAt = 0;
    this.lastSentFloor = null;
    this.lastShotSentAt = 0;
    if (wasInBunker) {
      this.handlers.onDisconnected?.();
    }
  };

  constructor(getSocket: () => Socket | null) {
    this.getSocket = getSocket;
  }

  get activeOwnerUserId(): string | null {
    return this._activeOwnerUserId;
  }

  get localSocketId(): string | null {
    const s = this.getSocket();
    return s?.id ?? null;
  }

  setHandlers(handlers: BunkerNetHandlers): void {
    this.handlers = handlers;
  }

  attach(): void {
    const s = this.getSocket();
    if (s === this.attachedSocket) return;
    if (this.attachedSocket) {
      this.unbindSocket(this.attachedSocket);
    }
    if (!s) return;

    s.on('bunker:visitor_joined', this.handleVisitorJoined);
    s.on('bunker:visitor_left', this.handleVisitorLeft);
    s.on('bunker:state', this.handleRemoteState);
    s.on('bunker:shot', this.handleRemoteShot);
    s.on('bunker:spar_state', this.handleSparState);
    s.on('bunker:spar_damaged', this.handleSparDamaged);
    s.on('bunker:layout_updated', this.handleLayoutUpdated);
    s.on('disconnect', this.handleDisconnect);
    this.attachedSocket = s;
  }

  detach(): void {
    if (this.attachedSocket) {
      this.unbindSocket(this.attachedSocket);
    }
  }

  private unbindSocket(s: Socket): void {
    s.off('bunker:visitor_joined', this.handleVisitorJoined);
    s.off('bunker:visitor_left', this.handleVisitorLeft);
    s.off('bunker:state', this.handleRemoteState);
    s.off('bunker:shot', this.handleRemoteShot);
    s.off('bunker:spar_state', this.handleSparState);
    s.off('bunker:spar_damaged', this.handleSparDamaged);
    s.off('bunker:layout_updated', this.handleLayoutUpdated);
    s.off('disconnect', this.handleDisconnect);
    if (this.attachedSocket === s) {
      this.attachedSocket = null;
    }
  }

  private waitForConnected(socket: Socket, timeoutMs = 3500): Promise<boolean> {
    if (socket.connected) return Promise.resolve(true);
    if (!socket.active) return Promise.resolve(false);
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        cleanup();
        resolve(socket.connected);
      }, timeoutMs);
      const onConnect = () => {
        cleanup();
        resolve(true);
      };
      const onError = () => {
        cleanup();
        resolve(false);
      };
      const cleanup = () => {
        clearTimeout(timer);
        socket.off('connect', onConnect);
        socket.off('connect_error', onError);
      };
      socket.once('connect', onConnect);
      socket.once('connect_error', onError);
    });
  }

  async joinBunker(params: BunkerJoinParams): Promise<BunkerJoinResult> {
    const s = this.getSocket();
    if (!s) {
      return { ok: false, visitors: [], error: 'Not connected to server.' };
    }

    // Ensure listeners are attached to the active socket instance.
    this.attach();

    if (!s.connected) {
      const connected = await this.waitForConnected(s);
      if (!connected) {
        return { ok: false, visitors: [], error: 'Socket is not connected.' };
      }
    }

    return new Promise<BunkerJoinResult>((resolve) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        resolve({ ok: false, visitors: [], error: 'Bunker join timed out.' });
      }, ACK_TIMEOUT_MS);

      s.emit('bunker:join', params, (res?: JoinAckPayload) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);

        if (res?.ok) {
          this._activeOwnerUserId = res.ownerUserId || params.ownerUserId.trim().toLowerCase();
          this.lastStateSentAt = 0;
          this.lastSentFloor = params.floor;
          this.lastShotSentAt = 0;
          resolve({
            ok: true,
            visitors: Array.isArray(res.visitors) ? res.visitors : [],
          });
        } else {
          this._activeOwnerUserId = null;
          resolve({
            ok: false,
            visitors: [],
            error: res?.error || 'Unable to join bunker.',
          });
        }
      });
    });
  }

  leaveBunker(): void {
    const hadBunker = this._activeOwnerUserId !== null;
    this._activeOwnerUserId = null;
    this.lastStateSentAt = 0;
    this.lastSentFloor = null;
    this.lastShotSentAt = 0;

    if (!hadBunker) return;
    const s = this.getSocket();
    if (s?.connected) {
      s.emit('bunker:leave');
    }
  }

  sendState(state: Omit<BunkerRemoteStatePacket, 'socketId'>): void {
    if (!this._activeOwnerUserId) return;
    const s = this.getSocket();
    if (!s?.connected) return;

    const now = nowMs();
    const floorChanged = this.lastSentFloor !== null && state.floor !== this.lastSentFloor;
    if (!floorChanged && now - this.lastStateSentAt < CLIENT_STATE_MIN_INTERVAL_MS) {
      return;
    }

    this.lastStateSentAt = now;
    this.lastSentFloor = state.floor;
    s.volatile.emit('bunker:state', state);
  }

  sendShot(shot: Omit<BunkerRemoteShotPacket, 'socketId'>): void {
    if (!this._activeOwnerUserId) return;
    const s = this.getSocket();
    if (!s?.connected) return;

    const now = nowMs();
    if (now - this.lastShotSentAt < CLIENT_SHOT_MIN_INTERVAL_MS) {
      return;
    }

    this.lastShotSentAt = now;
    s.emit('bunker:shot', shot);
  }

  async setSparring(enabled: boolean): Promise<boolean> {
    if (!this._activeOwnerUserId) return false;
    const s = this.getSocket();
    if (!s?.connected) return false;

    return new Promise<boolean>((resolve) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        resolve(false);
      }, ACK_TIMEOUT_MS);

      s.emit('bunker:spar_toggle', { enabled: Boolean(enabled) }, (res?: SparToggleAckPayload) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(Boolean(res?.ok && res.sparring));
      });
    });
  }

  sendSparHit(hit: BunkerSparHitPacket): void {
    if (!this._activeOwnerUserId) return;
    const s = this.getSocket();
    if (!s?.connected) return;
    s.emit('bunker:spar_hit', hit);
  }

  broadcastLayout(ownerUserId: string, bunker: BunkerRecord): void {
    const s = this.getSocket();
    if (!s?.connected) return;
    s.emit('bunker:layout_broadcast', { ownerUserId, bunker });
  }
}
