import { CART_HP, CART_START, CART_SEATS, cartX } from '../game/minecart.js';
import { beachCanvas } from './beachCanvas.js';

const tau = Math.PI * 2;
const clamp = v => Math.max(0, Math.min(1, v));
const ink = '#38221d';

function ellipse(g, x, y, rx, ry, fill) {
  g.fillStyle = fill;
  g.beginPath();
  g.ellipse(x, y, rx, ry, 0, 0, tau);
  g.fill();
}

function bar(g, x, y, w, h, color) {
  g.fillStyle = color;
  g.fillRect(x, y, w, h);
}

// Track sits between the feet and the row boundary. Drop the sleepers in
// sequence and pull the rails back into the dust when the cart is gone.
function track(g, age, end) {
  const left = 900 - 800 * clamp(age / .58) + 800 * clamp(end / .55);
  if (left >= 900) return;
  g.save();
  g.globalAlpha = .93 * (1 - clamp(end / .45));
  for (let x = 883; x >= left; x -= 33) {
    const y = -11 * (1 - clamp((x - left) / 82));
    bar(g, x - 7, y - 13, 14, 21, ink);
    bar(g, x - 5, y - 12, 10, 17, '#a7602e');
    bar(g, x - 4, y - 12, 3, 16, '#dc9652');
  }
  for (const y of [-9, 1]) {
    bar(g, left, y, 900 - left, 5, '#37292b');
    bar(g, left, y + 1, 900 - left, 2, '#aab1bb');
    bar(g, left, y, 900 - left, 1, '#fff2ca');
    for (let x = 883; x >= left; x -= 33) bar(g, x - 2, y + 1, 4, 2, '#63504a');
  }
  g.restore();
}

function spark(g, x, y, r) {
  g.beginPath();
  for (let i = 0; i < 8; i++) {
    const a = i * tau / 8, s = i % 2 ? .3 * r : r;
    g.lineTo(x + Math.cos(a) * s, y + Math.sin(a) * s);
  }
  g.closePath();
  g.fillStyle = '#fff7a5';
  g.strokeStyle = '#ee861a';
  g.lineWidth = 1.5;
  g.stroke();
  g.fill();
}

function trail(g, age) {
  g.save();
  for (let i = 0; i < 10; i++) {
    const t = (age * 1.8 + .73 * i) % 1;
    if (t > age * 1.8) continue;
    g.globalAlpha = .58 * (1 - t);
    ellipse(g, 26 + (62 + i * 3) * t, -4 - (i % 4 + 1) * t * 9,
      7 + t * 15, 5 + t * 10, i % 2 ? '#f5c070' : '#ffe1aa');
  }
  for (let i = 0; i < 9; i++) {
    const t = (age * 3 + .37 * i) % 1;
    g.globalAlpha = 1 - t;
    spark(g, (i % 2 ? 30 : -13) + 56 * t, -3 - (40 + i * 6) * t * (1 - t), 3 + i % 3);
  }
  g.restore();
}

// Wheel centres and radius measured in the original 1511 x 1041 transparent sprite.
function wheel(g, texture, x, y, angle, radius) {
  g.save();
  g.translate(x, y);
  g.rotate(angle);
  g.beginPath();
  g.arc(0, 0, radius, 0, tau);
  g.clip();
  g.drawImage(texture, 425, 722, 306, 306, -radius, -radius, radius * 2, radius * 2);
  g.restore();
}

function vehicle(g, c, x, age, now, texture) {
  const w = 119, h = w * 1041 / 1511;
  const roll = (x - CART_START) * 100 / 12;
  const hit = c.hit == null ? 0 : clamp(1 - (now - c.hit) / .18);
  ellipse(g, 0, 0, 58, 7, '#30170f66');
  g.save();
  g.translate(hit * 4, -Math.abs(Math.sin(roll * 1.8)) * 2 - 12 * (1 - clamp(age * 5)) ** 2);
  g.rotate(.022 * Math.sin(roll) + .04 * hit);
  if (texture) {
    g.drawImage(texture, -w / 2, -h, w, h);
    for (const u of [578, 1150]) wheel(g, texture, w * (u / 1511 - .5), -h * 166 / 1041, roll, 12);
  } else {
    bar(g, -50, -66, 100, 51, ink);
    for (let i = 0; i < 3; i++) bar(g, -46, -62 + i * 15, 92, 13, '#ce7e38');
    for (const dx of [-26, 26]) ellipse(g, dx, -13, 13, 13, '#41383d');
  }
  if (hit) spark(g, -49, -39, 22 * hit);
  g.restore();
  // Readable even against a full load of riders.
  bar(g, -39, -35, 84, 10, ink);
  bar(g, -37, -33, 43 * c.hp / CART_HP, 6, c.hp <= 400 ? '#ff6a42' : '#92ef58');
  for (let i = 0; i < CART_SEATS; i++) {
    ellipse(g, 13 + i * 9, -30, 3.2, 3.2, i < c.count ? '#ffe767' : '#81716a');
  }
}

function burst(g, c, elapsed, texture) {
  const t = clamp(elapsed / .78);
  const crash = c.finish !== 'stop';
  if (crash && t < .24) {
    g.save();
    g.globalAlpha = 1 - t / .24;
    for (let i = 0; i < 2; i++) {
      spark(g, c.finish === 'impact' ? -44 : 0, -38, 46 + t * 186);
      g.rotate(.39);
    }
    g.restore();
  }
  g.save();
  g.globalAlpha = 1 - t * t;
  for (let i = 0; i < 10; i++) {
    const dx = (i - 4.5) * (6 + t * 20);
    ellipse(g, dx, -6 - (i % 3) * 12 * t, 14 + 16 * t, 9 + 9 * t, '#f6cb86a1');
  }
  for (let i = 0; i < (crash ? 18 : 9); i++) {
    const vx = Math.sin(i * 8.51), a = t * (6 + i);
    g.save();
    g.translate(vx * (18 + (crash ? 113 : 65) * t), -31 + t * 41 - (192 + i % 5 * 51) * t * (1 - t));
    if (i < 2) {
      if (texture) wheel(g, texture, 0, 0, a * (i ? 1 : -1), 12);
    } else if (i % 3 === 0) {
      g.rotate(a);
      bar(g, -14, -5, 28, 10, ink);
      bar(g, -13, -4, 26, 7, '#ba6031');
      bar(g, -11, -4, 19, 2, '#feae5c');
      bar(g, 7, -1, 3, 3, '#534455');
    } else {
      g.rotate(vx * .6);
      g.scale(.22 + .78 * Math.abs(Math.cos(a)), 1);
      ellipse(g, 0, 0, 7, 8, '#924111');
      ellipse(g, 0, -1, 5.8, 6.3, '#ffce28');
      ellipse(g, 0, -1, 4, 4.8, '#e48813');
      bar(g, -1, -5, 2, 7, '#fff084');
      if (i % 2) spark(g, 4, -5, 4);
    }
    g.restore();
  }
  g.restore();
  if (c.finish === 'broken' && c.count) {
    for (let i = 0; i < 3; i++) {
      const a = elapsed * 9 + i * tau / 3;
      spark(g, Math.cos(a) * 26, -107 + 7 * Math.sin(a), 8);
    }
  }
}

export function drawMinecarts(g, carts, now, texture) {
  g.clearRect(0, 0, g.canvas.width, g.canvas.height);
  g.save();
  g.scale(g.canvas.width / 1040, g.canvas.height / 620);
  g.translate(70, 90);
  for (const c of carts) {
    const age = now - c.start;
    const end = c.finish ? Math.max(0, now - c.ended) : 0;
    if (age < 0 || end >= 1) continue;
    const x = c.finish ? c.x : cartX(c.speed, age);
    g.save();
    g.translate(0, c.lane * 100 + 87);
    track(g, age, end);
    g.translate((x + .5) * 100, 0);
    if (c.finish) burst(g, c, end, texture);
    else {
      trail(g, age);
      vehicle(g, c, x, age, now, texture);
    }
    g.restore();
  }
  g.restore();
}

export function showMinecarts(layer, canvas, rects, carts, now, texture) {
  if (!rects || !carts?.length || !Number.isFinite(now)) {
    canvas?.remove();
    return null;
  }
  canvas = beachCanvas(layer, canvas, rects);
  drawMinecarts(canvas.getContext('2d'), carts, now, texture);
  return canvas;
}

// Consume each cue once per cast, including across repeated baselines.
export class CartCues {
  seen = new Set();

  sync(carts, now, sounds, paused, canvas) {
    if (paused !== this.paused) {
      this.paused = paused;
      if (this.audio) (paused ? this.audio.suspend() : this.audio.resume()).catch(() => {});
    }
    if (paused || !Number.isFinite(now)) return;
    for (const c of carts) {
      const crash = c.finish === 'broken' || c.finish === 'impact';
      if (c.finish === 'stop') continue;
      const name = crash ? 'crash' : 'whistle';
      const key = name + c.id;
      const elapsed = now - (crash ? c.ended : c.start);
      if (this.seen.has(key) || elapsed < 0) continue;
      this.seen.add(key);
      if (elapsed > .3) continue;
      if (crash && canvas?.animate) {
        this.shake?.cancel();
        this.shake = canvas.animate([{ translate: '0px' }, { translate: '-4px 2px' },
          { translate: '3px -1px' }, { translate: '-1px' }, { translate: '0px' }], { duration: 155 });
      }
      if (sounds?.[name] && globalThis.AudioContext) this.play(sounds[name]).catch(() => {});
    }
  }

  async play(bytes) {
    const audio = this.audio ??= new AudioContext();
    if (audio.state === 'suspended') await audio.resume();
    const buffer = await audio.decodeAudioData(bytes.slice(0));
    if (this.audio !== audio || this.paused) return;
    const sound = audio.createBufferSource();
    sound.buffer = buffer;
    const gain = audio.createGain();
    gain.gain.value = .7;
    sound.connect(gain).connect(audio.destination);
    sound.start();
  }

  close() {
    this.shake?.cancel();
    this.audio?.close().catch(() => {});
    this.audio = null;
    this.seen.clear();
  }
}
