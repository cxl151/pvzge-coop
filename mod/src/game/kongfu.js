import { LANES, LAST_LAWN_COL as LAST_COL, onLawn } from '../match/economy.js';
import { patchMethod, patchMethods } from './nativePatch.js';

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

const RACK_HIT = Symbol('rack');
const stagedRacks = new WeakSet();
const footballMech = () => globalThis.System?.get?.('chunks:///_virtual/CharacterManager.ts')?.footballmech;

function blocksPush(rack) {
  // GE can also place other rack variants in a level. A rack still awaiting
  // the four-cell commit must never cause a kill if placement rolls back.
  return typeof rack?.Tombstone_Type === 'string' && rack.Tombstone_Type.startsWith('kongfu_rack_') &&
    !stagedRacks.has(rack) && !rack.dead && rack.node?.isValid !== false &&
    typeof rack.isAlive === 'function' && rack.isAlive();
}

function movableStack(cell) {
  if (!Number.isInteger(cell?.cIndex) || typeof cell.getAllPlants !== 'function') return;
  const stack = cell.getAllPlants(true, false);
  if (!Array.isArray(stack) || !stack.length || stack.some(p => !p || p.invincible || p.fooding ||
      p.leapTween || p.objdata?.CannotBePushedByFootballMech || p.leapDisable?.())) return;
  return stack;
}

// Follow GE's search for a landing square, stopping at the first rack in the
// actual path. Other unplantable terrain can still be crossed.
function pushLanding(cell, stack, step, distance, skipBlocked = true) {
  for (let i = 0; i < distance; i++) {
    const col = cell.cIndex + step;
    if (col < 0 || col > LAST_COL) return col;
    cell = step < 0 ? cell.lefter : cell.righter;
    if (cell?.cIndex !== col || cell.plantSpawning || cell._tombwaiting) return;
    if (blocksPush(cell.tombstone)) return RACK_HIT;
    if (typeof cell.putPlantAvailable !== 'function' || typeof cell.getAllPlants !== 'function') return;
    if (skipBlocked && !stack.every(p => cell.putPlantAvailable(false, p.ID, false))) continue;
    // GE checks occupants recursively for ordinary pushes. The black hole
    // visits the front first and must never push a blocked occupant again.
    if (cell.getAllPlants(true, false)?.length === 0) return col;
    return;
  }
}

// Both directions of zombie chi and other horizontal attacks use this pair.
// Install only on the authoritative Kongfu lawn, for the duration of the match.
export function watchRackCollisions() {
  const mech = footballMech();
  if (!mech) return;
  return patchMethods(patch => {
    for (const [method, step] of [['pushPlantLeft', -1], ['pushPlantRight', 1]]) {
      patch(mech, method, push => function (...args) {
        const cell = args[0]?.plantInLnC;
        const skipBlocked = args[5]; // GE's optional sixth argument controls terrain checks.
        const stack = movableStack(cell);
        if (stack && pushLanding(cell, stack, step, LAST_COL, skipBlocked) === RACK_HIT) {
          return throwFromRack(stack, step);
        }
        return push.apply(this, args);
      });
    }
  });
}

// Only intercept pushes inside this hole's synchronous update, never a zombie's.
function limitChiDistance(hole, square, signal) {
  const mech = footballMech();
  if (typeof mech?.pushPlantRight !== 'function') return;
  const limits = new WeakMap();
  const restore = patchMethod(hole, 'characterUpdate', update => function (...args) {
    if (!this.absorbing || this.AbsorbCD > 0) return update.apply(this, args);
    const undo = patchMethod(mech, 'pushPlantRight', push => function (plant, damage, seconds = CHI_STEP, ...rest) {
      const cell = plant?.plantInLnC;
      const stack = movableStack(cell);
      if (!stack || plant.leapTween) return false;
      if (!limits.has(plant)) limits.set(plant, cell.cIndex + CHI_DISTANCE);
      const col = pushLanding(cell, stack, 1, limits.get(plant) - cell.cIndex);
      if (col == null) return false;
      if (col === RACK_HIT) return throwFromRack(stack, 1);
      if (col > LAST_COL) {
        // Only an unobstructed crossing reaches the black hole.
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

// Scope the defeat notification to rack placement and rack collisions.
const rackThrows = new WeakSet();
export const isRackThrow = plant => rackThrows.has(plant);

function throwFromRack(plants, direction) {
  if (plants.some(p => typeof p.throwAway !== 'function' || typeof p.isAlive !== 'function')) return false;
  for (const plant of plants) {
    if (!plant.isAlive()) continue;
    rackThrows.add(plant);
    try { plant.throwAway(direction < 0); }
    finally { rackThrows.delete(plant); }
  }
  return true;
}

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
  if (!replica) stagedRacks.add(rack);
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
      stagedRacks.delete(rack);
      throwFromRack(plants, -1);
      rack.playSpawnParticle?.();
    },
    snapshot: () => ({ health: { totalCurrent: rack.health } }),
    damage: amount => change(-amount), heal: change,
    eliminate() {
      stagedRacks.delete(rack);
      if (alive() && typeof rack.die === 'function') rack.die();
    },
  };
}
