// Soccer clubs and players. Every club, crest, kit and player here is made up. Squads are generated from a fixed seed
// per club, so a club has the same players on every device and on the server.
import { rng, hashStr, clamp, FORMATIONS, FITS } from './core.js';

// kit: [shirt, shorts, socks, trim, pattern]; pattern 0 plain, 1 stripes, 2 hoops, 3 sash, 4 halves, 5 pinstripes
export const CLUBS = [
  // Premier Division
  { id: 'HCF', name: 'Harbor City', short: 'Harbor City FC', ovr: 84, div: 1, form: '4-3-3', crest: { symbol: '⚓', shape: 'shield', bg: '#0b2a4a', fg: '#f2c14e' }, home: ['#123d6b', '#ffffff', '#123d6b', '#f2c14e', 0], away: ['#f2c14e', '#123d6b', '#f2c14e', '#123d6b', 0], stadium: 'The Lighthouse' },
  { id: 'RWR', name: 'Redwood Rovers', short: 'Redwood Rovers', ovr: 82, div: 1, form: '4-2-3-1', crest: { symbol: '🌲', shape: 'circle', bg: '#a3141f', fg: '#ffffff' }, home: ['#c8102e', '#ffffff', '#c8102e', '#ffffff', 0], away: ['#1f2a36', '#1f2a36', '#1f2a36', '#c8102e', 0], stadium: 'Timber Park' },
  { id: 'NGU', name: 'Northgate United', short: 'Northgate Utd', ovr: 81, div: 1, form: '4-3-3', crest: { symbol: '✦', shape: 'shield', bg: '#7ec8f2', fg: '#0d2b52' }, home: ['#8fd0f5', '#0d2b52', '#0d2b52', '#ffffff', 0], away: ['#0d2b52', '#0d2b52', '#8fd0f5', '#8fd0f5', 5], stadium: 'Northgate Arena' },
  { id: 'KPA', name: 'Kingsport Albion', short: 'Kingsport', ovr: 80, div: 1, form: '4-4-2', crest: { symbol: '👑', shape: 'crest', bg: '#4b2a8a', fg: '#ffffff' }, home: ['#ffffff', '#4b2a8a', '#ffffff', '#4b2a8a', 0], away: ['#4b2a8a', '#ffffff', '#4b2a8a', '#ffffff', 3], stadium: 'Crown Road' },
  { id: 'BTC', name: 'Blackthorn City', short: 'Blackthorn', ovr: 79, div: 1, form: '4-2-3-1', crest: { symbol: '🐝', shape: 'circle', bg: '#111111', fg: '#ffd400' }, home: ['#ffd400', '#111111', '#111111', '#111111', 1], away: ['#2b2b2b', '#2b2b2b', '#ffd400', '#ffd400', 0], stadium: 'The Hive' },
  { id: 'IBA', name: 'Ironbridge Athletic', short: 'Ironbridge', ovr: 78, div: 1, form: '3-5-2', crest: { symbol: '⚙', shape: 'shield', bg: '#1c1c1c', fg: '#ff7a1a' }, home: ['#ff7a1a', '#1c1c1c', '#ff7a1a', '#1c1c1c', 0], away: ['#e8e8e8', '#1c1c1c', '#e8e8e8', '#ff7a1a', 0], stadium: 'Foundry Lane' },
  { id: 'PAZ', name: 'Port Azure', short: 'Port Azure', ovr: 77, div: 1, form: '4-3-3', crest: { symbol: '🌊', shape: 'circle', bg: '#0077c8', fg: '#ffffff' }, home: ['#0a84d8', '#ffffff', '#0a84d8', '#ffffff', 4], away: ['#ffffff', '#0a84d8', '#ffffff', '#0a84d8', 0], stadium: 'Bayfront Stadium' },
  { id: 'SLK', name: 'Silverlake', short: 'Silverlake FC', ovr: 76, div: 1, form: '4-1-2-1-2', crest: { symbol: '🦢', shape: 'crest', bg: '#0f6e6e', fg: '#e6eef0' }, home: ['#13857f', '#e6eef0', '#13857f', '#e6eef0', 0], away: ['#c9d3d8', '#13857f', '#c9d3d8', '#13857f', 0], stadium: 'Lakeside Ground' },
  { id: 'MVA', name: 'Marlow Vale', short: 'Marlow Vale', ovr: 74, div: 1, form: '4-4-2', crest: { symbol: '🍀', shape: 'shield', bg: '#0b7a3b', fg: '#ffffff' }, home: ['#0b8a43', '#ffffff', '#ffffff', '#ffffff', 2], away: ['#f4f4f4', '#0b8a43', '#0b8a43', '#0b8a43', 0], stadium: 'Vale Meadow' },
  { id: 'EFT', name: 'Emberfield Town', short: 'Emberfield', ovr: 73, div: 1, form: '5-3-2', crest: { symbol: '🔥', shape: 'circle', bg: '#7a0f16', fg: '#ffb347' }, home: ['#8e1220', '#111111', '#8e1220', '#ffb347', 0], away: ['#ffb347', '#8e1220', '#ffb347', '#8e1220', 0], stadium: 'The Furnace' },
  // Championship
  { id: 'WBW', name: 'Westbrook Wanderers', short: 'Westbrook', ovr: 72, div: 2, form: '4-3-3', crest: { symbol: '🧭', shape: 'shield', bg: '#f5d000', fg: '#0b6b2e' }, home: ['#f5d000', '#0b6b2e', '#f5d000', '#0b6b2e', 0], away: ['#0b6b2e', '#0b6b2e', '#0b6b2e', '#f5d000', 0], stadium: 'Brookside' },
  { id: 'AFR', name: 'Ashford Rangers', short: 'Ashford', ovr: 71, div: 2, form: '4-4-2', crest: { symbol: '🦅', shape: 'crest', bg: '#1d4fbf', fg: '#ffffff' }, home: ['#1f5ad1', '#ffffff', '#1f5ad1', '#ffffff', 0], away: ['#ffffff', '#1f5ad1', '#1f5ad1', '#1f5ad1', 3], stadium: 'Ash Park' },
  { id: 'CWC', name: 'Coldwater County', short: 'Coldwater', ovr: 70, div: 2, form: '4-2-3-1', crest: { symbol: '❄', shape: 'circle', bg: '#a8dcf0', fg: '#163a5c' }, home: ['#bfe6f7', '#163a5c', '#bfe6f7', '#163a5c', 5], away: ['#163a5c', '#ffffff', '#163a5c', '#bfe6f7', 0], stadium: 'Glacier Road' },
  { id: 'STH', name: 'Stonehaven', short: 'Stonehaven', ovr: 69, div: 2, form: '3-5-2', crest: { symbol: '🏰', shape: 'shield', bg: '#5a1a2b', fg: '#c8c8c8' }, home: ['#6b1d32', '#c8c8c8', '#6b1d32', '#c8c8c8', 0], away: ['#c8c8c8', '#6b1d32', '#c8c8c8', '#6b1d32', 4], stadium: 'The Keep' },
  { id: 'BRM', name: 'Brightmoor', short: 'Brightmoor', ovr: 68, div: 2, form: '4-3-3', crest: { symbol: '🌸', shape: 'circle', bg: '#ff5fa2', fg: '#111111' }, home: ['#ff5fa2', '#111111', '#ff5fa2', '#111111', 0], away: ['#111111', '#111111', '#111111', '#ff5fa2', 1], stadium: 'Moorfield' },
  { id: 'VMS', name: 'Valemont Sporting', short: 'Valemont', ovr: 68, div: 2, form: '4-4-2', crest: { symbol: '🦁', shape: 'crest', bg: '#0e3d1f', fg: '#ffffff' }, home: ['#14512a', '#111111', '#111111', '#ffffff', 1], away: ['#ffffff', '#14512a', '#ffffff', '#14512a', 0], stadium: 'Estádio Valemont' },
  { id: 'FHT', name: 'Fairhaven Town', short: 'Fairhaven', ovr: 67, div: 2, form: '4-2-3-1', crest: { symbol: '⛵', shape: 'shield', bg: '#ff8c1a', fg: '#14284b' }, home: ['#ff8c1a', '#14284b', '#ff8c1a', '#14284b', 0], away: ['#14284b', '#14284b', '#14284b', '#ff8c1a', 2], stadium: 'Harbourside' },
  { id: 'HCA', name: 'Highcliff Athletic', short: 'Highcliff', ovr: 66, div: 2, form: '5-3-2', crest: { symbol: '⛰', shape: 'circle', bg: '#b3121b', fg: '#16233f' }, home: ['#c4161f', '#16233f', '#16233f', '#ffffff', 4], away: ['#16233f', '#16233f', '#c4161f', '#c4161f', 0], stadium: 'Cliff Top' },
  { id: 'DUN', name: 'Dunmore', short: 'Dunmore FC', ovr: 65, div: 2, form: '4-4-2', crest: { symbol: '☘', shape: 'shield', bg: '#ffffff', fg: '#127a3a' }, home: ['#f2f2f2', '#127a3a', '#127a3a', '#127a3a', 0], away: ['#127a3a', '#ffffff', '#127a3a', '#ffffff', 2], stadium: 'Dunmore Park' },
  { id: 'RVM', name: 'Ravenmoor', short: 'Ravenmoor', ovr: 64, div: 2, form: '4-3-3', crest: { symbol: '🐦', shape: 'crest', bg: '#1a1424', fg: '#9b6bff' }, home: ['#211a2e', '#211a2e', '#211a2e', '#9b6bff', 0], away: ['#9b6bff', '#211a2e', '#9b6bff', '#211a2e', 0], stadium: 'Raven Hill' },
];
CLUBS.forEach((c, i) => { c.idx = i; });
export const clubById = (id) => CLUBS.find((c) => c.id === id) || null;

const FIRST = ['Adrian', 'Ahmed', 'Alejo', 'Amadou', 'Anders', 'Andrés', 'Arlo', 'Ayo', 'Baptiste', 'Bastian', 'Bilal', 'Bram', 'Callum', 'Cian', 'Cristian', 'Dani', 'Dario', 'Davi', 'Declan', 'Diego', 'Dmitri', 'Eli', 'Emil', 'Enzo', 'Ezra', 'Fabian', 'Filip', 'Finn', 'Gael', 'Gio', 'Hamza', 'Hector', 'Ibra', 'Ilya', 'Isak', 'Ivo', 'Jakub', 'Javi', 'Jonas', 'Jordi', 'Joel', 'Kai', 'Kenji', 'Kian', 'Kofi', 'Lars', 'Leon', 'Levi', 'Lior', 'Luca', 'Malo', 'Mamadou', 'Marek', 'Mateo', 'Milan', 'Mo', 'Nando', 'Nico', 'Noah', 'Obi', 'Olu', 'Oskar', 'Pablo', 'Rafa', 'Ravi', 'Remy', 'Rico', 'Ruben', 'Samu', 'Santi', 'Sami', 'Seb', 'Soren', 'Taiwo', 'Teo', 'Tiago', 'Tom', 'Valen', 'Viktor', 'Wes', 'Yann', 'Yusuf', 'Zane', 'Zeki'];
const LAST = ['Abara', 'Adeyemi', 'Almeida', 'Alvarado', 'Amrani', 'Arslan', 'Bakker', 'Balde', 'Barros', 'Bekov', 'Bianchi', 'Blom', 'Bonnet', 'Brandt', 'Calder', 'Camara', 'Castell', 'Cisse', 'Costa', 'Dahl', 'Dalton', 'Delacroix', 'Diallo', 'Dorsey', 'Duarte', 'Eriksen', 'Esposito', 'Falk', 'Ferreira', 'Fofana', 'Garrow', 'Gómez', 'Grieve', 'Haddad', 'Hale', 'Holm', 'Ibarra', 'Idowu', 'Ivanic', 'Jansen', 'Jovic', 'Kader', 'Kalu', 'Keane', 'Kessler', 'Koné', 'Kowal', 'Lang', 'Lindqvist', 'Lopes', 'Lorenz', 'Maddox', 'Marchetti', 'Marin', 'Mbeki', 'Mendes', 'Mensah', 'Moreau', 'Murray', 'Nakamura', 'Navas', 'Nkosi', 'Novak', 'Nwosu', 'Oduya', 'Okafor', 'Olsen', 'Ortega', 'Osei', 'Park', 'Pereira', 'Petrov', 'Quinlan', 'Rahman', 'Ramos', 'Reyes', 'Rinaldi', 'Rocha', 'Romero', 'Rossi', 'Sahin', 'Salas', 'Santos', 'Sato', 'Schulz', 'Serrano', 'Silva', 'Sow', 'Stenberg', 'Suarez', 'Sylla', 'Tanaka', 'Tavares', 'Thorne', 'Touré', 'Ueda', 'Valdez', 'Varga', 'Vidal', 'Voss', 'Walsh', 'Weber', 'Yilmaz', 'Zamora', 'Zielinski', 'Zola'];
const SKINS = ['#ffdbac', '#f1c27d', '#e0ac69', '#c68642', '#a0673a', '#8d5524', '#5c3a1e', '#3d2716'];
const HAIRS = ['#111111', '#2b1b10', '#5a3a1a', '#8a6a3a', '#c9a26b', '#b23a2e', '#222222'];

// How each position's six ratings sit around its overall (pace, shooting, passing, dribbling, defending, physical)
const PROFILE = {
  GK: [-30, -45, -25, -30, -50, -12], CB: [-10, -32, -12, -16, 5, 3], LB: [3, -22, -4, -4, 0, -6], RB: [3, -22, -4, -4, 0, -6],
  CDM: [-10, -14, 0, -6, 3, 2], CM: [-6, -6, 3, 0, -8, -5], CAM: [-2, 0, 3, 4, -32, -14], LM: [4, -6, 0, 2, -24, -12], RM: [4, -6, 0, 2, -24, -12],
  LW: [6, -2, -4, 4, -40, -14], RW: [6, -2, -4, 4, -40, -14], ST: [2, 4, -10, -2, -42, -2],
};
// How much each rating counts toward a position's overall
const WEIGHT = {
  CB: [0.08, 0, 0.07, 0.05, 0.55, 0.25], LB: [0.22, 0, 0.14, 0.12, 0.4, 0.12], RB: [0.22, 0, 0.14, 0.12, 0.4, 0.12],
  CDM: [0.04, 0.04, 0.24, 0.12, 0.38, 0.18], CM: [0.08, 0.12, 0.34, 0.22, 0.14, 0.1], CAM: [0.1, 0.22, 0.32, 0.3, 0, 0.06],
  LM: [0.22, 0.14, 0.26, 0.26, 0.06, 0.06], RM: [0.22, 0.14, 0.26, 0.26, 0.06, 0.06], LW: [0.26, 0.22, 0.14, 0.32, 0, 0.06], RW: [0.26, 0.22, 0.14, 0.32, 0, 0.06],
  ST: [0.2, 0.42, 0.08, 0.18, 0, 0.12],
};
export const ATT = ['pac', 'sho', 'pas', 'dri', 'def', 'phy'];
export const ATT_NAME = { pac: 'Pace', sho: 'Shooting', pas: 'Passing', dri: 'Dribbling', def: 'Defending', phy: 'Physical' };
const SQUAD = ['GK', 'GK', 'GK', 'CB', 'CB', 'CB', 'CB', 'LB', 'LB', 'RB', 'RB', 'CDM', 'CDM', 'CM', 'CM', 'CM', 'CAM', 'LM', 'RM', 'LW', 'RW', 'ST', 'ST'];
const NUMS = { GK: [1, 13, 31], CB: [4, 5, 15, 26, 33], LB: [3, 23], RB: [2, 22], CDM: [6, 16], CM: [8, 14, 18, 20], CAM: [10], LM: [11], RM: [7], LW: [17], RW: [19], ST: [9, 21, 24] };
const r99 = (v) => clamp(Math.round(v), 25, 99);

// A player's overall for a position (his natural one by default)
export function ovrAt(p, pos = p.pos) {
  if (pos === 'GK') return p.pos === 'GK' ? r99(p.gk.div * 0.24 + p.gk.han * 0.22 + p.gk.kic * 0.06 + p.gk.ref * 0.24 + p.gk.pos * 0.24) : 25;
  if (p.pos === 'GK') return 30;
  const w = WEIGHT[pos] || WEIGHT.CM;
  let v = 0;
  for (let i = 0; i < 6; i++) v += p.att[ATT[i]] * w[i];
  return r99(v);
}
// Overall in a formation slot: the player's own number for his position, less for a stranger to it
export function slotOvr(p, slot) {
  if (!p) return 0;
  const fit = (FITS[slot] || [slot]).indexOf(p.pos);
  const base = ovrAt(p, slot === 'GK' ? 'GK' : slot);
  if (p.pos === slot) return p.ovr;
  return fit < 0 ? Math.max(25, base - 14) : Math.max(25, Math.min(p.ovr, base) - fit * 2);
}
export function valueOf(p) {
  const base = 0.25 * Math.pow(1.19, p.ovr - 60);
  const age = p.age <= 21 ? 1.5 + Math.max(0, (p.pot - p.ovr) / 20) : p.age <= 27 ? 1.2 : p.age <= 30 ? 0.9 : p.age <= 32 ? 0.55 : 0.3;
  const v = base * age;
  return v < 1 ? Math.round(v * 20) / 20 : v < 10 ? Math.round(v * 10) / 10 : Math.round(v);
}
export const wageOf = (p) => Math.round(2 + Math.pow(1.17, p.ovr - 55) * 1.2);   // thousands a week

// Make a player for a position at about the given overall
export function makeSoccerPlayer(pos, target, r = Math.random, extra = {}) {
  const prof = PROFILE[pos] || PROFILE.CM;
  const att = {};
  ATT.forEach((k, i) => { att[k] = r99(target + prof[i] + (r() - 0.5) * 10); });
  const p = {
    id: extra.id || `P${Math.floor(r() * 1e9).toString(36)}`,
    first: FIRST[Math.floor(r() * FIRST.length)], last: LAST[Math.floor(r() * LAST.length)], pos, att,
    gk: pos === 'GK' ? { div: r99(target + (r() - 0.5) * 8), han: r99(target - 1 + (r() - 0.5) * 8), kic: r99(target - 8 + (r() - 0.5) * 14), ref: r99(target + 1 + (r() - 0.5) * 8), pos: r99(target + (r() - 0.5) * 8) } : null,
    age: 17 + Math.floor(r() * 18), foot: r() < 0.24 ? 'L' : 'R',
    height: pos === 'GK' ? 1.86 + r() * 0.1 : pos === 'CB' ? 1.83 + r() * 0.12 : 1.68 + r() * 0.17,
    skin: SKINS[Math.floor(r() * SKINS.length)], hair: HAIRS[Math.floor(r() * HAIRS.length)], hairStyle: Math.floor(r() * 17), beard: r() < 0.45 ? 0 : r() < 0.7 ? 1 : 2,
    skill: 1 + Math.floor(r() * 3 + (pos === 'LW' || pos === 'RW' || pos === 'CAM' ? 1.6 : 0)),   // skill moves, 1 to 5 stars
    ...extra,
  };
  p.skill = clamp(p.skill, 1, 5);
  // Pull every rating up or down together until the overall lands on the target
  if (pos !== 'GK') {
    for (let i = 0; i < 4; i++) { const d = target - ovrAt(p); if (!d) break; ATT.forEach((k) => { p.att[k] = r99(p.att[k] + d); }); }
  }
  p.ovr = ovrAt(p);
  p.pot = clamp(p.pot ?? (p.age <= 23 ? p.ovr + Math.round((24 - p.age) * (1.2 + r() * 2.2)) : p.ovr + Math.round(r() * 2)), p.ovr, 95);
  p.value = valueOf(p); p.wage = wageOf(p);
  return p;
}

const squadCache = new Map();
// A club's full squad (23 players), the same every time
export function squadOf(club) {
  if (squadCache.has(club.id)) return squadCache.get(club.id);
  const r = rng(hashStr(`soccer:${club.id}`));
  const used = new Set();
  const seen = new Set();
  const firstChoice = {};
  const out = SQUAD.map((pos, i) => {
    // first choice at each position near the club's level; backups and youngsters below it
    const first = !firstChoice[pos] || (pos === 'CB' && firstChoice[pos] < 2) || (pos === 'CM' && firstChoice[pos] < 2) || (pos === 'ST' && firstChoice[pos] < 1);
    firstChoice[pos] = (firstChoice[pos] || 0) + 1;
    const young = !first && r() < 0.32;
    const target = first ? club.ovr - 2 + r() * 6 : young ? club.ovr - 13 + r() * 6 : club.ovr - 9 + r() * 6;
    const p = makeSoccerPlayer(pos, target, r, { id: `${club.id}${String(i).padStart(2, '0')}`, club: club.id });
    if (young) { p.age = 17 + Math.floor(r() * 4); p.pot = clamp(p.ovr + 8 + Math.floor(r() * 14), p.ovr, 94); p.value = valueOf(p); }
    // no two players in a squad share a name
    let tries = 0;
    while (seen.has(`${p.first} ${p.last}`) && tries++ < 20) p.last = LAST[Math.floor(r() * LAST.length)];
    seen.add(`${p.first} ${p.last}`);
    const pool = NUMS[pos] || [];
    p.num = pool.find((n) => !used.has(n)) ?? [...Array(98).keys()].map((k) => k + 1).find((n) => !used.has(n) && n > 24);
    used.add(p.num);
    return p;
  });
  squadCache.set(club.id, out);
  return out;
}

// The best eleven a squad can put out in a formation: slot i of the formation gets lineup[i]
export function bestXI(squad, formation, unavailable = new Set()) {
  const slots = FORMATIONS[formation] || FORMATIONS['4-3-3'];
  const free = squad.filter((p) => !unavailable.has(p.id));
  const lineup = new Array(slots.length).fill(null);
  // fill the hardest slots first (keeper, then centre-backs and so on), each with the best player for it
  const order = slots.map((s, i) => i).sort((a, b) => (FITS[slots[a][0]] || []).length - (FITS[slots[b][0]] || []).length);
  for (const i of order) {
    let best = null, bv = -1;
    for (const p of free) {
      if (lineup.includes(p)) continue;
      const v = slotOvr(p, slots[i][0]);
      if (v > bv) { bv = v; best = p; }
    }
    lineup[i] = best;
  }
  return lineup;
}
// Team strength (0-99) of an eleven in a formation
export function teamRating(lineup, formation) {
  const slots = FORMATIONS[formation] || FORMATIONS['4-3-3'];
  const v = lineup.map((p, i) => slotOvr(p, slots[i][0]));
  return Math.round(v.reduce((a, b) => a + b, 0) / Math.max(1, v.length));
}
// A goalkeeper kit that clashes with neither team's outfield kits
export function keeperKit(club, other) {
  const opts = [['#1fd16b', '#111111', '#1fd16b', '#111111', 0], ['#ffd400', '#111111', '#ffd400', '#111111', 0], ['#7a3cff', '#7a3cff', '#7a3cff', '#ffffff', 0], ['#ff7a1a', '#ff7a1a', '#ff7a1a', '#111111', 0], ['#222222', '#222222', '#222222', '#35f0ff', 0]];
  const near = (a, b) => { const h = (c) => [1, 3, 5].map((k) => parseInt(c.slice(k, k + 2), 16)); const x = h(a), y = h(b); return Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]) < 120; };
  const start = hashStr(club.id) % opts.length;
  for (let k = 0; k < opts.length; k++) {
    const o = opts[(start + k) % opts.length];
    if (!near(o[0], club.home[0]) && !near(o[0], other.home[0]) && !near(o[0], other.away[0])) return o;
  }
  return opts[start];
}
// Which kit the away side wears: its home kit unless it is too close to the home side's shirt
export function kitsFor(home, away) {
  const lum = (c) => { const v = [1, 3, 5].map((k) => parseInt(c.slice(k, k + 2), 16)); return v; };
  const d = (a, b) => { const x = lum(a), y = lum(b); return Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]); };
  const awayKit = d(home.home[0], away.home[0]) < 140 ? away.away : away.home;
  return { home: home.home, away: awayKit, homeGK: keeperKit(home, away), awayGK: keeperKit(away, home) };
}
