import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Emitter } from '../mod/src/util/emitter.js';
import { LobbySession } from '../mod/src/net/session.js';
import { HelperClient } from '../mod/src/net/helperClient.js';
import { C, M, PROTOCOL_VERSION } from '../shared/protocol.js';
import { MatchController } from '../mod/src/game/match.js';
import { Replica } from '../mod/src/game/replica.js';
import { fakeGame } from './fakeGame.js';

// Two in-memory "helper links" wired back to back. Delivery is synchronous via a queue flush.
function linkPair() {
  const queue = [];
  const make = () => {
    const link = new Emitter();
    link.sent = [];
    link.host = () => { link.hosting = true; };
    link.unhost = () => { link.hosting = false; };
    link.join = () => { queue.push(() => { a.emit('peerOpen', { role: 'host' }); b.emit('peerOpen', { role: 'guest' }); }); };
    link.leave = () => { queue.push(() => { a.emit('peerClose', 'leave'); b.emit('peerClose', 'leave'); }); };
    link.sendPeer = data => { link.sent.push(data); const other = link === a ? b : a; queue.push(() => other.emit('peer', JSON.parse(JSON.stringify(data)))); return true; };
    return link;
  };
  const a = make(), b = make();
  const flush = () => { let n = 0; while (queue.length && n++ < 1000) queue.shift()(); };
  return { a, b, flush };
}

const timers = { setInterval: () => 0, clearInterval: () => {}, setTimeout: () => 0, clearTimeout: () => {} };

function playingPair(t) {
  const { a, b, flush } = linkPair();
  const host = new LobbySession(a, { dataHash: 'h', timers });
  const guest = new LobbySession(b, { dataHash: 'h', timers });
  t.after(() => { host.dispose(); guest.dispose(); });
  host.hostRoom('test');
  guest.joinRoom({ address: '127.0.0.1' }); flush();
  host.setReady(true); guest.setReady(true); flush();
  host.confirmWorld(); flush();
  return { host, guest, a, b, flush, matchId: host.room.matchId };
}

test('returning to the room clears both terminals and rejects an old reconnect', t => {
  const { host, guest, a, flush, matchId } = playingPair(t);
  for (const session of [host, guest]) {
    const msg = { k: M.END, matchId, winner: 'plant', reason: 'timer' };
    session.onPeer(msg);
    session.finishMatch(msg, { confirmed: true });
  }
  host.backToRoom(); flush();
  for (const session of [host, guest]) {
    assert.equal(session.room.matchId, null);
    assert.equal(session.room.refereeEnd, null);
    assert.equal(session.room.result, null);
  }
  a.emit('peer', { k: M.HELLO, protocol: PROTOCOL_VERSION, dataHash: 'h', matchId });
  assert.ok(!a.sent.some(m => m.k === M.START && m.resume));
});

test('offline guest exit shows an unconfirmed result and retries only on the matching START', t => {
  const { host, guest, a, b, matchId } = playingPair(t);
  const engine = { cc: {}, sceneName: () => 'map' };
  const match = new MatchController({ ctx: fakeGame().ctx, engine, session: guest, tables: {}, log() {} });
  t.after(() => match.dispose());
  match.state = { phase: 'running', matchId, side: 'zombie' };
  a.emit('peerClose', 'timeout');
  b.emit('peerClose', 'timeout');
  match.checkLeftLevel();
  assert.equal(match.state.phase, 'ended');
  assert.equal(match.state.resultConfirmed, false);
  const exits = () => b.sent.filter(m => m.op === 'left');
  assert.equal(exits().length, 0);
  assert.equal(host.sendMatch({ k: M.CMD, op: 'left', seq: 0 }), true);
  assert.equal(a.sent.at(-1).matchId, matchId);
  b.emit('peerOpen', { role: 'guest' });
  guest.onPeer({ k: M.HELLO, dataHash: 'h', protocol: PROTOCOL_VERSION });
  guest.onPeer({ k: M.START, resume: true, matchId: 'other' });
  assert.equal(exits().length, 0);
  guest.onPeer({ k: M.START, resume: true, matchId, hostSide: 'plant' });
  assert.equal(exits().length, 1);
  guest.onPeer({ k: M.END, winner: 'plant', matchId, reason: 'left' });
  assert.equal(guest.room.pendingExit, null);
  assert.equal(match.state.resultConfirmed, true);
});

test('full lobby flow: host, join, ready, world, start, result, back to room', () => {
  const { a, b, flush } = linkPair();
  const host = new LobbySession(a, { name: '甲', dataHash: 'h1', timers });
  const guest = new LobbySession(b, { name: '乙', dataHash: 'h1', timers });
  const starts = [];
  host.on('start', s => starts.push(['host', s]));
  guest.on('start', s => starts.push(['guest', s]));

  host.hostRoom('测试');
  assert.equal(a.hosting, true);
  guest.joinRoom({ address: '127.0.0.1', port: 47802, name: '测试' });
  flush();
  assert.equal(host.room.peer, true);
  assert.equal(host.room.names.guest, '乙');
  assert.equal(guest.room.names.host, '甲');
  assert.equal(host.mySide, 'plant');
  assert.equal(guest.mySide, 'zombie');

  // guest asks to swap, host applies
  guest.swapSides(); flush();
  assert.equal(host.mySide, 'zombie');
  assert.equal(guest.mySide, 'plant');
  host.swapSides(); flush();
  assert.equal(guest.mySide, 'zombie');

  host.setReady(true); flush();
  assert.equal(host.room.phase, 'room');
  guest.setReady(true); flush();
  assert.equal(host.room.phase, 'world');
  assert.equal(guest.room.phase, 'world');

  guest.selectWorld('dino');   // guest cannot choose
  host.selectWorld('dino'); flush();
  assert.equal(guest.room.world, 'dino');
  guest.setTestMode(true); flush();
  assert.equal(host.room.testMode, false);
  host.setTestMode(true); flush();
  assert.equal(guest.room.testMode, true);
  guest.confirmWorld(); flush();   // only the host starts
  assert.equal(starts.length, 0);
  // both go straight into the level; cards are picked in the native chooser there
  host.confirmWorld(); flush();
  assert.equal(starts.length, 2);
  for (const [, s] of starts) {
    assert.equal(s.world, 'dino');
    assert.equal(s.testMode, true);
  }
  assert.equal(starts.find(s => s[0] === 'host')[1].side, 'plant');
  assert.equal(starts.find(s => s[0] === 'guest')[1].side, 'zombie');
  assert.equal(guest.room.phase, 'match');

  // match messages are routed to the match handler, not the lobby
  const routed = [];
  guest.on('match', m => routed.push(m.k));
  host.sendMatch({ k: M.SNAP, econ: {}, ents: [] }); flush();
  assert.deepEqual(routed, [M.SNAP]);

  host.finishMatch({ winner: 'plant', reason: 'timer' }); flush();
  assert.equal(guest.room.phase, 'result');
  assert.equal(guest.room.result.winner, 'plant');
  guest.requestBackToRoom(); flush();   // the guest asks, the host applies
  assert.equal(host.room.phase, 'room');
  assert.equal(guest.room.phase, 'room');
  assert.equal(guest.room.ready.guest, false);
});

test('a stale backToRoom cannot abort a running match; force can', () => {
  const { a, b, flush } = linkPair();
  const host = new LobbySession(a, { name: '甲', dataHash: 'h', timers });
  const guest = new LobbySession(b, { name: '乙', dataHash: 'h', timers });
  host.hostRoom('x');
  guest.joinRoom({ address: '1.2.3.4', port: 1 }); flush();
  host.setReady(true); guest.setReady(true); flush();
  host.confirmWorld(); flush();
  host.backToRoom(); flush();
  assert.equal(guest.room.phase, 'match');
  host.backToRoom({ force: true }); flush();
  assert.equal(guest.room.phase, 'room');
});

test('when the bot hosts, its guest chooses and confirms each world', () => {
  const { a, b, flush } = linkPair();
  const host = new LobbySession(a, { name: 'Bot', dataHash: 'h', timers, guestChoosesWorld: true,
    initialTestMode: true, isWorldEnabled: world => ['egypt', 'dark', 'dino'].includes(world) });
  const guest = new LobbySession(b, { name: '玩家', dataHash: 'h', timers });
  const chosen = [];
  guest.on('start', msg => chosen.push([msg.world, msg.testMode]));
  host.hostRoom('Bot');
  guest.joinRoom({ address: '127.0.0.1', port: 47802 }); flush();

  for (const world of ['dark', 'dino']) {
    host.setReady(true); guest.setReady(true); flush();
    assert.equal(guest.canChooseWorld, true);
    assert.equal(host.canChooseWorld, false);
    assert.equal(guest.room.testMode, true);
    host.confirmWorld(); flush();
    guest.selectWorld('unknown'); flush();
    assert.notEqual(guest.room.world, 'unknown');
    assert.equal(guest.room.phase, 'world');
    guest.selectWorld(world); guest.confirmWorld(); flush();
    assert.equal(host.room.world, world);
    assert.equal(guest.room.phase, 'match');
    host.finishMatch({ winner: 'plant' }); flush();
    guest.requestBackToRoom(); flush();
  }
  assert.deepEqual(chosen, [['dark', true], ['dino', true]]);
});

test('nothing is sent to the peer while it is away', () => {
  const { a, b, flush } = linkPair();
  const host = new LobbySession(a, { name: '甲', dataHash: 'h', timers });
  const guest = new LobbySession(b, { name: '乙', dataHash: 'h', timers });
  host.hostRoom('x');
  guest.joinRoom({ address: '1.2.3.4', port: 1 }); flush();
  a.emit('peerClose', 'timeout');
  const before = a.sent.length;
  assert.equal(host.sendMatch({ k: M.SNAP, ents: [] }), false);
  assert.equal(a.sent.length, before);
});

test('a 0.3.0 helper cannot resume a peer or accept commands after an incompatible welcome', () => {
  const client = new HelperClient();
  const sent = [], errors = [], events = [];
  client.socket = { readyState: 1, send: msg => sent.push(msg) };
  client.on('error', e => errors.push(e.code));
  client.on('peerOpen', e => events.push(e));
  client.on('peer', e => events.push(e));
  client.onMessage({ t: C.WELCOME, helperVersion: '0.3.0', protocol: 3, transports: { lan: true } });
  client.onMessage({ t: C.ROOMS, rooms: ['old'] });
  client.onMessage({ t: C.PEER_OPEN, role: 'host', resumed: true });
  client.onMessage({ t: C.PEER, data: { k: M.START } });
  assert.deepEqual(errors, ['protocol']);
  assert.equal(client.status, 'offline');
  assert.equal(client.host('old'), false);
  assert.equal(client.sendPeer({ k: M.HELLO }), false);
  assert.deepEqual(client.rooms, []);
  assert.deepEqual(events, []);
  assert.deepEqual(sent, []);
});

test('a protocol 3 peer with the same tables cannot start a match', () => {
  const { a } = linkPair();
  const host = new LobbySession(a, { name: '甲', dataHash: 'h', timers });
  host.hostRoom('x');
  a.emit('peerOpen', { role: 'host' });
  a.emit('peer', { k: M.HELLO, protocol: 3, dataHash: 'h' });
  assert.equal(host.room.dataOk, false);
  host.setReady(true);
  a.emit('peer', { k: M.READY, ready: true });
  assert.equal(host.room.phase, 'room');
  host.dispose();
});

test('mismatched data blocks the ready -> world transition', () => {
  const { a, b, flush } = linkPair();
  const host = new LobbySession(a, { name: '甲', dataHash: 'h1', timers });
  const guest = new LobbySession(b, { name: '乙', dataHash: 'DIFFERENT', timers });
  host.hostRoom('x');
  guest.joinRoom({ address: '1.2.3.4', port: 1 }); flush();
  assert.equal(host.room.dataOk, false);
  host.setReady(true); guest.setReady(true); flush();
  assert.equal(host.room.phase, 'room');
});

test('guest leaving resets the host room; host leaving closes the guest room', () => {
  const { a, b, flush } = linkPair();
  const host = new LobbySession(a, { name: '甲', dataHash: 'h', timers });
  const guest = new LobbySession(b, { name: '乙', dataHash: 'h', timers });
  host.hostRoom('x');
  guest.joinRoom({ address: '1.2.3.4', port: 1 }); flush();
  host.setReady(true); flush();
  guest.leave(); flush();
  assert.equal(host.room.peer, false);
  assert.equal(host.room.names.guest, null);
  assert.equal(host.room.ready.host, false);
  assert.equal(guest.room, null);
});

test('disconnect during a match emits peerLost and keeps the room', () => {
  const { a, b, flush } = linkPair();
  const host = new LobbySession(a, { name: '甲', dataHash: 'h', timers });
  const guest = new LobbySession(b, { name: '乙', dataHash: 'h', timers });
  host.hostRoom('x');
  guest.joinRoom({ address: '1.2.3.4', port: 1 }); flush();
  host.setReady(true); guest.setReady(true); flush();
  host.confirmWorld(); flush();
  let lost = 0, back = 0;
  host.on('peerLost', () => lost++);
  host.on('peerBack', () => back++);
  a.emit('peerClose', 'timeout');
  assert.equal(lost, 1);
  assert.equal(host.room.phase, 'match');
  // guest comes back with the same match id
  a.emit('peerOpen', { role: 'host' });
  a.emit('peer', { k: M.HELLO, name: '乙', dataHash: 'h', protocol: PROTOCOL_VERSION, matchId: host.room.matchId });
  assert.equal(back, 1);
  assert.ok(a.sent.some(m => m.k === M.START && m.resume));
});

test('only the host helper verdict closes a match after reconnect with either room role', () => {
  for (const hostSide of ['plant', 'zombie']) {
    const { a, b, flush } = linkPair();
    const host = new LobbySession(a, { name: '甲', dataHash: 'h', timers });
    const guest = new LobbySession(b, { name: '乙', dataHash: 'h', timers });
    host.hostRoom('x');
    guest.joinRoom({ address: '127.0.0.1', port: 47802 });
    flush();
    if (hostSide === 'zombie') { host.swapSides(); flush(); }
    host.setReady(true); guest.setReady(true); flush();
    host.confirmWorld(); flush();
    const plant = hostSide === 'plant' ? host : guest;
    const observer = hostSide === 'plant' ? guest : host;
    const matchId = host.room.matchId;
    const { ctx } = fakeGame();
    const match = new MatchController({ ctx, engine: {}, session: observer, tables: {}, log() {} });
    match.state = { matchId, world: 'egypt', phase: 'running', role: 'replica', side: 'zombie' };
    match.replica = new Replica({ ctx, send() {} });
    match.replica.begin();
    // A stale terminal from another match must never close this board.
    observer.onPeer({ k: M.END, matchId: 'previous', winner: 'plant' });
    assert.equal(match.state.phase, 'running');
    a.emit('peerClose', 'timeout');
    b.emit('peerClose', 'timeout');
    const result = { winner: 'plant', reason: 'timer', t: 480, stats: {} };
    assert.equal(plant.sendMatch({ k: M.END, ...result }), false);
    flush();
    assert.equal(match.state.phase, 'running');
    observer.onPeer({ k: M.END, matchId, ...result });
    assert.equal(match.state.phase, 'ended');
    assert.deepEqual(match.state.result, result);
    assert.equal(match.replica.running, false);
    assert.equal(match.forfeitTimer, null);
    match.dispose();
    host.dispose();
    guest.dispose();
  }
});
