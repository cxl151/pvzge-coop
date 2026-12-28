import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createEngine } from '../mod/src/game/engine.js';
import { watchBossFriendlyFire } from '../mod/src/game/nativeBoss.js';
import { NativeLawn } from '../mod/src/game/nativeLawn.js';
import { fakeGame } from './fakeGame.js';

// GE's lane queries return copies, but its board queries return the live arrays.
function scene() {
  const ally = { hp: 100 }, enemy = { hp: 100, hypnotized: true };
  const normal = [ally], charmed = [enemy];
  const ZombiePool = {
    pool() { return normal; },
    hypnoPool() { return charmed; },
    registerZombie(z) { this.pool().push(z); },
    deleteZombie(z) { this.pool().splice(this.pool().indexOf(z), 1); },
  };
  class Lane {
    zombiePool() { return normal.slice(); }
    hypnoZombiePool() { return charmed.slice(); }
  }
  const lane = new Lane();
  const targets = () => lane.zombiePool().concat(lane.hypnoZombiePool());
  class Plant {
    kill() { this.dead = true; this.onDeath?.(); }
    dealDamage(damage) { this.hp -= damage; }
  }
  const plant = new Plant();
  plant.hp = 200;
  class ZombossMechZombie {
    get basicWhiteList() { return ['boss']; }
    killInRange() {
      plant.kill();
      for (const z of targets()) z.dead = true;
    }
    defaultExplodeAction() { for (const z of ZombiePool.pool()) z.ash = true; }
  }
  class BeachZombossMechZombie extends ZombossMechZombie {
    _pullLeft() { for (const z of targets()) z.x = -1; }
    _pullRight() { for (const z of targets()) z.x = 1; }
  }
  class BeachZombossShark {
    animationListener() { for (const z of targets()) z.eaten = true; }
  }
  class KongfuBossChiZombie extends ZombossMechZombie {
    rayUpdate() {
      plant.dealDamage(10);
      for (const z of targets()) z.hp -= 10;
    }
    roarAnimation(callback) {
      callback?.();
      for (const z of ZombiePool.pool().concat(ZombiePool.hypnoPool())) z.stun = true;
    }
  }
  class GroundFiresManager {
    registerJalapenoFire(fire) { return fire; }
  }
  const classes = { ZombossMechZombie, BeachZombossMechZombie, BeachZombossShark, KongfuBossChiZombie,
    GroundFiresManager, Plant, Lane, ZombiePool };
  return { classes, find: name => classes[name], ally, enemy, normal, lane, plant, targets };
}

test('boss landing and death spare allies, preserve plant reactions and restore the native pools', async t => {
  const { classes, find, ally, enemy, normal, lane, plant } = scene();
  const { ZombossMechZombie, ZombiePool } = classes;
  class WorldBoss extends ZombossMechZombie {
    jump() { return Promise.resolve().then(() => this.killInRange()); }
  }
  const off = watchBossFriendlyFire(find);
  t.after(off);
  const boss = new WorldBoss();
  plant.onDeath = () => { for (const z of lane.zombiePool()) z.hp -= 5; };
  const landing = boss.jump();
  assert.deepEqual(lane.zombiePool(), [ally]);
  await landing;
  boss.defaultExplodeAction();
  assert.deepEqual(ally, { hp: 95 });
  assert.equal(enemy.dead, true);
  assert.equal(plant.dead, true);
  assert.equal(ZombiePool.pool(), normal);
  off();
  boss.killInRange();
  boss.defaultExplodeAction();
  assert.ok(ally.dead && ally.ash);
});

test('beach pulls, delayed sharks and kung fu ray and roar ignore the attacking side', t => {
  const { classes, find, ally, enemy, plant } = scene();
  t.after(watchBossFriendlyFire(find));
  const beach = new classes.BeachZombossMechZombie();
  beach._pullLeft();
  assert.equal(enemy.x, -1);
  beach._pullRight();
  assert.equal(enemy.x, 1);
  const shark = new classes.BeachZombossShark();
  shark.whiteList = beach.basicWhiteList;
  shark.animationListener();
  assert.ok(enemy.eaten);
  const chi = new classes.KongfuBossChiZombie();
  chi.rayUpdate();
  chi.roarAnimation();
  assert.equal(plant.hp, 190);
  assert.equal(enemy.hp, 90);
  assert.equal(enemy.stun, true);
  assert.deepEqual(ally, { hp: 100 });
  chi.hypnotized = true;
  chi.rayUpdate();
  assert.equal(ally.hp, 90);
  assert.equal(enemy.hp, 90);
});

test('boss targeting restores nested scopes after errors and preserves native registration', t => {
  const { classes, find, normal, ally, enemy, targets } = scene();
  t.after(watchBossFriendlyFire(find));
  const pool = classes.ZombiePool, chi = new classes.KongfuBossChiZombie();
  const added = {};
  chi.roarAnimation(() => {
    pool.registerZombie(added);
    chi.rayUpdate();
    assert.deepEqual(pool.pool(), []);
  });
  assert.deepEqual(normal, [ally, added]);
  assert.equal(added.stun, undefined);
  assert.throws(() => chi.roarAnimation(() => {
    pool.deleteZombie(added);
    throw Error('interrupted');
  }), /interrupted/);
  assert.equal(pool.pool(), normal);
  assert.deepEqual(targets(), [ally, enemy]);
});

test('delayed Dark and Dino fires retain the caster team, ordinary fire is unchanged', async t => {
  const { classes, find } = scene();
  const proto = classes.ZombossMechZombie.prototype;
  const getter = Object.getOwnPropertyDescriptor(proto, 'basicWhiteList');
  const off = watchBossFriendlyFire(find);
  t.after(off);
  const boss = new classes.ZombossMechZombie(), manager = new classes.GroundFiresManager();
  const ignite = (zombieWhiteList, hypnoIncluded = 2) =>
    manager.registerJalapenoFire({ zombieWhiteList, hypnoIncluded, plantsIncluded: true });
  const missile = { zombieWhiteList: boss.basicWhiteList };
  boss.hypnotized = true;
  await Promise.resolve();
  const fire = ignite(missile.zombieWhiteList);
  assert.equal(fire.hypnoIncluded, 1);
  assert.equal(fire.plantsIncluded, true);
  assert.equal(ignite(boss.basicWhiteList).hypnoIncluded, 0);
  assert.equal(ignite(['boss']).hypnoIncluded, 2);
  assert.equal(ignite([]).hypnoIncluded, 2);
  assert.equal(ignite([], 0).hypnoIncluded, 0);
  off();
  assert.deepEqual(Object.getOwnPropertyDescriptor(proto, 'basicWhiteList'), getter);
  assert.equal(ignite(missile.zombieWhiteList).hypnoIncluded, 2);
});

test('Eighties speaker waves and inherited Sky storms only toss zombies on the targeted side', t => {
  const { classes, find, targets, ally, enemy } = scene();
  // Use distinct enum values to catch hard-coded tests and truthiness checks.
  const CharacterType = { zombie: 7, plant: 8 };
  class speakerWave {
    detectEnemy(force) {
      for (const z of targets()) z.toss = force;
    }
  }
  class skyZombossStorm extends speakerWave {}
  Object.assign(classes, { CharacterType, speakerWave, skyZombossStorm });
  const original = speakerWave.prototype.detectEnemy;
  const off = watchBossFriendlyFire(find);
  t.after(off);
  for (const Shot of [speakerWave, skyZombossStorm]) {
    const shot = new Shot();
    shot.enemyType = CharacterType.plant;
    shot.detectEnemy(10);
    assert.equal(ally.toss, undefined);
    assert.equal(enemy.toss, 10);
    shot.enemyType = CharacterType.zombie;
    shot.detectEnemy(20);
    assert.equal(ally.toss, 20);
    assert.equal(enemy.toss, 10);
    delete ally.toss;
    delete enemy.toss;
  }
  assert.deepEqual(targets(), [ally, enemy]);
  off();
  assert.equal(speakerWave.prototype.detectEnemy, original);
});

function lostCity(t) {
  const { classes, find, targets, ally, enemy } = scene();
  class Shot { specialOnEnable() {} }
  class lostcityZombossSandbag extends Shot {
    specialOnGroundHit(trigger) { return trigger(); }
  }
  class trapThunderTile { scheduleOnce(callback) { return callback; } }
  class boulderPrj extends Shot { detectEnemy() { return targets(); } }
  const PrjFunctions = { async lobOneCabbageOnPos(shot) { shot.specialOnEnable(); return shot; } };
  class LostcityZombossMechZombie extends classes.ZombossMechZombie {
    async _dropSandBag(shot) {
      // GE awaits the launcher and doesn't return a projectile to its caller.
      await PrjFunctions.lobOneCabbageOnPos(shot);
    }
  }
  Object.assign(classes, { LostcityZombossMechZombie, lostcityZombossSandbag, trapThunderTile, boulderPrj, PrjFunctions });
  const off = watchBossFriendlyFire(find);
  t.after(off);
  const boss = new LostcityZombossMechZombie(), tile = new trapThunderTile();
  const manager = new classes.GroundFiresManager();
  const trigger = (rock = new boulderPrj()) => ({
    fire: manager.registerJalapenoFire({ hypnoIncluded: 2, zombieWhiteList: [] }),
    strike: tile.scheduleOnce(targets),
    rock: PrjFunctions.lobOneCabbageOnPos(rock),
  });
  return { ally, enemy, targets, boss, Sandbag: lostcityZombossSandbag, trigger, off };
}

test('boulder collisions relay each plant throw direction and leave unrelated throws alone', async t => {
  class Plant {
    constructor(uuid) { this.uuid = uuid; }
    isAlive() { return !this.dead; }
    normalThrowAway() { this.dead = true; }
    throwAway(left) { this.normalThrowAway(left); }
  }
  class boulderPrj {
    detectEnemy(plants) {
      for (const [plant, left] of plants) plant.throwAway(left);
    }
  }
  const cc = { director: {}, js: { getClassByName: name => ({ Plant, boulderPrj })[name] } };
  const engine = createEngine({ unsafe: { engine: { getCc: () => cc } } });
  await engine.init();
  const throws = [], detect = boulderPrj.prototype.detectEnemy;
  const off = engine.watchBossFriendlyFire();
  t.after(off);
  t.after(engine.watchPlantDefeats((id, effect, source, pos, before, direction) => throws.push([id, effect, direction])));
  const rock = new boulderPrj();
  rock.detectEnemy([[new Plant('left'), true], [new Plant('right'), false]]);
  assert.throws(() => rock.detectEnemy([[{ throwAway() { throw new Error('interrupted'); } }, true]]), /interrupted/);
  new Plant('unrelated').throwAway(false);
  assert.deepEqual(throws, [['left', 'throwAway', -1], ['right', 'throwAway', 1]]);
  off();
  assert.equal(boulderPrj.prototype.detectEnemy, detect);
});

test('only Lost City sandbag traps spare allies, including delayed lightning and pooled boulders', async t => {
  const { ally, enemy, targets, Sandbag, trigger } = lostCity(t);
  const hit = new Sandbag().specialOnGroundHit(trigger);
  assert.deepEqual(targets(), [ally, enemy]);
  assert.deepEqual(hit.strike(), [enemy]);
  assert.equal(hit.fire.hypnoIncluded, 1);
  const rock = await hit.rock;
  assert.deepEqual(rock.detectEnemy(), [enemy]);
  const neutral = trigger(rock);
  assert.deepEqual(neutral.strike(), [ally, enemy]);
  assert.equal(neutral.fire.hypnoIncluded, 2);
  assert.deepEqual((await neutral.rock).detectEnemy(), [ally, enemy]);
});

test('Lost City sandbags keep the caster team across overlapping drops and clear it on reuse', async t => {
  const { ally, enemy, boss, Sandbag, trigger, off } = lostCity(t);
  const first = new Sandbag(), second = new Sandbag();
  boss.hypnotized = true;
  const pending = boss._dropSandBag(first);
  boss.hypnotized = false;
  await Promise.all([pending, boss._dropSandBag(second)]);
  const regular = second.specialOnGroundHit(trigger);
  const charmed = first.specialOnGroundHit(trigger);
  first.specialOnEnable();
  const reused = first.specialOnGroundHit(trigger);
  assert.equal(charmed.fire.hypnoIncluded, 0);
  assert.deepEqual(charmed.strike(), [ally]);
  assert.deepEqual((await charmed.rock).detectEnemy(), [ally]);
  for (const hit of [regular, reused]) {
    assert.equal(hit.fire.hypnoIncluded, 1);
    assert.deepEqual(hit.strike(), [enemy]);
    assert.deepEqual((await hit.rock).detectEnemy(), [enemy]);
  }
  off();
  assert.equal(Object.hasOwn(Sandbag.prototype, 'specialOnEnable'), false);
});

test('authoritative lawn installs boss rules with fog and restores both on exit', async t => {
  const { classes, find, ally } = scene();
  const { ctx } = fakeGame();
  classes.Square = { getFog() {} };
  const cc = { director: {}, js: { getClassByName: find } };
  const engine = createEngine({ unsafe: { engine: { getCc: () => cc } } });
  await engine.init();
  const original = [classes.Lane.prototype.zombiePool, classes.ZombiePool.pool];
  const previous = globalThis.System;
  globalThis.System = { get: path => path.endsWith('/CharacterManager.ts') ? { ZombiePool: classes.ZombiePool } : undefined };
  t.after(() => { globalThis.System = previous; });
  for (const id of ['dark', 'modern']) {
    const lawn = new NativeLawn({ ctx, send() {}, world: { id, items: [], rules: {} },
      engine: { watchBossFriendlyFire: engine.watchBossFriendlyFire, watchFogTargets: engine.watchFogTargets } });
    lawn.begin();
    try {
      new classes.ZombossMechZombie().killInRange();
      assert.equal(ally.dead, undefined);
    } finally { lawn.stop(); }
    assert.deepEqual([classes.Lane.prototype.zombiePool, classes.ZombiePool.pool], original);
  }
});
