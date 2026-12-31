import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { buildTables, DATA_FILES } from '../mod/src/data/tables.js';
import { PARATROOPER, TRANSPORT, readSkyRaids } from '../mod/src/game/skyRaid.js';
import { spawnSkyTransport } from '../mod/src/game/nativeSkyRaid.js';
import { SceneItems } from '../mod/src/game/items.js';
import { M } from '../shared/protocol.js';
import { createBotLawn } from '../tools/bot-lawn.js';
import { fakeGame, flush } from './fakeGame.js';
import { LocalMatch } from './localMatch.js';

const world = buildTables(Object.fromEntries(Object.entries(DATA_FILES).map(([key, path]) =>
  [key, fs.readFileSync(new URL('../mod/' + path, import.meta.url), 'utf8')]))).world('sky');
const card = world.items.find(i => i.handler === 'skyRaid');

test('raid charges once, starts on the selected lane and drops exactly three pairs on lawn time', async t => {
  const game = fakeGame(), packets = [], calls = [];
  let plane;
  const engine = { spawnSkyTransport(lane) {
    plane = game.add('zombie', TRANSPORT, lane, 6, 2000);
    return {
      id: plane.id, health: () => plane.snapshot().health.totalCurrent,
      move(x) { calls.push(x); }, open() {},
      drop(col) { return game.add('zombie', PARATROOPER, lane, col).id; },
      close() { plane.eliminate(); },
    };
  } };
  const lawn = new LocalMatch({ world, ctx: game.ctx, engine, send: p => packets.push(p),
    loadout: { zombies: ['sky'], items: [card.id] } });
  lawn.begin();
  t.after(() => lawn.stop());
  async function cast(seq, lane = 3) {
    await lawn.onCommand({ id: card.id, seq, lane, col: null });
    assert.equal(packets.at(-1).k, M.ACK);
    return packets.at(-1).reason;
  }
  assert.equal(await cast(1, 5), 'bad-lane');
  assert.equal(await cast(2), 'locked');
  for (let i = 0; i < 15; i++) game.tick(1);
  assert.equal(await cast(3), 'energy');
  for (let i = 0; i < 15; i++) game.tick(1);
  assert.equal(await cast(4), null);
  assert.equal(await cast(4), null);
  assert.equal(await cast(5), 'cooldown');
  assert.equal(lawn.econ.energy, 0);
  assert.equal(lawn.econ.cooldownLeft(card.id), 30);
  assert.equal(lawn.econ.stats.itemsUsed, 1);
  assert.equal(game.find('zombie', TRANSPORT).length, 1);
  const positions = () => game.find('zombie', PARATROOPER).map(e => [e.lane, e.col]);
  game.tick(1.99);
  assert.equal(calls.at(-1), 6);
  lawn.onMessage({ k: M.PAUSE, paused: true });
  game.tick(5);
  lawn.onMessage({ k: M.PAUSE, paused: false });
  assert.deepEqual(positions(), []);
  game.tick(.01);
  assert.deepEqual(positions(), [[3, 5], [3, 6]]);
  game.tick(3);
  assert.deepEqual(positions().slice(2), [[3, 4], [3, 5]]);
  plane.damage(500);
  game.tick(3);
  assert.deepEqual(positions().slice(4), [[3, 3], [3, 4]]);
  await flush();
  const frame = lawn.items.snapshot().skyRaid;
  assert.equal(frame[0].hp, 1500);
  assert.equal(readSkyRaids(frame, 84)[0].start, 76);
  game.tick(2);
  assert.equal(plane.isAlive(), false);
  assert.equal(lawn.items.snapshot().skyRaid, undefined);
  assert.equal(positions().length, 6);
  assert.equal(packets.filter(p => p.k === M.SPAWNED && p.e[2] === PARATROOPER).length, 6);
});

test('bot transport takes damage, never eats and loses only unlaunched passengers when killed', async t => {
  const bot = createBotLawn(world);
  const lawn = new LocalMatch({ world, ...bot, testMode: true, loadout: { zombies: ['sky'] }, send() {} });
  lawn.begin();
  t.after(() => lawn.stop());
  await lawn.onCommand({ id: card.id, seq: 1, lane: 1 });
  const list = type => bot.ctx.entities.list({ kind: 'zombie' }).filter(z => z.codename === type);
  const [plane] = list(TRANSPORT);
  assert.equal(plane.snapshot().health.totalCurrent, 2000);
  bot.step(2);
  const passengers = list(PARATROOPER);
  assert.equal(passengers.length, 2);
  assert.equal(plane.snapshot().position.x, 6);
  plane.damage(2000);
  bot.step(.1);
  const frames = lawn.items.snapshot().skyRaid;
  assert.equal(frames[0].hp, 0);
  assert.equal(readSkyRaids(frames, 2.1)[0].hitAt, 2.1);
  for (let i = 0; i < 80; i++) bot.step(.1);
  assert.equal(lawn.items.snapshot().skyRaid, undefined);
  assert.equal(list(TRANSPORT).length, 0);
  assert.deepEqual(list(PARATROOPER).map(p => p.id), passengers.map(p => p.id));
});

test('failed launch refunds energy and cooldown, and a late transport is retired on cancellation', async t => {
  const game = fakeGame();
  const lawn = new LocalMatch({ world, ctx: game.ctx, engine: { spawnSkyTransport() {} },
    loadout: { zombies: ['sky'] }, send() {} });
  lawn.begin();
  t.after(() => lawn.stop());
  for (let i = 0; i < 30; i++) game.tick(1);
  await lawn.onCommand({ id: card.id, seq: 1, lane: 0 });
  assert.equal(lawn.econ.energy, 2);
  assert.equal(lawn.econ.cooldownLeft(card.id), 0);
  let resume, disposed = 0;
  const items = new SceneItems({ world, engine: { spawnSkyTransport: () => new Promise(r => { resume = r; }) } });
  const pending = items.use(card, 4);
  items.close();
  resume({ close: () => disposed++ });
  assert.equal((await pending).reason, 'match-over');
  assert.equal(disposed, 1);
  assert.equal(items.snapshot().skyRaid, undefined);
});

test('snapshot validation rejects off-board, out-of-time and malformed transport records', () => {
  const f = { lane: 0, age: 1, hp: 2000 };
  for (const values of [{ lane: -1 }, { lane: 5 }, { age: NaN }, { age: 10 }, { hp: Infinity },
    { hp: 0 }, { hp: 2001 }, { hitAt: .8 }, { hp: 0, hitAt: 3 }, { hp: 0, hitAt: 2, age: 4 }]) {
    assert.deepEqual(readSkyRaids([null, { ...f, ...values }], 20), []);
  }
  assert.equal(readSkyRaids([{ ...f, hp: 0, hitAt: 9.8, age: 10.2 }], 25).length, 1);
});

test('native transport is attackable, suppresses random launches and uses the GE chute without crushing a plant', async t => {
  const saved = globalThis.System, poses = [], leaps = [];
  globalThis.System = { get: key => key.endsWith('/LnC.ts')
    ? { LnCSpawnZombieStyleEnum: { appear: 1 }, SquareType: { sky: 7 } }
    : { Rectangle: { createRectangleCenter: (center, w, h) => ({ center, w, h }) } } };
  t.after(() => { globalThis.System = saved; });
  class Unit {
    node = { isValid: true };
    body = { playAnimation: name => poses.push(name) };
    isAlive() { return !this.dead; }
    playDie() { this.dead = true; }
    characterOnDisable() {}
    specialZombieUpdate() { throw new Error('native random spawn or falling'); }
  }
  class Plane extends Unit {
    uuid = 'plane';
    worldPositionY = 80;
    get height() { return this.height_depth; }
    get bodyRecReal() { return null; }
    get toughness() { return 1; }
    _spawn() { assert.fail('duplicate spawn'); }
  }
  class Passenger extends Unit {
    uuid = 'passenger';
    currentFlyZombie = false;
    inLnC = { getSquareType: () => 7 };
    leapTo(target, ...args) { leaps.push([target, ...args]); }
    onThrownByDropShip(ship) { this.source = ship; }
    specialZombieOnLandingForced() { this.landed = this.switching && this.parachuting; }
    set flying(value) { if (!value) this.specialZombieOnLandingForced(); }
  }
  const plane = new Plane(), imp = new Passenger();
  const square = { SquareWidth: 80, SquareHeight: 100, getSquareWorldPosition: (l, c) => ({ x: 12 + c * 80 }),
    getLnC: (l, c) => ({
      isInLawn: () => true, plantPoint: { worldPosition: { toVec2: () => [l, c] } },
      SpawnZombieByZombieType(type, style, _, pos, delay, flags) {
        assert.equal(style, 1);
        assert.equal(flags.HideDirtSound, true);
        return [type === TRANSPORT ? plane : imp];
      },
    }),
  };
  const { signal } = new AbortController();
  const ship = await spawnSkyTransport(square, 1, signal);
  ship.move(6);
  assert.equal(plane.worldPositionX, 492);
  assert.ok(plane.bodyRecReal.h > 100);
  assert.equal(plane.toughness, 2000);
  assert.equal(ship.health(), 2000);
  plane.specialZombieUpdate();
  await plane._spawn();
  ship.open();
  assert.deepEqual(poses, ['Jump']);
  assert.equal(await ship.drop(3, signal), imp.uuid);
  assert.deepEqual(leaps[0], [[1, 3], true, 1, 86, true, false, true]);
  assert.equal(imp.worldPositionX, 492);
  assert.equal(imp.source, plane);
  imp.specialZombieOnLandingForced();
  imp.specialZombieUpdate();
  assert.equal(imp.isWalking, true);
  assert.equal(imp.landed, undefined);
  imp.inLnC = { getSquareType: () => 1 };
  imp.specialZombieUpdate();
  assert.equal(imp.landed, true);
  assert.equal(imp.specialZombieUpdate, Unit.prototype.specialZombieUpdate);
  plane.characterOnDisable();
  ship.close();
  assert.equal(plane.dead, undefined);
  assert.equal(plane.bodyRecReal, null);
  assert.equal(plane.toughness, 1);
  assert.equal(plane._spawn, Plane.prototype._spawn);
});
