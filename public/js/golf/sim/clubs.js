// The bag, and turning a swing into a launch. Each club's full-swing numbers are tour launch-monitor averages (ball
// speed tuned so the carry matches in the ball physics): a tour-average golfer (power 80) carries the driver 275 yards
// and a 7-iron 172. Partial swings, the lie, the slope of the ground, the shape asked for and timing errors all change
// the launch from there.
import { S } from './course.js';
import { clamp } from './rng.js';
import { simulate, launchVector, greenDecel } from './ball.js';

const MPH = 0.44704, RPM = Math.PI / 30, DEG = Math.PI / 180;

export const CLUBS = [
  { id: 'D', name: 'Driver', speed: 169.2, launch: 10.9, spin: 2686, carry: 275, kind: 'wood', loft: 9.5 },
  { id: '3W', name: '3 Wood', speed: 155.5, launch: 9.2, spin: 3655, carry: 243, kind: 'wood', loft: 15 },
  { id: '5W', name: '5 Wood', speed: 150.2, launch: 9.4, spin: 4350, carry: 230, kind: 'wood', loft: 18 },
  { id: '4H', name: '4 Hybrid', speed: 147.5, launch: 10.2, spin: 4437, carry: 225, kind: 'hybrid', loft: 22 },
  { id: '5i', name: '5 Iron', speed: 132.5, launch: 12.1, spin: 5361, carry: 194, kind: 'iron', loft: 27 },
  { id: '6i', name: '6 Iron', speed: 127.7, launch: 14.1, spin: 6231, carry: 183, kind: 'iron', loft: 30 },
  { id: '7i', name: '7 Iron', speed: 122.3, launch: 16.3, spin: 7097, carry: 172, kind: 'iron', loft: 34 },
  { id: '8i', name: '8 Iron', speed: 115.6, launch: 18.1, spin: 7998, carry: 160, kind: 'iron', loft: 38 },
  { id: '9i', name: '9 Iron', speed: 108.4, launch: 20.4, spin: 8647, carry: 148, kind: 'iron', loft: 42 },
  { id: 'PW', name: 'Pitching Wedge', speed: 101.1, launch: 24.2, spin: 9304, carry: 136, kind: 'wedge', loft: 46 },
  { id: 'GW', name: 'Gap Wedge', speed: 92.5, launch: 26.5, spin: 9800, carry: 122, kind: 'wedge', loft: 50 },
  { id: 'SW', name: 'Sand Wedge', speed: 82.9, launch: 29.5, spin: 10200, carry: 106, kind: 'wedge', loft: 56 },
  { id: 'LW', name: 'Lob Wedge', speed: 72.1, launch: 33, spin: 10400, carry: 88, kind: 'wedge', loft: 60 },
  { id: 'P', name: 'Putter', kind: 'putter', loft: 3 },
];
export const clubById = (id) => CLUBS.find((c) => c.id === id) || CLUBS[6];
export const FULL = CLUBS.filter((c) => c.kind !== 'putter');

// how far a golfer's full swing flies with a club: power 80 is the tour average
export const powerFactor = (pow) => 1 + (pow - 80) * 0.0027;
export const clubCarry = (club, pow = 80) => club.carry * Math.pow(powerFactor(pow), 1.25);

// The lie: what it does to the strike (speed, launch, spin, how much timing errors are magnified)
export function lieEffect(surf, club, rec = 70) {
  const k = clamp(rec / 99, 0, 1);
  const wood = club.kind === 'wood', wedge = club.kind === 'wedge', longClub = wood || club.kind === 'hybrid';
  switch (surf) {
    case S.tee: return { speed: 1, launch: 0, spin: 1, err: 1, name: 'Tee' };
    case S.fairway: case S.fringe: return club.id === 'D' ? { speed: 0.93, launch: -2, spin: 1.1, err: 1.7, name: 'Fairway' } : { speed: 1, launch: 0, spin: 1, err: 1, name: 'Fairway' };
    case S.firstcut: return { speed: club.id === 'D' ? 0.9 : 0.985, launch: 0, spin: 0.85, err: club.id === 'D' ? 1.8 : 1.08, name: 'First cut' };
    case S.rough: return { speed: (wood ? 0.8 : 0.87) + 0.07 * k, launch: wedge ? 1 : 0.5, spin: 0.55 + 0.1 * k, err: 1.35 - 0.15 * k, name: 'Rough' };
    case S.deep: return { speed: (longClub ? 0.5 : 0.64) + 0.14 * k, launch: wedge ? 4 : 2, spin: 0.38 + 0.1 * k, err: 1.8 - 0.3 * k, name: 'Deep rough' };
    case S.sand:
      if (wedge) return { speed: 0.6 + 0.08 * k, launch: 7, spin: 0.62 + 0.15 * k, err: 1.3 - 0.2 * k, name: 'Bunker', explode: true };
      return { speed: (longClub ? 0.62 : 0.8) + 0.1 * k, launch: -0.5, spin: 0.8, err: 1.5 - 0.2 * k, name: 'Bunker' };
    case S.waste: return { speed: 0.93, launch: 0, spin: 0.8, err: 1.2, name: 'Waste area' };
    case S.green: return { speed: 1, launch: 0, spin: 1, err: 1, name: 'Green' };
    default: return { speed: 0.85, launch: 0, spin: 0.7, err: 1.4, name: 'Rough' };
  }
}

// a club's flight on flat ground: used to aim a shaped shot so that a pure strike still finishes on the target line
const shapeCache = new Map();
const FLAT = {
  bounds: { minX: -4000, maxX: 4000, minZ: -4000, maxZ: 4000 }, height: () => 0,
  normal: (x, z, o = {}) => { o.x = 0; o.y = 1; o.z = 0; return o; }, surfFast: () => S.fairway, field: () => ({ surf: S.fairway, oob: false }),
  trees: [], treesNear: () => [], pins: [{ x: 9999, z: 9999 }], isWater: () => false, waterLevel: () => -99,
};
export const SHAPE_TILT = 11 * DEG;               // spin-axis tilt for a full draw or fade
function shapeOffset(club, shape) {
  if (!shape) return 0;
  const key = club.id + ':' + Math.round(shape * 10);
  if (!shapeCache.has(key)) {
    const L = launchVector(0, 0.03, 0, 0, club.speed * MPH, club.launch * DEG, club.spin * RPM, shape * SHAPE_TILT);
    const r = simulate(FLAT, L, { record: false, maxT: 12 });
    // sideways at the landing over the carry: start the ball that far the other way
    const lat = (r.events.find((e) => e.k === 'land') || r.end).x;
    shapeCache.set(key, -Math.atan2(lat, r.carry));
  }
  return shapeCache.get(key);
}

/*
  A full or partial swing. s = {
    club, power (0.1..1.1 of a full swing), err (timing: -1 early/pull-hook .. +1 late/push-slice, 0 pure),
    heading (aim, radians: 0 = -z, + right), shape (-1 draw .. +1 fade), spin (-1 less/topspin .. +1 extra backspin),
    surf (the lie), pos {x, y, z}, normal (the ground's slope at the ball), golfer attributes { pow, acc, ctl, rec },
    rng (random dispersion), noise (scale of the random part, 0 = none)
  }
*/
export function swing(s) {
  const club = s.club, a = s.attr || {};
  const lie = lieEffect(s.surf, club, a.rec ?? 70);
  const rnd = s.rng || Math.random;
  const g = () => (rnd() + rnd() + rnd() + rnd() - 2) * 1.732;        // roughly normal, sd 1
  const noise = s.noise ?? 1;
  const acc = clamp((a.acc ?? 75) / 99, 0, 1), ctl = clamp((a.ctl ?? 75) / 99, 0, 1);
  const p = clamp(s.power, 0.05, 1.12);
  const over = Math.max(0, p - 1);
  const wedge = club.kind === 'wedge';

  // speed: a partial swing slows the club; wedges flight a little higher on soft swings, with less spin
  let speed = club.speed * MPH * powerFactor(a.pow ?? 80) * (p <= 1 ? p : 1 + over * 0.55) * lie.speed;
  let launch = club.launch + lie.launch + (1 - Math.min(p, 1)) * (wedge ? 5 : 2);
  const sc = clamp(s.spin || 0, -1, 1) * (0.7 + 0.3 * ctl);     // spin asked for, as well as this golfer can manage it
  let spin = club.spin * (0.42 + 0.58 * Math.min(p, 1)) * lie.spin * (1 + 0.1 * sc);
  if (sc < 0) launch -= 1.2 * -sc;                               // a punchier, lower flight with less spin

  // the slope at the ball: uphill adds loft, downhill takes it away; above the feet draws, below fades
  let tilt = (s.shape || 0) * SHAPE_TILT;
  let heading = s.heading + shapeOffset(club, clamp(s.shape || 0, -1, 1));
  if (s.normal && s.surf !== S.tee) {
    const dx = Math.sin(s.heading), dz = -Math.cos(s.heading);
    const up = -(s.normal.x * dx + s.normal.z * dz) / Math.max(0.3, s.normal.y);        // rise along the aim
    // ground rising to the right of the line: a right-hander stands on the left, so the ball is above their feet
    const side = -(s.normal.x * -dz + s.normal.z * dx) / Math.max(0.3, s.normal.y);
    launch += Math.atan(up) / DEG * 0.75;
    tilt -= clamp(side, -0.4, 0.4) * 0.6;                        // above the feet draws, below fades
    heading -= clamp(side, -0.4, 0.4) * 0.05;
  }

  // the strike: timing error opens or closes the face, overswinging makes it worse; the golfer's accuracy helps
  const e = clamp(s.err || 0, -2, 2) * lie.err * (1 + over * 6);
  const errScale = 1.2 - 0.5 * acc;
  heading += e * 3.2 * DEG * errScale;
  tilt += e * 15 * DEG * errScale;
  speed *= 1 - Math.min(0.12, Math.abs(e) * 0.04);               // a mishit loses ball speed
  // and the small random scatter of any real swing
  heading += g() * 0.6 * DEG * (1.25 - 0.65 * acc) * noise * lie.err;
  tilt += g() * 2.5 * DEG * (1.25 - 0.65 * acc) * noise * lie.err;
  speed *= 1 + g() * (0.012 + 0.025 * (1 - ctl)) * noise;
  spin *= 1 + g() * 0.05 * (1.2 - 0.6 * ctl) * noise;
  launch += g() * 0.5 * noise;

  const pos = s.pos;
  const L = launchVector(pos.x, pos.y, pos.z, heading, Math.max(0.5, speed), launch * DEG, Math.max(200, spin) * RPM, tilt);
  L.check = sc * (lie.spin < 0.7 ? lie.spin : 1);                // out of the rough there's little spin to play with
  L.meta = { speed: speed / MPH, launch, spin, tilt: tilt / DEG, heading, lie: lie.name };
  return L;
}

// A putt: struck along the aim with the pace to roll `dist` metres on a flat green of the day's speed
export function putt(s) {
  const a = s.attr || {};
  const rnd = s.rng || Math.random;
  const g = () => (rnd() + rnd() + rnd() + rnd() - 2) * 1.732;
  const noise = s.noise ?? 1;
  const put = clamp((a.put ?? 75) / 99, 0, 1);
  const e = clamp(s.err || 0, -1.6, 1.6);
  const dec = greenDecel(s.stimp || 11.5);
  let dist = Math.max(0.05, s.dist);
  // pace: timing error and scatter, more on long putts
  dist *= 1 + e * 0.07 * (1.25 - 0.5 * put) + g() * 0.03 * (1.3 - 0.7 * put) * noise;
  let heading = s.heading + e * 1.2 * DEG * (1.3 - 0.6 * put) + g() * 0.35 * DEG * (1.3 - 0.7 * put) * noise;
  // a computer golfer's misread and stroke, given directly
  if (s.lineErr) heading += s.lineErr * DEG;
  if (s.paceErr) dist *= 1 + s.paceErr;
  // a putt off the fringe or from the first cut rolls through the longer grass first: hit it a touch firmer
  const v = Math.sqrt(2 * dec * dist);
  const pos = s.pos;
  const dx = Math.sin(heading), dz = -Math.cos(heading);
  return { x: pos.x, y: pos.y, z: pos.z, vx: dx * v, vy: 0, vz: dz * v, wx: 0, wy: 0, wz: 0, rolling: true, meta: { dist, heading } };
}

// The club a golfer would take for a carry of `yards` (full swing), and what power would get there with it
export function clubFor(yards, pow = 80, surf = S.fairway, allowDriver = true) {
  let best = null;
  for (const c of FULL) {
    if (c.id === 'D' && (!allowDriver || surf !== S.tee)) continue;
    const carry = clubCarry(c, pow) * lieEffect(surf, c).speed;
    if (carry >= yards * 0.97) best = c;                              // the shortest club that gets there
  }
  return best || FULL[0];
}
