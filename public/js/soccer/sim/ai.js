// The computer players: the team's shape, runs into space, pressing and marking, the ball carrier's decisions
// (shoot, pass, through ball, cross, dribble, clear), the goalkeepers, and how both sides line up for restarts.
import { P, clamp, lerp, hyp, dist, angTo, wrapA, smooth, rollSpeedFor, xgAt } from './core.js';
import { simulate } from './ball.js';
import { ACT } from './player.js';
import * as Human from './human.js';

const R = P.BALL_R;

// Which side has the ball (or is about to: a pass on its way to a team-mate); -1 if nobody
export function possession(m) {
  const b = m.ball;
  if (b.owner) return b.owner.team.side;
  if (b.held) return b.held.team.side;
  const lk = m.lastKick;
  if (lk && lk.pass && lk.target && !lk.counted && m.time - lk.t < 3) return lk.p.team.side;
  return -1;
}

// How valuable it is for `t` to have the ball here (the chance it ends in a goal): near their goal and central is best;
// in shooting range it is about what a shot from there is worth
function epv(t, x, z) {
  const u = t.u(x), v = Math.abs(t.v(z));
  const base = 0.005 + 0.045 * smooth(clamp((u - 0.2) / 0.6, 0, 1)) * (1 - 0.5 * Math.pow(v, 1.5));
  const shot = u > 0.6 ? 0.85 * xgAt(t.goalX - x, z) : 0;
  return Math.max(base, shot) + (t.inTheirBox(x, z) ? 0.01 : 0);
}

// ---------- Team shape ----------
function shape(m, t) {
  const b = m.ball.pos;
  const bu = clamp(t.u(b.x), 0, 1), bv = clamp(t.v(b.z), -1, 1);
  const poss = possession(m);
  const want = poss === t.side ? 1 : poss === -1 ? (t.phase ?? 0.5) : 0;
  t.phase = lerp(t.phase ?? 0.5, want, poss === t.side ? 0.25 : 0.35);
  const ph = t.phase;
  const ment = t.mentality * 0.035;
  // the opposition's offside line in our frame (their second-last player)
  const us = t.opp.active().map((o) => t.u(o.pos.x)).sort((a, c) => c - a);
  const offU = Math.max(0.5, us.length > 1 ? us[1] : 1);
  t.offU = offU;
  let lineSum = 0, lineN = 0;
  t.on.forEach((p, i) => {
    if (p.off || p.isGK) return;
    const s = t.slots[p.slot] || ['CM', 0.4, 0];
    const role = s[0], u0 = s[1], v0 = s[2];
    const att = { u: u0 + 0.16 + (bu - 0.42) * 0.55 + ment, v: v0 * 1.12 + bv * 0.1 };
    const def = { u: u0 + (bu - 0.5) * 0.5 - 0.03 + ment * 0.6, v: v0 * 0.76 + bv * 0.32 };
    if (role === 'CB' || role === 'LB' || role === 'RB') def.u = 0.5 * bu + 0.03 + (u0 - 0.2) * 0.5 + ment * 0.4;
    // full-backs get forward when we have the ball high up
    if ((role === 'LB' || role === 'RB') && ph > 0.6) att.u += 0.08 * clamp((bu - 0.5) * 3, 0, 1);
    let u = lerp(def.u, att.u, ph), v = lerp(def.v, att.v, ph);
    const isBack = role === 'CB' || role === 'LB' || role === 'RB';
    if (isBack && ph < 0.5) { u = Math.max(0.045, Math.min(u, bu - 0.03)); lineSum += u; lineN++; }
    // forwards stay onside while we build up
    // (the playmaker sits a few yards off the line, behind the striker, not on top of them)
    if ((role === 'ST' || role === 'LW' || role === 'RW') && ph > 0.4) u = Math.min(u, offU - 0.012);
    if (role === 'CAM' && ph > 0.4) u = Math.min(u, offU - 0.06);
    u = clamp(u, 0.04, 0.95);
    v = clamp(v, -0.93, 0.93);
    t.shape[i] = { u, v, x: t.x(u), z: t.z(v), back: isBack };
  });
  // a flat back line when defending
  if (lineN > 1 && ph < 0.5) {
    const line = lineSum / lineN;
    t.on.forEach((p, i) => { if (!p.off && t.shape[i] && t.shape[i].back) { t.shape[i].u = lerp(t.shape[i].u, line, 0.7); t.shape[i].x = t.x(t.shape[i].u); } });
  }
  // nobody shares a spot: team-mates whose places come out on top of each other spread across the pitch
  const sh = t.shape;
  for (let a = 0; a < sh.length; a++) for (let b = a + 1; b < sh.length; b++) {
    const A = sh[a], B = sh[b];
    if (!A || !B || (A.x - B.x) ** 2 + (A.z - B.z) ** 2 >= 9) continue;
    const s = A.v <= B.v ? -0.045 : 0.045;
    A.v = clamp(A.v + s, -0.93, 0.93); B.v = clamp(B.v - s, -0.93, 0.93);
    A.z = t.z(A.v); B.z = t.z(B.v);
  }
}

// ---------- Per step ----------
export function update(m, dt) {
  for (const t of m.teams) {
    t.shapeT = (t.shapeT || 0) - dt;
    if (t.shapeT <= 0) { t.shapeT = 0.12; shape(m, t); assign(m, t); }
  }
  for (const p of m.players) {
    if (p.off || p.human >= 0) continue;
    if (p.act && p.act.k === ACT.walkoff) { walkOff(m, p); continue; }
    if (p.isGK) keeper(m, p, dt);
    else outfield(m, p, dt);
  }
}

// Who presses, who covers, who chases a loose ball
function assign(m, t) {
  const b = m.ball;
  const poss = possession(m);
  t.presser = null; t.cover = null; t.chaser = null;
  const act = t.active().filter((p) => !p.isGK);
  if (!act.length) return;
  if (poss === t.side) return;
  if (poss === -1) {
    // a loose ball: whoever gets there first goes for it (and a human's player counts)
    let best = null, bt = Infinity;
    for (const p of act) {
      if (p.act && (p.act.k === ACT.fall || p.act.k === ACT.slide)) continue;
      const tt = timeToBall(m, p);
      if (tt < bt) { bt = tt; best = p; }
    }
    t.chaser = best;
    t.chaseT = bt;
    return;
  }
  const car = b.owner || b.held;
  if (!car || b.held) return;
  const gx = t.ownX;
  let best = null, bs = Infinity, second = null, ss = Infinity;
  for (const p of act) {
    if (p.act && (p.act.k === ACT.fall || p.act.k === ACT.slide)) continue;
    const d = dist(p.pos, car.pos);
    // goal-side players are better pressers
    const goalSide = Math.sign(gx - car.pos.x) === Math.sign(p.pos.x - car.pos.x) ? -2 : 2;
    const s = d + goalSide;
    if (s < bs) { second = best; ss = bs; best = p; bs = s; } else if (s < ss) { second = p; ss = s; }
  }
  t.presser = best; t.cover = second;
}

// Seconds for a player to reach the ball (following where it rolls)
export function timeToBall(m, p) {
  const b = m.ball;
  let best = 9;
  for (let k = 0; k <= 8; k++) {
    const tt = k * 0.25;
    const bx = b.pos.x + b.vel.x * tt * Math.max(0.2, 1 - tt * 0.18), bz = b.pos.z + b.vel.z * tt * Math.max(0.2, 1 - tt * 0.18);
    const need = hyp(bx - p.pos.x, bz - p.pos.z) / (p.top * 0.92) + 0.15;
    if (need <= tt) { best = tt; break; }
    best = Math.min(best, need + tt * 0.2);
  }
  return best;
}

function go(p, x, z, sp, sprint = false) {
  const dx = x - p.pos.x, dz = z - p.pos.z, d = hyp(dx, dz);
  if (d < 0.25) { p.wantSp = 0; return d; }
  p.want.x = dx / d; p.want.z = dz / d;
  // ease in as he arrives so nobody overshoots and jitters
  p.wantSp = Math.min(sp, d * 2.2);
  p.sprint = sprint && d > 4;
  return d;
}
function walkOff(m, p) {
  const z = Math.sign(p.pos.z || 1) * (P.HALF_W + 4);
  go(p, p.pos.x * 0.98, z, 1.6);
}

// ---------- An outfield player ----------
function outfield(m, p, dt) {
  const t = p.team, b = m.ball;
  p.face = null;
  p.jockey = false; p.shield = false;
  if (p.busy || p.lock > 0) { p.wantSp = 0; return; }
  const ai = p.ai;
  ai.t -= dt;
  const s = t.shape[t.on.indexOf(p)] || { x: p.pos.x, z: p.pos.z };
  const poss = possession(m);
  // with the ball
  if (b.owner === p) { carrier(m, p, dt); return; }
  ai.wantBall = false;
  ai.onBall = 0;
  // a pass is coming to him: go and meet it
  const lk = m.lastKick;
  if (!b.owner && !b.held && lk && lk.target === p && !lk.counted && m.time - lk.t < 4) {
    ai.wantBall = true;
    meetBall(m, p);
    return;
  }
  if (poss === t.side) {
    support(m, p, s, dt);
    return;
  }
  if (poss === -1) {
    if (t.chaser === p && !(t.humanControlled && humanCloser(m, t, p))) { ai.wantBall = true; chase(m, p); return; }
    intercept(m, p) || hold(m, p, s);
    return;
  }
  // defending
  if (b.held) { hold(m, p, s, true); return; }
  if (t.presser === p && !(t.humanControlled && humanCloser(m, t, p))) { press(m, p, dt, false); return; }
  if (t.cover === p || p.ai.contain) { press(m, p, dt, true); return; }
  if (intercept(m, p)) return;
  mark(m, p, s);
}
function humanCloser(m, t, p) {
  const b = m.ball.owner ? m.ball.owner.pos : m.ball.pos;
  for (const q of t.on) if (q.human >= 0 && !q.off && dist(q.pos, b) < dist(p.pos, b) + 1.5) return true;
  return false;
}
function hold(m, p, s, slow = false) {
  const d = go(p, s.x, s.z, slow ? 3 : 5.2);
  if (d < 1) { p.face = angTo(p.pos, m.ball.pos); }
}

// Run to where the ball can be met first, and face it
export function meetBall(m, p) {
  const b = m.ball;
  let tx = b.pos.x, tz = b.pos.z;
  const bs = hyp(b.vel.x, b.vel.z);
  if (bs > 0.5) {
    // the point on the ball's path he can reach before it
    for (let k = 1; k <= 24; k++) {
      const tt = k * 0.1;
      const fx = b.pos.x + b.vel.x * tt * Math.max(0.3, 1 - tt * 0.12), fz = b.pos.z + b.vel.z * tt * Math.max(0.3, 1 - tt * 0.12);
      if (hyp(fx - p.pos.x, fz - p.pos.z) / (p.top * 0.8) <= tt) { tx = fx; tz = fz; break; }
      tx = fx; tz = fz;
    }
  }
  const d = go(p, tx, tz, p.top, hyp(tx - p.pos.x, tz - p.pos.z) > 6);
  if (d < 2) { p.wantSp = Math.min(p.wantSp, 2); }
  p.face = Math.atan2(b.pos.x - p.pos.x, b.pos.z - p.pos.z);
}
export function chase(m, p) {
  const b = m.ball;
  const tt = Math.min(1.2, timeToBall(m, p));
  const tx = b.pos.x + b.vel.x * tt * 0.7, tz = b.pos.z + b.vel.z * tt * 0.7;
  go(p, tx, tz, p.top, true);
  // a high ball dropping near him: get under it and jump for a header
  headerJump(m, p);
}
export function headerJump(m, p) {
  const b = m.ball;
  if (b.pos.y < 1.4 || b.vel.y > 2 || p.y > 0 || p.busy) return;
  const d = hyp(b.pos.x - p.pos.x, b.pos.z - p.pos.z);
  if (d < 1.6 && b.pos.y < 3.2) {
    p.start(ACT.jump); p.act.busy = false;
    const jump = 2.6 + 1.6 * ((p.d.att.phy + p.d.att.pac) / 198);
    p.vy = jump; p.y = 0.001;
  }
}

// A defender gets to a pass on its way
function intercept(m, p) {
  const b = m.ball, lk = m.lastKick;
  if (b.owner || b.held || !lk || lk.p.team === p.team || m.time - lk.t > 2.5) return false;
  const bs = hyp(b.vel.x, b.vel.z);
  if (bs < 2 || b.pos.y > 2.2) return false;
  const react = p.team.cpu ? p.team.diff.react : 0.25;
  if (m.time - lk.t < react) return false;
  for (let k = 1; k <= 14; k++) {
    const tt = k * 0.1;
    const fx = b.pos.x + b.vel.x * tt, fz = b.pos.z + b.vel.z * tt;
    if (Math.abs(fx) > P.HALF_L || Math.abs(fz) > P.HALF_W) break;
    const need = hyp(fx - p.pos.x, fz - p.pos.z) / (p.top * 0.9) + 0.1;
    if (need < tt) { go(p, fx, fz, p.top, true); p.ai.wantBall = true; return true; }
  }
  return false;
}

// Close the ball carrier down from the goal side; jockey when close; tackle when the ball is loose from his feet
function press(m, p, dt, cover) {
  const t = p.team, car = m.ball.owner;
  if (!car) { hold(m, p, t.shape[t.on.indexOf(p)] || p.pos); return; }
  const gx = t.ownX;
  const gdx = gx - car.pos.x, gdz = -car.pos.z * 0.6, gd = hyp(gdx, gdz) || 1;
  const stand = cover ? 5.5 : 1.25;
  let tx = car.pos.x + gdx / gd * stand + car.vel.x * 0.25, tz = car.pos.z + gdz / gd * stand + car.vel.z * 0.25;
  // a carrier standing still: step round to the side the ball is on and go for it
  const still = car.speed < 1.6 && !car.shield;
  if (still && !cover) {
    const bx = m.ball.pos.x - car.pos.x, bz = m.ball.pos.z - car.pos.z, bl = hyp(bx, bz);
    if (bl > 0.15) { tx = car.pos.x + bx / bl * 1.05; tz = car.pos.z + bz / bl * 1.05; }
  }
  const intensity = t.cpu ? t.diff.press : t.humanControlled ? 0.7 : 0.85;
  const d = dist(p.pos, car.pos);
  go(p, tx, tz, p.top * (0.75 + 0.25 * intensity), d > 5 && intensity > 0.6);
  if (d < 3.5) { p.face = angTo(p.pos, car.pos); p.jockey = d < 2.2 && !cover && car.speed < 4.5; }
  if (cover) {
    // near goal the covering player steps into the shooting lane
    const dGoal = hyp(gx - car.pos.x, car.pos.z);
    if (dGoal < 26) {
      const lx = car.pos.x + (gx - car.pos.x) / dGoal * 2.4, lz = car.pos.z + (0 - car.pos.z) / dGoal * 2.4;
      go(p, lx, lz, p.top, hyp(lx - p.pos.x, lz - p.pos.z) > 3);
      p.face = angTo(p.pos, car.pos);
    }
    return;
  }
  // tackle when the ball is away from his feet, or now and then when right on him
  p.ai.tk = (p.ai.tk || 0) - dt;
  if (p.ai.tk > 0 || d > 1.7) return;
  p.ai.tk = 0.12;
  const bx = m.ball.pos.x - car.pos.x, bz = m.ball.pos.z - car.pos.z;
  const exposed = hyp(bx, bz) > 0.62;
  const ballD = hyp(m.ball.pos.x - p.pos.x, m.ball.pos.z - p.pos.z);
  const want = t.cpu ? t.diff.tackle : 0.55;
  const inBox = t.inOwnBox(car.pos.x, car.pos.z);
  if (ballD < 1.25 && (exposed ? Math.random() < 0.6 * want : Math.random() < (still ? (inBox ? 0.15 : 0.3) : inBox ? 0.05 : 0.11) * want)) {
    m.tackle(p, true, Math.atan2(m.ball.pos.x - p.pos.x, m.ball.pos.z - p.pos.z));
  } else if (ballD < 2.6 && ballD > 1.3 && car.speed > 4.5 && Math.random() < (inBox ? 0.012 : 0.035) * want * (beaten(p, car, t) ? 2 : 1)) {
    // a sliding tackle at the ball as he knocks it past
    m.tackle(p, false, Math.atan2(m.ball.pos.x - p.pos.x, m.ball.pos.z - p.pos.z));
  }
}

// Has the carrier got goal-side of him?
function beaten(p, car, t) { return t.dir * (car.pos.x - p.pos.x) < 0.3 === false ? false : Math.sign(t.ownX - p.pos.x) === Math.sign(t.ownX - car.pos.x) && Math.abs(t.ownX - car.pos.x) < Math.abs(t.ownX - p.pos.x); }

// Mark the nearest attacker in his zone, goal-side; otherwise hold the shape
function mark(m, p, s) {
  const t = p.team, opp = t.opp, b = m.ball.pos;
  let best = null, bd = 11;
  for (const o of opp.active()) {
    if (o.isGK) continue;
    const d = hyp(o.pos.x - s.x, o.pos.z - s.z);
    if (d < bd) { bd = d; best = o; }
  }
  let tx = s.x, tz = s.z;
  if (best) {
    const gx = t.ownX;
    const dx = gx - best.pos.x, dz = -best.pos.z * 0.5, dd = hyp(dx, dz) || 1;
    // goal-side, a step toward the ball
    const mx = best.pos.x + dx / dd * 1.6 + (b.x - best.pos.x) * 0.08, mz = best.pos.z + dz / dd * 1.6 + (b.z - best.pos.z) * 0.08;
    const near = -t.dir * best.pos.x > P.HALF_L - 24;       // an attacker in or near our box: stay tight to him
    const k = near ? clamp(1.1 - bd / 14, 0, 0.92) : clamp(1 - bd / 11, 0, 0.75);
    tx = lerp(s.x, mx, k); tz = lerp(s.z, mz, k);
  }
  const d = go(p, tx, tz, 5.8, hyp(tx - p.pos.x, tz - p.pos.z) > 9);
  if (d < 2.5) p.face = angTo(p.pos, b);
}

// Find space to receive a pass, or make a run in behind
function support(m, p, s, dt) {
  const t = p.team, car = m.ball.owner, ai = p.ai;
  ai.t -= 0;
  // runs in behind for the forwards when the carrier can see them
  if (ai.run && m.time < ai.run.until) {
    const d = go(p, ai.run.x, ai.run.z, p.top, true);
    if (d < 1) ai.run = null;
    return;
  }
  ai.run = null;
  const role = p.role;
  if (car && car.team === t && (role === 'ST' || role === 'LW' || role === 'RW' || (role === 'CAM' && Math.random() < 0.3)) && ai.t <= 0) {
    ai.t = 0.8 + Math.random() * 0.8;
    const pu = t.u(p.pos.x);
    const cu = t.u(car.pos.x);
    if (pu > t.offU - 0.05 && pu < t.offU && cu > 0.35 && dist(car.pos, p.pos) < 40 && Math.random() < 0.45) {
      // spring the trap: a run in behind the last defender
      const ru = clamp(t.offU + 0.12 + Math.random() * 0.08, 0, 0.93);
      const rv = clamp(t.v(p.pos.z) * 0.7 + (Math.random() - 0.5) * 0.3, -0.7, 0.7);
      ai.run = { x: t.x(ru), z: t.z(rv), until: m.time + 2.6 };
      return;
    }
  }
  // find a pocket of space near his place, with a clear line from the ball
  ai.spotT = (ai.spotT || 0) - dt;
  if (ai.spotT <= 0 || !ai.spot) {
    ai.spotT = 0.35 + Math.random() * 0.3;
    let best = { x: s.x, z: s.z }, bv = -Infinity;
    for (let k = 0; k < 9; k++) {
      const a = (k / 8) * Math.PI * 2, r = k === 8 ? 0 : 5.5;
      const cx = clamp(s.x + Math.sin(a) * r, -P.HALF_L + 2, P.HALF_L - 2), cz = clamp(s.z + Math.cos(a) * r, -P.HALF_W + 1.5, P.HALF_W - 1.5);
      if (t.u(cx) > t.offU - 0.01 && (role !== 'CB')) continue;
      let open = 12;
      for (const o of t.opp.active()) open = Math.min(open, hyp(o.pos.x - cx, o.pos.z - cz));
      let lane = 6;
      if (car) lane = laneClear(m, t, car.pos, { x: cx, z: cz });
      const v = open * 0.6 + lane * 0.9 - hyp(cx - s.x, cz - s.z) * 0.25 + (t.u(cx) - t.u(s.x)) * 6;
      if (v > bv) { bv = v; best = { x: cx, z: cz }; }
    }
    ai.spot = best;
  }
  const d = go(p, ai.spot.x, ai.spot.z, 5.4, hyp(ai.spot.x - p.pos.x, ai.spot.z - p.pos.z) > 10);
  if (d < 2 && car) p.face = angTo(p.pos, car.pos);
}
// How clear the line between two points is of opponents (metres to the nearest one, up to 6)
function laneClear(m, t, a, c) {
  const dx = c.x - a.x, dz = c.z - a.z, L = hyp(dx, dz) || 1;
  let best = 6;
  for (const o of t.opp.active()) {
    const s = clamp(((o.pos.x - a.x) * dx + (o.pos.z - a.z) * dz) / (L * L), 0, 1);
    const px = a.x + dx * s, pz = a.z + dz * s;
    best = Math.min(best, hyp(o.pos.x - px, o.pos.z - pz) + s * 0.6);
  }
  return best;
}

// ---------- The ball carrier ----------
function carrier(m, p, dt) {
  const t = p.team, ai = p.ai;
  if (p.act && p.act.at != null && !p.act.done) return;      // a kick is on its way
  ai.decideT = (ai.decideT || 0) - dt;
  ai.onBall = (ai.onBall || 0) + dt;
  const pressure = m.pressureOn(p);
  const think = t.cpu ? t.diff.think : 0.38;
  // a ball just won or received: a moment to settle unless an opponent is right on him
  const fresh = m.time - (m.ball.gotAt || 0) < 0.15;
  if (ai.decideT > 0 && !(pressure > 0.6 && ai.decideT < think - 0.15)) { followPlan(m, p); return; }
  if (fresh && pressure < 0.5) { followPlan(m, p); return; }
  ai.decideT = think * (0.7 + Math.random() * 0.6);
  decide(m, p, pressure);
}
function followPlan(m, p) {
  const plan = p.ai.plan;
  if (!plan) { p.wantSp = 0; return; }
  p.want.x = plan.dx; p.want.z = plan.dz;
  p.wantSp = plan.sp; p.sprint = plan.sprint;
  p.shield = !!plan.shield;
  // never dribble out of play
  const nx = p.pos.x + p.want.x * 2, nz = p.pos.z + p.want.z * 2;
  if (Math.abs(nz) > P.HALF_W - 1.2 || Math.abs(nx) > P.HALF_L - 1) {
    const t = p.team;
    const ax = t.goalX * 0.7 - p.pos.x, az = -p.pos.z, d = hyp(ax, az) || 1;
    p.want.x = ax / d; p.want.z = az / d;
  }
}

function decide(m, p, pressure) {
  const t = p.team, opp = t.opp, b = m.ball;
  const cpu = t.cpu;
  const D = t.diff;
  const opts = [];
  const here = epv(t, p.pos.x, p.pos.z);
  const lossCost = (x, z) => epv(opp, x, z) * 0.9 + 0.01;
  const gx = t.goalX;
  const dGoal = hyp(gx - p.pos.x, p.pos.z);
  // 1. shoot
  if (dGoal < 33 && Math.abs(p.pos.z) < 26 && t.u(p.pos.x) > 0.6) {
    let xg = m.xg(p, p.pos);
    // team-mates or opponents in the way of the goal
    let blocked = 0;
    for (const o of opp.active()) {
      if (o.isGK) continue;
      const dx = gx - p.pos.x, dz = -p.pos.z, L = hyp(dx, dz) || 1;
      const s = ((o.pos.x - p.pos.x) * dx + (o.pos.z - p.pos.z) * dz) / (L * L);
      if (s < 0 || s > 1) continue;
      const pd = hyp(o.pos.x - (p.pos.x + dx * s), o.pos.z - (p.pos.z + dz * s));
      if (pd < 1.1) blocked++;
    }
    xg *= Math.pow(0.45, blocked);
    // the braver levels shoot from further out
    const keen = 1 + ((cpu ? D.shootAt : 0.12) - 0.13) * -3 + (p.d.att.sho - 70) / 200;
    if (xg > 0.025) opts.push({ k: 'shot', v: xg * 1.15 * keen + (dGoal < 12 ? 0.03 : 0) });
  }
  // 2. passes (and through balls)
  for (const q of t.active()) {
    if (q === p || q.off || q.isGK && t.u(p.pos.x) > 0.35) continue;
    const d = dist(p.pos, q.pos);
    if (d < 4 || d > 45) continue;
    const pr = passChance(m, p, q.pos, d, q);
    const open = openness(m, q);
    const val = epv(t, q.pos.x, q.pos.z) + clamp(open - 3, 0, 6) * 0.006;
    const back = t.u(q.pos.x) < t.u(p.pos.x) - 0.05;
    // a human (career) calling for it gets it when it is on
    const called = p.ai.callFrom === q && m.time - (p.ai.callT || 0) < 1.6 ? 0.06 : 0;
    opts.push({ k: 'pass', q, v: pr * val - (1 - pr) * lossCost(q.pos.x, q.pos.z) + (back && pressure > 0.6 ? 0.012 : 0) - (d > 30 ? 0.01 : 0) + (p.ai.callKind !== 'through' ? called : 0) });
    // a through ball for a runner ahead of the defence
    if (q.ai.run || (q.speed > 4 && t.u(q.pos.x) > t.u(p.pos.x))) {
      const lead = 6;
      const sp = q.speed > 1 ? q.speed : 1;
      const tx = clamp(q.pos.x + (q.vel.x / sp) * lead, -P.HALF_L + 2, P.HALF_L - 2), tz = clamp(q.pos.z + (q.vel.z / sp) * lead, -P.HALF_W + 2, P.HALF_W - 2);
      const pr2 = passChance(m, p, { x: tx, z: tz }, dist(p.pos, { x: tx, z: tz }), q, true);
      const calledT = p.ai.callFrom === q && p.ai.callKind === 'through' && m.time - (p.ai.callT || 0) < 1.6 ? 0.06 : 0;
      opts.push({ k: 'through', q, v: pr2 * (epv(t, tx, tz) + 0.04) - (1 - pr2) * lossCost(tx, tz) * 0.6 + calledT, run: { x: q.vel.x / sp, z: q.vel.z / sp } });
    }
  }
  // 3. cross from wide in the final third
  const u = t.u(p.pos.x), av = Math.abs(t.v(p.pos.z));
  if (u > 0.8 && av > 0.42) {
    let tgt = null, tv = 0;
    for (const q of t.active()) {
      if (q === p || !t.inTheirBox(q.pos.x, q.pos.z)) continue;
      const open = openness(m, q);
      const v = 0.05 + open * 0.012 + (q.d.height - 1.75) * 0.1 + q.d.att.phy / 2000;
      if (v > tv) { tv = v; tgt = q; }
    }
    if (tgt) opts.push({ k: 'cross', q: tgt, v: tv + 0.02 });
  }
  // 4. dribble on into space (toward goal, away from defenders)
  const dir = bestDribble(m, p);
  const keep = clamp(1 - pressure * 0.4 + (p.d.att.dri - 70) / 200, 0.2, 0.95) * clamp(0.35 + dir.space / 8, 0.35, 1);
  const run = clamp(dir.space - 1.2, 1, 5);
  const ahead = { x: p.pos.x + dir.x * run, z: p.pos.z + dir.z * run };
  opts.push({ k: 'dribble', v: keep * epv(t, ahead.x, ahead.z) - (1 - keep) * lossCost(p.pos.x, p.pos.z) + (dir.space > 6 ? 0.008 : 0) - Math.max(0, p.ai.onBall - 1.6) * 0.006, dir });
  // 5. hold it up / shield: the longer he holds it and the closer they are, the likelier he loses it
  const keepHold = clamp(1 - pressure * 0.45 - Math.max(0, p.ai.onBall - 2) * 0.08 + (p.d.att.phy - 70) / 400, 0.15, 0.98);
  opts.push({ k: 'hold', v: keepHold * here * 0.9 - (1 - keepHold) * lossCost(p.pos.x, p.pos.z) - 0.004 });
  // 6. clear it from danger
  if (t.u(p.pos.x) < 0.3 && pressure > 0.35) opts.push({ k: 'clear', v: -0.004 + pressure * 0.012 - t.u(p.pos.x) * 0.02 });
  // choose (a little randomness: worse decisions on the easier levels)
  const noise = cpu ? (D.err - 0.7) * 0.02 : 0.006;
  let best = null, bv = -Infinity;
  for (const o of opts) { const v = o.v + (Math.random() - 0.5) * noise; if (v > bv) { bv = v; best = o; } }
  act(m, p, best, pressure);
}

// How likely a ground pass to `to` gets there (0 to 1)
function passChance(m, p, to, d, q, through = false) {
  const t = p.team;
  const v1 = through ? 4 : 5.5;
  const v0 = rollSpeedFor(d, v1);
  const avg = (v0 + v1) / 2;
  let pr = 1;
  for (const o of t.opp.active()) {
    let worst = 9;
    for (let k = 1; k <= 5; k++) {
      const s = k / 5;
      const px = p.pos.x + (to.x - p.pos.x) * s, pz = p.pos.z + (to.z - p.pos.z) * s;
      const tb = (s * d) / avg;
      const reach = o.isGK ? (t.inTheirBox(px, pz) ? 1.4 : 0.3) : 0.75;
      const to_ = Math.max(0, hyp(o.pos.x - px, o.pos.z - pz) - reach) / 6.5 + 0.22;
      worst = Math.min(worst, to_ - tb);
    }
    pr *= 1 / (1 + Math.exp(-worst * 7));
  }
  // the receiver must be able to get there too
  if (through && q) {
    const tr = hyp(q.pos.x - to.x, q.pos.z - to.z) / (q.top * 0.9);
    const tb = d / avg;
    pr *= clamp(1 - (tr - tb) * 0.8, 0.1, 1);
  }
  // long passes and poor passers miss more often
  pr *= clamp(1.05 - d * 0.006 - (1 - p.d.att.pas / 99) * 0.25, 0.3, 1);
  return clamp(pr, 0, 1);
}
function openness(m, q) {
  let open = 12;
  for (const o of q.team.opp.active()) open = Math.min(open, hyp(o.pos.x - q.pos.x, o.pos.z - q.pos.z));
  return open;
}
// The most open direction to run with the ball, leaning toward goal
function bestDribble(m, p) {
  const t = p.team;
  const ga = Math.atan2(t.goalX - p.pos.x, -p.pos.z * 0.6);
  let best = null, bv = -Infinity;
  for (let k = -3; k <= 3; k++) {
    const a = ga + k * 0.42;
    const dx = Math.sin(a), dz = Math.cos(a);
    let space = 10;
    for (const o of t.opp.active()) {
      const rx = o.pos.x - p.pos.x, rz = o.pos.z - p.pos.z;
      const along = rx * dx + rz * dz;
      if (along < -0.5 || along > 10) continue;
      const side = Math.abs(rx * dz - rz * dx);
      if (side < 1.6 + along * 0.25) space = Math.min(space, along);
    }
    const ex = p.pos.x + dx * 4, ez = p.pos.z + dz * 4;
    if (Math.abs(ez) > P.HALF_W - 1.5 || Math.abs(ex) > P.HALF_L - 1.5) continue;
    const v = space - Math.abs(k) * 0.9;
    if (v > bv) { bv = v; best = { x: dx, z: dz, space }; }
  }
  return best || { x: Math.sin(ga), z: Math.cos(ga), space: 0 };
}

function act(m, p, o, pressure) {
  const t = p.team, ai = p.ai;
  ai.plan = null;
  if (!o) return;
  switch (o.k) {
    case 'shot': {
      const gk = t.opp.gk;
      // the far side from the keeper, low or high
      const side = gk ? (gk.pos.z > 0.3 ? -1 : gk.pos.z < -0.3 ? 1 : Math.random() < 0.5 ? -1 : 1) : 1;
      const dGoal = hyp(t.goalX - p.pos.x, p.pos.z);
      const z = side * (P.GOAL_HALF - 0.4 - Math.random() * 0.6);
      const y = Math.random() < 0.6 ? 0.3 + Math.random() * 0.4 : 1.4 + Math.random() * 0.6;
      const finesse = dGoal > 13 && dGoal < 24 && Math.random() < 0.3 && p.d.att.sho > 70;
      const power = clamp(0.62 + dGoal * 0.008 + Math.random() * 0.12, 0.5, 0.88);
      m.kick(p, finesse ? 'finesse' : 'shot', { aim: { z, y }, power, to: { x: t.goalX, z } });
      break;
    }
    case 'pass': m.kick(p, 'pass', { target: o.q, power: 0.3 + Math.random() * 0.3 }); break;
    case 'through': m.kick(p, 'through', { target: o.q, power: 0.4, run: o.run }); break;
    case 'cross': m.kick(p, 'cross', { target: o.q, to: { x: o.q.pos.x, z: o.q.pos.z } }); break;
    case 'clear': {
      const wide = Math.sign(p.pos.z || (Math.random() - 0.5)) * t.dir;
      const a = Math.atan2(t.dir, 0) + (Math.random() < 0.6 ? -wide * (0.5 + Math.random() * 0.6) : (Math.random() - 0.5) * 1.0);
      m.kick(p, 'clear', { to: { x: p.pos.x + Math.sin(a) * 40, z: clamp(p.pos.z + Math.cos(a) * 40, -P.HALF_W - 5, P.HALF_W + 5) } });
      break;
    }
    case 'dribble': {
      const space = o.dir.space;
      ai.plan = { dx: o.dir.x, dz: o.dir.z, sp: p.top, sprint: space > 5 && p.stamina > 0.25 };
      // a skill move to beat a defender right in front of him
      const skill = t.cpu ? t.diff.skill : 0.15;
      if (space < 2.2 && pressure > 0.6 && Math.random() < skill * (p.d.skill / 5) && !p.act) {
        const types = [1, 2, 3, 4];
        m.skillMove(p, types[Math.floor(Math.random() * types.length)], Math.random() < 0.5 ? -1 : 1);
      }
      followPlan(m, p);
      break;
    }
    case 'hold': {
      // shield it, turning away from the nearest opponent
      let near = null, nd = 9;
      for (const q of t.opp.active()) { const d = dist(q.pos, p.pos); if (d < nd) { nd = d; near = q; } }
      if (near && nd < 2.5) {
        const a = Math.atan2(p.pos.x - near.pos.x, p.pos.z - near.pos.z);
        ai.plan = { dx: Math.sin(a), dz: Math.cos(a), sp: 2, sprint: false, shield: true };
      } else {
        const a = Math.atan2(t.goalX - p.pos.x, -p.pos.z * 0.5);
        ai.plan = { dx: Math.sin(a), dz: Math.cos(a), sp: 3.5, sprint: false };
      }
      followPlan(m, p);
      break;
    }
  }
}

export function bestHeaderTarget(m, p) {
  const t = p.team;
  let best = null, bv = 0;
  for (const q of t.active()) {
    if (q === p) continue;
    const d = dist(q.pos, p.pos);
    if (d < 5 || d > 18) continue;
    const v = openness(m, q) - d * 0.1 + (t.u(q.pos.x) - t.u(p.pos.x)) * 8;
    if (v > bv) { bv = v; best = q; }
  }
  return best;
}

// ---------- Goalkeepers ----------
function keeper(m, gk, dt) {
  const t = gk.team, b = m.ball;
  gk.face = null; gk.jockey = false;
  if (gk.lock > 0) { gk.wantSp = 0; return; }
  // holding the ball: wait for team-mates to spread out, then throw or kick it
  if (b.held === gk) { distribute(m, gk, dt); return; }
  if (b.owner === gk) { keeperFeet(m, gk, dt); return; }
  if (gk.act && (gk.act.k === ACT.dive || gk.act.k === ACT.catch || gk.act.k === ACT.save || gk.act.k === ACT.punch)) { gk.wantSp = 0; return; }
  const gx = t.ownX;
  const lk = m.lastKick;
  // a shot coming at goal: read it, then dive
  const shooting = lk && lk.p.team !== t && ['shot', 'finesse', 'chip', 'volley', 'header', 'penalty'].includes(lk.kind) && m.time - lk.t < 2.5 && !b.owner && Math.sign(b.vel.x) === Math.sign(gx) && Math.abs(b.vel.x) > 4;
  if (shooting) {
    const ref = gk.d.gk ? gk.d.gk.ref / 99 : 0.6;
    const react = (0.1 + (1 - ref) * 0.14) / (t.cpu ? t.diff.keeper : 1) + (lk.kind === 'penalty' ? 0.02 : 0);
    if (m.time - lk.t >= react && gk.ai.readShot !== lk.t) {
      gk.ai.readShot = lk.t;
      const read = readShot(m, gk, b, gx);
      const q = read.best;
      if (q && read.onTarget) {
        if (q.d < 0.75 && q.y < 1.9) {
          // straight at him: step into it and gather
          go(gk, q.x, q.z, 3);
          gk.ai.braced = m.time;
        } else {
          // dive so his hands (not his body) meet it
          const ux = (q.x - gk.pos.x) / (q.d || 1), uz = (q.z - gk.pos.z) / (q.d || 1);
          const body = Math.max(0, q.d - 1.15);
          m.dive(gk, gk.pos.x + ux * body, gk.pos.z + uz * body, q.y, 0);
        }
      }
    }
    if (!gk.act) { gk.face = Math.atan2(b.pos.x - gk.pos.x, b.pos.z - gk.pos.z); if (m.time - (gk.ai.braced || 0) > 0.6) gk.wantSp = 0; }
    return;
  }
  // a loose ball or a through ball he can reach first: come and get it
  if (!b.owner && !b.held && t.inOwnBox(b.pos.x, b.pos.z) && b.pos.y < 2.5) {
    const mine = timeToBall(m, gk);
    let theirs = 9;
    for (const o of t.opp.active()) theirs = Math.min(theirs, timeToBall(m, o));
    if (mine < theirs - 0.1 || (mine < 1.2 && b.speed < 3)) {
      go(gk, b.pos.x + b.vel.x * 0.3, b.pos.z + b.vel.z * 0.3, gk.top, true);
      gk.face = Math.atan2(b.pos.x - gk.pos.x, b.pos.z - gk.pos.z);
      gk.ai.wantBall = true;
      return;
    }
  }
  // a cross dropping into the six-yard box: claim it
  if (!b.owner && b.pos.y > 1.2 && lk && lk.p.team !== t && (lk.kind === 'cross' || lk.kind === 'lob')) {
    let land = null;
    simulate(b.pos, b.vel, b.w, 2.5, (q, tt) => { if (q.y < 2.4 && b.vel.y < 0 || (tt > 0.3 && q.y < 2.4)) { land = { x: q.x, z: q.z, t: tt }; return false; } return true; });
    if (land && Math.abs(land.z) < P.SIX_HALF + 2 && Math.sign(gx) * land.x > P.HALF_L - P.SIX_L - 3) {
      const need = hyp(land.x - gk.pos.x, land.z - gk.pos.z) / gk.top;
      if (need < land.t + 0.2) { go(gk, land.x, land.z, gk.top, true); headerJumpKeeper(m, gk); return; }
    }
  }
  // an attacker through on goal: come out to narrow the angle, then smother at his feet
  const car = b.owner;
  if (car && car.team !== t) {
    const dGoal = hyp(gx - car.pos.x, car.pos.z);
    if (dGoal < 16 && t.inOwnBox(car.pos.x, car.pos.z)) {
      const defenders = t.active().filter((q) => !q.isGK && hyp(q.pos.x - car.pos.x, q.pos.z - car.pos.z) < 3).length;
      if (!defenders) {
        const out = clamp(dGoal - 2.2, 1, 9);
        const ax = car.pos.x - gx, az = car.pos.z, al = hyp(ax, az) || 1;
        go(gk, gx + ax / al * out, az / al * out, gk.top * 0.9, true);
        gk.face = Math.atan2(car.pos.x - gk.pos.x, car.pos.z - gk.pos.z);
        const dd = dist(gk.pos, car.pos);
        if (dd < 2.3 && !gk.act && Math.random() < 0.08) m.dive(gk, b.pos.x, b.pos.z, 0.2, 0);
        return;
      }
    }
  }
  // positioning: on the line from the ball to the middle of the goal, further out the further away the ball is
  const bx = b.pos.x, bz = b.pos.z;
  const dx = bx - gx, dz = bz;
  const d = hyp(dx, dz) || 1;
  const off = clamp(0.6 + (d - 6) * 0.11, 0.6, gk.team.humanControlled ? 4.2 : 4.6);
  let tx = gx + dx / d * off, tz = clamp(dz / d * off * 1.1, -P.GOAL_HALF + 0.35, P.GOAL_HALF - 0.35);
  if (Math.sign(gx) * tx > P.HALF_L - 0.3) tx = gx - Math.sign(gx) * 0.3;
  const dd = go(gk, tx, tz, 4.5, false);
  if (dd < 2.5) gk.face = Math.atan2(bx - gk.pos.x, bz - gk.pos.z);
}
// The first point on a shot's path the keeper can get his hands to (or the nearest miss), and whether it is on target
function readShot(m, gk, b, gx) {
  const t = gk.team;
  const dv = (gk.d.gk ? gk.d.gk.div : 60) / 99, kq = t.cpu ? t.diff.keeper : 1;
  const diveSp = (4 + 3 * dv) * kq;
  const s = Math.sign(gx);
  let best = null, bestDef = Infinity, onTarget = false, found = false;
  simulate(b.pos, b.vel, b.w, 1.6, (q, tt) => {
    if (s * q.x >= P.HALF_L) { onTarget = Math.abs(q.z) < P.GOAL_HALF + 0.25 && q.y < P.GOAL_H + 0.25; return false; }
    if (found || s * q.x < P.HALF_L - 8 || q.y > 2.75) return true;
    const d = hyp(q.x - gk.pos.x, q.z - gk.pos.z);
    const need = 0.08 + Math.max(0, d - 1.15) / diveSp;
    const def = need - tt;
    if (def <= 0) { best = { x: q.x, z: q.z, y: q.y, t: tt, d }; found = true; }
    else if (def < bestDef) { bestDef = def; best = { x: q.x, z: q.z, y: q.y, t: tt, d }; }
    return true;
  });
  return { best, onTarget };
}
function headerJumpKeeper(m, gk) {
  const b = m.ball;
  if (gk.y > 0 || gk.busy) return;
  if (hyp(b.pos.x - gk.pos.x, b.pos.z - gk.pos.z) < 1.5 && b.pos.y > 1.6 && b.pos.y < 3.4 && b.vel.y < 1) {
    gk.start(ACT.jump); gk.act.busy = false; gk.vy = 3.2; gk.y = 0.001;
  }
}
// The keeper with the ball at his feet (a back-pass, a ball he came out for): pass it on quickly
function keeperFeet(m, gk, dt) {
  if (gk.act && gk.act.at != null) return;
  gk.ai.feetT = (gk.ai.feetT || 0) + dt;
  gk.wantSp = 0;
  if (gk.ai.feetT < 0.5 || gk.human >= 0) return;
  gk.ai.feetT = 0;
  const t = gk.team;
  let best = null, bv = -1;
  for (const q of t.active()) {
    if (q === gk) continue;
    const d = dist(q.pos, gk.pos);
    if (d < 8 || d > 40) continue;
    const pr = passChance(m, gk, q.pos, d, q);
    if (pr > bv) { bv = pr; best = q; }
  }
  if (best && bv > 0.65) m.kick(gk, 'pass', { target: best, power: 0.5 });
  else m.kick(gk, 'clear', { to: { x: gk.pos.x + t.dir * 45, z: gk.pos.z * 0.5 } });
}
function distribute(m, gk, dt) {
  const t = gk.team;
  if (gk.act && gk.act.at != null) return;                    // already throwing or kicking it
  gk.holdT = (gk.holdT || 0) + dt;
  gk.wantSp = 0;
  if (!gk.act || gk.act.k !== ACT.hold) { if (!gk.act || gk.act.t > 0.5) { gk.start(ACT.hold); gk.act.busy = false; } }
  // opponents back off a keeper with the ball
  if (gk.holdT < 1.4) return;
  if (t.humanControlled && gk.holdT < 3.2) return;     // a human can choose where it goes (human.js)
  let best = null, bv = -1;
  for (const q of t.active()) {
    if (q === gk) continue;
    const d = dist(q.pos, gk.pos);
    if (d < 8 || d > 38) continue;
    const open = openness(m, q);
    const v = open - d * 0.08 + (q.role === 'LB' || q.role === 'RB' ? 1 : 0);
    if (open > 8 && v > bv) { bv = v; best = q; }
  }
  if (best && Math.random() < 0.75) m.kick(gk, 'gkthrow', { target: best, power: 0.45 });
  else {
    // a long kick upfield toward a forward
    let fw = null, fv = -1;
    for (const q of t.active()) if (['ST', 'LW', 'RW', 'CAM', 'LM', 'RM'].includes(q.role)) { const v = openness(m, q) + Math.random() * 3; if (v > fv) { fv = v; fw = q; } }
    const to = fw ? { x: fw.pos.x, z: fw.pos.z } : { x: gk.pos.x + t.dir * 50, z: 0 };
    m.kick(gk, 'gkkick', { to, target: fw });
  }
}

// ---------- Dead ball: drift back into shape ----------
export function drift(m) {
  for (const t of m.teams) shape(m, t);
  for (const p of m.players) {
    if (p.off) continue;
    if (p.act && p.act.k === ACT.walkoff) { walkOff(m, p); continue; }
    if (p.human >= 0 && (p.act || Math.hypot(p.want.x, p.want.z) > 0)) { p.wantSp = Math.min(p.wantSp, 3); continue; }
    const s = p.isGK ? { x: p.team.ownX - p.team.dir * 4, z: 0 } : p.team.shape[p.team.on.indexOf(p)] || p.pos;
    const d = go(p, s.x, s.z, 2.4);
    p.sprint = false;
    if (d < 3) p.face = angTo(p.pos, m.ball.pos);
  }
}

// ---------- Restarts: where everyone stands ----------
function put(p, x, z, faceTo) {
  p.pos.x = clamp(x, -P.HALF_L - 2.5, P.HALF_L + 2.5); p.pos.z = clamp(z, -P.HALF_W - 2.5, P.HALF_W + 2.5);
  p.vel.x = 0; p.vel.z = 0;
  p.facing = faceTo != null ? faceTo : p.facing;
  p.face = p.facing;
  p.want.x = 0; p.want.z = 0; p.wantSp = 0; p.ai.run = null; p.ai.plan = null; p.ai.spot = null;
}
// Keep a team at least `r` metres from the ball
function keepAway(t, x, z, r, exceptions = []) {
  for (const p of t.active()) {
    if (exceptions.includes(p)) continue;
    const dx = p.pos.x - x, dz = p.pos.z - z, d = hyp(dx, dz);
    if (d < r) {
      const a = d > 0.1 ? Math.atan2(dx, dz) : Math.atan2(-t.dir, 0);
      p.pos.x = x + Math.sin(a) * (r + 0.3); p.pos.z = z + Math.cos(a) * (r + 0.3);
    }
  }
}
function nearest(list, x, z) {
  let best = null, bd = Infinity;
  for (const p of list) { const d = hyp(p.pos.x - x, p.pos.z - z); if (d < bd) { bd = d; best = p; } }
  return best;
}
function shapeAt(m, t, bx, bz) {
  const keep = { x: m.ball.pos.x, z: m.ball.pos.z };
  m.ball.pos.x = bx; m.ball.pos.z = bz;
  shape(m, t);
  m.ball.pos.x = keep.x; m.ball.pos.z = keep.z;
}

export function arrange(m, r) {
  const T = m.teams[r.side], O = T.opp;
  m.ball.pos.x = r.x; m.ball.pos.z = r.z;
  for (const t of m.teams) { t.phase = t === T ? 0.8 : 0.1; shapeAt(m, t, r.x, r.z); }
  const faceBall = (p) => Math.atan2(r.x - p.pos.x, r.z - p.pos.z);
  // everyone to their shape first
  for (const t of m.teams) t.on.forEach((p, i) => {
    if (p.off) return;
    if (p.isGK) put(p, t.ownX - t.dir * 1.2, 0, Math.atan2(t.dir, 0));
    else { const s = t.shape[i]; put(p, s.x, s.z); p.facing = faceBall(p); p.face = p.facing; }
  });
  const outfieldT = T.active().filter((p) => !p.isGK);
  const outfieldO = O.active().filter((p) => !p.isGK);
  let taker = null;
  switch (r.kind) {
    case 'kickoff': {
      // both teams in their own half, the kicking side's forward over the ball, the others outside the circle
      for (const t of m.teams) t.on.forEach((p, i) => {
        if (p.off) return;
        const s = t.slots[p.slot] || ['CM', 0.4, 0];
        const u = p.isGK ? 0.02 : Math.min(0.47, s[1] * 0.92), v = s[2] * 0.85;
        put(p, t.x(u), t.z(v), Math.atan2(t.dir, 0));
      });
      const fwd = outfieldT.filter((p) => ['ST', 'CAM', 'LW', 'RW', 'CM'].includes(p.role));
      taker = fwd.sort((a, c) => T.u(c.pos.x) - T.u(a.pos.x))[0] || outfieldT[0];
      put(taker, -T.dir * 0.35, 0.15, Math.atan2(T.dir, 0));
      const mate = fwd.find((p) => p !== taker);
      if (mate) put(mate, -T.dir * 1.0, -T.dir * 4.5, Math.atan2(T.dir * 0.2, 1 * -T.dir));
      keepAway(O, 0, 0, P.CIRCLE + 0.2);
      for (const p of O.active()) if (O.dir * p.pos.x > -0.5) p.pos.x = -O.dir * 0.8;
      break;
    }
    case 'throwin': {
      const inward = -Math.sign(r.z);
      taker = nearest(outfieldT.filter((p) => ['LB', 'RB', 'LM', 'RM', 'LW', 'RW'].includes(p.role)), r.x, r.z) || nearest(outfieldT, r.x, r.z);
      put(taker, r.x, r.z - inward * 0.35, Math.atan2(0, inward));
      // three options close by, marked by three opponents
      const opts = outfieldT.filter((p) => p !== taker).sort((a, c) => hyp(a.pos.x - r.x, a.pos.z - r.z) - hyp(c.pos.x - r.x, c.pos.z - r.z)).slice(0, 3);
      const spots = [[T.dir * 9, 6], [-T.dir * 6, 7], [T.dir * 2, 13]];
      opts.forEach((p, k) => put(p, r.x + spots[k][0], r.z + inward * spots[k][1], faceBall(p)));
      opts.forEach((p, k) => {
        const mk = nearest(outfieldO.filter((q) => !q.ai.marking), p.pos.x, p.pos.z);
        if (!mk) return;
        mk.ai.marking = true;
        put(mk, p.pos.x - T.dir * 1.6, p.pos.z + inward * 0.8, faceBall(mk));
        void k;
      });
      outfieldO.forEach((q) => { q.ai.marking = false; });
      keepAway(O, r.x, r.z, 2.2);
      break;
    }
    case 'goalkick': {
      taker = T.gk || outfieldT[0];
      put(taker, r.x + T.dir * 0.0 - T.dir * 0.5, r.z, Math.atan2(T.dir, 0));
      // centre-backs split wide, full-backs push on
      T.on.forEach((p) => {
        if (p.off || p === taker) return;
        if (p.role === 'CB') put(p, T.x(0.13), Math.sign(T.z(T.slots[p.slot][2]) || 1) * 15, Math.atan2(T.dir, 0));
      });
      // the other side stays out of the penalty area
      for (const p of O.active()) {
        if (p.isGK) continue;
        if (O.inTheirBox(p.pos.x, p.pos.z)) p.pos.x = T.x(P.BOX_L / (2 * P.HALF_L) + 0.03);
      }
      break;
    }
    case 'corner': {
      const gx = T.goalX, s = Math.sign(r.z);
      const g = (u) => gx - T.dir * u;
      taker = outfieldT.slice().sort((a, c) => (c.d.att.pas + c.d.att.sho * 0.3) - (a.d.att.pas + a.d.att.sho * 0.3))[0];
      put(taker, r.x - Math.sign(r.x) * 0.5, r.z + s * 0.4, Math.atan2(-Math.sign(r.x), -s * 0.6));
      // attackers attack the box, the tallest at the far post
      const att = outfieldT.filter((p) => p !== taker).sort((a, c) => (c.d.height + c.d.att.phy / 300) - (a.d.height + a.d.att.phy / 300));
      const spots = [[6.5, -s * 2.8], [5.2, s * 2.4], [11, 0.5], [8.5, -s * 6], [16.5, s * 3], [17, -s * 6]];
      const boxers = att.slice(0, 6);
      boxers.forEach((p, k) => put(p, g(spots[k][0]) + (Math.random() - 0.5), spots[k][1] + (Math.random() - 0.5), faceBall(p)));
      att.slice(6).forEach((p, k) => put(p, T.x(0.5 + k * 0.03), (k - 1) * 12, faceBall(p)));
      // defenders: one on each post zone, the rest pick up a man
      const gkO = O.gk;
      if (gkO) put(gkO, gx - T.dir * 0.6, s * 0.4, faceBall(gkO));
      const defs = outfieldO.slice().sort((a, c) => (c.d.att.def + c.d.height * 20) - (a.d.att.def + a.d.height * 20));
      const used = new Set();
      boxers.forEach((p) => {
        const d = defs.find((q) => !used.has(q));
        if (!d) return;
        used.add(d);
        put(d, p.pos.x - T.dir * 0.9, p.pos.z * 0.92, faceBall(d));
      });
      const zonal = defs.filter((q) => !used.has(q));
      if (zonal[0]) { put(zonal[0], g(1.2), s * 3.2, faceBall(zonal[0])); used.add(zonal[0]); }
      if (zonal[1]) { put(zonal[1], g(5.8), s * 0.5, faceBall(zonal[1])); used.add(zonal[1]); }
      zonal.slice(2).forEach((q, k) => put(q, T.x(0.62), (k - 0.5) * 14, faceBall(q)));
      keepAway(O, r.x, r.z, P.CIRCLE);
      break;
    }
    case 'freekick': {
      const gx = T.goalX;
      const dGoal = hyp(gx - r.x, r.z);
      taker = outfieldT.slice().sort((a, c) => (c.d.att.sho * (dGoal < 32 ? 1 : 0.3) + c.d.att.pas) - (a.d.att.sho * (dGoal < 32 ? 1 : 0.3) + a.d.att.pas))[0];
      const back = Math.atan2(gx - r.x, -r.z);
      put(taker, r.x - Math.sin(back) * 0.9, r.z - Math.cos(back) * 0.9, back);
      const shooting = !r.indirect && dGoal < 32 && Math.abs(r.z) < 24 && T.dir * r.x > 0;
      r.shooting = shooting;
      if (shooting) {
        // the wall, 9.15 m away, covering the near-post half of the goal
        const n = dGoal < 21 ? 5 : dGoal < 27 ? 4 : 3;
        const nearZ = Math.sign(r.z || 1) * P.GOAL_HALF * 0.5 * (Math.abs(r.z) > 5 ? 1 : 0);
        const wa = Math.atan2(gx - r.x, nearZ - r.z);
        const wx = r.x + Math.sin(wa) * P.CIRCLE, wz = r.z + Math.cos(wa) * P.CIRCLE;
        const px = Math.cos(wa), pz = -Math.sin(wa);
        const wall = outfieldO.slice().sort((a, c) => hyp(a.pos.x - wx, a.pos.z - wz) - hyp(c.pos.x - wx, c.pos.z - wz)).slice(0, n);
        wall.forEach((p, k) => { const o = (k - (n - 1) / 2) * 0.62; put(p, wx + px * o, wz + pz * o, Math.atan2(r.x - wx, r.z - wz)); p.ai.wall = true; });
        r.wall = wall.map((p) => p.idx);
        const gkO = O.gk;
        if (gkO) put(gkO, gx - T.dir * 0.8, -Math.sign(r.z || 1) * 0.9, faceBall(gkO));
        // attackers in the box for the rebound
        outfieldT.filter((p) => p !== taker).slice(0, 4).forEach((p, k) => put(p, gx - T.dir * (12 + k * 1.5), (k - 1.5) * 4, faceBall(p)));
        outfieldO.filter((p) => !wall.includes(p)).forEach((q, k) => { if (k < 4) put(q, gx - T.dir * (10 + k), (k - 1.5) * 4.2, faceBall(q)); });
      }
      // nobody from the other side within 9.15 m; attackers onside
      keepAway(O, r.x, r.z, P.CIRCLE, []);
      for (const p of outfieldT) {
        if (p === taker) continue;
        const line = O.active().map((o) => T.dir * o.pos.x).sort((a, c) => c - a)[1] ?? P.HALF_L;
        if (T.dir * p.pos.x > line - 0.3 && T.dir * p.pos.x > 0) p.pos.x = T.dir * (line - 0.6);
      }
      break;
    }
    case 'penalty': {
      const gx = T.goalX;
      taker = outfieldT.slice().sort((a, c) => c.d.att.sho - a.d.att.sho)[0];
      const spotX = gx - T.dir * P.SPOT;
      r.x = spotX; r.z = 0;
      put(taker, spotX - T.dir * 1.6, -0.5, Math.atan2(T.dir, 0.25));
      const gkO = O.gk;
      if (gkO) put(gkO, gx - T.dir * 0.05, 0, Math.atan2(-T.dir, 0));
      // everyone else outside the area and the arc, behind the ball
      const rest = [...outfieldT, ...outfieldO].filter((p) => p !== taker);
      rest.forEach((p, k) => put(p, gx - T.dir * (P.BOX_L + 1.5 + (k % 2) * 2.2), (k - rest.length / 2) * 2.1, Math.atan2(T.dir, 0)));
      break;
    }
  }
  r.taker = taker;
  if (taker) { taker.vel.x = 0; taker.vel.z = 0; }
  // the restart taker's team-mates hold their spots; others hold theirs
  for (const p of m.players) { p.ai.hold = { x: p.pos.x, z: p.pos.z }; p.ai.t = 0.3 + Math.random() * 0.5; }
  r.delay = r.kind === 'kickoff' ? 1.1 : r.kind === 'throwin' ? 1.3 : r.kind === 'goalkick' ? 1.6 : r.kind === 'penalty' ? 1.8 : 2.0 + Math.random() * 0.8;
}

// During a restart: everyone holds, the computer's taker plays it after a moment
export function setpiece(m, dt) {
  const r = m.restart;
  for (const p of m.players) {
    if (p.off) continue;
    if (p.act && p.act.k === ACT.walkoff) { walkOff(m, p); continue; }
    if (p.human >= 0 && p !== r.taker) continue;
    if (p === r.taker) { p.wantSp = 0; continue; }
    const h = p.ai.hold || p.pos;
    go(p, h.x, h.z, 2);
    p.face = Math.atan2(m.ball.pos.x - p.pos.x, m.ball.pos.z - p.pos.z);
    void dt;
  }
  const t = r.taker;
  if (r.kind === 'penalty' && t) penaltyGuess(m, t.team.opp.gk, t);
  if (!t || t.act) return;
  if (Human.decides(m, t)) return;
  if (r.t >= r.delay) takeRestart(m);
}

export function takeRestart(m, forced = false) {
  const r = m.restart, t = r.taker;
  if (!t || t.act) return;
  const T = t.team;
  const mates = T.active().filter((q) => q !== t);
  switch (r.kind) {
    case 'kickoff': {
      const back = mates.filter((q) => T.u(q.pos.x) < 0.48 && T.u(q.pos.x) > 0.3).sort((a, c) => dist(a.pos, t.pos) - dist(c.pos, t.pos))[0] || mates[0];
      m.takeKick('pass', { target: back, power: 0.25 });
      break;
    }
    case 'throwin': {
      let best = null, bv = -Infinity;
      for (const q of mates) { const d = dist(q.pos, t.pos); if (d > 20) continue; const v = openness(m, q) - d * 0.15; if (v > bv) { bv = v; best = q; } }
      if (best) m.takeKick('throwin', { target: best, power: 0.4 });
      else m.takeKick('throwin', { to: { x: t.pos.x + T.dir * 15, z: t.pos.z * 0.7 }, long: true });
      break;
    }
    case 'goalkick': {
      const cb = mates.filter((q) => q.role === 'CB' && openness(m, q) > 9)[0];
      if (cb && Math.random() < 0.65) m.takeKick('pass', { target: cb, power: 0.35 });
      else {
        const fw = mates.filter((q) => ['ST', 'LW', 'RW', 'CAM', 'LM', 'RM'].includes(q.role)).sort(() => Math.random() - 0.5)[0];
        m.takeKick('gkkick', { to: fw ? { x: fw.pos.x, z: fw.pos.z } : { x: T.x(0.6), z: 0 }, target: fw });
      }
      break;
    }
    case 'corner': {
      const box = mates.filter((q) => T.inTheirBox(q.pos.x, q.pos.z));
      if (!box.length || Math.random() < 0.12) {
        const short = mates.sort((a, c) => dist(a.pos, t.pos) - dist(c.pos, t.pos))[0];
        m.takeKick('pass', { target: short, power: 0.3 });
      } else {
        const tgt = box.sort((a, c) => (c.d.height + openness(m, c) * 0.05) - (a.d.height + openness(m, a) * 0.05))[0];
        m.takeKick('cross', { target: tgt, to: { x: tgt.pos.x, z: tgt.pos.z } });
      }
      break;
    }
    case 'freekick': {
      if (r.shooting && (t.d.att.sho > 66 || Math.random() < 0.4) && !forced) {
        const gk = T.opp.gk;
        const far = -Math.sign(r.z || (gk ? -gk.pos.z : 1) || 1);
        m.takeKick('finesse', { aim: { z: far * (P.GOAL_HALF - 0.6), y: 1.6 + Math.random() * 0.5 }, power: 0.72 + Math.random() * 0.12, curl: true, to: { x: T.goalX, z: far * 2 } });
      } else if (T.u(r.x) > 0.68 && Math.abs(r.z) > 12) {
        const box = mates.filter((q) => T.inTheirBox(q.pos.x, q.pos.z));
        const tgt = box.sort((a, c) => c.d.height - a.d.height)[0];
        if (tgt) m.takeKick('cross', { target: tgt, to: { x: tgt.pos.x, z: tgt.pos.z } });
        else m.takeKick('pass', { target: mates[0], power: 0.4 });
      } else {
        let best = null, bv = -Infinity;
        for (const q of mates) { const d = dist(q.pos, t.pos); if (d < 6 || d > 35) continue; const v = openness(m, q) + (T.u(q.pos.x) - T.u(t.pos.x)) * 10 - d * 0.05; if (v > bv) { bv = v; best = q; } }
        if (best) m.takeKick('pass', { target: best, power: 0.4 });
        else m.takeKick('lob', { to: { x: t.pos.x + T.dir * 30, z: t.pos.z * 0.5 } });
      }
      break;
    }
    case 'penalty': {
      const side = Math.random() < 0.5 ? -1 : 1;
      const z = side * (P.GOAL_HALF - 0.5 - Math.random() * 0.7) * (Math.random() < 0.12 ? 0 : 1);
      const y = Math.random() < 0.55 ? 0.35 : 1.3 + Math.random() * 0.7;
      m.takeKick('penalty', { aim: { z, y }, power: 0.68 + Math.random() * 0.15, to: { x: T.goalX, z } });
      break;
    }
  }
}

// Shoot-out: the computer's kicker shoots after a moment; the computer's keeper guesses a side as he strikes
export function shootoutAim(m) {
  const S = m.shootout, k = S.kicker;
  const gk = m.teams[1 - S.side].gk;
  if (!k.act && !Human.decides(m, k) && m.restart.t > 1.6) takeRestart(m);
  penaltyGuess(m, gk, k);
}
// The computer's keeper picks a side as the penalty is struck
export function penaltyGuess(m, gk, k) {
  if (gk && !gk.act && k.act && k.act.at != null && k.act.t > k.act.at - 0.12 && !Human.decides(m, gk)) {
    const guess = Math.random();
    const side = guess < 0.42 ? -1 : guess < 0.84 ? 1 : 0;
    const read = k.act.data && k.act.data.aim ? k.act.data.aim : { z: 0, y: 0.5 };
    // a good keeper reads the kicker's body now and then
    const rq = (gk.d.gk ? gk.d.gk.ref : 60) / 99;
    const z = Math.random() < 0.2 + rq * 0.2 ? Math.sign(read.z) * 2.4 : side * 2.4;
    if (z) m.dive(gk, gk.pos.x - 0.2, z, read.y, 0.02);
  }
}
void wrapA; void lerp;
