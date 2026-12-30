// The golf screen's overlay: the hole card, the player's score, the wind, the club and lie, distance to the pin, the
// swing meter, the hole map, the leaderboard, result banners, the scorecard, the pause menu and the touch buttons.
import { S, S_NAME, YD, FT } from './sim/course.js';
import { toParText } from './sim/round.js';

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const SHAPE_NAME = { '-1': 'Draw', 0: 'Straight', 1: 'Fade' };
const SPIN_NAME = { '-1': 'Low spin', 0: 'Normal spin', 1: 'Backspin' };
export const yds = (m) => Math.round(m * YD);
export const fmtDist = (m, onGreen) => (onGreen ? `${Math.max(1, Math.round(m * FT))} ft` : `${yds(m)} yds`);

// meter positions: u from -0.12 (a late miss) through 0 (the strike) to 1 (full) and 1.1 (overswing)
const U0 = -0.12, U1 = 1.12;
const ux = (u) => ((u - U0) / (U1 - U0)) * 100;

export class GolfHud {
  constructor() {
    const el = document.createElement('div');
    el.className = 'g-hud';
    el.innerHTML = `
      <div class="g-tl">
        <div class="g-hole"><b class="g-hn">1</b><div><span class="g-par">PAR 4</span><span class="g-yds">400 YDS</span></div></div>
        <div class="g-player"><span class="g-flag"></span><b class="g-name"></b><span class="g-sc">E</span><span class="g-thru"></span></div>
        <div class="g-shotno"></div>
      </div>
      <div class="g-tr">
        <div class="g-wind" title="Wind"><div class="g-arrow"><i></i></div><div><b class="g-ws">0</b><small>MPH</small></div></div>
        <div class="g-lb"></div>
      </div>
      <div class="g-bl">
        <div class="g-club"><button type="button" class="g-cbtn" data-act="clubDown" aria-label="Shorter club">‹</button><div class="g-cname"><b>7i</b><span>172 y</span></div><button type="button" class="g-cbtn" data-act="clubUp" aria-label="Longer club">›</button></div>
        <div class="g-info"><div class="g-dist"><b>164</b> <span>yds to pin</span> <small class="g-elev"></small></div><div class="g-lie">Fairway</div>
          <div class="g-opts"><button type="button" data-act="shape" class="g-shape">Straight</button><button type="button" data-act="spin" class="g-spin">Normal spin</button></div></div>
      </div>
      <canvas class="g-map" width="170" height="250"></canvas>
      <div class="g-meter"><div class="g-track"><i class="g-over"></i><i class="g-zone"></i><i class="g-full"></i><i class="g-tick"></i><i class="g-pin"></i><i class="g-fill"></i><i class="g-mark"></i><i class="g-pmark"></i></div><div class="g-mlabel"></div></div>
      <div class="g-banner"><b></b><span></span><em></em></div>
      <div class="g-help"></div>
      <div class="g-coach"></div>
      <div class="g-touch">
        <button type="button" class="g-tb" data-act="view" aria-label="Change view">👁</button>
        <button type="button" class="g-tb" data-act="card" aria-label="Scorecard">▤</button>
        <button type="button" class="g-tb" data-act="pause" aria-label="Pause">❚❚</button>
        <button type="button" class="g-swing" data-act="swing" aria-label="Swing">SWING</button>
      </div>
      <div class="g-card"></div>
      <div class="g-pause"><div class="g-pbox"><h2>Paused</h2><div class="g-pbtns"></div></div></div>
      <div class="g-load"><div><small class="g-lcourse"></small><b class="g-lhole"></b><span class="g-lsub"></span></div></div>`;
    document.body.appendChild(el);
    this.el = el;
    this.$ = (s) => el.querySelector(s);
    this.mapBase = null;
    this.bannerT = 0;
    this.onAct = null;
    el.addEventListener('click', (e) => {
      const b = e.target.closest('[data-act]');
      if (!b || !this.onAct) return;
      e.preventDefault();
      this.onAct(b.dataset.act, b);
    });
    // the swing button reacts on touch-down, not on release, so the meter's timing is honest
    const sw = this.$('.g-swing');
    sw.addEventListener('pointerdown', (e) => { e.preventDefault(); e.stopPropagation(); try { sw.setPointerCapture(e.pointerId); } catch { /* not capturable */ } if (this.onAct) this.onAct('swingDown'); });
    // the hold swing lets go when the finger (or mouse button) comes up
    const up = (e) => { e.preventDefault(); if (this.onAct) this.onAct('swingUp'); };
    sw.addEventListener('pointerup', up);
    sw.addEventListener('pointercancel', up);
    sw.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); });
  }
  dispose() { this.el.remove(); }
  show(on) { this.el.classList.toggle('on', on); }
  mode(m) { this.el.dataset.mode = m; }                  // 'aim' | 'putt' | 'watch' | 'intro' | 'cpu'
  touch(on) { this.el.classList.toggle('touch', on); }

  setHole(no, par, yards, course) {
    this.$('.g-hn').textContent = no;
    this.$('.g-par').textContent = `PAR ${par}`;
    this.$('.g-yds').textContent = `${yards} YDS`;
    this.course = course;
  }
  setPlayer(p, Rd) {
    this.$('.g-flag').textContent = p.flag || '';
    this.$('.g-name').textContent = p.name;
    const done = p.card.filter(Boolean).length;
    let sc = p.toPar;
    // during the hole, count what's been played so far against the holes finished
    this.$('.g-sc').textContent = toParText(sc);
    this.$('.g-sc').className = 'g-sc ' + (sc < 0 ? 'under' : sc > 0 ? 'over' : '');
    this.$('.g-thru').textContent = done ? `THRU ${done}` : '';
    const st = p.ball ? p.ball.strokes + 1 : 1;
    this.$('.g-shotno').textContent = p.ball && !p.ball.holed ? `Shot ${st}` : '';
  }
  setWind(w, camYaw) {
    const sp = w.speed || 0;
    this.$('.g-ws').textContent = Math.round(sp * 2.237);
    // the arrow points where the wind blows, relative to the way the camera looks
    const dir = Math.atan2(w.x, -w.z);
    this.$('.g-arrow').style.transform = `rotate(${(dir - camYaw) * 57.2958}deg)`;
    this.$('.g-arrow').style.opacity = sp < 0.3 ? 0.25 : 1;
  }
  setShot(o) {
    // o: { club, carry, dist, onGreen, elev, lie, shape, spin, putt }
    this.$('.g-cname b').textContent = o.putt ? 'Putter' : o.clubName;
    this.$('.g-cname span').textContent = o.putt ? (o.scale ? `${o.scale} ft` : '') : `${o.carry} y`;
    const d = this.$('.g-dist');
    d.querySelector('b').textContent = o.onGreen ? Math.max(1, Math.round(o.dist * FT)) : yds(o.dist);
    d.querySelector('span').textContent = o.onGreen ? 'ft to hole' : 'yds to pin';
    const e = o.elev;
    this.$('.g-elev').textContent = Math.abs(e) < (o.onGreen ? 0.03 : 0.6) ? '' : o.onGreen ? `${e > 0 ? '▲' : '▼'} ${Math.abs(Math.round(e * 39.37))} in` : `${e > 0 ? '▲' : '▼'} ${Math.abs(Math.round(e * FT))} ft`;
    this.$('.g-lie').textContent = o.lieText || S_NAME[o.lie] || '';
    this.$('.g-lie').dataset.lie = o.lie;
    this.$('.g-shape').textContent = SHAPE_NAME[o.shape] || 'Straight';
    this.$('.g-spin').textContent = SPIN_NAME[o.spin] || 'Normal spin';
    this.$('.g-opts').style.display = o.putt ? 'none' : '';
  }
  // the meter: { u (the moving marker), power (set), tick (caddie), pin (putt: where the hole is), zone (half width), phase }
  meter(m) {
    const t = this.$('.g-meter');
    t.classList.toggle('on', !!m);
    if (!m) return;
    const fill = this.$('.g-fill'), mark = this.$('.g-mark'), pm = this.$('.g-pmark');
    const pw = m.phase === 'up' ? m.u : m.power;
    fill.style.left = `${ux(0)}%`;
    fill.style.width = `${Math.max(0, ux(Math.max(0, pw)) - ux(0))}%`;
    mark.style.left = `${ux(m.u)}%`;
    mark.style.display = m.phase === 'idle' ? 'none' : '';
    pm.style.display = m.phase === 'down' || m.phase === 'done' ? '' : 'none';
    pm.style.left = `${ux(m.power)}%`;
    const z = this.$('.g-zone');
    z.style.left = `${ux(-m.zone)}%`; z.style.width = `${ux(m.zone) - ux(-m.zone)}%`;
    this.$('.g-full').style.left = `${ux(1)}%`;
    this.$('.g-over').style.left = `${ux(1)}%`; this.$('.g-over').style.width = `${ux(1.1) - ux(1)}%`;
    const tk = this.$('.g-tick');
    tk.style.display = m.tick != null ? '' : 'none';
    if (m.tick != null) tk.style.left = `${ux(Math.min(1.1, m.tick))}%`;
    const pin = this.$('.g-pin');
    pin.style.display = m.pin != null ? '' : 'none';
    if (m.pin != null) pin.style.left = `${ux(Math.min(1.1, m.pin))}%`;
    this.$('.g-mlabel').textContent = m.label || '';
    t.dataset.phase = m.phase;
    t.dataset.style = m.style || 'classic';
  }
  // tip: an optional line under it (a signature hole's test off the tee)
  banner(title, sub = '', kind = '', dur = 2.2, tip = '') {
    const b = this.$('.g-banner');
    b.querySelector('b').textContent = title;
    b.querySelector('span').textContent = sub;
    b.querySelector('em').textContent = tip;
    b.className = 'g-banner show ' + kind;
    clearTimeout(this.bannerTo);
    if (dur > 0) this.bannerTo = setTimeout(() => b.classList.remove('show'), dur * 1000);
  }
  // the how-to card: { title, steps: [[keys, text]] } or null to hide it. It goes by itself after a while.
  coach(c) {
    const el = this.$('.g-coach');
    clearTimeout(this.coachTo);
    if (!c) { el.classList.remove('show'); return; }
    el.innerHTML = `<b>${esc(c.title)}</b>${c.steps.map(([k, t], i) => `<div><i>${i + 1}</i><kbd>${esc(k)}</kbd><span>${esc(t)}</span></div>`).join('')}`;
    el.classList.add('show');
    this.coachTo = setTimeout(() => el.classList.remove('show'), 14000);
  }
  hideBanner() { this.$('.g-banner').classList.remove('show'); }
  help(text) { this.$('.g-help').innerHTML = text; }
  loading(on, course, hole, sub) {
    const l = this.$('.g-load');
    l.classList.toggle('on', on);
    if (on) { this.$('.g-lcourse').textContent = course || ''; this.$('.g-lhole').textContent = hole || ''; this.$('.g-lsub').textContent = sub || ''; }
  }

  // the leaderboard: rows [{ pos, name, flag, toPar, thru, me }]
  board(rows, title = '') {
    const lb = this.$('.g-lb');
    if (!rows || !rows.length) { lb.innerHTML = ''; return; }
    lb.innerHTML = (title ? `<div class="g-lbt">${esc(title)}</div>` : '') + rows.map((r) => `<div class="g-lbr${r.me ? ' me' : ''}${r.gap ? ' gap' : ''}"><span class="p">${esc(r.pos ?? '')}</span><span class="f">${r.flag || ''}</span><span class="n">${esc(r.name)}</span><b class="${r.toPar < 0 ? 'under' : r.toPar > 0 ? 'over' : ''}">${typeof r.toPar === 'number' ? toParText(r.toPar) : esc(r.toPar)}</b><span class="t">${esc(r.thru ?? '')}</span></div>`).join('');
  }

  // ---------- the hole map ----------
  // drawn once per hole: the tee at the bottom, the green at the top
  mapHole(H) {
    const cv = this.$('.g-map'), W = cv.width, Hh = cv.height;
    // fit the hole's line into the map, turned so it runs up the page
    const g = H.green, ang = Math.atan2(g.x, -g.z);
    const ca = Math.cos(ang), sa = Math.sin(ang);
    const rot = (x, z) => ({ u: x * ca + z * sa, v: -x * sa + z * ca });     // v: along the hole (negative = toward the green)
    let minU = 1e9, maxU = -1e9, minV = 1e9, maxV = -1e9;
    for (let i = 0; i < H.path.n; i += 3) {
      const r = rot(H.path.x[i], H.path.z[i]);
      minU = Math.min(minU, r.u - 45); maxU = Math.max(maxU, r.u + 45); minV = Math.min(minV, r.v - 30); maxV = Math.max(maxV, r.v + 18);
    }
    const sc = Math.min((W - 10) / (maxU - minU), (Hh - 10) / (maxV - minV));
    const cu = (minU + maxU) / 2, cvv = (minV + maxV) / 2;
    const toMap = (x, z) => { const r = rot(x, z); return { x: W / 2 + (r.u - cu) * sc, y: Hh / 2 + (r.v - cvv) * sc }; };
    const fromMap = (px, py) => { const u = (px - W / 2) / sc + cu, v = (py - Hh / 2) / sc + cvv; return { x: u * ca - v * sa, z: u * sa + v * ca }; };
    const base = document.createElement('canvas'); base.width = W; base.height = Hh;
    const c = base.getContext('2d');
    const img = c.createImageData(W, Hh);
    const C = H.T.colors;
    const rgb = (hex) => { const n = parseInt(hex.slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; };
    const pal = [];
    pal[S.tee] = rgb(C.tee); pal[S.fairway] = rgb(C.fairway); pal[S.firstcut] = rgb(C.fringe); pal[S.rough] = rgb(C.rough); pal[S.deep] = rgb(C.deep);
    pal[S.sand] = rgb(C.sand); pal[S.green] = rgb(C.green); pal[S.fringe] = rgb(C.fringe); pal[S.water] = rgb(C.water); pal[S.waste] = rgb(C.waste);
    for (let py = 0; py < Hh; py++) for (let px = 0; px < W; px++) {
      const w = fromMap(px + 0.5, py + 0.5);
      const k = (py * W + px) * 4;
      let col;
      if (w.x < H.bounds.minX || w.x > H.bounds.maxX || w.z < H.bounds.minZ || w.z > H.bounds.maxZ) col = [20, 34, 24];
      else {
        const sv = H.surfFast(w.x, w.z);
        col = pal[sv & 15] || pal[S.rough];
        if (sv & 16) col = [col[0] * 0.55, col[1] * 0.55, col[2] * 0.55];
      }
      img.data[k] = col[0]; img.data[k + 1] = col[1]; img.data[k + 2] = col[2]; img.data[k + 3] = 255;
    }
    c.putImageData(img, 0, 0);
    // trees as dark dots
    c.fillStyle = 'rgba(10,30,14,0.75)';
    for (const t of H.trees) {
      if (t.type === 'gorse') continue;
      const m = toMap(t.x, t.z);
      if (m.x < 0 || m.y < 0 || m.x > W || m.y > Hh) continue;
      c.beginPath(); c.arc(m.x, m.y, Math.max(1, t.r * sc * 0.8), 0, 6.283); c.fill();
    }
    this.mapBase = base; this.toMap = toMap;
  }
  // over the base: the pin, the balls, the aim
  map(o) {
    if (!this.mapBase) return;
    const cv = this.$('.g-map'), c = cv.getContext('2d');
    c.clearRect(0, 0, cv.width, cv.height);
    c.drawImage(this.mapBase, 0, 0);
    const m = this.toMap;
    if (o.pin) {
      const p = m(o.pin.x, o.pin.z);
      c.strokeStyle = '#fff'; c.lineWidth = 1.5;
      c.beginPath(); c.moveTo(p.x, p.y); c.lineTo(p.x, p.y - 12); c.stroke();
      c.fillStyle = '#ffd21f'; c.beginPath(); c.moveTo(p.x, p.y - 12); c.lineTo(p.x + 8, p.y - 9); c.lineTo(p.x, p.y - 6); c.fill();
    }
    if (o.ball && o.aim) {
      const a = m(o.ball.x, o.ball.z), b = m(o.aim.x, o.aim.z);
      c.strokeStyle = 'rgba(255,255,255,0.85)'; c.setLineDash([4, 3]); c.lineWidth = 1.5;
      c.beginPath(); c.moveTo(a.x, a.y); c.lineTo(b.x, b.y); c.stroke(); c.setLineDash([]);
      c.strokeStyle = '#fff'; c.beginPath(); c.arc(b.x, b.y, 4, 0, 6.283); c.stroke();
    }
    for (const bl of o.others || []) {
      const p = m(bl.x, bl.z);
      c.fillStyle = bl.color || '#9cf'; c.beginPath(); c.arc(p.x, p.y, 2.6, 0, 6.283); c.fill();
    }
    if (o.ball) {
      const p = m(o.ball.x, o.ball.z);
      c.fillStyle = '#fff'; c.strokeStyle = '#000'; c.lineWidth = 1;
      c.beginPath(); c.arc(p.x, p.y, 3.4, 0, 6.283); c.fill(); c.stroke();
    }
  }

  // ---------- the scorecard ----------
  card(Rd, on, title = '', hint = 'Press any button to continue') {
    const el = this.$('.g-card');
    el.classList.toggle('on', on);
    if (!on) return;
    const holes = Rd.holes, n = holes.length;
    const pars = holes.map((h) => Rd.course.par[h]);
    const halves = n === 18 ? [[0, 9, 'OUT'], [9, 18, 'IN']] : [[0, n, 'TOT']];
    const cell = (rec, par) => {
      if (!rec) return '<td></td>';
      const d = rec.strokes - par;
      const k = rec.picked ? 'pk' : d <= -2 ? 'eagle' : d === -1 ? 'birdie' : d === 0 ? 'par' : d === 1 ? 'bogey' : 'dbl';
      return `<td><i class="${k}">${rec.picked ? '–' : rec.strokes}</i></td>`;
    };
    let html = `<div class="g-cbox"><div class="g-ctitle">${esc(title || Rd.course.name)}</div>`;
    for (const [a, b, lab] of halves) {
      html += '<table class="g-ctab"><tr><th class="nm">Hole</th>' + holes.slice(a, b).map((h) => `<th>${h + 1}</th>`).join('') + `<th>${lab}</th>${lab === 'IN' ? '<th>TOT</th>' : ''}</tr>`;
      html += '<tr class="par"><td class="nm">Par</td>' + pars.slice(a, b).map((p) => `<td>${p}</td>`).join('') + `<td>${pars.slice(a, b).reduce((x, y) => x + y, 0)}</td>${lab === 'IN' ? `<td>${pars.reduce((x, y) => x + y, 0)}</td>` : ''}</tr>`;
      for (const p of Rd.players) {
        const recs = p.card.slice(a, b);
        const sum = recs.reduce((x, r) => x + (r ? r.strokes : 0), 0);
        const tot = p.card.reduce((x, r) => x + (r ? r.strokes : 0), 0);
        html += `<tr><td class="nm">${p.flag || ''} ${esc(p.name)}</td>` + pars.slice(a, b).map((par, i) => cell(recs[i], par)).join('') + `<td class="sum">${sum || ''}</td>${lab === 'IN' ? `<td class="sum">${tot || ''}</td>` : ''}</tr>`;
      }
      html += '</table>';
    }
    const ms = Rd.format === 'match' ? Rd.matchStatus() : null;
    if (ms && ms.played) {
      const [a, c] = Rd.players;
      html += `<div class="g-cms">${ms.up === 0 ? 'All square' : `${esc((ms.up > 0 ? a : c).name)} ${Math.abs(ms.up)} UP`} · ${ms.left} to play</div>`;
    }
    html += `<div class="g-chint">${esc(hint)}</div></div>`;
    el.innerHTML = html;
  }

  pause(on, buttons = []) {
    const el = this.$('.g-pause');
    el.classList.toggle('on', on);
    if (!on) return;
    const box = this.$('.g-pbtns');
    box.innerHTML = buttons.map((b, i) => `<button type="button" class="soc-btn${i === 0 ? ' primary' : ''}" data-act="${b.act}">${esc(b.label)}</button>`).join('');
    const first = box.querySelector('button');
    if (first) first.focus({ preventScroll: true });
  }
}
