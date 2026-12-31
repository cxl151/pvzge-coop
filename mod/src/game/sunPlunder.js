import { onLawn } from '../match/economy.js';
import { IDOL_HP, IDOL_CAP, IDOL_SECONDS, FLIGHT_SECONDS, FADE_SECONDS } from '../../../shared/sunPlunder.js';

export class SunPlunder {
  constructor(items) {
    this.items = items;
  }

  occupies(lane, col) {
    const site = this.pending ?? this.idol;
    return !!site && site.end == null && site.lane === lane && site.col === col;
  }

  async cast(lane, col, seq = 0) {
    const { engine, ctx, now, lifetime: { signal } } = this.items;
    if (signal.aborted) return { ok: false, reason: 'match-over' };
    if (this.pending || this.body) return { ok: false, reason: 'idol-active' };
    if (this.idol && !this.confirmed) return { ok: false, reason: 'busy' };
    if (!onLawn(lane, col) || col < 4 || ctx.entities.listInCell(lane, col,
      { kinds: ['plant', 'tomb'], alive: true }).length) return { ok: false, reason: 'idol-cell' };
    if (!engine.spawnSunIdol) return { ok: false, reason: 'unsupported' };
    this.pending = { lane, col };
    try {
      const body = await engine.spawnSunIdol(lane, col, (...args) => this.absorb(...args), signal);
      if (!body || signal.aborted) {
        body?.close();
        return { ok: false, reason: signal.aborted ? 'match-over' : 'idol-cell' };
      }
      this.body = body;
      this.idol = { lane, col, seq, start: now(), hp: IDOL_HP, stored: 0, flights: [], end: null };
      this.confirmed = false;
      return { ok: true, snapshot: true };
    } finally { this.pending = null; }
  }

  // Invoke the engine's removal synchronously, before native auto-collection.
  // A full idol leaves the drop and its original trajectory untouched.
  absorb(value, x, y, remove) {
    const idol = this.idol, now = this.items.now();
    if (!this.body || !Number.isInteger(value) || value <= 0 || idol.stored >= IDOL_CAP ||
        now - idol.start + 1e-8 >= IDOL_SECONDS || !(this.body.health() > 0)) return;
    const amount = Math.min(value, IDOL_CAP - idol.stored);
    remove(value - amount);
    idol.stored += amount;
    idol.flights.push({ x, y, start: now });
  }

  tick() {
    const idol = this.idol;
    if (!idol) return;
    const now = this.items.now();
    if (idol.end != null) {
      if (this.confirmed && now - idol.end >= FADE_SECONDS) this.idol = null;
      return;
    }
    idol.flights = idol.flights.filter(f => now - f.start < FLIGHT_SECONDS);
    try { idol.hp = Math.max(0, Math.min(IDOL_HP, this.body.health() || 0)); }
    catch (e) { this.items.log('idol health: ' + e.message); idol.hp = 0; }
    if (idol.hp > 0 && now - idol.start + 1e-8 < IDOL_SECONDS) return;
    idol.end = now;
    const body = this.body;
    this.release();
    if (!idol.hp && idol.stored) {
      try { body.scatter(idol.stored); }
      catch (e) { this.items.log('idol sun return: ' + e.message); }
    }
  }

  snapshot() {
    // A hit may land after the last tick and immediately before a reconnect.
    if (this.body) this.tick();
    const { lane, col, seq, start, hp, stored, flights, end } = this.idol;
    const now = this.items.now();
    return { lane, col, seq, hp, stored, age: now - start, ended: end == null ? null : now - end,
      flights: flights.map(f => [f.x, f.y, now - f.start]) };
  }

  // Keep the result until the helper echoes settlement, even across a disconnect.
  confirm(frame) {
    if (frame?.settled && frame.seq === this.idol?.seq) this.confirmed = true;
  }

  release() {
    try { this.body?.close(); }
    catch (e) { this.items.log('idol cleanup: ' + e.message); }
    this.body = null;
  }

  close() {
    this.release();
    this.idol = null;
  }
}
