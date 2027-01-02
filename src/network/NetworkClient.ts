import { io, type Socket } from 'socket.io-client';
import type { MatchResult } from '../core/Match';
import type {
  GameEvent,
  GameMode,
  GrenadeKind,
  KitId,
  MapId,
  MatchDuration,
  PlayableMapId,
  PlayerCommand,
  TeamId,
  WeaponId,
} from '../core/types';
import type { SkinLoadout } from '../data/skins';
import type { PickupKind } from '../entities/WorldObjects';
import { detectClientSource } from '../services/analytics';
import type { DirectMessage } from '../services/supabase';
import type { ChatMessage } from '../ui/Chat';
import {
  isEdgeCommand,
  packCommand,
  packWorldSnapshot,
  unpackCommand,
  unpackWorldSnapshot,
  type WireCommand,
  type WireWorldSnapshot,
} from './NetCodec';
import { WebRTCTransport, type RtcPeerDiagnostics } from './WebRTCTransport';

export type TransportMode = 'local' | 'p2p' | 'relay';

export const SERVER_URL = (import.meta.env.VITE_SERVER_URL as string | undefined) || 'http://localhost:3001';

export interface OnlineMember {
  socketId: string;
  name: string;
  level: number;
  kit: KitId;
  skin: SkinLoadout;
  ready: boolean;
  isHost: boolean;
  isAdmin?: boolean;
  spectator?: boolean;
}

export interface OnlineRoom {
  code: string;
  name: string;
  isPublic: boolean;
  maxPlayers: number;
  hostId: string;
  mode: GameMode;
  map: MapId;
  duration: MatchDuration;
  fillBots: boolean;
  inMatch: boolean;
  isHiddenSolo?: boolean;
  chatLog?: ChatMessage[];
  players: OnlineMember[];
}

export interface PublicRoomSummary {
  code: string;
  name: string;
  hostName: string;
  mode: GameMode;
  map: MapId;
  duration: MatchDuration;
  players: number;
  maxPlayers: number;
  inMatch: boolean;
  fillBots: boolean;
}

export interface HostMigrationEvent {
  room: OnlineRoom;
  previousHostId: string;
  newHostId: string;
  newHostName: string;
  inMatch: boolean;
}

export interface MatchRosterEntry {
  id: number;
  socketId: string | null; // null = bot
  name: string;
  level: number;
  team: TeamId;
  isBot: boolean;
  isAdmin?: boolean;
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
  shield: number;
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
  hasTurret?: boolean;
  grenades: number;
  smokeGrenades: number;
  killStreak: number;
  gunTier: number;
  hasNuke: boolean;
  carryingFlag: 0 | 1 | 2;
  primaryWeaponId: WeaponId;
  kills: number;
  deaths: number;
  headshots: number;
  nukesCalled?: number;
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
  nextMatchAt?: number;
  mirrorWeapon?: WeaponId;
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
    weaponAmmo?: number;
    life: number;
    bob: number;
    grounded: boolean;
    damaged: boolean;
    parachute: boolean;
  }[];
  knives: {
    id: number;
    x: number;
    y: number;
    rot: number;
    state: 'flying' | 'stuck_world' | 'stuck_player' | 'dropped';
    ownerId?: number;
    nonce?: number;
  }[];
  grenades: {
    id: number;
    kind: GrenadeKind;
    x: number;
    y: number;
    rot: number;
    fuse: number;
    ownerId?: number;
    nonce?: number;
  }[];
  smokes: { id: number; x: number; y: number; r: number; life: number; maxLife: number }[];
  nukeBombs: { id: number; x: number; y: number; rot: number }[];
  flags: { team: 1 | 2; homeX: number; homeY: number; x: number; y: number; carrierId: number; atBase: boolean; dropT: number }[];
  airdrops?: {
    id: number;
    x: number;
    y: number;
    hp: number;
    balloonAlive: boolean;
    grounded: boolean;
    flash: number;
    swayPhase: number;
  }[];
  turrets?: {
    id: number;
    ownerId: number;
    team: TeamId;
    x: number;
    y: number;
    aim: number;
    hp: number;
    life: number;
    locked: boolean;
    muzzleT: number;
    flash: number;
    laserEndX: number;
    laserEndY: number;
  }[];
}

export interface MapVoteSyncState {
  counts: Partial<Record<MapId, number>>;
  nextMatchAt: number;
  totalVoters: number;
  winningMap?: PlayableMapId | null;
  weaponOptions?: WeaponId[];
  weaponCounts?: Partial<Record<WeaponId, number>>;
  winningWeapon?: WeaponId | null;
}

export interface NetworkHandlers {
  onRoomUpdate?: (room: OnlineRoom | null) => void;
  onHostMigrated?: (data: HostMigrationEvent) => void;
  onMatchStarted?: (data: {
    room: OnlineRoom;
    resolvedMap: PlayableMapId;
    roster: MatchRosterEntry[];
    ghost?: boolean;
    mirrorWeapon?: WeaponId;
  }) => void;
  onWorldState?: (snap: NetWorldSnapshot) => void;
  onWorldEvents?: (events: GameEvent[]) => void;
  onRemoteInput?: (socketId: string, cmd: PlayerCommand) => void;
  onMapVote?: (socketId: string, mapId: MapId) => void;
  onWeaponVote?: (socketId: string, weaponId: WeaponId) => void;
  onMapVoteState?: (state: MapVoteSyncState) => void;
  onChatMessage?: (msg: ChatMessage) => void;
  onMatchAborted?: (reason: string) => void;
  onReturnToRoom?: (room: OnlineRoom) => void;
  onPlayerLeft?: (socketId: string) => void;
  onDisconnect?: (reason: string) => void;
  onAdminAnnounce?: (message: string) => void;
  onAdminKicked?: (reason: string) => void;
  onAdminMoved?: (data: { room: OnlineRoom; reason: string; banner?: string; inMatch?: boolean; spectating?: boolean }) => void;
  onAdminMatchCmd?: (cmd: 'nuke' | 'end_round') => void;
  onAdminRefreshProfile?: () => void;
  onHostSpawnMidmatch?: (member: OnlineMember) => void;
  onRosterPlayerAdded?: (entry: MatchRosterEntry) => void;
  onSoloBridgeStart?: (data: { silent: boolean; room?: OnlineRoom; spawnMember?: OnlineMember | null }) => void;
  onSoloBridgeStop?: () => void;
}

export interface SocialHandlers {
  onPresenceUpdate?: (userId: string, online: boolean) => void;
  onDirectMessage?: (msg: DirectMessage) => void;
  onFriendUpdate?: (data: { fromUserId: string; fromUsername: string; kind: string }) => void;
}

export interface InboxSocketHandlers {
  onGiftReceived?: (data: { gift: { id: string; senderName: string; amount: number; message?: string } }) => void;
  onUpdatePublished?: (data: { update: { id: string; title: string; tag: string } }) => void;
}

/**
 * Clean Socket.io client for Phase 2 multiplayer + Social Presence / DMs.
 * Room flow remains strictly on-demand via `inRoom` (`room !== null && connected`).
 */
export class NetworkClient {
  private socket: Socket | null = null;
  private handlers: NetworkHandlers = {};
  private socialHandlers: SocialHandlers = {};
  private inboxHandlers: InboxSocketHandlers = {};
  private socialIdentity: { userId: string; username: string; accessToken: string; level?: number } | null = null;
  private clientHello: {
    callsign: string;
    isGuest: boolean;
    guestId?: string;
    source: 'itch' | 'web';
    level: number;
    kit: KitId;
    skin: SkinLoadout;
  } | null = null;
  private kickedSuppressUntil = 0;
  private pingTimer = 0;
  private pingWarmupTimers: number[] = [];
  private pingSamples: number[] = [];
  private lastVisibleAt = 0;
  private reconnectTimer = 0;
  private isGhostSpectating = false;
  /** True when the server signaled a non-P2P/Ghost observer requires Socket.io relay even if visible peers are P2P. */
  private serverRelayNeeded = false;
  private lastRelayProbeAt = 0;
  private rtc: WebRTCTransport;

  room: OnlineRoom | null = null;
  hiddenSoloCode: string | null = null;
  pingMs = 0;
  p2pPingMs = 0;
  connected = false;
  onlinePlayersCount = 0;

  constructor() {
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', () => {
        if (!document.hidden) this.lastVisibleAt = performance.now();
      });
    }
    this.rtc = new WebRTCTransport(SERVER_URL, {
      sendOffer: (to, sdp) => {
        if (this.socket?.connected) this.socket.emit('webrtc_offer', { to, sdp });
      },
      sendAnswer: (to, sdp) => {
        if (this.socket?.connected) this.socket.emit('webrtc_answer', { to, sdp });
      },
      sendIce: (to, candidate) => {
        if (this.socket?.connected) this.socket.emit('webrtc_ice', { to, candidate });
      },
      onWorldState: (snap) => {
        this.handlers.onWorldState?.(unpackWorldSnapshot(snap));
      },
      onWorldEvents: (events) => {
        this.handlers.onWorldEvents?.(events);
      },
      onRemoteInput: (peerId, cmd) => {
        this.handlers.onRemoteInput?.(peerId, unpackCommand(cmd));
      },
      onP2pPing: (rttMs) => {
        this.p2pPingMs = rttMs;
      },
      onStateChanged: () => {
        if (!this.rtc.isHostChannelOpen()) this.p2pPingMs = 0;
      },
    });
  }

  get socketId(): string {
    return this.socket?.id ?? '';
  }

  /** Exposes the shared Socket.io connection for modular subsystems (e.g. Phase 2 Bunker rooms). */
  getRawSocket(): Socket | null {
    return this.socket;
  }

  /** Connects the shared Socket.io client if needed and returns it (null if server is unreachable). */
  async ensureConnectedSocket(): Promise<Socket | null> {
    try {
      return await this.ensureSocket();
    } catch {
      return this.socket;
    }
  }

  get inRoom(): boolean {
    return this.room !== null && this.connected;
  }

  get isHost(): boolean {
    return !!this.room && this.room.hostId === this.socketId;
  }

  /** Active data-plane transport mode for HUD/TAB diagnostic badge (`P2P` vs `RELAY` vs `LOCAL`). */
  get transportMode(): TransportMode {
    if (!this.inRoom || !this.room) return 'local';
    if (this.isGhostSpectating || this.room.isHiddenSolo) return 'relay';
    if (this.isHost) return this.rtc.openPeerCount > 0 ? 'p2p' : 'relay';
    return this.rtc.isHostChannelOpen() ? 'p2p' : 'relay';
  }

  /** Real active RTT: direct P2P DataChannel RTT when P2P is active on client, else Socket.io relay RTT. */
  get activePingMs(): number {
    if (!this.isHost && this.transportMode === 'p2p' && this.p2pPingMs > 0) {
      return this.p2pPingMs;
    }
    return this.pingMs;
  }

  /** Active WebRTC ICE candidate pair & native ICE RTT diagnostics (null when not on P2P). */
  get rtcDiagnostics(): RtcPeerDiagnostics | null {
    return this.rtc.getPrimaryDiagnostics();
  }

  /** True when the host has at least one remote peer (or bridged observer) to send snapshots to. */
  hasSnapshotConsumers(): boolean {
    if (this.hiddenSoloCode && this.connected) return true;
    if (!this.inRoom || !this.isHost || !this.room) return false;
    if (this.serverRelayNeeded) return true;
    const myId = this.socketId;
    for (let i = 0; i < this.room.players.length; i++) {
      if (this.room.players[i].socketId !== myId) return true;
    }
    // Even if alone in room, allow 1 Hz relay probe to detect an Admin Ghost Spectator
    return performance.now() - this.lastRelayProbeAt >= 1000;
  }

  /** Compact DEV-only network diagnostics line (candidate type, protocol, ICE RTT, DC/relay RTT, interp). */
  getDevNetSummary(interpDelayMs: number): string {
    if (!this.inRoom) return '';
    const mode = this.transportMode;
    const diag = this.rtcDiagnostics;
    if (mode === 'p2p' && diag) {
      const icePart = diag.iceRttMs > 0 ? ` ice:${diag.iceRttMs}ms` : '';
      const rttPart = this.isHost ? `peers:${this.rtc.openPeerCount}` : `${this.activePingMs}ms${icePart} interp:${interpDelayMs}ms`;
      return `NET P2P [${diag.route}] ${rttPart}`;
    }
    const rttPart = this.isHost ? 'host' : `${this.activePingMs}ms interp:${interpDelayMs}ms`;
    return `NET ${mode.toUpperCase()} ${rttPart}`;
  }

  /** Ensures WebRTC host-star connections match current room membership (never used for Ghost Spectate). */
  private syncWebRtcForRoom(): void {
    if (!this.inRoom || !this.room || this.room.isHiddenSolo || this.isGhostSpectating) {
      this.rtc.closeAll();
      this.p2pPingMs = 0;
      return;
    }
    if (this.isHost) {
      // Host passively accepts offers from non-host room peers; close any peer that left the room
      const memberIds = new Set(this.room.players.map((m) => m.socketId));
      // `player_left` already cleans up individual peers, and closing stale self/non-members keeps host clean
      if (!memberIds.has(this.socketId)) this.rtc.closeAll();
      return;
    }
    // Non-host connects directly to the room host
    if (this.room.hostId && this.room.hostId !== this.socketId) {
      void this.rtc.connectToHost(this.room.hostId);
    }
  }

  setHandlers(h: NetworkHandlers): void {
    this.handlers = h;
  }

  setSocialHandlers(h: SocialHandlers): void {
    this.socialHandlers = h;
  }

  setInboxHandlers(h: InboxSocketHandlers): void {
    this.inboxHandlers = h;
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
        this.rtc.prefetchIceServers();
        this.startPingLoop();
        if (this.clientHello) {
          s.emit('client_hello', { ...this.clientHello, ping: this.activePingMs });
        }
        if (this.socialIdentity) {
          s.emit('presence_identify', { ...this.socialIdentity, source: detectClientSource() });
        }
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
      this.syncWebRtcForRoom();
      this.handlers.onRoomUpdate?.(room);
    });
    s.on('host_migrated', (data: HostMigrationEvent) => {
      this.room = data.room;
      // Cleanly dispose every RTCPeerConnection pointing at the previous host/peers
      this.rtc.closeAll();
      this.p2pPingMs = 0;
      this.serverRelayNeeded = false;
      this.lastRelayProbeAt = 0;
      if (!this.isGhostSpectating && !data.room.isHiddenSolo) {
        if (this.isHost) {
          // New host immediately ready to accept incoming WebRTC offers from remaining peers
          this.syncWebRtcForRoom();
        } else {
          // Give the new host ~150ms to finish promoting before sending WebRTC offer
          const targetHostId = data.newHostId;
          window.setTimeout(() => {
            if (this.room && this.room.hostId === targetHostId && !this.isHost && !this.isGhostSpectating) {
              this.syncWebRtcForRoom();
            }
          }, 150);
        }
      }
      this.handlers.onHostMigrated?.(data);
      this.handlers.onRoomUpdate?.(data.room);
    });
    s.on('match_started', (data: { room: OnlineRoom; resolvedMap: PlayableMapId; roster: MatchRosterEntry[]; ghost?: boolean; mirrorWeapon?: WeaponId }) => {
      this.room = data.room;
      if (data.ghost) {
        this.isGhostSpectating = true;
        this.rtc.closeAll();
        this.p2pPingMs = 0;
      } else {
        this.isGhostSpectating = false;
        this.syncWebRtcForRoom();
      }
      this.handlers.onMatchStarted?.(data);
    });
    s.on('webrtc_offer', (data: { from?: string; sdp?: RTCSessionDescriptionInit }) => {
      if (this.isGhostSpectating || !this.isHost || !data?.from || !data?.sdp) return;
      void this.rtc.handleOffer(data.from, data.sdp);
    });
    s.on('webrtc_answer', (data: { from?: string; sdp?: RTCSessionDescriptionInit }) => {
      if (this.isGhostSpectating || !data?.from || !data?.sdp) return;
      void this.rtc.handleAnswer(data.from, data.sdp);
    });
    s.on('webrtc_ice', (data: { from?: string; candidate?: RTCIceCandidateInit }) => {
      if (this.isGhostSpectating || !data?.from || !data?.candidate) return;
      void this.rtc.handleIce(data.from, data.candidate);
    });
    s.on('world_state', (snap: WireWorldSnapshot | NetWorldSnapshot) => {
      this.handlers.onWorldState?.(unpackWorldSnapshot(snap));
    });
    s.on('world_events', (events: GameEvent[]) => this.handlers.onWorldEvents?.(events));
    s.on('remote_input', (data: { socketId: string; cmd: WireCommand | PlayerCommand }) => {
      this.handlers.onRemoteInput?.(data.socketId, unpackCommand(data.cmd));
    });
    s.on('relay_hint', (data: { active?: boolean }) => {
      this.serverRelayNeeded = Boolean(data?.active);
    });
    s.on('ping_res', (data: { t0?: number; online?: number }) => {
      if (typeof data?.online === 'number' && data.online >= 0) {
        this.onlinePlayersCount = data.online;
      }
      if (typeof data?.t0 !== 'number') return;
      const now = performance.now();
      // Ignore background-tab throttled or just-woke samples so tab switching never poisons RTT
      if (typeof document !== 'undefined' && (document.hidden || now - this.lastVisibleAt < 600)) return;
      const sample = Math.max(1, Math.round(now - data.t0));
      if (sample > 3000) return;
      this.pingSamples.push(sample);
      if (this.pingSamples.length > 5) this.pingSamples.shift();
      const sorted = this.pingSamples.slice().sort((a, b) => a - b);
      const mid = sorted.length >> 1;
      const median =
        sorted.length % 2 === 1 ? sorted[mid] : Math.round((sorted[mid - 1] + sorted[mid]) * 0.5);
      if (this.pingMs <= 0) {
        this.pingMs = median;
      } else if (median < this.pingMs) {
        this.pingMs = Math.max(1, Math.round(this.pingMs * 0.25 + median * 0.75));
      } else {
        this.pingMs = Math.max(1, Math.round(this.pingMs * 0.55 + median * 0.45));
      }
    });
    s.on('chat_message', (msg: ChatMessage) => this.handlers.onChatMessage?.(msg));
    s.on('map_vote', (data: { socketId?: string; mapId?: MapId }) => {
      if (data?.socketId && data?.mapId) this.handlers.onMapVote?.(data.socketId, data.mapId);
    });
    s.on('weapon_vote', (data: { socketId?: string; weaponId?: WeaponId }) => {
      if (data?.socketId && data?.weaponId) this.handlers.onWeaponVote?.(data.socketId, data.weaponId);
    });
    s.on('map_vote_state', (data: MapVoteSyncState) => {
      if (data && typeof data === 'object') this.handlers.onMapVoteState?.(data);
    });
    s.on('match_aborted', (data: { reason: string }) => this.handlers.onMatchAborted?.(data.reason));
    s.on('return_to_room', (room: OnlineRoom) => {
      this.room = room;
      this.handlers.onReturnToRoom?.(room);
    });
    s.on('player_left', (data: { socketId: string }) => {
      this.rtc.closePeer(data.socketId);
      this.handlers.onPlayerLeft?.(data.socketId);
    });
    s.on('admin_announce', (data: { message?: string }) => {
      if (data?.message) this.handlers.onAdminAnnounce?.(data.message);
    });
    s.on('admin_kicked', (data: { reason?: string; disconnect?: boolean }) => {
      this.room = null;
      this.isGhostSpectating = false;
      this.serverRelayNeeded = false;
      this.lastRelayProbeAt = 0;
      this.rtc.closeAll();
      this.p2pPingMs = 0;
      if (data?.disconnect) {
        this.kickedSuppressUntil = Date.now() + 60_000;
      }
      this.handlers.onAdminKicked?.(data?.reason || 'Removed by an admin.');
    });
    s.on('admin_moved', (data: { room?: OnlineRoom; reason?: string; banner?: string; inMatch?: boolean; spectating?: boolean }) => {
      if (data?.room) {
        this.hiddenSoloCode = null;
        this.isGhostSpectating = false;
        this.serverRelayNeeded = false;
        this.lastRelayProbeAt = 0;
        this.rtc.closeAll();
        this.p2pPingMs = 0;
        this.room = data.room;
        this.syncWebRtcForRoom();
        this.handlers.onAdminMoved?.({
          room: data.room,
          reason: data.reason || 'Moved to another room by an admin.',
          banner: data.banner || data.reason,
          inMatch: Boolean(data.inMatch),
          spectating: Boolean(data.spectating),
        });
      }
    });
    s.on('admin_match_cmd', (data: { cmd?: 'nuke' | 'end_round' }) => {
      if (data?.cmd === 'nuke' || data?.cmd === 'end_round') {
        this.handlers.onAdminMatchCmd?.(data.cmd);
      }
    });
    s.on('admin_refresh_profile', () => {
      this.handlers.onAdminRefreshProfile?.();
    });
    s.on('host_spawn_midmatch', (data: { member?: OnlineMember }) => {
      if (data?.member) this.handlers.onHostSpawnMidmatch?.(data.member);
    });
    s.on('roster_player_added', (data: { entry?: MatchRosterEntry }) => {
      if (data?.entry) this.handlers.onRosterPlayerAdded?.(data.entry);
    });
    s.on('solo_bridge_start', (data: { silent?: boolean; room?: OnlineRoom; spawnMember?: OnlineMember | null }) => {
      if (!data?.silent && data?.room) {
        this.hiddenSoloCode = null;
        this.room = data.room;
      }
      this.handlers.onSoloBridgeStart?.({
        silent: Boolean(data?.silent),
        room: data?.room,
        spawnMember: data?.spawnMember ?? null,
      });
    });
    s.on('solo_bridge_stop', () => {
      this.handlers.onSoloBridgeStop?.();
    });

    // Social Presence & Real-Time 1-on-1 DM events
    s.on('presence_update', (data: { userId: string; online: boolean }) => {
      if (data?.userId) this.socialHandlers.onPresenceUpdate?.(data.userId, Boolean(data.online));
    });
    s.on('dm_incoming', (msg: DirectMessage) => {
      if (msg?.id) this.socialHandlers.onDirectMessage?.(msg);
    });
    s.on('friend_update', (data: { fromUserId: string; fromUsername: string; kind: string }) => {
      if (data?.fromUserId) this.socialHandlers.onFriendUpdate?.(data);
    });
    s.on('inbox_gift_received', (data: { gift?: { id: string; senderName: string; amount: number; message?: string } }) => {
      if (data?.gift) this.inboxHandlers.onGiftReceived?.({ gift: data.gift });
    });
    s.on('inbox_update_published', (data: { update?: { id: string; title: string; tag: string } }) => {
      if (data?.update) this.inboxHandlers.onUpdatePublished?.({ update: data.update });
    });

    s.on('disconnect', (reason: string) => {
      this.connected = false;
      this.stopPingLoop();
      this.isGhostSpectating = false;
      this.serverRelayNeeded = false;
      this.lastRelayProbeAt = 0;
      this.rtc.closeAll();
      this.p2pPingMs = 0;
      const wasInRoom = this.room !== null;
      this.room = null;
      if (wasInRoom) this.handlers.onDisconnect?.(reason);
      // Quietly keep lobby/social presence connected (both Guests and Accounts) unless recently kicked
      if ((this.socialIdentity || this.clientHello) && Date.now() >= this.kickedSuppressUntil && !this.reconnectTimer) {
        this.reconnectTimer = window.setTimeout(() => {
          this.reconnectTimer = 0;
          if (Date.now() < this.kickedSuppressUntil) return;
          if (this.socialIdentity) void this.connectSocial(this.socialIdentity);
          else if (this.clientHello) void this.ensureSocket().catch(() => {});
        }, 5000);
      }
    });
  }

  // --------------------------------------------------------------------------
  // Lobby & Social Presence Helpers
  // --------------------------------------------------------------------------

  /** Connects quietly in the background for BOTH Guest and Logged-in lobby sessions and syncs live identity. */
  syncLobbyClient(info: {
    callsign: string;
    isGuest: boolean;
    guestId?: string;
    level: number;
    kit: KitId;
    skin: SkinLoadout;
  }): void {
    this.clientHello = {
      ...info,
      source: detectClientSource(),
    };
    if (this.socket && this.socket.connected) {
      this.socket.emit('client_hello', { ...this.clientHello, ping: this.activePingMs });
      return;
    }
    if (Date.now() >= this.kickedSuppressUntil) {
      void this.ensureSocket().catch(() => {
        /* Server may be offline during purely local dev */
      });
    }
  }

  async connectSocial(identity: { userId: string; username: string; accessToken: string; level?: number }): Promise<void> {
    this.socialIdentity = identity;
    this.kickedSuppressUntil = 0;
    try {
      const s = await this.ensureSocket();
      s.emit('presence_identify', { ...identity, source: detectClientSource() });
    } catch {
      // Server may be offline during purely local dev; retry quietly later
    }
  }

  clearSocialIdentity(): void {
    this.socialIdentity = null;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = 0;
    }
    if (this.socket && this.socket.connected) {
      this.socket.emit('presence_logout');
    }
  }

  async queryOnlineUsers(userIds: string[]): Promise<string[]> {
    if (userIds.length === 0) return [];
    try {
      const s = await this.ensureSocket();
      return await new Promise<string[]>((resolve) => {
        const timer = window.setTimeout(() => resolve([]), 2500);
        s.emit('presence_query', { userIds }, (res: { onlineIds?: string[] }) => {
          clearTimeout(timer);
          resolve(Array.isArray(res?.onlineIds) ? res.onlineIds : []);
        });
      });
    } catch {
      return [];
    }
  }

  relayDirectMessage(toUserId: string, message: DirectMessage): void {
    if (this.socket && this.socket.connected) {
      this.socket.emit('dm_relay', { toUserId, message });
    }
  }

  sendFriendSignal(toUserId: string, kind: 'request' | 'accepted' | 'removed'): void {
    if (this.socket && this.socket.connected) {
      this.socket.emit('friend_signal', { toUserId, kind });
    }
  }

  // --------------------------------------------------------------------------
  // Room & Match Flow (Untouched)
  // --------------------------------------------------------------------------

  private startPingLoop(): void {
    this.stopPingLoop();
    this.pingSamples.length = 0;
    const measure = () => {
      if (!this.socket || !this.socket.connected) return;
      if (typeof document !== 'undefined' && document.hidden) return;
      const t0 = performance.now();
      // Report activePingMs (direct P2P RTT when in a P2P match, else relay RTT) so server telemetry stays accurate
      this.socket.volatile.emit('ping_req', { t0, ping: this.activePingMs });
    };
    // Defer initial probe slightly past connect handshake burst so cold-connect overhead never inflates first RTT
    this.pingWarmupTimers.push(window.setTimeout(measure, 150));
    this.pingWarmupTimers.push(window.setTimeout(measure, 650));
    this.pingTimer = window.setInterval(measure, 2000);
  }

  private stopPingLoop(): void {
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = 0;
    }
    for (const id of this.pingWarmupTimers) clearTimeout(id);
    this.pingWarmupTimers.length = 0;
  }

  async listPublicRooms(): Promise<PublicRoomSummary[]> {
    if (this.socket && this.socket.connected) {
      return new Promise((resolve) => {
        const timer = window.setTimeout(() => resolve([]), 4000);
        this.socket!.emit('list_public_rooms', (res: { ok?: boolean; rooms?: PublicRoomSummary[] }) => {
          clearTimeout(timer);
          resolve(Array.isArray(res?.rooms) ? res.rooms : []);
        });
      });
    }
    const resp = await fetch(`${SERVER_URL}/rooms/public`, { cache: 'no-store' });
    if (!resp.ok) throw new Error(`Server returned HTTP ${resp.status}`);
    const data = (await resp.json()) as { rooms?: PublicRoomSummary[] };
    return Array.isArray(data?.rooms) ? data.rooms : [];
  }

  async createRoom(payload: {
    name: string;
    roomName?: string;
    isPublic: boolean;
    level: number;
    kit: KitId;
    skin: SkinLoadout;
    mode: GameMode;
    map: MapId;
    duration?: MatchDuration;
    fillBots: boolean;
  }): Promise<OnlineRoom> {
    const s = await this.ensureSocket();
    this.kickedSuppressUntil = 0;
    return new Promise((resolve, reject) => {
      s.emit(
        'create_room',
        { ...payload, duration: 120 },
        (res: { ok: boolean; room?: OnlineRoom; error?: string }) => {
          if (res?.ok && res.room) {
            this.isGhostSpectating = false;
            this.serverRelayNeeded = false;
            this.lastRelayProbeAt = 0;
            this.rtc.closeAll();
            this.p2pPingMs = 0;
            this.room = res.room;
            resolve(res.room);
          } else {
            reject(new Error(res?.error || 'Failed to create room.'));
          }
        },
      );
    });
  }

  async joinRoom(payload: {
    code: string;
    name: string;
    level: number;
    kit: KitId;
    skin: SkinLoadout;
    spectate?: boolean;
  }): Promise<{ room: OnlineRoom; inProgress: boolean; autoSpawning: boolean }> {
    const s = await this.ensureSocket();
    this.kickedSuppressUntil = 0;
    return new Promise((resolve, reject) => {
      s.emit(
        'join_room',
        payload,
        (res: { ok: boolean; room?: OnlineRoom; inProgress?: boolean; autoSpawning?: boolean; error?: string }) => {
          if (res?.ok && res.room) {
            if (!res.inProgress) {
              this.isGhostSpectating = false;
              this.room = res.room;
              this.syncWebRtcForRoom();
            }
            resolve({
              room: res.room,
              inProgress: Boolean(res.inProgress),
              autoSpawning: Boolean(res.autoSpawning),
            });
          } else {
            reject(new Error(res?.error || 'Failed to join room.'));
          }
        },
      );
    });
  }

  async roomKickPlayer(targetSocketId: string, reason?: string): Promise<void> {
    if (!this.inRoom || !this.socket) throw new Error('Not in a room.');
    return new Promise((resolve, reject) => {
      this.socket!.emit('room_kick_player', { targetSocketId, reason }, (res: { ok: boolean; error?: string }) => {
        if (res?.ok) resolve();
        else reject(new Error(res?.error || 'Failed to kick player.'));
      });
    });
  }

  registerHiddenSolo(payload: {
    mode: GameMode;
    map: PlayableMapId;
    duration: MatchDuration;
    name: string;
    level: number;
    kit: KitId;
    skin: SkinLoadout;
    roster: MatchRosterEntry[];
  }): void {
    if (this.inRoom) return;
    if (!this.socket || !this.socket.connected) {
      void this.ensureSocket()
        .then((s) => {
          if (this.inRoom) return;
          s.emit('register_hidden_solo', payload, (res: { ok?: boolean; code?: string }) => {
            if (res?.ok && res.code) this.hiddenSoloCode = res.code;
          });
        })
        .catch(() => {});
      return;
    }
    this.socket.emit('register_hidden_solo', payload, (res: { ok?: boolean; code?: string }) => {
      if (res?.ok && res.code) this.hiddenSoloCode = res.code;
    });
  }

  closeHiddenSolo(): void {
    if (!this.hiddenSoloCode) return;
    this.hiddenSoloCode = null;
    if (this.socket && this.socket.connected) {
      this.socket.emit('close_hidden_solo');
    }
  }

  confirmMidmatchSpawn(targetSocketId: string, entry: MatchRosterEntry, roster: MatchRosterEntry[]): void {
    if (this.socket && this.socket.connected) {
      this.socket.emit('host_midmatch_ready', { targetSocketId, entry, roster });
    }
  }

  leaveRoom(): void {
    if (this.socket && this.socket.connected) {
      this.socket.emit('leave_room');
    }
    this.isGhostSpectating = false;
    this.serverRelayNeeded = false;
    this.lastRelayProbeAt = 0;
    this.rtc.closeAll();
    this.p2pPingMs = 0;
    this.room = null;
    this.handlers.onRoomUpdate?.(null);
  }

  updateMember(payload: Partial<{ name: string; level: number; kit: KitId; skin: SkinLoadout; ready: boolean }>): void {
    if (this.inRoom) this.socket?.emit('update_member', payload);
  }

  updateRoomSettings(payload: Partial<{ mode: GameMode; map: MapId; duration: MatchDuration; fillBots: boolean }>): void {
    if (this.inRoom && this.isHost) this.socket?.emit('update_room_settings', payload);
  }

  startMatch(resolvedMap: PlayableMapId, roster: MatchRosterEntry[], mirrorWeapon?: WeaponId): void {
    if (this.inRoom && this.isHost) {
      this.socket?.emit('start_match', { resolvedMap, roster, mirrorWeapon });
    }
  }

  endMatchToLobby(): void {
    if (this.inRoom && this.isHost) {
      this.socket?.emit('end_match_lobby');
    }
  }

  sendInput(cmd: PlayerCommand): void {
    if (this.inRoom && !this.isHost && this.socket) {
      const wire = packCommand(cmd);
      const edge = isEdgeCommand(wire);
      // Primary: direct WebRTC P2P DataChannel (`events` for edge inputs, `state` UDP for continuous move/aim)
      if (!this.isGhostSpectating && this.rtc.sendInputToHost(wire, edge)) {
        return;
      }
      // Automatic Socket.io fallback
      if (edge) {
        this.socket.emit('player_input', wire);
      } else {
        this.socket.volatile.emit('player_input', wire);
      }
    }
  }

  private areAllVisiblePeersOnP2p(delivered: readonly string[]): boolean {
    if (!this.room || this.room.isHiddenSolo) return false;
    const myId = this.socketId;
    const players = this.room.players;
    for (let i = 0; i < players.length; i++) {
      const pid = players[i].socketId;
      if (pid === myId) continue;
      if (!delivered.includes(pid)) return false;
    }
    return true;
  }

  sendWorldState(snap: NetWorldSnapshot): void {
    if (((this.inRoom && this.isHost) || (this.hiddenSoloCode && this.connected)) && this.socket) {
      const wire = packWorldSnapshot(snap);
      const isEnded = snap.phase === 'ended';
      // Primary: push directly over WebRTC P2P to every open peer
      const skip = this.rtc.broadcastWorldState(wire, isEnded);

      // When all visible room peers were served via direct P2P and no hidden observer needs relay,
      // skip uploading full 30 Hz snapshots to Render; send only a tiny 1 Hz probe so Ghost Spectators still wake relay.
      if (!isEnded && !this.hiddenSoloCode && !this.serverRelayNeeded && this.areAllVisiblePeersOnP2p(skip)) {
        const now = performance.now();
        if (now - this.lastRelayProbeAt >= 1000) {
          this.lastRelayProbeAt = now;
          this.socket.volatile.emit('world_state', { probe: 1, skip });
        }
        return;
      }

      const payload = skip.length > 0 ? { d: wire, skip } : wire;
      if (isEnded) {
        this.socket.emit('world_state', payload);
      } else {
        this.socket.volatile.emit('world_state', payload);
      }
    }
  }

  sendWorldEvents(events: GameEvent[]): void {
    if (((this.inRoom && this.isHost) || (this.hiddenSoloCode && this.connected)) && events.length > 0 && this.socket) {
      const skip = this.rtc.broadcastWorldEvents(events);
      // Skip uploading redundant Socket.io events to Render when all visible peers received them over P2P
      if (!this.hiddenSoloCode && !this.serverRelayNeeded && this.areAllVisiblePeersOnP2p(skip)) {
        return;
      }
      const payload = skip.length > 0 ? { d: events, skip } : events;
      this.socket.emit('world_events', payload);
    }
  }

  sendChat(msg: ChatMessage): void {
    if (this.inRoom) {
      this.socket?.emit('chat_message', msg);
    }
  }

  sendMapVote(mapId: MapId): void {
    if (this.inRoom && !this.isGhostSpectating) {
      this.socket?.emit('map_vote', { mapId });
    }
  }

  sendWeaponVote(weaponId: WeaponId): void {
    if (this.inRoom && !this.isGhostSpectating) {
      this.socket?.emit('weapon_vote', { weaponId });
    }
  }

  sendMapVoteState(state: MapVoteSyncState): void {
    if (this.inRoom && this.isHost) {
      this.socket?.emit('map_vote_state', state);
    }
  }

  sendTelemetry(ping: number, kills: number, hp: number | null, level?: number): void {
    if (this.inRoom || (this.hiddenSoloCode && this.connected)) {
      this.socket?.emit('client_telemetry', { ping, kills, hp, level });
    }
  }

  // --------------------------------------------------------------------------
  // Admin / God Mode Socket Actions (Server re-verifies JWT on every call)
  // --------------------------------------------------------------------------

  private async emitAdmin<T extends { ok: boolean; error?: string }>(
    event: string,
    payload: Record<string, unknown>,
  ): Promise<T> {
    const s = await this.ensureSocket();
    return new Promise((resolve, reject) => {
      const timer = window.setTimeout(() => reject(new Error('Admin command timed out.')), 5000);
      s.emit(event, payload, (res: T) => {
        clearTimeout(timer);
        if (res?.ok) resolve(res);
        else reject(new Error(res?.error || 'Admin command rejected.'));
      });
    });
  }

  async adminJoinRoom(
    accessToken: string,
    payload: {
      roomCode: string;
      spectate?: boolean;
      ghost?: boolean;
      name: string;
      level: number;
      kit: KitId;
      skin: SkinLoadout;
    },
  ): Promise<OnlineRoom> {
    const res = await this.emitAdmin<{ ok: boolean; room?: OnlineRoom; ghost?: boolean; error?: string }>('admin:join_room', {
      accessToken,
      ...payload,
    });
    if (!res.room) throw new Error('Failed to join room.');
    this.rtc.closeAll();
    this.p2pPingMs = 0;
    this.isGhostSpectating = Boolean(payload.ghost);
    this.room = res.room;
    if (!this.isGhostSpectating) {
      this.syncWebRtcForRoom();
      this.handlers.onRoomUpdate?.(res.room);
    }
    return res.room;
  }

  async adminRoomChat(accessToken: string, roomCode: string, message: string, level: number): Promise<ChatMessage[]> {
    const res = await this.emitAdmin<{ ok: boolean; chatLog?: ChatMessage[]; error?: string }>('admin:room_chat', {
      accessToken,
      roomCode,
      message,
      level,
    });
    return Array.isArray(res.chatLog) ? res.chatLog : [];
  }

  async adminMovePlayer(accessToken: string, targetSocketId: string, destinationRoomCode: string): Promise<void> {
    await this.emitAdmin('admin:move_player', { accessToken, targetSocketId, destinationRoomCode });
  }

  async adminKickPlayer(
    accessToken: string,
    target: { targetSocketId?: string; targetUserId?: string },
    reason: string,
  ): Promise<number> {
    const res = await this.emitAdmin<{ ok: boolean; kicked?: number; error?: string }>('admin:kick_player', {
      accessToken,
      ...target,
      reason,
    });
    return Number(res.kicked ?? 0);
  }

  async adminAnnounce(accessToken: string, roomCode: string, message: string): Promise<void> {
    await this.emitAdmin('admin:announce', { accessToken, roomCode, message });
  }

  async adminTriggerNuke(accessToken: string, roomCode: string): Promise<void> {
    await this.emitAdmin('admin:trigger_nuke', { accessToken, roomCode });
  }

  async adminForceEndRound(accessToken: string, roomCode: string): Promise<void> {
    await this.emitAdmin('admin:force_end_round', { accessToken, roomCode });
  }

  async adminRefreshUser(accessToken: string, targetUserId: string): Promise<void> {
    try {
      await this.emitAdmin('admin:refresh_user', { accessToken, targetUserId });
    } catch {
      /* target user may be offline */
    }
  }

  destroy(): void {
    this.stopPingLoop();
    this.isGhostSpectating = false;
    this.serverRelayNeeded = false;
    this.lastRelayProbeAt = 0;
    this.rtc.closeAll();
    this.p2pPingMs = 0;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = 0;
    }
    this.socket?.disconnect();
    this.socket = null;
  }
}
