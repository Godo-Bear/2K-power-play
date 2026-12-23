// The match: both teams, the ball and the laws of the game. One call to step() advances it 1/60 s.
// Kick-offs, throw-ins, goal kicks, corners, free kicks (direct and indirect), penalties, offside, fouls with advantage,
// yellow and red cards, the half-time and full-time whistles with added time, extra time and penalty shoot-outs.
// The computer players are in ai.js, the human controls in human.js.
import { P, STEP, clamp, lerp, hyp, dist, angTo, wrapA, rng, gauss, FORMATIONS, DIFFS, rollSpeedFor, rollTime, xgAt } from './core.js';
import { Ball, simulate } from './ball.js';
import { MPlayer, ACT, CONTACT } from './player.js';
import * as AI from './ai.js';
import * as Human from './human.js';
import { slotOvr } from './clubs.js';

const R = P.BALL_R;
export const STATES = ['intro', 'setpiece', 'play', 'stopped', 'goal', 'halftime', 'fulltime', 'shootout', 'over'];
export const RESTARTS = ['kickoff', 'throwin', 'goalkick', 'corner', 'freekick', 'penalty'];

class Team {
  constructor(match, side, o) {
    this.match = match; this.side = side;
    this.club = o.club;
    this.name = o.club.name;
    this.formation = FORMATIONS[o.formation] ? o.formation : (o.club.form || '4-3-3');
    this.slots = FORMATIONS[this.formation];
    this.kit = o.kit; this.gkKit = o.gkKit;
    this.cpu = !!o.cpu;
    this.diff = DIFFS[o.diff] || DIFFS.pro;
    this.mentality = clamp(o.mentality ?? 0, -2, 2);
    this.press = clamp(o.press ?? 0.5, 0, 1);
    this.on = o.lineup.map((d, i) => new MPlayer(d, this, i, this.slots[i] ? this.slots[i][0] : 'CM'));
    this.bench = (o.bench || []).slice();
    this.subsLeft = o.subs ?? 5;
    this.subsDone = [];
    this.dir = side === 0 ? 1 : -1;
    this.stats = { shots: 0, sot: 0, passes: 0, passOk: 0, poss: 0, fouls: 0, yellow: 0, red: 0, corners: 0, offsides: 0, saves: 0, tackles: 0, xg: 0 };
    this.shape = this.on.map(() => ({ x: 0, z: 0 }));
  }
  get gk() { return this.on.find((p) => p.isGK && !p.off) || null; }
  get opp() { return this.match.teams[1 - this.side]; }
  get humanControlled() { return this.on.some((p) => p.human >= 0); }
  active() { return this.on.filter((p) => !p.off); }
  u(x) { return (this.dir * x + P.HALF_L) / (2 * P.HALF_L); }          // 0 at our goal line, 1 at theirs
  x(u) { return this.dir * (u * 2 * P.HALF_L - P.HALF_L); }
  v(z) { return this.dir * z / P.HALF_W; }                              // -1 our left touchline, +1 our right
  z(v) { return this.dir * v * P.HALF_W; }
  get goalX() { return this.dir * P.HALF_L; }                           // the goal we attack
  get ownX() { return -this.dir * P.HALF_L; }
  // In our own penalty area?
  inOwnBox(x, z) { return Math.abs(z) < P.BOX_HALF && -this.dir * x > P.HALF_L - P.BOX_L; }
  inTheirBox(x, z) { return Math.abs(z) < P.BOX_HALF && this.dir * x > P.HALF_L - P.BOX_L; }
}

// match-clock seconds a set piece takes in a real game (the clock stops after that until it is taken)
const SETPIECE_SECS = { throwin: 12, goalkick: 20, corner: 28, freekick: 32, penalty: 45 };

export class Match {
  // o: { home, away: { club, lineup, bench, formation, kit, gkKit, cpu, diff, mentality }, halfLen, humans: {slot: side},
  //      knockout, seed, practice, lock: {slot: playerIndex}, autoSwitch }
  constructor(o) {
    this.o = o;
    this.r = rng(o.seed ?? ((Date.now() * 7919) >>> 0));
    this.ball = new Ball();
    this.teams = [new Team(this, 0, o.home), new Team(this, 1, o.away)];
    this.players = [...this.teams[0].on, ...this.teams[1].on];
    this.players.forEach((p, i) => { p.idx = i; });
    this.halfLen = Math.max(20, o.halfLen || 240);          // real seconds per half
    this.time = 0;                                           // real seconds since the start
    this.stateT = 0;
    this.half = 1;                                           // 1, 2 (3, 4: extra time)
    this.clock = 0;                                          // match clock in game seconds
    this.added = [0, 0, 0, 0, 0];                            // added minutes shown for each half
    this.stoppage = 0;                                       // game seconds lost this half (goals, cards, subs)
    this.state = 'intro';
    this.restart = null;
    this.pending = null;
    this.events = [];
    this.score = [0, 0];
    this.goals = [];                                         // { side, min, name, own, pen }
    this.cards = [];
    this.lastTouch = null;
    this.prevTouch = null;
    this.lastKick = null;
    this.offside = null;
    this.advantage = null;
    this.cardQueue = [];
    this.subQueue = [];
    this.kickedOff = 0;                                      // which side kicked off the first half
    this.hum = {};
    this.shootout = null;
    this.result = null;
    this.practice = o.practice || null;
    for (const [slot, side] of Object.entries(o.humans || {})) Human.join(this, Number(slot), side, o.lock ? o.lock[slot] : undefined);
    this.kickoffSide = this.r() < 0.5 ? 0 : 1;
    this.kickedOff = this.kickoffSide;
    this.setupRestart({ kind: 'kickoff', side: this.kickoffSide, x: 0, z: 0 }, true);
    this.state = 'intro';
    if (this.practice) Human.practiceSetup(this);
  }

  // ---------- Events (the view and the HUD read these) ----------
  ev(k, d = {}) { this.events.push({ k, t: this.time, ...d }); }
  drain() { const e = this.events; this.events = []; return e; }

  get minute() { return Math.floor(this.clock / 60); }
  progress() { return clamp(this.clock / (90 * 60), 0, 1); }
  halfEnd() { return [0, 45, 90, 105, 120, 120][Math.min(this.half, 5)] * 60; }
  clockText() {
    if (this.half >= 5) return 'PENS';          // the shoot-out
    const end = this.halfEnd(), c = Math.min(this.clock, end + 59 * 60);
    if (this.clock < end) { const m = Math.floor(c / 60), s = Math.floor(c % 60); return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`; }
    const over = c - end;
    return `${end / 60}+${Math.floor(over / 60) + 1}`;
  }
  rate() { return (this.half >= 3 ? 900 : 2700) / (this.half >= 3 ? this.halfLen / 3 : this.halfLen); }   // game seconds per real second

  begin() { if (this.state === 'intro') { this.state = 'setpiece'; this.stateT = 0; this.ev('whistle', { long: false }); } }

  // ---------- The step ----------
  step(inputs = {}) {
    const dt = STEP;
    this.time += dt; this.stateT += dt;
    Human.read(this, inputs);
    switch (this.state) {
      case 'intro': this.idleStep(dt, true); break;
      case 'setpiece': this.setpieceStep(dt); break;
      case 'play': this.playStep(dt); break;
      case 'stopped': this.stoppedStep(dt); break;
      case 'goal': this.goalStep(dt); break;
      case 'halftime': case 'fulltime': case 'over': this.idleStep(dt, false); break;
      case 'shootout': this.shootoutStep(dt); break;
    }
  }

  // Players walk about, nothing else happens (before kick-off, at half-time)
  idleStep(dt) {
    for (const p of this.players) { p.wantSp = 0; p.sprint = false; this.tickAct(p, dt); p.move(dt); }
    this.ball.step(dt);
  }

  runClock(dt) {
    if (this.practice) return;
    const before = this.clock;
    this.clock += dt * this.rate();
    // added time is decided a minute before the end of each half
    const end = this.halfEnd();
    if (before < end - 60 && this.clock >= end - 60) {
      const n = clamp(Math.round(1 + this.stoppage / 60 + this.r() * 1.5), 1, this.half >= 3 ? 3 : 7);
      this.added[this.half] = n;
      this.ev('added', { n });
    }
  }

  playStep(dt) {
    this.runClock(dt);
    AI.update(this, dt);
    Human.update(this, dt);
    for (const p of this.players) this.tickAct(p, dt);
    for (const p of this.players) { p.move(dt); p.tire(dt, this.progress()); }
    this.collide(dt);
    this.dribble(dt);
    this.carryHeld();
    this.ball.step(dt);
    this.ballEvents();
    if (this.state !== 'play') return;
    this.keeperStep(dt);
    this.freeBall(dt);
    if (this.state !== 'play') return;
    this.checkBall();
    if (this.state !== 'play') return;
    this.checkAdvantage();
    this.checkHalfEnd();
    // possession
    const holder = this.ball.owner || this.ball.held;
    const side = holder ? holder.team.side : this.lastTouch ? this.lastTouch.team.side : -1;
    if (side >= 0) this.teams[side].stats.poss += dt;
    for (const p of this.players) if (!p.off) p.st.mins += dt * this.rate() / 60;
  }

  // ---------- Actions: kicks reach the ball, tackles land, dives move ----------
  tickAct(p, dt) {
    if (p.lock > 0) p.lock = Math.max(0, p.lock - dt);
    const a = p.act;
    if (!a) return;
    a.t += dt;
    switch (a.k) {
      case ACT.pass: case ACT.through: case ACT.lob: case ACT.cross: case ACT.shot: case ACT.finesse: case ACT.chip:
      case ACT.clear: case ACT.volley: case ACT.gkkick: case ACT.gkthrow: case ACT.throwin: case ACT.penalty:
        if (!a.done && a.t >= a.at) { a.done = true; this.strike(p, a); }
        if (a.t >= a.at + (a.k === ACT.shot || a.k === ACT.penalty ? 0.42 : a.k === ACT.throwin ? 0.4 : 0.26)) p.act = null;
        break;
      case ACT.tackle:
        if (!a.done && a.t >= 0.16) { a.done = true; this.resolveTackle(p); }
        if (a.t >= 0.5) { p.act = null; if (a.missed) { p.start(ACT.stumble); p.lock = 0.32; } }
        break;
      case ACT.slide:
        if (a.t >= 0.06 && a.t < 0.58) this.slideContact(p, a);
        if (a.t >= 0.62) { p.act = null; p.start(ACT.fall, { t: 0.55, getUp: true }); p.lock = 0.5; }
        break;
      case ACT.header: case ACT.jump:
        if (a.t > 0.25 && p.y <= 0) p.act = null;
        if (a.t > 1.2) p.act = null;
        break;
      case ACT.trap: if (a.t > 0.3) p.act = null; break;
      case ACT.fall: if (a.t > (a.getUp ? 1.15 : 1.5)) p.act = null; break;
      case ACT.stumble: if (a.t > 0.45) p.act = null; break;
      case ACT.skill: Human.skillTick(this, p, a, dt); if (a.t > a.dur) p.act = null; break;
      case ACT.dive: if (a.t > a.go + a.dur + 0.9) p.act = null; break;
      case ACT.catch: case ACT.save: case ACT.punch: case ACT.block: if (a.t > 0.6) p.act = null; break;
      case ACT.celebrate: case ACT.dejected: case ACT.hold: case ACT.walkoff: case ACT.shield: break;
      default: if (a.t > 1) p.act = null;
    }
  }

  // A ball in the keeper's hands goes where he goes: against his chest, low in front of him while he is down after a dive
  carryHeld() {
    const b = this.ball, g = b.held;
    if (!g || b.owner || g.isGK !== true) return;
    const diving = g.act && g.act.k === ACT.dive;
    const fwd = diving ? 0.3 : 0.32;
    b.pos.x = g.pos.x + Math.sin(g.facing) * fwd;
    b.pos.z = g.pos.z + Math.cos(g.facing) * fwd;
    b.pos.y = diving ? Math.max(0.2, g.y + 0.45) : g.y + 1.08;
    b.vel.x = b.vel.y = b.vel.z = 0;
  }

  // ---------- Dribbling: the ball at the carrier's feet ----------
  dribble(dt) {
    const b = this.ball, p = b.owner;
    if (!p) return;
    if (p.off || p.lock > 0 || (p.act && (p.act.k === ACT.fall || p.act.k === ACT.slide || p.act.k === ACT.dive))) { this.looseBall(p, 2.5); return; }
    const sp = p.speed;
    const ctl = p.d.att.dri / 99;
    p.touchPh += (sp * dt) / (1.55 + sp * 0.2);
    const ph = p.touchPh % 1;
    let amp = sp * 0.082 * (1.32 - ctl * 0.58) * (p.sprint ? 1.3 : 1);
    if (p.shield) amp = 0.05;
    let lead = (p.shield ? 0.5 : 0.36) + amp * (0.5 - 0.5 * Math.cos(ph * Math.PI * 2));
    const fx = Math.sin(p.facing), fz = Math.cos(p.facing);
    const mvx = sp > 1 ? p.vel.x / sp : fx, mvz = sp > 1 ? p.vel.z / sp : fz;
    let dx = lerp(fx, mvx, 0.55), dz = lerp(fz, mvz, 0.55);
    const dl = hyp(dx, dz) || 1; dx /= dl; dz /= dl;
    const foot = p.d.foot === 'L' ? -1 : 1;
    let side = foot * 0.08;
    const a = p.act;
    if (a && a.at != null && !a.done) { lead = 0.42; side = foot * 0.16; dx = fx; dz = fz; }   // set for the kick, in front of the kicking foot
    if (a && a.k === ACT.skill) { const s = Human.skillBall(p, a); lead = s.lead; side = s.side; if (s.dirx != null) { dx = s.dirx; dz = s.dirz; } }
    const rx = -dz, rz = dx;
    const tx = p.pos.x + dx * lead + rx * side, tz = p.pos.z + dz * lead + rz * side;
    const k = 1 - Math.exp(-dt * (a && a.at != null ? 26 : 17));
    const nx = b.pos.x + (tx - b.pos.x) * k, nz = b.pos.z + (tz - b.pos.z) * k;
    b.vel.x = (nx - b.pos.x) / dt; b.vel.z = (nz - b.pos.z) / dt; b.vel.y = 0;
    b.pos.x = nx; b.pos.z = nz;
    b.pos.y += (R + (a && a.k === ACT.skill && a.lift ? a.lift : 0) - b.pos.y) * Math.min(1, dt * 14);
    b.w.x = b.vel.z / R; b.w.z = -b.vel.x / R; b.w.y = 0;
    b.spinVisual(dt);
    // An opponent's feet in the ball's way take it (running into a defender, a ball knocked too far ahead)
    const bd = hyp(b.pos.x - p.pos.x, b.pos.z - p.pos.z);
    for (const o of p.team.opp.on) {
      if (o.off || o.busy || o.isGK && o.act) continue;
      const od = hyp(b.pos.x - o.pos.x, b.pos.z - o.pos.z);
      if (od < 0.48 && od < bd - 0.05) {
        const sk = (o.d.att.def - p.d.att.dri) / 99;
        const evade = a && a.k === ACT.skill && a.evade ? 0.75 : 0;
        if (this.r() < (0.16 + sk * 0.2) * (1 - evade) * (this.time - (b.gotAt || 0) < 0.25 ? 0.3 : 1)) {
          p.st.dribbles -= 0;
          if (this.r() < 0.45 + sk) this.gainBall(o, 'block');
          else this.looseBall(p, 3.5, Math.atan2(b.pos.x - o.pos.x, b.pos.z - o.pos.z));
          return;
        }
      }
    }
  }
  // The carrier loses the ball: it rolls off
  looseBall(p, speed = 3, dir = null) {
    const b = this.ball;
    if (b.owner !== p) return;
    const a = dir == null ? p.facing + (this.r() - 0.5) * 1.6 : dir + (this.r() - 0.5) * 0.9;
    b.kick(Math.sin(a) * speed, 0, Math.cos(a) * speed);
    b.looseAt = this.time;
  }

  // Players bump into each other: never inside one another; strong players shrug off weaker ones
  collide() {
    const ps = this.players;
    for (let i = 0; i < ps.length; i++) {
      const a = ps[i];
      if (a.off) continue;
      for (let j = i + 1; j < ps.length; j++) {
        const b = ps[j];
        if (b.off) continue;
        const dx = b.pos.x - a.pos.x, dz = b.pos.z - a.pos.z;
        const d2 = dx * dx + dz * dz;
        const lying = (q) => q.act && (q.act.k === ACT.slide || q.act.k === ACT.fall || q.act.k === ACT.dive);
        const min = lying(a) || lying(b) ? 0.35 : 0.62;
        if (d2 >= min * min) continue;
        // two players sent to exactly the same spot: part them sideways (a fixed way, so the server and browsers agree)
        const same = d2 < 1e-8;
        const d = same ? 0 : Math.sqrt(d2), push = (min - d) / 2;
        const nx = same ? Math.cos(i * 2.399 + j) : dx / d, nz = same ? Math.sin(i * 2.399 + j) : dz / d;
        const sa = 0.5 + (b.strength - a.strength) * 0.3, sb = 1 - sa;
        a.pos.x -= nx * push * 2 * sa; a.pos.z -= nz * push * 2 * sa;
        b.pos.x += nx * push * 2 * sb; b.pos.z += nz * push * 2 * sb;
        // a shoulder-to-shoulder battle for the ball
        if (a.team !== b.team && this.state === 'play') {
          const car = this.ball.owner === a ? a : this.ball.owner === b ? b : null;
          if (car) {
            const ch = car === a ? b : a;
            const rel = (ch.vel.x - car.vel.x) * (car.pos.x - ch.pos.x) + (ch.vel.z - car.vel.z) * (car.pos.z - ch.pos.z);
            if (rel > 0.5 && (this.time - (car.bumpT || -9)) > 0.6 && !ch.busy) {
              car.bumpT = this.time;
              const lose = 0.06 + (ch.strength - car.strength) * 0.3 + (car.shield ? -0.1 : 0) + (ch.speed > 5 ? 0.06 : 0) - this.carryHelp(car) * 0.4;
              if (this.r() < lose) {
                // from behind at speed it is a foul; otherwise a fair shoulder charge
                const behind = Math.cos(wrapA(car.facing - Math.atan2(car.pos.x - ch.pos.x, car.pos.z - ch.pos.z))) > 0.6;
                if (behind && ch.speed > 4.5 && this.r() < 0.45) this.foul(ch, car, 'push', 0.2);
                else { this.looseBall(car, 2.5 + this.r() * 2, Math.atan2(car.pos.x - ch.pos.x, car.pos.z - ch.pos.z)); car.lock = 0.15; ch.st.tackleOk++; }
              }
            }
          }
        }
      }
    }
    // keep everyone on the pitch (with room to run round the outside of it), and out of the posts and the netting
    for (const p of ps) {
      if (p.off) continue;
      p.pos.x = clamp(p.pos.x, -P.HALF_L - 3, P.HALF_L + 3);
      p.pos.z = clamp(p.pos.z, -P.HALF_W - 3, P.HALF_W + 3);
      if (Math.abs(p.pos.x) > P.HALF_L - 0.6) this.goalFrame(p);
    }
  }
  // The goal frame is solid: the two posts, the side netting and the back of the net (a player can be in the goal,
  // having gone in through the mouth, but never walks through the frame)
  goalFrame(p) {
    const s = Math.sign(p.pos.x), r = 0.3, H = P.GOAL_HALF, D = P.GOAL_D;
    let u = s * p.pos.x - P.HALF_L, v = p.pos.z;           // u: metres behind the goal line
    // posts
    for (const pz of [-H, H]) {
      const dx = u, dz = v - pz, d = Math.hypot(dx, dz), min = r + P.POST_R;
      if (d < min && d > 1e-6) { u = dx / d * min; v = pz + dz / d * min; }
      else if (d <= 1e-6) u = -min;
    }
    // side netting: the lines |v| = H from the goal line to the back of the net
    if (u > 0 && u < D + r) {
      const av = Math.abs(v), sv = Math.sign(v) || 1;
      if (Math.abs(av - H) < r) v = sv * (av < H ? H - r : H + r);
    }
    // back netting: the line u = D across the goal
    if (Math.abs(v) < H && Math.abs(u - D) < r) {
      if (u < D) u = D - r;
      else { u = D + r; v += (Math.sign(v) || 1) * 0.04; }   // behind the net: work round it rather than stand stuck
    }
    p.pos.x = s * (P.HALF_L + u); p.pos.z = v;
  }

  // ---------- Touches on a free ball ----------
  freeBall() {
    const b = this.ball;
    if (b.owner || b.held) return;
    const by = b.pos.y;
    const fast = clamp((b.speed - 9) * 0.018, 0, 0.3);    // nobody sticks a foot on a 25 m/s ball from 60 cm away
    let best = null, bestScore = Infinity, kind = '';
    for (const p of this.players) {
      if (p.off || p.lock > 0) continue;
      if (p.isGK && p.act && (p.act.k === ACT.dive || p.act.k === ACT.catch || p.act.k === ACT.save)) continue;   // the keeper's hands are handled in keeperStep
      const a = p.act;
      if (a && (a.k === ACT.fall || a.k === ACT.slide || a.k === ACT.stumble || a.k === ACT.celebrate)) continue;
      // a kick that has just left this player's foot cannot come straight back to him
      if (this.lastKick && this.lastKick.p === p && this.time - this.lastKick.t < 0.3) continue;
      if (a && a.at != null && !a.done) continue;
      const dx = b.pos.x - p.pos.x, dz = b.pos.z - p.pos.z, d = hyp(dx, dz);
      let reach, how;
      if (by < 0.6) { reach = 0.62; how = 'feet'; }
      else if (by < 1.5) { reach = 0.5; how = 'chest'; }
      else if (by < 1.95 + p.y) { reach = 0.48; how = 'head'; }
      else continue;
      if (fast > 0 && !(this.lastKick && this.lastKick.target === p)) reach -= fast;
      if (d > reach) continue;
      // who gets there first: the nearest, the one who wants it, a defender in the way of a pass
      const score = d - (p.human >= 0 ? 0.15 : 0) - (p.ai.wantBall ? 0.1 : 0);
      if (score < bestScore) { bestScore = score; best = p; kind = how; }
    }
    if (!best) return;
    this.touch(best, kind);
  }

  // A player meets the free ball with his feet, chest or head
  touch(p, how) {
    const b = this.ball;
    const sp = b.speed;
    // a first-time kick he asked for (a volley, a first-time pass, a header at goal)
    const q = p.queued;
    p.queued = null;
    if (how === 'head') {
      if (this.checkOffside(p)) return;
      this.header(p, q);
      return;
    }
    const lk = this.lastKick;
    const shotBy = lk && lk.p.team !== p.team && ['shot', 'finesse', 'volley', 'chip', 'header'].includes(lk.kind) && this.time - lk.t < 1.5;
    const hard = shotBy && !p.isGK && sp > 11;
    if (hard) {
      // a shot hits a defender: blocked, either back the way it came or deflected on
      if (this.checkOffside(p)) return;
      const back = this.r() < 0.5;
      const a = Math.atan2(b.vel.x, b.vel.z) + (back ? Math.PI : 0) + (this.r() - 0.5) * (back ? 2.4 : 1.4);
      const s = sp * (back ? 0.18 + this.r() * 0.22 : 0.35 + this.r() * 0.25);
      b.kick(Math.sin(a) * s, 0.4 + this.r() * (how === 'feet' ? 2.5 : 4), Math.cos(a) * s);
      this.setTouch(p, false);
      p.start(ACT.block); p.act.busy = false;
      p.st.inter++;
      this.ev('block', { p: p.idx });
      return;
    }
    if (q && how === 'feet' && sp > 1.5) {
      if (this.checkOffside(p)) return;
      this.setTouch(p, false);
      b.owner = p; b.gotAt = this.time;
      Human.firstTime(this, p, q);
      return;
    }
    if (this.checkOffside(p)) return;
    // first touch: a hard or awkward ball can bounce off him
    const ctl = p.d.att.dri / 99;
    const pressure = this.pressureOn(p);
    let heavy = clamp(0.015 + Math.max(0, sp - 11) * 0.02 - ctl * 0.12 + pressure * 0.08 + (how === 'chest' ? 0.06 : 0), 0, 0.45);
    if (p.isGK && !this.backPass(p)) heavy *= 0.5;
    if (this.r() < heavy) {
      const a = p.facing + (this.r() - 0.5) * 1.4;
      const s = 2 + this.r() * 3 + sp * 0.12;
      b.kick(Math.sin(a) * s, how === 'chest' ? 1.2 : 0.3, Math.cos(a) * s);
      this.setTouch(p, false);
      this.ev('touch', { p: p.idx, heavy: true });
      return;
    }
    this.gainBall(p, how);
  }

  // He has the ball under control now
  gainBall(p, how = 'feet') {
    const b = this.ball;
    const prevOwner = b.owner;
    b.owner = p; b.held = null; b.gotAt = this.time;
    if (prevOwner && prevOwner !== p) { prevOwner.lock = Math.max(prevOwner.lock, 0.12); }
    this.setTouch(p, true);
    if (how === 'chest') { p.start(ACT.trap); p.act.busy = false; }
    p.touchPh = 0.25;
    this.ev('control', { p: p.idx, how });
  }

  // Record who touched the ball last (for throw-ins, corners, offside, goals and assists, and pass stats)
  setTouch(p, controlled) {
    const lk = this.lastKick;
    if (lk && lk.pass && lk.p !== p && !lk.counted) {
      lk.counted = true;
      if (lk.p.team === p.team) { lk.p.st.passOk++; lk.p.team.stats.passOk++; p.passFrom = lk.p; p.passFromT = this.time; }
      else if (controlled) { p.st.inter++; }
    }
    if (this.lastTouch && this.lastTouch.team !== p.team) {
      // an opponent played the ball: offside starts over
      this.offside = null;
    }
    if (this.lastTouch !== p) this.prevTouch = this.lastTouch;
    this.lastTouch = p;
    p.st.touches++;
    if (this.advantage && p.team.side !== this.advantage.side && controlled) this.advantage.lost = true;
  }
  backPass(gk) {
    const lk = this.lastKick;
    return !!(lk && lk.p.team === gk.team && lk.p !== gk && lk.kind !== 'header' && lk.kind !== 'throwin' && this.lastTouch === lk.p);
  }
  pressureOn(p) {
    let n = 0;
    for (const o of p.team.opp.on) { if (o.off) continue; const d = dist(o.pos, p.pos); if (d < 3) n += (3 - d) / 3; }
    return clamp(n, 0, 1.5);
  }

  // ---------- Kicking ----------
  // Start a kick. data: { to (point), target (player), power, aim, spin, elev }
  kick(p, kind, data = {}) {
    const k = ACT[kind] ?? ACT.pass;
    let at = CONTACT[kind] ?? 0.15;
    if (kind === 'shot' || kind === 'finesse') at += (data.power || 0.5) * 0.05;
    // turning to play it far from the way he faces takes longer
    const to = data.to || (data.target ? data.target.pos : null);
    let faceTo = p.facing;
    if (to) {
      faceTo = Math.atan2(to.x - p.pos.x, to.z - p.pos.z);
      const off = Math.abs(wrapA(faceTo - p.facing));
      if (kind !== 'throwin' && kind !== 'gkthrow' && kind !== 'gkkick') at += Math.max(0, off - 0.7) * 0.06;
      data.off = off;
    }
    const a = p.start(k, { at, data, kind, faceTo, foot: p.d.foot === 'L' ? -1 : 1 });
    a.busy = kind !== 'pass' && kind !== 'through';
    this.ev('windup', { p: p.idx, kind });
    return a;
  }

  // The foot meets the ball: work out where it goes
  strike(p, a) {
    const b = this.ball;
    const kind = a.kind, d = a.data || {};
    const mine = b.owner === p || b.held === p || (kind === 'volley' && hyp(b.pos.x - p.pos.x, b.pos.z - p.pos.z) < 1.4);
    if (!mine) return;          // the ball was taken off him during the wind-up
    const cpu = p.team.cpu ? p.team.diff.err : this.humanErr();
    const pressure = this.pressureOn(p);
    const off = d.off || 0;
    const pas = p.d.att.pas / 99, sho = p.d.att.sho / 99;
    const fromHands = b.held === p;
    b.owner = null; b.held = null;
    if (kind === 'gkthrow') b.pos.y = 1.1;
    if (kind === 'gkkick' && fromHands) b.pos.y = 0.75;   // a punt: dropped from his hands onto his foot
    if (kind === 'throwin') { b.pos.y = 2.0; this.entering = { until: this.time + 0.9 }; }   // in play once it comes over the line
    let v, spin = null, pass = true;
    const tgt = d.target || null;
    if (kind === 'pass' || kind === 'through' || kind === 'gkthrow' || (kind === 'throwin' && !d.long)) {
      const pw = d.power ?? 0.4;
      // lead the receiver: where will he be when the ball gets there?
      let to = d.to ? { ...d.to } : tgt ? { ...tgt.pos } : { x: b.pos.x + Math.sin(p.facing) * 15, z: b.pos.z + Math.cos(p.facing) * 15 };
      const v1 = kind === 'through' ? 3.2 + pw * 4 : kind === 'throwin' ? 4 : 4.2 + pw * 5;
      if (tgt) {
        for (let i = 0; i < 3; i++) {
          const dd = hyp(to.x - b.pos.x, to.z - b.pos.z);
          const t = rollTime(rollSpeedFor(dd, v1), v1);
          const lead = kind === 'through' ? 1 : 0.55;
          to.x = tgt.pos.x + tgt.vel.x * t * lead; to.z = tgt.pos.z + tgt.vel.z * t * lead;
          if (kind === 'through' && d.run) { to.x += d.run.x * (2 + t * 1.5); to.z += d.run.z * (2 + t * 1.5); }
        }
      }
      to.x = clamp(to.x, -P.HALF_L + 0.5, P.HALF_L - 0.5); to.z = clamp(to.z, -P.HALF_W + 0.5, P.HALF_W - 0.5);
      const dd = hyp(to.x - b.pos.x, to.z - b.pos.z);
      let v0 = rollSpeedFor(dd, v1);
      if (kind === 'throwin') v0 = Math.min(v0, 14);
      const errA = gauss(this.r) * (0.03 + (1 - pas) * 0.085) * (1 + pressure * 0.4 + Math.max(0, off - 1.2) * 0.5) * cpu * (kind === 'through' ? 1.2 : 1);
      v0 *= 1 + gauss(this.r) * 0.05 * cpu;
      const ang = Math.atan2(to.x - b.pos.x, to.z - b.pos.z) + errA;
      if (kind === 'gkthrow' || kind === 'throwin') {
        // thrown: a short flight, then it rolls
        const lift = kind === 'throwin' ? 3.2 : 2.2;
        v = { x: Math.sin(ang) * v0 * 0.86, y: lift, z: Math.cos(ang) * v0 * 0.86 };
      } else v = { x: Math.sin(ang) * v0, y: 0, z: Math.cos(ang) * v0 };
    } else if (kind === 'lob' || kind === 'cross' || kind === 'clear' || kind === 'gkkick' || (kind === 'throwin' && d.long)) {
      let to = d.to ? { ...d.to } : tgt ? { ...tgt.pos } : { x: b.pos.x + Math.sin(p.facing) * 30, z: b.pos.z + Math.cos(p.facing) * 30 };
      if (tgt && kind !== 'clear') { to.x += tgt.vel.x * 1.1; to.z += tgt.vel.z * 1.1; }
      const elev = d.elev ?? (kind === 'cross' ? 0.42 : kind === 'clear' ? 0.62 : kind === 'gkkick' ? 0.6 : kind === 'throwin' ? 0.5 : 0.55);
      const errM = (0.6 + hyp(to.x - b.pos.x, to.z - b.pos.z) * 0.06) * (1.3 - pas * 0.75) * (1 + pressure * 0.4) * cpu * (kind === 'clear' ? 2.2 : 1);
      to.x += gauss(this.r) * errM; to.z += gauss(this.r) * errM;
      v = this.loft(b.pos, to, elev, kind === 'throwin' ? 18 : 38);
      if (kind === 'throwin') v.y += 0.5;
    } else {
      // shots
      pass = false;
      v = this.shotVel(p, kind, d, cpu, pressure, sho);
      spin = v.spin || null;
    }
    b.kick(v.x, v.y, v.z, spin);
    b.kickedAt = this.time;
    const isPass = pass && kind !== 'clear';
    this.lastKick = { p, kind, t: this.time, pass: isPass, target: tgt, counted: false, from: { x: b.pos.x, z: b.pos.z } };
    if (isPass) { p.st.passes++; p.team.stats.passes++; }
    if (tgt && tgt.team === p.team) { tgt.ai.receiving = this.time; }
    this.setTouchKick(p, kind);
    this.ev('kick', { p: p.idx, kind, s: hyp(v.x, v.y, v.z) });
    if (this.advantage && this.advantage.side !== p.team.side) this.advantage.lost = true;
    // the human who passed now controls the player he passed to (as in every football game)
    if (isPass && tgt && tgt.team === p.team) Human.passMade(this, p, tgt);
  }
  setTouchKick(p, kind) {
    // a kick is a touch: offside is judged now for this team's players (not from throw-ins, goal kicks or corners)
    const restartKick = this.restartKick;
    this.restartKick = null;
    if (this.lastTouch && this.lastTouch.team !== p.team) this.offside = null;
    if (this.lastTouch !== p) this.prevTouch = this.lastTouch;
    this.lastTouch = p;
    p.st.touches++;
    const team = p.team, opp = team.opp;
    if (restartKick === 'throwin' || restartKick === 'goalkick' || restartKick === 'corner') { this.offside = null; return; }
    const us = opp.active().map((o) => team.dir * o.pos.x).sort((x, y) => y - x);
    const second = us.length > 1 ? us[1] : P.HALF_L;
    const ballU = team.dir * this.ball.pos.x;
    const set = new Set();
    for (const q of team.active()) {
      if (q === p) continue;
      const qu = team.dir * q.pos.x;
      if (qu > 0.2 && qu > ballU + 0.25 && qu > second + 0.25) set.add(q);
    }
    this.offside = set.size ? { side: team.side, set, line: second, at: this.time } : null;
  }
  skillMove(p, type, side) { Human.startSkill(this, p, type, side); }

  // The launch for a lofted ball that first lands at `to`
  loft(from, to, elev, maxV = 38) {
    const dx = to.x - from.x, dz = to.z - from.z, want = hyp(dx, dz);
    const a = Math.atan2(dx, dz);
    let lo = 3, hi = maxV;
    const land = (v) => {
      let out = 0;
      simulate({ x: from.x, y: Math.max(from.y, R), z: from.z }, { x: Math.sin(a) * Math.cos(elev) * v, y: Math.sin(elev) * v, z: Math.cos(a) * Math.cos(elev) * v }, null, 6, (p, t, vel) => {
        if (t > 0.05 && p.y <= R + 0.01 && vel.y <= 0.5) { out = hyp(p.x - from.x, p.z - from.z); return false; }
        return true;
      });
      return out;
    };
    for (let i = 0; i < 14; i++) { const m = (lo + hi) / 2; if (land(m) < want) lo = m; else hi = m; }
    const v = (lo + hi) / 2;
    return { x: Math.sin(a) * Math.cos(elev) * v, y: Math.sin(elev) * v, z: Math.cos(a) * Math.cos(elev) * v };
  }

  // The assists' help to a human on the ball against the computer's tackles (a smaller chance to lose it)
  carryHelp(car) { if (car.human == null || car.human < 0) return 0; const a = this.o.assist == null ? 2 : this.o.assist; return a > 1 ? 0.14 : a > 0 ? 0.06 : 0; }
  // How much a human side's kicks miss by: less with the assists on
  humanErr() { const a = this.o.assist == null ? 2 : this.o.assist; return a > 1 ? 0.72 : a > 0 ? 0.86 : 1; }
  // A shot: aimed at a spot in the goal (d.aim = { z, y } in the goal mouth), with the shooter's error
  shotVel(p, kind, d, cpu, pressure, sho) {
    const b = this.ball, team = p.team;
    const gx = team.goalX;
    const power = clamp(d.power ?? 0.7, 0.1, 1);
    const dGoal = hyp(gx - b.pos.x, b.pos.z);
    let tz = clamp(d.aim ? d.aim.z : 0, -P.GOAL_HALF + 0.25, P.GOAL_HALF - 0.25);
    let ty = clamp(d.aim ? d.aim.y : 0.5, 0.15, P.GOAL_H - 0.25);
    const shp = p.d.att.sho / 99;
    let speed = (15 + 17 * power) * (0.78 + 0.22 * shp);
    if (kind === 'finesse') speed *= 0.82;
    if (kind === 'penalty') speed = (17 + 10 * power) * (0.85 + 0.15 * shp);
    // how far off target it goes, in metres at the goal
    let err = (0.55 + dGoal * 0.05) * (1.3 - sho * 0.85) * (1 + pressure * 0.55) * cpu;
    err *= 1 + Math.max(0, (d.off || 0) - 1.0) * 0.6;          // shooting across his body or on the turn
    if (kind === 'finesse') err *= 0.78;
    if (kind === 'volley') err *= 1.35;
    if (kind === 'penalty') err = 0.22 + (1 - sho) * 0.35;
    const easy = !p.team.cpu && (this.o.assist == null || this.o.assist > 1);
    if (power > 0.86) { ty += (power - 0.86) * (kind === 'penalty' ? 4.5 : easy ? 3.5 : 6); err *= 1 + (power - 0.86) * (easy ? 1.2 : 2); }
    if (power < 0.25) { ty = Math.min(ty, 0.3); }
    tz += gauss(this.r) * err; ty += gauss(this.r) * err * 0.55;
    ty = Math.max(0.12, ty);
    if (kind === 'chip') {
      // over the keeper: a high arc that drops under the bar
      const v = this.loft(b.pos, { x: gx + team.dir * 1.2, z: tz }, 0.82 + (1 - power) * 0.1, 30);
      this.recordShot(p, team, b, tz, 1.5);
      return v;
    }
    // curl: a finesse shot bends in toward the far post
    let spin = null;
    if (kind === 'finesse' || (d.curl && kind !== 'penalty')) {
      const side = Math.sign(tz - b.pos.z * 0.3) || 1;
      const s = (kind === 'finesse' ? 34 : 18) * side * team.dir * -1;
      spin = { x: 0, y: s, z: 0 };
    }
    if (kind === 'shot' && power > 0.7 && !d.curl) {
      // a driven shot dips a little (topspin about the axis across its flight)
      const a = Math.atan2(gx - b.pos.x, tz - b.pos.z);
      spin = { x: Math.cos(a) * 14, y: 0, z: -Math.sin(a) * 14 };
    }
    // aim so the flight (gravity, drag and curl) passes through the target point
    const aimed = this.aimFlight(b.pos, gx, tz, ty, speed, spin);
    const yaw = aimed.yaw, pitch = aimed.pitch;
    const v = { x: Math.sin(yaw) * Math.cos(pitch) * speed, y: Math.sin(pitch) * speed, z: Math.cos(yaw) * Math.cos(pitch) * speed, spin };
    this.recordShot(p, team, b, tz, ty, power);
    return v;
  }
  // The launch angles that send a ball struck at `speed` (with spin) through the point (gx, ty, tz) on the goal line,
  // found by Newton steps on a simulated flight (drag, gravity, curl and any bounce on the way)
  aimFlight(from, gx, tz, ty, speed, spin) {
    const Dx = gx - from.x;
    let yaw = Math.atan2(Dx, tz - from.z);
    const L = hyp(Dx, tz - from.z);
    let pitch = clamp(Math.atan2(ty - from.y, L) + 0.5 * P.G * (L / speed) / speed, -0.08, 0.7);
    const dir = Math.sign(Dx) || 1;
    for (let i = 0; i < 8; i++) {
      let hit = null;
      const v0 = { x: Math.sin(yaw) * Math.cos(pitch) * speed, y: Math.sin(pitch) * speed, z: Math.cos(yaw) * Math.cos(pitch) * speed };
      simulate(from, v0, spin, 3, (q) => { if (dir * (q.x - gx) >= -0.02) { hit = { z: q.z, y: q.y }; return false; } return true; });
      if (!hit) break;
      const ez = tz - hit.z, ey = ty - hit.y;
      if (Math.abs(ez) < 0.04 && Math.abs(ey) < 0.04) break;
      // how far the crossing point moves along the goal line per radian of yaw, and up per radian of pitch
      const sy = Math.sin(yaw), dzdy = -Dx / Math.max(0.05, sy * sy);
      yaw += clamp(ez / dzdy, -0.25, 0.25) * 0.9;
      const dydp = L * (1 + Math.tan(pitch) ** 2);
      pitch = clamp(pitch + clamp(ey / dydp, -0.15, 0.15) * 0.9, -0.08, 0.7);
    }
    return { yaw, pitch };
  }
  recordShot(p, team, b, tz, ty, power = 0.6) {
    p.st.shots++; team.stats.shots++;
    const xg = this.xg(p, b.pos);
    team.stats.xg += xg;
    const onTarget = Math.abs(tz) < P.GOAL_HALF - 0.05 && ty < P.GOAL_H - 0.05;
    if (onTarget) { p.st.sot++; team.stats.sot++; }
    this.shotInfo = { p, t: this.time, onTarget, xg };
    this.ev('shot', { p: p.idx, xg, power, onTarget });
    // the pass that set it up was a key pass
    if (p.passFrom && this.time - (p.passFromT || 0) < 4 && p.passFrom.team === team) p.passFrom.st.keyPasses++;
  }
  // Chance of a shot from here going in (for the CPU's decisions and the stats)
  xg(p, pos) {
    const v = xgAt(p.team.goalX - pos.x, pos.z) * (1 - clamp(this.pressureOn(p) * 0.25, 0, 0.4));
    return clamp(v, 0.005, 0.9);
  }

  // ---------- Headers ----------
  header(p, q) {
    const b = this.ball, team = p.team;
    const gx = team.goalX;
    const dGoal = hyp(gx - b.pos.x, b.pos.z);
    const attacking = team.inTheirBox(b.pos.x, b.pos.z) || dGoal < 15;
    const def = team.inOwnBox(b.pos.x, b.pos.z) || -team.dir * b.pos.x > P.HALF_L - 25;
    const hq = (p.d.att.phy + p.d.att.sho) / 198;
    let vx, vy, vz;
    if ((q && q.k === 'shot') || (attacking && !q)) {
      // header at goal: down toward a corner
      const gk = team.opp.gk;
      const tz = gk && gk.pos.z > 0 ? -P.GOAL_HALF + 0.6 : P.GOAL_HALF - 0.6;
      const err = (0.6 + dGoal * 0.06) * (1.3 - hq * 0.8) * (team.cpu ? team.diff.err : 1);
      const z = tz + gauss(this.r) * err, y = 0.5 + Math.abs(gauss(this.r)) * err * 0.6;
      const s = 11 + 7 * hq;
      const a = Math.atan2(gx - b.pos.x, z - b.pos.z);
      const t = dGoal / s;
      vx = Math.sin(a) * s; vz = Math.cos(a) * s; vy = (y - b.pos.y) / t + 0.5 * P.G * t * 0.9;
      p.st.shots++; team.stats.shots++;
      const onT = Math.abs(z) < P.GOAL_HALF && y < P.GOAL_H;
      if (onT) { p.st.sot++; team.stats.sot++; }
      const xg = this.xg(p, b.pos) * 0.6;
      team.stats.xg += xg;
      this.shotInfo = { p, t: this.time, onTarget: onT, xg };
      this.ev('shot', { p: p.idx, xg, header: true, onTarget: onT });
      this.lastKick = { p, kind: 'header', t: this.time, pass: false, counted: true, from: { x: b.pos.x, z: b.pos.z } };
    } else {
      // a defensive header goes high and away; otherwise nod it on to a team-mate
      let a, s;
      const mate = !def ? AI.bestHeaderTarget(this, p) : null;
      if (mate) { a = angTo(b.pos, mate.pos); s = clamp(dist(b.pos, mate.pos) * 0.75, 6, 14); }
      else { a = Math.atan2(team.dir, 0) + (this.r() - 0.5) * 1.4; s = 12 + this.r() * 5; }
      vx = Math.sin(a) * s; vz = Math.cos(a) * s; vy = 4 + this.r() * 3;
      this.lastKick = { p, kind: 'header', t: this.time, pass: !!mate, target: mate, counted: false, from: { x: b.pos.x, z: b.pos.z } };
      if (mate) { p.st.passes++; team.stats.passes++; }
    }
    b.kick(vx, vy, vz);
    this.setTouchKick(p, 'header');
    if (!p.act || p.act.k !== ACT.header) { p.start(ACT.header); }
    p.act.busy = false; p.act.hit = true;
    if (p.y < 0.05 && b.pos.y > 1.9) { p.vy = 3.2; p.y = 0.001; }
    this.ev('header', { p: p.idx });
  }

  // ---------- Tackles ----------
  tackle(p, standing = true, dir = null) {
    if (p.busy || p.off) return false;
    if (standing) { p.start(ACT.tackle, { faceTo: dir ?? p.facing }); }
    else {
      const sp = Math.max(p.speed, 5.5) + 1.2;
      p.start(ACT.slide, { dir: dir ?? p.facing, sp });
    }
    this.ev(standing ? 'tackle' : 'slide', { p: p.idx });
    return true;
  }
  resolveTackle(p) {
    const b = this.ball, a = p.act;
    const fx = p.pos.x + Math.sin(p.facing) * 0.62, fz = p.pos.z + Math.cos(p.facing) * 0.62;
    const db = hyp(b.pos.x - fx, b.pos.z - fz);
    const car = b.owner;
    p.st.tackles++; p.team.stats.tackles++;
    if (b.held || b.pos.y > 0.7) { a.missed = true; return; }
    const reach = a.assist > 1 ? 0.95 : a.assist ? 0.85 : 0.75;
    if (db < reach) {
      if (!car || car.team === p.team) { if (!car) this.gainBall(p); return; }
      const behind = Math.cos(wrapA(car.facing - p.facing)) > 0.45;
      const skill = car.act && car.act.k === ACT.skill && car.act.evade;
      const still = car.speed < 1.6 && !car.shield;          // standing on the ball invites the tackle
      let ch = 0.56 + (p.d.att.def - car.d.att.dri) / 99 * 0.75 + (p.jockey ? 0.08 : 0) - (skill ? 0.5 : 0) - (behind ? 0.12 : 0) - (car.shield ? 0.15 : 0) + (still ? 0.2 : 0);
      ch -= this.carryHelp(car);
      if (p.team.cpu) ch *= 0.85 + p.team.diff.tackle * 0.2;
      if (this.r() < ch) {
        p.st.tackleOk++;
        car.start(ACT.stumble); car.lock = 0.3;
        if (this.r() < 0.55) this.gainBall(p, 'tackle');
        else { b.owner = null; const ang = p.facing + (this.r() - 0.5) * 1.8; const s = 3 + this.r() * 4; b.kick(Math.sin(ang) * s, 0, Math.cos(ang) * s); this.setTouch(p, false); }
        this.ev('tackleWon', { p: p.idx, v: car.idx });
      } else {
        a.missed = true;
        if (behind && this.r() < 0.3) this.foul(p, car, 'trip', 0.25);
      }
    } else if (car && car.team !== p.team && hyp(car.pos.x - fx, car.pos.z - fz) < 0.62) {
      // missed the ball and caught the man
      a.missed = true;
      if (this.r() < 0.5) this.foul(p, car, 'trip', 0.2);
    } else a.missed = true;
  }
  slideContact(p, a) {
    const b = this.ball;
    const dx = Math.sin(a.dir), dz = Math.cos(a.dir);
    const lx = p.pos.x + dx * 0.75, lz = p.pos.z + dz * 0.75;
    if (!a.gotBall && !b.held && b.pos.y < 0.55 && hyp(b.pos.x - lx, b.pos.z - lz) < 0.72) {
      a.gotBall = true;
      const car = b.owner;
      b.owner = null;
      const ang = a.dir + (this.r() - 0.5) * 1.1, s = 4 + this.r() * 5;
      b.kick(Math.sin(ang) * s, 0.2, Math.cos(ang) * s);
      this.setTouch(p, false);
      p.st.tackles++; p.st.tackleOk++; p.team.stats.tackles++;
      if (car && car.team !== p.team) { if (this.r() < 0.35) { car.start(ACT.fall, { clean: true }); car.lock = 0.9; } else { car.start(ACT.stumble); car.lock = 0.3; } }
      this.ev('tackleWon', { p: p.idx, slide: true });
      return;
    }
    if (a.gotBall || a.fouled) return;
    for (const o of p.team.opp.on) {
      if (o.off || (o.act && o.act.k === ACT.fall)) continue;
      if (hyp(o.pos.x - lx, o.pos.z - lz) < 0.7 || hyp(o.pos.x - p.pos.x, o.pos.z - p.pos.z) < 0.55) {
        a.fouled = true;
        const behind = Math.cos(wrapA(o.facing - a.dir)) > 0.4;
        const sev = behind ? 0.75 : 0.38;
        p.st.tackles++;
        this.foul(p, o, 'slide', sev);
        return;
      }
    }
  }

  // ---------- Fouls, cards, advantage ----------
  foul(off, vic, kind, severity) {
    if (this.state !== 'play') return;
    const b = this.ball;
    off.st.fouls++; off.team.stats.fouls++;
    vic.start(ACT.fall, { foul: true }); vic.lock = 1.1;
    if (b.owner === vic) { const a = vic.facing; b.kick(Math.sin(a) * 2, 0, Math.cos(a) * 2); }
    const spot = { x: vic.pos.x, z: vic.pos.z };
    const pen = off.team.inOwnBox(spot.x, spot.z);
    // denying an obvious goal-scoring opportunity: through on goal, nobody else back but the keeper
    const vt = vic.team, toGoal = hyp(vt.goalX - spot.x, spot.z);
    const backs = off.team.active().filter((q) => !q.isGK && q !== off && vt.dir * q.pos.x > vt.dir * spot.x - 1);
    const dogso = toGoal < 28 && Math.abs(spot.z) < 22 && backs.length === 0 && (b.owner === vic || hyp(b.pos.x - vic.pos.x, b.pos.z - vic.pos.z) < 3);
    let card = null;
    const r = this.r();
    if (dogso && !pen) card = 'red';
    else if (dogso && pen) card = kind === 'slide' && severity > 0.6 ? 'red' : 'yellow';
    else if (r < severity * 0.05) card = 'red';
    else if (r < severity * 0.45) card = 'yellow';
    if (this.practice) card = null;
    this.ev('foul', { p: off.idx, v: vic.idx, pen, card });
    if (card) this.cardQueue.push({ p: off, card });
    // advantage: not for penalties; only if the fouled side will keep the ball in the other half
    const mates = vt.active().filter((q) => q !== vic && !q.busy && dist(q.pos, b.pos) < 7);
    const opps = off.team.active().filter((q) => q !== off && dist(q.pos, b.pos) < Math.min(...mates.map((m) => dist(m.pos, b.pos)), 99));
    if (!pen && mates.length && !opps.length && vt.dir * spot.x > 5 && !this.practice) {
      this.advantage = { side: vt.side, until: this.time + 2.2, spot, lost: false };
      this.ev('advantage', { side: vt.side });
      return;
    }
    this.whistle({ kind: pen ? 'penalty' : 'freekick', side: vt.side, x: spot.x, z: spot.z });
  }
  checkAdvantage() {
    const A = this.advantage;
    if (!A) return;
    const holder = this.ball.owner;
    if (A.lost || (holder && holder.team.side !== A.side)) {
      this.advantage = null;
      this.whistle({ kind: 'freekick', side: A.side, x: A.spot.x, z: A.spot.z });
      return;
    }
    if (this.time > A.until) { this.advantage = null; this.ev('advantagePlayed', { side: A.side }); }
  }
  showCards() {
    for (const c of this.cardQueue) {
      const p = c.p;
      if (p.off) continue;
      if (c.card === 'yellow') {
        p.yellow++;
        p.team.stats.yellow++;
        if (p.yellow >= 2) { this.sendOff(p, true); continue; }
        this.cards.push({ side: p.team.side, min: this.minute, name: p.d.last, card: 'yellow' });
        this.ev('card', { p: p.idx, card: 'yellow' });
      } else this.sendOff(p, false);
      this.stoppage += 25;
    }
    this.cardQueue = [];
  }
  sendOff(p, second) {
    p.team.stats.red++;
    this.cards.push({ side: p.team.side, min: this.minute, name: p.d.last, card: second ? 'second' : 'red' });
    this.ev('card', { p: p.idx, card: second ? 'second' : 'red' });
    p.start(ACT.walkoff); p.act.busy = true;
    p.offAt = this.time;
    if (this.ball.owner === p) this.looseBall(p, 1);
    for (const h of Object.values(this.hum)) if (h.player === p) h.player = null;
    // the player walks off; he is gone from the pitch at the restart
    p.leaving = true;
  }

  // ---------- The keeper's hands ----------
  keeperStep() {
    const b = this.ball;
    if (b.owner || b.held) return;
    for (const t of this.teams) {
      const gk = t.gk;
      if (!gk || gk.lock > 0) continue;
      if (!t.inOwnBox(b.pos.x, b.pos.z) && !t.inOwnBox(gk.pos.x, gk.pos.z)) continue;
      const a = gk.act;
      // where his hands can reach: standing, or stretched along a dive
      let hx = gk.pos.x, hz = gk.pos.z, hy = 1.2 + gk.y, reach = 0.75;
      if (a && a.k === ACT.dive) {
        const u = clamp((a.t - a.go) / Math.max(0.05, a.dur), 0, 1);
        hx += Math.sin(a.dir) * 0.7 * u; hz += Math.cos(a.dir) * 0.7 * u;
        hy = lerp(1.1, a.high ? 2.2 : a.low ? 0.35 : 1.2, u) + gk.y * 0.4;
        reach = 0.6 + 0.25 * u;
      }
      const dx = b.pos.x - hx, dz = b.pos.z - hz;
      const dy = Math.max(0, Math.abs(b.pos.y - hy) - (a && a.k === ACT.dive ? 0.4 : 0.95));
      const d = Math.sqrt(dx * dx + dz * dz + dy * dy);
      if (d > reach) continue;
      if (b.pos.y > 2.7 + gk.y) continue;
      if (this.lastKick && this.lastKick.p === gk && this.time - this.lastKick.t < 0.5) continue;
      // a back-pass from a team-mate's foot cannot be handled: he plays it with his feet like anyone else
      if (this.backPass(gk) && b.pos.y < 0.6) continue;
      if (!t.inOwnBox(b.pos.x, b.pos.z)) continue;
      if (this.checkOffside(gk)) return;
      // at full stretch a hard shot can still beat him (a fingertip that only takes the pace off it)
      if (a && a.k === ACT.dive && gk.ai.tipT !== this.lastKick?.t) {
        gk.ai.tipT = this.lastKick ? this.lastKick.t : this.time;
        const stretch = d / reach, sp = b.speed;
        const miss = clamp((stretch - 0.55) / 0.45, 0, 1) * clamp((sp - 12) / 14, 0, 1) * (0.75 - 0.25 * ((gk.d.gk ? gk.d.gk.div : 60) / 99)) / (t.cpu ? t.diff.keeper : 1);
        if (this.r() < miss) {
          b.vel.x *= 0.82; b.vel.z *= 0.82; b.vel.y = b.vel.y * 0.8 + 0.4;
          this.ev('fingertip', { p: gk.idx });
          return;
        }
      }
      this.save(gk, a && a.k === ACT.dive);
      return;
    }
  }
  save(gk, diving) {
    const b = this.ball, t = gk.team;
    const sp = b.speed;
    const shot = this.shotInfo && this.time - this.shotInfo.t < 2.5 && this.shotInfo.p.team !== t;
    const han = gk.d.gk ? gk.d.gk.han / 99 : 0.5;
    const catchable = sp < (diving ? 13 + han * 10 : 18 + han * 12) && b.pos.y < 2.4;
    const kq = t.cpu ? t.diff.keeper : 1;
    if (catchable && this.r() < 0.86 * kq + 0.1) {
      b.owner = null; b.held = gk;
      b.vel.x = b.vel.y = b.vel.z = 0;
      this.setTouch(gk, true);
      if (!gk.act || gk.act.k !== ACT.dive) { gk.start(ACT.catch); gk.act.busy = true; }
      gk.act.caught = true;
      gk.holdT = 0;
      if (shot && this.shotInfo.onTarget) { gk.st.saves++; t.stats.saves++; }
      this.ev('save', { p: gk.idx, caught: true, shot });
      this.offside = null;
      return;
    }
    // parried: pushed away from the goal and out to the side, or tipped round the post or over the bar
    const side = Math.sign(b.pos.z - gk.pos.z) || (this.r() < 0.5 ? -1 : 1);
    const nearFrame = Math.abs(b.pos.z) > P.GOAL_HALF - 1.2 || b.pos.y > P.GOAL_H - 0.6;
    if (shot && (nearFrame ? this.r() < 0.6 : this.r() < 0.22)) {
      const over = b.pos.y > P.GOAL_H - 0.6 && Math.abs(b.pos.z) < P.GOAL_HALF - 1;
      const s2 = sp * (0.35 + this.r() * 0.2);
      // on past the frame (the ball keeps going toward the goal line, now wide or high)
      const vx = -t.dir * s2 * 0.8, vz = over ? b.vel.z * 0.3 : side * s2 * 0.75;
      b.kick(vx, over ? 4.5 + this.r() * 2 : 1 + this.r() * 2, vz);
    } else {
      const s = sp * (0.25 + this.r() * 0.25);
      const ang = Math.atan2(t.dir, 0) + side * (0.6 + this.r() * 0.8);
      b.kick(Math.sin(ang) * s, 1 + this.r() * 4, Math.cos(ang) * s);
    }
    this.setTouch(gk, false);
    if (!gk.act || gk.act.k !== ACT.dive) { gk.start(b.pos.y > 2 ? ACT.punch : ACT.save); }
    gk.act.parried = true;
    if (shot && this.shotInfo.onTarget) { gk.st.saves++; t.stats.saves++; }
    this.lastKick = { p: gk, kind: 'save', t: this.time, pass: false, counted: true, from: { x: b.pos.x, z: b.pos.z } };
    this.ev('save', { p: gk.idx, caught: false, shot });
  }
  dive(gk, tx, tz, ty, delay) {
    // dive toward (tx, tz) at height ty, starting after `delay`
    if (gk.busy) return;
    const dv = (gk.d.gk ? gk.d.gk.div : 60) / 99;
    const kq = gk.team.cpu ? gk.team.diff.keeper : 1;
    const dx = tx - gk.pos.x, dz = tz - gk.pos.z;
    const d = hyp(dx, dz);
    const speed = (3.4 + 2.6 * dv) * kq;
    const dur = clamp(d / speed, 0.18, 0.6);
    const dir = Math.atan2(dx, dz);
    const high = ty > 1.6, low = ty < 0.6;
    const a = gk.start(ACT.dive, { go: delay, dur, dir, high, low, vx: Math.sin(dir) * Math.min(speed, d / dur), vz: Math.cos(dir) * Math.min(speed, d / dur), vy: high ? 3.4 : low ? 0 : 1.4, side: Math.sign(dz * gk.team.dir) || 1 });
    a.busy = true;
    this.ev('dive', { p: gk.idx });
  }

  // ---------- Ball events: posts, bar, net ----------
  ballEvents() {
    for (const e of this.ball.events) {
      if (e.k === 'post' || e.k === 'bar') this.ev('woodwork', { s: e.s, bar: e.k === 'bar' });
      else if (e.k === 'net') this.ev('net', { x: e.x, y: e.y, z: e.z, s: e.s, nx: e.nx, nz: e.nz });
      else if (e.k === 'bounce' && e.s > 2) this.ev('bounce', { s: e.s });
    }
  }

  // ---------- Goals and the ball going out ----------
  checkBall() {
    const b = this.ball, p = b.pos;
    if (b.held) return;
    const ax = Math.abs(p.x);
    if (ax > P.HALF_L + R) {
      const s = Math.sign(p.x);
      const defending = this.teams.find((t) => Math.sign(t.ownX) === s);
      const attacking = defending.opp;
      if (Math.abs(p.z) < P.GOAL_HALF && p.y < P.GOAL_H) { this.scored(attacking); return; }
      if (this.practice) { Human.practiceReset(this); return; }
      const last = this.lastTouch;
      if (last && last.team === defending) this.whistle({ kind: 'corner', side: attacking.side, x: s * (P.HALF_L - 0.25), z: Math.sign(p.z) * (P.HALF_W - 0.25) });
      else this.whistle({ kind: 'goalkick', side: defending.side, x: s * (P.HALF_L - P.SIX_L), z: Math.sign(p.z || 1) * (P.SIX_HALF - 2) });
      return;
    }
    if (this.entering && Math.abs(p.z) <= P.HALF_W) this.entering = null;
    if (Math.abs(p.z) > P.HALF_W + R) {
      if (this.entering && this.time < this.entering.until && !b.owner) return;
      if (this.entering) {
        // a throw that never came onto the pitch: the other side takes it
        const thrower = this.lastTouch;
        this.entering = null;
        this.whistle({ kind: 'throwin', side: thrower ? 1 - thrower.team.side : 0, x: clamp(p.x, -P.HALF_L + 1, P.HALF_L - 1), z: Math.sign(p.z) * P.HALF_W });
        return;
      }
      if (this.practice) { Human.practiceReset(this); return; }
      const last = this.lastTouch;
      const side = last ? 1 - last.team.side : 0;
      this.whistle({ kind: 'throwin', side, x: clamp(p.x, -P.HALF_L + 1, P.HALF_L - 1), z: Math.sign(p.z) * P.HALF_W });
    }
  }

  scored(team) {
    const b = this.ball;
    const last = this.lastTouch;
    const own = !!(last && last.team !== team);
    const pen = this.restartKind === 'penalty' && this.time - (b.kickedAt || 0) < 3 && this.lastKick && this.lastKick.kind === 'penalty';
    this.score[team.side]++;
    let scorer = own ? last : last;
    let assist = null;
    if (!own && last) {
      last.st.goals++;
      const pf = last.passFrom;
      if (pf && pf.team === team && pf !== last && this.time - (last.passFromT || 0) < 8) { assist = pf; pf.st.assists++; }
    }
    const opp = team.opp;
    if (opp.gk) opp.gk.st.conceded++;
    const g = { side: team.side, min: Math.min(this.minute + 1, [0, 45, 90, 105, 120][this.half] + 15), name: scorer ? scorer.d.last : '', own, pen, scorer: scorer ? scorer.idx : -1, assist: assist ? assist.idx : -1, clock: this.clockText() };
    this.goals.push(g);
    this.ev('goal', g);
    this.state = 'goal'; this.stateT = 0;
    this.advantage = null; this.offside = null; this.cardQueue = this.cardQueue.filter((c) => c.card === 'red' || c.card === 'yellow');
    this.stoppage += 45;
    // celebrations: the scorer runs off toward the corner flag, his team-mates chase him; the other side trudges back
    if (this.practice) return;
    const cx = team.goalX * 0.88, cz = (b.pos.z > 0 ? 1 : -1) * P.HALF_W * 0.85;
    for (const q of team.active()) {
      if (q === scorer && !own) q.start(ACT.celebrate, { run: true, to: { x: cx, z: cz }, style: Math.floor(this.r() * 5) });
      else q.start(ACT.celebrate, { run: false, follow: own ? null : scorer ? scorer.idx : null, style: -1 });
      q.act.busy = true;
    }
    for (const q of opp.active()) { q.start(ACT.dejected); q.act.busy = true; }
    if (b.owner) b.owner = null;
  }

  goalStep(dt) {
    // the ball drops in the net; everyone celebrates
    for (const p of this.players) {
      const a = p.act;
      if (a && a.k === ACT.celebrate) {
        if (a.run) { const d = dist(p.pos, a.to); p.want.x = (a.to.x - p.pos.x) / (d || 1); p.want.z = (a.to.z - p.pos.z) / (d || 1); p.wantSp = d > 2 ? 7 : 0; p.sprint = true; }
        else if (a.follow != null) { const f = this.players[a.follow]; const d = dist(p.pos, f.pos); p.want.x = (f.pos.x - p.pos.x) / (d || 1); p.want.z = (f.pos.z - p.pos.z) / (d || 1); p.wantSp = d > 2.2 ? 6.5 : 0; p.sprint = true; }
        else p.wantSp = 0;
      } else if (a && a.k === ACT.dejected) { p.wantSp = 1.2; p.want.x = -p.team.dir; p.want.z = 0; }
      else p.wantSp = 0;
      this.tickAct(p, dt);
      p.move(dt);
    }
    this.collide(dt);
    this.ball.step(dt);
    this.ballEvents();
    const wait = this.o.replays ? 30 : 6.5;
    if (this.stateT > wait || (this.stateT > 3.2 && this.goalDone)) {
      this.goalDone = false;
      const conceding = this.goals[this.goals.length - 1].side === 0 ? 1 : 0;
      for (const p of this.players) if (p.act && (p.act.k === ACT.celebrate || p.act.k === ACT.dejected)) p.act = null;
      if (this.timeUp()) { this.endHalf(); return; }
      this.setupRestart({ kind: 'kickoff', side: conceding, x: 0, z: 0 });
    }
  }
  // the app calls this when its replay is over
  resume() {
    if (this.state === 'goal') this.goalDone = true;
    else if (this.state === 'halftime') this.secondHalf();
    else if (this.state === 'fulltime') this.afterFullTime();
  }

  // ---------- Whistles and restarts ----------
  whistle(restart) {
    if (this.state !== 'play') return;
    this.pending = restart;
    this.state = 'stopped'; this.stateT = 0;
    this.advantage = null;
    this.ev('whistle', { kind: restart.kind, side: restart.side, foul: restart.kind === 'freekick' || restart.kind === 'penalty' });
    if (restart.kind === 'corner') this.teams[restart.side].stats.corners++;
    if (restart.offside) this.teams[1 - restart.side].stats.offsides++;
    for (const p of this.players) if (p.act && p.act.at != null && !p.act.done) p.act = null;
  }
  checkOffside(p) {
    const o = this.offside;
    if (!o || o.side !== p.team.side || !o.set.has(p)) return false;
    // offside: an indirect free kick to the defending side where he was
    this.offside = null;
    this.ev('offside', { p: p.idx, side: p.team.side, line: o.line });
    this.whistle({ kind: 'freekick', side: 1 - p.team.side, x: p.pos.x, z: p.pos.z, indirect: true, offside: true });
    return true;
  }
  stoppedStep(dt) {
    // players ease off and drift back toward their places; the ball runs on
    AI.drift(this, dt);
    for (const p of this.players) { this.tickAct(p, dt); p.move(dt); }
    this.collide(dt);
    if (!this.ball.owner && !this.ball.held) this.ball.step(dt);
    else if (this.ball.owner) this.dribble(dt);
    if (this.stateT > 0.7 && this.cardQueue.length) this.showCards();
    const wait = this.pending && (this.pending.kind === 'freekick' || this.pending.kind === 'penalty') ? 2.2 : 1.3;
    if (this.stateT > wait + (this.cards.length && this.time - (this.lastCardT || 0) < 2 ? 0.8 : 0)) {
      if (this.timeUp() && this.pending.kind !== 'penalty') { this.endHalf(); return; }
      this.setupRestart(this.pending);
    }
  }
  timeUp() { return !this.practice && this.clock >= this.halfEnd() + this.added[this.half] * 60; }

  // Put everyone in place for a restart (a camera cut covers the move)
  setupRestart(r, first = false) {
    const b = this.ball;
    // send-offs leave the pitch now; waiting substitutions come on
    for (const p of this.players) if (p.leaving) { p.leaving = false; p.off = true; p.act = null; p.pos.x = 0; p.pos.z = P.HALF_W + 6; }
    if (!first) this.cpuSubs();
    const subs = this.subQueue; this.subQueue = [];
    for (const q of subs) this.doSub(q.side, q.slot, q.id);
    this.pending = null;
    this.restart = { ...r, t: 0, taker: null, aim: null };
    this.restartKind = r.kind;
    this.state = 'setpiece'; this.stateT = 0;
    this.offside = null; this.advantage = null; this.entering = null;
    this.lastKick = null;
    for (const p of this.players) {
      if (p.off) continue;
      p.act = null; p.lock = 0; p.vel.x = 0; p.vel.z = 0; p.y = 0; p.vy = 0; p.queued = null; p.jockey = false; p.shield = false;
      p.ai.run = null; p.ai.receiving = 0;
    }
    AI.arrange(this, this.restart);
    const t = this.restart.taker;
    b.place(r.x, r.z, r.kind === 'throwin' ? 2.0 : R);
    if (t) {
      if (r.kind === 'throwin') b.held = t;   // the thrower has it in his hands; everything else sits on the spot
      t.face = t.facing;
    }
    if (!first) this.ev('cut', { kind: r.kind, side: r.side });
    this.ev('restart', { kind: r.kind, side: r.side, x: r.x, z: r.z, taker: t ? t.idx : -1, indirect: !!r.indirect });
    Human.restartBegins(this);
  }

  setpieceStep(dt) {
    const r = this.restart;
    r.t += dt;
    // the clock runs while a set piece is taken, but only for as long as one takes in a real match: dawdling over
    // it (or a player who has stepped away) does not burn minutes off the accelerated match clock
    if (r.kind !== 'kickoff' && !this.practice) {
      const budget = SETPIECE_SECS[r.kind] ?? 20;
      r.used = r.used || 0;
      if (r.used < budget) { const before = this.clock; this.runClock(dt); r.used += this.clock - before; }
    }
    AI.setpiece(this, dt);
    Human.update(this, dt);
    for (const p of this.players) { this.tickAct(p, dt); p.move(dt); }
    this.collide(dt);
    const b = this.ball, t = r.taker;
    if (t && !t.act && !b.owner) {
      // the ball waits on the spot (or in the thrower's hands)
      if (r.kind === 'throwin') { b.held = t; b.pos.x = t.pos.x; b.pos.z = t.pos.z; b.pos.y = 2.1; }
    }
    if (b.held && r.kind === 'throwin' && t) { b.pos.x = t.pos.x + Math.sin(t.facing) * 0.1; b.pos.z = t.pos.z + Math.cos(t.facing) * 0.1; b.pos.y = 2.15; }
    // the kick is taken: back to play
    if (t && t.act && t.act.done) {
      this.state = 'play'; this.stateT = 0;
      this.restartKick = null;
      this.restart.taken = true;
      // the taker may not touch it again until someone else has
      t.ai.noTouch = this.time + 0.4;
    }
    if (!t || t.act) return;
    if (r.t > 18) AI.takeRestart(this, true);
  }
  // Called by AI or Human to take the restart kick
  takeKick(kind, data) {
    const r = this.restart, t = r && r.taker;
    if (!t || t.act) return;
    const b = this.ball;
    if (r.kind !== 'throwin') b.owner = t;
    this.restartKick = r.kind === 'throwin' ? 'throwin' : r.kind === 'goalkick' ? 'goalkick' : r.kind === 'corner' ? 'corner' : null;
    const rk = this.restartKick;
    const a = this.kick(t, kind, data);
    // restart kicks: the setTouchKick for them must not flag offside
    this.restartKick = rk;
    a.restart = r.kind;
    if (r.kind === 'penalty') this.ev('penaltyKick', { p: t.idx });
  }

  // ---------- Halves ----------
  checkHalfEnd() {
    if (!this.timeUp() || this.practice) return;
    // the whistle goes when the ball is not in a dangerous place (or once the play has run well over)
    const b = this.ball, over = this.clock - (this.halfEnd() + this.added[this.half] * 60);
    const danger = this.teams.some((t) => t.dir * b.pos.x > P.HALF_L - 30);
    if (!danger || over > 50) { this.state = 'stopped'; this.endHalf(); }
  }
  endHalf() {
    this.ev('whistle', { long: true, end: this.half });
    this.restart = null;
    if (this.half === 1 || this.half === 3) {
      this.state = 'halftime'; this.stateT = 0;
      this.ev('halftime', { half: this.half });
      for (const p of this.players) { p.act = null; p.stamina = Math.min(1, p.stamina + 0.2); }
      return;
    }
    this.state = 'fulltime'; this.stateT = 0;
    this.ev('fulltime', { half: this.half });
  }
  secondHalf() {
    if (this.state !== 'halftime') return;
    this.half++;
    this.stoppage = 0;
    for (const t of this.teams) t.dir = -t.dir;
    const side = this.half === 2 || this.half === 4 ? 1 - this.kickedOff : this.r() < 0.5 ? 0 : 1;
    if (this.half === 3) this.kickedOff = side;
    this.clock = [0, 0, 45, 90, 105][this.half] * 60;
    this.setupRestart({ kind: 'kickoff', side, x: 0, z: 0 });
    this.ev('secondHalf', { half: this.half });
  }
  afterFullTime() {
    if (this.state !== 'fulltime') return;
    const level = this.score[0] === this.score[1];
    if (level && this.o.knockout && this.half === 2 && !this.o.noExtra) {
      this.state = 'halftime'; this.stateT = 0;
      this.ev('extratime', {});
      return;
    }
    if (level && this.o.knockout) { this.startShootout(); return; }
    this.finish();
  }
  finish() {
    this.state = 'over'; this.stateT = 0;
    const w = this.score[0] > this.score[1] ? 0 : this.score[1] > this.score[0] ? 1 : this.shootout ? (this.shootout.score[0] > this.shootout.score[1] ? 0 : 1) : -1;
    this.result = { score: this.score.slice(), winner: w, pens: this.shootout ? this.shootout.score.slice() : null };
    this.rate_players();
    this.ev('over', this.result);
  }

  // Player ratings, 3 to 10, from what each did
  rate_players() {
    for (const t of this.teams) {
      const conc = this.score[1 - t.side], scored = this.score[t.side];
      for (const p of t.on) {
        const s = p.st;
        if (s.mins < 1) { s.rating = 0; continue; }
        let r = 6.0 + s.goals * 1.1 + s.assists * 0.7 + s.keyPasses * 0.25 + s.sot * 0.15 + s.tackleOk * 0.15 + s.inter * 0.12 + s.saves * 0.35;
        r += (s.passOk - (s.passes - s.passOk) * 1.4) * 0.025;
        r -= s.fouls * 0.1 + p.yellow * 0.3 + (p.off ? 1.5 : 0);
        if (p.isGK || ['CB', 'LB', 'RB', 'CDM'].includes(p.role)) r += conc === 0 ? 0.6 : -conc * 0.25;
        r += (scored > conc ? 0.3 : scored < conc ? -0.25 : 0);
        r *= clamp(0.6 + s.mins / 90 * 0.4, 0.6, 1);
        s.rating = Math.round(clamp(r, 3, 10) * 10) / 10;
      }
    }
  }

  // ---------- Penalty shoot-out ----------
  startShootout() {
    const order = (t) => t.active().filter((p) => !p.isGK).sort((a, b) => (b.d.att.sho + b.d.att.pas * 0.3) - (a.d.att.sho + a.d.att.pas * 0.3));
    const first = this.r() < 0.5 ? 0 : 1;
    this.shootout = { kicks: [[], []], score: [0, 0], order: [order(this.teams[0]), order(this.teams[1])], first, n: 0, phase: 'setup', t: 0 };
    this.state = 'shootout'; this.stateT = 0;
    this.half = 5;
    this.ev('shootout', { first });
    this.nextPen();
  }
  nextPen() {
    const S = this.shootout;
    const side = (S.first + S.n) % 2 === 0 ? S.first : 1 - S.first;
    const team = this.teams[side];
    const k = S.order[side][Math.floor(S.n / 2) % S.order[side].length];
    S.side = side; S.kicker = k; S.phase = 'aim'; S.t = 0; S.result = null;
    // both shoot at the same goal (+x end)
    const gx = P.HALF_L;
    team.dir = 1; team.opp.dir = -1;
    for (const p of this.players) {
      if (p.off) continue;
      p.act = null; p.lock = 0; p.vel.x = p.vel.z = 0; p.y = 0; p.vy = 0;
      if (p === k) { p.pos.x = gx - P.SPOT - 1.4; p.pos.z = -0.4; p.facing = Math.PI / 2; }
      else if (p === team.opp.gk) { p.pos.x = gx - 0.1; p.pos.z = 0; p.facing = -Math.PI / 2; }
      else {
        // everyone else waits in the centre circle, arms linked
        const i = p.idx % 11, j = p.team.side;
        p.pos.x = -1 + (j ? 1.2 : -1.2) * 0; p.pos.z = -8 + i * 1.5; p.pos.x = j ? 0.8 : -0.8; p.facing = Math.PI / 2;
      }
    }
    this.ball.place(gx - P.SPOT, 0);
    this.restart = { kind: 'penalty', side, x: gx - P.SPOT, z: 0, taker: k, t: 0, shootout: true };
    this.restartKind = 'penalty';
    this.lastTouch = null; this.lastKick = null; this.shotInfo = null;
    this.ev('restart', { kind: 'penalty', side, taker: k.idx, shootout: true });
    this.ev('cut', { kind: 'penalty', side });
    Human.restartBegins(this);
  }
  shootoutStep(dt) {
    const S = this.shootout;
    S.t += dt;
    const r = this.restart;
    if (r) r.t += dt;
    Human.update(this, dt);
    if (S.phase === 'aim') {
      AI.shootoutAim(this, dt);
      if (S.kicker.act && S.kicker.act.done) { S.phase = 'flight'; S.t = 0; }
    }
    if (S.phase === 'aim' || S.phase === 'flight') this.keeperStep(dt);
    for (const p of this.players) { this.tickAct(p, dt); if (p === S.kicker || p === this.teams[1 - S.side].gk) p.move(dt); }
    this.ball.step(dt);
    this.ballEvents();
    if (S.phase === 'flight') {
      const b = this.ball;
      let res = null;
      if (b.pos.x > P.HALF_L + R && Math.abs(b.pos.z) < P.GOAL_HALF && b.pos.y < P.GOAL_H) res = 'goal';
      else if (b.held) res = 'saved';
      else if (b.pos.x > P.HALF_L + R || Math.abs(b.pos.z) > P.HALF_W || S.t > 3.2 || (b.speed < 0.6 && S.t > 1)) res = this.lastTouch && this.lastTouch.isGK ? 'saved' : 'miss';
      if (res) {
        S.phase = 'result'; S.t = 0; S.result = res;
        S.kicks[S.side].push(res === 'goal');
        if (res === 'goal') S.score[S.side]++;
        this.ev('penResult', { side: S.side, res, p: S.kicker.idx, score: S.score.slice() });
      }
    } else if (S.phase === 'result' && S.t > 2.2) {
      S.n++;
      const a = S.kicks[0].length, bb = S.kicks[1].length;
      const rem0 = Math.max(0, 5 - a), rem1 = Math.max(0, 5 - bb);
      let done = false;
      if (a <= 5 && bb <= 5) {
        if (S.score[0] + rem0 < S.score[1] || S.score[1] + rem1 < S.score[0]) done = true;
        if (a === 5 && bb === 5 && S.score[0] !== S.score[1]) done = true;
      } else if (a === bb && S.score[0] !== S.score[1]) done = true;
      if (done) { this.finish(); return; }
      this.nextPen();
    }
  }

  // ---------- Substitutions ----------
  // Bring `inRec` (a bench record) on for the player at slot `slot` (now, or at the next stoppage)
  substitute(side, slot, benchIdx) {
    const t = this.teams[side];
    if (t.subsLeft <= 0 || this.state === 'shootout' || this.state === 'over') return false;
    const rec = t.bench[benchIdx];
    if (!rec || !t.on[slot] || t.on[slot].off) return false;
    if (this.state === 'play' || this.state === 'goal') {
      // made at the next stoppage
      const mine = this.subQueue.filter((q) => q.side === side);
      if (mine.some((q) => q.slot === slot || q.id === rec.id) || mine.length >= t.subsLeft) return false;
      this.subQueue.push({ side, slot, id: rec.id });
      this.ev('subQueued', { side, slot, id: rec.id });
      return true;
    }
    return this.doSub(side, slot, rec.id);
  }
  // The computer's changes, made at stoppages: none before the hour, then the tired legs come off (two at a time at
  // most), all five used by about 85 minutes; a team chasing the game brings on attackers
  cpuSubs() {
    if (this.practice || this.state === 'shootout') return;
    const min = this.clock / 60;
    for (const t of this.teams) {
      if (!t.cpu || t.subsLeft <= 0 || !t.bench.length) continue;
      const made = 5 - t.subsLeft + this.subQueue.filter((q) => q.side === t.side).length;
      const plan = min < 58 ? 0 : min < 67 ? 2 : min < 76 ? 3 : min < 84 ? 4 : 5;
      let n = Math.min(2, plan - made);
      const behind = this.score[t.side] < this.score[1 - t.side];
      while (n-- > 0) {
        const queued = new Set(this.subQueue.filter((q) => q.side === t.side).flatMap((q) => [q.slot, q.id]));
        let out = null, worst = Infinity;
        for (const p of t.on) {
          if (p.off || p.leaving || p.isGK || p.human >= 0 || p.cameOn || queued.has(p.slot)) continue;
          const v = p.stamina - (p.yellow ? 0.12 : 0) + (behind && ['ST', 'LW', 'RW', 'CAM'].includes(p.role) ? 0.05 : 0) + this.r() * 0.04;
          if (v < worst) { worst = v; out = p; }
        }
        if (!out || (worst > 0.82 && min < 75)) break;
        let bi = -1, best = -Infinity;
        t.bench.forEach((rec, i) => {
          if (rec.pos === 'GK' || queued.has(rec.id)) return;
          const attack = ['ST', 'LW', 'RW', 'CAM'].includes(rec.pos);
          const v = slotOvr(rec, out.role) + (behind && min >= 70 && attack ? 4 : 0);
          if (v > best) { best = v; bi = i; }
        });
        if (bi < 0) break;
        // a chasing side swaps a defender for a forward late on: the new man takes the old one's place in the shape
        this.subQueue.push({ side: t.side, slot: out.slot, id: t.bench[bi].id });
      }
    }
  }
  doSub(side, slot, id) {
    const t = this.teams[side];
    if (t.subsLeft <= 0) return false;
    const out = t.on[slot];
    if (!out || out.off) return false;
    const bi = t.bench.findIndex((r) => r.id === id);
    const rec = t.bench[bi];
    if (!rec) return false;
    const np = new MPlayer(rec, t, slot, out.role);
    np.idx = out.idx;
    np.pos.x = clamp(out.pos.x, -P.HALF_L, P.HALF_L); np.pos.z = out.pos.z; np.facing = out.facing;
    np.human = out.human;
    np.cameOn = true;
    for (const h of Object.values(this.hum)) if (h.player === out) h.player = np;
    if (this.ball.owner === out) this.ball.owner = np;
    if (this.ball.held === out) this.ball.held = np;
    if (this.lastTouch === out) this.lastTouch = np;
    t.on[slot] = np;
    this.players[np.idx] = np;
    t.bench.splice(bi, 1);              // and the player who came off cannot come back on
    t.subsLeft--;
    t.subsDone.push({ out: out.d, in: rec, min: this.minute, st: out.st });
    this.stoppage += 20;
    this.ev('sub', { side, out: out.d.last, in: rec.last, idx: np.idx, rec: { id: rec.id, first: rec.first, last: rec.last, num: rec.num, height: rec.height, skin: rec.skin, hair: rec.hair, hairStyle: rec.hairStyle, beard: rec.beard, pos: rec.pos } });
    return true;
  }

  // ---------- Snapshot (what the 3D view and the online clients draw) ----------
  snap() {
    const b = this.ball;
    const pl = new Array(this.players.length * 9);
    for (let i = 0; i < this.players.length; i++) {
      const p = this.players[i], a = p.act, o = i * 9;
      pl[o] = Math.round(p.pos.x * 100) / 100; pl[o + 1] = Math.round(p.pos.z * 100) / 100;
      pl[o + 2] = Math.round(p.facing * 1000) / 1000; pl[o + 3] = Math.round(p.y * 100) / 100;
      pl[o + 4] = Math.round(p.speed * 100) / 100;
      pl[o + 5] = a ? a.k : 0; pl[o + 6] = a ? Math.round(a.t * 1000) / 1000 : 0;
      pl[o + 7] = a ? actAux(a) : 0;
      pl[o + 8] = (b.owner === p ? 1 : 0) | (p.off ? 2 : 0) | (p.isGK ? 4 : 0) | (p.human >= 0 ? 8 : 0) | (p.jockey ? 16 : 0) | (p.sprint && p.speed > 5 ? 32 : 0) | (b.held === p ? 64 : 0) | (p.leaving ? 128 : 0);
    }
    const r = this.restart;
    return {
      t: Math.round(this.time * 1000) / 1000, st: this.state, half: this.half, clk: Math.round(this.clock), add: this.added[this.half] || 0,
      sc: this.score.slice(), dirs: [this.teams[0].dir, this.teams[1].dir],
      b: [Math.round(b.pos.x * 1000) / 1000, Math.round(b.pos.y * 1000) / 1000, Math.round(b.pos.z * 1000) / 1000, b.rot.x, b.rot.y, b.rot.z, b.rot.w, b.owner ? b.owner.idx : -1, b.held ? b.held.idx : -1],
      p: pl,
      rs: r && this.state === 'setpiece' ? { k: r.kind, s: r.side, x: r.x, z: r.z, tk: r.taker ? r.taker.idx : -1, ind: !!r.indirect, aim: r.aim, pw: r.power || 0 } : null,
      hu: Object.fromEntries(Object.entries(this.hum).map(([k, h]) => [k, h.player ? h.player.idx : -1])),
      ch: Object.fromEntries(Object.entries(this.hum).map(([k, h]) => [k, h.charge ? Math.round(h.charge.v * 100) / 100 : 0])),
      so: this.shootout ? { sc: this.shootout.score.slice(), k: this.shootout.kicks.map((a) => a.slice()), side: this.shootout.side, ph: this.shootout.phase } : null,
      off: this.offside && this.offside.line != null ? Math.round(this.offside.line * 100) / 100 : null,
    };
  }
}

// Extra numbers about an action the animations need: which foot, which way a dive goes, which celebration
function actAux(a) {
  switch (a.k) {
    case ACT.dive: return (a.side > 0 ? 1 : 2) + (a.high ? 4 : a.low ? 8 : 0) + Math.round(a.go * 100) * 16;
    case ACT.celebrate: return (a.style ?? -1) + 1 + (a.run ? 16 : 0);
    case ACT.skill: return a.type || 0;
    case ACT.fall: return a.foul ? 1 : 0;
    default: return a.foot === -1 ? 1 : 0;
  }
}
