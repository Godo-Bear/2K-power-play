// Footballers in 3D: the shared character model (faces, hair, the captured run) dressed in a football kit, posed from the
// match snapshot. Kicks, tackles, slides, headers, throw-ins, keeper dives and saves, falls, celebrations and skill moves
// are posed from keyframes timed to the match engine, so the foot meets the ball on the frame the engine kicks it.
import * as THREE from 'three';
import { custom, applyCustomPlayer, castShadows, rig } from '../assets.js';
import { ACT, ACT_NAME, CONTACT } from './sim/player.js';

const { refreshDown, rotateWorld, worldQ, applyOverlay, applyLimb, orientShoes, groundFix, resetBody, sampleCurve } = rig;

// ---------- Pose helpers (player space: +x his left, +y up, +z forward) ----------
const N = (x, y, z) => { const l = Math.hypot(x, y, z) || 1; return [x / l, y / l, z / l]; };
// A leg (or arm) from swing angles: th the thigh forward of straight down, sh the shin; sd +1 for a left limb, -1 for a right
const legA = (sd, th, sh, out = 0.07, out2 = 0.03) => [N(sd * out, -Math.cos(th), Math.sin(th)), N(sd * out2, -Math.cos(sh), Math.sin(sh))];
// A limb from vectors whose x is "outward" (away from his middle); sd as above
const LG = (sd, u, l) => [N(sd * u[0], u[1], u[2]), l === 'ball' ? 'ball' : N(sd * l[0], l[1], l[2])];
const lerp3 = (a, b, k) => N(a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k);
const mixL = (a, b, k) => [lerp3(a[0], b[0], k), a[1] === 'ball' || b[1] === 'ball' ? (k < 0.5 ? a[1] : b[1]) : lerp3(a[1], b[1], k)];
const sm = (u) => u * u * (3 - 2 * u);
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
function track(keys, t) {
  if (t <= keys[0][0]) return keys[0][1];
  for (let i = 1; i < keys.length; i++) if (t < keys[i][0]) { const [t0, a] = keys[i - 1], [t1, b] = keys[i]; return mixL(a, b, sm((t - t0) / (t1 - t0))); }
  return keys[keys.length - 1][1];
}
const curve = (keys, t) => sampleCurve(keys, t);
const ARM_REST = (sd) => LG(sd, [0.17, -0.98, 0.03], [0.1, -0.88, 0.45]);
const LEG_REST = (sd) => legA(sd, 0.04, -0.04, 0.08, 0.03);
const ARMS_BEHIND = (sd) => LG(sd, [0.28, -0.84, -0.46], [-0.72, -0.12, -0.68]);    // a defender's arms behind his back (no handball)

// the pose helpers, for the other sports drawn with this rig (rugby)
export const poseKit = { N, legA, LG, lerp3, mixL, sm, clamp, track, curve, ARM_REST, LEG_REST };

// ---------- Making a footballer ----------
const BOOTS = ['#111111', '#f4f4f4', '#ff3b30', '#ffd60a', '#32d74b', '#0a84ff', '#ff6b00', '#bf5af2', '#ff2d92', '#9ef01a'];
const SPONSORS = ['VOLTA', 'NIMBUS', 'KESTREL', 'ORBITEL', 'SOLARA', 'BRISK', 'NORTHWIND', 'HALCYON', 'QUANTA', 'ZEPHYR'];
const hash = (s) => { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; };
const lum = (hex) => { const c = new THREE.Color(hex); return 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b; };
// The number colour: the trim colour if it stands out on the shirt, else black or white
export function numberColor(kit) {
  const s = lum(kit[0]), t = lum(kit[3]);
  if (Math.abs(s - t) > 0.25) return kit[3];
  return s > 0.35 ? '#111111' : '#ffffff';
}
export function sponsorOf(clubId) { return SPONSORS[hash(clubId || 'x') % SPONSORS.length]; }

// o: { rec, kit [shirt, shorts, socks, trim, pattern], keeper, idx, teamId, symbol, glove, ref, scene }
export function makeFootballer(scene, o) {
  const root = new THREE.Group();
  root.name = 'footballer';
  const body = new THREE.Object3D();
  root.add(body);
  scene.add(root);
  const r = o.rec || {};
  const kit = o.kit;
  const team = {
    jerseyColor: kit[0], shortsColor: kit[1], sockColor: kit[2], trimColor: kit[3], pattern: kit[4] || 0, patternColor: kit[5] || kit[3],
    gloveColor: o.glove || '#e9f0f2', isUser: false,
    data: o.ref ? { id: 'SREF', noDecals: true } : { id: o.teamId || '', numColor: numberColor(kit), logo: { symbol: o.symbol || '' }, sponsor: o.keeper ? '' : sponsorOf(o.teamId), secondary: kit[3], soccer: true },
  };
  const id = `${r.first || ''}${r.last || ''}${r.num || 0}`;
  const p = {
    data: {
      first: r.first || '', last: r.last || '', number: r.num ?? 0, height: r.height || 1.8, skin: r.skin || '#c68642', hair: r.hair || '#111111',
      hairStyle: r.hairStyle ?? 2, beard: r.beard ?? 0, shoeUpper: o.ref ? '#111111' : BOOTS[hash(id) % BOOTS.length], shoeSole: o.ref ? '#111111' : BOOTS[(hash(id) >> 5) % BOOTS.length],
    },
    team, root, body, index: o.idx || 0, sport: 'soccer', keeper: !!o.keeper, facing: 0, pos: root.position, y: 0, vel: { x: 0, z: 0 },
  };
  applyCustomPlayer(p);
  const F = {
    p, root, rec: r, keeper: !!o.keeper, ref: !!o.ref, idx: o.idx || 0,
    act: 0, actStart: 0, ballSide: 1, kickBallY: 0.11, kickAux: 0, diveSide: 1, lastY: 0, fall: 0, visible: true, shadow: null,
    walkPhase: Math.random() * 6.28, leanS: 0, rollS: 0, yawS: 0, posOff: new THREE.Vector3(), fixY: 0, bendS: 0, holdT: 0,
    handPos: new THREE.Vector3(), hasHands: false, lookDir: null, celebT: 0,
  };
  // A soft shadow on the grass: under floodlights, a dark spot with four faint shadows reaching out to the corners (one
  // for each bank of lights); players also cast a real shadow from the main light on higher settings
  if (!blobGeo) { blobGeo = new THREE.PlaneGeometry(3.4, 3.4); blobGeo.rotateX(-Math.PI / 2); }
  if (!blobMat) blobMat = new THREE.MeshBasicMaterial({ map: blobTexture(), color: 0x000000, transparent: true, opacity: 1, depthWrite: false });
  F.blob = new THREE.Mesh(blobGeo, blobMat);
  F.blob.position.y = 0.012;
  F.blob.renderOrder = 1;
  scene.add(F.blob);
  return F;
}
let blobGeo = null, blobMat = null;
function blobTexture() {
  const cv = document.createElement('canvas'); cv.width = cv.height = 128;
  const g = cv.getContext('2d');
  const c = 64;
  // the four floodlight shadows, long and faint
  for (let k = 0; k < 4; k++) {
    g.save();
    g.translate(c, c); g.rotate(Math.PI / 4 + k * Math.PI / 2);
    const gr = g.createLinearGradient(0, 0, 0, 56);
    gr.addColorStop(0, 'rgba(255,255,255,0.2)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = gr;
    g.beginPath(); g.moveTo(-5, 0); g.lineTo(-7, 52); g.quadraticCurveTo(0, 58, 7, 52); g.lineTo(5, 0); g.closePath(); g.fill();
    g.restore();
  }
  // the spot under his feet
  const gr = g.createRadialGradient(c, c, 0, c, c, 14);
  gr.addColorStop(0, 'rgba(255,255,255,0.42)'); gr.addColorStop(0.6, 'rgba(255,255,255,0.22)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = gr; g.fillRect(0, 0, 128, 128);
  const t = new THREE.CanvasTexture(cv);
  t.colorSpace = THREE.NoColorSpace;
  return t;
}
export function disposeFootballer(scene, F) {
  scene.remove(F.root); scene.remove(F.blob);
  F.root.traverse((o) => { if (o.geometry && o.isSkinnedMesh) o.geometry.dispose(); });
}

// ---------- The run capture (the same clip basketball uses), phased to the stride ----------
function runOverlay(F, dt, speed, on) {
  const O = F.p.ov;
  if (!O || !O.run) return 0;
  const o = O.run;
  const want = on ? clamp((speed - 2.3) / 1.4, 0, 1) : 0;
  o.w += (want - o.w) * Math.min(1, dt * 10);
  if (o.w < 0.005) { o.w = 0; return 0; }
  const cyc = o.dur / 2;
  const ph = ((F.walkPhase % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
  applyOverlay(o, (ph / (Math.PI * 2)) * cyc, o.w, false);
  return o.w;
}

// Walking legs and arms (below running speed the capture fades out and these take over)
function strideLegs(ph, amp, out) {
  const s = Math.sin(ph), c = Math.cos(ph);
  const leg = (sd, sw, cs) => {
    const th = sw * amp;
    const lift = Math.max(0, cs) * amp * 1.5;
    return legA(sd, th, th - lift - 0.06, 0.07, 0.03);
  };
  out.lL = leg(1, s, c); out.lR = leg(-1, -s, -c);
  const arm = (sd, sw) => LG(sd, [0.14, -Math.cos(sw * amp * 0.8), Math.sin(sw * amp * 0.8)], [0.08, -Math.cos(sw * amp * 0.8 + 0.5), Math.sin(sw * amp * 0.8 + 0.5)]);
  out.aL = arm(1, -s); out.aR = arm(-1, s);
}

// ---------- Kicks ----------
const KPOW = { [ACT.pass]: 0.35, [ACT.through]: 0.45, [ACT.lob]: 0.62, [ACT.cross]: 0.75, [ACT.shot]: 1, [ACT.finesse]: 0.85, [ACT.chip]: 0.5, [ACT.clear]: 0.92, [ACT.volley]: 0.9, [ACT.gkkick]: 1, [ACT.penalty]: 1 };
const KICKS = new Set(Object.keys(KPOW).map(Number));
function kickPose(F, s, out) {
  const k = s.act, at = CONTACT[ACT_NAME[k]] || 0.2, t = s.t, pw = KPOW[k] ?? 0.6;
  const left = (F.kickAux & 1) === 1;
  const sdK = left ? 1 : -1, sdP = -sdK;
  const lob = k === ACT.lob || k === ACT.chip, cross = k === ACT.cross;
  const t0 = k === ACT.penalty ? at - 0.3 : k === ACT.gkkick ? at - 0.24 : 0;
  const tb = t0 + (at - t0) * 0.55, tc = at, tf = at + 0.12 + 0.06 * pw, te = at + 0.3 + 0.12 * pw;
  const raise = k === ACT.gkkick ? (F.kickHeld ? 0.8 : 0) : k === ACT.volley ? clamp((F.kickBallY - 0.12) / 0.8, 0, 1) : 0;
  const thB = -(0.22 + 0.38 * pw), shB = -(1.05 + 1.25 * pw);
  const thC = 0.36 + 0.08 * pw + raise * 0.95, shC = thC - 0.1;
  const thF = 0.62 + 0.8 * pw + raise * 0.3, shF = thF - 0.32;
  const inX = k === ACT.pass || k === ACT.through || k === ACT.finesse ? -0.12 : 0.03;
  const punt = k === ACT.gkkick && F.kickHeld;
  if (t < t0) {
    // the run-up to a penalty or the keeper's punt: strides until the kick itself (the keeper keeps the ball in his hands)
    if (punt) { out.aL = LG(1, [0.22, -0.42, 0.88], [-0.32, -0.05, 0.95]); out.aR = LG(-1, [0.22, -0.42, 0.88], [-0.32, -0.05, 0.95]); out.holdBall = true; }
    return false;
  }
  out.lK = track([[t0, legA(sdK, 0.05, -0.08)], [tb, legA(sdK, thB, shB, 0.09, 0.05)], [tc, legA(sdK, thC, shC, inX, inX)], [tf, legA(sdK, thF, shF, 0, -0.02)], [te, legA(sdK, 0.08, -0.05)]], t);
  out.lP = track([[t0, legA(sdP, 0.05, -0.06)], [tb, legA(sdP, 0.18, -0.12, 0.1)], [tc, legA(sdP, 0.3, -0.12, 0.12)], [tf, legA(sdP, 0.14, 0.02, 0.1)], [te, legA(sdP, 0.06, -0.04)]], t);
  const ak = 0.3 + 0.7 * pw;
  const aK = track([[t0, ARM_REST(sdK)], [tb, mixL(ARM_REST(sdK), LG(sdK, [0.38, -0.78, -0.5], [0.22, -0.6, 0.05]), ak)], [tc, mixL(ARM_REST(sdK), LG(sdK, [0.42, -0.78, 0.3], [0.25, -0.4, 0.85]), ak)],
    [tf, mixL(ARM_REST(sdK), LG(sdK, [0.32, -0.66, 0.6], [0.18, -0.22, 0.95]), ak)], [te, ARM_REST(sdK)]], t);
  const aP = track([[t0, ARM_REST(sdP)], [tb, mixL(ARM_REST(sdP), LG(sdP, [0.85, -0.25, 0.45], [0.55, 0.15, 0.8]), ak)], [tc, mixL(ARM_REST(sdP), LG(sdP, [0.88, -0.32, 0.12], [0.62, 0, 0.35]), ak)],
    [tf, mixL(ARM_REST(sdP), LG(sdP, [0.75, -0.38, -0.42], [0.5, -0.15, -0.3]), ak)], [te, ARM_REST(sdP)]], t);
  if (left) { out.lL = out.lK; out.lR = out.lP; out.aL = aK; out.aR = aP; } else { out.lR = out.lK; out.lL = out.lP; out.aR = aK; out.aL = aP; }
  // the keeper's punt: the ball held out in both hands until he lets it drop
  if (punt && t < t0 + 0.02) { out.aL = LG(1, [0.22, -0.42, 0.88], [-0.32, -0.05, 0.95]); out.aR = LG(-1, [0.22, -0.42, 0.88], [-0.32, -0.05, 0.95]); out.holdBall = true; }
  const lc = lob ? (k === ACT.chip ? -0.2 : -0.15) : cross ? -0.05 : k === ACT.volley ? -0.12 : 0.16 * pw;
  out.lean = curve([[t0, 0.04], [tb, lob ? -0.06 : 0.04], [tc, lc], [tf, lob ? -0.12 : 0.07], [te, 0.03]], t);
  out.roll = curve([[t0, 0], [tb, 0.05], [tc, 0.12 + 0.32 * raise], [tf, 0.1], [te, 0]], t) * (left ? 1 : -1) * (0.5 + 0.5 * pw);
  out.yaw = curve([[t0, 0], [tb, -0.16], [tc, 0.02], [tf, 0.14], [te, 0]], t) * pw * (left ? -1 : 1);
  out.rate = 34;
  return true;
}

// ---------- Everything else he can be doing ----------
function actionPose(F, s, ctx, out) {
  const t = s.t, k = s.act;
  const gk = F.keeper;
  switch (k) {
    case ACT.throwin: {
      // both hands behind the head, then over and forward, both feet on the ground
      const keys = [[0, LG(1, [0.25, 0.95, -0.15], [-0.32, 0.72, -0.6])], [0.32, LG(1, [0.3, 0.85, -0.42], [-0.45, 0.35, -0.82])], [0.5, LG(1, [0.22, 0.72, 0.66], [-0.12, 0.36, 0.92])], [0.66, LG(1, [0.2, 0.2, 0.96], [-0.04, 0, 1])], [0.95, ARM_REST(1)]];
      const a = track(keys, t);
      out.aL = a; out.aR = [N(-a[0][0], a[0][1], a[0][2]), N(-a[1][0], a[1][1], a[1][2])];
      out.lL = legA(1, 0.22, 0.04); out.lR = legA(-1, -0.16, -0.32);
      out.lean = curve([[0, 0], [0.32, -0.28], [0.55, 0.25], [0.95, 0.04]], t);
      out.rateA = 30; out.holdBall = t < 0.5;
      return;
    }
    case ACT.tackle: {
      const sd = F.ballSide >= 0 ? 1 : -1;      // the leg on the ball's side goes in
      const reach = track([[0, legA(sd, 0.1, -0.2)], [0.16, LG(sd, [0.26, -0.62, 0.74], [0.2, -0.76, 0.62])], [0.34, LG(sd, [0.24, -0.66, 0.7], [0.18, -0.8, 0.58])], [0.5, LEG_REST(sd)]], t);
      const plant = track([[0, legA(-sd, 0.12, -0.1)], [0.16, legA(-sd, 0.55, -0.15, 0.1)], [0.34, legA(-sd, 0.5, -0.12, 0.1)], [0.5, LEG_REST(-sd)]], t);
      if (sd > 0) { out.lL = reach; out.lR = plant; } else { out.lR = reach; out.lL = plant; }
      const armOut = LG(-sd, [0.82, -0.3, 0.42], [0.5, 0, 0.82]), armBack = LG(sd, [0.55, -0.62, -0.42], [0.3, -0.45, 0.2]);
      const ab = track([[0, ARM_REST(-sd)], [0.16, armOut], [0.4, armOut], [0.5, ARM_REST(-sd)]], t);
      const aa = track([[0, ARM_REST(sd)], [0.16, armBack], [0.4, armBack], [0.5, ARM_REST(sd)]], t);
      if (sd > 0) { out.aR = ab; out.aL = aa; } else { out.aL = ab; out.aR = aa; }
      out.lean = curve([[0, 0.08], [0.16, 0.34], [0.36, 0.3], [0.5, 0.05]], t);
      out.rate = 30;
      return;
    }
    case ACT.slide: {
      // down on his side, the tackling leg out along the grass, the other bent under him
      const sd = F.ballSide >= 0 ? 1 : -1;
      const d = sm(clamp(t / 0.14, 0, 1));
      const lead = mixL(LG(sd, [0.1, -0.6, 0.8], [0.1, -0.55, 0.83]), LG(sd, [0.06, -0.14, 1], [0.04, -0.1, 1]), d);
      const tuck = mixL(legA(-sd, 0.2, -0.2), LG(-sd, [0.16, 0.25, 0.95], [0.08, -0.85, 0.5]), d);
      if (sd > 0) { out.lL = lead; out.lR = tuck; } else { out.lR = lead; out.lL = tuck; }
      const support = mixL(ARM_REST(-sd), LG(-sd, [0.45, -0.72, -0.52], [0.25, -0.95, -0.15]), d), up = mixL(ARM_REST(sd), LG(sd, [0.75, 0.3, 0.55], [0.4, 0.6, 0.7]), d);
      if (sd > 0) { out.aR = support; out.aL = up; } else { out.aL = support; out.aR = up; }
      out.lean = -1.22 * d; out.roll = 0.32 * d * (sd > 0 ? -1 : 1);
      out.rate = 40; out.lying = d;
      return;
    }
    case ACT.fall: {
      if (F.fall === 2) {
        // getting up after a slide: sit up, gather the feet, stand
        const sd = F.ballSide >= 0 ? 1 : -1;
        const keys = (s2) => [[0, LG(s2, [0.06, -0.14, 1], [0.04, -0.1, 1])], [0.3, LG(s2, [0.1, -0.05, 1], [0.05, -0.3, 0.95])], [0.6, LG(s2, [0.15, 0.35, 0.92], [0.05, -0.9, 0.4])],
          [0.85, legA(s2, 0.95, -0.7, 0.14, 0.06)], [1.15, LEG_REST(s2)]];
        out.lL = track(keys(1), t); out.lR = track(keys(-1), t);
        const arms = (s2) => [[0, LG(s2, [0.45, -0.72, -0.52], [0.25, -0.95, -0.15])], [0.55, LG(s2, [0.4, -0.75, -0.5], [0.2, -0.97, -0.1])], [0.85, LG(s2, [0.45, -0.6, 0.65], [0.3, -0.5, 0.8])], [1.15, ARM_REST(s2)]];
        out.aL = track(arms(1), t); out.aR = track(arms(-1), t);
        out.lean = curve([[0, -1.22], [0.3, -1.1], [0.6, -0.55], [0.85, 0.35], [1.15, 0.02]], t);
        out.roll = curve([[0, 0.32], [0.4, 0.12], [0.7, 0]], t) * (sd > 0 ? -1 : 1);
        out.lying = curve([[0, 1], [0.6, 0.85], [0.95, 0]], t);
        out.rate = 16;
        return;
      }
      // tripped: pitched forward onto the grass, a moment down, then up again
      const legs = (s2, kick) => [[0, kick ? legA(s2, -0.5, -1.4, 0.1) : legA(s2, 0.25, -0.2)], [0.3, legA(s2, -0.1, -0.5, 0.12)], [0.5, LG(s2, [0.12, -0.15, -1], [0.06, -0.05, -1])],
        [1.05, LG(s2, [0.12, -0.15, -1], [0.06, -0.05, -1])], [1.25, legA(s2, 0.95, -0.75, 0.14, 0.06)], [1.5, LEG_REST(s2)]];
      out.lL = track(legs(1, F.idx % 2 === 0), t); out.lR = track(legs(-1, F.idx % 2 === 1), t);
      const arms = (s2) => [[0, LG(s2, [0.42, -0.2, 0.88], [0.3, 0, 0.95])], [0.32, LG(s2, [0.35, -0.6, 0.72], [0.25, -0.75, 0.6])], [0.5, LG(s2, [0.62, -0.7, 0.35], [0.1, -0.9, 0.42])],
        [1.05, LG(s2, [0.62, -0.7, 0.35], [0.1, -0.9, 0.42])], [1.25, LG(s2, [0.3, -0.85, 0.42], [0.2, -0.9, 0.38])], [1.5, ARM_REST(s2)]];
      out.aL = track(arms(1), t); out.aR = track(arms(-1), t);
      out.lean = curve([[0, 0.3], [0.3, 0.95], [0.5, 1.42], [1.05, 1.42], [1.25, 0.5], [1.5, 0.02]], t);
      out.lying = curve([[0, 0], [0.35, 0.7], [0.5, 1], [1.05, 1], [1.3, 0]], t);
      out.rate = 22;
      return;
    }
    case ACT.stumble: {
      const g = Math.sin(clamp(t / 0.45, 0, 1) * Math.PI);
      out.aL = mixL(ARM_REST(1), LG(1, [0.75, -0.3, 0.35], [0.5, 0.05, 0.75]), g); out.aR = mixL(ARM_REST(-1), LG(-1, [0.6, -0.5, 0.45], [0.3, -0.1, 0.9]), g);
      out.lL = legA(1, 0.35 * g, -0.3 * g); out.lR = legA(-1, -0.3 * g, -0.6 * g);
      out.lean = 0.28 * g; out.rate = 24;
      return;
    }
    case ACT.header: case ACT.jump: {
      const air = s.y > 0.03;
      if (gk && k === ACT.jump) {
        // the keeper going up for a cross: both hands reach for the ball
        out.aL = LG(1, [0.22, 0.95, 0.22], 'ball'); out.aR = LG(-1, [0.22, 0.95, 0.22], 'ball');
        out.lL = legA(1, 0.55, -0.4); out.lR = legA(-1, 0.05, -0.15);
        out.lean = -0.05; out.rate = 26;
        return;
      }
      const ar = track([[0, LG(1, [0.6, 0.25, 0.75], [0.2, 0.65, 0.72])], [0.2, LG(1, [0.85, 0.2, 0.45], [0.35, 0.45, 0.8])], [0.5, ARM_REST(1)]], t);
      out.aL = ar; out.aR = [N(-ar[0][0], ar[0][1], ar[0][2]), N(-ar[1][0], ar[1][1], ar[1][2])];
      if (air) { out.lL = track([[0, legA(1, 0.6, -0.3)], [0.2, legA(1, 0.18, -1.15)], [0.45, legA(1, 0.1, -0.25)]], t); out.lR = track([[0, legA(-1, 0.02, -0.12)], [0.2, legA(-1, 0.1, -1.05)], [0.45, legA(-1, 0.08, -0.2)]], t); }
      out.lean = k === ACT.header ? curve([[0, 0], [0.1, -0.22], [0.24, 0.32], [0.45, 0.05]], t) : -0.05;
      out.rate = 26;
      return;
    }
    case ACT.trap: {
      out.aL = LG(1, [0.85, -0.3, -0.35], [0.55, -0.1, -0.2]); out.aR = LG(-1, [0.85, -0.3, -0.35], [0.55, -0.1, -0.2]);
      out.lean = -0.24 * Math.sin(clamp(t / 0.3, 0, 1) * Math.PI); out.rate = 26;
      return;
    }
    case ACT.block: {
      out.aL = ARMS_BEHIND(1); out.aR = ARMS_BEHIND(-1);
      const sd = F.ballSide >= 0 ? 1 : -1;
      const stretch = LG(sd, [0.5, -0.82, 0.2], [0.45, -0.86, 0.15]);
      if (sd > 0) out.lL = stretch; else out.lR = stretch;
      out.lean = 0.12; out.rate = 30;
      return;
    }
    case ACT.dive: return divePose(F, s, ctx, out);
    case ACT.catch: case ACT.hold: case ACT.save: case ACT.punch: {
      if (k === ACT.punch) {
        const a = track([[0, LG(1, [0.3, 0.5, 0.8], [0.2, 0.7, 0.68])], [0.18, LG(1, [0.15, 0.97, 0.18], [0.08, 0.99, 0.1])], [0.6, ARM_REST(1)]], t);
        out.aL = a; out.aR = [N(-a[0][0], a[0][1], a[0][2]), N(-a[1][0], a[1][1], a[1][2])];
        out.lL = legA(1, 0.4, -0.3); out.rate = 30;
        return;
      }
      if (s.held || k === ACT.catch) {
        // the ball gathered into the chest: forearms close around it
        out.aL = LG(1, [0.3, -0.55, 0.78], [-0.48, 0.22, 0.85]); out.aR = LG(-1, [0.3, -0.55, 0.78], [-0.48, 0.22, 0.85]);
        out.lean = k === ACT.catch ? 0.18 * Math.sin(clamp(t / 0.5, 0, 1) * Math.PI) : 0.04;
        out.holdBall = !!s.held; out.rate = 24;
        return;
      }
      // a parry from where he stands: the hands push at the ball
      const sd = F.ballSide >= 0 ? 1 : -1;
      const hi = F.kickBallY > 1.3;
      const reach = LG(sd, [0.7, hi ? 0.6 : -0.1, 0.45], [0.6, hi ? 0.7 : 0.05, 0.5]);
      const r = track([[0, ARM_REST(sd)], [0.12, reach], [0.4, reach], [0.6, ARM_REST(sd)]], t);
      if (sd > 0) { out.aL = r; out.aR = mixL(ARM_REST(-1), LG(-1, [0.2, 0.3, 0.9], [0.1, 0.4, 0.9]), 0.6); } else { out.aR = r; out.aL = mixL(ARM_REST(1), LG(1, [0.2, 0.3, 0.9], [0.1, 0.4, 0.9]), 0.6); }
      out.roll = (sd > 0 ? -0.25 : 0.25) * Math.sin(clamp(t / 0.6, 0, 1) * Math.PI);
      out.rate = 30;
      return;
    }
    case ACT.gkthrow: {
      // an overarm throw: the ball cocked behind his head, over the top, the other arm pointing the way
      const at = CONTACT.gkthrow;
      out.aR = track([[0, LG(-1, [0.3, -0.55, 0.78], [-0.48, 0.22, 0.85])], [at * 0.55, LG(-1, [0.35, 0.3, -0.88], [0.2, 0.75, -0.6])], [at, LG(-1, [0.18, 0.85, 0.5], [0.08, 0.6, 0.8])], [at + 0.22, LG(-1, [0.15, -0.2, 0.97], [0.1, -0.4, 0.9])], [at + 0.5, ARM_REST(-1)]], t);
      out.aL = track([[0, LG(1, [0.3, -0.55, 0.78], [-0.48, 0.22, 0.85])], [at * 0.55, LG(1, [0.3, 0.12, 0.95], [0.25, 0.2, 0.95])], [at + 0.22, LG(1, [0.6, -0.4, 0.6], [0.4, -0.2, 0.85])], [at + 0.5, ARM_REST(1)]], t);
      out.lL = track([[0, LEG_REST(1)], [at * 0.6, legA(1, 0.42, 0.1, 0.1)], [at + 0.3, legA(1, 0.3, 0.05)], [at + 0.5, LEG_REST(1)]], t);
      out.lR = track([[0, LEG_REST(-1)], [at * 0.6, legA(-1, -0.25, -0.4)], [at + 0.3, legA(-1, -0.1, -0.5)], [at + 0.5, LEG_REST(-1)]], t);
      out.lean = curve([[0, 0], [at * 0.55, -0.18], [at, 0.22], [at + 0.4, 0.04]], t);
      out.holdBall = t < at; out.handR = t > at * 0.3; out.rate = 30;
      return;
    }
    case ACT.celebrate: return celebratePose(F, s, ctx, out);
    case ACT.dejected: {
      const v = F.idx % 3;
      if (v === 0) { out.aL = LG(1, [0.72, 0.62, 0.22], [-0.78, 0.32, -0.15]); out.aR = LG(-1, [0.72, 0.62, 0.22], [-0.78, 0.32, -0.15]); out.lean = -0.06; }       // hands on his head
      else if (v === 1) { out.aL = LG(1, [0.58, -0.78, -0.12], [-0.55, -0.3, 0.3]); out.aR = LG(-1, [0.58, -0.78, -0.12], [-0.55, -0.3, 0.3]); out.lean = 0.1; }  // hands on his hips
      else if (s.sp < 0.6) { out.aL = LG(1, [0.18, -0.8, 0.58], [0.06, -0.95, 0.3]); out.aR = LG(-1, [0.18, -0.8, 0.58], [0.06, -0.95, 0.3]); out.lean = 0.5; out.bend = 0.35; out.lL = legA(1, 0.35, -0.25); out.lR = legA(-1, 0.35, -0.25); }   // hands on his knees
      out.rate = 8; out.lookDown = true;
      return;
    }
    case ACT.walkoff: { out.lean = 0.08; out.lookDown = true; return; }
    case ACT.skill: return skillPose(F, s, out);
    default: return;
  }
}

// ---------- The keeper's dive ----------
// He pushes off, flies flat across the goal with both hands leading, lands on his side and gets back up.
// The body turns about his hips (not his feet), so his hands reach about as far as the engine's keeper can.
function divePose(F, s, ctx, out) {
  const t = s.t, a = F.dive || { go: 0.05, dur: 0.4, high: false, low: false };
  const side = F.diveSide;                      // +1: to his right, -1: to his left
  const sd = side > 0 ? -1 : 1;                 // the limbs on the side he dives to (+1 left)
  const ft = t - a.go;
  const airT = Math.max(0.3, a.dur);
  if (ft < 0) {
    // the set: knees bend, hands come up
    const g = sm(clamp(t / Math.max(0.05, a.go), 0, 1));
    out.lL = legA(1, 0.3 * g + 0.04, -0.3 * g, 0.12); out.lR = legA(-1, 0.3 * g + 0.04, -0.3 * g, 0.12);
    out.aL = LG(1, [0.5, -0.3, 0.8], [0.3, 0.3, 0.9]); out.aR = LG(-1, [0.5, -0.3, 0.8], [0.3, 0.3, 0.9]);
    out.lean = 0.12 * g; out.rate = 30;
    return;
  }
  const up = a.high ? 0.55 : a.low ? -0.35 : 0.05;     // how high the hands go
  const rollMax = a.low ? 1.42 : a.high ? 1.15 : 1.3;
  const fly = sm(clamp(ft / 0.16, 0, 1));
  const land = clamp((ft - airT) / 0.18, 0, 1);
  const rise = clamp((ft - airT - 0.4) / 0.5, 0, 1);
  const roll = (rollMax * fly + (1.52 - rollMax) * land) * (1 - sm(rise));
  out.roll = roll * side;
  out.lean = 0.12 * (1 - fly) + (a.high ? -0.1 : 0.04) * fly * (1 - rise);
  // hands: up along his body toward the ball, both together (they stay on the ball if he holds it)
  const th = roll;                               // the body's lean from upright
  const dirx = side > 0 ? -1 : 1;               // player-space x toward the dive side (+x is his left)
  const ax = Math.sin(th) * dirx, ay = Math.cos(th) + up * 0.6;
  const armHi = [N(ax * 0.95 + dirx * 0.05, ay, 0.28 + up * 0.08), N(ax, ay + 0.1, 0.34)];
  const armLo = [N(ax * 0.9 - dirx * 0.08, ay - 0.05, 0.3), N(ax, ay, 0.38)];
  const held = s.held;
  if (held && land > 0.2) {
    out.aL = LG(1, [0.3, -0.55, 0.78], [-0.48, 0.22, 0.85]); out.aR = LG(-1, [0.3, -0.55, 0.78], [-0.48, 0.22, 0.85]);
    out.holdBall = true;
  } else if (rise > 0.3) {
    out.aL = mixL(armHi, LG(1, [0.45, -0.6, 0.6], [0.3, -0.7, 0.6]), sm(rise)); out.aR = mixL(armLo, LG(-1, [0.45, -0.6, 0.6], [0.3, -0.7, 0.6]), sm(rise));
  } else {
    // the leading arm is the one on the dive side
    if (sd > 0) { out.aL = armHi; out.aR = armLo; } else { out.aR = armHi; out.aL = armLo; }
    if (held) out.holdBall = true;
  }
  // legs trail behind the body, the top one kicked up a little
  const lx = -dirx;                              // toward his feet's side
  const lt = [N(Math.sin(th) * lx * 0.95, -Math.cos(th), 0.08), N(Math.sin(th) * lx, -Math.cos(th), -0.15)];
  const lb = [N(Math.sin(th) * lx * 0.8, -Math.cos(th), 0.25), N(Math.sin(th) * lx * 0.9, -Math.cos(th) - 0.2, -0.3)];
  if (rise > 0.05) {
    const kneel = legA(1, 0.9, -0.6, 0.14, 0.06), kneelR = legA(-1, 0.9, -0.6, 0.14, 0.06);
    const g = sm(rise);
    out.lL = mixL(sd > 0 ? lt : lb, rise > 0.85 ? LEG_REST(1) : kneel, g); out.lR = mixL(sd > 0 ? lb : lt, rise > 0.85 ? LEG_REST(-1) : kneelR, g);
  } else if (fly > 0.05) { out.lL = sd > 0 ? lt : lb; out.lR = sd > 0 ? lb : lt; }
  out.pivot = 1 - sm(rise);                      // turn about the hips
  out.lying = Math.max(land, 0) * (1 - sm(rise));
  out.rate = 30;
}

// ---------- Celebrations ----------
function celebratePose(F, s, ctx, out) {
  const t = s.t, aux = s.aux;
  const style = (aux & 15) - 1, scorer = (aux & 16) !== 0;
  const moving = s.sp > 2.2;
  const w = Math.sin(t * 7);
  if (!scorer) {
    // teammates: run to him arms up, then the hug
    if (moving) { out.aL = LG(1, [0.42, 0.86, 0.28], [0.3, 0.92, 0.25]); out.aR = LG(-1, [0.42, 0.86, 0.28], [0.3, 0.92, 0.25]); out.armsOver = true; }
    else { out.aL = LG(1, [0.55, -0.05, 0.84], [-0.62, 0.1, 0.78]); out.aR = LG(-1, [0.55, -0.05, 0.84], [-0.62, 0.1, 0.78]); out.bounce = 0.04; }
    out.rate = 12;
    return;
  }
  switch (style) {
    case 0:   // the aeroplane
      out.aL = LG(1, [0.98, -0.02, -0.12], [0.98, 0.06, -0.12]); out.aR = LG(-1, [0.98, -0.02, -0.12], [0.98, 0.06, -0.12]);
      out.roll = Math.sin(t * 2.2) * 0.22; out.armsOver = true;
      break;
    case 1:   // fist pumps
      out.aR = LG(-1, [0.45, -0.25, 0.85], [0.12, 0.92 + 0.08 * w, 0.35]); out.aL = moving ? LG(1, [0.3, -0.7, 0.6], [0.2, -0.2, 0.95]) : LG(1, [0.45, -0.25, 0.85], [0.12, 0.92 - 0.08 * w, 0.35]);
      out.armsOver = true; out.lean = -0.08;
      break;
    case 2:   // both arms up, jumping
      out.aL = LG(1, [0.45, 0.88, 0.12], [0.32, 0.93, 0.12]); out.aR = LG(-1, [0.45, 0.88, 0.12], [0.32, 0.93, 0.12]);
      out.armsOver = true; out.lean = -0.1; if (!moving) out.hop = Math.max(0, Math.sin(t * 6.5)) * 0.22;
      break;
    case 3:   // pointing to the sky
      out.aL = LG(1, [0.14, 0.95, 0.28], [0.06, 0.97, 0.24]); out.aR = LG(-1, [0.14, 0.95, 0.28], [0.06, 0.97, 0.24]);
      out.armsOver = true; out.lean = -0.12; out.lookUp = true;
      break;
    default:  // a hand on the crest, the other cupped to his ear for the crowd
      out.aR = LG(-1, [0.55, -0.45, 0.7], [-0.72, 0.42, 0.55]); out.aL = LG(1, [0.85, 0.38, -0.1], [-0.4, 0.9, 0.12]);
      out.armsOver = true; out.lean = -0.06;
      break;
  }
  out.rate = 12;
}

// ---------- Skill moves ----------
function skillPose(F, s, out) {
  const type = s.aux, u = clamp(s.t / Math.max(0.3, F.skillDur || 0.55), 0, 1);
  const side = F.skillSide || 1;
  const sd = side > 0 ? 1 : -1;
  switch (type) {
    case 1: {   // a step-over: one leg circles round the front of the ball, then he goes the other way
      const g = clamp(u / 0.45, 0, 1);
      const a = g * Math.PI;
      const legS = [N(sd * (0.05 - Math.sin(a) * 0.55), -0.85, 0.35 + Math.sin(a) * 0.25), N(sd * (0.03 - Math.sin(a) * 0.5), -0.9, 0.28 + Math.sin(a) * 0.2)];
      if (u < 0.45) { if (sd > 0) out.lL = legS; else out.lR = legS; }
      out.roll = (u < 0.45 ? Math.sin(g * Math.PI) * 0.3 : -0.1) * (side > 0 ? -1 : 1);
      out.rate = 30;
      break;
    }
    case 2: {   // the drag: the sole rolls the ball across him
      const leg = mixL(LG(-sd, [0.35, -0.85, 0.35], [0.3, -0.9, 0.3]), LG(-sd, [-0.15, -0.95, 0.2], [-0.12, -0.97, 0.15]), sm(u));
      if (sd > 0) out.lR = leg; else out.lL = leg;
      out.roll = 0.12 * (side > 0 ? -1 : 1); out.rate = 28;
      break;
    }
    case 3: {   // the drag-back: the sole on top of the ball pulls it back as he turns
      const leg = track([[0, legA(-1, 0.1, -0.05)], [0.25, legA(-1, 0.6, 0.45, 0.06)], [0.55, legA(-1, -0.1, -0.2, 0.06)], [1, LEG_REST(-1)]], u);
      out.lR = leg; out.lean = curve([[0, 0], [0.3, -0.12], [0.7, 0.05], [1, 0]], u); out.rate = 28;
      break;
    }
    case 4: {   // the roulette: spinning on the ball, the feet taking turns on it
      const ph = u * Math.PI * 2;
      out.lL = legA(1, 0.25 * Math.max(0, Math.sin(ph)), -0.2 * Math.max(0, Math.sin(ph))); out.lR = legA(-1, 0.25 * Math.max(0, -Math.sin(ph)), -0.2 * Math.max(0, -Math.sin(ph)));
      out.aL = LG(1, [0.7, -0.5, 0.2], [0.5, -0.2, 0.5]); out.aR = LG(-1, [0.7, -0.5, 0.2], [0.5, -0.2, 0.5]);
      out.rate = 30;
      break;
    }
    case 5: {   // the flick: the ball rolled up the back of one leg and flicked over his head
      out.lR = track([[0, LEG_REST(-1)], [0.3, legA(-1, 0.25, 0.15)], [0.45, legA(-1, -0.45, -2.6)], [0.7, legA(-1, -0.1, -0.4)], [1, LEG_REST(-1)]], u);
      out.lean = curve([[0, 0], [0.45, 0.2], [0.8, 0]], u); out.rate = 34;
      break;
    }
    default: break;
  }
}

// ---------- The body: bend at the hips and the head turned toward what he watches ----------
const UP = new THREE.Vector3(0, 1, 0);
const _fw = new THREE.Vector3(), _sd = new THREE.Vector3(), _q = new THREE.Quaternion(), _q2 = new THREE.Quaternion(), _q3 = new THREE.Quaternion();
const _v = new THREE.Vector3(), _v2 = new THREE.Vector3(), _want = new THREE.Vector3();
function bodyLayer(F, dt, yaw, bend, twist, look, lookW) {
  const p = F.p, r = p.bodyRig;
  if (!r) return;
  const top = p.customModel.children[0] || p.customModel;
  F.bendS += (bend - F.bendS) * Math.min(1, dt * 7);
  _fw.set(Math.sin(yaw), 0, Math.cos(yaw));
  _sd.crossVectors(UP, _fw).normalize();
  const parts = [0.38, 0.34, 0.28];
  r.spine.forEach((bone, i) => {
    refreshDown(top, bone);
    _q.setFromAxisAngle(_sd, F.bendS * (parts[i] || 0.3));
    if (i === r.spine.length - 1 && twist) _q.premultiply(_q2.setFromAxisAngle(UP, twist));
    rotateWorld(bone, _q);
  });
  if (!look || lookW <= 0) return;
  refreshDown(top, r.head);
  const hp = _v2.setFromMatrixPosition(r.head.matrixWorld);
  const d = _v.copy(look).sub(hp);
  const horiz = Math.hypot(d.x, d.z) || 1e-6;
  let a = Math.atan2(_fw.z * d.x - _fw.x * d.z, _fw.x * d.x + _fw.z * d.z);
  a = clamp(a, -1.2, 1.2);
  const pitch = clamp(Math.atan2(d.y, horiz), -0.6, 0.5);
  _want.set(Math.sin(yaw + a) * Math.cos(pitch), Math.sin(pitch), Math.cos(yaw + a) * Math.cos(pitch));
  if (!F.lookDir) F.lookDir = _want.clone();
  F.lookDir.lerp(_want, Math.min(1, dt * 7)).normalize();
  const turn = (bone, share) => {
    refreshDown(top, r.head);
    const face = _v2.copy(r.faceLocal).applyQuaternion(worldQ(r.head, _q3));
    _q.setFromUnitVectors(face, F.lookDir);
    _q.slerp(_q2.identity(), 1 - lookW * share);
    rotateWorld(bone, _q);
  };
  if (r.neck) turn(r.neck, 0.4);
  turn(r.head, 1);
}

// The lowest point of the body while he is on the ground (feet, knees, hips, hands, head), above his feet's floor
const _lp = new THREE.Vector3();
function lowestPoint(F) {
  const b = F.p.bones, top = F.p.customModel.children[0] || F.p.customModel;
  let lo = Infinity;
  const pts = [b.ftL, b.ftR, b.llL, b.llR, b.ulL, b.ulR, b.laL, b.laR, b.head, b.chest];
  for (const o of pts) { if (!o) continue; refreshDown(top, o); _lp.setFromMatrixPosition(o.matrixWorld); if (_lp.y < lo) lo = _lp.y; }
  if (F.p.knuckles) for (const o of F.p.knuckles) { refreshDown(top, o); _lp.setFromMatrixPosition(o.matrixWorld); if (_lp.y < lo) lo = _lp.y; }
  return lo === Infinity ? 0 : lo - F.root.position.y;
}

// The lowest ankle, above the floor of his feet
function footLow(F) {
  const b = F.p.bones, top = F.p.customModel.children[0] || F.p.customModel;
  let lo = Infinity;
  for (const o of [b.ftL, b.ftR]) { if (!o) continue; refreshDown(top, o); _lp.setFromMatrixPosition(o.matrixWorld); if (_lp.y < lo) lo = _lp.y; }
  return lo === Infinity ? 0 : lo - F.root.position.y;
}

// ---------- One frame for one footballer ----------
// s: { x, z, f, y, sp, act, t, aux, flags, held }  ctx: { ball (Vector3), dt, camera frustum test, dead, ... }
const _out = {};
export function animateFootballer(F, dt, s, ctx) {
  const p = F.p, h = p.customModel;
  if (!h) return;
  F.root.position.set(s.x, s.y, s.z);
  F.root.visible = !s.off;
  F.blob.visible = !s.off && F.visible;
  F.blob.position.set(s.x, 0.012, s.z);
  F.blob.scale.setScalar(1 - Math.min(0.5, s.y * 0.4));
  if (s.off) return;
  // a new action starts: remember what it needs (which side the ball is on, how high, the dive's details)
  const poser = ctx.poser || null;      // another sport's poses (its own action numbers)
  if (s.act !== F.act || (s.t < F.lastT - 0.05 && s.act)) {
    F.act = s.act;
    F.actNew = true;
    F.kickAux = s.aux;
    const bx = ctx.ball.x - s.x, bz = ctx.ball.z - s.z, c = Math.cos(s.f), sn = Math.sin(s.f);
    const lx = bx * c - bz * sn;                      // + to his left
    F.ballSide = lx >= 0 ? 1 : -1;
    F.kickBallY = ctx.ball.y;
    F.kickHeld = !!s.held;
    if (!poser && s.act === ACT.dive) {
      F.diveSide = (s.aux & 3) === 1 ? 1 : -1;
      F.dive = { go: ((s.aux >> 4) & 255) / 100, dur: 0.4, high: (s.aux & 4) !== 0, low: (s.aux & 8) !== 0 };
      // how long he flies: until he is back on the grass (the engine moves him); an estimate for the landing
      F.dive.dur = F.dive.high ? 0.62 : F.dive.low ? 0.28 : 0.4;
    }
    if (!poser && s.act === ACT.fall) F.fall = F.prevAct === ACT.slide ? 2 : 1;
    if (!poser && s.act === ACT.skill) { F.skillDur = ctx.skillDur || 0.55; F.skillSide = F.ballSide; }
  }
  F.prevAct = s.act || F.prevAct;
  if (!s.act) F.prevAct = 0;
  F.lastT = s.t;
  // off camera: keep the stride going and skip the bones (a full update now and then, so nobody appears in a stale pose)
  F.frameN = (F.frameN || 0) + 1;
  if (!F.visible && F.posed && (F.frameN + F.idx) % 8 !== 0) {
    F.walkPhase = (F.walkPhase + dt * Math.min(15, 6 + s.sp)) % (Math.PI * 2);
    h.rotation.y = s.f;
    return;
  }
  F.posed = true;
  const out = _out;
  for (const k in out) delete out[k];
  let busy = false;
  if (poser) busy = !!poser(F, s, ctx, out);
  else if (KICKS.has(s.act)) busy = kickPose(F, s, out);
  else if (s.act) { actionPose(F, s, ctx, out); busy = !!(out.aL || out.aR || out.lL || out.lR || out.lean || out.roll); }
  F.actNew = false;
  // standing poses with the ball in hand (a throw-in waiting to be taken, the keeper holding it)
  if (!poser && !s.act && s.held) {
    if (F.keeper) { out.aL = LG(1, [0.3, -0.55, 0.78], [-0.48, 0.22, 0.85]); out.aR = LG(-1, [0.3, -0.55, 0.78], [-0.48, 0.22, 0.85]); out.holdBall = true; }
    else { out.aL = LG(1, [0.25, 0.95, -0.15], [-0.32, 0.72, -0.6]); out.aR = LG(-1, [0.25, 0.95, -0.15], [-0.32, 0.72, -0.6]); out.holdBall = true; out.rateA = 14; }
  }
  // the view can pose him itself (the referee's signals and cards)
  if (ctx.pose) { Object.assign(out, ctx.pose); if (ctx.pose.busy) busy = true; }
  // a defender in front of a shooter in his own area hides his arms behind his back
  if (!s.act && ctx.armsBehind && !out.aL) { out.aL = ARMS_BEHIND(1); out.aR = ARMS_BEHIND(-1); out.rateA = 10; }
  // stride: walking and running
  const sp = s.sp;
  const moving = sp > 0.45;
  const jockey = !poser && (s.flags & 16) !== 0;
  if (moving || (out.lying || 0) < 0.1) {
    const rate = jockey ? 6 + sp * 1.6 : Math.min(15, 6 + sp * 1.0);
    if (moving) F.walkPhase = (F.walkPhase + dt * rate) % (Math.PI * 2);
  }
  // the captured run while running and not doing anything else with his body
  const runOn = sp > 2.3 && !busy && !jockey && !(s.y > 0.05) || (s.act === ACT.celebrate && sp > 2.3) || (busy && out.armsOver && sp > 2.3);
  // tiny steps or a walk: the procedural stride (the run capture fades in above a jog)
  const legsFree = !out.lL && !out.lR;
  if (legsFree && moving && !(s.y > 0.05)) {
    const st = {};
    strideLegs(F.walkPhase, jockey ? 0.28 : clamp(0.18 + sp * 0.07, 0.2, 0.5), st);
    const runW = p.ov && p.ov.run ? p.ov.run.w : 0;
    if (runW < 0.98) { out.lL = st.lL; out.lR = st.lR; out.walkLegs = 1 - runW; }
    if (!out.aL && !out.aR && runW < 0.98 && !jockey) { out.aL = st.aL; out.aR = st.aR; out.walkArms = true; }
  }
  if (jockey && !out.aL) { out.aL = LG(1, [0.42, -0.85, 0.3], [0.32, -0.45, 0.82]); out.aR = LG(-1, [0.42, -0.85, 0.3], [0.32, -0.45, 0.82]); }
  // ----- the whole body: facing, lean, roll -----
  const yaw = s.f + (out.yaw || 0);
  const sprintK = clamp((sp - 5) / 3.5, 0, 1);
  let lean = out.lean ?? 0;
  if (!busy || out.armsOver) lean += Math.min(0.12, sp * 0.018) + sprintK * 0.12 + (jockey ? 0.12 : 0);
  // weight: braking rocks him back, pushing off tips him forward
  const vf = sp;
  const aF = dt > 0 ? (vf - (F.prevSp ?? vf)) / dt : 0;
  F.prevSp = vf;
  F.accS = (F.accS || 0) + (aF - (F.accS || 0)) * Math.min(1, dt * 6);
  if (!busy) lean += clamp(F.accS * 0.006, -0.16, 0.08);
  const lr = out.rate ? Math.min(30, out.rate * 0.8) : 9;
  F.leanS += (lean - F.leanS) * Math.min(1, dt * lr);
  F.rollS += ((out.roll || 0) - F.rollS) * Math.min(1, dt * lr);
  // a shoulder sway on the stride
  const strideK = moving ? clamp((sp - 1.2) / 4.5, 0, 1) : 0;
  const sway = moving && !busy ? Math.sin(F.walkPhase) * (0.04 + 0.06 * strideK) : 0;
  h.rotation.set(F.leanS, yaw + sway, F.rollS);
  // turning about the hips for a dive (so his hands, not his feet, travel across the goal)
  const hipH = p.data.height * 0.53;
  const piv = out.pivot || 0;
  // a deep forward bend about the hips (a scrum, a ruck), and a shift along the facing (where a pose's body is not over its feet)
  const hpv = out.hipPivot ? 1 : 0, fwd = out.fwd || 0;
  F.hpvS = (F.hpvS || 0) + (hpv - (F.hpvS || 0)) * Math.min(1, dt * 10);
  F.fwdS = (F.fwdS || 0) + (fwd - (F.fwdS || 0)) * Math.min(1, dt * 8);
  if (piv > 0.01 || F.hpvS > 0.01 || Math.abs(F.fwdS) > 0.005 || F.posOff.lengthSq() > 1e-6) {
    const th = F.rollS * piv;
    // offset in his own space: x to his left, z forward
    const ox = Math.sin(th) * hipH, oy = (1 - Math.cos(th)) * hipH * piv + (1 - Math.cos(F.leanS)) * hipH * F.hpvS;
    const oz = F.fwdS - Math.sin(F.leanS) * hipH * F.hpvS;
    const c = Math.cos(yaw), sn = Math.sin(yaw);
    const wx = ox * c + oz * sn, wz = -ox * sn + oz * c;
    F.posOff.set(F.posOff.x + (wx - F.posOff.x) * Math.min(1, dt * 30), oy, F.posOff.z + (wz - F.posOff.z) * Math.min(1, dt * 30));
  }
  // a bounce on every stride
  const bob = moving && !busy ? Math.abs(Math.sin(F.walkPhase)) * (0.018 + 0.04 * strideK) - 0.012 * strideK : 0;
  F.bobS = (F.bobS || 0) + (bob + (out.hop || 0) - (F.bobS || 0)) * Math.min(1, dt * 18);
  // ----- bones -----
  resetBody(p);
  // the standing clip underneath everything (skipped while the run capture covers the whole body)
  if (p.mixer && !(p.ov && p.ov.run && p.ov.run.w > 0.99 && runOn)) {
    const act = p.clips && p.clips.idle;
    if (act && p.currentClip !== 'idle') { act.reset().setLoop(THREE.LoopRepeat, Infinity).play(); p.currentClip = 'idle'; }
    p.mixer.update(dt);
  }
  const runW = runOverlay(F, dt, sp, runOn);
  F.root.updateWorldMatrix(true, false);
  h.position.set(F.posOff.x, F.posOff.y + F.bobS - F.fixY, F.posOff.z);
  h.updateMatrix(); h.matrixWorld.multiplyMatrices(F.root.matrixWorld, h.matrix);
  // the back and the head
  let bend = out.bend ?? (busy ? 0 : jockey ? 0.32 : (s.flags & 1) && sp < 1.5 ? 0.18 : 0.04 + 0.08 * sprintK);
  const twist = moving && !busy ? -Math.sin(F.walkPhase) * (0.06 + 0.1 * strideK) * (1 - runW * 0.7) : 0;
  let look = null, lookW = 0.85;
  if (out.lookUp) { look = _v.set(s.x + Math.sin(yaw) * 3, 30, s.z + Math.cos(yaw) * 3); }
  else if (out.lookDown) { look = _v.set(s.x + Math.sin(yaw) * 2, 0, s.z + Math.cos(yaw) * 2); lookW = 0.6; }
  else if (ctx.look) look = _v.copy(ctx.look);
  else if ((s.flags & 1) && Math.sin(F.idx * 1.7 + (ctx.time || 0) * 1.3) < 0.55) look = _v.set(s.x + Math.sin(s.f) * 9, 1.3, s.z + Math.cos(s.f) * 9);   // head up, with a glance at the ball now and then
  else if (!(out.lying > 0.3)) look = _v.copy(ctx.ball);
  if (out.lying > 0.3) lookW = 0;
  bodyLayer(F, dt, yaw, bend, twist, look ? look.clone() : null, lookW);
  const b = p.bones;
  if (b && p.limb) {
    const top = h.children[0] || h;
    for (const bone of [b.uaL, b.uaR, b.ulL, b.ulR]) if (bone) refreshDown(top, bone);
    const realF = p.facing;
    p.facing = yaw;
    p.y = s.y;
    const lctx = { ballPos: ctx.ball };
    const rA = out.rateA || out.rate || 16, rL = out.rateL || out.rate || 22;
    // the run capture owns the arms and legs while it plays (unless an action poses them)
    const runOwns = runW > 0.5;
    const armL = out.aL && !(runOwns && out.walkArms) ? out.aL : runOwns ? null : out.aL || null;
    const armR = out.aR && !(runOwns && out.walkArms) ? out.aR : runOwns ? null : out.aR || null;
    const legL = out.lL && !(runOwns && out.walkLegs) ? out.lL : null;
    const legR = out.lR && !(runOwns && out.walkLegs) ? out.lR : null;
    applyLimb(p, 'aL', b.uaL, b.laL, armL, dt, lctx, rA);
    applyLimb(p, 'aR', b.uaR, b.laR, armR, dt, lctx, rA);
    applyLimb(p, 'lL', b.ulL, b.llL, legL, dt, lctx, rL);
    applyLimb(p, 'lR', b.ulR, b.llR, legR, dt, lctx, rL);
    p.facing = realF;
  }
  // ----- feet on the grass: lower the body until the lowest foot (or, lying down, the lowest part of him) touches it -----
  const lying = out.lying || 0;
  let fix;
  if (lying > 0.02 || F.lyingS > 0.02) {
    const lo = lowestPoint(F) + F.fixY;        // with no lowering at all
    const ground = Math.max(0, lo - 0.1);      // lying parts rest about 10 cm up (their centres)
    const stand = groundFix(p);
    fix = stand + (ground - stand) * Math.max(lying, 0) - (s.y > 0.02 ? 0 : 0);
    if (s.y > 0.05) fix = Math.min(fix, groundFix(p));
  } else if (F.hpvS > 0.05 && !(s.y > 0.05)) {
    // bent over about the hips: the feet go to the grass, lowering or raising the body as the legs need
    fix = footLow(F) + F.fixY - (p.ankleH || 0.08);
  } else fix = s.y > 0.05 ? 0 : groundFix(p);
  F.lyingS = lying;
  if (F.bulk && F.bulk !== 1) { const k = 1 + (F.bulk - 1) * (1 - clamp(lying, 0, 1)); F.root.scale.set(k, 1, k); }
  F.fixY += (fix - F.fixY) * Math.min(1, dt * (lying > 0.02 ? 22 : 16));
  h.position.y = F.posOff.y + F.bobS - F.fixY;
  if (p.shoes && p.shoes.length) orientShoes(p, true);
  // where his hands are (the ball goes there while he holds it)
  F.hasHands = false;
  if (out.holdBall && p.knuckles) {
    h.updateMatrix(); h.matrixWorld.multiplyMatrices(F.root.matrixWorld, h.matrix);
    const top = h.children[0] || h;
    const [kr, kl] = p.knuckles;
    refreshDown(top, kr); refreshDown(top, kl);
    _v.setFromMatrixPosition(kr.matrixWorld); _v2.setFromMatrixPosition(kl.matrixWorld);
    if (out.handR) F.handPos.copy(_v).addScaledVector(_v.clone().sub(_v2).normalize(), -0.06);
    else F.handPos.copy(_v).add(_v2).multiplyScalar(0.5);
    F.handPos.y += 0.03;
    F.hasHands = true;
  }
}

// Shadows on or off for one player (only the nearest players cast them on lower settings)
export function setShadow(F, on) { if (F.shadow !== on) { F.shadow = on; castShadows(F.p, on); } }
export const ready = () => !!custom.player;
