import { rainStreaks } from '../game/lostCity.js';

export function paintStorm(ctx, light) {
  const { width, height } = ctx.canvas;
  ctx.clearRect(0, 0, width, height);
  const { tone, alpha } = light;
  ctx.fillStyle = `rgba(${tone},${tone},${tone},${alpha / 255})`;
  ctx.fillRect(0, 0, width, height);
  if (!light.visible || alpha === 255) return;
  ctx.lineWidth = height / 740;
  ctx.strokeStyle = `rgba(224,236,255,${.23 * (1 - alpha / 255)})`;
  ctx.beginPath();
  rainStreaks(width, height, light.age, (x, y, u, v) => {
    ctx.moveTo(x, y);
    ctx.lineTo(u, v);
  });
  ctx.stroke();
}

// Last resort when GE has no usable scene camera. Fit the actual canvas,
// including embedded windows and DPI scaling. Leave the pause menu accessible.
export function fallbackStorm(layer, canvas, light, bounds) {
  if (!light || !(bounds?.width > 0 && bounds.height > 0)) {
    canvas?.remove();
    return null;
  }
  if (!canvas) {
    canvas = document.createElement('canvas');
    canvas.setAttribute('aria-hidden', 'true');
    layer.appendChild(canvas);
  }
  const { left, top, width, height } = bounds;
  const scale = Math.min(globalThis.devicePixelRatio || 1, 1920 / width, 1200 / height);
  const w = Math.max(1, Math.round(width * scale)), h = Math.max(1, Math.round(height * scale));
  if (canvas.width !== w) canvas.width = w;
  if (canvas.height !== h) canvas.height = h;
  canvas.style.cssText = `position:fixed;pointer-events:none;left:${left}px;top:${top}px;width:${width}px;height:${height}px`;
  paintStorm(canvas.getContext('2d'), light);
  return canvas;
}
