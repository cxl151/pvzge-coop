import { lostCityTrapTiles } from '../../mod/src/game/lostCity.js';

// Schematic markers for the skill previews. The match renders native tiles.
export function drawLostCityTraps(ctx, left, top, size) {
  for (const { Group, Location: { mX, mY } } of lostCityTrapTiles()) {
    const flame = Group === 'flame';
    ctx.save();
    ctx.translate(left + size * (mX + .5), top + size * (mY + .5));
    ctx.scale(size / 100, size / 100);
    ctx.lineJoin = 'round';
    function shape(path, fill, edge, width = 3) {
      ctx.fillStyle = fill;
      ctx.fill(path);
      if (!edge) return;
      ctx.strokeStyle = edge;
      ctx.lineWidth = width;
      ctx.stroke(path);
    }
    for (const [radius, y, color] of [[45, 3, '#344339'], [43, 0, '#b27034'], [42, -3, '#ffda80'], [36, -2, '#794934']]) {
      const rim = new Path2D();
      rim.roundRect(-radius, y - radius, radius * 2, radius * 2, 11);
      shape(rim, color);
    }
    for (const x of [-36, 36]) for (const y of [-38, 34]) {
      const bolt = new Path2D();
      bolt.arc(x, y, 3, 0, 2 * Math.PI);
      shape(bolt, '#784628');
    }
    ctx.translate(0, -3);
    shape(new Path2D('M-32 -23 L-22 -31 H22 L32 -23 V23 L22 31 H-22 L-32 23 Z'),
      flame ? '#a53721' : '#225c56', '#ffb445', 2);
    if (flame) {
      shape(new Path2D('M-2 26 Q-32 21 -18 -10 Q-15 -3 -10 -2 Q-2 -10 -6 -27 Q12 -20 11 -3 L18 -11 Q32 18 3 26 Z'),
        '#ff791c', '#ffdc61');
      shape(new Path2D('M0 24 Q-13 21 -8 8 L-4 12 L3 -7 Q20 19 0 24'), '#fff188');
    } else {
      shape(new Path2D('M-24 -9 L-16 -22 L0 -24 L11 -13 L12 1 L1 12 L-15 10 L-24 1 Z'),
        '#89969d', '#132f38');
      shape(new Path2D('M-19 -8 L-14 -18 L-3 -20 L2 -16 L-10 -12 L-16 -4 Z'), '#d9e0d2');
      shape(new Path2D('M-16 5 L-2 1 L6 -11 L8 0 L-1 8 Z'), '#485462');
      shape(new Path2D('M-19 17 Q10 24 14 3 L8 3 L22 -10 L27 8 L21 5 Q17 33 -19 22 Z'), '#ffe37a', '#213a35', 2);
    }
    ctx.restore();
  }
}
