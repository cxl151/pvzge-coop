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
    LaneIndex: lane, floorY: 100, tombPool: () => [],
    zombiePool: () => game.find('zombie').filter(e => e.lane === lane).map(e => ({
      uuid: e.id, isAlive: () => e.alive, bodyRec: e.bodyRec, bodyRecReal: e.bodyRec, bodyRecForShooter: e.bodyRec,
      dealDamage(hit) { e.hp -= hit.damage; },
      get worldPositionX() { return 120 + e.x; },
      set worldPositionX(value) { e.x = value - 120; },
      judgeInLnC() { e.col = Math.round(e.x / 80); },
    })),
  }));
  const square = { getLane: lane => lanes[lane], SquareWidth: 80, SquareHeight: 100, getSquareWorldPosition: () => ({ x: 120, y: 100 }) };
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
  class Thorn extends Shot {
    detectEnemy() {
      this.calls = (this.calls || 0) + 1;
      for (const z of this.inLane.zombiePool()) {
        if (!z.bodyRec.judgeCrossRec(this.bodyRec())) continue;
        z.dealDamage(this);
        if (++this.dealtTargetAmount >= this.maxPierceAmount) { this.fade(); break; }
      }
    }
  }
  class Beam {
    constructor(lane, from, to, damage = 40) {
      this.lIndex = lane;
      this.inLane = lanes[lane];
      this.worldPositionX = 120 + from * 80;
      this.to = 120 + to * 80;
      this.damage = damage;
    }
    _shoot() {
      for (const unit of [...this.inLane.zombiePool(), ...this.inLane.tombPool()]) {
        const span = unit.bodyRecForShooter.prjX();
        if (span.y >= this.worldPositionX && span.x <= this.to) unit.dealDamage({ damage: this.damage });
      }
    }
    specialPlantUpdateForce() {
      for (const unit of this.inLane.zombiePool()) {
        const span = unit.bodyRecReal.prjX();
        if (span.y > this.foodHitOldx && span.x <= this.foodHitPoint.worldPosition.x) unit.dealDamage({ damage: 800 });
      }
      this.foodHitOldx = this.foodHitPoint.worldPosition.x;
    }
  }
  class Fume {
    constructor(lane) {
      this.inLane = lanes[lane];
      this.worldPositionX = 120;
      this.foodShooting = true;
    }
    specialPlantUpdate(dt) {
      for (const unit of this.inLane.zombiePool()) {
        if (unit.bodyRec.prjX().y > this.worldPositionX) unit.dealDamage({ damage: 100 * dt });
      }
    }
  }
  const Rectangle = { createRectangleCenter: ({ x }, w) => ({ prjX: () => ({ x: x - w / 2, y: x + w / 2 }) }) };
  const modules = { commonShot: { commonShot: Shot }, cactusThorn: { cactusThorn: Thorn },
    LaserBean: { LaserBeanPlant: Beam }, FumeShroom: { FumeShroomPlant: Fume }, CharacterManager: { Rectangle } };
  const system = globalThis.System;
  globalThis.System = { get: name => modules[name.split('/').at(-1).split('.')[0]] };
  t.after(() => { globalThis.System = system; });
  const engine = createEngine({ unsafe: { engine: { getCc: () => cc } } });
  await engine.init();
  const fire = (...args) => {
    const shot = new Shot(...args);
    shot.detectEnemy(.016);
    return shot;
  };
  function walker(lane, col) {
    const e = game.ents.get(game.add('zombie', 'cowboy', lane, col, 200).id);
    e.bodyRec = { judgeCrossRec: () => true, prjX: () => ({ x: 110 + e.x, y: 130 + e.x }) };
    return e;
  }
  return { ...match(t, game, engine, testMode), game, Shot, Thorn, Beam, Fume, lanes, walker, fire };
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
  assert.equal(first.x, 7 * 80);
  game.tick(.25);
  assert.equal(first.x, 7 * 80);
  const before = desert.snapshot();
  lawn.pause.setDisconnected(true);
  game.tick(12);
  assert.deepEqual(desert.snapshot(), before);
  lawn.pause.setDisconnected(false);
  game.tick(3.75);
  assert.ok(desert.balls.every(b => b.x === 1));
  assert.equal(mid.x, 3.125 * 80);
  assert.equal(last.x, 0);
  assert.equal(outside.x, 0);
  assert.ok(packets.some(p => p.k === M.MOVED && p.ents.length === 2));
  const late = add(0, 2.5);
  game.tick(1);
  late.x = 0;
  game.tick(1);
  assert.equal(late.x, -80);
  first.x = 80;
  game.tick(.1);
  assert.equal(first.x, 80);
  first.lifetime.abort();
  first.lifetime = new AbortController();
  game.tick(.1);
  assert.equal(first.x, 0);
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
  for (const { h, x } of zombies) assert.equal(h.snapshot().position.x, x * 80 - 80);
  await cast(2);
  for (let n = 0; n < 240; n++) game.tick(1 / 60);
  game.tick(.1);
  for (const { h, x } of zombies) assert.equal(h.snapshot().position.x, x * 80 - 160);
  assert.equal(lawn.items.desert.balls.filter(b => b.x === 1).length, 10);
  const late = game.add('zombie', 'cowboy', 3, 1.2);
  game.tick(.1);
  game.tick(.1);
  assert.equal(late.snapshot().position.x, 1.2 * 80 - 160);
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
  assert.equal(h.snapshot().position.x, 6 * 80);
});

test('flat and piercing shots hit in either direction while lobs and hostile shots bypass straw', async t => {
  const { lawn, cast, game, Shot, fire } = await native(t);
  const original = Shot.prototype.detectEnemy;
  assert.equal(await cast(), null);
  game.tick(1);
  const first = lawn.items.desert.balls[0];
  for (const props of [{ gravity: 1 }, { linearVelocity: { x: 2, y: 1 } },
    { bodyLinearVelocity: 1 }, { LocatedZombie: {} }, { enemyType: 1 }, { detectEnemyOn: false }]) {
    assert.ok(fire(0, 4, 8, props).original);
  }
  class Piercing extends Shot { detectEnemy(dt) { super.detectEnemy(dt); } }
  const piercing = new Piercing(0, 4, 8);
  piercing.detectEnemy(.016);
  assert.ok(piercing.dead && !piercing.original);
  assert.ok(fire(0, 4, 8, { maxPierceAmount: 2 }).dead);
  assert.equal(first.hp, 650);
  const z = game.ents.get(game.add('zombie', 'cowboy', 0, 5).id);
  z.bodyRec = { judgeCrossRec: () => true, prjX: () => ({ x: 500, y: 550 }) };
  assert.ok(fire(0, 4, 8).original);
  assert.equal(first.hp, 650);
  const backwards = fire(0, 8, 4, { damageScale: 2, havePeaBuff: true });
  assert.ok(backwards.dead && backwards.particle && !backwards.original);
  assert.equal(first.hp, 575);
  assert.equal(lawn.items.desert.balls[1].hp, 700);
  game.tick(5);
  assert.ok(fire(0, 1.6, 4).original);
  assert.ok(fire(0, 0, 1, { damage: 575, maxPierceAmount: Infinity }).dead);
  assert.ok(fire(0, 0, 1).original);
  for (let i = 1; i < 5; i++) assert.ok(fire(i, 0, 2, { damage: 1000 }).dead);
  game.tick(.5);
  assert.equal(lawn.items.snapshot().desertTravel, undefined);
  assert.equal(Shot.prototype.detectEnemy, original);
  assert.equal(await cast(2), null);
  lawn.stop();
  assert.equal(Shot.prototype.detectEnemy, original);
});

test('a custom thorn detector keeps earlier hits, consumes only available pierces and restores the lane', async t => {
  const { lawn, game, cast, Thorn, lanes, walker } = await native(t);
  const detect = Thorn.prototype.detectEnemy, pool = lanes[0].zombiePool;
  await cast();
  game.tick(2);
  const left = walker(0, 3), right = walker(0, 6);
  const ball = lawn.items.desert.balls[0];
  function shoot(from, to, limit) {
    const thorn = new Thorn(0, from, to, { maxPierceAmount: limit, dealtTargetAmount: 0 });
    thorn.detectEnemy(.016);
    assert.equal(thorn.calls, 1);
    assert.ok(thorn.dead);
    assert.equal(lanes[0].zombiePool, pool);
  }
  shoot(1, 8, 3);
  assert.deepEqual([left.hp, ball.hp, right.hp], [175, 675, 200]);
  shoot(8, 1, Infinity);
  assert.deepEqual([left.hp, ball.hp, right.hp], [175, 650, 175]);
  shoot(1, 8, 1);
  assert.deepEqual([left.hp, ball.hp, right.hp], [150, 650, 175]);
  lawn.stop();
  assert.equal(Thorn.prototype.detectEnemy, detect);
});

test('direct line attacks respect source, lane and reach, with no overflow on the breaking hit', async t => {
  const { lawn, game, cast, Beam, lanes, walker } = await native(t);
  const fire = Beam.prototype._shoot, pool = lanes[1].zombiePool;
  await cast();
  game.tick(2);
  const left = walker(1, 2), right = walker(1, 7), other = walker(2, 6);
  const ball = lawn.items.desert.balls[1];
  new Beam(1, 0, 3)._shoot();
  assert.deepEqual([left.hp, ball.hp, right.hp], [160, 700, 200]);
  new Beam(1, 0, 8)._shoot();
  assert.deepEqual([left.hp, ball.hp, right.hp, other.hp], [120, 660, 200, 200]);
  new Beam(1, 5, 8)._shoot();
  assert.deepEqual([left.hp, ball.hp, right.hp], [120, 660, 160]);
  assert.equal(lanes[1].zombiePool, pool);
  game.tick(2);
  new Beam(1, 0, 8, 800)._shoot();
  assert.equal(ball.hp, 0);
  assert.equal(ball.broken, 4);
  assert.equal(right.hp, 160);
  new Beam(1, 0, 8)._shoot();
  assert.equal(right.hp, 120);
  lawn.stop();
  assert.equal(Beam.prototype._shoot, fire);
});

test('a plant food laser stopped by the first of two stacked shields cannot resume beyond it', async t => {
  const { game, cast, Beam, lawn, walker } = await native(t);
  await cast();
  await cast(2);
  game.tick(4);
  const back = walker(2, 5);
  const beam = Object.assign(new Beam(2, 0, 8), {
    foodShooting: true, foodShotZombies: [], foodHitOldx: 120, foodHitPoint: { worldPosition: { x: 280 } },
  });
  beam.specialPlantUpdateForce();
  assert.deepEqual(lawn.items.desert.balls.filter(b => b.lane === 2).map(b => b.hp), [0, 700]);
  beam.foodHitPoint.worldPosition.x = 760;
  beam.specialPlantUpdateForce();
  assert.equal(back.hp, 200);
  assert.equal(lawn.items.desert.balls[7].hp, 700);
});

test('continuous fume damage resumes on the next tick after the blocking shield breaks', async t => {
  const { lawn, cast, Fume, walker, game, fire } = await native(t);
  await cast();
  game.tick(4);
  const back = walker(1, 5);
  const fume = new Fume(1);
  fire(1, 0, 2, { damage: 670 });
  fume.specialPlantUpdate(.2);
  assert.equal(lawn.items.desert.balls[1].hp, 10);
  fume.specialPlantUpdate(.2);
  assert.equal(lawn.items.desert.balls[1].hp, 0);
  assert.equal(back.hp, 200);
  fume.specialPlantUpdate(.2);
  assert.equal(back.hp, 180);
});

test('a sweeping laser stays blocked after the last burst expires, then the adapter detaches', async t => {
  const { game, cast, Beam, lawn, walker, fire } = await native(t);
  const update = Beam.prototype.specialPlantUpdateForce;
  await cast();
  game.tick(4);
  for (const lane of [0, 1, 3, 4]) fire(lane, 0, 2, { damage: 700 });
  const back = walker(2, 6);
  const beam = Object.assign(new Beam(2, 0, 8), {
    fooding: true, foodShooting: true, foodShotZombies: [], foodHitOldx: 120, foodHitPoint: { worldPosition: { x: 280 } },
  });
  beam.specialPlantUpdateForce();
  game.tick(.6);
  assert.equal(lawn.items.desert.balls.length, 0);
  beam.foodHitPoint.worldPosition.x = 760;
  beam.specialPlantUpdateForce();
  assert.equal(back.hp, 200);
  beam.fooding = false;
  game.tick(.1);
  assert.equal(Beam.prototype.specialPlantUpdateForce, update);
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
  assert.equal(z.snapshot().position.x, 7);
  for (let i = 0; i < 30; i++) bot.step(.1);
  assert.ok(lawn.items.desert.balls[1].hp < 700);
});
