// Rugby players in 3D: the shared character model in a rugby kit, broader for the forwards, posed from the match
// snapshot. Carrying (two hands, or tucked under an arm at speed), passing off either hip, catches, kicks from the hand
// and off the tee, tackles, being tackled and placing the ball back, rucks, jackals, mauls, the scrum's crouch and drive,
// lineout jumps and lifts, the hooker's throw, the try dive, hand-offs, sidesteps and celebrations.
import { makeFootballer, animateFootballer, disposeFootballer, setShadow, poseKit } from '../soccer/anim.js';
import { ACT, KICK, CONTACT } from './sim/player.js';
import { buildOf } from './sim/clubs.js';

const { N, legA, LG, mixL, sm, clamp, track, curve, ARM_REST, LEG_REST } = poseKit;
export { setShadow };

// o: { rec (a player record), num, kit, idx, teamId, symbol, ref }
export function makeRugbyPlayer3D(scene, o) {
  const rec = { ...(o.rec || {}), num: o.num ?? (o.rec && o.rec.num) ?? 0 };
  const F = makeFootballer(scene, { rec, kit: o.kit, idx: o.idx, teamId: o.teamId, symbol: o.symbol, ref: o.ref });
  F.bulk = o.ref ? 1 : buildOf({ weight: rec.weight || 95, height: rec.height || 1.85 });
  F.rugby = true;
  return F;
}
export function disposeRugbyPlayer(scene, F) { disposeFootballer(scene, F); }
export function animateRugbyPlayer(F, dt, s, ctx) {
  ctx.poser = rugbyPose;
  animateFootballer(F, dt, s, ctx);
}

// a mirror of a limb onto the other side (for poses described by the leading arm)
const side = (sd, u, l) => LG(sd, u, l);
const CHEST = (sd) => LG(sd, [0.3, -0.55, 0.78], [-0.5, 0.22, 0.84]);          // both hands on the ball at the chest
const TUCK = LG(-1, [0.22, -0.88, 0.42], [-0.62, -0.18, 0.76]);                 // the ball tucked under the right arm
const BIND = (sd) => LG(sd, [0.55, -0.45, 0.7], [-0.35, -0.35, 0.87]);          // an arm bound round a team-mate
const DRIVE_LEG = (sd, ph) => legA(sd, -0.2 + 0.14 * Math.sin(ph), -0.8 + 0.1 * Math.sin(ph), 0.14, 0.1);
const UP_ARM = (sd) => LG(sd, [0.12, 0.97, 0.2], [0.06, 0.99, 0.12]);

// The ball carrier with no action under way: two hands at the chest when there is time, tucked away at pace
function carry(F, s, out) {
  if (s.sp > 4.8 && !(s.flags & 128)) {
    out.aR = TUCK; out.handR = true;
  } else {
    out.aL = CHEST(1); out.aR = CHEST(-1);
  }
  out.armsOver = true; out.holdBall = true; out.rateA = 14;
  return true;
}

function rugbyPose(F, s, ctx, out) {
  const t = s.t, k = s.act;
  const held = s.held;
  switch (k) {
    case ACT.none: case ACT.receive: case ACT.hold:
      if (held) return carry(F, s, out);
      return false;
    case ACT.pass: return passPose(F, s, out);
    case ACT.catch: {
      // hands up and out to the ball, then into the chest
      const g = clamp(t / 0.3, 0, 1);
      const reach = (sd) => LG(sd, [0.24, -0.05, 0.97], [0.12, 0.25, 0.96]);
      out.aL = mixL(reach(1), CHEST(1), sm(g)); out.aR = mixL(reach(-1), CHEST(-1), sm(g));
      out.armsOver = true; out.holdBall = held; out.rateA = 26;
      out.lean = 0.06;
      return true;
    }
    case ACT.pickup: {
      // a scoop from the ground at the back of the ruck
      const g = Math.sin(clamp(t / 0.35, 0, 1) * Math.PI);
      const down = (sd) => LG(sd, [0.2, -0.85, 0.48], [0.08, -0.9, 0.42]);
      out.aL = mixL(CHEST(1), down(1), g); out.aR = mixL(CHEST(-1), down(-1), g);
      out.lL = legA(1, 0.6 * g + 0.05, -0.5 * g, 0.12); out.lR = legA(-1, 0.2 * g, -0.6 * g, 0.12);
      out.lean = 0.85 * g + 0.05; out.bend = 0.4 * g;
      out.holdBall = held; out.rate = 26;
      return true;
    }
    case ACT.kick: return kickPose(F, s, out);
    case ACT.tackle: return tacklePose(F, s, out, s.aux === 1);
    case ACT.dive: return tacklePose(F, s, out, false, true);
    case ACT.miss: return fallFlat(F, s, out, 0.15);
    case ACT.tackled: return tackledPose(F, s, out);
    case ACT.ground: {
      // on the ground after the tackle, the ball placed back at arm's length
      out.lean = 1.42; out.lying = 1;
      out.aL = LG(1, [0.55, -0.35, -0.76], [0.4, -0.2, -0.9]); out.aR = LG(-1, [0.3, -0.75, 0.6], [0.2, -0.95, 0.25]);
      out.lL = LG(1, [0.12, -0.12, -1], [0.06, -0.08, -1]); out.lR = LG(-1, [0.14, -0.1, -1], [0.08, -0.25, -0.97]);
      out.rate = 16;
      return true;
    }
    case ACT.getup: {
      const u = clamp(t / 0.6, 0, 1);
      out.lean = curve([[0, 1.3], [0.35, 0.9], [0.7, 0.35], [1, 0.05]], u);
      out.lying = curve([[0, 1], [0.4, 0.6], [0.75, 0]], u);
      out.lL = track([[0, LG(1, [0.12, -0.15, -1], [0.06, -0.05, -1])], [0.4, legA(1, 1.0, -0.6, 0.14, 0.06)], [1, LEG_REST(1)]], u);
      out.lR = track([[0, LG(-1, [0.12, -0.15, -1], [0.06, -0.05, -1])], [0.5, legA(-1, 0.5, -0.9, 0.14, 0.06)], [1, LEG_REST(-1)]], u);
      out.aL = track([[0, LG(1, [0.5, -0.8, 0.3], [0.2, -0.95, 0.2])], [0.6, LG(1, [0.3, -0.8, 0.5], [0.2, -0.9, 0.38])], [1, ARM_REST(1)]], u);
      out.aR = track([[0, LG(-1, [0.5, -0.8, 0.3], [0.2, -0.95, 0.2])], [0.6, LG(-1, [0.3, -0.8, 0.5], [0.2, -0.9, 0.38])], [1, ARM_REST(-1)]], u);
      out.rate = 14;
      return true;
    }
    case ACT.ruck: {
      // bent low over the ball, bound on, legs driving back
      const ph = (ctx.time || 0) * 5 + F.idx;
      out.lean = 1.12; out.bend = 0.2; out.hipPivot = true; out.fwd = -0.2;
      out.aL = BIND(1); out.aR = BIND(-1);
      out.lL = DRIVE_LEG(1, ph); out.lR = DRIVE_LEG(-1, ph + Math.PI);
      out.rate = 12; out.lookDown = true;
      return true;
    }
    case ACT.jackal: {
      // over the ball, hands on it, braced against the clear-out: hips high, knees bent, feet wide
      out.lean = 1.2; out.bend = 0.25; out.hipPivot = true; out.fwd = -0.35;
      out.aL = LG(1, [0.14, -0.95, 0.28], [0.05, -0.97, 0.22]); out.aR = LG(-1, [0.14, -0.95, 0.28], [0.05, -0.97, 0.22]);
      out.lL = legA(1, 0.3, -0.3, 0.2, 0.12); out.lR = legA(-1, 0.3, -0.3, 0.2, 0.12);
      out.rate = 16; out.lookDown = true;
      return true;
    }
    case ACT.maul: {
      const own = (s.aux & 1) === 1, carrier = (s.aux & 2) === 2;
      const ph = (ctx.time || 0) * 4.5 + F.idx;
      out.lean = carrier ? 0.35 : 0.7; out.bend = carrier ? 0.1 : 0.2; out.hipPivot = !carrier;
      if (carrier) { out.aL = CHEST(1); out.aR = CHEST(-1); out.holdBall = true; }
      else { out.aL = BIND(1); out.aR = own ? BIND(-1) : LG(-1, [0.4, -0.2, 0.9], [0.1, 0.1, 0.99]); }
      out.lL = legA(1, -0.25 + 0.18 * Math.sin(ph), -0.65 + 0.15 * Math.sin(ph), 0.12); out.lR = legA(-1, -0.25 - 0.18 * Math.sin(ph), -0.65 - 0.15 * Math.sin(ph), 0.12);
      out.rate = 12;
      return true;
    }
    case ACT.scrum: {
      // the crouch, the bind, the set, then the drive: backs flat, hips just above the knees, heads in, legs working
      const num = s.aux || 1;
      const sc = ctx.scrum;
      const feed = sc && sc.ph === 'feed';
      const push = feed ? 0.6 + Math.min(0.4, sc.t * 0.8) : !sc ? 0.3 : sc.t < 0.4 ? 0 : sc.t < 1.1 ? 0.15 : 0.3;
      const ph = (ctx.time || 0) * (feed ? 6 : 1.5) + F.idx * 1.3;
      const front = num <= 3, n8 = num === 8;
      out.lean = (front ? 1.28 : 1.36) + 0.08 * push;
      out.bend = 0.12; out.hipPivot = true;
      out.fwd = -0.12 - (feed ? 0 : 0.3);
      const th = 0.35 - 0.7 * push, sh = -0.35 - 0.65 * push, w = feed ? 0.1 : 0.02;
      out.lL = legA(1, th + w * Math.sin(ph), sh + w * Math.sin(ph), 0.2, 0.14);
      out.lR = legA(-1, th - w * Math.sin(ph), sh - w * Math.sin(ph), 0.2, 0.14);
      if (front) { out.aL = num === 3 ? LG(1, [0.15, -0.55, 0.82], [0.25, -0.2, 0.95]) : BIND(1); out.aR = num === 1 ? LG(-1, [0.15, -0.55, 0.82], [0.25, -0.2, 0.95]) : BIND(-1); }
      else if (n8) { out.aL = LG(1, [0.35, -0.6, 0.72], [0.1, -0.35, 0.93]); out.aR = LG(-1, [0.35, -0.6, 0.72], [0.1, -0.35, 0.93]); }
      else { out.aL = BIND(1); out.aR = BIND(-1); }
      out.rate = 10; out.lookDown = true;
      return true;
    }
    case ACT.feed: {
      // the scrum-half at the mouth of the scrum, rolling the ball in
      const g = clamp(t / 0.6, 0, 1);
      out.lean = 0.75; out.bend = 0.25; out.hipPivot = true;
      const hand = (sd) => mixL(LG(sd, [0.2, -0.7, 0.68], [0.05, -0.6, 0.8]), LG(sd, [0.15, -0.85, 0.5], [0.05, -0.95, 0.3]), sm(g));
      out.aL = hand(1); out.aR = hand(-1);
      out.lL = legA(1, 0.65, -0.45, 0.14); out.lR = legA(-1, -0.1, -0.8, 0.14);
      out.rate = 16;
      return true;
    }
    case ACT.lineout: {
      // in the line: knees soft, hands up ready
      out.aL = LG(1, [0.35, -0.5, 0.79], [0.1, 0.4, 0.91]); out.aR = LG(-1, [0.35, -0.5, 0.79], [0.1, 0.4, 0.91]);
      out.lL = legA(1, 0.22, -0.25, 0.12); out.lR = legA(-1, 0.22, -0.25, 0.12);
      out.lean = 0.12; out.rate = 12;
      return true;
    }
    case ACT.jump: {
      // up in the lineout (or for a high ball): both arms stretched for it
      out.aL = UP_ARM(1); out.aR = UP_ARM(-1);
      out.lL = legA(1, 0.06, -0.08, 0.05); out.lR = legA(-1, 0.02, -0.12, 0.05);
      out.lean = -0.05; out.holdBall = held; out.rate = 22;
      return true;
    }
    case ACT.lift: {
      // a lifter: hands under the jumper's thighs, driving up
      const g = sm(clamp(t / 0.45, 0, 1));
      const lift = (sd) => mixL(LG(sd, [-0.1, -0.6, 0.79], [-0.35, 0.3, 0.88]), LG(sd, [-0.25, 0.55, 0.8], [-0.3, 0.9, 0.3]), g);
      out.aL = lift(1); out.aR = lift(-1);
      out.lL = legA(1, 0.35 * (1 - g) + 0.05, -0.45 * (1 - g), 0.12); out.lR = legA(-1, 0.35 * (1 - g) + 0.05, -0.45 * (1 - g), 0.12);
      out.lean = 0.05; out.rate = 20;
      return true;
    }
    case ACT.throwin: {
      // the hooker's throw: ball held behind the head, then straight over and down the line
      const keys = [[0, LG(1, [0.25, 0.95, -0.15], [-0.32, 0.72, -0.6])], [0.3, LG(1, [0.28, 0.88, -0.38], [-0.4, 0.4, -0.82])], [0.42, LG(1, [0.2, 0.75, 0.62], [-0.1, 0.4, 0.9])], [0.6, LG(1, [0.18, 0.25, 0.95], [-0.04, 0.05, 1])], [1, ARM_REST(1)]];
      const a = track(keys, t);
      out.aL = a; out.aR = [N(-a[0][0], a[0][1], a[0][2]), N(-a[1][0], a[1][1], a[1][2])];
      out.lL = legA(1, 0.2, 0.02); out.lR = legA(-1, -0.14, -0.3);
      out.lean = curve([[0, -0.05], [0.3, -0.22], [0.45, 0.2], [0.8, 0.04]], t);
      out.rateA = 30;
      return true;
    }
    case ACT.fend: {
      // the hand-off: the free arm locked out at the tackler, the ball in the other
      const g = Math.sin(clamp(t / 0.45, 0, 1) * Math.PI);
      out.aR = TUCK; out.handR = true; out.holdBall = held;
      out.aL = mixL(ARM_REST(1), LG(1, [0.18, 0.12, 0.98], [0.12, 0.18, 0.98]), clamp(g * 1.6, 0, 1));
      out.armsOver = true; out.rateA = 30; out.lean = 0.12;
      return true;
    }
    case ACT.step: {
      // the sidestep: a hard plant and the body thrown the other way
      const dir = s.aux === 1 ? -1 : 1;              // +1: stepping to the left
      const g = Math.sin(clamp(t / 0.35, 0, 1) * Math.PI);
      if (held) carry(F, s, out);
      out.roll = -0.32 * g * dir; out.armsOver = true;
      const plant = legA(dir > 0 ? -1 : 1, 0.3 * g, -0.2 * g, 0.12 + 0.25 * g);
      if (dir > 0) out.lR = plant; else out.lL = plant;
      out.rate = 28;
      return true;
    }
    case ACT.trydive: {
      // full length over the line, the ball held out in both hands and pressed down
      const u = t;
      out.lean = curve([[0, 0.3], [0.18, 0.9], [0.34, 1.48], [1.1, 1.48]], u);
      out.lying = curve([[0, 0], [0.25, 0.6], [0.36, 1]], u);
      const arm = (sd) => mixL(CHEST(sd), LG(sd, [0.12, 0.05, 0.99], [0.06, -0.05, 1]), sm(clamp(u / 0.25, 0, 1)));
      out.aL = arm(1); out.aR = arm(-1);
      out.lL = mixL(legA(1, 0.3, -0.4), LG(1, [0.1, -0.15, -0.99], [0.06, 0.05, -1]), sm(clamp(u / 0.3, 0, 1)));
      out.lR = mixL(legA(-1, -0.3, -0.8), LG(-1, [0.12, -0.1, -0.99], [0.06, 0.2, -0.98]), sm(clamp(u / 0.3, 0, 1)));
      out.holdBall = held; out.rate = 26;
      return true;
    }
    case ACT.celebrate: return celebrate(F, s, out);
    case ACT.dejected: {
      const v = F.idx % 3;
      if (v === 0) { out.aL = LG(1, [0.72, 0.62, 0.22], [-0.78, 0.32, -0.15]); out.aR = LG(-1, [0.72, 0.62, 0.22], [-0.78, 0.32, -0.15]); }
      else if (v === 1) { out.aL = LG(1, [0.58, -0.78, -0.12], [-0.55, -0.3, 0.3]); out.aR = LG(-1, [0.58, -0.78, -0.12], [-0.55, -0.3, 0.3]); out.lean = 0.08; }
      else if (s.sp < 0.6) { out.aL = LG(1, [0.18, -0.8, 0.58], [0.06, -0.95, 0.3]); out.aR = LG(-1, [0.18, -0.8, 0.58], [0.06, -0.95, 0.3]); out.lean = 0.45; out.bend = 0.3; out.lL = legA(1, 0.35, -0.25); out.lR = legA(-1, 0.35, -0.25); }
      out.rate = 8; out.lookDown = true;
      return true;
    }
    case ACT.place: {
      // the goal kicker's routine: hands together, eyes on the posts
      out.aL = LG(1, [0.18, -0.85, 0.5], [-0.62, -0.15, 0.77]); out.aR = LG(-1, [0.18, -0.85, 0.5], [-0.62, -0.15, 0.77]);
      out.lean = 0.12; out.rate = 10;
      out.lL = legA(1, 0.05, -0.05, 0.1); out.lR = legA(-1, -0.1, -0.15, 0.1);
      if (ctx.posts) ctx.look = ctx.posts;
      return true;
    }
    case ACT.tap: {
      // a tap penalty: the ball dropped onto the foot and gathered
      const g = Math.sin(clamp(t / 0.5, 0, 1) * Math.PI);
      out.aL = CHEST(1); out.aR = CHEST(-1); out.holdBall = held;
      out.lR = legA(-1, 0.45 * g, 0.1 * g); out.lean = 0.25 * g; out.rate = 24;
      return true;
    }
    default:
      if (held) return carry(F, s, out);
      return false;
  }
}

// a pass off the hip: wound up on one side, swept across the body and released toward the receiver
function passPose(F, s, out) {
  const t = s.t, at = CONTACT.pass;
  const right = s.aux !== 2;                       // passing to the right
  const sdLead = right ? -1 : 1;                   // the arm on the side the ball goes
  const sdTrail = -sdLead;
  const lead = track([[0, side(sdLead, [-0.3, -0.7, 0.62], [-0.58, -0.3, 0.75])], [at, side(sdLead, [0.55, -0.32, 0.77], [0.72, -0.05, 0.69])], [at + 0.18, side(sdLead, [0.7, -0.25, 0.66], [0.85, 0, 0.5])], [0.45, ARM_REST(sdLead)]], t);
  const trail = track([[0, side(sdTrail, [0.45, -0.75, 0.48], [0.12, -0.5, 0.86])], [at, side(sdTrail, [-0.28, -0.38, 0.88], [-0.55, -0.12, 0.83])], [at + 0.18, side(sdTrail, [-0.35, -0.35, 0.87], [-0.6, -0.1, 0.8])], [0.45, ARM_REST(sdTrail)]], t);
  if (right) { out.aR = lead; out.aL = trail; } else { out.aL = lead; out.aR = trail; }
  const w = right ? 1 : -1;
  out.yaw = curve([[0, 0.38], [at, -0.12], [at + 0.15, -0.32], [0.45, 0]], t) * w;
  out.lean = 0.1;
  out.armsOver = true; out.holdBall = t < at && s.held; out.rateA = 34;
  if (s.flags & 16) { out.lean = 1.2; out.lying = 0.6; }      // an offload on the way down
  return true;
}

// kicks from the hand (punts, box kicks, bombs, chips, grubbers), drop kicks and the place kick off the tee
function kickPose(F, s, out) {
  const t = s.t, kind = s.aux;
  const place = kind === KICK.place;
  const drop = kind === KICK.drop || kind === KICK.kickoff;
  const at = place ? CONTACT.place : drop ? CONTACT.drop : CONTACT.kick;
  const pw = kind === KICK.grubber ? 0.4 : kind === KICK.chip ? 0.5 : kind === KICK.box || kind === KICK.bomb ? 0.85 : 1;
  const high = kind === KICK.box || kind === KICK.bomb || kind === KICK.punt || kind === KICK.touch || kind === KICK.cross;
  const t0 = Math.max(0, at - 0.32), tb = t0 + (at - t0) * 0.55, tc = at, tf = at + 0.14 + 0.06 * pw, te = at + 0.42 + 0.1 * pw;
  const sdK = -1, sdP = 1;                          // right-footed
  const thB = -(0.25 + 0.4 * pw), shB = -(1.1 + 1.1 * pw);
  const thC = place || drop || kind === KICK.grubber ? 0.38 : 0.62, shC = thC - (place || drop ? 0.12 : 0.02);
  const thF = (high ? 1.35 : place ? 1.1 : drop ? 1.0 : 0.55 + 0.4 * pw), shF = thF - (high ? 0.05 : 0.3);
  out.lR = track([[t0, legA(sdK, 0.05, -0.08)], [tb, legA(sdK, thB, shB, 0.09, 0.05)], [tc, legA(sdK, thC, shC, 0.02, 0.02)], [tf, legA(sdK, thF, shF, 0, -0.02)], [te, legA(sdK, 0.08, -0.05)]], t);
  out.lL = track([[t0, legA(sdP, 0.05, -0.06)], [tb, legA(sdP, 0.2, -0.12, 0.1)], [tc, legA(sdP, 0.28, -0.12, 0.12)], [tf, legA(sdP, 0.12, 0.02, 0.1)], [te, legA(sdP, 0.06, -0.04)]], t);
  if (t < t0) return false;
  if (place) {
    // arms out for balance
    out.aL = track([[t0, ARM_REST(1)], [tb, LG(1, [0.8, -0.35, 0.48], [0.6, 0.1, 0.8])], [tc, LG(1, [0.88, -0.3, 0.3], [0.6, 0, 0.5])], [te, ARM_REST(1)]], t);
    out.aR = track([[t0, ARM_REST(-1)], [tb, LG(-1, [0.4, -0.75, -0.5], [0.2, -0.6, 0.05])], [tc, LG(-1, [0.42, -0.78, 0.3], [0.25, -0.4, 0.85])], [te, ARM_REST(-1)]], t);
  } else {
    // the ball held out in front, dropped onto the boot
    const holdA = (sd) => LG(sd, [0.2, -0.45, 0.87], [-0.25, -0.15, 0.95]);
    const relA = (sd) => LG(sd, [0.75, -0.2, 0.62], [0.55, 0.15, 0.82]);
    const dropAt = at - (drop ? 0.18 : 0.12);
    out.aL = track([[0, holdA(1)], [dropAt, holdA(1)], [tc, relA(1)], [te, ARM_REST(1)]], t);
    out.aR = track([[0, holdA(-1)], [dropAt, holdA(-1)], [tc, LG(-1, [0.5, -0.6, -0.3], [0.3, -0.5, 0.2])], [te, ARM_REST(-1)]], t);
    out.holdBall = t < dropAt && s.held;
  }
  out.lean = curve([[t0, 0.04], [tb, 0.06], [tc, high ? -0.12 : 0.05], [tf, high ? -0.18 : 0.02], [te, 0.03]], t);
  out.roll = curve([[t0, 0], [tb, 0.05], [tc, 0.12], [tf, 0.1], [te, 0]], t) * -1;
  out.yaw = curve([[t0, 0], [tb, -0.12], [tc, 0.02], [tf, 0.12], [te, 0]], t) * -pw;
  out.rate = 34;
  return true;
}

// the tackle: a low drive with the shoulder, arms wrapping, both players to ground (a dive is a full-length tap tackle)
function tacklePose(F, s, out, dominant, dive = false) {
  const t = s.t;
  if (s.flags & 16 || t > 0.12 || dive) {
    const T = dive ? 0.22 : 0.3;
    out.lean = curve([[0, 0.45], [T * 0.5, 0.95], [T, 1.38], [1.6, 1.42]], t);
    out.lying = curve([[0, 0], [T * 0.6, 0.4], [T + 0.1, 1]], t);
    const wrap = (sd) => track([[0, LG(sd, [0.6, -0.2, 0.77], [0.2, 0, 0.98])], [T, LG(sd, [0.35, -0.1, 0.93], [-0.45, -0.1, 0.89])], [1.6, LG(sd, [0.4, -0.5, 0.75], [-0.2, -0.7, 0.68])]], t);
    out.aL = wrap(1); out.aR = wrap(-1);
    out.lL = track([[0, legA(1, 0.5, -0.4, 0.12)], [T, LG(1, [0.14, -0.2, -0.97], [0.08, -0.05, -1])], [1.6, LG(1, [0.14, -0.2, -0.97], [0.08, -0.05, -1])]], t);
    out.lR = track([[0, legA(-1, -0.3, -0.9, 0.12)], [T, LG(-1, [0.1, -0.15, -0.98], [0.05, 0.1, -0.99])], [1.6, LG(-1, [0.1, -0.15, -0.98], [0.05, 0.1, -0.99])]], t);
    out.rate = dominant ? 32 : 26;
    return true;
  }
  // the lunge before contact
  out.lean = 0.55; out.bend = 0.3;
  out.aL = LG(1, [0.65, -0.15, 0.74], [0.25, 0.05, 0.97]); out.aR = LG(-1, [0.65, -0.15, 0.74], [0.25, 0.05, 0.97]);
  out.lL = legA(1, 0.6, -0.35, 0.14); out.lR = legA(-1, -0.35, -0.9, 0.12);
  out.rate = 30;
  return true;
}

// the ball carrier brought down: knees go, falling forward (or back if driven), ball held into the body
function tackledPose(F, s, out) {
  const t = s.t;
  const back = s.aux === 1;
  out.lean = back ? curve([[0, 0], [0.25, -0.6], [0.55, -1.3]], t) : curve([[0, 0.15], [0.22, 0.65], [0.5, 1.38]], t);
  out.lying = curve([[0, 0], [0.3, 0.5], [0.55, 1]], t);
  out.aL = CHEST(1); out.aR = CHEST(-1); out.holdBall = s.held; out.armsOver = true;
  out.lL = track([[0, legA(1, 0.3, -0.5)], [0.5, back ? legA(1, 1.3, 0.8) : LG(1, [0.12, -0.2, -0.97], [0.06, -0.05, -1])]], t);
  out.lR = track([[0, legA(-1, 0.1, -0.7)], [0.5, back ? legA(-1, 1.2, 0.9) : LG(-1, [0.12, -0.18, -0.97], [0.06, 0.1, -0.99])]], t);
  out.rate = 24;
  return true;
}

// a missed tackle or a slip: flat on the grass
function fallFlat(F, s, out, lag) {
  const t = s.t;
  out.lean = curve([[0, 0.4], [lag + 0.15, 1.0], [lag + 0.35, 1.42]], t);
  out.lying = curve([[0, 0], [lag + 0.2, 0.5], [lag + 0.4, 1]], t);
  out.aL = LG(1, [0.62, -0.7, 0.35], [0.1, -0.9, 0.42]); out.aR = LG(-1, [0.62, -0.7, 0.35], [0.1, -0.9, 0.42]);
  out.lL = LG(1, [0.12, -0.15, -1], [0.06, -0.05, -1]); out.lR = LG(-1, [0.12, -0.15, -1], [0.06, -0.05, -1]);
  out.rate = 22;
  return true;
}

function celebrate(F, s, out) {
  const t = s.t, scorer = s.aux === 1;
  const w = Math.sin(t * 7);
  if (scorer) {
    const v = F.idx % 3;
    if (v === 0) { out.aL = LG(1, [0.45, 0.88, 0.12], [0.32, 0.93, 0.12]); out.aR = LG(-1, [0.45, 0.88, 0.12], [0.32, 0.93, 0.12]); out.lean = -0.1; }
    else if (v === 1) { out.aR = LG(-1, [0.45, -0.25, 0.85], [0.12, 0.92 + 0.08 * w, 0.35]); out.aL = LG(1, [0.45, -0.25, 0.85], [0.12, 0.92 - 0.08 * w, 0.35]); out.lean = -0.06; }
    else { out.aL = LG(1, [0.14, 0.95, 0.28], [0.06, 0.97, 0.24]); out.aR = LG(-1, [0.98, -0.02, -0.12], [0.98, 0.06, -0.12]); }
    out.armsOver = true; out.rate = 12;
    return true;
  }
  // team-mates: a clap, arms up, the odd hand on a shoulder
  if (s.sp > 2) { out.aL = LG(1, [0.42, 0.86, 0.28], [0.3, 0.92, 0.25]); out.aR = LG(-1, [0.42, 0.86, 0.28], [0.3, 0.92, 0.25]); }
  else { const c = Math.max(0, Math.sin(t * 9)); out.aL = LG(1, [0.3, -0.45, 0.84], [-0.5 - 0.2 * c, 0.2, 0.84]); out.aR = LG(-1, [0.3, -0.45, 0.84], [-0.5 - 0.2 * c, 0.2, 0.84]); }
  out.armsOver = true; out.rate = 12;
  return true;
}
