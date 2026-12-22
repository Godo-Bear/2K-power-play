// Soccer: the pitch, physics constants and small maths helpers shared by the match engine, the 3D view and the server.
// Metres and seconds. x runs along the pitch (the goal lines are at x = ±HALF_L), z across it (the touchlines are at
// z = ±HALF_W) and y is up. Nothing in sim/ touches the page or three.js, so the same match can run on the server.

export const P = {
  HALF_L: 52.5, HALF_W: 34,                    // a 105 x 68 m pitch
  GOAL_HALF: 3.66, GOAL_H: 2.44, GOAL_D: 2.0,  // 7.32 m wide, 2.44 m high, the net 2 m deep
  POST_R: 0.06,
  BOX_L: 16.5, BOX_HALF: 20.16,                // penalty area
  SIX_L: 5.5, SIX_HALF: 9.16,                  // goal area
  SPOT: 11, CIRCLE: 9.15,                      // penalty spot, centre circle (and the 9.15 m every wall stands back)
  BALL_R: 0.11,
  G: 9.81,
};
export const STEP = 1 / 60;                    // the match always advances in fixed steps of this length

export const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
export const lerp = (a, b, t) => a + (b - a) * t;
export const hyp = (x, z) => Math.sqrt(x * x + z * z);
export const dist = (a, b) => Math.sqrt((a.x - b.x) * (a.x - b.x) + (a.z - b.z) * (a.z - b.z));
export const dist2 = (a, b) => (a.x - b.x) * (a.x - b.x) + (a.z - b.z) * (a.z - b.z);
export const angTo = (from, to) => Math.atan2(to.x - from.x, to.z - from.z);       // facing angle (0 = +z, PI/2 = +x)
export const wrapA = (a) => Math.atan2(Math.sin(a), Math.cos(a));
export const smooth = (u) => u * u * (3 - 2 * u);

// A small, fast seeded random generator (mulberry32): the same seed always gives the same squads and the same matches
export function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
export function hashStr(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}
// Normally distributed number (mean 0, deviation 1) from a uniform generator
export function gauss(r) {
  let u = 0, v = 0;
  while (u === 0) u = r();
  while (v === 0) v = r();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

// ---------- Rolling ball (the friction model the ball physics uses on the grass) ----------
// A rolling ball slows by ROLL_A + ROLL_B * speed (m/s per second). These turn that into how far it goes and how long it
// takes, so passes can be weighted exactly: a pass meant to arrive at 6 m/s gets there at 6 m/s.
export const ROLL_A = 1.2, ROLL_B = 0.15;
export function rollDistance(v0, v1) {
  if (v0 <= v1) return 0;
  return (v0 - v1) / ROLL_B - (ROLL_A / (ROLL_B * ROLL_B)) * Math.log((ROLL_A + ROLL_B * v0) / (ROLL_A + ROLL_B * v1));
}
export function rollTime(v0, v1) {
  if (v0 <= v1) return 0;
  return Math.log((ROLL_A + ROLL_B * v0) / (ROLL_A + ROLL_B * v1)) / ROLL_B;
}
// The speed to kick a rolling ball so it covers d metres and is still going at v1 when it gets there
export function rollSpeedFor(d, v1) {
  let lo = v1, hi = 60;
  for (let i = 0; i < 40; i++) { const m = (lo + hi) / 2; if (rollDistance(m, v1) < d) lo = m; else hi = m; }
  return (lo + hi) / 2;
}
// The ball's speed after rolling d metres from v0 (0 if it stops first)
export function rollSpeedAfter(v0, d) {
  if (rollDistance(v0, 0) <= d) return 0;
  let lo = 0, hi = v0;
  for (let i = 0; i < 40; i++) { const m = (lo + hi) / 2; if (rollDistance(v0, m) > d) lo = m; else hi = m; }
  return (lo + hi) / 2;
}

// Chance a shot from (dx metres out from the goal line, dz metres off the centre) goes in, before pressure and blockers
export function xgAt(dx, dz) {
  dx = Math.max(0.3, Math.abs(dx)); dz = Math.abs(dz);
  const d = Math.sqrt(dx * dx + dz * dz);
  const ang = Math.abs(Math.atan2(P.GOAL_HALF - dz, dx) + Math.atan2(P.GOAL_HALF + dz, dx));   // the angle the goal mouth makes
  return 1 / (1 + Math.exp(-(-2.3 + ang * 3.0 - d * 0.06)));
}

// Formations: each slot's place for a team attacking toward u = 1 (u: 0 own goal line, 1 the other goal line;
// v: -1 the left touchline, +1 the right, as the team attacks). Slot 0 is always the goalkeeper.
export const FORMATIONS = {
  '4-3-3': [['GK', 0.03, 0], ['LB', 0.24, -0.72], ['CB', 0.2, -0.26], ['CB', 0.2, 0.26], ['RB', 0.24, 0.72], ['CM', 0.42, -0.4], ['CDM', 0.36, 0], ['CM', 0.42, 0.4], ['LW', 0.64, -0.72], ['ST', 0.7, 0], ['RW', 0.64, 0.72]],
  '4-4-2': [['GK', 0.03, 0], ['LB', 0.24, -0.72], ['CB', 0.2, -0.26], ['CB', 0.2, 0.26], ['RB', 0.24, 0.72], ['LM', 0.44, -0.72], ['CM', 0.4, -0.22], ['CM', 0.4, 0.22], ['RM', 0.44, 0.72], ['ST', 0.68, -0.18], ['ST', 0.68, 0.18]],
  '4-2-3-1': [['GK', 0.03, 0], ['LB', 0.24, -0.72], ['CB', 0.2, -0.26], ['CB', 0.2, 0.26], ['RB', 0.24, 0.72], ['CDM', 0.36, -0.22], ['CDM', 0.36, 0.22], ['LM', 0.56, -0.68], ['CAM', 0.55, 0], ['RM', 0.56, 0.68], ['ST', 0.71, 0]],
  '3-5-2': [['GK', 0.03, 0], ['CB', 0.2, -0.4], ['CB', 0.18, 0], ['CB', 0.2, 0.4], ['LM', 0.44, -0.8], ['CM', 0.4, -0.3], ['CDM', 0.34, 0], ['CM', 0.4, 0.3], ['RM', 0.44, 0.8], ['ST', 0.68, -0.18], ['ST', 0.68, 0.18]],
  '5-3-2': [['GK', 0.03, 0], ['LB', 0.26, -0.8], ['CB', 0.19, -0.38], ['CB', 0.17, 0], ['CB', 0.19, 0.38], ['RB', 0.26, 0.8], ['CM', 0.4, -0.38], ['CDM', 0.36, 0], ['CM', 0.4, 0.38], ['ST', 0.66, -0.18], ['ST', 0.66, 0.18]],
  '4-1-2-1-2': [['GK', 0.03, 0], ['LB', 0.24, -0.72], ['CB', 0.2, -0.26], ['CB', 0.2, 0.26], ['RB', 0.24, 0.72], ['CDM', 0.34, 0], ['CM', 0.44, -0.38], ['CM', 0.44, 0.38], ['CAM', 0.56, 0], ['ST', 0.69, -0.17], ['ST', 0.69, 0.17]],
};
export const FORMATION_NAMES = Object.keys(FORMATIONS);
// Which positions can play in a formation slot (for picking line-ups); the first is the natural one
export const FITS = {
  GK: ['GK'], CB: ['CB', 'CDM'], LB: ['LB', 'LWB', 'LM', 'CB'], RB: ['RB', 'RWB', 'RM', 'CB'],
  CDM: ['CDM', 'CM', 'CB'], CM: ['CM', 'CDM', 'CAM'], CAM: ['CAM', 'CM', 'ST', 'CF'],
  LM: ['LM', 'LW', 'LB', 'CM'], RM: ['RM', 'RW', 'RB', 'CM'], LW: ['LW', 'LM', 'ST', 'CAM'], RW: ['RW', 'RM', 'ST', 'CAM'], ST: ['ST', 'CF', 'LW', 'RW', 'CAM'],
};
export const LINE = { GK: 'GK', CB: 'DEF', LB: 'DEF', RB: 'DEF', CDM: 'MID', CM: 'MID', CAM: 'MID', LM: 'MID', RM: 'MID', LW: 'FWD', RW: 'FWD', ST: 'FWD' };

// CPU strength. react: seconds before a CPU player reacts; err: multiplies how far its passes and shots miss;
// think: seconds between a CPU ball carrier's decisions; press: how hard it chases the ball; tackle: how often a CPU
// defender goes in; keeper: multiplies its keeper's reach and reactions.
export const DIFFS = {
  amateur:    { label: 'Amateur',     react: 0.42, err: 1.75, think: 0.75, press: 0.55, tackle: 0.45, keeper: 0.8, pace: 0.94, shootAt: 0.2, skill: 0.05 },
  semipro:    { label: 'Semi-Pro',    react: 0.32, err: 1.4, think: 0.55, press: 0.72, tackle: 0.62, keeper: 0.9, pace: 0.97, shootAt: 0.16, skill: 0.12 },
  pro:        { label: 'Professional', react: 0.24, err: 1.12, think: 0.42, press: 0.88, tackle: 0.78, keeper: 0.97, pace: 1, shootAt: 0.13, skill: 0.22 },
  worldclass: { label: 'World Class', react: 0.17, err: 0.92, think: 0.32, press: 1, tackle: 0.92, keeper: 1.03, pace: 1, shootAt: 0.11, skill: 0.35 },
  legendary:  { label: 'Legendary',   react: 0.11, err: 0.75, think: 0.24, press: 1.12, tackle: 1.05, keeper: 1.08, pace: 1.02, shootAt: 0.09, skill: 0.5 },
};
export const DIFF_KEYS = Object.keys(DIFFS);

// Buttons in an input packet (a bit each). The same packet comes from the keyboard, a controller, touch or the network.
export const BTN = { pass: 1, shoot: 2, lob: 4, through: 8, switch: 16, finesse: 32, jockey: 64, sprint: 128, skill: 256 };
