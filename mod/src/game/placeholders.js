// The zombie side's level opens the native seed chooser with one "placeholder" plant per zombie of the world;
// nativeCards.js turns every placeholder card into the zombie card it stands for. Card `Type` keeps the
// placeholder codename, which is how a card is mapped back to its zombie.
// All names exist in the game (docs/game-ids.json); cheap, common plants with ordinary card art.
export const PLACEHOLDER_PLANTS = [
  'peashooter', 'sunflower', 'wallnut', 'potatomine', 'cabbagepult', 'kernelpult', 'snowpea', 'repeater',
  'bonkchoy', 'threepeater', 'iceburg', 'bloomerang', 'splitpea', 'chomper', 'twinsunflower', 'spikeweed',
  'torchwood', 'melonpult', 'lilypad', 'tallnut', 'squash', 'jalapeno', 'cherry_bomb', 'puffshroom',
  'sunshroom', 'starfruit', 'cactus', 'coconutcannon', 'springbean',
  'lightningreed', 'wintermelon', 'blover', 'spikerock', 'peapod', 'snapdragon', 'chilibean',
  'fumeshroom', 'firepeashooter', 'primalwallnut', 'primalpotatomine', 'primalpeashooter', 'homingthistle',
];

export const MAX_ZOMBIE_SLOTS = 8;

// [{ placeholder, card }] in chooser order
export function zombieCardMap(world) {
  const cards = world.zombies.filter(z => z.enabled);
  if (cards.length > PLACEHOLDER_PLANTS.length) throw new Error(`${world.id} 的僵尸卡超出选卡映射容量`);
  return cards.map((card, i) => ({ placeholder: PLACEHOLDER_PLANTS[i], card }));
}
