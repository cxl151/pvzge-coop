import { onLawn } from '../match/economy.js';
import { effectClock, KEG_BLAST_SECONDS } from '../game/items.js';

// Use the same interpolated positions for drawing and picking. Keep the
// remote lifetime so a click cannot arm a replacement in the same cell.
export function pickKegTarget(view, x, y) {
  if (!view?.rect) return;
  let best, distance = Infinity;
  for (const m of view.markers) {
    const d = Math.hypot(x - view.rect.left - m.x, y - view.rect.top - m.y);
    if (d <= Math.max(14, m.size * .78) && d < distance) {
      best = m;
      distance = d;
    }
  }
  return best;
}

export function kegView(engine, source, replica, aiming) {
  return engine.zombieBodyView?.(id => {
    if (!replica) return source.zombies.get(id)?.keg && { armed: true };
    const targetId = source.byLocal.get(id);
    const entry = source.byRemote.get(targetId);
    if (!entry || !onLawn(entry.lane, entry.col)) return;
    const armed = source.powderKegs.has(targetId);
    if (armed || aiming) return { armed, targetId, lane: entry.lane, col: entry.col };
  });
}

export function drawKegs(layer, canvas, view, icon, time) {
  if (!view?.rect || !view.markers.length) {
    canvas?.remove();
    return;
  }
  if (!canvas) {
    canvas = document.createElement('canvas');
    canvas.setAttribute('aria-hidden', 'true');
    layer.appendChild(canvas);
  }
  const { left, top, width, height } = view.rect;
  const ratio = Math.min(2, window.devicePixelRatio || 1);
  canvas.style.cssText = `position:fixed;pointer-events:none;left:${left}px;top:${top}px;width:${width}px;height:${height}px`;
  if (canvas.width !== Math.round(width * ratio)) canvas.width = Math.round(width * ratio);
  if (canvas.height !== Math.round(height * ratio)) canvas.height = Math.round(height * ratio);
  const ctx = canvas.getContext('2d');
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  ctx.clearRect(0, 0, width, height);
  for (const { armed, x, y, size } of view.markers) {
    const d = Math.max(20, size * .93);
    if (!armed) {
      ctx.beginPath();
      ctx.arc(x, y, d * .48, 0, Math.PI * 2);
      ctx.strokeStyle = '#592410';
      ctx.lineWidth = 4;
      ctx.stroke();
      ctx.strokeStyle = '#ffe264';
      ctx.lineWidth = 2;
      ctx.stroke();
      continue;
    }
    ctx.save();
    ctx.shadowColor = '#ff7000';
    ctx.shadowBlur = 5 + 4 * Math.sin(time * 10);
    if (icon) ctx.drawImage(icon, x - d / 2, y - d / 2, d, d);
    else {
      ctx.font = `${d}px sans-serif`;
      ctx.textAlign = 'center';
      ctx.fillText('🧨', x, y + d / 3);
    }
    ctx.restore();
  }
  return canvas;
}

export function showKegBlast(hud, event) {
  const { lane, col } = event;
  if (!onLawn(lane, col)) return;
  const grid = hud.rects();
  const first = grid?.[Math.max(0, lane - 1)]?.[Math.max(0, col - 1)];
  const last = grid?.[Math.min(4, lane + 1)]?.[Math.min(8, col + 1)];
  if (!first || !last) return;
  const cell = grid[lane][col], age = effectClock(event.elapsed);
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(last.right - first.left);
  canvas.height = Math.round(last.bottom - first.top);
  canvas.style.cssText = `position:fixed;pointer-events:none;top:${first.top}px;left:${first.left}px`;
  hud.overlay.layers.effects.appendChild(canvas);
  const ctx = canvas.getContext('2d');
  const x = (cell.left + cell.right) / 2 - first.left, y = (cell.top + cell.bottom) / 2 - first.top;
  const scale = cell.right - cell.left;
  hud.animateEffect(canvas, () => {
    const t = Math.max(0, age() / KEG_BLAST_SECONDS);
    if (t >= 1) return false;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = `rgba(255,105,16,${.25 * (1 - t)})`;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    const radius = scale * (.18 + 1.3 * Math.sqrt(t));
    const fire = ctx.createRadialGradient(x, y, 0, x, y, radius);
    fire.addColorStop(0, '#fff9cc');
    fire.addColorStop(.5, '#ffca30');
    fire.addColorStop(.85, '#ef411c');
    fire.addColorStop(1, '#e12a0000');
    ctx.globalAlpha = 1 - t;
    ctx.fillStyle = fire;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = '#fff19f';
    for (let i = 0; i < 16; i++) {
      const angle = i * Math.PI / 8, r = radius * (i % 2 ? .85 : 1.2);
      ctx.beginPath();
      ctx.arc(x + r * Math.cos(angle), y + r * Math.sin(angle) + t * t * scale * .4, scale * .047, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
    return true;
  });
}
