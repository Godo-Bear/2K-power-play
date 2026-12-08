// Daily challenges: three a day, the same for everyone (picked from the date). Each one is done in a single game and
// pays Power Pass XP and coins; finishing all three pays a bonus. Targets are set for 2-minute quarters and scale with
// the game's length, so a short game is not impossible and a long one is not free. Saved under 'pph-daily'.

const KEY = 'pph-daily';
export const XP_EACH = 120, COINS_EACH = 30, XP_ALL = 150, COINS_ALL = 50;

// What a challenge counts, from the finished game (u = your team, o = the other team)
const POOL = [
  { id: 'threes', min: 4, max: 7, text: (n) => `Make ${n} threes in a game`, icon: '🎯', val: (g) => sum(g.user, 'tpm') },
  { id: 'dunks', min: 2, max: 4, text: (n) => `Throw down ${n} dunks in a game`, icon: '🔥', val: (g) => g.tally ? g.tally.dunks : 0 },
  { id: 'blocks', min: 2, max: 4, text: (n) => `Block ${n} shots in a game`, icon: '🛑', val: (g) => sum(g.user, 'blk') },
  { id: 'steals', min: 3, max: 5, text: (n) => `Get ${n} steals in a game`, icon: '✋', val: (g) => sum(g.user, 'stl') },
  { id: 'assists', min: 7, max: 12, text: (n) => `Dish ${n} assists in a game`, icon: '🤝', val: (g) => sum(g.user, 'ast') },
  { id: 'margin', min: 6, max: 12, text: (n) => `Win by ${n} or more`, icon: '💪', val: (g) => g.user.score - g.other(g.user).score, win: true },
  { id: 'scorer', min: 14, max: 22, text: (n) => `Score ${n} points with one player`, icon: '⭐', val: (g) => Math.max(...everyone(g.user).map((p) => p.stats.pts)) },
  { id: 'boards', min: 16, max: 24, text: (n) => `Grab ${n} rebounds as a team`, icon: '🙌', val: (g) => sum(g.user, 'reb') },
  { id: 'clean', min: 0, max: 0, text: () => 'Win without your team fouling out anyone', icon: '🧼', val: (g) => (everyone(g.user).some((p) => p.stats.pf >= 6) ? 0 : 1), win: true, fixed: 1 },
  { id: 'pro', min: 0, max: 0, text: () => 'Win a game on All-Star or Hall of Fame', icon: '🏆', val: (g) => (['allstar', 'hof'].includes(g.opts.difficulty) ? 1 : 0), win: true, fixed: 1 },
];
const everyone = (t) => [...t.players, ...t.bench];
const sum = (t, k) => everyone(t).reduce((a, p) => a + (p.stats[k] || 0), 0);

export const today = () => new Date().toISOString().slice(0, 10);
function rng(seed) { let s = seed >>> 0; return () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const dayNum = (d) => Math.floor(Date.parse(`${d}T00:00:00Z`) / 86400000);

// Today's three challenges
export function challenges(day = today()) {
  const r = rng(dayNum(day) * 7919 + 17);
  const pool = POOL.slice();
  const out = [];
  while (out.length < 3 && pool.length) {
    const c = pool.splice(Math.floor(r() * pool.length), 1)[0];
    const n = c.fixed ?? Math.round(c.min + r() * (c.max - c.min));
    out.push({ id: c.id, n, text: c.text(n), icon: c.icon });
  }
  return out;
}

export function load() {
  let s = null;
  try { s = JSON.parse(localStorage.getItem(KEY) || 'null'); } catch { s = null; }
  if (!s || s.day !== today()) s = { day: today(), done: [], best: {}, all: false };
  return s;
}
const save = (s) => { try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* storage full */ } };

// The game length factor: targets are for 2-minute quarters
const scaleOf = (g) => {
  if (g.opts.street) return 0.7;
  const q = Number(g.opts.quarterMinutes) || 2;
  return Math.max(0.6, Math.min(1.8, q / 2));
};
export const targetFor = (c, scale = 1) => (c.n <= 1 ? c.n : Math.max(1, Math.round(c.n * scale)));

// Checks a finished game. Returns the XP parts and coins for anything newly completed
export function check(g, won) {
  const s = load();
  const scale = scaleOf(g);
  const parts = [];
  let coins = 0;
  const newly = [];
  for (const c of challenges(s.day)) {
    if (s.done.includes(c.id)) continue;
    const def = POOL.find((p) => p.id === c.id);
    let v = 0;
    try { v = def.val(g); } catch { v = 0; }
    if (def.win && !won) v = Math.min(v, targetFor(c, scale) - 1);
    s.best[c.id] = Math.max(s.best[c.id] || 0, Math.min(v, targetFor(c, scale)), 0);
    if (v >= targetFor(c, scale)) { s.done.push(c.id); newly.push(c); parts.push([`Daily: ${c.text.replace(/\d+/, String(targetFor(c, scale)))}`, XP_EACH]); coins += COINS_EACH; }
  }
  if (!s.all && s.done.length >= 3) { s.all = true; parts.push(['All 3 daily challenges', XP_ALL]); coins += COINS_ALL; }
  save(s);
  return { parts, coins, newly };
}

// For the home screen: today's challenges with progress (against 2-minute-quarter targets)
export function status() {
  const s = load();
  const list = challenges(s.day).map((c) => ({ ...c, done: s.done.includes(c.id), best: s.best[c.id] || 0 }));
  const end = new Date(); end.setUTCHours(24, 0, 0, 0);
  return { list, all: s.all, msLeft: end - Date.now() };
}
