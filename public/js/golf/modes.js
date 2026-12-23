// The golf modes: Pro Career (from the Challenger Tour up to the Power Play Tour, the majors and the Apex League), the
// Majors as one-off events, an Apex League season with a team, challenges with medals, practice on any hole, and online.
import { COURSES, courseById, coursePar, getHole, S, YD, FT, THEMES } from './sim/course.js';
import { R as BALL_R } from './sim/ball.js';
import { toParText } from './sim/round.js';
import { rng, hash32, clamp } from './sim/rng.js';
import { esc } from './hud.js';
import { world, golferById, opponents, makeOutfit, ATTR, ATTR_NAME, STYLE_NAME, overall, flagOf, COUNTRIES } from './golfers.js';
import { TOURS, MAJORS, APEX_TEAMS, schedule, makeEvent, simField, simRound, standings, boardRows, endRound, results, rankAfter, worldRanking, money } from './tour.js';
import { load, save, holesFor, crestOf } from './app.js';
import { sfx } from '../audio.js';

const KEY = 'pph-golf-career';
const store = () => load(KEY, {}) || {};
const put = (k, v) => { const s = store(); s[k] = v; save(KEY, s); };
const ROUND_PLAY = [['18', 'All 18 holes'], ['back', 'Back 9'], ['last6', 'Last 6'], ['last3', 'Last 3'], ['sim', 'Simulate']];
const playHoles = (opt) => (opt === '18' ? [...Array(18).keys()] : opt === 'back' ? [...Array(9).keys()].map((i) => i + 9) : opt === 'last6' ? [12, 13, 14, 15, 16, 17] : opt === 'last3' ? [15, 16, 17] : []);
const ord = (n) => { const s = ['th', 'st', 'nd', 'rd'], v = n % 100; return n + (s[(v - 20) % 10] || s[v] || s[0]); };
const posName = (r) => (r.cut ? 'Missed cut' : r.pos === 1 ? (r.posText === '1' ? 'Winner' : 'T1') : r.posText);
const tpClass = (t) => (t < 0 ? 'g-under' : t > 0 ? 'g-over' : '');
const tpCell = (t) => `<b class="${tpClass(t)}">${toParText(t)}</b>`;

export function subtitles(A) {
  const s = store();
  const c = s.career;
  const won = (s.majorsWon || []).length;
  return {
    career: c ? `${esc(c.me.name)} · ${TOURS[c.tour].name} · Season ${c.season}` : 'Start on the Challenger Tour and climb to the top',
    majors: won ? `${won} major${won > 1 ? 's' : ''} won` : 'Four championships. Win one.',
    apex: s.apex ? `${APEX_TEAMS.find((t) => t.id === s.apex.team).name} · Event ${Math.min(s.apex.idx + 1, s.apex.sched.length)} of ${s.apex.sched.length}` : 'Twelve teams of four · join one',
    chal: (() => { const m = s.medals || {}; const g = Object.values(m).filter((x) => x === 3).length; return `${Object.keys(m).length} of ${CHALLENGES.length} done · ${g} gold`; })(),
  };
}

// ---------- shared: playing a round of an event ----------
// E: the event state. who: the player record (id, name, flag, attr, look, outfit, ovr). opt: which holes to play.
// Plays the chosen holes with two of the field alongside, simulates the rest, and fills in the round for everyone.
async function playEventRound(A, E, who, opt, save) {
  const course = courseById(E.ev.course);
  simField(E, who);
  const mine = E.entries.find((e) => e.id === who.id);
  const holes = playHoles(opt);
  const sim = simRound(who.ovr, course, hash32('mine', E.ev.id, E.round, Date.now() & 0xffff), 0);
  if (!holes.length) { mine.rounds[E.round] = sim; save(); return { done: true }; }
  // partners: the two players nearest on the leaderboard (in round 1, two of a similar standard)
  const rows = standings(E, who).filter((r) => !r.me && !r.cut);
  const myRow = standings(E, who).find((r) => r.me);
  const near = rows.slice().sort((a, b) => Math.abs(a.toPar - myRow.toPar) - Math.abs(b.toPar - myRow.toPar) || Math.random() - 0.5).slice(0, 2);
  const partners = near.map((r) => golferById(r.id)).filter(Boolean);
  const players = [A.humanPlayer({ me: who, id: who.id, attr: who.attr }), ...partners.map(A.proPlayer)];
  const par = coursePar(course);
  const before = (id) => { const e = E.entries.find((x) => x.id === id); let t = 0; for (let k = 0; k < E.round; k++) if (e.rounds[k]) t += e.rounds[k].reduce((a, b) => a + b, 0) - par; return t; };
  const preHoles = [...Array(holes[0]).keys()];
  const pre = (id) => { const e = E.entries.find((x) => x.id === id); const rd = id === who.id ? sim : e.rounds[E.round]; return preHoles.reduce((t, h) => t + rd[h] - course.par[h], 0); };
  const title = `${E.ev.name} · Round ${E.round + 1}`;
  const board = (Rd) => {
    const over = {};
    let thru = holes[0];
    for (const p of Rd.players) {
      const played = p.card.filter(Boolean);
      over[p.id] = { toPar: before(p.id) + pre(p.id) + played.reduce((t, c) => t + c.strokes - c.par, 0), thru: holes[0] + played.length };
      if (p.human) thru = holes[0] + played.length;
    }
    return boardRows(E, who, { thru, over });
  };
  const out = await A.play({ course, holes, players, seed: hash32(E.ev.id, E.round), day: E.round, title, board, boardTitle: E.ev.name, quitText: 'Leave the round (simulate the rest)', keepOnQuit: true, stimp: E.ev.major ? 12.8 : A.prefs.stimp, gallery: E.ev.major || E.ev.finale ? 1.6 : 1 });
  if (!out) return { done: false };
  // the holes played count for everyone in the group; the rest are simulated
  for (const p of out.Rd.players) {
    const e = E.entries.find((x) => x.id === p.id);
    const rd = (p.id === who.id ? sim : e.rounds[E.round]).slice();
    out.Rd.holes.forEach((h, k) => { if (p.card[k]) rd[h] = p.card[k].strokes; });
    e.rounds[E.round] = rd;
  }
  save();
  return { done: true, Rd: out.Rd, quit: !!out.quit };
}

function leaderboardHtml(E, who, o = {}) {
  const rows = standings(E, who);
  const R = E.ev.rounds;
  const show = o.all ? rows : rows.filter((r, i) => i < (o.top || 12) || r.me);
  return `<table class="soc-table g-lbtab"><tr><th>Pos</th><th>Player</th><th>To par</th>${[...Array(R).keys()].map((k) => `<th>R${k + 1}</th>`).join('')}<th>Tot</th>${o.money ? '<th>Prize</th>' : ''}</tr>${show.map((r) => `<tr class="${r.me ? 'me' : ''}${r.cut ? ' cut' : ''}"><td>${esc(r.posText)}</td><td>${r.flag} ${esc(r.full)}</td><td>${tpCell(r.toPar)}</td>${[...Array(R).keys()].map((k) => `<td>${r.rounds[k] ?? ''}</td>`).join('')}<td>${r.strokes || ''}</td>${o.money ? `<td>${r.money ? money(r.money) : ''}</td>` : ''}</tr>`).join('')}</table>${E.cutLine != null ? `<p class="hint">Cut: ${toParText(E.cutLine)}</p>` : ''}`;
}

// =====================================================================
// PRO CAREER
// =====================================================================
function newCareer(A, setup) {
  const style = setup.style;
  const base = { bomber: { pow: 76, acc: 62, ctl: 66, sht: 64, put: 66, rec: 68, men: 64 }, plotter: { pow: 63, acc: 76, ctl: 71, sht: 66, put: 67, rec: 62, men: 67 }, wizard: { pow: 64, acc: 65, ctl: 68, sht: 76, put: 70, rec: 71, men: 64 }, putter: { pow: 65, acc: 66, ctl: 66, sht: 68, put: 77, rec: 63, men: 68 }, allround: { pow: 68, acc: 68, ctl: 68, sht: 68, put: 68, rec: 68, men: 68 } }[style];
  const me = { id: 'me', name: setup.name, country: setup.country, flag: flagOf(setup.country), look: { ...A.me.look, first: setup.name }, outfit: { ...A.me.outfit }, attr: { ...base }, style, xp: 0, tour: 'chl' };
  me.ovr = overall(me.attr);
  const C = { v: 1, me, season: 1, tour: 'chl', idx: 0, sched: careerSchedule('chl', 1), seasonPts: {}, seasonMoney: {}, money: 0, earned: 0, rankPts: {}, event: null, history: [], wins: 0, majors: [], cuts: 0, top10: 0, starts: 0, opt: 'back', apexTeam: null, apexOffer: false, log: ['Welcome to the Challenger Tour. Finish the season in the top 10 to earn a Power Play Tour card.'] };
  for (const g of world()) C.rankPts[g.id] = g.pts;
  return C;
}
// a season's events, with the majors added for those on the Challenger and International tours (if invited)
function careerSchedule(tour, season) {
  const ev = schedule(tour, season);
  if (tour === 'chl' || tour === 'intl' || tour === 'apex') {
    const at = [2, 4, 6, 8];
    MAJORS.forEach((m, k) => ev.splice(Math.min(ev.length, at[k] + k), 0, { id: `${m.id}-${season}`, name: m.name, tour: 'ppt', course: m.course, purse: 18 + k * 0.5, pts: 0, major: m.id, rounds: 4, fieldSize: 78, cut: 44, invite: true }));
  }
  return ev;
}
const careerSave = (C) => put('career', C);
const meRec = (C) => ({ ...C.me, ovr: overall(C.me.attr) });

export function career(A) {
  const C = store().career;
  if (!C) return careerCreate(A);
  careerHub(A);
}
function careerCreate(A) {
  const setup = { name: A.me.name && A.me.name !== 'You' ? A.me.name : '', country: A.me.country || 'USA', style: 'allround' };
  A.page('Pro Career · New player', `
    <p class="hint">Turn pro on the Challenger Tour. Win money and points, earn a Power Play Tour card, get into the majors, climb the world ranking, and maybe sign for an Apex League team.</p>
    <div class="soc-cols">
      <div><h3>You</h3>
        <p class="hint">Name</p><input class="g-input" id="cName" maxlength="16" placeholder="Your name" value="${esc(setup.name)}">
        <p class="hint" style="margin-top:10px">Country</p><select class="g-input" id="cCountry">${COUNTRIES.map((c) => `<option value="${c.code}"${c.code === setup.country ? ' selected' : ''}>${c.flag} ${c.code}</option>`).join('')}</select>
        <p class="hint" style="margin-top:10px">Your looks and clothes come from <b>Your golfer</b> on the golf home screen.</p>
      </div>
      <div><h3>Play style</h3>${A.seg('style', Object.keys(STYLE_NAME).filter((k) => k !== 'grinder').map((k) => [k, STYLE_NAME[k]]), setup.style)}
        <p class="hint" id="cStyle" style="margin-top:10px"></p>
        <p class="hint" style="margin-top:10px">Holes you play each round</p>${A.seg('opt', ROUND_PLAY.filter((x) => x[0] !== 'sim'), 'back')}
        <p class="hint">The rest of each round is simulated from your ratings. Change it any time.</p>
      </div>
    </div>
    <div class="soc-row end"><button type="button" class="soc-btn primary" id="cGo">Turn pro ›</button></div>`, A.openHub, (el) => {
    const desc = { bomber: 'Long off the tee, wild at times.', plotter: 'Fairways and greens. Shorter, but rarely in trouble.', wizard: 'Magic around the greens and out of trouble.', putter: 'Holes everything inside 15 feet.', allround: 'No weaknesses, no big strengths.' };
    const upd = () => { el.querySelector('#cStyle').textContent = desc[setup.style]; };
    let opt = 'back';
    el.querySelectorAll('[data-seg]').forEach((s) => s.querySelectorAll('button').forEach((b) => b.addEventListener('click', () => {
      if (s.dataset.seg === 'style') setup.style = b.dataset.v; else opt = b.dataset.v;
      s.querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b)); sfx.menu(); upd();
    })));
    upd();
    el.querySelector('#cGo').addEventListener('click', () => {
      setup.name = (el.querySelector('#cName').value || '').trim().slice(0, 16) || 'Rookie';
      setup.country = el.querySelector('#cCountry').value;
      const C = newCareer(A, setup);
      C.opt = opt;
      careerSave(C); sfx.select(); careerHub(A);
    });
  });
}
function careerHub(A) {
  const C = store().career;
  const me = meRec(C);
  const T = TOURS[C.tour];
  const rank = worldRanking(C.rankPts, me).find((x) => x.me).rank;
  const race = raceTable(C);
  const myRace = race.findIndex((x) => x.me) + 1;
  const ev = C.sched[C.idx];
  const E = C.event;
  const evCard = ev ? `<div class="g-evcard${ev.major ? ' major' : ''}" style="--c:${ev.major ? MAJORS.find((m) => m.id === ev.major).color : T.color}">
      <div class="g-evtop"><span class="g-evbadge">${ev.major ? 'MAJOR' : ev.finale ? 'FINALE' : TOURS[ev.tour].short}</span><span>${crestOf(courseById(ev.course))} ${esc(courseById(ev.course).name)}</span><span class="grow"></span><span>Purse ${money(ev.purse)}</span></div>
      <div class="g-evname">${esc(ev.name)}</div>
      <div class="hint">${E ? (E.done ? 'Finished' : `Round ${E.round + 1} of ${ev.rounds}${E.cutLine != null ? ` · cut ${toParText(E.cutLine)}` : ''}`) : `Event ${C.idx + 1} of ${C.sched.length} · ${ev.rounds} rounds${ev.cut ? ' · cut after round 2' : ' · no cut'}`}</div>
      ${E && !E.done ? `<div class="g-mini">${boardMini(E, me)}</div>` : ''}
    </div>` : '<div class="g-evcard"><div class="g-evname">Season complete</div></div>';
  const sched = C.sched.map((e, i) => {
    const h = C.history.find((x) => x.id === e.id);
    return `<tr class="${i === C.idx ? 'me' : ''}"><td>${i + 1}</td><td>${e.major ? '🏆 ' : ''}${esc(e.name)}</td><td>${esc(courseById(e.course).name)}</td><td>${h ? esc(h.pos) : i < C.idx ? '—' : ''}</td><td>${h && h.money ? money(h.money) : ''}</td></tr>`;
  }).join('');
  A.page(`Pro Career · Season ${C.season}`, `
    <div class="g-chead"><span class="g-cflag">${me.flag}</span><div><div class="g-cname">${esc(me.name)} <span class="soc-chip">OVR ${me.ovr}</span></div><div class="hint">${T.name} · World No. ${rank} · ${C.tour === 'apex' ? `${APEX_TEAMS.find((t) => t.id === C.apexTeam)?.name || ''}` : `Power Cup ${ord(myRace)}`} · ${money(C.money)} this season · ${C.wins} win${C.wins === 1 ? '' : 's'}${C.majors.length ? ` · ${C.majors.length} major${C.majors.length > 1 ? 's' : ''}` : ''}</div></div>
      ${C.me.xp ? `<button type="button" class="soc-btn primary" data-k="skills">✦ ${C.me.xp} skill points</button>` : ''}</div>
    ${C.log.length ? `<div class="g-news">${C.log.slice(-2).map((l) => `<div>📰 ${esc(l)}</div>`).join('')}</div>` : ''}
    <div class="soc-cols">
      <div>${evCard}
        <p class="hint" style="margin-top:10px">Holes you play each round</p>${A.seg('opt', ROUND_PLAY, C.opt)}
        <div class="soc-row" style="margin-top:10px;flex-wrap:wrap">
          ${ev ? `<button type="button" class="soc-btn primary" data-k="play">${E && !E.done ? `Play round ${E.round + 1} ›` : ev.invite && !invited(C, rank) ? 'Not invited · skip ›' : 'Start the event ›'}</button>` : `<button type="button" class="soc-btn primary" data-k="season">Season review ›</button>`}
          ${E ? '<button type="button" class="soc-btn" data-k="board">Leaderboard</button>' : ''}
        </div>
      </div>
      <div><h3>Schedule</h3><div class="g-scroll"><table class="soc-table">${sched}</table></div></div>
    </div>
    <div class="soc-row end" style="flex-wrap:wrap">
      <button type="button" class="soc-btn" data-k="race">${C.tour === 'apex' ? 'Standings' : 'Power Cup'}</button>
      <button type="button" class="soc-btn" data-k="rank">World ranking</button>
      <button type="button" class="soc-btn" data-k="skills">Skills</button>
      <button type="button" class="soc-btn" data-k="trophies">Trophies</button>
      <button type="button" class="soc-btn" data-k="look">Your golfer</button>
      <button type="button" class="soc-btn" data-k="retire">Retire</button>
    </div>`, A.openHub, (el) => {
    el.querySelectorAll('[data-seg=opt] button').forEach((b) => b.addEventListener('click', () => {
      const C2 = store().career; C2.opt = b.dataset.v; careerSave(C2); sfx.menu();
      el.querySelectorAll('[data-seg=opt] button').forEach((x) => x.classList.toggle('on', x === b));
    }));
    el.querySelectorAll('[data-k]').forEach((b) => b.addEventListener('click', () => {
      const k = b.dataset.k; sfx.menu();
      if (k === 'play') careerPlay(A);
      else if (k === 'board') A.page(`${ev.name} · Leaderboard`, leaderboardHtml(C.event, me, { all: true }), () => careerHub(A));
      else if (k === 'race') A.page(C.tour === 'apex' ? 'Apex League standings' : `Power Cup · ${T.name}`, raceHtml(C), () => careerHub(A));
      else if (k === 'rank') A.page('World ranking', rankHtml(C), () => careerHub(A));
      else if (k === 'skills') skills(A);
      else if (k === 'trophies') trophies(A);
      else if (k === 'season') seasonEnd(A);
      else if (k === 'look') { const C2 = store().career; A.openLook(() => careerHub(A), C2.me, (m) => { careerSave(C2); }); }
      else if (k === 'retire') A.page('Retire?', `<p>End ${esc(C.me.name)}'s career? Your trophies stay in the records, but the career is deleted.</p><div class="soc-row end"><button type="button" class="soc-btn" data-no>Keep playing</button><button type="button" class="soc-btn danger" data-yes>Retire</button></div>`, () => careerHub(A), (e2) => {
        e2.querySelector('[data-no]').addEventListener('click', () => careerHub(A));
        e2.querySelector('[data-yes]').addEventListener('click', () => { const s = store(); delete s.career; save(KEY, s); A.toast('Career ended. Thanks for the memories.'); A.openHub(); });
      });
    }));
  });
}
function boardMini(E, me) {
  const rows = standings(E, me);
  const top = rows.slice(0, 4), mine = rows.find((r) => r.me);
  const list = top.includes(mine) ? top : [...top, mine];
  return list.map((r) => `<div class="${r.me ? 'me' : ''}"><span>${esc(r.posText)}</span><span>${r.flag} ${esc(r.name)}</span>${tpCell(r.toPar)}</div>`).join('');
}
const invited = (C, rank) => rank <= 50 || C.majors.length > 0 || C.tour === 'ppt';
function raceTable(C) {
  const me = meRec(C);
  const pool = world().filter((g) => g.tour === (C.tour === 'apex' ? 'ppt' : C.tour));
  const list = pool.map((g) => ({ id: g.id, name: g.full, flag: g.flag, pts: C.seasonPts[g.id] || 0, money: C.seasonMoney[g.id] || 0 }));
  list.push({ id: 'me', name: me.name, flag: me.flag, pts: C.seasonPts.me || 0, money: C.seasonMoney.me || 0, me: true });
  return list.sort((a, b) => b.pts - a.pts || b.money - a.money);
}
function raceHtml(C) {
  if (C.tour === 'apex') return apexTableHtml(C.apexStand || {});
  const list = raceTable(C);
  const line = C.tour === 'ppt' ? 30 : C.tour === 'chl' ? 10 : 5;
  return `<p class="hint">${C.tour === 'ppt' ? 'The top 30 play the Power Cup Finale. Finish outside the top 70 and you lose your card.' : C.tour === 'chl' ? 'The top 10 at the end of the season earn Power Play Tour cards.' : 'The top 5 earn Power Play Tour cards.'}</p>
    <div class="g-scroll"><table class="soc-table">${list.slice(0, 60).map((x, i) => `<tr class="${x.me ? 'me' : ''}${i === line - 1 ? ' line' : ''}"><td>${i + 1}</td><td>${x.flag} ${esc(x.name)}</td><td class="n">${x.pts} pts</td><td class="n">${money(x.money)}</td></tr>`).join('')}${list.findIndex((x) => x.me) >= 60 ? `<tr class="me"><td>${list.findIndex((x) => x.me) + 1}</td><td>${esc(C.me.name)}</td><td class="n">${C.seasonPts.me || 0} pts</td><td></td></tr>` : ''}</table></div>`;
}
function rankHtml(C) {
  const list = worldRanking(C.rankPts, meRec(C));
  const mine = list.find((x) => x.me);
  const top = list.slice(0, 50);
  return `<div class="g-scroll"><table class="soc-table">${top.map((x) => `<tr class="${x.me ? 'me' : ''}"><td>${x.rank}</td><td>${x.flag} ${esc(x.name)}</td><td>${TOURS[x.tour] ? TOURS[x.tour].short : ''}</td><td class="n">${Math.round(x.pts)}</td></tr>`).join('')}${mine.rank > 50 ? `<tr class="me"><td>${mine.rank}</td><td>${mine.flag} ${esc(mine.name)}</td><td></td><td class="n">${Math.round(mine.pts)}</td></tr>` : ''}</table></div><p class="hint">The top 50 are invited to the majors.</p>`;
}
async function careerPlay(A) {
  let C = store().career;
  const ev = C.sched[C.idx];
  if (!ev) return careerHub(A);
  const me = meRec(C);
  const rank = worldRanking(C.rankPts, me).find((x) => x.me).rank;
  if (!C.event) {
    if (ev.invite && !invited(C, rank)) {
      C.log.push(`Not invited to ${ev.name}. Get into the world top 50.`);
      C.idx++; careerSave(C); return careerHub(A);
    }
    if (ev.tour === 'apex' && C.tour !== 'apex') { C.idx++; careerSave(C); return careerHub(A); }
    C.event = makeEvent(ev, me, { team: C.apexTeam });
    careerSave(C);
  }
  const E = C.event;
  const r = await playEventRound(A, E, me, C.opt, () => careerSave(C));
  C = { ...store().career, event: E };
  if (!r.done) { careerSave(C); return careerHub(A); }
  const rows = endRound(E, me);
  careerSave(C);
  const mine = rows.find((x) => x.me);
  if (E.done) return careerEventEnd(A);
  const cutMsg = E.round === 2 && E.ev.cut ? (E.entries.find((e) => e.me).cut ? `<p class="g-bad">You missed the cut (${toParText(E.cutLine)}).</p>` : `<p class="g-good">You made the cut (${toParText(E.cutLine)}).</p>`) : '';
  A.page(`${E.ev.name} · After round ${E.round}`, `<p>${esc(me.name)}: <b>${esc(mine.posText)}</b> at ${tpCell(mine.toPar)}</p>${cutMsg}${leaderboardHtml(E, me)}
    <div class="soc-row end">${E.entries.find((e) => e.me).cut ? '<button type="button" class="soc-btn primary" data-k="fin">Finish the event ›</button>' : `<button type="button" class="soc-btn primary" data-k="next">Round ${E.round + 1} ›</button>`}</div>`, () => careerHub(A), (el) => {
    const n = el.querySelector('[data-k=next]'); if (n) n.addEventListener('click', () => { sfx.select(); careerPlay(A); });
    const f = el.querySelector('[data-k=fin]'); if (f) f.addEventListener('click', () => {
      sfx.select();
      const C2 = store().career;
      while (!C2.event.done) { simField(C2.event, me); endRound(C2.event, me); }
      careerSave(C2); careerEventEnd(A);
    });
  });
}
function careerEventEnd(A) {
  const C = store().career;
  const E = C.event, me = meRec(C);
  const { rows, teams } = results(E, me);
  const mine = rows.find((x) => x.me);
  // money, points, ranking
  for (const r of rows) {
    if (E.ev.tour === C.tour || (C.tour === 'apex' && E.ev.tour === 'apex')) { C.seasonPts[r.id] = (C.seasonPts[r.id] || 0) + r.points; C.seasonMoney[r.id] = (C.seasonMoney[r.id] || 0) + r.money; }
  }
  C.rankPts = rankAfter(C.rankPts, { rows });
  C.money += mine.money; C.earned += mine.money; C.starts++;
  if (!mine.cut) C.cuts++;
  if (!mine.cut && mine.pos <= 10) C.top10++;
  const win = mine.pos === 1 && mine.posText === '1';
  if (win) { C.wins++; if (E.ev.major) C.majors.push({ id: E.ev.major, season: C.season, name: E.ev.name }); }
  if (teams) {
    C.apexStand = C.apexStand || {};
    teams.forEach((t, i) => { C.apexStand[t.id] = (C.apexStand[t.id] || 0) + Math.max(0, 12 - i) * (E.ev.apexFinal ? 2 : 1); });
  }
  // skill points: more for better finishes
  const xp = mine.cut ? 1 : Math.max(2, Math.round(8 - Math.log2(mine.pos) * 1.4)) + (win ? 4 : 0) + (E.ev.major ? 2 : 0);
  C.me.xp = (C.me.xp || 0) + xp;
  C.history.push({ id: E.ev.id, season: C.season, name: E.ev.name, pos: posName(mine), money: mine.money, major: !!E.ev.major, toPar: mine.toPar });
  if (win) C.log.push(`${me.name} wins ${E.ev.name}${E.ev.major ? ' — a major champion!' : '!'}`);
  else if (!mine.cut && mine.pos <= 10) C.log.push(`${me.name} finishes ${mine.posText} at ${E.ev.name}.`);
  // an Apex League offer for a winner or a top-25 player on the Power Play Tour
  const rank = worldRanking(C.rankPts, me).find((x) => x.me).rank;
  if (!C.apexTeam && !C.apexOffer && C.tour === 'ppt' && (win || rank <= 25)) { C.apexOffer = true; C.log.push('The Apex League wants to sign you. Decide at the end of the season.'); }
  C.event = null; C.idx++;
  careerSave(C);
  const line = A.finished({ player: { card: [], toPar: mine.toPar, total: mine.strokes }, course: courseById(E.ev.course), mode: 'Career', won: win, noXp: true });
  void line;
  if (win) { sfx.applause && sfx.applause(1.5); sfx.cheer && sfx.cheer(1); }
  A.page(`${E.ev.name} · Final`, `
    <div class="g-result ${win ? 'win' : ''}">${win ? `<div class="g-trophy">${E.ev.major ? MAJORS.find((m) => m.id === E.ev.major).trophy : '🏆'}</div><h3>${esc(me.name)} wins!</h3>` : `<h3>${esc(posName(mine))}</h3>`}
      <p>${tpCell(mine.toPar)} · ${money(mine.money)} · ${mine.points} pts · +${xp} skill point${xp > 1 ? 's' : ''}</p></div>
    ${teams ? `<h3>Team result</h3>${apexTeamsHtml(teams, C.apexTeam)}` : ''}
    ${leaderboardHtml(E, me, { money: true })}
    <div class="soc-row end"><button type="button" class="soc-btn primary" data-k="go">Continue ›</button></div>`, () => careerHub(A), (el) => el.querySelector('[data-k=go]').addEventListener('click', () => { sfx.select(); careerHub(A); }));
  // the rewards: Power Pass XP for the event
  try { A.toast(A.finished ? '' : '', 0.1); } catch { /* ignore */ }
}
function seasonEnd(A) {
  const C = store().career;
  const race = raceTable(C);
  const pos = race.findIndex((x) => x.me) + 1;
  let next = C.tour, msg = '';
  if (C.tour === 'chl') { if (pos <= 10) { next = 'ppt'; msg = `You finished ${ord(pos)} in the Challenger Tour standings: you've earned a Power Play Tour card!`; } else if (pos <= 20) { next = 'intl'; msg = `${ord(pos)} on the Challenger Tour: good enough for the International Series.`; } else msg = `${ord(pos)} on the Challenger Tour. Another season down here.`; }
  else if (C.tour === 'intl') { if (pos <= 5) { next = 'ppt'; msg = `${ord(pos)} on the International Series: Power Play Tour card earned!`; } else if (pos > 35) { next = 'chl'; msg = `${ord(pos)}: back to the Challenger Tour.`; } else msg = `${ord(pos)} on the International Series.`; }
  else if (C.tour === 'ppt') { if (pos > 70) { next = 'intl'; msg = `${ord(pos)} in the Power Cup: you've lost your card.`; } else msg = `${ord(pos)} in the Power Cup${pos === 1 ? ' — Power Cup champion!' : ''}.`; }
  else msg = 'Apex League season over.';
  const offer = C.apexOffer && C.tour === 'ppt' && !C.apexTeam;
  A.page(`Season ${C.season} review`, `
    <p>${esc(msg)}</p>
    <table class="soc-table"><tr><td>Money</td><td class="n">${money(C.money)}</td></tr><tr><td>Wins</td><td class="n">${C.history.filter((h) => h.season === C.season && h.pos === 'Winner').length}</td></tr><tr><td>Cuts made</td><td class="n">${C.history.filter((h) => h.season === C.season && h.pos !== 'Missed cut').length} / ${C.history.filter((h) => h.season === C.season).length}</td></tr></table>
    ${offer ? `<h3>The Apex League</h3><p class="hint">An Apex team wants you for next season: three-round events, no cuts, huge purses. You leave the Power Play Tour, but can still play the majors while you're in the world top 50.</p><div class="g-teams">${APEX_TEAMS.slice(0, 6).map((t) => `<button type="button" class="soc-card" data-team="${t.id}" style="--c:${t.color}"><span class="c-ovr">${t.crest}</span><span class="c-name">${esc(t.name)}</span></button>`).join('')}</div>` : ''}
    ${C.tour === 'apex' ? '<div class="soc-row"><button type="button" class="soc-btn" data-k="back">Return to the Power Play Tour</button></div>' : ''}
    <div class="soc-row end"><button type="button" class="soc-btn primary" data-k="next">Start season ${C.season + 1} ›</button></div>`, () => careerHub(A), (el) => {
    let team = null, leave = false;
    el.querySelectorAll('[data-team]').forEach((b) => b.addEventListener('click', () => { team = b.dataset.team; el.querySelectorAll('[data-team]').forEach((x) => x.classList.toggle('on', x === b)); sfx.select(); }));
    const bk = el.querySelector('[data-k=back]'); if (bk) bk.addEventListener('click', () => { leave = true; bk.classList.add('on'); bk.textContent = 'Returning to the Power Play Tour ✔'; sfx.select(); });
    el.querySelector('[data-k=next]').addEventListener('click', () => {
      const C2 = store().career;
      if (team) { next = 'apex'; C2.apexTeam = team; C2.log.push(`${C2.me.name} signs for ${APEX_TEAMS.find((t) => t.id === team).name} in the Apex League.`); }
      if (leave) { next = 'ppt'; C2.apexTeam = null; }
      C2.apexOffer = false;
      C2.season++; C2.tour = next; C2.me.tour = next; C2.idx = 0; C2.sched = careerSchedule(next, C2.season);
      C2.seasonPts = {}; C2.seasonMoney = {}; C2.money = 0; C2.apexStand = {};
      C2.log.push(`Season ${C2.season} begins on the ${TOURS[next].name}.`);
      careerSave(C2); sfx.select(); careerHub(A);
    });
  });
}
function skills(A) {
  const C = store().career;
  const cost = (v) => 1 + Math.floor(Math.max(0, v - 60) / 10);
  A.page('Skills', `<p class="hint">Spend skill points from your results. Higher ratings cost more. You have <b>${C.me.xp || 0}</b>.</p>
    <table class="soc-table">${ATTR.map((k) => `<tr><td>${ATTR_NAME[k]}</td><td class="n"><div class="g-bar"><i style="width:${C.me.attr[k]}%"></i></div></td><td class="n"><b>${C.me.attr[k]}</b></td><td><button type="button" class="soc-btn" data-a="${k}" ${C.me.xp >= cost(C.me.attr[k]) && C.me.attr[k] < 99 ? '' : 'disabled'}>+1 (${cost(C.me.attr[k])})</button></td></tr>`).join('')}</table>
    <p>Overall: <b>${overall(C.me.attr)}</b></p>`, () => careerHub(A), (el) => el.querySelectorAll('[data-a]').forEach((b) => b.addEventListener('click', () => {
    const C2 = store().career, k = b.dataset.a, c = cost(C2.me.attr[k]);
    if (C2.me.xp < c || C2.me.attr[k] >= 99) return;
    C2.me.xp -= c; C2.me.attr[k]++; careerSave(C2); sfx.select(); skills(A);
  })));
}
function trophies(A) {
  const C = store().career;
  const wins = C.history.filter((h) => h.pos === 'Winner');
  A.page('Trophy cabinet', `<div class="g-cab">${MAJORS.map((m) => { const n = C.majors.filter((x) => x.id === m.id).length; return `<div class="g-cabm ${n ? 'won' : ''}" style="--c:${m.color}"><span class="t">${m.trophy}</span><b>${esc(m.name)}</b><span>${n ? `×${n}` : 'Not yet'}</span></div>`; }).join('')}</div>
    <h3>Wins</h3>${wins.length ? `<table class="soc-table">${wins.map((h) => `<tr><td>Season ${h.season}</td><td>${h.major ? '🏆 ' : ''}${esc(h.name)}</td><td>${tpCell(h.toPar)}</td></tr>`).join('')}</table>` : '<p class="hint">No wins yet.</p>'}
    <table class="soc-table"><tr><td>Starts</td><td class="n">${C.starts}</td></tr><tr><td>Cuts made</td><td class="n">${C.cuts}</td></tr><tr><td>Top 10s</td><td class="n">${C.top10}</td></tr><tr><td>Career money</td><td class="n">${money(C.earned)}</td></tr></table>`, () => careerHub(A));
}

// =====================================================================
// THE MAJORS (one-off)
// =====================================================================
export function majors(A) {
  const s = store();
  const won = s.majorsWon || [];
  const E = s.major;
  A.page('The Majors', `
    <p class="hint">Play a major as a one-off against the best players in the world. Play every round, or jump straight into Sunday's final round a few shots off the lead.</p>
    ${E && !E.done ? `<div class="g-evcard major" style="--c:${MAJORS.find((m) => m.id === E.ev.major).color}"><div class="g-evname">${esc(E.ev.name)}</div><div class="hint">In progress: round ${E.round + 1} of ${E.ev.rounds}</div><div class="soc-row"><button type="button" class="soc-btn primary" data-k="cont">Continue ›</button><button type="button" class="soc-btn" data-k="drop">Abandon</button></div></div>` : ''}
    <div class="g-majors">${MAJORS.map((m) => { const c = courseById(m.course), n = won.filter((x) => x === m.id).length; return `<div class="g-major" style="--c:${m.color}"><div class="g-mt"><span class="t">${m.trophy}</span><span class="m">${m.month}</span></div><b>${esc(m.name)}</b><span class="hint">${crestOf(c)} ${esc(c.name)} · ${esc(c.place)}</span><span class="hint">${esc(m.desc)}</span>${n ? `<span class="g-won">Won ×${n}</span>` : ''}<div class="soc-row"><button type="button" class="soc-btn primary" data-m="${m.id}" data-f="final">Final round</button><button type="button" class="soc-btn" data-m="${m.id}" data-f="full">Full event</button></div></div>`; }).join('')}</div>
    <p class="hint">Holes you play each round</p>${A.seg('mopt', ROUND_PLAY.filter((x) => x[0] !== 'sim'), s.mopt || '18')}`, A.openHub, (el) => {
    el.querySelectorAll('[data-seg=mopt] button').forEach((b) => b.addEventListener('click', () => { put('mopt', b.dataset.v); sfx.menu(); el.querySelectorAll('[data-seg=mopt] button').forEach((x) => x.classList.toggle('on', x === b)); }));
    el.querySelectorAll('[data-m]').forEach((b) => b.addEventListener('click', () => { sfx.select(); startMajor(A, b.dataset.m, b.dataset.f); }));
    const c = el.querySelector('[data-k=cont]'); if (c) c.addEventListener('click', () => { sfx.select(); majorRound(A); });
    const d = el.querySelector('[data-k=drop]'); if (d) d.addEventListener('click', () => { put('major', null); sfx.menu(); majors(A); });
  });
}
const majorMe = (A) => ({ id: 'me', name: A.me.name, flag: A.me.flag || flagOf(A.me.country), look: { ...A.me.look, first: A.me.name }, outfit: A.me.outfit, attr: { pow: 86, acc: 85, ctl: 85, sht: 85, put: 85, rec: 83, men: 84 }, ovr: 86 });
function startMajor(A, id, fmt) {
  const m = MAJORS.find((x) => x.id === id);
  const ev = { id: `${m.id}-oneoff-${Date.now() % 100000}`, name: m.name, tour: 'ppt', course: m.course, purse: 20, pts: 0, major: m.id, rounds: 4, fieldSize: 78, cut: 44 };
  const me = majorMe(A);
  const E = makeEvent(ev, me);
  if (fmt === 'final') {
    // three rounds in: everyone simulated, and the player a few shots behind the leader
    for (let k = 0; k < 3; k++) {
      simField(E, me);
      const mine = E.entries.find((e) => e.me);
      mine.rounds[k] = simRound(88, courseById(ev.course), hash32('mjr', ev.id, k), -1);
      endRound(E, me);
      if (mine.cut) mine.cut = false;
    }
    const rows = standings(E, me), lead = rows[0].toPar, mine = rows.find((r) => r.me);
    const want = lead + 3;
    const diff = mine.toPar - want;
    // nudge the player's third round to sit three behind
    const r3 = E.entries.find((e) => e.me).rounds[2];
    let d = diff;
    for (let i = 0; i < 18 && d !== 0; i++) { if (d > 0 && r3[i] > 2) { r3[i]--; d--; } else if (d < 0) { r3[i]++; d++; } }
  }
  put('major', E);
  majorRound(A);
}
async function majorRound(A) {
  const s = store();
  const E = s.major;
  if (!E) return majors(A);
  const me = majorMe(A);
  const r = await playEventRound(A, E, me, s.mopt || '18', () => put('major', E));
  if (!r.done) { put('major', E); return majors(A); }
  endRound(E, me);
  put('major', E);
  if (!E.done) {
    const mine = standings(E, me).find((x) => x.me);
    if (E.entries.find((e) => e.me).cut) { while (!E.done) { simField(E, me); endRound(E, me); } put('major', E); return majorEnd(A); }
    return A.page(`${E.ev.name} · After round ${E.round}`, `<p>${esc(me.name)}: <b>${esc(mine.posText)}</b> at ${tpCell(mine.toPar)}</p>${leaderboardHtml(E, me)}<div class="soc-row end"><button type="button" class="soc-btn primary" data-k="n">Round ${E.round + 1} ›</button></div>`, () => majors(A), (el) => el.querySelector('[data-k=n]').addEventListener('click', () => { sfx.select(); majorRound(A); }));
  }
  majorEnd(A);
}
function majorEnd(A) {
  const s = store();
  const E = s.major, me = majorMe(A);
  const { rows } = results(E, me);
  const mine = rows.find((x) => x.me);
  const win = mine.posText === '1';
  const m = MAJORS.find((x) => x.id === E.ev.major);
  if (win) { put('majorsWon', [...(s.majorsWon || []), m.id]); sfx.applause && sfx.applause(1.6); }
  put('major', null);
  const line = A.finished({ player: { card: [], toPar: mine.toPar, total: mine.strokes }, course: courseById(E.ev.course), mode: m.name, won: win, noXp: true });
  void line;
  A.page(`${m.name} · Final`, `<div class="g-result ${win ? 'win' : ''}">${win ? `<div class="g-trophy">${m.trophy}</div><h3>${esc(me.name)} is the champion!</h3>` : `<h3>${esc(posName(mine))}</h3>`}<p>${tpCell(mine.toPar)}</p></div>${leaderboardHtml(E, me)}<div class="soc-row end"><button type="button" class="soc-btn primary" data-k="go">Continue ›</button></div>`, () => majors(A), (el) => el.querySelector('[data-k=go]').addEventListener('click', () => majors(A)));
}

// =====================================================================
// APEX LEAGUE (a season with a team)
// =====================================================================
export function apex(A) {
  const s = store();
  if (!s.apex) {
    return A.page('Apex League', `<p class="hint">Twelve teams of four. Eight events of three rounds, no cuts, then the Team Championship. Each round the best three scores of four count for the team. Pick your team:</p>
      <div class="g-teams">${APEX_TEAMS.map((t) => `<button type="button" class="soc-card" data-team="${t.id}" style="--c:${t.color}"><span class="c-ovr">${t.crest}</span><span class="c-name">${esc(t.name)}</span></button>`).join('')}</div>`, A.openHub, (el) => el.querySelectorAll('[data-team]').forEach((b) => b.addEventListener('click', () => {
      put('apex', { team: b.dataset.team, idx: 0, sched: schedule('apex', 1), stand: {}, ind: {}, event: null, opt: 'last6' });
      sfx.select(); apex(A);
    })));
  }
  const S0 = s.apex;
  const team = APEX_TEAMS.find((t) => t.id === S0.team);
  const ev = S0.sched[S0.idx];
  A.page(`Apex League · ${team.name}`, `
    <div class="soc-cols">
      <div>${ev ? `<div class="g-evcard" style="--c:${team.color}"><div class="g-evtop"><span class="g-evbadge">APEX</span><span>${crestOf(courseById(ev.course))} ${esc(courseById(ev.course).name)}</span><span class="grow"></span><span>Purse ${money(ev.purse)}</span></div><div class="g-evname">${esc(ev.name)}</div><div class="hint">${S0.event ? `Round ${S0.event.round + 1} of 3` : `Event ${S0.idx + 1} of ${S0.sched.length}`}</div></div>
        <p class="hint" style="margin-top:10px">Holes you play each round</p>${A.seg('aopt', ROUND_PLAY, S0.opt)}
        <div class="soc-row" style="margin-top:10px"><button type="button" class="soc-btn primary" data-k="play">${S0.event ? `Play round ${S0.event.round + 1} ›` : 'Start the event ›'}</button></div>` : `<div class="g-evcard"><div class="g-evname">Season over</div><p>${esc(apexChampion(S0))}</p></div><div class="soc-row"><button type="button" class="soc-btn primary" data-k="new">New season</button></div>`}
      </div>
      <div><h3>Team standings</h3>${apexTableHtml(S0.stand, S0.team)}</div>
    </div>
    <div class="soc-row end"><button type="button" class="soc-btn" data-k="quit">Leave the league</button></div>`, A.openHub, (el) => {
    el.querySelectorAll('[data-seg=aopt] button').forEach((b) => b.addEventListener('click', () => { const s2 = store(); s2.apex.opt = b.dataset.v; save(KEY, s2); sfx.menu(); el.querySelectorAll('[data-seg=aopt] button').forEach((x) => x.classList.toggle('on', x === b)); }));
    const p = el.querySelector('[data-k=play]'); if (p) p.addEventListener('click', () => { sfx.select(); apexPlay(A); });
    const n = el.querySelector('[data-k=new]'); if (n) n.addEventListener('click', () => { put('apex', null); apex(A); });
    el.querySelector('[data-k=quit]').addEventListener('click', () => { put('apex', null); sfx.menu(); A.openHub(); });
  });
}
const apexMe = (A) => ({ ...majorMe(A), attr: { pow: 88, acc: 86, ctl: 86, sht: 86, put: 86, rec: 85, men: 85 }, ovr: 87 });
function apexChampion(S0) {
  const t = Object.entries(S0.stand).sort((a, b) => b[1] - a[1])[0];
  return t ? `${APEX_TEAMS.find((x) => x.id === t[0]).name} are the Apex League champions.` : '';
}
function apexTableHtml(stand, mine) {
  const list = APEX_TEAMS.map((t) => ({ ...t, pts: stand[t.id] || 0 })).sort((a, b) => b.pts - a.pts);
  return `<table class="soc-table">${list.map((t, i) => `<tr class="${t.id === mine ? 'me' : ''}"><td>${i + 1}</td><td><span style="color:${t.color}">${t.crest}</span> ${esc(t.name)}</td><td class="n">${t.pts} pts</td></tr>`).join('')}</table>`;
}
function apexTeamsHtml(teams, mine) {
  return `<table class="soc-table">${teams.map((t, i) => `<tr class="${t.id === mine ? 'me' : ''}"><td>${i + 1}</td><td><span style="color:${t.color}">${t.crest}</span> ${esc(t.name)}</td><td>${t.members.map((id) => esc((golferById(id) || { name: 'You' }).name)).join(', ')}</td><td>${tpCell(t.toPar)}</td></tr>`).join('')}</table>`;
}
async function apexPlay(A) {
  let s = store();
  const S0 = s.apex;
  const me = apexMe(A);
  if (!S0.event) { S0.event = makeEvent(S0.sched[S0.idx], me, { team: S0.team }); put('apex', S0); }
  const E = S0.event;
  const r = await playEventRound(A, E, me, S0.opt, () => put('apex', S0));
  if (!r.done) { put('apex', S0); return apex(A); }
  endRound(E, me);
  put('apex', S0);
  if (!E.done) {
    const { teams } = results(E, me);
    return A.page(`${E.ev.name} · After round ${E.round}`, `<h3>Teams</h3>${apexTeamsHtml(teams, S0.team)}<h3>Individual</h3>${leaderboardHtml(E, me, { top: 8 })}<div class="soc-row end"><button type="button" class="soc-btn primary" data-k="n">Round ${E.round + 1} ›</button></div>`, () => apex(A), (el) => el.querySelector('[data-k=n]').addEventListener('click', () => { sfx.select(); apexPlay(A); }));
  }
  const { rows, teams } = results(E, me);
  teams.forEach((t, i) => { S0.stand[t.id] = (S0.stand[t.id] || 0) + Math.max(0, 12 - i) * (E.ev.apexFinal ? 2 : 1); });
  S0.event = null; S0.idx++;
  put('apex', S0);
  const mine = rows.find((x) => x.me);
  const myTeamPos = teams.findIndex((t) => t.id === S0.team) + 1;
  A.finished({ player: { card: [], toPar: mine.toPar, total: mine.strokes }, course: courseById(E.ev.course), mode: 'Apex League', won: myTeamPos === 1, noXp: true });
  A.page(`${E.ev.name} · Final`, `<div class="g-result ${myTeamPos === 1 ? 'win' : ''}"><h3>${myTeamPos === 1 ? 'Team win!' : `Team ${ord(myTeamPos)}`}</h3><p>You: ${esc(mine.posText)} at ${tpCell(mine.toPar)}</p></div>${apexTeamsHtml(teams, S0.team)}<div class="soc-row end"><button type="button" class="soc-btn primary" data-k="go">Continue ›</button></div>`, () => apex(A), (el) => el.querySelector('[data-k=go]').addEventListener('click', () => apex(A)));
}

// =====================================================================
// CHALLENGES
// =====================================================================
const firstPar = (course, par) => course.par.findIndex((p) => p === par);
// move a player's ball to a spot (and count them as having teed off)
function placeBall(Rd, p, x, z) {
  const H = Rd.H, f = H.field(x, z);
  Object.assign(p.ball, { x, z, y: H.height(x, z) + BALL_R, surf: f.surf, fromTee: false });
  Rd.teed.add(p.i);
}
// a spot on the green a distance from the pin (searching round for one that is on the green)
function greenSpot(Rd, d, seed) {
  const H = Rd.H, pin = Rd.pin, r = rng(seed);
  for (let i = 0; i < 60; i++) {
    const a = r() * Math.PI * 2;
    const x = pin.x + Math.sin(a) * d, z = pin.z + Math.cos(a) * d;
    if (H.field(x, z).surf === S.green) return { x, z };
  }
  return { x: pin.x, z: pin.z + d };
}
function sandSpot(Rd) {
  const H = Rd.H;
  const b = H.bunkers.filter((k) => k.green).sort((a, c) => Math.hypot(a.x - Rd.pin.x, a.z - Rd.pin.z) - Math.hypot(c.x - Rd.pin.x, c.z - Rd.pin.z))[0];
  if (b && H.field(b.x, b.z).surf === S.sand) return { x: b.x, z: b.z };
  // no bunker: the rough just off the green
  const g = H.green;
  return { x: g.x + H.greenR.rx + 6, z: g.z };
}
export const CHALLENGES = [
  { id: 'ctp', name: 'Closest to the pin', icon: '🎯', desc: 'One tee shot on a par 3. Get it close.', course: 'harborcliffs', par: 3, unit: 'ft', medals: [30, 15, 6], better: 'low',
    onShot: (Rd, p) => { const d = Rd.distToPin(p) * FT; return { end: true, score: p.ball.holed ? 0 : d, banner: [p.ball.holed ? 'HOLE IN ONE!' : `${d.toFixed(1)} ft`, 'from the hole'] }; } },
  { id: 'drive', name: 'Long drive', icon: '💥', desc: 'One drive. It must finish on the fairway or first cut.', course: 'sunsetdunes', par: 5, unit: 'yds', medals: [270, 295, 320], better: 'high',
    onShot: (Rd, p, res) => { const ok = p.ball.surf === S.fairway || p.ball.surf === S.firstcut; const y = Math.round(res.total * YD); return { end: true, score: ok ? y : 0, banner: ok ? [`${y} yds`, 'In the short grass'] : ['Missed the fairway', `${y} yds doesn't count`, 'bad'] }; } },
  { id: 'putt', name: 'Sink the long one', icon: '⛳', desc: 'A 30-foot putt across the slope. Hole it, or leave it close.', course: 'kingsmoor', par: 4, unit: 'ft', medals: [3, 1.5, 0.01], better: 'low', setup: (Rd) => { const s = greenSpot(Rd, 30 / FT, 7); placeBall(Rd, Rd.players[0], s.x, s.z); },
    onShot: (Rd, p) => { const d = p.ball.holed ? 0 : Rd.distToPin(p) * FT; return { end: true, score: d, banner: [p.ball.holed ? 'IN!' : `${d.toFixed(1)} ft left`, ''] }; } },
  { id: 'sand', name: 'Up and down', icon: '🏖', desc: 'From the greenside bunker: get down in as few as you can.', course: 'saltmarsh', par: 4, unit: 'strokes', medals: [3, 2, 1], better: 'low', setup: (Rd) => { const s = sandSpot(Rd); placeBall(Rd, Rd.players[0], s.x, s.z); },
    onShot: (Rd, p) => (p.ball.holed || p.ball.strokes >= 4 ? { end: true, score: p.ball.holed ? p.ball.strokes : 9 } : null) },
  { id: 'eagle', name: 'Go for the green', icon: '🦅', desc: 'A par 5, 230 yards out in the fairway. Make eagle.', course: 'emeraldlagoon', par: 5, unit: 'strokes', medals: [4, 3, 2], better: 'low',
    setup: (Rd) => { const H = Rd.H; const p = H.pointAt(Math.max(0, H.length - 230 / YD), 0); placeBall(Rd, Rd.players[0], p.x, p.z); },
    onShot: (Rd, p) => (p.ball.holed || p.ball.strokes >= 5 ? { end: true, score: p.ball.holed ? p.ball.strokes : 9 } : null) },
  { id: 'island', name: 'Over the water', icon: '🌊', desc: 'A par 3 on the coast. Find the green and hole out in two.', course: 'coralbay', par: 3, unit: 'strokes', medals: [3, 2, 1], better: 'low',
    onShot: (Rd, p) => (p.ball.holed || p.ball.strokes >= 3 ? { end: true, score: p.ball.holed ? p.ball.strokes : 9 } : null) },
];
const medalOf = (c, score) => {
  if (score == null) return 0;
  const [b, s, g] = c.medals;
  if (c.better === 'high') return score >= g ? 3 : score >= s ? 2 : score >= b ? 1 : 0;
  return score <= g ? 3 : score <= s ? 2 : score <= b ? 1 : 0;
};
const MEDAL = ['', '🥉', '🥈', '🥇'];
const fmtScore = (c, v) => (v == null ? '—' : c.unit === 'ft' ? `${v.toFixed(1)} ft` : c.unit === 'yds' ? `${v} yds` : `${v} stroke${v === 1 ? '' : 's'}`);
export function challenges(A) {
  const s = store();
  const best = s.chalBest || {}, medals = s.medals || {};
  A.page('Challenges', `<p class="hint">Short tests of one skill. Earn medals and coins: bronze, silver, gold.</p>
    <div class="soc-cards g-chal">${CHALLENGES.map((c) => `<button type="button" class="soc-card" data-c="${c.id}"><span class="c-ovr">${c.icon}</span><span class="c-name">${esc(c.name)} ${MEDAL[medals[c.id] || 0]}</span><span class="c-club">${esc(c.desc)}</span><span class="c-club">Best: ${fmtScore(c, best[c.id])} · 🥇 ${c.medals[2] < 0.1 ? 'Hole it' : c.medals[2] === 1 && c.unit === 'strokes' ? 'Hole out in one' : `${c.better === 'high' ? '' : '≤'}${fmtScore(c, c.medals[2])}`}</span></button>`).join('')}</div>`, A.openHub, (el) => el.querySelectorAll('[data-c]').forEach((b) => b.addEventListener('click', () => { sfx.select(); runChallenge(A, CHALLENGES.find((c) => c.id === b.dataset.c)); })));
}
async function runChallenge(A, c) {
  const course = courseById(c.course);
  const n = Math.max(0, firstPar(course, c.par));
  let score = null;
  const out = await A.play({ course, holes: [n], players: [A.humanPlayer()], seed: hash32('chal', c.id), title: c.name, shortIntro: true, gallery: 0.6, setup: c.setup, quitText: 'End the challenge',
    onShot: (Rd, p, res) => { const o = c.onShot(Rd, p, res); if (o && o.end) score = o.score; return o; } });
  if (!out && score == null) return challenges(A);
  if (score == null && out) score = 9;
  const s = store();
  const best = s.chalBest || {}, medals = s.medals || {};
  const m = medalOf(c, score);
  const better = best[c.id] == null || (c.better === 'high' ? score > best[c.id] : score < best[c.id]);
  if (better && (c.better === 'high' ? score > 0 : score < 9)) best[c.id] = score;
  const newMedal = m > (medals[c.id] || 0);
  if (newMedal) medals[c.id] = m;
  put('chalBest', best); put('medals', medals);
  let line = '';
  if (newMedal) { try { line = A.finished({ player: { card: [{ strokes: 1, par: 1 }], toPar: 0, total: 1 }, course, mode: 'Challenge', won: m === 3, extraCoins: m * 15, passMode: 'quick' }); } catch { /* ignore */ } }
  A.page(c.name, `<div class="g-result ${m === 3 ? 'win' : ''}"><div class="g-trophy">${MEDAL[m] || '—'}</div><h3>${fmtScore(c, score === 9 && c.unit === 'strokes' ? null : score)}</h3><p>${m ? ['', 'Bronze', 'Silver', 'Gold'][m] + ' medal' : 'No medal this time'}${better ? ' · new best' : ''}</p>${line ? `<p class="hint">${esc(line)}</p>` : ''}</div>
    <div class="soc-row end"><button type="button" class="soc-btn" data-k="list">All challenges</button><button type="button" class="soc-btn primary" data-k="again">Try again</button></div>`, () => challenges(A), (el) => {
    el.querySelector('[data-k=list]').addEventListener('click', () => challenges(A));
    el.querySelector('[data-k=again]').addEventListener('click', () => { sfx.select(); runChallenge(A, c); });
  });
}

// =====================================================================
// PRACTICE
// =====================================================================
export function practice(A) {
  const s = store();
  const pr = { course: s.prCourse ?? A.prefs.course, hole: s.prHole ?? 0 };
  const course = COURSES[pr.course];
  A.page('Practice', `<p class="hint">Play one hole over and over. Nothing counts. Pause and quit when you are done.</p>
    <div class="soc-cols"><div><h3>Course</h3><div class="g-clist">${COURSES.map((c, i) => `<button type="button" class="soc-btn ${i === pr.course ? 'on' : ''}" data-c="${i}">${c.crest} ${esc(c.name)}</button>`).join('')}</div></div>
      <div><h3>Hole</h3><div class="g-holes">${course.par.map((p, i) => `<button type="button" class="soc-btn ${i === pr.hole ? 'on' : ''}" data-h="${i}"><b>${i + 1}</b><small>Par ${p}</small></button>`).join('')}</div>
      <div class="soc-row end" style="margin-top:12px"><button type="button" class="soc-btn primary" data-k="go">Play hole ${pr.hole + 1} ›</button></div></div></div>`, A.openHub, (el) => {
    el.querySelectorAll('[data-c]').forEach((b) => b.addEventListener('click', () => { put('prCourse', Number(b.dataset.c)); put('prHole', 0); sfx.menu(); practice(A); }));
    el.querySelectorAll('[data-h]').forEach((b) => b.addEventListener('click', () => { put('prHole', Number(b.dataset.h)); sfx.menu(); practice(A); }));
    el.querySelector('[data-k=go]').addEventListener('click', async () => {
      sfx.select();
      await A.play({ course, holes: [pr.hole], players: [A.humanPlayer()], seed: (Math.random() * 1e9) | 0, loopHole: true, title: 'Practice', quitText: 'End practice', shortIntro: true, gallery: 0 });
      practice(A);
    });
  });
}

// =====================================================================
// ONLINE (rounds with friends, run on the server)
// =====================================================================
export function online(A) {
  if (A.openOnline) return A.openOnline();
  A.page('Online', '<p class="hint">Online golf is coming in the next update.</p>', A.openHub);
}
