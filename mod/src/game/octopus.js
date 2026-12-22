import { LANES, LAST_LAWN_COL, onLawn } from '../match/economy.js';
import { patchMethod } from './nativePatch.js';

export const OCTOPUS_TYPE = 'planttarget_squid';
export const OCTOPUS_HP = 400; // GE TombstoneProps. Only the simulated lawn needs a fixed value.
export const BIND_SECONDS = 20;
export const LOB_SECONDS = .84;
export const THROW_GAP = .14;
export const POP_SECONDS = .55;
const COUNT = 4;
const SURF = LAST_LAWN_COL + 1;
const characters = () => globalThis.System?.get?.('chunks:///_virtual/CharacterManager.ts');

// ThrewOctopus checks every layer of the tile, including a lily pad.
// An occupied tomb slot cannot accept a second GridOctopus.
function available(cell) {
  return !!cell?.isInLawn?.() && !cell.haveTomb && !cell.octopus && !cell.plantSpawning &&
    cell.tombable?.(true, false) && typeof cell.octopusSpawn === 'function';
}

export function canBindOctopus(cell) {
  const wizard = characters()?.wizard;
  if (!available(cell) || !wizard?.getPlantCanbeSheepened) return false;
  const plants = cell.getAllPlants();
  return plants.length > 0 && plants.every(p => p.isAlive() && !p.TAGS?.includes('potion') &&
    wizard.getPlantCanbeSheepened(p, true));
}

export async function spawnOctopus(cell, replica = false) {
  if (replica) {
    // The server already resolved immunity and umbrellas. A reconnect may
    // deliver the grid item before the plant model finishes loading.
    if (!available(cell) || !cell.getAllPlants().length) return;
  } else {
    if (!canBindOctopus(cell)) return;
    for (const { owner, detector } of characters().Umbrellas?.umbrellas ?? []) {
      if (owner.umbrellable() && detector.judgeInRecNode(cell.plantPoint)) {
        owner.umbrella();
        return;
      }
    }
  }
  // Native spawn owns the full HP, hitbox, tie/idle sounds, disabling
  // and restoring each plant. Never adjust a live squid's starting health.
  const squid = await cell.octopusSpawn();
  if (!squid || cell.octopus !== squid) return;
  // An ordinary Octo Zombie may get this pooled component on the very same
  // square. Invalidate our timer at death, before the component can be reused.
  let retired = false;
  const restore = patchMethod(squid, 'die', original => function (...args) {
    retired = true;
    restore();
    return original.apply(this, args);
  });
  const alive = () => !retired && squid.node?.isValid !== false && cell.octopus === squid && squid.isAlive();
  const change = amount => {
    if (!alive() || !Number.isFinite(amount)) return;
    const old = squid.health;
    squid.health = Math.max(0, Math.min(squid.toughness ?? Infinity, old + amount));
    if (amount < 0) squid.hurting = 10;
    squid.onDamaged(old, squid.health);
  };
  return {
    id: squid.uuid, kind: 'tomb', isAlive: alive,
    hasPlants: () => cell.getAllPlants().some(p => p.isAlive()),
    snapshot: () => ({ health: { totalCurrent: squid.health } }),
    damage: amount => change(-amount), heal: change,
    eliminate() {
      if (alive()) squid.die();
      restore?.();
      retired = true;
    },
  };
}

export class OctopusParty {
  constructor(items) {
    this.items = items;
    this.shots = [];
  }

  async cast() {
    const { engine, lifetime, now } = this.items;
    if (!engine.canBindOctopus || !engine.spawnOctopus) return { ok: false, reason: 'unsupported' };
    await engine.prepareOctopus?.();
    if (lifetime.signal.aborted) return { ok: false, reason: 'match-over' };
    const candidates = [], surf = [];
    for (let lane = 0; lane < LANES; lane++) {
      surf.push({ lane, col: SURF });
      for (let col = 0; col <= LAST_LAWN_COL; col++) {
        if (this.shots.some(s => s.end == null && s.lane === lane && s.col === col)) continue;
        if (engine.canBindOctopus(lane, col)) candidates.push({ lane, col });
      }
    }
    if (!candidates.length) return { ok: false, reason: 'no-target' };
    const targets = this.items.pick(candidates, COUNT);
    // Still throw four when only one to three eligible tiles remain.
    targets.push(...this.items.pick(surf, COUNT - targets.length));
    const start = now();
    targets.forEach(({ lane, col }, slot) => this.shots.push({ lane, col, slot, start }));
    return { ok: true, snapshot: true };
  }

  async land(shot) {
    const { engine, lifetime, now, log } = this.items;
    shot.landing = true;
    try {
      const squid = shot.col === SURF ? null : await engine.spawnOctopus(shot.lane, shot.col);
      if (lifetime.signal.aborted) {
        squid?.eliminate?.();
        return;
      }
      if (squid && squid.isAlive()) {
        shot.squid = squid;
        shot.bound = now();
        return;
      }
    } catch (e) { log('octopus landing: ' + e.message); }
    shot.end = now();
  }

  release(shot, time) {
    shot.end = time;
    try { shot.squid?.eliminate(); }
    catch (e) { this.items.log('octopus release: ' + e.message); }
    shot.squid = null;
  }

  tick() {
    if (!this.shots.length) return;
    const time = this.items.now();
    for (const shot of this.shots) {
      if (shot.end != null) continue;
      if (!shot.landing && time - shot.start + 1e-8 >= LOB_SECONDS + shot.slot * THROW_GAP) this.land(shot);
      if (!shot.squid) continue;
      try {
        if (time - shot.bound + 1e-8 >= BIND_SECONDS || !shot.squid.isAlive() || !shot.squid.hasPlants()) {
          this.release(shot, time);
        }
      } catch (e) {
        this.items.log('octopus: ' + e.message);
        this.release(shot, time);
      }
    }
    this.shots = this.shots.filter(s => s.end == null || time - s.end < POP_SECONDS);
  }

  snapshot() {
    const now = this.items.now();
    const age = time => time == null ? null : now - time;
    return this.shots.map(s => [s.lane, s.col, s.slot, age(s.start), age(s.bound), age(s.end)]);
  }

  close() {
    for (const shot of this.shots) this.release(shot, this.items.now());
    this.shots.length = 0;
  }
}

// Only animation timing crosses in the scene data. Actual squids use the
// existing tomb entity channel, including damage and early removal.
export function readOctopusParty(frames, at) {
  if (!Number.isFinite(at) || !Array.isArray(frames)) return [];
  const shots = [];
  for (const f of frames.slice(-64)) {
    if (!Array.isArray(f)) continue;
    const [lane, col, slot, age, bound, end] = f;
    if (!onLawn(lane, col === SURF ? LAST_LAWN_COL : col) ||
        !Number.isInteger(slot) || slot < 0 || slot >= COUNT || !Number.isFinite(age) || age < 0 ||
        (bound != null && (!Number.isFinite(bound) || bound < 0 || bound > age || col === SURF)) ||
        (end != null && (!Number.isFinite(end) || end < 0 || end > age || end >= POP_SECONDS))) continue;
    shots.push({ lane, col, slot, start: at - age, bound: bound == null ? null : at - bound,
      end: end == null ? null : at - end });
  }
  return shots;
}
