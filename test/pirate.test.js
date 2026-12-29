import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { buildTables, DATA_FILES } from '../mod/src/data/tables.js';
import { createEngine } from '../mod/src/game/engine.js';
import { SceneItems } from '../mod/src/game/items.js';
import { M, unpackEntity } from '../shared/protocol.js';
import { createBotLawn } from '../tools/bot-lawn.js';
import { fakeGame, fakeEngine } from './fakeGame.js';
import { LocalMatch } from './localMatch.js';

const world = buildTables(Object.fromEntries(Object.entries(DATA_FILES).map(([key, file]) =>
  [key, fs.readFileSync(new URL('../mod/' + file, import.meta.url), 'utf8')]))).world('pirate');
const row = ['swashbuckler', 'swashbuckler', 'seagull', 'cannon', 'pirate_captain'].sort();

function landing(t, game, engine = game.engine || fakeEngine()) {
  const packets = [];
  const lawn = new LocalMatch({ world, ctx: game.ctx, engine, loadout: { zombies: [] },
    send: msg => packets.push(msg) });
  lawn.begin();
  t.after(() => lawn.stop());
  const cast = async seq => {
    await lawn.onCommand({ op: 'useItem', id: 'pirate_landing', seq });
    assert.equal(packets.at(-1).k, M.ACK);
    return packets.at(-1).reason;
  };
  return { cast, packets, econ: lawn.econ };
}

test('generic summon waves keep the default entrance even for swashbucklers', async t => {
  const calls = [];
  const items = new SceneItems({ spawnZombie: async (...args) => { calls.push(args); return { ok: true }; } });
  t.after(() => items.close());
  assert.deepEqual(await items.summonWave(['swashbuckler']), { ok: true });
  assert.deepEqual(calls, Array.from({ length: 5 }, (_, lane) => ['swashbuckler', lane, 8, 'appear']));
});

test('pirate landing unlocks at 45s, charges two, spawns five per lane and enforces a 35s cooldown', async t => {
  const knownTypes = new Set(JSON.parse(fs.readFileSync(new URL('../docs/game-ids.json', import.meta.url), 'utf8')).zombies);
  const game = fakeGame({ knownTypes });
  const { cast, packets, econ } = landing(t, game);
  assert.equal(await cast(1), 'locked');
  econ.t = 45;
  assert.equal(await cast(2), 'energy');
  assert.equal(game.spawned.length, 0);
  econ.addEnergy(3);
  assert.equal(await cast(3), null);
  assert.equal(await cast(3), null); // Retransmission of the same command.
  assert.equal(econ.energy, 2);
  assert.equal(econ.cooldownLeft('pirate_landing'), 35);
  assert.equal(game.spawned.length, 25);
  const zombies = game.find('zombie');
  assert.ok(zombies.every(z => z.col === (z.codename === 'swashbuckler' ? 4 : 8)));
  for (let lane = 0; lane < 5; lane++) {
    assert.deepEqual(zombies.filter(z => z.lane === lane).map(z => z.codename).sort(), row);
  }
  assert.equal(await cast(4), 'cooldown');
  for (let i = 0; i < 34; i++) game.tick(1);
  assert.equal(await cast(5), 'cooldown');
  game.tick(1);
  assert.equal(await cast(6), null);
  assert.equal(econ.energy, 1);
  assert.equal(econ.stats.itemsUsed, 2);
  assert.equal(econ.stats.brainsSpent, 0);
  assert.equal(econ.stats.zombiesPlaced, 0);
  game.tick(10);
  assert.equal(game.spawned.length, 50);
  assert.equal(packets.filter(p => p.k === M.SPAWNED).length, 50);
});

test('only the ten landing swashbucklers enter from the lane and publish native swing anchors', async t => {
  const game = fakeGame(), calls = [], rows = Array.from({ length: 5 }, () => []);
  const styles = { appear: 0, fromlane: 1 };
  const previous = globalThis.System;
  globalThis.System = { get: id => id.endsWith('/LnC.ts') ? { LnCSpawnZombieStyleEnum: styles } : null };
  t.after(() => { if (previous) globalThis.System = previous; else delete globalThis.System; });
  const square = {
    SquareWidth: 80,
    getLane: lane => ({ zombiePool: () => rows[lane] }),
    getSquareWorldPosition: (lane, col) => ({ x: col * 80 }),
    getLnC: (lane, col) => ({
      isInLawn: () => true, node: { worldPosition: { x: col * 80 } },
      async SpawnZombieByZombieType(type, style) {
        calls.push([type, style]);
        // Pick a different anchor from both the fallback and the back line.
        const anchor = style === styles.fromlane ? 3 + (lane % 2) * 2 : col;
        const handle = game.add('zombie', type, lane, style === styles.fromlane ? 8 : col);
        const state = { name: style === styles.fromlane ? 'SwingBack' : 'Walk', totalTime: 1, currentTime: 0 };
        const zombie = {
          uuid: handle.id, node: { isValid: true }, worldPositionX: anchor * 80,
          body: { db: { armature: () => ({ animation: { lastAnimationState: state } }) } },
          judgeInLnC: () => handle.moveToCell(lane, anchor),
          playTeleportSpawn() { this.teleported = true; },
        };
        rows[lane].push(zombie);
        return [zombie];
      },
    }),
  };
  const cc = { director: {}, js: { getClassByName: name => name === 'Square' ? square : null } };
  const engine = createEngine({ unsafe: { engine: { getCc: () => cc } } });
  await engine.init();
  const { cast, packets, econ } = landing(t, game, engine);
  econ.t = 45;
  econ.addEnergy(1);
  assert.equal(await cast(1), null);
  assert.equal(calls.length, 25);
  assert.ok(calls.every(([type, style]) => style === (type === 'swashbuckler' ? styles.fromlane : styles.appear)));
  const spawns = packets.filter(p => p.k === M.SPAWNED).map(p => unpackEntity(p.e));
  const swingers = spawns.filter(z => z.type === 'swashbuckler');
  assert.equal(swingers.length, 10);
  for (const z of swingers) {
    assert.equal(z.col, z.lane % 2 ? 5 : 3);
    assert.equal(z.boardX, z.col);
    assert.equal(z.animation[0], 'SwingBack');
  }
  assert.ok(spawns.filter(z => z.type !== 'swashbuckler').every(z => z.col === 8));
  assert.ok(rows.flat().every(z => !z.teleported));
  const [manual] = await engine.spawnZombieAt('swashbuckler', 1, 8);
  const [rift] = await engine.spawnZombieAt('swashbuckler', 2, 6, 'rift');
  assert.equal(manual.worldPositionX, 8 * 80);
  assert.equal(rift.worldPositionX, 6 * 80);
  assert.equal(rift.teleported, true);
  delete styles.fromlane;
  const [fallback] = await engine.spawnZombieAt('swashbuckler', 1, 4, 'fromlane');
  assert.equal(fallback.worldPositionX, 4 * 80);
});

test('a failed landing refunds the cast and a refused type does not block the rest of the wave', async t => {
  const game = fakeGame();
  const engine = { spawnZombieAt: async () => [] };
  const { cast, econ } = landing(t, game, engine);
  econ.t = 45;
  econ.addEnergy(1);
  assert.equal(await cast(1), 'spawn-failed');
  assert.equal(econ.energy, 2);
  assert.equal(econ.stats.itemsUsed, 0);
  engine.spawnZombieAt = async (type, lane, col) => {
    if (type === 'seagull') throw new Error('unavailable');
    return [{ uuid: game.add('zombie', type, lane, col).id }];
  };
  assert.equal(await cast(2), null);
  assert.equal(game.find('zombie').length, 20);
  assert.equal(econ.energy, 0);
  assert.equal(econ.stats.itemsUsed, 1);
});

test('the plant bot supports the landing without enabling unsupported individual cards', async t => {
  const game = createBotLawn(world);
  const { cast, packets, econ } = landing(t, game);
  assert.equal(game.engine.supportsZombie('swashbuckler'), false);
  econ.t = 45;
  econ.addEnergy(1);
  assert.equal(await cast(1), null);
  const types = packets.filter(p => p.k === M.SPAWNED && p.e[1] === 'zombie').map(p => p.e[2]);
  assert.deepEqual(types.sort(), Array(5).fill(row).flat().sort());
});
