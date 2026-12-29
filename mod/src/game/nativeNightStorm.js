import { rainStreaks, stormLight } from './lostCity.js';

// Render after the lawn and characters (also when they use render textures),
// before native cards, sun pickups, pause controls and the PvP overlay.
export function stormBehindHud(cc, ui, initial) {
  if (!cc?.Graphics || !cc.Node || !cc.UITransform || !cc.Vec3) return;
  const upper = cc.find?.('Canvas/UIInGameUpper');
  const parent = upper?.parent;
  const transform = parent?.getComponent?.(cc.UITransform);
  if (!transform?.convertToNodeSpaceAR || !parent.insertChild) return;
  const node = new cc.Node('PvpNightStorm');
  let savedLayer, last;
  const remove = () => {
    if (node.isValid !== false) {
      node.active = false;
      node.destroy();
    }
    if (savedLayer != null && ui.isValid !== false && ui.CurrentCardsLayer === 2) {
      ui.setCardsSibling(savedLayer, false);
    }
  };
  try {
    node.layer = upper.layer;
    node.addComponent('cc.UITransform');
    parent.insertChild(node, 0);
    const g = node.addComponent('cc.Graphics');
    remove.refresh = (light = stormLight(null)) => {
      if (node.isValid === false || !g?.enabledInHierarchy) return false;
      let camera = ui.CameraUIUpper;
      const hidden = ui.uiHidden || !upper.activeInHierarchy || !camera?.enabledInHierarchy ||
        !(camera.visibility & upper.layer);
      // When the player hides the HUD, the pickup camera still draws after
      // the characters. Leave the player's HUD visibility preference intact.
      if (hidden) camera = cc.find?.('Canvas/CameraDroppings')?.getComponent?.(cc.Camera);
      if (!camera?.enabledInHierarchy || !camera.screenToWorld || !camera.visibility) return false;
      node.layer = hidden ? camera.visibility : upper.layer;
      // GE's lower card layouts normally render behind the characters.
      // Temporarily draw cards above the storm without saving any settings.
      if (!hidden && (ui.CurrentCardsLayer === 0 || ui.CurrentCardsLayer === 1) && ui.setCardsSibling) {
        savedLayer = ui.CurrentCardsLayer;
        ui.setCardsSibling(2, false);
      }
      // Screen pixels are the render camera's, not CSS pixels or the design
      // resolution. Reproject every frame for resizes, fullscreen and DPI changes.
      const { width, height } = camera.camera ?? {};
      if (!(width > 0 && height > 0)) return false;
      const point = (x, y) => transform.convertToNodeSpaceAR(camera.screenToWorld(new cc.Vec3(x, y, 0)));
      const a = point(0, 0), b = point(width, height);
      const left = Math.floor(a.x) - 1, bottom = Math.floor(a.y) - 1;
      const w = Math.ceil(b.x) + 1 - left, h = Math.ceil(b.y) + 1 - bottom;
      if (![left, bottom, w, h].every(Number.isFinite) || w <= 0 || h <= 0) return false;
      const key = [left, bottom, w, h, light.tone, light.alpha, light.age];
      if (last && key.every((v, i) => v === last[i])) return true;
      last = key;
      g.clear();
      if (light.alpha) {
        g.fillColor = new cc.Color(light.tone, light.tone, light.tone, light.alpha);
        g.rect(left, bottom, w, h);
        g.fill();
      }
      if (light.visible && light.alpha < 255) {
        g.lineWidth = h / 740;
        g.strokeColor = new cc.Color(224, 236, 255, Math.round((255 - light.alpha) * .23));
        rainStreaks(w, h, light.age, (x, y, u, v) => {
          g.moveTo(left + x, bottom + h - y);
          g.lineTo(left + u, bottom + h - v);
        });
        g.stroke();
      }
      return true;
    };
    if (remove.refresh(initial)) return remove;
  } catch (e) { remove(); throw e; }
  remove();
}
