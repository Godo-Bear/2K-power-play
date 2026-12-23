// An online round of golf, played out on the server (inside the room's Durable Object, src/worker.js). Golf takes turns,
// so the browsers don't stream controls: the player whose turn it is sends the shot they swung (club, aim, power and how
// well they struck it), the round here plays it with the shared physics and rules (public/js/golf/sim/round.js) and
// tells everyone what happened: the ball's flight, where it finished and the score. Nobody's copy decides where a ball
// goes. A player who takes too long, or leaves, has their shot played for them.
import { Round } from '../../public/js/golf/sim/round.js';
import { COURSES } from '../../public/js/golf/sim/course.js';
import { cpuInput } from '../../public/js/golf/sim/cpu.js';
import { FULL } from '../../public/js/golf/sim/clubs.js';
import { rng, hash32 } from '../../public/js/golf/sim/rng.js';
import { ONLINE_ATTR } from '../../public/js/golf/golfers.js';

export const COURSE_COUNT = COURSES.length;
export const HOLE_SETS = ['3', 'front', 'back', '18'];
export const WINDS = [0, 0.6, 1, 1.4];
export const STIMPS = [10, 11.5, 13];
const CLUB_IDS = new Set(FULL.map((c) => c.id));
const TURN_SECS = 60;           // the shot clock (after the last ball has finished moving)
const START_SECS = 25;          // the first tee shot: everyone loads the course and watches the flyover
const HOLE_SECS = 16;           // between holes: the scorecard, the next hole loading and its flyover
const AWAY_SECS = 2.5;          // a player who left: their shot comes after a short pause
const TIMEOUTS_AWAY = 2;        // shots in a row played for someone before they count as away

export function holesOf(opt, seed) {
  if (opt === 'front') return [...Array(9).keys()];
  if (opt === 'back') return [...Array(9).keys()].map((i) => i + 9);
  if (opt === '3') { const s = seed % 16; return [s, s + 1, s + 2]; }
  return [...Array(18).keys()];
}

const r2 = (v) => Math.round(v * 100) / 100;
const r3 = (v) => Math.round(v * 1000) / 1000;
const num = (v, lo, hi, d) => { const n = Number(v); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; };

// the simulated flight as plain numbers (positions to the centimetre)
function packRes(res) {
  const pts = [];
  const P = res.pts || [];
  for (let i = 0; i < P.length; i += 4) pts.push(r3(P[i]), r2(P[i + 1]), r3(P[i + 2]), r2(P[i + 3]));
  const events = (res.events || []).map((e) => {
    const o = {};
    for (const [k, v] of Object.entries(e)) o[k] = typeof v === 'number' ? r3(v) : v;
    return o;
  });
  const w = res.water && typeof res.water === 'object' ? Object.fromEntries(Object.entries(res.water).map(([k, v]) => [k, typeof v === 'number' ? r3(v) : v])) : !!res.water;
  return {
    pts, events, end: { x: r3(res.end.x), y: r3(res.end.y), z: r3(res.end.z) }, surf: res.surf, result: res.result,
    holed: !!res.holed, water: w, oob: !!res.oob, carry: r2(res.carry || 0), total: r2(res.total || 0), apex: r2(res.apex || 0),
    flightT: r3(res.flightT || 0), landAngle: r2(res.landAngle || 0), time: r3(res.time || 0),
  };
}

export class GolfServerRound {
  // setup: { sport: 'golf', course (index), holes: [hole numbers], seed, day, wind, stimp,
  //          seats: [{ slot, name, user }] } (already checked by the room)
  constructor(setup, now = Date.now()) {
    this.setup = setup;
    this.remotes = {};
    this.names = {};
    for (const s of setup.seats) { this.remotes[s.slot] = { timeouts: 0, away: false }; this.names[s.slot] = s.name; }
    const players = setup.seats.map((s) => ({ id: `s${s.slot}`, name: s.name, slot: s.slot, human: true, attr: ONLINE_ATTR }));
    this.Rd = new Round({ course: COURSES[setup.course], holes: setup.holes, players, day: setup.day, seed: setup.seed, windScale: setup.wind, stimp: setup.stimp, format: 'stroke' });
    this.rnd = rng(hash32('online-golf', setup.seed));
    this.Rd.startHole(0);
    this.cur = this.Rd.next();
    this.seq = 0;
    this.turnAt = now + START_SECS * 1000 + TURN_SECS * 1000;
    this.readySlots = new Set();
    this.result = null;
    this.out = [];
  }

  get started() { return true; }
  get over() { return !!this.result; }
  get game() { return { home: { score: 0 }, away: { score: 0 } }; }

  ready(slot) { if (this.remotes[slot]) this.readySlots.add(slot); }
  beginIfReady() { /* the first shot clock covers loading */ }
  input() { /* golf has no live controls */ }
  idle() { return []; }
  advance() { return null; }

  // A shot from a browser the server can't trust: only from the player whose turn it is, for this shot, with real
  // clubs and a swing inside what the swing meter can give
  shot(slot, msg, now = Date.now()) {
    const p = this.cur;
    if (this.result || !p || p.slot !== slot || !msg || (msg.n | 0) !== this.seq) return null;
    const heading = num(msg.heading, -1e3, 1e3, 0);
    let input;
    if (msg.putt) input = { putt: true, dist: num(msg.dist, 0.05, 40, 1), heading, err: num(msg.err, -2.2, 2.2, 0) * 0.8 };
    else {
      if (!CLUB_IDS.has(msg.club)) return null;
      input = { club: msg.club, power: num(msg.power, 0.05, 1.1, 1), err: num(msg.err, -2.2, 2.2, 0), heading, shape: Math.sign(num(msg.shape, -1, 1, 0)), spin: Math.sign(num(msg.spin, -1, 1, 0)) };
    }
    this.remotes[slot].timeouts = 0;
    this.remotes[slot].away = false;
    return this.play(p, input, now, msg.pf ? 1 : 0, 0);
  }

  // the shot is played for someone (out of time, or gone): the caddie's plan, struck like a steady pro
  auto(p, now) {
    const input = cpuInput(this.Rd, p, this.rnd);
    const clean = input.putt
      ? { putt: true, dist: input.dist, heading: input.heading, err: 0, noise: 0, lineErr: input.lineErr, paceErr: input.paceErr }
      : { club: input.club, power: input.power, err: input.err, heading: input.heading, shape: input.shape || 0, spin: input.spin || 0 };
    return this.play(p, clean, now, 0, 1);
  }

  play(p, input, now, perfect, auto) {
    const Rd = this.Rd;
    const hole = Rd.idx;
    const res = Rd.play(p, input, this.rnd);
    const b = p.ball;
    const out = {
      k: 'gs', n: this.seq, h: hole, i: p.i, auto, pf: perfect,
      in: { ...input, noise: undefined },
      r: packRes(res),
      b: { x: r3(b.x), z: r3(b.z), surf: b.surf, strokes: b.strokes, putts: b.putts, penalties: b.penalties, holed: b.holed, picked: b.picked },
      tot: p.total, tp: p.toPar,
    };
    this.seq++;
    let wait = (res.time || 2) + 4;
    let nx = Rd.next();
    if (!nx) {
      if (Rd.idx >= Rd.holes.length - 1) {
        const players = Rd.players.map((q) => ({ name: q.name, slot: q.slot, total: q.total, toPar: q.toPar }));
        const best = Math.min(...players.map((q) => q.total));
        this.result = { players, winners: players.filter((q) => q.total === best).map((q) => q.slot) };
        out.over = this.result;
      } else {
        Rd.startHole(Rd.idx + 1);
        nx = Rd.next();
        wait += HOLE_SECS;
      }
    }
    this.cur = this.result ? null : nx;
    if (this.cur) {
      const r = this.remotes[this.cur.slot];
      this.turnAt = now + (wait + (!r || r.away ? AWAY_SECS : TURN_SECS)) * 1000;
    }
    return JSON.stringify(out);
  }

  // Called a couple of times a second: shots that are out of time get played
  tick(now = Date.now()) {
    const msgs = this.out.splice(0);
    const p = this.cur;
    if (!this.result && p && now >= this.turnAt) {
      const r = this.remotes[p.slot];
      if (r && !r.away && ++r.timeouts >= TIMEOUTS_AWAY) { r.away = true; msgs.push(JSON.stringify({ k: 'gaway', name: this.names[p.slot] || 'A player' })); }
      msgs.push(this.auto(p, now));
    }
    return msgs;
  }

  // Someone left: their shots are played for them from now on
  drop(slot, why = 'LEFT') {
    const r = this.remotes[slot];
    if (!r) return;
    delete this.remotes[slot];
    this.out.push(JSON.stringify({ k: 'gleft', name: String(this.names[slot] || 'A player'), why }));
    if (this.cur && this.cur.slot === slot) this.turnAt = Math.min(this.turnAt, Date.now() + AWAY_SECS * 1000);
  }
  seats() { return this.setup.seats.filter((x) => this.remotes[x.slot]).map((x) => ({ slot: x.slot })); }
}
