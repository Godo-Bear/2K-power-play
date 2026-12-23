// Online golf: a round with friends. One person makes a room and shares its code; up to three friends join with it. The
// room maker picks the course, the holes, the wind and the green speed. The round itself runs on the server
// (src/sim/golf-server.js): each player swings on their own screen, the server plays the shot and everyone watches it.
import { Room, makeCode } from '../net.js';
import { COURSES, coursePar, THEMES, lookOf } from './sim/course.js';
import { ONLINE_ATTR, SKINS, HAIRS, SHIRTS, PANTS, flagOf } from './golfers.js';
import { esc } from './hud.js';
import { sfx } from '../audio.js';

const HOLE_SETS = [['3', '3 holes'], ['front', 'Front 9'], ['back', 'Back 9'], ['18', '18 holes']];
const WINDS = [[0, 'Calm'], [0.6, 'Light'], [1, 'Normal'], [1.4, 'Strong']];
const STIMPS = [[10, 'Slow'], [11.5, 'Medium'], [13, 'Fast']];
const HEX = /^#[0-9a-f]{6}$/i;
let o = null;          // the room this player is in

const crestOf = (c) => `<span class="g-crest" style="--c:${THEMES[c.theme].colors.fairway || '#3a8f3a'}">${c.crest}</span>`;
function leave() {
  if (!o) return;
  const r = o.room;
  o = null;
  try { r.close(); } catch { /* gone */ }
}

// a friend's golfer, as their screen described it: only the colours and shapes a golfer can have
function cleanLook(v) {
  const L = v && typeof v === 'object' ? v : {};
  const lk = L.look && typeof L.look === 'object' ? L.look : {}, fit = L.outfit && typeof L.outfit === 'object' ? L.outfit : {};
  const col = (c, d) => (typeof c === 'string' && HEX.test(c) ? c : d);
  const int = (n, lo, hi, d) => (Number.isInteger(n) && n >= lo && n <= hi ? n : d);
  return {
    country: typeof L.country === 'string' ? L.country.slice(0, 3) : '',
    look: { skin: col(lk.skin, SKINS[2]), hair: col(lk.hair, HAIRS[0]), hairStyle: int(lk.hairStyle, 0, 16, 2), beard: int(lk.beard, 0, 2, 0), height: Number.isFinite(lk.height) ? Math.min(1.98, Math.max(1.62, lk.height)) : 1.82 },
    outfit: { shirt: col(fit.shirt, SHIRTS[0]), pants: col(fit.pants, PANTS[0]), trim: col(fit.trim, '#14213d'), pattern: int(fit.pattern, 0, 4, 0), patternColor: col(fit.patternColor, '#ffffff'), shoe: col(fit.shoe, '#f4f4f4'), sole: col(fit.sole, '#e6e6e6'), belt: col(fit.belt, '#111111'), sock: col(fit.sock, '#f0f0f0') },
  };
}
const myLook = (A) => cleanLook({ country: A.me.country, look: A.me.look, outfit: A.me.outfit });

export function openOnline(A) {
  if (o && !o.playing) leave();
  const user = A.user && A.user();
  if (!A.token || !A.token()) {
    A.page('Online', '<p class="hint">Online rounds need an account. Sign in from the sport picker (log out of the guest session and sign in or register), then come back here.</p>', A.openHub);
    return;
  }
  A.page('Online', `
    <p class="hint">Play a round with friends anywhere: one of you makes a room and shares its code, the others join with it. Two to four golfers, everyone with the same clubs and skills, so it comes down to the swing.</p>
    <div class="soc-cols">
      <div class="soc-card" style="cursor:default"><span class="c-ovr">＋</span><span class="c-name">Make a room</span><span class="c-club">You pick the course and the holes, then tee off.</span>
        <div class="soc-row"><button type="button" class="soc-btn primary" data-make>Make a room</button></div></div>
      <div class="soc-card" style="cursor:default"><span class="c-ovr">⇄</span><span class="c-name">Join a room</span><span class="c-club">Type the code your friend gives you.</span>
        <div class="soc-row"><label class="soc-field" style="flex:1">Room code<input id="golfCode" maxlength="8" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="ABCDE" style="text-transform:uppercase;letter-spacing:.2em;font-weight:800"></label>
        <button type="button" class="soc-btn primary" data-join style="align-self:flex-end">Join</button></div></div>
    </div>
    <p class="hint" id="golfNetErr" style="color:#ff6b7d;margin-top:12px"></p>
    <p class="hint">Signed in as <b>${esc(user || '')}</b>.</p>`, A.openHub, (el) => {
    const err = (t) => { el.querySelector('#golfNetErr').textContent = t; };
    el.querySelector('[data-make]').addEventListener('click', () => { sfx.select(); connect(A, 'host', makeCode(), err); });
    const join = () => {
      const code = el.querySelector('#golfCode').value.trim().toUpperCase();
      if (!/^[A-Z0-9]{4,8}$/.test(code)) { err('Room codes are 4 to 8 letters and numbers.'); return; }
      sfx.select(); connect(A, 'guest', code, err);
    };
    el.querySelector('[data-join]').addEventListener('click', join);
    el.querySelector('#golfCode').addEventListener('keydown', (e) => { if (e.key === 'Enter') join(); });
  });
}

function showErr(A, text) {
  openOnline(A);
  setTimeout(() => { const e = document.querySelector('#golfNetErr'); if (e) e.textContent = text; }, 0);
}

function connect(A, role, code, err) {
  leave();
  const me = (A.user && A.user()) || 'Player';
  const st = { role, code, slot: 0, course: A.prefs.course || 0, holes: '3', wind: 1, stimp: 11.5, seats: {}, playing: false, starting: false };
  o = st;
  err && err('Connecting…');
  st.room = new Room(code, role, {
    joined: (m) => {
      if (o !== st) return;
      st.slot = m.slot | 0;
      if (role === 'host') { st.seats = { 0: { name: me, ...myLook(A) } }; sendLobby(); }
      else st.room.send({ k: 'hello', sport: 'golf', name: me, ...myLook(A) });
      lobby(A);
    },
    peerLeft: (slot) => {
      if (o !== st || st.playing) return;
      if (role === 'host') { delete st.seats[slot]; sendLobby(); lobby(A); }
    },
    message: (m, slot) => { if (o === st) message(A, m, slot); },
    closed: (why) => {
      if (o !== st) return;
      const playing = st.playing;
      o = null;
      if (playing && A.runner && A.runner.phase === 'done') return;
      if (playing && A.runner) { A.toast(`Online: ${why}`, 4); A.runner.finish(true); }
      else showErr(A, why);
    },
  });
}

const seatList = () => Object.entries(o.seats).map(([slot, x]) => [Number(slot), x.name, { country: x.country, look: x.look, outfit: x.outfit }]).sort((a, b) => a[0] - b[0]);
function sendLobby() {
  if (!o || o.role !== 'host') return;
  o.room.send({ k: 'lobby', sport: 'golf', course: o.course, holes: o.holes, wind: o.wind, stimp: o.stimp, seats: seatList() });
}

function message(A, m, slot) {
  if (!m || typeof m !== 'object') return;
  const st = o;
  if (m.k === 'lobby' && st.role === 'guest' && !st.playing) {
    if (m.sport !== 'golf') { leave(); showErr(A, `That code is for a ${m.sport === 'soccer' ? 'soccer' : 'basketball'} room. Open ${m.sport === 'soccer' ? 'Soccer' : 'Basketball'}, then Online, to join it.`); return; }
    st.course = Number.isInteger(m.course) && COURSES[m.course] ? m.course : 0;
    st.holes = HOLE_SETS.some((h) => h[0] === m.holes) ? m.holes : '3';
    st.wind = WINDS.some((w) => w[0] === m.wind) ? m.wind : 1;
    st.stimp = STIMPS.some((w) => w[0] === m.stimp) ? m.stimp : 11.5;
    st.seats = {};
    for (const row of Array.isArray(m.seats) ? m.seats.slice(0, 4) : []) {
      const [s, name, look] = Array.isArray(row) ? row : [];
      if (Number.isInteger(s) && s >= 0 && s <= 3) st.seats[s] = { name: String(name || 'Player').slice(0, 16), ...cleanLook(look) };
    }
    lobby(A);
  } else if (m.k === 'hello' && st.role === 'host' && !st.playing) {
    if (m.sport !== 'golf') return;
    st.seats[slot] = { name: String(m.name || 'Friend').slice(0, 16), ...cleanLook(m) };
    sendLobby(); lobby(A);
  } else if (m.k === 'gstart' && !st.playing) {
    play(A, m);
  } else if (m.k === 'gs' && st.playing) {
    if (A.runner && A.runner.net) A.runner.netMsg(m);
  } else if ((m.k === 'gleft' || m.k === 'gaway') && st.playing) {
    A.toast(`${String(m.name || 'A player').slice(0, 16)} ${m.k === 'gleft' ? 'left: their caddie plays their shots' : 'is away: their caddie plays their shots'}`, 4);
  } else if (m.k === 'srvfail') {
    if (st.playing && A.runner && A.runner.phase !== 'done') { A.toast('The round stopped on the server.', 4); A.runner.finish(true); }
    else if (!st.playing) { st.starting = false; lobby(A, typeof m.why === 'string' ? m.why.slice(0, 120) : 'The server could not start the round. Try again.'); }
  }
}

// The room before the round
function lobby(A, note = '') {
  const st = o;
  if (!st || st.playing) return;
  const host = st.role === 'host';
  const c = COURSES[st.course];
  const rows = seatList();
  const seg = (key, list, val) => host ? `<div class="soc-seg" data-seg="${key}">${list.map(([v, t]) => `<button type="button" data-v="${v}" class="${val === v ? 'on' : ''}">${t}</button>`).join('')}</div>` : `<p><b>${list.find((x) => x[0] === val)[1]}</b></p>`;
  A.page(`Online room ${st.code}`, `
    <p class="hint">${host ? `Share the code <b style="color:#3dff7a;letter-spacing:.2em;font-size:18px">${esc(st.code)}</b> with your friends. They open Golf, then Online, and join with it.` : 'Waiting for the room maker to tee off.'}</p>
    <div class="g-qc" style="margin:10px 0">${host ? '<button type="button" class="soc-arrow" data-course="-1" aria-label="Previous course">‹</button>' : ''}
      <div style="text-align:center">${crestOf(c)}<div style="font-weight:800;font-size:20px">${esc(c.name)}</div><div class="hint">${esc(lookOf(c).label)} · par ${coursePar(c)} · ${esc(c.place || '')}</div></div>
      ${host ? '<button type="button" class="soc-arrow" data-course="1" aria-label="Next course">›</button>' : ''}</div>
    <div class="soc-cols">
      <div><h3>Golfers</h3><table class="soc-table">${rows.map(([slot, name, lk]) => `<tr class="${slot === st.slot ? 'me' : ''}"><td style="width:30px">${flagOf(lk.country) || ''}</td><td>${esc(name)}${slot === 0 ? ' (room maker)' : ''}</td></tr>`).join('')}</table>
        <p class="hint" style="margin-top:6px">${rows.length < 2 ? 'Nobody has joined yet.' : `${rows.length} of 4 golfers. Everyone plays with the same skills.`}</p></div>
      <div><h3>Round</h3>
        <p class="hint">Holes</p>${seg('holes', HOLE_SETS, st.holes)}
        <p class="hint" style="margin-top:10px">Wind</p>${seg('wind', WINDS, st.wind)}
        <p class="hint" style="margin-top:10px">Greens</p>${seg('stimp', STIMPS, st.stimp)}
      </div>
    </div>
    ${note ? `<p class="hint" style="color:#ff6b7d">${esc(note)}</p>` : ''}
    <div class="soc-row end"><button type="button" class="soc-btn danger" data-leave>Leave room</button>${host ? `<button type="button" class="soc-btn primary" data-start ${rows.length > 1 && !st.starting ? '' : 'disabled'}>${st.starting ? 'Starting…' : 'Tee off ›'}</button>` : ''}</div>`, () => { leave(); openOnline(A); }, (el) => {
    el.querySelector('[data-leave]').addEventListener('click', () => { sfx.menu(); leave(); openOnline(A); });
    el.querySelectorAll('[data-course]').forEach((b) => b.addEventListener('click', () => {
      st.course = (st.course + Number(b.dataset.course) + COURSES.length) % COURSES.length;
      sfx.menu(); sendLobby(); lobby(A);
    }));
    el.querySelectorAll('[data-seg]').forEach((sg) => sg.querySelectorAll('button').forEach((b) => b.addEventListener('click', () => {
      const k = sg.dataset.seg;
      st[k] = k === 'holes' ? b.dataset.v : Number(b.dataset.v);
      sfx.menu(); sendLobby(); lobby(A);
    })));
    const start = el.querySelector('[data-start]');
    if (start) start.addEventListener('click', () => {
      if (rows.length < 2 || st.starting) return;
      st.starting = true; sfx.select();
      st.room.send({ k: 'start', sport: 'golf', course: st.course, holes: st.holes, wind: st.wind, stimp: st.stimp });
      lobby(A);
      setTimeout(() => { if (o === st && st.starting && !st.playing) { st.starting = false; lobby(A, 'No answer from the server. Try again.'); } }, 8000);
    });
  });
}

// The round: the same course, holes and golfers the server has; the shots come from there
async function play(A, m) {
  const st = o;
  st.playing = true; st.starting = false;
  const course = COURSES[Number.isInteger(m.course) && COURSES[m.course] ? m.course : 0];
  const holes = (Array.isArray(m.holes) ? m.holes : []).filter((n) => Number.isInteger(n) && n >= 0 && n < 18).slice(0, 18);
  const seats = (Array.isArray(m.seats) ? m.seats : []).slice(0, 4).map(([slot, name]) => ({ slot: slot | 0, name: String(name || 'Player').slice(0, 16) }));
  const players = seats.map((s) => {
    const lk = st.seats[s.slot] || cleanLook({});
    return { id: `s${s.slot}`, slot: s.slot, name: s.name, flag: flagOf(lk.country) || '', human: true, local: s.slot === st.slot, attr: ONLINE_ATTR, look: { first: s.name, last: '', ...lk.look }, outfit: lk.outfit };
  });
  const out = await A.play({
    course, holes: holes.length ? holes : [0, 1, 2], players, seed: m.seed | 0, day: (m.day | 0) % 4, windScale: Number(m.wind) || 0, stimp: Number(m.stimp) || 11.5,
    format: 'stroke', diff: 'pro', title: `Online · ${course.name}`, quitText: 'Leave round',
    net: { send: (msg) => { if (o === st) st.room.send(msg); } },
  });
  const wasHere = o === st;
  leave();
  if (out && out.result) {
    const meP = out.Rd.players.find((p) => p.local);
    if (meP) {
      const won = out.Rd.players.every((p) => p === meP || p.total > meP.total);
      const line = A.finished({ player: meP, course, mode: 'Online', won, passMode: 'online' });
      if (line) setTimeout(() => A.toast(line, 4), 400);
    }
  }
  if (wasHere || !A.runner) openOnline(A);
}
