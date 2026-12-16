import { CANNON_FLIGHT_SECONDS, cannonFlightProgress, effectClock } from './items.js';

export function cannonPlacement(square, lane, col) {
  const cell = square?.getLnC?.(lane, col);
  const layer = cell?.inLane?.prjLayer;
  const point = cell?.plantPoint?.worldPosition ?? cell?.node?.worldPosition;
  if (!layer?.isValid || !point) throw new Error('missing cannon placement');
  return { layer, point };
}

// The native projectile script burns every plant in the cell and can destroy tombs.
// Only mount the existing DragonBones displays. SceneItems owns all damage.
export async function playCannonFlight(cc, square, cells, elapsed, log = () => {}) {
  const resources = globalThis.System?.get?.('chunks:///_virtual/Projectiles.ts')?.projectileRes;
  const Display = cc?.dragonBones?.ArmatureDisplay ?? cc?.js?.getClassByName?.('dragonBones.ArmatureDisplay');
  const frame = cc?.Director?.EVENT_AFTER_UPDATE;
  const director = cc?.director;
  if (!resources?.loadProjectile || !Display || !frame || !square?.getLnC ||
      typeof director?.on !== 'function' || typeof director.off !== 'function' || typeof cc.Node !== 'function') return false;
  const age = effectClock(elapsed);
  const nodes = [];
  const shots = [];
  const dispose = () => {
    try { director.off(frame, update); } catch (e) { log('cannon listener: ' + e.message); }
    for (const node of nodes.splice(0)) {
      try { if (node.isValid) node.destroy(); } catch (e) { log('cannon node: ' + e.message); }
    }
    shots.length = 0;
  };
  const display = (prefab, layer) => {
    const source = prefab?.data?.getComponent(Display);
    if (!source?.dragonAsset || !source.dragonAtlasAsset) throw new Error('missing missile animation');
    const node = new cc.Node('PvP-' + prefab.name);
    nodes.push(node);
    node.layer = layer.layer;
    node.addComponent('cc.UITransform');
    const view = node.addComponent(Display);
    view.dragonAsset = source.dragonAsset;
    view.dragonAtlasAsset = source.dragonAtlasAsset;
    view.armatureName = source.armatureName;
    node.setScale(prefab.data.scale);
    layer.addChild(node);
    if (!view.playAnimation('Idle', 0)) throw new Error('missing Idle animation for ' + prefab.name);
    return node;
  };
  const width = square.SquareWidth || 68;
  function update() {
    try {
      const progress = cannonFlightProgress(age());
      if (progress >= 1 || nodes.some(n => !n.isValid)) { dispose(); return true; }
      for (const { rocket, point, height } of shots) {
        rocket.setWorldPosition(point.x, point.y + width * 0.72 + height * (1 - progress), point.z);
      }
      return true;
    } catch (e) {
      dispose();
      log('cannon frame: ' + e.message);
      return false;
    }
  }
  try {
    const missile = await resources.loadProjectile('zomboss_missile_egypt');
    if (age() >= CANNON_FLIGHT_SECONDS) return true;
    // Unsupported projectile names can resolve to the ordinary pea prefab.
    if (missile?.name !== 'EgyptZombossMissilePRJ') return false;
    for (const [lane, col] of cells) {
      const { layer, point } = cannonPlacement(square, lane, col);
      const marker = display(resources.res.freeLocator, layer);
      marker.setWorldPosition(point);
      const rocket = display(missile, layer);
      rocket.angle = -90;
      rocket.setScale(0.36, 0.36, 1);
      const top = square.getLnC(0, col)?.plantPoint?.worldPosition?.y ?? point.y;
      shots.push({ rocket, point, height: top - point.y + 3 * width });
    }
    director.on(frame, update);
    return update();
  } catch (e) {
    dispose();
    log('pirate cannon flight: ' + e.message);
    return false;
  }
}
