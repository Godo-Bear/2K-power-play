// Golf courses: twelve fictional courses in seven styles, each with 18 holes built from its seed. A hole is laid out in
// its own space: the tee at (0, 0), play heading roughly toward -z, +x to the golfer's right. Everything a shot can meet
// is here: the height of the ground (with sloping greens), what the ball lies on (tee, fairway, rough, sand, green,
// water...), the trees and out of bounds. Pure data and maths: the server builds the same holes for online rounds.
import { hash32, rng, makeNoise, clamp, lerp, smooth } from './rng.js';
import { holeSpec } from './holetypes.js';

export const YD = 1.0936133;            // yards in a metre
export const FT = 3.2808399;            // feet in a metre

// What the ball can lie on
export const S = { tee: 0, fairway: 1, firstcut: 2, rough: 3, deep: 4, sand: 5, green: 6, fringe: 7, water: 8, waste: 9 };
export const S_NAME = ['Tee', 'Fairway', 'First cut', 'Rough', 'Deep rough', 'Bunker', 'Green', 'Fringe', 'Water', 'Waste area'];

// Course styles: the lie of the land, how wide it plays, trees, water, and the colours the view paints it in
export const THEMES = {
  parkland: {
    label: 'Parkland', hills: 5.5, elev: 6, fw: [14, 18], rough: [12, 18], trees: ['oak', 'oak', 'pine', 'birch'], treeDensity: 1, water: 0.33, creek: 0.15, bunkers: 1, wind: [0.5, 5],
    colors: { fairway: '#4f9a2e', fairway2: '#5aa834', green: '#57b13a', green2: '#61bb40', fringe: '#4fa333', rough: '#3e7d22', deep: '#36681f', sand: '#e6d5a8', waste: '#cdb48a', water: '#2d6f8f', tee: '#58aa35' },
    sky: ['#5f9fd8', '#cfe5f5'], fog: '#c9dceb', hillsFar: '#5b7f63', sun: 1,
  },
  links: {
    label: 'Links', hills: 3.4, elev: 3, fw: [17, 23], rough: [10, 16], trees: [], treeDensity: 0, gorse: 0.6, water: 0.05, creek: 0.22, bunkers: 1.6, pot: true, dunes: 4.5, wind: [3.5, 10],
    colors: { fairway: '#7fa646', fairway2: '#8bb04f', green: '#6eaa3e', green2: '#79b446', fringe: '#7aa744', rough: '#8f9a4c', deep: '#b6a462', sand: '#dccb98', waste: '#c9b483', water: '#3a6a80', tee: '#86ad4b' },
    sky: ['#7d9fbf', '#d7e2ea'], fog: '#cfd9e0', hillsFar: '#7a8a74', sun: 0.85,
  },
  desert: {
    label: 'Desert', hills: 6, elev: 7, fw: [14, 19], rough: [5, 8], trees: ['palm', 'cactus', 'cactus'], treeDensity: 0.32, water: 0.3, waste: true, bunkers: 1, wind: [1, 6],
    colors: { fairway: '#4c9c32', fairway2: '#57a738', green: '#52b03c', green2: '#5cba43', fringe: '#4ba336', rough: '#5f8a33', deep: '#a08a62', sand: '#ecd3a2', waste: '#d6b886', water: '#2f7fa0', tee: '#55a836' },
    sky: ['#4f8fd6', '#f1dcc0'], fog: '#ecd9c0', hillsFar: '#b0815a', sun: 1.1,
  },
  coastal: {
    label: 'Coastal', hills: 6.5, elev: 8, fw: [15, 19], rough: [11, 16], trees: ['cypress', 'pine', 'cypress'], treeDensity: 0.5, water: 0.18, ocean: 0.45, bunkers: 1.1, wind: [2.5, 9],
    colors: { fairway: '#4f9733', fairway2: '#5aa23a', green: '#56ad3d', green2: '#60b744', fringe: '#4e9f36', rough: '#4a7d2b', deep: '#6b7a3c', sand: '#e9dbb4', waste: '#cbb88e', water: '#26718f', tee: '#58a43a' },
    sky: ['#5a95cf', '#d6e6f2'], fog: '#cbdbe8', hillsFar: '#6f8b78', sun: 1,
  },
  mountain: {
    label: 'Mountain', hills: 10, elev: 16, fw: [14, 18], rough: [12, 17], trees: ['fir', 'fir', 'pine'], treeDensity: 1.25, water: 0.18, creek: 0.3, bunkers: 0.9, wind: [0.5, 6],
    colors: { fairway: '#4a962f', fairway2: '#54a136', green: '#52ab3a', green2: '#5cb541', fringe: '#4a9d34', rough: '#3b7323', deep: '#33601e', sand: '#e1d4b1', waste: '#c2b08a', water: '#2a6c8c', tee: '#52a134' },
    sky: ['#4c8fd8', '#d3e6f7'], fog: '#c6d9ea', hillsFar: '#55705f', sun: 1,
  },
  tropical: {
    label: 'Tropical', hills: 4.5, elev: 5, fw: [15, 19], rough: [10, 15], trees: ['palm', 'palm', 'broadleaf'], treeDensity: 0.7, water: 0.55, bunkers: 1.1, wind: [1.5, 7],
    colors: { fairway: '#4aa02f', fairway2: '#55ac36', green: '#50b53c', green2: '#5ac043', fringe: '#48a634', rough: '#3d8426', deep: '#356f22', sand: '#f2e6c4', waste: '#d9c79b', water: '#1f8aa6', tee: '#53ab36' },
    sky: ['#3f8ee0', '#d9eefa'], fog: '#cfe6f2', hillsFar: '#4c7d5c', sun: 1.1,
  },
  heath: {
    label: 'Heathland', hills: 4.5, elev: 5, fw: [15, 19], rough: [9, 14], trees: ['pine', 'birch', 'pine'], treeDensity: 0.6, heather: true, water: 0.14, bunkers: 1.25, wind: [1.5, 7],
    colors: { fairway: '#5e9b38', fairway2: '#69a641', green: '#5aa93d', green2: '#64b345', fringe: '#5aa03a', rough: '#5b7d33', deep: '#5e5a3e', sand: '#e3d6b0', waste: '#c6b38c', water: '#336b85', tee: '#63a43e' },
    sky: ['#6c9fd0', '#d8e5ef'], fog: '#cdd9e4', hillsFar: '#6d7f6c', sun: 0.95,
  },
};

const P72 = [4, 5, 4, 3, 4, 4, 3, 4, 5, 4, 4, 3, 5, 4, 4, 3, 4, 5];
const P72b = [4, 4, 3, 5, 4, 4, 3, 4, 5, 4, 3, 4, 4, 5, 4, 3, 4, 5];
const P71 = [4, 4, 4, 3, 5, 4, 3, 4, 4, 4, 5, 3, 4, 4, 3, 4, 4, 5];
const P70 = [4, 4, 3, 4, 4, 5, 3, 4, 4, 4, 3, 4, 4, 5, 4, 3, 4, 4];
// a course that opens with a par 3 or 5 swaps it with its first hole of that par, so the course's par stays the same
const opener = (pars, p) => { const a = pars.slice(), i = a.indexOf(p); if (i > 0) [a[0], a[i]] = [a[i], a[0]]; return a; };
// want: a type for a course's first hole of a par (the challenges play those holes: a water carry for "Over the
// water", a straight drive for "Long drive", a clear fairway 230 yards out for "Go for the green")
export const COURSES = [
  { id: 'pinehollow', name: 'Pine Hollow', theme: 'parkland', seed: 1201, par: opener(P72, 4), place: 'Carolina Sandhills', crest: '🌲',
    open: { name: 'The Corner', tip: 'Bends hard right through the pines: lay up to the corner, or cut it over the trees.', len: [300, 325], bends: [[0.5, 0.75]], fw: 0.85, trees: 1.3 },
    look: { label: 'Spring blossom in sandy pine woods', season: 'spring', trees: ['pine', 'oak', 'pine', 'oak'], waste: true, bunkers: 1.3, sky: ['#4f95e0', '#dcecfa'], sunElev: 0.8, colors: { waste: '#b39062', deep: '#7f7a4c', fairway: '#58a636', fairway2: '#63b23d' } } },
  { id: 'saltmarsh', name: 'Saltmarsh Links', theme: 'links', seed: 2207, par: opener(P71, 5), place: 'East Lothian Coast', crest: '🌊',
    open: { name: 'Seawall', tip: (y) => `A long par 5 along the sea. The creek crosses about ${Math.round(0.58 * y)} yards out.`, len: [505, 540], bends: [], fw: 1.15, water: [{ type: 'ocean', side: -1 }, { type: 'creek', f: 0.58, w: 6 }] },
    look: { label: 'Salt marsh and sea', ocean: 0.45, creek: 0.55, gorse: 0.35, sky: ['#5f9bd6', '#e1ecf4'], clouds: 0.45, fog: '#d9e4ec', colors: { rough: '#5c8043', deep: '#667e44', fairway: '#8cb352', fairway2: '#91b857', water: '#2f6f86' } } },
  { id: 'coppercanyon', name: 'Copper Canyon', theme: 'desert', seed: 3313, par: opener(P72b, 4), place: 'Sonoran Desert', crest: '🌵',
    open: { name: 'Cliff Top', tip: 'The tee is about 100 feet above the fairway. Carry the desert wash.', len: [340, 370], bends: [], drop: -30, fwStart: 0.5, cross: [0.06, 0.46, 'waste'], dropAt: 0.42 },
    look: { label: 'Red rock canyon', trees: ['cactus', 'cactus', 'palm'], hills: 8, elev: 12, hillsFar: '#9a4a2a', farAmp: 300, sky: ['#2c6bd0', '#d4e3f2'], fog: '#e8d2c0', clouds: 0.1, sun: 1.15, colors: { deep: '#9c4f2e', waste: '#c4703f', sand: '#e3ac7c', rough: '#6b7f33' } } },
  { id: 'harborcliffs', name: 'Harbor Cliffs', theme: 'coastal', seed: 4421, par: opener(P72, 3), place: 'Pacific Coast', crest: '⚓',
    open: { name: 'The Inlet', tip: 'All carry over the sea inlet to a green on the cliff.', len: [165, 190], drop: 4, water: [{ type: 'band', f0: 0.1, toGreen: 24, d0: -50, d1: 50 }] },
    look: { label: 'Ocean cliffs in golden light', ocean: 0.7, treeDensity: 0.75, sky: ['#5b82bd', '#ffd6a0'], fog: '#f0d4b4', sunColor: '#ffc788', sunElev: 0.3, sunAz: -1.1, sun: 1.05, clouds: 0.2, colors: { water: '#184f7a', fairway: '#55a03a', fairway2: '#60ab41', rough: '#4f8a32', deep: '#5d7a35' } } },
  { id: 'emeraldlagoon', name: 'Emerald Lagoon', theme: 'tropical', seed: 5527, par: opener(P72b, 4), place: 'Caribbean Isles', crest: '🌴', want: { 5: 'reachable' },
    open: { name: 'Lagoon Drive', tip: (y) => `Drive over the lagoon: about ${Math.round(0.42 * y)} yards to carry it.`, len: [360, 390], bends: [], fwStart: 0.46, water: [{ type: 'band', f0: 0.07, f1: 0.42, d0: -45, d1: 45 }] },
    look: { label: 'Misty jungle and lagoons', trees: ['broadleaf', 'broadleaf', 'palm'], treeDensity: 1.6, water: 0.85, fw: [13, 17], foliage: ['#ffffff', '#d8f0c0', '#c4e4b0', '#e8f8c8'], colors: { water: '#0f8a72', rough: '#2f7a22', deep: '#27631c' }, sky: ['#4f8fb8', '#d2e6dc'], fog: '#c9dfd2', fogNear: 240, fogFar: 2200, clouds: 0.45, hillsFar: '#2f6a48', farAmp: 420 } },
  { id: 'glacierridge', name: 'Glacier Ridge', theme: 'mountain', seed: 6637, par: opener(P72, 5), place: 'Rocky Mountains', crest: '🏔',
    open: { name: 'The Plunge', tip: 'From the top of the ridge, about 130 feet down. The ball flies a long way.', len: [520, 560], drop: -42, dropAt: 0.55, bends: [[0.42, -0.3], [0.74, 0.3]], water: [{ type: 'creek', f: 0.66, w: 6 }] },
    look: { label: 'Snow patches and glacier lakes', elev: 22, farAmp: 760, snowy: 0.6, sky: ['#2f7ce0', '#e2f0fc'], fog: '#dbe8f4', fogFar: 4200, sunElev: 0.75, sunColor: '#f2f6ff', colors: { water: '#5fb3c9', rough: '#46803a', deep: '#3d6b35' } } },
  { id: 'kingsmoor', name: 'Kingsmoor Heath', theme: 'heath', seed: 7741, par: opener(P70, 5), place: 'Surrey Heathland', crest: '👑',
    open: { name: 'Heather Band', tip: (y) => `A band of heather crosses the fairway about ${Math.round(0.47 * y)} yards out: stop short or carry it.`, len: [520, 545], bends: [[0.4, -0.25], [0.72, 0.3]], cross: [0.47, 0.56, 'deep'] },
    look: { label: 'Heather in bloom', trees: ['birch', 'birch', 'pine'], heatherCol: '#7a4677', sky: ['#7aa8d6', '#e6ecf2'], sunColor: '#fff4e2', colors: { rough: '#62783a' } } },
  { id: 'sunsetdunes', name: 'Sunset Dunes', theme: 'desert', seed: 8849, par: opener(P71, 4), place: 'Mojave Basin', crest: '🌅', want: { 5: 'reachable' },
    open: { name: 'Temptation', tip: 'A short par 4 you can drive, if you dare the bunkers round the green.', len: [262, 285], bends: [[0.55, 0.3]], gb: 5, water: [{ type: 'pond', side: -1 }] },
    look: { label: 'Rolling dunes at sunset', trees: ['palm', 'palm', 'cactus'], hills: 4, dunes: 4, sky: ['#3d4e8e', '#ffab6b'], fog: '#efae86', hillsFar: '#8f4f4a', sun: 0.9, sunColor: '#ffb27a', sunElev: 0.2, sunAz: 2.4, clouds: 0.25, colors: { deep: '#b8875e', waste: '#e8b27e', sand: '#f2cf9e' } } },
  { id: 'maplecrest', name: 'Maple Crest', theme: 'parkland', seed: 9953, par: opener(P71, 4), place: 'New England Hills', crest: '🍁',
    open: { name: 'The Avenue', tip: 'Uphill through a narrow avenue of maples. Keep it straight.', len: [345, 370], bends: [], drop: 16, fw: 0.72, trees: 1.6, chute: true },
    look: { label: 'Autumn parkland', season: 'autumn', trees: ['oak', 'oak', 'birch', 'oak', 'pine'], foliage: ['#ffffff', '#ffe2c4', '#ffd2b0', '#fff2d8'], sky: ['#6c9bcc', '#f1ddc4'], fog: '#e6d6c4', hillsFar: '#8d6a44', sunColor: '#ffd9a8', sunElev: 0.42, colors: { rough: '#5d7a2c', deep: '#6b6326', fairway: '#5a982f', fairway2: '#65a437' } } },
  { id: 'coralbay', name: 'Coral Bay', theme: 'tropical', seed: 10061, par: opener(P72, 4), place: 'South Pacific', crest: '🐚', want: { 3: 'carry' },
    open: { name: 'Bay Corner', tip: 'Bends left round the bay. The more ocean you cut off, the shorter it plays.', len: [360, 390], bends: [[0.5, -0.6]], water: [{ type: 'ocean', side: -1 }] },
    look: { label: 'Island beaches', trees: ['palm', 'palm', 'palm', 'broadleaf'], treeDensity: 0.45, ocean: 0.5, waste: true, fw: [17, 22], wind: [3, 9], colors: { water: '#1fb5cf', sand: '#f3e6c0', waste: '#d2b985' }, sky: ['#2c8be8', '#e2f5ff'], sun: 1.15, clouds: 0.15 } },
  { id: 'thundervalley', name: 'Thunder Valley', theme: 'mountain', seed: 11173, par: opener(P71, 3), place: 'Alpine Valley', crest: '⚡',
    open: { name: 'The Ravine', tip: 'A long par 3 over the ravine and its river. Take enough club.', len: [195, 215], drop: 5, dip: [0.16, 0.84, 20], water: [{ type: 'band', f0: 0.43, f1: 0.55, d0: -90, d1: 90 }] },
    look: { label: 'Alpine valley under storm clouds', wind: [3, 11], fogNear: 260, fogFar: 2300, sky: ['#55616f', '#a7b0b9'], fog: '#a4adb5', hillsFar: '#4a5850', sun: 0.6, sunColor: '#dfe6ee', clouds: 0.85, colors: { fairway: '#3f8a2c', fairway2: '#489530', rough: '#33682a', deep: '#2b5320' } } },
  { id: 'highlandglen', name: 'Highland Glen', theme: 'links', seed: 12281, par: opener(P72b, 3), place: 'Scottish Highlands', crest: '🦌',
    open: { name: 'Hilltop', tip: 'From the hilltop down to a green among the gorse. It plays a club shorter.', len: [150, 172], drop: -22, dropAt: 0.75, water: [{ type: 'pond', side: 1 }] },
    look: { label: 'Misty highland moor', trees: ['pine', 'fir'], treeDensity: 0.2, hills: 5, sky: ['#7f8d9b', '#cbd2d6'], fog: '#c0c8cc', fogNear: 140, fogFar: 1400, hillsFar: '#4d5b4f', farAmp: 340, sun: 0.75, clouds: 0.7, colors: { rough: '#6f7a40', deep: '#665a40', fairway: '#6f9a3c', fairway2: '#7aa544' } } },
];
export const courseById = (id) => COURSES.find((c) => c.id === id) || COURSES[0];
export const coursePar = (c) => c.par.reduce((a, b) => a + b, 0);

const TAU = Math.PI * 2;
const PATH_STEP = 2;

// ---------- A hole ----------
const cache = new Map();
export function getHole(course, n) {
  const key = `${course.id}:${n}`;
  if (!cache.has(key)) {
    if (cache.size > 6) cache.delete(cache.keys().next().value);
    cache.set(key, buildHole(course, n));
  }
  return cache.get(key);
}

// a course's own look on top of its style: the season, the time of day, the weather, its trees and water
const LOOKS = new Map();
export function lookOf(course) {
  if (!LOOKS.has(course.id)) {
    const base = THEMES[course.theme], o = course.look || {};
    LOOKS.set(course.id, { ...base, ...o, colors: { ...base.colors, ...(o.colors || {}) } });
  }
  return LOOKS.get(course.id);
}

export function buildHole(course, n) {
  const T = lookOf(course);
  const r = rng(hash32('hole', course.seed, n));
  const noise = makeNoise(hash32('ground', course.seed, n));
  const par = course.par[n];
  const H = { course, n, par, theme: course.theme, T };
  // every hole has a recipe: the course's own opening hole, then a type dealt to the course (sim/holetypes.js), each a
  // set length and shape and its own test off the tee
  const O = holeSpec(course, n);
  if (O) H.name = O.name;

  // ----- The line of play: a tee, up to two bends, the green -----
  let L = par === 3 ? r.range(128, 196) : par === 4 ? r.range(318, 418) : r.range(458, 532);
  if (O && O.len) L = O.len[0] + r() * (O.len[1] - O.len[0]);
  let heading = r.range(-0.1, 0.1);
  const cps = [{ x: 0, z: 0 }];
  const adv = (p, hd, d) => ({ x: p.x + Math.sin(hd) * d, z: p.z - Math.cos(hd) * d });
  let bends = [];
  if (par === 4 && r() > 0.32) bends = [[r.range(0.55, 0.66), r.sign() * r.range(0.22, 0.48)]];
  if (par === 5) {
    const k = r();
    if (k < 0.3) bends = [[r.range(0.5, 0.6), r.sign() * r.range(0.2, 0.38)]];
    else if (k < 0.85) { const s1 = r.sign(); bends = [[r.range(0.4, 0.48), s1 * r.range(0.18, 0.36)], [r.range(0.7, 0.8), (r() < 0.65 ? -s1 : s1) * r.range(0.16, 0.32)]]; }
  }
  if (par === 3) heading += r.range(-0.12, 0.12);
  if (O && O.bends) bends = O.bends.map(([f, t]) => [f, t]);
  let pos = cps[0], done = 0;
  for (const [f, turn] of bends) { pos = adv(pos, heading, f * L - done); cps.push(pos); heading += turn; done = f * L; }
  cps.push(adv(pos, heading, L - done));
  H.finalHeading = heading;
  H.dogleg = bends.length ? Math.sign(bends[0][1]) : 0;
  H.bends = bends.map(([f]) => f);

  // sample a smooth curve through the points (Catmull-Rom), then a straight run before the tee and behind the green
  const pts = [];
  const ext = [adv(cps[0], cps.length > 1 ? Math.atan2(cps[1].x - cps[0].x, -(cps[1].z - cps[0].z)) : 0, -20), ...cps, adv(cps[cps.length - 1], heading, 20)];
  for (let i = 1; i < ext.length - 2; i++) {
    const p0 = ext[i - 1], p1 = ext[i], p2 = ext[i + 1], p3 = ext[i + 2];
    const segLen = Math.hypot(p2.x - p1.x, p2.z - p1.z);
    const n2 = Math.max(2, Math.ceil(segLen / 1));
    for (let k = 0; k < n2; k++) {
      const t = k / n2, t2 = t * t, t3 = t2 * t;
      const cr = (a, b, c, d) => 0.5 * ((2 * b) + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t2 + (-a + 3 * b - 3 * c + d) * t3);
      pts.push({ x: cr(p0.x, p1.x, p2.x, p3.x), z: cr(p0.z, p1.z, p2.z, p3.z) });
    }
  }
  pts.push(cps[cps.length - 1]);
  // resample every PATH_STEP metres
  const px = [], pz = [], ps = [];
  let acc = 0;
  px.push(pts[0].x); pz.push(pts[0].z); ps.push(0);
  let lastX = pts[0].x, lastZ = pts[0].z, carry = 0;
  for (let i = 1; i < pts.length; i++) {
    let ax = lastX, az = lastZ;
    const bx = pts[i].x, bz = pts[i].z;
    let seg = Math.hypot(bx - ax, bz - az);
    while (carry + seg >= PATH_STEP) {
      const need = PATH_STEP - carry, k = need / seg;
      ax += (bx - ax) * k; az += (bz - az) * k;
      seg -= need; carry = 0; acc += PATH_STEP;
      px.push(ax); pz.push(az); ps.push(acc);
    }
    carry += seg; lastX = bx; lastZ = bz;
  }
  if (carry > 0.2) { acc += carry; px.push(lastX); pz.push(lastZ); ps.push(acc); }
  const Lp = acc;                                       // tee to the middle of the green
  // straight runs: 30 m behind the tee, 60 m past the green
  const h0 = Math.atan2(px[1] - px[0], -(pz[1] - pz[0]));
  const pre = [];
  for (let d = 30; d > 0; d -= PATH_STEP) pre.push(adv({ x: px[0], z: pz[0] }, h0, -d));
  const last = px.length - 1;
  const hN = Math.atan2(px[last] - px[last - 1], -(pz[last] - pz[last - 1]));
  const PX = [...pre.map((p) => p.x), ...px], PZ = [...pre.map((p) => p.z), ...pz], PS = [...pre.map((_, i) => -30 + i * PATH_STEP), ...ps];
  for (let d = PATH_STEP; d <= 60; d += PATH_STEP) { const p = adv({ x: px[last], z: pz[last] }, hN, d); PX.push(p.x); PZ.push(p.z); PS.push(Lp + d); }
  H.path = { x: Float32Array.from(PX), z: Float32Array.from(PZ), s: Float32Array.from(PS), n: PX.length };
  H.length = Lp;
  H.yards = Math.round(Lp * YD);
  if (O && O.tip) H.tip = typeof O.tip === 'function' ? O.tip(H.yards) : O.tip;
  H.tee = { x: 0, z: 0 };
  H.teeHeading = h0;
  H.green = { x: px[last], z: pz[last], heading: hN };

  // nearest point on the line of play: distance along it (s) and to the side of it (d, + is right)
  const P = H.path;
  H.project = (x, z) => {
    let best = 1e18, bi = 0;
    for (let i = 0; i < P.n; i += 6) { const dx = x - P.x[i], dz = z - P.z[i], q = dx * dx + dz * dz; if (q < best) { best = q; bi = i; } }
    const lo = Math.max(0, bi - 8), hi = Math.min(P.n - 2, bi + 8);
    let bs = 0, bd = 1e18, side = 1;
    for (let i = lo; i <= hi; i++) {
      const ax = P.x[i], az = P.z[i], ex = P.x[i + 1] - ax, ez = P.z[i + 1] - az;
      const len2 = ex * ex + ez * ez || 1;
      let t = ((x - ax) * ex + (z - az) * ez) / len2;
      // past the tee or the green the end segments carry straight on, so the side (and the slope that goes with it)
      // never flips across the line behind the green
      t = t < 0 && i > 0 ? 0 : t > 1 && i < P.n - 2 ? 1 : t;
      const qx = ax + ex * t, qz = az + ez * t, dq = (x - qx) * (x - qx) + (z - qz) * (z - qz);
      if (dq < bd) { bd = dq; bs = P.s[i] + (P.s[i + 1] - P.s[i]) * t; side = (ex * (z - az) - ez * (x - ax)) > 0 ? 1 : -1; }
    }
    // beyond either end the straight runs carry on
    return { s: bs, d: Math.sqrt(bd) * side };
  };
  // the line of play's direction at s
  H.dirAt = (s) => {
    const i = clamp(Math.round((s - P.s[0]) / PATH_STEP), 0, P.n - 2);
    const ex = P.x[i + 1] - P.x[i], ez = P.z[i + 1] - P.z[i], l = Math.hypot(ex, ez) || 1;
    return { x: ex / l, z: ez / l };
  };
  H.pointAt = (s, d = 0) => {
    const f = clamp((s - P.s[0]) / PATH_STEP, 0, P.n - 1.001), i = Math.floor(f), t = f - i;
    const x = P.x[i] + (P.x[i + 1] - P.x[i]) * t, z = P.z[i] + (P.z[i + 1] - P.z[i]) * t;
    const dir = H.dirAt(s);
    return { x: x - dir.z * d, z: z + dir.x * d };
  };

  // ----- Widths -----
  const fwBase = r.range(T.fw[0], T.fw[1]) * (par === 3 ? 0.8 : 1) * ((O && O.fw) || 1);
  const roughW = r.range(T.rough[0], T.rough[1]);
  let fwStart = par === 3 ? Lp - 30 : r.range(70, 115);
  if (O && O.fwStart && par !== 3) fwStart = O.fwStart * Lp;
  // a band across the hole that has to be carried: a desert wash, a strip of heather
  const cross = O && O.cross ? { s0: O.cross[0] * Lp, s1: O.cross[1] * Lp, surf: S[O.cross[2]] } : null;
  const fwPhase = r() * 100;
  H.fwHalf = (s) => {
    let w = fwBase * (1 + 0.16 * noise(s / 70 + fwPhase, 3.3));
    if (par !== 3) w *= 1 - 0.12 * smooth(150, 0, Math.abs(s - 250)) * 0.6;   // a little tighter where drives land
    // tapering into the green
    const toGreen = Lp - s;
    if (toGreen < 45) w = lerp(w, H.greenR ? H.greenR.rx * 0.8 : 9, smooth(45, 8, toGreen));
    return w;
  };
  H.roughEdge = (s) => H.fwHalf(s) + roughW * (1 + 0.25 * noise(s / 55, 7.7));
  const oobW = r.range(52, 72);
  H.oobHalf = (s) => oobW * (1 + 0.15 * noise(s / 90, 12.1));

  // ----- The green -----
  const gs = (par === 3 ? 0.86 : 1) * ((O && O.greenScale) || 1);
  const rx = r.range(10.5, 14) * gs, rz = r.range(12.5, 17.5) * gs;
  H.greenR = { rx, rz };
  const gph1 = r() * TAU, gph2 = r() * TAU, gAmp1 = r.range(0.04, 0.09), gAmp2 = r.range(0.02, 0.06);
  const gcos = Math.cos(hN), gsin = Math.sin(hN);
  const G = H.green;
  // green space: u across (+ right), v along (+ toward the back)
  const toGreen = (x, z) => {
    const dx = x - G.x, dz = z - G.z;
    return { u: dx * gcos + dz * gsin, v: dx * gsin - dz * gcos };
  };
  H.toGreen = toGreen;
  const gShape = (th) => 1 + gAmp1 * Math.sin(2 * th + gph1) + gAmp2 * Math.sin(3 * th + gph2);
  H.greenSdf = (x, z) => {
    const { u, v } = toGreen(x, z);
    const th = Math.atan2(v, u);
    const k = gShape(th);
    const q = Math.hypot(u / rx, v / rz);
    return (q - k) * Math.min(rx, rz) * (q > k ? 1.05 : 1);
  };
  const fringeW = 1.7;
  // slopes: higher at the back, a cross-slope, sometimes a tier, a little roll everywhere
  const backSlope = r.range(0.008, 0.026), crossSlope = r.range(-0.018, 0.018);
  const tier = r() < 0.32 ? { v0: r.range(-0.25, 0.25) * rz, h: r.range(0.28, 0.5) * r.sign() } : null;
  const gNoise = makeNoise(hash32('green', course.seed, n));
  const greenLift = r.range(0.2, 0.7);

  // ----- Bunkers -----
  const bunkers = [];
  const pot = !!T.pot;
  let nGreenside = clamp(Math.round((par === 3 ? r.range(2, 4.4) : r.range(1, 3.6)) * T.bunkers), 0, 5);
  if (O && O.gb != null) nGreenside = O.gb;
  const angles = [-0.65, 0.65, -1.45, 1.45, -2.4, 2.4, Math.PI].sort(() => r() - 0.5);
  for (let i = 0; i < nGreenside; i++) {
    const a = angles[i] + r.range(-0.2, 0.2);      // 0 = the front of the green (toward the tee)
    const br = pot ? r.range(2.2, 3.2) : r.range(3.4, 5.8), bw = pot ? br * r.range(0.8, 1) : r.range(2.4, 3.8);
    // a point on the green's edge in that direction, pushed out past the fringe
    const ux = Math.sin(a), vy = -Math.cos(a);
    const th = Math.atan2(vy, ux), k = gShape(th);
    const edge = 1 / Math.hypot(ux / rx, vy / rz) * k;
    const dist = edge + fringeW + 0.8 + bw * 0.75;
    const uu = ux * dist, vv = vy * dist;
    const wx = uu * gcos + vv * gsin, wz = uu * gsin - vv * gcos;
    // long side (rx) along the green's edge: the bunker's u axis is at right angles to the line from the green's middle
    bunkers.push({ x: G.x + wx, z: G.z + wz, rx: br, rz: bw, rot: Math.atan2(wz, wx) + Math.PI / 2, depth: pot ? r.range(1.1, 1.5) : r.range(0.6, 1), green: true, ph: r() * TAU });
  }
  if (par !== 3) {
    const zones = [r.range(228, 262)];
    if (Lp > 470) zones.push(r.range(405, 445));
    for (const sz of zones) {
      if (sz > Lp - 60) continue;
      let nb = pot ? r.int(2, 4) : (r() < 0.75 * T.bunkers ? r.int(1, 2) : 0);
      if (O && O.fb) nb = O.fb;                              // a field of bunkers where the drives land
      const spread = O && O.fb ? 32 : 14;
      for (let i = 0; i < nb; i++) {
        const s = sz + r.range(-spread, spread);
        const side = H.dogleg && i === 0 ? H.dogleg * (r() < 0.7 ? -1 : 1) : r.sign();
        const lat = pot ? r.range(-H.fwHalf(s) * 0.7, H.fwHalf(s) + 3) * side : side * (H.fwHalf(s) + r.range(-3, 4));
        const p = H.pointAt(s, lat), dir = H.dirAt(s);
        const blen = pot ? r.range(2, 3.2) : r.range(5, 9), bwid = pot ? blen * r.range(0.8, 1) : r.range(3, 5);
        // long side (rz) along the line of play: the bunker's v axis (-sin rot, cos rot) points down the hole
        bunkers.push({ x: p.x, z: p.z, rx: bwid, rz: blen, rot: Math.atan2(-dir.x, dir.z), depth: pot ? r.range(1.1, 1.4) : r.range(0.5, 0.8), green: false, ph: r() * TAU });
      }
    }
  }
  H.bunkers = bunkers;
  const bunkerSdf = (b, x, z) => {
    const dx = x - b.x, dz = z - b.z, c = Math.cos(b.rot), s = Math.sin(b.rot);
    const u = dx * c + dz * s, v = -dx * s + dz * c;
    const th = Math.atan2(v, u);
    const k = 1 + 0.12 * Math.sin(2 * th + b.ph) + 0.07 * Math.sin(3 * th + b.ph * 1.7);
    const q = Math.hypot(u / b.rx, v / b.rz);
    return (q - k) * Math.min(b.rx, b.rz);
  };

  // ----- Water -----
  const water = [];
  if (r() < T.water) {
    const kind = par === 3 ? (r() < 0.55 ? 'carry' : 'side') : r.pick(['side', 'side', 'front', 'lake']);
    if (kind === 'carry') {
      const s0 = r.range(0.25, 0.4) * Lp, s1 = Lp - rz - r.range(4, 10);
      if (s1 - s0 > 20) water.push({ type: 'band', s0, s1, d0: -r.range(22, 34), d1: r.range(22, 34) });
    } else if (kind === 'side' && par === 3) {
      const side = r.sign(), p = H.pointAt(Lp - r.range(0, 6), side * (rx + r.range(9, 13)));
      water.push({ type: 'pond', x: p.x, z: p.z, rx: r.range(10, 16), rz: r.range(14, 22), rot: Math.atan2(-Math.sin(hN), -Math.cos(hN)), ph: r() * TAU });
    } else if (kind === 'side' || kind === 'lake') {
      const side = r.sign();
      const s0 = r.range(140, Math.max(160, Lp - 200)), len = r.range(80, 160);
      const d0 = H.fwHalf(s0) + r.range(5, 9), d1 = d0 + r.range(18, 40);
      water.push({ type: 'band', s0, s1: Math.min(Lp - 25, s0 + len), d0: side > 0 ? d0 : -d1, d1: side > 0 ? d1 : -d0 });
    } else if (kind === 'front') {
      const s1 = Lp - rz - r.range(5, 9);
      water.push({ type: 'band', s0: s1 - r.range(18, 30), s1, d0: -r.range(16, 26), d1: r.range(16, 26) });
    }
  }
  if (par !== 3 && T.creek && r() < T.creek && !water.length) {
    const sc = par === 4 ? r.range(Lp * 0.62, Lp - 55) : r.range(Lp * 0.55, Lp * 0.75);
    water.push({ type: 'creek', s: sc, w: r.range(4.5, 7.5), ph: r() * 50 });
  }
  if (T.ocean && r() < T.ocean) water.push({ type: 'ocean', side: r.sign(), d: null });
  // a hole built to a recipe has only its own water: the random lakes and creeks would pile onto its feature (the open
  // sea along the edge of a coastal hole stays)
  if (O && !O.water) for (let i = water.length - 1; i >= 0; i--) if (water[i].type !== 'ocean') water.splice(i, 1);
  if (O && O.water) {
    water.length = 0;
    for (const w of O.water) {
      if (w.type === 'band' && w.fromGreen) { const s1 = Lp - rz - (w.gap ?? 6); water.push({ type: 'band', s0: s1 - w.fromGreen, s1, d0: w.d0, d1: w.d1 }); }
      else if (w.type === 'band') water.push({ type: 'band', s0: w.f0 * Lp, s1: w.toGreen ? Lp - rz - w.toGreen : w.f1 * Lp, d0: w.d0, d1: w.d1 });
      // an island green: a ring of water round the green, with a strip of land on the island
      else if (w.type === 'moat') water.push({ type: 'moat', in: fringeW + (w.land || 3.2), out: fringeW + (w.land || 3.2) + w.w });
      else if (w.type === 'creek') water.push({ type: 'creek', s: w.f * Lp, w: w.w, ph: r() * 50 });
      else if (w.type === 'ocean') water.push({ type: 'ocean', side: w.side, d: null });
      else if (w.type === 'pond') {
        const p = H.pointAt(Lp - 3, w.side * (rx + 12));
        water.push({ type: 'pond', x: p.x, z: p.z, rx: 12, rz: 17, rot: Math.atan2(-Math.sin(hN), -Math.cos(hN)), ph: r() * TAU });
      }
    }
  }
  for (const w of water) if (w.type === 'ocean') w.d = (s) => H.roughEdge(s) + 6 + 6 * noise(s / 60, 40);
  H.water = water;
  // signed distance into water (negative inside), from line-of-play coordinates
  const waterSdf = (x, z, s, d) => {
    let best = 99;
    for (const w of water) {
      let q;
      if (w.type === 'pond') {
        const dx = x - w.x, dz = z - w.z, c = Math.cos(w.rot), sn = Math.sin(w.rot);
        const u = dx * c + dz * sn, v = -dx * sn + dz * c, th = Math.atan2(v, u);
        const k = 1 + 0.1 * Math.sin(2 * th + w.ph) + 0.06 * Math.sin(3 * th + w.ph * 2);
        q = (Math.hypot(u / w.rx, v / w.rz) - k) * Math.min(w.rx, w.rz);
      } else if (w.type === 'band') {
        const wob = 3 * noise(s / 25, d / 25 + 3);
        const qs = Math.max(w.s0 - s, s - w.s1), qd = Math.max(w.d0 - d, d - w.d1);
        q = (qs > 0 && qd > 0 ? Math.hypot(qs, qd) : Math.max(qs, qd)) + wob;
      } else if (w.type === 'creek') {
        const c = w.s + 7 * noise(d / 35 + w.ph, 1.5);
        q = Math.abs(s - c) - w.w / 2;
      } else if (w.type === 'ocean') {
        q = w.d(s) - w.side * d;
      } else if (w.type === 'moat') {
        const g = H.greenSdf(x, z);
        q = Math.max(w.in - g, g - w.out);
      }
      if (q < best) best = q;
    }
    return best;
  };

  // ----- The lie of the land -----
  const hills = T.hills;
  let elevTotal = r.range(-1, 1) * T.elev, sideSlope = r.range(-1, 1) * T.elev * 0.012;
  if (O && O.drop != null) { elevTotal = O.drop; sideSlope *= 0.4; }
  const dunes = T.dunes || 0;
  // a ravine across the hole (from s0 to s1, so deep), its sides easing in
  const dip = O && O.dip ? { s0: O.dip[0] * Lp, s1: O.dip[1] * Lp, depth: O.dip[2] } : null;
  const dipAt = (s) => {
    if (!dip) return 0;
    const e = (dip.s1 - dip.s0) * 0.38;
    return -dip.depth * smooth(dip.s0, dip.s0 + e, s) * smooth(dip.s1, dip.s1 - e, s);
  };
  // the climb (or fall) from tee to green follows straight-line progress toward the green: smooth everywhere, where the
  // distance along a dogleg would jump on the inside of the bend
  const gl2 = G.x * G.x + G.z * G.z || 1;
  const prog0 = (x, z) => clamp((x * G.x + z * G.z) / gl2, -0.1, 1.1);
  // a cliff-top or hilltop tee: the fall comes early (by dropAt of the way) and the land then levels off
  const prog = O && O.dropAt ? (x, z) => smooth(0.02, O.dropAt, prog0(x, z)) : prog0;
  const base = (x, z, s, d) => hills * noise.fbm(x / 115, z / 115, 4) + elevTotal * prog(x, z) + sideSlope * d + dipAt(s)
    + (dunes ? dunes * smooth(H.fwHalf(s) + 2, H.roughEdge(s) + 10, Math.abs(d)) * (0.55 + 0.45 * noise(x / 22, z / 22)) : 0);
  const smoothBase = (x, z, s, d) => hills * 0.7 * noise.fbm(x / 240, z / 240, 2) + elevTotal * prog(x, z) + sideSlope * d * 0.5 + dipAt(s);
  // the floor of a creek's valley: the land's big shapes without the smaller hills
  const creekFloor = (x, z, d) => hills * 0.7 * noise.fbm(x / 240, z / 240, 2) + elevTotal * prog(x, z) + sideSlope * d;
  const gp = H.project(G.x, G.z);
  const gH = smoothBase(G.x, G.z, gp.s, gp.d) + greenLift;
  const tH = smoothBase(0, 0, 0, 0) + 0.55;
  H.greenHeight = (x, z) => {
    const { u, v } = toGreen(x, z);
    let h = gH + backSlope * v + crossSlope * u;
    if (tier) h += tier.h * smooth(-1.6, 1.6, v - tier.v0);
    h += 0.11 * gNoise.fbm(u / 9, v / 9, 2);
    return h;
  };
  for (const w of water) {
    if (w.type === 'pond') { const q = H.project(w.x, w.z); w.level = smoothBase(w.x, w.z, q.s, q.d) - 0.9; }
    else if (w.type === 'band') { const sm = (w.s0 + w.s1) / 2, dm = (w.d0 + w.d1) / 2, p = H.pointAt(sm, dm); w.level = smoothBase(p.x, p.z, sm, dm) - 0.9; }
    else if (w.type === 'creek') {
      const p = H.pointAt(w.s, 0); w.level = smoothBase(p.x, p.z, w.s, 0) - 1.1;
      // a creek runs downhill: its water follows the fall of the land along it, so it never stands above the hillside
      w.levelAt = (x, z, d) => creekFloor(x, z, d) - 1.1;
    }
    else if (w.type === 'ocean') w.level = Math.min(gH, tH) - 9;
    else if (w.type === 'moat') w.level = gH - 1.0;
  }
  const creeks = water.filter((w) => w.type === 'creek');
  const nearestCreek = (s, d) => {
    for (const w of creeks) { const c = w.s + 7 * noise(d / 35 + w.ph, 1.5); if (Math.abs(s - c) - w.w / 2 < 30) return w; }
    return null;
  };
  const waterLevelAt = (x, z, s, d) => {
    let best = null, bq = 1e9;
    for (const w of water) {
      // the nearest water body's level (rough measure is enough: they rarely overlap)
      let q;
      if (w.type === 'pond') q = Math.hypot(x - w.x, z - w.z) - Math.max(w.rx, w.rz);
      else if (w.type === 'band') q = Math.max(w.s0 - s, s - w.s1, w.d0 - d, d - w.d1);
      else if (w.type === 'creek') q = Math.abs(s - w.s) - w.w;
      else if (w.type === 'moat') { const g = H.greenSdf(x, z); q = Math.max(w.in - g, g - w.out); }
      else q = w.d(s) - w.side * d;
      if (q < bq) { bq = q; best = w; }
    }
    return best ? (best.levelAt ? best.levelAt(x, z, d) : best.level) : -50;
  };

  // everything about one spot of ground: its height and what it is
  H.field = (x, z) => {
    const { s, d } = H.project(x, z);
    const ad = Math.abs(d);
    const fwh = H.fwHalf(s), re = H.roughEdge(s);
    let h = base(x, z, s, d);
    const sb = smoothBase(x, z, s, d);
    // the playing corridor is gentler than the land around it
    h = lerp(h, sb, smooth(re + 16, fwh, ad) * 0.72);
    // tee box: flat, a little raised
    const teeQ = Math.max(Math.abs(s + 3) - 9, ad - 5.5);
    h = lerp(h, tH, smooth(3.5, 0, teeQ));
    // the green and its surrounds
    const gq = H.greenSdf(x, z);
    if (gq < 9) h = lerp(h, H.greenHeight(x, z), smooth(8, 0.4, gq));
    // bunkers: sunk, with a lip
    let bq = 99, bIn = null;
    for (const b of bunkers) {
      const R = Math.max(b.rx, b.rz) * 1.45 + 3;
      if (Math.abs(x - b.x) > R || Math.abs(z - b.z) > R) continue;
      const q = bunkerSdf(b, x, z);
      if (q < 2.2) {
        h -= b.depth * smooth(0.5, -1.6, q);
        h += (b.green ? 0.32 : 0.18) * smooth(2.2, 0.7, q) * smooth(-0.3, 0.6, q);
      }
      if (q < bq) { bq = q; bIn = b; }
    }
    // water: a basin under the water's level, with banks
    let wq = 99;
    if (water.length) {
      wq = waterSdf(x, z, s, d);
      if (wq < 40) {
        const lvl = waterLevelAt(x, z, s, d);
        // a creek lies in a valley: the land around it eases down (or up) to the valley floor
        if (creeks && wq < 30) {
          const cw = nearestCreek(s, d);
          if (cw) h = lerp(h, creekFloor(x, z, d) + 0.4, smooth(30, 3, wq) * 0.9);
        }
        if (wq > 0) {
          const top = Math.max(Math.min(h, lvl + 0.35 + wq * 0.45), lvl + 0.15);
          // land lower than the water climbs to the bank as a gentle embankment, never a wall
          const run = h < lvl + 0.15 ? clamp((lvl + 0.15 - h) * 3, 6, 40) : 6;
          h = lerp(h, top, smooth(run, 0.3, wq));
        } else {
          // the bed shelves away from the shore rather than dropping straight down
          const shelf = lvl - 0.25 + wq * 0.6;
          h = Math.min(Math.max(h, shelf), lvl - 0.25 - Math.min(1.6, -wq * 0.4));
        }
      }
    }
    // what it is
    let surf;
    const gfq = gq;
    if (wq < 0) surf = S.water;
    else if (bq < 0) surf = S.sand;
    else if (gfq < 0) surf = S.green;
    else if (gfq < fringeW) surf = S.fringe;
    else if (teeQ < 0) surf = S.tee;
    else if (s > fwStart - 6 && s < Lp && ad < fwh) surf = S.fairway;
    else if (s > fwStart - 6 && s < Lp && ad < fwh + 1.8) surf = S.firstcut;
    else if (T.waste && ad > fwh + 5) surf = S.waste;
    else if (ad < re) surf = S.rough;
    else surf = S.deep;
    // the band to carry
    if (cross && s > cross.s0 && s < cross.s1 && (surf === S.fairway || surf === S.firstcut || surf === S.rough || surf === S.deep || surf === S.waste)) surf = cross.surf;
    // a fairway apron running into the front of the green
    if ((surf === S.rough || surf === S.firstcut || surf === S.deep) && par === 3 && s > Lp - rz - 22 && s < Lp && ad < rx * 0.75) surf = S.fairway;
    const oob = (water.some((w) => w.type === 'ocean' && w.side * d > 0) ? false : ad > H.oobHalf(s)) || s > Lp + 50 || s < -28;
    return { h, surf, s, d, oob, sand: bIn && bq < 0 ? bIn : null };
  };

  // ----- Pins: four spots on the green (one a round), away from the edges and the steepest slopes -----
  const pins = [];
  const prefs = [[0, 0.35], [-0.45, -0.25], [0.45, -0.1], [0, -0.45]];
  for (let day = 0; day < 4; day++) {
    let best = null, bestScore = -1e9;
    for (let k = 0; k < 40; k++) {
      const u = (prefs[day][0] + r.range(-0.3, 0.3)) * rx, v = (prefs[day][1] + r.range(-0.3, 0.3)) * rz;
      const x = G.x + u * gcos + v * gsin, z = G.z + u * gsin - v * gcos;
      const q = H.greenSdf(x, z);
      if (q > -3.4) continue;
      const e = 0.4, sx = (H.greenHeight(x + e, z) - H.greenHeight(x - e, z)) / (2 * e), sz = (H.greenHeight(x, z + e) - H.greenHeight(x, z - e)) / (2 * e);
      const slope = Math.hypot(sx, sz);
      const score = -slope * 100 - Math.hypot(u / rx - prefs[day][0], v / rz - prefs[day][1]) * 2;
      if (slope < 0.035 && score > bestScore) { bestScore = score; best = { x, z }; }
    }
    pins.push(best || { x: G.x, z: G.z });
  }
  H.pins = pins;

  // ----- Trees -----
  const trees = [];
  const tTypes = T.trees;
  if (tTypes.length || T.gorse) {
    const dens = T.treeDensity * ((O && O.trees) || 1);
    for (let s = -25; s < Lp + 45; s += r.range(5, 9)) {
      for (const side of [-1, 1]) {
        const re = H.roughEdge(s), oob = H.oobHalf(s);
        const n2 = Math.round(r.range(0.5, 2.6) * Math.max(dens, 0.3));
        for (let k = 0; k < n2; k++) {
          // an avenue: trees close in on both sides of the fairway
          const lat = side * r.range(O && O.chute && s < Lp - 40 ? H.fwHalf(s) + 5 : re + 1.5, oob + 28);
          const p = H.pointAt(s + r.range(-3, 3), lat);
          const cl = noise(p.x / 38 + 5, p.z / 38 - 5);
          if (cl < 0.15 - dens * 0.45) continue;               // clumps and gaps
          if (r() > dens && !T.gorse) continue;
          const f = H.field(p.x, p.z);
          if (f.surf === S.water || f.surf === S.sand || f.surf === S.green || f.surf === S.fringe || f.surf === S.tee || f.surf === S.fairway) continue;
          if (H.greenSdf(p.x, p.z) < 9) continue;
          if (Math.hypot(p.x, p.z) < 14) continue;
          const type = tTypes.length ? r.pick(tTypes) : 'gorse';
          trees.push(makeTree(type, p.x, p.z, f.h, r));
        }
      }
    }
    // a tree or two guarding the inside of a dogleg
    if (H.dogleg && tTypes.length && T.treeDensity > 0.3) {
      const sb = H.bends[0] * L;
      for (let k = 0; k < r.int(1, 3); k++) {
        const s = sb + r.range(-25, 10), lat = H.dogleg * (H.fwHalf(s) + r.range(4, 11));
        const p = H.pointAt(s, lat), f = H.field(p.x, p.z);
        if (f.surf === S.rough || f.surf === S.deep || f.surf === S.waste) trees.push(makeTree(r.pick(tTypes), p.x, p.z, f.h, r, 1.25));
      }
    }
    // links: gorse bushes dotted through the deep stuff
    if (T.gorse) {
      for (let k = 0; k < 70; k++) {
        const s = r.range(20, Lp + 20), side = r.sign(), lat = side * r.range(H.roughEdge(s) - 2, H.oobHalf(s));
        const p = H.pointAt(s, lat), f = H.field(p.x, p.z);
        if (f.surf === S.deep || f.surf === S.rough) trees.push(makeTree('gorse', p.x, p.z, f.h, r));
      }
    }
  }
  H.trees = trees;
  // trees in a grid of 12 m cells, for quick collision checks
  const cell = 12, tgrid = new Map();
  for (let i = 0; i < trees.length; i++) {
    const t = trees[i], rr = t.r + 1;
    for (let gx = Math.floor((t.x - rr) / cell); gx <= Math.floor((t.x + rr) / cell); gx++) for (let gz = Math.floor((t.z - rr) / cell); gz <= Math.floor((t.z + rr) / cell); gz++) {
      const k = gx * 73856093 ^ gz * 19349663;
      if (!tgrid.has(k)) tgrid.set(k, []);
      tgrid.get(k).push(i);
    }
  }
  H.treesNear = (x, z) => tgrid.get(Math.floor(x / cell) * 73856093 ^ Math.floor(z / cell) * 19349663) || EMPTY;

  // ----- The ground's height, from grids (1 m; 0.25 m on and around the green) -----
  let minX = 1e9, maxX = -1e9, minZ = 1e9, maxZ = -1e9;
  for (let i = 0; i < P.n; i++) { minX = Math.min(minX, P.x[i]); maxX = Math.max(maxX, P.x[i]); minZ = Math.min(minZ, P.z[i]); maxZ = Math.max(maxZ, P.z[i]); }
  const pad = 112;
  H.bounds = { minX: Math.floor(minX - pad), maxX: Math.ceil(maxX + pad), minZ: Math.floor(minZ - pad), maxZ: Math.ceil(maxZ + pad) };
  H.grid = null; H.ggrid = null;
  H.build = () => {
    if (H.grid) return H;
    const B = H.bounds, step = 1;
    const nx = Math.round((B.maxX - B.minX) / step) + 1, nz = Math.round((B.maxZ - B.minZ) / step) + 1;
    const hg = new Float32Array(nx * nz), sg = new Uint8Array(nx * nz);
    for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
      const f = H.field(B.minX + i * step, B.minZ + j * step);
      hg[j * nx + i] = f.h; sg[j * nx + i] = f.surf | (f.oob ? 16 : 0);
    }
    H.grid = { x0: B.minX, z0: B.minZ, step, nx, nz, h: hg, s: sg };
    const gr = Math.max(rx, rz) * 1.25 + 9, gstep = 0.25;
    const gx0 = G.x - gr, gz0 = G.z - gr, gn = Math.round(2 * gr / gstep) + 1;
    const gg = new Float32Array(gn * gn), gsg = new Uint8Array(gn * gn);
    for (let j = 0; j < gn; j++) for (let i = 0; i < gn; i++) {
      const f = H.field(gx0 + i * gstep, gz0 + j * gstep);
      gg[j * gn + i] = f.h; gsg[j * gn + i] = f.surf | (f.oob ? 16 : 0);
    }
    H.ggrid = { x0: gx0, z0: gz0, step: gstep, nx: gn, nz: gn, h: gg, s: gsg };
    return H;
  };
  const sampleGrid = (g, x, z) => {
    const fx = (x - g.x0) / g.step, fz = (z - g.z0) / g.step;
    const i = Math.floor(fx), j = Math.floor(fz);
    if (i < 0 || j < 0 || i >= g.nx - 1 || j >= g.nz - 1) return null;
    const tx = fx - i, tz = fz - j, k = j * g.nx + i;
    const a = g.h[k], b = g.h[k + 1], c = g.h[k + g.nx], dd = g.h[k + g.nx + 1];
    return a + (b - a) * tx + (c - a) * tz + (a - b - c + dd) * tx * tz;
  };
  H.height = (x, z) => {
    if (!H.grid) H.build();
    const g = sampleGrid(H.ggrid, x, z);
    if (g != null) return g;
    const v = sampleGrid(H.grid, x, z);
    return v != null ? v : H.field(x, z).h;
  };
  H.normal = (x, z, out = { x: 0, y: 1, z: 0 }) => {
    const e = H.ggrid && Math.abs(x - G.x) < 30 && Math.abs(z - G.z) < 30 ? 0.25 : 0.7;
    const hx = (H.height(x + e, z) - H.height(x - e, z)) / (2 * e), hz = (H.height(x, z + e) - H.height(x, z - e)) / (2 * e);
    const l = Math.hypot(hx, 1, hz);
    out.x = -hx / l; out.y = 1 / l; out.z = -hz / l;
    return out;
  };
  H.surface = (x, z) => H.field(x, z).surf;
  // the surface from the grids (nearest cell): quick enough to ask at every step of a ball's roll; bit 16 = out of bounds
  const cellOf = (g, x, z) => {
    const i = Math.round((x - g.x0) / g.step), j = Math.round((z - g.z0) / g.step);
    return i < 0 || j < 0 || i >= g.nx || j >= g.nz ? -1 : g.s[j * g.nx + i];
  };
  H.surfFast = (x, z) => {
    if (!H.grid) H.build();
    let v = cellOf(H.ggrid, x, z);
    if (v < 0) v = cellOf(H.grid, x, z);
    return v < 0 ? S.deep | 16 : v;
  };
  H.waterLevel = (x, z) => { const q = H.project(x, z); return waterLevelAt(x, z, q.s, q.d); };
  H.isWater = (x, z) => { if (!water.length) return false; const q = H.project(x, z); return waterSdf(x, z, q.s, q.d) < 0; };
  H.fairwayStart = fwStart;
  H.fringeW = fringeW;
  return H;
}
const EMPTY = [];

function makeTree(type, x, z, ground, r, scale = 1) {
  const k = r.range(0.8, 1.25) * scale;
  const spec = {
    oak: { h: 13, r: 5.2, tr: 0.45, cy: 8.2 },
    pine: { h: 17, r: 3.4, tr: 0.35, cy: 11 },
    fir: { h: 18, r: 3.6, tr: 0.4, cy: 9.5 },
    birch: { h: 12, r: 3.2, tr: 0.22, cy: 8.2 },
    cypress: { h: 11, r: 4.6, tr: 0.45, cy: 8.4 },
    palm: { h: 12, r: 3.6, tr: 0.28, cy: 11 },
    broadleaf: { h: 11, r: 5.4, tr: 0.45, cy: 7.5 },
    cactus: { h: 4.2, r: 0.9, tr: 0.35, cy: 2.4 },
    gorse: { h: 1.6, r: 1.6, tr: 0, cy: 0.8 },
  }[type];
  return { type, x, z, y: ground, h: spec.h * k, r: spec.r * k, tr: spec.tr * k, cy: spec.cy * k, rot: r() * TAU, tint: r() };
}

// The hole's difficulty for the scorecard (1 hardest .. 18 easiest), from its length for the par and its hazards
export function holeRatings(course) {
  const list = course.par.map((p, n) => {
    const H = getHole(course, n);
    const norm = p === 3 ? (H.length - 128) / 68 : p === 4 ? (H.length - 318) / 100 : (H.length - 458) / 74;
    return { n, k: norm + H.water.length * 0.35 + H.bunkers.length * 0.05 + (H.dogleg ? 0.15 : 0) + (p === 4 ? 0.3 : p === 3 ? 0 : -0.25) };
  });
  const order = list.slice().sort((a, b) => b.k - a.k);
  const idx = new Array(course.par.length);
  order.forEach((x, i) => { idx[x.n] = i + 1; });
  return idx;
}
