import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { buildTables, DATA_FILES } from '../mod/src/data/tables.js';
import { createEngine } from '../mod/src/game/engine.js';
import { buildLevelObjects } from '../mod/src/game/level.js';
import { lostCityTrapCooldowns, mirrorLostCityTraps, nightStormFrame, stormLight } from '../mod/src/game/lostCity.js';
import { Replica } from '../mod/src/game/replica.js';
import { FLIGHT_SECONDS, pickDropCells, planFlight, readFlights } from '../mod/src/game/rainforestDrop.js';
import { Hud } from '../mod/src/ui/hud.js';
import { M } from '../shared/protocol.js';
import { prepareSandbag, readTrapDrop } from '../mod/src/game/trapBombardment.js';
import { fakeGame, flush } from './fakeGame.js';
import { LocalMatch } from './localMatch.js';

const tables = buildTables(Object.fromEntries(Object.entries(DATA_FILES).map(([key, file]) =>
  [key, fs.readFileSync(new URL('../mod/' + file, import.meta.url), 'utf8')])));
const world = tables.world('lostcity');
const [card, airdrop, bomb] = world.items;

function match(t, engine) {
  const game = fakeGame(), packets = [];
  const lawn = new LocalMatch({ world, engine, ctx: game.ctx, loadout: { zombies: ['lostcity'] },
    send: msg => packets.push(msg) });
  lawn.begin();
  t.after(() => lawn.stop());
  async function cast(seq, item = card) {
    await lawn.onCommand({ id: item.id, seq });
    assert.equal(packets.at(-1).k, M.ACK);
    return packets.at(-1).reason;
  }
  return { game, packets, lawn, cast };
}

test('both Lost City roles start with five fire traps on the right and three forward boulders', () => {
  const expected = [
    ...[0, 1, 2, 3, 4].map(row => ['flame', 8, row, 7.5]),
    ['boulder_forward', 0, 0, 30], ['boulder_forward', 0, 4, 30], ['boulder_forward', 2, 2, 30],
  ];
  for (const role of ['lawn', 'replica']) {
    const objects = buildLevelObjects(world, role);
    const { StageModule, Modules } = objects[0].objdata;
    assert.equal(StageModule, 'RTID(LostCityStage@LevelModules)');
    assert.deepEqual(Modules.filter(ref => ref.includes('Traps')), ['RTID(LostCityTraps@CurrentLevel)']);
    const groups = objects.filter(o => o.objclass === 'TrapTileProperties');
    assert.equal(groups.length, 1);
    assert.deepEqual(groups[0].aliases, ['LostCityTraps']);
    const tiles = groups[0].objdata.TrapTiles;
    assert.deepEqual(tiles.map(t => [t.Group, t.Location.mX, t.Location.mY, t.RecoverDelay]), expected);
    tiles[0].Location.mY = 9; // Native changes cannot leak into another launch.
    for (const other of tables.worlds.filter(w => w.id !== world.id)) {
      const level = buildLevelObjects(other, role);
      assert.ok(!level.some(o => o.objclass === 'TrapTileProperties'));
      assert.ok(!level[0].objdata.Modules.some(ref => ref.includes('LostCityTraps')));
    }
  }
});

test('trap snapshots mirror native cooldowns and fire displays without allowing replica hits', t => {
  const previous = globalThis.System;
  globalThis.System = { get: path => path.endsWith('/GroundFire.ts') && {
    GroundFireColorEnum: { green: 1 }, GroundFireSpreadStyleEnum: { split: 0 },
  } };
  t.after(() => { globalThis.System = previous; });
  const fire = [], sounds = [];
  const hit = () => assert.fail('replica must not apply trap damage');
  const tile = {
    trigger: hit, specialTileUpdate: hit, objdataOwn: { FlameDuration: 3 },
    playTrigger: () => sounds.push('trigger'), inLnC: { addLaneFire: (...args) => fire.push(args) },
  };
  const rock = { trigger: hit, specialTileUpdate: hit };
  const square = (flame, boulder) => ({ getLnC: (row, col) => {
    if (row === 1 && col === 8) return { TrapTiles: [flame] };
    if (row === 2 && col === 2) return { TrapTiles: [boulder] };
  } });
  const source = square({ recoverCD: 7.375 }, { recoverCD: 29.5 });
  const { packets, lawn } = match(t, { lostCityTrapCooldowns: () => lostCityTrapCooldowns(source) });
  lawn.onMessage({ k: M.RESYNC });
  const snap = packets.findLast(p => p.k === M.SNAP);
  assert.deepEqual(snap.sceneItems.lostCityTraps, [0, 7375, 0, 0, 0, 0, 0, 29500]);
  const replica = new Replica({ ctx: fakeGame().ctx, send() {}, world,
    engine: { mirrorLostCityTraps: () => mirrorLostCityTraps(square(tile, rock)) } });
  replica.begin();
  t.after(() => replica.stop());
  tile.specialTileUpdate(.1);
  rock.trigger();
  replica.onSnapshot(snap);
  replica.onSnapshot(snap);
  assert.deepEqual(fire, [[2.875, 4, 1, 0]]);
  assert.deepEqual(sounds, ['trigger']);
  assert.deepEqual(rock.IdleAnmList, ['Idle_Down']);
  assert.equal(rock.recoverCD, 29.5);
  const sync = ms => replica.onSnapshot({ ...snap, sceneItems: { lostCityTraps: [0, ms] } });
  sync(2000);
  sync(8000);
  assert.equal(tile.recoverCD, 2);
  sync(7500); // A second sandbag can arrive during cooldown.
  assert.equal(fire.length, 2);
  sync(0);
  assert.deepEqual(tile.IdleAnmList, ['Idle']);
  sync(3500); // A late resync shows the depressed tile without relighting the lane.
  assert.deepEqual(tile.IdleAnmList, ['Idle_Down']);
  assert.equal(fire.length, 2);
  replica.stop();
  assert.equal(tile.specialTileUpdate, hit);
  assert.equal(rock.trigger, hit);
});

test('missing ground fire capabilities still allow all eight cooldowns to be mirrored', t => {
  const previous = globalThis.System;
  t.after(() => { globalThis.System = previous; });
  const green = { green: 1 }, split = { split: 0 };
  for (const [color, spread, cell] of [[null, split, {}], [green, null, {}], [green, split, null], [green, split, {}]]) {
    globalThis.System = { get: () => ({ GroundFireColorEnum: color, GroundFireSpreadStyleEnum: spread }) };
    if (!color || !spread) cell.addLaneFire = () => assert.fail('incomplete fire arguments');
    const tiles = Array.from({ length: 8 }, () => ({ inLnC: cell, objdataOwn: { FlameDuration: 3 } }));
    let index = 0;
    const mirror = mirrorLostCityTraps({ getLnC: () => ({ TrapTiles: [tiles[index++]] }) });
    const timers = [7500, 6000, 5000, 4000, 3000, 30000, 0, 25000];
    mirror.sync(timers);
    assert.deepEqual(tiles.map(tile => tile.recoverCD), timers.map(ms => ms / 1000));
    mirror.close();
  }
});

test('Lost City shows three skills with their own transparent icons and energy costs', () => {
  assert.equal(world.rules.night, 0);
  assert.equal(card.name, '电闪雷鸣');
  assert.notEqual(card.id, tables.world('sky').items[0].id);
  const png = fs.readFileSync(new URL('../mod/' + card.texture, import.meta.url));
  assert.equal(png.toString('hex', 0, 8), '89504e470d0a1a0a');
  assert.equal(png[25], 6);
  assert.equal(png.readUInt32BE(16), 256);
  assert.equal(png.readUInt32BE(20), 256);
  const hud = Object.assign(Object.create(Hud.prototype), { tables, match: {
    state: { world: world.id, side: 'zombie', nativeCards: true, loadout: { items: [card.id, airdrop.id, bomb.id], zombies: [] } },
  } });
  const bar = hud.barHtml({ energy: 2, t: 0 });
  assert.match(bar, /电闪雷鸣 · 开局 20 秒解锁，消耗 2 点能量，冷却 20 秒/);
  assert.match(bar, /战场入夜 10 秒。第 3 秒和第 7 秒各闪电一轮/);
  assert.match(bar, /⚡2/);
  assert.match(bar, /雨林空降 · 开局 25 秒解锁，消耗 1 点能量，冷却 20 秒/);
  assert.match(bar, /⚡1/);
  const plane = fs.readFileSync(new URL('../mod/' + airdrop.texture, import.meta.url));
  assert.equal(plane[25], 6);
  assert.match(bar, /机关轰炸 · 开局 45 秒解锁，消耗 3 点能量，冷却 35 秒/);
  assert.match(bar, /⚡3/);
  const sack = fs.readFileSync(new URL('../mod/' + bomb.texture, import.meta.url));
  assert.deepEqual([sack[25], sack.readUInt32BE(16), sack.readUInt32BE(20)], [6, 256, 256]);
});

test('bombardment highlights eight tiles and keeps the card selected after a miss', async () => {
  const board = { querySelector: () => null }, notices = [], sent = [];
  const rects = Array.from({ length: 5 }, (_, row) => Array.from({ length: 9 }, (_, col) => ({
    left: col * 80, right: (col + 1) * 80, top: row * 90, bottom: (row + 1) * 90,
  })));
  const hud = Object.assign(Object.create(Hud.prototype), {
    tables, update() {},
    overlay: { layers: { board }, toast: msg => notices.push(msg) },
    engine: {
      canvas: () => ({ getBoundingClientRect: () => ({ left: 0, top: 0, right: 720, bottom: 450 }) }),
      gridRects: () => rects,
      screenToCell: (x, y) => ({ laneIndex: Math.floor(y / 90), columnIndex: Math.floor(x / 80) }),
    },
    match: {
      state: { phase: 'running', world: world.id, side: 'zombie', loadout: { items: [bomb.id], zombies: [] } },
      selectedId: bomb.id, select(id) { this.selectedId = id; },
      place(item, lane, col) { sent.push([item.id, lane, col]); return { ok: true }; },
    },
  });
  hud.tickBoard();
  assert.equal(board.innerHTML.match(/class="trap-zone"/g).length, 8);
  await hud.click(110, 120, rects);
  assert.match(notices[0], /火焰陷阱或滚石陷阱/);
  assert.equal(hud.selected, bomb);
  assert.deepEqual(sent, []);
  await hud.click(200, 225, rects);
  assert.deepEqual(sent, [[bomb.id, 2, 2]]);
  assert.equal(hud.selected, null);
});

test('only the eight traps are legal targets, including in test mode', async t => {
  const { lawn } = match(t, {});
  lawn.econ.t = 44;
  lawn.econ.energy = 3;
  const check = (lane, col) => lawn.econ.validate(bomb.id, lane, col);
  assert.equal(check(0, 0).reason, 'locked');
  lawn.econ.t = 45;
  lawn.econ.energy = 2;
  assert.equal(check(4, 8).reason, 'energy');
  lawn.econ.energy = 3;
  for (const testMode of [false, true]) {
    lawn.econ.testMode = testMode;
    for (let lane = 0; lane < 5; lane++) for (let col = 0; col < 9; col++) {
      const legal = col === 8 || col === 0 && (lane === 0 || lane === 4) || col === 2 && lane === 2;
      assert.equal(check(lane, col).reason, legal ? null : 'trap-cell');
    }
  }
  assert.equal(check(0, 9).reason, 'outside-zone');
  assert.equal(check(1.5, 8).reason, 'bad-lane');
  assert.equal(check(0, null).reason, 'bad-column');
  await lawn.onCommand({ id: bomb.id, seq: 1, lane: 3, col: 3 });
  assert.equal(lawn.econ.energy, 3);
  assert.equal(lawn.econ.cooldownLeft(bomb.id), 0);
});

test('a sandbag targets the tile center and leaves all damage to the native projectile', t => {
  const previous = globalThis.System;
  t.after(() => { globalThis.System = previous; });
  const calls = [];
  globalThis.System = { get: path => path.endsWith('/Projectiles.ts')
    ? { PrjFunctions: { lobOneCabbageOnPos(...args) { calls.push(args); return {}; } } }
    : { CharacterType: { default: 4 } } };
  class Vec2 {
    constructor(x, y) { Object.assign(this, { x, y }); }
    clone() { return new Vec2(this.x, this.y); }
  }
  for (const [lane, col] of [[0, 0], [4, 0], [2, 2], [4, 8]]) {
    const tile = { recoverCD: 5, trigger() { assert.fail('direct trigger bypasses native targeting'); } };
    const layer = { isValid: true };
    const square = {
      getLnC: (r, c) => r === lane && c === col ? { TrapTiles: [tile] } : null,
      getLane: r => r === lane && { prjLayer: layer },
      getSquareWorldPosition: (r, c, x, y) => new Vec2((c + x) * 80, (r + y) * 90),
    };
    const launch = prepareSandbag({ Vec2 }, square, lane, col);
    assert.ok(launch());
    const center = new Vec2((col + .5) * 80, (lane + .5) * 90);
    assert.deepEqual(calls.pop(), ['zomboss_lostcity_sandbag', center, 680, layer, center, .75, 4, 30, 0]);
    assert.equal(tile.recoverCD, 5);
    layer.isValid = false;
    assert.equal(launch(), undefined);
    assert.equal(prepareSandbag({ Vec2 }, square, lane, col), undefined);
  }
});

test('trap warning survives pause and resync, launches once and spends three energy', async t => {
  const shots = [];
  const { game, lawn, packets } = match(t, {
    prepareSandbag: (r, c) => () => { shots.push([r, c]); return {}; },
  });
  lawn.econ.t = 45;
  lawn.econ.energy = 5;
  const cmd = { seq: 1, id: bomb.id, lane: 2, col: 2 };
  const result = lawn.onCommand(cmd);
  await flush();
  assert.equal(lawn.econ.energy, 2);
  assert.equal(lawn.econ.cooldownLeft(bomb.id), 35);
  game.tick(1);
  lawn.onMessage({ k: M.PAUSE, paused: true });
  game.tick(3);
  lawn.onMessage({ k: M.PAUSE, paused: false });
  lawn.pause.setDisconnected(true);
  game.tick(6);
  lawn.pause.setDisconnected(false);
  lawn.onMessage({ k: M.RESYNC });
  const snap = packets.findLast(p => p.k === M.SNAP);
  assert.deepEqual(snap.sceneItems.trapBombardment, [2, 2, 1]);
  assert.deepEqual(readTrapDrop(snap.sceneItems.trapBombardment, 81), { lane: 2, col: 2, start: 80 });
  game.tick(.49);
  assert.deepEqual(shots, []);
  game.tick(.01);
  await result;
  await lawn.onCommand(cmd);
  assert.deepEqual(shots, [[2, 2]]);
  assert.equal(lawn.econ.stats.itemsUsed, 1);
  assert.equal(lawn.econ.validate(bomb.id, 0, 8).reason, 'cooldown');
  assert.equal(lawn.econ.cooldownLeft(card.id), 0);
  game.tick(1);
  assert.equal(lawn.items.snapshot().trapBombardment, undefined);
  for (const frame of [null, [0, 1, 1], [5, 8, 0], [2, 2, -1], [0, 8, NaN], [0, 0, 2.5]]) {
    assert.equal(readTrapDrop(frame, 12), null);
  }
});

test('unsupported or rejected launches refund energy and cooldown, exit cancels a pending drop', async t => {
  const engine = {};
  const { game, lawn, packets } = match(t, engine);
  lawn.econ.t = 45;
  lawn.econ.energy = 3;
  const drop = seq => lawn.onCommand({ seq, id: bomb.id, lane: 4, col: 8 });
  await drop(1);
  assert.equal(packets.at(-1).reason, 'unsupported');
  assert.equal(lawn.econ.energy, 3);
  engine.prepareSandbag = () => async () => null;
  const failed = drop(2);
  await flush();
  game.tick(1.5);
  await failed;
  assert.equal(packets.at(-1).reason, 'spawn-failed');
  assert.equal(lawn.econ.energy, 3);
  assert.equal(lawn.econ.cooldownLeft(bomb.id), 0);
  let launched = false;
  engine.prepareSandbag = () => () => { launched = true; };
  const cancelled = drop(3);
  await flush();
  lawn.stop();
  await cancelled;
  assert.equal(launched, false);
  assert.equal(lawn.items.trapBombardment.drop, null);
});

test('one energy sends an expedition to four distinct interior cells, even on a fully planted lawn', async t => {
  const { game, packets, lawn, cast } = match(t, {});
  for (let row = 0; row < 5; row++) for (let col = 0; col < 9; col++) game.add('plant', 'wallnut', row, col);
  const brains = lawn.econ.brains;
  assert.equal(await cast(1, airdrop), 'locked');
  lawn.econ.t = 25;
  assert.equal(await cast(2, airdrop), null);
  const [flight] = lawn.items.airdrop.flights;
  const cells = flight.drops.map(d => [d.lane, d.col]);
  assert.equal(new Set(cells.map(String)).size, 4);
  assert.ok(cells.every(([lane, col]) => lane >= 0 && lane < 5 && col >= 2 && col <= 5));
  assert.equal(lawn.econ.energy, 0);
  assert.equal(lawn.econ.cooldownLeft(airdrop.id), 20);
  assert.equal(lawn.econ.brains, brains);
  assert.deepEqual(packets.findLast(p => p.k === M.SNAP).sceneItems.rainforestDrop, [{ age: 0, cells }]);
  assert.equal(await cast(2, airdrop), null);
  assert.equal(await cast(3, airdrop), 'cooldown');
  assert.equal(lawn.items.airdrop.flights.length, 1);
  game.tick(1.5);
  assert.equal(game.find('zombie').length, 0);
  lawn.onMessage({ k: M.PAUSE, paused: true });
  game.tick(5);
  lawn.onMessage({ k: M.PAUSE, paused: false });
  lawn.onMessage({ k: M.RESYNC });
  const snap = packets.findLast(p => p.k === M.SNAP);
  const [replay] = readFlights(snap.sceneItems.rainforestDrop, snap.at);
  assert.equal(snap.at - replay.start, 1.5);
  assert.deepEqual(replay.drops, flight.drops);
  game.tick(2);
  game.tick(.2);
  await new Promise(resolve => setImmediate(resolve));
  const landed = game.find('zombie', 'lostcity').map(z => [z.lane, z.col]);
  assert.deepEqual(landed.sort(), cells.sort());
  assert.equal(game.find('plant').length, 45);
  assert.equal(packets.filter(p => p.k === M.SPAWNED && p.e[1] === 'zombie').length, 4);
  assert.equal(lawn.econ.stats.itemsUsed, 1);
  assert.deepEqual(lawn.items.snapshot(), {});
});

test('multiple flights share the storm clock and cancel any remaining drops on exit', async t => {
  const spawned = [];
  const { lawn, cast, game } = match(t, {
    spawnZombieAt(type, lane, col) { spawned.push([type, lane, col]); return null; },
  });
  lawn.econ.t = 25;
  lawn.econ.energy = 5;
  await cast(1);
  await cast(2, airdrop);
  lawn.econ.t += 20;
  await cast(3, airdrop);
  assert.equal(lawn.items.airdrop.flights.length, 2);
  assert.equal(lawn.econ.energy, 1);
  lawn.pause.setDisconnected(true);
  game.tick(8);
  lawn.pause.setDisconnected(false);
  assert.deepEqual(spawned, []);
  game.tick(3);
  assert.equal(lawn.items.nightStorm.frame.flash, 1);
  assert.equal(spawned.length, 8);
  lawn.econ.t += 20;
  await cast(4, airdrop);
  lawn.stop();
  game.tick(5);
  assert.equal(lawn.items.airdrop.flights.length, 0);
  assert.equal(spawned.length, 8);
});

test('failed capability check refunds the energy and a fresh command can retry', async t => {
  const engine = { supportsZombie: () => false };
  const { cast, lawn } = match(t, engine);
  lawn.econ.t = 25;
  assert.equal(await cast(1, airdrop), 'unsupported');
  assert.equal(lawn.econ.energy, 1);
  assert.equal(lawn.items.airdrop.flights.length, 0);
  engine.supportsZombie = type => type === 'lostcity';
  assert.equal(await cast(2, airdrop), null);
});

test('full-screen darkness removes an active plane and all its landing markers from the plant HUD', async t => {
  const engine = { gridRects: () => assert.fail('no visible flight') };
  const { lawn, game, cast } = match(t, engine);
  lawn.econ.t = 25;
  lawn.econ.energy = 3;
  await cast(1, airdrop);
  game.tick(1.2);
  await cast(2);
  let removed = false;
  const hud = Object.assign(Object.create(Hud.prototype), {
    overlay: { layers: { board: {}, effects: {} } }, engine,
    match: { state: { phase: 'running', world: world.id, side: 'plant' }, lawn },
    airdropCanvas: { remove() { removed = true; } },
  });
  hud.tickBoard();
  assert.ok(removed);
  assert.equal(hud.airdropCanvas, null);
  assert.equal(lawn.items.airdrop.flights.length, 1);
});

test('airdrop snapshots cannot invent duplicate or off-board targets, or revive old flights', () => {
  const cells = pickDropCells(() => 0);
  assert.deepEqual(cells, [[0, 2], [0, 3], [0, 4], [0, 5]]);
  const valid = { cells, age: .25 };
  const bad = [null, { cells, age: NaN }, { cells, age: FLIGHT_SECONDS }, { age: 0, cells: cells.slice(1) }];
  for (const cell of [null, [0, 2], [4, 1], [0, 6], [2, 2.5], [-1, 4], [5, 4]]) {
    bad.push({ cells: [...cells.slice(0, 3), cell], age: 1 });
  }
  assert.deepEqual(readFlights([...bad, valid], 10), [planFlight(9.75, cells)]);
  assert.deepEqual(readFlights([valid], NaN), []);
});

test('ten seconds of night have exactly two lightning bursts at 3 and 7 seconds', () => {
  for (const [age, expected] of [[-.1, null], [0, 0], [2.999, 0], [3, 1], [4.33, 1],
    [4 + 1/3, 0], [6.999, 0], [7, 2], [8.33, 2], [8 + 1/3, 0], [9.999, 0], [10, null]]) {
    assert.equal(nightStormFrame(age)?.flash ?? null, expected, 'age ' + age);
  }
});

test('the sky flashes over darkness, reveals the rainy scene and fades as in the 24 fps clip', () => {
  for (const start of [3, 7]) {
    const at = (i, reduced) => stormLight(nightStormFrame(start + i / 24), reduced);
    assert.ok(at(-1).black);
    assert.ok(at(0).tone > 230 && at(0).alpha === 255);
    assert.ok(at(3).black && at(4).tone > 240 && at(7).black);
    for (let i = 0; i < 8; i++) {
      assert.equal(at(i).visible, false);
      assert.equal(at(i, true).black, true);
    }
    assert.ok(at(8).visible && at(8).alpha > 150);
    assert.equal(at(10).alpha, 9);
    assert.ok(at(11).alpha > 240);
    assert.equal(at(11, true).alpha, 0);
    assert.equal(at(18).alpha, 0);
    assert.equal(at(27).tone, 0);
    assert.equal(at(27).alpha, 98);
    assert.equal(at(31).alpha, 224);
    assert.equal(at(32).black, true);
    for (const fps of [30, 60, 144]) {
      for (let i = 0; i < fps * 1.5; i++) {
        const light = at(i * 24 / fps);
        assert.ok(light.alpha >= 0 && light.alpha <= 255);
        assert.ok(light.tone >= 0 && light.tone <= 255);
      }
    }
  }
});

test('the plant lawn alone goes dark, freezes on pause and reconnect, and plays thunder once per flash', async t => {
  const sounds = [];
  const { game, packets, lawn, cast } = match(t, {
    playThunderSound() { sounds.push(lawn.time); },
  });
  assert.equal(await cast(1), 'locked');
  for (let i = 0; i < 20; i++) game.tick(1);
  assert.equal(await cast(2), 'energy');
  assert.ok(!lawn.items.nightStorm);
  for (let i = 0; i < 10; i++) game.tick(1);
  assert.equal(await cast(3), null); // An empty lawn is a valid target.
  assert.equal(lawn.items.nightStorm.frame.flash, 0);
  assert.equal(lawn.econ.energy, 0);
  assert.equal(lawn.econ.cooldownLeft(card.id), 20);
  const plant = game.add('plant', 'wallnut', 2, 3);
  game.tick(.5);
  await cast(3);
  assert.equal(lawn.econ.stats.itemsUsed, 1);
  lawn.onMessage({ k: M.PAUSE, paused: true });
  game.tick(3);
  lawn.onMessage({ k: M.PAUSE, paused: false });
  assert.equal(lawn.items.nightStorm.frame.age, .5);
  game.tick(2.5);
  assert.equal(lawn.items.nightStorm.frame.flash, 1);
  lawn.pause.setDisconnected(true);
  game.tick(9);
  lawn.pause.setDisconnected(false);
  lawn.onMessage({ k: M.RESYNC });
  assert.equal(lawn.items.nightStorm.frame.age, 3);
  for (let i = 1; i <= 70; i++) {
    game.tick(.1);
    game.interval();
    assert.equal(!!lawn.items.nightStorm?.frame.flash, i < 14 || (i >= 40 && i < 54), 'tick ' + i);
  }
  assert.equal(lawn.items.nightStorm, null);
  assert.deepEqual(sounds.map(time => Math.round(time)), [33, 37]);
  assert.equal(plant.getHealth().totalCurrent, 100);
  assert.equal(packets.some(p => p.k === M.ITEM), false);
  for (const p of packets.filter(p => p.k === M.SNAP)) {
    assert.deepEqual(p.sceneItems, {});
    assert.equal(p.sounds, undefined);
  }
});

test('the fallback follows the live canvas, preserves the pause menu and cleans up on exit', async t => {
  const previous = globalThis.document;
  t.after(() => { if (previous) globalThis.document = previous; else delete globalThis.document; });
  const children = new Set();
  const ctx = { clearRect() {}, fillRect() {}, beginPath() {}, moveTo() {}, lineTo() {}, stroke() {} };
  globalThis.document = { createElement: () => ({
    style: {}, setAttribute() {}, remove() { children.delete(this); },
    getContext() { ctx.canvas = this; return ctx; },
  }) };
  const bounds = { left: 8.5, top: 26, width: 1280, height: 720 };
  const engine = { canvas: () => ({ getBoundingClientRect: () => bounds }),
    gridRects: () => Array.from({ length: 5 }, (_, row) => Array.from({ length: 9 }, (_, col) => ({
      left: 210 + col * 80, right: 290 + col * 80, top: 90 + row * 96, bottom: 186 + row * 96,
    }))),
  };
  const { lawn, cast } = match(t, engine);
  const hud = Object.assign(Object.create(Hud.prototype), {
    overlay: { layers: { board: {}, effects: { appendChild: child => children.add(child) } } }, engine,
    match: { state: { phase: 'running', world: world.id, side: 'plant' }, lawn },
  });
  lawn.econ.t = 20;
  lawn.econ.energy = 2;
  await cast(1);
  hud.tickBoard();
  const view = hud.stormView;
  assert.match(view.style.cssText, /pointer-events:none;left:8.5px;top:26px;width:1280px;height:720px/);
  assert.equal(ctx.fillStyle, 'rgba(0,0,0,1)');
  lawn.tick({ paused: true, deltaSeconds: 3 });
  hud.tickBoard();
  assert.equal(lawn.items.nightStorm.frame.age, 0);
  assert.match(view.style.cssText, /left:210px;top:90px;width:720px;height:480px/);
  Object.assign(bounds, { width: 3440, height: 1440 });
  lawn.tick({ paused: false, deltaSeconds: 3.8 });
  hud.tickBoard();
  assert.equal(ctx.fillStyle, 'rgba(255,255,255,0)');
  assert.match(view.style.cssText, /width:3440px;height:1440px/);
  assert.ok(view.width <= 1920 && Math.abs(view.width / view.height - 3440 / 1440) < .01);
  assert.equal(children.size, 1);
  hud.match.state.peerLost = true;
  hud.tickBoard();
  assert.equal(ctx.fillStyle, 'rgba(0,0,0,1)');
  hud.match.state.peerLost = false;
  lawn.tick({ paused: false, deltaSeconds: 6.2 });
  hud.tickBoard();
  assert.equal(children.size, 0);
  assert.equal(hud.stormView, null);
});

class Color {
  constructor(r, g, b, a) { Object.assign(this, { r, g, b, a }); }
}

async function renderTargets() {
  const ui = { CameraLawn: { targetTexture: {} }, CameraCharacter: { targetTexture: {} } };
  const sprite = (camera, color) => ({ node: { activeInHierarchy: true }, enabled: true, color,
    spriteFrame: { texture: camera.targetTexture } });
  const ground = sprite(ui.CameraLawn, new Color(219, 247, 255, 230));
  const characters = sprite(ui.CameraCharacter, new Color(252, 210, 140, 255));
  const outputs = { LawnRTSprite: ground, CharacterRTSprite: characters };
  const cc = { director: {}, Color, Sprite: class {}, js: { getClassByName: () => ({ component: ui }) },
    find: () => ({ getComponent: () => outputs }) };
  const engine = createEngine({ unsafe: { engine: { getCc: () => cc } } });
  await engine.init();
  return { engine, cc, ui, ground, characters, outputs };
}

async function directLawn() {
  const { engine, cc, ui } = await renderTargets();
  ui.CameraLawn.targetTexture = ui.CameraCharacter.targetTexture = null;
  const lower = { activeInHierarchy: true, layer: 4 };
  const upper = { activeInHierarchy: true, layer: 256 };
  const menu = { name: 'PauseScreen', layer: upper.layer }, children = [lower, menu, upper];
  cc.Vec3 = class { constructor(x, y, z) { Object.assign(this, { x, y, z }); } };
  ui.CameraUIUpper = {
    enabledInHierarchy: true, camera: { width: 1280, height: 720 }, visibility: upper.layer,
    screenToWorld: p => new cc.Vec3(p.x / 2, p.y / 2, 0),
  };
  ui.setCardsSibling = (value, save) => {
    assert.equal(save, false);
    ui.CurrentCardsLayer = value;
    ui.CameraUIUpper.visibility = value === 2 ? 260 : 256;
  };
  lower.parent = upper.parent = {
    getComponent: () => ({ convertToNodeSpaceAR: p => ({ x: p.x - 320, y: p.y - 180 }) }),
    insertChild(node, index) { children.splice(index, 0, node); },
  };
  const pickup = { ...ui.CameraUIUpper, visibility: 64 };
  cc.find = path => ({ 'Canvas/UIInGameUpper': upper,
    'Canvas/CameraDroppings': { getComponent: () => pickup } })[path];
  const mask = { enabledInHierarchy: true, fills: 0, lines: 0,
    rect(...args) { this.bounds = args; }, clear() { this.bounds = null; this.lines = 0; },
    fill() { this.fills++; }, moveTo() {}, lineTo() { this.lines++; }, stroke() {} };
  cc.Graphics = cc.UITransform = class {};
  cc.Node = class {
    addComponent(name) { if (name === 'cc.Graphics') return mask; }
    destroy() { children.splice(children.indexOf(this), 1); }
  };
  return { engine, ui, mask, children, lower, upper, menu, pickup };
}

test('weather covers both render paths beneath cards, pickups and pause controls', async () => {
  const { engine, ui, mask, children, lower, upper, menu } = await directLawn();
  for (const texture of [null, {}]) {
    ui.CameraLawn.targetTexture = ui.CameraCharacter.targetTexture = texture;
    for (const layer of [0, 1, 2]) {
      ui.setCardsSibling(layer, false);
      const restore = engine.blackoutLawn();
      assert.equal(children[0].layer, upper.layer);
      assert.deepEqual(children.slice(1), [lower, menu, upper]);
      assert.equal(ui.CurrentCardsLayer, 2);
      assert.deepEqual(mask.bounds, [-321, -181, 642, 362]);
      assert.deepEqual(mask.fillColor, new Color(0, 0, 0, 255));
      restore.refresh(stormLight(nightStormFrame(3)));
      assert.deepEqual(mask.fillColor, new Color(243, 243, 243, 255));
      restore.refresh(stormLight(nightStormFrame(3.8)));
      assert.ok(mask.lines > 0);
      assert.equal(mask.bounds, null);
      restore();
      assert.equal(ui.CurrentCardsLayer, layer);
      assert.deepEqual(children, [lower, menu, upper]);
    }
  }
  mask.enabledInHierarchy = false;
  assert.equal(engine.blackoutLawn(), undefined);
  assert.deepEqual(children, [lower, menu, upper]);
});

test('the camera projection tracks fullscreen, DPI and aspect changes even while paused', async t => {
  const { engine, ui, mask, children, pickup } = await directLawn();
  const { lawn, cast } = match(t, engine);
  lawn.econ.t = 20;
  lawn.econ.energy = 2;
  await cast(1);
  const storm = lawn.items.nightStorm;
  lawn.tick({ paused: true, deltaSeconds: 4 });
  const render = () => storm.render(engine, stormLight(null));
  assert.ok(render());
  assert.equal(mask.fills, 1);
  assert.ok(render());
  assert.equal(mask.fills, 1);
  for (const [width, height] of [[1024,768], [1152,720], [1920,1080], [3440,1440], [3840,2160], [975,1212.5]]) {
    Object.assign(ui.CameraUIUpper.camera, { width, height });
    assert.ok(render());
    assert.deepEqual(mask.bounds, [-321, -181, Math.ceil(width / 2) + 2, Math.ceil(height / 2) + 2]);
  }
  ui.uiHidden = true;
  assert.ok(render());
  assert.equal(children[0].layer, pickup.visibility);
  pickup.enabledInHierarchy = false;
  assert.equal(render(), false);
  assert.equal(children.length, 3);
  ui.uiHidden = false;
  assert.ok(render());
  ui.CameraUIUpper.camera.width = 0;
  assert.equal(render(), false);
  assert.equal(storm.frame.age, 0);
  assert.equal(children.length, 3);
});

test('changing side or ending a match removes the native layer without waiting for a game tick', async t => {
  const { engine, ui, children } = await directLawn();
  ui.setCardsSibling(1, false);
  const { lawn, cast } = match(t, engine);
  const state = { phase: 'running', side: 'plant', world: world.id };
  const hud = Object.assign(Object.create(Hud.prototype), {
    overlay: { layers: { board: {}, effects: {} } }, engine: { blackoutLawn: engine.blackoutLawn, isPaused: () => true },
    match: { state, lawn },
  });
  lawn.econ.t = 20;
  lawn.econ.energy = 2;
  await cast(1);
  hud.tickBoard();
  assert.equal(children.length, 4);
  state.side = 'zombie';
  hud.tickBoard();
  assert.equal(children.length, 3);
  assert.equal(ui.CurrentCardsLayer, 1);
  state.side = 'plant';
  hud.tickBoard();
  state.phase = 'ended';
  hud.tickBoard();
  assert.equal(children.length, 3);
});

test('recasting and leaving a dark lawn restore both camera tints and preserve each alpha', async t => {
  const { engine, ground, characters } = await renderTargets();
  const originals = [ground.color, characters.color];
  const { game, lawn, cast } = match(t, { blackoutLawn: engine.blackoutLawn });
  lawn.econ.t = 20;
  lawn.econ.energy = 4;
  await cast(1);
  assert.equal(lawn.items.nightStorm.render(engine, stormLight(null)), true);
  assert.deepEqual(ground.color, new Color(0, 0, 0, 230));
  assert.deepEqual(characters.color, new Color(0, 0, 0, 255));
  lawn.items.nightStorm.restore();
  for (let i = 0; i < 3; i++) game.tick(1);
  game.tick(.4);
  assert.deepEqual([ground.color, characters.color], originals);
  assert.equal(lawn.items.nightStorm.frame.flash, 1);
  assert.equal(lawn.items.nightStorm.render(engine, stormLight(null)), true);
  game.tick(.6);
  for (let i = 0; i < 6; i++) game.tick(1);
  assert.equal(lawn.items.nightStorm, null);
  assert.equal(lawn.econ.cooldownLeft(card.id), 10);
  assert.deepEqual([ground.color, characters.color], originals);
  for (let i = 0; i < 10; i++) game.tick(1);
  assert.equal(await cast(2), null);
  assert.deepEqual([ground.color, characters.color], originals);
  assert.equal(lawn.econ.energy, 0);
  assert.equal(lawn.items.nightStorm.frame.age, 0);
  game.tick(5.7);
  assert.equal(lawn.items.nightStorm.render(engine, stormLight(null)), true);
  assert.deepEqual([ground.color.b, characters.color.b], [0, 0]);
  lawn.stop();
  assert.equal(lawn.items.nightStorm, null);
  assert.deepEqual([ground.color, characters.color], originals);
});

test('incomplete or unwritable render targets fall back without leaving a partial tint', async () => {
  const { engine, ui, cc, ground, characters, outputs } = await renderTargets();
  const original = ground.color, tint = characters.color;
  ui.CameraCharacter.targetTexture = null;
  assert.equal(engine.blackoutLawn(), undefined);
  ui.CameraCharacter.targetTexture = characters.spriteFrame.texture;
  delete outputs.CharacterRTSprite;
  assert.equal(engine.blackoutLawn(), undefined);
  outputs.CharacterRTSprite = characters;
  characters.color = null;
  assert.equal(engine.blackoutLawn(), undefined);
  characters.color = tint;
  characters.enabled = false;
  assert.equal(engine.blackoutLawn(), undefined);
  characters.enabled = true;
  assert.equal(ground.color, original);
  Object.freeze(characters);
  assert.equal(engine.blackoutLawn(), undefined);
  assert.deepEqual(ground.color, original);
  assert.equal(characters.color, tint);
  delete cc.find;
  delete cc.director;
  assert.equal(engine.blackoutLawn(), undefined);
});

test('camera texture lookup and cleanup tolerate a missing controller or a destroyed sprite', async () => {
  const { engine, cc, ground, characters } = await renderTargets();
  delete cc.find;
  cc.director.getScene = () => ({ getComponentsInChildren: () => [characters, ground] });
  const restore = engine.blackoutLawn();
  assert.deepEqual([ground.color.r, characters.color.r], [0, 0]);
  ground.color = null;
  characters.color.a = 176;
  restore();
  assert.equal(ground.color, null);
  assert.deepEqual(characters.color, new Color(252, 210, 140, 176));
});

test('a missing Sprite class skips the scene lookup for both projection and blackout', async t => {
  const { engine, cc, ui } = await renderTargets();
  delete cc.find;
  delete cc.Sprite;
  cc.Vec3 = class {};
  ui.CameraLawn.camera = { width: 1280, height: 720 };
  let calls = 0;
  cc.director.getScene = () => ({ getComponentsInChildren() { calls++; throw Error('invalid component'); } });
  const previous = globalThis.document;
  t.after(() => { if (previous) globalThis.document = previous; else delete globalThis.document; });
  globalThis.document = { getElementById: () => ({ getBoundingClientRect: () => ({ width: 1280, height: 720 }) }) };
  assert.equal(engine.projection(), null);
  assert.equal(engine.blackoutLawn(), undefined);
  assert.equal(calls, 0);
});

test('the zombie HUD cannot render a storm, even with a stale plant lawn', () => {
  let removed = false;
  const hud = Object.assign(Object.create(Hud.prototype), {
    overlay: { layers: { board: {}, effects: {} } }, engine: { isPaused: () => true },
    match: { state: { phase: 'running', world: world.id, side: 'zombie' },
      lawn: { items: { nightStorm: { frame: nightStormFrame(.4) } } } },
    stormView: { remove() { removed = true; } },
  });
  hud.tickBoard();
  assert.equal(removed, true);
  assert.equal(hud.stormView, null);
});
