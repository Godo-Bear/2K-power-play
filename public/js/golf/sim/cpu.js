// The caddie and the computer golfers. Both read the shot the same way: work out where to send the ball (the flag,
// the fat of the green, or a lay-up that leaves a full wedge), which club and how hard, allowing for the wind, the lie,
// the shape asked for and the slope of the green; then weigh the risk of a miss with tour "strokes to hole out" figures.
// The caddie hands that plan to the player as the starting aim; a computer golfer plays it with errors that depend on
// its ratings.
import { S, YD } from './course.js';
import { simulate, greenDecel, R } from './ball.js';
import { CLUBS, FULL, clubById, swing, putt, clubCarry, lieEffect } from './clubs.js';
import { clamp, rng, hash32 } from './rng.js';

const FT = 3.2808;
const lerpTable = (tab, v) => {
  if (v <= tab[0][0]) return tab[0][1];
  for (let i = 1; i < tab.length; i++) if (v <= tab[i][0]) { const [a, x] = tab[i - 1], [b, y] = tab[i]; return x + (y - x) * (v - a) / (b - a); }
  return tab[tab.length - 1][1];
};
// tour averages: strokes to hole out from a distance (yards; feet on the green)
const FAIRWAY = [[0, 2.2], [10, 2.18], [20, 2.4], [40, 2.6], [60, 2.7], [80, 2.75], [100, 2.8], [120, 2.85], [140, 2.91], [160, 2.98], [180, 3.08], [200, 3.19], [220, 3.32], [240, 3.45], [260, 3.58], [280, 3.69], [300, 3.78], [350, 3.92], [400, 3.99], [450, 4.17], [500, 4.41], [550, 4.6], [650, 4.9]];
const ROUGH = [[0, 2.4], [20, 2.59], [40, 2.78], [60, 2.91], [80, 2.96], [100, 3.02], [120, 3.08], [140, 3.15], [160, 3.23], [180, 3.31], [200, 3.42], [220, 3.53], [240, 3.64], [260, 3.74], [300, 3.9], [400, 4.11], [500, 4.53], [600, 4.8]];
const SAND = [[0, 2.43], [10, 2.43], [20, 2.53], [30, 2.66], [40, 2.82], [60, 3.15], [100, 3.23], [150, 3.3], [200, 3.55], [250, 3.8], [300, 4.0]];
const GREEN = [[0, 1], [2, 1.01], [3, 1.04], [4, 1.13], [5, 1.23], [6, 1.34], [8, 1.5], [10, 1.61], [15, 1.78], [20, 1.87], [30, 1.98], [40, 2.06], [50, 2.14], [60, 2.21], [90, 2.4], [120, 2.55]];
export function expectStrokes(surf, yards) {
  switch (surf) {
    case S.green: return lerpTable(GREEN, yards * 3);
    case S.fringe: return lerpTable(GREEN, yards * 3) + 0.08;
    case S.fairway: case S.tee: return lerpTable(FAIRWAY, yards);
    case S.firstcut: return lerpTable(FAIRWAY, yards) + 0.07;
    case S.rough: case S.waste: return lerpTable(ROUGH, yards);
    case S.deep: return lerpTable(ROUGH, yards) + 0.35;
    case S.sand: return lerpTable(SAND, yards);
    case S.water: return lerpTable(ROUGH, yards) + 1.1;
    default: return lerpTable(ROUGH, yards) + 0.3;
  }
}

// ---------------- putting ----------------
// Read a putt: the line and pace that would hole it, found by rolling trial putts and correcting the miss
export function readPutt(H, from, pin, stimp = 11.5, past = 0.35) {
  const far = { x: 1e5, z: 1e5 };
  const pos = { x: from.x, y: H.height(from.x, from.z) + R, z: from.z };
  const dx = pin.x - pos.x, dz = pin.z - pos.z, d = Math.hypot(dx, dz);
  let heading = Math.atan2(dx, -dz);
  // start with the straight-line pace, allowing for the rise or fall to the hole
  const rise = H.height(pin.x, pin.z) - H.height(pos.x, pos.z);
  const dec = greenDecel(stimp);
  let dist = Math.max(0.3, d + past + rise * (5 / 7) * 9.81 / dec);
  let best = null;
  for (let it = 0; it < 12; it++) {
    const L = putt({ dist, heading, pos, stimp, noise: 0 });
    const r = simulate(H, L, { pin: far, stimp, record: true, maxT: 30 });
    // closest approach to the hole along the path, and how far past it the ball stopped
    const P = r.pts;
    let cd = 1e9, side = 0;
    for (let i = 4; i < P.length; i += 4) {
      const ax = P[i - 3], az = P[i - 1], bx = P[i + 1], bz = P[i + 3];
      const ex = bx - ax, ez = bz - az, l2 = ex * ex + ez * ez || 1e-9;
      const t = clamp(((pin.x - ax) * ex + (pin.z - az) * ez) / l2, 0, 1);
      const qx = ax + ex * t, qz = az + ez * t, q = Math.hypot(pin.x - qx, pin.z - qz);
      if (q < cd) { cd = q; side = Math.sign(ex * (pin.z - az) - ez * (pin.x - ax)); }
    }
    const end = r.end;
    const toEnd = Math.hypot(end.x - pos.x, end.z - pos.z);
    // how far past (or short of) the hole it finished, measured along the line to the hole
    const along = ((end.x - pin.x) * dx + (end.z - pin.z) * dz) / d;
    const err = Math.abs(cd) + Math.abs(along - past) * 0.5;
    if (!best || err < best.err) best = { dist, heading, err, cd, along };
    if (cd < 0.02 && Math.abs(along - past) < 0.08) break;
    // steer: the miss side swings the aim the other way; pace scales with how far short or long it was
    const dPath = Math.max(0.5, Math.min(toEnd, d));
    heading += side * Math.atan2(cd, dPath) * 0.95;
    dist *= clamp((d + past) / Math.max(0.2, d + along), 0.6, 1.6);
    if (r.water) dist *= 0.8;
  }
  return { dist: best.dist, heading: best.heading, quality: best.err };
}

// ---------------- full shots ----------------
const DEFAULT_ATTR = { pow: 80, acc: 80, ctl: 80, sht: 80, put: 80, rec: 80, men: 80 };

// where a club with this power, aim, shape and spin finishes, without errors (the wind included unless told not to)
function trial(Rd, p, b, input, useWind = true, rnd) {
  const H = Rd.H;
  const club = clubById(input.club);
  const y = b.surf === S.tee ? H.height(b.x, b.z) + R + (club.id === 'D' ? 0.035 : 0.01) : H.height(b.x, b.z) + R;
  const L = swing({ club, power: input.power, err: input.err || 0, heading: input.heading, shape: input.shape || 0, spin: input.spin || 0, surf: b.surf, pos: { x: b.x, y, z: b.z }, normal: H.normal(b.x, b.z, {}), attr: p.attr || DEFAULT_ATTR, noise: rnd ? 1 : 0, rng: rnd });
  return simulate(H, L, { wind: useWind ? Rd.wind : { x: 0, z: 0 }, pin: Rd.pin, flagIn: true, stimp: Rd.stimp, firm: Rd.firm, record: false, rng: rnd || (() => 0.5) });
}

// aim a club at a target: solve the power for the distance (to the landing spot or where it stops) and the line
export function aimClub(Rd, p, b, club, target, o = {}) {
  const dx = target.x - b.x, dz = target.z - b.z, d = Math.hypot(dx, dz);
  let heading = Math.atan2(dx, -dz);
  const useCarry = !!o.carry;                      // aim the landing spot (pitching onto a green) or the finish
  const input = { club: club.id, power: 1, heading, shape: o.shape || 0, spin: o.spin || 0 };
  let lo = 0.12, hi = club.id === 'D' || club.kind === 'wood' ? 1 : 1.02, r = null;
  // full power first: if even that falls short, it's a full swing
  r = trial(Rd, p, b, { ...input, power: hi }, o.wind !== false);
  const reach = (res) => useCarry ? res.carry : Math.hypot(res.end.x - b.x, res.end.z - b.z);
  if (reach(r) < d) { input.power = hi; }
  else {
    for (let i = 0; i < 9; i++) {
      const m = (lo + hi) / 2;
      r = trial(Rd, p, b, { ...input, power: m }, o.wind !== false);
      if (reach(r) < d) lo = m; else hi = m;
    }
    input.power = (lo + hi) / 2;
  }
  // correct the line for the wind and the curve
  for (let i = 0; i < 2; i++) {
    r = trial(Rd, p, b, input, o.wind !== false);
    const ex = useCarry ? (r.events.find((e) => e.k === 'land') || r.end) : r.end;
    const ax = ex.x - b.x, az = ex.z - b.z;
    const got = Math.atan2(ax, -az);
    let dh = Math.atan2(dx, -dz) - got;
    while (dh > Math.PI) dh -= Math.PI * 2;
    while (dh < -Math.PI) dh += Math.PI * 2;
    input.heading += dh;
  }
  r = trial(Rd, p, b, input, o.wind !== false);
  return { input, res: r };
}

// the expected score after a shot that finishes at (x, z), with penalties for water and out of bounds
function judge(Rd, res, b) {
  const pin = Rd.pin;
  if (res.holed) return 0;
  if (res.oob) return 2 + expectStrokes(b.surf, Math.hypot(b.x - pin.x, b.z - pin.z) * YD);
  if (res.water) return 1.15 + expectStrokes(S.rough, Math.hypot(res.water.ix - pin.x, res.water.iz - pin.z) * YD);
  let e = expectStrokes(res.surf, Math.hypot(res.end.x - pin.x, res.end.z - pin.z) * YD);
  // stymied behind a tree?
  const H = Rd.H;
  if (H.trees.length && res.surf !== S.green) {
    const ex = res.end.x, ez = res.end.z, tx = pin.x - ex, tz = pin.z - ez, tl = Math.hypot(tx, tz);
    for (let s = 4; s < Math.min(40, tl); s += 4) {
      const qx = ex + tx / tl * s, qz = ez + tz / tl * s;
      for (const i of H.treesNear(qx, qz)) { const t = H.trees[i]; if (t.type !== 'gorse' && Math.hypot(qx - t.x, qz - t.z) < t.r * 0.8) { e += 0.25; s = 99; break; } }
    }
  }
  return e;
}

// The plan for a full shot: candidates (flag, green centre, lay-ups), each aimed with a club; pick the best on average
export function planShot(Rd, p, o = {}) {
  const H = Rd.H, b = p.ball, pin = Rd.pin, attr = p.attr || DEFAULT_ATTR;
  const toPin = Math.hypot(pin.x - b.x, pin.z - b.z);
  const yards = toPin * YD;
  const lie = b.surf;
  const caution = o.caution ?? clamp(1.05 - (attr.acc ?? 80) / 110, 0.1, 0.7);
  const greenC = H.green;
  const cands = [];
  // where on the green: the flag, shaded toward the middle by caution
  const aimGreen = { x: pin.x + (greenC.x - pin.x) * caution * 0.6, z: pin.z + (greenC.z - pin.z) * caution * 0.6 };
  const maxCarry = Math.max(...FULL.filter((c) => c.id !== 'D' || lie === S.tee).map((c) => clubCarry(c, attr.pow) * lieEffect(lie, c, attr.rec).speed)) / YD;
  const pos = H.project(b.x, b.z);
  const near = toPin < 55;
  // pitching and chipping: aim to land it short and let it release
  if (near) {
    for (const cid of ['LW', 'SW', 'GW', 'PW', '9i']) {
      const c = clubById(cid);
      // land about a third of the way on a chip, more on a pitch
      const roll = cid === 'LW' ? 0.12 : cid === 'SW' ? 0.18 : cid === 'GW' ? 0.28 : cid === 'PW' ? 0.38 : 0.5;
      const landD = toPin * (1 - roll * clamp(1.4 - toPin / 40, 0.4, 1.2));
      const land = { x: b.x + (pin.x - b.x) * landD / toPin, z: b.z + (pin.z - b.z) * landD / toPin };
      cands.push({ club: c, target: land, carry: true, kind: 'chip', spin: cid === '9i' || cid === 'PW' ? -0.3 : 0 });
    }
  }
  if (!near && toPin < maxCarry * 1.04) {
    // in range of the green: the club that gets there, and one either side
    const order = FULL.filter((c) => c.id !== 'D' || lie === S.tee);
    let k = order.findIndex((c, i) => clubCarry(c, attr.pow) * lieEffect(lie, c, attr.rec).speed / YD < toPin * 0.98) - 1;
    if (k < 0) k = order.length - 1;
    for (const kk of [k - 1, k, k + 1]) if (order[kk]) cands.push({ club: order[kk], target: aimGreen, kind: 'green' });
  }
  if (toPin > 150 / YD || !cands.length) {
    // lay-ups and tee shots: points down the middle of the fairway at a range of distances
    const sEnd = H.length - 20;
    for (const c of FULL) {
      if (c.id === 'D' && lie !== S.tee) continue;
      const carry = clubCarry(c, attr.pow) * lieEffect(lie, c, attr.rec).speed / YD;
      const roll = c.kind === 'wood' ? 20 : c.kind === 'hybrid' ? 10 : 5;
      const s = pos.s + carry + roll * (lie === S.tee || lie === S.fairway ? 1 : 0.5);
      if (s > sEnd) continue;
      // don't lay up inside 50 yards of the green when you could be on it
      const left = H.length - s;
      if (left < 45 && toPin < maxCarry) continue;
      cands.push({ club: c, target: H.pointAt(s, 0), kind: 'layup' });
    }
  }
  // keep the list short: the longest few lay-ups, then shorter ones spread out (so a creek or a band of heather in the
  // landing area can be played short of, with a mid-iron)
  const all = cands.filter((c) => c.kind === 'layup');
  const lay = all.filter((c, i) => i < 3 || (i % 2 === 1 && i < 10));
  const list = [...cands.filter((c) => c.kind !== 'layup'), ...lay.slice(0, o.quick ? 3 : 6)];
  let best = null;
  const rr = rng(hash32('plan', Rd.seed, b.x.toFixed(2), b.z.toFixed(2)));
  for (const cd of list) {
    const a = aimClub(Rd, p, b, cd.club, cd.target, { carry: cd.carry, spin: cd.spin || 0, wind: o.wind });
    // the risk: how a typical miss either side would end up
    let score = judge(Rd, a.res, b);
    if (!o.quick) {
      let miss = 0;
      for (const e of [-0.6, 0.6]) {
        const r = trial(Rd, p, b, { ...a.input, err: e * lieEffect(lie, cd.club, attr.rec).err }, o.wind !== false);
        miss += judge(Rd, r, b);
      }
      score = score * 0.5 + miss * 0.25;
    }
    // hitting driver when the fairway is 40 yards wide is fine; forcing a lay-up into a bunker is not
    score += cd.kind === 'layup' && a.res.surf !== S.fairway ? 0.05 : 0;
    if (!best || score < best.score) best = { ...cd, input: a.input, res: a.res, score };
  }
  void rr;
  return best;
}

// From the fringe or a smooth lie just off the green, a putt may be the better play
function puttable(Rd, b) {
  const H = Rd.H, pin = Rd.pin;
  if (b.surf === S.green) return true;
  if (b.surf !== S.fringe && b.surf !== S.firstcut && b.surf !== S.fairway) return false;
  const d = Math.hypot(pin.x - b.x, pin.z - b.z);
  if (d > 22) return false;
  // the path to the hole must stay on short grass
  for (let s = 0.5; s < d; s += 0.5) {
    const x = b.x + (pin.x - b.x) * s / d, z = b.z + (pin.z - b.z) * s / d;
    const sf = H.surfFast(x, z) & 15;
    if (sf !== S.green && sf !== S.fringe && (sf !== S.firstcut || s > 2) && (sf !== S.fairway || s > 3)) return false;
  }
  return true;
}

// The caddie's suggestion (also the computer golfer's plan): { putt, club, power, heading, shape, spin, target }
export function suggest(Rd, p, o = {}) {
  const b = p.ball, pin = Rd.pin, H = Rd.H;
  if (puttable(Rd, b)) {
    const onFringe = b.surf !== S.green;
    const r = readPutt(H, b, pin, Rd.stimp, onFringe ? 0.45 : 0.35);
    // from the fringe the first bit is slower grass: a touch firmer
    return { putt: true, dist: r.dist * (onFringe ? 1.08 : 1), heading: r.heading, target: { x: pin.x, z: pin.z } };
  }
  const plan = planShot(Rd, p, o);
  return { ...plan.input, target: plan.target, kind: plan.kind, expect: plan.score };
}

// How a computer golfer actually strikes it: the plan plus timing errors drawn from its ratings
export function cpuInput(Rd, p, rnd = Math.random, o = {}) {
  const s = suggest(Rd, p, o);
  const a = p.attr || DEFAULT_ATTR;
  const g = () => (rnd() + rnd() + rnd() + rnd() - 2) * 1.732;
  const pressure = o.pressure ? (1 - (a.men ?? 75) / 99) * 0.6 : 0;
  if (s.putt) {
    const put = (a.put ?? 75) / 99;
    // a misread grows with the break; the stroke adds its own line and pace errors
    const b = p.ball, straight = Math.atan2(Rd.pin.x - b.x, -(Rd.pin.z - b.z));
    let brk = s.heading - straight;
    while (brk > Math.PI) brk -= Math.PI * 2;
    while (brk < -Math.PI) brk += Math.PI * 2;
    const lineErr = (g() * (0.55 + 2.2 * (1 - put)) + g() * Math.abs(brk) * 57.3 * 0.22) * (1 + pressure);
    const paceErr = g() * (0.03 + 0.06 * (1 - put)) * (1 + pressure);
    return { ...s, err: 0, noise: 0, lineErr, paceErr };
  }
  const short = s.kind === 'chip';
  const skill = (short ? (a.sht ?? 75) : (a.acc ?? 75)) / 99;
  const power = s.power * (1 + g() * (short ? 0.08 - 0.06 * skill : 0.045 - 0.035 * skill));
  return { ...s, power, err: g() * (1.3 - 1.05 * skill) * (short ? 0.6 : 1) * (1 + pressure) };
}
export { CLUBS };
