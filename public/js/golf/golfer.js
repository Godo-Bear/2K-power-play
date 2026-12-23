// Golfers in 3D: the shared character model in golf clothes, with a club. The swing is keyframed on the hands and the
// club (address, takeaway, halfway, the top, the lag coming down, impact, release, finish) with the hips and shoulders
// turning and the weight moving through; both arms reach the grip and both feet stay planted by two-bone IK, so the hands
// never leave the club and the feet never slide. Putting is a shoulder-rocked pendulum. Short swings stop part-way back.
import * as THREE from 'three';
import { custom, applyCustomPlayer, castShadows, rig } from '../assets.js';

const { refreshDown, rotateWorld, worldQ, applyLimb, orientShoes, resetBody } = rig;
const V = (x, y, z) => new THREE.Vector3(x, y, z);
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const sm = (u) => u * u * (3 - 2 * u);
const UP = V(0, 1, 0);

// ---------- Clubs ----------
const CLUB_LEN = { D: 1.15, '3W': 1.09, '5W': 1.06, '4H': 1.02, '5i': 0.97, '6i': 0.96, '7i': 0.94, '8i': 0.93, '9i': 0.91, PW: 0.9, GW: 0.9, SW: 0.89, LW: 0.89, P: 0.88 };
const clubGeo = new Map();
function clubMesh(id) {
  const kind = id === 'D' || id === '3W' || id === '5W' ? 'wood' : id === '4H' ? 'hybrid' : id === 'P' ? 'putter' : 'iron';
  const L = CLUB_LEN[id] || 0.94;
  const g = new THREE.Group();
  const steel = new THREE.MeshStandardMaterial({ color: 0xd9dde2, metalness: 0.95, roughness: 0.22 });
  const black = new THREE.MeshStandardMaterial({ color: 0x15161a, metalness: 0.1, roughness: 0.75 });
  const headMat = kind === 'wood' || kind === 'hybrid' ? new THREE.MeshStandardMaterial({ color: 0x1a1d24, metalness: 0.6, roughness: 0.3 }) : steel;
  const key = kind + L;
  if (!clubGeo.has(key)) {
    const shaft = new THREE.CylinderGeometry(0.0055, 0.0075, L - 0.06, 6, 1, true);
    shaft.translate(0, -(L - 0.06) / 2 - 0.03, 0);
    const grip = new THREE.CylinderGeometry(0.0115, 0.0095, 0.27, 8);
    grip.translate(0, -0.135, 0);
    let head;
    if (kind === 'wood') { head = new THREE.SphereGeometry(id === 'D' ? 0.058 : 0.045, 14, 10); head.scale(1.15, 0.55, 0.95); head.translate(0.045, -L, 0.0); }
    else if (kind === 'hybrid') { head = new THREE.SphereGeometry(0.04, 12, 8); head.scale(1.2, 0.6, 0.75); head.translate(0.04, -L, 0); }
    else if (kind === 'putter') { head = new THREE.BoxGeometry(0.11, 0.025, 0.035); head.translate(0.04, -L + 0.012, 0); }
    else { head = new THREE.BoxGeometry(0.078, 0.048, 0.016); head.translate(0.036, -L + 0.022, 0); }
    clubGeo.set(key, { shaft, grip, head });
  }
  const G = clubGeo.get(key);
  const s = new THREE.Mesh(G.shaft, steel), gr = new THREE.Mesh(G.grip, black), h = new THREE.Mesh(G.head, headMat);
  for (const m of [s, gr, h]) { m.castShadow = true; g.add(m); }
  g.userData = { id, L, kind };
  return g;
}

// ---------- Making a golfer ----------
// o: { rec: { first, last, skin, hair, hairStyle, beard, height }, outfit: { shirt, pants, trim, pattern, patternColor, shoe, sole, belt, sock }, idx }
export function makeGolfer(scene, o) {
  const root = new THREE.Group();
  root.name = 'golfer';
  const body = new THREE.Object3D();
  root.add(body);
  scene.add(root);
  const r = o.rec || {}, fit = o.outfit || {};
  const team = {
    jerseyColor: fit.shirt || '#f2f2f2', shortsColor: fit.pants || '#2b2f38', trimColor: fit.trim || '#1b1c20', pattern: fit.pattern || 0,
    patternColor: fit.patternColor || fit.trim || '#1b1c20', beltColor: fit.belt || '#17171a', sockColor: fit.sock || '#f0f0f0',
    isUser: !!o.user, data: { id: 'GOLF', noDecals: true },
  };
  const p = {
    data: { first: r.first || '', last: r.last || '', number: 0, height: r.height || 1.82, skin: r.skin || '#c68642', hair: r.hair || '#2a1a0e', hairStyle: r.hairStyle ?? 2, beard: r.beard ?? 0, shoeUpper: fit.shoe || '#f4f4f4', shoeSole: fit.sole || '#e8e8e8' },
    team, root, body, index: o.idx || 0, sport: 'golf', facing: 0, pos: root.position, y: 0, vel: { x: 0, z: 0 },
  };
  applyCustomPlayer(p);
  castShadows(p, true);
  const G = {
    p, root, idx: o.idx || 0, club: null, clubId: null, lens: null,
    state: 'idle', t: 0, swing: null, look: new THREE.Vector3(), lookS: null, yawS: 0, posS: new THREE.Vector3(),
    facing: 0, ball: new THREE.Vector3(), target: new THREE.Vector3(), visible: true,
  };
  setClub(G, '7i');
  return G;
}
export function disposeGolfer(scene, G) {
  scene.remove(G.root);
  G.root.traverse((o) => { if (o.geometry && o.isSkinnedMesh) o.geometry.dispose(); });
}
export function setClub(G, id) {
  if (G.clubId === id) return;
  if (G.club) G.root.parent && G.root.parent.remove(G.club);
  G.club = clubMesh(id);
  G.clubId = id;
  if (G.root.parent) G.root.parent.add(G.club);
}
export const golferReady = () => !!custom.player;
// show or hide a golfer (and their club) straight away, not at the next animation frame
export function showGolfer(G, on) {
  G.visible = on;
  G.root.visible = on;
  if (G.club) G.club.visible = on && G.state !== 'walk';
}

// ---------- The swing: hands and club keyframes in the golfer's own space ----------
// +x toward the target (a right-hander's left), +y up, +z toward the ball. Scaled by the golfer's height (made on 1.82 m).
const K = (hx, hy, hz, cx, cy, cz, hip, sh, bend, tilt = 0) => ({ h: V(hx, hy, hz), c: V(cx, cy, cz).normalize(), hip, sh, bend, tilt });
// the backswing, from address (index 0) to the top (index 3)
const BACK = [
  null,                                                                  // address: filled in for the club and the ball
  K(-0.27, 0.86, 0.3, -0.96, -0.12, 0.25, -0.12, -0.28, 0.54, 0.03),      // takeaway: shaft parallel to the ground, toe up
  K(-0.47, 1.1, 0.16, -0.18, 0.96, 0.2, -0.42, -0.62, 0.52, 0.08),        // lead arm parallel: wrists hinged
  K(-0.33, 1.47, -0.04, 0.88, -0.12, -0.46, -0.74, -0.86, 0.5, 0.12),     // the top: shaft parallel, pointing at the target
];
const DOWN = [
  K(-0.44, 1.02, 0.19, -0.32, 0.92, 0.22, -0.32, -0.62, 0.52, 0.14),     // lead arm parallel coming down: the lag held
  K(-0.13, 0.82, 0.3, -0.95, -0.2, 0.24, 0.12, -0.42, 0.53, 0.2),        // delivery: shaft parallel, still behind the hands
];
const THROUGH = [
  K(0.4, 0.9, 0.28, 0.96, -0.08, 0.26, 0.85, 0.04, 0.48, 0.16),          // release: shaft parallel past the ball
  K(0.48, 1.18, 0.1, 0.22, 0.93, -0.22, 1.15, 0.16, 0.36, 0.08),         // lead arm folds, club up
  K(0.18, 1.52, -0.16, -0.84, -0.36, -0.38, 1.5, 0.32, 0.12, -0.04),     // the finish: club over the back, chest to the target
];

// smooth interpolation of a keyframe list at u in [0, n-1]
function sampleKeys(keys, u, out) {
  const n = keys.length;
  const i = clamp(Math.floor(u), 0, n - 2), f = sm(clamp(u - i, 0, 1));
  const a = keys[i], b = keys[i + 1];
  out.h.lerpVectors(a.h, b.h, f);
  out.c.copy(a.c).lerp(b.c, f).normalize();
  // keep the shaft swinging round (not through) when two directions are far apart
  if (a.c.dot(b.c) < -0.2) { const m = V(0, 0, 0).addVectors(a.c, b.c); if (m.lengthSq() < 0.04) m.set(0, 0.3, 0.8); out.c.copy(a.c).lerp(m.normalize(), Math.min(1, f * 2)).lerp(b.c, Math.max(0, f * 2 - 1)).normalize(); }
  out.hip = a.hip + (b.hip - a.hip) * f;
  out.sh = a.sh + (b.sh - a.sh) * f;
  out.bend = a.bend + (b.bend - a.bend) * f;
  out.tilt = a.tilt + (b.tilt - a.tilt) * f;
  return out;
}

// address for a club: where the hands are, where the ball sits, how wide the stance is
function addressFor(id, height) {
  const k = height / 1.82;
  const L = CLUB_LEN[id] || 0.94;
  const putter = id === 'P', wood = id === 'D' || id === '3W' || id === '5W';
  const hands = putter ? V(0.03, 0.8 * k, 0.29 * k) : V(0.07, 0.79 * k, 0.33 * k);
  const bx = id === 'D' ? 0.13 : wood ? 0.08 : id === '4H' || id === '5i' ? 0.05 : putter ? 0.04 : 0.01;
  const by = 0.022;
  // the ball where the clubhead reaches (along the ground in front)
  const dy = hands.y - by, dx = bx - hands.x;
  const dz = Math.sqrt(Math.max(0.01, L * L - dy * dy - dx * dx));
  const ball = V(bx, by, hands.z + dz);
  const c = V(0, 0, 0).subVectors(ball, hands).normalize();
  const stance = putter ? 0.13 : id === 'D' ? 0.24 : wood ? 0.22 : id === 'SW' || id === 'LW' || id === 'GW' ? 0.16 : 0.19;
  // how far they bend over the ball (hips hinged back plus the upper back): more with the shorter clubs, most with the putter
  const bend = putter ? 0.8 : id === 'D' ? 0.62 : wood ? 0.66 : id === 'SW' || id === 'LW' || id === 'GW' ? 0.76 : 0.71;
  return { hands, ball, c, stance: stance * k, L, putter, bend };
}

// Start a swing: kind 'full' (power 0..1 sets how far back it goes) or 'putt' (strength 0..1)
export function startSwing(G, kind, power = 1) {
  const L = clamp(power, 0.12, 1.08);
  if (kind === 'putt') {
    const k = clamp(power, 0.05, 1);
    G.swing = { kind, L: k, back: 0.42 + 0.35 * k, fwd: 0.32 + 0.16 * k, hold: 1.4, t: 0, impactAt: 0.42 + 0.35 * k + 0.32 + 0.16 * k };
  } else {
    const back = 0.38 + 0.55 * Math.min(1, L), pause = 0.06, down = 0.14 + 0.15 * Math.min(1, L), thru = 0.4 + 0.3 * Math.min(1, L);
    G.swing = { kind, L, back, pause, down, thru, t: 0, impactAt: back + pause + down };
  }
  G.state = 'swing';
  return G.swing.impactAt;           // seconds until the club meets the ball
}
export function swingDone(G) { return !G.swing || G.swing.t > G.swing.impactAt + (G.swing.thru || G.swing.fwd || 0.5) + 0.2; }

// where the hands and club are now, and how the body is turned
const _key = { h: V(0, 0, 0), c: V(0, 0, 0), hip: 0, sh: 0, bend: 0, tilt: 0 };
function swingPose(G, A, out) {
  const s = G.swing;
  const addr = K(A.hands.x, A.hands.y, A.hands.z, A.c.x, A.c.y, A.c.z, 0, 0, 0.54, 0);
  const k = (G.p.data.height || 1.82) / 1.82;
  const scaleKey = (q) => K(q.h.x, q.h.y * k, q.h.z * k, q.c.x, q.c.y, q.c.z, q.hip, q.sh, q.bend, q.tilt);
  const back = [addr, ...BACK.slice(1).map(scaleKey)];
  if (!s) { out.h.copy(addr.h); out.c.copy(addr.c); out.hip = 0; out.sh = 0; out.bend = 0.54; out.tilt = 0; return 0; }
  if (s.kind === 'putt') {
    // the pendulum: the hands and putter head go back and through together, the shoulders rocking
    const t = s.t, len = 0.1 + 0.32 * s.L;
    let x;
    if (t < s.back) x = -len * sm(t / s.back);
    else if (t < s.back + s.fwd) x = -len + len * 2.25 * sm((t - s.back) / s.fwd);
    else x = len * 1.25;
    out.h.copy(addr.h); out.h.x += x * 0.55;
    out.c.copy(addr.c); out.c.x += x * 0.9; out.c.normalize();
    out.hip = 0; out.sh = -x * 0.35; out.bend = 0.54; out.tilt = 0;
    return x;
  }
  const t = s.t, L = s.L;
  if (t < s.back) {
    // back to a fraction of the full turn
    sampleKeys(back, sm(t / s.back) * 3 * Math.min(1, L), out);
  } else if (t < s.back + s.pause) {
    sampleKeys(back, 3 * Math.min(1, L), out);
  } else if (t < s.impactAt) {
    const u = (t - s.back - s.pause) / s.down;          // 0 at the top, 1 at impact
    const topU = 3 * Math.min(1, L);
    if (L > 0.62) {
      // a full swing comes down on its own path: the lag held, the hips leading
      const top = sampleKeys(back, topU, { h: V(0, 0, 0), c: V(0, 0, 0) });
      const imp = impactKey(A, k);
      const keys = [K(top.h.x, top.h.y, top.h.z, top.c.x, top.c.y, top.c.z, top.hip, top.sh, top.bend, top.tilt), ...DOWN.map(scaleKey), imp];
      sampleKeys(keys, Math.pow(u, 1.35) * 3, out);
    } else {
      // a short swing retraces its way back down
      sampleKeys(back, topU * (1 - sm(u)), out);
      const imp = impactKey(A, k);
      const f = sm(clamp((u - 0.6) / 0.4, 0, 1));
      out.h.lerp(imp.h, f); out.c.lerp(imp.c, f).normalize(); out.hip += (imp.hip * L - out.hip) * f;
    }
  } else {
    const u = (t - s.impactAt) / s.thru;
    const imp = impactKey(A, k);
    const keys = [imp, ...THROUGH.map(scaleKey)];
    const reach = 3 * clamp(L * 1.15, 0.25, 1);
    sampleKeys(keys, sm(clamp(u, 0, 1)) * reach, out);
  }
  return 0;
}
function impactKey(A, k) {
  const h = V(A.hands.x + 0.07, A.hands.y + 0.02 * k, A.hands.z + 0.01);
  const c = V(0, 0, 0).subVectors(A.ball, h).normalize();
  return K(h.x, h.y, h.z, c.x, c.y, c.z, 0.5, -0.18, 0.52, 0.22);
}

// ---------- IK ----------
const _ia = V(0, 0, 0), _ib = V(0, 0, 0), _ic = V(0, 0, 0), _id = V(0, 0, 0);
function ik2(s, t, l1, l2, pole, u, l) {
  const d = _ia.subVectors(t, s);
  let dist = d.length();
  dist = clamp(dist, Math.abs(l1 - l2) + 1e-3, (l1 + l2) * 0.9995);
  d.normalize();
  const cosA = (l1 * l1 + dist * dist - l2 * l2) / (2 * l1 * dist);
  const a = Math.acos(clamp(cosA, -1, 1));
  const pp = _ib.copy(pole).addScaledVector(d, -pole.dot(d));
  if (pp.lengthSq() < 1e-8) pp.set(0, -1, 0);
  pp.normalize();
  u.copy(d).multiplyScalar(Math.cos(a)).addScaledVector(pp, Math.sin(a)).normalize();
  const mid = _ic.copy(s).addScaledVector(u, l1);
  l.copy(_id.copy(s).addScaledVector(d, dist)).sub(mid).normalize();
}
const toPlayer = (v, f) => { const c = Math.cos(f), s = Math.sin(f); return [v.x * c - v.z * s, v.y, v.x * s + v.z * c]; };
// a point in the golfer's own space (x toward the target) to the world
function local(G, x, y, z, out) {
  const f = G.facing, c = Math.cos(f), s = Math.sin(f);
  // the golfer faces +z (their forward); their +x (left) is the target side
  return out.set(G.root.position.x + x * c + z * s, G.root.position.y + y, G.root.position.z - x * s + z * c);
}
function localDir(G, v, out) {
  const f = G.facing, c = Math.cos(f), s = Math.sin(f);
  return out.set(v.x * c + v.z * s, v.y, -v.x * s + v.z * c);
}

function measure(G) {
  const p = G.p, b = p.bones, h = p.customModel;
  if (!b || !h) return null;
  h.rotation.set(0, 0, 0); h.position.set(0, 0, 0);
  resetBody(p);
  G.root.updateMatrixWorld(true);
  const wp = (o) => V(0, 0, 0).setFromMatrixPosition(o.matrixWorld);
  const len = (bone) => { const c = bone.userData.child; return c ? wp(bone).distanceTo(wp(c)) : 0.3; };
  const hip = (wp(b.ulL).y + wp(b.ulR).y) / 2 - G.root.position.y;
  return { ua: len(b.uaL), la: len(b.laL), ul: len(b.ulL), ll: len(b.llL), hip: hip > 0.5 && hip < 1.3 ? hip : 0.94 * (p.data.height || 1.82) / 1.82 };
}

// ---------- One frame ----------
// G.root.position: where the golfer stands (feet centre); G.facing: the way they face (the ball is in front, the target to
// their left). ctx: { dt, ball (world, the ball's live position, for the eyes), lookAt (where to look when idle) }
const _w = { a: V(0, 0, 0), b: V(0, 0, 0), c: V(0, 0, 0), d: V(0, 0, 0), e: V(0, 0, 0), f: V(0, 0, 0), g: V(0, 0, 0), u: V(0, 0, 0), l: V(0, 0, 0) };
const _q = new THREE.Quaternion(), _q2 = new THREE.Quaternion(), _q3 = new THREE.Quaternion();
export function animateGolfer(G, dt, ctx = {}) {
  const p = G.p, h = p.customModel;
  if (!h) return;
  G.root.visible = G.visible;
  if (G.club) G.club.visible = G.visible && G.state !== 'walk';
  if (!G.visible) return;
  if (!G.lens) G.lens = measure(G);
  const A = addressFor(G.clubId || '7i', p.data.height || 1.82);
  if (G.swing) G.swing.t += dt;
  const pose = _key;
  if (G.state === 'idle' || G.state === 'cheer' || G.state === 'sad') {
    // standing beside their ball: the club held by their side
    idlePose(G, dt, ctx);
    return;
  }
  swingPose(G, A, pose);
  // a waggle while settling over the ball
  if (G.state === 'address') {
    G.t += dt;
    const w = Math.sin(G.t * 3.1) * 0.025 * (A.putter ? 0.3 : 1) * (Math.sin(G.t * 0.7) > 0.2 ? 1 : 0.2);
    pose.c.x += w * 2; pose.c.normalize(); pose.h.x += w * 0.6;
  }
  // ----- the body -----
  const yaw = G.facing + pose.hip * 0.85;                         // the hips turn back, then lead the way through
  const shift = pose.hip > 0 ? Math.min(0.1, pose.hip * 0.07) : Math.max(-0.035, pose.hip * 0.05);   // weight moves through the ball
  const bendAll = A.bend * pose.bend / 0.54;
  const hinge = bendAll * 0.6, spineBend = bendAll * 0.4;          // most of the bend from the hips, the rest in the back
  const drop = (A.putter ? 0.03 : 0.05) * Math.min(1, pose.bend / 0.4);
  const back = 0.25 * Math.sin(hinge);                             // the seat goes back as they hinge forward
  const L0 = G.lens;
  const hipH = L0 ? L0.hip : 0.94;
  const c = Math.cos(G.facing), s = Math.sin(G.facing);
  const fx = Math.sin(yaw), fz = Math.cos(yaw);
  // the model turns at its feet, so place it to keep the hip joint where it belongs
  const wx = shift * c - back * s, wz = -shift * s - back * c;
  h.rotation.set(hinge, yaw, 0, 'YXZ');
  h.position.set(wx - hipH * Math.sin(hinge) * fx, hipH - drop - hipH * Math.cos(hinge), wz - hipH * Math.sin(hinge) * fz);
  resetBody(p);
  G.root.updateWorldMatrix(true, false);
  h.updateMatrix(); h.matrixWorld.multiplyMatrices(G.root.matrixWorld, h.matrix);
  const top = h.children[0] || h;
  const r = p.bodyRig;
  if (r) {
    // the shoulders turn round the (hinged) spine, then the upper back rounds over the ball, then the tilt away at impact.
    // One rotation, shared down the spine so the chest ends up exactly there
    const fw = _w.a.set(fx, 0, fz);
    const side = _w.b.crossVectors(UP, fw).normalize();
    const spineAx = _w.c.set(fx * Math.sin(hinge), Math.cos(hinge), fz * Math.sin(hinge));
    _q2.setFromAxisAngle(spineAx, pose.sh * 1.15);
    _q.setFromAxisAngle(side, spineBend);
    _q3.setFromAxisAngle(fw, pose.tilt);
    _q3.multiply(_q).multiply(_q2);
    // turns about one axis add up down the chain, so each bone takes its share of the whole
    const parts = [0.4, 0.33, 0.27];
    r.spine.forEach((bone, i) => {
      refreshDown(top, bone);
      rotateWorld(bone, _q.identity().slerp(_q3, parts[i] ?? 0.3));
    });
  }
  // ----- the club, in the world -----
  const butt = local(G, pose.h.x, pose.h.y - 0.0, pose.h.z, _w.c);
  const dir = localDir(G, pose.c, _w.d).normalize();
  // the butt end sits a little above the hands
  butt.addScaledVector(dir, -0.04);
  if (G.club) {
    // face square to the target line: the club's +z faces the target, its -y runs down the shaft
    const tgt = localDir(G, _w.e.set(1, 0, 0), _w.e);
    const yv = _w.f.copy(dir).negate();
    const zv = _w.g.copy(tgt).addScaledVector(yv, -tgt.dot(yv));
    if (zv.lengthSq() < 1e-6) zv.set(0, 0, 1);
    zv.normalize();
    const xv = _w.u.crossVectors(yv, zv).normalize();
    zv.crossVectors(xv, yv);
    const m = new THREE.Matrix4().makeBasis(xv, yv, zv);
    G.club.quaternion.setFromRotationMatrix(m);
    G.club.position.copy(butt);
  }
  // ----- the arms reach the grip -----
  const b = p.bones;
  if (b && p.limb && G.lens) {
    const realF = p.facing;
    p.facing = yaw;
    p.y = 0;
    const L = G.lens;
    const gripL = _w.e.copy(butt).addScaledVector(dir, 0.07);
    const gripR = _w.f.copy(butt).addScaledVector(dir, 0.165);
    for (const bone of [b.uaL, b.uaR, b.ulL, b.ulR]) if (bone) refreshDown(top, bone);
    const shL = V(0, 0, 0).setFromMatrixPosition(b.uaL.matrixWorld), shR = V(0, 0, 0).setFromMatrixPosition(b.uaR.matrixWorld);
    // the wrists sit a hand's width up the forearm from the grip
    const wristOf = (grip, sh) => grip.clone().addScaledVector(_w.g.subVectors(sh, grip).normalize(), 0.075);
    const poleL = localDir(G, V(0.15, -0.9, -0.25), V(0, 0, 0)), poleR = localDir(G, V(-0.35, -0.9, -0.1), V(0, 0, 0));
    ik2(shL, wristOf(gripL, shL), L.ua, L.la, poleL, _w.u, _w.l);
    applyLimb(p, 'aL', b.uaL, b.laL, [toPlayer(_w.u, yaw), toPlayer(_w.l, yaw)], dt, {}, 400);
    ik2(shR, wristOf(gripR, shR), L.ua, L.la, poleR, _w.u, _w.l);
    applyLimb(p, 'aR', b.uaR, b.laR, [toPlayer(_w.u, yaw), toPlayer(_w.l, yaw)], dt, {}, 400);
    // ----- the feet stay where they were planted -----
    const st = A.stance;
    const fin = clamp((pose.hip - 0.9) / 0.5, 0, 1);              // up on the right toe at the finish
    const footL = local(G, st, 0.08, 0.02, V(0, 0, 0)), footR = local(G, -st + fin * 0.12, 0.08 + fin * 0.07, 0.02 + fin * 0.05, V(0, 0, 0));
    // on a slope each foot stands on its own bit of ground
    if (ctx.ground) {
      footL.y = ctx.ground(footL.x, footL.z) + 0.08;
      footR.y = ctx.ground(footR.x, footR.z) + 0.08 + fin * 0.07;
    }
    const hipL = V(0, 0, 0).setFromMatrixPosition(b.ulL.matrixWorld), hipR = V(0, 0, 0).setFromMatrixPosition(b.ulR.matrixWorld);
    const knee = localDir(G, V(0.12, 0.1, 1), V(0, 0, 0)), kneeR = localDir(G, V(0.5 * fin - 0.1, 0.1, 1), V(0, 0, 0));
    ik2(hipL, footL, L.ul, L.ll, knee, _w.u, _w.l);
    applyLimb(p, 'lL', b.ulL, b.llL, [toPlayer(_w.u, yaw), toPlayer(_w.l, yaw)], dt, {}, 400);
    ik2(hipR, footR, L.ul, L.ll, kneeR, _w.u, _w.l);
    applyLimb(p, 'lR', b.ulR, b.llR, [toPlayer(_w.u, yaw), toPlayer(_w.l, yaw)], dt, {}, 400);
    p.facing = realF;
  }
  if (p.shoes && p.shoes.length) orientShoes(p, true);
  // ----- eyes on the ball until it's gone, then after it -----
  headLook(G, dt, ctx, yaw);
}

// standing by: the club in the right hand, toe on the ground; cheering a holed putt; head down after a bad one
function idlePose(G, dt, ctx) {
  const p = G.p, h = p.customModel;
  h.rotation.set(0, G.facing, 0);
  h.position.set(0, 0, 0);
  resetBody(p);
  if (p.mixer) {
    const act = p.clips && p.clips.idle;
    if (act && p.currentClip !== 'idle') { act.reset().setLoop(THREE.LoopRepeat, Infinity).play(); p.currentClip = 'idle'; }
    p.mixer.update(dt);
  }
  G.root.updateWorldMatrix(true, false);
  h.updateMatrix(); h.matrixWorld.multiplyMatrices(G.root.matrixWorld, h.matrix);
  const b = p.bones, top = h.children[0] || h;
  const realF = p.facing;
  p.facing = G.facing;
  G.t += dt;
  if (b && p.limb) {
    for (const bone of [b.uaL, b.uaR, b.ulL, b.ulR]) if (bone) refreshDown(top, bone);
    const N = (x, y, z) => { const l = Math.hypot(x, y, z); return [x / l, y / l, z / l]; };
    if (G.state === 'cheer') {
      const u = Math.min(1, G.t / 0.35);
      applyLimb(p, 'aR', b.uaR, b.laR, [N(-0.35, 0.3 + 0.6 * u, 0.3), N(-0.1, 0.98, 0.1)], dt, {}, 18);
      applyLimb(p, 'aL', b.uaL, b.laL, [N(0.3, -0.85, 0.2), N(0.1, -0.9, 0.35)], dt, {}, 14);
    } else if (G.state === 'sad') {
      applyLimb(p, 'aR', b.uaR, b.laR, [N(-0.2, -0.9, 0.3), N(0.25, -0.7, 0.55)], dt, {}, 10);
      applyLimb(p, 'aL', b.uaL, b.laL, [N(0.6, -0.75, -0.2), N(-0.4, -0.5, 0.4)], dt, {}, 10);
    } else {
      applyLimb(p, 'aR', b.uaR, b.laR, [N(-0.2, -0.96, 0.12), N(-0.08, -0.85, 0.45)], dt, {}, 10);
      applyLimb(p, 'aL', b.uaL, b.laL, null, dt, {}, 10);
    }
    applyLimb(p, 'lL', b.ulL, b.llL, null, dt, {}, 10);
    applyLimb(p, 'lR', b.ulR, b.llR, null, dt, {}, 10);
  }
  p.facing = realF;
  if (p.shoes && p.shoes.length) orientShoes(p, true);
  // the club hangs from the right hand, head on the grass beside the right foot
  if (G.club && p.knuckles) {
    const kr = p.knuckles[0];
    refreshDown(top, kr);
    const hand = V(0, 0, 0).setFromMatrixPosition(kr.matrixWorld);
    const L = CLUB_LEN[G.clubId] || 0.94;
    const c = Math.cos(G.facing), s = Math.sin(G.facing);
    let dir;
    if (G.state === 'cheer') dir = V(-0.4 * c + 0.3 * s, 0.85, 0.4 * s + 0.3 * c).normalize().negate();
    else {
      const head = V(G.root.position.x - 0.3 * c + 0.35 * s, G.root.position.y + 0.02, G.root.position.z + 0.3 * s + 0.35 * c);
      dir = head.sub(hand).normalize();
      if (dir.y > -0.2) dir.y = -0.2;
      dir.normalize();
    }
    const yv = dir.clone().negate();
    const zv = V(s, 0, c).addScaledVector(yv, -V(s, 0, c).dot(yv)).normalize();
    const xv = V(0, 0, 0).crossVectors(yv, zv).normalize();
    zv.crossVectors(xv, yv);
    G.club.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(xv, yv, zv));
    G.club.position.copy(hand).addScaledVector(dir, -0.05);
    void L;
  }
  headLook(G, dt, ctx, G.facing);
}

const _hv = V(0, 0, 0), _hv2 = V(0, 0, 0);
function headLook(G, dt, ctx, yaw) {
  const p = G.p, r = p.bodyRig;
  if (!r || !r.head) return;
  const h = p.customModel, top = h.children[0] || h;
  let look = null;
  const s = G.swing;
  if (G.state === 'swing' && s && s.t < s.impactAt + (s.kind === 'putt' ? 0.35 : 0.12)) look = ctx.ballStart || ctx.ball;
  else if (G.state === 'swing' || G.state === 'watch') look = ctx.ball;
  else if (G.state === 'address') look = (Math.sin(G.t * 0.9) > 0.75 && ctx.target) ? ctx.target : ctx.ballStart || ctx.ball;
  else if (ctx.lookAt) look = ctx.lookAt;
  if (!look) return;
  refreshDown(top, r.head);
  const hp = _hv2.setFromMatrixPosition(r.head.matrixWorld);
  const want = _hv.copy(look).sub(hp).normalize();
  if (!G.lookS) G.lookS = want.clone();
  G.lookS.lerp(want, Math.min(1, dt * 9)).normalize();
  const turn = (bone, share) => {
    refreshDown(top, r.head);
    const face = V(0, 0, 0).copy(r.faceLocal).applyQuaternion(worldQ(r.head, _q3));
    _q.setFromUnitVectors(face, G.lookS);
    _q.slerp(_q2.identity(), 1 - share);
    rotateWorld(bone, _q);
  };
  if (r.neck) turn(r.neck, 0.45);
  turn(r.head, 0.9);
  void yaw;
}

// where the clubhead is (world), for the strike's dust and divot
export function clubHead(G, out = V(0, 0, 0)) {
  if (!G.club) return out.copy(G.root.position);
  const L = CLUB_LEN[G.clubId] || 0.94;
  return out.set(0, -L, 0).applyQuaternion(G.club.quaternion).add(G.club.position);
}
// where the ball sits for the golfer standing at their address (world), and where they must stand for a ball
export function addressSpot(G, ballX, ballZ, ground, heading) {
  // heading: the line to the target. He faces 90 degrees right of it (a right-hander)
  const A = addressFor(G.clubId || '7i', G.p.data.height || 1.82);
  const facing = Math.PI / 2 - heading;                     // faces the ball, the target on their left
  G.facing = Math.atan2(Math.sin(facing), Math.cos(facing));
  const c = Math.cos(G.facing), s = Math.sin(G.facing);
  // the ball is at local (A.ball.x, A.ball.z): stand so that lands on the real ball
  const x = ballX - (A.ball.x * c + A.ball.z * s), z = ballZ - (-A.ball.x * s + A.ball.z * c);
  G.root.position.set(x, ground, z);
  return { x, z };
}
