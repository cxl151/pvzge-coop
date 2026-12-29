import { patchMethods } from './nativePatch.js';
import { HOVER_COL, TRANSPORT, TRANSPORT_HP, PARATROOPER, transportX } from './skyRaid.js';

const native = name => globalThis.System?.get?.('chunks:///_virtual/' + name + '.ts');
const live = z => z?.node?.isValid && z.node.activeInHierarchy !== false && z.isAlive?.();
function dismiss(z) {
  if (!live(z)) return;
  if (typeof z.playDie === 'function') z.playDie(false, null, false, undefined, false, true, false);
  else z.node.destroy?.();
}

// GE normally drops the passenger on deck. A landing in open sky would
// trigger playFall immediately. Keep the native chute open until the deck,
// using the ordinary walking and bite logic (including wind and stun).
function glideToDeck(imp, sky, signal) {
  const flying = imp.currentFlyZombie;
  const airborne = () => imp.inLnC?.getSquareType?.() === sky;
  let gliding = false;
  function glide() {
    gliding = true;
    imp.parachuting = true;
    imp.switching = false;
    imp.isWalking = true;
  }
  function close() {
    signal.removeEventListener('abort', close);
    restore();
    imp.currentFlyZombie = flying;
  }
  const restore = patchMethods(patch => {
    patch(imp, 'specialZombieOnLandingForced', land => function (...args) {
      if (!this.dead && airborne()) return glide();
      close();
      return land.apply(this, args);
    });
    patch(imp, 'specialZombieUpdate', update => function (...args) {
      // An already flying passenger may not dispatch the off_ground edge.
      if (!gliding && !this.off_ground && !this.knockBackTween && this.parachuting && airborne()) glide();
      if (!gliding) return update.apply(this, args);
      if (airborne()) return;
      close();
      // SkyImp only closes the chute on landing while switching is set.
      this.switching = true;
      this.parachuting = true;
      this.flying = false;
    });
    patch(imp, 'characterOnDisable', disable => function (...args) {
      close();
      return disable.apply(this, args);
    });
  });
  if (!restore) throw new Error('sky imp cannot glide');
  imp.currentFlyZombie = true;
  signal.addEventListener('abort', close, { once: true });
}

// Same appear, leap and open-parachute sequence as SkyDropShipZombie._spawn.
// Capture the launch point before the await: GE may pool the plane mid-drop.
async function dropImp(square, ship, col, lane, style, sky, signal) {
  const origin = square.getLnC(lane, HOVER_COL);
  const target = square.getLnC(lane, col)?.plantPoint?.worldPosition?.toVec2?.();
  if (!target || typeof origin?.SpawnZombieByZombieType !== 'function') return;
  const height = ship.height;
  const x = square.getSquareWorldPosition(lane, HOVER_COL).x, y = ship.worldPositionY;
  const [imp] = await origin.SpawnZombieByZombieType(PARATROOPER, style, false, .5, 0,
    { HideDirtSound: true }, false, false, false);
  if (!live(imp)) return;
  if (signal.aborted || typeof imp.leapTo !== 'function' || typeof imp.onThrownByDropShip !== 'function' ||
      typeof imp.specialZombieOnLandingForced !== 'function' || typeof imp.specialZombieUpdate !== 'function' ||
      typeof imp.characterOnDisable !== 'function') {
    dismiss(imp);
    return;
  }
  try {
    imp.reversed = false;
    imp.worldPositionX = x;
    imp.worldPositionY = y;
    imp.height = height;
    glideToDeck(imp, sky, signal);
    imp.leapTo(target, true, 1, height + 1, true, false, true);
    imp.onThrownByDropShip(ship);
    return imp.uuid;
  } catch (error) {
    dismiss(imp);
    throw error;
  }
}

export async function spawnSkyTransport(square, lane, signal) {
  const { LnCSpawnZombieStyleEnum: styles, SquareType } = native('LnC') ?? {};
  const Rectangle = native('CharacterManager')?.Rectangle;
  const cell = square?.getLnC?.(lane, HOVER_COL);
  const w = square?.SquareWidth, h = square?.SquareHeight;
  const start = square?.getSquareWorldPosition?.(lane, 0)?.x;
  if (signal.aborted || !Number.isInteger(styles?.appear) || SquareType?.sky == null ||
      typeof Rectangle?.createRectangleCenter !== 'function' || !cell?.isInLawn?.() ||
      typeof cell.SpawnZombieByZombieType !== 'function' || !Number.isFinite(start) || !(w > 0 && h > 0)) return;
  const [z] = await cell.SpawnZombieByZombieType(TRANSPORT, styles.appear, false, .5, 0,
    { HideDirtSound: true }, false, false, false);
  if (!live(z)) return;
  if (signal.aborted || typeof z.body?.playAnimation !== 'function' || typeof z.playDie !== 'function') {
    dismiss(z);
    return;
  }
  let restore, retired = false;
  function release() {
    if (retired) return;
    retired = true;
    restore?.();
  }
  function close() {
    if (retired) return;
    try { dismiss(z); } finally { release(); }
  }
  const move = col => {
    z.worldPositionX = start + col * w;
    z.judgeInLnC?.();
  };
  try {
    // The stock transport has a deliberately off-board hitbox. Give only
    // this instance a lane-height target extending up to its fuselage.
    restore = patchMethods(patch => {
      if (!patch(z, 'bodyRecReal', original => function () {
        if (!live(this)) return original.call(this);
        return Rectangle.createRectangleCenter({ x: this.worldPositionX, y: this.worldPositionY + .8 * h }, 1.4 * w, 1.6 * h);
      }, 'get') ||
          !patch(z, 'toughness', () => () => TRANSPORT_HP, 'get') ||
          !patch(z, 'specialZombieUpdate', () => () => {}) ||
          !patch(z, '_spawn', () => async () => {}) ||
          !patch(z, 'characterOnDisable', disable => function (...args) {
            release();
            return disable.apply(this, args);
          })) throw new Error('incompatible sky transport');
    });
    z.health = TRANSPORT_HP;
    z.isWalking = false;
    z.height_depth = h * .85;
    move(transportX(0));
    return {
      id: z.uuid, move, close,
      health: () => !retired && live(z) ? Math.min(TRANSPORT_HP, z.health) : 0,
      open: () => z.body.playAnimation('Jump', 1),
      drop: (col, lifetime) => dropImp(square, z, col, lane, styles.appear, SquareType.sky, lifetime),
    };
  } catch (e) {
    close();
    throw e;
  }
}
