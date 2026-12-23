// The soccer modes: Player Career, Season, Manager Mode and Draft (Online lives in online.js). Each keeps its save in
// localStorage under pph-soccer-<mode> (synced to the account like every pph- key) and starts its matches through app.play.
import { CLUBS, clubById, makeSoccerPlayer, ovrAt, teamRating, kitsFor, ATT, valueOf, wageOf, slotOvr } from './sim/clubs.js';
import { FORMATIONS, FORMATION_NAMES, FITS, DIFFS } from './sim/core.js';
import * as L from './league.js';
import { esc } from './hud.js';
import { sfx } from '../audio.js';
import { load, save, crest, ovrClass } from './app.js';
import { openOnline } from './online.js';

const KEY = { career: 'pph-soccer-career', season: 'pph-soccer-season', manager: 'pph-soccer-manager', draft: 'pph-soccer-draft' };
const ord = (n) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] || 'th'}`;
const MENT = [[-2, 'Park the bus'], [-1, 'Defensive'], [0, 'Balanced'], [1, 'Attacking'], [2, 'All out']];
const PRESS = [[0.25, 'Low'], [0.5, 'Medium'], [0.85, 'High']];
const yearName = (y) => `${L.YEAR0 + y}/${String((L.YEAR0 + y + 1) % 100).padStart(2, '0')}`;
const clubName = (id) => (clubById(id) || { name: id }).name;

// ---------- What the home screen tiles say ----------
export function subtitles() {
  const c = load(KEY.career, null), s = load(KEY.season, null), m = load(KEY.manager, null), d = load(KEY.draft, null);
  return {
    career: c && c.me ? `${c.me.first} ${c.me.last} · ${clubName(c.me.club)} · ${c.me.ovr} OVR` : 'Create a player and make your name',
    season: s && s.S ? (s.S.done ? `${yearName(s.year)} is over: see the final table` : `${clubName(s.club)} · round ${s.S.round + 1} of ${L.roundsIn(s.S)} · ${ord(L.positionOf(s.S, s.club))}`) : 'A full league season with promotion',
    manager: m && m.S ? `${clubName(m.club)} · ${L.money(m.budget)} to spend` : 'Run a club: tactics, transfers, trophies',
    draft: d && d.stage === 'ready' ? `Your XI: ${d.wins} of 4 wins` : d && d.stage && d.stage !== 'over' ? 'Finish picking your squad' : 'Build a squad, win four in a row',
  };
}
export function online(A) { openOnline(A); }

// ---------- Shared pieces ----------
function pickClub(A, title, text, onPick, filter = () => true, back) {
  const cards = CLUBS.filter(filter).map((c) => `<button type="button" class="soc-card" data-id="${c.id}"><span class="c-club">${crest(c, 'sm')} Division ${c.div}</span><span class="c-name">${esc(c.name)}</span><span class="c-club">${esc(c.stadium)} · <span class="soc-ovr ${ovrClass(c.ovr)}">${c.ovr}</span></span></button>`).join('');
  A.page(title, `<p class="hint">${esc(text)}</p><div class="soc-cards">${cards}</div>`, back, (el) => el.querySelectorAll('[data-id]').forEach((b) => b.addEventListener('click', () => { sfx.select(); onPick(b.dataset.id); })));
}
function tableHTML(S, clubId, short = false) {
  const d = L.divOfClub(S, clubId);
  const rows = L.standings(S.divs[d].table);
  const n = rows.length;
  return `<table class="soc-table"><tr><th>#</th><th>Club</th><th class="n">P</th>${short ? '' : '<th class="n wdl">W</th><th class="n wdl">D</th><th class="n wdl">L</th>'}<th class="n">GD</th><th class="n">Pts</th>${short ? '' : '<th class="form">Form</th>'}</tr>${rows.map(([id, r], i) => {
    const zone = d === 1 ? (i >= n - 2 ? ' style="box-shadow:inset 3px 0 #ff3c5a"' : i === 0 ? ' style="box-shadow:inset 3px 0 #ffd60a"' : '') : i < 2 ? ' style="box-shadow:inset 3px 0 #3dff7a"' : '';
    return `<tr class="${id === clubId ? 'me' : ''}"${zone}><td>${i + 1}</td><td style="white-space:nowrap">${crest(clubById(id), 'xs')} ${esc(clubName(id))}</td><td class="n">${r.p}</td>${short ? '' : `<td class="n wdl">${r.w}</td><td class="n wdl">${r.d}</td><td class="n wdl">${r.l}</td>`}<td class="n">${r.gf - r.ga > 0 ? '+' : ''}${r.gf - r.ga}</td><td class="n"><b>${r.pts}</b></td>${short ? '' : `<td class="form" style="white-space:nowrap">${[...r.form].map((x) => `<span class="soc-form ${x === 'W' ? 'win' : x === 'L' ? 'loss' : 'draw'}">${x}</span>`).join('')}</td>`}</tr>`;
  }).join('')}</table><p class="hint" style="margin-top:6px">${d === 1 ? 'Gold: champions · red: relegated' : 'Green: promoted'}</p>`;
}
function scorersHTML(S, n = 8) {
  const top = L.topList(S.scorers, n);
  return top.length ? `<table class="soc-table">${top.map(([, e], i) => `<tr><td style="width:28px">${i + 1}</td><td style="white-space:nowrap">${crest(clubById(e.club) || { crest: null }, 'xs')} ${esc(e.name)}</td><td class="n"><b>${e.n}</b></td></tr>`).join('')}</table>` : '<p class="hint">No goals yet.</p>';
}
function lastRoundHTML(S, clubId) {
  const r = S.round - 1;
  if (r < 0) return '<p class="hint">The season starts with the first round.</p>';
  const d = L.divOfClub(S, clubId), D = S.divs[d];
  const games = D.rounds[r] || [], res = D.results[r] || [];
  return `<table class="soc-table">${games.map(([h, a], i) => `<tr class="${h === clubId || a === clubId ? 'me' : ''}"><td style="text-align:right">${esc(clubName(h))} ${crest(clubById(h), 'xs')}</td><td class="n" style="text-align:center"><b>${res[i] ? `${res[i][0]} - ${res[i][1]}` : '-'}</b></td><td>${crest(clubById(a), 'xs')} ${esc(clubName(a))}</td></tr>`).join('')}</table>`;
}
function fixtureCard(S, clubId, extra = '') {
  const f = L.fixtureFor(S, clubId);
  if (!f) return '';
  const H = clubById(f.home), Aw = clubById(f.away);
  const nm = (c) => `<span><span class="nm-l">${esc(c.name)}</span><span class="nm-s">${esc(c.id)}</span></span>`;
  return `<div class="soc-final" style="font-size:clamp(18px,3vw,30px)">${crest(H, 'sm')}${nm(H)}<span style="color:var(--muted)">v</span>${nm(Aw)}${crest(Aw, 'sm')}</div>
    <p class="hint" style="text-align:center">Round ${S.round + 1} of ${L.roundsIn(S)} · Division ${f.div} · ${esc(H.stadium)}${extra}</p>`;
}
// The user's match from the season's current fixture: the teams, sides and kits
function seasonMatch(A, S, world, clubId, o = {}) {
  const f = L.fixtureFor(S, clubId);
  const H = clubById(f.home), Aw = clubById(f.away);
  const side = f.home === clubId ? 0 : 1;
  const kits = kitsFor(H, Aw);
  const mine = { cpu: false, diff: A.prefs.diff, ...(o.mine || {}) };
  const theirs = { cpu: true, diff: A.prefs.diff };
  const home = L.teamFor(H, L.squadIn(world, H.id), { kit: kits.home, gkKit: kits.homeGK, ...(side === 0 ? mine : theirs) });
  const away = L.teamFor(Aw, L.squadIn(world, Aw.id), { kit: kits.away, gkKit: kits.awayGK, ...(side === 1 ? mine : theirs) });
  return { f, side, home, away };
}
// What a played match adds to the season: the score and who scored
function playedFrom(out, f) {
  const sc = out.match.score;
  const scorers = out.goals.filter((g) => !g.own && g.id).map((g) => ({ id: g.id, name: g.name, club: g.club }));
  const assists = out.goals.filter((g) => g.assistId).map((g) => ({ id: g.assistId, name: g.assistName, club: g.club }));
  return { div: f.div, home: f.home, away: f.away, hg: sc[0], ag: sc[1], scorers, assists };
}
function lineupPitch(formation, lineup, sel = -1, label = (p) => p ? p.last : '') {
  const slots = FORMATIONS[formation];
  return `<div class="soc-pitch">${slots.map((s, i) => {
    const p = lineup[i];
    const top = 93 - (s[1] / 0.74) * 80, left = 50 + s[2] * 41;
    return `<button type="button" class="soc-spot ${p ? '' : 'empty'} ${sel === i ? 'sel' : ''}" data-slot="${i}" style="top:${top}%;left:${left}%"><i>${p ? slotOvr(p, s[0]) : '+'}</i><small>${esc(label(p))}</small><b>${s[0]}</b></button>`;
  }).join('')}</div>`;
}

// =====================================================================================================================
// SEASON: pick a club, play (or simulate) a whole league season, then the next one with promotion and relegation
// =====================================================================================================================
export function season(A) {
  const st = load(KEY.season, null);
  if (!st || !st.S) {
    pickClub(A, 'New season', 'Pick your club. Ten clubs in each division play each other twice; the top two of Division 2 go up and the bottom two of Division 1 go down.', (id) => {
      const s = { v: 1, club: id, year: 0, divOf: {}, history: [], trophies: [] };
      s.S = L.newSeason(L.YEAR0, s.divOf, (Math.random() * 1e9) | 0);
      save(KEY.season, s);
      seasonHub(A);
    });
    return;
  }
  seasonHub(A);
}
function seasonHub(A) {
  const s = load(KEY.season, null);
  if (!s) return season(A);
  const S = s.S, world = { year: s.year, moves: {} };
  if (S.done) return seasonEnd(A, s);
  const pos = L.positionOf(S, s.club), d = L.divOfClub(S, s.club);
  A.page(`Season ${yearName(s.year)}`, `
    <div class="soc-row" style="margin-top:0">${crest(clubById(s.club))}<div><b style="font-size:20px">${esc(clubName(s.club))}</b><br><span class="hint">Division ${d} · ${ord(pos)} · ${S.round} of ${L.roundsIn(S)} played${s.trophies.length ? ` · 🏆 ${s.trophies.length}` : ''}</span></div></div>
    <h3>Next match</h3>${fixtureCard(S, s.club)}
    <div class="soc-row" style="justify-content:center"><button type="button" class="soc-btn primary" data-play>Play match</button><button type="button" class="soc-btn" data-sim>Simulate</button><button type="button" class="soc-btn" data-simall>Simulate to the end</button></div>
    <div class="soc-cols" style="margin-top:8px"><div><h3>Division ${d}</h3>${tableHTML(S, s.club)}</div><div><h3>Last round</h3>${lastRoundHTML(S, s.club)}<h3>Top scorers</h3>${scorersHTML(S)}</div></div>
    <div class="soc-row end"><button type="button" class="soc-btn danger" data-quit>Abandon season</button></div>`, null, (el) => {
    el.querySelector('[data-play]').addEventListener('click', async () => {
      sfx.select();
      const g = seasonMatch(A, S, world, s.club);
      const out = await A.play({ home: g.home, away: g.away, humans: { 0: g.side }, localSlots: [0], title: `Division ${g.f.div} · round ${S.round + 1}`, quitText: 'Quit match', quitWarn: 'The match will be simulated instead.' });
      const s2 = load(KEY.season, null);
      if (!s2 || s2.S.round !== S.round) return seasonHub(A);
      let line = '';
      if (out) {
        L.playRound(s2.S, world, playedFrom(out, g.f));
        const gf = out.match.score[g.side], ga = out.match.score[1 - g.side];
        line = A.finished({ gf, ga, vs: clubName(g.side ? g.f.home : g.f.away), mode: 'Season', passMode: 'season' });
      } else L.playRound(s2.S, world);
      save(KEY.season, s2);
      if (line) setTimeout(() => A.toast(line, 4), 300);
      seasonHub(A);
    });
    el.querySelector('[data-sim]').addEventListener('click', () => { sfx.menu(); L.playRound(S, world); save(KEY.season, s); seasonHub(A); });
    el.querySelector('[data-simall]').addEventListener('click', () => { sfx.menu(); while (!S.done) L.playRound(S, world); save(KEY.season, s); seasonHub(A); });
    el.querySelector('[data-quit]').addEventListener('click', () => confirmQuit(A, 'Abandon this season?', 'Your season and its history will be deleted.', () => { localStorage.removeItem(KEY.season); A.openHub(); }, () => seasonHub(A)));
  });
}
function seasonEnd(A, s) {
  const S = s.S, d = L.divOfClub(S, s.club), pos = L.positionOf(S, s.club);
  const nx = L.nextDivisions(S);
  const up = nx.up.includes(s.club), down = nx.down.includes(s.club), champ = pos === 1;
  const verdict = champ && d === 1 ? '🏆 CHAMPIONS!' : champ ? '🏆 Division 2 champions: promoted!' : up ? '⬆ Promoted to Division 1!' : down ? '⬇ Relegated to Division 2' : `Finished ${ord(pos)}`;
  A.page(`Season ${yearName(s.year)}: final table`, `
    <div class="soc-final" style="font-size:clamp(20px,3.4vw,34px)">${crest(clubById(s.club))}<span>${verdict}</span></div>
    <div class="soc-cols"><div><h3>Division ${d}</h3>${tableHTML(S, s.club)}</div><div><h3>Top scorers</h3>${scorersHTML(S)}
      <h3>Going up</h3><p class="hint">${nx.up.map(clubName).join(', ')}</p><h3>Going down</h3><p class="hint">${nx.down.map(clubName).join(', ')}</p></div></div>
    <div class="soc-row end"><button type="button" class="soc-btn danger" data-quit>End career here</button><button type="button" class="soc-btn primary" data-next>Next season ›</button></div>`, null, (el) => {
    el.querySelector('[data-next]').addEventListener('click', () => {
      sfx.select();
      if (!s.history.some((h) => h.year === s.year)) {
        s.history.push({ year: s.year, div: d, pos });
        if (champ) s.trophies.push(`${yearName(s.year)} Division ${d}`);
      }
      s.year++;
      s.divOf = nx.divOf;
      s.S = L.newSeason(L.YEAR0 + s.year, s.divOf, (Math.random() * 1e9) | 0);
      save(KEY.season, s);
      seasonHub(A);
    });
    el.querySelector('[data-quit]').addEventListener('click', () => confirmQuit(A, 'End this season save?', 'Your seasons and trophies will be deleted.', () => { localStorage.removeItem(KEY.season); A.openHub(); }, () => seasonEnd(A, s)));
  });
}
function confirmQuit(A, title, text, yes, no) {
  A.page(title, `<p class="hint">${esc(text)}</p><div class="soc-row end"><button type="button" class="soc-btn" data-no>Keep it</button><button type="button" class="soc-btn danger" data-yes>Delete</button></div>`, no, (el) => {
    el.querySelector('[data-no]').addEventListener('click', () => { sfx.menu(); no(); });
    el.querySelector('[data-yes]').addEventListener('click', () => { sfx.menu(); yes(); });
  });
}

// =====================================================================================================================
// PLAYER CAREER: create a footballer, play every match as him, grow, win things, move to bigger clubs
// =====================================================================================================================
const SKINS = ['#f1c9a5', '#e0ac69', '#c68642', '#8d5524', '#5a3825', '#3b2219'];
const HAIRS = ['#1b1b1b', '#3b2416', '#6b4423', '#b07a3c', '#e2c27a', '#8a1f11'];
const CAREER_POS = ['ST', 'LW', 'RW', 'CAM', 'CM', 'CDM', 'LB', 'RB', 'CB'];
export function career(A) {
  const c = load(KEY.career, null);
  if (c && c.me) return careerHub(A);
  const draft = { first: '', last: '', pos: 'ST', skin: 2, hair: 0, style: 3, height: 1.8, club: null };
  const draw = () => {
    A.page('Create your player', `
      <div class="soc-cols">
        <div>
          <div class="soc-row" style="margin-top:0"><label class="soc-field">First name<input id="cFirst" maxlength="14" value="${esc(draft.first)}" placeholder="Alex"></label><label class="soc-field">Last name<input id="cLast" maxlength="16" value="${esc(draft.last)}" placeholder="Hart"></label></div>
          <h3>Position</h3><div class="soc-seg" data-seg="pos" style="flex-wrap:wrap">${CAREER_POS.map((p) => `<button type="button" data-v="${p}" class="${draft.pos === p ? 'on' : ''}">${p}</button>`).join('')}</div>
          <h3>Look</h3>
          <div class="soc-row" style="margin-top:0">Skin ${SKINS.map((c2, i) => `<button type="button" data-skin="${i}" aria-label="Skin tone ${i + 1}" style="width:28px;height:28px;border-radius:50%;background:${c2};border:2px solid ${draft.skin === i ? '#3dff7a' : 'transparent'};cursor:pointer"></button>`).join('')}</div>
          <div class="soc-row">Hair ${HAIRS.map((c2, i) => `<button type="button" data-hair="${i}" aria-label="Hair colour ${i + 1}" style="width:28px;height:28px;border-radius:50%;background:${c2};border:2px solid ${draft.hair === i ? '#3dff7a' : 'transparent'};cursor:pointer"></button>`).join('')}</div>
          <div class="soc-row">Style <div class="soc-seg">${[0, 1, 3, 5, 8, 11, 14].map((v, i) => `<button type="button" data-style="${v}" class="${draft.style === v ? 'on' : ''}">${i + 1}</button>`).join('')}</div></div>
          <div class="soc-row">Height <div class="soc-seg">${[1.7, 1.78, 1.85, 1.92].map((v) => `<button type="button" data-h="${v}" class="${draft.height === v ? 'on' : ''}">${Math.round(v * 100)} cm</button>`).join('')}</div></div>
        </div>
        <div><h3>Your first club</h3><p class="hint">Start at a Division 2 club (you can move up later).</p>
          <div class="soc-cards">${CLUBS.filter((c2) => c2.div === 2).map((c2) => `<button type="button" class="soc-card" data-club="${c2.id}" style="${draft.club === c2.id ? 'border-color:#3dff7a;box-shadow:0 0 0 2px #3dff7a inset' : ''}"><span class="c-club">${crest(c2, 'xs')} OVR ${c2.ovr}</span><span class="c-name">${esc(c2.name)}</span></button>`).join('')}</div></div>
      </div>
      <div class="soc-row end"><button type="button" class="soc-btn primary" data-go2 ${draft.club ? '' : 'disabled'}>Start career ›</button></div>`, null, (el) => {
      const keep = () => { draft.first = el.querySelector('#cFirst').value.trim(); draft.last = el.querySelector('#cLast').value.trim(); };
      el.querySelectorAll('[data-seg=pos] button').forEach((b) => b.addEventListener('click', () => { keep(); draft.pos = b.dataset.v; sfx.menu(); draw(); }));
      el.querySelectorAll('[data-skin]').forEach((b) => b.addEventListener('click', () => { keep(); draft.skin = +b.dataset.skin; draw(); }));
      el.querySelectorAll('[data-hair]').forEach((b) => b.addEventListener('click', () => { keep(); draft.hair = +b.dataset.hair; draw(); }));
      el.querySelectorAll('[data-style]').forEach((b) => b.addEventListener('click', () => { keep(); draft.style = +b.dataset.style; draw(); }));
      el.querySelectorAll('[data-h]').forEach((b) => b.addEventListener('click', () => { keep(); draft.height = +b.dataset.h; draw(); }));
      el.querySelectorAll('[data-club]').forEach((b) => b.addEventListener('click', () => { keep(); draft.club = b.dataset.club; sfx.menu(); draw(); }));
      el.querySelector('[data-go2]').addEventListener('click', () => {
        keep();
        const first = (draft.first || 'Alex').replace(/[<>]/g, '').slice(0, 14), last = (draft.last || 'Hart').replace(/[<>]/g, '').slice(0, 16);
        const me = makeSoccerPlayer(draft.pos, 64, Math.random, { id: 'ME', first, last, age: 18, pot: 90, club: draft.club, skin: SKINS[draft.skin], hair: HAIRS[draft.hair], hairStyle: draft.style, beard: 0, num: draft.pos === 'GK' ? 1 : draft.pos === 'ST' ? 9 : 10 });
        me.height = draft.height;
        me.pot = 90;
        const s = { v: 1, me, year: 0, divOf: {}, xp: 0, stats: newStats(), total: newStats(), history: [], trophies: [] };
        s.S = L.newSeason(L.YEAR0, s.divOf, (Math.random() * 1e9) | 0);
        save(KEY.career, s);
        sfx.select();
        careerHub(A);
      });
    });
  };
  draw();
}
const newStats = () => ({ apps: 0, goals: 0, assists: 0, rsum: 0, motm: 0 });
const avg = (st) => (st.apps ? (st.rsum / st.apps).toFixed(2) : '–');
function careerWorld(s) { return { year: s.year, moves: {}, extra: { ME: s.me } }; }
// Better: the main ratings of his position go up together until the overall rises by one
function improve(me) {
  const before = me.ovr;
  for (let k = 0; k < 6 && me.ovr <= before; k++) {
    for (const a of ATT) me.att[a] = Math.min(99, me.att[a] + 1);
    if (me.gk) for (const a of Object.keys(me.gk)) me.gk[a] = Math.min(99, me.gk[a] + 1);
    me.ovr = ovrAt(me);
  }
  me.value = valueOf(me); me.wage = wageOf(me);
}
function careerHub(A) {
  const s = load(KEY.career, null);
  if (!s || !s.me) return career(A);
  const S = s.S, me = s.me, world = careerWorld(s);
  if (S.done) return careerEnd(A, s);
  const club = clubById(me.club), d = L.divOfClub(S, me.club), pos = L.positionOf(S, me.club);
  const st = s.stats;
  A.page('Player career', `
    <div class="soc-cols">
      <div class="soc-card gold" style="cursor:default"><span class="c-ovr">${me.ovr}</span><span class="c-pos">${me.pos} · age ${me.age} · potential ${me.pot}</span><span class="c-name" style="font-size:20px">${esc(me.first)} ${esc(me.last)}</span>
        <span class="c-club">${crest(club, 'xs')} ${esc(club.name)} · #${me.num}</span>
        <div class="c-att">${ATT.map((a) => `<span>${a.toUpperCase()} <b>${me.att[a]}</b></span>`).join('')}</div>
        <span class="c-club">Growth <span class="sh-power show" style="position:static;display:inline-block;width:120px;transform:none"><i style="width:${Math.round(Math.min(1, s.xp / 3) * 100)}%"></i></span> ${me.ovr >= me.pot ? '(at his peak)' : ''}</span>
      </div>
      <div><h3>${yearName(s.year)} so far</h3>
        <table class="soc-table"><tr><td>Appearances</td><td class="n">${st.apps}</td></tr><tr><td>Goals</td><td class="n">${st.goals}</td></tr><tr><td>Assists</td><td class="n">${st.assists}</td></tr><tr><td>Average rating</td><td class="n">${avg(st)}</td></tr><tr><td>Player of the match</td><td class="n">${st.motm}</td></tr></table>
        <p class="hint" style="margin-top:6px">${esc(club.name)}: ${ord(pos)} in Division ${d} · career ${s.total.goals + st.goals} goals in ${s.total.apps + st.apps} games${s.trophies.length ? ` · 🏆 ${s.trophies.length}` : ''}</p>
      </div>
    </div>
    <h3>Next match</h3>${fixtureCard(S, me.club)}
    <div class="soc-row" style="justify-content:center"><button type="button" class="soc-btn primary" data-play>Play match as ${esc(me.last)}</button><button type="button" class="soc-btn" data-sim>Simulate</button></div>
    <div class="soc-cols" style="margin-top:8px"><div><h3>Division ${d}</h3>${tableHTML(S, me.club, true)}</div><div><h3>Top scorers</h3>${scorersHTML(S)}${s.history.length ? `<h3>Past seasons</h3><table class="soc-table">${s.history.map((h) => `<tr><td>${yearName(h.year)}</td><td>${esc(clubName(h.club))}</td><td class="n">${h.apps} apps</td><td class="n">${h.goals} G</td><td class="n">${h.avg}</td></tr>`).join('')}</table>` : ''}</div></div>
    <div class="soc-row end"><button type="button" class="soc-btn danger" data-quit>Retire (delete career)</button></div>`, null, (el) => {
    el.querySelector('[data-play]').addEventListener('click', async () => {
      sfx.select();
      const g = seasonMatch(A, S, world, me.club, { mine: { force: 'ME' } });
      const out = await A.play({ home: g.home, away: g.away, humans: { 0: g.side }, localSlots: [0], lock: { 0: 'ME' }, title: `${me.first} ${me.last} · round ${S.round + 1}`, quitWarn: 'The match will be simulated without you.' });
      const s2 = load(KEY.career, null);
      if (!s2 || s2.S.round !== S.round) return careerHub(A);
      let line = '';
      if (out) {
        const m = out.match;
        const all = [...m.players, ...m.teams.flatMap((t) => t.subsDone.map((x) => ({ d: x.out, st: x.st })))];
        const mine = all.find((p) => p.d && p.d.id === 'ME');
        const rating = mine && mine.st.rating ? mine.st.rating : 6;
        const goals = out.goals.filter((x) => x.id === 'ME' && !x.own).length, assists = out.goals.filter((x) => x.assistId === 'ME').length;
        const best = all.filter((p) => p.st && p.st.rating).sort((a, b) => b.st.rating - a.st.rating)[0];
        L.playRound(s2.S, careerWorld(s2), playedFrom(out, g.f));
        line = growth(s2, rating, goals, assists, best && best.d.id === 'ME');
        const gf = m.score[g.side], ga = m.score[1 - g.side];
        const x = A.finished({ gf, ga, vs: clubName(g.side ? g.f.home : g.f.away), mode: 'Career', passMode: 'career' });
        if (x) line += ` · ${x}`;
      } else {
        L.playRound(s2.S, careerWorld(s2));
        line = 'Simulated without you: no growth.';
      }
      save(KEY.career, s2);
      if (line) setTimeout(() => A.toast(line, 5), 300);
      careerHub(A);
    });
    el.querySelector('[data-sim]').addEventListener('click', () => {
      sfx.menu();
      // a simulated game for him: a rating around his level against the club's, and goals by his position
      const r = Math.random;
      const lvl = (me.ovr - club.ovr) / 10;
      const rating = Math.max(4.5, Math.min(9.6, 6.5 + lvl * 0.8 + (r() + r() + r() - 1.5) * 0.9));
      const gw = { ST: 0.45, LW: 0.3, RW: 0.3, CAM: 0.28, CM: 0.12, CDM: 0.05, LB: 0.04, RB: 0.04, CB: 0.04, GK: 0 }[me.pos] ?? 0.1;
      const goals = r() < gw * (rating / 6.5) ? (r() < 0.2 ? 2 : 1) : 0, assists = r() < gw * 0.7 ? 1 : 0;
      const f = L.fixtureFor(S, me.club);
      const before = { ...S.divs[f.div].table[me.club] };
      L.playRound(S, world);
      const after = S.divs[f.div].table[me.club];
      // make his goals count in the scorers' table too
      for (let k = 0; k < Math.min(goals, after.gf - before.gf); k++) { const e = S.scorers.ME || (S.scorers.ME = { n: 0, name: `${me.first[0]}. ${me.last}`, club: me.club }); e.n++; }
      const line = growth(s, rating, goals, assists, rating > 8.2);
      save(KEY.career, s);
      A.toast(`Simulated: rating ${rating.toFixed(1)} · ${line}`, 5);
      careerHub(A);
    });
    el.querySelector('[data-quit]').addEventListener('click', () => confirmQuit(A, 'Retire and delete this career?', `${me.first} ${me.last} and every season will be gone.`, () => { localStorage.removeItem(KEY.career); A.openHub(); }, () => careerHub(A)));
  });
}
// A match's worth of growth; returns a line for the toast
function growth(s, rating, goals, assists, motm) {
  const st = s.stats;
  st.apps++; st.goals += goals; st.assists += assists; st.rsum += rating; if (motm) st.motm++;
  s.xp += Math.max(0.15, (rating - 5.6) * 0.75) + goals * 0.5 + assists * 0.35 + (motm ? 0.6 : 0);
  let ups = 0;
  while (s.xp >= 3 && s.me.ovr < s.me.pot) { s.xp -= 3; improve(s.me); ups++; }
  if (s.me.ovr >= s.me.pot) s.xp = Math.min(s.xp, 3);
  return `Rating ${rating.toFixed(1)}${goals ? ` · ${goals} goal${goals > 1 ? 's' : ''}` : ''}${assists ? ` · ${assists} assist${assists > 1 ? 's' : ''}` : ''}${ups ? ` · OVR UP to ${s.me.ovr}!` : ''}`;
}
function careerEnd(A, s) {
  const S = s.S, me = s.me, d = L.divOfClub(S, me.club), pos = L.positionOf(S, me.club);
  const nx = L.nextDivisions(S);
  const champ = pos === 1;
  // offers from clubs at his level (a step up if he is good enough)
  const offers = CLUBS.filter((c) => c.id !== me.club && c.ovr <= me.ovr + 3 && c.ovr >= me.ovr - 8).sort((a, b) => b.ovr - a.ovr).slice(0, 3);
  const st = s.stats;
  A.page(`Season ${yearName(s.year)} is over`, `
    <div class="soc-final" style="font-size:clamp(20px,3.4vw,32px)">${crest(clubById(me.club))}<span>${champ ? '🏆 Champions!' : `${esc(clubName(me.club))} finished ${ord(pos)}`}</span></div>
    <p class="hint" style="text-align:center">${esc(me.first)} ${esc(me.last)}: ${st.apps} games, ${st.goals} goals, ${st.assists} assists, average ${avg(st)}${nx.up.includes(me.club) ? ' · promoted!' : nx.down.includes(me.club) ? ' · relegated' : ''}</p>
    <h3>Transfer offers</h3>
    ${offers.length ? `<div class="soc-cards">${offers.map((c) => `<button type="button" class="soc-card" data-sign="${c.id}"><span class="c-club">${crest(c, 'xs')} Division ${nx.divOf[c.id]} · OVR ${c.ovr}</span><span class="c-name">${esc(c.name)}</span><span class="c-club">Sign for them</span></button>`).join('')}</div>` : '<p class="hint">No offers this summer: keep improving.</p>'}
    <div class="soc-row end"><button type="button" class="soc-btn primary" data-stay>Stay at ${esc(clubName(me.club))} ›</button></div>`, null, (el) => {
    const next = (to) => {
      sfx.select();
      s.history.push({ year: s.year, club: me.club, apps: st.apps, goals: st.goals, avg: avg(st) });
      if (champ) s.trophies.push(`${yearName(s.year)} Division ${d}`);
      for (const k of Object.keys(st)) s.total[k] += st[k];
      s.stats = newStats();
      s.year++;
      me.age++;
      if (me.age >= 31) { for (const a of ATT) me.att[a] = Math.max(30, me.att[a] - 1 - (me.age >= 33 ? 1 : 0)); me.ovr = ovrAt(me); }
      if (to) me.club = to;
      s.divOf = nx.divOf;
      s.S = L.newSeason(L.YEAR0 + s.year, s.divOf, (Math.random() * 1e9) | 0);
      save(KEY.career, s);
      if (to) A.toast(`${me.first} ${me.last} signs for ${clubName(to)}!`, 4);
      careerHub(A);
    };
    el.querySelectorAll('[data-sign]').forEach((b) => b.addEventListener('click', () => next(b.dataset.sign)));
    el.querySelector('[data-stay]').addEventListener('click', () => next(null));
  });
}

// =====================================================================================================================
// MANAGER MODE: run a club. Line-ups and tactics, transfers on a budget, the board's target, seasons that roll on
// =====================================================================================================================
const PRIZE = { 1: [42, 34, 28, 24, 20, 17, 14, 12, 10, 8], 2: [18, 15, 12, 10, 9, 8, 7, 6, 5, 4] };
function objectiveFor(club, divOf) {
  const div = divOf[club.id] || club.div;
  const rank = CLUBS.filter((c) => (divOf[c.id] || c.div) === div).sort((a, b) => b.ovr - a.ovr).findIndex((c) => c.id === club.id) + 1;
  if (div === 1) return rank <= 2 ? { text: 'Win the league', pos: 1 } : rank <= 4 ? { text: 'Finish in the top four', pos: 4 } : rank <= 7 ? { text: 'Finish in the top half', pos: 5 } : { text: 'Avoid relegation', pos: 8 };
  return rank <= 3 ? { text: 'Win promotion (top two)', pos: 2 } : { text: 'Finish in the top half', pos: 5 };
}
export function manager(A) {
  const m = load(KEY.manager, null);
  if (m && m.S) return managerHub(A);
  pickClub(A, 'Manager Mode: pick your club', 'Take charge of any club. You pick the team and the tactics, buy and sell players, and the board judges you on its target.', (id) => {
    const club = clubById(id);
    const budget = Math.round((club.div === 1 ? 8 + Math.pow(1.21, club.ovr - 66) : 2 + Math.pow(1.2, club.ovr - 62)) * 10) / 10;
    const s = { v: 1, club: id, year: 0, divOf: {}, budget, moves: {}, tactics: { formation: club.form, mentality: 0, press: 0.5, lineup: null }, history: [], trophies: [], news: [`Welcome to ${club.name}! The board's target: ${objectiveFor(club, {}).text.toLowerCase()}.`] };
    s.S = L.newSeason(L.YEAR0, s.divOf, (Math.random() * 1e9) | 0);
    save(KEY.manager, s);
    managerHub(A);
  });
}
const mWorld = (s) => ({ year: s.year, moves: s.moves });
function managerTeamOpts(A, s) {
  const sq = L.squadIn(mWorld(s), s.club);
  const ids = new Set(sq.map((p) => p.id));
  const lineup = s.tactics.lineup && s.tactics.lineup.every((id) => ids.has(id)) ? s.tactics.lineup : null;
  return { cpu: false, diff: A.prefs.diff, formation: s.tactics.formation, mentality: s.tactics.mentality, press: s.tactics.press, lineup };
}
function managerHub(A) {
  const s = load(KEY.manager, null);
  if (!s || !s.S) return manager(A);
  const S = s.S, world = mWorld(s), club = clubById(s.club);
  if (S.done) return managerEnd(A, s);
  const d = L.divOfClub(S, s.club), pos = L.positionOf(S, s.club), obj = objectiveFor(club, s.divOf);
  const sq = L.squadIn(world, s.club);
  const rating = teamRating(L.teamFor(club, sq, managerTeamOpts(A, s)).lineup, s.tactics.formation);
  A.page(`Manager Mode · ${yearName(s.year)}`, `
    <div class="soc-row" style="margin-top:0">${crest(club)}<div><b style="font-size:20px">${esc(club.name)}</b><br><span class="hint">Division ${d} · ${ord(pos)} · target: ${esc(obj.text)} · team rating ${rating} · ${sq.length} players · ${L.money(s.budget)} to spend</span></div></div>
    <h3>Next match</h3>${fixtureCard(S, s.club)}
    <div class="soc-row" style="justify-content:center"><button type="button" class="soc-btn primary" data-play>Play match</button><button type="button" class="soc-btn" data-sim>Simulate</button><button type="button" class="soc-btn" data-simall>Simulate 5 rounds</button></div>
    <div class="soc-row" style="justify-content:center"><button type="button" class="soc-btn" data-tac>Squad &amp; tactics</button><button type="button" class="soc-btn" data-tr>Transfers</button><button type="button" class="soc-btn" data-hist>Club history</button></div>
    <div class="soc-cols" style="margin-top:8px"><div><h3>Division ${d}</h3>${tableHTML(S, s.club)}</div><div><h3>News</h3>${(s.news || []).slice(-5).reverse().map((n) => `<p class="hint">• ${esc(n)}</p>`).join('')}<h3>Last round</h3>${lastRoundHTML(S, s.club)}<h3>Top scorers</h3>${scorersHTML(S, 5)}</div></div>
    <div class="soc-row end"><button type="button" class="soc-btn danger" data-quit>Resign (delete save)</button></div>`, null, (el) => {
    el.querySelector('[data-play]').addEventListener('click', async () => {
      sfx.select();
      const g = seasonMatch(A, S, world, s.club, { mine: managerTeamOpts(A, s) });
      const out = await A.play({ home: g.home, away: g.away, humans: { 0: g.side }, localSlots: [0], title: `Division ${g.f.div} · round ${S.round + 1}`, quitWarn: 'The match will be simulated instead.' });
      const s2 = load(KEY.manager, null);
      if (!s2 || s2.S.round !== S.round) return managerHub(A);
      let line = '';
      if (out) {
        L.playRound(s2.S, mWorld(s2), playedFrom(out, g.f));
        const gf = out.match.score[g.side], ga = out.match.score[1 - g.side];
        line = A.finished({ gf, ga, vs: clubName(g.side ? g.f.home : g.f.away), mode: 'Manager', passMode: 'season' });
        managerNews(s2, g.f, gf, ga);
      } else simManaged(s2);
      save(KEY.manager, s2);
      if (line) setTimeout(() => A.toast(line, 4), 300);
      managerHub(A);
    });
    el.querySelector('[data-sim]').addEventListener('click', () => { sfx.menu(); simManaged(s); save(KEY.manager, s); managerHub(A); });
    el.querySelector('[data-simall]').addEventListener('click', () => { sfx.menu(); for (let k = 0; k < 5 && !S.done; k++) simManaged(s); save(KEY.manager, s); managerHub(A); });
    el.querySelector('[data-tac]').addEventListener('click', () => { sfx.menu(); tactics(A, s, -1); });
    el.querySelector('[data-tr]').addEventListener('click', () => { sfx.menu(); transfers(A, s, 'ALL'); });
    el.querySelector('[data-hist]').addEventListener('click', () => { sfx.menu(); history(A, s); });
    el.querySelector('[data-quit]').addEventListener('click', () => confirmQuit(A, 'Resign and delete this save?', 'Your club, its seasons and trophies will be gone.', () => { localStorage.removeItem(KEY.manager); A.openHub(); }, () => managerHub(A)));
  });
}
// Simulate the user's club's game with its own tactics (a strength bonus for a strong eleven, a small one for attacking)
function simManaged(s) {
  const f = L.fixtureFor(s.S, s.club);
  if (!f) { L.playRound(s.S, mWorld(s)); return; }
  const before = { ...s.S.divs[f.div].table[s.club] };
  L.playRound(s.S, mWorld(s));
  const after = s.S.divs[f.div].table[s.club];
  managerNews(s, f, after.gf - before.gf, after.ga - before.ga);
}
function managerNews(s, f, gf, ga) {
  const opp = clubName(f.home === s.club ? f.away : f.home);
  s.news = s.news || [];
  s.news.push(gf > ga ? `${gf}-${ga} win over ${opp}.` : gf < ga ? `${gf}-${ga} defeat to ${opp}.` : `${gf}-${ga} draw with ${opp}.`);
  s.news = s.news.slice(-12);
}
function tactics(A, s, sel) {
  const club = clubById(s.club), world = mWorld(s);
  const sq = L.squadIn(world, s.club).sort((a, b) => b.ovr - a.ovr);
  const opts = managerTeamOpts(A, s);
  const team = L.teamFor(club, sq, opts);
  const lineup = team.lineup;
  const rating = teamRating(lineup, s.tactics.formation);
  const slots = FORMATIONS[s.tactics.formation];
  const list = sq.map((p) => {
    const i = lineup.indexOf(p);
    const fit = sel >= 0 ? slotOvr(p, slots[sel][0]) : null;
    return `<tr class="${i >= 0 ? 'me' : ''}"><td><button type="button" class="soc-btn" style="padding:4px 8px" data-pick="${p.id}" ${sel < 0 ? 'disabled' : ''}>${i >= 0 ? slots[i][0] : sel >= 0 ? 'Put in' : '–'}</button></td><td>${esc(p.pos)}</td><td>${esc(p.first[0])}. ${esc(p.last)}</td><td class="n">${p.age}</td><td class="n"><span class="soc-ovr ${ovrClass(p.ovr)}">${p.ovr}</span>${fit != null && fit !== p.ovr ? ` <small class="hint">${fit}</small>` : ''}</td></tr>`;
  }).join('');
  A.page('Squad & tactics', `
    <div class="soc-cols">
      <div>
        <p class="hint">Team rating ${rating}. Tap a position on the pitch, then a player in the list to put him there.</p>
        ${lineupPitch(s.tactics.formation, lineup, sel, (p) => (p ? p.last : ''))}
        <h3>Formation</h3><div class="soc-seg" data-seg="formation" style="flex-wrap:wrap">${FORMATION_NAMES.map((f) => `<button type="button" data-v="${f}" class="${s.tactics.formation === f ? 'on' : ''}">${f}</button>`).join('')}</div>
        <h3>Mentality</h3><div class="soc-seg" data-seg="mentality" style="flex-wrap:wrap">${MENT.map(([v, l]) => `<button type="button" data-v="${v}" class="${s.tactics.mentality === v ? 'on' : ''}">${l}</button>`).join('')}</div>
        <h3>Pressing</h3><div class="soc-seg" data-seg="press">${PRESS.map(([v, l]) => `<button type="button" data-v="${v}" class="${s.tactics.press === v ? 'on' : ''}">${l}</button>`).join('')}</div>
        <div class="soc-row"><button type="button" class="soc-btn" data-auto>Pick the best eleven</button></div>
      </div>
      <div><h3>Squad (${sq.length})</h3><table class="soc-table"><tr><th></th><th>Pos</th><th>Name</th><th class="n">Age</th><th class="n">OVR</th></tr>${list}</table></div>
    </div>
    <div class="soc-row end"><button type="button" class="soc-btn primary" data-done>Done</button></div>`, () => managerHub(A), (el) => {
    const commit = () => { save(KEY.manager, s); };
    el.querySelectorAll('[data-slot]').forEach((b) => b.addEventListener('click', () => { sfx.menu(); tactics(A, s, +b.dataset.slot === sel ? -1 : +b.dataset.slot); }));
    el.querySelectorAll('[data-pick]').forEach((b) => b.addEventListener('click', () => {
      if (sel < 0) return;
      const ids = lineup.map((p) => p.id);
      const id = b.dataset.pick, j = ids.indexOf(id);
      if (j >= 0) [ids[j], ids[sel]] = [ids[sel], ids[j]]; else ids[sel] = id;
      s.tactics.lineup = ids; commit(); sfx.select(); tactics(A, s, -1);
    }));
    el.querySelectorAll('[data-seg]').forEach((sg) => sg.querySelectorAll('button').forEach((b) => b.addEventListener('click', () => {
      const k = sg.dataset.seg;
      s.tactics[k] = k === 'formation' ? b.dataset.v : Number(b.dataset.v);
      if (k === 'formation') s.tactics.lineup = null;     // a new shape: the best eleven for it
      commit(); sfx.menu(); tactics(A, s, -1);
    })));
    el.querySelector('[data-auto]').addEventListener('click', () => { s.tactics.lineup = null; commit(); sfx.menu(); tactics(A, s, -1); });
    el.querySelector('[data-done]').addEventListener('click', () => { sfx.menu(); managerHub(A); });
  });
}
const LINE_OF = { GK: 'GK', CB: 'DEF', LB: 'DEF', RB: 'DEF', CDM: 'MID', CM: 'MID', CAM: 'MID', LM: 'MID', RM: 'MID', LW: 'FWD', RW: 'FWD', ST: 'FWD' };
function transfers(A, s, line, all = false) {
  const world = mWorld(s);
  const mine = L.squadIn(world, s.club).sort((a, b) => b.ovr - a.ovr);
  const pool = L.allPlayers(world).filter((p) => L.clubOf(world, p) !== s.club && (line === 'ALL' || LINE_OF[p.pos] === line) && (all || L.askingPrice(world, p) <= s.budget));
  const best = pool.sort((a, b) => b.ovr - a.ovr || a.value - b.value).slice(0, 40);
  const buyRows = best.map((p) => {
    const price = L.askingPrice(world, p), can = price <= s.budget && mine.length < 30;
    return `<tr><td>${esc(p.pos)}</td><td>${esc(p.first[0])}. ${esc(p.last)}</td><td>${crest(clubById(L.clubOf(world, p)), 'xs')}</td><td class="n">${p.age}</td><td class="n"><span class="soc-ovr ${ovrClass(p.ovr)}">${p.ovr}</span></td><td class="n">${L.money(price)}</td><td><button type="button" class="soc-btn" style="padding:4px 10px" data-buy="${p.id}" ${can ? '' : 'disabled'}>Buy</button></td></tr>`;
  }).join('');
  const sellRows = mine.map((p) => `<tr><td>${esc(p.pos)}</td><td>${esc(p.first[0])}. ${esc(p.last)}</td><td class="n">${p.age}</td><td class="n"><span class="soc-ovr ${ovrClass(p.ovr)}">${p.ovr}</span></td><td class="n">${L.money(L.sellPrice(p))}</td><td><button type="button" class="soc-btn" style="padding:4px 10px" data-sell="${p.id}" ${mine.length <= 18 || (p.pos === 'GK' && mine.filter((q) => q.pos === 'GK').length <= 2) ? 'disabled' : ''}>Sell</button></td></tr>`).join('');
  A.page('Transfers', `
    <p class="hint">${L.money(s.budget)} to spend · squad ${mine.length} (18 to 30, at least two keepers). Clubs ask more for their best player in a position.</p>
    <div class="soc-row" style="margin-top:0"><div class="soc-seg" data-line>${['ALL', 'GK', 'DEF', 'MID', 'FWD'].map((l) => `<button type="button" data-v="${l}" class="${line === l ? 'on' : ''}">${l === 'ALL' ? 'All' : l}</button>`).join('')}</div>
    <div class="soc-seg" data-all><button type="button" data-v="0" class="${all ? '' : 'on'}">Ones you can afford</button><button type="button" data-v="1" class="${all ? 'on' : ''}">Everyone</button></div></div>
    <div class="soc-cols" style="margin-top:8px">
      <div><h3>Players you can sign</h3>${best.length ? '' : '<p class="hint">No one at that price. Sell a player to raise money.</p>'}<table class="soc-table"><tr><th>Pos</th><th>Name</th><th>Club</th><th class="n">Age</th><th class="n">OVR</th><th class="n">Price</th><th></th></tr>${buyRows}</table></div>
      <div><h3>Your squad</h3><table class="soc-table"><tr><th>Pos</th><th>Name</th><th class="n">Age</th><th class="n">OVR</th><th class="n">Offer</th><th></th></tr>${sellRows}</table></div>
    </div>`, () => managerHub(A), (el) => {
    el.querySelectorAll('[data-line] button').forEach((b) => b.addEventListener('click', () => { sfx.menu(); transfers(A, s, b.dataset.v, all); }));
    el.querySelectorAll('[data-all] button').forEach((b) => b.addEventListener('click', () => { sfx.menu(); transfers(A, s, line, b.dataset.v === '1'); }));
    el.querySelectorAll('[data-buy]').forEach((b) => b.addEventListener('click', () => {
      const p = best.find((q) => q.id === b.dataset.buy);
      const price = L.askingPrice(world, p);
      if (!p || price > s.budget) return;
      s.budget = Math.round((s.budget - price) * 10) / 10;
      s.moves[p.id] = s.club;
      s.news.push(`Signed ${p.first} ${p.last} from ${clubName(p.club)} for ${L.money(price)}.`);
      save(KEY.manager, s); sfx.select();
      A.toast(`${p.first} ${p.last} signs for ${clubName(s.club)}!`, 3);
      transfers(A, s, line, all);
    }));
    el.querySelectorAll('[data-sell]').forEach((b) => b.addEventListener('click', () => {
      const p = mine.find((q) => q.id === b.dataset.sell);
      if (!p) return;
      const price = L.sellPrice(p);
      // a club that can use him: one at about his level
      const buyers = CLUBS.filter((c) => c.id !== s.club && Math.abs(c.ovr - p.ovr) < 8);
      const to = (buyers[Math.floor(Math.random() * buyers.length)] || CLUBS.find((c) => c.id !== s.club)).id;
      s.budget = Math.round((s.budget + price) * 10) / 10;
      s.moves[p.id] = to;
      if (s.tactics.lineup && s.tactics.lineup.includes(p.id)) s.tactics.lineup = null;
      s.news.push(`Sold ${p.first} ${p.last} to ${clubName(to)} for ${L.money(price)}.`);
      save(KEY.manager, s); sfx.select();
      transfers(A, s, line, all);
    }));
  });
}
function history(A, s) {
  A.page(`${clubName(s.club)}: history`, `
    ${s.trophies.length ? `<h3>Trophies</h3><p>${s.trophies.map((t) => `🏆 ${esc(t)}`).join('<br>')}</p>` : '<p class="hint">No trophies yet.</p>'}
    <h3>Seasons</h3>${s.history.length ? `<table class="soc-table"><tr><th>Season</th><th>Division</th><th class="n">Finished</th><th>Board</th></tr>${s.history.map((h) => `<tr><td>${yearName(h.year)}</td><td>${h.div}</td><td class="n">${ord(h.pos)}</td><td>${esc(h.verdict || '')}</td></tr>`).join('')}</table>` : '<p class="hint">Your first season is under way.</p>'}`, () => managerHub(A));
}
function managerEnd(A, s) {
  const S = s.S, club = clubById(s.club), d = L.divOfClub(S, s.club), pos = L.positionOf(S, s.club);
  const nx = L.nextDivisions(S), obj = objectiveFor(club, s.divOf);
  const prize = PRIZE[d][pos - 1] || 3;
  const met = pos <= obj.pos;
  const verdict = met ? 'Target met: the board is delighted.' : pos <= obj.pos + 2 ? 'Just short of the target: the board expects more next season.' : 'Well short of the target: the board is unhappy.';
  A.page(`Season ${yearName(s.year)} is over`, `
    <div class="soc-final" style="font-size:clamp(20px,3.4vw,32px)">${crest(club)}<span>${pos === 1 ? '🏆 Champions!' : `Finished ${ord(pos)}`}${nx.up.includes(s.club) ? ' · promoted' : nx.down.includes(s.club) ? ' · relegated' : ''}</span></div>
    <p class="hint" style="text-align:center">Target: ${esc(obj.text)}. ${esc(verdict)} Prize money: ${L.money(prize)}.</p>
    <div class="soc-cols"><div><h3>Final table</h3>${tableHTML(S, s.club)}</div><div><h3>Top scorers</h3>${scorersHTML(S)}<p class="hint">Over the summer every player gets a year older: young ones improve, older ones slow down.</p></div></div>
    <div class="soc-row end"><button type="button" class="soc-btn primary" data-next>Next season ›</button></div>`, null, (el) => {
    el.querySelector('[data-next]').addEventListener('click', () => {
      sfx.select();
      s.history.push({ year: s.year, div: d, pos, verdict: met ? 'Target met' : 'Missed target' });
      if (pos === 1) s.trophies.push(`${yearName(s.year)} Division ${d}`);
      s.budget = Math.round((s.budget + prize) * 10) / 10;
      s.year++;
      s.divOf = nx.divOf;
      s.S = L.newSeason(L.YEAR0 + s.year, s.divOf, (Math.random() * 1e9) | 0);
      s.news.push(`New season: the target is "${objectiveFor(club, s.divOf).text.toLowerCase()}". ${L.money(prize)} prize money added to the budget.`);
      save(KEY.manager, s);
      managerHub(A);
    });
  });
}

// =====================================================================================================================
// DRAFT: pick a formation, a captain and a squad from five-card choices, then win four knockout games in a row
// =====================================================================================================================
const DRAFT_ROUNDS = [{ name: 'Round one', div: 2, diff: 'semipro' }, { name: 'Quarter-final', div: 1, diff: 'pro' }, { name: 'Semi-final', div: 1, diff: 'worldclass' }, { name: 'Final', div: 1, diff: 'legendary' }];
export function draftClub(rating, formation) {
  return { id: 'PPX', name: 'Power Play XI', short: 'Power Play XI', ovr: rating, div: 1, form: formation, crest: { symbol: '✦', shape: 'crest', bg: '#0b1220', fg: '#35f0ff' }, home: ['#0e1a2e', '#0e1a2e', '#35f0ff', '#35f0ff', 0], away: ['#f4f6fb', '#0e1a2e', '#f4f6fb', '#35f0ff', 0], stadium: 'Power Play Arena' };
}
function draftPool() { return L.allPlayers({ year: 0 }); }
// The rating of the places filled so far
function partRating(lineup, formation) {
  const slots = FORMATIONS[formation], v = [];
  lineup.forEach((p, i) => { if (p) v.push(slotOvr(p, slots[i][0])); });
  return v.length ? Math.round(v.reduce((a, b) => a + b, 0) / v.length) : '–';
}
function choices(pool, taken, filter, n, top, r) {
  const cand = pool.filter((p) => !taken.has(p.id) && filter(p)).sort((a, b) => b.ovr - a.ovr);
  const out = [];
  // mostly from the best few dozen, now and then a deeper pick
  const head = cand.slice(0, Math.max(n, top));
  while (out.length < n && head.length) { const i = Math.floor(Math.pow(r(), 1.4) * head.length); out.push(head.splice(i, 1)[0]); }
  return out;
}
function card(p, extra = '') {
  return `<button type="button" class="soc-card ${p.ovr >= 80 ? 'gold' : p.ovr >= 70 ? 'silver' : ''}" data-card="${p.id}"><span class="c-ovr">${p.ovr}</span><span class="c-pos">${esc(p.pos)}${extra}</span><span class="c-name">${esc(p.first)} ${esc(p.last)}</span><div class="c-att">${ATT.map((a) => `<span>${a.toUpperCase()} <b>${p.att[a]}</b></span>`).join('')}</div><span class="c-club">${crest(clubById(p.club), 'xs')} ${esc(clubName(p.club))}</span></button>`;
}
export function draft(A) {
  const d = load(KEY.draft, null);
  if (!d || !d.stage || d.stage === 'over') {
    A.page('Draft', `
      <p class="hint">Pick a formation, a captain from five cards, then a player for every position (five cards each) and five substitutes. Then win four knockout games in a row, each against a stronger club, to win the draft.</p>
      <div class="soc-cards"><button type="button" class="soc-card" data-start><span class="c-ovr">✦</span><span class="c-name">Start a draft</span><span class="c-club">Win all four: +150 coins and a big XP haul</span></button></div>
      ${d && d.last ? `<h3>Your last draft</h3><p class="hint">${esc(d.last)}</p>` : ''}`, null, (el) => el.querySelector('[data-start]').addEventListener('click', () => {
      sfx.select();
      const seed = (Math.random() * 1e9) | 0, r = L.rng(seed);
      const fm = [...FORMATION_NAMES].sort(() => r() - 0.5).slice(0, 3);
      save(KEY.draft, { v: 1, stage: 'formation', seed, n: 0, options: fm, squad: [], bench: [], wins: 0 });
      draftStep(A);
    }));
    return;
  }
  draftStep(A);
}
function draftStep(A) {
  const d = load(KEY.draft, null);
  if (!d) return draft(A);
  const pool = draftPool(), byId = new Map(pool.map((p) => [p.id, p]));
  const r = L.rng(d.seed + d.n * 7717);
  const taken = new Set([...d.squad.filter(Boolean), ...d.bench]);
  const next = () => { d.n++; save(KEY.draft, d); draftStep(A); };
  if (d.stage === 'formation') {
    A.page('Draft: formation', `<p class="hint">Pick your shape.</p><div class="soc-cards">${d.options.map((f) => `<button type="button" class="soc-card" data-f="${f}"><span class="c-ovr" style="font-size:22px">${f}</span><span class="c-club">${FORMATIONS[f].map((x) => x[0]).slice(1).join(' · ')}</span></button>`).join('')}</div>`, () => A.openHub(), (el) => el.querySelectorAll('[data-f]').forEach((b) => b.addEventListener('click', () => {
      sfx.select(); d.formation = b.dataset.f; d.stage = 'captain'; d.squad = new Array(11).fill(null);
      d.options = choices(pool, taken, (p) => p.ovr >= 84 && p.pos !== 'GK' && FORMATIONS[d.formation].some((s) => (FITS[s[0]] || []).includes(p.pos)), 5, 40, r).map((p) => p.id);
      next();
    })));
    return;
  }
  const slots = FORMATIONS[d.formation];
  const lineup = d.squad.map((id) => (id ? byId.get(id) : null));
  if (d.stage === 'captain' || d.stage === 'pick') {
    const label = d.stage === 'captain' ? 'Pick your captain' : `Pick your ${slots[d.slot][0]}`;
    A.page(`Draft: ${d.stage === 'captain' ? 'captain' : 'squad'}`, `
      <div class="soc-cols">
        <div><p class="hint">${label}. Team rating so far: ${partRating(lineup, d.formation)}</p>
          <div class="soc-cards">${d.options.map((id) => card(byId.get(id))).join('')}</div></div>
        <div>${lineupPitch(d.formation, lineup, d.stage === 'pick' ? d.slot : -1)}</div>
      </div>`, () => A.openHub(), (el) => el.querySelectorAll('[data-card]').forEach((b) => b.addEventListener('click', () => {
      sfx.select();
      const p = byId.get(b.dataset.card);
      if (d.stage === 'captain') {
        // the captain goes into the slot that suits him best
        let best = -1, bv = 99;
        slots.forEach((s, i) => { if (i === 0) return; const f = (FITS[s[0]] || []).indexOf(p.pos); if (f >= 0 && f < bv) { bv = f; best = i; } });
        d.squad[best < 0 ? 10 : best] = p.id;
        d.captain = p.id;
      } else d.squad[d.slot] = p.id;
      const empty = d.squad.findIndex((x) => !x);
      if (empty >= 0) {
        d.stage = 'pick'; d.slot = empty;
        const t2 = new Set([...d.squad.filter(Boolean), ...d.bench]);
        d.options = choices(pool, t2, (q) => (FITS[slots[empty][0]] || [slots[empty][0]]).slice(0, 2).includes(q.pos), 5, 60, r).map((q) => q.id);
      } else {
        d.stage = 'bench';
        const t2 = new Set([...d.squad.filter(Boolean), ...d.bench]);
        d.options = choices(pool, t2, (q) => q.pos === 'GK', 3, 30, r).map((q) => q.id);
      }
      next();
    })));
    return;
  }
  if (d.stage === 'bench') {
    A.page('Draft: substitutes', `<p class="hint">Substitute ${d.bench.length + 1} of 5${d.bench.length === 0 ? ' (a keeper)' : ''}.</p><div class="soc-cards">${d.options.map((id) => card(byId.get(id))).join('')}</div>`, () => A.openHub(), (el) => el.querySelectorAll('[data-card]').forEach((b) => b.addEventListener('click', () => {
      sfx.select();
      d.bench.push(b.dataset.card);
      if (d.bench.length >= 5) { d.stage = 'ready'; d.wins = 0; }
      else { const t2 = new Set([...d.squad, ...d.bench]); d.options = choices(pool, t2, (q) => q.pos !== 'GK', 3, 120, r).map((q) => q.id); }
      next();
    })));
    return;
  }
  if (d.stage === 'ready') {
    const rating = teamRating(lineup, d.formation);
    const R = DRAFT_ROUNDS[d.wins];
    const opp = clubById(d.opp) || pickOpponent(d, R, r);
    d.opp = opp.id; save(KEY.draft, d);
    A.page('Draft', `
      <div class="soc-cols">
        <div>${lineupPitch(d.formation, lineup, -1, (p) => (p ? p.last + (p.id === d.captain ? ' (C)' : '') : ''))}<p class="hint" style="text-align:center">Team rating ${rating} · subs: ${d.bench.map((id) => esc(byId.get(id).last)).join(', ')}</p></div>
        <div><h3>${R.name} (${d.wins + 1} of 4)</h3>
          <div class="soc-final" style="font-size:clamp(18px,2.6vw,28px)">${crest(draftClub(rating, d.formation), 'sm')}<span>Power Play XI</span><span style="color:var(--muted)">v</span><span>${esc(opp.name)}</span>${crest(opp, 'sm')}</div>
          <p class="hint" style="text-align:center">${esc(opp.name)} · OVR ${opp.ovr} · ${DIFFS[R.diff].label} · extra time and penalties if level</p>
          <div class="soc-chips" style="justify-content:center">${DRAFT_ROUNDS.map((x, i) => `<span class="soc-chip ${i < d.wins ? 'win' : ''}">${x.name}</span>`).join('')}</div>
          <div class="soc-row" style="justify-content:center"><button type="button" class="soc-btn primary" data-play>Play ${R.name.toLowerCase()} ›</button></div>
        </div>
      </div>
      <div class="soc-row end"><button type="button" class="soc-btn danger" data-quit>Abandon draft</button></div>`, () => A.openHub(), (el) => {
      el.querySelector('[data-play]').addEventListener('click', () => playDraft(A, d, lineup, byId, opp, R));
      el.querySelector('[data-quit]').addEventListener('click', () => confirmQuit(A, 'Abandon this draft?', 'Your squad and progress will be lost.', () => { d.stage = 'over'; d.last = `Abandoned after ${d.wins} win${d.wins === 1 ? '' : 's'}.`; save(KEY.draft, d); A.openHub(); }, () => draftStep(A)));
    });
  }
}
function pickOpponent(d, R, r) {
  const pool = CLUBS.filter((c) => c.div === R.div && !(d.beaten || []).includes(c.id));
  const sorted = pool.sort((a, b) => b.ovr - a.ovr);
  const part = d.wins >= 2 ? sorted.slice(0, 5) : d.wins === 1 ? sorted.slice(3) : sorted;
  return part[Math.floor(r() * part.length)] || sorted[0];
}
async function playDraft(A, d, lineup, byId, opp, R) {
  sfx.select();
  // shirt numbers by position for the draft eleven
  const rating = teamRating(lineup, d.formation);
  const me = draftClub(rating, d.formation);
  const xi = lineup.map((p, i) => ({ ...p, num: i === 0 ? 1 : i + 1, club: 'PPX' }));
  const bench = d.bench.map((id, i) => ({ ...byId.get(id), num: 12 + i, club: 'PPX' }));
  const kits = kitsFor(me, opp);
  const home = { club: me, lineup: xi, bench, formation: d.formation, kit: kits.home, gkKit: kits.homeGK, cpu: false, diff: R.diff, mentality: 0, press: 0.5, subs: 5 };
  const away = L.teamFor(opp, L.squadIn({ year: 0 }, opp.id), { kit: kits.away, gkKit: kits.awayGK, cpu: true, diff: R.diff });
  const out = await A.play({ home, away, humans: { 0: 0 }, localSlots: [0], knockout: true, title: `Draft · ${R.name}`, quitWarn: 'Quitting counts as a defeat and ends the draft.' });
  const d2 = load(KEY.draft, null);
  if (!d2 || d2.stage !== 'ready') return draftStep(A);
  const won = !!(out && out.result && out.result.winner === 0);
  const gf = out ? out.match.score[0] : 0, ga = out ? out.match.score[1] : 3;
  let line = '';
  if (won) {
    d2.wins++;
    d2.beaten = [...(d2.beaten || []), opp.id];
    d2.opp = null;
    const champion = d2.wins >= 4;
    line = A.finished({ gf, ga, vs: opp.name, mode: 'Draft', won: true, passMode: 'draft', extraCoins: champion ? 150 : 0 });
    if (champion) { d2.stage = 'over'; d2.last = `Won the draft with a ${rating}-rated ${d2.formation}! 🏆`; }
  } else {
    if (out) line = A.finished({ gf, ga, vs: opp.name, mode: 'Draft', won: false, passMode: 'draft' });
    d2.stage = 'over';
    d2.last = `Knocked out in the ${R.name.toLowerCase()} by ${opp.name} (${gf}-${ga}${out && out.result && out.result.pens ? `, ${out.result.pens[0]}-${out.result.pens[1]} on penalties` : ''}).`;
  }
  save(KEY.draft, d2);
  if (line) setTimeout(() => A.toast(line, 4), 300);
  if (d2.stage === 'over') {
    A.page('Draft over', `<div class="soc-final" style="font-size:clamp(20px,3.4vw,32px)"><span>${d2.wins >= 4 ? '🏆 DRAFT CHAMPIONS!' : `${d2.wins} win${d2.wins === 1 ? '' : 's'}`}</span></div><p class="hint" style="text-align:center">${esc(d2.last)}</p>
      <div class="soc-row end"><button type="button" class="soc-btn" data-home>Home</button><button type="button" class="soc-btn primary" data-again>New draft ›</button></div>`, () => A.openHub(), (el) => {
      el.querySelector('[data-home]').addEventListener('click', () => { sfx.menu(); A.openHub(); });
      el.querySelector('[data-again]').addEventListener('click', () => { sfx.select(); draft(A); });
    });
  } else draftStep(A);
}
