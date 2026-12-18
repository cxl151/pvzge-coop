// LAN transport: UDP room discovery (multicast + broadcast) and one WebSocket peer link.
import { EventEmitter } from 'node:events';
import dgram from 'node:dgram';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { WebSocketServer, WebSocket } from 'ws';
import { hostInternet, internetJoinError, joinInternet } from './internet.js';
import {
  APP_ID, PROTOCOL_VERSION, DISCOVERY_PORT, PEER_PORT, MULTICAST_GROUP,
  ANNOUNCE_INTERVAL_MS, ROOM_EXPIRE_MS, PEER_HEARTBEAT_MS, PEER_TIMEOUT_MS,
  decode, isAnnouncement,
} from '../../shared/protocol.js';

function interfaceRank({ name, address }) {
  if (address.startsWith('169.254.')) return 4;
  if (/virtual|vmware|vethernet|vbox|vpn|tun(?:nel)?\b|loopback|蓝牙|bluetooth/i.test(name)) return 3;
  if (/wi-?fi|wlan|wireless|无线/i.test(name)) return 0;
  return /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(address) ? 1 : 2;
}

export function localIPv4(interfaces = os.networkInterfaces()) {
  const out = [];
  for (const [name, list] of Object.entries(interfaces)) {
    for (const a of list || []) {
      if (a.family !== 'IPv4' || a.internal) continue;
      out.push({ name, address: a.address, netmask: a.netmask, broadcast: broadcastOf(a.address, a.netmask) });
    }
  }
  return out.sort((a, b) => interfaceRank(a) - interfaceRank(b));
}

function broadcastOf(address, netmask) {
  const ip = address.split('.').map(Number);
  const mask = (netmask || '255.255.255.0').split('.').map(Number);
  return ip.map((b, i) => (b | (~mask[i] & 255)) & 255).join('.');
}

export class LanTransport extends EventEmitter {
  constructor({ discoveryPort = DISCOVERY_PORT, peerPort = PEER_PORT, log = () => {}, relayRequest } = {}) {
    super();
    this.discoveryPort = discoveryPort;
    this.peerPort = peerPort;
    this.log = log;
    this.relayRequest = relayRequest;
    this.rooms = new Map();          // id -> room
    this.interfaces = [];
    this.searching = false;
    this.lastSearch = 0;
    this.udp = null;
    this.server = null;              // WebSocketServer when hosting
    this.room = null;                // our announced room
    this.peer = null;                // WebSocket to the other player
    this.peerRole = null;
    this.timers = [];
  }

  // ---------- discovery ----------
  async startDiscovery() {
    if (this.closed) return;
    if (!this.opening) {
      this.opening = this.bindDiscovery().catch(error => {
        // A blocked or occupied UDP port must not disable direct TCP joining or hosting.
        try { this.udp?.close(); } catch {}
        this.udp = null;
        this.opening = null;
        if (this.closed) return;
        this.refreshInterfaces();
        this.log('discovery unavailable, direct IP still available:', error.message);
      });
    }
    return this.opening;
  }

  async bindDiscovery() {
    const udp = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    this.udp = udp;
    await new Promise((resolve, reject) => {
      udp.once('error', reject);
      udp.bind(this.discoveryPort, () => { udp.off('error', reject); resolve(); });
    });
    if (this.closed || udp !== this.udp) return;
    udp.on('error', e => this.emit('error', { code: 'udp', message: e.message }));
    udp.on('message', (buf, rinfo) => this.onDatagram(buf, rinfo));
    udp.setBroadcast(true);
    udp.setMulticastLoopback(true);
    udp.setMulticastTTL(1);
    this.interfaces = [];
    this.refreshInterfaces();
    if (this.closed) return;
    this.timers.push(setInterval(() => {
      this.expireRooms();
      if (this.searching && !this.room && !this.peer && Date.now() - this.lastSearch >= 2000) this.discover();
    }, 1000));
    this.log('discovery listening on udp', this.discoveryPort);
  }

  refreshInterfaces() {
    const current = localIPv4();
    if (JSON.stringify(current) === JSON.stringify(this.interfaces)) return;
    for (const iface of this.interfaces) {
      if (!current.some(i => i.address === iface.address)) {
        try { this.udp?.dropMembership(MULTICAST_GROUP, iface.address); } catch {}
      }
    }
    for (const iface of current) {
      if (this.interfaces.some(i => i.address === iface.address)) continue;
      try { this.udp?.addMembership(MULTICAST_GROUP, iface.address); } catch {}
    }
    this.interfaces = current;
    this.emit('addresses', current.map(i => i.address));
  }

  // The OS default route may be a VPN or Ethernet even while both players share a phone hotspot.
  broadcast(payload) {
    this.refreshInterfaces();
    const udp = this.udp;
    if (!udp) return;
    const targets = new Set(['255.255.255.255']);
    for (const iface of this.interfaces) {
      if (iface.broadcast !== iface.address && !['255.255.255.254', '255.255.255.255'].includes(iface.netmask)) {
        targets.add(iface.broadcast);
      }
    }
    for (const address of targets) udp.send(payload, this.discoveryPort, address, () => {});
    // send() resolves even numeric destinations asynchronously. Leave the interface
    // selected until the datagram has actually left the shared socket.
    const interfaces = this.interfaces.values();
    let sent = false;
    const next = () => {
      if (this.udp !== udp) return;
      for (const iface of interfaces) {
        try { udp.setMulticastInterface(iface.address); } catch { continue; }
        sent = true;
        udp.send(payload, this.discoveryPort, MULTICAST_GROUP, next);
        return;
      }
      if (!sent) udp.send(payload, this.discoveryPort, MULTICAST_GROUP, () => {});
    };
    next();
  }

  discover(on = true) {
    this.searching = on;
    if (!on || this.closed || this.room || this.peer) return;
    this.lastSearch = Date.now();
    this.broadcast(Buffer.from(JSON.stringify({ app: APP_ID, protocol: PROTOCOL_VERSION, query: 'rooms' })));
  }

  onDatagram(buf, rinfo) {
    const msg = decode(buf.toString('utf8'));
    if (msg?.app !== APP_ID || msg.protocol !== PROTOCOL_VERSION) return;
    if (msg.query === 'rooms') {
      if (this.room && rinfo.port === this.discoveryPort) this.announce(rinfo.address);
      return;
    }
    if (!isAnnouncement(msg) || msg.port < 1 || msg.port > 65535) return;
    if (this.room && msg.id === this.room.id) return;
    const previous = this.rooms.get(msg.id);
    // Prefer an address on the shared Wi-Fi subnet over later announcements from virtual adapters.
    if (previous && previous.address !== rinfo.address && Date.now() - previous.seen < ROOM_EXPIRE_MS) {
      const rank = ip => this.interfaces.findIndex(i => broadcastOf(ip, i.netmask) === i.broadcast);
      const old = rank(previous.address), next = rank(rinfo.address);
      if (old >= 0 && (next < 0 || old <= next)) return;
    }
    const room = {
      id: msg.id, name: String(msg.name || '').slice(0, 40), hostName: String(msg.hostName || '').slice(0, 24),
      address: rinfo.address, port: msg.port, players: msg.players | 0, meta: msg.meta || {}, seen: Date.now(),
    };
    const before = previous ? JSON.stringify({ ...previous, seen: 0 }) : '';
    this.rooms.set(msg.id, room);
    if (before !== JSON.stringify({ ...room, seen: 0 })) this.emit('rooms', this.listRooms());
  }

  expireRooms() {
    const now = Date.now();
    let changed = false;
    for (const [id, room] of this.rooms) if (now - room.seen > ROOM_EXPIRE_MS) { this.rooms.delete(id); changed = true; }
    if (changed) this.emit('rooms', this.listRooms());
  }

  listRooms() {
    return [...this.rooms.values()].map(({ seen, ...room }) => room).sort((a, b) => a.name.localeCompare(b.name));
  }

  announce(replyTo) {
    if (!this.room || this.internet || this.closed) return;
    const payload = Buffer.from(JSON.stringify({
      app: APP_ID, protocol: PROTOCOL_VERSION, id: this.room.id, name: this.room.name,
      hostName: this.room.hostName, port: this.peerPort, players: this.peer ? 2 : 1, meta: this.room.meta,
    }));
    if (replyTo) this.udp?.send(payload, this.discoveryPort, replyTo, () => {});
    else this.broadcast(payload);
  }

  // ---------- hosting ----------
  async host({ name, hostName, meta, transport = 'lan' }) {
    if (this.peer || this.connecting) throw Object.assign(new Error('already connected'), { code: 'busy' });
    if (this.closed) throw new Error('transport closed');
    this.stopHosting();
    const controller = this.hostController = new AbortController();
    const { signal } = controller;
    const internet = this.internet = transport === 'internet';
    const accept = (ws, remote) => {
      if (signal.aborted || this.peer) { ws.close(4001, 'room full'); return; }
      this.attachPeer(ws, 'host', remote);
    };
    try {
      if (internet) {
        const invite = await hostInternet(signal, ws => accept(ws, 'internet'), message => {
          if (signal.aborted) return;
          this.peer?.terminate();
          this.stopHosting();
          this.emit('error', { code: 'relay-closed', message });
        }, this.relayRequest);
        if (signal.aborted) return;
        this.invite = invite;
      } else {
        await this.startDiscovery();
        if (signal.aborted) return;
        const server = this.server = new WebSocketServer({ port: this.peerPort, maxPayload: 1 << 20 });
        await new Promise((resolve, reject) => {
          server.once('listening', resolve);
          server.once('close', resolve);
          server.once('error', e => reject(Object.assign(new Error(e.message), { code: e.code === 'EADDRINUSE' ? 'port-in-use' : 'listen' })));
        });
        if (signal.aborted) return;
        server.on('connection', (ws, req) => accept(ws, req.socket.remoteAddress));
      }
      this.room = { id: randomUUID(), name: name || '房间', hostName: hostName || os.hostname(), meta: meta || {} };
      if (!internet) {
        this.announceTimer = setInterval(() => this.announce(), ANNOUNCE_INTERVAL_MS);
        this.announce();
      }
      this.log('hosting room', transport);
      return this.hostingInfo();
    } catch (e) {
      if (signal.aborted) return;
      this.stopHosting();
      throw e;
    }
  }

  hostingInfo() {
    if (this.internet) return { transport: 'internet', roomId: this.room.id, invite: this.invite };
    return { port: this.peerPort, roomId: this.room.id, addresses: this.interfaces.map(i => i.address) };
  }

  stopHosting() {
    this.hostController?.abort();
    this.hostController = null;
    this.invite = null;
    this.internet = false;
    clearInterval(this.announceTimer);
    this.announceTimer = null;
    this.room = null;
    if (this.server) { try { this.server.close(); } catch {} this.server = null; }
  }

  // ---------- joining ----------
  join({ address, port, transport = 'lan' }) {
    if (this.closed || this.peer || this.room || this.hostController) return Promise.reject(Object.assign(new Error('already connected'), { code: 'busy' }));
    if (this.connecting) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const internet = transport === 'internet';
      const ws = this.connecting = internet ? joinInternet(address, this.relayRequest)
        : new WebSocket(`ws://${address}:${port || this.peerPort}`, { handshakeTimeout: 4000, maxPayload: 1 << 20 });
      const fail = e => {
        if (this.connecting !== ws) return resolve();
        this.connecting = null;
        reject(internet ? internetJoinError(e) : Object.assign(new Error(e.message), { code: 'connect' }));
      };
      ws.once('error', fail);
      ws.once('open', () => {
        if (this.connecting !== ws) { ws.terminate(); return resolve(); }
        this.connecting = null;
        ws.off('error', fail);
        const remote = internet ? 'internet' : address;
        this.attachPeer(ws, 'guest', remote);
        resolve({ remote });
      });
    });
  }

  attachPeer(ws, role, remote) {
    this.peer = ws;
    this.peerRole = role;
    let lastPong = Date.now();
    ws.on('pong', () => { lastPong = Date.now(); });
    const beat = setInterval(() => {
      if (Date.now() - lastPong > PEER_TIMEOUT_MS) { ws.terminate(); return; }
      try { ws.ping(); } catch {}
    }, PEER_HEARTBEAT_MS);
    ws.on('message', (data, isBinary) => {
      if (isBinary) return;
      this.emit('peer-message', data.toString('utf8'));
    });
    ws.on('close', (code, reason) => {
      clearInterval(beat);
      if (this.peer !== ws) return;
      this.peer = null;
      this.peerRole = null;
      const why = code === 4001 ? 'room-full' : Date.now() - lastPong > PEER_TIMEOUT_MS ? 'timeout' : String(reason || code);
      this.emit('peer-close', why);
      this.announce();
    });
    ws.on('error', () => {});
    this.emit('peer-open', { role, remote });
    this.announce();
  }

  send(text) {
    if (!this.peer || this.peer.readyState !== WebSocket.OPEN) return false;
    this.peer.send(text);
    return true;
  }

  leave() {
    const pending = this.connecting;
    this.connecting = null;
    pending?.terminate();
    if (this.peer) { const ws = this.peer; this.peer = null; this.peerRole = null; try { ws.close(1000, 'leave'); } catch {} }
    this.stopHosting();
  }

  async close() {
    this.closed = true;
    this.leave();
    for (const t of this.timers) clearInterval(t);
    this.timers = [];
    this.interfaces = [];
    await this.opening;
    this.opening = null;
    if (this.udp) { try { this.udp.close(); } catch {} this.udp = null; }
  }
}
