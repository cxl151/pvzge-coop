import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { buildTables, DATA_FILES } from '../mod/src/data/tables.js';
import { SceneItems } from '../mod/src/game/items.js';
import { Replica } from '../mod/src/game/replica.js';
import { spawnSunIdol } from '../mod/src/game/nativeSunIdol.js';
import { M, SIDES } from '../shared/protocol.js';
import { readIdol } from '../shared/sunPlunder.js';
import { createBotLawn } from '../tools/bot-lawn.js';
import { fakeGame } from './fakeGame.js';
import { LocalMatch } from './localMatch.js';

const world = buildTables(Object.fromEntries(Object.entries(DATA_FILES).map(([key, path]) =>
  [key, fs.readFileSync(new URL('../mod/' + path, import.meta.url), 'utf8')]))).world('egypt');
const card = world.items[2];

function setup(t, testMode = true) {
  const game = fakeGame(), packets = [], returned = [];
  let tomb, capture;
  const engine = { spawnSunIdol(lane, col, absorb) {
    capture = absorb;
    tomb = game.add('tomb', 'gravestone_tutorial', lane, col, 600);
    return {
      health: () => tomb.isAlive() ? tomb.getHealth().totalCurrent : 0,
      close: () => tomb.eliminate(), scatter: value => returned.push(value),
    };
  } };
  const lawn = new LocalMatch({ world, ctx: game.ctx, engine, testMode, loadout: { zombies: ['mummy'] },
    send: p => packets.push(p) });
  lawn.begin();
  t.after(() => lawn.stop());
  async function cast(seq, col = 4) {
    await lawn.onCommand({ id: card.id, seq, lane: 2, col });
    assert.equal(packets.at(-1).k, M.ACK);
    return packets.at(-1).reason;
  }
  function drop(value, y = 1) {
    let left = value;
    capture(value, .5, y, remainder => { left = remainder; });
    return left;
  }
  function step(seconds) {
    for (let n = 0; n < seconds; n++) game.tick(1);
    lawn.sendSnapshot();
  }
  return { game, lawn, packets, cast, drop, step, returned, get tomb() { return tomb; } };
}

test('idol checks the empty tile, refunds failures and credits only a surviving idol once', async t => {
  const s = setup(t, false), { lawn, game, cast, step, packets, drop } = s;
  const econ = lawn.econ;
  assert.equal(await cast(1), 'locked');
  step(75);
  assert.equal(await cast(2, 3), 'outside-zone');
  assert.equal(await cast(3, 9), 'outside-zone');
  const plant = game.add('plant', 'sunflower', 2, 4);
  assert.equal(await cast(4), 'idol-cell');
  assert.equal(econ.energy, 3);
  plant.eliminate();
  const beforeGrave = econ.energy;
  const grave = game.add('tomb', 'gravestone_egypt', 2, 4);
  assert.equal(await cast(5), 'idol-cell');
  grave.eliminate();
  assert.equal(econ.energy, beforeGrave);
  assert.equal(econ.cooldownLeft(card.id), 0);
  assert.equal(await cast(6, 8), null);
  assert.equal(await cast(6, 8), null);
  assert.equal(await cast(7), 'cooldown');
  assert.equal(econ.energy, beforeGrave - 2);
  assert.equal(econ.cooldownLeft(card.id), 40);
  assert.equal(econ.stats.itemsUsed, 1);
  assert.equal(s.tomb.getHealth().totalCurrent, 600);
  assert.equal(drop(75, -6), 0);
  assert.equal(drop(50), 25);
  assert.equal(drop(25), 25);
  assert.equal(lawn.items.freeCells(4, []).length, 24);
  s.tomb.damage(599);
  step(11);
  const snap = packets.at(-1);
  assert.equal(snap.sceneItems.sunPlunder.hp, 1);
  assert.equal(snap.sceneItems.sunPlunder.stored, 100);
  assert.ok(!snap.ents.some(e => e[2] === 'gravestone_tutorial'));
  assert.ok(!packets.some(p => p.k === M.SPAWNED && p.e[2] === 'gravestone_tutorial'));
  const before = econ.brains;
  step(1);
  assert.equal(econ.brains, before + econ.rate() + 100);
  assert.equal(s.tomb.isAlive(), false);
  assert.deepEqual(s.returned, []);
  lawn.sendSnapshot(true);
  assert.equal(econ.brains, before + econ.rate() + 100);
  step(1);
  assert.equal(lawn.items.snapshot().sunPlunder, undefined);
});

test('break gives back exactly the captured value, including on the final tick, and stops capture immediately', async t => {
  const s = setup(t);
  await s.cast(1);
  assert.equal(await s.cast(2, 6), 'idol-active');
  assert.equal(s.drop(5), 0);
  assert.equal(s.drop(50), 0);
  s.step(11);
  s.tomb.damage(600);
  assert.equal(s.drop(50), 50);
  const before = s.lawn.econ.brains;
  s.step(1);
  assert.deepEqual(s.returned, [55]);
  assert.equal(s.lawn.econ.brains, before + s.lawn.econ.rate());
  assert.equal(s.packets.at(-1).sceneItems.sunPlunder.hp, 0);
  s.step(1);
  assert.deepEqual(s.returned, [55]);
  assert.equal(await s.cast(3), null);
  s.drop(50);
  s.lawn.stop();
  assert.equal(s.tomb.isAlive(), false);
  assert.deepEqual(s.returned, [55]);
});

test('pause holds the idol, baseline restores the beam and a delayed result survives resync', async t => {
  const s = setup(t);
  await s.cast(1);
  s.step(2);
  s.lawn.referee.setPause(SIDES.ZOMBIE, true);
  s.game.tick(1);
  s.lawn.referee.setPause(SIDES.ZOMBIE, false);
  s.drop(25);
  s.lawn.sendSnapshot(true);
  const replica = new Replica({ world, ctx: fakeGame().ctx, engine: {}, send() {} });
  replica.begin();
  t.after(() => replica.stop());
  replica.onMessage(s.packets.at(-1));
  assert.equal(replica.idol.stored, 25);
  assert.equal(replica.idol.start, 0);
  assert.deepEqual(replica.idol.flights, [{ x: .5, y: 1, start: 2 }]);
  s.step(9);
  const before = s.lawn.econ.brains;
  s.game.tick(1);
  s.lawn.referee.disconnect();
  s.lawn.sendSnapshot();
  assert.equal(s.lawn.econ.brains, before + 9);
  s.lawn.referee.resume();
  assert.equal(s.lawn.econ.brains, before + 9 + 25);
  s.lawn.sendSnapshot(true);
  assert.equal(s.lawn.econ.brains, before + 9 + 25);
});

test('helper rejects unapproved, premature, wrong-cell, excessive and duplicate idol claims', async t => {
  const s = setup(t), { referee } = s.lawn;
  await s.cast(1);
  const report = { seq: 1, hp: 300, stored: 100, age: 12, ended: 0, lane: 2, col: 4 };
  assert.equal(referee.settleIdol(report), false);
  for (let i = 0; i < 12; i++) referee.tick(1);
  const before = referee.econ.brains;
  for (const change of [{ seq: 0 }, { lane: 0 }, { col: 7 }, { stored: 101 }, { stored: -1 },
    { hp: 601 }, { age: 11 }, { ended: -1 }, { age: NaN }]) {
    assert.equal(referee.settleIdol({ ...report, ...change }), false);
  }
  referee.receive(SIDES.ZOMBIE, { k: M.SNAP, frame: 10, sceneItems: { sunPlunder: report }, ents: [] });
  assert.equal(referee.econ.brains, before);
  assert.equal(referee.settleIdol(report), true);
  assert.equal(referee.settleIdol(report), true);
  assert.equal(referee.econ.brains, before + 100);
  assert.equal(readIdol({ ...report, col: 2 }, 13), null);
  assert.equal(readIdol({ ...report, age: 14, ended: 2 }, 14), null);
});

test('bot idol steals fresh sky and plant drops, then scatters collectible suns on destruction', async t => {
  const bot = createBotLawn(world);
  const lawn = new LocalMatch({ ...bot, world, testMode: true, loadout: { zombies: ['mummy'] }, send() {} });
  lawn.begin();
  t.after(() => lawn.stop());
  await lawn.onCommand({ id: card.id, seq: 1, lane: 4, col: 7 });
  const [idol] = bot.ctx.entities.list({ kind: 'tomb' });
  assert.equal(idol.snapshot().health.totalCurrent, 600);
  for (let i = 0; i < 45; i++) bot.step(.1);
  assert.equal(lawn.items.sunPlunder.idol.stored, 100);
  assert.equal(bot.sunCollected, 0);
  idol.damage(600);
  bot.step(.1);
  assert.deepEqual(bot.engine.watchSunDrops().snapshot().map(d => d[4]), [50, 50]);
  for (let i = 0; i < 10; i++) bot.step(.1);
  assert.equal(bot.sunCollected, 100);
});

test('native interception leaves old drops alone, splits a large drop and restores pooled components on death', async t => {
  const previous = globalThis.System, drops = [];
  t.after(() => { globalThis.System = previous; });
  const point = { x: 400, y: -200 }, opacity = { opacity: 238 };
  function produceSun(value, position, height, count = true) {
    const d = { value, height, worldPosition: position, worldPositionX: position.x, worldPositionY: position.y,
      count, shrink() { this.collected = true; }, linearVelocity: {} };
    drops.push(d);
    return [d];
  }
  const source = { produceSun };
  globalThis.System = { get: key => key.endsWith('/Sunflower.ts') ? { sunflower: source } : null };
  const [old] = source.produceSun(50, point, 20);
  const tomb = { node: { isValid: true, getComponent: () => opacity }, get toughness() { return 500; },
    isAlive() { return !this.dead; }, setBodyRec() {}, onDamaged() {},
    die() { this.dead = true; this.characterOnDisable(); }, characterOnDisable() {} };
  const cell = { isInLawn: () => true, tombable: () => true, getAllPlants: () => [],
    SpawnGridItem(type) { assert.notEqual(type, 'gravestone_egypt'); return this.tombstone = tomb; } };
  const square = { getLnC: () => cell, SquareHeight: 100, SquareWidth: 100,
    getSquareWorldPosition: (l, c) => ({ x: c * 100, y: -l * 100 }) };
  const cc = { UIOpacity: class {} };
  const items = new SceneItems({ world, ctx: fakeGame().ctx, engine: {
    spawnSunIdol: (...args) => spawnSunIdol(cc, square, ...args, assert.fail),
  } });
  t.after(() => items.close());
  assert.equal((await items.use(card, 2, 4, 1)).ok, true);
  assert.equal(tomb.health, 600);
  assert.equal(tomb.toughness, 600);
  assert.equal(opacity.opacity, 0);
  const [sky] = source.produceSun(75, point, 700, false);
  const [flower] = source.produceSun(50, point, 20);
  assert.ok(sky.collected && flower.collected && !old.collected);
  assert.equal(drops.at(-1).value, 25);
  assert.equal(drops.at(-1).count, false);
  assert.equal(items.snapshot().sunPlunder.stored, 100);
  const [extra] = source.produceSun(50, point, 20);
  assert.ok(!extra.collected);
  tomb.die();
  assert.equal(source.produceSun, produceSun);
  assert.equal(opacity.opacity, 238);
  assert.equal(tomb.toughness, 500);
  tomb.dead = false; // recycled in the same square
  items.tick();
  assert.deepEqual(drops.slice(-4).map(d => d.value), [25, 25, 25, 25]);
  assert.ok(drops.slice(-4).every(d => !d.count && !d.collected));
  assert.equal(new Set(drops.slice(-4).map(d => d.linearVelocity.x)).size, 4);
  assert.equal(tomb.dead, false);

  for (const added of [{ opacity: 255 }, null]) {
    tomb.dead = false;
    tomb.node.getComponent = type => { assert.equal(type, cc.UIOpacity); return null; };
    tomb.node.addComponent = name => { assert.equal(name, 'cc.UIOpacity'); return added; };
    const body = await spawnSunIdol(cc, square, 2, 4, assert.fail, new AbortController().signal);
    if (added) {
      assert.equal(added.opacity, 0);
      body.close();
      assert.equal(added.opacity, 255);
    } else assert.equal(body, undefined);
    assert.ok(tomb.dead);
    assert.equal(tomb.toughness, 500);
    assert.equal(source.produceSun, produceSun);
  }
});

test('late spawn after teardown closes the body without paying out', async () => {
  const { promise, resolve } = Promise.withResolvers();
  const items = new SceneItems({ world, ctx: fakeGame().ctx, engine: { spawnSunIdol: () => promise } });
  const cast = items.use(card, 0, 4, 1);
  let closed = false;
  items.close();
  resolve({ close() { closed = true; }, scatter: assert.fail });
  assert.equal((await cast).reason, 'match-over');
  assert.equal(closed, true);
  assert.equal(items.snapshot().sunPlunder, undefined);
});
