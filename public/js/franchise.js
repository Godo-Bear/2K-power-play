// Franchise mode: your own team in the league. You name it, pick its colours and logo, and it takes the place of one
// of the sixteen teams (so the schedule, standings, playoffs, awards and the All-Star break all work as in a Season).
// You run the roster under a salary cap: sign free agents, release players, trade with the other teams. Every summer
// players age (young ones improve, veterans fade), there is a rookie draft (worst record picks first) and a new class
// of free agents. Saved under 'pph-franchise' through the Season save.
import { TEAMS, makePlayer, POSITION_NAMES, overallOf } from './data.js';
import * as Season from './season.js';

export const CAP = 100;                 // salary cap, in millions
export const ROSTER_MIN = 10, ROSTER_MAX = 12;
const rnd = Math.random;
const ri = (a, b) => a + Math.floor(rnd() * (b - a + 1));

// Salary from overall (and a little less for older players): 70 OVR about $1M, 80 about $8M, 90 about $20M
export const salaryOf = (p) => Math.max(1, Math.round((Math.pow(Math.max(0, p.ovr - 62), 1.75) / 20) * (p.age >= 32 ? 0.8 : 1)));
const withMoney = (p) => ({ ...p, salary: salaryOf(p) });
const gen = (pos, ovr, age, extra = {}) => withMoney(makePlayer(pos, ovr, rnd, { age, pot: Math.max(ovr, Math.min(96, ovr + (age <= 22 ? ri(4, 14) : age <= 25 ? ri(1, 6) : 0))), ...extra }));
export const payroll = (s) => s.roster.reduce((t, p) => t + (p.salary || 0), 0);
export const teamOvr = (roster) => Math.round(lineup(roster).slice(0, 5).reduce((t, p) => t + p.ovr, 0) / 5 * 0.75 + lineup(roster).slice(5, 10).reduce((t, p) => t + p.ovr, 0) / Math.max(1, Math.min(5, roster.length - 5)) * 0.25);

// Best starter at each position, then the best of the rest on the bench
export function lineup(roster) {
  const left = roster.slice();
  const starters = [];
  for (const pos of POSITION_NAMES) {
    const pick = left.filter((p) => p.pos === pos).sort((a, b) => b.ovr - a.ovr)[0] || left.slice().sort((a, b) => b.ovr - a.ovr)[0];
    if (pick) { starters.push(pick); left.splice(left.indexOf(pick), 1); }
  }
  return [...starters.map((p) => ({ ...p, bench: false })), ...left.sort((a, b) => b.ovr - a.ovr).map((p) => ({ ...p, bench: true }))];
}

// ---------- A new franchise ----------
export function newFranchise({ city, name, id, primary, secondary, accent, logo, replace, diff, q }) {
  const s = Season.newSeason({ kind: 'franchise', team: replace, diff, q, slot: 1 });
  s.custom = { id, city, name, primary, secondary, accent, logo, homeStyle: 'color' };
  // An expansion roster: two players at each position, solid but not stars, leaving cap room to sign some
  s.roster = [];
  for (const pos of POSITION_NAMES) { s.roster.push(gen(pos, ri(76, 81), ri(23, 30))); s.roster.push(gen(pos, ri(70, 75), ri(21, 31))); }
  s.leagueRosters = {};
  s.fa = freeAgentClass();
  s.history = [];
  s.offseason = null;
  Season.save(s);
  return s;
}
export function freeAgentClass() {
  const out = [];
  for (let i = 0; i < 18; i++) out.push(gen(POSITION_NAMES[i % 5], ri(i < 3 ? 85 : 72, i < 3 ? 90 : 84), ri(22, 34)));
  return out.sort((a, b) => b.ovr - a.ovr);
}

// ---------- Putting the franchise into the league (and taking it out again) ----------
// While a franchise is open, the league table in memory has your team in its slot and any traded rosters swapped in.
let backup = null;
export function apply(s) {
  restore();
  backup = {};
  const keep = (i) => { if (!backup[i]) backup[i] = { ...TEAMS[i], roster: TEAMS[i].roster }; };
  keep(s.team);
  const mine = lineup(s.roster);
  Object.assign(TEAMS[s.team], s.custom, { roster: mine, ovr: teamOvr(s.roster) });
  for (const [i, r] of Object.entries(s.leagueRosters || {})) { keep(Number(i)); TEAMS[i].roster = r; TEAMS[i].ovr = teamOvr(r); }
}
export function restore() {
  if (!backup) return;
  for (const [i, t] of Object.entries(backup)) { for (const k of Object.keys(TEAMS[i])) if (!(k in t)) delete TEAMS[i][k]; Object.assign(TEAMS[i], t); }
  backup = null;
}
export const isApplied = () => !!backup;

// ---------- Roster moves ----------
export function canSign(s, p) {
  if (s.roster.length >= ROSTER_MAX) return 'Your roster is full (12). Release someone first.';
  if (payroll(s) + p.salary > CAP) return `Over the cap: you have $${CAP - payroll(s)}M of room.`;
  return '';
}
export function sign(s, i) {
  const p = s.fa[i];
  if (!p || canSign(s, p)) return false;
  s.fa.splice(i, 1); s.roster.push({ ...p, bench: true });
  Season.save(s); apply(s);
  return true;
}
export function release(s, i) {
  if (s.roster.length <= ROSTER_MIN) return false;
  const [p] = s.roster.splice(i, 1);
  s.fa.push(p); s.fa.sort((a, b) => b.ovr - a.ovr);
  Season.save(s); apply(s);
  return true;
}
// What the CPU thinks a player is worth: his overall, more if young with room to grow
export const tradeValue = (p) => p.ovr + Math.max(0, 27 - (p.age || 27)) * 0.6 + Math.max(0, ((p.pot || p.ovr) - p.ovr)) * 0.25;
export function leagueRoster(s, i) {
  return (s.leagueRosters && s.leagueRosters[i]) || TEAMS[i].roster.map((p) => ({ ...p, age: p.age || 24 + ((p.number || 0) % 10), salary: p.salary || salaryOf(p) }));
}
// A one-for-one trade. The other team says yes when it gets at least as much value back, and your cap still works.
export function proposeTrade(s, myIdx, teamIdx, theirIdx) {
  const mine = s.roster[myIdx], theirs = leagueRoster(s, teamIdx)[theirIdx];
  if (!mine || !theirs) return { ok: false, why: 'Pick a player on each side.' };
  if (payroll(s) - (mine.salary || 0) + salaryOf(theirs) > CAP) return { ok: false, why: `That puts you over the $${CAP}M cap.` };
  const give = tradeValue(mine), get = tradeValue(theirs);
  if (give + 1 < get) return { ok: false, why: `${TEAMS[teamIdx].name} say no: they want more for ${theirs.first} ${theirs.last}.` };
  const r = leagueRoster(s, teamIdx).slice();
  r[theirIdx] = { ...mine, bench: theirs.bench };
  s.leagueRosters = { ...(s.leagueRosters || {}), [teamIdx]: r };
  s.roster[myIdx] = { ...theirs, salary: salaryOf(theirs), bench: true };
  s.history = [...(s.history || []), { year: s.year, text: `Traded ${mine.first} ${mine.last} to ${TEAMS[teamIdx].city} for ${theirs.first} ${theirs.last}` }].slice(-30);
  Season.save(s); apply(s);
  return { ok: true };
}

// ---------- The summer: aging, the rookie draft, free agency ----------
function develop(p) {
  const age = (p.age || 26) + 1;
  const d = age <= 23 ? ri(2, 5) : age <= 27 ? ri(0, 3) : age <= 30 ? ri(-1, 1) : age <= 33 ? ri(-3, 0) : ri(-5, -2);
  const room = (p.pot || p.ovr + 2) - p.ovr;
  const step = d > 0 ? Math.min(d, Math.max(0, room) + 1) : d;
  const ratings = {};
  for (const [k, v] of Object.entries(p.ratings)) ratings[k] = Math.max(40, Math.min(99, v + step + (rnd() < 0.3 ? (rnd() < 0.5 ? -1 : 1) : 0)));
  const ovr = overallOf(ratings);
  return { ...p, age, ratings, ovr, salary: salaryOf({ ...p, ovr, age }) };
}
// Season over: start the summer. Returns the new year's save (the season engine rolls the schedule over).
export function startOffseason(s) {
  const n = Season.nextYear(s);
  n.custom = s.custom;
  const changes = s.roster.map((p) => { const q = develop(p); return { name: `${p.first} ${p.last}`, from: p.ovr, to: q.ovr, age: q.age, p: q }; });
  n.roster = changes.map((c) => c.p);
  n.leagueRosters = {};
  for (const [i, r] of Object.entries(s.leagueRosters || {})) n.leagueRosters[i] = r.map(develop);
  n.history = s.history || [];
  n.offers = []; n.signings = [];
  // The draft order: worst record first. You get one pick in each of two rounds.
  const order = Season.standings(s).map((x) => x.team).reverse();
  const slot = order.indexOf(s.team);
  const cls = [];
  for (let i = 0; i < 32; i++) cls.push(gen(POSITION_NAMES[i % 5], ri(62, i < 4 ? 78 : 73), ri(19, 22)));
  cls.sort((a, b) => tradeValue(b) - tradeValue(a));
  n.offseason = { step: 'draft', changes: changes.map(({ p: _p, ...c }) => c), order, picks: [slot, order.length + slot], made: 0, cls, taken: [] };
  n.fa = freeAgentClass();
  Season.save(n);
  return n;
}
// The CPU teams pick (best available) until it's your turn. Returns true when it's you.
export function draftAdvance(s) {
  const o = s.offseason;
  if (!o || o.step !== 'draft') return false;
  const myTurn = o.picks[o.made];
  while (o.taken.length < myTurn && o.taken.length < o.cls.length) {
    const best = o.cls.findIndex((p, i) => !o.taken.includes(i));
    o.taken.push(best);
  }
  Season.save(s);
  return myTurn != null;
}
export function draftPick(s, i) {
  const o = s.offseason;
  if (!o || o.taken.includes(i)) return false;
  o.taken.push(i);
  const p = o.cls[i];
  const rookie = { ...p, salary: Math.max(1, Math.round(p.salary * 0.5)), rookie: s.year, bench: true };
  if (s.roster.length >= ROSTER_MAX) s.roster.sort((a, b) => a.ovr - b.ovr).shift();   // a full roster lets its lowest player go
  s.roster.push(rookie);
  s.history = [...(s.history || []), { year: s.year, text: `Drafted ${p.first} ${p.last} (${p.pos}, ${p.ovr} OVR, age ${p.age})` }].slice(-30);
  o.made++;
  if (o.made >= o.picks.length) o.step = 'fa';
  Season.save(s); apply(s);
  return true;
}
export function finishOffseason(s) { s.offseason = null; Season.save(s); apply(s); }
