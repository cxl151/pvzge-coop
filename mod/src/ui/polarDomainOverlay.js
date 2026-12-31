import { POLAR_SECONDS } from '../game/polarDomain.js';

const TAU = Math.PI * 2;
const W = 900, H = 500, PAD = 35;
const clamp = v => Math.max(0, Math.min(1, v));
const phase = i => (Math.sin(i * 246.27 + .1) * 1024 + 1024) % 1;

// Match the status strip and the card to the board clock, including during
// pause, reconnect and a test-mode recast.
export function polarStatus(seconds) {
  if (!(seconds > 0)) return '';
  const percent = 100 * seconds / POLAR_SECONDS;
  return `<div class="crisis polar${seconds <= 3 ? ' ending' : ''}" role="timer">
    <span aria-hidden="true">❄</span> 极寒领域 · ${seconds} 秒<i style="width:${percent}%"></i></div>`;
}

function polygon(ctx, color, ...points) {
  ctx.beginPath();
  ctx.moveTo(points[0], points[1]);
  for (let i = 2; i < points.length; i += 2) ctx.lineTo(points[i], points[i + 1]);
  ctx.closePath();
  ctx.fillStyle = color;
  ctx.fill();
}

// A dark silhouette, two refracting facets and a white cap keep the crystal
// tips legible against both bright snow and dark terrain.
function shard(ctx, x, y, angle, size) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
  ctx.scale(size, size);
  polygon(ctx, '#123b80', -13, 2, -10, -27, 3, -48, 13, -28, 10, 1, -2, 6);
  polygon(ctx, '#63f9ff', -11, 0, -8, -26, 3, -43, 1, -19, -2, 3);
  polygon(ctx, '#1291f7', -2, 3, 1, -19, 3, -43, 11, -27, 8, -1);
  polygon(ctx, '#e6ffff', -8, -26, 3, -43, 1, -19);
  polygon(ctx, '#99eaff', 1, -19, 3, -43, 11, -27);
  polygon(ctx, '#2852d6', -2, 3, 8, -13, 8, -1);
  polygon(ctx, '#fff', -8, -26, -6, -24, -9, -5);
  ctx.restore();
}

function rim(ctx, length, seed) {
  const frost = ctx.createLinearGradient(0, -12, 0, 73);
  frost.addColorStop(0, '#1398ff00');
  frost.addColorStop(.18, '#32d9ff80');
  frost.addColorStop(.44, '#228bff35');
  frost.addColorStop(1, '#3935e500');
  ctx.fillStyle = frost;
  ctx.fillRect(0, -12, length, 85);
  ctx.strokeStyle = '#ccffffbf';
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  ctx.moveTo(0, 0);
  for (let i = 0; i < length / 25; i++) ctx.lineTo((i + 1) * 25, phase(i + seed) * 4 - 2);
  ctx.stroke();
  for (let i = 0; i < length / 20; i++) {
    const n = phase(seed + i);
    if (n < .29) continue;
    const x = i * 20, y = phase(i + 19) * 12 + 3;
    polygon(ctx, '#8dfbffb0', x, -1, x + 14, -1, x + 10, y);
    polygon(ctx, '#efffffdf', x, -1, x + 6, 1, x + 10, y);
  }
}

function frozenFrame(ctx) {
  const glow = ctx.createRadialGradient(W / 2, H / 2, 30, W / 2, H / 2, 540);
  glow.addColorStop(0, '#54dfff10');
  glow.addColorStop(.72, '#318aff23');
  glow.addColorStop(1, '#5637e477');
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, W, H);
  for (let i = 0; i < 4; i++) {
    ctx.save();
    ctx.translate(i === 1 || i === 2 ? W : 0, i > 1 ? H : 0);
    ctx.rotate(i * Math.PI / 2);
    rim(ctx, i % 2 ? H : W, 41 * i);
    ctx.restore();
  }
  for (const x of [0, W]) for (const y of [0, H]) {
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(x ? -1 : 1, y ? 1 : -1);
    shard(ctx, 0, 4, 1.47, 1.12);
    shard(ctx, 0, 2, -.28, 1.19);
    shard(ctx, -2, 6, .48, .93);
    shard(ctx, -5, 7, -.99, .61);
    ctx.restore();
  }
}

function flake(ctx, x, y, r, angle) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
  ctx.scale(r, r);
  ctx.beginPath();
  for (let i = 0; i < 6; i++) {
    ctx.moveTo(0, 0); ctx.lineTo(0, -1);
    ctx.moveTo(-.25, -.82); ctx.lineTo(0, -.55); ctx.lineTo(.25, -.82);
    ctx.rotate(TAU / 6);
  }
  ctx.strokeStyle = '#eaffff';
  ctx.lineCap = 'round';
  ctx.lineWidth = .16;
  ctx.stroke();
  ctx.restore();
}

function drawWeather(ctx, age, still) {
  if (!still && age < .95) {
    const p = age / .95;
    const r = 12 + 536 * (1 - (1 - p) ** 2);
    ctx.save();
    ctx.globalAlpha *= (1 - p) ** 1.5;
    ctx.translate(W / 2, H / 2);
    ctx.scale(1, .62);
    const ring = ctx.createRadialGradient(0, 0, r * .55, 0, 0, r);
    ring.addColorStop(0, '#6bfaff00');
    ring.addColorStop(.88, '#50edffaa');
    ring.addColorStop(1, '#e7ffff');
    ctx.fillStyle = ring;
    ctx.beginPath();
    ctx.arc(0, 0, r, 0, TAU);
    ctx.fill();
    for (let i = 0; i < 12; i++) {
      ctx.rotate(TAU / 12);
      flake(ctx, 0, -r, 12, p);
    }
    ctx.restore();
  }
  // Derive every flake from elapsed game time so seeking never spawns a burst.
  const t = still ? 0 : age;
  const opacity = ctx.globalAlpha;
  for (let i = 0; i < 96; i++) {
    const speed = 22 + phase(i + 7) * 43;
    const x = (phase(i) * W + W * 2 - t * speed * .83 + 8 * Math.sin(i + t * 2)) % W;
    const y = (phase(i + 37) * H + t * speed) % H;
    const size = 1 + phase(i + 79) * 1.7;
    ctx.globalAlpha = opacity * (.33 + .36 * (1 + Math.sin(t * 2.2 + i)) / 2);
    if (i % 6 === 0) flake(ctx, x, y, 4 + size * 1.9, t * .55 + i);
    else {
      ctx.fillStyle = '#f1ffff';
      ctx.beginPath();
      ctx.arc(x, y, size, 0, TAU);
      ctx.fill();
    }
  }
  for (let i = 0; i < 22; i++) {
    const x = phase(i + 12) * W, y = i % 2 ? 4 : H - 4;
    const r = 3 + 7 * Math.max(0, Math.sin(3 * t + 3.4 * i)) ** 4;
    ctx.globalAlpha = opacity * r / 10;
    polygon(ctx, '#fff', x, y - r, x + 2, y - 1, x + r, y, x + 2, y + 1,
      x, y + r, x - 2, y + 1, x - r, y, x - 2, y - 1);
  }
}

export class PolarDomainOverlay {
  constructor(layer) {
    this.rim = document.createElement('canvas');
    this.rim.width = W + PAD * 2;
    this.rim.height = H + PAD * 2;
    const ctx = this.rim.getContext('2d');
    ctx.translate(PAD, PAD);
    frozenFrame(ctx);
    this.canvas = this.rim.cloneNode();
    this.canvas.style.cssText = 'position:fixed;pointer-events:none';
    this.canvas.setAttribute('aria-hidden', 'true');
    layer.prepend(this.canvas);
  }

  render(rects, left, still = false) {
    const a = rects?.[0]?.[0], b = rects?.[4]?.[8];
    const canvas = this.canvas;
    if (!a || !b || !(left > 0)) { canvas.hidden = true; return; }
    canvas.hidden = false;
    const sx = (b.right - a.left) / W, sy = (b.bottom - a.top) / H;
    const bounds = [a.left - PAD * sx, a.top - PAD * sy, canvas.width * sx, canvas.height * sy].map(Math.round).join(',');
    if (this.bounds !== bounds) {
      this.bounds = bounds;
      Object.assign(canvas.style, { left: (a.left - PAD * sx) + 'px', top: (a.top - PAD * sy) + 'px',
        width: canvas.width * sx + 'px', height: canvas.height * sy + 'px' });
    }
    const age = Math.max(0, POLAR_SECONDS - left);
    const frame = still ? -1 : Math.floor(age * 30);
    if (frame === this.frame) return;
    this.frame = frame;
    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.save();
    ctx.globalAlpha = still ? 1 : Math.min(clamp(.3 + age * 1.8), clamp(left * 2));
    ctx.drawImage(this.rim, 0, 0);
    ctx.translate(PAD, PAD);
    drawWeather(ctx, age, still);
    ctx.restore();
  }

  clear() { this.canvas.remove(); }
}
