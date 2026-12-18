import { LANES } from '../match/economy.js';
import { patchMethod } from './nativePatch.js';

// The display enum has additional skins which KongfuBasicZombie.judgeTombDetectAsRack ignores.
export const RACK_TYPES = ['torch', 'bomb', 'flag', 'hammer', 'helmet'].map(name => 'kongfu_rack_' + name);
const RACK_COUNT = 3;
const LAST_COL = 8;
export const CHI_DISTANCE = 2;
const CHI_OPENING = 1.33; // Spawn animation's absorbStart event
const CHI_WARNING = 2;
export const CHI_START = CHI_OPENING + CHI_WARNING;
export const CHI_STEP = 1;
// The first pull starts immediately, the second when the first leap finishes.
// Close halfway through the second leap so frame rounding cannot start a third.
const CHI_LIFESPAN = (CHI_DISTANCE - .5) * CHI_STEP;
export const CHI_SECONDS = CHI_START + CHI_LIFESPAN;

// Native pushPlantRight skips blocked cells (including racks). Charge a skipped
// square against the same two-column distance and leave a blocked landing alone.
// Only intercept pushes inside this hole's synchronous update, never a zombie's.
function limitChiDistance(hole) {
  const mech = globalThis.System?.get?.('chunks:///_virtual/CharacterManager.ts')?.footballmech;
  if (!mech?.pushPlantRight) return;
  const limits = new WeakMap();
  const restore = patchMethod(hole, 'characterUpdate', update => function (...args) {
    if (!this.absorbing || this.AbsorbCD > 0) return update.apply(this, args);
    const undo = patchMethod(mech, 'pushPlantRight', push => function (plant, damage, seconds, ...rest) {
      const cell = plant?.plantInLnC;
      if (!cell || plant.leapTween) return push.apply(this, arguments);
      if (!limits.has(plant)) limits.set(plant, cell.cIndex + CHI_DISTANCE);
      const limit = limits.get(plant);
      if (cell.cIndex >= limit) return false;
      if (limit <= LAST_COL) {
        const stack = cell.getAllPlants(true, false);
        let to = cell.righter;
        while (to.cIndex <= limit && !stack.every(p => to.putPlantAvailable(false, p.ID, false))) {
          if (to.cIndex === limit) return false;
          to = to.righter;
        }
        seconds *= to.cIndex - cell.cIndex;
      }
      return push.call(this, plant, damage, seconds, ...rest);
    });
    try { return update.apply(this, args); }
    finally {
      undo?.();
      if (this.dead) restore?.();
    }
  });
}

export function placeChiHole(square, replica = false, age = 0) {
  if (!square?.placeKongfuChiHole || age >= CHI_SECONDS) return false;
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
  } else limitChiDistance(hole);
  return true;
}

export function chiPlantFrame(square, plant) {
  const cell = plant?.plantInLnC;
  if (!cell?.isInLawn() || !square?.SquareWidth || !Number.isFinite(plant.worldPositionX)) return;
  // During a native leap the destination is already reserved, while cIndex
  // can still be the previous square. Send both destination and visual progress.
  const origin = square.getSquareWorldPosition(cell.lIndex, 0);
  return { lane: cell.lIndex, col: cell.cIndex, boardX: (plant.worldPositionX - origin.x) / square.SquareWidth };
}

export function moveChiPlant(square, plant, { lane, col, boardX }) {
  const from = plant?.plantInLnC;
  if (!from || plant.leapTween || !Number.isInteger(lane) || lane < 0 || lane >= LANES ||
      !Number.isInteger(col) || col < 0 || col > LAST_COL || (from.lIndex === lane && from.cIndex === col)) return;
  const to = square.getLnC(lane, col);
  if (!to?.isInLawn()) return;
  const seconds = Number.isFinite(boardX) ? Math.min(CHI_DISTANCE, Math.abs(col - boardX)) * CHI_STEP : 0;
  plant.leapTo(to, seconds, col - from.cIndex > 1 ? 100 : 0, true);
}

export function absorbChiPlant(square, plant) {
  if (!plant?.isAlive() || !plant.absorbedByChiHole) return false;
  const center = square.getSquareWorldPosition((LANES - 1) / 2, LAST_COL);
  plant.absorbedByChiHole({ x: center.x + .45 * square.SquareWidth, y: center.y }, CHI_STEP);
  return !plant.isAlive();
}

export function rackCell(square, lane, col) {
  if (!Number.isInteger(lane) || lane < 0 || lane >= LANES ||
      !Number.isInteger(col) || col < 0 || col > LAST_COL) return;
  const cell = square?.getLnC?.(lane, col);
  if (cell?.isInLawn() && !cell._tombwaiting && !cell.plantSpawning && !cell.getAllPlants().length &&
      cell.tombable() && cell.SpawnGridItem) return cell;
}

// The level's InitialGridItemPlacements uses SpawnGridItem, which creates the
// actual breakable rack and registers it in the lane's tomb pool for pickups.
export async function spawnWeaponRack(square, lane, col, type) {
  if (!RACK_TYPES.includes(type)) return;
  const cell = rackCell(square, lane, col);
  if (!cell) return;
  const rack = await cell.SpawnGridItem(type);
  if (!rack?.node?.isValid || rack.tombInLnC !== cell) return;
  const alive = () => !!rack.node?.isValid && rack.tombInLnC === cell && cell.tombstone === rack && rack.isAlive();
  const change = amount => {
    if (!alive()) return;
    const old = rack.health;
    rack.health += amount;
    rack.onDamaged(old, rack.health);
  };
  // GP-Next can omit native grid items. Give the mirror a handle to the same
  // component so damage and removal never require a second spawn.
  return {
    id: rack.uuid, kind: 'tomb', isAlive: alive,
    snapshot: () => ({ health: { totalCurrent: rack.health } }),
    damage: amount => change(-amount), heal: change,
    eliminate: () => { if (alive()) rack.die(); },
  };
}

export async function placeWeaponRacks(items, minCol) {
  const { engine, random, lifetime, log } = items;
  if (!engine.canPlaceWeaponRack || !engine.spawnWeaponRack) return { ok: false, reason: 'unsupported' };
  const cells = [];
  for (let lane = 0; lane < LANES; lane++) {
    for (let col = minCol; col <= LAST_COL; col++) {
      if (engine.canPlaceWeaponRack(lane, col)) cells.push({ lane, col });
    }
  }
  if (cells.length < RACK_COUNT) return { ok: false, reason: 'rack-space' };
  const placed = [];
  // Draw without replacement. A cell can become busy while the prefab loads.
  while (cells.length && placed.length < RACK_COUNT && !lifetime.signal.aborted) {
    const [{ lane, col }] = cells.splice(Math.floor(random() * cells.length), 1);
    const type = RACK_TYPES[Math.floor(random() * RACK_TYPES.length)];
    try {
      const rack = await engine.spawnWeaponRack(lane, col, type);
      if (rack) placed.push(rack);
    } catch (e) { log('weapon rack: ' + e.message); break; }
  }
  if (placed.length === RACK_COUNT && !lifetime.signal.aborted) return { ok: true, snapshot: true };
  for (const rack of placed) rack.eliminate();
  return { ok: false, reason: lifetime.signal.aborted ? 'match-over' : 'spawn-failed' };
}
