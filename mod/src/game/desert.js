import { LANES, LAST_LAWN_COL } from '../match/economy.js';

export const ROLL_SECONDS = 4;
export const STRAW_HP = 700;
export const PUSH_CELLS = 1;
export const STRAW_RADIUS = .4;
export const BURST_SECONDS = .5;
const STOP = 1; // Board coordinates are zero-based from the left.

export function rollX(age) {
  // Coast at a constant speed, then brake over the final half second.
  const t = Math.max(0, Math.min(ROLL_SECONDS, age));
  const brake = Math.max(0, t - (ROLL_SECONDS - .5));
  return LAST_LAWN_COL - (LAST_LAWN_COL - STOP) * (t - brake * brake) / (ROLL_SECONDS - .25);
}

export class DesertTravel {
  constructor(items) {
    this.items = items;
    this.balls = [];
    this.previous = new Map();
  }

  cast() {
    const { engine, now } = this.items;
    this.restore ??= engine.interceptFlatShots?.(this.intercept.bind(this), this.firstShield.bind(this));
    if (!this.restore) return { ok: false, reason: 'unsupported' };
    const start = now();
    for (let lane = 0; lane < LANES; lane++) {
      this.balls.push({ lane, start, hp: STRAW_HP, touched: new Map() });
    }
    this.tick();
    return { ok: true, snapshot: true };
  }

  // The two endpoints run in shot order, in cells. Only the first shield
  // counts, even when successive casts have parked in the same square.
  firstShield(lane, from, to) {
    if (!Number.isFinite(from) || !Number.isFinite(to)) return;
    const dir = to >= from ? 1 : -1;
    let nearest, edge;
    for (const ball of this.balls) {
      if (ball.lane !== lane || !ball.hp) continue;
      const x = ball.x;
      if ((x - from) * dir < -STRAW_RADIUS || (x - to) * dir > STRAW_RADIUS) continue;
      const front = x - dir * STRAW_RADIUS;
      if (!nearest || (front - edge) * dir < 0) {
        nearest = ball;
        edge = front;
      }
    }
    if (!nearest) return;
    let absorbed = false;
    return { edge, x: nearest.x, absorb: damage => {
      if (absorbed || !Number.isFinite(damage) || damage < 0) return;
      absorbed = true;
      nearest.hp = Math.max(0, nearest.hp - damage);
      nearest.hit = this.items.now();
      if (!nearest.hp) nearest.broken = nearest.hit;
    } };
  }

  intercept(lane, from, to, damage, zombieFirst) {
    const shield = this.firstShield(lane, from, to);
    if (!shield || zombieFirst?.(shield.edge)) return;
    shield.absorb(damage);
    return shield.edge;
  }

  tick() {
    if (!this.restore) return;
    const { ctx, engine, now, moved, log } = this.items;
    const time = now();
    this.balls = this.balls.filter(b => b.hp || time - b.broken < BURST_SECONDS);
    if (!this.balls.length) {
      // A moving plant-food beam can outlive the last shield it shattered.
      if (!this.restore.pendingWave?.()) this.close();
      return;
    }
    const rows = Array.from({ length: LANES }, () => []);
    for (const b of this.balls) {
      if (!b.hp) continue;
      b.previousX = b.x;
      b.x = rollX(time - b.start);
      rows[b.lane].push(b);
      for (const [id, signal] of b.touched) if (signal?.aborted) b.touched.delete(id);
    }
    const positions = new Map(), pushed = [];
    let zombies;
    try { zombies = ctx.entities.list({ kind: 'zombie', alive: true }); }
    catch (e) { log('tumbleweed scan: ' + e.message); return; }
    for (const h of zombies) {
      if (h.signal?.aborted || positions.has(h.id) || this.items.minecart?.controls(h.id)) continue;
      try {
        const s = h.snapshot(), lane = s.laneIndex;
        if (!s.alive || !Number.isInteger(lane) || !rows[lane]?.length) continue;
        let x = engine.zombieBoardX(h.id, lane, s.position?.x);
        if (!Number.isFinite(x)) continue;
        const prev = this.previous.get(h.id);
        const from = prev?.lane === lane && prev.signal === h.signal ? prev.x : x;
        let changed = false;
        for (const b of rows[lane]) {
          if (b.touched.has(h.id) && b.touched.get(h.id) === h.signal) continue;
          // Sweep in relative coordinates so neither long frames nor a fast
          // zombie crossing a stationary shield can skip the contact.
          const after = x - b.x;
          // A newly cast wave cannot touch a zombie that passed before it appeared.
          const before = b.previousX == null ? after : from - b.previousX;
          if (Math.min(before, after) > STRAW_RADIUS || Math.max(before, after) < -STRAW_RADIUS) continue;
          if (!engine.pushZombieLeft(h.id, lane, PUSH_CELLS)) continue;
          x -= PUSH_CELLS;
          b.touched.set(h.id, h.signal);
          b.push = time;
          changed = true;
        }
        positions.set(h.id, { signal: h.signal, lane, x });
        if (changed) pushed.push(h);
      } catch (e) { log('tumbleweed contact ' + h.id + ': ' + e.message); }
    }
    this.previous = positions;
    if (pushed.length) moved(pushed);
  }

  snapshot() {
    const now = this.items.now();
    const age = time => time == null ? null : now - time;
    return this.balls.map(b => [b.lane, age(b.start), b.hp, age(b.hit), age(b.push), age(b.broken)]);
  }

  close() {
    this.balls.length = 0;
    this.previous.clear();
    this.restore?.();
    this.restore = null;
  }
}

// The referee and the lawn can have different clock origins after a reconnect.
export function readTumbleweeds(frames, at) {
  if (!Array.isArray(frames) || !Number.isFinite(at)) return [];
  const balls = [];
  for (const frame of frames) {
    if (!Array.isArray(frame)) continue;
    const [lane, age, hp, hit, push, broken] = frame;
    if (!Number.isInteger(lane) || lane < 0 || lane >= LANES || !Number.isFinite(age) || age < 0 ||
        !Number.isFinite(hp) || hp < 0 || hp > STRAW_HP) continue;
    const stamp = t => Number.isFinite(t) && t >= 0 && t <= age ? at - t : null;
    if (!hp && (stamp(broken) == null || broken >= BURST_SECONDS)) continue;
    balls.push({ lane, start: at - age, hp, hit: stamp(hit), push: stamp(push), broken: hp ? null : stamp(broken) });
  }
  return balls;
}
