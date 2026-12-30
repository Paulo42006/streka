import { clamp } from './types';

/** Follow camera with mouse look-ahead, directional kick and trauma shake. */
export class Camera {
  x = 1200; // center in world units
  y = 800;
  viewW = 1050;
  viewH = 590;
  zoom = 1; // device px per world unit
  private pxW = 1280;
  private pxH = 720;
  private cssW = 1280;
  private cssH = 720;
  private trauma = 0;
  private kickX = 0;
  private kickY = 0;
  private kvx = 0;
  private kvy = 0;
  private adsOffX = 0;
  private adsOffY = 0;
  private t = 0;
  shakeEnabled = true;
  offX = 0;
  offY = 0;

  setViewWidth(w: number): void {
    this.viewW = clamp(w, 720, 1280);
  }

  resize(pxW: number, pxH: number, cssW?: number, cssH?: number): void {
    this.pxW = pxW;
    this.pxH = pxH;
    if (cssW && cssW > 0) this.cssW = cssW;
    if (cssH && cssH > 0) this.cssH = cssH;
    this.zoom = pxW / this.viewW;
    this.viewH = pxH / this.zoom;
  }

  update(
    dt: number,
    tx: number,
    ty: number,
    ax: number,
    ay: number,
    mapW: number,
    mapH: number,
    lookAhead = true,
    adsLookAheadPx = 0,
  ): void {
    this.t += dt;
    let lx = 0;
    let ly = 0;
    let targetAdsX = 0;
    let targetAdsY = 0;
    if (lookAhead) {
      const adx = ax - tx;
      const ady = ay - ty;
      lx = adx * 0.22;
      ly = ady * 0.22;
      const len = Math.hypot(lx, ly);
      const max = 170;
      if (len > max) {
        lx *= max / len;
        ly *= max / len;
      }
      if (adsLookAheadPx > 0) {
        const aimLen = Math.hypot(adx, ady);
        if (aimLen > 1) {
          targetAdsX = (adx / aimLen) * adsLookAheadPx;
          targetAdsY = (ady / aimLen) * adsLookAheadPx * 0.72;
        }
      }
    }
    const kAds = 1 - Math.exp(-dt * 6.5);
    this.adsOffX += (targetAdsX - this.adsOffX) * kAds;
    this.adsOffY += (targetAdsY - this.adsOffY) * kAds;

    const gx = tx + lx + this.adsOffX;
    const gy = ty - 40 + ly + this.adsOffY;
    const k = 1 - Math.exp(-dt * 8);
    this.x += (gx - this.x) * k;
    this.y += (gy - this.y) * k;
    this.x = clamp(this.x, this.viewW / 2, Math.max(this.viewW / 2, mapW - this.viewW / 2));
    this.y = clamp(this.y, this.viewH / 2, Math.max(this.viewH / 2, mapH - this.viewH / 2));

    // spring back the directional kick (clamped so competitive aiming stays rock-steady)
    this.kvx += (-this.kickX * 300 - this.kvx * 24) * dt;
    this.kvy += (-this.kickY * 300 - this.kvy * 24) * dt;
    this.kickX = clamp(this.kickX + this.kvx * dt, -11, 11);
    this.kickY = clamp(this.kickY + this.kvy * dt, -11, 11);

    this.trauma = Math.max(0, this.trauma - dt * 2.1);
    if (!this.shakeEnabled) {
      this.kickX = 0;
      this.kickY = 0;
      this.kvx = 0;
      this.kvy = 0;
      this.trauma = 0;
      this.offX = 0;
      this.offY = 0;
      return;
    }
    const s = this.trauma * this.trauma * 11.5;
    this.offX = clamp(this.kickX + s * (Math.sin(this.t * 71) + Math.sin(this.t * 37.3)) * 0.5, -14, 14);
    this.offY = clamp(this.kickY + s * (Math.sin(this.t * 63.1 + 1) + Math.sin(this.t * 29.7)) * 0.5, -14, 14);
  }

  /** Directional micro-shake: dir is the push direction (clamped for crisp, non-disorienting feel). */
  kick(dirX: number, dirY: number, amount: number): void {
    if (!this.shakeEnabled) return;
    const clamped = clamp(amount, 0, 5.2);
    this.kvx = clamp(this.kvx + dirX * clamped * 54, -220, 220);
    this.kvy = clamp(this.kvy + dirY * clamped * 54, -220, 220);
  }

  shake(amount: number): void {
    if (!this.shakeEnabled) return;
    this.trauma = Math.min(0.88, this.trauma + amount * 0.85);
  }

  get left(): number {
    return this.x - this.viewW / 2 + this.offX;
  }
  get top(): number {
    return this.y - this.viewH / 2 + this.offY;
  }

  /** CSS px -> world using cached canvas dimensions (zero per-frame getBoundingClientRect reflows). */
  screenToWorld(sx: number, sy: number, dpr: number, canvas?: HTMLCanvasElement): { x: number; y: number } {
    if (canvas && this.cssW > 0 && this.cssH > 0) {
      const px = (sx / this.cssW) * this.pxW;
      const py = (sy / this.cssH) * this.pxH;
      return { x: this.left + px / this.zoom, y: this.top + py / this.zoom };
    }
    return { x: this.left + (sx * dpr) / this.zoom, y: this.top + (sy * dpr) / this.zoom };
  }

  worldToScreen(wx: number, wy: number, dpr: number): { x: number; y: number } {
    return { x: ((wx - this.left) * this.zoom) / dpr, y: ((wy - this.top) * this.zoom) / dpr };
  }

  apply(ctx: CanvasRenderingContext2D): void {
    ctx.setTransform(this.zoom, 0, 0, this.zoom, -this.left * this.zoom, -this.top * this.zoom);
  }
}
