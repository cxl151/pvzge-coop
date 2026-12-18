import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import WebSocket from 'ws';
import { startHelper } from '../helper/src/index.js';
import { HelperClient } from '../mod/src/net/helperClient.js';
import { createFileBridgeSocketClass, BRIDGE_DIR } from '../mod/src/net/fileBridge.js';
import { buildTables, DATA_FILES } from '../mod/src/data/tables.js';
import { M } from '../shared/protocol.js';

const tables = buildTables(Object.fromEntries(Object.entries(DATA_FILES).map(([key, file]) =>
  [key, fs.readFileSync(new URL('../mod/' + file, import.meta.url), 'utf8')])));

// Stand-in for the Tauri FS plugin (same call shapes as @tauri-apps/plugin-fs v2), rooted at a temp "AppData".
function fakeTauriFs(root) {
  const abs = p => path.join(root, p);
  return {
    BaseDirectory: { AppData: 14 },
    mkdir: (p, o) => fsp.mkdir(abs(p), { recursive: !!o?.recursive }),
    writeTextFile: (p, data, o) => (o?.append ? fsp.appendFile(abs(p), data) : fsp.writeFile(abs(p), data)),
    open: async p => {
      const h = await fsp.open(abs(p), 'r');
      let pos = 0;
      return {
        read: async buf => { const { bytesRead } = await h.read(buf, 0, buf.length, pos); pos += bytesRead; return bytesRead || null; },
        close: () => h.close(),
      };
    },
  };
}

const waitFor = (emitter, type, pred = () => true, ms = 8000) => new Promise((resolve, reject) => {
  const t = setTimeout(() => { off(); reject(new Error('timeout waiting for ' + type)); }, ms);
  const off = emitter.on(type, (...a) => { if (pred(...a)) { clearTimeout(t); off(); resolve(a[0]); } });
});

test('mod <-> helper over the file bridge, relayed to a websocket peer', async t => {
  const appData = fs.mkdtempSync(path.join(os.tmpdir(), 'pvp-bridge-'));
  const bridgeDir = path.join(appData, ...BRIDGE_DIR.split('/'));
  const a = startHelper({ modPort: 47930, peerPort: 47932, discoveryPort: 47931, quiet: true, bridge: true, bridgeDir });
  const b = startHelper({ modPort: 47940, peerPort: 47942, discoveryPort: 47931, quiet: true, bridge: false });
  const game = new HelperClient({ name: '游戏', url: 'file-bridge', WebSocketImpl: createFileBridgeSocketClass(fakeTauriFs(appData)) });
  const bot = new HelperClient({ name: 'Bot', url: 'ws://127.0.0.1:47940/', WebSocketImpl: WebSocket });
  t.after(async () => {
    game.close(); bot.close();
    await a.close(); await b.close();
    fs.rmSync(appData, { recursive: true, force: true });
  });
  await Promise.all([a.ready, b.ready]);

  const online = waitFor(game, 'status', s => s === 'online');
  game.connect();
  await online;
  assert.ok(fs.existsSync(path.join(bridgeDir, 'to-helper.jsonl')));
  const status = await (await fetch('http://127.0.0.1:47930/status')).json();
  assert.equal(status.modLink, 'file');

  const botOnline = waitFor(bot, 'status', s => s === 'online');
  bot.connect();
  await botOnline;

  // The game hosts through the bridge. Join directly so multicast delivery is independent.
  const hosting = waitFor(game, 'hosting');
  game.host('文件桥房间');
  const { port } = await hosting;
  assert.equal(port, 47932);
  const gameOpen = waitFor(game, 'peerOpen');
  bot.join('127.0.0.1', port);
  assert.equal((await gameOpen).role, 'host');

  // messages both ways, order preserved through the mailbox
  const got = [];
  const done = new Promise(resolve => game.on('peer', d => { got.push(d.n); if (got.length === 20) resolve(); }));
  for (let n = 0; n < 20; n++) bot.sendPeer({ k: 'ping', n });
  await done;
  assert.deepEqual(got, [...Array(20).keys()]);
  const back = [];
  const doneBack = new Promise(resolve => bot.on('peer', d => { back.push(d.n); if (back.length === 20) resolve(); }));
  for (let n = 0; n < 20; n++) game.sendPeer({ k: 'pong', n });
  await doneBack;
  assert.deepEqual(back, [...Array(20).keys()]);

  for (const hostSide of ['plant', 'zombie']) {
    const matchId = 'match-' + hostSide;
    const [plant, zombie] = hostSide === 'plant' ? [game, bot] : [bot, game];
    const send = (link, k, data) => link.sendPeer({ k, matchId, ...data });
    const receive = (link, k) => waitFor(link, 'peer', p => p.matchId === matchId && p.k === k);
    const both = k => Promise.all([receive(plant, k), receive(zombie, k)]);
    const started = receive(bot, M.START);
    game.sendPeer({ k: M.START, matchId, hostSide, world: 'egypt' }, tables.world('egypt'));
    assert.equal((await started).world, 'egypt');
    const begin = both(M.BEGIN);
    send(plant, M.NATIVE, { event: 'ready' });
    send(zombie, M.LOADOUT, { zombies: ['mummy'] });
    const [p, z] = await begin;
    assert.deepEqual(p.econ, { t: 0, testMode: false, timeLeft: 480 });
    assert.equal(z.econ.brains, 150);
    assert.equal(z.econ.rate, 9);
    const cmd = { seq: 1, op: 'placeZombie', id: 'mummy', lane: 0, col: 8 };
    const execute = receive(plant, M.EXECUTE);
    send(plant, M.END, { winner: 'plant' }); // neither client can issue a verdict
    send(zombie, M.EXECUTE, { seq: 99 });
    send(zombie, M.CMD, cmd);
    assert.equal((await execute).seq, 1);
    const ack = receive(zombie, M.ACK);
    send(plant, M.EXECUTED, { seq: 1, ok: true });
    const paid = await ack;
    // The referee clock keeps advancing during the file-bridge round trip.
    assert.ok(Math.abs(paid.econ.brains - Math.floor(100 + paid.econ.t * 9)) <= 1);
    assert.ok(paid.econ.cd.mummy > 0 && paid.econ.cd.mummy <= 3.8);
    const packets = [];
    const off = zombie.on('peer', packet => packets.push(packet));
    const death = both(M.REMOVED);
    const last = waitFor(zombie, 'peer', msg => msg.k === M.SNAP && msg.ents.length === 0);
    const e = ['z:1', 'zombie', 'mummy', 0, 7, 540, 30, 6.75];
    const projectiles = [[21, 'pea', 0, 5.4, .3, 0, .42, .42, 'Idle']];
    const sounds = [[1, 'd552833f-d03f-4f93-8377-c7ff7fbfcba4', .8, 1]];
    const fog = [[0, 7, null, true], [0, 8, null]];
    const snap = (frame, baseline = false) => send(plant, M.SNAP, { frame, at: 999,
      baseline, econ: { brains: 999 }, ents: [e], projectiles, sounds, sceneItems: { fog }, scannedPlants: true });
    snap(1, true);
    snap(2);
    snap(3);
    send(plant, M.NATIVE, { event: 'death', frame: 4, id: 'z:1', position: [0, 6.72], flags: [false, null, true] });
    snap(5);
    snap(6);
    const [left, right] = await death;
    assert.deepEqual(left, right);
    assert.deepEqual(left.position, [0, 6.72]);
    const final = await last;
    assert.deepEqual(final.projectiles, projectiles);
    assert.deepEqual(final.sounds, sounds);
    assert.deepEqual(final.sceneItems.fog, fog);
    assert.equal(final.scannedPlants, true);
    assert.ok(final.at < 10 && final.econ.brains < 150);
    assert.deepEqual(final.deaths[0].flags, left.flags);
    const end = both(M.END);
    send(plant, M.CMD, { op: 'surrender' });
    const [aEnd, bEnd] = await end;
    off();
    assert.equal(aEnd.stats.brainsSpent, undefined);
    assert.equal(bEnd.stats.brainsSpent, 50);
    assert.equal(aEnd.winner, bEnd.winner);
    assert.equal(aEnd.winner, 'zombie');
    assert.equal(aEnd.stats.zombiesPlaced, 1);
    if (hostSide === 'plant') {
      assert.deepEqual(packets.map(packet => packet.k), ['snap', 'snap', 'removed', 'snap', 'end']);
      assert.deepEqual(packets.slice(0, 4).map(packet => packet.frame), [1, 2, 3, 4]);
    }
  }
});

test('file bridge socket gives up when no helper answers', async t => {
  const appData = fs.mkdtempSync(path.join(os.tmpdir(), 'pvp-bridge-'));
  t.after(() => fs.rmSync(appData, { recursive: true, force: true }));
  const Socket = createFileBridgeSocketClass(fakeTauriFs(appData), { timeoutMs: 300, pollMs: 20 });
  const s = new Socket();
  const events = [];
  s.onopen = () => events.push('open');
  await new Promise(resolve => { s.onclose = () => { events.push('close'); resolve(); }; });
  assert.deepEqual(events, ['open', 'close']);
});
