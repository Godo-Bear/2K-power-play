// An online match, played out on the server (inside the room's Durable Object, src/worker.js).
// Every player's browser only sends its controls and draws what it is sent, so nobody's copy of the game
// (not even the one who made the room) decides what happens or who wins.
// The game modules are the same ones the browser runs; env.js stands in for the page they expect.
import './env.js';
import * as THREE from 'three';
import { Game } from '../../public/js/game.js';
import { TEAMS } from '../../public/js/data.js';
import { buildArena } from '../../public/js/arena.js';
import { sfx } from '../../public/js/audio.js';
import { makeRemoteInput, snapshot, packEvent } from '../../public/js/net.js';

export const TEAM_COUNT = TEAMS.length;
export const STEP = 1 / 60;

// Game sounds go into the event queue of the match being stepped right now (several rooms can share one server,
// and these modules, so the queue is swapped in around every call into a match). Menu sounds and the green chime
// stay on each player's own screen.
const SFX_LOCAL = new Set(['menu', 'select', 'levelUp', 'green']);
let sink = null;
for (const k of Object.keys(sfx)) sfx[k] = SFX_LOCAL.has(k) ? () => {} : (...a) => { if (sink) sink.push({ s: k, a }); };

export class ServerMatch {
  // setup: { home, away, q, autoSubs, seats: [{ slot, side: 'home'|'away', pos, name }] } (already checked by the room)
  constructor(setup) {
    this.queue = [];
    this.statsT = 0;
    this.readySlots = new Set();
    this.result = null;
    this.names = {};
    this.playT = 0;          // seconds of live play so far
    this.active = {};        // when (in live play) each seat last touched the stick or a button
    const scene = new THREE.Scene();
    const home = TEAMS[setup.home], away = TEAMS[setup.away];
    const arena = buildArena(scene, home, away, {});
    // A controller for each seat; one person alone on a side switches players as usual, a pair each play one position
    this.remotes = {};
    const controllers = { home: [], away: [] }, locks = { home: [], away: [] }, netSeats = [];
    for (const x of setup.seats) {
      const inp = (this.remotes[x.slot] = makeRemoteInput());
      this.names[x.slot] = x.name;
      this.active[x.slot] = 0;
      controllers[x.side].push(inp);
      locks[x.side].push(x.pos);
      netSeats.push({ slot: x.slot, side: x.side === 'home' ? 0 : 1, which: controllers[x.side].length });
    }
    for (const side of ['home', 'away']) if (controllers[side].length < 2) locks[side] = [];
    // the room maker's side is the "user" side (whose point of view the feedback colours take), as it always was
    const userSide = (setup.seats.find((x) => x.slot === 0) || setup.seats[0]).side;
    const both = controllers.home.length && controllers.away.length;
    this.run(() => {
      const g = new Game(scene, arena, home, away, { difficulty: 'pro', quarterMinutes: setup.q, userSide, playerLock: -1, versus: !!both, controllers, locks, autoSubs: setup.autoSubs !== false }, this.makeHud());
      this.game = g;
      g.netSeats = netSeats;
      g.serverSim = true;
      g.on((type, d) => {
        const e = packEvent(g, type, d);
        if (e) this.queue.push(e);
        if (type === 'gameOver' && !this.result) this.result = { homeWon: d.winner === g.home, score: `${g.home.score}-${g.away.score}` };
      });
      g.state = 'intro';   // frozen until everyone has loaded the court
    });
  }

  run(fn) {
    const before = sink;
    sink = this.queue;
    try { return fn(); } finally { sink = before; }
  }

  // The HUD calls the game makes, sent to everyone (the same messages the room maker's browser used to send)
  makeHud() {
    const q = (h, a) => this.queue.push({ h, a });
    return {
      toast: (...a) => q('toast', a),
      hideToast: () => q('hideToast', []),
      feedback: (...a) => q('feedback', a),
      scored: (team, pts, p) => { this.statsT = 99; q('scored', [team.isHome ? 0 : 1, pts, this.game.idOf(p)]); },
      timeout: (g, team) => { this.statsT = 99; q('timeout', [team.isHome ? 0 : 1]); },
      hideTimeout: () => q('hideTimeout', []),
      gameOver: () => { this.statsT = 99; q('over', []); },
    };
  }

  get started() { return this.game.state !== 'intro'; }
  get over() { return this.game.state === 'over'; }

  input(slot, m) {
    const r = this.remotes[slot];
    if (!r || !m || typeof m !== 'object') return;
    r.receive(m);
    if (r.moveX || r.moveY || r._held || r._tap) this.active[slot] = this.playT;
  }
  // Seats that have touched nothing for `secs` of live play (away from the game: two of those would tie 0-0 for ever)
  idle(secs) { return Object.keys(this.remotes).map(Number).filter((s) => this.playT - (this.active[s] || 0) > secs); }

  // A player has the court loaded; the tip-off waits for everyone
  ready(slot) {
    if (!this.remotes[slot]) return;
    this.readySlots.add(slot);
    this.beginIfReady();
  }
  beginIfReady(force = false) {
    if (this.started) return;
    if (!force && !Object.keys(this.remotes).every((s) => this.readySlots.has(Number(s)))) return;
    this.run(() => { this.game.begin(); });
    this.queue.push({ h: 'hideToast', a: [] }, { s: 'cheer', a: [0.8] });
  }

  // Someone left: the CPU takes over their player (a teammate, if any, carries on)
  drop(slot, why = 'LEFT') {
    const g = this.game, r = this.remotes[slot];
    if (!r) return;
    for (const t of g.teams) {
      if (t.input2 === r) { t.input2 = null; t.cp2 = null; t.lock2 = null; t.duo = false; }
      if (t.input === r) {
        t.input = t.input2; t.cp = t.cp2; t.lock = t.lock2; t.input2 = null; t.cp2 = null; t.lock2 = null; t.duo = false;
        for (const x of g.netSeats) if (x.side === (t === g.home ? 0 : 1) && x.which === 2) x.which = 1;
      }
      if (!t.input && !t.input2) t.human = false;
    }
    g.netSeats = g.netSeats.filter((x) => x.slot !== slot);
    delete this.remotes[slot];
    this.queue.push({ h: 'toast', a: [`${String(this.names[slot] || 'A player').toUpperCase()} ${why}`, 'The CPU has taken over their player', 3] });
    this.beginIfReady();
  }

  // Seats still played by a person, and which side each is on
  seats() { return this.game.netSeats.map((x) => ({ slot: x.slot, side: x.side ? 'away' : 'home' })); }

  // Run the game forward by `frames` steps of 1/60 s, then return the message for everyone (state + what happened)
  advance(frames) {
    this.run(() => {
      for (let i = 0; i < frames; i++) {
        for (const r of Object.values(this.remotes)) r.tick();
        this.game.update(STEP);
        if (this.game.state === 'live') this.playT += STEP;
      }
    });
    this.statsT += frames * STEP;
    const withStats = this.statsT >= 1;
    if (withStats) this.statsT = 0;
    const s = this.run(() => snapshot(this.game, withStats));
    if (this.queue.length) s.ev = this.queue.splice(0);
    return JSON.stringify(s);
  }
}
