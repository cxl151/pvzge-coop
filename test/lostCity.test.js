import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { buildTables, DATA_FILES } from '../mod/src/data/tables.js';
import { createEngine } from '../mod/src/game/engine.js';
import { nightStormFrame } from '../mod/src/game/lostCity.js';
import { Hud } from '../mod/src/ui/hud.js';
import { drawNightStorm } from '../mod/src/ui/nightStormOverlay.js';
import { M } from '../shared/protocol.js';
import { fakeGame } from './fakeGame.js';
import { LocalMatch } from './localMatch.js';

const tables = buildTables(Object.fromEntries(Object.entries(DATA_FILES).map(([key, file]) =>
  [key, fs.readFileSync(new URL('../mod/' + file, import.meta.url), 'utf8')])));
const world = tables.world('lostcity');
const [card] = world.items;

function match(t, engine) {
  const game = fakeGame(), packets = [];
  const lawn = new LocalMatch({ world, engine, ctx: game.ctx, loadout: { zombies: ['lostcity'] },
    send: msg => packets.push(msg) });
  lawn.begin();
  t.after(() => lawn.stop());
  async function cast(seq) {
    await lawn.onCommand({ id: card.id, seq });
    assert.equal(packets.at(-1).k, M.ACK);
    return packets.at(-1).reason;
  }
  return { game, packets, lawn, cast };
}

test('Lost City shows the two-energy storm card with its own transparent icon', () => {
  assert.equal(world.rules.night, 0);
  assert.equal(card.name, '电闪雷鸣');
  assert.notEqual(card.id, tables.world('sky').items[0].id);
  const png = fs.readFileSync(new URL('../mod/' + card.texture, import.meta.url));
  assert.equal(png.toString('hex', 0, 8), '89504e470d0a1a0a');
  assert.equal(png[25], 6);
  assert.equal(png.readUInt32BE(16), 256);
  assert.equal(png.readUInt32BE(20), 256);
  const hud = Object.assign(Object.create(Hud.prototype), { tables, match: {
    state: { world: world.id, side: 'zombie', nativeCards: true, loadout: { items: [card.id], zombies: [] } },
  } });
  const bar = hud.barHtml({ energy: 2, t: 0 });
  assert.match(bar, /电闪雷鸣 · 消耗 2 点能量/);
  assert.match(bar, /第 2 秒和第 4 秒各照亮全场 1 秒/);
  assert.match(bar, /⚡2/);
});

test('two one-second windows at 2s and 4s leave the final second dark', () => {
  for (const [age, expected] of [[-.1, null], [0, 0], [1, 0], [1.999, 0],
    [2, 1], [2.999, 1], [3, 0], [3.999, 0], [4, 2], [4.999, 2], [5, 0], [5.999, 0],
    [6, null], [8, null]]) {
    assert.equal(nightStormFrame(age)?.flash ?? null, expected, 'age ' + age);
  }
  assert.equal(nightStormFrame(2.5).progress, .5);
  assert.equal(nightStormFrame(4.5).progress, .5);
});

test('blackout and light cover the entire live field with no drawn scenery or bolt', () => {
  function draw(age) {
    const fills = [];
    drawNightStorm({
      canvas: { width: 900, height: 500 }, globalAlpha: 1,
      save() {}, restore() {}, clearRect() {},
      fillRect(...args) {
        assert.deepEqual(args, [0, 0, 900, 500]);
        fills.push([this.fillStyle, this.globalAlpha]);
      },
    }, nightStormFrame(age));
    return fills;
  }
  for (const age of [0, 1.99, 3, 5.99]) assert.deepEqual(draw(age), [['#000', 1]]);
  for (const start of [2, 4]) {
    const [[color, alpha]] = draw(start);
    assert.equal(color, '#d6efff');
    assert.ok(alpha > .5 && alpha < 1);
    assert.ok(draw(start + .25)[0][1] < .15);
    assert.ok(draw(start + .95)[1][1] > .5);
  }
  assert.deepEqual(draw(6), []);
});

test('the plant lawn alone goes dark, freezes on pause and reconnect, and plays thunder once per flash', async t => {
  let dark = false;
  const sounds = [];
  const { game, packets, lawn, cast } = match(t, {
    blackoutLawn() { dark = true; return () => { dark = false; }; },
    playThunderSound() { sounds.push(lawn.time); },
  });
  assert.equal(await cast(1), 'energy');
  assert.equal(dark, false);
  for (let i = 0; i < 30; i++) game.tick(1);
  assert.equal(await cast(2), null); // An empty lawn is a valid target.
  assert.equal(dark, true);
  assert.equal(lawn.econ.energy, 0);
  const plant = game.add('plant', 'wallnut', 2, 3);
  game.tick(.5);
  await cast(2);
  assert.equal(lawn.econ.stats.itemsUsed, 1);
  lawn.onMessage({ k: M.PAUSE, paused: true });
  game.tick(3);
  lawn.onMessage({ k: M.PAUSE, paused: false });
  assert.equal(lawn.items.nightStorm.frame.age, .5);
  game.tick(1.5);
  assert.equal(dark, false);
  lawn.pause.setDisconnected(true);
  game.tick(9);
  lawn.pause.setDisconnected(false);
  lawn.onMessage({ k: M.RESYNC });
  assert.equal(lawn.items.nightStorm.frame.age, 2);
  for (let i = 1; i <= 40; i++) {
    game.tick(.1);
    game.interval();
    assert.equal(dark, (i >= 10 && i < 20) || (i >= 30 && i < 40), 'tick ' + i);
  }
  assert.equal(lawn.items.nightStorm, null);
  assert.deepEqual(sounds.map(time => Math.round(time)), [32, 34]);
  assert.equal(plant.getHealth().totalCurrent, 100);
  assert.equal(packets.some(p => p.k === M.ITEM), false);
  for (const p of packets.filter(p => p.k === M.SNAP)) {
    assert.deepEqual(p.sceneItems, {});
    assert.equal(p.sounds, undefined);
  }
});

test('recasting restarts one storm and leaving in the dark restores the original lawn tint', async t => {
  class Color {
    constructor(r, g, b, a) { Object.assign(this, { r, g, b, a }); }
  }
  const original = new Color(219, 247, 255, 230);
  const camera = { targetTexture: {} };
  const sprite = { node: { activeInHierarchy: true }, enabled: true, color: original,
    spriteFrame: { texture: camera.targetTexture } };
  const cc = { director: {}, Color, js: { getClassByName: () => ({ component: { CameraLawn: camera } }) },
    find: () => ({ getComponent: () => ({ LawnRTSprite: sprite }) }) };
  const engine = createEngine({ unsafe: { engine: { getCc: () => cc } } });
  await engine.init();
  const { game, lawn, cast } = match(t, { blackoutLawn: engine.blackoutLawn });
  lawn.econ.energy = 4;
  await cast(1);
  assert.deepEqual(sprite.color, new Color(0, 0, 0, 230));
  game.tick(2.4);
  assert.deepEqual(sprite.color, original);
  await cast(2);
  assert.equal(lawn.econ.energy, 0);
  assert.equal(lawn.items.nightStorm.frame.age, 0);
  game.tick(5.7);
  assert.equal(sprite.color.b, 0);
  lawn.stop();
  assert.equal(lawn.items.nightStorm, null);
  assert.deepEqual(sprite.color, original);
  camera.targetTexture = null;
  assert.equal(engine.blackoutLawn(), undefined);
});

test('the zombie HUD cannot render a storm, even with a stale plant lawn', () => {
  let removed = false;
  const hud = Object.assign(Object.create(Hud.prototype), {
    overlay: { layers: { board: {}, effects: {} } }, engine: { isPaused: () => true },
    match: { state: { phase: 'running', world: world.id, side: 'zombie' },
      lawn: { items: { nightStorm: { frame: nightStormFrame(.4) } } } },
    nightStormCanvas: { remove() { removed = true; } },
  });
  hud.tickBoard();
  assert.equal(removed, true);
  assert.equal(hud.nightStormCanvas, null);
});
