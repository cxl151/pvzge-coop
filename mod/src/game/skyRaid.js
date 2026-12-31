import { onLawn } from '../match/economy.js';

export const TRANSPORT = 'sky_dropship';
export const PARATROOPER = 'sky_imp';
export const TRANSPORT_HP = 2000;
export const HOVER_COL = 6;
export const RAID_SECONDS = 10;
export const CRASH_SECONDS = 1.2;
export const RAID_WAVES = [
  { at: 2, cols: [5, 6] },
  { at: 5, cols: [4, 5] },
  { at: 8, cols: [3, 4] },
];

export function transportX(age) {
  const enter = Math.max(0, 1 - age / 1.2);
  const leave = Math.max(0, age - 9);
  return HOVER_COL + 4.6 * (enter ** 3 + leave ** 2);
}

// The ordinary zombie stream carries the models, animation and coordinates.
// The scene snapshot carries only the information needed to redraw the HUD.
export function readSkyRaids(frames, at) {
  if (!Array.isArray(frames) || !Number.isFinite(at)) return [];
  const raids = [];
  for (const frame of frames.slice(-32)) {
    const { age, lane, hp, hitAt } = frame ?? {};
    if (!onLawn(lane, HOVER_COL) || !Number.isFinite(age) || age < 0 ||
        !Number.isFinite(hp) || hp < 0 || hp > TRANSPORT_HP) continue;
    if (hp === 0 ? !Number.isFinite(hitAt) || hitAt < 0 || hitAt >= RAID_SECONDS ||
        hitAt > age || age - hitAt >= CRASH_SECONDS : age >= RAID_SECONDS || hitAt != null) continue;
    raids.push({ start: at - age, lane, hp, hitAt });
  }
  return raids;
}

export class SkyRaid {
  constructor(items) {
    this.items = items;
    this.raids = [];
  }

  async cast(lane) {
    const { engine, lifetime: { signal }, now, announceZombie } = this.items;
    if (!onLawn(lane, HOVER_COL)) return { ok: false, reason: 'bad-lane' };
    if (signal.aborted) return { ok: false, reason: 'match-over' };
    if (typeof engine?.spawnSkyTransport !== 'function') return { ok: false, reason: 'unsupported' };
    const ship = await engine.spawnSkyTransport(lane, signal);
    if (signal.aborted || !ship) {
      ship?.close();
      return { ok: false, reason: signal.aborted ? 'match-over' : 'spawn-failed' };
    }
    this.raids.push({ ship, lane, start: now(), hp: TRANSPORT_HP, next: 0 });
    announceZombie?.(ship.id, TRANSPORT);
    return { ok: true, snapshot: true };
  }

  async release(ship, col) {
    const { lifetime: { signal }, log, announceZombie } = this.items;
    try {
      const id = await ship.drop(col, signal);
      if (id && !signal.aborted) announceZombie?.(id, PARATROOPER);
    } catch (e) { log('sky imp: ' + e.message); }
  }

  tick() {
    const now = this.items.now();
    for (let i = this.raids.length - 1; i >= 0; i--) {
      const raid = this.raids[i], age = now - raid.start;
      if (raid.hitAt != null) {
        if (age - raid.hitAt + 1e-8 >= CRASH_SECONDS) this.raids.splice(i, 1);
        continue;
      }
      const { ship } = raid;
      try {
        raid.hp = ship.health();
        if (!(raid.hp > 0)) {
          raid.hp = 0;
          raid.hitAt = Math.min(age, RAID_SECONDS - 1e-8);
          this.retire(raid);
          continue;
        }
        ship.move(transportX(Math.min(age, RAID_SECONDS)));
        // Claim both releases synchronously, even if loading the models spans
        // several ticks. Once released, an imp outlives its transport.
        while (raid.next < RAID_WAVES.length && age + 1e-8 >= RAID_WAVES[raid.next].at) {
          const wave = RAID_WAVES[raid.next++];
          ship.open();
          for (const col of wave.cols) this.release(ship, col);
        }
        if (age + 1e-8 < RAID_SECONDS) continue;
      } catch (e) { this.items.log('sky transport: ' + e.message); }
      this.retire(raid);
      this.raids.splice(i, 1);
    }
  }

  retire(raid) {
    try { raid.ship?.close(); } catch (e) { this.items.log('sky transport cleanup: ' + e.message); }
    raid.ship = null;
  }

  snapshot() {
    const now = this.items.now();
    return this.raids.map(({ lane, hp, start, hitAt }) => ({ lane, hp, age: now - start, hitAt }));
  }

  close() {
    for (const raid of this.raids) this.retire(raid);
    this.raids.length = 0;
  }
}
