// One referee per match, in the hosting helper. Sender identity comes from the
// local bridge / guest socket, never from a side or winner supplied by a mod.
import { M, SIDES, otherSide, RECONNECT_WINDOW_MS } from '../../shared/protocol.js';
import { MatchEconomy } from '../../mod/src/match/economy.js';

const { PLANT, ZOMBIE } = SIDES;
const BOARD = new Set([M.SPAWNED, M.ANIMATION, M.MOVED, M.IMPACT, M.ITEM, M.SNAP]);

export class Referee {
  constructor({ matchId, hostSide, world, testMode, deliver }) {
    this.matchId = matchId;
    this.hostSide = hostSide;
    this.deliver = deliver;
    this.econ = new MatchEconomy(world, {}, { testMode });
    this.ready = false;
    this.paused = new Set();
    this.commands = new Map();
    this.pendingItems = new Set();
    this.live = new Map();
    this.missing = new Set();
    this.localDeaths = new Set();
    this.retired = new Set();
    this.recentDeaths = [];
    this.credited = new Set();
    this.visuals = new Map();
    this.frame = 0;
    this.sample = 0;
    this.terminal = null;
    this.away = false;
  }

  both(packet) {
    this.deliver(PLANT, packet);
    this.deliver(ZOMBIE, packet);
  }

  // Only the helper advances the match clock. Native pause reports cannot add time.
  tick(seconds) {
    if (!this.ready || this.terminal || this.away || this.paused.size) return;
    this.econ.tick(seconds);
    if (this.econ.timeLeft <= 0) this.finish(PLANT, 'timer');
  }

  disconnect() {
    if (this.terminal || this.away) return;
    this.away = true;
    this.timeout = setTimeout(() => this.finish(this.hostSide, 'disconnect'), RECONNECT_WINDOW_MS);
  }

  resume() {
    clearTimeout(this.timeout);
    this.away = false;
    if (this.terminal) return this.both(this.terminal);
    this.paused.clear();
    this.both({ k: M.PAUSE, paused: false });
    if (this.ready) this.begin();
    this.deliver(PLANT, { k: M.RESYNC });
    for (const request of this.commands.values()) {
      if (request.execute) this.deliver(PLANT, request.execute);
    }
  }

  close() { clearTimeout(this.timeout); }

  begin() {
    this.ready = true;
    this.both({ k: M.BEGIN, econ: this.econ.state(), matchS: this.econ.rules.match_s, botLawn: this.botLawn });
  }

  receive(side, msg) {
    if (this.terminal || this.away || msg.matchId !== this.matchId) return;
    if (msg.k === M.CMD && (msg.op === 'surrender' || msg.op === 'left')) {
      return this.finish(otherSide(side), msg.op);
    }
    if (msg.k === M.NATIVE) return this.observe(side, msg);
    if (side === ZOMBIE) {
      if (msg.k === M.LOADOUT && !this.hasCards && Array.isArray(msg.zombies)) {
        this.econ.setLoadout(msg);
        this.hasCards = true;
        if (this.lawnReady) this.begin();
      } else if (msg.k === M.CMD) return this.command(msg);
      return;
    }
    if (msg.k === M.EXECUTED) return this.executed(msg);
    if (BOARD.has(msg.k) && this.lawnReady) this.board(msg);
  }

  observe(side, msg) {
    if (msg.event === 'pause') {
      if (!this.ready || typeof msg.paused !== 'boolean' || this.paused.has(side) === msg.paused) return;
      if (msg.paused) this.paused.add(side);
      else this.paused.delete(side);
      this.deliver(otherSide(side), { k: M.PAUSE, paused: msg.paused });
      return;
    }
    if (msg.event === 'death') {
      if (!this.lawnReady || typeof msg.id !== 'string' || this.retired.has(msg.id)) return;
      if (msg.id.startsWith('z:') && !this.live.has(msg.id)) return;
      if (side === PLANT) {
        if (!this.acceptSample(msg)) return;
        this.remove(msg);
      } else if (this.live.has(msg.id)) {
        // A local disappearance can be a real death or an early model recycle.
        // Corroborate against the next native scan before committing a verdict.
        this.localDeaths.add(msg.id);
        if (this.localDeaths.size === 1) this.deliver(PLANT, { k: M.RESYNC });
      }
      return;
    }
    if (side !== PLANT) return;
    if (msg.event === 'ready' && !this.lawnReady) {
      this.lawnReady = true;
      this.botLawn = msg.botLawn === true;
      if (this.hasCards) this.begin();
    } else if (this.ready && msg.event === 'house') {
      this.finish(ZOMBIE, 'house');
    } else if (this.ready && msg.event === 'plantKilled' && typeof msg.id === 'string' &&
        !this.credited.has(msg.id) && Number.isFinite(msg.cost) && msg.cost >= 0) {
      this.credited.add(msg.id);
      this.econ.onPlantKilled(msg.cost);
    }
  }

  command(msg) {
    const { seq, id, lane, col, option, op } = msg;
    if (!Number.isSafeInteger(seq) || seq < 0 || typeof id !== 'string') return;
    const previous = this.commands.get(seq);
    if (previous) {
      if (previous.result) this.ack(seq, previous.result);
      return;
    }
    const reject = reason => this.ack(seq, { ok: false, reason });
    if (!this.ready) return reject('not-running');
    if (this.paused.size) return reject('busy');
    if (this.pendingItems.has(id)) return reject('busy');
    const check = this.econ.validate(id, lane, col, option);
    if (!check.ok) return reject(check.reason);
    const { card } = check;
    if (op !== (card.kind === 'zombie' ? 'placeZombie' : 'useItem')) return reject('unknown-card');
    if (card.kind === 'item') this.pendingItems.add(id);
    this.econ.commit(card);
    const execute = { k: M.EXECUTE, seq, id, lane, col, option };
    this.commands.set(seq, { card, execute });
    return this.deliver(PLANT, execute);
  }

  executed({ seq, ok, reason }) {
    const pending = this.commands.get(seq);
    if (!pending?.execute) return;
    this.pendingItems.delete(pending.card.id);
    if (ok !== true) this.econ.refund(pending.card);
    this.ack(seq, { ok: ok === true, reason: ok === true ? null : String(reason || 'spawn-failed') });
  }

  ack(seq, result) {
    this.commands.set(seq, { result });
    this.both({ k: M.ACK, seq, ...result, econ: this.econ.state() });
  }

  acceptSample(msg) {
    if (!Number.isSafeInteger(msg.frame) || msg.frame <= this.sample) return false;
    this.sample = msg.frame;
    return true;
  }

  remove({ id, effect, source, position, mower, direction, flags, animation }) {
    if (this.retired.has(id)) return;
    this.live.delete(id);
    this.missing.delete(id);
    this.localDeaths.delete(id);
    const packet = { k: M.REMOVED, id, frame: ++this.frame, at: this.econ.t,
      effect, source, position, mower, direction, flags, animation };
    if (id.startsWith('z:')) {
      this.retired.add(id);
      this.recentDeaths.push(packet);
      if (this.recentDeaths.length > 96) this.recentDeaths.shift();
    }
    this.both(packet);
  }

  reconcile(ents) {
    const present = new Set(ents.map(e => e[0]));
    for (const [id, kind] of this.live) {
      if (present.has(id)) {
        this.missing.delete(id);
      } else if (this.localDeaths.has(id) || this.missing.has(id)) {
        // Matching death + absence, or two clean scans missing the same lifetime.
        this.remove({ id });
      } else if (kind === 'zombie') this.missing.add(id);
      else this.live.delete(id);
    }
    this.localDeaths.clear();
  }

  board(msg) {
    if (!this.acceptSample(msg)) return;
    const { k, id } = msg;
    const at = this.econ.t;
    const valid = e => Array.isArray(e) && typeof e[0] === 'string' && !this.retired.has(e[0]);
    if (k === M.SNAP || k === M.MOVED) {
      if (!Array.isArray(msg.ents)) return;
      msg = { ...msg, ents: msg.ents.filter(valid) };
      if (k === M.SNAP && msg.scannedZombies !== false) this.reconcile(msg.ents);
      for (const e of msg.ents) this.live.set(e[0], e[1]);
    } else if (k === M.SPAWNED || k === M.IMPACT) {
      if (!valid(msg.e)) return;
      this.live.set(msg.e[0], msg.e[1]);
      if (k === M.SPAWNED && msg.e[1] === 'plant') this.credited.delete(msg.e[0]);
    } else if (k === M.ANIMATION) {
      if (typeof id !== 'string' || this.retired.has(id)) return;
    }
    const packet = { ...msg, frame: ++this.frame, at };
    delete packet.matchId;
    if (k === M.ITEM) {
      if (Number.isFinite(msg.replayUntil)) packet.replayUntil = at + (msg.replayUntil - msg.at);
      this.visuals.set(msg.frame, packet);
    }
    if (k === M.SNAP) {
      if (this.econ.rules.lawnmower && Array.isArray(msg.mowers)) {
        msg.mowers.slice(0, 5).forEach((idle, i) => {
          if (this.mowers?.[i] && idle === false) this.econ.onMowerTriggered();
        });
        this.mowers = msg.mowers;
      }
      packet.ready = this.ready;
      packet.econ = this.econ.state();
      packet.botLawn = this.botLawn;
      this.recentDeaths = this.recentDeaths.filter(d => at - d.at <= 1);
      packet.deaths = this.recentDeaths.slice();
      // References inside snapshots must use the same frame numbers as the accepted events.
      const scene = packet.sceneItems = { ...msg.sceneItems };
      for (const key of ['storms', 'recentVisuals']) {
        if (Array.isArray(scene[key])) scene[key] = scene[key].map(v => this.visuals.get(v?.frame)).filter(Boolean);
      }
      for (const [key, visual] of this.visuals) if (at - visual.at > 5) this.visuals.delete(key);
    }
    this.both(packet);
  }

  finish(winner, reason) {
    if (this.terminal) return;
    this.close();
    this.terminal = { k: M.END, winner, reason, t: Math.round(this.econ.t), stats: { ...this.econ.stats } };
    this.both(this.terminal);
  }
}
