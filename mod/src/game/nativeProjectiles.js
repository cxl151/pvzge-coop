// Only the plant lawn runs commonShot. The replica renders inert copies.
import { patchMethod } from './nativePatch.js';
export { interceptFlatShots } from './nativeStraw.js';

const round = n => Math.round(n * 1000) / 1000;
const native = name => globalThis.System?.get?.('chunks:///_virtual/' + name + '.ts');

function resources(square) {
  const { projectile, projectileRes } = native('Projectiles') ?? {};
  const features = projectileRes?.res?.PrjFeatures;
  if (!square?.SquareWidth || !square.SquareHeight || !Array.isArray(features)) return;
  const types = new Map(features.map(f => [f.RES + 'PRJ', f.CODENAME]));
  return { projectile, projectileRes, types, Shot: native('commonShot')?.commonShot };
}

export function watchProjectiles(square, log) {
  const api = resources(square);
  if (!api?.projectile?.pool) return;
  const { types, projectile, Shot } = api;
  const target = native('Character')?.CharacterType?.zombie ?? 0;
  const ids = new Map();
  const hits = new Map();
  let sequence = 0;
  function sample(shot, point = shot.realWorldPosition) {
    const node = shot.node;
    const type = types.get(node?.name);
    // Lost City traps and the boss sandbag are neutral. Their replicas use
    // the same display-only path as plant shots, without hitting any units.
    if (shot.enemyType !== target && type !== 'trap_boulder' && type !== 'zomboss_lostcity_sandbag') return;
    if (!type || !Number.isFinite(point?.x) || !Number.isFinite(point.y)) return;
    let lane = shot.lIndex;
    if (!Number.isInteger(lane) || lane < 0 || lane > 4) {
      // lIndex is -2 until the first native update. The render layer is already set.
      lane = [0, 1, 2, 3, 4].find(i => square.getLane(i)?.prjLayer === node.parent);
      if (lane == null) return;
    }
    const origin = square.getSquareWorldPosition(lane, 0);
    if (!ids.has(shot)) ids.set(shot, ++sequence);
    const animation = shot.db?.armature?.()?.animation?.lastAnimationState?.name;
    return [ids.get(shot), type, lane, round((point.x - origin.x) / square.SquareWidth),
      round((point.y - origin.y) / square.SquareHeight), round(node.angle || 0),
      round(node.scale.x), round(node.scale.y), animation || 'Idle'];
  }

  // A close-range shot can appear and pop between two 100 ms snapshots.
  const restoreParticle = patchMethod(Shot?.prototype, 'playParticle', play => function (point, ...args) {
    try {
      const frame = sample(this, point ?? this.realWorldPosition);
      if (frame) {
        hits.set(frame[0], [...frame, true]);
        ids.delete(this);
      }
    } catch (e) { log('projectile hit: ' + e.message); }
    return play.call(this, point, ...args);
  });
  return {
    snapshot() {
      const live = new Set();
      const frames = [...hits.values()];
      hits.clear();
      for (const shot of projectile.pool()) {
        if (shot.dead || !shot.node?.activeInHierarchy || live.has(shot)) continue;
        const frame = sample(shot);
        if (!frame) continue;
        live.add(shot);
        frames.push(frame);
      }
      for (const shot of ids.keys()) if (!live.has(shot)) ids.delete(shot);
      return frames;
    },
    close() {
      ids.clear();
      hits.clear();
      restoreParticle?.();
    },
  };
}

export function mirrorProjectiles(cc, square, log) {
  const api = resources(square);
  // GP-Next can expose the global cc without the dragonBones namespace.
  // The prefab still uses the display class registered with Cocos.
  const Display = cc?.dragonBones?.ArmatureDisplay ?? cc?.js?.getClassByName?.('dragonBones.ArmatureDisplay');
  if (!api?.projectileRes?.loadProjectile || !Display || !cc?.Node) return;
  const { types, projectileRes, Shot } = api;
  const allowed = new Set(types.values());
  const mirrors = new Map();
  const loading = new Map();
  const pools = native('NodePools');

  function position(entry, x, y) {
    const lane = entry.frame[2];
    const layer = square.getLane(lane)?.prjLayer;
    if (!layer?.isValid) return;
    const node = entry.node;
    if (node.parent !== layer) { node.layer = layer.layer; layer.addChild(node); }
    const origin = square.getSquareWorldPosition(lane, 0);
    node.setWorldPosition(origin.x + x * square.SquareWidth, origin.y + y * square.SquareHeight, 1);
  }

  function draw(entry) {
    const [, , , x, y, angle, sx, sy, animation] = entry.frame;
    position(entry, x, y);
    entry.node.angle = angle;
    entry.node.setScale(sx, sy, 1);
    if (entry.animation !== animation) {
      entry.animation = animation;
      entry.display.playAnimation(animation, 0);
    }
  }

  function release(entry) {
    mirrors.delete(entry.frame[0]);
    if (entry.node?.isValid) entry.node.destroy();
  }

  function mount(entry, prefab) {
    if (mirrors.get(entry.frame[0]) !== entry) return;
    if (!prefab?.data || types.get(prefab.name) !== entry.frame[1]) throw new Error('missing prefab for ' + entry.frame[1]);
    const [, , lane, x, y, , , , , hit] = entry.frame;
    if (hit) {
      const particle = Shot && prefab.data.getComponent(Shot)?.PopParticle?.[0];
      if (particle && pools?.instantiatePooly && square.getLane(lane)?.prjLayer?.isValid) {
        position({ frame: entry.frame, node: pools.instantiatePooly(particle) }, x, y);
      }
      release(entry);
      return;
    }
    const source = prefab.data.getComponent(Display);
    if (!source?.dragonAsset || !source.dragonAtlasAsset) throw new Error('missing animation for ' + prefab.name);
    const node = entry.node = new cc.Node('PvP-' + prefab.name);
    node.layer = square.getLane(lane)?.prjLayer?.layer ?? prefab.data.layer;
    node.addComponent('cc.UITransform');
    const display = entry.display = node.addComponent(Display);
    display.dragonAsset = source.dragonAsset;
    display.dragonAtlasAsset = source.dragonAtlasAsset;
    display.armatureName = source.armatureName;
    draw(entry);
  }

  return {
    sync(frames, at) {
      const present = new Set();
      for (const frame of frames) {
        if (!Array.isArray(frame)) continue;
        const [id, type, lane, , , , , , animation, hit] = frame;
        if (!Number.isSafeInteger(id) || !allowed.has(type) || !Number.isInteger(lane) || lane < 0 || lane >= 5 ||
            typeof animation !== 'string' || !frame.slice(3, 8).every(Number.isFinite)) continue;
        present.add(id);
        let entry = mirrors.get(id);
        if (entry && (entry.frame[1] !== type || hit)) { release(entry); entry = null; }
        if (entry) {
          entry.frame = frame;
          entry.at = at;
          if (entry.node?.isValid) draw(entry);
          continue;
        }
        entry = { frame, at };
        mirrors.set(id, entry);
        if (!loading.has(type)) loading.set(type, Promise.resolve().then(() => projectileRes.loadProjectile(type)));
        const pending = loading.get(type);
        pending.then(prefab => mount(entry, prefab)).catch(e => {
          if (mirrors.get(id) === entry) release(entry);
          if (loading.get(type) === pending) {
            loading.delete(type);
            log('projectile visual: ' + e.message);
          }
        });
      }
      for (const [id, entry] of mirrors) if (!present.has(id)) release(entry);
    },
    interpolate(frames, at, time) {
      for (const frame of frames || []) {
        if (!Array.isArray(frame)) continue;
        const [id, , lane, x, y] = frame;
        const entry = mirrors.get(id);
        if (!entry?.node?.isValid || !(at > entry.at) || !Number.isFinite(x) || !Number.isFinite(y)) continue;
        const [, , fromLane, fromX, fromY] = entry.frame;
        const t = Math.max(0, Math.min(1, (time - entry.at) / (at - entry.at)));
        position(entry, fromX + (x - fromX) * t, fromY + (y + fromLane - lane - fromY) * t);
      }
    },
    close() {
      for (const entry of mirrors.values()) release(entry);
      loading.clear();
    },
  };
}
