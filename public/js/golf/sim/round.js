// A round of golf for a group of players: whose turn it is, playing each shot, the rules (water and out of bounds
// penalties, unplayable lies, tap-ins, picking up), wind for each hole, and the scorecard. The same code runs a round in
// the browser and on the server for online rounds: inputs in, simulated shots out.
import { getHole, S, YD } from './course.js';
import { simulate, waterDrop, R } from './ball.js';
import { clubById, swing, putt } from './clubs.js';
import { hash32, rng, clamp } from './rng.js';
import { THEMES, lookOf } from './course.js';

export const TAP_IN = 0.45;                      // putts this close are knocked in
export const MAX_OVER = 5;                       // pick up at par + 5

export class Round {
  // o: { course, holes: [hole indices], players: [{ id, name, human, attr, look }], day (0..3: the pin positions),
  //      seed, windScale (0 calm .. 1.5 blustery), stimp, firm, format: 'stroke' | 'match' }
  constructor(o) {
    this.course = o.course;
    this.holes = o.holes || [...Array(18).keys()];
    this.day = o.day ?? 0;
    this.seed = o.seed ?? 1;
    this.stimp = o.stimp ?? 11.5;
    this.firm = o.firm ?? (THEMES[this.course.theme].label === 'Links' ? 1.25 : THEMES[this.course.theme].label === 'Desert' ? 1.1 : 1);
    this.format = o.format || 'stroke';
    this.windScale = o.windScale ?? 1;
    this.players = o.players.map((p, i) => ({
      ...p, i, card: [], total: 0, toPar: 0, done: false,
      ball: null, stats: { fir: 0, firOf: 0, gir: 0, putts: 0, drives: [], penalties: 0, sand: 0, saves: 0, birdies: 0, eagles: 0 },
    }));
    this.idx = -1;                                // the hole being played (index into this.holes)
    this.H = null;
    this.rnd = rng(hash32('round', this.seed, this.course.id));
    this.log = [];
  }
  get holeNo() { return this.holes[this.idx]; }
  get finished() { return this.idx >= this.holes.length - 1 && this.holeDone(); }

  // the wind on each hole: a steady breeze for the day with a hole-by-hole shift
  windFor(n) {
    const T = lookOf(this.course);
    const r = rng(hash32('wind', this.seed, this.course.id, n));
    const day = rng(hash32('windday', this.seed, this.course.id));
    const base = (T.wind[0] + day() * (T.wind[1] - T.wind[0])) * this.windScale;
    const dir0 = day() * Math.PI * 2;
    const dir = dir0 + (r() - 0.5) * 1.6 + n * 0.9;                // each hole points a different way
    const speed = Math.max(0, base * (0.75 + r() * 0.5));
    return { x: Math.sin(dir) * speed, z: -Math.cos(dir) * speed, speed, dir };
  }

  startHole(k = this.idx + 1) {
    this.idx = k;
    const n = this.holes[k];
    this.H = getHole(this.course, n).build();
    this.pin = this.H.pins[this.day % 4];
    this.wind = this.windFor(n);
    const tee = this.teeSpot();
    // honour: the best score on the last hole tees off first
    const order = this.players.slice().sort((a, b) => {
      const la = a.card[k - 1], lb = b.card[k - 1];
      return (la?.strokes ?? 0) - (lb?.strokes ?? 0) || a.i - b.i;
    });
    this.teeOrder = order.map((p) => p.i);
    for (const p of this.players) {
      p.ball = { x: tee.x, y: tee.y, z: tee.z, surf: S.tee, strokes: 0, holed: false, picked: false, putts: 0, onGreenAt: null, shots: [], fromTee: true, penalties: 0, inSand: false };
    }
    this.teed = new Set();
    return this.H;
  }
  teeSpot() {
    const H = this.H;
    // tee markers move a little each day
    const z = -1.5 - (this.day % 3) * 2.5, x = ((this.day * 7) % 5 - 2) * 0.6;
    return { x, z, y: H.height(x, z) + R + 0.025 };
  }
  distToPin(p) { const b = p.ball; return Math.hypot(b.x - this.pin.x, b.z - this.pin.z); }
  holeDone() { return this.H && this.players.every((p) => p.ball.holed || p.ball.picked); }

  // who plays next: the tee order until everyone's away, then whoever is farthest from the hole
  next() {
    if (this.holeDone()) return null;
    for (const i of this.teeOrder) if (!this.teed.has(i)) return this.players[i];
    let best = null, bd = -1;
    for (const p of this.players) {
      if (p.ball.holed || p.ball.picked) continue;
      const d = this.distToPin(p);
      if (d > bd) { bd = d; best = p; }
    }
    return best;
  }

  // the state of a player's ball for choosing a shot
  lieOf(p) {
    const b = p.ball, H = this.H;
    const f = H.field(b.x, b.z);
    return { surf: b.surf, h: f.h, s: f.s, d: f.d, normal: H.normal(b.x, b.z, {}), dist: this.distToPin(p), onGreen: b.surf === S.green };
  }

  // Play a shot. input: { club, power, err, heading, shape, spin } or { putt: true, dist, heading, err }
  // returns the simulated result with the rules applied
  // forced: an online round's shot as the server played it (the flight comes from there; the rules run here the same)
  play(p, input, rnd = this.rnd, forced = null) {
    const H = this.H, b = p.ball;
    const from = { x: b.x, y: b.y, z: b.z, surf: b.surf };
    const onGreen = b.surf === S.green;
    let L = { meta: null };
    const attr = p.attr || {};
    if (forced) { /* nothing to simulate */ } else if (input.putt) {
      L = putt({ dist: input.dist, heading: input.heading, err: input.err || 0, lineErr: input.lineErr || 0, paceErr: input.paceErr || 0, pos: { x: b.x, y: H.height(b.x, b.z) + R, z: b.z }, attr, stimp: this.stimp, rng: rnd, noise: input.noise ?? 1 });
    } else {
      const club = clubById(input.club);
      const y = b.surf === S.tee ? H.height(b.x, b.z) + R + (club.kind === 'wood' && club.id === 'D' ? 0.035 : club.kind === 'wood' ? 0.015 : 0.005) : H.height(b.x, b.z) + R;
      L = swing({ club, power: input.power, err: input.err || 0, heading: input.heading, shape: input.shape || 0, spin: input.spin || 0, surf: b.surf, pos: { x: b.x, y, z: b.z }, normal: H.normal(b.x, b.z, {}), attr, rng: rnd, noise: input.noise ?? 1 });
    }
    const res = forced ? { ...forced, pts: Float32Array.from(forced.pts || []), events: (forced.events || []).map((e) => ({ ...e })), end: { ...forced.end } } : simulate(H, L, { wind: input.putt ? { x: 0, z: 0 } : this.wind, pin: this.pin, flagIn: !onGreen, stimp: this.stimp, firm: this.firm, rng: rnd });
    res.input = input; res.from = from; res.launch = L.meta;
    // the launch itself, for steering the ball in the air (offline): kept off the copy that goes over the network
    if (!forced) Object.defineProperty(res, 'L0', { value: L, enumerable: false });
    b.strokes++;
    if (onGreen || input.putt) b.putts++;
    this.teed.add(p.i);
    const par = H.par;
    // the rules
    res.penalty = 0;
    if (res.holed) {
      b.holed = true; b.x = this.pin.x; b.z = this.pin.z; b.y = H.height(b.x, b.z);
    } else if (res.water) {
      res.penalty = 1;
      const d = waterDrop(H, res.water, from, this.pin);
      b.x = d.x; b.z = d.z; b.surf = H.field(d.x, d.z).surf;
      if (b.surf === S.water || b.surf === S.green) b.surf = S.rough;
      res.drop = { x: b.x, z: b.z };
    } else if (res.oob) {
      res.penalty = 1;                                       // stroke and distance: play again from where it was
      b.x = from.x; b.z = from.z; b.surf = from.surf;
      res.drop = { x: b.x, z: b.z, replay: true };
    } else {
      b.x = res.end.x; b.z = res.end.z; b.surf = res.surf;
      // knocked in from close range
      if (b.surf === S.green && Math.hypot(b.x - this.pin.x, b.z - this.pin.z) < TAP_IN) {
        res.tapIn = true;
        b.strokes++; b.putts++;
        b.holed = true; b.x = this.pin.x; b.z = this.pin.z;
      }
      // tucked hard against a tree trunk: unplayable, a stroke to drop clear
      if (!b.holed && this.unplayable(b)) {
        res.penalty = 1; res.unplayable = true;
        const c = this.clearSpot(b);
        b.x = c.x; b.z = c.z; b.surf = H.field(c.x, c.z).surf;
        res.drop = { x: b.x, z: b.z };
      }
    }
    b.strokes += res.penalty;
    b.penalties += res.penalty;
    b.y = H.height(b.x, b.z) + R;
    // stats
    if (b.shots.length === 0 && par > 3) {
      p.stats.firOf++;
      if (!res.penalty && (b.surf === S.fairway || (b.holed && !res.tapIn))) { p.stats.fir++; res.fairway = true; }
      b.fir = !!res.fairway;
      if (input.club === 'D' && !res.penalty) p.stats.drives.push(res.total * YD);
    }
    if ((b.surf === S.green || b.holed) && b.onGreenAt === null) b.onGreenAt = b.strokes - (res.tapIn ? 1 : 0);
    if (from.surf === S.sand) b.inSand = true;
    b.shots.push({ club: input.putt ? 'P' : input.club, from, to: { x: b.x, z: b.z }, surf: b.surf, carry: res.carry, total: res.total, penalty: res.penalty, holed: res.holed || !!res.tapIn });
    // picking up
    if (!b.holed && b.strokes >= par + MAX_OVER) { b.picked = true; res.pickedUp = true; }
    if (b.holed || b.picked) this.finishHole(p);
    res.strokes = b.strokes;
    return res;
  }

  unplayable(b) {
    if (b.surf === S.green || b.surf === S.fringe) return false;
    for (const i of this.H.treesNear(b.x, b.z)) {
      const t = this.H.trees[i];
      if (t.tr > 0 && Math.hypot(b.x - t.x, b.z - t.z) < t.tr + 0.12) return true;
    }
    return false;
  }
  clearSpot(b) {
    const H = this.H;
    for (let r = 1; r < 8; r += 0.5) for (let a = 0; a < 12; a++) {
      const ang = a / 12 * Math.PI * 2, x = b.x + Math.cos(ang) * r, z = b.z + Math.sin(ang) * r;
      if (Math.hypot(x - this.pin.x, z - this.pin.z) < Math.hypot(b.x - this.pin.x, b.z - this.pin.z) - 0.2) continue;
      const f = H.field(x, z);
      if (f.surf !== S.water && !f.oob && !this.unplayable({ x, z, surf: f.surf })) return { x, z };
    }
    return { x: b.x, z: b.z };
  }

  finishHole(p) {
    const b = p.ball, par = this.H.par;
    const strokes = b.picked ? par + MAX_OVER : b.strokes;
    const gir = b.onGreenAt !== null && b.onGreenAt <= par - 2;
    const rec = { hole: this.holeNo, par, strokes, putts: b.putts, gir, penalties: b.penalties, picked: b.picked, fir: par > 3 ? !!b.fir : null };
    p.card[this.idx] = rec;
    p.total += strokes;
    p.toPar += strokes - par;
    p.stats.putts += b.putts;
    if (gir) p.stats.gir++;
    if (strokes - par === -1) p.stats.birdies++;
    if (strokes - par <= -2) p.stats.eagles++;
    p.stats.penalties += b.penalties;
    if (b.inSand) { p.stats.sand++; if (strokes <= par) p.stats.saves++; }
  }

  // match play: holes up for players[0] against players[1]
  matchStatus() {
    if (this.players.length < 2) return null;
    const [a, c] = this.players;
    let up = 0, played = 0;
    for (let k = 0; k < this.holes.length; k++) {
      const x = a.card[k], y = c.card[k];
      if (!x || !y) break;
      played++;
      if (x.strokes < y.strokes) up++; else if (y.strokes < x.strokes) up--;
    }
    const left = this.holes.length - played;
    return { up, played, left, decided: Math.abs(up) > left };
  }

  // the scorecard line for a player
  scoreText(p) { const t = p.toPar; return t === 0 ? 'E' : t > 0 ? `+${t}` : `${t}`; }
}

export function scoreName(diff, strokes) {
  if (strokes === 1) return 'Hole in one!';
  if (diff <= -3) return 'Albatross!';
  if (diff === -2) return 'Eagle!';
  if (diff === -1) return 'Birdie';
  if (diff === 0) return 'Par';
  if (diff === 1) return 'Bogey';
  if (diff === 2) return 'Double bogey';
  if (diff === 3) return 'Triple bogey';
  return `+${diff}`;
}
export const toParText = (t) => (t === 0 ? 'E' : t > 0 ? `+${t}` : `${t}`);
export { clamp };
