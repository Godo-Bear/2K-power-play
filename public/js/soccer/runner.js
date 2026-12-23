// Runs one football match on this device: the engine at a fixed 60 steps a second, the 3D view smoothed between steps,
// the controls, the match screen, the sounds, the goal celebrations and replays, half-time and full-time, substitutions
// and the pause menu. The modes (kick off, career, season, draft, manager, practice) all start matches through this.
import { Match } from './sim/match.js';
import { NetMatch } from './netmatch.js';
import { STEP, P } from './sim/core.js';
import { SoccerView } from './view.js';
import { SoccerHUD, esc } from './hud.js';
import { SoccerControls, ACTIONS, ACTION_NAME, keyName, loadBindings, saveBindings, defaultBindings, setMouse } from './controls.js';
import { captureMouse } from '../mousebind.js';
import { sfx } from '../audio.js';

// Radar dots must stand out on the dark green and from each other: the brightest of each kit's colours
const lum = (c) => { const v = [1, 3, 5].map((k) => parseInt(c.slice(k, k + 2), 16) / 255); return 0.299 * v[0] + 0.587 * v[1] + 0.114 * v[2]; };
const hue = (c) => { const [r, g, b] = [1, 3, 5].map((k) => parseInt(c.slice(k, k + 2), 16) / 255); const mx = Math.max(r, g, b), mn = Math.min(r, g, b); if (mx === mn) return -1; const d = mx - mn; const h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4; return (h * 60 + 360) % 360; };
function radarPick(kit) { const c = [kit[0], kit[3], kit[1]].filter((x) => /^#[0-9a-f]{6}$/i.test(x || '')); return c.find((x) => lum(x) > 0.32) || '#e8eef8'; }
function radarPair(a, b) {
  let x = radarPick(a), y = radarPick(b);
  const close = (p, q) => { const hp = hue(p), hq = hue(q); const dh = hp < 0 || hq < 0 ? (hp === hq ? 0 : 180) : Math.min(Math.abs(hp - hq), 360 - Math.abs(hp - hq)); return dh < 40 && Math.abs(lum(p) - lum(q)) < 0.25; };
  if (close(x, y)) { x = '#35a7ff'; y = '#ff4d5e'; }
  return [x, y];
}
const PAD_NAME = ['A', 'B', 'X', 'Y', 'LB', 'RB', 'LT', 'RT', 'Back', 'Start', 'L3', 'R3', '↑', '↓', '←', '→'];
const RESTART_TEXT = { corner: 'CORNER', goalkick: 'GOAL KICK', throwin: 'THROW-IN', freekick: 'FREE KICK', penalty: 'PENALTY!' };

export class SoccerRunner {
  // ctx: { renderer, envTex, lite, shadows, touchEl }
  // cfg: { home, away (team setups for the engine), halfLen, humans: { slot: side }, localSlots: [slots on this device],
  //        knockout, practice, lock, seed, replays, time, title, radar, onEnd(result, match), onQuit() }
  constructor(ctx, cfg) {
    this.ctx = ctx;
    this.cfg = cfg;
    this.localSlots = cfg.localSlots || Object.keys(cfg.humans || {}).map(Number);
    const mo = {
      home: cfg.home, away: cfg.away, halfLen: cfg.halfLen || 240, humans: cfg.humans || {}, knockout: !!cfg.knockout,
      practice: cfg.practice || null, lock: cfg.lock, seed: cfg.seed, replays: cfg.replays !== false, noExtra: !!cfg.noExtra,
      // online the server's match decides (easy for both), so both sides get the same help
      assist: cfg.netRoom ? undefined : cfg.assist,
    };
    // online (cfg.netRoom): the server plays the match, this screen draws it and sends the controls
    this.net = !!cfg.netRoom;
    this.match = this.net ? new NetMatch(mo, cfg.netRoom) : new Match(mo);
    this.view = new SoccerView({ renderer: ctx.renderer, envTex: ctx.envTex, lite: ctx.lite, shadows: ctx.shadows, teams: [cfg.home, cfg.away], time: cfg.time || 'night' });
    const mySide = this.localSlots.length ? (cfg.humans[this.localSlots[0]] ?? 0) : 0;
    this.mySide = mySide;
    this.view.userSide = mySide;
    this.hud = new SoccerHUD([cfg.home, cfg.away], { onPause: () => this.pause() });
    this.hud.setRadar(cfg.radar !== false);
    this.controls = new SoccerControls(ctx.touchEl);
    this.controls.slots = Math.max(1, this.localSlots.length);
    this.camModes = ['broadcast', 'tele', 'end'];
    this.camMode = cfg.camMode || 'broadcast';
    this.acc = 0;
    this.prev = this.cur = this.match.snap();
    this.phase = 'intro';
    this.introT = 0;
    this.goalSeq = null;
    this.timers = [];
    this.screenT = 0;
    this.crowdT = 0;
    this.songT = 25 + Math.random() * 30;
    this.overlay = null;
    this.disposed = false;
    this.started = false;
    this.goalLog = [];
  }

  start() {
    this.controls.start();
    this.controls.setTouchVisible(false);
    this.hud.show(true);
    const H = this.cfg.home.club, A = this.cfg.away.club;
    if (this.cfg.practice) {
      this.hud.message({ free: 'FREE PRACTICE', freekick: 'FREE KICKS', penalty: 'PENALTIES' }[this.cfg.practice.kind] || 'PRACTICE', 'Pause to finish', '', 2.5);
      this.introT = 5.2;
    } else this.hud.message(`${H.name} v ${A.name}`, `${H.stadium || ''}${this.cfg.title ? ' · ' + this.cfg.title : ''}`, '', 5);
    this.view.setSpecial('intro', 6);
    this.view.snapCam = true;
    sfx.crowdLevel(0.45);
    this.started = true;
  }

  // ---------- The loop ----------
  frame(dt) {
    if (this.disposed) return;
    dt = Math.min(dt, 0.1);
    const c = this.controls;
    if (c.takePause()) {
      if (this.phase === 'match' || this.phase === 'intro') { if (!this.goalSeq || this.goalSeq.stage === 'celebrate') this.pause(); }
      else if (this.overlay === 'pause') this.resume();
      else if (this.overlay === 'subs') this.overlayAction('subsDone');
      else if (this.overlay === 'controls') this.overlayAction('back');
      else if (this.overlay === 'confirm') this.overlayAction('noquit');
    }
    if (c.takeCam()) this.cycleCam();
    if (this.overlay) this.padOverlay();
    if (!this.net && (this.phase === 'paused' || this.phase === 'break' || this.phase === 'over')) {
      // the picture holds still behind the menu, the crowd still moves
      this.view.stadium.update(dt, this.view.time += dt, { hype: 0.2 });
      this.view.render();
      return;
    }
    if (this.phase === 'intro') {
      this.introT += dt;
      if (this.introT > 6 || (this.introT > 0.8 && c.takeAny())) this.kickOff();
    }
    let u = 1;
    if (this.net) {
      // online: the controls go to the server (none while a menu is open), its snapshots come back
      const pk = this.readInputs();
      this.match.send(this.overlay || this.phase !== 'match' ? null : pk[this.localSlots[0]], performance.now() / 1000);
      const f = this.match.advance(dt);
      if (f) { this.prev = f.a; this.cur = f.b; u = f.u; for (const e of f.ev) this.onEvent(e); }
    } else {
      // the engine
      this.acc += dt;
      let packets = null, n = 0;
      while (this.acc >= STEP && n < 8) {
        if (!packets) packets = this.readInputs();
        this.match.step(n === 0 ? packets : this.withoutTaps(packets));
        n++;
        this.acc -= STEP;
        this.prev = this.cur;
        this.cur = this.match.snap();
        for (const e of this.match.drain()) this.onEvent(e);
        if (this.phase !== 'match' && this.phase !== 'intro') break;
      }
      if (n >= 8) this.acc = 0;
      u = Math.min(1, this.acc / STEP);
    }
    // timed things (banners after a whistle and so on)
    for (const t of this.timers) t.t -= dt;
    const due = this.timers.filter((t) => t.t <= 0);
    this.timers = this.timers.filter((t) => t.t > 0);
    for (const t of due) t.fn();
    this.goalFlow(dt);
    // touch buttons follow who has the ball
    const s = this.cur;
    const own = s.b[7] >= 0 ? s.b[7] : s.b[8];
    c.setContext(own >= 0 && (own < 11 ? 0 : 1) === this.mySide);
    c.setTouchVisible(this.phase === 'match' && !this.view.replaying && !this.overlay);
    // draw
    this.view.setSnap(this.prev, this.cur, u);
    this.view.frame(dt, { camMode: this.camMode, hideMarkers: this.phase === 'intro' });
    const m = this.match;
    this.hud.update(dt, this.cur, this.view, {
      clock: this.cfg.practice ? 'PRACTICE' : m.clockText(), addShown: m.clock > m.halfEnd() - 60, inAdded: m.clock >= m.halfEnd(), localSlots: this.localSlots,
      names: (idx) => { const p = m.players[idx]; return p ? `${p.d.num ?? ''} ${p.d.last}` : ''; },
      stamina: (idx) => { const p = m.players[idx]; return p ? Math.max(0, Math.min(1, p.stamina ?? 1)) : 1; },
      radarColors: this.radarColors || (this.radarColors = radarPair(this.cfg.home.kit, this.cfg.away.kit)), hideTags: this.phase === 'intro' || !!this.goalSeq || m.state === 'goal',
      celebrating: !!this.goalSeq,
    });
    this.view.render();
    // the big screens and the crowd's noise
    this.screenT -= dt;
    if (this.screenT <= 0) { this.screenT = 0.5; this.drawScreens(); }
    this.crowdT -= dt;
    if (this.crowdT <= 0) { this.crowdT = 0.3; sfx.crowdLevel(this.view.hype); }
    this.songT -= dt;
    if (this.songT <= 0) { this.songT = 40 + Math.random() * 50; if (m.state === 'play') sfx.song(); }
  }
  readInputs() {
    const pk = this.controls.read(this.view.camForward());
    const out = {};
    this.localSlots.forEach((slot, k) => { if (pk[k]) out[slot] = pk[k]; });
    return out;
  }
  withoutTaps(packets) {
    const o = {};
    for (const k of Object.keys(packets)) o[k] = { ...packets[k], t: 0 };
    return o;
  }
  kickOff() {
    if (this.phase !== 'intro') return;
    this.phase = 'match';
    this.view.special = null;
    this.view.cut = 1;
    this.match.begin();
    this.controls.takeAny();
  }
  later(t, fn) { this.timers.push({ t, fn }); }
  cycleCam() {
    const i = this.camModes.indexOf(this.camMode);
    this.camMode = this.camModes[(i + 1) % this.camModes.length];
    this.view.cut = 1;
    this.hud.message(`Camera: ${this.camName()}`, '', '', 1.2);
  }
  camName() { return { broadcast: 'Broadcast', tele: 'Tele', end: 'Behind the play' }[this.camMode]; }
  name(idx) { const p = this.match.players[idx]; return p ? p.d.last : ''; }
  teamName(side) { return this.cfg[side === 0 ? 'home' : 'away'].club.name; }
  drawScreens() {
    const H = this.cfg.home, A = this.cfg.away;
    const tx = (c) => { const v = [1, 3, 5].map((k) => parseInt(c.slice(k, k + 2), 16)); return (0.299 * v[0] + 0.587 * v[1] + 0.114 * v[2]) / 255 > 0.6 ? '#0b0f18' : '#ffffff'; };
    this.view.stadium.drawScreens({ color: H.kit[0], text: tx(H.kit[0]), id: H.club.id }, { color: A.kit[0], text: tx(A.kit[0]), id: A.club.id }, this.match.score, this.match.clockText());
  }

  // ---------- What happens in the match ----------
  onEvent(e) {
    const m = this.match, hud = this.hud;
    this.view.onEvent(e);
    switch (e.k) {
      case 'kick': sfx.kick(Math.min(1, (e.s || 10) / 30)); break;
      case 'header': sfx.thud(); break;
      case 'control': case 'touch': if (Math.random() < 0.5) sfx.touch(); break;
      case 'block': case 'tackleWon': sfx.thud(); break;
      case 'save': case 'fingertip': sfx.glove(); if (e.k === 'save' && e.shot) sfx.ooh(); break;
      case 'woodwork': sfx.clang(); sfx.ooh(); hud.message(e.bar ? 'OFF THE BAR!' : 'OFF THE POST!', '', '', 1.6); break;
      case 'net': sfx.netHit(); break;
      case 'whistle':
        if (e.long) sfx.whistleEnd(e.end === 2 || e.end === 4 ? 3 : 2);
        else if (e.foul || e.kind === 'kickoff' || e.kind === 'penalty' || e.kind == null) sfx.whistleShort();
        break;
      case 'goal': this.onGoal(e); break;
      case 'foul':
        if (e.pen) hud.message('PENALTY!', `Foul by ${this.name(e.p)}`, 'red', 2.4);
        else hud.message('FOUL', this.name(e.p), '', 1.4);
        if (m.players[e.p] && (m.players[e.p].team.side === 0)) sfx.boo(); else sfx.clap(2);
        break;
      case 'card': {
        const p = m.players[e.p];
        const t = e.card === 'yellow' ? 'YELLOW CARD' : e.card === 'second' ? 'SECOND YELLOW — RED CARD' : 'RED CARD';
        this.later(0.9, () => hud.message(t, `${p ? p.d.first + ' ' + p.d.last : ''} · ${p ? p.team.name : ''}`, e.card === 'yellow' ? 'yellow' : 'red', 2.6));
        if (p && p.team.side === 0) this.later(1, () => sfx.boo()); else this.later(1, () => sfx.clap(4));
        break;
      }
      case 'offside': hud.message('OFFSIDE', this.name(e.p), '', 1.6); break;
      case 'advantage': hud.message('ADVANTAGE', '', '', 1.2); break;
      case 'added': hud.message(`+${e.n} MIN`, 'Added time', '', 2.2); break;
      case 'restart':
        if (e.shootout) break;
        if (RESTART_TEXT[e.kind] && e.kind !== 'throwin') hud.message(e.indirect ? 'INDIRECT FREE KICK' : RESTART_TEXT[e.kind], this.teamName(e.side), e.kind === 'penalty' ? 'red' : '', e.kind === 'penalty' ? 2.2 : 1.4);
        break;
      case 'halftime': this.later(2.2, () => this.openBreak(e.half >= 3 ? 'EXTRA TIME · HALF TIME' : 'HALF TIME')); break;
      case 'secondHalf':
        if (this.net && (this.overlay === 'break' || this.phase === 'break')) { this.closeOverlay(); this.phase = 'match'; this.clearInput(); }
        hud.message(e.half === 2 ? 'SECOND HALF' : e.half === 3 ? 'EXTRA TIME' : 'EXTRA TIME · SECOND HALF', '', '', 2); hud.wipe(); break;
      case 'left': hud.message(`${String(e.name || 'A player').toUpperCase()} ${e.why || 'LEFT'}`, 'The computer has taken over', '', 3); break;
      case 'fulltime': hud.message('FULL TIME', `${this.teamName(0)} ${m.score[0]} - ${m.score[1]} ${this.teamName(1)}`, '', 3); this.later(3.2, () => m.resume()); break;
      case 'extratime': this.later(0.5, () => this.openBreak('EXTRA TIME')); break;
      case 'shootout': hud.message('PENALTY SHOOT-OUT', '', '', 3); hud.wipe(); break;
      case 'penResult':
        if (e.res === 'goal' || e.res === true || e.res === 1) { sfx.netHit(); sfx.roar(e.side === 0 ? 0.7 : 0.35); hud.message('SCORED', this.name(e.p), '', 1.4); }
        else { sfx.ooh(); hud.message(e.res === 'saved' ? 'SAVED!' : 'MISSED!', this.name(e.p), '', 1.4); }
        break;
      case 'sub': hud.sub(this.teamName(e.side), e.out, e.in); break;
      case 'subQueued': if (e.side === this.mySide) hud.message('SUBSTITUTION READY', 'At the next stoppage', '', 1.6); break;
      case 'over': this.later(e.pens ? 2.5 : 0.5, () => this.openFinal()); break;
      default: break;
    }
  }
  onGoal(e) {
    const hud = this.hud;
    // who scored and who made it, by id now (a substitution later puts someone else in the same place)
    const sc = this.match.players[e.scorer], as = e.assist >= 0 ? this.match.players[e.assist] : null;
    this.goalLog.push({ side: e.side, own: e.own, pen: e.pen, min: e.min, id: sc ? sc.d.id : null, name: sc ? `${sc.d.first[0]}. ${sc.d.last}` : e.name, club: sc ? sc.team.club.id : null, assistId: as ? as.d.id : null, assistName: as ? `${as.d.first[0]}. ${as.d.last}` : null });
    const extra = e.own ? ' (OG)' : e.pen ? ' (pen)' : '';
    hud.message('GOAL!', `${e.name}${extra} ${e.min}'  ·  ${this.teamName(e.side)}`, 'goal', 4);
    sfx.roar(e.side === 0 ? 1 : 0.45);
    if (e.side === 1) setTimeout(() => sfx.groan(), 400);
    this.view.setSpecial('celebrate', 4.4, e.scorer >= 0 ? e.scorer : null);
    this.goalSeq = { t: 0, stage: 'celebrate', goalX: Math.sign(this.cur.b[0] || 1) * P.HALF_L };
    this.controls.takeAny();
    this.later(5, () => hud.showScorers(this.match.goals));
  }
  goalFlow(dt) {
    const g = this.goalSeq;
    if (!g) return;
    g.t += dt;
    const press = this.controls.takeAny();
    if (g.stage === 'celebrate') {
      if (g.t > 4.4 || (g.t > 1.5 && press)) {
        if (this.cfg.replays !== false && this.view.startReplay(g.goalX, 5.5)) { g.stage = 'replay'; g.t = 0; this.hud.replay(true); this.hud.wipe(); }
        else this.endGoal();
      }
    } else if (g.stage === 'replay') {
      if (!this.view.replaying || (g.t > 0.6 && press)) { this.view.skipReplay(); this.hud.replay(false); this.hud.wipe(); this.endGoal(); }
    }
  }
  endGoal() {
    this.goalSeq = null;
    this.view.special = null;
    this.view.cut = 1;
    this.match.resume();
  }

  // ---------- Menus during the match ----------
  pause() {
    if (this.phase !== 'match' && this.phase !== 'intro') return;
    this.pausedFrom = this.phase;
    this.phase = 'paused';
    this.openOverlay('pause', `
      <h2>Paused</h2>
      <p class="hint">${esc(this.teamName(0))} ${this.match.score[0]} - ${this.match.score[1]} ${esc(this.teamName(1))} · ${esc(this.match.clockText())}${this.net ? ' · online: the match goes on while this menu is open' : ''}</p>
      <div class="soc-row" style="flex-direction:column;align-items:stretch">
        <button type="button" class="soc-btn primary" data-a="resume">Resume</button>
        <button type="button" class="soc-btn" data-a="cam">Camera: ${this.camName()}</button>
        ${this.canSub() ? '<button type="button" class="soc-btn" data-a="subs">Substitutions</button>' : ''}
        <button type="button" class="soc-btn" data-a="controls">Controls</button>
        <button type="button" class="soc-btn danger" data-a="quit">${this.cfg.quitText || 'Quit match'}</button>
      </div>`);
  }
  resume() {
    this.closeOverlay();
    this.phase = this.pausedFrom || 'match';
    this.acc = 0;
    this.clearInput();
  }
  // buttons pressed in a menu must not become a pass or a shot when play goes on
  clearInput() { this.controls.taps.fill(0); this.controls.takeAny(); }
  canSub() { return this.localSlots.length > 0 && !this.cfg.practice && this.match.teams[this.mySide].subsLeft > 0 && this.match.state !== 'shootout' && this.match.state !== 'over'; }
  openBreak(title) {
    this.phase = 'break';
    this.breakTitle = title;
    const m = this.match;
    this.openOverlay('break', `
      <h2>${esc(title)}</h2>
      ${this.scoreBlock()}
      ${this.statsBlock()}
      <div class="soc-row end">
        ${this.canSub() ? '<button type="button" class="soc-btn" data-a="subs">Substitutions</button>' : ''}
        <button type="button" class="soc-btn primary" data-a="continue">${this.net ? 'Back to the pitch' : m.state === 'halftime' ? 'Start the second half' : 'Continue'}</button>
      </div>
      ${this.net ? '<p class="hint" style="text-align:right">Online: play starts again in a few seconds.</p>' : ''}`);
  }
  openFinal() {
    this.phase = 'over';
    const m = this.match, r = m.result || { score: m.score, winner: -1 };
    const all = [...m.teams[0].on, ...m.teams[1].on, ...m.teams[0].subsDone.map((s) => ({ d: s.out, st: s.st, team: m.teams[0] })), ...m.teams[1].subsDone.map((s) => ({ d: s.out, st: s.st, team: m.teams[1] }))];
    const motm = all.filter((p) => p.st && p.st.rating).sort((a, b) => b.st.rating - a.st.rating)[0];
    const mine = m.teams[this.mySide];
    const rows = [...mine.on, ...mine.subsDone.map((s) => ({ d: s.out, st: s.st, role: s.out.pos }))].filter((p) => p.st && p.st.mins >= 1)
      .map((p) => `<tr><td>${esc(p.role || p.d.pos)}</td><td>${esc(p.d.first)} ${esc(p.d.last)}</td><td class="n">${p.st.goals || ''}</td><td class="n">${p.st.assists || ''}</td><td class="n"><b>${(p.st.rating || 0).toFixed(1)}</b></td></tr>`).join('');
    this.openOverlay('final', `
      <h2>Full time</h2>
      ${this.scoreBlock(r.pens)}
      ${motm ? `<p class="hint">Player of the match: <b>${esc(motm.d.first)} ${esc(motm.d.last)}</b> (${esc(motm.team.name)}) · ${motm.st.rating.toFixed(1)}</p>` : ''}
      <div class="soc-cols">
        <div>${this.statsBlock()}</div>
        ${this.localSlots.length ? `<div><h3>Your ratings</h3><table class="soc-table"><tr><th>Pos</th><th>Player</th><th class="n">G</th><th class="n">A</th><th class="n">Rating</th></tr>${rows}</table></div>` : ''}
      </div>
      <div class="soc-row end"><button type="button" class="soc-btn primary" data-a="done">Continue</button></div>`);
    sfx.crowdLevel(0.3);
  }
  scoreBlock(pens) {
    const m = this.match, H = this.cfg.home.club, A = this.cfg.away.club;
    const crest = (c) => `<span class="soc-crest sm shape-${c.crest.shape}" style="background:${c.crest.bg};border-color:${c.crest.fg};color:${c.crest.fg}">${c.crest.symbol}</span>`;
    const side = (k) => m.goals.filter((g) => g.side === k).map((g) => `${esc(g.name)} ${g.min}'${g.pen ? ' (P)' : ''}${g.own ? ' (OG)' : ''}`).join('<br>');
    const nm = (c) => `<span><b class="nm-l">${esc(c.name)}</b><b class="nm-s">${esc(c.id)}</b></span>`;
    return `<div class="soc-final">${crest(H)}${nm(H)}<span>${m.score[0]} - ${m.score[1]}</span>${nm(A)}${crest(A)}</div>
      ${pens ? `<p class="hint" style="text-align:center">Penalties ${pens[0]} - ${pens[1]}</p>` : ''}
      <div class="soc-goals"><div>${side(0)}</div><div>${side(1)}</div></div>`;
  }
  statsBlock() {
    const m = this.match, a = m.teams[0].stats, b = m.teams[1].stats;
    const pt = a.poss + b.poss || 1;
    const row = (k, x, y, pct) => `<div class="v l">${x}</div><div class="k">${k}</div><div class="v">${y}</div>${pct != null ? `<div class="soc-bar2"><i style="width:${pct}%;background:${this.cfg.home.kit[0]}"></i><i style="flex:1;background:${this.cfg.away.kit[0]}"></i></div>` : ''}`;
    const acc = (s) => (s.passes ? Math.round(s.passOk / s.passes * 100) : 0);
    return `<div class="soc-stats">
      ${row('Possession', Math.round(a.poss / pt * 100) + '%', Math.round(b.poss / pt * 100) + '%', a.poss / pt * 100)}
      ${row('Shots', a.shots, b.shots)}${row('On target', a.sot, b.sot)}${row('Expected goals', a.xg.toFixed(1), b.xg.toFixed(1))}
      ${row('Passes', a.passes, b.passes)}${row('Pass accuracy', acc(a) + '%', acc(b) + '%')}${row('Tackles', a.tackles, b.tackles)}
      ${row('Fouls', a.fouls, b.fouls)}${row('Yellow cards', a.yellow, b.yellow)}${row('Red cards', a.red, b.red)}
      ${row('Corners', a.corners, b.corners)}${row('Offsides', a.offsides, b.offsides)}${row('Saves', a.saves, b.saves)}
    </div>`;
  }
  openSubs(back) {
    const m = this.match, side = this.mySide, t = m.teams[side];
    const locked = Object.values(this.cfg.lock || {});      // the player you are (career) stays on
    let pick = null;
    const draw = () => {
      const queued = m.subQueue.filter((q) => q.side === side);
      const on = t.on.map((p, i) => ({ p, i })).filter(({ p }) => !p.off);
      this.openOverlay('subs', `
        <h2>Substitutions</h2>
        <p class="hint">${t.subsLeft} left${queued.length ? ` · ${queued.length} waiting for the next stoppage` : ''}. Pick a player to take off, then one from the bench.</p>
        <div class="soc-cols">
          <div><h3>On the pitch</h3>${on.map(({ p, i }) => `<button type="button" class="soc-btn" style="display:flex;width:100%;justify-content:space-between;margin-bottom:6px;${pick === i ? 'border-color:#3dff7a;background:rgba(61,255,122,0.15)' : ''}" data-out="${i}" ${queued.some((q) => q.slot === i) || locked.includes(p.d.id) ? 'disabled' : ''}><span>${esc(p.role)} · ${esc(p.d.last)}</span><span>${Math.round((p.stamina ?? 1) * 100)}%${p.yellow ? ' 🟨' : ''}</span></button>`).join('')}</div>
          <div><h3>Bench</h3>${t.bench.map((r, bi) => `<button type="button" class="soc-btn" style="display:flex;width:100%;justify-content:space-between;margin-bottom:6px" data-in="${bi}" ${pick == null || queued.some((q) => q.id === r.id) ? 'disabled' : ''}><span>${esc(r.pos)} · ${esc(r.last)}</span><span class="soc-ovr">${r.ovr}</span></button>`).join('') || '<p class="hint">No one left on the bench.</p>'}</div>
        </div>
        <div class="soc-row end"><button type="button" class="soc-btn primary" data-a="subsDone">Done</button></div>`, (el) => {
        el.querySelectorAll('[data-out]').forEach((b) => b.addEventListener('click', () => { pick = +b.dataset.out; draw(); }));
        el.querySelectorAll('[data-in]').forEach((b) => b.addEventListener('click', () => {
          if (pick == null) return;
          if (m.substitute(side, pick, +b.dataset.in)) sfx.select();
          pick = null;
          if (t.subsLeft <= 0) back(); else draw();
        }));
      });
      this.subsBack = back;
    };
    draw();
  }
  openControls(back) {
    const b = loadBindings();
    this.openOverlay('controls', `
      <h2>Controls</h2>
      <p class="hint">Click a box, then press the new key or controller button. In the Mouse column, click any mouse button, scroll up or down, or press the scroll wheel in (Delete clears it). Esc cancels.</p>
      <table class="soc-table"><tr><th>Action</th><th>Keyboard</th><th>Mouse</th><th>Controller</th></tr>
        <tr><td>Move</td><td>WASD / arrows</td><td>—</td><td>Left stick</td></tr>
        ${ACTIONS.map((a) => `<tr><td>${esc(ACTION_NAME[a])}</td><td><button type="button" class="soc-btn" data-rk="${a}">${esc(keyName(b.keys[a]))}</button></td><td><button type="button" class="soc-btn" data-rm="${a}">${esc(b.mouse[a] ? keyName(b.mouse[a]) : '—')}</button></td><td><button type="button" class="soc-btn" data-rp="${a}">${PAD_NAME[b.pad[a]] || b.pad[a]}</button>${a === 'skill' ? ' / right stick' : ''}</td></tr>`).join('')}
        <tr><td>Pause</td><td>Esc / P</td><td>—</td><td>Start</td></tr><tr><td>Camera</td><td>C</td><td>—</td><td>Back</td></tr>
      </table>
      <p class="hint">Hold pass or shoot for more power. Finesse + shoot curls it, jockey + shoot chips it. On defence: pass contains, lob tackles, shoot slides, through brings the keeper out.</p>
      <div class="soc-row end"><button type="button" class="soc-btn" data-reset>Reset to default</button><button type="button" class="soc-btn primary" data-a="back">Back</button></div>`, (el) => {
      const again = () => { this.stopRebind(); this.openControls(back); };
      el.querySelectorAll('[data-rk]').forEach((btn) => btn.addEventListener('click', (e) => {
        e.stopPropagation(); this.stopRebind();
        btn.textContent = 'Press a key…';
        const act = btn.dataset.rk;
        const use = (code) => {
          if (code !== 'Escape' && !/^Key[WASD]$|^Arrow/.test(code) && code !== 'KeyP' && code !== 'KeyC') {
            const nb = loadBindings();
            const clash = ACTIONS.find((x) => x !== act && nb.keys[x] === code);
            if (clash) nb.keys[clash] = nb.keys[act];
            nb.keys[act] = code; saveBindings(nb);
          }
          again();
        };
        this.rebindKey = (ev) => { ev.preventDefault(); ev.stopPropagation(); use(ev.code); };
        window.addEventListener('keydown', this.rebindKey, true);
        // a mouse button or the scroll wheel goes in this action's Mouse box; a click on another button cancels
        const useMouse = (code) => { setMouse(loadBindings(), act, code); again(); };
        const stopM = this.rebindMouse = captureMouse(btn, useMouse, () => { if (this.rebindMouse === stopM) { this.rebindMouse = null; this.stopRebind(); } btn.textContent = keyName(loadBindings().keys[act]); });
      }));
      el.querySelectorAll('[data-rm]').forEach((btn) => btn.addEventListener('click', (e) => {
        e.stopPropagation(); this.stopRebind();
        btn.textContent = 'Click or scroll…';
        const act = btn.dataset.rm;
        const useMouse = (code) => { setMouse(loadBindings(), act, code); again(); };
        // keys: Delete / Backspace clears the Mouse box, Esc cancels, anything else is ignored
        this.rebindKey = (ev) => { ev.preventDefault(); ev.stopPropagation(); if (ev.code === 'Delete' || ev.code === 'Backspace') useMouse(''); else if (ev.code === 'Escape') again(); };
        window.addEventListener('keydown', this.rebindKey, true);
        const stopM = this.rebindMouse = captureMouse(btn, useMouse, () => { if (this.rebindMouse === stopM) { this.rebindMouse = null; this.stopRebind(); } const m = loadBindings().mouse[act]; btn.textContent = m ? keyName(m) : '—'; });
      }));
      el.querySelectorAll('[data-rp]').forEach((btn) => btn.addEventListener('click', (e) => {
        e.stopPropagation(); this.stopRebind();
        btn.textContent = 'Press a button…';
        const act = btn.dataset.rp, t0 = performance.now();
        const pads = () => { const g = (navigator.getGamepads ? [...navigator.getGamepads()] : []).find((p) => p && p.connected); return g ? g.buttons.map((x) => x.pressed) : []; };
        let prev = pads();
        this.rebindPad = setInterval(() => {
          const now = pads();
          const i = now.findIndex((p, k) => p && !prev[k]);
          prev = now;
          if (i < 0 || i === 9 || i === 8 || (i >= 12 && i <= 15)) { if (performance.now() - t0 > 8000) again(); return; }
          const nb = loadBindings();
          const clash = ACTIONS.find((x) => x !== act && nb.pad[x] === i);
          if (clash) nb.pad[clash] = nb.pad[act];
          nb.pad[act] = i; saveBindings(nb);
          again();
        }, 50);
      }));
      el.querySelector('[data-reset]').addEventListener('click', (e) => { e.stopPropagation(); saveBindings(defaultBindings()); again(); });
    });
    this.controlsBack = () => { this.stopRebind(); back(); };
  }
  // stop listening for a new key or button, and use whatever is saved now
  stopRebind() {
    if (this.rebindKey) { window.removeEventListener('keydown', this.rebindKey, true); this.rebindKey = null; }
    if (this.rebindPad) { clearInterval(this.rebindPad); this.rebindPad = null; }
    if (this.rebindMouse) { const m = this.rebindMouse; this.rebindMouse = null; m(); }
    this.controls.bind = loadBindings();
  }
  openOverlay(kind, html, wire) {
    if (!this.overEl) {
      this.overEl = document.createElement('div');
      this.overEl.className = 'soc-over';
      this.overEl.innerHTML = '<div class="soc-panel"></div>';
      document.body.appendChild(this.overEl);
      this.overEl.addEventListener('keydown', (e) => {
        if (e.key === 'ArrowDown' || e.key === 'ArrowRight') { this.moveFocus(1); e.preventDefault(); }
        if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') { this.moveFocus(-1); e.preventDefault(); }
      });
    }
    this.overlay = kind;
    const panel = this.overEl.firstChild;
    panel.innerHTML = html;
    this.overEl.classList.add('show');
    this.controls.setTouchVisible(false);
    panel.querySelectorAll('[data-a]').forEach((b) => b.addEventListener('click', () => this.overlayAction(b.dataset.a)));
    if (wire) wire(panel);
    const first = panel.querySelector('button.primary:not([disabled])') || panel.querySelector('button:not([disabled])');
    if (first) first.focus({ preventScroll: true });
  }
  closeOverlay() {
    this.overlay = null;
    if (this.overEl) this.overEl.classList.remove('show');
  }
  moveFocus(d) {
    const bs = [...this.overEl.querySelectorAll('button:not([disabled])')];
    if (!bs.length) return;
    const i = bs.indexOf(document.activeElement);
    bs[(i + d + bs.length) % bs.length].focus({ preventScroll: true });
  }
  // menus with a controller: the d-pad or stick moves, A presses, B goes back
  padOverlay() {
    const g = (navigator.getGamepads ? [...navigator.getGamepads()] : []).find((p) => p && p.connected);
    if (!g) return;
    const btn = (i) => !!(g.buttons[i] && g.buttons[i].pressed);
    const now = { down: btn(13) || btn(15) || g.axes[1] > 0.6, up: btn(12) || btn(14) || g.axes[1] < -0.6, a: btn(0), b: btn(1) };
    const was = this.padWas || {};
    if (now.down && !was.down) this.moveFocus(1);
    if (now.up && !was.up) this.moveFocus(-1);
    if (now.a && !was.a && this.overEl && this.overEl.contains(document.activeElement)) document.activeElement.click();
    if (now.b && !was.b) {
      if (this.overlay === 'pause') this.resume();
      else if (this.overlay === 'subs' || this.overlay === 'controls') this.overlayAction(this.overlay === 'subs' ? 'subsDone' : 'back');
    }
    this.padWas = now;
  }
  overlayAction(a) {
    sfx.menu();
    switch (a) {
      case 'resume': this.resume(); break;
      case 'cam': this.cycleCam(); this.overEl.querySelector('[data-a=cam]').textContent = `Camera: ${this.camName()}`; break;
      case 'subs': { const from = this.overlay; this.openSubs(() => (from === 'break' ? this.openBreak(this.breakTitle || 'HALF TIME') : this.pauseMenuAgain())); break; }
      case 'subsDone': if (this.subsBack) this.subsBack(); break;
      case 'controls': this.openControls(() => this.pauseMenuAgain()); break;
      case 'back': if (this.controlsBack) this.controlsBack(); break;
      case 'quit':
        this.openOverlay('confirm', `<h2>${this.cfg.quitText || 'Quit match'}?</h2><p class="hint">${esc(this.cfg.quitWarn || 'The match will not count.')}</p>
          <div class="soc-row end"><button type="button" class="soc-btn" data-a="noquit">Keep playing</button><button type="button" class="soc-btn danger" data-a="yesquit">Quit</button></div>`);
        break;
      case 'noquit': this.pauseMenuAgain(); break;
      case 'yesquit': this.closeOverlay(); if (this.cfg.onQuit) this.cfg.onQuit(this.match); break;
      case 'continue': this.closeOverlay(); this.phase = 'match'; this.acc = 0; this.clearInput(); this.match.resume(); break;
      case 'done': this.closeOverlay(); if (this.cfg.onEnd) this.cfg.onEnd(this.match.result, this.match); break;
      default: break;
    }
  }
  pauseMenuAgain() {
    if (this.phase === 'break') { this.openBreak(this.breakTitle || 'HALF TIME'); return; }
    this.phase = this.pausedFrom || 'match';
    this.pause();
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.stopRebind();
    this.controls.stop();
    this.controls.setTouchVisible(false);
    this.hud.dispose();
    if (this.overEl) this.overEl.remove();
    this.view.dispose();
    sfx.crowdLevel(0.2);
  }
}
