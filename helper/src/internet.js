// The relay pairs one PUT with one GET on each path. Only ciphertext goes through
// those paths. The helpers authenticate each other with the invitation inside TLS.
import { createHash, randomBytes } from 'node:crypto';
import { createServer, request } from 'node:https';
import { Duplex, PassThrough } from 'node:stream';
import { connect } from 'node:tls';
import { WebSocket, WebSocketServer } from 'ws';
import { parseInvite, RECONNECT_WINDOW_MS } from '../../shared/protocol.js';

const GAME_PATH = '/pvzge-pvp';
const IDENTITY = 'pvzge-pvp';
const TIMEOUT = 10000;
const tlsOptions = { minVersion: 'TLSv1.3', ciphers: 'TLS_AES_128_GCM_SHA256' };
const wsOptions = { maxPayload: 1 << 20, perMessageDeflate: false };

function relayStream(key, host, makeRequest, onReady, onIncoming) {
  const path = sender => 'https://ppng.io/pvp-' + createHash('sha256')
    .update(sender ? 'host:' : 'guest:').update(key).digest('hex');
  const receive = new PassThrough();
  const put = makeRequest(path(host), { method: 'PUT', agent: false });
  const get = makeRequest(path(!host), { method: 'GET', agent: false });
  const stream = Duplex.from({ readable: receive, writable: put });
  const stop = () => stream.destroy();
  const fail = error => stream.destroy(error);
  for (const req of [put, get]) {
    req.on('error', fail);
    req.on('close', stop);
    req.on('response', res => {
      res.on('error', fail);
      if (stream.destroyed) return res.destroy();
      if (res.statusCode !== 200) {
        res.resume();
        return fail(new Error('Relay HTTP ' + res.statusCode));
      }
      if (req === put) {
        res.resume();
        onReady?.();
      } else {
        onIncoming?.(stream);
        res.pipe(receive);
      }
    });
  }
  stream.once('close', () => { get.destroy(); put.destroy(); });
  put.flushHeaders();
  get.end();
  return stream;
}

export function hostInternet(signal, onPeer, onExit, makeRequest = request) {
  const key = randomBytes(24).toString('base64url');
  // No listening port. Only a paired relay stream reaches this TLS server.
  const server = createServer({ ...tlsOptions, handshakeTimeout: TIMEOUT,
    pskCallback: (_socket, id) => id === IDENTITY ? Buffer.from(key) : null });
  const sockets = new WebSocketServer({ ...wsOptions, server, path: GAME_PATH });
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    let stream, timer, ready = false, failures = 0, retryUntil = 0;
    const cancel = () => {
      clearTimeout(timer);
      // Let the peer receive the WebSocket 'leave' frame so it doesn't
      // attempt to reconnect to a room the host deliberately closed.
      if (sockets.clients.size) {
        for (const ws of sockets.clients) ws.close(1000, 'leave');
        timer = setTimeout(() => stream?.destroy(), 2000);
      } else stream?.destroy();
      sockets.close();
      if (!ready) reject(new Error('已取消建房'));
    };
    signal.addEventListener('abort', cancel, { once: true });
    sockets.on('connection', ws => {
      if (signal.aborted) return ws.terminate();
      clearTimeout(timer);
      failures = 0;
      retryUntil = 0;
      onPeer(ws);
    });
    function listen() {
      if (signal.aborted) return;
      let paired = false;
      const timeout = () => stream.destroy();
      timer = setTimeout(timeout, TIMEOUT);
      stream = relayStream(key, true, makeRequest, () => {
        if (signal.aborted || stream.destroyed) return;
        if (!paired) clearTimeout(timer);
        ready = true;
        resolve('PVZ1.' + key);
      }, incoming => {
        paired = true;
        clearTimeout(timer);
        timer = setTimeout(timeout, TIMEOUT);
        server.emit('connection', incoming);
      });
      stream.on('error', () => {}); // All failures follow the close path below.
      stream.once('close', () => {
        clearTimeout(timer);
        if (signal.aborted) return;
        if (!ready) return reject(new Error('无法连接 Piping Server，请检查网络后重新建房。'));
        // A relay path is single-use. Re-arm both directions for a new
        // guest or a reconnect, allowing the preceding requests to drain.
        if (!retryUntil) retryUntil = Date.now() + RECONNECT_WINDOW_MS;
        if (Date.now() >= retryUntil) return onExit('临时连接已中断，请检查网络并重新建房。');
        timer = setTimeout(listen, Math.min(++failures * 750, 3000));
      });
    }
    listen();
  });
}

export function joinInternet(invite, makeRequest = request) {
  const room = parseInvite(invite);
  if (!room) throw new Error('邀请串格式不正确，请复制房主的完整邀请串。');
  const stream = relayStream(room.key, false, makeRequest);
  // The reserved name is only a WebSocket Host header. No DNS lookup or
  // external URL comes from the invite. The outer HTTPS requests use normal PKI.
  const ws = new WebSocket('wss://game.invalid' + GAME_PATH, {
    ...wsOptions, followRedirects: false,
    createConnection: () => connect({ ...tlsOptions, socket: stream, ca: [],
      pskCallback: () => ({ identity: IDENTITY, psk: Buffer.from(room.key) }),
      checkServerIdentity: (_host, cert) => cert?.raw ? new Error('Expected PSK') : undefined,
    }),
  });
  const timer = setTimeout(() => ws.terminate(), TIMEOUT);
  ws.once('open', () => clearTimeout(timer));
  ws.once('close', () => { clearTimeout(timer); stream.destroy(); });
  return ws;
}

// Never include URLs, relay identifiers or the invitation in notices.
export function internetJoinError(error) {
  const code = /^[A-Z0-9_]+$/.test(error.code) ? error.code : '连接中断或超时';
  return Object.assign(new Error(`请确认邀请串正确、房间仍开放且网络可用（${code}）。`),
    { code: 'internet-retry' });
}
