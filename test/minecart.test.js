import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { buildTables, DATA_FILES } from '../mod/src/data/tables.js';
import { cartX, readMinecarts } from '../mod/src/game/minecart.js';
import { boardMinecart, spawnMinecart } from '../mod/src/game/nativeMinecart.js';
import { Replica } from '../mod/src/game/replica.js';
import { CartCues } from '../mod/src/ui/minecartOverlay.js';
import { Hud } from '../mod/src/ui/hud.js';
import { M } from '../shared/protocol.js';
import { createBotLawn } from '../tools/bot-lawn.js';
import { fakeGame } from './fakeGame.js';
import { LocalMatch } from './localMatch.js';

const world = buildTables(Object.fromEntries(Object.entries(DATA_FILES).map(([key, path]) =>
  [key, fs.readFileSync(new URL('../mod/' + path, import.meta.url), 'utf8')]))).world('cowboy');

function game(t, testMode = true) {
  const bot = createBotLawn(world);
  const packets = [];
  const lawn = new LocalMatch({ world, ctx: bot.ctx, engine: bot.engine, testMode, loadout: { zombies: [] },
    send: msg => packets.push(JSON.parse(JSON.stringify(msg))) });
  lawn.begin();
  t.after(() => lawn.stop());
  let seq = 0;
  async function cast(lane = 2, id = 'minecart_heist') {
    await lawn.onCommand({ op: 'useItem', id, lane, seq: ++seq });
    return packets.findLast(p => p.k === M.ACK).reason;
  }
  async function add(type, columnIndex, laneIndex = 2) {
    const kind = ['wallnut', 'peashooter'].includes(type) ? 'plant' : 'zombie';
    const result = await bot.ctx.spawns.spawn({ kind, type, at: { laneIndex, columnIndex } });
    assert.ok(result.ok, type);
    return result.entities[0];
  }
  return { lawn, bot, add, cast, carts: lawn.items.minecart, packets,
    tick: deltaSeconds => lawn.tick({ deltaSeconds, paused: false }),
    body: () => bot.ctx.entities.list({ kind: 'zombie' }).find(h => h.codename === 'minecart') };
}

test('heist requires a lane, 30 seconds, two energy and a 20 second cooldown, refunds unavailable adapters', async t => {
  const { lawn, bot, cast } = game(t, false);
  lawn.econ.t = 29;
  lawn.econ.energy = 2;
  assert.equal(await cast(), 'locked');
  lawn.econ.t = 30;
  assert.equal(await cast(5), 'bad-lane');
  const spawn = bot.engine.spawnMinecart;
  bot.engine.spawnMinecart = null;
  assert.equal(await cast(), 'unsupported');
  assert.equal(lawn.econ.energy, 2);
  bot.engine.spawnMinecart = spawn;
  assert.equal(await cast(), null);
  assert.equal(lawn.econ.energy, 0);
  assert.equal(lawn.econ.cooldownLeft('minecart_heist'), 20);
  assert.equal(await cast(), 'cooldown');
});

test('a slow frame boards the first four walkers in travel order and hits only the nearest plant once', async t => {
  const { add, tick, cast, carts, body } = game(t);
  const back = await add('wallnut', 3), front = await add('wallnut', 4);
  const other = await add('wallnut', 7, 1);
  await add('cowboy_gargantuar', 8);
  await add('west_bull', 8);
  await add('west_bull_veteran', 7);
  await add('cowboy', 8, 3);
  const walkers = [];
  for (const col of [4, 5, 6, 7, 8]) walkers.push(await add('cowboy', col));
  assert.equal(await cast(), null);
  const [cart] = carts.carts;
  assert.equal(cart.hp, 1200);
  assert.equal(cart.speed, .78);
  assert.equal(cart.count, 1);
  walkers[4].damage(5000);
  assert.ok(walkers[4].isAlive());
  tick(5.2);
  assert.equal(cart.finish, 'impact');
  assert.equal(body(), undefined);
  assert.deepEqual([...carts.riders.keys()], walkers.slice(1).reverse().map(h => h.id));
  assert.equal(front.snapshot().health.totalCurrent, 400);
  assert.equal(other.snapshot().health.totalCurrent, 1200);
  assert.equal(back.snapshot().health.totalCurrent, 1200);
  tick(.32);
  assert.equal(carts.riders.size, 0);
  assert.equal(front.snapshot().health.totalCurrent, 400);
  assert.equal(walkers[4].snapshot().position.x, 4.55);
  assert.equal(walkers[0].snapshot().position.x, 4);
  tick(1);
  assert.equal(carts.carts.length, 0);
});

test('destruction immediately exposes riders but disables walking and biting for one second', async t => {
  const { add, tick, cast, carts, body, bot } = game(t);
  const rider = await add('cowboy', 8);
  await cast();
  tick(1.1);
  body().damage(1199);
  tick(.1);
  const [cart] = carts.carts;
  assert.equal(cart.hp, 1);
  body().damage(1);
  tick(.01);
  assert.equal(cart.finish, 'broken');
  const plant = await add('wallnut', 7);
  bot.step(.99);
  assert.equal(plant.snapshot().health.totalCurrent, 1200);
  assert.ok(carts.controls(rider.id));
  bot.step(.01);
  assert.ok(!carts.controls(rider.id));
  assert.equal(rider.snapshot().position.x, cart.x);
  bot.step(.4);
  assert.ok(plant.snapshot().health.totalCurrent < 1200);
});

test('timeout, left limit, overlapping shields and match exit keep passengers on the lawn', async t => {
  const { bot, cast, add, carts, tick, body, lawn } = game(t);
  const rider = await add('cowboy', 8);
  await cast();
  const [cart] = carts.carts;
  await cast(2, 'desert_travel');
  assert.equal(rider.snapshot().position.x, cart.x - .09);
  assert.equal(body().snapshot().position.x, cart.x);
  tick(5.99);
  assert.equal(cart.finish, undefined);
  tick(.01);
  assert.equal(cart.finish, 'stop');
  assert.equal(cart.x, cartX(.78, 6));
  tick(1.2);
  const spawn = bot.engine.spawnMinecart;
  bot.engine.spawnMinecart = lane => ({ ...spawn(lane), walkSpeed: .6 });
  await cast();
  tick(4.1);
  assert.equal(carts.carts[0].x, 1);
  assert.equal(carts.carts[0].finish, 'stop');
  assert.equal(rider.snapshot().position.x, 1);
  tick(.4);
  assert.equal(rider.snapshot().position.x, 0); // The parked shield can push a disembarked walker.
  const last = await add('cowboy', 8);
  await cast();
  assert.ok(carts.controls(last.id));
  lawn.stop();
  assert.equal(carts.riders.size, 0);
  assert.equal(body(), undefined);
  last.damage(5000);
  assert.ok(!last.isAlive());
});

test('real bot peas hit the empty cart, and the nearer tumbleweed intercepts the next shot once', async t => {
  const { add, bot, cast, carts, lawn } = game(t);
  await add('peashooter', 0, 1);
  await cast(1);
  const [cart] = carts.carts;
  for (let i = 0; i < 29; i++) bot.step(.1);
  await cast(1, 'desert_travel');
  const ball = lawn.items.desert.balls[1];
  for (let i = 0; i < 20; i++) bot.step(.1);
  assert.equal(cart.hp, 1175);
  assert.equal(ball.hp, 700);
  for (let i = 0; i < 12; i++) bot.step(.1);
  assert.equal(cart.hp, 1175);
  assert.equal(ball.hp, 675);
});

test('baseline restores only the visual cart and the ordinary rider stream, then clears the finished cart', async t => {
  const { cast, add, tick, body, lawn, packets } = game(t);
  await add('cowboy', 8);
  await cast();
  body().damage(300);
  tick(2.5);
  lawn.sendSnapshot(true);
  const snap = packets.findLast(p => p.k === M.SNAP);
  assert.equal(snap.ents.length, 1);
  const replica = new Replica({ world, ctx: fakeGame().ctx, send() {} });
  replica.begin();
  t.after(() => replica.stop());
  replica.onMessage(snap);
  const [cart] = replica.minecarts;
  assert.equal(cart.hp, 900);
  assert.equal(cart.count, 1);
  assert.equal(cart.x, cartX(cart.speed, replica.playTime - cart.start));
  assert.equal(cart.hit, snap.at);
  const [f] = snap.sceneItems.minecartHeist;
  assert.deepEqual(readMinecarts([null, { ...f, lane: 5 }, { ...f, hp: -1 }, { ...f, count: 5 },
    { ...f, speed: Infinity }, { ...f, finish: 'unknown' }, { ...f, x: 0 }], 4), []);
  body().damage(1000);
  tick(.2);
  lawn.sendSnapshot(true);
  replica.onMessage(packets.findLast(p => p.k === M.SNAP));
  assert.equal(replica.minecarts[0].finish, 'broken');
  tick(1.1);
  lawn.sendSnapshot(true);
  replica.onMessage(packets.findLast(p => p.k === M.SNAP));
  assert.deepEqual(replica.minecarts, []);
});

test('leaving during an asynchronous native spawn closes the late body without boarding anyone', async t => {
  const { bot, carts, lawn } = game(t);
  let resolve, closed = 0;
  bot.engine.spawnMinecart = () => new Promise(done => { resolve = done; });
  const pending = carts.cast(3);
  lawn.stop();
  resolve({ close() { closed++; } });
  assert.equal((await pending).reason, 'match-over');
  assert.equal(closed, 1);
  assert.equal(carts.carts.length, 0);
});

test('a hit in the spawn column is resolved exactly once even if its native callback throws', async t => {
  const { bot, add, cast, carts, tick, body } = game(t);
  await add('cowboy', 8);
  const plant = await add('wallnut', 8);
  let hits = 0;
  bot.engine.minecartHit = (_id, _lane, _col, damage) => {
    hits++;
    plant.damage(damage);
    throw new Error('native animation unavailable');
  };
  assert.equal(await cast(), null);
  assert.equal(carts.carts[0].finish, 'impact');
  assert.equal(body(), undefined);
  tick(.35);
  tick(1);
  assert.equal(carts.riders.size, 0);
  assert.equal(plant.snapshot().health.totalCurrent, 400);
  assert.equal(hits, 1);
});

test('native target, passenger invulnerability and pooled component methods restore on disable', async t => {
  const old = globalThis.System;
  t.after(() => { globalThis.System = old; });
  const opacity = { opacity: 210 };
  const listeners = new Set();
  class Zombie {
    uuid = 'test';
    height = 0;
    health = 200;
    bodyRecHiddenCD = .2;
    body = { db: { addEventListener: (_, fn) => listeners.add(fn), removeEventListener: (_, fn) => listeners.delete(fn) } };
    node = { isValid: true, getComponent: () => opacity };
    isAlive() { return !this.dead; }
    get bodyRecReal() { return null; }
    animationListener() { this.hit = true; }
    walkPixelPerSecond() { return 24; }
    characterUpdate() { this.animationListener(); }
    characterOnDisable() { this.disabled = true; }
    setBodyRec() { this.rec = this.bodyRecReal; }
    playDie() { this.dead = true; this.characterOnDisable(); }
    dealDamage(amount) { this.health -= amount; }
  }
  let z = new Zombie();
  const square = { SquareWidth: 80, SquareHeight: 100, getSquareWorldPosition: () => ({ x: 56 }),
    getLnC: () => ({ isInLawn: () => true, SpawnZombieByZombieType: () => [z] }) };
  globalThis.System = { get: () => ({ LnCSpawnZombieStyleEnum: { appear: 0 },
    Rectangle: { createRectangleCenter: (pos, w, h) => ({ pos, w, h }) } }) };
  const cc = { UIOpacity: class {} };
  const spawn = () => spawnMinecart(cc, square, 2, new AbortController().signal);
  const cart = await spawn();
  assert.equal(cart.walkSpeed, .3);
  cart.move(6);
  assert.equal(z.rec.pos.x, 536);
  assert.equal(opacity.opacity, 0);
  z.dealDamage({ damage: 305 });
  assert.equal(cart.health(), 895);
  z.dealDamage(900);
  assert.equal(cart.health(), 0);
  cart.close();
  assert.ok(z.disabled);
  assert.equal(opacity.opacity, 210);
  assert.equal(z.dealDamage, Zombie.prototype.dealDamage);

  for (const added of [{ opacity: 255 }, null]) {
    z = new Zombie();
    z.node.getComponent = type => { assert.equal(type, cc.UIOpacity); return null; };
    z.node.addComponent = name => { assert.equal(name, 'cc.UIOpacity'); return added; };
    const body = await spawn();
    if (added) {
      assert.equal(added.opacity, 0);
      body.close();
      assert.equal(added.opacity, 255);
    } else assert.equal(body, undefined);
    assert.ok(z.dead && z.disabled);
    assert.equal(z.dealDamage, Zombie.prototype.dealDamage);
  }

  const rider = new Zombie();
  listeners.add(rider.animationListener);
  const ride = boardMinecart(square, rider, 2);
  assert.equal(listeners.size, 0);
  rider.dealDamage(40);
  rider.characterUpdate();
  ride.move(4, .22);
  assert.equal(rider.worldPositionX, 376);
  assert.equal(rider.height, 22);
  assert.equal(rider.health, 200);
  ride.unload();
  rider.dealDamage(40);
  rider.characterUpdate();
  assert.ok(!rider.hit);
  assert.equal(rider.health, 160);
  rider.characterOnDisable();
  assert.equal(rider.height, 0);
  assert.equal(rider.bodyRecHiddenCD, .2);
  assert.ok(listeners.has(rider.animationListener));
  rider.characterUpdate();
  assert.ok(rider.hit);
  assert.equal(ride.alive(), false);
});

test('cue playback skips stale baselines and does not shake twice for the same impact', () => {
  const cues = new CartCues();
  const canvas = { animate: () => { count++; } };
  let count = 0;
  const frame = [{ id: 1, finish: 'impact', ended: 2 }];
  cues.sync(frame, 2, null, true, canvas);
  assert.equal(count, 0);
  cues.sync(frame, 2, null, false, canvas);
  cues.sync(frame, 2.1, null, false, canvas);
  cues.sync([{ ...frame[0], id: 2 }], 2.7, null, false, canvas);
  assert.equal(count, 1);
  cues.close();
});

test('a reused HUD releases cart audio and shake on exit and plays cart 1 again next match', () => {
  let shakes = 0, cancelled = 0, closed = 0;
  const canvas = { animate() { shakes++; return { cancel() { cancelled++; } }; } };
  const match = { state: { phase: 'running', world: 'cowboy', side: 'plant' } };
  const hud = Object.assign(Object.create(Hud.prototype), {
    match, engine: { canvas: () => canvas }, rects: () => null,
    overlay: { layers: { board: {}, hud: {}, hudCards: { querySelectorAll: () => [] }, itemMenu: {} } },
  });
  for (let round = 1; round <= 2; round++) {
    match.state.phase = 'running';
    const cart = { id: 1, start: 0 };
    match.lawn = { time: 0, items: { minecart: { carts: [cart] } } };
    hud.tickBoard();
    const cues = hud.cartCues;
    assert.ok(cues.seen.has('whistle1'));
    Object.assign(cart, { finish: 'impact', ended: 2 });
    match.lawn.time = 2;
    hud.tickBoard();
    // A reconnect can briefly clear the carts and then replay the same snapshot.
    match.lawn.items.minecart.carts = [];
    hud.tickBoard();
    match.lawn.items.minecart.carts = [cart];
    hud.tickBoard();
    assert.equal(shakes, round);
    assert.equal(hud.cartCues, cues);
    cues.audio = { async close() { closed++; } };
    match.lawn = null;
    match.state.phase = 'ended';
    if (round === 1) hud.update();
    else hud.tickBoard();
    assert.equal(hud.cartCues, null);
    hud.tickBoard();
    assert.equal(hud.cartCues, null);
    assert.equal(cues.seen.size, 0);
    assert.equal(closed, round);
    assert.equal(cancelled, round);
  }
});
