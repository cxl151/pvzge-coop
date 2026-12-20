import { patchMethods } from './nativePatch.js';

// Only the plant side simulates combat. The zombie side still needs the native
// renderer, transforms and defeat effects, even when there are no action samples.
export function createPlantReplica({ findPlant, findZombie, displayOf, alignAnimation, log }) {
  const mirroredPlantActions = new WeakMap();

  function trackReplicaPlant(id) {
    const plant = findPlant(id);
    if (!plant) return;
    // FRAME_EVENT dispatches to animationListener dynamically. Block gameplay
    // callbacks before touching optional or still-loading animation resources.
    const restore = patchMethods(patch => {
      for (const key of ['specialPlantUpdate', 'specialPlantUpdateIgnoredLogic', 'specialPlantUpdateForce',
        'specialPlantLateUpdate', 'animationListener']) {
        patch(plant, key, () => () => {});
      }
    });
    let control, originalSpeed;
    function controller() {
      const current = plant.anmControl;
      if (!current?.db) return;
      if (control !== current) {
        control = current;
        originalSpeed = current.timeScale ?? 1;
      }
      return current;
    }
    try { controller(); } catch (e) { log('plant controller: ' + e.message); }
    function speed(rate) {
      try {
        const current = controller();
        if (!current || current.timeScale === rate) return;
        current.timeScale = rate;
        current.fixTimeScale?.(1);
      } catch (e) { log('plant speed: ' + e.message); }
    }
    return {
      speed,
      close() {
        restore?.();
        if (control) mirroredPlantActions.delete(control.db);
        if (!plant.node?.isValid) return;
        if (plant.dead) plant.node.destroy();
        else if (control) speed(originalSpeed);
      },
    };
  }

  function syncPlantAnimation(id, animation, playbackScale = 1) {
    if (!Array.isArray(animation)) return;
    const plant = findPlant(id);
    const body = plant?.anmControl ?? plant?.body;
    const db = displayOf(plant);
    const controller = db?.armature?.()?.animation;
    const [name, actionId, times, progress, rate] = animation;
    if (!controller || !controller.animationNames?.includes(name)) return;
    const state = controller.lastAnimationState;
    const repeat = times > 0 && actionId != null && mirroredPlantActions.get(db) !== actionId;
    const speed = (Number.isFinite(rate) ? rate : 1) * playbackScale;
    if (state?.name !== name || repeat) {
      // Plant.playAnimation's fourth parameter is speed, not a seek position.
      if (plant.anmControl) body.playAnimation(name, times || 0, 0, speed);
      else if (body?.playAnimation) body.playAnimation(name, times || 0, 0, progress || 0);
      else db.playAnimation(name, times || 0);
    }
    for (const part of plant.anmControl?.bodyPartsDB ?? [db]) {
      if (!part) continue;
      const current = part.armature?.()?.animation?.lastAnimationState;
      if (current?.name === name) alignAnimation(current, progress, !times);
      part.timeScale = speed;
    }
    mirroredPlantActions.set(db, actionId);
  }

  function playPlantDefeat(id, effect, sourceId, direction) {
    const plant = findPlant(id);
    if (!plant?.isAlive()) return false;
    if (effect === 'burn') plant.burn();
    else if (effect === 'tsunami') plant.drown?.();
    else if (effect === 'throwAway') plant.throwAway?.(direction !== 1);
    else if (effect === 'smash') {
      const source = findZombie(sourceId);
      plant.normalSmash(source);
      if (source?.smashSounds?.length) {
        globalThis.System?.get?.('chunks:///_virtual/SoundRescourses.ts')?.sounds?.playArray(source.smashSounds, 1, .4);
      }
    }
    return !plant.isAlive();
  }

  // The normal die() may leave a visible node waiting for a Death animation's
  // COMPLETE event. A replacement can already be occupying this exact layer.
  function discardReplicaPlant(id) {
    const plant = findPlant(id);
    if (!plant?.node?.isValid || typeof plant.die !== 'function') return false;
    plant.die(false, false, false, false, true);
    if (plant.isAlive()) return false;
    plant.anmControl?.throwAllBackNFront?.();
    plant.node.destroy();
    return true;
  }

  return { syncPlantAnimation, trackReplicaPlant, playPlantDefeat, discardReplicaPlant };
}
