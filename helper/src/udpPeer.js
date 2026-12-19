// LAN fallback on the existing discovery socket. After a return-path handshake,
// send ordered, acknowledged fragments small enough for one ordinary IP packet.
import { EventEmitter } from 'node:events';
import { randomBytes } from 'node:crypto';
import { PEER_TIMEOUT_MS, PROTOCOL_VERSION } from '../../shared/protocol.js';

const MAGIC = Buffer.from([0x50, 0x56, PROTOCOL_VERSION]);
const HELLO = 1, CHALLENGE = 2, CONFIRM = 3, READY = 4;
const DATA = 5, LAST = 6, ACK = 7, PING = 8, PONG = 9, LEAVE = 10;
const HEADER = 20, BODY = 1152, WINDOW = 48, MAX_MESSAGE = 1 << 20;
const same = (a, b) => a.address === b.address && a.port === b.port;

function packet(kind, token, body = Buffer.alloc(0)) {
  return Buffer.concat([MAGIC, Buffer.from([kind]), token, body]);
}

function fragment(kind, token, seq, payload) {
  const n = Buffer.alloc(4);
  n.writeUInt32BE(seq);
  return packet(kind, token, payload ? Buffer.concat([n, payload]) : n);
}

// The same peer interface as the TCP WebSocket keeps clock, disconnect and
// referee handling common to both paths. One sequence space per direction.
export class UdpPeer extends EventEmitter {
  constructor(endpoint, token, send) {
    super();
    this.endpoint = endpoint;
    this.token = token;
    this.write = data => send(data, endpoint);
    this.readyState = 1;
    this.out = new Map();
    this.inbox = new Map();
    this.next = this.base = this.expected = 0;
    this.parts = [];
    this.bytes = 0;
    this.timer = setInterval(() => this.flush(), 50);
  }

  send(text) {
    if (this.readyState !== 1) return;
    const data = Buffer.from(text);
    if (data.length > MAX_MESSAGE || (this.next - this.base) * BODY + data.length > 4 * MAX_MESSAGE) {
      this.terminate();
      return;
    }
    for (let offset = 0; offset < data.length; offset += BODY) {
      const kind = offset + BODY >= data.length ? LAST : DATA;
      const seq = this.next++;
      this.out.set(seq, { buf: fragment(kind, this.token, seq, data.subarray(offset, offset + BODY)) });
    }
    this.flush();
  }

  flush() {
    const now = Date.now();
    for (let i = this.base; i < Math.min(this.next, this.base + WINDOW); i++) {
      const item = this.out.get(i);
      if (!item || now - item.sent < 120) continue;
      if (item.first && now - item.first > PEER_TIMEOUT_MS) return this.terminate();
      item.first ??= now;
      item.sent = now;
      this.write(item.buf);
    }
  }

  receive(kind, body) {
    if (this.readyState !== 1) return;
    if (kind === LEAVE) return this.finish(body[0] ? 'leave' : 'timeout');
    if (kind === PING) return this.write(packet(PONG, this.token));
    if (kind === PONG) return this.emit('pong');
    if (body.length < 4) return;
    const seq = body.readUInt32BE();
    if (kind === ACK) {
      if (!this.out.get(seq)?.sent) return;
      this.out.delete(seq);
      while (this.base < this.next && !this.out.has(this.base)) this.base++;
      this.flush();
      return;
    }
    if ((kind !== DATA && kind !== LAST) || body.length <= 4 || body.length > BODY + 4) return;
    if (seq >= this.expected + WINDOW) return;
    this.write(fragment(ACK, this.token, seq));
    if (seq < this.expected || this.inbox.has(seq)) return;
    this.inbox.set(seq, { last: kind === LAST, bytes: body.subarray(4) });
    while (this.inbox.has(this.expected)) {
      const part = this.inbox.get(this.expected);
      this.inbox.delete(this.expected++);
      this.bytes += part.bytes.length;
      if (this.bytes > MAX_MESSAGE || this.parts.length >= Math.ceil(MAX_MESSAGE / BODY)) return this.terminate();
      this.parts.push(part.bytes);
      if (part.last) {
        const msg = Buffer.concat(this.parts, this.bytes);
        this.parts = [];
        this.bytes = 0;
        this.emit('message', msg, false);
      }
    }
  }

  ping() { this.write(packet(PING, this.token)); }
  terminate() { this.close(1006, 'timeout'); }
  close(code, reason) {
    if (this.readyState !== 1) return;
    this.write(packet(LEAVE, this.token, Buffer.from([reason === 'leave' ? 1 : 0])));
    this.finish(reason);
  }
  finish(reason) {
    this.readyState = 3;
    clearInterval(this.timer);
    this.out.clear();
    this.inbox.clear();
    this.parts = [];
    this.emit('close', reason === 'leave' ? 1000 : 1006, reason);
  }
}

export class LanDatagrams {
  constructor(send, accept) {
    this.send = send;
    this.accept = accept;
    this.challenges = new Map();
  }

  dial(endpoint, roomId, peerPort, signal) {
    return new Promise((resolve, reject) => {
      const nonce = randomBytes(16);
      const destination = Buffer.alloc(38);
      destination.writeUInt16BE(peerPort);
      destination.write(roomId || '', 2, 36, 'ascii');
      const attempt = this.attempt = { endpoint, nonce };
      const retry = () => this.send(attempt.token ? packet(CONFIRM, nonce, attempt.token)
        : packet(HELLO, nonce, destination), endpoint);
      const interval = setInterval(retry, 250);
      const timeout = setTimeout(() => finish(null), 3500);
      const cancel = () => finish(null);
      const finish = peer => {
        clearInterval(interval);
        clearTimeout(timeout);
        signal.removeEventListener('abort', cancel);
        this.attempt = null;
        if (peer) resolve(peer);
        else reject(new Error('UDP timeout'));
      };
      attempt.ready = token => finish(new UdpPeer(endpoint, token, this.send));
      attempt.retry = retry;
      signal.addEventListener('abort', cancel, { once: true });
      if (signal.aborted) cancel();
      else retry();
    });
  }

  handle(buf, remote, room, peerPort, peer) {
    if (buf.length < HEADER || !buf.subarray(0, 3).equals(MAGIC)) return false;
    const kind = buf[3], id = buf.subarray(4, HEADER), body = buf.subarray(HEADER);
    if (peer) {
      if (peer instanceof UdpPeer && same(peer.endpoint, remote)) {
        if (kind === CONFIRM && body.equals(peer.token)) this.send(packet(READY, peer.token), remote);
        else if (id.equals(peer.token)) peer.receive(kind, body);
      }
      return true;
    }
    const pending = this.attempt;
    if (pending && same(pending.endpoint, remote)) {
      if (kind === CHALLENGE && id.equals(pending.nonce) && body.length === 16) {
        pending.token = body;
        pending.retry();
      } else if (kind === READY && pending.token?.equals(id)) pending.ready(id);
      return true;
    }
    if (!room) return true;
    const key = remote.address + ':' + remote.port;
    const challenge = this.challenges.get(key);
    if (kind === HELLO && body.length === 38 && body.readUInt16BE() === peerPort) {
      const target = body.subarray(2).toString('ascii').replace(/\0+$/, '');
      if (target && target !== room.id) return true;
      if (this.challenges.size >= 32) this.challenges.delete(this.challenges.keys().next().value);
      const token = challenge?.nonce.equals(id) ? challenge.token : randomBytes(16);
      this.challenges.set(key, { nonce: id, token, until: Date.now() + 4000 });
      this.send(packet(CHALLENGE, id, token), remote);
    } else if (kind === CONFIRM && challenge?.nonce.equals(id) && challenge.until >= Date.now() &&
        body.equals(challenge.token)) {
      this.challenges.clear();
      this.send(packet(READY, challenge.token), remote);
      this.accept(new UdpPeer(remote, challenge.token, this.send), remote.address);
    }
    return true;
  }
}
