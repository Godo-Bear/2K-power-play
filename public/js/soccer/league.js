// Leagues and squads for the soccer modes: fixtures, results simulated from team strength, tables, top scorers,
// seasons with promotion and relegation, players who grow and age, and transfers. Pure functions, no DOM.
import { CLUBS, clubById, squadOf, bestXI, teamRating, valueOf, wageOf, ATT, kitsFor } from './sim/clubs.js';
import { FORMATIONS, FITS } from './sim/core.js';

export const YEAR0 = 2027;

// ---------- Random numbers you can repeat ----------
export function rng(seed) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
export function hash(s) { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; }
const poisson = (lam, r) => { const L = Math.exp(-lam); let k = 0, p = 1; do { k++; p *= r(); } while (p > L && k < 12); return k - 1; };

// ---------- Players over the years ----------
// A player `years` seasons on: young players grow toward their potential, players past 30 slow down. The same every time.
export function grown(base, years) {
  if (!years) return base;
  const p = { ...base, att: { ...base.att }, gk: base.gk ? { ...base.gk } : null };
  const r = rng(hash(`grow:${base.id}`));
  let ovr = base.ovr;
  for (let y = 1; y <= years; y++) {
    const age = base.age + y;
    let d;
    if (age <= 21) d = Math.round((p.pot - ovr) * (0.22 + r() * 0.22));
    else if (age <= 24) d = Math.round((p.pot - ovr) * (0.15 + r() * 0.2));
    else if (age <= 29) d = Math.round(r() * 2.4 - 0.8);
    else if (age <= 32) d = -Math.round(r() * 2.6);
    else d = -1 - Math.round(r() * 3);
    ovr = Math.max(40, Math.min(p.pot + (age <= 24 ? 0 : 1), ovr + d));
  }
  const dd = ovr - base.ovr;
  for (const k of ATT) p.att[k] = Math.max(25, Math.min(99, p.att[k] + dd));
  if (p.gk) for (const k of Object.keys(p.gk)) p.gk[k] = Math.max(25, Math.min(99, p.gk[k] + dd));
  p.age = base.age + years;
  p.ovr = Math.max(25, Math.min(99, base.ovr + dd));
  p.pot = Math.max(p.ovr, p.pot);
  p.value = valueOf(p); p.wage = wageOf(p);
  return p;
}

// ---------- The world: every club's squad in a given season, after transfers ----------
// world = { year (seasons since the start), moves: { playerId: clubId }, extra: { playerId: record } (a career player) }
export function allPlayers(world = {}) {
  const yrs = world.year || 0;
  const out = [];
  for (const c of CLUBS) for (const p of squadOf(c)) out.push(grown(p, yrs));
  for (const p of Object.values(world.extra || {})) out.push(p);
  return out;
}
export function squadIn(world, clubId) {
  const yrs = world.year || 0, moves = world.moves || {};
  const out = [];
  for (const c of CLUBS) for (const p of squadOf(c)) { const at = moves[p.id] || p.club; if (at === clubId) out.push(at === p.club ? grown(p, yrs) : { ...grown(p, yrs), club: at }); }
  for (const p of Object.values(world.extra || {})) if ((moves[p.id] || p.club) === clubId) out.push({ ...p, club: moves[p.id] || p.club });
  return out;
}
export function clubOf(world, p) { return (world.moves || {})[p.id] || p.club; }

// ---------- A team ready for the match engine ----------
// o: { formation, lineup (ids, optional), cpu, diff, mentality, press, kit, gkKit, force (a player who must start) }
export function teamFor(club, squad, o = {}) {
  const formation = FORMATIONS[o.formation] ? o.formation : club.form || '4-3-3';
  let lineup = null;
  if (o.lineup && o.lineup.length === 11) {
    lineup = o.lineup.map((id) => squad.find((p) => p.id === id) || null);
    if (lineup.some((p) => !p) || new Set(o.lineup).size !== 11) lineup = null;
  }
  if (!lineup) lineup = bestXI(squad, formation, o.unavailable);
  if (o.force) {
    const me = squad.find((p) => p.id === o.force);
    if (me && !lineup.includes(me)) {
      const slots = FORMATIONS[formation];
      // the slot that suits him best (his own position first)
      let best = -1, bv = 99;
      slots.forEach((s, i) => { if (i === 0 && me.pos !== 'GK') return; const f = (FITS[s[0]] || [s[0]]).indexOf(me.pos); const v = f < 0 ? 50 : f; if (v < bv) { bv = v; best = i; } });
      if (best < 0) best = me.pos === 'GK' ? 0 : slots.length - 1;
      lineup[best] = me;
    }
  }
  const bench = squad.filter((p) => !lineup.includes(p)).sort((a, b) => b.ovr - a.ovr);
  // a keeper on the bench, then the best of the rest
  const gk = bench.find((p) => p.pos === 'GK');
  const subs = (gk ? [gk, ...bench.filter((p) => p !== gk)] : bench).slice(0, 9);
  return { club, lineup, bench: subs, formation, kit: o.kit, gkKit: o.gkKit, cpu: o.cpu !== false, diff: o.diff || 'pro', mentality: o.mentality ?? 0, press: o.press ?? 0.5, subs: 5 };
}
// The two teams of an online match, from the setup's numbers: the server and every browser build exactly the same
// setup: { home, away (club numbers), seats: [{ slot, side: 'home'|'away' }] }
export function onlineTeams(setup) {
  const H = CLUBS[setup.home], A = CLUBS[setup.away];
  const kits = kitsFor(H, A);
  const seats = setup.seats || [];
  const humanOn = (side) => seats.some((x) => x.side === side);
  return [
    teamFor(H, squadOf(H), { kit: kits.home, gkKit: kits.homeGK, cpu: !humanOn('home'), diff: 'pro' }),
    teamFor(A, squadOf(A), { kit: kits.away, gkKit: kits.awayGK, cpu: !humanOn('away'), diff: 'pro' }),
  ];
}
export function strengthOf(squad, formation) { return teamRating(bestXI(squad, formation), formation); }

// ---------- Fixtures: every club plays every other twice (the circle method) ----------
export function fixtures(ids, seed) {
  const r = rng(seed);
  const list = ids.slice();
  for (let i = list.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [list[i], list[j]] = [list[j], list[i]]; }
  if (list.length % 2) list.push(null);
  const n = list.length, half = [];
  for (let round = 0; round < n - 1; round++) {
    const games = [];
    for (let i = 0; i < n / 2; i++) {
      const a = list[i], b = list[n - 1 - i];
      if (a && b) games.push(round % 2 === 0 ? [a, b] : [b, a]);
    }
    half.push(games);
    list.splice(1, 0, list.pop());
  }
  return [...half, ...half.map((g) => g.map(([a, b]) => [b, a]))];
}

// ---------- Results ----------
// A result from two strengths (0-99): goals are Poisson, the home side gets a small edge
export function simScore(hs, as, r) {
  const d = (hs - as) / 9;
  const lh = Math.max(0.2, 1.42 * Math.exp(d * 0.55)), la = Math.max(0.2, 1.12 * Math.exp(-d * 0.55));
  return [poisson(lh, r), poisson(la, r)];
}
// Who scored, weighted by position and shooting
const POS_W = { ST: 5, LW: 3.4, RW: 3.4, CAM: 3, LM: 2.3, RM: 2.3, CM: 1.4, CDM: 0.7, LB: 0.5, RB: 0.5, CB: 0.55, GK: 0.01 };
export function pickScorers(lineup, n, r) {
  const out = [];
  const w = lineup.map((p) => (POS_W[p.pos] || 1) * Math.pow(Math.max(30, p.att.sho) / 70, 2.2));
  const tot = w.reduce((a, b) => a + b, 0);
  for (let k = 0; k < n; k++) {
    let x = r() * tot, i = 0;
    while (i < w.length - 1 && x > w[i]) { x -= w[i]; i++; }
    out.push(lineup[i]);
  }
  return out;
}

// ---------- Tables ----------
export const newRow = () => ({ p: 0, w: 0, d: 0, l: 0, gf: 0, ga: 0, pts: 0, form: '' });
export function record(table, h, a, hg, ag) {
  const H = table[h] || (table[h] = newRow()), A = table[a] || (table[a] = newRow());
  H.p++; A.p++; H.gf += hg; H.ga += ag; A.gf += ag; A.ga += hg;
  const res = hg > ag ? ['W', 'L'] : hg < ag ? ['L', 'W'] : ['D', 'D'];
  [[H, res[0]], [A, res[1]]].forEach(([R, x]) => { if (x === 'W') { R.w++; R.pts += 3; } else if (x === 'D') { R.d++; R.pts++; } else R.l++; R.form = (R.form + x).slice(-5); });
}
export function standings(table) {
  return Object.entries(table).sort(([ia, a], [ib, b]) => b.pts - a.pts || (b.gf - b.ga) - (a.gf - a.ga) || b.gf - a.gf || ia.localeCompare(ib));
}

// ---------- A season: both divisions, played round by round ----------
// divOf: { clubId: 1 | 2 } (who is in which division this year)
export function newSeason(year, divOf, seed) {
  const divs = {};
  for (const d of [1, 2]) {
    const ids = CLUBS.filter((c) => (divOf[c.id] || c.div) === d).map((c) => c.id);
    const table = {};
    for (const id of ids) table[id] = newRow();
    divs[d] = { ids, rounds: fixtures(ids, seed + d * 7919), results: [], table };
  }
  return { year, seed, round: 0, divs, scorers: {}, assists: {}, done: false };
}
export const roundsIn = (S) => Math.max(S.divs[1].rounds.length, S.divs[2].rounds.length);
export const divOfClub = (S, id) => (S.divs[1].ids.includes(id) ? 1 : 2);
export function fixtureFor(S, clubId) {
  const d = divOfClub(S, clubId), rd = S.divs[d].rounds[S.round];
  if (!rd) return null;
  const g = rd.find(([h, a]) => h === clubId || a === clubId);
  return g ? { home: g[0], away: g[1], div: d } : null;
}
// Play out the current round. played: { div, home, away, hg, ag, scorers: [{id, name, club}], assists } for the user's game
export function playRound(S, world, played = null) {
  if (S.done) return;
  const r = rng(S.seed * 31 + S.round * 977 + 13);
  for (const d of [1, 2]) {
    const D = S.divs[d], games = D.rounds[S.round] || [];
    const res = [];
    for (const [h, a] of games) {
      let hg, ag, sc = [];
      if (played && played.div === d && played.home === h && played.away === a) {
        hg = played.hg; ag = played.ag; sc = played.scorers || [];
        for (const x of played.assists || []) addTally(S.assists, x);
      } else {
        const hs = squadIn(world, h), as = squadIn(world, a);
        const hc = clubById(h), ac = clubById(a);
        const hx = bestXI(hs, hc.form), ax = bestXI(as, ac.form);
        [hg, ag] = simScore(teamRating(hx, hc.form) + 1.5, teamRating(ax, ac.form), r);
        sc = [...pickScorers(hx, hg, r).map((p) => ({ id: p.id, name: `${p.first[0]}. ${p.last}`, club: h })), ...pickScorers(ax, ag, r).map((p) => ({ id: p.id, name: `${p.first[0]}. ${p.last}`, club: a }))];
      }
      record(D.table, h, a, hg, ag);
      for (const x of sc) addTally(S.scorers, x);
      res.push([hg, ag]);
    }
    D.results[S.round] = res;
  }
  S.round++;
  if (S.round >= roundsIn(S)) S.done = true;
}
function addTally(T, x) { const k = x.id; const e = T[k] || (T[k] = { n: 0, name: x.name, club: x.club }); e.n++; e.club = x.club; }
export function topList(T, n = 10) { return Object.entries(T).sort((a, b) => b[1].n - a[1].n).slice(0, n); }
// Who goes up and who goes down: the top two of the second division swap with the bottom two of the first
export function nextDivisions(S) {
  const t1 = standings(S.divs[1].table).map(([id]) => id), t2 = standings(S.divs[2].table).map(([id]) => id);
  const divOf = {};
  for (const id of t1) divOf[id] = 1;
  for (const id of t2) divOf[id] = 2;
  const down = t1.slice(-2), up = t2.slice(0, 2);
  for (const id of down) divOf[id] = 2;
  for (const id of up) divOf[id] = 1;
  return { divOf, up, down, champion: t1[0], champion2: t2[0] };
}
export function positionOf(S, clubId) {
  const d = divOfClub(S, clubId);
  return standings(S.divs[d].table).findIndex(([id]) => id === clubId) + 1;
}

// ---------- Transfers ----------
// What a club asks for a player: his value, more for one of their best, less for a squad player
export function askingPrice(world, p) {
  const sq = squadIn(world, clubOf(world, p));
  const better = sq.filter((q) => q.pos === p.pos && q.ovr > p.ovr).length;
  const k = better === 0 ? 1.45 : better === 1 ? 1.15 : 0.95;
  return Math.max(0.1, Math.round(p.value * k * 10) / 10);
}
export function sellPrice(p) { return Math.max(0.05, Math.round(p.value * 0.85 * 10) / 10); }
export const money = (m) => (m >= 1 ? `€${m >= 100 ? Math.round(m) : m.toFixed(1)}M` : `€${Math.round(m * 1000)}K`);
