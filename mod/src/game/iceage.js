// Iceage 5, first StormZombieSpawnerProps. GE samples [ColumnStart, ColumnEnd)
// and adds its own within-cell offset. FrostWindWaveActionProps is a different event.
export const SNOWSTORM_DELAY = 3;
export const SNOWSTORM_COUNT = 2;
export const SNOWSTORM_FIRST_COL = 3;
export const SNOWSTORM_END_COL = 5;

export function snowstormWave(type) {
  return {
    Type: 'snowstorm', ColumnStart: SNOWSTORM_FIRST_COL, ColumnEnd: SNOWSTORM_END_COL,
    GroupSize: SNOWSTORM_COUNT, TimeBetweenGroups: SNOWSTORM_DELAY,
    Zombies: Array.from({ length: SNOWSTORM_COUNT }, () => ({ Type: `RTID(${type}@ZombieTypes)` })),
  };
}

// Keep GE's warning, lane selection, spawn and entrance. Only the PvP referee
// counts zombies and ends the level. A private receiver keeps simultaneous
// casts independent without patching the shared level controller.
export function startSnowstorm(controller, wave, signal, onSpawn, log) {
  const run = controller?.readWave_StormZombieSpawnerProps;
  if (signal.aborted || typeof run !== 'function' || typeof controller.sleep !== 'function') return false;
  return new Promise(resolve => {
    const context = {
      setLevelVictoryCountDown() {},
      async sleep(seconds) {
        const delay = controller.sleep(seconds);
        // The native warning is up. Don't lock the skill through the windup.
        resolve(true);
        await delay;
        if (signal.aborted) throw signal.reason;
      },
      registerZombieInThisWave(zombie) {
        if (!signal.aborted) onSpawn(zombie);
      },
    };
    Promise.resolve(run.call(context, wave)).then(() => resolve(false), error => {
      if (!signal.aborted) log('native snowstorm: ' + error?.message);
      resolve(false);
    });
  });
}

const native = name => globalThis.System?.get?.(`chunks:///_virtual/${name}.ts`);
export const snowstormPrefab = () => native('Particles')?.particle?.snowStorm?.();

// The replicated zombie already has an interpolated X. Attach just the native
// SnowStorm particle, never playSandStorm(), which would start a second tween.
export function mirrorSnowstorm(zombie, log) {
  let node, storm;
  function close() {
    if (!node?.isValid) return;
    try { storm.end(); } // Native Die animation releases both pooled layers.
    catch (e) {
      storm?.particleSDThere?.node?.destroy?.();
      node.destroy();
      log('snowstorm cleanup: ' + e.message);
    }
    node = null;
  }
  function move() {
    if (node?.isValid) node.setWorldPosition(zombie.worldPositionX, zombie.worldPositionY, 0);
  }
  try {
    const prefab = snowstormPrefab();
    const Particle = native('EgyptSandStormParticle')?.EgyptSandStormParticle;
    if (!prefab || !Particle) return;
    node = native('NodePools').instantiatePooly(prefab);
    node.parent = zombie.node.parent;
    node.setSiblingIndex(zombie.node.getSiblingIndex() + 1);
    move();
    storm = node.getComponent(Particle);
    storm.onSettled();
    return { move, close };
  } catch (e) {
    close();
    log('snowstorm visual: ' + e.message);
  }
}
