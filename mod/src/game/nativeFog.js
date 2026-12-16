export const PVP_FOG = 'PvPSceneFog';

function replace(owner, key, wrap, restore) {
  const original = Object.getOwnPropertyDescriptor(owner ?? {}, key);
  if (typeof original?.value !== 'function' || !original.writable) return;
  const method = wrap(original.value);
  owner[key] = method;
  restore.push(() => { if (owner[key] === method) owner[key] = original.value; });
}

// Native fog only draws a layer. Shooters query either a lane (peas and lobbers)
// or the global pool (starfruit). Limit filtering to ordinary target searches.
export function watchFogTargets(square, Plant, Lane, pool, modules) {
  if (!square?.getFog || !Plant || !modules) return;
  const restore = [];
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
  replace(Lane?.prototype, 'zombiePool', filter, restore);
  replace(pool, 'pool', filter, restore);
  const scope = active => original => function (...args) {
    const previous = searching;
    searching = active && !this.fooding;
    try { return original.apply(this, args); }
    finally { searching = previous; }
  };
  // These two methods mutate the array returned by pool(), even on a nested death.
  for (const key of ['registerZombie', 'deleteZombie']) replace(pool, key, scope(false), restore);
  const visited = new Set();
  for (const [path, exports] of modules) {
    if (!path.endsWith('.ts')) continue;
    for (const type of Object.values(exports)) {
      const proto = type?.prototype;
      if (!(proto instanceof Plant) || visited.has(proto)) continue;
      visited.add(proto);
      for (const key of Object.getOwnPropertyNames(proto)) {
        if (/^(_?detect|haveEnemy|judgeHaveEnemy|get(LobTarget|Target|Enem|LaneZombie|MagnetedObject)|rejudgeTarget)/.test(key)
            && !/Food|PF|Friends/.test(key)) replace(proto, key, scope(true), restore);
      }
    }
  }
  return () => restore.reverse().forEach(fn => fn());
}

// Fog.specialUpdate eases toward shouldAlpha() and writes the actual
// DragonBones colour. Keep tile lifetimes and light effects intact.
export function lightenReplicaFog(Fog) {
  const restore = [];
  replace(Fog?.prototype, 'shouldAlpha', original => function (...args) {
    const alpha = original.apply(this, args);
    return this.FogName === PVP_FOG ? Math.min(.25, alpha) : alpha;
  }, restore);
  return () => restore.forEach(fn => fn());
}
