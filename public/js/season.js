// Season + My Career logic. Everything is saved in the browser (localStorage).
import { TEAMS } from './data.js';

export const CAREER_SLOTS = 3;
const N = TEAMS.length;
// Seasons have one save; careers have three slots
const keyFor = (kind, slot = 1) => (kind === 'career' ? `pph-career-${slot}` : kind === 'franchise' ? 'pph-franchise' : 'pph-season');

// An older version kept a single career: move it into slot 1
try {
  const old = localStorage.getItem('pph-career');
  if (old && !localStorage.getItem('pph-career-1')) localStorage.setItem('pph-career-1', old);
  if (old) localStorage.removeItem('pph-career');
} catch { /* ignore */ }

export function load(kind, slot = 1) {
  try {
    const s = JSON.parse(localStorage.getItem(keyFor(kind, slot)) || 'null');
    if (!s || s.v !== 1) return null;
    s.slot = slot;
    return s;
  } catch { return null; }
}
export function save(s) { try { localStorage.setItem(keyFor(s.kind, s.slot || 1), JSON.stringify(s)); } catch { /* ignore */ } }
export function clear(kind, slot = 1) { try { localStorage.removeItem(keyFor(kind, slot)); } catch { /* ignore */ } }

// Everyone plays everyone once (15 games in a 16-team league). Small leagues play home and away.
export const SEASON_GAMES = N > 10 ? N - 1 : 2 * (N - 1);
function makeSchedule() {
  const ids = [...Array(N).keys()].sort(() => Math.random() - 0.5);
  const rounds = [];
  const arr = ids.slice();
  const homeCount = Array(N).fill(0);
  for (let r = 0; r < N - 1; r++) {
    const games = [];
    for (let i = 0; i < N / 2; i++) {
      const a = arr[i], b = arr[N - 1 - i];
      // Whoever has hosted less so far gets the home game, so everyone ends up about even
      const aHosts = homeCount[a] === homeCount[b] ? Math.random() < 0.5 : homeCount[a] < homeCount[b];
      const h = aHosts ? a : b;
      homeCount[h]++;
      games.push({ h, a: aHosts ? b : a });
    }
    rounds.push(games);
    arr.splice(1, 0, arr.pop());
  }
  const second = N > 10 ? [] : rounds.map((g) => g.map((x) => ({ h: x.a, a: x.h })));
  return [...rounds, ...second].map((g) => g.map((x) => ({ ...x, hs: null, as: null })));
}

export function newSeason({ kind = 'season', team, diff, q, career = null, year = 1, slot = 1 }) {
  const s = { v: 1, kind, slot, team, diff, q, year, round: 0, schedule: makeSchedule(), stats: {}, playoffs: null, career };
  save(s);
  return s;
}

// The league keeps getting better: every year in a career the rival teams' players gain rating points,
// so winning titles stays a challenge (your own team grows at half speed, your player grows with Rep Points)
export function leagueGrowth(year) { return Math.min(10, Math.max(0, ((year || 1) - 1) * 1.8)); }
export const scaledCache = new Map();
export function scaledTeam(idx, year, factor = 1) {
  const g = Math.round(leagueGrowth(year) * factor);
  const base = TEAMS[idx];
  if (!g) return base;
  const key = `${idx}:${g}`;
  if (scaledCache.has(key)) return scaledCache.get(key);
  const bump = (r) => { const o = {}; for (const k of Object.keys(r)) o[k] = Math.min(99, r[k] + g); return o; };
  const t = { ...base, ovr: Math.min(97, base.ovr + g), roster: base.roster.map((p) => ({ ...p, ratings: bump(p.ratings), ovr: Math.min(99, p.ovr + g) })) };
  scaledCache.set(key, t);
  return t;
}

const gauss = () => (Math.random() + Math.random() + Math.random() + Math.random() - 2) / 2;
function teamOvr(s, idx) {
  // In career mode your own rating nudges your team's strength in simulated games
  const chem = idx === s.team ? (chemFactor(s) - 0.5) * 2 : 0;       // a team that clicks plays a little above its rating
  if (s.career && idx === s.team) return scaledTeam(idx, s.year, 0.5).ovr + (careerOvr(s.career) - 80) / 6 + chem;
  if (s.career) return scaledTeam(idx, s.year).ovr + chem;
  return TEAMS[idx].ovr + chem;
}
function simScore(s, g) {
  const base = s.q * 4 * 5.4;
  let hs = Math.round(base * (1 + (teamOvr(s, g.h) - 85) / 75) + base * 0.17 * gauss() + base * 0.03);
  let as = Math.round(base * (1 + (teamOvr(s, g.a) - 85) / 75) + base * 0.17 * gauss());
  while (hs === as) { if (Math.random() < 0.52) hs += 1 + Math.floor(Math.random() * 5); else as += 1 + Math.floor(Math.random() * 5); }
  g.hs = Math.max(8, hs); g.as = Math.max(8, as);
  if (g.hs === g.as) g.hs++;
}

export function standings(s) {
  const t = TEAMS.map((_, i) => ({ team: i, w: 0, l: 0, pf: 0, pa: 0 }));
  for (const round of s.schedule) for (const g of round) {
    if (g.hs == null) continue;
    const H = t[g.h], A = t[g.a];
    H.pf += g.hs; H.pa += g.as; A.pf += g.as; A.pa += g.hs;
    if (g.hs > g.as) { H.w++; A.l++; } else { A.w++; H.l++; }
  }
  return t.sort((x, y) => y.w - x.w || (y.pf - y.pa) - (x.pf - x.pa));
}

export function regularSeasonDone(s) { return s.round >= s.schedule.length; }

// ---------- Playoffs: best-of series ----------
// Semifinals are best of 5, the final best of 7. The higher seed (sr.h) has home court: games 1, 2, 5 and 7 at home, 3, 4 and 6 away.
export const SERIES = { semi: 5, final: 7 };
const mkSeries = (h, a, best) => ({ h, a, best, games: [], hw: 0, aw: 0, winner: null });
export const seriesHomeIsSeed = (n) => [true, true, false, false, true, false, true][n] !== false;   // n = game index from 0
const seriesGame = (sr) => { const n = sr.games.length, seedHome = seriesHomeIsSeed(n); return { h: seedHome ? sr.h : sr.a, a: seedHome ? sr.a : sr.h, n, seedHome }; };
function seriesRecord(sr, hs, as) {
  const g = seriesGame(sr);
  sr.games.push({ h: g.h, a: g.a, hs, as });
  const seedWon = g.seedHome ? hs > as : as > hs;
  if (seedWon) sr.hw++; else sr.aw++;
  const need = Math.ceil(sr.best / 2);
  if (sr.hw >= need) sr.winner = sr.h; else if (sr.aw >= need) sr.winner = sr.a;
}
const userSeries = (s) => { const p = s.playoffs; return [...(p.final ? [p.final] : []), ...p.semis].find((sr) => !sr.winner && (sr.h === s.team || sr.a === s.team)) || null; };
export const seriesScore = (sr) => `${sr.hw}-${sr.aw}`;

// The next game the user has to play (or null if their season is over)
export function nextGame(s) {
  if (!regularSeasonDone(s)) return { ...s.schedule[s.round].find((g) => g.h === s.team || g.a === s.team), stage: `Game ${s.round + 1} of ${s.schedule.length}` };
  const p = s.playoffs;
  if (!p || p.champion != null) return null;
  const sr = userSeries(s);
  if (!sr) return null;
  const g = seriesGame(sr);
  const isFinal = sr === p.final;
  const mineWins = sr.h === s.team ? sr.hw : sr.aw, theirWins = sr.h === s.team ? sr.aw : sr.hw;
  const lead = mineWins === theirWins ? `series tied ${mineWins}-${theirWins}` : mineWins > theirWins ? `you lead ${mineWins}-${theirWins}` : `you trail ${mineWins}-${theirWins}`;
  return { h: g.h, a: g.a, hs: null, as: null, stage: `${isFinal ? 'Final' : 'Semifinal'} · Game ${g.n + 1} of ${sr.best} · ${lead}` };
}

function startPlayoffs(s) {
  try { s.awards = computeAwards(s); s.awardsShown = false; } catch { s.awards = null; }
  const top = standings(s).slice(0, 4).map((x) => x.team);
  s.playoffs = { seeds: top, semis: [mkSeries(top[0], top[3], SERIES.semi), mkSeries(top[1], top[2], SERIES.semi)], final: null, champion: null };
  advancePlayoffs(s);
}

// Plays out every series the user is not in, opens the final once both semis are decided, and crowns the champion
function advancePlayoffs(s) {
  const p = s.playoffs;
  const userIn = (sr) => sr.h === s.team || sr.a === s.team;
  const simSeries = (sr) => { while (!sr.winner) { const g = seriesGame(sr), tmp = { h: g.h, a: g.a }; simScore(s, tmp); seriesRecord(sr, tmp.hs, tmp.as); } };
  if (!p.final) {
    for (const sr of p.semis) if (!userIn(sr)) simSeries(sr);
    if (p.semis.every((sr) => sr.winner)) {
      const w = p.semis.map((sr) => sr.winner).sort((a, b) => p.seeds.indexOf(a) - p.seeds.indexOf(b));
      p.final = mkSeries(w[0], w[1], SERIES.final);
    }
  }
  if (p.final) {
    if (!userIn(p.final)) simSeries(p.final);
    if (p.final.winner != null) p.champion = p.final.winner;
  }
}

// Record the user's game (hs/as = home/away score) and simulate the rest of the round
// A franchise's team cash: it starts with this, and every game it plays brings in $1M (a win $2M)
export const FRANCHISE_START_CASH = 20;
export function recordGame(s, hs, as, boxScore = null) {
  const mine = nextGame(s);
  if (s.kind === 'franchise' && mine) s.cash = (s.cash ?? FRANCHISE_START_CASH) + ((mine.h === s.team ? hs > as : as > hs) ? 2 : 1);
  if (!regularSeasonDone(s)) {
    const round = s.schedule[s.round];
    for (const g of round) {
      if (g.h === s.team || g.a === s.team) { g.hs = hs; g.as = as; } else simScore(s, g);
    }
    s.round++;
    if (s.round === ALLSTAR_ROUND && !s.allStar) s.allStar = { status: 'open' };   // the All-Star break
    s.offers = [];                                   // free agency closes once the season is under way
    if (regularSeasonDone(s)) startPlayoffs(s);
  } else if (s.playoffs && s.playoffs.champion == null) {
    const sr = userSeries(s);
    if (sr) seriesRecord(sr, hs, as);
    advancePlayoffs(s);
  }
  if (boxScore) {
    for (const row of boxScore) {
      const st = s.stats[row.key] || (s.stats[row.key] = { name: row.name, pos: row.pos, gp: 0, pts: 0, reb: 0, ast: 0, stl: 0, blk: 0, fgm: 0, fga: 0, tpm: 0, tpa: 0 });
      if (row.sec > 0) st.gp++;
      for (const k of ['pts', 'reb', 'ast', 'stl', 'blk', 'fgm', 'fga', 'tpm', 'tpa']) st[k] += row[k];
    }
  }
  save(s);
}

// Simulate the user's own next game
export function simUserGame(s, { rest = false } = {}) {
  const g = nextGame(s);
  if (!g) return null;
  const tmp = { h: g.h, a: g.a };
  simScore(s, tmp);
  const rows = rosterRows(s).map((r) => ({ ...r, rested: rest && r.isMe }));
  const mineHomeNow = tmp.h === s.team;
  updateChemistry(s, { won: mineHomeNow ? tmp.hs > tmp.as : tmp.as > tmp.hs, simulated: true, lineupChanged: healthReport(s).out.length > 0 });
  if (!s.career || rest || healthReport(s).meOut) {
    recordGame(s, tmp.hs, tmp.as);
    afterGame(s, rows, true);
    tmp.rested = !!s.career;
    return tmp;
  }
  // Career: the player gets a full stat line, as if he had played the game
  const c = s.career;
  const mineHome = tmp.h === s.team;
  const teamPts = mineHome ? tmp.hs : tmp.as;
  const line = simCareerLine(c, s.q, 1, teamPts);
  const row = { key: `${c.first} ${c.last}#${c.number}`, name: `${c.first} ${c.last}`, pos: ['PG', 'SG', 'SF', 'PF', 'C'][c.pos], ...line };
  recordGame(s, tmp.hs, tmp.as, [row]);
  tmp.won = mineHome ? tmp.hs > tmp.as : tmp.as > tmp.hs;
  tmp.line = line;
  tmp.reward = careerReward(s, line, tmp.won);
  afterGame(s, rows, true);
  return tmp;
}

// A believable stat line for a career player who didn't play (or only part of) a game, built from his ratings.
// `fraction` is how much of the game is being simulated (1 = all of it); `teamPts` caps his scoring at a fair share.
export function simCareerLine(c, q, fraction = 1, teamPts = 999) {
  const r = c.ratings;
  const ovr = careerOvr(c);
  const per8 = (q * 4 / 8) * fraction;                  // the numbers below are per 8 minutes of game time
  const jitter = (v, spread = 0.32) => Math.max(0, v * (1 - spread + Math.random() * spread * 2));
  const n = (v) => Math.max(0, Math.round(v));
  // Small counting stats: an average of 0.4 steals should give a steal in about 4 games in 10, not never
  const sn = (v) => { const f = Math.floor(Math.max(0, v)); return f + (Math.random() < Math.max(0, v) - f ? 1 : 0); };
  let pts = n(jitter((3 + (ovr - 50) * 0.3) * per8, 0.4));
  pts = Math.min(pts, Math.floor(teamPts * 0.45));
  // Shooting splits follow his ratings
  const ppa = 0.88 + (ovr - 60) / 130;                  // points per shot attempt
  const tpa = n(pts / ppa * (0.18 + (r.three - 50) / 160));
  const tpm = Math.min(tpa, n(tpa * (0.3 + (r.three - 50) / 170)));
  const ftm = n(pts * 0.1 * (0.6 + Math.random() * 0.8));
  const twoPts = Math.max(0, pts - tpm * 3 - ftm);
  const fg2 = Math.floor(twoPts / 2);
  const fgm = fg2 + tpm;
  const ftExtra = pts - tpm * 3 - fg2 * 2;              // an odd point is a free throw
  const ftmAll = ftm + Math.max(0, ftExtra - ftm);
  const fga = Math.max(fgm, n(pts / ppa) + (Math.random() < 0.5 ? 1 : 0));
  return {
    pts, fgm, fga, tpm, tpa, ftm: ftmAll, fta: ftmAll + n(Math.random() * 1.2),
    reb: sn(jitter((0.5 + (r.reb - 40) / 45) * per8)),
    ast: sn(jitter((0.4 + (r.pass - 40) / 30) * per8)),
    stl: sn(jitter((0.1 + (r.steal - 40) / 90) * per8, 0.6)),
    blk: sn(jitter((0.05 + (r.block - 40) / 90) * per8, 0.6)),
    to: sn(jitter((0.3 + (80 - r.handle) / 90) * per8, 0.6)),
    pf: Math.min(5, sn(jitter(0.5 * per8, 0.8))),
    sec: Math.round(per8 * 8 * 60 * 0.8),
  };
}

// ---------- Health: fatigue that carries over and short injuries ----------
// Mild on purpose: most tiredness is gone by the next tip-off, injuries last 1-3 games, your own player misses at most 2,
// and an admin can clear everything with the "Heal" gift. Keyed like the stats rows: "First Last#number".
export const playerKey = (p) => `${p.first} ${p.last}#${p.number}`;
export const health = (s) => s.health || (s.health = {});
const INJURIES = ['sprained ankle', 'tight hamstring', 'bruised knee', 'sore back', 'jammed finger', 'hip bruise'];
// Team data for a game: injured starters swap with their backups, and everyone carries in their energy
export function applyHealth(s, teamData) {
  const H = health(s);
  const roster = teamData.roster.map((p) => ({ ...p }));
  const hurt = (p) => { const h = H[playerKey(p)]; return !!(h && h.out > 0); };
  for (let i = 0; i < 5; i++) {
    if (!hurt(roster[i])) continue;
    // the backup in the same slot first, otherwise any healthy substitute
    const j = [i + 5, 5, 6, 7, 8, 9].find((k) => !hurt(roster[k]));
    if (j == null) continue;                                           // everyone on the bench is out too: he plays through it
    const st = roster[i]; roster[i] = { ...roster[j], bench: false }; roster[j] = { ...st, bench: true };
  }
  for (const p of roster) {
    const h = H[playerKey(p)];
    p.injured = !!(h && h.out > 0);
    p.energy = p.injured ? 0.05 : Math.max(0.4, 1 - (h ? h.fatigue : 0));
  }
  return { ...teamData, roster, chemistry: chemFactor(s) };
}
// Rows for the user's whole team ({ key, bench, isMe }), used when a game is simulated
export function rosterRows(s) {
  const t = withSignings(s, s.career ? careerTeamData(s) : TEAMS[s.team]);
  return t.roster.map((p) => ({ key: playerKey(p), bench: !!p.bench, isMe: !!p.isMe }));
}
// After a game: what is left of the tiredness, injury counters tick down, and a small chance of a new knock
export function afterGame(s, rows, simulated) {
  const H = health(s), gameSec = s.q * 4 * 60;
  for (const row of rows) {
    const h = H[row.key] || (H[row.key] = { fatigue: 0, out: 0, label: '' });
    if (h.out > 0) { h.out--; if (!h.out) h.label = ''; h.fatigue = Math.max(0, h.fatigue - 0.5); continue; }
    const played = row.rested ? 0 : simulated ? (row.bench ? 0.35 : 0.7) : Math.min(1, (row.sec || 0) / gameSec);
    const tiredNow = row.rested ? 0 : simulated ? played * 0.45 : Math.max(0, 1 - (row.energy ?? 1));
    h.fatigue = Math.max(0, Math.min(0.5, tiredNow - 0.3));            // only a long, hard night carries over, and never below 50% energy
    if (played > 0 && Math.random() < (0.01 + tiredNow * 0.03) * played * (row.isMe ? 0.6 : 1)) {
      h.out = 1 + Math.floor(Math.random() * (row.isMe ? 2 : 3));
      h.label = INJURIES[Math.floor(Math.random() * INJURIES.length)];
    }
  }
  for (const k of Object.keys(H)) if (!H[k].out && H[k].fatigue <= 0) delete H[k];
  save(s);
}
export function healAll(s) { s.health = {}; save(s); }
// Rep Points into every career (draft runs, contests): returns how many careers were paid
export function payCareers(rp) {
  const saves = [1, 2, 3].map((slot) => load('career', slot)).filter((x) => x && x.career);
  for (const x of saves) { x.career.rp = (x.career.rp || 0) + rp; x.career.earned = (x.career.earned || 0) + rp; save(x); }
  return saves.length;
}

// ---------- Free agency (the summer between seasons) ----------
// A few players from other teams offer to join; signing one puts them in your starting five at their position,
// and the old starter becomes the backup. Offers only last until the first game of the new season.
export function makeOffers(s, n = 4) {
  const taken = new Set((s.signings || []).map((x) => x.pid));
  const all = TEAMS.flatMap((t, ti) => (ti === s.team ? [] : t.roster.filter((p) => !p.bench).map((p, i) => ({ ...p, from: ti, pid: `${ti}:${i}` }))));
  const mine = TEAMS[s.team].roster.slice(0, 5);
  const offers = [];
  const at = (pos) => (mine.find((x) => x.pos === pos) || { ovr: 0 }).ovr;   // a trade can leave a position without a natural starter
  const posOrder = [...new Set([...mine.map((p) => p.pos).sort((a, b) => at(a) - at(b)), ...POS])];
  for (const pos of posOrder) {
    if (offers.length >= n) break;
    const c = all.filter((p) => p.pos === pos && !taken.has(p.pid) && (!s.career || POS[s.career.pos] !== pos) && p.ovr >= at(pos) - 2).sort(() => Math.random() - 0.5)[0];
    if (c) offers.push(c);
  }
  s.offers = offers;
  save(s);
  return offers;
}
export function signOffer(s, pid) {
  const p = (s.offers || []).find((x) => x.pid === pid);
  if (!p) return false;
  s.signings = [...(s.signings || []).filter((x) => x.pos !== p.pos), p];
  s.offers = [];
  save(s);
  return true;
}
// The bench spot a demoted starter takes in a game's ten: the backup at his position, else the weakest bench player.
// (A league roster has one backup per position in slots 5-9; after trades the bench is sorted by rating instead.)
function benchSlot(roster, pos) {
  let j = -1;
  for (let k = 5; k < Math.min(10, roster.length); k++) {
    if (j < 0 || (roster[k].pos === pos) > (roster[j].pos === pos) || ((roster[k].pos === pos) === (roster[j].pos === pos) && roster[k].ovr < roster[j].ovr)) j = k;
  }
  return j < 0 ? roster.length : j;
}
// Team data with the signings in place: the new man starts, the old starter backs him up
export function withSignings(s, teamData) {
  if (!s.signings || !s.signings.length) return teamData;
  const roster = teamData.roster.map((p) => ({ ...p }));
  for (const sg of s.signings) {
    const i = POS.indexOf(sg.pos);
    if (i < 0 || (roster[i] && roster[i].isMe)) continue;
    roster[benchSlot(roster, roster[i].pos)] = { ...roster[i], bench: true };
    roster[i] = { ...sg, bench: false, from: undefined, pid: undefined };
  }
  const ovr = Math.round(roster.slice(0, 5).reduce((a, p) => a + p.ovr, 0) / 5) - 4;
  return { ...teamData, roster, ovr: Math.max(teamData.ovr, Math.min(96, ovr)) };
}

// ---------- Team chemistry ----------
// Grows with games played together and wins, drops a little when injuries break the lineup up. 50 is a normal team.
// In a game it means fewer picked-off passes and a better look off a pass; in simulated games a slightly stronger team.
export const chemistry = (s) => (s.chem && Number.isFinite(s.chem.pts) ? s.chem.pts : 50);
export function chemLabel(v) { return v >= 85 ? 'Locked in' : v >= 68 ? 'Clicking' : v >= 45 ? 'Settling in' : 'Strangers'; }
export function updateChemistry(s, { won, simulated = false, lineupChanged = false }) {
  let v = chemistry(s);
  v += simulated ? 1.5 : 2.5;
  v += won ? 1.5 : -0.5;
  if (lineupChanged) v -= 3;
  s.chem = { pts: Math.max(0, Math.min(100, Math.round(v * 10) / 10)) };
  save(s);
}
export const chemFactor = (s) => chemistry(s) / 100;

// ---------- Sponsorships (career) ----------
// Offers unlock with milestones; one deal at a time. A deal pays Rep Points every game and puts its shoes on your player.
export const SPONSORS = [
  { id: 'corner', name: 'Corner Store Kicks', tag: 'Local', pay: 5, bonus: 50, shoes: ['#f4f4f4', '#ff6a13'], need: 'Play 3 games', ok: (c) => c.games >= 3 },
  { id: 'volt', name: 'Volt Athletics', tag: 'Rising star', pay: 12, bonus: 150, shoes: ['#ffd60a', '#111111'], need: 'Play 12 games and score 20 in one', ok: (c) => c.games >= 12 && c.best.pts >= 20 },
  { id: 'apex', name: 'Apex Air', tag: 'Pro', pay: 18, bonus: 300, shoes: ['#35f0ff', '#ffffff'], need: 'Reach 82 OVR', ok: (c) => careerOvr(c) >= 82 },
  { id: 'crown', name: 'Crown Series', tag: 'Champion', pay: 30, bonus: 600, shoes: ['#d4af37', '#1a1a1a'], need: 'Win a championship', ok: (c) => (c.titles || 0) >= 1 },
];
export const sponsorOf = (c) => SPONSORS.find((x) => x.id === (c.sponsor || null)) || null;
export function sponsorOffers(c) { return SPONSORS.map((sp) => ({ ...sp, open: sp.ok(c), active: c.sponsor === sp.id })); }
export function signSponsor(s, id) {
  const c = s.career, sp = SPONSORS.find((x) => x.id === id);
  if (!sp || !sp.ok(c) || c.sponsor === id) return false;
  const first = !(c.signed || []).includes(id);
  c.sponsor = id;
  c.signed = [...(c.signed || []), id].filter((v, i, a) => a.indexOf(v) === i);
  if (first) { c.rp += sp.bonus; c.earned += sp.bonus; }
  save(s);
  return first ? sp.bonus : 0;
}

// The injuries and tired players on the user's team right now
export function healthReport(s) {
  const H = health(s), out = [], tired = [];
  for (const p of withSignings(s, s.career ? careerTeamData(s) : TEAMS[s.team]).roster) {
    const h = H[playerKey(p)];
    if (!h) continue;
    const name = `${p.first} ${p.last}`;
    if (h.out > 0) out.push({ name, isMe: !!p.isMe, games: h.out, label: h.label });
    else if (h.fatigue > 0.1) tired.push({ name, isMe: !!p.isMe, energy: Math.round((1 - h.fatigue) * 100) });
  }
  return { out, tired, meOut: out.find((x) => x.isMe) || null };
}

export function record(s, team) {
  const r = standings(s).find((x) => x.team === team);
  return r ? `${r.w}-${r.l}` : '0-0';
}

// ---------- My Career ----------
export const ATTRS = [
  ['three', '3-Point Shot'], ['mid', 'Mid-Range'], ['inside', 'Finishing'], ['dunk', 'Dunking'], ['pass', 'Passing'], ['handle', 'Ball Handling'],
  ['speed', 'Speed'], ['def', 'Defense'], ['steal', 'Steal'], ['block', 'Block'], ['reb', 'Rebounding'],
];
export const ARCHETYPES = {
  sharpshooter: { label: 'Sharpshooter', desc: 'Deadly from deep', pos: [1, 2], unlock: 0, boost: { three: 14, mid: 10, handle: 2 } },
  playmaker: { label: 'Playmaker', desc: 'Runs the offense', pos: [0], unlock: 0, boost: { pass: 14, handle: 12, speed: 6 } },
  slasher: { label: 'Slasher', desc: 'Attacks the rim', pos: [1, 2], unlock: 0, boost: { inside: 12, dunk: 14, speed: 8 } },
  lockdown: { label: 'Lockdown Defender', desc: 'Shuts opponents down', pos: [0, 1, 2], unlock: 0, boost: { def: 14, steal: 12, block: 6, speed: 4 } },
  glass: { label: 'Glass Cleaner', desc: 'Owns the boards', pos: [3, 4], unlock: 0, boost: { reb: 16, block: 12, inside: 8 } },
  threeD: { label: '3-and-D Wing', desc: 'Hits threes, guards the best', pos: [1, 2], unlock: 72, boost: { three: 11, def: 11, steal: 7, mid: 3 } },
  shotCreator: { label: 'Shot Creator', desc: 'Gets a bucket from anywhere', pos: [0, 1], unlock: 74, boost: { mid: 13, handle: 10, three: 7, inside: 3 } },
  stretchBig: { label: 'Stretch Big', desc: 'A big who shoots', pos: [3, 4], unlock: 78, boost: { three: 13, mid: 9, reb: 8, block: 4 } },
  postScorer: { label: 'Post Scorer', desc: 'Unstoppable down low', pos: [3, 4], unlock: 80, boost: { inside: 15, mid: 8, reb: 7, dunk: 5 } },
  rimProtector: { label: 'Rim Protector', desc: 'Nothing easy at the rim', pos: [3, 4], unlock: 82, boost: { block: 16, def: 11, reb: 8 } },
  speedster: { label: 'Speedster', desc: 'Fastest player on the floor', pos: [0, 1], unlock: 76, boost: { speed: 15, handle: 9, steal: 7, inside: 4 } },
  floorGeneral: { label: 'Floor General', desc: 'Sees every play before it happens', pos: [0], unlock: 0, boost: { pass: 16, handle: 10, def: 4, steal: 3 } },
  scoringGuard: { label: 'Scoring Guard', desc: 'Pure bucket-getter from the backcourt', pos: [0, 1], unlock: 74, boost: { mid: 11, three: 11, handle: 8, inside: 3 } },
  twoWayWing: { label: 'Two-Way Wing', desc: 'Guards the best wing and scores', pos: [2], unlock: 0, boost: { def: 10, three: 8, steal: 8, speed: 4, mid: 3 } },
  pointForward: { label: 'Point Forward', desc: 'A big wing who runs the offense', pos: [2, 3], unlock: 76, boost: { pass: 13, handle: 10, reb: 8, inside: 4 } },
  enforcer: { label: 'Enforcer', desc: 'Physical, hard-nosed defense and rebounding', pos: [3, 4], unlock: 0, boost: { def: 12, reb: 12, block: 6, inside: 6 } },
  lobThreat: { label: 'Lob Threat', desc: 'Lives above the rim, finishes everything', pos: [4], unlock: 0, boost: { dunk: 16, inside: 10, block: 6, speed: 3 } },
  playBig: { label: 'Playmaking Big', desc: 'A center who passes like a guard', pos: [3, 4], unlock: 78, boost: { pass: 14, reb: 8, inside: 7, handle: 4 } },
  allAround: { label: 'All-Around', desc: 'Good at everything', pos: [0, 1, 2, 3, 4], unlock: 0, boost: { three: 4, mid: 4, inside: 4, pass: 4, handle: 4, def: 4, reb: 4, speed: 3, steal: 2, block: 2 } },
};
// Like FC PlayStyles: the starter styles are open from day one, the rest unlock as your OVR rises.
// A style you have unlocked can be equipped (up to 2 extras) for 40% of its rating boosts on top of your primary style.
export const MAX_EXTRA_STYLES = 2;
export function styleUnlocked(ovr, key, c) { return !!(c && c.adminUnlock) || ovr >= ARCHETYPES[key].unlock; }
export function extraStyles(c) { return (c.styles || []).filter((k) => ARCHETYPES[k] && k !== c.archetype); }
export function effectiveRatings(c) {
  const r = { ...c.ratings };
  for (const k of extraStyles(c)) for (const [a, v] of Object.entries(ARCHETYPES[k].boost)) r[a] = Math.min(99, r[a] + Math.round(v * 0.4));
  // badges earned on the court add a little on top
  for (const b of badgeList(c)) if (b.tier > 0) for (const a of b.attrs) r[a] = Math.min(99, (r[a] || 60) + BADGE_BOOST[b.tier]);
  return r;
}

// ---------- Badges: earned by what your player does in games (Bronze, Silver, Gold, Hall of Fame) ----------
export const BADGE_TIERS = ['', 'Bronze', 'Silver', 'Gold', 'Hall of Fame'];
export const BADGE_BOOST = [0, 1, 2, 3, 5];
export const BADGES = [
  { id: 'deadeye', name: 'Deadeye', icon: '🎯', stat: 'tpm', what: 'threes made', at: [15, 40, 90, 180], attrs: ['three'] },
  { id: 'posterizer', name: 'Posterizer', icon: '🔥', stat: 'dunks', what: 'dunks', at: [5, 15, 35, 70], attrs: ['dunk'] },
  { id: 'lockdown', name: 'Lockdown', icon: '🛡️', stat: 'stl', what: 'steals', at: [8, 25, 55, 110], attrs: ['steal', 'def'] },
  { id: 'rim', name: 'Rim Protector', icon: '🛑', stat: 'blk', what: 'blocks', at: [6, 18, 40, 80], attrs: ['block'] },
  { id: 'glass', name: 'Glass Cleaner', icon: '🙌', stat: 'reb', what: 'rebounds', at: [40, 120, 260, 500], attrs: ['reb'] },
  { id: 'general', name: 'Floor General', icon: '🧠', stat: 'ast', what: 'assists', at: [30, 90, 200, 400], attrs: ['pass'] },
  { id: 'clutch', name: 'Clutch', icon: '🧊', stat: 'clutch', what: 'baskets in the last 2 minutes of a close game', at: [2, 6, 15, 30], attrs: ['mid', 'three'] },
  { id: 'bucket', name: 'Bucket Getter', icon: '💰', stat: 'g20', what: '20-point games', at: [1, 4, 10, 25], attrs: ['mid', 'inside'] },
];
export function badgeList(c) {
  const t = (c && c.totals) || {};
  return BADGES.map((b) => {
    const v = t[b.stat] || 0;
    const tier = b.at.filter((x) => v >= x).length;
    return { ...b, value: v, tier, next: tier < 4 ? b.at[tier] : null, prev: tier ? b.at[tier - 1] : 0 };
  });
}
export function toggleStyle(s, key) {
  const c = s.career;
  if (!styleUnlocked(careerOvr(c), key, c) || key === c.archetype) return false;
  c.styles = extraStyles(c);
  if (c.styles.includes(key)) c.styles = c.styles.filter((k) => k !== key);
  else if (c.styles.length < MAX_EXTRA_STYLES) c.styles.push(key);
  else return false;
  save(s);
  return true;
}
const POS = ['PG', 'SG', 'SF', 'PF', 'C'];
const POS_HEIGHT = [1.88, 1.96, 2.03, 2.08, 2.13];

export function careerOvr(c) {
  const v = Object.values(c.ratings);
  return Math.max(40, Math.min(99, Math.round(v.reduce((a, b) => a + b, 0) / v.length + 6)));
}
export function tier(ovr) {
  if (ovr >= 93) return { name: 'Legend', cls: 'legend' };
  if (ovr >= 86) return { name: 'Diamond', cls: 'diamond' };
  if (ovr >= 78) return { name: 'Gold', cls: 'gold' };
  if (ovr >= 70) return { name: 'Silver', cls: 'silver' };
  return { name: 'Bronze', cls: 'bronze' };
}

export function newCareerPlayer({ first, last, pos, number, archetype, skin, hair, hairStyle, beard = 0, shotSig = 0 }) {
  const ratings = {};
  for (const [k] of ATTRS) ratings[k] = 60;
  // Position shapes the base, archetype adds the specialty
  const big = pos >= 3;
  ratings.reb += big ? 8 : -4; ratings.block += big ? 6 : -6; ratings.speed += big ? -4 : 6; ratings.handle += big ? -6 : 6; ratings.three += big ? -4 : 3;
  for (const [k, v] of Object.entries(ARCHETYPES[archetype].boost)) ratings[k] += v;
  for (const k of Object.keys(ratings)) ratings[k] = Math.max(40, Math.min(99, ratings[k]));
  return {
    first, last, pos, number, archetype, skin, hair, hairStyle, beard, shotSig,
    height: POS_HEIGHT[pos], ratings, rp: 30, earned: 0, games: 0, upgrades: 0,
    totals: { pts: 0, reb: 0, ast: 0, stl: 0, blk: 0 }, best: { pts: 0 }, titles: 0, log: [],
  };
}

// Team data with the career player swapped in as the starter at their position
export function careerTeamData(s) {
  const base = scaledTeam(s.team, s.year, 0.5);
  const c = s.career;
  const me = {
    first: c.first, last: c.last, pos: POS[c.pos], number: c.number, height: c.height, skin: c.skin, hair: c.hair, hairStyle: c.hairStyle, beard: c.beard ?? 0, shotSig: c.shotSig ?? 0,
    headband: false, sleeve: true, ratings: effectiveRatings(c), styles: [c.archetype, ...extraStyles(c)], ovr: careerOvr(c), isMe: true,
  };
  const sp = sponsorOf(c);
  if (sp) { me.shoeUpper = sp.shoes[0]; me.shoeSole = sp.shoes[1]; }
  const roster = base.roster.slice();
  // The old starter moves to the bench in place of the previous backup
  roster[benchSlot(roster, roster[c.pos].pos)] = { ...roster[c.pos], bench: true };
  roster[c.pos] = me;
  return { ...base, roster };
}

export function upgradeCost(rating) { return rating >= 99 ? Infinity : Math.round(4 + Math.max(0, rating - 55) * 0.45); }
export function upgrade(s, attr) {
  const c = s.career;
  const cost = upgradeCost(c.ratings[attr]);
  if (c.rp < cost) return false;
  c.rp -= cost; c.ratings[attr]++; c.upgrades++;
  save(s);
  return true;
}

// Turn one game's stat line into a grade and Rep Points
export function careerReward(s, line, won) {
  const c = s.career;
  const score = line.pts + line.reb * 1.2 + line.ast * 1.5 + line.stl * 2.5 + line.blk * 2.5 - line.to * 1.5 - Math.max(0, line.fga - line.fgm) * 0.4;
  const per = score / Math.max(1, s.q * 4 / 8); // normalize to an 8-minute game
  const grade = per >= 26 ? 'A+' : per >= 20 ? 'A' : per >= 15 ? 'B+' : per >= 11 ? 'B' : per >= 7 ? 'C+' : per >= 4 ? 'C' : 'D';
  const gradeBonus = { 'A+': 30, A: 22, 'B+': 16, B: 11, 'C+': 7, C: 4, D: 1 }[grade];
  const sp = sponsorOf(c), pay = sp ? sp.pay : 0;
  const rp = Math.round(8 + gradeBonus + (won ? 10 : 0) + Math.min(20, score * 0.5)) + pay;
  c.rp += rp; c.earned += rp; c.games++;
  const before = badgeList(c).map((b) => b.tier);
  for (const k of ['pts', 'reb', 'ast', 'stl', 'blk']) c.totals[k] += line[k];
  for (const k of ['tpm', 'dunks', 'clutch']) c.totals[k] = (c.totals[k] || 0) + (line[k] || 0);
  if (line.pts >= 20) c.totals.g20 = (c.totals.g20 || 0) + 1;
  const badges = badgeList(c).filter((b, i) => b.tier > before[i]).map((b) => ({ name: b.name, icon: b.icon, tier: BADGE_TIERS[b.tier] }));
  c.best.pts = Math.max(c.best.pts, line.pts);
  c.log.unshift({ pts: line.pts, reb: line.reb, ast: line.ast, grade, rp, won });
  c.log = c.log.slice(0, 8);
  save(s);
  return { grade, rp, pay, badges };
}

// Roll into a new season with the same player
export function nextYear(s) {
  const c = s.career;
  const n = newSeason({ kind: s.kind, team: s.team, diff: s.diff, q: s.q, career: c, year: (s.year || 1) + 1, slot: s.slot || 1 });
  n.chem = { pts: Math.round(chemistry(s) * 0.7) };     // a summer apart: most of the chemistry carries over
  n.signings = s.signings || [];
  n.leagueRosters = s.leagueRosters || {};         // trades stand from year to year
  n.history = s.history || [];
  makeOffers(n);
  return n;
}

// ---------- The whole league: season lines, awards and the All-Star game ----------
// Your team's players have real box scores (from games you played). Everyone else gets a believable line built from
// their ratings and their team's real scoring this season (simulated games give team scores only), so the awards
// race is fair: the numbers are on the same scale as the games you play.
const strHash = (str) => { let h = 2166136261; for (const ch of String(str)) { h ^= ch.charCodeAt(0); h = Math.imul(h, 16777619); } return h >>> 0; };
const jitter = (key, salt) => 0.88 + ((strHash(`${key}|${salt}`) % 1000) / 1000) * 0.24;   // 0.88 .. 1.12, fixed per player and season
const teamDataOf = (s, idx) => (idx === s.team ? withSignings(s, s.career ? careerTeamData(s) : TEAMS[idx]) : s.career ? scaledTeam(idx, s.year) : TEAMS[idx]);
export function leagueLines(s) {
  const table = standings(s);
  const out = [];
  for (let idx = 0; idx < N; idx++) {
    const rec = table.find((x) => x.team === idx);
    const gp = rec.w + rec.l;
    const ppgTeam = gp ? rec.pf / gp : s.q * 4 * 5.4;
    const td = teamDataOf(s, idx);
    const R = (p, k) => (p.ratings && p.ratings[k]) || 60;
    const share = (p, f) => (p.bench ? 0.38 : 1) * Math.max(0.15, f(p));
    const roster = td.roster;
    const w = {
      pts: roster.map((p) => share(p, (q) => ((R(q, 'three') + R(q, 'mid') + R(q, 'inside')) / 3 - 52) / 30)),
      reb: roster.map((p) => share(p, (q) => (R(q, 'reb') - 45) / 35)),
      ast: roster.map((p) => share(p, (q) => (R(q, 'pass') - 45) / 35)),
      stl: roster.map((p) => share(p, (q) => (R(q, 'steal') - 45) / 35)),
      blk: roster.map((p) => share(p, (q) => (R(q, 'block') - 45) / 35)),
    };
    const tot = Object.fromEntries(Object.entries(w).map(([k, a]) => [k, a.reduce((x, y) => x + y, 0) || 1]));
    const per = { pts: ppgTeam, reb: ppgTeam * 0.42, ast: ppgTeam * 0.22, stl: ppgTeam * 0.06, blk: ppgTeam * 0.05 };
    roster.forEach((p, i) => {
      const key = playerKey(p);
      const real = idx === s.team && s.stats[key] && s.stats[key].gp > 0 ? s.stats[key] : null;
      const line = { key, name: `${p.first} ${p.last}`, pos: p.pos, team: idx, bench: !!p.bench, ovr: p.ovr || 70, def: R(p, 'def'), isMe: !!p.isMe, gp: real ? real.gp : gp, data: p, real: !!real };
      for (const k of ['pts', 'reb', 'ast', 'stl', 'blk']) line[k] = real ? real[k] / real.gp : (per[k] * w[k][i] / tot[k]) * jitter(key, `${s.year}${k}`);
      out.push(line);
    });
  }
  return out;
}
const impact = (x) => x.pts + 1.1 * x.reb + 1.4 * x.ast + 2 * (x.stl + x.blk);

// Awards, decided when the regular season ends. Rep Points for the career player who wins one.
export const AWARD_RP = { mvp: 150, dpoy: 100, sixth: 75, scoring: 60, first: 50 };
export function computeAwards(s) {
  const L = leagueLines(s).filter((x) => x.gp > 0);
  if (!L.length) return null;
  const table = standings(s);
  const winPct = (idx) => { const r = table.find((x) => x.team === idx); return r.w + r.l ? r.w / (r.w + r.l) : 0.5; };
  const best = (list, f) => list.slice().sort((a, b) => f(b) - f(a))[0];
  const pack = (x) => x && { key: x.key, name: x.name, pos: x.pos, team: x.team, isMe: x.isMe, line: `${x.pts.toFixed(1)} PTS · ${x.reb.toFixed(1)} REB · ${x.ast.toFixed(1)} AST` };
  const mvp = best(L, (x) => impact(x) * (0.75 + 0.5 * winPct(x.team)));
  const dpoy = best(L, (x) => 2.6 * (x.stl + x.blk) + 0.35 * x.reb + (x.def - 70) * 0.06);
  const sixth = best(L.filter((x) => x.bench), impact);
  const scoring = best(L, (x) => x.pts);
  // First team: two guards, two forwards and a center
  const first = [];
  const pick = (pos, n) => L.filter((x) => pos.includes(x.pos) && !first.includes(x)).sort((a, b) => impact(b) * (0.8 + 0.4 * winPct(b.team)) - impact(a) * (0.8 + 0.4 * winPct(a.team))).slice(0, n).forEach((x) => first.push(x));
  pick(['PG', 'SG'], 2); pick(['SF', 'PF'], 2); pick(['C'], 1);
  const a = { year: s.year, mvp: pack(mvp), dpoy: pack(dpoy), sixth: pack(sixth), scoring: { ...pack(scoring), line: `${scoring.pts.toFixed(1)} points a game` }, first: first.map(pack) };
  if (s.career) {
    const won = [];
    for (const k of ['mvp', 'dpoy', 'sixth', 'scoring']) if (a[k] && a[k].isMe) won.push(k);
    if (a.first.some((x) => x.isMe)) won.push('first');
    const rp = won.reduce((t, k) => t + AWARD_RP[k], 0);
    s.career.rp += rp; s.career.earned = (s.career.earned || 0) + rp;
    s.career.awards = [...(s.career.awards || []), ...won.map((k) => ({ year: s.year, award: k }))];
    a.mine = won; a.rp = rp;
  }
  return a;
}

// The All-Star break comes halfway through the season: East (the first eight teams) against West (the other eight)
export const ALLSTAR_ROUND = Math.floor(SEASON_GAMES / 2);
const CONF = { east: { id: 'EST', city: 'East', name: 'All-Stars', primary: '#1d4ed8', secondary: '#f8fafc', accent: '#ef4444' },
  west: { id: 'WST', city: 'West', name: 'All-Stars', primary: '#dc2626', secondary: '#f8fafc', accent: '#1d4ed8' } };
export const confOf = (idx) => (idx < N / 2 ? 'east' : 'west');
export function allStarTeams(s) {
  const table = standings(s);
  const winPct = (idx) => { const r = table.find((x) => x.team === idx); return r.w + r.l ? r.w / (r.w + r.l) : 0.5; };
  const L = leagueLines(s);
  const score = (x) => impact(x) * (0.85 + 0.3 * winPct(x.team)) + x.ovr * 0.12 + (x.isMe ? 1.5 : 0);
  const make = (conf) => {
    const pool = L.filter((x) => confOf(x.team) === conf).sort((a, b) => score(b) - score(a));
    const picked = [];
    const take = (pos, n) => pool.filter((x) => pos.includes(x.pos) && !picked.includes(x)).slice(0, n).forEach((x) => picked.push(x));
    take(['PG', 'SG'], 2); take(['SF', 'PF'], 2); take(['C'], 1);              // the starters
    pool.filter((x) => !picked.includes(x)).slice(0, 5).forEach((x) => picked.push(x));   // the best five left
    // a career player who made it starts (in place of the starter in his spot)
    const me = picked.findIndex((x) => x.isMe);
    if (me >= 5) {
      const grp = ['PG', 'SG'].includes(picked[me].pos) ? ['PG', 'SG'] : ['SF', 'PF'].includes(picked[me].pos) ? ['SF', 'PF'] : ['C'];
      const st = picked.slice(0, 5).findIndex((x) => grp.includes(x.pos));
      const j = st >= 0 ? st : 4;
      [picked[j], picked[me]] = [picked[me], picked[j]];
    }
    const roster = picked.map((x, i) => ({ ...x.data, bench: i >= 5, fromTeam: TEAMS[x.team].id }));
    const ovr = Math.round(roster.slice(0, 5).reduce((t, p) => t + (p.ovr || 80), 0) / 5);
    return { ...CONF[conf], ovr, logo: { symbol: '★', shape: 'circle' }, roster, homeStyle: 'color' };
  };
  return { east: make('east'), west: make('west') };
}
