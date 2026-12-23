// Soccer controls: keyboard, gamepads and the touch screen, turned into input packets for the match engine.
// A packet is { mx, mz, b, t }: the stick turned into the world by the camera (so up on the stick is up the screen),
// the buttons held, and the buttons tapped since the last packet (a quick tap between two packets is never lost).
//
// Gamepad (FC layout): A pass / contain, B lob, cross / tackle, X shoot / slide, Y through ball / keeper rush,
// LB switch player, RB finesse / team-mate contain, LT jockey / shield, RT sprint, R3 or right stick skill move.
import { BTN } from './sim/core.js';
import { mouseKeys, mouseName, isMouseCode } from '../mousebind.js';

const KEY_DEF = { pass: 'KeyJ', shoot: 'KeyK', lob: 'KeyI', through: 'KeyL', switch: 'KeyQ', finesse: 'KeyE', jockey: 'Space', sprint: 'ShiftLeft', skill: 'KeyR' };
const PAD_DEF = { pass: 0, lob: 1, shoot: 2, through: 3, switch: 4, finesse: 5, jockey: 6, sprint: 7, skill: 11 };
// a mouse button or the scroll wheel for each action (scroll up, scroll down, scroll click): scroll click switches player
const MOUSE_DEF = { pass: '', shoot: '', lob: '', through: '', switch: 'Mouse1', finesse: '', jockey: '', sprint: '', skill: '' };
export const ACTIONS = ['pass', 'shoot', 'lob', 'through', 'switch', 'finesse', 'jockey', 'sprint', 'skill'];
export const ACTION_NAME = { pass: 'Pass / contain', shoot: 'Shoot / slide tackle', lob: 'Lob, cross / tackle', through: 'Through ball / keeper rush', switch: 'Switch player', finesse: 'Finesse / team-mate contain', jockey: 'Jockey / shield', sprint: 'Sprint', skill: 'Skill move' };
const KEY_NAME = (c) => mouseName(c) || (c || '').replace(/^Key/, '').replace(/^Digit/, '').replace('ShiftLeft', 'Shift').replace('ShiftRight', 'R-Shift').replace('Space', 'Space').replace('ArrowUp', '↑').replace('ArrowDown', '↓').replace('ArrowLeft', '←').replace('ArrowRight', '→');
export const keyName = KEY_NAME;

export function loadBindings() {
  try {
    const s = JSON.parse(localStorage.getItem('pph-soccer-bindings') || '{}');
    const b = { keys: { ...KEY_DEF, ...(s.keys || {}) }, pad: { ...PAD_DEF, ...(s.pad || {}) }, mouse: { ...MOUSE_DEF, ...(s.mouse || {}) } };
    // older saves: a mouse button set in the key box moves to the mouse box (and the key goes back to its default)
    for (const a of ACTIONS) if (isMouseCode(b.keys[a])) { if (!s.mouse || !s.mouse[a]) b.mouse[a] = b.keys[a]; b.keys[a] = ACTIONS.some((x) => b.keys[x] === KEY_DEF[a]) ? '' : KEY_DEF[a]; }
    // a mouse default already used by another action (in an older save) is left off
    if (!s.mouse) for (const a of ACTIONS) if (MOUSE_DEF[a] && ACTIONS.some((x) => x !== a && (b.mouse[x] === MOUSE_DEF[a] || b.keys[x] === MOUSE_DEF[a]))) b.mouse[a] = '';
    return b;
  } catch { return defaultBindings(); }
}
// set the mouse button (or scroll) for an action; if another action had it, that one loses it
export function setMouse(b, act, code) {
  if (code) for (const a of ACTIONS) if (a !== act && b.mouse[a] === code) b.mouse[a] = '';
  b.mouse[act] = code || '';
  saveBindings(b);
}
// the action a key or mouse button does here, or undefined
export const actionOf = (b, code) => (code ? ACTIONS.find((a) => b.keys[a] === code || b.mouse[a] === code) : undefined);
export function saveBindings(b) { try { localStorage.setItem('pph-soccer-bindings', JSON.stringify(b)); } catch { /* ignore */ } }
export const defaultBindings = () => ({ keys: { ...KEY_DEF }, pad: { ...PAD_DEF }, mouse: { ...MOUSE_DEF } });

export class SoccerControls {
  constructor(touchEl) {
    this.bind = loadBindings();
    this.keys = new Set();
    this.taps = [0, 0, 0, 0];
    this.padPrev = [0, 0, 0, 0];
    this.padStickPrev = [0, 0, 0, 0];
    this.touch = { mx: 0, my: 0, b: 0, active: false };
    this.touchEl = touchEl;
    this.pause = false; this.camToggle = false; this.anyPress = false;
    this.slots = 1;                 // how many people play on this device (pad 2 and up add players)
    this.onKey = (e) => {
      if (e.target && /INPUT|SELECT|TEXTAREA/.test(e.target.tagName)) return;
      const down = e.type === 'keydown';
      if (down) {
        if (e.code === 'Escape' || e.code === 'KeyP') { this.pause = true; return; }
        if (e.code === 'KeyC') { this.camToggle = true; return; }
        this.anyPress = true;
      }
      const act = actionOf(this.bind, e.code);
      if (act || /^(Arrow|Key[WASD])/.test(e.code) || e.code === 'ShiftRight') e.preventDefault();
      this.press(e.code, down);
    };
    this.onBlur = () => this.keys.clear();
    this.active = false;
  }
  start() {
    if (this.active) return;
    this.active = true;
    window.addEventListener('keydown', this.onKey);
    window.addEventListener('keyup', this.onKey);
    window.addEventListener('blur', this.onBlur);
    // mouse buttons and the wheel work like keys when a control is set to one (on the Controls page)
    this.offMouse = mouseKeys((c) => !!actionOf(this.bind, c), (c) => { this.anyPress = true; this.press(c, true); }, (c) => this.press(c, false));
    this.buildTouch();
  }
  // a key (or mouse button) going down or up: a fresh press also counts as a tap, so a quick one is never missed
  press(code, down) {
    const act = actionOf(this.bind, code);
    if (down) { if (!this.keys.has(code) && act) this.taps[0] |= BTN[act]; this.keys.add(code); } else this.keys.delete(code);
  }
  stop() {
    this.active = false;
    window.removeEventListener('keydown', this.onKey);
    window.removeEventListener('keyup', this.onKey);
    window.removeEventListener('blur', this.onBlur);
    if (this.offMouse) { this.offMouse(); this.offMouse = null; }
    this.keys.clear();
    if (this.touchEl) this.touchEl.classList.remove('active');
  }
  setTouchVisible(on) { if (this.touchEl) this.touchEl.classList.toggle('active', !!on && matchMedia('(pointer: coarse)').matches); }
  // Labels on the touch buttons change with who has the ball
  setContext(attacking) {
    if (!this.touchEl || this.attacking === attacking) return;
    this.attacking = attacking;
    const L = attacking ? { pass: 'Pass', shoot: 'Shoot', lob: 'Lob', through: 'Through', switch: 'Skill' } : { pass: 'Contain', shoot: 'Slide', lob: 'Tackle', through: 'Rush GK', switch: 'Switch' };
    for (const el of this.touchEl.querySelectorAll('[data-sb]')) { const k = el.dataset.sb; if (L[k]) el.querySelector('b').textContent = L[k]; }
  }
  buildTouch() {
    const el = this.touchEl;
    if (!el || el.dataset.built) return;
    el.dataset.built = '1';
    el.innerHTML = `<div class="st-stick" data-stick><i></i></div>
      <div class="st-btns">
        <button type="button" data-sb="sprint" class="st-sprint"><b>Sprint</b></button>
        <button type="button" data-sb="switch" class="st-switch"><b>Switch</b></button>
        <button type="button" data-sb="through" class="st-y"><b>Through</b></button>
        <button type="button" data-sb="lob" class="st-b"><b>Lob</b></button>
        <button type="button" data-sb="shoot" class="st-x"><b>Shoot</b></button>
        <button type="button" data-sb="pass" class="st-a"><b>Pass</b></button>
      </div>`;
    const stick = el.querySelector('[data-stick]'), knob = stick.querySelector('i');
    let sid = null, cx = 0, cy = 0;
    const R = 46;
    stick.addEventListener('pointerdown', (e) => { sid = e.pointerId; const r = stick.getBoundingClientRect(); cx = r.left + r.width / 2; cy = r.top + r.height / 2; stick.setPointerCapture(sid); move(e); e.preventDefault(); });
    const move = (e) => {
      if (e.pointerId !== sid) return;
      let dx = e.clientX - cx, dy = e.clientY - cy;
      const l = Math.hypot(dx, dy);
      if (l > R) { dx *= R / l; dy *= R / l; }
      knob.style.transform = `translate(${dx}px, ${dy}px)`;
      this.touch.mx = dx / R; this.touch.my = -dy / R;
    };
    const end = (e) => { if (e.pointerId !== sid) return; sid = null; knob.style.transform = ''; this.touch.mx = 0; this.touch.my = 0; };
    stick.addEventListener('pointermove', move);
    stick.addEventListener('pointerup', end); stick.addEventListener('pointercancel', end);
    for (const b of el.querySelectorAll('[data-sb]')) {
      const k = b.dataset.sb;
      const bit = () => (k === 'switch' && this.attacking ? BTN.skill : BTN[k]);
      b.addEventListener('pointerdown', (e) => { e.preventDefault(); b.setPointerCapture(e.pointerId); const v = bit(); b.dataset.bit = v; this.touch.b |= v; this.taps[0] |= v; b.classList.add('on'); this.anyPress = true; });
      const up = () => { const v = +b.dataset.bit || bit(); this.touch.b &= ~v; b.classList.remove('on'); };
      b.addEventListener('pointerup', up); b.addEventListener('pointercancel', up); b.addEventListener('lostpointercapture', up);
    }
  }
  // Read everything for this frame. camFwd: the camera's forward direction on the ground {x, z}
  read(camFwd) {
    const out = [];
    const pads = (navigator.getGamepads ? [...navigator.getGamepads()] : []).filter((g) => g && g.connected);
    const F = camFwd || { x: 0, z: -1 };
    const fl = Math.hypot(F.x, F.z) || 1, fx = F.x / fl, fz = F.z / fl;
    const rx = -fz, rz = fx;                      // screen right on the ground
    for (let s = 0; s < this.slots; s++) {
      let sx = 0, sy = 0, b = 0;
      if (s === 0) {
        const k = this.keys;
        if (k.has('KeyA') || k.has('ArrowLeft')) sx -= 1;
        if (k.has('KeyD') || k.has('ArrowRight')) sx += 1;
        if (k.has('KeyW') || k.has('ArrowUp')) sy += 1;
        if (k.has('KeyS') || k.has('ArrowDown')) sy -= 1;
        for (const a of ACTIONS) if (k.has(this.bind.keys[a]) || (this.bind.mouse[a] && k.has(this.bind.mouse[a]))) b |= BTN[a];
        if (k.has('ShiftRight') && this.bind.keys.sprint === 'ShiftLeft') b |= BTN.sprint;
        if (this.touch.mx || this.touch.my) { sx += this.touch.mx; sy += this.touch.my; }
        b |= this.touch.b;
      }
      const g = pads[s === 0 ? 0 : s] || (s === 0 ? null : null);
      if (g) {
        const ax = g.axes[0] || 0, ay = g.axes[1] || 0;
        if (Math.hypot(ax, ay) > 0.18) { sx += ax; sy -= ay; }
        const pb = (i) => !!(g.buttons[i] && (g.buttons[i].pressed || g.buttons[i].value > 0.4));
        let pbits = 0;
        for (const a of ACTIONS) if (pb(this.bind.pad[a])) pbits |= BTN[a];
        // d-pad moves too
        if (pb(14)) sx -= 1; if (pb(15)) sx += 1; if (pb(12)) sy += 1; if (pb(13)) sy -= 1;
        // a flick of the right stick is a skill move
        const rsx = g.axes[2] || 0, rsy = g.axes[3] || 0;
        const flick = Math.hypot(rsx, rsy) > 0.7 ? 1 : 0;
        if (flick && !this.padStickPrev[s]) pbits |= BTN.skill;
        this.padStickPrev[s] = flick;
        const rise = pbits & ~this.padPrev[s];
        this.taps[s] |= rise;
        if (rise) this.anyPress = true;
        this.padPrev[s] = pbits;
        b |= pbits;
        if (pb(9) && !this.startPrev) this.pause = true;
        this.startPrev = pb(9);
        if (pb(8) && !this.backPrev) this.camToggle = true;
        this.backPrev = pb(8);
      }
      const l = Math.hypot(sx, sy);
      if (l > 1) { sx /= l; sy /= l; }
      out.push({ mx: sx * rx + sy * fx, mz: sx * rz + sy * fz, b, t: this.taps[s] });
      this.taps[s] = 0;
    }
    return out;
  }
  takePause() { const p = this.pause; this.pause = false; return p; }
  takeCam() { const c = this.camToggle; this.camToggle = false; return c; }
  takeAny() { const a = this.anyPress; this.anyPress = false; return a; }
}
