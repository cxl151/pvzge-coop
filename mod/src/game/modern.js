import { LANES } from '../match/economy.js';
import { ZOMBIE_ENTRANCE } from './zombieEntrance.js';

export const MODERN_DURATION = 30;
export const MAX_RIFTS = 4;
export const MAX_PORTAL_PAIRS = 3;
const FIRST_MODERN_COL = 4; // Lawn columns 5–9 are indexed 4–8.
const WAVE_SECONDS = 6;
const EPSILON = 1e-8;
const isBoss = type => typeof type === 'string' && /^(?:RTID\()?(?:zomboss|kongfu_boss)/i.test(type);
const sameCell = (a, lane, col) => a?.[0] === lane && a[1] === col;
const validLane = lane => Number.isInteger(lane) && lane >= 0 && lane < LANES;
const validCol = col => Number.isInteger(col) && col >= FIRST_MODERN_COL && col <= 8;
const validCell = cell => Array.isArray(cell) && validLane(cell[0]) && validCol(cell[1]);
const validTime = time => Number.isFinite(time) && time > 0 && time <= MODERN_DURATION + EPSILON;

// Check remote coordinates before using them for Cocos lookups and HUD placement.
export function readModernScene(scene) {
  if (!scene) return null;
  const { rifts, portals } = scene;
  return {
    rifts: Array.isArray(rifts) ? rifts.slice(0, MAX_RIFTS).filter(r =>
      validLane(r?.lane) && validCol(r.col) && validTime(r.left)) : [],
    portals: Array.isArray(portals) ? portals.slice(0, MAX_PORTAL_PAIRS).filter(p =>
      Number.isInteger(p?.group) && p.group >= 1 && p.group <= MAX_PORTAL_PAIRS && validCell(p.a) &&
      (p.b === null ? p.left === null : validCell(p.b) && validTime(p.left))) : [],
  };
}

// One draw per zombie, independent of the player's eight selected cards.
export function riftCandidates(cards, engine) {
  const types = new Map();
  for (const card of cards) {
    if (!card.enabled || isBoss(card.type) || types.has(card.type)) continue;
    if (engine.supportsZombie?.(card.type) === false) continue;
    types.set(card.type, { type: card.type, weight: 1 / Math.max(1, card.cost) });
  }
  return [...types.values()];
}

function draw(pool, random) {
  let roll = random() * pool.reduce((sum, z) => sum + z.weight, 0);
  for (const z of pool) {
    roll -= z.weight;
    if (roll < 0) return z.type;
  }
  return pool[pool.length - 1].type;
}

// Only the plant-side lawn simulates these effects. Times are measured in running
// lawn seconds, so pausing and reconnecting cannot consume a wave or a gate.
export class ModernSkills {
  constructor(items) {
    this.items = items;
    this.rifts = [];
    this.pairs = [];
    this.exits = new Map();
  }

  openRift() {
    if (this.rifts.length >= MAX_RIFTS) return { ok: false, reason: 'rift-limit' };
    const { world, engine, random, now } = this.items;
    const pool = this.rifts[0]?.pool ?? riftCandidates(world.riftPool || [], engine);
    if (!pool.length) return { ok: false, reason: 'unsupported' };
    // Draw uniformly from the remaining squares so each countdown stays visible.
    const cells = [];
    for (let lane = 0; lane < LANES; lane++) {
      for (let col = FIRST_MODERN_COL; col <= 8; col++) {
        if (!this.rifts.some(r => r.lane === lane && r.col === col)) cells.push({ lane, col });
      }
    }
    const cell = cells[Math.floor(random() * cells.length)];
    this.rifts.push({ ...cell, start: now(), next: WAVE_SECONDS, pool });
    return { ok: true, snapshot: true };
  }

  placePortal(lane, col) {
    if (!validLane(lane)) return { ok: false, reason: 'bad-lane' };
    if (!Number.isInteger(col)) return { ok: false, reason: 'bad-column' };
    if (!validCol(col)) return { ok: false, reason: 'outside-zone' };
    if (this.pairs.some(p => sameCell(p.a, lane, col) || sameCell(p.b, lane, col))) {
      return { ok: false, reason: 'portal-occupied' };
    }
    const pending = this.pairs.find(p => !p.b);
    if (pending) {
      pending.b = [lane, col];
      pending.end = this.items.now() + MODERN_DURATION;
    } else {
      if (this.pairs.length >= MAX_PORTAL_PAIRS) return { ok: false, reason: 'portal-limit' };
      // Reuse the free number without recoloring a surviving pair.
      let group = 1;
      while (this.pairs.some(p => p.group === group)) group++;
      this.pairs.push({ group, a: [lane, col], b: null, end: null });
    }
    return { ok: true, snapshot: true };
  }

  snapshot() {
    const { rifts, pairs } = this;
    const now = this.items.now();
    return {
      rifts: rifts.map(({ lane, col, start }) => ({ lane, col, left: start + MODERN_DURATION - now })),
      portals: pairs.map(({ group, a, b, end }) => ({ group, a, b, left: b ? end - now : null })),
    };
  }

  tick() {
    const now = this.items.now();
    for (const rift of this.rifts) {
      const elapsed = now - rift.start + EPSILON;
      // The fifth wave belongs to the closing tick, including on a long frame.
      while (rift.next <= MODERN_DURATION && rift.next <= elapsed) {
        rift.next += WAVE_SECONDS;
        const count = this.items.random() < .5 ? 1 : 2;
        for (let i = 0; i < count; i++) this.summon(rift);
      }
    }
    // All rifts last the same amount of time and are stored in activation order.
    while (this.rifts.length && now + EPSILON >= this.rifts[0].start + MODERN_DURATION) this.rifts.shift();
    if (!this.pairs.length) return;
    this.pairs = this.pairs.filter(p => !p.b || p.end > now + EPSILON);
    if (this.pairs.some(p => p.b)) this.transport();
    else this.exits.clear();
  }

  async summon({ lane, col, pool }) {
    const { spawnZombie, random, lifetime, log } = this.items;
    // A native type can be unavailable on this terrain. Retry with a different type.
    for (let attempt = 0; attempt < 3 && pool.length && !lifetime.signal.aborted; attempt++) {
      const type = draw(pool, random);
      try {
        if ((await spawnZombie(type, lane, col, ZOMBIE_ENTRANCE.RIFT)).ok) return;
      } catch (e) { log('rift spawn ' + type + ': ' + e.message); }
      pool = pool.filter(z => z.type !== type);
    }
  }

  transport() {
    const { ctx, engine, spawnType, moved, log } = this.items;
    let zombies;
    try { zombies = ctx.entities.list({ kind: 'zombie', alive: true }); }
    catch (e) { log('portal scan: ' + e.message); return; }
    const seen = new Set(), changed = [];
    for (const h of zombies) {
      if (seen.has(h.id) || h.signal?.aborted) continue;
      seen.add(h.id);
      try {
        const { laneIndex: lane, columnIndex: col, codename } = h.snapshot();
        const exit = this.exits.get(h.id);
        // A stationary zombie must first leave the exit tile before it can return.
        if (exit && !exit.signal?.aborted && this.pairs.includes(exit.pair) && sameCell(exit.cell, lane, col)) continue;
        this.exits.delete(h.id);
        for (const pair of this.pairs) {
          if (!pair.b) continue;
          const dest = sameCell(pair.a, lane, col) ? pair.b : sameCell(pair.b, lane, col) ? pair.a : null;
          if (!dest) continue;
          // A handle can report only the base type. Check the spawn and native types before either move path.
          if (isBoss(codename) || isBoss(h.codename) || isBoss(spawnType?.(h.id))
            || isBoss(engine.zombieType?.(h.id, lane))) break;
          if (engine.teleportZombie?.(h.id, lane, ...dest) || h.moveToCell(...dest)) {
            this.exits.set(h.id, { pair, cell: dest, signal: h.signal });
            changed.push(h);
          }
          break;
        }
      } catch (e) { log('portal move: ' + e.message); }
    }
    for (const id of this.exits.keys()) if (!seen.has(id)) this.exits.delete(id);
    if (changed.length) moved(changed);
  }

  close() {
    this.rifts = [];
    this.pairs = [];
    this.exits.clear();
  }
}
