import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { Referee } from '../helper/src/referee.js';
import { buildTables, DATA_FILES } from '../mod/src/data/tables.js';
import { createEngine } from '../mod/src/game/engine.js';
import { NativeLawn } from '../mod/src/game/nativeLawn.js';
import { Replica } from '../mod/src/game/replica.js';
import { M, plantResult } from '../shared/protocol.js';
import { fakeGame, flush } from './fakeGame.js';

test('same-named single-shot plant actions restart once per action id', t => {
  const previous = globalThis.System;
  t.after(() => { globalThis.System = previous; });
  const state = { name: 'Shoot', totalTime: 1, currentTime: .9 };
  const plays = [];
  const body = {
    db: { armature: () => ({ animation: { animationNames: ['Shoot'], lastAnimationState: state } }) },
    playAnimation(name, times, fade, progress) { plays.push([name, progress]); state.currentTime = progress; },
  };
  globalThis.System = { get: () => ({ PlantPool: { cm: {}, pool: () => [{ uuid: 'p', body }] } }) };
  const engine = createEngine({});
  const sample = (id, progress) => engine.syncPlantAnimation('p', ['Shoot', id, 1, progress, 1]);
  sample(1, 0);
  sample(1, .6);
  assert.equal(state.currentTime, .6);
  sample(2, 0);
  sample(2, .3);
  assert.deepEqual(plays, [['Shoot', 0], ['Shoot', 0]]);
  assert.equal(state.currentTime, .3);
});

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

test('offline host exit settles immediately, stops timers and replays the verdict after reconnect', t => {
  const { ref, plant, zombie, fromPlant, fromZombie } = setup(t);
  ref.startClock();
  ref.disconnect();
  fromPlant({ k: M.CMD, op: 'left' });
  assert.equal(ref.terminal, null);
  fromZombie({ k: M.CMD, op: 'left' });
  assert.equal(ref.clock, null);
  assert.equal(ref.timeout, null);
  assert.equal(zombie.at(-1).winner, 'plant');
  assert.equal(zombie.at(-1).reason, 'left');
  assert.equal(plant.length, 0);
  ref.resume();
  assert.deepEqual(plant.at(-1), plantResult(zombie.at(-1)));
});

test('unknown deaths, repeated local reports and malformed replay timestamps are ignored', t => {
  const { ref, plant, zombie, fromPlant, fromZombie } = setup(t);
  fromPlant({ k: M.NATIVE, event: 'ready' });
  fromPlant({ k: M.NATIVE, event: 'death', id: 'unknown', frame: 99 });
  fromPlant({ k: M.ITEM, frame: 1, replayUntil: 4 });
  assert.equal(ref.visuals.size, 0);
  fromPlant({ k: M.SPAWNED, e: ['p', 'plant'], frame: 2 });
  for (let i = 0; i < 10; i++) {
    fromZombie({ k: M.NATIVE, event: 'death', id: 'p' });
    fromPlant({ k: M.SNAP, ents: [['p', 'plant']], frame: 3 + i });
  }
  assert.equal(plant.filter(m => m.k === M.RESYNC).length, 1);
  for (const frame of [13, 14]) fromPlant({ k: M.NATIVE, event: 'death', id: 'p', frame });
  assert.deepEqual(zombie.filter(m => m.k === M.REMOVED).map(m => m.id), ['p']);
});

test('a stale pause expires, with renewals tracked separately for each player', t => {
  const { ref, fromPlant, fromZombie } = setup(t);
  fromPlant({ k: M.NATIVE, event: 'ready' });
  const pause = { k: M.NATIVE, event: 'pause', paused: true };
  fromPlant(pause);
  fromZombie(pause);
  ref.tick(5);
  fromPlant(pause);
  ref.tick(4);
  assert.deepEqual([...ref.paused.keys()], ['plant']);
  assert.equal(ref.econ.t, 0);
  ref.tick(5);
  ref.tick(.1);
  assert.equal(ref.econ.t, .1);
});

test('overlapping native pauses hold both scenes, even when game ticks stop', t => {
  const make = () => {
    const game = fakeGame();
    const reports = [];
    const engine = {
      paused: false,
      isPaused() { return this.paused; },
      holdPlantStart() {
        if (this.paused) return;
        this.paused = true;
        return () => { this.paused = false; };
      },
    };
    return { game, reports, options: { world, ctx: game.ctx, engine, send: m => {
      if (m.event === 'pause') reports.push(m.paused);
    } } };
  };
  const a = make(), b = make();
  const lawn = new NativeLawn(a.options), replica = new Replica(b.options);
  t.after(() => { lawn.stop(); replica.stop(); });
  lawn.begin();
  lawn.onMessage({ k: M.BEGIN });
  replica.begin();
  for (const side of [a, b]) {
    side.options.engine.paused = true;
    side.game.interval();
    assert.deepEqual(side.reports, [true]);
  }
  for (const side of [lawn, replica]) side.onMessage({ k: M.PAUSE, paused: true });
  a.options.engine.paused = false;
  a.game.interval();
  assert.equal(a.options.engine.paused, true);
  assert.deepEqual(a.reports, [true, false]);
  replica.onMessage({ k: M.PAUSE, paused: false });
  assert.equal(b.options.engine.paused, true);
  b.options.engine.paused = false;
  b.game.interval();
  assert.deepEqual(b.reports, [true, false]);
  lawn.onMessage({ k: M.PAUSE, paused: false });
  assert.equal(a.options.engine.paused, false);
  replica.onMessage({ k: M.PAUSE, paused: true });
  b.game.interval();
  assert.equal(b.options.engine.paused, true);
  assert.deepEqual(b.reports, [true, false]);
  replica.stop();
  assert.equal(b.options.engine.paused, false);
});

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
  assert.deepEqual(plant.at(-1), plantResult(zombie.at(-1)));
  assert.equal(plant.at(-1).winner, 'zombie');
  assert.equal(plant.filter(p => p.k === M.END).length, 1);
  ref.resume();
  assert.deepEqual(plant.at(-1), plantResult(zombie.at(-1)));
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
