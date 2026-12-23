// The match screen over the 3D view: the score bug with the clock and added time, the name and stamina of the player
// each human controls, the shot and pass power bar, a radar of the whole pitch, banners for goals, cards, set pieces and
// the end of each half, the penalty shoot-out tracker and the replay badge.
import { P } from './sim/core.js';
import { SLOT_CSS } from './view.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const textOn = (bg) => { const v = [1, 3, 5].map((k) => parseInt(bg.slice(k, k + 2), 16)); return (0.299 * v[0] + 0.587 * v[1] + 0.114 * v[2]) / 255 > 0.6 ? '#0b0f18' : '#ffffff'; };

export class SoccerHUD {
  // teams: [{ club, kit }, ...]; names: (idx) => player name
  constructor(teams, o = {}) {
    this.teams = teams;
    this.o = o;
    const el = document.createElement('div');
    el.id = 'socHud';
    const team = (t, side) => `<div class="sh-team" style="${side ? 'flex-direction:row-reverse' : ''}"><i style="background:${t.kit[0]}"></i><span>${esc(t.club.id)}</span></div>`;
    el.innerHTML = `
      <div class="sh-bug">${team(teams[0], 0)}<div class="sh-score"><span data-sc>0 - 0</span></div>${team(teams[1], 1)}<div class="sh-clock"><span data-clk>00:00</span><span class="sh-add" data-add></span></div></div>
      <div class="sh-scorers" data-scorers></div>
      <div class="sh-pens" data-pens><span>${esc(teams[0].club.id)}</span><div class="dots" data-d0></div><b data-psc>0 - 0</b><div class="dots" data-d1></div><span>${esc(teams[1].club.id)}</span></div>
      <div class="sh-msg" data-msg></div>
      <div class="sh-power" data-pow><i></i></div>
      <canvas class="sh-radar" data-radar width="360" height="234"></canvas>
      <div class="sh-replay" data-replay>▶ REPLAY</div>
      <div class="sh-sub" data-sub></div>
      <div class="sh-btns"><button type="button" data-pause aria-label="Pause">⏸</button></div>
      <div class="sh-wipe" data-wipe></div>`;
    document.body.appendChild(el);
    this.el = el;
    const q = (s) => el.querySelector(s);
    this.$ = { sc: q('[data-sc]'), clk: q('[data-clk]'), add: q('[data-add]'), msg: q('[data-msg]'), pow: q('[data-pow]'), powI: q('[data-pow] i'), radar: q('[data-radar]'), replay: q('[data-replay]'), sub: q('[data-sub]'), pens: q('[data-pens]'), psc: q('[data-psc]'), d0: q('[data-d0]'), d1: q('[data-d1]'), scorers: q('[data-scorers]'), wipe: q('[data-wipe]'), pause: q('[data-pause]') };
    this.g = this.$.radar.getContext('2d');
    this.tags = [];
    this.msgT = 0;
    this.radarT = 0;
    this.scorersT = 0;
    this.$.pause.addEventListener('click', () => { if (this.o.onPause) this.o.onPause(); });
    this.last = {};
  }
  show(on = true) { this.el.classList.toggle('show', on); }
  setRadar(on) { this.$.radar.style.display = on ? '' : 'none'; }
  dispose() { this.el.remove(); for (const t of this.tags) t.el.remove(); }

  // A banner in the middle of the screen
  message(text, sub = '', cls = '', dur = 2.2) {
    const m = this.$.msg;
    m.className = `sh-msg ${cls}`;
    m.innerHTML = `${esc(text)}${sub ? `<small>${esc(sub)}</small>` : ''}`;
    void m.offsetWidth;
    m.classList.add('show');
    this.msgT = dur;
  }
  wipe() { const w = this.$.wipe; w.classList.remove('go'); void w.offsetWidth; w.classList.add('go'); }
  replay(on) { this.$.replay.classList.toggle('show', !!on); }
  sub(teamName, outName, inName) {
    const s = this.$.sub;
    s.innerHTML = `<span>${esc(teamName)} substitution</span><span class="in">▲ ${esc(inName)}</span><span class="out">▼ ${esc(outName)}</span>`;
    s.classList.add('show');
    clearTimeout(this.subTO);
    this.subTO = setTimeout(() => s.classList.remove('show'), 3500);
  }
  // Goal scorers under the score bug for a few seconds after each goal (and at half-time)
  showScorers(goals, dur = 6) {
    const side = (k) => goals.filter((g) => g.side === k).map((g) => `${esc(g.name)} ${g.min}'${g.pen ? ' (P)' : ''}${g.own ? ' (OG)' : ''}`).join(', ');
    const a = side(0), b = side(1);
    this.$.scorers.innerHTML = `${a ? `<div>⚽ ${this.teams[0].club.id}: ${a}</div>` : ''}${b ? `<div>⚽ ${this.teams[1].club.id}: ${b}</div>` : ''}`;
    this.$.scorers.classList.add('show');
    this.scorersT = dur;
  }

  // Every frame. snap: the latest engine snapshot; view: for screen positions; info: { names, stamina, humans }
  update(dt, snap, view, info = {}) {
    if (!snap) return;
    const $ = this.$;
    const rep = !!view.replaying || !!info.celebrating;     // replays and goal celebrations: the picture only
    if (rep !== this.last.rep) { this.last.rep = rep; this.el.classList.toggle('replaying', rep); }
    const sc = `${snap.sc[0]} - ${snap.sc[1]}`;
    if (sc !== this.last.sc) { $.sc.textContent = sc; this.last.sc = sc; }
    const clk = info.clock || '';
    if (clk !== this.last.clk) { $.clk.textContent = clk; this.last.clk = clk; }
    const add = snap.add && info.inAdded ? `+${snap.add}` : snap.add && info.addShown ? `+${snap.add}` : '';
    if (add !== this.last.add) { $.add.textContent = add; this.last.add = add; }
    if (this.msgT > 0) { this.msgT -= dt; if (this.msgT <= 0) $.msg.classList.remove('show'); }
    if (this.scorersT > 0) { this.scorersT -= dt; if (this.scorersT <= 0) $.scorers.classList.remove('show'); }
    // power bar: the first human on this device who is charging a kick
    let pw = 0;
    for (const s of info.localSlots || []) { const v = snap.ch && snap.ch[s]; if (v > pw) pw = v; }
    const rs = snap.rs;
    if (!pw && rs && rs.pw) pw = rs.pw;
    $.pow.classList.toggle('show', pw > 0.01);
    if (pw > 0.01) $.powI.style.width = `${Math.round(Math.min(1, pw) * 100)}%`;
    // shoot-out tracker
    const so = snap.so;
    $.pens.classList.toggle('show', !!so);
    if (so) {
      const key = JSON.stringify(so.k);
      if (key !== this.last.pens) {
        this.last.pens = key;
        const dots = (arr) => { const n = Math.max(5, arr.length); let h = ''; for (let i = 0; i < n; i++) h += `<i class="${arr[i] === 1 || arr[i] === true ? 'y' : arr[i] === 0 || arr[i] === false ? 'n' : ''}"></i>`; return h; };
        $.d0.innerHTML = dots(so.k[0]); $.d1.innerHTML = dots(so.k[1]);
        $.psc.textContent = `${so.sc[0]} - ${so.sc[1]}`;
      }
    }
    // name and stamina over each player a human on this device controls
    const hu = snap.hu || {};
    const want = (info.localSlots || []).filter((s) => hu[s] != null && hu[s] >= 0 && !view.replaying && !info.hideTags);
    while (this.tags.length < want.length) {
      const t = document.createElement('div');
      t.className = 'sh-tag';
      t.innerHTML = '<b></b><div class="stam"><i></i></div>';
      this.el.appendChild(t);
      this.tags.push({ el: t, b: t.querySelector('b'), i: t.querySelector('i'), idx: -1 });
    }
    this.tags.forEach((t, k) => {
      const slot = want[k];
      if (slot == null) { t.el.style.display = 'none'; return; }
      const idx = hu[slot];
      const hp = view.headPos(idx);
      if (!hp) { t.el.style.display = 'none'; return; }
      const sp = view.screenPos(hp);
      if (!sp.front || sp.x < -0.1 || sp.x > 1.1 || sp.y < -0.1 || sp.y > 1.1) { t.el.style.display = 'none'; return; }
      t.el.style.display = '';
      t.el.style.left = `${(sp.x * 100).toFixed(2)}%`;
      t.el.style.top = `${(sp.y * 100).toFixed(2)}%`;
      if (t.idx !== idx) { t.idx = idx; t.b.textContent = info.names ? info.names(idx) : ''; t.b.style.borderBottom = `2px solid ${SLOT_CSS[slot % SLOT_CSS.length]}`; }
      const st = info.stamina ? info.stamina(idx) : 1;
      t.i.style.width = `${Math.round(st * 100)}%`;
    });
    // radar, ten times a second
    this.radarT -= dt;
    if (this.radarT <= 0 && $.radar.style.display !== 'none') { this.radarT = 0.1; this.drawRadar(snap, hu, info); }
  }
  drawRadar(snap, hu, info) {
    const g = this.g, W = 360, H = 234;
    g.clearRect(0, 0, W, H);
    const sx = (x) => (x / (2 * P.HALF_L) + 0.5) * W, sz = (z) => (z / (2 * P.HALF_W) + 0.5) * H;
    g.strokeStyle = 'rgba(255,255,255,0.45)'; g.lineWidth = 2;
    g.strokeRect(2, 2, W - 4, H - 4);
    g.beginPath(); g.moveTo(W / 2, 2); g.lineTo(W / 2, H - 2); g.stroke();
    g.beginPath(); g.arc(W / 2, H / 2, P.CIRCLE / (2 * P.HALF_L) * W, 0, Math.PI * 2); g.stroke();
    const bw = P.BOX_L / (2 * P.HALF_L) * W, bh = 2 * P.BOX_HALF / (2 * P.HALF_W) * H;
    g.strokeRect(2, (H - bh) / 2, bw, bh); g.strokeRect(W - 2 - bw, (H - bh) / 2, bw, bh);
    const cols = info.radarColors || ['#35a7ff', '#ff4d5e'];
    const humans = new Set(Object.values(hu));
    const p = snap.p;
    for (let i = 0; i < p.length / 9; i++) {
      const o = i * 9;
      if (p[o + 8] & 2) continue;
      const x = sx(p[o]), z = sz(p[o + 1]);
      g.fillStyle = cols[i < 11 ? 0 : 1];
      g.beginPath(); g.arc(x, z, humans.has(i) ? 9 : 6.5, 0, Math.PI * 2); g.fill();
      if (humans.has(i)) { g.strokeStyle = '#fff'; g.lineWidth = 2.5; g.stroke(); }
    }
    g.fillStyle = '#ffffff';
    g.beginPath(); g.arc(sx(snap.b[0]), sz(snap.b[2]), 5, 0, Math.PI * 2); g.fill();
    g.strokeStyle = '#000'; g.lineWidth = 1.5; g.stroke();
  }
}
export { esc, textOn };
