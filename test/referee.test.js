import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { Referee } from '../helper/src/referee.js';
import { buildTables, DATA_FILES } from '../mod/src/data/tables.js';
import { createEngine } from '../mod/src/game/engine.js';
import { NativeLawn } from '../mod/src/game/nativeLawn.js';
import { Replica } from '../mod/src/game/replica.js';
import { M } from '../shared/protocol.js';
import { fakeGame, flush } from './fakeGame.js';

const world = buildTables(Object.fromEntries(Object.entries(DATA_FILES).map(([key, file]) =>
  [key, fs.readFileSync(new URL('../mod/' + file, import.meta.url), 'utf8')]))).world('egypt');

function setup(t, hostSide = 'zombie') {
  const plant = [], zombie = [];
  const ref = new Referee({ world, matchId: 'this-game', hostSide,
    deliver: (side, packet) => (side === 'plant' ? plant : zombie).push(JSON.parse(JSON.stringify(packet))) });
  t.after(() => ref.close());
  const report = (side, msg) => ref.receive(side, { matchId: 'this-game', ...msg });
  const fromPlant = msg => report('plant', msg);
  const fromZombie = msg => report('zombie', msg);
  fromZombie({ k: M.LOADOUT, zombies: ['mummy'] });
  return { ref, plant, zombie, fromPlant, fromZombie };
}

test('the host referee owns the clock, card validation, refunds, retries and final result', t => {
  const { ref, plant, zombie, fromPlant, fromZombie } = setup(t);
  ref.tick(1);
  assert.equal(ref.econ.t, 0);
  fromPlant({ k: M.NATIVE, event: 'ready' });
  fromPlant({ k: M.END, winner: 'plant' });
  fromZombie({ k: M.NATIVE, event: 'house', side: 'plant' });
  fromZombie({ k: M.CMD, op: 'surrender', matchId: 'old-game' });
  assert.deepEqual(plant.map(p => p.k), [M.BEGIN]);
  const cmd = { k: M.CMD, op: 'placeZombie', seq: 1, id: 'mummy', lane: 0, col: 8 };
  fromPlant(cmd);
  fromZombie({ ...cmd, seq: 2, col: 2 });
  assert.equal(zombie.at(-1).reason, 'outside-zone');
  fromZombie(cmd);
  fromZombie(cmd);
  assert.equal(plant.filter(p => p.k === M.EXECUTE).length, 1);
  assert.equal(ref.econ.brains, 100);
  fromZombie({ k: M.EXECUTED, seq: 1, ok: true });
  ref.disconnect();
  ref.tick(1);
  assert.equal(ref.econ.t, 0);
  ref.resume();
  assert.equal(plant.filter(p => p.k === M.EXECUTE).length, 2);
  fromPlant({ k: M.EXECUTED, seq: 1, ok: false, reason: 'spawn-failed' });
  fromPlant({ k: M.EXECUTED, seq: 1, ok: true });
  fromZombie(cmd);
  assert.equal(zombie.at(-1).reason, 'spawn-failed');
  assert.equal(ref.econ.brains, 150);
  fromZombie({ k: M.NATIVE, event: 'pause', paused: true });
  ref.tick(.5);
  assert.equal(ref.econ.t, 0);
  fromZombie({ k: M.NATIVE, event: 'pause', paused: false });
  ref.tick(.5);
  fromPlant({ k: M.CMD, op: 'surrender', winner: 'plant' });
  fromZombie({ k: M.CMD, op: 'surrender' });
  assert.deepEqual(plant.at(-1), zombie.at(-1));
  assert.equal(plant.at(-1).winner, 'zombie');
  assert.equal(plant.filter(p => p.k === M.END).length, 1);
  ref.resume();
  assert.deepEqual(plant.at(-1), zombie.at(-1));
  assert.equal(plant.at(-1).reason, 'surrender');
});

test('native deaths on the zombie client trigger verification, incomplete scans cannot cause deaths', async t => {
  const { ref, plant, zombie, fromPlant, fromZombie } = setup(t, 'plant');
  const game = fakeGame();
  const replica = new Replica({ ctx: game.ctx, send: fromZombie });
  t.after(() => replica.stop());
  replica.begin();
  fromPlant({ k: M.NATIVE, event: 'ready' });
  const ents = [['z:1', 'zombie', 'mummy', 0, 7, 564, 100, 7.05]];
  const snap = (frame, ents, scannedZombies = true) => fromPlant({ k: M.SNAP, frame, ents, scannedZombies });
  snap(1, ents);
  replica.onMessage(zombie.at(-1));
  await flush();
  game.kill(game.find('zombie')[0].id);
  assert.equal(plant.at(-1).k, M.RESYNC);
  snap(2, [], false);
  snap(3, ents);
  assert.equal(ref.retired.size, 0);
  replica.onMessage(zombie.at(-1));
  await flush();
  assert.equal(game.find('zombie').length, 1);
  snap(4, []);
  assert.equal(ref.retired.size, 0);
  snap(5, []);
  snap(6, ents);
  assert.deepEqual(zombie.at(-1).ents, []);
  assert.equal(zombie.filter(m => m.k === M.REMOVED).length, 1);
});

test('short plant actions, snapshot progress and removal use the same ordered event stream', async t => {
  const { ref, zombie, fromPlant } = setup(t);
  const source = fakeGame(), display = fakeGame();
  const actions = [];
  let onStart, animation = ['Idle', 1, 0, .15, 1];
  const lawn = new NativeLawn({ ctx: source.ctx, world, send: fromPlant, engine: {
    plantAnimation: () => animation,
    watchPlantAnimation(id, callback) { onStart = callback; return () => { onStart = null; }; },
  } });
  const replica = new Replica({ ctx: display.ctx, send() {}, engine: {
    syncPlantAnimation: (id, action) => actions.push([action[0], action[3]]),
  } });
  t.after(() => { lawn.stop(); replica.stop(); });
  const pump = async () => {
    zombie.splice(0).forEach(msg => replica.onMessage(msg));
    display.tick(.2);
    await flush();
  };
  lawn.begin();
  replica.begin();
  const plant = source.add('plant', 'peashooter', 2, 1);
  await pump();
  onStart(['Shoot', 2, 1, 0, 1]);
  ref.tick(.1);
  animation = ['Shoot', 2, 1, .4, 1];
  lawn.sendSnapshot();
  await pump();
  assert.deepEqual(actions, [['Idle', .15], ['Shoot', 0], ['Shoot', .4]]);
  source.kill(plant.id);
  await flush();
  await pump();
  assert.equal(onStart, null);
  assert.equal(display.find('plant').length, 0);
});

test('death flags, action and position survive native pool release, a lost event and a baseline replay', async t => {
  const { ref, zombie, fromPlant } = setup(t);
  const original = fakeGame(), copy = fakeGame();
  const handle = original.add('zombie', 'mummy', 1, 6);
  const deaths = [], actions = [];
  function model(onDie, deathName) {
    const controller = { animationNames: ['Walk', 'FallA', 'FallB'],
      lastAnimationState: { name: 'Walk', totalTime: 1, currentTime: .35 } };
    return {
      uuid: 'e1', lIndex: 1, node: { isValid: true }, worldPositionX: 480,
      alive: true, isAlive() { return this.alive; },
      body: {
        db: { armature: () => ({ animation: controller }) },
        playAnimation(name) { actions.push(name); },
      },
      playDie(...args) {
        this.alive = false;
        onDie(...args);
        controller.lastAnimationState = { name: deathName, totalTime: 1, currentTime: 0, playTimes: 1 };
      },
    };
  }
  const source = model(() => original.kill(handle.id), 'FallB');
  const target = model((...args) => deaths.push(args), 'FallA');
  async function engineFor(z) {
    const square = { SquareWidth: 80, getSquareWorldPosition: () => ({ x: 0 }),
      getLane: () => ({ zombiePool: () => z.alive ? [z] : [] }) };
    const engine = createEngine({ unsafe: { engine: { getCc: () => ({
      director: {}, js: { getClassByName: name => name === 'Square' ? square : null },
    }) } } });
    await engine.init();
    return engine;
  }
  const lawn = new NativeLawn({ ctx: original.ctx, engine: await engineFor(source), world, send: fromPlant });
  const replica = new Replica({ ctx: copy.ctx, engine: await engineFor(target), send() {} });
  t.after(() => { lawn.stop(); replica.stop(); });
  const playDie = source.playDie;
  lawn.begin();
  replica.begin();
  replica.onMessage(zombie.at(-1));
  await flush();
  ref.tick(.1);
  source.worldPositionX = 453;
  const attacker = {};
  attacker.self = attacker;
  source.playDie(false, attacker, true, undefined, false, false, true);
  await flush();
  assert.equal(source.playDie, playDie);
  assert.equal(zombie.filter(p => p.k === M.REMOVED).length, 1);
  assert.equal(zombie.at(-1).animation[0], 'FallB');
  assert.equal(deaths.length, 0);
  replica.resume();
  for (let i = 0; i < 2; i++) {
    lawn.sendSnapshot(true);
    replica.onMessage(zombie.at(-1));
  }
  assert.deepEqual(deaths, [[false, null, true, undefined, false, false, true]]);
  assert.equal(actions.at(-1), 'FallB');
  assert.ok(Math.abs(target.worldPositionX - 453) <= .05);
  assert.equal(replica.byRemote.size, 0);
});
