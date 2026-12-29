import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { buildTables, DATA_FILES } from '../mod/src/data/tables.js';
import { SceneItems, playItemVisual } from '../mod/src/game/items.js';
import { castThunder, mirrorSkyCharges, playThunder, skyCharges, startTurbulence } from '../mod/src/game/sky.js';
import { Replica } from '../mod/src/game/replica.js';
import { M } from '../shared/protocol.js';
import { createBotLawn } from '../tools/bot-lawn.js';
import { fakeGame } from './fakeGame.js';
import { LocalMatch } from './localMatch.js';

const world = buildTables(Object.fromEntries(Object.entries(DATA_FILES).map(([k, path]) =>
  [k, fs.readFileSync(new URL('../mod/' + path, import.meta.url), 'utf8')]))).world('sky');
const [thunder, wind] = world.items;

test('Sky skill icons ship as RGBA PNGs within the 256 px limit', () => {
  for (const { texture } of [thunder, wind]) {
    const png = fs.readFileSync(new URL('../mod/' + texture, import.meta.url));
    assert.equal(png.toString('hex', 0, 8), '89504e470d0a1a0a');
    assert.equal(png[25], 6, 'PNG color type must include alpha');
    for (const size of [png.readUInt32BE(16), png.readUInt32BE(20)]) assert.ok(size > 0 && size <= 256);
  }
});

function modules(t, exports) {
  const original = globalThis.System;
  globalThis.System = { get: path => exports[path.split('/').pop().slice(0, -3)] };
  t.after(() => { globalThis.System = original; });
}

function match(t, engine) {
  const game = fakeGame(), packets = [], local = [];
  const lawn = new LocalMatch({ world, ctx: game.ctx, engine, loadout: { zombies: ['sky'] },
    send: msg => packets.push(structuredClone(msg)), onVisual: v => local.push(v) });
  lawn.begin();
  t.after(() => lawn.stop());
  let seq = 0;
  async function cast(id, n = ++seq) {
    await lawn.onCommand({ id, seq: n, lane: null, col: null });
    assert.equal(packets.at(-1).k, M.ACK);
    return packets.at(-1).reason;
  }
  return { game, lawn, packets, local, cast };
}

class Zombie {
  walkPixelPerSecond(slow = 1) { return 100 * slow; }
}
class Plant {
  constructor(lane, col, props = {}) {
    this.plantInLnC = { lIndex: lane, cIndex: col };
    this.eaterDetectable = this.smasherDetectable = true;
    this.anmControl = { fixTimeScale: value => { this.rate = value; } };
    this.hits = 0;
    Object.assign(this, props);
  }
  get bodyRec() { return 'solid'; }
  shouldSpeedScale() { return this.stunned > 0 ? 0 : 1; }
  specialPlantUpdate() { this.hits++; }
  specialPlantUpdateForce() { this.hits++; }
  animationListener() { this.hits++; }
  food() { return true; }
  characterOnDisable() { this.disabled = true; }
}
const windEngine = list => ({ startTurbulence: () => startTurbulence(Zombie, { cm: {}, pool: () => list }) });

test('wind costs two, affects deck fliers and pot stacks, pauses, stops speed at 3s and stun at 4s', async t => {
  modules(t, { CharacterManager: { Rectangle: class {} } });
  const cell = { lIndex: 0, cIndex: 7, hasFloawerPot: true };
  const ground = new Plant(1, 1), flying = new Plant(3, 0, { flyingPlant: true });
  const pot = new Plant(0, 7, { plantInLnC: cell, TAGS: ['floawerPot'], eaterDetectable: false });
  const top = new Plant(0, 7, { plantInLnC: cell, invincible: true });
  const list = [ground, flying, pot, top];
  const z = new Zombie(), speed = z.walkPixelPerSecond;
  const { game, cast, lawn, packets } = match(t, windEngine(list));
  assert.equal(await cast(wind.id), 'locked');
  for (let i = 0; i < 15; i++) game.tick(1);
  assert.equal(await cast(wind.id), 'energy');
  assert.equal(z.walkPixelPerSecond(), 100);
  for (let i = 0; i < 15; i++) game.tick(1);
  assert.equal(await cast(wind.id), null);
  assert.equal(lawn.econ.energy, 0);
  assert.equal(lawn.econ.cooldownLeft(wind.id), 20);
  const scene = packets.findLast(p => p.k === M.SNAP).sceneItems;
  assert.deepEqual(scene.turbulence, { age: 0, cells: [[3, 0], [0, 7]] });
  assert.equal(z.walkPixelPerSecond(.5), 65);
  assert.equal(new Zombie().walkPixelPerSecond(), 130);
  z.hypnotized = true;
  assert.equal(z.walkPixelPerSecond(), 100);
  for (const p of list) {
    p.specialPlantUpdate();
    p.specialPlantUpdateForce();
    p.animationListener();
    assert.equal(p.hits, p === ground ? 3 : 0);
    assert.equal(p.eaterDetectable, p === ground);
    assert.equal(p.smasherDetectable, p === ground);
    assert.equal(p.bodyRec === 'solid', p === ground);
    assert.equal(p.food(), p === ground);
  }
  lawn.onMessage({ k: M.PAUSE, paused: true });
  game.tick(2);
  assert.equal(lawn.items.snapshot().turbulence.age, 0);
  lawn.onMessage({ k: M.PAUSE, paused: false });
  const late = new Plant(4, 8, { TAGS: ['fly'] });
  list.push(late);
  game.tick(2.99);
  assert.equal(late.rate, 0);
  assert.equal(new Zombie().walkPixelPerSecond(), 130);
  game.tick(.01);
  assert.equal(z.walkPixelPerSecond, speed);
  const after = new Plant(4, 5, { flyingPlant: true });
  list.push(after);
  game.tick(.99);
  assert.equal(after.food(), true);
  assert.equal(top.eaterDetectable, false);
  assert.equal(late.food(), false);
  top.stunned = 5; // Another source survives recovery.
  game.tick(.01);
  assert.equal(lawn.items.snapshot().turbulence, undefined);
  assert.equal(late.rate, 1);
  assert.equal(top.rate, 0);
  assert.equal(pot.eaterDetectable, false);
  assert.equal(top.eaterDetectable, true);
  assert.equal(flying.bodyRec, 'solid');
  flying.specialPlantUpdate();
  assert.equal(flying.hits, 1);
});

test('recast refreshes without stacking, recycling and closing undo all hooks', async t => {
  const plant = new Plant(0, 5, { flyingPlant: true });
  const { game, lawn, cast } = match(t, windEngine([plant]));
  lawn.econ.t = 15;
  lawn.econ.energy = 5;
  await cast(wind.id);
  game.tick(2);
  assert.equal(await cast(wind.id), 'cooldown');
  lawn.econ.t += 19;
  assert.equal(await cast(wind.id), null);
  game.tick(1.5);
  assert.equal(new Zombie().walkPixelPerSecond(), 130);
  plant.characterOnDisable();
  plant.flyingPlant = false;
  game.tick(.25);
  assert.deepEqual(lawn.items.snapshot().turbulence.cells, []);
  assert.equal(plant.food(), true);
  plant.flyingPlant = true;
  game.tick(.1);
  assert.equal(plant.food(), false);
  lawn.stop();
  assert.equal(new Zombie().walkPixelPerSecond(), 100);
  assert.equal(plant.food(), true);
  assert.equal(plant.smasherDetectable, true);
});

test('wind rolls back earlier plants and zombie movement if a native controller fails', async t => {
  const flyer = new Plant(0, 4, { flyingPlant: true });
  const broken = new Plant(1, 5, { flyingPlant: true, anmControl: { fixTimeScale() { throw new Error('disposed'); } } });
  const { lawn, cast } = match(t, windEngine([flyer, broken]));
  lawn.econ.t = 15;
  lawn.econ.energy = 2;
  assert.equal(await cast(wind.id), 'unsupported');
  assert.equal(lawn.econ.energy, 2);
  assert.equal(new Zombie().walkPixelPerSecond(), 100);
  for (const p of [flyer, broken]) {
    assert.equal(p.eaterDetectable, true);
    assert.equal(p.food(), true);
  }
});

test('drone and parachute movement accelerate without increasing attack timers', t => {
  class Drone extends Zombie {
    specialZombieUpdateIgnoredLogic(dt) {
      this.time = dt;
      this.worldPositionX = (this._vx = 10) * dt;
      this.worldPositionY = (this._vy = -20) * dt;
    }
  }
  class Imp extends Zombie {
    specialZombieUpdate(scaled, dt) { return [scaled, dt]; }
  }
  modules(t, { SkyDroneZombie: { SkyDroneZombie: Drone }, SkyImpZombie: { SkyImpZombie: Imp } });
  const items = new SceneItems({ world, engine: windEngine([]) });
  t.after(() => items.close());
  items.turbulence();
  const drone = new Drone(), imp = new Imp();
  drone.specialZombieUpdateIgnoredLogic(.5);
  assert.deepEqual([drone.worldPositionX, drone.worldPositionY, drone.time], [6.5, -13, .5]);
  assert.deepEqual(imp.specialZombieUpdate(1, 2), [1, 2]);
  imp.jumping = true;
  assert.deepEqual(imp.specialZombieUpdate(1, 2), [1, 2.6]);
});

test('wind accelerates only Sky Zomboss movement and restores existing or replaced tweens', t => {
  class Mech extends Zombie {}
  const mech = new Mech(), other = new Zombie();
  const tween = scale => ({ getTimeScale: () => scale, timeScale: n => { scale = n; } });
  const jump = mech.moveTween = tween(.5);
  other.moveTween = mech.rushTween = tween(1);
  modules(t, { SkyZombossMechZombie: { SkyZombossMechZombie: Mech },
    CharacterManager: { ZombiePool: { cm: {}, pool: () => [mech, other] } } });
  const wind = windEngine([]).startTurbulence();
  t.after(() => wind.close());
  wind.update(true);
  wind.update(true);
  assert.equal(jump.getTimeScale(), .65);
  assert.equal(mech.rushTween.getTimeScale(), 1);
  const replacement = mech.moveTween = tween(1);
  wind.update(true);
  assert.equal(jump.getTimeScale(), .5);
  assert.equal(replacement.getTimeScale(), 1.3);
  mech.hypnotized = true;
  wind.update(true);
  assert.equal(replacement.getTimeScale(), 1);
  mech.hypnotized = false;
  wind.update(true);
  wind.update(false);
  assert.equal(replacement.getTimeScale(), 1);
  wind.update(true);
  replacement.timeScale(.25);
  wind.close();
  assert.equal(replacement.getTimeScale(), .25);
});

test('even a throwing movement cleanup restores all stunned plants', t => {
  modules(t, { CharacterManager: { Rectangle: class {} } });
  const flyers = [0, 1].map(l => new Plant(l, 5, { flyingPlant: true }));
  const original = Zombie.prototype.walkPixelPerSecond;
  const prototype = new Proxy({ walkPixelPerSecond: original }, {
    defineProperty(target, key, desc) {
      Reflect.defineProperty(target, key, desc);
      if (desc.value === original) throw new Error('movement cleanup');
      return true;
    },
  });
  const wind = startTurbulence({ prototype }, { cm: {}, pool: () => flyers });
  wind.update(true);
  assert.throws(() => wind.close(), /movement cleanup/);
  for (const p of flyers) {
    assert.equal(p.bodyRec, 'solid');
    assert.ok(p.eaterDetectable && p.smasherDetectable);
    assert.equal(p.food, Plant.prototype.food);
    assert.equal(p.rate, 1);
  }
  wind.close();
});

test('overlapping native thunder requests cannot mix chains or leak the observer on failure or abort', async t => {
  class LnC { addSkyCharge() {} }
  const cell = Object.assign(new LnC(), { lIndex: 1, cIndex: 4 });
  const original = LnC.prototype.addSkyCharge;
  const pool = { cm: {} };
  modules(t, { LnC: { LnC }, CharacterManager: { PlantPool: pool } });
  let resume;
  const controller = { async readWave_ThunderChargeWaveAction({ Thunders }) {
    Thunders[0].Sign = 1;
    await new Promise(resolve => { resume = resolve; });
    cell.addSkyCharge(1);
  } };
  assert.equal(startTurbulence(Zombie, pool), undefined);
  assert.equal((await castThunder(controller, 3)).reason, 'unsupported');
  pool.pool = () => [{ plantInLnC: cell }];
  const first = castThunder(controller, 3);
  assert.equal((await castThunder({ ...controller }, 3)).reason, 'busy');
  resume();
  assert.deepEqual((await first).visual, { handler: 'thunder', cells: [[1, 4]], sign: 1 });
  assert.equal(LnC.prototype.addSkyCharge, original);
  await assert.rejects(castThunder({ readWave_ThunderChargeWaveAction() { throw new Error('wave failed'); } }, 3), /wave failed/);
  assert.equal(LnC.prototype.addSkyCharge, original);
  const abort = new AbortController();
  const cancelled = castThunder(controller, 3, abort.signal);
  abort.abort();
  assert.equal(LnC.prototype.addSkyCharge, original);
  resume();
  assert.equal((await cancelled).reason, 'match-over');
  const retry = castThunder(controller, 3);
  resume();
  assert.ok((await retry).ok);
  assert.equal(LnC.prototype.addSkyCharge, original);
});

test('missing native thunder resources, geometry and charge methods skip effects and free invalid nodes', t => {
  const particle = {}, destroyed = [];
  let component, created = 0;
  const pools = { instantiatePooly: () => null };
  modules(t, { Particles: { particle }, NodePools: pools, LightningReed: { lightningreed: { spawnParticleLink() {} } },
    SkyChargeParticle: { SkyChargeParticle: class {} } });
  const cell = {}, square = { getLnC: () => cell };
  const bolt = { cells: [[0, 4], [1, 5]], sign: 1 };
  assert.equal(playThunder(square, bolt), false);
  cell.inLane = { prjLayer: {} };
  cell.plantPoint = { worldPosition: {} };
  assert.equal(playThunder(square, bolt), false);
  cell.plantPoint.worldPosition.toVec2 = () => ({});
  for (const key of ['skyThunderPositive', 'skyThunderLinkPositive', 'skyThunderHitPositive']) {
    assert.equal(playThunder(square, bolt), false);
    particle[key] = () => key;
  }
  assert.equal(playThunder(square, bolt), false);
  particle.skycharge = () => 'charge';
  assert.equal(mirrorSkyCharges(square), undefined);
  pools.NodePools = { destroyPooly: node => destroyed.push(node) };
  pools.instantiatePooly = () => ({ id: ++created, getComponent: () => component });
  const view = mirrorSkyCharges(square);
  const sync = () => view.sync([[0, 4, 1]]);
  cell.plantPoint = null;
  sync();
  cell.plantPoint = { worldPosition: {} };
  cell.inLane = null;
  sync();
  assert.equal(created, 0);
  cell.inLane = { prjLayer: {} };
  for (component of [null, { die() {} }, { setCharge() {} }, { setCharge() {}, die() {} }]) sync();
  assert.equal(destroyed.length, 3);
  view.close();
  assert.equal(destroyed.length, 4);
});

test('native thunder picks its own chain once, refunds empty casts and mirrors polarity without damage', async t => {
  class LnC {
    constructor(lIndex, cIndex) {
      Object.assign(this, { lIndex, cIndex, inLane: { prjLayer: lIndex }, plantPoint: { worldPosition: { toVec2: () => cIndex } } });
    }
    addSkyCharge(sign) { this.SkyChargePSD = { currentCharge: sign }; }
  }
  const cells = [new LnC(2, 3), new LnC(1, 4)];
  const square = { getLnC: (l, c) => cells.find(x => x.lIndex === l && x.cIndex === c) };
  let calls = 0;
  const plants = [], links = [], sounds = [], displays = [];
  modules(t, {
    LnC: { LnC }, CharacterManager: { PlantPool: { cm: {}, pool: () => plants } },
    Particles: { particle: { skyThunderNegative: () => 'bolt', skyThunderLinkNegative: () => 'link',
      skyThunderHitNegative: () => 'hit', skycharge: () => 'charge' } },
    NodePools: { NodePools: { destroyPooly() {} }, instantiatePooly(type) {
      const component = { setCharge(n) { this.currentCharge = n; }, die() { this.dead = true; } };
      displays.push({ type, component });
      return { getComponent: () => component };
    } },
    SkyChargeParticle: { SkyChargeParticle: class {} },
    LightningReed: { lightningreed: { spawnParticleLink: (...a) => links.push(a) } },
    SoundRescourses: { sounds: { playSkyThunderSound: () => sounds.push(1) } },
  });
  const controller = { async readWave_ThunderChargeWaveAction({ Thunders }) {
    calls++;
    assert.deepEqual(Thunders, [{ LinkedPlantCount: 3 }]);
    Thunders[0].Sign = -1;
    for (const c of cells) c.addSkyCharge(-1);
  } };
  const original = LnC.prototype.addSkyCharge;
  const { lawn, cast, local, packets } = match(t, {
    castThunder: (...args) => castThunder(controller, ...args), skyCharges: () => skyCharges(square),
  });
  assert.equal(await cast(thunder.id), 'locked');
  lawn.econ.t = 15;
  assert.equal(await cast(thunder.id), 'no-target');
  assert.equal(lawn.econ.energy, 1);
  plants.push({ plantInLnC: cells[0] });
  assert.equal(await cast(thunder.id), null);
  assert.equal(await cast(thunder.id, 3), null);
  assert.equal(calls, 1);
  assert.equal(lawn.econ.energy, 0);
  assert.equal(lawn.econ.cooldownLeft(thunder.id), 12);
  assert.equal(LnC.prototype.addSkyCharge, original);
  assert.equal(local.length, 0);
  const [event] = packets.filter(p => p.k === M.ITEM);
  assert.deepEqual(event.cells, [[2, 3], [1, 4]]);
  assert.equal(playItemVisual({ playThunder: v => playThunder(square, v) }, event), true);
  assert.deepEqual(links, [[3, 4, 'link', 'hit', 2]]);
  assert.equal(sounds.length, 1);
  const charges = packets.findLast(p => p.k === M.SNAP).sceneItems.thunder;
  assert.deepEqual(charges, [[1, 4, -1], [2, 3, -1]]);
  const view = mirrorSkyCharges(square);
  view.sync(charges);
  view.sync(charges);
  assert.equal(displays.length, 3);
  view.sync([[1, 4, 0]]);
  assert.equal(displays[1].component.currentCharge, 0);
  assert.equal(displays[2].component.dead, true);
  assert.equal(cells[1].SkyChargePSD.currentCharge, -1);
});

test('replica uses configured skills to resume the remaining stun and rejects off-board cells', t => {
  const replica = new Replica({ world: { id: 'custom', items: [wind] }, ctx: fakeGame().ctx, send() {} });
  replica.begin();
  t.after(() => replica.stop());
  const baseline = { k: M.SNAP, frame: 1, at: 68, baseline: true, ents: [] };
  replica.onMessage({ ...baseline, sceneItems: { turbulence: { age: 3.5, cells: [[3, 6], [-1, 0], [0, 9], null] } } });
  assert.deepEqual(replica.wind, { start: 64.5, cells: [[3, 6]] });
  replica.onMessage({ ...baseline, at: 68.5, frame: 2 });
  assert.equal(replica.wind, null);
});

test('CLI lawn grows a flying shooter, accepts both skills and lets a boosted pilot pass', async t => {
  const game = createBotLawn(world);
  const packets = [];
  const lawn = new LocalMatch({ world, ctx: game.ctx, engine: game.engine, loadout: { zombies: ['sky'] },
    testMode: true, send: msg => packets.push(msg) });
  lawn.begin();
  t.after(() => lawn.stop());
  await lawn.onCommand({ id: 'sky', seq: 1, lane: 2, col: 8 });
  game.step(.1);
  const [shooter] = game.ctx.entities.list({ kind: 'plant' });
  assert.equal(shooter.codename, 'skyshooter');
  assert.equal(shooter.snapshot().columnIndex, 3);
  await lawn.onCommand({ id: thunder.id, seq: 2 });
  const bolt = packets.find(p => p.k === M.ITEM);
  assert.deepEqual(bolt.cells, [[2, 3]]);
  assert.deepEqual(lawn.items.snapshot().thunder, [[2, 3, bolt.sign]]);
  const [pilot] = game.ctx.entities.list({ kind: 'zombie' });
  game.step(3.1);
  pilot.moveToCell(2, 4);
  const before = pilot.snapshot().position.x;
  await lawn.onCommand({ id: wind.id, seq: 3 });
  assert.deepEqual(lawn.items.snapshot().turbulence.cells, [[2, 3]]);
  for (let i = 0; i < 30; i++) game.step(.1);
  const after = pilot.snapshot().position.x;
  assert.ok(Math.abs(before - after - .26 * 1.3 * 3) < 1e-8);
  assert.equal(shooter.snapshot().health.totalCurrent, 300);
  assert.deepEqual(game.engine.watchProjectiles().snapshot(), []);
  game.step(1);
  assert.ok(Math.abs(after - pilot.snapshot().position.x - .26) < 1e-8);
  assert.equal(lawn.items.wind, null);
});
