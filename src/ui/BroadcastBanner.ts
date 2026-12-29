const BROADCAST_DURATION_MS = 7000;
const EXIT_ANIM_MS = 320;

const MEGAPHONE_SVG = `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
  <path d="M3 11v2a2 2 0 0 0 2 2h2l5 4V5L7 9H5a2 2 0 0 0-2 2z" />
  <path d="M16 9.5a4 4 0 0 1 0 5" />
  <path d="M18.8 7a7.5 7.5 0 0 1 0 10" />
</svg>`;

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/**
 * Document-level, non-intrusive Admin Broadcast Banner (`pointer-events: none`).
 * Renders cleanly above both the Lobby (including Auth/Waiting Room modals) and in-match HUD.
 */
export class AdminBroadcastBanner {
  private host: HTMLDivElement;
  private cardEl: HTMLDivElement;
  private bodyEl: HTMLDivElement;
  private barEl: HTMLDivElement;
  private hideTimer = 0;
  private cleanupTimer = 0;
  private visible = false;

  constructor() {
    this.host = document.createElement('div');
    this.host.className = 'admin-bcast-host';
    this.host.setAttribute('role', 'status');
    this.host.setAttribute('aria-live', 'polite');
    this.host.innerHTML = `
      <div class="admin-bcast-card">
        <div class="admin-bcast-inner">
          <div class="admin-bcast-icon">${MEGAPHONE_SVG}</div>
          <div class="admin-bcast-content">
            <div class="admin-bcast-eyebrow">MESSAGE FROM ADMIN</div>
            <div class="admin-bcast-body"></div>
          </div>
        </div>
        <div class="admin-bcast-progress"><div class="admin-bcast-bar"></div></div>
      </div>
    `;
    this.cardEl = this.host.querySelector('.admin-bcast-card') as HTMLDivElement;
    this.bodyEl = this.host.querySelector('.admin-bcast-body') as HTMLDivElement;
    this.barEl = this.host.querySelector('.admin-bcast-bar') as HTMLDivElement;
    document.body.appendChild(this.host);
  }

  /** Displays an anonymized admin broadcast for 7.0 seconds (replaces & pulses if already active). */
  show(rawMessage: string): void {
    const msg = String(rawMessage || '').trim().slice(0, 200);
    if (!msg) return;

    if (this.hideTimer) {
      window.clearTimeout(this.hideTimer);
      this.hideTimer = 0;
    }
    if (this.cleanupTimer) {
      window.clearTimeout(this.cleanupTimer);
      this.cleanupTimer = 0;
    }

    const wasVisible = this.visible;
    this.visible = true;
    this.bodyEl.innerHTML = escapeHtml(msg);

    // Reset animation & countdown progress bar cleanly
    this.host.classList.remove('leaving');
    this.host.classList.add('active');
    this.cardEl.classList.remove('pulse');
    this.barEl.style.transition = 'none';
    this.barEl.style.transform = 'scaleX(1)';
    // Force layout reflow so the bar & pulse animation restart deterministically
    void this.cardEl.offsetWidth;

    if (wasVisible) {
      this.cardEl.classList.add('pulse');
    }

    this.barEl.style.transition = `transform ${BROADCAST_DURATION_MS}ms linear`;
    this.barEl.style.transform = 'scaleX(0)';

    this.hideTimer = window.setTimeout(() => {
      this.hideTimer = 0;
      this.host.classList.add('leaving');
      this.cleanupTimer = window.setTimeout(() => {
        this.cleanupTimer = 0;
        this.visible = false;
        this.host.classList.remove('active', 'leaving');
        this.cardEl.classList.remove('pulse');
      }, EXIT_ANIM_MS);
    }, BROADCAST_DURATION_MS);
  }

  destroy(): void {
    if (this.hideTimer) window.clearTimeout(this.hideTimer);
    if (this.cleanupTimer) window.clearTimeout(this.cleanupTimer);
    this.host.remove();
  }
}
