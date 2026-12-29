import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { buildTables, DATA_FILES, validateAgainstGame } from '../mod/src/data/tables.js';
import { readModernScene, riftCandidates } from '../mod/src/game/modern.js';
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
    const bosses = w.id === 'kongfu' ? 3 : 1;
    assert.equal(enabled.length, w.zombies.length - bosses, w.id);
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
  econ.t = 20;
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
  econ.t += 15;
  assert.equal(await use('time_rift'), null);
  assert.deepEqual(scene().rifts, [{ lane: 4, col: 8, left: 30 }]);
  lawn.stop();
  game.tick(40);
  assert.deepEqual(scene().rifts, []);
  assert.equal(game.spawned.length, 9);
});

test('four staggered rifts summon independently, refund the fifth and free one slot at a time', async t => {
  const { game, lawn, replica, use, econ, scene } = modern(t);
  econ.t = 20;
  econ.energy = 5;
  lawn.items.random = () => 0;
  const bar = () => Hud.prototype.barHtml.call({
    world: lawn.world, state: { nativeCards: true }, match: { replica }, cards: () => [lawn.world.items[0]],
  }, econ.state());
  const counts = () => [4, 5, 6, 7].map(col => game.find('zombie').filter(z => z.col === col).length);
  assert.equal(await use('time_rift'), null);
  game.tick(2);
  assert.equal(await use('time_rift'), 'cooldown');
  econ.t += 14;
  assert.equal(await use('time_rift'), null);
  game.tick(2);
  econ.t += 14;
  assert.equal(await use('time_rift'), null);
  lawn.sendSnapshot(true);
  assert.match(bar(), /disabled/);
  game.tick(1);
  econ.t += 14;
  assert.doesNotMatch(bar(), /disabled/);
  assert.equal(await use('time_rift'), null);
  econ.t += 15;
  assert.equal(await use('time_rift'), 'rift-limit');
  assert.equal(econ.energy, 1);
  assert.equal(econ.stats.itemsUsed, 4);
  assert.deepEqual(scene().rifts, [
    { lane: 0, col: 4, left: 25 }, { lane: 0, col: 5, left: 27 },
    { lane: 0, col: 6, left: 29 }, { lane: 0, col: 7, left: 30 },
  ]);
  replica.resume();
  lawn.sendSnapshot(true);
  assert.deepEqual(replica.modern, scene());
  assert.match(bar(), /disabled.*25 秒/s);
  game.tick(1);
  await flush();
  assert.deepEqual(counts(), [1, 0, 0, 0]);
  game.tick(24);
  await flush();
  assert.deepEqual(counts(), [5, 4, 4, 4]);
  lawn.sendSnapshot(true);
  assert.deepEqual(replica.modern.rifts.map(r => r.left), [2, 4, 5]);
  assert.doesNotMatch(bar(), /disabled/);
  assert.equal(await use('time_rift'), null);
  assert.equal(econ.energy, 0);
  game.tick(5);
  await flush();
  assert.deepEqual(counts(), [5, 5, 5, 5]);
  assert.deepEqual(scene().rifts, [{ lane: 0, col: 4, left: 25 }]);
  game.tick(25);
  await flush();
  assert.deepEqual(counts(), [10, 5, 5, 5]);
  assert.deepEqual(scene().rifts, []);
});

test('a rift uses native spawn with the original type and retries an unsupported summon', async t => {
  const { game, lawn, packets, use, econ } = modern(t);
  econ.t = 20;
  lawn.items.random = () => 0;
  const attempts = [];
  lawn.engine.spawnZombieAt = async (type, lane, col, entrance) => {
    attempts.push([type, lane, col, entrance]);
    if (type === 'mummy') return [];
    return [{ uuid: game.add('zombie', 'mummy', lane, col).id }];
  };
  assert.equal(await use('time_rift'), null);
  game.tick(6);
  await flush();
  assert.deepEqual(attempts, [['mummy', 0, 4, 'rift'], ['mummy_armor1', 0, 4, 'rift']]);
  assert.equal(unpackEntity(packets.find(p => p.k === M.SPAWNED).e).type, 'mummy_armor1');
});

test('portals activate after both clicks, move living zombies both ways, and ignore plants and shots', async t => {
  const { game, peer, packets, lawn, replica, use, econ, scene } = modern(t);
  econ.t = 15;
  assert.equal(await use('portal', 0, 9), 'outside-zone');
  for (let col = 0; col < 4; col++) assert.equal(await use('portal', 0, col), 'outside-zone');
  assert.equal(econ.energy, 1);
  assert.deepEqual(scene().portals, []);
  assert.equal(await use('portal', 2, 8), null);
  assert.equal(econ.energy, 0);
  assert.equal(await use('portal', 0, 3), 'outside-zone');
  assert.equal(await use('portal', 2, 8), 'portal-occupied');
  assert.equal(econ.remaining.get('portal'), 1);
  const west = game.add('zombie', 'lawn', 2, 8, 83);
  const east = game.add('zombie', 'lawn_imp', 0, 4, 87);
  const pea = game.add('projectile', 'pea', 2, 8);
  const plant = game.add('plant', 'peashooter', 0, 4);
  const armor = game.add('armor', 'cone', 2, 8);
  const cell = h => [h.snapshot().laneIndex, h.snapshot().columnIndex];
  game.tick(31);
  lawn.sendSnapshot(true);
  await flush();
  assert.deepEqual(cell(west), [2, 8]);
  assert.deepEqual(replica.modern.portals, [{ group: 1, a: [2, 8], b: null, left: null }]);
  assert.equal(await use('portal', 0, 4), null);
  assert.equal(econ.energy, 0);
  assert.equal(econ.stats.itemsUsed, 1);
  assert.equal(econ.remaining.has('portal'), false);
  assert.equal(scene().portals[0].left, 30);
  game.tick(.1);
  assert.deepEqual(cell(west), [0, 4]);
  assert.deepEqual(cell(east), [2, 8]);
  assert.equal(west.getHealth().current, 83);
  assert.deepEqual(cell(plant), [0, 4]);
  assert.deepEqual(cell(pea), [2, 8]);
  assert.deepEqual(cell(armor), [2, 8]);
  assert.equal(packets.filter(p => p.k === M.MOVED).length, 1);
  peer.tick(.25);
  assert.deepEqual(peer.find('zombie').map(z => [z.lane, z.col]), [[0, 4], [2, 8]]);
  game.tick(2);
  assert.deepEqual(cell(west), [0, 4]);
  assert.deepEqual(cell(east), [2, 8]);
  assert.equal(packets.filter(p => p.k === M.MOVED).length, 1);
  west.moveToCell(0, 5);
  game.tick(.1);
  west.moveToCell(0, 4);
  game.tick(.1);
  assert.deepEqual(cell(west), [2, 8]);
  replica.resume();
  lawn.sendSnapshot(true);
  assert.deepEqual(replica.modern, scene());
  game.tick(27.7);
  assert.deepEqual(scene().portals, []);
  lawn.sendSnapshot(true);
  assert.deepEqual(replica.modern.portals, []);
  econ.t += 12;
  assert.equal(await use('portal', 2, 8), 'energy');
});

test('neither portal moves bosses, including those reported under a base codename', async t => {
  const { game, use, lawn, econ } = modern(t);
  econ.t = 15;
  assert.equal(await use('portal', 0, 4), null);
  assert.equal(await use('portal', 4, 8), null);
  const boss = game.add('zombie', 'zombossmech_modern1', 0, 4);
  const kongfu = game.add('zombie', 'kongfu_boss_chi', 4, 8);
  const masked = game.add('zombie', 'lawn', 4, 8);
  lawn.announceZombie(masked.id, 'zombossmech_modern1', masked);
  const native = game.add('zombie', 'lawn', 0, 4);
  lawn.engine.zombieType = id => id === native.id ? 'RTID(ZombossMech_Egypt@ZombieTypes)' : null;
  const giant = game.add('zombie', 'lawn_gargantuar', 0, 4);
  const attempts = [];
  lawn.engine.teleportZombie = id => { attempts.push(id); return false; };
  game.tick(.1);
  assert.deepEqual(attempts, [giant.id]);
  assert.deepEqual([boss, kongfu, masked, native, giant].map(h => h.snapshot().columnIndex), [4, 8, 8, 4, 8]);
});

test('invalid portal endpoints and groups are rejected by the lawn and replica', async t => {
  const { lawn, scene } = modern(t);
  const place = (lane, col) => lawn.executeCommand({ id: 'portal', lane, col });
  assert.equal((await place(1, 3)).reason, 'outside-zone');
  assert.equal((await place(1, 4)).ok, true);
  assert.equal((await place(2, 3)).reason, 'outside-zone');
  assert.deepEqual(scene().portals, [{ group: 1, a: [1, 4], b: null, left: null }]);
  const valid = { group: 3, a: [1, 4], b: [2, 8], left: 30 };
  for (const error of [{ a: [1, 3] }, { b: [2, 3] }, { group: 4 }, { group: 1.5 }]) {
    assert.deepEqual(readModernScene({ portals: [valid, { ...valid, ...error }] }).portals, [valid]);
  }
});

test('a pending third pair can be completed and a fourth pair costs nothing when refused', async t => {
  const { game, use, econ, lawn, replica } = modern(t);
  econ.t = 15;
  econ.energy = 4;
  const bar = () => Hud.prototype.barHtml.call({
    world: lawn.world, state: { nativeCards: true }, match: { replica }, cards: () => [lawn.world.items[1]],
  }, econ.state());
  for (const lane of [0, 1, 2]) {
    assert.equal(await use('portal', lane, 4), null);
    lawn.sendSnapshot(true);
    assert.match(bar(), /放 B 门/);
    assert.doesNotMatch(bar(), /disabled/);
    assert.equal(await use('portal', lane, 8), null);
    game.tick(1);
    econ.t += 11;
  }
  lawn.sendSnapshot(true);
  assert.match(bar(), /disabled.*27 秒/s);
  assert.equal(await use('portal', 3, 4), 'portal-limit');
  assert.equal(econ.stats.itemsUsed, 3);
  assert.equal(econ.energy, 1);
  assert.equal(econ.remaining.has('portal'), false);
  game.tick(27);
  lawn.sendSnapshot(true);
  assert.doesNotMatch(bar(), /disabled/);
  assert.equal(await use('portal', 3, 4), null);
  assert.equal(econ.energy, 0);
});

test('three pairs keep stable labels and independent expiry alongside four rifts in test mode', async t => {
  const { game, use, scene, econ, lawn, replica } = modern(t, { testMode: true });
  for (let i = 0; i < 4; i++) assert.equal(await use('time_rift'), null);
  assert.equal(await use('time_rift'), 'rift-limit');
  assert.equal(await use('portal', 1, 3), 'outside-zone');
  assert.equal(await use('portal', 1, 4), null);
  assert.equal(await use('portal', 1, 5), null);
  game.tick(5);
  assert.equal(await use('portal', 1, 4), 'portal-occupied');
  assert.equal(await use('portal', 3, 4), null);
  assert.equal(await use('portal', 1, 5), 'portal-occupied');
  assert.equal(await use('portal', 4, 4), null);
  game.tick(2);
  assert.equal(await use('portal', 0, 6), null);
  assert.equal(await use('portal', 0, 3), 'outside-zone');
  assert.equal(await use('portal', 2, 8), null);
  assert.equal(await use('portal', 0, 7), 'portal-limit');
  assert.equal(econ.stats.itemsUsed, 7);
  assert.deepEqual(scene().portals.map(p => [p.group, p.left]), [[1, 23], [2, 28], [3, 30]]);
  lawn.sendSnapshot(true);
  assert.deepEqual(replica.modern, scene());
  const z = game.add('zombie', 'lawn', 3, 4);
  const other = game.add('zombie', 'lawn_imp', 2, 8);
  lawn.pause.setPeer(true);
  game.tick(23);
  assert.equal(z.snapshot().laneIndex, 3);
  lawn.pause.setPeer(false);
  game.tick(23);
  await flush();
  assert.equal(z.snapshot().laneIndex, 4);
  assert.equal(other.snapshot().laneIndex, 0);
  assert.deepEqual(scene().portals.map(p => [p.group, p.left]), [[2, 5], [3, 7]]);
  assert.equal(await use('portal', 1, 4), null);
  assert.deepEqual(scene().portals.map(p => p.group), [2, 3, 1]);
  game.tick(5);
  assert.deepEqual(scene().portals.map(p => p.group), [3, 1]);
  game.tick(2);
  assert.deepEqual(scene().portals.map(p => p.group), [1]);
  lawn.stop();
  assert.deepEqual(scene(), { rifts: [], portals: [] });
});

test('native gate transfer updates the actual lane and retains the original component', async () => {
  let judged = 0;
  const zombie = {
    uuid: 'z', Zombie_Type: 'lawn', isAlive: () => true, height: 30, hp: 135, lIndex: 1,
    judgeInLnC() { this.lIndex = this.worldPositionY / 100; judged++; },
  };
  const square = {
    getLane: lane => ({ floorY: lane * 100, zombiePool: () => lane === zombie.lIndex ? [zombie] : [] }),
    getSquareWorldPosition: (lane, col) => ({ x: 10 + 68 * col }),
  };
  const cc = { director: {}, js: { getClassByName: name => name === 'Square' ? square : null } };
  const engine = createEngine({ unsafe: { engine: { getCc: () => cc } } });
  await engine.init();
  assert.equal(engine.zombieType('z', 1), 'lawn');
  assert.equal(engine.teleportZombie('z', 1, 4, 7), true);
  assert.deepEqual([zombie.worldPositionX, zombie.lIndex, zombie.height, zombie.hp], [486, 4, 30, 135]);
  assert.equal(engine.teleportZombie('z', 4, 1, 4), true);
  assert.deepEqual([zombie.worldPositionX, zombie.lIndex], [282, 1]);
  assert.equal(judged, 2);
  assert.equal(engine.teleportZombie('missing', 4, 1, 4), false);
});

test('three gate pairs and four native rifts follow snapshots without creating a gameplay portal', async t => {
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
  const portals = [
    { group: 1, a: [2, 4], b: [2, 5], left: 21.4 },
    { group: 2, a: [3, 6], b: [3, 7], left: 25 },
    { group: 3, a: [4, 8], b: null, left: null },
  ];
  const sync = (left, paused = false) => overlay.sync({ rifts: [{ lane: 0, col: 7, left }], portals }, rects, paused);
  sync(30);
  assert.match(dom.innerHTML, /native-rift/);
  assert.match(dom.innerHTML, /待配对/);
  assert.deepEqual(nodes[0].position, [228, 68, 0]);
  assert.deepEqual(slots[0], ['Content', 10]);
  portals[2].b = [4, 5];
  portals[2].left = 30;
  sync(21);
  sync(21, true);
  assert.equal(nodes[0].display.timeScale, 0);
  assert.equal(nodes.length, 1);
  for (const name of ['1A', '1B', '2A', '2B', '3A', '3B']) assert.ok(dom.innerHTML.includes(name));
  assert.equal(dom.innerHTML.match(/pair-1/g).length, 2);
  assert.equal(dom.innerHTML.match(/pair-2/g).length, 2);
  assert.equal(dom.innerHTML.match(/pair-3/g).length, 2);
  sync(.4);
  assert.deepEqual(animations, [['Spawn', 1], ['Idle', 0], ['Die', 1]]);
  const rifts = [7, 6, 5, 4].map((col, i) => ({ lane: 0, col, left: .4 + i * 6 }));
  overlay.sync({ rifts, portals }, rects, false);
  assert.equal(dom.innerHTML.match(/native-rift/g).length, 4);
  assert.equal(nodes.length, 4);
  overlay.sync({ rifts: rifts.slice(1), portals }, rects, false);
  assert.deepEqual(nodes.map(n => n.isValid), [false, true, true, true]);
  overlay.clear();
  assert.ok(nodes.every(n => !n.isValid));
  assert.equal(dom.innerHTML, '');
  globalThis.System = {};
  sync(10);
  assert.match(dom.innerHTML, /class="gate rift"/);
});
