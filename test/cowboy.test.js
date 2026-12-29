import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { buildTables, DATA_FILES } from '../mod/src/data/tables.js';
import { Replica } from '../mod/src/game/replica.js';
import { M } from '../shared/protocol.js';
import { createBotLawn } from '../tools/bot-lawn.js';
import { fakeGame, fakeEngine, flush } from './fakeGame.js';
import { LocalMatch } from './localMatch.js';

const texts = Object.fromEntries(Object.entries(DATA_FILES).map(([key, path]) =>
  [key, fs.readFileSync(new URL('../mod/' + path, import.meta.url), 'utf8')]));
const world = buildTables(texts).world('cowboy');
const knownTypes = new Set(JSON.parse(fs.readFileSync(new URL('../docs/game-ids.json', import.meta.url), 'utf8')).zombies);
const lanes = (game, type) => game.find('zombie', type).map(z => z.lane).sort();

function match(t, game, { engine = game.engine || fakeEngine(), testMode = false } = {}) {
  const packets = [];
  const lawn = new LocalMatch({ world, ctx: game.ctx, engine, testMode, loadout: { zombies: [] },
    send: packet => packets.push(JSON.parse(JSON.stringify(packet))) });
  lawn.begin();
  t.after(() => lawn.stop());
  let seq = 0;
  async function cast(n = ++seq) {
    await lawn.onCommand({ op: 'useItem', id: 'gold_rush', seq: n });
    const ack = packets.at(-1);
    assert.equal(ack.k, M.ACK);
    return ack.reason;
  }
  return { lawn, packets, cast, econ: lawn.econ };
}

test('gold rush unlocks at 40s, charges once and mirrors both waves without selected zombie cards', async t => {
  const game = fakeGame({ knownTypes }), peer = fakeGame({ knownTypes });
  const { lawn, packets, cast, econ } = match(t, game);
  for (let i = 0; i < 39; i++) game.tick(1);
  assert.equal(await cast(), 'locked');
  game.tick(1);
  assert.equal(econ.energy, 2);
  assert.equal(await cast(), 'energy');
  assert.equal(game.spawned.length, 0);
  econ.onPlantKilled(100);
  assert.equal(await cast(), null);
  assert.equal(await cast(3), null); // Same sequence after a lost acknowledgement.
  assert.equal(econ.energy, 0);
  assert.equal(econ.cooldownLeft('gold_rush'), 45);
  const allRows = [0, 1, 2, 3, 4];
  assert.deepEqual(lanes(game, 'chicken_farmer'), allRows);
  assert.deepEqual(lanes(game, 'west_bull'), allRows);
  assert.equal(game.spawned.length, 10);
  game.tick(4);
  lawn.pause.setDisconnected(true);
  lawn.referee.disconnect();
  game.tick(20);
  lawn.referee.resume();
  lawn.pause.setDisconnected(false);
  game.tick(3.999);
  await flush();
  assert.equal(game.spawned.length, 10);
  game.tick(.001);
  await flush();
  assert.deepEqual(lanes(game, 'prospector'), [0, 0, 1, 1, 2, 2, 3, 3, 4, 4]);
  assert.deepEqual(lanes(game, 'west_bull_veteran'), allRows);
  assert.deepEqual(lanes(game, 'poncho'), allRows);
  assert.equal(lanes(game, 'west_bullrider').length, 0);
  assert.ok(game.find('zombie').every(z => z.col === 8));
  assert.equal(econ.energy, 0);
  assert.equal(econ.stats.itemsUsed, 1);
  assert.equal(econ.stats.brainsSpent, 0);
  assert.equal(econ.stats.zombiesPlaced, 0);
  assert.equal(packets.filter(p => p.k === M.SPAWNED).length, 30);

  const replica = new Replica({ world, ctx: peer.ctx, send() {} });
  replica.begin();
  t.after(() => replica.stop());
  lawn.sendSnapshot(true);
  for (const packet of packets) replica.onMessage(packet);
  await flush();
  assert.equal(peer.find('zombie').length, 30);
  for (const type of ['prospector', 'chicken_farmer', 'west_bull', 'west_bull_veteran', 'poncho']) {
    assert.deepEqual(lanes(peer, type), lanes(game, type));
  }
});

test('overlapping casts use separate lawn deadlines, fire once on long frames and stop with the match', async t => {
  const game = fakeGame();
  const { lawn, cast } = match(t, game, { testMode: true });
  assert.equal(await cast(), null);
  game.tick(5);
  assert.equal(await cast(), null);
  lawn.tick({ paused: true, deltaSeconds: 30 });
  assert.equal(game.spawned.length, 20);
  game.tick(4);
  await flush();
  assert.equal(game.spawned.length, 40);
  game.tick(20);
  await flush();
  assert.equal(game.spawned.length, 60);
  assert.equal(await cast(), null);
  lawn.stop();
  game.tick(20);
  await flush();
  assert.equal(game.spawned.length, 70);
});

test('failed native first wave refunds energy and cancels reinforcements', async t => {
  const game = fakeGame();
  const engine = { spawnZombieAt: async () => [] };
  const { econ, cast } = match(t, game, { engine });
  for (let i = 0; i < 90; i++) game.tick(1);
  assert.equal(await cast(), 'spawn-failed');
  assert.equal(econ.energy, 4);
  assert.equal(econ.stats.itemsUsed, 0);
  delete engine.spawnZombieAt;
  game.tick(16);
  await flush();
  assert.equal(game.spawned.length, 0);
});

test('the plant bot can exercise gold rush without enabling unsupported individual cards', async t => {
  const game = createBotLawn(world);
  const { cast, packets } = match(t, game, { testMode: true });
  assert.equal(game.engine.supportsZombie('prospector'), false);
  assert.equal(await cast(), null);
  for (let i = 0; i < 150; i++) game.step(.1);
  await flush();
  const waves = packets.filter(p => p.k === M.SPAWNED && p.e[1] === 'zombie').map(p => p.e[2]);
  const inEveryLane = types => Array.from({ length: 5 }, () => types).flat();
  assert.deepEqual(waves, [...inEveryLane(['chicken_farmer', 'west_bull']),
    ...inEveryLane(['prospector', 'prospector', 'west_bull_veteran', 'poncho'])]);
});
