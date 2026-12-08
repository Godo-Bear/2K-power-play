// Weekly events: a new twist on a quick game every week (Monday to Monday, UTC). The first three wins in an event's week
// pay Power Pass XP and coins, and the third unlocks the event-only Retro ball. Saved under 'pph-event'.

export const EVENTS = [
  { id: 'bigheads', name: 'Big Heads', icon: '🤯', desc: 'Everyone plays with a giant head.', bigHeads: true },
  { id: 'dunk3', name: 'Dunks Worth 3', icon: '🔥', desc: 'Every dunk counts for three points.', dunkPts: 3 },
  { id: 'three4', name: 'Threes Worth 4', icon: '🎯', desc: 'Every three-pointer counts for four.', threePts: 4 },
  { id: 'turbo', name: 'Turbo', icon: '⚡', desc: 'Everything moves 25% faster.', speed: 1.25 },
  { id: 'hothand', name: 'Hot Hand', icon: '🌶️', desc: 'Make two in a row and you catch fire.', fireAt: 2 },
];
export const WINS_PAID = 3, XP_WIN = 150, COINS_WIN = 40;
const KEY = 'pph-event';
const WEEK_MS = 7 * 86400000, START = Date.UTC(2024, 0, 1);   // a Monday
export const weekNo = (t = Date.now()) => Math.floor((t - START) / WEEK_MS);
export function current(t = Date.now()) {
  const w = weekNo(t);
  return { ...EVENTS[((w % EVENTS.length) + EVENTS.length) % EVENTS.length], week: w, msLeft: START + (w + 1) * WEEK_MS - t };
}
export function load() {
  let s = null;
  try { s = JSON.parse(localStorage.getItem(KEY) || 'null'); } catch { s = null; }
  const w = weekNo();
  if (!s || s.week !== w) s = { week: w, wins: 0, games: 0 };
  return s;
}
const save = (s) => { try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* storage full */ } };

// After an event game: returns the XP parts and coins it earns, and whether the Retro ball was just unlocked
export function record(won) {
  const s = load();
  s.games++;
  const out = { parts: [], coins: 0, unlocked: false };
  if (won) {
    s.wins++;
    if (s.wins <= WINS_PAID) { out.parts.push([`Weekly event win ${s.wins} of ${WINS_PAID}`, XP_WIN]); out.coins += COINS_WIN; }
    if (s.wins === WINS_PAID) out.unlocked = true;
  }
  save(s);
  return out;
}
