import { TRAP_WARNING, TRAP_IMPACT, TRAP_END } from '../game/trapBombardment.js';

const TAU = 2 * Math.PI;

// Local units are hundredths of a tile. The native projectile stays below
// the HUD, but the warning must remain legible throughout a night storm.
export function drawTrapCue(g, age) {
  const ring = (radius, width, color, end = TAU) => {
    g.beginPath();
    g.arc(0, 0, radius, -Math.PI / 2, end - Math.PI / 2);
    g.lineWidth = width;
    g.strokeStyle = color;
    g.stroke();
  };
  g.save();
  if (age < TRAP_IMPACT) {
    const progress = Math.min(1, age / TRAP_WARNING);
    const pulse = .5 + .5 * Math.sin(age * 16);
    g.fillStyle = 'rgba(230,12,10,.32)';
    g.beginPath();
    g.arc(0, 0, 43, 0, TAU);
    g.fill();
    ring(43, 11, '#54151b');
    ring(43, 7, '#fc392b');
    ring(43, 4, '#ffed98', TAU * progress);
    ring(56 + 8 * pulse, 2.6, `rgba(255,59,26,${.9 - pulse * .65})`);
    g.rotate(age * 1.7);
    for (let i = 0; i < 4; i++) {
      g.beginPath();
      g.moveTo(-9, -55); g.lineTo(9, -55); g.lineTo(0, -32); g.closePath();
      g.strokeStyle = '#671414'; g.lineWidth = 5; g.stroke();
      g.fillStyle = '#ffb844'; g.fill();
      g.rotate(Math.PI / 2);
    }
    g.rotate(-age * 1.7);
    if (age < TRAP_WARNING) {
      g.font = '900 48px sans-serif';
      g.lineWidth = 8; g.textAlign = 'center'; g.lineJoin = 'round';
      g.strokeStyle = '#9b170e'; g.strokeText('!', 0, 17);
      g.fillStyle = '#fff5c6'; g.fillText('!', 0, 17);
    }
  } else if (age < TRAP_END) {
    const t = (age - TRAP_IMPACT) / (TRAP_END - TRAP_IMPACT);
    g.globalAlpha = 1 - t;
    ring(22 + 95 * Math.sqrt(t), 10 * (1 - t), '#ffed9a');
    for (let i = 0; i < 14; i++) {
      const angle = i * TAU / 14;
      const dist = 25 + t * (55 + i % 4 * 16);
      const x = Math.cos(angle) * dist, y = Math.sin(angle) * dist * .67;
      g.beginPath();
      g.ellipse(x, y - t * 22, 8 + t * 18, 7 + t * 12, angle, 0, TAU);
      g.fillStyle = i % 2 ? '#eaa456b3' : '#fff1b9cf'; g.fill();
      g.save();
      g.translate(x * 1.3, y - t * (1 - t) * 232);
      g.rotate(angle + 8 * t);
      g.fillStyle = '#5f4032'; g.fillRect(-5, -4, 11, 10);
      g.fillStyle = '#c18c4d'; g.fillRect(-4, -4, 8, 6);
      g.restore();
    }
  }
  g.restore();
}

export function showTrapCue(layer, canvas, box, age, gameCanvas, reduced) {
  if (!box || !(age >= 0 && age < TRAP_END)) {
    canvas?.remove();
    return null;
  }
  if (!canvas) {
    canvas = document.createElement('canvas');
    canvas.setAttribute('aria-hidden', 'true');
    canvas.width = canvas.height = 600;
    layer.appendChild(canvas);
  }
  const size = 4 * Math.min(box.right - box.left, box.bottom - box.top);
  const left = (box.left + box.right - size) / 2, top = (box.top + box.bottom - size) / 2;
  canvas.style.cssText = `position:fixed;pointer-events:none;left:${left}px;top:${top}px;width:${size}px;height:${size}px`;
  const g = canvas.getContext('2d');
  g.setTransform(1.5, 0, 0, 1.5, 300, 300);
  g.clearRect(-200, -200, 400, 400);
  drawTrapCue(g, age);
  // A reconnect into an old dust cloud must not shake the screen again.
  if (!reduced && !canvas.shaken && canvas.lastAge < TRAP_IMPACT && age >= TRAP_IMPACT) {
    canvas.shaken = true;
    gameCanvas?.animate?.([{ translate: '0 0' }, { translate: '0 4px' }, { translate: '0 -2px' },
      { translate: '0 1px' }, { translate: '0 0' }], { duration: 155 });
  }
  canvas.lastAge = age;
  return canvas;
}
