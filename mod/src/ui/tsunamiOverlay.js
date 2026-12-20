import { LANES } from '../match/economy.js';
import { SPLASH_SECONDS, SWEEP_SECONDS, TSUNAMI_SECONDS, tsunamiFront } from '../game/beach.js';

const TAU = Math.PI * 2;
const ink = '#133168';
const shapes = new Map();

// Curves are in hundredths of a tile. Cache only static paths, leaving
// scale, spray trajectories and moving reflections on the playback clock.
function shape(ctx, d, paint, stroke, width = 3) {
  if (!shapes.has(d)) shapes.set(d, new Path2D(d));
  const path = shapes.get(d);
  ctx.fillStyle = paint;
  ctx.fill(path);
  if (stroke) {
    ctx.strokeStyle = stroke;
    ctx.lineWidth = width;
    ctx.stroke(path);
  }
}

function oval(ctx, x, y, rx, ry, paint, stroke, width = 2) {
  ctx.beginPath();
  ctx.ellipse(x, y, rx, ry, 0, 0, TAU);
  ctx.fillStyle = paint;
  ctx.fill();
  if (stroke) {
    ctx.lineWidth = width;
    ctx.strokeStyle = stroke;
    ctx.stroke();
  }
}

function droplet(ctx, x, y, r, angle) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
  ctx.scale(r, r);
  shape(ctx, 'M0 -1.9 Q1.8 .3 .6 1 Q0 1.4 -.6 1 Q-1.8 .3 0 -1.9Z', '#63eeff', '#155595', .29);
  oval(ctx, -.32, .25, .24, .45, 'white');
  ctx.restore();
}

function breaker(ctx, x, lane, t) {
  const phase = t * 7 + lane * 2.4;
  const bob = Math.sin(phase);
  ctx.save();
  ctx.translate(x + 9 * bob, lane * 100 + 52 + 4 * Math.cos(phase));
  ctx.scale(1.09 + .13 * Math.cos(phase), 1.04 + .11 * bob);
  ctx.transform(1, 0, .12 * Math.cos(phase), 1, 0, 0);

  // Trailing sheet and fast, narrow ripples expose the lawn again.
  const trail = ctx.createLinearGradient(60, 0, 335, 0);
  trail.addColorStop(0, '#006cccdf');
  trail.addColorStop(.55, '#13cff97a');
  trail.addColorStop(1, '#60fff700');
  shape(ctx, 'M30 38 L100 -75 Q202 -43 355 -55 Q298 -42 265 -21 L357 -23 Q300 4 228 6 L344 27 Q145 68 30 38Z', trail);
  for (let i = 0; i < 10; i++) {
    const p = (i * .37 + t * 1.2) % 1;
    oval(ctx, 306 - 180 * p, -40 + (i * 31) % 85, 26 * Math.sin(p * Math.PI), 1.7,
      i % 2 ? '#ebffffaa' : '#75f6ffa8');
  }
  oval(ctx, 102, 36, 116, 13, '#08427775');

  // Deep barrel, turquoise shoulder and folded rim of the breaking wave.
  const body = ctx.createLinearGradient(66, -102, 86, 46);
  body.addColorStop(0, '#74ffdc');
  body.addColorStop(.24, '#0cd6cd');
  body.addColorStop(.5, '#008ae0');
  body.addColorStop(.78, '#044eb0');
  body.addColorStop(1, '#2ee4ff');
  shape(ctx, 'M-5 39 C53 23 91 -24 48 -41 C12 -54 2 -9 35 -18 C18 9 -24 -17 -6 -58 C12 -104 86 -125 145 -81 C199 -41 175 10 249 21 Q213 39 149 38 Q160 43 171 43 Q100 54 -5 39Z', body, ink, 4);
  shape(ctx, 'M17 -56 Q95 -79 120 -15 Q111 -32 88 -35 Q112 2 53 22 Q78 -5 62 -30 Q44 -57 17 -40Z', '#06377f');
  shape(ctx, 'M0 -50 Q41 -103 99 -66 Q87 -78 77 -79 C139 -76 149 -10 203 8 Q159 -2 143 -19 Q155 3 173 12 C102 -8 118 -68 46 -63 Q34 -62 0 -50Z', '#38f2d1');
  shape(ctx, 'M39 29 Q106 2 82 -42 Q105 -30 105 -9 Q113 -27 104 -39 Q156 12 65 33 Q86 22 93 11Z', '#03cfff');
  shape(ctx, 'M107 -64 Q139 -43 143 -18 Q133 -38 111 -45 L124 -41Z M81 21 Q111 -1 112 -12 Q114 6 100 15Z M145 -67 Q170 -51 175 -24 Q158 -58 145 -54Z', '#d2fff9');

  // Reflections travel down the face of the swell.
  for (let i = 0; i < 3; i++) {
    const p = (t * 1.5 + lane * .28 + i / 3) % 1;
    ctx.save();
    ctx.translate(91 + 87 * p, -69 + 75 * p * p);
    const r = Math.sin(Math.PI * p);
    ctx.scale(r, r);
    shape(ctx, 'M-7 0 Q0 -1 0 -11 Q1 0 8 0 Q0 1 0 11 Q-1 0 -7 0Z', '#fff');
    ctx.restore();
  }

  // The overhanging foam rocks separately from the barrel.
  ctx.save();
  ctx.translate(-4 * bob, 2 * bob);
  shape(ctx, 'M-10 -49 Q-19 -75 6 -77 Q2 -92 30 -94 Q44 -118 72 -106 Q94 -120 118 -96 Q148 -97 164 -67 Q141 -78 127 -72 Q103 -90 89 -77 Q99 -65 74 -64 Q51 -76 38 -60 Q39 -51 20 -49 Q4 -39 17 -24 Q28 -10 38 -26 Q55 -22 41 -6 Q28 9 9 -4 Q-11 -1 -9 -20 Q-24 -29 -10 -49Z', '#b3eaff', ink, 3.7);
  shape(ctx, 'M-11 -33 Q-21 -40 -3 -54 Q-10 -73 15 -72 Q11 -87 37 -87 Q49 -108 69 -99 Q94 -113 116 -89 Q139 -91 149 -78 Q125 -89 105 -82 L112 -87 Q87 -92 68 -78 Q74 -69 59 -72 Q26 -78 14 -56 Q5 -59 2 -31 L-2 -38 Q-4 -14 9 -10 Q-7 -11 -11 -33Z', '#f7ffff');
  shape(ctx, 'M41 -87 Q56 -99 75 -91 Q59 -90 44 -79Z M9 -12 Q21 0 31 -9 Q38 -13 34 -19 Q44 -14 32 -5 Q19 2 9 -12Z', '#85c9fc');
  shape(ctx, 'M16 -20 C6 -32 19 -49 35 -44 Q49 -41 49 -33 Q43 -40 32 -35 Q23 -33 23 -25 Q36 -31 37 -21 Q30 -11 16 -20Z', '#84f5fa');
  for (let i = 0; i < 13; i++) {
    const p = (i * .37 + lane * .23 + t * .95) % 1;
    const dx = 130 - p * 153;
    const dy = -92 + (p - .37) ** 2 * 127 + 8 * Math.sin(phase + i);
    const r = (3 + i % 5) * Math.sin(p * Math.PI);
    oval(ctx, dx, dy, r * 1.16, r, '#f7ffff');
  }
  ctx.restore();

  shape(ctx, 'M-26 42 Q-11 27 4 29 Q6 15 26 22 Q30 11 50 16 Q47 24 34 29 Q91 21 120 24 Q140 6 157 16 Q174 2 195 22 Q222 13 241 31 Q216 29 198 40 Q162 50 110 40 Q53 53 -26 42Z', '#a9e7ff', '#125494', 3);
  shape(ctx, 'M-17 39 Q-4 28 10 34 Q12 19 27 26 Q32 16 43 18 L26 35 Q105 20 123 29 Q136 11 158 22 Q170 6 189 26 Q213 17 230 29 Q194 26 166 37 Q168 32 180 26 Q163 27 139 36 Q109 29 71 39 Q88 34 -17 39Z', '#fff');
  for (let i = 0; i < 12; i++) {
    const p = (t * (1.47 + .08 * (i % 4)) + i * .618 + lane * .27) % 1;
    const high = i % 3 !== 0;
    const dx = (high ? 20 + (i * 43) % 103 : 21) - (55 + i * 5) * p;
    const dy = (high ? -86 : 23) - 104 * p + (145 + 9 * i) * p * p;
    droplet(ctx, dx, dy, (3 + i % 5) * Math.sin(Math.PI * p), 1.56 - Math.atan2((290 + 18 * i) * p - 104, 75));
  }
  ctx.restore();
}

function sinking(ctx, p, phase) {
  // A hand rises out of the undertow, sinks wrist first, then bubbles pop.
  const rx = 36 + 8 * Math.sin(p * 13 + phase);
  oval(ctx, 0, 0, rx, 12, '#083f82ce', '#b5feff', 3);
  oval(ctx, 3, 1, rx * .65, 7, '#0b315a', '#268dcd');
  ctx.save();
  ctx.beginPath();
  ctx.rect(-66, -112, 132, 117);
  ctx.clip();
  ctx.translate(0, 16 - 48 * Math.sin(Math.min(1, p * 1.32) * Math.PI) + 52 * p * p);
  ctx.rotate(-.18 + .45 * Math.sin(p * 12 + phase));
  shape(ctx, 'M-9 32 L-10 8 Q-20 1 -21 -10 Q-29 -24 -21 -22 L-12 -14 L-17 -33 Q-16 -40 -10 -36 L-3 -21 L-2 -41 Q2 -47 7 -41 L6 -19 L14 -34 Q23 -37 21 -28 L13 -11 Q21 -21 26 -16 Q30 -11 21 -5 L10 9 L9 32Z', '#8cc89d', '#173447', 3.5);
  shape(ctx, 'M-9 -9 Q1 -12 9 -6 L19 -14 L10 3 L4 6 L5 25 L-6 25 L-6 6 Q-14 1 -16 -7Z', '#439a86');
  shape(ctx, 'M-13 33 L-14 15 L-6 18 L1 12 L5 17 L13 14 L14 33Z', '#b75d49', '#203d4f');
  ctx.restore();
  oval(ctx, 0, 6, rx * .74, 3, '#75faff');
  for (let i = 0; i < 9; i++) {
    const q = (p * 1.25 + i * .39 + phase) % 1;
    const x = (i % 2 ? 1 : -1) * (18 + i * 2) + 5 * Math.sin(12 * q + i);
    const r = (5 + i % 5) * Math.sin(Math.PI * q);
    oval(ctx, x, -q * 82, r, r, '#57def3ad', '#efffff', 1.8);
    oval(ctx, x - r * .3, -q * 82 - r * .4, .3 * r, .24 * r, 'white');
  }
}

function uprooted(ctx, p, phase) {
  const q = Math.min(1, p * 1.35);
  ctx.save();
  ctx.globalAlpha *= 1 - q;
  ctx.scale(.4 + q, .4 + q);
  shape(ctx, 'M-49 -33 L-18 -23 L-26 -57 L-7 -39 L4 -81 L12 -36 L38 -56 L27 -25 L51 -28 L22 0 L-28 0Z', '#fff8a0', '#ffbc40');
  ctx.restore();
  for (let i = 0; i < 7; i++) {
    ctx.save();
    const x = (i - 3) * 30 * p - 30 * p * p;
    const y = -12 - (245 + (i * 49 + phase * 181) % 130) * p + 325 * p * p;
    ctx.translate(x, y);
    ctx.rotate(i * 2.1 + phase + p * (i % 2 ? 7 : -9));
    const s = (1 - p * p) * (.8 + i % 3 * .2);
    ctx.scale(s, s);
    shape(ctx, 'M-13 3 Q-7 -13 17 -9 Q11 13 -9 9Z', i % 2 ? '#96ed38' : '#52cc57', '#135538', 3);
    shape(ctx, 'M-13 8 Q-3 -1 12 -6 L-8 7Z', '#edff7a');
    ctx.restore();
    oval(ctx, -x * .63, y * .72, 3, 4, '#ffdf62', '#944c20', 1.6);
  }
}

function impact(ctx, lane, x, kind, p) {
  if (!(p >= 0 && p < 1)) return;
  ctx.save();
  ctx.translate(50 + 100 * x, 77 + 100 * lane);
  ctx.globalAlpha *= Math.min(1, (1 - p) * 3.3);
  oval(ctx, 0, 0, 20 + 45 * p, 8 + 12 * p, '#1acaff73', '#edffff', 3);
  const phase = lane * 1.83 + (x + .5) * .63;
  if (kind === 'plant') uprooted(ctx, p, phase);
  else sinking(ctx, p, phase);
  const q = p * 1.7;
  for (let i = 0; q < 1 && i < 8; i++) {
    const side = i % 2 ? 1 : -1;
    droplet(ctx, side * (10 + (47 + i * 5) * q), (q * q - q) * (i * 25 + 104),
      (1 - q) * (5 + i % 4), side * (q * 2 - 2.6));
  }
  ctx.restore();
}

export function drawTsunamis(ctx, waves, now) {
  const { width, height } = ctx.canvas;
  ctx.clearRect(0, 0, width, height);
  ctx.save();
  ctx.scale(width / 1040, height / 620);
  ctx.translate(70, 90);
  ctx.lineJoin = 'round';
  for (const { start, hits } of waves) {
    const age = now - start;
    if (!(age >= 0 && age < TSUNAMI_SECONDS)) continue;
    if (age < SWEEP_SECONDS + .65) {
      ctx.save();
      ctx.globalAlpha = Math.min(1, age * 8, (SWEEP_SECONDS + .65 - age) * 2.6);
      const x = 50 + 100 * tsunamiFront(age);
      for (let lane = 0; lane < LANES; lane++) breaker(ctx, x, lane, age);
      ctx.restore();
    }
    for (const [time, lane, x, kind] of hits) impact(ctx, lane, x, kind, (age - time) / SPLASH_SECONDS);
  }
  ctx.restore();
}

export function showTsunamis(layer, canvas, rects, waves, now) {
  if (!rects || !waves?.length || !Number.isFinite(now)) {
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
  canvas.style.cssText = `position:fixed;pointer-events:none;left:${first.left - .7 * w}px;top:${first.top - .9 * h}px;width:${10.4 * w}px;height:${6.2 * h}px`;
  const scale = Math.min(2, window.devicePixelRatio || 1);
  const width = Math.round(10.4 * w * scale), height = Math.round(6.2 * h * scale);
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }
  drawTsunamis(canvas.getContext('2d'), waves, now);
  return canvas;
}
