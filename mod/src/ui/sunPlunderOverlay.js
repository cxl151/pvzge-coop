import { beachCanvas } from './beachCanvas.js';
import { IDOL_CAP, IDOL_HP, IDOL_SECONDS, FLIGHT_SECONDS, FADE_SECONDS } from '../../../shared/sunPlunder.js';

const clamp = n => Math.max(0, Math.min(1, n));
const tau = 2 * Math.PI;

function glow(g, x, y, radius, color) {
  const halo = g.createRadialGradient(x, y, 0, x, y, radius);
  halo.addColorStop(0, color);
  halo.addColorStop(1, '#ffbc1700');
  g.fillStyle = halo;
  g.fillRect(x - radius, y - radius, radius * 2, radius * 2);
}

function sun(g, x, y, r) {
  g.beginPath();
  for (let i = 0; i < 24; i++) {
    const a = i * tau / 24, size = r * (i % 2 ? .68 : 1);
    g.lineTo(x + Math.cos(a) * size, y + Math.sin(a) * size);
  }
  g.closePath();
  g.strokeStyle = '#c56013';
  g.lineWidth = r * .1;
  g.stroke();
  g.fillStyle = '#ffe050';
  g.fill();
  g.beginPath();
  g.arc(x, y, r * .48, 0, tau);
  g.fillStyle = '#fffcb0';
  g.fill();
}

function beam(g, flight, now, tx, ty) {
  const t = (now - flight.start) / FLIGHT_SECONDS;
  if (t < 0 || t >= 1) return;
  const x = (flight.x + .5) * 100, y = Math.max(-65, (flight.y + .5) * 100);
  const k = t * t * (3 - 2 * t);
  g.save();
  g.globalAlpha = clamp(4 * (1 - t));
  for (const [width, color] of [[10, '#ff970038'], [4, '#ffbd35b0'], [1.5, '#fffaba']]) {
    g.beginPath();
    g.moveTo(x, y);
    g.lineTo(tx, ty);
    g.lineWidth = width;
    g.strokeStyle = color;
    g.stroke();
  }
  const px = x + k * (tx - x), py = y + k * (ty - y);
  glow(g, px, py, 37, '#ffffae');
  sun(g, px, py, 19 - 9 * k);
  g.restore();
}

function burst(g, t, broken, texture) {
  g.save();
  g.globalAlpha = clamp((1 - t) * 2);
  if (broken && texture) {
    // Separate rotating fragments of the actual statue.
    for (let i = 0; i < 12; i++) {
      const c = i % 3, r = Math.floor(i / 3), dx = texture.width / 3, dy = texture.height / 4;
      g.save();
      g.translate((c - 1) * (30 + 44 * t) + 14 * Math.sin(i * 8) * t,
        -94 + r * 27 - (95 + 30 * Math.cos(i * 5)) * t + 240 * t * t);
      g.rotate((i % 2 ? 1 : -1) * (2 + i % 5) * t);
      g.drawImage(texture, c * dx, r * dy, dx, dy, -15, -13.5, 30, 27);
      g.restore();
    }
  } else if (texture) {
    g.globalAlpha *= 1 - t;
    g.drawImage(texture, -45, -108 - t * 22, 90, 108);
  }
  glow(g, 0, -56, 75, '#fff49d');
  g.restore();
}

function sand(g, t) {
  if (t < 0 || t >= 1) return;
  g.save();
  g.globalAlpha = .85 * (1 - t);
  for (let i = 0; i < 24; i++) {
    g.fillStyle = ['#ffdb70', '#a85b21', '#fff6bc'][i % 3];
    g.beginPath();
    g.arc((i % 2 ? -1 : 1) * (23 + (i + 28) * t), -4 - (20 + i * 3) * t * (1 - t),
      1 + i % 5, 0, tau);
    g.fill();
  }
  g.restore();
}

// The same lawn-relative coordinates are used by both sides and the preview.
export function drawSunIdol(g, idol, now, texture) {
  const { lane, col, hp, stored, start, end, flights } = idol;
  const age = now - start, elapsed = end == null ? null : now - end;
  if (age < 0 || elapsed >= FADE_SECONDS) return;
  const x = (col + .5) * 100, y = (lane + .77) * 100;
  const rise = (1 - clamp(age / .55)) ** 3 * 108;
  const disk = -96 + rise;
  if (end == null) for (const flight of flights) beam(g, flight, now, x - 4, y + disk);
  g.save();
  g.translate(x, y);
  g.textAlign = 'center';
  g.font = '900 16px "Microsoft YaHei",sans-serif';
  g.lineJoin = 'round';
  if (elapsed != null) {
    const t = clamp(elapsed / FADE_SECONDS);
    burst(g, t, !hp, texture);
    sand(g, t);
    g.globalAlpha = clamp((1 - t) * 3);
    g.lineWidth = 4;
    g.strokeStyle = '#4e260d';
    g.fillStyle = '#fff4a2';
    const text = (hp ? '脑子 +' : '掉落阳光 ') + stored;
    g.strokeText(text, 0, -94 - t * 24);
    g.fillText(text, 0, -94 - t * 24);
  } else {
    g.fillStyle = '#5f331a60';
    g.beginPath();
    g.ellipse(0, -2, 38, 9, 0, 0, tau);
    g.fill();
    g.save();
    g.beginPath();
    g.rect(-65, -165, 130, 165);
    g.clip();
    const charge = stored / IDOL_CAP;
    glow(g, -4, disk, 20 + 39 * charge, '#ffd128');
    if (texture) g.drawImage(texture, -45, rise - 108, 90, 108);
    else sun(g, 0, -46 + rise, 40);
    g.globalAlpha = charge * (.83 + .17 * Math.sin(age * 7));
    glow(g, -4, disk, 32, '#fffccd');
    g.restore();
    sand(g, age / .7);
    g.fillStyle = '#422014f2';
    g.beginPath();
    g.roundRect(-44, -2, 88, 27, 7);
    g.fill();
    g.fillStyle = hp > IDOL_HP / 3 ? '#91e34b' : '#ff6334';
    g.fillRect(-39, 1, 78 * hp / IDOL_HP, 4);
    sun(g, -34, 15, 8);
    g.fillStyle = '#fff288';
    g.fillText(String(stored), -10, 21);
    g.fillStyle = '#fff';
    g.fillText(Math.max(0, Math.ceil(IDOL_SECONDS - age)) + 's', 23, 21);
  }
  g.restore();
}

export function showSunIdol(layer, canvas, rects, idol, now, texture) {
  if (!rects || !idol || !Number.isFinite(now) || (idol.end != null && now - idol.end >= FADE_SECONDS)) {
    canvas?.remove();
    return null;
  }
  canvas = beachCanvas(layer, canvas, rects);
  const g = canvas.getContext('2d');
  g.clearRect(0, 0, canvas.width, canvas.height);
  g.save();
  g.scale(canvas.width / 1040, canvas.height / 620);
  g.translate(70, 90);
  drawSunIdol(g, idol, now, texture);
  g.restore();
  return canvas;
}
