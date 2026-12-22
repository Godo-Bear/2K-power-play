// A footballer on the pitch: how fast he runs and turns, his stamina, what he is doing (a kick, a tackle, a dive...).
import { clamp, hyp, wrapA } from './core.js';

// What a player can be doing. The 3D view reads these codes to pick his animation.
export const ACT = {
  none: 0, pass: 1, through: 2, lob: 3, cross: 4, shot: 5, finesse: 6, chip: 7, clear: 8, tackle: 9, slide: 10, header: 11,
  trap: 12, dive: 13, catch: 14, gkthrow: 15, gkkick: 16, throwin: 17, fall: 18, stumble: 19, celebrate: 20, skill: 21,
  jump: 22, hold: 23, penalty: 24, shield: 25, block: 26, save: 27, volley: 28, dejected: 29, walkoff: 30, punch: 31,
};
export const ACT_NAME = Object.fromEntries(Object.entries(ACT).map(([k, v]) => [v, k]));
// Seconds from the start of a kick to the foot meeting the ball
export const CONTACT = { pass: 0.13, through: 0.15, lob: 0.22, cross: 0.24, shot: 0.26, finesse: 0.27, chip: 0.24, clear: 0.2, volley: 0.12, gkkick: 0.42, gkthrow: 0.36, throwin: 0.5, penalty: 0.55 };

export class MPlayer {
  constructor(d, team, slot, role) {
    this.d = d;                      // the player's record (name, ratings, look)
    this.team = team;
    this.slot = slot;                // formation slot
    this.role = role;                // the position he plays in this formation
    this.isGK = role === 'GK';
    this.idx = 0;                    // index among the 22 (set by the match)
    this.pos = { x: 0, z: 0 };
    this.vel = { x: 0, z: 0 };
    this.facing = 0;                 // 0 = +z, PI/2 = +x
    this.y = 0; this.vy = 0;         // jumps
    this.want = { x: 0, z: 0 };      // where he is trying to run (unit vector) ...
    this.wantSp = 0;                 // ... and how fast
    this.sprint = false;
    this.face = null;                // an angle to face (standing, jockeying, waiting for a pass)
    this.act = null;                 // what he is doing: { k, t, ... }
    this.lock = 0;                   // seconds before he can do anything again (getting up, a stumble)
    this.stamina = 1;
    this.yellow = 0;
    this.off = false;                // sent off (or, in practice, not used)
    this.human = -1;                 // which human slot controls him (-1: the computer)
    this.jockey = false; this.shield = false;
    this.touchPh = 0;                // the dribbling touch cycle
    this.ai = { t: Math.random() * 0.2, target: { x: 0, z: 0 }, run: null, mark: null, decideT: 0 };
    this.st = { goals: 0, assists: 0, shots: 0, sot: 0, passes: 0, passOk: 0, keyPasses: 0, tackles: 0, tackleOk: 0, inter: 0, saves: 0, fouls: 0, dribbles: 0, conceded: 0, mins: 0, touches: 0, rating: 6 };
    this.derive();
  }
  // Physical numbers from the ratings
  derive() {
    const a = this.d.att || { pac: 60, dri: 60, phy: 60, def: 50, pas: 60, sho: 50 };
    this.top = 6.5 + 2.5 * (a.pac / 99);                 // flat-out sprint, m/s
    this.accel = 4.6 + 3.6 * (a.pac / 99);
    this.agile = 0.6 + 0.4 * ((a.dri + a.pac) / 198);
    this.strength = a.phy / 99;
  }
  get hasBall() { return !!(this.team && this.team.match.ball.owner === this); }
  get speed() { return hyp(this.vel.x, this.vel.z); }
  get busy() { return this.lock > 0 || !!(this.act && this.act.busy); }
  dirX() { return Math.sin(this.facing); }
  dirZ() { return Math.cos(this.facing); }

  start(k, extra = {}) {
    this.act = { k, t: 0, busy: true, ...extra };
    return this.act;
  }
  stop() { this.act = null; }

  // Move for one step toward `want` at up to `wantSp`, with real acceleration and turning
  move(dt) {
    if (this.off) return;
    const a = this.act;
    let maxSp = this.top * (this.sprint ? 1 : 0.76);
    const fatigue = 0.84 + 0.16 * clamp(this.stamina / 0.55, 0, 1);
    maxSp *= fatigue;
    if (this.team.cpu) maxSp *= this.team.diff.pace;
    if (this.hasBall) maxSp *= 0.88 + 0.08 * ((this.d.att ? this.d.att.dri : 60) / 99);
    if (this.jockey) maxSp = Math.min(maxSp, 4.3);
    if (this.shield) maxSp = Math.min(maxSp, 2.2);
    let wx = this.want.x, wz = this.want.z, wsp = Math.min(this.wantSp, maxSp);
    if (this.lock > 0) { wsp = 0; }
    if (a) {
      // most actions slow him down; a slide carries its own momentum
      if (a.k === ACT.slide) { this.slideMove(dt); return; }
      if (a.k === ACT.dive) { this.diveMove(dt); return; }
      if (a.k === ACT.fall) wsp = 0;
      else if (a.k === ACT.walkoff) wsp = Math.min(wsp, 1.8);
      else if (a.k === ACT.shot || a.k === ACT.finesse || a.k === ACT.chip || a.k === ACT.penalty || a.k === ACT.volley) wsp = Math.min(wsp, a.t < a.at ? 3.2 : 1.6);
      else if (a.k === ACT.pass || a.k === ACT.through) wsp = Math.min(wsp, 5.5);
      else if (a.k === ACT.lob || a.k === ACT.cross || a.k === ACT.clear) wsp = Math.min(wsp, 4);
      else if (a.k === ACT.tackle) wsp = Math.min(wsp, a.t < 0.3 ? 4.5 : 1.5);
      else if (a.k === ACT.throwin || a.k === ACT.gkthrow || a.k === ACT.gkkick || a.k === ACT.catch || a.k === ACT.trap || a.k === ACT.save || a.k === ACT.punch) wsp = Math.min(wsp, 1.5);
      else if (a.k === ACT.header || a.k === ACT.jump) wsp = Math.min(wsp, this.y > 0.05 ? this.speed : 4);
      else if (a.k === ACT.celebrate) wsp = Math.min(wsp, a.run ? 7 : 0.5);
      else if (a.k === ACT.dejected) wsp = Math.min(wsp, 1.6);
      else if (a.k === ACT.hold) wsp = Math.min(wsp, 2.5);
      else if (a.k === ACT.stumble) wsp = Math.min(wsp, 1.2);
    }
    const tx = wx * wsp, tz = wz * wsp;
    let dx = tx - this.vel.x, dz = tz - this.vel.z;
    const dl = hyp(dx, dz);
    // speeding up is limited by acceleration; braking is quicker
    const sp = this.speed;
    const along = sp > 0.01 ? (dx * this.vel.x + dz * this.vel.z) / sp : 1;
    const lim = (along < 0 ? 9.5 : this.accel * (sp < 3 ? 1.25 : 1)) * dt;
    if (dl > lim) { dx *= lim / dl; dz *= lim / dl; }
    this.vel.x += dx; this.vel.z += dz;
    this.pos.x += this.vel.x * dt;
    this.pos.z += this.vel.z * dt;
    // turning: toward where he runs, or toward what he is told to face; slower at full speed and with the ball
    let wantF = this.facing;
    const nsp = this.speed;
    if (this.face != null && (nsp < 3.5 || this.jockey || this.shield)) wantF = this.face;
    else if (nsp > 0.35) wantF = Math.atan2(this.vel.x, this.vel.z);
    if (a && a.faceTo != null) wantF = a.faceTo;
    const rate = (this.jockey ? 7 : 13 - nsp * 0.8) * this.agile * (this.hasBall ? 0.85 : 1);
    const dF = wrapA(wantF - this.facing);
    const mx = Math.max(2.5, rate) * dt;
    this.facing = wrapA(this.facing + clamp(dF, -mx, mx));
    // jumping
    if (this.y > 0 || this.vy > 0) {
      this.vy -= 9.81 * dt;
      this.y += this.vy * dt;
      if (this.y <= 0) { this.y = 0; this.vy = 0; }
    }
  }
  slideMove(dt) {
    const a = this.act;
    const k = Math.max(0, 1 - a.t / 0.62);
    const sp = a.sp * k;
    this.vel.x = Math.sin(a.dir) * sp; this.vel.z = Math.cos(a.dir) * sp;
    this.pos.x += this.vel.x * dt; this.pos.z += this.vel.z * dt;
    this.facing = a.dir;
  }
  diveMove(dt) {
    const a = this.act;
    if (a.t < a.go) { this.vel.x *= 0.85; this.vel.z *= 0.85; }
    else if (a.t < a.go + a.dur) {
      this.vel.x = a.vx; this.vel.z = a.vz;
      if (this.y === 0 && a.vy > 0) { this.vy = a.vy; this.y = 0.001; }
    } else { this.vel.x *= 0.8; this.vel.z *= 0.8; }
    this.pos.x += this.vel.x * dt; this.pos.z += this.vel.z * dt;
    if (this.y > 0 || this.vy > 0) { this.vy -= 9.81 * dt; this.y += this.vy * dt; if (this.y <= 0) { this.y = 0; this.vy = 0; } }
  }
  // Stamina: sprinting drains it, walking gets some back (less as the match wears on)
  tire(dt, progress) {
    const sp = this.speed, phy = (this.d.att ? this.d.att.phy : 60) / 99;
    const cap = 1 - 0.3 * progress;
    if (this.sprint && sp > 5) this.stamina -= dt * 0.0105 * (1.25 - phy * 0.5);
    else if (sp > 4) this.stamina -= dt * 0.0014;
    else this.stamina = Math.min(cap, this.stamina + dt * (sp < 2 ? 0.006 : 0.003));
    this.stamina = clamp(this.stamina, 0.05, 1);
  }
}
