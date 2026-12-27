import { FLIGHT_SECONDS, planeX } from '../game/rainforestDrop.js';
import { beachCanvas } from './beachCanvas.js';

const ink = '#39283a', tau = Math.PI * 2;
const clamp = t => Math.max(0, Math.min(1, t));
const flightY = t => 67 + Math.sin(t * 5) * 9;

function oval(g, x, y, w, h, fill, stroke, angle = 0) {
  g.beginPath();
  g.ellipse(x, y, w, h, angle, 0, tau);
  if (fill) { g.fillStyle = fill; g.fill(); }
  if (stroke) { g.strokeStyle = stroke; g.stroke(); }
}

function line(g, x, y, endX, endY, color, width) {
  g.beginPath();
  g.moveTo(x, y);
  g.lineTo(endX, endY);
  g.strokeStyle = color;
  g.lineWidth = width;
  g.stroke();
}

// The airborne figure is visual only. At ground contact the game takes over.
export function drawExplorer(g, swing, walking = false) {
  g.lineWidth = 2.4;
  oval(g, 9, -28, 10, 14, '#754339', ink);
  for (const side of [-1, 1]) {
    const x = side * (8 + swing * 5);
    line(g, side * 5, -20, x, -5, ink, 9);
    line(g, side * 5, -20, x, -5, '#4a6d68', 5);
    g.lineWidth = 2;
    oval(g, x - 2, -4, 7.5, 4, '#975437', ink, side * swing * .28);
  }
  oval(g, 0, -28, 12, 14, '#e5aa52', ink);
  line(g, -9, -20, 9, -20, '#6c3330', 5);
  line(g, -3, -20, 1, -20, '#ffd151', 4);
  for (const side of [-1, 1]) {
    const x = walking ? -19 + side * swing * 9 : 18 * side;
    const y = walking ? -27 + side * swing * 3 : -42;
    line(g, side * 9, -32, x, y, ink, 8);
    line(g, side * 9, -32, x, y, '#62ad8f', 4);
    g.lineWidth = 2;
    oval(g, x, y, 4, 5, '#85c2a0', ink);
  }
  g.save();
  g.translate(-3, -49);
  g.rotate(swing * .12);
  oval(g, 0, 0, 18, 16, '#579c85', ink);
  oval(g, -3, -2, 15, 13, '#91d4aa');
  for (const x of [-10, 2]) {
    oval(g, x, -1, 5, 6.2, '#fff5ad', '#342d39');
    oval(g, x - 1.8, 0, 1.7, 2.7, '#352339');
  }
  oval(g, -4, 9, 7, 3.8, '#382738');
  g.fillStyle = '#fffad0';
  g.fillRect(-8, 6, 4, 3.5);
  g.fillRect(-2, 6, 3, 3);
  oval(g, 2, -13, 16, 11, '#d58b3b', ink);
  oval(g, 0, -16, 13, 7, '#ffe28d');
  line(g, -12, -13, 15, -13, '#b43328', 4);
  g.lineWidth = 2;
  oval(g, 0, -10, 23, 4, '#ffcb68', ink, -.05);
  g.restore();
}

function canopy(g, open) {
  g.save();
  g.translate(0, -44);
  g.scale(.16 + .84 * open, .24 + .76 * open);
  for (const x of [-43, -21, 21, 43]) line(g, Math.sign(x) * 18, 2, x, -41, '#4c3430', 1.5);
  const panels = ['#bd421e', '#ffce57', '#ed5722', '#ffde76', '#c94b22'];
  for (let i = 0; i < 5; i++) {
    const left = -45 + 18 * i, right = left + 18;
    g.beginPath();
    g.moveTo(left, -40);
    g.quadraticCurveTo(left * .9, -76, 0, -76);
    g.quadraticCurveTo(right * .9, -76, right, -40);
    g.quadraticCurveTo(left + 9, -49, left, -40);
    g.fillStyle = panels[i];
    g.strokeStyle = '#74371f';
    g.lineWidth = 1.8;
    g.fill(); g.stroke();
  }
  oval(g, -11, -67, 13, 3, '#fff3bdac', null, -.28);
  g.restore();
}

function jumper(g, drop, age) {
  const progress = clamp((age - drop.release) / (drop.land - drop.release));
  const x = 70 + (drop.col + .5) * 100, y = 90 + (drop.lane + .82) * 100;
  if (age > drop.land + .32 || age < drop.release - .55) return;
  g.save();
  g.translate(x, y);
  if (age >= drop.land) {
    const t = (age - drop.land) / .32;
    g.globalAlpha = 1 - t;
    for (let i = 0; i < 7; i++) {
      oval(g, (i - 3) * (5 + 12 * t), -Math.sin(t * 2.5) * (8 + i % 3 * 7),
        9 + 6 * t, 7 + 2 * t, '#ffebae');
    }
  } else {
    const pulse = 1 + .11 * Math.sin(age * 14);
    g.lineWidth = 3;
    oval(g, 0, 0, 31 * pulse, 11 * pulse, '#54312963', '#ffdf75');
    oval(g, 0, 0, 20 * pulse, 7 * pulse, '#fa611e66', '#fff4bd');
    if (age >= drop.release) {
      const open = clamp(progress * 4), swing = Math.sin(progress * 7 + drop.lane);
      const hatch = 70 + planeX(drop.release) * 100 + 36;
      const startY = flightY(drop.release) + 24;
      const drift = (hatch - x) * (1 - progress) ** 2 + 19 * swing * Math.sin(progress * Math.PI);
      // Pick up speed after the jump, then settle into a gentler glide.
      const descent = progress + .085 * Math.sin(progress * Math.PI) * open;
      g.translate(drift, (startY - y) * (1 - descent));
      g.rotate(swing * .13 * (1 - progress));
      g.scale(.38 + .62 * open, .38 + .62 * open);
      canopy(g, open);
      drawExplorer(g, swing);
    }
  }
  g.restore();
}

function aircraft(g, t, texture) {
  const x = 70 + planeX(t) * 100;
  if (x < -150 || x > 1200) return;
  g.save();
  g.translate(x, flightY(t));
  g.rotate(-.055 * Math.cos(t * 5));
  for (let i = 0; i < 5; i++) {
    const age = (t * 2.8 + i * .2) % 1;
    g.globalAlpha = (1 - age) * .52;
    oval(g, 85 + age * 160, 14 + Math.sin(i * 4) * 8, 10 + age * 21, 6 + age * 10, '#fff8cb');
  }
  g.globalAlpha = 1;
  if (texture) g.drawImage(texture, -120, -60, 240, 120);
  else {
    g.lineWidth = 4;
    oval(g, 75, -19, 14, 29, '#df5535', ink, .4);
    oval(g, -4, 2, 94, 24, '#ffbc2a', ink);
    oval(g, -40, -13, 32, 20, '#78dcef', ink);
    oval(g, -10, 4, 43, 12, '#239d87', ink, -.45);
  }
  g.globalAlpha = .32 + .16 * Math.sin(t * 53);
  g.lineWidth = 3;
  oval(g, -104, 9, 10, 30, '#cdefff', '#fff', -.16);
  g.restore();
}

export function drawAirdrops(g, flights, now, texture) {
  g.clearRect(0, 0, g.canvas.width, g.canvas.height);
  g.save();
  g.scale(g.canvas.width / 1040, g.canvas.height / 620);
  g.lineCap = 'round';
  for (const { start, drops } of flights) {
    const age = now - start;
    if (age < 0 || age >= FLIGHT_SECONDS) continue;
    for (const drop of drops) jumper(g, drop, age);
    aircraft(g, age, texture);
  }
  g.restore();
}

export function showAirdrops(layer, canvas, rects, flights, now, texture) {
  if (!rects || !flights?.length || !Number.isFinite(now)) {
    canvas?.remove();
    return null;
  }
  canvas = beachCanvas(layer, canvas, rects);
  drawAirdrops(canvas.getContext('2d'), flights, now, texture);
  return canvas;
}
