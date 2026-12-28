import { patchMethods } from './nativePatch.js';

// A native tomb disables every plant in the tile until GE removes it. The
// same pooled component can be reused on that tile before the next snapshot.
export function boundTomb(cell, slot, tomb) {
  let retired = false;
  const restore = patchMethods(patch => {
    patch(tomb, 'die', original => function (...args) {
      retired = true;
      restore();
      return original.apply(this, args);
    });
    // Warming pulses on the replica must not thaw a block ahead of the host.
    if (slot === 'iceblock') patch(tomb, 'dealDamage', () => () => {});
  });
  const alive = () => !retired && tomb.node?.isValid !== false && cell[slot] === tomb && tomb.isAlive();
  const change = amount => {
    if (!alive() || !Number.isFinite(amount)) return;
    const old = tomb.health;
    tomb.health = Math.max(0, Math.min(tomb.toughness ?? Infinity, old + amount));
    if (amount < 0) tomb.hurting = 10;
    tomb.onDamaged(old, tomb.health);
  };
  return {
    id: tomb.uuid, kind: 'tomb', isAlive: alive,
    hasPlants: () => cell.getAllPlants().some(p => p.isAlive()),
    snapshot: () => ({ health: { totalCurrent: tomb.health } }),
    damage: amount => change(-amount), heal: change,
    eliminate() {
      if (alive()) tomb.die();
      restore?.();
      retired = true;
    },
  };
}
