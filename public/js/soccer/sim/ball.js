// The ball: flight with drag and spin (curl and dip), bounces, rolling on grass, the goal frame and the nets.
import { P, ROLL_A, ROLL_B } from './core.js';

const R = P.BALL_R;
const DRAG = 0.0125;        // air drag (per metre): a 30 m/s shot loses about a third of its speed over 25 m
const MAGNUS = 0.0042;      // how much spin bends the flight
export const BOARD_X = P.HALF_L + 5.5, BOARD_Z = P.HALF_W + 4.5, BOARD_H = 0.95;   // where the advertising boards stand
const POSTS = [];            // [x, z] of every post
for (const s of [-1, 1]) for (const zz of [-1, 1]) POSTS.push([s * P.HALF_L, zz * P.GOAL_HALF]);

export class Ball {
  constructor() {
    this.pos = { x: 0, y: R, z: 0 };
    this.vel = { x: 0, y: 0, z: 0 };
    this.w = { x: 0, y: 0, z: 0 };      // spin (rad/s)
    this.owner = null;                   // the player dribbling it (its position is then set by the match)
    this.held = null;                    // a goalkeeper holding it in his hands
    this.rot = { x: 0, y: 0, z: 0, w: 1 };   // how the ball is turned (for drawing it), integrated from the spin
    this.events = [];                    // what it hit this step: posts, crossbar, net, ground bounces
  }
  get speed() { return Math.hypot(this.vel.x, this.vel.y, this.vel.z); }
  get hspeed() { return Math.hypot(this.vel.x, this.vel.z); }
  get airborne() { return this.pos.y > R + 0.02 || this.vel.y > 0.3; }
  place(x, z, y = R) {
    this.pos.x = x; this.pos.y = y; this.pos.z = z;
    this.vel.x = this.vel.y = this.vel.z = 0;
    this.w.x = this.w.y = this.w.z = 0;
    this.owner = null; this.held = null;
  }
  kick(vx, vy, vz, spin = null) {
    this.owner = null; this.held = null;
    this.vel.x = vx; this.vel.y = vy; this.vel.z = vz;
    if (spin) { this.w.x = spin.x || 0; this.w.y = spin.y || 0; this.w.z = spin.z || 0; }
    else { this.w.x = 0; this.w.y = 0; this.w.z = 0; }
  }

  step(dt) {
    this.events.length = 0;
    if (this.owner || this.held) { this.spinVisual(dt); return; }
    const p = this.pos, v = this.vel, w = this.w;
    const grounded = p.y <= R + 0.005 && Math.abs(v.y) < 0.6;
    if (!grounded) {
      const sp = Math.hypot(v.x, v.y, v.z);
      // drag, gravity and the Magnus force (spin x velocity)
      const k = DRAG * sp;
      v.x += (-k * v.x + MAGNUS * (w.y * v.z - w.z * v.y)) * dt;
      v.y += (-k * v.y + MAGNUS * (w.z * v.x - w.x * v.z) - P.G) * dt;
      v.z += (-k * v.z + MAGNUS * (w.x * v.y - w.y * v.x)) * dt;
      const decay = Math.exp(-0.35 * dt);
      w.x *= decay; w.y *= decay; w.z *= decay;
    } else {
      // rolling: grass friction, and the spin becomes plain rolling
      v.y = 0; p.y = R;
      const hs = Math.hypot(v.x, v.z);
      if (hs > 0) {
        const dv = (ROLL_A + ROLL_B * hs) * dt;
        const ns = Math.max(0, hs - dv);
        // a little left-over side spin still swings a rolling ball, fading fast
        if (Math.abs(w.y) > 0.5 && ns > 1) {
          const a = -w.y * 0.0012 * dt * 60;
          const c = Math.cos(a), s = Math.sin(a);
          const nx = v.x * c - v.z * s, nz = v.x * s + v.z * c;
          v.x = nx; v.z = nz;
        }
        w.y *= Math.exp(-3 * dt);
        if (ns < 0.04) { v.x = 0; v.z = 0; } else { v.x *= ns / hs; v.z *= ns / hs; }
      }
      w.x = v.z / R; w.z = -v.x / R;
    }
    const ox = p.x, oy = p.y, oz = p.z;
    p.x += v.x * dt; p.y += v.y * dt; p.z += v.z * dt;
    // bounce off the grass
    if (p.y < R) {
      p.y = R;
      if (v.y < -0.6) {
        const e = v.y < -8 ? 0.5 : 0.58;
        v.y = -v.y * e;
        // the grass grips the ball: it loses some speed and topspin kicks it on, backspin checks it
        const grip = 0.86;
        v.x = v.x * grip + (-w.z * R - v.x) * 0.08;   // (-w.z * R, w.x * R): how fast the spin rolls the ball along
        v.z = v.z * grip + (w.x * R - v.z) * 0.08;
        w.y *= 0.6;
        if (v.y < 0.6) v.y = 0;
        this.events.push({ k: 'bounce', s: -v.y });
      } else v.y = 0;
    }
    this.frame(ox, oy, oz);
    this.boards();
    this.spinVisual(dt);
  }

  // The advertising boards round the pitch: a low ball bounces back off them; one over them stops in the crowd
  boards() {
    const p = this.pos, v = this.vel;
    for (const [k, lim] of [['x', BOARD_X], ['z', BOARD_Z]]) {
      const a = Math.abs(p[k]);
      if (a < lim - R) continue;
      const s = Math.sign(p[k]);
      if (p.y < BOARD_H) {
        p[k] = s * (lim - R);
        if (s * v[k] > 0) { this.events.push({ k: 'board', s: Math.abs(v[k]) }); v[k] *= -0.3; const o = k === 'x' ? 'z' : 'x'; v[o] *= 0.6; v.y *= 0.5; }
      } else if (a > lim + 2.5) {
        p[k] = s * (lim + 2.5);
        v.x = 0; v.z = 0; if (v.y > 0) v.y = 0;
      }
    }
  }

  // The goal frame (two posts and a crossbar at each end) and the nets
  frame(ox, oy, oz) {
    const p = this.pos, v = this.vel;
    if (Math.abs(p.x) < P.HALF_L - 1.5) return;
    const side = Math.sign(p.x);
    const gx = side * P.HALF_L;
    const RR = R + P.POST_R;
    // posts: vertical cylinders
    for (const [px, pz] of POSTS) {
      if (Math.sign(px) !== side || p.y > P.GOAL_H + RR) continue;
      const dx = p.x - px, dz = p.z - pz, d = Math.hypot(dx, dz);
      if (d < RR && d > 1e-6) {
        const nx = dx / d, nz = dz / d;
        p.x = px + nx * RR; p.z = pz + nz * RR;
        const vn = v.x * nx + v.z * nz;
        if (vn < 0) { v.x -= 1.72 * vn * nx; v.z -= 1.72 * vn * nz; this.w.y *= -0.4; this.events.push({ k: 'post', s: -vn }); }
      }
    }
    // crossbar: horizontal cylinder along z at the top of the goal
    if (Math.abs(p.z) < P.GOAL_HALF + RR) {
      const dx = p.x - gx, dy = p.y - P.GOAL_H, d = Math.hypot(dx, dy);
      if (d < RR && d > 1e-6) {
        const nx = dx / d, ny = dy / d;
        p.x = gx + nx * RR; p.y = P.GOAL_H + ny * RR;
        const vn = v.x * nx + v.y * ny;
        if (vn < 0) { v.x -= 1.7 * vn * nx; v.y -= 1.7 * vn * ny; this.events.push({ k: 'bar', s: -vn }); }
      }
    }
    // the nets: the ball is inside the goal (behind the line, between the posts, under the bar)
    const behind = side * p.x > P.HALF_L;
    if (!behind) return;
    const depth = side * p.x - P.HALF_L;
    const wasIn = Math.abs(oz) < P.GOAL_HALF && oy < P.GOAL_H && side * ox > P.HALF_L - R;
    const inside = Math.abs(p.z) < P.GOAL_HALF && p.y < P.GOAL_H;
    const net = (nx, nz) => { this.events.push({ k: 'net', x: p.x, y: p.y, z: p.z, s: Math.hypot(v.x, v.y, v.z), nx, nz }); };
    if (wasIn || inside) {
      // back of the net
      if (depth > P.GOAL_D - R) { p.x = side * (P.HALF_L + P.GOAL_D - R); if (side * v.x > 0) { net(side, 0); v.x *= -0.08; v.z *= 0.35; v.y *= 0.3; this.w.x = this.w.y = this.w.z = 0; } }
      // side nets
      if (Math.abs(p.z) > P.GOAL_HALF - R) { const s = Math.sign(p.z); p.z = s * (P.GOAL_HALF - R); if (s * v.z > 0) { net(0, s); v.z *= -0.1; v.x *= 0.4; v.y *= 0.4; } }
      // the roof of the net
      if (p.y > P.GOAL_H - R) { p.y = P.GOAL_H - R; if (v.y > 0) { net(0, 0); v.y *= -0.1; v.x *= 0.5; v.z *= 0.5; } }
    } else if (depth < P.GOAL_D + R && Math.abs(p.z) < P.GOAL_HALF + R && p.y < P.GOAL_H + R) {
      // hitting the outside of the side netting or dropping onto the roof
      if (p.y > P.GOAL_H - 0.05 && oy >= P.GOAL_H) { p.y = P.GOAL_H + R; if (v.y < 0) { v.y *= -0.15; v.x *= 0.5; v.z *= 0.5; net(0, 0); } }
      else if (Math.abs(oz) >= P.GOAL_HALF) { const s = Math.sign(p.z); p.z = s * (P.GOAL_HALF + R); if (s * v.z < 0) { v.z *= -0.12; v.x *= 0.4; net(0, -s); } }
    }
  }

  // Turn the drawn ball by its spin
  spinVisual(dt) {
    const w = this.w;
    const a = Math.hypot(w.x, w.y, w.z) * dt;
    if (a < 1e-6) return;
    const s = Math.sin(a / 2) / (Math.hypot(w.x, w.y, w.z) || 1), c = Math.cos(a / 2);
    const qx = w.x * s, qy = w.y * s, qz = w.z * s, qw = c;
    const r = this.rot;
    const x = qw * r.x + qx * r.w + qy * r.z - qz * r.y;
    const y = qw * r.y - qx * r.z + qy * r.w + qz * r.x;
    const z = qw * r.z + qx * r.y - qy * r.x + qz * r.w;
    const ww = qw * r.w - qx * r.x - qy * r.y - qz * r.z;
    const n = Math.hypot(x, y, z, ww) || 1;
    r.x = x / n; r.y = y / n; r.z = z / n; r.w = ww / n;
  }
}

// Simulate a free ball forward (no players) to see where it goes: used to aim lofted kicks and to read shots
const tmp = new Ball();
export function simulate(pos, vel, w, seconds, each, dt = 1 / 60) {
  tmp.pos.x = pos.x; tmp.pos.y = pos.y; tmp.pos.z = pos.z;
  tmp.vel.x = vel.x; tmp.vel.y = vel.y; tmp.vel.z = vel.z;
  tmp.w.x = w ? w.x : 0; tmp.w.y = w ? w.y : 0; tmp.w.z = w ? w.z : 0;
  tmp.owner = null; tmp.held = null;
  const n = Math.ceil(seconds / dt);
  for (let i = 1; i <= n; i++) {
    tmp.step(dt);
    if (each && each(tmp.pos, i * dt, tmp.vel) === false) break;
  }
  return tmp;
}
