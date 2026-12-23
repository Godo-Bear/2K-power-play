// Online soccer: play friends. One person makes a room and shares its code; up to three friends join with it. The room
// maker picks the clubs, the half length and who plays for which side (one or two people a side; a side with nobody
// on it is played by the computer). The match itself runs on the server (src/sim/soccer-server.js).
import { Room, makeCode } from '../net.js';
import { CLUBS } from './sim/clubs.js';
import { onlineTeams } from './league.js';
import { esc } from './hud.js';
import { sfx } from '../audio.js';
import { crest } from './app.js';

const HALVES = [3, 4, 5, 6];
let o = null;          // the room this player is in: { role, room, code, slot, home, away, half, knockout, seats, playing }

const clubIdx = (v, d) => (Number.isInteger(v) && v >= 0 && v < CLUBS.length ? v : d);
function leave() {
  if (!o) return;
  const r = o.room;
  o = null;
  try { r.close(); } catch { /* gone */ }
}

export function openOnline(A) {
  if (o && !o.playing) leave();
  const user = A.user && A.user();
  if (!A.token || !A.token()) {
    A.page('Online', `<p class="hint">Online games need an account. Sign in from the sport picker (log out of the guest session and sign in or register), then come back here.</p>`, null);
    return;
  }
  A.page('Online', `
    <p class="hint">Play friends anywhere: one of you makes a room and shares its code, the others join with it. Up to four people: one against one, two against two, or together against the computer.</p>
    <div class="soc-cols">
      <div class="soc-card" style="cursor:default"><span class="c-ovr">＋</span><span class="c-name">Make a room</span><span class="c-club">You pick the clubs and the sides, then start the match.</span>
        <div class="soc-row"><button type="button" class="soc-btn primary" data-make>Make a room</button></div></div>
      <div class="soc-card" style="cursor:default"><span class="c-ovr">⇄</span><span class="c-name">Join a room</span><span class="c-club">Type the code your friend gives you.</span>
        <div class="soc-row"><label class="soc-field" style="flex:1">Room code<input id="socCode" maxlength="8" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="ABCDE" style="text-transform:uppercase;letter-spacing:.2em;font-weight:800"></label>
        <button type="button" class="soc-btn primary" data-join style="align-self:flex-end">Join</button></div></div>
    </div>
    <p class="hint" id="socNetErr" style="color:#ff6b7d;margin-top:12px"></p>
    <p class="hint">Signed in as <b>${esc(user || '')}</b>.</p>`, null, (el) => {
    const err = (t) => { el.querySelector('#socNetErr').textContent = t; };
    el.querySelector('[data-make]').addEventListener('click', () => { sfx.select(); connect(A, 'host', makeCode(), err); });
    const join = () => {
      const code = el.querySelector('#socCode').value.trim().toUpperCase();
      if (!/^[A-Z0-9]{4,8}$/.test(code)) { err('Room codes are 4 to 8 letters and numbers.'); return; }
      sfx.select(); connect(A, 'guest', code, err);
    };
    el.querySelector('[data-join]').addEventListener('click', join);
    el.querySelector('#socCode').addEventListener('keydown', (e) => { if (e.key === 'Enter') join(); });
  });
}

function connect(A, role, code, err) {
  leave();
  const me = (A.user && A.user()) || 'Player';
  const st = { role, code, slot: 0, home: A.prefs.home, away: A.prefs.away === A.prefs.home ? (A.prefs.home + 1) % CLUBS.length : A.prefs.away, half: 4, knockout: false, seats: {}, playing: false, starting: false };
  o = st;
  err && err('Connecting…');
  st.room = new Room(code, role, {
    joined: (m) => {
      if (o !== st) return;
      st.slot = m.slot | 0;
      if (role === 'host') { st.seats = { 0: { side: 'home', name: me } }; sendLobby(); }
      else st.room.send({ k: 'hello', sport: 'soccer', name: me });
      lobby(A);
    },
    peerJoined: () => { /* a guest says hello next */ },
    peerLeft: (slot) => {
      if (o !== st || st.playing) return;
      if (role === 'host') { delete st.seats[slot]; sendLobby(); lobby(A); }
    },
    message: (m, slot) => { if (o === st) message(A, m, slot); },
    closed: (why) => {
      if (o !== st) return;
      const playing = st.playing;
      o = null;
      if (playing && A.runner && A.runner.match.result) return;     // the match is over: the result stands, the final screen stays
      if (playing && A.runner) {
        A.toast(`Online: ${why}`, 4);
        A.runner.cfg.onQuit(A.runner.match);
      } else {
        openOnline(A);
        setTimeout(() => { const e = document.querySelector('#socNetErr'); if (e) e.textContent = why; }, 0);
      }
    },
  });
}

function seatList() { return Object.entries(o.seats).map(([slot, x]) => [Number(slot), x.side, x.name]).sort((a, b) => a[0] - b[0]); }
function sendLobby() {
  if (!o || o.role !== 'host') return;
  o.room.send({ k: 'lobby', sport: 'soccer', home: o.home, away: o.away, half: o.half, knockout: o.knockout, seats: seatList() });
}

function message(A, m, slot) {
  if (!m || typeof m !== 'object') return;
  const st = o;
  if (m.k === 'lobby' && st.role === 'guest' && !st.playing) {
    if (m.sport !== 'soccer') { leaveWith(A, m.sport === 'golf' ? 'That code is for a golf room. Open Golf, then Online, to join it.' : 'That code is for a basketball room. Open Basketball, then Online, to join it.'); return; }
    st.home = clubIdx(m.home, st.home); st.away = clubIdx(m.away, st.away);
    st.half = HALVES.includes(m.half) ? m.half : 4; st.knockout = m.knockout === true;
    st.seats = {};
    for (const row of Array.isArray(m.seats) ? m.seats : []) {
      const [s, side, name] = row;
      if (Number.isInteger(s) && (side === 'home' || side === 'away')) st.seats[s] = { side, name: String(name || 'Player').slice(0, 16) };
    }
    lobby(A);
  } else if (m.k === 'hello' && st.role === 'host' && !st.playing) {
    if (m.sport !== 'soccer') return;                // someone from the basketball side: they are told and leave
    const used = Object.values(st.seats);
    const side = used.filter((x) => x.side === 'away').length < used.filter((x) => x.side === 'home').length ? 'away' : used.filter((x) => x.side === 'away').length >= 2 ? 'home' : 'away';
    st.seats[slot] = { side, name: String(m.name || 'Friend').slice(0, 16) };
    sendLobby(); lobby(A);
  } else if (m.k === 'pref' && st.role === 'host' && !st.playing) {
    if (st.seats[slot] && (m.side === 'home' || m.side === 'away') && Object.values(st.seats).filter((x) => x.side === m.side).length < 2) { st.seats[slot].side = m.side; sendLobby(); lobby(A); }
  } else if (m.k === 'sstart' && !st.playing) {
    play(A, m);
  } else if (m.k === 'ss' && st.playing) {
    if (A.runner && A.runner.net) A.runner.match.receive(m);
  } else if (m.k === 'srvfail') {
    if (st.playing && A.runner && A.runner.match.result) return;
    if (st.playing && A.runner) { A.toast('The game stopped on the server.', 4); A.runner.cfg.onQuit(A.runner.match); }
    else { st.starting = false; lobby(A, typeof m.why === 'string' ? m.why.slice(0, 120) : 'The server could not start the game. Try again.'); }
  }
}
function leaveWith(A, text) {
  leave();
  openOnline(A);
  setTimeout(() => { const e = document.querySelector('#socNetErr'); if (e) e.textContent = text; }, 0);
}

// The room before the match
function lobby(A, note = '') {
  const st = o;
  if (!st || st.playing) return;
  const host = st.role === 'host';
  const H = CLUBS[st.home], Aw = CLUBS[st.away];
  const rows = seatList();
  const sideName = (s) => (s === 'home' ? H.name : Aw.name);
  const seatRow = ([slot, side, name]) => `<tr class="${slot === st.slot ? 'me' : ''}"><td>${esc(name)}${slot === 0 ? ' (room maker)' : ''}</td><td>${esc(sideName(side))}</td><td style="text-align:right">${host || slot === st.slot ? `<div class="soc-seg">${['home', 'away'].map((s) => `<button type="button" data-seat="${slot}" data-side="${s}" class="${side === s ? 'on' : ''}">${s === 'home' ? 'Home' : 'Away'}</button>`).join('')}</div>` : ''}</td></tr>`;
  const clubPick = (k, c) => `<div class="qt"><div class="qt-row">${host ? `<button type="button" class="soc-arrow" data-club="${k}" data-d="-1" aria-label="Previous club">‹</button>` : ''}${crest(c)}${host ? `<button type="button" class="soc-arrow" data-club="${k}" data-d="1" aria-label="Next club">›</button>` : ''}</div><span class="qt-name">${esc(c.name)}</span><span class="qt-ovr">OVR ${c.ovr} · ${k === 'home' ? 'Home' : 'Away'}</span></div>`;
  const guests = rows.filter((r) => r[0] !== 0).length;
  const sides = new Set(rows.map((r) => r[1]));
  A.page(`Online room ${st.code}`, `
    <p class="hint">${host ? `Share the code <b style="color:#3dff7a;letter-spacing:.2em;font-size:18px">${esc(st.code)}</b> with your friends. They open Soccer, then Online, and join with it.` : 'Waiting for the room maker to start the match.'}</p>
    <div class="soc-qm" style="margin:10px 0">${clubPick('home', H)}<span class="vs">VS</span>${clubPick('away', Aw)}</div>
    <div class="soc-cols">
      <div><h3>Players</h3><table class="soc-table">${rows.map(seatRow).join('')}</table>
        <p class="hint" style="margin-top:6px">${sides.size < 2 && rows.length > 1 ? `Everyone is on the ${esc(sideName(rows[0][1]))} side: you play together against the computer.` : rows.length < 2 ? 'Nobody has joined yet.' : 'Up to two people a side.'}</p></div>
      <div><h3>Match</h3>
        <p class="hint">Half length (real minutes)</p>
        ${host ? `<div class="soc-seg" data-seg="half">${HALVES.map((v) => `<button type="button" data-v="${v}" class="${st.half === v ? 'on' : ''}">${v}</button>`).join('')}</div>` : `<p><b>${st.half} minutes</b></p>`}
        <p class="hint" style="margin-top:12px">If it is level at full time</p>
        ${host ? `<div class="soc-seg" data-seg="knockout"><button type="button" data-v="0" class="${st.knockout ? '' : 'on'}">Draw</button><button type="button" data-v="1" class="${st.knockout ? 'on' : ''}">Extra time &amp; penalties</button></div>` : `<p><b>${st.knockout ? 'Extra time and penalties' : 'A draw'}</b></p>`}
      </div>
    </div>
    ${note ? `<p class="hint" style="color:#ff6b7d">${esc(note)}</p>` : ''}
    <div class="soc-row end"><button type="button" class="soc-btn danger" data-leave>Leave room</button>${host ? `<button type="button" class="soc-btn primary" data-start ${guests && !st.starting ? '' : 'disabled'}>${st.starting ? 'Starting…' : 'Start match ›'}</button>` : ''}</div>`, () => { leave(); openOnline(A); }, (el) => {
    el.querySelector('[data-leave]').addEventListener('click', () => { sfx.menu(); leave(); openOnline(A); });
    el.querySelectorAll('[data-club]').forEach((b) => b.addEventListener('click', () => {
      const k = b.dataset.club, other = k === 'home' ? 'away' : 'home';
      let v = st[k];
      do v = (v + Number(b.dataset.d) + CLUBS.length) % CLUBS.length; while (v === st[other]);
      st[k] = v; sfx.menu(); sendLobby(); lobby(A);
    }));
    el.querySelectorAll('[data-seg]').forEach((sg) => sg.querySelectorAll('button').forEach((b) => b.addEventListener('click', () => {
      if (sg.dataset.seg === 'half') st.half = Number(b.dataset.v); else st.knockout = b.dataset.v === '1';
      sfx.menu(); sendLobby(); lobby(A);
    })));
    el.querySelectorAll('[data-seat]').forEach((b) => b.addEventListener('click', () => {
      const slot = Number(b.dataset.seat), side = b.dataset.side;
      sfx.menu();
      if (host) {
        if (!st.seats[slot] || st.seats[slot].side === side) return;
        if (Object.values(st.seats).filter((x) => x.side === side).length >= 2) { lobby(A, 'That side already has two players.'); return; }
        st.seats[slot].side = side; sendLobby(); lobby(A);
      } else st.room.send({ k: 'pref', side });
    }));
    const start = el.querySelector('[data-start]');
    if (start) start.addEventListener('click', () => {
      if (!guests || st.starting) return;
      st.starting = true; sfx.select();
      st.room.send({ k: 'start', sport: 'soccer', home: st.home, away: st.away, half: st.half, knockout: st.knockout, seats: seatList().map(([s, side]) => [s, side]) });
      lobby(A);
      // the server answers with the match (or a failure); if it says nothing, let the room maker try again
      setTimeout(() => { if (o === st && st.starting && !st.playing) { st.starting = false; lobby(A, 'No answer from the server. Try again.'); } }, 8000);
    });
  });
}

// The match: the same teams the server made, drawn from its snapshots
async function play(A, m) {
  const st = o;
  st.playing = true; st.starting = false;
  const seats = (Array.isArray(m.seats) ? m.seats : []).map(([slot, side, name]) => ({ slot, side, name }));
  const humans = {};
  for (const x of seats) humans[x.slot] = x.side === 'home' ? 0 : 1;
  const home = clubIdx(m.home, 0), away = clubIdx(m.away, 1);
  const [H, Aw] = onlineTeams({ home, away, seats });
  const mine = humans[st.slot];
  const out = await A.play({
    home: H, away: Aw, humans, localSlots: mine != null ? [st.slot] : [], halfLen: (HALVES.includes(m.half) ? m.half : 4) * 60,
    knockout: m.knockout === true, seed: m.seed, netRoom: st.room, replays: true, title: 'Online',
    quitText: 'Leave match', quitWarn: 'The computer takes over your player and the match goes on without you.',
  });
  const wasHere = o === st;
  leave();
  if (out && mine != null) {
    const sc = out.match.score, gf = sc[mine], ga = sc[1 - mine];
    const r = out.result;
    const won = r ? r.winner === mine : gf > ga;
    const vs = (mine === 0 ? Aw : H).club.name;
    const line = A.finished({ gf, ga, vs, mode: 'Online', won, passMode: 'online' });
    if (line) setTimeout(() => A.toast(line, 4), 300);
  }
  if (wasHere || !A.runner) openOnline(A);
}
