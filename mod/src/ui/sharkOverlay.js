import { beachCanvas } from './beachCanvas.js';
import { SHARK_WARNING, SHARK_SHORE, sharkX, sharkArrival, sharkEnd } from '../game/shark.js';

const tau = Math.PI * 2;
const ink = '#0a2948';
const clamp = n => Math.max(0, Math.min(1, n));
const paths = new Map();
function path(c, d, fill, stroke = ink, width = 3) {
  if (!paths.has(d)) paths.set(d, new Path2D(d));
  const p = paths.get(d);
  c.fillStyle = fill;
  c.fill(p);
  if (stroke) { c.strokeStyle = stroke; c.lineWidth = width; c.stroke(p); }
}

function oval(c, x, y, rx, ry, fill, stroke, width = 2) {
  c.beginPath();
  c.ellipse(x, y, rx, ry, 0, 0, tau);
  c.fillStyle = fill;
  c.fill();
  if (stroke) { c.strokeStyle = stroke; c.lineWidth = width; c.stroke(); }
}

export function sharkPose(s, now) {
  const age = now - s.start;
  if (!(age >= 0 && age < sharkEnd(s.hit))) return;
  const hit = s.hit != null, finish = sharkArrival(hit ? s.hit : SHARK_SHORE);
  const x = age >= finish ? (s.hit ?? SHARK_SHORE) : sharkX(age);
  const base = { x, age, lane: s.lane, impact: age - finish, hit };
  if (age >= finish) return { ...base, clip: hit ? 'Kill' : 'Dive', elapsed: age - finish, duration: sharkEnd(s.hit) - finish };
  if (age < SHARK_WARNING - .6) return base;
  if (age < SHARK_WARNING) return { ...base, clip: 'Enter', elapsed: age - (SHARK_WARNING - .6), duration: .6 };
  return { ...base, clip: 'Idle', elapsed: age - SHARK_WARNING };
}

function spray(c, p, size) {
  if (!(p >= 0 && p < 1)) return;
  c.save();
  c.globalAlpha *= Math.min(1, (1 - p) * 3);
  oval(c, 0, 1, size * (.4 + p), 4 + 10 * p, '#43d7fb50', '#e6ffff', 3);
  for (let i = 0; i < 18; i++) {
    const n = (i * 7 % 17) / 17;
    const x = (i % 2 ? -1 : 1) * size * (.08 + p * (.4 + n));
    const y = -size * p * (1 - p) * (2 + (1 - n) * 6);
    const r = (1 - p) * (2 + i % 5);
    oval(c, x, y, r, r * 1.36, i % 3 ? '#5ee9ff' : '#fff', '#efffff', 1.4);
  }
  c.restore();
}

// Independent canvas animation for the offline preview and missing GE prefabs.
// The jaw closes around the contact point while the tail sweeps behind the body.
function breach(c, p) {
  c.save();
  const leap = 4 * p * (1 - p);
  c.translate(26 - 49 * p, 36 - 98 * leap);
  c.rotate((.49 - p) * 1.6);
  c.save();
  c.translate(36, 2);
  c.rotate(.32 * Math.sin(9 * p));
  path(c, 'M-7 -4 Q17 -10 26 -32 Q35 -16 25 -3 Q36 6 33 19 Q18 7 -7 9Z', '#327cb4');
  c.restore();
  path(c, 'M-14 -21 Q-5 -46 21 -44 Q11 -29 24 -16Z', '#367eaf');
  path(c, 'M-46 4 Q-20 30 3 19 L10 -9 L-43 -7Z', '#621d36');
  c.save();
  c.translate(1, 4);
  c.rotate(-.68 * clamp((.56 - p) * 6));
  path(c, 'M-47 0 L-6 -8 L17 -1 Q-5 29 -46 11Z', '#fdf4d3');
  path(c, 'M-45 2 L-43 -9 L-37 -2 L-33 -13 L-27 -4 L-22 -13 L-16 -4 L-10 -11 L-6 3Z', '#fff', ink, 1.6);
  c.restore();
  path(c, 'M-52 -5 Q-43 -30 -10 -29 Q15 -28 44 -9 L45 6 Q22 7 9 18 L-4 11 L-5 0 Q-32 -6 -52 -5Z', '#468dbd');
  path(c, 'M-47 -9 Q-21 -14 -7 -8 Q-28 -7 -47 -3Z', '#9aeaf8', null);
  path(c, 'M-48 -5 L-43 5 L-36 -4 L-31 7 L-26 -3 L-20 7 L-15 -2 L-10 6 L-5 -3 Q-23 -8 -48 -5Z', '#fff', ink, 1.6);
  path(c, 'M-1 1 Q12 0 30 15 Q13 24 3 14', '#2671a8');
  oval(c, -23, -16, 8, 8, '#fff8cf', ink);
  oval(c, -26, -15, 4, 5, ink);
  oval(c, -27, -17, 1.5, 1.5, 'white');
  path(c, 'M-35 -25 L-32 -19 L-9 -24Z', ink, null);
  oval(c, -44, -12, 2, 1.6, ink);
  c.restore();
}

function foam(c, x, y, t) {
  for (let i = 0; i < 13; i++) {
    const f = (t * 1.6 + i * .381) % 1;
    oval(c, x + f * 82, y + (i % 2 ? 1 : -1) * (4 + 9 * f) + Math.sin(i + 13 * t) * 2,
      3 + 8 * (1 - f), 1 + 2.5 * (1 - f), i % 3 ? '#eaffffed' : '#4aceff');
  }
}

export function drawSharks(c, sharks, now, native = () => false) {
  const { width, height } = c.canvas;
  c.clearRect(0, 0, width, height);
  c.save();
  c.scale(width / 1040, height / 620);
  c.translate(70, 90);
  c.lineJoin = 'round';
  for (const s of sharks) {
    const pose = sharkPose(s, now);
    if (!pose) continue;
    const { age, impact, hit, lane, x } = pose;
    const modeled = pose.clip && native(s, pose);
    c.save();
    c.translate(50 + x * 100, 72 + lane * 100);
    if (age < SHARK_WARNING) {
      const p = age / SHARK_WARNING;
      c.translate(-40 * (1 - p), 0);
      oval(c, 0, 0, 22 + 28 * p, 7 + 9 * p, '#05234c99');
      for (let i = 0; i < 12; i++) {
        const f = (age * 1.7 + i * .37) % 1;
        oval(c, Math.sin(i * 41) * 33, -f * 37, 2 + 3 * f, 2 + 3 * f, '#99edff91', '#ecffff', 1.5);
      }
      c.save();
      c.translate(-24, -51 + 3 * Math.sin(age * 12));
      path(c, 'M0 -22 L20 13 Q22 17 17 17 L-17 17 Q-22 17 -20 13Z', '#ffd544', '#8b361c', 3);
      path(c, 'M-3 -9 H3 L2 5 H-2Z', '#882d22', null);
      oval(c, 0, 10, 2.5, 2.5, '#882d22');
      c.restore();
    }
    if (impact < 0 && age > SHARK_WARNING - .6) {
      c.globalAlpha *= clamp((age - SHARK_WARNING + .6) / .3);
      oval(c, 0, 0, 42, 9, '#0239606e');
      if (!modeled) {
        c.save();
        c.translate(0, 3 * Math.sin(age * 12));
        path(c, 'M-26 2 Q-16 -36 18 -46 Q6 -23 22 2Z', '#377da0');
        path(c, 'M-21 -2 Q-9 -32 12 -41 Q-7 -19 -10 -3Z', '#9de9ff', null);
        c.restore();
      }
      foam(c, -22, 0, age);
    } else if (impact >= 0) {
      const p = impact / pose.duration;
      if (!modeled && hit && p < .79) {
        c.save();
        c.beginPath(); c.rect(-105, -145, 220, 150); c.clip();
        breach(c, p / .79);
        c.restore();
      } else if (!modeled && !hit && p < .6) {
        c.save(); c.translate(8, 0); c.scale(1, 1 - p / .6);
        path(c, 'M-5 0 Q-22 -8 -25 -26 Q-10 -25 0 -14 Q8 -24 27 -26 Q21 -8 5 0Z', '#367eaf');
        c.restore();
      }
      spray(c, p * 1.65, hit ? 57 : 32);
      if (hit) spray(c, (p - .57) / .43, 47);
    }
    c.restore();
  }
  c.restore();
}

export class SharkOverlay {
  constructor(engine, log) {
    this.models = new Map();
    this.log = log;
    this.load = Promise.resolve().then(() => engine.loadSharkModel?.())
      .then(create => { this.create = create; }).catch(e => log?.('shark prefab: ' + e.message));
  }

  update(layer, rects, sharks, now) {
    if (!rects || !sharks?.length || !Number.isFinite(now)) return this.close();
    this.canvas = beachCanvas(layer, this.canvas, rects);
    const active = new Set();
    drawSharks(this.canvas.getContext('2d'), sharks, now, (s, pose) => {
      if (!this.create) return false;
      active.add(s.id);
      try {
        if (!this.models.has(s.id)) this.models.set(s.id, this.create(s.lane));
        const model = this.models.get(s.id);
        if (!model) return false;
        model.update(pose);
        return true;
      } catch (e) {
        this.models.get(s.id)?.close();
        this.models.set(s.id, null);
        this.log?.('shark display: ' + e.message);
        return false;
      }
    });
    for (const [id, model] of this.models) if (!active.has(id)) {
      model?.close();
      this.models.delete(id);
    }
  }

  close() {
    for (const model of this.models.values()) model?.close();
    this.models.clear();
    this.canvas?.remove();
    this.canvas = null;
  }
}
