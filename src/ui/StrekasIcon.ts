/**
 * Official "Strekas" currency emblem:
 * Stylized hexagonal tactical coin/badge with a bold "S" sliced diagonally through the center.
 * Provided as both zero-allocation inline SVG (for DOM UI) and direct Canvas 2D paths (for 60 FPS HUD).
 */

export function strekasIconSvg(size = 16, extraClass = ''): string {
  const cls = extraClass ? ` class="streka-svg ${extraClass}"` : ' class="streka-svg"';
  return `<svg${cls} width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" style="vertical-align:middle;flex-shrink:0;">
    <polygon points="12,1.5 21.2,6.8 21.2,17.2 12,22.5 2.8,17.2 2.8,6.8" fill="#d99116" stroke="#7c4d03" stroke-width="1.4"/>
    <polygon points="12,3.4 19.5,7.7 19.5,16.3 12,20.6 4.5,16.3 4.5,7.7" fill="#f5b942" stroke="#ffe799" stroke-width="0.9"/>
    <path d="M15.4 8.2C15.1 6.9 13.8 6.2 12.1 6.2C10.1 6.2 8.7 7.2 8.7 8.8C8.7 10.3 9.9 11 12.1 11.5C14.1 12 15.5 12.8 15.5 14.7C15.5 16.6 13.9 17.8 11.8 17.8C9.8 17.8 8.4 16.9 8.1 15.4" stroke="#18120a" stroke-width="2.55" stroke-linecap="square" stroke-linejoin="miter"/>
    <line x1="18.6" y1="5.4" x2="5.4" y2="18.6" stroke="#f5b942" stroke-width="2.2"/>
    <line x1="19.2" y1="4.8" x2="4.8" y2="19.2" stroke="#fff3c4" stroke-width="1.05"/>
  </svg>`;
}

/** Crisp 60 FPS Canvas 2D hexagonal Strekas emblem (zero gradients/filters). */
export function drawStrekasBadge(ctx: CanvasRenderingContext2D, cx: number, cy: number, r = 8.5): void {
  ctx.save();
  ctx.translate(cx, cy);

  // Outer hexagon
  ctx.beginPath();
  for (let i = 0; i < 6; i++) {
    const a = -Math.PI / 2 + (i * Math.PI) / 3;
    const px = Math.cos(a) * r;
    const py = Math.sin(a) * r;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
  ctx.fillStyle = '#f5b942';
  ctx.fill();
  ctx.lineWidth = 1.4;
  ctx.strokeStyle = '#8b5704';
  ctx.stroke();

  // Inner hex bevel
  const ir = r * 0.78;
  ctx.beginPath();
  for (let i = 0; i < 6; i++) {
    const a = -Math.PI / 2 + (i * Math.PI) / 3;
    const px = Math.cos(a) * ir;
    const py = Math.sin(a) * ir;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
  ctx.lineWidth = 0.8;
  ctx.strokeStyle = '#ffe799';
  ctx.stroke();

  // Bold tactical "S"
  const s = r / 9;
  ctx.strokeStyle = '#18120a';
  ctx.lineWidth = Math.max(1.5, 2.1 * s);
  ctx.lineCap = 'square';
  ctx.beginPath();
  ctx.moveTo(2.8 * s, -3.3 * s);
  ctx.lineTo(-1.8 * s, -3.3 * s);
  ctx.lineTo(-2.6 * s, -0.6 * s);
  ctx.lineTo(2.6 * s, 0.7 * s);
  ctx.lineTo(1.8 * s, 3.4 * s);
  ctx.lineTo(-2.8 * s, 3.4 * s);
  ctx.stroke();

  // Diagonal tactical slice cutting across the "S"
  ctx.lineCap = 'butt';
  ctx.strokeStyle = '#f5b942';
  ctx.lineWidth = Math.max(1.2, 1.8 * s);
  ctx.beginPath();
  ctx.moveTo(5.6 * s, -5.6 * s);
  ctx.lineTo(-5.6 * s, 5.6 * s);
  ctx.stroke();

  ctx.strokeStyle = '#fff4c7';
  ctx.lineWidth = Math.max(0.8, 0.95 * s);
  ctx.beginPath();
  ctx.moveTo(5.9 * s, -5.9 * s);
  ctx.lineTo(-5.9 * s, 5.9 * s);
  ctx.stroke();

  ctx.restore();
}
