import { test } from 'node:test';
import assert from 'node:assert/strict';
import WebSocket from 'ws';
import dgram from 'node:dgram';
import { EventEmitter } from 'node:events';
import { parseJoinAddress } from '../mod/src/ui/app.js';
import { startHelper, originAllowed } from '../helper/src/index.js';
import { LanTransport, localIPv4 } from '../helper/src/lan.js';
import { C, MULTICAST_GROUP, PROTOCOL_VERSION } from '../shared/protocol.js';

test('direct join accepts a custom port and bracketed IPv6 and rejects malformed input', () => {
  assert.deepEqual(parseJoinAddress(' 172.20.10.3:47900 '), { address: '172.20.10.3', port: 47900 });
  assert.deepEqual(parseJoinAddress('[2001:db8::1]:47802'), { address: '[2001:db8::1]', port: 47802 });
  assert.deepEqual(parseJoinAddress('localhost'), { address: 'localhost', port: undefined });
  for (const s of ['::1', '[::1]:', 'host:0', 'host:65536', 'host:nan', '[z:1]', 'ws://x']) {
    assert.equal(parseJoinAddress(s), null);
  }
});

test('UDP bind failures fall back silently and address changes remain visible', async t => {
  const socket = Object.assign(new EventEmitter(), {
    bind() { this.emit('error', new Error('port occupied')); }, close() {},
  });
  t.mock.method(dgram, 'createSocket', () => socket);
  const lan = new LanTransport();
  const errors = [], updates = [];
  lan.on('error', e => errors.push(e));
  lan.on('addresses', list => updates.push(list));
  await lan.startDiscovery();
  assert.equal(lan.udp, null);
  assert.deepEqual(errors, []);
  lan.interfaces = [{ address: 'obsolete' }];
  lan.room = { id: 'room' };
  lan.announce();
  assert.deepEqual(updates.at(-1), localIPv4().map(i => i.address));
  lan.room = null;
  lan.interfaces = [{ address: 'obsolete' }];
  lan.discover();
  assert.ok(!lan.interfaces.some(i => i.address === 'obsolete'));
  await lan.close();
});

test('closing during an asynchronous UDP bind never installs another discovery timer', async t => {
  let bound, closed = 0;
  const socket = Object.assign(new EventEmitter(), {
    bind(port, done) { bound = done; }, close() { closed++; },
  });
  t.mock.method(dgram, 'createSocket', () => socket);
  const lan = new LanTransport();
  const opening = lan.startDiscovery();
  const closing = lan.close();
  bound();
  await Promise.all([opening, closing]);
  assert.equal(closed, 1);
  assert.equal(lan.timers.length, 0);
  assert.equal(lan.udp, null);
});

test('hotspot discovery goes out on Wi-Fi as well as the default adapter, and receives a unicast answer', () => {
  const iface = (address, netmask) => [{ family: 'IPv4', address, netmask }];
  const adapters = localIPv4({
    'vEthernet (WSL)': iface('172.18.0.1', '255.255.240.0'),
    'Wi-Fi': iface('172.20.10.3', '255.255.255.240'),
    loopback: [{ family: 'IPv4', address: '127.0.0.1', internal: true }],
  });
  assert.deepEqual(adapters.map(i => i.address), ['172.20.10.3', '172.18.0.1']);
  const guest = new LanTransport(), host = new LanTransport();
  guest.interfaces = adapters;
  guest.refreshInterfaces = () => {};
  const searches = [], replies = [];
  let nic;
  guest.udp = {
    setMulticastInterface: address => { nic = address; },
    send: (buf, port, dest, done) => { searches.push({ buf, port, dest, nic }); done(); },
  };
  host.udp = { send: (buf, port, dest) => replies.push({ buf, port, dest }) };
  host.room = { id: 'room', name: '同一热点' };
  guest.discover();
  assert.deepEqual(searches.filter(s => s.dest === MULTICAST_GROUP).map(s => s.nic), adapters.map(i => i.address));
  const query = searches.find(s => s.dest === '172.20.10.15');
  host.onDatagram(query.buf, { address: '172.20.10.3', port: query.port });
  assert.equal(replies.length, 1);
  assert.equal(replies[0].dest, '172.20.10.3');
  for (const address of ['172.18.0.2', '172.20.10.2', '172.18.0.2']) guest.onDatagram(replies[0].buf, { address });
  assert.deepEqual(guest.listRooms().map(r => [r.address, r.port]), [['172.20.10.2', host.peerPort]]);
});

function modClient(port) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/`);
  const inbox = [];
  const waiters = [];
  ws.on('message', raw => {
    const msg = JSON.parse(raw.toString());
    inbox.push(msg);
    for (const w of [...waiters]) if (w.pred(msg)) { waiters.splice(waiters.indexOf(w), 1); w.resolve(msg); }
  });
  return {
    ws,
    open: new Promise(r => ws.once('open', r)),
    send: msg => ws.send(JSON.stringify(msg)),
    waitFor(pred, ms = 6000) {
      const hit = inbox.find(pred);
      if (hit) { inbox.splice(inbox.indexOf(hit), 1); return Promise.resolve(hit); }
      return new Promise((resolve, reject) => {
        const w = { pred, resolve };
        waiters.push(w);
        setTimeout(() => { if (waiters.includes(w)) { waiters.splice(waiters.indexOf(w), 1); reject(new Error('timeout waiting')); } }, ms);
      });
    },
  };
}

test('embedded helpers never watch the game mailbox unless asked', async () => {
  const h = startHelper({ modPort: 47950, peerPort: 47952, discoveryPort: 47951, quiet: true });
  await h.ready;
  const status = await (await fetch('http://127.0.0.1:47950/status')).json();
  assert.equal(status.bridgeDir, null);
  const duplicate = startHelper({ modPort: 47950, bridge: true, quiet: true });
  await assert.rejects(duplicate.ready, { code: 'EADDRINUSE' });
  await duplicate.close();
  await h.close();
});

test('direct joining and hosting still work with discovery unavailable', async t => {
  const host = new LanTransport({ peerPort: 47982 });
  const guest = new LanTransport();
  t.after(async () => { await guest.close(); await host.close(); });
  host.bindDiscovery = async () => { throw new Error('UDP unavailable'); };
  const room = await host.host({ name: 'IP only' });
  await guest.join({ address: '127.0.0.1', port: room.port });
  assert.equal(host.peerRole, 'host');
  assert.equal(guest.peerRole, 'guest');
});

test('origin filter accepts the game and rejects other sites', () => {
  assert.equal(originAllowed(undefined), true);
  assert.equal(originAllowed('tauri://localhost'), true);
  assert.equal(originAllowed('http://tauri.localhost'), true);
  assert.equal(originAllowed('https://play.pvzge.com'), true);
  assert.equal(originAllowed('https://evil.example'), false);
  assert.equal(originAllowed('https://evil.example', ['https://evil.example']), true);
});

test('the helper refuses room commands from a protocol 3 mod', async t => {
  const helper = startHelper({ modPort: 47990, peerPort: 47992, discoveryPort: 47991, quiet: true });
  t.after(() => helper.close());
  await helper.ready;
  const mod = modClient(47990);
  await mod.open;
  mod.send({ t: C.HELLO, protocol: 3 });
  const welcome = await mod.waitFor(m => m.t === C.WELCOME);
  assert.equal(welcome.protocol, PROTOCOL_VERSION);
  mod.send({ t: C.HOST, transport: 'lan', room: { name: 'old' } });
  const result = await mod.waitFor(m => m.t === C.ERROR || m.t === C.HOSTING);
  assert.equal(result.code, 'protocol');
});

test('two helpers discover each other, connect and relay both ways', async t => {
  const discoveryPort = 47911;
  const a = startHelper({ modPort: 47910, peerPort: 47912, discoveryPort, quiet: true, dumpDir: 'probe-dumps-test' });
  const b = startHelper({ modPort: 47920, peerPort: 47922, discoveryPort, quiet: true, dumpDir: 'probe-dumps-test' });
  t.after(async () => { await a.close(); await b.close(); });
  await Promise.all([a.ready, b.ready]);

  const ma = modClient(47910), mb = modClient(47920);
  await Promise.all([ma.open, mb.open]);
  ma.send({ t: C.HELLO, name: 'A', protocol: PROTOCOL_VERSION });
  mb.send({ t: C.HELLO, name: 'B', protocol: PROTOCOL_VERSION });
  const welcome = await ma.waitFor(m => m.t === C.WELCOME);
  assert.equal(welcome.protocol, PROTOCOL_VERSION);
  assert.equal(welcome.transports.lan, true);
  assert.equal(welcome.transports.steam, false);
  await mb.waitFor(m => m.t === C.WELCOME);

  ma.send({ t: C.HOST, transport: 'lan', room: { name: '测试房间', hostName: 'A' } });
  const hosting = await ma.waitFor(m => m.t === C.HOSTING);
  assert.equal(hosting.port, 47912);

  const rooms = await mb.waitFor(m => m.t === C.ROOMS && m.rooms.some(r => r.name === '测试房间'));
  const room = rooms.rooms.find(r => r.name === '测试房间');
  assert.equal(room.port, 47912);

  mb.send({ t: C.JOIN, transport: 'lan', address: room.address, port: room.port });
  assert.equal((await ma.waitFor(m => m.t === C.PEER_OPEN)).role, 'host');
  assert.equal((await mb.waitFor(m => m.t === C.PEER_OPEN)).role, 'guest');

  mb.send({ t: C.SEND, data: { k: 'hello', name: 'B' } });
  assert.deepEqual((await ma.waitFor(m => m.t === C.PEER)).data, { k: 'hello', name: 'B' });
  ma.send({ t: C.SEND, data: { k: 'room', phase: 'room' } });
  assert.equal((await mb.waitFor(m => m.t === C.PEER)).data.phase, 'room');

  // a steam request is refused cleanly
  ma.send({ t: C.HOST, transport: 'steam', room: { name: 'x' } });
  assert.equal((await ma.waitFor(m => m.t === C.ERROR)).code, 'transport');

  mb.send({ t: C.LEAVE });
  await ma.waitFor(m => m.t === C.PEER_CLOSE);
});
