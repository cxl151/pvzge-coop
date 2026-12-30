import { patchMethods } from './nativePatch.js';
import { IDOL_HP } from '../../../shared/sunPlunder.js';

const native = name => globalThis.System?.get?.('chunks:///_virtual/' + name + '.ts');

// Sky and plant producers both call sunflower.produceSun. Keep the native
// array for callers that set velocities or collect immediately after spawn.
function intercept(drops, produce, receiver, square, absorb) {
  const origin = square.getSquareWorldPosition(0, 0);
  for (const drop of drops) {
    if (drop.collected || ![5, 25, 50, 75].includes(drop.value) || typeof drop.shrink !== 'function') continue;
    const x = (drop.worldPositionX - origin.x) / square.SquareWidth;
    const y = (origin.y - drop.worldPositionY - drop.height) / square.SquareHeight;
    absorb(drop.value, x, y, remainder => {
      // Do not count change as new production or feed it back to this hook.
      if (remainder) produce.call(receiver, remainder, drop.worldPosition, drop.height, false);
      drop.shrink(.08);
    });
  }
}

export async function spawnSunIdol(cc, square, lane, col, absorb, signal, log = () => {}) {
  const cell = square?.getLnC?.(lane, col);
  const source = native('Sunflower')?.sunflower;
  if (!cell?.isInLawn?.() || cell._tombwaiting || cell.plantSpawning || !cell.tombable?.(true, true) ||
      cell.getAllPlants().length || !source?.produceSun || !cc?.UIOpacity || signal.aborted) return;
  // A distinct grid type keeps this hitbox out of the Egyptian resurrection pool.
  const tomb = await cell.SpawnGridItem('gravestone_tutorial', false, false, false, true, false);
  if (!tomb || cell.tombstone !== tomb || !tomb.isAlive()) return;
  if (signal.aborted || cell.getAllPlants().length) { tomb.die(false); return; }

  let retired = false, undo, opacity, previous;
  const alive = () => !retired && tomb.node?.isValid && cell.tombstone === tomb && tomb.isAlive();
  function detach() {
    if (retired) return;
    retired = true;
    undo?.();
    if (opacity && opacity.isValid !== false) opacity.opacity = previous;
  }
  function close() {
    const remove = alive();
    detach();
    if (remove) tomb.die(false);
  }
  try {
    opacity = tomb.node.getComponent(cc.UIOpacity) ?? tomb.node.addComponent('cc.UIOpacity');
    if (!opacity || opacity.isValid === false) { close(); return; }
    previous = opacity.opacity;
    undo = patchMethods(patch => {
      // Restore before the pool can lend this component to another grid item.
      const retire = original => function (...args) {
        detach();
        return original.apply(this, args);
      };
      if (!patch(tomb, 'die', retire) || !patch(tomb, 'characterOnDisable', retire) ||
          !patch(tomb, 'toughness', () => () => IDOL_HP, 'get') ||
          !patch(source, 'produceSun', produce => function (...args) {
            const drops = produce.apply(this, args);
            try {
              if (alive() && !signal.aborted && Array.isArray(drops)) intercept(drops, produce, this, square, absorb);
            } catch (e) { log('idol capture: ' + e.message); }
            return drops;
          })) throw new Error('Sun idol hooks unavailable');
    });
    // Tomb.hidden would also disable projectile collision.
    opacity.opacity = 0;
    tomb.health = IDOL_HP;
    tomb.onDamaged(IDOL_HP, IDOL_HP, false);
    tomb.setBodyRec();
  } catch (e) {
    close();
    throw e;
  }
  return {
    health: () => alive() ? tomb.health : 0,
    close,
    scatter(value) {
      let remaining = value;
      try {
        const point = square.getSquareWorldPosition(lane, col);
        const count = Math.floor(value / 25) + (value % 25) / 5;
        for (let i = 0; i < count; i++) {
          const amount = remaining >= 25 ? 25 : 5;
          const [drop] = source.produceSun(amount, point, square.SquareHeight * .55, false);
          if (!drop) throw new Error('missing sun');
          remaining -= amount;
          // At the right edge, fan toward the lawn only.
          const velocity = col === 8 ? -1 - i : (i - (count - 1) / 2) * 2;
          if (drop.linearVelocity) drop.linearVelocity.x = velocity;
        }
      } catch (e) {
        log('idol drop failed: ' + e.message);
        if (remaining) native('SunCount')?.SunCount?.component?.SunAdd(remaining);
      }
    },
  };
}
