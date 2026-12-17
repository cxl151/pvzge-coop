import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createEngine } from '../mod/src/game/engine.js';
import { NativeLawn } from '../mod/src/game/nativeLawn.js';
import { Replica } from '../mod/src/game/replica.js';
import { watchBattleSounds, mirrorBattleSounds } from '../mod/src/game/nativeSounds.js';
import { M } from '../shared/protocol.js';
import { fakeGame, flush } from './fakeGame.js';

class AudioClip {
  constructor(id) { this._uuid = id; }
}
const shoot = new AudioClip('d552833f-d03f-4f93-8377-c7ff7fbfcba4');
const splat = new AudioClip('e15cfbe1-4414-46bb-9a36-b2b5081eb9dd');
const other = new AudioClip('34029622-992f-4bfe-977b-a5ded3710d2f');

function setup(t) {
  const previous = globalThis.System;
  t.after(() => { globalThis.System = previous; });
  const played = [], queued = new Map();
  const mixer = {
    play(clip, volume, speed) { queued.set(clip, [volume, speed]); },
    playArray(clips, volume, speed) { this.play(clips.at(-1), volume, speed); },
    playTauri(name, volume, cd, scale, music, merge, speed) { queued.set(name, [volume, speed]); },
    playArrayTauri(names, volume) { this.playTauri(names[0], volume, 0, 0, false, false, 1); },
    playOneShot(clip, volume, local = .4, mode, speed) { played.push([clip._uuid, volume, local, speed]); },
    playOneShotTauri(name, volume, local, speed) { played.push([name, volume, local, speed]); },
    lateUpdate() {
      for (const [clip, [volume, speed]] of queued) {
        if (typeof clip === 'string') this.playOneShotTauri(clip, volume, .7, speed);
        else this.playOneShot(clip, volume, .7, NaN, speed);
      }
      queued.clear();
    },
  };
  class Shot {
    constructor(enemyType) { this.enemyType = enemyType; }
    playPopSound() { mixer.playArray([other, splat], .6, 1); }
  }
  class Zombie { playHurtSound() { mixer.playArrayTauri(['Zombie_BucketHit'], .5); } }
  class Plant {
    animationListener() { mixer.playArray([shoot], .8, 1.2); }
    characterUpdate() { throw new Error('interrupted'); }
  }
  const plant = Object.assign(new Plant(), { uuid: 'e1' });
  const assets = new Map([[shoot._uuid, shoot], [splat._uuid, splat], [other._uuid, other]]);
  const cc = { director: {}, AudioClip, assetManager: { assets } };
  const modules = {
    'CharacterManager.ts': { PlantPool: { cm: {}, pool: () => [plant] } },
    'SoundRescourses.ts': { sounds: { sr: mixer } },
    'TauriAudioAPI.ts': { tauriListAudioClips: async () => ['Music_Intro', 'Zombie_BucketHit'] },
    'commonShot.ts': { commonShot: Shot }, 'Zombie.ts': { Zombie },
  };
  globalThis.System = { get: path => modules[path.split('/').at(-1)] };
  return { cc, plant, mixer, played, assets, Shot, Zombie };
}

test('native lawn sends the mixer-selected launch, pop and armor sounds once and restores pooled methods', async t => {
  const { cc, plant, mixer, played, Shot, Zombie } = setup(t);
  const game = fakeGame(), packets = [];
  const engine = createEngine({ unsafe: { engine: { getCc: () => cc } } });
  await engine.init();
  const original = [plant.animationListener, mixer.playOneShot, Shot.prototype.playPopSound, Zombie.prototype.playHurtSound];
  const lawn = new NativeLawn({ ctx: game.ctx, engine, world: { id: 'egypt', items: [], rules: {} },
    send: m => packets.push(m) });
  t.after(() => lawn.stop());
  lawn.begin();
  lawn.onMessage({ k: M.BEGIN });
  game.add('plant', 'peashooter', 2, 2);
  plant.animationListener();
  plant.animationListener(); // native mixer merges repeated shots
  new Shot(0).playPopSound();
  new Zombie().playHurtSound();
  mixer.lateUpdate();
  assert.equal(played.length, 3);
  lawn.sendSnapshot();
  const effects = packets.at(-1).sounds;
  assert.deepEqual(effects, [[1, shoot._uuid, .8, 1.2], [2, splat._uuid, .6, 1], [3, 'Zombie_BucketHit', .5, 1]]);
  lawn.sendSnapshot();
  assert.deepEqual(packets.at(-1).sounds, effects, 'a coalesced snapshot can recover the batch');
  lawn.sendSnapshot();
  assert.equal(packets.at(-1).sounds, undefined);
  game.kill('e1');
  await flush();
  assert.equal(Object.hasOwn(plant, 'animationListener'), false);
  lawn.stop();
  assert.deepEqual([plant.animationListener, mixer.playOneShot, Shot.prototype.playPopSound, Zombie.prototype.playHurtSound], original);
});

test('UI, enemy projectiles and rejected requests do not leak through the combat sound scope', t => {
  const { plant, mixer, Shot } = setup(t);
  const watch = watchBattleSounds(() => plant);
  const off = watch.watchPlant('e1');
  t.after(() => { off(); watch.close(); });
  assert.throws(() => plant.characterUpdate(), /interrupted/);
  mixer.play(shoot, 1, 1);
  new Shot(1).playPopSound();
  mixer.lateUpdate();
  assert.equal(watch.snapshot(), undefined);
  plant.animationListener();
  assert.equal(watch.snapshot(), undefined, 'request alone is not an audible event');
  mixer.lateUpdate();
  assert.equal(watch.snapshot(true), undefined);
  assert.equal(watch.snapshot(), undefined);
});

test('health correction stays silent and releases the hurt sound method when the zombie leaves the replica', async t => {
  const { cc, Zombie, mixer, played } = setup(t);
  const zombie = Object.assign(new Zombie(), {
    uuid: 'local', node: { isValid: true }, isAlive: () => false,
    dealDamage() { this.playHurtSound(); },
  });
  const square = { SquareWidth: 80, getLane: () => ({ zombiePool: () => [zombie] }) };
  cc.js = { getClassByName: name => name === 'Square' ? square : null };
  const engine = createEngine({ unsafe: { engine: { getCc: () => cc } } });
  await engine.init();
  const motion = engine.trackReplicaZombie('local', 1);
  motion.applyHealth(() => zombie.dealDamage());
  mixer.lateUpdate();
  assert.deepEqual(played, []);
  motion.close();
  zombie.dealDamage();
  mixer.lateUpdate();
  assert.deepEqual(played, [['Zombie_BucketHit', .5, .7, 1]]);
});

test('a failed sound snapshot does not interrupt board synchronization', t => {
  const game = fakeGame(), packets = [], logs = [];
  const engine = { watchBattleSounds: () => ({ snapshot() { throw new Error('unavailable'); }, close() {} }) };
  const lawn = new NativeLawn({ ctx: game.ctx, engine, world: { id: 'egypt', items: [], rules: {} },
    send: m => packets.push(m), log: line => logs.push(line) });
  t.after(() => lawn.stop());
  lawn.begin();
  assert.ok(logs.includes('sound snapshot: unavailable'));
  assert.equal(packets.at(-1).k, M.SNAP);
  assert.equal(packets.at(-1).sounds, undefined);
});

test('replica plays audio on the snapshot timeline, using local volume and no duplicate or reconnect burst', async t => {
  const { cc, played, mixer } = setup(t);
  const game = fakeGame();
  const engine = createEngine({ unsafe: { engine: { getCc: () => cc } } });
  await engine.init();
  const replica = new Replica({ ctx: game.ctx, engine, send() {} });
  replica.begin();
  t.after(() => replica.stop());
  const send = (frame, sounds, baseline = false) => replica.onMessage({ k: M.SNAP, frame, at: frame / 10, ents: [], sounds, baseline });
  const shot = [1, shoot._uuid, .8, 1.2], hit = [2, splat._uuid, .6, 1];
  send(1, []);
  await flush();
  send(2, [shot]);
  send(3, [shot, hit, [3, 'Zombie_BucketHit', .5, 1]]);
  assert.deepEqual(played, []);
  game.tick(.21);
  assert.deepEqual(played, [[shoot._uuid, .8, .4, 1.2]]);
  game.tick(.1);
  mixer.lateUpdate();
  assert.deepEqual(played.slice(1), [[splat._uuid, .6, .4, 1], ['Zombie_BucketHit', .5, .7, 1]]);
  replica.resume();
  send(10, [[4, shoot._uuid, 1, 1]], true);
  send(11, [[4, shoot._uuid, 1, 1]]);
  game.tick(.3);
  assert.equal(played.length, 3);
});

test('only local effects play, with a short loading grace period and bounded volume and pitch', async t => {
  const { cc, mixer, assets, played } = setup(t);
  const mirror = mirrorBattleSounds(cc);
  await flush();
  assets.delete(shoot._uuid);
  assets.set(other._uuid, {});
  mirror.sync([[1, shoot._uuid, 1, 1], [2, other._uuid, 1, 1], [3, 'Music_Intro', 1, 1],
    [4, 'Plant_NotInstalled', 1, 1], [999, '../shot.wav', 1, 1], [6, splat._uuid, 2, 1],
    [7, splat._uuid, 1, Infinity], null], 1);
  mixer.lateUpdate();
  assert.deepEqual(played, []);
  assets.set(shoot._uuid, shoot);
  mirror.sync([], 1.1);
  assert.deepEqual(played, [[shoot._uuid, 1, .4, 1]]);
  assets.delete(splat._uuid);
  mirror.sync([[8, splat._uuid, 1, 1]], 2);
  assets.set(splat._uuid, splat);
  mirror.sync([], 2.4);
  assert.equal(played.length, 1);
  mirror.sync([[9, splat._uuid, 1, 1]], 2.5, true);
  mirror.sync([[9, splat._uuid, 1, 1], [10, shoot._uuid, .6, 1]], 2.6);
  assert.deepEqual(played.slice(1), [[shoot._uuid, .6, .4, 1]]);
});
