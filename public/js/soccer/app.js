// The soccer side of 2K Power Play: its home screen (the same layout as basketball's), kick-off matches, practice,
// settings, controls and records, the modes (career, season, manager, draft, online), and the live stadium behind the
// menus. main.js opens it from the sport picker and hands it the renderer.
import { CLUBS, clubById, squadOf, kitsFor, teamRating, bestXI } from './sim/clubs.js';
import { DIFFS, DIFF_KEYS, STEP } from './sim/core.js';
import { Match } from './sim/match.js';
import { SoccerView } from './view.js';
import { SoccerRunner } from './runner.js';
import { esc } from './hud.js';
import * as L from './league.js';
import * as Modes from './modes.js';
import { loadBindings, saveBindings, defaultBindings, setMouse, ACTIONS, ACTION_NAME, keyName } from './controls.js';
import { captureMouse } from '../mousebind.js';
import { sfx, startMusic, stopMusic, initAudio } from '../audio.js';
import * as Pass from '../pass.js';

const PREFS_KEY = 'pph-soccer';
const PAD_NAME = ['A', 'B', 'X', 'Y', 'LB', 'RB', 'LT', 'RT', 'Back', 'Start', 'L3', 'R3', 'D-pad ↑', 'D-pad ↓', 'D-pad ←', 'D-pad →'];
const HALVES = [3, 4, 5, 6, 8, 10];
const TIPS = [
  'Hold pass or shoot for more power: the bar under the score shows it.',
  'Finesse + shoot curls the ball into the far corner.',
  'Jockey + shoot chips the keeper.',
  'On defence, hold pass to contain and press lob to tackle. Shoot is a sliding tackle: time it.',
  'Through ball (L / Y) puts the ball into space for a runner.',
  'Press C (or Back on a controller) to change the camera.',
  'Stand still on the ball and a defender will take it: keep moving or shield with jockey.',
  'Two controllers? Plug in a second one before kick-off and play together.',
];
// What each assist level does, shown under the setting
const ASSIST_NOTE = {
  2: 'Your player runs onto passes and loose balls by themselves, stays goal-side when defending, and picks the open team-mate. Shots and passes are more accurate.',
  1: 'Your player runs onto passes, the stick pulls toward loose balls, tackles go for the ball and switching picks the right player.',
  0: 'No help: you move every player yourself.',
};
export const load = (k, def) => { try { const v = JSON.parse(localStorage.getItem(k) || 'null'); return v ?? def; } catch { return def; } };
export const save = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* storage full or blocked */ } };

export function crest(club, size = '') {
  const c = club.crest || { symbol: '⚽', shape: 'shield', bg: '#222', fg: '#fff' };
  return `<span class="soc-crest ${size} shape-${c.shape}" style="background:${c.bg};border-color:${c.fg};color:${c.fg}">${c.symbol}</span>`;
}
export const ovrClass = (v) => (v >= 80 ? 'g' : v >= 70 ? 's' : 'b');

export function createSoccer(ctx) {
  const prefs = { home: 0, away: 4, side: 'home', half: 4, diff: 'semipro', assist: 2, time: 'night', radar: true, replays: true, cam: 'broadcast', knockout: false, ...((load(PREFS_KEY, {}) || {}).prefs || {}) };
  const recs = { p: 0, w: 0, d: 0, l: 0, gf: 0, ga: 0, best: null, recent: [], ...((load(PREFS_KEY, {}) || {}).rec || {}) };
  const persist = () => save(PREFS_KEY, { prefs, rec: recs });

  const A = {
    active: false, runner: null, bg: null, prefs, recs,
    renderer: ctx.renderer,
  };
  let scale = 1, slowT = 0, fastT = 0, avgDt = 1 / 60;
  let cur = null;                 // the soccer page on screen: { back } (Esc and B go back)
  const gfx = () => (ctx.gfx ? ctx.gfx() : 'high');
  const lite = () => ['low', 'medium'].includes(gfx()) || matchMedia('(pointer: coarse)').matches;

  // ---------- Screens ----------
  const root = document.createElement('div');
  root.innerHTML = `
    <div id="socMenu" class="screen soc-screen">
      <header class="soc-top">
        <button type="button" class="sp-back" data-go="back" aria-label="Back to choosing a sport" title="All sports">‹</button>
        <div class="logo mini" role="img" aria-label="2K Power Play"><img class="logo-mark" src="icons/logo.svg" alt="" width="240" height="240" draggable="false"><div class="logo-word"><span>2K</span><b>POWER PLAY</b></div></div><span class="soc-badge">SOCCER</span>
        <span class="grow" style="flex:1"></span>
        <span class="soc-prof" id="socProf"></span>
      </header>
      <div class="soc-grid">
        <div class="tile hero" id="socHero">
          <span class="t-badge">Kick off</span>
          <div class="soc-qm">
            <div class="qt" data-side="home"><div class="qt-row"><button type="button" class="soc-arrow" data-d="-1" aria-label="Previous home club">‹</button><button type="button" class="qt-crest" aria-label="Play as the home club" style="background:none;border:0;cursor:pointer"></button><button type="button" class="soc-arrow" data-d="1" aria-label="Next home club">›</button></div><span class="qt-name"></span><span class="qt-ovr"></span></div>
            <span class="vs">VS</span>
            <div class="qt" data-side="away"><div class="qt-row"><button type="button" class="soc-arrow" data-d="-1" aria-label="Previous away club">‹</button><button type="button" class="qt-crest" aria-label="Play as the away club" style="background:none;border:0;cursor:pointer"></button><button type="button" class="soc-arrow" data-d="1" aria-label="Next away club">›</button></div><span class="qt-name"></span><span class="qt-ovr"></span></div>
          </div>
          <span class="t-title">Play Now</span>
          <span class="t-sub" id="socHeroSub"></span>
          <div class="hero-actions" style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
            <button type="button" class="soc-cta" id="socKick">Kick off ›</button>
            <button type="button" class="soc-arrow" id="socRandom" title="Random match-up" aria-label="Random match-up" style="width:40px;height:40px">🎲</button>
            <button type="button" class="soc-btn" id="socOpts">Match settings</button>
          </div>
        </div>
        <button type="button" class="tile t-career" id="socCareer"><span class="t-icon">👟</span><span class="t-title">Player Career</span><span class="t-sub" id="socCareerSub"></span></button>
        <button type="button" class="tile t-online" id="socOnline"><span class="t-icon">⇄</span><span class="t-title">Online</span><span class="t-sub">Play a friend</span></button>
        <button type="button" class="tile t-season" id="socSeason"><span class="t-icon">🏆</span><span class="t-title">Season</span><span class="t-sub" id="socSeasonSub"></span></button>
        <button type="button" class="tile t-manager" id="socManager"><span class="t-icon">📋</span><span class="t-title">Manager Mode</span><span class="t-sub" id="socManagerSub"></span></button>
        <button type="button" class="tile t-draft" id="socDraft"><span class="t-icon">✦</span><span class="t-title">Draft</span><span class="t-sub" id="socDraftSub"></span></button>
        <button type="button" class="tile t-practice" id="socPractice"><span><span class="t-title">Practice</span><br><span class="t-sub">Free play, free kicks and penalties</span></span><span class="t-icon">◎</span></button>
        <button type="button" class="tile t-stats" id="socRecords"><span><span class="t-title">Records &amp; settings</span><br><span class="t-sub" id="socRecSub"></span></span><span class="t-icon">⚙</span></button>
      </div>
      <footer class="soc-foot"><span class="tip" id="socTip"></span><span class="grow"></span><button type="button" id="socControls">Controls</button></footer>
    </div>
    <div id="socPage" class="screen soc-screen" style="justify-content:center">
      <div class="soc-panel" id="socPanel"></div>
    </div>
    <div id="socTouch"></div>
    <div class="soc-toast" id="socToast"></div>`;
  while (root.firstElementChild) document.body.appendChild(root.firstElementChild);
  const $ = (s) => document.querySelector(s);
  const panel = $('#socPanel');

  // ---------- The live stadium behind the menus ----------
  function teamsFor(h, a, o = {}) {
    const kits = kitsFor(h, a);
    const hs = o.homeSquad || squadOf(h), as = o.awaySquad || squadOf(a);
    return [L.teamFor(h, hs, { kit: kits.home, gkKit: kits.homeGK, cpu: o.homeCpu ?? true, diff: o.diff, ...(o.home || {}) }),
      L.teamFor(a, as, { kit: kits.away, gkKit: kits.awayGK, cpu: o.awayCpu ?? true, diff: o.diff, ...(o.away || {}) })];
  }
  function startBg() {
    if (A.bg || A.runner) return;
    try {
      const h = CLUBS[prefs.home], a = CLUBS[prefs.away];
      const [H, Aw] = teamsFor(h, a);
      const m = new Match({ home: H, away: Aw, halfLen: 1200, seed: (Math.random() * 1e9) | 0, replays: false });
      m.begin();
      const view = new SoccerView({ renderer: ctx.renderer, envTex: ctx.envTex, lite: true, shadows: gfx() !== 'low', teams: [H, Aw], time: prefs.time === 'day' ? 'day' : 'night' });
      view.resize(innerWidth, innerHeight);
      view.setSpecial('hub', 1e9);
      const s = m.snap();
      A.bg = { m, view, acc: 0, prev: s, cur: s, key: `${h.id}-${a.id}-${prefs.time}` };
    } catch (e) { console.warn('soccer background', e); A.bg = null; }
  }
  function stopBg() {
    if (!A.bg) return;
    A.bg.view.dispose();
    A.bg = null;
  }
  let bgTimer = 0;
  function refreshBg() {
    clearTimeout(bgTimer);
    bgTimer = setTimeout(() => { if (!A.active || A.runner) return; const key = `${CLUBS[prefs.home].id}-${CLUBS[prefs.away].id}-${prefs.time}`; if (A.bg && A.bg.key === key) return; stopBg(); startBg(); }, 900);
  }
  function bgFrame(dt) {
    const B = A.bg;
    if (!B) return;
    B.acc += dt;
    let n = 0;
    while (B.acc >= STEP && n < 4) {
      B.m.step({});
      B.prev = B.cur; B.cur = B.m.snap();
      for (const e of B.m.drain()) B.view.onEvent(e);
      if (B.m.state === 'goal' || B.m.state === 'halftime' || B.m.state === 'fulltime') B.m.resume();
      if (B.m.state === 'over') { stopBg(); startBg(); return; }
      B.acc -= STEP; n++;
    }
    if (n >= 4) B.acc = 0;
    B.view.setSnap(B.prev, B.cur, Math.min(1, B.acc / STEP));
    B.view.frame(dt, { camMode: 'broadcast', hideMarkers: true, hype: 0.35 });
    B.view.render();
  }

  // ---------- Resolution: as sharp as the frame rate allows ----------
  function pixelRatio() {
    const cap = { low: 1, medium: 1.25, high: 1.75, ultra: 2 }[gfx()] || 1.5;
    return Math.max(0.5, Math.min(devicePixelRatio || 1, cap) * scale);
  }
  function applySize() {
    ctx.renderer.setPixelRatio(pixelRatio());
    ctx.renderer.setSize(innerWidth, innerHeight, false);
    ctx.renderer.shadowMap.enabled = gfx() !== 'low';
    if (A.runner) A.runner.view.resize(innerWidth, innerHeight);
    if (A.bg) A.bg.view.resize(innerWidth, innerHeight);
  }
  function adapt(rawDt) {
    avgDt = avgDt * 0.95 + Math.min(rawDt, 0.1) * 0.05;
    if (avgDt > 1 / 45) { slowT += rawDt; fastT = 0; } else if (avgDt < 1 / 58) { fastT += rawDt; slowT = 0; } else { slowT = 0; fastT = 0; }
    if (slowT > 1.5 && scale > 0.55) { scale = Math.max(0.55, scale - 0.1); slowT = 0; applySize(); }
    else if (fastT > 4 && scale < 1) { scale = Math.min(1, scale + 0.05); fastT = 0; applySize(); }
  }
  const onResize = () => { if (A.active) applySize(); };
  window.addEventListener('resize', onResize);

  // ---------- The home screen ----------
  function renderHub() {
    const h = CLUBS[prefs.home], a = CLUBS[prefs.away];
    document.querySelectorAll('#socHero .qt').forEach((el) => {
      const side = el.dataset.side, c = side === 'home' ? h : a;
      el.querySelector('.qt-crest').innerHTML = crest(c);
      el.querySelector('.qt-name').textContent = c.name;
      el.querySelector('.qt-ovr').innerHTML = `${prefs.side === side ? '✔ You · ' : ''}OVR ${c.ovr} · Div ${c.div}`;
      el.classList.toggle('mine', prefs.side === side);
    });
    $('#socHeroSub').textContent = `${h.stadium} · ${prefs.half} min halves · ${DIFFS[prefs.diff].label}${prefs.knockout ? ' · extra time & pens' : ''}`;
    const P = Pass.load(), lv = Pass.levelOf(P.xp);
    const who = ctx.user ? ctx.user() : null;
    $('#socProf').innerHTML = `${who ? `<span class="soc-chip">${esc(who)}</span> ` : ''}<span class="soc-chip">Level ${lv.level}</span> <span class="soc-chip">🪙 ${P.coins}</span>`;
    $('#socRecSub').textContent = recs.p ? `${recs.w}W ${recs.d}D ${recs.l}L · ${recs.gf} goals` : 'Half length, difficulty, cameras, controls';
    const sub = Modes.subtitles(A);
    $('#socCareerSub').textContent = sub.career;
    $('#socSeasonSub').textContent = sub.season;
    $('#socManagerSub').textContent = sub.manager;
    $('#socDraftSub').textContent = sub.draft;
    $('#socTip').textContent = TIPS[Math.floor(Math.random() * TIPS.length)];
  }
  function openHub() {
    cur = null;
    ctx.show('socMenu');
    renderHub();
    startBg(); refreshBg();
  }
  $('#socMenu [data-go=back]').addEventListener('click', () => { sfx.menu(); close(); ctx.back(); });
  document.querySelectorAll('#socHero .qt').forEach((el) => {
    const side = el.dataset.side;
    el.querySelectorAll('.soc-arrow').forEach((b) => b.addEventListener('click', () => {
      const k = side === 'home' ? 'home' : 'away', other = side === 'home' ? 'away' : 'home';
      let v = prefs[k];
      do v = (v + Number(b.dataset.d) + CLUBS.length) % CLUBS.length; while (v === prefs[other]);
      prefs[k] = v; persist(); sfx.menu(); renderHub(); refreshBg();
    }));
    el.querySelector('.qt-crest').addEventListener('click', () => { prefs.side = side; persist(); sfx.select(); renderHub(); });
  });
  $('#socRandom').addEventListener('click', () => {
    const h = Math.floor(Math.random() * CLUBS.length); let a = h;
    while (a === h) a = Math.floor(Math.random() * CLUBS.length);
    prefs.home = h; prefs.away = a; persist(); sfx.select(); renderHub(); refreshBg();
  });
  $('#socKick').addEventListener('click', () => { sfx.select(); quickMatch(); });
  $('#socOpts').addEventListener('click', () => { sfx.menu(); openSettings(openHub); });
  $('#socRecords').addEventListener('click', () => { sfx.menu(); openRecords(); });
  $('#socControls').addEventListener('click', () => { sfx.menu(); openControls(openHub); });
  $('#socPractice').addEventListener('click', () => { sfx.menu(); openPractice(); });
  $('#socCareer').addEventListener('click', () => { sfx.menu(); Modes.career(A); });
  $('#socSeason').addEventListener('click', () => { sfx.menu(); Modes.season(A); });
  $('#socManager').addEventListener('click', () => { sfx.menu(); Modes.manager(A); });
  $('#socDraft').addEventListener('click', () => { sfx.menu(); Modes.draft(A); });
  $('#socOnline').addEventListener('click', () => { sfx.menu(); Modes.online(A); });

  // ---------- Pages ----------
  // A page: a title, its content and a back button (Esc and B on a controller go back too)
  function page(title, html, back, wire) {
    cur = { back };
    panel.innerHTML = `<div class="soc-row" style="margin:0 0 8px;justify-content:space-between"><h2 style="margin:0">${esc(title)}</h2><button type="button" class="soc-btn" data-go="back">‹ Back</button></div>${html}`;
    panel.querySelector('[data-go=back]').addEventListener('click', () => { sfx.menu(); (back || openHub)(); });
    ctx.show('socPage');
    panel.scrollTop = 0;
    startBg();
    if (wire) wire(panel);
    const first = panel.querySelector('.soc-btn.primary, .soc-card, button:not([data-go])');
    if (first && ctx.usingPad && ctx.usingPad()) first.focus({ preventScroll: true });
    return panel;
  }
  const onKey = (e) => {
    if (!A.active || A.runner || capture) return;
    if (e.code === 'Escape' && cur) { e.preventDefault(); (cur.back || openHub)(); }
  };
  window.addEventListener('keydown', onKey);

  function toast(text, dur = 3) {
    const t = $('#socToast');
    t.textContent = text; t.classList.remove('show'); void t.offsetWidth; t.classList.add('show');
    clearTimeout(toast.to); toast.to = setTimeout(() => t.classList.remove('show'), dur * 1000);
  }

  // ---------- Settings ----------
  function seg(name, opts, cur) { return `<div class="soc-seg" data-seg="${name}">${opts.map(([v, l]) => `<button type="button" data-v="${v}" class="${String(v) === String(cur) ? 'on' : ''}">${esc(l)}</button>`).join('')}</div>`; }
  function openSettings(back) {
    const html = `
      <div class="soc-cols">
        <div><h3>Match</h3>
          <p class="hint">Half length (real minutes)</p>${seg('half', HALVES.map((v) => [v, `${v}`]), prefs.half)}
          <p class="hint" style="margin-top:12px">Difficulty</p>${seg('diff', DIFF_KEYS.map((k) => [k, DIFFS[k].label]), prefs.diff)}
          <p class="hint" style="margin-top:12px">Assists</p>${seg('assist', [[2, 'Easy'], [1, 'Assisted'], [0, 'Manual']], prefs.assist ?? 2)}
          <p class="hint soc-assist-note" style="margin-top:6px;font-size:12px;opacity:.8">${ASSIST_NOTE[prefs.assist ?? 2]}</p>
          <p class="hint" style="margin-top:12px">Play as</p>${seg('side', [['home', 'Home'], ['away', 'Away']], prefs.side)}
          <p class="hint" style="margin-top:12px">If it is level at full time</p>${seg('knockout', [[false, 'Draw'], [true, 'Extra time & penalties']], prefs.knockout)}
        </div>
        <div><h3>Presentation</h3>
          <p class="hint">Kick-off time</p>${seg('time', [['night', 'Night'], ['day', 'Day']], prefs.time)}
          <p class="hint" style="margin-top:12px">Camera</p>${seg('cam', [['broadcast', 'Broadcast'], ['tele', 'Tele'], ['end', 'Behind the play']], prefs.cam)}
          <p class="hint" style="margin-top:12px">Radar</p>${seg('radar', [[true, 'On'], [false, 'Off']], prefs.radar)}
          <p class="hint" style="margin-top:12px">Goal replays</p>${seg('replays', [[true, 'On'], [false, 'Off']], prefs.replays)}
        </div>
      </div>
      <div class="soc-row end"><button type="button" class="soc-btn" id="socCtl">Controls</button><button type="button" class="soc-btn primary" data-done>Done</button></div>`;
    page('Match settings', html, back, (el) => {
      el.querySelectorAll('[data-seg]').forEach((s) => s.querySelectorAll('button').forEach((b) => b.addEventListener('click', () => {
        const k = s.dataset.seg; let v = b.dataset.v;
        if (v === 'true') v = true; else if (v === 'false') v = false; else if (/^\d+$/.test(v)) v = Number(v);
        prefs[k] = v; persist(); sfx.menu();
        s.querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b));
        if (k === 'assist') { const n = el.querySelector('.soc-assist-note'); if (n) n.textContent = ASSIST_NOTE[v]; }
        if (k === 'time') refreshBg();
      })));
      el.querySelector('[data-done]').addEventListener('click', () => { sfx.menu(); (back || openHub)(); });
      el.querySelector('#socCtl').addEventListener('click', () => { sfx.menu(); openControls(() => openSettings(back)); });
    });
  }

  // ---------- Controls: keyboard and controller, with re-binding ----------
  let capture = null;
  function openControls(back) {
    const b = loadBindings();
    const rows = ACTIONS.map((a) => `<tr><td>${esc(ACTION_NAME[a])}</td><td><button type="button" class="soc-btn" data-key="${a}">${esc(keyName(b.keys[a]))}</button></td><td><button type="button" class="soc-btn" data-mouse="${a}">${esc(b.mouse[a] ? keyName(b.mouse[a]) : '—')}</button></td><td><button type="button" class="soc-btn" data-pad="${a}">${esc(PAD_NAME[b.pad[a]] ?? b.pad[a])}</button></td></tr>`).join('');
    page('Controls', `
      <p class="hint">Click a box, then press the new key or controller button. In the Mouse column, click any mouse button, scroll up or down, or press the scroll wheel in (Delete clears it). Move with WASD or the arrows (left stick on a controller). Esc / P pauses, C changes the camera.</p>
      <table class="soc-table"><tr><th>Action</th><th>Keyboard</th><th>Mouse</th><th>Controller</th></tr>${rows}</table>
      <p class="hint" style="margin-top:10px">Attack: hold pass or shoot for power · finesse + shoot curls it · jockey + shoot chips it · skill move + a direction beats a man.<br>
      Defence: hold pass to contain · lob is a standing tackle · shoot is a sliding tackle · finesse sends a team-mate to press · through brings the keeper out · switch changes player.</p>
      <div class="soc-row end"><button type="button" class="soc-btn" data-reset>Reset to default</button><button type="button" class="soc-btn primary" data-done>Done</button></div>`, back, (el) => {
      el.querySelectorAll('[data-key]').forEach((btn) => btn.addEventListener('click', () => {
        cancelCapture();
        btn.textContent = 'Press a key…';
        const c = capture = { kind: 'key', act: btn.dataset.key, done: () => openControls(back) };
        // a mouse press here goes in the Mouse box for this action
        c.stopMouse = captureMouse(btn, (code) => { if (capture === c) bindMouse(c, code); }, () => { if (capture === c) capture = null; btn.textContent = keyName(loadBindings().keys[c.act]); });
      }));
      el.querySelectorAll('[data-mouse]').forEach((btn) => btn.addEventListener('click', () => {
        cancelCapture();
        btn.textContent = 'Click or scroll…';
        const c = capture = { kind: 'mouse', act: btn.dataset.mouse, done: () => openControls(back) };
        c.stopMouse = captureMouse(btn, (code) => { if (capture === c) bindMouse(c, code); }, () => { if (capture === c) capture = null; const m = loadBindings().mouse[c.act]; btn.textContent = m ? keyName(m) : '—'; });
      }));
      el.querySelectorAll('[data-pad]').forEach((btn) => btn.addEventListener('click', () => {
        cancelCapture();
        btn.textContent = 'Press a button…';
        capture = { kind: 'pad', act: btn.dataset.pad, t: performance.now(), prev: padButtons(), done: () => openControls(back) };
      }));
      el.querySelector('[data-reset]').addEventListener('click', () => { saveBindings(defaultBindings()); sfx.menu(); openControls(back); });
      el.querySelector('[data-done]').addEventListener('click', () => { sfx.menu(); (back || openHub)(); });
    });
  }
  const padButtons = () => { const g = (navigator.getGamepads ? [...navigator.getGamepads()] : []).find((p) => p && p.connected); return g ? g.buttons.map((x) => x.pressed) : []; };
  // a box waiting for a key stops waiting (another box was clicked, or the page changed)
  function cancelCapture() {
    if (capture && capture.stopMouse) capture.stopMouse();
    capture = null;
  }
  // set a key or mouse button for an action; one already used elsewhere swaps, so no action is left without a control
  function bindKey(c, code) {
    if (c.stopMouse) c.stopMouse();
    capture = null;
    if (code !== 'Escape' && !/^Key[WASD]$|^Arrow/.test(code) && code !== 'KeyP' && code !== 'KeyC') {
      const b = loadBindings();
      const clash = ACTIONS.find((a) => a !== c.act && b.keys[a] === code);
      if (clash) b.keys[clash] = b.keys[c.act];
      b.keys[c.act] = code; saveBindings(b); sfx.select();
    } else if (code !== 'Escape') toast('That key moves, pauses or changes the camera. Pick another.');
    c.done();
  }
  function bindMouse(c, code) {
    if (c.stopMouse) c.stopMouse();
    capture = null;
    setMouse(loadBindings(), c.act, code); sfx.select();
    c.done();
  }
  window.addEventListener('keydown', (e) => {
    if (!capture || (capture.kind !== 'key' && capture.kind !== 'mouse')) return;
    e.preventDefault(); e.stopPropagation();
    if (capture.kind === 'mouse') {
      // the Mouse box takes only the mouse: Delete / Backspace clears it, Esc cancels
      const c = capture;
      if (e.code === 'Delete' || e.code === 'Backspace') bindMouse(c, '');
      else if (e.code === 'Escape') { cancelCapture(); c.done(); }
      return;
    }
    bindKey(capture, e.code);
  }, true);
  function pollCapture() {
    if (!capture || capture.kind !== 'pad') return;
    const now = padButtons();
    const i = now.findIndex((p, k) => p && !capture.prev[k]);
    capture.prev = now;
    if (i < 0 || i === 9 || i === 8 || (i >= 12 && i <= 15)) { if (performance.now() - capture.t > 8000) { const c = capture; capture = null; c.done(); } return; }
    const c = capture; capture = null;
    const b = loadBindings();
    const clash = ACTIONS.find((a) => a !== c.act && b.pad[a] === i);
    if (clash) b.pad[clash] = b.pad[c.act];
    b.pad[c.act] = i; saveBindings(b); sfx.select();
    c.done();
  }

  // ---------- Records ----------
  function openRecords() {
    const res = (r) => `<span class="soc-chip ${r.gf > r.ga ? 'win' : r.gf < r.ga ? 'loss' : 'draw'}">${r.gf}-${r.ga}</span>`;
    const recent = recs.recent.map((r) => `<tr><td>${res(r)}</td><td>${esc(r.vs)}</td><td>${esc(r.mode)}</td><td>${esc(r.date || '')}</td></tr>`).join('');
    page('Records & settings', `
      <div class="soc-cols">
        <div><h3>Your record</h3>
          <table class="soc-table"><tr><td>Played</td><td class="n">${recs.p}</td></tr><tr><td>Won</td><td class="n">${recs.w}</td></tr><tr><td>Drawn</td><td class="n">${recs.d}</td></tr><tr><td>Lost</td><td class="n">${recs.l}</td></tr>
          <tr><td>Goals for</td><td class="n">${recs.gf}</td></tr><tr><td>Goals against</td><td class="n">${recs.ga}</td></tr>
          <tr><td>Biggest win</td><td class="n">${recs.best ? `${recs.best.gf}-${recs.best.ga} v ${esc(recs.best.vs)}` : '—'}</td></tr></table>
        </div>
        <div><h3>Last matches</h3>${recent ? `<table class="soc-table">${recent}</table>` : '<p class="hint">No matches yet. Kick off!</p>'}</div>
      </div>
      <div class="soc-row end"><button type="button" class="soc-btn" data-ctl>Controls</button><button type="button" class="soc-btn primary" data-set>Match settings</button></div>`, openHub, (el) => {
      el.querySelector('[data-ctl]').addEventListener('click', () => { sfx.menu(); openControls(openRecords); });
      el.querySelector('[data-set]').addEventListener('click', () => { sfx.menu(); openSettings(openRecords); });
    });
  }
  // A finished match goes into the records and earns Power Pass XP; returns a line for the results
  function finished(info) {
    const { gf, ga, vs, mode } = info;
    recs.p++; recs.gf += gf; recs.ga += ga;
    if (gf > ga) recs.w++; else if (gf < ga) recs.l++; else recs.d++;
    if (gf > ga && (!recs.best || gf - ga > recs.best.gf - recs.best.ga)) recs.best = { gf, ga, vs };
    recs.recent = [{ gf, ga, vs, mode, date: new Date().toLocaleDateString() }, ...recs.recent].slice(0, 10);
    persist();
    if (info.noXp) return '';
    try {
      const won = info.won ?? gf > ga;
      const res = Pass.awardGame({ won, pts: Math.min(3, gf) * 20, mode: info.passMode || 'quick', big: 0, played: 1 });
      const up = res.after.level > res.before.level;
      return `+${res.xp} XP · +${res.coins + res.levelCoins} coins${up ? ` · LEVEL ${res.after.level}!` : ''}`;
    } catch { return ''; }
  }

  // ---------- Matches ----------
  // cfg: everything SoccerRunner takes. Resolves with { result, match, goals } when it is over, or null if it was quit.
  function play(cfg) {
    return new Promise((resolve) => {
      stopBg();
      if (ctx.music && ctx.music()) stopMusic();
      ctx.show(null);
      cur = null;
      let runner;
      const done = (val) => {
        if (A.runner !== runner) return;
        runner.dispose(); A.runner = null;
        if (ctx.music && ctx.music()) startMusic();
        resolve(val);
      };
      runner = new SoccerRunner({ renderer: ctx.renderer, envTex: ctx.envTex, lite: lite(), shadows: gfx() !== 'low', touchEl: $('#socTouch') }, {
        halfLen: prefs.half * 60, replays: prefs.replays, radar: prefs.radar, camMode: prefs.cam, time: prefs.time, assist: prefs.assist ?? 2,
        ...cfg,
        onEnd: (result, match) => done({ result, match, goals: runner.goalLog }),
        onQuit: () => done(null),
      });
      A.runner = runner;
      applySize();
      runner.start();
    });
  }
  async function quickMatch() {
    const h = CLUBS[prefs.home], a = CLUBS[prefs.away];
    const mySide = prefs.side === 'away' ? 1 : 0;
    const [H, Aw] = teamsFor(h, a, { homeCpu: mySide !== 0, awayCpu: mySide !== 1, diff: prefs.diff });
    const humans = { 0: mySide };
    // a second controller plays on the same side
    const pads = (navigator.getGamepads ? [...navigator.getGamepads()] : []).filter((g) => g && g.connected).length;
    const local = [0];
    if (pads >= 2) { humans[1] = mySide; local.push(1); }
    const out = await play({ home: H, away: Aw, humans, localSlots: local, knockout: prefs.knockout, title: 'Kick off' });
    if (out) {
      const sc = out.match.score, gf = sc[mySide], ga = sc[1 - mySide];
      const pens = out.result && out.result.pens;
      const won = pens ? out.result.winner === mySide : gf > ga;
      const line = finished({ gf, ga, vs: (mySide ? h : a).name, mode: 'Kick off', won, passMode: 'quick' });
      if (line) setTimeout(() => toast(line, 4), 400);
    }
    openHub();
  }
  // ---------- Practice ----------
  function openPractice() {
    const c = CLUBS[prefs.home];
    page('Practice', `
      <p class="hint">Practise with ${esc(c.name)} (change the club on the home screen). No clock: pause and quit when you are done.</p>
      <div class="soc-cards">
        <button type="button" class="soc-card" data-k="free"><span class="c-ovr">⚽</span><span class="c-name">Free practice</span><span class="c-club">Attack the goal against the keeper. The ball comes back after every chance.</span></button>
        <button type="button" class="soc-card" data-k="freekick"><span class="c-ovr">🎯</span><span class="c-name">Free kicks</span><span class="c-club">A wall, a keeper and a new spot every time. Aim with the stick, hold shoot for power.</span></button>
        <button type="button" class="soc-card" data-k="penalty"><span class="c-ovr">🥅</span><span class="c-name">Penalties</span><span class="c-club">Pick your corner, beat the keeper.</span></button>
      </div>`, openHub, (el) => el.querySelectorAll('[data-k]').forEach((b) => b.addEventListener('click', async () => {
      sfx.select();
      const other = CLUBS[(prefs.home + 4) % CLUBS.length];
      const [H, Aw] = teamsFor(c, other, { homeCpu: false, diff: 'pro' });
      await play({ home: H, away: Aw, humans: { 0: 0 }, localSlots: [0], practice: { kind: b.dataset.k }, title: 'Practice', quitText: 'End practice', quitWarn: 'Back to the practice menu.', replays: false, radar: false });
      openPractice();
    })));
  }

  // ---------- Open, close, the loop ----------
  function open() {
    initAudio();
    A.active = true;
    scale = 1;
    applySize();
    openHub();
  }
  function close() {
    A.active = false;
    clearTimeout(bgTimer);
    stopBg();
    if (A.runner) { A.runner.dispose(); A.runner = null; }
    cur = null;
    if (ctx.restore) ctx.restore();
  }
  function frame(dt, rawDt) {
    if (!A.active) return;
    pollCapture();
    if (A.runner) A.runner.frame(dt);
    else bgFrame(dt);
    adapt(rawDt ?? dt);
  }

  Object.assign(A, { open, close, frame, openHub, page, play, toast, finished, teamsFor, crest, openSettings, openControls, persist, capturing: () => !!capture, user: ctx.user || (() => null), token: ctx.token || (() => null) });
  return A;
}
