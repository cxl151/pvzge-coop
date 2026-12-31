import { isTrapCell } from '../../../shared/lostCityTraps.js';

export const TRAP_WARNING = 1.5;
const FALL_TICKS = 30;
export const TRAP_IMPACT = TRAP_WARNING + FALL_TICKS / 60;
export const TRAP_END = TRAP_IMPACT + .45;
const SANDBAG = 'zomboss_lostcity_sandbag';

// GE's real neutral sandbag handles collision, umbrella deflection, sound,
// cooldown reset and team protection. Never call trigger() a second time.
export function prepareSandbag(cc, square, lane, col) {
  if (!isTrapCell(lane, col)) return;
  const native = name => globalThis.System?.get?.('chunks:///_virtual/' + name + '.ts');
  const api = native('Projectiles')?.PrjFunctions;
  const team = native('Character')?.CharacterType?.default;
  const tile = square?.getLnC?.(lane, col)?.TrapTiles?.[0];
  const layer = square?.getLane?.(lane)?.prjLayer;
  if (!cc?.Vec2 || !api?.lobOneCabbageOnPos || !Number.isInteger(team) ||
      !square?.getSquareWorldPosition || !tile?.trigger || !layer || layer.isValid === false) return;
  return () => {
    // Do not launch into a replacement level after a scene transition.
    if (layer.isValid === false || square.getLane(lane)?.prjLayer !== layer ||
        square.getLnC(lane, col)?.TrapTiles?.[0] !== tile) return;
    const point = square.getSquareWorldPosition(lane, col, .5, .5);
    if (!Number.isFinite(point?.x) || !Number.isFinite(point.y)) return;
    const target = new cc.Vec2(point.x, point.y);
    return api.lobOneCabbageOnPos(SANDBAG, target.clone(), 680, layer, target, .75, team, FALL_TICKS, 0);
  };
}

// Keep the command pending until GE accepts the projectile. The referee can
// then refund failed launches without ever duplicating a successful drop.
export class TrapBombardment {
  constructor(items) { this.items = items; }

  async cast(lane, col) {
    if (!isTrapCell(lane, col)) return { ok: false, reason: 'trap-cell' };
    if (this.drop) return { ok: false, reason: 'busy' };
    const { engine, lifetime, now } = this.items;
    if (lifetime.signal.aborted) return { ok: false, reason: 'match-over' };
    const launch = engine.prepareSandbag?.(lane, col);
    if (!launch) return { ok: false, reason: 'unsupported' };
    this.drop = { lane, col, start: now() };
    try {
      await new Promise(resolve => { this.release = resolve; });
      if (lifetime.signal.aborted) return { ok: false, reason: 'match-over' };
      const shot = await launch();
      if (lifetime.signal.aborted) return { ok: false, reason: 'match-over' };
      if (!shot) return { ok: false, reason: 'spawn-failed' };
      // Resource loading can outlast the warning. Time the dust from release.
      this.drop.start = now() - TRAP_WARNING;
      this.drop.falling = true;
      return { ok: true, snapshot: true };
    } finally {
      if (!this.drop?.falling) this.drop = null;
    }
  }

  tick() {
    const age = this.items.now() - this.drop.start;
    if (this.release && age + 1e-8 >= TRAP_WARNING) {
      this.release();
      this.release = null;
    }
    if (this.drop.falling && age >= TRAP_END) this.drop = null;
  }

  close() {
    this.release?.();
    this.release = this.drop = null;
  }

  snapshot() {
    const { lane, col, start, falling } = this.drop;
    return [lane, col, Math.min(this.items.now() - start, falling ? TRAP_END : TRAP_WARNING)];
  }
}

// A replay restores only the targeting marker and dust. The existing
// projectile and trap streams carry the actual sandbag, boulders and fire.
export function readTrapDrop(frame, at) {
  if (!Array.isArray(frame) || frame.length !== 3 || !Number.isFinite(at)) return null;
  const [lane, col, age] = frame;
  if (!isTrapCell(lane, col) || !Number.isFinite(age) || age < 0 || age >= TRAP_END) return null;
  return { lane, col, start: at - age };
}
