// Mount only the DragonBones display. The original prefab can also contain
// damage, plant displacement, automatic summons or other single-player rules.
export function effectDisplay(cc, prefab, layer) {
  const Display = cc?.dragonBones?.ArmatureDisplay ?? cc?.js?.getClassByName?.('dragonBones.ArmatureDisplay');
  const source = Display && prefab?.data?.getComponent(Display);
  if (!source?.dragonAsset || !source.dragonAtlasAsset) throw new Error('missing animation for ' + prefab?.name);
  const node = new cc.Node('PvP-' + prefab.name);
  try {
    node.layer = layer.layer;
    node.addComponent('cc.UITransform');
    const view = node.addComponent(Display);
    view.dragonAsset = source.dragonAsset;
    view.dragonAtlasAsset = source.dragonAtlasAsset;
    view.armatureName = source.armatureName;
    node.setScale(prefab.data.scale);
    layer.addChild(node);
    return { node, view };
  } catch (e) {
    node.destroy();
    throw e;
  }
}
