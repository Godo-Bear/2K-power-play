// A round of golf on screen: the hole flyover, each player's turn (the caddie's plan as the starting aim, then aiming,
// the club, shape and spin, and the three-press swing meter; putting with the green read), the computer golfers playing
// their shots, the ball's flight with its tracer and the cameras that follow it, the result of every shot, the scorecard
// after each hole and the pause menu. The rules and the physics are the shared sim (sim/round.js), so a round here plays
// exactly like the same round online.
import * as THREE from 'three';
import { Round, scoreName, toParText } from './sim/round.js';
import { S, S_NAME, YD, FT } from './sim/course.js';
import { simulate } from './sim/ball.js';
import { FULL, clubById, swing, putt, clubCarry } from './sim/clubs.js';
import { suggest, cpuInput, aimClub } from './sim/cpu.js';
import { rng, hash32, clamp } from './sim/rng.js';
import { GolfView } from './view.js';
import { makeGolfer, disposeGolfer, setClub, startSwing, animateGolfer, addressSpot, showGolfer } from './golfer.js';
import { GolfHud, fmtDist, yds } from './hud.js';
import { sfx } from '../audio.js';
import { loadBindings, actionOfKey, controlsTable, keyName } from './controls.js';
import { mouseKeys } from '../mousebind.js';

const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
const CLUB_NAME = { D: 'Driver', '3W': '3 Wood', '5W': '5 Wood', '4H': '4 Hybrid', '5i': '5 Iron', '6i': '6 Iron', '7i': '7 Iron', '8i': '8 Iron', '9i': '9 Iron', PW: 'Pitching W', GW: 'Gap Wedge', SW: 'Sand Wedge', LW: 'Lob Wedge', P: 'Putter' };
const PUTT_SCALES = [3, 6, 10, 15, 22, 32];                  // the putting meter's full length, metres
const METER_T = { amateur: 1.4, pro: 1.08, legend: 0.86 };   // seconds for the meter to fill
const ZONE = { amateur: 0.075, pro: 0.052, legend: 0.036 };  // the strike window's half width
const HOLD_T = { amateur: 1.45, pro: 1.2, legend: 1.0 };     // the hold swing: seconds to wind up to 100%
const HOLD_ERR = { amateur: 0.09, pro: 0.15, legend: 0.21 };  // the hold swing: how much a shot strays
const teeHeight = (club) => (club === 'D' ? 0.035 : club === '3W' || club === '5W' ? 0.015 : 0.005);
const angDiff = (a, b) => { let d = a - b; while (d > Math.PI) d -= 2 * Math.PI; while (d < -Math.PI) d += 2 * Math.PI; return d; };

export class GolfRunner {
  // env: { renderer, envTex, lite, shadows }
  // cfg: { course, holes, players: [{ id, name, flag, human, attr, look, outfit }], day, seed, windScale, stimp, format,
  //        assist: 'full' | 'partial' | 'pro', diff: 'amateur' | 'pro' | 'legend', gallery, title, loopHole,
  //        board(Rd) -> leaderboard rows, onHole(k, Rd), onEnd(result, Rd), onQuit(), quitText }
  constructor(env, cfg) {
    this.env = env; this.cfg = cfg;
    this.assist = cfg.assist || 'full';
    this.diff = cfg.diff || 'pro';
    // the swing: 'hold' (hold the button to wind up, let go at the gold line) or 'classic' (the three-press meter)
    this.swingStyle = cfg.swing || 'hold';
    // the shot camera: 'follow' rides behind the ball all the way down; 'tv' waits for it at the landing
    this.camStyle = cfg.camStyle || 'follow';
    this.shotsTaken = 0;
    this.Rd = new Round({ course: cfg.course, holes: cfg.holes, players: cfg.players, day: cfg.day ?? 0, seed: cfg.seed ?? 1, windScale: cfg.windScale ?? 1, stimp: cfg.stimp, firm: cfg.firm, format: cfg.format || 'stroke' });
    this.view = new GolfView({ renderer: env.renderer, envTex: env.envTex, lite: env.lite, shadows: env.shadows });
    this.view.resize(innerWidth, innerHeight);
    this.hud = new GolfHud();
    this.hud.onAct = (a, el) => this.act(a, el);
    // a click or tap on the scorecard closes it (or, at the end of a hole, carries on)
    this.hud.$('.g-card').addEventListener('click', () => { if (this.cardOpen && !this.paused) this.act('card'); });
    this.golfers = cfg.players.map((p, i) => {
      const G = makeGolfer(this.view.scene, { rec: p.look || {}, outfit: p.outfit || {}, idx: i, user: p.human });
      showGolfer(G, false);
      return G;
    });
    this.rnd = rng(hash32('runner', cfg.seed ?? 1));
    this.phase = 'init'; this.t = 0;
    this.cam = { pos: V(0, 30, 40), look: V(0, 0, -100), fov: 50, mode: 'aim' };
    this.ballPos = V(); this.ballStart = V();
    this.keys = new Set();
    this.pad = { prev: [], x: 0 };
    this.paused = false;
    this.cardOpen = false;
    this.viewMode = 0;                        // 0 behind the ball, 1 the target, 2 (on the green) from the hole
    this.touchy = matchMedia('(pointer: coarse)').matches;
    this.hud.touch(this.touchy);
    this.drag = null;
    this.birdT = 4;
    this.groundFn = (x, z) => (this.Rd.H ? this.Rd.H.height(x, z) : 0);
    // online: { send(msg) } — the server plays every shot; the players here marked local swing from this screen
    this.net = cfg.net || null;
    this.netQ = []; this.netSeq = 0;
    this.bindInput();
  }

  // ---------------- input ----------------
  bindInput() {
    this.bind = loadBindings();
    const MAP = { swing: 'swingDown', clubUp: 'clubUp', clubDown: 'clubDown', draw: 'draw', fade: 'fade', lowspin: 'lowspin', backspin: 'backspin', view: 'view', grid: 'grid', card: 'card', cancel: 'cancel' };
    this.onKeyDown = (e) => {
      if (this.disposed || (this.ctl && this.ctl.capturing())) return;
      if (e.target && /INPUT|SELECT|TEXTAREA/.test(e.target.tagName)) return;
      const k = e.code;
      const a = actionOfKey(this.bind, k);
      if (a || ['Space', 'Tab', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(k)) e.preventDefault();
      if (e.repeat) return;
      this.keys.add(k);
      if (k === 'Escape' || k === 'KeyP') { if (this.ctlOpen) return this.closeControls(); return this.act(this.paused ? 'resume' : 'pause'); }
      if (this.paused) return;
      if (a === 'card') return this.act('card');
      if (this.cardOpen && this.phase !== 'holeEnd') { this.act('card'); return; }
      if (a && MAP[a]) this.act(MAP[a]);
    };
    this.onKeyUp = (e) => {
      this.keys.delete(e.code);
      if (this.disposed || (this.ctl && this.ctl.capturing())) return;
      if (actionOfKey(this.bind, e.code) === 'swing') this.act('swingUp');
    };
    // dragging across the screen turns the aim
    const cv = this.env.renderer.domElement;
    // (a mouse button that is set to a control does that instead of dragging)
    this.onDown = (e) => { if (e.pointerType === 'mouse' && this.mouseBound(`Mouse${e.button}`)) return; if (this.phase === 'aim') this.drag = { x: e.clientX, id: e.pointerId }; };
    this.onMove = (e) => {
      if (!this.drag || e.pointerId !== this.drag.id || this.phase !== 'aim') return;
      const dx = e.clientX - this.drag.x;
      this.drag.x = e.clientX;
      this.turnAim(dx * (this.aim && this.aim.putt ? 0.0011 : 0.0032));
    };
    this.onUp = (e) => { if (this.drag && e.pointerId === this.drag.id) this.drag = null; };
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    this.onBlur = () => this.dropHold();
    window.addEventListener('blur', this.onBlur);
    // mouse buttons and the wheel on the course work like the keys they are set to (on the Controls page)
    const fake = (code) => ({ code, target: null, repeat: false, preventDefault() {} });
    this.offMouse = mouseKeys((c) => this.mouseBound(c), (c) => this.onKeyDown(fake(c)), (c) => this.onKeyUp(fake(c)));
    cv.addEventListener('pointerdown', this.onDown);
    window.addEventListener('pointermove', this.onMove);
    window.addEventListener('pointerup', this.onUp);
    this.onResize = () => this.view.resize(innerWidth, innerHeight);
    window.addEventListener('resize', this.onResize);
  }
  pollPad(dt) {
    const g = (navigator.getGamepads ? [...navigator.getGamepads()] : []).find((p) => p && p.connected);
    if (!g) return;
    const b = g.buttons.map((x) => x.pressed), prev = this.pad.prev;
    const hit = (i) => i != null && i >= 0 && b[i] && !prev[i];
    const P = this.bind.pad;
    this.pad.prev = b;
    this.pad.held = b; this.pad.axes = [g.axes[0] || 0, g.axes[1] || 0];
    this.usingPad = this.usingPad || b.some(Boolean) || Math.abs(g.axes[0]) > 0.3;
    if (this.ctl && this.ctl.capturing()) return;
    if (hit(9)) { if (this.ctlOpen) { this.closeControls(); return; } this.act(this.paused ? 'resume' : 'pause'); return; }
    if (this.paused) { if (hit(1)) { if (this.ctlOpen) this.closeControls(); else this.act('resume'); } if (hit(0)) { const f = document.activeElement; if (f && f.closest && f.closest('.g-pause')) f.click(); } return; }
    if (hit(P.card)) this.act('card');
    if (this.cardOpen && this.phase !== 'holeEnd' && (hit(0) || hit(1))) { this.act('card'); return; }
    if (hit(P.swing)) this.act('swingDown');
    if (P.swing != null && P.swing >= 0 && !b[P.swing] && prev[P.swing]) this.act('swingUp');
    if (hit(P.cancel)) this.act('cancel');
    if (hit(P.clubUp) || (P.clubUp !== 12 && hit(12) && !Object.values(P).includes(12))) this.act('clubUp');
    if (hit(P.clubDown) || (hit(13) && !Object.values(P).includes(13))) this.act('clubDown');
    // X and Y cycle the shape and spin unless they've been given other jobs
    if (hit(P.draw)) this.act(P.fade < 0 ? 'shape' : 'draw');
    if (hit(P.fade)) this.act('fade');
    if (hit(P.lowspin)) this.act(P.backspin < 0 ? 'spin' : 'lowspin');
    if (hit(P.backspin)) this.act('backspin');
    if (hit(P.view)) this.act('view');
    if (hit(P.grid)) this.act('grid');
    // the stick turns the aim, the d-pad nudges it; the fine button makes it fine
    const fine = P.fine >= 0 && b[P.fine] ? 0.25 : 1;
    let x = Math.abs(g.axes[0]) > 0.15 ? g.axes[0] : 0;
    if (P.aimLeft >= 0 && b[P.aimLeft]) x = -0.18; else if (P.aimRight >= 0 && b[P.aimRight]) x = 0.18;
    if (x && this.phase === 'aim') this.turnAim(x * Math.abs(x) * dt * (this.aim.putt ? 0.16 : 0.5) * fine);
  }
  keyAim(dt) {
    if (this.phase !== 'aim' || this.paused) return;
    const K = this.bind.keys, held = (a) => K[a].some((c) => c && this.keys.has(c));
    const l = held('aimLeft'), r = held('aimRight');
    this.fine = held('fine');
    if (l === r) { this.aimHold = 0; return; }
    this.aimHold = (this.aimHold || 0) + dt;
    const rate = (this.aim.putt ? 0.1 : 0.32) * (this.fine ? 0.22 : 1) * Math.min(1, 0.35 + this.aimHold * 1.2);
    this.turnAim((r ? 1 : -1) * rate * dt);
  }
  act(a) {
    if (this.disposed) return;
    switch (a) {
      case 'pause': if (this.phase !== 'done') this.setPause(true); return;
      case 'resume': this.setPause(false); return;
      case 'quit': this.setPause(false); this.finish(true); return;
      case 'card': this.cardOpen = !this.cardOpen; this.hud.card(this.Rd, this.cardOpen, this.cfg.title, this.cardHint()); sfx.menu(); if (this.phase === 'holeEnd' && !this.cardOpen) this.t = 99; return;
      case 'pauseCard': this.setPause(false); this.cardOpen = true; this.hud.card(this.Rd, true, this.cfg.title, this.cardHint()); return;
      case 'controls': this.openControls(); return;
      default: break;
    }
    if (this.paused) return;
    if (this.phase === 'intro' && (a === 'swingDown' || a === 'cancel')) { this.t = 99; return; }
    if (this.phase === 'holeEnd' && (a === 'swingDown' || a === 'cancel')) { this.t = 99; return; }
    if ((this.phase === 'flight' || this.phase === 'result') && a === 'swingDown' && this.shot && this.shot.skippable) { this.skipShot(); return; }
    if (this.phase === 'meter' && this.meter && this.meter.style === 'hold') {
      if (a === 'swingUp') this.holdRelease();
      else if (a === 'cancel') { this.meter = null; this.phase = 'aim'; this.hud.meter(this.meterView()); }
      return;
    }
    if (a === 'swingUp') return;
    if (this.phase === 'meter') {
      if (a === 'swingDown') this.meterPress();
      else if (a === 'cancel' && this.meter.phase === 'up') { this.meter = null; this.phase = 'aim'; this.hud.meter(this.meterView()); }
      return;
    }
    if (this.phase !== 'aim') return;
    const A = this.aim;
    switch (a) {
      case 'swingDown': this.startMeter(); break;
      case 'clubUp': this.changeClub(-1); break;
      case 'clubDown': this.changeClub(1); break;
      case 'draw': if (!A.putt) { A.shape = A.shape === -1 ? 0 : -1; this.aimChanged(true); sfx.menu(); } break;
      case 'fade': if (!A.putt) { A.shape = A.shape === 1 ? 0 : 1; this.aimChanged(true); sfx.menu(); } break;
      case 'shape': if (!A.putt) { A.shape = A.shape === 0 ? -1 : A.shape === -1 ? 1 : 0; this.aimChanged(true); sfx.menu(); } break;
      case 'lowspin': if (!A.putt) { A.spin = A.spin === -1 ? 0 : -1; this.aimChanged(true); sfx.menu(); } break;
      case 'backspin': if (!A.putt) { A.spin = A.spin === 1 ? 0 : 1; this.aimChanged(true); sfx.menu(); } break;
      case 'spin': if (!A.putt) { A.spin = A.spin === 0 ? 1 : A.spin === 1 ? -1 : 0; this.aimChanged(true); sfx.menu(); } break;
      case 'view': this.viewMode = (this.viewMode + 1) % (A.putt ? 3 : 2); sfx.menu(); break;
      case 'grid': this.gridOn = !this.gridOn; this.view.showGreenGrid(this.gridOn); break;
      default: break;
    }
  }
  // is this mouse button or wheel turn set to one of the controls?
  mouseBound(code) { return !!actionOfKey(this.bind, code); }
  // a hold swing that loses its button (the game paused, or the window lost focus) is called off, not left to overswing
  dropHold() {
    if (this.phase === 'meter' && this.meter && this.meter.style === 'hold') { this.meter = null; this.phase = 'aim'; this.hud.meter(this.meterView()); }
    this.keys.clear();
  }
  setPause(on) {
    if (on === this.paused) return;
    if (on) this.dropHold();
    this.paused = on;
    this.hud.pause(on, [
      { act: 'resume', label: 'Resume' },
      { act: 'pauseCard', label: 'Scorecard' },
      { act: 'controls', label: 'Controls' },
      { act: 'quit', label: this.cfg.quitText || 'Quit round' },
    ]);
  }

  // the controls, changed from the pause menu
  openControls() {
    const box = this.hud.$('.g-pause');
    if (!box) return;
    this.ctlOpen = true;
    box.classList.add('ctl');
    box.innerHTML = `<div class="g-pbox g-ctlbox"><h2>Controls</h2><div class="g-ctlwrap"></div><div class="soc-row end"><button type="button" class="soc-btn primary" data-ctldone>Done</button></div></div>`;
    this.ctl = controlsTable(box.querySelector('.g-ctlwrap'));
    box.querySelector('[data-ctldone]').addEventListener('click', (e) => { e.stopPropagation(); this.closeControls(); });
    box.querySelector('[data-ctldone]').focus({ preventScroll: true });
  }
  closeControls() {
    if (!this.ctlOpen) return;
    this.ctlOpen = false;
    if (this.ctl) { this.ctl.dispose(); this.ctl = null; }
    this.bind = loadBindings();
    const box = this.hud.$('.g-pause');
    box.classList.remove('ctl');
    box.innerHTML = '<div class="g-pbox"><h2>Paused</h2><div class="g-pbtns"></div></div>';
    this.paused = false; this.setPause(true);
    this.hud.help(this.phase === 'aim' ? this.helpText() : '');
  }

  // ---------------- the flow ----------------
  start() {
    this.hud.show(true);
    sfx.crowdLevel && sfx.crowdLevel(-0.35);
    this.loadHole(0);
  }
  loadHole(k) {
    this.phase = 'loading'; this.t = 0;
    const n = this.Rd.holes[k], c = this.cfg.course;
    this.hud.loading(true, c.name, `Hole ${n + 1}`, `Par ${c.par[n]}`);
    this.hud.mode('intro');
    this.hud.meter(null);
    this.cardOpen = false; this.hud.card(this.Rd, false);
    // let the loading card paint before the heavy build
    setTimeout(() => {
      if (this.disposed) return;
      const H = this.Rd.startHole(k);
      // a challenge can start the balls somewhere other than the tee
      if (this.cfg.setup) this.cfg.setup(this.Rd, H);
      this.view.loadHole(H, { pin: this.Rd.pin, wind: this.Rd.wind, gallery: this.cfg.gallery ?? 0, teeX: this.Rd.teeSpot().x, teeZ: this.Rd.teeSpot().z });
      this.hud.mapHole(H);
      this.hud.setHole(n + 1, H.par, Math.round(H.yards || H.length * YD), c);
      this.hud.loading(false);
      this.startIntro();
    }, 40);
  }
  startIntro() {
    const H = this.Rd.H;
    this.phase = 'intro'; this.t = 0;
    this.introDur = this.cfg.shortIntro ? 2.2 : 3 + Math.min(3.2, H.length / 160);
    if (H.tip && !this.cfg.shortIntro) this.introDur += 1;
    this.hud.banner(H.name ? `Hole ${this.Rd.holeNo + 1} · ${H.name}` : `Hole ${this.Rd.holeNo + 1}`, `Par ${H.par} · ${Math.round(H.length * YD)} yds · ${this.cfg.course.name}`, 'hole', this.introDur - 0.4, H.tip || '');
    this.hud.help(this.usingPad ? 'Ⓐ skip' : this.touchy ? 'Tap to skip' : 'Space to skip');
    this.view.flagVisible(true);
    for (const G of this.golfers) showGolfer(G, false);
    this.view.setBall(0, -100, 0, false);
    this.cam.mode = 'intro';
  }
  nextTurn() {
    this.view.clearTracer();
    this.view.setBallGlow(false);
    this.view.setBallRing(false);
    const p = this.Rd.next();
    if (!p) { this.holeEnd(); return; }
    this.setupShot(p);
  }
  setupShot(p) {
    const Rd = this.Rd, H = Rd.H, b = p.ball;
    this.cur = p; this.curG = this.golfers[p.i];
    this.shot = null;
    for (const G of this.golfers) showGolfer(G, G === this.curG);
    const onGreen = b.surf === S.green;
    // the caddie's read of the shot (the computer golfers play from the same plan)
    const local = p.human && (!this.net || p.local);
    const plan = p.human ? suggest(Rd, p) : null;
    this.plan = plan;
    const A = { putt: false, club: '7i', heading: 0, shape: 0, spin: 0, power: 1, tick: null, scale: 10, target: null };
    if (local) {
      if (plan.putt) {
        A.putt = true; A.club = 'P';
        A.heading = this.assist === 'full' ? plan.heading : Math.atan2(Rd.pin.x - b.x, -(Rd.pin.z - b.z));
        A.read = plan;
        A.scale = PUTT_SCALES.find((s) => s >= plan.dist * 1.3) || PUTT_SCALES[PUTT_SCALES.length - 1];
      } else {
        A.club = plan.club; A.shape = plan.shape || 0; A.spin = plan.spin || 0;
        A.heading = this.assist === 'pro' ? Math.atan2(plan.target.x - b.x, -(plan.target.z - b.z)) : plan.heading;
        A.power = plan.power;
        A.target = plan.target;
      }
    }
    this.aim = A;
    this.camHead = null;                     // the aiming camera starts square behind the aim
    this.meter = null;                       // a fresh meter: the last swing's marks don't carry over to the next shot
    this.viewMode = 0;
    this.gridOn = A.putt;
    this.view.showGreenGrid(A.putt);
    this.view.showAim(null); this.view.showArc(null); this.view.showPuttLine(null); this.view.setBallRing(false);
    // the flag comes out for putts on the green
    this.view.flagVisible(!onGreen);
    this.remoteTurn = false;
    if (local) {
      this.placeGolfer();
      this.aimChanged(true);
      this.phase = 'aim'; this.t = 0;
      this.hud.mode(A.putt ? 'putt' : 'aim');
      this.hud.help(this.helpText());
      this.clock = this.net ? 58 : null;
      // a short how-to for the first full shot and the first putt of the round (hold swing only: the classic meter is
      // for players who know it)
      if (this.swingStyle === 'hold') {
        const k = A.putt ? 'putt' : 'full';
        this.coached = this.coached || {};
        if (!this.coached[k]) { this.coached[k] = true; this.hud.coach(this.coachCard(A.putt)); }
      }
    } else if (this.net) {
      // a friend's turn online: their golfer over the ball (with the club the caddie would pick) until their shot arrives
      A.putt = !!plan.putt; A.club = plan.putt ? 'P' : plan.club; A.heading = plan.heading;
      this.placeGolfer();
      this.phase = 'cpu'; this.t = 0; this.remoteTurn = true;
      this.hud.mode('cpu');
      this.hud.help(`Waiting for ${p.name}…`);
    } else {
      // the computer plays: a moment over the ball, then the swing
      const input = cpuInput(Rd, p, this.rnd, { pressure: Rd.idx >= Rd.holes.length - 3 });
      this.cpuIn = input;
      A.putt = !!input.putt; A.club = input.putt ? 'P' : input.club; A.heading = input.heading;
      this.placeGolfer();
      this.phase = 'cpu'; this.t = 0;
      this.cpuWait = 0.9 + this.rnd() * 0.7;
      this.hud.mode('cpu');
      this.hud.help(this.usingPad ? 'Ⓐ skip' : this.touchy ? 'Tap SWING to skip' : 'Space to skip');
    }
    this.hud.setPlayer(p, Rd);
    this.updateShotHud();
    this.snapCamera();
    // everyone else's ball where it lies (a marker in its place on the green)
    this.view.setOthers(Rd.players.filter((q) => q !== p && q.ball && !q.ball.holed && !q.ball.picked).map((q) => ({ x: q.ball.x, z: q.ball.z, green: q.ball.surf === S.green })));
  }
  placeGolfer() {
    const Rd = this.Rd, H = Rd.H, b = this.cur.ball, A = this.aim, G = this.curG;
    setClub(G, A.club);
    showGolfer(G, true);
    const ground = H.height(b.x, b.z);
    addressSpot(G, b.x, b.z, ground, A.heading);
    // never standing inside a tree trunk: step back from it (and still reach the ball)
    for (const i of H.treesNear(G.root.position.x, G.root.position.z)) {
      const t = H.trees[i];
      if (!t.tr) continue;
      const dx = G.root.position.x - t.x, dz = G.root.position.z - t.z, d = Math.hypot(dx, dz), need = t.tr + 0.42;
      if (d < need) { const k = (need - d) / Math.max(0.01, d); G.root.position.x += dx * k; G.root.position.z += dz * k; }
    }
    // stand on the ground where their feet are, not where the ball sits
    G.root.position.y = H.height(G.root.position.x, G.root.position.z);
    G.state = 'address'; G.swing = null;
    const th = b.surf === S.tee ? teeHeight(A.club) : 0;
    const y = ground + 0.02135 + th;
    this.ballPos.set(b.x, y, b.z);
    this.ballStart.copy(this.ballPos);
    this.view.setBall(b.x, y, b.z, true);
    // on the tee the ball sits on a peg
    if (b.surf === S.tee) this.view.setTee(b.x, ground + th, b.z); else this.view.setTee(null);
  }
  // what closes the scorecard when the player opened it (at the end of a hole any button carries on)
  cardHint(end = this.phase === 'holeEnd') {
    if (this.touchy) return end ? 'Tap to continue' : 'Tap to close';
    if (this.usingPad) return end ? 'Ⓐ to continue' : 'Ⓐ or Ⓑ to close';
    if (!end) return 'Press any key to close';
    const K = this.bind.keys.swing || [];
    return `${keyName(K[0] || K[1] || 'Space')} to continue`;
  }
  // the first-shot card: three steps, in the words of the device being used
  coachCard(putt) {
    const K = this.bind.keys, k = (a) => keyName(K[a][0] || K[a][1]);
    const pad = this.usingPad, touch = this.touchy && !pad;
    const aim = pad ? 'Left stick' : touch ? 'Drag the screen' : `${k('aimLeft')} ${k('aimRight')}`;
    const club = pad ? 'LB / RB' : touch ? '‹ ›' : `${k('clubUp')} ${k('clubDown')}`;
    const sw = pad ? 'Ⓐ' : touch ? 'SWING' : k('swing');
    return putt ? {
      title: 'Putting',
      steps: [[aim, 'Aim along the line. The arrows on the green show the slope.'], [club, 'Change how far the putt can go.'], [`Hold ${sw}`, 'Let go at the gold line: that is the right strength for the hole.']],
    } : {
      title: 'How to hit it',
      steps: [[aim, 'Aim. The target on the ground is where the ball will land.'], [club, 'Change club (the caddie already picked a good one).'], [`Hold ${sw}`, 'Let go at the gold line for a perfect strike. Past 100% it can go wild.']],
    };
  }
  // the hold swing's prompt over the meter, in the words of the device being used
  holdPrompt() {
    const A = this.aim;
    const btn = this.usingPad ? 'Ⓐ' : this.touchy ? 'SWING' : keyName((this.bind.keys.swing || [])[0] || 'Space');
    const line = A && A.tick != null ? ' · let go at the gold line' : ' · let go to hit';
    return `Hold ${btn}${line}`;
  }
  helpText() {
    const A = this.aim;
    const hold = this.swingStyle === 'hold';
    if (this.usingPad) return A.putt ? `Stick aim · ${hold ? 'hold Ⓐ putt' : 'Ⓐ putt (3 presses)'} · LB/RB scale · RT view · Back card` : `Stick aim · ${hold ? 'hold Ⓐ swing' : 'Ⓐ swing (3 presses)'} · LB/RB club · Ⓧ shape · Ⓨ spin · RT view`;
    if (this.touchy) return A.putt ? `Drag to aim · ${hold ? 'hold SWING, let go to putt' : 'SWING: start, power, accuracy'}` : `Drag to aim · ‹ › club · ${hold ? 'hold SWING, let go to hit' : 'SWING: start, power, accuracy'}`;
    const K = this.bind.keys, k = (a) => keyName(K[a][0] || K[a][1] || K[a][2]);
    if (this.swingStyle === 'hold') {
      // the scroll wheel, when it changes club
      const sc = K.clubUp[2] === 'WheelUp' && K.clubDown[2] === 'WheelDown' ? ' / scroll' : '';
      return A.putt ? `<b>${k('aimLeft')} ${k('aimRight')}</b> aim · <b>${k('clubUp')} ${k('clubDown')}${sc}</b> putt length · <b>hold ${k('swing')}</b> putt <span class="g-help2">· ${k('view')} view · ${k('grid')} slopes · ${k('card')} card</span>`
        : `<b>${k('aimLeft')} ${k('aimRight')}</b> aim · <b>${k('clubUp')} ${k('clubDown')}${sc}</b> club · <b>hold ${k('swing')}</b> swing <span class="g-help2">· ${k('draw')}/${k('fade')} curve · ${k('lowspin')}/${k('backspin')} spin · ${k('view')} view · ${k('card')} card</span>`;
    }
    return A.putt ? `${k('aimLeft')}/${k('aimRight')} aim (${k('fine')} fine) · ${k('clubUp')}/${k('clubDown')} putt length · ${k('swing')} ×3 putt · ${k('view')} view · ${k('grid')} grid · ${k('card')} card`
      : `${k('aimLeft')}/${k('aimRight')} aim (${k('fine')} fine) · ${k('clubUp')}/${k('clubDown')} club · ${k('draw')}/${k('fade')} draw/fade · ${k('lowspin')}/${k('backspin')} spin · ${k('swing')} ×3 swing · ${k('view')} view · ${k('card')} card`;
  }

  // ---------------- aiming ----------------
  turnAim(d) {
    if (!d) return;
    this.aim.heading += d;
    this.placeGolfer();
    this.aimDirty = true;
  }
  changeClub(dir) {
    const A = this.aim;
    if (A.putt) {
      const i = PUTT_SCALES.indexOf(A.scale);
      const j = clamp(i + dir * -1, 0, PUTT_SCALES.length - 1);
      if (j !== i) { A.scale = PUTT_SCALES[j]; sfx.menu(); this.aimChanged(true); }
      return;
    }
    const b = this.cur.ball;
    const list = FULL.filter((c) => c.id !== 'D' || b.surf === S.tee);
    let i = list.findIndex((c) => c.id === A.club);
    if (i < 0) i = 6;
    const j = clamp(i + dir, 0, list.length - 1);
    if (j === i) return;
    A.club = list[j].id;
    sfx.menu();
    // the caddie re-works the swing for the new club: how hard, to reach the same target
    if (A.target && this.assist !== 'pro') {
      const r = aimClub(this.Rd, this.cur, b, list[j], A.target, { carry: this.plan && this.plan.kind === 'chip', shape: A.shape, spin: A.spin });
      A.power = clamp(r.input.power, 0.2, 1.1);
      if (this.assist === 'full') A.heading = r.input.heading;
    } else A.power = 1;
    this.placeGolfer();
    this.aimChanged(true);
  }
  // re-predict the flight for the aim, club and options (no errors, no scatter): the landing ring, the arc, the putt line
  aimChanged(now) {
    this.aimDirty = true;
    if (now) this.predict();
    this.updateShotHud();
  }
  predict() {
    this.aimDirty = false;
    const Rd = this.Rd, H = Rd.H, p = this.cur, b = p.ball, A = this.aim;
    const fixed = rng(7);
    if (A.putt) {
      const dist = A.tick != null ? A.tick * A.scale : A.read.dist;
      A.tick = this.assist === 'pro' ? null : clamp(A.read.dist / A.scale, 0.02, 1.1);
      A.pinU = Math.hypot(Rd.pin.x - b.x, Rd.pin.z - b.z) / A.scale;
      void dist;
      if (this.assist === 'full') {
        const L = putt({ dist: A.read.dist, heading: A.heading, pos: { x: b.x, y: H.height(b.x, b.z) + 0.02135, z: b.z }, stimp: Rd.stimp, noise: 0 });
        const r = simulate(H, L, { pin: { x: 1e5, z: 1e5 }, stimp: Rd.stimp, rng: fixed, record: true, maxT: 20 });
        // the first part of the roll, as a line along the ground
        const n = Math.max(8, Math.floor(r.pts.length * 0.55 / 4) * 4);
        this.view.showArc(r.pts.slice(0, n), true);
      } else this.view.showPuttLine({ x: b.x, z: b.z }, A.heading, 1.6);
      this.view.showAim(null);
      return;
    }
    const club = clubById(A.club);
    const y = H.height(b.x, b.z) + 0.02135 + (b.surf === S.tee ? teeHeight(A.club) : 0);
    const L = swing({ club, power: A.power, err: 0, heading: A.heading, shape: A.shape, spin: A.spin, surf: b.surf, pos: { x: b.x, y, z: b.z }, normal: H.normal(b.x, b.z, {}), attr: p.attr, noise: 0, rng: fixed });
    const wind = this.assist === 'pro' ? { x: 0, z: 0 } : Rd.wind;
    const r = simulate(H, L, { wind, pin: Rd.pin, flagIn: true, stimp: Rd.stimp, firm: Rd.firm, rng: fixed, record: true, maxT: 14 });
    const land = r.events.find((e) => e.k === 'land' || e.k === 'splash' || e.k === 'tree' || e.k === 'trunk') || r.end;
    A.land = { x: land.x, z: land.z };
    A.tick = this.assist === 'pro' ? null : A.power;
    A.carry = r.carry;
    const radius = clamp(r.carry * 0.018, 0.8, 4.5);
    this.view.showAim(land.x, land.z, radius);
    if (this.assist === 'full') {
      const lt = land.t ?? 1e9;
      const pts = [];
      for (let i = 0; i < r.pts.length; i += 4) { if (r.pts[i] > lt + 0.02) break; pts.push(r.pts[i], r.pts[i + 1], r.pts[i + 2], r.pts[i + 3]); }
      this.view.showArc(pts.length > 8 ? pts : null);
    } else this.view.showArc(null);
  }
  updateShotHud() {
    const Rd = this.Rd, p = this.cur, A = this.aim;
    if (!p || !A) return;
    const b = p.ball, H = Rd.H;
    const dist = Math.hypot(Rd.pin.x - b.x, Rd.pin.z - b.z);
    const onGreen = b.surf === S.green;
    const club = A.putt ? null : clubById(A.club);
    this.hud.setShot({
      putt: A.putt, clubName: CLUB_NAME[A.club] || A.club, scale: A.putt ? Math.round(A.scale * FT) : 0,
      carry: club ? Math.round(clubCarry(club, (p.attr || {}).pow ?? 80)) : 0,
      dist, onGreen: onGreen || A.putt, elev: H.height(Rd.pin.x, Rd.pin.z) - H.height(b.x, b.z), lie: b.surf,
      shape: A.shape, spin: A.spin,
    });
  }

  // ---------------- the swing meter ----------------
  startMeter() {
    const A = this.aim, p = this.cur, b = p.ball;
    const club = clubById(A.club);
    const acc = ((p.attr || {}).acc ?? 75) / 99;
    let zone = ZONE[this.diff] || ZONE.pro;
    zone *= A.putt ? 1.55 : club.id === 'D' ? 0.8 : club.kind === 'wood' ? 0.86 : club.kind === 'hybrid' ? 0.92 : club.kind === 'wedge' ? 1.15 : 1;
    const lieK = { [S.rough]: 0.85, [S.deep]: 0.62, [S.sand]: club.kind === 'wedge' ? 0.8 : 0.6, [S.waste]: 0.85, [S.firstcut]: 0.95 }[b.surf] ?? 1;
    zone *= lieK * (0.75 + 0.5 * acc);
    this.meter = { phase: 'up', u: 0, power: 0, zone, baseZone: zone, T: (METER_T[this.diff] || 1.08) * (A.putt ? 1.25 : 1) };
    if (this.swingStyle === 'hold') {
      // wind up while the button is held: a little slower at the top so the gold line is easy to hit
      this.meter.style = 'hold';
      this.meter.T = (HOLD_T[this.diff] || 1.25) * (A.putt ? 1.15 : 1);
      this.meter.zone = 0;
      this.meter.acc = acc; this.meter.lieK = lieK;
    }
    this.phase = 'meter';
    sfx.menu();
  }
  // the hold swing: let go and it swings with the power the meter reached. The gold line is the caddie's power for the
  // target: letting go on it is a perfect strike. Overswinging (past 100%) costs accuracy.
  holdRelease() {
    const m = this.meter, A = this.aim;
    this.hud.coach(null);
    if (!m || m.phase !== 'up') return;
    if (m.u < 0.05) {
      // a tap, not a swing: nothing happens, and the help says what to do
      this.meter = null; this.phase = 'aim'; this.hud.meter(this.meterView());
      this.hud.banner('Hold to swing', 'Hold the button down, then let go at the gold line', '', 1.8);
      return;
    }
    const power = Math.min(1.1, m.u);
    m.power = power; m.phase = 'done';
    const club = A.putt ? null : clubById(A.club);
    const sig0 = (HOLD_ERR[this.diff] || 0.16) * (A.putt ? 0.35 : 1);
    let sig = sig0 * (1.25 - 0.5 * m.acc) / Math.max(0.5, m.lieK) * (club ? (club.id === 'D' ? 1.2 : club.kind === 'wood' ? 1.12 : club.kind === 'wedge' ? 0.85 : 1) : 1);
    const tick = A.tick;
    const near = tick != null ? Math.abs(power - Math.min(1, tick)) : 1;
    const over = Math.max(0, power - 1);
    const perfect = over === 0 && (tick != null ? near < 0.03 : this.rnd() < 0.25);
    if (perfect) sig *= 0.3;
    sig *= 1 + over * 9;
    let err = this.rnd.gauss ? this.rnd.gauss() * sig : (this.rnd() - 0.5) * 3.4 * sig;
    if (over > 0) err += (this.rnd() < 0.5 ? -1 : 1) * over * 3.5;
    err = clamp(err, -2.2, 2.2);
    m.u = power;
    m.label = perfect ? 'PERFECT' : over > 0.04 ? 'Overswing' : tick != null && near < 0.08 ? 'Good' : tick != null && power < tick ? 'A little soft' : tick != null ? 'A little hard' : '';
    let input;
    if (A.putt) input = { putt: true, dist: Math.max(0.05, power * A.scale), heading: A.heading, err };
    else input = { club: A.club, power, err, heading: A.heading, shape: A.shape, spin: A.spin };
    this.view.showArc(null); this.view.showPuttLine(null);
    if (A.putt) this.view.showAim(null);
    this.execShot(input, perfect);
  }
  meterPress() {
    const m = this.meter;
    if (m.phase === 'up') {
      m.power = Math.max(0.03, m.u);
      m.phase = 'down';
      // overswinging narrows the window
      if (m.power > 1) m.zone = m.baseZone * Math.max(0.3, 1 - (m.power - 1) * 5);
      sfx.menu();
    } else if (m.phase === 'down') this.strike(m.u);
  }
  updateMeter(dt) {
    const m = this.meter;
    if (!m) return;
    if (m.style === 'hold') {
      if (m.phase !== 'up') return;
      // slows down past the gold line's neighbourhood near the top, then runs on into the overswing
      const slow = m.u > 0.85 ? 0.7 : 1;
      m.u += dt / m.T * slow;
      if (m.u >= 1.1) { m.u = 1.1; this.holdRelease(); }
      return;
    }
    if (m.phase === 'up') {
      m.u += dt / m.T;
      if (m.u >= 1.1) { m.u = 1.1; this.meterPress(); }
    } else if (m.phase === 'down') {
      m.u -= dt / m.T * 1.1;
      if (m.u <= -0.12) this.strike(-0.12);
    }
  }
  strike(u) {
    const m = this.meter, A = this.aim;
    m.phase = 'done'; m.u = u;
    // early (before the line) pulls and hooks, late pushes and slices; dead centre is pure
    let err = -u / m.zone * 0.35;
    if (Math.abs(u) < m.zone * 0.3) err *= 0.35;
    err = clamp(err, -2.2, 2.2);
    const perfect = Math.abs(u) < m.zone * 0.3;
    m.label = perfect ? 'PERFECT' : Math.abs(u) <= m.zone ? (u > 0 ? 'Early' : 'Late') : u > 0 ? 'Way early' : 'Way late';
    let input;
    if (A.putt) input = { putt: true, dist: Math.max(0.05, m.power * A.scale), heading: A.heading, err: err * 0.8 };
    else input = { club: A.club, power: m.power, err, heading: A.heading, shape: A.shape, spin: A.spin };
    this.view.showArc(null); this.view.showPuttLine(null);
    if (A.putt) this.view.showAim(null);
    this.execShot(input, perfect);
  }
  meterView() {
    const m = this.meter, A = this.aim;
    if (!A || (this.phase !== 'aim' && this.phase !== 'meter' && !(this.phase === 'swing' && m))) return null;
    const hold = this.swingStyle === 'hold';
    if (!m) return { phase: 'idle', style: hold ? 'hold' : 'classic', u: 0, power: 0, zone: hold ? 0 : ZONE[this.diff] * (A.putt ? 1.55 : 1), tick: A.tick, pin: A.putt ? A.pinU : null, label: hold ? this.holdPrompt() : A.putt ? `${Math.round(A.scale * FT)} ft putt scale` : '' };
    if (m.style === 'hold') return { phase: m.phase === 'up' ? 'up' : 'done', style: 'hold', u: m.u, power: m.phase === 'up' ? m.u : m.power, zone: 0, tick: A.tick, pin: A.putt ? A.pinU : null, label: m.phase === 'up' ? `${Math.round(m.u * 100)}%` : m.label || '' };
    return { phase: m.phase, style: 'classic', u: m.u, power: m.power, zone: m.zone, tick: A.tick, pin: A.putt ? A.pinU : null, label: m.label || '' };
  }

  // ---------------- playing the shot ----------------
  execShot(input, perfect = false, net = null) {
    const p = this.cur, G = this.curG;
    if (p.human) this.shotsTaken++;
    // online: the server plays it; the swing runs while its answer comes back
    if (this.net && !net) this.net.send({ k: 'shot', n: this.netSeq, ...input, pf: perfect ? 1 : 0 });
    const kind = input.putt ? 'putt' : 'full';
    const pow = input.putt ? clamp(input.dist / 12, 0.08, 1) : input.power;
    setClub(G, input.putt ? 'P' : input.club);
    const impactIn = startSwing(G, kind, pow);
    this.pending = { input, impactAt: impactIn, perfect, net, awaitNet: !!this.net && !net };
    this.clock = null;
    this.phase = 'swing'; this.t = 0;
    this.hud.mode('watch');
    if (!input.putt && pow > 0.5) setTimeout(() => !this.disposed && sfx.whoosh(pow), Math.max(0, (impactIn - 0.12) * 1000));
    void p;
  }
  impact() {
    const Rd = this.Rd, p = this.cur, { input, perfect } = this.pending;
    const from = { surf: p.ball.surf };
    const msg = this.pending.net;
    // steering in the air: your own full shots, offline (online, the server plays every shot out, so it stays as hit).
    // Keep the round as it was before the shot, to play it again with the new flight
    const canSteer = !msg && !this.net && p.human && !input.putt && !this.remoteTurn;
    const snap = canSteer ? structuredClone({ ball: p.ball, card: p.card, total: p.total, toPar: p.toPar, stats: p.stats }) : null;
    const res = msg ? Rd.play(p, msg.in, this.rnd, msg.r) : Rd.play(p, input, this.rnd);
    if (msg) this.applyNet(p, msg);
    this.pending = null;
    const club = input.putt ? null : clubById(input.club);
    const kind = input.putt ? 'putt' : from.surf === S.sand && club.kind === 'wedge' ? 'sand' : club.kind === 'wood' || club.kind === 'hybrid' ? 'wood' : 'iron';
    sfx.strike(kind, input.putt ? clamp(input.dist / 8, 0.3, 1) : clamp(input.power, 0.4, 1.1));
    const pts = res.pts;
    const endT = pts[pts.length - 4];
    const landE = res.events.find((e) => e.k === 'land' || e.k === 'splash' || e.k === 'tree' || e.k === 'trunk' || e.k === 'gone');
    this.shot = {
      res, pts, t: 0, endT, ev: 0, putt: !!input.putt, landT: landE ? landE.t : endT, from, perfect,
      speed: p.human ? 1 : 1.2, skippable: !p.human || this.remoteTurn || endT > 4, carry: res.carry,
      cam: input.putt ? 'putt' : this.camStyle === 'follow' && (res.carry || 0) > 12 ? 'follow' : (res.carry || 0) > 55 ? 'tee' : 'chase', camT: 0,
      fdir: null, fpos: null,
      dir: V(Math.sin(input.heading), 0, -Math.cos(input.heading)),
    };
    if (!input.putt && (res.carry || 0) > 8) {
      // the tracer runs to the first landing
      const tp = [];
      for (let i = 0; i < pts.length; i += 4) { tp.push(pts[i], pts[i + 1], pts[i + 2], pts[i + 3]); if (pts[i] > this.shot.landT) break; }
      // the follow camera rides right behind the ball, where the tracer would be a wall of colour: it goes without one
      if (this.shot.cam !== 'follow') this.view.makeTracer(tp);
    }
    const early = res.events.find((e) => e.k === 'tree' || e.k === 'trunk');
    if (snap && res.L0 && (res.carry || 0) > 15 && (!early || early.t > 0.4)) {
      this.shot.steer = { L0: res.L0, snap, input, sched: [], tilt: 0, k: 1, dTilt: 0, dK: 1, flushT: 0, seed: (Math.random() * 2 ** 31) >>> 0 };
    }
    this.phase = 'flight'; this.t = 0;
    this.view.setBallGlow(!input.putt && (res.carry || 0) > 12);
    // the slope grid is an aiming aid: once the ball is rolling it comes off, like on TV
    this.view.showGreenGrid(false);
    this.hud.mode('watch');
    const skipText = this.shot.skippable ? (this.usingPad ? 'Ⓐ skip' : this.touchy ? 'Tap to skip' : 'Space to skip') : '';
    const kn = (a) => keyName((this.bind.keys[a] || []).find(Boolean) || '');
    this.hud.help(this.shot.steer && !this.touchy
      ? `In the air: <b>${this.usingPad ? 'left stick' : `${kn('draw')} ${kn('fade')}`}</b> curve it · <b>${this.usingPad ? 'stick up/down' : `${kn('lowspin')} ${kn('backspin')}`}</b> less/more spin${skipText ? ` · ${skipText}` : ''}`
      : skipText);
    if (perfect && !input.putt) this.hud.banner('Perfect strike', '', 'perfect', 1.1);
  }
  // ---------------- online ----------------
  // a shot from the server (anyone's, in order)
  netMsg(m) {
    if (!m || m.k !== 'gs' || !Number.isInteger(m.n) || m.n < this.netSeq) return;
    this.netQ.push(m);
    this.netQ.sort((a, b) => a.n - b.n);
  }
  pumpNet() {
    const q = this.netQ;
    while (q.length && q[0].n < this.netSeq) q.shift();
    const m = q[0];
    if (!m || m.n !== this.netSeq || m.h !== this.Rd.idx) return;
    if (this.phase === 'swing' && this.pending && this.pending.awaitNet) {
      if (m.i !== this.cur.i) return;
      q.shift(); this.netSeq++;
      this.pending.net = m; this.pending.awaitNet = false; this.pending.input = m.in;
      return;
    }
    if (this.phase !== 'cpu' && this.phase !== 'aim' && this.phase !== 'meter') return;
    // the server's order of play wins if this screen thinks it's someone else's turn
    if (m.i !== this.cur.i) this.setupShot(this.Rd.players[m.i]);
    q.shift(); this.netSeq++;
    const A = this.aim, local = this.phase !== 'cpu';
    this.meter = null; this.hud.meter(null);
    this.view.showAim(null); this.view.showArc(null); this.view.showPuttLine(null);
    A.putt = !!m.in.putt; A.club = m.in.putt ? 'P' : m.in.club; A.heading = m.in.heading;
    this.placeGolfer();
    if (local && m.auto) this.hud.banner('Out of time', 'Your caddie played the shot', 'bad', 1.8);
    this.execShot(m.in, !!m.pf, m);
  }
  // the ball and the score as the server has them
  applyNet(p, m) {
    const b = p.ball, s = m.b, H = this.Rd.H;
    if (!s) return;
    b.x = s.x; b.z = s.z; b.surf = s.surf; b.strokes = s.strokes; b.putts = s.putts; b.penalties = s.penalties;
    b.y = H.height(b.x, b.z) + 0.02135;
    if ((s.holed || s.picked) && !p.card[this.Rd.idx]) { b.holed = !!s.holed; b.picked = !!s.picked; this.Rd.finishHole(p); }
    if (Number.isFinite(m.tot)) { p.total = m.tot; p.toPar = m.tp; }
  }

  ballAt(t, out) {
    const P = this.shot.pts;
    const n = P.length / 4;
    if (t <= P[0]) return out.set(P[1], P[2], P[3]);
    // the samples are every 1/30 s from the start
    let i = Math.min(n - 2, Math.max(0, Math.floor((t - P[0]) * 30)));
    while (i < n - 2 && P[(i + 1) * 4] < t) i++;
    while (i > 0 && P[i * 4] > t) i--;
    const a = i * 4, b = a + 4;
    const f = clamp((t - P[a]) / Math.max(1e-6, P[b] - P[a]), 0, 1);
    return out.set(P[a + 1] + (P[b + 1] - P[a + 1]) * f, P[a + 2] + (P[b + 2] - P[a + 2]) * f, P[a + 3] + (P[b + 3] - P[a + 3]) * f);
  }
  updateFlight(dt) {
    const s = this.shot;
    if (s.steer) this.steerFlight(dt);
    s.t = Math.min(s.endT, s.t + dt * s.speed);
    this.ballAt(s.t, this.ballPos);
    this.view.setBall(this.ballPos.x, this.ballPos.y, this.ballPos.z, true);
    this.view.revealTracer(s.landT > 0 ? s.t / s.landT : 1);
    if (s.t > s.landT + 0.6 && this.view.aimRing.visible) this.view.showAim(null);
    // sounds as things happen
    const E = s.res.events;
    while (s.ev < E.length && E[s.ev].t <= s.t) {
      const e = E[s.ev++];
      switch (e.k) {
        case 'land': case 'bounce': if ((e.speed ?? 5) > 1.2) sfx.land(e.surf === S.green ? 0.4 : e.surf === S.sand ? 0.1 : 0.7); break;
        case 'tree': sfx.leaves(); break;
        case 'trunk': sfx.knock(); break;
        case 'flag': sfx.knock(); break;
        case 'lip': sfx.lip(); sfx.ooh(); break;
        case 'splash': sfx.splash(); break;
        case 'holed': sfx.cup(); break;
        default: break;
      }
    }
    if (s.t >= s.endT) this.shotResult();
  }
  // ---------------- steering the ball in the air ----------------
  // Q/E (or the stick) turn the spin's axis, bending the flight left or right; Z/X take spin off (lower, more run) or
  // add it (higher, stops quicker). The shot is played again from the strike with every change at the moment it was made,
  // so the flight so far stays exactly as it was. Once it lands (or meets a tree) it's out of your hands
  steerFlight(dt) {
    const s = this.shot, st = s.steer;
    if (s.t >= s.landT - 0.05 || s.res.events.some((e) => (e.k === 'tree' || e.k === 'trunk') && e.t <= s.t)) {
      this.flushSteer(); s.steer = null;
      if (!this.shot.skippable) this.hud.help(''); else this.hud.help(this.usingPad ? 'Ⓐ skip' : this.touchy ? 'Tap to skip' : 'Space to skip');
      return;
    }
    if (this.paused) return;
    const K = this.bind.keys, P = this.bind.pad, pb = (this.pad && this.pad.held) || [], ax = (this.pad && this.pad.axes) || [0, 0];
    const held = (a) => (K[a] || []).some((c) => c && this.keys.has(c)) || (P[a] != null && P[a] >= 0 && !!pb[P[a]]);
    let curve = (held('fade') ? 1 : 0) - (held('draw') ? 1 : 0), spin = (held('backspin') ? 1 : 0) - (held('lowspin') ? 1 : 0);
    if (Math.abs(ax[0]) > 0.25) curve = clamp(curve + ax[0], -1, 1);
    if (Math.abs(ax[1]) > 0.35) spin = clamp(spin - ax[1], -1, 1);
    const sdt = dt * s.speed;
    if (curve) { const nt = clamp(st.tilt + curve * 0.7 * sdt, -0.65, 0.65); st.dTilt += nt - st.tilt; st.tilt = nt; }
    if (spin) { const nk = clamp(st.k * Math.exp(spin * 0.9 * sdt), 0.45, 1.8); st.dK *= nk / st.k; st.k = nk; }
    st.flushT += sdt;
    if ((st.dTilt || st.dK !== 1) && (st.flushT >= 0.1 || (!curve && !spin))) this.flushSteer();
  }
  flushSteer() {
    const s = this.shot, st = s && s.steer;
    if (!st || (!st.dTilt && st.dK === 1)) return;
    st.sched.push({ t: s.t, dTilt: st.dTilt, dK: st.dK });
    st.dTilt = 0; st.dK = 1; st.flushT = 0;
    const Rd = this.Rd, p = this.cur;
    const r = simulate(Rd.H, st.L0, { wind: Rd.wind, pin: Rd.pin, flagIn: st.snap.ball.surf !== S.green, stimp: Rd.stimp, firm: Rd.firm, rng: rng(st.seed), steer: st.sched });
    // the round as it was before the shot, then the shot again with its new flight
    const c = structuredClone(st.snap);
    for (const k of Object.keys(p.ball)) delete p.ball[k];
    Object.assign(p.ball, c.ball);
    for (const k of Object.keys(p.stats)) delete p.stats[k];
    Object.assign(p.stats, c.stats);
    p.card.length = 0; p.card.length = c.card.length; c.card.forEach((v, i) => { p.card[i] = v; });
    p.total = c.total; p.toPar = c.toPar;
    const res = Rd.play(p, st.input, this.rnd, r);
    const pts = res.pts;
    s.res = res; s.pts = pts; s.endT = pts[pts.length - 4]; s.carry = res.carry;
    s.t = Math.min(s.t, s.endT);
    const landE = res.events.find((e) => e.k === 'land' || e.k === 'splash' || e.k === 'tree' || e.k === 'trunk' || e.k === 'gone');
    s.landT = landE ? landE.t : s.endT;
    s.ev = res.events.findIndex((e) => e.t > s.t); if (s.ev < 0) s.ev = res.events.length;
    if (s.cam !== 'follow' && (res.carry || 0) > 8) {
      const tp = [];
      for (let i = 0; i < pts.length; i += 4) { tp.push(pts[i], pts[i + 1], pts[i + 2], pts[i + 3]); if (pts[i] > s.landT) break; }
      this.view.makeTracer(tp);
    }
    // the target moves to where it will come down now
    if (landE && landE.k !== 'gone') this.view.showAim(landE.x, landE.z, clamp((res.carry || 0) * 0.018, 0.8, 4.5));
  }
  skipShot() {
    const s = this.shot;
    if (!s) return;
    if (s.steer) { this.flushSteer(); s.steer = null; }
    if (this.phase === 'flight') { s.t = s.endT; s.ev = s.res.events.length; this.updateFlight(0); }
    else if (this.phase === 'result') this.t = 99;
  }
  shotResult() {
    const Rd = this.Rd, p = this.cur, res = this.shot.res, b = p.ball, H = Rd.H;
    this.phase = 'result'; this.t = 0;
    if (!this.cur.ball.holed) this.view.setBallRing(true);
    this.resultHold = 1.9;
    const par = H.par;
    const G = this.curG;
    if (res.holed || res.tapIn) {
      const strokes = b.strokes, d = strokes - par;
      const name = scoreName(d, strokes);
      this.hud.banner(name, `${p.name} · ${strokes} ${strokes === 1 ? 'stroke' : 'strokes'}`, d < 0 ? 'good' : d === 0 ? 'par' : 'bad', 2.6);
      if (d <= -1 || strokes === 1) { sfx.applause(d <= -2 ? 1.6 : 1); sfx.cheer && sfx.cheer(d <= -2 ? 1 : 0.5); G.state = 'cheer'; G.t = 0; }
      else { sfx.applause(0.35); }
      if (res.tapIn) this.hud.banner(name, `${p.name} · taps in · ${strokes}`, d < 0 ? 'good' : d === 0 ? 'par' : 'bad', 2.6);
      this.resultHold = 2.6;
    } else if (res.water) {
      this.hud.banner('In the water', `1-stroke penalty · dropping`, 'bad', 2.2); sfx.groan && sfx.groan();
    } else if (res.oob) {
      this.hud.banner('Out of bounds', 'Stroke and distance: play again', 'bad', 2.2);
    } else if (res.unplayable) {
      this.hud.banner('Unplayable', '1-stroke penalty · drop clear of the tree', 'bad', 2.2);
    } else if (res.pickedUp) {
      this.hud.banner('Picked up', `Net double par for ${p.name}`, 'bad', 2.2);
    } else {
      const toPin = Math.hypot(Rd.pin.x - b.x, Rd.pin.z - b.z);
      const onGreen = b.surf === S.green;
      if (this.shot.putt) {
        this.hud.banner(toPin < 1.2 ? 'Just short' : 'Missed', `Leaves ${fmtDist(toPin, true)}`, '', 1.6);
        if (toPin < 1.5) { sfx.ooh(); }
      } else {
        const tot = Math.round(res.total * YD);
        const first = b.shots.length === 1 && par > 3;
        const surfName = S_NAME[b.surf] || '';
        this.hud.banner(first && res.input.club === 'D' ? `${tot} yd drive` : surfName, `${first && res.input.club === 'D' ? surfName + ' · ' : `${tot} yds · `}${fmtDist(toPin, onGreen)} to the hole`, onGreen ? 'good' : '', 1.8);
        if (onGreen && toPin < 3) sfx.applause(0.6);
      }
    }
    this.hud.setPlayer(p, Rd);
    // a challenge can end after this shot (closest to the pin, a long drive...) with its own banner
    if (this.cfg.onShot) {
      const out = this.cfg.onShot(Rd, p, res, this.shot);
      if (out && out.banner) { this.hud.banner(out.banner[0], out.banner[1] || '', out.banner[2] || 'good', 2.4); this.resultHold = Math.max(this.resultHold, 2.4); }
      if (out && out.end) this.stopAfter = true;
    }
  }

  holeEnd() {
    const Rd = this.Rd;
    this.phase = 'holeEnd'; this.t = 0;
    this.hud.hideBanner();
    this.cardOpen = true;
    this.hud.card(Rd, true, this.cfg.title, this.cardHint(true));
    this.hud.mode('intro');
    this.hud.meter(null);
    this.hud.help('');
    if (this.cfg.onHole) this.cfg.onHole(Rd.idx, Rd);
  }
  afterHole() {
    const Rd = this.Rd;
    this.cardOpen = false; this.hud.card(Rd, false);
    const ms = Rd.format === 'match' ? Rd.matchStatus() : null;
    if (this.cfg.loopHole) { this.loadHole(Rd.idx); return; }
    if (Rd.idx >= Rd.holes.length - 1 || (ms && ms.decided)) { this.finish(false); return; }
    this.loadHole(Rd.idx + 1);
  }
  finish(quit) {
    if (this.phase === 'done') return;
    this.phase = 'done';
    this.hud.show(false);
    if (quit) { if (this.cfg.onQuit) this.cfg.onQuit(this.Rd); return; }
    const Rd = this.Rd;
    const players = Rd.players.map((p) => ({ id: p.id, name: p.name, human: p.human, total: p.total, toPar: p.toPar, card: p.card, stats: p.stats }));
    const ms = Rd.format === 'match' ? Rd.matchStatus() : null;
    if (this.cfg.onEnd) this.cfg.onEnd({ players, match: ms, holes: Rd.holes.length }, Rd);
  }

  // ---------------- cameras ----------------
  snapCamera() { this.camSnap = true; }
  camYaw() { return Math.atan2(this.cam.look.x - this.cam.pos.x, -(this.cam.look.z - this.cam.pos.z)); }
  updateCamera(dt) {
    const Rd = this.Rd, H = Rd.H, c = this.cam;
    if (!H) return;
    const want = { pos: V(), look: V(), fov: 50, rate: 4 };
    const ph = this.phase;
    if (ph === 'intro') {
      // the flyover: from behind the tee down the hole to the green
      const u = clamp(this.t / this.introDur, 0, 1), e = u * u * (3 - 2 * u);
      const L = H.length, s = -40 + (L - 20) * e;
      const p = H.pointAt(Math.max(-40, s), 0), q = H.pointAt(Math.min(L + 10, s + 60 + 40 * e), 0);
      const hgt = 34 - 12 * e;
      want.pos.set(p.x, H.height(p.x, p.z) + hgt, p.z);
      want.look.set(q.x, H.height(q.x, q.z) + 2, q.z);
      want.fov = 48; want.rate = 12;
      if (this.t < 0.05) this.camSnap = true;
    } else if (ph === 'aim' || ph === 'meter' || ph === 'cpu' || (ph === 'swing' && this.aim)) {
      const b = this.ballStart, A = this.aim;
      const hd = this.aimCamHeading(A.heading, A.putt);
      const dir = V(Math.sin(hd), 0, -Math.cos(hd)), right = V(-dir.z, 0, dir.x);
      const g = H.height(b.x, b.z);
      if (this.viewMode === 1 && (A.land || A.putt)) {
        // looking at the landing area (or, putting, at the hole from above)
        const t = A.putt ? V(Rd.pin.x, 0, Rd.pin.z) : V(A.land.x, 0, A.land.z);
        const tg = H.height(t.x, t.z);
        const span = A.putt ? Math.hypot(t.x - b.x, t.z - b.z) : 0;
        want.pos.copy(t).addScaledVector(dir, -(A.putt ? Math.max(5, span * 0.9) : 26)).setY(tg + (A.putt ? Math.max(5, span * 0.9) : 24));
        want.look.set(t.x, tg, t.z); want.fov = 45; want.rate = 5;
      } else if (this.viewMode === 2 && A.putt) {
        // from behind the hole looking back at the ball
        const t = V(Rd.pin.x, 0, Rd.pin.z);
        want.pos.copy(t).addScaledVector(dir, 2.6).setY(H.height(t.x, t.z) + 1.1);
        want.look.set(b.x, g + 0.1, b.z); want.fov = 42; want.rate = 5;
      } else if (A.putt) {
        const d = Math.hypot(Rd.pin.x - b.x, Rd.pin.z - b.z);
        // behind the ball on the line, clear of the golfer (who stands on the left of it)
        const back = 3.1 + Math.min(2.5, d * 0.1);
        want.pos.copy(b).addScaledVector(dir, -back).addScaledVector(right, 0.4).setY(g + 1.4 + Math.min(1.2, d * 0.04));
        const la = Math.min(d * 0.75, 10);
        const q = V(b.x, 0, b.z).addScaledVector(dir, la);
        want.look.set(q.x, H.height(q.x, q.z) - 0.1, q.z); want.fov = 46; want.rate = 6;
      } else {
        want.pos.copy(b).addScaledVector(dir, -4.8).addScaledVector(right, 0.5).setY(g + 2.05);
        const la = Math.min(140, Math.max(30, (A.carry || 120) * 0.6));
        const q = V(b.x, 0, b.z).addScaledVector(dir, la);
        want.look.set(q.x, g + 2.05 - la * 0.15, q.z); want.fov = 50; want.rate = 6;
      }
    } else if ((ph === 'flight' || ph === 'result') && this.shot) {
      const s = this.shot, bp = this.ballPos, dir = s.dir;
      const right = V(-dir.z, 0, dir.x);
      s.camT += dt;
      if (s.cam === 'tee' && s.t > s.landT * 0.6 && s.t > 1.4) {
        s.cam = 'land';
        s.landP = this.ballAt(s.landT, V());
        const rest = this.ballAt(s.endT, V());
        // past where it will stop and off to one side, on open ground, looking back up the line
        let best = null;
        for (const side of [1, -1]) for (const ahead of [12, 18, 7]) for (const off of [14, 20, 10]) {
          const c = V(rest.x, 0, rest.z).addScaledVector(dir, ahead).addScaledVector(right, side * off);
          const gap = this.view.treeGap(c.x, c.z) + (H.isWater(c.x, c.z) ? -5 : 0) - Math.abs(off - 14) * 0.05 - Math.abs(ahead - 12) * 0.04;
          if (!best || gap > best.gap) best = { c, gap };
        }
        s.camPos = best.c;
        s.camPos.y = Math.max(H.height(s.camPos.x, s.camPos.z), H.height(rest.x, rest.z), H.isWater(s.camPos.x, s.camPos.z) ? H.waterLevel(s.camPos.x, s.camPos.z) : -1e9) + 4.5;
        this.camSnap = true;
      }
      if (s.cam === 'follow') {
        this.followCam(s, bp, dir, right, want, dt);
      } else if (s.cam === 'tee') {
        // from behind the golfer, the camera turns and zooms with the ball; then cuts to wait for it at the landing
        const st = this.ballStart, g = H.height(st.x, st.z);
        want.pos.copy(st).addScaledVector(dir, -5.5).addScaledVector(right, 0.5).setY(g + 2.0 + Math.min(4, s.camT * 0.8));
        want.look.copy(bp);
        const dist = want.pos.distanceTo(bp);
        want.fov = clamp(50 - dist * 0.16, 17, 50); want.rate = 9;
      } else if (s.cam === 'land') {
        want.pos.copy(s.camPos);
        // while it's in the air, frame the landing spot with the ball dropping in; then follow it
        const lg = V(s.landP.x, H.height(s.landP.x, s.landP.z) + 0.5, s.landP.z);
        if (s.t < s.landT) {
          // keep both the ball coming down and the spot it lands on in the frame
          const a = lg.clone().sub(want.pos).normalize(), b = bp.clone().sub(want.pos).normalize();
          const ang = Math.acos(clamp(a.dot(b), -1, 1)) * 180 / Math.PI;
          want.look.copy(a.add(b).normalize().multiplyScalar(30).add(want.pos));
          want.fov = clamp(ang * 1.35 + 14, 26, 62); want.rate = 8;
        } else {
          want.look.copy(bp);
          want.fov = clamp(40 - want.pos.distanceTo(bp) * 0.25, 22, 40); want.rate = 5;
        }
      } else if (s.cam === 'chase') {
        const st = this.ballStart, g = H.height(st.x, st.z);
        const tgt = V(bp.x, 0, bp.z).addScaledVector(dir, -7).addScaledVector(right, 2);
        const k = clamp(s.camT / 2.5, 0, 1);
        want.pos.copy(st).addScaledVector(dir, -4.4).setY(g + 1.8).lerp(tgt.setY(Math.max(H.height(tgt.x, tgt.z), bp.y - 1) + 3), k);
        want.look.copy(bp); want.fov = 44; want.rate = 5;
      } else {
        // a putt: from behind the golfer, on the right of the line (the golfer stands on the left of it). It stays behind them
        // while the ball rolls away; a long putt cuts to a camera that follows the ball once it is well clear of them.
        const st = this.ballStart;
        const along = (bp.x - st.x) * dir.x + (bp.z - st.z) * dir.z;
        if (!s.puttFollow && along > 6.5 && s.t < s.endT - 0.6) { s.puttFollow = true; this.snapCamera(); }
        if (s.puttFollow) {
          const g = H.height(bp.x, bp.z);
          want.pos.set(bp.x, 0, bp.z).addScaledVector(dir, -3).addScaledVector(right, 0.55).setY(g + 1.15);
          const q = V(bp.x, 0, bp.z).addScaledVector(dir, 1.4);
          want.look.set(q.x, H.height(q.x, q.z) + 0.05, q.z); want.fov = 44; want.rate = 4;
        } else {
          const g = H.height(st.x, st.z);
          want.pos.set(st.x, 0, st.z).addScaledVector(dir, -3.3).addScaledVector(right, 0.45).setY(g + 1.35 + Math.min(0.9, Math.max(0, along) * 0.1));
          want.look.set(bp.x, H.height(bp.x, bp.z) + 0.05, bp.z).lerp(V(st.x, g, st.z).addScaledVector(dir, 1.6), along < 1.5 ? 1 - along / 1.5 : 0);
          want.fov = 44; want.rate = 4;
        }
        // near the hole, keep the hole in shot
        const dh = Math.hypot(Rd.pin.x - bp.x, Rd.pin.z - bp.z);
        if (dh < 2.5) want.look.lerp(V(Rd.pin.x, H.height(Rd.pin.x, Rd.pin.z), Rd.pin.z), 1 - dh / 2.5);
      }
    } else if (ph === 'holeEnd' || ph === 'loading') {
      // drift over the green
      const g = V(Rd.pin.x, H.height(Rd.pin.x, Rd.pin.z), Rd.pin.z);
      const a = this.t * 0.12 + 0.6;
      want.pos.set(g.x + Math.sin(a) * 26, g.y + 11, g.z + Math.cos(a) * 26);
      want.look.copy(g); want.fov = 42; want.rate = 2;
    } else return;
    // never below the ground, never inside a tree
    const gy = H.height(want.pos.x, want.pos.z) + 0.45;
    if (want.pos.y < gy) want.pos.y = gy;
    if (ph !== 'aim' && ph !== 'meter' && ph !== 'cpu' && ph !== 'swing') want.pos.y = this.view.treeClear(want.pos.x, want.pos.z, want.pos.y);
    if (this.camSnap) { c.pos.copy(want.pos); c.look.copy(want.look); c.fov = want.fov; this.camSnap = false; }
    else {
      const k = 1 - Math.exp(-dt * want.rate);
      c.pos.lerp(want.pos, k); c.look.lerp(want.look, Math.min(1, k * 1.6)); c.fov += (want.fov - c.fov) * k;
    }
    const cam = this.view.camera;
    cam.position.copy(c.pos);
    cam.lookAt(c.look);
    if (Math.abs(cam.fov - c.fov) > 0.01) { cam.fov = c.fov; cam.updateProjectionMatrix(); }
  }

  // The camera while aiming doesn't swing round with every touch of the aim: it holds still, so the line and the landing
  // target can be seen moving across the screen, and only turns once the aim gets near the edge of the view.
  aimCamHeading(h, putt) {
    if (this.camHead == null) this.camHead = h;
    const d = Math.atan2(Math.sin(h - this.camHead), Math.cos(h - this.camHead));
    const dz = putt ? 0.15 : 0.2;
    if (Math.abs(d) > dz) this.camHead += (Math.abs(d) - dz) * Math.sign(d);
    return this.camHead;
  }
  // The follow camera (as in the friendliest golf games): a beat behind the golfer to see the strike, then it rides along
  // behind the ball and a little above it, all the way up and down, eases off as it lands, and settles behind it as it rolls
  // to a stop. The way it faces turns smoothly with the ball's curve; it never dips into the ground or a tree.
  followCam(s, bp, dir, right, want, dt) {
    const H = this.Rd.H, st = this.ballStart, g0 = H.height(st.x, st.z);
    const behindGolfer = V(st.x, 0, st.z).addScaledVector(dir, -5.2).addScaledVector(right, 0.5).setY(g0 + 2.0);
    // the ball's way across the ground: from its movement over the last moments, smoothed
    if (!s.fdir) s.fdir = dir.clone();
    const back = this.ballAt(Math.max(0, s.t - 0.25), V());
    const mv = V(bp.x - back.x, 0, bp.z - back.z);
    if (mv.lengthSq() > 0.04) s.fdir.lerp(mv.normalize(), 1 - Math.exp(-dt * 2.2)).normalize();
    const air = s.t < s.landT;
    const sinceLand = s.t - s.landT;
    // how far behind and how high: closer and lower once it is down and rolling
    let dist = air ? 7.5 : 7.5 - Math.min(1.8, sinceLand * 1.2);
    let up = air ? 2.6 : 2.6 - Math.min(0.6, sinceLand * 0.5);
    // down near trees: swing round (or rise) until nothing stands between the camera and the ball
    let fd = s.fdir;
    if (!air) {
      s.losT = (s.losT || 0) - dt;
      if (s.losT <= 0) {
        s.losT = 0.3;
        const tryAt = (yaw, d, u) => {
          const c = Math.cos(yaw), sn = Math.sin(yaw);
          const f = V(s.fdir.x * c - s.fdir.z * sn, 0, s.fdir.x * sn + s.fdir.z * c);
          const p = V(bp.x, 0, bp.z).addScaledVector(f, -d);
          p.y = Math.max(H.height(p.x, p.z) + 2.2, bp.y + u);
          return this.view.lineClear(p, { x: bp.x, y: bp.y + 0.1, z: bp.z }) ? f : null;
        };
        let pick = null, rise = 0;
        for (const r of [0, 3, 7]) {
          for (const yaw of [s.restYaw || 0, 0, 0.45, -0.45, 0.9, -0.9, 1.4, -1.4, 2.0, -2.0]) { const f = tryAt(yaw, dist, up + r); if (f) { pick = yaw; break; } }
          if (pick != null) { rise = r; break; }
        }
        s.restYaw = pick ?? s.restYaw ?? 0; s.rise = pick == null ? 9 : rise;
      }
      const c = Math.cos(s.restYaw || 0), sn = Math.sin(s.restYaw || 0);
      s.rdir = s.rdir || s.fdir.clone();
      s.rdir.lerp(V(s.fdir.x * c - s.fdir.z * sn, 0, s.fdir.x * sn + s.fdir.z * c), 1 - Math.exp(-dt * 3)).normalize();
      fd = s.rdir;
      s.riseS = (s.riseS || 0) + ((s.rise || 0) - (s.riseS || 0)) * (1 - Math.exp(-dt * 3));
      up += s.riseS;
      if (s.riseS > 2) dist = Math.max(4.5, dist - s.riseS * 0.3);
    }
    const ride = V(bp.x, 0, bp.z).addScaledVector(fd, -dist);
    const gy = Math.max(H.height(ride.x, ride.z), H.isWater(ride.x, ride.z) ? H.waterLevel(ride.x, ride.z) : -1e9);
    ride.y = Math.max(bp.y + up * (air ? 1 : 0.8), gy + 2.2);
    // the first moments: from behind the golfer, then blend into the ride
    const k = clamp((s.camT - 0.35) / 0.55, 0, 1), e = k * k * (3 - 2 * k);
    want.pos.copy(behindGolfer).lerp(ride, e);
    // look at the ball, and a little ahead of it while it flies, so the ground it is heading for is in view
    const ahead = V(bp.x, 0, bp.z).addScaledVector(fd, air ? 14 : 4);
    const aheadY = H.height(ahead.x, ahead.z);
    const look = V(ahead.x, air ? (bp.y + aheadY) / 2 : aheadY + 0.2, ahead.z);
    want.look.copy(bp).lerp(look, air ? 0.35 * e : 0.25);
    want.fov = air ? 56 : 50;
    want.rate = e < 1 ? 7 : air ? 14 : 5;
  }

  // ---------------- the HUD ----------------
  updateHud(dt) {
    const Rd = this.Rd;
    if (!Rd.H) return;
    this.hud.setWind(Rd.wind, this.camYaw());
    this.hud.meter(this.meterView());
    this.hudT = (this.hudT || 0) + dt;
    if (this.hudT > 0.12) {
      this.hudT = 0;
      const p = this.cur;
      const others = Rd.players.filter((q) => q !== p && q.ball && !q.ball.holed && !q.ball.picked).map((q) => ({ x: q.ball.x, z: q.ball.z, color: '#7fd4ff' }));
      const ball = this.phase === 'flight' || this.phase === 'result' ? { x: this.ballPos.x, z: this.ballPos.z } : p ? { x: p.ball.x, z: p.ball.z } : null;
      const aim = this.aim && (this.phase === 'aim' || this.phase === 'meter') && !this.aim.putt && this.aim.land ? this.aim.land : null;
      this.hud.map({ pin: Rd.pin, ball, aim, others });
      // the leaderboard: the tournament's, or this group's
      const rows = this.cfg.board ? this.cfg.board(Rd) : this.groupBoard();
      const key = JSON.stringify(rows);
      if (key !== this.boardKey) { this.boardKey = key; this.hud.board(rows, this.cfg.boardTitle || ''); }
    }
  }
  groupBoard() {
    const Rd = this.Rd;
    if (Rd.players.length < 2) return [];
    if (Rd.format === 'match') {
      const ms = Rd.matchStatus(), [a, c] = Rd.players;
      const up = ms ? ms.up : 0;
      return [{ pos: '', name: a.name, flag: a.flag, toPar: up > 0 ? `${up} UP` : up === 0 ? 'AS' : '', me: a.human }, { pos: '', name: c.name, flag: c.flag, toPar: up < 0 ? `${-up} UP` : up === 0 ? 'AS' : '', me: c.human }];
    }
    const list = Rd.players.map((p) => {
      const live = p.ball && !Rd.H ? 0 : 0;
      return { p, toPar: p.toPar + live, thru: p.card.filter(Boolean).length };
    }).sort((x, y) => x.toPar - y.toPar || y.thru - x.thru);
    let last = null, pos = 0;
    return list.map((r, i) => { if (r.toPar !== last) { pos = i + 1; last = r.toPar; } return { pos, name: r.p.name, flag: r.p.flag, toPar: r.toPar, thru: r.thru === Rd.holes.length ? 'F' : r.thru || '-', me: r.p.human }; });
  }

  // ---------------- each frame ----------------
  frame(dt) {
    if (this.disposed) return;
    dt = Math.min(dt, 0.05);
    this.pollPad(dt);
    this.keyAim(dt);
    if (!this.paused) {
      this.t += dt;
      switch (this.phase) {
        case 'intro': if (this.t >= this.introDur) { this.hud.hideBanner(); this.nextTurn(); } break;
        // (the clock restarts every shot, so a time from the last shot counts as long ago: the line always follows the aim)
        case 'aim': if (this.aimDirty && (this.t - (this.lastPredict ?? -1) > 0.06 || this.t < (this.lastPredict ?? 0))) { this.lastPredict = this.t; this.predict(); } break;
        case 'meter': this.updateMeter(dt); break;
        case 'cpu': if (this.remoteTurn) this.pumpNet(); else if (this.t >= this.cpuWait) this.execShot(this.cpuIn); break;
        case 'swing':
          if (this.pending && this.pending.awaitNet) {
            this.pumpNet();
            // the server's answer isn't here yet: the club waits at the top of the ball
            if (this.pending.awaitNet && this.curG.swing) this.curG.swing.t = Math.min(this.curG.swing.t, this.pending.impactAt - 0.02);
          }
          if (this.pending && !this.pending.awaitNet && this.curG.swing && this.curG.swing.t >= this.pending.impactAt) this.impact();
          break;
        case 'flight': this.updateFlight(dt); break;
        case 'result': if (this.t >= this.resultHold) { if (this.stopAfter) this.finish(false); else this.nextTurn(); } break;
        case 'holeEnd': if (this.t >= 6) this.afterHole(); break;
        default: break;
      }
      if (this.phase === 'aim' && this.aimDirty && this.t < 0.05) this.predict();
      if (this.net && (this.phase === 'aim' || this.phase === 'meter')) {
        this.pumpNet();
        if (this.clock != null && (this.phase === 'aim' || this.phase === 'meter')) {
          const before = Math.ceil(this.clock);
          this.clock -= dt;
          const now = Math.ceil(this.clock);
          if (now <= 15 && now !== before) this.hud.help(`⏱ ${Math.max(0, now)} s to play · ${this.helpText()}`);
        }
      }
      // the current golfer: holds the finish, then relaxes and watches the ball
      const G = this.curG;
      if (G && G.state === 'swing' && G.swing && G.swing.t > G.swing.impactAt + (G.swing.thru || G.swing.fwd || 0.5) + (G.swing.kind === 'putt' ? 1.2 : 1.6)) { G.state = 'idle'; G.t = 0; }
      if (G && G.visible && this.phase !== 'intro' && this.phase !== 'loading' && this.phase !== 'holeEnd') {
        animateGolfer(G, dt, { ball: this.ballPos, ballStart: this.ballStart, target: this.aim && this.aim.land ? V(this.aim.land.x, 0, this.aim.land.z) : V(this.Rd.pin.x, 0, this.Rd.pin.z), lookAt: this.ballPos, ground: this.groundFn });
      }
      // birdsong now and then
      this.birdT -= dt;
      if (this.birdT < 0) { this.birdT = 5 + Math.random() * 9; if (this.phase === 'aim' || this.phase === 'cpu') sfx.birds(); }
    }
    this.updateCamera(this.paused ? 0 : dt);
    const focus = this.phase === 'flight' || this.phase === 'result' ? this.ballPos : this.curG && this.curG.visible ? this.curG.root.position : this.cam.look;
    this.view.update(this.paused ? 0 : dt, focus);
    this.view.render();
    this.updateHud(dt);
  }

  dispose() {
    this.disposed = true;
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    window.removeEventListener('blur', this.onBlur);
    if (this.offMouse) { this.offMouse(); this.offMouse = null; }
    this.env.renderer.domElement.removeEventListener('pointerdown', this.onDown);
    window.removeEventListener('pointermove', this.onMove);
    window.removeEventListener('pointerup', this.onUp);
    window.removeEventListener('resize', this.onResize);
    for (const G of this.golfers) { disposeGolfer(this.view.scene, G); if (G.club && G.club.parent) G.club.parent.remove(G.club); }
    this.view.dispose();
    this.hud.dispose();
  }
}
export { CLUB_NAME, toParText, yds };
