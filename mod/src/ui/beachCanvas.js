// One cell is 100 × 100. The extra margins leave room for spray above the first row.
export function beachCanvas(layer, canvas, rects) {
  const first = rects[0][0], last = rects[4][8];
  const w = (last.right - first.left) / 9, h = (last.bottom - first.top) / 5;
  if (!canvas) {
    canvas = document.createElement('canvas');
    canvas.setAttribute('aria-hidden', 'true');
    layer.appendChild(canvas);
  }
  canvas.style.cssText = `position:fixed;pointer-events:none;left:${first.left - .7 * w}px;top:${first.top - .9 * h}px;width:${10.4 * w}px;height:${6.2 * h}px`;
  const scale = Math.min(2, window.devicePixelRatio || 1);
  const width = Math.round(10.4 * w * scale), height = Math.round(6.2 * h * scale);
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }
  return canvas;
}
