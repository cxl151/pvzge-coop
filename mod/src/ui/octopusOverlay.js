import { BIND_SECONDS, LOB_SECONDS, POP_SECONDS, THROW_GAP } from '../game/octopus.js';
import { beachCanvas } from './beachCanvas.js';

const TAU = 2 * Math.PI;
const clamp = x => Math.min(1, Math.max(0, x));
const drawnTimers = new WeakMap();

function oval(ctx, x, y, w, h, fill, stroke, line = 2) {
  ctx.beginPath();
  ctx.ellipse(x, y, w, h, 0, 0, TAU);
  if (fill) { ctx.fillStyle = fill; ctx.fill(); }
  if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = line; ctx.stroke(); }
}

function bubble(ctx, x, y, r) {
  oval(ctx, x, y, r, r, '#4ccff1b0', '#ecffff', 1.4);
  oval(ctx, x - r * .32, y - r * .39, r * .36, r * .24, '#ffffff');
}

function glint(ctx, x, y, r) {
  ctx.beginPath();
  for (let i = 0; i < 8; i++) {
    const d = i % 2 ? r * .34 : r;
    ctx.lineTo(x + Math.sin(i * TAU / 8) * d * .8, y + Math.cos(i * TAU / 8) * d);
  }
  ctx.closePath();
  ctx.fillStyle = '#fff8ae';
  ctx.strokeStyle = '#ef7925';
  ctx.lineWidth = 1.6;
  ctx.stroke();
  ctx.fill();
}

// A short crown of foam, then independent droplets fall back under gravity.
function splash(ctx, x, y, t, slot, launch = false) {
  if (t < 0 || t >= 1) return;
  ctx.save();
  ctx.translate(x, y);
  ctx.globalAlpha = clamp((1 - t) * 2);
  const spread = Math.sqrt(t), radius = 18 + 57 * spread;
  oval(ctx, 0, 0, radius, radius * .28, '#2fc9f55c', '#e7ffff', 5 - 4 * t);
  oval(ctx, 0, 0, radius * .78, radius * .2, null, '#169dd2');
  for (const side of [-1, 1]) {
    if (t < .62) {
      ctx.save();
      ctx.scale(side * (.45 + spread), Math.sin((.62 - t) * 3.8) * (launch ? 1.38 : 1));
      ctx.beginPath();
      ctx.moveTo(0, 4);
      ctx.quadraticCurveTo(21, 1, 25, -32);
      ctx.bezierCurveTo(28, -51, 39, -49, 34, -22);
      ctx.bezierCurveTo(54, -58, 70, -47, 52, -29);
      ctx.quadraticCurveTo(42, -20, 40, -11);
      ctx.bezierCurveTo(68, -31, 71, -14, 52, -8);
      ctx.quadraticCurveTo(40, 3, 0, 4);
      ctx.fillStyle = '#28bde8';
      ctx.strokeStyle = '#ebffff';
      ctx.lineWidth = 4;
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }
    for (let i = 0; i < 7; i++) {
      const a = i * 17 + side * 7 + slot * 2;
      const dx = side * (18 + (38 + 36 * Math.sin(a)) * t);
      const dy = t * (151 * t - (launch ? 236 : 181) - 66 * Math.cos(a));
      if (dy > 5) continue;
      if (!launch && i === 2) glint(ctx, dx, dy, 11 * (1 - t));
      else bubble(ctx, dx, dy, (4 + i % 3 * 2) * (1 - .65 * t));
    }
  }
  ctx.restore();
}

function lob(ctx, shot, x, y, age, texture) {
  const p = clamp(age / LOB_SECONDS);
  const launchX = 915, launchY = y + (shot.lane === 0 ? 90 : 15);
  const height = shot.lane === 0 ? 108 : 125 + shot.slot * 16;
  const point = t => [
    launchX + t * (x - launchX) - (shot.col >= 8 ? 82 * 4 * t * (1 - t) : 0),
    launchY + t * (y - launchY) - height * 4 * t * (1 - t),
  ];
  splash(ctx, launchX, launchY + 23, age / .52, shot.slot, true);
  const [cx, cy] = point(p);
  ctx.save();
  ctx.globalAlpha = clamp(age * 10) * clamp((LOB_SECONDS + .15 - age) * 8);
  const r = 49 - 17 * p;
  oval(ctx, x, y + 25, r, r * .41, '#55294c54', '#ff683b', 5);
  oval(ctx, x, y + 25, r - 4, r * .41 - 2, null, '#fff9c8', 2.4);
  if (age <= LOB_SECONDS) {
    const [tx, ty] = point(Math.max(0, p - .21));
    const [mx, my] = point(Math.max(0, p - .105));
    const trail = ctx.createLinearGradient(tx, ty, cx, cy);
    trail.addColorStop(0, '#81efff00');
    trail.addColorStop(.58, '#84f6ffb8');
    trail.addColorStop(1, '#ffffff');
    ctx.beginPath();
    ctx.moveTo(tx, ty);
    ctx.quadraticCurveTo(mx * 2 - (tx + cx) / 2, my * 2 - (ty + cy) / 2, cx, cy);
    ctx.strokeStyle = trail;
    ctx.lineWidth = 16;
    ctx.stroke();
    for (let i = 1; i <= 9 && p > .027 * i; i++) {
      const [u, v] = point(p - .027 * i);
      bubble(ctx, u + Math.cos(i * 7) * i, v + 2 * i * Math.sin(i * 3.8) + .31 * i * i, 7 - i * .58);
    }
  }
  ctx.translate(cx, cy);
  ctx.rotate(-.58 * Math.sin(TAU * p) + (shot.slot % 2 ? .22 : -.22) * Math.sin(Math.PI * p));
  const size = 81 + 22 * Math.sin(Math.PI * p);
  if (texture) ctx.drawImage(texture, -size / 2, -size / 2, size, size);
  else {
    for (let i = -2; i <= 2; i++) oval(ctx, 13 * i, 21 + 4 * Math.sin(age * 17 + i), 11, 9, '#f35a43', '#681d39');
    oval(ctx, 0, -5, 29, 30, '#ff6946', '#681d39', 3);
    for (const side of [-1, 1]) {
      oval(ctx, side * 11, -7, 10, 13, '#fff9e1');
      oval(ctx, side * 11 - 3, -6, 4, 7, '#471830');
    }
    oval(ctx, -3, 10, 9, 7, '#91243a', '#ffb35e', 4);
  }
  ctx.restore();
}

function countdown(ctx, x, y, left) {
  if (left <= 0) return;
  ctx.save();
  ctx.translate(x + 29, y - 31);
  oval(ctx, 0, 0, 13, 13, '#241732de', '#493247');
  ctx.beginPath();
  ctx.arc(0, 0, 12, -TAU / 4, TAU * (left / BIND_SECONDS - .25));
  ctx.lineWidth = 3;
  ctx.strokeStyle = left > 5 ? '#69f5fb' : '#ff9768';
  ctx.stroke();
  ctx.fillStyle = '#fffbed';
  ctx.font = 'bold 14px sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(Math.ceil(left), 0, 1);
  ctx.restore();
}

function release(ctx, x, y, t) {
  if (t < 0 || t >= 1) return;
  ctx.save();
  ctx.globalAlpha = 1 - t * t;
  oval(ctx, x, y + 22, 24 + 43 * t, 10 + 17 * t, null, '#eaffff', 5 * (1 - t));
  for (let i = 0; i < 11; i++) {
    const dx = Math.cos(i * 4) * (27 + t * 30);
    const dy = Math.sin(i * 4) * 21 + 16 - t * (56 + i * 4);
    if (i % 4 === 0) glint(ctx, x + dx, y + dy, 13 * (1 - t));
    else bubble(ctx, x + dx, y + dy, 4 + i % 5);
  }
  ctx.restore();
}

export function drawOctopusParty(ctx, shots, now, texture) {
  const { width, height } = ctx.canvas;
  ctx.clearRect(0, 0, width, height);
  ctx.save();
  ctx.scale(width / 1040, height / 620);
  ctx.translate(70, 90);
  ctx.lineJoin = ctx.lineCap = 'round';
  for (const shot of shots) {
    const x = Math.min(917, shot.col * 100 + 50), y = shot.lane * 100 + 49;
    const age = now - shot.start - shot.slot * THROW_GAP;
    if (age < 0) continue;
    if (shot.end != null && now >= shot.end) {
      if (shot.bound != null) release(ctx, x, y, (now - shot.end) / POP_SECONDS);
      else splash(ctx, x, y + 22, (now - shot.end) / POP_SECONDS, shot.slot);
    } else if (shot.bound != null && now >= shot.bound) {
      // GridOctopus owns the plant-covering pose, damage and death animation.
      splash(ctx, x, y + 22, (now - shot.bound) / POP_SECONDS, shot.slot);
      countdown(ctx, x, y, BIND_SECONDS - (now - shot.bound));
    } else if (age < LOB_SECONDS + .15) lob(ctx, shot, x, y, age, texture);
  }
  ctx.restore();
}

export function showOctopusParty(layer, canvas, rects, shots, now, texture) {
  if (!rects || !shots?.length || !Number.isFinite(now)) {
    canvas?.remove();
    return null;
  }
  canvas = beachCanvas(layer, canvas, rects);
  // During the long hold only the small clocks move. Do not clear and
  // repaint the full lawn every frame until another lob or splash starts.
  if (shots.every(s => s.end == null && s.bound != null && now - s.bound >= POP_SECONDS)) {
    const key = [canvas.width, canvas.height, ...shots.map(s =>
      [s.lane, s.col, Math.ceil((BIND_SECONDS - now + s.bound) * 4)])].join('/');
    if (drawnTimers.get(canvas) === key) return canvas;
    drawnTimers.set(canvas, key);
  } else drawnTimers.delete(canvas);
  drawOctopusParty(canvas.getContext('2d'), shots, now, texture);
  return canvas;
}
