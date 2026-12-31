import { LAST_LAWN_COL, onLawn } from '../match/economy.js';
import { FIRST_WATER_COL, plantTags } from './beach.js';

export const SHARK_WARNING = 1.5;
export const SHARK_SPEED = 3;
export const SHARK_DAMAGE = 1500;
export const SHARK_START = LAST_LAWN_COL + .5;
export const SHARK_SHORE = FIRST_WATER_COL - .5;
export const sharkArrival = x => SHARK_WARNING + (SHARK_START - x) / SHARK_SPEED;
export const sharkX = age => Math.max(SHARK_SHORE, SHARK_START - Math.max(0, age - SHARK_WARNING) * SHARK_SPEED);
export const sharkEnd = col => col == null ? sharkArrival(SHARK_SHORE) + .55 : sharkArrival(col) + 1.1;

const nuts = new Set(['wallnut', 'tallnut', 'primalwallnut', 'holonut', 'mirrornut', 'explodeonut', 'peanut']);

// Sample only when the fin reaches a tile. A pad placed during the warning can
// act as bait. Removing a support can kill its occupants synchronously.
function bite(items, lane, col) {
  const { ctx, engine } = items;
  const plants = [];
  let nut, pad;
  for (const h of ctx.entities.list({ kind: 'plant', alive: true })) {
    if (h.signal?.aborted) continue;
    try {
      const s = h.snapshot(), type = s.codename;
      if (!s.alive || s.laneIndex !== lane || s.columnIndex !== col ||
          s.team === 'neutral' || s.team === 'zombie' || type?.startsWith('zombiepotion_')) continue;
      const unit = engine.tsunamiTarget?.('plant', h.id, lane)?.unit;
      const tags = plantTags(ctx, unit, type);
      if (unit?.flyingPlant || tags.includes('fly') || type === 'skyshooter') continue;
      if (nuts.has(type)) nut ??= h;
      else if (type === 'lilypad' || tags.includes('lilypad') || (unit && unit.plantInLnC?.lilypad === unit)) pad ??= h;
      else plants.push(h);
    } catch (e) { items.log('shark target: ' + e.message); }
  }
  if (nut) {
    items.damagePlantLayers([nut], lane, col, 0, SHARK_DAMAGE);
    return true;
  }
  // Mark the entire stack before the first removal, then take the support last.
  if (pad) plants.push(pad);
  if (!plants.length) return false;
  for (const h of plants) items.noEnergyKills.add(h.id);
  for (const h of plants) {
    try {
      if (!h.signal?.aborted && h.isAlive()) h.eliminate();
    } catch (e) { items.log('shark bite: ' + e.message); }
  }
  // A failed direct removal can still be followed by a death when the pad goes.
  for (const h of plants) {
    try { if (!h.signal?.aborted && h.isAlive()) items.noEnergyKills.delete(h.id); }
    catch { items.noEnergyKills.delete(h.id); }
  }
  return true;
}

export class SharkAttack {
  constructor(items) {
    this.items = items;
    this.sharks = [];
    this.sequence = 0;
  }

  cast(lane) {
    if (!onLawn(lane, FIRST_WATER_COL)) return { ok: false, reason: 'bad-lane' };
    this.sharks.push({ id: ++this.sequence, lane, start: this.items.now(), next: LAST_LAWN_COL, hit: null });
    return { ok: true, snapshot: true };
  }

  tick() {
    const now = this.items.now();
    this.sharks = this.sharks.filter(s => {
      const age = now - s.start;
      // Sweep all crossed centres in travelling order, even after a long frame.
      while (s.hit == null && s.next >= FIRST_WATER_COL && age + 1e-8 >= sharkArrival(s.next)) {
        const col = s.next--;
        try { if (bite(this.items, s.lane, col)) s.hit = col; }
        catch (e) { this.items.log('shark scan: ' + e.message); }
      }
      return age < sharkEnd(s.hit);
    });
  }

  snapshot() {
    const now = this.items.now();
    return this.sharks.map(({ id, lane, start, hit }) => [id, lane, now - start, hit]);
  }
}

// Age uses the lawn clock. A new baseline must not replay the bite or
// restart the warning when the referee stamps the packet on its own clock.
export function readSharks(frames, at) {
  if (!Array.isArray(frames) || !Number.isFinite(at)) return [];
  const result = [], ids = new Set();
  for (const f of frames.slice(-16)) {
    if (!Array.isArray(f) || f.length !== 4) continue;
    const [id, lane, age, hit] = f;
    if (!Number.isSafeInteger(id) || id < 1 || ids.has(id) || !onLawn(lane, FIRST_WATER_COL) ||
        !Number.isFinite(age) || age < 0 ||
        (hit !== null && (!onLawn(lane, hit) || hit < FIRST_WATER_COL || age + 1e-8 < sharkArrival(hit))) ||
        age >= sharkEnd(hit)) continue;
    ids.add(id);
    result.push({ id, lane, start: at - age, hit });
  }
  return result;
}
