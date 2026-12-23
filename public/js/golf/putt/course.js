// Putt Park: the holes. Each is built from pieces (carpet lanes, round greens, ramps, walls, bumpers, a windmill,
// sliding blocks, a turnstile, a loop, glowing tubes, boost pads, a river to jump) into the plain data that the physics
// rolls the ball over and the view draws. Three themed gardens of three holes: the Garden, the Canyon and Neon Nights.
import { R, WT, inPoly } from './physics.js';

export const WALL_H = 0.085;
const sm = (u) => u * u * (3 - 2 * u);
const dsm = (u) => 6 * u - 6 * u * u;
const cl = (v, a, b) => (v < a ? a : v > b ? b : v);

function bounds(poly) {
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const [x, z] of poly) { minX = Math.min(minX, x); maxX = Math.max(maxX, x); minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z); }
  return { minX, maxX, minZ, maxZ };
}
// a flat or tilted piece of carpet: h = c + bx x + bz z
function planePad(poly, c, bx, bz, mat) {
  return { kind: 'poly', poly, mat, c, bx, bz, ...bounds(poly), contains: (x, z) => inPoly(poly, x, z), height: (x, z) => c + bx * x + bz * z, grad: (x, z, o) => { o.x = bx; o.z = bz; return o; } };
}
// a round green: flat, a volcano with the cup on top, or a funnel with the cup at the bottom
function circlePad(o) {
  const { x: cx, z: cz, r, h = 0 } = o, prof = o.prof || 'flat';
  const f = (d) => {
    if (prof === 'volcano') { const u = cl((o.rv - d) / (o.rv - o.rt), 0, 1), c = o.crater ? o.crater * sm(cl((o.rc - d) / o.rc, 0, 1)) : 0; return o.H * sm(u) - c; }
    if (prof === 'bowl') { const u = cl((o.rb - d) / o.rb, 0, 1); return -o.D * sm(u); }
    return 0;
  };
  const df = (d) => {
    if (prof === 'volcano') {
      const u = (o.rv - d) / (o.rv - o.rt), w = o.crater ? (o.rc - d) / o.rc : 0;
      return (u <= 0 || u >= 1 ? 0 : (-o.H * dsm(u)) / (o.rv - o.rt)) + (w <= 0 || w >= 1 ? 0 : (o.crater * dsm(w)) / o.rc);
    }
    if (prof === 'bowl') { const u = (o.rb - d) / o.rb; return u <= 0 || u >= 1 ? 0 : (o.D * dsm(u)) / o.rb; }
    return 0;
  };
  return {
    kind: 'circle', cx, cz, r, h, prof, o, mat: o.mat || 'felt', minX: cx - r, maxX: cx + r, minZ: cz - r, maxZ: cz + r,
    contains: (x, z) => (x - cx) ** 2 + (z - cz) ** 2 <= r * r,
    height: (x, z) => h + f(Math.hypot(x - cx, z - cz)),
    grad: (x, z, out) => { const dx = x - cx, dz = z - cz, d = Math.hypot(dx, dz); if (d < 1e-6) { out.x = 0; out.z = 0; return out; } const k = df(d) / d; out.x = dx * k; out.z = dz * k; return out; },
    prof_f: f,
  };
}

// where a lane of width w heading into a round green of radius r meets it (on the line from the green's centre to a point)
export function edgeOf(cx, cz, r, tx, tz, w) {
  const dx = tx - cx, dz = tz - cz, l = Math.hypot(dx, dz), k = Math.sqrt(r * r - (w / 2) ** 2);
  return [cx + (dx / l) * k, cz + (dz / l) * k];
}

class Builder {
  constructor() {
    this.W = { pads: [], walls: [], bumpers: [], movers: [], rails: [], boosts: [], pits: [], blockers: [], lanes: [], rounds: [], deco: [] };
    // the ground round the course: landing on it (or rolling onto it) is out of bounds
    const W = this.W;
    W.pads.push({ kind: 'ground', mat: 'oob', minX: -1e9, maxX: 1e9, minZ: -1e9, maxZ: 1e9, contains: (x, z) => !W.pits.some((p) => inPoly(p, x, z)), height: () => 0, grad: (x, z, o) => { o.x = 0; o.z = 0; return o; } });
  }
  wall(ax, az, bx, bz, o = {}) {
    this.W.walls.push({ ax, az, bx, bz, ya: o.ya ?? 0, yb: o.yb ?? o.ya ?? 0, ht: o.ht ?? WALL_H, e: o.e ?? 0.72, vis: o.vis !== false, kind: o.kind || 'rail' });
  }
  // A carpet lane along points [x, z, height, width]: one piece of carpet per stretch (tilted where the height changes),
  // walls down both sides and across the ends. o: { w, h, openStart, openEnd, openA: [stretch], openB: [stretch], mat }
  lane(pts, o = {}) {
    const P = pts.map((p) => ({ x: p[0], z: p[1], h: p[2] ?? o.h ?? 0, w: p[3] ?? o.w ?? 0.9 }));
    const n = P.length, D = [];
    for (let i = 0; i < n - 1; i++) { const dx = P[i + 1].x - P[i].x, dz = P[i + 1].z - P[i].z, l = Math.hypot(dx, dz); D.push([dx / l, dz / l, l]); }
    const A = [], B = [];
    for (let i = 0; i < n; i++) {
      let nx, nz, m = P[i].w / 2;
      if (i === 0 || i === n - 1) { const d = D[i === 0 ? 0 : n - 2]; nx = -d[1]; nz = d[0]; }
      else {
        const a0 = [-D[i - 1][1], D[i - 1][0]], a1 = [-D[i][1], D[i][0]];
        nx = a0[0] + a1[0]; nz = a0[1] + a1[1];
        const l = Math.hypot(nx, nz); nx /= l; nz /= l;
        m /= nx * a0[0] + nz * a0[1];
      }
      A.push([P[i].x + nx * m, P[i].z + nz * m]); B.push([P[i].x - nx * m, P[i].z - nz * m]);
    }
    const pads = [];
    for (let i = 0; i < n - 1; i++) {
      const a = P[i], b = P[i + 1], dx = b.x - a.x, dz = b.z - a.z, L2 = dx * dx + dz * dz, dh = b.h - a.h;
      const bx = (dh * dx) / L2, bz = (dh * dz) / L2, c = a.h - bx * a.x - bz * a.z;
      const pad = planePad([A[i], A[i + 1], B[i + 1], B[i]], c, bx, bz, o.mat || 'felt');
      this.W.pads.push(pad); pads.push(pad);
      const H = (p) => c + bx * p[0] + bz * p[1];
      if (!(o.openA || []).includes(i)) this.wall(A[i][0], A[i][1], A[i + 1][0], A[i + 1][1], { ya: H(A[i]), yb: H(A[i + 1]), ht: o.ht });
      if (!(o.openB || []).includes(i)) this.wall(B[i][0], B[i][1], B[i + 1][0], B[i + 1][1], { ya: H(B[i]), yb: H(B[i + 1]), ht: o.ht });
    }
    const h0 = P[0].h, h1 = P[n - 1].h;
    if (!o.openStart) this.wall(A[0][0], A[0][1], B[0][0], B[0][1], { ya: h0, ht: o.ht });
    if (!o.openEnd) this.wall(A[n - 1][0], A[n - 1][1], B[n - 1][0], B[n - 1][1], { ya: h1, ht: o.ht });
    const L = { P, A, B, pads, o };
    this.W.lanes.push(L);
    return L;
  }
  // A round green. o: { x, z, r, h, prof: 'flat' | 'volcano' | 'bowl', ... , opens: [[x, z, w]] where lanes come in }
  round(o) {
    const pad = circlePad(o);
    this.W.pads.push(pad);
    const ops = (o.opens || []).map(([tx, tz, w]) => ({ a: Math.atan2(tz - o.z, tx - o.x), half: Math.asin(Math.min(0.99, w / 2 / o.r)) })).sort((p, q) => p.a - q.a);
    const arcs = [];
    if (!ops.length) arcs.push([0, Math.PI * 2]);
    for (let i = 0; i < ops.length; i++) {
      const a = ops[i], b = ops[(i + 1) % ops.length];
      let s = a.a + a.half, e = b.a - b.half;
      while (e <= s) e += Math.PI * 2;
      arcs.push([s, e]);
    }
    const hr = pad.height(o.x + o.r, o.z);
    for (const [s, e] of arcs) {
      const n = Math.max(2, Math.ceil(((e - s) * o.r) / 0.1));
      for (let k = 0; k < n; k++) {
        const a0 = s + ((e - s) * k) / n, a1 = s + ((e - s) * (k + 1)) / n;
        this.wall(o.x + Math.cos(a0) * o.r, o.z + Math.sin(a0) * o.r, o.x + Math.cos(a1) * o.r, o.z + Math.sin(a1) * o.r, { ya: hr, ht: o.ht });
      }
    }
    this.W.rounds.push({ pad, o, arcs });
    return pad;
  }
  bumper(x, z, r, o = {}) { this.W.bumpers.push({ x, z, r, y: o.y ?? 0, ht: o.ht ?? 0.1, e: o.e ?? 0.9, kick: o.kick ?? 0.45, color: o.color }); }
  post(x, z, r, o = {}) { this.W.bumpers.push({ x, z, r, y: o.y ?? 0, ht: o.ht ?? 0.14, e: 0.6, kick: 0, post: true, color: o.color }); }
  sand(poly) { const p = planePad(poly, 0.0, 0, 0, 'sand'); this.W.pads.push(p); return p; }
  pit(poly, o = {}) {
    this.W.pits.push(poly);
    const water = planePad(poly, o.level ?? -0.3, 0, 0, 'water');
    this.W.pads.splice(1, 0, water);
    return water;
  }
  boost(poly, dx, dz, o = {}) { const l = Math.hypot(dx, dz); this.W.boosts.push({ poly, dx: dx / l, dz: dz / l, acc: o.acc ?? 8, vmax: o.vmax ?? 4.2 }); }
  // a frame for placing things along a heading: u across (to the right), v along the line of play
  frame(x, z, heading) { const dx = Math.sin(heading), dz = -Math.cos(heading), rx = Math.cos(heading), rz = Math.sin(heading); return (u, v) => [x + rx * u + dx * v, z + rz * u + dz * v]; }
  // The windmill: a little house across the lane with a tunnel through it, and sails that sweep across the tunnel's mouth
  windmill(o) {
    const { x, z, heading = 0, laneW, tw = 0.24, depth = 0.5, y = 0 } = o;
    const F = this.frame(x, z, heading), hw = laneW / 2, t = tw / 2;
    const w = (a, b) => this.wall(a[0], a[1], b[0], b[1], { ya: y, ht: 0.6, vis: false, e: 0.6, kind: 'house' });
    w(F(-hw, 0), F(-t, 0)); w(F(t, 0), F(hw, 0));
    w(F(-t, 0), F(-t, depth)); w(F(t, 0), F(t, depth));
    w(F(-hw, depth), F(-t, depth)); w(F(t, depth), F(hw, depth));
    const g0 = F(-t - 0.01, -0.035), g1 = F(t + 0.01, -0.035);
    this.W.movers.push({ type: 'windmill', gate: [g0[0], g0[1], g1[0], g1[1]], y, omega: o.omega ?? 1.4, phase: o.phase ?? 0.6, blades: 4, window: 0.21, x, z, heading, laneW, tw, depth, blade: o.blade ?? 0.95 });
    this.W.blockers.push([F(-hw - 0.15, -0.15), F(hw + 0.15, -0.15), F(hw + 0.15, depth + 0.1), F(-hw - 0.15, depth + 0.1)]);
  }
  sweeper(o) { this.W.movers.push({ type: 'sweeper', x: o.x, z: o.z, len: o.len, omega: o.omega ?? 1.1, phase: o.phase ?? 0, y: o.y ?? 0, ht: 0.06 }); this.post(o.x, o.z, 0.035, { ht: 0.16 }); }
  slider(o) {
    const a = o.axis ?? 0, l = 1;
    this.W.movers.push({ type: 'slider', x: o.x, z: o.z, ux: Math.cos(a) / l, uz: Math.sin(a) / l, amp: o.amp, omega: o.omega ?? 1.5, phase: o.phase ?? 0, hw: o.hw ?? 0.17, hd: o.hd ?? 0.07, y: o.y ?? 0, ht: 0.075 });
  }
  // A loop-the-loop: from P0 along the heading the track rises into a circle of radius Rl, shifting wOff to one side by
  // the time it comes down, then runs out a little way. Too slow and the ball rolls back, or falls off the top.
  loop(o) {
    const { x, z, heading = 0, Rl, wOff, side = 1, y = 0 } = o;
    const dx = Math.sin(heading), dz = -Math.cos(heading), sx = Math.cos(heading) * side, sz = Math.sin(heading) * side;
    const raw = [], nrm = [];
    const M = 1600;
    for (let i = 0; i <= M; i++) {
      const th = (i / M) * Math.PI * 2, s = Math.sin(th), c = Math.cos(th), lat = (wOff * th) / (Math.PI * 2);
      const px = x + dx * Rl * s + sx * lat, py = y + Rl * (1 - c), pz = z + dz * Rl * s + sz * lat;
      const nx = -s * dx, ny = c, nz = -s * dz;
      raw.push([px + nx * R, py + ny * R, pz + nz * R]); nrm.push([nx, ny, nz]);
    }
    const end = raw[raw.length - 1];
    for (let i = 1; i <= 12; i++) { raw.push([end[0] + dx * 0.005 * i, end[1], end[2] + dz * 0.005 * i]); nrm.push([0, 1, 0]); }
    const r = this.rail('loop', raw, nrm, 0.006);
    const ex = x + sx * wOff + dx * 0.06, ez = z + sz * wOff + dz * 0.06;
    Object.assign(r, { k: 1 / (Rl - R), floorY: y, entry: { x, z, dx, dz, hw: o.hw ?? 0.07 }, exit: { x: ex, z: ez, dx, dz, hw: 0.08 }, vis: { x, z, dx, dz, sx, sz, Rl, wOff, y } });
    this.W.blockers.push([[x - dx * (Rl + 0.1) - sx * 0.1, z - dz * (Rl + 0.1) - sz * 0.1], [x + dx * (Rl + 0.1) - sx * 0.1, z + dz * (Rl + 0.1) - sz * 0.1], [x + dx * (Rl + 0.1) + sx * (wOff + 0.1), z + dz * (Rl + 0.1) + sz * (wOff + 0.1)], [x - dx * (Rl + 0.1) + sx * (wOff + 0.1), z - dz * (Rl + 0.1) + sz * (wOff + 0.1)]]);
    return r;
  }
  // A glowing tube: the ball drops into the mouth and is carried along (pts: the ball's path) to come out at the end
  pipe(o) {
    const raw = catmull(o.pts, 24);
    const r = this.rail('pipe', raw, null, 0.01);
    Object.assign(r, { speed: o.speed ?? 1.8, exitV: o.exitV ?? 1, mouth: { x: o.pts[0][0], z: o.pts[0][2], r: o.mouthR ?? 0.05 }, color: o.color, ctrl: o.pts });
    return r;
  }
  // resample a path every ds metres into flat arrays (ball centres, tangents, normals)
  rail(kind, raw, nrm, ds) {
    const S = [0];
    for (let i = 1; i < raw.length; i++) S.push(S[i - 1] + Math.hypot(raw[i][0] - raw[i - 1][0], raw[i][1] - raw[i - 1][1], raw[i][2] - raw[i - 1][2]));
    const L = S[S.length - 1], n = Math.floor(L / ds) + 1;
    const C = new Float32Array(n * 3), T = new Float32Array(n * 3), N = nrm ? new Float32Array(n * 3) : null;
    let j = 0;
    for (let i = 0; i < n; i++) {
      const s = Math.min(L, i * ds);
      while (j < S.length - 2 && S[j + 1] < s) j++;
      const u = (s - S[j]) / Math.max(1e-9, S[j + 1] - S[j]);
      for (let k = 0; k < 3; k++) C[i * 3 + k] = raw[j][k] + (raw[j + 1][k] - raw[j][k]) * u;
      if (N) { let a = 0; for (let k = 0; k < 3; k++) { N[i * 3 + k] = nrm[j][k] + (nrm[j + 1][k] - nrm[j][k]) * u; a += N[i * 3 + k] ** 2; } a = Math.sqrt(a) || 1; for (let k = 0; k < 3; k++) N[i * 3 + k] /= a; }
    }
    for (let i = 0; i < n; i++) {
      const a = Math.max(0, i - 1), b = Math.min(n - 1, i + 1);
      let tx = C[b * 3] - C[a * 3], ty = C[b * 3 + 1] - C[a * 3 + 1], tz = C[b * 3 + 2] - C[a * 3 + 2];
      const l = Math.hypot(tx, ty, tz) || 1; T[i * 3] = tx / l; T[i * 3 + 1] = ty / l; T[i * 3 + 2] = tz / l;
    }
    const r = { kind, C, T, N, n, ds: L / (n - 1), L };
    this.W.rails.push(r);
    return r;
  }
  deco(kind, x, z, o = {}) { this.W.deco.push({ kind, x, z, ...o }); }
}

// a smooth path through control points [x, y, z] (Catmull-Rom), k samples per span
function catmull(P, k) {
  const out = [];
  const p = (i) => P[Math.max(0, Math.min(P.length - 1, i))];
  for (let i = 0; i < P.length - 1; i++) {
    const p0 = p(i - 1), p1 = p(i), p2 = p(i + 1), p3 = p(i + 2);
    for (let s = 0; s < k; s++) {
      const t = s / k, t2 = t * t, t3 = t2 * t;
      out.push([0, 1, 2].map((c) => 0.5 * (2 * p1[c] + (-p0[c] + p2[c]) * t + (2 * p0[c] - 5 * p1[c] + 4 * p2[c] - p3[c]) * t2 + (-p0[c] + 3 * p1[c] - 3 * p2[c] + p3[c]) * t3)));
    }
  }
  out.push(P[P.length - 1].slice());
  return out;
}

// ---------- The holes ----------
// heading: 0 points down -z (away from the camera at the tee), positive turns right
const Y = R;   // a ball resting on carpet at height 0 has its centre here
export const HOLES = [
  {
    name: 'Garden Path', par: 2, theme: 'garden',
    look: { felt: '#2f9e44', sky: ['#7cc4ff', '#e0f0ff'] },
    tip: 'Bank it off the corner: the ball comes off a wall at the same angle it went in.',
    build(b) {
      b.lane([[0, 0.45], [0, -3.2], [2.7, -3.2]], { w: 0.9 });
      b.deco('bed', -0.85, -1.5, { len: 2.4, rot: Math.PI / 2 });
      b.deco('bed', 1.35, -2.35, { len: 2.0, rot: 0 });
      b.deco('tree', -1.6, -4.2); b.deco('tree', 1.6, -0.6); b.deco('tree', 3.6, -4.4); b.deco('tree', -1.9, 0.9);
      b.deco('bench', 1.3, 0.3, { rot: -Math.PI / 2 });
      return { tee: [0, 0, 0], cup: [2.15, -3.2], path: [[0, 0], [0, -3.2], [2.15, -3.2]] };
    },
  },
  {
    name: 'The Windmill', par: 3, theme: 'garden',
    look: { felt: '#2c6fc0', rail: '#f6f1e6', railTop: '#c9382e', sky: ['#5fa8f0', '#d6ecff'], sunDir: [0.5, 0.8, 0.3] },
    tip: 'Time it: go when a sail has just passed the tunnel.',
    build(b) {
      const C = [0, -5.55], r = 1.0, e = edgeOf(C[0], C[1], r, 0, 0, 0.9);
      b.lane([[0, 0.45], e], { w: 0.9, openEnd: true });
      b.round({ x: C[0], z: C[1], r, opens: [[0, 0, 0.9]] });
      b.windmill({ x: 0, z: -2.45, laneW: 0.9, omega: 1.3 });
      b.deco('tree', -1.5, -5.8); b.deco('tree', 1.6, -4.6); b.deco('tree', -1.4, -0.4); b.deco('bed', 1.0, -1.2, { len: 1.8, rot: Math.PI / 2 });
      return { tee: [0, 0, 0], cup: [0.28, -5.78], path: [[0, 0], [0, -4.6], [0.28, -5.78]] };
    },
  },
  {
    name: 'Bumper Bloom', par: 3, theme: 'garden',
    look: { felt: '#7b4cc4', rail: '#f2e8d4', railTop: '#e2b93b', sky: ['#7fb3e8', '#ffe2c4'], fog: '#f2dcc6', sunColor: '#ffd9a8', sunDir: [0.7, 0.45, -0.4], ground: '#74b84a' },
    tip: 'The flower bumpers kick the ball away: go round the big one in the middle.',
    build(b) {
      const C = [0, -3.5], r = 1.45, e = edgeOf(C[0], C[1], r, 0, 0, 0.9);
      b.lane([[0, 0.45], e], { w: 0.9, openEnd: true });
      b.round({ x: C[0], z: C[1], r, opens: [[0, 0, 0.9]] });
      b.bumper(0, -2.9, 0.15, { color: '#ff5d8f' });
      b.bumper(-0.62, -3.45, 0.12, { color: '#ffc531' });
      b.bumper(0.62, -3.45, 0.12, { color: '#ffc531' });
      b.bumper(-0.3, -4.12, 0.09, { color: '#7d5cff' });
      b.bumper(0.3, -4.12, 0.09, { color: '#7d5cff' });
      b.deco('tree', -2.1, -2.0); b.deco('tree', 2.0, -4.6); b.deco('bed', 1.0, -0.8, { len: 1.5, rot: Math.PI / 2 }); b.deco('bed', -1.0, -0.8, { len: 1.5, rot: Math.PI / 2 });
      return { tee: [0, 0, 0], cup: [0, -4.6], path: [[0, 0], [0, -2.1], [0.45, -3.0], [0, -4.6]] };
    },
  },
  {
    name: 'Mesa Leap', par: 3, theme: 'canyon',
    look: { felt: '#1c8f8a' },
    tip: 'Hit it hard up the ramp to clear the river. Too soft and it is a splash: one shot penalty.',
    build(b) {
      b.lane([[0, 0.45, 0], [0, -1.1, 0], [0, -2.0, 0.18]], { w: 0.9, openEnd: true });
      b.pit([[-3.2, -2.0], [3.2, -2.0], [3.2, -2.62], [-3.2, -2.62]]);
      b.lane([[0, -2.62], [0, -5.3]], { w: 1.0, openStart: true });
      b.wall(-0.5, -2.62, 0.5, -2.62, { ht: 0.03, kind: 'curb' });
      b.deco('mesa', -3.2, -5.5, { s: 1.4 }); b.deco('mesa', 3.6, -1.2, { s: 1.1 }); b.deco('cactus', 1.3, -0.6); b.deco('cactus', -1.2, -3.9); b.deco('cactus', 1.4, -4.6); b.deco('rock', -1.2, -0.2);
      return { tee: [0, 0, 0], cup: [0.24, -4.72], path: [[0, 0], [0, -2.0], [0, -2.62], [0.24, -4.72]] };
    },
  },
  {
    name: 'Canyon Loop', par: 3, theme: 'canyon',
    look: { felt: '#2a5fae', rail: '#b8673c', railTop: '#f0b070', sky: ['#4f9ae0', '#ffe9c8'], fog: '#f4d6b0', sunColor: '#fff0d8', sunDir: [0.3, 0.85, 0.3], sun: 2.5 },
    tip: 'The arrows speed it up. Go hard enough to get round the loop, or it rolls back to you.',
    build(b) {
      b.lane([[0, 0.45, 0, 0.8], [0, -1.35, 0, 0.8], [0, -2.0, 0, 0.15], [0, -2.4, 0, 0.15]], { openEnd: true });
      b.boost([[-0.28, -0.55], [0.28, -0.55], [0.28, -1.15], [-0.28, -1.15]], 0, -1, { acc: 9, vmax: 4.3 });
      b.loop({ x: 0, z: -2.4, Rl: 0.27, wOff: 0.26, side: 1 });
      const C = [0.2, -4.5], r = 0.75, e = edgeOf(C[0], C[1], r, 0.2, 0, 0.62);
      b.lane([[0.2, -2.4], e], { w: 0.62, openStart: true, openEnd: true });
      // the wall behind the loop's way out, with gaps for the loop's mouth and where the track comes down
      b.wall(-0.11, -2.4, -0.075, -2.4); b.wall(0.075, -2.4, 0.18, -2.4); b.wall(0.34, -2.4, 0.51, -2.4);
      b.round({ x: C[0], z: C[1], r, opens: [[0.2, 0, 0.62]] });
      b.deco('mesa', -2.8, -4.0, { s: 1.6 }); b.deco('mesa', 2.9, -0.4, { s: 0.9 }); b.deco('cactus', -0.9, -0.9); b.deco('cactus', 1.3, -3.4); b.deco('rock', -1.0, -4.8);
      return { tee: [0, 0, 0], cup: [0.2, -4.62], path: [[0, 0], [0, -2.4], [0.26, -2.46], [0.2, -4.62]] };
    },
  },
  {
    name: 'Volcano', par: 3, theme: 'canyon',
    look: { felt: '#3f8a3a', rail: '#3a2a26', railTop: '#ff6a2a', skirt: '#2e2220', sky: ['#5a3a6e', '#ff8a4a'], fog: '#e88a5a', sunColor: '#ff9a5a', sunDir: [-0.85, 0.22, 0.45], sun: 1.8, ground: '#b86a48' },
    tip: 'The cup is on top of the volcano: enough to climb it, not so much that it runs off the other side.',
    build(b) {
      const C = [-1.0, -4.55], r = 1.0, e = edgeOf(C[0], C[1], r, -1.0, 0, 0.9);
      b.lane([[0, 0.45], [0, -1.8], [-1.0, -2.8], e], { w: 0.9, openEnd: true });
      b.round({ x: C[0], z: C[1], r, prof: 'volcano', rv: 0.82, rt: 0.17, H: 0.1, crater: 0.014, rc: 0.17, opens: [[-1.0, 0, 0.9]] });
      b.sand([[0.08, -1.55], [0.42, -1.55], [0.42, -2.0], [0.08, -1.82]]);
      b.deco('mesa', 2.4, -4.6, { s: 1.5 }); b.deco('cactus', 1.0, -0.8); b.deco('cactus', -2.3, -2.4); b.deco('rock', 0.9, -3.4); b.deco('rock', -2.4, -5.3);
      return { tee: [0, 0, 0], cup: [-1.0, -4.55], path: [[0, 0], [0, -1.8], [-1.0, -2.8], [-1.0, -4.55]] };
    },
  },
  {
    name: 'Tube Run', par: 3, theme: 'neon',
    look: { felt: '#3a33a8' },
    tip: 'Two tubes: one drops you by the cup, the other sends you back to the start. Or take the long way round.',
    build(b) {
      const C = [1.8, 0.25], r = 0.75, e = edgeOf(C[0], C[1], r, 1.8, -3, 0.8);
      b.lane([[0, 0.45], [0, -3.2], [1.8, -3.2], e], { w: 0.8, openEnd: true });
      b.round({ x: C[0], z: C[1], r, opens: [[1.8, -3, 0.8]] });
      b.pipe({ pts: [[-0.2, Y, -1.7], [-0.2, -0.04, -1.8], [-0.05, 0.3, -1.55], [0.6, 0.6, -0.9], [1.2, 0.5, -0.25], [1.4, 0.12, -0.02], [1.52, Y, 0.08]], speed: 2.0, exitV: 0.85, color: '#35f0ff' });
      b.pipe({ pts: [[0.2, Y, -2.5], [0.2, -0.04, -2.6], [0.55, 0.35, -2.2], [0.75, 0.55, -1.0], [0.55, 0.4, 0.55], [0.05, 0.12, 0.5], [0, Y, 0.28]], speed: 2.0, exitV: 0.45, color: '#ff2e88' });
      b.deco('tower', -1.6, -3.8, { s: 1.4 }); b.deco('tower', 3.3, -1.8, { s: 1.0 }); b.deco('arch', 0.9, -4.0); b.deco('lamp', -0.75, -1.0); b.deco('lamp', 2.55, -1.5);
      return { tee: [0, 0, 0], cup: [1.8, 0.4], path: [[0, 0], [0, -3.2], [1.8, -3.2], [1.8, 0.4]] };
    },
  },
  {
    name: 'Slider Rush', par: 3, theme: 'neon',
    look: { felt: '#86278c', railTop: '#ff4fd8', sky: ['#0b0418', '#3a1050'], fog: '#1c0a2a' },
    tip: 'Thread the sliding blocks, ride the arrows, and slip past the spinning gate.',
    build(b) {
      const C = [0, -6.4], r = 0.85, e = edgeOf(C[0], C[1], r, 0, 0, 1.0);
      b.lane([[0, 0.45], e], { w: 1.0, openEnd: true });
      b.round({ x: C[0], z: C[1], r, opens: [[0, 0, 1.0]] });
      b.slider({ x: 0, z: -1.7, amp: 0.22, omega: 1.5, phase: 0 });
      b.slider({ x: 0, z: -2.9, amp: 0.22, omega: 1.5, phase: Math.PI });
      b.boost([[-0.3, -3.55], [0.3, -3.55], [0.3, -4.05], [-0.3, -4.05]], 0, -1, { acc: 6, vmax: 3.0 });
      b.sweeper({ x: 0, z: -4.85, len: 0.44, omega: 1.05 });
      b.deco('tower', -1.7, -2.5, { s: 1.2 }); b.deco('tower', 1.9, -5.2, { s: 1.5 }); b.deco('lamp', 0.8, -0.5); b.deco('lamp', -0.8, -4.0); b.deco('arch', 0, -7.6);
      return { tee: [0, 0, 0], cup: [0, -6.55], path: [[0, 0], [0, -6.55]] };
    },
  },
  {
    name: 'The Funnel', par: 3, theme: 'neon',
    look: { felt: '#14707e', railTop: '#b6ff3c', sky: ['#020a10', '#0f3a48'], fog: '#08202a' },
    tip: 'Up the ramp and into the funnel: everything that gets in goes round and down.',
    build(b) {
      const C = [0, -3.75], r = 0.95, H = 0.3, e = edgeOf(C[0], C[1], r, 0, 0, 0.8);
      b.lane([[0, 0.45, 0], [0, -1.55, 0], [e[0], e[1], H]], { w: 0.8, openEnd: true });
      b.round({ x: C[0], z: C[1], r, h: H, prof: 'bowl', rb: 0.9, D: 0.14, opens: [[0, 0, 0.8]] });
      b.bumper(-0.2, -0.75, 0.09, { color: '#35f0ff' });
      b.bumper(0.21, -1.12, 0.09, { color: '#ff2e88' });
      b.deco('tower', -1.9, -3.4, { s: 1.6 }); b.deco('tower', 1.8, -2.0, { s: 1.1 }); b.deco('lamp', -0.75, -1.8); b.deco('lamp', 0.75, -1.8); b.deco('arch', 0, -5.0);
      return { tee: [0, 0, 0], cup: [0, -3.75], path: [[0, 0], [0, -3.75]] };
    },
  },
];

export const THEMES = {
  garden: { label: 'The Garden', felt: '#2f9e44', felt2: '#37b24d', rail: '#f4efe6', railTop: '#d9cdb8', skirt: '#cbbfa8', ground: '#6dbb4a', sky: ['#7cc4ff', '#d8eeff'], fog: '#cfe6f5', sun: 2.4, hemi: 0.9, night: false },
  canyon: { label: 'The Canyon', felt: '#1c8f8a', felt2: '#22a59f', rail: '#c8794a', railTop: '#e0a070', skirt: '#a65a33', ground: '#d9a066', sky: ['#ff9a5a', '#ffe0b0'], fog: '#f2c79a', sun: 2.2, hemi: 0.85, night: false },
  neon: { label: 'Neon Nights', felt: '#3a33a8', felt2: '#4a3fc4', rail: '#15142b', railTop: '#35f0ff', skirt: '#1d1a3d', ground: '#0e0d1f', sky: ['#05040f', '#241653'], fog: '#120d2a', sun: 0.8, hemi: 0.7, night: true },
};

// Build hole i: everything the physics and the view need
export function buildHole(i) {
  const def = HOLES[i];
  const b = new Builder();
  const meta = def.build(b);
  const W = b.W;
  Object.assign(W, { index: i, name: def.name, par: def.par, theme: def.theme, tip: def.tip, path: meta.path, look: def.look || {} });
  W.tee = { x: meta.tee[0], z: meta.tee[1], heading: meta.tee[2] || 0 };
  W.cup = { x: meta.cup[0], z: meta.cup[1], y: 0 };
  const s = surfaceOf(W, W.cup.x, W.cup.z);
  W.cup.y = s ? s.h : 0;
  const t = surfaceOf(W, W.tee.x, W.tee.z);
  W.tee.y = t ? t.h : 0;
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity, minY = 0;
  for (const p of W.pads) {
    if (p.kind === 'ground') continue;
    minX = Math.min(minX, p.minX); maxX = Math.max(maxX, p.maxX); minZ = Math.min(minZ, p.minZ); maxZ = Math.max(maxZ, p.maxZ);
    if (p.mat !== 'water') minY = Math.min(minY, p.c ?? p.h ?? 0);
  }
  W.bounds = { minX, maxX, minZ, maxZ };
  W.killY = minY - 0.5;
  return W;
}
// the carpet at (x, z) (not the ground round it)
export function surfaceOf(W, x, z) {
  let best = null;
  for (let i = W.pads.length - 1; i >= 0; i--) {
    const p = W.pads[i];
    if (p.kind === 'ground' || p.mat === 'water' || !p.contains(x, z)) continue;
    const h = p.height(x, z);
    if (!best || h > best.h) best = { pad: p, h };
  }
  return best;
}
export const PARK_PAR = HOLES.reduce((a, h) => a + h.par, 0);
