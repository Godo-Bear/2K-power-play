// Franchise mode: your own team in the league. You name it, pick its colours and logo, and it takes the place of one
// of the sixteen teams (so the schedule, standings, playoffs, awards and the All-Star break all work as in a Season).
// You run the roster under a salary cap: sign free agents, release players, trade with the other teams (several players
// at a time, with team cash to sweeten a deal; a career can trade its teammates the same way). Every summer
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
  s.cash = Season.FRANCHISE_START_CASH;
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
// A career keeps its traded rosters the same way (its team ratings move by what the trades changed, from the originals).
let backup = null;
export function apply(s) {
  restore();
  backup = {};
  const keep = (i) => { if (!backup[i]) backup[i] = { ...TEAMS[i], roster: TEAMS[i].roster }; };
  if (s.kind === 'franchise') {
    keep(s.team);
    const mine = lineup(s.roster);
    Object.assign(TEAMS[s.team], s.custom, { roster: mine, ovr: teamOvr(s.roster) });
  }
  for (const [i, r] of Object.entries(s.leagueRosters || {})) {
    keep(Number(i));
    const was = backup[i];
    TEAMS[i].roster = r;
    TEAMS[i].ovr = s.kind === 'franchise' ? teamOvr(r) : Math.max(60, Math.min(97, was.ovr + teamOvr(r) - teamOvr(was.roster)));
  }
  Season.scaledCache.clear();
}
export function restore() {
  if (!backup) return;
  for (const [i, t] of Object.entries(backup)) { for (const k of Object.keys(TEAMS[i])) if (!(k in t)) delete TEAMS[i][k]; Object.assign(TEAMS[i], t); }
  backup = null;
  Season.scaledCache.clear();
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
// ---------- Trades ----------
// Several players can go each way, and money can sweeten a deal: team cash in a franchise ($M, earned from games), your
// Rep Points in a career (you trade your teammates, never yourself). The other team weighs what it gets: stars count for
// much more than role players (three bench players don't buy an All-Star), and money can only cover part of a gap.
export const TRADE_MONEY = {
  franchise: { step: 1, per: 6, fmt: (v) => `$${v}M`, name: 'team cash' },
  career: { step: 5, per: 0.6, fmt: (v) => `◆${v}`, name: 'Rep Points' },
};
const moneyKind = (s) => (s.kind === 'franchise' ? TRADE_MONEY.franchise : TRADE_MONEY.career);
export const tradeMoney = moneyKind;
export const cashOf = (s) => (s.kind === 'franchise' ? (s.cash ?? Season.FRANCHISE_START_CASH) : Math.max(0, (s.career && s.career.rp) || 0));
const CASH_SHARE = 0.35;      // money covers at most this much of what they give up
const TOLERANCE = 4;          // a deal this close is fair enough
const weight = (p) => Math.pow(Math.max(1, tradeValue(p) - 60), 1.6);
const nameOf = (p) => `${p.first} ${p.last}`;
const names = (list) => (list.length <= 2 ? list.map(nameOf).join(' and ') : `${list.slice(0, -1).map(nameOf).join(', ')} and ${nameOf(list[list.length - 1])}`);
// Your side of a trade: a franchise's own roster, or your career team's league roster
export function myTradeRoster(s) { return s.kind === 'franchise' ? s.roster : leagueRoster(s, s.team); }
// A team left short of players signs replacement-level ones at the positions it is thinnest
function fill(r) {
  while (r.length < ROSTER_MIN) {
    const pos = POSITION_NAMES.slice().sort((a, b) => r.filter((p) => p.pos === a).length - r.filter((p) => p.pos === b).length)[0];
    r.push({ ...gen(pos, ri(66, 70), ri(25, 31)), bench: true });
  }
  return r;
}
// What the other team thinks of a deal. deal = { team, give: [your roster indexes], get: [their indexes], cash }
export function evaluateTrade(s, { team, give = [], get = [], cash = 0 }) {
  const mineAll = myTradeRoster(s), theirsAll = leagueRoster(s, team), T = TEAMS[team], M = moneyKind(s);
  const out = [...new Set(give)].map((i) => mineAll[i]).filter(Boolean), inc = [...new Set(get)].map((i) => theirsAll[i]).filter(Boolean);
  cash = Math.max(0, Math.round(cash || 0));
  const res = { ok: false, why: '', out, inc, cash, need: null, mineAll, theirsAll };
  if (!out.length || !inc.length) return { ...res, why: 'Pick at least one player on each side.' };
  if (cash > cashOf(s)) return { ...res, why: `You only have ${M.fmt(cashOf(s))} of ${M.name}.` };
  const myAfter = mineAll.length - out.length + inc.length, theirAfter = theirsAll.length - inc.length + out.length;
  res.myAfter = myAfter;
  if (myAfter > ROSTER_MAX) return { ...res, why: `You'd have ${myAfter} players: the most is ${ROSTER_MAX}. Send more players their way.` };
  if (theirAfter > ROSTER_MAX) return { ...res, why: `The ${T.name} would have ${theirAfter} players: the most is ${ROSTER_MAX}. Ask for more players back.` };
  if (s.kind === 'franchise' && myAfter < ROSTER_MIN) return { ...res, why: `You'd be down to ${myAfter} players: you need ${ROSTER_MIN}. Sign a free agent first, or ask for another player back.` };
  if (s.kind === 'franchise') {
    res.payAfter = payroll(s) - out.reduce((t, p) => t + (p.salary || 0), 0) + inc.reduce((t, p) => t + salaryOf(p), 0);
    if (res.payAfter > CAP) return { ...res, why: `That puts you at $${res.payAfter}M, over the $${CAP}M cap.` };
  }
  const giveV = out.reduce((t, p) => t + weight(p), 0), getV = inc.reduce((t, p) => t + weight(p), 0);
  const cashV = Math.min(cash * M.per, getV * CASH_SHARE);
  const short = getV - giveV - TOLERANCE;
  if (giveV + cashV + TOLERANCE >= getV) return { ...res, ok: true, why: `The ${T.name} would say yes.` };
  // Short: can money close the gap?
  if (short <= getV * CASH_SHARE) {
    const need = Math.ceil(short / M.per / M.step) * M.step;
    res.need = need;
    return { ...res, why: need <= cashOf(s) ? `The ${T.name} want a little more: make it ${M.fmt(need)} of ${M.name}.` : `The ${T.name} want ${M.fmt(need)} of ${M.name} on top, and you have ${M.fmt(cashOf(s))}.` };
  }
  return { ...res, why: `The ${T.name} say no: they want more talent for ${names(inc)}.` };
}
export function proposeTrade(s, deal) {
  const ev = evaluateTrade(s, deal);
  if (!ev.ok) return ev;
  const { out, inc, cash, mineAll, theirsAll } = ev, team = deal.team;
  const gone = new Set(deal.give), got = new Set(deal.get);
  const theirs = theirsAll.filter((_, i) => !got.has(i)).concat(out.map((p) => ({ ...p, bench: true })));
  const incoming = inc.map((p) => ({ ...p, salary: salaryOf(p), bench: true }));
  s.leagueRosters = { ...(s.leagueRosters || {}), [team]: lineup(fill(theirs)) };
  if (s.kind === 'franchise') {
    s.roster = mineAll.filter((_, i) => !gone.has(i)).concat(incoming);
    s.cash = cashOf(s) - cash;
  } else {
    const mine = mineAll.filter((_, i) => !gone.has(i)).concat(incoming);
    s.leagueRosters[s.team] = lineup(fill(mine));
    s.career.rp -= cash;
  }
  const M = moneyKind(s);
  const sent = out.map(nameOf).concat(cash ? [M.fmt(cash)] : []);
  s.history = [...(s.history || []), { year: s.year, text: `Traded ${sent.length > 1 ? `${sent.slice(0, -1).join(', ')} and ${sent[sent.length - 1]}` : sent[0]} to ${TEAMS[team].city} for ${names(inc)}` }].slice(-30);
  Season.save(s); apply(s);
  return { ...ev, ok: true };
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
  n.cash = cashOf(s) + 10;                 // the owner's budget for the new year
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
