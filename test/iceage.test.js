import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { buildTables, DATA_FILES } from '../mod/src/data/tables.js';
import { createEngine } from '../mod/src/game/engine.js';
import { playItemVisual } from '../mod/src/game/items.js';
import { Replica } from '../mod/src/game/replica.js';
import { M, unpackEntity } from '../shared/protocol.js';
import { createBotLawn } from '../tools/bot-lawn.js';
import { fakeGame, flush } from './fakeGame.js';
import { LocalMatch } from './localMatch.js';

const world = buildTables(Object.fromEntries(Object.entries(DATA_FILES).map(([key, file]) =>
  [key, fs.readFileSync(new URL('../mod/' + file, import.meta.url), 'utf8')]))).world('iceage');
const [card] = world.items;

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

async function native(t, controller, zombies = [], modules = {}) {
  const original = globalThis.System;
  const exports = { Particles: { particle: { snowStorm: () => 'snow' } }, ...modules };
  globalThis.System = { get: path => exports[path.split('/').at(-1).slice(0, -3)] };
  t.after(() => { globalThis.System = original; });
  const square = { SquareWidth: 80, getSquareWorldPosition: () => ({ x: 10 }),
    getLane: lane => ({ zombiePool: () => zombies.filter(z => z.lIndex === lane) }) };
  const cc = { director: { getScene: () => ({ getComponentInChildren: () => controller }) },
    js: { getClassByName: name => ({ Square: square, levelController: Object })[name] } };
  const engine = createEngine({ unsafe: { engine: { getCc: () => cc } } });
  await engine.init();
  return engine;
}

test('Iceage 5 wave accepts one energy at warning time, keeps the original armor and replays only the warning', async t => {
  const png = fs.readFileSync(new URL('../mod/' + card.texture, import.meta.url));
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20), png[25]], [256, 256, 6]);
  const game = fakeGame(), zombies = [], waves = [], delays = [];
  let release;
  const controller = {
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
  assert.equal(await cast(1), null);
  assert.equal(await cast(1), null, 'same command is idempotent');
  assert.equal(await cast(2), 'energy');
  assert.equal(lawn.econ.energy, 0);
  assert.equal(lawn.econ.brains, world.rules.brain_start);
  assert.equal(lawn.econ.stats.itemsUsed, 1);
  assert.equal(lawn.econ.stats.zombiesPlaced, 0);
  assert.deepEqual(waves, [{ Type: 'snowstorm', ColumnStart: 3, ColumnEnd: 5, GroupSize: 2, TimeBetweenGroups: 3,
    Zombies: [{ Type: 'RTID(iceage_armor1@ZombieTypes)' }, { Type: 'RTID(iceage_armor1@ZombieTypes)' }] }]);
  assert.equal(zombies.length, 0);
  assert.deepEqual(local, [], 'native action already showed the plant-side warning');
  const warning = packets.find(p => p.k === M.ITEM);
  assert.equal(warning.replayUntil, 3);
  assert.deepEqual(packets.findLast(p => p.k === M.SNAP).sceneItems.recentVisuals, [warning]);
  assert.equal(await playItemVisual(engine, warning), true);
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

test('missing wave and startup errors refund energy, and shutdown cancels a pending snowstorm', async t => {
  const game = fakeGame(), controller = { sleep: () => new Promise(resolve => { release = resolve; }) };
  let release, spawned = 0;
  const { lawn, cast, packets } = match(t, game, await native(t, controller));
  assert.equal(await cast(1), 'spawn-failed');
  controller.readWave_StormZombieSpawnerProps = async () => { throw new Error('no prefab'); };
  assert.equal(await cast(2), 'spawn-failed');
  assert.equal(lawn.econ.energy, 1);
  assert.equal(lawn.econ.stats.itemsUsed, 0);
  assert.ok(!packets.some(p => p.k === M.ITEM));
  controller.readWave_StormZombieSpawnerProps = async function () { await this.sleep(3); spawned++; };
  assert.equal(await cast(3), null);
  lawn.stop();
  release();
  await flush();
  assert.equal(spawned, 0);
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

test('bot lawn staggers independent casts, chooses less defended lanes and resumes walking after four seconds', async t => {
  const game = createBotLawn(world);
  const { lawn, cast, packets } = match(t, game, game.engine);
  await game.ctx.spawns.spawn({ kind: 'zombie', type: 'iceage', at: { laneIndex: 1, columnIndex: 8 } });
  lawn.econ.energy = 2;
  assert.equal(await cast(1), null);
  game.step(1);
  assert.equal(await cast(2), null);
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
