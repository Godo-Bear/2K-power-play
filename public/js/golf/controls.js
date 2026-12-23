// Golf controls: the keys and controller buttons for each action, which you can change (saved in this browser and in
// your account). The runner reads them; the Controls pages (from the golf menu and the pause menu) change them.
import { captureMouse, mouseName, isMouseCode } from '../mousebind.js';
export const ACTIONS = ['swing', 'aimLeft', 'aimRight', 'clubUp', 'clubDown', 'draw', 'fade', 'lowspin', 'backspin', 'view', 'grid', 'card', 'cancel', 'fine'];
export const ACTION_NAME = {
  swing: 'Swing (hold and let go; classic meter: 3 presses)', aimLeft: 'Aim left', aimRight: 'Aim right', clubUp: 'Longer club / putt', clubDown: 'Shorter club / putt',
  draw: 'Draw (curve left; hold in the air to bend it)', fade: 'Fade (curve right; hold in the air)', lowspin: 'Low spin (hold in the air: less)', backspin: 'Backspin (hold in the air: more)', view: 'Change view', grid: 'Green grid',
  card: 'Scorecard', cancel: 'Cancel the swing', fine: 'Fine aim (hold)',
};
// two keys each (the second is a spare: arrows and WASD both work out of the box), then a mouse button or the scroll
// wheel: scroll up and down change club, and pressing the scroll wheel in changes the view
const KEY_DEF = {
  swing: ['Space', 'Enter', ''], aimLeft: ['ArrowLeft', 'KeyA', ''], aimRight: ['ArrowRight', 'KeyD', ''], clubUp: ['ArrowUp', 'KeyW', 'WheelUp'], clubDown: ['ArrowDown', 'KeyS', 'WheelDown'],
  draw: ['KeyQ', '', ''], fade: ['KeyE', '', ''], lowspin: ['KeyZ', '', ''], backspin: ['KeyX', '', ''], view: ['KeyV', 'KeyC', 'Mouse1'], grid: ['KeyG', '', ''], card: ['Tab', '', ''],
  cancel: ['Backspace', '', ''], fine: ['ShiftLeft', 'ShiftRight', ''],
};
// controller buttons (standard layout): A swing, B cancel, X shape, Y spin, LB/RB club, LT fine, RT view, Back card
const PAD_DEF = { swing: 0, cancel: 1, draw: 2, lowspin: 3, clubDown: 4, clubUp: 5, fine: 6, view: 7, card: 8, aimLeft: 14, aimRight: 15, fade: -1, backspin: -1, grid: 10 };
export const PAD_NAME = ['A', 'B', 'X', 'Y', 'LB', 'RB', 'LT', 'RT', 'Back', 'Start', 'L3', 'R3', 'D-pad ↑', 'D-pad ↓', 'D-pad ←', 'D-pad →'];
export const keyName = (c) => (!c ? '—' : mouseName(c) || c.replace(/^Key/, '').replace(/^Digit/, '').replace('ShiftLeft', 'Shift').replace('ShiftRight', 'R-Shift').replace('ArrowUp', '↑').replace('ArrowDown', '↓').replace('ArrowLeft', '←').replace('ArrowRight', '→').replace('Backspace', '⌫ Backspace'));
export const padName = (i) => (i == null || i < 0 ? '—' : PAD_NAME[i] ?? `Button ${i}`);
const KEY = 'pph-golf-bindings';
export function loadBindings() {
  try {
    const s = JSON.parse(localStorage.getItem(KEY) || '{}');
    const keys = {};
    for (const a of ACTIONS) keys[a] = Array.isArray(s.keys && s.keys[a]) ? [s.keys[a][0] || '', s.keys[a][1] || '', s.keys[a].length > 2 ? s.keys[a][2] || '' : null] : KEY_DEF[a].slice();
    // older saves: a mouse button set in a key box moves to the mouse box, and the mouse defaults fill in where unused
    const used = new Set(Object.values(keys).flat().filter(Boolean));
    for (const a of ACTIONS) {
      const k = keys[a];
      for (const i of [0, 1]) if (isMouseCode(k[i]) && !k[2]) { k[2] = k[i]; k[i] = i === 0 && !used.has(KEY_DEF[a][0]) ? KEY_DEF[a][0] : ''; }
      if (k[2] == null) k[2] = KEY_DEF[a][2] && !used.has(KEY_DEF[a][2]) ? KEY_DEF[a][2] : '';
    }
    return { keys, pad: { ...PAD_DEF, ...(s.pad || {}) } };
  } catch { return defaultBindings(); }
}
export function saveBindings(b) { try { localStorage.setItem(KEY, JSON.stringify(b)); } catch { /* storage blocked */ } }
export const defaultBindings = () => ({ keys: Object.fromEntries(ACTIONS.map((a) => [a, KEY_DEF[a].slice()])), pad: { ...PAD_DEF } });
// the action a key does, or null
export function actionOfKey(b, code) { return (code && ACTIONS.find((a) => b.keys[a].includes(code))) || null; }
// set a key for an action (slot 0 or 1, or 2 for the mouse); one used elsewhere moves here and the other action gets
// this one's old key (or mouse button)
export function setKey(b, act, slot, code) {
  const old = b.keys[act][slot];
  for (const a of ACTIONS) for (const s of [0, 1, 2]) if (code && b.keys[a][s] === code && !(a === act && s === slot)) b.keys[a][s] = old || '';
  b.keys[act][slot] = code;
  saveBindings(b);
}
export function setPad(b, act, idx) {
  const old = b.pad[act];
  for (const a of ACTIONS) if (b.pad[a] === idx && a !== act) b.pad[a] = old;
  b.pad[act] = idx;
  saveBindings(b);
}
// Keys that can't be taken: pause
export const RESERVED = ['Escape', 'KeyP'];

// The controls table with re-binding, inside any element: used by the golf menu and the pause menu.
// onCapture(true/false) tells the caller a key or button is being listened for (so it doesn't act on it).
export function controlsTable(el, onCapture = () => {}) {
  let b = loadBindings();
  let cap = null, padTimer = 0;
  const render = () => {
    el.innerHTML = `<table class="soc-table g-ctl"><tr><th>Action</th><th>Key</th><th>Spare key</th><th>Mouse</th><th>Controller</th></tr>${ACTIONS.map((a) => `<tr><td>${ACTION_NAME[a]}</td>
      <td><button type="button" class="soc-btn" data-a="${a}" data-s="0">${keyName(b.keys[a][0])}</button></td>
      <td><button type="button" class="soc-btn" data-a="${a}" data-s="1">${keyName(b.keys[a][1])}</button></td>
      <td><button type="button" class="soc-btn" data-a="${a}" data-s="2">${keyName(b.keys[a][2])}</button></td>
      <td><button type="button" class="soc-btn" data-a="${a}" data-pad>${padName(b.pad[a])}</button></td></tr>`).join('')}</table>
      <p class="hint">Click a box, then press the new key or controller button. In the Mouse column, click any mouse button, scroll up or down, or press the scroll wheel in. Esc cancels; Delete clears a spare key or a mouse box. The left stick always aims; Start and Esc pause.</p>
      <div class="soc-row"><button type="button" class="soc-btn" data-reset>Reset to default</button></div>`;
    el.querySelectorAll('[data-a]').forEach((btn) => btn.addEventListener('click', (e) => {
      e.stopPropagation();
      stop();
      btn.textContent = btn.dataset.pad != null ? 'Press a button…' : btn.dataset.s === '2' ? 'Click or scroll…' : 'Press a key…';
      btn.classList.add('on');
      const c = cap = { act: btn.dataset.a, slot: Number(btn.dataset.s || 0), pad: btn.dataset.pad != null, prev: padButtons(), t: performance.now() };
      onCapture(true);
      if (cap.pad) padTimer = setInterval(pollPad, 50);
      // a mouse button or a turn of the wheel can be the new control too; a click on another button just cancels
      // (a mouse press always goes in the action's Mouse box)
      else c.stopMouse = captureMouse(btn, (code) => { if (cap !== c) return; stop(); setKey(b, c.act, 2, code); render(); },
        () => { if (cap === c) stop(); btn.textContent = keyName(b.keys[c.act][c.slot]); btn.classList.remove('on'); });
    }));
    el.querySelector('[data-reset]').addEventListener('click', () => { b = defaultBindings(); saveBindings(b); render(); });
  };
  const padButtons = () => { const g = (navigator.getGamepads ? [...navigator.getGamepads()] : []).find((p) => p && p.connected); return g ? g.buttons.map((x) => x.pressed) : []; };
  function stop() { if (cap && cap.stopMouse) cap.stopMouse(); cap = null; clearInterval(padTimer); onCapture(false); }
  function pollPad() {
    if (!cap || !cap.pad) return;
    const now = padButtons();
    const i = now.findIndex((p, k) => p && !cap.prev[k]);
    cap.prev = now;
    if (i < 0 || i === 9) { if (performance.now() - cap.t > 8000) { stop(); render(); } return; }
    const c = cap; stop(); setPad(b, c.act, i); render();
  }
  const onKey = (e) => {
    if (!cap || cap.pad) return;
    e.preventDefault(); e.stopPropagation();
    const c = cap; stop();
    if (e.code === 'Escape') { render(); return; }
    if ((e.code === 'Delete' || e.code === 'Backspace') && c.slot >= 1) { b.keys[c.act][c.slot] = ''; saveBindings(b); render(); return; }
    if (c.slot === 2 || RESERVED.includes(e.code)) { render(); return; }      // the Mouse box takes only the mouse
    setKey(b, c.act, c.slot, e.code); render();
  };
  window.addEventListener('keydown', onKey, true);
  render();
  return { dispose: () => { stop(); window.removeEventListener('keydown', onKey, true); }, capturing: () => !!cap };
}
