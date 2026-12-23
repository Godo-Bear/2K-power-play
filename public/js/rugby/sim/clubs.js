// Rugby clubs and players. Every club, crest, kit and player here is made up. Squads are generated from a fixed seed per
// club, so a club has the same players on every device and on the server.
import { rng, hashStr, clamp, POS, ATT, PROFILE, ovrAt } from './core.js';

// kit: [shirt, shorts, socks, trim, pattern]; pattern 0 plain, 1 stripes, 2 hoops, 3 sash, 4 halves, 5 chest band
export const CLUBS = [
  { id: 'ASB', name: 'Ashbury Stags', short: 'Ashbury', ovr: 83, crest: { symbol: '🦌', shape: 'shield', bg: '#0f5a32', fg: '#ffffff' }, home: ['#0f6b3a', '#ffffff', '#0f6b3a', '#ffffff', 0], away: ['#f2f2ee', '#0f6b3a', '#f2f2ee', '#0f6b3a', 5], stadium: 'The Antlers', cap: 26000, style: 0.6 },
  { id: 'EPM', name: 'Eastport Mariners', short: 'Eastport', ovr: 82, crest: { symbol: '⚓', shape: 'circle', bg: '#0d2a52', fg: '#8fd0f5' }, home: ['#0d2a52', '#0d2a52', '#0d2a52', '#8fd0f5', 2], away: ['#8fd0f5', '#0d2a52', '#8fd0f5', '#0d2a52', 0], stadium: 'The Quayside', cap: 31000, style: 0.75 },
  { id: 'DMR', name: 'Dunmore Rams', short: 'Dunmore', ovr: 81, crest: { symbol: '🐏', shape: 'crest', bg: '#6e1423', fg: '#f2c14e' }, home: ['#7a1628', '#ffffff', '#7a1628', '#f2c14e', 0], away: ['#f2c14e', '#7a1628', '#f2c14e', '#7a1628', 3], stadium: 'Ram Lane', cap: 22000, style: 0.3 },
  { id: 'CVW', name: 'Calder Vale Wolves', short: 'Calder Vale', ovr: 80, crest: { symbol: '🐺', shape: 'shield', bg: '#25282e', fg: '#c9d1d9' }, home: ['#2b2f36', '#2b2f36', '#2b2f36', '#c9d1d9', 0], away: ['#c9d1d9', '#2b2f36', '#c9d1d9', '#2b2f36', 2], stadium: 'Wolfpit Park', cap: 19000, style: 0.4 },
  { id: 'SBH', name: 'Saltbay Hawks', short: 'Saltbay', ovr: 79, crest: { symbol: '🦅', shape: 'circle', bg: '#c41e3a', fg: '#ffffff' }, home: ['#c41e3a', '#ffffff', '#c41e3a', '#ffffff', 0], away: ['#ffffff', '#c41e3a', '#ffffff', '#c41e3a', 1], stadium: 'Cliff Road', cap: 17500, style: 0.7 },
  { id: 'PBB', name: 'Penbrook Badgers', short: 'Penbrook', ovr: 78, crest: { symbol: '🦡', shape: 'crest', bg: '#111111', fg: '#ffffff' }, home: ['#141414', '#141414', '#141414', '#ffffff', 2], away: ['#ffffff', '#141414', '#141414', '#141414', 0], stadium: 'The Sett', cap: 15000, style: 0.25 },
  { id: 'GRB', name: 'Glenrock Bears', short: 'Glenrock', ovr: 77, crest: { symbol: '🐻', shape: 'shield', bg: '#b4531b', fg: '#1a1a1a' }, home: ['#c4601f', '#1a1a1a', '#1a1a1a', '#1a1a1a', 0], away: ['#1a1a1a', '#1a1a1a', '#c4601f', '#c4601f', 3], stadium: 'Bearpark', cap: 16000, style: 0.35 },
  { id: 'HLO', name: 'Hollin Otters', short: 'Hollin', ovr: 76, crest: { symbol: '🦦', shape: 'circle', bg: '#0e7c7b', fg: '#ffffff' }, home: ['#0e8a88', '#ffffff', '#0e8a88', '#ffffff', 4], away: ['#ffffff', '#0e8a88', '#ffffff', '#0e8a88', 0], stadium: 'Riverside', cap: 14000, style: 0.8 },
  { id: 'MHF', name: 'Marrow Heath Foxes', short: 'Marrow Heath', ovr: 75, crest: { symbol: '🦊', shape: 'shield', bg: '#e87511', fg: '#142850' }, home: ['#e87511', '#142850', '#142850', '#142850', 0], away: ['#142850', '#142850', '#e87511', '#e87511', 2], stadium: 'Heath Lane', cap: 13500, style: 0.55 },
  { id: 'SHL', name: 'Stonehaven Lynx', short: 'Stonehaven', ovr: 74, crest: { symbol: '🐆', shape: 'crest', bg: '#f2c300', fg: '#111111' }, home: ['#f2c300', '#111111', '#111111', '#111111', 1], away: ['#111111', '#111111', '#f2c300', '#f2c300', 0], stadium: 'Granite Park', cap: 12000, style: 0.5 },
  { id: 'FWR', name: 'Fenwick Ravens', short: 'Fenwick', ovr: 73, crest: { symbol: '🪶', shape: 'circle', bg: '#2a1442', fg: '#b28cff' }, home: ['#2e1a4a', '#2e1a4a', '#2e1a4a', '#b28cff', 0], away: ['#b28cff', '#2e1a4a', '#b28cff', '#2e1a4a', 2], stadium: 'Ravenscroft', cap: 11000, style: 0.45 },
  { id: 'WXH', name: 'Wexley Herons', short: 'Wexley', ovr: 72, crest: { symbol: '🌾', shape: 'shield', bg: '#6fb7e6', fg: '#0b2a4a' }, home: ['#77bde9', '#0b2a4a', '#77bde9', '#0b2a4a', 0], away: ['#0b2a4a', '#ffffff', '#0b2a4a', '#77bde9', 5], stadium: 'Heronsgate', cap: 10500, style: 0.65 },
];
CLUBS.forEach((c, i) => { c.idx = i; });
export const clubById = (id) => CLUBS.find((c) => c.id === id) || null;
export const LEAGUE_NAME = 'Union Shield';
export const CUP_NAME = 'Granite Cup';

const FIRST = ['Aled', 'Alfie', 'Ari', 'Bastien', 'Beau', 'Caleb', 'Callum', 'Ciaran', 'Connor', 'Dafydd', 'Eben', 'Elliot', 'Emeka', 'Ewan', 'Fergus', 'Finlay', 'Gareth', 'Gio', 'Hamish', 'Harri', 'Ira', 'Jacques', 'Jake', 'Jamie', 'Jonah', 'Joaquín', 'Jules', 'Kenta', 'Kieran', 'Kofi', 'Lachie', 'Levan', 'Liam', 'Luka', 'Malakai', 'Manu', 'Mateo', 'Max', 'Nico', 'Niall', 'Ollie', 'Owain', 'Paddy', 'Pita', 'Quinn', 'Rhys', 'Ronan', 'Ryota', 'Sam', 'Seamus', 'Semi', 'Sione', 'Taine', 'Theo', 'Tomás', 'Tevita', 'Ulises', 'Vili', 'Wiremu', 'Will', 'Xavier', 'Yoann', 'Zac'];
const LAST = ['Abbott', 'Akana', 'Alderman', 'Ashworth', 'Beaumont', 'Blackwood', 'Bowen', 'Brennan', 'Cadwallader', 'Carver', 'Castillo', 'Coetzer', 'Dalgleish', 'Delmas', 'Draper', 'Dunlop', 'Elgar', 'Faleolo', 'Fairbairn', 'Faure', 'Fonoti', 'Gallagher', 'Gwynne', 'Haldane', 'Harlow', 'Hoskins', 'Ikeda', 'Kapeli', 'Keogh', 'Lambert', 'Llewellyn', 'Mabry', 'Mahoney', 'McAllister', 'Moana', 'Morrow', 'Naidoo', 'Nakamura', 'Oduya', 'O\'Rourke', 'Petersen', 'Pritchard', 'Quigley', 'Rautenbach', 'Rees', 'Sauvage', 'Sefo', 'Shaw', 'Talakai', 'Tatafu', 'Thibault', 'Udall', 'Vaughan', 'Visser', 'Waititi', 'Whitfield', 'Wolmarans', 'Yates', 'Kerevi', 'Laurent', 'Mbatha', 'Ortiz', 'Pienaar', 'Sorensen', 'Tuilagi', 'Ventura'];
const SKINS = ['#ffdbac', '#f1c27d', '#e0ac69', '#c68642', '#a0673a', '#8d5524', '#5c3a1e', '#3d2716'];
const HAIRS = ['#111111', '#2b1b10', '#5a3a1a', '#8a6a3a', '#c9a26b', '#b23a2e', '#222222'];
// body by position: height (m) and weight (kg)
const BODY = { LP: [1.83, 121], HK: [1.81, 108], TP: [1.84, 124], LK: [1.99, 117], BF: [1.92, 110], OF: [1.87, 105], N8: [1.93, 114], SH: [1.75, 82], FH: [1.81, 88], IC: [1.86, 100], OC: [1.85, 96], WG: [1.83, 91], FB: [1.85, 93] };
// how bulky each body is drawn (1 = an average athlete): props and locks are broad, wings lean
export const buildOf = (p) => clamp(0.86 + (p.weight - p.height * p.height * 24) / 160, 0.88, 1.22);

export function makeRugbyPlayer(pos, target, r = Math.random, extra = {}) {
  const prof = PROFILE[pos] || PROFILE.IC;
  const att = {};
  target = Math.round(target);
  ATT.forEach((k, i) => { att[k] = clamp(Math.round(target + prof[i] + (r() - 0.5) * 12), 25, 99); });
  const p = { pos, att, ovr: 0, ...extra };
  // nudge the ratings so the overall lands near the target
  for (let n = 0; n < 4; n++) {
    const d = Math.round(target - ovrAt(p));
    if (Math.abs(d) < 1) break;
    ATT.forEach((k) => { att[k] = clamp(att[k] + d, 25, 99); });
  }
  p.ovr = ovrAt(p);
  const [h, w] = BODY[pos] || [1.84, 95];
  p.height = Math.round((h + (r() - 0.5) * 0.09) * 100) / 100;
  p.weight = Math.round(w + (r() - 0.5) * 12);
  p.first = p.first || FIRST[Math.floor(r() * FIRST.length)];
  p.last = p.last || LAST[Math.floor(r() * LAST.length)];
  p.skin = p.skin || SKINS[Math.floor(r() * SKINS.length)];
  p.hair = p.hair || HAIRS[Math.floor(r() * HAIRS.length)];
  p.hairStyle = p.hairStyle ?? Math.floor(r() * 9);
  p.beard = p.beard ?? (r() < 0.4 ? 1 : 0);
  p.age = p.age || 20 + Math.floor(r() * 14);
  return p;
}

// A club's squad: 32 players (enough for injuries and rotation), the best of them in the club's first fifteen
const SQUAD_POS = ['LP', 'LP', 'LP', 'HK', 'HK', 'HK', 'TP', 'TP', 'TP', 'LK', 'LK', 'LK', 'LK', 'BF', 'BF', 'OF', 'OF', 'N8', 'N8', 'SH', 'SH', 'SH', 'FH', 'FH', 'IC', 'IC', 'OC', 'OC', 'WG', 'WG', 'WG', 'WG', 'FB', 'FB'];
const cache = new Map();
export function squadOf(club) {
  if (cache.has(club.id)) return cache.get(club.id);
  const r = rng(hashStr('rugby-squad-' + club.id));
  const used = new Set();
  const seen = {};
  const squad = SQUAD_POS.map((pos, i) => {
    seen[pos] = (seen[pos] || 0) + 1;
    // the first of each position (two for locks and wings) is a starter: better than the rest
    const starter = seen[pos] <= (pos === 'LK' || pos === 'WG' ? 2 : 1);
    const target = Math.round(club.ovr + (starter ? r() * 3 - 1 : -5 - r() * 7));
    let p;
    for (let k = 0; k < 6; k++) { p = makeRugbyPlayer(pos, target, r); if (!used.has(p.first + p.last)) break; p.first = p.last = null; }
    if (!p.first) p = makeRugbyPlayer(pos, target, r);
    used.add(p.first + p.last);
    p.id = `${club.id}-${i}`;
    p.club = club.id;
    return p;
  });
  cache.set(club.id, squad);
  return squad;
}

// The best matchday 23 for a squad: fifteen in shirt order, and a bench of five forwards and three backs
const BENCH = ['HK', 'LP', 'TP', 'LK', 'BF', 'SH', 'FH', 'WG'];
const CAN_PLAY = { LP: ['LP', 'TP'], TP: ['TP', 'LP'], HK: ['HK'], LK: ['LK', 'BF'], BF: ['BF', 'OF', 'N8', 'LK'], OF: ['OF', 'BF'], N8: ['N8', 'BF'], SH: ['SH'], FH: ['FH', 'IC', 'FB'], IC: ['IC', 'OC', 'FH'], OC: ['OC', 'IC', 'WG'], WG: ['WG', 'FB', 'OC'], FB: ['FB', 'WG', 'FH'] };
export function fitness(p, pos) {
  if (p.pos === pos) return p.ovr;
  const ok = (CAN_PLAY[pos] || []).includes(p.pos);
  return ovrAt(p, pos) - (ok ? 3 : 12);
}
export function bestXV(squad, unavailable = new Set()) {
  const pool = squad.filter((p) => !unavailable.has(p.id));
  const taken = new Set();
  const xv = POS.map(() => null);
  // fill the scarcest positions first
  const order = [1, 0, 2, 8, 9, 3, 4, 7, 5, 6, 14, 11, 12, 10, 13];
  for (const i of order) {
    const pos = POS[i];
    let best = null, bv = -1;
    for (const p of pool) { if (taken.has(p.id)) continue; const v = fitness(p, pos); if (v > bv) { bv = v; best = p; } }
    if (best) { xv[i] = best; taken.add(best.id); }
  }
  const bench = [];
  for (const pos of BENCH) {
    let best = null, bv = -1;
    for (const p of pool) { if (taken.has(p.id)) continue; const v = fitness(p, pos); if (v > bv) { bv = v; best = p; } }
    if (best) { bench.push(best); taken.add(best.id); }
  }
  return { xv, bench };
}
export function teamRating(xv) {
  const v = xv.map((p, i) => (p ? fitness(p, POS[i]) : 40));
  return Math.round(v.reduce((a, b) => a + b, 0) / v.length);
}

// Kits for a match: the away side changes when the colours are too alike
const hexRGB = (c) => [1, 3, 5].map((k) => parseInt(c.slice(k, k + 2), 16));
const near = (a, b, lim = 120) => { const x = hexRGB(a), y = hexRGB(b); return Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]) < lim; };
export function kitsFor(home, away) {
  const h = home.home;
  let a = away.home;
  if (near(h[0], a[0]) || (near(h[0], a[3]) && near(h[3], a[0]))) a = away.away;
  if (near(h[0], a[0])) a = ['#f4f4f0', '#1a1a1a', '#f4f4f0', h[0] === '#ffffff' ? '#1a1a1a' : '#c8102e', 0];
  return { home: h, away: a };
}
