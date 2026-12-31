import { patchMethods } from './nativePatch.js';

export const POLAR_SECONDS = 15;
export const POLAR_RATE = .5;
export const POLAR_WALK = 1.5;
export const POLAR_FIRE_POWER = .8;

export function readPolarEnd(frame, at) {
  const left = frame?.left;
  if (!Number.isFinite(at) || !Number.isFinite(left) || left <= 0 || left > POLAR_SECONDS + 1e-8) return null;
  return at + left;
}

const supportTags = new Set(['tile', 'potion', 'lilypad', 'floawerPot', 'mint', 'potatomine', 'gravebuster']);
const supportTag = tag => supportTags.has(tag);
const native = name => globalThis.System?.get?.('chunks:///_virtual/' + name + '.ts');

function supportCycle(plant) {
  const p = plant.objdataOwn;
  if (p?.ProduceCount || p?.ProduceValue0 || p?.HealInterval || p?.HealingInterval ||
      plant.TAGS?.some(supportTag)) return true;
  // GE also uses produce timers for attacking Marigolds. Their volleys,
  // poison, explosions and freezes must slow down like other attacks.
  return p?.ProduceInterval && !(p.PeaCount || p.ExplodeDamage || p.PoisonDPS || p.FreezeTime);
}

// GE's damage multiplier is a writable instance field. Retain native writes
// (level boosts, evolutions) and restore the latest base value on removal.
function reducePower(plant) {
  const key = '_dmgScale';
  const field = Object.getOwnPropertyDescriptor(plant, key);
  if (!field?.configurable || !field.writable || !Number.isFinite(field.value)) return;
  let base = field.value;
  const get = () => base * POLAR_FIRE_POWER;
  Object.defineProperty(plant, key, {
    configurable: true, enumerable: field.enumerable, get, set(value) { base = value; },
  });
  return () => {
    if (Object.getOwnPropertyDescriptor(plant, key)?.get === get) {
      Object.defineProperty(plant, key, { ...field, value: base });
    }
  };
}

// Inferno's tornado bypasses Plant._dmgScale. Its two hit paths read
// different fields. Keep these changes local to one synchronous hit check.
function chillTornado(patch, proto) {
  patch(proto, 'detectCarryingZombies', detect => function (...args) {
    const props = this._objdata;
    this._objdata = Object.create(props, {
      DamageToCarriedZombies: { value: props.DamageToCarriedZombies * POLAR_FIRE_POWER },
    });
    try { return detect.apply(this, args); }
    finally { this._objdata = props; }
  });
  patch(proto, 'detectEnemy', detect => function (...args) {
    const scale = this.damageScale;
    this.damageScale *= POLAR_FIRE_POWER;
    try { return detect.apply(this, args); }
    finally { this.damageScale = scale; }
  });
}

export function startPolarDomain(Zombie) {
  const { Plant, PlantFamily } = native('Plant') ?? {};
  const pool = native('CharacterManager')?.PlantPool;
  if (!Plant || !pool?.cm || typeof pool.pool !== 'function') return;
  const fire = plant => plant.family_str === 'Fire' ||
    (PlantFamily?.Fire != null && plant.family === PlantFamily.Fire);
  const affected = new Map();
  function forget(plant) {
    affected.get(plant)?.();
    affected.delete(plant);
  }
  function classify(plant) {
    if (!fire(plant)) return forget(plant);
    if (affected.has(plant)) return;
    const restore = reducePower(plant);
    if (restore) affected.set(plant, restore);
  }

  const undo = patchMethods(patch => {
    // Scale attack animation and the time consumed by a running attack
    // together. A freeze still wins; planting, stun and heat use GE's raw dt.
    const slow = patch(Plant.prototype, 'defaultShouldSpeedScale', read => function (...args) {
      const speed = read.apply(this, args);
      if (!speed || this.dead || fire(this) || supportCycle(this)) return speed;
      return speed * POLAR_RATE;
    });
    // Shine Vine shares one update between sun production and attacking.
    patch(native('ShineVine')?.ShineVinePlant?.prototype, 'specialPlantUpdate', update => function (dt, ...args) {
      if (!this.fooding && this.attackCD > 0) this.attackCD += dt * (1 - POLAR_RATE);
      return update.call(this, dt, ...args);
    });
    const walk = patch(Zombie?.prototype, 'walkPixelPerSecond', read => function (...args) {
      const speed = read.apply(this, args);
      return this.hypnotized || this.master?.hypnotized || this.dead ? speed : speed * POLAR_WALK;
    });
    const onFamily = patch(Plant.prototype, 'getFamily', original => function (...args) {
      const result = original.apply(this, args);
      classify(this);
      return result;
    });
    patch(Plant.prototype, 'characterOnDisable', original => function (...args) {
      forget(this);
      return original.apply(this, args);
    });
    if (!slow || !walk || !onFamily) throw new Error('missing native polar domain hooks');
    chillTornado(patch, native('infernoTornado')?.infernoTornado?.prototype);
  });
  function close() {
    try { undo(); }
    finally { for (const plant of affected.keys()) forget(plant); }
  }
  try {
    for (const plant of pool.pool()) if (plant && !plant.dead) classify(plant);
    return { close };
  } catch (error) {
    close();
    throw error;
  }
}
