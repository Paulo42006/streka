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

/** Interpolation buffer delay (85 ms ≈ ~2 snapshots at 24 Hz) so remote stickmen render smoothly without jitter. */
export const ENTITY_INTERP_DELAY_SEC = 0.085;
/** Brief velocity extrapolation clamp when a host snapshot arrives late (prevents freezing or wall overshoot). */
export const ENTITY_MAX_EXTRAP_SEC = 0.075;
/** Max buffered snapshots kept per remote entity. */
const MAX_ENTITY_SAMPLES = 6;
/** Position jump threshold treated as teleport/respawn (skip interpolation). */
const TELEPORT_SNAP_PX = 220;

function lerpAngle(a: number, b: number, t: number): number {
  let d = b - a;
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return a + d * t;
}

/**
 * Time-stamped snapshot interpolation buffer for remote players & host-simulated bots.
 * Tracks a smooth local estimate of the host's simulation clock, interpolates remote entities
 * at `hostClock - ENTITY_INTERP_DELAY_SEC`, and exposes that exact `viewTime` for lag-compensated shots.
 */
export class EntityInterpBuffer {
  private buffers = new Map<number, InterpSnapshot[]>();
  private clockReady = false;
  private estHostTime = 0;

  clear(): void {
    this.buffers.clear();
    this.clockReady = false;
    this.estHostTime = 0;
  }

  resetEntity(id: number): void {
    this.buffers.delete(id);
  }

  /** Called on every incoming authoritative host snapshot (`snap.t` in seconds). */
  pushSnapshot(
    hostTime: number,
    players: readonly { id: number; x: number; y: number; vx: number; vy: number; aim: number; alive: boolean }[],
    excludeId: number,
  ): void {
    if (!this.clockReady || Math.abs(hostTime - this.estHostTime) > 0.35) {
      this.estHostTime = hostTime;
      this.clockReady = true;
    } else {
      // Gently steer local host-clock estimate toward arriving snapshot timestamp
      this.estHostTime += (hostTime - this.estHostTime) * 0.25;
    }

    for (const ps of players) {
      if (ps.id === excludeId) continue;
      let buf = this.buffers.get(ps.id);
      if (!buf) {
        buf = [];
        this.buffers.set(ps.id, buf);
      }
      const last = buf[buf.length - 1];
      if (last && hostTime <= last.t) continue; // Ignore out-of-order / duplicate volatile snapshot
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
    return Math.max(0, this.estHostTime - ENTITY_INTERP_DELAY_SEC);
  }

  /** Samples smoothed `(x, y, aim)` for a remote entity at `renderTime = estHostTime - ENTITY_INTERP_DELAY_SEC`. */
  sample(id: number): { x: number; y: number; aim: number } | null {
    const buf = this.buffers.get(id);
    if (!buf || buf.length === 0) return null;
    if (buf.length === 1) {
      const s = buf[0];
      return { x: s.x, y: s.y, aim: s.aim };
    }

    const renderT = this.estHostTime - ENTITY_INTERP_DELAY_SEC;

    // 1. Before oldest sample -> hold oldest
    if (renderT <= buf[0].t) {
      return { x: buf[0].x, y: buf[0].y, aim: buf[0].aim };
    }

    // 2. Bracketed between two samples [s0, s1] -> exact linear pos + shortest-angle aim interpolation
    for (let i = 0; i < buf.length - 1; i++) {
      const s0 = buf[i];
      const s1 = buf[i + 1];
      if (renderT >= s0.t && renderT <= s1.t) {
        if (!s0.alive || !s1.alive || Math.hypot(s1.x - s0.x, s1.y - s0.y) > TELEPORT_SNAP_PX) {
          return { x: s1.x, y: s1.y, aim: s1.aim };
        }
        const span = s1.t - s0.t;
        const alpha = span > 1e-5 ? clamp((renderT - s0.t) / span, 0, 1) : 1;
        return {
          x: s0.x + (s1.x - s0.x) * alpha,
          y: s0.y + (s1.y - s0.y) * alpha,
          aim: lerpAngle(s0.aim, s1.aim, alpha),
        };
      }
    }

    // 3. Packet arrived slightly late -> gentle clamped velocity extrapolation up to ENTITY_MAX_EXTRAP_SEC (75 ms)
    const newest = buf[buf.length - 1];
    if (!newest.alive) return { x: newest.x, y: newest.y, aim: newest.aim };
    const over = clamp(renderT - newest.t, 0, ENTITY_MAX_EXTRAP_SEC);
    return {
      x: newest.x + newest.vx * over * 0.85,
      y: newest.y + newest.vy * over * 0.65,
      aim: newest.aim,
    };
  }
}
