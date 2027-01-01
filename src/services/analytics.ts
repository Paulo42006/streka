import type { Profile } from '../data/storage';
import { SERVER_URL } from '../network/NetworkClient';
import { getSupabase, isSupabaseConfigured } from './supabase';

const ADMIN_USERNAME_LOWER = 'paulo42006';
const HEARTBEAT_MS = 30_000;
const TELEMETRY_PING_DEDUP_MS = 1_500;
const TOKEN_CACHE_MS = 25_000;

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
 * Lightweight, fail-silent player telemetry & session tracker:
 * - Server-side IP / Country / City / `last_seen` ping (`POST /api/telemetry/ping`)
 *   immediately on app load, on identity change, on match start/end, every 30s, and on unload
 *   for BOTH signed-in accounts and persistent guests (`streka_guest_id`).
 * - Supabase session metrics (`public.player_sessions`) when configured (skips `Paulo42006`
 *   so developer playtesting does not skew session KPIs).
 * - Never throws or blocks rendering/gameplay even offline or during local dev.
 */
export class SessionTracker {
  private profile: Profile;
  private sessionId = '';
  private sessionUserKey = '';
  private startedAtMs = 0;
  private inserted = false;
  private inflight = false;
  private pingInflight = false;
  private lastPingSig = '';
  private lastPingAt = 0;
  private cachedToken = '';
  private cachedTokenAt = 0;
  private timer = 0;
  private activeMode = '';
  private activeMap = '';
  private activeKit = '';
  private readonly source: 'itch' | 'web' = detectClientSource();

  private readonly onVisChange = (): void => {
    if (document.visibilityState === 'hidden') {
      void this.sendTelemetryPing({ keepalive: true, force: true });
      void this.beat();
    }
  };

  private readonly onUnload = (): void => {
    void this.sendTelemetryPing({ keepalive: true, force: true });
    void this.beat();
  };

  constructor(profile: Profile) {
    this.profile = profile;
  }

  start(): void {
    if (this.timer) return;
    this.resetSession();

    // Immediately capture IP, location & last_seen on app entry (never blocks rendering)
    void this.sendTelemetryPing({ force: true });

    // Initial Supabase session insert slightly deferred so restoreAccountSession() finishes first
    if (isSupabaseConfigured()) {
      window.setTimeout(() => {
        void this.beat();
      }, 1800);
    }

    this.timer = window.setInterval(() => {
      void this.sendTelemetryPing({ force: true });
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

  /** Called when account identity or guest callsign changes (Login, Logout, Guest entry). */
  onIdentityChanged(): void {
    const isAccount = !this.profile.isGuest && Boolean(this.profile.userId);
    this.cachedToken = '';
    this.cachedTokenAt = 0;
    void this.sendTelemetryPing({ promoteFromGuest: isAccount });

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
    void this.sendTelemetryPing({ force: true });
    void this.beat();
  }

  onMatchEnd(): void {
    void this.sendTelemetryPing({ force: true });
    void this.beat();
  }

  private isAdminUser(): boolean {
    const name = (this.profile.data.name || '').trim().toLowerCase();
    return !this.profile.isGuest && Boolean(this.profile.userId) && name === ADMIN_USERNAME_LOWER;
  }

  private currentIdentityKey(): string {
    if (this.profile.isGuest || !this.profile.userId) return `guest:${this.profile.guestId}`;
    return `user:${this.profile.userId}`;
  }

  private resetSession(): void {
    this.sessionId = makeUuid();
    this.sessionUserKey = this.currentIdentityKey();
    this.startedAtMs = Date.now();
    this.inserted = false;
  }

  private async getOptionalAccessToken(): Promise<string> {
    if (this.profile.isGuest || !this.profile.userId) return '';
    const now = Date.now();
    if (this.cachedToken && now - this.cachedTokenAt < TOKEN_CACHE_MS) {
      return this.cachedToken;
    }
    try {
      const sb = getSupabase();
      if (!sb) return '';
      const { data } = await sb.auth.getSession();
      const tok = data.session?.access_token || '';
      this.cachedToken = tok;
      this.cachedTokenAt = now;
      return tok;
    } catch {
      return '';
    }
  }

  /**
   * Sends a lightweight fire-and-forget telemetry ping to the game server (`POST /api/telemetry/ping`)
   * so server-side IP, geo-IP (country/city), and `last_seen` are captured immediately on entry
   * for both signed-in accounts and persistent guests.
   */
  async sendTelemetryPing(opts?: {
    keepalive?: boolean;
    promoteFromGuest?: boolean;
    force?: boolean;
  }): Promise<void> {
    if (this.pingInflight && !opts?.keepalive) return;

    const hasAccount = !this.profile.isGuest && Boolean(this.profile.userId);
    const isGuest = !hasAccount;
    const userId = hasAccount ? this.profile.userId : null;
    const guestId = this.profile.guestId;
    const id = hasAccount && userId ? userId : guestId;
    const rawName = (this.profile.data.name || '').trim();
    const displayName = (rawName || (isGuest ? 'Guest' : 'Operator')).slice(0, 24);
    const mode = String(this.activeMode || this.profile.data.mode || 'tdm').slice(0, 16);
    const map = String(this.activeMap || this.profile.data.map || 'industrial').slice(0, 24);
    const kit = String(this.activeKit || this.profile.data.kit || 'assault').slice(0, 24);

    const sig = `${id}|${isGuest ? 'G' : 'A'}|${displayName}|${mode}|${map}|${kit}`;
    const now = Date.now();
    if (!opts?.force && !opts?.keepalive && sig === this.lastPingSig && now - this.lastPingAt < TELEMETRY_PING_DEDUP_MS) {
      return;
    }
    this.lastPingSig = sig;
    this.lastPingAt = now;

    const endpoint = `${SERVER_URL.replace(/\/+$/, '')}/api/telemetry/ping`;
    const body = JSON.stringify({
      id,
      userId,
      guestId,
      isGuest,
      displayName,
      source: this.source,
      mode,
      map,
      kit,
      promoteFromGuest: Boolean(opts?.promoteFromGuest),
    });

    this.pingInflight = true;
    try {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (hasAccount) {
        // Avoid async getSession() on unload keepalive where synchronous dispatch is safest
        const tok = opts?.keepalive ? this.cachedToken : await this.getOptionalAccessToken();
        if (tok) headers.Authorization = `Bearer ${tok}`;
      }
      await fetch(endpoint, {
        method: 'POST',
        headers,
        body,
        keepalive: Boolean(opts?.keepalive),
      });
    } catch {
      /* fail silently — never interrupt rendering or offline local dev */
    } finally {
      this.pingInflight = false;
    }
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
