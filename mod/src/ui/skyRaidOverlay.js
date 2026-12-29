import { beachCanvas } from './beachCanvas.js';
import { CRASH_SECONDS, RAID_SECONDS, RAID_WAVES, TRANSPORT_HP, transportX } from '../game/skyRaid.js';

const tau = Math.PI * 2;
const clamp = t => Math.max(0, Math.min(1, t));
function ellipse(g, x, y, rx, ry, color) {
  g.beginPath();
  g.ellipse(x, y, rx, ry, 0, 0, tau);
  g.fillStyle = color;
  g.fill();
}

function reticle(g, x, y, fraction) {
  g.save();
  g.translate(x, y);
  g.scale(1, .64);
  g.globalAlpha = .7 + .3 * Math.cos(fraction * tau * 3);
  const radius = 28 + 14 * (1 - fraction) ** 2;
  ellipse(g, 0, 0, radius, radius, '#ff41283d');
  for (const [color, width] of [['#720f30', 9], ['#ff3c26', 6], ['#fff6bd', 2]]) {
    g.beginPath();
    g.arc(0, 0, radius, 0, tau);
    for (let i = 0; i < 4; i++) {
      g.rotate(Math.PI / 2);
      g.moveTo(radius - 10, 0);
      g.lineTo(radius + 7, 0);
    }
    g.strokeStyle = color;
    g.lineWidth = width;
    g.stroke();
  }
  ellipse(g, 0, 0, 5, 5, '#ff3315');
  g.restore();
}

// A short debris burst continues independently of the pooled transport.
function crash(g, x, y, age) {
  const t = age / CRASH_SECONDS;
  if (t < 0 || t >= 1) return;
  g.save();
  g.translate(x, y);
  g.globalAlpha = clamp(3 * (1 - t));
  for (let i = 0; i < 10; i++) {
    const a = i * 2.4, d = (18 + i * 4) * Math.sqrt(t);
    const cx = Math.cos(a) * d, cy = Math.sin(a) * d - t * 60;
    const r = (12 + i) * (1 + t * .45);
    ellipse(g, cx, cy, r, r, i % 2 ? '#343349' : '#554c60');
    ellipse(g, cx - r * .28, cy - r * .4, r * .55, r * .38, '#c3a89766');
  }
  // A tumbling fuselage trails smoke down into the cloud bank.
  const fall = 188 * t * t;
  for (let i = 0; i < 6; i++) {
    const u = Math.max(0, t - .065 * i);
    ellipse(g, -33 * u + 6 * Math.sin(i * 4), 188 * u * u, 8 + i * 2, 10 + i, i % 2 ? '#47405b' : '#665a72');
  }
  g.save();
  g.translate(-33 * t, fall);
  g.rotate(-8 * t);
  g.scale(1 - .48 * t, 1 - .48 * t);
  g.strokeStyle = '#2c223b'; g.lineWidth = 4;
  g.beginPath();
  g.moveTo(-38, -4); g.quadraticCurveTo(-31, -30, 29, -10);
  g.lineTo(18, 1); g.lineTo(29, 10); g.quadraticCurveTo(-41, 27, -38, -4);
  g.closePath(); g.fillStyle = '#77618e'; g.fill(); g.stroke();
  ellipse(g, -21, -5, 11, 7, '#392e50');
  ellipse(g, 18, 1, 8, 6, '#ff8837');
  g.restore();
  if (t > .72) {
    for (let i = -2; i <= 2; i++) ellipse(g, -29 + i * (t - .55) * 74, 119 + 12 * Math.abs(i), 31, 19, '#d4f2ffab');
  }
  for (const side of [-1, 1]) {
    g.save();
    g.translate(side * (18 + 76 * t), 175 * t * t - 63 * t);
    g.rotate(side * (t * 7 + .2));
    g.fillStyle = '#aa9acb';
    g.strokeStyle = '#30243f';
    g.lineWidth = 4;
    g.beginPath();
    g.moveTo(-8, 8); g.lineTo(-2, -12); g.lineTo(25, -3); g.lineTo(29, 6);
    g.closePath(); g.fill(); g.stroke();
    g.fillStyle = '#fd763e';
    g.fillRect(17, -4, 5, 8);
    g.restore();
  }
  if (t < .45) {
    const scale = 1 - (t / .45) ** 2;
    for (const [color, r] of [['#c63c25', 82], ['#ff9634', 72], ['#ffef93', 50], ['#fffde8', 30]]) {
      g.beginPath();
      for (let i = 0; i < 24; i++) {
        const a = tau * i / 24, d = r * scale * (i % 2 ? .55 : 1);
        g.lineTo(Math.cos(a) * d, Math.sin(a) * d);
      }
      g.closePath(); g.fillStyle = color; g.fill();
    }
  }
  g.restore();
}

function drawRaid(g, raid, now) {
  const age = now - raid.start;
  if (age < 0) return;
  const x = (transportX(raid.hitAt ?? age) + .5) * 100;
  const y = (raid.lane + .72) * 100;
  if (raid.hitAt != null) return crash(g, x, y - 91, age - raid.hitAt);
  if (age >= RAID_SECONDS) return;

  g.save();
  g.globalAlpha = clamp((RAID_SECONDS - age) * 2);
  g.setLineDash([13, 10]);
  g.lineDashOffset = -age * 43;
  g.strokeStyle = '#ffdf55ce';
  g.lineWidth = 3;
  g.beginPath();
  g.moveTo(338, y); g.lineTo(900, y);
  g.stroke();
  g.setLineDash([]);
  // Fast flyover shadow, then the smaller shadow of the hovering fuselage.
  const shadow = age < 1 ? 1000 - age * 1200 : x;
  ellipse(g, shadow, y, 69, 13, '#21224750');
  ellipse(g, shadow + 5, y, 16, 30, '#21224738');
  if (age < 1.2 || age > 9) {
    for (let i = 0; i < 3; i++) {
      ellipse(g, x + 82 + i * 19, y - 94 + (i - 1) * 10, 28 + i * 4, 4, '#cdffffb0');
    }
  }
  // Small health gauge with one lamp per remaining release.
  const ratio = clamp(raid.hp / TRANSPORT_HP);
  const top = y - 145;
  g.fillStyle = '#211e38';
  g.fillRect(x - 49, top, 98, 12);
  g.fillStyle = ratio > .5 ? '#92e648' : ratio > .25 ? '#ffb02b' : '#ff5138';
  g.fillRect(x - 46, top + 3, 92 * ratio, 6);
  g.fillStyle = '#ffffff80';
  g.fillRect(x - 46, top + 3, 92 * ratio, 2);
  RAID_WAVES.forEach(({ at, cols }, i) => {
    ellipse(g, x + (i - 1) * 13, top + 19, 5, 5, '#27203b');
    ellipse(g, x + (i - 1) * 13, top + 19, 3, 3, age < at ? '#ffd742' : '#766581');
    if (age >= at - 1 && age < at) {
      for (const col of cols) reticle(g, (col + .5) * 100, y, age - at + 1);
    }
    // Wake under the hatch and small cloud puffs at touchdown.
    for (const col of cols) {
      const dt = age - at;
      if (dt < 0 || dt > 1.38) continue;
      const landed = dt >= 1;
      const t = landed ? (dt - 1) / .38 : dt;
      const cx = landed ? (col + .5) * 100 : x;
      const cy = landed ? y : y - 70;
      g.save();
      g.globalAlpha *= .75 * (1 - t);
      for (let p = -2; p <= 2; p++) {
        ellipse(g, cx + p * (6 + 15 * t), cy + (landed ? -16 : 19) * t + Math.abs(p) * 2,
          9 + t * 5, 5 + t * 3, '#e1fcff');
      }
      g.restore();
    }
  });
  g.restore();
}

export function drawRaidEffects(g, raids, now) {
  g.save();
  g.scale(g.canvas.width / 1040, g.canvas.height / 620);
  g.translate(70, 90);
  g.lineCap = 'round';
  for (const raid of raids) drawRaid(g, raid, now);
  g.restore();
}

export function showSkyRaids(layer, canvas, rects, raids, now) {
  if (!rects || !raids?.length || !Number.isFinite(now)) {
    canvas?.remove();
    return null;
  }
  canvas = beachCanvas(layer, canvas, rects);
  const g = canvas.getContext('2d');
  g.clearRect(0, 0, canvas.width, canvas.height);
  drawRaidEffects(g, raids, now);
  return canvas;
}
