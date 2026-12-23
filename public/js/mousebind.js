// Mouse buttons and the scroll wheel as controls you can bind, like keys: "Mouse0" left click, "Mouse1" middle click,
// "Mouse2" right click, "Mouse3" / "Mouse4" the side buttons, "WheelUp" / "WheelDown" a turn of the wheel.
// Soccer and golf use these both for playing (on the game view) and on their Controls pages (to pick a new control).

const NAMES = { Mouse0: 'Left click', Mouse1: 'Scroll click', Mouse2: 'Right click', Mouse3: 'Mouse 4', Mouse4: 'Mouse 5', WheelUp: 'Scroll up', WheelDown: 'Scroll down' };
export const isMouseCode = (c) => typeof c === 'string' && (/^Mouse\d$/.test(c) || c === 'WheelUp' || c === 'WheelDown');
export const mouseName = (c) => NAMES[c] || null;

// The click (or right-click menu) that comes after a mouse press used to bind a control is swallowed, so it doesn't
// also press the box again or open the browser's menu.
function swallowNext(type) {
  const kill = (e) => {
    if (e.type !== type) return;
    e.preventDefault(); e.stopPropagation();
    off();
  };
  const off = () => { for (const t of ['click', 'auxclick', 'contextmenu']) window.removeEventListener(t, kill, true); clearTimeout(timer); };
  for (const t of ['click', 'auxclick', 'contextmenu']) window.addEventListener(t, kill, true);
  const timer = setTimeout(off, 800);
}

// Wait for one mouse button or wheel turn to bind, while the box `waitEl` is waiting for a new control.
// A left click on any other button or field cancels instead (that click still does its job, and onCancel is called just
// after it, so putting the old label back can't move the page under the pointer mid-click). Changing your mind never
// binds "Left click". Returns stop() to stop waiting.
export function captureMouse(waitEl, onCode, onCancel = () => {}) {
  let live = true;
  const stop = () => {
    if (!live) return;
    live = false;
    window.removeEventListener('mousedown', onDown, true);
    window.removeEventListener('wheel', onWheel, true);
  };
  const onDown = (e) => {
    const hit = e.target && e.target.closest ? e.target.closest('button, a, input, select, textarea, label, [data-act]') : null;
    if (e.button === 0 && hit && hit !== waitEl) {
      stop();
      let fired = false;
      const fire = () => { if (fired) return; fired = true; clearTimeout(t); window.removeEventListener('mouseup', up, true); onCancel(); };
      const up = () => setTimeout(fire, 0);          // the click comes straight after the mouse-up
      const t = setTimeout(fire, 1000);
      window.addEventListener('mouseup', up, true);
      return;
    }
    e.preventDefault(); e.stopPropagation();
    swallowNext(e.button === 0 ? 'click' : e.button === 2 ? 'contextmenu' : 'auxclick');
    if (e.button === 2) swallowNext('auxclick');
    stop();
    onCode(`Mouse${Math.min(4, e.button)}`);
  };
  const onWheel = (e) => {
    if (!e.deltaY) return;
    e.preventDefault(); e.stopPropagation();
    stop();
    onCode(e.deltaY < 0 ? 'WheelUp' : 'WheelDown');
  };
  window.addEventListener('mousedown', onDown, true);
  window.addEventListener('wheel', onWheel, { capture: true, passive: false });
  return stop;
}

// While playing: mouse buttons pressed on the game view, and turns of the wheel, become presses of those "keys".
// isBound(code) says whether a control uses it (unbound buttons are left alone, so the mouse still works normally);
// down(code) / up(code) are called like key down / key up. Each turn of the wheel is one quick press (a fast spin of the
// wheel or a trackpad swipe counts as a few, not dozens). Returns dispose().
export function mouseKeys(isBound, down, up) {
  const onGame = (e) => e.target && e.target.tagName === 'CANVAS';
  const held = new Set();
  const onDown = (e) => {
    if (!onGame(e)) return;
    const c = `Mouse${Math.min(4, e.button)}`;
    if (!isBound(c)) return;
    e.preventDefault();
    held.add(c);
    down(c);
  };
  const onUp = (e) => {
    const c = `Mouse${Math.min(4, e.button)}`;
    if (!held.has(c)) return;
    held.delete(c);
    up(c);
  };
  const onMenu = (e) => { if (onGame(e) && isBound('Mouse2')) e.preventDefault(); };
  const last = {}, timers = {};
  const onWheel = (e) => {
    if (!onGame(e) || !e.deltaY) return;
    const c = e.deltaY < 0 ? 'WheelUp' : 'WheelDown';
    if (!isBound(c)) return;
    e.preventDefault();
    const now = performance.now();
    if (now - (last[c] || 0) < 110) return;
    last[c] = now;
    down(c);
    clearTimeout(timers[c]);
    timers[c] = setTimeout(() => up(c), 60);
  };
  const onBlur = () => { for (const c of held) up(c); held.clear(); };
  window.addEventListener('mousedown', onDown);
  window.addEventListener('mouseup', onUp);
  window.addEventListener('contextmenu', onMenu);
  window.addEventListener('wheel', onWheel, { passive: false });
  window.addEventListener('blur', onBlur);
  return () => {
    window.removeEventListener('mousedown', onDown);
    window.removeEventListener('mouseup', onUp);
    window.removeEventListener('contextmenu', onMenu);
    window.removeEventListener('wheel', onWheel);
    window.removeEventListener('blur', onBlur);
    for (const t of Object.values(timers)) clearTimeout(t);
    onBlur();
  };
}
