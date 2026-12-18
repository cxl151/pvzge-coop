import { effectDisplay } from './nativeEffects.js';
import { MODERN_DURATION } from './modern.js';

// The lawn's LnC.spawnPortal also bounces plants and sets its own victory timer.
// Use the installed game's PortalInGame display with the modern Content slot.
export function showRift(cc, square, lane, col, log = () => {}) {
  let node;
  try {
    const cell = square?.getLnC?.(lane, col);
    const layer = cell?.inLane?.icecubeLayer;
    const point = cell?.node?.worldPosition;
    const particles = globalThis.System?.get?.('chunks:///_virtual/Particles.ts')?.particle;
    if (!layer?.isValid || !point || !particles?.portal) return null;
    const display = effectDisplay(cc, particles.portal(), layer);
    node = display.node;
    const view = display.view;
    node.setWorldPosition(point.x + .4 * square.SquareWidth, point.y - .4 * square.SquareHeight, 0);
    const armature = view.armature();
    const content = armature.getSlot('Content');
    const animations = armature.animation.animations;
    const opening = animations?.Spawn?.duration || 1;
    const closing = animations?.Die?.duration || .6;
    let phase;
    return {
      update(left, paused) {
        if (!node.isValid) return;
        view.timeScale = paused ? 0 : 1;
        const next = left <= closing ? 'Die' : left > MODERN_DURATION - opening ? 'Spawn' : 'Idle';
        if (next === phase) return;
        phase = next;
        const state = view.playAnimation(next, next === 'Idle' ? 0 : 1);
        if (!state) throw new Error('missing portal animation: ' + next);
        if (next !== 'Idle') state.currentTime = next === 'Spawn' ? MODERN_DURATION - left : closing - left;
        content?._setDisplayIndex?.(10);
      },
      close() { if (node.isValid) node.destroy(); },
    };
  } catch (e) {
    if (node?.isValid) node.destroy();
    log('native rift: ' + e.message);
    return null;
  }
}
