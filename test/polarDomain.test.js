import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { buildTables, DATA_FILES } from '../mod/src/data/tables.js';
import { createEngine } from '../mod/src/game/engine.js';
import { readPolarEnd } from '../mod/src/game/polarDomain.js';
import { Replica } from '../mod/src/game/replica.js';
import { Hud } from '../mod/src/ui/hud.js';
import { M } from '../shared/protocol.js';
import { WALK_SPEED } from '../mod/src/game/minecart.js';
import { createBotLawn } from '../tools/bot-lawn.js';
import { fakeGame } from './fakeGame.js';
import { LocalMatch } from './localMatch.js';

const tables = buildTables(Object.fromEntries(Object.entries(DATA_FILES).map(([key, file]) =>
  [key, fs.readFileSync(new URL('../mod/' + file, import.meta.url), 'utf8')])));
const world = tables.world('iceage');
const card = world.items[2];

function native(t) {
  class Plant {
    constructor(family = 'Peashooter') { this._dmgScale = 1; this.getFamily(family); }
    getFamily(name) { this.family_str = name; }
    defaultShouldSpeedScale() { return this.speed ?? 1; }
    characterOnDisable() { this.disabled = true; }
  }
  class ShineVine extends Plant {
    objdataOwn = { ProduceInterval: 12 };
    attackCD = 4;
    produceCD = 4;
    specialPlantUpdate(dt) { this.attackCD -= dt; this.produceCD -= dt; }
  }
  class Tornado {
    _objdata = Object.freeze({ DamageToCarriedZombies: 40 });
    damageScale = 2;
    detectCarryingZombies() { return this._objdata.DamageToCarriedZombies; }
    detectEnemy() { return this.damageScale * 100; }
  }
  class Zombie { walkPixelPerSecond(dt) { return 10 * dt; } }
  const plants = [];
  const modules = { Plant: { Plant, PlantFamily: { Fire: 9 } }, Zombie: { Zombie }, ShineVine: { ShineVinePlant: ShineVine },
    infernoTornado: { infernoTornado: Tornado }, CharacterManager: { PlantPool: { cm: {}, pool: () => plants } } };
  const original = globalThis.System;
  globalThis.System = { get: path => modules[path.split('/').at(-1).slice(0, -3)] };
  t.after(() => { globalThis.System = original; });
  return { Plant, ShineVine, Tornado, Zombie, plants, engine: createEngine({}) };
}

function setup(t, game, engine, testMode = false) {
  const packets = [];
  const lawn = new LocalMatch({ world, testMode, ctx: game.ctx, engine, loadout: { zombies: ['iceage'] },
    send: msg => packets.push(structuredClone(msg)) });
  lawn.begin();
  t.after(() => lawn.stop());
  const cast = async seq => {
    await lawn.onCommand({ id: card.id, seq });
    return packets.findLast(p => p.k === M.ACK).reason;
  };
  return { lawn, packets, cast };
}

function hudFor(source, side) {
  return Object.assign(Object.create(Hud.prototype), { tables, match: { ...source,
    state: { phase: 'running', world: 'iceage', side, nativeCards: true,
      loadout: { zombies: [], items: [card.id] } } } });
}

test('polar domain checks energy and cooldown, applies once and expires on 15 seconds of unpaused lawn time', async t => {
  const png = fs.readFileSync(new URL('../mod/' + card.texture, import.meta.url));
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20), png[25]], [256, 256, 6]);
  const { Plant, Zombie, ShineVine, Tornado, plants, engine } = native(t);
  const normal = new Plant(), fire = new Plant('Fire'), vine = new ShineVine(), zombie = new Zombie();
  fire._dmgScale = 1.5;
  plants.push(normal, fire, vine);
  const game = fakeGame();
  const { lawn, packets, cast } = setup(t, game, engine);
  const hud = hudFor({ lawn }, 'plant');
  assert.equal(await cast(1), 'locked');
  lawn.econ.t = 20;
  assert.equal(await cast(2), 'energy');
  lawn.econ.energy = 4;
  assert.equal(await cast(3), null);
  assert.equal(await cast(3), null);
  assert.equal(await cast(4), 'cooldown');
  assert.equal(lawn.econ.energy, 2);
  assert.equal(lawn.econ.cooldownLeft(card.id), 25);
  assert.deepEqual(packets.findLast(p => p.k === M.SNAP).sceneItems.polarDomain, { left: 15 });
  assert.match(hud.hudHtml(), /极寒领域 · 15 秒/);
  normal.speed = .6;
  assert.equal(normal.defaultShouldSpeedScale(), .3);
  assert.equal(normal._dmgScale, 1);
  normal.speed = 0;
  assert.equal(normal.defaultShouldSpeedScale(), 0);
  assert.equal(new Plant().defaultShouldSpeedScale(), .5);
  assert.equal(fire.defaultShouldSpeedScale(), 1);
  assert.ok(Math.abs(fire._dmgScale - 1.2) < 1e-8);
  fire._dmgScale = 2;
  assert.equal(fire._dmgScale, 1.6);
  const fresh = new Plant('Fire');
  assert.equal(fresh._dmgScale, .8);
  fresh.characterOnDisable();
  assert.ok(fresh.disabled);
  assert.equal(fresh._dmgScale, 1);
  fresh.getFamily('Cold');
  assert.equal(fresh.defaultShouldSpeedScale(), .5);
  const tornado = new Tornado();
  assert.equal(tornado.detectCarryingZombies(), 32);
  assert.equal(tornado.detectEnemy(), 160);
  assert.equal(tornado.damageScale, 2);
  assert.equal(tornado._objdata.DamageToCarriedZombies, 40);
  const sun = new Plant('Sun');
  sun.objdataOwn = { ProduceInterval: 12 };
  assert.equal(sun.defaultShouldSpeedScale(), 1);
  vine.specialPlantUpdate(2 * vine.defaultShouldSpeedScale());
  assert.deepEqual([vine.produceCD, vine.attackCD], [2, 3]);
  assert.equal(zombie.walkPixelPerSecond(2), 30);
  zombie.hypnotized = true;
  assert.equal(zombie.walkPixelPerSecond(2), 20);
  assert.equal(new Zombie().walkPixelPerSecond(1), 15);
  game.tick(12.25);
  lawn.pause.setPeer(true);
  game.tick(4);
  assert.match(hud.hudHtml(), /极寒领域 · 3 秒/);
  assert.equal(lawn.items.snapshot().polarDomain.left, 2.75);
  lawn.pause.setPeer(false);
  game.tick(2.75);
  assert.equal(lawn.items.snapshot().polarDomain, undefined);
  assert.doesNotMatch(hud.hudHtml(), /极寒领域/);
  assert.equal(fire._dmgScale, 2);
  assert.equal(new Zombie().walkPixelPerSecond(1), 10);
  assert.equal(new Plant().defaultShouldSpeedScale(), 1);
  assert.equal(tornado.detectCarryingZombies(), 40);
});

test('polar domain keeps resource, healing and preparation timers separate from attack timers', t => {
  const { Plant, engine } = native(t);
  const effect = engine.startPolarDomain();
  t.after(() => effect.close());
  const rate = (objdataOwn, TAGS = []) => Object.assign(new Plant(), { objdataOwn, TAGS }).defaultShouldSpeedScale();
  assert.equal(rate({ ProduceInterval: 10, SunValue: 50 }), 1);
  assert.equal(rate({ ProduceCount: 1 }), 1);
  assert.equal(rate({ ProduceValue0: 25 }), 1);
  assert.equal(rate({ HealingInterval: .25 }), 1);
  assert.equal(rate({ HealInterval: 4 }), 1);
  assert.equal(rate({ ChargeTime: 8 }, ['plant', 'potatomine']), 1);
  assert.equal(rate({ ProduceInterval: 10, PeaCount: 12 }), .5);
  assert.equal(rate({ ProduceInterval: 10, PoisonDPS: 12 }), .5);
  assert.equal(rate({ AttackInterval: 1.5 }), .5);
});

test('polar domain rolls back missing native hooks, refreshes without stacking, restores on stop', async t => {
  const { Plant, Zombie, plants, engine } = native(t);
  const fire = new Plant('Fire');
  plants.push(fire);
  const game = fakeGame(), { lawn, cast } = setup(t, game, engine, true);
  const original = Zombie.prototype.walkPixelPerSecond;
  delete Zombie.prototype.walkPixelPerSecond;
  assert.equal(await cast(1), 'unsupported');
  assert.equal(new Plant().defaultShouldSpeedScale(), 1);
  assert.equal(fire._dmgScale, 1);
  Zombie.prototype.walkPixelPerSecond = original;
  assert.equal(await cast(2), null);
  game.tick(10);
  assert.equal(await cast(3), null);
  assert.equal(lawn.items.snapshot().polarDomain.left, 15);
  assert.equal(fire._dmgScale, .8);
  assert.equal(new Zombie().walkPixelPerSecond(1), 15);
  lawn.stop();
  assert.equal(fire._dmgScale, 1);
  assert.equal(Object.getOwnPropertyDescriptor(fire, '_dmgScale').writable, true);
  assert.equal(new Zombie().walkPixelPerSecond(1), 10);
});

test('polar domain reconnect resumes the shared HUD and keeps remaining time separate from cooldown', t => {
  const replica = new Replica({ world, ctx: fakeGame().ctx, send() {},
    engine: { startPolarDomain() { assert.fail('replica must not apply a second set of effects'); } } });
  replica.begin();
  t.after(() => replica.stop());
  const hud = hudFor({ replica }, 'zombie');
  replica.onMessage({ k: M.SNAP, frame: 2, baseline: true, at: 41, ents: [], sceneItems: { polarDomain: { left: 6.25 } } });
  assert.match(hud.hudHtml(), /极寒领域 · 7 秒/);
  const cards = hud.barHtml({ energy: 2, t: 41, cd: { polar_domain: 17 } });
  assert.match(cards, /冷却 17 秒/);
  assert.match(cards, /class="crisis-time">7 秒/);
  replica.playTime = 46.75;
  assert.match(hud.hudHtml(), /极寒领域 · 1 秒/);
  replica.playTime = 47.25;
  assert.doesNotMatch(hud.hudHtml(), /极寒领域/);
  for (const left of [0, NaN, -1, '1', 15.1, Infinity]) assert.equal(readPolarEnd({ left }, 22), null);
  assert.equal(readPolarEnd({ left: 2 }, NaN), null);
});

test('bot slows normal shots, weakens fire shots and advances walkers at 1.5 times speed', async t => {
  const game = createBotLawn(world);
  const { cast } = setup(t, game, game.engine, true);
  const spawn = async (kind, type, laneIndex, columnIndex) =>
    (await game.ctx.spawns.spawn({ kind, type, at: { laneIndex, columnIndex } })).entities[0];
  const pea = await spawn('plant', 'peashooter', 0, 0);
  const fire = await spawn('plant', 'firepeashooter', 1, 0);
  const z = await spawn('zombie', 'iceage', 0, 8);
  const other = await spawn('zombie', 'iceage', 1, 8);
  assert.equal(await cast(1), null);
  assert.equal(game.engine.plantAnimation(pea.id).at(-1), .5);
  assert.equal(game.engine.plantAnimation(fire.id).at(-1), 1);
  const shots = game.engine.watchProjectiles();
  game.step(1);
  assert.equal(z.snapshot().position.x, 8 - WALK_SPEED * 1.5);
  game.step(3);
  assert.deepEqual(shots.snapshot().map(s => s.slice(1, 3)), [['pea_flame_yellow', 1]]);
  game.step(1);
  // The simulated walker starts at 190 HP. The first fire pea deals 20 instead of 25.
  other.damage(169);
  assert.equal(other.isAlive(), true);
  other.damage(1);
  assert.equal(other.isAlive(), false);
  game.step(3);
  assert.ok(shots.snapshot().some(s => s[2] === 0));
});
