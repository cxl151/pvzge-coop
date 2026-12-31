import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { buildTables, DATA_FILES } from '../mod/src/data/tables.js';
import { loadSharkModel } from '../mod/src/game/nativeShark.js';
import { readSharks, sharkArrival, sharkEnd, sharkX } from '../mod/src/game/shark.js';
import { sharkPose } from '../mod/src/ui/sharkOverlay.js';
import { Hud } from '../mod/src/ui/hud.js';
import { M } from '../shared/protocol.js';
import { fakeGame } from './fakeGame.js';
import { LocalMatch } from './localMatch.js';

const world = buildTables(Object.fromEntries(Object.entries(DATA_FILES).map(([key, file]) =>
  [key, fs.readFileSync(new URL('../mod/' + file, import.meta.url), 'utf8')]))).world('beach');
const card = world.items.find(i => i.id === 'shark_attack');

function beach(t, engine = {}, testMode = true) {
  const game = fakeGame(), packets = [], errors = [];
  const lawn = new LocalMatch({ world, ctx: game.ctx, engine, testMode, loadout: { zombies: [] },
    send: m => packets.push(m), log: e => errors.push(e) });
  lawn.begin();
  t.after(() => { lawn.stop(); assert.deepEqual(errors, []); });
  async function cast(seq, lane = 2) {
    await lawn.onCommand({ id: card.id, lane, seq });
    assert.equal(packets.at(-1).k, M.ACK);
    return packets.at(-1).reason;
  }
  return { game, lawn, cast };
}

test('third Beach card selects a row, unlocks at 30s and charges two energy once per 25 seconds', async t => {
  const { game, lawn, cast } = beach(t, {}, false);
  const png = fs.readFileSync(new URL('../mod/' + card.texture, import.meta.url));
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20), png[25]], [256, 256, 6]);
  const bar = () => Hud.prototype.barHtml.call({ world, state: { nativeCards: true }, match: {},
    cards: () => world.items }, lawn.econ.state());
  assert.equal(world.items[2], card);
  assert.deepEqual(Hud.prototype.zoneFor(card), { min: 1, max: 8, rowOnly: true });
  assert.match(bar(), /鲨鱼出没.*1500/);
  assert.equal(await cast(1, -1), 'bad-lane');
  assert.equal(await cast(2, 5), 'bad-lane');
  for (let i = 0; i < 29; i++) game.tick(1);
  assert.equal(await cast(3), 'locked');
  game.tick(1);
  assert.equal(await cast(4), null);
  assert.equal(await cast(4), null);
  assert.deepEqual(lawn.items.snapshot().sharkAttack, [[1, 2, 0, null]]);
  assert.equal(lawn.econ.energy, 0);
  assert.match(bar(), /data-arg="shark_attack"[^>]* disabled>[^]*?class="cs">25 秒/);
  lawn.econ.addEnergy(2);
  for (let i = 0; i < 24; i++) game.tick(1);
  game.tick(.99);
  assert.equal(await cast(5), 'cooldown');
  game.tick(.01);
  assert.equal(await cast(6), null);
});

test('warning pauses, a late pad takes the bite, plants behind the fin and other lanes stay safe', async t => {
  const { game, lawn, cast } = beach(t);
  const core = game.add('plant', 'sunflower', 2, 2);
  const other = game.add('plant', 'wallnut', 3, 8);
  await cast(1);
  game.tick(1);
  lawn.referee.setPause('zombie', true);
  game.tick(1);
  lawn.referee.setPause('zombie', false);
  assert.equal(lawn.items.snapshot().sharkAttack[0][2], 1);
  const bait = game.add('plant', 'lilypad', 2, 6);
  game.tick(1);
  const behind = game.add('plant', 'lilypad', 2, 8);
  assert.equal(sharkX(1.5) - sharkX(2.5), 3);
  game.tick(.333);
  assert.equal(bait.isAlive(), true);
  game.tick(.001);
  assert.equal(bait.isAlive(), false);
  assert.equal(lawn.items.snapshot().sharkAttack[0][3], 6);
  game.tick(3);
  assert.ok([core, other, behind].every(p => p.isAlive()));
  assert.equal(lawn.items.snapshot().sharkAttack, undefined);
});

test('a long frame eats just the first stack, ignoring flying plants, neutral layers and zombies, without energy', async t => {
  const { game, lawn, cast } = beach(t, {}, false);
  for (let i = 0; i < 30; i++) game.tick(1);
  game.ctx.plants.getFeature = type => ({ objdata: { TAGS: type === 'bird' ? ['fly'] : [] } });
  const safe = [
    game.add('plant', 'tanglekelp', 2, 3), game.add('plant', 'bird', 2, 8),
    game.add('zombie', 'beach', 2, 7), game.add('plant', 'tile', 2, 7, 100, 'neutral'),
    game.add('plant', 'zombiepotion_speed', 2, 6), game.add('plant', 'wallnut', 2, 0),
  ];
  const pad = game.add('plant', 'lilypad', 2, 5);
  const pea = game.add('plant', 'peashooter', 2, 5, 10000);
  await cast(1);
  game.tick(3.5);
  assert.deepEqual([pea.isAlive(), pad.isAlive()], [false, false]);
  game.tick(3);
  assert.ok(safe.every(h => h.isAlive()));
  assert.equal(lawn.econ.energy, 0);
  assert.equal(lawn.econ.stats.plantsKilled, 2);
});

test('a shark removes all aquatic layers without a pad and earns no energy', async t => {
  const { game, lawn, cast } = beach(t, {}, false);
  for (let i = 0; i < 30; i++) game.tick(1);
  const vine = game.add('plant', 'aquavine', 2, 5);
  const plant = game.add('plant', 'peashooter', 2, 5);
  const other = game.add('plant', 'tanglekelp', 2, 4);
  assert.equal(await cast(1), null);
  game.tick(4);
  assert.ok(!vine.isAlive() && !plant.isAlive());
  assert.ok(other.isAlive());
  assert.equal(lawn.econ.stats.plantsKilled, 2);
  assert.equal(lawn.econ.energy, 0);
  assert.equal(lawn.items.noEnergyKills.size, 0);
});

test('a synchronous stack collapse cannot refund shark kills on the pad or any upper layer', async t => {
  const { game, lawn, cast } = beach(t, {}, false);
  for (let i = 0; i < 30; i++) game.tick(1);
  const pad = game.add('plant', 'lilypad', 2, 5);
  const pea = game.add('plant', 'peashooter', 2, 5);
  const vine = game.add('plant', 'aquavine', 2, 5);
  const shell = game.add('plant', 'pumpkin', 2, 5);
  // The shell resists direct removal but dies when its support is removed.
  const list = game.ctx.entities.list;
  game.ctx.entities.list = q => list(q).map(h =>
    h.id === shell.id ? { ...h, eliminate: () => ({ ok: false }) } : h);
  game.ctx.entities.watchDeath(({ before }) => {
    if (before.id === pea.id) game.kill(vine.id);
    if (before.id === pad.id) game.kill(shell.id);
  });
  assert.equal(await cast(1), null);
  game.tick(sharkArrival(5));
  assert.ok([pad, pea, vine, shell].every(h => !h.isAlive()));
  assert.equal(lawn.econ.stats.plantsKilled, 4);
  assert.equal(lawn.econ.energy, 0);
  assert.equal(lawn.items.noEnergyKills.size, 0);
});

test('nuts take one 1500 hit without losing their pad, including lethal bites', async t => {
  const { game, lawn, cast } = beach(t);
  const pad = game.add('plant', 'lilypad', 2, 5);
  const nut = game.add('plant', 'tallnut', 2, 5, 2600);
  const spare = game.add('plant', 'lilypad', 2, 3);
  await cast(1);
  game.tick(sharkArrival(5));
  assert.equal(nut.getHealth().current, 1100);
  game.tick(2);
  assert.equal(spare.isAlive(), true);
  await cast(2);
  game.tick(4);
  assert.equal(nut.isAlive(), false);
  assert.equal(pad.isAlive(), true);
  assert.equal(spare.isAlive(), true);
  assert.equal(lawn.items.noEnergyKills.size, 0);
});

test('simultaneous sharks eat aquatic plants, stop before sand, and release state on close', async t => {
  const units = new Map();
  const { game, lawn, cast } = beach(t, { tsunamiTarget: (_, id) => ({ unit: units.get(id) }) });
  const kelp = game.add('plant', 'tanglekelp', 4, 1);
  const sand = game.add('plant', 'peashooter', 0, 0);
  const flyer = game.add('plant', 'wing', 0, 2);
  units.set(flyer.id, { flyingPlant: true });
  await cast(1, 4);
  await cast(2, 0);
  game.tick(4.2);
  assert.equal(kelp.isAlive(), false);
  assert.ok(sand.isAlive() && flyer.isAlive());
  assert.deepEqual(lawn.items.snapshot().sharkAttack.map(f => f[3]), [1, null]);
  lawn.stop();
  assert.equal(lawn.items.snapshot().sharkAttack, undefined);
});

test('validated shark frames restore the current animation on a new clock', () => {
  const bad = [null, [], [1,5,1,null], [1,2,1,5], [2,1,-1,null], [1,0,2,0],
    [1,0,Infinity,7], [1,2,4,{}], [2,0,sharkEnd(null),null]];
  assert.deepEqual(readSharks(bad, 8), []);
  const s = readSharks([[7,2,3,5], [7,2,3,5]], 90);
  assert.deepEqual(s, [{ id: 7, lane: 2, start: 87, hit: 5 }]);
  assert.equal(sharkPose(s[0], 90).clip, 'Kill');
  assert.equal(sharkPose(s[0], 89).clip, 'Idle');
  assert.equal(sharkPose(s[0], 88).clip, 'Enter');
  assert.equal(sharkPose(s[0], 91), undefined);
  assert.equal(sharkPose({ start: 0, lane: 0, hit: null }, 4.2).clip, 'Dive');
});

test('native shark uses the GE prefab and splash without activating boss damage or duplicating audio', async t => {
  const old = globalThis.System;
  t.after(() => { globalThis.System = old; });
  let kills = 0, sounds = 0, splashes = 0, closed = 0, hook;
  class Shark {}
  class Boss {}
  const state = { totalTime: 2 };
  const db = { armature: () => ({ animation: {} }), playAnimation(name) { state.name = name; return state; } };
  const unit = { enabled: true, animationListener: () => kills++, burstSounds: [1], db };
  const node = { getComponent: type => type === Shark ? unit : db,
    set parent(value) { hook = unit.animationListener; },
    setWorldPosition(x, y) { this.worldPosition = { x, y }; }, destroy() { closed++; } };
  const modules = {
    BeachZombossMechZombie: { BeachZombossMechZombie: Boss }, BeachZombossShark: { BeachZombossShark: Shark },
    Zombies: { ZombieEnum: { zombossmech_beach: 211 }, zombies: { loadZombieByID(id) {
      assert.equal(id, 211);
      return { data: { getComponent: c => c === Boss && { sharkPF: 'visual' } } };
    } } },
    Particles: { particle: { spawnWaterSplash() { splashes++; } } },
    SoundRescourses: { sounds: { playArray() { sounds++; } } },
  };
  globalThis.System = { get: path => modules[path.split('/').pop().split('.')[0]] };
  const create = await loadSharkModel({ instantiate: pf => { assert.equal(pf, 'visual'); return node; } },
    { getLane: () => ({ prjLayer: {}, floorY: 41 }), SquareWidth: 84, getSquareWorldPosition: () => ({ x: 5 }) });
  const view = create(1);
  const pose = { clip: 'Kill', x: 4, elapsed: .01, duration: 1 };
  view.update(pose);
  hook({ name: 'kill' });
  view.update({ ...pose, elapsed: .1 });
  assert.deepEqual([kills, sounds, splashes, state.name, state.currentTime, unit.enabled], [0,1,1,'Kill',.2,false]);
  assert.deepEqual(node.worldPosition, { x: 341, y: 41 });
  view.close();
  assert.equal(closed, 1);
  assert.equal(await loadSharkModel({}, null), undefined);
});
