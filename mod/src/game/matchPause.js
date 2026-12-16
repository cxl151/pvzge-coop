import { M, PAUSE_REFRESH_MS, SNAPSHOT_MS } from '../../../shared/protocol.js';

// Only release a pause we actually acquired. The player's own pause menu can
// already be open when a peer pauses or the connection drops.
export class MatchPause {
  constructor(engine, send) {
    this.engine = engine;
    this.send = send;
    this.local = this.peer = this.disconnected = false;
  }

  get held() { return this.local || this.peer || this.disconnected; }

  start(ctx) {
    // Native ticks can stop completely while the pause menu is open.
    this.off = ctx.runtime?.setInterval?.(() => this.sample(), SNAPSHOT_MS);
    this.sample();
  }

  sample(paused = this.engine?.isPaused?.(), force = false) {
    if (this.release) {
      // A native menu can unpause the scene while the other player still holds it.
      if (paused !== false) return;
      this.release();
      this.release = null;
    }
    const local = paused == null ? this.local : !!paused;
    const now = Date.now();
    if (force || local !== this.local || (local && now - this.reportedAt >= PAUSE_REFRESH_MS)) {
      this.local = local;
      this.reportedAt = now;
      this.send({ k: M.NATIVE, event: 'pause', paused: local });
    }
    this.apply();
  }

  apply() {
    if (this.peer || this.disconnected) {
      if (!this.local) this.release ??= this.engine?.holdPlantStart?.();
    } else {
      this.release?.();
      this.release = null;
    }
  }

  setPeer(paused) {
    this.peer = paused;
    this.apply();
  }

  setDisconnected(away) {
    this.disconnected = away;
    this.apply();
    if (!away && !this.release) this.sample(undefined, true);
  }

  stop() {
    this.off?.();
    this.off = null;
    this.peer = this.disconnected = this.local = false;
    this.apply();
  }
}
