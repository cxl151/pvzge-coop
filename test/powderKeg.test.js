import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { buildTables, DATA_FILES } from '../mod/src/data/tables.js';
import { kegView, pickKegTarget } from '../mod/src/ui/powderKegOverlay.js';
import { M } from '../shared/protocol.js';
import { fakeGame, fakeEngine, flush } from './fakeGame.js';
import { LocalMatch } from './localMatch.js';

const world = buildTables(Object.fromEntries(Object.entries(DATA_FILES).map(([key, file]) =>
  [key, fs.readFileSync(new URL('../mod/' + file, import.meta.url), 'utf8')]))).world('pirate');
const card = world.items.find(c => c.handler === 'powderKeg');

function match(t, engine = fakeEngine()) {
  const game = fakeGame(), packets = [], visuals = [];
  const lawn = new LocalMatch({ world, ctx: game.ctx, engine, loadout: { zombies: [] },
    send: msg => packets.push(structuredClone(msg)), onVisual: event => visuals.push(event) });
  lawn.begin();
  t.after(() => { lawn.stop(); lawn.referee.close(); });
  let seq = 0;
  const cast = async (lane, col, targetId, n = ++seq) => {
    await lawn.onCommand({ id: card.id, seq: n, lane, col, targetId });
    const ack = packets.at(-1);
    assert.equal(ack.k, M.ACK);
    return ack;
  };
  return { game, lawn, econ: lawn.econ, packets, visuals, cast };
}

test('powder keg charges one per living ally and cannot switch targets, stack or charge twice', async t => {
  const png = fs.readFileSync(new URL('../mod/' + card.texture, import.meta.url));
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20), png[25]], [256, 256, 6]);
  const engine = fakeEngine();
  const { game, lawn, econ, cast, packets } = match(t, engine);
  assert.equal((await cast(2, 6)).reason, 'keg-target');
  const a = game.add('zombie', 'swashbuckler', 2, 6);
  const b = game.add('zombie', 'swashbuckler', 2, 6);
  const charmed = game.add('zombie', 'pirate', 2, 6);
  game.add('zombie', 'pirate', 0, 5, 100, 'plant');
  engine.zombieFrame = id => ({ hypnotized: id === charmed.id });
  game.interval();
  const id = lawn.zombies.get(b.id).id;
  assert.equal((await cast(0, 5)).reason, 'keg-target');
  assert.equal((await cast(2, 6, lawn.zombies.get(charmed.id).id)).reason, 'keg-target');
  assert.equal((await cast(2, 6, 'z:998')).reason, 'keg-target');
  assert.equal(econ.energy, 1);
  const first = await cast(2, 6, id);
  assert.ok(first.ok);
  assert.ok((await cast(2, 6, id, first.seq)).ok);
  assert.equal(econ.energy, 0);
  assert.equal((await cast(2, 6)).reason, 'energy');
  assert.equal(econ.stats.itemsUsed, 1);
  assert.equal(lawn.zombies.get(a.id).keg, undefined);
  lawn.sendSnapshot(true);
  assert.deepEqual(packets.at(-1).sceneItems.powderKegs, [id]);
  econ.addEnergy(1);
  assert.equal((await cast(2, 6, id)).reason, 'keg-target');
  assert.equal(econ.energy, 1);
  assert.ok((await cast(2, 6)).ok);
  assert.equal(econ.energy, 0);
  assert.equal(econ.stats.itemsUsed, 2);
});

test('a moving carrier explodes once on its death cell across all nine tiles and stacked plants', async t => {
  const { game, lawn, econ, cast, visuals, packets } = match(t);
  const carrier = game.add('zombie', 'swashbuckler', 1, 8);
  const ally = game.add('zombie', 'seagull', 2, 4);
  const victims = [];
  for (let row = 1; row <= 3; row++) for (let col = 3; col <= 5; col++) {
    victims.push(game.add('plant', 'wallnut', row, col, 1100));
  }
  const weak = game.add('plant', 'peashooter', 2, 4, 900);
  const safe = [ally, game.add('plant', 'pea', 1, 8), game.add('plant', 'pea', 4, 4),
    game.add('plant', 'pea', 2, 2), game.add('plant', 'other', 2, 4, 100, 'zombie'),
    game.add('plant', 'neutral', 2, 4, 100, 'neutral'), game.add('tomb', 'tomb', 2, 4)];
  assert.ok((await cast(1, 8)).ok);
  const life = lawn.zombies.get(carrier.id);
  carrier.moveToCell(2, 4);
  game.kill(carrier.id);
  lawn.queueDeath(carrier.id, life);
  await flush();
  assert.deepEqual(victims.map(h => h.getHealth().current), Array(9).fill(200));
  assert.equal(weak.isAlive(), false);
  assert.ok(safe.every(h => h.getHealth().current === 100));
  assert.equal(econ.stats.plantsKilled, 1);
  assert.equal(econ.energy, 0);
  assert.equal(visuals.length, 1);
  assert.deepEqual([visuals[0].handler, visuals[0].lane, visuals[0].col], ['powderKeg', 2, 4]);
  assert.equal(packets.filter(p => p.k === M.ITEM && p.handler === 'powderKeg').length, 1);
  game.interval();
  assert.deepEqual(packets.at(-1).sceneItems.powderKegs, []);
  game.kill(victims[0].id);
  assert.equal(econ.energy, 1);
});

test('native death coordinates take priority, clip at the lawn edge and use direct plant layer damage', async t => {
  let death;
  const hits = [];
  const engine = { watchZombieDeath(id, lane, fn) { death = fn; return () => {}; },
    damagePlantLayer(...args) { hits.push(args); return true; } };
  const { game, cast, visuals } = match(t, engine);
  game.add('zombie', 'pirate', 0, 7);
  const a = game.add('plant', 'wallnut', 0, 0);
  const b = game.add('plant', 'pea', 1, 1);
  game.add('plant', 'other', 0, 2);
  assert.ok((await cast(0, 7)).ok);
  death({ position: [0, .42] }, true);
  await flush();
  assert.deepEqual(hits, [[a.id, 0, 0, 900], [b.id, 1, 1, 900]]);
  assert.equal(visuals[0].col, 0);
  assert.ok(a.isAlive() && b.isAlive());
});

test('a missed death callback needs two complete scans and detonates at the last known position only once', async t => {
  const { game, lawn, cast, visuals } = match(t);
  const carrier = game.add('zombie', 'pirate', 3, 6);
  assert.ok((await cast(3, 6)).ok);
  const id = lawn.zombies.get(carrier.id).id;
  carrier.moveToCell(3, 5);
  game.interval();
  game.ents.delete(carrier.id);
  game.interval();
  assert.equal(visuals.length, 0);
  game.interval();
  lawn.onMessage({ k: M.REMOVED, id });
  assert.deepEqual(visuals.map(v => [v.lane, v.col]), [[3, 5]]);
});

test('a reused zombie identity and a match shutdown cannot detonate an old keg', async t => {
  const { lawn, game, cast, visuals } = match(t);
  const carrier = game.add('zombie', 'pirate', 4, 8);
  lawn.announceZombie(carrier.id, 'pirate', carrier);
  assert.ok((await cast(4, 8)).ok);
  const old = lawn.zombies.get(carrier.id);
  lawn.announceZombie(carrier.id, 'seagull', carrier);
  assert.notEqual(lawn.zombies.get(carrier.id).id, old.id);
  assert.equal(lawn.zombies.get(carrier.id).keg, undefined);
  lawn.econ.addEnergy(1);
  assert.ok((await cast(4, 8)).ok);
  lawn.stop();
  game.kill(carrier.id);
  await flush();
  assert.equal(visuals.length, 0);
});

test('keg reticles pick the nearest displayed lifetime and keep armed markers after deselecting', () => {
  const source = { byLocal: new Map([['a', 'z:2'], ['b', 'z:1']]),
    byRemote: new Map([['z:1', { lane: 1, col: 3 }], ['z:2', { lane: 1, col: 3 }]]), powderKegs: new Set(['z:1']) };
  const engine = { zombieBodyView: read => ({ rect: { left: 100, top: 50 },
    markers: ['a', 'b'].map(id => {
      const data = read(id);
      return data && { ...data, x: id === 'a' ? 70 : 80, y: 20, size: 25 };
    }).filter(Boolean) }) };
  const view = kegView(engine, source, true, true);
  assert.equal(pickKegTarget(view, 171, 70).targetId, 'z:2');
  assert.equal(pickKegTarget(view, 179, 70).armed, true);
  assert.equal(pickKegTarget(view, 120, 100), undefined);
  assert.deepEqual(kegView(engine, source, true, false).markers.map(m => m.targetId), ['z:1']);
});
