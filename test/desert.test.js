import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { buildTables, DATA_FILES } from '../mod/src/data/tables.js';
import { createEngine } from '../mod/src/game/engine.js';
import { readTumbleweeds, rollX } from '../mod/src/game/desert.js';
import { Replica } from '../mod/src/game/replica.js';
import { M } from '../shared/protocol.js';
import { createBotLawn } from '../tools/bot-lawn.js';
import { fakeGame } from './fakeGame.js';
import { LocalMatch } from './localMatch.js';

const world = buildTables(Object.fromEntries(Object.entries(DATA_FILES).map(([key, path]) =>
  [key, fs.readFileSync(new URL('../mod/' + path, import.meta.url), 'utf8')]))).world('cowboy');

function match(t, game, engine, testMode = false) {
  const packets = [];
  const lawn = new LocalMatch({ world, ctx: game.ctx, engine, testMode, loadout: { zombies: [] },
    send: msg => packets.push(JSON.parse(JSON.stringify(msg))) });
  lawn.begin();
  t.after(() => lawn.stop());
  async function cast(seq = 1) {
    await lawn.onCommand({ op: 'useItem', id: 'desert_travel', seq });
    return packets.findLast(p => p.k === M.ACK).reason;
  }
  return { lawn, packets, cast };
}

// Exercise the real native adapter with a non-zero board origin and a
// projectile rectangle swept across the full frame, including close range.
async function native(t, testMode = true) {
  const game = fakeGame();
  const lanes = Array.from({ length: 5 }, (_, lane) => ({
    zombiePool: () => game.find('zombie').filter(e => e.lane === lane).map(e => ({
      uuid: e.id, isAlive: () => e.alive, bodyRec: e.bodyRec,
      get worldPositionX() { return 120 + e.x; },
      set worldPositionX(value) { e.x = value - 120; },
      judgeInLnC() { e.col = Math.round(e.x / 80); },
    })),
  }));
  const square = { getLane: lane => lanes[lane], SquareWidth: 80, getSquareWorldPosition: () => ({ x: 120 }) };
  const cc = { director: {}, js: { getClassByName: name => name === 'Square' ? square : null } };
  class Shot {
    constructor(lane, from, to, overrides) {
      Object.assign(this, { lIndex: lane, inLane: lanes[lane], detectEnemyOn: true, enemyType: 0, damage: 25,
        linearVelocity: { x: to - from, y: 0 },
        bodyRec: () => ({ prjX: () => ({ x: 120 + 80 * Math.min(from, to), y: 120 + 80 * Math.max(from, to) }) }),
      }, overrides);
    }
    detectEnemy() { this.original = true; }
    fade() { this.dead = true; }
    playParticle() { this.particle = true; }
  }
  const system = globalThis.System;
  globalThis.System = { get: name => name.endsWith('/commonShot.ts') ? { commonShot: Shot } : undefined };
  t.after(() => { globalThis.System = system; });
  const engine = createEngine({ unsafe: { engine: { getCc: () => cc } } });
  await engine.init();
  const fire = (...args) => {
    const shot = new Shot(...args);
    shot.detectEnemy(.016);
    return shot;
  };
  return { ...match(t, game, engine, testMode), game, Shot, fire };
}

test('desert travel unlocks at 15s, costs 2, rolls to column 2 in four lawn seconds and has a 20s cooldown', async t => {
  const { lawn, cast, packets, game } = await native(t, false);
  assert.equal(await cast(1), 'locked');
  for (let n = 0; n < 15; n++) game.tick(1);
  assert.equal(await cast(2), 'energy');
  assert.equal(lawn.items.desert, undefined);
  for (let n = 0; n < 15; n++) game.tick(1);
  const add = (lane, x) => game.ents.get(game.add('zombie', 'cowboy', lane, x).id);
  const first = add(0, 8), mid = add(1, 4.125), last = add(4, 1), outside = add(3, 0);
  assert.equal(await cast(3), null);
  assert.equal(await cast(3), null);
  assert.equal(lawn.econ.energy, 0);
  assert.equal(lawn.econ.cooldownLeft('desert_travel'), 20);
  assert.equal(lawn.econ.stats.itemsUsed, 1);
  const desert = lawn.items.desert;
  assert.deepEqual(desert.balls.map(b => [b.lane, b.x, b.hp]), [0, 1, 2, 3, 4].map(i => [i, 8, 700]));
  assert.equal(first.x, 7.5 * 80);
  game.tick(.25);
  assert.equal(first.x, 7.5 * 80);
  const before = desert.snapshot();
  lawn.pause.setDisconnected(true);
  game.tick(12);
  assert.deepEqual(desert.snapshot(), before);
  lawn.pause.setDisconnected(false);
  game.tick(3.75);
  assert.ok(desert.balls.every(b => b.x === 1));
  assert.equal(mid.x, 3.625 * 80);
  assert.equal(last.x, .5 * 80);
  assert.equal(outside.x, 0);
  assert.ok(packets.some(p => p.k === M.MOVED && p.ents.length === 2));
  const late = add(0, 2.5);
  game.tick(1);
  late.x = 0;
  game.tick(1);
  assert.equal(late.x, -40);
  first.x = 80;
  game.tick(.1);
  assert.equal(first.x, 80);
  first.lifetime.abort();
  first.lifetime = new AbortController();
  game.tick(.1);
  assert.equal(first.x, 40);
  assert.equal(rollX(120), 1);
});

test('single-frame and fine-grained sweeps push every contact once, including stacked shields', async t => {
  const { game, lawn, cast, fire } = await native(t);
  const zombies = [];
  for (let lane = 0; lane < 5; lane++) {
    for (const x of [1.75, 2.5, 3.2, 4, 4.1, 5, 6.4, 7.5, 8]) {
      const h = game.add('zombie', 'cowboy', lane, x);
      zombies.push({ h, x });
    }
  }
  await cast();
  game.tick(4);
  for (const { h, x } of zombies) assert.equal(h.snapshot().position.x, x * 80 - 40);
  await cast(2);
  for (let n = 0; n < 240; n++) game.tick(1 / 60);
  game.tick(.1);
  for (const { h, x } of zombies) assert.equal(h.snapshot().position.x, x * 80 - 80);
  assert.equal(lawn.items.desert.balls.filter(b => b.x === 1).length, 10);
  const late = game.add('zombie', 'cowboy', 3, 1.2);
  game.tick(.1);
  game.tick(.1);
  assert.equal(late.snapshot().position.x, 1.2 * 80 - 80);
  assert.ok(fire(3, 0, 3, { damage: 800 }).dead);
  assert.deepEqual(lawn.items.desert.balls.filter(b => b.lane === 3).map(b => b.hp), [0, 700]);
});

test('a fresh cast ignores movement that crossed its starting tile before the cast', async t => {
  const { game, cast } = await native(t);
  await cast();
  game.tick(4);
  const h = game.add('zombie', 'cowboy', 2, 9);
  game.tick(.1);
  game.ents.get(h.id).x = 7 * 80;
  await cast(2);
  assert.equal(h.snapshot().position.x, 7 * 80);
  game.tick(1);
  assert.equal(h.snapshot().position.x, 6.5 * 80);
});

test('only non-piercing flat plant shots hit, ordered by direction and native zombie hitbox', async t => {
  const { lawn, cast, game, Shot, fire } = await native(t);
  const original = Shot.prototype.detectEnemy;
  assert.equal(await cast(), null);
  game.tick(1);
  const first = lawn.items.desert.balls[0];
  for (const props of [{ maxPierceAmount: 2 }, { gravity: 1 }, { linearVelocity: { x: 2, y: 1 } },
    { bodyLinearVelocity: 1 }, { LocatedZombie: {} }, { enemyType: 1 }, { detectEnemyOn: false }]) {
    assert.ok(fire(0, 4, 8, props).original);
  }
  class Piercing extends Shot { detectEnemy(dt) { super.detectEnemy(dt); } }
  const piercing = new Piercing(0, 4, 8);
  piercing.detectEnemy(.016);
  assert.ok(piercing.original);
  assert.equal(first.hp, 700);
  const z = game.ents.get(game.add('zombie', 'cowboy', 0, 5).id);
  z.bodyRec = { judgeCrossRec: () => true, prjX: () => ({ x: 500, y: 550 }) };
  assert.ok(fire(0, 4, 8).original);
  assert.equal(first.hp, 700);
  const backwards = fire(0, 8, 4, { damageScale: 2, havePeaBuff: true });
  assert.ok(backwards.dead && backwards.particle && !backwards.original);
  assert.equal(first.hp, 625);
  assert.equal(lawn.items.desert.balls[1].hp, 700);
  game.tick(5);
  assert.ok(fire(0, 1.6, 4).original);
  assert.ok(fire(0, 0, 1, { damage: 625 }).dead);
  assert.ok(fire(0, 0, 1).original);
  for (let i = 1; i < 5; i++) assert.ok(fire(i, 0, 2, { damage: 1000 }).dead);
  game.tick(.5);
  assert.equal(lawn.items.snapshot().desertTravel, undefined);
  assert.equal(Shot.prototype.detectEnemy, original);
  assert.equal(await cast(2), null);
  lawn.stop();
  assert.equal(Shot.prototype.detectEnemy, original);
});

test('overlapping casts absorb one shot at a time and baseline recreates the current roll, hits and break', async t => {
  const { lawn, game, packets, cast, fire } = await native(t);
  await cast();
  game.tick(2);
  await cast(2);
  fire(2, 0, 9, { damage: 700 });
  fire(3, 9, 0, { damage: 100 });
  game.tick(.1);
  lawn.sendSnapshot(true);
  const replica = new Replica({ world, ctx: fakeGame().ctx, send() {} });
  replica.begin();
  t.after(() => replica.stop());
  replica.onMessage(packets.findLast(p => p.k === M.SNAP));
  const balls = replica.tumbleweeds;
  assert.equal(balls.length, 10);
  assert.equal(balls[2].hp, 0);
  assert.equal(balls[7].hp, 700);
  assert.equal(balls[8].hp, 600);
  assert.equal(balls[2].broken, balls[8].hit);
  assert.equal(rollX(replica.playTime - balls[0].start), rollX(2.1));
  game.tick(5);
  fire(0, 0, 2);
  assert.deepEqual(lawn.items.desert.balls.filter(b => !b.lane).map(b => b.hp), [675, 700]);
  assert.deepEqual(readTumbleweeds([null, [5, 1, 700], [0, -1, 200], [1, 0, 701], [2, 0, 0]], 3), []);
  replica.onSnapshot({ at: 9, ents: [], sceneItems: {} });
  assert.deepEqual(replica.tumbleweeds, []);
});

test('unsupported collision adapter refunds energy, bot lawn supports the skill and blocks peas', async t => {
  const game = fakeGame();
  const failed = match(t, game, {});
  failed.lawn.econ.t = 15;
  failed.lawn.econ.onPlantKilled(100);
  assert.equal(await failed.cast(), 'unsupported');
  assert.equal(failed.lawn.econ.energy, 2);
  const bot = createBotLawn(world);
  const { lawn, cast } = match(t, bot, bot.engine, true);
  await bot.ctx.spawns.spawn({ kind: 'plant', type: 'peashooter', at: { laneIndex: 1, columnIndex: 0 } });
  for (let i = 0; i < 35; i++) bot.step(.1); // A new bot plant needs four seconds to fire.
  const { entities: [z] } = await bot.ctx.spawns.spawn({ kind: 'zombie', type: 'cowboy', at: { laneIndex: 1, columnIndex: 8 } });
  assert.equal(await cast(), null);
  assert.equal(z.snapshot().position.x, 7.5);
  for (let i = 0; i < 30; i++) bot.step(.1);
  assert.ok(lawn.items.desert.balls[1].hp < 700);
});
