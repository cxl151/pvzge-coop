import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LanDatagrams, UdpPeer } from '../helper/src/udpPeer.js';

const host = { address: '192.168.1.10', port: 47801 };
const guest = { address: '192.168.1.20', port: 47801 };
const room = { id: '15268c70-3ab8-41b1-ab98-d12345678901' };

test('UDP fragments recover from loss, duplication, reordering and a lost acknowledgement', t => {
  const token = Buffer.alloc(16, 7), data = [], acks = [], delivered = [];
  const a = new UdpPeer(guest, token, buf => data.push(buf));
  const b = new UdpPeer(host, token, buf => acks.push(buf));
  t.after(() => { a.close(); b.close(); });
  b.on('message', msg => delivered.push(msg.toString()));
  const receive = (peer, buf) => new LanDatagrams().handle(buf, peer.endpoint, null, 0, peer);
  const messages = ['西部僵尸'.repeat(8500), 'command', 'result'];
  messages.forEach(text => a.send(text));
  assert.ok(data.length > 1 && data.length < 80);
  const lost = data.shift();
  for (const frame of data.splice(0).reverse()) {
    assert.ok(frame.length <= 1200);
    receive(b, frame);
    receive(b, frame);
  }
  for (const ack of acks.splice(0)) receive(a, ack);
  assert.equal(delivered.length, 0);
  a.out.get(0).sent -= 500;
  a.flush();
  assert.deepEqual(data[0], lost);
  receive(b, data.shift());
  acks.length = 0;
  a.out.get(0).sent -= 500;
  a.flush();
  receive(b, data.shift());
  while (acks.length || data.length) {
    for (const ack of acks.splice(0)) receive(a, ack);
    for (const frame of data.splice(0).reverse()) receive(b, frame);
  }
  assert.deepEqual(delivered, messages);
  assert.equal(a.out.size, 0);
});

test('the UDP handshake binds the advertised room and endpoint and tolerates a lost ready packet', async t => {
  let hostPeer, count = 0;
  const outgoing = [], replies = [];
  const client = new LanDatagrams(buf => outgoing.push(buf));
  const server = new LanDatagrams(buf => replies.push(buf), peer => { hostPeer = peer; count++; });
  const controller = new AbortController();
  t.after(() => { controller.abort(); hostPeer?.close(); });
  const opening = client.dial(host, room.id, 47802, controller.signal);
  const hello = outgoing.shift();
  server.handle(hello, guest, { id: 'other' }, 47802);
  server.handle(hello, guest, room, 47803);
  assert.equal(replies.length, 0);
  server.handle(hello, guest, room, 47802);
  const challenge = replies.shift();
  client.handle(challenge, { ...host, port: 1234 });
  assert.equal(outgoing.length, 0);
  client.handle(challenge, host);
  const confirmation = outgoing.shift();
  server.handle(confirmation, { ...guest, port: 1234 }, room, 47802);
  assert.equal(count, 0);
  server.handle(confirmation, guest, room, 47802);
  replies.shift();
  server.handle(confirmation, guest, room, 47802, hostPeer);
  client.handle(replies.shift(), host);
  const peer = await opening;
  t.after(() => peer.close());
  assert.equal(count, 1);
  peer.send('ok');
  const payload = outgoing.shift();
  const received = [];
  hostPeer.on('message', data => received.push(data.toString()));
  server.handle(payload, { ...guest, port: 1234 }, room, 47802, hostPeer);
  const altered = Buffer.from(payload);
  altered[4] ^= 1;
  server.handle(altered, guest, room, 47802, hostPeer);
  assert.equal(received.length, 0);
  server.handle(payload, guest, room, 47802, hostPeer);
  assert.deepEqual(received, ['ok']);
});

test('cancelling a UDP join clears retries and late datagrams cannot open it', async () => {
  const client = new LanDatagrams(() => {});
  const controller = new AbortController();
  const attempt = client.dial(host, room.id, 47802, controller.signal);
  controller.abort();
  await assert.rejects(attempt);
  assert.equal(client.attempt, null);
});
