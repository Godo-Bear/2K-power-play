// The 3D rugby match: the stadium dressed for rugby, thirty players, the referee and two touch judges, the oval ball
// (spinning off a pass, tumbling end over end off the boot, upright on the kicking tee), the broadcast cameras, the
// set-piece cameras and the try replays. It draws whatever the match engine says (a snapshot, smoothed between engine
// steps), so a match run on this device and one run on the server look the same.
import * as THREE from 'three';
import { buildStadium } from '../soccer/stadium.js';
import { makeRugbyPlayer3D, animateRugbyPlayer, disposeRugbyPlayer, setShadow } from './anim.js';
import { ACT } from './sim/player.js';
import { P, clamp } from './sim/core.js';

const STRIDE = 9;
const HL = P.HALF_L, HW = P.HALF_W;
const SLOT_COLORS = [0x35a7ff, 0xff4d5e, 0x3ddc84, 0xffc531];
export const SLOT_CSS = ['#35a7ff', '#ff4d5e', '#3ddc84', '#ffc531'];

// ---------- The ball: an oval with coloured tips, grip dots and a maker's panel ----------
let ballTex = null;
function ballTexture() {
  if (ballTex) return ballTex;
  const W = 512, H = 256;
  const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
  const g = cv.getContext('2d');
  g.fillStyle = '#f3efe4'; g.fillRect(0, 0, W, H);
  // grip: fine dots all over
  g.fillStyle = 'rgba(0,0,0,0.07)';
  for (let y = 2; y < H; y += 5) for (let x = (y % 10) ? 0 : 2.5; x < W; x += 5) { g.beginPath(); g.arc(x, y, 1.1, 0, Math.PI * 2); g.fill(); }
  // the tips (the texture's top and bottom are the ends of the ball)
  for (const [y0, y1] of [[0, 30], [H - 30, H]]) { g.fillStyle = '#123a7a'; g.fillRect(0, y0, W, y1 - y0); }
  for (const y of [34, H - 38]) { g.fillStyle = '#e8b21c'; g.fillRect(0, y, W, 5); }
  // the seams: four panels
  g.strokeStyle = 'rgba(60,50,40,0.55)'; g.lineWidth = 2;
  for (let k = 0; k < 4; k++) { const x = (k + 0.5) * W / 4; g.beginPath(); g.moveTo(x, 30); g.lineTo(x, H - 30); g.stroke(); }
  // the maker's panel on two faces
  for (const cx of [W * 0.25, W * 0.75]) {
    g.save(); g.translate(cx, H / 2); g.rotate(-Math.PI / 2);
    g.fillStyle = '#123a7a'; g.font = '900 30px "Arial Black", Impact, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText('POWER PLAY', 0, 0);
    g.fillStyle = '#c8202e'; g.font = '700 16px Arial, sans-serif'; g.fillText('MATCH  5', 0, 24);
    g.restore();
  }
  ballTex = new THREE.CanvasTexture(cv);
  ballTex.colorSpace = THREE.SRGBColorSpace;
  ballTex.anisotropy = 4;
  return ballTex;
}

function playerState(a, b, i, k, out) {
  const o = i * STRIDE;
  const B = b.p, A = a ? a.p : B;
  const lerpA = (x, y) => { let d = y - x; while (d > Math.PI) d -= Math.PI * 2; while (d < -Math.PI) d += Math.PI * 2; return x + d * k; };
  const jump = Math.abs(B[o] - A[o]) > 6 || Math.abs(B[o + 1] - A[o + 1]) > 6;     // a set piece moved them: no sliding across the pitch
  const kk = jump ? 1 : k;
  out.x = A[o] + (B[o] - A[o]) * kk; out.z = A[o + 1] + (B[o + 1] - A[o + 1]) * kk;
  out.f = jump ? B[o + 2] : lerpA(A[o + 2], B[o + 2]);
  out.y = A[o + 3] + (B[o + 3] - A[o + 3]) * kk;
  out.sp = A[o + 4] + (B[o + 4] - A[o + 4]) * kk;
  out.act = B[o + 5];
  out.t = B[o + 5] === A[o + 5] && B[o + 6] >= A[o + 6] ? A[o + 6] + (B[o + 6] - A[o + 6]) * kk : B[o + 6];
  out.aux = B[o + 7]; out.flags = B[o + 8];
  out.held = (B[o + 8] & 1) !== 0;
  out.off = (B[o + 8] & 2) !== 0;
  return out;
}

const _q = new THREE.Quaternion(), _q2 = new THREE.Quaternion(), _e = new THREE.Euler();
const BASE = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI / 2);     // the ball's long axis (y) laid along z

export class RugbyView {
  // o: { renderer, envTex, lite, shadows, teams: [{ club, kit, lineup (15 records), bench }], time }
  constructor(o) {
    this.o = o;
    this.renderer = o.renderer;
    this.scene = new THREE.Scene();
    this.scene.environment = o.envTex || null;
    this.scene.environmentIntensity = 0.35;
    this.camera = new THREE.PerspectiveCamera(28, 1, 0.5, 1200);
    this.camera.position.set(0, 22, 62);
    const home = o.teams[0], away = o.teams[1];
    this.stadium = buildStadium(this.scene, { sport: 'rugby', league: (o.league || 'UNION SHIELD').toUpperCase(), lite: o.lite, time: o.time || 'night', home: home.club, away: away.club, homeKit: home.kit, awayKit: away.kit });
    if (o.lite) this.stadium.key.shadow.mapSize.set(1024, 1024);
    this.stadium.key.castShadow = o.shadows !== false;
    this.players = [];
    o.teams.forEach((t, side) => t.lineup.forEach((rec, i) => this.players.push(this.makePlayer(side, rec, i + 1, side * 15 + i))));
    this.states = this.players.map(() => ({}));
    // the referee and the touch judges
    const refKit = this.refKit();
    const off = (name, skin, hair) => ({ first: name, last: '', num: 0, height: 1.78, weight: 80, skin, hair, hairStyle: 1, beard: 0 });
    this.ref = makeRugbyPlayer3D(this.scene, { rec: off('Ref', '#c68642', '#222222'), kit: refKit, idx: 99, ref: true });
    this.refS = { x: -6, z: 8, f: 0, y: 0, sp: 0, act: 0, t: 0, aux: 0, flags: 0, held: false, off: false };
    this.refV = { x: 0, z: 0 };
    this.judges = [-1, 1].map((sz, i) => ({
      F: makeRugbyPlayer3D(this.scene, { rec: off('TJ', i ? '#e0ac69' : '#8d5524', '#111111'), kit: refKit, idx: 97 + i, ref: true }),
      s: { x: 0, z: sz * (HW + 1.3), f: sz > 0 ? Math.PI : 0, y: 0, sp: 0, act: 0, t: 0, aux: 0, flags: 0, held: false, off: false },
      sz, up: 0, vx: 0,
    }));
    const flagMat = new THREE.MeshBasicMaterial({ color: 0xffd400, side: THREE.DoubleSide, toneMapped: false });
    for (const j of this.judges) { j.flag = new THREE.Mesh(new THREE.PlaneGeometry(0.34, 0.26).translate(0.17, 0, 0), flagMat); j.flag.visible = false; this.scene.add(j.flag); }
    this.card = null;
    this.signal = null;
    // the ball and the kicking tee
    const bg = new THREE.SphereGeometry(1, 32, 20);
    bg.scale(0.094, 0.148, 0.094);
    this.ball = new THREE.Mesh(bg, new THREE.MeshStandardMaterial({ map: ballTexture(), roughness: 0.55, metalness: 0, envMapIntensity: 0.5 }));
    this.ball.castShadow = true;
    this.scene.add(this.ball);
    this.ballBlob = new THREE.Mesh(new THREE.CircleGeometry(0.17, 16).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0, transparent: true, opacity: 0.35, depthWrite: false }));
    this.ballBlob.position.y = 0.013;
    this.scene.add(this.ballBlob);
    this.tee = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.085, 0.07, 14), new THREE.MeshStandardMaterial({ color: 0xff6a13, roughness: 0.6 }));
    this.tee.visible = false;
    this.scene.add(this.tee);
    this.ballPos = new THREE.Vector3(0, 0.11, 0);
    this.ballOff = new THREE.Vector3();
    this.ballSrc = 'sim';
    this.prevBall = new THREE.Vector3();
    this.ballVel = new THREE.Vector3();
    // who each human controls
    this.markers = SLOT_COLORS.map((c) => {
      const g = new THREE.Group();
      const cone = new THREE.Mesh(new THREE.ConeGeometry(0.16, 0.32, 3), new THREE.MeshBasicMaterial({ color: c, toneMapped: false }));
      cone.rotation.x = Math.PI; cone.position.y = 2.4;
      const ring = new THREE.Mesh(new THREE.RingGeometry(0.6, 0.76, 28).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: c, transparent: true, opacity: 0.85, depthWrite: false, toneMapped: false }));
      ring.position.y = 0.02;
      g.add(cone, ring); g.visible = false;
      this.scene.add(g);
      return g;
    });
    // a kick's aim: an arrow on the grass
    this.aimArrow = new THREE.Mesh(new THREE.PlaneGeometry(0.5, 1).translate(0, 0.5, 0).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.55, depthWrite: false, toneMapped: false }));
    this.aimArrow.visible = false;
    this.scene.add(this.aimArrow);
    this.posts = [new THREE.Vector3(-HL, 3.5, 0), new THREE.Vector3(HL, 3.5, 0)];
    // cameras
    this.camMode = 'broadcast';
    this.focus = new THREE.Vector3();
    this.look = new THREE.Vector3();
    this.camPos = new THREE.Vector3(0, 22, 62);
    this.shake = 0; this.cut = 0;
    this.special = null;
    this.userSide = 0;
    this.frustum = new THREE.Frustum();
    this.m4 = new THREE.Matrix4();
    this.sphere = new THREE.Sphere(new THREE.Vector3(), 1.8);
    this.time = 0;
    this.snapA = null; this.snapB = null; this.alpha = 1;
    this.ring = []; this.recAcc = 0; this.recLeft = -1;
    this.replay = null;
    this.hype = 0.2;
  }
  refKit() {
    const cols = this.o.teams.map((t) => t.kit[0].toLowerCase());
    const near = (a, b) => { const h = (c) => [1, 3, 5].map((k) => parseInt(c.slice(k, k + 2), 16)); const x = h(a), y = h(b); return Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]) < 130; };
    for (const k of [['#151515', '#151515', '#151515', '#e8e8e8', 0], ['#2ee6ff', '#111111', '#111111', '#111111', 0], ['#ff2e8a', '#111111', '#111111', '#111111', 0], ['#e6ff2e', '#111111', '#111111', '#111111', 0]]) if (!cols.some((c) => near(c, k[0]))) return k;
    return ['#2ee6ff', '#111111', '#111111', '#111111', 0];
  }
  makePlayer(side, rec, num, idx) {
    const t = this.o.teams[side];
    return makeRugbyPlayer3D(this.scene, { rec, num, kit: t.kit, idx, teamId: t.club.id, symbol: t.club.crest && t.club.crest.symbol });
  }
  // a replacement comes on: a new model in that shirt
  replacePlayer(idx, rec, num) {
    const side = idx < 15 ? 0 : 1;
    disposeRugbyPlayer(this.scene, this.players[idx]);
    this.players[idx] = this.makePlayer(side, rec, num, idx);
  }
  resize(w, h) { this.camera.aspect = w / h; this.portrait = w / h < 0.9; this.camera.updateProjectionMatrix(); }
  setSnap(a, b, alpha) { this.snapA = a; this.snapB = b; this.alpha = alpha; }

  // ---------- Events ----------
  onEvent(e) {
    switch (e.k) {
      case 'try': this.stadium.celebrate(e.side); this.shake = 0.35; this.recLeft = 45; this.tryAt = { x: e.x, z: e.z, side: e.side }; this.signal = { k: 'try', t: 0 }; break;
      case 'goal': if (e.good) this.stadium.celebrate(e.side); else this.stadium.ooh(); if (e.good && e.kind !== 'drop') for (const j of this.judges) j.up = 2.4; break;
      case 'touch': { const j = this.judges.find((q) => Math.sign(e.z || 1) === q.sz); if (j) j.up = 2.4; break; }
      case 'penalty': case 'penaltyset': this.signal = { k: 'pen', side: e.side, t: 0 }; break;
      case 'adv': this.signal = { k: 'adv', side: e.side, t: 0 }; break;
      case 'knockon': case 'forward': this.signal = { k: 'scrum', side: 1 - e.side, t: 0 }; break;
      case 'linebreak': this.stadium.ooh(); break;
      case 'card': this.card = { p: e.idx, color: e.kind === 'yellow' ? 0xffd400 : 0xe8142b, t: 0 }; break;
      case 'sub': if (e.rec) this.replacePlayer(e.idx, e.rec, e.num); break;
      case 'scrum': case 'lineout': this.cut = 1; if (this.recLeft >= 0 && !this.replay) { this.recLeft = -1; this.ring.length = 0; } break;
      default: break;
    }
  }

  // ---------- Per frame ----------
  frame(dt, info = {}) {
    this.time += dt;
    const live = this.replay ? this.replayFrame(dt) : { a: this.snapA, b: this.snapB, k: this.alpha };
    const b = live.b;
    if (!b) return;
    const a = live.a || b, k = live.k;
    if (!this.replay && this.snapB && this.recLeft !== 0) {
      this.recAcc += dt;
      if (this.recAcc >= 1 / 30) {
        this.recAcc = 0; this.ring.push(this.snapB);
        if (this.ring.length > 30 * 10) this.ring.shift();
        if (this.recLeft > 0) this.recLeft--;
      }
    }
    // the ball from the engine
    const B = b.b, A = a.b || B;
    const jumpB = Math.hypot(B[0] - A[0], B[2] - A[2]) > 4;
    const bk = jumpB ? 1 : k;
    const simBall = new THREE.Vector3(A[0] + (B[0] - A[0]) * bk, Math.max(0.09, A[1] + (B[1] - A[1]) * bk), A[2] + (B[2] - A[2]) * bk);
    this.camera.updateMatrixWorld();
    this.m4.multiplyMatrices(this.camera.projectionMatrix, this.camera.matrixWorldInverse);
    this.frustum.setFromProjectionMatrix(this.m4);
    const camP = this.camera.position;
    const order = [];
    const posts = b.gk ? this.posts[(b.dirs[b.gk.s] > 0) ? 1 : 0] : null;
    for (let i = 0; i < this.players.length; i++) {
      const F = this.players[i], s = playerState(a, b, i, k, this.states[i]);
      this.sphere.center.set(s.x, 1, s.z);
      F.visible = !s.off && (this.noCull || this.frustum.intersectsSphere(this.sphere));
      animateRugbyPlayer(F, dt, s, { ball: simBall, time: this.time, scrum: b.scrum, posts });
      order.push([i, (s.x - camP.x) ** 2 + (s.z - camP.z) ** 2]);
    }
    if (this.o.shadows !== false) {
      order.sort((p, q) => p[1] - q[1]);
      const n = this.o.lite ? 4 : 12;
      order.forEach(([i], j) => setShadow(this.players[i], j < n && this.players[i].visible));
    }
    // the ball: in the carrier's hands when the pose holds it, else where the engine has it
    const holder = B[6];
    let target = simBall, src = 'sim';
    if (holder >= 0 && this.players[holder] && this.players[holder].hasHands) { target = this.players[holder].handPos; src = 'hands' + holder; }
    if (src !== this.ballSrc) { this.ballOff.copy(this.ballPos).sub(target); if (this.ballOff.length() > 3) this.ballOff.set(0, 0, 0); this.ballSrc = src; }
    this.ballOff.multiplyScalar(Math.exp(-dt * 16));
    this.ballPos.copy(target).add(this.ballOff);
    if (dt > 0) { this.ballVel.copy(this.ballPos).sub(this.prevBall).divideScalar(dt); }
    this.prevBall.copy(this.ballPos);
    this.ball.position.copy(this.ballPos);
    this.orientBall(b, B, holder, dt);
    this.ballBlob.position.set(this.ballPos.x, 0.013, this.ballPos.z);
    const bh = Math.max(0, this.ballPos.y - 0.1);
    this.ballBlob.scale.setScalar(1 + bh * 0.35);
    this.ballBlob.material.opacity = 0.35 / (1 + bh * 0.8);
    // the officials
    this.updateRef(dt, b, simBall);
    this.updateJudges(dt, b, simBall);
    // markers over the humans' players
    const hu = b.hu || {};
    this.markers.forEach((m, si) => {
      const idx = hu[si];
      if (idx == null || idx < 0 || this.replay || info.hideMarkers) { m.visible = false; return; }
      const s = this.states[idx];
      m.visible = !s.off;
      m.position.set(s.x, s.y, s.z);
      const h = this.players[idx].rec.height || 1.85;
      m.children[0].position.y = h + 0.45 + Math.sin(this.time * 5) * 0.04;
      m.children[0].rotation.y += dt * 2;
    });
    // a human restart kick's aim
    this.aimArrow.visible = false;
    if (b.rs && !b.rs.kicked && info.aim && !this.replay) {
      this.aimArrow.visible = true;
      const d = b.dirs[b.rs.s];
      const az = b.rs.az;
      const ax = simBall.x, z0 = simBall.z;
      const len = 12 + (b.rs.ch || 0) * 40;
      const ang = Math.atan2(d * len, az - z0);
      this.aimArrow.position.set(ax, 0.03, z0);
      this.aimArrow.rotation.y = ang;
      this.aimArrow.scale.set(1, 1, Math.hypot(len, az - z0) * 0.8);
    }
    // the crowd gets louder near the try lines
    this.hype = info.hype ?? clamp((Math.abs(simBall.x) - 20) / 28, 0.15, 1);
    this.stadium.update(dt, this.time, { hype: this.hype });
    this.updateCamera(dt, b, simBall, info);
  }

  // the oval ball's attitude: along a pass with its spiral, end over end off the boot, flat on the grass, upright on the tee
  orientBall(b, B, holder, dt) {
    const yaw = B[3], ang = B[4], mode = B[5], st = B[7];
    const q = this.ball.quaternion;
    this.tee.visible = false;
    if (b.gk && b.gk.ph !== 'flight') {
      // on the tee: point up, leaning a little toward the posts
      this.tee.visible = true;
      this.tee.position.set(b.gk.x, 0.035, b.gk.z);
      _e.set(-0.25, b.gk.hd, 0, 'YXZ');
      q.setFromEuler(_e);
      this.ball.position.y = 0.21;
      return;
    }
    if (holder >= 0 && st === 0) {
      // carried: the long axis along the way the carrier faces, tipped up a little
      const f = this.states[holder] ? this.states[holder].f : yaw;
      _e.set(-0.35, f, 0, 'YXZ');
      q.setFromEuler(_e).multiply(BASE);
      return;
    }
    if (st === 2 && mode === 1) {
      // a spiral: nose along the flight, spinning about its long axis
      const v = this.ballVel, h = Math.hypot(v.x, v.z);
      const pitch = h > 0.5 ? Math.atan2(v.y, h) : 0;
      _e.set(-pitch, h > 0.5 ? Math.atan2(v.x, v.z) : yaw, 0, 'YXZ');
      q.setFromEuler(_e).multiply(BASE).multiply(_q2.setFromAxisAngle(new THREE.Vector3(0, 1, 0), ang));
      return;
    }
    if (st === 2) {
      // end over end about the axis across the flight
      _e.set(ang, yaw, 0, 'YXZ');
      q.setFromEuler(_e).multiply(BASE);
      return;
    }
    // on the grass: lying on its side, rolling about its long axis
    _e.set(0, yaw, 0, 'YXZ');
    q.setFromEuler(_e).multiply(BASE).multiply(_q2.setFromAxisAngle(new THREE.Vector3(0, 1, 0), st === 3 ? ang : 0));
    this.ball.position.y = Math.max(this.ball.position.y, 0.095);
  }

  // the referee: close to the breakdown on the defending side, square on at set pieces, signals for what is given
  updateRef(dt, b, ball) {
    const s = this.refS;
    const pd = b.dirs ? b.dirs[b.poss] : 1;
    let tx = ball.x - pd * 5, tz = ball.z + (ball.z > 0 ? -5 : 5);
    if (b.scrum) { tx = b.scrum.x + 0.5; tz = b.scrum.z - (b.dirs[b.scrum.s] > 0 ? 1 : -1) * 3.2; }
    else if (b.lo) { tx = b.lo.x - b.dirs[b.lo.s] * 2.5; tz = b.lo.zs * (HW - 9); }
    else if (b.gk) { tx = b.gk.x - b.dirs[b.gk.s] * 8; tz = b.gk.z + 6; }
    else if (b.st === 'halftime' || b.st === 'fulltime' || b.st === 'over') { tx = 0; tz = -4; }
    tx = clamp(tx, -P.DEAD + 2, P.DEAD - 2); tz = clamp(tz, -HW + 2, HW - 2);
    let pose = null;
    const sig = this.signal;
    if (sig) {
      sig.t += dt;
      const sd = b.dirs ? b.dirs[sig.side ?? 0] : 1;
      // pointing toward the side the decision goes to (+x to his left in his own space)
      const rel = Math.sign(Math.sin(s.f) * 0 + Math.cos(s.f) * 0 + sd * Math.sin(s.f + Math.PI / 2) * -1) || 1;
      if (sig.k === 'try') pose = rel > 0 ? { aL: [[0.05, 0.99, 0.1], [0.03, 1, 0.06]] } : { aR: [[-0.05, 0.99, 0.1], [-0.03, 1, 0.06]] };
      else if (sig.k === 'pen') pose = rel > 0 ? { aL: [[0.62, 0.72, 0.3], [0.62, 0.74, 0.26]] } : { aR: [[-0.62, 0.72, 0.3], [-0.62, 0.74, 0.26]] };
      else if (sig.k === 'adv') pose = rel > 0 ? { aL: [[0.75, -0.12, 0.65], [0.7, -0.05, 0.7]] } : { aR: [[-0.75, -0.12, 0.65], [-0.7, -0.05, 0.7]] };
      else if (sig.k === 'scrum') pose = rel > 0 ? { aL: [[0.95, -0.05, 0.3], [0.97, 0, 0.25]] } : { aR: [[-0.95, -0.05, 0.3], [-0.97, 0, 0.25]] };
      if (pose) { pose.busy = false; pose.rateA = 14; }
      if (sig.t > (sig.k === 'adv' ? 3 : 2.2)) this.signal = null;
    }
    if (this.card) {
      const c = this.card;
      c.t += dt;
      const q = this.states[c.p];
      if (q) { tx = q.x + 1.6; tz = q.z + 1.2; }
      if (c.t > 1.0) {
        pose = { aR: [[-0.08, 0.99, 0.08], [-0.03, 1, 0.06]], busy: false, rateA: 18 };
        if (!this.cardMesh) { this.cardMesh = new THREE.Mesh(new THREE.PlaneGeometry(0.09, 0.12), new THREE.MeshBasicMaterial({ color: 0xffd400, side: THREE.DoubleSide, toneMapped: false })); this.scene.add(this.cardMesh); }
        this.cardMesh.material.color.setHex(c.color);
        this.cardMesh.visible = true;
      }
      if (c.t > 3.6) { this.card = null; if (this.cardMesh) this.cardMesh.visible = false; }
    }
    const dx = tx - s.x, dz = tz - s.z, dd = Math.hypot(dx, dz);
    const want = dd > 0.6 ? Math.min(this.card ? 6.5 : 6, dd * 0.9) : 0;
    const wx = dd > 0.01 ? dx / dd * want : 0, wz = dd > 0.01 ? dz / dd * want : 0;
    const acc = Math.min(1, dt * 2.5);
    this.refV.x += (wx - this.refV.x) * acc; this.refV.z += (wz - this.refV.z) * acc;
    s.x += this.refV.x * dt; s.z += this.refV.z * dt;
    s.sp = Math.hypot(this.refV.x, this.refV.z);
    const fx = this.card ? (this.states[this.card.p] || ball) : ball;
    const wf = Math.atan2(fx.x - s.x, fx.z - s.z);
    const mf = s.sp > 2.5 ? Math.atan2(this.refV.x, this.refV.z) : wf;
    let df = mf - s.f; while (df > Math.PI) df -= Math.PI * 2; while (df < -Math.PI) df += Math.PI * 2;
    s.f += df * Math.min(1, dt * 6);
    this.sphere.center.set(s.x, 1, s.z);
    this.ref.visible = this.frustum.intersectsSphere(this.sphere);
    animateRugbyPlayer(this.ref, dt, s, { ball, pose, time: this.time });
    if (this.cardMesh && this.cardMesh.visible && this.ref.p.knuckles) {
      const kr = this.ref.p.knuckles[0];
      kr.updateWorldMatrix(true, false);
      this.cardMesh.position.setFromMatrixPosition(kr.matrixWorld);
      this.cardMesh.position.y += 0.08;
      this.cardMesh.lookAt(this.camera.position);
    }
  }
  // the touch judges: level with play along each touchline, flag up when the ball goes out; behind the posts for kicks
  updateJudges(dt, b, ball) {
    for (const j of this.judges) {
      const s = j.s;
      let tx = clamp(ball.x, -HL, HL), tz = j.sz * (HW + 1.3), face = j.sz > 0 ? Math.PI : 0;
      if (b.gk && b.gk.ty !== 'drop') {
        const gx = b.dirs[b.gk.s] * (HL + 2.5);
        tx = gx; tz = j.sz * (P.POST_HALF + 0.4); face = gx > 0 ? -Math.PI / 2 : Math.PI / 2;
      }
      const dx = tx - s.x, dz = tz - s.z, dd = Math.hypot(dx, dz);
      const sp = dd > 0.4 ? Math.min(6.5, dd * 1.2) : 0;
      s.x += (dd > 0.01 ? dx / dd : 0) * sp * dt; s.z += (dd > 0.01 ? dz / dd : 0) * sp * dt;
      s.sp = sp;
      const mf = sp > 2.5 ? Math.atan2(dx, dz) : face;
      let df = mf - s.f; while (df > Math.PI) df -= Math.PI * 2; while (df < -Math.PI) df += Math.PI * 2;
      s.f += df * Math.min(1, dt * 5);
      if (j.up > 0) j.up -= dt;
      const pose = j.up > 0 ? { aR: [[-0.1, 0.99, 0.08], [-0.05, 1, 0.05]], busy: false, rateA: 16 } : { aR: [[-0.3, -0.9, 0.3], [-0.2, -0.95, 0.2]], busy: false, rateA: 10 };
      this.sphere.center.set(s.x, 1, s.z);
      j.F.visible = this.frustum.intersectsSphere(this.sphere);
      animateRugbyPlayer(j.F, dt, s, { ball, pose, time: this.time });
      if (j.F.p.knuckles) {
        const kr = j.F.p.knuckles[0];
        kr.updateWorldMatrix(true, false);
        j.flag.position.setFromMatrixPosition(kr.matrixWorld);
        j.flag.position.y += 0.12;
        j.flag.rotation.y = s.f + Math.PI / 2 + Math.sin(this.time * 6) * 0.15;
        j.flag.visible = j.F.visible;
      }
    }
  }

  // ---------- Cameras ----------
  updateCamera(dt, b, ball, info) {
    const cam = this.camera;
    let mode = info.camMode || this.camMode;
    if (this.portrait && mode === 'broadcast') mode = 'end';
    const fx = clamp(ball.x, -P.DEAD, P.DEAD), fz = clamp(ball.z, -HW, HW);
    this.focus.x += (fx - this.focus.x) * (1 - Math.exp(-dt * 2.4));
    this.focus.z += (fz - this.focus.z) * (1 - Math.exp(-dt * 1.6));
    if (this.cut > 0) { this.focus.set(fx, 0, fz); this.cut = 0; this.snapCam = true; }
    const pos = new THREE.Vector3(), look = new THREE.Vector3();
    let fov = 28;
    const asp = cam.aspect;
    const sp = this.special;
    if (sp) { sp.t += dt; if (sp.t > sp.dur) this.special = null; }
    const userDir = b.dirs ? b.dirs[this.userSide] : 1;
    if (this.replay && this.replay.cam) {
      const r = this.replay;
      if (r.cam === 'end') {
        // raised behind the dead-ball line the try was scored at
        const sx = Math.sign(r.tryX) || 1;
        pos.set(sx * (P.DEAD + 6), 9, clamp(ball.z * 0.5, -14, 14));
        look.set(ball.x, Math.max(0.6, ball.y * 0.6), ball.z);
        fov = 38;
      } else {
        pos.set(ball.x - Math.sign(r.tryX) * 10, 4.5, ball.z + (ball.z > 0 ? -20 : 20));
        look.set(ball.x, 0.9, ball.z);
        fov = 32;
      }
      this.snapCam = true;
    } else if (sp && sp.kind === 'intro') {
      const u = Math.min(1, sp.t / sp.dur), e = u * u * (3 - 2 * u);
      const a = -2.2 + e * 1.45, r = 80 - e * 22, h = 26 - e * 6;
      pos.set(Math.sin(a) * r * 1.05, h, Math.cos(a) * r * 0.85 + e * 22);
      look.set(0, 2 - e * 1.5, 0);
      fov = 40 - e * 12;
      this.snapCam = true;
    } else if (sp && sp.kind === 'hub') {
      const a = this.time * 0.03 + 0.6;
      pos.set(Math.sin(a) * 62, 22 + Math.sin(this.time * 0.05) * 3, Math.cos(a) * 44);
      look.set(this.focus.x * 0.45, 0, this.focus.z * 0.35);
      fov = 38;
    } else if (sp && sp.kind === 'celebrate' && sp.target != null && this.states[sp.target]) {
      const s = this.states[sp.target];
      const base = Math.atan2(-s.x, -s.z * 1.6);
      const a = base + Math.sin(sp.t * 0.45) * 0.55;
      pos.set(clamp(s.x + Math.sin(a) * 8, -P.DEAD + 0.5, P.DEAD - 0.5), 2.6, clamp(s.z + Math.cos(a) * 8, -HW - 1.5, HW + 1.5));
      look.set(s.x, 1.1, s.z);
      fov = 34;
    } else if (b.gk) {
      // goal kicks: behind the kicker, looking through the posts
      const g = b.gk, hd = g.hd;
      const back = g.ph === 'flight' ? 13 : 10;
      pos.set(g.x - Math.sin(hd) * back, g.ph === 'flight' ? 4.5 : 2.6, g.z - Math.cos(hd) * back);
      const gx = b.dirs[g.s] * HL;
      look.set(g.ph === 'flight' ? (ball.x + gx) / 2 : gx, g.ph === 'flight' ? Math.max(3, ball.y * 0.7) : 3.2, g.ph === 'flight' ? ball.z * 0.5 : 0);
      fov = this.portrait ? 52 : 34;
    } else if (b.rs && !b.rs.kicked) {
      // a kick-off or drop-out: behind the kicker
      const d = b.dirs[b.rs.s];
      pos.set(ball.x - d * 12, 5.5, ball.z * 0.8 + (ball.z >= 0 ? -6 : 6));
      look.set(ball.x + d * 22, 0.5, ball.z * 0.6);
      fov = this.portrait ? 56 : 42;
    } else if (b.scrum && mode !== 'end') {
      // the scrum: low from the side the ball goes in
      const sc = b.scrum;
      const zs = sc.z <= 0 ? 1 : -1;
      pos.set(sc.x + 3, 5.2, sc.z + zs * 17);
      look.set(sc.x, 0.7, sc.z);
      fov = this.portrait ? 54 : 34;
    } else if (b.lo && mode !== 'end' && b.lo.ph !== 'catch') {
      // the lineout: from the field, down the line toward the hooker
      const lo = b.lo, d = b.dirs[lo.s];
      pos.set(lo.x - d * 15, 6.5, lo.zs * (HW - 24));
      look.set(lo.x, 2, lo.zs * (HW - 9));
      fov = this.portrait ? 56 : 38;
    } else if (mode === 'end') {
      const d = userDir;
      pos.set(this.focus.x - d * 28, 22, this.focus.z * 0.75);
      look.set(this.focus.x + d * 10, 0, this.focus.z * 0.92);
      fov = this.portrait ? 54 : 41;
    } else if (mode === 'tele') {
      pos.set(this.focus.x * 0.9, 13, this.focus.z * 0.4 + 43);
      look.set(this.focus.x, 0.5, this.focus.z * 0.85);
      fov = asp < 1.4 ? 40 : 32;
    } else {
      pos.set(this.focus.x * 0.82, 20, 57 + Math.max(0, this.focus.z) * 0.1);
      look.set(this.focus.x, 0.5, this.focus.z * 0.66);
      fov = asp < 1.4 ? 34 : 26;
    }
    if (this.snapCam) { this.camPos.copy(pos); this.look.copy(look); this.snapCam = false; }
    else {
      this.camPos.lerp(pos, 1 - Math.exp(-dt * 3.4));
      this.look.lerp(look, 1 - Math.exp(-dt * 5));
    }
    cam.position.copy(this.camPos);
    if (this.shake > 0) { this.shake = Math.max(0, this.shake - dt); const s = this.shake * 0.06; cam.position.x += (Math.random() - 0.5) * s; cam.position.y += (Math.random() - 0.5) * s; }
    cam.lookAt(this.look);
    if (Math.abs(cam.fov - fov) > 0.05) { cam.fov += (fov - cam.fov) * Math.min(1, dt * 3); cam.updateProjectionMatrix(); }
  }
  camForward() { const d = new THREE.Vector3(); this.camera.getWorldDirection(d); return { x: d.x, z: d.z }; }
  setSpecial(kind, dur, target) { this.special = { kind, t: 0, dur, target }; this.snapCam = true; }

  // ---------- Try replays ----------
  startReplay(tryX, secs = 6) {
    const n = Math.min(this.ring.length, Math.round(secs * 30));
    if (n < 30) return false;
    this.replay = { frames: this.ring.slice(-n), t: 0, dur: n / 30, cam: 'side', tryX };
    this.snapCam = true;
    return true;
  }
  replayFrame(dt) {
    const r = this.replay;
    const slow = r.t > r.dur - 2.4;
    r.t += dt * (slow ? 0.45 : 1);
    if (r.t > r.dur * 0.55 && r.cam === 'side' && !r.switched) { r.switched = true; r.cam = 'end'; r.t = Math.max(0, r.dur - 3.2); this.snapCam = true; }
    if (r.t >= r.dur) { this.replay = null; this.snapCam = true; this.cut = 1; return { a: this.snapA, b: this.snapB, k: this.alpha }; }
    const f = r.t * 30, i = Math.floor(f);
    const a = r.frames[Math.min(i, r.frames.length - 1)], b = r.frames[Math.min(i + 1, r.frames.length - 1)];
    return { a, b, k: f - i };
  }
  get replaying() { return !!this.replay; }
  skipReplay() { if (this.replay) { this.replay = null; this.snapCam = true; this.cut = 1; } }

  render() { this.renderer.render(this.scene, this.camera); }
  screenPos(v) { const p = v.clone().project(this.camera); return { x: (p.x + 1) / 2, y: (1 - p.y) / 2, front: p.z < 1 }; }
  headPos(idx) { const s = this.states[idx]; if (!s || s.off) return null; return new THREE.Vector3(s.x, s.y + (this.players[idx].rec.height || 1.85) + 0.25, s.z); }
  dispose() {
    for (const F of this.players) disposeRugbyPlayer(this.scene, F);
    disposeRugbyPlayer(this.scene, this.ref);
    for (const j of this.judges) disposeRugbyPlayer(this.scene, j.F);
    this.stadium.dispose();
    this.scene.traverse((o) => { if (o.geometry) o.geometry.dispose(); });
  }
}
void ACT;
