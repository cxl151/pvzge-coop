import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { buildTables, DATA_FILES } from '../mod/src/data/tables.js';
import { SceneItems, playItemVisual } from '../mod/src/game/items.js';
import { CHI_SECONDS, CHI_START, RACK_TYPES, absorbChiPlant, chiPlantFrame, moveChiPlant, placeChiHole, rackCell, spawnWeaponRack } from '../mod/src/game/kongfu.js';
import { createEngine } from '../mod/src/game/engine.js';
import { knightHelmetHealth, mirrorKnightHelmet } from '../mod/src/game/nativeArmor.js';
import { Replica } from '../mod/src/game/replica.js';
import { M, packEntity } from '../shared/protocol.js';
import { createBotLawn } from '../tools/bot-lawn.js';
import { fakeEngine, fakeGame, flush } from './fakeGame.js';
import { LocalMatch } from './localMatch.js';

const texts = Object.fromEntries(Object.entries(DATA_FILES).map(([k, path]) =>
  [k, fs.readFileSync(new URL('../mod/' + path, import.meta.url), 'utf8')]));
const world = buildTables(texts).world('kongfu');
const rackCard = world.items.find(i => i.id === 'weapon_rack');

function match(t, game, engine = game.engine ?? fakeEngine(), testMode = false) {
  const packets = [], local = [];
  const lawn = new LocalMatch({ world, ctx: game.ctx, engine, testMode, loadout: { zombies: ['kongfu'] },
    send: msg => packets.push(JSON.parse(JSON.stringify(msg))), onVisual: v => local.push(v) });
  lawn.begin();
  t.after(() => lawn.stop());
  let seq = 0;
  async function use(id, n = ++seq) {
    await lawn.onCommand({ id, seq: n, lane: null, col: null });
    const ack = packets.at(-1);
    assert.equal(ack.k, M.ACK);
    return ack.reason;
  }
  return { lawn, packets, local, use, econ: lawn.econ };
}

test('bronze formation charges four energy once for three waves of six random bronze zombies', async t => {
  const id = 'bronze_formation';
  const types = ['kongfu_bronze_strong', 'kongfu_bronze_hook', 'kongfu_bronze_chi'];
  const game = fakeGame({ knownTypes: new Set(types) });
  const { lawn, use, econ, packets } = match(t, game);
  const rolls = [0, .5, .99].flatMap(extra => [extra, 0, .5, .99, .99, .5, 0]);
  lawn.items.random = () => rolls.shift();
  econ.t = 59;
  assert.equal(await use(id), 'locked');
  game.tick(1);
  econ.energy = 3;
  assert.equal(await use(id), 'energy');
  assert.equal(game.spawned.length, 0);
  econ.energy = 4;
  assert.equal(await use(id), null);
  assert.equal(await use(id, 3), null); // Retransmitted command.
  assert.equal(econ.energy, 0);
  assert.equal(econ.cooldownLeft(id), 45);
  assert.equal(game.spawned.length, 6);
  game.tick(4);
  lawn.pause.setDisconnected(true);
  lawn.referee.disconnect();
  game.tick(20);
  lawn.referee.resume();
  lawn.pause.setDisconnected(false);
  game.tick(.999);
  assert.equal(game.spawned.length, 6);
  game.tick(.001);
  await flush();
  assert.equal(game.spawned.length, 12);
  game.tick(4.99);
  assert.equal(game.spawned.length, 12);
  game.tick(.01);
  await flush();
  assert.equal(game.spawned.length, 18);
  for (const [wave, extra] of [0, 2, 4].entries()) {
    const units = game.find('zombie').slice(wave * 6, (wave + 1) * 6);
    assert.deepEqual(units.map(z => z.lane), [0, 1, 2, 3, 4, extra]);
    assert.deepEqual(units.map(z => z.codename), [...types, ...types.toReversed()]);
    assert.ok(units.every(z => z.col === 8));
  }
  assert.equal(packets.filter(p => p.k === M.SPAWNED).length, 18);
  assert.equal(econ.stats.itemsUsed, 1);
  assert.equal(econ.stats.brainsSpent, 0);
  assert.equal(econ.stats.zombiesPlaced, 0);
  econ.energy = 4;
  assert.equal(await use(id), 'cooldown');
});

test('bronze formation interleaves casts, catches up once after a long frame and stops on match end', async t => {
  const game = fakeGame();
  const { lawn, use } = match(t, game, fakeEngine(), true);
  assert.equal(await use('bronze_formation'), null);
  game.tick(2);
  assert.equal(await use('bronze_formation'), null);
  game.tick(5);
  await flush();
  assert.equal(game.spawned.length, 24);
  game.tick(10);
  await flush();
  assert.equal(game.spawned.length, 36);
  assert.equal(await use('bronze_formation'), null);
  lawn.stop();
  game.tick(20);
  await flush();
  assert.equal(game.spawned.length, 42);
});

test('a failed first bronze wave refunds energy and cancels both follow-up waves', async t => {
  const game = fakeGame();
  const engine = { spawnZombieAt: async () => [] };
  const { use, econ } = match(t, game, engine);
  econ.t = 60;
  econ.energy = 4;
  assert.equal(await use('bronze_formation'), 'spawn-failed');
  assert.equal(econ.energy, 4);
  assert.equal(econ.cooldownLeft('bronze_formation'), 0);
  assert.equal(econ.stats.itemsUsed, 0);
  delete engine.spawnZombieAt;
  game.tick(15);
  await flush();
  assert.equal(game.spawned.length, 0);
});

test('the plant bot accepts summoned bronze zombies without enabling individual bronze cards', async t => {
  const bot = createBotLawn(world);
  const { use, packets } = match(t, bot, bot.engine, true);
  assert.equal(bot.engine.supportsZombie('kongfu_bronze_chi'), false);
  assert.equal(await use('bronze_formation'), null);
  for (let i = 0; i < 110; i++) bot.step(.1);
  await flush();
  assert.equal(packets.filter(p => p.k === M.SPAWNED && p.e[2].startsWith('kongfu_bronze_')).length, 18);
});

test('chi hole spends one starting energy and plays once across retries, snapshots and reconnect', async t => {
  let casts = 0;
  const game = fakeGame();
  const { lawn, packets, local, use, econ } = match(t, game, { placeChiHole() { casts++; return true; } });
  assert.equal(econ.energy, 1);
  assert.equal(await use('black_hole'), 'locked');
  lawn.econ.t = 20;
  econ.energy = 1;
  assert.equal(await use('black_hole'), null);
  assert.equal(econ.energy, 0);
  assert.equal(econ.cooldownLeft('black_hole'), 20);
  assert.equal(await use('black_hole', 2), null);
  econ.energy = 1;
  assert.equal(await use('black_hole'), 'cooldown');
  econ.energy = 0;
  assert.equal(casts, 1);
  assert.equal(econ.energy, 0);
  assert.equal(local.length, 0);
  const visuals = packets.filter(p => p.k === M.ITEM);
  assert.equal(visuals.length, 1);
  assert.equal(visuals[0].handler, 'chiHole');
  const seen = [];
  const peer = new Replica({ world, ctx: fakeGame().ctx, send() {}, onVisual: visual => {
    playItemVisual({ placeChiHole: (...args) => seen.push(args) }, visual, null, () => peer.playTime - visual.at);
  } });
  peer.begin();
  t.after(() => peer.stop());
  lawn.sendSnapshot(true);
  for (const packet of packets) peer.onMessage(packet);
  assert.deepEqual(seen, [[true, 0]]);
  peer.resume();
  lawn.sendSnapshot(true);
  peer.onMessage(packets.at(-1));
  assert.equal(seen.length, 1);
  game.tick(CHI_SECONDS + .1);
  assert.equal(lawn.items.snapshot().recentVisuals, undefined);
});

test('native hole uses five lanes, two pulls and a display-only replica with warning shakes', () => {
  let hole;
  const square = { placeKongfuChiHole(props) {
    return hole = { node: { isValid: true }, AbsorbCD: props.TimeBeforeAbsorbing, holeProps: props };
  } };
  assert.ok(placeChiHole(square));
  const p = hole.holeProps;
  assert.deepEqual(p.LanesToAffect, [0, 1, 2, 3, 4]);
  assert.equal(p.Column, 8);
  assert.equal(p.Direction, 1);
  assert.equal(Math.ceil(p.LifeSpan / p.PlantMovingTimeBetweenSquares), 2);
  assert.ok(placeChiHole(square, true, .5));
  assert.deepEqual(hole.holeProps.LanesToAffect, p.LanesToAffect);
  hole.AbsorbCD = 0;
  assert.deepEqual(hole.holeProps.LanesToAffect, []);
  assert.equal(placeChiHole(square, true, CHI_SECONDS), false);
  assert.equal(placeChiHole({}), false);
});

test('skipping non-rack terrain still counts toward two columns and restores the native push', t => {
  const previous = globalThis.System;
  t.after(() => { globalThis.System = previous; });
  const plant = { ID: 1 };
  const cells = Array.from({ length: 9 }, (_, cIndex) => ({
    cIndex, getAllPlants: () => plant.plantInLnC === cells[cIndex] ? [plant] : [],
    putPlantAvailable: () => cIndex !== 5 && cIndex !== 7,
    get righter() { return cells[this.cIndex + 1]; },
  }));
  const durations = [];
  const push = (p, damage, seconds) => durations.push(seconds);
  const mech = { pushPlantRight: push };
  globalThis.System = { get: () => ({ footballmech: mech }) };
  const hole = { node: { isValid: true }, absorbing: true, AbsorbCD: 0,
    characterUpdate() { mech.pushPlantRight(plant, 0, 1); } };
  const update = hole.characterUpdate;
  placeChiHole({ placeKongfuChiHole: () => hole });
  plant.plantInLnC = cells[4];
  hole.characterUpdate();
  assert.equal(mech.pushPlantRight, push);
  plant.plantInLnC = cells[6];
  hole.dead = true;
  hole.characterUpdate();
  assert.deepEqual(durations, [2]);
  assert.equal(hole.characterUpdate, update);
});

// The game scans right to left. A plantable square can still have occupants.
// If a recursive push fails, the original push discards the plant behind it.
async function nativeHole(t) {
  const plants = [], racks = new Set(), deaths = [], thrown = [];
  const cells = Array.from({ length: 9 }, (_, cIndex) => ({
    cIndex, lIndex: 0, isInLawn: () => true,
    getAllPlants: () => plants.filter(p => p.isAlive() && p.plantInLnC === cells[cIndex]),
    putPlantAvailable: () => !racks.has(cIndex),
    get tombstone() { return racks.has(cIndex) ? { Tombstone_Type: 'kongfu_rack_torch', isAlive: () => true } : null; },
    get lefter() { return cells[cIndex - 1]; },
    get righter() { return cells[cIndex + 1]; },
  }));
  class Plant {
    constructor(col) { this.ID = 1; this.uuid = 'plant-' + plants.length; this.plantInLnC = cells[col]; plants.push(this); }
    isAlive() { return !this.dead; }
    absorbedByChiHole(pos) { this.dead = true; this.absorbedAt = pos; }
    throwAway(left = true) { this.dead = true; thrown.push([this.uuid, left]); }
  }
  const mech = {
    pushPlantLeft(p) {
      if (p.invincible || p.fooding || p.leapTween || p.objdata?.CannotBePushedByFootballMech) return false;
      p.plantInLnC = p.plantInLnC.lefter;
      return true;
    },
    pushPlantRight(p, damage, seconds) {
      let dest = p.plantInLnC.righter;
      while (dest && !dest.putPlantAvailable(false, p.ID, false)) dest = dest.righter;
      const front = dest?.getAllPlants()[0];
      if (!dest || (front && !this.pushPlantRight(front, 0, seconds))) p.throwAway(false);
      else p.plantInLnC = dest;
      return true;
    },
  };
  const hole = { node: { isValid: true }, worldPosition: { x: 676, y: 100 },
    characterUpdate() {
      if (!this.absorbing) return;
      for (let i = 8; i >= 0; i--) {
        const p = plants.find(p => p.isAlive() && p.plantInLnC.cIndex === i);
        if (p) mech.pushPlantRight(p, 0, 1);
      }
    } };
  const Square = { placeKongfuChiHole: () => hole, SquareWidth: 80, getSquareWorldPosition: () => ({ x: 640, y: 100 }) };
  const previous = globalThis.System;
  globalThis.System = { get: () => ({ footballmech: mech }) };
  t.after(() => { globalThis.System = previous; });
  const engine = createEngine({ unsafe: { engine: { getCc: () => ({
    director: {}, js: { getClassByName: name => ({ Plant, Square })[name] },
  }) } } });
  await engine.init();
  const stop = engine.watchPlantDefeats((id, effect, source, position, before, direction) => deaths.push([id, effect, direction]));
  const items = new SceneItems({ engine });
  const original = hole.characterUpdate;
  assert.equal((await items.use(world.items[0])).ok, true);
  t.after(() => { items.close(); stop(); });
  return { Plant, cells, racks, hole, deaths, thrown, items, original, mech, engine };
}

test('a second-step rack throws only the stack reaching it, without recursive losses behind it', async t => {
  const { Plant, racks, hole, thrown, deaths } = await nativeHole(t);
  const plants = [new Plant(3), new Plant(4), new Plant(5)];
  racks.add(7);
  hole.absorbing = true;
  hole.characterUpdate();
  hole.characterUpdate();
  hole.characterUpdate();
  assert.deepEqual(thrown, [[plants[2].uuid, false]]);
  assert.deepEqual(deaths, [[plants[2].uuid, 'throwAway', 1]]);
  assert.deepEqual(plants.filter(p => p.isAlive()).map(p => p.plantInLnC.cIndex), [5, 6]);
});

test('a last-column rack throws to the right before the plant can reach the hole', async t => {
  const { Plant, racks, hole, thrown, deaths } = await nativeHole(t);
  const edge = new Plant(7);
  racks.add(8);
  hole.absorbing = true;
  hole.characterUpdate();
  hole.characterUpdate();
  assert.deepEqual(thrown, [[edge.uuid, false]]);
  assert.deepEqual(deaths, [[edge.uuid, 'throwAway', 1]]);
  assert.equal(edge.absorbedAt, undefined);
});

test('the unobstructed lawn edge still triggers black hole absorption', async t => {
  const { Plant, hole, thrown, deaths } = await nativeHole(t);
  const edge = new Plant(8);
  hole.absorbing = true;
  hole.characterUpdate();
  assert.deepEqual(thrown, []);
  assert.deepEqual(deaths, [[edge.uuid, 'chiHole', undefined]]);
  assert.deepEqual(edge.absorbedAt, hole.worldPosition);
});

test('native pushes throw toward the rack on either side, preserve immunity and restore both methods', async t => {
  const { Plant, cells, racks, engine, mech, thrown, deaths } = await nativeHole(t);
  const { pushPlantLeft, pushPlantRight } = mech;
  const stop = engine.watchRackCollisions();
  t.after(stop);
  racks.add(5);
  const a = new Plant(4), b = new Plant(4), c = new Plant(6), guard = new Plant(6);
  guard.invincible = true;
  assert.equal(mech.pushPlantLeft(guard), false);
  assert.deepEqual(thrown, []);
  guard.invincible = false;
  assert.equal(mech.pushPlantLeft(c), true);
  assert.equal(mech.pushPlantRight(a), true);
  assert.deepEqual(thrown, [[c.uuid, true], [guard.uuid, true], [a.uuid, false], [b.uuid, false]]);
  assert.deepEqual(deaths, thrown.map(([id, left]) => [id, 'throwAway', left ? -1 : 1]));
  const clear = new Plant(2);
  assert.ok(mech.pushPlantRight(clear));
  assert.equal(clear.plantInLnC, cells[3]);
  assert.equal(thrown.length, 4);
  stop();
  assert.equal(mech.pushPlantLeft, pushPlantLeft);
  assert.equal(mech.pushPlantRight, pushPlantRight);
});

test('leaving during the warning restores the native update without waiting for a tick', async t => {
  const { hole, original, items } = await nativeHole(t);
  assert.notEqual(hole.characterUpdate, original);
  items.close();
  assert.equal(hole.characterUpdate, original);
});

test('only live, committed weapon racks trigger a collision', async t => {
  const { Plant, cells, hole, thrown } = await nativeHole(t);
  const dest = cells[5];
  const plant = new Plant(4);
  const tomb = { Tombstone_Type: 'gravestone_egypt', isAlive() { return !this.dead; },
    node: { isValid: true }, tombInLnC: dest };
  Object.defineProperty(dest, 'tombstone', { value: tomb });
  dest.tombable = () => true;
  dest.SpawnGridItem = type => { tomb.Tombstone_Type = type; return tomb; };
  // A second obstacle makes this route impassable, without being a rack.
  dest.putPlantAvailable = cells[6].putPlantAvailable = () => false;
  hole.absorbing = true;
  hole.characterUpdate();
  const staged = await spawnWeaponRack({ getLnC: () => dest }, 0, 5, RACK_TYPES[0]);
  hole.characterUpdate();
  assert.equal(staged.ready(), true);
  staged.commit();
  tomb.dead = true;
  hole.characterUpdate();
  assert.deepEqual(thrown, []);
  tomb.dead = false;
  hole.characterUpdate();
  assert.deepEqual(thrown, [[plant.uuid, false]]);
});

test('missing native neighbors or placement methods never enter the destructive push path', async t => {
  const { Plant, cells, hole, mech, thrown } = await nativeHole(t);
  const plant = new Plant(4);
  const original = mech.pushPlantRight;
  hole.absorbing = true;
  for (const neighbor of [undefined, { cIndex: 5 }, { cIndex: 5, getAllPlants: () => [] }]) {
    cells[5] = neighbor;
    hole.characterUpdate();
    assert.equal(mech.pushPlantRight, original);
  }
  cells[4].getAllPlants = undefined;
  hole.characterUpdate();
  assert.equal(plant.plantInLnC, cells[4]);
  assert.deepEqual(thrown, []);
});

test('incomplete native geometry and rack adapters safely skip unsupported actions', async () => {
  const cell = { lIndex: 0, cIndex: 3, isInLawn: () => true };
  const plant = { plantInLnC: cell, worldPositionX: 10, isAlive: () => true, absorbedByChiHole: assert.fail };
  for (const square of [null, {}, { SquareWidth: 80 }, { getSquareWorldPosition: assert.fail },
    { SquareWidth: 80, getSquareWorldPosition: () => null }]) {
    assert.equal(chiPlantFrame(square, plant), undefined);
    assert.equal(absorbChiPlant(square, plant), false);
    moveChiPlant(square, { ...plant, leapTo: assert.fail }, { lane: 0, col: 4 });
    assert.equal(rackCell(square, 2, 5), undefined);
  }
  const square = { getLnC: () => cell };
  moveChiPlant(square, plant, { lane: 0, col: 4 });
  assert.equal(rackCell(square, 0, 4), undefined);
  cell.getAllPlants = () => [];
  assert.equal(rackCell(square, 0, 4), undefined);
  cell.tombable = () => true;
  assert.equal(rackCell(square, 0, 4), undefined);
  cell.SpawnGridItem = () => cell.tombstone = {
    node: { isValid: true }, isAlive: () => true, health: 800, tombInLnC: cell,
  };
  const rack = await spawnWeaponRack(square, 0, 4, RACK_TYPES[0]);
  rack.damage(20);
  rack.heal(10);
  rack.eliminate();
  assert.equal(cell.tombstone.health, 800);
});

test('the bot distinguishes first- and second-step rack collisions from an unobstructed edge', async () => {
  const bot = createBotLawn(world);
  const deaths = [];
  bot.engine.watchPlantDefeats((id, effect, source, position, before, direction) => deaths.push([id, effect, direction]));
  const plant = async (laneIndex, columnIndex) => (await bot.ctx.spawns.spawn({
    kind: 'plant', type: 'sunflower', at: { laneIndex, columnIndex },
  })).entities[0];
  const edge = await plant(2, 7), next = await plant(1, 4), clear = await plant(0, 8);
  const rack = bot.engine.spawnWeaponRack(2, 8, RACK_TYPES[0]);
  bot.engine.spawnWeaponRack(1, 6, RACK_TYPES[1]);
  bot.engine.placeChiHole();
  bot.step(CHI_START + .1);
  assert.equal(next.snapshot().columnIndex, 5);
  bot.step(1);
  assert.deepEqual(deaths, [[clear.id, 'chiHole', undefined], [edge.id, 'throwAway', 1], [next.id, 'throwAway', 1]]);
  assert.equal(edge.isAlive(), false);
  assert.equal(rack.isAlive(), true);
});

test('four distinct rear cells get independent native weapons, synchronized even if GP-Next omits them', async t => {
  const live = [];
  const engine = {
    canPlaceWeaponRack: (lane, col) => !(lane === 0 && col === 4),
    spawnWeaponRack(lane, col, type) {
      const rack = { id: 'rack-' + live.length, codename: type, laneIndex: lane, columnIndex: col, hp: 80 };
      live.push(rack);
      return rack;
    },
    listTombs: type => live.filter(rack => rack.codename === type),
  };
  const { lawn, use, econ, packets } = match(t, fakeGame(), engine);
  econ.t = 20;
  const rolls = [0, 0, .999, .999, 0, .25, 0, .5];
  lawn.items.random = () => rolls.shift();
  assert.equal(await use('weapon_rack'), null);
  assert.equal(econ.energy, 0);
  assert.equal(econ.stats.itemsUsed, 1);
  assert.deepEqual(live.map(r => [r.laneIndex, r.columnIndex, r.codename]), [
    [0, 5, 'kongfu_rack_torch'], [4, 8, 'kongfu_rack_helmet'], [0, 6, 'kongfu_rack_bomb'],
    [0, 7, 'kongfu_rack_flag'],
  ]);
  const game = fakeGame();
  const replica = new Replica({ ctx: game.ctx, world, send() {} });
  replica.begin();
  t.after(() => replica.stop());
  for (const packet of packets) replica.onMessage(packet);
  await flush();
  assert.deepEqual(game.find('tomb').map(r => [r.lane, r.col, r.codename, r.hp]).sort(),
    live.map(r => [r.laneIndex, r.columnIndex, r.codename, r.hp]).sort());
  live.splice(1, 1);
  lawn.sendSnapshot();
  replica.onMessage(packets.at(-1));
  assert.equal(game.find('tomb').length, 3);
  assert.equal(game.find('tomb', 'kongfu_rack_helmet').length, 0);
});

test('a pooled rack UUID reused on a different square replaces both loaded and pending copies', async t => {
  const game = fakeGame();
  const replica = new Replica({ ctx: game.ctx, world, send() {} });
  replica.begin();
  t.after(() => replica.stop());
  const snapshot = (lane, col) => replica.onSnapshot({ baseline: true, ents: [packEntity({
    id: 'tomb:reused', kind: 'tomb', type: 'kongfu_rack_torch', lane, col,
  })] });
  const positions = () => game.find('tomb').map(r => [r.lane, r.col]);
  snapshot(0, 4);
  await flush();
  snapshot(0, 7);
  await flush();
  assert.deepEqual(positions(), [[0, 7]]);
  snapshot(2, 7);
  snapshot(3, 8);
  await flush();
  assert.deepEqual(positions(), [[3, 8]]);
  snapshot(3, 8);
  await flush();
  assert.equal(game.spawned.length, 4);
});

test('refuse a crowded lawn, roll back incomplete placements and refund unavailable native skills', async t => {
  const engine = { canPlaceWeaponRack: (lane, col) => !lane && col < 7, spawnWeaponRack: assert.fail };
  const { use, econ } = match(t, fakeGame(), engine);
  econ.t = 20;
  assert.equal(await use('weapon_rack'), 'rack-space');
  assert.equal(econ.energy, 1);
  let spawned = 0, removed = 0;
  engine.canPlaceWeaponRack = lane => !lane;
  engine.spawnWeaponRack = () => ++spawned <= 2 ? { eliminate() { removed++; } } : null;
  assert.equal(await use('weapon_rack'), 'spawn-failed');
  assert.equal(removed, 2);
  assert.equal(econ.energy, 1);
  assert.equal(await use('black_hole'), 'unsupported');
  assert.equal(econ.energy, 1);
  assert.equal(econ.stats.itemsUsed, 0);
});

test('rack asset failure or lost space during loading leaves all plants untouched', async t => {
  let available = 4, attempts = 0;
  const engine = {
    canPlaceWeaponRack: (lane, col) => !lane && col < 4 + available,
    prepareWeaponRacks(types) {
      attempts++;
      assert.equal(types.length, 4);
      if (attempts === 1) throw new Error('missing rack');
      available = 3;
    },
    spawnWeaponRack: assert.fail,
  };
  const { use, econ } = match(t, fakeGame(), engine);
  econ.t = 20;
  assert.equal(await use('weapon_rack'), 'spawn-failed');
  assert.equal(await use('weapon_rack'), 'rack-space');
  assert.equal(econ.energy, 1);
  assert.equal(econ.stats.itemsUsed, 0);
});

test('rack throws report the full stack including a Turnip override, but ignore unrelated throws', async t => {
  const events = [];
  class Plant {
    constructor(uuid) { this.uuid = uuid; }
    isAlive() { return !this.dead; }
    throwAway() { this.normalThrowAway(); }
    normalThrowAway() { events.push(this.uuid); this.dead = true; }
  }
  class TurnipPlant extends Plant {
    throwAway() { this.normalThrowAway(); }
  }
  const stack = [new Plant('pumpkin'), new TurnipPlant('turnip')];
  const cell = {
    isInLawn: () => true,
    getAllPlants: () => stack.filter(p => p.isAlive()),
    tombable(checkTomb = true, checkPlants = true) {
      return !(checkTomb && this.tombstone) && !(checkPlants && this.getAllPlants().length);
    },
    SpawnGridItem(type, light, sound, allowPlants, checkLawn, particles) {
      assert.deepEqual([light, sound, allowPlants, checkLawn, particles], [false, false, true, true, false]);
      assert.equal(this.getAllPlants().length, 2);
      return this.tombstone = { uuid: 'rack', node: { isValid: true }, tombInLnC: this, isAlive: () => true,
        playSpawnParticle() { events.push(type); } };
    },
  };
  const Square = { getLnC: () => cell };
  const engine = createEngine({ unsafe: { engine: { getCc: () => ({
    director: {}, js: { getClassByName: name => ({ Plant, Square })[name] },
  }) } } });
  await engine.init();
  const defeats = [];
  t.after(engine.watchPlantDefeats((id, effect) => defeats.push([id, effect])));
  const place = replica => engine.spawnWeaponRack(2, 6, RACK_TYPES[1], replica);
  assert.ok(engine.canPlaceWeaponRack(2, 6));
  assert.equal(await place(true), undefined);
  for (const flag of ['invincible', 'fooding', 'leapTween']) {
    stack[1][flag] = true;
    assert.equal(await place(), undefined);
    stack[1][flag] = false;
  }
  cell.tombstone = {};
  assert.equal(await place(), undefined);
  cell.tombstone = null;
  assert.deepEqual(events, []);
  const rack = await place();
  assert.deepEqual(events, []);
  assert.ok(rack.ready());
  rack.commit();
  assert.deepEqual(events, ['pumpkin', 'turnip', RACK_TYPES[1]]);
  new TurnipPlant('other').throwAway();
  assert.deepEqual(defeats, [['pumpkin', 'throwAway'], ['turnip', 'throwAway']]);
  assert.equal(engine.canPlaceWeaponRack(2, 6), false);
});

test('failed, changed or cancelled rack batches never throw plants or leave late racks behind', async () => {
  for (const failure of ['occupied', 'rejected', 'protected', 'cancel', null]) {
    const thrown = [], cells = [];
    let resume;
    const wait = new Promise(resolve => { resume = resolve; });
    for (let col = 4; col < 8; col++) {
      const plant = { isAlive: () => !thrown.includes(col), throwAway: () => thrown.push(col) };
      cells[col] = {
        plant, isInLawn: () => true, getAllPlants: () => [plant],
        tombable(checkTomb) { return !checkTomb || !this.tombstone; },
        async SpawnGridItem() {
          if (col === 5 && failure === 'occupied') return;
          if (col === 5 && failure === 'rejected') throw new Error('load failed');
          if (col === 7) await wait;
          const cell = this;
          return this.tombstone = { node: { isValid: true }, tombInLnC: cell, isAlive: () => true,
            die() { cell.tombstone = null; } };
        },
      };
    }
    const square = { getLnC: (l, c) => !l && cells[c] };
    const items = new SceneItems({ world, random: () => 0, engine: {
      canPlaceWeaponRack: (l, c) => !!rackCell(square, l, c),
      spawnWeaponRack: (...args) => spawnWeaponRack(square, ...args),
    } });
    const pending = items.use(rackCard);
    await flush();
    assert.deepEqual(thrown, []);
    if (failure === 'protected') cells[6].plant.invincible = true;
    if (failure === 'cancel') items.close();
    resume();
    const result = await pending;
    assert.equal(result.ok, !failure, failure);
    assert.deepEqual(thrown, failure ? [] : [4, 5, 6, 7]);
    assert.equal(cells.filter(cell => cell.tombstone).length, failure ? 0 : 4);
    items.close();
  }
});

test('native racks use SpawnGridItem, respect occupancy and release only their own component', async () => {
  let calls = 0, died = 0;
  const cell = { isInLawn: () => true, getAllPlants: () => [], tombable: () => !cell.tombstone,
    SpawnGridItem(type) {
      calls++;
      assert.equal(type, 'kongfu_rack_flag');
      return cell.tombstone = { node: { isValid: true }, uuid: 'a', tombInLnC: cell,
        isAlive: () => true, health: 800, onDamaged() {}, die() { died++; } };
    } };
  const square = { getLnC: () => cell };
  const place = () => spawnWeaponRack(square, 2, 7, 'kongfu_rack_flag');
  cell.plantSpawning = true;
  assert.equal(await place(), undefined);
  cell.plantSpawning = false;
  const rack = await place();
  assert.equal(await place(), undefined);
  assert.equal(await spawnWeaponRack(square, 2, 7, 'unknown'), undefined);
  assert.equal(calls, 1);
  rack.damage(60);
  assert.equal(cell.tombstone.health, 740);
  cell.tombstone = {};
  rack.eliminate();
  assert.equal(died, 0);
});

test('replica follows the same plant through motion and plays its native absorption', async t => {
  const peer = fakeGame(), leaps = [], absorbed = [];
  const target = { isInLawn: () => true, lIndex: 1, cIndex: 8 };
  const plant = { plantInLnC: { lIndex: 1, cIndex: 7 }, leapTo(to, seconds) {
    this.plantInLnC = to;
    leaps.push([to.cIndex, seconds]);
  } };
  const replica = new Replica({ world, ctx: peer.ctx, send() {}, engine: {
    moveChiPlant: (id, e) => moveChiPlant({ getLnC: () => target }, plant, e),
    absorbChiPlant(id) { absorbed.push(id); peer.kill(id); return true; },
  } });
  replica.begin();
  t.after(() => replica.stop());
  const snapshot = (col, boardX) => replica.onSnapshot({ ents: [packEntity({
    id: 'p:1', kind: 'plant', type: 'sunflower', lane: 1, col, boardX,
  })] });
  snapshot(7, 7);
  await flush();
  snapshot(8, 7.25);
  snapshot(8, 7.5);
  assert.deepEqual(leaps, [[8, .75]]);
  assert.equal(peer.spawned.length, 1);
  replica.onMessage({ k: M.REMOVED, effect: 'chiHole', id: 'p:1' });
  assert.deepEqual(absorbed, ['e1']);
  assert.equal(peer.find('plant').length, 0);
});

test('rack helmets use their own native armor type on both sides', async t => {
  const previous = globalThis.System;
  t.after(() => { globalThis.System = previous; });
  const owner = { node: { isValid: true }, isAlive: () => true, armors: [], judgeTombDetectAsRack() {},
    armorParent() {}, throwAllArmors() {}, onArmorAdded() {} };
  const armor = { ID: 30, node: {}, initialize() {}, setDisplay() {} };
  globalThis.System = { get: name => name.endsWith('Armors.ts')
    ? { armorEnum: { dark_armor3: 39, kongfu_armor3: 30 }, armors: { async getArmor(type) {
      assert.equal(type, 'kongfu_armor3');
      return { id: 30, armor };
    } } } : { destroyPooly() {} } };
  const mirror = mirrorKnightHelmet(owner, assert.fail);
  assert.equal(mirror.sync(1600), false);
  await flush();
  assert.equal(knightHelmetHealth(owner), 1600);
  mirror.close();
});

test('a planted back half still accepts four racks without touching other squares', async t => {
  const bot = createBotLawn(world);
  const victims = [];
  for (let lane = 0; lane < 5; lane++) {
    for (let col = 3; col <= 8; col++) {
      const [p] = (await bot.ctx.spawns.spawn({ kind: 'plant', type: 'sunflower', at: { laneIndex: lane, columnIndex: col } })).entities;
      if (lane === 0 && col >= 4 && col <= 7) victims.push(p.id);
    }
  }
  const defeats = [];
  bot.engine.watchPlantDefeats((id, effect) => defeats.push([id, effect]));
  const items = new SceneItems({ ...bot, world, random: () => 0 });
  t.after(() => items.close());
  assert.ok((await items.use(rackCard)).ok);
  assert.deepEqual(defeats, victims.map(id => [id, 'throwAway']));
  assert.equal(bot.ctx.entities.list({ kind: 'plant' }).length, 26);
  assert.deepEqual(bot.ctx.entities.list({ kind: 'tomb' }).map(h => h.snapshot().columnIndex), [4, 5, 6, 7]);
  assert.equal(bot.engine.canPlaceWeaponRack(0, 4), false);
});

test('plant bot moves, absorbs and keeps occupied cells in sync, and zombies take the rolled weapon', async () => {
  const bot = createBotLawn(world);
  const spawn = async (kind, type, laneIndex, columnIndex) =>
    (await bot.ctx.spawns.spawn({ kind, type, at: { laneIndex, columnIndex } })).entities[0];
  const p = await spawn('plant', 'sunflower', 1, 2);
  const edge = await spawn('plant', 'wallnut', 4, 7);
  const items = new SceneItems({ ...bot, world, random: () => 0 });
  assert.ok((await items.use(world.items[0])).ok);
  bot.step(CHI_START + .1);
  assert.equal(p.snapshot().columnIndex, 3);
  bot.step(1);
  assert.equal(p.snapshot().columnIndex, 4);
  assert.ok(!edge.isAlive());
  assert.ok(bot.engine.canPlaceWeaponRack(1, 2));
  assert.ok(!bot.engine.canPlaceWeaponRack(1, 4));
  assert.ok((await items.use(rackCard)).ok);
  const racks = () => bot.ctx.entities.list({ kind: 'tomb' });
  assert.equal(racks().length, 4);
  assert.ok(racks().every(h => h.codename === RACK_TYPES[0]));
  await spawn('zombie', 'kongfu', 0, 6);
  bot.step(.1);
  assert.equal(racks().length, 3);
  assert.equal(bot.ctx.entities.list({ kind: 'zombie' })[0].codename, 'kongfu_torch');
  items.close();
});

test('weapon rack throws and black hole kills credit plantsKilled without refunding energy', async t => {
  const bot = createBotLawn(world);
  const { lawn, use, econ } = match(t, bot);
  econ.t = 20;
  const spawn = async (type, laneIndex, columnIndex) =>
    (await bot.ctx.spawns.spawn({ kind: 'plant', type, at: { laneIndex, columnIndex } })).entities[0];
  await spawn('sunflower', 0, 4);
  await spawn('wallnut', 0, 5);
  await spawn('sunflower', 0, 6);
  const absorbed = await spawn('sunflower', 1, 8);
  const victim = await spawn('sunflower', 2, 0);
  lawn.items.random = () => 0;
  assert.equal(await use('weapon_rack'), null);
  assert.equal(econ.energy, 0);
  assert.equal(econ.cooldownLeft('weapon_rack'), 20);
  assert.equal(econ.stats.plantsKilled, 3);
  econ.energy = 1;
  assert.equal(await use('black_hole'), null);
  assert.equal(econ.energy, 0);
  assert.equal(econ.cooldownLeft('black_hole'), 20);
  bot.step(CHI_START + .1);
  assert.equal(absorbed.isAlive(), false);
  assert.equal(econ.stats.plantsKilled, 4);
  assert.equal(econ.energy, 0);
  victim.damage(300, { team: 'zombie' });
  assert.equal(econ.energy, 1, 'ordinary zombie kill still grants energy');
});
