import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { NativeHud } from '../mod/src/game/nativeHud.js';
import { createEngine } from '../mod/src/game/engine.js';
import { PVP_FOG, watchFogTargets, lightenReplicaFog } from '../mod/src/game/nativeFog.js';
import { watchProjectiles, mirrorProjectiles } from '../mod/src/game/nativeProjectiles.js';
import { Replica } from '../mod/src/game/replica.js';
import { M } from '../shared/protocol.js';
import { fakeGame, flush } from './fakeGame.js';

function useModules(t, modules) {
  const previous = globalThis.System;
  globalThis.System = { get: path => modules[path.split('/').at(-1)] };
  t.after(() => { globalThis.System = previous; });
}

test('PvP hides the speed button on both sides and the native shortcut cannot toggle speed', t => {
  const speed = { gamingSpeed: 1.5 };
  useModules(t, { 'UI.ts': speed });
  const cc = { director: new EventEmitter(), Director: { EVENT_AFTER_UPDATE: 'frame' }, find() {} };
  for (const side of ['plant', 'zombie']) {
    const node = { active: true, isValid: true };
    const toggle = () => { speed.gamingSpeed = speed.gamingSpeed === 1 ? 1.5 : 1; };
    const ui = Object.assign(Object.create({ speedUp: toggle }), { s2xButton: { node } });
    const engine = { cc, findClass: () => ({ component: ui }) };
    const hud = new NativeHud({ engine, side });
    hud.attach();
    assert.equal(node.active, false);
    ui.speedUp();
    node.active = true;
    cc.director.emit('frame');
    assert.equal(node.active, false);
    assert.equal(speed.gamingSpeed, 1);
    hud.detach();
    assert.equal(ui.speedUp, toggle);
    assert.equal(cc.director.listenerCount('frame'), 0);
    ui.speedUp();
  }
});

test('dark fog filters ordinary lane and global searches without changing the combat pool', () => {
  const hidden = { inLnC: { lIndex: 2, cIndex: 7 } }, revealed = { lIndex: 3, cIndex: 7 };
  const zombies = [hidden, revealed];
  const fog = { FogName: PVP_FOG, lifeCD: Infinity };
  const square = { getFog: (l, c) => l === 2 && c === 7 ? fog : null };
  const pool = { pool: () => zombies, deleteZombie(z) { this.pool().splice(this.pool().indexOf(z), 1); } };
  class Lane { zombiePool() { return zombies.slice(); } }
  class Plant {}
  class Shooter extends Plant {
    detectEnemy() { return new Lane().zombiePool(); }
    getLobTarget() { return pool.pool()[0]; }
    detectEnemies() { throw new Error('interrupted'); }
    detectFoodEnemy() { return pool.pool(); }
  }
  const p = new Shooter(), original = p.detectEnemy;
  const restore = watchFogTargets(square, Plant, Lane, pool, [['Shooter.ts', { Shooter }]]);
  assert.deepEqual(p.detectEnemy(), [revealed]);
  assert.equal(p.getLobTarget(), revealed);
  assert.equal(p.detectFoodEnemy(), zombies);
  p.fooding = true;
  assert.equal(p.getLobTarget(), hidden);
  p.fooding = false;
  assert.throws(() => p.detectEnemies(), /interrupted/);
  assert.equal(pool.pool(), zombies);
  assert.equal(new Lane().zombiePool().length, 2);
  hidden.inLnC.cIndex = 6;
  assert.equal(p.getLobTarget(), hidden);
  hidden.inLnC.cIndex = 7;
  fog.lifeCD = 0;
  assert.equal(p.getLobTarget(), hidden);
  restore();
  assert.equal(p.detectEnemy, original);
});

test('only replica PvP fog is lightened and its lifetime is untouched', () => {
  class Fog { shouldAlpha() { return Math.min(1, this.lifeCD / 10); } }
  const tile = Object.assign(new Fog(), { FogName: PVP_FOG, lifeCD: Infinity });
  const other = Object.assign(new Fog(), { FogName: 'LevelFog', lifeCD: Infinity });
  const restore = lightenReplicaFog(Fog);
  assert.equal(tile.shouldAlpha(), .25);
  assert.equal(other.shouldAlpha(), 1);
  assert.equal(tile.lifeCD, Infinity);
  tile.lifeCD = 1;
  assert.equal(tile.shouldAlpha(), .1);
  restore();
  tile.lifeCD = 50;
  assert.equal(tile.shouldAlpha(), 1);
});

test('native plant snapshots, attack events and replay use the plant controller and suppress duplicate shots', async t => {
  const animation = { animationNames: ['Idle', 'Shoot'], lastAnimationState: { name: 'Idle', currentTime: 0, totalTime: 1 } };
  const db = Object.assign(new EventEmitter(), {
    armature: () => ({ animation }), timeScale: 1,
    addEventListener: EventEmitter.prototype.on, removeEventListener: EventEmitter.prototype.off,
  });
  let shots = 0;
  const plant = {
    uuid: 'e1', body: {}, db, node: { isValid: true }, animationListener() { shots++; }, specialPlantUpdate() { shots++; },
    anmControl: {
      db, bodyPartsDB: [db], timeScale: 1,
      fixTimeScale() { db.timeScale = this.timeScale; },
      playAnimation(name, playTimes, fade, speed) {
        animation.lastAnimationState = { name, playTimes, currentTime: 0, totalTime: 2 };
        this.timeScale = db.timeScale = speed;
      },
    },
  };
  useModules(t, { 'CharacterManager.ts': { PlantPool: { cm: {}, pool: () => [plant] } } });
  const engine = createEngine({});
  assert.equal(engine.plantAnimation('e1')[0], 'Idle');
  const actions = [];
  const off = engine.watchPlantAnimation('e1', a => actions.push(a));
  plant.anmControl.playAnimation('Shoot', 1, 0, .8);
  db.emit('start', { animationState: animation.lastAnimationState });
  assert.equal(actions[0][0], 'Shoot');
  assert.equal(actions[0][4], .8);
  off();
  assert.equal(db.listenerCount('start'), 0);
  const tracking = engine.trackReplicaPlant('e1');
  engine.syncPlantAnimation('e1', ['Shoot', 42, 1, .6, .8], .5);
  assert.equal(animation.lastAnimationState.currentTime, 1.2);
  assert.equal(db.timeScale, .4);
  tracking.speed(0);
  assert.equal(db.timeScale, 0);
  plant.specialPlantUpdate();
  plant.animationListener();
  assert.equal(shots, 0);
  tracking.close();
  plant.animationListener();
  assert.equal(shots, 1);
});

test('a projectile is interpolated as a display only, including its pop between snapshots and pool reuse', async t => {
  const displays = [], pops = [];
  class Display { playAnimation(name) { this.name = name; } }
  class Shot { playParticle() { this.popped = true; } }
  class Node {
    isValid = true;
    constructor(name) { this.name = name; }
    addComponent(type) {
      if (type === 'cc.UITransform') return {};
      assert.equal(type, Display);
      displays.push(this);
      return this.display = new Display();
    }
    setWorldPosition(x, y) { this.pos = [x, y]; }
    setScale(x, y) { this.scale = [x, y]; }
    destroy() { this.isValid = false; }
  }
  const layer = { isValid: true, addChild(node) { node.parent = this; } };
  const square = { SquareWidth: 70, SquareHeight: 80, getLane: i => i === 2 && { prjLayer: layer },
    getSquareWorldPosition: () => ({ x: 100, y: 200 }) };
  const shot = Object.assign(new Shot(), { enemyType: 0, lIndex: -2, realWorldPosition: { x: 170, y: 220 },
    node: { name: 'Pea0PRJ', parent: layer, activeInHierarchy: true, angle: 30, scale: { x: .42, y: .42 } } });
  const prefab = { name: 'Pea0PRJ', data: { getComponent: type => type === Display
    ? { dragonAsset: {}, dragonAtlasAsset: {}, armatureName: 'pea' } : { PopParticle: ['peaPop'] } } };
  const projectileRes = { res: { PrjFeatures: [{ RES: 'Pea0', CODENAME: 'pea' }] }, loadProjectile: async () => prefab };
  useModules(t, {
    'Projectiles.ts': { projectile: { pool: () => [shot, { ...shot, enemyType: 1 }] }, projectileRes },
    'commonShot.ts': { commonShot: Shot },
    'NodePools.ts': { instantiatePooly(name) { const node = new Node(name); pops.push(node); return node; } },
  });
  const original = Shot.prototype.playParticle;
  const watch = watchProjectiles(square, assert.fail);
  const mirror = mirrorProjectiles({ Node, dragonBones: { ArmatureDisplay: Display } }, square, assert.fail);
  const first = watch.snapshot();
  assert.deepEqual(first, [[1, 'pea', 2, 1, .25, 30, .42, .42, 'Idle']]);
  mirror.sync(first, 0);
  await flush();
  assert.equal(displays.length, 1);
  assert.deepEqual(displays[0].pos, [170, 220]);
  assert.deepEqual(displays[0].scale, [.42, .42]);
  shot.realWorldPosition.x = 240;
  shot.playParticle();
  shot.dead = true;
  const end = watch.snapshot();
  assert.equal(shot.popped, true);
  mirror.interpolate(end, .1, .05);
  assert.deepEqual(displays[0].pos, [205, 220]);
  mirror.sync(end, .1);
  await flush();
  assert.equal(displays[0].isValid, false);
  assert.deepEqual(pops[0].pos, [240, 220]);
  assert.deepEqual(watch.snapshot(), []);
  shot.dead = false;
  assert.equal(watch.snapshot()[0][0], 2);
  mirror.sync(watch.snapshot(), .2);
  mirror.close();
  await flush();
  assert.equal(displays.length, 1, 'late load after cleanup cannot recreate an old projectile');
  watch.close();
  assert.equal(Shot.prototype.playParticle, original);
});

test('a complete plant scan replaces a pending old layer while preserving other plants on the tile', async t => {
  const game = fakeGame();
  const replica = new Replica({ ctx: game.ctx, send() {} });
  t.after(() => replica.stop());
  replica.begin();
  const plant = (id, type) => [id, 'plant', type, 2, 3, 0, 100];
  const pumpkin = plant('p:1', 'pumpkin'), old = plant('p:2', 'sunflower'), fresh = plant('p:3', 'peashooter');
  replica.onSnapshot({ ents: [pumpkin, old] });
  replica.onSnapshot({ ents: [pumpkin, fresh] });
  await flush();
  assert.deepEqual(game.find('plant').map(p => p.codename), ['pumpkin', 'peashooter']);
  replica.onSnapshot({ ents: [], scannedPlants: false, baseline: true });
  assert.equal(game.find('plant').length, 2);
  replica.onSnapshot({ ents: [pumpkin, plant('p:4', 'wallnut')] });
  assert.equal(game.find('plant', 'peashooter').length, 0, 'no one-second grace for a dead layer');
  await flush();
  replica.onMessage({ k: M.REMOVED, id: 'p:3' });
  replica.onMessage({ k: M.SPAWNED, e: fresh });
  await flush();
  assert.deepEqual(game.find('plant').map(p => p.codename), ['pumpkin', 'wallnut']);
});
