// Putt Park: playing a round. Aim with the arrows (or point with the mouse, or drag on a touch screen), hold the putt
// button and let go when the power is right. The dotted line shows where the ball will roll; the camera follows it
// round the loop, through the tubes and over the river. Up to four players take turns, each finishing the hole before
// the next goes; six shots is the most on any hole, and the water or going off the course costs a shot.
import * as THREE from 'three';
import { buildHole, HOLES, THEMES } from './course.js';
import { newBall, strike, step, poke, preview, moving, surfaceBelow, speedFor, flatRoll, inPoly, DT, R, MAX_SPEED, CUP_R, WT } from './physics.js';
import { PuttView, BALL_COLORS } from './view.js';
import { makeGolfer, disposeGolfer, setClub, startSwing, animateGolfer, addressSpot, showGolfer } from '../golfer.js';
import { sfx } from '../../audio.js';
import { loadBindings, controlsTable, keyName } from '../controls.js';
import { mouseKeys } from '../../mousebind.js';
import { esc } from '../hud.js';
import { scoreName, toParText } from '../sim/round.js';

export const MAX_STROKES = 6;
const V = (x, y, z) => new THREE.Vector3(x, y, z);
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const sm = (u) => u * u * (3 - 2 * u);
// power (0..1 on the meter) to the ball's speed: more of the meter for the short putts that need the touch
export const powerToSpeed = (p) => 0.25 + (MAX_SPEED - 0.25) * Math.pow(clamp(p, 0, 1), 1.6);
export const speedToPower = (v) => Math.pow(clamp((v - 0.25) / (MAX_SPEED - 0.25), 0, 1), 1 / 1.6);
const ROUND_UP = 1.25;   // seconds for the meter to fill (then it comes back down, so you can wait)

// ---------- the overlay ----------
class PuttHud {
  constructor() {
    const el = document.createElement('div');
    el.className = 'pp-hud';
    el.innerHTML = `
      <div class="pp-tl"><div class="pp-hole"><b class="pp-hn">1</b><div><span class="pp-name"></span><span class="pp-par"></span></div></div><div class="pp-stroke"></div></div>
      <div class="pp-players"></div>
      <div class="pp-tip"></div>
      <div class="pp-meter"><div class="pp-track"><i class="pp-fill"></i><i class="pp-guide"></i></div><div class="pp-mlabel"></div></div>
      <div class="pp-help"></div>
      <div class="pp-banner"><b></b><span></span></div>
      <div class="pp-touch">
        <button type="button" class="pp-tb" data-act="view" aria-label="Change view">👁</button>
        <button type="button" class="pp-tb" data-act="card" aria-label="Scorecard">▤</button>
        <button type="button" class="pp-tb" data-act="pause" aria-label="Pause">❚❚</button>
        <button type="button" class="pp-putt" data-act="swing" aria-label="Putt">PUTT</button>
      </div>
      <div class="pp-card"></div>
      <div class="pp-pause"><div class="pp-pbox"><h2>Paused</h2><div class="pp-pbtns">
        <button type="button" class="soc-btn primary" data-act="resume">Resume</button>
        <button type="button" class="soc-btn" data-act="controls">Controls</button>
        <button type="button" class="soc-btn" data-act="quit">Quit the round</button></div><div class="pp-ctl"></div></div></div>
      <div class="pp-end"></div>`;
    document.body.appendChild(el);
    this.el = el;
    this.$ = (s) => el.querySelector(s);
    this.onAct = null;
    this.$('.pp-card').addEventListener('click', () => this.onAct && this.onAct('card'));
    el.addEventListener('click', (e) => { const b = e.target.closest('[data-act]'); if (!b || !this.onAct || b.dataset.act === 'swing') return; e.preventDefault(); this.onAct(b.dataset.act, b); });
    this.bannerT = 0;
  }
  show(on) { this.el.style.display = on ? 'block' : 'none'; }
  setHole(W, k, n) {
    this.$('.pp-hn').textContent = String(W.index + 1);
    this.$('.pp-name').textContent = W.name;
    this.$('.pp-par').textContent = `PAR ${W.par} · ${THEMES[W.theme].label}${n > 1 ? ` · ${k + 1} of ${n}` : ''}`;
    this.el.dataset.theme = W.theme;
  }
  stroke(text) { this.$('.pp-stroke').textContent = text; }
  players(list, cur) {
    this.$('.pp-players').innerHTML = list.map((p, i) => `<div class="pp-p${i === cur ? ' on' : ''}"><i style="background:${p.color}"></i><b>${esc(p.name)}</b><span>${p.played ? toParText(p.toPar) : 'E'}</span></div>`).join('');
  }
  tip(text) { const t = this.$('.pp-tip'); t.textContent = text || ''; t.classList.toggle('on', !!text); }
  help(html) { this.$('.pp-help').innerHTML = html; }
  meter(on, p = 0, guide = null, label = '') {
    const m = this.$('.pp-meter');
    m.classList.toggle('on', on);
    if (!on) return;
    this.$('.pp-fill').style.width = `${(p * 100).toFixed(1)}%`;
    const g = this.$('.pp-guide');
    g.style.display = guide == null ? 'none' : 'block';
    if (guide != null) g.style.left = `${(guide * 100).toFixed(1)}%`;
    this.$('.pp-mlabel').innerHTML = label;
  }
  banner(big, small = '', kind = '', dur = 2.2) {
    const b = this.$('.pp-banner');
    b.className = `pp-banner show ${kind}`;
    b.querySelector('b').textContent = big;
    const s = b.querySelector('span'); s.textContent = small; s.style.display = small ? '' : 'none';
    this.bannerT = dur;
  }
  tick(dt) { if (this.bannerT > 0) { this.bannerT -= dt; if (this.bannerT <= 0) this.$('.pp-banner').classList.remove('show'); } }
  card(holes, players, k, on) {
    const c = this.$('.pp-card');
    c.classList.toggle('on', on);
    if (!on) return;
    const head = holes.map((h, i) => `<th class="${i === k ? 'cur' : ''}">${h + 1}</th>`).join('');
    const par = holes.map((h) => `<td>${HOLES[h].par}</td>`).join('');
    const rows = players.map((p) => `<tr><th><i style="background:${p.color}"></i>${esc(p.name)}</th>${holes.map((h, i) => {
      const s = p.card[i];
      if (s == null) return `<td class="${i === k ? 'cur' : ''}"></td>`;
      const d = s - HOLES[h].par;
      return `<td class="${d < 0 ? 'under' : d > 0 ? 'over' : ''}${s === 1 ? ' ace' : ''}${i === k ? ' cur' : ''}">${s}</td>`;
    }).join('')}<td class="tot">${p.total || '–'}</td><td class="tot">${p.played ? toParText(p.toPar) : ''}</td></tr>`).join('');
    const parTot = holes.reduce((a, h) => a + HOLES[h].par, 0);
    c.innerHTML = `<div class="pp-cbox"><h3>Scorecard</h3><table><tr><th>Hole</th>${head}<th>Total</th><th></th></tr><tr class="par"><th>Par</th>${par}<td class="tot">${parTot}</td><td></td></tr>${rows}</table><p class="hint">${players.length > 1 ? 'Lowest total wins.' : ''} Press Tab or tap to close.</p></div>`;
  }
  pause(on) { this.$('.pp-pause').classList.toggle('on', on); if (!on) this.$('.pp-pause').classList.remove('ctl'); }
  end(html) { const e = this.$('.pp-end'); e.innerHTML = html; e.classList.toggle('on', !!html); }
  dispose() { this.el.remove(); }
}

// ---------- the round ----------
export class PuttRunner {
  // env: { renderer, lite, shadows }; cfg: { holes: [hole numbers], players: [{ name, look, outfit }], assist: 'full' | 'partial' | 'none', onEnd(result), onQuit(), onAgain() }
  constructor(env, cfg) {
    this.env = env; this.cfg = cfg;
    this.assist = cfg.assist || 'full';
    this.view = new PuttView({ renderer: env.renderer, lite: env.lite, shadows: env.shadows });
    this.hud = new PuttHud();
    this.holes = cfg.holes;
    this.players = cfg.players.map((p, i) => ({ ...p, i, color: BALL_COLORS[i % 4], card: [], total: 0, toPar: 0, played: 0, aces: 0 }));
    this.golfers = this.players.map((p, i) => {
      const G = makeGolfer(this.view.scene, { rec: { first: p.name, ...(p.look || {}) }, outfit: p.outfit || {}, idx: i, user: i === 0 });
      setClub(G, 'P'); showGolfer(G, false);
      return G;
    });
    this.k = 0; this.t = 0; this.wt = 0; this.phase = 'loading';
    this.paused = false; this.cardOpen = false; this.overview = false;
    this.bind = loadBindings();
    this.keys = new Set();
    this.cam = { pos: V(0, 3, 4), look: V(0, 0, 0), head: null, vdir: V(0, 0, -1), ready: false };
    this.ballPos = V(); this.ballStart = V();
    this.hud.onAct = (a) => this.act(a);
    this.wire();
  }

  // ---------- input ----------
  wire() {
    const K = this.bind.keys;
    const isKey = (a, code) => K[a] && K[a].includes(code);
    this.onKeyDown = (e) => {
      if (this.capturing) return;
      if (e.code === 'Escape' || e.code === 'KeyP') { e.preventDefault(); this.act(this.paused ? 'resume' : 'pause'); return; }
      if (this.paused) return;
      if (this.phase === 'done') return;
      const tag = (e.target && e.target.tagName) || '';
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;
      if (isKey('swing', e.code)) { e.preventDefault(); if (!e.repeat) this.act('swing'); return; }
      if (isKey('view', e.code)) { e.preventDefault(); if (!e.repeat) this.act('view'); return; }
      if (isKey('card', e.code)) { e.preventDefault(); if (!e.repeat) this.act('card'); return; }
      if (isKey('cancel', e.code)) { e.preventDefault(); this.act('cancel'); return; }
      if (['aimLeft', 'aimRight', 'fine', 'clubUp', 'clubDown'].some((a) => isKey(a, e.code))) { e.preventDefault(); this.keys.add(e.code); this.mouseAim = false; }
      else if (['Space', 'Tab', 'ArrowUp', 'ArrowDown'].includes(e.code)) e.preventDefault();
    };
    this.onKeyUp = (e) => {
      this.keys.delete(e.code);
      if (isKey('swing', e.code)) this.act('swingUp');
    };
    this.onBlur = () => { this.keys.clear(); if (this.phase === 'hold') this.act('cancel'); };
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('blur', this.onBlur);
    // mouse buttons and the wheel, as bound on the Controls page
    const mouseBound = (code) => Object.values(K).some((k) => k.includes(code));
    this.offMouse = mouseKeys(mouseBound, (code) => this.onKeyDown({ code, preventDefault() {}, repeat: false, target: null }), (code) => this.onKeyUp({ code }));
    // pointing with the mouse aims; a left click (when not bound to something else) holds the putt; dragging on a
    // touch screen turns the aim
    const cv = this.env.renderer.domElement;
    this.onDown = (e) => {
      if (this.paused || this.cardOpen) return;
      if (e.pointerType === 'mouse') {
        if (e.button === 0 && !mouseBound('Mouse0') && this.phase === 'aim') { this.aimAt(e.clientX, e.clientY); this.act('swing'); this.mouseHold = true; }
        return;
      }
      this.drag = { id: e.pointerId, x: e.clientX };
    };
    this.onMove = (e) => {
      if (e.pointerType === 'mouse') {
        if (e.target === cv && this.phase === 'aim' && !this.paused && !this.overview) { const d = Math.hypot(e.movementX || 0, e.movementY || 0); if (d > 0.5) this.aimAt(e.clientX, e.clientY); }
        return;
      }
      if (this.drag && this.drag.id === e.pointerId && (this.phase === 'aim' || this.phase === 'hold')) {
        const dx = e.clientX - this.drag.x; this.drag.x = e.clientX;
        this.heading += dx * 0.0045; this.aimDirty = true;
      }
    };
    this.onUp = (e) => {
      if (e.pointerType === 'mouse' && e.button === 0 && this.mouseHold) { this.mouseHold = false; this.act('swingUp'); }
      if (this.drag && this.drag.id === e.pointerId) this.drag = null;
    };
    cv.addEventListener('pointerdown', this.onDown);
    window.addEventListener('pointermove', this.onMove);
    window.addEventListener('pointerup', this.onUp);
    // the touch PUTT button: hold it down
    const putt = this.hud.$('.pp-putt');
    putt.addEventListener('pointerdown', (e) => { e.preventDefault(); this.act('swing'); });
    putt.addEventListener('pointerup', (e) => { e.preventDefault(); this.act('swingUp'); });
    putt.addEventListener('pointercancel', () => this.act('cancel'));
  }
  // aim the putt at the point on the course under the mouse
  aimAt(cx, cy) {
    const cam = this.view.camera, b = this.ball;
    if (!b) return;
    const ndc = V((cx / innerWidth) * 2 - 1, -(cy / innerHeight) * 2 + 1, 0.5).unproject(cam).sub(cam.position).normalize();
    if (ndc.y > -0.02) return;
    const k = (b.y - R - cam.position.y) / ndc.y, px = cam.position.x + ndc.x * k, pz = cam.position.z + ndc.z * k;
    if (Math.hypot(px - b.x, pz - b.z) < 0.06) return;
    this.heading = Math.atan2(px - b.x, -(pz - b.z));
    this.aimDirty = true; this.mouseAim = true;
  }
  act(a) {
    if (a === 'pause') { if (this.phase === 'done') return; this.paused = true; this.hud.pause(true); if (this.phase === 'hold') this.phase = 'aim'; return; }
    if (a === 'resume') { this.paused = false; this.hud.pause(false); this.stopCtl(); return; }
    if (a === 'quit') { this.paused = false; this.hud.pause(false); this.stopCtl(); this.cfg.onQuit && this.cfg.onQuit(); return; }
    if (a === 'controls') { const p = this.hud.$('.pp-pause'); p.classList.add('ctl'); this.stopCtl(); this.ctl = controlsTable(this.hud.$('.pp-ctl'), (on) => { this.capturing = on; }); return; }
    if (a === 'again') { this.cfg.onAgain && this.cfg.onAgain(); return; }
    if (a === 'done') { this.cfg.onEnd && this.cfg.onEnd(this.result); return; }
    if (this.paused) return;
    if (a === 'card' && this.phase === 'holeEnd') { this.t = 99; return; }
    if (a === 'card') { this.cardOpen = !this.cardOpen; this.hud.card(this.holes, this.players, this.k, this.cardOpen); return; }
    if (this.cardOpen && a !== 'swingUp') { this.cardOpen = false; this.hud.card(null, null, 0, false); if (this.phase !== 'holeEnd') return; }
    if (a === 'view') { this.overview = !this.overview; sfx.menu(); return; }
    if (a === 'swing') {
      if (this.phase === 'intro') { this.t = 99; return; }
      if (this.phase === 'holeEnd') { this.t = 99; return; }
      if (this.phase === 'aim') { this.phase = 'hold'; this.hold = 0; this.power = 0; this.overview = false; return; }
      return;
    }
    if (a === 'swingUp') { if (this.phase === 'hold') this.release(); return; }
    if (a === 'cancel') { if (this.phase === 'hold') { this.phase = 'aim'; this.hud.meter(true, 0, this.guide, this.meterLabel(0)); } }
  }
  stopCtl() { if (this.ctl) { this.ctl.dispose(); this.ctl = null; } this.capturing = false; }

  // ---------- the round's flow ----------
  start() {
    this.hud.show(true);
    this.loadHole(0);
  }
  loadHole(k) {
    this.k = k;
    this.phase = 'loading';
    const W = buildHole(this.holes[k]);
    this.W = W;
    this.view.loadHole(W);
    this.view.showAim(null);
    for (const G of this.golfers) showGolfer(G, false);
    this.cur = null;
    this.hud.setHole(W, k, this.holes.length);
    this.hud.tip('');
    // honours: the best score on the last hole goes first
    const order = this.players.map((p) => p.i);
    if (k > 0) order.sort((a, b) => (this.players[a].card[k - 1] ?? 9) - (this.players[b].card[k - 1] ?? 9) || a - b);
    this.order = order; this.oi = 0;
    this.phase = 'intro'; this.t = 0;
    this.cam.ready = false;
    this.ball = newBall(W.tee.x, W.tee.y + R, W.tee.z);
    this.heading = W.tee.heading;
    this.view.setBallColor(this.players[order[0]].color);
    this.view.setBall(this.ball.x, this.ball.y, this.ball.z, true);
    this.hud.banner(`Hole ${W.index + 1}`, `${W.name} · Par ${W.par}`, 'hole', 2.4);
    this.hud.players(this.players, order[0]);
    this.hud.stroke('');
    this.hud.meter(false);
    this.hud.help('');
    sfx.menu();
  }
  startTurn() {
    const W = this.W, p = this.players[this.order[this.oi]];
    this.cur = p; this.strokes = 0;
    this.ball = newBall(W.tee.x, W.tee.y + R, W.tee.z);
    this.last = { x: this.ball.x, y: this.ball.y, z: this.ball.z };
    this.heading = W.tee.heading;
    this.view.setBallColor(p.color);
    this.view.setBall(this.ball.x, this.ball.y, this.ball.z, true);
    this.cam.head = null;
    this.hud.players(this.players, p.i);
    if (this.players.length > 1) this.hud.banner(`${p.name}`, 'your turn', '', 1.4);
    this.hud.tip(this.strokes === 0 && this.oi === 0 ? W.tip : '');
    this.toAim();
  }
  toAim() {
    this.phase = 'aim'; this.t = 0;
    if (this.strokes > 0 || this.ball.x !== this.W.tee.x || this.ball.z !== this.W.tee.z) this.heading = this.autoHeading();
    this.cam.head = null;
    this.hud.stroke(`Stroke ${this.strokes + 1}${this.strokes >= MAX_STROKES - 1 ? ' · last one' : ''}`);
    this.aimDirty = true;
    this.placeGolfer();
    this.updateGuide();
    this.hud.meter(true, 0, this.guide, this.meterLabel(0));
    this.hud.help(this.helpText());
  }
  helpText() {
    const k = (a) => { const c = this.bind.keys[a] || []; return keyName(c[0] || c[1] || c[2] || ''); };
    return `<b>${k('aimLeft')} ${k('aimRight')}</b> or the mouse: aim · hold <b>${k('swing')}</b> or click, let go to putt · <b>${k('view')}</b> view the hole · <b>${k('card')}</b> card`;
  }
  meterLabel(p) {
    if (this.phase !== 'hold') return `Hold to putt${this.guide != null ? ' · the gold line is the strength for the hole' : ''}`;
    return `${Math.round(p * 100)}% · rolls about ${flatRoll(powerToSpeed(p)).toFixed(1)} m on the flat`;
  }
  // where to point after the ball stops: at the cup if there's a clear line, else as far along the hole's route as
  // can be seen from the ball
  clearLine(x0, z0, x1, z1) {
    const W = this.W;
    for (const w of W.walls) if (segDist(x0, z0, x1, z1, w.ax, w.az, w.bx, w.bz) < R + WT) return false;
    for (const bu of W.bumpers) if (pointSeg(bu.x, bu.z, x0, z0, x1, z1) < bu.r + R) return false;
    for (const p of W.blockers) for (let i = 1; i <= 10; i++) { const u = i / 10; if (inPoly(p, x0 + (x1 - x0) * u, z0 + (z1 - z0) * u)) return false; }
    for (const p of W.pits) for (let i = 1; i <= 10; i++) { const u = i / 10; if (inPoly(p, x0 + (x1 - x0) * u, z0 + (z1 - z0) * u)) return false; }
    return true;
  }
  autoHeading() {
    const W = this.W, b = this.ball, c = W.cup;
    const at = (x, z) => Math.atan2(x - b.x, -(z - b.z));
    if (this.clearLine(b.x, b.z, c.x, c.z)) return at(c.x, c.z);
    // the nearest point on the route, then the furthest point beyond it that can be seen
    const P = W.path.map((p, i) => (i === W.path.length - 1 ? [c.x, c.z] : p));
    let best = { d: Infinity, i: 0, u: 0 };
    for (let i = 0; i < P.length - 1; i++) {
      const [ax, az] = P[i], [bx, bz] = P[i + 1], dx = bx - ax, dz = bz - az, L2 = dx * dx + dz * dz || 1;
      const u = clamp(((b.x - ax) * dx + (b.z - az) * dz) / L2, 0, 1), d = Math.hypot(ax + dx * u - b.x, az + dz * u - b.z);
      if (d < best.d) best = { d, i, u };
    }
    let aim = null;
    for (let i = best.i; i < P.length - 1; i++) {
      const [ax, az] = P[i], [bx, bz] = P[i + 1], L = Math.hypot(bx - ax, bz - az);
      for (let s = i === best.i ? best.u * L + 0.15 : 0; s <= L; s += 0.1) {
        const x = ax + (bx - ax) * (s / L), z = az + (bz - az) * (s / L);
        if (Math.hypot(x - b.x, z - b.z) > 0.25 && this.clearLine(b.x, b.z, x, z)) aim = [x, z];
      }
    }
    if (aim) return at(aim[0], aim[1]);
    const [nx, nz] = P[Math.min(P.length - 1, best.i + 1)];
    return at(nx, nz);
  }
  // the gold line on the meter: the strength to roll to the cup, when there's a clear line to it
  updateGuide() {
    this.guide = null;
    if (this.assist === 'none' || !this.ball) return;
    const W = this.W, b = this.ball, c = W.cup, d = Math.hypot(c.x - b.x, c.z - b.z);
    if (Math.abs(c.y - (b.y - R)) > 0.03) return;
    if (!this.clearLine(b.x, b.z, c.x, c.z)) return;
    for (const r of W.rails) if (r.kind === 'pipe' && pointSeg(r.mouth.x, r.mouth.z, b.x, b.z, c.x, c.z) < r.mouth.r + R) return;
    for (const s of W.pads) if (s.mat === 'sand' && s.contains((b.x + c.x) / 2, (b.z + c.z) / 2)) return;
    this.guide = speedToPower(speedFor(d + 0.2));
  }
  release() {
    const p = this.power;
    this.phase = 'stroke'; this.t = 0;
    this.shotSpeed = powerToSpeed(p);
    this.shotHeading = this.heading;
    this.view.showAim(null);
    this.hud.meter(true, p, this.guide, `${Math.round(p * 100)}%`);
    this.hud.tip('');
    const G = this.curG;
    if (G && G.visible) { this.impactAt = startSwing(G, 'putt', clamp(p * 1.1, 0.1, 1)) / 1.7; }
    else this.impactAt = 0.08;
  }
  hit() {
    this.last = { x: this.ball.x, y: this.ball.y, z: this.ball.z };
    strike(this.W, this.ball, this.shotHeading, this.shotSpeed);
    this.strokes++;
    this.phase = 'roll'; this.t = 0; this.restT = 0;
    this.cam.vdir.set(Math.sin(this.shotHeading), 0, -Math.cos(this.shotHeading));
    sfx.strike('putt', 0.5 + this.shotSpeed / MAX_SPEED);
    this.hud.stroke(`Stroke ${this.strokes}`);
    this.hud.help('');
    setTimeout(() => { if (this.phase === 'roll') this.hud.meter(false); }, 500);
  }
  // after the ball stops: the next putt, a penalty, or the hole is over
  settle() {
    const b = this.ball;
    if (b.mode === 'holed') return this.holed();
    if (b.mode === 'out') {
      this.strokes++;
      this.hud.banner(b.out === 'splash' ? 'Splash!' : 'Out of bounds', 'one shot penalty · back to where you played from', 'bad', 2);
      if (b.out !== 'splash') sfx.groan();
      this.phase = 'penalty'; this.t = 0;
      return;
    }
    if (this.strokes >= MAX_STROKES) return this.maxed();
    this.toAim();
  }
  holed() {
    const W = this.W, p = this.cur, s = this.strokes, d = s - W.par;
    this.phase = 'holed'; this.t = 0;
    const name = s === 1 ? 'Hole in one!' : scoreName(d, s);
    this.hud.banner(name, `${p.name} · ${s} shot${s > 1 ? 's' : ''}`, d < 0 || s === 1 ? 'good' : '', 2.4);
    sfx.cup();
    if (s === 1) { sfx.applause(1.4); sfx.cheer(1); p.aces++; } else if (d < 0) sfx.applause(0.7); else if (d === 0) sfx.applause(0.25);
    const G = this.curG;
    if (G && G.visible) { G.state = d <= 0 ? 'cheer' : 'idle'; G.t = 0; }
  }
  maxed() {
    this.phase = 'holed'; this.t = 0;
    this.strokes = MAX_STROKES;
    this.hud.banner('Six shots', 'the most on any hole: on to the next', '', 2.2);
  }
  nextPlayer() {
    const p = this.cur;
    p.card[this.k] = Math.min(MAX_STROKES, this.strokes);
    p.total = p.card.reduce((a, s) => a + (s || 0), 0);
    p.played = p.card.filter((s) => s != null).length;
    p.toPar = p.card.reduce((a, s, i) => a + (s == null ? 0 : s - HOLES[this.holes[i]].par), 0);
    this.hud.players(this.players, p.i);
    for (const G of this.golfers) showGolfer(G, false);
    this.oi++;
    if (this.oi < this.order.length) { this.startTurn(); return; }
    // everyone is done: the card, then the next hole
    this.phase = 'holeEnd'; this.t = 0;
    this.cardOpen = true;
    this.hud.card(this.holes, this.players, this.k, true);
    this.hud.meter(false); this.hud.help(''); this.hud.tip(''); this.hud.stroke('');
  }
  nextHole() {
    this.cardOpen = false; this.hud.card(null, null, 0, false);
    if (this.k + 1 < this.holes.length) { this.loadHole(this.k + 1); return; }
    this.finish();
  }
  finish() {
    this.phase = 'done';
    const par = this.holes.reduce((a, h) => a + HOLES[h].par, 0);
    const ranked = [...this.players].sort((a, b) => a.total - b.total);
    const tied = this.players.length > 1 && ranked[1].total === ranked[0].total;
    this.result = { players: this.players.map((p) => ({ name: p.name, total: p.total, toPar: p.toPar, card: p.card.slice(), aces: p.aces, human: true })), holes: this.holes.slice(), par, winner: tied ? null : ranked[0].name, winnerIdx: tied ? -1 : ranked[0].i };
    const rows = ranked.map((p, i) => `<tr><td>${i + 1}</td><td><i style="background:${p.color}"></i>${esc(p.name)}</td><td class="n">${p.total}</td><td class="n"><b class="${p.toPar < 0 ? 'under' : p.toPar > 0 ? 'over' : ''}">${toParText(p.toPar)}</b></td><td class="n">${p.aces ? `${p.aces} ⛳` : ''}</td></tr>`).join('');
    const me = this.players[0];
    const title = this.players.length > 1 ? (tied ? 'A tie at the top!' : ranked[0] === me && /^you$/i.test(me.name) ? 'You win!' : `${ranked[0].name} wins!`) : me.toPar < 0 ? 'Under par!' : me.toPar === 0 ? 'Level par' : 'Round complete';
    this.hud.end(`<div class="pp-ebox"><small>PUTT PARK · ${this.holes.length} hole${this.holes.length > 1 ? 's' : ''} · par ${par}</small><h2>${esc(title)}</h2><table>${rows}</table>
      <div class="soc-row end"><button type="button" class="soc-btn" data-act="card">Scorecard</button><button type="button" class="soc-btn" data-act="again">Play again</button><button type="button" class="soc-btn primary" data-act="done">Done</button></div></div>`);
    this.hud.meter(false); this.hud.help(''); this.hud.tip(''); this.hud.stroke('');
    sfx.applause(0.8);
  }

  // ---------- the golfer ----------
  get curG() { return this.cur ? this.golfers[this.cur.i] : null; }
  placeGolfer() {
    for (const G of this.golfers) showGolfer(G, false);
    const G = this.curG, b = this.ball, W = this.W;
    if (!G) return;
    const ground = b.y - R;
    addressSpot(G, b.x, b.z, ground, this.heading);
    // only where their shoes can really go: on the carpet or the grass at the ball's level, not on a rail, in the
    // river, in a flower bed, inside the windmill or the loop. Standing just outside the rail is fine, so step back a
    // touch if a toe would be on it
    const f = G.root.position, c = Math.cos(G.facing), sn = Math.sin(G.facing);
    const at = (lx, lz, back) => [f.x + lx * c + (lz - back) * sn, f.z - lx * sn + (lz - back) * c];
    const fits = (back) => {
      for (const lx of [-0.18, -0.08, 0.08, 0.18]) for (const lz of [-0.12, 0.02, 0.16]) {
        const [x, z] = at(lx, lz, back);
        if (!this.standable(x, z, ground)) return false;
      }
      return true;
    };
    let ok = false;
    for (let back = 0; back <= 0.061; back += 0.02) if (fits(back)) { ok = true; if (back) { const [x, z] = at(0, 0, back); f.x = x; f.z = z; } break; }
    G.root.position.y = ground;
    G.state = 'address'; G.swing = null; G.t = 0;
    showGolfer(G, ok);
    this.ballStart.set(b.x, b.y, b.z);
  }

  standable(x, z, ground) {
    const W = this.W;
    const s = surfaceBelow(W, x, z, ground + 0.06);
    if (!s || Math.abs(s.h - ground) > 0.04 || s.pad.mat === 'water') return false;
    if (W.pits.some((p) => inPoly(p, x, z)) || W.blockers.some((p) => inPoly(p, x, z))) return false;
    for (const w of W.walls) if (w.vis !== false && pointSeg(x, z, w.ax, w.az, w.bx, w.bz) < WT + 0.012) return false;
    if (W.bumpers.some((bu) => Math.hypot(bu.x - x, bu.z - z) < bu.r + 0.02)) return false;
    if (W.rails.some((r) => r.kind === 'pipe' && Math.hypot(r.mouth.x - x, r.mouth.z - z) < 0.12)) return false;
    if (Math.hypot(W.cup.x - x, W.cup.z - z) < CUP_R + 0.03) return false;
    for (const d of W.deco) {
      const dx = x - d.x, dz = z - d.z;
      const rect = (hl, hw, rot = 0) => { const cr = Math.cos(rot || 0), sr = Math.sin(rot || 0), u = dx * cr - dz * sr, v = dx * sr + dz * cr; return Math.abs(u) < hl && Math.abs(v) < hw; };
      const circ = (r) => dx * dx + dz * dz < r * r;
      if (d.kind === 'bed' ? rect((d.len || 2) / 2 + 0.04, 0.22, d.rot) : d.kind === 'bench' ? rect(0.5, 0.2, d.rot) : d.kind === 'tower' ? rect(0.45 * (d.s || 1), 0.45 * (d.s || 1)) : d.kind === 'arch' ? (Math.hypot(dx - 0.9, dz) < 0.1 || Math.hypot(dx + 0.9, dz) < 0.1) : circ(d.kind === 'tree' ? 0.45 : d.kind === 'mesa' ? 0.95 * (d.s || 1) : d.kind === 'rock' ? (d.s || 0.3) : d.kind === 'cactus' ? 0.22 : 0.08)) return false;
    }
    return true;
  }

  // ---------- each frame ----------
  frame(dtIn) {
    const dt = Math.min(0.05, dtIn);
    const run = !this.paused;
    if (run) { this.t += dt; this.wt += dt; }
    const W = this.W;
    if (run && W) {
      switch (this.phase) {
        case 'intro': if (this.t > 2.6) this.startTurn(); break;
        case 'aim': this.updateAim(dt); if (poke(W, this.ball, this.wt)) { this.phase = 'roll'; this.t = 0; this.restT = 0; this.view.showAim(null); this.hud.meter(false); } break;
        case 'hold': {
          this.updateAim(dt);
          this.hold += dt;
          const u = this.hold / ROUND_UP, p = 1 - Math.abs((u % 2) - 1);
          this.power = p;
          this.hud.meter(true, p, this.guide, this.meterLabel(p));
          if (this.assist !== 'none' && (this.t - (this.lastPrev || 0) > 0.05)) { this.lastPrev = this.t; this.drawPreview(powerToSpeed(p)); }
          if (poke(W, this.ball, this.wt)) { this.phase = 'roll'; this.t = 0; this.restT = 0; this.view.showAim(null); this.hud.meter(false); }
          break;
        }
        case 'stroke': if (this.t >= this.impactAt) this.hit(); break;
        case 'roll': this.simulate(dt); break;
        case 'penalty':
          if (this.t > 1.6) {
            Object.assign(this.ball, newBall(this.last.x, this.last.y, this.last.z));
            this.view.belowY = null;
            if (this.strokes >= MAX_STROKES) this.maxed(); else this.toAim();
          }
          break;
        case 'holed': if (this.t > 2.4) this.nextPlayer(); break;
        case 'holeEnd': if (this.t > 5) this.nextHole(); break;
        default: break;
      }
    }
    // the ball
    const b = this.ball;
    if (b) {
      const dx = b.x - this.ballPos.x, dz = b.z - this.ballPos.z;
      this.ballPos.set(b.x, b.y, b.z);
      const s = W ? surfaceBelow(W, b.x, b.z, b.y) : null;
      this.view.belowY = s ? s.h : null;
      this.view.setBall(b.x, b.y, b.z, b.mode !== 'holed', b.mode === 'rail' ? 0 : dx, b.mode === 'rail' ? 0 : dz);
    }
    // the golfer
    const G = this.curG;
    if (G && G.visible && run) {
      const sp = this.phase === 'stroke' ? 1.7 : 1;
      if (G.state === 'swing' && G.swing && G.swing.t > G.swing.impactAt + (G.swing.fwd || 0.5) + 1.0) { G.state = 'idle'; G.t = 0; }
      const ground = this.ballStart.y - R, dir = V(Math.sin(this.heading), 0, -Math.cos(this.heading));
      animateGolfer(G, dt * sp, { ball: this.ballPos, ballStart: this.ballStart, target: this.ballStart.clone().addScaledVector(dir, 2), lookAt: this.ballPos, ground: () => ground });
    }
    this.updateCamera(run ? dt : 0);
    this.view.update(run ? dt : 0, this.wt);
    this.view.render();
    this.hud.tick(dt);
  }
  updateAim(dt) {
    const K = this.bind.keys, held = (a) => (K[a] || []).some((c) => c && this.keys.has(c));
    const fine = held('fine');
    const rate = fine ? 0.22 : 0.85;
    let turn = 0;
    if (held('aimLeft')) turn -= 1;
    if (held('aimRight')) turn += 1;
    // a controller's left stick
    const pad = navigator.getGamepads ? [...navigator.getGamepads()].find((g) => g && g.connected) : null;
    if (pad) {
      const x = pad.axes[0] || 0;
      if (Math.abs(x) > 0.15) turn += x * Math.abs(x);
      const P = this.bind.pad, pressed = (a) => P[a] != null && P[a] >= 0 && pad.buttons[P[a]] && pad.buttons[P[a]].pressed;
      if (pressed('aimLeft')) turn -= 1;
      if (pressed('aimRight')) turn += 1;
      const sw = pressed('swing');
      if (sw && !this.padSwing) this.act('swing');
      if (!sw && this.padSwing) this.act('swingUp');
      this.padSwing = sw;
      const vw = pressed('view'); if (vw && !this.padView) this.act('view'); this.padView = vw;
      const cd = pressed('card'); if (cd && !this.padCard) this.act('card'); this.padCard = cd;
      const st = pad.buttons[9] && pad.buttons[9].pressed; if (st && !this.padStart) this.act('pause'); this.padStart = st;
    }
    if (turn) { this.heading += turn * rate * dt; this.aimDirty = true; this.mouseAim = false; }
    if (this.aimDirty && this.phase === 'aim') {
      this.aimDirty = false;
      this.placeGolfer();
      this.drawPreview(this.guide != null ? powerToSpeed(this.guide) : 2.2);
    } else if (this.aimDirty) { this.aimDirty = false; const G = this.curG; if (G && G.visible) addressSpot(G, this.ball.x, this.ball.z, this.ball.y - R, this.heading); }
  }
  drawPreview(speed) {
    const len = this.assist === 'full' ? 4 : this.assist === 'partial' ? 2 : 0.5;
    const hits = this.assist === 'full' ? 2 : this.assist === 'partial' ? 1 : 0;
    const r = preview(this.W, this.ball, this.heading, speed, this.wt, len, hits);
    this.view.showAim(r.pts, this.assist === 'full' && this.phase === 'hold' && r.end === 'rest');
  }
  simulate(dt) {
    const W = this.W, b = this.ball;
    let n = Math.round(dt / DT);
    const t0 = this.wt - dt;
    for (let i = 0; i < n && moving(b); i++) step(W, b, t0 + i * DT, DT);
    for (const e of b.events) this.onEvent(e);
    b.events.length = 0;
    if (!moving(b)) {
      this.restT += dt;
      if (this.restT > (b.mode === 'holed' ? 0.1 : b.mode === 'out' ? 0.5 : 0.35)) this.settle();
    }
  }
  onEvent(e) {
    const now = performance.now();
    const quiet = (k, ms) => { if ((this.lastSfx || {})[k] > now - ms) return true; (this.lastSfx = this.lastSfx || {})[k] = now; return false; };
    switch (e.k) {
      case 'wall': if (!quiet('wall', 70)) sfx.tap(clamp(e.s / 3, 0.1, 1)); break;
      case 'bump': this.view.flashBumper(e.i); if (!quiet('bump', 90)) sfx.boing(); break;
      case 'post': if (!quiet('post', 90)) sfx.knock(); break;
      case 'mover': if (!quiet('mover', 120)) sfx.knock(); break;
      case 'lip': sfx.lip(); if (this.phase === 'roll') sfx.ooh(); break;
      case 'cup': break;
      case 'holed': break;
      case 'splash': sfx.splash(); break;
      case 'land': if (e.s > 0.4 && !quiet('land', 120)) sfx.land(clamp(e.s / 3, 0.2, 1)); break;
      case 'loop': sfx.whoosh(0.9); this.onRail = 'loop'; break;
      case 'railOut': if (this.onRail === 'loop' && e.i === 1) { this.hud.banner('Loop the loop!', '', 'good', 1.2); this.loopHold = 0.5; } this.onRail = null; break;
      case 'fall': sfx.ooh(); this.onRail = null; this.hud.banner('Not enough speed', 'hit it harder for the loop', 'bad', 1.4); break;
      case 'pipe': sfx.tube(); this.onRail = 'pipe'; break;
      case 'boost': sfx.zoom(); break;
      default: break;
    }
  }

  // ---------- the camera ----------
  aimCamHeading(h) {
    if (this.cam.head == null) this.cam.head = h;
    const d = Math.atan2(Math.sin(h - this.cam.head), Math.cos(h - this.cam.head));
    const dz = this.mouseAim ? 0.55 : 0.3;
    if (Math.abs(d) > dz) this.cam.head += (Math.abs(d) - dz) * Math.sign(d);
    return this.cam.head;
  }
  overviewCam(out, look) {
    const B = this.W.bounds, cx = (B.minX + B.maxX) / 2, cz = (B.minZ + B.maxZ) / 2;
    const span = Math.max(B.maxX - B.minX, B.maxZ - B.minZ);
    const t = this.W.tee, h = t.heading, dx = Math.sin(h), dz = -Math.cos(h);
    const aspect = this.view.camera.aspect || 1.6;
    const H = span * (aspect < 1 ? 1.35 : 0.95) + 1.2;
    out.set(cx - dx * H * 0.55, H, cz - dz * H * 0.55);
    look.set(cx + dx * 0.2, 0, cz + dz * 0.2);
  }
  blocked(x0, z0, x1, z1) {
    for (const p of this.W.blockers) for (let i = 0; i <= 8; i++) { const u = i / 8; if (inPoly(p, x0 + (x1 - x0) * u, z0 + (z1 - z0) * u)) return true; }
    return false;
  }
  updateCamera(dt) {
    const cam = this.view.camera, C = this.cam, b = this.ball, W = this.W;
    if (!W || !b) return;
    const want = V(), look = V();
    let k = 4;
    const aiming = this.phase === 'aim' || this.phase === 'hold' || this.phase === 'stroke' || this.phase === 'penalty';
    const behind = (head, dist, up) => {
      const dx = Math.sin(head), dz = -Math.cos(head);
      want.set(b.x - dx * dist, b.y + up, b.z - dz * dist);
      look.set(b.x + dx * 1.3, b.y - 0.1, b.z + dz * 1.3);
      if (this.blocked(b.x, b.z, want.x, want.z)) { want.set(b.x - dx * 0.7, b.y + 1.5, b.z - dz * 0.7); look.set(b.x + dx * 0.9, b.y - 0.1, b.z + dz * 0.9); }
    };
    if (this.phase === 'intro' || this.phase === 'loading') {
      const o = V(), ol = V();
      this.overviewCam(o, ol);
      behind(W.tee.heading, 1.9, 1.0);
      const u = sm(clamp((this.t - 0.8) / 1.8, 0, 1));
      want.lerpVectors(o, want, u); look.lerpVectors(ol, look, u);
      if (!C.ready) { C.pos.copy(want); C.look.copy(look); C.ready = true; }
      k = 30;
    } else if (this.overview || this.phase === 'holeEnd' || this.phase === 'done') {
      this.overviewCam(want, look);
      k = 3;
    } else if (aiming) {
      behind(this.aimCamHeading(this.heading), 1.9, 1.0);
      k = this.phase === 'stroke' ? 6 : 5;
    } else {
      // following the ball: from behind the way it is going, higher when it flies; side-on for the loop
      const sp = Math.hypot(b.vx, b.vz);
      if (b.mode === 'rail' && b.rail && b.rail.kind === 'loop') this.loopVis = b.rail.vis;
      if (this.loopVis && (b.mode === 'rail' || this.loopHold > 0)) {
        // the loop from in front and to one side, so you see the ball go all the way round
        const v = this.loopVis;
        this.loopHold -= dt;
        want.set(v.x - v.dx * 1.35 - v.sx * 0.9, v.y + v.Rl + 0.55, v.z - v.dz * 1.35 - v.sz * 0.9);
        look.set(v.x + v.sx * v.wOff * 0.5, v.y + v.Rl * 0.8, v.z + v.sz * v.wOff * 0.5);
        k = 2.5;
      } else {
        this.loopVis = null;
        if (sp > 0.25 && b.mode !== 'rail') C.vdir.lerp(V(b.vx / sp, 0, b.vz / sp), clamp(dt * 3, 0, 1)).normalize();
        const up = b.mode === 'air' || b.mode === 'rail' ? 1.15 : 0.85, back = b.mode === 'rail' ? 1.4 : 1.5;
        want.set(b.x - C.vdir.x * back, b.y + up, b.z - C.vdir.z * back);
        look.set(b.x + C.vdir.x * 0.4, b.y, b.z + C.vdir.z * 0.4);
        if (this.blocked(b.x, b.z, want.x, want.z)) want.set(b.x - C.vdir.x * 0.5, b.y + 1.3, b.z - C.vdir.z * 0.5);
        k = b.mode === 'rail' ? 2.5 : 3;
      }
    }
    // never under the carpet or the ground
    const s = surfaceBelow(W, want.x, want.z, want.y + 2);
    want.y = Math.max(want.y, (s ? s.h : 0) + 0.18);
    const f = 1 - Math.exp(-k * dt);
    if (!C.ready) { C.pos.copy(want); C.look.copy(look); C.ready = true; }
    else { C.pos.lerp(want, f); C.look.lerp(look, f); }
    cam.position.copy(C.pos);
    cam.lookAt(C.look);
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
    this.stopCtl();
    for (const G of this.golfers) { disposeGolfer(this.view.scene, G); if (G.club && G.club.parent) G.club.parent.remove(G.club); }
    this.view.dispose();
    this.hud.dispose();
  }
}

// distances in the plane: point to segment, and segment to segment
function pointSeg(px, pz, ax, az, bx, bz) {
  const dx = bx - ax, dz = bz - az, L2 = dx * dx + dz * dz;
  const u = L2 ? clamp(((px - ax) * dx + (pz - az) * dz) / L2, 0, 1) : 0;
  return Math.hypot(px - ax - dx * u, pz - az - dz * u);
}
function segDist(ax, az, bx, bz, cx, cz, dx, dz) {
  const cross = (x1, z1, x2, z2) => x1 * z2 - z1 * x2;
  const d1 = cross(bx - ax, bz - az, cx - ax, cz - az), d2 = cross(bx - ax, bz - az, dx - ax, dz - az);
  const d3 = cross(dx - cx, dz - cz, ax - cx, az - cz), d4 = cross(dx - cx, dz - cz, bx - cx, bz - cz);
  if (((d1 > 0) !== (d2 > 0)) && ((d3 > 0) !== (d4 > 0))) return 0;
  return Math.min(pointSeg(ax, az, cx, cz, dx, dz), pointSeg(bx, bz, cx, cz, dx, dz), pointSeg(cx, cz, ax, az, bx, bz), pointSeg(dx, dz, ax, az, bx, bz));
}
