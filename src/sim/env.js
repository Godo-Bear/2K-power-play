// A browser-shaped stand-in for the game modules when they run on the server (no page, no canvas, no sound).
// Imported first, so the globals exist before any game module is evaluated.
const noop = () => {};
const ctx2d = new Proxy({}, { get: (t, k) => (k in t ? t[k] : k === 'measureText' ? () => ({ width: 10 }) : k === 'getImageData' ? (x, y, w, h) => ({ data: new Uint8ClampedArray(Math.max(4, (w | 0) * (h | 0) * 4)) }) : k === 'createLinearGradient' || k === 'createRadialGradient' || k === 'createPattern' ? () => ({ addColorStop: noop }) : noop), set: (t, k, v) => { t[k] = v; return true; } });
function fakeEl(tag) {
  const el = {
    tagName: String(tag).toUpperCase(), style: {}, dataset: {}, children: [], width: 64, height: 64,
    classList: { add: noop, remove: noop, toggle: noop, contains: () => false },
    getContext: () => ctx2d, toDataURL: () => '', addEventListener: noop, removeEventListener: noop,
    appendChild: (c) => c, removeChild: noop, setAttribute: noop, getAttribute: () => null, querySelector: () => null, querySelectorAll: () => [],
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 64, height: 64 }),
  };
  return el;
}
const g = globalThis;
if (!g.window) g.window = g;
if (!g.document) g.document = { createElement: fakeEl, createElementNS: (ns, t) => fakeEl(t), getElementById: () => null, querySelector: () => null, querySelectorAll: () => [], addEventListener: noop, body: fakeEl('body'), documentElement: fakeEl('html'), hidden: false };
if (!g.localStorage) { const m = new Map(); g.localStorage = { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) }; }
if (!g.sessionStorage) g.sessionStorage = g.localStorage;
if (!g.navigator) g.navigator = { userAgent: 'server', getGamepads: () => [], maxTouchPoints: 0 };
else if (!g.navigator.getGamepads) try { g.navigator.getGamepads = () => []; } catch { /* read-only */ }
if (!g.addEventListener) g.addEventListener = noop;
if (!g.removeEventListener) g.removeEventListener = noop;
if (!g.matchMedia) g.matchMedia = () => ({ matches: false, addEventListener: noop });
if (!g.requestAnimationFrame) g.requestAnimationFrame = () => 0;
if (!g.Image) g.Image = class { set src(v) { setTimeout(() => this.onload && this.onload(), 0); } };
if (!g.innerWidth) { g.innerWidth = 1280; g.innerHeight = 720; g.devicePixelRatio = 1; }
g.__SERVER_SIM__ = true;
