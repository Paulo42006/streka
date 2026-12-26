import { io, type Socket } from 'socket.io-client';
import type { MatchResult } from '../core/Match';
import type { GameEvent, GameMode, KitId, MapId, PlayableMapId, PlayerCommand, TeamId, WeaponId } from '../core/types';
import type { SkinLoadout } from '../data/skins';
import type { PickupKind } from '../entities/WorldObjects';
import type { ChatMessage } from '../ui/Chat';

export const SERVER_URL = (import.meta.env.VITE_SERVER_URL as string | undefined) || 'http://localhost:3001';

export interface OnlineMember {
  socketId: string;
  name: string;
  level: number;
  kit: KitId;
  skin: SkinLoadout;
  ready: boolean;
  isHost: boolean;
}

export interface OnlineRoom {
  code: string;
  hostId: string;
  mode: GameMode;
  map: MapId;
  fillBots: boolean;
  inMatch: boolean;
  players: OnlineMember[];
}

export interface MatchRosterEntry {
  id: number;
  socketId: string | null; // null = bot
  name: string;
  level: number;
  team: TeamId;
  isBot: boolean;
  kit: KitId;
  skin: SkinLoadout;
}

export interface NetPlayerSnap {
  id: number;
  ackSeq: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  aim: number;
  facing: number;
  hp: number;
  alive: boolean;
  slot: number;
  ammo: number;
  reserve: number;
  reloading: boolean;
  reloadT: number;
  rollT: number;
  rollDir: number;
  rollCd: number;
  onWall: number;
  onLadder: boolean;
  wallDetachT: number;
  wallDetachDir: number;
  wallDetachJump: boolean;
  crouching: boolean;
  grounded: boolean;
  jumpsUsed: number;
  jumpCut: boolean;
  coyote: number;
  wallCoyote: number;
  lastWallDir: number;
  wallJumpLock: number;
  wallJumpLockDir: number;
  dropT: number;
  hasJetpack: boolean;
  jetpacking: boolean;
  jetpackHeat: number;
  jetpackOverheated: boolean;
  hasPrimary: boolean;
  hasKnife: boolean;
  grenades: number;
  primaryWeaponId: WeaponId;
  kills: number;
  deaths: number;
  headshots: number;
  respawnT: number;
  spawnProtect: number;
  flash: number;
  slashT: number;
  recoil: number;
  switchT: number;
}

export interface NetWorldSnapshot {
  t: number;
  phase: 'countdown' | 'live' | 'ended';
  countdown: number;
  timeLeft: number;
  round: number;
  teamScore: [number, number];
  result: MatchResult | null;
  players: NetPlayerSnap[];
  projectiles: { x: number; y: number; vx: number; vy: number; w: WeaponId; o: number }[];
  crates: { id: number; x: number; y: number; hp: number; alive: boolean; flash: number }[];
  pickups: {
    id: number;
    x: number;
    y: number;
    kind: PickupKind;
    weaponId?: WeaponId;
    life: number;
    bob: number;
    grounded: boolean;
    damaged: boolean;
    parachute: boolean;
  }[];
  knives: { id: number; x: number; y: number; rot: number; state: 'flying' | 'stuck_world' | 'stuck_player' | 'dropped' }[];
  grenades: { id: number; x: number; y: number; rot: number; fuse: number }[];
}

export interface NetworkHandlers {
  onRoomUpdate?: (room: OnlineRoom | null) => void;
  onMatchStarted?: (data: { room: OnlineRoom; resolvedMap: PlayableMapId; roster: MatchRosterEntry[] }) => void;
  onWorldState?: (snap: NetWorldSnapshot) => void;
  onWorldEvents?: (events: GameEvent[]) => void;
  onRemoteInput?: (socketId: string, cmd: PlayerCommand) => void;
  onChatMessage?: (msg: ChatMessage) => void;
  onMatchAborted?: (reason: string) => void;
  onReturnToRoom?: (room: OnlineRoom) => void;
  onPlayerLeft?: (socketId: string) => void;
  onDisconnect?: (reason: string) => void;
}

/**
 * Clean Socket.io client for Phase 2 multiplayer.
 * Connects on demand when creating/joining a room so offline play stays zero-overhead.
 */
export class NetworkClient {
  private socket: Socket | null = null;
  private handlers: NetworkHandlers = {};
  private pingTimer = 0;

  room: OnlineRoom | null = null;
  pingMs = 0;
  connected = false;

  get socketId(): string {
    return this.socket?.id ?? '';
  }

  get inRoom(): boolean {
    return this.room !== null && this.connected;
  }

  get isHost(): boolean {
    return !!this.room && this.room.hostId === this.socketId;
  }

  setHandlers(h: NetworkHandlers): void {
    this.handlers = h;
  }

  private ensureSocket(): Promise<Socket> {
    if (this.socket && this.socket.connected) return Promise.resolve(this.socket);
    return new Promise((resolve, reject) => {
      if (!this.socket) {
        this.socket = io(SERVER_URL, {
          autoConnect: false,
          transports: ['websocket'],
          upgrade: false,
          timeout: 6000,
          reconnection: false,
        });
        this.bindSocketEvents(this.socket);
      }

      const s = this.socket;
      const onConnect = () => {
        s.off('connect_error', onErr);
        this.connected = true;
        this.startPingLoop();
        resolve(s);
      };
      const onErr = (err: Error) => {
        s.off('connect', onConnect);
        this.connected = false;
        reject(new Error(`Cannot reach server (${SERVER_URL}): ${err.message}`));
      };
      s.once('connect', onConnect);
      s.once('connect_error', onErr);
      s.connect();
    });
  }

  private bindSocketEvents(s: Socket): void {
    s.on('room_update', (room: OnlineRoom) => {
      this.room = room;
      this.handlers.onRoomUpdate?.(room);
    });
    s.on('match_started', (data: { room: OnlineRoom; resolvedMap: PlayableMapId; roster: MatchRosterEntry[] }) => {
      this.room = data.room;
      this.handlers.onMatchStarted?.(data);
    });
    s.on('world_state', (snap: NetWorldSnapshot) => this.handlers.onWorldState?.(snap));
    s.on('world_events', (events: GameEvent[]) => this.handlers.onWorldEvents?.(events));
    s.on('remote_input', (data: { socketId: string; cmd: PlayerCommand }) => {
      this.handlers.onRemoteInput?.(data.socketId, data.cmd);
    });
    s.on('chat_message', (msg: ChatMessage) => this.handlers.onChatMessage?.(msg));
    s.on('match_aborted', (data: { reason: string }) => this.handlers.onMatchAborted?.(data.reason));
    s.on('return_to_room', (room: OnlineRoom) => {
      this.room = room;
      this.handlers.onReturnToRoom?.(room);
    });
    s.on('player_left', (data: { socketId: string }) => this.handlers.onPlayerLeft?.(data.socketId));
    s.on('disconnect', (reason: string) => {
      this.connected = false;
      this.stopPingLoop();
      const wasInRoom = this.room !== null;
      this.room = null;
      if (wasInRoom) this.handlers.onDisconnect?.(reason);
    });
  }

  private startPingLoop(): void {
    this.stopPingLoop();
    const measure = () => {
      if (!this.socket || !this.socket.connected) return;
      const t0 = performance.now();
      this.socket.emit('ping_req', t0, () => {
        this.pingMs = Math.max(1, Math.round(performance.now() - t0));
      });
    };
    measure();
    this.pingTimer = window.setInterval(measure, 2500);
  }

  private stopPingLoop(): void {
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = 0;
    }
  }

  async createRoom(payload: {
    name: string;
    level: number;
    kit: KitId;
    skin: SkinLoadout;
    mode: GameMode;
    map: MapId;
    fillBots: boolean;
  }): Promise<OnlineRoom> {
    const s = await this.ensureSocket();
    return new Promise((resolve, reject) => {
      s.emit('create_room', payload, (res: { ok: boolean; room?: OnlineRoom; error?: string }) => {
        if (res?.ok && res.room) {
          this.room = res.room;
          resolve(res.room);
        } else {
          reject(new Error(res?.error || 'Failed to create room.'));
        }
      });
    });
  }

  async joinRoom(payload: { code: string; name: string; level: number; kit: KitId; skin: SkinLoadout }): Promise<OnlineRoom> {
    const s = await this.ensureSocket();
    return new Promise((resolve, reject) => {
      s.emit('join_room', payload, (res: { ok: boolean; room?: OnlineRoom; error?: string }) => {
        if (res?.ok && res.room) {
          this.room = res.room;
          resolve(res.room);
        } else {
          reject(new Error(res?.error || 'Failed to join room.'));
        }
      });
    });
  }

  leaveRoom(): void {
    if (this.socket && this.socket.connected) {
      this.socket.emit('leave_room');
    }
    this.room = null;
    this.handlers.onRoomUpdate?.(null);
  }

  updateMember(payload: Partial<{ name: string; level: number; kit: KitId; skin: SkinLoadout; ready: boolean }>): void {
    if (this.inRoom) this.socket?.emit('update_member', payload);
  }

  updateRoomSettings(payload: Partial<{ mode: GameMode; map: MapId; fillBots: boolean }>): void {
    if (this.inRoom && this.isHost) this.socket?.emit('update_room_settings', payload);
  }

  startMatch(resolvedMap: PlayableMapId, roster: MatchRosterEntry[]): void {
    if (this.inRoom && this.isHost) {
      this.socket?.emit('start_match', { resolvedMap, roster });
    }
  }

  endMatchToLobby(): void {
    if (this.inRoom && this.isHost) {
      this.socket?.emit('end_match_lobby');
    }
  }

  sendInput(cmd: PlayerCommand): void {
    if (this.inRoom && !this.isHost) {
      this.socket?.emit('player_input', cmd);
    }
  }

  sendWorldState(snap: NetWorldSnapshot): void {
    if (this.inRoom && this.isHost) {
      this.socket?.emit('world_state', snap);
    }
  }

  sendWorldEvents(events: GameEvent[]): void {
    if (this.inRoom && this.isHost && events.length > 0) {
      this.socket?.emit('world_events', events);
    }
  }

  sendChat(msg: ChatMessage): void {
    if (this.inRoom) {
      this.socket?.emit('chat_message', msg);
    }
  }

  destroy(): void {
    this.stopPingLoop();
    this.socket?.disconnect();
    this.socket = null;
  }
}
