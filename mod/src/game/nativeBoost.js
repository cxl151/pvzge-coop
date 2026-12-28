// Both Music Party and Mech Crisis use the same 50% HP flag on the wire.
export const BOOST_FACTOR = 1.5;

// GE reads the HP cap from a prototype getter backed by shared properties.
// Shadow it only on the affected body/armor. Zomboss also compares absolute
// HP thresholds to decide when to switch stages and draw the boss bar.
export class BoostHealth {
  active = new Map();

  boosted(unit) {
    return this.active.has(unit);
  }

  add(part) {
    if (this.active.has(part) || !Number.isFinite(part?.health) || part.health <= 0 ||
        !Number.isFinite(part.toughness) || part.toughness <= 0) return;
    const own = Object.getOwnPropertyDescriptor(part, 'toughness');
    const stages = part.hitPointHealths;
    const scaled = Array.isArray(stages) ? stages.map(hp => hp * BOOST_FACTOR) : null;
    Object.defineProperty(part, 'toughness', { configurable: true, value: part.toughness * BOOST_FACTOR });
    this.active.set(part, { own, stages, scaled });
    part.health *= BOOST_FACTOR;
    if (scaled) part.hitPointHealths = scaled;
  }

  remove(part) {
    const state = this.active.get(part);
    if (!state) return;
    this.active.delete(part);
    if (state.own) Object.defineProperty(part, 'toughness', state.own);
    else delete part.toughness;
    if (state.scaled && part.hitPointHealths === state.scaled) part.hitPointHealths = state.stages;
    // Preserve damage and healing during the buff. Never restore a saved HP value.
    if (part.health > 0) part.health = Math.min(part.toughness, part.health / BOOST_FACTOR);
  }

  removeUnit(unit) {
    if (!this.boosted(unit)) return;
    this.remove(unit);
    for (const armor of unit.armors ?? []) this.remove(armor);
  }

  sync(units) {
    const before = this.active.size;
    const parts = new Set();
    for (const z of units) {
      parts.add(z);
      for (const armor of z.armors ?? []) parts.add(armor);
    }
    for (const part of this.active.keys()) if (!parts.has(part)) this.remove(part);
    const retained = this.active.size;
    for (const part of parts) this.add(part);
    return retained !== before || this.active.size !== retained;
  }

  clear() {
    for (const part of this.active.keys()) this.remove(part);
  }
}

// Native special attacks read damage directly from their own props. Give the
// synchronous attack a private view without editing a shared prefab or level.
function damageView(props, key, factor) {
  return Object.create(props, { [key]: { value: props[key] * factor } });
}

export function poweredAttack(attack, key, factor = BOOST_FACTOR) {
  return function (...args) {
    if (this.hypnotized || this.dead) return attack.apply(this, args);
    const own = this._objdataOwn;
    // Football Mech reads the shared value when pushing a hypnotized zombie.
    const shared = key === 'PushFailDamage' && this.objdata;
    // The laser's delay uses raw dt, while its sweep already uses scaled dt.
    if (key === 'EyeLaserTotalDamage') args[1] *= BOOST_FACTOR;
    this._objdataOwn = damageView(own, key, factor);
    try {
      if (shared) this.objdata = damageView(shared, key, factor);
      return attack.apply(this, args);
    } finally {
      this._objdataOwn = own;
      if (shared) this.objdata = shared;
    }
  };
}
