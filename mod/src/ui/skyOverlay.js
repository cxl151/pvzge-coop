import { STUN_SECONDS, WIND_SECONDS } from '../game/sky.js';

const TAU = Math.PI * 2;
const wrap = (n, period) => n - Math.floor(n / period) * period;

// Coordinates are hundredths of a tile. Each gust has a rolled leading
// edge, a long translucent tail and a narrow specular streak.
function gust(ctx, x, y, scale, flip, opacity) {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(scale, flip * scale);
  ctx.globalAlpha = opacity;
  const body = ctx.createLinearGradient(0, 0, 255, 0);
  body.addColorStop(0, '#66efff');
  body.addColorStop(.35, '#95f5ffab');
  body.addColorStop(1, '#99faff00');
  ctx.beginPath();
  ctx.moveTo(270, -7);
  ctx.bezierCurveTo(170, -20, 17, 49, 3, -1);
  ctx.bezierCurveTo(-8, -43, 58, -37, 42, -9);
  ctx.bezierCurveTo(38, -2, 24, 0, 24, -13);
  ctx.bezierCurveTo(37, -3, 39, -25, 22, -20);
  ctx.bezierCurveTo(1, -14, 16, 11, 53, 9);
  ctx.bezierCurveTo(120, 8, 219, -31, 270, -7);
  ctx.fillStyle = body;
  ctx.fill();
  ctx.beginPath();
  ctx.moveTo(34, -24);
  ctx.bezierCurveTo(8, -35, -3, 4, 32, 10);
  ctx.bezierCurveTo(108, 23, 182, -26, 253, -11);
  ctx.bezierCurveTo(190, -20, 111, 29, 30, 15);
  ctx.bezierCurveTo(-11, 7, 4, -41, 34, -24);
  ctx.fillStyle = '#f2ffff';
  ctx.fill();
  ctx.beginPath();
  ctx.moveTo(57, 24);
  ctx.quadraticCurveTo(127, 22, 206, 2);
  ctx.quadraticCurveTo(98, 34, 57, 24);
  ctx.fill();
  ctx.restore();
}

function sweep(ctx, t) {
  const strength = Math.min(1, t * 7, (WIND_SECONDS - t) * 4);
  // Stagger rows and vary speeds so the curls pass through each other.
  for (let i = 0; i < 10; i++) {
    const x = 940 - wrap(t * (570 + i % 4 * 67) + i * 497, 1250);
    const y = 26 + i * 50 + Math.sin(t * 6 + i * 4) * 19;
    gust(ctx, x, y, .74 + i % 3 * .15, i % 2 ? 1 : -1, strength * .68);
  }
  for (let i = 0; i < 47; i++) {
    const phase = t * 8 + i * 3;
    const x = 950 - wrap(t * (820 + 80 * (i % 5)) + i * 359, 1140);
    const y = 10 + (i * 137) % 480 + 12 * Math.sin(phase);
    ctx.globalAlpha = strength * (.38 + .23 * Math.cos(phase));
    ctx.fillStyle = '#e3ffff';
    ctx.beginPath();
    ctx.ellipse(x + 49, y, 29 + i % 4 * 12, 1.6, -.06 * Math.cos(phase), 0, TAU);
    ctx.fill();
    if (i % 6) continue;
    // Tumbling leaves give the wind a readable right-to-left direction.
    ctx.save();
    ctx.globalAlpha = strength * .95;
    ctx.translate(x, y);
    ctx.rotate(phase * .6);
    ctx.scale(1, .7 + .36 * Math.sin(phase));
    ctx.beginPath();
    ctx.moveTo(-11, 0);
    ctx.quadraticCurveTo(0, -13, 11, 0);
    ctx.quadraticCurveTo(-3, 11, -11, 0);
    ctx.strokeStyle = '#215765';
    ctx.lineWidth = 2.2;
    ctx.stroke();
    ctx.fillStyle = '#8bd930';
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(-11, 0);
    ctx.quadraticCurveTo(0, -13, 11, 0);
    ctx.fillStyle = '#dfff71';
    ctx.fill();
    ctx.restore();
  }
  ctx.globalAlpha = 1;
}

function star(ctx, x, y, radius, angle) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
  ctx.scale(radius, radius);
  ctx.beginPath();
  for (let i = 0; i < 10; i++) {
    const a = i * Math.PI / 5, r = i % 2 ? .54 : 1;
    ctx.lineTo(r * Math.sin(a), -r * Math.cos(a));
  }
  ctx.closePath();
  ctx.lineJoin = 'round';
  ctx.lineWidth = .32;
  ctx.strokeStyle = '#552349';
  ctx.stroke();
  ctx.fillStyle = '#ff9d22';
  ctx.fill();
  ctx.clip();
  ctx.fillStyle = '#ffea40';
  ctx.fillRect(-1, -1, 2, 1.28);
  ctx.fillStyle = '#fffbd6';
  ctx.beginPath();
  ctx.arc(-.16, -.19, .18, 0, TAU);
  ctx.fill();
  ctx.restore();
}

function dizzy(ctx, x, y, t) {
  ctx.save();
  ctx.translate(x, y + Math.sin(t * 9) * 3);
  ctx.rotate(Math.sin(t * 5) * .16);
  // The halo shrinks away during the last fraction of the recovery second.
  const size = Math.min(1, .55 + 6 * t, 5 * (STUN_SECONDS - t));
  ctx.scale(size, size);
  ctx.beginPath();
  ctx.ellipse(0, 0, 32, 9, 0, 0, TAU);
  ctx.lineWidth = 5;
  ctx.strokeStyle = '#66308cbf';
  ctx.stroke();
  ctx.lineWidth = 2;
  ctx.strokeStyle = '#fff7b2';
  ctx.stroke();
  for (let i = 0; i < 3; i++) {
    const angle = t * 6.2 + i * TAU / 3 + x * .014;
    star(ctx, Math.cos(angle) * 32, Math.sin(angle) * 9, 9 + 2 * Math.sin(angle), angle * .6);
  }
  ctx.restore();
}

export function drawSkyWind(ctx, age, cells) {
  ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
  if (!(age >= 0 && age < STUN_SECONDS)) return;
  ctx.save();
  ctx.scale(ctx.canvas.width / 960, ctx.canvas.height / 560);
  ctx.translate(30, 40);
  if (age < WIND_SECONDS) sweep(ctx, age);
  for (const [lane, col] of cells) dizzy(ctx, col * 100 + 50, lane * 100 + 5, age);
  ctx.restore();
}

export function showSkyWind(layer, canvas, rects, age, cells) {
  if (!rects || !(age >= 0 && age < STUN_SECONDS)) {
    canvas?.remove();
    return null;
  }
  const first = rects[0][0], last = rects[4][8];
  const w = (last.right - first.left) / 9, h = (last.bottom - first.top) / 5;
  if (!canvas) {
    canvas = document.createElement('canvas');
    canvas.setAttribute('aria-hidden', 'true');
    layer.appendChild(canvas);
  }
  canvas.style.cssText = `position:fixed;pointer-events:none;left:${first.left - .3 * w}px;top:${first.top - .4 * h}px;width:${9.6 * w}px;height:${5.6 * h}px`;
  const scale = Math.min(2, window.devicePixelRatio || 1);
  const width = Math.round(9.6 * w * scale), height = Math.round(5.6 * h * scale);
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }
  drawSkyWind(canvas.getContext('2d'), age, cells);
  return canvas;
}
