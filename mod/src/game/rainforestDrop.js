import { LANES, onLawn } from '../match/economy.js';

// Flight and descent use lawn seconds, including across a pause or resync.
// A cell can already contain a plant. Combat starts only after touchdown.
const DROP_COUNT = 4, FIRST_COL = 2, LAST_COL = 5;
const START_X = 11, SPEED = 6; // cells per second from the right
const targets = [];
for (let lane = 0; lane < LANES; lane++) {
  for (let col = FIRST_COL; col <= LAST_COL; col++) targets.push([lane, col]);
}
export const FLIGHT_SECONDS = 3.35;
export const planeX = age => START_X - SPEED * age;

export function planFlight(start, cells) {
  const drops = cells.map(([lane, col], index) => {
    // Space out jumpers leaving the same hatch over the same column.
    const earlier = cells.slice(0, index).filter(cell => cell[1] === col).length;
    const release = (START_X - (col + .5)) / SPEED + earlier * .06;
    return { lane, col, release, land: release + .9 + lane * .12 };
  });
  return { start, drops };
}

export function pickDropCells(random = Math.random) {
  const pool = targets.slice();
  return Array.from({ length: DROP_COUNT }, () => pool.splice(Math.floor(random() * pool.length), 1)[0]);
}

export class RainforestDrop {
  constructor(items) {
    this.items = items;
    this.flights = [];
  }

  cast(type) {
    const { engine, now, random, lifetime } = this.items;
    if (lifetime.signal.aborted) return { ok: false, reason: 'match-over' };
    if (!type || engine?.supportsZombie?.(type) === false) return { ok: false, reason: 'unsupported' };
    this.flights.push({ ...planFlight(now(), pickDropCells(random)), type });
    return { ok: true, snapshot: true };
  }

  tick() {
    const now = this.items.now();
    for (const flight of this.flights) {
      for (const drop of flight.drops) {
        if (drop.landed || now - flight.start + 1e-8 < drop.land) continue;
        // Claim the drop before the asynchronous native spawn can yield.
        drop.landed = true;
        this.items.summonInLane(flight.type, drop.lane, { col: drop.col });
      }
    }
    this.flights = this.flights.filter(f => now - f.start < FLIGHT_SECONDS);
  }

  snapshot() {
    const now = this.items.now();
    return this.flights.map(f => ({ age: now - f.start, cells: f.drops.map(d => [d.lane, d.col]) }));
  }
}

// Only the real lawn spawns zombies. A replica just redraws the current flight
// and receives the landed units through the ordinary entity stream.
export function readFlights(frames, at) {
  if (!Array.isArray(frames) || !Number.isFinite(at)) return [];
  const flights = [];
  for (const frame of frames.slice(-32)) {
    const { age, cells } = frame ?? {};
    if (!Number.isFinite(age) || age < 0 || age >= FLIGHT_SECONDS ||
        !Array.isArray(cells) || cells.length !== DROP_COUNT ||
        !cells.every(c => Array.isArray(c) && onLawn(c[0], c[1]) && c[1] >= FIRST_COL && c[1] <= LAST_COL) ||
        new Set(cells.map(([lane, col]) => lane * 9 + col)).size !== DROP_COUNT) continue;
    flights.push(planFlight(at - age, cells));
  }
  return flights;
}
