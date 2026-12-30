/**
 * Self-adapting FPS & Performance Shield Governor + lightweight DEV frame-time profiler.
 *
 * Strictly adjusts visual polish budgets ONLY (internal render scale, particle/casing caps,
 * glow/ambient density, cloth update cadence). Never alters gameplay physics, hitboxes,
 * weapon stats, aiming accuracy, or network synchronization.
 */

export type PerfMode = 'auto' | 'high' | 'performance';
export type PerfTier = 'ultra' | 'high' | 'balanced' | 'low';

export interface PerfBudget {
  readonly tier: PerfTier;
  readonly label: string;
  /** Internal canvas backing-store scale multiplier (CSS size & mouse coords stay identical). */
  readonly renderScale: number;
  /** Maximum live particles retained simultaneously. */
  readonly particleCap: number;
  /** Spawn multiplier (0..1) for non-essential burst particles (sparks, shells, smoke puffs). */
  readonly particleRate: number;
  /** Enable dynamic radial glow sprites & ambient dust motes. */
  readonly enableGlow: boolean;
  /** Ambient lava embers & floating dust spawn multiplier (0..1). */
  readonly ambientRate: number;
  /** BackGear Verlet cloth simulation step divider (1 = every frame, 2 = alternate frames). */
  readonly clothStepEvery: number;
  /** Maximum Verlet cloth nodes simulated per cape/scarf (4..6). */
  readonly maxClothNodes: number;
  /** Maximum simultaneous active ragdolls retained. */
  readonly maxRagdolls: number;
  /** Constraint solver iterations per ragdoll tick (4..6). */
  readonly ragdollIters: number;
}

export const PERF_TIERS: readonly PerfTier[] = ['ultra', 'high', 'balanced', 'low'] as const;

export const PERF_BUDGETS: Record<PerfTier, PerfBudget> = {
  ultra: {
    tier: 'ultra',
    label: 'ULTRA',
    renderScale: 1.0,
    particleCap: 240,
    particleRate: 1.0,
    enableGlow: true,
    ambientRate: 1.0,
    clothStepEvery: 1,
    maxClothNodes: 6,
    maxRagdolls: 12,
    ragdollIters: 6,
  },
  high: {
    tier: 'high',
    label: 'HIGH',
    renderScale: 1.0,
    particleCap: 190,
    particleRate: 0.85,
    enableGlow: true,
    ambientRate: 0.75,
    clothStepEvery: 1,
    maxClothNodes: 6,
    maxRagdolls: 10,
    ragdollIters: 6,
  },
  balanced: {
    tier: 'balanced',
    label: 'BALANCED',
    renderScale: 1.0,
    particleCap: 140,
    particleRate: 0.65,
    enableGlow: true,
    ambientRate: 0.4,
    clothStepEvery: 1,
    maxClothNodes: 5,
    maxRagdolls: 8,
    ragdollIters: 4,
  },
  // LOW is strictly opt-in via the Settings "Performance" preset (never auto-engaged in Auto mode)
  low: {
    tier: 'low',
    label: 'LOW',
    renderScale: 1.0,
    particleCap: 85,
    particleRate: 0.45,
    enableGlow: false,
    ambientRate: 0.0,
    clothStepEvery: 1,
    maxClothNodes: 4,
    maxRagdolls: 6,
    ragdollIters: 4,
  },
};

export const PERF_THRESHOLDS = {
  /** Sustained actual JS+Canvas work time (ms) required to step down (never driven by V-Sync frame interval!). */
  stepDownWorkMs: 16.0,
  /** Seconds of sustained over-budget work required before stepping down. */
  stepDownDwellSec: 2.0,
  /** Sustained actual JS+Canvas work time (ms) required to step back up cleanly to full ULTRA. */
  stepUpWorkMs: 10.5,
  /** Seconds of sustained headroom required before stepping back up. */
  stepUpDwellSec: 3.0,
  /** Cooldown between automatic tier transitions to prevent flicker. */
  transitionCooldownSec: 3.0,
  /** Auto mode never drops below BALANCED (index 2), preserving crisp resolution, glow, and 60Hz cloth. */
  maxAutoTierIdx: 2,
} as const;

export interface DevProfileTimings {
  update: number;
  ai: number;
  map: number;
  entities: number;
  particles: number;
  hud: number;
  total: number;
  frameMs: number;
}

export function parsePerfMode(v: unknown): PerfMode {
  if (v === 'auto' || v === 'high' || v === 'performance') return v;
  return 'auto';
}

/**
 * Zero-allocation rolling EMA performance governor & DEV-only phase profiler.
 */
export class PerfGovernor {
  private mode: PerfMode = 'auto';
  private tierIdx = 0; // 0=ultra, 1=high, 2=balanced, 3=low

  // Rolling EMAs (milliseconds)
  frameMsEma = 16.0;
  workMsEma = 5.0;

  // Hysteresis dwell timers (seconds)
  private overBudgetSec = 0;
  private headroomSec = 0;
  private cooldownSec = 0;

  /** Frame counter used for alternate-frame cloth stepping on BALANCED / LOW tiers. */
  frameCounter = 0;

  /** DEV-only phase timing EMAs (zero allocations; untouched in production). */
  readonly devEnabled: boolean = Boolean(import.meta.env.DEV);
  readonly timings: DevProfileTimings = {
    update: 0,
    ai: 0,
    map: 0,
    entities: 0,
    particles: 0,
    hud: 0,
    total: 0,
    frameMs: 16.6,
  };

  // Accumulators for the current frame (reused scalars, zero GC)
  private curUpdate = 0;
  private curAi = 0;
  private curMap = 0;
  private curEntities = 0;
  private curParticles = 0;
  private curHud = 0;
  private devPanelEl: HTMLDivElement | null = null;
  private devPrintAcc = 0;
  private lastDevText = '';

  constructor(mode: PerfMode = 'auto') {
    this.setMode(mode);
  }

  get currentMode(): PerfMode {
    return this.mode;
  }

  get tier(): PerfTier {
    return PERF_TIERS[this.tierIdx];
  }

  get budget(): PerfBudget {
    return PERF_BUDGETS[PERF_TIERS[this.tierIdx]];
  }

  /** Switches user preference (`auto` | `high` | `performance`). Returns true if active tier changed. */
  setMode(mode: PerfMode): boolean {
    this.mode = mode;
    const prev = this.tierIdx;
    if (mode === 'high') {
      this.tierIdx = 0;
    } else if (mode === 'performance') {
      this.tierIdx = 3;
    } else {
      // Auto starts optimistic at ULTRA and adapts smoothly
      this.tierIdx = 0;
      this.overBudgetSec = 0;
      this.headroomSec = 0;
      this.cooldownSec = 1.5;
    }
    return this.tierIdx !== prev;
  }

  /** Begins a frame's DEV timing accumulators (no-op in production). */
  beginFrame(): void {
    this.frameCounter++;
    if (!this.devEnabled) return;
    this.curUpdate = 0;
    this.curAi = 0;
    this.curMap = 0;
    this.curEntities = 0;
    this.curParticles = 0;
    this.curHud = 0;
  }

  addUpdateMs(ms: number): void {
    if (this.devEnabled) this.curUpdate += ms;
  }
  addAiMs(ms: number): void {
    if (this.devEnabled) this.curAi += ms;
  }
  addMapMs(ms: number): void {
    if (this.devEnabled) this.curMap += ms;
  }
  addEntitiesMs(ms: number): void {
    if (this.devEnabled) this.curEntities += ms;
  }
  addParticlesMs(ms: number): void {
    if (this.devEnabled) this.curParticles += ms;
  }
  addHudMs(ms: number): void {
    if (this.devEnabled) this.curHud += ms;
  }

  /**
   * Records frame interval & work duration and evaluates tier hysteresis.
   * Returns `true` if the active quality tier changed (caller should refresh render scale & particle budgets).
   */
  endFrame(frameIntervalMs: number, workMs: number, isActiveMatch: boolean): boolean {
    // Ignore giant tab-switch gaps (>100ms) so backgrounding never falsely trips LOW tier
    const clampedFrame = frameIntervalMs > 100 ? 16.6 : frameIntervalMs;
    const clampedWork = workMs > 100 ? 16.6 : workMs;

    this.frameMsEma += (clampedFrame - this.frameMsEma) * 0.08;
    this.workMsEma += (clampedWork - this.workMsEma) * 0.12;

    if (this.devEnabled) {
      const a = 0.12;
      const tm = this.timings;
      tm.update += (this.curUpdate - tm.update) * a;
      tm.ai += (this.curAi - tm.ai) * a;
      tm.map += (this.curMap - tm.map) * a;
      tm.entities += (this.curEntities - tm.entities) * a;
      tm.particles += (this.curParticles - tm.particles) * a;
      tm.hud += (this.curHud - tm.hud) * a;
      tm.total += (clampedWork - tm.total) * a;
      tm.frameMs = this.frameMsEma;
    }

    // Only auto-adjust tiers during active gameplay (never while lobby throttles attract rendering to 30Hz)
    if (this.mode !== 'auto' || !isActiveMatch) {
      this.overBudgetSec = 0;
      this.headroomSec = 0;
      return false;
    }

    const dtSec = clampedFrame * 0.001;
    if (this.cooldownSec > 0) {
      this.cooldownSec = Math.max(0, this.cooldownSec - dtSec);
      return false;
    }

    // Drive Auto tier strictly from actual CPU/Canvas work time (`workMsEma`),
    // NEVER V-Sync frame interval (`frameMsEma`), so 60 Hz displays never get trapped in low tiers!
    const overBudget = this.workMsEma > PERF_THRESHOLDS.stepDownWorkMs;
    const hasHeadroom = this.workMsEma < PERF_THRESHOLDS.stepUpWorkMs;

    if (overBudget) {
      this.overBudgetSec += dtSec;
      this.headroomSec = 0;
      if (this.overBudgetSec >= PERF_THRESHOLDS.stepDownDwellSec && this.tierIdx < PERF_THRESHOLDS.maxAutoTierIdx) {
        this.tierIdx++;
        this.overBudgetSec = 0;
        this.headroomSec = 0;
        this.cooldownSec = PERF_THRESHOLDS.transitionCooldownSec;
        return true;
      }
    } else if (hasHeadroom) {
      this.headroomSec += dtSec;
      this.overBudgetSec = Math.max(0, this.overBudgetSec - dtSec * 2);
      if (this.headroomSec >= PERF_THRESHOLDS.stepUpDwellSec && this.tierIdx > 0) {
        this.tierIdx--;
        this.overBudgetSec = 0;
        this.headroomSec = 0;
        this.cooldownSec = PERF_THRESHOLDS.transitionCooldownSec;
        return true;
      }
    } else {
      this.overBudgetSec = Math.max(0, this.overBudgetSec - dtSec);
      this.headroomSec = Math.max(0, this.headroomSec - dtSec * 0.5);
    }

    return false;
  }

  /** Attaches the unobtrusive DEV-only frame breakdown pill to the overlay (strictly no-op in prod). */
  mountDevOverlay(overlay: HTMLElement): void {
    if (!this.devEnabled || this.devPanelEl) return;
    const el = document.createElement('div');
    el.className = 'dev-perf-pill';
    overlay.appendChild(el);
    this.devPanelEl = el;
  }

  /** Updates the DEV-only timing readout at ~4 Hz with strict dirty-checking (strictly no-op in prod). */
  updateDevOverlay(dtSec: number, show: boolean, particleCount: number, projCount: number): void {
    if (!this.devEnabled || !this.devPanelEl) return;
    if (!show) {
      if (this.lastDevText !== '') {
        this.lastDevText = '';
        this.devPanelEl.style.display = 'none';
      }
      return;
    }
    this.devPrintAcc += dtSec;
    if (this.devPrintAcc < 0.25) return;
    this.devPrintAcc = 0;

    const tm = this.timings;
    const b = this.budget;
    const txt =
      `${b.label} ${Math.round(b.renderScale * 100)}% | ` +
      `work ${tm.total.toFixed(1)}ms (dt ${tm.frameMs.toFixed(1)}ms)\n` +
      `upd ${tm.update.toFixed(1)} ai ${tm.ai.toFixed(1)} map ${tm.map.toFixed(1)} ` +
      `ent ${tm.entities.toFixed(1)} fx ${tm.particles.toFixed(1)} hud ${tm.hud.toFixed(1)} | ` +
      `p:${particleCount} b:${projCount}`;
    if (txt !== this.lastDevText) {
      this.lastDevText = txt;
      this.devPanelEl.style.display = 'block';
      this.devPanelEl.textContent = txt;
    }
  }

  destroy(): void {
    this.devPanelEl?.remove();
    this.devPanelEl = null;
  }
}
