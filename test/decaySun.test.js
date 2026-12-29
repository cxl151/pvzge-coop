import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { buildTables, DATA_FILES } from '../mod/src/data/tables.js';
import { createEngine } from '../mod/src/game/engine.js';
import { MatchController } from '../mod/src/game/match.js';
import { Replica } from '../mod/src/game/replica.js';
import { sunPosition } from '../mod/src/ui/decaySunOverlay.js';
import { DecaySuns, readDecaySuns } from '../shared/decaySun.js';
import { M } from '../shared/protocol.js';
import { fakeEngine, fakeGame } from './fakeGame.js';
import { LocalMatch } from './localMatch.js';

const world = buildTables(Object.fromEntries(Object.entries(DATA_FILES).map(([key, file]) =>
  [key, fs.readFileSync(new URL('../mod/' + file, import.meta.url), 'utf8')]))).world('future');
const card = world.items.find(item => item.handler === 'decaySun');

function match(t, engine = fakeEngine()) {
  const game = fakeGame(), packets = [], visuals = [];
  const lawn = new LocalMatch({ ctx: game.ctx, world, engine, loadout: { zombies: ['future'] },
    send: msg => packets.push(structuredClone(msg)), onVisual: msg => visuals.push(msg) });
  t.after(() => { lawn.stop(); lawn.referee.close(); });
  lawn.begin();
  let seq = 0;
  async function command(op, id, details) {
    await lawn.referee.receive('zombie', { k: M.CMD, op, id, seq: ++seq, ...details });
    const ack = packets.at(-1);
    assert.equal(ack.k, M.ACK);
    return ack;
  }
  const cast = details => command('useItem', card.id, details);
  const click = (id, details) => command('detonateSun', id, details);
  const advance = n => { for (let i = 0; i < n; i++) game.tick(1); game.interval(); };
  return { game, lawn, packets, visuals, cast, click, advance };
}

test('GE purple sun flight duration, four distinct left-side cells, independent expiration and icon alpha', () => {
  const png = fs.readFileSync(new URL('../mod/' + card.texture, import.meta.url));
  assert.equal(png[25], 6);
  assert.equal(png.readUInt32BE(16), 256);
  assert.equal(png.readUInt32BE(20), 256);
  const suns = new DecaySuns();
  const draws = [0, 0, .999, .999, .5, .5, .3, .25];
  suns.cast(1, 0, () => draws.shift());
  const frames = suns.snapshot(0);
  assert.equal(new Set(frames.map(([, l, c]) => l * 4 + c)).size, 4);
  assert.deepEqual(frames.slice(0, 2), [['sun:1:0', 0, 0, 700 / 90], ['sun:1:1', 4, 3, 500 / 90]]);
  const drop = sunPosition({ left: 0, right: 68, top: 0, bottom: 80.77 }, 2);
  assert.equal(drop.lift, 180);
  assert.equal(drop.x, 34);
  assert.equal(suns.expire(500 / 90 - .001), 0);
  assert.equal(suns.take('sun:1:1', 500 / 90), undefined);
  assert.equal(suns.expire(500 / 90), 50);
  assert.equal(suns.expire(500 / 90), 0);
  assert.equal(suns.expire(700 / 90), 150);
  assert.deepEqual(suns.snapshot(8), []);
});

test('four suns in one column keep at least one row between their centers while falling', () => {
  const draws = [0, .999, .16, .6, .34, .3, .54, 0];
  const suns = new DecaySuns();
  suns.cast(2, 0, () => draws.shift());
  const frames = suns.snapshot(0);
  assert.deepEqual(frames.map(([, lane, col]) => [lane, col]), [[0, 0], [1, 0], [2, 0], [3, 0]]);
  for (let i = 1; i < frames.length; i++) assert.ok(frames[i - 1][3] >= frames[i][3]);
});

test('a 2-energy cast grants 50 brains per unclicked sun once, on the unpaused referee clock', async t => {
  const { lawn, packets, cast, advance } = match(t);
  assert.equal((await cast()).reason, 'locked');
  advance(29);
  assert.equal((await cast()).reason, 'locked');
  advance(1);
  const ack = await cast();
  assert.equal(ack.econ.energy, 0);
  assert.equal(lawn.econ.cooldownLeft(card.id), 25);
  assert.equal((await cast({ seq: ack.seq })).ok, true);
  assert.equal(lawn.econ.stats.itemsUsed, 1);
  assert.equal((await cast()).reason, 'cooldown');
  advance(2);
  assert.equal(lawn.decaySuns.size, 4);
  const active = packets.at(-1).sceneItems.decaySun;
  assert.equal(active.length, 4);
  for (const [, lane, col] of active) assert.ok(lane >= 0 && lane <= 4 && col >= 0 && col <= 3);
  const before = lawn.econ.brains;
  lawn.referee.setPause('zombie', true);
  advance(3);
  assert.deepEqual(packets.at(-1).sceneItems.decaySun, active);
  lawn.referee.setPause('zombie', false);
  lawn.referee.disconnect();
  advance(2);
  lawn.referee.resume();
  assert.equal(packets.at(-1).baseline, true);
  assert.deepEqual(packets.at(-1).sceneItems.decaySun, active);
  assert.equal(lawn.econ.brains, before);
  advance(6);
  assert.equal(lawn.econ.brains, before + 6 * 9 + 200);
  assert.equal(packets.filter(p => p.k === M.ITEM && p.phase === 'land').length, 4);
  assert.equal(lawn.decaySuns.size, 0);
  advance(1);
  assert.equal(lawn.econ.brains, before + 7 * 9 + 200);
});

test('only a zombie click can consume a sun, every live layer in its cell takes 700 once and nothing splashes', async t => {
  const { lawn, game, cast, click, advance, visuals } = match(t);
  lawn.econ.t = 30;
  lawn.econ.energy = 2;
  await cast();
  advance(1);
  const [{ id, lane, col }, other] = lawn.decaySuns.values();
  const neighbor = (col + 1) % 4;
  const top = game.add('plant', 'pumpkin', lane, col, 2200);
  const base = game.add('plant', 'wallnut', lane, col, 1000);
  const weak = game.add('plant', 'sunflower', lane, col, 300);
  const moved = game.add('plant', 'peashooter', lane, col, 300);
  moved.moveToCell(lane, neighbor);
  const ignored = [moved, game.add('plant', 'sunflower', (lane + 1) % 5, col, 300),
    game.add('plant', 'zombiepotion_speed', lane, col, 300), game.add('zombie', 'future', lane, col, 300),
    game.add('tomb', 'tomb', lane, col, 300), game.add('plant', 'enemy', lane, col, 300, 'zombie')];
  const before = lawn.econ.brains;
  await lawn.referee.receive('plant', { k: M.CMD, op: 'detonateSun', seq: 5, id });
  assert.equal(top.getHealth().current, 2200);
  assert.equal((await click('sun:999:2')).reason, 'sun-gone');
  lawn.referee.setPause('plant', true);
  assert.equal((await click(id)).reason, 'busy');
  lawn.referee.setPause('plant', false);
  const ack = await click(id, { lane, col: neighbor, damage: 10000 });
  assert.ok(ack.ok);
  assert.ok((await click(id, { seq: ack.seq })).ok);
  assert.equal((await click(id)).reason, 'sun-gone');
  assert.equal(top.getHealth().current, 1500);
  assert.equal(base.getHealth().current, 300);
  assert.equal(weak.isAlive(), false);
  assert.equal(lawn.econ.stats.plantsKilled, 1);
  assert.equal(lawn.econ.energy, 0, 'decay sun kill must not refund energy');
  assert.equal(lawn.econ.stats.itemsUsed, 1);
  assert.equal(visuals.length, 1);
  assert.deepEqual([visuals[0].lane, visuals[0].col], [lane, col]);
  for (const handle of ignored) assert.equal(handle.getHealth().current, 300);
  base.damage(300, { team: 'zombie' });
  assert.equal(lawn.econ.energy, 1, 'surviving plant killed later still grants energy');
  advance(8);
  assert.equal((await click(other.id)).reason, 'sun-gone');
  assert.equal(lawn.econ.brains, before + 9 * 8 + 150);
});

function failNextPlantScan(game) {
  const list = game.ctx.entities.list;
  game.ctx.entities.list = query => {
    if (query.kind !== 'plant') return list(query);
    game.ctx.entities.list = list;
    throw new Error('plant pool unavailable');
  };
}

test('failed decay scan restores the same cell and deadline and pays all four landings once', async t => {
  const { lawn, game, cast, click, advance, packets } = match(t);
  lawn.econ.t = 30;
  lawn.econ.energy = 2;
  await cast();
  advance(1);
  const [drop] = lawn.decaySuns.values();
  const target = game.add('plant', 'wallnut', drop.lane, drop.col, 1000);
  const before = lawn.econ.brains;
  failNextPlantScan(game);
  const failed = await click(drop.id);
  assert.equal(failed.reason, 'unsupported');
  assert.equal((await click(drop.id, { seq: failed.seq })).reason, 'unsupported');
  advance(1);
  assert.deepEqual(lawn.decaySuns.get(drop.id), drop);
  assert.equal(target.getHealth().current, 1000);
  advance(7);
  assert.equal(lawn.econ.brains, before + 8 * 9 + 200);
  assert.equal(packets.filter(m => m.k === M.ITEM && m.phase === 'land' && m.id === drop.id).length, 1);
});

test('a fresh click can detonate a restored sun, a replay of the failed click cannot restore it twice', async t => {
  const { lawn, game, cast, click, advance } = match(t);
  lawn.econ.t = 30;
  lawn.econ.energy = 2;
  await cast();
  advance(1);
  const [{ id, lane, col }] = lawn.decaySuns.values();
  const target = game.add('plant', 'wallnut', lane, col, 1800);
  failNextPlantScan(game);
  const failed = await click(id);
  assert.equal(failed.reason, 'unsupported');
  assert.ok((await click(id)).ok);
  assert.equal((await click(id, { seq: failed.seq })).reason, 'unsupported');
  assert.equal((await click(id)).reason, 'sun-gone');
  assert.equal(target.getHealth().current, 1100);
  const before = lawn.econ.brains;
  advance(8);
  assert.equal(lawn.econ.brains, before + 8 * 9 + 150);
});

test('a late failed scan credits the reserved sun once even if the lawn resends the result', async t => {
  const { lawn, game, cast, advance, packets } = match(t);
  lawn.econ.t = 30;
  lawn.econ.energy = 2;
  await cast();
  advance(1);
  const [{ id }] = lawn.decaySuns.values();
  const before = lawn.econ.brains;
  let delayed;
  const send = lawn.send;
  lawn.send = msg => msg.k === M.EXECUTED ? (delayed = msg) : send(msg);
  failNextPlantScan(game);
  await lawn.referee.receive('zombie', { k: M.CMD, seq: 2, op: 'detonateSun', id });
  assert.equal(delayed.reason, 'unsupported');
  advance(8);
  assert.equal(lawn.econ.brains, before + 8 * 9 + 150);
  send(delayed);
  assert.equal(lawn.econ.brains, before + 8 * 9 + 200);
  send(delayed);
  advance(1);
  assert.equal(lawn.econ.brains, before + 9 * 9 + 200);
  assert.equal(packets.filter(m => m.k === M.ITEM && m.phase === 'land' && m.id === id).length, 1);
  assert.equal(lawn.decaySuns.size, 0);
});

test('an ambiguous failure after damage never restores a sun or grants a landing reward', async t => {
  const { lawn, game, cast, click, advance } = match(t);
  lawn.econ.t = 30;
  lawn.econ.energy = 2;
  await cast();
  advance(1);
  const [{ id, lane, col }] = lawn.decaySuns.values();
  const target = game.add('plant', 'wallnut', lane, col, 1800);
  lawn.items.detonateSun = () => {
    target.damage(700);
    throw new Error('native action interrupted');
  };
  assert.equal((await click(id)).reason, 'unsupported');
  assert.equal((await click(id)).reason, 'sun-gone');
  assert.equal(target.getHealth().current, 1100);
  const before = lawn.econ.brains;
  advance(8);
  assert.equal(lawn.econ.brains, before + 8 * 9 + 150);
});

for (const hook of ['onVisual', 'sendSnapshot']) {
  test(`decay damage stays committed if ${hook} fails after the hit`, async t => {
    const { lawn, game, cast, click, advance } = match(t);
    lawn.econ.t = 30;
    lawn.econ.energy = 2;
    await cast();
    advance(1);
    const [{ id, lane, col }] = lawn.decaySuns.values();
    const target = game.add('plant', 'wallnut', lane, col, 1800);
    const original = lawn[hook];
    lawn[hook] = () => { throw new Error('presentation unavailable'); };
    const ack = await click(id);
    lawn[hook] = original;
    assert.equal(ack.ok, true);
    assert.equal((await click(id, { seq: ack.seq })).ok, true);
    assert.equal((await click(id)).reason, 'sun-gone');
    assert.equal(target.getHealth().current, 1100);
    const before = lawn.econ.brains;
    advance(8);
    assert.equal(lawn.econ.brains, before + 8 * 9 + 150);
  });
}

test('overlapping casts and clicks in empty cells remain independent, including a pending click at match end', async t => {
  const { lawn, cast, click, advance } = match(t);
  lawn.econ.t = 30;
  lawn.econ.energy = 4;
  await cast();
  advance(3);
  lawn.econ.readyAt.clear();
  await cast();
  advance(1);
  const drops = [...lawn.decaySuns.values()];
  assert.equal(drops.length, 8);
  assert.ok((await click(drops[0].id)).ok);
  const before = lawn.econ.brains;
  // At ages 8 and 5 the first cast has landed even at maximum height,
  // and every sun of the second cast is still in flight.
  advance(4);
  assert.equal(lawn.econ.brains, before + 36 + 150);
  assert.equal(lawn.decaySuns.size, 4);
  const deliver = lawn.referee.deliver;
  lawn.referee.deliver = (side, msg) => { if (msg.k !== M.EXECUTE) return deliver(side, msg); };
  lawn.referee.receive('zombie', { k: M.CMD, op: 'detonateSun', id: drops[4].id, seq: 12 });
  lawn.referee.finish('plant', 'timer');
  assert.equal(lawn.referee.terminal.stats.itemsUsed, 2);
  assert.equal(lawn.referee.suns.drops.size, 0);
  assert.equal(lawn.econ.energy, 0);
});

test('native layer damage bypasses GE front-plant redirection while preserving native damage processing', t => {
  const original = globalThis.System;
  t.after(() => { globalThis.System = original; });
  const calls = [];
  const plants = ['a', 'b'].map(uuid => ({ uuid, plantInLnC: { lIndex: 0, cIndex: 3 },
    dealDamage() { assert.fail('stack redirection'); },
    dealNormalDamage(n, kind) { calls.push([this.uuid, n, kind]); },
  }));
  globalThis.System = { get: () => ({ PlantPool: { cm: {}, pool: () => plants } }) };
  const engine = createEngine({});
  for (const id of ['a', 'b']) assert.ok(engine.damagePlantLayer(id, 0, 3, 700));
  engine.damagePlantLayer('a', 0, 2, 700);
  assert.deepEqual(calls, [['a', 700, 3], ['b', 700, 3]]);
});

test('reconnect restores destinations and remaining time, malformed suns and plant-side controls are ignored', async t => {
  const ctx = fakeGame().ctx, sent = [];
  const replica = new Replica({ world, ctx, send: packet => sent.push(packet) });
  replica.begin();
  t.after(() => replica.stop());
  const id = 'sun:2:1';
  const frames = [[id, 3, 0, 1.5], [id, 1, 4, 6], ['no-id', 2, 3, 2], [id, 1, 1, 10], [id, 1, 1, NaN]];
  replica.onMessage({ k: M.SNAP, ents: [], baseline: true, frame: 4, at: 35, sceneItems: { decaySun: frames } });
  assert.deepEqual([...replica.decaySuns.values()], [{ id, lane: 3, col: 0, end: 36.5 }]);
  assert.equal(readDecaySuns(frames, NaN).size, 0);
  const controller = Object.assign(Object.create(MatchController.prototype), { replica, engine: {},
    state: { phase: 'running', side: 'plant' } });
  await controller.detonateSun(id);
  controller.state.side = 'zombie';
  await controller.detonateSun('unknown');
  assert.equal(sent.length, 0);
  const result = controller.detonateSun(id);
  assert.equal(sent[0].op, 'detonateSun');
  replica.onMessage({ k: M.ACK, seq: sent[0].seq, ok: true });
  assert.ok((await result).ok);
  assert.equal(replica.decaySuns.size, 0);
});
