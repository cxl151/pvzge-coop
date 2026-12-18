import assert from 'node:assert/strict';
import { once } from 'node:events';
import http from 'node:http';

// Only replace the outer relay. The two helpers still negotiate TLS and WebSocket.
export async function fakeRelay(t, { reject = false, stall = false, crossWire = false } = {}) {
  const channels = new Map(), paths = [], chunks = [];
  const server = http.createServer((req, res) => {
    if (reject) { res.writeHead(503).end(); return; }
    if (stall) return;
    const id = req.url;
    const pair = channels.get(id) || {};
    if (pair[req.method]) { res.writeHead(400).end(); return; }
    pair[req.method] = { req, res };
    channels.set(id, pair);
    res.on('close', () => {
      if (channels.get(id) !== pair) return;
      channels.delete(id);
      pair.PUT?.res.destroy();
      pair.GET?.res.destroy();
    });
    if (req.method === 'PUT') res.write('waiting');
    if (pair.PUT && pair.GET) {
      pair.GET.res.flushHeaders();
      pair.PUT.req.on('data', data => chunks.push(data));
      pair.PUT.req.pipe(pair.GET.res);
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  return { channels, chunks, paths, relayRequest(url, opts) {
    assert.match(url, /^https:\/\/ppng\.io\/pvp-[a-f0-9]{64}$/);
    paths.push(url);
    // Force a wrong invitation onto the correct paths to exercise TLS authentication.
    const path = crossWire && paths.length > 2 ? paths[(paths.length - 1) % 2 === 0 ? 1 : 0] : url;
    return http.request('http://127.0.0.1:' + server.address().port + new URL(path).pathname, opts);
  } };
}
