import { patchMethods } from './nativePatch.js';
import { CART_HP, CART_START } from './minecart.js';
import { LAST_LAWN_COL } from '../match/economy.js';

const native = name => globalThis.System?.get?.('chunks:///_virtual/' + name + '.ts');
const live = z => z?.node?.isValid && z.node.activeInHierarchy !== false && !z.dead && z.isAlive?.();
const silent = () => () => {};

function position(square, z, lane, x) {
  z.worldPositionX = square.getSquareWorldPosition(lane, 0).x + x * square.SquareWidth;
  z.judgeInLnC?.();
}

// Keep a real target in the lane even with zero passengers. GE then chooses
// targets and resolves hits in the same order as for tumbleweeds and walkers.
// The hitbox is private to the plant lawn, the visible cart is drawn by both HUDs.
export async function spawnMinecart(cc, square, lane, signal) {
  const cell = square?.getLnC?.(lane, LAST_LAWN_COL);
  const style = native('LnC')?.LnCSpawnZombieStyleEnum?.appear;
  const Rectangle = native('CharacterManager')?.Rectangle;
  const w = square?.SquareWidth, h = square?.SquareHeight;
  if (signal.aborted || !cc?.UIOpacity || !cell?.isInLawn?.() || !cell.SpawnZombieByZombieType ||
      !Number.isFinite(square.getSquareWorldPosition?.(lane, 0)?.x) ||
      !Number.isInteger(style) || !Rectangle?.createRectangleCenter || !(w > 0 && h > 0)) return;
  const [z] = await cell.SpawnZombieByZombieType('cowboy', style, false, .5, 0,
    { HideDirtSound: true }, false, false, false);
  if (!live(z)) return;
  let retired = false, restore, opacity, previous, hp = CART_HP;
  function detach() {
    if (retired) return;
    retired = true;
    restore?.();
    if (opacity && opacity.isValid !== false) opacity.opacity = previous;
  }
  function close() {
    if (retired) return;
    try {
      if (live(z)) {
        if (z.playDie) z.playDie(false, null, false, undefined, false, true, false);
        else z.node.destroy?.();
      }
    } finally { detach(); }
  }
  if (signal.aborted) { close(); return; }
  try {
    const walkSpeed = Math.abs(typeof z.walkPixelPerSecond === 'function'
      ? z.walkPixelPerSecond() : z.walkPixelPerSecond) / w;
    opacity = z.node.getComponent(cc.UIOpacity) ?? z.node.addComponent('cc.UIOpacity');
    if (!opacity || opacity.isValid === false) { close(); return; }
    previous = opacity.opacity;
    opacity.opacity = 0;
    restore = patchMethods(patch => {
      const hit = () => function (details) {
        const amount = typeof details === 'number' ? details : details?.damage;
        if (Number.isFinite(amount) && amount > 0) hp = Math.max(0, hp - amount);
        return hp;
      };
      if (!patch(z, 'bodyRecReal', () => function () {
        return Rectangle.createRectangleCenter({ x: this.worldPositionX, y: this.worldPositionY + h * .4 }, w * 1.1, h * .8);
      }, 'get') || !patch(z, 'characterUpdate', () => () => {
        opacity.opacity = 0;
        z.setBodyRec();
      }) || !patch(z, 'dealDamage', hit) || !patch(z, 'characterOnDisable', disable => function (...args) {
        detach();
        return disable.apply(this, args);
      })) throw new Error('missing cart hitbox hooks');
      patch(z, 'defaultDealDamage', hit);
      patch(z, 'specialAnimationListener', silent);
    });
    z.bodyRecHiddenCD = 0;
    function move(x) {
      if (retired) return;
      position(square, z, lane, x);
      z.setBodyRec();
    }
    move(CART_START);
    return { id: z.uuid, walkSpeed, move, close, health: () => !retired && live(z) ? hp : 0 };
  } catch (e) {
    close();
    throw e;
  }
}

// Ride the original component so health, armor, identity and existing statuses
// survive. Restore damage on ejection and AI only when landing/stun ends.
export function boardMinecart(square, z, lane) {
  if (!live(z) || z.hypnotized || (z.master && z.master !== z) || z.isBoss || z.isGargantuar || z.flying ||
      z.off_ground || z.knockBackTween || z.sandStormTween || z.changeLaneTween ||
      !(square?.SquareHeight > 0) || !(square.SquareWidth > 0)) return;
  const id = z.uuid, height = z.height || 0, hidden = z.bodyRecHiddenCD || 0;
  const display = z.body?.db, listener = z.animationListener;
  const frame = globalThis.System?.get?.('cc')?.dragonBones?.EventObject?.FRAME_EVENT ?? 'frameEvent';
  let released = false, protect, freeze, detached = false;
  const alive = () => !released && live(z) && z.uuid === id && !z.hypnotized;
  function unload() {
    if (!protect) return;
    protect();
    protect = null;
    z.bodyRecHiddenCD = hidden;
    z.setBodyRec?.();
  }
  function close() {
    if (released) return;
    released = true;
    try { unload(); }
    finally {
      freeze?.();
      if (z.uuid === id && z.node?.isValid) {
        if (detached) display.addEventListener(frame, listener, z);
        z.height = height;
        z.setBodyRec?.();
      }
    }
  }
  try {
    // DragonBones holds the original listener even after the instance is patched.
    if (typeof listener === 'function' && display?.removeEventListener && display.addEventListener) {
      display.removeEventListener(frame, listener, z);
      detached = true;
    }
    freeze = patchMethods(patch => {
      if (!patch(z, 'characterUpdate', () => () => {
        z.setBodyRec?.();
        z.shouldColor?.();
        z.shouldMaterial?.();
      }) || !patch(z, 'characterOnDisable', disable => function (...args) {
        close();
        return disable.apply(this, args);
      })) throw new Error('missing rider lifecycle hooks');
      patch(z, 'specialAnimationListener', silent);
      patch(z, 'animationListener', silent);
      patch(z, 'whenPlantDetected', silent);
    });
    protect = patchMethods(patch => {
      const ignore = () => () => z.health;
      if (!patch(z, 'dealDamage', ignore)) throw new Error('missing rider damage hook');
      patch(z, 'defaultDealDamage', ignore);
      patch(z, 'chomp', silent);
      patch(z, 'commonShotPopOnTouch', () => () => false);
    });
    z.bodyRecHiddenCD = 60;
    return {
      alive, unload, close,
      move(x, lift) {
        if (!alive()) return;
        position(square, z, lane, x);
        z.height = height + lift * square.SquareHeight;
        z.setBodyRec?.();
      },
    };
  } catch (e) {
    close();
    throw e;
  }
}
