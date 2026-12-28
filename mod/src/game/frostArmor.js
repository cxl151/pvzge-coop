import { patchMethods } from './nativePatch.js';

export const FROST_HP = 300;
export const FIRE_MELT = 2;

// Only the part stopped by the shield pays the fire multiplier. The rest
// continues into the native armor and body at its normal rate.
export function absorbFrost(shield, damage, fire) {
  if (!(shield?.hp > 0) || !(damage > 0)) return damage;
  const melt = fire ? FIRE_MELT : 1;
  const blocked = Math.min(damage, shield.hp / melt);
  shield.hp -= blocked * melt;
  return damage - blocked;
}

const friendly = z => z && !z.dead && !z.hypnotized && !z.master?.hypnotized &&
  z.node?.isValid !== false && z.isAlive();

// The plant lawn alone owns shields. Preserve GE's native armor array,
// damage descriptors, and boss-specific checks before defaultDealDamage.
export function createFrostArmor(manager, log = () => {}) {
  const pool = manager?.ZombiePool;
  const fire = manager?.ZombieDamageType?.fire;
  if (typeof pool?.pool !== 'function' || !Number.isInteger(fire)) return;
  const active = new Map();

  function release(shield) {
    if (active.get(shield.id) !== shield) return;
    active.delete(shield.id);
    shield.restore();
  }

  function equip(unit) {
    const shield = { unit, id: unit.uuid, hp: FROST_HP };
    shield.restore = patchMethods(patch => {
      const damage = patch(unit, 'defaultDealDamage', original => function (hit, ...args) {
        if (!friendly(this)) release(shield);
        else if (!this.invincible && hit?.damage > 0) {
          const scale = this.damageScale(hit);
          if (Number.isFinite(scale) && scale > 0) {
            const burning = hit.damageType === fire;
            const overflow = absorbFrost(shield, hit.damage * scale, burning);
            if (shield.hp <= 0) release(shield);
            if (overflow <= 0) {
              if (burning) this.chill = this.freeze = 0;
              return this.health;
            }
            // GE applies damageScale again. Keep the original descriptor
            // untouched because area attacks share it with other targets.
            const remaining = overflow / scale;
            hit = typeof hit.replaceDamage === 'function' ? hit.replaceDamage(remaining)
              : Object.create(hit, { damage: { value: remaining } });
          }
        }
        return original.call(this, hit, ...args);
      });
      const disable = patch(unit, 'characterOnDisable', original => function (...args) {
        release(shield);
        return original.apply(this, args);
      });
      if (!damage || !disable || typeof unit.damageScale !== 'function') throw new Error('missing zombie damage hook');
    });
    active.set(shield.id, shield);
    return shield;
  }

  function tick() {
    for (const shield of active.values()) {
      if (shield.unit.uuid !== shield.id || !friendly(shield.unit)) release(shield);
    }
  }

  return {
    hp: id => active.get(id)?.hp,
    tick,
    cast() {
      if (!pool.cm) return { ok: false, reason: 'unsupported' };
      tick();
      const added = [], refill = [];
      try {
        for (const z of pool.pool()) {
          if (!friendly(z)) continue;
          const current = active.get(z.uuid);
          if (!current) added.push(equip(z));
          else if (current.hp < FROST_HP) refill.push(current);
        }
      } catch (e) {
        for (const shield of added) release(shield);
        log('frost armor: ' + e.message);
        return { ok: false, reason: 'unsupported' };
      }
      if (!added.length && !refill.length) return { ok: false, reason: 'no-target' };
      for (const shield of refill) shield.hp = FROST_HP;
      return { ok: true, snapshot: true };
    },
    close() { for (const shield of active.values()) release(shield); },
  };
}
