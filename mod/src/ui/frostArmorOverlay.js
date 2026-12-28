import { FROST_HP } from '../game/frostArmor.js';

const BREAK_TIME = .38;

function path(ctx, coords) {
  ctx.beginPath();
  ctx.moveTo(coords[0], coords[1]);
  for (let i = 2; i < coords.length; i += 2) ctx.lineTo(coords[i], coords[i + 1]);
}

// Use the same shield silhouette on the lawn and on the skill button.
// The bar has three segments so it stays legible at small sizes.
export function drawFrostShield(ctx, frame, now, icon) {
  const hp = Math.min(1, frame.hp / FROST_HP);
  const age = Math.max(0, now - frame.changed);
  const pulse = Math.max(0, 1 - age / .24);
  const k = frame.size / 100 * (1 + pulse * (frame.hit ? -.09 : .2));
  ctx.save();
  ctx.translate(frame.x, frame.y);
  ctx.scale(k, k);
  ctx.lineJoin = ctx.lineCap = 'round';
  ctx.shadowColor = '#75faff';
  ctx.shadowBlur = frame.size * (.11 + pulse * .24);
  if (icon) ctx.drawImage(icon, -50, -52, 100, 100);
  else {
    path(ctx, [0, -44, 40, -26, 30, 18, 0, 44, -30, 18, -40, -26, 0, -44]);
    ctx.fillStyle = '#1063bc';
    ctx.fill();
    ctx.strokeStyle = '#a9ffff';
    ctx.lineWidth = 6;
    ctx.stroke();
    ctx.fillStyle = 'white';
    ctx.textAlign = 'center';
    ctx.font = 'bold 52px sans-serif';
    ctx.fillText('❄', 0, 12);
  }
  ctx.shadowBlur = 0;
  if (hp <= 2 / 3) {
    path(ctx, [-40, -14, -23, -4, -27, 7, -14, 16]);
    if (hp <= 1 / 3) {
      ctx.moveTo(36, -3);
      ctx.lineTo(17, 9);
      ctx.lineTo(22, 14);
      ctx.lineTo(0, 33);
    }
    ctx.strokeStyle = '#08234f';
    ctx.lineWidth = 6;
    ctx.stroke();
    ctx.strokeStyle = '#ceffff';
    ctx.lineWidth = 2;
    ctx.stroke();
  }
  // Keep the bar clear of the face and native headgear.
  ctx.fillStyle = '#092948';
  ctx.fillRect(-39, 43, 78, 13);
  ctx.fillStyle = '#234972';
  ctx.fillRect(-36, 46, 72, 7);
  ctx.fillStyle = hp <= 1 / 3 ? '#ffe894' : '#66efff';
  ctx.fillRect(-36, 46, 72 * hp, 7);
  ctx.fillStyle = '#e2ffff';
  ctx.fillRect(-36, 46, 72 * hp, 2);
  ctx.fillStyle = '#092948';
  for (const x of [-13, 11]) ctx.fillRect(x, 46, 2, 7);
  ctx.restore();
}

function shatter(ctx, frame, t) {
  for (let i = 0; i < 8; i++) {
    const a = i * Math.PI / 4, r = frame.size * (.16 + t * (.46 + (i % 3) * .2));
    ctx.save();
    ctx.globalAlpha = 1 - t * t;
    ctx.translate(frame.x + Math.cos(a) * r, frame.y + Math.sin(a) * r + frame.size * t * t);
    ctx.rotate(a + 4 * t);
    ctx.scale(frame.size / 100, frame.size / 100);
    path(ctx, [10, 0, -3, 6, -10, -3, 10, 0]);
    ctx.fillStyle = i % 2 ? '#46ccff' : '#b2f9ff';
    ctx.fill();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = '#fff';
    ctx.stroke();
    ctx.restore();
  }
}

export class FrostArmorOverlay {
  constructor(layer) {
    this.layer = layer;
    this.previous = new Map();
    this.shards = [];
  }

  render(view, now, icon) {
    if (!view || !Number.isFinite(now)) return;
    if (!view.shields.length && !this.canvas) return;
    const current = new Map();
    for (const shield of view.shields) {
      const last = this.previous.get(shield.id);
      const hp = Math.ceil(shield.hp);
      const same = last?.hp === hp;
      current.set(shield.id, { ...shield, hp, changed: same ? last.changed : now,
        hit: same ? last.hit : last?.hp > hp });
    }
    for (const [id, last] of this.previous) {
      if (!current.has(id)) this.shards.push({ ...last, at: now });
    }
    this.previous = current;
    this.shards = this.shards.filter(s => now - s.at < BREAK_TIME);
    if (!current.size && !this.shards.length) return this.clear();

    if (!this.canvas) {
      this.canvas = document.createElement('canvas');
      this.canvas.setAttribute('aria-hidden', 'true');
      this.layer.appendChild(this.canvas);
    }
    const canvas = this.canvas;
    const ratio = Math.min(2, window.devicePixelRatio || 1);
    if (view.rect) {
      const { left, top, width, height } = view.rect;
      canvas.style.cssText = `position:fixed;pointer-events:none;left:${left}px;top:${top}px;width:${width}px;height:${height}px`;
      if (canvas.width !== Math.round(width * ratio)) canvas.width = Math.round(width * ratio);
      if (canvas.height !== Math.round(height * ratio)) canvas.height = Math.round(height * ratio);
    }
    const ctx = canvas.getContext('2d');
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    for (const shield of current.values()) drawFrostShield(ctx, shield, now, icon);
    for (const shard of this.shards) shatter(ctx, shard, (now - shard.at) / BREAK_TIME);
  }

  clear() {
    this.canvas?.remove();
    this.canvas = null;
    this.previous.clear();
    this.shards.length = 0;
  }
}
