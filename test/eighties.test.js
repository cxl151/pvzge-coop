import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { buildTables, DATA_FILES } from '../mod/src/data/tables.js';
import { createEngine } from '../mod/src/game/engine.js';
import { JAMS, nativeJamPlayer, readParty } from '../mod/src/game/eighties.js';
import { Replica } from '../mod/src/game/replica.js';
import { Hud } from '../mod/src/ui/hud.js';
import { M } from '../shared/protocol.js';
import { createBotLawn } from '../tools/bot-lawn.js';
import { fakeGame } from './fakeGame.js';
import { LocalMatch } from './localMatch.js';

const tables = buildTables(Object.fromEntries(Object.entries(DATA_FILES).map(([key, file]) =>
  [key, fs.readFileSync(new URL('../mod/' + file, import.meta.url), 'utf8')])));
const world = tables.world('eighties');
const [card] = world.items;
const JamStyle = { jam_punk: 0, jam_pop: 1, jam_rap: 2, jam_8bit: 3, jam_metal: 4, jam_ballad: 5, jam_clear: 6 };

function setup(t, { roll = .5, testMode = false } = {}) {
  const events = [], units = [], packets = [];
  const stage = { currentJam: 6, baseJamEffect: 6, boomboxCD: 0 };
  const FrontYard = {
    component: stage,
    setJamEffect(style, base = true) {
      events.push(style);
      stage.currentJam = style;
      if (base) stage.baseJamEffect = style;
    },
  };
  class Zombie {
    health = 1000;
    get toughness() { return 1000; }
    get dps() { return 100; }
    body = { db: { timeScale: 1 } };
    objdataOwnOrg = { JamPunkWalkSpeed: 1.5, JamPopWalkSpeed: .8, JamMetalWalkSpeed: 1.25 };
    characterUpdate() { this.body.db.timeScale = 1; }
    characterOnDisable() {}
    defaultDetectPlant(dt) { return [dt, this.dps * dt]; }
    defaultShouldSpeedScale() {
      const data = this.objdataOwnOrg;
      const factor = this.isWalking ? [data.JamPunkWalkSpeed, data.JamPopWalkSpeed, 1, 1, data.JamMetalWalkSpeed][stage.currentJam] : 1;
      return (factor ?? 1) * (this.chill ? .5 : 1);
    }
    damageScale() { return 1; }
    damageToArmors(damage) { return (damage * .75 - 20) * this.damageScale(); }
    heal(amount) { this.health = Math.min(this.toughness, this.health + amount); }
  }
  class ZombossMechZombie extends Zombie {
    hitPointHealths = [250, 600, 1000];
    currentStage = 0;
    _objdataOwn = Object.freeze({ StompDamageToZombies: 200 });
    stabOnLnC() { return this._objdataOwn.StompDamageToZombies; }
    specialZombieUpdate(dt) { return dt; }
    heal() { assert.fail('must not rewind boss stages'); }
  }
  class EightiesMCZombie extends Zombie {
    _objdataOwn = Object.freeze({ JamAttackDamage: 100 });
    attack() { return this._objdataOwn.JamAttackDamage; }
  }
  const shots = { shootOnePea: async () => ({ damage: 1000 }) };
  const modules = { Projectiles: { PrjFunctions: shots }, Zombie: { Zombie }, ZombossMechZombie: { ZombossMechZombie }, EightiesMCZombie: { EightiesMCZombie },
    CharacterManager: { ZombiePool: { cm: {}, pool: () => units } }, FrontYard: { FrontYard, JamStyle } };
  const original = globalThis.System;
  globalThis.System = { get: path => modules[path.split('/').pop().slice(0, -3)] };
  const game = fakeGame(), engine = createEngine(game.ctx);
  const lawn = new LocalMatch({ world, ctx: game.ctx, engine, testMode, loadout: { zombies: ['eighties'] },
    send: msg => packets.push(structuredClone(msg)) });
  lawn.begin();
  lawn.items.random = () => roll;
  t.after(() => { lawn.stop(); globalThis.System = original; });
  let seq = 0;
  async function cast(option, n = ++seq) {
    await lawn.onCommand({ id: card.id, seq: n, option });
    assert.equal(packets.at(-1).k, M.ACK);
    return packets.at(-1).reason;
  }
  return { lawn, game, cast, units, shots, packets, events, stage, FrontYard, Zombie, ZombossMechZombie, EightiesMCZombie };
}

test('music party charges 2 once, uses one wave timeout, locks all options and restores normal HP proportionally', async t => {
  const { lawn, game, cast, units, packets, events, Zombie, ZombossMechZombie } = setup(t);
  const z = new Zombie(), boss = new ZombossMechZombie(), hypno = new Zombie();
  const stages = boss.hitPointHealths;
  z.armors = [{ health: 60, toughness: 100 }];
  boss.health = 800;
  hypno.hypnotized = true;
  units.push(z, boss, hypno);
  assert.equal(await cast('jam_punk'), 'locked');
  for (let i = 0; i < 20; i++) game.tick(1);
  assert.equal(await cast('jam_punk'), 'energy');
  lawn.econ.energy = 5;
  assert.equal(await cast('jam_clear'), 'bad-option');
  assert.equal(await cast('jam_punk'), null);
  assert.equal(await cast('jam_punk', 4), null);
  assert.equal(await cast('jam_metal'), 'cooldown');
  assert.equal(lawn.econ.energy, 3);
  assert.equal(lawn.econ.cooldownLeft(card.id), 40);
  assert.equal(lawn.econ.stats.itemsUsed, 1);
  assert.deepEqual(packets.findLast(p => p.k === M.SNAP).sceneItems.musicParty,
    { jam: 'jam_punk', playing: 'jam_punk', left: 27.5 });
  assert.deepEqual([z.health, z.armors[0].health, boss.health, hypno.health], [1500, 90, 1200, 1000]);
  assert.deepEqual(boss.hitPointHealths, [375, 900, 1500]);
  const late = new Zombie();
  units.push(late);
  game.tick(.5);
  assert.equal(late.health, 1500);
  assert.deepEqual(late.defaultDetectPlant(1), [1.5, 225]);
  z.health -= 1350;
  boss.health -= 150;
  late.hypnotized = true;
  game.tick(24);
  lawn.econ.t += 23;
  assert.equal(late.health, 1000);
  assert.deepEqual(late.defaultDetectPlant(1), [1, 100]);
  lawn.pause.setPeer(true);
  lawn.referee.setPause('zombie', true);
  game.tick(12);
  assert.equal(lawn.items.snapshot().musicParty.left, 3);
  lawn.referee.setPause('zombie', false);
  lawn.pause.setPeer(false);
  game.tick(3);
  lawn.econ.t += 2;
  assert.deepEqual(events, [0, 6]);
  assert.equal(lawn.items.snapshot().musicParty, undefined);
  assert.deepEqual([z.health, z.armors[0].health, boss.health], [100, 60, 700]);
  assert.equal(boss.hitPointHealths, stages);
  assert.equal(await cast('jam_pop'), 'cooldown');
  assert.ok(Math.abs(lawn.econ.cooldownLeft(card.id) - 12.5) < 1e-6);
  for (let i = 0; i < 12; i++) game.tick(1);
  game.tick(.5);
  assert.equal(await cast('jam_pop'), null);
});

for (const jam of JAMS) test(jam + ' applies to ordinary zombies, special attacks and boss, without speeding up walks twice', async t => {
  const { lawn, game, cast, units, events, Zombie, ZombossMechZombie, EightiesMCZombie } = setup(t, { testMode: true, roll: 0 });
  const z = new Zombie(), boss = new ZombossMechZombie(), mc = new EightiesMCZombie();
  units.push(z, boss, mc);
  const props = mc._objdataOwn;
  const rate = jam === 'jam_rap' ? 1.75 : 1.5;
  const power = jam === 'jam_metal' ? 1.75 : 1.5;
  const incoming = jam === 'jam_pop' ? .75 : 1;
  assert.equal(await cast(jam), null);
  assert.equal(await cast(jam), 'party-active');
  assert.equal(lawn.items.snapshot().musicParty.left, 25);
  assert.deepEqual(events, [JamStyle[jam]]);
  z.isWalking = true;
  assert.equal(z.defaultShouldSpeedScale(), [1.5, .8, 1, 1, 1.25][JamStyle[jam]]);
  z.characterUpdate();
  assert.equal(z.body.db.timeScale, 1);
  z.isWalking = false;
  z.isEating = true;
  for (const unit of units) {
    assert.equal(unit.toughness, 1500);
    assert.deepEqual(unit.defaultDetectPlant(1), [rate, rate * power * 100]);
    assert.equal(unit.damageScale(), incoming);
    if (jam === 'jam_pop') assert.equal(unit.damageToArmors(100), 55);
  }
  z.characterUpdate();
  boss.characterUpdate();
  assert.equal(z.body.db.timeScale, rate);
  assert.equal(boss.body.db.timeScale, rate);
  assert.equal(boss.specialZombieUpdate(1), rate);
  assert.equal(boss.stabOnLnC(), 200 * power);
  assert.equal(mc.attack(), 100 * power);
  assert.equal(mc._objdataOwn, props);
  z.characterOnDisable();
  assert.equal(z.health, 1000);
  game.tick(1);
  assert.equal(z.health, 1500);
  lawn.stop();
  assert.equal(boss.health, 1000);
  assert.equal(boss.specialZombieUpdate(1), 1);
  assert.equal(mc.attack(), 100);
  assert.equal(z.damageScale(), 1);
  assert.equal(events.at(-1), 6);
});

test('only friendly guitar waves get attack power on launch, even if they finish loading after expiry', async t => {
  const { cast, shots, lawn } = setup(t, { testMode: true });
  const shoot = (name, team) => shots.shootOnePea(name, null, 2, null, null, team);
  await cast('jam_metal');
  const hit = shoot('eighties_gargantuar_wave', 1);
  const hypnotized = shoot('eighties_gargantuar_wave', 0);
  const pea = shoot('pea', 0);
  lawn.stop();
  assert.equal((await hit).damage, 1750);
  assert.equal((await hypnotized).damage, 1000);
  assert.equal((await pea).damage, 1000);
  assert.equal((await shoot('eighties_gargantuar_wave', 1)).damage, 1000);
});

test('a cancelled guitar shot can return no projectile during a music party', async t => {
  const { cast, shots } = setup(t, { testMode: true });
  shots.shootOnePea = () => null;
  await cast('jam_metal');
  assert.equal(shots.shootOnePea('eighties_gargantuar_wave', null, 2, null, null, 1), null);
});

test('8-bit heals once per full playing second, catches up on long frames and respects boss stages', async t => {
  const { lawn, game, cast, units, Zombie, ZombossMechZombie } = setup(t, { roll: 1, testMode: true });
  const z = new Zombie(), boss = new ZombossMechZombie(), dead = new Zombie();
  z.health = 400;
  boss.currentStage = 1;
  boss.health = 580;
  dead.health = 0;
  units.push(z, boss, dead);
  assert.equal(await cast('jam_8bit'), null);
  assert.equal(lawn.items.snapshot().musicParty.left, 30);
  game.tick(.99);
  assert.equal(z.health, 600);
  game.tick(.01);
  assert.deepEqual([z.health, boss.health], [615, 885]);
  game.tick(2.5);
  assert.deepEqual([z.health, boss.health], [645, 900]);
  game.tick(30);
  assert.deepEqual([z.health, boss.health, boss.currentStage, dead.health], [700, 600, 1, 0]);
});

test('8-bit skips deferred boss transitions and resumes healing within the new stage', async t => {
  const { game, cast, units, Zombie, ZombossMechZombie } = setup(t, { testMode: true });
  const boss = new ZombossMechZombie(), walker = new Zombie();
  walker.health = 500;
  units.push(boss, walker);
  await cast('jam_8bit');
  // GE clamps the busy boss at the new threshold before changeStageStun runs.
  boss.health = boss.hitPointHealths[1];
  boss.willChangeStage = 1;
  game.tick(3);
  assert.deepEqual([boss.currentStage, boss.health, walker.health], [0, 900, 795]);
  boss.currentStage = boss.willChangeStage;
  boss.willChangeStage = -1;
  boss.health -= 20;
  game.tick(1);
  assert.equal(boss.health, 895);
  game.tick(1);
  assert.equal(boss.health, 900);
  boss.willChangeStage = 2;
  boss.health = boss.hitPointHealths[0];
  game.tick(30);
  assert.deepEqual([boss.currentStage, boss.willChangeStage, boss.health], [1, 2, 250]);
});

for (const [jam, walk] of [['jam_punk', 1.5], ['jam_pop', .8], ['jam_metal', 1.25]]) {
  test(jam + ' retains its walk modifier through a boombox solo without doubling native speed', async t => {
    const { cast, game, stage, FrontYard, Zombie, lawn } = setup(t, { testMode: true });
    const z = new Zombie();
    z.isWalking = true;
    z.chill = 1;
    await cast(jam);
    assert.equal(z.defaultShouldSpeedScale(), walk / 2);
    stage.boomboxCD = 3;
    FrontYard.setJamEffect(JamStyle.jam_ballad, false);
    game.tick(1);
    assert.equal(z.defaultShouldSpeedScale(), walk / 2);
    z.isWalking = false;
    assert.equal(z.defaultShouldSpeedScale(), .5);
    z.isWalking = true;
    z.hypnotized = true;
    assert.equal(z.defaultShouldSpeedScale(), .5);
    z.hypnotized = false;
    stage.boomboxCD = 0;
    FrontYard.setJamEffect(stage.baseJamEffect, false);
    assert.equal(z.defaultShouldSpeedScale(), walk / 2);
    lawn.stop();
    assert.equal(z.defaultShouldSpeedScale(), .5);
  });
}

test('boombox temporarily owns BGM, then the party and latest boss theme resume without restarting each tick', async t => {
  const { cast, game, stage, events, FrontYard, lawn, Zombie } = setup(t, { testMode: true });
  const z = new Zombie();
  z.isWalking = true;
  await cast('jam_punk');
  FrontYard.setJamEffect(4);
  game.tick(1);
  stage.boomboxCD = .5;
  FrontYard.setJamEffect(5, false);
  game.tick(1);
  assert.equal(z.defaultShouldSpeedScale(), 1.5);
  assert.equal(lawn.items.snapshot().musicParty.playing, 'jam_ballad');
  stage.boomboxCD = 0;
  FrontYard.setJamEffect(stage.baseJamEffect, false);
  game.tick(1);
  lawn.stop();
  assert.deepEqual(events, [0, 4, 0, 5, 0, 4]);
});

test('unavailable stage rolls back native hooks and refunds energy', async t => {
  const { cast, lawn, FrontYard, Zombie } = setup(t);
  const before = Zombie.prototype.defaultDetectPlant;
  FrontYard.setJamEffect = () => { throw new Error('stage unavailable'); };
  lawn.econ.t = 20;
  lawn.econ.energy = 2;
  assert.equal(await cast('jam_rap'), 'unsupported');
  assert.equal(lawn.econ.energy, 2);
  assert.equal(lawn.econ.stats.itemsUsed, 0);
  assert.equal(lawn.items.party, null);
  assert.equal(Zombie.prototype.defaultDetectPlant, before);
  assert.equal(new Zombie().dps, 100);
});

test('replica resumes native music and disabled card from snapshots, rejects invalid frames, cleans up on stop', t => {
  const { events } = setup(t);
  const replica = new Replica({ world, ctx: fakeGame().ctx, send() {}, engine: { mirrorMusicParty: nativeJamPlayer } });
  const hud = Object.assign(Object.create(Hud.prototype), { tables, match: { replica,
    state: { phase: 'running', world: world.id, side: 'zombie', nativeCards: true, loadout: { zombies: [], items: [card.id] } } } });
  replica.begin();
  t.after(() => replica.stop());
  const frame = { k: M.SNAP, baseline: true, ents: [], at: 10, sceneItems: { musicParty: { jam: 'jam_metal', left: 9.2 } } };
  replica.onMessage({ ...frame, frame: 1 });
  replica.onMessage({ ...frame, frame: 2 });
  assert.match(hud.hudHtml(), /重金属 · 10 秒/);
  assert.match(hud.barHtml({ testMode: true }), / disabled/);
  assert.deepEqual(events, [4]);
  for (const left of [0, -1, 31, NaN, Infinity, '10']) assert.equal(readParty({ jam: 'jam_pop', left }, 10), null);
  replica.onMessage({ ...frame, frame: 3, sceneItems: { musicParty: { jam: 'jam_clear', left: 5 } } });
  assert.equal(replica.party, null);
  assert.doesNotMatch(hud.barHtml({ testMode: true }), / disabled/);
  assert.match(hud.barHtml({ t: 48, energy: 2, cd: { music_party: 12 } }), / disabled[^>]*>[^]*?12 秒/);
  replica.onMessage({ ...frame, frame: 4 });
  replica.stop();
  assert.deepEqual(events, [4, 6, 4, 6]);
});

test('bot accepts all Eighties cards and applies punk speed and 8-bit healing to later spawns', async () => {
  const { engine, ctx, step } = createBotLawn(world);
  assert.ok(world.zombies.every(z => engine.supportsZombie(z.type)));
  const effect = engine.createMusicParty();
  effect.start('jam_punk');
  const { entities: [z] } = await ctx.spawns.spawn({ kind: 'zombie', type: 'eighties', at: { laneIndex: 1, columnIndex: 8 } });
  step(1);
  assert.equal(z.snapshot().position.x, 8 - .26 * 1.5);
  effect.close();
  effect.start('jam_8bit');
  z.damage(280);
  assert.equal(z.isAlive(), true);
  effect.heal(.01);
  z.damage(6);
  assert.equal(z.isAlive(), true);
  z.damage(2);
  assert.equal(z.isAlive(), false);
  effect.close();
});
