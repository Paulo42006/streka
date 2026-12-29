import type { WeaponId } from './types';

/** Base gain for all non-announcer game audio (~+5.4 dB / 1.86x over legacy 0.50 default). */
export const SFX_BASE_GAIN = 0.93;
export const DEFAULT_MASTER_VOLUME = 1;
export const DEFAULT_SFX_VOLUME = 1;

/** Tiny procedural WebAudio synth – no asset files needed. */
export class AudioSys {
  private ctx: AudioContext | null = null;
  private sfxBus: GainNode | null = null;
  private limiter: DynamicsCompressorNode | null = null;
  private noise: AudioBuffer | null = null;
  private lastExplosionAt = -10;
  private lastSirenAt = -10;
  muted = false;
  masterVolume = DEFAULT_MASTER_VOLUME;
  sfxVolume = DEFAULT_SFX_VOLUME;

  private get effectiveSfxGain(): number {
    if (this.muted) return 0;
    return Math.max(0, Math.min(1.5, SFX_BASE_GAIN * this.masterVolume * this.sfxVolume));
  }

  private applyBusGain(): void {
    if (!this.ctx || !this.sfxBus) return;
    const now = this.ctx.currentTime;
    this.sfxBus.gain.cancelScheduledValues(now);
    this.sfxBus.gain.setTargetAtTime(this.effectiveSfxGain, now, 0.012);
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    this.applyBusGain();
  }

  setVolumes(masterVolume: number, sfxVolume: number): void {
    this.masterVolume = Math.max(0, Math.min(1, masterVolume));
    this.sfxVolume = Math.max(0, Math.min(1, sfxVolume));
    this.applyBusGain();
  }

  unlock(): void {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') void this.ctx.resume();
      this.applyBusGain();
      return;
    }
    try {
      this.ctx = new AudioContext();
      this.sfxBus = this.ctx.createGain();
      this.sfxBus.gain.value = this.effectiveSfxGain;
      // Soft peak limiter prevents clipping when boosted gunshots & explosions overlap
      this.limiter = this.ctx.createDynamicsCompressor();
      this.limiter.threshold.value = -8;
      this.limiter.knee.value = 12;
      this.limiter.ratio.value = 10;
      this.limiter.attack.value = 0.003;
      this.limiter.release.value = 0.14;
      this.sfxBus.connect(this.limiter);
      this.limiter.connect(this.ctx.destination);
      const len = this.ctx.sampleRate;
      this.noise = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
      const d = this.noise.getChannelData(0);
      for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    } catch {
      this.ctx = null;
      this.sfxBus = null;
      this.limiter = null;
    }
  }

  private out(vol: number, pan: number): GainNode | null {
    if (!this.ctx || !this.sfxBus || this.muted || this.effectiveSfxGain <= 0.001 || vol <= 0.01) return null;
    const g = this.ctx.createGain();
    g.gain.value = vol;
    const p = this.ctx.createStereoPanner();
    p.pan.value = Math.max(-1, Math.min(1, pan));
    g.connect(p);
    p.connect(this.sfxBus);
    return g;
  }

  private burst(dest: AudioNode, dur: number, freq: number, q: number, type: BiquadFilterType, vol: number, delay = 0): void {
    const c = this.ctx!;
    const src = c.createBufferSource();
    src.buffer = this.noise;
    src.playbackRate.value = 0.7 + Math.random() * 0.6;
    const f = c.createBiquadFilter();
    f.type = type;
    f.frequency.value = freq;
    f.Q.value = q;
    const g = c.createGain();
    const t = c.currentTime + delay;
    g.gain.setValueAtTime(vol, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    src.connect(f);
    f.connect(g);
    g.connect(dest);
    src.start(t, Math.random() * 0.5, dur + 0.05);
  }

  private tone(dest: AudioNode, f0: number, f1: number, dur: number, vol: number, type: OscillatorType = 'sine', delay = 0): void {
    const c = this.ctx!;
    const o = c.createOscillator();
    o.type = type;
    const t = c.currentTime + delay;
    o.frequency.setValueAtTime(f0, t);
    o.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t + dur);
    const g = c.createGain();
    g.gain.setValueAtTime(vol, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    o.connect(g);
    g.connect(dest);
    o.start(t);
    o.stop(t + dur + 0.02);
  }

  shot(weapon: WeaponId, vol: number, pan: number): void {
    const d = this.out(vol, pan);
    if (!d) return;
    switch (weapon) {
      case 'sniper':
        this.burst(d, 0.45, 900, 0.6, 'lowpass', 1.0);
        this.tone(d, 160, 40, 0.35, 0.9);
        this.burst(d, 0.08, 3000, 1, 'highpass', 0.5);
        this.burst(d, 0.06, 1800, 3, 'bandpass', 0.3, 0.35); // bolt
        break;
      case 'shotgun':
        this.burst(d, 0.35, 700, 0.5, 'lowpass', 1.0);
        this.tone(d, 120, 35, 0.28, 0.9);
        this.burst(d, 0.08, 1500, 2, 'bandpass', 0.35, 0.3); // pump
        break;
      case 'revolver':
        this.burst(d, 0.28, 1100, 0.7, 'lowpass', 0.9);
        this.tone(d, 200, 50, 0.2, 0.7);
        break;
      case 'deagle':
        // Booming .50-cal hand cannon: deep punch + sharp metallic slide snap
        this.burst(d, 0.3, 1250, 0.65, 'lowpass', 0.96);
        this.tone(d, 185, 44, 0.24, 0.85);
        this.burst(d, 0.055, 3100, 1.5, 'highpass', 0.48);
        break;
      case 'lpistol':
        // Crisp suppressed tactical pistol pop
        this.burst(d, 0.075, 2400, 1.4, 'bandpass', 0.42);
        this.tone(d, 310, 115, 0.055, 0.28, 'triangle');
        break;
      case 'dmr':
        this.burst(d, 0.26, 1250, 0.75, 'lowpass', 0.85);
        this.tone(d, 185, 48, 0.2, 0.72);
        this.burst(d, 0.05, 2800, 1.4, 'highpass', 0.35);
        break;
      case 'lmg':
        this.burst(d, 0.17, 1100, 0.65, 'lowpass', 0.82);
        this.tone(d, 135, 48, 0.13, 0.64);
        break;
      case 'ar':
        this.burst(d, 0.14, 1400, 0.8, 'lowpass', 0.7);
        this.tone(d, 150, 60, 0.1, 0.5);
        break;
      case 'smg':
      case 'mpistol':
        this.burst(d, 0.09, 2000, 0.9, 'lowpass', 0.55);
        this.tone(d, 220, 90, 0.06, 0.35);
        break;
      case 'gl':
        // Hollow 40mm grenade launcher thump + breech tube resonance
        this.tone(d, 155, 52, 0.22, 0.92, 'sine');
        this.burst(d, 0.16, 680, 1.3, 'bandpass', 0.82);
        this.burst(d, 0.05, 1900, 2.4, 'bandpass', 0.38, 0.02);
        break;
      case 'flamer':
        // Pressurized continuous flame hiss/whoosh pulse (throttled cleanly through limiter)
        this.burst(d, 0.11, 1350, 0.85, 'bandpass', 0.44);
        this.burst(d, 0.09, 3200, 0.7, 'highpass', 0.18);
        this.tone(d, 115, 78, 0.09, 0.16, 'sawtooth');
        break;
      case 'rpg':
        // Heavy rocket ignition boom + propellant swoosh
        this.tone(d, 125, 36, 0.34, 0.95, 'sine');
        this.burst(d, 0.38, 920, 0.65, 'bandpass', 0.92);
        this.burst(d, 0.28, 2200, 1.1, 'highpass', 0.42, 0.04);
        break;
      default:
        this.burst(d, 0.12, 1800, 0.8, 'lowpass', 0.6);
        this.tone(d, 260, 90, 0.08, 0.4);
    }
  }

  hit(head: boolean, vol = 0.6): void {
    const d = this.out(vol, 0);
    if (!d) return;
    if (head) {
      // Crisp rewarding headshot helmet/skull crack + high harmonic chime
      this.tone(d, 2150, 1780, 0.14, 0.42, 'triangle');
      this.tone(d, 3150, 2750, 0.12, 0.28, 'sine', 0.018);
      this.tone(d, 220, 75, 0.09, 0.36, 'sine');
      this.burst(d, 0.045, 2900, 2.2, 'bandpass', 0.38);
    } else {
      this.tone(d, 900, 700, 0.05, 0.3, 'square');
    }
  }

  kill(): void {
    const d = this.out(0.5, 0);
    if (!d) return;
    this.tone(d, 660, 660, 0.09, 0.3, 'triangle');
    this.tone(d, 990, 990, 0.18, 0.3, 'triangle', 0.07);
  }

  impact(vol: number, pan: number): void {
    const d = this.out(vol * 0.25, pan);
    if (!d) return;
    this.burst(d, 0.05, 3500, 2, 'bandpass', 0.5);
  }

  flesh(vol: number, pan: number): void {
    const d = this.out(vol * 0.5, pan);
    if (!d) return;
    this.burst(d, 0.08, 500, 1, 'lowpass', 0.8);
  }

  /**
   * Timed 3-stage weapon reload SFX:
   * 1. Mag release click + slide-out friction (t = 0)
   * 2. Fresh mag lock-in thud (~48% reload duration)
   * 3. Slide rack / bolt chambering clack (~80% reload duration)
   */
  reload(durationSec = 1.4, weapon?: WeaponId): void {
    const d = this.out(0.42, 0);
    if (!d) return;
    const dur = Math.max(0.65, Math.min(2.8, durationSec));
    const heavy = weapon === 'sniper' || weapon === 'shotgun' || weapon === 'lmg' || weapon === 'dmr' || weapon === 'deagle';
    const seatT = dur * 0.46;
    const rackT = Math.max(seatT + 0.14, dur * 0.78);

    // Stage 1: mag release catch + pull-out scrape
    this.burst(d, 0.032, heavy ? 2200 : 2900, 4.5, 'bandpass', 0.68, 0);
    this.tone(d, heavy ? 340 : 480, heavy ? 190 : 280, 0.05, 0.22, 'triangle', 0.015);
    this.burst(d, 0.06, 1500, 2.2, 'bandpass', 0.32, 0.05);

    // Stage 2: fresh magazine seated + latch snap
    this.tone(d, heavy ? 165 : 220, 72, 0.075, 0.5, 'sine', seatT);
    this.burst(d, 0.04, heavy ? 1400 : 1950, 3.6, 'bandpass', 0.62, seatT + 0.015);

    // Stage 3: slide / bolt rack-clack lock-in
    this.burst(d, 0.042, heavy ? 1800 : 2500, 3.5, 'bandpass', 0.7, rackT);
    this.tone(d, heavy ? 520 : 720, heavy ? 240 : 340, 0.045, 0.24, 'square', rackT + 0.01);
    this.burst(d, 0.048, heavy ? 2400 : 3200, 4.2, 'bandpass', 0.78, rackT + 0.085);
  }

  /** Distinct hollow metallic dry-fire hammer click when firing at 0 rounds. */
  dry(): void {
    const d = this.out(0.36, 0);
    if (!d) return;
    this.burst(d, 0.026, 3600, 6.5, 'bandpass', 0.75);
    this.tone(d, 1550, 720, 0.032, 0.34, 'triangle');
  }

  /** Subtle dry metallic follower warning click layered on the last ~25% of a magazine. */
  lowAmmoClick(ammoRatio: number): void {
    const d = this.out(0.28, 0);
    if (!d) return;
    const urgency = 1 - Math.max(0, Math.min(1, ammoRatio));
    const f = 1950 + urgency * 950;
    this.tone(d, f, f * 0.68, 0.034, 0.34 + urgency * 0.16, 'triangle', 0.012);
    this.burst(d, 0.024, 3400 + urgency * 900, 6, 'bandpass', 0.45, 0.014);
  }

  /** Crisp Gun Game tier upgrade fanfare. */
  gunTierUp(): void {
    const d = this.out(0.38, 0);
    if (!d) return;
    this.tone(d, 587, 587, 0.075, 0.32, 'triangle', 0);
    this.tone(d, 880, 880, 0.085, 0.34, 'triangle', 0.065);
    this.tone(d, 1175, 1320, 0.16, 0.36, 'triangle', 0.13);
  }

  /** Gun Game knife-humiliation demotion sting. */
  gunTierDown(): void {
    const d = this.out(0.4, 0);
    if (!d) return;
    this.tone(d, 440, 290, 0.12, 0.36, 'sawtooth', 0);
    this.tone(d, 280, 145, 0.22, 0.38, 'sawtooth', 0.11);
  }

  /** Crisp, subtle tactical countdown tick routed through the SFX bus (`3`, `2`, `1`). */
  countdownTick(num: number): void {
    const d = this.out(0.32, 0);
    if (!d) return;
    const freq = num <= 1 ? 880 : num === 2 ? 780 : 720;
    this.tone(d, freq, freq * 0.96, 0.08, 0.42, 'triangle', 0);
    this.tone(d, freq * 2, freq * 1.9, 0.04, 0.14, 'sine', 0);
  }

  /** Subtle cinematic sub-bass impact sting + whoosh paired with the match-start banner & ElevenLabs announcer. */
  playImpactSting(): void {
    const d = this.out(0.42, 0);
    if (!d || !this.ctx) return;
    // Sub-bass cinematic drop
    this.tone(d, 118, 32, 0.52, 0.9, 'sine', 0);
    this.tone(d, 210, 62, 0.26, 0.4, 'triangle', 0);
    // Metallic impact crack
    this.burst(d, 0.16, 900, 0.9, 'bandpass', 0.58, 0);
    // Rising-to-falling bass whoosh
    const c = this.ctx;
    const src = c.createBufferSource();
    src.buffer = this.noise;
    const f = c.createBiquadFilter();
    f.type = 'bandpass';
    f.Q.value = 1.2;
    const t = c.currentTime;
    f.frequency.setValueAtTime(180, t);
    f.frequency.exponentialRampToValueAtTime(1400, t + 0.14);
    f.frequency.exponentialRampToValueAtTime(220, t + 0.48);
    const g = c.createGain();
    g.gain.setValueAtTime(0.001, t);
    g.gain.linearRampToValueAtTime(0.5, t + 0.12);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.5);
    src.connect(f);
    f.connect(g);
    g.connect(d);
    src.start(t, 0, 0.55);
  }

  whoosh(vol: number, pan: number): void {
    const d = this.out(vol * 0.4, pan);
    if (!d || !this.ctx) return;
    const c = this.ctx;
    const src = c.createBufferSource();
    src.buffer = this.noise;
    const f = c.createBiquadFilter();
    f.type = 'bandpass';
    f.Q.value = 1.5;
    const t = c.currentTime;
    f.frequency.setValueAtTime(400, t);
    f.frequency.exponentialRampToValueAtTime(2500, t + 0.15);
    const g = c.createGain();
    g.gain.setValueAtTime(0.001, t);
    g.gain.linearRampToValueAtTime(0.8, t + 0.06);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.2);
    src.connect(f);
    f.connect(g);
    g.connect(d);
    src.start(t, 0, 0.25);
  }

  thud(vol: number, pan: number): void {
    const d = this.out(vol * 0.5, pan);
    if (!d) return;
    this.tone(d, 120, 50, 0.1, 0.6);
  }

  sizzle(vol: number, pan: number): void {
    const d = this.out(vol, pan);
    if (!d) return;
    this.burst(d, 0.7, 4000, 0.5, 'highpass', 0.5);
    this.tone(d, 90, 40, 0.5, 0.6);
  }

  ui(): void {
    const d = this.out(0.25, 0);
    if (!d) return;
    this.tone(d, 1200, 900, 0.05, 0.3, 'triangle');
  }

  coin(): void {
    const d = this.out(0.3, 0);
    if (!d) return;
    this.tone(d, 1320, 1320, 0.06, 0.3, 'square');
    this.tone(d, 1760, 1760, 0.12, 0.25, 'square', 0.06);
  }

  /** Subtle mechanical ratchet click as a crate roulette tile crosses the center marker. */
  rouletteTick(progress: number): void {
    const d = this.out(0.16, 0);
    if (!d) return;
    const f = 880 + (1 - Math.min(1, progress)) * 520;
    this.tone(d, f, f * 0.74, 0.024, 0.34, 'triangle');
  }

  /** Clean celebratory chord scaled to drop rarity on roulette landing. */
  crateReveal(rarity: 'common' | 'rare' | 'epic' | 'legendary'): void {
    const d = this.out(0.34, 0);
    if (!d) return;
    if (rarity === 'legendary') {
      this.tone(d, 587, 587, 0.09, 0.32, 'triangle', 0);
      this.tone(d, 880, 880, 0.11, 0.32, 'triangle', 0.07);
      this.tone(d, 1175, 1175, 0.14, 0.34, 'triangle', 0.14);
      this.tone(d, 1760, 1760, 0.26, 0.32, 'sine', 0.21);
    } else if (rarity === 'epic') {
      this.tone(d, 523, 523, 0.09, 0.3, 'triangle', 0);
      this.tone(d, 784, 784, 0.12, 0.3, 'triangle', 0.08);
      this.tone(d, 1046, 1046, 0.22, 0.3, 'triangle', 0.16);
    } else if (rarity === 'rare') {
      this.tone(d, 587, 587, 0.08, 0.28, 'triangle', 0);
      this.tone(d, 880, 880, 0.18, 0.28, 'triangle', 0.08);
    } else {
      this.tone(d, 660, 740, 0.12, 0.25, 'triangle', 0);
    }
  }

  woodBreak(vol: number, pan: number): void {
    const d = this.out(vol * 0.65, pan);
    if (!d) return;
    this.burst(d, 0.14, 950, 0.9, 'bandpass', 0.8);
    this.tone(d, 170, 65, 0.12, 0.5, 'triangle');
  }

  /** Crisp metallic/composite supply crate shatter for blue airdrops. */
  metalCrateBreak(vol: number, pan: number): void {
    const d = this.out(vol * 0.72, pan);
    if (!d) return;
    this.burst(d, 0.16, 1750, 1.2, 'bandpass', 0.85);
    this.tone(d, 320, 95, 0.15, 0.52, 'square');
    this.burst(d, 0.08, 3400, 2.1, 'highpass', 0.4, 0.02);
  }

  /** Snappy rubber balloon pop when shooting down an airdrop balloon. */
  balloonPop(vol: number, pan: number): void {
    const d = this.out(vol * 0.85, pan);
    if (!d) return;
    this.burst(d, 0.055, 2900, 1.4, 'bandpass', 0.95);
    this.tone(d, 540, 140, 0.065, 0.68, 'triangle');
  }

  jetpack(vol: number, pan: number): void {
    const d = this.out(vol * 0.22, pan);
    if (!d) return;
    this.burst(d, 0.06, 1200, 0.8, 'bandpass', 0.55);
  }

  explosion(vol: number, pan: number): void {
    const now = this.ctx?.currentTime ?? 0;
    const dt = now - this.lastExplosionAt;
    const polyScale = dt < 0.045 ? 0.36 : dt < 0.12 ? 0.55 : 1;
    const d = this.out(vol * 0.95 * polyScale, pan);
    if (!d) return;
    this.lastExplosionAt = now;
    this.burst(d, 0.45, 420, 0.5, 'lowpass', 1.0);
    this.tone(d, 110, 28, 0.38, 0.95, 'sine');
  }

  smokePop(vol: number, pan: number): void {
    const d = this.out(vol * 0.7, pan);
    if (!d) return;
    this.burst(d, 0.38, 2200, 0.9, 'bandpass', 0.65);
    this.tone(d, 280, 110, 0.12, 0.3, 'triangle');
  }

  nukeReady(): void {
    const d = this.out(0.38, 0);
    if (!d) return;
    this.tone(d, 740, 740, 0.08, 0.32, 'square', 0);
    this.tone(d, 988, 988, 0.08, 0.32, 'square', 0.09);
    this.tone(d, 1480, 1480, 0.18, 0.36, 'triangle', 0.18);
  }

  nukeSiren(): void {
    const now = this.ctx?.currentTime ?? 0;
    if (now - this.lastSirenAt < 1.2) return;
    const d = this.out(0.42, 0);
    if (!d) return;
    this.lastSirenAt = now;
    this.tone(d, 440, 880, 0.42, 0.34, 'sawtooth', 0);
    this.tone(d, 880, 460, 0.42, 0.3, 'sawtooth', 0.43);
    this.tone(d, 460, 920, 0.42, 0.34, 'sawtooth', 0.86);
  }

  flagEvent(action: 'pickup' | 'capture' | 'drop' | 'return'): void {
    const d = this.out(0.34, 0);
    if (!d) return;
    if (action === 'capture') {
      this.tone(d, 523, 523, 0.09, 0.32, 'triangle', 0);
      this.tone(d, 659, 659, 0.09, 0.32, 'triangle', 0.08);
      this.tone(d, 784, 784, 0.12, 0.34, 'triangle', 0.16);
      this.tone(d, 1046, 1046, 0.24, 0.36, 'triangle', 0.25);
    } else if (action === 'pickup') {
      this.tone(d, 660, 880, 0.12, 0.3, 'triangle', 0);
    } else if (action === 'return') {
      this.tone(d, 784, 988, 0.14, 0.28, 'sine', 0);
    } else {
      this.tone(d, 420, 260, 0.14, 0.28, 'triangle', 0);
    }
  }

  /** Metallic tripod clack + electronic arming chirp when deploying a Sentry Turret. */
  turretDeploy(vol: number, pan: number): void {
    const d = this.out(vol * 0.65, pan);
    if (!d) return;
    this.burst(d, 0.06, 1100, 1.0, 'bandpass', 0.65);
    this.tone(d, 190, 95, 0.08, 0.45, 'triangle', 0);
    this.tone(d, 680, 920, 0.07, 0.28, 'square', 0.06);
    this.tone(d, 980, 1280, 0.09, 0.28, 'square', 0.13);
  }

  /** Punchy mechanical burst fire cue for the Automatic Sentry Turret. */
  turretShot(vol: number, pan: number): void {
    const d = this.out(vol * 0.52, pan);
    if (!d) return;
    this.burst(d, 0.045, 2100, 0.9, 'bandpass', 0.85);
    this.tone(d, 310, 115, 0.045, 0.52, 'sawtooth', 0);
  }

  /** Metallic spark-out / destruction crunch when a Sentry Turret expires or is destroyed. */
  turretDestroy(vol: number, pan: number): void {
    const d = this.out(vol * 0.72, pan);
    if (!d) return;
    this.burst(d, 0.24, 720, 0.75, 'bandpass', 0.9);
    this.tone(d, 220, 52, 0.22, 0.68, 'sawtooth', 0);
    this.tone(d, 860, 260, 0.14, 0.28, 'square', 0.04);
  }

  /** Clean, subtle two-note chime for incoming Admin Broadcast banners (respects Master/SFX sliders). */
  broadcastChime(): void {
    const d = this.out(0.24, 0);
    if (!d) return;
    this.tone(d, 659.25, 659.25, 0.11, 0.28, 'triangle', 0);
    this.tone(d, 987.77, 987.77, 0.2, 0.26, 'sine', 0.085);
  }
}
