import type { GameEvent } from '../core/types';
import type { WireCommand, WireWorldSnapshot } from './NetCodec';

const DEFAULT_ICE_SERVERS: RTCIceServer[] = [
  { urls: ['stun:stun.cloudflare.com:3478', 'stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] },
];

/** Max time to wait for ICE + both DataChannels before falling back to Socket.io relay. */
const HANDSHAKE_TIMEOUT_MS = 4500;
/**
 * Brief head-start (ms) given to direct UDP `host`/`srflx` candidates before releasing TURN `relay` / TCP
 * candidates. Prevents aggressive ICE nomination from locking onto a slower TURN relay on LAN/same-PC/same-region
 * connections while still falling back smoothly on symmetric NATs/firewalls.
 */
const RELAY_CANDIDATE_DELAY_MS = 350;
/** Direct P2P RTT probe steady cadence over the unordered `state` channel. */
const P2P_PING_INTERVAL_MS = 1500;
/** Quick warm-up delays (ms after channel open) so initial late-join load spikes clear cleanly. */
const P2P_PING_WARMUP_MS = [120, 380, 750] as const;
/** WebRTC getStats() inspection interval for nominated candidate pair & ICE RTT diagnostics. */
const STATS_POLL_INTERVAL_MS = 3000;
/** Bounded retry backoff delays (ms) if a client's WebRTC handshake fails transiently. */
const CLIENT_RETRY_BACKOFF_MS = [2500, 6000] as const;
/** Tight SCTP send-buffer backpressure limits (bytes) on unreliable `state` channel to prevent bufferbloat. */
const STATE_INPUT_MAX_BUFFERED = 4096;
const STATE_SNAP_MAX_BUFFERED = 8192;

export type IceCandidateKind = 'host' | 'srflx' | 'prflx' | 'relay' | 'unknown';
export type IceProtocolKind = 'udp' | 'tcp' | 'unknown';

export interface RtcPeerDiagnostics {
  peerId: string;
  candidateType: IceCandidateKind;
  remoteCandidateType: IceCandidateKind;
  protocol: IceProtocolKind;
  iceRttMs: number;
  dcRttMs: number;
  route: string;
}

interface PeerEntry {
  peerId: string;
  initiator: boolean;
  pc: RTCPeerConnection;
  stateCh: RTCDataChannel | null;
  eventsCh: RTCDataChannel | null;
  pendingIce: RTCIceCandidateInit[];
  delayedCandidates: RTCIceCandidateInit[];
  relayFlushTimerId: number;
  remoteDescSet: boolean;
  ready: boolean;
  timeoutId: number;
  pingTimerId: number;
  warmupTimerIds: number[];
  statsTimerId: number;
  statsInitialTimerId: number;
  rttSamples: number[];
  diagnostics: RtcPeerDiagnostics;
  lastLoggedRoute: string;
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

function classifyCandidate(cand: RTCIceCandidate): { isDirectUdp: boolean } {
  // Prefer structured RTCIceCandidate fields when available; fall back to SDP attribute parsing
  const raw = cand.candidate || '';
  const typeMatch = /\btyp\s+(host|srflx|prflx|relay)\b/i.exec(raw);
  const candType = (cand.type || (typeMatch ? typeMatch[1].toLowerCase() : '')).toLowerCase();
  const protoMatch = /^candidate:\S+\s+\d+\s+(udp|tcp)\b/i.exec(raw);
  const proto = (cand.protocol || (protoMatch ? protoMatch[1].toLowerCase() : 'udp')).toLowerCase();
  const isDirectUdp = proto === 'udp' && candType !== 'relay';
  return { isDirectUdp };
}

function normalizeCandidateType(raw: unknown): IceCandidateKind {
  if (raw === 'host' || raw === 'srflx' || raw === 'prflx' || raw === 'relay') return raw;
  return 'unknown';
}

function normalizeProtocol(raw: unknown): IceProtocolKind {
  const s = typeof raw === 'string' ? raw.toLowerCase() : '';
  if (s === 'udp' || s === 'tcp') return s;
  return 'unknown';
}

function computeMedian(samples: readonly number[]): number {
  const n = samples.length;
  if (n === 0) return 0;
  if (n === 1) return samples[0];
  const sorted = samples.slice().sort((a, b) => a - b);
  const mid = n >> 1;
  return n % 2 === 1 ? sorted[mid] : Math.round((sorted[mid - 1] + sorted[mid]) * 0.5);
}

/**
 * Host-star WebRTC DataChannel transport layer for low-latency UDP match sync.
 * - Each non-host client opens 1 RTCPeerConnection directly to `room.hostId`.
 * - Two DataChannels per peer:
 *   1. `state`  (`ordered: false, maxRetransmits: 0`): snapshots, continuous move/aim ticks, P2P RTT probes.
 *   2. `events` (`ordered: true`): edge inputs (fire/jump/roll/switch), world events, match-end snapshots.
 * - Prefetches ICE servers early, buffers pre-entry trickle ICE candidates, eliminates cold-join re-entrancy races,
 *   gives direct UDP (`host`/`srflx`) candidates a 350 ms head-start over TURN/TCP, filters RTT outliers via sliding
 *   median + visibility wake guard, and exposes active nominated candidate pair diagnostics via `pc.getStats()`.
 */
export class WebRTCTransport {
  private serverUrl: string;
  private sig: WebRTCSignaler;
  private peers = new Map<string, PeerEntry>();
  /** Buffers trickle ICE candidates that arrive while an async offer/ICE-fetch is still initializing `PeerEntry`. */
  private preEntryIce = new Map<string, RTCIceCandidateInit[]>();
  /** Monotonic generation guards preventing duplicate/stale async connectToHost & handleOffer continuations. */
  private connectGen = 0;
  private hostConnectInFlight: string | null = null;
  private offerGen = new Map<string, number>();
  private retryTimerId = 0;
  private retryAttempts = 0;

  private iceServers: RTCIceServer[] = DEFAULT_ICE_SERVERS;
  private iceLoaded = false;
  private iceFetchPromise: Promise<RTCIceServer[]> | null = null;
  private hostPeerId: string | null = null;
  private lastVisibilityVisibleAt = 0;
  p2pPingMs = 0;

  constructor(serverUrl: string, signaler: WebRTCSignaler) {
    this.serverUrl = serverUrl.replace(/\/+$/, '');
    this.sig = signaler;
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', () => {
        if (!document.hidden) {
          this.lastVisibilityVisibleAt = performance.now();
        }
      });
    }
  }

  private get supported(): boolean {
    return typeof window !== 'undefined' && typeof window.RTCPeerConnection === 'function';
  }

  /** Pre-warms `/net/ice-servers` early (e.g. on lobby connect) so first room join has 0 ms ICE config fetch delay. */
  prefetchIceServers(): void {
    if (!this.supported || this.iceLoaded || this.iceFetchPromise) return;
    void this.getIceServers();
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

  /** Returns active nominated ICE candidate pair diagnostics for the host link (client) or first open peer (host). */
  getPrimaryDiagnostics(): RtcPeerDiagnostics | null {
    if (this.hostPeerId) {
      const p = this.peers.get(this.hostPeerId);
      if (p && p.ready) return p.diagnostics;
      return null;
    }
    for (const p of this.peers.values()) {
      if (p.ready) return p.diagnostics;
    }
    return null;
  }

  /** Non-host client initiates a direct P2P connection to the room host (idempotent across rapid join events). */
  async connectToHost(hostSocketId: string): Promise<void> {
    if (!this.supported || !hostSocketId) return;
    // Guard BEFORE any await so back-to-back room_update + join_room ack + match_started never spawn duplicate PCs!
    if (
      this.hostPeerId === hostSocketId &&
      (this.peers.has(hostSocketId) || this.hostConnectInFlight === hostSocketId)
    ) {
      return;
    }
    this.closeAll();
    this.hostPeerId = hostSocketId;
    this.hostConnectInFlight = hostSocketId;
    this.retryAttempts = 0;
    const gen = ++this.connectGen;
    await this.beginHostOffer(hostSocketId, gen);
  }

  private async beginHostOffer(hostSocketId: string, gen: number): Promise<void> {
    try {
      const iceServers = await this.getIceServers();
      if (gen !== this.connectGen || this.hostPeerId !== hostSocketId) return;
      const entry = this.createPeerEntry(hostSocketId, true, iceServers);
      this.hostConnectInFlight = null;

      const stateCh = entry.pc.createDataChannel('state', { ordered: false, maxRetransmits: 0 });
      const eventsCh = entry.pc.createDataChannel('events', { ordered: true });
      this.attachChannel(entry, stateCh);
      this.attachChannel(entry, eventsCh);

      const offer = await entry.pc.createOffer();
      if (gen !== this.connectGen || this.peers.get(hostSocketId) !== entry) return;
      await entry.pc.setLocalDescription(offer);
      if (gen !== this.connectGen || this.peers.get(hostSocketId) !== entry) return;
      if (entry.pc.localDescription) {
        this.sig.sendOffer(hostSocketId, entry.pc.localDescription.toJSON());
      }
    } catch {
      if (gen === this.connectGen && this.hostPeerId === hostSocketId) {
        this.hostConnectInFlight = null;
        this.closePeer(hostSocketId, true);
      }
    }
  }

  /** Host accepts an incoming offer from a non-host peer in the same room (generation-guarded against races). */
  async handleOffer(fromSocketId: string, sdp: RTCSessionDescriptionInit): Promise<void> {
    if (!this.supported || !fromSocketId || !sdp) return;
    const gen = (this.offerGen.get(fromSocketId) ?? 0) + 1;
    this.offerGen.set(fromSocketId, gen);
    // Close any superseded peer entry while preserving preEntryIce candidates that belong to this new offer
    const existing = this.peers.get(fromSocketId);
    if (existing) this.disposeEntry(existing, true);

    try {
      const iceServers = await this.getIceServers();
      if (this.offerGen.get(fromSocketId) !== gen) return;
      const entry = this.createPeerEntry(fromSocketId, false, iceServers);
      entry.pc.ondatachannel = (ev) => {
        this.attachChannel(entry, ev.channel);
      };
      await entry.pc.setRemoteDescription(new RTCSessionDescription(sdp));
      if (this.offerGen.get(fromSocketId) !== gen || this.peers.get(fromSocketId) !== entry) return;
      entry.remoteDescSet = true;
      await this.flushPendingIce(entry);

      const answer = await entry.pc.createAnswer();
      if (this.offerGen.get(fromSocketId) !== gen || this.peers.get(fromSocketId) !== entry) return;
      await entry.pc.setLocalDescription(answer);
      if (this.offerGen.get(fromSocketId) !== gen || this.peers.get(fromSocketId) !== entry) return;
      if (entry.pc.localDescription) {
        this.sig.sendAnswer(fromSocketId, entry.pc.localDescription.toJSON());
      }
    } catch {
      if (this.offerGen.get(fromSocketId) === gen) {
        this.closePeer(fromSocketId);
      }
    }
  }

  /** Non-host client completes handshake upon receiving host's SDP answer. */
  async handleAnswer(fromSocketId: string, sdp: RTCSessionDescriptionInit): Promise<void> {
    const entry = this.peers.get(fromSocketId);
    if (!entry || !sdp) return;
    // Ignore stale/duplicate answer if signaling is already stable
    if (entry.pc.signalingState !== 'have-local-offer') return;
    try {
      await entry.pc.setRemoteDescription(new RTCSessionDescription(sdp));
      if (this.peers.get(fromSocketId) !== entry) return;
      entry.remoteDescSet = true;
      await this.flushPendingIce(entry);
    } catch {
      if (this.peers.get(fromSocketId) === entry) {
        this.closePeer(fromSocketId, true);
      }
    }
  }

  /** Adds trickle ICE candidates (buffering safely even before `PeerEntry` or `remoteDescription` is ready). */
  async handleIce(fromSocketId: string, candidate: RTCIceCandidateInit): Promise<void> {
    if (!fromSocketId || !candidate) return;
    const entry = this.peers.get(fromSocketId);
    if (!entry) {
      let buf = this.preEntryIce.get(fromSocketId);
      if (!buf) {
        buf = [];
        this.preEntryIce.set(fromSocketId, buf);
      }
      if (buf.length < 48) buf.push(candidate);
      return;
    }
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
      if (this.peers.get(entry.peerId) !== entry) return;
      try {
        await entry.pc.addIceCandidate(new RTCIceCandidate(c));
      } catch {
        /* ignore */
      }
    }
  }

  private createPeerEntry(peerId: string, initiator: boolean, iceServers: RTCIceServer[]): PeerEntry {
    // Cleanly dispose any lingering entry for this peerId so timers/PCs can never leak
    const prev = this.peers.get(peerId);
    if (prev) this.disposeEntry(prev, true);

    const pc = new RTCPeerConnection({ iceServers, iceCandidatePoolSize: 2 });
    const preIce = this.preEntryIce.get(peerId);
    this.preEntryIce.delete(peerId);

    const entry: PeerEntry = {
      peerId,
      initiator,
      pc,
      stateCh: null,
      eventsCh: null,
      pendingIce: preIce ? preIce.slice(0, 48) : [],
      delayedCandidates: [],
      relayFlushTimerId: 0,
      remoteDescSet: false,
      ready: false,
      timeoutId: 0,
      pingTimerId: 0,
      warmupTimerIds: [],
      statsTimerId: 0,
      statsInitialTimerId: 0,
      rttSamples: [],
      diagnostics: {
        peerId,
        candidateType: 'unknown',
        remoteCandidateType: 'unknown',
        protocol: 'unknown',
        iceRttMs: 0,
        dcRttMs: 0,
        route: 'connecting',
      },
      lastLoggedRoute: '',
    };

    entry.timeoutId = window.setTimeout(() => {
      if (this.peers.get(peerId) !== entry || entry.ready) return;
      if (import.meta.env.DEV) {
        console.info(`[Streka WebRTC] Peer ${peerId} timed out after ${HANDSHAKE_TIMEOUT_MS}ms; staying on Socket.io relay.`);
      }
      this.closePeer(peerId, initiator);
    }, HANDSHAKE_TIMEOUT_MS);

    const flushDelayedCandidates = () => {
      if (entry.relayFlushTimerId) {
        clearTimeout(entry.relayFlushTimerId);
        entry.relayFlushTimerId = 0;
      }
      if (this.peers.get(peerId) !== entry || entry.ready) {
        entry.delayedCandidates.length = 0;
        return;
      }
      while (entry.delayedCandidates.length > 0) {
        const c = entry.delayedCandidates.shift()!;
        this.sig.sendIce(peerId, c);
      }
    };

    pc.onicecandidate = (ev) => {
      if (this.peers.get(peerId) !== entry) return;
      if (!ev.candidate) {
        // Gathering complete: if direct P2P hasn't opened yet, release any buffered relay/TCP candidates immediately
        if (!entry.ready && entry.delayedCandidates.length > 0) {
          flushDelayedCandidates();
        }
        return;
      }
      const init = ev.candidate.toJSON();
      const { isDirectUdp } = classifyCandidate(ev.candidate);
      if (isDirectUdp) {
        // Always trickle direct UDP (host / srflx / prflx) candidates immediately
        this.sig.sendIce(peerId, init);
      } else if (!entry.ready) {
        // Briefly stagger TURN relay & TCP candidates so direct UDP wins ICE nomination cleanly
        entry.delayedCandidates.push(init);
        if (!entry.relayFlushTimerId) {
          entry.relayFlushTimerId = window.setTimeout(flushDelayedCandidates, RELAY_CANDIDATE_DELAY_MS);
        }
      }
    };

    pc.oniceconnectionstatechange = () => {
      if (this.peers.get(peerId) !== entry) return;
      const st = pc.iceConnectionState;
      if (st === 'failed' || st === 'closed') {
        this.closePeer(peerId, initiator);
      }
    };

    pc.onconnectionstatechange = () => {
      if (this.peers.get(peerId) !== entry) return;
      const st = pc.connectionState;
      if (st === 'failed' || st === 'closed') {
        this.closePeer(peerId, initiator);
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
      if (this.peers.get(entry.peerId) !== entry) return;
      const bothOpen = entry.stateCh?.readyState === 'open' && entry.eventsCh?.readyState === 'open';
      if (bothOpen && !entry.ready) {
        entry.ready = true;
        if (entry.timeoutId) {
          clearTimeout(entry.timeoutId);
          entry.timeoutId = 0;
        }
        if (entry.relayFlushTimerId) {
          clearTimeout(entry.relayFlushTimerId);
          entry.relayFlushTimerId = 0;
        }
        entry.delayedCandidates.length = 0;
        if (entry.initiator) {
          this.retryAttempts = 0;
          this.startP2pPing(entry);
        }
        this.startStatsPolling(entry);
        this.sig.onStateChanged();
      }
    };

    ch.onclose = () => {
      if (this.peers.get(entry.peerId) === entry) {
        this.closePeer(entry.peerId, entry.initiator);
      }
    };

    ch.onerror = () => {
      if (this.peers.get(entry.peerId) === entry) {
        this.closePeer(entry.peerId, entry.initiator);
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
          const now = performance.now();
          // Ignore background-tab throttled or just-woke samples so tab switching never poisons RTT
          if (typeof document !== 'undefined' && (document.hidden || now - this.lastVisibilityVisibleAt < 600)) {
            return;
          }
          const rawSample = Math.max(1, Math.round(now - msg.t0));
          if (rawSample > 2500) return;

          // If native WebRTC ICE RTT is already known and far lower than a one-off JS stall spike, clamp outlier
          const iceRtt = entry.diagnostics.iceRttMs;
          let sample = rawSample;
          if (iceRtt > 0 && entry.rttSamples.length < 2 && rawSample > iceRtt * 3 + 45) {
            sample = Math.max(1, Math.round(iceRtt + 2));
          }

          entry.rttSamples.push(sample);
          if (entry.rttSamples.length > 5) entry.rttSamples.shift();
          const median = computeMedian(entry.rttSamples);
          entry.diagnostics.dcRttMs = median;
          // Drop quickly toward lower true RTT; smooth upward jitter gently
          if (this.p2pPingMs <= 0) {
            this.p2pPingMs = median;
          } else if (median < this.p2pPingMs) {
            this.p2pPingMs = Math.max(1, Math.round(this.p2pPingMs * 0.25 + median * 0.75));
          } else {
            this.p2pPingMs = Math.max(1, Math.round(this.p2pPingMs * 0.55 + median * 0.45));
          }
          this.sig.onP2pPing(this.p2pPingMs);
          break;
        }
      }
    };
  }

  private startP2pPing(entry: PeerEntry): void {
    this.clearPingTimers(entry);
    const probe = () => {
      if (this.peers.get(entry.peerId) !== entry || entry.stateCh?.readyState !== 'open') return;
      if (typeof document !== 'undefined' && document.hidden) return;
      try {
        entry.stateCh.send(JSON.stringify({ t: 'p', t0: performance.now() }));
      } catch {
        /* ignore */
      }
    };
    // Warm-up burst after initial map/snapshot frame settles so late-join load spikes don't pollute first RTT
    for (const delayMs of P2P_PING_WARMUP_MS) {
      entry.warmupTimerIds.push(window.setTimeout(probe, delayMs));
    }
    entry.pingTimerId = window.setInterval(probe, P2P_PING_INTERVAL_MS);
  }

  private startStatsPolling(entry: PeerEntry): void {
    const inspect = () => {
      if (this.peers.get(entry.peerId) !== entry || !entry.ready) return;
      void entry.pc
        .getStats()
        .then((report) => {
          if (this.peers.get(entry.peerId) !== entry || !entry.ready) return;
          let selectedPairId = '';
          let selectedPair: Record<string, unknown> | null = null;
          const locals = new Map<string, Record<string, unknown>>();
          const remotes = new Map<string, Record<string, unknown>>();
          const pairs: Record<string, unknown>[] = [];

          report.forEach((rawStat: unknown) => {
            if (!rawStat || typeof rawStat !== 'object') return;
            const stat = rawStat as Record<string, unknown>;
            const type = stat.type;
            if (type === 'transport' && typeof stat.selectedCandidatePairId === 'string') {
              selectedPairId = stat.selectedCandidatePairId;
            } else if (type === 'local-candidate' && typeof stat.id === 'string') {
              locals.set(stat.id, stat);
            } else if (type === 'remote-candidate' && typeof stat.id === 'string') {
              remotes.set(stat.id, stat);
            } else if (type === 'candidate-pair') {
              pairs.push(stat);
            }
          });

          for (let i = 0; i < pairs.length; i++) {
            const stat = pairs[i];
            if (selectedPairId && stat.id === selectedPairId) {
              selectedPair = stat;
              break;
            }
            if (!selectedPair && stat.state === 'succeeded' && stat.nominated) {
              selectedPair = stat;
            }
          }

          if (!selectedPair) return;
          const localCand =
            typeof selectedPair.localCandidateId === 'string' ? locals.get(selectedPair.localCandidateId) : undefined;
          const remoteCand =
            typeof selectedPair.remoteCandidateId === 'string' ? remotes.get(selectedPair.remoteCandidateId) : undefined;

          const localType = normalizeCandidateType(localCand?.candidateType);
          const remoteType = normalizeCandidateType(remoteCand?.candidateType);
          const protocol = normalizeProtocol(localCand?.protocol ?? remoteCand?.protocol);
          const rawRttSec = typeof selectedPair.currentRoundTripTime === 'number' ? selectedPair.currentRoundTripTime : 0;
          const iceRttMs = rawRttSec > 0 && rawRttSec < 5 ? Math.max(1, Math.round(rawRttSec * 1000)) : 0;
          const route = `${localType}/${protocol}`;

          entry.diagnostics.candidateType = localType;
          entry.diagnostics.remoteCandidateType = remoteType;
          entry.diagnostics.protocol = protocol;
          if (iceRttMs > 0) entry.diagnostics.iceRttMs = iceRttMs;
          entry.diagnostics.route = route;

          // Seed P2P ping immediately from native ICE RTT if DC warm-up pong hasn't returned yet
          if (entry.initiator && this.p2pPingMs <= 0 && iceRttMs > 0) {
            this.p2pPingMs = iceRttMs;
            this.sig.onP2pPing(this.p2pPingMs);
          }

          if (import.meta.env.DEV && route !== entry.lastLoggedRoute) {
            entry.lastLoggedRoute = route;
            console.info(
              `[Streka WebRTC] P2P route (${entry.peerId}): local=${localType} remote=${remoteType} proto=${protocol} iceRTT=${iceRttMs}ms`,
            );
          }
        })
        .catch(() => {
          /* ignore stats read errors during teardown */
        });
    };

    entry.statsInitialTimerId = window.setTimeout(inspect, 120);
    entry.statsTimerId = window.setInterval(inspect, STATS_POLL_INTERVAL_MS);
  }

  private clearPingTimers(entry: PeerEntry): void {
    if (entry.pingTimerId) {
      clearInterval(entry.pingTimerId);
      entry.pingTimerId = 0;
    }
    for (const id of entry.warmupTimerIds) clearTimeout(id);
    entry.warmupTimerIds.length = 0;
  }

  /** Non-host -> Host: sends compact input over P2P (`events` for edge actions, `state` for continuous move/aim). */
  sendInputToHost(wire: WireCommand, reliable: boolean): boolean {
    if (!this.hostPeerId) return false;
    const entry = this.peers.get(this.hostPeerId);
    if (!entry || !entry.ready) return false;
    const ch = reliable ? entry.eventsCh : entry.stateCh;
    if (!ch || ch.readyState !== 'open') return false;
    // Drop non-reliable move tick if local send buffer backed up (> 4 KB) to avoid SCTP bufferbloat
    if (!reliable && ch.bufferedAmount > STATE_INPUT_MAX_BUFFERED) return true;
    try {
      ch.send(JSON.stringify({ t: 'i', d: wire }));
      return true;
    } catch {
      this.closePeer(entry.peerId, true);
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
    let json = '';
    for (const entry of this.peers.values()) {
      if (!entry.ready) continue;
      const ch = reliable ? entry.eventsCh : entry.stateCh;
      if (!ch || ch.readyState !== 'open') continue;
      if (!reliable && ch.bufferedAmount > STATE_SNAP_MAX_BUFFERED) continue;
      if (!json) json = JSON.stringify({ t: 's', d: wire });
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
    let json = '';
    for (const entry of this.peers.values()) {
      if (!entry.ready) continue;
      const ch = entry.eventsCh;
      if (!ch || ch.readyState !== 'open') continue;
      if (!json) json = JSON.stringify({ t: 'e', d: events });
      try {
        ch.send(json);
        delivered.push(entry.peerId);
      } catch {
        this.closePeer(entry.peerId);
      }
    }
    return delivered;
  }

  private scheduleHostRetry(hostSocketId: string): void {
    if (this.retryTimerId || this.hostPeerId !== hostSocketId) return;
    if (this.retryAttempts >= CLIENT_RETRY_BACKOFF_MS.length) return;
    const delay = CLIENT_RETRY_BACKOFF_MS[this.retryAttempts++];
    const gen = ++this.connectGen;
    this.retryTimerId = window.setTimeout(() => {
      this.retryTimerId = 0;
      if (gen !== this.connectGen || this.hostPeerId !== hostSocketId || this.peers.has(hostSocketId)) return;
      this.hostConnectInFlight = hostSocketId;
      void this.beginHostOffer(hostSocketId, gen);
    }, delay);
  }

  private disposeEntry(entry: PeerEntry, keepPreIce = false): void {
    if (this.peers.get(entry.peerId) === entry) {
      this.peers.delete(entry.peerId);
    }
    if (!keepPreIce) this.preEntryIce.delete(entry.peerId);
    entry.ready = false;
    if (entry.timeoutId) {
      clearTimeout(entry.timeoutId);
      entry.timeoutId = 0;
    }
    if (entry.relayFlushTimerId) {
      clearTimeout(entry.relayFlushTimerId);
      entry.relayFlushTimerId = 0;
    }
    if (entry.statsInitialTimerId) {
      clearTimeout(entry.statsInitialTimerId);
      entry.statsInitialTimerId = 0;
    }
    if (entry.statsTimerId) {
      clearInterval(entry.statsTimerId);
      entry.statsTimerId = 0;
    }
    this.clearPingTimers(entry);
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

  closePeer(peerId: string, allowRetry = false): void {
    const entry = this.peers.get(peerId);
    this.preEntryIce.delete(peerId);
    this.offerGen.delete(peerId);
    const wasReady = Boolean(entry && entry.ready);
    if (entry) this.disposeEntry(entry, false);
    if (this.hostPeerId === peerId) {
      this.p2pPingMs = 0;
      if (this.hostConnectInFlight === peerId) this.hostConnectInFlight = null;
      if (allowRetry) this.scheduleHostRetry(peerId);
    }
    if (wasReady) this.sig.onStateChanged();
  }

  closeAll(): void {
    const hadReady = this.openPeerCount > 0;
    this.connectGen++;
    this.hostConnectInFlight = null;
    if (this.retryTimerId) {
      clearTimeout(this.retryTimerId);
      this.retryTimerId = 0;
    }
    this.retryAttempts = 0;
    this.hostPeerId = null;
    this.p2pPingMs = 0;
    this.preEntryIce.clear();
    this.offerGen.clear();
    const entries = [...this.peers.values()];
    this.peers.clear();
    for (const entry of entries) {
      this.disposeEntry(entry, false);
    }
    if (hadReady) this.sig.onStateChanged();
  }
}
