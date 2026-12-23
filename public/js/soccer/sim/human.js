// The human controls. Each human "slot" (this device, or a player online) controls one player at a time on its side.
// Input packets: { mx, mz } a world-space stick (the client turns its stick by the camera before sending),
// b: buttons held (bits from BTN), t: buttons tapped since the last packet (so quick taps are never lost).
//
// Attack:  pass (hold for power), through ball, lob / cross, shoot (hold for power), finesse + shoot = curler,
//          jockey + shoot = chip, sprint, skill move (with the stick), jockey with the ball = shield.
// Defence: hold pass = contain, lob = tackle, shoot = sliding tackle, switch = change player, finesse = team-mate
//          contain, through = keeper rushes out, jockey = jockey.
import { P, clamp, hyp, dist, angTo, wrapA, BTN, lerp } from './core.js';
import { ACT } from './player.js';
import { possession, headerJump, timeToBall, meetBall, chase } from './ai.js';

const R = P.BALL_R;
// How much the game helps the humans (as the big football games do): 2 easy (the default), 1 assisted, 0 manual.
//   easy:     runs onto passes and loose balls by himself, tracks the carrier goal-side, picks the right team-mate
//   assisted: runs onto passes, a pull toward loose balls, tackles that go for the ball, smart switching
//   manual:   none of that
export const assistOf = (m) => (m.o.assist == null ? 2 : m.o.assist);

export function join(m, slot, side, lockId) {
  const h = { slot, side, player: null, lockTo: lockId ?? null, prev: 0, held: 0, pressed: 0, released: 0, mx: 0, mz: 0, charge: null, switchT: 0, autoT: 0 };
  m.hum[slot] = h;
  if (h.lockTo != null) h.player = m.teams[side].on.find((p) => p.d.id === h.lockTo) || null;
  if (h.player) h.player.human = slot;
  return h;
}
export function leave(m, slot) {
  const h = m.hum[slot];
  if (!h) return;
  if (h.player) h.player.human = -1;
  delete m.hum[slot];
}

export function read(m, inputs) {
  for (const h of Object.values(m.hum)) {
    const i = inputs[h.slot];
    const held = i ? (i.b | 0) : 0, taps = i ? (i.t | 0) : 0;
    h.pressed = (held & ~h.prev) | (taps & ~h.prev);
    h.released = (h.prev & ~held) | (taps & ~held & ~h.prev);
    h.held = held;
    h.prev = held;
    let mx = i ? +i.mx || 0 : 0, mz = i ? +i.mz || 0 : 0;
    if (!Number.isFinite(mx)) mx = 0;
    if (!Number.isFinite(mz)) mz = 0;
    const l = hyp(mx, mz);
    if (l > 1) { mx /= l; mz /= l; }
    h.mx = mx; h.mz = mz;
  }
}
const down = (h, b) => (h.held & b) !== 0;
const pressed = (h, b) => (h.pressed & b) !== 0;
const released = (h, b) => (h.released & b) !== 0;

// Give a human control of a player (taking it from any other human on the same side)
function take(m, h, p) {
  if (h.player === p) return;
  if (h.player && h.player.human === h.slot) { h.player.human = -1; h.player.jockey = false; h.player.shield = false; }
  if (p) {
    for (const o of Object.values(m.hum)) if (o !== h && o.player === p) return;   // a team-mate (online) has him
    p.human = h.slot;
    p.ai.plan = null;
  }
  h.player = p;
  h.charge = null;
  h.switchT = m.time;
}

// The best player for this human to have right now
function bestPlayer(m, h, exclude = null) {
  const t = m.teams[h.side], b = m.ball;
  const target = b.owner ? b.owner.pos : b.pos;
  const loose = !b.owner && !b.held && assistOf(m) > 0;
  let best = null, bv = Infinity;
  for (const p of t.on) {
    if (p.off || p === exclude || p.isGK) continue;
    if (Object.values(m.hum).some((o) => o !== h && o.player === p)) continue;
    // a loose or moving ball: whoever gets there first (in metres at his speed), not just whoever is nearest now
    let v = loose ? timeToBall(m, p) * 7 : dist(p.pos, target);
    // defending: prefer someone between the ball and our goal
    if (b.owner && b.owner.team !== t) v += Math.sign(t.ownX - target.x) === Math.sign(p.pos.x - target.x) ? -3 : 3;
    if (v < bv) { bv = v; best = p; }
  }
  return best;
}

export function passMade(m, passer, target) {
  for (const h of Object.values(m.hum)) {
    if (h.player === passer && h.lockTo == null && m.o.autoSwitch !== false) take(m, h, target);
  }
}

export function restartBegins(m) {
  const r = m.restart;
  if (r) r.aim = r.kind === 'penalty' || r.shooting ? { z: 0, y: r.kind === 'penalty' ? 0.8 : 1.6 } : null;
  for (const h of Object.values(m.hum)) {
    h.charge = null;
    if (!r) continue;
    if (h.lockTo != null) { const p = m.teams[h.side].on.find((q) => q.d.id === h.lockTo && !q.off); if (p) take(m, h, p); continue; }
    if (r.side === h.side && r.taker) take(m, h, r.taker);
    else if (r.kind === 'penalty' && r.side !== h.side) { const gk = m.teams[h.side].gk; if (gk) take(m, h, gk); }
    else { const p = bestPlayer(m, h); if (p) take(m, h, p); }
  }
}

// ---------- Every step ----------
export function update(m, dt) {
  for (const h of Object.values(m.hum)) {
    if (m.state === 'setpiece') { restartControl(m, h, dt); continue; }
    if (m.state === 'shootout') { shootoutControl(m, h, dt); continue; }
    if (m.state !== 'play') continue;
    control(m, h, dt);
  }
}

function control(m, h, dt) {
  const t = m.teams[h.side], b = m.ball;
  let p = h.player;
  if (h.lockTo != null) {
    if (!p || p.off || p.d.id !== h.lockTo) { p = t.on.find((q) => q.d.id === h.lockTo && !q.off) || null; if (p) take(m, h, p); else { h.player = null; return; } }
  } else {
    if (!p || p.off || p.leaving || (p.isGK && b.held !== p && b.owner !== p)) { p = bestPlayer(m, h); take(m, h, p); }
    autoSwitch(m, h, t, dt);
    p = h.player;
  }
  if (!p) return;
  // the keeper has it in his hands: the buttons choose where he throws or kicks it
  if (b.held && b.held.team === t && b.held !== p) keeperHands(m, h, b.held);
  if (b.held === p) { keeperHands(m, h, p); p.wantSp = 0; return; }
  const mag = hyp(h.mx, h.mz);
  if (!p.busy) {
    if (mag > 0.12) { p.want.x = h.mx / mag; p.want.z = h.mz / mag; p.wantSp = clamp(mag * 1.1, 0, 1) * p.top; }
    else p.wantSp = 0;
  }
  p.sprint = down(h, BTN.sprint) && mag > 0.3;
  p.face = null;
  p.jockey = false; p.shield = false;
  if (b.owner === p) withBall(m, h, p, dt, mag);
  else withoutBall(m, h, p, dt, mag);
}

function autoSwitch(m, h, t, dt) {
  const b = m.ball, p = h.player;
  h.autoT -= dt;
  if (m.o.autoSwitch === false) { if (pressed(h, BTN.switch)) manualSwitch(m, h); return; }
  if (pressed(h, BTN.switch)) { manualSwitch(m, h); return; }
  // a team-mate has the ball: control him
  if (b.owner && b.owner.team === t && b.owner !== p && !Object.values(m.hum).some((o) => o !== h && o.player === b.owner)) { take(m, h, b.owner); return; }
  if (h.autoT > 0 || m.time - h.switchT < 0.8) return;
  const poss = possession(m);
  const target = b.owner ? b.owner.pos : b.pos;
  const myD = p ? dist(p.pos, target) : 99;
  // lost the ball, or a loose ball: switch to whoever is much closer
  if (poss !== t.side && !(p && p.busy)) {
    const as = assistOf(m);
    if (as > 0 && poss === -1 && !b.held && !h.charge) {
      // a loose ball: whoever gets to it first, if that is clearly someone else
      const best = bestPlayer(m, h);
      if (best && best !== p && timeToBall(m, best) < timeToBall(m, p) - 0.45) { take(m, h, best); h.autoT = 0.5; }
      return;
    }
    if (as > 0 && b.owner && !h.charge) {
      // defending: the player goal-side and nearest the carrier, once ours is left behind or out of it
      const best = bestPlayer(m, h);
      const beaten = p && Math.sign(t.ownX - target.x) !== Math.sign(p.pos.x - target.x) && Math.abs(p.pos.x - target.x) > 2;
      const gap = beaten ? 2.5 : as > 1 ? 4.5 : 6;
      if (best && best !== p && dist(best.pos, target) < myD - gap) { take(m, h, best); h.autoT = 0.7; }
      return;
    }
    const best = bestPlayer(m, h);
    if (best && best !== p && dist(best.pos, target) < myD - (poss === -1 ? 5 : 7) && !(h.charge)) { take(m, h, best); h.autoT = 0.6; }
  }
}
function manualSwitch(m, h) {
  const t = m.teams[h.side], cur = h.player;
  const mag = hyp(h.mx, h.mz);
  let best = null;
  if (mag > 0.4 && cur) {
    // the team-mate in the direction the stick points
    let bv = Infinity;
    for (const q of t.on) {
      if (q === cur || q.off || q.isGK) continue;
      const dx = q.pos.x - cur.pos.x, dz = q.pos.z - cur.pos.z, d = hyp(dx, dz) || 1;
      const ang = Math.acos(clamp((dx * h.mx + dz * h.mz) / (d * mag), -1, 1));
      if (ang > 0.9) continue;
      const v = ang * 18 + d;
      if (v < bv) { bv = v; best = q; }
    }
  }
  if (!best) best = bestPlayer(m, h, cur);
  if (best) take(m, h, best);
}

// ---------- With the ball ----------
function withBall(m, h, p, dt, mag) {
  const t = p.team;
  // shield: jockey held with the ball
  if (down(h, BTN.jockey) && !h.charge) { p.shield = true; if (mag < 0.12) p.wantSp = 0; }
  // skill moves
  if (pressed(h, BTN.skill) && !p.act) {
    const fx = Math.sin(p.facing), fz = Math.cos(p.facing);
    const fwd = mag > 0.3 ? (h.mx * fx + h.mz * fz) / mag : 1;
    const lat = mag > 0.3 ? (h.mx * -fz + h.mz * fx) / mag : 0;
    let type = 1, side = lat >= 0 ? 1 : -1;
    if (down(h, BTN.jockey)) type = 5;
    else if (down(h, BTN.sprint)) type = 4;
    else if (fwd < -0.5) type = 3;
    else if (Math.abs(lat) > 0.6) type = 2;
    else side = (p.ai.lastFeint = -(p.ai.lastFeint || 1));
    startSkill(m, p, type, side);
    return;
  }
  chargeAndKick(m, h, p, dt, mag, t);
}

// Hold a kick button to fill the power bar; let go to kick
function chargeAndKick(m, h, p, dt, mag, t) {
  const KEYS = [['shoot', BTN.shoot], ['pass', BTN.pass], ['through', BTN.through], ['lob', BTN.lob]];
  if (!h.charge) {
    for (const [k, bit] of KEYS) if (pressed(h, bit)) { h.charge = { k, v: 0, finesse: false, chip: false }; break; }
  }
  const c = h.charge;
  if (!c) return;
  const bit = KEYS.find((x) => x[0] === c.k)[1];
  const fill = c.k === 'shoot' ? 1.05 : c.k === 'lob' ? 0.9 : 0.75;
  c.v = Math.min(1, c.v + dt / fill);
  if (down(h, BTN.finesse)) c.finesse = true;
  if (down(h, BTN.jockey) && c.k === 'shoot') c.chip = true;
  if (down(h, bit) && c.v < 1) return;
  if (down(h, bit) && c.k !== 'shoot') return;          // passes wait for the release; a full shot bar fires
  h.charge = null;
  if (p.busy) return;
  const dir = mag > 0.2 ? { x: h.mx / mag, z: h.mz / mag } : { x: Math.sin(p.facing), z: Math.cos(p.facing) };
  doKick(m, p, c, dir, mag > 0.2);
}

// The kick: who or where it goes to
function doKick(m, p, c, dir, aimed) {
  const t = p.team;
  if (c.k === 'shoot') {
    const aim = shotAim(m, p, dir, aimed, c);
    m.kick(p, c.chip ? 'chip' : c.finesse ? 'finesse' : 'shot', { aim, power: c.v, to: { x: t.goalX, z: aim.z } });
    return;
  }
  const lofted = c.k === 'lob';
  const through = c.k === 'through';
  const u = t.u(p.pos.x), av = Math.abs(t.v(p.pos.z));
  const crossing = lofted && u > 0.74 && av > 0.38;
  const q = pickTarget(m, p, dir, through ? 'through' : lofted ? 'lob' : 'pass', crossing);
  if (crossing) {
    const to = q ? { x: q.pos.x, z: q.pos.z } : { x: t.goalX - t.dir * 9, z: 0 };
    m.kick(p, 'cross', { target: q, to, power: c.v });
    return;
  }
  if (lofted) {
    if (q) m.kick(p, 'lob', { target: q, to: { x: q.pos.x, z: q.pos.z }, power: c.v });
    else { const d = 14 + c.v * 34; m.kick(p, 'lob', { to: { x: p.pos.x + dir.x * d, z: p.pos.z + dir.z * d }, power: c.v }); }
    return;
  }
  if (q) {
    const run = through ? runDir(t, q) : null;
    m.kick(p, through ? 'through' : 'pass', { target: q, power: c.v, run });
  } else {
    // into space: as far as the power says
    const d = (through ? 10 : 6) + c.v * 26;
    m.kick(p, through ? 'through' : 'pass', { to: { x: p.pos.x + dir.x * d, z: p.pos.z + dir.z * d }, power: c.v });
  }
}
function runDir(t, q) {
  const sp = q.speed;
  if (sp > 2) return { x: q.vel.x / sp, z: q.vel.z / sp };
  const ax = t.goalX - q.pos.x, az = -q.pos.z * 0.4, l = hyp(ax, az) || 1;
  return { x: ax / l, z: az / l };
}
// Pass assist: the team-mate nearest the line of the stick
function pickTarget(m, p, dir, kind, crossing) {
  const t = p.team;
  let best = null, bv = Infinity;
  const as = assistOf(m);
  const cone = (kind === 'lob' ? 0.85 : 0.7) + (as > 1 ? 0.45 : as > 0 ? 0.2 : 0);
  for (const q of t.on) {
    if (q === p || q.off) continue;
    if (q.isGK && kind !== 'pass') continue;
    const dx = q.pos.x - p.pos.x, dz = q.pos.z - p.pos.z, d = hyp(dx, dz);
    if (d < 3 || d > (kind === 'lob' ? 60 : 45)) continue;
    if (crossing && !t.inTheirBox(q.pos.x, q.pos.z)) continue;
    const ang = Math.acos(clamp((dx * dir.x + dz * dir.z) / d, -1, 1));
    if (ang > cone && !crossing) continue;
    let v = ang * 22 + d * (kind === 'lob' ? 0.2 : 0.42) - (kind === 'through' && t.u(q.pos.x) > t.u(p.pos.x) ? 3 : 0);
    // the assist steers away from team-mates with an opponent standing in the way
    if (as > 0) v += laneBlocked(t, p.pos, q.pos) * (as > 1 ? 9 : 5);
    if (v < bv) { bv = v; best = q; }
  }
  return best;
}
// How shut a passing lane is: opponents near the line between two points (0 open, 1 or more blocked)
function laneBlocked(t, a, b) {
  const dx = b.x - a.x, dz = b.z - a.z, L2 = dx * dx + dz * dz || 1;
  let k = 0;
  for (const o of t.opp.on) {
    if (o.off) continue;
    const u = ((o.pos.x - a.x) * dx + (o.pos.z - a.z) * dz) / L2;
    if (u < 0.08 || u > 0.95) continue;
    const ox = a.x + dx * u - o.pos.x, oz = a.z + dz * u - o.pos.z;
    const off = hyp(ox, oz);
    if (off < 1.6) k += 1 - off / 1.6;
  }
  return k;
}
// Where in the goal a shot goes: the stick picks the side, the power the height; no stick: the far post
function shotAim(m, p, dir, aimed, c) {
  const t = p.team, gx = t.goalX;
  const gdx = gx - p.pos.x, gdz = -p.pos.z, gl = hyp(gdx, gdz) || 1;
  const fx = gdx / gl, fz = gdz / gl;
  const rx = -fz, rz = fx;                         // "right" as he looks at the goal
  let lat;
  if (aimed) lat = clamp((dir.x * rx + dir.z * rz) * 1.7, -1, 1);
  else {
    // far post, or away from the keeper when central
    const gk = t.opp.gk;
    const zFar = Math.abs(p.pos.z) > 4 ? -Math.sign(p.pos.z) : gk ? -Math.sign(gk.pos.z || 1) : 1;
    lat = zFar * Math.sign(rz || 1) * 0.75;
  }
  const z = clamp(lat * Math.sign(rz || 1) * (P.GOAL_HALF - 0.45), -P.GOAL_HALF + 0.3, P.GOAL_HALF - 0.3);
  let y = 0.25 + c.v * 1.05;
  if (c.finesse) y = 0.7 + c.v * 0.7;
  return { z, y };
}

// A first-time kick (asked for as the ball came): played the moment it arrives
export function firstTime(m, p, q) {
  const h = m.hum[p.human];
  const dir = h && hyp(h.mx, h.mz) > 0.2 ? { x: h.mx / hyp(h.mx, h.mz), z: h.mz / hyp(h.mx, h.mz) } : { x: Math.sin(p.facing), z: Math.cos(p.facing) };
  const c = { k: q.k, v: q.v ?? 0.6, finesse: !!q.finesse, chip: false };
  if (c.k === 'shoot') {
    const aim = shotAim(m, p, dir, h && hyp(h.mx, h.mz) > 0.2, c);
    const a = m.kick(p, 'volley', { aim, power: c.v, to: { x: p.team.goalX, z: aim.z } });
    a.at = 0.06; a.kind = m.ball.pos.y > 0.4 ? 'volley' : 'shot';
    if (a.kind === 'shot') { a.k = ACT.shot; }
    return;
  }
  doKick(m, p, c, dir, !!h && hyp(h.mx, h.mz) > 0.2);
  if (p.act) p.act.at = Math.min(p.act.at, 0.07);
}

// ---------- Without the ball ----------
function withoutBall(m, h, p, dt, mag) {
  const t = p.team, b = m.ball;
  const car = b.owner;
  const theirs = car && car.team !== t;
  // a ball on its way to him: hold a kick button to play it first time
  const coming = !b.owner && !b.held && m.lastKick && m.lastKick.p.team === t && m.lastKick.target === p && m.time - m.lastKick.t < 3;
  if (coming || (!b.owner && !b.held && dist(p.pos, b.pos) < 6)) {
    const KEYS = [['shoot', BTN.shoot], ['pass', BTN.pass], ['through', BTN.through], ['lob', BTN.lob]];
    if (!h.charge) for (const [k, bit] of KEYS) if (pressed(h, bit)) { h.charge = { k, v: 0, early: true }; break; }
    if (h.charge && h.charge.early) {
      const c = h.charge, bit = KEYS.find((x) => x[0] === c.k)[1];
      c.v = Math.min(1, c.v + dt / (c.k === 'shoot' ? 1.05 : 0.8));
      if (down(h, BTN.finesse)) c.finesse = true;
      if (!down(h, bit) || c.v >= 1) { p.queued = { k: c.k, v: c.v, finesse: c.finesse }; p.queuedT = m.time; h.charge = null; }
    }
    if (p.queued && m.time - p.queuedT > 1.6) p.queued = null;
    // a high ball coming to him: jump for it
    if (b.pos.y > 1.5) headerJump(m, p);
    if (coming && mag < 0.12 && !p.busy) {
      // the stick left alone: he runs to meet the pass (assisted), or waits for it facing the ball (manual)
      if (assistOf(m) > 0) meetBall(m, p);
      else p.face = Math.atan2(b.pos.x - p.pos.x, b.pos.z - p.pos.z);
    }
  } else if (h.charge && h.charge.early) h.charge = null;
  // a loose ball (nobody's, not a pass to a team-mate): the stick roughly at it pulls him onto it; on easy he goes by himself
  const as = assistOf(m);
  // (an opponent's pass on its way: the stick toward it steers him into its path, to cut it out)
  const poss0 = possession(m);
  if (as > 0 && !coming && !b.owner && !b.held && !p.busy && poss0 !== t.side) {
    const d = dist(p.pos, b.pos);
    const toB = Math.atan2(b.pos.x - p.pos.x, b.pos.z - p.pos.z);
    const stickAt = mag > 0.3 && Math.cos(Math.atan2(h.mx, h.mz) - toB) > 0.6;
    if (d < 28 && (stickAt || (as > 1 && mag < 0.12 && poss0 === -1))) {
      const sp = p.wantSp;
      chase(m, p);
      if (stickAt) p.wantSp = Math.max(sp, p.wantSp * 0.9);
    }
  }
  if (!theirs) {
    // on the ball's team but without it: call for a pass (career) or a through ball
    if (h.lockTo != null && car && car.team === t) {
      if (pressed(h, BTN.pass)) { car.ai.callFrom = p; car.ai.callT = m.time; car.ai.callKind = 'pass'; car.ai.decideT = 0; }
      if (pressed(h, BTN.through)) { car.ai.callFrom = p; car.ai.callT = m.time; car.ai.callKind = 'through'; car.ai.decideT = 0; }
    }
    return;
  }
  // ---- defending ----
  const gk = t.gk;
  if (gk) gk.ai.rush = down(h, BTN.through);
  // team-mate contain: the nearest other player presses too
  const mate = t.cover && t.cover !== p ? t.cover : null;
  for (const q of t.on) q.ai.contain = false;
  if (down(h, BTN.finesse) && mate) mate.ai.contain = true;
  const dCar = dist(p.pos, car.pos);
  // easy: with the stick left alone he gets goal-side of the carrier and stays with them (the contain button's job)
  const autoTrack = as > 1 && mag < 0.12 && dCar < 16 && !down(h, BTN.pass);
  if (autoTrack && !p.busy) {
    const gx = t.ownX;
    const gdx = gx - car.pos.x, gdz = -car.pos.z * 0.5, gd = hyp(gdx, gdz) || 1;
    const tx = car.pos.x + gdx / gd * 1.6 + car.vel.x * 0.25, tz = car.pos.z + gdz / gd * 1.6 + car.vel.z * 0.25;
    const dx = tx - p.pos.x, dz = tz - p.pos.z, d = hyp(dx, dz);
    if (d > 0.25) { p.want.x = dx / d; p.want.z = dz / d; p.wantSp = Math.min(p.top * 0.92, d * 3); }
    else p.wantSp = 0;
    if (dCar < 3) { p.jockey = true; p.face = angTo(p.pos, car.pos); }
  }
  if (down(h, BTN.jockey) || (down(h, BTN.pass) && dCar < 2.6)) {
    p.jockey = true;
    p.face = angTo(p.pos, car.pos);
  }
  // contain: run to the goal side of the carrier and stay with him
  if (down(h, BTN.pass) && !p.busy) {
    const gx = t.ownX;
    const gdx = gx - car.pos.x, gdz = -car.pos.z * 0.5, gd = hyp(gdx, gdz) || 1;
    const tx = car.pos.x + gdx / gd * 1.3 + car.vel.x * 0.2, tz = car.pos.z + gdz / gd * 1.3 + car.vel.z * 0.2;
    const dx = tx - p.pos.x, dz = tz - p.pos.z, d = hyp(dx, dz);
    if (d > 0.2) { p.want.x = dx / d; p.want.z = dz / d; p.wantSp = Math.min(p.top, d * 3); }
    else p.wantSp = 0;
    if (mag > 0.5 && dCar > 4) { p.want.x = h.mx / mag; p.want.z = h.mz / mag; p.wantSp = p.top; }
  }
  // tackles (assisted: the tackler lunges at where the ball will be, if it is within reach)
  if (pressed(h, BTN.lob) && !p.busy) {
    const lead = 0.16;
    const bx = b.pos.x + car.vel.x * lead, bz = b.pos.z + car.vel.z * lead;
    m.tackle(p, true, Math.atan2(bx - p.pos.x, bz - p.pos.z));
    if (as > 0 && hyp(bx - p.pos.x, bz - p.pos.z) < (as > 1 ? 3.4 : 2.8)) {
      const dx = bx - p.pos.x, dz = bz - p.pos.z, d = hyp(dx, dz) || 1;
      p.want.x = dx / d; p.want.z = dz / d; p.wantSp = 4.5;
      if (p.act) p.act.assist = as;
    }
  }
  if (pressed(h, BTN.shoot) && !p.busy) {
    const dir = mag > 0.3 ? Math.atan2(h.mx, h.mz) : Math.atan2(b.pos.x - p.pos.x, b.pos.z - p.pos.z);
    m.tackle(p, false, dir);
  }
}

// The keeper's throw or kick, aimed with the stick
function keeperHands(m, h, gk) {
  if ((gk.holdT || 0) < 0.6) return;
  const mag = hyp(h.mx, h.mz);
  const dir = mag > 0.2 ? { x: h.mx / mag, z: h.mz / mag } : { x: gk.team.dir, z: 0 };
  if (pressed(h, BTN.pass) || pressed(h, BTN.through)) {
    const q = pickTarget(m, gk, dir, 'pass');
    if (q) m.kick(gk, 'gkthrow', { target: q, power: 0.5 });
  } else if (pressed(h, BTN.lob) || pressed(h, BTN.shoot)) {
    const q = pickTarget(m, gk, dir, 'lob');
    m.kick(gk, 'gkkick', { target: q, to: q ? { x: q.pos.x, z: q.pos.z } : { x: gk.pos.x + dir.x * 50, z: gk.pos.z + dir.z * 50 } });
  }
}

// ---------- Restarts ----------
function restartControl(m, h, dt) {
  const r = m.restart, t = m.teams[h.side];
  const p = h.player;
  if (!r) return;
  const mag = hyp(h.mx, h.mz);
  // defending a penalty: the keeper dives where the stick points when a button is pressed
  if (r.kind === 'penalty' && r.side !== h.side) { if (controls(h, t.gk)) keeperPenalty(m, h); return; }
  if (r.side !== h.side || !p || p !== r.taker) {
    // not taking it: move a little, or switch
    if (p && !p.busy && h.lockTo == null) { if (pressed(h, BTN.switch)) manualSwitch(m, h); }
    if (p && p !== r.taker) { if (mag > 0.12) { p.want.x = h.mx / mag; p.want.z = h.mz / mag; p.wantSp = mag * 3; } else p.wantSp = 0; }
    return;
  }
  if (p.act) return;
  if (r.t < 0.4) return;
  // aiming at goal (penalties, free kicks in range): the stick moves the target in the goal
  if (r.aim) {
    const gx = t.goalX;
    const fx = Math.sign(gx - p.pos.x);
    r.aim.z = clamp(r.aim.z + h.mz * dt * 3.2, -P.GOAL_HALF + 0.25, P.GOAL_HALF - 0.25);
    r.aim.y = clamp(r.aim.y + h.mx * fx * dt * 2.2, 0.15, P.GOAL_H - 0.15);
  } else if (mag > 0.2) r.dir = { x: h.mx / mag, z: h.mz / mag };
  const dir = r.dir || defaultDir(m, r, t);
  // power bar
  const KEYS = [['shoot', BTN.shoot], ['pass', BTN.pass], ['through', BTN.through], ['lob', BTN.lob]];
  if (!h.charge) for (const [k, bit] of KEYS) if (pressed(h, bit)) { h.charge = { k, v: 0, finesse: false }; break; }
  const c = h.charge;
  if (!c) return;
  const bit = KEYS.find((x) => x[0] === c.k)[1];
  c.v = Math.min(1, c.v + dt / (c.k === 'shoot' ? 1.05 : 0.85));
  r.power = c.v;
  if (down(h, BTN.finesse)) c.finesse = true;
  if (down(h, bit) && c.v < 1) return;
  h.charge = null; r.power = 0;
  const v = c.v;
  if (r.kind === 'penalty' || (r.aim && c.k === 'shoot')) {
    const kind = r.kind === 'penalty' ? 'penalty' : 'finesse';
    const aim = r.aim || { z: 0, y: 0.8 };
    m.takeKick(kind, { aim: { z: aim.z, y: aim.y }, power: v, curl: c.finesse || r.kind === 'freekick', to: { x: t.goalX, z: aim.z } });
    return;
  }
  if (r.aim) r.dir = r.dir || defaultDir(m, r, t);
  if (r.kind === 'throwin') {
    const q = pickTarget(m, p, dir, 'pass');
    if (c.k === 'lob' || !q) m.takeKick('throwin', { to: q ? { x: q.pos.x, z: q.pos.z } : { x: p.pos.x + dir.x * (10 + v * 14), z: p.pos.z + dir.z * (10 + v * 14) }, long: true, target: q });
    else m.takeKick('throwin', { target: q, power: v });
    return;
  }
  if (r.kind === 'corner' && c.k === 'lob') {
    // cross into the box where the stick points (the penalty spot by default)
    const gx = t.goalX;
    let to = { x: gx - t.dir * 8, z: 0 };
    if (r.dir) to = { x: gx - t.dir * clamp(7 + (r.dir.x * -t.dir) * 6, 3, 15), z: clamp(r.dir.z * 9, -9, 9) };
    const q = t.active().filter((q2) => q2 !== p && t.inTheirBox(q2.pos.x, q2.pos.z)).sort((a, b) => dist(a.pos, to) - dist(b.pos, to))[0];
    m.takeKick('cross', { to: q && dist(q.pos, to) < 5 ? { x: q.pos.x, z: q.pos.z } : to, target: q, power: v });
    return;
  }
  const kind = c.k === 'lob' ? (r.kind === 'goalkick' ? 'gkkick' : 'lob') : c.k === 'through' ? 'through' : 'pass';
  const q = pickTarget(m, p, dir, kind === 'gkkick' ? 'lob' : kind === 'lob' ? 'lob' : kind);
  if (q) m.takeKick(kind, { target: q, to: kind === 'lob' || kind === 'gkkick' ? { x: q.pos.x, z: q.pos.z } : undefined, power: v, run: kind === 'through' ? runDir(t, q) : null });
  else { const d = 10 + v * (kind === 'lob' || kind === 'gkkick' ? 40 : 22); m.takeKick(kind, { to: { x: p.pos.x + dir.x * d, z: p.pos.z + dir.z * d }, power: v }); }
}
function defaultDir(m, r, t) {
  if (r.kind === 'throwin') return { x: t.dir * 0.5, z: -Math.sign(r.z) * 0.86 };
  if (r.kind === 'corner') return { x: -Math.sign(r.x), z: -Math.sign(r.z) * 0.4 };
  return { x: t.dir, z: 0 };
}
function keeperPenalty(m, h) {
  const t = m.teams[h.side], gk = t.gk;
  if (!gk || gk.act) return;
  if (h.player !== gk) take(m, h, gk);
  const any = pressed(h, BTN.shoot) || pressed(h, BTN.pass) || pressed(h, BTN.lob) || pressed(h, BTN.through);
  if (!any) return;
  // left/right with the stick across the goal, high with the stick toward the kicker... a straight press stays in the middle
  const z = Math.abs(h.mz) > 0.3 ? Math.sign(h.mz) * 2.6 : 0;
  const y = Math.abs(h.mx) > 0.4 ? (Math.sign(h.mx) === -Math.sign(t.ownX) ? 1.9 : 0.3) : 0.7;
  if (z) m.dive(gk, gk.pos.x - Math.sign(gk.pos.x) * 0.2, z, y, 0);
  else { gk.start(ACT.save); gk.act.busy = true; }
}
function shootoutControl(m, h, dt) {
  const S = m.shootout;
  if (!S || S.phase !== 'aim') return;
  if (S.side === h.side) {
    if (!controls(h, S.kicker)) return;                     // (career) a team-mate's kick: the computer takes it
    if (h.player !== S.kicker) take(m, h, S.kicker);
    restartControl(m, h, dt);
  } else if (controls(h, m.teams[h.side].gk)) keeperPenalty(m, h);
}
// Does this human make the decisions for player p at a dead ball? (A career player only controls himself.)
const controls = (h, p) => !!p && (h.lockTo == null || h.lockTo === p.d.id);
// Is any human deciding for p (his kick or his dive) right now?
export function decides(m, p) {
  if (!p) return false;
  return Object.values(m.hum).some((h) => h.side === p.team.side && controls(h, p));
}

// ---------- Skill moves ----------
// 1 step-over (feint), 2 ball roll (sideways), 3 drag-back (turn), 4 roulette (spin), 5 rainbow flick
const SKILL = { 1: { dur: 0.55, evade: [0.12, 0.42] }, 2: { dur: 0.5, evade: [0.1, 0.38] }, 3: { dur: 0.48, evade: [0.08, 0.32] }, 4: { dur: 0.62, evade: [0.12, 0.5] }, 5: { dur: 0.5, evade: [0, 0] } };
export function startSkill(m, p, type, side = 1) {
  if (p.act || p.busy) return;
  const S = SKILL[type] || SKILL[1];
  const a = p.start(ACT.skill, { type, side, dur: S.dur * (1.15 - (p.d.skill || 3) * 0.04), base: p.facing });
  a.busy = true;
  m.ev('skill', { p: p.idx, type });
}
export function skillTick(m, p, a) {
  const S = SKILL[a.type] || SKILL[1];
  const q = (1.15 - (p.d.skill || 3) * 0.04);
  a.evade = a.t > S.evade[0] * q && a.t < S.evade[1] * q && (p.d.skill || 3) >= (a.type >= 4 ? 3 : 1);
  const u = clamp(a.t / a.dur, 0, 1);
  const f = a.base, fx = Math.sin(f), fz = Math.cos(f), rx = -fz, rz = fx;
  let mx = 0, mz = 0, sp = 0;
  switch (a.type) {
    case 1: mx = fx + rx * a.side * 0.9 * (u > 0.45 ? 1 : -0.4); mz = fz + rz * a.side * 0.9 * (u > 0.45 ? 1 : -0.4); sp = u > 0.45 ? 5.5 : 1.5; break;
    case 2: mx = rx * a.side + fx * 0.2; mz = rz * a.side + fz * 0.2; sp = 2.6; break;
    case 3: mx = -fx; mz = -fz; sp = u > 0.5 ? 3.5 : 0.6; a.faceTo = wrapA(f + Math.PI * smoothU(u)); break;
    case 4: mx = fx; mz = fz; sp = 3.2; a.faceTo = wrapA(f + Math.PI * 2 * u * a.side); break;
    case 5:
      mx = fx; mz = fz; sp = 3;
      if (!a.flicked && a.t > a.dur * 0.45 && m.ball.owner === p) {
        // up over his head and over the defender
        a.flicked = true;
        m.ball.owner = null;
        m.ball.kick(fx * 6.5, 6.2, fz * 6.5, { x: fz * 20, y: 0, z: -fx * 20 });
        m.lastKick = { p, kind: 'flick', t: m.time, pass: false, counted: true, from: { x: m.ball.pos.x, z: m.ball.pos.z } };
        p.ai.flickT = m.time;
      }
      break;
  }
  const l = hyp(mx, mz) || 1;
  p.want.x = mx / l; p.want.z = mz / l; p.wantSp = sp;
}
const smoothU = (u) => u * u * (3 - 2 * u);
// Where the ball sits during a skill move
export function skillBall(p, a) {
  const u = clamp(a.t / a.dur, 0, 1);
  switch (a.type) {
    case 1: return { lead: 0.45, side: (u < 0.45 ? 0.05 : 0.35 * a.side) };
    case 2: return { lead: 0.25, side: lerp(-0.25, 0.45, u) * a.side };
    case 3: return { lead: lerp(0.4, -0.35, smoothU(u)), side: 0.05, dirx: Math.sin(a.base), dirz: Math.cos(a.base) };
    case 4: return { lead: 0.3, side: 0 };
    case 5: return { lead: 0.15, side: 0, lift: u < 0.45 ? u * 0.5 : 0 };
    default: return { lead: 0.4, side: 0 };
  }
}

// ---------- Practice ----------
// Free practice: you and your keeper's opposite number, nobody else; the ball comes back to you after every chance
export function practiceSetup(m) {
  const pr = m.practice;
  for (const p of m.players) {
    const keep = p.team.side === 0 ? (pr.kind === 'free' ? ['ST', 'CAM', 'LW', 'RW'].includes(p.role) || p.slot >= 9 : p === m.teams[0].on[10]) : p.isGK;
    if (!keep) { p.off = true; p.pos.x = 0; p.pos.z = P.HALF_W + 8; }
  }
  if (pr.kind === 'freekick' || pr.kind === 'penalty') {
    // a wall needs bodies: bring the defenders back for free kicks
    if (pr.kind === 'freekick') for (const p of m.teams[1].on) if (['CB', 'CDM', 'CM', 'LB', 'RB'].includes(p.role)) p.off = false;
  }
  practiceReset(m, true);
}
export function practiceReset(m, first = false) {
  const pr = m.practice;
  const T = m.teams[0];
  T.dir = 1; T.opp.dir = -1;
  m.state = 'stopped';
  m.stateT = 0;
  if (pr.kind === 'penalty') { m.pending = { kind: 'penalty', side: 0, x: P.HALF_L - P.SPOT, z: 0 }; }
  else if (pr.kind === 'freekick') {
    const spot = pr.spot || { x: P.HALF_L - 22, z: (Math.random() - 0.5) * 22 };
    m.pending = { kind: 'freekick', side: 0, x: spot.x, z: spot.z };
  } else {
    const me = T.active().find((p) => !p.isGK) || T.on[10];
    const x = P.HALF_L - 30 - Math.random() * 6, z = (Math.random() - 0.5) * 30;
    m.pending = { kind: 'kickoff', side: 0, x, z, practiceFree: true };
    void me;
  }
  if (first) { m.setupRestart(m.pending, true); m.state = 'setpiece'; }
  m.ev('practiceReset', {});
  void R;
}
