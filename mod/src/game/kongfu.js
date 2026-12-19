import { LANES, LAST_LAWN_COL as LAST_COL, onLawn } from '../match/economy.js';
import { patchMethod } from './nativePatch.js';

// The display enum has additional skins which KongfuBasicZombie.judgeTombDetectAsRack ignores.
export const RACK_TYPES = ['torch', 'bomb', 'flag', 'hammer', 'helmet'].map(name => 'kongfu_rack_' + name);
export const CHI_DISTANCE = 2;
const CHI_OPENING = 1.33; // Spawn animation's absorbStart event
const CHI_WARNING = 2;
export const CHI_START = CHI_OPENING + CHI_WARNING;
export const CHI_STEP = 1;
// The first pull starts immediately, the second when the first leap finishes.
// Close halfway through the second leap so frame rounding cannot start a third.
const CHI_LIFESPAN = (CHI_DISTANCE - .5) * CHI_STEP;
export const CHI_SECONDS = CHI_START + CHI_LIFESPAN;

// chi_right visits the front of the lane first. A plant that can move has
// already reserved its destination. putPlantAvailable(false, ...) ignores
// occupants, so also check that the previous stack actually vacated the tile.
function chiLanding(cell, stack, limit) {
  for (let col = cell.cIndex + 1; col <= limit; col++) {
    if (col > LAST_COL) return col;
    cell = cell.righter;
    if (cell?.cIndex !== col || typeof cell.putPlantAvailable !== 'function' ||
        typeof cell.getAllPlants !== 'function' || cell.plantSpawning || cell._tombwaiting) return;
    if (!stack.every(p => cell.putPlantAvailable(false, p.ID, false))) continue;
    // Never enter native recursion on a blocked stack: a failed recursive
    // push makes the game throw away the plant behind it, even in mid-lawn.
    if (cell.getAllPlants(true, false)?.length === 0) return col;
    return;
  }
}

// Only intercept pushes inside this hole's synchronous update, never a zombie's.
function limitChiDistance(hole, square, signal) {
  const mech = globalThis.System?.get?.('chunks:///_virtual/CharacterManager.ts')?.footballmech;
  if (typeof mech?.pushPlantRight !== 'function') return;
  const limits = new WeakMap();
  const restore = patchMethod(hole, 'characterUpdate', update => function (...args) {
    if (!this.absorbing || this.AbsorbCD > 0) return update.apply(this, args);
    const undo = patchMethod(mech, 'pushPlantRight', push => function (plant, damage, seconds = CHI_STEP, ...rest) {
      const cell = plant?.plantInLnC;
      if (!Number.isInteger(cell?.cIndex) || typeof cell.getAllPlants !== 'function' || plant.leapTween) return false;
      const stack = cell.getAllPlants(true, false);
      if (!Array.isArray(stack) || !stack.length || stack.some(p => !p || p.invincible || p.fooding ||
          p.leapTween || p.objdata?.CannotBePushedByFootballMech || p.leapDisable?.())) return false;
      if (!limits.has(plant)) limits.set(plant, cell.cIndex + CHI_DISTANCE);
      const col = chiLanding(cell, stack, limits.get(plant));
      if (col == null) return false;
      if (col > LAST_COL) {
        // Skipping a rack at the edge would use throwAway instead of the
        // native absorption watched by both the game and our death reporter.
        let absorbed = false;
        for (const p of stack) {
          if (p.canBeChied?.() !== false && absorbChiPlant(square, p, hole.worldPosition)) absorbed = true;
        }
        return absorbed;
      }
      return push.call(this, plant, damage, seconds * (col - cell.cIndex), ...rest);
    });
    try { return update.apply(this, args); }
    finally {
      undo?.();
      if (this.dead) close();
    }
  });
  function close() {
    signal?.removeEventListener('abort', close);
    restore?.();
  }
  return restore && close;
}

export function placeChiHole(square, replica = false, age = 0, signal) {
  if (signal?.aborted || typeof square?.placeKongfuChiHole !== 'function' || !Number.isFinite(age) || age >= CHI_SECONDS) return false;
  const props = {
    Direction: 1, Column: LAST_COL, LanesToAffect: Array.from({ length: LANES }, (_, lane) => lane),
    TimeBeforeAbsorbing: Math.max(0, CHI_WARNING - age), PlantMovingTimeBetweenSquares: CHI_STEP,
    LifeSpan: Math.max(0, CHI_LIFESPAN - Math.max(0, age - CHI_WARNING)), SuppressesNextWave: false,
  };
  const hole = square.placeKongfuChiHole(props);
  if (!hole?.node?.isValid) return false;
  // setProps has sized and positioned the full-height effect. Only the authoritative
  // hole may now move or kill plants. The replica follows their actual destinations.
  if (replica) {
    // Keep the native warning shakes until the first actual pull.
    hole.holeProps = { ...props, get LanesToAffect() { return hole.AbsorbCD > 0 ? props.LanesToAffect : []; } };
  } else {
    const close = limitChiDistance(hole, square, signal);
    if (close) signal?.addEventListener('abort', close, { once: true });
  }
  return true;
}

export function chiPlantFrame(square, plant) {
  const cell = plant?.plantInLnC;
  if (typeof cell?.isInLawn !== 'function' || !cell.isInLawn() || !onLawn(cell.lIndex, cell.cIndex) || !Number.isFinite(plant.worldPositionX) ||
      !Number.isFinite(square?.SquareWidth) || square.SquareWidth <= 0 || typeof square.getSquareWorldPosition !== 'function') return;
  // During a native leap the destination is already reserved, while cIndex
  // can still be the previous square. Send both destination and visual progress.
  const origin = square.getSquareWorldPosition(cell.lIndex, 0);
  if (!Number.isFinite(origin?.x)) return;
  return { lane: cell.lIndex, col: cell.cIndex, boardX: (plant.worldPositionX - origin.x) / square.SquareWidth };
}

export function moveChiPlant(square, plant, frame) {
  const { lane, col, boardX } = frame ?? {};
  const from = plant?.plantInLnC;
  if (!from || plant.leapTween || !onLawn(lane, col) || (from.lIndex === lane && from.cIndex === col) ||
      typeof square?.getLnC !== 'function' || typeof plant.leapTo !== 'function') return;
  const to = square.getLnC(lane, col);
  if (typeof to?.isInLawn !== 'function' || !to.isInLawn()) return;
  const seconds = Number.isFinite(boardX) ? Math.min(CHI_DISTANCE, Math.abs(col - boardX)) * CHI_STEP : 0;
  plant.leapTo(to, seconds, col - from.cIndex > 1 ? 100 : 0, true);
}

export function absorbChiPlant(square, plant, position) {
  if (typeof plant?.isAlive !== 'function' || !plant.isAlive() || typeof plant.absorbedByChiHole !== 'function') return false;
  if (!position) {
    if (!Number.isFinite(square?.SquareWidth) || square.SquareWidth <= 0 ||
        typeof square.getSquareWorldPosition !== 'function') return false;
    const center = square.getSquareWorldPosition((LANES - 1) / 2, LAST_COL);
    if (!Number.isFinite(center?.x) || !Number.isFinite(center.y)) return false;
    position = { x: center.x + .45 * square.SquareWidth, y: center.y };
  }
  plant.absorbedByChiHole(position, CHI_STEP);
  return !plant.isAlive();
}

// Load the selected equipment before any plant is irreversibly thrown.
export async function prepareWeaponRacks(types) {
  const tombs = globalThis.System?.get?.('chunks:///_virtual/Tombs.ts')?.tombs;
  if (typeof tombs?.loadTombByID !== 'function' || typeof tombs.getTombEnumByCodename !== 'function') return;
  for (const type of new Set(types)) {
    if (!await tombs.loadTombByID(tombs.getTombEnumByCodename(type))) throw new Error('Cannot load ' + type);
  }
}

// Scope the defeat notification to rack casts. The same native method is also
// used by other mechanics, including rightward pushes by football mechs.
const rackThrows = new WeakSet();
export const isRackThrow = plant => rackThrows.has(plant);

function rackTarget(square, lane, col, staged = false) {
  if (!onLawn(lane, col) || typeof square?.getLnC !== 'function') return;
  const cell = square.getLnC(lane, col);
  // GE's second tombable argument controls plant occupancy. Keep all other
  // terrain and grid-item checks, and never displace a protected stack.
  if (typeof cell?.isInLawn !== 'function' || !cell.isInLawn() || cell._tombwaiting || cell.plantSpawning ||
      typeof cell.tombable !== 'function' || !cell.tombable(!staged, false) || typeof cell.SpawnGridItem !== 'function' ||
      typeof cell.getAllPlants !== 'function') return;
  const all = cell.getAllPlants();
  if (!Array.isArray(all)) return;
  const plants = all.filter(p => !p?.TAGS?.includes?.('tile'));
  if (plants.some(p => typeof p?.throwAway !== 'function' || typeof p.isAlive !== 'function' ||
      !p.isAlive() || p.invincible || p.fooding || p.leapTween)) return;
  return { cell, plants };
}

export function rackCell(square, lane, col) {
  return rackTarget(square, lane, col)?.cell;
}

// The level's InitialGridItemPlacements uses SpawnGridItem, which creates the
// actual breakable rack and registers it in the lane's tomb pool for pickups.
export async function spawnWeaponRack(square, lane, col, type, replica = false) {
  if (!RACK_TYPES.includes(type)) return;
  const target = rackTarget(square, lane, col);
  if (!target) return;
  const { cell, plants } = target;
  // Only the authoritative lawn may choose victims. The replica receives
  // their individual removal events and retries a still-occupied tile later.
  if (replica && plants.length) return;
  // SpawnTomb's fourth argument allows plants in the square. Suppress the
  // spawn effects until all four async calls have succeeded on the authority.
  const rack = replica ? await cell.SpawnGridItem(type) : await cell.SpawnGridItem(type, false, false, true, true, false);
  const alive = () => !!rack?.node?.isValid && rack.tombInLnC === cell && cell.tombstone === rack &&
    typeof rack.isAlive === 'function' && rack.isAlive();
  if (!alive()) return;
  const change = amount => {
    if (!alive() || !Number.isFinite(rack.health) || !Number.isFinite(amount) || typeof rack.onDamaged !== 'function') return;
    const old = rack.health;
    rack.health += amount;
    rack.onDamaged(old, rack.health);
  };
  // GP-Next can omit native grid items. Give the mirror a handle to the same
  // component so damage and removal never require a second spawn.
  return {
    id: rack.uuid, kind: 'tomb', isAlive: alive,
    ready() {
      if (!alive()) return false;
      const now = rackTarget(square, lane, col, true);
      return now?.cell === cell && now.plants.length === plants.length && plants.every(p => now.plants.includes(p));
    },
    commit() {
      for (const plant of plants) {
        if (!plant.isAlive()) continue;
        rackThrows.add(plant);
        try { plant.throwAway(); }
        finally { rackThrows.delete(plant); }
      }
      rack.playSpawnParticle?.();
    },
    snapshot: () => ({ health: { totalCurrent: rack.health } }),
    damage: amount => change(-amount), heal: change,
    eliminate: () => { if (alive() && typeof rack.die === 'function') rack.die(); },
  };
}
