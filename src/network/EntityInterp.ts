import { clamp } from '../core/types';

export interface InterpSnapshot {
  t: number; // host simulation time (sec)
  x: number;
  y: number;
  vx: number;
  vy: number;
  aim: number;
  alive: boolean;
}

/**
 * Base interpolation buffer delay (~48 ms ≈ 1.45 snapshots at 30 Hz); drops cleanly to 38 ms on low-jitter
 * same-region/LAN P2P links and expands smoothly up to 130 ms on higher-jitter connections.
 */
export const ENTITY_INTERP_DELAY_SEC = 0.048;
const MIN_INTERP_DELAY_SEC = 0.038;
const MAX_INTERP_DELAY_SEC = 0.13;
/** Brief velocity extrapolation clamp when a host snapshot arrives late (prevents freezing or wall overshoot). */
export const ENTITY_MAX_EXTRAP_SEC = 0.10;
/** Max buffered snapshots kept per remote entity. */
const MAX_ENTITY_SAMPLES = 8;
/** Position jump threshold treated as teleport/respawn (skip interpolation). */
const TELEPORT_SNAP_PX = 220;

function lerpAngle(a: number, b: number, t: number): number {
  let d = b - a;
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return a + d * t;
}

/**
 * Adaptive time-stamped snapshot interpolation buffer for remote players & host-simulated bots.
 * Tracks snapshot arrival jitter + host simulation clock, dynamically tunes interpolation delay
 * between 38 ms and 130 ms, and exposes exact `viewTime` for host-side lag compensation.
 */
export class EntityInterpBuffer {
  private buffers = new Map<number, InterpSnapshot[]>();
  private clockReady = false;
  private estHostTime = 0;
  private lastHostTime = -1;
  private lastArrivalMs = 0;
  private emaIntervalSec = 1 / 30;
  private emaJitterSec = 0.004;
  private currentDelaySec = ENTITY_INTERP_DELAY_SEC;
  private readonly sampleOut = { x: 0, y: 0, aim: 0 };

  clear(): void {
    this.buffers.clear();
    this.clockReady = false;
    this.estHostTime = 0;
    this.lastHostTime = -1;
    this.lastArrivalMs = 0;
    this.emaIntervalSec = 1 / 30;
    this.emaJitterSec = 0.004;
    this.currentDelaySec = ENTITY_INTERP_DELAY_SEC;
  }

  resetEntity(id: number): void {
    this.buffers.delete(id);
  }

  getDelaySec(): number {
    return this.currentDelaySec;
  }

  /** Called on every incoming authoritative host snapshot (`snap.t` in seconds). */
  pushSnapshot(
    hostTime: number,
    players: readonly { id: number; x: number; y: number; vx: number; vy: number; aim: number; alive: boolean }[],
    excludeId: number,
  ): void {
    // Drop out-of-order / duplicate unordered UDP snapshots BEFORE updating jitter or clock estimates
    if (this.lastHostTime >= 0 && hostTime <= this.lastHostTime) return;
    this.lastHostTime = hostTime;

    const nowMs = performance.now();
    if (this.lastArrivalMs > 0) {
      const arrivalDt = (nowMs - this.lastArrivalMs) / 1000;
      if (arrivalDt > 0.005 && arrivalDt < 0.35) {
        const diff = Math.abs(arrivalDt - this.emaIntervalSec);
        this.emaIntervalSec += (arrivalDt - this.emaIntervalSec) * 0.14;
        this.emaJitterSec += (diff - this.emaJitterSec) * 0.2;
        const targetDelay = clamp(
          this.emaIntervalSec * 1.12 + this.emaJitterSec * 2.2 + 0.002,
          MIN_INTERP_DELAY_SEC,
          MAX_INTERP_DELAY_SEC,
        );
        // Expand quickly on jitter spikes, tighten smoothly once same-region P2P stabilizes
        const rate = targetDelay > this.currentDelaySec ? 0.28 : 0.1;
        this.currentDelaySec += (targetDelay - this.currentDelaySec) * rate;
      }
    }
    this.lastArrivalMs = nowMs;

    if (!this.clockReady || Math.abs(hostTime - this.estHostTime) > 0.35) {
      this.estHostTime = hostTime;
      this.clockReady = true;
    } else {
      const err = hostTime - this.estHostTime;
      // Gentle steering under normal micro-jitter (< 40 ms) to keep motion silk-smooth; faster catch-up on drift
      const steer = Math.abs(err) < 0.04 ? 0.15 : 0.3;
      this.estHostTime += err * steer;
    }

    for (let i = 0; i < players.length; i++) {
      const ps = players[i];
      if (ps.id === excludeId) continue;
      let buf = this.buffers.get(ps.id);
      if (!buf) {
        buf = [];
        this.buffers.set(ps.id, buf);
      }
      const last = buf[buf.length - 1];
      if (last && hostTime <= last.t) continue;
      buf.push({
        t: hostTime,
        x: ps.x,
        y: ps.y,
        vx: ps.vx,
        vy: ps.vy,
        aim: ps.aim,
        alive: ps.alive,
      });
      if (buf.length > MAX_ENTITY_SAMPLES) buf.shift();
    }
  }

  /** Advance smooth host-clock estimate by `dt` once per client fixedUpdate tick. */
  advance(dt: number): void {
    if (this.clockReady) this.estHostTime += dt;
  }

  /** Exact host simulation timestamp at which remote stickmen are currently rendered (used for lag comp). */
  getViewTime(): number {
    if (!this.clockReady) return 0;
    return Math.max(0, this.estHostTime - this.currentDelaySec);
  }

  /** Samples smoothed `(x, y, aim)` for a remote entity at `renderTime = estHostTime - currentDelaySec` (zero-alloc). */
  sample(id: number): { x: number; y: number; aim: number } | null {
    const buf = this.buffers.get(id);
    if (!buf || buf.length === 0) return null;
    const out = this.sampleOut;
    if (buf.length === 1) {
      const s = buf[0];
      out.x = s.x;
      out.y = s.y;
      out.aim = s.aim;
      return out;
    }

    const renderT = this.estHostTime - this.currentDelaySec;

    // 1. Before oldest sample -> hold oldest
    if (renderT <= buf[0].t) {
      out.x = buf[0].x;
      out.y = buf[0].y;
      out.aim = buf[0].aim;
      return out;
    }

    // 2. Bracketed between two samples [s0, s1] -> exact linear pos + shortest-angle aim interpolation
    for (let i = 0; i < buf.length - 1; i++) {
      const s0 = buf[i];
      const s1 = buf[i + 1];
      if (renderT >= s0.t && renderT <= s1.t) {
        if (!s0.alive || !s1.alive || Math.hypot(s1.x - s0.x, s1.y - s0.y) > TELEPORT_SNAP_PX) {
          out.x = s1.x;
          out.y = s1.y;
          out.aim = s1.aim;
          return out;
        }
        const span = s1.t - s0.t;
        const alpha = span > 1e-5 ? clamp((renderT - s0.t) / span, 0, 1) : 1;
        out.x = s0.x + (s1.x - s0.x) * alpha;
        out.y = s0.y + (s1.y - s0.y) * alpha;
        out.aim = lerpAngle(s0.aim, s1.aim, alpha);
        return out;
      }
    }

    // 3. Packet arrived slightly late -> damped clamped velocity extrapolation up to ENTITY_MAX_EXTRAP_SEC (100 ms)
    const newest = buf[buf.length - 1];
    if (!newest.alive) {
      out.x = newest.x;
      out.y = newest.y;
      out.aim = newest.aim;
      return out;
    }
    const over = clamp(renderT - newest.t, 0, ENTITY_MAX_EXTRAP_SEC);
    const damp = 1 - (over / ENTITY_MAX_EXTRAP_SEC) * 0.25;
    out.x = newest.x + newest.vx * over * 0.85 * damp;
    out.y = newest.y + newest.vy * over * 0.65 * damp;
    out.aim = newest.aim;
    return out;
  }
}
