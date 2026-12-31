import { BURST_SECONDS, PUSH_CELLS, ROLL_SECONDS, STRAW_HP, rollX } from '../game/desert.js';

const tau = 2 * Math.PI;
const clamp = t => Math.min(1, Math.max(0, t));

function oval(ctx, x, y, w, h, fill) {
  ctx.fillStyle = fill;
  ctx.beginPath();
  ctx.ellipse(x, y, w, h, 0, 0, tau);
  ctx.fill();
}

// All motion uses lawn time, including the dust and splinters. The same
// snapshot can be redrawn while paused or after joining mid-flight.
function trail(ctx, age, phase, speed) {
  ctx.save();
  for (let i = 0; i < 10; i++) {
    const t = (age * 1.65 + i * .31 + phase) % 1;
    if (t > age * 1.65) continue;
    const x = 7 + t * (78 + i * 6), y = 34 - Math.sin(t * 2) * (7 + i % 4 * 6);
    const r = 4 + t * 13;
    ctx.globalAlpha = .52 * (1 - t) * speed;
    oval(ctx, x + r, y + 2, r * 2, r * .63, '#e4a24a');
    oval(ctx, x, y - 1, r * 1.4, r * .76, i % 2 ? '#ffdf93' : '#fff2c5');
    oval(ctx, x + r, y - r * .5, r * .8, r * .65, '#ffedb7');
    oval(ctx, x + 2 * r, y - r * 1.5, 2.5, 1.7, '#fff4cc');
  }
  for (let i = 0; i < 4; i++) {
    const t = (age * 2.6 + i * .28 + phase) % 1;
    ctx.globalAlpha = Math.sin(t * Math.PI) * speed;
    const x = 27 + t * 58, y = i * 11 - 28;
    ctx.fillStyle = '#ffe99e';
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.quadraticCurveTo(x + 6, y - 6, x + 32 - i * 3, y - 6);
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();
}

function straw(ctx, t, burst) {
  ctx.save();
  ctx.globalAlpha = 1 - t * t;
  const count = burst ? 24 : 9;
  for (let i = 0; i < count; i++) {
    const a = burst ? i * 2.4 : Math.PI * (1 + .87 * (i / count - .5));
    const r = (burst ? 6 + i * 13 % 29 : 3) + (14 + (i * 19) % 53) * t;
    ctx.save();
    ctx.translate((burst ? 0 : -35) + Math.cos(a) * r, Math.sin(a) * r - t * (18 + i * 7 % 41) + t * t * 63);
    ctx.rotate(a + t * (i % 2 ? 7 : -7));
    ctx.fillStyle = ['#ffffcd', '#f59618', '#ffda51'][i % 3];
    ctx.strokeStyle = '#a05214';
    ctx.lineWidth = 1.3;
    const len = (burst ? 5 + i * 5 % 8 : 5) * (1 - .55 * t);
    ctx.beginPath();
    ctx.moveTo(-len, 0);
    ctx.lineTo(2, -len * .43);
    ctx.lineTo(len, 0);
    ctx.lineTo(-1, len * .28);
    ctx.closePath();
    ctx.stroke();
    ctx.fill();
    ctx.restore();
  }
  ctx.restore();
}

function shove(ctx, t) {
  ctx.save();
  ctx.globalAlpha = 1 - t * t;
  ctx.translate(-28 - 80 * PUSH_CELLS * t, 0);
  for (let i = 0; i < 2; i++) {
    ctx.beginPath();
    ctx.moveTo(0, -12);
    ctx.lineTo(-11, 0);
    ctx.lineTo(0, 12);
    ctx.strokeStyle = '#cc5e14';
    ctx.lineWidth = 9;
    ctx.stroke();
    ctx.strokeStyle = '#fff6a1';
    ctx.lineWidth = 5;
    ctx.stroke();
    ctx.translate(13, 0);
  }
  ctx.restore();
}

function renderBall(ctx, texture, ball, now, stack) {
  const age = (ball.broken ?? now) - ball.start;
  const x = rollX(age), phase = ball.lane * .37;
  const speed = clamp((ROLL_SECONDS - age) * 2);
  const bounce = Math.abs(Math.sin((age * 1.8 + phase) * Math.PI)) * speed * 7;
  const hit = ball.hit == null ? 1 : clamp((now - ball.hit) / .26);
  const push = ball.push == null ? 1 : clamp((now - ball.push) / .32);
  ctx.save();
  ctx.translate(50 + x * 100, 52 + ball.lane * 100);
  if (ball.broken != null) {
    const t = clamp((now - ball.broken) / BURST_SECONDS);
    if (t < 1) {
      ctx.save();
      ctx.globalAlpha = .58 * (1 - t);
      for (let i = 0; i < 7; i++) {
        const r = (17 + i * 7 % 11) * (1 + t * .6);
        oval(ctx, Math.cos(i) * r, Math.sin(i) * r - 15 * t, r, r * .85, i % 2 ? '#ffdf93' : '#ffeab8');
      }
      ctx.restore();
      straw(ctx, t, true);
    }
    ctx.restore();
    return;
  }
  oval(ctx, 0, 36, 39 - bounce, 8, 'rgba(58,29,8,.29)');
  if (speed) trail(ctx, age, phase, speed);
  ctx.save();
  ctx.translate(0, -bounce);
  const squash = .11 * Math.sin(push * Math.PI) - .085 * Math.sin(hit * Math.PI);
  ctx.scale(1 - squash, 1 + squash);
  // Roll around the centre of the bale, offset from its protruding twigs.
  ctx.rotate((x - 1) * 100 / 38 + Math.sin(phase * 4) * .15);
  if (texture) ctx.drawImage(texture, -55, -49, 96, 96);
  else oval(ctx, 0, 0, 39, 38, '#e99121');
  if (hit < .55) oval(ctx, 0, 0, 39, 38, 'rgba(255,251,182,' + (.55 - hit) + ')');
  ctx.restore();
  if (push < 1) shove(ctx, push);
  if (hit < 1) straw(ctx, hit, false);
  if (ball.hp < STRAW_HP || stack > 1) {
    ctx.fillStyle = '#492312';
    ctx.fillRect(-26, 36, 52, 7);
    ctx.fillStyle = ball.hp > STRAW_HP * .3 ? '#ffcf39' : '#fe6032';
    ctx.fillRect(-24, 37.5, 48 * ball.hp / STRAW_HP, 4);
    if (stack > 1) {
      ctx.font = 'bold 16px sans-serif';
      ctx.strokeStyle = '#492312';
      ctx.lineWidth = 4;
      ctx.strokeText('×' + stack, 27, 44);
      ctx.fillStyle = '#fff6c6';
      ctx.fillText('×' + stack, 27, 44);
    }
  }
  ctx.restore();
}

export function drawTumbleweeds(ctx, balls, now, texture) {
  const { width, height } = ctx.canvas;
  ctx.clearRect(0, 0, width, height);
  ctx.save();
  ctx.scale(width / 1040, height / 620);
  ctx.translate(70, 60);
  ctx.lineJoin = ctx.lineCap = 'round';
  const parked = new Map();
  for (const b of balls) {
    if (now < b.start) continue;
    if (b.hp && now - b.start >= ROLL_SECONDS) {
      const group = parked.get(b.lane);
      if (group) group.count++;
      else parked.set(b.lane, { ball: b, count: 1 });
    } else renderBall(ctx, texture, b, now, 1);
  }
  for (const { ball, count } of parked.values()) renderBall(ctx, texture, ball, now, count);
  ctx.restore();
}

export function showTumbleweeds(layer, canvas, rects, balls, now, texture) {
  if (!rects || !balls?.length || !Number.isFinite(now)) {
    canvas?.remove();
    return null;
  }
  const first = rects[0][0], last = rects[4][8];
  const w = (last.right - first.left) / 9, h = (last.bottom - first.top) / 5;
  if (!canvas) {
    canvas = document.createElement('canvas');
    canvas.setAttribute('aria-hidden', 'true');
    layer.appendChild(canvas);
  }
  canvas.style.cssText = `position:fixed;pointer-events:none;left:${first.left - .7 * w}px;top:${first.top - .6 * h}px;width:${10.4 * w}px;height:${6.2 * h}px`;
  const scale = Math.min(2, window.devicePixelRatio || 1);
  const width = Math.round(10.4 * w * scale), height = Math.round(6.2 * h * scale);
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }
  drawTumbleweeds(canvas.getContext('2d'), balls, now, texture);
  return canvas;
}
