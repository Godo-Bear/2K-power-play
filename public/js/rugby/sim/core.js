// Rugby union: the pitch, positions, ratings and small helpers shared by the match engine, the 3D view and the server.
// Metres and seconds. x runs along the pitch (the try lines are at x = ±HALF_L, the dead-ball lines at ±DEAD), z across
// it (the touchlines are at z = ±HALF_W) and y is up. Nothing in sim/ touches the page or three.js, so the same match can
// run on the server.
export { clamp, lerp, hyp, dist, dist2, angTo, wrapA, smooth, rng, hashStr, gauss } from '../../soccer/sim/core.js';
import { clamp, rng } from '../../soccer/sim/core.js';

export const P = {
  HALF_L: 50,                  // a 100 m field of play between the try lines
  DEAD: 60,                    // 10 m in-goal at each end
  HALF_W: 35,                  // 70 m wide
  L22: 28,                     // the 22 m lines: 22 m out from each try line (|x| = 28)
  L10: 10,                     // the 10 m lines either side of halfway
  POST_HALF: 2.8, BAR_H: 3.0, POST_H: 15,   // posts 5.6 m apart, the crossbar 3 m up
  BALL_R: 0.11,
  G: 9.81,
};
export const STEP = 1 / 60;

// The fifteen positions, in shirt-number order
export const POS = ['LP', 'HK', 'TP', 'LK', 'LK', 'BF', 'OF', 'N8', 'SH', 'FH', 'WG', 'IC', 'OC', 'WG', 'FB'];
export const POS_NAME = { LP: 'Loosehead prop', HK: 'Hooker', TP: 'Tighthead prop', LK: 'Lock', BF: 'Blindside flanker', OF: 'Openside flanker', N8: 'Number 8', SH: 'Scrum-half', FH: 'Fly-half', IC: 'Inside centre', OC: 'Outside centre', WG: 'Wing', FB: 'Full-back' };
export const POS_SHORT = { LP: 'Prop', HK: 'Hooker', TP: 'Prop', LK: 'Lock', BF: 'Flanker', OF: 'Flanker', N8: 'No. 8', SH: 'Scrum-half', FH: 'Fly-half', IC: 'Centre', OC: 'Centre', WG: 'Wing', FB: 'Full-back' };
export const isForward = (num) => num >= 1 && num <= 8;      // shirt numbers 1-8

// The ratings: pace, power, tackling, handling (passing and catching), kicking, evasion, breakdown, set piece
export const ATT = ['spd', 'str', 'tck', 'han', 'kck', 'agi', 'brk', 'set'];
export const ATT_NAME = { spd: 'Pace', str: 'Power', tck: 'Tackling', han: 'Handling', kck: 'Kicking', agi: 'Evasion', brk: 'Breakdown', set: 'Set piece' };
// how each position's ratings sit around its overall
export const PROFILE = {
  LP: [-26, 8, 0, -16, -40, -24, 4, 10], HK: [-18, 4, 2, -8, -36, -18, 6, 10], TP: [-28, 10, 0, -18, -42, -26, 4, 10],
  LK: [-20, 6, 2, -10, -38, -22, 3, 8], BF: [-8, 4, 6, -6, -34, -10, 6, 0], OF: [-4, 0, 6, -4, -34, -6, 10, -8],
  N8: [-6, 6, 2, -2, -32, -6, 5, 2], SH: [2, -14, -6, 6, 0, 4, -2, -18], FH: [0, -14, -8, 6, 8, 2, -14, -22],
  IC: [-2, 2, 2, 0, -12, -2, -6, -24], OC: [4, -4, 0, 0, -16, 4, -8, -26], WG: [8, -10, -10, -2, -18, 6, -18, -28],
  FB: [4, -8, -6, 2, 0, 2, -14, -26],
};
// how much each rating counts toward a position's overall
export const WEIGHT = {
  LP: [0.04, 0.26, 0.14, 0.06, 0, 0.02, 0.18, 0.3], HK: [0.06, 0.2, 0.14, 0.1, 0, 0.04, 0.18, 0.28], TP: [0.04, 0.28, 0.14, 0.04, 0, 0.02, 0.18, 0.3],
  LK: [0.06, 0.24, 0.16, 0.08, 0, 0.02, 0.16, 0.28], BF: [0.12, 0.2, 0.26, 0.08, 0, 0.06, 0.2, 0.08], OF: [0.14, 0.12, 0.26, 0.1, 0, 0.06, 0.3, 0.02],
  N8: [0.14, 0.24, 0.18, 0.12, 0, 0.08, 0.16, 0.08], SH: [0.18, 0.02, 0.1, 0.36, 0.18, 0.12, 0.04, 0], FH: [0.12, 0.02, 0.08, 0.32, 0.34, 0.12, 0, 0],
  IC: [0.16, 0.22, 0.22, 0.2, 0.04, 0.14, 0.02, 0], OC: [0.24, 0.14, 0.18, 0.2, 0.02, 0.22, 0, 0], WG: [0.38, 0.06, 0.1, 0.16, 0.02, 0.28, 0, 0],
  FB: [0.24, 0.04, 0.14, 0.2, 0.18, 0.2, 0, 0],
};
export function ovrAt(p, pos = p.pos) {
  const w = WEIGHT[pos] || WEIGHT.IC;
  let s = 0;
  ATT.forEach((k, i) => { s += (p.att[k] || 50) * w[i]; });
  return Math.round(s);
}
// a 0..1 rating
export const R = (p, k) => clamp((p.d.att[k] || 50) / 99, 0.2, 1);

// Difficulty: how sharp the computer is
export const DIFFS = {
  amateur: { name: 'Amateur', react: 0.42, tackle: -0.12, handle: -0.06, kick: -0.08, disc: 1.6, line: 0.55 },
  semipro: { name: 'Semi-pro', react: 0.3, tackle: -0.05, handle: -0.03, kick: -0.03, disc: 1.25, line: 0.75 },
  pro: { name: 'Professional', react: 0.2, tackle: 0, handle: 0, kick: 0, disc: 1, line: 0.9 },
  international: { name: 'International', react: 0.13, tackle: 0.05, handle: 0.02, kick: 0.03, disc: 0.8, line: 1 },
  legend: { name: 'Legend', react: 0.08, tackle: 0.09, handle: 0.04, kick: 0.05, disc: 0.65, line: 1.08 },
};
export const DIFF_KEYS = Object.keys(DIFFS);

// Points
export const PTS = { try: 5, conv: 2, pen: 3, drop: 3, pentry: 7 };

export { rng as makeRng };
