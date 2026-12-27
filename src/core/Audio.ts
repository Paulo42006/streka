import type { WeaponId } from './types';

/** Tiny procedural WebAudio synth – no asset files needed. */
export class AudioSys {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private noise: AudioBuffer | null = null;
  private lastExplosionAt = -10;
  private lastSirenAt = -10;
  muted = false;
  volume = 0.5;

  unlock(): void {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') void this.ctx.resume();
      return;
    }
    try {
      this.ctx = new AudioContext();
      this.master = this.ctx.createGain();
      this.master.gain.value = this.volume;
      this.master.connect(this.ctx.destination);
      const len = this.ctx.sampleRate;
      this.noise = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
      const d = this.noise.getChannelData(0);
      for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    } catch {
      this.ctx = null;
    }
  }

  private out(vol: number, pan: number): GainNode | null {
    if (!this.ctx || !this.master || this.muted || vol <= 0.01) return null;
    const g = this.ctx.createGain();
    g.gain.value = vol;
    const p = this.ctx.createStereoPanner();
    p.pan.value = Math.max(-1, Math.min(1, pan));
    g.connect(p);
    p.connect(this.master);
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
      case 'ar':
        this.burst(d, 0.14, 1400, 0.8, 'lowpass', 0.7);
        this.tone(d, 150, 60, 0.1, 0.5);
        break;
      case 'smg':
      case 'mpistol':
        this.burst(d, 0.09, 2000, 0.9, 'lowpass', 0.55);
        this.tone(d, 220, 90, 0.06, 0.35);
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

  reload(): void {
    const d = this.out(0.35, 0);
    if (!d) return;
    this.burst(d, 0.04, 2500, 4, 'bandpass', 0.6);
    this.burst(d, 0.05, 1700, 4, 'bandpass', 0.6, 0.18);
  }

  dry(): void {
    const d = this.out(0.3, 0);
    if (!d) return;
    this.burst(d, 0.03, 3200, 5, 'bandpass', 0.6);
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
}
