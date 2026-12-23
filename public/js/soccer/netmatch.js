// An online match as one player's browser sees it. The real game runs on the server (src/sim/soccer-server.js); this
// copy never plays it. It keeps the teams, names and numbers the match screen reads, fills them in from the server's
// messages, draws the server's snapshots a moment behind the newest so the picture always has one to move toward, and
// sends the player's controls back.
import { Match } from './sim/match.js';

const DELAY = 0.1;                 // seconds behind the newest snapshot
const r2 = (v) => Math.round(v * 100) / 100;

export class NetMatch extends Match {
  // o: the same options the server's match was made with (the same teams); room: the connection (net.js Room)
  constructor(o, room) {
    super({ ...o, humans: {} });
    this.room = room;
    this.buf = [];                  // snapshots still to be drawn: { t, s, ev, done }
    this.renderT = null;            // the match time the picture shows
    this.drawn = super.snap();
    this.sent = { mx: 0, mz: 0, b: 0, at: -1 };
    this.taps = 0;
    this.readySent = false;
    this.lastMsg = performance.now();
  }

  // Nothing is decided here
  ev() {}
  drain() { return []; }
  step() {}
  resume() {}
  snap() { return this.drawn; }
  begin() { if (!this.readySent) { this.readySent = true; this.room.send({ k: 'ready' }); } }
  // A substitution goes to the server, which makes it (and tells everyone) if it is allowed
  substitute(side, slot, bench) { this.room.send({ k: 'sub', slot, bench }); return true; }

  // The player's controls: sent when they change (a tap at once), and four times a second anyway
  send(pk, now) {
    const p = pk || { mx: 0, mz: 0, b: 0, t: 0 };
    this.taps |= p.t || 0;
    const s = this.sent;
    const changed = p.b !== s.b || Math.abs(p.mx - s.mx) > 0.04 || Math.abs(p.mz - s.mz) > 0.04;
    if (!this.taps && (!changed || now - s.at < 1 / 40) && now - s.at < 0.25) return;
    this.room.send({ k: 'i', mx: r2(p.mx), mz: r2(p.mz), b: p.b, t: this.taps });
    s.mx = p.mx; s.mz = p.mz; s.b = p.b; s.at = now;
    this.taps = 0;
  }

  // A message from the server
  receive(msg) {
    if (!msg || !msg.s) return;
    this.lastMsg = performance.now();
    if (msg.st) msg.st.forEach((x, i) => { if (this.teams[i] && x) Object.assign(this.teams[i].stats, x); });
    if (msg.sta) msg.sta.forEach((v, i) => { if (this.players[i]) this.players[i].stamina = v; });
    this.buf.push({ t: msg.s.t, s: msg.s, ev: msg.ev || [], rt: msg.rt, rtOut: msg.rtOut, done: false });
    // a tab left in the background stops drawing but keeps receiving: catch up quietly
    if (this.buf.length > 600) {
      const old = this.buf.splice(0, this.buf.length - 300);
      for (const f of old) if (!f.done) this.absorb(f);
      this.renderT = null;
    }
  }

  // What a snapshot and its events change in this copy (the score, the clock, substitutions, cards, the result)
  absorb(f) {
    f.done = true;
    const s = f.s;
    this.time = s.t; this.state = s.st; this.half = s.half; this.clock = s.clk; this.added[s.half] = s.add;
    this.score = s.sc.slice();
    for (const e of f.ev) {
      switch (e.k) {
        case 'goal': this.goals.push(e); break;
        case 'subQueued': this.subQueue.push({ side: e.side, slot: e.slot, id: e.id }); break;
        case 'sub': {
          const slot = e.idx - e.side * 11;
          this.subQueue = this.subQueue.filter((q) => !(q.side === e.side && q.slot === slot));
          if (e.rec) this.doSub(e.side, slot, e.rec.id);
          break;
        }
        case 'card': { const p = this.players[e.p]; if (p) { if (e.card === 'yellow') p.yellow = 1; else p.off = true; } break; }
        case 'over': this.result = { score: e.score, winner: e.winner, pens: e.pens }; break;
        default: break;
      }
    }
    if (f.rt) f.rt.forEach((x, i) => { if (this.players[i] && x) this.players[i].st = x; });
    if (f.rtOut) f.rtOut.forEach((list, side) => (list || []).forEach((x, k) => { const d = this.teams[side].subsDone[k]; if (d && x) d.st = x; }));
  }

  // Move the picture on by dt: the two snapshots to draw between, how far between, and what happened on the way
  advance(dt) {
    // real time, not the frame's (capped) step: a slow device must not fall further and further behind
    const now = performance.now() / 1000;
    if (this.lastAdv) dt = Math.min(1, Math.max(0, now - this.lastAdv));
    this.lastAdv = now;
    const B = this.buf;
    if (!B.length) return null;
    const newest = B[B.length - 1].t;
    const target = newest - DELAY;
    if (this.renderT == null || Math.abs(target - this.renderT) > 1) this.renderT = target;     // first, or after a long stall
    else { this.renderT += dt; this.renderT += (target - this.renderT) * Math.min(1, dt * 2); }
    if (this.renderT > newest) this.renderT = newest;
    let i = 0;
    while (i + 1 < B.length && B[i + 1].t <= this.renderT) i++;
    const ev = [];
    for (let k = 0; k <= i; k++) if (!B[k].done) { this.absorb(B[k]); for (const e of B[k].ev) ev.push(e); }
    const a = B[i], b = B[i + 1] || a;
    const u = b.t > a.t ? Math.max(0, Math.min(1, (this.renderT - a.t) / (b.t - a.t))) : 1;
    if (i > 0) B.splice(0, i);
    this.drawn = b.s;
    return { a: a.s, b: b.s, u, ev };
  }
}
