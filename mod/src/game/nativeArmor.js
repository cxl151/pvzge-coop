// Both grants replace the current armor without changing the zombie's type.
// The same health slot can describe either helmet, determined by its wearer.
const helmetType = zombie => typeof zombie?.judgeTombDetectAsRack === 'function' ? 'kongfu_armor3' : 'dark_armor3';

function nativeArmor() {
  return globalThis.System?.get?.('chunks:///_virtual/Armors.ts');
}

export function knightHelmetHealth(zombie) {
  const id = nativeArmor()?.armorEnum?.[helmetType(zombie)];
  if (!Number.isInteger(id) || !Array.isArray(zombie?.armors)) return undefined;
  return zombie.armors.find(armor => armor.ID === id)?.health ?? 0;
}

export function mirrorKnightHelmet(zombie, log) {
  const native = nativeArmor();
  const type = helmetType(zombie);
  const id = native?.armorEnum?.[type];
  const dispose = globalThis.System?.get?.('chunks:///_virtual/NodePools.ts')?.destroyPooly;
  if (!Number.isInteger(id) || !native?.armors?.getArmor || !dispose || !Array.isArray(zombie.armors)) return null;

  let active = true;
  let wanted = 0;
  let loading = false;
  const find = () => zombie.armors.find(armor => armor.ID === id);

  function updateHealth(armor) {
    if (armor.health === wanted) return;
    armor.health = wanted;
    armor.setDisplay();
  }

  async function equip() {
    loading = true;
    try {
      const { armor, id: nativeId } = await native.armors.getArmor(type);
      // The factory is asynchronous. A later snapshot or a retired zombie can cancel this grant.
      if (!active || !wanted || !zombie.node?.isValid || !zombie.isAlive() || find() || nativeId !== id) {
        dispose(armor.node);
        return;
      }
      zombie.throwAllArmors();
      armor.node.parent = zombie.armorParent(id);
      armor.initialize(id, zombie);
      zombie.armors.unshift(armor);
      zombie.onArmorAdded(id);
      armor.hurting = 25;
      updateHealth(armor);
    } catch (error) { log(type + ': ' + error.message); }
    finally { loading = false; }
  }

  return {
    sync(health) {
      wanted = health;
      const armor = find();
      if (!wanted) {
        if (armor) {
          zombie.throwArmor(armor);
          dispose(armor.node);
        }
        return true;
      }
      if (armor) {
        updateHealth(armor);
        return true;
      }
      if (!loading) void equip();
      return false;
    },
    close() { active = false; },
  };
}
