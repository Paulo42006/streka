import type { Profile } from '../data/storage';
import { getSupabase, isSupabaseConfigured } from './supabase';

const ADMIN_USERNAME_LOWER = 'paulo42006';
const HEARTBEAT_MS = 30_000;

function makeUuid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

export function detectClientSource(): 'itch' | 'web' {
  try {
    const host = (window.location.hostname || '').toLowerCase();
    const ref = (document.referrer || '').toLowerCase();
    if (
      host.includes('itch.zone') ||
      host.includes('itch.io') ||
      host.includes('hwcdn.net') ||
      ref.includes('itch.io') ||
      ref.includes('itch.zone') ||
      window.self !== window.top
    ) {
      return 'itch';
    }
  } catch {
    return 'itch';
  }
  return 'web';
}

/**
 * Lightweight, fail-silent player session tracker (`public.player_sessions`).
 * - Tracks Guest and Logged-in sessions (heartbeats every 30s + match start/end + tab hide/unload).
 * - Automatically skips `Paulo42006` so developer testing never skews analytics.
 * - Never throws or blocks gameplay.
 */
export class SessionTracker {
  private profile: Profile;
  private sessionId = '';
  private sessionUserKey = '';
  private startedAtMs = 0;
  private inserted = false;
  private inflight = false;
  private timer = 0;
  private activeMode = '';
  private activeMap = '';
  private activeKit = '';
  private readonly source: 'itch' | 'web' = detectClientSource();

  private readonly onVisChange = (): void => {
    if (document.visibilityState === 'hidden') {
      void this.beat();
    }
  };

  private readonly onUnload = (): void => {
    void this.beat();
  };

  constructor(profile: Profile) {
    this.profile = profile;
  }

  start(): void {
    if (this.timer || !isSupabaseConfigured()) return;
    this.resetSession();
    // Initial insert slightly deferred so restoreAccountSession() finishes first when logged in
    window.setTimeout(() => {
      void this.beat();
    }, 1800);
    this.timer = window.setInterval(() => {
      void this.beat();
    }, HEARTBEAT_MS);
    document.addEventListener('visibilitychange', this.onVisChange);
    window.addEventListener('pagehide', this.onUnload);
    window.addEventListener('beforeunload', this.onUnload);
  }

  destroy(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = 0;
    }
    document.removeEventListener('visibilitychange', this.onVisChange);
    window.removeEventListener('pagehide', this.onUnload);
    window.removeEventListener('beforeunload', this.onUnload);
  }

  /** Called when account identity changes (e.g. Guest -> Login or Logout -> Guest). */
  onIdentityChanged(): void {
    const nextKey = this.currentIdentityKey();
    if (nextKey !== this.sessionUserKey) {
      this.resetSession();
      void this.beat();
    }
  }

  onMatchStart(mode: string, map: string, kit: string): void {
    this.activeMode = mode;
    this.activeMap = map;
    this.activeKit = kit;
    void this.beat();
  }

  onMatchEnd(): void {
    void this.beat();
  }

  private isAdminUser(): boolean {
    const name = (this.profile.data.name || '').trim().toLowerCase();
    return !this.profile.isGuest && Boolean(this.profile.userId) && name === ADMIN_USERNAME_LOWER;
  }

  private currentIdentityKey(): string {
    if (this.profile.isGuest || !this.profile.userId) return 'guest';
    return `user:${this.profile.userId}`;
  }

  private resetSession(): void {
    this.sessionId = makeUuid();
    this.sessionUserKey = this.currentIdentityKey();
    this.startedAtMs = Date.now();
    this.inserted = false;
  }

  async beat(): Promise<void> {
    if (this.inflight || !isSupabaseConfigured()) return;
    // Skip Paulo42006 so admin playtests don't skew session metrics
    if (this.isAdminUser()) return;

    const sb = getSupabase();
    if (!sb) return;

    const nextKey = this.currentIdentityKey();
    if (nextKey !== this.sessionUserKey || !this.sessionId) {
      this.resetSession();
    }

    const isGuest = this.profile.isGuest || !this.profile.userId;
    const userId = isGuest ? null : this.profile.userId;
    const callsign = String(this.profile.data.name || (isGuest ? 'Guest' : 'Operator')).slice(0, 24);
    const mode = String(this.activeMode || this.profile.data.mode || 'tdm').slice(0, 16);
    const map = String(this.activeMap || this.profile.data.map || 'industrial').slice(0, 24);
    const kit = String(this.activeKit || this.profile.data.kit || 'assault').slice(0, 24);
    const durationSec = Math.max(0, Math.min(604800, Math.round((Date.now() - this.startedAtMs) / 1000)));
    const nowIso = new Date().toISOString();

    this.inflight = true;
    try {
      if (!this.inserted) {
        const { error } = await sb.from('player_sessions').insert({
          id: this.sessionId,
          user_id: userId,
          callsign,
          is_guest: isGuest,
          source: this.source,
          mode,
          map,
          kit,
          started_at: new Date(this.startedAtMs).toISOString(),
          last_seen_at: nowIso,
          duration_seconds: durationSec,
        });
        if (!error) this.inserted = true;
      } else {
        const { error } = await sb
          .from('player_sessions')
          .update({
            callsign,
            mode,
            map,
            kit,
            last_seen_at: nowIso,
            duration_seconds: durationSec,
          })
          .eq('id', this.sessionId);
        if (error) {
          // Session row may have been pruned or auth token rotated; start a fresh session quietly next beat
          this.inserted = false;
        }
      }
    } catch {
      /* fail silently — never interrupt gameplay */
    } finally {
      this.inflight = false;
    }
  }
}
