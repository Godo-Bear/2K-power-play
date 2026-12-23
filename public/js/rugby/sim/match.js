// The rugby union match: both teams, the ball and the laws. One call to step() advances it 1/60 s.
// Kick-offs and drop-outs (the 10 m rule), open play with passing (forward passes), catching (knock-ons), tackles,
// offloads, rucks (jackals, turnovers, the offside line), mauls (stopped mauls, collapses), scrums (engagement, the
// push, penalties), lineouts (calls, steals, not straight), kicks in play (touch, on the full, 50:22, marks, the kicker's
// offside line), tries (held up, penalty tries), conversions, penalty goals, drop goals, penalties with their options,
// advantage, yellow and red cards, substitutions, and the clock: when it passes 40:00 the half ends when the ball is dead.
// The computer players are in ai.js, the human controls in human.js.
import { P, STEP, clamp, lerp, hyp, dist, angTo, wrapA, rng, gauss, DIFFS, PTS, isForward } from './core.js';
import { Ball, landing, kickVelocity } from './ball.js';
import { RPlayer, ACT, KICK, CONTACT } from './player.js';
import * as AI from './ai.js';
import * as Human from './human.js';

export const STATES = ['intro', 'kickoff', 'play', 'ruck', 'maul', 'scrum', 'lineout', 'penalty', 'goalkick', 'dropout', 'try', 'stopped', 'halftime', 'fulltime', 'over'];
const LIVE = new Set(['play', 'ruck', 'maul']);
const HL = P.HALF_L, HW = P.HALF_W;
const HALF_SECS = 40 * 60;

class Team {
  constructor(match, side, o) {
    this.match = match; this.side = side;
    this.club = o.club;
    this.name = o.club.name;
    this.kit = o.kit;
    this.cpu = !!o.cpu;
    this.diff = DIFFS[o.diff] || DIFFS.pro;
    this.style = clamp(o.style ?? o.club.style ?? 0.5, 0, 1);   // 0 forward-based and kicking, 1 running and wide
    this.kicking = clamp(o.kicking ?? 0.5, 0, 1);
    this.on = o.lineup.map((d, i) => new RPlayer(d, this, i + 1));
    this.bench = (o.bench || []).map((d, i) => ({ d, num: 16 + i, used: false }));
    this.subsDone = 0;
    this.dir = side === 0 ? 1 : -1;
    this.pens = 0;                  // penalties conceded (for the warning and the card that follows)
    this.warned = false;
    this.stats = { tries: 0, conv: 0, convAtt: 0, pens: 0, penAtt: 0, drops: 0, poss: 0, terr: 0, tackles: 0, missed: 0, carries: 0, metres: 0, passes: 0, breaks: 0, offloads: 0, kicks: 0, turnovers: 0, pensConceded: 0, scrums: 0, scrumsWon: 0, lineouts: 0, lineoutsWon: 0, rucks: 0, rucksWon: 0, yellow: 0, red: 0, knockons: 0 };
  }
  get opp() { return this.match.teams[1 - this.side]; }
  active() { return this.on.filter((p) => !p.off); }
  byNum(n) { return this.on.find((p) => p.num === n && !p.off) || null; }
  // the player in a role (falls back to whoever is closest to it on the pitch)
  role(n) {
    const p = this.byNum(n);
    if (p) return p;
    const alt = { 9: [10, 12, 15], 10: [12, 15, 9, 13], 2: [1, 3, 8], 15: [14, 11, 10, 13] }[n] || [];
    for (const a of alt) { const q = this.byNum(a); if (q) return q; }
    return this.active()[0] || this.on[0];
  }
  get sh() { return this.role(9); }
  get fh() { return this.role(10); }
  // the best goal kicker on the pitch
  get kicker() { return this.active().reduce((b, p) => (!b || p.d.att.kck > b.d.att.kck ? p : b), null); }
  a(x) { return x * this.dir; }
  x(a) { return a * this.dir; }
}

export class Match {
  // o: { home, away: { club, lineup (15), bench (8), kit, cpu, diff, style }, halfLen (real seconds), humans: {slot: side},
  //      seed, practice, lock: {slot: shirt number}, kickoffSide }
  constructor(o) {
    this.o = o;
    this.r = rng(o.seed ?? ((Date.now() * 7919) >>> 0));
    this.ball = new Ball();
    this.teams = [new Team(this, 0, o.home), new Team(this, 1, o.away)];
    this.players = [...this.teams[0].on, ...this.teams[1].on];
    this.players.forEach((p, i) => { p.idx = i; p.ai.t = this.r() * 0.2; });
    this.halfLen = Math.max(30, o.halfLen || 300);
    this.rate = HALF_SECS / this.halfLen;            // game seconds per real second
    this.time = 0;
    this.stateT = 0;
    this.half = 1;
    this.clock = 0;                                   // game seconds
    this.hooter = false;
    this.state = 'intro';
    this.pending = null;                              // the restart the whistle has given: { k, side, x, z, why }
    this.events = [];
    this.score = [0, 0];
    this.scoring = [];                                // { side, k, min, name }
    this.cards = [];                                  // { side, idx, k, min }
    this.poss = 0;                                    // the side with the ball (or last with it)
    this.phase = 0;                                   // phases since the last set piece
    this.ruck = null; this.maul = null; this.scrum = null; this.lineout = null; this.gk = null; this.pen = null; this.restart = null;
    this.kick = null;                                 // the last kick in play (for touch, the 50:22 and the kicker's offside line)
    this.knock = null;                                // a fumble that may be a knock-on
    this.adv = null;                                  // advantage being played
    this.firstKick = o.kickoffSide ?? (this.r() < 0.5 ? 0 : 1);
    this.hum = {};                                    // human slots: { side, player, pk, prev, lockNum }
    for (const [slot, side] of Object.entries(o.humans || {})) {
      const lockNum = o.lock && o.lock[slot] != null ? o.lock[slot] : null;
      this.hum[slot] = { side: Number(side), player: null, pk: { mx: 0, mz: 0, b: 0, t: 0 }, b: 0, lockNum, choice: null };
    }
    this.terrT = 0;
    this.log = [];
    this.lastWhistle = '';
    this.practice = o.practice || null;
    this.statsT = 0;
  }

  // ---------------- small helpers ----------------
  ev(k, d = {}) { this.events.push({ k, t: this.time, ...d }); }
  drain() { const e = this.events; this.events = []; return e; }
  setState(s) { this.state = s; this.stateT = 0; }
  get minute() { return Math.floor(this.clock / 60); }
  clockText() { const s = Math.floor(this.clock); return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`; }
  humanFor(p) { for (const k in this.hum) if (this.hum[k].player === p) return this.hum[k]; return null; }
  // the human who makes a side's calls (not a career player, who only plays their own position)
  sideHuman(side) { for (const k in this.hum) { const h = this.hum[k]; if (h.side === side && h.lockNum == null) return h; } return null; }
  isHuman(p) { return p.human >= 0; }
  carrier() { return this.ball.state === 'held' ? this.ball.holder : null; }
  // a team's own coordinate along the pitch (+ toward the try line it attacks)
  A(side, x) { return x * this.teams[side].dir; }
  X(side, a) { return a * this.teams[side].dir; }
  // keep a set-piece mark inside the field (scrums 15 m from touch and 5 m from the try line, lineouts 5 m out)
  clampMark(x, z, kind) {
    const zl = kind === 'scrum' ? HW - 15 : HW - 5;
    return { x: clamp(x, -(HL - 5), HL - 5), z: clamp(z, -zl, zl) };
  }
  // where a phase starts, and its open side (the wider side of the field): the attacking shape keeps to it
  anchor(side, x, z) {
    for (const T of this.teams) { T.open = Math.abs(z) < 3 ? (T.open || 1) : (z < 0 ? 1 : -1); T.anchorX = x; T.anchorZ = z; }
  }
  clear() { this.ruck = this.maul = this.scrum = this.lineout = this.gk = this.pen = this.restart = null; for (const p of this.players) { p.bound = null; p.offside = false; } }

  begin() {
    if (this.state !== 'intro') return;
    this.setState('intro');
    this.ev('intro');
  }

  // ---------------- the step ----------------
  step(inputs = {}) {
    const dt = STEP;
    this.time += dt; this.stateT += dt;
    for (const k in this.hum) {
      const h = this.hum[k], pk = inputs[k] || { mx: 0, mz: 0, b: 0, t: 0 };
      h.pk = pk;
      const nb = pk.b | 0, tb = pk.t | 0, ob = h.b | 0;
      h.tap = tb | (nb & ~ob);
      h.rel = (ob & ~nb) | (tb & ~nb & ~ob);
      h.b = nb;
    }
    const s = this.state;
    if (s !== 'halftime' && s !== 'fulltime' && s !== 'over' && s !== 'intro') this.tickClock(dt);
    switch (s) {
      case 'intro': if (this.stateT > 1.2) this.startPending({ k: 'kickoff', side: this.firstKick }); break;
      case 'stopped': if (this.stateT > (this.pending && this.pending.wait != null ? this.pending.wait : 1.6)) this.startPending(this.pending); break;
      case 'kickoff': case 'dropout': this.stepRestart(dt); break;
      case 'play': this.stepPlay(dt); break;
      case 'ruck': this.stepRuck(dt); break;
      case 'maul': this.stepMaul(dt); break;
      case 'scrum': this.stepScrum(dt); break;
      case 'lineout': this.stepLineout(dt); break;
      case 'penalty': this.stepPenalty(dt); break;
      case 'goalkick': this.stepGoalKick(dt); break;
      case 'try': if (this.stateT > 3.2) this.afterTry(); break;
      default: break;
    }
    Human.update(this, dt);
    AI.update(this, dt);
    this.move(dt);
    for (const p of this.players) p.tick(dt);
    if (this.ball.state === 'held' && this.ball.holder) this.carryBall();
    // possession and territory
    if (LIVE.has(this.state)) {
      this.teams[this.poss].stats.poss += dt;
      const bx = this.ball.pos.x;
      if (bx * this.teams[0].dir > 0) this.teams[0].stats.terr += dt; else this.teams[1].stats.terr += dt;
    }
    this.subsAndBins();
  }

  tickClock(dt) {
    this.clock += dt * this.rate;
    for (const p of this.players) if (!p.off) p.st.mins += (dt * this.rate) / 60;
    const end = this.half * HALF_SECS;
    if (!this.hooter && this.clock >= end) { this.hooter = true; this.ev('hooter', { half: this.half }); }
  }

  // ---------------- moving everyone ----------------
  move(dt) {
    const live = this.state === 'play';
    for (const p of this.players) {
      if (p.off) continue;
      if (p.act && p.act.k === ACT.trydive) {
        // the dive: sliding forward along the grass
        const t = p.act.t, sp = Math.max(0, 4.2 - t * 7) + (p.act.reach || 0) * (t < 0.36 ? 2.6 : 0);
        p.pos.x += Math.sin(p.facing) * sp * dt; p.pos.z += Math.cos(p.facing) * sp * dt;
        p.vel.x = Math.sin(p.facing) * sp; p.vel.z = Math.cos(p.facing) * sp;
        continue;
      }
      if (p.bound || p.down > 0 || p.lock > 0 || (p.act && p.act.root)) {
        p.vel.x *= Math.max(0, 1 - dt * 10); p.vel.z *= Math.max(0, 1 - dt * 10);
        if (!p.bound) { p.pos.x += p.vel.x * dt; p.pos.z += p.vel.z * dt; }
        if (p.face != null && p.bound) p.facing = p.face;
        continue;
      }
      // where they want to go
      let wx = p.want.x, wz = p.want.z, sp = p.wantSp;
      if (p.human < 0 && p.target) {
        const dx = p.target.x - p.pos.x, dz = p.target.z - p.pos.z, d = Math.hypot(dx, dz);
        const tsp = (p.tsp ?? 0.75) * p.top * (0.85 + 0.15 * p.stamina);
        if (d < 0.25) { wx = 0; wz = 0; sp = 0; } else { wx = dx / d; wz = dz / d; sp = Math.min(tsp, d * 2.2 + 0.4); }
      }
      if (p.step && p.step.t < 0.32) {
        // a sidestep: a sharp burst to one side
        p.step.t += dt;
        const f = p.facing, sx = Math.cos(f) * p.step.dir, sz = -Math.sin(f) * p.step.dir;
        wx = wx * 0.5 + sx * 0.9; wz = wz * 0.5 + sz * 0.9;
        const l = Math.hypot(wx, wz) || 1; wx /= l; wz /= l;
        sp = Math.max(sp, p.top * 0.8);
      } else if (p.step) p.step = null;
      const carrying = this.ball.holder === p;
      const top = p.top * (carrying ? 0.95 : 1) * (0.86 + 0.14 * p.stamina);
      sp = Math.min(sp, top);
      const vx = wx * sp, vz = wz * sp;
      const ax = vx - p.vel.x, az = vz - p.vel.z, al = Math.hypot(ax, az);
      const braking = (p.vel.x * ax + p.vel.z * az) < 0;
      const lim = p.accel * (braking ? 1.7 : 1) * dt;
      if (al > lim) { p.vel.x += (ax / al) * lim; p.vel.z += (az / al) * lim; } else { p.vel.x = vx; p.vel.z = vz; }
      p.pos.x += p.vel.x * dt; p.pos.z += p.vel.z * dt;
      // facing: along the run, or where they are told to look when standing
      const v = p.speed;
      let want = p.facing;
      if (v > 0.8) want = Math.atan2(p.vel.x, p.vel.z);
      else if (p.face != null) want = p.face;
      const turn = (4 + 6 * p.agile) * dt;
      const d = wrapA(want - p.facing);
      p.facing = wrapA(p.facing + clamp(d, -turn, turn));
      // the fences round the pitch
      p.pos.x = clamp(p.pos.x, -P.DEAD - 3, P.DEAD + 3);
      p.pos.z = clamp(p.pos.z, -HW - 3.5, HW + 3.5);
    }
    if (live || this.state === 'kickoff' || this.state === 'dropout') this.separate();
  }
  // nobody stands inside anybody else
  separate() {
    const L = this.players;
    for (let i = 0; i < L.length; i++) {
      const a = L[i];
      if (a.off || a.bound) continue;
      for (let j = i + 1; j < L.length; j++) {
        const b = L[j];
        if (b.off || b.bound) continue;
        let dx = b.pos.x - a.pos.x, dz = b.pos.z - a.pos.z;
        const d2 = dx * dx + dz * dz;
        const minD = (a.down > 0 || b.down > 0) ? 0.55 : 0.72;
        if (d2 >= minD * minD) continue;
        let d = Math.sqrt(d2);
        if (d < 1e-4) { const k = i * 2.399 + j; dx = Math.cos(k); dz = Math.sin(k); d = 1; }
        const push = (minD - (d < 1e-4 ? 0 : Math.sqrt(d2))) * 0.5;
        const ux = dx / d, uz = dz / d;
        const wa = a.down > 0 ? 0.2 : 1, wb = b.down > 0 ? 0.2 : 1, ws = wa + wb;
        a.pos.x -= ux * push * (wa / ws) * 2; a.pos.z -= uz * push * (wa / ws) * 2;
        b.pos.x += ux * push * (wb / ws) * 2; b.pos.z += uz * push * (wb / ws) * 2;
      }
    }
  }
  carryBall() {
    const p = this.ball.holder, b = this.ball;
    const f = p.facing;
    const a = p.act ? p.act.k : 0;
    let fwd = 0.28, side = 0, y = 1.02;
    if (a === ACT.trydive) { fwd = 0.6 + Math.min(0.5, p.act.t); y = Math.max(0.12, 1 - p.act.t * 2.2); }
    else if (a === ACT.tackled) { fwd = 0.45; y = Math.max(0.18, 1 - p.act.t * 1.6); }
    else if (p.speed > 4 && !(p.act && p.act.k === ACT.pass)) { side = -0.2; fwd = 0.12; y = 1.08; }     // tucked under an arm
    b.pos.x = p.pos.x + Math.sin(f) * fwd + Math.cos(f) * side;
    b.pos.z = p.pos.z + Math.cos(f) * fwd - Math.sin(f) * side;
    b.pos.y = y + p.y;
    b.yaw = f;
  }

  // ---------------- the whistle ----------------
  // Play stops and a restart is given. The half ends here if the clock has gone (except for a conversion, or a penalty
  // that may still be played).
  whistle(pk, why = '') {
    if (this.state === 'stopped' || this.state === 'halftime' || this.state === 'fulltime' || this.state === 'over') return;
    this.adv = null;
    this.knock = null;
    const holder = this.ball.holder;
    if (holder && holder.act && holder.act.k === ACT.trydive) holder.act = null;
    this.ball.state = 'dead';
    this.ball.holder = null;
    for (const p of this.players) { if (p.act && (p.act.k === ACT.pass || p.act.k === ACT.kick)) p.act = null; }
    this.clear();
    this.kick = null;
    this.lastWhistle = why;
    this.ev('whistle', { why, rk: pk.k, side: pk.side, x: pk.x, z: pk.z });
    if (this.hooter && !['conv', 'penalty', 'freekick'].includes(pk.k) && !pk.afterPen) {
      this.pending = null;
      this.endHalf();
      return;
    }
    this.pending = pk;
    this.setState('stopped');
  }
  endHalf() {
    this.clear();
    this.ball.state = 'dead'; this.ball.holder = null;
    if (this.half >= 2) { this.setState('fulltime'); this.ev('fulltime', { score: this.score.slice() }); }
    else { this.setState('halftime'); this.ev('halftime', { score: this.score.slice() }); }
  }
  // the runner (or the server) moves a break on
  resume() {
    if (this.state === 'halftime') {
      this.half = 2; this.hooter = false;
      this.clock = Math.max(this.clock, HALF_SECS);
      for (const t of this.teams) t.dir = -t.dir;
      this.startPending({ k: 'kickoff', side: 1 - this.firstKick });
    } else if (this.state === 'fulltime') { this.setState('over'); this.ev('over', { score: this.score.slice() }); }
  }

  startPending(pk) {
    if (!pk) return;
    this.pending = null;
    this.phase = 0;
    switch (pk.k) {
      case 'kickoff': this.setupKickoff(pk.side, 'kickoff'); break;
      case 'drop22': this.setupKickoff(pk.side, 'drop22'); break;
      case 'dropgl': this.setupKickoff(pk.side, 'dropgl'); break;
      case 'scrum': this.setupScrum(pk.side, pk.x, pk.z, pk.why); break;
      case 'lineout': this.setupLineout(pk.side, pk.x, pk.z); break;
      case 'penalty': case 'freekick': this.setupPenalty(pk.side, pk.x, pk.z, pk.k === 'freekick', pk.why); break;
      case 'conv': this.setupGoalKick('conv', pk.side, pk.x, pk.z); break;
      default: this.setupKickoff(pk.side ?? 0, 'kickoff');
    }
  }

  // ---------------- placing players for set pieces ----------------
  put(p, x, z, face) { p.pos.x = x; p.pos.z = z; p.vel.x = p.vel.z = 0; if (face != null) { p.facing = face; p.face = face; } p.act = null; p.down = 0; p.lock = 0; p.target = null; p.step = null; p.y = 0; p.vy = 0; }
  faceOf(side) { return this.teams[side].dir > 0 ? Math.PI / 2 : -Math.PI / 2; }
  // a back line spread from (a0, z0) across toward zDir: depth and width per player
  backLine(team, list, a0, z0, zDir, gap = 6, depth = 1.2) {
    list.forEach((p, i) => {
      if (!p) return;
      const z = clamp(z0 + zDir * gap * (i + 1), -HW + 2, HW - 2);
      this.put(p, team.x(a0 - depth * (i + 1)), z, this.faceOf(team.side));
    });
  }

  // ---------------- kick-offs and drop-outs ----------------
  setupKickoff(side, kind) {
    this.clear();
    this.setState(kind === 'kickoff' ? 'kickoff' : 'dropout');
    const T = this.teams[side], O = T.opp;
    const kicker = kind === 'kickoff' ? T.fh : T.fh;
    const a0 = kind === 'kickoff' ? 0 : kind === 'drop22' ? -(HL - 22) : -HL;
    let kz = 0;
    if (kind !== 'kickoff') kz = clamp((this.ball.pos.z || 0) * 0.3, -12, 12);
    this.restart = { kind, side, a0, x: T.x(a0), z: kz, kicker, t: 0, kicked: false, aim: null, power: 0, charge: 0 };
    // the kicking side behind the ball, spread across the field; the receivers back beyond 10 m (5 m, 22 m)
    const need = kind === 'kickoff' ? 10 : kind === 'drop22' ? 0 : 5;
    const act = T.active().filter((p) => p !== kicker);
    act.sort((p, q) => p.num - q.num);
    const fw = act.filter((p) => p.fwd), bk = act.filter((p) => !p.fwd);
    const chaseSide = this.r() < 0.5 ? 1 : -1;
    fw.forEach((p, i) => this.put(p, T.x(a0 - 1.5 - (i % 2) * 2), clamp(kz + chaseSide * (8 + i * 3), -HW + 3, HW - 3), this.faceOf(side)));
    bk.forEach((p, i) => this.put(p, T.x(a0 - 2 - (i % 3)), clamp(kz - chaseSide * (6 + i * 4), -HW + 3, HW - 3), this.faceOf(side)));
    this.put(kicker, T.x(a0 - 2.5), kz, this.faceOf(side));
    this.restart.chaseSide = chaseSide;
    // receivers: forwards in pods across the field, the back three deep
    const ra = (oa) => O.x(oa);
    const oppA0 = -a0;      // the restart point in the receivers' own coordinates
    const rec = O.active();
    const deep = [15, 14, 11];
    rec.forEach((p) => {
      let a, z;
      if (p.fwd) { const k = p.num; a = oppA0 - need - 3 - (k % 3) * 3; z = clamp(kz + [-18, -12, -6, 0, 6, 12, 18, -24][(k - 1) % 8], -HW + 4, HW - 4); }
      else if (deep.includes(p.num)) { a = Math.max(-HL + 6, oppA0 - need - 24 - (p.num === 15 ? 6 : 0)); z = p.num === 15 ? 0 : p.num === 14 ? 18 : -18; }
      else { a = oppA0 - need - 14 - (p.num % 3) * 3; z = clamp(kz + (p.num - 11.5) * 9, -HW + 3, HW - 3); }
      a = Math.max(a, -HL + 1);
      this.put(p, ra(a), z, this.faceOf(O.side) + Math.PI);
    });
    this.ball.place(T.x(a0), kz, 0.11);
    this.poss = side;
    this.ev(kind === 'kickoff' ? 'kickoff' : 'dropout', { side, kind });
  }
  stepRestart(dt) {
    const rs = this.restart;
    if (!rs) { this.setState('play'); return; }
    rs.t += dt;
    const T = this.teams[rs.side];
    const k = rs.kicker;
    // the kicker walks up to the ball and drop-kicks it
    if (!rs.kicked) {
      const h = this.humanFor(k);
      k.face = this.faceOf(rs.side);
      if (!h) {
        if (rs.t > 1.6 && !rs.aim) rs.aim = AI.restartAim(this, rs);
        if (rs.aim && rs.t > 2.1) this.restartKick(rs, rs.aim, rs.aim.power ?? 0.7);
      } else {
        // a human kicker aims with the stick (across the field) and holds kick for distance
        rs.aimZ = clamp((rs.aimZ ?? rs.z) + (h.pk.mz || 0) * dt * 18 * (T.dir), -HW + 2, HW - 2);
        if (h.b & Human.B.kick) rs.charge = Math.min(1, rs.charge + dt * 1.1);
        else if (rs.charge > 0) { const pw = rs.charge; this.restartKick(rs, { x: T.x(rs.a0 + 12 + pw * 40), z: rs.aimZ, elev: pw < 0.45 ? 1.0 : 0.72 }, pw); }
        if (rs.t > 14) this.restartKick(rs, AI.restartAim(this, rs), 0.6);
      }
      return;
    }
  }
  restartKick(rs, aim, power) {
    if (rs.kicked) return;
    rs.kicked = true;
    const k = rs.kicker;
    k.start(ACT.kick, { kind: KICK.kickoff, dur: 0.7 });
    this.put(k, this.ball.pos.x - this.teams[rs.side].dir * 0.4, this.ball.pos.z, this.faceOf(rs.side));
    k.act = { k: ACT.kick, t: CONTACT.drop, busy: true, kind: KICK.kickoff, dur: 0.9 };
    const kk = k.r('kck');
    const tx = aim.x + gauss(this.r) * (1.5 + 3 * (1 - kk)), tz = clamp(aim.z + gauss(this.r) * (1.5 + 4 * (1 - kk)), -HW - 6, HW + 6);
    const v = kickVelocity(this.ball.pos, 0.5, tx, tz, aim.elev ?? 0.95, 'tumble');
    this.ball.pos.y = 0.5;
    this.ball.launch(v.x, v.y, v.z, 'tumble', 14);
    this.ball.lastTouch = k;
    this.ball.from = { k: 'kick', p: k, x: this.ball.pos.x, z: this.ball.pos.z, t: this.time, kind: rs.kind };
    this.kick = { side: rs.side, a: this.A(rs.side, this.ball.pos.x), x: this.ball.pos.x, z: this.ball.pos.z, kind: rs.kind, restart: rs.kind, bounced: false, touched: false, t: this.time, kicker: k };
    this.markKickOffside(rs.side, k);
    this.ev('kick', { side: rs.side, kind: rs.kind, idx: k.idx });
    this.teams[rs.side].stats.kicks++;
    this.poss = rs.side;
    this.restart = null;
    this.setState('play');
  }

  // ---------------- open play ----------------
  stepPlay(dt) {
    const b = this.ball;
    // the ball
    if (b.state === 'air' || b.state === 'loose') {
      const wasAir = b.state === 'air';
      const ev = b.step(dt, this.r);
      if (ev === 'bounce') this.onBounce(wasAir);
      if (this.state !== 'play') return;
      if (this.ballOut()) return;
      this.tryCatches();
      if (this.state !== 'play') return;
    } else if (b.state === 'held') {
      const c = b.holder;
      if (this.carrierChecks(c)) return;
    } else if (b.state === 'set' || b.state === 'dead') {
      // a ball lying at the back of a breakdown that ended, or a tap: whoever is nearest picks it up
      b.state = 'loose';
    }
    this.pendingActions(dt);
    if (this.state !== 'play') return;
    this.contact(dt);
    if (this.state !== 'play') return;
    this.offsideUpdate();
    this.advantageUpdate();
    if (this.knock && this.time - this.knock.t > 2.2 && this.state === 'play' && b.state !== 'held') this.knockOn();
  }

  // actions in flight: passes leaving the hands, kicks meeting the boot, try dives grounding the ball
  pendingActions() {
    for (const p of this.players) {
      const a = p.act;
      if (!a || p.off) continue;
      if (a.k === ACT.pass && a.go && !a.done && a.t >= a.go) { a.done = true; if (this.ball.holder === p) this.releasePass(p, a); }
      else if (a.k === ACT.kick && a.go && !a.done && a.t >= a.go) { a.done = true; if (this.ball.holder === p) this.releaseKick(p, a); }
      else if (a.k === ACT.trydive && !a.done && a.t >= 0.36) { a.done = true; if (this.ball.holder === p) this.grounded(p); }
      if (this.state !== 'play') return;
    }
  }

  // the carrier: tries, touch, the dead-ball line
  carrierChecks(c) {
    const T = c.team, a = T.a(c.pos.x);
    // out of the field of play
    if (Math.abs(c.pos.z) > HW) {
      if (Math.abs(c.pos.x) < HL) return this.touch(c.pos.x, c.pos.z, T.side, { carried: true }), true;
      return this.deadInGoal(c.pos.x, T.side, 'carried'), true;
    }
    if (Math.abs(c.pos.x) > P.DEAD) return this.deadInGoal(c.pos.x, T.side, 'carried'), true;
    // in the opponents' in-goal: ground it (the computer picks its moment, a human dives; nobody runs it dead by accident)
    if (a >= HL && !(c.act && c.act.k === ACT.trydive)) {
      const near = this.nearestOpp(c);
      const h = this.humanFor(c);
      const close = near && dist(near.pos, c.pos) < (h ? 1.6 : 3.2);
      const edge = a > P.DEAD - 2.2 || Math.abs(c.pos.z) > HW - 1.2;
      const posts = Math.abs(c.pos.z) < 5 && a > HL + 3;
      if (close || edge || (!h && (posts || a > HL + 6 || this.r() < 0.012)) || (h && (h.tap & Human.B.dive))) this.tryDive(c);
    }
    // in their own in-goal with the ball: the computer grounds a kick it caught there (a touchdown)
    if (a <= -HL && !this.humanFor(c) && c.act?.k !== ACT.trydive) {
      const near = this.nearestOpp(c);
      if (!near || dist(near.pos, c.pos) < 8 || a < -HL - 3) { this.touchDown(c); return true; }
    }
    if (a <= -HL && this.humanFor(c) && (this.humanFor(c).tap & Human.B.dive)) { this.touchDown(c); return true; }
    return false;
  }
  tryDive(c, reach = 0) {
    if (c.act && c.act.k === ACT.trydive) return;
    const T = c.team;
    // dive at the line (straight on if roughly facing it)
    const fwd = T.dir > 0 ? Math.PI / 2 : -Math.PI / 2;
    if (Math.abs(wrapA(c.facing - fwd)) < 1.2) c.facing = wrapA(fwd + wrapA(c.facing - fwd) * 0.4);
    c.start(ACT.trydive, { dur: 1.1, reach });
    c.lock = 1.0;
    this.ev('trydive', { idx: c.idx });
  }
  grounded(c) {
    const T = c.team, b = this.ball, a = T.a(b.pos.x);
    if (Math.abs(b.pos.z) > HW || Math.abs(b.pos.x) > P.DEAD) { this.deadInGoal(b.pos.x, T.side, 'carried'); return; }
    if (a >= HL - 0.05) { this.tryScored(c, b.pos.x, b.pos.z); return; }
    // short of the line: the ball is placed and a ruck forms
    c.act = { k: ACT.tackled, t: 0.5, busy: true, push: 0, dur: 1.6 };
    c.lock = 1.0;
  }
  // a carrier goes to ground unaided: the ruck forms where they land
  goToGround(c) {
    if (this.ball.holder !== c || (c.act && c.act.busy)) return;
    c.act = { k: ACT.tackled, t: 0, busy: true, push: 0.4, dur: 1.6, self: true };
    c.lock = 1.2;
  }
  // a jump for a high ball
  jumpBy(p) {
    if (p.y > 0 || p.bound || p.down > 0 || p.jumping) return;
    p.vy = 3.6; p.jumping = true;
    p.start(ACT.jump, { dur: 0.75, busy: false });
  }
  touchDown(c) {
    // a defender grounds the ball in their own in-goal: a 22 drop-out if the other side put it there, otherwise a goal-line drop-out
    const T = c.team;
    const theirs = this.kick && this.kick.side !== T.side;
    this.ev('touchdown', { idx: c.idx, side: T.side });
    this.whistle({ k: theirs ? 'drop22' : 'dropgl', side: T.side }, theirs ? 'Touched down: 22 drop-out' : 'Carried back: goal-line drop-out');
  }

  // the ball comes down
  onBounce(wasAir) {
    const b = this.ball;
    if (wasAir) {
      if (this.kick) this.kick.bounced = true;
      // a pass that hits the grass: a knock-on if it was fumbled forward, else a loose ball
      if (this.knock) { this.knockOn(); return; }
      if (b.from && b.from.k === 'pass' && b.from.fwd) { this.forwardPass(b.from); return; }
      // restarts that do not go the distance
      const k = this.kick;
      if (k && k.restart && !k.touched) {
        const need = k.restart === 'kickoff' ? 10 : k.restart === 'drop22' ? -(HL - 22) : -(HL - 5);
        const reached = this.A(k.side, b.pos.x);
        if (reached < need - 0.2 && Math.abs(b.pos.z) <= HW) {
          if (k.restart === 'kickoff') { this.whistle(this.centreScrum(1 - k.side), 'Kick-off short of 10 metres'); return; }
          this.whistle({ k: 'scrum', side: 1 - k.side, ...this.clampMark(this.X(k.side, need), k.z, 'scrum') }, 'Drop-out short');
          return;
        }
      }
      // a kick into the other side's in-goal that stops there: they can touch it down
      this.ev('bounce', { x: b.pos.x, z: b.pos.z });
    }
  }
  centreScrum(side) { return { k: 'scrum', side, x: 0, z: 0 }; }

  // is the ball out (touch, touch-in-goal, the dead-ball line)?
  ballOut() {
    const b = this.ball;
    const out = Math.abs(b.pos.z) > HW + (b.state === 'air' && b.pos.y > 2.6 ? 0 : P.BALL_R);
    if (Math.abs(b.pos.x) > P.DEAD) {
      const side = this.lastSide();
      this.deadInGoal(b.pos.x, side, 'dead');
      return true;
    }
    if (!out) return false;
    if (Math.abs(b.pos.x) >= HL) { this.deadInGoal(b.pos.x, this.lastSide(), 'touch-in-goal'); return true; }
    this.touch(b.pos.x, b.pos.z, this.lastSide(), {});
    return true;
  }
  lastSide() { const t = this.ball.lastTouch; return t ? t.team.side : this.poss; }
  // into touch: a lineout, thrown in by the other side of the team that put it out (with the exceptions)
  touch(x, z, side, o) {
    const k = this.kick;
    let throwSide = 1 - side, lx = x;
    let why = 'Into touch';
    if (k && !o.carried && !k.touched) {
      if (k.pen) { throwSide = k.side; why = 'Penalty kicked to touch'; }
      else if (!k.restart && !k.bounced && !k.in22) { lx = k.x; why = 'Out on the full'; }
      else if (!k.restart && k.bounced && k.fromOwnHalf && this.A(k.side, x) > HL - 22 && !k.free) { throwSide = k.side; why = '50:22'; this.ev('5022', { side: k.side }); }
      if (k.restart && !k.bounced) { this.whistle(k.restart === 'kickoff' ? this.centreScrum(1 - k.side) : { k: 'scrum', side: 1 - k.side, ...this.clampMark(this.X(k.side, -(HL - 22)), 0, 'scrum') }, 'Restart out on the full'); return; }
    }
    const m = this.clampMark(lx, 0, 'lineout');
    this.ev('touch', { x: m.x, z: Math.sign(z) * HW, side: throwSide, why });
    this.whistle({ k: 'lineout', side: throwSide, x: m.x, z: Math.sign(z) || 1, afterPen: !!(k && k.pen && !o.carried) }, why);
  }
  // made dead in an in-goal
  deadInGoal(x, lastSide, how) {
    const defSide = x * this.teams[0].dir > 0 ? 1 : 0;       // the side whose in-goal it is
    const k = this.kick;
    if (k && k.restart && !k.touched && k.side !== defSide) {
      // a restart kicked straight through: a scrum back at the restart
      this.whistle(k.restart === 'kickoff' ? this.centreScrum(defSide) : { k: 'scrum', side: defSide, ...this.clampMark(this.X(k.side, -(HL - 22)), 0, 'scrum') }, 'Restart kicked dead');
      return;
    }
    if (lastSide !== defSide) this.whistle({ k: 'drop22', side: defSide }, how === 'carried' ? 'Carried dead' : 'Dead ball: 22 drop-out');
    else this.whistle({ k: 'dropgl', side: defSide }, 'Goal-line drop-out');
  }

  // ---------------- catching ----------------
  tryCatches() {
    const b = this.ball;
    if (b.pos.y > 3.3) return;
    const from = b.from;
    let best = null, bestS = -1;
    for (const p of this.players) {
      if (p.off || p.down > 0 || p.bound || (p.act && [ACT.tackle, ACT.dive, ACT.tackled, ACT.miss, ACT.ground, ACT.getup, ACT.trydive].includes(p.act.k))) continue;
      if (from && from.p === p && this.time - from.t < 0.35) continue;
      if (from && from.k === 'kick' && b.state === 'air' && this.time - from.t < (p.team === from.p.team ? 0.7 : 0.25)) continue;
      if (from && from.k === 'pass' && b.state === 'air' && from.target && p !== from.target && p.team === from.p.team && this.time - from.t < (from.T0 || 0.6) + 0.25) continue;
      const dx = b.pos.x - p.pos.x, dz = b.pos.z - p.pos.z, d = Math.hypot(dx, dz);
      const reach = b.state === 'loose' ? 0.75 : 1.0 + (p.y > 0 ? 0.3 : 0);
      if (d > reach) continue;
      const maxY = 2.3 + p.y + (b.state === 'air' && from && from.k === 'kick' ? 0.45 : 0);
      if (b.pos.y > maxY || (b.state === 'air' && b.pos.y < 0.15)) continue;
      // the intended receiver first, then the closest; offside players stay out of it (the computer ones do)
      let s = 2 - d;
      if (from && from.target === p) s += 1.5;
      if (p.offside && p.human < 0) continue;
      if (s > bestS) { bestS = s; best = p; }
    }
    if (best) this.catchBall(best);
  }
  catchBall(p) {
    const b = this.ball, T = p.team;
    const from = b.from || {};
    const loose = b.state === 'loose';
    const fromKick = from.k === 'kick' && !loose;
    const opp = from.p && from.p.team !== T;
    const k = this.kick;
    // an offside player playing the ball: a penalty
    if (p.offside && !(k && k.side !== T.side)) {
      this.penaltyFor(1 - T.side, p.pos.x, p.pos.z, 'Offside', p);
      return;
    }
    // how likely the catch is
    const han = p.r('han') + T.diff.handle;
    const sp = Math.hypot(b.vel.x, b.vel.y, b.vel.z);
    let pc;
    if (loose) pc = 0.55 + han * 0.4 - Math.min(0.3, b.speed * 0.03);
    else if (fromKick) {
      pc = 0.72 + han * 0.24;
      // contested in the air by a chaser
      const rival = this.players.find((q) => q.team !== T && !q.off && !q.down && dist(q.pos, p.pos) < 1.6 && Math.abs(b.pos.y - 2) < 1.4);
      if (rival) pc -= 0.22 - (p.d.height - rival.d.height) * 0.6;
      if (k && k.restart) pc -= 0.05;
    } else {
      pc = 0.9 + han * 0.09 - Math.max(0, sp - 15) * 0.02;
      if (from.offload) pc -= 0.08;
      if (opp) pc = 0.1 + han * 0.22 - (Math.cos(angTo(p.pos, b.pos) - p.facing) < 0.3 ? 0.08 : 0);   // an interception
      const marker = this.players.find((q) => q.team !== T && !q.off && !q.down && dist(q.pos, p.pos) < 1.2);
      if (marker) pc -= 0.08;
    }
    if (this.isHuman(p)) pc += 0.03;
    pc = clamp(pc, 0.05, 0.995);
    if (opp && !loose && !fromKick) {
      // one go at an interception per pass
      b.tried = b.tried || new Set();
      if (b.tried.has(p.idx)) return;
      b.tried.add(p.idx);
      if (this.r() > pc) return;
    }
    if (this.r() < pc) {
      // caught
      b.hold(p);
      p.start(ACT.catch, { dur: 0.3, busy: false });
      if (from.k === 'pass' && from.fwd && !opp) { this.forwardPass(from); return; }
      if (this.knock && this.knock.p !== p) {
        // the other side gathers a knock-on: advantage to them
        if (p.team.side !== this.knock.side) { const kn = this.knock; this.knock = null; this.setAdv(1 - kn.side, 'scrum', kn.x, kn.z, 'Knock-on'); }
        else { this.knockOn(); return; }
      } else if (this.knock && this.knock.p === p) this.knock = null;
      if (k) {
        k.touched = true;
        // a mark: a clean catch of the other side's kick in your own 22 (not from a restart)
        if (fromKick && opp && !k.restart && T.a(p.pos.x) <= -(HL - 22) && T.a(p.pos.x) >= -P.DEAD && !k.pen) {
          this.ev('mark', { idx: p.idx });
          this.whistle({ k: 'freekick', side: T.side, x: p.pos.x, z: p.pos.z, mark: true }, 'Mark');
          return;
        }
        if (opp) k.caughtAt = { x: p.pos.x, z: p.pos.z };
        // the kicking side regathers its own restart or kick: fine if they were onside
      }
      if (opp && !fromKick && !loose) { this.ev('intercept', { idx: p.idx }); T.stats.turnovers++; p.st.turnovers++; }
      if (this.poss !== T.side) { this.poss = T.side; this.phase = 0; if (!this.adv || this.adv.side !== T.side) this.lostAdvantage(T.side); }
      if (from.k === 'pass' && from.p && from.p.team === T) { T.stats.passes++; from.p.st.passes++; }
      p.ai.carryFrom = { x: p.pos.x, z: p.pos.z, t: this.time };
      p.st.carries++; T.stats.carries++;
      this.ev('catch', { idx: p.idx, kick: fromKick });
      return;
    }
    // dropped: forward off the hands is a knock-on (unless they gather it before it lands)
    const fx = T.dir;
    const vx = b.vel.x * 0.25 + fx * (0.5 + this.r() * 2.2) * (this.r() < 0.6 ? 1 : -1);
    const vz = b.vel.z * 0.25 + gauss(this.r) * 1.2;
    b.launch(vx, 0.8 + this.r() * 1.8, vz, 'tumble', (this.r() - 0.5) * 20);
    b.pos.y = Math.max(b.pos.y, 0.5);
    b.lastTouch = p;
    b.from = { k: 'fumble', p, x: p.pos.x, z: p.pos.z, t: this.time };
    p.start(ACT.miss, { dur: 0.45, busy: false });
    if (k) k.touched = true;
    if (vx * fx > 0.15) this.knock = { side: T.side, p, x: p.pos.x, z: p.pos.z, t: this.time };
    this.ev('fumble', { idx: p.idx });
  }
  knockOn() {
    const k = this.knock;
    if (!k) return;
    this.knock = null;
    this.teams[k.side].stats.knockons++;
    this.ev('knockon', { side: k.side, x: k.x, z: k.z });
    if (this.adv && this.adv.side === k.side) { this.awardAdvantage(); return; }
    this.whistle({ k: 'scrum', side: 1 - k.side, ...this.clampMark(k.x, k.z, 'scrum') }, 'Knock-on');
  }
  forwardPass(from) {
    const side = from.p.team.side;
    this.ev('forward', { side, x: from.x, z: from.z });
    if (this.adv && this.adv.side === side) { this.awardAdvantage(); return; }
    this.whistle({ k: 'scrum', side: 1 - side, ...this.clampMark(from.x, from.z, 'scrum') }, 'Forward pass');
  }

  // ---------------- passing ----------------
  // pass to the left (-1) or right (+1) of the way they attack; a skip pass misses out the nearest player
  passBy(p, dir, o = {}) {
    if (this.ball.holder !== p || (p.act && (p.act.k === ACT.pass || p.act.k === ACT.kick || p.act.k === ACT.trydive))) return false;
    const T = p.team;
    const target = o.target || this.pickReceiver(p, dir, !!o.skip);
    const offload = !!(p.act && p.act.k === ACT.tackled);
    if (offload && p.act.t > 0.42) return false;
    if (!target && !offload) return false;
    if (offload && !target) return false;
    p.start(ACT.pass, { go: offload ? CONTACT.offload : CONTACT.pass, side: dir, target, offload, dur: 0.45, busy: false, keep: offload });
    if (offload) { p.act.k = ACT.pass; p.act.offload = true; }
    return true;
  }
  pickReceiver(p, dir, skip) {
    const T = p.team, leftZ = -T.dir;            // their left, in z
    const pa = T.a(p.pos.x);
    const list = [];
    for (const q of T.active()) {
      if (q === p || q.down > 0 || q.bound || (q.act && [ACT.tackled, ACT.ground, ACT.miss].includes(q.act.k))) continue;
      const lat = (q.pos.z - p.pos.z) * leftZ * (dir < 0 ? 1 : -1);
      if (lat < 1.2) continue;
      const qa = T.a(q.pos.x);
      if (qa - pa > 3) continue;                  // well in front: not an option
      if (qa < -HL + 0.6 && pa >= -HL + 0.6) continue;   // never back into their own in-goal
      const d = dist(q.pos, p.pos);
      if (d > 22 || pa - qa > 9) continue;
      list.push({ q, lat, s: Math.abs(lat - 7) + Math.max(0, qa - pa) * 3 + Math.max(0, pa - qa - 6) });
    }
    if (!list.length) return null;
    list.sort((x, y) => x.lat - y.lat);
    if (skip && list.length > 1) return list[1].q;
    list.sort((x, y) => x.s - y.s);
    return list[0].q;
  }
  releasePass(p, a) {
    const T = p.team, b = this.ball, q = a.target;
    if (!q) return;
    const han = p.r('han') + T.diff.handle;
    const pressure = this.players.some((o) => o.team !== T && !o.off && o.down === 0 && dist(o.pos, p.pos) < 1.8);
    const d = dist(p.pos, q.pos);
    const v = clamp(9 + d * 0.45 + han * 3, 9, 19);
    let T0 = d / v;
    // lead the runner, but never aim in front of the passer: a flat or backward pass
    let tx = q.pos.x + q.vel.x * T0 * 0.95, tz = q.pos.z + q.vel.z * T0 * 0.95;
    // a computer receiver hits the ball at pace: aim a little ahead of where they stand
    if (q.human < 0 && q.speed < 3) tx += T.dir * (2 + this.r() * 1.5) * T0;
    tz = clamp(tz, -HW + 3, HW - 3);
    const pa = T.a(p.pos.x);
    if (T.a(tx) > pa - 0.25) tx = T.x(pa - 0.25);
    // error: the passer's hands and the pressure they are under
    const err = (0.18 + (1 - han) * 0.9) * (a.offload ? 1.8 : 1) * (pressure ? 1.4 : 1);
    tx += gauss(this.r) * err; tz += gauss(this.r) * err;
    // a forward pass: the hands throw it forward (now and then, more often in the tackle)
    const fpChance = 0.006 + (1 - han) * 0.03 + (a.offload ? 0.05 : 0) + (pressure ? 0.01 : 0);
    let fwd = false;
    const dx = tx - b.pos.x, dz = tz - b.pos.z, dd = Math.max(0.5, Math.hypot(dx, dz));
    T0 = dd / v;
    let vx = dx / T0, vz = dz / T0;
    if (this.r() < fpChance) { fwd = true; vx += T.dir * (1.5 + this.r() * 2.5); }
    const vy = (1.15 - b.pos.y) / T0 + 0.5 * P.G * T0;
    b.launch(vx, vy, vz, 'spiral', 18 * (a.side || 1));
    b.tried = null;
    b.lastTouch = p;
    b.from = { k: 'pass', p, x: p.pos.x, z: p.pos.z, t: this.time, target: q, fwd, offload: !!a.offload, T0 };
    if (a.offload) { T.stats.offloads++; p.st.offloads++; this.ev('offload', { idx: p.idx }); }
    // the receiver runs onto it
    q.ai.catchAt = { x: tx, z: tz, t: this.time + T0 };
    this.ev('pass', { idx: p.idx, to: q.idx, side: a.side });
    if (a.offload) { p.act = { k: ACT.tackled, t: 0.3, busy: true, dur: 1.4 }; p.down = 1.0; p.lock = 1.2; }
    if (this.kick && this.kick.side !== T.side) this.putOnside(this.kick.side);
  }

  // ---------------- kicking ----------------
  // kind: KICK.*; power 0..1; aim: { x, z } where it should come down (the computer's), or null (straight on, by power)
  kickBy(p, kind, power = 0.7, aim = null) {
    if (this.ball.holder !== p || (p.act && [ACT.pass, ACT.kick, ACT.trydive, ACT.tackled].includes(p.act.k))) return false;
    p.start(ACT.kick, { kind, go: kind === KICK.drop ? CONTACT.drop : CONTACT.kick, power, aim, dur: 0.85, busy: true });
    return true;
  }
  releaseKick(p, a) {
    const T = p.team, b = this.ball;
    const kk = clamp(p.r('kck') + T.diff.kick, 0.2, 1);
    const kind = a.kind, pw = clamp(a.power, 0.05, 1);
    const f = p.facing;
    let aim = a.aim;
    let elev = 0.65, mode = 'tumble', spinR = 13, y0 = 0.55;
    if (!aim) {
      // straight along where they face, as far as the power says
      const dist0 = kind === KICK.grubber ? 6 + pw * 10 : kind === KICK.chip ? 6 + pw * 10 : kind === KICK.bomb || kind === KICK.box ? 14 + pw * 22 : 18 + pw * (28 + 24 * kk);
      aim = { x: p.pos.x + Math.sin(f) * dist0, z: p.pos.z + Math.cos(f) * dist0 };
    }
    if (kind === KICK.bomb || kind === KICK.box) { elev = 1.12; }
    else if (kind === KICK.chip) elev = 0.85;
    else if (kind === KICK.grubber) { elev = 0.1; }
    else if (kind === KICK.cross) elev = 0.78;
    else if (kind === KICK.touch || kind === KICK.punt) { elev = 0.6; mode = kk > 0.6 && this.r() < 0.6 ? 'spiral' : 'tumble'; spinR = mode === 'spiral' ? 16 : 12; }
    else if (kind === KICK.drop) { this.dropGoalKick(p, kk); return; }
    // error grows with distance and poorer kickers
    const d = dist(aim, p.pos);
    const sd = (0.04 + (1 - kk) * 0.12) * d;
    let tx = aim.x + gauss(this.r) * sd, tz = aim.z + gauss(this.r) * sd;
    // a charge-down: a defender right in front as the boot swings
    const ch = this.players.find((o) => o.team !== T && !o.off && o.down === 0 && dist(o.pos, p.pos) < 1.4 && Math.cos(angTo(p.pos, o.pos) - f) > 0.5);
    b.pos.y = y0;
    if (ch && this.r() < 0.3) {
      b.launch(-Math.sin(f) * 4 + gauss(this.r), 2 + this.r() * 2, -Math.cos(f) * 4 + gauss(this.r), 'tumble', 20);
      b.lastTouch = ch;
      b.from = { k: 'charge', p: ch, x: ch.pos.x, z: ch.pos.z, t: this.time };
      ch.start(ACT.jump, { dur: 0.5, busy: false });
      this.kick = null;
      this.ev('chargedown', { idx: ch.idx });
      return;
    }
    let v;
    if (kind === KICK.grubber) {
      const dx = tx - p.pos.x, dz = tz - p.pos.z, dd = Math.hypot(dx, dz) || 1;
      const sp = 9 + pw * 9;
      v = { x: (dx / dd) * sp, y: 2.2, z: (dz / dd) * sp };
    } else v = kickVelocity({ x: p.pos.x, z: p.pos.z }, y0, tx, tz, elev, mode);
    b.launch(v.x, v.y, v.z, mode, spinR);
    b.lastTouch = p;
    b.from = { k: 'kick', p, x: p.pos.x, z: p.pos.z, t: this.time, kind };
    const pa = T.a(p.pos.x);
    this.kick = { side: T.side, a: pa, x: p.pos.x, z: p.pos.z, kind, bounced: false, touched: false, in22: pa <= -(HL - 22), fromOwnHalf: pa < 0, t: this.time, kicker: p, pen: !!a.pen, free: !!a.free };
    if (this.kick && this.kick.side !== T.side) this.putOnside(this.kick.side);
    this.markKickOffside(T.side, p);
    T.stats.kicks++; p.st.kicks++;
    this.ev('kick', { side: T.side, kind, idx: p.idx });
  }
  dropGoalKick(p, kk) {
    const T = p.team, b = this.ball;
    const gx = T.x(HL), d = Math.hypot(gx - p.pos.x, p.pos.z);
    const ang = Math.atan2(gx - p.pos.x, -p.pos.z);
    const sd = 0.012 + (1 - kk) * 0.035 + d * 0.0006;
    const hd = ang + gauss(this.r) * sd;
    const v0 = clamp(16 + d * 0.33 + (1 - kk) * 2, 16, 33) * (1 + gauss(this.r) * 0.03);
    const el = 0.5;
    b.pos.y = 0.3;
    b.launch(Math.sin(hd) * Math.cos(el) * v0, Math.sin(el) * v0, Math.cos(hd) * Math.cos(el) * v0, 'tumble', 14);
    b.lastTouch = p;
    b.from = { k: 'kick', p, x: p.pos.x, z: p.pos.z, t: this.time, kind: KICK.drop };
    this.kick = { side: T.side, a: T.a(p.pos.x), x: p.pos.x, z: p.pos.z, kind: KICK.drop, bounced: false, touched: false, in22: false, fromOwnHalf: false, t: this.time, kicker: p, drop: true };
    this.markKickOffside(T.side, p);
    this.ev('dropgoal', { idx: p.idx });
    this.watchGoal = { side: T.side, kind: 'drop', p };
  }
  // the kicker's teammates in front of the kicker are offside until the kicker (or an onside teammate) runs past them
  markKickOffside(side, kicker) {
    const T = this.teams[side], ka = T.a(kicker.pos.x);
    for (const q of T.active()) if (q !== kicker && T.a(q.pos.x) > ka + 0.5) q.offside = true;
  }
  putOnside(side, why) { for (const q of this.teams[side].on) q.offside = false; }
  offsideUpdate() {
    const k = this.kick;
    if (!k) return;
    const T = this.teams[k.side];
    // the line: the kicker, or any onside teammate who has run up
    let line = -1e9;
    for (const q of T.active()) if (!q.offside) line = Math.max(line, T.a(q.pos.x));
    for (const q of T.active()) if (q.offside && T.a(q.pos.x) <= line + 0.2) q.offside = false;
    // the other side runs 5 m with it or passes it: everybody onside
    const c = this.carrier();
    if (c && c.team !== T && c.ai.carryFrom && dist(c.pos, c.ai.carryFrom) > 5) this.putOnside(k.side);
    // a drop goal on its way: did it go over?
    if (this.watchGoal && this.ball.state === 'air') this.checkGoalFlight();
  }
  checkGoalFlight() {
    const w = this.watchGoal, b = this.ball, T = this.teams[w.side];
    if (T.a(b.pos.x) >= HL && Math.abs(b.pos.z) < 30) {
      this.watchGoal = null;
      const good = Math.abs(b.pos.z) < P.POST_HALF - 0.05 && b.pos.y > P.BAR_H + 0.05;
      if (good) {
        this.points(w.side, 'drop', w.p);
        this.ev('goal', { kind: 'drop', side: w.side, good: true, idx: w.p.idx });
        this.whistle({ k: 'kickoff', side: 1 - w.side, wait: 2.6 }, 'Drop goal');
      } else this.ev('goal', { kind: 'drop', side: w.side, good: false, idx: w.p.idx });
    } else if (b.state !== 'air') this.watchGoal = null;
  }

  // ---------------- contact: tackles ----------------
  contact(dt) {
    const c = this.carrier();
    if (!c) return;
    if (c.act && (c.act.k === ACT.tackled || c.act.k === ACT.trydive)) {
      if (c.act.k === ACT.tackled) this.stepTackled(c);
      return;
    }
    for (const d of c.team.opp.active()) {
      if (d.down > 0 || d.bound || d.lock > 0) continue;
      const dd = dist(d.pos, c.pos);
      const a = d.act;
      if (a && (a.k === ACT.tackle || a.k === ACT.dive) && !a.done) {
        if (a.t >= (a.k === ACT.dive ? 0.22 : 0.1)) {
          a.done = true;
          if (dd < (a.k === ACT.dive ? 1.5 : 1.35)) { this.resolveTackle(d, c, a.k === ACT.dive); return; }
          // missed: the tackler falls flat
          d.act = { k: ACT.miss, t: 0, busy: true, dur: 1.0 };
          d.down = a.k === ACT.dive ? 1.1 : 0;
          d.lock = a.k === ACT.dive ? 1.1 : 0.4;
        }
        continue;
      }
      // running into a defender: the defender wraps them up (a human defender who did not press tackle less well)
      if (dd < 0.78 && !d.offside) { this.resolveTackle(d, c, false, d.human >= 0 ? 0.12 : 0); return; }
    }
  }
  // a tackle attempt by d (started by the computer or a human)
  tackleBy(d, mode = '') {
    if (d.down > 0 || d.bound || d.lock > 0 || (d.act && d.act.busy)) return false;
    const c = this.carrier();
    if (!c || c.team === d.team) {
      if (mode === 'dive' && this.ball.state === 'loose' && dist(d.pos, this.ball.pos) < 3) {
        // diving on a loose ball
        d.start(ACT.dive, { dur: 1.1, busy: true, done: true }); d.down = 0.9; d.lock = 1.0;
        const ux = this.ball.pos.x - d.pos.x, uz = this.ball.pos.z - d.pos.z, l = Math.hypot(ux, uz) || 1;
        d.facing = Math.atan2(ux, uz); d.vel.x = (ux / l) * 5; d.vel.z = (uz / l) * 5;
        if (l < 1.6 && this.r() < 0.7) { this.ball.hold(d); this.poss = d.team.side; this.goToGround(d); d.act.t = 0.3; }
        return true;
      }
      d.start(ACT.tackle, { dur: 0.45, busy: true, done: true }); d.lock = 0.35; return false;
    }
    const dd = dist(d.pos, c.pos);
    if (dd < 2.1 && mode !== 'dive') {
      d.start(ACT.tackle, { dur: 0.6, busy: true, tgt: c.idx });
      d.facing = angTo(d.pos, c.pos);
      // a lunge at the carrier
      const ux = (c.pos.x - d.pos.x) / (dd || 1), uz = (c.pos.z - d.pos.z) / (dd || 1);
      d.vel.x = ux * Math.max(4, d.speed); d.vel.z = uz * Math.max(4, d.speed);
      return true;
    }
    if (dd < (mode === 'dive' ? 3.8 : 3.3)) {
      d.start(ACT.dive, { dur: 1.2, busy: true, tgt: c.idx });
      d.facing = angTo(d.pos, c.pos);
      const ux = (c.pos.x + c.vel.x * 0.25 - d.pos.x), uz = (c.pos.z + c.vel.z * 0.25 - d.pos.z), l = Math.hypot(ux, uz) || 1;
      d.vel.x = (ux / l) * 7; d.vel.z = (uz / l) * 7;
      return true;
    }
    d.start(ACT.tackle, { dur: 0.4, busy: true, done: true });
    return false;
  }
  resolveTackle(d, c, dive, penalty = 0) {
    const D = d.team, C = c.team;
    // tackling while offside (from a breakdown or a kick): a penalty
    if (d.offside) { this.penaltyFor(C.side, d.pos.x, d.pos.z, 'Offside', d); return; }
    const front = Math.cos(angTo(d.pos, c.pos) - Math.atan2(c.vel.x, c.vel.z));
    let ps = 0.76 + 0.24 * (d.r('tck') - (c.r('agi') * 0.55 + c.r('str') * 0.45)) + D.diff.tackle - C.diff.tackle * 0.5;
    if (front < -0.3) ps += 0.05;
    if (front > 0.5) ps -= 0.14;                                   // chasing from behind
    if (c.fendT > 0) ps -= 0.18 * c.r('str') + 0.04;
    if (c.step) ps -= 0.22 * c.r('agi') + 0.04;
    if (c.speed > 7.5) ps -= 0.05;
    if (dive) ps -= 0.1;
    ps -= penalty;
    const helper = c.team.opp.active().find((q) => q !== d && q.down === 0 && !q.bound && dist(q.pos, c.pos) < 1.6);
    if (helper) ps += 0.14;
    if (this.isHuman(d)) ps += 0.05;
    ps = clamp(ps, 0.18, 0.97);
    if (this.r() > ps) {
      // missed
      d.act = { k: ACT.miss, t: 0, busy: true, dur: 1.2 };
      d.down = dive ? 1.1 : 0.8; d.lock = d.down + 0.2;
      D.stats.missed++; d.st.missed++;
      c.lock = 0; c.vel.x *= 0.75; c.vel.z *= 0.75;
      this.ev('missed', { idx: d.idx, by: c.idx });
      // through the line: a line break
      const ahead = c.team.opp.active().filter((q) => q.down === 0 && C.a(q.pos.x) > C.a(c.pos.x) + 1 && Math.abs(q.pos.z - c.pos.z) < 12).length;
      if (ahead <= 1) { this.ev('linebreak', { idx: c.idx }); C.stats.breaks++; c.st.breaks++; }
      return;
    }
    D.stats.tackles++; d.st.tackles++;
    // a high tackle now and then: a penalty, perhaps a card
    if (this.r() < 0.014 * D.diff.disc * (dive ? 0.3 : 1) * (d.human >= 0 ? 0.4 : 1)) {
      this.ev('high', { idx: d.idx });
      const card = this.r() < 0.22 ? (this.r() < 0.08 ? 'red' : 'yellow') : null;
      this.setAdv(C.side, 'pen', c.pos.x, c.pos.z, 'High tackle', d, card);
    }
    // dominance: who goes backwards
    const mom = (q) => q.mass * q.speed;
    const dom = (d.r('str') * 0.5 + d.r('tck') * 0.5) * 1.2 + mom(d) / 900 - (c.r('str') * 1.1 + mom(c) / 900);
    const dominant = dom > 0.35 + this.r() * 0.3;
    this.ev('tackle', { idx: d.idx, on: c.idx, big: dominant && d.speed > 4 });
    // near the try line: the carrier reaches out to score
    const ca = C.a(c.pos.x);
    if (ca >= HL - 1.4 && ca < HL && !dominant && this.r() < 0.42 + c.r('str') * 0.3) {
      d.act = { k: ACT.tackle, t: 0, busy: true, dur: 1.3 }; d.down = 1.2; d.lock = 1.4;
      c.facing = C.dir > 0 ? Math.PI / 2 : -Math.PI / 2;
      this.tryDive(c, HL - ca);
      return;
    }
    // tackled in the in-goal before grounding it: held up, or grounded in the tackle
    if (ca >= HL) {
      if (this.r() < 0.32 && front < 0) { this.ev('heldup', { idx: c.idx }); this.whistle({ k: 'dropgl', side: D.side }, 'Held up'); return; }
      this.tryScored(c, c.pos.x, c.pos.z);
      return;
    }
    // held up off the ground: a maul
    if (!dominant && c.fwd && this.r() < 0.015 + c.r('str') * 0.015 && C.active().some((q) => q !== c && q.down === 0 && dist(q.pos, c.pos) < 2.5)) {
      this.startMaul(c, d, 'open');
      return;
    }
    // down they go: a moment to offload first
    const push = dominant ? -0.9 : 0.6 + Math.min(0.8, c.speed * 0.1);
    c.act = { k: ACT.tackled, t: 0, busy: true, by: d.idx, push, dom: dominant, dur: 1.6 };
    c.lock = 1.2;
    d.act = { k: ACT.tackle, t: 0, busy: true, dur: 1.5, dom: dominant };
    d.down = 1.05; d.lock = 1.3;
    d.vel.x = c.vel.x * 0.4; d.vel.z = c.vel.z * 0.4;
    c.vel.x *= 0.35; c.vel.z *= 0.35;
    C.stats.metres += 0;
    // the computer decides now whether to offload (a human presses pass in the moment)
    if (!this.isHuman(c)) {
      const sup = C.active().find((q) => q !== c && q.down === 0 && !q.bound && dist(q.pos, c.pos) < 5 && C.a(q.pos.x) <= C.a(c.pos.x) + 0.5);
      const want = 0.08 + c.r('han') * 0.12 + C.style * 0.08 - (dominant ? 0.08 : 0);
      if (sup && this.r() < want) c.act.offloadTo = sup;
    }
  }
  stepTackled(c) {
    const a = c.act;
    // falling forward (or driven back)
    const f = c.facing, sp = a.push * 1.4;
    if (a.t < 0.45) { c.pos.x += Math.sin(f) * sp * STEP; c.pos.z += Math.cos(f) * sp * STEP; }
    if (a.offloadTo && a.t > 0.12 && !a.offDone) { a.offDone = true; this.passBy(c, 0, { target: a.offloadTo }); return; }
    if (a.t >= 0.55 && this.ball.holder === c) {
      // touch: they land over the line
      if (Math.abs(c.pos.z) > HW) { this.touch(c.pos.x, c.pos.z, c.team.side, { carried: true }); return; }
      this.startRuck(c);
    }
  }
  fendBy(p) { if (this.ball.holder === p && !p.busy) { p.fendT = 0.45; p.start(ACT.fend, { dur: 0.45, busy: false }); } }
  stepBy(p, dir) { if (this.ball.holder === p && !p.step && !(p.act && p.act.busy)) { p.step = { dir: dir || 1, t: 0 }; p.start(ACT.step, { dur: 0.35, busy: false, side: dir }); } }

  // ---------------- tries and goals ----------------
  tryScored(c, x, z) {
    const T = c.team;
    this.ball.holder = null;
    this.ball.place(x, z, 0.11);
    this.ball.state = 'dead';
    const kept = this.adv && this.adv.side === T.side ? this.adv : null;
    if (kept && kept.card && kept.offender) this.card(kept.offender, kept.card, kept.why);
    this.adv = null; this.knock = null;
    this.points(T.side, 'try', c);
    T.stats.tries++; c.st.tries++;
    this.ev('try', { side: T.side, idx: c.idx, x, z });
    this.clear();
    this.tryAt = { side: T.side, x, z, scorer: c };
    this.setState('try');
    for (const p of T.active()) if (p !== c && p.down === 0) p.start(ACT.celebrate, { dur: 2.8, busy: false });
    c.start(ACT.celebrate, { dur: 3, busy: false, scorer: true });
    for (const p of T.opp.active()) p.start(ACT.dejected, { dur: 2.6, busy: false });
  }
  afterTry() {
    const t = this.tryAt;
    if (!t) { this.startPending({ k: 'kickoff', side: 0 }); return; }
    this.tryAt = null;
    this.setupGoalKick('conv', t.side, t.x, t.z);
  }
  points(side, k, p) {
    this.score[side] += PTS[k];
    if (p) p.st.points += PTS[k];
    this.scoring.push({ side, k, min: Math.min(80, Math.ceil(this.clock / 60)), name: p ? p.d.last : '', idx: p ? p.idx : -1 });
    this.ev('score', { side, kind: k, score: this.score.slice() });
  }
  penaltyTry(side, offender) {
    this.points(side, 'pentry', null);
    this.teams[side].stats.tries++;
    if (offender) this.card(offender, 'yellow', 'Penalty try');
    this.ev('pentry', { side });
    this.ev('try', { side, idx: -1, x: this.X(side, HL), z: 0, pentry: true });
    this.clear();
    this.tryAt = null;
    this.adv = null;
    this.setState('try');
    this.pendingAfterTry = { k: 'kickoff', side: 1 - side };
    this.stateT = 0;
    this.afterTry = () => { this.afterTry = Match.prototype.afterTry; const pk = this.pendingAfterTry; this.pendingAfterTry = null; if (this.hooter) this.endHalf(); else this.startPending(pk); };
  }

  // a conversion or a penalty goal
  setupGoalKick(type, side, x, z) {
    this.clear();
    this.setState('goalkick');
    const T = this.teams[side], O = T.opp;
    const kicker = T.kicker;
    let gx, gz;
    if (type === 'conv') {
      gz = clamp(z, -HW + 1, HW - 1);
      gx = T.x(HL - AI.convBack(this, gz, kicker));
    } else { gx = x; gz = z; }
    this.gk = { type, side, x: gx, z: gz, kicker, phase: 'place', t: 0, heading: Math.atan2(T.x(HL) - gx, -gz), power: 0, acc: 0, m1: null, m2: null, back: T.a(gx) };
    this.ball.place(gx, gz, 0.2);
    this.put(kicker, gx - Math.sin(this.gk.heading) * 4.5, gz - Math.cos(this.gk.heading) * 4.5, this.gk.heading);
    kicker.start(ACT.place, { dur: 1.6, busy: true });
    // the kicking side watches from behind, the other side behind its try line (or 10 m back for a penalty)
    T.active().forEach((p, i) => { if (p !== kicker) this.put(p, T.x(T.a(gx) - 8 - (i % 4) * 2), clamp(gz + ((i % 7) - 3) * 4, -HW + 2, HW - 2), this.gk.heading); });
    O.active().forEach((p, i) => {
      const a = type === 'conv' ? -(HL + 1 + (i % 3) * 1.5) : Math.max(-(HL + 1), O.a(gx) - 12 - (i % 3) * 2);
      this.put(p, O.x(a), clamp(((i % 8) - 3.5) * 3.2 + (type === 'conv' ? 0 : gz * 0.4), -HW + 2, HW - 2), this.faceOf(O.side) + Math.PI);
    });
    this.ev('goalkick', { type, side, x: gx, z: gz, idx: kicker.idx });
    if (type === 'pen') T.stats.penAtt++; else T.stats.convAtt++;
  }
  stepGoalKick(dt) {
    const g = this.gk;
    if (!g) return;
    g.t += dt;
    const T = this.teams[g.side], k = g.kicker, b = this.ball;
    const h = this.humanFor(k) || (this.sideHuman(g.side) && !T.cpu ? this.sideHuman(g.side) : null);
    if (g.phase === 'place') {
      if (h && g.type === 'conv') {
        // a human walks back along the line (up and down) and presses to set the ball
        const want = (h.pk.mx * T.dir) * dt * 10;
        g.back = clamp(g.back - want, HL - 40, HL - 5);
        const gx = T.x(g.back);
        b.place(gx, g.z, 0.2);
        g.x = gx;
        g.heading = Math.atan2(T.x(HL) - gx, -g.z);
        this.put(k, gx - Math.sin(g.heading) * 4.5, g.z - Math.cos(g.heading) * 4.5, g.heading);
        k.act = { k: ACT.place, t: 1, busy: true };
        if ((h.tap & Human.B.action) && g.t > 0.4) { g.phase = 'aim'; g.t = 0; }
        if (g.t > 20) { g.phase = 'aim'; g.t = 0; }
      } else if (g.t > 1.5) { g.phase = 'aim'; g.t = 0; }
      return;
    }
    if (g.phase === 'aim') {
      if (h) {
        // aim with left and right, then two presses: power (the bar fills and empties) and accuracy (the needle swings)
        g.heading += (h.pk.mz || 0) * -T.dir * dt * 0.35;
        if (h.tap & Human.B.action) {
          if (g.m1 == null) { g.m1 = g.t; }
          else if (g.power === 0) { g.power = meterPower(g.t - g.m1); g.m2 = g.t; }
          else { g.acc = meterAcc(g.t - g.m2); this.goalKickGo(g); return; }
        }
        if (g.m1 != null && g.power === 0 && g.t - g.m1 > 2.4) { g.power = meterPower(2.4); g.m2 = g.t; }
        if (g.m2 != null && g.t - g.m2 > 1.6) { g.acc = 1; this.goalKickGo(g); return; }
        if (g.t > 25) { g.power = 0.8; g.acc = 0.4; this.goalKickGo(g); }
      } else if (g.t > 1.8) {
        // the computer: right on most of the time, by the kicker's skill and the distance
        const kk = k.r('kck') + T.diff.kick;
        const d = Math.hypot(T.x(HL) - g.x, g.z);
        g.power = clamp(AI.goalPower(d) + gauss(this.r) * (0.03 + (1 - kk) * 0.05), 0.2, 1.05);
        g.acc = clamp(gauss(this.r) * (0.14 + (1 - kk) * 0.38 + d * 0.004), -1, 1);
        this.goalKickGo(g);
      }
      return;
    }
    if (g.phase === 'run') {
      const runT = 1.3;
      const u = Math.min(1, g.t / runT), e = u * u * (3 - 2 * u) * 0.35 + u * 0.65;
      const ox = k.pos.x, oz = k.pos.z;
      k.pos.x = g.x - Math.sin(g.heading) * (4.5 - 4.0 * e);
      k.pos.z = g.z - Math.cos(g.heading) * (4.5 - 4.0 * e);
      k.vel.x = (k.pos.x - ox) / dt; k.vel.z = (k.pos.z - oz) / dt;
      k.facing = g.heading; k.face = g.heading;
      if (g.t >= runT - CONTACT.place && !(k.act && k.act.k === ACT.kick)) k.act = { k: ACT.kick, t: 0, busy: true, kind: KICK.place, dur: 1.6 };
      if (g.t >= runT) {
        k.vel.x = k.vel.z = 0;
        const v0 = 13 + g.power * 21;
        const el = 0.56;
        const hd = g.heading + g.acc * 0.06;
        b.launch(Math.sin(hd) * Math.cos(el) * v0, Math.sin(el) * v0, Math.cos(hd) * Math.cos(el) * v0, 'tumble', 13);
        b.lastTouch = k;
        g.phase = 'flight'; g.t = 0;
        this.ev('goalkicked', { type: g.type, side: g.side });
      }
      return;
    }
    if (g.phase === 'flight') {
      b.step(dt, this.r);
      const a = T.a(b.pos.x);
      if (!g.done && a >= HL) {
        g.done = true;
        const z = Math.abs(b.pos.z), y = b.pos.y;
        let good = z < P.POST_HALF - 0.06 && y > P.BAR_H + 0.04;
        // off an upright
        if (Math.abs(z - P.POST_HALF) < 0.12 && y > P.BAR_H) { good = this.r() < 0.4; b.vel.z = -b.vel.z * 0.5; this.ev('post', {}); }
        g.good = good;
        if (good) { this.points(g.side, g.type === 'conv' ? 'conv' : 'pen', k); if (g.type === 'conv') T.stats.conv++; else T.stats.pens++; }
        this.ev('goal', { kind: g.type, side: g.side, good, idx: k.idx });
      }
      if (g.done && g.t > 2.4 || g.t > 6 || (!g.done && b.state !== 'air')) {
        if (!g.done) { g.done = true; g.good = false; this.ev('goal', { kind: g.type, side: g.side, good: false, idx: k.idx }); }
        // what comes next: a kick-off by the side that conceded; a missed penalty goes to a 22 drop-out
        if (this.hooter) { this.gk = null; this.endHalf(); return; }
        const pk = g.type === 'conv' || g.good ? { k: 'kickoff', side: 1 - g.side, wait: 0.5 } : { k: 'drop22', side: 1 - g.side, wait: 0.5 };
        this.gk = null;
        this.pending = pk;
        this.setState('stopped');
      }
    }
  }
  goalKickGo(g) { g.phase = 'run'; g.t = 0; g.kicker.act = null; }

  // ---------------- rucks ----------------
  startRuck(c) {
    const T = c.team, b = this.ball;
    // the ball goes back toward the carrier's own side
    const bx = c.pos.x - T.dir * 0.75, bz = c.pos.z;
    b.place(bx, bz, 0.11);
    c.act = { k: ACT.ground, t: 0, busy: true, dur: 1.8 };
    c.down = 1.3; c.lock = 1.5;
    this.ruck = { x: bx, z: bz, side: T.side, t: 0, att: [], def: [], ready: -1, jackal: null, tackled: c, quality: 0, out: false, useT: 0 };
    this.anchor(T.side, bx, bz);
    this.kick = null; this.watchGoal = null;
    for (const p of this.players) p.offside = false;
    this.phase++;
    T.stats.rucks++;
    this.setState('ruck');
    this.knock = null;
    // the tackled player's metres
    const from = c.ai.carryFrom;
    if (from) { const m = Math.max(0, T.a(c.pos.x) - T.a(from.x)); c.st.metres += m; T.stats.metres += m; c.ai.carryFrom = null; }
    this.ev('ruck', { side: T.side, x: bx, z: bz });
    // advantage from earlier: still running
  }
  // who is in the ruck, and where they bind (attackers on their side of the ball, defenders on theirs)
  ruckSpot(side, i) {
    const r = this.ruck, T = this.teams[side];
    const own = side === r.side;
    const a0 = T.a(r.x) + (own ? -0.55 : 0.55);
    const k = Math.floor(i / 2) + 1;
    return { x: T.x(a0 - (k - 1) * 0.55), z: r.z + (i % 2 ? 0.45 : -0.45) * (i < 2 ? 1 : 1.2) };
  }
  joinRuck(p) {
    const r = this.ruck;
    if (!r || p.bound || p.off || p.down > 0) return false;
    const own = p.team.side === r.side;
    const list = own ? r.att : r.def;
    if (list.length >= 4) return false;
    list.push(p);
    p.bound = r;
    const s = this.ruckSpot(p.team.side, list.length - 1);
    p.pos.x = s.x; p.pos.z = s.z;
    p.face = p.facing = angTo(p.pos, { x: r.x, z: r.z });
    p.start(ACT.ruck, { busy: true, own });
    if (!own && list.length === 1 && r.att.length === 0 && dist(p.pos, r) < 1.6) { r.jackal = p; p.act.k = ACT.jackal; r.jackalT = 0; }
    return true;
  }
  stepRuck(dt) {
    const r = this.ruck;
    if (!r) { this.setState('play'); return; }
    r.t += dt;
    const T = this.teams[r.side], O = T.opp;
    // the bound players stay put
    r.att.forEach((p, i) => { const s = this.ruckSpot(T.side, i); p.pos.x = s.x; p.pos.z = s.z; });
    r.def.forEach((p, i) => { const s = this.ruckSpot(O.side, i); p.pos.x = s.x; p.pos.z = s.z; });
    // the jackal: hands on the ball before any attacker arrives
    if (r.jackal && !r.jackalDone) {
      r.jackalT += dt;
      if (r.att.length > 0 && r.jackalT < 0.9) {
        // cleaned out, or the jackal survives the clear-out
        r.jackalDone = true;
        const cl = r.att[0];
        const pj = 0.22 + 0.35 * (r.jackal.r('brk') - cl.r('str') * 0.5 - cl.r('brk') * 0.5);
        if (this.r() < clamp(pj, 0.04, 0.45)) {
          if (this.r() < 0.55) { this.ev('jackal', { idx: r.jackal.idx, won: 'pen' }); this.penaltyFor(O.side, r.x, r.z, 'Holding on', r.tackled); return; }
          this.ruckTurnover(r.jackal); return;
        }
        r.jackal.act.k = ACT.ruck;
        r.jackal = null;
      } else if (r.jackalT >= 0.9) {
        r.jackalDone = true;
        if (this.r() < 0.7) { this.ev('jackal', { idx: r.jackal.idx, won: 'pen' }); this.penaltyFor(O.side, r.x, r.z, 'Holding on', r.tackled); return; }
        this.ruckTurnover(r.jackal); return;
      }
    }
    // the ball is ready once attackers have secured it
    if (r.ready < 0 && r.att.length > 0 && (!r.jackal || r.jackalDone)) {
      const pa = r.att.reduce((s, p) => s + p.r('brk') * 0.6 + p.r('str') * 0.4, 0);
      const pd = r.def.reduce((s, p) => s + p.r('brk') * 0.6 + p.r('str') * 0.4, 0);
      // counter-ruck: more defenders, stronger, drive over the ball
      if (pd > pa * 1.25 && r.def.length > r.att.length && this.r() < 0.18) { this.ruckTurnover(r.def[0]); return; }
      // the odd infringement at the breakdown
      const rr = this.r();
      if (rr < 0.022 * O.diff.disc) { this.penaltyFor(T.side, r.x, r.z, this.r() < 0.5 ? 'Hands in the ruck' : 'Off feet at the ruck', r.def[0] || O.active()[6]); return; }
      if (rr < 0.022 * O.diff.disc + 0.014 * T.diff.disc) { this.penaltyFor(O.side, r.x, r.z, 'Sealing off', r.att[0]); return; }
      const slow = clamp(0.6 + (pd - pa) * 0.5 + r.def.length * 0.25, 0.35, 2.6);
      r.ready = r.t + slow;
      r.quality = slow;
    }
    if (r.ready >= 0 && r.t >= r.ready && !r.out) {
      r.out = true;
      T.stats.rucksWon++;
      this.ev('ruckready', { side: T.side, fast: r.quality < 0.9 });
    }
    // nobody came to secure it: the defence takes it after a while (a turnover)
    if (r.att.length === 0 && r.t > 3.2) {
      if (r.def.length) { this.ruckTurnover(r.def[0]); return; }
      this.whistle({ k: 'scrum', side: T.side, ...this.clampMark(r.x, r.z, 'scrum') }, 'Ball not out');
      return;
    }
    // "use it": the ball has been there long enough
    if (r.out) {
      r.useT += dt;
      if (r.useT > 5.5) { this.ev('useit', {}); this.whistle({ k: 'scrum', side: O.side, ...this.clampMark(r.x, r.z, 'scrum') }, 'Use it'); }
    }
  }
  // the scrum-half (or whoever is there) lifts the ball from the back of the ruck
  pickFromRuck(p) {
    const r = this.ruck;
    if (!r || !r.out || p.team.side !== r.side) return false;
    if (dist(p.pos, r) > 1.9) return false;
    this.endRuck();
    this.ball.hold(p);
    p.start(ACT.pickup, { dur: 0.35, busy: false });
    p.ai.carryFrom = { x: p.pos.x, z: p.pos.z, t: this.time };
    this.poss = p.team.side;
    // defenders who were offside at the breakdown
    const O = p.team.opp, line = O.a(r.x) - 1.3;
    for (const q of O.active()) if (O.a(q.pos.x) > line + 0.8 && !q.bound && q.human >= 0) q.offside = true;
    this.setState('play');
    this.ev('pickup', { idx: p.idx });
    return true;
  }
  endRuck() {
    const r = this.ruck;
    if (!r) return;
    for (const p of [...r.att, ...r.def]) { p.bound = null; p.act = { k: ACT.getup, t: 0, busy: true, dur: 0.9 }; p.lock = 0.95; p.face = null; }
    this.ruck = null;
  }
  ruckTurnover(p) {
    const r = this.ruck;
    const O = p.team;
    this.ev('turnover', { idx: p.idx, side: O.side });
    O.stats.turnovers++; p.st.turnovers++;
    if (this.adv && this.adv.side !== O.side) { /* the attack had advantage: back for it */ this.awardAdvantage(); return; }
    const x = r.x, z = r.z;
    this.endRuck();
    this.ball.hold(p);
    p.ai.carryFrom = { x: p.pos.x, z: p.pos.z, t: this.time };
    this.poss = O.side; this.phase = 0;
    this.setState('play');
    this.lostAdvantage(O.side);
  }

  // ---------------- mauls ----------------
  startMaul(c, d, from) {
    const T = c.team;
    this.maul = { x: c.pos.x, z: c.pos.z, side: T.side, carrier: c, att: [], def: [], t: 0, v: 0, stopped: 0, slowT: 0, useT: -1, from };
    this.kick = null;
    for (const p of this.players) p.offside = false;
    for (const p of this.players) if (p.bound === this.ruck) p.bound = null;
    c.bound = this.maul; c.act = { k: ACT.maul, t: 0, busy: true, carrier: true }; c.face = this.faceOf(T.side);
    if (d) this.joinMaul(d);
    this.setState('maul');
    this.phase++;
    this.ev('maul', { side: T.side });
  }
  joinMaul(p) {
    const m = this.maul;
    if (!m || p.bound || p.off || p.down > 0) return false;
    const own = p.team.side === m.side;
    const list = own ? m.att : m.def;
    if (list.length >= 6) return false;
    list.push(p);
    p.bound = m;
    p.start(ACT.maul, { busy: true, own });
    p.face = this.faceOf(p.team.side);
    return true;
  }
  maulSpot(side, i) {
    const m = this.maul, T = this.teams[side];
    const own = side === m.side;
    const a0 = T.a(m.x) + (own ? -0.8 : 0.75);
    const row = Math.floor(i / 3), col = (i % 3) - 1;
    return { x: T.x(a0 - row * 0.65), z: m.z + col * 0.55 };
  }
  stepMaul(dt) {
    const m = this.maul;
    if (!m) { this.setState('play'); return; }
    m.t += dt;
    const T = this.teams[m.side], O = T.opp, c = m.carrier;
    // the shove: forwards' power, and numbers
    const pw = (L) => L.reduce((s, p) => s + p.r('str') * 0.6 + p.r('set') * 0.4, 0);
    const pa = pw(m.att) + c.r('str') * 0.5 + (m.humanDrive ? 0.35 : 0), pd = pw(m.def) + (m.humanHold ? 0.35 : 0);
    const target = clamp((pa - pd * 0.95) * 0.55, -0.8, 1.6) + (m.att.length >= 3 ? 0.2 : 0);
    m.v += (target - m.v) * Math.min(1, dt * 1.5);
    if (m.t < 1.0) m.v = Math.min(m.v, 0.3);
    m.x += T.dir * m.v * dt;
    m.z += (this.r() - 0.5) * 0.2 * dt;
    c.pos.x = m.x; c.pos.z = m.z; c.facing = this.faceOf(T.side);
    m.att.forEach((p, i) => { const s = this.maulSpot(T.side, i); p.pos.x = s.x; p.pos.z = s.z; p.facing = this.faceOf(T.side); });
    m.def.forEach((p, i) => { const s = this.maulSpot(O.side, i); p.pos.x = s.x; p.pos.z = s.z; p.facing = this.faceOf(O.side); });
    this.ball.pos.x = m.x - T.dir * 0.3; this.ball.pos.z = m.z; this.ball.pos.y = 0.95; this.ball.holder = c; this.ball.state = 'held';
    // over the line: a try for the man at the back
    if (T.a(m.x) >= HL + 0.5) {
      if (this.r() < 0.2) { this.endMaul(); this.ev('heldup', { idx: c.idx }); this.whistle({ k: 'dropgl', side: O.side }, 'Held up'); return; }
      this.endMaul();
      this.tryScored(c, m.x, m.z);
      return;
    }
    // touch
    if (Math.abs(m.z) > HW - 0.5) { this.endMaul(); this.touch(m.x, m.z, T.side, { carried: true }); return; }
    // the defence pulls it down (a penalty, and near the line a penalty try)
    if (m.t > 1.2 && m.v > 0.4 && this.r() < dt * 0.05 * O.diff.disc) {
      const near = T.a(m.x) > HL - 5;
      const off = m.def[0] || O.active()[0];
      this.endMaul();
      if (near && this.r() < 0.5) { this.penaltyTry(T.side, off); return; }
      this.penaltyFor(T.side, m.x, m.z, 'Collapsing the maul', off);
      return;
    }
    // stopped: use it
    if (m.t > 1.2 && m.v < 0.2) m.slowT += dt; else m.slowT = Math.max(0, m.slowT - dt * 0.5);
    if (m.slowT > 1.4 && m.useT < 0) { m.useT = 0; m.stopped++; this.ev('useit', {}); }
    if (m.useT >= 0) m.useT += dt;
    // the scrum-half takes it from the back when it stops (or when the computer decides it has gone far enough)
    const sh = T.sh;
    const done = m.release || (m.useT > 1.0 && !sh.bound) || m.t > 9;
    if (done && m.useT < 5) {
      if (!sh.bound && dist(sh.pos, m) < 4.5) {
        this.endMaul();
        this.ball.hold(sh);
        sh.pos.x = m.x - T.dir * 1.6; sh.pos.z = m.z;
        sh.ai.carryFrom = { x: sh.pos.x, z: sh.pos.z, t: this.time };
        this.setState('play');
        this.ev('pickup', { idx: sh.idx });
        return;
      }
    }
    if (m.useT > 5) { this.endMaul(); this.whistle({ k: 'scrum', side: O.side, ...this.clampMark(m.x, m.z, 'scrum') }, 'Maul stopped: use it'); }
  }
  endMaul() {
    const m = this.maul;
    if (!m) return;
    for (const p of [m.carrier, ...m.att, ...m.def]) { p.bound = null; p.act = { k: ACT.getup, t: 0, busy: true, dur: 0.5 }; p.lock = 0.4; p.face = null; }
    this.maul = null;
  }

  // ---------------- scrums ----------------
  setupScrum(side, x, z, why) {
    this.clear();
    const mk = this.clampMark(x, z, 'scrum');
    this.setState('scrum');
    const T = this.teams[side], O = T.opp;
    this.anchor(side, mk.x, mk.z);
    this.scrum = { x: mk.x, z: mk.z, side, phase: 'set', t: 0, q: [null, null], early: [false, false], push: 0, shift: 0, out: false, why, resets: 0 };
    this.ball.place(mk.x, mk.z, 0.11);
    this.ball.state = 'set';
    for (const S of [T, O]) this.placeScrum(S);
    this.poss = side;
    T.stats.scrums++;
    this.ev('scrum', { side, x: mk.x, z: mk.z, why });
  }
  // the eight forwards bound in a 3-4-1, the scrum-halves at the side, the backs five metres back
  scrumSpot(S, num) {
    const sc = this.scrum, d = S.dir;
    const a0 = S.a(sc.x + sc.shift * this.teams[sc.side].dir);
    const left = -d;                   // the team's left in z
    const L = {
      1: [-0.55, left * 0.55], 2: [-0.55, 0], 3: [-0.55, -left * 0.55], 4: [-1.45, left * 0.3], 5: [-1.45, -left * 0.3],
      6: [-1.35, left * 0.95], 7: [-1.35, -left * 0.95], 8: [-2.3, 0],
    }[num];
    return { x: S.x(a0 + L[0]), z: sc.z + L[1] };
  }
  placeScrum(S) {
    const sc = this.scrum, own = S.side === sc.side;
    const f = this.faceOf(S.side);
    const fw = [];
    for (let n = 1; n <= 8; n++) {
      let p = S.byNum(n);
      if (!p) p = S.active().find((q) => q.fwd && !fw.includes(q)) || S.active().find((q) => !fw.includes(q) && q.num > 11);
      if (!p || fw.includes(p)) continue;
      fw.push(p);
      const s = this.scrumSpot(S, n);
      this.put(p, s.x, s.z, f);
      p.bound = sc; p.scrumNum = n;
      p.start(ACT.scrum, { busy: true, num: n });
    }
    sc[own ? 'attPack' : 'defPack'] = fw;
    const sh = S.sh;
    const left = -S.dir;
    const a0 = S.a(sc.x);
    if (own) this.put(sh, S.x(a0 - 0.2), sc.z + left * 1.1, f - left * S.dir * 1.2);
    else this.put(sh, S.x(a0 - 0.9), sc.z - this.teams[sc.side].dir * 1.5, f);
    // the backs: five metres behind the last feet, spread toward the open side
    const open = sc.z <= 0 ? 1 : -1;
    const backs = S.active().filter((p) => !fw.includes(p) && p !== sh).sort((p, q) => p.num - q.num);
    const line = a0 - 2.3 - 5.5;
    backs.forEach((p) => {
      let a = line - 1, z;
      switch (p.num) {
        case 10: a = line - 1.5; z = sc.z + open * 7; break;
        case 12: a = line - 2.5; z = sc.z + open * 13; break;
        case 13: a = line - 3.5; z = sc.z + open * 19; break;
        case 15: a = line - 12; z = sc.z * 0.4; break;
        case 11: case 14: { const isOpen = (p.num === 11 ? left : -left) === open; z = isOpen ? open * (HW - 4) : -open * Math.min(HW - 5, Math.abs(sc.z) + 9) * (sc.z === 0 ? 1 : 1); if (!isOpen) z = sc.z - open * 9; a = line - (isOpen ? 4 : 3); break; }
        default: z = sc.z + open * 10;
      }
      if (!own) a = line - 0.5 - (p.num === 15 ? 14 : 0) + (p.num === 15 ? 0 : 1);
      this.put(p, S.x(a), clamp(z, -HW + 2, HW - 2), f);
    });
  }
  stepScrum(dt) {
    const sc = this.scrum;
    if (!sc) { this.setState('play'); return; }
    sc.t += dt;
    const T = this.teams[sc.side], O = T.opp;
    for (const S of [T, O]) for (const p of (S === T ? sc.attPack : sc.defPack) || []) { const s = this.scrumSpot(S, p.scrumNum); p.pos.x = s.x; p.pos.z = s.z; }
    // "crouch" (0.4 s), "bind" (1.1 s), "set" (1.8 s): a human presses the engage button on "set"
    if (sc.phase === 'set') {
      for (const S of [T, O]) {
        const h = this.sideHuman(S.side);
        if (!h || S.cpu) continue;
        if ((h.tap & Human.B.action) && sc.q[S.side] == null) {
          const err = sc.t - 1.8;
          if (err < -0.25) { sc.early[S.side] = true; sc.q[S.side] = 0; }
          else sc.q[S.side] = clamp(1 - Math.abs(err) / 0.55, 0, 1);
        }
      }
      if (sc.t >= 1.8 && !sc.called) { sc.called = true; this.ev('scrumset', {}); }
      if (sc.t >= 2.5) {
        for (const S of [T, O]) if (sc.q[S.side] == null) sc.q[S.side] = clamp(0.45 + S.byNum(1 + (S.side === sc.side ? 0 : 0))?.r('set') * 0.35 + (this.r() - 0.5) * 0.35, 0.1, 1);
        // early engagement: a free kick
        for (const S of [T, O]) if (sc.early[S.side]) { this.ev('early', { side: S.side }); this.whistle({ k: 'freekick', side: 1 - S.side, x: sc.x, z: sc.z }, 'Early engagement'); return; }
        sc.phase = 'feed'; sc.t = 0;
        this.ev('engage', {});
      }
      return;
    }
    const pack = (L) => (L || []).reduce((s, p) => s + p.r('str') * 0.55 + p.r('set') * 0.45, 0) / 8;
    if (sc.phase === 'feed') {
      // the scrum-half feeds, the hooker strikes, it goes back through the feet
      const pa = pack(sc.attPack) * (0.82 + 0.3 * sc.q[T.side]) + this.humanPush(T.side, dt);
      const pd = pack(sc.defPack) * (0.82 + 0.3 * sc.q[O.side]) + this.humanPush(O.side, dt);
      sc.push += ((pa - pd) - sc.push) * Math.min(1, dt * 2);
      sc.shift += clamp(sc.push * 2.2, -1.2, 1.2) * dt;
      const sh = T.sh;
      if (sc.t < 0.7) { sh.act = { k: ACT.feed, t: sc.t, busy: true }; }
      // the ball travels back
      const u = clamp((sc.t - 0.55) / 1.1, 0, 1);
      const S8 = this.scrumSpot(T, 8);
      this.ball.place(lerp(sc.x, S8.x + T.dir * 0.5, u), lerp(sc.z, S8.z, u), 0.11);
      if (sc.t >= 1.9) {
        const rel = sc.push / Math.max(0.3, (pack(sc.attPack) + pack(sc.defPack)) / 2);
        const rr = this.r();
        if (rel < -0.09) {
          if (rr < 0.42) { this.ev('scrumpen', { side: O.side }); this.penaltyFor(O.side, sc.x, sc.z, 'Scrum: collapsing', sc.attPack[0]); return; }
          if (rr < 0.6) { this.ev('againsthead', { side: O.side }); this.scrumOut(O); return; }
        } else if (rel > 0.09) {
          if (rr < 0.33) { this.ev('scrumpen', { side: T.side }); this.penaltyFor(T.side, sc.x, sc.z, 'Scrum: not taking the hit', sc.defPack[2] || sc.defPack[0]); return; }
        } else {
          if (rr < 0.05) { this.ev('scrumpen', { side: this.r() < 0.5 ? T.side : O.side }); const s = this.r() < 0.5 ? T : O; this.penaltyFor(s.side, sc.x, sc.z, 'Scrum: binding', (s === T ? sc.defPack : sc.attPack)[0]); return; }
          if (rr < 0.09 && sc.resets < 1) { sc.resets++; this.ev('reset', {}); sc.phase = 'set'; sc.t = 0; sc.called = false; sc.q = [null, null]; sc.shift = 0; sc.push = 0; return; }
          if (rr < 0.12) { this.ev('againsthead', { side: O.side }); this.scrumOut(O); return; }
        }
        this.scrumOut(T);
      }
    }
  }
  humanPush(side, dt) {
    const h = this.sideHuman(side);
    if (!h || this.teams[side].cpu) return 0;
    return (h.b & Human.B.action) ? 0.05 : 0;
  }
  // the ball is at the back: the scrum-half (or the number 8, picking up) takes it
  scrumOut(S) {
    const sc = this.scrum;
    const own = S.side === sc.side;
    if (own) this.teams[sc.side].stats.scrumsWon++;
    const sh = S.sh;
    const n8 = S.byNum(8);
    const S8 = this.scrumSpot(S, 8);
    // the scrum breaks up a beat later
    const packs = [...(sc.attPack || []), ...(sc.defPack || [])];
    for (const p of packs) { p.bound = null; p.act = { k: ACT.getup, t: 0, busy: true, dur: 0.6 }; p.lock = 0.55; p.face = null; }
    this.scrum = null;
    const pick = n8 && this.r() < (S.a(S8.x) > HL - 12 ? 0.35 : 0.1) ? n8 : sh;
    if (pick === sh) this.put(sh, S8.x - S.dir * 0.9, S8.z + 0.3, this.faceOf(S.side));
    this.ball.hold(pick);
    pick.ai.carryFrom = { x: pick.pos.x, z: pick.pos.z, t: this.time };
    pick.lock = 0;
    this.poss = S.side; this.phase = 0;
    // the defending backs may come up now; the scrum's offside line held them till here
    this.setState('play');
    this.ev('scrumwon', { side: S.side, own });
  }

  // ---------------- lineouts ----------------
  setupLineout(side, x, zs) {
    this.clear();
    const T = this.teams[side], O = T.opp;
    const mk = this.clampMark(x, 0, 'lineout');
    zs = zs >= 0 ? 1 : -1;
    this.setState('lineout');
    this.anchor(side, mk.x, zs * (HW - 10));
    this.lineout = { x: mk.x, zs, side, phase: 'call', t: 0, target: null, guess: null, throwQ: null, winner: null, jumper: null };
    const lo = this.lineout;
    // seven forwards a side, a metre apart, between 5 and 15 metres in from touch; hookers at the line
    const order = [1, 4, 3, 5, 6, 8, 7];
    const dists = [5.6, 6.6, 7.8, 9.6, 10.8, 12.6, 13.8];
    for (const S of [T, O]) {
      const f = zs > 0 ? 0 : Math.PI;        // facing in from the touchline... adjusted below
      const own = S === T;
      const a = S.a(mk.x) - 0.5;
      const used = new Set();
      order.forEach((n, i) => {
        let p = S.byNum(n);
        if (!p || used.has(p)) p = S.active().find((q) => q.fwd && q.num !== 2 && !used.has(q) && !order.slice(0, i).map((m) => S.byNum(m)).includes(q));
        if (!p) return;
        used.add(p);
        this.put(p, S.x(a), zs * (HW - dists[i]), zs > 0 ? 0 : Math.PI);
        p.bound = lo; p.loNum = n; p.start(ACT.lineout, { busy: true, role: 'stand' });
      });
      lo[own ? 'att' : 'def'] = [...used];
      const hk = S.role(2);
      if (own) { this.put(hk, mk.x, zs * (HW + 0.6), zs > 0 ? Math.PI : 0); hk.bound = lo; hk.start(ACT.throwin, { busy: true, t: 0 }); lo.hooker = hk; }
      else { this.put(hk, S.x(S.a(mk.x) - 1.5), zs * (HW - 2.2), S.dir > 0 ? Math.PI / 2 : -Math.PI / 2); }
      const sh = S.sh;
      this.put(sh, S.x(S.a(mk.x) - (own ? 3.2 : 4.0)), zs * (HW - 10.5), S.dir > 0 ? Math.PI / 2 : -Math.PI / 2);
      // backs ten metres back
      const backs = S.active().filter((p) => !used.has(p) && p !== sh && p !== hk).sort((p, q) => p.num - q.num);
      const line = S.a(mk.x) - 10.5;
      backs.forEach((p) => {
        let a2 = line - 1, z;
        switch (p.num) {
          case 10: a2 = line - 0.5; z = zs * (HW - 14); break;
          case 12: a2 = line - 2; z = zs * (HW - 20); break;
          case 13: a2 = line - 3; z = zs * (HW - 26); break;
          case 11: case 14: { const far = (p.num === 14) === (S.dir * zs > 0); z = far ? -zs * (HW - 4) : zs * (HW - 2.5); a2 = far ? line - 4 : line + 0.5; break; }
          case 15: a2 = line - 14; z = -zs * 8; break;
          default: z = zs * (HW - 18);
        }
        if (!own && p.num === 15) a2 = line - 18;
        this.put(p, S.x(a2), clamp(z, -HW + 1.5, HW - 1.5), S.dir > 0 ? Math.PI / 2 : -Math.PI / 2);
      });
    }
    this.ball.holder = null; this.ball.state = 'set';
    this.ball.place(mk.x, zs * (HW + 0.75), 2.25);
    this.poss = side;
    T.stats.lineouts++;
    this.ev('lineout', { side, x: mk.x, zs });
  }
  // targets: 0 front, 1 middle, 2 back
  loJumper(S, tgt) {
    const lo = this.lineout;
    const want = [4, 5, 6][tgt];
    const L = S.side === lo.side ? lo.att : lo.def;
    return L.find((p) => p.loNum === want) || L[Math.min(L.length - 1, [1, 3, 5][tgt])] || L[0];
  }
  stepLineout(dt) {
    const lo = this.lineout;
    if (!lo) { this.setState('play'); return; }
    lo.t += dt;
    const T = this.teams[lo.side], O = T.opp;
    const hk = lo.hooker;
    if (hk && hk.act && hk.act.k === ACT.throwin && !hk.act.thrown) hk.act.t = Math.min(hk.act.t, 0.25);
    if (lo.phase === 'call') {
      // the throwing side calls a jumper; the other side picks one to contest
      const ht = this.sideHuman(T.side), hd = this.sideHuman(O.side);
      if (ht && !T.cpu && lo.target == null) {
        if (ht.tap & Human.B.passL) lo.target = 0; else if (ht.tap & Human.B.action) lo.target = 1; else if (ht.tap & Human.B.passR) lo.target = 2;
        if (lo.t > 8) lo.target = 1;
      } else if (lo.target == null && lo.t > 0.9) lo.target = AI.lineoutCall(this, T);
      if (hd && !O.cpu && lo.guess == null) {
        if (hd.tap & Human.B.passL) lo.guess = 0; else if (hd.tap & Human.B.action) lo.guess = 1; else if (hd.tap & Human.B.passR) lo.guess = 2;
        if (lo.t > 8) lo.guess = this.r() < 0.5 ? 1 : 0;
      } else if (lo.guess == null && lo.t > 0.9) lo.guess = AI.lineoutGuess(this, O, lo.target);
      if (lo.target != null && lo.guess != null && lo.t > 1.2) { lo.phase = 'throw'; lo.t = 0; }
      return;
    }
    if (lo.phase === 'throw') {
      const ht = this.sideHuman(T.side);
      if (ht && !T.cpu) {
        // the throw: a needle swings; press on the middle for a straight throw
        if ((ht.tap & Human.B.action) && lo.t > 0.15) lo.throwQ = meterAcc(lo.t - 0.15);
        if (lo.t > 4) lo.throwQ = 0.6;
      } else if (lo.t > 0.8) lo.throwQ = clamp(gauss(this.r) * (0.18 + (1 - hk.r('set')) * 0.4), -1, 1);
      if (lo.throwQ == null) return;
      hk.act = { k: ACT.throwin, t: 0.3, busy: true, thrown: true };
      if (Math.abs(lo.throwQ) > 0.82) { this.ev('notstraight', { side: T.side }); this.whistle({ k: 'scrum', side: O.side, ...this.clampMark(lo.x, lo.zs * (HW - 15), 'scrum') }, 'Not straight'); return; }
      // the jumpers go up
      lo.jumper = this.loJumper(T, lo.target);
      lo.rival = lo.guess === lo.target ? this.loJumper(O, lo.guess) : (Math.abs(lo.guess - lo.target) === 1 && this.r() < 0.25 ? this.loJumper(O, lo.target) : null);
      for (const j of [lo.jumper, lo.rival]) if (j) j.act = { k: ACT.jump, t: 0, busy: true };
      // lifters either side of each jumper
      for (const j of [lo.jumper, lo.rival]) {
        if (!j) continue;
        const L = j.team.side === lo.side ? lo.att : lo.def;
        const i = L.indexOf(j);
        for (const q of [L[i - 1], L[i + 1]]) if (q) q.act = { k: ACT.lift, t: 0, busy: true, j: j.idx };
      }
      const from = { x: lo.x, y: 2.25, z: lo.zs * (HW + 0.75) };
      const tz = lo.jumper.pos.z, dz = tz - from.z, tt = 0.55 + Math.abs(dz) * 0.035;
      lo.flight = { from, to: { x: lo.x + lo.throwQ * 0.6, y: 3.1, z: tz }, T: tt };
      this.ball.state = 'set';
      lo.phase = 'air'; lo.t = 0;
      return;
    }
    if (lo.phase === 'air') {
      const f = lo.flight, u = Math.min(1, lo.t / f.T);
      // the ball's arc
      this.ball.pos.x = lerp(f.from.x, f.to.x, u); this.ball.pos.z = lerp(f.from.z, f.to.z, u);
      this.ball.pos.y = lerp(f.from.y, f.to.y, u) + Math.sin(u * Math.PI) * 1.1;
      this.ball.state = 'set';
      // the jumpers rise to meet it
      for (const j of [lo.jumper, lo.rival]) if (j) { const k = clamp((lo.t - f.T + 0.6) / 0.45, 0, 1); j.y = Math.sin(Math.min(1, k) * Math.PI / 2) * 1.35; }
      if (u >= 1) {
        let win = true;
        if (lo.rival) {
          const pa = 0.6 + 0.4 * (lo.jumper.r('set') - lo.rival.r('set')) + (lo.jumper.d.height - lo.rival.d.height) * 0.8 - Math.abs(lo.throwQ) * 0.3 + (lo.guess === lo.target ? 0 : 0.25);
          win = this.r() < clamp(pa, 0.3, 0.9);
        } else win = this.r() < 0.97 - Math.abs(lo.throwQ) * 0.15;
        const catcher = win ? lo.jumper : (lo.rival || this.loJumper(O, lo.target));
        lo.winner = catcher.team.side;
        this.ball.hold(catcher);
        this.ball.pos.y = catcher.y + 2.4;
        lo.phase = 'catch'; lo.t = 0;
        catcher.team.stats.lineoutsWon += catcher.team.side === lo.side ? 1 : 0;
        if (!win) { this.ev('steal', { idx: catcher.idx, side: catcher.team.side }); catcher.team.stats.turnovers++; }
        this.ev('lineoutwon', { side: catcher.team.side, idx: catcher.idx, own: win });
      }
      return;
    }
    if (lo.phase === 'catch') {
      const c = this.ball.holder;
      const W = this.teams[lo.winner];
      for (const j of [lo.jumper, lo.rival]) if (j) j.y = Math.max(0, j.y - dt * 3.2);
      if (lo.t < 0.45) return;
      // a maul near their line, or the ball off the top to the scrum-half
      const maul = lo.winner === lo.side && AI.wantMaul(this, W, lo);
      const all = [...lo.att, ...lo.def];
      for (const p of all) { p.bound = null; p.act = null; p.y = 0; p.face = null; }
      if (hk) { hk.bound = null; hk.act = null; }
      this.lineout = null;
      this.poss = lo.winner; this.phase = 0;
      if (maul) {
        c.y = 0;
        this.startMaul(c, null, 'lineout');
        const mates = W.active().filter((p) => p.fwd && p !== c).sort((p, q) => dist(p.pos, c.pos) - dist(q.pos, c.pos)).slice(0, 5);
        for (const p of mates) this.joinMaul(p);
        const opp = W.opp.active().filter((p) => p.fwd).sort((p, q) => dist(p.pos, c.pos) - dist(q.pos, c.pos)).slice(0, 5);
        for (const p of opp) this.joinMaul(p);
        return;
      }
      c.y = 0;
      this.setState('play');
      const sh = W.sh;
      if (sh && sh !== c) this.passBy(c, 0, { target: sh });
    }
  }

  // ---------------- penalties and free kicks ----------------
  // a penalty to `side` at (x, z): played as advantage if they have the ball, else the whistle
  penaltyFor(side, x, z, why, offender) {
    const T = this.teams[side];
    const O = T.opp;
    O.pens++; O.stats.pensConceded++;
    if (offender) offender.st.pens++;
    this.ev('penalty', { side, why, x, z, idx: offender ? offender.idx : -1 });
    // repeated offending in their own half: a warning, then a card
    let card = null;
    if (O.pens >= 5 && !O.warned) { O.warned = true; this.ev('warning', { side: O.side }); }
    else if (O.warned && O.pens >= 8 && offender && this.r() < 0.35) card = 'yellow';
    if (card && offender) this.card(offender, card, 'Repeated infringements');
    this.whistle({ k: 'penalty', side, x, z, why }, why);
  }
  card(p, k, why) {
    if (p.off) return;
    const T = p.team;
    p.off = true;
    p.binUntil = k === 'yellow' ? this.clock + 600 : 1e9;
    p.bound = null;
    if (this.ball.holder === p) this.ball.holder = null;
    this.cards.push({ side: T.side, idx: p.idx, k, min: Math.ceil(this.clock / 60), why });
    T.stats[k]++;
    this.ev('card', { side: T.side, idx: p.idx, kind: k, why });
    // off to the side
    p.pos.x = 0; p.pos.z = -(HW + 6);
  }
  setupPenalty(side, x, z, free, why) {
    this.clear();
    const T = this.teams[side], O = T.opp;
    const mk = { x: clamp(x, -(HL - 5), HL - 5), z: clamp(z, -(HW - 5), HW - 5) };
    this.setState('penalty');
    this.pen = { side, x: mk.x, z: mk.z, free, why, choice: null, t: 0, phase: 'choose', taker: null };
    // the offending side back ten metres (or to their try line)
    const a10 = Math.max(-HL, O.a(mk.x) - 10);
    O.active().forEach((p) => {
      const pa = O.a(p.pos.x);
      if (pa > a10 - 1 || dist(p.pos, mk) < 10) this.put(p, O.x(Math.min(pa, a10 - 1 - this.r() * 3)), clamp(p.pos.z, -HW + 1, HW - 1), this.faceOf(O.side));
    });
    // the taker on the mark with the ball
    const taker = T.active().reduce((b, p) => (!b || dist(p.pos, mk) < dist(b.pos, mk) ? p : b), null);
    this.pen.taker = taker;
    this.put(taker, mk.x, mk.z, this.faceOf(side));
    this.ball.hold(taker);
    this.poss = side;
    this.ev('penaltyset', { side, x: mk.x, z: mk.z, free, why });
  }
  // the options a side has from a penalty
  penaltyOptions(pen = this.pen) {
    const T = this.teams[pen.side];
    const d = Math.hypot(T.x(HL) - pen.x, pen.z);
    const o = [];
    if (!pen.free && d < 56) o.push('goal');
    o.push('touch');
    o.push('tap');
    o.push('scrum');
    return o;
  }
  choosePenalty(choice) { if (this.pen && !this.pen.choice && this.penaltyOptions().includes(choice)) this.pen.choice = choice; }
  stepPenalty(dt) {
    const pn = this.pen;
    if (!pn) { this.setState('play'); return; }
    pn.t += dt;
    const T = this.teams[pn.side];
    const h = this.sideHuman(pn.side);
    if (!pn.choice) {
      if (h && !T.cpu) {
        // keys: pass left - kick at goal, pass right - kick to touch, action - tap and go, kick - scrum
        const opts = this.penaltyOptions();
        if ((h.tap & Human.B.passL) && opts.includes('goal')) pn.choice = 'goal';
        else if (h.tap & Human.B.passR) pn.choice = 'touch';
        else if (h.tap & Human.B.action) pn.choice = 'tap';
        else if (h.tap & Human.B.kick) pn.choice = 'scrum';
        if (h.choice && opts.includes(h.choice)) { pn.choice = h.choice; h.choice = null; }
        if (pn.t > 25) pn.choice = opts.includes('goal') ? 'goal' : 'touch';
      } else if (pn.t > 1.4) pn.choice = AI.penaltyChoice(this, pn);
      if (!pn.choice) return;
      // after the hooter a kick to touch ends the half
      this.ev('penchoice', { side: pn.side, choice: pn.choice });
      pn.t = 0;
    }
    if (pn.choice === 'goal') { this.pen = null; this.setupGoalKick('pen', pn.side, pn.x, pn.z); return; }
    if (pn.choice === 'scrum') { this.pen = null; this.setupScrum(pn.side, pn.x, pn.z, 'Penalty scrum'); return; }
    if (pn.choice === 'tap') {
      const tk = pn.taker;
      this.pen = null;
      tk.start(ACT.tap, { dur: 0.5, busy: false });
      this.ball.hold(tk);
      tk.ai.carryFrom = { x: tk.pos.x, z: tk.pos.z, t: this.time };
      this.phase = 0;
      this.setState('play');
      this.ev('tap', { side: pn.side });
      return;
    }
    if (pn.choice === 'touch') {
      // the kicker goes to the mark and kicks for the line
      if (!pn.kicker) {
        pn.kicker = pn.free ? T.fh : T.kicker;
        this.put(pn.kicker, pn.x, pn.z, this.faceOf(pn.side));
        this.ball.hold(pn.kicker);
        pn.kt = 0;
      }
      pn.kt += dt;
      const side = h && !T.cpu ? (h.pk.mz * -T.dir > 0.3 ? -1 : h.pk.mz * -T.dir < -0.3 ? 1 : 0) : 0;
      if (pn.kt > 1.1) {
        const aim = AI.touchFinder(this, pn.kicker, side, true);
        this.pen = null;
        this.setState('play');
        this.ball.hold(pn.kicker);
        pn.kicker.start(ACT.kick, { kind: KICK.touch, go: 0.01, power: 1, aim, dur: 0.8, busy: true, pen: !pn.free, free: pn.free });
        pn.kicker.act.t = CONTACT.kick - 0.01;
        pn.kicker.act.go = CONTACT.kick;
      }
    }
  }

  // ---------------- advantage ----------------
  setAdv(side, kind, x, z, why, offender, card) {
    if (this.adv) return;
    const c = this.carrier();
    // nobody on that side has the ball: it is the whistle
    if (!c || c.team.side !== side) {
      if (card && offender) this.card(offender, card, why);
      if (kind === 'pen') this.penaltyFor(side, x, z, why, offender);
      else this.whistle({ k: 'scrum', side, ...this.clampMark(x, z, 'scrum') }, why);
      return;
    }
    this.adv = { side, kind, x, z, why, offender, card, t: this.time, a: this.A(side, c.pos.x) };
    if (card && offender) { this.card(offender, card, why); this.adv.card = null; }
    this.ev('adv', { side, why });
  }
  advantageUpdate() {
    const a = this.adv;
    if (!a) return;
    const c = this.carrier();
    const held = c && c.team.side === a.side;
    if (held && (this.A(a.side, c.pos.x) - a.a > 10 || this.time - a.t > (a.kind === 'pen' ? 8 : 3.5))) { this.adv = null; this.ev('advover', { side: a.side }); return; }
    if (c && c.team.side !== a.side) this.awardAdvantage();
  }
  // they lost the ball while playing advantage: back for what they were owed
  lostAdvantage(newSide) { if (this.adv && this.adv.side !== newSide) this.awardAdvantage(); }
  awardAdvantage() {
    const a = this.adv;
    if (!a) return;
    this.adv = null;
    if (a.kind === 'pen') this.whistle({ k: 'penalty', side: a.side, x: a.x, z: a.z, why: a.why }, a.why);
    else this.whistle({ k: 'scrum', side: a.side, ...this.clampMark(a.x, a.z, 'scrum') }, a.why);
  }
  nearestOpp(p) {
    let best = null, bd = 1e9;
    for (const q of p.team.opp.active()) { if (q.down > 0) continue; const d = dist(q.pos, p.pos); if (d < bd) { bd = d; best = q; } }
    return best;
  }

  // ---------------- substitutions and the sin bin ----------------
  subsAndBins() {
    if (this.state !== 'stopped' || this.stateT > 0.05) return;
    for (const T of this.teams) {
      // back from the bin
      for (const p of T.on) if (p.off && p.binUntil < 1e8 && this.clock >= p.binUntil) { p.off = false; p.binUntil = 0; p.pos.x = 0; p.pos.z = -HW + 1; this.ev('binback', { side: T.side, idx: p.idx }); }
      // the bench: front rows and tired legs from the 50th minute
      if (this.o.noSubs || this.practice) continue;
      const min = this.clock / 60;
      if (min < 48 || T.subsDone >= T.bench.length) continue;
      const wave = min < 56 ? 3 : min < 64 ? 6 : 8;
      while (T.subsDone < Math.min(wave, T.bench.length)) {
        const b = T.bench[T.subsDone];
        T.subsDone++;
        if (!b || b.used) continue;
        const pos = b.d.pos;
        const want = { HK: 2, LP: 1, TP: 3, LK: 4, BF: 6, OF: 7, N8: 8, SH: 9, FH: 10, IC: 12, OC: 13, WG: 11, FB: 15 }[pos] || 12;
        const out = T.on.find((p) => p.num === want && !p.off && !p.bound && this.humanFor(p) == null && !p.subbed);
        if (!out) continue;
        this.substitute(T, out, b);
      }
    }
  }
  substitute(T, out, b) {
    b.used = true;
    const old = out.d;
    out.d = b.d;
    out.subbed = true;
    out.derive();
    out.stamina = 1;
    out.st = { carries: 0, metres: 0, tackles: 0, missed: 0, passes: 0, tries: 0, kicks: 0, breaks: 0, offloads: 0, turnovers: 0, pens: 0, points: 0, mins: 0, rating: 6 };
    const d = b.d;
    const look = { first: d.first, last: d.last, height: d.height, weight: d.weight, skin: d.skin, hair: d.hair, hairStyle: d.hairStyle, beard: d.beard };
    this.ev('sub', { side: T.side, idx: out.idx, off: `${old.first} ${old.last}`, on: `${d.first} ${d.last}`, num: b.num, rec: look });
    return true;
  }

  // ---------------- what the view and the screens read ----------------
  snap() {
    const b = this.ball;
    const pl = new Array(this.players.length * 9);
    for (let i = 0; i < this.players.length; i++) {
      const p = this.players[i], a = p.act, o = i * 9;
      pl[o] = Math.round(p.pos.x * 100) / 100; pl[o + 1] = Math.round(p.pos.z * 100) / 100;
      pl[o + 2] = Math.round(p.facing * 1000) / 1000; pl[o + 3] = Math.round(p.y * 100) / 100;
      pl[o + 4] = Math.round(p.speed * 100) / 100;
      pl[o + 5] = a ? a.k : 0; pl[o + 6] = a ? Math.round(a.t * 1000) / 1000 : 0;
      pl[o + 7] = a ? actAux(a, p) : 0;
      pl[o + 8] = (b.holder === p ? 1 : 0) | (p.off ? 2 : 0) | (p.fwd ? 4 : 0) | (p.human >= 0 ? 8 : 0) | (p.down > 0 ? 16 : 0) | (p.sprint && p.speed > 5.5 ? 32 : 0) | (p.offside ? 64 : 0) | (p.bound ? 128 : 0);
    }
    const sc = this.scrum, lo = this.lineout, g = this.gk, pn = this.pen, rs = this.restart, r = this.ruck, m = this.maul;
    return {
      t: Math.round(this.time * 1000) / 1000, st: this.state, half: this.half, clk: Math.round(this.clock), hoot: this.hooter,
      sc: this.score.slice(), dirs: [this.teams[0].dir, this.teams[1].dir], poss: this.poss, ph: this.phase,
      b: [Math.round(b.pos.x * 1000) / 1000, Math.round(b.pos.y * 1000) / 1000, Math.round(b.pos.z * 1000) / 1000, Math.round(b.yaw * 1000) / 1000, Math.round(b.ang * 100) / 100, b.mode === 'spiral' ? 1 : b.mode === 'roll' ? 2 : 0, b.holder ? b.holder.idx : -1, b.state === 'set' ? 1 : b.state === 'air' ? 2 : b.state === 'loose' ? 3 : b.state === 'dead' ? 4 : 0],
      p: pl,
      ruck: r ? { x: r.x, z: r.z, s: r.side, n: [r.att.length, r.def.length], out: r.out } : null,
      maul: m ? { x: m.x, z: m.z, s: m.side, v: Math.round(m.v * 100) / 100 } : null,
      scrum: sc ? { x: sc.x, z: sc.z, s: sc.side, ph: sc.phase, t: Math.round(sc.t * 100) / 100, q: sc.q.slice(), sh: Math.round(sc.shift * 100) / 100 } : null,
      lo: lo ? { x: lo.x, zs: lo.zs, s: lo.side, ph: lo.phase, t: Math.round(lo.t * 100) / 100, tg: lo.target, gs: lo.guess } : null,
      gk: g ? { ty: g.type, s: g.side, x: g.x, z: g.z, ph: g.phase, t: Math.round(g.t * 100) / 100, hd: Math.round(g.heading * 1000) / 1000, pw: g.power, m1: g.m1 != null ? Math.round((g.t - g.m1) * 100) / 100 : -1, m2: g.m2 != null ? Math.round((g.t - g.m2) * 100) / 100 : -1, good: g.good ?? null, back: Math.round((HL - g.back) * 10) / 10 } : null,
      pen: pn ? { s: pn.side, x: pn.x, z: pn.z, free: pn.free, why: pn.why, ch: pn.choice, opts: this.penaltyOptions(pn) } : null,
      rs: rs ? { k: rs.kind, s: rs.side, ch: Math.round((rs.charge || 0) * 100) / 100, az: rs.aimZ ?? rs.z, kicked: rs.kicked } : null,
      adv: this.adv ? { s: this.adv.side, why: this.adv.why } : null,
      hu: Object.fromEntries(Object.entries(this.hum).map(([k, h]) => [k, h.player ? h.player.idx : -1])),
      ch: Object.fromEntries(Object.entries(this.hum).map(([k, h]) => [k, h.charge ? Math.round(h.charge * 100) / 100 : 0])),
      wh: this.lastWhistle,
    };
  }
}

// the swing of a power bar (up and back down over 1.2 s) and an accuracy needle (centre at 0, swinging -1..1)
export function meterPower(t) { const u = (t % 2.4) / 1.2; return u <= 1 ? u : 2 - u; }
export function meterAcc(t) { return Math.sin(t * 3.4); }

function actAux(a, p) {
  switch (a.k) {
    case ACT.pass: return (a.side || 0) > 0 ? 1 : a.side < 0 ? 2 : 0;
    case ACT.kick: return a.kind || 0;
    case ACT.scrum: return a.num || 0;
    case ACT.lineout: return 0;
    case ACT.ruck: return a.own ? 1 : 0;
    case ACT.maul: return (a.own ? 1 : 0) + (a.carrier ? 2 : 0);
    case ACT.tackle: return a.dom ? 1 : 0;
    case ACT.step: return a.side > 0 ? 1 : 2;
    case ACT.tackled: return a.push < 0 ? 1 : 0;
    case ACT.celebrate: return a.scorer ? 1 : 0;
    default: return 0;
  }
}
