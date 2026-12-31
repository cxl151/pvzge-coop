const native = name => globalThis.System?.get?.('chunks:///_virtual/' + name + '.ts');

// Ask GE for the existing boss prefab, but never spawn a boss. Only the
// isolated shark is instantiated and GE continues to own the shared assets.
export async function loadSharkModel(cc, square) {
  const { zombies, ZombieEnum } = native('Zombies') ?? {};
  const id = ZombieEnum?.zombossmech_beach;
  const Boss = native('BeachZombossMechZombie')?.BeachZombossMechZombie;
  const Shark = native('BeachZombossShark')?.BeachZombossShark;
  if (id == null || !zombies?.loadZombieByID || !cc?.instantiate || !square?.SquareWidth || !Boss || !Shark) return;
  const boss = await zombies.loadZombieByID(id);
  const prefab = (boss?.data?.getComponent?.(Boss) ?? boss?.data?.getComponentInChildren?.(Boss))?.sharkPF;
  if (!prefab) return;

  return lane => {
    const row = square.getLane(lane);
    if (!row?.prjLayer || !Number.isFinite(row.floorY)) return;
    const node = cc.instantiate(prefab);
    try {
      const shark = node.getComponent(Shark);
      if (!shark) throw new Error('missing shark component');
      // GE binds the frame listener on load. Its "kill" frame normally checks
      // both zombie pools and the complete plant stack. Do not run it on either peer.
      shark.animationListener = () => {};
      shark.enabled = false;
      node.parent = row.prjLayer;
      const db = shark.db ?? node.getComponent(cc.dragonBones?.ArmatureDisplay ?? 'dragonBones.ArmatureDisplay');
      const controller = db?.armature?.()?.animation;
      if (!controller || !db.playAnimation) throw new Error('missing shark display');
      const origin = square.getSquareWorldPosition(lane, 0).x;
      let clip, state;
      return {
        update({ x, clip: next, elapsed, duration }) {
          if (node.isValid === false) throw new Error('shark removed');
          const point = next === 'Kill' ? square.getLnC?.(lane, x)?.plantPoint?.worldPosition : null;
          const y = Number.isFinite(point?.y) ? point.y : row.floorY;
          node.setWorldPosition(origin + x * square.SquareWidth, y, 0);
          if (clip !== next) {
            if (controller.animationNames && !controller.animationNames.includes(next)) throw new Error('missing ' + next);
            clip = next;
            state = db.playAnimation(clip, duration ? 1 : 0) ?? controller.lastAnimationState;
            if (!state?.totalTime) throw new Error('missing animation state');
            // Drive the animation with the same paused/replicated clock as the fin.
            state.timeScale = 0;
            if (elapsed < .15 && (clip === 'Kill' || clip === 'Dive')) {
              try {
                native('Particles')?.particle?.spawnWaterSplash?.(lane, node.worldPosition);
                if (clip === 'Kill' && shark.burstSounds?.length) {
                  native('SoundRescourses')?.sounds?.playArray?.(shark.burstSounds, 1, .1);
                }
              } catch { /* The foam overlay also covers missing particles. */ }
            }
          }
          state.currentTime = duration ? state.totalTime * Math.min(.999, elapsed / duration) : elapsed % state.totalTime;
        },
        close() { if (node.isValid !== false) node.destroy(); },
      };
    } catch (e) {
      node.destroy();
      throw e;
    }
  };
}
