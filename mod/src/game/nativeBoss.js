import { patchMethods } from './nativePatch.js';

// Some bosses kill or move their targets directly, bypassing health entirely.
// Keep allies out of the native attack's search, including the landing callback
// shared by the world bosses. Never remove them from the actual lawn.
export function watchBossFriendlyFire(findClass) {
  function native(file, name = file) {
    try {
      const value = globalThis.System?.get?.('chunks:///_virtual/' + file + '.ts')?.[name];
      if (value) return value;
    } catch { /* Some components are registered only with Cocos. */ }
    return findClass?.(name);
  }
  const lane = native('Lane')?.prototype;
  const pool = native('CharacterManager', 'ZombiePool');
  let attack;
  function run(source, original, self, args) {
    const previous = attack;
    attack = source;
    try { return original.apply(self, args); }
    finally { attack = previous; }
  }
  const scope = kind => original => function (...args) {
    return run(kind && { kind, hypno: !!this.hypnotized }, original, this, args);
  };
  const targets = (kind, hypno) => original => function (...args) {
    if (attack?.kind === kind && attack.hypno === hypno) return [];
    return original.apply(this, args);
  };

  return patchMethods(patch => {
    patch(lane, 'zombiePool', targets('lane', false));
    patch(lane, 'hypnoZombiePool', targets('lane', true));
    patch(pool, 'pool', targets('board', false));
    patch(pool, 'hypnoPool', targets('board', true));
    // Registration needs the live array, even during a nested death or spawn.
    for (const key of ['registerZombie', 'deleteZombie']) patch(pool, key, scope(null));
    const plant = native('Plant')?.prototype;
    for (const key of ['kill', 'dealDamage']) patch(plant, key, scope(null));

    const boss = native('ZombossMechZombie')?.prototype;
    patch(boss, 'killInRange', scope('lane'));
    patch(boss, 'defaultExplodeAction', scope('board'));
    const beach = native('BeachZombossMechZombie')?.prototype;
    for (const key of ['_pullLeft', '_pullRight']) patch(beach, key, scope('lane'));
    const chi = native('KongfuBossChiZombie')?.prototype;
    patch(chi, 'rayUpdate', scope('lane'));
    patch(chi, 'roarAnimation', scope('board'));

    // Each shark, Dark missile and Dark/Dino fire gets a fresh exclusion list
    // from its owner. Follow that reference across delayed hits without
    // modifying the list or leaving a targeting scope open between frames.
    const owners = new WeakMap();
    patch(boss, 'basicWhiteList', read => function () {
      const list = read.call(this);
      if (Array.isArray(list)) owners.set(list, !!this.hypnotized);
      return list;
    }, 'get');
    patch(native('BeachZombossShark')?.prototype, 'animationListener', original => function (...args) {
      return run({ kind: 'lane', hypno: owners.get(this.whiteList) ?? false }, original, this, args);
    });
    patch(native('GroundFiresManager')?.prototype, 'registerJalapenoFire', original => function (fire, ...args) {
      const hypno = attack?.kind === 'trap' ? attack.hypno : owners.get(fire?.zombieWhiteList);
      if (fire?.hypnoIncluded === 2 && hypno !== undefined) {
        // GE uses 2 for both teams, 1 for hypnotized only and 0 for ordinary only.
        fire.hypnoIncluded = hypno ? 0 : 1;
      }
      return original.call(this, fire, ...args);
    });

    // Lost City's sandbag can trigger the same traps as ordinary units.
    // Carry the source only into callbacks and projectiles created by this hit.
    patch(native('lostcityZombossSandbag')?.prototype, 'specialOnGroundHit', scope('trap'));
    patch(native('trapThunderTile')?.prototype, 'scheduleOnce', original => function (callback, ...args) {
      if (attack?.kind !== 'trap') return original.call(this, callback, ...args);
      const strike = { kind: 'lane', hypno: attack.hypno };
      return original.call(this, function (...params) {
        return run(strike, callback, this, params);
      }, ...args);
    });
    const boulders = new WeakMap();
    patch(native('Projectiles', 'PrjFunctions'), 'lobOneCabbageOnPos', original => function (...args) {
      const result = original.apply(this, args);
      if (attack?.kind === 'trap') {
        const hit = { kind: 'lane', hypno: attack.hypno };
        result?.then?.(projectile => { if (projectile) boulders.set(projectile, hit); }, () => {});
      }
      return result;
    });
    const boulder = native('boulderPrj')?.prototype;
    patch(boulder, 'specialOnEnable', original => function (...args) {
      boulders.delete(this);
      return original.apply(this, args);
    });
    patch(boulder, 'detectEnemy', original => function (...args) {
      return run(boulders.get(this), original, this, args);
    });
  });
}
