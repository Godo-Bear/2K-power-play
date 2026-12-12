// Signing cutscenes: when a player joins your team (signed as a free agent, drafted, traded for, or your own career player
// arriving) the arena fills up, he walks out to centre court, shakes hands with the coach, the two of them hold up his
// jersey for the cameras, and the fans go wild. It has its own small renderer (like the Move Guide) and uses the game's
// own arena, crowd, effects and player models, so the new man looks exactly as he will in your games.
import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { Player } from './player.js';
import { applyCustomPlayer, updateCustomPlayer } from './assets.js';
import { buildArena } from './arena.js';
import { FX } from './fx.js';
import { sfx, setQuiet, isQuiet } from './audio.js';

const V = (x, y, z) => new THREE.Vector3(x, y, z);
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const smooth = (u) => { u = clamp(u, 0, 1); return u * u * (3 - 2 * u); };
const norm = (a) => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const mir = (d) => [-d[0], d[1], d[2]];
const esc = (t) => String(t ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

const KINDS = {
  signed: { tag: 'New signing', stamp: 'Signed' },
  drafted: { tag: 'Draft pick', stamp: 'Drafted' },
  traded: { tag: 'Trade complete', stamp: 'Traded' },
  joined: { tag: 'A new career', stamp: 'Signed' },
};
// The story, in seconds: he walks out, the handshake, the fans, the jersey, his close-up, then the card
const T = { walk: 0.3, track: 3.0, shake: 5.6, fans: 8.4, jersey: 9.6, hero: 12.4, card: 14.6 };
const START = V(-7.6, 0, 3.4), SPOT = V(-0.42, 0, 0), COACH = V(0.42, 0, 0);
const WALK = 1.7;                                   // m/s: an easy, confident walk

// Arm poses, in the player's own space (+x is his left, +z his front): [upper arm, forearm]
const REST_L = [norm([0.1, -0.98, 0.12]), norm([0.06, -0.96, 0.26])];
const REST_R = [mir(REST_L[0]), mir(REST_L[1])];
const SHAKE_UP = norm([-0.15, -0.75, 0.64]);        // right upper arm for a handshake: the elbow in front of him ('ball' aims the forearm)
const HOLD_UP_L = norm([0.25, -0.35, 0.9]);         // left upper arm holding up one shoulder of the jersey

const RATINGS = { three: 70, mid: 70, inside: 70, dunk: 70, pass: 70, handle: 70, speed: 70, def: 70, steal: 70, block: 70, reb: 70 };
const homeKit = (t) => ({
  jerseyColor: t.homeStyle === 'color' ? t.primary : '#f5f5f5', trimColor: t.homeStyle === 'color' ? (t.accent || t.secondary) : t.primary,
  shortsColor: t.shorts || null, human: false, isUser: true, isHome: true, tac: {}, skill: 0, dir: 1, data: t,
});

let active = null;
export const signingActive = () => !!active;
// A button press from the game's own input (a gamepad): skip to the card, then carry on
export function signingPress() { if (active) active.press(); }
export const signingForTests = () => active;   // test hook: step the story frame by frame

// opts: { player (roster data), team (your team's data), from (where he came from, optional), kind ('signed' | 'drafted' |
// 'traded' | 'joined'), detail (a line for the card, like the contract), quality (the graphics setting), courtStyle }.
// Resolves when it is over (true), or straight away (false) when it cannot run.
export function playSigning(opts) {
  if (active) return Promise.resolve(false);
  return new Promise((resolve) => {
    try { active = new Signing(opts, resolve); } catch (e) { console.warn('signing cutscene unavailable', e); active = null; resolve(false); }
  });
}

class Signing {
  constructor(opts, resolve) {
    this.opts = opts; this.resolve = resolve;
    const team = this.team = opts.team, p = opts.player, K = this.K = KINDS[opts.kind] || KINDS.signed;
    this.cues = []; this.t = -0.35; this.clock = 0; this.closing = -1; this.wasQuiet = isQuiet();
    // ----- the page on top: the picture, letterbox bars, the TV graphics and the card -----
    const el = this.el = document.createElement('div');
    el.className = 'sg';
    el.style.setProperty('--sg-a', team.primary); el.style.setProperty('--sg-b', team.accent || team.secondary || '#ffffff');
    const ht = p.height ? `${p.height.toFixed(2)} m` : '';
    el.innerHTML = `<canvas class="sg-cv" aria-hidden="true"></canvas><div class="sg-fade"></div>
      <div class="sg-bar sg-top"></div><div class="sg-bar sg-bot"></div>
      <div class="sg-tag"><span class="sg-live">Live</span>${esc(K.tag)} · ${esc(team.city)} ${esc(team.name)}</div>
      <div class="sg-lower" role="status"><div class="sg-l1">${esc(K.tag)}</div><div class="sg-l2">${esc(p.first)} <b>${esc(p.last)}</b></div>
        <div class="sg-l3">${esc(p.pos)} · ${p.ovr} OVR${p.age ? ` · Age ${p.age}` : ''}${p.number != null ? ` · #${p.number}` : ''}</div></div>
      <div class="sg-card" role="dialog" aria-label="${esc(K.stamp)}: ${esc(p.first)} ${esc(p.last)}">
        <div class="sg-stamp">${esc(K.stamp)}</div>
        <div class="sg-head"><div class="sg-ovr"><b>${p.ovr}</b><span>${esc(p.pos)}</span></div>
          <div><div class="sg-nm">${esc(p.first)} <b>${esc(p.last)}</b></div><div class="sg-tm">${esc(team.city)} ${esc(team.name)}</div></div></div>
        <ul class="sg-facts">${p.age ? `<li><span>Age</span><b>${p.age}</b></li>` : ''}${p.number != null ? `<li><span>Number</span><b>#${p.number}</b></li>` : ''}${ht ? `<li><span>Height</span><b>${ht}</b></li>` : ''}${p.pot && p.pot > p.ovr ? `<li><span>Potential</span><b>${p.pot}</b></li>` : ''}</ul>
        ${opts.detail ? `<p class="sg-det">${esc(opts.detail)}</p>` : ''}
        <button type="button" class="primary sg-go">Continue</button></div>
      <button type="button" class="sg-skip">Skip ▸</button>`;
    document.body.appendChild(el);
    this.canvas = el.querySelector('.sg-cv');
    el.querySelector('.sg-skip').addEventListener('click', () => this.skip());
    el.querySelector('.sg-go').addEventListener('click', () => this.close());
    this.onKey = (e) => {
      if (!['Enter', ' ', 'Escape'].includes(e.key)) return;
      e.preventDefault(); e.stopPropagation();
      this.press();
    };
    document.addEventListener('keydown', this.onKey, true);
    try { this.build(); } catch (e) { this.teardown(); throw e; }
    setQuiet(false);                                 // the menus mute the crowd: this is its moment
    requestAnimationFrame(() => el.classList.add('on'));
    this.last = performance.now();
    const loop = (now) => { if (!this.el) return; this.raf = requestAnimationFrame(loop); this.frame(now); };
    this.raf = requestAnimationFrame(loop);
  }

  // ----- the 3D world -----
  build() {
    const o = this.opts, low = o.quality === 'low';
    const renderer = this.renderer = new THREE.WebGLRenderer({ canvas: this.canvas, antialias: !low, powerPreference: 'high-performance' });
    renderer.setPixelRatio(Math.min(low ? 1 : o.quality === 'medium' ? 1.25 : 1.75, window.devicePixelRatio || 1));
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMappingExposure = 1.0;
    renderer.shadowMap.enabled = !low;
    renderer.shadowMap.type = THREE.PCFShadowMap;
    const scene = this.scene = new THREE.Scene();
    scene.background = new THREE.Color(0x05070c);
    const pmrem = new THREE.PMREMGenerator(renderer);
    scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture; scene.environmentIntensity = 0.6;
    pmrem.dispose();
    this.camera = new THREE.PerspectiveCamera(38, 16 / 9, 0.1, 220);

    // Your arena, packed (copies of the stand and court models: the game's own stay where they are)
    const team = this.team, away = o.from || team;
    const arena = this.arena = buildArena(scene, team, away, { courtStyle: o.courtStyle, copy: true });
    if (o.quality === 'medium' && arena.key.shadow) arena.key.shadow.mapSize.set(1024, 1024);
    this.drawJumbo();
    this.fx = new FX(scene, arena);
    this.fx.flashRate = 2.5;

    // The new man, in your home kit, and the coach in a dark team polo
    const pd = o.player;
    const hero = this.hero = new Player({ height: 2.0, ...pd, ratings: { ...RATINGS, ...(pd.ratings || {}) }, bench: false, energy: 1 }, homeKit(team), 1, scene);
    const staff = { id: 'STAFF', city: team.city, name: team.name, primary: '#1f2533', secondary: '#1f2533', accent: '#c9ced8', noDecals: true, homeStyle: 'color', logo: team.logo };
    const coach = this.coach = new Player({ first: 'Head', last: 'Coach', pos: 'SF', number: 0, height: 1.9, skin: o.coachSkin || '#8d5524', hair: '#2b2b2b', hairStyle: 2, beard: 1, ratings: { ...RATINGS }, bench: false, energy: 1 },
      { ...homeKit(staff), jerseyColor: '#232a3a', trimColor: '#232a3a', shortsColor: '#1a1f2b' }, 2, scene);
    for (const a of [hero, coach]) {
      applyCustomPlayer(a);
      if (a.marker) a.marker.visible = false;
      a.state = 'idle';
    }
    hero.pos.copy(START); hero.facing = hero.targetFacing = Math.atan2(SPOT.x - START.x, SPOT.z - START.z);
    coach.pos.copy(COACH); coach.facing = coach.targetFacing = -Math.PI / 2;
    this.arrived = false;

    // The jersey they hold up: the back of his shirt, name and number, in your home colours
    this.jersey = this.makeJersey(homeKit(team), pd);
    scene.add(this.jersey);

    this.resize();
    this.onResize = () => this.resize();
    window.addEventListener('resize', this.onResize);

    // What happens when (sounds, the crowd, the TV graphics)
    const A = team.primary, B = team.secondary || '#ffffff';
    this.cue(0, () => { sfx.cheer(0.6); this.fx.crowdFlashes(40); });
    this.cue(0.8, () => this.el.classList.add('lower'));
    this.cue(T.track, () => sfx.clap(4));
    this.cue(T.shake, () => { this.arena.react('stand'); this.fx.crowdFlashes(140); sfx.cheer(0.9); });
    this.cue(T.shake + 0.5, () => this.el.classList.remove('lower'));
    this.cue(T.fans, () => { this.arena.react('stand'); this.fx.crowdFlashes(240); sfx.cheer(1); sfx.clap(6); });
    this.cue(T.jersey, () => {
      this.fx.celebrate([A, B, '#ffffff', team.accent || A]);
      for (const q of this.fx.conf) { q.x = (Math.random() - 0.5) * 10; q.z = (Math.random() - 0.5) * 8; q.y = 3 + Math.random() * 7; q.vy = 0.7 + Math.random() * 0.9; }
      this.fx.crowdFlashes(160); sfx.cheer(1);
    });
    this.cue(T.hero, () => { this.arena.react('stand'); this.fx.crowdFlashes(120); sfx.cheer(0.8); this.coach.pos.set(2.3, 0, -1.1); this.coach.vel.set(0, 0, 0); });
    this.cue(T.card, () => { this.el.classList.add('card'); sfx.levelUp(); const b = this.el.querySelector('.sg-go'); if (b) b.focus({ preventScroll: true }); });
  }
  cue(at, fn) { this.cues.push({ at, fn, done: false }); }

  drawJumbo() {
    const j = this.arena.jumbo, g = j.canvas.getContext('2d'), w = 1024, h = 512, p = this.opts.player, team = this.team;
    g.fillStyle = '#05070c'; g.fillRect(0, 0, w, h);
    g.fillStyle = team.primary; g.fillRect(0, 0, w, 96); g.fillRect(0, h - 40, w, 40);
    g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillStyle = '#ffffff';
    g.font = '900 64px "Arial Black", Impact, sans-serif';
    g.fillText('WELCOME', w / 2, 50);
    const last = String(p.last || '').toUpperCase();
    let size = 190;
    g.font = `900 ${size}px "Arial Black", Impact, sans-serif`;
    while (g.measureText(last).width > w - 80 && size > 60) { size -= 10; g.font = `900 ${size}px "Arial Black", Impact, sans-serif`; }
    g.fillText(last, w / 2, 240);
    g.fillStyle = '#ffd60a'; g.font = '900 70px "Arial Black", Impact, sans-serif';
    g.fillText(`#${p.number ?? ''} · ${p.pos || ''}`, w / 2, 395);
    j.tex.needsUpdate = true;
  }

  makeJersey(kit, p) {
    const cv = document.createElement('canvas'); cv.width = 512; cv.height = 640;
    const g = cv.getContext('2d');
    // a tank top seen from the back: shoulder straps, a scooped neck and arm holes
    const body = new Path2D();
    body.moveTo(150, 20); body.lineTo(205, 20); body.quadraticCurveTo(256, 60, 307, 20); body.lineTo(362, 20);
    body.quadraticCurveTo(372, 150, 470, 200); body.lineTo(470, 620); body.lineTo(42, 620); body.lineTo(42, 200);
    body.quadraticCurveTo(140, 150, 150, 20); body.closePath();
    g.fillStyle = kit.jerseyColor; g.fill(body);
    g.lineWidth = 14; g.strokeStyle = kit.trimColor; g.stroke(body);
    const light = new THREE.Color(kit.jerseyColor).getHSL({}).l > 0.6;
    const ink = light ? kit.trimColor : '#ffffff';
    g.fillStyle = ink; g.textAlign = 'center'; g.textBaseline = 'middle';
    const last = String(p.last || '').toUpperCase();
    let size = 62;
    g.font = `900 ${size}px "Arial Black", Impact, sans-serif`;
    while (g.measureText(last).width > 360 && size > 26) { size -= 4; g.font = `900 ${size}px "Arial Black", Impact, sans-serif`; }
    g.fillText(last, 256, 250);
    g.font = '900 250px "Arial Black", Impact, sans-serif';
    g.lineWidth = 10; g.strokeStyle = light ? '#ffffff' : kit.trimColor;
    g.strokeText(String(p.number ?? ''), 256, 450); g.fillText(String(p.number ?? ''), 256, 450);
    const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 4;
    const geo = new THREE.PlaneGeometry(0.62, 0.78); geo.translate(0, -0.39, 0);    // hung from its top edge
    const m = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ map: tex, alphaTest: 0.5, side: THREE.DoubleSide, roughness: 0.85 }));
    m.castShadow = true; m.visible = false;
    return m;
  }

  // ----- control -----
  press() {
    const now = performance.now();
    if (now - (this.lastAct || 0) < 350) return;      // one press, one step (a key can arrive by two routes)
    if (this.t < T.card) this.skip(); else this.close();
  }
  skip() {
    if (this.t >= T.card) return;
    this.lastAct = performance.now();
    const to = T.card;
    for (const c of this.cues) if (c.at < to - 0.01) c.done = true;
    this.el.classList.remove('lower');
    this.t = to;
    // put everyone where the story leaves them
    const { hero, coach } = this;
    hero.pos.copy(SPOT); hero.vel.set(0, 0, 0); hero.desired.set(0, 0, 0); this.arrived = true;
    hero.faceTarget = V(SPOT.x, 0, 30); hero.facing = hero.targetFacing = 0;
    coach.pos.set(3.2, 0, -1.6); coach.vel.set(0, 0, 0); coach.desired.set(0, 0, 0);
    this.arena.react('stand'); sfx.cheer(0.7);
  }
  close() {
    if (this.closing >= 0) return;
    this.lastAct = performance.now();
    this.closing = 0;
    this.el.classList.add('out');
  }
  teardown() {
    cancelAnimationFrame(this.raf);
    document.removeEventListener('keydown', this.onKey, true);
    if (this.onResize) window.removeEventListener('resize', this.onResize);
    if (this.renderer) { this.renderer.dispose(); try { this.renderer.forceContextLoss(); } catch { /* already gone */ } }
    if (this.el) this.el.remove();
    this.el = null; this.renderer = null; this.scene = null;
  }
  finish() {
    this.teardown();
    if (this.wasQuiet) setQuiet(true);
    active = null;
    this.resolve(true);
  }

  // ----- the frame loop -----
  frame(now) {
    const real = Math.min(0.05, (now - this.last) / 1000); this.last = now;
    if (this.closing >= 0) { this.closing += real; if (this.closing > 0.4) { this.finish(); return; } }
    let dt = real;
    while (dt > 1e-6) { const h = Math.min(dt, 1 / 60); this.tick(h); dt -= h; }
    this.render();
  }
  resize() {
    const w = Math.max(2, window.innerWidth), h = Math.max(2, window.innerHeight);
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.fov = w / h < 1 ? 52 : 38;          // a phone held upright sees more around the players
    this.camera.updateProjectionMatrix();
  }
  render() { this.renderer.render(this.scene, this.camera); }

  tick(dt) {
    this.t += dt; this.clock += dt;
    const t = this.t;
    for (const c of this.cues) if (!c.done && t >= c.at) { c.done = true; c.fn(); }
    const arena = this.arena;
    arena.excitement = Math.max(arena.excitement, t > T.shake ? 0.8 : 0.45);
    arena.update(dt, this.clock);
    this.fx.update(dt, this.clock);
    if (t > T.shake && t < T.hero + 1.5 && Math.random() < dt * 5) sfx.shutter();
    this.direct(t, dt);
    this.camShot(t);
    const fade = this.el.querySelector('.sg-fade');
    if (fade) fade.style.opacity = String(t < 0 ? 1 : clamp(1 - t / 0.6, 0, 1));
  }

  // What the two of them do
  direct(t, dt) {
    const { hero, coach } = this;
    const hcx = { idx: 1, energy: 1, hasBall: false, airborne: false, defending: false };
    const ccx = { idx: 2, energy: 1, hasBall: false, airborne: false, defending: false };
    const camPos = this.camera.position;
    // The walk out, slowing into his spot
    if (!this.arrived && t >= T.walk) {
      const dx = SPOT.x - hero.pos.x, dz = SPOT.z - hero.pos.z, d = Math.hypot(dx, dz);
      if (d < 0.05 || t > T.shake - 0.1) { this.arrived = true; hero.desired.set(0, 0, 0); hero.vel.multiplyScalar(0.3); }
      else { const m = (WALK / hero.maxSpeed) * Math.min(1, 0.25 + d / 1.1); hero.desired.set(dx / d * m, 0, dz / d * m); }
    }
    if (this.arrived && t < T.hero) hero.pos.lerp(SPOT, Math.min(1, dt * 3));        // settle exactly on the spot
    const facingCam = t >= T.fans;
    if (t < T.fans) { coach.faceTarget = hero.pos; if (this.arrived) hero.faceTarget = coach.pos; }
    else if (t < T.hero) { hero.faceTarget = V(SPOT.x, 0, 30); coach.faceTarget = V(COACH.x, 0, 30); }
    else {
      hero.faceTarget = V(camPos.x, 0, camPos.z);
      // the coach steps back and leaves him the stage
      if (coach.pos.x < 3.2) { coach.faceTarget = null; coach.desired.set(0.9, 0, -0.45).multiplyScalar(1.3 / coach.maxSpeed); } else coach.desired.set(0, 0, 0);
    }
    // Eyes: on each other, then on the cameras
    const headOf = (p) => V(p.pos.x, p.data.height * 0.93, p.pos.z);
    hcx.lookAt = facingCam ? camPos : this.arrived ? headOf(coach) : V(SPOT.x + 2, 1.7, SPOT.z);
    ccx.lookAt = facingCam && t < T.hero ? camPos : headOf(hero);
    // The handshake: right hands meet between them and pump a few times
    if (t >= T.shake && t < T.fans) {
      const u = t - T.shake, meetY = (hero.data.height + coach.data.height) * 0.29;
      const pump = u < 1.6 ? Math.sin(u * 12) * 0.045 * (1 - u / 1.6) : 0;
      const meet = V((hero.pos.x + coach.pos.x) / 2, meetY + pump, (hero.pos.z + coach.pos.z) / 2);
      hcx.cutPose = { aR: [SHAKE_UP, 'ball'], aL: REST_L, rateA: 9 }; hcx.ballPos = meet; hcx.cutLean = 0.05;
      ccx.cutPose = { aR: [SHAKE_UP, 'ball'], aL: REST_L, rateA: 9 }; ccx.ballPos = meet; ccx.cutLean = 0.05;
    }
    // The jersey: he holds the left shoulder, the coach the right, up for the cameras
    const holding = t >= T.fans + 0.5 && t < T.hero;
    if (holding) {
      const y = Math.min(hero.data.height, coach.data.height) * 0.8;
      hcx.cutPose = { aL: [HOLD_UP_L, 'ball'], aR: REST_R, rateA: 8 }; hcx.ballPos = V(-0.2, y, 0.5);
      ccx.cutPose = { aR: [mir(HOLD_UP_L), 'ball'], aL: REST_L, rateA: 8 }; ccx.ballPos = V(0.2, y, 0.5);
    }
    // His moment: a wave to the fans, then he points up at them
    if (t >= T.hero + 0.4) {
      const u = t - T.hero - 0.4;
      if (u < 2.2) {
        const w = Math.sin(u * 7) * 0.35;
        hcx.cutPose = { aR: [norm([-0.78, 0.45, 0.35]), norm([-0.25 + w, 0.95, 0.2])], aL: REST_L, rateA: 10 };
      } else hcx.cutPose = { aR: [norm([-0.3, 0.62, 0.72]), norm([-0.15, 0.7, 0.7])], aL: REST_L, rateA: 7 };
      hcx.cutLean = -0.04;
    }
    for (const [p, cx] of [[hero, hcx], [coach, ccx]]) {
      p.update(dt);
      p.animate(dt, { hasBall: false, defending: false });
      const sp = Math.hypot(p.vel.x, p.vel.z);
      updateCustomPlayer(p, dt, sp > 2.6 ? 'run' : sp > 0.5 ? 'walk' : 'idle', sp, cx);
    }
    // The jersey hangs from their two hands
    const J = this.jersey;
    if (holding && t >= T.fans + 0.7) {
      const a = this.handPos(hero, false, V(0, 0, 0)), b = this.handPos(coach, true, V(0, 0, 0));
      const show = smooth((t - T.fans - 0.7) / 0.3);
      J.visible = true;
      J.position.set((a.x + b.x) / 2, (a.y + b.y) / 2 + 0.03, Math.max(a.z, b.z) + 0.02);
      J.rotation.set(0, 0, Math.atan2(b.y - a.y, b.x - a.x));
      const s = clamp(Math.hypot(b.x - a.x, b.y - a.y) / 0.4, 0.8, 1.5);
      J.scale.set(s * show, s * show, 1);
    } else J.visible = false;
  }
  handPos(p, right, out) {
    const lower = p.bones && (right ? p.bones.laR : p.bones.laL), hand = lower && lower.userData && lower.userData.child;
    if (hand) { hand.updateWorldMatrix(true, false); return hand.getWorldPosition(out); }
    return p.handWorld(right, out);
  }

  // The cameras: hard cuts between shots, smooth moves inside each
  camShot(t) {
    const { hero } = this, cam = this.camera;
    let pos, look;
    if (t < T.track) {                         // the jumbotron welcomes him, then down to the court as he walks out
      const u = smooth(t / T.track);
      pos = V(-1.5, 3.4, 12.5).lerp(V(-4.4, 2.5, 9.2), u);
      look = V(0, 13.2, 0).lerp(V(-4.2, 1.2, 1.6), smooth((t - 1.1) / 1.7));
    } else if (t < T.shake) {                  // tracking him, low and in front
      const h = hero.pos;
      pos = V(h.x + 3.1, 1.1, h.z + 2.5); look = V(h.x + 0.4, 1.35, h.z);
    } else if (t < T.fans) {                   // the handshake
      const u = smooth((t - T.shake) / (T.fans - T.shake));
      pos = V(0.4 - 0.25 * u, 1.55, 2.7 - 0.55 * u); look = V(0, 1.3, 0);
    } else if (t < T.jersey) {                 // the fans on their feet
      const u = (t - T.fans) / (T.jersey - T.fans);
      pos = V(-6.5 + 3 * u, 1.0, 4.2); look = V(-3.5 + 2.5 * u, 4.4, -14);
    } else if (t < T.hero) {                   // holding up the jersey
      const u = smooth((t - T.jersey) / (T.hero - T.jersey));
      pos = V(0.15, 1.45, 4.3 - 0.9 * u); look = V(0, 1.25, 0);
    } else {                                   // his close-up, the camera slowly circling him
      const a = -0.3 - (t - T.hero) * 0.05, r = 2.9, hx = hero.pos.x, hz = hero.pos.z;
      look = V(hx, hero.data.height * 0.8, hz);
      pos = V(hx + Math.sin(a) * r, 1.5, hz + Math.cos(a) * r);
      const k = smooth((t - T.card) / 0.6);
      if (k > 0) {
        if (cam.aspect < 1) look.y -= 0.55 * k;                                      // the card is along the bottom
        else look.add(V(Math.cos(a), 0, -Math.sin(a)).multiplyScalar(0.75 * k));     // the card is on the right
      }
    }
    if (cam.aspect < 1) pos.sub(look).multiplyScalar(1.45).add(look);    // upright phone: step back
    cam.position.copy(pos); cam.lookAt(look);
  }
}
