// Native lawn adapter. Reports observations and runs only commands approved by the host helper.
import { M, SIDES, SNAPSHOT_MS, packEntity } from '../../../shared/protocol.js';
import { itemChoice, MAX_SPAWN_COL } from '../match/economy.js';
import { SceneItems, isPotion } from './items.js';

// The native zombie adapter only accepts columns 0-8 (probe: columns 9/10 -> cell-unavailable).
export const NATIVE_MAX_COL = 8;

export const SYNC_KINDS = ['plant', 'zombie', 'tomb'];   // tombs: Egypt's raise-dead graves

export class NativeLawn {
  constructor({ ctx, engine, send, world, botLawn = false, log = () => {}, trace = () => {}, onVisual = () => {} }) {
    this.onVisual = onVisual;
    this.ctx = ctx;
    this.engine = engine;
    this.send = send;
    this.world = world;
    this.botLawn = botLawn;
    this.log = log;
    this.trace = trace;
    this.traceSnapshotAt = -Infinity;
    this.ready = false;
    this.time = 0;
    this.items = new SceneItems({ ctx, engine, world, log, visual: v => this.emitVisual(v),
      moved: handles => this.announceMove(handles), now: () => this.time });
    this.commands = new Map();
    this.sequence = 0;
    this.tombTypes = [...new Set(world.items
      .filter(item => item.handler === 'necromancy')
      .map(item => item.type || 'gravestone_egypt'))];
    this.offs = [];
    this.running = false;
    this.ended = false;
    this.known = new Map();   // entity id -> packed tuple last sent
    this.plantActions = new Map();
    // Cocos can reuse a pooled component UUID after a death. Each lifetime gets its own wire id.
    this.zombies = new Map();
    this.deadZombies = new Set();
    this.zombieSequence = 0;
    this.paused = false;
  }

  begin() {
    const { ctx } = this;
    this.running = true;
    try { ctx.player.setSun(this.world.rules.sun_start); } catch (e) { this.log('setSun failed: ' + e.message); }
    this.releasePlantStart = this.engine.holdPlantStart?.();
    this.send({ k: M.NATIVE, event: 'ready', botLawn: this.botLawn });
    this.offs.push(ctx.clock.onTick(tick => this.tick(tick)));
    this.offs.push(ctx.runtime.setInterval(() => {
      if (this.engine.isPaused) this.reportPause(this.engine.isPaused());
      this.sendSnapshot();
    }, SNAPSHOT_MS));
    for (const kind of SYNC_KINDS.filter(kind => kind !== 'zombie')) {
      this.offs.push(ctx.entities.watch({ kind }, ev => this.onEntity(ev, kind), { emitInitial: true, emitRemoved: true, intervalMs: 100, fields: ['identity', 'alive'] }));
    }
    const stopPlantDefeats = this.engine.watchPlantDefeats?.((id, effect, source, position, before) => {
      if (!this.running) return;
      if (!this.forgetEntity(id) && before?.codename) {
        this.publish({ k: M.SPAWNED, e: packEntity(this.describeHandle(null, 'plant', before)) });
      }
      this.publish({ k: M.REMOVED, id, effect, source: this.zombies.get(source)?.id, position });
    }, id => !this.known.has(id));
    if (stopPlantDefeats) this.offs.push(stopPlantDefeats);
    if (this.world.rules.lawnmower) this.mowerWatch = this.engine.watchMowers?.((id, position, mower, direction) => {
      if (!this.running || !this.zombies.has(id)) return;
      this.deadZombies.add(id);
      this.retireZombie(id, { effect: 'mower', position, mower, direction });
    });
    this.offs.push(ctx.entities.watchDeath(ev => this.onDeath(ev)));
    this.watchProjectileImpacts();
    this.offs.push(ctx.game.watchState(ev => this.onState(ev.current), { intervalMs: 200 }));
    this.sendSnapshot();
  }

  onMessage(msg) {
    if (this.ended) return;
    if (msg.k === M.END) return this.conclude(msg);
    if (msg.k === M.BEGIN && !this.ready) {
      this.ready = true;
      this.releasePlantStart?.();
      this.releasePlantStart = null;
    }
    if (msg.k === M.RESYNC) this.sendSnapshot(true);
    if (msg.k === M.REMOVED && msg.id?.startsWith('z:')) {
      // The referee may confirm a missing lifetime before our second scan.
      // Never eliminate the next occupant of a recycled UUID.
      for (const [rawId, life] of this.zombies) {
        if (life.id !== msg.id) continue;
        this.releaseZombie(rawId);
        this.deadZombies.add(rawId);
        try {
          if (life.handle && !life.handle.signal?.aborted && life.handle.isAlive()) life.handle.eliminate();
        } catch (e) { this.log('confirmed removal: ' + e.message); }
        break;
      }
    }
    if (msg.k === M.PAUSE) {
      this.peerPaused = msg.paused;
      if (msg.paused) this.releasePeerPause ??= this.engine.holdPlantStart?.();
      else {
        this.releasePeerPause?.();
        this.releasePeerPause = null;
      }
    }
    if (msg.k === M.EXECUTE && this.running && this.ready) return this.onExecute(msg);
  }

  reportPause(paused) {
    if (!this.ready || this.releasePeerPause || this.paused === !!paused) return;
    this.paused = !!paused;
    this.send({ k: M.NATIVE, event: 'pause', paused: this.paused });
  }

  tick(tick) {
    if (!this.running || !this.ready) return;
    this.reportPause(tick.paused);
    if (!this.paused && !this.peerPaused && tick.deltaSeconds > 0) this.time += tick.deltaSeconds;
  }

  emitVisual(v, local = true) {
    if (!this.running) return;
    const packet = this.publish({ k: M.ITEM, ...v });
    if (local) this.onVisual(packet);
    return packet;
  }

  publish(msg) {
    const packet = { ...msg, frame: ++this.sequence, at: this.time };
    const sent = this.send(msg.k === M.REMOVED ? { ...packet, k: M.NATIVE, event: 'death' } : packet) !== false;
    if (msg.k === M.ANIMATION || msg.k === M.REMOVED || msg.k === M.SPAWNED) {
      const e = msg.e;
      this.trace(msg.k, { frame: packet.frame, at: packet.at, sent, id: msg.id ?? e?.[0],
        kind: e?.[1], type: e?.[2], effect: msg.effect, animation: msg.animation ?? e?.[9] });
    } else if (msg.k === M.SNAP && (msg.baseline || packet.at - this.traceSnapshotAt >= 2)) {
      this.traceSnapshotAt = packet.at;
      const zombies = msg.ents.filter(e => e[1] === 'zombie');
      this.trace('snapshot', { frame: packet.frame, at: packet.at, sent, baseline: msg.baseline, ready: msg.ready,
        entities: msg.ents.length, zombies: zombies.length, withoutAnimation: zombies.filter(e => !e[9]).length,
        sample: zombies.slice(0, 4).map(e => ({ id: e[0], type: e[2], animation: e[9], elevation: e[14], facing: e[15] })) });
    }
    return packet;
  }

  describeHandle(h, kind, snap = h.snapshot()) {
    let life, frame;
    if (kind === 'plant') {
      try {
        const animation = this.engine.plantAnimation?.(snap.id);
        if (animation) frame = { animation, boardX: snap.columnIndex };
      } catch {}
    }
    if (kind === 'zombie') {
      life = this.zombies.get(snap.id);
      if (life && h) life.handle = h;
      try { frame = this.engine.zombieFrame?.(snap.id, snap.laneIndex, snap.position?.x); } catch {}
      if (life && !life.unwatchDeath && Number.isInteger(snap.laneIndex)) {
        try {
          life.unwatchDeath = this.engine.watchZombieDeath?.(snap.id, snap.laneIndex, (details, dead) => {
            if (!this.running || this.zombies.get(snap.id) !== life) return;
            life.death = details;
            if (dead) this.queueDeath(snap.id, life);
          });
        } catch (e) { this.log('zombie death watch: ' + e.message); }
      }
      if (life && !life.unwatchAnimation && Number.isInteger(snap.laneIndex)) {
        try {
          life.unwatchAnimation = this.engine.watchZombieAnimation?.(snap.id, snap.laneIndex, animation => {
            if (this.running && this.zombies.get(snap.id) === life && !this.deadZombies.has(snap.id)) {
              this.publish({ k: M.ANIMATION, id: life.id, animation });
            }
          });
        } catch (e) { this.log('zombie animation watch: ' + e.message); }
      }
    }
    return {
      id: life?.id ?? snap.id, kind, type: life?.type || frame?.nativeType || snap.codename, lane: snap.laneIndex, col: snap.columnIndex,
      x: snap.position ? snap.position.x : null, hp: snap.health ? snap.health.totalCurrent : null,
      ...frame,
    };
  }

  forgetEntity(id) {
    try { this.plantActions.get(id)?.(); } catch {}
    this.plantActions.delete(id);
    return this.known.delete(id);
  }

  onEntity(ev, kind) {
    if (!this.running) return;
    if (ev.type === 'added' && ev.current?.alive && ev.current.codename && !this.known.has(ev.current.id)) {
      let tuple;
      try { tuple = packEntity(this.describeHandle(ev.handle, kind)); } catch { return; }
      this.known.set(ev.current.id, tuple);
      this.publish({ k: M.SPAWNED, e: tuple });
      if (kind === 'plant') {
        const id = ev.current.id;
        try {
          const off = this.engine.watchPlantAnimation?.(id, animation => {
            if (this.running && this.known.get(id) === tuple) this.publish({ k: M.ANIMATION, id, animation });
          });
          if (off) this.plantActions.set(id, off);
        } catch (e) { this.log('plant animation watch: ' + e.message); }
      }
    } else if (ev.type === 'removed' || (ev.type === 'changed' && ev.current && !ev.current.alive)) {
      const id = (ev.previous || ev.current).id;
      const current = this.known.get(id);
      const remove = () => {
        if (this.running && this.known.get(id) === current && this.forgetEntity(id)) this.publish({ k: M.REMOVED, id });
      };
      if (kind === 'plant') queueMicrotask(remove);  // A synchronous native burn or smash supplies the effect first.
      else remove();
    }
  }

  onDeath(ev) {
    if (!this.running) return;
    const before = ev.before;
    const life = this.zombies.get(before?.id);
    if (life) {
      try {
        const frame = this.engine.zombieFrame?.(before.id, before.laneIndex, before.position?.x);
        if (Number.isFinite(frame?.boardX)) life.lastPosition = [before.laneIndex, frame.boardX];
      } catch {}
      this.queueDeath(before.id, life);
      return;
    }
    if (before?.kind !== 'plant') return;
    this.onEntity({ type: 'removed', previous: before }, 'plant');
    if (isPotion(before.codename)) return;
    const sourceTeam = ev.source && (ev.source.team || (typeof ev.source.snapshot === 'function' ? ev.source.snapshot().team : null));
    if (sourceTeam && sourceTeam !== 'zombie') return;
    this.send({ k: M.NATIVE, event: 'plantKilled', id: before.id, cost: this.plantSunCost(before.codename) });
  }

  queueDeath(rawId, life) {
    if (this.deadZombies.has(rawId)) return;
    this.deadZombies.add(rawId);
    // A synchronous playDie or meetMower can supply the exact action after watchDeath fires.
    queueMicrotask(() => {
      if (this.running && this.zombies.get(rawId) === life) this.retireZombie(rawId);
    });
  }

  watchProjectileImpacts() {
    const { impacts } = this.ctx;
    try {
      if (!impacts?.supports('zombie', 'direct')) return;
      const off = impacts.watch(event => {
        const target = event.targetAfter;
        if (!this.running || !event.accepted || !target || !this.zombies.has(target.id)) return;
        if (!(event.targetBefore?.health?.totalCurrent > target.health?.totalCurrent)) return;
        try {
          this.publish({ k: M.IMPACT, e: packEntity(this.describeHandle(event.target, 'zombie', target)) });
        } catch (e) { this.log('projectile impact: ' + e.message); }
      }, { targetKind: 'zombie', impactKind: 'direct' });
      if (off) this.offs.push(off);
    } catch (e) { this.log('projectile impact watch: ' + e.message); }
  }

  plantSunCost(codename) {
    try {
      const props = this.ctx.plants.getProps(codename);
      const data = props?.objdata || props;
      return Number(data?.SunCost) || 0;
    } catch { return 0; }
  }

  onState(state) {
    if (!this.running || !state) return;
    if (state.outcome === 'lost' || state.phase === 'lost') this.send({ k: M.NATIVE, event: 'house' });
  }

  async onExecute(msg) {
    let outcome = this.commands.get(msg.seq);
    if (!outcome) {
      outcome = Promise.resolve().then(() => this.executeCommand(msg));
      this.commands.set(msg.seq, outcome);
    }
    const result = await outcome;
    if (this.running) this.send({ k: M.EXECUTED, seq: msg.seq, ...result });
  }

  async executeCommand({ id, lane, col, option }) {
    const base = [...this.world.zombies, ...this.world.items].find(card => card.id === id && card.enabled);
    const card = base && itemChoice(base, option);
    if (!this.running || !card) return { ok: false, reason: 'unknown-card' };
    if (card.kind === 'zombie' && this.engine.supportsZombie?.(card.type) === false) {
      return { ok: false, reason: 'native-zombie-required' };
    }
    let result;
    try {
      result = card.kind === 'zombie' ? await this.spawnZombie(card.type, lane, col) : await this.items.use(card, lane, col);
    } catch (e) {
      this.log('command failed: ' + e.message);
      result = { ok: false, reason: 'spawn-failed' };
    }
    if (result.ok && result.visual) this.emitVisual(result.visual, false);
    if (result.ok && result.snapshot) {
      try { this.sendSnapshot(); } catch (e) { this.log(card.handler + ' snapshot: ' + e.message); }
    }
    return { ok: result.ok, reason: result.ok ? null : result.reason || 'spawn-failed' };
  }

  // Off-board columns (9, 10) are accepted from the UI but spawn on the back line.
  async spawnZombie(type, lane, col) {
    const c = Math.min(col, NATIVE_MAX_COL, MAX_SPAWN_COL);
    const native = await this.engine.spawnZombieAt?.(type, lane, c);
    if (native != null) {
      const main = native[0];
      if (!main) return { ok: false, reason: 'spawn-failed' };
      this.announceZombie(main.uuid, type);
      return { ok: true, col: c };
    }
    const r = await this.ctx.spawns.spawn({ kind: 'zombie', type, at: { laneIndex: lane, columnIndex: c } });
    if (r.ok) {
      // the zombie, not its armour entity; announce it at once with the type it was spawned as
      const h = r.entities.find(e => e.kind === 'zombie') || r.entities[0];
      this.announceZombie(h.id, type, h);
      return { ok: true, col: c };
    }
    this.log(`spawn ${type} at ${lane},${c} refused: ${r.reason}`);
    return { ok: false, reason: 'spawn-failed' };
  }

  announceZombie(id, type, handle) {
    if (!this.running) return;
    this.deadZombies.delete(id);
    this.trackZombie(id, type);
    try {
      const h = handle || this.ctx.entities.list({ kind: 'zombie', alive: true }).find(e => e.id === id);
      if (h) this.publish({ k: M.SPAWNED, e: packEntity(this.describeHandle(h, 'zombie')) });
    } catch (e) { this.log('announce spawn failed: ' + e.message); }
  }

  trackZombie(rawId, nativeType) {
    const current = this.zombies.get(rawId);
    if (current) {
      // A snapshot can run before the spawn command completes and supply only the base type.
      if (!nativeType) return current;
      if (!current.type) {
        current.type = nativeType;
        return current;
      }
      this.retireZombie(rawId);
    }
    const life = { id: `z:${++this.zombieSequence}`, type: nativeType, missed: 0 };
    this.zombies.set(rawId, life);
    return life;
  }

  releaseZombie(rawId) {
    const life = this.zombies.get(rawId);
    if (!life) return;
    this.zombies.delete(rawId);
    try { life.unwatchAnimation?.(); } catch {}
    try { life.unwatchDeath?.(); } catch {}
    return life;
  }

  retireZombie(rawId, details) {
    const life = this.releaseZombie(rawId);
    if (!life) return;
    const death = details || life.death;
    this.publish({ k: M.REMOVED, id: life.id, ...death, position: death?.position ?? life.lastPosition });
  }

  announceMove(handles) {
    if (!this.running) return;
    const ents = [];
    for (const handle of handles) {
      try {
        this.trackZombie(handle.id);
        ents.push(packEntity(this.describeHandle(handle, 'zombie')));
      } catch (e) { this.log('announce movement: ' + e.message); }
    }
    if (ents.length) this.publish({ k: M.MOVED, ents });
  }

  sendSnapshot(baseline = false) {
    if (!this.running) return;
    const ents = [];
    const seenZombies = new Set();
    let scannedZombies = true;
    for (const kind of SYNC_KINDS) {
      try {
        for (const h of this.ctx.entities.list({ kind, alive: true })) {
          try {
            const snap = h.snapshot();
            if (!snap.alive) continue;
            if (kind === 'zombie') {
              if (seenZombies.has(snap.id)) continue;
              seenZombies.add(snap.id);
              if (this.deadZombies.has(snap.id)) continue;
              this.trackZombie(snap.id).missed = 0;
            }
            const d = this.describeHandle(h, kind, snap);
            if (d.type) ents.push(packEntity(d));
            else if (kind === 'zombie') scannedZombies = false;
          } catch { if (kind === 'zombie') scannedZombies = false; }
        }
      } catch (e) {
        if (kind === 'zombie') scannedZombies = false;
        this.log(`list ${kind} failed: ${e.message}`);
      }
    }
    if (scannedZombies) {
      for (const id of this.deadZombies) {
        if (!seenZombies.has(id)) this.deadZombies.delete(id);
      }
      for (const [id, life] of this.zombies) {
        if (!seenZombies.has(id) && ++life.missed >= 2) {
          // The helper decides missing lifetimes using complete scans and peer observations.
          // Release local hooks here even if a native death callback was missed.
          if (life.death) this.retireZombie(id);
          else this.releaseZombie(id);
        }
      }
    }
    for (const type of this.tombTypes) {
      try {
        for (const tomb of this.engine.listTombs?.(type) || []) {
          if (!ents.some(([, kind, , lane, col]) => kind === 'tomb' && lane === tomb.laneIndex && col === tomb.columnIndex)) {
            ents.push(packEntity({ id: tomb.id, kind: 'tomb', type, lane: tomb.laneIndex, col: tomb.columnIndex }));
          }
        }
      } catch (e) { this.log('list native tombs failed: ' + e.message); }
    }
    let sunDrops;
    try {
      this.sunDrops ??= this.engine.watchSunDrops?.();
      sunDrops = this.sunDrops?.snapshot();
    } catch (e) { this.log('sun snapshot: ' + e.message); }
    this.publish({ k: M.SNAP, baseline, scannedZombies, ents, sceneItems: this.items.snapshot(),
      ...(this.world.rules.lawnmower ? { mowers: this.engine.mowerLanes?.(), mowerFrames: this.mowerWatch?.snapshot() } : {}),
      ...(sunDrops ? { sunDrops } : {}) });
  }

  conclude({ winner, reason }) {
    const wasRunning = this.running;
    this.ended = true;
    this.stop();
    // Only touch the native level while it is ours and running (not after the player left it).
    if (wasRunning && reason !== 'left') {
      if (winner === SIDES.PLANT && reason !== 'native') {
        for (const z of safeList(this.ctx, { kind: 'zombie', alive: true })) { try { z.eliminate(); } catch {} }
        this.engine.forceWin();
      }
      if (winner === SIDES.ZOMBIE && reason === 'surrender') this.engine.forceLose();
    }
  }

  stop() {
    this.running = false;
    this.items.close();
    for (const id of this.plantActions.keys()) this.forgetEntity(id);
    for (const id of this.zombies.keys()) this.releaseZombie(id);
    this.mowerWatch?.close();
    this.mowerWatch = null;
    this.releasePeerPause?.();
    this.releasePeerPause = null;
    this.releasePlantStart?.();
    this.releasePlantStart = null;
    try { this.sunDrops?.close?.(); } catch (e) { this.log('sun cleanup: ' + e.message); }
    this.sunDrops = null;
    for (const off of this.offs.splice(0)) { try { off(); } catch {} }
  }
}

function safeList(ctx, query) {
  try { return ctx.entities.list(query); } catch { return []; }
}
