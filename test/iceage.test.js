import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { buildTables, DATA_FILES } from '../mod/src/data/tables.js';
import { createEngine } from '../mod/src/game/engine.js';
import { ICEBLOCK_TYPE } from '../mod/src/game/iceage.js';
import { playItemVisual } from '../mod/src/game/items.js';
import { Replica } from '../mod/src/game/replica.js';
import { M, unpackEntity } from '../shared/protocol.js';
import { createBotLawn } from '../tools/bot-lawn.js';
import { fakeGame, flush } from './fakeGame.js';
import { LocalMatch } from './localMatch.js';

const world = buildTables(Object.fromEntries(Object.entries(DATA_FILES).map(([key, file]) =>
  [key, fs.readFileSync(new URL('../mod/' + file, import.meta.url), 'utf8')]))).world('iceage');
const [card, frostArmor] = world.items;

function match(t, game, engine) {
  const packets = [], local = [];
  const lawn = new LocalMatch({ world, ctx: game.ctx, engine, loadout: { zombies: ['iceage'] },
    send: msg => packets.push(structuredClone(msg)), onVisual: msg => local.push(msg) });
  lawn.begin();
  t.after(() => lawn.stop());
  async function cast(seq, item = card) {
    await lawn.onCommand({ id: item.id, seq });
    assert.equal(packets.at(-1).k, M.ACK);
    return packets.at(-1).reason;
  }
  return { lawn, packets, local, cast };
}

class Wearer {
  constructor(uuid, props) { Object.assign(this, { uuid, health: 500 }, props); }
  isAlive() { return !this.dead; }
  damageScale() { return this.scale ?? 1; }
  defaultDealDamage(hit) {
    this.lastHit = hit;
    if (!this.invincible) this.health -= hit.damage * this.damageScale();
    return this.health;
  }
  characterOnDisable() { this.disabled = true; }
}

const hit = (damage, damageType = 0) => Object.freeze({
  damage, damageType, armorProtection: true,
  replaceDamage(value) { return { ...this, damage: value }; },
});

function frostEngine(t, pool) {
  return native(t, {}, pool, { CharacterManager: {
    ZombieDamageType: { fire: 7 }, ZombiePool: { cm: {}, pool: () => pool },
  } });
}

test('frost armor costs two, covers current allies and bosses, and refreshes only missing durability', async t => {
  const png = fs.readFileSync(new URL('../mod/' + frostArmor.texture, import.meta.url));
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20), png[25]], [256, 256, 6]);
  const units = [];
  const { lawn, cast } = match(t, fakeGame(), await frostEngine(t, units));
  assert.equal(await cast(1, frostArmor), 'locked');
  lawn.econ.t = 20;
  assert.equal(await cast(2, frostArmor), 'energy');
  lawn.econ.energy = 4;
  const enemy = new Wearer('enemy', { hypnotized: true });
  units.push(enemy, new Wearer('dead', { dead: true }));
  assert.equal(await cast(3, frostArmor), 'no-target');
  assert.equal(lawn.econ.energy, 4);
  const cone = new Wearer('cone', { armors: [{ health: 91 }] });
  const boss = new Wearer('boss', { isBoss: true, invincible: true });
  units.push(cone, boss);
  assert.equal(await cast(4, frostArmor), null);
  assert.equal(lawn.econ.energy, 2);
  assert.equal(lawn.econ.cooldownLeft(frostArmor.id), 25);
  const shield = lawn.items.frostArmor;
  const wrapper = cone.defaultDealDamage;
  assert.equal(shield.hp('enemy'), undefined);
  assert.equal(shield.hp('dead'), undefined);
  assert.equal(shield.hp('boss'), 300);
  assert.equal(await cast(5, frostArmor), 'cooldown');
  lawn.econ.t += 25;
  assert.equal(await cast(6, frostArmor), 'no-target');
  assert.equal(lawn.econ.energy, 2);
  const later = new Wearer('later');
  units.push(later);
  later.defaultDealDamage(hit(30));
  assert.equal(later.health, 470);
  assert.equal(cone.defaultDealDamage(hit(100)), 500);
  assert.equal(shield.hp('cone'), 200);
  assert.equal(cone.armors[0].health, 91);
  boss.defaultDealDamage(hit(70, 7));
  assert.equal(shield.hp('boss'), 300);
  assert.equal(await cast(4, frostArmor), null, 'replayed command');
  assert.equal(shield.hp('cone'), 200);
  assert.equal(await cast(7, frostArmor), null);
  assert.equal(lawn.econ.energy, 0);
  assert.equal(lawn.econ.stats.itemsUsed, 2);
  assert.equal(cone.defaultDealDamage, wrapper);
  assert.equal(shield.hp('cone'), 300);
  assert.equal(shield.hp('later'), 300);
  cone.defaultDealDamage(hit(300));
  assert.equal(cone.defaultDealDamage, Wearer.prototype.defaultDealDamage);
  assert.equal(cone.health, 500);
  assert.equal(shield.hp('cone'), undefined);
});

test('fire melts twice the ice without amplifying overflow or mutating a shared attack', async t => {
  const z = new Wearer('a', { chill: 3, freeze: 1 }), resistant = new Wearer('b', { scale: .5 });
  const armor = (await frostEngine(t, [z, resistant])).createFrostArmor();
  t.after(() => armor.close());
  assert.ok(armor.cast().ok);
  z.defaultDealDamage(hit(100, 7));
  assert.deepEqual([armor.hp('a'), z.chill, z.freeze, z.health], [100, 0, 0, 500]);
  const blast = hit(80, 7);
  z.defaultDealDamage(blast);
  assert.equal(z.health, 470);
  assert.equal(z.lastHit.damage, 30);
  assert.equal(z.lastHit.damageType, 7);
  assert.equal(z.lastHit.armorProtection, true);
  assert.equal(blast.damage, 80);
  resistant.defaultDealDamage(blast);
  assert.equal(armor.hp('b'), 220);
  resistant.defaultDealDamage(hit(500));
  assert.equal(resistant.health, 470);
  assert.equal(resistant.lastHit.damage, 60);
});

test('hypnosis, recycling and match end release ice, and a failed cast rolls back new hooks', async t => {
  const first = new Wearer('a'), recycled = new Wearer('b'), last = new Wearer('c');
  const units = [first, recycled, last];
  const armor = (await frostEngine(t, units)).createFrostArmor();
  assert.ok(armor.cast().ok);
  first.hypnotized = true;
  first.defaultDealDamage(hit(30));
  assert.equal(first.health, 470);
  assert.equal(armor.hp('a'), undefined);
  recycled.characterOnDisable();
  assert.equal(recycled.disabled, true);
  assert.equal(armor.hp('b'), undefined);
  recycled.defaultDealDamage(hit(20));
  assert.equal(recycled.health, 480);
  last.defaultDealDamage(hit(10));
  units.push(Object.preventExtensions(new Wearer('unsupported')));
  assert.equal(armor.cast().reason, 'unsupported');
  assert.equal(armor.hp('b'), undefined);
  assert.equal(armor.hp('c'), 290);
  assert.equal(recycled.defaultDealDamage, Wearer.prototype.defaultDealDamage);
  armor.close();
  for (const z of units) {
    assert.equal(z.defaultDealDamage, Wearer.prototype.defaultDealDamage);
    assert.equal(z.characterOnDisable, Wearer.prototype.characterOnDisable);
  }
});

test('a failing armor cleanup does not interrupt the rest of lawn shutdown', t => {
  const { lawn } = match(t, fakeGame(), {});
  const errors = [];
  lawn.items.log = message => errors.push(message);
  lawn.items.frostArmor = { close() { throw new Error('armor unavailable'); } };
  lawn.stop();
  assert.deepEqual(errors, ['frost armor cleanup: armor unavailable']);
  assert.equal(lawn.items.frostArmor, null);
  assert.equal(lawn.offs.length, 0);
});

test('bot lawn and entity frames keep armor damage separate from ordinary HP', async t => {
  const game = createBotLawn(world);
  const { lawn, cast, packets } = match(t, game, game.engine);
  const spawn = await game.ctx.spawns.spawn({ kind: 'zombie', type: 'iceage', at: { laneIndex: 1, columnIndex: 8 } });
  const [z] = spawn.entities;
  lawn.econ.t = 20;
  lawn.econ.energy = 2;
  assert.equal(await cast(1, frostArmor), null);
  const sample = () => {
    lawn.sendSnapshot(true);
    return unpackEntity(packets.at(-1).ents.find(e => e[1] === 'zombie'));
  };
  assert.equal(sample().frostHp, 300);
  z.damage(100, { damageType: 'fire' });
  assert.equal(sample().frostHp, 100);
  assert.equal(sample().hp, null);
  z.damage(150);
  assert.equal(sample().frostHp, 0);
  z.damage(139);
  assert.equal(z.isAlive(), true);
  z.damage(1);
  assert.equal(z.isAlive(), false);
});

test('shield positions use the local rendered bounds, camera scale and current durability', async t => {
  const original = globalThis.document;
  t.after(() => { globalThis.document = original; });
  const rect = { left: 24, top: 32, width: 800, height: 450 };
  globalThis.document = { getElementById: () => ({ getBoundingClientRect: () => rect }) };
  const units = [
    new Wearer('walker', { bodyRecReal: { prjX: () => ({ x: 300, y: 400 }), prjY: () => ({ x: 100, y: 200 }) } }),
    new Wearer('small', { worldPositionX: 300, worldPositionY: 40, height: 20 }),
    new Wearer('unprotected'),
  ];
  const engine = await frostEngine(t, units);
  const cc = engine.cc;
  cc.Vec3 = class { constructor(x, y) { Object.assign(this, { x, y }); } };
  const camera = { camera: { width: 1600, height: 900 }, worldToScreen: v => v };
  const getClass = cc.js.getClassByName;
  cc.js.getClassByName = name => name === 'UIInGame' ? { component: { CameraLawn: camera } } : getClass(name);
  const view = engine.frostArmorView(id => ({ walker: 75, small: 300 })[id]);
  assert.equal(view.rect, rect);
  assert.equal(view.shields.length, 2);
  assert.deepEqual(view.shields[0], { id: 'walker', hp: 75, size: 27, x: 175 - 27 * .35, y: 380 });
  assert.deepEqual(view.shields[1], { id: 'small', hp: 300, size: 24, x: 150 - 24 * .35, y: 400 });
});

async function native(t, controller, zombies = [], modules = {}, grid = {}, frames = {}) {
  const original = globalThis.System;
  const exports = { Particles: { particle: { snowStorm: () => 'snow', chillWind: () => 'wind' } },
    Tombs: { TombEnum: { [ICEBLOCK_TYPE]: 21 } }, ...modules };
  globalThis.System = { get: path => exports[path.split('/').at(-1).slice(0, -3)] };
  t.after(() => { globalThis.System = original; });
  const square = { SquareWidth: 80, getSquareWorldPosition: () => ({ x: 10 }),
    getLane: lane => ({ chillWind() {}, zombiePool: () => zombies.filter(z => z.lIndex === lane) }), ...grid };
  const cc = { Director: { EVENT_AFTER_UPDATE: 'update' },
    director: { getScene: () => ({ getComponentInChildren: () => controller }), ...frames },
    js: { getClassByName: name => ({ Square: square, levelController: Object })[name] } };
  const engine = createEngine({ unsafe: { engine: { getCc: () => cc } } });
  await engine.init();
  return engine;
}

test('one energy starts the Iceage 5 entrance and a double native frost wind on all five rows', async t => {
  const png = fs.readFileSync(new URL('../mod/' + card.texture, import.meta.url));
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20), png[25]], [256, 256, 6]);
  const game = fakeGame(), zombies = [], waves = [], winds = [], delays = [];
  let release;
  const controller = {
    scheduleOnce() {},
    readWave_FrostWindWaveActionProps(data) { winds.push(data); },
    sleep(seconds) {
      delays.push(seconds);
      if (seconds) return new Promise(resolve => { release = resolve; });
    },
    async readWave_StormZombieSpawnerProps(data) {
      waves.push(data);
      if (!data.Zombies.length) return;
      this.setLevelVictoryCountDown(3.2);
      for (const [i] of data.Zombies.entries()) {
        await this.sleep(i ? 0 : data.TimeBetweenGroups);
        const h = game.add('zombie', 'iceage', i, 8);
        const z = { uuid: h.id, lIndex: i, sandStormTween: {}, worldPositionX: 650, isWalking: true };
        zombies.push(z);
        this.registerZombieInThisWave(z);
      }
    },
  };
  const engine = await native(t, controller, zombies);
  const { lawn, packets, local, cast } = match(t, game, engine);
  assert.equal(await cast(1), 'locked');
  lawn.econ.t = 25;
  assert.equal(await cast(2), null);
  assert.equal(await cast(2), null, 'same command is idempotent');
  assert.equal(await cast(3), 'cooldown');
  assert.equal(lawn.econ.energy, 0);
  assert.equal(lawn.econ.cooldownLeft(card.id), 20);
  assert.equal(lawn.econ.brains, world.rules.brain_start);
  assert.equal(lawn.econ.stats.itemsUsed, 1);
  assert.equal(lawn.econ.stats.zombiesPlaced, 0);
  assert.deepEqual(winds, [{ BlastCount: 2, Winds: [0, 1, 2, 3, 4].map(Row => ({ Row, Direction: 'right' })) }]);
  assert.deepEqual(waves, [{ Type: 'snowstorm', ColumnStart: 3, ColumnEnd: 5, GroupSize: 2, TimeBetweenGroups: 3,
    Zombies: [{ Type: 'RTID(iceage_armor1@ZombieTypes)' }, { Type: 'RTID(iceage_armor1@ZombieTypes)' }] }]);
  assert.equal(zombies.length, 0);
  assert.deepEqual(local, [], 'native action already showed the plant-side warning');
  const warning = packets.find(p => p.k === M.ITEM);
  assert.equal(warning.replayUntil, 28);
  assert.deepEqual(packets.findLast(p => p.k === M.SNAP).sceneItems.recentVisuals, [warning]);
  assert.equal(await playItemVisual(engine, warning), true);
  assert.equal(winds.length, 1, 'replica never dispatches another gameplay wave');
  assert.deepEqual(waves[1], { Type: 'snowstorm', Zombies: [] });
  game.tick(3);
  release();
  await flush();
  assert.deepEqual(delays, [3, 0]);
  assert.equal(lawn.items.snapshot().recentVisuals, undefined);
  const sent = packets.filter(p => p.k === M.SPAWNED).map(p => unpackEntity(p.e));
  assert.deepEqual(sent.map(z => [z.type, z.pose, z.lane, z.boardX]), [
    ['iceage_armor1', 'snowstorm', 0, 8], ['iceage_armor1', 'snowstorm', 1, 8],
  ]);
  zombies[0].sandStormTween = null;
  zombies[1].sandStormTween = {}; // unrelated storm reusing the component
  game.interval();
  assert.deepEqual(packets.findLast(p => p.k === M.SNAP).ents.map(e => unpackEntity(e).pose), ['walk', 'walk']);
});

test('missing waves and startup errors refund energy, and shutdown cancels pending rows and zombies', async t => {
  let release, resumeRow, spawned = 0, winds = 0;
  const game = fakeGame(), controller = {
    sleep: () => new Promise(resolve => { release = resolve; }),
    scheduleOnce(fn) { resumeRow = fn; },
  };
  const { lawn, cast, packets } = match(t, game, await native(t, controller));
  lawn.econ.t = 25;
  assert.equal(await cast(1), 'spawn-failed');
  controller.readWave_StormZombieSpawnerProps = async function () { await this.sleep(3); spawned++; };
  assert.equal(await cast(2), 'spawn-failed', 'no wind support');
  assert.equal(release, undefined, 'no partial snowstorm');
  controller.readWave_FrostWindWaveActionProps = function () { this.sleep(2).then(() => winds++); };
  controller.readWave_StormZombieSpawnerProps = async () => { throw new Error('no prefab'); };
  assert.equal(await cast(3), 'spawn-failed');
  assert.equal(resumeRow, undefined);
  assert.equal(lawn.econ.energy, 1);
  assert.equal(lawn.econ.stats.itemsUsed, 0);
  assert.ok(!packets.some(p => p.k === M.ITEM));
  controller.readWave_StormZombieSpawnerProps = async function () { await this.sleep(3); spawned++; };
  const wind = controller.readWave_FrostWindWaveActionProps;
  controller.readWave_FrostWindWaveActionProps = function () { wind.call(this); throw new Error('wind failed'); };
  assert.equal(await cast(4), 'spawn-failed');
  resumeRow();
  release();
  await flush();
  assert.equal(winds, 0, 'a failed cast must not freeze any rows');
  assert.equal(lawn.econ.energy, 1);
  controller.readWave_FrostWindWaveActionProps = wind;
  assert.equal(await cast(5), null);
  lawn.stop();
  resumeRow();
  release();
  await flush();
  assert.equal(spawned, 0);
  assert.equal(winds, 0);
});

test('replica wind follows match time, skips old rows, and never applies local frost', async t => {
  let update, age = .65, sounds = 0, frost = 0;
  const rows = [];
  const lanes = Array.from({ length: 5 }, (_, index) => ({
    scheduleOnce() { frost++; },
    chillWind(left) { rows.push([index, left]); this.scheduleOnce(); },
  }));
  const engine = await native(t, { readWave_StormZombieSpawnerProps() {} }, [], {
    SoundRescourses: { sounds: { playChillWindSound() { sounds++; } } },
  }, { getLane: index => lanes[index] }, {
    on(name, fn) { update = fn; }, off(name, fn) { if (fn === update) update = null; },
  });
  const play = () => playItemVisual(engine, { handler: 'snowstorm' }, null, () => age);
  await play();
  update();
  assert.deepEqual(rows, [[1, false], [1, false]]);
  for (age = 1; age <= 2; age += .5) update();
  assert.deepEqual(rows.map(row => row[0]), [1, 1, 2, 2, 3, 3, 4, 4]);
  assert.equal(update, null);
  assert.equal(sounds, 0);
  age = 0;
  await play();
  assert.equal(sounds, 1);
  age = Infinity;
  update();
  assert.equal(update, null);
  assert.equal(rows.length, 10);
  assert.equal(frost, 0);
  lanes[0].scheduleOnce();
  assert.equal(frost, 1, 'real lane scheduler still works');
});

test('ice snapshots include only plant blocks, preserve event IDs and restore exact durability until thaw', async t => {
  const game = fakeGame(), peer = fakeGame();
  const ice = { uuid: 'native', ID: 21, health: 487, isAlive: () => true };
  const other = { ...ice, ID: 22, uuid: 'zombie-ice' };
  const engine = await native(t, {}, [], {}, { getLnC: (lane, col) =>
    lane === 3 && col === 4 ? { iceblock: ice } : lane === 0 && col === 0 ? { iceblock: other } : null });
  const { lawn, packets } = match(t, game, engine);
  const tomb = game.add('tomb', 'grid', 3, 4);
  lawn.sendSnapshot(true);
  assert.deepEqual(packets.at(-1).ents, [[tomb.id, 'tomb', ICEBLOCK_TYPE, 3, 4, null, 487]]);
  let frozen = false;
  const cell = {
    getAllPlants: () => peer.find('plant'),
    async iceblockSpawn(plant) {
      assert.equal(plant, true);
      frozen = true;
      return this.iceblock = {
        uuid: 'local', ID: 21, health: 600, isAlive: () => frozen,
        onDamaged() {}, dealDamage() { this.die(); },
        die() { frozen = false; cell.iceblock = null; },
      };
    },
  };
  const client = await native(t, {}, [], {}, { getLnC: (lane, col) => lane === 3 && col === 4 ? cell : null });
  const replica = new Replica({ world, engine: client, ctx: peer.ctx, send() {} });
  replica.begin();
  t.after(() => replica.stop());
  const sync = async (at, hp) => {
    const ents = hp ? [[tomb.id, 'tomb', ICEBLOCK_TYPE, 3, 4, null, hp]] : [];
    replica.onMessage({ k: M.SNAP, frame: at, at, baseline: true, ents });
    await flush();
  };
  await sync(1, 487);
  assert.equal(frozen, false, 'plant model is still loading');
  peer.add('plant', 'sunflower', 3, 4);
  await sync(2, 487);
  const block = cell.iceblock;
  assert.equal(block.health, 487);
  block.dealDamage();
  assert.equal(frozen, true, 'only the authority can thaw the plant');
  await sync(3, 486);
  assert.equal(block.health, 486);
  await sync(4, 600);
  assert.equal(block.health, 600);
  await sync(5, 0);
  assert.equal(frozen, false);
  assert.equal(cell.iceblock, null);
});

test('a baseline restores native snow particles at the current X, with cleanup on landing or removal', async t => {
  const game = fakeGame(), particles = [];
  const zombie = { uuid: 'e1', node: { isValid: true, getSiblingIndex: () => 2 }, lIndex: 2,
    worldPositionY: 44, isAlive: () => true, playDie() {}, playIdle() {}, playWalk() {} };
  const engine = await native(t, {}, [zombie], {
    EgyptSandStormParticle: { EgyptSandStormParticle: class {} },
    NodePools: { instantiatePooly(prefab) {
      const particle = { prefab, ends: 0, onSettled() { this.settled = true; }, end() { this.ends++; } };
      particles.push(particle);
      return { isValid: true, setSiblingIndex(i) { particle.index = i; }, getComponent: () => particle,
        setWorldPosition(x, y) { particle.xy = [x, y]; } };
    } },
  });
  const replica = new Replica({ world, engine, ctx: game.ctx, send() {} });
  replica.begin();
  t.after(() => replica.stop());
  function baseline(frame, pose, x) {
    replica.onMessage({ k: M.SNAP, frame, baseline: true, at: frame, scannedZombies: true,
      ents: [['z:1', 'zombie', card.type, 2, Math.round(x), null, null, x, pose]] });
  }
  baseline(1, 'snowstorm', 6);
  await flush();
  assert.equal(particles[0].prefab, 'snow');
  assert.equal(particles[0].settled, true);
  assert.equal(particles[0].index, 3);
  assert.deepEqual(particles[0].xy, [490, 44]);
  replica.resume();
  baseline(2, 'snowstorm', 4.5);
  game.tick(.1);
  assert.equal(particles.length, 1);
  assert.deepEqual(particles[0].xy, [370, 44]);
  baseline(3, 'walk', 4);
  game.tick(.1);
  assert.equal(particles[0].ends, 1);
  assert.deepEqual(game.spawned, [card.type]);
  baseline(4, 'snowstorm', 4);
  game.tick(.1);
  replica.onMessage({ k: M.REMOVED, id: 'z:1' });
  assert.equal(particles[1].ends, 1);
});

test('bot wind freezes all five rows right to left, spares later plantings and releases plants on melting', async () => {
  const { ctx, engine, step } = createBotLawn(world);
  const plant = async (lane, col) => (await ctx.spawns.spawn({ kind: 'plant', type: 'peashooter',
    at: { laneIndex: lane, columnIndex: col } })).entities[0];
  const blocks = () => ctx.entities.list({ kind: 'tomb' });
  const first = await plant(0, 8);
  for (let lane = 0; lane < 5; lane++) await plant(lane, 0);
  const { signal } = new AbortController();
  assert.ok(engine.castSnowstorm(card.type, signal, () => {}));
  step(.29);
  assert.equal(blocks().length, 0);
  step(.01);
  const ice = blocks()[0];
  assert.equal(ice.codename, ICEBLOCK_TYPE);
  assert.equal(ice.snapshot().health.totalCurrent, 600);
  assert.equal(engine.plantAnimation(first.id).at(-1), 0);
  ice.damage(100, { damageType: 'fire' });
  assert.equal(ice.snapshot().health.totalCurrent, 300);
  step(1.2);
  const late = await plant(0, 5);
  const ahead = await plant(4, 8);
  assert.equal(blocks().length, 2);
  step(1.99);
  assert.equal(blocks().length, 6);
  step(.01);
  assert.equal(blocks().length, 7);
  assert.equal(engine.plantAnimation(late.id).at(-1), 1);
  assert.equal(engine.plantAnimation(ahead.id).at(-1), 0);
  ice.damage(300);
  assert.equal(engine.plantAnimation(first.id).at(-1), 1);
});

test('bot lawn staggers independent casts, chooses less defended lanes and resumes walking after four seconds', async t => {
  const game = createBotLawn(world);
  const { lawn, cast, packets } = match(t, game, game.engine);
  await game.ctx.spawns.spawn({ kind: 'zombie', type: 'iceage', at: { laneIndex: 1, columnIndex: 8 } });
  lawn.econ.t = 25;
  lawn.econ.energy = 2;
  assert.equal(await cast(1), null);
  game.step(1);
  assert.equal(await cast(2), 'cooldown');
  lawn.econ.t += 19;
  assert.equal(await cast(3), null);
  game.step(1.9);
  const cones = () => packets.findLast(p => p.k === M.SNAP).ents.map(unpackEntity).filter(z => z.type === card.type);
  assert.equal(cones().length, 0);
  game.step(.1);
  assert.equal(cones().length, 2);
  assert.ok(cones().every(z => z.pose === 'snowstorm' && z.lane !== 1));
  game.step(1);
  assert.equal(new Set(cones().map(z => z.lane)).size, 4);
  game.step(2);
  assert.ok(cones().slice(0, 2).every(z => [3, 4].includes(z.col) && z.pose === 'snowstorm'));
  game.step(1);
  assert.equal(cones().filter(z => z.pose === 'snowstorm').length, 2);
  game.step(1);
  assert.ok(cones().every(z => z.pose !== 'snowstorm'));
});
