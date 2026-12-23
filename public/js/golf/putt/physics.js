// Putt Park ball physics: a golf ball rolling on carpet, in metres and seconds. The ball rolls on pads (flat lanes,
// ramps, a volcano, a funnel), bounces off walls, bumpers and moving obstacles, flies off ramps, goes round loops and
// through tubes, and drops in the cup when it is slow enough. Pure: no drawing, no Math.random, so the checks can run it.
//
// The ball's x, y, z is its centre. Modes: 'rest' (still), 'ground' (rolling), 'air' (flying), 'rail' (on a loop or in
// a tube), 'cup' (dropping in), 'holed', 'out' (water or off the course: a penalty).
export const G = 9.81, R = 0.0214, CUP_R = 0.054, WT = 0.025, DT = 1 / 600;
const ROLL = 5 / 7;                 // a rolling ball feels 5/7 of the slope's pull
const STEP_UP = 0.012, SNAP = 0.012;  // how far a surface can rise or fall under the ball in one step and still carry it
const CAP_V = 1.35;                 // faster than this over the cup and the ball hops it
const STATIC = 0.28;                // on a slope gentler than this the ball can stop
const FRICTION = { felt: 0.62, sand: 2.6, ice: 0.18 };
export const MAX_SPEED = 5.6;

export function newBall(x, y, z) {
  return { x, y, z, vx: 0, vy: 0, vz: 0, mode: 'rest', pad: null, rail: null, s: 0, v: 0, t: 0, events: [], lip: false, fall: null, cupT: 0, boost: null, out: null };
}

const ev = (b, k, s = 1, i = -1) => { if (b.events.length < 64) b.events.push({ k, s, i }); };

// the surface under the ball: the last-built pad that contains (x, z) at about the ball's height (so a ramp, a volcano
// or a bridge built after the lane wins where they overlap)
export function support(W, x, z, yb) {
  const P = W.pads;
  for (let i = P.length - 1; i >= 0; i--) {
    const p = P[i];
    if (x < p.minX || x > p.maxX || z < p.minZ || z > p.maxZ || !p.contains(x, z)) continue;
    const h = p.height(x, z);
    if (h > yb + STEP_UP || h < yb - SNAP) continue;
    return { pad: p, h };
  }
  return null;
}
// the highest surface at (x, z) no higher than y (for placing things: the golfer's feet, the camera)
export function surfaceBelow(W, x, z, y = 99) {
  let best = null;
  for (let i = W.pads.length - 1; i >= 0; i--) {
    const p = W.pads[i];
    if (x < p.minX || x > p.maxX || z < p.minZ || z > p.maxZ || !p.contains(x, z)) continue;
    const h = p.height(x, z);
    if (h <= y + 0.02 && (!best || h > best.h)) best = { pad: p, h };
  }
  return best;
}

// ---------- moving obstacles ----------
const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
// where a moving obstacle is at time t (also used to draw it)
export function moverState(m, t) {
  if (m.type === 'windmill') {
    const a = m.phase + m.omega * t;
    let blocked = false;
    for (let k = 0; k < m.blades; k++) if (Math.abs(wrap(a + (k * Math.PI * 2) / m.blades)) < m.window) blocked = true;
    return { angle: a, blocked };
  }
  if (m.type === 'sweeper') return { angle: m.phase + m.omega * t };
  if (m.type === 'slider') {
    const w = m.omega * t + m.phase, off = m.amp * Math.sin(w);
    return { x: m.x + m.ux * off, z: m.z + m.uz * off, v: m.amp * m.omega * Math.cos(w) };
  }
  return {};
}

// one wall (a segment with thickness WT) against the ball; mv: how the wall moves ({ vx, vz } or a spin { w, cx, cz }).
// Returns the speed the ball hit it with (0 when it didn't touch).
function segHit(b, ax, az, bx, bz, ya, yb, ht, e, mv) {
  const rr = R + WT;
  if (b.x < Math.min(ax, bx) - rr || b.x > Math.max(ax, bx) + rr || b.z < Math.min(az, bz) - rr || b.z > Math.max(az, bz) + rr) return 0;
  const dx = bx - ax, dz = bz - az, L2 = dx * dx + dz * dz;
  let u = L2 > 0 ? ((b.x - ax) * dx + (b.z - az) * dz) / L2 : 0;
  u = u < 0 ? 0 : u > 1 ? 1 : u;
  const qx = ax + dx * u, qz = az + dz * u;
  let nx = b.x - qx, nz = b.z - qz;
  const d2 = nx * nx + nz * nz;
  if (d2 >= rr * rr) return 0;
  const base = ya + (yb - ya) * u, bot = b.y - R;
  if (bot > base + ht - 0.002 || b.y + R < base - 0.005) return 0;      // over the top, or underneath
  let wx = 0, wz = 0;
  if (mv) { if (mv.w != null) { wx = -mv.w * (qz - mv.cz); wz = mv.w * (qx - mv.cx); } else { wx = mv.vx; wz = mv.vz; } }
  const d = Math.sqrt(d2);
  if (d < 1e-7) {
    // right on the line: push it back the way it came (relative to the wall)
    nx = -dz; nz = dx;
    const l = Math.hypot(nx, nz) || 1; nx /= l; nz /= l;
    if (nx * (b.vx - wx) + nz * (b.vz - wz) > 0) { nx = -nx; nz = -nz; }
  } else { nx /= d; nz /= d; }
  b.x = qx + nx * rr; b.z = qz + nz * rr;
  const rvx = b.vx - wx, rvz = b.vz - wz, vn = rvx * nx + rvz * nz;
  if (vn >= 0) return 1e-4;
  const tx = -nz, tz = nx, vt = rvx * tx + rvz * tz;
  const nvn = -vn * e, nvt = vt * 0.95;
  b.vx = wx + nx * nvn + tx * nvt; b.vz = wz + nz * nvn + tz * nvt;
  return -vn;
}
function circHit(b, c) {
  const rr = c.r + R;
  const dx = b.x - c.x, dz = b.z - c.z, d2 = dx * dx + dz * dz;
  if (d2 >= rr * rr) return 0;
  if (b.y - R > c.y + c.ht || b.y + R < c.y - 0.005) return 0;
  const d = Math.sqrt(d2) || 1e-6, nx = dx / d, nz = dz / d;
  b.x = c.x + nx * rr; b.z = c.z + nz * rr;
  const vn = b.vx * nx + b.vz * nz;
  if (vn >= 0) return 1e-4;
  b.vx -= (1 + c.e) * vn * nx; b.vz -= (1 + c.e) * vn * nz;
  if (c.kick) {
    b.vx += nx * c.kick; b.vz += nz * c.kick;
    const sp = Math.hypot(b.vx, b.vz);
    if (sp > 4.2) { b.vx *= 4.2 / sp; b.vz *= 4.2 / sp; }
  }
  return -vn;
}
const MV = { vx: 0, vz: 0, w: null, cx: 0, cz: 0 };
function moverHit(b, m, t) {
  const st = moverState(m, t);
  let hit = 0;
  if (m.type === 'windmill') {
    if (st.blocked) hit = segHit(b, m.gate[0], m.gate[1], m.gate[2], m.gate[3], m.y, m.y, 0.3, 0.45, null);
  } else if (m.type === 'sweeper') {
    MV.w = m.omega; MV.cx = m.x; MV.cz = m.z;
    for (const s of [0, Math.PI]) {
      const tx = m.x + Math.cos(st.angle + s) * m.len, tz = m.z + Math.sin(st.angle + s) * m.len;
      hit = Math.max(hit, segHit(b, m.x, m.z, tx, tz, m.y, m.y, m.ht, 0.55, MV));
    }
  } else if (m.type === 'slider') {
    MV.w = null; MV.vx = m.ux * st.v; MV.vz = m.uz * st.v;
    const px = -m.uz, pz = m.ux;
    const c = [[m.hw, m.hd], [m.hw, -m.hd], [-m.hw, -m.hd], [-m.hw, m.hd]].map(([a, p]) => [st.x + m.ux * a + px * p, st.z + m.uz * a + pz * p]);
    for (let k = 0; k < 4; k++) { const a = c[k], q = c[(k + 1) % 4]; hit = Math.max(hit, segHit(b, a[0], a[1], q[0], q[1], m.y, m.y, m.ht, 0.6, MV)); }
  }
  return hit;
}

function collide(W, b, t) {
  for (let i = 0; i < W.walls.length; i++) {
    const w = W.walls[i];
    const v = segHit(b, w.ax, w.az, w.bx, w.bz, w.ya, w.yb, w.ht, w.e, null);
    if (v > 0.06) ev(b, 'wall', v, i);
  }
  for (let i = 0; i < W.bumpers.length; i++) {
    const v = circHit(b, W.bumpers[i]);
    if (v > 0.04) ev(b, W.bumpers[i].kick ? 'bump' : 'post', v, i);
  }
  for (let i = 0; i < W.movers.length; i++) {
    const v = moverHit(b, W.movers[i], t);
    if (v > 0.04) ev(b, 'mover', v, i);
  }
}

// ---------- the stroke ----------
export function strike(W, b, heading, speed) {
  b.vx = Math.sin(heading) * speed; b.vz = -Math.cos(heading) * speed; b.vy = 0;
  b.mode = 'ground'; b.t = 0; b.lip = false; b.boost = null; b.fall = null; b.out = null;
  const s = support(W, b.x, b.z, b.y - R) || surfaceBelow(W, b.x, b.z, b.y);
  if (s) { b.pad = s.pad; b.y = s.h + R; } else b.mode = 'air';
}
// a ball at rest that something moving runs into starts rolling again (returns true if it was hit)
export function poke(W, b, t) {
  if (b.mode !== 'rest') return false;
  for (const m of W.movers) {
    if (moverHit(b, m, t) > 0) {
      b.mode = 'ground'; b.t = 0; b.lip = false;
      const s = support(W, b.x, b.z, b.y - R);
      if (s) b.pad = s.pad;
      ev(b, 'mover', 0.5);
      return true;
    }
  }
  return false;
}

function setOut(b, kind) { b.mode = 'out'; b.out = kind; b.vx = b.vy = b.vz = 0; ev(b, kind); }
function toGround(W, b, vx, vz) {
  b.vx = vx; b.vz = vz; b.vy = 0;
  const s = support(W, b.x, b.z, b.y - R);
  if (s) { b.pad = s.pad; b.y = s.h + R; b.mode = 'ground'; } else { b.mode = 'air'; b.pad = null; }
}

// rails: a loop (with its floor and its inward normals) or a tube; samples every r.ds metres
function railAt(r, s, out) {
  const n = r.n, f = Math.max(0, Math.min(n - 1.0001, s / r.ds)), i = Math.floor(f), u = f - i, j = i * 3, k = j + 3;
  out.x = r.C[j] + (r.C[k] - r.C[j]) * u; out.y = r.C[j + 1] + (r.C[k + 1] - r.C[j + 1]) * u; out.z = r.C[j + 2] + (r.C[k + 2] - r.C[j + 2]) * u;
  out.tx = r.T[j]; out.ty = r.T[j + 1]; out.tz = r.T[j + 2];
  out.ny = r.N ? r.N[j + 1] : 1;
  return out;
}
const RP = { x: 0, y: 0, z: 0, tx: 0, ty: 0, tz: 0, ny: 1 };
function enterRail(b, r, s, v) {
  b.mode = 'rail'; b.rail = r; b.s = s; b.v = v; b.pad = null;
  ev(b, r.kind === 'pipe' ? 'pipe' : 'loop', Math.abs(v));
}
function stepRail(W, b, dt) {
  const r = b.rail;
  if (r.kind === 'pipe') b.s += r.speed * dt;
  else {
    railAt(r, b.s, RP);
    // gravity along the track, and the carpet's drag (which slows it but never turns it round)
    b.v += -G * ROLL * RP.ty * dt;
    const f = 0.5 * dt;
    b.v = b.v > f ? b.v - f : b.v < -f ? b.v + f : 0;
    b.s += b.v * dt;
    // stopped on the flat bit at either end: it is back on the carpet
    if (Math.abs(b.v) < 0.02 && Math.abs(RP.ty) < 0.05) {
      b.x = RP.x; b.y = RP.y; b.z = RP.z; b.rail = null;
      toGround(W, b, RP.tx * b.v, RP.tz * b.v);
      return;
    }
    // too slow upside down: it falls off
    if (b.v * b.v * r.k + G * RP.ny < 0) {
      railAt(r, b.s, RP);
      b.x = RP.x; b.y = RP.y; b.z = RP.z;
      b.vx = RP.tx * b.v; b.vy = RP.ty * b.v; b.vz = RP.tz * b.v;
      b.mode = 'air'; b.fall = r; b.rail = null;
      ev(b, 'fall');
      return;
    }
  }
  railAt(r, b.s, RP);
  b.x = RP.x; b.y = RP.y; b.z = RP.z;
  if (b.s >= r.L) {
    const h = Math.hypot(RP.tx, RP.tz) || 1, sp = r.kind === 'pipe' ? r.exitV : b.v;
    b.rail = null; ev(b, 'railOut', sp, 1);
    toGround(W, b, (RP.tx / h) * sp, (RP.tz / h) * sp);
  } else if (b.s <= 0) {
    const h = Math.hypot(RP.tx, RP.tz) || 1;
    b.rail = null; ev(b, 'railOut', -b.v, 0);
    toGround(W, b, (RP.tx / h) * b.v, (RP.tz / h) * b.v);
  }
}

const GR = { x: 0, z: 0 };
function stepGround(W, b, t, dt) {
  const p = b.pad;
  p.grad(b.x, b.z, GR);
  const gx = GR.x, gz = GR.z, k = (G * ROLL) / (1 + gx * gx + gz * gz);
  let ax = -k * gx, az = -k * gz;
  const slope = Math.hypot(ax, az);
  // boost pads
  let inBoost = null;
  for (const bo of W.boosts) {
    if (!inPoly(bo.poly, b.x, b.z)) continue;
    inBoost = bo;
    if (b.vx * bo.dx + b.vz * bo.dz < bo.vmax) { ax += bo.dx * bo.acc; az += bo.dz * bo.acc; }
  }
  if (inBoost && b.boost !== inBoost) ev(b, 'boost', 1);
  b.boost = inBoost;
  // the cup draws in a slow ball whose edge is over it
  const c = W.cup, cdx = c.x - b.x, cdz = c.z - b.z, cd = Math.hypot(cdx, cdz);
  if (cd < CUP_R + R * 0.6 && cd > 1e-4) { ax += (cdx / cd) * 2.2; az += (cdz / cd) * 2.2; }
  b.vx += ax * dt; b.vz += az * dt;
  let sp = Math.hypot(b.vx, b.vz);
  if (sp > 1e-9) {
    const f = (FRICTION[p.mat] ?? 0.62) + 0.075 * sp;
    const ns = Math.max(0, sp - f * dt);
    b.vx *= ns / sp; b.vz *= ns / sp; sp = ns;
  }
  if (sp > MAX_SPEED) { b.vx *= MAX_SPEED / sp; b.vz *= MAX_SPEED / sp; }
  if (sp < 0.015 && slope < STATIC && !inBoost) { b.vx = b.vz = 0; b.mode = 'rest'; ev(b, 'rest'); return; }
  const ox = b.x, oz = b.z;
  b.x += b.vx * dt; b.z += b.vz * dt;
  collide(W, b, t);
  const s = support(W, b.x, b.z, b.y - R);
  if (!s) {
    // off the edge (a ramp's lip, or the floor ending): it flies, keeping the height it was gaining
    b.vy = gx * b.vx + gz * b.vz;
    b.mode = 'air'; b.pad = null;
    return;
  }
  b.pad = s.pad; b.y = s.h + R;
  if (s.pad.mat === 'oob') { setOut(b, 'oob'); return; }
  if (s.pad.mat === 'water') { setOut(b, 'splash'); return; }
  // loops and tubes
  for (const r of W.rails) {
    if (r.kind === 'loop') {
      const e = r.entry, d0 = (ox - e.x) * e.dx + (oz - e.z) * e.dz, d1 = (b.x - e.x) * e.dx + (b.z - e.z) * e.dz;
      if (d0 < 0 && d1 >= 0 && Math.abs((b.x - e.x) * -e.dz + (b.z - e.z) * e.dx) < e.hw) {
        const v = b.vx * e.dx + b.vz * e.dz;
        if (v > 0) { enterRail(b, r, 0, v); return; }
      }
      // rolling back into the loop's way out: it goes up the loop backwards
      const x = r.exit, x0 = (ox - x.x) * x.dx + (oz - x.z) * x.dz, x1 = (b.x - x.x) * x.dx + (b.z - x.z) * x.dz;
      if (x0 > 0 && x1 <= 0 && Math.abs((b.x - x.x) * -x.dz + (b.z - x.z) * x.dx) < x.hw) {
        const v = b.vx * x.dx + b.vz * x.dz;
        if (v < 0) { enterRail(b, r, r.L - 1e-4, v); return; }
      }
    } else if (r.kind === 'pipe') {
      const m = r.mouth;
      if ((b.x - m.x) ** 2 + (b.z - m.z) ** 2 < m.r * m.r) { enterRail(b, r, 0, r.speed); return; }
    }
  }
  // the cup
  const nd = Math.hypot(c.x - b.x, c.z - b.z);
  if (nd < CUP_R) {
    if (sp < CAP_V && nd < CUP_R - R * 0.2) { b.mode = 'cup'; b.cupT = 0; ev(b, 'cup', sp); return; }
    if (sp >= CAP_V && !b.lip) {
      // too fast: it hops over the hole and goes on a little slower, pushed off line by how far off centre it was
      b.lip = true;
      const off = ((c.x - b.x) * -b.vz + (c.z - b.z) * b.vx) / Math.max(1e-6, sp);
      const a = -Math.sign(off) * 0.22 * Math.min(1, Math.abs(off) / CUP_R), ca = Math.cos(a), sa = Math.sin(a);
      const vx = (b.vx * ca - b.vz * sa) * 0.86, vz = (b.vx * sa + b.vz * ca) * 0.86;
      b.vx = vx; b.vz = vz;
      ev(b, 'lip', sp);
    }
  } else if (nd > CUP_R + 0.01) b.lip = false;
}

function stepAir(W, b, t, dt) {
  const oy = b.y;
  b.vy -= G * dt;
  b.x += b.vx * dt; b.y += b.vy * dt; b.z += b.vz * dt;
  collide(W, b, t);
  if (b.fall) {
    // fell inside a loop: it lands on the loop's floor and rolls out of the way in
    const r = b.fall;
    if (b.y - R <= r.floorY) {
      const e = r.entry, along = b.vx * e.dx + b.vz * e.dz;
      b.x = e.x - e.dx * 0.03; b.z = e.z - e.dz * 0.03; b.y = r.floorY + R; b.fall = null;
      ev(b, 'land', Math.abs(b.vy));
      toGround(W, b, e.dx * Math.min(0, along) * 0.4 - e.dx * 0.15, e.dz * Math.min(0, along) * 0.4 - e.dz * 0.15);
    }
    return;
  }
  // landing: the first surface (in build order, last first) the ball has come down through
  const P = W.pads;
  for (let i = P.length - 1; i >= 0; i--) {
    const p = P[i];
    if (b.x < p.minX || b.x > p.maxX || b.z < p.minZ || b.z > p.maxZ || !p.contains(b.x, b.z)) continue;
    const h = p.height(b.x, b.z);
    if (b.y - R > h || oy - R < h - 0.03) continue;
    if (p.mat === 'water') { setOut(b, 'splash'); return; }
    if (p.mat === 'oob') { setOut(b, 'oob'); return; }
    p.grad(b.x, b.z, GR);
    const l = Math.hypot(GR.x, 1, GR.z), nx = -GR.x / l, ny = 1 / l, nz = -GR.z / l;
    const vn = b.vx * nx + b.vy * ny + b.vz * nz;
    b.y = h + R;
    ev(b, 'land', -vn);
    if (vn < -0.9) {
      // a hard landing bounces a little
      const k = 1.3 * vn;
      b.vx -= k * nx; b.vy -= k * ny; b.vz -= k * nz;
      b.y += 0.0005;
    } else {
      b.vx = (b.vx - vn * nx) * 0.9; b.vz = (b.vz - vn * nz) * 0.9; b.vy = 0;
      b.mode = 'ground'; b.pad = p;
    }
    return;
  }
  if (b.y < W.killY) setOut(b, W.pits.length ? 'splash' : 'oob');
}

function stepCup(W, b, dt) {
  b.cupT += dt;
  const c = W.cup, k = Math.min(1, dt * 16);
  b.x += (c.x - b.x) * k; b.z += (c.z - b.z) * k;
  b.y = c.y + R - Math.min(1, b.cupT / 0.16) ** 2 * 0.05;
  b.vx = b.vz = b.vy = 0;
  if (b.cupT > 0.3) { b.mode = 'holed'; ev(b, 'holed'); }
}

export function step(W, b, t, dt = DT) {
  b.t += dt;
  switch (b.mode) {
    case 'ground': stepGround(W, b, t, dt); break;
    case 'air': stepAir(W, b, t, dt); break;
    case 'rail': stepRail(W, b, dt); break;
    case 'cup': stepCup(W, b, dt); break;
    default: break;
  }
  // a shot that would go on for ever (a ball circling in the funnel) is stopped
  if (b.t > 40 && (b.mode === 'ground' || b.mode === 'air')) { b.mode = 'rest'; b.vx = b.vy = b.vz = 0; }
}
export const moving = (b) => b.mode === 'ground' || b.mode === 'air' || b.mode === 'rail' || b.mode === 'cup';

// The aiming line: where a putt of this speed would roll, until it has bounced off maxHits things or gone maxLen
// metres, or leaves the ground. Returns points [x, y, z, ...] every few centimetres, plus how it ended.
export function preview(W, b0, heading, speed, t0, maxLen = 4, maxHits = 2) {
  const b = { ...b0, events: [] };
  strike(W, b, heading, speed);
  const pts = [b.x, b.y, b.z];
  let len = 0, lx = b.x, lz = b.z, hits = 0, t = t0;
  for (let i = 0; i < 6000 && b.mode === 'ground'; i++) {
    step(W, b, t, DT * 2); t += DT * 2;
    for (const e of b.events) if (e.k === 'wall' || e.k === 'bump' || e.k === 'mover' || e.k === 'post') hits++;
    b.events.length = 0;
    const d = Math.hypot(b.x - lx, b.z - lz);
    if (d > 0.04 || b.mode !== 'ground') { len += d; lx = b.x; lz = b.z; pts.push(b.x, b.y, b.z); }
    if (len > maxLen || hits >= maxHits) break;
  }
  return { pts, end: b.mode, hits };
}
// distance a putt at this speed rolls on flat carpet
export function flatRoll(speed) { const a = FRICTION.felt, k = 0.075; return speed / k - (a / (k * k)) * Math.log(1 + (k * speed) / a); }
// and the speed that rolls d metres
export function speedFor(d) { let lo = 0, hi = MAX_SPEED; for (let i = 0; i < 40; i++) { const m = (lo + hi) / 2; if (flatRoll(m) < d) lo = m; else hi = m; } return (lo + hi) / 2; }

export function inPoly(poly, x, z) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i][0], zi = poly[i][1], xj = poly[j][0], zj = poly[j][1];
    if ((zi > z) !== (zj > z) && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}
