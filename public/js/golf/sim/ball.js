// Golf ball physics: flight with drag, lift from spin (Magnus) and wind; bounces on turf that give way under a steep,
// fast landing (so a spinning wedge checks or spins back while a low runner skips on); rolling with the slopes;
// trees, the flagstick, the cup, water and out of bounds. simulate() plays a whole shot and returns its path, sampled
// for drawing, with what happened along the way.
import { S } from './course.js';
import { clamp } from './rng.js';

export const R = 0.02135, M = 0.04593, G = 9.81;
export const CUP = 0.054, PIN_H = 2.13, STICK = 0.0125;
const RHO = 1.204, AREA = Math.PI * R * R, KF = 0.5 * RHO * AREA / M;
const DEG = Math.PI / 180;

// Air: drag and lift coefficients against the spin ratio (r * spin / speed); tuned to tour launch-monitor averages
export const AIR = { cd0: 0.1683, cd1: 0.5324, cd2: -0.5, cdv: 0.4515, vref: 38.94, cl: 2.3595, clB: 4.9512, clMax: 0.45, decay: 0.0374 };

// How each surface takes a landing and a roll: e = bounce scale, mu = friction, crater = how much it gives under a
// steep fast landing, roll = rolling resistance (m/s^2), drag = extra slowing for a ball moving through long grass
export const SURF = [];
SURF[S.tee] = { e: 1.05, mu: 0.45, crater: 0.9, roll: 1.75, drag: 0 };
SURF[S.fairway] = { e: 1.05, mu: 0.45, crater: 0.92, roll: 1.75, drag: 0 };
SURF[S.firstcut] = { e: 0.92, mu: 0.5, crater: 1.05, roll: 2.6, drag: 0.15 };
SURF[S.rough] = { e: 0.7, mu: 0.62, crater: 1.35, roll: 4.6, drag: 0.6 };
SURF[S.deep] = { e: 0.45, mu: 0.75, crater: 1.7, roll: 8, drag: 1.6 };
SURF[S.sand] = { e: 0.18, mu: 0.85, crater: 2.6, roll: 11, drag: 3 };
SURF[S.green] = { e: 1, mu: 0.4, crater: 1.1, roll: 0.5, drag: 0 };
SURF[S.fringe] = { e: 0.95, mu: 0.45, crater: 1.05, roll: 1.25, drag: 0 };
SURF[S.water] = { e: 0, mu: 1, crater: 3, roll: 30, drag: 10 };
SURF[S.waste] = { e: 0.7, mu: 0.6, crater: 1.2, roll: 3.4, drag: 0.4 };

// Green speed: the stimpmeter's 1.83 m/s ball rolls `stimp` feet, so deceleration = 1.83^2 / (2 * stimp * 0.3048)
export const greenDecel = (stimp) => (1.83 * 1.83) / (2 * stimp * 0.3048);

// Wind at height h above the ground, for a wind of w10 m/s measured at 10 m
const windAt = (h) => Math.pow(clamp(h, 0.6, 60) / 10, 0.143);

// A launch: where the ball starts, its velocity and its spin (rad/s, as a vector)
export function launchVector(x, y, z, heading, speed, angle, spin, axisTilt) {
  // heading: direction of travel in the ground plane (0 = -z, + turns right); angle: launch angle in radians
  const dx = Math.sin(heading), dz = -Math.cos(heading);
  const c = Math.cos(angle), s = Math.sin(angle);
  const vx = dx * c * speed, vy = s * speed, vz = dz * c * speed;
  // backspin axis points to the golfer's right (d x up); tilting it down curves the ball right, up curves it left
  const rx = -dz, rz = dx;
  const ct = Math.cos(axisTilt), st = Math.sin(axisTilt);
  return { x, y, z, vx, vy, vz, wx: rx * ct * spin, wy: -st * spin, wz: rz * ct * spin };
}

// Play a shot out. H: the hole. L: launch. o: { wind: {x, z}, pin: {x, z}, flagIn, stimp, firm, rng, record, maxT, steer }
// steer (offline play only): changes made while the ball is in the air, [{ t, dTilt, dK }] in time order. From time t the
// spin's axis turns about the line of flight by dTilt (+ bends it right, - left) and the spin is scaled by dK
export function simulate(H, L, o = {}) {
  const wind = o.wind || { x: 0, z: 0 };
  const pin = o.pin || H.pins[0];
  const rnd = o.rng || Math.random;
  const firm = o.firm || 1;                          // > 1: firmer, faster ground
  const gDec = greenDecel(o.stimp || 11.5);
  const rec = o.record !== false;
  const pts = rec ? [] : null;
  const events = [];
  const maxT = o.maxT || 40;
  const pinY = H.height(pin.x, pin.z);

  let x = L.x, y = L.y, z = L.z, vx = L.vx, vy = L.vy, vz = L.vz, wx = L.wx || 0, wy = L.wy || 0, wz = L.wz || 0;
  let t = 0, mode = L.rolling ? 'roll' : 'fly';
  let carry = null, apex = y, landAngle = 0, bounces = 0, lastDry = { x, z };
  let result = null, inWater = null, flightT = 0;
  let nextRec = 0;
  const startX = x, startY = y, startZ = z;
  const nrm = { x: 0, y: 1, z: 0 };
  const push = () => { if (rec && t >= nextRec) { pts.push(t, x, y, z); nextRec = t + 1 / 30; } };
  const ev = (k, d = {}) => events.push({ k, t, x, y, z, ...d });
  push();

  const B = H.bounds;
  const surfAt = (px, pz) => H.surfFast(px, pz);

  // the air's push on the ball (per unit mass) for a given velocity relative to the air
  const accel = (rvx, rvy, rvz, out) => {
    const sp = Math.sqrt(rvx * rvx + rvy * rvy + rvz * rvz);
    if (sp < 0.05) { out[0] = 0; out[1] = -G; out[2] = 0; return; }
    const wm = Math.sqrt(wx * wx + wy * wy + wz * wz);
    const Sr = R * wm / sp;
    const cd = AIR.cd0 + AIR.cd1 * Sr + AIR.cd2 * Sr * Sr + (sp < AIR.vref ? AIR.cdv * (AIR.vref - sp) / AIR.vref : 0);
    const cl = Math.min(AIR.clMax, AIR.cl * Sr / (1 + AIR.clB * Sr));
    const kd = KF * cd * sp;
    out[0] = -kd * rvx; out[1] = -kd * rvy - G; out[2] = -kd * rvz;
    if (wm > 1e-6) {
      // lift along (spin x velocity), normalised by the spin's size: only the part of the spin across the path lifts
      const kl = KF * cl * sp / wm;
      out[0] += kl * (wy * rvz - wz * rvy);
      out[1] += kl * (wz * rvx - wx * rvz);
      out[2] += kl * (wx * rvy - wy * rvx);
    }
  };
  const a1 = [0, 0, 0], a2 = [0, 0, 0];

  // ---- the bounce: Penner's model of a ball landing on turf ----
  const check = clamp(L.check || 0, -1, 1);            // the spin the golfer asked for: how hard the ball grabs on landing
  const bounce = (surf, first) => {
    H.normal(x, z, nrm);
    const P = SURF[surf] || SURF[S.rough];
    const grab = first ? 1 + 0.07 * check : 1;
    let nx = nrm.x, ny = nrm.y, nz = nrm.z;
    const vn0 = vx * nx + vy * ny + vz * nz;
    if (vn0 >= 0) return false;
    const sp = Math.sqrt(vx * vx + vy * vy + vz * vz);
    const ti = Math.asin(clamp(-vn0 / sp, 0, 1));                 // landing angle above the ground
    // the turf gives way: the surface the ball meets tilts back toward it
    let tx = vx - vn0 * nx, ty = vy - vn0 * ny, tz = vz - vn0 * nz;
    const tl = Math.sqrt(tx * tx + ty * ty + tz * tz);
    if (tl > 1e-4) {
      tx /= tl; ty /= tl; tz /= tl;
      const tc = clamp(15.4 * DEG * (sp / 18.6) * (ti / (44.4 * DEG)) * P.crater * grab / firm, 0, 32 * DEG);
      const c = Math.cos(tc), s = Math.sin(tc);
      nx = nx * c - tx * s; ny = ny * c - ty * s; nz = nz * c - tz * s;
    }
    const vn = vx * nx + vy * ny + vz * nz;
    if (vn >= 0) return false;
    const an = -vn;
    let e = an < 20 ? 0.51 - 0.0375 * an + 0.000903 * an * an : 0.12;
    e = clamp(e * P.e * (firm > 1 ? 1 + (firm - 1) * 0.6 : 1), 0, 0.8);
    const Jn = (1 + e) * an;
    // the contact point's sliding velocity: v + spin x (-R n)
    let ux = vx - R * (wy * nz - wz * ny), uy = vy - R * (wz * nx - wx * nz), uz = vz - R * (wx * ny - wy * nx);
    const un = ux * nx + uy * ny + uz * nz;
    ux -= un * nx; uy -= un * ny; uz -= un * nz;
    const ul = Math.sqrt(ux * ux + uy * uy + uz * uz);
    vx += Jn * nx; vy += Jn * ny; vz += Jn * nz;
    if (ul > 1e-5) {
      const jt = Math.min(P.mu * Jn, (2 / 7) * ul);
      const hx = ux / ul, hy = uy / ul, hz = uz / ul;
      vx -= jt * hx; vy -= jt * hy; vz -= jt * hz;
      const k = 2.5 * jt / R;
      wx += k * (ny * hz - nz * hy); wy += k * (nz * hx - nx * hz); wz += k * (nx * hy - ny * hx);
    }
    return true;
  };

  // ---- the cup and the flagstick ----
  const cupCheck = (rolling) => {
    const dx = x - pin.x, dz = z - pin.z, d = Math.sqrt(dx * dx + dz * dz);
    if (d > CUP + 0.3) return false;
    const hs = Math.sqrt(vx * vx + vz * vz);
    if (o.flagIn && d < STICK + R && y < pinY + PIN_H) {
      // into the flagstick: soft enough and it drops, otherwise it bounces off
      if (hs < 2.2 && y < pinY + 0.25) { ev('flag'); return holed(); }
      const nx = dx / (d || 1), nz = dz / (d || 1), vn = vx * nx + vz * nz;
      if (vn < 0) { vx -= 1.55 * vn * nx; vz -= 1.55 * vn * nz; vx *= 0.75; vz *= 0.75; wx *= 0.3; wy *= 0.3; wz *= 0.3; ev('flag'); }
      return false;
    }
    if (d < CUP) {
      if (!rolling) {
        // flying in: a dunk if it comes down inside the cup, slow enough not to bounce straight out
        if (y - R < pinY + 0.02 && vy < 0) {
          const sp = Math.sqrt(vx * vx + vy * vy + vz * vz);
          if (d < CUP - R * 0.4 && sp < (o.flagIn ? 14 : 9)) return holed('dunk');
        }
        return false;
      }
      // rolling over the cup: it drops if it spends long enough over the hole to fall below the far lip
      const b = Math.abs((dx * vz - dz * vx) / (hs || 1));          // how far off centre it is travelling
      if (b >= CUP) return false;
      const chord = 2 * Math.sqrt(CUP * CUP - b * b);
      const tOver = chord / Math.max(hs, 1e-3);
      if (0.5 * G * tOver * tOver > R * 0.92 || hs < 0.35) return holed();
      // too quick: it catches the lip and is thrown off line, losing speed
      if (!lipped) {
        lipped = true;
        const side = Math.sign(dx * vz - dz * vx) || 1;
        const ang = side * (0.25 + 1.2 * (b / CUP)) * clamp(1.6 / hs, 0.2, 1);
        const c = Math.cos(ang), s = Math.sin(ang);
        const nvx = vx * c - vz * s, nvz = vx * s + vz * c;
        const keep = clamp(0.55 + 0.25 * (hs / 3), 0.55, 0.9);
        vx = nvx * keep; vz = nvz * keep;
        ev('lip');
      }
    }
    return false;
  };
  let lipped = false;
  const holed = (how = 'in') => {
    x = pin.x; z = pin.z; y = pinY - 0.08; vx = vy = vz = 0;
    ev('holed', { how });
    result = 'holed';
    return true;
  };

  // ---- trees ----
  const treeCheck = (dt) => {
    const list = H.treesNear(x, z);
    for (let i = 0; i < list.length; i++) {
      const tr = H.trees[list[i]];
      const dx = x - tr.x, dz = z - tr.z, hd2 = dx * dx + dz * dz;
      const reach = tr.r + 0.3;
      if (hd2 > reach * reach) continue;
      const ty = y - tr.y;
      if (ty < -0.2 || ty > tr.h + 0.3) continue;
      // trunk
      if (tr.tr > 0 && ty < Math.max(tr.cy, tr.h * 0.6) && hd2 < (tr.tr + R) * (tr.tr + R)) {
        const d = Math.sqrt(hd2) || 1, nx = dx / d, nz = dz / d, vn = vx * nx + vz * nz;
        if (vn < 0) {
          vx -= 1.45 * vn * nx; vz -= 1.45 * vn * nz; vx *= 0.7; vz *= 0.7; vy *= 0.8;
          x = tr.x + nx * (tr.tr + R + 0.01); z = tr.z + nz * (tr.tr + R + 0.01);
          wx *= 0.4; wy *= 0.4; wz *= 0.4;
          if (!tr.hit) ev('trunk');
          tr.hit = 1;
        }
        continue;
      }
      // leaves and branches
      const hv = Math.max(0.6, tr.h - tr.cy);
      const dy = ty - tr.cy;
      const q = hd2 / (tr.r * tr.r) + (dy * dy) / (hv * hv);
      if (q < 1) {
        const dens = Math.sqrt(1 - q) * (tr.type === 'palm' ? 0.55 : tr.type === 'birch' ? 0.75 : tr.type === 'gorse' ? 1.6 : 1);
        const sp = Math.sqrt(vx * vx + vy * vy + vz * vz);
        const k = Math.exp(-0.22 * dens * sp * dt);
        vx *= k; vy *= k; vz *= k;
        const ws = Math.exp(-0.6 * dens * sp * dt);
        wx *= ws; wy *= ws; wz *= ws;
        // knocked about by the branches
        const j = 0.5 * dens * sp * dt;
        vx += (rnd() - 0.5) * j * 2; vz += (rnd() - 0.5) * j * 2; vy += (rnd() - 0.6) * j * 2;
        if (!inTree) { ev('tree', { type: tr.type }); inTree = true; }
        return;
      }
    }
    inTree = false;
  };
  let inTree = false;

  // ===================== the main loop =====================
  let groundH = H.height(x, z);
  let rollTime = 0, still = 0;
  const steer = o.steer || null;
  let si = 0;
  while (!result && t < maxT) {
    if (mode === 'fly') {
      const dt = 1 / 240;
      while (steer && si < steer.length && steer[si].t <= t) {
        const c = steer[si++];
        if (c.dTilt) {
          // turn the spin about the line of flight (Rodrigues): the lift then pushes the ball sideways
          const sp = Math.sqrt(vx * vx + vy * vy + vz * vz) || 1, ux = vx / sp, uy = vy / sp, uz = vz / sp;
          const co = Math.cos(c.dTilt), sn = Math.sin(c.dTilt), dot = (ux * wx + uy * wy + uz * wz) * (1 - co);
          const cx = uy * wz - uz * wy, cy = uz * wx - ux * wz, cz = ux * wy - uy * wx;
          wx = wx * co + cx * sn + ux * dot; wy = wy * co + cy * sn + uy * dot; wz = wz * co + cz * sn + uz * dot;
        }
        if (c.dK && c.dK !== 1) { wx *= c.dK; wy *= c.dK; wz *= c.dK; }
      }
      const hAbove = y - groundH;
      const wk = windAt(hAbove);
      const wdx = wind.x * wk, wdz = wind.z * wk;
      // midpoint step
      accel(vx - wdx, vy, vz - wdz, a1);
      const mvx = vx + a1[0] * dt * 0.5, mvy = vy + a1[1] * dt * 0.5, mvz = vz + a1[2] * dt * 0.5;
      accel(mvx - wdx, mvy, mvz - wdz, a2);
      const px = x, py = y, pz = z;
      x += mvx * dt; y += mvy * dt; z += mvz * dt;
      vx += a2[0] * dt; vy += a2[1] * dt; vz += a2[2] * dt;
      const dec = Math.exp(-AIR.decay * dt);
      wx *= dec; wy *= dec; wz *= dec;
      t += dt;
      if (y > apex) apex = y;
      if (x < B.minX - 40 || x > B.maxX + 40 || z < B.minZ - 40 || z > B.maxZ + 40) { result = 'oob'; ev('gone'); break; }
      if (hAbove < 32 && H.trees.length) treeCheck(dt);
      if (Math.abs(x - pin.x) < 0.6 && Math.abs(z - pin.z) < 0.6) { if (cupCheck(false)) break; }
      groundH = H.height(x, z);
      if (y - R <= groundH) {
        // back on the ground: find where it touched down between the last two steps
        const before = py - R - H.height(px, pz), after = y - R - groundH;
        const f = before > 0 ? before / (before - after) : 0;
        x = px + (x - px) * f; y = py + (y - py) * f; z = pz + (z - pz) * f;
        groundH = H.height(x, z);
        y = groundH + R;
        const surf = surfAt(x, z) & 15;
        const sp = Math.sqrt(vx * vx + vy * vy + vz * vz);
        if (carry === null) {
          carry = Math.hypot(x - startX, z - startZ);
          flightT = t;
          landAngle = Math.atan2(-vy, Math.hypot(vx, vz));
          ev('land', { surf, speed: sp });
        } else ev('bounce', { surf, speed: sp });
        bounces++;
        if (surf === S.water || H.isWater(x, z) && surf !== S.green) {
          inWater = { x: lastDry.x, z: lastDry.z, ix: x, iz: z };
          ev('splash');
          result = 'water';
          y = H.waterLevel(x, z);
          break;
        }
        lastDry = { x, z };
        if (bounces === 1 && check) { const k = 1 + 0.1 * check; wx *= k; wy *= k; wz *= k; }
        bounce(surf, bounces === 1);
        if (surf === S.sand && carry !== null && bounces === 1) ev('sand');
        H.normal(x, z, nrm);
        const vn = vx * nrm.x + vy * nrm.y + vz * nrm.z;
        if (vn < 0.45 || bounces > 14) {
          // too little bounce left: it rolls from here, along the ground
          vx -= vn * nrm.x; vy -= vn * nrm.y; vz -= vn * nrm.z;
          mode = 'roll';
        } else y += 0.002;
      }
      push();
    } else {
      // ---- rolling ----
      const dt = 1 / 240;
      const sf = surfAt(x, z);
      const surf = sf & 15;
      if (surf === S.water) {
        inWater = { x: lastDry.x, z: lastDry.z, ix: x, iz: z };
        ev('splash'); result = 'water'; y = H.waterLevel(x, z); break;
      }
      lastDry = { x, z };
      H.normal(x, z, nrm);
      const P = SURF[surf] || SURF[S.rough];
      let dec = (surf === S.green ? gDec : P.roll) / (surf === S.green || surf === S.fringe ? 1 : Math.sqrt(firm)) * nrm.y;
      // tangential pull of gravity on a rolling ball (5/7 of it: some goes into spinning the ball faster)
      const k = (5 / 7) * G;
      const gx = k * nrm.y * nrm.x, gy = k * (nrm.y * nrm.y - 1), gz = k * nrm.y * nrm.z;
      const gt = Math.sqrt(gx * gx + gy * gy + gz * gz);
      let sp = Math.sqrt(vx * vx + vy * vy + vz * vz);
      // long grass grabs a fast ball
      if (P.drag && sp > 0.5) dec += P.drag * sp;
      if (sp < 0.015) {
        if (gt <= dec * 1.02) { still += dt; if (still > 0.05) { result = 'rest'; break; } }
        else { vx += gx * dt; vy += gy * dt; vz += gz * dt; still = 0; }
      } else {
        still = 0;
        const ivx = vx / sp, ivy = vy / sp, ivz = vz / sp;
        vx += (gx - dec * ivx) * dt; vy += (gy - dec * ivy) * dt; vz += (gz - dec * ivz) * dt;
        // friction cannot push the ball backward: if it turned round and gravity alone can't move it, it stops
        if (vx * ivx + vy * ivy + vz * ivz < 0 && gt <= dec) { vx = vy = vz = 0; }
      }
      const px = x, pz = z;
      x += vx * dt; z += vz * dt;
      t += dt; rollTime += dt;
      const nh = H.height(x, z);
      // a fast ball over a crest leaves the ground
      const freeY = y + vy * dt - 0.5 * G * dt * dt;
      if (freeY > nh + R + 0.03 && sp > 3) { y = freeY; mode = 'fly'; groundH = nh; push(); continue; }
      y = nh + R;
      // keep the velocity along the new ground
      H.normal(x, z, nrm);
      const vn = vx * nrm.x + vy * nrm.y + vz * nrm.z;
      const s0 = Math.sqrt(vx * vx + vy * vy + vz * vz);
      vx -= vn * nrm.x; vy -= vn * nrm.y; vz -= vn * nrm.z;
      const s1 = Math.sqrt(vx * vx + vy * vy + vz * vz);
      if (s1 > 1e-6) { const kk = s0 / s1; vx *= kk; vy *= kk; vz *= kk; }
      // the spin rolls with the ball (for drawing only)
      wx = vz / R; wy = 0; wz = -vx / R;
      if (Math.abs(x - pin.x) < 0.5 && Math.abs(z - pin.z) < 0.5) { if (cupCheck(true)) break; }
      if (x < B.minX + 2 || x > B.maxX - 2 || z < B.minZ + 2 || z > B.maxZ - 2) { result = 'oob'; break; }
      // into a tree's trunk or a bush
      if (H.trees.length) {
        const list = H.treesNear(x, z);
        for (let i = 0; i < list.length; i++) {
          const tr = H.trees[list[i]];
          const dx = x - tr.x, dz = z - tr.z, d2 = dx * dx + dz * dz;
          if (tr.type === 'gorse') { if (d2 < tr.r * tr.r * 0.7) { vx *= 0.9; vz *= 0.9; vy *= 0.9; } continue; }
          if (tr.tr > 0 && d2 < (tr.tr + R) * (tr.tr + R)) {
            const d = Math.sqrt(d2) || 1, nx = dx / d, nz = dz / d, vn2 = vx * nx + vz * nz;
            if (vn2 < 0) { vx -= 1.4 * vn2 * nx; vz -= 1.4 * vn2 * nz; x = px; z = pz; }
          }
        }
      }
      push();
    }
  }
  if (!result) result = 'rest';
  if (rec && (pts.length < 4 || pts[pts.length - 4] !== t)) pts.push(t, x, y, z);
  const restSurf = result === 'holed' ? S.green : result === 'water' ? S.water : H.field(x, z).surf;
  const oob = result === 'oob' || (result === 'rest' && H.field(x, z).oob);
  if (carry === null) { carry = Math.hypot(x - startX, z - startZ); flightT = t; }
  ev('end', { surf: restSurf });
  return {
    pts: rec ? Float32Array.from(pts) : null, events,
    end: { x, y, z }, surf: restSurf, result: oob ? 'oob' : result,
    holed: result === 'holed', water: inWater, oob,
    carry, total: Math.hypot(x - startX, z - startZ), apex: apex - startY, flightT, landAngle, time: t,
  };
}

// Where a ball dropped from the water goes: back along its line of entry, to the first dry ground, no nearer the hole
export function waterDrop(H, w, from, pin) {
  const ex = w.ix - w.x, ez = w.iz - w.z;
  let dx = from.x - w.ix, dz = from.z - w.iz;
  const dl = Math.hypot(dx, dz) || 1;
  dx /= dl; dz /= dl;
  const dPin = Math.hypot(w.ix - pin.x, w.iz - pin.z);
  // walk back from the entry point toward where the shot was played until the ground is dry, then a club length more
  for (let s = 0; s < 260; s += 0.5) {
    const px = w.ix + dx * s, pz = w.iz + dz * s;
    if (H.isWater(px, pz)) continue;
    const f = H.field(px, pz);
    if (f.surf === S.water) continue;
    const qx = px + dx * 1.2, qz = pz + dz * 1.2;
    const g = H.field(qx, qz);
    if (g.surf !== S.water && !g.oob && Math.hypot(qx - pin.x, qz - pin.z) >= dPin - 0.5) return { x: qx, z: qz };
    // never on the green itself (an island green: a ball over the back walks back across it to the near shore)
    if (!f.oob && f.surf !== S.green && f.surf !== S.fringe) return { x: px, z: pz };
  }
  void ex; void ez;
  return { x: from.x, z: from.z };
}
