// The computer players. Every step each one not controlled by a person gets a spot to run to (an attacking shape round
// the ball, a defensive line at the offside line, a chase after a kick), and the ball carrier decides when to run, pass,
// kick or step. Set-piece calls (lineout targets, penalty options, restart kicks) are here too.
import { P, clamp, lerp, dist, angTo, wrapA } from './core.js';
import { ACT, KICK } from './player.js';
import { landing, DRAG } from './ball.js';

const HL = P.HALF_L, HW = P.HALF_W;
const edgeZ = (z, m = 1.5) => clamp(z, -HW + m, HW - m);
const sgn = (v) => (v < 0 ? -1 : 1);

// ---------------- goal-kicking sums ----------------
// how far a place kick carries (while still above the bar) for each meter power; the kick is 13 + 21 * power m/s at 0.56 rad
const GR = [];
for (let i = 0; i <= 110; i++) {
  const v0 = 13 + (i / 100) * 21, el = 0.56, dt = 1 / 120;
  let x = 0, y = 0.2, vx = Math.cos(el) * v0, vy = Math.sin(el) * v0, best = 0;
  for (let k = 0; k < 1200; k++) {
    const sp = Math.hypot(vx, vy), kk = DRAG * sp;
    vx -= vx * kk * dt; vy -= vy * kk * dt; vy -= P.G * dt;
    x += vx * dt; y += vy * dt;
    if (y >= P.BAR_H + 0.4) best = x;
    if (vy < 0 && y < P.BAR_H + 0.4) break;
  }
  GR.push(best);
}
export const goalRange = (p) => GR[clamp(Math.round(p * 100), 0, 110)];
export function goalPower(d) { for (let i = 0; i <= 110; i++) if (GR[i] >= d + 2) return Math.min(1.05, i / 100 + 0.04); return 1.05; }
// how far back from the try line the kicker takes a conversion
export function convBack(m, gz) { return clamp(8 + Math.abs(gz) * 0.3 + m.r() * 3, 8, 22); }

// ---------------- set-piece calls ----------------
export function restartAim(m, rs) {
  const T = m.teams[rs.side], r = m.r, cs = rs.chaseSide || 1;
  if (rs.kind === 'kickoff') {
    if (r() < 0.8) return { x: T.x(rs.a0 + 15 + r() * 4), z: edgeZ(rs.z + cs * (13 + r() * 8), 5), elev: 1.08, power: 0.4 };
    return { x: T.x(rs.a0 + 40 + r() * 8), z: edgeZ(cs * (10 + r() * 12), 5), elev: 0.72, power: 0.85 };
  }
  if (rs.kind === 'drop22' && r() < 0.18) return { x: T.x(rs.a0 + 15), z: edgeZ(rs.z + cs * 12, 5), elev: 1.05, power: 0.4 };
  return { x: T.x(rs.a0 + (rs.kind === 'drop22' ? 40 : 32) + r() * 10), z: edgeZ(cs * (12 + r() * 12), 5), elev: 0.7, power: 0.85 };
}
export function lineoutCall(m, T) {
  const r = m.r();
  return r < 0.36 ? 0 : r < 0.82 ? 1 : 2;
}
export function lineoutGuess(m, O, target) {
  if (m.r() < 0.28 + 0.2 * O.diff.line) return target;
  return Math.floor(m.r() * 3);
}
export function wantMaul(m, W, lo) {
  const a = W.a(lo.x);
  if (a > HL - 18) return m.r() < 0.72 - W.style * 0.25;
  if (a > 0) return m.r() < 0.15;
  return m.r() < 0.05;
}
export function penaltyChoice(m, pn) {
  const T = m.teams[pn.side], opts = m.penaltyOptions(pn);
  const a = T.a(pn.x), d = Math.hypot(T.x(HL) - pn.x, pn.z);
  const lead = m.score[pn.side] - m.score[1 - pn.side];
  const kk = T.kicker.r('kck');
  const range = 30 + kk * 22;
  const ang = Math.abs(Math.atan2(pn.z, Math.max(1, HL - a)));
  const kickable = opts.includes('goal') && d < range && (ang < 0.95 || d < 22);
  const r = m.r();
  if (m.hooter) {
    if (lead > 0) return 'tap';                       // tap it and kick it dead
    if (lead >= -3 && kickable) return 'goal';
    return a > HL - 15 && r < 0.4 ? 'scrum' : 'touch';
  }
  const late = m.half === 2 && m.clock > 70 * 60;
  if (kickable) {
    // near the line a side chasing the game goes for the corner
    if (a > HL - 14 && (late ? lead < -3 : r < 0.3)) return r < 0.12 ? 'scrum' : 'touch';
    return 'goal';
  }
  if (a > HL - 8 && r < 0.18) return 'scrum';
  if (r < 0.04 + T.style * 0.06) return 'tap';
  return 'touch';
}
// where to land a kick for touch. side: -1 left, +1 right, 0 let the kicker pick
export function touchFinder(m, k, side = 0, pen = false) {
  const T = k.team, a = T.a(k.pos.x), kk = k.r('kck');
  let zs;
  if (side) zs = side < 0 ? -T.dir : T.dir;
  else zs = Math.abs(k.pos.z) > 3 ? sgn(k.pos.z) : (m.r() < 0.5 ? 1 : -1);
  const len = (pen ? 26 : 22) + kk * 20;
  const full = pen || a <= -(HL - 22);
  const ta = Math.min(a + len, HL - 6);
  return { x: T.x(ta), z: full ? zs * (HW + 2.5) : zs * (HW - 3.5) };
}

// ---------------- the step ----------------
export function update(m, dt) {
  const s = m.state;
  for (const p of m.players) { p.shuffle = false; if (p.human < 0) p.sprint = false; }
  if (s === 'play') openPlay(m, dt);
  else if (s === 'ruck') ruckPlay(m, dt);
  else if (s === 'maul') maulPlay(m, dt);
  else if (s === 'stopped') walkToRestart(m);
  else standStill(m, s);
}
const cpu = (p) => p.human < 0 && !p.off && !p.bound;
const ready = (p) => cpu(p) && p.down <= 0 && p.lock <= 0 && !(p.act && p.act.busy);
function go(p, x, z, sp = 0.75, face = null) {
  p.target = { x, z: edgeZ(z, 0.8) };
  p.tsp = sp;
  if (face != null) p.face = face;
}
function stay(p, face = null) { p.target = { x: p.pos.x, z: p.pos.z }; p.tsp = 0.3; if (face != null) p.face = face; }

// everyone stands (set pieces run their players; the rest watch the ball)
function standStill(m, s) {
  const b = m.ball;
  for (const p of m.players) {
    if (!cpu(p)) continue;
    p.target = null; p.wantSp = 0;
    if (s === 'try' || s === 'halftime' || s === 'fulltime' || s === 'over') { p.target = null; continue; }
    p.face = angTo(p.pos, b.pos);
  }
  // in a scrum or lineout the backs creep about a little (never offside: they hold their lines)
}
// between the whistle and the restart: a jog toward where the restart will be
function walkToRestart(m) {
  const pk = m.pending;
  for (const p of m.players) {
    if (!cpu(p)) continue;
    if (!pk || pk.k === 'kickoff' || pk.k === 'conv' || pk.x == null || m.stateT < 0.4) { p.target = null; p.wantSp = 0; p.face = angTo(p.pos, m.ball.pos); continue; }
    const T = p.team, mx = pk.x, mz = pk.k === 'lineout' ? pk.z * (HW - 8) : pk.z || 0;
    const own = T.side === pk.side;
    let tx, tz;
    if (p.fwd) { tx = mx - T.dir * (own ? 2 : -2); tz = mz + (p.num - 4.5) * 0.8; }
    else { tx = mx - T.dir * (6 + (p.num % 4) * 2); tz = mz + (p.num - 12) * 5; }
    const d = Math.hypot(tx - p.pos.x, tz - p.pos.z);
    if (d < 3) { p.target = null; p.wantSp = 0; p.face = angTo(p.pos, { x: mx, z: mz }); continue; }
    go(p, p.pos.x + (tx - p.pos.x) * 0.6, p.pos.z + (tz - p.pos.z) * 0.6, 0.38);
  }
}

// ---------------- open play ----------------
function openPlay(m, dt) {
  const b = m.ball, c = m.carrier();
  if (c) {
    const T = c.team;
    if (c.human < 0 && !c.bound) carrierAI(m, c, dt);
    if (c.act && c.act.k === ACT.tackled) { toBreakdown(m, T, c, dt); return; }
    attackShape(m, T, c, dt);
    defend(m, T.opp, c, dt);
    return;
  }
  if (b.state === 'air') {
    const f = b.from || {};
    if (f.k === 'pass' && f.p) {
      const T = f.p.team, q = f.target;
      if (q && cpu(q) && q.ai.catchAt && q.down <= 0) {
        const ca = q.ai.catchAt;
        go(q, ca.x, ca.z, 1);
        q.face = angTo(q.pos, b.pos);
      }
      attackShape(m, T, q || f.p, dt, q);
      defend(m, T.opp, q || f.p, dt);
      return;
    }
    kickChase(m, dt);
    return;
  }
  loose(m, dt);
}

// The ball carrier: a running line every step, a decision a few times a second
function carrierAI(m, c, dt) {
  const T = c.team, O = T.opp, ai = c.ai;
  if (c.act && [ACT.tackled, ACT.trydive, ACT.kick, ACT.pass].includes(c.act.k)) { c.target = null; c.wantSp = 0; return; }
  if (c.lock > 0 || c.down > 0) return;
  const a = T.a(c.pos.x);
  runLine(m, c);
  ai.t -= dt;
  if (ai.t > 0) return;
  ai.t = 0.08 + T.diff.react * 0.6 + m.r() * 0.08;
  const held = m.time - (ai.carryFrom ? ai.carryFrom.t : m.time);
  const near = nearestFront(m, c);
  const dNear = near ? dist(near.pos, c.pos) : 99;
  const lead = m.score[T.side] - m.score[O.side];
  // the clock has gone and they are ahead: kick it dead
  if (m.hooter && lead > 0) { m.kickBy(c, KICK.touch, 1, { x: T.x(clamp(a + 15, -HL + 5, HL - 5)), z: sgn(c.pos.z || 1) * (HW + 6) }); return; }
  // in their own in-goal or right on the line under pressure: clear it
  if (a < -HL + 3 && dNear < 8 && held > 0.3) { m.kickBy(c, KICK.touch, 1, touchFinder(m, c)); return; }
  // the scrum-half at the base: pass, box kick or snipe
  if (ai.fromBase) {
    if (held < 0.08 + m.r() * 0.1) return;
    ai.fromBase = false;
    const plan = basePlan(m, c, a);
    if (plan === 'box') { m.kickBy(c, KICK.box, 0.75, boxAim(m, c)); return; }
    if (plan === 'snipe') { ai.snipe = m.time; return; }
    const tgt = plan === 'pod' ? podTarget(m, c) : T.fh;
    if (tgt && tgt !== c && tgt.down <= 0 && !tgt.bound) { m.passBy(c, sideOf(c, tgt), { target: tgt }); return; }
    const any = m.pickReceiver(c, c.pos.z > 0 === T.dir > 0 ? -1 : 1, false) || m.pickReceiver(c, 1, false) || m.pickReceiver(c, -1, false);
    if (any) m.passBy(c, sideOf(c, any), { target: any });
    return;
  }
  if (held < 0.32) return;
  // kicks: a plan made once per carry
  if (!ai.kickChecked) {
    ai.kickChecked = true;
    const k = kickPlan(m, c, a, dNear, lead);
    if (k) { m.kickBy(c, k.kind, k.power, k.aim); return; }
  }
  // the try line: keep going (the match grounds it)
  if (a > HL - 4) { if (near && dNear < 2.4) maybeEvade(m, c, near); return; }
  // a person calling for it
  const caller = callerFor(m, T, c);
  if (caller && m.passBy(c, sideOf(c, caller), { target: caller })) return;
  // pass before contact when a team-mate has more room (backs far more than forwards)
  if (dNear < 6.5 && near) {
    const opt = bestOption(m, c);
    if (opt) {
      const keen = (c.fwd ? 0.35 : 0.75) + T.style * 0.2 + (opt.overlap ? 0.3 : 0);
      const room = opt.room - Math.max(0.5, dNear);
      if (room > 1.5 && m.r() < keen) { m.passBy(c, sideOf(c, opt.q), { target: opt.q, skip: false }); return; }
    }
    if (dNear < 2.8) maybeEvade(m, c, near);
  }
}
function sideOf(c, q) {
  const leftZ = -c.team.dir;
  return (q.pos.z - c.pos.z) * leftZ > 0 ? -1 : 1;
}
function basePlan(m, c, a) {
  const T = c.team, r = m.r();
  const k = T.kicking;
  if (a < -12 && m.phase >= 1 && r < 0.18 + k * 0.35) return 'box';
  if (r < 0.05) return 'snipe';
  // forwards' pods take it up a few times (more for a forward-based side and close to the line)
  const podP = 0.32 + (1 - T.style) * 0.25 + (a > HL - 12 ? 0.25 : 0);
  return m.r() < podP ? 'pod' : 'fh';
}
function podTarget(m, c) {
  const T = c.team;
  let best = null, bs = 1e9;
  for (const q of T.active()) {
    if (!q.fwd || q === c || q.bound || q.down > 0 || (q.act && q.act.busy)) continue;
    const back = T.a(c.pos.x) - T.a(q.pos.x);
    if (back < 0.5) continue;
    const s = Math.abs(dist(q.pos, c.pos) - 5);
    if (s < bs) { bs = s; best = q; }
  }
  return best;
}
function boxAim(m, c) {
  const T = c.team, a = T.a(c.pos.x);
  const zs = Math.abs(c.pos.z) > 4 ? sgn(c.pos.z) : (m.r() < 0.5 ? 1 : -1);
  return { x: T.x(Math.min(a + 20 + m.r() * 6, HL - 8)), z: edgeZ(c.pos.z + zs * 5 * m.r(), 4) };
}
// does this carrier kick, and how?
function kickPlan(m, c, a, dNear, lead) {
  const T = c.team, kk = c.r('kck'), r = m.r(), k = T.kicking;
  const kicker = c.num === 10 || c.num === 15 || c.num === 9 || (c.num === 12 && kk > 0.65) || (!c.fwd && a < -HL + 15);
  if (!kicker) return null;
  const late = m.half === 2 && m.clock > 70 * 60;
  // a drop goal: in range, not too wide, a fly-half with a moment's room
  const dG = Math.hypot(HL - a, c.pos.z);
  if (c.num === 10 && dG < 36 && Math.abs(c.pos.z) < 22 && dNear > 3.5) {
    const want = late && lead <= 0 && lead >= -3 ? 0.55 : m.hooter && lead >= -3 && lead <= 0 ? 0.9 : 0.012;
    if (r < want) return { kind: KICK.drop, power: 1, aim: null };
  }
  // in their own 22: find touch (usually)
  if (a < -(HL - 22)) {
    if (r < 0.55 + k * 0.3) return { kind: KICK.touch, power: 1, aim: touchFinder(m, c) };
    return null;
  }
  // their own half: a long kick, an up-and-under, or a 50:22 try
  if (a < 0) {
    const p = (c.num === 10 || c.num === 15 ? 0.22 : 0.08) + k * 0.25 - T.style * 0.1;
    if (r > p) return null;
    const rr = m.r();
    if (rr < 0.18 && kk > 0.62 && a > -HL + 15) {
      const zs = Math.abs(c.pos.z) > 3 ? sgn(c.pos.z) : 1;
      return { kind: KICK.punt, power: 1, aim: { x: T.x(HL - 12 - m.r() * 6), z: zs * (HW - 4) } };
    }
    if (rr < 0.5) return { kind: KICK.bomb, power: 0.7, aim: { x: T.x(a + 22 + m.r() * 6), z: edgeZ(c.pos.z + (m.r() - 0.5) * 12, 6) } };
    const deep = deepestDefender(m, c);
    const tz = deep ? (Math.abs(deep.pos.z) > 10 ? -sgn(deep.pos.z) * 18 : sgn(c.pos.z || 1) * 22) : c.pos.z;
    return { kind: KICK.punt, power: 1, aim: { x: T.x(Math.min(a + 38 + kk * 12, HL - 4)), z: edgeZ(tz, 4) } };
  }
  // their half: now and then a grubber or chip in behind, a cross-field kick to a wing in space
  if (a > 8 && a < HL - 6 && dNear < 7) {
    if (r < 0.03 + k * 0.03) return { kind: KICK.grubber, power: 0.55, aim: { x: T.x(Math.min(HL + 4, a + 14)), z: c.pos.z + (m.r() - 0.5) * 6 } };
    if (r < 0.045 + k * 0.03 && c.num === 10) {
      const wing = T.active().find((q) => (q.num === 11 || q.num === 14) && Math.abs(q.pos.z - c.pos.z) > 18 && !q.bound);
      if (wing) return { kind: KICK.cross, power: 0.8, aim: { x: T.x(Math.min(HL + 2, T.a(wing.pos.x) + 10)), z: edgeZ(wing.pos.z, 3) } };
    }
    if (r < 0.06 && dNear < 4) return { kind: KICK.chip, power: 0.5, aim: { x: T.x(a + 10), z: c.pos.z } };
  }
  return null;
}
function deepestDefender(m, c) {
  const O = c.team.opp;
  let best = null, ba = 1e9;
  for (const q of O.active()) { const qa = O.a(q.pos.x); if (qa < ba) { ba = qa; best = q; } }
  return best;
}
// the nearest opponent in front of (or level with) the carrier
function nearestFront(m, c) {
  const T = c.team, a = T.a(c.pos.x);
  let best = null, bd = 1e9;
  for (const q of T.opp.active()) {
    if (q.down > 0 || q.bound) continue;
    const qa = T.a(q.pos.x);
    if (qa < a - 1.5) continue;
    const d = dist(q.pos, c.pos);
    if (d < bd) { bd = d; best = q; }
  }
  return best;
}
// how much room a player has: the distance to the nearest opponent who can reach them
function roomOf(m, q) {
  let r = 99;
  for (const o of q.team.opp.active()) { if (o.down > 0 || o.bound) continue; r = Math.min(r, dist(o.pos, q.pos)); }
  return r;
}
// the best pass: room for the receiver, an overlap outside them
function bestOption(m, c) {
  const T = c.team;
  let best = null;
  for (const dir of [-1, 1]) {
    for (const skip of [false, true]) {
      const q = m.pickReceiver(c, dir, skip);
      if (!q || dist(q.pos, c.pos) > (skip ? 20 : 15)) continue;
      const room = roomOf(m, q) - (skip ? 1.5 : 0);
      // an overlap: more attackers than defenders out wide that side
      const zs = sgn(q.pos.z - c.pos.z);
      let att = 0, def = 0;
      for (const p of T.active()) if (!p.bound && p.down <= 0 && (p.pos.z - c.pos.z) * zs > 1) att++;
      for (const p of T.opp.active()) if (!p.bound && p.down <= 0 && (p.pos.z - c.pos.z) * zs > 1 && T.a(p.pos.x) > T.a(c.pos.x) - 6) def++;
      const s = room + (att > def ? 2 : 0);
      if (!best || s > best.s) best = { q, room, s, overlap: att > def };
    }
  }
  return best;
}
// a person on the carrier's side calling for the pass
function callerFor(m, T, c) {
  for (const k in m.hum) {
    const h = m.hum[k];
    if (h.side !== T.side || !h.player || h.player === c || !h.call || m.time - h.call > 0.6) continue;
    const q = h.player;
    if (q.bound || q.down > 0 || dist(q.pos, c.pos) > 22) continue;
    if (T.a(q.pos.x) > T.a(c.pos.x) + 0.5) continue;
    h.call = 0;
    return q;
  }
  return null;
}
function maybeEvade(m, c, d) {
  if (c.step || c.fendT > 0 || c.ai.evadeT > m.time) return;
  c.ai.evadeT = m.time + 1.1;
  const agi = c.r('agi'), str = c.r('str');
  if (m.r() < agi * 0.55 && agi >= str - 0.05) m.stepBy(c, -sideOf(c, d) || 1);
  else if (m.r() < str * 0.6) m.fendBy(c);
}
// pick a running line: forward, away from the defenders, away from touch
function runLine(m, c) {
  const T = c.team, a = T.a(c.pos.x), fwd = T.dir > 0 ? Math.PI / 2 : -Math.PI / 2;
  // sniping off the base, or a forward taking it up: straighter and harder
  const straight = c.fwd || (c.ai.snipe && m.time - c.ai.snipe < 1.5);
  let best = 0, bs = -1e9;
  const cand = straight ? [-0.35, -0.15, 0, 0.15, 0.35] : [-0.9, -0.6, -0.35, -0.15, 0, 0.15, 0.35, 0.6, 0.9];
  const defs = T.opp.active().filter((q) => q.down <= 0 && !q.bound && !q.offside);
  for (const off of cand) {
    const h = fwd + off;
    const ux = Math.sin(h), uz = Math.cos(h);
    let s = Math.cos(off) * 3 - Math.abs(off) * 0.4;
    // where a defender can reach along this line in the next second or two
    for (const q of defs) {
      for (const t of [0.5, 1.0, 1.6]) {
        const px = c.pos.x + ux * c.top * t, pz = c.pos.z + uz * c.top * t;
        const d = Math.hypot(q.pos.x - px, q.pos.z - pz) - q.top * t * 0.9;
        if (d < 2) s -= (2 - d) * (t === 0.5 ? 1.6 : 1);
      }
    }
    // touch: a carrier never runs into touch
    const pz = c.pos.z + uz * 8, pz1 = c.pos.z + c.vel.z * 0.5 + uz * 3;
    if (Math.abs(pz) > HW - 4) s -= (Math.abs(pz) - (HW - 4)) * 4;
    if (Math.abs(pz1) > HW - 1.2) s -= 40;
    if (Math.abs(c.pos.z) > HW - 8 && uz * sgn(c.pos.z) > 0) s -= uz * sgn(c.pos.z) * 12;
    if (s > bs) { bs = s; best = off; }
  }
  // close to the line: dive for it straight
  if (a > HL - 6) best *= 0.3;
  const h = fwd + best;
  c.target = { x: c.pos.x + Math.sin(h) * 8, z: c.pos.z + Math.cos(h) * 8 };
  const gap = bs > 1.5;
  c.tsp = gap || a > HL - 15 ? 1 : 0.88;
  c.sprint = c.tsp >= 1;
}

// ---------------- the attacking shape ----------------
// each role's slot round the ball at a breakdown: depth behind it and width toward the open side (negative: the blind side)
function slotOf(T, num, rz, open, ra) {
  const blindW = HW - Math.abs(rz);
  switch (num) {
    case 9: return [2.5, 2.5];
    case 10: return [6.5, 8];
    case 12: return [8.5, 14];
    case 13: return [10.5, 20];
    case 15: return ra < -10 ? [22, 3] : [12, 11];
    case 11: case 14: {
      const isOpen = (num === 14) === (T.dir * open > 0);
      if (isOpen) return [12, (HW - 5) - rz * open];
      if (blindW > 12) return [9, -(blindW - 4)];
      return [ra < -10 ? 20 : 14, -2];
    }
    case 6: return [3, -Math.min(6, blindW - 2)];
    case 8: return [4, blindW > 14 ? -9 : 17];
    case 1: case 2: case 3: return [3, 5 + (num - 1) * 1.6];
    default: return [4, 11 + (num - 4) * 1.8];     // 4, 5, 7
  }
}
// The shape keeps its structure as the ball goes along the line: each player's place is their slot relative to the
// carrier's slot, never in front of the ball, staggered a little deeper further out.
function attackShape(m, T, ref, dt, skipQ = null) {
  const rx = ref.pos ? ref.pos.x : ref.x, rz = ref.pos ? ref.pos.z : ref.z;
  const ra = T.a(rx);
  const az = T.anchorZ ?? rz;
  const open = T.open || (rz <= 0 ? 1 : -1);
  const [Dc, Lc] = ref.num ? slotOf(T, ref.num, az, open, ra) : [0, 0];
  const k = m.kick && m.kick.side === T.side ? m.kick : null;
  const kickLine = k ? kickerLine(m, T) : null;
  const near = (p) => dist(p.pos, ref.pos || ref) < 7;
  for (const p of T.active()) {
    if (!ready(p) || p === ref || p === skipQ || p === m.ball.holder) continue;
    const [Dp, Lp] = slotOf(T, p.num, az, open, ra);
    let L = Lp - Lc, D = Math.max(1.6 + Math.abs(L) * 0.07, Dp - Dc), sp = 0.72;
    // a forward near the ball comes in close to support the carrier
    if (p.fwd && near(p) && p.num !== 6 && m.state === 'play') { D = 2.2; L = (p.num % 2 ? 1.8 : -1.8); sp = 0.9; }
    let ta = Math.max(ra - D, -HL + 1.5);
    let tz = edgeZ(rz + open * L, 2);
    // close to their own line there is no room behind: spread wider instead
    if (ra - D < -HL + 1.5) tz = edgeZ(rz + open * L * 1.3, 2);
    let tx = T.x(ta);
    // behind the kicker's offside line until put onside
    if (p.offside && kickLine != null) { tx = T.x(Math.min(T.a(p.pos.x), kickLine - 1)); tz = p.pos.z; sp = 0.45; }
    go(p, tx, tz, dist(p.pos, { x: tx, z: tz }) > 9 ? 0.9 : sp);
    p.shuffle = true;
    p.face = T.dir > 0 ? Math.PI / 2 : -Math.PI / 2;
  }
}
function kickerLine(m, T) {
  let line = -1e9;
  for (const q of T.active()) if (!q.offside) line = Math.max(line, T.a(q.pos.x));
  return line;
}

// ---------------- defence ----------------
function defend(m, D, ref, dt, rk = null) {
  const c = m.carrier();
  const rx = ref.pos ? ref.pos.x : ref.x, rz = ref.pos ? ref.pos.z : ref.z;
  const A = D.opp;
  // the line: at a breakdown, the offside line; in open play it comes up at the team's line speed but never past the ball
  const da = D.a(rx);
  const key = m.poss + ':' + (m.kick ? m.kick.t : 0);
  if (rk || D.lineKey !== key || D.lineA == null) {
    if (rk) D.lineA = da - 1.6;
    else {
      // a fresh possession: the line starts where the defenders are
      const xs = D.active().filter((p) => !p.bound).map((p) => D.a(p.pos.x)).sort((x, y) => x - y);
      D.lineA = Math.min(da - 1.2, xs.length ? xs[Math.floor(xs.length / 2)] : da - 5);
    }
    D.lineKey = key;
  }
  if (!rk) {
    const ls = (3.0 + 1.6 * D.diff.line) * dt;
    D.lineA = Math.min(D.lineA + ls, da - 1.2);
  }
  let lineA = Math.max(D.lineA, -HL - 0.5);
  // the attackers to mark, in order across the field
  const atk = A.active().filter((p) => !p.bound && p.down <= 0 && Math.abs(A.a(p.pos.x) - A.a(rx)) < 22).map((p) => p.pos.z);
  atk.push(rz);
  atk.sort((x, y) => x - y);
  // the pool: everyone but the full-back (deep) and the chasers
  const tacklers = [];
  if (c && c.team === A && m.state === 'play' && !(c.act && c.act.k === ACT.tackled)) {
    // they go for the carrier when close, or through the line
    const cand = D.active().filter((p) => ready(p) && !p.offside).sort((p, q) => eta(p, c) - eta(q, c));
    const through = da < lineA + 0.3;
    for (let i = 0; i < Math.min(2, cand.length); i++) {
      const dd = dist(cand[i].pos, c.pos);
      if (dd < (i === 0 ? 6.5 : 3.5) || (through && i === 0) || (through && dd < 9)) tacklers.push(cand[i]);
    }
  }
  const fb = D.byNum(15);
  const deepWing = da > 0 ? null : (rz > 0 === D.dir > 0 ? D.byNum(14) : D.byNum(11));   // the far wing drops back when the other side is in its own half
  const pool = D.active().filter((p) => !tacklers.includes(p) && p !== fb && p !== deepWing && !p.bound && p.human < 0).sort((p, q) => p.pos.z - q.pos.z);
  // spread the pool over the attackers' spread (fill gaps when there are more defenders)
  const n = pool.length;
  const zs = [];
  if (n) {
    const lo = Math.max(-HW + 2, Math.min(rz - 4, atk[0] - 1)), hi = Math.min(HW - 2, Math.max(rz + 4, atk[atk.length - 1] + 1));
    // marks: each attacker, then gaps
    const marks = atk.slice();
    while (marks.length < n) { let gi = 0, gw = -1; const ext = [lo, ...marks, hi]; for (let i = 0; i < ext.length - 1; i++) if (ext[i + 1] - ext[i] > gw) { gw = ext[i + 1] - ext[i]; gi = i; } marks.splice(gi, 0, (ext[gi] + ext[gi + 1]) / 2); marks.sort((x, y) => x - y); }
    while (marks.length > n) { let gi = 0, gw = 1e9; for (let i = 0; i < marks.length - 1; i++) if (marks[i + 1] - marks[i] < gw) { gw = marks[i + 1] - marks[i]; gi = i; } marks.splice(gi, 2, (marks[gi] + marks[gi + 1]) / 2); }
    for (const z of marks) zs.push(z);
  }
  const fwdFace = D.dir > 0 ? Math.PI / 2 : -Math.PI / 2;
  pool.forEach((p, i) => {
    if (!ready(p)) return;
    let z = zs[i] ?? p.pos.z;
    // a shade inside (toward the ball): the drift
    z += clamp(rz - z, -1.2, 1.2) * 0.6;
    const wide = Math.abs(z - rz);
    let a = lineA - Math.min(3, wide * 0.08);
    // breakdown guards stand right by the ruck
    if (rk && wide < 2.5) a = lineA;
    if (p.offside) { stay(p, angTo(p.pos, { x: rx, z: rz })); return; }
    // an offside defender at a breakdown goes back round
    const pa = D.a(p.pos.x);
    if (rk && pa > lineA + 0.4) { go(p, D.x(lineA - 1), p.pos.z + (Math.abs(p.pos.z - rz) < 3 ? sgn(p.pos.z - rz) * 3 : 0), 0.75); return; }
    const tx = D.x(a);
    const sp = Math.abs(D.a(tx) - pa) > 6 || Math.abs(z - p.pos.z) > 6 ? 0.92 : 0.7;
    go(p, tx, z, sp);
    p.shuffle = true;
    p.face = angTo(p.pos, { x: rx, z: rz });
  });
  // the full-back and the deep wing cover the kick
  for (const p of [fb, deepWing]) {
    if (!p || !ready(p)) continue;
    const depth = p === fb ? clamp(18 + (da < 0 ? 0 : -6), 8, 26) : 14;
    const a = Math.max(-HL + 2, Math.min(lineA - 4, da - depth));
    const z = p === fb ? rz * 0.45 : sgn(p.pos.z || (p.num === 14 ? D.dir : -D.dir)) * (HW - 9);
    go(p, D.x(a), z, 0.7);
    p.face = angTo(p.pos, { x: rx, z: rz });
  }
  // the tacklers
  for (const d of tacklers) {
    if (!ready(d) || !c) continue;
    const t = clamp(dist(d.pos, c.pos) / Math.max(4, d.top), 0, 1.2);
    const ix = c.pos.x + c.vel.x * t * 0.85, iz = c.pos.z + c.vel.z * t * 0.85;
    go(d, ix, iz, 1);
    d.sprint = true;
    d.face = angTo(d.pos, c.pos);
    const dd = dist(d.pos, c.pos);
    d.ai.t -= dt;
    if (d.ai.t <= 0 && dd < 2.0) {
      d.ai.t = D.diff.react * 0.7 + m.r() * 0.12;
      m.tackleBy(d);
    } else if (d.ai.t <= 0 && dd < 3.2 && c.speed > d.speed + 0.5 && D.a(c.pos.x) < D.a(d.pos.x)) {
      d.ai.t = D.diff.react + 0.2;
      m.tackleBy(d);          // beaten: a diving tap tackle
    }
  }
}
function eta(p, c) { return dist(p.pos, c.pos) / p.top + (p.fwd ? 0.05 : 0); }

// the tackled carrier: support arrives over the ball, the defence gets back onside
function toBreakdown(m, T, c, dt) {
  const O = T.opp;
  const site = { x: c.pos.x - T.dir * 0.7, z: c.pos.z };
  const sup = T.active().filter((p) => ready(p) && p !== c).sort((p, q) => dist(p.pos, site) - dist(q.pos, site));
  sup.slice(0, 2).forEach((p) => go(p, site.x - T.dir * 0.9, site.z + (p.num % 2 ? 0.5 : -0.5), 1));
  const sh = T.sh;
  if (ready(sh) && !sup.slice(0, 2).includes(sh)) go(sh, site.x - T.dir * 1.8, site.z, 1);
  attackShape(m, T, { x: site.x, z: site.z }, dt);
  for (const p of sup.slice(0, 2)) go(p, site.x - T.dir * 0.9, site.z + (p.num % 2 ? 0.5 : -0.5), 1);
  if (ready(sh)) go(sh, site.x - T.dir * 1.8, site.z, 1);
  // the nearest defender goes for the jackal
  const jk = O.active().filter((p) => ready(p) && !p.offside).sort((p, q) => dist(p.pos, site) - dist(q.pos, site))[0];
  defend(m, O, { x: site.x, z: site.z }, dt, true);
  if (jk && dist(jk.pos, site) < 4.5 && m.r() < 0.5 + jk.r('brk') * 0.3) go(jk, site.x + T.dir * 0.8, site.z, 1);
}

// ---------------- the breakdown ----------------
function ruckPlay(m, dt) {
  const r = m.ruck, T = m.teams[r.side], O = T.opp;
  // who commits: decided once, refreshed if they cannot get there
  if (!r.plan || m.time - r.planT > 1.2) {
    r.planT = m.time;
    const need = clamp(1 + r.def.length + (m.r() < 0.4 ? 1 : 0), 1, 3);
    const candA = T.active().filter((p) => ready(p) && p !== T.sh && p !== r.tackled).sort((p, q) => dist(p.pos, r) - dist(q.pos, r) + (q.fwd - p.fwd) * 2.5);
    const att = candA.slice(0, Math.max(0, need - r.att.length));
    const candD = O.active().filter((p) => ready(p) && O.a(p.pos.x) < O.a(r.x) + 6).sort((p, q) => dist(p.pos, r) - dist(q.pos, r));
    let nd = 0;
    if (candD[0] && dist(candD[0].pos, r) < 3 && r.t < 0.6 && m.r() < 0.4 + candD[0].r('brk') * 0.3) nd = 1;
    else if (r.def.length < 1 && m.r() < 0.25) nd = 1;
    if (r.def.length >= 2) nd = 0;
    r.plan = { att, def: candD.slice(0, nd) };
  }
  // the scrum-half (or whoever stands in) to the base
  const sh = baseMan(m, T, r);
  const baseX = r.x - T.dir * 1.1, baseZ = r.z;
  if (sh && cpu(sh)) {
    go(sh, baseX, baseZ, 1);
    sh.face = T.dir > 0 ? Math.PI / 2 : -Math.PI / 2;
    if (r.out && dist(sh.pos, { x: baseX, z: baseZ }) < 1.2) {
      sh.ai.baseT = (sh.ai.baseT || 0) + dt;
      if (sh.ai.baseT > 0.25 + T.diff.react + m.r() * 0.3) {
        sh.ai.baseT = 0;
        if (m.pickFromRuck(sh)) { sh.ai.fromBase = true; sh.ai.kickChecked = true; return; }
      }
    }
  }
  for (const p of r.plan.att) {
    if (!ready(p)) continue;
    go(p, r.x - T.dir * 1.2, r.z, 1);
    if (dist(p.pos, r) < 1.6) m.joinRuck(p);
  }
  for (const p of r.plan.def) {
    if (!ready(p)) continue;
    go(p, r.x + T.dir * 1.2, r.z, 1);
    if (dist(p.pos, r) < 1.6) m.joinRuck(p);
  }
  if (m.state !== 'ruck') return;
  // everyone else: attack shape round the ruck, the defence at its offside line
  const skip = new Set([...r.plan.att, ...r.plan.def, sh]);
  attackShapeExcept(m, T, { x: r.x, z: r.z }, skip, dt);
  defendExcept(m, O, { x: r.x, z: r.z }, skip, dt);
}
function baseMan(m, T, r) {
  const sh = T.sh;
  if (sh && !sh.bound && sh.down <= 0 && !sh.off && dist(sh.pos, r) < 25) return sh;
  return T.active().filter((p) => !p.bound && p.down <= 0 && p !== r.tackled).sort((p, q) => dist(p.pos, r) - dist(q.pos, r))[0] || null;
}
function attackShapeExcept(m, T, ref, skip, dt) {
  const keep = [];
  for (const p of skip) if (p) { keep.push([p, p.target, p.tsp, p.face]); }
  attackShape(m, T, ref, dt);
  for (const [p, t, s, f] of keep) { p.target = t; p.tsp = s; p.face = f; }
}
function defendExcept(m, D, ref, skip, dt) {
  const keep = [];
  for (const p of skip) if (p) { keep.push([p, p.target, p.tsp, p.face]); }
  defend(m, D, ref, dt, true);
  for (const [p, t, s, f] of keep) { p.target = t; p.tsp = s; p.face = f; }
}

function maulPlay(m, dt) {
  const mu = m.maul, T = m.teams[mu.side], O = T.opp;
  const add = (S, list, want, ahead) => {
    if (list.length >= want) return [];
    const c = S.active().filter((p) => ready(p) && p.fwd && p !== S.sh).sort((p, q) => dist(p.pos, mu) - dist(q.pos, mu)).slice(0, want - list.length);
    for (const p of c) { go(p, mu.x + ahead * S.dir * 1.2, mu.z, 1); if (dist(p.pos, mu) < 1.8) m.joinMaul(p); }
    return c;
  };
  const a1 = add(T, mu.att, 4, -1);
  if (m.state !== 'maul') return;
  const a2 = add(O, mu.def, 4, 1);
  if (m.state !== 'maul') return;
  const sh = T.sh;
  if (sh && cpu(sh) && ready(sh)) go(sh, mu.x - T.dir * 2.2, mu.z + 0.8, 0.9);
  const skip = new Set([...a1, ...a2, sh]);
  attackShapeExcept(m, T, { x: mu.x, z: mu.z }, skip, dt);
  defendExcept(m, O, { x: mu.x, z: mu.z }, skip, dt);
}

// ---------------- kicks in the air ----------------
function kickChase(m, dt) {
  const b = m.ball, k = m.kick;
  if (!m._land || m._landFrom !== b.from || m._landB !== b.bounces) {
    m._land = landing(b.pos, b.vel, b.mode, 1.4);
    m._landFrom = b.from; m._landB = b.bounces;
  }
  const L = m._land;
  const kSide = k ? k.side : (b.lastTouch ? b.lastTouch.team.side : m.poss);
  const K = m.teams[kSide], R = K.opp;
  const tl = Math.max(0.05, L.t - (m.time - (m._landAt0 ?? m.time)));
  // the receiver: whoever gets there first (the back three as a rule)
  const recv = R.active().filter((p) => ready(p)).sort((p, q) => (dist(p.pos, L) / p.top - (p.num >= 11 && p.num !== 12 && p.num !== 13 ? 0.6 : 0)) - (dist(q.pos, L) / q.top - (q.num >= 11 && q.num !== 12 && q.num !== 13 ? 0.6 : 0)));
  const r1 = recv[0], r2 = recv[1];
  if (r1) {
    go(r1, L.x, L.z, 1); r1.sprint = true; r1.face = angTo(r1.pos, b.pos);
    if (dist(r1.pos, L) < 0.8) { r1.target = { x: L.x, z: L.z }; r1.tsp = 0.2; }
    // up for a high ball that is about to drop on them
    if (b.vel.y < 0 && b.pos.y > 2.5 && b.pos.y < 4.2 && dist(r1.pos, b.pos) < 1.4 && m.r() < 0.5) m.jumpBy(r1);
  }
  if (r2) go(r2, L.x - R.dir * 4, L.z + (r2.pos.z > L.z ? 3 : -3), 0.9);
  // the kicking side: the onside players chase; the rest get back behind the kicker
  const line = kickerLine(m, K);
  const chasers = K.active().filter((p) => ready(p) && !p.offside).sort((p, q) => dist(p.pos, L) - dist(q.pos, L));
  chasers.forEach((p, i) => {
    if (i < 3) { const st = i === 0 && L.t < 2.5 ? 0 : 2 + i * 2; go(p, L.x - K.dir * st, L.z + (i - 1) * 4, 1); p.sprint = true; p.face = angTo(p.pos, b.pos); }
    else { go(p, K.x(Math.min(K.a(L.x) - 10, line)), clamp(L.z + (p.num - 8) * 3.5, -HW + 3, HW - 3), 0.8); p.shuffle = true; }
  });
  for (const p of K.active()) {
    if (!ready(p) || !p.offside) continue;
    // offside: back toward the kicker's line, and clear of where it lands (10 m)
    const pa = K.a(p.pos.x);
    go(p, K.x(Math.min(pa - 0.5, line - 1)), p.pos.z, 0.55);
    p.face = angTo(p.pos, b.pos);
  }
  // the receiving side's others drop into a shape for the counter
  for (const p of R.active()) {
    if (!ready(p) || p === r1 || p === r2) continue;
    const back = p.fwd ? 6 : 10;
    const z = clamp(L.z + (p.num - 8) * 3, -HW + 2, HW - 2);
    const ta = R.a(L.x) + back - (p.fwd ? 0 : 6);
    go(p, R.x(Math.min(R.a(p.pos.x) + 2, ta)), z, 0.6);
    p.face = angTo(p.pos, b.pos);
  }
}

// a loose ball: the nearest two each side go for it
function loose(m, dt) {
  const b = m.ball;
  const tgt = { x: b.pos.x + b.vel.x * 0.35, z: b.pos.z + b.vel.z * 0.35 };
  for (const S of m.teams) {
    const c = S.active().filter((p) => ready(p) && !p.offside).sort((p, q) => dist(p.pos, tgt) / p.top - dist(q.pos, tgt) / q.top);
    c.slice(0, 2).forEach((p, i) => { go(p, tgt.x - (i ? S.dir * 2 : 0), tgt.z, 1); p.sprint = true; p.face = angTo(p.pos, b.pos); });
    const rest = new Set(c.slice(0, 2));
    if (S.side === m.poss) attackShapeExcept(m, S, { x: b.pos.x, z: b.pos.z }, rest, dt);
    else defendExcept(m, S, { x: b.pos.x, z: b.pos.z }, rest, dt);
  }
}
