import { LAST_LAWN_COL, onLawn } from '../match/economy.js';

export const CART_HP = 1200;
export const CART_DAMAGE = 800;
export const CART_SECONDS = 6;
export const CART_STUN = 1;
export const CART_SEATS = 4;
export const CART_START = LAST_LAWN_COL + .35;
export const CART_STOP = 1;
export const WALK_SPEED = .26; // Simulated ordinary walker, cells per second.
const JUMP = .32;
const FRONT = .55;
const seatX = [-.09, .22, -.28, .38];
const clamp = t => Math.max(0, Math.min(1, t));

export function cartX(speed, age) {
  return Math.max(CART_STOP, CART_START - speed * Math.max(0, Math.min(age, CART_SECONDS)));
}

function oversized(type) {
  return typeof type === 'string' && /gargantuar|zomboss|^kongfu_boss|\bwest_bull(?:_veteran)?(?:@|$)|\bpiano(?:@|$)/i.test(type);
}

// Each cast keeps its own native hitbox. Passenger IDs and health continue
// through the regular zombie stream, including across a reconnect.
export class MinecartHeist {
  constructor(items) {
    this.items = items;
    this.carts = [];
    this.riders = new Map();
    this.sequence = 0;
  }

  isCart(id) {
    return this.carts.some(c => !c.finish && c.body.id === id);
  }

  controls(id) {
    return this.riders.has(id) || this.isCart(id);
  }

  async cast(lane) {
    if (!onLawn(lane, 0)) return { ok: false, reason: 'bad-lane' };
    const { engine, lifetime: { signal }, now } = this.items;
    if (!engine.spawnMinecart || !engine.boardMinecart || !engine.zombieBoardX) return { ok: false, reason: 'unsupported' };
    const body = await engine.spawnMinecart(lane, signal);
    if (!body || signal.aborted) {
      body?.close();
      return { ok: false, reason: signal.aborted ? 'match-over' : 'spawn-failed' };
    }
    const speed = (Number.isFinite(body.walkSpeed) && body.walkSpeed > 0 ? body.walkSpeed : WALK_SPEED) * 3;
    const cart = { id: ++this.sequence, lane, body, start: now(), speed, hp: CART_HP,
      x: CART_START, passengers: [], count: 0, previous: new Map() };
    this.carts.push(cart);
    this.advance(cart, cart.start);
    return { ok: true, snapshot: true };
  }

  firstPlant(cart, next) {
    let first;
    for (const h of this.items.ctx.entities.list({ kind: 'plant', alive: true })) {
      if (h.signal?.aborted) continue;
      let s;
      try { s = h.snapshot(); }
      catch (e) { this.items.log('cart plant scan: ' + e.message); continue; }
      const col = s.columnIndex;
      if (!s.alive || s.laneIndex !== cart.lane || !onLawn(cart.lane, col) ||
          s.team === 'zombie' || s.team === 'neutral' || s.codename?.startsWith('zombiepotion_') ||
          col > cart.x + FRONT || col < next - FRONT) continue;
      if (!first || col > first.col) first = { h, col };
    }
    return first;
  }

  board(cart, next, now) {
    const { ctx, engine, spawnType, log } = this.items;
    if (cart.passengers.length >= CART_SEATS) return;
    const candidates = [], positions = new Map();
    for (const h of ctx.entities.list({ kind: 'zombie', alive: true })) {
      if (h.signal?.aborted || this.controls(h.id) || positions.has(h.id)) continue;
      try {
        const s = h.snapshot();
        if (!s.alive || s.laneIndex !== cart.lane || s.team === 'plant' || s.team === 'neutral' ||
            [s.codename, h.codename, spawnType?.(h.id)].some(oversized)) continue;
        const x = engine.zombieBoardX(h.id, cart.lane, s.position?.x);
        if (!Number.isFinite(x)) continue;
        const old = cart.previous.get(h.id);
        positions.set(h.id, { x, signal: h.signal });
        // Use relative motion so a slow frame cannot skip a passenger.
        const before = (old && old.signal === h.signal ? old.x : x) - cart.x, after = x - next;
        if (Math.min(before, after) > FRONT || Math.max(before, after) < -FRONT) continue;
        const contact = Math.abs(before) <= FRONT ? 0 : (before - Math.sign(before) * FRONT) / (before - after);
        candidates.push({ h, contact });
      } catch (e) { log('cart passenger scan: ' + e.message); }
    }
    cart.previous = positions;
    candidates.sort((a, b) => a.contact - b.contact);
    for (const { h } of candidates) {
      if (cart.passengers.length >= CART_SEATS) break;
      try {
        const ride = engine.boardMinecart(h.id, cart.lane);
        if (!ride) continue;
        const rider = { h, ride, boarded: now };
        cart.passengers.push(rider);
        this.riders.set(h.id, rider);
      } catch (e) { log('cart boarding: ' + e.message); }
    }
    cart.count = cart.passengers.length;
  }

  release(rider) {
    if (!rider || !this.riders.delete(rider.h.id)) return;
    try { rider.ride.close(); } catch (e) { this.items.log('cart rider release: ' + e.message); }
  }

  moveRiders(cart, now) {
    const elapsed = now - cart.ended;
    const wait = cart.finish === 'broken' ? CART_STUN : JUMP;
    cart.passengers = cart.passengers.filter(({ h, ride, boarded }, seat) => {
      const rider = this.riders.get(h.id);
      try {
        if (h.signal?.aborted || !h.isAlive() || !ride.alive()) { this.release(rider); return false; }
        const jump = clamp((cart.finish ? elapsed : now - boarded) / JUMP);
        const lift = .22 * (cart.finish ? 1 - jump : jump) + 1.28 * jump * (1 - jump);
        const offset = seatX[seat] * (cart.finish ? 1 - jump : 1);
        ride.move(Math.min(CART_START, Math.max(CART_STOP, cart.x + offset)), lift);
        if (!cart.finish || elapsed + 1e-8 < wait) return true;
      } catch (e) { this.items.log('cart rider: ' + e.message); }
      this.release(rider);
      return false;
    });
    if (!cart.finish) cart.count = cart.passengers.length;
  }

  finish(cart, reason, now) {
    cart.finish = reason;
    cart.ended = now;
    cart.previous.clear();
    try { cart.body.close(); } catch (e) { this.items.log('cart cleanup: ' + e.message); }
    for (const { ride } of cart.passengers) {
      try { ride.unload(); } catch (e) { this.items.log('cart unloading: ' + e.message); }
    }
  }

  advance(cart, now) {
    const { engine, log } = this.items;
    try {
      if (!cart.finish) {
        const hp = Math.max(0, cart.body.health());
        if (hp < cart.hp) cart.hit = now;
        cart.hp = hp;
        if (!hp) this.finish(cart, 'broken', now);
        else {
          const age = now - cart.start;
          const next = cartX(cart.speed, age);
          const target = this.firstPlant(cart, next);
          const x = target ? Math.min(cart.x, target.col + FRONT) : next;
          this.board(cart, x, now);
          cart.x = x;
          cart.body.move(x);
          if (target) {
            // Commit the collision first. A plant callback must never cause a second hit.
            this.finish(cart, 'impact', now);
            if (!engine.minecartHit?.(target.h.id, cart.lane, target.col, CART_DAMAGE)) target.h.damage(CART_DAMAGE);
          } else if (age + 1e-8 >= CART_SECONDS || next <= CART_STOP) this.finish(cart, 'stop', now);
        }
      }
    } catch (e) {
      log('minecart: ' + e.message);
      if (!cart.finish) this.finish(cart, 'stop', now);
    }
    this.moveRiders(cart, now);
  }

  tick() {
    if (!this.carts.length) return;
    const now = this.items.now();
    for (const cart of this.carts) this.advance(cart, now);
    this.carts = this.carts.filter(c => !c.finish || now - c.ended < CART_STUN);
  }

  snapshot() {
    const now = this.items.now();
    return this.carts.map(c => ({ id: c.id, lane: c.lane, hp: c.hp, speed: c.speed, count: c.count,
      age: now - c.start, x: c.x, finish: c.finish, endAge: c.finish ? now - c.ended : undefined,
      hitAge: c.hit == null ? undefined : now - c.hit }));
  }

  close() {
    for (const cart of this.carts) if (!cart.finish) this.finish(cart, 'stop', this.items.now());
    for (const rider of this.riders.values()) this.release(rider);
    this.carts.length = 0;
  }
}

export function readMinecarts(frames, at) {
  if (!Array.isArray(frames) || !Number.isFinite(at)) return [];
  const carts = [];
  for (const f of frames.slice(-32)) {
    const { id, lane, hp, speed, count, age, x, finish, endAge, hitAge } = f ?? {};
    if (!Number.isSafeInteger(id) || !onLawn(lane, 0) || !Number.isFinite(hp) || hp < 0 || hp > CART_HP ||
        !Number.isInteger(count) || count < 0 || count > CART_SEATS || !Number.isFinite(speed) || speed <= 0 ||
        !Number.isFinite(age) || age < 0 || !Number.isFinite(x) || x < CART_STOP || x > CART_START) continue;
    if (finish ? !['broken', 'impact', 'stop'].includes(finish) || !Number.isFinite(endAge) ||
        endAge < 0 || endAge > age || endAge >= CART_STUN : !hp || age > CART_SECONDS) continue;
    carts.push({ id, lane, hp, speed, count, start: at - age, x, finish, ended: finish ? at - endAge : null,
      hit: Number.isFinite(hitAge) && hitAge >= 0 && hitAge <= age ? at - hitAge : null });
  }
  return carts;
}
