// A uniform burst of light reveals the live lawn in a single frame. Let
// the glare subside quickly, leaving time to read the board before it dims.
export function drawNightStorm(ctx, frame) {
  const { width, height } = ctx.canvas;
  ctx.clearRect(0, 0, width, height);
  if (!frame) return;
  ctx.save();
  if (frame.flash) {
    ctx.fillStyle = '#d6efff';
    ctx.globalAlpha = .09 + .57 * Math.exp(-frame.progress * 15);
    ctx.fillRect(0, 0, width, height);
    ctx.globalAlpha = Math.max(0, (frame.progress - .8) / .2) ** 2;
  }
  if (!frame.flash || ctx.globalAlpha > 0) {
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, width, height);
  }
  ctx.restore();
}

export function showNightStorm(layer, canvas, rect, first, frame) {
  if (!frame || !(rect?.width > 0 && rect.height > 0)) {
    canvas?.remove();
    return null;
  }
  if (!canvas) {
    canvas = document.createElement('canvas');
    // The color is identical across the field. Scale a single pixel in CSS.
    canvas.width = canvas.height = 1;
    canvas.setAttribute('aria-hidden', 'true');
    layer.appendChild(canvas);
  }
  // Feather the edge beside the seed bank, reaching full opacity before
  // the first column. Leave the pause control in the top right visible.
  const edge = first ? Math.max(0, first.left - rect.left - (first.right - first.left) * .25) : 0;
  const mask = `linear-gradient(to right,#0003 ${edge * .53}px,#000 ${edge}px),radial-gradient(ellipse 11% 16% at top right,transparent 25%,#000)`;
  canvas.style.cssText = `position:fixed;pointer-events:none;left:${rect.left}px;top:${rect.top}px;width:${rect.width}px;height:${rect.height}px;mask-image:${mask};mask-composite:intersect`;
  drawNightStorm(canvas.getContext('2d'), frame);
  return canvas;
}
