// The golfers: a fictional world of tour professionals (names, countries, ratings, looks and outfits), generated once
// from a fixed seed so everyone sees the same players. Ratings: pow (driving power), acc (accuracy), ctl (spin and
// distance control), sht (short game), put (putting), rec (recovery from bad lies), men (nerve under pressure).
import { rng, hash32, clamp } from './sim/rng.js';

export const ATTR = ['pow', 'acc', 'ctl', 'sht', 'put', 'rec', 'men'];
export const ATTR_NAME = { pow: 'Power', acc: 'Accuracy', ctl: 'Control', sht: 'Short game', put: 'Putting', rec: 'Recovery', men: 'Mental' };

const NAMES = {
  anglo: {
    first: ['Jack', 'Liam', 'Noah', 'Owen', 'Ethan', 'Mason', 'Logan', 'Caleb', 'Wyatt', 'Grady', 'Beau', 'Cole', 'Reid', 'Tanner', 'Brooks', 'Harrison', 'Callum', 'Finlay', 'Rory', 'Declan', 'Ewan', 'Fraser', 'Hamish', 'Archie', 'Theo', 'Alfie', 'Reggie', 'Toby', 'Lachlan', 'Hudson', 'Cooper', 'Flynn', 'Bodhi', 'Jarrah', 'Keegan', 'Dallas', 'Clint', 'Wade', 'Shane', 'Travis', 'Denton', 'Jalen', 'Marcus', 'Darius', 'Andre', 'Trey'],
    last: ['Hollister', 'Whitcombe', 'Barrowclough', 'Kettering', 'Ashdown', 'Pemberton', 'Halloway', 'Rutledge', 'Calloway', 'Brannigan', 'Fairweather', 'Lockridge', 'Stanhope', 'Thornbury', 'Wainwright', 'Galbraith', 'McAllister', 'Dunmore', 'Kincaid', 'Strachan', 'Gilchrist', 'Abernathy', 'Pryce', 'Hargreave', 'Ellsworth', 'Coggins', 'Delaney', 'Fennimore', 'Radcliffe', 'Merriweather', 'Bancroft', 'Okonjo', 'Vance', 'Tolliver', 'Prescott', 'Ridley', 'Sutcliffe', 'Bramwell', 'Langtry', 'Mulgrew', 'Quarrie', 'Treloar', 'Bexley', 'Colborne', 'Haddow', 'Ironside'],
  },
  spanish: {
    first: ['Mateo', 'Diego', 'Santiago', 'Joaquín', 'Tomás', 'Emilio', 'Rafael', 'Andrés', 'Iker', 'Álvaro', 'Gonzalo', 'Nicolás', 'Facundo', 'Ignacio', 'Camilo', 'Rodrigo', 'Lautaro', 'Esteban'],
    last: ['Ferreyra', 'Castellanos', 'Ibarrola', 'Montaño', 'Echeverría', 'Saldívar', 'Villalobos', 'Arrieta', 'Quiroga', 'Bustamante', 'Llorente', 'Cifuentes', 'Zubizarreta', 'Peñalver', 'Aranda', 'Olmedo', 'Valdés', 'Urquiza'],
  },
  nordic: {
    first: ['Anders', 'Magnus', 'Henrik', 'Lars', 'Oskar', 'Viktor', 'Elias', 'Axel', 'Sindre', 'Mikkel', 'Rasmus', 'Jonas', 'Emil', 'Tobias'],
    last: ['Lindqvist', 'Haugland', 'Bergstrand', 'Ekholm', 'Sandvik', 'Thorsrud', 'Kjeldsen', 'Rosendahl', 'Nyström', 'Aasheim', 'Holmgaard', 'Strand', 'Vikander', 'Lunde'],
  },
  german: {
    first: ['Lukas', 'Felix', 'Jonas', 'Maximilian', 'Niklas', 'Bastian', 'Daan', 'Sem', 'Pieter', 'Wout', 'Arne', 'Moritz'],
    last: ['Brenninger', 'Hofstetter', 'Krautmann', 'Vogelsang', 'Lindemann', 'van Doorne', 'de Graaf', 'Verhulst', 'Schoonhoven', 'Wittekind', 'Achterberg', 'Engelhard'],
  },
  french: { first: ['Antoine', 'Baptiste', 'Clément', 'Hugo', 'Julien', 'Mathis', 'Romain', 'Victor'], last: ['Delacroix', 'Fontaine', 'Marchetti', 'Lemaire', 'Bouchard', 'Garnier', 'Rousselot', 'Chevalier'] },
  italian: { first: ['Lorenzo', 'Matteo', 'Edoardo', 'Filippo', 'Giacomo', 'Tommaso', 'Riccardo'], last: ['Benedetti', 'Ferraris', 'Galletti', 'Monteverdi', 'Pellegrini', 'Santoro', 'Vitale'] },
  japanese: { first: ['Haruto', 'Ren', 'Sota', 'Yuto', 'Kaito', 'Riku', 'Takumi', 'Daiki', 'Kenta', 'Shun'], last: ['Takeuchi', 'Morishita', 'Kanemura', 'Fujisawa', 'Hoshino', 'Nakagawa', 'Ishikura', 'Arakawa', 'Kurosaki', 'Okabe'] },
  korean: { first: ['Min-jun', 'Seo-jun', 'Ji-ho', 'Hyun-woo', 'Do-yoon', 'Jae-won', 'Tae-yang'], last: ['Kwon', 'Seo', 'Hwang', 'Jang', 'Moon', 'Baek', 'Yoo'] },
  chinese: { first: ['Wei', 'Hao', 'Jun', 'Zhen', 'Ming', 'Tian'], last: ['Zhou', 'Lin', 'Huang', 'Xu', 'Tang', 'Feng'] },
  thai: { first: ['Kittipat', 'Nattapong', 'Phakin', 'Surasak', 'Thanakorn'], last: ['Saengchai', 'Wongsakul', 'Rattanapong', 'Kongkaew', 'Boonmee'] },
  indian: { first: ['Arjun', 'Rohan', 'Vikram', 'Aditya', 'Kabir', 'Ishaan'], last: ['Mehra', 'Bhattacharya', 'Sethi', 'Rangarajan', 'Kapadia', 'Malhotra'] },
  african: { first: ['Chidi', 'Tunde', 'Kwame', 'Sipho', 'Thabo', 'Emeka', 'Kofi', 'Bongani'], last: ['Adeyemi', 'Mensah', 'Dlamini', 'Nkosi', 'Okafor', 'Boateng', 'Mokoena', 'Eze'] },
  portuguese: { first: ['Thiago', 'Gabriel', 'Rafael', 'Caio', 'Vitor', 'Bruno'], last: ['Albuquerque', 'Carvalho', 'Figueira', 'Moraes', 'Teixeira', 'Rezende'] },
};
export const COUNTRIES = [
  { code: 'USA', flag: '🇺🇸', names: 'anglo', w: 22, skin: [0, 1, 2, 3, 5, 6] }, { code: 'ENG', flag: '🏴󠁧󠁢󠁥󠁮󠁧󠁿', names: 'anglo', w: 7, skin: [0, 1, 2, 5] },
  { code: 'SCO', flag: '🏴󠁧󠁢󠁳󠁣󠁴󠁿', names: 'anglo', w: 4, skin: [0, 1] }, { code: 'IRL', flag: '🇮🇪', names: 'anglo', w: 3, skin: [0, 1] },
  { code: 'AUS', flag: '🇦🇺', names: 'anglo', w: 6, skin: [0, 1, 2] }, { code: 'CAN', flag: '🇨🇦', names: 'anglo', w: 4, skin: [0, 1, 2, 5] },
  { code: 'RSA', flag: '🇿🇦', names: 'anglo', w: 4, skin: [0, 1, 5, 6] }, { code: 'NZL', flag: '🇳🇿', names: 'anglo', w: 2, skin: [0, 1, 3] },
  { code: 'ESP', flag: '🇪🇸', names: 'spanish', w: 5, skin: [1, 2, 3] }, { code: 'ARG', flag: '🇦🇷', names: 'spanish', w: 3, skin: [1, 2, 3] },
  { code: 'MEX', flag: '🇲🇽', names: 'spanish', w: 3, skin: [2, 3, 4] }, { code: 'COL', flag: '🇨🇴', names: 'spanish', w: 2, skin: [2, 3, 4] },
  { code: 'CHI', flag: '🇨🇱', names: 'spanish', w: 1, skin: [2, 3] }, { code: 'SWE', flag: '🇸🇪', names: 'nordic', w: 4, skin: [0] },
  { code: 'NOR', flag: '🇳🇴', names: 'nordic', w: 2, skin: [0] }, { code: 'DEN', flag: '🇩🇰', names: 'nordic', w: 3, skin: [0, 1] },
  { code: 'GER', flag: '🇩🇪', names: 'german', w: 3, skin: [0, 1] }, { code: 'NED', flag: '🇳🇱', names: 'german', w: 2, skin: [0, 1] },
  { code: 'BEL', flag: '🇧🇪', names: 'german', w: 1, skin: [0, 1] }, { code: 'FRA', flag: '🇫🇷', names: 'french', w: 3, skin: [0, 1, 2, 5] },
  { code: 'ITA', flag: '🇮🇹', names: 'italian', w: 2, skin: [1, 2] }, { code: 'JPN', flag: '🇯🇵', names: 'japanese', w: 5, skin: [0, 1] },
  { code: 'KOR', flag: '🇰🇷', names: 'korean', w: 4, skin: [0, 1] }, { code: 'CHN', flag: '🇨🇳', names: 'chinese', w: 2, skin: [0, 1] },
  { code: 'THA', flag: '🇹🇭', names: 'thai', w: 2, skin: [2, 3] }, { code: 'IND', flag: '🇮🇳', names: 'indian', w: 2, skin: [3, 4, 5] },
  { code: 'NGR', flag: '🇳🇬', names: 'african', w: 1, skin: [5, 6, 7] }, { code: 'GHA', flag: '🇬🇭', names: 'african', w: 1, skin: [5, 6, 7] },
  { code: 'BRA', flag: '🇧🇷', names: 'portuguese', w: 2, skin: [1, 2, 3, 5] },
];
export const flagOf = (code) => (COUNTRIES.find((c) => c.code === code) || {}).flag || '🏳️';
export const SKINS = ['#ffdbac', '#f1c27d', '#e0ac69', '#c68642', '#a0673a', '#8d5524', '#5c3a1e', '#3d2716'];
export const HAIRS = ['#111111', '#2b1b10', '#5a3a1a', '#8a6a3a', '#c9a26b', '#b23a2e', '#d8d2c4', '#222222'];
export const SHIRTS = ['#f4f4f4', '#14213d', '#1f6fd1', '#d33a3a', '#2a9d8f', '#f2c230', '#7a4bd0', '#e87ab0', '#111111', '#ff7a1a', '#8fd3ff', '#3a7d44', '#b5179e', '#c8c8c8', '#6b2737', '#0f4c5c'];
export const PANTS = ['#2b2f38', '#e9e4d6', '#14213d', '#111111', '#8a8f98', '#c9b48a', '#f4f4f4', '#3b4a3f'];
export const TRIMS = ['#ffffff', '#111111', '#f2c230', '#14213d', '#d33a3a', '#2a9d8f'];

// a famous real tour name is never handed out, even by chance
const AVOID = new Set(['Adam Scott', 'Justin Rose', 'Jason Day', 'Shane Lowry', 'Tom Kim', 'Max Homa', 'Sam Burns', 'Rory McIlroy', 'Tiger Woods', 'Jack Nicklaus', 'Wyatt Worthington']);

const pick = (r, a) => a[Math.floor(r() * a.length)];
function pickCountry(r) {
  const tot = COUNTRIES.reduce((s, c) => s + c.w, 0);
  let x = r() * tot;
  for (const c of COUNTRIES) { x -= c.w; if (x <= 0) return c; }
  return COUNTRIES[0];
}
// play styles shift the ratings around the overall
const STYLES = {
  bomber: { pow: 7, acc: -6, ctl: -1, sht: -2, put: 0, rec: 3, men: 0 },
  plotter: { pow: -6, acc: 7, ctl: 4, sht: 1, put: 1, rec: -2, men: 2 },
  wizard: { pow: -3, acc: -1, ctl: 2, sht: 7, put: 3, rec: 4, men: 0 },
  putter: { pow: -2, acc: 0, ctl: 0, sht: 2, put: 7, rec: -1, men: 2 },
  allround: { pow: 1, acc: 1, ctl: 1, sht: 1, put: 1, rec: 1, men: 1 },
  grinder: { pow: -2, acc: 2, ctl: 1, sht: 2, put: 1, rec: 3, men: 5 },
};
export const STYLE_NAME = { bomber: 'Bomber', plotter: 'Fairway finder', wizard: 'Short-game wizard', putter: 'Flat stick', allround: 'All-rounder', grinder: 'Grinder' };

export const overall = (a) => Math.round(a.pow * 0.17 + a.acc * 0.18 + a.ctl * 0.15 + a.sht * 0.15 + a.put * 0.18 + a.rec * 0.08 + a.men * 0.09);
const r99 = (v) => clamp(Math.round(v), 35, 99);

// a golfer of about the given overall
export function makeGolferRec(target, r, extra = {}) {
  const c = extra.country ? COUNTRIES.find((k) => k.code === extra.country) || pickCountry(r) : pickCountry(r);
  const N = NAMES[c.names];
  let first, last;
  do { first = pick(r, N.first); last = pick(r, N.last); } while (AVOID.has(`${first} ${last}`));
  const style = extra.style || pick(r, Object.keys(STYLES));
  const attr = {};
  for (const k of ATTR) attr[k] = r99(target + STYLES[style][k] + (r() - 0.5) * 7);
  const skin = SKINS[pick(r, c.skin)];
  const dark = SKINS.indexOf(skin) >= 4;
  const age = 21 + Math.floor(r() * 21);
  const grey = age > 37 && r() < 0.5;
  return {
    id: extra.id || `G${Math.floor(r() * 1e9).toString(36)}`,
    first, last, name: `${first[0]}. ${last}`, full: `${first} ${last}`, country: c.code, flag: c.flag, age, style, attr, ovr: overall(attr),
    look: { first, last, skin, hair: grey ? '#9a958c' : dark ? pick(r, ['#111111', '#1a1a1a', '#222222']) : pick(r, HAIRS), hairStyle: r() < 0.08 ? 0 : 1 + Math.floor(r() * 16), beard: r() < 0.55 ? 0 : r() < 0.7 ? 1 : 2, height: 1.7 + r() * 0.24 },
    outfit: makeOutfit(r),
  };
}
export function makeOutfit(r) {
  const shirt = pick(r, SHIRTS);
  let pants = pick(r, PANTS);
  if (pants === shirt) pants = '#2b2f38';
  const light = (h) => { const n = parseInt(h.slice(1), 16); return ((n >> 16) & 255) * 0.3 + ((n >> 8) & 255) * 0.59 + (n & 255) * 0.11 > 150; };
  return { shirt, pants, trim: light(shirt) ? pick(r, ['#14213d', '#111111', '#d33a3a', '#1f6fd1']) : pick(r, ['#ffffff', '#f2c230', '#c8c8c8']), pattern: r() < 0.6 ? 0 : 1 + Math.floor(r() * 4), patternColor: pick(r, TRIMS), shoe: r() < 0.6 ? '#f4f4f4' : pick(r, ['#111111', '#6b4a2b', '#14213d']), sole: '#e6e6e6', belt: light(pants) ? '#2b1d12' : '#111111', sock: '#f0f0f0' };
}

// The world of golfers, by tour: the Power Play Tour (the best), the International Series and the Challenger Tour
let WORLD = null;
export function world() {
  if (WORLD) return WORLD;
  const r = rng(hash32('golf-world', 2027));
  const list = [];
  const taken = new Set();
  const add = (n, lo, hi, tour) => {
    for (let i = 0; i < n; i++) {
      // a few stars at the top, the rest spread down to the tour's floor (and no two players share a name)
      const u = Math.pow(i / n, 0.75);
      let g;
      do g = makeGolferRec(hi - (hi - lo) * u + (r() - 0.5) * 2, r, { id: `${tour}${i}` }); while (taken.has(g.full) || taken.has(g.name));
      taken.add(g.full); taken.add(g.name);
      g.tour = tour;
      list.push(g);
    }
  };
  add(90, 77, 93, 'ppt');
  add(50, 72, 84, 'intl');
  add(70, 64, 77, 'chl');
  // ranking points to start from: the better the golfer, the more they've earned
  for (const g of list) g.pts = Math.max(0, Math.round(Math.pow(Math.max(0, g.ovr - 60), 2.1) * (0.7 + r() * 0.6)));
  WORLD = list;
  return list;
}
export const golferById = (id) => world().find((g) => g.id === id);
// a playing partner or opponent of about a strength (from the world, so the names stay consistent)
export function opponents(n, target, seed = Math.random() * 1e9, exclude = []) {
  const r = rng(hash32('opp', seed));
  const pool = world().filter((g) => !exclude.includes(g.id)).sort((a, b) => Math.abs(a.ovr - target) - Math.abs(b.ovr - target)).slice(0, Math.max(n * 4, 12));
  const out = [];
  while (out.length < n && pool.length) out.push(pool.splice(Math.floor(r() * pool.length), 1)[0]);
  return out;
}

// everyone plays with the same golfer online, so a round between friends is down to how they swing
export const ONLINE_ATTR = { pow: 84, acc: 83, ctl: 82, sht: 82, put: 83, rec: 80, men: 80 };
