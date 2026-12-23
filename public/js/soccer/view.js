// The 3D match: the stadium, 22 footballers and a referee, the ball, the broadcast cameras and the goal replays.
// It draws whatever the match engine says (a snapshot, smoothed between engine steps), so it works the same for a match
// run on this device and for one run on the server.
import * as THREE from 'three';
import { buildStadium } from './stadium.js';
import { makeFootballer, animateFootballer, disposeFootballer, setShadow } from './anim.js';
import { ACT } from './sim/player.js';
import { P, clamp, lerp } from './sim/core.js';
import { BOARD_X } from './sim/ball.js';

const STRIDE = 9;
const SLOT_COLORS = [0x35a7ff, 0xff4d5e, 0x3ddc84, 0xffc531];
export const SLOT_CSS = ['#35a7ff', '#ff4d5e', '#3ddc84', '#ffc531'];

// ---------- The ball: a classic panel ball (12 dark pentagons in 20 white hexagons) drawn once on a canvas ----------
let ballTex = null;
function ballTexture() {
  if (ballTex) return ballTex;
  const W = 512, H = 256;
  const t = (1 + Math.sqrt(5)) / 2;
  const nrm = (v) => { const l = Math.hypot(v[0], v[1], v[2]); return [v[0] / l, v[1] / l, v[2] / l]; };
  const ico = [[-1, t, 0], [1, t, 0], [-1, -t, 0], [1, -t, 0], [0, -1, t], [0, 1, t], [0, -1, -t], [0, 1, -t], [t, 0, -1], [t, 0, 1], [-t, 0, -1], [-t, 0, 1]].map(nrm);
  const F = [[0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11], [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8], [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9], [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1]];
  const hex = F.map((f) => nrm([0, 1, 2].map((k) => ico[f[0]][k] + ico[f[1]][k] + ico[f[2]][k])));
  // a ray from the centre meets the face whose plane it reaches first: the biggest dot / plane distance
  const centres = [...ico.map((c) => [c, 1 / 1.02653, 1]), ...hex.map((c) => [c, 1, 0])];
  const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
  const g = cv.getContext('2d');
  const img = g.createImageData(W, H);
  for (let j = 0; j < H; j++) {
    const th = ((j + 0.5) / H) * Math.PI, st = Math.sin(th), ct = Math.cos(th);
    for (let i = 0; i < W; i++) {
      const ph = ((i + 0.5) / W) * Math.PI * 2;
      const x = -Math.cos(ph) * st, y = ct, z = Math.sin(ph) * st;
      let b1 = -9, b2 = -9, pent = 0;
      for (const [c, w, pe] of centres) {
        const d = (x * c[0] + y * c[1] + z * c[2]) * w;
        if (d > b1) { b2 = b1; b1 = d; pent = pe; } else if (d > b2) b2 = d;
      }
      const seam = b1 - b2 < 0.0065;
      const o = (j * W + i) * 4;
      let r, gg, bb;
      if (seam) { r = gg = bb = 120; } else if (pent) { r = 22; gg = 24; bb = 30; } else { r = 238; gg = 239; bb = 242; }
      img.data[o] = r; img.data[o + 1] = gg; img.data[o + 2] = bb; img.data[o + 3] = 255;
    }
  }
  g.putImageData(img, 0, 0);
  ballTex = new THREE.CanvasTexture(cv);
  ballTex.colorSpace = THREE.SRGBColorSpace;
  ballTex.anisotropy = 4;
  return ballTex;
}

// ---------- Snapshot helpers ----------
function playerState(a, b, i, k, out) {
  const o = i * STRIDE;
  const B = b.p, A = a ? a.p : B;
  const lerpA = (x, y) => { let d = y - x; while (d > Math.PI) d -= Math.PI * 2; while (d < -Math.PI) d += Math.PI * 2; return x + d * k; };
  const jump = Math.abs(B[o] - A[o]) > 6 || Math.abs(B[o + 1] - A[o + 1]) > 6;     // a restart moved him: no sliding across the pitch
  const kk = jump ? 1 : k;
  out.x = A[o] + (B[o] - A[o]) * kk; out.z = A[o + 1] + (B[o + 1] - A[o + 1]) * kk;
  out.f = jump ? B[o + 2] : lerpA(A[o + 2], B[o + 2]);
  out.y = A[o + 3] + (B[o + 3] - A[o + 3]) * kk;
  out.sp = A[o + 4] + (B[o + 4] - A[o + 4]) * kk;
  out.act = B[o + 5];
  out.t = B[o + 5] === A[o + 5] ? A[o + 6] + (B[o + 6] - A[o + 6]) * kk : B[o + 6];
  out.aux = B[o + 7]; out.flags = B[o + 8];
  out.held = (B[o + 8] & 64) !== 0;
  out.off = (B[o + 8] & 2) !== 0;
  return out;
}

export class SoccerView {
  // o: { renderer, envTex, lite, shadows, teams: [{ club, kit, gkKit, lineup }, ...], time: 'night'|'day', portrait() }
  constructor(o) {
    this.o = o;
    this.renderer = o.renderer;
    this.scene = new THREE.Scene();
    this.scene.environment = o.envTex || null;
    this.scene.environmentIntensity = 0.35;
    this.camera = new THREE.PerspectiveCamera(28, 1, 0.5, 1200);
    this.camera.position.set(0, 22, 60);
    const home = o.teams[0], away = o.teams[1];
    this.stadium = buildStadium(this.scene, { lite: o.lite, time: o.time || 'night', home: home.club, away: away.club, homeKit: home.kit, awayKit: away.kit });
    if (o.lite) this.stadium.key.shadow.mapSize.set(1024, 1024);
    this.stadium.key.castShadow = o.shadows !== false;
    // footballers
    this.players = [];
    o.teams.forEach((t, side) => t.lineup.forEach((rec, i) => this.players.push(this.makePlayer(side, rec, i === 0, side * 11 + i))));
    this.states = this.players.map(() => ({}));
    // the referee
    const refKit = this.refKit();
    this.ref = makeFootballer(this.scene, { rec: { first: 'Ref', last: '', num: 0, height: 1.8, skin: '#c68642', hair: '#222222', hairStyle: 1, beard: 0 }, kit: refKit, idx: 99, ref: true });
    this.refS = { x: -8, z: 10, f: 0, y: 0, sp: 0, act: 0, t: 0, aux: 0, flags: 0, held: false, off: false };
    this.refV = { x: 0, z: 0 };
    this.card = null;
    // the ball
    this.ball = new THREE.Mesh(new THREE.SphereGeometry(P.BALL_R, 32, 20), new THREE.MeshStandardMaterial({ map: ballTexture(), roughness: 0.42, metalness: 0, envMapIntensity: 0.6 }));
    this.ball.castShadow = true;
    this.scene.add(this.ball);
    this.ballBlob = new THREE.Mesh(new THREE.CircleGeometry(0.16, 16).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0, transparent: true, opacity: 0.35, depthWrite: false }));
    this.ballBlob.position.y = 0.013;
    this.scene.add(this.ballBlob);
    this.ballPos = new THREE.Vector3(0, P.BALL_R, 0);
    this.ballOff = new THREE.Vector3();             // eases the ball from one holder of it to the next (hands, feet)
    this.ballSrc = 'sim';
    // who each human controls: a marker over his head and a ring at his feet
    this.markers = SLOT_COLORS.map((c) => {
      const g = new THREE.Group();
      const cone = new THREE.Mesh(new THREE.ConeGeometry(0.16, 0.32, 3), new THREE.MeshBasicMaterial({ color: c, toneMapped: false }));
      cone.rotation.x = Math.PI;
      cone.position.y = 2.35;
      const ring = new THREE.Mesh(new THREE.RingGeometry(0.55, 0.7, 28).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: c, transparent: true, opacity: 0.85, depthWrite: false, toneMapped: false }));
      ring.position.y = 0.02;
      g.add(cone, ring);
      g.visible = false;
      this.scene.add(g);
      return g;
    });
    // set-piece aim: an arrow on the grass
    this.aimArrow = new THREE.Mesh(new THREE.PlaneGeometry(0.5, 1).translate(0, 0.5, 0).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.55, depthWrite: false, toneMapped: false }));
    this.aimArrow.visible = false;
    this.scene.add(this.aimArrow);
    // cameras
    this.camMode = 'broadcast';
    this.focus = new THREE.Vector3();
    this.focusV = new THREE.Vector3();
    this.look = new THREE.Vector3();
    this.camPos = new THREE.Vector3(0, 22, 60);
    this.shake = 0;
    this.cut = 0;
    this.special = null;           // a camera that takes over for a moment: { kind, t, dur, target }
    this.userSide = 0;
    this.frustum = new THREE.Frustum();
    this.m4 = new THREE.Matrix4();
    this.sphere = new THREE.Sphere(new THREE.Vector3(), 1.6);
    this.time = 0;
    this.snapA = null; this.snapB = null; this.alpha = 1;
    // replays: the last few seconds of snapshots
    this.ring = []; this.recAcc = 0; this.recLeft = -1;
    this.replay = null;
    this.hype = 0.2;
    this.screensT = 0;
  }
  refKit() {
    const cols = this.o.teams.map((t) => t.kit[0].toLowerCase());
    const near = (a, b) => { const h = (c) => [1, 3, 5].map((k) => parseInt(c.slice(k, k + 2), 16)); const x = h(a), y = h(b); return Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]) < 130; };
    for (const k of [['#151515', '#151515', '#151515', '#e8e8e8', 0], ['#e6ff2e', '#111111', '#111111', '#111111', 0], ['#ff2e8a', '#111111', '#111111', '#111111', 0], ['#2ee6ff', '#111111', '#111111', '#111111', 0]]) if (!cols.some((c) => near(c, k[0]))) return k;
    return ['#e6ff2e', '#111111', '#111111', '#111111', 0];
  }
  makePlayer(side, rec, isGK, idx) {
    const t = this.o.teams[side];
    const keeper = !!isGK;
    return makeFootballer(this.scene, { rec, kit: keeper ? t.gkKit : t.kit, keeper, idx, teamId: t.club.id, symbol: t.club.crest && t.club.crest.symbol });
  }
  // A substitute comes on: a new model at that place in the line-up
  replacePlayer(idx, rec) {
    const side = idx < 11 ? 0 : 1;
    const old = this.players[idx];
    const keeper = old.keeper;
    disposeFootballer(this.scene, old);
    const t = this.o.teams[side];
    this.players[idx] = makeFootballer(this.scene, { rec, kit: keeper ? t.gkKit : t.kit, keeper, idx, teamId: t.club.id, symbol: t.club.crest && t.club.crest.symbol });
  }
  resize(w, h) {
    this.camera.aspect = w / h;
    this.portrait = w / h < 0.9;
    this.camera.updateProjectionMatrix();
  }
  setSnap(a, b, alpha) { this.snapA = a; this.snapB = b; this.alpha = alpha; }

  // ---------- Events from the match ----------
  onEvent(e) {
    switch (e.k) {
      case 'net': this.stadium.netHit(e.x, e.y, e.z, e.s); break;
      case 'goal': this.stadium.celebrate(e.side === 0 ? 0 : 1); this.shake = 0.4; this.recLeft = 36; break;
      case 'restart': if (this.recLeft >= 0 && !this.replay) { this.recLeft = -1; this.ring.length = 0; } break;
      case 'save': if (e.shot) this.stadium.ooh(); break;
      case 'woodwork': this.stadium.ooh(); break;
      case 'shot': if (!e.onTarget && e.xg > 0.1) this.oohT = 0.75; break;
      case 'card': this.card = { p: e.p, color: e.card === 'yellow' ? 0xffd400 : 0xe8142b, t: 0, second: e.card === 'second' }; break;
      case 'sub': if (e.rec) this.replacePlayer(e.idx, e.rec); break;
      case 'cut': this.cut = 1; break;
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
    // record for replays (about 30 a second)
    // (after a goal it records a moment more, to see the net bulge, then holds still until play restarts)
    if (!this.replay && this.snapB && this.recLeft !== 0) {
      this.recAcc += dt;
      if (this.recAcc >= 1 / 30) {
        this.recAcc = 0; this.ring.push(this.snapB);
        if (this.ring.length > 30 * 9) this.ring.shift();
        if (this.recLeft > 0) this.recLeft--;
      }
    }
    // the ball
    const B = b.b, A = a.b || B;
    const jumpB = Math.hypot(B[0] - A[0], B[2] - A[2]) > 4;
    const bk = jumpB ? 1 : k;
    const bx = A[0] + (B[0] - A[0]) * bk, by = A[1] + (B[1] - A[1]) * bk, bz = A[2] + (B[2] - A[2]) * bk;
    const simBall = new THREE.Vector3(bx, Math.max(P.BALL_R * 0.98, by), bz);
    this.ctxBall = simBall;
    // the camera's view, for skipping players it cannot see
    this.camera.updateMatrixWorld();
    this.m4.multiplyMatrices(this.camera.projectionMatrix, this.camera.matrixWorldInverse);
    this.frustum.setFromProjectionMatrix(this.m4);
    // players
    const car = B[7] >= 0 ? B[7] : -1, held = B[8];
    const carS = car >= 0 ? playerState(a, b, car, k, {}) : null;
    const camP = this.camera.position;
    const order = [];
    for (let i = 0; i < this.players.length; i++) {
      const F = this.players[i], s = playerState(a, b, i, k, this.states[i]);
      this.sphere.center.set(s.x, 1, s.z);
      F.visible = !s.off && (this.noCull || this.frustum.intersectsSphere(this.sphere));
      const ctx = { ball: simBall, time: this.time };
      // arms behind his back: a defender between a shooter and his own goal, close to him, in his own area
      if (carS && i !== car && (i < 11) !== (car < 11) && !(s.flags & 4)) {
        const dx = s.x - carS.x, dz = s.z - carS.z, d = Math.hypot(dx, dz);
        const ownX = (i < 11 ? -1 : 1) * (b.dirs ? b.dirs[i < 11 ? 0 : 1] : 1) * P.HALF_L;
        if (d < 5 && Math.abs(s.x - ownX) < 22 && Math.abs(s.z) < 24 && Math.sign(ownX - carS.x) === Math.sign(s.x - carS.x)) ctx.armsBehind = true;
      }
      // the keeper's set piece: hands ready
      animateFootballer(F, dt, s, ctx);
      order.push([i, (s.x - camP.x) ** 2 + (s.z - camP.z) ** 2]);
    }
    // real shadows for the nearest players only (the rest have the soft blob)
    if (this.o.shadows !== false) {
      order.sort((p, q) => p[1] - q[1]);
      const n = this.o.lite ? 4 : 12;
      order.forEach(([i], j) => setShadow(this.players[i], j < n && this.players[i].visible));
    }
    // the ball: in his hands when a player holds it, else where the engine has it
    let target = simBall, src = 'sim';
    if (held >= 0 && this.players[held] && this.players[held].hasHands) { target = this.players[held].handPos; src = 'hands' + held; }
    if (src !== this.ballSrc) { this.ballOff.copy(this.ballPos).sub(target); if (this.ballOff.length() > 3) this.ballOff.set(0, 0, 0); this.ballSrc = src; }
    this.ballOff.multiplyScalar(Math.exp(-dt * 16));
    this.ballPos.copy(target).add(this.ballOff);
    this.ball.position.copy(this.ballPos);
    this.ball.quaternion.set(B[3], B[4], B[5], B[6]);
    this.ballBlob.position.set(this.ballPos.x, 0.013, this.ballPos.z);
    const bh = Math.max(0, this.ballPos.y - P.BALL_R);
    this.ballBlob.scale.setScalar(1 + bh * 0.35);
    this.ballBlob.material.opacity = 0.35 / (1 + bh * 0.8);
    // the referee follows play from a diagonal, a few metres off the ball
    this.updateRef(dt, b, simBall);
    // markers over the humans' players
    const hu = b.hu || {};
    this.markers.forEach((m, si) => {
      const idx = hu[si];
      if (idx == null || idx < 0 || this.replay || info.hideMarkers) { m.visible = false; return; }
      const s = this.states[idx];
      m.visible = !s.off;
      m.position.set(s.x, s.y, s.z);
      const h = this.players[idx].rec.height || 1.8;
      m.children[0].position.y = h + 0.42 + Math.sin(this.time * 5) * 0.04;
      m.children[0].rotation.y += dt * 2;
    });
    // set-piece aim arrow for a human taker
    const rs = b.rs;
    this.aimArrow.visible = false;
    if (rs && rs.aim && rs.tk >= 0 && this.states[rs.tk] && (this.states[rs.tk].flags & 8) && (rs.k === 'freekick' || rs.k === 'corner') && !this.replay) {
      const s = this.states[rs.tk];
      const f = s.f + (rs.aim.z || 0) * 0;
      this.aimArrow.visible = true;
      this.aimArrow.position.set(simBall.x, 0.03, simBall.z);
      this.aimArrow.rotation.y = f;
      this.aimArrow.scale.set(1, 1, 3 + (rs.pw || 0) * 9);
    }
    // the crowd gets louder near the goals
    const gx = Math.abs(simBall.x);
    this.hype = info.hype ?? clamp((gx - 25) / 25, 0.15, 1);
    if (this.oohT > 0) { this.oohT -= dt; if (this.oohT <= 0) this.stadium.ooh(); }
    this.stadium.update(dt, this.time, { hype: this.hype });
    this.updateCamera(dt, b, simBall, info);
  }

  updateRef(dt, b, ball) {
    const s = this.refS;
    const d = b.dirs ? b.dirs[0] : 1;
    // the diagonal: behind play and toward the far touchline from the left-wing side
    let tx = ball.x - 10 * Math.sign(ball.x || 1) * 0.6, tz = ball.z * 0.55 + (ball.x * d > 0 ? -9 : 9);
    if (b.st === 'goal' || b.st === 'halftime' || b.st === 'fulltime') { tx = 0; tz = -6; }
    tx = clamp(tx, -P.HALF_L + 8, P.HALF_L - 8); tz = clamp(tz, -P.HALF_W + 3, P.HALF_W - 3);
    // a card: he goes to the player and holds it up
    let pose = null;
    if (this.card) {
      const c = this.card;
      c.t += dt;
      const q = this.states[c.p];
      if (q) { tx = q.x + 1.6; tz = q.z + 1.2; }
      if (c.t > 1.0) {
        pose = { aR: [[-0.08, 0.99, 0.08], [-0.03, 1, 0.06]], busy: false, rateA: 18 };
        if (!this.cardMesh) {
          this.cardMesh = new THREE.Mesh(new THREE.PlaneGeometry(0.09, 0.12), new THREE.MeshBasicMaterial({ color: 0xffd400, side: THREE.DoubleSide, toneMapped: false }));
          this.scene.add(this.cardMesh);
        }
        this.cardMesh.material.color.setHex(c.color);
        this.cardMesh.visible = true;
      }
      if (c.t > 3.6) { this.card = null; if (this.cardMesh) this.cardMesh.visible = false; }
    }
    const dx = tx - s.x, dz = tz - s.z, dd = Math.hypot(dx, dz);
    const want = dd > 0.6 ? Math.min(this.card ? 6.5 : 5.2, dd * 0.8) : 0;
    const wx = dd > 0.01 ? dx / dd * want : 0, wz = dd > 0.01 ? dz / dd * want : 0;
    const acc = Math.min(1, dt * 2.5);
    this.refV.x += (wx - this.refV.x) * acc; this.refV.z += (wz - this.refV.z) * acc;
    s.x += this.refV.x * dt; s.z += this.refV.z * dt;
    s.sp = Math.hypot(this.refV.x, this.refV.z);
    // he faces the ball (or the player he books)
    const fx = (this.card ? (this.states[this.card.p] || ball) : ball);
    const wf = Math.atan2(fx.x - s.x, fx.z - s.z);
    const mf = s.sp > 2.5 ? Math.atan2(this.refV.x, this.refV.z) : wf;
    let df = mf - s.f; while (df > Math.PI) df -= Math.PI * 2; while (df < -Math.PI) df += Math.PI * 2;
    s.f += df * Math.min(1, dt * 6);
    this.sphere.center.set(s.x, 1, s.z);
    this.ref.visible = this.frustum.intersectsSphere(this.sphere);
    animateFootballer(this.ref, dt, s, { ball, pose });
    if (this.cardMesh && this.cardMesh.visible && this.ref.p.knuckles) {
      const kr = this.ref.p.knuckles[0];
      kr.updateWorldMatrix(true, false);
      this.cardMesh.position.setFromMatrixPosition(kr.matrixWorld);
      this.cardMesh.position.y += 0.08;
      this.cardMesh.lookAt(this.camera.position);
    }
  }

  // ---------- Cameras ----------
  // broadcast: high on the near touchline, panning with play; tele: lower and closer; end: behind the attack (phones held upright)
  updateCamera(dt, b, ball, info) {
    const cam = this.camera;
    let mode = info.camMode || this.camMode;
    if (this.portrait && mode === 'broadcast') mode = 'end';
    // where play is: the ball, leading a little in the way it is moving
    const B = b.b;
    const fx = clamp(ball.x, -P.HALF_L - 2, P.HALF_L + 2), fz = clamp(ball.z, -P.HALF_W, P.HALF_W);
    const k = 1 - Math.exp(-dt * 2.6);
    this.focus.x += (fx - this.focus.x) * k;
    this.focus.z += (fz - this.focus.z) * (1 - Math.exp(-dt * 1.8));
    if (this.cut > 0) { this.focus.set(fx, 0, fz); this.cut = 0; this.snapCam = true; }
    let pos = new THREE.Vector3(), look = new THREE.Vector3(), fov = 28;
    const asp = cam.aspect;
    const sp = this.special;
    const rs = b.rs;
    const st = b.st;
    const userDir = b.dirs ? b.dirs[this.userSide] : 1;
    if (sp) {
      sp.t += dt;
      if (sp.t > sp.dur) this.special = null;
    }
    if (this.replay && this.replay.cam) {
      const r = this.replay;
      const gx = r.goalX;
      if (r.cam === 'goal') {
        // raised behind the goal the ball went into (between the net and the advertising boards, above the crossbar)
        const sx = Math.sign(gx) || 1;
        pos.set(sx * (BOARD_X + 3), 9, clamp(ball.z * 0.45, -10, 10) + 4 * Math.sign(r.seed - 0.5));
        look.set(ball.x, Math.max(0.6, ball.y * 0.6), ball.z);
        fov = 36;
      } else {
        // close at the side, following the ball
        pos.set(ball.x - Math.sign(gx) * 9, 4.5, ball.z + 18);
        look.set(ball.x, 0.8, ball.z);
        fov = 30;
      }
      this.snapCam = true;
    } else if (sp && sp.kind === 'intro') {
      // before kick-off: a slow sweep over the stadium from one corner, coming down to the broadcast camera
      const u = Math.min(1, sp.t / sp.dur), e = u * u * (3 - 2 * u);
      const a = -2.2 + e * 1.45, r = 72 - e * 20, h = 25 - e * 6.5;
      pos.set(Math.sin(a) * r * 1.05, h, Math.cos(a) * r * 0.85 + e * 20);
      look.set(0, 2 - e * 1.5, 0);
      fov = 40 - e * 12;
      this.snapCam = true;
    } else if (sp && sp.kind === 'hub') {
      // behind the menus: a slow drift round the stadium, keeping an eye on the play
      const a = this.time * 0.03 + 0.6;
      pos.set(Math.sin(a) * 56, 21 + Math.sin(this.time * 0.05) * 3, Math.cos(a) * 40);
      look.set(this.focus.x * 0.45, 0, this.focus.z * 0.35);
      fov = 38;
    } else if (sp && sp.kind === 'celebrate' && sp.target != null && this.states[sp.target]) {
      // on the pitch side of the scorer (the crowd behind him), swinging gently; never in the net or the stands
      const s = this.states[sp.target];
      const base = Math.atan2(-s.x, -s.z * 1.6);
      const a = base + Math.sin(sp.t * 0.45) * 0.55;
      pos.set(clamp(s.x + Math.sin(a) * 7.5, -P.HALF_L + 0.5, P.HALF_L - 0.5), 2.4, clamp(s.z + Math.cos(a) * 7.5, -P.HALF_W - 1.5, P.HALF_W + 1.5));
      look.set(s.x, 1.25, s.z);
      fov = 34;
    } else if ((st === 'shootout') || (st === 'setpiece' && rs && (rs.k === 'penalty' || (rs.k === 'freekick' && Math.abs(rs.x) > P.HALF_L - 34 && Math.abs(rs.z) < 26 && rs.x * (rs.s === 0 ? b.dirs[0] : b.dirs[1]) > 0)))) {
      // behind the ball, looking at the goal: penalties, shootouts and free kicks in shooting range
      const side = rs ? rs.s : 0;
      const dir = b.dirs ? (st === 'shootout' ? 1 : b.dirs[side]) : 1;
      const gx = dir * P.HALF_L;
      const bxp = rs ? rs.x : ball.x, bzp = rs ? rs.z : ball.z;
      const dx = gx - bxp, dz = -bzp, l = Math.hypot(dx, dz) || 1;
      pos.set(bxp - dx / l * 9, 3.4, bzp - dz / l * 9);
      look.set(gx, 1.2, bzp * 0.2);
      fov = this.portrait ? 50 : 34;
    } else if (mode === 'end') {
      // behind the play, the attack going up the screen for the user's team
      const d = userDir;
      pos.set(this.focus.x - d * 26, 21, this.focus.z * 0.75);
      look.set(this.focus.x + d * 9, 0, this.focus.z * 0.92);
      fov = this.portrait ? 52 : 40;
    } else if (mode === 'tele') {
      pos.set(this.focus.x * 0.9, 13, this.focus.z * 0.4 + 40);
      look.set(this.focus.x, 0.5, this.focus.z * 0.85);
      fov = asp < 1.4 ? 40 : 32;
    } else {
      // broadcast
      pos.set(this.focus.x * 0.8, 18.5, 52 + Math.max(0, this.focus.z) * 0.1);
      look.set(this.focus.x, 0.5, this.focus.z * 0.66);
      fov = asp < 1.4 ? 34 : 25;
    }
    if (this.snapCam) { this.camPos.copy(pos); this.look.copy(look); this.snapCam = false; }
    else {
      const kp = 1 - Math.exp(-dt * 4);
      this.camPos.lerp(pos, kp);
      this.look.lerp(look, 1 - Math.exp(-dt * 6));
    }
    cam.position.copy(this.camPos);
    if (this.shake > 0) { this.shake = Math.max(0, this.shake - dt); const s = this.shake * 0.06; cam.position.x += (Math.random() - 0.5) * s; cam.position.y += (Math.random() - 0.5) * s; }
    cam.lookAt(this.look);
    if (Math.abs(cam.fov - fov) > 0.05) { cam.fov += (fov - cam.fov) * Math.min(1, dt * 3); cam.updateProjectionMatrix(); }
    void B;
  }
  // the camera's forward direction on the grass (the controls turn the stick by it)
  camForward() {
    const d = new THREE.Vector3();
    this.camera.getWorldDirection(d);
    return { x: d.x, z: d.z };
  }
  // A camera that takes over for a moment (the scorer celebrating)
  setSpecial(kind, dur, target) { this.special = { kind, t: 0, dur, target }; this.snapCam = true; }

  // ---------- Replays ----------
  // Play back the last few seconds before a goal: from behind the goal, then from the side, the end in slow motion
  startReplay(goalX, secs = 5.5) {
    const n = Math.min(this.ring.length, Math.round(secs * 30));
    if (n < 30) return false;
    this.replay = { frames: this.ring.slice(-n), t: 0, dur: n / 30, cam: 'goal', goalX, seed: Math.random(), speed: 1 };
    this.snapCam = true;
    return true;
  }
  replayFrame(dt) {
    const r = this.replay;
    // the last two seconds in slow motion
    const slow = r.t > r.dur - 2.2;
    r.t += dt * (slow ? 0.45 : 1);
    if (r.t > r.dur * 0.5 && r.cam === 'goal' && !r.switched) { r.switched = true; r.cam = 'side'; r.t = Math.max(0, r.dur - 3.2); this.snapCam = true; }
    if (r.t >= r.dur) { this.replay = null; this.snapCam = true; this.cut = 1; return { a: this.snapA, b: this.snapB, k: this.alpha }; }
    const f = r.t * 30, i = Math.floor(f);
    const a = r.frames[Math.min(i, r.frames.length - 1)], b = r.frames[Math.min(i + 1, r.frames.length - 1)];
    return { a, b, k: f - i };
  }
  get replaying() { return !!this.replay; }
  skipReplay() { if (this.replay) { this.replay = null; this.snapCam = true; this.cut = 1; } }

  render() { this.renderer.render(this.scene, this.camera); }
  screenPos(v) { const p = v.clone().project(this.camera); return { x: (p.x + 1) / 2, y: (1 - p.y) / 2, front: p.z < 1 }; }
  headPos(idx) { const s = this.states[idx]; if (!s || s.off) return null; return new THREE.Vector3(s.x, s.y + (this.players[idx].rec.height || 1.8) + 0.25, s.z); }
  dispose() {
    for (const F of this.players) disposeFootballer(this.scene, F);
    disposeFootballer(this.scene, this.ref);
    this.stadium.dispose();
    this.scene.traverse((o) => { if (o.geometry) o.geometry.dispose(); });
  }
}
void ACT; void lerp;
