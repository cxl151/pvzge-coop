// Original vector artwork for the skill slot and the standalone timeline.
// The game itself uses GE's transport and imp armatures.
function art(g) {
  const ink = '#231831';
  g.lineCap = g.lineJoin = 'round';
  const path = (d, color, width = 0, stroke = ink) => {
    const p = new Path2D(d);
    g.fillStyle = color;
    g.fill(p);
    if (width) { g.lineWidth = width; g.strokeStyle = stroke; g.stroke(p); }
  };
  const gradient = (a, b, colors) => {
    const p = g.createLinearGradient(0, a, 0, b);
    colors.forEach((c, i) => p.addColorStop(i / (colors.length - 1), c));
    return p;
  };
  return { path, gradient };
}

export function drawFreighter(g, hatch = 0) {
  const { path, gradient } = art(g);
  const shell = gradient(-43, 39, ['#f4deff', '#a99cd5', '#8179ae', '#504877', '#393256']);
  path('M-41 -24 L-63 -62 Q-61 -70 -43 -66 L22 -29Z', shell, 6);
  path('M46 -8 L75 -52 Q82 -62 104 -58 L96 -6 L115 1 Q119 9 107 11 L48 18Z', shell, 6);
  path('M72 -40 L79 -50 Q82 -54 100 -54 L99 -42Z', '#ff8d2a');
  path('M-100 17 Q-105 0 -86 -13 Q-70 -54 -20 -45 L72 -21 Q95 -20 94 -3 Q91 20 2 38 Q-84 55 -100 17Z', shell, 7);
  path('M-95 16 Q-58 35 11 20 L73 3 Q29 24 -37 33 Q-76 39 -95 16Z', '#544171');
  path('M-85 -9 Q-75 -42 -30 -37 L-27 -8 Q-45 0 -80 -1Z', gradient(-38, 0, ['#168abb', '#35dffe', '#cafbff']), 5);
  path('M-74 -16 Q-62 -33 -41 -32 L-43 -28 Q-63 -24 -74 -16Z', '#fff');
  path('M-61 -2 L-58 -34 L-52 -35 L-54 -2Z', '#352346');
  path('M-101 6 Q-89 1 -81 11 Q-75 20 -87 28 Q-105 24 -101 6Z', '#ff9c30', 4);
  path('M-98 10 Q-88 6 -86 12 L-96 15Z', '#ffeb85');
  path('M-19 -32 L44 -18 Q47 -10 39 -10 L-18 -23Z', '#e8d9ff');
  path('M36 15 L74 6 L43 36 L18 39Z', '#30233f', 4);
  path('M27 32 L59 17 L53 26 L33 37Z', '#ffac32');
  path('M-21 -5 L35 -4 L92 35 Q75 47 47 44 L-16 24Z', shell, 6);
  path('M-14 1 L28 1 L74 32 L14 12Z', '#cebcf4');
  path('M53 12 L84 34 L69 38 L44 19Z', '#ff8724');
  path('M-44 10 Q-35 1 -15 7 L14 15 L21 41 L-19 52 Q-48 54 -44 10Z', shell, 5);
  path('M-29 11 Q-13 12 -12 30 Q-11 46 -28 49 Q-48 49 -48 30 Q-46 11 -29 11Z', '#ff9f30', 5);
  path('M-30 18 C-15 16 -15 42 -29 42 C-46 43 -45 19 -30 18Z', '#302849', 3);
  path('M-33 25 Q-30 20 -26 24 L-22 30 L-28 35 L-35 31Z', '#89faff');
  if (hatch) {
    g.save(); g.translate(3, 39); g.scale(1, hatch);
    path('M-18 0 L19 -5 L20 8 L-19 12Z', '#27253c', 4);
    path('M-18 0 L-27 17 L-17 19 L-9 1Z M14 -4 L25 11 L33 7 L19 -5Z', '#e59b48', 3);
    g.restore();
  }
}

export function drawChute(g) {
  const { path, gradient } = art(g);
  path('M-40 3 L-11 44 L0 37 L13 44 L40 3 M-11 40 L-14 -6 M12 40 L14 -6', 'transparent', 4);
  path('M-47 8 C-46 -45 39 -53 47 7 Q32 -1 17 11 Q0 0 -18 11 Q-34 1 -47 8Z',
    gradient(-33, 10, ['#f4ff87', '#a4ea33', '#52b924', '#238f4a']), 6);
  path('M-19 8 Q-21 -21 -2 -30 Q-11 -22 -12 5 M17 9 Q18 -19 2 -30 Q22 -24 23 3', '#2a753f');
  path('M-37 -6 Q-29 -23 -16 -23 L-21 -16Z M-8 -9 Q-6 -25 2 -24 L8 -10Z', '#edffae');
  path('M-16 34 L12 31 L17 54 L-12 59Z', '#ed8632', 5);
  path('M-13 36 L9 34 L12 41 L-11 44Z', '#ffd869');
  path('M-6 36 L0 34 L5 54 L-1 55Z', '#904335');
}

// Render at 4× and downsample to the project's standard RGBA icon size.
export function raidIcon() {
  const hi = document.createElement('canvas');
  hi.width = hi.height = 1024;
  const g = hi.getContext('2d');
  g.scale(4, 4);
  g.save(); g.translate(123, 84); g.rotate(-.12); g.scale(1.03, 1.03);
  drawFreighter(g);
  g.restore();
  for (const [x, y, s, a] of [[174, 164, .88, .16], [78, 182, 1.1, -.21]]) {
    g.save(); g.translate(x, y); g.rotate(a); g.scale(s, s); drawChute(g); g.restore();
  }
  const out = document.createElement('canvas');
  out.width = out.height = 256;
  const ctx = out.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(hi, 0, 0, 256, 256);
  return out;
}
