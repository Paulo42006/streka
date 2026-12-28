import type { GameMode } from '../core/types';

export type AnnouncerClip =
  // Match modes
  | 'tdm'
  | 'dm'
  | 'ctf'
  | 'lms'
  | 'gungame'
  // Multi-kills
  | 'first_blood'
  | 'double_kill'
  | 'triple_kill'
  | 'quad_kill'
  | 'ultra_kill'
  // Kill streaks & special
  | 'killing_spree'
  | 'unstoppable'
  | 'godlike'
  | 'nuke'
  // CTF
  | 'flag_taken'
  | 'flag_dropped'
  | 'flag_returned'
  | 'flag_captured'
  // Match pacing & end
  | 'fight'
  | 'thirty_seconds'
  | 'ten_seconds'
  | 'victory'
  | 'defeat'
  | 'draw';

export const ANNOUNCER_CLIPS: readonly AnnouncerClip[] = [
  'tdm',
  'dm',
  'ctf',
  'lms',
  'gungame',
  'first_blood',
  'double_kill',
  'triple_kill',
  'quad_kill',
  'ultra_kill',
  'killing_spree',
  'unstoppable',
  'godlike',
  'nuke',
  'flag_taken',
  'flag_dropped',
  'flag_returned',
  'flag_captured',
  'fight',
  'thirty_seconds',
  'ten_seconds',
  'victory',
  'defeat',
  'draw',
];

type AnnouncerPriority = 1 | 2 | 3; // 1 = normal, 2 = medium, 3 = high

const CLIP_PRIORITY: Record<AnnouncerClip, AnnouncerPriority> = {
  // High priority: interrupts lower-priority callouts
  victory: 3,
  defeat: 3,
  draw: 3,
  nuke: 3,
  fight: 3,
  ten_seconds: 3,
  thirty_seconds: 3,
  tdm: 3,
  dm: 3,
  ctf: 3,
  lms: 3,
  gungame: 3,
  // Medium priority: queued in order without overlapping
  first_blood: 2,
  double_kill: 2,
  triple_kill: 2,
  quad_kill: 2,
  ultra_kill: 2,
  killing_spree: 2,
  unstoppable: 2,
  godlike: 2,
  // Normal priority: CTF flag updates
  flag_taken: 1,
  flag_dropped: 1,
  flag_returned: 1,
  flag_captured: 1,
};

const MATCH_END_CLIPS = new Set<AnnouncerClip>(['victory', 'defeat', 'draw']);

const MODE_TO_CLIP: Record<GameMode, AnnouncerClip> = {
  tdm: 'tdm',
  ffa: 'dm',
  ctf: 'ctf',
  lms: 'lms',
  gungame: 'gungame',
};

/** Base announcer gain constant (kept unchanged relative to the previous 0.50 reference master). */
export const ANNOUNCER_VOLUME = 0.85;
/** Legacy master reference so default announcer loudness stays identical after boosting SFX. */
const ANNOUNCER_REF_MASTER = 0.5;
export const DEFAULT_ANNOUNCER_LEVEL = 1;
/** Brief breathing gap (ms) between consecutive queued voice callouts. */
const QUEUE_GAP_MS = 160;
const MAX_QUEUE_LEN = 4;

interface QueuedClip {
  clip: AnnouncerClip;
  priority: AnnouncerPriority;
}

/**
 * Dedicated preloaded, priority-queued announcer voice engine for ElevenLabs `.mp3` callouts
 * located in `public/audio/announcer/<name>.mp3`.
 * Zero `SpeechSynthesis` fallback; silently ignores missing files or browser autoplay blocks.
 */
export class Announcer {
  private bank = new Map<AnnouncerClip, HTMLAudioElement>();
  private failed = new Set<AnnouncerClip>();
  private queue: QueuedClip[] = [];
  private activeAudio: HTMLAudioElement | null = null;
  private activePriority: AnnouncerPriority = 1;
  private gapTimer = 0;
  private preloaded = false;

  muted = false;
  masterVolume = 1;
  announcerVolume = DEFAULT_ANNOUNCER_LEVEL;

  private get effectiveVolume(): number {
    if (this.muted) return 0;
    return Math.max(0, Math.min(1, this.masterVolume * this.announcerVolume * ANNOUNCER_VOLUME * ANNOUNCER_REF_MASTER * 1.45));
  }

  setVolumes(masterVolume: number, announcerVolume: number): void {
    this.masterVolume = Math.max(0, Math.min(1, masterVolume));
    this.announcerVolume = Math.max(0, Math.min(1, announcerVolume));
    if (this.activeAudio) {
      try {
        this.activeAudio.volume = this.effectiveVolume;
      } catch {
        /* ignore */
      }
    }
  }

  preview(): void {
    if (this.muted || this.effectiveVolume <= 0.005) return;
    if (!this.preloaded) this.preload();
    this.queue.length = 0;
    this.stopActive();
    this.startClip('fight', 3);
  }

  /** Preloads all 24 announcer `.mp3` files for zero-latency playback during matches. */
  preload(): void {
    if (this.preloaded || typeof window === 'undefined') return;
    this.preloaded = true;
    const base = (import.meta.env.BASE_URL || './').replace(/\/?$/, '/');
    for (const clip of ANNOUNCER_CLIPS) {
      try {
        const el = new Audio(`${base}audio/announcer/${clip}.mp3`);
        el.preload = 'auto';
        el.onerror = () => {
          this.failed.add(clip);
        };
        this.bank.set(clip, el);
      } catch {
        this.failed.add(clip);
      }
    }
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    if (muted) this.reset();
  }

  playMode(mode: GameMode): void {
    this.play(MODE_TO_CLIP[mode] ?? 'tdm');
  }

  play(clip: AnnouncerClip): void {
    if (this.muted) return;
    if (!this.preloaded) this.preload();
    if (this.failed.has(clip)) return;

    const priority = CLIP_PRIORITY[clip] ?? 1;

    // Match-end callouts clear any stale mid-match queue immediately
    if (MATCH_END_CLIPS.has(clip)) {
      this.queue.length = 0;
      this.stopActive();
      this.startClip(clip, priority);
      return;
    }

    // High-priority clips interrupt currently playing lower-priority audio
    if (priority === 3 && this.activeAudio && this.activePriority < 3) {
      this.stopActive();
      this.startClip(clip, priority);
      return;
    }

    // If idle and not in cooldown gap, play immediately
    if (!this.activeAudio && !this.gapTimer) {
      this.startClip(clip, priority);
      return;
    }

    // Avoid duplicate consecutive entries in queue
    if (this.queue.some((q) => q.clip === clip)) return;

    // Insert by descending priority while preserving FIFO order within same priority
    let insertAt = this.queue.length;
    for (let i = 0; i < this.queue.length; i++) {
      if (priority > this.queue[i].priority) {
        insertAt = i;
        break;
      }
    }
    this.queue.splice(insertAt, 0, { clip, priority });
    if (this.queue.length > MAX_QUEUE_LEN) {
      this.queue.length = MAX_QUEUE_LEN;
    }
  }

  reset(): void {
    this.queue.length = 0;
    this.stopActive();
    if (this.gapTimer) {
      clearTimeout(this.gapTimer);
      this.gapTimer = 0;
    }
  }

  private stopActive(): void {
    if (!this.activeAudio) return;
    try {
      this.activeAudio.onended = null;
      this.activeAudio.pause();
      this.activeAudio.currentTime = 0;
    } catch {
      /* ignore */
    }
    this.activeAudio = null;
    this.activePriority = 1;
  }

  private startClip(clip: AnnouncerClip, priority: AnnouncerPriority): void {
    if (this.muted || this.failed.has(clip)) {
      this.scheduleNext();
      return;
    }
    const el = this.bank.get(clip);
    if (!el) {
      this.scheduleNext();
      return;
    }

    try {
      el.pause();
      el.currentTime = 0;
      el.volume = this.effectiveVolume;
      this.activeAudio = el;
      this.activePriority = priority;
      el.onended = () => {
        if (this.activeAudio === el) {
          this.activeAudio = null;
          this.activePriority = 1;
          this.scheduleNext();
        }
      };
      const p = el.play();
      if (p) {
        p.catch(() => {
          // Silently ignore browser autoplay block or missing asset
          if (this.activeAudio === el) {
            this.activeAudio = null;
            this.activePriority = 1;
            this.scheduleNext();
          }
        });
      }
    } catch {
      this.activeAudio = null;
      this.activePriority = 1;
      this.scheduleNext();
    }
  }

  private scheduleNext(): void {
    if (this.gapTimer) {
      clearTimeout(this.gapTimer);
      this.gapTimer = 0;
    }
    if (this.muted || this.queue.length === 0) return;
    this.gapTimer = window.setTimeout(() => {
      this.gapTimer = 0;
      if (this.muted || this.activeAudio) return;
      const next = this.queue.shift();
      if (next) this.startClip(next.clip, next.priority);
    }, QUEUE_GAP_MS);
  }
}
