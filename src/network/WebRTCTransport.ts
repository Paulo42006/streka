import type { GameEvent } from '../core/types';
import type { WireCommand, WireWorldSnapshot } from './NetCodec';

const DEFAULT_ICE_SERVERS: RTCIceServer[] = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
];

/** Max time to wait for ICE + both DataChannels before silently falling back to Socket.io relay. */
const HANDSHAKE_TIMEOUT_MS = 4500;
/** Direct P2P RTT probe cadence over the unordered `state` channel. */
const P2P_PING_INTERVAL_MS = 2000;

interface PeerEntry {
  peerId: string;
  initiator: boolean;
  pc: RTCPeerConnection;
  stateCh: RTCDataChannel | null;
  eventsCh: RTCDataChannel | null;
  pendingIce: RTCIceCandidateInit[];
  remoteDescSet: boolean;
  ready: boolean;
  timeoutId: number;
  pingTimerId: number;
}

type DcEnvelope =
  | { t: 's'; d: WireWorldSnapshot }
  | { t: 'e'; d: GameEvent[] }
  | { t: 'i'; d: WireCommand }
  | { t: 'p'; t0: number }
  | { t: 'q'; t0: number };

export interface WebRTCSignaler {
  sendOffer: (to: string, sdp: RTCSessionDescriptionInit) => void;
  sendAnswer: (to: string, sdp: RTCSessionDescriptionInit) => void;
  sendIce: (to: string, candidate: RTCIceCandidateInit) => void;
  onWorldState: (snap: WireWorldSnapshot) => void;
  onWorldEvents: (events: GameEvent[]) => void;
  onRemoteInput: (peerId: string, cmd: WireCommand) => void;
  onP2pPing: (rttMs: number) => void;
  onStateChanged: () => void;
}

/**
 * Host-star WebRTC DataChannel transport layer for low-latency UDP match sync.
 * - Each non-host client opens 1 RTCPeerConnection directly to `room.hostId`.
 * - Two DataChannels per peer:
 *   1. `state`  (`ordered: false, maxRetransmits: 0`): snapshots, continuous move/aim ticks, P2P RTT probes.
 *   2. `events` (`ordered: true`): edge inputs (fire/jump/roll/switch), world events, match-end snapshots.
 * - Automatically falls back silently to Socket.io relay if ICE/DataChannel doesn't open within 4.5s or closes.
 */
export class WebRTCTransport {
  private serverUrl: string;
  private sig: WebRTCSignaler;
  private peers = new Map<string, PeerEntry>();
  private iceServers: RTCIceServer[] = DEFAULT_ICE_SERVERS;
  private iceLoaded = false;
  private iceFetchPromise: Promise<RTCIceServer[]> | null = null;
  private hostPeerId: string | null = null;
  p2pPingMs = 0;

  constructor(serverUrl: string, signaler: WebRTCSignaler) {
    this.serverUrl = serverUrl.replace(/\/+$/, '');
    this.sig = signaler;
  }

  private get supported(): boolean {
    return typeof window !== 'undefined' && typeof window.RTCPeerConnection === 'function';
  }

  private async getIceServers(): Promise<RTCIceServer[]> {
    if (this.iceLoaded) return this.iceServers;
    if (!this.iceFetchPromise) {
      this.iceFetchPromise = fetch(`${this.serverUrl}/net/ice-servers`)
        .then((r) => (r.ok ? r.json() : null))
        .then((data: { iceServers?: RTCIceServer[] } | null) => {
          if (data && Array.isArray(data.iceServers) && data.iceServers.length > 0) {
            this.iceServers = data.iceServers;
          }
          this.iceLoaded = true;
          return this.iceServers;
        })
        .catch(() => {
          this.iceLoaded = true;
          return this.iceServers;
        });
    }
    return this.iceFetchPromise;
  }

  get openPeerCount(): number {
    let n = 0;
    for (const p of this.peers.values()) {
      if (p.ready) n++;
    }
    return n;
  }

  isPeerOpen(peerId: string): boolean {
    const p = this.peers.get(peerId);
    return Boolean(p && p.ready);
  }

  isHostChannelOpen(): boolean {
    return Boolean(this.hostPeerId && this.isPeerOpen(this.hostPeerId));
  }

  /** Non-host client initiates a direct P2P connection to the room host. */
  async connectToHost(hostSocketId: string): Promise<void> {
    if (!this.supported || !hostSocketId) return;
    if (this.hostPeerId === hostSocketId && this.peers.has(hostSocketId)) return;
    this.closeAll();
    this.hostPeerId = hostSocketId;
    try {
      const iceServers = await this.getIceServers();
      if (this.hostPeerId !== hostSocketId) return;
      const entry = this.createPeerEntry(hostSocketId, true, iceServers);
      const stateCh = entry.pc.createDataChannel('state', { ordered: false, maxRetransmits: 0 });
      const eventsCh = entry.pc.createDataChannel('events', { ordered: true });
      this.attachChannel(entry, stateCh);
      this.attachChannel(entry, eventsCh);

      const offer = await entry.pc.createOffer();
      if (!this.peers.has(hostSocketId)) return;
      await entry.pc.setLocalDescription(offer);
      if (entry.pc.localDescription) {
        this.sig.sendOffer(hostSocketId, entry.pc.localDescription.toJSON());
      }
    } catch {
      this.closePeer(hostSocketId);
    }
  }

  /** Host accepts an incoming offer from a non-host peer in the same room. */
  async handleOffer(fromSocketId: string, sdp: RTCSessionDescriptionInit): Promise<void> {
    if (!this.supported || !fromSocketId || !sdp) return;
    this.closePeer(fromSocketId);
    try {
      const iceServers = await this.getIceServers();
      const entry = this.createPeerEntry(fromSocketId, false, iceServers);
      entry.pc.ondatachannel = (ev) => {
        this.attachChannel(entry, ev.channel);
      };
      await entry.pc.setRemoteDescription(new RTCSessionDescription(sdp));
      entry.remoteDescSet = true;
      await this.flushPendingIce(entry);

      const answer = await entry.pc.createAnswer();
      if (!this.peers.has(fromSocketId)) return;
      await entry.pc.setLocalDescription(answer);
      if (entry.pc.localDescription) {
        this.sig.sendAnswer(fromSocketId, entry.pc.localDescription.toJSON());
      }
    } catch {
      this.closePeer(fromSocketId);
    }
  }

  /** Non-host client completes handshake upon receiving host's SDP answer. */
  async handleAnswer(fromSocketId: string, sdp: RTCSessionDescriptionInit): Promise<void> {
    const entry = this.peers.get(fromSocketId);
    if (!entry || !sdp) return;
    try {
      await entry.pc.setRemoteDescription(new RTCSessionDescription(sdp));
      entry.remoteDescSet = true;
      await this.flushPendingIce(entry);
    } catch {
      this.closePeer(fromSocketId);
    }
  }

  /** Adds trickle ICE candidates (queuing until remoteDescription is applied). */
  async handleIce(fromSocketId: string, candidate: RTCIceCandidateInit): Promise<void> {
    const entry = this.peers.get(fromSocketId);
    if (!entry || !candidate) return;
    if (!entry.remoteDescSet) {
      if (entry.pendingIce.length < 48) entry.pendingIce.push(candidate);
      return;
    }
    try {
      await entry.pc.addIceCandidate(new RTCIceCandidate(candidate));
    } catch {
      /* ignore stale/duplicate ICE candidate */
    }
  }

  private async flushPendingIce(entry: PeerEntry): Promise<void> {
    while (entry.pendingIce.length > 0) {
      const c = entry.pendingIce.shift()!;
      try {
        await entry.pc.addIceCandidate(new RTCIceCandidate(c));
      } catch {
        /* ignore */
      }
    }
  }

  private createPeerEntry(peerId: string, initiator: boolean, iceServers: RTCIceServer[]): PeerEntry {
    const pc = new RTCPeerConnection({ iceServers });
    const entry: PeerEntry = {
      peerId,
      initiator,
      pc,
      stateCh: null,
      eventsCh: null,
      pendingIce: [],
      remoteDescSet: false,
      ready: false,
      timeoutId: 0,
      pingTimerId: 0,
    };

    entry.timeoutId = window.setTimeout(() => {
      if (!entry.ready) {
        if (import.meta.env.DEV) {
          console.info(`[Streka WebRTC] Peer ${peerId} timed out after ${HANDSHAKE_TIMEOUT_MS}ms; staying on Socket.io relay.`);
        }
        this.closePeer(peerId);
      }
    }, HANDSHAKE_TIMEOUT_MS);

    pc.onicecandidate = (ev) => {
      if (ev.candidate) {
        this.sig.sendIce(peerId, ev.candidate.toJSON());
      }
    };

    pc.oniceconnectionstatechange = () => {
      const st = pc.iceConnectionState;
      if (st === 'failed' || st === 'closed') {
        this.closePeer(peerId);
      }
    };

    pc.onconnectionstatechange = () => {
      const st = pc.connectionState;
      if (st === 'failed' || st === 'closed') {
        this.closePeer(peerId);
      }
    };

    this.peers.set(peerId, entry);
    return entry;
  }

  private attachChannel(entry: PeerEntry, ch: RTCDataChannel): void {
    if (ch.label === 'state') entry.stateCh = ch;
    else if (ch.label === 'events') entry.eventsCh = ch;
    else return;

    ch.onopen = () => {
      const bothOpen = entry.stateCh?.readyState === 'open' && entry.eventsCh?.readyState === 'open';
      if (bothOpen && !entry.ready) {
        entry.ready = true;
        if (entry.timeoutId) {
          clearTimeout(entry.timeoutId);
          entry.timeoutId = 0;
        }
        if (entry.initiator) this.startP2pPing(entry);
        this.sig.onStateChanged();
      }
    };

    ch.onclose = () => {
      if (this.peers.get(entry.peerId) === entry) {
        this.closePeer(entry.peerId);
      }
    };

    ch.onerror = () => {
      if (this.peers.get(entry.peerId) === entry) {
        this.closePeer(entry.peerId);
      }
    };

    ch.onmessage = (ev) => {
      if (typeof ev.data !== 'string') return;
      let msg: DcEnvelope;
      try {
        msg = JSON.parse(ev.data) as DcEnvelope;
      } catch {
        return;
      }
      if (!msg || typeof msg.t !== 'string') return;
      switch (msg.t) {
        case 's':
          this.sig.onWorldState(msg.d);
          break;
        case 'e':
          this.sig.onWorldEvents(msg.d);
          break;
        case 'i':
          this.sig.onRemoteInput(entry.peerId, msg.d);
          break;
        case 'p':
          // Host echoes P2P ping immediately on unordered `state` channel
          if (entry.stateCh?.readyState === 'open') {
            try {
              entry.stateCh.send(JSON.stringify({ t: 'q', t0: msg.t0 }));
            } catch {
              /* ignore */
            }
          }
          break;
        case 'q': {
          const sample = Math.max(1, Math.round(performance.now() - msg.t0));
          if (sample <= 4000) {
            this.p2pPingMs =
              this.p2pPingMs > 0 ? Math.max(1, Math.round(this.p2pPingMs * 0.35 + sample * 0.65)) : sample;
            this.sig.onP2pPing(this.p2pPingMs);
          }
          break;
        }
      }
    };
  }

  private startP2pPing(entry: PeerEntry): void {
    if (entry.pingTimerId) clearInterval(entry.pingTimerId);
    const probe = () => {
      if (entry.stateCh?.readyState !== 'open') return;
      try {
        entry.stateCh.send(JSON.stringify({ t: 'p', t0: performance.now() }));
      } catch {
        /* ignore */
      }
    };
    probe();
    entry.pingTimerId = window.setInterval(probe, P2P_PING_INTERVAL_MS);
  }

  /** Non-host -> Host: sends compact input over P2P (`events` for edge actions, `state` for continuous move/aim). */
  sendInputToHost(wire: WireCommand, reliable: boolean): boolean {
    if (!this.hostPeerId) return false;
    const entry = this.peers.get(this.hostPeerId);
    if (!entry || !entry.ready) return false;
    const ch = reliable ? entry.eventsCh : entry.stateCh;
    if (!ch || ch.readyState !== 'open') return false;
    // Drop non-reliable move tick if local send buffer backed up (> 16 KB)
    if (!reliable && ch.bufferedAmount > 16384) return true;
    try {
      ch.send(JSON.stringify({ t: 'i', d: wire }));
      return true;
    } catch {
      this.closePeer(entry.peerId);
      return false;
    }
  }

  /**
   * Host -> P2P Clients: broadcasts compact `world_state` to all open WebRTC peers.
   * Returns socketIds that were successfully served via P2P so the Socket.io fallback skips them.
   */
  broadcastWorldState(wire: WireWorldSnapshot, reliable: boolean): string[] {
    const delivered: string[] = [];
    if (this.peers.size === 0) return delivered;
    const json = JSON.stringify({ t: 's', d: wire });
    for (const entry of this.peers.values()) {
      if (!entry.ready) continue;
      const ch = reliable ? entry.eventsCh : entry.stateCh;
      if (!ch || ch.readyState !== 'open') continue;
      if (!reliable && ch.bufferedAmount > 32768) continue;
      try {
        ch.send(json);
        delivered.push(entry.peerId);
      } catch {
        this.closePeer(entry.peerId);
      }
    }
    return delivered;
  }

  /**
   * Host -> P2P Clients: sends reliable combat/FX `world_events` over the ordered `events` channel.
   * Returns socketIds that received the batch over P2P.
   */
  broadcastWorldEvents(events: GameEvent[]): string[] {
    const delivered: string[] = [];
    if (this.peers.size === 0 || events.length === 0) return delivered;
    const json = JSON.stringify({ t: 'e', d: events });
    for (const entry of this.peers.values()) {
      if (!entry.ready) continue;
      const ch = entry.eventsCh;
      if (!ch || ch.readyState !== 'open') continue;
      try {
        ch.send(json);
        delivered.push(entry.peerId);
      } catch {
        this.closePeer(entry.peerId);
      }
    }
    return delivered;
  }

  closePeer(peerId: string): void {
    const entry = this.peers.get(peerId);
    if (!entry) return;
    this.peers.delete(peerId);
    const wasReady = entry.ready;
    entry.ready = false;
    if (entry.timeoutId) clearTimeout(entry.timeoutId);
    if (entry.pingTimerId) clearInterval(entry.pingTimerId);
    try {
      entry.stateCh?.close();
    } catch {
      /* ignore */
    }
    try {
      entry.eventsCh?.close();
    } catch {
      /* ignore */
    }
    try {
      entry.pc.close();
    } catch {
      /* ignore */
    }
    if (this.hostPeerId === peerId) {
      this.p2pPingMs = 0;
    }
    if (wasReady) this.sig.onStateChanged();
  }

  closeAll(): void {
    const hadReady = this.openPeerCount > 0;
    const ids = [...this.peers.keys()];
    this.hostPeerId = null;
    this.p2pPingMs = 0;
    for (const id of ids) {
      const entry = this.peers.get(id);
      if (!entry) continue;
      this.peers.delete(id);
      if (entry.timeoutId) clearTimeout(entry.timeoutId);
      if (entry.pingTimerId) clearInterval(entry.pingTimerId);
      try {
        entry.stateCh?.close();
      } catch {
        /* ignore */
      }
      try {
        entry.eventsCh?.close();
      } catch {
        /* ignore */
      }
      try {
        entry.pc.close();
      } catch {
        /* ignore */
      }
    }
    if (hadReady) this.sig.onStateChanged();
  }
}
