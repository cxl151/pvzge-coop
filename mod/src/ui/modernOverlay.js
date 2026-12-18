// The rings are non-interactive overlays. They neither occupy a lawn tile nor
// participate in projectile collision detection.
export class ModernOverlay {
  constructor(layer, engine, log) {
    this.layer = layer;
    this.engine = engine;
    this.log = log;
    this.html = '';
    this.views = new Map();
  }

  sync({ rifts, portals }, rects, paused) {
    const parts = [];
    const marker = (cell, style, label, left) => {
      const r = rects?.[cell[0]]?.[cell[1]];
      if (!r || !(r.right > r.left && r.bottom > r.top)) return;
      const size = `left:${r.left}px;top:${r.top}px;width:${r.right - r.left}px;height:${r.bottom - r.top}px`;
      const time = left == null ? '待配对' : Math.max(0, Math.ceil(left)) + 's';
      parts.push(`<div class="gate ${style}" style="${size}"><span>${label}<small>${time}</small></span></div>`);
    };
    const active = new Set();
    for (const { lane, col, left } of rifts) {
      const key = lane + ',' + col;
      if (active.has(key)) continue;
      active.add(key);
      if (!this.views.has(key)) this.views.set(key, this.engine.showRift?.(lane, col));
      const view = this.views.get(key);
      try { view?.update(left, paused); }
      catch (e) {
        this.log('rift animation: ' + e.message);
        view.close();
        this.views.set(key, null);
      }
      marker([lane, col], this.views.get(key) ? 'native-rift' : 'rift', '裂缝', left);
    }
    for (const [key, view] of this.views) {
      if (active.has(key)) continue;
      view?.close();
      this.views.delete(key);
    }
    for (const pair of portals || []) {
      const cls = 'pair-' + pair.group;
      marker(pair.a, cls + (pair.b ? '' : ' pending'), pair.group + 'A', pair.left);
      if (pair.b) marker(pair.b, cls, pair.group + 'B', pair.left);
    }
    const html = parts.join('');
    if (html !== this.html) this.layer.innerHTML = this.html = html;
  }

  clear() {
    for (const view of this.views.values()) view?.close();
    this.views.clear();
    if (this.html) this.layer.innerHTML = this.html = '';
  }
}
