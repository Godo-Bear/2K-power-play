// A rugby player on the pitch: how fast they run and turn, their stamina, and what they are doing (a pass, a tackle, a ruck,
// a scrum...). The 3D view reads ACT to pick the animation.
import { clamp, hyp, R } from './core.js';

export const ACT = {
  none: 0, pass: 1, catch: 2, kick: 3, tackle: 4, tackled: 5, dive: 6, ruck: 7, scrum: 8, lineout: 9, maul: 10, fend: 11,
  step: 12, trydive: 13, celebrate: 14, ground: 15, pickup: 16, place: 17, getup: 18, dejected: 19, jackal: 20, feed: 21,
  throwin: 22, jump: 23, lift: 24, tap: 25, hold: 26, miss: 27, receive: 28,
};
export const ACT_NAME = Object.fromEntries(Object.entries(ACT).map(([k, v]) => [v, k]));
// kick kinds (the aux number of a kick)
export const KICK = { punt: 0, bomb: 1, grubber: 2, chip: 3, box: 4, drop: 5, place: 6, touch: 7, kickoff: 8, cross: 9 };
// seconds from the start of a kick to the boot meeting the ball, and of a pass to the ball leaving the hands
export const CONTACT = { kick: 0.32, place: 0.62, drop: 0.36, pass: 0.16, offload: 0.08 };

export class RPlayer {
  constructor(d, team, num) {
    this.d = d;                      // the player's record (name, ratings, look)
    this.team = team;
    this.num = num;                  // shirt number, 1-15 (16-23 off the bench)
    this.slot = num - 1;             // 0-14: the position played
    this.fwd = num <= 8;
    this.idx = 0;                    // index among the 30 (set by the match)
    this.pos = { x: 0, z: 0 };
    this.vel = { x: 0, z: 0 };
    this.facing = 0;                 // 0 = +z, PI/2 = +x
    this.y = 0; this.vy = 0;         // a lineout jump
    this.want = { x: 0, z: 0 };      // where they are trying to run (unit vector) ...
    this.wantSp = 0;                 // ... and how fast
    this.target = null;              // a spot the computer is running them to
    this.sprint = false;
    this.face = null;                // an angle to face while standing
    this.act = null;                 // what they are doing: { k, t, ... }
    this.lock = 0;                   // seconds before they can move again (on the ground, getting up)
    this.down = 0;                   // seconds left on the ground
    this.stamina = 1;
    this.off = false;                // in the sin bin, sent off, or not on the pitch
    this.binUntil = 0;
    this.human = -1;                 // which human slot controls them (-1: the computer)
    this.offside = false;            // in front of the ball (after a kick) or of a breakdown's offside line
    this.bound = null;               // the ruck, maul, scrum or lineout they are part of
    this.step = null;                // a sidestep in progress { dir, t }
    this.fendT = 0;                  // a hand-off ready for a tackler (seconds)
    this.ai = { t: 0, decideT: 0, plan: null };
    this.st = { carries: 0, metres: 0, tackles: 0, missed: 0, passes: 0, tries: 0, kicks: 0, breaks: 0, offloads: 0, turnovers: 0, pens: 0, points: 0, mins: 0, rating: 6 };
    this.derive();
  }
  derive() {
    const a = this.d.att;
    this.top = 6.9 + 2.8 * (a.spd / 99);                  // flat out, m/s
    this.accel = 4.4 + 3.2 * (a.spd / 99) - (this.d.weight > 110 ? 0.6 : 0);
    this.agile = 0.55 + 0.45 * ((a.agi + a.spd) / 198);
    this.mass = this.d.weight || 95;
  }
  r(k) { return R(this, k); }
  get hasBall() { return !!(this.team && this.team.match.ball.holder === this); }
  get speed() { return hyp(this.vel.x, this.vel.z); }
  get busy() { return this.lock > 0 || this.down > 0 || !!(this.act && this.act.busy) || !!this.bound; }
  get free() { return !this.off && !this.busy; }
  start(k, extra = {}) { this.act = { k, t: 0, busy: true, ...extra }; return this.act; }
  stop() { this.act = null; }
  // forward and sideways in the team's attacking direction
  a() { return this.pos.x * this.team.dir; }
  tick(dt) {
    if (this.act) this.act.t += dt;
    if (this.lock > 0) this.lock = Math.max(0, this.lock - dt);
    if (this.down > 0) {
      this.down = Math.max(0, this.down - dt);
      if (this.down === 0 && this.act && (this.act.k === 4 || this.act.k === 5 || this.act.k === 6 || this.act.k === 15 || this.act.k === 27)) { this.start(18, { dur: 0.5 }); this.lock = Math.max(this.lock, 0.5); }
    }
    if (this.act && this.act.dur && this.act.t >= this.act.dur) this.act = null;
    if (this.fendT > 0) this.fendT -= dt;
    // a jump for a high ball
    if (this.jumping) {
      this.y += this.vy * dt; this.vy -= 9.81 * dt;
      if (this.y <= 0) { this.y = 0; this.vy = 0; this.jumping = false; }
    }
    // stamina: sprinting tires, standing recovers (a slow fade over a match)
    const sp = this.speed;
    this.stamina = clamp(this.stamina + dt * (sp > 6 ? -0.006 : sp > 3 ? -0.0012 : 0.003), 0.45, 1);
  }
}
