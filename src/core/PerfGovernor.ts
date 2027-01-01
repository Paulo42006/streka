/**
 * User-controlled Graphics Settings config applier + lightweight DEV frame-time profiler.
 *
 * ZERO hidden automatic downgrades: every setting (Resolution Scale, Particles, Glow,
 * Cloth Physics, Decals, Ragdoll Limit, Camera Shake) is explicitly controlled by the user.
 * Never alters gameplay physics, hitboxes, weapon stats, aiming accuracy, or network sync.
 */

export type GraphicsPreset = 'low' | 'balanced' | 'hd' | 'ultra' | 'custom';
export type ResolutionScaleSetting = '75' | '100' | '125' | 'native';
export type ParticlesSetting = 'low' | 'medium' | 'high' | 'max';
export type ClothSetting = 'simple' | 'standard' | 'full';
export type DecalsSetting = 'off' | 'low' | 'full';
export type RagdollLimitSetting = 0 | 4 | 8 | 12;

/** Legacy type kept only for clean storage migration. */
export type PerfMode = 'auto' | 'high' | 'performance';

export interface GraphicsSettings {
  preset: GraphicsPreset;
  resolution: ResolutionScaleSetting;
  particles: ParticlesSetting;
  glow: boolean;
  cloth: ClothSetting;
  decals: DecalsSetting;
  ragdollLimit: RagdollLimitSetting;
  cameraShake: boolean;
}

export interface PerfBudget {
  readonly label: string;
  readonly resolution: ResolutionScaleSetting;
  /** Maximum live particles retained simultaneously. */
  readonly particleCap: number;
  /** Spawn multiplier (0..1) for burst particles (sparks, shells, smoke puffs). */
  readonly particleRate: number;
  /** Enable dynamic radial glow sprites & muzzle bloom. */
  readonly enableGlow: boolean;
  /** Ambient lava embers & floating dust spawn multiplier (0..1). */
  readonly ambientRate: number;
  /** BackGear Verlet cloth simulation step divider (always 1 = smooth 60 Hz). */
  readonly clothStepEvery: number;
  /** Maximum Verlet cloth nodes simulated per cape/scarf (3 / 4 / 6). */
  readonly maxClothNodes: number;
  /** Maximum persistent blood splatters retained in ring buffer (0 = off). */
  readonly maxBloodDecals: number;
  /** Maximum persistent explosion scorch decals retained (0 = off). */
  readonly maxScorchDecals: number;
  /** Maximum simultaneous active ragdolls retained (0 = off). */
  readonly maxRagdolls: number;
  /** Constraint solver iterations per ragdoll tick (4..6). */
  readonly ragdollIters: number;
}

export const GRAPHICS_PRESETS: Record<Exclude<GraphicsPreset, 'custom'>, Omit<GraphicsSettings, 'cameraShake'>> = {
  low: {
    preset: 'low',
    resolution: '75',
    particles: 'low',
    glow: false,
    cloth: 'simple',
    decals: 'low',
    ragdollLimit: 4,
  },
  balanced: {
    preset: 'balanced',
    resolution: '100',
    particles: 'medium',
    glow: true,
    cloth: 'standard',
    decals: 'low',
    ragdollLimit: 8,
  },
  hd: {
    preset: 'hd',
    resolution: '125',
    particles: 'high',
    glow: true,
    cloth: 'full',
    decals: 'full',
    ragdollLimit: 8,
  },
  ultra: {
    preset: 'ultra',
    resolution: 'native',
    particles: 'max',
    glow: true,
    cloth: 'full',
    decals: 'full',
    ragdollLimit: 12,
  },
};

export function createPresetGraphics(
  preset: Exclude<GraphicsPreset, 'custom'>,
  cameraShake = true,
): GraphicsSettings {
  return { ...GRAPHICS_PRESETS[preset], cameraShake };
}

export function defaultGraphicsSettings(): GraphicsSettings {
  return createPresetGraphics('balanced', true);
}

/** Detects whether a settings object matches one of the 4 named presets; otherwise returns 'custom'. */
export function detectGraphicsPreset(g: GraphicsSettings): GraphicsPreset {
  const keys: Exclude<GraphicsPreset, 'custom'>[] = ['low', 'balanced', 'hd', 'ultra'];
  for (const k of keys) {
    const p = GRAPHICS_PRESETS[k];
    if (
      g.resolution === p.resolution &&
      g.particles === p.particles &&
      g.glow === p.glow &&
      g.cloth === p.cloth &&
      g.decals === p.decals &&
      g.ragdollLimit === p.ragdollLimit
    ) {
      return k;
    }
  }
  return 'custom';
}

export function parseGraphicsSettings(
  raw: unknown,
  legacyPerfMode?: unknown,
  legacyCameraShake?: unknown,
): GraphicsSettings {
  const fallbackShake = typeof legacyCameraShake === 'boolean' ? legacyCameraShake : true;
  if (!raw || typeof raw !== 'object') {
    if (legacyPerfMode === 'performance') return createPresetGraphics('low', fallbackShake);
    if (legacyPerfMode === 'high') return createPresetGraphics('hd', fallbackShake);
    return createPresetGraphics('balanced', fallbackShake);
  }
  const r = raw as Record<string, unknown>;
  const resolution: ResolutionScaleSetting =
    r.resolution === '75' || r.resolution === '100' || r.resolution === '125' || r.resolution === 'native'
      ? r.resolution
      : '100';
  const particles: ParticlesSetting =
    r.particles === 'low' || r.particles === 'medium' || r.particles === 'high' || r.particles === 'max'
      ? r.particles
      : 'medium';
  const glow = typeof r.glow === 'boolean' ? r.glow : true;
  const cloth: ClothSetting =
    r.cloth === 'simple' || r.cloth === 'standard' || r.cloth === 'full' ? r.cloth : 'standard';
  const decals: DecalsSetting =
    r.decals === 'off' || r.decals === 'low' || r.decals === 'full' ? r.decals : 'low';
  const ragdollLimit: RagdollLimitSetting =
    r.ragdollLimit === 0 || r.ragdollLimit === 4 || r.ragdollLimit === 8 || r.ragdollLimit === 12
      ? r.ragdollLimit
      : 8;
  const cameraShake = typeof r.cameraShake === 'boolean' ? r.cameraShake : fallbackShake;
  const out: GraphicsSettings = {
    preset: 'custom',
    resolution,
    particles,
    glow,
    cloth,
    decals,
    ragdollLimit,
    cameraShake,
  };
  out.preset = detectGraphicsPreset(out);
  return out;
}

/**
 * Computes the exact canvas backing-store DPR multiplier for the user's Resolution Scale choice.
 * - '75':     0.75× CSS pixels (lowest GPU fill-rate for max FPS)
 * - '100':    1.0× CSS pixels (crisp 1:1, avoids 2.25×–4× Windows HiDPI fill-rate drops)
 * - '125':    up to 1.5× native HiDPI (at least 1.25× on standard 1.0 DPR displays)
 * - 'native': full native DPR up to 2.0×
 */
export function resolveEffectiveDpr(res: ResolutionScaleSetting, deviceDpr: number): number {
  const dpr = Number.isFinite(deviceDpr) && deviceDpr > 0 ? deviceDpr : 1;
  switch (res) {
    case '75':
      return 0.75;
    case '100':
      return 1.0;
    case '125':
      return dpr > 1.25 ? Math.min(dpr, 1.5) : 1.25;
    case 'native':
      return Math.min(dpr, 2.0);
  }
}

export function buildPerfBudget(g: GraphicsSettings): PerfBudget {
  const partMap: Record<ParticlesSetting, { cap: number; rate: number; ambient: number }> = {
    low: { cap: 75, rate: 0.4, ambient: 0.0 },
    medium: { cap: 140, rate: 0.7, ambient: 0.35 },
    high: { cap: 200, rate: 0.9, ambient: 0.75 },
    max: { cap: 260, rate: 1.0, ambient: 1.0 },
  };
  const clothNodesMap: Record<ClothSetting, number> = {
    simple: 3,
    standard: 4,
    full: 6,
  };
  const decalMap: Record<DecalsSetting, { blood: number; scorch: number }> = {
    off: { blood: 0, scorch: 0 },
    low: { blood: 18, scorch: 6 },
    full: { blood: 42, scorch: 14 },
  };
  const pm = partMap[g.particles];
  const dm = decalMap[g.decals];
  const labelMap: Record<GraphicsPreset, string> = {
    low: 'LOW',
    balanced: 'BALANCED',
    hd: 'HD',
    ultra: 'ULTRA',
    custom: 'CUSTOM',
  };
  return {
    label: labelMap[g.preset],
    resolution: g.resolution,
    particleCap: pm.cap,
    particleRate: pm.rate,
    enableGlow: g.glow,
    ambientRate: g.glow ? pm.ambient : 0,
    clothStepEvery: 1,
    maxClothNodes: clothNodesMap[g.cloth],
    maxBloodDecals: dm.blood,
    maxScorchDecals: dm.scorch,
    maxRagdolls: g.ragdollLimit,
    ragdollIters: g.ragdollLimit <= 4 ? 4 : 6,
  };
}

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

/**
 * Pure user-config graphics applier + zero-allocation frame timing tracker & DEV phase profiler.
 * Never performs hidden automatic quality downgrades.
 */
export class PerfGovernor {
  private settings: GraphicsSettings;
  private _budget: PerfBudget;

  // Rolling EMAs (milliseconds) for FPS/workMs readout & DEV profiler
  frameMsEma = 16.6;
  workMsEma = 3.0;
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

  private curUpdate = 0;
  private curAi = 0;
  private curMap = 0;
  private curEntities = 0;
  private curParticles = 0;
  private curHud = 0;
  private devPanelEl: HTMLDivElement | null = null;
  private devPrintAcc = 0;
  private lastDevText = '';

  constructor(settings: GraphicsSettings = defaultGraphicsSettings()) {
    this.settings = { ...settings };
    this._budget = buildPerfBudget(this.settings);
  }

  get currentSettings(): GraphicsSettings {
    return this.settings;
  }

  get budget(): PerfBudget {
    return this._budget;
  }

  /** Applies user-chosen GraphicsSettings immediately. Returns true if canvas resolution changed. */
  setGraphics(settings: GraphicsSettings): boolean {
    const resChanged = this.settings.resolution !== settings.resolution;
    this.settings = { ...settings, preset: detectGraphicsPreset(settings) };
    this._budget = buildPerfBudget(this.settings);
    return resChanged;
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

  /** Records frame interval & actual JS+Canvas work duration (never auto-downgrades quality). */
  endFrame(frameIntervalMs: number, workMs: number): void {
    const clampedFrame = frameIntervalMs > 100 ? 16.6 : frameIntervalMs;
    const clampedWork = workMs > 100 ? 16.6 : workMs;

    this.frameMsEma += (clampedFrame - this.frameMsEma) * 0.1;
    this.workMsEma += (clampedWork - this.workMsEma) * 0.14;

    if (this.devEnabled) {
      const a = 0.14;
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
  updateDevOverlay(
    dtSec: number,
    show: boolean,
    particleCount: number,
    projCount: number,
    canvasW: number,
    canvasH: number,
    netInfo = '',
  ): void {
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
    const netLine = netInfo ? `\n${netInfo}` : '';
    const txt =
      `${b.label} (${canvasW}×${canvasH}) | ` +
      `work ${tm.total.toFixed(1)}ms (dt ${tm.frameMs.toFixed(1)}ms)\n` +
      `upd ${tm.update.toFixed(1)} ai ${tm.ai.toFixed(1)} map ${tm.map.toFixed(1)} ` +
      `ent ${tm.entities.toFixed(1)} fx ${tm.particles.toFixed(1)} hud ${tm.hud.toFixed(1)} | ` +
      `p:${particleCount} b:${projCount}${netLine}`;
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
