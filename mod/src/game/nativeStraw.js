import { STRAW_RADIUS } from './desert.js';
import { LANES, LAST_LAWN_COL } from '../match/economy.js';
import { patchMethods } from './nativePatch.js';

const native = name => globalThis.System?.get?.('chunks:///_virtual/' + name + '.ts');

// Only narrow the pools while the native attack is resolving. Leave live
// registration lists, other attackers and the actual zombie objects untouched.
function limitLane(patch, lane, edge, forward, shield, skip = false) {
  for (const key of ['zombiePool', 'tombPool']) {
    patch(lane, key, read => function (...args) {
      if (skip) return [];
      const list = read.apply(this, args);
      const visible = list.filter(unit => {
        const span = unit.bodyRecReal?.prjX?.() ?? unit.bodyRec?.prjX?.();
        const x = (forward ? span?.x : span?.y) ?? unit.worldPositionX;
        return forward ? x < edge : x > edge;
      });
      if (shield && key === 'zombiePool') visible.push(shield);
      return visible;
    });
  }
}

// A piercing shot may cross an enemy and the shield in a single long frame.
// Let the native detector spend its piercing budget on the earlier hits first.
function shoot(shot, args, original, piercing, square, intercept, target, log) {
  const velocity = shot.linearVelocity;
  const dx = velocity?.x;
  if (shot.enemyType !== target || !shot.inLane || !shot.detectEnemyOn || shot.dead || shot.popWaiting ||
      !dx || Math.abs(velocity.y) > 1e-6 || shot.bodyLinearVelocity || shot.gravity || shot.LocatedZombie ||
      !Number.isInteger(shot.lIndex)) return original.apply(shot, args);

  let ran = false, result, blocked;
  try {
    const dt = args.at(-1);
    const dps = shot.DPS ?? shot.objdataOwn?.DPS;
    const amount = shot.damagePerHit ?? (dps > 0 && Number.isFinite(dt) ? dps * dt : shot.damage ?? shot.objdataOwn?.Damage);
    const damage = amount * (shot.damageScale ?? 1) * (shot.havePeaBuff ? 1.5 : 1);
    if (Number.isFinite(damage) && damage >= 0) {
      const rect = shot.bodyRec(), span = rect.prjX();
      const origin = square.getSquareWorldPosition(shot.lIndex, 0).x, width = square.SquareWidth;
      const from = ((dx > 0 ? span.x : span.y) - origin) / width;
      const to = ((dx > 0 ? span.y : span.x) - origin) / width;
      blocked = intercept(shot.lIndex, from, to, damage, edge => {
        const front = origin + edge * width;
        const earlier = unit => {
          if (shot.targetLocked && shot.targetLocked !== unit) return false;
          const body = shot.JudgesZombieBodyRecForShooter ? unit.bodyRecForShooter : unit.bodyRec;
          if (!body?.judgeCrossRec(rect)) return false;
          const bounds = body.prjX();
          return dx > 0 ? bounds.x < front : bounds.y > front;
        };
        if (!shot.inLane.zombiePool?.()?.some(earlier) && !shot.inLane.tombPool?.()?.some(earlier)) return false;
        if (!piercing && !shot.maxPierceAmount) return true;
        const restore = patchMethods(patch => limitLane(patch, shot.inLane, front, dx > 0));
        ran = true;
        try { result = original.apply(shot, args); }
        finally { restore?.(); }
        return shot.dead || shot.popWaiting || shot.dealtTargetAmount >= shot.maxPierceAmount;
      }) != null;
    }
  } catch (e) {
    if (ran) throw e;
    log('tumbleweed projectile: ' + e.message);
  }
  if (!blocked) return ran ? result : original.apply(shot, args);
  // pop() could spawn secondary projectiles on the far side of the shield.
  try { shot.playParticle?.(); shot.playPopSound?.(); }
  catch (e) { log('tumbleweed impact: ' + e.message); }
  shot.fade();
}

// Directional hits such as Laser Bean and Fume-shroom don't create a moving
// projectile. Let GE test the straw against the actual beam rectangle so that
// its range, damage boosts and continuous damage ticks still come from GE.
function lineAttack(plant, original, args, type, square, firstShield, Rectangle, stopped) {
  const lane = plant.inLane;
  const index = plant.lIndex ?? lane?.LaneIndex;
  if (!lane || !Number.isInteger(index)) return original.apply(plant, args);
  const wave = type === 'laserFood' && plant.foodShotZombies;
  if ((type === 'laserFood' || type === 'fumeFood') && (!plant.foodShooting || plant.fooding === false)) {
    return original.apply(plant, args);
  }
  const w = square.SquareWidth, h = square.SquareHeight;
  const start = wave ? plant.foodHitOldx - w / 4 :
    (plant[type]?.worldPosition?.x ?? plant.worldPositionX);
  const end = wave ? plant.foodHitPoint?.worldPosition?.x + w / 4 : undefined;
  const done = wave && stopped.get(plant) === wave;
  const lanes = type === 'spray' ? new Set([lane, lane.UpperLane, lane.LowerLane]) : [lane];
  const restore = patchMethods(patch => {
    for (const row of lanes) {
      const i = row === lane ? index : row?.LaneIndex;
      if (!Number.isInteger(i) || i < 0 || i >= LANES) continue;
      if (done) { limitLane(patch, row, 0, true, null, true); continue; }
      const origin = square.getSquareWorldPosition(i, 0);
      const from = (start - origin.x) / w, to = wave ? (end - origin.x) / w : LAST_LAWN_COL + 1;
      if (!(from <= to)) continue;
      const shield = firstShield(i, from, to);
      if (!shield) continue;
      const x = origin.x + shield.x * w;
      const y = (row.floorY ?? origin.y ?? plant.worldPositionY) + h * .4;
      const rect = Rectangle.createRectangleCenter({ x, y }, 2 * STRAW_RADIUS * w, 1.5 * h);
      // Provide a target only for this call. The real pools never own it.
      const straw = {
        bodyRec: rect, bodyRecReal: rect, bodyRecForShooter: rect, worldPositionX: x,
        knockBackable: false, isAlive: () => false, setPerfume() {}, setChill() {}, setFreeze() {},
        dealDamage(hit) {
          shield.absorb(typeof hit === 'number' ? hit : hit?.damage);
          if (wave) stopped.set(plant, wave);
        },
      };
      limitLane(patch, row, origin.x + shield.edge * w, true, straw);
    }
  });
  try { return original.apply(plant, args); }
  finally { restore?.(); }
}

export function interceptFlatShots(square, intercept, log = () => {}, firstShield) {
  const Shot = native('commonShot')?.commonShot;
  if (!(square?.SquareWidth > 0) || !Shot?.prototype.fade) return;
  const target = native('Character')?.CharacterType?.zombie ?? 0;
  const Rectangle = native('CharacterManager')?.Rectangle;
  const stopped = new Map(), resolving = new WeakSet();
  const restore = patchMethods(patch => {
    function wrap(piercing) {
      return original => function (...args) {
        if (resolving.has(this)) return original.apply(this, args);
        resolving.add(this);
        try { return shoot(this, args, original, piercing, square, intercept, target, log); }
        finally { resolving.delete(this); }
      };
    }
    if (!patch(Shot.prototype, 'detectEnemy', wrap(false))) return;
    // These projectiles replace the base detector. Electric peas inherit
    // cactusThorn. The saw and heavy cannonball deal damage during movement.
    for (const key of ['cactusThorn', 'boomerang', 'citronFoodPrj', 'goopeaFoodPrj',
      'grapeshotProjectile', 'infernoTornado', 'cranjellyPrj', 'stickyricePrj',
      'runningGuacodile', 'runningParsnip', 'iceweedSaw', 'coconutHeavy']) {
      const file = key === 'cranjellyPrj' ? 'cranjellyProjectile' : key;
      const proto = native(file)?.[key]?.prototype;
      const method = key === 'iceweedSaw' || key === 'coconutHeavy' ? 'onMoving' : 'detectEnemy';
      if (proto && Object.hasOwn(proto, method)) patch(proto, method, wrap(true));
    }
    // GE calls specialUpdate immediately after detectEnemy even on the frame
    // of a fade. Prevent an electric arc from jumping past an absorbed pea.
    patch(native('electricPea')?.electricPea?.prototype, 'specialUpdate', original => function (...args) {
      if (!this.dead) return original.apply(this, args);
    });
    if (!firstShield || !Rectangle?.createRectangleCenter || !(square.SquareHeight > 0)) return;
    for (const [file, method, type] of [
      ['LaserBean', '_shoot', 'beamPoint'], ['LaserBean', 'specialPlantUpdateForce', 'laserFood'],
      ['FumeShroom', '_shoot'], ['FumeShroom', 'specialPlantUpdate', 'fumeFood'],
      ['ShadowPeashooter', '_ray', 'peaSpawnpoint'], ['RedStinger', 'foodRay'],
      ['MirrorNut', 'death_shoot'],
      ['FireGourd', 'firingLoop', 'firePoint'], ['JackOLantern', 'burnEnemies'],
      ['PyreVine', 'burnEnemies'], ['SnapDragon', 'attackEnemies', 'spray'],
    ]) {
      patch(native(file)?.[file + 'Plant']?.prototype, method, original => function (...args) {
        return lineAttack(this, original, args, type, square, firstShield, Rectangle, stopped);
      });
    }
  });
  if (restore) restore.pendingWave = () => {
    for (const [plant, wave] of stopped) {
      if (plant.fooding && plant.foodShooting && !plant.dead && plant.node?.isValid !== false &&
          plant.node?.activeInHierarchy !== false && plant.foodShotZombies === wave) return true;
      stopped.delete(plant);
    }
    return false;
  };
  return restore;
}
