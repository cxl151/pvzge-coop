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

export const NIGHT_STORM_SECONDS = 10;
export const FLASH_STARTS = [3, 7];
// The supplied clip is 24 fps. Each burst lasts 32 frames including the fade.
const BURST_FRAMES = 32;
export const LIGHT_SECONDS = BURST_FRAMES / 24;

export function nightStormFrame(age) {
  const time = age + 1e-8;
  if (!(age >= 0 && time < NIGHT_STORM_SECONDS)) return null;
  const index = FLASH_STARTS.findIndex(start => time >= start && time < start + LIGHT_SECONDS);
  const progress = index < 0 ? 0 : Math.max(0, age - FLASH_STARTS[index]) / LIGHT_SECONDS;
  return { age, flash: index + 1, progress };
}

// Measured from the 24 fps reference (17.708–19.042 s). First the sky
// flickers over a hidden scene, then a white afterglow reveals the live lawn.
// Sample by lawn time so neither display refresh rate nor latency sets the pace.
const sky = [243, 235, 139, 0, 247, 203, 102, 0];
// Convert mean luma over the board to white or black opacity relative to
// its clear frame. The scene itself is always the current match.
const afterglow = [208, 172, 9, 255, 192, 129, 0];
const dusk = [0, 5, 11, 16, 25, 54, 69, 98, 123, 154, 183, 224, 255];
const dark = { tone: 0, alpha: 255, visible: false, black: true };

function sample(values, position) {
  const i = Math.floor(position);
  const a = values[i], b = values[i + 1] ?? a;
  return Math.round(a + (b - a) * (position - i));
}

export function stormLight(frame, reduced = false) {
  if (!frame?.flash) return dark;
  const t = frame.progress * BURST_FRAMES + 1e-8;
  if (t < sky.length) {
    const tone = reduced ? 0 : sample(sky, t);
    return tone ? { tone, alpha: 255, visible: false, black: false } : dark;
  }
  const fade = t - (BURST_FRAMES + 1 - dusk.length);
  const reveal = t - sky.length;
  let alpha = 0;
  if (fade >= 0) alpha = sample(dusk, fade);
  else if (!reduced && reveal < afterglow.length) alpha = sample(afterglow, reveal);
  return { tone: fade >= 0 ? 0 : 255, alpha, visible: true, black: false, age: frame.age };
}

// Relative to viewport height so a wide screen gets more drops, not wider ones.
// Draw the same deterministic rain on the native layer and in the preview.
export function rainStreaks(width, height, age, line) {
  const count = Math.min(600, Math.ceil(150 * width / height));
  for (let i = 0; i < count; i++) {
    const x = (i * .61803398875 % 1) * width;
    const depth = (i * 73 % 107) / 107;
    const length = (.025 + depth * .062) * height;
    const phase = (i * i * .0193 + age * (1.08 + depth * 1.5)) % 1;
    const y = phase * (height + length) - length;
    line(x, y, x - length * .045, y + length);
  }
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
    if (!this.frame) this.restore();
    if (this.frame?.flash) {
      try { engine.playThunderSound?.(); }
      catch (e) { this.log('night storm: ' + e.message); }
    }
  }

  // The weather sits between the scene and the native controls. An older
  // engine with only render-texture tinting can handle solid black alone.
  render(engine, light) {
    try {
      this.restoreLawn ??= engine.blackoutLawn?.(light);
      if (this.restoreLawn?.refresh) {
        if (this.restoreLawn.refresh(light)) return true;
      } else if (this.restoreLawn && light.black) return true;
    } catch (e) { this.log('night storm projection: ' + e.message); }
    this.restore();
    return false;
  }

  restore() {
    try { this.restoreLawn?.(); }
    catch (e) { this.log('night storm cleanup: ' + e.message); }
    this.restoreLawn = null;
  }
}
