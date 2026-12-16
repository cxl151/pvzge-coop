import { patchMethod, patchMethods } from './nativePatch.js';

export const PVP_FOG = 'PvPSceneFog';

function plantPrototypes(Plant, modules) {
  const prototypes = new Set([Plant.prototype]);
  // SystemJS can expose partially initialized namespaces and throwing getters.
  for (const entry of modules ?? []) {
    const path = entry?.[0], exports = entry?.[1];
    if (typeof path !== 'string' || !path.endsWith('.ts') || !exports) continue;
    let keys;
    try { keys = Object.keys(exports); } catch { continue; }
    for (const key of keys) {
      try {
        const proto = exports[key]?.prototype;
        if (proto instanceof Plant) prototypes.add(proto);
      } catch { /* Keep scanning the remaining exports. */ }
    }
  }
  return prototypes;
}

// Native fog only draws a layer. Shooters query either a lane (peas and lobbers)
// or the global pool (starfruit). Limit filtering to ordinary target searches.
export function watchFogTargets(square, Plant, Lane, pool, modules) {
  if (typeof square?.getFog !== 'function' || !Plant?.prototype) return;
  const prototypes = plantPrototypes(Plant, modules);
  let searching = false;
  const visible = z => {
    const lane = z.inLnC?.lIndex ?? z.lIndex;
    const col = z.inLnC?.cIndex ?? z.cIndex;
    if (!Number.isInteger(lane) || !Number.isInteger(col)) return true;
    const fog = square.getFog(lane, col);
    return fog?.FogName !== PVP_FOG || !(fog.lifeCD > 0);
  };
  const filter = original => function (...args) {
    const zombies = original.apply(this, args);
    return searching && Array.isArray(zombies) ? zombies.filter(visible) : zombies;
  };
  const scope = active => original => function (...args) {
    const previous = searching;
    searching = active && !this.fooding;
    try { return original.apply(this, args); }
    finally { searching = previous; }
  };
  return patchMethods(patch => {
    patch(Lane?.prototype, 'zombiePool', filter);
    patch(pool, 'pool', filter);
    // These two methods mutate the array returned by pool(), even on a nested death.
    for (const key of ['registerZombie', 'deleteZombie']) patch(pool, key, scope(false));
    for (const proto of prototypes) {
      for (const key of Object.getOwnPropertyNames(proto)) {
        if (/^(_?detect|haveEnemy|judgeHaveEnemy|get(LobTarget|Target|Enem|LaneZombie|MagnetedObject)|rejudgeTarget)/.test(key)
            && !/Food|PF|Friends/.test(key)) patch(proto, key, scope(true));
      }
    }
  });
}

// Fog.specialUpdate eases toward shouldAlpha() and writes the actual
// DragonBones colour. Keep tile lifetimes and light effects intact.
export function lightenReplicaFog(Fog) {
  return patchMethod(Fog?.prototype, 'shouldAlpha', original => function (...args) {
    const alpha = original.apply(this, args);
    return this.FogName === PVP_FOG ? Math.min(.25, alpha) : alpha;
  });
}
