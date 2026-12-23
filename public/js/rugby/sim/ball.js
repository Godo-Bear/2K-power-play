// The rugby ball: carried, passed with a spiral, kicked end over end, and bouncing the way an oval ball does (never
// quite where you expect). Also the flight sums the computer players use to read where a kick will come down.
import { P, clamp } from './core.js';

const R = P.BALL_R;
export const DRAG = 0.0105;          // air drag: a -= DRAG * |v| * v (a spiral flies a little cleaner)

export class Ball {
  constructor() {
    this.pos = { x: 0, y: R, z: 0 };
    this.vel = { x: 0, y: 0, z: 0 };
    this.holder = null;             // the player carrying it
    this.state = 'dead';            // 'held' | 'air' | 'loose' | 'dead' | 'set' (placed: at a ruck, scrum or kicking tee)
    this.spin = 0;                  // radians a second about its spinning axis
    this.mode = 'tumble';           // 'spiral' (a pass or a torpedo kick), 'tumble' (end over end), 'roll'
    this.ang = 0;                   // how far it has turned about that axis
    this.yaw = 0;                   // the way its long axis points (along the flight)
    this.bounces = 0;
    this.lastTouch = null;          // the last player to touch it
    this.from = null;               // where it was last passed or kicked from, and how: { k: 'pass'|'kick', p, x, z, t, ... }
  }
  get speed() { return Math.hypot(this.vel.x, this.vel.z); }
  hold(p) {
    this.holder = p; this.state = 'held'; this.lastTouch = p;
    this.vel.x = this.vel.y = this.vel.z = 0; this.spin = 0; this.bounces = 0;
  }
  place(x, z, y = R) {
    this.holder = null; this.state = 'set';
    this.pos.x = x; this.pos.y = y; this.pos.z = z;
    this.vel.x = this.vel.y = this.vel.z = 0; this.spin = 0; this.mode = 'roll';
  }
  launch(vx, vy, vz, mode, spin) {
    this.holder = null; this.state = 'air';
    this.vel.x = vx; this.vel.y = vy; this.vel.z = vz;
    this.mode = mode; this.spin = spin; this.bounces = 0;
    this.yaw = Math.atan2(vx, vz);
  }
  // one step of flight, bounce or roll; r is the match's random generator. Returns 'bounce' when it hits the ground.
  step(dt, r) {
    if (this.state !== 'air' && this.state !== 'loose') return null;
    const v = this.vel, p = this.pos;
    let ev = null;
    if (this.state === 'air') {
      const sp = Math.hypot(v.x, v.y, v.z);
      const k = DRAG * (this.mode === 'spiral' ? 0.75 : 1) * sp;
      v.x -= v.x * k * dt; v.y -= v.y * k * dt; v.z -= v.z * k * dt;
      v.y -= P.G * dt;
      p.x += v.x * dt; p.y += v.y * dt; p.z += v.z * dt;
      this.ang += this.spin * dt;
      if (p.y <= R && v.y < 0) {
        p.y = R;
        ev = 'bounce';
        this.bounces++;
        this.bounce(r);
      }
    } else {
      // rolling and skidding: an oval ball wobbles and stops quickly
      const sp = Math.hypot(v.x, v.z);
      if (sp > 0.01) {
        const dec = Math.min(sp, (2.6 + 0.35 * sp) * dt);
        v.x -= (v.x / sp) * dec; v.z -= (v.z / sp) * dec;
        // the wobble: its line drifts
        if (r() < dt * 3) { const a = (r() - 0.5) * 0.5, c = Math.cos(a), s = Math.sin(a); const x = v.x * c - v.z * s; v.z = v.x * s + v.z * c; v.x = x; }
      } else { v.x = v.z = 0; }
      p.x += v.x * dt; p.z += v.z * dt; p.y = R;
      this.ang += sp * 4 * dt;
      this.yaw += (r() - 0.5) * dt * 2;
    }
    return ev;
  }
  // an oval ball off the ground: the height it comes up and the way it goes off depend on how the point lands
  bounce(r) {
    const v = this.vel;
    const tumble = this.mode === 'tumble';
    const sit = r() < (tumble ? 0.18 : 0.08);              // sits up high
    const skid = !sit && r() < 0.22;                        // skids on low and fast
    let e = sit ? 0.62 + r() * 0.15 : skid ? 0.18 : 0.32 + r() * 0.3;
    let keep = sit ? 0.35 + r() * 0.2 : skid ? 0.85 : 0.55 + r() * 0.3;
    const spread = tumble ? 0.55 : 0.3;
    const a = (r() - 0.5) * 2 * spread * (sit ? 1.4 : 1);
    const c = Math.cos(a), s = Math.sin(a);
    const x = v.x * c - v.z * s, z = v.x * s + v.z * c;
    v.x = x * keep; v.z = z * keep;
    v.y = -v.y * e;
    if (v.y < 1.1) { v.y = 0; this.state = 'loose'; this.mode = 'roll'; }
    else { this.mode = 'tumble'; this.spin = (r() - 0.5) * 30; }
  }
}

// Where a ball in flight first comes down: { x, z, t, y0 }. Drag included; no bounce.
export function landing(pos, vel, mode = 'tumble', toY = R) {
  let x = pos.x, y = pos.y, z = pos.z, vx = vel.x, vy = vel.y, vz = vel.z, t = 0;
  const dt = 1 / 60;
  const kk = DRAG * (mode === 'spiral' ? 0.75 : 1);
  for (let i = 0; i < 900; i++) {
    const sp = Math.hypot(vx, vy, vz), k = kk * sp;
    vx -= vx * k * dt; vy -= vy * k * dt; vz -= vz * k * dt; vy -= P.G * dt;
    x += vx * dt; y += vy * dt; z += vz * dt; t += dt;
    if (y <= toY && vy < 0) break;
  }
  return { x, z, t };
}
// Where it is at time t of its flight
export function flightAt(pos, vel, t, mode = 'tumble') {
  let x = pos.x, y = pos.y, z = pos.z, vx = vel.x, vy = vel.y, vz = vel.z;
  const dt = 1 / 60;
  const kk = DRAG * (mode === 'spiral' ? 0.75 : 1);
  const n = Math.max(0, Math.round(t / dt));
  for (let i = 0; i < n; i++) {
    const sp = Math.hypot(vx, vy, vz), k = kk * sp;
    vx -= vx * k * dt; vy -= vy * k * dt; vz -= vz * k * dt; vy -= P.G * dt;
    x += vx * dt; y += vy * dt; z += vz * dt;
  }
  return { x, y, z };
}
// The launch velocity that carries a ball from `from` (height y0) to land at (tx, tz) with an elevation of `elev`
// radians: solved with drag by a few corrections of the speed
export function kickVelocity(from, y0, tx, tz, elev, mode = 'tumble') {
  const dx = tx - from.x, dz = tz - from.z, d = Math.max(0.5, Math.hypot(dx, dz));
  const ux = dx / d, uz = dz / d;
  const ce = Math.cos(elev), se = Math.sin(elev);
  // without drag: d = v^2 sin(2e)/g (from ground level), a start
  let v = Math.sqrt((d * P.G) / Math.max(0.1, Math.sin(2 * elev)));
  for (let k = 0; k < 6; k++) {
    const l = landing({ x: from.x, y: y0, z: from.z }, { x: ux * v * ce, y: v * se, z: uz * v * ce }, mode);
    const got = Math.hypot(l.x - from.x, l.z - from.z);
    if (Math.abs(got - d) < 0.3) break;
    v *= clamp(Math.sqrt(d / Math.max(0.5, got)), 0.7, 1.4);
  }
  return { x: ux * v * ce, y: v * se, z: uz * v * ce, v };
}
