// Exercise the actual host referee and native adapter together without sockets.
// Tests advance the helper clock explicitly via fakeGame.tick.
import { Referee } from '../helper/src/referee.js';
import { NativeLawn } from '../mod/src/game/nativeLawn.js';
import { M, SIDES } from '../shared/protocol.js';

export class LocalMatch extends NativeLawn {
  constructor(options) {
    const { world, testMode, loadout, send, onEnd } = options;
    const referee = new Referee({ world, testMode, hostSide: SIDES.PLANT, deliver: (side, msg) => {
      if (side === SIDES.ZOMBIE) return send(msg);
      if (msg.k === M.END) onEnd?.(msg);
      return this.onMessage(msg);
    } });
    super({ ...options, send: msg => referee.receive(SIDES.PLANT, msg) });
    this.referee = referee;
    this.econ = referee.econ;
    if (loadout) this.onLoadout(loadout);
  }

  tick(tick) {
    super.tick(tick);
    this.referee.tick(tick.deltaSeconds);
  }

  onLoadout(msg) { this.referee.receive(SIDES.ZOMBIE, { ...msg, k: M.LOADOUT }); }

  onCommand(msg) {
    const op = this.econ.cards.get(msg.id)?.kind === 'item' ? 'useItem' : 'placeZombie';
    return this.referee.receive(SIDES.ZOMBIE, { op, ...msg, k: M.CMD });
  }
}
