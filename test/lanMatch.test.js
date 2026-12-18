import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import WebSocket from 'ws';
import { startHelper } from '../helper/src/index.js';
import { Referee } from '../helper/src/referee.js';
import { fakeRelay } from './fakeRelay.js';
import { HelperClient } from '../mod/src/net/helperClient.js';
import { LobbySession } from '../mod/src/net/session.js';
import { MatchController } from '../mod/src/game/match.js';
import { Hud } from '../mod/src/ui/hud.js';
import { buildTables, DATA_FILES } from '../mod/src/data/tables.js';
import { fakeGame, fakeEngine } from './fakeGame.js';

const tables = buildTables(Object.fromEntries(Object.entries(DATA_FILES).map(([key, file]) =>
  [key, fs.readFileSync(new URL('../mod/' + file, import.meta.url), 'utf8')])));

async function until(predicate, description) {
  const start = performance.now();
  while (!predicate()) {
    if (performance.now() - start > 5000) assert.fail('Timed out waiting for ' + description);
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}

async function player(t, modPort, peerPort, options = {}) {
  const helper = startHelper({ modPort, peerPort, discoveryPort: 47961, quiet: true, ...options });
  await helper.ready;
  const link = new HelperClient({ url: 'ws://127.0.0.1:' + modPort, WebSocketImpl: WebSocket });
  const session = new LobbySession(link, { name: String(modPort), dataHash: 'same', getWorld: tables.world });
  const game = fakeGame();
  let loaded;
  const ctx = { ...game.ctx, levels: { onLevelLoaded(fn) { loaded = fn; return () => {}; } } };
  const engine = { ...fakeEngine(), async startCustomLevel() { loaded(); return { ok: true }; } };
  const match = new MatchController({ ctx, engine, session, tables, log() {} });
  t.after(async () => {
    match.dispose();
    session.dispose();
    link.close();
    await helper.close();
  });
  link.connect();
  await until(() => link.status === 'online', 'helper connection');
  return { helper, game, session, match };
}

test('real helper sockets, swapped sides, placement, reconnect, death and confirmed result', async t => {
  const host = await player(t, 47960, 47962);
  const guest = await player(t, 47970, 47972);
  host.session.hostRoom('test');
  await until(() => host.session.room.hosting, 'room');
  guest.session.joinRoom({ address: '127.0.0.1', port: 47962 });
  await until(() => host.session.room.hello && guest.session.room?.hello, 'hello');
  host.session.swapSides();
  await until(() => guest.session.mySide === 'plant', 'side swap');
  host.session.setReady(true);
  guest.session.setReady(true);
  await until(() => host.session.canChooseWorld, 'world selection');
  host.session.confirmWorld();
  await until(() => guest.match.lawn && host.match.replica, 'both levels');
  guest.game.setState({ running: true });
  await until(() => host.match.replica.running && guest.match.lawn.ready, 'referee begin');
  const card = tables.world('egypt').zombies.find(z => z.id === 'mummy');
  assert.equal((await host.match.place(card, 1, 8)).ok, true);
  await until(() => { host.game.tick(.2); return host.game.find('zombie').length === 1; }, 'mirror spawn');
  assert.equal(guest.game.find('zombie').length, 1);

  let resumed = false;
  host.session.on('peerBack', () => { resumed = true; });
  guest.helper.lan.peer.terminate();
  await until(() => resumed && !guest.match.state.peerLost && !host.match.replica.waitingForBaseline, 'reconnect baseline');
  assert.equal(host.game.spawned.length, 1);
  guest.game.kill(guest.game.find('zombie')[0].id);
  await until(() => { host.game.tick(.2); return !host.game.find('zombie').length; }, 'confirmed death');
  assert.equal(host.match.replica.retired.size, 1);
  guest.match.surrender();
  await until(() => host.match.state.resultConfirmed && guest.match.state.resultConfirmed, 'verdict');
  assert.equal(host.match.state.result.stats.brainsSpent, card.cost);
  assert.equal(guest.match.state.result.stats.brainsSpent, undefined);
  assert.equal(guest.session.room.result.stats.brainsSpent, undefined);
  assert.equal(guest.match.state.econ.brains, undefined);
  assert.equal(guest.match.state.result.winner, host.match.state.result.winner);
  assert.equal(host.match.state.result.stats.zombiesPlaced, 1);
  assert.equal(host.match.state.result.winner, 'zombie');
});

test('internet invitation connects two helpers, hides wallets and reconnects with the same invitation', async t => {
  const relay = await fakeRelay(t);
  const host = await player(t, 47960, 47962, relay);
  const guest = await player(t, 47970, 47972, relay);
  let connections = 0;
  host.helper.lan.on('peer-open', () => { connections++; });
  host.session.hostRoom('private', 'internet');
  await until(() => host.session.room?.hosting?.invite, 'invitation');
  const { invite } = host.session.room.hosting;
  assert.equal(host.helper.lan.server, null);
  assert.equal(host.helper.lan.announceTimer, null);
  assert.equal(host.session.room.hosting.addresses, undefined);
  guest.session.joinRoom({ transport: 'internet', address: invite });
  await until(() => host.session.room.hello && guest.session.room?.hello, 'internet hello');
  assert.equal(guest.session.room.hosting, null);
  host.session.setReady(true);
  guest.session.setReady(true);
  await until(() => host.session.canChooseWorld, 'world selection');
  host.session.confirmWorld();
  await until(() => host.match.lawn && guest.match.replica, 'levels');
  host.game.setState({ running: true });
  await until(() => guest.match.replica.running && host.match.lawn.ready, 'referee');
  const card = tables.world('egypt').zombies.find(z => z.id === 'mummy');
  assert.equal((await guest.match.place(card, 1, 8)).ok, true);
  assert.equal(guest.match.state.econ.sun, undefined);
  assert.ok(guest.match.state.econ.brains < 150);
  guest.helper.lan.peer.terminate();
  await until(() => connections > 1 && host.session.room.hello && guest.session.room.hello &&
    !guest.match.replica.waitingForBaseline && !host.match.state.peerLost, 'internet reconnect');
  assert.deepEqual(Object.keys(host.match.state.econ).sort(), ['t', 'testMode', 'timeLeft']);
  host.match.surrender();
  await until(() => guest.match.state.resultConfirmed && host.match.state.resultConfirmed, 'verdict');
  assert.equal(host.match.state.result.stats.brainsSpent, undefined);
  assert.equal(guest.match.state.result.stats.brainsSpent, card.cost);
  host.session.leave();
  await until(() => !host.helper.lan.invite && !relay.channels.size, 'temporary room removal');
  assert.equal(new Set(relay.paths).size, 2);
  assert.ok(!relay.paths.join('').includes(invite.slice(5)));
  const bytes = Buffer.concat(relay.chunks);
  assert.ok(bytes.length > 200);
  for (const plain of ['private', 'brainsSpent', invite.slice(5), 'placeZombie']) assert.equal(bytes.includes(plain), false);
});

test('modern skills cross the helper sockets, including both portal clicks and the rift summon', async t => {
  const host = await player(t, 47960, 47962);
  const guest = await player(t, 47970, 47972);
  host.session.hostRoom('modern');
  await until(() => host.session.room.hosting, 'room');
  guest.session.joinRoom({ address: '127.0.0.1', port: 47962 });
  await until(() => host.session.room.hello && guest.session.room?.hello, 'hello');
  host.session.setReady(true);
  guest.session.setReady(true);
  await until(() => host.session.canChooseWorld, 'world selection');
  host.session.selectWorld('modern');
  host.session.setTestMode(true);
  host.session.confirmWorld();
  await until(() => guest.match.replica && host.match.lawn, 'modern levels');
  host.game.setState({ running: true });
  await until(() => guest.match.replica.running && host.match.lawn.ready, 'modern begin');
  const [rift, portal] = tables.world('modern').items;
  const hud = Object.assign(Object.create(Hud.prototype), {
    match: guest.match, tables, update() {}, overlay: { toast: message => assert.fail(message) },
    engine: { screenToCell: (col, lane) => ({ laneIndex: lane, columnIndex: col }) },
  });
  guest.match.useItem(portal);
  await hud.click(4, 0, []);
  assert.equal(guest.match.selectedId, 'portal');
  assert.match(hud.barHtml(guest.match.state.econ), /放 B 门/);
  await hud.click(1, 3, []);
  assert.equal(guest.match.selectedId, null);
  host.match.lawn.items.random = () => 0;
  guest.match.useItem(rift);
  const mirror = guest.match.replica;
  await until(() => { guest.game.tick(.2); return mirror.modern?.rifts.length; }, 'rift and paired gates');
  assert.deepEqual(mirror.modern.portals, [{ group: 1, a: [0, 4], b: [3, 1], left: 30 }]);
  host.game.tick(6);
  await until(() => { guest.game.tick(.2); return guest.game.find('zombie', 'mummy').length; }, 'cross-world summon');
  host.game.tick(.1);
  host.game.interval();
  await until(() => { guest.game.tick(.2); return guest.game.find('zombie')[0]?.lane === 3; }, 'portal transport');
  assert.equal(guest.game.find('zombie')[0].col, 1);
  assert.equal(guest.game.spawned.length, 1);
  for (let i = 0; i < 2; i++) assert.equal((await guest.match.place(rift)).ok, true);
  await until(() => { guest.game.tick(.2); return mirror.modern?.rifts.length === 3; }, 'three simultaneous rifts');
  assert.equal((await guest.match.place(rift)).reason, 'rift-limit');
  guest.match.surrender();
  await until(() => host.match.state.resultConfirmed && guest.match.state.resultConfirmed, 'modern verdict');
  assert.equal(host.match.state.result.stats.itemsUsed, 4);
});

test('Kongfu helper peers share rack rolls, pickup, a single hole and the new plant column', async t => {
  const host = await player(t, 47960, 47962);
  const guest = await player(t, 47970, 47972);
  host.session.hostRoom('kongfu');
  await until(() => host.session.room.hosting, 'room');
  guest.session.joinRoom({ address: '127.0.0.1', port: 47962 });
  await until(() => host.session.room.hello && guest.session.room?.hello, 'hello');
  host.session.setReady(true);
  guest.session.setReady(true);
  await until(() => host.session.canChooseWorld, 'world selection');
  host.session.selectWorld('kongfu');
  host.session.setTestMode(true);
  host.session.confirmWorld();
  await until(() => guest.match.replica && host.match.lawn, 'Kongfu levels');
  const casts = [];
  Object.assign(host.match.engine, {
    canPlaceWeaponRack: () => true,
    spawnWeaponRack: (lane, col, type) => host.game.add('tomb', type, lane, col),
    placeChiHole(replica = false) { casts.push(replica); return true; },
  });
  Object.assign(guest.match.engine, {
    placeChiHole(replica) { casts.push(replica); return true; },
    moveChiPlant(id, e) { guest.game.ents.get(id).col = e.col; },
  });
  host.game.setState({ running: true });
  await until(() => guest.match.replica.running && host.match.lawn.ready, 'Kongfu begin');
  const [hole, rack] = tables.world('kongfu').items;
  const plant = host.game.add('plant', 'sunflower', 2, 1);
  host.match.lawn.items.random = () => 0;
  guest.match.useItem(rack);
  await until(() => { guest.game.tick(.2); return guest.game.find('tomb').length === 3; }, 'rack placements');
  assert.deepEqual(guest.game.find('tomb').map(e => [e.codename, e.col]),
    [4, 5, 6].map(col => ['kongfu_rack_torch', col]));
  host.game.kill(host.game.find('tomb')[0].id);
  guest.match.useItem(hole);
  await until(() => { guest.game.tick(.2); return casts.length === 2; }, 'both hole effects');
  plant.moveToCell(2, 3);
  host.game.interval();
  await until(() => { guest.game.tick(.2); return guest.game.find('plant')[0]?.col === 3; }, 'pull');
  assert.equal(guest.game.find('tomb').length, 2);
  assert.deepEqual(casts, [false, true]);
  guest.match.surrender();
  await until(() => host.match.state.resultConfirmed && guest.match.state.resultConfirmed, 'Kongfu verdict');
  assert.equal(host.match.state.result.stats.itemsUsed, 2);
});

test('a failed START creates no ticking referee and releases the failed match', async t => {
  const host = await player(t, 47960, 47962);
  const clock = t.mock.method(Referee.prototype, 'startClock');
  host.session.hostRoom('test');
  await until(() => host.session.room.hosting, 'room');
  // Simulate the socket disappearing just before the host sends START.
  Object.assign(host.session.room, { phase: 'world', world: 'egypt', peer: true, hello: true });
  host.session.confirmWorld();
  await until(() => host.session.room.phase === 'room', 'failed start rollback');
  assert.equal(clock.mock.callCount(), 0);
  assert.equal(host.session.room.matchId, null);
  assert.equal(host.match.active, false);
});

test('the local host can quit a level while the guest socket is absent', async t => {
  const host = await player(t, 47960, 47962);
  const guest = await player(t, 47970, 47972);
  host.session.hostRoom('test');
  await until(() => host.session.room.hosting, 'room');
  guest.session.joinRoom({ address: '127.0.0.1', port: 47962 });
  await until(() => host.session.room.hello && guest.session.room?.hello, 'hello');
  host.session.setReady(true);
  guest.session.setReady(true);
  await until(() => host.session.canChooseWorld, 'world selection');
  host.session.confirmWorld();
  await until(() => guest.match.replica && host.match.lawn, 'levels');
  guest.session.lastJoin = null;
  guest.helper.lan.peer.terminate();
  await until(() => host.match.state.peerLost, 'disconnect');
  Object.assign(host.match.engine, { cc: {}, sceneName: () => 'map' });
  host.match.checkLeftLevel();
  await until(() => host.match.state.resultConfirmed, 'local verdict');
  assert.equal(host.match.state.result.reason, 'left');
  assert.equal(host.match.state.result.winner, 'zombie');
});
