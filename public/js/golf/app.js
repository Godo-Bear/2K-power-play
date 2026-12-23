// The golf side of 2K Power Play: its home screen (the same layout as the other sports), Play Now, settings, controls,
// records and your golfer's look, the modes (career on the tours, the majors, the Apex League, challenges, practice and
// online), and a live flyover of a hole behind the menus. main.js opens it from the sport picker and hands it the renderer.
import { COURSES, courseById, coursePar, getHole, THEMES, lookOf } from './sim/course.js';
import { GolfView } from './view.js';
import { GolfRunner } from './runner.js';
import { esc } from './hud.js';
import { toParText } from './sim/round.js';
import { opponents, makeOutfit, SKINS, HAIRS, SHIRTS, PANTS, COUNTRIES, flagOf } from './golfers.js';
import * as Modes from './modes.js';
import { controlsTable } from './controls.js';
import { openOnline } from './online.js';
import { PuttRunner } from './putt/runner.js';
import { HOLES as PUTT_HOLES, THEMES as PUTT_THEMES, PARK_PAR } from './putt/course.js';
import { sfx, startMusic, stopMusic, initAudio } from '../audio.js';
import * as Pass from '../pass.js';

const PREFS_KEY = 'pph-golf';
const TIPS = [
  'Press Space to start the swing, again at the top for power, and once more in the strike window.',
  'Q and E shape the shot: a draw curves left, a fade curves right.',
  'Z and X change the spin: backspin stops the ball on the green, low spin runs it out.',
  'On the green, the grid shows the slope: the dots drift downhill.',
  'Press V to look at the landing area, or from behind the hole on the green.',
  'Tab shows the scorecard. Esc pauses.',
  'The wind arrow shows where it blows from your view. Aim off for a crosswind.',
  'From the rough and bunkers the ball flies shorter: take more club.',
  'Short of the green? Take a wedge with less power and land it on the front.',
];
export const HOLES_OPTS = [['18', '18 holes'], ['front', 'Front 9'], ['back', 'Back 9'], ['3', '3 holes']];
export const load = (k, def) => { try { const v = JSON.parse(localStorage.getItem(k) || 'null'); return v ?? def; } catch { return def; } };
export const save = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* storage full or blocked */ } };

export function holesFor(opt, seed = Math.random()) {
  if (opt === 'front') return [...Array(9).keys()];
  if (opt === 'back') return [...Array(9).keys()].map((i) => i + 9);
  if (opt === '3') { const s = Math.floor(seed * 16); return [s, s + 1, s + 2]; }
  if (opt === '1') return [Math.floor(seed * 18)];
  return [...Array(18).keys()];
}
export const crestOf = (c) => `<span class="g-crest" style="--c:${THEMES[c.theme].colors.fairway || '#3a8f3a'}">${c.crest}</span>`;

export function createGolf(ctx) {
  const stored = load(PREFS_KEY, {}) || {};
  const prefs = {
    course: 0, holes: '18', opp: 1, format: 'stroke', assist: 'full', diff: 'amateur', swing: 'hold', camStyle: 'follow', wind: 1, stimp: 11.5, gallery: true, day: 0,
    ...(stored.prefs || {}),
  };
  const defMe = { name: 'You', country: 'USA', look: { skin: '#e0ac69', hair: '#2b1b10', hairStyle: 3, beard: 0, height: 1.82 }, outfit: { shirt: '#1f6fd1', pants: '#2b2f38', trim: '#ffffff', pattern: 0, patternColor: '#ffffff', shoe: '#f4f4f4', sole: '#e6e6e6', belt: '#111111', sock: '#f0f0f0' } };
  const me = { ...defMe, ...(stored.me || {}), look: { ...defMe.look, ...((stored.me || {}).look || {}) }, outfit: { ...defMe.outfit, ...((stored.me || {}).outfit || {}) } };
  const recs = { rounds: 0, holes: 0, best: null, best9: null, aces: 0, eagles: 0, birdies: 0, longest: 0, wins: 0, recent: [], ...(stored.rec || {}) };
  const persist = () => save(PREFS_KEY, { prefs, me, rec: recs });

  const A = { active: false, runner: null, bg: null, prefs, recs, me, renderer: ctx.renderer };
  let scale = 1, slowT = 0, fastT = 0, avgDt = 1 / 60;
  let cur = null;
  const gfx = () => (ctx.gfx ? ctx.gfx() : 'high');
  const lite = () => ['low', 'medium'].includes(gfx()) || matchMedia('(pointer: coarse)').matches;

  // ---------- Screens ----------
  const root = document.createElement('div');
  root.innerHTML = `
    <div id="golfMenu" class="screen soc-screen g-screen">
      <header class="soc-top">
        <button type="button" class="sp-back" data-go="back" aria-label="Back to choosing a sport" title="All sports">‹</button>
        <div class="logo mini" role="img" aria-label="2K Power Play"><img class="logo-mark" src="icons/logo.svg" alt="" width="240" height="240" draggable="false"><div class="logo-word"><span>2K</span><b>POWER PLAY</b></div></div><span class="soc-badge g-badge">GOLF</span>
        <span class="grow" style="flex:1"></span>
        <span class="soc-prof" id="golfProf"></span>
      </header>
      <div class="soc-grid g-grid">
        <div class="tile hero" id="golfHero">
          <span class="t-badge">Tee off</span>
          <div class="g-qc">
            <button type="button" class="soc-arrow" data-d="-1" aria-label="Previous course">‹</button>
            <div class="g-qcc"><span id="golfCrest"></span><span class="g-qcn" id="golfCourse"></span><span class="g-qcp" id="golfPlace"></span></div>
            <button type="button" class="soc-arrow" data-d="1" aria-label="Next course">›</button>
          </div>
          <span class="t-title">Play Now</span>
          <span class="t-sub" id="golfHeroSub"></span>
          <div class="hero-actions" style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
            <button type="button" class="soc-cta" id="golfGo">Tee off ›</button>
            <button type="button" class="soc-btn" id="golfOpts">Round settings</button>
          </div>
        </div>
        <button type="button" class="tile t-career" id="golfCareer"><span class="t-icon">🏌</span><span class="t-title">Pro Career</span><span class="t-sub" id="golfCareerSub"></span></button>
        <button type="button" class="tile t-putt" id="golfPutt"><span class="t-icon">🌀</span><span class="t-title">Putt Park</span><span class="t-sub" id="golfPuttSub"></span></button>
        <button type="button" class="tile t-online" id="golfOnline"><span class="t-icon">⇄</span><span class="t-title">Online</span><span class="t-sub">Play a round with friends</span></button>
        <button type="button" class="tile t-season" id="golfMajors"><span class="t-icon">🏆</span><span class="t-title">The Majors</span><span class="t-sub" id="golfMajorsSub"></span></button>
        <button type="button" class="tile t-manager" id="golfApex"><span class="t-icon">◆</span><span class="t-title">Apex League</span><span class="t-sub" id="golfApexSub"></span></button>
        <button type="button" class="tile t-draft" id="golfChal"><span class="t-icon">🎯</span><span class="t-title">Challenges</span><span class="t-sub" id="golfChalSub"></span></button>
        <button type="button" class="tile t-practice" id="golfPractice"><span><span class="t-title">Practice</span><br><span class="t-sub">Any hole, as many balls as you like</span></span><span class="t-icon">⛳</span></button>
        <button type="button" class="tile t-stats" id="golfRecords"><span><span class="t-title">Records &amp; settings</span><br><span class="t-sub" id="golfRecSub"></span></span><span class="t-icon">⚙</span></button>
      </div>
      <footer class="soc-foot"><span class="tip" id="golfTip"></span><span class="grow"></span><button type="button" id="golfLook">Your golfer</button><button type="button" id="golfControls">Controls</button></footer>
    </div>
    <div id="golfPage" class="screen soc-screen g-screen" style="justify-content:center">
      <div class="soc-panel g-panel" id="golfPanel"></div>
    </div>
    <div class="soc-toast" id="golfToast"></div>`;
  while (root.firstElementChild) document.body.appendChild(root.firstElementChild);
  const $ = (s) => document.querySelector(s);
  const panel = $('#golfPanel');

  // ---------- The flyover behind the menus ----------
  function startBg() {
    if (A.bg || A.runner) return;
    try {
      const course = COURSES[prefs.course];
      const n = Math.floor(Math.random() * 18);
      const H = getHole(course, n).build();
      const view = new GolfView({ renderer: ctx.renderer, envTex: ctx.envTex, lite: true, shadows: gfx() !== 'low' });
      view.resize(innerWidth, innerHeight);
      view.loadHole(H, { pin: H.pins[0], wind: { x: 1.5, z: -1, speed: 1.8 }, gallery: 0.5 });
      view.setBall(0, -100, 0, false);
      A.bg = { view, H, t: 0, key: course.id, len: H.length };
    } catch (e) { console.warn('golf background', e); A.bg = null; }
  }
  function stopBg() { if (!A.bg) return; A.bg.view.dispose(); A.bg = null; }
  let bgTimer = 0;
  function refreshBg() {
    clearTimeout(bgTimer);
    bgTimer = setTimeout(() => { if (!A.active || A.runner) return; if (A.bg && A.bg.key === COURSES[prefs.course].id) return; stopBg(); startBg(); }, 700);
  }
  function bgFrame(dt) {
    const B = A.bg;
    if (!B) return;
    B.t += dt;
    const dur = 26 + B.len / 18;
    const u = (B.t % dur) / dur;
    const H = B.H, g = H.green;
    // a slow glide down the hole toward the green, high up, then round again from the tee
    const s = Math.min(B.len - 40, u * B.len * 0.9);
    const p = H.pointAt(s, 18 * Math.sin(u * Math.PI));
    const cam = B.view.camera;
    const y = H.height(p.x, p.z) + 26 - u * 10;
    cam.position.set(p.x, y, p.z);
    cam.lookAt(g.x, H.height(g.x, g.z) + 2, g.z);
    if (cam.fov !== 50) { cam.fov = 50; cam.updateProjectionMatrix(); }
    B.view.update(dt, cam.position);
    B.view.render();
  }

  // ---------- Resolution ----------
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
  window.addEventListener('resize', () => { if (A.active) applySize(); });

  // ---------- The home screen ----------
  function renderHub() {
    const c = COURSES[prefs.course];
    $('#golfCrest').innerHTML = crestOf(c);
    $('#golfCourse').textContent = c.name;
    $('#golfPlace').textContent = `${c.place} · ${lookOf(c).label} · Par ${coursePar(c)}`;
    const holes = HOLES_OPTS.find((h) => h[0] === prefs.holes)[1];
    $('#golfHeroSub').textContent = `${holes} · ${prefs.opp ? `with ${prefs.opp} tour pro${prefs.opp > 1 ? 's' : ''}` : 'on your own'} · ${prefs.format === 'match' && prefs.opp === 1 ? 'Match play' : 'Stroke play'} · ${prefs.diff[0].toUpperCase() + prefs.diff.slice(1)}`;
    const P = Pass.load(), lv = Pass.levelOf(P.xp);
    const who = ctx.user ? ctx.user() : null;
    $('#golfProf').innerHTML = `${who ? `<span class="soc-chip">${esc(who)}</span> ` : ''}<span class="soc-chip">Level ${lv.level}</span> <span class="soc-chip">🪙 ${P.coins}</span>`;
    $('#golfRecSub').textContent = recs.rounds ? `${recs.rounds} rounds · best ${recs.best ? toParText(recs.best.toPar) : '—'} · ${recs.birdies} birdies` : 'Assists, difficulty, wind, green speed';
    const sub = Modes.subtitles(A);
    $('#golfCareerSub').textContent = sub.career;
    $('#golfMajorsSub').textContent = sub.majors;
    $('#golfApexSub').textContent = sub.apex;
    $('#golfChalSub').textContent = sub.chal;
    const pr = recs.putt || {};
    $('#golfPuttSub').textContent = pr.best ? `Best ${toParText(pr.best.toPar)} · ${pr.aces || 0} holes in one` : 'Crazy golf: loops, jumps, a windmill';
    $('#golfTip').textContent = TIPS[Math.floor(Math.random() * TIPS.length)];
  }
  function openHub() {
    cur = null;
    ctx.show('golfMenu');
    renderHub();
    startBg(); refreshBg();
  }
  $('#golfMenu [data-go=back]').addEventListener('click', () => { sfx.menu(); close(); ctx.back(); });
  $('#golfHero').querySelectorAll('.soc-arrow').forEach((b) => b.addEventListener('click', () => {
    prefs.course = (prefs.course + Number(b.dataset.d) + COURSES.length) % COURSES.length;
    persist(); sfx.menu(); renderHub(); refreshBg();
  }));
  $('#golfGo').addEventListener('click', () => { sfx.select(); quickRound(); });
  $('#golfOpts').addEventListener('click', () => { sfx.menu(); openSettings(openHub); });
  $('#golfRecords').addEventListener('click', () => { sfx.menu(); openRecords(); });
  $('#golfControls').addEventListener('click', () => { sfx.menu(); openControls(openHub); });
  $('#golfLook').addEventListener('click', () => { sfx.menu(); openLook(openHub); });
  $('#golfPractice').addEventListener('click', () => { sfx.menu(); Modes.practice(A); });
  $('#golfCareer').addEventListener('click', () => { sfx.menu(); Modes.career(A); });
  $('#golfMajors').addEventListener('click', () => { sfx.menu(); Modes.majors(A); });
  $('#golfApex').addEventListener('click', () => { sfx.menu(); Modes.apex(A); });
  $('#golfChal').addEventListener('click', () => { sfx.menu(); Modes.challenges(A); });
  $('#golfOnline').addEventListener('click', () => { sfx.menu(); Modes.online(A); });
  $('#golfPutt').addEventListener('click', () => { sfx.menu(); openPutt(); });

  // ---------- Pages ----------
  function page(title, html, back, wire) {
    cur = { back };
    panel.innerHTML = `<div class="soc-row" style="margin:0 0 8px;justify-content:space-between"><h2 style="margin:0">${esc(title)}</h2><button type="button" class="soc-btn" data-go="back">‹ Back</button></div>${html}`;
    panel.querySelector('[data-go=back]').addEventListener('click', () => { sfx.menu(); (back || openHub)(); });
    ctx.show('golfPage');
    panel.scrollTop = 0;
    startBg();
    if (wire) wire(panel);
    const first = panel.querySelector('.soc-btn.primary, .soc-card, button:not([data-go])');
    if (first && ctx.usingPad && ctx.usingPad()) first.focus({ preventScroll: true });
    return panel;
  }
  window.addEventListener('keydown', (e) => {
    if (!A.active || A.runner || (ctlTable && ctlTable.capturing())) return;
    if (e.code === 'Escape' && cur) { e.preventDefault(); (cur.back || openHub)(); }
  });
  function toast(text, dur = 3) {
    const t = $('#golfToast');
    t.textContent = text; t.classList.remove('show'); void t.offsetWidth; t.classList.add('show');
    clearTimeout(toast.to); toast.to = setTimeout(() => t.classList.remove('show'), dur * 1000);
  }
  function seg(name, opts, curV) { return `<div class="soc-seg" data-seg="${name}">${opts.map(([v, l]) => `<button type="button" data-v="${v}" class="${String(v) === String(curV) ? 'on' : ''}">${esc(l)}</button>`).join('')}</div>`; }
  // wire the segmented controls on a page to an object
  function wireSegs(el, obj, after) {
    el.querySelectorAll('[data-seg]').forEach((s) => s.querySelectorAll('button').forEach((b) => b.addEventListener('click', () => {
      const k = s.dataset.seg; let v = b.dataset.v;
      if (v === 'true') v = true; else if (v === 'false') v = false; else if (/^-?\d+(\.\d+)?$/.test(v)) v = Number(v);
      obj[k] = v; persist(); sfx.menu();
      s.querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b));
      if (after) after(k, v);
    })));
  }

  // ---------- Settings ----------
  function openSettings(back) {
    const html = `
      <div class="soc-cols">
        <div><h3>The round</h3>
          <p class="hint">Holes</p>${seg('holes', HOLES_OPTS, prefs.holes)}
          <p class="hint" style="margin-top:12px">Playing partners (tour pros)</p>${seg('opp', [[0, 'None'], [1, '1'], [2, '2'], [3, '3']], prefs.opp)}
          <p class="hint" style="margin-top:12px">Format (match play needs one partner)</p>${seg('format', [['stroke', 'Stroke play'], ['match', 'Match play']], prefs.format)}
          <p class="hint" style="margin-top:12px">Pin positions</p>${seg('day', [[0, 'Thursday'], [1, 'Friday'], [2, 'Saturday'], [3, 'Sunday']], prefs.day)}
        </div>
        <div><h3>Difficulty</h3>
          <p class="hint">Swing</p>${seg('swing', [['hold', 'Hold & let go (easy)'], ['classic', 'Classic 3-press']], prefs.swing || 'hold')}
          <p class="hint" style="margin-top:12px">Skill level</p>${seg('diff', [['amateur', 'Amateur'], ['pro', 'Pro'], ['legend', 'Legend']], prefs.diff)}
          <p class="hint" style="margin-top:12px">Assists</p>${seg('assist', [['full', 'Full (aim + arc)'], ['partial', 'Partial'], ['pro', 'None']], prefs.assist)}
          <p class="hint" style="margin-top:12px">Wind</p>${seg('wind', [[0, 'Calm'], [0.6, 'Light'], [1, 'Normal'], [1.5, 'Strong']], prefs.wind)}
          <p class="hint" style="margin-top:12px">Green speed</p>${seg('stimp', [[10, 'Slow'], [11.5, 'Tour'], [13, 'Major']], prefs.stimp)}
          <p class="hint" style="margin-top:12px">Spectators</p>${seg('gallery', [[true, 'On'], [false, 'Off']], prefs.gallery)}
          <p class="hint" style="margin-top:12px">Shot camera</p>${seg('camStyle', [['follow', 'Follow the ball'], ['tv', 'TV (waits at the landing)']], prefs.camStyle || 'follow')}
        </div>
      </div>
      <div class="soc-row end"><button type="button" class="soc-btn" id="gCtl">Controls</button><button type="button" class="soc-btn primary" data-done>Done</button></div>`;
    page('Round settings', html, back, (el) => {
      wireSegs(el, prefs);
      el.querySelector('[data-done]').addEventListener('click', () => { sfx.menu(); (back || openHub)(); });
      el.querySelector('#gCtl').addEventListener('click', () => { sfx.menu(); openControls(() => openSettings(back)); });
    });
  }
  let ctlTable = null;
  function openControls(back) {
    page('Controls', `<div class="g-ctlwrap"></div>
      <h3 style="margin-top:14px">Touch</h3><p class="hint">Drag to aim and tap ‹ › to change club. Hold SWING and let go at the gold line (with the classic meter: tap SWING three times — start, power, strike).</p>
      <div class="soc-row end"><button type="button" class="soc-btn primary" data-done>Done</button></div>`, () => { if (ctlTable) { ctlTable.dispose(); ctlTable = null; } (back || openHub)(); }, (el) => {
      if (ctlTable) ctlTable.dispose();
      ctlTable = controlsTable(el.querySelector('.g-ctlwrap'));
      el.querySelector('[data-done]').addEventListener('click', () => { sfx.menu(); if (ctlTable) { ctlTable.dispose(); ctlTable = null; } (back || openHub)(); });
    });
  }
  // your golfer: name, country, looks and clothes
  function openLook(back, target = me, onSave = null) {
    const sw = (k, list, curV, obj) => `<div class="g-sw" data-k="${k}" data-o="${obj}">${list.map((c) => `<button type="button" style="background:${c}" data-v="${c}" class="${c === curV ? 'on' : ''}" aria-label="${c}"></button>`).join('')}</div>`;
    page('Your golfer', `
      <div class="soc-cols">
        <div><h3>Player</h3>
          <p class="hint">Name</p><input class="g-input" id="gName" maxlength="16" value="${esc(target.name)}">
          <p class="hint" style="margin-top:10px">Country</p><select class="g-input" id="gCountry">${COUNTRIES.map((c) => `<option value="${c.code}"${c.code === target.country ? ' selected' : ''}>${c.flag} ${c.code}</option>`).join('')}</select>
          <p class="hint" style="margin-top:10px">Skin</p>${sw('skin', SKINS, target.look.skin, 'look')}
          <p class="hint" style="margin-top:10px">Hair colour</p>${sw('hair', HAIRS, target.look.hair, 'look')}
          <p class="hint" style="margin-top:10px">Hair style</p>${seg('hairStyle', [[0, 'Bald'], [1, 'Buzz'], [2, 'Short'], [3, 'Crop'], [5, 'Wavy'], [8, 'Long'], [11, 'Curly']], target.look.hairStyle)}
          <p class="hint" style="margin-top:10px">Beard</p>${seg('beard', [[0, 'None'], [1, 'Stubble'], [2, 'Full']], target.look.beard)}
        </div>
        <div><h3>Clothes</h3>
          <p class="hint">Shirt</p>${sw('shirt', SHIRTS, target.outfit.shirt, 'outfit')}
          <p class="hint" style="margin-top:10px">Trousers</p>${sw('pants', PANTS, target.outfit.pants, 'outfit')}
          <p class="hint" style="margin-top:10px">Collar and trim</p>${sw('trim', ['#ffffff', '#111111', '#f2c230', '#14213d', '#d33a3a', '#2a9d8f', '#1f6fd1'], target.outfit.trim, 'outfit')}
          <p class="hint" style="margin-top:10px">Shoes</p>${sw('shoe', ['#f4f4f4', '#111111', '#6b4a2b', '#14213d', '#d33a3a'], target.outfit.shoe, 'outfit')}
          <p class="hint" style="margin-top:10px">Shirt pattern</p>${seg('pattern', [[0, 'Plain'], [1, 'Stripes'], [2, 'Hoops'], [3, 'Sash'], [4, 'Halves']], target.outfit.pattern || 0)}
          <div class="soc-row" style="margin-top:12px"><button type="button" class="soc-btn" id="gRand">🎲 Random outfit</button></div>
        </div>
      </div>
      <div class="soc-row end"><button type="button" class="soc-btn primary" data-done>Save</button></div>`, back, (el) => {
      el.querySelectorAll('.g-sw').forEach((s) => s.querySelectorAll('button').forEach((b) => b.addEventListener('click', () => {
        target[s.dataset.o][s.dataset.k] = b.dataset.v; sfx.menu();
        s.querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b));
      })));
      el.querySelectorAll('[data-seg]').forEach((s) => s.querySelectorAll('button').forEach((b) => b.addEventListener('click', () => {
        const k = s.dataset.seg, v = Number(b.dataset.v);
        if (k === 'pattern') target.outfit.pattern = v; else target.look[k] = v;
        sfx.menu(); s.querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b));
      })));
      el.querySelector('#gRand').addEventListener('click', () => { Object.assign(target.outfit, makeOutfit(Math.random)); sfx.select(); openLook(back, target, onSave); });
      el.querySelector('[data-done]').addEventListener('click', () => {
        target.name = (el.querySelector('#gName').value || '').trim().slice(0, 16) || 'You';
        target.country = el.querySelector('#gCountry').value;
        target.flag = flagOf(target.country);
        if (onSave) onSave(target); else persist();
        sfx.select(); (back || openHub)();
      });
    });
  }

  // ---------- Records ----------
  function openRecords() {
    const recent = recs.recent.map((r) => `<tr><td><b class="${r.toPar < 0 ? 'g-under' : r.toPar > 0 ? 'g-over' : ''}">${toParText(r.toPar)}</b></td><td>${esc(r.course)}</td><td>${r.holes} holes</td><td>${esc(r.mode)}</td><td>${esc(r.date || '')}</td></tr>`).join('');
    page('Records & settings', `
      <div class="soc-cols">
        <div><h3>Your records</h3>
          <table class="soc-table"><tr><td>Rounds played</td><td class="n">${recs.rounds}</td></tr><tr><td>Holes played</td><td class="n">${recs.holes}</td></tr>
          <tr><td>Best 18</td><td class="n">${recs.best ? `${toParText(recs.best.toPar)} (${recs.best.strokes}) · ${esc(recs.best.course)}` : '—'}</td></tr>
          <tr><td>Best 9</td><td class="n">${recs.best9 ? `${toParText(recs.best9.toPar)} · ${esc(recs.best9.course)}` : '—'}</td></tr>
          <tr><td>Holes in one</td><td class="n">${recs.aces}</td></tr><tr><td>Eagles</td><td class="n">${recs.eagles}</td></tr><tr><td>Birdies</td><td class="n">${recs.birdies}</td></tr>
          <tr><td>Longest drive</td><td class="n">${recs.longest ? `${recs.longest} yds` : '—'}</td></tr><tr><td>Wins</td><td class="n">${recs.wins}</td></tr></table>
        </div>
        <div><h3>Last rounds</h3>${recent ? `<table class="soc-table">${recent}</table>` : '<p class="hint">No rounds yet. Tee off!</p>'}</div>
      </div>
      <div class="soc-row end"><button type="button" class="soc-btn" data-look>Your golfer</button><button type="button" class="soc-btn" data-ctl>Controls</button><button type="button" class="soc-btn primary" data-set>Round settings</button></div>`, openHub, (el) => {
      el.querySelector('[data-ctl]').addEventListener('click', () => { sfx.menu(); openControls(openRecords); });
      el.querySelector('[data-set]').addEventListener('click', () => { sfx.menu(); openSettings(openRecords); });
      el.querySelector('[data-look]').addEventListener('click', () => { sfx.menu(); openLook(openRecords); });
    });
  }
  // a finished round goes into the records and earns Power Pass XP; returns a line for a toast
  function finished(info) {
    const { player: p, course, mode, won } = info;
    const holes = p.card.filter(Boolean).length;
    if (!holes) return '';
    recs.rounds++; recs.holes += holes;
    for (const c of p.card) {
      if (!c) continue;
      const d = c.strokes - c.par;
      if (c.strokes === 1) recs.aces++;
      if (d <= -2) recs.eagles++; else if (d === -1) recs.birdies++;
    }
    const drives = (p.stats && p.stats.drives) || [];
    for (const d of drives) recs.longest = Math.max(recs.longest, Math.round(d));
    if (holes === 18 && (!recs.best || p.toPar < recs.best.toPar)) recs.best = { toPar: p.toPar, strokes: p.total, course: course.name };
    if (holes === 9 && (!recs.best9 || p.toPar < recs.best9.toPar)) recs.best9 = { toPar: p.toPar, course: course.name };
    if (won) recs.wins++;
    recs.recent = [{ toPar: p.toPar, course: course.name, holes, mode, date: new Date().toLocaleDateString() }, ...recs.recent].slice(0, 10);
    persist();
    if (info.noXp) return '';
    try {
      const pts = Math.max(0, Math.round(holes * 3 - p.toPar * 8));
      const res = Pass.awardGame({ won: !!won, pts, mode: info.passMode || 'quick', big: 0, played: Math.min(1, holes / 9), extraCoins: info.extraCoins || 0 });
      const up = res.after.level > res.before.level;
      return `+${res.xp} XP · +${res.coins + res.levelCoins} coins${up ? ` · LEVEL ${res.after.level}!` : ''}`;
    } catch { return ''; }
  }

  // ---------- Rounds ----------
  const QUICK_ATTR = { pow: 84, acc: 83, ctl: 82, sht: 82, put: 83, rec: 80, men: 80 };
  function humanPlayer(o = {}) {
    const m = o.me || me;
    return { id: o.id || 'me', name: m.name || 'You', flag: m.flag || flagOf(m.country), human: true, attr: o.attr || QUICK_ATTR, look: { first: m.name, last: '', ...m.look }, outfit: m.outfit };
  }
  const proPlayer = (g) => ({ id: g.id, name: g.name, flag: g.flag, human: false, attr: g.attr, look: g.look, outfit: g.outfit });
  // cfg: everything GolfRunner takes. Resolves with { result, Rd } when it is over, or null if it was quit.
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
      runner = new GolfRunner({ renderer: ctx.renderer, envTex: ctx.envTex, lite: lite(), shadows: gfx() !== 'low' }, {
        assist: prefs.assist, diff: prefs.diff, swing: prefs.swing || 'hold', camStyle: prefs.camStyle || 'follow', windScale: prefs.wind, stimp: prefs.stimp, gallery: prefs.gallery ? 1 : 0, day: prefs.day,
        ...cfg,
        onEnd: (result, Rd) => done({ result, Rd }),
        onQuit: (Rd) => done(cfg.keepOnQuit ? { quit: true, Rd } : null),
      });
      A.runner = runner;
      applySize();
      runner.start();
    });
  }
  async function quickRound() {
    const course = COURSES[prefs.course];
    const seed = (Math.random() * 1e9) | 0;
    const pros = opponents(prefs.opp, 84, seed).map(proPlayer);
    const players = [humanPlayer(), ...pros];
    const match = prefs.format === 'match' && prefs.opp === 1;
    const out = await play({ course, holes: holesFor(prefs.holes, Math.random()), players, seed, format: match ? 'match' : 'stroke', title: course.name });
    if (out) {
      const meP = out.Rd.players.find((p) => p.human);
      let won;
      if (match) won = !!(out.result.match && out.result.match.up > 0);
      else won = players.length > 1 ? out.Rd.players.every((p) => p === meP || p.total > meP.total) : meP.toPar < 0;
      const line = finished({ player: meP, course, mode: match ? 'Match play' : 'Stroke play', won, passMode: 'quick' });
      if (line) setTimeout(() => toast(line, 4), 400);
    }
    openHub();
  }

  // ---------- Putt Park ----------
  const ZONES = [['all', 'All 9 holes', [0, 1, 2, 3, 4, 5, 6, 7, 8]], ['garden', 'The Garden · 1–3', [0, 1, 2]], ['canyon', 'The Canyon · 4–6', [3, 4, 5]], ['neon', 'Neon Nights · 7–9', [6, 7, 8]]];
  function puttPrefs() {
    if (!prefs.putt) prefs.putt = { players: 1, names: [me.name || 'You', 'Player 2', 'Player 3', 'Player 4'], assist: 'full' };
    return prefs.putt;
  }
  function openPutt() {
    const pp = puttPrefs(), pr = recs.putt || {};
    const names = () => `<div class="pp-names">${[...Array(pp.players).keys()].map((i) => `<input class="g-input" data-n="${i}" maxlength="14" value="${esc(pp.names[i] || `Player ${i + 1}`)}" aria-label="Player ${i + 1} name">`).join('')}</div>`;
    const html = `
      <p class="hint" style="margin-top:-4px">Nine crazy-golf holes in three gardens: bank shots, a windmill, flower bumpers, a jump over the river, a loop, a volcano, glowing tubes, sliding blocks and the funnel. Par ${PARK_PAR}.</p>
      <div class="soc-cols">
        <div><h3>Play</h3>
          <div class="soc-row" style="flex-wrap:wrap;gap:8px">${ZONES.map(([id, label], i) => `<button type="button" class="soc-btn${i === 0 ? ' primary' : ''}" data-zone="${id}">${esc(label)}</button>`).join('')}</div>
          <h3 style="margin-top:16px">Practice a hole</h3>
          <div class="pp-holes">${PUTT_HOLES.map((h, i) => `<button type="button" class="pp-hcard" data-theme="${h.theme}" data-hole="${i}"><b>${i + 1}. ${esc(h.name)}</b><small>Par ${h.par} · ${esc(PUTT_THEMES[h.theme].label)}</small></button>`).join('')}</div>
        </div>
        <div><h3>Players</h3>
          <p class="hint">Take turns on one screen: each player finishes the hole, then the next goes.</p>
          ${seg('players', [[1, '1'], [2, '2'], [3, '3'], [4, '4']], pp.players)}
          <div class="pp-nwrap">${names()}</div>
          <p class="hint" style="margin-top:12px">Help</p>${seg('assist', [['full', 'Full: the path and the strength'], ['partial', 'Aim line'], ['none', 'None']], pp.assist)}
          <h3 style="margin-top:14px">Your Putt Park records</h3>
          <table class="soc-table"><tr><td>Best 9 holes</td><td class="n">${pr.best ? `${toParText(pr.best.toPar)} (${pr.best.strokes})` : '—'}</td></tr><tr><td>Holes in one</td><td class="n">${pr.aces || 0}</td></tr><tr><td>Rounds</td><td class="n">${pr.rounds || 0}</td></tr></table>
        </div>
      </div>
      <div class="soc-row end"><button type="button" class="soc-btn" data-ctl>Controls</button></div>`;
    page('Putt Park', html, openHub, (el) => {
      const saveNames = () => el.querySelectorAll('[data-n]').forEach((i) => { pp.names[Number(i.dataset.n)] = (i.value || '').trim().slice(0, 14) || `Player ${Number(i.dataset.n) + 1}`; });
      wireSegs(el, pp, (k) => { if (k === 'players') { saveNames(); el.querySelector('.pp-nwrap').innerHTML = names(); } });
      el.querySelectorAll('[data-zone]').forEach((b) => b.addEventListener('click', () => { saveNames(); persist(); sfx.select(); playPutt(ZONES.find((z) => z[0] === b.dataset.zone)[2]); }));
      el.querySelectorAll('[data-hole]').forEach((b) => b.addEventListener('click', () => { saveNames(); persist(); sfx.select(); playPutt([Number(b.dataset.hole)], true); }));
      el.querySelector('[data-ctl]').addEventListener('click', () => { saveNames(); persist(); sfx.menu(); openControls(openPutt); });
    });
  }
  function playPutt(holes, practice = false) {
    const pp = puttPrefs();
    stopBg();
    if (ctx.music && ctx.music()) stopMusic();
    ctx.show(null);
    cur = null;
    const rr = () => Math.random();
    const players = [...Array(pp.players).keys()].map((i) => (i === 0
      ? { name: pp.names[0] || me.name || 'You', look: { ...me.look }, outfit: me.outfit }
      : { name: pp.names[i] || `Player ${i + 1}`, look: { skin: SKINS[Math.floor(rr() * SKINS.length)], hair: HAIRS[Math.floor(rr() * HAIRS.length)], hairStyle: [1, 2, 3, 5, 8, 11][Math.floor(rr() * 6)], beard: rr() < 0.3 ? 1 : 0, height: 1.66 + rr() * 0.24 }, outfit: makeOutfit(rr) }));
    let runner;
    const done = () => {
      if (A.runner !== runner) return false;
      runner.dispose(); A.runner = null;
      if (ctx.music && ctx.music()) startMusic();
      return true;
    };
    runner = new PuttRunner({ renderer: ctx.renderer, lite: lite(), shadows: gfx() !== 'low' }, {
      holes, players, assist: pp.assist,
      onEnd: (result) => { if (!done()) return; const line = puttFinished(result, practice); openPutt(); if (line) setTimeout(() => toast(line, 4), 400); },
      onQuit: () => { if (done()) openPutt(); },
      onAgain: () => { const r = runner.result; if (!done()) return; const line = puttFinished(r, practice); if (line) setTimeout(() => toast(line, 4), 400); playPutt(holes, practice); },
    });
    A.runner = runner;
    applySize();
    runner.start();
  }
  // a finished Putt Park round: records, and Power Pass XP for three holes or more
  function puttFinished(result, practice) {
    if (!result) return '';
    const p = result.players[0], n = result.holes.length;
    const pr = recs.putt || (recs.putt = { rounds: 0, aces: 0, best: null });
    pr.aces = (pr.aces || 0) + p.card.filter((s) => s === 1).length;
    if (!practice) pr.rounds = (pr.rounds || 0) + 1;
    if (n === 9 && (!pr.best || p.toPar < pr.best.toPar)) pr.best = { toPar: p.toPar, strokes: p.total };
    persist();
    if (practice || n < 3) return '';
    try {
      const won = result.players.length > 1 ? result.winnerIdx === 0 : p.toPar < 0;
      const res = Pass.awardGame({ won, pts: Math.max(0, Math.round(n * 3 - p.toPar * 6)), mode: 'quick', big: p.card.filter((s) => s === 1).length, played: Math.min(1, n / 9) });
      const up = res.after.level > res.before.level;
      return `+${res.xp} XP · +${res.coins + res.levelCoins} coins${up ? ` · LEVEL ${res.after.level}!` : ''}`;
    } catch { return ''; }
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
    if (A.runner) A.runner.frame(dt);
    else bgFrame(dt);
    adapt(rawDt ?? dt);
  }

  Object.assign(A, { open, close, frame, openHub, page, play, toast, finished, seg, wireSegs, persist, humanPlayer, proPlayer, openLook, openSettings, capturing: () => !!(ctlTable && ctlTable.capturing()), user: ctx.user || (() => null), token: ctx.token || (() => null) });
  A.openOnline = () => openOnline(A);
  A.openPutt = openPutt; A.playPutt = playPutt;
  return A;
}
