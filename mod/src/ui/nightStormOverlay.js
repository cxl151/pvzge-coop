// The game canvas, native controls and PvP HUD share one light field.
// A circle sized to the farthest corner stays round at any aspect ratio.
export function stormLight(frame) {
  if (!frame?.flash) return { filter: 'brightness(0)', mask: 'none', glow: 'none' };
  const t = frame.progress;
  // Reach the corners in 200 ms, hold for 50 ms, then dim the whole view.
  const spread = Math.min(1, t / .4);
  const radius = 12 + 168 * spread;
  const fade = Math.max(0, (t - .5) / .5);
  const exposure = 1 - fade * fade * (3 - 2 * fade);
  const peak = Math.exp(-t * 5);
  const gradient = 'radial-gradient(circle farthest-corner at 50% 50%, ';
  return {
    filter: `brightness(${exposure * (1.06 + .38 * peak)}) saturate(.72)`,
    mask: spread === 1 ? 'none' : gradient +
      `#000 ${radius * .56}%, #000d ${radius * .7}%, #0004 ${radius * .87}%, transparent ${radius}%)`,
    glow: gradient + `rgba(241,251,255,${.13 + .8 * peak}) 0%, ` +
      `rgba(148,210,255,${.14 + .47 * peak}) ${radius * .32}%, ` +
      `rgba(100,166,255,${.04 + .21 * peak}) ${radius * .62}%, transparent ${radius}%)`,
  };
}

// Modulate the live surface itself. The only added element is the diffuse
// blue-white glare. It never handles input or copies a frame of the game.
export function showNightStorm(view, frame, stage = globalThis.document?.body) {
  if (!frame || !stage?.parentElement || view?.stage !== stage) {
    view?.remove();
    view = null;
  }
  if (!frame || !stage?.parentElement) return null;
  if (!view) {
    const backdrop = stage.parentElement.style;
    const { backgroundColor } = backdrop;
    const { filter, maskImage } = stage.style;
    const glow = stage.ownerDocument.createElement('div');
    glow.style.cssText = 'position:absolute;inset:0;z-index:2147483647;pointer-events:none';
    glow.setAttribute('aria-hidden', 'true');
    stage.appendChild(glow);
    backdrop.backgroundColor = '#000';
    view = {
      stage, glow,
      remove() {
        glow.remove();
        stage.style.filter = filter;
        stage.style.maskImage = maskImage;
        backdrop.backgroundColor = backgroundColor;
      },
    };
  }
  const progress = frame.flash ? frame.progress : -1;
  if (progress !== view.progress) {
    const light = stormLight(frame);
    stage.style.filter = light.filter;
    stage.style.maskImage = light.mask;
    view.glow.style.backgroundImage = light.glow;
    view.progress = progress;
  }
  return view;
}

// Only needed when pausing with GE's upper camera disabled. Do not hide
// the native Resume button or let opening a menu reveal the hidden board.
export function hidePausedBoard(layer, element, rects) {
  const a = rects?.[0]?.[0], b = rects?.[4]?.[8];
  if (!(b?.right > a?.left && b?.bottom > a?.top)) {
    element?.remove();
    return null;
  }
  if (!element) {
    element = document.createElement('div');
    element.setAttribute('aria-hidden', 'true');
    layer.appendChild(element);
  }
  element.style.cssText = `position:fixed;pointer-events:none;background:#000;left:${a.left}px;top:${a.top}px;width:${b.right - a.left}px;height:${b.bottom - a.top}px`;
  return element;
}
