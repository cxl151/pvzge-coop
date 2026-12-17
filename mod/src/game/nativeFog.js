import { patchMethod, patchMethods } from './nativePatch.js';

export const PVP_FOG = 'PvPSceneFog';

// Blover, explosions and lanterns add native FogLight masks. They leave the
// underlying fog in place. Follow the expanding/shrinking mask in world units.
export function isFogLit(square, fog) {
  const lights = square.component?.fogLightLayer?.children;
  if (!lights?.length) return false;
  const point = fog.node?.worldPosition ?? square.getSquareWorldPosition?.(fog.lIndex, fog.cIndex);
  if (!point) return false;
  return lights.some(node => {
    try {
      if (!node || node.isValid === false || node.activeInHierarchy === false) return false;
      const light = node.getComponent?.('FogLight');
      if (!(light?.lifeCD > 0) || !(light.currentRadius > 0) || light.currentAlpha <= 0) return false;
      const dx = point.x - light.x, dy = point.y - light.y;
      return dx * dx + dy * dy <= light.currentRadius * light.currentRadius;
    } catch { return false; } // A pooled light can disappear during a native update.
  });
}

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

// The first unlit fog tile hides the rest of that lane, including the spawn
// area beyond the last column. Re-evaluate on each search as native lights move.
function fogBoundary(square, lane) {
  const columns = square.ColumnCount ?? 9;
  for (let col = 0; col < columns; col++) {
    const fog = square.getFog(lane, col);
    if (fog?.FogName === PVP_FOG && fog.lifeCD > 0 && !isFogLit(square, fog)) return col;
  }
  return Infinity;
}

// Shooters query either a lane (peas and lobbers) or the global pool (starfruit).
// Limit filtering to ordinary target searches, leaving collision and damage alone.
export function watchFogTargets(square, Plant, Lane, pool, modules) {
  if (typeof square?.getFog !== 'function' || !Plant?.prototype) return;
  const prototypes = plantPrototypes(Plant, modules);
  // LnCRight is shared across lanes. Its column is valid, but its lane is -2.
  const validLane = index => Number.isInteger(index) && index >= 0 && index < (square.LaneCount ?? 5) ? index : undefined;
  let searching = false;
  const filter = original => function (...args) {
    const zombies = original.apply(this, args);
    if (!searching || !Array.isArray(zombies) || !zombies.length) return zombies;
    const boundaries = new Map();
    return zombies.filter(z => {
      const lane = validLane(z.inLnC?.lIndex) ?? validLane(z.lIndex) ?? validLane(z.lIndexReal);
      const col = z.inLnC?.cIndex ?? z.cIndexReal ?? z.cIndex;
      if (lane === undefined || !Number.isInteger(col)) return true;
      if (!boundaries.has(lane)) boundaries.set(lane, fogBoundary(square, lane));
      return col < boundaries.get(lane);
    });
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
export function lightenReplicaFog(Fog, isLit = () => false) {
  return patchMethod(Fog?.prototype, 'shouldAlpha', original => function (...args) {
    const alpha = original.apply(this, args);
    if (this.FogName !== PVP_FOG) return alpha;
    return isLit(this) ? 0 : Math.min(.25, alpha);
  });
}
