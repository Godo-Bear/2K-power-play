// The tours (all fictional): the Power Play Tour at the top, the International Series, the Challenger Tour below, the
// four majors, the Apex League team events; season schedules, prize money, the cut, a world ranking, and the rest of the
// field's scores, simulated hole by hole so a live leaderboard can show where everyone stands as you play.
import { COURSES, courseById, coursePar } from './sim/course.js';
import { rng, hash32, clamp } from './sim/rng.js';
import { world, golferById } from './golfers.js';
import { toParText } from './sim/round.js';

export const TOURS = {
  ppt: { id: 'ppt', name: 'Power Play Tour', short: 'PPT', color: '#35f0ff', field: 72, cut: 40, purse: 9.0, pts: 500, desc: 'The best players in the world, every week.' },
  intl: { id: 'intl', name: 'International Series', short: 'INT', color: '#ffb547', field: 60, cut: 34, purse: 3.2, pts: 250, desc: 'A world tour: links, deserts and island courses.' },
  chl: { id: 'chl', name: 'Challenger Tour', short: 'CHL', color: '#3dff7a', field: 60, cut: 34, purse: 1.0, pts: 120, desc: 'Where careers start. Finish in the top 10 to earn a Power Play Tour card.' },
  apex: { id: 'apex', name: 'Apex League', short: 'APX', color: '#ff2e88', field: 48, cut: 0, purse: 20, pts: 0, desc: 'Twelve teams of four. No cut, three rounds, team and individual titles.' },
};
export const MAJORS = [
  { id: 'summit', name: 'The Summit Invitational', course: 'maplecrest', month: 'Apr', color: '#2f9e5b', trophy: '🏆', desc: 'Spring among the maples: fast, sloping greens and a closing stretch over water.' },
  { id: 'national', name: 'The National Open', course: 'harborcliffs', month: 'Jun', color: '#3b6fd8', trophy: '🏆', desc: 'Narrow fairways, thick rough and fast greens on the cliffs.' },
  { id: 'royal', name: 'The Royal Links Open', course: 'saltmarsh', month: 'Jul', color: '#c9a227', trophy: '🏺', desc: 'Firm links, pot bunkers, and the wind off the sea.' },
  { id: 'ppc', name: 'The Power Play Championship', course: 'glacierridge', month: 'Aug', color: '#d33a3a', trophy: '🏆', desc: 'The season’s last major, high in the mountains.' },
];
// Apex League teams (fictional)
export const APEX_TEAMS = [
  { id: 'northstar', name: 'Northstar GC', color: '#5aa9ff', crest: '★' }, { id: 'volt', name: 'Volt', color: '#f5e050', crest: '⚡' },
  { id: 'redtail', name: 'Redtail', color: '#e0483a', crest: '🦅' }, { id: 'ironwood', name: 'Ironwood', color: '#8a8f98', crest: '🌳' },
  { id: 'tidewater', name: 'Tidewater', color: '#2ab3a6', crest: '🌊' }, { id: 'blackridge', name: 'Blackridge', color: '#3a3a44', crest: '⛰' },
  { id: 'solaris', name: 'Solaris', color: '#ff9a2e', crest: '☀' }, { id: 'granite', name: 'Granite GC', color: '#b0a89a', crest: '◆' },
  { id: 'wildfire', name: 'Wildfire', color: '#ff5a1f', crest: '🔥' }, { id: 'harborkings', name: 'Harbor Kings', color: '#2c4f9e', crest: '♛' },
  { id: 'monarchs', name: 'Monarchs', color: '#7a4bd0', crest: '👑' }, { id: 'vipers', name: 'Vipers', color: '#3bbf5a', crest: '🐍' },
];

const PREFIX = ['', 'The ', 'The ', 'The '];
const SPONSOR = ['Lakeshore', 'Bluewater', 'Granite Bank', 'Crestline', 'Northfield', 'Silverline', 'Redwood', 'Harbourview', 'Goldcoast', 'Pinnacle', 'Heritage', 'Everest Motors', 'Kestrel Air', 'Orion', 'Westbrook', 'Cobalt'];
const KIND = ['Classic', 'Championship', 'Invitational', 'Open', 'Cup', 'Challenge', 'Pro-Am', 'Trophy'];

// A season's events for a tour. Each event: { id, name, tour, course, purse ($M), pts, major, rounds, fieldSize, cut }
export function schedule(tourId, season = 1) {
  const T = TOURS[tourId];
  const r = rng(hash32('sched', tourId, season));
  const out = [];
  const n = tourId === 'ppt' ? 14 : tourId === 'apex' ? 8 : 10;
  const pool = COURSES.filter((c) => !MAJORS.some((m) => m.course === c.id) || tourId !== 'ppt');
  const used = new Set(), names = new Set(), sponsors = new Set();
  for (let i = 0; i < n; i++) {
    let c;
    do { c = pool[Math.floor(r() * pool.length)]; } while (used.has(c.id) && used.size < pool.length);
    used.add(c.id);
    let sp, kd, name;
    do {
      sp = SPONSOR[Math.floor(r() * SPONSOR.length)]; kd = KIND[Math.floor(r() * KIND.length)];
      name = tourId === 'apex' ? `Apex ${c.name}` : `${PREFIX[Math.floor(r() * PREFIX.length)]}${sp} ${kd}`;
    } while ((names.has(name) || (tourId !== 'apex' && sponsors.has(sp))) && names.size < 40);
    names.add(name); sponsors.add(sp);
    out.push({ id: `${tourId}-${season}-${i}`, name, tour: tourId, course: c.id, purse: Math.round(T.purse * (0.85 + r() * 0.35) * 10) / 10, pts: T.pts, major: false, rounds: tourId === 'apex' ? 3 : 4, fieldSize: T.field, cut: T.cut });
  }
  if (tourId === 'ppt') {
    // the majors slot in through the season, and a finale at the end
    const at = [3, 6, 9, 12];
    MAJORS.forEach((m, k) => out.splice(at[k] + k, 0, { id: `${m.id}-${season}`, name: m.name, tour: 'ppt', course: m.course, purse: 18 + k * 0.5, pts: 750, major: m.id, rounds: 4, fieldSize: 78, cut: 44 }));
    out.push({ id: `final-${season}`, name: 'The Power Cup Finale', tour: 'ppt', course: 'kingsmoor', purse: 25, pts: 0, major: false, finale: true, rounds: 4, fieldSize: 30, cut: 0 });
  }
  if (tourId === 'apex') out.push({ id: `apexfinal-${season}`, name: 'Apex Team Championship', tour: 'apex', course: 'emeraldlagoon', purse: 50, pts: 0, apexFinal: true, rounds: 3, fieldSize: 48, cut: 0 });
  return out;
}

// The share of the purse for each finishing place (ties split the places they cover)
const SHARES = (() => {
  const a = [0.18, 0.109, 0.069, 0.049, 0.041, 0.036, 0.0335, 0.031, 0.029, 0.027, 0.025, 0.023, 0.021, 0.019, 0.018, 0.017, 0.016, 0.015, 0.014, 0.013];
  for (let i = 20; i < 80; i++) a.push(Math.max(0.002, 0.013 * Math.pow(0.955, i - 19)));
  return a;
})();
export const shareOf = (pos) => SHARES[pos - 1] || 0;
export const money = (m) => (m >= 1 ? `$${m.toFixed(m >= 10 ? 1 : 2)}M` : `$${Math.round(m * 1000)}K`);

// ---------- simulating everyone else ----------
// a golfer's expected score against par for a round, from their overall and the course
export function expectRound(ovr, course) {
  const hard = { links: 0.6, mountain: 0.4, heath: 0.3, coastal: 0.5, desert: 0.2, tropical: 0.1, parkland: 0 }[course.theme] || 0;
  return (80 - ovr) * 0.22 + hard;
}
// one round, hole by hole, for a golfer: returns the strokes on each of the 18 holes
export function simRound(ovr, course, seed, form = 0) {
  const r = rng(seed);
  const mu = expectRound(ovr, course) + form;
  const per = mu / 18;
  const out = [];
  for (let i = 0; i < 18; i++) {
    const par = course.par[i];
    let pe = par === 5 ? 0.04 : par === 4 ? 0.004 : 0.002, pb = par === 5 ? 0.42 : par === 4 ? 0.17 : 0.13;
    let pbo = par === 5 ? 0.1 : par === 4 ? 0.16 : 0.17, pd = par === 5 ? 0.02 : 0.03;
    pb = clamp(pb - per * 0.55, 0.02, 0.7); pbo = clamp(pbo + per * 0.45, 0.03, 0.6); pd = clamp(pd + per * 0.08, 0.005, 0.2);
    const x = r();
    let s = par;
    if (x < pe) s = par - 2;
    else if (x < pe + pb) s = par - 1;
    else if (x < pe + pb + pbo) s = par + 1;
    else if (x < pe + pb + pbo + pd) s = par + 2 + (r() < 0.2 ? 1 : 0);
    out.push(s);
  }
  return out;
}

// ---------- an event in progress ----------
// state (saved in the career): { ev, round (0-based), entries: [{ id, rounds: [[18 strokes]...], cut, team }], me, done }
export function makeEvent(ev, me, o = {}) {
  const T = TOURS[ev.tour];
  const W = world();
  let pool;
  if (ev.tour === 'apex') {
    // the league's 47 other players: drawn from the world's top 70, the same rosters all season
    const season = ev.id.split('-')[1] || '1';
    const rr = rng(hash32('apexroster', season));
    pool = W.slice().sort((a, b) => b.pts - a.pts).slice(0, 70).map((g) => [rr(), g]).sort((a, b) => a[0] - b[0]).map((x) => x[1]).slice(0, 47);
    const entries = pool.filter((g) => g.id !== me.id).map((g) => ({ id: g.id, rounds: [], cut: false }));
    entries.push({ id: me.id, rounds: [], cut: false, me: true });
    const teams = APEX_TEAMS.map((t) => ({ id: t.id, members: [] }));
    const mine = o.team || teams[0].id;
    teams.find((t) => t.id === mine).members.push(me.id);
    entries.find((e) => e.me).team = mine;
    let k = 0;
    for (const e of entries) {
      if (e.me) continue;
      while (teams[k % 12].members.length >= 4) k++;
      teams[k % 12].members.push(e.id); e.team = teams[k % 12].id; k++;
    }
    return { ev, round: 0, entries: entries.filter((e) => e.team), me: me.id, teams, done: false };
  }
  let reserve = [];
  if (ev.major || ev.finale) pool = W.slice().sort((a, b) => b.pts - a.pts);
  else {
    // the tour's own players, plus a few from the tour next to it (the best from below, the weakest from above)
    const guest = ev.tour === 'ppt' ? W.filter((g) => g.tour === 'intl').sort((a, b) => b.pts - a.pts) : W.filter((g) => g.tour === (ev.tour === 'chl' ? 'intl' : 'ppt')).sort((a, b) => a.pts - b.pts);
    pool = W.filter((g) => g.tour === ev.tour).concat(guest.slice(0, 10));
    reserve = guest.slice(10);
  }
  const r = rng(hash32('field', ev.id));
  const field = [];
  const size = (ev.fieldSize || T.field) - 1;
  for (const g of pool) {
    if (field.length >= size) break;
    if (g.id === me.id) continue;
    // the stars always play the big events; elsewhere some take the week off
    if (!ev.major && !ev.finale && r() < 0.18) continue;
    field.push(g.id);
  }
  // a small tour fills the rest of its field from the players who took the week off, then more guests
  for (const g of pool.concat(reserve)) {
    if (field.length >= size) break;
    if (g.id !== me.id && !field.includes(g.id)) field.push(g.id);
  }
  const entries = field.map((id) => ({ id, rounds: [], cut: false }));
  entries.push({ id: me.id, rounds: [], cut: false, me: true });
  return { ev, round: 0, entries, me: me.id, done: false };
}

const ovrOf = (id, me) => (id === me.id ? me.ovr : (golferById(id) || { ovr: 70 }).ovr);
// fill in this round's scores for everyone but the player (deterministic for the event and round)
export function simField(E, me) {
  const course = courseById(E.ev.course);
  for (const e of E.entries) {
    if (e.me || e.cut || e.rounds[E.round]) continue;
    const form = (rng(hash32('form', E.ev.id, e.id))() - 0.5) * 2.2;
    e.rounds[E.round] = simRound(ovrOf(e.id, me), course, hash32('rnd', E.ev.id, e.id, E.round), form + (E.round >= 2 ? 0.25 : 0));
  }
}
// the player's round when it is simulated (all or the holes they didn't play)
export function simMine(E, me, played = {}) {
  const course = courseById(E.ev.course);
  const sim = simRound(me.ovr, course, hash32('mine', E.ev.id, E.round, Date.now()), 0);
  return sim.map((s, i) => played[i] ?? s);
}

const total = (e, upTo = 99) => e.rounds.slice(0, upTo).reduce((s, r) => s + (r ? r.reduce((a, b) => a + b, 0) : 0), 0);
const parThru = (course, n) => course.par.slice(0, n).reduce((a, b) => a + b, 0);
// the leaderboard: everyone's score to par, with how many holes they've played this round
// thru: for the round in progress, how far everyone has got (the player's holes, or 18 when the round is done)
export function standings(E, me, o = {}) {
  const course = courseById(E.ev.course), par = coursePar(course);
  const rows = E.entries.map((e) => {
    let tp = 0, strokes = 0, thru = 0;
    for (let k = 0; k <= E.round; k++) {
      const rd = e.rounds[k];
      if (!rd) continue;
      if (k < E.round || o.thru == null || e.me) {
        const n = k === E.round && e.me && o.myThru != null ? o.myThru : 18;
        const done = rd.slice(0, n);
        tp += done.reduce((a, b) => a + b, 0) - parThru(course, n); strokes += done.reduce((a, b) => a + b, 0);
        if (k === E.round) thru = n;
      } else {
        const n = o.thru;
        tp += rd.slice(0, n).reduce((a, b) => a + b, 0) - parThru(course, n); strokes += rd.slice(0, n).reduce((a, b) => a + b, 0);
        thru = n;
      }
    }
    // live scores for the group out on the course (the player and their partners), straight from the round
    if (o.over && o.over[e.id]) { tp = o.over[e.id].toPar; thru = o.over[e.id].thru; }
    const g = e.me ? me : golferById(e.id);
    return { id: e.id, me: !!e.me, name: g ? g.name : e.id, full: g ? (g.full || g.name) : e.id, flag: g ? g.flag : '', toPar: tp, strokes, thru, cut: e.cut, team: e.team, rounds: e.rounds.map((rd) => (rd ? rd.reduce((a, b) => a + b, 0) : null)) };
  });
  rows.sort((a, b) => (a.cut - b.cut) || a.toPar - b.toPar || b.thru - a.thru || (a.me ? -1 : 0));
  // positions, with ties
  let pos = 0, last = null;
  rows.forEach((r, i) => {
    if (r.cut) { r.pos = 'CUT'; return; }
    if (last === null || r.toPar !== last) { pos = i + 1; last = r.toPar; }
    r.pos = pos;
  });
  const tied = {};
  rows.forEach((r) => { if (!r.cut) tied[r.pos] = (tied[r.pos] || 0) + 1; });
  rows.forEach((r) => { r.posText = r.cut ? 'MC' : (tied[r.pos] > 1 ? 'T' : '') + r.pos; });
  return rows;
}
// rows for the in-round leaderboard: the top five and the player
export function boardRows(E, me, live) {
  const rows = standings(E, me, live);
  const top = rows.slice(0, 5);
  const mine = rows.find((r) => r.me);
  const out = top.map((r) => ({ pos: r.posText, flag: r.flag, name: r.name, toPar: r.toPar, thru: r.thru >= 18 ? 'F' : r.thru || '-', me: r.me }));
  if (mine && !top.includes(mine)) out.push({ pos: mine.posText, flag: mine.flag, name: mine.name, toPar: mine.toPar, thru: mine.thru >= 18 ? 'F' : mine.thru || '-', me: true, gap: true });
  return out;
}
// after a round: the cut (after round 2 when the event has one), then the next round
export function endRound(E, me) {
  const rows = standings(E, me);
  if (E.round === 1 && E.ev.cut) {
    const line = rows[Math.min(rows.length - 1, E.ev.cut - 1)].toPar;
    for (const r of rows) if (r.toPar > line) E.entries.find((e) => e.id === r.id).cut = true;
    E.cutLine = line;
  }
  E.round++;
  if (E.round >= E.ev.rounds) E.done = true;
  return rows;
}
// the final results: places, money and points (ties share the places they cover)
export function results(E, me) {
  const rows = standings(E, me);
  const T = TOURS[E.ev.tour];
  const groups = {};
  rows.forEach((r, i) => { if (!r.cut) (groups[r.toPar] = groups[r.toPar] || []).push(i + 1); });
  for (const r of rows) {
    if (r.cut) { r.money = 0; r.points = 0; r.rankPts = 0; continue; }
    const places = groups[r.toPar];
    const sh = places.reduce((s, p) => s + shareOf(p), 0) / places.length;
    r.money = E.ev.purse * sh;
    r.points = Math.round((E.ev.pts || 0) * sh / 0.18);
    r.rankPts = Math.round((E.ev.major ? 100 : E.ev.finale ? 80 : E.ev.tour === 'ppt' ? 60 : E.ev.tour === 'intl' ? 30 : E.ev.tour === 'apex' ? 40 : 16) * sh / 0.18);
  }
  let teams = null;
  if (E.teams) {
    // team score: the best three of four each round
    teams = E.teams.map((t) => {
      let tp = 0;
      const course = courseById(E.ev.course), par = coursePar(course);
      for (let k = 0; k < E.ev.rounds; k++) {
        const sc = t.members.map((id) => { const e = E.entries.find((x) => x.id === id); return e && e.rounds[k] ? e.rounds[k].reduce((a, b) => a + b, 0) - par : 99; }).sort((a, b) => a - b);
        tp += sc.slice(0, 3).reduce((a, b) => a + b, 0);
      }
      const info = APEX_TEAMS.find((x) => x.id === t.id);
      return { ...info, toPar: tp, members: t.members };
    }).sort((a, b) => a.toPar - b.toPar);
  }
  return { rows, teams };
}
// the world ranking: everyone's points, after an event's points are added (and older points fade)
export function rankAfter(rankPts, res) {
  const out = {};
  for (const [id, p] of Object.entries(rankPts)) out[id] = p * 0.96;
  for (const r of res.rows) if (r.rankPts) out[r.id] = (out[r.id] || 0) + r.rankPts;
  return out;
}
export function worldRanking(rankPts, me) {
  const list = world().map((g) => ({ id: g.id, name: g.name, flag: g.flag, pts: rankPts[g.id] ?? g.pts, tour: g.tour }));
  list.push({ id: me.id, name: me.name, flag: me.flag, pts: rankPts[me.id] ?? 0, me: true, tour: me.tour });
  list.sort((a, b) => b.pts - a.pts);
  list.forEach((x, i) => { x.rank = i + 1; });
  return list;
}
export { toParText };
