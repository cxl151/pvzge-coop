import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeRelay } from './fakeRelay.js';
import { LanTransport } from '../helper/src/lan.js';
import { joinInternet } from '../helper/src/internet.js';
import { parseInvite } from '../shared/protocol.js';
import { Hud } from '../mod/src/ui/hud.js';
import { PvpApp, parseJoinAddress } from '../mod/src/ui/app.js';
import { LobbySession } from '../mod/src/net/session.js';
import { HelperClient } from '../mod/src/net/helperClient.js';

const key = 'a'.repeat(32);

test('internet UI keeps transient retries on the invitation and cancels them on exit', t => {
  const link = new HelperClient(), sent = [];
  let retry, now = 0;
  link.status = 'online';
  link.transports.internet = true;
  link.raw = packet => { sent.push(packet); return true; };
  const session = new LobbySession(link, { now: () => now, timers: {
    setInterval() {}, clearInterval() {}, setTimeout(fn) { retry = fn; return 1; }, clearTimeout() { retry = null; },
  } });
  t.after(() => session.dispose());
  const app = Object.assign(Object.create(PvpApp.prototype), {
    session, link, inputs: { roomName: 'friend', invite: 'bad' }, render() {},
  });
  assert.match(app.methodHtml(), /互联网房间/);
  app.act('method', 'internet');
  app.act('joinInvite');
  assert.equal(session.joining, false);
  const invite = 'PVZ1.' + key;
  app.inputs.invite = invite;
  app.act('joinInvite');
  const request = sent.at(-1);
  assert.deepEqual(request, { t: 'join', transport: 'internet', address: invite, port: undefined });
  const error = { for: 'join', code: 'internet-retry', message: 'HTTP 502' };
  link.emit('error', error);
  assert.equal(session.joining, true);
  retry();
  assert.deepEqual(sent.at(-1), request);
  link.emit('error', error);
  app.act('cancelJoin');
  assert.equal(retry, null);
  assert.equal(session.lastJoin, null);
  session.joinRoom({ address: invite, transport: 'internet' });
  now = 16000;
  link.emit('error', error);
  assert.equal(session.joining, false);
  assert.match(session.notice.text, /HTTP 502/);
  app.act('host');
  assert.equal(sent.at(-1).transport, 'internet');
  link.emit('hosting', { invite });
  assert.match(app.roomHtml(session.room), /复制邀请串/);
  link.emit('status', 'offline');
  assert.equal(session.room, null);
});

test('invitations accept only a fixed-length key, never URLs or user-provided hosts', () => {
  assert.deepEqual(parseInvite(' PVZ1.' + key + '\n'), { key });
  assert.equal(parseJoinAddress('PVZ1.' + key), null);
  for (const bad of ['http://localhost', 'PVZ1.127.0.0.1.' + key, 'PVZ1.a@b.' + key, 'PVZ1.' + key + 'x',
    'PVZ1.bad/path.' + key, 'PVZ1.' + key.slice(1), 'PVZ1.' + key.slice(1) + '?']) {
    assert.equal(parseInvite(bad), null);
    assert.throws(() => joinInternet(bad), /邀请串/);
  }
});

test('a relay that cross-connects different invitation keys cannot seat a player', async t => {
  const relay = await fakeRelay(t, { crossWire: true });
  const host = new LanTransport(relay), guest = new LanTransport(relay);
  t.after(() => Promise.all([host.close(), guest.close()]));
  await host.host({ transport: 'internet' });
  await assert.rejects(guest.join({ transport: 'internet', address: 'PVZ1.' + key }), /邀请串/);
  assert.equal(host.peer, null);
  assert.equal(guest.peer, null);
  host.leave();
  assert.equal(host.invite, null);
});

test('leaving cancels pending internet hosting and dialing before the relay responds', async t => {
  const relay = await fakeRelay(t, { stall: true });
  const host = new LanTransport(relay), guest = new LanTransport(relay);
  t.after(() => Promise.all([host.close(), guest.close()]));
  const room = host.host({ transport: 'internet' });
  const join = guest.join({ transport: 'internet', address: 'PVZ1.' + key });
  host.leave();
  guest.leave();
  assert.equal(await room, undefined);
  assert.equal(await join, undefined);
  assert.equal(host.room, null);
  assert.equal(guest.connecting, null);
});

test('relay errors release the failed room without leaving an invitation or listener', async t => {
  const host = new LanTransport(await fakeRelay(t, { reject: true }));
  t.after(() => host.close());
  await assert.rejects(host.host({ transport: 'internet' }), /Piping Server/);
  assert.equal(host.invite, null);
  assert.equal(host.hostController, null);
  assert.equal(host.server, null);
});

test('a busy relay refuses a second guest while keeping the current pair connected', async t => {
  const relay = await fakeRelay(t);
  const host = new LanTransport(relay), guest = new LanTransport(relay), other = new LanTransport(relay);
  t.after(() => Promise.all([host.close(), guest.close(), other.close()]));
  const { invite } = await host.host({ transport: 'internet' });
  const target = { transport: 'internet', address: invite };
  await guest.join(target);
  const first = host.peer;
  await assert.rejects(other.join(target), { code: 'internet-retry' });
  assert.equal(host.peer, first);
  assert.equal(guest.send('{"k":"ping"}'), true);
  assert.equal(other.peer, null);
});

test('world selection, live HUD and results never show the opposing resource count', () => {
  const world = { name: '西部', rules: { match_s: 480, sun_start: 321, brain_start: 432 } };
  for (const side of ['plant', 'zombie']) {
    const app = Object.assign(Object.create(PvpApp.prototype), {
      session: { mySide: side }, tables: { worlds: [] }, worldOf: () => world,
    });
    const select = app.worldHtml({});
    assert.match(select, side === 'plant' ? /初始阳光 321/ : /初始脑子 432/);
    assert.doesNotMatch(select, side === 'plant' ? /脑子|432/ : /阳光|321/);
    const hud = Hud.prototype.hudHtml.call({ isZombie: side === 'zombie', world, state: {
      phase: 'running', side, econ: { timeLeft: 360, brains: 752, sun: 853, rate: 19 },
    } });
    assert.match(hud, /6:00/);
    assert.doesNotMatch(hud, /752|853|🧠|阳光/);
    const end = app.resultHtml({ side, result: { stats: { brainsSpent: 478 } } });
    assert.equal(end.includes('478'), side === 'zombie');
  }
});
