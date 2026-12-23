// An online soccer match, played out on the server (inside the room's Durable Object, src/worker.js), like the
// basketball one in server-game.js: each player's browser only sends its controls and draws the snapshots it is sent,
// so nobody's copy decides the score. The engine is the same one the browser runs offline (it needs no page at all).
import { Match } from '../../public/js/soccer/sim/match.js';
import { CLUBS } from '../../public/js/soccer/sim/clubs.js';
import { onlineTeams } from '../../public/js/soccer/league.js';
import * as Human from '../../public/js/soccer/sim/human.js';

export const CLUB_COUNT = CLUBS.length;
export const HALVES = [3, 4, 5, 6];
const STEP = 1 / 60;
const BITS = 511;                         // every button there is
// how long the server lets each break run before it moves the game on (the browsers show their celebrations,
// replays and the half-time table in that time)
const GOAL_SECS = 11, HALF_SECS = 14, FULL_SECS = 4;

export class SoccerServerMatch {
  // setup: { sport: 'soccer', home, away (club numbers), half (real minutes), knockout, seed,
  //          seats: [{ slot, side: 'home'|'away', name, user }] } (already checked by the room)
  constructor(setup) {
    this.setup = setup;
    this.names = {};
    this.remotes = {};
    this.active = {};
    this.readySlots = new Set();
    this.playT = 0;
    this.statsT = 99;
    this.result = null;
    const humans = {};
    for (const x of setup.seats) {
      humans[x.slot] = x.side === 'home' ? 0 : 1;
      this.remotes[x.slot] = { mx: 0, mz: 0, b: 0, t: 0 };
      this.names[x.slot] = x.name;
      this.active[x.slot] = 0;
    }
    const [home, away] = onlineTeams(setup);
    this.m = new Match({ home, away, halfLen: setup.half * 60, humans, knockout: !!setup.knockout, seed: setup.seed, replays: true });
    this.since = 0;                 // seconds in the current state (breaks only)
    this.lastState = this.m.state;
  }

  get started() { return this.m.state !== 'intro'; }
  get over() { return this.m.state === 'over'; }
  get game() { return { home: { score: this.m.score[0] }, away: { score: this.m.score[1] } }; }

  // Controls from a browser the server can't trust: the stick is kept to a real stick's range, buttons to real ones
  input(slot, msg) {
    const r = this.remotes[slot];
    if (!r || !msg || typeof msg !== 'object') return;
    let x = Number(msg.mx), z = Number(msg.mz);
    if (!Number.isFinite(x) || !Number.isFinite(z)) { x = 0; z = 0; }
    const l = Math.hypot(x, z);
    if (l > 1) { x /= l; z /= l; }
    r.mx = x; r.mz = z;
    r.b = (msg.b | 0) & BITS;
    r.t |= (msg.t | 0) & BITS;
    if (l > 0.2 || r.b || r.t) this.active[slot] = this.playT;
  }
  // A substitution asked for by a seat: only for its own side
  sub(slot, msg) {
    const seat = this.setup.seats.find((x) => x.slot === slot);
    if (!seat || !this.remotes[slot] || !msg) return;
    const side = seat.side === 'home' ? 0 : 1;
    const out = msg.slot | 0, bench = msg.bench | 0;
    if (out < 0 || out > 10 || bench < 0 || bench > 20) return;
    this.m.substitute(side, out, bench);
  }
  // Seats that have touched nothing for `secs` of live play
  idle(secs) { return Object.keys(this.remotes).map(Number).filter((s) => this.playT - (this.active[s] || 0) > secs); }

  ready(slot) {
    if (!this.remotes[slot]) return;
    this.readySlots.add(slot);
    this.beginIfReady();
  }
  beginIfReady(force = false) {
    if (this.started) return;
    if (!force && !Object.keys(this.remotes).every((s) => this.readySlots.has(Number(s)))) return;
    this.m.begin();
  }

  // Someone left: the computer takes over (a team-mate, if any, carries on)
  drop(slot, why = 'LEFT') {
    if (!this.remotes[slot]) return;
    const h = this.m.hum[slot];
    const side = h ? h.side : -1;
    Human.leave(this.m, slot);
    delete this.remotes[slot];
    if (side >= 0 && !Object.values(this.m.hum).some((x) => x.side === side)) this.m.teams[side].cpu = true;
    this.m.ev('left', { name: String(this.names[slot] || 'A player'), why });
    this.beginIfReady();
  }
  seats() { return this.setup.seats.filter((x) => this.remotes[x.slot]).map((x) => ({ slot: x.slot, side: x.side })); }

  // Run the game forward by `frames` steps of 1/60 s; returns the message for everyone (the state and what happened)
  advance(frames) {
    const m = this.m;
    const ev = [];
    for (let i = 0; i < frames; i++) {
      const inputs = {};
      for (const [slot, r] of Object.entries(this.remotes)) { inputs[slot] = { mx: r.mx, mz: r.mz, b: r.b, t: r.t }; r.t = 0; }
      m.step(inputs);
      if (m.state === 'play') this.playT += STEP;
      // the breaks move on by themselves here (offline, the player's screen does it)
      if (m.state !== this.lastState) { this.lastState = m.state; this.since = 0; }
      this.since += STEP;
      if ((m.state === 'goal' && this.since > GOAL_SECS) || (m.state === 'halftime' && this.since > HALF_SECS) || (m.state === 'fulltime' && this.since > FULL_SECS)) { m.resume(); this.since = 0; }
      for (const e of m.drain()) ev.push(e);
    }
    const out = { k: 'ss', s: m.snap() };
    if (ev.length) out.ev = ev;
    this.statsT += frames * STEP;
    if (this.statsT >= 1 || ev.some((e) => e.k === 'sub' || e.k === 'over')) {
      this.statsT = 0;
      out.st = m.teams.map((t) => t.stats);
      out.sta = m.players.map((p) => Math.round(p.stamina * 100) / 100);
    }
    if (m.state === 'over' && !this.result) {
      this.result = { ...m.result, homeWon: m.result.winner === 0, score: `${m.score[0]}-${m.score[1]}` };
      out.rt = m.players.map((p) => p.st);
      out.rtOut = m.teams.map((t) => t.subsDone.map((x) => x.st));
    }
    return JSON.stringify(out);
  }
}
