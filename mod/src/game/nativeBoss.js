import { patchMethods } from './nativePatch.js';

// Both stepped-on traps and boss sandbags use this synchronous collision path.
let boulderHits = 0;
export const isBoulderHit = () => boulderHits > 0;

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

    // Sky storms inherit the Eighties wave's collision check. Both launchers
    // set the target team on the shot, but the native toss searches both pools.
    const zombieType = native('Character', 'CharacterType')?.zombie ?? 0;
    patch(native('speakerWave')?.prototype, 'detectEnemy', original => function (...args) {
      return run({ kind: 'lane', hypno: this.enemyType === zombieType }, original, this, args);
    });

    // Each shark, Dark missile and Dark/Dino fire gets a fresh exclusion list
    // from its owner. Follow that reference across delayed hits without
    // modifying the list or leaving a targeting scope open between frames.
    const listHypno = new WeakMap();
    patch(boss, 'basicWhiteList', read => function () {
      const list = read.call(this);
      if (Array.isArray(list)) listHypno.set(list, !!this.hypnotized);
      return list;
    }, 'get');
    patch(native('BeachZombossShark')?.prototype, 'animationListener', original => function (...args) {
      return run({ kind: 'lane', hypno: listHypno.get(this.whiteList) ?? false }, original, this, args);
    });
    patch(native('GroundFiresManager')?.prototype, 'registerJalapenoFire', original => function (fire, ...args) {
      const hypno = attack?.kind === 'trap' ? attack.hypno : listHypno.get(fire?.zombieWhiteList);
      if (fire?.hypnoIncluded === 2 && hypno !== undefined) {
        // GE uses 2 for both teams, 1 for hypnotized only and 0 for ordinary only.
        fire.hypnoIncluded = hypno ? 0 : 1;
      }
      return original.call(this, fire, ...args);
    });

    // GE launches the sandbag with a neutral enemyType and no caster field.
    // Capture the team when the boss calls the launcher, before its first await.
    const sandbag = native('lostcityZombossSandbag')?.prototype;
    const boulder = native('boulderPrj')?.prototype;
    const projectileSources = new WeakMap();
    patch(native('LostcityZombossMechZombie')?.prototype, '_dropSandBag', scope('drop'));
    patch(native('Projectiles', 'PrjFunctions'), 'lobOneCabbageOnPos', original => function (...args) {
      const source = attack;
      const result = original.apply(this, args);
      if (source?.kind === 'drop' || source?.kind === 'trap') {
        const hit = { kind: source.kind === 'drop' ? 'trap' : 'lane', hypno: source.hypno };
        result?.then?.(shot => { if (shot) projectileSources.set(shot, hit); }, () => {});
      }
      return result;
    });
    for (const proto of [sandbag, boulder]) {
      patch(proto, 'specialOnEnable', original => function (...args) {
        projectileSources.delete(this);
        return original.apply(this, args);
      });
    }
    patch(sandbag, 'specialOnGroundHit', original => function (...args) {
      const hit = projectileSources.get(this) ?? { kind: 'trap', hypno: false };
      return run(hit, original, this, args);
    });
    patch(native('trapThunderTile')?.prototype, 'scheduleOnce', original => function (callback, ...args) {
      if (attack?.kind !== 'trap') return original.call(this, callback, ...args);
      const strike = { kind: 'lane', hypno: attack.hypno };
      return original.call(this, function (...params) {
        return run(strike, callback, this, params);
      }, ...args);
    });
    patch(boulder, 'detectEnemy', original => function (...args) {
      boulderHits++;
      try { return run(projectileSources.get(this), original, this, args); }
      finally { boulderHits--; }
    });
  });
}
