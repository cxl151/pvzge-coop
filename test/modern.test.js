import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { buildTables, DATA_FILES, validateAgainstGame } from '../mod/src/data/tables.js';
import { riftCandidates } from '../mod/src/game/modern.js';
import { createEngine } from '../mod/src/game/engine.js';
import { Replica } from '../mod/src/game/replica.js';
import { ModernOverlay } from '../mod/src/ui/modernOverlay.js';
import { Hud } from '../mod/src/ui/hud.js';
import { M, unpackEntity } from '../shared/protocol.js';
import { fakeEngine, fakeGame, flush } from './fakeGame.js';
import { LocalMatch } from './localMatch.js';

const texts = Object.fromEntries(Object.entries(DATA_FILES).map(([k, path]) =>
  [k, fs.readFileSync(new URL('../mod/' + path, import.meta.url), 'utf8')]));

function modern(t, options = {}) {
  const game = fakeGame(), peer = fakeGame(), packets = [];
  const world = buildTables(texts).world('modern');
  const replica = new Replica({ ctx: peer.ctx, send() {} });
  const lawn = new LocalMatch({ ctx: game.ctx, engine: fakeEngine(), world, loadout: { zombies: [] },
    send(packet) {
      const msg = JSON.parse(JSON.stringify(packet));
      packets.push(msg);
      replica.onMessage(msg);
    }, ...options });
  t.after(() => { lawn.stop(); replica.stop(); });
  replica.begin();
  lawn.begin();
  let seq = 0;
  const use = async (id, lane, col) => {
    await lawn.onCommand({ seq: ++seq, op: 'useItem', id, lane, col });
    const ack = packets.at(-1);
    assert.equal(ack.k, M.ACK);
    return ack.reason;
  };
  return { game, peer, packets, lawn, replica, use, econ: lawn.econ, scene: () => lawn.items.snapshot().modern };
}

test('rift pool covers all worlds, skips bosses and disabled types, and weights by brain cost', () => {
  const tables = buildTables(texts);
  const world = tables.world('modern');
  const pool = riftCandidates(world.riftPool, {});
  const types = new Map(pool.map(z => [z.type, z.weight]));
  assert.equal(types.size, pool.length);
  for (const w of tables.worlds) {
    const enabled = w.zombies.filter(z => types.has(z.type));
    assert.equal(enabled.length, w.zombies.length - 1, w.id);
    for (const z of enabled) {
      assert.doesNotMatch(z.type, /zomboss|kongfu_boss/);
      assert.equal(types.get(z.type), 1 / z.cost);
    }
  }
  assert.ok(types.get('lawn_imp') > types.get('lawn_gargantuar'));
  assert.equal(JSON.parse(JSON.stringify(world)).riftPool, undefined);
  validateAgainstGame(tables, new Set(['mummy', 'lawn', 'zombossmech_modern1']));
  assert.deepEqual(riftCandidates(world.riftPool, { supportsZombie: type => type !== 'lawn' }).map(z => z.type), ['mummy']);
});

test('one rift costs one, rolls only columns 5–9, pauses, summons on all five boundaries and replicates', async t => {
  const { game, peer, packets, lawn, replica, use, econ, scene } = modern(t);
  econ.energy = 2;
  lawn.items.random = () => 0;
  assert.equal(await use('time_rift'), null);
  assert.equal(econ.energy, 1);
  assert.equal(econ.stats.itemsUsed, 1);
  assert.deepEqual(scene().rifts, [{ lane: 0, col: 4, left: 30 }]);
  assert.deepEqual(replica.modern, scene());
  lawn.pause.setDisconnected(true);
  game.tick(30);
  assert.equal(scene().rifts[0].left, 30);
  lawn.pause.setDisconnected(false);
  game.tick(5.999);
  await flush();
  assert.equal(game.spawned.length, 0);
  game.tick(.001);
  await flush();
  assert.deepEqual(game.spawned, ['mummy']);
  assert.equal(econ.stats.zombiesPlaced, 0);
  lawn.items.random = () => .999999;
  game.tick(12.03);
  await flush();
  assert.equal(game.spawned.length, 5);
  game.tick(11.97);
  await flush();
  assert.deepEqual(scene().rifts, []);
  assert.deepEqual(game.spawned, ['mummy', ...Array(8).fill('lawn_gargantuar')]);
  assert.ok(game.find('zombie').every(z => z.lane === 0 && z.col === 4));
  assert.equal(packets.filter(m => m.k === M.SPAWNED).length, 9);
  lawn.sendSnapshot(true);
  await flush();
  assert.equal(peer.find('zombie').length, 9);
  assert.deepEqual(replica.modern, scene());
  assert.equal(await use('time_rift'), null);
  assert.deepEqual(scene().rifts, [{ lane: 4, col: 8, left: 30 }]);
  lawn.stop();
  game.tick(40);
  assert.deepEqual(scene().rifts, []);
  assert.equal(game.spawned.length, 9);
});

test('three staggered rifts summon independently, refund the fourth and free one slot at a time', async t => {
  const { game, lawn, replica, use, econ, scene } = modern(t);
  econ.energy = 5;
  lawn.items.random = () => 0;
  const bar = () => Hud.prototype.barHtml.call({
    world: lawn.world, state: { nativeCards: true }, match: { replica }, cards: () => [lawn.world.items[0]],
  }, econ.state());
  const counts = () => [4, 5, 6].map(col => game.find('zombie').filter(z => z.col === col).length);
  assert.equal(await use('time_rift'), null);
  game.tick(2);
  assert.equal(await use('time_rift'), null);
  lawn.sendSnapshot(true);
  assert.doesNotMatch(bar(), /disabled/);
  game.tick(2);
  assert.equal(await use('time_rift'), null);
  assert.equal(await use('time_rift'), 'rift-limit');
  assert.equal(econ.energy, 2);
  assert.equal(econ.stats.itemsUsed, 3);
  assert.deepEqual(scene().rifts, [
    { lane: 0, col: 4, left: 26 }, { lane: 0, col: 5, left: 28 }, { lane: 0, col: 6, left: 30 },
  ]);
  replica.resume();
  lawn.sendSnapshot(true);
  assert.deepEqual(replica.modern, scene());
  assert.match(bar(), /disabled.*26 秒/s);
  game.tick(2);
  await flush();
  assert.deepEqual(counts(), [1, 0, 0]);
  game.tick(24);
  await flush();
  assert.deepEqual(counts(), [5, 4, 4]);
  lawn.sendSnapshot(true);
  assert.deepEqual(replica.modern.rifts.map(r => r.left), [2, 4]);
  assert.doesNotMatch(bar(), /disabled/);
  assert.equal(await use('time_rift'), null);
  assert.equal(econ.energy, 1);
  game.tick(4);
  await flush();
  assert.deepEqual(counts(), [5, 5, 5]);
  assert.deepEqual(scene().rifts, [{ lane: 0, col: 4, left: 26 }]);
  game.tick(26);
  await flush();
  assert.deepEqual(counts(), [10, 5, 5]);
  assert.deepEqual(scene().rifts, []);
});

test('a rift uses native spawn with the original type and retries an unsupported summon', async t => {
  const { game, lawn, packets, use } = modern(t);
  lawn.items.random = () => 0;
  const attempts = [];
  lawn.engine.spawnZombieAt = async (type, lane, col, rift) => {
    attempts.push([type, lane, col, rift]);
    if (type === 'mummy') return [];
    return [{ uuid: game.add('zombie', 'mummy', lane, col).id }];
  };
  assert.equal(await use('time_rift'), null);
  game.tick(6);
  await flush();
  assert.deepEqual(attempts, [['mummy', 0, 4, true], ['mummy_flag', 0, 4, true]]);
  assert.equal(unpackEntity(packets.find(p => p.k === M.SPAWNED).e).type, 'mummy_flag');
});

test('portals activate after both clicks, move living zombies both ways, and ignore plants and shots', async t => {
  const { game, peer, packets, lawn, replica, use, econ, scene } = modern(t);
  assert.equal(await use('portal', 0, 9), 'outside-zone');
  assert.equal(await use('portal', 2, 8), null);
  assert.equal(econ.energy, 0);
  assert.equal(await use('portal', 2, 8), 'portal-occupied');
  assert.equal(econ.remaining.get('portal'), 1);
  const west = game.add('zombie', 'lawn', 2, 8, 83);
  const east = game.add('zombie', 'lawn_imp', 0, 0, 87);
  const pea = game.add('projectile', 'pea', 2, 8);
  const plant = game.add('plant', 'peashooter', 0, 0);
  const armor = game.add('armor', 'cone', 2, 8);
  const cell = h => [h.snapshot().laneIndex, h.snapshot().columnIndex];
  game.tick(31);
  lawn.sendSnapshot(true);
  await flush();
  assert.deepEqual(cell(west), [2, 8]);
  assert.deepEqual(replica.modern.portals, [{ group: 1, a: [2, 8], b: null, left: null }]);
  assert.equal(await use('portal', 0, 0), null);
  assert.equal(econ.energy, 0);
  assert.equal(econ.stats.itemsUsed, 1);
  assert.equal(econ.remaining.has('portal'), false);
  assert.equal(scene().portals[0].left, 30);
  game.tick(.1);
  assert.deepEqual(cell(west), [0, 0]);
  assert.deepEqual(cell(east), [2, 8]);
  assert.equal(west.getHealth().current, 83);
  assert.deepEqual(cell(plant), [0, 0]);
  assert.deepEqual(cell(pea), [2, 8]);
  assert.deepEqual(cell(armor), [2, 8]);
  assert.equal(packets.filter(p => p.k === M.MOVED).length, 1);
  peer.tick(.25);
  assert.deepEqual(peer.find('zombie').map(z => [z.lane, z.col]), [[0, 0], [2, 8]]);
  game.tick(2);
  assert.deepEqual(cell(west), [0, 0]);
  assert.deepEqual(cell(east), [2, 8]);
  assert.equal(packets.filter(p => p.k === M.MOVED).length, 1);
  west.moveToCell(0, 1);
  game.tick(.1);
  west.moveToCell(0, 0);
  game.tick(.1);
  assert.deepEqual(cell(west), [2, 8]);
  replica.resume();
  lawn.sendSnapshot(true);
  assert.deepEqual(replica.modern, scene());
  game.tick(27.7);
  assert.deepEqual(scene().portals, []);
  lawn.sendSnapshot(true);
  assert.deepEqual(replica.modern.portals, []);
  assert.equal(await use('portal', 2, 8), 'energy');
});

test('two pairs have stable labels, independent expiry, and a shared limit even in test mode', async t => {
  const { game, use, scene, econ, lawn } = modern(t, { testMode: true });
  for (let i = 0; i < 3; i++) assert.equal(await use('time_rift'), null);
  assert.equal(await use('time_rift'), 'rift-limit');
  assert.equal(await use('portal', 1, 1), null);
  assert.equal(await use('portal', 1, 2), null);
  game.tick(5);
  assert.equal(await use('portal', 1, 1), 'portal-occupied');
  assert.equal(await use('portal', 3, 4), null);
  assert.equal(await use('portal', 1, 2), 'portal-occupied');
  assert.equal(await use('portal', 4, 4), null);
  assert.equal(await use('portal', 0, 0), 'portal-limit');
  assert.equal(econ.stats.itemsUsed, 5);
  assert.deepEqual(scene().portals.map(p => [p.group, p.left]), [[1, 25], [2, 30]]);
  const z = game.add('zombie', 'lawn', 3, 4);
  lawn.pause.setPeer(true);
  game.tick(25);
  assert.equal(z.snapshot().laneIndex, 3);
  lawn.pause.setPeer(false);
  game.tick(25);
  await flush();
  assert.equal(z.snapshot().laneIndex, 4);
  assert.deepEqual(scene().portals.map(p => [p.group, p.left]), [[2, 5]]);
  assert.equal(await use('portal', 1, 1), null);
  assert.deepEqual(scene().portals.map(p => p.group), [2, 1]);
  game.tick(5);
  assert.deepEqual(scene().portals.map(p => p.group), [1]);
  lawn.stop();
  assert.deepEqual(scene(), { rifts: [], portals: [] });
});

test('native gate transfer updates the actual lane and retains the original component', async () => {
  let judged = 0;
  const zombie = {
    uuid: 'z', isAlive: () => true, height: 30, hp: 135, lIndex: 1,
    judgeInLnC() { this.lIndex = this.worldPositionY / 100; judged++; },
  };
  const square = {
    getLane: lane => ({ floorY: lane * 100, zombiePool: () => lane === zombie.lIndex ? [zombie] : [] }),
    getSquareWorldPosition: (lane, col) => ({ x: 10 + 68 * col }),
  };
  const cc = { director: {}, js: { getClassByName: name => name === 'Square' ? square : null } };
  const engine = createEngine({ unsafe: { engine: { getCc: () => cc } } });
  await engine.init();
  assert.equal(engine.teleportZombie('z', 1, 4, 7), true);
  assert.deepEqual([zombie.worldPositionX, zombie.lIndex, zombie.height, zombie.hp], [486, 4, 30, 135]);
  assert.equal(engine.teleportZombie('z', 4, 1, 0), true);
  assert.deepEqual([zombie.worldPositionX, zombie.lIndex], [10, 1]);
  assert.equal(judged, 2);
  assert.equal(engine.teleportZombie('missing', 4, 1, 0), false);
});

test('both gate pairs and the native rift display follow snapshots without creating a gameplay portal', async t => {
  const original = globalThis.System;
  t.after(() => { if (original) globalThis.System = original; else delete globalThis.System; });
  const nodes = [], animations = [], slots = [];
  const layer = { layer: 1, isValid: true, addChild: n => nodes.push(n) };
  const cell = {
    node: { worldPosition: { x: 200, y: 100 } }, inLane: { icecubeLayer: layer },
    spawnPortal() { assert.fail('native portal would also displace plants'); },
  };
  const square = { getLnC: () => cell, SquareWidth: 70, SquareHeight: 80 };
  class Display {
    playAnimation(name, loops) { animations.push([name, loops]); return {}; }
    armature() {
      return { animation: {}, getSlot: key => ({ _setDisplayIndex: i => slots.push([key, i]) }) };
    }
  }
  class Node {
    isValid = true;
    addComponent(type) {
      if (type === 'cc.UITransform') return {};
      assert.equal(type, Display);
      return this.display = new Display();
    }
    setScale() {}
    setWorldPosition(...xyz) { this.position = xyz; }
    destroy() { this.isValid = false; }
  }
  const particle = { portal: () => ({ name: 'PortalInGame', data: { getComponent: () => ({
    dragonAsset: {}, dragonAtlasAsset: {}, armatureName: 'PortalInGame',
  }) } }) };
  globalThis.System = { get: id => id.endsWith('/Particles.ts') ? { particle } : null };
  const cc = { director: {}, Node, js: { getClassByName: name => ({ Square: square, 'dragonBones.ArmatureDisplay': Display })[name] } };
  const engine = createEngine({ unsafe: { engine: { getCc: () => cc } } });
  await engine.init();
  const dom = {}, overlay = new ModernOverlay(dom, engine, assert.fail);
  const rects = Array.from({ length: 5 }, (_, lane) => Array.from({ length: 9 }, (_, col) => ({
    left: col * 70, right: col * 70 + 70, top: lane * 80, bottom: lane * 80 + 80,
  })));
  const portals = [{ group: 1, a: [2, 1], b: [2, 3], left: 21.4 }, { group: 2, a: [3, 2], b: null, left: null }];
  const sync = (left, paused = false) => overlay.sync({ rifts: [{ lane: 0, col: 7, left }], portals }, rects, paused);
  sync(30);
  assert.match(dom.innerHTML, /native-rift/);
  assert.match(dom.innerHTML, /待配对/);
  assert.deepEqual(nodes[0].position, [228, 68, 0]);
  assert.deepEqual(slots[0], ['Content', 10]);
  portals[1].b = [4, 5];
  portals[1].left = 30;
  sync(21);
  sync(21, true);
  assert.equal(nodes[0].display.timeScale, 0);
  assert.equal(nodes.length, 1);
  for (const name of ['1A', '1B', '2A', '2B']) assert.ok(dom.innerHTML.includes(name));
  assert.equal(dom.innerHTML.match(/pair-1/g).length, 2);
  assert.equal(dom.innerHTML.match(/pair-2/g).length, 2);
  sync(.4);
  assert.deepEqual(animations, [['Spawn', 1], ['Idle', 0], ['Die', 1]]);
  const rifts = [7, 6, 5].map((col, i) => ({ lane: 0, col, left: .4 + i * 6 }));
  overlay.sync({ rifts, portals }, rects, false);
  assert.equal(dom.innerHTML.match(/native-rift/g).length, 3);
  assert.equal(nodes.length, 3);
  overlay.sync({ rifts: rifts.slice(1), portals }, rects, false);
  assert.deepEqual(nodes.map(n => n.isValid), [false, true, true]);
  overlay.clear();
  assert.ok(nodes.every(n => !n.isValid));
  assert.equal(dom.innerHTML, '');
  globalThis.System = {};
  sync(10);
  assert.match(dom.innerHTML, /class="gate rift"/);
});
