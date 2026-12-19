import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PvpApp } from '../mod/src/ui/app.js';
import { Hud } from '../mod/src/ui/hud.js';
import { HelperClient } from '../mod/src/net/helperClient.js';
import { LobbySession } from '../mod/src/net/session.js';

test('opening PvP searches the LAN directly and cancels a pending UDP fallback', t => {
  const link = new HelperClient(), sent = [];
  link.status = 'online';
  link.connect = () => {};
  link.raw = packet => { sent.push(packet); return true; };
  link.rooms = [{ id: 'room', name: 'test', players: 1, address: '192.168.1.12', port: 47802 }];
  const session = new LobbySession(link);
  t.after(() => session.dispose());
  const app = Object.assign(Object.create(PvpApp.prototype), {
    session, link, match: {}, inputs: { roomName: 'test', address: '' }, render() {},
  });
  app.show();
  assert.equal(sent.at(-1).t, 'discover');
  assert.match(app.screenHtml(), /局域网大厅/);
  assert.doesNotMatch(app.screenHtml(), /邀请串|互联网|Steam/);
  app.act('join', 'room');
  assert.deepEqual(sent.at(-1), { t: 'join', transport: 'lan', address: '192.168.1.12', port: 47802, roomId: 'room' });
  assert.match(app.screenHtml(), /TCP/);
  link.onMessage({ t: 'fallback' });
  assert.match(app.screenHtml(), /UDP/);
  app.act('cancelJoin');
  assert.equal(session.joining, false);
  assert.equal(session.lastJoin, null);
});

test('world selection, live HUD and results never show the opposing resource count', () => {
  const world = { name: '西部', rules: { match_s: 480, sun_start: 321, brain_start: 432 } };
  for (const side of ['plant', 'zombie']) {
    const app = Object.assign(Object.create(PvpApp.prototype), {
      session: { mySide: side }, tables: { worlds: [] }, worldOf: () => world,
    });
    const select = app.worldHtml({});
    assert.match(select, side === 'plant' ? /初始阳光 321/ : /初始脑子 432/);
    assert.doesNotMatch(select, side === 'plant' ? /脑子|432/ : /阳光|321/);
    const hud = Hud.prototype.hudHtml.call({ isZombie: side === 'zombie', world, state: {
      phase: 'running', side, econ: { timeLeft: 360, brains: 752, sun: 853, rate: 19 },
    } });
    assert.match(hud, /6:00/);
    assert.doesNotMatch(hud, /752|853|🧠|阳光/);
    const end = app.resultHtml({ side, result: { stats: { brainsSpent: 478 } } });
    assert.equal(end.includes('478'), side === 'zombie');
  }
});
