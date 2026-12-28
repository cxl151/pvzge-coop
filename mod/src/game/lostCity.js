import { LANES, LAST_LAWN_COL } from '../match/economy.js';
import { patchMethods } from './nativePatch.js';

// Stable order for both the level definition and the cooldown snapshot.
const traps = [
  ...Array.from({ length: LANES }, (_, row) => [LAST_LAWN_COL, row, 'flame', 7.5]),
  [0, 0, 'boulder_forward', 30],
  [0, 4, 'boulder_forward', 30],
  [2, 2, 'boulder_forward', 30],
];

export function lostCityTrapTiles() {
  return traps.map(([mX, mY, Group, RecoverDelay]) => ({ Group, RecoverDelay, Location: { mX, mY } }));
}

function trapAt(square, [col, row]) {
  return square.getLnC(row, col)?.TrapTiles?.[0];
}

export function lostCityTrapCooldowns(square) {
  if (!square?.getLnC) return;
  return traps.map(cell => Math.max(0, Math.round((trapAt(square, cell)?.recoverCD || 0) * 1000)));
}

// Mirrored spawns and interpolated positions must never set off a second
// attack. Only the plant lawn runs contact checks and sandbag hits.
export function mirrorLostCityTraps(square) {
  if (!square?.getLnC) return;
  const fire = globalThis.System?.get?.('chunks:///_virtual/GroundFire.ts');
  const green = fire?.GroundFireColorEnum?.green;
  const split = fire?.GroundFireSpreadStyleEnum?.split;
  const entries = new Map();
  function sync(cooldowns) {
    for (const [i, cell] of traps.entries()) {
      const [, , group, delay] = cell;
      const tile = trapAt(square, cell);
      if (!tile) continue;
      if (!entries.has(tile)) {
        const restore = patchMethods(patch => {
          patch(tile, 'specialTileUpdate', () => () => {});
          patch(tile, 'trigger', () => () => {});
        });
        entries.set(tile, { restore, left: 0 });
      }
      const entry = entries.get(tile);
      const ms = cooldowns?.[i];
      if (!Number.isInteger(ms) || ms < 0 || ms > delay * 1000) continue;
      const left = ms / 1000;
      // A sandbag can retrigger a tile before its ordinary cooldown ends.
      const triggered = left > entry.left;
      const recovered = !left && entry.left > 0;
      entry.left = tile.recoverCD = left;
      if (!triggered && !recovered) continue;
      tile.IdleAnmList = [left ? 'Idle_Down' : 'Idle'];
      tile.playIdle?.();
      const age = delay - left;
      if (recovered || age < .25) tile.playTrigger?.();
      if (!triggered || group !== 'flame') continue;
      // addLaneFire creates the displays alone. GE's damage manager and
      // boulder collision logic run only on the lawn, never on the replica.
      const duration = tile.objdataOwn?.FlameDuration - age;
      if (duration > 0 && Number.isInteger(green) && Number.isInteger(split)) {
        tile.inLnC?.addLaneFire?.(duration, 4, green, split);
      }
    }
  }
  return {
    sync,
    close() {
      for (const { restore } of entries.values()) restore?.();
      entries.clear();
    },
  };
}

export const NIGHT_STORM_SECONDS = 6;
export const FLASH_STARTS = [2, 4];
const LIGHT_SECONDS = 1;

// The return to daylight at six seconds is silent. Only the two windows
// below trigger thunder, even when a frame arrives late or after a pause.
export function nightStormFrame(age) {
  const time = age + 1e-8;
  if (!(age >= 0 && time < NIGHT_STORM_SECONDS)) return null;
  const index = FLASH_STARTS.findIndex(start => time >= start && time < start + LIGHT_SECONDS);
  const progress = index < 0 ? 0 : Math.max(0, age - FLASH_STARTS[index]) / LIGHT_SECONDS;
  return { age, flash: index + 1, progress };
}

// Only the plant lawn owns a storm. The zombie replica never receives an
// item event, a sound request or a visual state for it.
export class NightStorm {
  constructor(items) {
    this.start = items.now();
    this.log = items.log;
    this.update(items);
  }

  update({ now, engine }) {
    const previous = this.frame;
    this.frame = nightStormFrame(now() - this.start);
    if (previous?.flash === this.frame?.flash) return;
    this.restore();
    if (!this.frame) return;
    try {
      if (this.frame.flash) engine.playThunderSound?.();
      else this.restoreLawn = engine.blackoutLawn?.();
    } catch (e) { this.log('night storm: ' + e.message); }
  }

  // Pausing stops the lawn clock. Keep drawing its last frame, including
  // when the DOM is the only thing hiding the lawn.
  overlayFrame() {
    if (!this.restoreLawn) return this.frame;
    try {
      // The upper camera can be hidden and shown again while time is frozen.
      return this.restoreLawn.refresh?.() === false ? this.frame : null;
    } catch (e) { this.log('night storm projection: ' + e.message); }
    this.restore();
    return this.frame;
  }

  restore() {
    try { this.restoreLawn?.(); }
    catch (e) { this.log('night storm cleanup: ' + e.message); }
    this.restoreLawn = null;
  }
}
