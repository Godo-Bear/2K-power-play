// The human controls. Each human slot (this device, or a player online) controls one player at a time.
// Input packets: { mx, mz } a world-space stick (the client turns its stick by the camera), b: buttons held (bits of B),
// t: buttons tapped since the last packet (so a quick tap is never lost).
//
// With the ball: pass left / pass right (hold for a long, skip pass), kick (hold for distance; with action held an
//   up-and-under, with sprint held a chip), grubber, drop goal, sidestep (action, with the stick), hand-off (fend),
//   dive (over the line, or to the ground to set a ruck).
// At the base of a ruck (the scrum-half): pass left / right, box kick, pick and go (action), add a player (commit).
// Defending: tackle (action), dive tackle (dive), switch player, join the ruck (commit).
// Set pieces use the same buttons: scrum engage (action), lineout calls (pass left / action / pass right),
//   penalty options (pass left goal, pass right touch, action tap, kick scrum), and the kicking meters (action).
import { P, clamp, hyp, dist, angTo } from './core.js';
import { ACT, KICK } from './player.js';

export const B = { sprint: 1, passL: 2, passR: 4, kick: 8, grubber: 16, drop: 32, action: 64, fend: 128, dive: 256, switch: 512, commit: 1024 };
const HL = P.HALF_L;

export function join(m, slot, side, lockNum = null) {
  const h = { side, player: null, pk: { mx: 0, mz: 0, b: 0, t: 0 }, b: 0, prev: 0, tap: 0, rel: 0, lockNum, choice: null, charge: 0, chargeK: 0, call: 0, sw: 0 };
  m.hum[slot] = h;
  return h;
}
export function leave(m, slot) {
  const h = m.hum[slot];
  if (!h) return;
  if (h.player && h.player.human === Number(slot)) h.player.human = -1;
  delete m.hum[slot];
}

export function update(m, dt) {
  for (const k in m.hum) {
    const h = m.hum[k];
    const slot = Number(k);
    choose(m, h, slot);
    if (h.player) control(m, h, h.player, dt);
  }
}

const taken = (m, h, p) => { for (const k in m.hum) if (m.hum[k] !== h && m.hum[k].player === p) return true; return false; };
function take(m, h, slot, p) {
  if (h.player === p) { if (p) p.human = slot; return; }
  if (h.player && h.player.human === slot) { h.player.human = -1; h.player.target = null; h.player.wantSp = 0; }
  h.player = p;
  h.charge = 0; h.chargeK = 0;
  if (p) { p.human = slot; p.target = null; }
}
// the nearest free player on this side to a spot
function nearest(m, h, T, at, skip = null, onside = false) {
  let best = null, bd = 1e9;
  for (const p of T.active()) {
    if (p === skip || p.bound || taken(m, h, p) || (onside && p.offside)) continue;
    const d = dist(p.pos, at) + (p.down > 0 ? 6 : 0);
    if (d < bd) { bd = d; best = p; }
  }
  return best;
}

// who this human has right now
function choose(m, h, slot) {
  const T = m.teams[h.side], b = m.ball, s = m.state;
  if (h.lockNum != null) {
    const p = T.byNum(h.lockNum);
    take(m, h, slot, p && !p.off ? p : null);
    return;
  }
  let p = h.player && !h.player.off && h.player.team === T ? h.player : null;
  const c = m.carrier();
  if (s === 'kickoff' || s === 'dropout') {
    const rs = m.restart;
    if (rs && rs.side === h.side) p = rs.kicker;
    else p = nearest(m, h, T, b.pos);
  } else if (s === 'goalkick') {
    if (m.gk && m.gk.side === h.side) p = m.gk.kicker;
  } else if (s === 'penalty') {
    if (m.pen && m.pen.side === h.side) p = m.pen.kicker || m.pen.taker;
  } else if (s === 'ruck') {
    const r = m.ruck;
    if (r.side === h.side) {
      // the scrum-half at the base (or whoever is nearest when the scrum-half is tied up)
      const sh = T.sh;
      p = sh && !sh.bound && sh.down <= 0 && !taken(m, h, sh) ? sh : nearest(m, h, T, { x: r.x - T.dir * 1.2, z: r.z });
    } else if (!p || p.bound || p.down > 0) p = nearest(m, h, T, r);
  } else if (s === 'maul') {
    const mu = m.maul;
    if (mu.side === h.side) p = mu.carrier;
    else if (!p || p.bound) p = nearest(m, h, T, mu);
  } else if (s === 'play') {
    if (c && c.team === T) p = c;
    else if (b.state === 'air' && b.from && b.from.k === 'pass' && b.from.target && b.from.target.team === T) p = b.from.target;
    else if (b.state === 'air' && b.from && b.from.k === 'kick') {
      // a kick: the chaser (our kick) or the catcher (theirs) nearest where it comes down
      const L = m._land || b.pos;
      const ours = m.kick && m.kick.side === h.side;
      if (!h.kickFrom || h.kickFrom !== b.from) { h.kickFrom = b.from; p = nearest(m, h, T, L, null, ours) || p; }
    } else if (b.state === 'loose') {
      if (!p || dist(p.pos, b.pos) > 6) p = nearest(m, h, T, b.pos);
    } else if (c) {
      // defending: keep the player unless they are out of it
      if (!p || p.bound || p.down > 0 || (p.lock > 0.5) || dist(p.pos, c.pos) > 25) {
        const q = nearest(m, h, T, c.pos);
        if (q && (!p || dist(q.pos, c.pos) + 4 < dist(p.pos, c.pos) || p.bound || p.down > 0)) p = q;
      }
      if (h.tap & B.switch) {
        const q = nextDefender(m, h, T, c, p);
        if (q) p = q;
      }
    }
  } else if (s === 'scrum' || s === 'lineout') {
    p = T.sh && !taken(m, h, T.sh) ? T.sh : p;
  }
  if (!p || p.off) p = nearest(m, h, T, b.pos);
  take(m, h, slot, p);
}
// switch: the defender nearest the ball who is not the current one (ahead of the ball first)
function nextDefender(m, h, T, c, cur) {
  let best = null, bd = 1e9;
  for (const q of T.active()) {
    if (q === cur || q.bound || q.down > 0 || taken(m, h, q)) continue;
    const behind = T.a(q.pos.x) > T.a(c.pos.x) + 1 ? 6 : 0;
    const d = dist(q.pos, c.pos) + behind;
    if (d < bd) { bd = d; best = q; }
  }
  return best;
}

function control(m, h, p, dt) {
  const s = m.state, T = p.team;
  const held = (bit) => (h.b & bit) !== 0;
  const tap = (bit) => (h.tap & bit) !== 0;
  const rel = (bit) => (h.rel & bit) !== 0;
  // movement (open play and around the breakdown only: set pieces place the players)
  const moving = s === 'play' || s === 'ruck' || s === 'maul';
  let mx = +h.pk.mx || 0, mz = +h.pk.mz || 0;
  if (!Number.isFinite(mx)) mx = 0;
  if (!Number.isFinite(mz)) mz = 0;
  const len = hyp(mx, mz);
  if (len > 1) { mx /= len; mz /= len; }
  if (moving && !p.bound) {
    // a breakdown's offside line: a defender cannot step past it
    const bd = s === 'ruck' ? m.ruck : s === 'maul' ? m.maul : null;
    if (bd && bd.side !== T.side) {
      const line = T.a(bd.x) - 1.3;
      const pa = T.a(p.pos.x);
      if (pa > line + 0.3) { mx = -T.dir; mz = 0; }
      else if (pa > line - 0.4 && mx * T.dir > 0) mx = 0;
    }
    p.target = null;
    const l = hyp(mx, mz);
    if (l > 0.12) {
      p.want.x = mx / l; p.want.z = mz / l;
      p.sprint = held(B.sprint);
      p.wantSp = Math.min(1, l) * p.top * (p.sprint ? 1 : 0.68);
    } else {
      p.want.x = 0; p.want.z = 0; p.wantSp = 0; p.sprint = false;
      // the scrum-half drifts to the base of the ruck on their own
      if (s === 'ruck' && m.ruck.side === T.side) { p.target = { x: m.ruck.x - T.dir * 1.1, z: m.ruck.z }; p.tsp = 0.9; }
    }
    if (p.wantSp < 0.5 && m.ball.state !== 'held') p.face = angTo(p.pos, m.ball.pos);
  } else if (!p.bound) { p.wantSp = 0; p.want.x = p.want.z = 0; }
  // the charge meter for passes and kicks
  const chargeKeys = B.kick | B.grubber | B.passL | B.passR;
  if (h.b & chargeKeys) { h.charge = Math.min(1, h.charge + dt * 1.1); h.chargeK |= h.b & chargeKeys; }
  const relK = h.rel & chargeKeys;
  const power = h.charge;
  if (relK || !(h.b & chargeKeys)) { if (!relK) { h.charge = 0; h.chargeK = 0; } }
  const done = () => { h.charge = 0; h.chargeK = 0; };
  if (s === 'play') {
    const c = m.carrier();
    if (c === p) {
      if (rel(B.passL) || rel(B.passR)) { m.passBy(p, rel(B.passL) ? -1 : 1, { skip: power > 0.3 }); done(); return; }
      if (rel(B.kick)) {
        const kind = held(B.action) ? (p.num === 9 ? KICK.box : KICK.bomb) : held(B.sprint) ? KICK.chip : KICK.punt;
        const span = kind === KICK.chip ? 6 + power * 12 : kind === KICK.bomb || kind === KICK.box ? 12 + power * 22 : 15 + power * (30 + 22 * p.r('kck'));
        m.kickBy(p, kind, Math.max(0.25, power), aimFrom(p, mx, mz, span));
        done(); return;
      }
      if (rel(B.grubber)) { m.kickBy(p, KICK.grubber, Math.max(0.25, power), aimFrom(p, mx, mz, 6 + power * 14)); done(); return; }
      if (tap(B.drop)) { m.kickBy(p, KICK.drop, 1, null); return; }
      if (tap(B.fend)) m.fendBy(p);
      if (tap(B.action)) {
        // sidestep toward the stick (or the way that is away from the nearest defender)
        const f = p.facing, rx = Math.cos(f), rz = -Math.sin(f);      // their right
        const side = mx * rx + mz * rz;
        m.stepBy(p, Math.abs(side) > 0.25 ? Math.sign(side) : (p.ai.lastStep = -(p.ai.lastStep || 1)));
      }
      if (tap(B.dive)) {
        if (T.a(p.pos.x) > HL - 2.6) m.tryDive(p);
        else if (T.a(p.pos.x) > -HL) m.goToGround(p);
      }
    } else if (c && c.team !== T) {
      if (tap(B.action)) m.tackleBy(p);
      else if (tap(B.dive)) m.tackleBy(p, 'dive');
    } else if (c && c.team === T) {
      // a support runner (career mode): call for it
      if (tap(B.passL) || tap(B.passR)) h.call = m.time;
    } else if (m.ball.state === 'air' && tap(B.action)) m.jumpBy(p);
    else if (m.ball.state === 'loose' && tap(B.dive)) m.tackleBy(p, 'dive');
    if (!(h.b & chargeKeys) && !relK) done();
    return;
  }
  if (s === 'ruck') {
    const r = m.ruck;
    if (r.side === T.side) {
      const pick = () => (dist(p.pos, r) < 2.1 && r.out ? m.pickFromRuck(p) : false);
      if (rel(B.passL) || rel(B.passR)) {
        const dir = rel(B.passL) ? -1 : 1;
        if (pick()) { const q = m.pickReceiver(p, dir, power > 0.3); if (q) m.passBy(p, dir, { target: q }); }
        done(); return;
      }
      if (rel(B.kick)) { if (pick()) m.kickBy(p, KICK.box, Math.max(0.35, power), aimFrom(p, mx, mz, 14 + power * 18)); done(); return; }
      if (tap(B.action)) { pick(); return; }
      if (tap(B.commit)) addToRuck(m, T, r);
    } else {
      if (tap(B.commit) || tap(B.action)) {
        if (dist(p.pos, r) < 2) m.joinRuck(p);
        else addToRuck(m, T, r, true);
      }
    }
    if (!(h.b & chargeKeys) && !relK) done();
    return;
  }
  if (s === 'maul') {
    const mu = m.maul;
    if (mu.side === T.side) {
      if (tap(B.passL) || tap(B.passR) || rel(B.passL) || rel(B.passR)) mu.release = true;
      mu.humanDrive = held(B.action) || held(B.sprint);
      if (tap(B.commit)) addToMaul(m, T, mu);
    } else {
      mu.humanHold = held(B.action) || held(B.sprint);
      if (tap(B.commit)) { if (dist(p.pos, mu) < 2.2) m.joinMaul(p); else addToMaul(m, T, mu); }
    }
    done();
    return;
  }
  // scrum engagement, lineout calls, penalties and kicking meters are read by the match itself from this slot
  if (!(h.b & chargeKeys)) done();
}
// a kick toward the stick (or straight on), this far
function aimFrom(p, mx, mz, span) {
  const T = p.team;
  let ux, uz;
  const l = hyp(mx, mz);
  if (l > 0.3) { ux = mx / l; uz = mz / l; if (ux * T.dir < -0.2) { ux = T.dir * 0.2; uz = Math.sign(uz || 1) * Math.sqrt(1 - 0.04); } }
  else { ux = T.dir; uz = 0; }
  return { x: p.pos.x + ux * span, z: clamp(p.pos.z + uz * span, -P.HALF_W - 6, P.HALF_W + 6) };
}
// send the nearest team-mate in (the computer runs them there)
function addToRuck(m, T, r, def = false) {
  if (!r.plan) return;
  const list = def ? r.plan.def : r.plan.att;
  const q = T.active().filter((p) => !p.bound && p.down <= 0 && p.human < 0 && p !== T.sh && !list.includes(p)).sort((a, b) => dist(a.pos, r) - dist(b.pos, r))[0];
  if (q) { list.push(q); r.planT = m.time + 2; }
}
function addToMaul(m, T, mu) {
  const q = T.active().filter((p) => !p.bound && p.down <= 0 && p.human < 0 && p !== T.sh).sort((a, b) => dist(a.pos, mu) - dist(b.pos, mu))[0];
  if (q && dist(q.pos, mu) < 2.5) m.joinMaul(q);
  else if (q) { q.target = { x: mu.x, z: mu.z }; q.tsp = 1; }
}
