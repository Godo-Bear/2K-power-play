import * as THREE from 'three';
import { C } from './arena.js';
import { Player } from './player.js';
import { getTactics, tacticsNorm } from './tactics.js';
import { DIFFICULTY } from './data.js';
import { input } from './input.js';
import { sfx } from './audio.js';
import { custom, applyCustomPlayer, updateCustomPlayer, makeCustomBall, castShadows, ballSideOf, moveBall, settleHold } from './assets.js';
import { Referees, buildBenches, seatPos } from './referee.js';
import { Director } from './highlights.js';
import { simCareerLine } from './season.js';

const G = 9.8;
const BALL_R = 0.12;
const METER_TIME = 0.62;   // seconds for meter to reach top
const METER_TARGET = 0.88; // ideal release point on the meter (0..1)
const v3 = () => new THREE.Vector3();
const tmp = v3(), tmp2 = v3(), tmp3 = v3();
const rand = (a, b) => a + Math.random() * (b - a);
const hdist = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
const HALF_D = 12.2;   // metres from the basket: half court (the hoop is 12.7 m from the half-court line)
const LOGO_D = 9.4;    // deep logo range, where shots start to fade toward a heave

// Soft additive glow sprite that rides with the ball
function makeBallHalo() {
  const cv = document.createElement('canvas');
  cv.width = cv.height = 64;
  const g = cv.getContext('2d');
  const grad = g.createRadialGradient(32, 32, 2, 32, 32, 32);
  grad.addColorStop(0, 'rgba(255,170,70,0.9)');
  grad.addColorStop(0.35, 'rgba(255,120,30,0.45)');
  grad.addColorStop(1, 'rgba(255,90,0,0)');
  g.fillStyle = grad; g.fillRect(0, 0, 64, 64);
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(cv), transparent: true, opacity: 0.4, blending: THREE.AdditiveBlending, depthWrite: false }));
  s.scale.set(0.5, 0.5, 1);
  s.renderOrder = 4;
  return s;
}

function ballTexture() {
  const cv = document.createElement('canvas');
  cv.width = 512; cv.height = 256;
  const g = cv.getContext('2d');
  g.fillStyle = '#d8661f'; g.fillRect(0, 0, 512, 256);
  for (let i = 0; i < 4000; i++) {
    g.fillStyle = `rgba(${Math.random() < 0.5 ? '0,0,0' : '255,200,150'},${Math.random() * 0.12})`;
    g.fillRect(Math.random() * 512, Math.random() * 256, 2, 2);
  }
  g.strokeStyle = '#1a0d05'; g.lineWidth = 5;
  g.beginPath(); g.moveTo(0, 128); g.lineTo(512, 128); g.stroke();
  g.beginPath(); g.moveTo(128, 0); g.lineTo(128, 256); g.moveTo(384, 0); g.lineTo(384, 256); g.stroke();
  for (const cx of [0, 256, 512]) {
    g.beginPath(); g.ellipse(cx, 128, 70, 128, 0, 0, Math.PI * 2); g.stroke();
  }
  const t = new THREE.CanvasTexture(cv);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

export class Game {
  constructor(scene, arena, homeData, awayData, opts, hud) {
    this.scene = scene;
    this.arena = arena;
    this.hud = hud;
    this.opts = opts;
    this.diff = DIFFICULTY[opts.difficulty] || DIFFICULTY.pro;
    this.quarterLen = opts.quarterMinutes * 60;
    this.time = 0;

    const mkTeam = (data, isHome) => ({
      data,
      isHome,
      score: 0,
      dir: isHome ? 1 : -1,
      isUser: (opts.userSide === 'home') === isHome,
      jerseyColor: isHome ? (data.homeStyle === 'color' ? data.primary : '#f5f5f5') : data.primary,
      trimColor: isHome ? (data.homeStyle === 'color' ? data.accent : data.primary) : data.accent,
      shortsColor: data.shorts || null,
      players: [],
      quarterScores: [],
      extra: { paint: 0, fb: 0, pot: 0 },       // points in the paint, on the fast break and off steals/turnovers (halftime stats)
      timeouts: 5,
      fouls: 0,
      chem: Number.isFinite(data.chemistry) ? data.chemistry : 0.5,   // team chemistry (0.5 = a normal team): cleaner passes, better looks off a pass
    });
    this.home = mkTeam(homeData, true);
    this.away = mkTeam(awayData, false);
    this.teams = [this.home, this.away];
    for (const t of this.teams) {
      t.players = t.data.roster.slice(0, 5).map((d, i) => new Player(d, t, i, scene));
      t.bench = t.data.roster.slice(5, 10).map((d, i) => new Player(d, t, i, scene));
      t.pendingSubs = [];
      // How the team plays: saved or roster-based tactics, and how sharp it is for its overall rating (88 = sharp, 80 = sloppy)
      t.tac = tacticsNorm(getTactics(t.data).vals);
      t.skill = Math.max(-1, Math.min(1.6, ((t.data.ovr || 83) - 83) / 4));
      t.players.forEach((p, i) => { p.rid = i; });
      t.bench.forEach((p, i) => { p.rid = i + 5; });
      // Controller: which input drives this team (null = CPU), the player it controls, and its shot meter
      t.human = t.isUser || !!opts.versus;
      t.input = t.isUser ? input : (opts.versus ? opts.remoteInput || null : null);
      // Online with more than two people: each team has up to two controllers (a list of inputs, local or remote)
      if (opts.controllers) {
        const cs = opts.controllers[t.isHome ? 'home' : 'away'] || [];
        t.input = cs[0] || null; t.input2 = cs[1] || null;
        t.human = !!(t.input || t.input2);
      }
      t.input2 = t.input2 || null; t.cp2 = null; t.lock2 = null;
      t.duo = !!(t.input && t.input2);       // two people on one team: each plays one position for the whole game
      t.cp = null;
      t.lock = null;
      t.meter = { visible: false, value: 0, target: METER_TARGET, win: this.diff.greenWindow, result: null };
      // substitutes sit on their bench (practice and the tutorial keep them out of sight)
      for (const p of t.bench) p.root.visible = false;
      for (const p of [...t.players, ...t.bench]) applyCustomPlayer(p);
    }
    this.autoSubs = opts.autoSubs !== false;
    this.extras = !opts.tutorial && !opts.practice && !Game.lite;   // referees and seated benches: High and Ultra only, they cost draw calls
    if (this.extras) {
      this.benchProps = buildBenches(scene);
      for (const t of this.teams) t.bench.forEach((p, i) => { p.seated = true; p.root.visible = true; this.placeSeat(p, t, i); });
      this.wantOfficials = true;
    }
    this.fc = false; this.bcT = 0;   // frontcourt reached / seconds spent in the backcourt (backcourt rules)
    this.ring = []; this.pendingClips = []; this.recAcc = 0; this.replay = null;
    this.recording = !(opts.attract || opts.tutorial || opts.practice || opts.versus || opts.guest);
    this.slowT = 0;
    this.focus = null;
    this.user = this.teams.find((t) => t.isUser);
    this.cpu = this.other(this.user);

    // Ball
    this.ball = {
      mesh: new THREE.Mesh(new THREE.SphereGeometry(BALL_R, 32, 24), new THREE.MeshStandardMaterial({ map: ballTexture(), roughness: 0.85, metalness: 0, envMapIntensity: 0.4 })),
      pos: v3(), vel: v3(),
      state: 'held', holder: null, lastTouch: null,
      shot: null, pass: null, dribblePhase: 0, lastCos: 1,
      ignore: null, ignoreT: 0, reboundable: false,
      lastPasser: null, lastPassTime: -99, spin: 0,
    };
    this.ball.mesh.castShadow = true;
    if (custom.ballTexture) this.ball.mesh.material.map = custom.ballTexture;
    const customBall = makeCustomBall(BALL_R);
    if (customBall) { this.ball.mesh.material.visible = false; this.ball.mesh.add(customBall); }
    scene.add(this.ball.mesh);
    // Make the ball easy to follow: a slightly bigger ball, a soft glow around it, and a ring on the floor under it
    this.ball.mesh.scale.setScalar(1.2);
    this.ball.halo = makeBallHalo();
    this.ball.mesh.add(this.ball.halo);
    this.ball.ring = new THREE.Mesh(new THREE.RingGeometry(0.2, 0.28, 36), new THREE.MeshBasicMaterial({ color: 0xff8a2a, transparent: true, opacity: 0.8, depthWrite: false }));
    this.ball.ring.rotation.x = -Math.PI / 2;
    this.ball.ring.renderOrder = 3;
    scene.add(this.ball.ring);
    // Who has the ball: a small orange arrow over the ball handler's head (drawn through other players)
    {
      const mat = new THREE.MeshBasicMaterial({ color: 0xff8a2a, transparent: true, opacity: 0.95, depthTest: false, depthWrite: false });
      const tip = new THREE.Mesh(new THREE.ConeGeometry(0.1, 0.2, 4), mat);
      tip.rotation.x = Math.PI;   // pointing down
      const edge = new THREE.Mesh(new THREE.ConeGeometry(0.135, 0.26, 4), new THREE.MeshBasicMaterial({ color: 0x1a0d02, transparent: true, opacity: 0.55, depthTest: false, depthWrite: false }));
      edge.rotation.x = Math.PI; edge.position.y = 0.01;
      edge.renderOrder = 28; tip.renderOrder = 29;
      this.ballMark = new THREE.Group();
      this.ballMark.add(edge, tip);
      this.ballMark.visible = false;
      scene.add(this.ballMark);
    }

    this.period = 1;
    this.gameClock = this.quarterLen;
    this.shotClock = 24;
    this.shotClockFrozen = false;
    this.state = 'live';
    this.stateT = 0;
    this.possession = this.home;
    this.firstPossession = Math.random() < 0.5 ? this.home : this.away;
    this.user.cp = this.user.players[0];
    this.buzzerPlayed = false;
    this.cameraShake = 0;
    this.netAnim = [0, 0];
    this.inbounder = null;
    this.pendingInbound = null;
    this.inboundGrace = 0;   // seconds after an inbound during which the man taking it in may stand on the line
    this.director = new Director(this); this.bestRun = null; this.possStart = null; this.takeaway = null;
    this.qBase = this.snapshotStats(); this.qRun = null; this.recap = false; this.recapT = 0;   // quarter recaps: stats at the start of the quarter, best run in it
    this.instantQueue = null;   // a big play waiting for its instant replay (shown in the next dead ball)
    this.transitionT = 0;    // fast-break window after a steal or defensive rebound: the new offense pushes the ball up the floor
    this.fastEmitted = false;
    this.events = [];
    this.listeners = [];
    if (this.wantOfficials) this.officials = new Referees(this, scene);
    this.run = { team: null, pts: 0 };
    this.contactCd = 0;
    this.ft = null;
    this.celebrateTeam = null;
    this.tutorialPossession = null;
    this.user.lock = opts.playerLock >= 0 ? this.user.players[opts.playerLock] : null;
    // Positions picked in an online lobby: who plays which spot (a two-person team is locked to them)
    if (opts.locks) {
      for (const t of this.teams) {
        const L = opts.locks[t.isHome ? 'home' : 'away'] || [];
        if (L[0] != null && t.input) t.lock = t.players[L[0]] || null;
        if (L[1] != null && t.input2) t.lock2 = t.players[L[1]] || null;
        if (t.duo && t.lock2 === t.lock) t.lock2 = t.players.find((q) => q !== t.lock) || null;
      }
    }

    this.startPeriod();
    if (!opts.tutorial && !opts.guest && !opts.street) this.setupTipoff();
  }

  // Start play after the intro (or straight away): a jump ball if one is set up
  begin() { this.state = this.tip ? 'tipoff' : 'live'; }

  // ---------- Opening jump ball ----------
  setupTipoff() {
    const b = this.ball;
    for (const t of this.teams) {
      const d = t.dir;
      // Centers face each other at mid-court, everyone else rings the circle
      const spots = [[-4.2, 0], [-1.2, -3.6], [1.4, 3.6], [-1.6, 3.4], [-0.62, 0]];
      t.players.forEach((p, i) => {
        p.pos.set(d * spots[i][0], 0, d * spots[i][1]);
        p.vel.set(0, 0, 0); p.desired.set(0, 0, 0); p.state = 'idle'; p.jumpT = -1; p.y = 0;
        p.facing = p.targetFacing = Math.atan2(-p.pos.x, -p.pos.z);
      });
      // You jump for the tip with your center, unless you're locked to one player
      if (t.human) this.setCtl(t, t.lock || t.players[4]);
      if (t.input2) this.setCtl2(t, t.lock2 || t.players[3]);
    }
    b.state = 'tip'; b.holder = null; b.shot = null; b.pass = null;
    b.pos.set(0, 1.25, 0); b.vel.set(0, 0, 0);
    this.tip = { t: 0, jumped: [null, null], done: false };
    this.shotClockFrozen = true;
    this.state = 'tipoff';
  }

  updateTipoff(dt) {
    const tip = this.tip, b = this.ball;
    const TOSS = 1.3, HIT = 1.02; // seconds: when the ball goes up, and when it can be tipped after that
    const before = tip.t;
    tip.t += dt;
    if (before === 0) {
      const mine = this.user.cp && this.user.cp === (this.user.players[4] || this.user.players[this.user.players.length - 1]);
      this.hud.toast('JUMP BALL', mine ? 'Press SHOOT to jump for it' : 'Your center jumps for it', 2);
    }
    const tt = tip.t - TOSS;
    if (tt < 0) { b.pos.set(0, 1.25, 0); return; }
    if (before - TOSS < 0) sfx.whistle();
    b.pos.set(0, 1.25 + 6.9 * tt - 0.5 * G * tt * tt, 0);
    b.spin = 5;
    this.teams.forEach((t, i) => {
      const c = t.players[4] || t.players[t.players.length - 1];
      if (tip.jumped[i] !== null || !c) return;
      const human = t.human && t.input && !this.autoplay && t.cp === c; // only if you're the one jumping
      if (human ? t.input.pressed.shoot || tt > HIT + 0.05 : tt >= c.tipAt) {
        tip.jumped[i] = tt;
        c.jump(0.62, 0.8);
      }
      if (c.tipAt === undefined) c.tipAt = HIT - 0.3 + (Math.random() - 0.5) * (0.34 - c.r.block / 400);
    });
    if (tt >= HIT && !tip.done) {
      tip.done = true;
      // Whoever is highest when the ball comes down wins the tap
      const score = this.teams.map((t) => {
        const c = t.players[4] || t.players[t.players.length - 1];
        return c ? c.reach + c.r.reb / 400 + c.perk.reb * 0.5 + Math.random() * 0.06 : -1;
      });
      const winner = this.teams[score[0] >= score[1] ? 0 : 1];
      const c = winner.players[4] || winner.players[winner.players.length - 1];
      const pg = winner.players[0];
      this.firstPossession = winner;
      this.possession = winner;
      b.state = 'pass'; b.lastTouch = winner;
      b.pass = { from: c, to: pg, t: 0, dur: 0.55, start: b.pos.clone(), arc: 0.25, checked: new Set(this.other(winner).players) };
      this.shotClock = 24; this.shotClockFrozen = false;
      this.tip = null;
      this.state = 'live';
      for (const t of this.teams) {
        if (t.human && t.lock && t.cp !== t.lock) this.setCtl(t, t.lock);
        if (t.input2 && t.lock2 && t.cp2 !== t.lock2) this.setCtl2(t, t.lock2);
      }
      sfx.pass(); sfx.cheer(0.5);
      this.hud.toast('TIP-OFF', `${winner.data.name} win the jump ball`, 1.8);
      this.emit('tipoff', { team: winner, player: c });
    }
  }

  other(team) { return team === this.home ? this.away : this.home; }
  // The local player's view of the controllers (kept for the HUD and single-player code)
  get userPlayer() { return this.user.cp; }
  set userPlayer(p) { this.user.cp = p; }
  get lock() { return this.user.lock; }
  set lock(p) { this.user.lock = p; }
  get meter() { return this.user.meter; }
  // True when `p` is the player a human is currently controlling
  ctl(p) { const t = p.team; return !this.autoplay && t.human && ((t.cp === p && !!t.input) || (t.cp2 === p && !!t.input2)); }
  // The controller driving this player (the second person on a co-op team drives cp2)
  inputOf(p) { return p.team.cp2 === p && p.team.input2 ? p.team.input2 : p.team.input; }
  playerById(id) { const t = this.teams[id >= 10 ? 1 : 0]; return [...t.players, ...t.bench].find((p) => p.rid === id % 10) || null; }
  idOf(p) { return p ? (p.team === this.home ? 0 : 10) + p.rid : -1; }
  on(fn) { this.listeners.push(fn); }
  // Tutorial/practice: the CPU defense doesn't contest or steal unless practice sets it to "live"
  passive() { return !!this.opts.tutorial && this.practiceDefense !== 'live'; }
  // Practice: how many players each team has on the floor (0-5)
  setTeamSize(team, n) {
    team.full = team.full || team.players.slice();
    n = Math.max(team === this.user ? 1 : 0, Math.min(5, n));
    team.full.forEach((p, i) => { p.root.visible = i < n; p.setControlled(false); p.index = i; });
    team.players = team.full.slice(0, n);
    if (team.human) this.setCtl(team, team.players.includes(team.cp) ? team.cp : team.players[0]);
    if (!this.ball.holder || !this.user.players.includes(this.ball.holder)) this.forcePossession(this.user.cp || this.user.players[0]);
  }
  emit(type, data = {}) {
    if (type === 'steal' || type === 'intercept') this.takeaway = { team: data.player.team, t: this.time };
    else if (type === 'turnover') this.takeaway = { team: this.other(data.team), t: this.time };
    this.noteHighlight(type, data);
    for (const fn of this.listeners) fn(type, data);
  }

  // Keeps the best plays of the game for the halftime show
  noteHighlight(type, d) { if (this.director) this.director.note(type, d); }

  // ---------- Replays: the halftime highlight reel plays the real action back ----------
  // A short ring buffer of poses is kept while the game runs; when a highlight happens, the seconds around it are saved.
  recordFrame() {
    const b = this.ball;
    const rows = this.allPlayers.map((p) => [
      p, p.pos.x, p.pos.z, p.y, p.facing, p.vel.x, p.vel.z, p.state, p.actionT, p.released ? 1 : 0, p.airborne ? 1 : 0,
      p.shotStyle, (p.moveT || 0) > 0 ? p.moveName : '', p.moveT || 0, p.spinT || 0, p.spinDir || 1, p.passT || 0, p.passStyle, p.passLocal ? [p.passLocal[0], p.passLocal[1]] : null,
      p.stealStyle, p.crossSide || 1, p.burstT || 0, b.holder === p ? 1 : 0, p.onFire ? 1 : 0,
    ]);
    this.ring.push({ t: this.time, rows, b: [b.pos.x, b.pos.y, b.pos.z, b.state, b.spin], na: this.netAnim.slice() });
    if (this.ring.length > 240) this.ring.shift();
  }

  trackClips(dt) {
    if (!this.recording) return;
    this.recAcc += dt;
    if (this.recAcc < 0.05) return;
    this.recAcc = 0;
    this.recordFrame();
    for (let i = this.pendingClips.length - 1; i >= 0; i--) {
      const c = this.pendingClips[i];
      if (this.time >= c.until) { c.entry.frames = this.ring.filter((f) => f.t >= c.t0 && f.t <= c.until); this.pendingClips.splice(i, 1); }
    }
  }

  flushClips() {
    for (const c of this.pendingClips) c.entry.frames = this.ring.filter((f) => f.t >= c.t0 && f.t <= this.time);
    this.pendingClips = [];
  }

  // Play a saved clip back on the court. The simulation is frozen while it runs and everything is put back afterwards.
  startReplay(frames, speed = 0.8, onDone = null, opts = {}) {
    if (!frames || frames.length < 4) { if (onDone) onDone(); return false; }
    // The clip moves everybody who is in it, including substitutes who have gone back to the bench since it was recorded.
    // All of them are remembered, shown as normal players while it plays, and put back where they were afterwards.
    const cast = new Set(this.allPlayers);
    for (const f of frames) for (const r of f.rows) cast.add(r[0]);
    if (!this.replaySaved) {
      const b = this.ball;
      this.replaySaved = {
        players: [],
        bench: [...this.home.bench, ...this.away.bench].map((p) => ({ p, visible: p.root.visible })),
        ball: { pos: b.pos.clone(), vel: b.vel.clone(), state: b.state, holder: b.holder, spin: b.spin },
      };
    }
    const saved = new Set(this.replaySaved.players.map((s) => s.p));
    for (const p of cast) {
      if (saved.has(p)) continue;
      this.replaySaved.players.push({ p, pos: p.pos.clone(), vel: p.vel.clone(), y: p.y, facing: p.facing, state: p.state, actionT: p.actionT, released: p.released, jumpT: p.jumpT, shotStyle: p.shotStyle, moveName: p.moveName, moveT: p.moveT, spinT: p.spinT, spinDir: p.spinDir, passT: p.passT, passStyle: p.passStyle, passLocal: p.passLocal, stealStyle: p.stealStyle, crossSide: p.crossSide, burstT: p.burstT, onFire: p.onFire, visible: p.root.visible });
    }
    this.replayActors = this.replaySaved.players.map((s) => s.p);
    this.replay = { frames, t: frames[0].t, end: frames[frames.length - 1].t, speed, base: speed, onDone, key: opts.key != null ? opts.key : null, focus: opts.focus || null };
    return true;
  }

  // The big play that just happened, shown again while the ball is dead (the game waits, like on TV)
  playInstant() {
    const e = this.instantQueue; this.instantQueue = null;
    if (!e || !e.clip || this.replay || this.opts.versus || this.opts.guest || this.opts.noReplays || this.time - e.tAbs > 6) return;
    const t0 = Math.max(e.clip.t0, this.time - 5.5);          // an instant replay is tight: the last few seconds of the play
    const frames = this.ring.filter((f) => f.t >= t0 && f.t <= this.time);
    if (frames.length < 10) return;
    const ok = this.startReplay(frames, 1.0, () => this.emit('instantReplayEnd', { entry: e }), { key: e.key, focus: e.focus });
    if (ok) this.lastInstantT = this.time;
    if (ok) { this.replay.instant = true; this.replay.end += 0.7; this.emit('instantReplay', { entry: e }); }
  }

  stepReplay(dt) {
    const R = this.replay;
    // slow motion around the payoff of the play
    const near = R.key != null && Math.abs(R.t - R.key) < 0.9;
    R.speed = R.base * (near ? 0.4 : 1);
    R.t += dt * R.speed;
    const fr = R.frames;
    if (R.t >= R.end) { const cb = R.onDone; this.stopReplay(); if (cb) cb(); return; }
    let i = 0;
    while (i < fr.length - 2 && fr[i + 1].t <= R.t) i++;
    const A = fr[i], B = fr[i + 1], gap = B.t - A.t, k = gap > 0.3 ? 0 : Math.min(1, Math.max(0, (R.t - A.t) / Math.max(1e-4, gap)));   // a dead-ball gap is a cut, not a slide
    const used = new Set();
    A.rows.forEach((a, n) => {
      const p = a[0], bb = B.rows[n] && B.rows[n][0] === p ? B.rows[n] : a;
      used.add(p);
      p.root.visible = true;
      p.pos.set(a[1] + (bb[1] - a[1]) * k, 0, a[2] + (bb[2] - a[2]) * k);
      p.y = a[3] + (bb[3] - a[3]) * k;
      let df = bb[4] - a[4]; df = Math.atan2(Math.sin(df), Math.cos(df));
      p.facing = a[4] + df * k;
      p.vel.set(a[5], 0, a[6]);
      p.state = a[7]; p.actionT = a[8]; p.released = !!a[9]; p.jumpT = a[10] ? 0.01 : -1;
      p.shotStyle = a[11]; p.moveName = a[12]; p.moveT = a[13]; p.spinT = a[14]; p.spinDir = a[15];
      p.passT = a[16]; p.passStyle = a[17]; p.passLocal = a[18]; p.stealStyle = a[19]; p.crossSide = a[20]; p.burstT = a[21]; p.onFire = !!a[23];
    });
    // anyone who was on the bench for this clip stays hidden
    for (const p of this.allPlayers) if (!used.has(p)) p.root.visible = false;
    const b = this.ball, ab = A.b, bbl = B.b;
    b.pos.set(ab[0] + (bbl[0] - ab[0]) * k, ab[1] + (bbl[1] - ab[1]) * k, ab[2] + (bbl[2] - ab[2]) * k);
    b.state = ab[3]; b.spin = ab[4];
    const holderRow = A.rows.find((r) => r[22]);
    b.holder = holderRow ? holderRow[0] : null;
    this.netAnim.forEach((_, j) => { this.netAnim[j] = A.na[j] || 0; });
    this.animateAll(dt * R.speed);
  }

  stopReplay() {
    if (!this.replay) return;
    this.replay = null;
    this.replayActors = null;
    const S = this.replaySaved;
    this.replaySaved = null;
    if (!S) return;
    for (const s of S.players) {
      const p = s.p;
      p.pos.copy(s.pos); p.vel.copy(s.vel); p.y = s.y; p.facing = s.facing; p.state = s.state; p.actionT = s.actionT; p.released = s.released; p.jumpT = s.jumpT;
      p.shotStyle = s.shotStyle; p.moveName = s.moveName; p.moveT = s.moveT; p.spinT = s.spinT; p.spinDir = s.spinDir; p.passT = s.passT; p.passStyle = s.passStyle;
      p.passLocal = s.passLocal; p.stealStyle = s.stealStyle; p.crossSide = s.crossSide; p.burstT = s.burstT; p.onFire = s.onFire; p.root.visible = s.visible;
    }
    for (const s of S.bench) s.p.root.visible = s.visible;
    const b = this.ball;
    b.pos.copy(S.ball.pos); b.vel.copy(S.ball.vel); b.state = S.ball.state; b.holder = S.ball.holder; b.spin = S.ball.spin;
    this.animateAll(0.016);
  }

  // Tutorial can force who gets the ball after dead balls
  nextOffense(team) {
    if (this.tutorialPossession) return this.tutorialPossession === 'user' ? this.user : this.cpu;
    return team;
  }
  trackRun(team, pts) {
    if (this.run.team === team) this.run.pts += pts; else this.run = { team, pts };
    if (!this.bestRun || this.run.pts > this.bestRun.pts) this.bestRun = { team: this.run.team, pts: this.run.pts, period: this.period };
    if (!this.qRun || this.run.pts > this.qRun.pts) this.qRun = { team: this.run.team, pts: this.run.pts };
  }
  ftRating(p) { return Math.max(50, Math.min(95, Math.round(p.r.mid * 0.55 + p.r.three * 0.45 + 4))); }
  hoopOf(team) { return tmp2.set(team.dir * C.HOOP_X, C.RIM_H, 0).clone(); }
  get allPlayers() { return [...this.home.players, ...this.away.players]; }

  // ---------- Setup ----------
  // NBA possession arrow: the team that won the opening tip starts Q1 and Q4, the other team starts Q2 and Q3
  periodStarter(period) {
    const w = this.firstPossession;
    if (period <= 4) return period === 1 || period === 4 ? w : this.other(w);
    return period % 2 === 1 ? w : this.other(w);
  }

  startPeriod() {
    const off = this.periodStarter(this.period);
    const def = this.other(off);
    this.possession = off;
    off.players.forEach((p, i) => {
      p.pos.set(-off.dir * (i === 0 ? 0.6 : 3.5), 0, [0, -4.5, 4.5, -2, 2][i]);
      p.vel.set(0, 0, 0); p.state = 'idle'; p.jumpT = -1; p.y = 0;
    });
    def.players.forEach((p, i) => {
      const m = off.players[i % Math.max(1, off.players.length)];
      if (!m) return;
      p.pos.set(m.pos.x + off.dir * 2.2, 0, m.pos.z * 0.8);
      p.vel.set(0, 0, 0); p.state = 'idle'; p.jumpT = -1; p.y = 0;
    });
    this.gameClock = this.period > 4 ? Math.max(60, this.quarterLen * 0.42) : this.quarterLen;
    this.buzzerPlayed = false;
    for (const t of this.teams) t.fouls = 0;
    if (this.period === 1 || this.opts.tutorial || this.opts.practice || this.opts.guest) {
      // the opening tip: lineups around the centre circle
      this.setHolder(off.players[0], { silent: true });
      this.shotClock = 24;
      this.shotClockFrozen = false;
      this.state = 'live';
    } else {
      // later quarters start like a real game: the team that owns the possession inbounds from the sideline at half court
      const dir = off.dir, z0 = -(C.HALF_W - 0.25);
      const spot = new THREE.Vector3(0, 0, z0);
      const mates = [[spot.x, z0], [-dir * 3.2, -2.5], [-dir * 5.2, 2.6], [-dir * 1.6, 1.5], [-dir * 3.8, 5]];
      off.players.forEach((p, i) => { const m = mates[i] || mates[4]; p.pos.set(m[0], 0, m[1]); p.vel.set(0, 0, 0); p.state = 'idle'; p.jumpT = -1; p.y = 0; });
      def.players.forEach((p, i) => { const m = off.players[i % Math.max(1, off.players.length)]; if (m) { p.pos.set(m.pos.x + dir * 1.6, 0, m.pos.z * 0.9 + 0.5); p.vel.set(0, 0, 0); p.state = 'idle'; p.jumpT = -1; p.y = 0; } });
      this.ball.pos.set(spot.x, 1.1, spot.z); this.ball.vel.set(0, 0, 0); this.ball.state = 'free'; this.ball.holder = null;
      this.beginDead(0.9, off, spot, 24);
      this.hud.toast(`${off.data.name} ball`, 'Inbound at half court', 1.4);
    }
    for (const t of this.teams) {
      if (t.human && !t.benchedMe) this.setCtl(t, t.lock || t.players[0]);
      if (t.input2) this.setCtl2(t, t.lock2 || t.players.find((q) => q !== t.cp) || null);
    }
    this.emit('periodStart', { period: this.period });
  }

  // Manual player switch (button). Works on offense and defense.
  switchPlayer(team = this.user) {
    // Career "just my player": you stay on your player for the whole game
    if ((team === this.user && this.opts.strictLock) || team.duo) {
      if (team.lock) this.hud.feedback('PLAYING AS YOUR PLAYER ONLY', '#ffd60a');
      return; // locked on your player, or he's on the bench (two-person teams always are)
    }
    const ps = team.players;
    let next;
    if (team.lock) {
      next = ps[(team.lock.index + 1) % ps.length];
      team.lock = next;
    } else if (this.possession !== team || !this.ball.holder) {
      const target = this.ball.holder ? this.ball.holder.pos : this.ball.pos;
      const sorted = ps.filter((q) => q !== team.cp).sort((a, c) => hdist(a.pos, target) - hdist(c.pos, target));
      next = sorted[0];
    } else {
      next = ps[((team.cp ? team.cp.index : 0) + 1) % ps.length];
    }
    if (next) { this.setCtl(team, next); this.emit('switch', { player: next }); }
  }

  // Give a human team control of a player. Only the local user's player gets the ring marker.
  setCtl(team, p) {
    if (team === this.user && team.cp) team.cp.setControlled(false);
    team.cp = p;
    if (team === this.user) p.setControlled(!this.opts.attract, p.data.isMe ? 0xffd60a : 0x35f0ff);
  }
  setUserPlayer(p) { this.setCtl(this.user, p); }
  // The second person on a co-op team
  setCtl2(team, p) { team.cp2 = p && p !== team.cp ? p : team.players.find((q) => q !== team.cp) || null; }

  // ---------- Ball ownership ----------
  setHolder(p, { silent = false, steal = false } = {}) {
    const b = this.ball;
    const prevTeam = this.possession;
    const wasReboundable = b.reboundable, wasPass = b.state === 'pass';
    b.state = 'held'; b.holder = p; b.shot = null; b.pass = null;
    // Got it back while still finishing an earlier shot or dunk (a tip-in off his own miss, still hanging on the rim):
    // that attempt is over, so he holds this ball instead of carrying on with the old move
    if (p.released && (p.state === 'dunk' || p.state === 'layup' || p.state === 'shoot')) { p.state = 'idle'; p.faceTarget = null; }
    if (p.state === 'steal') { p.state = 'idle'; p.stealTarget = null; p.faceTarget = null; }   // the poke worked and he has the ball: the lunge is over
    if (!silent && wasReboundable) p.chinT = 0.42;
    else if (!silent && wasPass) p.catchT = 0.16;
    b.lastTouch = p.team;
    b.reboundable = false;
    p.holdT = 0; p.decT = 0.3; p.fbPassed = false;
    if (!silent) sfx.catch();
    if (p.team !== prevTeam) {
      this.transitionT = !silent && this.state === 'live' ? 5 : 0; this.fastEmitted = false; this.possStart = this.time;
      this.fc = false; this.bcT = 0;
      this.possession = p.team;
      this.shotClock = 24;
      this.shotClockFrozen = false;
      if (wasReboundable) { p.stats.reb++; this.emit('rebound', { player: p, off: false }); }
    } else if (wasReboundable) {
      p.stats.reb++;
      this.emit('rebound', { player: p, off: true });
      if (this.shotClockFrozen) this.shotClock = Math.max(this.shotClock, 14);
      this.shotClockFrozen = false;
    }
    for (const t of this.teams) {
      if (!t.human || t.lock || t.benchedMe) continue; // player lock: never auto-switch
      if (p.team === t) this.setCtl(t, p);
      // Now on defense: control the defender closest to the ball
      else if (prevTeam === t) this.setCtl(t, this.closestTo(t.players, p.pos));
    }
    void steal;
  }

  closestTo(players, pos, exclude = null) {
    let best = null, bd = 1e9;
    for (const q of players) { if (q === exclude) continue; const d = hdist(q.pos, pos); if (d < bd) { bd = d; best = q; } }
    return best;
  }

  nearestDefender(p) {
    let best = null, bd = 1e9;
    for (const q of this.other(p.team).players) { const d = hdist(q.pos, p.pos); if (d < bd) { bd = d; best = q; } }
    return { p: best, d: bd };
  }

  isThree(team, x, z) {
    const hx = team.dir * C.HOOP_X;
    const cornerX = C.HOOP_X - C.THREE_R * Math.cos(Math.asin(C.CORNER_Z / C.THREE_R));
    if (team.dir * x >= cornerX) return Math.abs(z) >= C.CORNER_Z;
    return Math.hypot(x - hx, z) >= C.THREE_R;
  }

  // Base make probability before timing
  shotChance(p, pos = p.pos) {
    const hoop = this.hoopOf(p.team);
    const d = Math.hypot(pos.x - hoop.x, pos.z);
    const three = this.isThree(p.team, pos.x, pos.z);
    let base, rating;
    if (d < 1.6) { base = 0.68; rating = p.r.inside; }
    else if (d < 3.2) { base = 0.52; rating = p.r.inside; }
    else if (!three) { base = 0.45 - (d - 3.2) * 0.012; rating = p.r.mid; }
    else { base = 0.39 - Math.max(0, d - 7.6) * 0.06; rating = p.r.three; }
    base *= 0.55 + rating / 100 * 0.6;
    base *= 0.88 + 0.12 * p.energy;
    base *= 1 + (p.form || 0) * 0.08;                     // hot hands shoot better, cold hands worse
    if (p.onFire) base *= 1.12;
    // Contest
    let contest = 1.08;
    for (const q of this.other(p.team).players) {
      const dd = hdist(q.pos, pos);
      // Defender between shooter and hoop counts more
      const toHoop = tmp.set(hoop.x - pos.x, 0, hoop.z - pos.z).normalize();
      const toDef = tmp2.set(q.pos.x - pos.x, 0, q.pos.z - pos.z).normalize();
      const front = toHoop.dot(toDef) > 0.2 ? 1 : 0.6;
      let c = 1.08;
      if (dd < 0.9) c = 0.5; else if (dd < 1.5) c = 0.7; else if (dd < 2.4) c = 0.88;
      c = 1 - (1 - c) * front * (q.airborne ? 1.25 : 1);
      contest = Math.min(contest, c);
    }
    // Play style perks: shooters hit more of their spot, creators shrug off a hand in the face, defenders bother more
    const pk = p.perk;
    if (contest < 1) contest += (1 - contest) * Math.min(0.6, pk.resist);
    let defBonus = 0;
    for (const q of this.other(p.team).players) if (q.perk.contestD && hdist(q.pos, pos) < 2.4) defBonus = Math.max(defBonus, q.perk.contestD);
    contest = Math.max(0.05, contest - defBonus * (1 - Math.min(1, contest)) * 1.5);
    // Playmakers set teammates up: a shot right off their pass is a little easier
    const b = this.ball;
    if (b.lastPasser && b.lastPasser !== p && b.lastPasser.team === p.team && this.time - b.lastPassTime < 2.5) contest += b.lastPasser.perk.passSpeed * 0.2 + (p.team.chem - 0.5) * 0.1;
    const spot = d < 3.2 ? pk.inside : !three ? pk.mid : pk.three;
    return { p: Math.max(0.02, Math.min(0.95, base * contest + spot)), three, d, contest };
  }

  // The green release depends on who is shooting and from where: a great shooter gets a wider green zone and his greens
  // nearly always drop; a big man from deep gets a sliver of one, and even a green from him can rim out
  shotRating(p, pos = p.pos) {
    const hoop = this.hoopOf(p.team);
    const d = Math.hypot(pos.x - hoop.x, pos.z);
    const rating = d < 3.2 ? p.r.inside : !this.isThree(p.team, pos.x, pos.z) ? p.r.mid : p.r.three;
    return { rating, d };
  }
  greenWin(p) {
    const { rating, d } = this.shotRating(p);
    const skill = Math.max(0.4, Math.min(1.25, 0.55 + (rating - 50) / 50 * 0.65));
    const deep = Math.max(0.35, 1 - Math.max(0, d - 7.6) * 0.14);   // past the line the window closes fast
    return this.diff.greenWindow * skill * deep;
  }
  ftWin(p) { return this.diff.greenWindow * 1.2 * Math.max(0.6, Math.min(1.15, 0.6 + this.ftRating(p) / 100 * 0.55)); }
  greenMake(p, contest) {
    const { rating, d } = this.shotRating(p);
    let m = Math.max(0.7, Math.min(0.98, 0.62 + rating / 100 * 0.36));
    if (contest < 0.7) m *= 0.92;                                  // a hand right in his face
    m *= Math.max(0.55, 1 - Math.max(0, d - 8.5) * 0.1);           // very deep greens are not automatic
    return m;
  }

  // ---------- Actions ----------
  // Labels shown when the game picks a special move for you
  static lite = false;   // set by the graphics level: Low and Medium skip referees and benches
  static MOVE_LABEL = {
    fadeaway: 'FADEAWAY', stepback: 'STEP-BACK', floater: 'FLOATER', euro: 'EURO STEP', reverse: 'REVERSE LAYUP',
    twohand: 'TWO-HAND SLAM', windmill: 'WINDMILL!', tomahawk: 'TOMAHAWK!', alley: 'ALLEY-OOP!', spin: 'SPIN MOVE', hesi: 'HESITATION',
  };
  announceMove(p, style) {
    this.emit('style', { player: p, style });
    if (p.team === this.user && this.ctl(p) && Game.MOVE_LABEL[style]) this.hud.feedback(Game.MOVE_LABEL[style], '#35f0ff');
  }

  // What the person controlling p is asking for: the Flair and Sprint buttons, and where the stick points relative to the
  // basket (toward it, away from it, to one side, or nowhere). Each move has its own combination; computer players
  // (and anyone not controlled by a person) still get the move the situation calls for.
  intent(p) {
    if (!this.ctl(p) || this.autoplay || !this.inputOf(p)) return null;
    const inp = this.inputOf(p), hoop = this.hoopOf(p.team);
    const mx = inp.moveX || 0, mz = inp.moveY || 0, len = Math.hypot(mx, mz);
    const tx = hoop.x - p.pos.x, tz = -p.pos.z, tl = Math.hypot(tx, tz) || 1;
    let dir = 'none', side = 1;
    if (len > 0.3) {
      const along = (mx * tx + mz * tz) / (len * tl), across = (mx * tz - mz * tx) / (len * tl);
      dir = along > 0.55 ? 'toward' : along < -0.55 ? 'away' : 'side';
      side = across > 0 ? 1 : -1;
    }
    return { flair: !!(inp.held && inp.held.flair), sprint: !!inp.sprint, dir, side, sx: len > 0.3 ? mx / len : 0, sz: len > 0.3 ? mz / len : 0 };
  }

  startShot(p) {
    if (this.ball.holder !== p || p.state !== 'idle') return;
    const ui = this.intent(p);
    const hoop = this.hoopOf(p.team);
    const d = Math.hypot(p.pos.x - hoop.x, p.pos.z);
    p.faceTarget = hoop;
    p.actionT = 0;
    p.released = false;
    p.rimChecked = null; // fresh attempt: every defender gets a new chance to block it
    const sp = Math.hypot(p.vel.x, p.vel.z);
    const toHoop = tmp.set(hoop.x - p.pos.x, 0, -p.pos.z).normalize().clone();
    const { p: def, d: dd } = this.nearestDefender(p);
    // Is that defender between me and the rim?
    const inFront = !!def && toHoop.dot(tmp2.set(def.pos.x - p.pos.x, 0, def.pos.z - p.pos.z).normalize()) > 0.3;
    const driving = sp > 2.4 && toHoop.x * p.vel.x + toHoop.z * p.vel.z > 1.5;
    let style;
    if (ui && d < 2.6 && !p.forceDunkStyle) {
      // At the rim: Sprint makes it a dunk (if he can), Flair the fancy version, the stick sideways the one-hand / euro version
      const canDunk = p.r.dunk >= 68 && (p.sprinting || sp > 3 || d < 1.4) && p.stamina > 0.1;
      if (ui.sprint && canDunk) {
        p.state = 'dunk';
        style = ui.flair ? (ui.dir === 'side' ? 'windmill' : 'tomahawk') : (ui.dir === 'side' ? 'onehand' : 'twohand');
      } else {
        p.state = 'layup';
        style = ui.flair ? 'reverse' : ui.dir === 'side' ? 'euro' : 'layup';
        if (style === 'euro') p.euroDir = new THREE.Vector3(ui.sx, 0, ui.sz);
      }
      p.jump(p.state === 'dunk' ? 0.9 : 0.74, p.state === 'dunk' ? 1.12 : 0.78);
      if (p.state === 'dunk' && !this.opts.tutorial) { this.slowT = 0.75; this.focus = p; this.emit('dunkStart', { player: p }); }
    } else if (ui && d < 4.4 && ui.flair) {
      // In the lane with Flair: a floater
      p.state = 'layup';
      style = 'floater';
      p.jump(0.7, 0.6);
    } else if (ui && d >= 2.6) {
      // Jump shots: Flair fades away, Sprint pulls up, right after a step-back it is a step-back jumper
      p.state = 'shoot';
      if (ui.flair) {
        style = 'fadeaway';
        const away = def && dd < 2.5 ? tmp2.set(p.pos.x - def.pos.x, 0, p.pos.z - def.pos.z).normalize() : tmp2.copy(toHoop).multiplyScalar(-1);
        p.vel.set(away.x * 2.6, 0, away.z * 2.6);
      } else {
        style = (p.rhythmT || 0) > 0 ? 'stepback' : ui.sprint && sp > 2.5 ? 'pullup' : 'jumper';
        p.vel.multiplyScalar(0.3);
      }
      p.jump(0.86, 0.62);
      p.aiRelease = null;
    } else if (d < 2.6) {
      const canDunk = p.forceDunkStyle || (p.r.dunk >= 68 && (p.sprinting || sp > 3 || d < 1.4) && p.stamina > 0.1);
      p.state = canDunk && (p.forceDunkStyle || Math.random() < 0.4 + p.r.dunk / 200) ? 'dunk' : 'layup';
      if (p.state === 'dunk' && p.forceDunkStyle) { style = p.forceDunkStyle; p.forceDunkStyle = null; }
      else if (p.state === 'dunk') {
        // Wide open: show off. Crowded: power it home with two hands.
        if (!def || dd > 3) style = Math.random() < 0.5 ? 'windmill' : 'tomahawk';
        else if (dd < 1.5) style = 'twohand';
        else style = 'onehand';
      } else if (Math.abs(p.pos.z) > 1.0 && p.team.dir * p.pos.x > C.HOOP_X - 0.9) style = 'reverse';
      else if (inFront && dd < 1.7 && sp > 2.4) {
        style = 'euro';
        // Side-step away from the defender before going up
        const side = (def.pos.x - p.pos.x) * toHoop.z - (def.pos.z - p.pos.z) * toHoop.x > 0 ? 1 : -1;
        p.euroDir = new THREE.Vector3(toHoop.z * side, 0, -toHoop.x * side);
      } else style = 'layup';
      p.jump(p.state === 'dunk' ? 0.9 : 0.74, p.state === 'dunk' ? 1.12 : 0.78);
      if (p.state === 'dunk' && !this.opts.tutorial) { this.slowT = 0.75; this.focus = p; this.emit('dunkStart', { player: p }); }
    } else if (d < 4.4 && driving && inFront && dd < 2.4) {
      // A big man waiting at the rim: float it over him
      p.state = 'layup';
      style = 'floater';
      p.jump(0.7, 0.6);
    } else {
      p.state = 'shoot';
      if (inFront && dd < 1.4) {
        style = 'fadeaway';
        p.vel.set(-toHoop.x * 2.6, 0, -toHoop.z * 2.6); // drift away from the defender
      } else {
        style = (p.rhythmT || 0) > 0 ? 'stepback' : sp > 3.5 ? 'pullup' : 'jumper';
        p.vel.multiplyScalar(0.3);
      }
      p.jump(0.86, 0.62);
      p.aiRelease = this.ctl(p) ? null
        : METER_TARGET + (Math.random() - 0.5) * 0.3 * (1.15 - p.r[this.isThree(p.team, p.pos.x, p.pos.z) ? 'three' : 'mid'] / 100);
    }
    p.shotStyle = style;
    this.announceMove(p, style);
  }

  releaseShot(p) {
    if (p.released) return;
    p.released = true;
    const b = this.ball;
    const team = p.team;
    const hoop = this.hoopOf(team);
    const info = this.shotChance(p);
    let prob = info.p;
    let label = null, color = '#fff';
    let airball = false;
    const isUser = this.ctl(p);
    if (p.state === 'shoot') {
      const val = Math.min(1.25, p.actionT / METER_TIME);
      const err = val - METER_TARGET;
      const w = isUser ? this.greenWin(p) : 0.06;
      const ae = Math.abs(err);
      if (ae <= w) {
        label = 'EXCELLENT'; color = '#3dff7a';
        // A green release by a human almost always goes in, even with a hand in the face
        if (isUser) prob = this.greenMake(p, info.contest);
        else prob *= 1.24;
      } else if (ae <= w * 2.5) { label = err < 0 ? 'SLIGHTLY EARLY' : 'SLIGHTLY LATE'; color = '#ffd60a'; prob *= 0.78; }
      else if (ae <= w * 5) { label = err < 0 ? 'EARLY' : 'LATE'; color = '#ff8c1a'; prob *= 0.4; }
      else { label = err < 0 ? 'VERY EARLY' : 'VERY LATE'; color = '#ff3b3b'; prob *= 0.08; airball = Math.random() < 0.5; }
      if (isUser) {
        team.meter.result = { label, color, value: val };
        team.meter.hideT = 0.15;
      }
    } else {
      // Layup / dunk
      prob = Math.max(prob, p.state === 'dunk' ? 0.9 : 0.62) * (0.7 + p.r.inside / 330);
      if (this.opts.contest === 'dunk' && p.state === 'dunk') prob = 1;   // contest dunks always go down; the judges score the style
      if (p.state === 'dunk') prob = Math.min(0.97, prob * Math.min(1.05, info.contest + 0.25));
    }
    if (!team.human) prob *= this.diff.aiShot * (1 + team.skill * 0.08);
    // The move matters: fades and floaters trade a little accuracy for being hard to contest
    if (label !== 'EXCELLENT' || !isUser) {
      const lift = { fadeaway: info.contest < 0.9 ? 1.2 : 0.96, stepback: 1.07, pullup: 0.97, euro: 1.14, reverse: 1.1, floater: 0.92, twohand: 1.05 }[p.shotStyle];
      if (lift) prob *= lift;
    }
    // Shooting fouls. Whether there was illegal contact is decided now, but nothing is called until the shot
    // comes down: a clean block is never a foul. Fouls need real contact: running into the shooter, or chasing
    // from behind. Standing in front and jumping straight up is a fair contest.
    let fouled = null;
    if (!this.opts.noFouls) {
      const { p: q, d } = this.nearestDefender(p);
      const close = p.state === 'shoot' ? 0.9 : 1.1;
      if (q && d < close) {
        const hx = hoop.x - p.pos.x, hz = -p.pos.z, hl = Math.hypot(hx, hz) || 1;
        const dx = q.pos.x - p.pos.x, dz = q.pos.z - p.pos.z, dl = Math.hypot(dx, dz) || 1;
        const behind = (hx * dx + hz * dz) / (hl * dl) < -0.2;                  // chasing from behind or the side
        const closing = Math.max(0, -((q.vel.x * dx + q.vel.z * dz) / dl));     // how fast he is running into the shooter
        let fc = (q.team.human ? 0.02 : 0.08) + (close - d) * 0.1 + closing * 0.03 + (behind ? 0.1 : 0) - (q.r.def - 70) / 800;
        if (q.airborne && !behind && closing < 2.5) fc *= 0.35;                // a clean vertical contest
        if (q.team.human) fc *= 0.5;                                           // never punish a person's good defense
        if (Math.random() < Math.max(0.005, Math.min(0.3, fc))) fouled = q;
      }
    }
    if (fouled) prob *= (isUser && label === 'EXCELLENT') ? 0.97 : 0.55; // contact barely affects a perfect release
    prob = Math.min(1, prob);
    // Heaves: from half court or further a shot almost never goes in, even with a perfect release (about 1 in 20 green,
    // 1 in 80 otherwise, a little less from deeper still). Between the logo and half court the chance fades down to that.
    if (p.state === 'shoot' && info.d > LOGO_D) {
      const green = label === 'EXCELLENT';
      const heave = (green ? 0.05 : 0.012) * Math.max(0.5, 1 - Math.max(0, info.d - HALF_D) / 16);
      const t = Math.min(1, (info.d - LOGO_D) / (HALF_D - LOGO_D));
      const k = t * t * (3 - 2 * t);
      prob = Math.min(prob, prob * (1 - k) + heave * k);
    }
    if (label === 'EXCELLENT' && isUser && team === this.user) sfx.green();
    const made = Math.random() < prob;
    let pts = this.opts.street ? (info.three ? 2 : 1) : info.three ? 3 : 2;   // street rules: ones and twos
    const ev = this.opts.event;                                                // weekly events change what a basket is worth
    if (ev && ev.threePts && info.three) pts = ev.threePts;
    if (ev && ev.dunkPts && p.state === 'dunk') pts = ev.dunkPts;
    p.stats.fga++; if (info.three) p.stats.tpa++;
    this.emit('shot', { player: p, kind: p.state, label, user: isUser });
    this.launchShot(p, made, pts, p.state, airball);
    b.shot.three = !!info.three;
    b.shot.fouled = fouled;
    if (fouled) {
      const n = tmp.set(p.pos.x - fouled.pos.x, 0, p.pos.z - fouled.pos.z);
      const l = n.length() || 1;
      this.bump(p, n.x / l, n.z / l, 0.9);         // he takes the hit
      this.bump(fouled, -n.x / l, -n.z / l, 0.4);
      if (this.ctl(p) || this.ctl(fouled)) sfx.bump();
    }
  }

  launchShot(p, made, pts, kind, airball) {
    const b = this.ball;
    const team = p.team;
    const hoop = this.hoopOf(team);
    const start = b.pos.clone();
    const target = new THREE.Vector3(hoop.x, C.RIM_H + 0.05, 0);
    if (!made) {
      if (airball) {
        target.x -= team.dir * rand(0.5, 0.9); target.z += rand(-0.4, 0.4); target.y = C.RIM_H - 0.1;
      } else {
        const ang = Math.random() * Math.PI * 2;
        const r = rand(0.2, 0.3);
        target.x += Math.cos(ang) * r; target.z += Math.sin(ang) * r;
        target.y = C.RIM_H + 0.03;
      }
    }
    const dist = Math.hypot(target.x - start.x, target.z - start.z);
    const style = kind === 'ft' ? 'ft' : p.shotStyle;
    const T = kind === 'shoot' || kind === 'ft' ? 0.75 + dist * 0.06 : (kind === 'dunk' ? 0.18 : style === 'floater' ? 0.62 + dist * 0.08 : 0.5);
    b.state = 'shot';
    b.holder = null;
    b.lastTouch = team;
    const near = this.nearestDefender(p);
    // Box-outs: players near the rim get position as the shot goes up (defenders more often, big men more often); it decides rebound fights
    for (const q of this.allPlayers) {
      if (q === p || q.airborne || q.state !== 'idle') continue;
      if (hdist(q.pos, hoop) > 3.2) continue;
      const chance = (q.team === team ? 0.3 : 0.55) + (q.r.reb - 60) / 150;
      if (Math.random() < chance) q.boxT = 0.9 + Math.random() * 0.4;
    }
    b.shot = { shooter: p, team, made, pts, T, t: 0, target, start, airball, kind, style, checked: new Set(), fouled: null,
      dist, contest: near.p ? near.d : null, contester: near.p || null, fb: this.transitionT > 0, assistStyle: b.lastPassStyle };
    b.vel.set((target.x - start.x) / T, (target.y - start.y + 0.5 * G * T * T) / T, (target.z - start.z) / T);
    b.spin = -8;
    if (kind === 'dunk') { b.vel.set((target.x - start.x) / T, (target.y - start.y) / T - 2, (target.z - start.z) / T); }
  }

  // Is a defender standing in the passing lane between two players?
  passLaneBlocked(from, to) {
    const ax = to.pos.x - from.pos.x, az = to.pos.z - from.pos.z, dd = Math.hypot(ax, az) || 1;
    return this.other(from.team).players.some((q) => {
      const t = ((q.pos.x - from.pos.x) * ax + (q.pos.z - from.pos.z) * az) / (dd * dd);
      return t > 0.15 && t < 0.85 && Math.hypot(q.pos.x - (from.pos.x + ax * t), q.pos.z - (from.pos.z + az * t)) < 1.05;
    });
  }

  startPass(p, target, ask = null) {
    if (!target || this.ball.holder !== p) return;
    const b = this.ball;
    const hoop = this.hoopOf(p.team);
    const d = hdist(p.pos, target.pos);
    // The game picks the pass: a lob for an alley-oop, a bounce pass through traffic, or a chest pass
    let style = 'chest';
    const tHoop = Math.hypot(target.pos.x - hoop.x, target.pos.z);
    const lane = this.other(p.team).players.some((q) => {
      const ax = target.pos.x - p.pos.x, az = target.pos.z - p.pos.z;
      const t = ((q.pos.x - p.pos.x) * ax + (q.pos.z - p.pos.z) * az) / (d * d || 1);
      return t > 0.15 && t < 0.85 && Math.hypot(q.pos.x - (p.pos.x + ax * t), q.pos.z - (p.pos.z + az * t)) < 1.0;
    });
    const lobOK = tHoop < 3.0 && d > 3 && target.r.dunk >= 70 && !target.airborne && this.nearestDefender(target).d > 0.9 && !this.opts.tutorial;
    if (ask) style = ask.flair ? (lobOK ? 'lob' : 'bounce') : 'chest';   // a person picks: Pass is a chest pass, Flair + Pass a lob to a dunker near the rim or a bounce pass
    else if (lobOK && Math.random() < 0.4) style = 'lob';
    else if (lane && d > 2.5) style = 'bounce';
    b.state = 'pass';
    b.holder = null;
    b.lastTouch = p.team;
    const checked = new Set(style === 'lob' ? this.other(p.team).players : []);
    const lift = b.pos.clone();   // where the ball really is (in a dribble it can be down by his knees)
    {
      const ux = (target.pos.x - p.pos.x) / (d || 1), uz = (target.pos.z - p.pos.z) / (d || 1);
      const hY = style === 'lob' ? 0.98 : style === 'bounce' ? 0.55 : 0.66;
      b.pos.set(p.pos.x + ux * 0.42, p.y + p.data.height * hY, p.pos.z + uz * 0.42);
    }
    b.pass = { from: p, to: target, t: 0, dur: (style === 'lob' ? Math.max(0.55, d / 10) : Math.max(0.25, d / (style === 'bounce' ? 13 : 15))) / (1 + p.perk.passSpeed), start: b.pos.clone(), arc: style === 'lob' ? 1.5 : 0.2 + d * 0.03, checked, style, bounced: false, lift };
    p.state = 'idle';
    p.faceTarget = null;
    // Passing pose
    p.passT = 0.32; p.passStyle = style;
    const c = Math.cos(p.facing), sn = Math.sin(p.facing);
    const wx = (target.pos.x - p.pos.x) / (d || 1), wz = (target.pos.z - p.pos.z) / (d || 1);
    p.passLocal = [wx * c - wz * sn, wx * sn + wz * c]; // direction of the pass in the passer's own space
    sfx.pass();
    b.lastPasser = p; b.lastPassTime = this.time; b.lastPassStyle = style;
    if (style === 'lob') this.announceMove(p, 'alley');
    this.emit('pass', { player: p, user: this.ctl(p), style });
  }

  pickPassTarget(p, dirX, dirZ) {
    const mates = p.team.players.filter((q) => q !== p);
    const dl = this.simple && p.team === this.user ? 0 : Math.hypot(dirX, dirZ);
    if (dl < 0.2) {
      // no direction: most open teammate weighted by distance
      let best = null, bs = -1e9;
      for (const q of mates) {
        const open = this.nearestDefender(q).d;
        const s = open * 1.2 - hdist(p.pos, q.pos) * 0.15;
        if (s > bs) { bs = s; best = q; }
      }
      return best;
    }
    let best = null, bs = -1e9;
    for (const q of mates) {
      const dx = q.pos.x - p.pos.x, dz = q.pos.z - p.pos.z;
      const l = Math.hypot(dx, dz) || 1;
      const dot = (dx * dirX + dz * dirZ) / (l * dl);
      const s = dot * 3 - l * 0.05;
      if (s > bs) { bs = s; best = q; }
    }
    return best;
  }

  // Lay out for a loose ball: a lunge along the floor that reaches further than a standing pickup, then a beat to get up
  dive(p) {
    if (p.state !== 'idle' || p.airborne || p.stumbleT > 0 || (p.diveCd || 0) > 0) return;
    const b = this.ball;
    const dx = b.pos.x + b.vel.x * 0.25 - p.pos.x, dz = b.pos.z + b.vel.z * 0.25 - p.pos.z, d = Math.hypot(dx, dz) || 1;
    p.state = 'dive'; p.actionT = 0; p.diveCd = 1.6;
    p.diveDir = { x: dx / d, z: dz / d };
    p.facing = p.targetFacing = Math.atan2(dx, dz); p.faceTarget = null;
    sfx.squeak();
    this.emit('diveStart', { player: p });
  }

  attemptSteal(p) {
    if (p.stealCooldown > 0 || p.airborne) return;
    p.stealCooldown = 0.9;
    // Reaching again and again gets read: every swipe soon after the last one is less likely to work and more likely to be a foul
    p.stealSpam = this.time - (p.lastStealAt ?? -99) < 2.6 ? (p.stealSpam || 0) + 1 : 0;
    p.lastStealAt = this.time;
    p.state = 'steal'; p.actionT = 0;
    p.stealStyle = Math.random() < 0.5 ? 'poke' : 'swipe';
    const t = this.ball.holder;
    p.stealTarget = t && t.team !== p.team ? t : null;
    p.stealResolved = false;
    sfx.swipe();
    this.emit('stealAttempt', { player: p, user: this.ctl(p), target: p.stealTarget });
  }

  // The result of a steal lands when the hand reaches the ball, a moment after the button, so the move reads clearly
  resolveSteal(p) {
    p.stealResolved = true;
    const h = p.stealTarget;
    // He already passed or shot, or moved out of reach: a miss
    if (!h || this.ball.holder !== h) { p.stumbleT = 0.25; return; }
    const d = hdist(p.pos, h.pos);
    if (d > 2.1 || h.state !== 'idle') { p.stumbleT = 0.25; return; }
    // Close and well-rated hands win the ball: the closer the lunge ends, the better the odds
    let chance = 0.34 + (p.r.steal - h.r.handle) / 160 + Math.max(0, 1.5 - d) * 0.18 + (Math.hypot(h.vel.x, h.vel.z) > 3 ? 0.05 : 0) + p.perk.steal - h.perk.handle * 0.5;
    chance = Math.max(0.1, Math.min(0.85, chance));
    if ((h.stealImmuneT || 0) > 0) chance = 0; // can't strip a player mid-spin
    if (!p.team.human) chance *= this.diff.aiSteal * 0.7 * (1 + p.team.skill * 0.12);
    else chance += 0.1; // a person has to commit to the lunge and the result lands a beat later, so give it a real boost
    const spam = Math.min(4, p.stealSpam || 0);
    chance *= Math.pow(0.6, spam);
    if (Math.random() < chance) {
      const b = this.ball;
      b.state = 'loose'; b.holder = null;
      b.vel.set((p.pos.x - h.pos.x) * 2 + rand(-1.5, 1.5), 1.5, (p.pos.z - h.pos.z) * 2 + rand(-1.5, 1.5));
      b.ignore = h; b.ignoreT = 0.6;
      b.lastTouch = p.team;
      b.reboundable = false;
      p.stats.stl++; h.stats.to++;
      h.stumbleT = 0.35; // the ball handler is rocked
      this.hud.feedback('STOLEN!', p.team.isUser ? '#3dff7a' : '#ff3b3b');
      this.emit('steal', { player: p, victim: h });
      sfx.cheer(0.5);
      this.arena.excitement = Math.min(1, this.arena.excitement + 0.4);
    } else {
      p.stumbleT = 0.3;
      if (!this.opts.noFouls && d < 1.3 && Math.random() < (p.team.human ? 0.07 : 0.14) + spam * 0.1) this.nonShootingFoul(p, h, 'REACH-IN FOUL');
    }
  }

  // ---------- Fouls ----------
  recordFoul(def, victim, label) {
    def.stats.pf++;
    def.team.fouls++;
    sfx.whistle();
    const bonus = def.team.fouls >= 5 ? ' · BONUS' : '';
    this.hud.toast(label, `#${def.data.number} ${def.data.last} (${def.stats.pf} PF) · Team fouls ${def.team.fouls}${bonus}`, 1.8);
    this.emit('foul', { def, victim, label });
    if (def.stats.pf >= 6 && !def.fouledOut) {
      def.fouledOut = true;
      this.hud.feedback(`${def.data.last.toUpperCase()} FOULED OUT`, '#ff3b3b');
      this.emit('foulOut', { player: def });
    }
  }

  // ---------- Substitutions ----------
  canSubNow() { return ['dead', 'timeout', 'break', 'intro'].includes(this.state); }

  // Ask for a swap between a court slot and a bench slot; happens at the next whistle if play is live
  requestSub(team, courtIdx, benchIdx) {
    const out = team.players[courtIdx], inn = team.bench[benchIdx];
    if (!out || !inn || inn.fouledOut) return false;
    if (this.canSubNow()) { this.substitute(team, courtIdx, benchIdx); return true; }
    team.pendingSubs = team.pendingSubs.filter((q) => q.courtIdx !== courtIdx && q.benchIdx !== benchIdx);
    team.pendingSubs.push({ courtIdx, benchIdx });
    return true;
  }

  substitute(team, courtIdx, benchIdx) {
    const out = team.players[courtIdx], inn = team.bench[benchIdx];
    if (!out || !inn || inn.fouledOut) return;
    if (this.ft && this.ft.shooter === out) return;
    inn.pos.copy(out.pos); inn.vel.set(0, 0, 0); inn.desired.set(0, 0, 0);
    inn.facing = inn.targetFacing = out.facing;
    inn.index = courtIdx; out.index = benchIdx;
    inn.state = 'idle'; inn.jumpT = -1; inn.y = 0; inn.faceTarget = null; inn.stamina = 1;
    out.seated = true; out.root.visible = this.extras; inn.seated = false; inn.root.visible = true; castShadows(inn, true);
    this.placeSeat(out, team, benchIdx);
    out.streak = 0; out.onFire = false;
    team.players[courtIdx] = inn; team.bench[benchIdx] = out;
    const b = this.ball;
    if (b.holder === out) b.holder = inn;
    if (this.inbounder === out) this.inbounder = inn;
    const solo = this.opts.strictLock && team === this.user;
    if (solo && out.data.isMe) {
      // Career "just my player": he's on the bench, so you aren't playing. Nobody else gets your controls.
      team.lock = null; team.benchedMe = true; team.meSlot = courtIdx;
      if (team.cp === out) team.cp = null;
    } else {
      if (team.lock === out) team.lock = inn;
      if (team.cp === out) this.setCtl(team, inn);
      if (team.lock2 === out) team.lock2 = inn;
      if (team.cp2 === out) this.setCtl2(team, inn);
    }
    if (solo && inn.data.isMe) { team.benchedMe = false; team.lock = inn; this.setCtl(team, inn); } // back in the game
    out.setControlled(false);
    this.emit('sub', { team, inn, out });
  }

  // Apply queued subs, forced foul-out subs, and automatic fatigue subs
  applySubs() {
    if (this.opts.tutorial || this.opts.street) return;   // street ball: the same players all game
    for (const team of this.teams) {
      for (const q of team.pendingSubs) this.substitute(team, q.courtIdx, q.benchIdx);
      team.pendingSubs = [];
      const auto = team.isUser ? (this.autoSubs || this.autoplay || !!this.opts.guest) : true;
      for (let i = 0; i < 5; i++) {
        const cur = team.players[i];
        // Best available bench player (prefer the same position slot)
        const options = team.bench.map((p, j) => ({ p, j })).filter((o) => !o.p.fouledOut && !o.p.data.injured);
        if (!options.length) continue;
        const same = options.find((o) => o.j === i) || options.sort((a, c) => c.p.energy - a.p.energy)[0];
        if (cur.fouledOut) { this.substitute(team, i, same.j); continue; }
        if (!auto) continue;
        if (cur.data.isMe && cur.energy > 0.3) continue; // career: your own player stays in unless exhausted
        const alt = team.bench[i];
        if (!alt || alt.fouledOut || alt.data.injured) continue;
        const tired = cur.energy < 0.6 && alt.energy > cur.energy + 0.25;
        const starterBack = !cur.starter && alt.starter && alt.energy > 0.9 && !(alt.stats.pf >= 5 && this.period < 4);
        if (tired || starterBack) this.substitute(team, i, i);
      }
    }
  }

  nonShootingFoul(def, victim, label) {
    this.recordFoul(def, victim, label);
    if (def.team.fouls >= 5) { this.startFreeThrows(victim, 2); return; }
    const spot = new THREE.Vector3(Math.max(-C.HALF_L + 1, Math.min(C.HALF_L - 1, victim.pos.x)), 0, Math.sign(victim.pos.z || 1) * (C.HALF_W - 0.25));
    this.beginDead(1.4, victim.team, spot, Math.max(this.shotClock, 14));
  }

  offensiveFoul(holder) {
    holder.stats.pf++;
    this.emit('foul', { def: null, victim: null, label: 'OFFENSIVE FOUL' });
    this.turnover(holder.team, 'OFFENSIVE FOUL');
  }

  // ---------- Free throws ----------
  startFreeThrows(shooter, n) {
    const b = this.ball;
    if (b.state === 'shot') { b.state = 'free'; b.vel.set(rand(-1, 1), 1, rand(-1, 1)); }
    this.state = 'ft';
    this.ft = { shooter, team: shooter.team, remaining: n, total: n, t: 1.4, phase: 'setup' };
    this.applySubs();
    for (const t of this.teams) t.meter.visible = false;
    for (const p of this.allPlayers) { p.state = 'idle'; p.faceTarget = null; p.burstT = 0; }
  }

  positionFT() {
    const f = this.ft, t = f.team, dir = t.dir, hx = dir * C.HOOP_X;
    const sh = f.shooter;
    const hoop = new THREE.Vector3(hx, 0, 0);
    const zs = C.KEY_W / 2 + 0.45;
    const def = this.other(t);
    const defSpots = [[1.75, zs], [1.75, -zs], [3.55, zs], [3.55, -zs], [8.6, 2.5]];
    const offSpots = [[2.65, zs], [2.65, -zs], [8.2, -4], [8.4, 4.5]];
    sh.pos.set(hx - dir * 4.19, 0, 0);
    def.players.forEach((p, i) => p.pos.set(hx - dir * defSpots[i][0], 0, defSpots[i][1]));
    t.players.filter((p) => p !== sh).forEach((p, i) => p.pos.set(hx - dir * offSpots[i][0], 0, offSpots[i][1]));
    for (const p of this.allPlayers) {
      p.vel.set(0, 0, 0); p.desired.set(0, 0, 0); p.jumpT = -1; p.y = 0; p.state = 'idle';
      p.faceTarget = hoop;
      p.facing = p.targetFacing = Math.atan2(hoop.x - p.pos.x, hoop.z - p.pos.z);
    }
    this.setHolder(sh, { silent: true });
  }

  updateFT(dt) {
    const f = this.ft;
    if (!f) return;
    const sh = f.shooter;
    const userShoots = sh.team.human && !!sh.team.input && !this.autoplay;
    if (f.phase === 'setup' || f.phase === 'between') {
      f.t -= dt;
      if (f.t <= 0) {
        if (f.phase === 'setup') this.positionFT(); else this.setHolder(sh, { silent: true });
        f.phase = 'ready'; f.t = userShoots ? 0.3 : 1.0;
        this.hud.toast(`FREE THROW ${f.total - f.remaining + 1} OF ${f.total}`, `${sh.data.first} ${sh.data.last} · ${this.ftRating(sh)} FT${userShoots ? ' · Hold & release SHOOT' : ''}`, 1.4);
      }
      return;
    }
    if (f.phase === 'ready') {
      f.t -= dt;
      if (f.t <= 0 && (!userShoots || !this.inputOf(sh) || this.inputOf(sh).pressed.shoot)) {
        sh.state = 'ft'; sh.actionT = 0; sh.released = false;
        sh.aiRelease = METER_TARGET + (Math.random() - 0.5) * 0.25 * (1.2 - this.ftRating(sh) / 100);
        f.phase = 'shooting';
      }
    }
  }

  releaseFT(p) {
    if (p.released) return;
    p.released = true;
    const userShoots = p.team.human && !!p.team.input && !this.autoplay;
    const val = Math.min(1.25, p.actionT / METER_TIME);
    const err = val - METER_TARGET, ae = Math.abs(err);
    const ftr = this.ftRating(p);
    const w = this.ftWin(p);
    let prob = ftr / 100;
    let label, color;
    if (ae <= w) { label = 'EXCELLENT'; color = '#3dff7a'; prob = Math.min(1, 0.8 + ftr / 100 * 0.22); }   // a poor shooter's green can still rim out
    else if (ae <= w * 2.5) { label = err < 0 ? 'SLIGHTLY EARLY' : 'SLIGHTLY LATE'; color = '#ffd60a'; prob *= 0.85; }
    else if (ae <= w * 5) { label = err < 0 ? 'EARLY' : 'LATE'; color = '#ff8c1a'; prob *= 0.55; }
    else { label = err < 0 ? 'VERY EARLY' : 'VERY LATE'; color = '#ff3b3b'; prob *= 0.15; }
    if (userShoots) {
      p.team.meter.result = { label, color, value: val };
      p.team.meter.hideT = 0.15;
      if (label === 'EXCELLENT' && p.team === this.user) sfx.green();
    } else {
      prob = Math.min(0.95, (this.ftRating(p) / 100) * (0.84 + 0.08 * this.diff.aiShot));
    }
    p.stats.fta++;
    this.launchShot(p, Math.random() < prob, 1, 'ft', false);
    this.ft.phase = 'flight';
  }

  resolveFT(s) {
    const f = this.ft, p = s.shooter, b = this.ball;
    f.remaining--;
    b.pos.copy(s.target);
    const hoop = this.hoopOf(p.team);
    if (s.made) {
      p.team.score += 1; p.stats.pts += 1; p.stats.ftm++;
      this.trackRun(p.team, 1);
      sfx.swish(); if (p.team.isHome) sfx.cheer(0.35);
      this.netAnim[p.team.dir > 0 ? 1 : 0] = 1;
      b.state = 'free'; b.vel.set(0, -2, 0);
    } else {
      sfx.rim();
      const out = tmp.set(s.target.x - hoop.x, 0, s.target.z - hoop.z).normalize();
      b.vel.set(out.x * rand(1.5, 3) - p.team.dir * 1.2, rand(2, 3.5), out.z * rand(1.5, 3));
      b.state = 'free';
    }
    this.emit('ft', { made: s.made, player: p });
    if (f.remaining > 0) { f.phase = 'between'; f.t = 1.1; return; }
    this.ft = null;
    this.emit('ftDone', { player: p });
    if (s.made) {
      const spot = new THREE.Vector3(p.team.dir * (C.HALF_L - 0.2), 0, 1.2);
      this.beginDead(1.3, this.nextOffense(this.other(p.team)), spot);
    } else {
      // Live rebound off the last miss
      b.state = 'loose';
      b.reboundable = true;
      b.lastTouch = p.team;
      this.shotClockFrozen = true;
      this.state = 'live';
      for (const q of this.allPlayers) { q.faceTarget = null; q.state = 'idle'; }
    }
  }

  // ---------- Sim the rest of the game ----------
  // Used when a career player is on the bench: both teams' remaining points are generated from their
  // ratings (like a season sim), shared out among real players so the box score still adds up.
  simRemainder() {
    if (this.state === 'over' || this.opts.tutorial || this.opts.versus) return false;
    const total = this.quarterLen * 4;
    const played = this.period > 4 ? total : (this.period - 1) * this.quarterLen + (this.quarterLen - this.gameClock);
    const left = Math.max(0.03, (total - played) / total);
    const base = (this.quarterLen / 60) * 4 * 5.4 * left;
    const gauss = () => (Math.random() + Math.random() + Math.random() + Math.random() - 2) / 2;
    const add = {};
    for (const t of this.teams) add[t === this.home ? 'h' : 'a'] = Math.max(0, Math.round(base * (1 + (t.data.ovr - 85) / 75) + base * 0.17 * gauss()));
    while (this.home.score + add.h === this.away.score + add.a) { if (Math.random() < 0.5) add.h += 1 + Math.floor(Math.random() * 4); else add.a += 1 + Math.floor(Math.random() * 4); }
    for (const t of this.teams) {
      let pts = add[t === this.home ? 'h' : 'a'];
      t.score += pts;
      // A career player gets a real stat line for the part of the game that was simmed, like he had played it
      const me = t === this.user ? [...t.players, ...t.bench].find((p) => p.data.isMe) : null;
      if (me) {
        const line = simCareerLine({ ratings: me.r }, this.quarterLen / 60, left, pts);
        pts -= line.pts;
        for (const k of Object.keys(line)) me.stats[k] = (me.stats[k] || 0) + line[k];
      }
      const pool = [...t.players, ...t.bench].filter((p) => !p.fouledOut && !p.data.isMe);
      const weight = (p) => Math.max(1, p.data.ovr - 50) * (p.starter ? 1.6 : 0.7);
      const sum = pool.reduce((a, p) => a + weight(p), 0);
      while (pts > 0 && pool.length) {
        let r = Math.random() * sum, pick = pool[0];
        for (const p of pool) { r -= weight(p); if (r <= 0) { pick = p; break; } }
        const value = pts >= 3 && Math.random() < 0.3 ? 3 : pts >= 2 && Math.random() < 0.8 ? 2 : 1;
        pick.stats.pts += value;
        if (value === 1) { pick.stats.ftm++; pick.stats.fta++; }
        else { pick.stats.fgm++; pick.stats.fga += Math.random() < 0.45 ? 2 : 1; if (value === 3) { pick.stats.tpm++; pick.stats.tpa++; } }
        pts -= value;
      }
    }
    this.simmed = true;
    this.simmedLeft = left;   // how much of the game was simmed: the XP and coins are only for the part that was played
    for (const t of this.teams) t.meter.visible = false;
    this.state = 'over';
    this.ball.state = 'free'; this.ball.holder = null;
    const winner = this.home.score > this.away.score ? this.home : this.away;
    this.emit('gameOver', { winner });
    this.hud.gameOver(this);
    return true;
  }

  // ---------- Timeouts ----------
  canCallTimeout(team) {
    if (team.timeouts <= 0 || this.opts.noTimeouts) return false;
    const b = this.ball;
    if (this.state === 'live') return b.state === 'held' && b.holder && b.holder.team === team && b.holder.state === 'idle';
    if (this.state === 'dead') return !!(this.pendingInbound && this.pendingInbound.team === team);
    return false;
  }

  callTimeout(team) {
    if (!this.canCallTimeout(team)) {
      if (team.isUser) this.hud.feedback(team.timeouts <= 0 ? 'NO TIMEOUTS LEFT' : 'NEED THE BALL TO CALL TIMEOUT', '#ff8c1a');
      return false;
    }
    team.timeouts--;
    sfx.whistle();
    this.timeoutTeam = team;
    this.savedShotClock = this.state === 'dead' ? 24 : this.shotClock;
    this.state = 'timeout';
    this.stateT = this.opts.versus ? 10 : team.isUser ? 600 : 6;
    this.run = { team: null, pts: 0 };
    for (const t of this.teams) t.meter.visible = false;
    for (const p of this.allPlayers) { p.stamina = 1; p.energy = Math.min(1, p.energy + 0.12); p.state = 'idle'; p.vel.set(0, 0, 0); p.desired.set(0, 0, 0); p.faceTarget = null; }
    this.applySubs();
    this.hud.timeout(this, team);
    this.emit('timeout', { team });
    return true;
  }

  // CPU coaching: the benches adjust to the scoreboard, and a team out of a timeout runs a set play
  coachTick(dt) {
    this.coachT = (this.coachT || 0) - dt;
    if (this.coachT > 0) return;
    this.coachT = 6;
    for (const t of this.teams) {
      if (t.human) continue;
      if (!t.tacBase) t.tacBase = { ...t.tac };
      const base = t.tacBase, me = t.score - this.other(t).score;
      const want = { ...base };
      if (this.period >= 3 && me <= -8) { want.pace += 0.22; want.threes += 0.2; want.pressure += 0.22; want.glass -= 0.1; }   // trailing: speed it up, take threes, press
      else if (this.period >= 4 && me >= 10) { want.pace -= 0.25; want.passing += 0.2; want.threes -= 0.1; want.pressure -= 0.1; } // protecting a lead: slow it down
      if ((t.playUntil || 0) > this.time) { want.passing = Math.max(want.passing, 0.88); want.attack += 0.2; }
      for (const k of Object.keys(want)) t.tac[k] = Math.max(0, Math.min(1, want[k]));
    }
  }

  // Pick and roll for the CPU: a big sets a screen on the ball handler's defender, then rolls to the rim
  pnrTick(dt) {
    for (const off of this.teams) {
      const R = off.pnr;
      if (!R) continue;
      R.t += dt;
      const h = R.handler, s = R.screener, d = this.nearestDefender(h).p;
      if (this.possession !== off || this.ball.holder !== h || R.t > 4 || !d) { off.pnr = null; continue; }
      if (R.t > 0.9 && !R.went) { R.went = true; if (!off.human) h.driveT = 1.5; }   // a person drives (or not) on their own
      if (R.t > 1.1 && !R.rolled) { R.rolled = true; s.cutT = 1.6; s.cutZ = (Math.random() - 0.5) * 1.6; }
      if (!R.hit && hdist(s.pos, d.pos) < 1.15) {
        R.hit = true; d.screenedT = 0.9; this.emit('screen', { player: s, victim: d });
        // A smart defense switches the screen instead of chasing round it: the big's defender picks up the ball handler
        const def = this.other(off), sd = def.players[s.index];
        if (!def.human && sd && sd !== d && Math.random() < 0.35 + this.diff.aiDef * 0.3) def.switch = { a: d, b: sd, until: this.time + 4 };
      }
    }
  }
  // Pin-down: a big sets a screen for a shooter, who comes off it to the wing for a catch-and-shoot
  pinTick(dt) {
    for (const off of this.teams) {
      const R = off.pin;
      if (!R) continue;
      R.t += dt;
      if (this.possession !== off || R.t > 4.2 || !this.ball.holder || this.ball.holder.team !== off) { off.pin = null; continue; }
      const sd = this.other(off).players[R.shooter.index];
      if (sd && !R.hit && hdist(R.screener.pos, sd.pos) < 1.2 && R.t > 0.5) { R.hit = true; sd.screenedT = 1.1; this.emit('screen', { player: R.screener, victim: sd }); }
      // the shooter is open coming off it: hit him
      const h = this.ball.holder;
      if (R.t > 1.5 && !R.passed && h !== R.shooter && h.state === 'idle' && hdist(R.shooter.pos, R.spot) < 1.6 && this.nearestDefender(R.shooter).d > 1.5 && !this.passLaneBlocked(h, R.shooter)) {
        R.passed = true; R.shooter.catchShoot = this.time + 2.2; this.startPass(h, R.shooter);
      }
    }
  }
  startPin(off, handler) {
    if (off.pin || off.human) return false;
    const shooter = off.players.filter((q) => q !== handler && q.index >= 1 && q.index <= 2 && q.state === 'idle').sort((a, b) => b.r.three - a.r.three)[0];
    const screener = off.players.find((q) => q !== handler && q.index >= 3 && q.state === 'idle' && !(off.pnr && off.pnr.screener === q));
    if (!shooter || !screener || shooter.r.three < 68) return false;
    const dir = off.dir, side = shooter.pos.z >= 0 ? 1 : -1;
    off.pin = { shooter, screener, t: 0, hit: false, passed: false, side, spot: new THREE.Vector3(dir * (C.HOOP_X - 6.9), 0, side * 4.6) };
    return true;
  }
  // Double-teams: a hot scorer or a post-up near the rim draws a second defender from the weak side for a moment
  trapTick() {
    for (const def of this.teams) {
      if (def.human || this.passive() || this.possession === def) { def.trap = null; continue; }
      const off = this.other(def), h = this.ball.holder;
      if (def.trap && (this.time > def.trap.until || h !== def.trap.target)) { def.trap = null; def.trapCool = this.time + 7; }
      if (def.trap || !h || h.team !== off || this.time < (def.trapCool || 0)) continue;
      const hoop = this.hoopOf(off), dHoop = Math.hypot(h.pos.x - hoop.x, h.pos.z);
      const hot = h.onFire || (h.form || 0) > 0.55 || (h.stats.pts >= 8 && h.stats.pts >= Math.max(...off.players.map((q) => q.stats.pts)));
      const post = (h.postT || 0) > 0 && dHoop < 4.5;
      if (!(post || (hot && dHoop < 8.5))) continue;
      if (Math.random() > (post ? 0.5 : 0.35) * this.diff.aiDef) { def.trapCool = this.time + 3; continue; }
      // the helper: whoever guards the man farthest from the ball (the weak side), if he is close enough to get there
      const cands = def.players.filter((q) => off.players[q.index] !== h && !q.airborne);
      const who = cands.sort((a, b) => hdist(b.pos, off.players[b.index] ? off.players[b.index].pos : b.pos) - hdist(a.pos, off.players[a.index] ? off.players[a.index].pos : a.pos))[0];
      const helper = cands.filter((q) => hdist(q.pos, h.pos) < 8).sort((a, b) => hdist(off.players[b.index].pos, h.pos) - hdist(off.players[a.index].pos, h.pos))[0] || who;
      if (helper) { def.trap = { who: helper, target: h, until: this.time + 2.6 }; this.emit('doubleTeam', { team: def, player: helper, target: h }); }
    }
  }
  // Your big comes up to set a screen when you hold the ball out on the perimeter for a couple of seconds
  userScreens(dt) {
    for (const off of this.teams) {
      if (!off.human || this.opts.versus && !off.isUser || this.possession !== off) { off.scrT = 0; continue; }
      const h = this.ball.holder;
      if (!h || h.team !== off || !this.ctl(h) || h.state !== 'idle' || off.pnr || this.passive()) { off.scrT = 0; continue; }
      const dHoop = Math.hypot(h.pos.x - this.hoopOf(off).x, h.pos.z);
      off.scrT = dHoop > 6.5 ? (off.scrT || 0) + dt : 0;
      if (off.scrT > 2.2 && Math.random() < dt * 0.9) { off.scrT = -4; this.startPnr(off, h, true); }
    }
  }
  startPnr(off, handler, forPerson = false) {
    if (off.pnr || (off.human && !forPerson)) return false;
    const screener = off.players.find((q) => q !== handler && q.index >= 3 && !q.airborne && q.state === 'idle');
    if (!screener) return false;
    off.pnr = { handler, screener, t: 0, went: false, rolled: false, hit: false };
    return true;
  }

  endTimeout() {
    if (this.state !== 'timeout') return;
    const team = this.timeoutTeam;
    this.hud.hideTimeout();
    if (team && !team.human) team.playUntil = this.time + 16;   // a drawn-up play: share the ball and attack
    // Inbound from the frontcourt sideline, keeping the shot clock
    const spot = new THREE.Vector3(team.dir * 3, 0, C.HALF_W - 0.25);
    this.beginDead(1.0, team, spot, Math.max(1, this.savedShotClock));
  }

  // Tutorial helper: hand the ball to a player, clearing any dead-ball state
  forcePossession(p, pos) {
    this.state = 'live';
    this.ft = null;
    this.pendingInbound = null;
    this.hud.hideTimeout && this.hud.hideTimeout();
    if (pos) { p.pos.copy(pos); p.vel.set(0, 0, 0); }
    for (const q of this.allPlayers) { q.state = 'idle'; q.faceTarget = null; }
    this.ball.reboundable = false;
    this.setHolder(p, { silent: true });
    this.shotClock = 24;
    this.shotClockFrozen = false;
  }

  // Pump fake: the ball goes up and comes back down. A defender who bites jumps and is out of the play.
  pumpFake(p) {
    if (this.ball.holder !== p) return;
    if (p.state === 'shoot' && !p.released) {
      p.state = 'idle'; p.actionT = 0; p.faceTarget = null;
      p.team.meter.visible = false;
    }
    p.pumpT = 0.45;
    // Fake after fake stops working: defenders who have just seen one stay down
    p.pumpSpam = this.time - (p.lastPumpAt ?? -99) < 3 ? (p.pumpSpam || 0) + 1 : 0;
    p.lastPumpAt = this.time;
    const fresh = Math.pow(0.4, Math.min(4, p.pumpSpam));
    let bit = false;
    for (const q of this.other(p.team).players) {
      if (hdist(q.pos, p.pos) > 3.2 || q.airborne || q.state !== 'idle' || q.stumbleT > 0) continue;
      if (Math.random() < (q.team.human ? 0.3 : 0.6 * this.diff.aiDef * (1 - q.team.skill * 0.1)) * fresh) {
        q.jump(0.62, 0.55); q.stumbleT = 0.5; bit = true;
      }
    }
    if (bit) { p.burstT = 0.9; p.rhythmT = 1.2; if (this.ctl(p)) this.hud.feedback('THEY BIT!', '#35f0ff'); }
    else if (this.ctl(p)) this.hud.feedback('PUMP FAKE', '#35f0ff');
    this.emit('pump', { player: p, bit });
    sfx.swipe();
  }

  dribbleMove(p) {
    if (this.ball.holder !== p || p.state !== 'idle' || (p.moveCd || 0) > 0) return;
    const hoop = this.hoopOf(p.team);
    const toHoop = tmp.set(hoop.x - p.pos.x, 0, -p.pos.z).normalize().clone();
    const { p: def, d } = this.nearestDefender(p);
    const sp = Math.hypot(p.vel.x, p.vel.z);
    const want = Math.hypot(p.desired.x, p.desired.z) > 0.2 ? p.desired.x * toHoop.x + p.desired.z * toHoop.z : (sp > 1 ? (p.vel.x * toHoop.x + p.vel.z * toHoop.z) / sp : 0);
    // Big enough, close to the rim and with a defender on his back: post up and bang him backwards
    const ask = this.intent(p);
    if (hdist(p.pos, hoop) < 6.2 && sp < 1.6 && def && d < 2.0 && p.r.inside >= 66 && p.index >= 2 && !(ask && (ask.flair || ask.sprint || ask.dir === 'side' || ask.dir === 'away'))) {
      p.postT = 1.4; p.moveCd = 2.4;
      if (this.ctl(p)) this.hud.feedback('POST UP', '#35f0ff');
      this.emit('post', { player: p });
      return;
    }
    // A person picks the move: Sprint spins, Flair goes behind the back, the stick sideways crosses over,
    // pulled away from the basket steps back, anything else is a hesitation. Otherwise the situation picks it.
    let name;
    const roll = Math.random();
    const ui = this.intent(p);
    if (ui) name = ui.sprint ? 'spin' : ui.flair ? 'behind' : ui.dir === 'side' ? 'crossover' : ui.dir === 'away' ? 'stepback' : 'hesi';
    else if (def && d < 1.35 && want > 0.4 && sp > 2) name = 'spin';
    else if (want < -0.3) name = 'stepback';
    else if (def && d < 1.3 && sp < 1.5) name = roll < 0.28 ? 'stepback' : roll < 0.55 ? 'crossover' : roll < 0.78 ? 'hesi' : 'behind';
    else if (sp < 1.2) name = 'hesi';
    else name = roll < 0.5 ? 'crossover' : 'behind';
    p.moveCd = 1.1;
    p.moveName = name; p.moveT = 0.5;
    // Chaining move after move into the same defender: he reads them, so each one is less likely to drop him
    p.moveSpam = this.time - (p.lastMoveAt ?? -99) < 2.6 ? (p.moveSpam || 0) + 1 : 0;
    p.lastMoveAt = this.time;
    const read = Math.pow(0.55, Math.min(4, p.moveSpam));
    let ankle = 0, bite = 0;
    if (name === 'stepback') {
      const away = def && d < 2.5 ? tmp2.set(p.pos.x - def.pos.x, 0, p.pos.z - def.pos.z).normalize() : tmp2.copy(toHoop).multiplyScalar(-1);
      p.vel.set(away.x * 5.6, 0, away.z * 5.6);
      p.jump(0.32, 0.16);          // a quick hop back
      p.rhythmT = 1.5;             // shooting right after a step-back gets a boost
      bite = 0.22;
    } else if (name === 'hesi') {
      p.hesiT = 0.28; p.burstT = 0.9; bite = 0.26 + p.r.handle / 500;
    } else {
      p.burstT = name === 'spin' ? 0.58 : 0.5;
      p.crossSide = -(p.crossSide || 1);
      if (name === 'spin') { p.spinT = 0.45; p.spinDir = p.crossSide; p.stealImmuneT = 0.65; }
      ankle = (name === 'spin' ? 0.24 : 0.18) + (p.r.handle - (def ? def.r.def : 70)) / 220 + p.perk.handle;
    }
    ankle *= read; bite *= read;
    if (def && d < 1.9 && !def.airborne) {
      if (Math.random() < ankle) {
        def.stumbleT = 1.0; def.fallen = true;
        this.emit('ankles', { player: p, victim: def });
        if (p.team.isUser) this.hud.feedback('ANKLES BROKEN!', '#35f0ff');
        sfx.cheer(0.6);
        this.arena.excitement = Math.min(1, this.arena.excitement + 0.5);
      } else if (Math.random() < bite) def.stumbleT = 0.6; // the defender bites on the fake
      else this.announceMove(p, name);
    } else this.announceMove(p, name);
    sfx.squeak();
    this.emit('move', { player: p, user: this.ctl(p), name });
  }

  // ---------- Possession changes / dead balls ----------
  turnover(team, reason) {
    // `team` loses the ball
    sfx.whistle();
    this.emit('turnover', { team, reason });
    this.hud.toast(reason, `${this.other(team).data.name} ball`);
    const offender = this.ball.holder || (this.ball.shot && this.ball.shot.shooter);
    if (offender) offender.stats.to++;
    const newOff = this.nextOffense(this.other(team));
    const spot = this.ball.pos.clone();
    spot.x = Math.max(-C.HALF_L + 0.6, Math.min(C.HALF_L - 0.6, spot.x));
    spot.z = Math.sign(spot.z || 1) * (C.HALF_W - 0.25);
    this.beginDead(1.4, newOff, spot);
    this.ball.state = 'free';
    this.ball.holder = null;
  }

  beginDead(t, newOff, spot, shotClock = 24) {
    this.state = 'dead';
    this.stateT = t;
    this.possession = newOff;
    this.shotClockFrozen = true;
    this.inbounder = this.closestTo(newOff.players, spot);
    this.pendingInbound = { team: newOff, spot, shotClock };
    for (const p of this.allPlayers) { p.state = 'idle'; p.faceTarget = null; }
    this.applySubs();
    this.inbounder = this.closestTo(newOff.players, spot);
  }

  finishInbound() {
    const { team, spot, shotClock } = this.pendingInbound;
    const p = this.inbounder;
    p.pos.x = spot.x; p.pos.z = spot.z;
    p.vel.set(0, 0, 0);
    this.shotClock = shotClock ?? 24;
    this.celebrateTeam = null;
    this.shotClockFrozen = false;
    this.fc = false; this.bcT = 0;
    this.setHolder(p, { silent: true });
    p.catchT = 0.42;               // he brings the inbound into his chest before he goes
    this.ball.reboundable = false;
    this.state = 'live';
    this.pendingInbound = null;
    this.inboundGrace = 1.2; this.possStart = this.time;
    if (team.human && !team.lock && !team.benchedMe) this.setCtl(team, p);
  }

  scored(shot) {
    const team = shot.team, p = shot.shooter;
    team.score += shot.pts;
    p.stats.pts += shot.pts; p.stats.fgm++; if (shot.three ?? shot.pts === 3) p.stats.tpm++;
    const passer = this.ball.lastPasser;
    if (passer && passer !== p && passer.team === team && this.time - this.ball.lastPassTime < 4) passer.stats.ast++;
    if (shot.kind === 'dunk' || shot.kind === 'layup' || (shot.pts === 2 && shot.dist < 4.6)) team.extra.paint += shot.pts;
    if (shot.fb) team.extra.fb += shot.pts;
    if (this.takeaway && this.takeaway.team === team && this.time - this.takeaway.t < 9) team.extra.pot += shot.pts;
    const sideIdx = team.dir > 0 ? 1 : 0;
    this.netAnim[sideIdx] = 1;
    if (shot.kind === 'dunk') { sfx.dunk(); this.cameraShake = 0.5; this.hud.feedback('SLAM!', '#ff2e88'); }
    else sfx.swish();
    p.streak++;
    p.form = Math.min(1, (p.form || 0) + 0.26);
    const fireAt = (this.opts.event && this.opts.event.fireAt) || 3;
    if (p.streak >= fireAt && !p.onFire) { p.onFire = true; this.hud.feedback(`${p.data.last.toUpperCase()} IS ON FIRE!`, '#ff8c1a'); this.emit('onFire', { player: p }); }
    else if (p.streak === fireAt - 1) this.emit('heatingUp', { player: p });
    const buzzer = this.gameClock <= 0;
    if (buzzer) { this.slowT = 1.6; this.focus = p; }
    shot.buzzer = buzzer;
    const loud = shot.pts === 3 ? 1 : 0.7;
    if (team.isHome) sfx.cheer(loud); else sfx.cheer(0.25);
    this.arena.excitement = Math.min(1, this.arena.excitement + (team.isHome ? loud : 0.3));
    this.hud.scored(team, shot.pts, p);
    this.trackRun(team, shot.pts);
    this.celebrateTeam = team;
    this.lastScore = { player: p, kind: shot.kind === 'dunk' ? 'dunk' : (shot.three ?? shot.pts === 3) ? 'three' : 'two', at: this.time };
    this.emit('score', { team, pts: shot.pts, player: p, kind: shot.kind, buzzer: shot.buzzer, shot, assist: passer && passer !== p && passer.team === team && this.time - this.ball.lastPassTime < 4 ? passer : null });
    this.ball.pos.set(team.dir * C.HOOP_X, C.RIM_H - 0.15, 0);
    this.ball.vel.set(0, -2, 0);
    this.ball.state = 'free';
    if (shot.fouled) {
      this.recordFoul(shot.fouled, p, 'SHOOTING FOUL');
      this.hud.feedback('AND ONE!', '#ffd60a');
      p.andOneT = 1.4;                              // and lets everyone know about it
      this.startFreeThrows(p, 1);
      return;
    }
    if (this.opts.street) {
      // Street: first to the target wins, and the scorers keep the ball (checked up at the top of the key)
      if (team.score >= this.opts.street.to) { this.streetOver(team); return; }
      this.beginDead(1.2, team, new THREE.Vector3(team.dir * (C.HOOP_X - 8.4), 0, 0.3));
      return;
    }
    const newOff = this.nextOffense(this.other(team));
    const spot = new THREE.Vector3(team.dir * (C.HALF_L - 0.2), 0, 1.2);
    this.beginDead(1.7, newOff, spot);
  }
  streetOver(winner) {
    for (const t of this.teams) { t.meter.visible = false; t.quarterScores = [t.score]; }
    this.state = 'over';
    this.ball.state = 'free'; this.ball.holder = null;
    if (winner.isUser) sfx.cheer(1);
    this.flushClips();
    this.emit('gameOver', { winner });
    this.hud.gameOver(this);
  }

  // ---------- Main update ----------
  update(dt) {
    if (this.replay) {
      // an instant replay can be skipped with any action button
      const inp = this.replay.instant && this.user && this.user.input;
      if (inp && (inp.pressed.shoot || inp.pressed.pass || inp.pressed.move || inp.pressed.switch)) { const cb = this.replay.onDone; this.stopReplay(); if (cb) cb(); return; }
      this.stepReplay(dt); return;
    }
    if (this.instantQueue && this.state === 'dead') this.playInstant();
    this.dtNow = dt;
    // Slow-motion highlight moments (dunks, blocks, buzzer beaters)
    if (this.slowT > 0) { this.slowT -= dt; dt *= 0.32; if (this.slowT <= 0) this.focus = null; }
    this.time += dt;
    if (this.state === 'live' || this.state === 'ft') this.trackClips(dt);
    if (this.state === 'live') { this.coachTick(dt); this.pnrTick(dt); this.pinTick(dt); this.trapTick(); this.userScreens(dt); if (this.transitionT > 0) this.transitionT -= dt; } else this.transitionT = 0;
    if (this.state === 'live') {
      // Fatigue: players tire on the court (faster when sprinting) and recover on the bench
      const k = dt / Math.max(60, this.quarterLen);
      for (const t of this.teams) {
        for (const p of t.players) { p.energy = Math.max(0.05, p.energy - k * (p.sprinting ? 1.1 : 0.5)); p.stats.sec += dt; }
        for (const p of t.bench) p.energy = Math.min(1, p.energy + k * 0.7);
      }
    }
    // Buttons that work in any game state
    if (!this.autoplay) {
      for (const t of this.teams) {
        const inp = t.human && t.input;
        if (t.human && t.input2 && t.input2.pressed.timeout && this.state !== 'timeout') this.callTimeout(t);
        if (t.human && t.input2 && this.state === 'timeout' && this.timeoutTeam === t && (t.input2.pressed.shoot || t.input2.pressed.pass)) this.endTimeout();
        if (!inp) continue;
        if (this.state === 'timeout' && this.timeoutTeam === t && (inp.pressed.shoot || inp.pressed.pass)) this.endTimeout();
        else if (inp.pressed.timeout && this.state !== 'timeout') this.callTimeout(t);
        if (inp.pressed.switch && ['live', 'dead'].includes(this.state)) this.switchPlayer(t);
      }
    }
    this.cameraShake = Math.max(0, this.cameraShake - dt);
    for (const t of this.teams) {
      const m = t.meter;
      // Safety net: if nobody is winding up a shot any more, the meter must not linger
      const charging = m.player && (m.player.state === 'shoot' || m.player.state === 'ft') && !m.player.released;
      if (m.visible && m.hideT === undefined && !charging) m.hideT = 0.15;
      if (m.hideT === undefined) continue;
      m.hideT -= dt;
      if (m.hideT <= 0) { m.visible = false; m.result = null; m.value = 0; m.hideT = undefined; }
    }
    for (const p of this.allPlayers) { p.moveCd = Math.max(0, (p.moveCd || 0) - dt); }
    this.contactCd = Math.max(0, this.contactCd - dt);

    if (this.state === 'intro') {
      /* frozen while the pre-game intro plays */
    } else if (this.state === 'tipoff') {
      this.updateTipoff(dt);
      for (const p of this.allPlayers) { p.desired.set(0, 0, 0); p.update(dt); }
    } else if (this.state === 'timeout') {
      this.stateT -= dt;
      if (this.stateT <= 0) this.endTimeout();
    } else if (this.state === 'break') {
      this.stateT -= dt;
      // safety net: a recap or halftime screen that never reports back must not freeze the game
      if ((this.recap || this.halftime) && (this.recapT += dt) > 90) { this.recap = false; this.halftime = false; this.stateT = 0.2; }
      for (const p of this.allPlayers) { p.desired.set(0, 0, 0); p.update(dt); }
      if (this.stateT <= 0) { this.startPeriod(); this.hud.hideToast(); }
    } else if (this.state === 'over') {
      for (const p of this.allPlayers) { p.desired.set(0, 0, 0); p.update(dt); }
    } else {
      if (this.state === 'live' && !this.opts.tutorial) this.tickClocks(dt);
      if (this.state === 'live' && !this.opts.tutorial) this.cpuTimeoutCheck();
      if (this.state === 'dead') {
        this.stateT -= dt;
        if (this.stateT <= 0) this.finishInbound();
      }
      if (this.state === 'ft') {
        this.updateFT(dt);
        for (const p of this.allPlayers) { p.desired.set(0, 0, 0); p.sprinting = false; }
      } else if (this.state !== 'timeout') this.controlPlayers(dt);
      for (const p of this.allPlayers) {
        if (p.state !== 'idle') p.actionT += dt;
        p.diveCd = Math.max(0, (p.diveCd || 0) - dt);
        p.boxT = Math.max(0, (p.boxT || 0) - dt);
        this.updateAction(p);
        p.update(dt);
      }
      if (this.state !== 'ft') this.separatePlayers();
      this.updateBall(dt);
      if (this.state === 'live') { this.checkRules(); this.ruleTick(dt); }
    }

    this.animateAll(dt);
  }

  placeSeat(p, team, slot) {
    castShadows(p, false);     // seated: no shadow (saves a shadow pass per body part for every substitute)
    const s = seatPos(team, slot);
    p.pos.set(s.x, 0, s.z); p.vel.set(0, 0, 0); p.y = 0; p.jumpT = -1; p.state = 'idle';
    p.facing = p.targetFacing = 0;     // facing the court
  }

  // Poses, ball and nets. Separate from the simulation so an online guest can render received state.
  animateAll(dt) {
    // Seated substitutes barely move: refresh them every fourth frame
    this.benchTick = ((this.benchTick || 0) + 1) % 4;
    if (this.extras && this.benchTick === 0) {
      for (const t of this.teams) {
        for (let bi = 0; bi < t.bench.length; bi++) {
          const p = t.bench[bi];
          if (!p.seated) continue;
          if (this.replayActors && this.replayActors.includes(p)) continue;   // he is in the clip that is playing: animated with the others
          // A substitute always sits on his own seat, whatever moved him (a replay, a sync): never left standing on the court
          const seat = seatPos(t, bi);
          if (Math.abs(p.pos.x - seat.x) > 0.05 || Math.abs(p.pos.z - seat.z) > 0.05 || p.y > 0.001) this.placeSeat(p, t, bi);
          p.animate(dt * 4, { hasBall: false, dribble: false, defending: false, released: false });
          updateCustomPlayer(p, dt * 4, 'sit', 0, { hasBall: false, freezeMixer: p.seatInit });
          p.seatInit = true;
        }
      }
    }
    if (this.officials) this.officials.update(dt);
    for (const p of (this.replayActors || this.allPlayers)) {
      const hasBall = this.ball.holder === p;
      if (p.bumpT > 0) p.bumpT = Math.max(0, p.bumpT - dt);
      if (p.fallen && !(p.stumbleT > 0)) p.fallen = false;
      if (p.chinT > 0) p.chinT = Math.max(0, p.chinT - dt);
      if (p.catchT > 0) p.catchT = Math.max(0, p.catchT - dt);
      if (p.andOneT > 0) p.andOneT = Math.max(0, p.andOneT - dt);
      p.animate(dt, {
        hasBall,
        dribble: hasBall && p.state === 'idle',
        defending: p.team !== this.possession && this.state === 'live',
        released: p.released,
      });
      const sp = Math.hypot(p.vel.x, p.vel.z);
      let animState;
      if (p.state !== 'idle') animState = p.state;
      else if (p.airborne) animState = 'jump';
      else if (sp > 2.6) animState = 'run';
      else if (sp > 0.5) animState = 'walk';
      else if (this.state === 'dead' && this.celebrateTeam === p.team) animState = 'celebrate';
      else animState = hasBall ? 'dribble' : 'idle';
      updateCustomPlayer(p, dt, animState, sp, {
        hasBall, released: p.released, airborne: p.airborne,
        defending: p.team !== this.possession && this.state === 'live',
        ballPos: this.ball.pos, ballSide: ballSideOf(p),
        style: p.shotStyle, move: (p.moveT || 0) > 0 ? p.moveName : null,
        spin: (p.spinT || 0) > 0 ? (1 - p.spinT / 0.45) * (p.spinDir || 1) : 0,
        stumbleT: p.stumbleT || 0, fallen: !!p.fallen,
        pumpT: p.pumpT || 0, postT: p.postT || 0, boxT: p.boxT || 0, bumpT: p.bumpT || 0, bumpX: p.bumpX || 0, bumpZ: p.bumpZ || 0, bumpAmt: p.bumpAmt || 0, andOneT: p.andOneT || 0,
        passT: p.passT || 0, passStyle: p.passStyle, passLocal: p.passLocal, actionT: p.actionT, stealStyle: p.stealStyle,
        // motion-captured jump shot and dribble (not during replays; online, each player's screen places the held ball itself)
        overlays: !this.replay && !this.replayActors, dribblePhase: hasBall ? this.ball.dribblePhase : null, meterIdeal: METER_TIME * METER_TARGET,
        // body language: where to look, who has the ball, a dead ball, how tired he is
        hoop: this.hoopOf(p.team), holderPos: this.ball.holder && this.ball.holder !== p ? this.ball.holder.pos : null,
        catching: this.ball.state === 'pass' && this.ball.pass && this.ball.pass.to === p && (1 - this.ball.pass.t) * this.ball.pass.dur < 0.42 ? this.ball.pos : null,
        chinT: p.chinT || 0, catchT: p.catchT || 0,
        celeb: this.state === 'dead' && this.celebrateTeam === p.team && this.lastScore && this.time - this.lastScore.at < 3.2
          ? { scorer: this.lastScore.player === p, kind: this.lastScore.kind, t: this.time - this.lastScore.at, at: this.lastScore.at } : null,
        holderMate: !!(this.ball.holder && this.ball.holder !== p && this.ball.holder.team === p.team), dead: this.state !== 'live', energy: p.energy, idx: p.index,
      });
    }
    // Ball mesh
    this.ball.mesh.position.copy(this.ball.pos);
    this.ball.mesh.rotation.x += this.ball.spin * dt;
    {
      const b = this.ball, held = b.state === 'held';
      // Glow: gentle while dribbled, stronger when the ball is in the air or loose
      if (b.halo) b.halo.material.opacity += ((held ? 0.06 : 0.22) - b.halo.material.opacity) * Math.min(1, dt * 8);   // a faint glow, mostly while it is in the air
      // Floor ring: sits under the ball, grows and fades as it rises, so the ball's position (and a shot's arc) is easy to read
      if (b.ring) {
        const k = Math.min(1, Math.max(0, b.pos.y - 0.12) / 4);
        b.ring.position.set(b.pos.x, 0.025, b.pos.z);
        b.ring.scale.setScalar(1 + k * 1.7);
        b.ring.material.opacity = (held ? 0.32 : 0.85) * (1 - 0.5 * k);
      }
    }
    // Ball handler marker (hidden on your own controlled player, who already has the YOU pointer, and when it is switched off)
    if (this.ballMark) {
      const h = this.ball.holder;
      const show = !!h && this.ball.state === 'held' && this.showBallMark !== false && !(h.marker && h.marker.visible) && !this.replay;
      this.ballMark.visible = show;
      if (show) {
        const r = h.root.position;
        this.ballMark.position.set(r.x, r.y + h.data.height + 0.32 + Math.sin(this.time * 6) * 0.04, r.z);
        this.ballMark.rotation.y += dt * 2.2;
      }
    }
    // Nets
    this.netAnim.forEach((a, i) => {
      const net = this.arena.hoops[i].net;
      if (a > 0) {
        this.netAnim[i] = Math.max(0, a - dt * 1.8);
        net.scale.set(1 - a * 0.25, 1 + Math.sin(a * 14) * 0.25 * a, 1 - a * 0.25);
      } else net.scale.set(1, 1, 1);
    });
  }

  tickClocks(dt) {
    const b = this.ball;
    this.gameClock = Math.max(0, this.gameClock - dt);
    if (!this.shotClockFrozen) this.shotClock = Math.max(0, this.shotClock - dt);

    if (this.gameClock <= 0) {
      if (!this.buzzerPlayed) { sfx.buzzer(); this.buzzerPlayed = true; }
      if (b.state !== 'shot') { this.endPeriod(); return; }
    }
    if (this.shotClock <= 0 && !this.shotClockFrozen && b.state !== 'shot' && this.gameClock > 0) {
      sfx.buzzer();
      this.turnover(this.possession, 'SHOT CLOCK VIOLATION');
    }
  }

  endPeriod() {
    for (const t of this.teams) t.quarterScores.push(t.score - t.quarterScores.reduce((a, b) => a + b, 0));
    for (const p of this.allPlayers) { p.state = 'idle'; p.faceTarget = null; }
    for (const t of this.teams) t.meter.visible = false;
    if (this.period >= 4 && this.home.score !== this.away.score) {
      this.state = 'over';
      this.ball.state = 'free';
      this.ball.holder = null;
      const winner = this.home.score > this.away.score ? this.home : this.away;
      if (winner.isHome) sfx.cheer(1);
      this.flushClips();
      this.emit('gameOver', { winner });
      this.hud.gameOver(this);
      return;
    }
    const label = this.period === 2 ? 'HALFTIME' : this.period >= 4 ? 'END OF REGULATION' : `END OF ${this.periodName()}`;
    this.hud.toast(label, `${this.away.data.id} ${this.away.score} - ${this.home.score} ${this.home.data.id}`, 3);
    if (this.period === 2) for (const t of this.teams) t.dir *= -1;
    this.emit('periodEnd', { period: this.period });
    const qBase = this.qBase, qRun = this.qRun;               // what the quarter recap compares against
    this.qBase = this.snapshotStats(); this.qRun = null;
    const finished = this.period;
    const rest = this.period === 2 ? 0.5 : 0.2;
    for (const t of this.teams) for (const p of [...t.players, ...t.bench]) p.energy = Math.min(1, p.energy + rest);
    this.period++;
    this.state = 'break';
    this.stateT = this.period === 3 ? 5 : 3.2;
    this.applySubs();
    this.ball.state = 'free';
    this.ball.holder = null;
    // Halftime show (after the substitutions, so the lineup on court is final): the break lasts until the show is done (the screen calls endHalftime)
    if (this.period === 3 && !this.opts.attract && !this.opts.tutorial && !this.opts.practice && !this.opts.versus && !this.opts.guest && !this.opts.noHalftime) {
      this.halftime = true;
      this.stateT = 9999;
      this.flushClips();
      this.emit('halftime', { reel: this.reel || [] });
    } else if (this.recapsOn()) {
      // a short broadcast recap of the quarter that just ended; the screen calls endRecap() when it is done
      this.recap = true; this.recapT = 0;
      this.stateT = 9999;
      this.flushClips();
      this.emit('quarterRecap', { period: finished, base: qBase, run: qRun });
    }
  }

  endHalftime() { if (this.halftime) { this.halftime = false; this.stateT = 0.4; } }
  endRecap() { if (this.recap) { this.recap = false; this.stateT = 0.4; } }
  recapsOn() { const o = this.opts; return !o.attract && !o.tutorial && !o.practice && !o.versus && !o.guest && !o.noHalftime && o.recaps !== false; }

  // Every player's stats right now (and each team's extras): the quarter recap is the difference from the start of the quarter
  snapshotStats() {
    const m = new Map();
    for (const t of this.teams) for (const p of [...(t.full || t.players), ...t.bench]) m.set(p, { ...p.stats });
    m.extra = new Map(this.teams.map((t) => [t, { ...t.extra }]));
    return m;
  }

  periodName() { return this.opts.street ? (this.opts.street.size === 1 ? '21' : 'STREET') : this.period <= 4 ? `Q${this.period}` : this.period === 5 ? 'OT' : `${this.period - 4}OT`; }

  // Real rules: 8 seconds to cross half court, no going back over it, 3 seconds in the lane
  ruleTick(dt) {
    if (this.opts.tutorial || this.opts.practice || this.opts.noFouls || this.opts.noViolations) return;
    const b = this.ball, off = this.possession, dir = off.dir, h = b.holder;
    const ballTeam = h ? h.team : (b.state === 'pass' && b.pass ? b.pass.from.team : null);
    if (ballTeam === off && b.state !== 'shot') {
      if (h && h.pos.x * dir > 0.6) this.fc = true;
      if (!this.fc) {
        this.bcT += dt;
        if (this.bcT > 8) { this.bcT = 0; this.turnover(off, '8-SECOND VIOLATION'); return; }
      } else if (h && h.pos.x * dir < -0.5) { this.fc = false; this.turnover(off, 'BACKCOURT VIOLATION'); return; }
    }
    // Three seconds: an offensive player can't camp in the lane while his team has the ball (the count stops on a shot)
    for (const p of off.players) {
      const inLane = p.pos.x * dir > C.HALF_L - 5.8 && Math.abs(p.pos.z) < C.KEY_W / 2;
      if (inLane && ballTeam === off && b.state !== 'shot' && b.state !== 'loose') {
        p.paintT = (p.paintT || 0) + dt;
        if (p.paintT > 2.2 && !p.paintWarned && p.team.human && this.ctl(p)) { p.paintWarned = true; this.hud.feedback('LEAVE THE LANE!', '#ffd60a'); }
        if (p.paintT > 3.05) { this.lastViolation = { idx: p.index, holder: h ? h.index : -1, bstate: b.state, cut: p.cutT, x: +p.pos.x.toFixed(1), z: +p.pos.z.toFixed(1), drive: p.driveT, st: p.state }; for (const q of off.players) { q.paintT = 0; q.paintWarned = false; } this.turnover(off, '3-SECOND VIOLATION'); return; }
      } else { p.paintT = 0; p.paintWarned = false; }
    }
  }

  checkRules() {
    const b = this.ball;
    const h = b.holder;
    // The man taking the ball in starts on the line: a direction key still held from before must not lose the ball on the spot
    if (this.inboundGrace > 0) this.inboundGrace = Math.max(0, this.inboundGrace - (this.dtNow || 0));
    const takingIn = !!h && h === this.inbounder && this.inboundGrace > 0;
    if (h && !takingIn && (Math.abs(h.pos.x) > C.HALF_L + 0.02 || Math.abs(h.pos.z) > C.HALF_W + 0.02)) {
      this.turnover(h.team, 'OUT OF BOUNDS');
      return;
    }
    if ((b.state === 'loose') && b.pos.y < 0.5 && (Math.abs(b.pos.x) > C.HALF_L + 0.1 || Math.abs(b.pos.z) > C.HALF_W + 0.1)) {
      this.turnover(b.lastTouch || this.possession, 'OUT OF BOUNDS');
    }
  }

  separatePlayers() {
    const ps = this.allPlayers;
    for (let i = 0; i < ps.length; i++) {
      for (let j = i + 1; j < ps.length; j++) {
        const a = ps[i], c = ps[j];
        const dx = c.pos.x - a.pos.x, dz = c.pos.z - a.pos.z;
        const d = Math.hypot(dx, dz);
        const min = a.team === c.team ? 0.85 : 0.62;
        if (d < min && d > 1e-4) {
          if (this.checkContactFoul(a, c)) return;
          if (a.team !== c.team) this.bodyContact(a, c, dx / d, dz / d);
          const push = (min - d) / 2;
          const nx = dx / d, nz = dz / d;
          a.pos.x -= nx * push; a.pos.z -= nz * push;
          c.pos.x += nx * push; c.pos.z += nz * push;
        }
      }
    }
  }

  // Bodies meeting on a drive: both players feel it. The driver is slowed and knocked off his line, the defender
  // is rocked back; the stronger, heavier player gives less ground. (A foul, if any, is decided just before this.)
  bump(p, nx, nz, amount) {
    p.bumpT = 0.42; p.bumpX = nx; p.bumpZ = nz; p.bumpAmt = Math.min(1, amount);
  }
  bodyContact(a, c, nx, nz) {
    if (this.state !== 'live') return;
    const h = this.ball.holder, driver = h === a || h === c ? h : null;
    if (!driver || driver.state !== 'idle' || driver.airborne) return;
    const def = driver === a ? c : a;
    const hs = Math.hypot(driver.vel.x, driver.vel.z);
    if (hs < 3 || (driver.bumpCd || 0) > this.time) return;
    driver.bumpCd = this.time + 0.9;
    const mass = (q) => q.data.height * 40 + (q.r.inside + q.r.def) * 0.25;
    const mD = mass(driver), mF = mass(def), tot = mD + mF;
    // the unit vector from the driver to the defender
    const sx = def === c ? nx : -nx, sz = def === c ? nz : -nz;
    const k = Math.min(1, hs / 7);
    this.bump(def, sx, sz, k * (mD / tot) * 1.6);            // the defender is rocked back
    this.bump(driver, -sx, -sz, k * (mF / tot) * 1.4);       // the driver bounces off
    def.pos.x += sx * 0.12 * k * (mD / tot); def.pos.z += sz * 0.12 * k * (mD / tot);
    driver.vel.multiplyScalar(0.55 + 0.25 * (mD / tot));     // he loses a step
    if (this.ctl(driver) || this.ctl(def)) sfx.bump();
    this.emit('bump', { player: driver, victim: def, k });
  }

  // Collisions between a driving ball handler and a defender can draw a charge or a blocking foul
  checkContactFoul(a, c) {
    if (this.opts.noFouls || this.contactCd > 0 || this.state !== 'live') return false;
    const h = this.ball.holder;
    if (!h || h.state !== 'idle' || (h !== a && h !== c)) return false;
    const def = h === a ? c : a;
    if (def.team === h.team) return false;
    const hs = Math.hypot(h.vel.x, h.vel.z);
    if (hs < 4.2) return false;
    this.contactCd = 2.5;
    const ds = Math.hypot(def.vel.x, def.vel.z);
    if (ds < 1.0 && Math.random() < 0.05 + def.r.def / 3000) { this.offensiveFoul(h); return true; }
    if (ds >= 1.6 && Math.random() < 0.05) { this.nonShootingFoul(def, h, 'BLOCKING FOUL'); return true; }
    return false;
  }

  cpuTimeoutCheck() {
    const cpu = this.cpu, b = this.ball;
    if (this.autoplay || this.opts.versus) return;
    if (this.run.team === this.user && this.run.pts >= 8 && cpu.timeouts > 0 && b.state === 'held' && b.holder && b.holder.team === cpu && b.holder.state === 'idle' && b.holder.holdT > 0.8) {
      this.callTimeout(cpu);
    }
  }

  updateAction(p) {
    const b = this.ball;
    if (p.postT > 0) {
      if (b.holder !== p || p.state !== 'idle') p.postT = 0;
      else {
        const hp = this.hoopOf(p.team), tw = tmp.set(hp.x - p.pos.x, 0, -p.pos.z).normalize();
        p.desired.set(tw.x * 0.5, 0, tw.z * 0.5);          // back him down toward the rim
        p.postWas = true;
        // Bang: every half second or so he drops a shoulder into his man, who is knocked back toward the rim
        const { p: d, d: dd } = this.nearestDefender(p);
        if (d && dd < 1.25 && this.time > (p.bangAt || 0)) {
          p.bangAt = this.time + 0.42 + Math.random() * 0.2;
          const str = (p.r.inside + p.data.height * 30) - (d.r.def + d.data.height * 30);
          const k = Math.max(0.25, Math.min(1, 0.6 + str / 60));
          d.pos.x += tw.x * 0.16 * k; d.pos.z += tw.z * 0.16 * k;
          this.bump(d, tw.x, tw.z, 0.55 * k + 0.2);
          this.bump(p, -tw.x, -tw.z, 0.35);
          if (this.ctl(p) || this.ctl(d)) sfx.bump();
        }
      }
    } else if (p.postWas) {
      p.postWas = false;
      if (b.holder === p && p.state === 'idle') this.startShot(p);   // turn and finish
    }
    if (p.state === 'dive') {
      // Out along the floor for 0.3 s, then the body is down and sliding; up again after half a second
      const dir = p.diveDir || { x: 0, z: 1 };
      const sp = p.actionT < 0.3 ? 7.5 : Math.max(0, 7.5 - (p.actionT - 0.3) * 30);
      p.vel.set(dir.x * sp, 0, dir.z * sp); p.desired.set(0, 0, 0);
      if (p.actionT > 0.55) { p.state = 'idle'; p.stumbleT = 0.45; this.emit('dive', { player: p, got: false }); }
    }
    if (p.state === 'steal') {
      // Lunge at the ball handler while the arm strikes, land the result mid-strike, then recover
      const h = p.stealTarget;
      if (h && p.actionT > 0.05 && p.actionT < 0.34) {
        p.desired.set(h.pos.x - p.pos.x, 0, h.pos.z - p.pos.z).normalize().multiplyScalar(1);
        p.faceTarget = h.pos;
      }
      if (!p.stealResolved && p.actionT >= 0.22) this.resolveSteal(p);
      if (p.actionT > 0.62) { p.state = 'idle'; p.stealTarget = null; p.faceTarget = null; }
    }
    if (p.state === 'shoot') {
      const isUser = this.ctl(p);
      if (isUser) {
        // The meter only fills until the release; after that it shows the result briefly and hides
        if (!p.released) {
          const m = p.team.meter;
          m.visible = true;
          m.player = p;
          m.value = Math.min(1.2, p.actionT / METER_TIME);
          m.win = this.greenWin(p);   // the zone on the meter is this shooter's own window from here
          m.result = null;
          m.hideT = undefined;
          if (this.inputOf(p).pressed.pass && p.actionT < METER_TIME * 0.85 && p.actionT > 0.04) { this.pumpFake(p); return; }
          if (this.simple && p.team === this.user && !this.opts.versus) {
            // Simple controls: the release happens on its own, close to the ideal moment
            if (p.simpleAt == null) p.simpleAt = METER_TIME * METER_TARGET + (Math.random() - 0.5) * this.greenWin(p) * METER_TIME * 2.4;
            if (p.actionT >= p.simpleAt) { p.simpleAt = null; this.releaseShot(p); }
          } else if (!this.inputOf(p).held.shoot || p.actionT > METER_TIME * 1.25) this.releaseShot(p);
        }
      } else if (!p.released && p.actionT / METER_TIME >= p.aiRelease) this.releaseShot(p);
      if (p.released && !p.airborne) { p.state = 'idle'; p.faceTarget = null; }
    }
    if (p.state === 'ft') {
      const isUser = p.team.human && !!p.team.input && !this.autoplay;
      if (isUser) {
        if (!p.released) {
          const m = p.team.meter;
          m.visible = true;
          m.player = p;
          m.value = Math.min(1.2, p.actionT / METER_TIME);
          m.win = this.ftWin(p);
          m.result = null;
          m.hideT = undefined;
          if (this.simple && p.team === this.user && !this.opts.versus) {
            if (p.simpleAt == null) p.simpleAt = METER_TIME * METER_TARGET + (Math.random() - 0.5) * this.ftWin(p) * METER_TIME * 1.4;
            if (p.actionT >= p.simpleAt) { p.simpleAt = null; this.releaseFT(p); }
          } else if (!this.inputOf(p).held.shoot || p.actionT > METER_TIME * 1.25) this.releaseFT(p);
        }
      } else if (!p.released && p.actionT / METER_TIME >= p.aiRelease) this.releaseFT(p);
      if (p.released && p.actionT > 0.9) p.state = 'idle';
    }
    if (p.state === 'layup' || p.state === 'dunk') {
      const hoop = this.hoopOf(p.team);
      const d = Math.hypot(p.pos.x - hoop.x, p.pos.z);
      const front = tmp.set(hoop.x - p.team.dir * 0.55, 0, 0);
      if (p.shotStyle === 'floater') p.desired.set(0, 0, 0);
      else if (d > 0.6) { p.desired.set(front.x - p.pos.x, 0, front.z - p.pos.z).normalize(); }
      else p.desired.set(0, 0, 0);
      if (p.shotStyle === 'euro' && p.euroDir && p.actionT < 0.24) { p.pos.x += p.euroDir.x * 3.6 * 0.016; p.pos.z += p.euroDir.z * 3.6 * 0.016; }
      // A defender in the air next to a dunk or layup can still stop it before the ball is released
      if (!p.released && p.actionT > 0.08 && this.tryRimBlock(p)) return;
      if (!p.released && p.actionT > (p.state === 'dunk' ? 0.38 : 0.3)) this.releaseShot(p);
      if (p.released && !p.airborne) { p.state = 'idle'; p.faceTarget = null; }
    }
    if (b.holder === p && p.state === 'shoot' && p.released) p.state = 'idle';
  }

  // Block a dunk or layup attempt in progress (before the ball leaves the shooter's hand).
  // A human defender who jumps at the right moment almost always gets it; the CPU gets it less often.
  tryRimBlock(p) {
    const b = this.ball;
    if (b.holder !== p || p.released) return false;
    p.rimChecked = p.rimChecked || new Set();
    for (const q of this.other(p.team).players) {
      if (!q.airborne || p.rimChecked.has(q)) continue;
      // Close enough to the ball, with hands up high enough to reach it
      const dx = q.pos.x - b.pos.x, dz = q.pos.z - b.pos.z;
      if (Math.hypot(dx, dz) > 1.25) continue;
      if (q.reach + 0.35 < b.pos.y) continue;
      p.rimChecked.add(q);
      const human = q.team.human && this.ctl(q);
      let chance;
      if (human) chance = 0.9 - (p.state === 'dunk' ? Math.max(0, p.r.dunk - 80) / 300 : 0);
      else chance = (0.04 + q.r.block / 900) * (p.state === 'dunk' ? 0.65 : 1) * this.diff.aiDef * (1 + q.team.skill * 0.1);
      chance *= { reverse: 0.7, euro: 0.8, floater: 0.7 }[p.shotStyle] || 1;
      chance *= (1 + q.perk.block) * Math.max(0.3, 1 - p.perk.blockResist);
      if (Math.random() >= chance) continue;
      this.blockAtRim(p, q);
      return true;
    }
    return false;
  }

  blockAtRim(p, q) {
    const b = this.ball;
    p.rimChecked = null;
    // The attempt is over: the shooter lands empty-handed and the ball is swatted away
    p.state = 'idle'; p.faceTarget = null; p.released = true; p.streak = 0; p.onFire = false;
    p.stats.fga++;
    q.stats.blk++;
    b.state = 'loose'; b.holder = null; b.shot = null; b.pass = null;
    const away = tmp2.set(b.pos.x - q.pos.x, 0, b.pos.z - q.pos.z);
    if (away.lengthSq() < 1e-4) away.set(-p.team.dir, 0, 0);
    away.normalize();
    b.vel.set(away.x * rand(4.5, 7), rand(-0.5, 1.5), away.z * rand(4.5, 7));
    b.spin = 12;
    b.reboundable = true;
    b.lastTouch = q.team;
    b.ignore = p; b.ignoreT = 0.5; // the dunker can't immediately grab his own blocked ball
    this.hud.feedback('SWATTED AWAY!', q.team === this.user ? '#3dff7a' : '#ff3b3b');
    if (q.team.human || p.team.human) { this.slowT = 0.6; this.focus = q; } // slow-mo only when a person is involved
    this.emit('block', { player: q, victim: p, kind: 'rim' });
    sfx.board(); sfx.cheer(0.9);
    this.arena.excitement = Math.min(1, this.arena.excitement + 0.7);
    this.cameraShake = 0.3;
  }

  // ---------- Ball physics ----------
  updateBall(dt) {
    const b = this.ball;
    this.ballFrame = (this.ballFrame || 0) + 1;
    b.ignoreT = Math.max(0, b.ignoreT - dt);
    if (b.ignoreT <= 0) b.ignore = null;
    if (b.state === 'held' && b.holder) {
      const p = b.holder;
      const prev = (this.prevBallPos || (this.prevBallPos = v3())).copy(b.pos);   // where it was: a fresh catch eases in from here
      b.spin = 0;
      const H = p.ballHold;
      let hold = 'drib';   // which hold has it this frame
      if (H && H.kind === 'shot' && (p.state === 'shoot' || p.state === 'ft')) {
        b.pos.set(p.pos.x + H.x, p.y + H.y, p.pos.z + H.z);       // in the shooter's hands (motion-captured shot)
        hold = 'shot';
      } else if (H && H.kind === 'finish' && p.state === 'layup') {
        b.pos.set(p.pos.x + H.x, p.y + H.y, p.pos.z + H.z);       // in the finishing hand
        hold = H.both ? 'finish2' : 'finish';
      } else if (H && (H.kind === 'hands' || (H.kind === 'shot' && (p.pumpT || 0) > 0)) && p.state === 'idle') {
        b.pos.set(p.pos.x + H.x, p.y + H.y, p.pos.z + H.z);       // chinned, caught into the chest, or up in a pump fake
        hold = H.kind === 'shot' ? 'pump' : 'hands';
        // remember where the hands have it (in his own space), so the first dribble starts from there
        const c = Math.cos(p.facing), s = Math.sin(p.facing);
        p.holdFrom = { x: H.x * c - H.z * s, y: H.y, z: H.x * s + H.z * c, t: this.time, fresh: true };
      } else if ((p.airborne || (p.catchT || 0) > 0 || (p.chinT || 0) > 0) && p.state === 'idle' && (!(p.moveT > 0) || (p.moveName === 'stepback' && p.airborne))) {
        // Taken in the air (a rebound, a lob), or the frame it is caught before the model's hands have it: up in front of
        // his chest, never dribbled in mid-air or bounced once on the floor on the way in
        const fwd = tmp.set(Math.sin(p.facing), 0, Math.cos(p.facing));
        b.pos.set(p.pos.x + fwd.x * 0.3, p.y + p.data.height * 0.78, p.pos.z + fwd.z * 0.3);
        hold = 'air';
      } else if ((p.state === 'shoot' || p.state === 'layup' || p.state === 'ft' || p.state === 'dunk') && p.actionT < 0.05 && p.bl && p.bl.f === this.ballFrame - 1 && !(p.state === 'dunk' && H && H.kind === 'dunk')) {
        // The first frame of a shot, finish or dunk, before the model's hands for it exist: the ball stays where it was
        // (the next frame eases it into the new hold instead of it jumping to a stand-in spot for a frame)
        const L = p.bl, c = Math.cos(p.facing), s = Math.sin(p.facing);
        b.pos.set(p.pos.x + L.x * c + L.z * s, p.y + L.y, p.pos.z - L.x * s + L.z * c);
        p.ease = null; hold = 'keep';
      } else if (p.state === 'shoot' || p.state === 'layup' || p.state === 'ft') {
        const u = Math.min(1, p.actionT / 0.3);
        const fwd = tmp.set(Math.sin(p.facing), 0, Math.cos(p.facing));
        b.pos.set(p.pos.x + fwd.x * 0.2, p.y + p.data.height * (0.62 + 0.42 * u), p.pos.z + fwd.z * 0.2);
        hold = 'gen';
      } else if (p.state === 'dunk') {
        if (H && H.kind === 'dunk') { b.pos.set(p.pos.x + H.x, p.y + H.y, p.pos.z + H.z); hold = 'dunk'; }   // in the model's dunking hand
        else { p.handWorld(true, b.pos); b.pos.y += 0.06; hold = 'dunkhand'; }
      } else {
        const sp = Math.hypot(p.vel.x, p.vel.z);
        b.dribblePhase += dt * (6.5 + sp * 0.9);
        // A dribble move carries the ball on its own path (across, round the back, through a spin)
        const mb = moveBall(p, b.pos, BALL_R);
        if (mb) {
          const c = Math.cos(p.facing), s = Math.sin(p.facing);
          b.pos.set(p.pos.x + mb.x * c + mb.z * s, p.y + mb.y, p.pos.z - mb.x * s + mb.z * c);
          if (mb.bounce && !this.serverSim) sfx.dribble(p.team.isUser ? 0.9 : 0.45);
          p.mvCarry = true; b.lastCos = 1; p.holdFrom = null;
          settleHold(p, b.pos, 'move', dt, this.ballFrame, BALL_R, prev);
          return;
        }
        if (p.mvCarry) { p.mvCarry = false; b.dribblePhase = Math.round(b.dribblePhase / Math.PI) * Math.PI; }   // back into the rhythm from the top of a bounce
        if (p.holdFrom && p.holdFrom.fresh) {
          // the first frame out of the hold: the dribble starts from the top of a bounce, where his hands have it
          p.holdFrom.fresh = false;
          if (this.time - p.holdFrom.t < 0.1) { b.dribblePhase = Math.ceil(b.dribblePhase / Math.PI) * Math.PI; b.lastCos = 1; p.holdFrom.ph0 = b.dribblePhase; }
          else p.holdFrom = null;
        }
        const c = Math.cos(b.dribblePhase);
        if (Math.sign(c) !== Math.sign(b.lastCos) && c < b.lastCos) { /* top */ }
        const bounce = Math.abs(c);
        if (bounce < 0.12 && b.lastCos >= 0.12 && !this.serverSim) sfx.dribble(p.team.isUser ? 0.8 : 0.4);   // online: each screen makes its own bounce sound
        b.lastCos = bounce;
        const side = ballSideOf(p);
        const off = tmp.set(0.3 * side, 0, 0.32).applyAxisAngle(new THREE.Vector3(0, 1, 0), p.facing);
        let handY = p.data.height * 0.47;
        hold = 'drib0';
        if (H && H.kind === 'dribble') { off.set(H.x, 0, H.z); handY = H.y - BALL_R * 1.25; hold = 'drib'; }   // under the dribbling hand
        b.pos.set(p.pos.x + off.x, BALL_R + (handY - BALL_R) * bounce + p.y, p.pos.z + off.z);
        // Out of a two-hand hold (a rebound chinned, a catch, a pump fake): he pushes the ball from his chest down into the first
        // dribble, landing on the first bounce whatever his speed
        const hf = p.holdFrom;
        if (hf && hf.ph0 != null) {
          const k = (b.dribblePhase - hf.ph0) / (Math.PI / 2);   // 0 in his hands at the chest → 1 on the floor
          if (k < 1) {
            const e = k * k * (3 - 2 * k), c2 = Math.cos(p.facing), s2 = Math.sin(p.facing);
            const top = hf.y + (handY - hf.y) * e;
            b.pos.x += (p.pos.x + hf.x * c2 + hf.z * s2 - b.pos.x) * (1 - e);
            b.pos.z += (p.pos.z - hf.x * s2 + hf.z * c2 - b.pos.z) * (1 - e);
            b.pos.y = BALL_R + (top - BALL_R) * bounce + p.y;
          } else p.holdFrom = null;
        }
      }
      settleHold(p, b.pos, hold, dt, this.ballFrame, BALL_R, prev);
      return;
    }
    if (b.state === 'pass') {
      const ps = b.pass;
      ps.t += dt / ps.dur;
      const target = ps.to;
      const lob = ps.style === 'lob';
      // into his hands, out in front of him toward the passer (not into the middle of his chest)
      const fx = ps.start.x - target.pos.x, fz = ps.start.z - target.pos.z, fl = Math.hypot(fx, fz) || 1;
      const end = tmp.set(target.pos.x + (fx / fl) * 0.38, (lob ? target.data.height * 1.25 : 1.3) + target.y, target.pos.z + (fz / fl) * 0.38);
      const u = Math.min(1, ps.t);
      b.pos.lerpVectors(ps.start, end, u);
      if (ps.style === 'bounce') {
        // Down to the floor about 60% of the way, then up into the hands
        const f = u < 0.6 ? 1 - u / 0.6 : (u - 0.6) / 0.4;
        b.pos.y = BALL_R + (b.pos.y - BALL_R) * Math.pow(f, 0.75);
        if (u >= 0.6 && !ps.bounced) { ps.bounced = true; sfx.dribble(0.7); }
      } else b.pos.y += Math.sin(u * Math.PI) * ps.arc;
      // The first moment of the pass: the ball comes up from wherever he had it into the throw, instead of jumping there
      if (ps.lift) {
        const k = (ps.t * ps.dur) / 0.09;
        if (k >= 1) ps.lift = null;
        else b.pos.lerp(ps.lift, 1 - k * k * (3 - 2 * k));
      }
      // Alley-oop: the receiver goes up to meet the lob
      if (lob && u > 0.5 && !target.airborne && target.state === 'idle') target.jump(0.8, 1.05);
      b.spin = 6;
      // Interceptions
      for (const q of this.other(ps.from.team).players) {
        if (ps.checked.has(q)) continue;
        const d = hdist(q.pos, b.pos);
        if (d < 0.95 && b.pos.y < q.reach + 0.2 && u > 0.1 && u < 0.92) {
          ps.checked.add(q);
          // Standing in the passing lane is an interception: the closer to the ball's path, the surer it is
          let chance = (d < 0.5 ? 0.9 : 0.62) + q.r.steal / 1000 + q.perk.steal * 0.5;
          if (!q.team.human) chance *= 0.55 * Math.min(1, 0.55 + this.diff.aiSteal * 0.45) * (1 + q.team.skill * 0.1); // the CPU reads lanes less cleanly than a person who steps into one
          chance *= 1 - ps.from.team.skill * 0.12;      // sharp passers read the lane
          chance *= 1 - (ps.from.team.chem - 0.5) * 0.3;  // teammates who know each other throw cleaner passes
          if (q.state === 'steal' || q.stumbleT > 0) chance *= 0.6; // off balance
          chance = Math.min(0.97, chance);
          if (Math.random() < chance) {
            q.stats.stl++; ps.from.stats.to++;
            this.hud.feedback('INTERCEPTED!', q.team.isUser ? '#3dff7a' : '#ff3b3b');
            this.setHolder(q);
            this.emit('intercept', { player: q, victim: ps.from });
            sfx.cheer(0.5);
            return;
          }
        }
      }
      if (u >= 1) {
        this.setHolder(target);
        const hoop = this.hoopOf(target.team);
        if (lob && target.state === 'idle' && Math.hypot(target.pos.x - hoop.x, target.pos.z) < 3.2) {
          // Catch it in the air and throw it down
          target.state = 'dunk'; target.actionT = 0.26; target.released = false; target.shotStyle = 'alley';
          target.faceTarget = hoop;
          if (!target.airborne) target.jump(0.6, 0.9);
          this.slowT = 0.7; this.focus = target;
          this.emit('dunkStart', { player: target });
        }
      }
      return;
    }
    if (b.state === 'shot') {
      const s = b.shot;
      s.t += dt;
      // Blocks
      if (s.t < (s.kind === 'dunk' ? 0.12 : 0.45) && s.kind !== 'ft') {
        for (const q of this.other(s.team).players) {
          if (s.checked.has(q) || !q.airborne) continue;
          const hand = tmp.set(q.pos.x, q.reach, q.pos.z);
          if (hand.distanceTo(b.pos) < (s.kind === 'dunk' ? 0.9 : 0.6)) {
            s.checked.add(q);
            let chance = 0.1 + q.r.block / 320 - (s.kind === 'shoot' ? 0.03 : 0);
            if (s.kind === 'dunk') chance = q.team.human && this.ctl(q) ? 0.8 : chance * 0.4; // a late hand can still swat a dunk
            chance *= { fadeaway: 0.45, floater: 0.55, reverse: 0.5, euro: 0.7 }[s.style] || 1;
            if (!q.team.human) chance *= this.diff.aiDef;
            chance *= (1 + q.perk.block) * Math.max(0.3, 1 - s.shooter.perk.blockResist);
            if (Math.random() < chance) {
              b.state = 'loose';
              const away = tmp2.set(b.pos.x - q.pos.x, 0, b.pos.z - q.pos.z).normalize();
              b.vel.set(away.x * rand(3, 6), rand(-1, 2), away.z * rand(3, 6));
              b.reboundable = true;
              b.lastTouch = q.team;
              q.stats.blk++;
              // Caught from behind at full speed
              const chase = Math.hypot(q.vel.x, q.vel.z) > 3.5 && (q.pos.x - s.shooter.pos.x) * s.team.dir < 0;
              this.hud.feedback(chase ? 'CHASE-DOWN BLOCK!' : 'REJECTED!', q.team.isUser ? '#3dff7a' : '#ff3b3b');
              s.shooter.streak = 0; s.shooter.onFire = false;
              if (q.team.human || s.shooter.team.human) { this.slowT = 0.5; this.focus = q; }
              this.emit('block', { player: q, victim: s.shooter });
              sfx.board(); sfx.cheer(0.8);
              this.arena.excitement = Math.min(1, this.arena.excitement + 0.6);
              this.cameraShake = 0.25;
              s.fouled = null; // a clean block is not a foul: no whistle, no free throws
              return;
            }
          }
        }
      }
      // Goaltending: a defender who swats a shot on its way down to the rim gives the shooter the points
      if (s.t >= 0.45 && b.vel.y < 0 && s.kind !== 'ft' && !s.goaltended && !s.made && !this.opts.tutorial && !this.opts.noViolations) {
        const hoopG = this.hoopOf(s.team);
        if (Math.hypot(b.pos.x - hoopG.x, b.pos.z) < 0.7 && b.pos.y > C.RIM_H - 0.12 && b.pos.y < C.RIM_H + 1.0) {
          for (const q of this.other(s.team).players) {
            if (s.gtRoll === undefined) s.gtRoll = Math.random();
            if (!q.team.human && s.gtRoll > 0.15) continue;   // the CPU rarely touches a ball on its way down
            if (q.airborne && Math.hypot(q.pos.x - b.pos.x, q.pos.z - b.pos.z) < 0.8 && q.reach > b.pos.y - 0.15) {
              s.goaltended = true; s.made = true; s.fouled = null;
              this.hud.toast('GOALTENDING', `Basket counts for ${s.team.data.name}`, 1.6);
              this.emit('goaltend', { player: q });
              sfx.whistle();
              break;
            }
          }
        }
      }
      if (s.t >= s.T) {
        if (s.kind === 'ft') { this.resolveFT(s); return; }
        b.pos.copy(s.target);
        if (s.made) { this.scored(s); return; }
        if (s.fouled) { sfx.rim(); this.recordFoul(s.fouled, s.shooter, 'SHOOTING FOUL'); this.startFreeThrows(s.shooter, s.pts); return; }
        b.state = 'loose';
        b.reboundable = true;
        s.shooter.streak = 0;
        { const was = s.shooter.form || 0; s.shooter.form = Math.max(-1, was - 0.22); if (was > -0.8 && s.shooter.form <= -0.8) this.emit('cold', { player: s.shooter }); }
        if (s.shooter.onFire) { s.shooter.onFire = false; this.emit('fireOut', { player: s.shooter }); }
        this.emit('miss', { player: s.shooter, airball: s.airball, pts: s.pts });
        if (!s.airball) {
          this.shotClockFrozen = true;
          sfx.rim();
          if (s.team.isUser) sfx.groan();
          const hoop = this.hoopOf(s.team);
          const out = tmp.set(s.target.x - hoop.x, 0, s.target.z - hoop.z).normalize();
          const back = tmp2.set(s.start.x - hoop.x, 0, s.start.z - hoop.z).normalize();
          const sp = rand(1.5, 3.8);
          b.vel.set(out.x * sp + back.x * 0.8, rand(1.8, 4.2), out.z * sp + back.z * 0.8);
        } else {
          this.hud.feedback('AIRBALL', '#ff3b3b');
          sfx.groan();
        }
        return;
      }
      b.vel.y -= G * dt;
      b.pos.addScaledVector(b.vel, dt);
      return;
    }
    // Loose / free ball physics
    b.vel.y -= G * dt;
    b.pos.addScaledVector(b.vel, dt);
    b.spin *= 0.99;
    if (b.pos.y < BALL_R) {
      b.pos.y = BALL_R;
      if (b.vel.y < -0.8) { sfx.dribble(Math.min(1, -b.vel.y / 6)); b.vel.y = -b.vel.y * 0.72; }
      else b.vel.y = 0;
      b.vel.x *= 0.9; b.vel.z *= 0.9;
    }
    for (const side of [-1, 1]) {
      const bx = C.BOARD_X - BALL_R;
      if (side * b.pos.x > bx && side * (b.pos.x - b.vel.x * dt) <= bx && Math.abs(b.pos.z) < 0.92 && b.pos.y > 2.9 && b.pos.y < 4.0) {
        b.pos.x = side * bx; b.vel.x = -b.vel.x * 0.6; sfx.board();
      }
    }
    // Arena walls
    if (Math.abs(b.pos.x) > C.HALF_L + 3) { b.pos.x = Math.sign(b.pos.x) * (C.HALF_L + 3); b.vel.x *= -0.5; }
    if (Math.abs(b.pos.z) > C.HALF_W + 3) { b.pos.z = Math.sign(b.pos.z) * (C.HALF_W + 3); b.vel.z *= -0.5; }

    if (b.state === 'loose' && this.state === 'live') {
      // Pickups. A diving player reaches further; a rebound with two players on it is a fight that box-outs, rating and timing decide.
      const cands = [];
      for (const p of this.allPlayers) {
        if (p === b.ignore) continue;
        const d = hdist(p.pos, b.pos);
        const reach = p.state === 'dive' ? 1.25 : 0.7;
        if (d < reach && b.pos.y < p.reach + 0.15) cands.push({ p, d });
      }
      if (cands.length) {
        let best = cands[0];
        if (b.reboundable && cands.length > 1 && new Set(cands.map((c) => c.p.team)).size > 1) {
          const score = (c) => c.p.r.reb * 0.5 + (c.p.boxT > 0 ? 16 : 0) + (c.p.airborne ? 10 : 0) - c.d * 12 + (c.p.stumbleT > 0 ? -20 : 0) + Math.random() * 18;
          cands.sort((x, y) => score(y) - score(x));
          best = cands[0];
          const loser = cands.find((c) => c.p.team !== best.p.team);
          if (loser) {
            loser.p.stumbleT = 0.4;
            this.emit('reboundFight', { player: best.p, victim: loser.p, boxed: best.p.boxT > 0 });
            if (best.p.team.isUser && this.ctl(best.p)) this.hud.feedback(best.p.boxT > 0 ? 'BOXED OUT!' : 'WON THE BOARD!', '#3dff7a');
            else if (loser.p.team.isUser && this.ctl(loser.p)) this.hud.feedback('OUT-MUSCLED', '#ff8c1a');
          }
        } else best = cands.sort((x, y) => x.d - y.d)[0];
        const dove = best.p.state === 'dive';
        this.setHolder(best.p);
        if (dove) { best.p.state = 'idle'; best.p.stumbleT = 0.35; this.hud.feedback('DIVE!', best.p.team.isUser ? '#3dff7a' : '#ff8c1a'); this.emit('dive', { player: best.p, got: true }); sfx.cheer(0.5); this.arena.excitement = Math.min(1, this.arena.excitement + 0.35); }
      }
    }
  }

  // ---------- Control: user + AI ----------
  controlPlayers(dt) {
    const off = this.possession, def = this.other(off);
    const b = this.ball;
    const live = this.state === 'live';
    const dead = this.state === 'dead';
    for (const p of this.allPlayers) {
      p.sprinting = false;
      // In a dead ball (out of bounds, after a basket or a foul) a human keeps control of their player and can walk around.
      // Only the man who has to take the ball in is placed by the game.
      const yours = this.ctl(p) && (live || (dead && p !== this.inbounder));
      if (!yours) this.aiControl(p, off, def, dt);
    }
    if (live) {
      for (const t of this.teams) {
        if (t.cp && this.ctl(t.cp)) this.userControl(t.cp, dt);
        if (t.cp2 && t.input2 && this.ctl(t.cp2)) this.userControl(t.cp2, dt);
      }
    } else if (dead) {
      for (const t of this.teams) {
        if (t.cp && t.cp !== this.inbounder && this.ctl(t.cp)) this.userWalk(t.cp);
        if (t.cp2 && t.input2 && t.cp2 !== this.inbounder && this.ctl(t.cp2)) this.userWalk(t.cp2);
      }
    }
    // Loose-ball chasing: closest two from each team chase
    if (live && b.state === 'loose') {
      for (const t of this.teams) {
        const sorted = [...t.players].sort((a, c) => hdist(a.pos, b.pos) - hdist(c.pos, b.pos));
        for (const p of sorted.slice(0, 2)) {
          if (this.ctl(p)) continue;
          const land = tmp.set(b.pos.x + b.vel.x * 0.35, 0, b.pos.z + b.vel.z * 0.35);
          this.moveTo(p, land, true);
          const d = hdist(p.pos, b.pos);
          if (d < 1.4 && b.pos.y > 2.1 && b.pos.y < 3.8 && b.vel.y < 1 && !p.airborne && Math.random() < dt * 8) p.jump(0.6, 0.6);
          // A ball on the floor just out of reach, rolling away or toward the line: lay out for it
          const rolling = b.pos.y < 0.5 && Math.hypot(b.vel.x, b.vel.z) > 1.2;
          const nearLine = Math.abs(b.pos.x) > C.HALF_L - 1.4 || Math.abs(b.pos.z) > C.HALF_W - 1.2;
          if (d > 1.1 && d < 2.6 && b.pos.y < 0.9 && (rolling || nearLine) && Math.random() < dt * 2.2) this.dive(p);
        }
      }
    }
  }

  moveTo(p, target, sprint = false) {
    // AI never intentionally leaves the court (inbounders may stand on the line)
    const mx = C.HALF_L - (p === this.inbounder && this.state === 'dead' ? 0.15 : 0.6);
    const mz = C.HALF_W - (p === this.inbounder && this.state === 'dead' ? 0.15 : 0.6);
    const tx = Math.max(-mx, Math.min(mx, target.x)), tz = Math.max(-mz, Math.min(mz, target.z));
    const dx = tx - p.pos.x, dz = tz - p.pos.z;
    const d = Math.hypot(dx, dz);
    if (d < 0.2) { p.desired.set(0, 0, 0); return d; }
    const k = Math.min(1, d / 1.0);
    p.desired.set(dx / d * k, 0, dz / d * k);
    p.sprinting = sprint && d > 2.5;
    return d;
  }

  // Dead ball: movement only (no shooting, passing or stealing)
  userWalk(p) {
    const input = this.inputOf(p);
    p.desired.set(input.moveX, 0, input.moveY);
    p.sprinting = input.sprint;
    if (p.state === 'idle') p.faceTarget = null;
  }

  userControl(p, dt) {
    const b = this.ball;
    // Screen-relative movement: camera looks toward -z, so screen-right = +x, screen-up = -z
    const input = this.inputOf(p); // this player's controller (local keyboard/pad, or a remote player)
    let mx = input.moveX, mz = input.moveY;
    p.desired.set(mx, 0, mz);
    p.sprinting = input.sprint;
    if (p.state === 'idle') p.faceTarget = null;

    if (b.holder === p) {
      if (input.pressed.shoot) this.startShot(p);
      else if (input.pressed.pass && p.state === 'idle') this.startPass(p, this.pickPassTarget(p, mx, mz), this.intent(p));
      else if (input.pressed.move) this.dribbleMove(p);
    } else if (p.team === this.possession && b.state !== 'loose') {
      // Offense without the ball: call for it / switch
      if (input.pressed.pass && b.holder && b.holder.team === p.team && !this.ctl(b.holder)) this.startPass(b.holder, p);
      if (input.pressed.shoot && !p.airborne) p.jump(0.6, 0.65);
    } else {
      // Defense or loose ball
      if (input.pressed.shoot && !p.airborne) { p.jump(0.65, 0.75); this.emit('defJump', { player: p }); }
      if (input.pressed.pass && b.holder) this.attemptSteal(p);
      else if (input.pressed.pass && b.state === 'loose' && b.pos.y < 1.2 && hdist(p.pos, b.pos) < 3.2) this.dive(p);
      if (input.pressed.move && !(this.opts.strictLock && p.team.lock) && !p.team.duo) {
        const target = b.holder ? b.holder.pos : b.pos;
        const next = this.closestTo(p.team.players, target, p);
        if (next) {
          if (p.team.lock) p.team.lock = next;
          this.setCtl(p.team, next);
          this.emit('switch', { player: next });
        }
      }
      // Face the ball handler while defending
      if (b.holder && b.holder.team !== p.team && hdist(p.pos, b.holder.pos) < 3) p.faceTarget = b.holder.pos;
    }
    void dt;
  }

  // Best place on the arc for a perimeter player to stand right now
  openSpot(p, off) {
    const hoop = this.hoopOf(off), dir = off.dir, R = C.THREE_R + 0.9, h = this.ball.holder;
    let best = null, bs = -1e9;
    const consider = (x, z, bonus) => {
      let dmin = 9;
      for (const q of this.allPlayers) if (q.team !== off) dmin = Math.min(dmin, Math.hypot(q.pos.x - x, q.pos.z - z));
      let s = Math.min(dmin, 4) + bonus;
      for (const q of off.players) if (q !== p) { const d = Math.hypot(q.pos.x - x, q.pos.z - z); if (d < 3.4) s -= (3.4 - d) * 1.6; }
      s -= Math.hypot(p.pos.x - x, p.pos.z - z) * 0.2;
      if (h && h.team === off && h !== p) { const d = Math.hypot(h.pos.x - x, h.pos.z - z); if (d < 3.5) s -= 1.2; else if (d > 5 && d < 11) s += 0.5; }
      if (s > bs) { bs = s; best = new THREE.Vector3(x, 0, z); }
    };
    for (let k = -4; k <= 4; k++) {
      const a = k * 0.36, z = R * Math.sin(a);
      if (Math.abs(z) <= C.HALF_W - 1) consider(hoop.x - dir * R * Math.cos(a), z, 0);
    }
    for (const sg of [-1, 1]) consider(hoop.x - dir * 1.4, sg * (C.CORNER_Z + 0.35), 0.7);   // the corner three: the shortest one
    return best;
  }

  offenseSpot(team, i, p) {
    const dir = team.dir;
    const spots = [
      [7.6, 0], [7.4, 0.95], [7.0, -1.33], [5.0, -0.55], [2.8, 1.18],
    ];
    if (p.cutT > 0) return tmp.set(dir * (C.HOOP_X - 1.4), 0, (p.cutZ || 0));
    let [r, a] = spots[i];
    const tc = team.tac;
    if (i <= 2) r *= 0.92 + tc.threes * 0.2;               // shooters stand deeper when the team hunts threes
    else r *= 1 - (tc.attack - 0.5) * 0.16;                 // bigs set up closer when attacking the rim
    const jitter = Math.sin(this.time * 0.5 + i * 2) * 0.5;
    let z = r * Math.sin(a) + jitter;
    if (i >= 3) z = Math.sign(r * Math.sin(a) || 1) * (Math.abs(r * Math.sin(a)) + Math.abs(jitter)); // bigs hover just outside the lane
    return tmp.set(dir * (C.HOOP_X - r * Math.cos(a)), 0, z);
  }

  aiControl(p, off, def, dt) {
    const b = this.ball;
    if (p.state !== 'idle' && p.state !== 'steal') return; // committed to an action
    p.faceTarget = null;
    const live = this.state === 'live';

    if (!live && this.state === 'dead') {
      if (p === this.inbounder && this.pendingInbound) { this.moveTo(p, this.pendingInbound.spot, true); return; }
    }

    if (p.team === off) {
      if (b.holder === p && live) { this.aiBallHandler(p, dt); return; }
      // Off-ball offense
      p.cutT = Math.max(0, (p.cutT || 0) - dt);
      if (live && p.cutT <= 0 && Math.random() < dt * (0.03 + 0.08 * off.tac.attack) && p.index !== 0) { p.cutT = 1.6; p.cutZ = rand(-1.2, 1.2); }
      let target = this.offenseSpot(off, p.index, p).clone();
      if (off.pnr && off.pnr.screener === p && !off.pnr.rolled) {
        const hd = this.nearestDefender(off.pnr.handler).p;
        if (hd) { const th = tmp2.set(this.hoopOf(off).x - hd.pos.x, 0, -hd.pos.z).normalize(); target.set(hd.pos.x + th.x * 0.85, 0, hd.pos.z + th.z * 0.85); }
      }
      // Pin-down: the screener walls off the shooter's man; the shooter dips toward the baseline, then curls up to the wing
      const pin = off.pin;
      if (live && pin && (pin.screener === p || pin.shooter === p) && !pin.passed) {
        const sd = this.other(off).players[pin.shooter.index];
        if (pin.screener === p && sd) {
          const hx = this.hoopOf(off).x;
          target.set(sd.pos.x + Math.sign(hx - sd.pos.x) * 0.7, 0, sd.pos.z + (pin.side * 0.4));
          this.moveTo(p, target, true);
          return;
        }
        if (pin.shooter === p) {
          if (pin.t < 0.9) target.set(off.dir * (C.HOOP_X - 2.2), 0, pin.side * 5.2);   // set up his man low
          else target.copy(pin.spot);                                                   // and sprint off the screen
          this.moveTo(p, target, pin.t >= 0.9);
          return;
        }
      }
      // Perimeter players do not stand on a painted spot: they drift to open space, away from defenders and teammates,
      // and give the ball handler an outlet (corners are favoured)
      if (live && p.index <= 2 && p.cutT <= 0 && !this.passive() && !(off.pnr && off.pnr.screener === p)) {
        p.spotT = (p.spotT || 0) - dt;
        if (p.spotT <= 0 || !p.spot) { p.spotT = 0.8 + Math.random() * 0.7; p.spot = this.openSpot(p, off); }
        if (p.spot) target.copy(p.spot);
      }
      // Fast break: wings sprint the lanes ahead of the ball, the big man trails, the rest fill the middle
      if (live && this.transitionT > 0 && b.holder && b.holder.team === off && b.holder !== p && !this.passive()) {
        const bx = b.holder.pos.x * off.dir;
        const lead = Math.min(C.HOOP_X - 4, bx + 8);
        const z = [0, 5.2, -5.2, 1.8, 0][p.index] ?? 0;
        target.set(off.dir * (p.index === 4 ? Math.min(C.HOOP_X - 5, bx + 2) : lead), 0, z);
        this.moveTo(p, target, true);
        return;
      }
      // Never camp in the lane: step out before the three-second call
      if ((p.paintT || 0) > 1.7) { p.cutT = 0; target.set(target.x - off.dir * 1.2, 0, (p.pos.z >= 0 ? 1 : -1) * 3.3); }
      // Crash the boards on a shot
      if (b.state === 'shot' && p.index >= 5 - (1 + Math.round(off.tac.glass * 3))) target.set(off.dir * (C.HOOP_X - 1.8), 0, (p.index % 2 ? -1.2 : 1.2) * (0.7 + (p.index % 3) * 0.35));
      this.moveTo(p, target, hdist(p.pos, target) > 5);
      return;
    }
    // Defense
    let man = off.players[p.index] || off.players[p.index % off.players.length]; // extra defenders double-team
    if (!man) { p.desired.set(0, 0, 0); return; }
    // after a switch, the two defenders have traded men for a few seconds
    const sw = p.team.switch;
    if (sw && this.time < sw.until) { if (sw.a === p) man = off.players[sw.b.index] || man; else if (sw.b === p) man = off.players[sw.a.index] || man; } else if (sw) p.team.switch = null;
    // the trap: the helper leaves his man and runs at the ball, on the side away from the first defender
    const trap = p.team.trap;
    if (trap && trap.who === p && trap.target === b.holder && live) {
      const h = trap.target, d1 = this.nearestDefender(h).p;
      const away = d1 && d1 !== p ? tmp2.set(h.pos.x - d1.pos.x, 0, h.pos.z - d1.pos.z) : tmp2.set(0, 0, 1);
      const side = tmp.set(-away.z, 0, away.x).normalize();
      if (side.dot(tmp3.set(p.pos.x - h.pos.x, 0, p.pos.z - h.pos.z)) < 0) side.negate();
      const t = tmp.set(h.pos.x + side.x * 0.95, 0, h.pos.z + side.z * 0.95);
      this.moveTo(p, t, true);
      p.faceTarget = h.pos;
      if (hdist(p.pos, h.pos) < 1.3 && h.state === 'idle' && Math.random() < 0.012 * this.diff.aiSteal) this.attemptSteal(p);
      return;
    }
    const hoop = this.hoopOf(off);
    const toHoop = tmp2.set(hoop.x - man.pos.x, 0, -man.pos.z);
    const dh = toHoop.length();
    toHoop.normalize();
    const onBall = b.holder === man;
    const tut = this.passive() && !p.team.human;
    const dtc = p.team.tac;
    let gap = onBall ? 1.35 - dtc.pressure * 0.55 + (1 - this.diff.aiDef) * 0.8 : (1.5 + Math.min(2.2, hdist(man.pos, b.pos) / 5)) * (1.3 - dtc.line * 0.6);
    if (tut) gap += 1.4;
    if (b.state === 'shot' && !tut) gap = Math.min(gap, 0.85);   // shot in the air: box out, keep your man behind you
    gap = Math.min(gap, Math.max(0.5, dh - 0.6));
    if (p.team.human) gap = onBall ? 1.1 : gap; // teammates of a human play solid D
    const target = tmp.set(man.pos.x + toHoop.x * gap, 0, man.pos.z + toHoop.z * gap);
    // Help defense: if ball handler is driving into the paint, the nearest helper steps in
    if (b.holder && b.holder !== man && b.holder.team === off && hdist(b.holder.pos, hoop) < 3.5 + (1 - dtc.line) * 2 && p.index >= 3 - Math.round((1 - dtc.line) * 2)) {
      target.lerp(tmp2.set(b.holder.pos.x + (hoop.x - b.holder.pos.x) * 0.4, 0, b.holder.pos.z * 0.6), 0.45 + (1 - dtc.line) * 0.35);
    }
    // Reaction lag: blend toward the target
    p.defTarget = p.defTarget || target.clone();
    p.defTarget.lerp(target, Math.min(1, dt / Math.max(0.05, this.diff.react / (1 + p.team.skill * 0.12))));
    this.moveTo(p, p.defTarget, hdist(p.pos, p.defTarget) > 3);
    if ((p.screenedT || 0) > 0) p.desired.multiplyScalar(0.35);   // stuck behind a screen
    if (hdist(p.pos, man.pos) < 3) p.faceTarget = man.pos;

    if (!live || this.passive()) return;
    // Late and behind: foul on purpose to stop the clock
    if (!p.team.human && !this.opts.noFouls && this.period >= 4 && this.gameClock < 40 && this.gameClock > 3 && p.team.score < off.score && off.score - p.team.score <= 10 &&
        onBall && man.state === 'idle' && !p.airborne && hdist(p.pos, man.pos) < 1.25 && this.time - (this.lastIntFoul || -9) > 2.5) {
      this.lastIntFoul = this.time;
      this.nonShootingFoul(p, man, 'INTENTIONAL FOUL');
      return;
    }
    // Contest shots
    const shooter = b.holder && b.holder.team === off && b.holder.state !== 'idle' ? b.holder : null;
    if (shooter && !p.airborne && hdist(p.pos, shooter.pos) < 2.3 && shooter.actionT > this.diff.react * 0.7) {
      p.desired.set(shooter.pos.x - p.pos.x, 0, shooter.pos.z - p.pos.z).normalize();
      if (Math.random() < (p.team.human ? 0.55 : this.diff.aiDef * 0.8 * (1 + p.team.skill * 0.1)) * (0.8 + dtc.pressure * 0.4)) p.jump(0.65, 0.55 + p.r.block / 300);
      else p.jump(0.4, 0.2);
    }
    // Steal attempts
    if (onBall && man.state === 'idle' && hdist(p.pos, man.pos) < 1.3 && Math.random() < dt * 0.1 * (p.team.human ? 0.5 : this.diff.aiSteal) * (0.4 + dtc.pressure * 1.2) * (1 + p.team.skill * 0.1)) {
      this.attemptSteal(p);
    }
  }

  aiBallHandler(p, dt) {
    const off = p.team;
    const hoop = this.hoopOf(off);
    const dir = off.dir;
    p.holdT = (p.holdT || 0) + dt;
    p.decT = (p.decT || 0) - dt;
    const dHoop = Math.hypot(p.pos.x - hoop.x, p.pos.z);
    const backcourt = p.pos.x * dir < 0.5;
    const tc = off.tac, sk = off.skill;

    if (this.opts.tutorial && !p.team.human) {
      // Tutorial: CPU just dribbles around the top of the key
      if (!p.aiTarget || p.decT <= 0 || hdist(p.pos, p.aiTarget) < 0.5) {
        p.decT = rand(1.5, 2.5);
        p.aiTarget = new THREE.Vector3(dir * (C.HOOP_X - rand(6.5, 8)), 0, rand(-3, 3));
      }
      this.moveTo(p, p.aiTarget, false);
      p.desired.multiplyScalar(0.45);
      return;
    }
    if (p.driveT > 0) {
      p.driveT -= dt;
      this.moveTo(p, tmp.set(hoop.x - dir * 0.8, 0, p.pos.z * 0.3), true);
      if (dHoop < 2.3) { p.driveT = 0; this.startShot(p); }
      return;
    }
    // Fast break: right after a steal or defensive rebound, if the defense is not back yet, push it up the floor.
    // Throw ahead to a runner who has a step on his man, or go and finish it yourself.
    if (this.transitionT > 0 && p.holdT < 4 && dHoop > 6 && this.state === 'live' && !this.passive()) {
      const ahead = this.allPlayers.filter((q) => q.team !== off && (q.pos.x - p.pos.x) * dir > 1 && Math.abs(q.pos.z) < 7).length;
      if (ahead <= 3) {
        if (!this.fastEmitted && ahead <= 2) { this.fastEmitted = true; this.emit('fastBreak', { team: off, player: p }); }
        if (p.holdT > 0.3 && !p.fbPassed) {
          const runner = off.players.find((q) => q !== p && (q.pos.x - p.pos.x) * dir > 4 && this.nearestDefender(q).d > 2.2 && !this.passLaneBlocked(p, q));
          if (runner && Math.random() < 0.5 + tc.passing * 0.3) { p.fbPassed = true; this.startPass(p, runner); return; }
        }
        if (ahead <= 2) {
          this.moveTo(p, tmp.set(hoop.x - dir * 4.5, 0, p.pos.z * 0.4), true);
          if (dHoop < 8 && Math.random() < 0.9) p.driveT = 1.6;
          return;
        }
      }
    }
    if (!p.aiTarget || p.decT <= 0) {
      p.decT = rand(0.45, 0.8) * (1.25 - tc.pace * 0.5);
      if (backcourt && this.gameClock < 1.4 && dHoop < 26) { this.startShot(p); return; } // end-of-quarter heave
      if (backcourt) {
        p.aiTarget = new THREE.Vector3(dir * 5, 0, rand(-2, 2));
        if (p.index !== 0 && p.holdT > 0.5) {
          const pg = off.players[0];
          if (this.nearestDefender(pg).d > 1.5 && !this.passLaneBlocked(p, pg) && Math.random() < 0.6) { this.startPass(p, pg); return; }
        }
      } else {
        if ((p.paintT || 0) > 2.0) { this.startShot(p); return; }  // don't hold the ball in the lane
        if (!off.pnr && p.holdT > 0.7 && dHoop > 5.5 && this.nearestDefender(p).d < 2.4 && Math.random() < 0.06 && this.startPnr(off, p)) return;
        if (!off.pin && !off.pnr && p.holdT > 0.5 && dHoop > 6 && Math.random() < 0.05 && this.startPin(off, p)) return;
        // Trapped by two defenders: get rid of it to whoever is open (the helper's man)
        const close = this.allPlayers.filter((q) => q.team !== off && hdist(q.pos, p.pos) < 2.2).length;
        if (close >= 2 && p.holdT > 0.35) {
          const outlet = off.players.filter((q) => q !== p && !this.passLaneBlocked(p, q)).sort((a, b) => this.nearestDefender(b).d - this.nearestDefender(a).d)[0];
          if (outlet && this.nearestDefender(outlet).d > 1.6 && Math.random() < 0.35 + p.r.pass / 250) { this.startPass(p, outlet); return; }
        }
        // Coming off the pin-down with the ball: shoot it in rhythm if open
        if (p.catchShoot && this.time < p.catchShoot && this.nearestDefender(p).d > 1.3 && this.shotChance(p).three) { p.catchShoot = 0; this.startShot(p); return; }
        if (this.nearestDefender(p).d < 1.6 && dHoop > 4 && p.pumpT <= 0 && Math.random() < 0.035 && p.r.handle > 70) { this.pumpFake(p); return; }
        const me = this.shotChance(p);
        // Clock sense: always get a shot up before the quarter ends, and run the clock when protecting a late lead
        if (this.gameClock < 2.6 && this.gameClock > 0 && p.holdT > 0.15) { this.startShot(p); return; }
        const lead = off.score - this.other(off).score;
        const burn = this.period >= 4 && this.gameClock < 45 && lead > 0 && lead <= 10 && this.shotClock > 7;
        const ev = me.p * (me.three ? 3 * (0.7 + tc.threes * 0.6) : 2 * (1.08 - tc.threes * 0.16));
        const open = this.nearestDefender(p).d;
        if (this.shotClock < 2.5 + Math.random()) { this.startShot(p); return; }
        if (dHoop < 2.3) { this.startShot(p); return; }
        if (open > 1.7 && ev > 0.9 + sk * 0.06 - (tc.pace - 0.5) * 0.2 && p.holdT > 0.5 && !burn && Math.random() < 0.55) { this.startShot(p); return; }
        // A teammate cutting to the rim, open: throw it up to him
        const cutter = off.players.find((q) => q !== p && (q.cutT || 0) > 0.3 && q.r.dunk >= 70 && Math.hypot(q.pos.x - hoop.x, q.pos.z) < 3 && this.nearestDefender(q).d > 0.9);
        if (cutter && dHoop > 4 && !this.passLaneBlocked(p, cutter) && Math.random() < 0.18) { this.startPass(p, cutter); return; }
        // Lane to the rim?
        const laneOpen = this.allPlayers.every((q) => {
          if (q.team === off) return true;
          const ax = hoop.x - p.pos.x, az = -p.pos.z;
          const len = Math.hypot(ax, az);
          const t = ((q.pos.x - p.pos.x) * ax + (q.pos.z - p.pos.z) * az) / (len * len);
          if (t < 0 || t > 1) return true;
          const px = p.pos.x + ax * t, pz = p.pos.z + az * t;
          return Math.hypot(q.pos.x - px, q.pos.z - pz) > 1.1;
        });
        if (laneOpen && dHoop < 9 && !burn && Math.random() < 0.5 + p.r.inside / 300 + (tc.attack - 0.5) * 0.7) { p.driveT = 1.6; return; }
        // Dribble move to shake a tight defender
        if (open < 1.3 && Math.random() < 0.18 + p.r.handle / 500) this.dribbleMove(p);
        // Pass to a better option
        let bestMate = null, bestEv = ev;
        for (const q of off.players) {
          if (q === p) continue;
          if (this.passLaneBlocked(p, q)) continue;   // don't throw it into a defender
          const c = this.shotChance(q);
          const qev = c.p * (c.three ? 3 * (0.7 + tc.threes * 0.6) : 2) * (this.nearestDefender(q).d > 1.8 ? 1.15 : 0.85);
          if (qev > bestEv) { bestEv = qev; bestMate = q; }
        }
        // Move the ball with a purpose: only after holding it a moment, and only to a clearly better look
        const sinceCatch = this.time - this.ball.lastPassTime;
        if (bestMate && p.holdT > 1.1 * (1.5 - tc.passing) && sinceCatch > 1.4 * (1.4 - tc.passing * 0.8) && (bestEv > ev + 0.25 - (tc.passing - 0.5) * 0.4 || p.holdT > 3.5 * (1.4 - tc.passing * 0.8)) && Math.random() < 0.4 + p.r.pass / 400 + (tc.passing - 0.5) * 0.5 + sk * 0.04) { this.startPass(p, bestMate); return; }
        if (p.holdT > 5 && open > 1.2) { this.startShot(p); return; }
        const spot = this.offenseSpot(off, p.index, p);
        p.aiTarget = new THREE.Vector3(spot.x + rand(-1.2, 1.2), 0, spot.z + rand(-1.2, 1.2));
      }
    }
    if (p.aiTarget) this.moveTo(p, p.aiTarget, backcourt);
  }

  // ---------- Info for HUD ----------
  clockText() {
    if (this.opts.street) return `TO ${this.opts.street.to}`;
    const s = Math.max(0, this.gameClock);
    if (s < 60) return s.toFixed(1);
    const m = Math.floor(s / 60), sec = Math.floor(s % 60);
    return `${m}:${String(sec).padStart(2, '0')}`;
  }

  dispose() {
    for (const t of this.teams) for (const p of [...(t.full || t.players), ...t.bench]) this.scene.remove(p.root);
    if (this.ball.ring) this.scene.remove(this.ball.ring);
    if (this.ballMark) this.scene.remove(this.ballMark);
    this.scene.remove(this.ball.mesh);
    if (this.officials) this.officials.dispose();
    if (this.benchProps) this.scene.remove(this.benchProps);
  }
}
