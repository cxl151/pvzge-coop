import { LANES } from '../match/economy.js';
import { boundTomb } from './boundTomb.js';

// Iceage 5, first StormZombieSpawnerProps. GE samples [ColumnStart, ColumnEnd)
// and adds its own within-cell offset.
export const SNOWSTORM_DELAY = 3;
export const SNOWSTORM_COUNT = 2;
export const SNOWSTORM_FIRST_COL = 3;
export const SNOWSTORM_END_COL = 5;
export const ICEBLOCK_TYPE = 'planttarget_iceblock';
export const WIND_ROW_GAP = .5;
const BLASTS = 2;
const native = name => globalThis.System?.get?.(`chunks:///_virtual/${name}.ts`);

export function snowstormWave(type) {
  return {
    Type: 'snowstorm', ColumnStart: SNOWSTORM_FIRST_COL, ColumnEnd: SNOWSTORM_END_COL,
    GroupSize: SNOWSTORM_COUNT, TimeBetweenGroups: SNOWSTORM_DELAY,
    Zombies: Array.from({ length: SNOWSTORM_COUNT }, () => ({ Type: `RTID(${type}@ZombieTypes)` })),
  };
}

// Each native blast adds two levels of frost. The second crosses GE's
// freezing threshold. GE checks the plants on the tile when the wind arrives.
function startFrostWind(controller, signal) {
  let launched = false;
  const context = {
    // GE dispatches each row independently without awaiting it. Only resume
    // live rows, so cancelling the match never rejects a detached task.
    sleep: seconds => new Promise(resume => controller.scheduleOnce(() => {
      if (launched && !signal.aborted) resume();
    }, seconds)),
  };
  controller.readWave_FrostWindWaveActionProps.call(context, {
    Winds: Array.from({ length: LANES }, (_, Row) => ({ Row, Direction: 'right' })),
    BlastCount: BLASTS,
  });
  launched = true;
}

export function supportsFrostWind(controller, square) {
  if (typeof controller?.readWave_FrostWindWaveActionProps !== 'function' ||
      typeof controller.scheduleOnce !== 'function' || !native('Particles')?.particle?.chillWind?.()) return false;
  for (let row = 0; row < LANES; row++) {
    if (typeof square?.getLane?.(row)?.chillWind !== 'function') return false;
  }
  return true;
}

// Keep GE's warning, lane selection, spawn and entrance. Only the PvP referee
// counts zombies and ends the level. A private receiver keeps simultaneous
// casts independent without patching the shared level controller.
export function startSnowstorm(controller, wave, signal, onSpawn, log) {
  const run = controller?.readWave_StormZombieSpawnerProps;
  if (signal.aborted || typeof run !== 'function' || typeof controller.sleep !== 'function') return false;
  return new Promise(resolve => {
    let started = false;
    const context = {
      setLevelVictoryCountDown() {},
      async sleep(seconds) {
        const delay = controller.sleep(seconds);
        // The native warning is up. Don't lock the skill through the windup.
        if (!started && !signal.aborted) {
          startFrostWind(controller, signal);
          started = true;
          resolve(true);
        }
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

export const snowstormPrefab = () => native('Particles')?.particle?.snowStorm?.();

// On the replica, play GE's wind particles without scheduling its per-cell
// frost callbacks. The authority sends actual ice blocks in board snapshots.
export function mirrorFrostWind(cc, square, age, log) {
  const frame = cc?.Director?.EVENT_AFTER_UPDATE;
  const director = cc?.director;
  if (!frame || !director?.on || !director.off || !square?.getLane) return;
  let row = 0;
  function update() {
    try {
      const time = age();
      while (row < LANES && row * WIND_ROW_GAP <= time) {
        const index = row++;
        if (time >= row * WIND_ROW_GAP) continue; // Already passed before reconnect.
        const lane = square.getLane(index);
        const visual = Object.create(lane, { scheduleOnce: { value() {} } });
        for (let i = 0; i < BLASTS; i++) visual.chillWind(false);
      }
      if (row === LANES) director.off(frame, update);
    } catch (e) {
      director.off(frame, update);
      log('frost wind visual: ' + e.message);
    }
  }
  if (age() < WIND_ROW_GAP) native('SoundRescourses')?.sounds?.playChillWindSound?.();
  director.on(frame, update);
  update();
}

export function plantIceBlock(cell) {
  const block = cell?.iceblock;
  if (block?.ID == null) return null;
  return block.ID === native('Tombs')?.TombEnum?.[ICEBLOCK_TYPE] ? block : null;
}

export async function mirrorIceBlock(cell) {
  if (!cell?.iceblockSpawn || cell.plantSpawning || !cell.getAllPlants().length ||
      cell.haveTomb || cell.iceblock) return;
  const block = await cell.iceblockSpawn(true);
  if (!block || plantIceBlock(cell) !== block) return;
  return boundTomb(cell, 'iceblock', block);
}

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
