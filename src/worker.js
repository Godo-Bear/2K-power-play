// Cloudflare Worker for 2K Power Play.
// - Serves the game (static files in /public)
// - Accounts: /api/register, /api/login, /api/logout, /api/me (one Durable Object per username)
// - Hosts online rooms: /api/room/<CODE>?role=host|guest|watch&token=... is a WebSocket (one Durable Object per room
//   code; needs a login). It relays the lobby, then runs the game itself so no player's browser can cheat.
import { DurableObject } from 'cloudflare:workers';
import { TRACK, MAX_LEVEL, priceOf, levelOf, owns as passOwns } from '../public/js/pass.js';

// ---------- Power Pass sanity check (cloud saves) ----------
// The pass is played and saved in the browser, so the server cannot see each game. What it can do is keep its own copy
// believable: no more XP than an account of that age could have earned, no more coins than that XP (plus every daily and
// weekly bonus) paid out, only rewards that were really bought, and only the event unlocks that exist. A save that breaks
// these is corrected before it is stored (the next sync brings the corrected copy down to the browser).
const PASS_XP_PER_DAY = 6000;                   // about 25 long games a day, every day
const PASS_EVENT_UNLOCKS = new Set(['ball:retro']);
function checkPass(raw, createdAt, now = Date.now()) {
  let s;
  try { s = JSON.parse(raw); } catch { return { str: raw, fixed: false }; }
  if (!s || typeof s !== 'object' || Array.isArray(s)) return { str: raw, fixed: false };
  let fixed = false;
  const days = Math.max(1, (now - (createdAt || now)) / 864e5 + 1);
  let xp = Number.isFinite(s.xp) && s.xp >= 0 ? Math.floor(s.xp) : 0;
  if (xp !== s.xp) fixed = true;
  if (xp > PASS_XP_PER_DAY * days) { xp = Math.floor(PASS_XP_PER_DAY * days); fixed = true; }
  const lv = levelOf(xp).level;
  const bought = [...new Set((Array.isArray(s.bought) ? s.bought : []).filter((l) => Number.isInteger(l) && l >= 2 && l <= MAX_LEVEL && TRACK[l]))];
  if (!Array.isArray(s.bought) || bought.length !== s.bought.length) fixed = true;
  // every coin there is to earn: a tenth of the XP per game, the coin levels, a reward bought for coins, the dailies and events
  let earn = 300 + Math.floor(xp / 10) + 140 * Math.ceil(days) + 120 * Math.ceil(days / 7);
  for (let l = 2; l <= lv; l++) if (TRACK[l] && TRACK[l].type === 'coins') earn += TRACK[l].amount;
  for (const l of bought) if (l > lv && TRACK[l].type === 'coins') earn += TRACK[l].amount;
  let spent = bought.reduce((a, l) => a + priceOf(l), 0);
  while (spent > earn && bought.length) {
    const l = bought.pop(); spent -= priceOf(l);
    if (l > lv && TRACK[l].type === 'coins') earn -= TRACK[l].amount;
    fixed = true;
  }
  let coins = Number.isFinite(s.coins) && s.coins >= 0 ? Math.floor(s.coins) : 0;
  if (coins !== s.coins) fixed = true;
  if (coins > earn - spent) { coins = Math.max(0, earn - spent); fixed = true; }
  const unlocks = (Array.isArray(s.unlocks) ? s.unlocks : []).filter((u) => PASS_EVENT_UNLOCKS.has(u));
  if (Array.isArray(s.unlocks) && unlocks.length !== s.unlocks.length) fixed = true;
  const out = { ...s, xp, coins, bought, unlocks, paid: (Array.isArray(s.paid) ? s.paid : []).filter((l) => Number.isInteger(l) && l >= 2 && l <= MAX_LEVEL) };
  // equipped items must be owned
  const eq = { ball: 'classic', shoes: 'none', frame: 'basic', title: 'rookie', ...(s.eq && typeof s.eq === 'object' ? s.eq : {}) };
  for (const [type, def] of [['ball', 'classic'], ['shoes', 'none'], ['frame', 'basic'], ['title', 'rookie']]) if (!passOwns(out, type, eq[type])) { eq[type] = def; fixed = true; }
  out.eq = eq;
  return fixed ? { str: JSON.stringify(out), fixed: true } : { str: raw, fixed: false };
}

const MAX_MESSAGE_BYTES = 32 * 1024;
const MAX_GUESTS = 3;                             // up to four people in a room: 1 v 1, co-op against the CPU, 2 v 2
const sys = (ev, extra = {}) => JSON.stringify({ k: 'sys', ev, ...extra });

// ---------- Accounts ----------
const USERNAME_RE = /^[a-z0-9_]{3,16}$/;
const SESSION_DAYS = 30;
const MAX_SESSIONS = 8;           // devices signed in at once
const MAX_FAILS = 5;              // wrong passwords in a row before the account is locked for a while
const LOCK_MS = 5 * 60 * 1000;
const PBKDF2_ITERATIONS = 100000; // the most Workers allow

// ---------- Admin ----------
// The admin office lives in one reserved Durable Object. Its name starts with "~", which no username can (USERNAME_RE),
// so no player can ever be that object. Everything admin is checked here on the server; the game's pages only ask.
const ADMIN_ID = '~admin';
const ADMIN_SESSION_MS = 2 * 60 * 60 * 1000;   // an admin sign-in lasts 2 hours
const ADMIN_MAX_FAILS = 5;                      // wrong codes in a row before the admin door locks
const ADMIN_LOCK_MS = 10 * 60 * 1000;
const INVITE_MS = 3 * 60 * 1000;                // a game invite stays open for 3 minutes
const ONLINE_MS = 150 * 1000;                   // seen in the last 2.5 minutes counts as online (players check in every 90 s)
// The admin code is kept as a salted hash, not as text. To use a different code, set a secret named ADMIN_CODE
// (Cloudflare dashboard: Workers > your Worker > Settings > Variables and Secrets, or `npx wrangler secret put ADMIN_CODE`).
// Names nobody can register, so no player can pass for the admins or staff
const RESERVED_NAMES = /^(root|system|support|staff|moderator|mod|owner|official|server|operator|webmaster|null|undefined|cpu|referee)\d*$|^admin/;
// Per-network limits against scripted sign-up and password-guessing floods. They sit well above what a classroom of
// friends signing in together would ever do. Another reserved object ("~rl", also the User class) keeps the counters.
const RL_ID = '~rl';
const RL_REGISTER = { limit: 40, windowMs: 60 * 60 * 1000 };
const RL_LOGIN = { limit: 150, windowMs: 10 * 60 * 1000 };
const ADMIN_SALT = '9c3b5146a974ac501756343a1ecfa811';
const ADMIN_HASH = '39a96c969962d951b5f1e558f8a66142436e894135a0b27a4a92e4f78ea6a23a';
const normCode = (c) => String(c).trim().toLowerCase().replace(/\s+/g, ' ');   // case and extra spaces don't matter
const GIFT_ATTRS = ['three', 'mid', 'inside', 'dunk', 'pass', 'handle', 'speed', 'def', 'steal', 'block', 'reb', 'all'];
const POS_NAMES = ['PG', 'SG', 'SF', 'PF', 'C'];

const enc = new TextEncoder();
const toHex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
const fromHex = (h) => new Uint8Array(h.match(/../g).map((x) => parseInt(x, 16)));
const sha256 = async (s) => toHex(await crypto.subtle.digest('SHA-256', enc.encode(s)));

async function hashPassword(password, salt) {
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  return toHex(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: PBKDF2_ITERATIONS }, key, 256));
}
function safeEqual(a, b) {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

export class User extends DurableObject {
  async newSession(username) {
    const secret = toHex(crypto.getRandomValues(new Uint8Array(32)));
    const now = Date.now();
    const sessions = (await this.ctx.storage.get('sessions')) || {};
    for (const [h, exp] of Object.entries(sessions)) if (exp < now) delete sessions[h];
    const keys = Object.keys(sessions);
    if (keys.length >= MAX_SESSIONS) delete sessions[keys[0]];
    sessions[await sha256(secret)] = now + SESSION_DAYS * 864e5;
    await this.ctx.storage.put('sessions', sessions);
    return `${username}.${secret}`;
  }

  async register(username, password) {
    if (await this.ctx.storage.get('acct')) return { ok: false, error: 'taken' };
    const salt = crypto.getRandomValues(new Uint8Array(16));
    await this.ctx.storage.put('acct', { salt: toHex(salt), hash: await hashPassword(password, salt), created: Date.now() });
    return { ok: true, token: await this.newSession(username) };
  }

  async login(username, password) {
    const acct = await this.ctx.storage.get('acct');
    const lock = (await this.ctx.storage.get('lock')) || { fails: 0, until: 0 };
    if (lock.until > Date.now()) return { ok: false, error: 'locked', retry: Math.ceil((lock.until - Date.now()) / 1000) };
    // Do the same hashing work whether or not the account exists, so timing doesn't reveal which usernames exist
    const hash = await hashPassword(password, acct ? fromHex(acct.salt) : new Uint8Array(16));
    if (!acct || !safeEqual(hash, acct.hash)) {
      if (acct) { // nothing is stored for usernames that don't exist
        lock.fails += 1;
        if (lock.fails >= MAX_FAILS) { lock.until = Date.now() + LOCK_MS; lock.fails = 0; }
        await this.ctx.storage.put('lock', lock);
      }
      return { ok: false, error: 'bad' };
    }
    if (lock.fails || lock.until) await this.ctx.storage.put('lock', { fails: 0, until: 0 });
    // (only someone who knows the password learns the account is suspended)
    if (await this.ctx.storage.get('ban')) return { ok: false, error: 'banned' };
    return { ok: true, token: await this.newSession(username) };
  }

  // Cloud save: the game's browser storage (career, season, kits, tactics, settings), one entry per key
  async getSave() {
    const all = await this.ctx.storage.list({ prefix: 'save:' });
    const data = {};
    for (const [k, v] of all) data[k.slice(5)] = v;
    const meta = (await this.ctx.storage.get('saveMeta')) || { t: {}, d: {} };
    return { data, updated: (await this.ctx.storage.get('saveAt')) || 0, times: meta.t || {}, deleted: meta.d || {} };
  }

  // Merge, key by key: a key is only replaced (or deleted) by a change at least as new as the one stored, so an old tab or
  // another device can never wipe out a career it never had. Careers, seasons and drafts keep their last versions as backups.
  // Older clients (no `times`) never delete anything.
  async putSave(data, updated, times, deleted, bak) {
    // the Power Pass copy kept here stays believable (see checkPass)
    let passFixed = false;
    if (typeof data['pph-pass'] === 'string') {
      const acct = await this.ctx.storage.get('acct');
      const r = checkPass(data['pph-pass'], acct && acct.created);
      if (r.fixed) { data = { ...data, 'pph-pass': r.str }; passFixed = true; }
    }
    const old = await this.ctx.storage.list({ prefix: 'save:' });
    const saveAt = (await this.ctx.storage.get('saveAt')) || 0;
    const meta = (await this.ctx.storage.get('saveMeta')) || { t: {}, d: {} };
    meta.t = meta.t || {}; meta.d = meta.d || {};
    const legacy = !times || typeof times !== 'object';
    const backups = {};
    const keepOld = (k, v) => { if (BACKUP_KEY_RE.test(k) && typeof v === 'string' && v.length > 2) (backups[k] = backups[k] || []).push(v); };
    const writes = {}, drops = [];
    for (const [k, v] of Object.entries(data)) {
      const t = legacy ? updated : Number(times[k]) || updated;
      const cur = old.has(`save:${k}`) ? (meta.t[k] || saveAt) : 0;
      if (t < Math.max(cur, meta.d[k] || 0)) continue;           // the stored copy is newer
      const prev = old.get(`save:${k}`);
      if (prev !== undefined && prev !== v) keepOld(k, prev);
      writes[`save:${k}`] = v; meta.t[k] = t; delete meta.d[k];
    }
    if (!legacy && deleted && typeof deleted === 'object') {
      for (const [k, t0] of Object.entries(deleted)) {
        const t = Number(t0) || 0;
        if (!SAVE_KEY_RE.test(k) || k in data) continue;
        const cur = old.has(`save:${k}`) ? (meta.t[k] || saveAt) : 0;
        if (t < cur) continue;
        if (old.has(`save:${k}`)) { keepOld(k, old.get(`save:${k}`)); drops.push(`save:${k}`); }
        meta.d[k] = Math.max(meta.d[k] || 0, t); delete meta.t[k];
      }
    }
    // a corrected pass is stamped newer than the browser's, so the next sync brings it down
    if (passFixed && writes['save:pph-pass'] !== undefined) meta.t['pph-pass'] = Math.max(meta.t['pph-pass'] || 0, Date.now() + 5000);
    if (bak && typeof bak === 'object') for (const [k, v] of Object.entries(bak)) if (SAVE_KEY_RE.test(k)) keepOld(k, v);
    if (drops.length) await this.ctx.storage.delete(drops);
    if (Object.keys(writes).length) await this.ctx.storage.put(writes);
    // Old deletions are forgotten after 60 days
    const cutoff = Date.now() - 60 * 864e5;
    for (const [k, t] of Object.entries(meta.d)) if (t < cutoff) delete meta.d[k];
    await this.ctx.storage.put({ saveMeta: meta, saveAt: Math.max(saveAt, updated) });
    for (const [k, vals] of Object.entries(backups)) {
      const list = (await this.ctx.storage.get(`bak:${k}`)) || [];
      for (const v of vals) if (!list.some((b) => b.v === v)) list.unshift({ t: Date.now(), v });
      await this.ctx.storage.put(`bak:${k}`, list.slice(0, 6));
    }
    return true;
  }

  async getBackups() {
    const all = await this.ctx.storage.list({ prefix: 'bak:' });
    const out = {};
    for (const [k, v] of all) out[k.slice(4)] = v;
    return out;
  }

  // ----- Admin tools for one account (called only by the admin routes below) -----
  async adminInfo() {
    const acct = await this.ctx.storage.get('acct');
    if (!acct) return null;
    const now = Date.now();
    const sessions = (await this.ctx.storage.get('sessions')) || {};
    const saves = await this.ctx.storage.list({ prefix: 'save:' });
    const keys = {};
    const careers = [];
    let season = null;
    let trophies = null;
    for (const [k, v] of saves) {
      keys[k.slice(5)] = typeof v === 'string' ? v.length : 0;
      try {
        if (/^save:pph-career-[1-3]$/.test(k)) { const c = summarizeCareer(JSON.parse(v)); if (c) careers.push(c); }
        else if (k === 'save:pph-season') season = summarizeSeason(JSON.parse(v));
        else if (k === 'save:pph-trophies') { const t = JSON.parse(v); if (t && t.got && typeof t.got === 'object') trophies = Object.keys(t.got).filter((id) => /^[a-z0-9_]{1,24}$/.test(id)).slice(0, 100); }
      } catch { /* a save that isn't valid JSON is just skipped */ }
    }
    careers.sort((a, b) => a.slot - b.slot);
    return {
      created: acct.created || null,
      sessions: Object.values(sessions).filter((e) => e > now).length,
      ban: (await this.ctx.storage.get('ban')) || null,
      saveAt: (await this.ctx.storage.get('saveAt')) || 0,
      keys, careers, season, trophies,
      inbox: (await this.ctx.storage.get('inbox')) || [],
    };
  }

  async setBan(on, reason) {
    if (!(await this.ctx.storage.get('acct'))) return false;
    if (on) {
      await this.ctx.storage.put('ban', { at: Date.now(), reason: String(reason || '').slice(0, 200) });
      await this.ctx.storage.delete('sessions');   // signs them out everywhere
    } else await this.ctx.storage.delete('ban');
    return true;
  }

  async setPassword(password) {
    if (!(await this.ctx.storage.get('acct'))) return false;
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const old = await this.ctx.storage.get('acct');
    await this.ctx.storage.put('acct', { ...old, salt: toHex(salt), hash: await hashPassword(password, salt) });
    await this.ctx.storage.delete('lock');
    await this.ctx.storage.delete('sessions');
    return true;
  }

  async revokeSessions() { await this.ctx.storage.delete('sessions'); return true; }

  async clearSave() {
    // Recorded as deletions, so the player's browsers drop their copies too instead of uploading them again
    const old = await this.ctx.storage.list({ prefix: 'save:' });
    const now = Date.now(), meta = { t: {}, d: {} };
    for (const [k, v] of old) {
      meta.d[k.slice(5)] = now;
      if (BACKUP_KEY_RE.test(k.slice(5))) { const list = (await this.ctx.storage.get(`bak:${k.slice(5)}`)) || []; list.unshift({ t: now, v }); await this.ctx.storage.put(`bak:${k.slice(5)}`, list.slice(0, 6)); }
    }
    if (old.size) await this.ctx.storage.delete([...old.keys()]);
    await this.ctx.storage.put({ saveMeta: meta, saveAt: now });
    return true;
  }

  async deleteAccount() { await this.ctx.storage.deleteAll(); return true; }

  // Gifts and messages waiting for the player. The game applies them to the player's career the next time they open it.
  async addInbox(item) {
    if (!(await this.ctx.storage.get('acct'))) return false;
    const inbox = (await this.ctx.storage.get('inbox')) || [];
    inbox.push(item);
    while (inbox.length > 50) inbox.shift();
    await this.ctx.storage.put('inbox', inbox);
    return true;
  }
  async getInbox() { return (await this.ctx.storage.get('inbox')) || []; }
  // Admin: take waiting items back before the player has received them
  async removeInbox(id) {
    const inbox = (await this.ctx.storage.get('inbox')) || [];
    const left = inbox.filter((i) => i.id !== id);
    if (left.length) await this.ctx.storage.put('inbox', left); else await this.ctx.storage.delete('inbox');
    return inbox.length - left.length;
  }
  async clearInbox() {
    const n = ((await this.ctx.storage.get('inbox')) || []).length;
    await this.ctx.storage.delete('inbox');
    return n;
  }
  // Admin: forget every friend, request and chat of this account (the route tells the other accounts)
  async clearSocial() {
    const st = this.ctx.storage;
    const friends = (await st.get('friends')) || [], incoming = (await st.get('reqIn')) || [], outgoing = (await st.get('reqOut')) || [];
    const keys = [...(await st.list({ prefix: 'chat:' })).keys(), ...(await st.list({ prefix: 'seen:' })).keys(), 'friends', 'reqIn', 'reqOut'];
    for (let i = 0; i < keys.length; i += 100) await st.delete(keys.slice(i, i + 100));
    return { friends, incoming, outgoing };
  }
  async claimInbox(ids) {
    const inbox = (await this.ctx.storage.get('inbox')) || [];
    const left = inbox.filter((i) => !ids.includes(i.id));
    if (left.length) await this.ctx.storage.put('inbox', left); else await this.ctx.storage.delete('inbox');
    return true;
  }

  // ----- The admin office: this same class also runs the one reserved "~admin" object -----
  async adminLogin(code) {
    const now = Date.now();
    const lock = (await this.ctx.storage.get('adminLock')) || { fails: 0, until: 0 };
    if (lock.until > now) return { ok: false, error: 'locked', retry: Math.ceil((lock.until - now) / 1000) };
    if (!(await checkAdminCode(this.env, code))) {
      lock.fails += 1;
      if (lock.fails >= ADMIN_MAX_FAILS) { lock.until = now + ADMIN_LOCK_MS; lock.fails = 0; }
      await this.ctx.storage.put('adminLock', lock);
      await this.audit({ a: 'admin sign-in failed' });
      return { ok: false, error: 'bad' };
    }
    if (lock.fails || lock.until) await this.ctx.storage.put('adminLock', { fails: 0, until: 0 });
    const secret = toHex(crypto.getRandomValues(new Uint8Array(32)));
    const sessions = (await this.ctx.storage.get('adminSessions')) || {};
    for (const [h, exp] of Object.entries(sessions)) if (exp < now) delete sessions[h];
    const keys = Object.keys(sessions);
    if (keys.length >= 5) delete sessions[keys[0]];
    sessions[await sha256(secret)] = now + ADMIN_SESSION_MS;
    await this.ctx.storage.put('adminSessions', sessions);
    await this.audit({ a: 'admin signed in' });
    return { ok: true, token: secret, expires: now + ADMIN_SESSION_MS };
  }

  async adminVerify(token) {
    const sessions = (await this.ctx.storage.get('adminSessions')) || {};
    const exp = sessions[await sha256(token)];
    return !!exp && exp > Date.now();
  }

  async adminRevokeAll() {
    await this.ctx.storage.delete('adminSessions');
    await this.audit({ a: 'all admin sign-ins ended' });
    return true;
  }

  async adminLogout(token) {
    const sessions = (await this.ctx.storage.get('adminSessions')) || {};
    delete sessions[await sha256(token)];
    await this.ctx.storage.put('adminSessions', sessions);
    await this.audit({ a: 'admin signed out' });
    return true;
  }

  // The registry of accounts the admin can see (Durable Objects can't be listed, so players check in here)
  async touch(name, activity, opts = {}) {
    const key = `u:${name}`;
    const cur = (await this.ctx.storage.get(key)) || { created: null, logins: 0, lastLogin: 0, lastSeen: 0 };
    const now = Date.now();
    cur.lastSeen = now;
    if (activity) cur.activity = String(activity).replace(/[^a-z]/g, '').slice(0, 12);
    cur.room = typeof opts.room === 'string' && /^[A-Z0-9]{4,8}$/.test(opts.room) && cur.activity === 'online' ? opts.room : '';
    if (opts.login) { cur.logins = (cur.logins || 0) + 1; cur.lastLogin = now; }
    if (opts.created) cur.created = opts.created;
    await this.ctx.storage.put(key, cur);
    return true;
  }
  // ----- Ranked ladder: a queue that pairs players, and Elo-style ratings -----
  async rankedQueue(name) {
    const now = Date.now();
    let q = ((await this.ctx.storage.get('rq')) || []).filter((e) => now - e.at < 45000);
    const mine = q.find((e) => e.name === name);
    if (mine && mine.code) { q = q.filter((e) => e.name !== name); await this.ctx.storage.put('rq', q); return { status: 'matched', code: mine.code, role: 'host' }; }
    const other = q.find((e) => e.name !== name && !e.code);
    if (other) {
      // pair up: the one who was waiting hosts, the newcomer joins
      const abc = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
      let code = ''; for (let i = 0; i < 5; i++) code += abc[Math.floor(Math.random() * abc.length)];
      other.code = code;
      q = q.filter((e) => e.name !== name);
      await this.ctx.storage.put('rq', q);
      await this.ctx.storage.put(`rm:${code}`, { host: other.name, guest: name, at: now, done: false });
      return { status: 'matched', code, role: 'guest' };
    }
    if (!mine) q.push({ name, at: now }); else mine.at = now;
    await this.ctx.storage.put('rq', q);
    return { status: 'waiting', ahead: q.filter((e) => !e.code && e.name !== name).length };
  }
  async rankedLeave(name) {
    const q = ((await this.ctx.storage.get('rq')) || []).filter((e) => e.name !== name);
    await this.ctx.storage.put('rq', q);
    return true;
  }
  async rankedEntry(name) { return (await this.ctx.storage.get(`lad:${name}`)) || { rating: 1000, w: 0, l: 0, streak: 0, games: 0 }; }
  // The ranked match (if any) a room code was made for, while it is still open: the room plays it and reports the result
  async rankedMatch(code) {
    const m = await this.ctx.storage.get(`rm:${code}`);
    if (!m || m.done || Date.now() - m.at > 2 * 60 * 60 * 1000) return null;
    return { host: m.host, guest: m.guest };
  }
  // The result, from the room that ran the game on the server (players' browsers can't report results any more)
  async rankedFinal(code, winner, loser, score) {
    const m = await this.ctx.storage.get(`rm:${code}`);
    if (!m) return { error: 'no-match' };
    if (m.done) return m.void ? { ok: true, void: true } : { ok: true, delta: m.delta, winner: m.winner, loser: m.loser };
    if (!((winner === m.host && loser === m.guest) || (winner === m.guest && loser === m.host))) return { error: 'not-in-match' };
    return this.rankedApply(code, m, winner === m.host, String(score || '').slice(0, 12));
  }
  async rankedApply(code, m, hostWon, score) {
    m.done = true; m.hostWon = !!hostWon; m.score = score; m.endAt = Date.now();
    const winner = hostWon ? m.host : m.guest, loser = hostWon ? m.guest : m.host;
    const W = await this.rankedEntry(winner), L = await this.rankedEntry(loser);
    const exp = 1 / (1 + Math.pow(10, (L.rating - W.rating) / 400));
    // The same two players over and over (a friend, or a second account, feeding wins) count for less and less:
    // full rating for the first game of the day between them, then half, a quarter, then nothing for the rest of the day
    const pk = `rpair:${[winner, loser].sort().join('|')}`;
    const pair = ((await this.ctx.storage.get(pk)) || []).filter((t) => Date.now() - t < 864e5);
    const weight = [1, 0.5, 0.25][pair.length] ?? 0;
    pair.push(Date.now());
    await this.ctx.storage.put(pk, pair.slice(-20));
    const delta = Math.round(32 * (1 - exp) * weight);
    W.rating += delta; W.w++; W.games++; W.streak = Math.max(1, W.streak + 1); W.last = Date.now();
    L.rating = Math.max(100, L.rating - delta); L.l++; L.games++; L.streak = Math.min(-1, L.streak - 1); L.last = Date.now();
    m.delta = delta; m.winner = winner; m.loser = loser;
    await this.ctx.storage.put({ [`lad:${winner}`]: W, [`lad:${loser}`]: L, [`rm:${code}`]: m });
    return { ok: true, delta, winner, loser };
  }
  async rankedLadder(name) {
    const all = await this.ctx.storage.list({ prefix: 'lad:' });
    const rows = [...all].map(([k, v]) => ({ name: k.slice(4), ...v })).sort((a, b) => b.rating - a.rating || b.w - a.w);
    const top = rows.slice(0, 50).map((r, i) => ({ rank: i + 1, ...r }));
    const idx = rows.findIndex((r) => r.name === name);
    return { top, me: idx >= 0 ? { rank: idx + 1, ...rows[idx] } : { rank: null, ...(await this.rankedEntry(name)), name }, players: rows.length };
  }
  async patchUser(name, patch) {
    const key = `u:${name}`;
    const cur = (await this.ctx.storage.get(key)) || { created: null, logins: 0, lastLogin: 0, lastSeen: 0 };
    await this.ctx.storage.put(key, { ...cur, ...patch });
    return true;
  }
  async getUserEntry(name) { return (await this.ctx.storage.get(`u:${name}`)) || null; }
  async removeUser(name) { await this.ctx.storage.delete(`u:${name}`); return true; }

  // ---------- Friends and chat (each account keeps its own lists) ----------
  async exists() { return !!(await this.ctx.storage.get('acct')); }
  async social() {
    const g = (k) => this.ctx.storage.get(k);
    const friends = (await g('friends')) || [];
    const unread = {};
    for (const f of friends) { const seen = (await g(`seen:${f}`)) || 0; unread[f] = ((await g(`chat:${f}`)) || []).filter((m) => m.t > seen && m.from === f).length; }
    return { friends, reqIn: (await g('reqIn')) || [], reqOut: (await g('reqOut')) || [], unread };
  }
  async listPut(key, name, on, cap) {
    let l = (await this.ctx.storage.get(key)) || [];
    l = l.filter((x) => x !== name);
    if (on) { l.push(name); while (l.length > cap) l.shift(); }
    await this.ctx.storage.put(key, l);
    return l.length;
  }
  async becomeFriends(name) {
    const n = await this.listPut('friends', name, true, 60);
    await this.listPut('reqIn', name, false, 30); await this.listPut('reqOut', name, false, 30);
    return n;
  }
  async dropFriend(name) { await this.listPut('friends', name, false, 60); await this.ctx.storage.delete(`chat:${name}`); await this.ctx.storage.delete(`seen:${name}`); return true; }
  async chatPush(other, msg) {
    const l = (await this.ctx.storage.get(`chat:${other}`)) || [];
    l.push(msg); while (l.length > 60) l.shift();
    await this.ctx.storage.put(`chat:${other}`, l);
    return true;
  }
  // Practice drills: the best score in each
  async drillsGet() { return (await this.ctx.storage.get('drills')) || {}; }
  // A drill run starts on the server: a score is only taken for a run that was started, once, and that lasted long enough
  // to have made those shots (a score posted straight to the API with no run behind it is refused)
  async drillStart(drill) {
    const id = crypto.randomUUID().slice(0, 12);
    await this.ctx.storage.put(`drun:${drill}`, { id, at: Date.now() });
    return id;
  }
  async drillFinish(drill, id, score) {
    const run = await this.ctx.storage.get(`drun:${drill}`);
    if (!run || run.id !== id) return { error: 'no-run' };
    await this.ctx.storage.delete(`drun:${drill}`);
    const secs = (Date.now() - run.at) / 1000;
    if (secs > 45 * 60) return { error: 'expired' };
    if (secs < DRILL_MIN_SECS[drill](score)) return { error: 'too-fast' };
    return { best: await this.drillPut(drill, score) };
  }
  async drillPut(drill, score) {
    const m = (await this.ctx.storage.get('drills')) || {};
    if (!(m[drill] >= score)) { m[drill] = score; await this.ctx.storage.put('drills', m); }
    return m[drill];
  }
  // Game invites from friends: one per friend, kept for a few minutes
  async inviteSet(from, room) {
    const m = (await this.ctx.storage.get('invites')) || {};
    m[from] = { room, t: Date.now() };
    for (const k of Object.keys(m)) if (Date.now() - m[k].t > INVITE_MS) delete m[k];
    await this.ctx.storage.put('invites', m);
    return true;
  }
  async invitesGet() {
    const m = (await this.ctx.storage.get('invites')) || {};
    return Object.entries(m).filter(([, v]) => Date.now() - v.t < INVITE_MS).map(([from, v]) => ({ from, room: v.room, t: v.t }));
  }
  async inviteDrop(from) {
    const m = (await this.ctx.storage.get('invites')) || {};
    if (m[from]) { delete m[from]; await this.ctx.storage.put('invites', m); }
    return true;
  }
  async chatRead(other) {
    const l = (await this.ctx.storage.get(`chat:${other}`)) || [];
    await this.ctx.storage.put(`seen:${other}`, Date.now());
    return l;
  }

  // Rate limiting: counts hits per key in a time window. Returns 0 when allowed, otherwise the seconds left to wait.
  async rateHit(key, limit, windowMs) {
    const now = Date.now(), k = 'rl:' + key;
    let rec = await this.ctx.storage.get(k);
    if (!rec || now - rec.t0 > windowMs) rec = { n: 0, t0: now };
    rec.n++;
    await this.ctx.storage.put(k, rec);
    this.rlCount = (this.rlCount || 0) + 1;
    if (this.rlCount % 200 === 0) {            // now and then forget old counters so the list never grows for ever
      const old = [];
      for (const [name, v] of await this.ctx.storage.list({ prefix: 'rl:' })) if (now - v.t0 > 2 * 3600 * 1000) old.push(name);
      for (let i = 0; i < old.length; i += 100) await this.ctx.storage.delete(old.slice(i, i + 100));
    }
    return rec.n <= limit ? 0 : Math.max(1, Math.ceil((rec.t0 + windowMs - now) / 1000));
  }
  async listUsers() {
    const all = await this.ctx.storage.list({ prefix: 'u:' });
    return [...all].map(([k, v]) => ({ username: k.slice(2), ...v }));
  }

  async adminOverview() {
    const now = Date.now();
    const users = await this.listUsers();
    users.sort((a, b) => (b.lastSeen || 0) - (a.lastSeen || 0));
    const day = 864e5;
    return {
      now,
      settings: await this.getSettings(),
      stats: {
        total: users.length,
        online: users.filter((u) => now - (u.lastSeen || 0) < ONLINE_MS).length,
        newToday: users.filter((u) => u.created && now - u.created < day).length,
        newWeek: users.filter((u) => u.created && now - u.created < 7 * day).length,
        suspended: users.filter((u) => u.banned).length,
      },
      users: users.map((u) => ({ ...u, online: now - (u.lastSeen || 0) < ONLINE_MS })),
      announcements: await this.activeAnnouncements(),
    };
  }

  async getSettings() { return { signups: true, ...((await this.ctx.storage.get('settings')) || {}) }; }
  async setSettings(patch) {
    const cur = await this.getSettings();
    await this.ctx.storage.put('settings', { ...cur, ...patch });
    return true;
  }

  async activeAnnouncements() {
    const now = Date.now();
    const all = (await this.ctx.storage.get('ann')) || [];
    const live = all.filter((a) => a.until > now);
    if (live.length !== all.length) await this.ctx.storage.put('ann', live);
    return live;
  }
  async addAnnouncement(text, hours) {
    const live = await this.activeAnnouncements();
    const now = Date.now();
    live.push({ id: toHex(crypto.getRandomValues(new Uint8Array(4))), text, at: now, until: now + hours * 36e5 });
    while (live.length > 10) live.shift();
    await this.ctx.storage.put('ann', live);
    return true;
  }
  async removeAnnouncement(id) {
    const live = await this.activeAnnouncements();
    await this.ctx.storage.put('ann', live.filter((a) => a.id !== id));
    return true;
  }

  async audit(entry) {
    const log = (await this.ctx.storage.get('audit')) || [];
    log.push({ t: Date.now(), ...entry });
    if (log.length > 300) log.splice(0, log.length - 300);
    await this.ctx.storage.put('audit', log);
    return true;
  }
  async getAudit() { return ((await this.ctx.storage.get('audit')) || []).slice().reverse(); }

  async verify(secret) {
    if (await this.ctx.storage.get('ban')) return false;
    const sessions = (await this.ctx.storage.get('sessions')) || {};
    const exp = sessions[await sha256(secret)];
    return !!exp && exp > Date.now();
  }

  async logout(secret) {
    const sessions = (await this.ctx.storage.get('sessions')) || {};
    delete sessions[await sha256(secret)];
    await this.ctx.storage.put('sessions', sessions);
    return true;
  }
}

const json = (obj, status = 200) => Response.json(obj, { status, headers: { 'Cache-Control': 'no-store' } });
const userStub = (env, name) => env.USERS.get(env.USERS.idFromName(name));

async function readJson(request, max = 2000) {
  try {
    const text = await request.text();
    if (text.length > max) return null;
    const v = JSON.parse(text);
    return v && typeof v === 'object' ? v : null;
  } catch { return null; }
}

// Splits a "username.secret" token and checks it against that user's sessions. Returns the username, or null.
async function authenticate(env, raw) {
  if (typeof raw !== 'string') return null;
  const dot = raw.indexOf('.');
  if (dot < 3) return null;
  const name = raw.slice(0, dot), secret = raw.slice(dot + 1);
  if (!USERNAME_RE.test(name) || !/^[0-9a-f]{64}$/.test(secret)) return null;
  return (await userStub(env, name).verify(secret)) ? name : null;
}
const bearer = (request) => (request.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');

const SAVE_KEY_RE = /^pph-[a-z0-9_-]{1,40}$/i;
const BACKUP_KEY_RE = /^pph-(career-\d+|season|draft|franchise|soccer-(career|season|manager|draft)|golf-career)$/;
const cleanTimes = (o) => {
  if (!o || typeof o !== 'object' || Array.isArray(o)) return {};
  const out = {};
  for (const [k, v] of Object.entries(o).slice(0, 60)) if (SAVE_KEY_RE.test(k) && Number.isFinite(v) && v > 0) out[k] = Math.min(v, Date.now() + 864e5);
  return out;
};
async function handleSave(request, env, path = '/api/save') {
  const user = await authenticate(env, bearer(request));
  if (!user) return json({ error: 'not-logged-in' }, 401);
  const stub = userStub(env, user);
  if (path === '/api/save/backups') return request.method === 'GET' ? json({ backups: await stub.getBackups() }) : json({ error: 'method' }, 405);
  if (request.method === 'GET') return json(await stub.getSave());
  if (request.method !== 'PUT') return json({ error: 'method' }, 405);
  const body = await readJson(request, 1_000_000);
  const data = body && body.data && typeof body.data === 'object' ? body.data : null;
  if (!data) return json({ error: 'bad' }, 400);
  const keys = Object.keys(data);
  if (keys.length > 40 || keys.some((k) => !SAVE_KEY_RE.test(k) || k === 'pph-auth' || typeof data[k] !== 'string' || data[k].length > 120000)) return json({ error: 'bad' }, 400);
  const updated = Number.isFinite(body.updated) ? Math.min(body.updated, Date.now() + 864e5) : Date.now();
  let bak = null;
  if (body.bak && typeof body.bak === 'object') {
    bak = {};
    for (const [k, v] of Object.entries(body.bak).slice(0, 12)) if (BACKUP_KEY_RE.test(k) && typeof v === 'string' && v.length <= 120000) bak[k] = v;
  }
  const hasTimes = body.times && typeof body.times === 'object';
  await stub.putSave(data, updated, hasTimes ? cleanTimes(body.times) : null, hasTimes ? cleanTimes(body.deleted) : null, bak);
  return json({ ok: true, updated });
}

async function handleAccount(request, env, path, ctx) {
  if (path === '/api/me' && request.method === 'GET') {
    const user = await authenticate(env, bearer(request));
    if (!user) return json({ error: 'not-logged-in' }, 401);
    // Players check in every minute or two: that is how the admin sees who is online and what they are doing
    const q = new URL(request.url).searchParams;
    ctx.waitUntil(adminStub(env).touch(user, q.get('a'), { room: q.get('r') }).catch(() => {}));
    return json({ username: user });
  }
  if (request.method !== 'POST') return json({ error: 'method' }, 405);

  if (path === '/api/logout') {
    const raw = bearer(request), user = await authenticate(env, raw);
    if (user) await userStub(env, user).logout(raw.slice(raw.indexOf('.') + 1));
    return json({ ok: true });
  }

  const body = await readJson(request);
  const username = body && typeof body.username === 'string' ? body.username.trim().toLowerCase() : '';
  const password = body && typeof body.password === 'string' ? body.password : '';
  if (!USERNAME_RE.test(username)) return json({ error: 'bad-username' }, 400);
  if (password.length < 8 || password.length > 128) return json({ error: 'bad-password' }, 400);

  // Slow down floods from one network before the expensive password hashing. Cloudflare always sets CF-Connecting-IP;
  // without it (local testing) nothing is limited. Only a hash of the address is kept.
  const ip = request.headers.get('CF-Connecting-IP');
  if (ip && (path === '/api/register' || path === '/api/login')) {
    const rl = path === '/api/register' ? RL_REGISTER : RL_LOGIN;
    const wait = await env.USERS.get(env.USERS.idFromName(RL_ID)).rateHit(`${path === '/api/register' ? 'reg' : 'login'}:${(await sha256('rl|' + ip)).slice(0, 24)}`, rl.limit, rl.windowMs);
    if (wait) return json({ error: 'slow-down', retry: wait }, 429);
  }

  if (path === '/api/register') {
    if (RESERVED_NAMES.test(username)) return json({ error: 'reserved' }, 400);
    if (!(await adminStub(env).getSettings()).signups) return json({ error: 'closed' }, 403);
    const r = await userStub(env, username).register(username, password);
    if (!r.ok) return json({ error: 'taken' }, 409);
    ctx.waitUntil(adminStub(env).touch(username, 'menu', { login: true, created: Date.now() }).catch(() => {}));
    return json({ username, token: r.token });
  }
  if (path === '/api/login') {
    const r = await userStub(env, username).login(username, password);
    if (r.ok) {
      ctx.waitUntil(adminStub(env).touch(username, 'menu', { login: true }).catch(() => {}));
      return json({ username, token: r.token });
    }
    if (r.error === 'banned') return json({ error: 'banned' }, 403);
    return r.error === 'locked' ? json({ error: 'locked', retry: r.retry }, 429) : json({ error: 'bad' }, 401);
  }
  return json({ error: 'not-found' }, 404);
}

// ---------- Admin helpers and routes ----------
async function checkAdminCode(env, code) {
  if (typeof code !== 'string' || !code.trim() || code.length > 100) return false;
  const salt = fromHex(ADMIN_SALT);
  const given = await hashPassword(normCode(code), salt);
  const custom = typeof env.ADMIN_CODE === 'string' && env.ADMIN_CODE.trim();
  const want = custom ? await hashPassword(normCode(env.ADMIN_CODE), salt) : ADMIN_HASH;
  return safeEqual(given, want);
}

const adminStub = (env) => env.USERS.get(env.USERS.idFromName(ADMIN_ID));

// The same score the game shows: the average of the eleven ratings, plus 6
function careerOvr(ratings) {
  const v = Object.values(ratings || {}).filter((n) => typeof n === 'number');
  return v.length ? Math.max(40, Math.min(99, Math.round(v.reduce((a, b) => a + b, 0) / v.length + 6))) : 0;
}
// Saves are written by the players' own browsers, so nothing in them is trusted: the admin page only ever receives
// plain numbers and short plain strings built here.
const toNum = (v) => { const n = Number(v); return Number.isFinite(n) ? Math.max(-1e9, Math.min(1e9, n)) : 0; };
const toText = (v, max) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f<>]/g, '').slice(0, max) : '');
const RATING_KEYS = ['three', 'mid', 'inside', 'dunk', 'pass', 'handle', 'speed', 'def', 'steal', 'block', 'reb'];
function summarizeCareer(s) {
  const c = s && s.career;
  if (!c || typeof c !== 'object') return null;
  const ratings = {};
  for (const k of RATING_KEYS) ratings[k] = c.ratings ? toNum(c.ratings[k]) : 0;
  return {
    slot: Math.max(1, Math.min(3, toNum(s.slot) || 1)),
    name: `${toText(c.first, 20)} ${toText(c.last, 20)}`.trim(),
    pos: POS_NAMES[toNum(c.pos)] || '?',
    archetype: toText(c.archetype, 24),
    ovr: careerOvr(ratings),
    ratings,
    rp: toNum(c.rp), games: toNum(c.games), titles: toNum(c.titles), upgrades: toNum(c.upgrades),
    team: toNum(s.team), year: toNum(s.year) || 1,
    adminUnlock: c.adminUnlock === true,
  };
}
function summarizeSeason(s) {
  if (!s || typeof s !== 'object') return null;
  const team = toNum(s.team);
  let w = 0, l = 0;
  for (const round of Array.isArray(s.schedule) ? s.schedule : []) for (const g of Array.isArray(round) ? round : []) {
    if (!g || g.hs == null || (g.h !== team && g.a !== team)) continue;
    const mine = g.h === team ? g.hs : g.as, theirs = g.h === team ? g.as : g.hs;
    if (mine > theirs) w++; else l++;
  }
  return { team, year: toNum(s.year) || 1, wins: w, losses: l, champion: !!(s.playoffs && s.playoffs.champion === team) };
}

// Checks and tidies a gift before it is stored (the admin page is not trusted: everything is validated here)
function cleanGift(g) {
  if (!g || typeof g !== 'object') return null;
  const int = (v, lo, hi) => { const n = Math.round(Number(v)); return Number.isFinite(n) && n >= lo && n <= hi ? n : null; };
  const base = {
    id: toHex(crypto.getRandomValues(new Uint8Array(4))), at: Date.now(),
    note: typeof g.note === 'string' ? g.note.trim().slice(0, 200) : '',
    slot: [1, 2, 3].includes(Number(g.slot)) ? Number(g.slot) : 0,
  };
  switch (g.type) {
    case 'rp': { const n = int(g.amount, 1, 100000); return n === null ? null : { ...base, type: 'rp', amount: n }; }
    case 'attr': {
      const n = int(g.amount, -50, 50);
      return n === null || n === 0 || !GIFT_ATTRS.includes(g.attr) ? null : { ...base, type: 'attr', attr: g.attr, amount: n };
    }
    case 'titles': { const n = int(g.amount, 1, 50); return n === null ? null : { ...base, type: 'titles', amount: n }; }
    case 'maxRatings': return { ...base, type: 'maxRatings' };
    case 'unlockStyles': return { ...base, type: 'unlockStyles' };
    case 'heal': return { ...base, type: 'heal' };
    // Taking things away. They are applied on the player's side exactly like gifts (once, with the admin's note shown),
    // and never push a number past its floor: Rep Points stop at 0, ratings at 40, championships at 0.
    case 'takeRp': { const n = int(g.amount, 1, 100000); return n === null ? null : { ...base, type: 'takeRp', amount: n }; }
    case 'takeTitles': { const n = int(g.amount, 1, 50); return n === null ? null : { ...base, type: 'takeTitles', amount: n }; }
    case 'lockStyles': return { ...base, type: 'lockStyles' };
    case 'deleteCareer': return base.slot ? { ...base, type: 'deleteCareer' } : null;       // needs an explicit slot: never "all by accident"
    case 'resetTrophies': return { ...base, type: 'resetTrophies', slot: 0 };
    case 'takeTrophy': { const id = typeof g.trophy === 'string' && /^[a-z0-9_]{1,24}$/.test(g.trophy) ? g.trophy : null; return id ? { ...base, type: 'takeTrophy', trophy: id, slot: 0 } : null; }
    case 'message': {
      const text = typeof g.text === 'string' ? g.text.trim().slice(0, 400) : '';
      return text ? { ...base, type: 'message', text, slot: 0 } : null;
    }
    default: return null;
  }
}
const DESTRUCTIVE = ['deleteCareer', 'resetTrophies', 'takeTrophy'];   // never sent to everyone in one go
const isTake = (g) => DESTRUCTIVE.includes(g.type) || ['takeRp', 'takeTitles', 'lockStyles'].includes(g.type) || (g.type === 'attr' && g.amount < 0);
const describeGift = (g) => ({ rp: `+${g.amount} Rep Points`, attr: `${g.attr === 'all' ? 'every rating' : g.attr} ${g.amount > 0 ? '+' : ''}${g.amount}`, titles: `+${g.amount} championship(s)`, message: 'message', maxRatings: 'all ratings to 99', unlockStyles: 'unlock all play styles', heal: 'heal injuries and fatigue', takeRp: `-${g.amount} Rep Points`, takeTitles: `-${g.amount} championship(s)`, lockStyles: 'lock the play styles again', deleteCareer: 'delete the career', resetTrophies: 'reset the Trophy Room', takeTrophy: `remove trophy ${g.trophy}` })[g.type] || g.type;

async function handleAdmin(request, env, path) {
  const admin = adminStub(env);
  const url = new URL(request.url);
  if (path === '/api/admin/login') {
    if (request.method !== 'POST') return json({ error: 'method' }, 405);
    const body = await readJson(request);
    const r = await admin.adminLogin(body && typeof body.code === 'string' ? body.code : '');
    if (r.ok) return json({ token: r.token, expires: r.expires });
    return r.error === 'locked' ? json({ error: 'locked', retry: r.retry }, 429) : json({ error: 'bad' }, 401);
  }
  // Everything below needs a valid admin sign-in
  const token = request.headers.get('X-Admin-Token') || '';
  if (!/^[0-9a-f]{64}$/.test(token) || !(await admin.adminVerify(token))) return json({ error: 'not-admin' }, 401);
  const post = request.method === 'POST';

  if (path === '/api/admin/overview' && request.method === 'GET') return json(await admin.adminOverview());
  if (path === '/api/admin/audit' && request.method === 'GET') return json({ items: await admin.getAudit() });
  if (path === '/api/admin/user' && request.method === 'GET') {
    const name = (url.searchParams.get('u') || '').toLowerCase();
    if (!USERNAME_RE.test(name)) return json({ error: 'bad-username' }, 400);
    const info = await userStub(env, name).adminInfo();
    if (!info) return json({ error: 'not-found' }, 404);
    return json({ username: name, ...info, entry: await admin.getUserEntry(name) });
  }
  if (path === '/api/admin/logout' && post) { await admin.adminLogout(token); return json({ ok: true }); }
  if (!post) return json({ error: 'method' }, 405);

  const body = (await readJson(request, 6000)) || {};
  const name = typeof body.username === 'string' ? body.username.trim().toLowerCase() : '';
  const needUser = () => USERNAME_RE.test(name);

  if (path === '/api/admin/gift') {
    const gift = cleanGift(body.gift);
    if (!gift) return json({ error: 'bad-gift' }, 400);
    if (name === '*') {
      if (DESTRUCTIVE.includes(gift.type)) return json({ error: 'not-for-everyone' }, 400);
      const users = (await admin.listUsers()).slice(0, 2000);
      let sent = 0;
      for (let i = 0; i < users.length; i += 25) {
        const batch = await Promise.all(users.slice(i, i + 25).map((u) => userStub(env, u.username).addInbox({ ...gift, id: toHex(crypto.getRandomValues(new Uint8Array(4))) })));
        sent += batch.filter(Boolean).length;
      }
      await admin.audit({ a: isTake(gift) ? 'taken from everyone' : 'gift to everyone', target: '*', detail: `${describeGift(gift)}${gift.slot ? ` (slot ${gift.slot})` : ''} sent to ${sent}` });
      return json({ ok: true, sent });
    }
    if (!needUser()) return json({ error: 'bad-username' }, 400);
    if (!(await userStub(env, name).addInbox(gift))) return json({ error: 'not-found' }, 404);
    await admin.audit({ a: isTake(gift) ? 'take away' : 'gift', target: name, detail: `${describeGift(gift)}${gift.slot ? ` (slot ${gift.slot})` : ''}` });
    return json({ ok: true, sent: 1 });
  }
  if (path === '/api/admin/inbox/remove' || path === '/api/admin/inbox/clear') {
    if (!needUser()) return json({ error: 'bad-username' }, 400);
    const stub = userStub(env, name);
    if (!(await stub.exists())) return json({ error: 'not-found' }, 404);
    if (path === '/api/admin/inbox/clear') {
      const n = await stub.clearInbox();
      await admin.audit({ a: 'waiting gifts cancelled', target: name, detail: `${n} item${n === 1 ? '' : 's'} removed` });
      return json({ ok: true, removed: n });
    }
    const id = typeof body.id === 'string' && /^[0-9a-f]{8}$/.test(body.id) ? body.id : null;
    if (!id) return json({ error: 'bad' }, 400);
    const n = await stub.removeInbox(id);
    await admin.audit({ a: 'waiting gift cancelled', target: name, detail: id });
    return json({ ok: true, removed: n });
  }
  if (path === '/api/admin/clear-social') {
    if (!needUser()) return json({ error: 'bad-username' }, 400);
    const stub = userStub(env, name);
    if (!(await stub.exists())) return json({ error: 'not-found' }, 404);
    const old = await stub.clearSocial();
    // the other side forgets them too: friends, and requests in either direction
    for (const f of old.friends) await userStub(env, f).dropFriend(name).catch(() => {});
    for (const x of old.incoming) await userStub(env, x).listPut('reqOut', name, false, 30).catch(() => {});
    for (const x of old.outgoing) await userStub(env, x).listPut('reqIn', name, false, 30).catch(() => {});
    await admin.audit({ a: 'friends and chats cleared', target: name, detail: `${old.friends.length} friend${old.friends.length === 1 ? '' : 's'} removed` });
    return json({ ok: true, friends: old.friends.length });
  }
  if (path === '/api/admin/ban') {
    if (!needUser()) return json({ error: 'bad-username' }, 400);
    const on = !!body.on;
    if (!(await userStub(env, name).setBan(on, body.reason))) return json({ error: 'not-found' }, 404);
    await admin.patchUser(name, { banned: on });
    await admin.audit({ a: on ? 'suspended' : 'unsuspended', target: name, detail: on ? String(body.reason || '').slice(0, 120) : '' });
    return json({ ok: true });
  }
  if (path === '/api/admin/password') {
    if (!needUser()) return json({ error: 'bad-username' }, 400);
    const pw = typeof body.password === 'string' ? body.password : '';
    if (pw.length < 8 || pw.length > 128) return json({ error: 'bad-password' }, 400);
    if (!(await userStub(env, name).setPassword(pw))) return json({ error: 'not-found' }, 404);
    await admin.audit({ a: 'password reset', target: name });
    return json({ ok: true });
  }
  if (path === '/api/admin/signout-user') {
    if (!needUser()) return json({ error: 'bad-username' }, 400);
    await userStub(env, name).revokeSessions();
    await admin.audit({ a: 'signed out everywhere', target: name });
    return json({ ok: true });
  }
  if (path === '/api/admin/clear-save') {
    if (!needUser()) return json({ error: 'bad-username' }, 400);
    await userStub(env, name).clearSave();
    await admin.audit({ a: 'cloud save cleared', target: name });
    return json({ ok: true });
  }
  if (path === '/api/admin/delete') {
    if (!needUser() || body.confirm !== name) return json({ error: 'bad-username' }, 400);
    await userStub(env, name).deleteAccount();
    await admin.removeUser(name);
    await admin.audit({ a: 'account deleted', target: name });
    return json({ ok: true });
  }
  if (path === '/api/admin/revoke-admins') {
    await admin.adminRevokeAll();
    return json({ ok: true });
  }
  if (path === '/api/admin/settings') {
    if (typeof body.signups !== 'boolean') return json({ error: 'bad' }, 400);
    await admin.setSettings({ signups: body.signups });
    await admin.audit({ a: body.signups ? 'new sign-ups opened' : 'new sign-ups paused' });
    return json({ ok: true });
  }
  if (path === '/api/admin/announce') {
    const text = typeof body.text === 'string' ? body.text.trim().slice(0, 300) : '';
    const hours = Math.round(Number(body.hours));
    if (!text || !Number.isFinite(hours) || hours < 1 || hours > 720) return json({ error: 'bad' }, 400);
    await admin.addAnnouncement(text, hours);
    await admin.audit({ a: 'announcement posted', detail: text.slice(0, 80) });
    return json({ ok: true });
  }
  if (path === '/api/admin/announce/remove') {
    if (typeof body.id !== 'string' || !/^[0-9a-f]{8}$/.test(body.id)) return json({ error: 'bad' }, 400);
    await admin.removeAnnouncement(body.id);
    await admin.audit({ a: 'announcement removed' });
    return json({ ok: true });
  }
  return json({ error: 'not-found' }, 404);
}

// What a player's game asks for: waiting gifts and the current announcements
async function handleInbox(request, env, path) {
  const user = await authenticate(env, bearer(request));
  if (!user) return json({ error: 'not-logged-in' }, 401);
  const stub = userStub(env, user);
  if (path === '/api/inbox' && request.method === 'GET') return json({ items: await stub.getInbox() });
  if (path === '/api/inbox/claim' && request.method === 'POST') {
    const body = await readJson(request);
    const ids = body && Array.isArray(body.ids) ? body.ids.filter((x) => typeof x === 'string' && /^[0-9a-f]{8}$/.test(x)).slice(0, 50) : [];
    await stub.claimInbox(ids);
    return json({ ok: true });
  }
  return json({ error: 'method' }, 405);
}

// ---------- Friends and chat ----------
// Ranked play: a queue that pairs any two players, ratings that move with each result, and a ladder
async function handleRanked(request, env, path) {
  const me = await authenticate(env, bearer(request));
  if (!me) return json({ error: 'not-logged-in' }, 401);
  const admin = adminStub(env);
  if (path === '/api/ranked/ladder') return json(await admin.rankedLadder(me));
  if (request.method !== 'POST') return json({ error: 'method' }, 405);
  const lim = await env.USERS.get(env.USERS.idFromName(RL_ID)).rateHit('rk:' + me, 90, 60 * 1000);
  if (lim) return json({ error: 'slow-down', retry: lim }, 429);
  if (path === '/api/ranked/queue') return json(await admin.rankedQueue(me));
  if (path === '/api/ranked/leave') { await admin.rankedLeave(me); return json({ ok: true }); }
  return json({ error: 'not-found' }, 404);
}

async function handleFriends(request, env, path) {
  const me = await authenticate(env, bearer(request));
  if (!me) return json({ error: 'not-logged-in' }, 401);
  const mine = userStub(env, me), now = Date.now();
  const limit = async (key, n, ms) => { const w = await env.USERS.get(env.USERS.idFromName(RL_ID)).rateHit(key + ':' + me, n, ms); return w ? json({ error: 'slow-down', retry: w }, 429) : null; };
  const nameOf = (v) => (typeof v === 'string' ? v.trim().toLowerCase() : '');

  if (path === '/api/friends' && request.method === 'GET') {
    const st = await mine.social();
    const admin = adminStub(env);
    const friends = await Promise.all(st.friends.map(async (name) => {
      const e = await admin.getUserEntry(name);
      const online = !!e && now - (e.lastSeen || 0) < ONLINE_MS;
      return { name, online, activity: online ? String(e.activity || '').slice(0, 12) : '', room: online && e.activity === 'online' && e.room ? e.room : '', lastSeen: e ? e.lastSeen || 0 : 0, unread: st.unread[name] || 0 };
    }));
    const invites = (await mine.invitesGet()).filter((v) => st.friends.includes(v.from));
    return json({ me, friends, incoming: st.reqIn, outgoing: st.reqOut, invites });
  }
  if (request.method !== 'POST') return json({ error: 'method' }, 405);
  const body = await readJson(request, 1200);
  if (!body) return json({ error: 'bad' }, 400);
  const other = nameOf(body.username ?? body.to ?? body.with);

  if (path === '/api/friends/add') {
    const lim = await limit('fr', 30, 3600 * 1000); if (lim) return lim;
    if (!USERNAME_RE.test(other) || other === me) return json({ error: 'bad-username' }, 400);
    const target = userStub(env, other);
    if (!(await target.exists())) return json({ error: 'no-user' }, 404);
    const st = await mine.social();
    if (st.friends.includes(other)) return json({ ok: true, status: 'friends' });
    if (st.friends.length >= 60) return json({ error: 'full' }, 400);
    if (st.reqIn.includes(other)) { await mine.becomeFriends(other); await target.becomeFriends(me); return json({ ok: true, status: 'friends' }); }
    await target.listPut('reqIn', me, true, 30);
    await mine.listPut('reqOut', other, true, 30);
    return json({ ok: true, status: 'sent' });
  }
  if (!USERNAME_RE.test(other)) return json({ error: 'bad-username' }, 400);
  const target = userStub(env, other);
  if (path === '/api/friends/accept') {
    const st = await mine.social();
    if (!st.reqIn.includes(other)) return json({ error: 'no-request' }, 404);
    await mine.becomeFriends(other); await target.becomeFriends(me);
    return json({ ok: true });
  }
  if (path === '/api/friends/decline') { await mine.listPut('reqIn', other, false, 30); await target.listPut('reqOut', me, false, 30); return json({ ok: true }); }
  if (path === '/api/friends/remove') { await mine.dropFriend(other); await target.dropFriend(me); return json({ ok: true }); }
  if (path === '/api/friends/invite') {
    const lim = await limit('inv', 20, 10 * 60 * 1000); if (lim) return lim;
    const room = typeof body.room === 'string' && /^[A-Z0-9]{4,8}$/.test(body.room) ? body.room : null;
    if (!room) return json({ error: 'bad' }, 400);
    const st = await mine.social();
    if (!st.friends.includes(other)) return json({ error: 'not-friends' }, 403);
    await target.inviteSet(me, room);
    return json({ ok: true });
  }
  if (path === '/api/friends/invite-dismiss') { await mine.inviteDrop(other); return json({ ok: true }); }
  if (path === '/api/chat') {
    const st = await mine.social();
    if (!st.friends.includes(other)) return json({ error: 'not-friends' }, 403);
    if (body.read === true) return json({ items: await mine.chatRead(other) });
    const lim = await limit('chat', 40, 60 * 1000); if (lim) return lim;
    const text = typeof body.text === 'string' ? body.text.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 200) : '';
    if (!text) return json({ error: 'empty' }, 400);
    const msg = { from: me, text, t: now };
    await mine.chatPush(other, msg); await target.chatPush(me, msg);
    await mine.chatRead(other);
    return json({ ok: true });
  }
  return json({ error: 'not-found' }, 404);
}

// ---------- Practice drills: your best scores, and a leaderboard of you and your friends ----------
const DRILLS = new Set(['ft', 'spot', 'cross']);
const DRILL_MAX = { ft: 25, spot: 10, cross: 8 };
// The quickest a real run can be: every shot takes a meter, a flight and a reset (about 2 s; counted at 1 s to be safe).
// Free throws run until the first miss, so a streak of n is at least n shots; the others always take all their shots.
const DRILL_MIN_SECS = { ft: (n) => n * 1.0, spot: () => 10 * 1.0, cross: () => 8 * 1.2 };
async function handleDrills(request, env, path, url) {
  const me = await authenticate(env, bearer(request));
  if (!me) return json({ error: 'not-logged-in' }, 401);
  const mine = userStub(env, me);
  if (path === '/api/drills/start') {
    if (request.method !== 'POST') return json({ error: 'method' }, 405);
    const lim = await env.USERS.get(env.USERS.idFromName(RL_ID)).rateHit('drillgo:' + me, 120, 60 * 60 * 1000);
    if (lim) return json({ error: 'slow-down', retry: lim }, 429);
    const body = await readJson(request, 200);
    const drill = body && body.drill;
    if (!DRILLS.has(drill)) return json({ error: 'bad' }, 400);
    return json({ run: await mine.drillStart(drill) });
  }
  if (path === '/api/drills/score') {
    if (request.method !== 'POST') return json({ error: 'method' }, 405);
    const lim = await env.USERS.get(env.USERS.idFromName(RL_ID)).rateHit('drill:' + me, 60, 60 * 60 * 1000);
    if (lim) return json({ error: 'slow-down', retry: lim }, 429);
    const body = await readJson(request, 200);
    const drill = body && body.drill, score = body && Number(body.score), run = body && typeof body.run === 'string' ? body.run.slice(0, 20) : '';
    if (!DRILLS.has(drill) || !Number.isInteger(score) || score < 0 || score > DRILL_MAX[drill]) return json({ error: 'bad' }, 400);
    const r = await mine.drillFinish(drill, run, score);
    return r.error ? json(r, 400) : json(r);
  }
  const drill = url.searchParams.get('drill');
  if (!DRILLS.has(drill)) return json({ error: 'bad' }, 400);
  const st = await mine.social();
  const rows = await Promise.all([me, ...st.friends.slice(0, 60)].map(async (name) => {
    const m = await userStub(env, name).drillsGet();
    return { name, best: m[drill] ?? null, me: name === me };
  }));
  return json({ board: rows.filter((r) => r.best != null || r.me).sort((a, b) => (b.best ?? -1) - (a.best ?? -1)) });
}

// ---------- Online rooms ----------
// Before the game: a relay. The room maker (the "host" socket) runs the lobby, and guests' messages reach it tagged
// with their seat. When the host starts, the game itself runs HERE (src/sim/server-game.js): every player, the host
// too, only sends controls and draws the snapshots the room sends back, so no browser can change the score, the
// clock or a ranked result.
const TICK_MS = 1000 / 30;                 // snapshots 30 times a second (two 1/60 s game steps each)
const MATCH_MAX_MS = 2 * 60 * 60 * 1000;   // a game left running longer than any real one is stopped
const OVER_LINGER_MS = 60 * 1000;          // after the final buzzer, the room keeps sending for a minute, then stops
const READY_WAIT_MS = 30 * 1000;           // someone who never finishes loading doesn't hold up the tip-off for ever
const AWAY_SECS = 60;                      // a player who touches nothing for this long in live play is away: the CPU takes over
const SEAT_SIDES = new Set(['home', 'away']);

export class Room extends DurableObject {
  async fetch(request) {
    if (request.headers.get('Upgrade') !== 'websocket') return new Response('Expected a WebSocket', { status: 426 });
    const url = new URL(request.url);
    const role = url.searchParams.get('role');
    const user = request.headers.get('X-PP-User') || '';
    const code = request.headers.get('X-PP-Room') || '';
    const hosts = this.ctx.getWebSockets('host');
    const guests = this.ctx.getWebSockets('guest');

    let error = null;
    if (role !== 'host' && role !== 'guest' && role !== 'watch') error = 'bad-role';
    else if (role === 'host' && (hosts.length || this.match)) error = 'code-taken';
    else if (role === 'guest' && this.match) error = 'started';
    else if ((role === 'guest' || role === 'watch') && !hosts.length && !this.match) error = 'not-found';
    else if (role === 'guest' && guests.length >= MAX_GUESTS) error = 'full';
    else if (role === 'watch' && this.ctx.getWebSockets('watch').length >= 8) error = 'full';
    else if (role === 'watch' && this.match && this.setup && this.setup.sport) error = 'started';

    const pair = new WebSocketPair();
    const client = pair[0], server = pair[1];
    this.ctx.acceptWebSocket(server, [error ? 'rejected' : role]);
    // Each guest has a seat number (1-3), so the host knows whose controls a message carries
    let slot = 0;
    if (!error && role === 'guest') {
      const taken = new Set(guests.map((g) => (g.deserializeAttachment() || {}).slot));
      slot = [1, 2, 3].find((n) => !taken.has(n)) || 1;
    }
    if (!error) server.serializeAttachment({ slot, user, code });
    if (error) {
      server.send(sys('error', { code: error }));
      server.close(4001, error);
    } else {
      server.send(sys('joined', { role, slot, peer: role === 'host' ? guests.length > 0 : true }));
      if (role === 'guest') for (const h of hosts) h.send(sys('peer-joined', { slot }));
      if (role === 'watch') {
        if (this.match) server.send(JSON.stringify(this.setupMsg('watchstart')));
        else for (const h of hosts) h.send(sys('watcher-joined'));
      }
    }
    return new Response(null, { status: 101, webSocket: client });
  }

  att(ws) { return ws.deserializeAttachment() || {}; }
  players() { return [...this.ctx.getWebSockets('host'), ...this.ctx.getWebSockets('guest')]; }
  everyone() { return [...this.players(), ...this.ctx.getWebSockets('watch')]; }
  sendAll(list, msg) { for (const ws of list) { try { ws.send(msg); } catch { /* gone */ } } }

  // Who hears a lobby message: the host talks to the guests and watchers; a guest talks to the host; watchers only listen
  others(ws) {
    const [role] = this.ctx.getTags(ws);
    if (role === 'host') return [...this.ctx.getWebSockets('guest'), ...this.ctx.getWebSockets('watch')];
    if (role === 'guest') return this.ctx.getWebSockets('host');
    return [];
  }

  async webSocketMessage(ws, message) {
    const size = typeof message === 'string' ? message.length : message.byteLength;
    if (size > MAX_MESSAGE_BYTES || typeof message !== 'string') return;
    const [role] = this.ctx.getTags(ws);
    if (role !== 'host' && role !== 'guest') return;            // watchers only listen
    if (this.match || this.starting) {
      // The game runs here: a player only sends controls, and "loaded"
      if (!this.match) return;
      let m;
      try { m = JSON.parse(message); } catch { return; }
      const slot = this.att(ws).slot | 0;
      if (m && m.k === 'i') this.match.input(slot, m);
      else if (m && m.k === 'ready') this.match.ready(slot);
      else if (m && m.k === 'sub' && this.match.sub) this.match.sub(slot, m);
      else if (m && m.k === 'shot' && this.match.shot) { const out = this.match.shot(slot, m, Date.now()); if (out) this.sendAll(this.players(), out); }
      return;
    }
    if (role === 'host') {
      let m = null;
      try { m = JSON.parse(message); } catch { return; }
      if (!m || typeof m !== 'object') return;
      if (m.k === 'start') { if (m.sport === 'soccer') await this.startSoccer(m); else if (m.sport === 'golf') await this.startGolf(m); else await this.startMatch(m); return; }
      if (m.k !== 'lobby') return;                               // the lobby is all a host sends now
    }
    // A guest's message reaches the host wrapped with the guest's seat (set here, so nobody can speak for another seat)
    const out = role === 'guest' ? `{"k":"g","s":${this.att(ws).slot || 1},"m":${message}}` : message;
    this.sendAll(this.others(ws), out);
  }

  setupMsg(k) {
    const s = this.setup;
    if (s.sport === 'golf') return { k: 'gstart', sport: 'golf', course: s.course, holes: s.holes, seed: s.seed, day: s.day, wind: s.wind, stimp: s.stimp, seats: s.seats.map((x) => [x.slot, x.name]) };
    if (s.sport === 'soccer') return { k: 'sstart', sport: 'soccer', home: s.home, away: s.away, half: s.half, knockout: s.knockout, seed: s.seed, seats: s.seats.map((x) => [x.slot, x.side, x.name]) };
    return { k, home: s.home, away: s.away, q: s.q, seats: s.seats.map((x) => [x.slot, x.side, x.pos, x.name]) };
  }

  // A soccer room's Start: real clubs, a real half length, seats of people who are here (up to two a side)
  async startSoccer(m) {
    this.starting = true;
    try {
      const { SoccerServerMatch, CLUB_COUNT, HALVES } = await import('./sim/soccer-server.js');
      const club = (v) => (Number.isInteger(v) && v >= 0 && v < CLUB_COUNT ? v : -1);
      const home = club(m.home), away = club(m.away);
      // a setup the room can't play: the room maker is told (the lobby stays open)
      const refuse = (why) => this.sendAll(this.players().filter((w) => this.ctx.getTags(w)[0] === 'host'), JSON.stringify({ k: 'srvfail', why }));
      if (home < 0 || away < 0 || home === away) { refuse('Pick two different clubs.'); return; }
      const half = HALVES.includes(m.half) ? m.half : 4;
      const here = new Map(this.players().map((ws) => { const a = this.att(ws); return [a.slot | 0, a]; }));
      const seats = [], used = new Set();
      for (const row of Array.isArray(m.seats) ? m.seats.slice(0, 4) : []) {
        const [slot, side] = Array.isArray(row) ? row : [];
        if (!Number.isInteger(slot) || !here.has(slot) || used.has(slot) || !SEAT_SIDES.has(side)) continue;
        if (seats.filter((x) => x.side === side).length >= 2) continue;
        used.add(slot);
        seats.push({ slot, side, name: String(here.get(slot).user || 'Player').slice(0, 16), user: here.get(slot).user || '' });
      }
      if (!seats.some((x) => x.slot === 0) || !seats.some((x) => x.slot !== 0)) { refuse('A friend needs to be in the room (and on a side) to start.'); return; }
      this.setup = { sport: 'soccer', home, away, half, knockout: m.knockout === true, seed: (Math.random() * 1e9) | 0, seats };
      this.code = (here.get(0) || {}).code || '';
      this.ranked = null;                       // soccer online games are friendlies
      this.match = new SoccerServerMatch(this.setup);
      this.startedAt = Date.now(); this.last = Date.now(); this.acc = 0; this.overAt = 0; this.fails = 0;
      this.sendAll(this.players(), JSON.stringify(this.setupMsg('sstart')));
      for (const w of this.ctx.getWebSockets('watch')) { try { w.close(4003, 'soccer'); } catch { /* gone */ } }
      this.timer = setInterval(() => this.tick(), TICK_MS);
    } catch (e) {
      console.error('soccer game failed to start', e && e.stack || e);
      this.match = null;
      this.sendAll(this.players(), JSON.stringify({ k: 'srvfail' }));
    } finally {
      this.starting = false;
    }
  }

  // A golf room's Start: a real course and hole set, and the people who are here (two to four), in the order they joined
  async startGolf(m) {
    this.starting = true;
    try {
      const { GolfServerRound, COURSE_COUNT, HOLE_SETS, WINDS, STIMPS, holesOf } = await import('./sim/golf-server.js');
      const refuse = (why) => this.sendAll(this.players().filter((w) => this.ctx.getTags(w)[0] === 'host'), JSON.stringify({ k: 'srvfail', why }));
      const course = Number.isInteger(m.course) && m.course >= 0 && m.course < COURSE_COUNT ? m.course : 0;
      const holeSet = HOLE_SETS.includes(m.holes) ? m.holes : '3';
      const wind = WINDS.includes(m.wind) ? m.wind : 1;
      const stimp = STIMPS.includes(m.stimp) ? m.stimp : 11.5;
      const here = [...this.players()].map((ws) => this.att(ws)).sort((a, b) => (a.slot | 0) - (b.slot | 0));
      const seats = here.slice(0, 4).map((a) => ({ slot: a.slot | 0, name: String(a.user || 'Player').slice(0, 16), user: a.user || '' }));
      if (seats.length < 2 || !seats.some((x) => x.slot === 0)) { refuse('A friend needs to be in the room to start.'); return; }
      const seed = (Math.random() * 1e9) | 0;
      this.setup = { sport: 'golf', course, holes: holesOf(holeSet, seed), seed, day: seed % 4, wind, stimp, seats };
      this.code = (here.find((a) => (a.slot | 0) === 0) || {}).code || '';
      this.ranked = null;                       // online rounds are friendlies
      this.match = new GolfServerRound(this.setup);
      this.startedAt = Date.now(); this.last = Date.now(); this.acc = 0; this.overAt = 0; this.fails = 0;
      this.sendAll(this.players(), JSON.stringify(this.setupMsg('gstart')));
      for (const w of this.ctx.getWebSockets('watch')) { try { w.close(4003, 'golf'); } catch { /* gone */ } }
      this.timer = setInterval(() => this.golfTick(), 500);
    } catch (e) {
      console.error('golf round failed to start', e && e.stack || e);
      this.match = null;
      this.sendAll(this.players(), JSON.stringify({ k: 'srvfail' }));
    } finally {
      this.starting = false;
    }
  }
  golfTick() {
    const mt = this.match;
    if (!mt) { this.stopMatch(); return; }
    const now = Date.now();
    let msgs;
    try { msgs = mt.tick(now); this.fails = 0; } catch (e) {
      console.error('golf round step failed', e && e.stack || e);
      if (++this.fails > 10) { this.sendAll(this.players(), JSON.stringify({ k: 'srvfail' })); this.stopMatch(); }
      return;
    }
    for (const msg of msgs) this.sendAll(this.players(), msg);
    if (mt.over && !this.overAt) this.overAt = now;
    if ((this.overAt && now - this.overAt > OVER_LINGER_MS) || now - this.startedAt > MATCH_MAX_MS * 3) this.stopMatch();
  }

  // The host pressed Start: check the setup (only real teams, seats of people who are here), then run the game
  async startMatch(m) {
    this.starting = true;
    try {
      const { ServerMatch, TEAM_COUNT } = await import('./sim/server-game.js');
      const team = (v) => (Number.isInteger(v) && v >= 0 && v < TEAM_COUNT ? v : -1);
      const home = team(m.home), away = team(m.away);
      const q = [1, 2, 3, 5].includes(m.q) ? m.q : 2;
      if (home < 0 || away < 0) return;
      const here = new Map(this.players().map((ws) => { const a = this.att(ws); return [a.slot | 0, a]; }));
      const seats = [], used = new Set();
      for (const row of Array.isArray(m.seats) ? m.seats.slice(0, 4) : []) {
        const [slot, side, pos] = Array.isArray(row) ? row : [];
        if (!Number.isInteger(slot) || !here.has(slot) || used.has(slot) || !SEAT_SIDES.has(side)) continue;
        if (seats.filter((x) => x.side === side).length >= 2) continue;
        let p = Number.isInteger(pos) && pos >= 0 && pos < 5 ? pos : 0;
        const taken = new Set(seats.filter((x) => x.side === side).map((x) => x.pos));
        if (taken.has(p)) p = [0, 1, 2, 3, 4].find((i) => !taken.has(i));
        used.add(slot);
        seats.push({ slot, side, pos: p, name: String(here.get(slot).user || 'Player').slice(0, 16), user: here.get(slot).user || '' });
      }
      if (!seats.some((x) => x.slot === 0) || !seats.some((x) => x.slot !== 0)) return;
      this.setup = { home, away, q, seats, autoSubs: m.autoSubs !== false };
      // Ranked: only the room made for a ranked match, with its two players on opposite sides
      this.code = (here.get(0) || {}).code || '';
      this.ranked = null;
      const rk = this.code ? await adminStub(this.env).rankedMatch(this.code) : null;
      if (rk) {
        const sideOf = (name) => { const x = seats.find((s) => s.user === name); return x ? x.side : null; };
        const hs = sideOf(rk.host), gs = sideOf(rk.guest);
        if (hs && gs && hs !== gs) this.ranked = { ...rk, sides: { [rk.host]: hs, [rk.guest]: gs }, done: false };
      }
      this.match = new ServerMatch(this.setup);
      this.startedAt = Date.now(); this.last = Date.now(); this.acc = 0; this.overAt = 0; this.fails = 0;
      this.sendAll(this.players(), JSON.stringify({ ...this.setupMsg('start'), ranked: this.ranked ? 1 : 0 }));
      this.sendAll(this.ctx.getWebSockets('watch'), JSON.stringify(this.setupMsg('watchstart')));
      this.timer = setInterval(() => this.tick(), TICK_MS);
    } catch (e) {
      console.error('server game failed to start', e && e.stack || e);
      this.match = null;
      this.sendAll(this.players(), JSON.stringify({ k: 'srvfail' }));
    } finally {
      this.starting = false;
    }
  }

  tick() {
    const mt = this.match;
    if (!mt) { this.stopMatch(); return; }
    const now = Date.now();
    let el = now - this.last;
    if (el <= 0) el = TICK_MS;                 // the clock here only moves between events: never stand still
    this.last = now;
    this.acc += Math.min(el, 250) / 1000;
    let frames = 0;
    while (this.acc >= 1 / 60 - 1e-6 && frames < 15) { this.acc -= 1 / 60; frames++; }
    if (!mt.started && now - this.startedAt > READY_WAIT_MS) mt.beginIfReady(true);
    let msg;
    try { msg = mt.advance(frames); this.fails = 0; } catch (e) {
      console.error('server game step failed', e && e.stack || e);
      if (++this.fails > 30) { this.sendAll(this.players(), JSON.stringify({ k: 'srvfail' })); this.stopMatch(); }
      return;
    }
    this.sendAll(this.everyone(), msg);
    for (const slot of mt.idle(AWAY_SECS)) {
      const ws = this.players().find((p) => (this.att(p).slot | 0) === slot);
      this.playerGone(slot, ws ? this.att(ws).user : '', 'IS AWAY');
    }
    if (mt.result && this.ranked && !this.ranked.done) this.reportRanked(mt.result.homeWon ? 'home' : 'away', mt.result.score);
    if (mt.over && !this.overAt) this.overAt = now;
    if ((this.overAt && now - this.overAt > OVER_LINGER_MS) || now - this.startedAt > MATCH_MAX_MS) this.stopMatch();
  }

  // The ranked result goes straight from here to the ladder (winning side, or a forfeit by whoever walked out)
  async reportRanked(winSide, score) {
    const rk = this.ranked;
    if (!rk || rk.done) return;
    rk.done = true;
    const winner = rk.sides[rk.host] === winSide ? rk.host : rk.guest, loser = winner === rk.host ? rk.guest : rk.host;
    try {
      const r = await adminStub(this.env).rankedFinal(this.code, winner, loser, score);
      if (r && !r.error) this.sendAll(this.players(), JSON.stringify({ k: 'rk', winner: r.winner, loser: r.loser, delta: r.delta, void: !!r.void }));
    } catch (e) { console.error('ranked report failed', e && e.stack || e); }
  }

  stopMatch() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.match = null;
  }

  leave(ws) {
    const [role] = this.ctx.getTags(ws);
    if (role !== 'host' && role !== 'guest') return;            // a watcher leaving changes nothing for the players
    const { slot = 0, user = '' } = this.att(ws);
    if (this.match) {
      this.playerGone(slot, user, 'LEFT');
      if (!this.players().some((p) => p !== ws)) {
        // nobody left playing: stop, and let anyone watching go
        this.stopMatch();
        for (const w of this.ctx.getWebSockets('watch')) { try { w.close(4002, 'host-left'); } catch { /* gone */ } }
      }
      return;
    }
    for (const peer of this.others(ws)) {
      try {
        peer.send(sys('peer-left', { slot }));
        if (role === 'host') peer.close(4002, 'host-left'); // in the lobby, the room ends when the host leaves
      } catch { /* already closed */ }
    }
  }

  // In the game, a player left or went away: the CPU takes over their player and everyone else plays on
  playerGone(slot, user, why) {
    const mt = this.match;
    if (!mt || !mt.remotes[slot]) return;
    mt.drop(slot, why);
    // a ranked player who walks out of (or abandons) a game in progress forfeits it; one who leaves before the tip-off: no game
    const rk = this.ranked;
    if (rk && !rk.done && rk.sides[user] && !mt.over) {
      const g = mt.game;
      if (mt.started) this.reportRanked(rk.sides[user] === 'home' ? 'away' : 'home', `${g.home.score}-${g.away.score} F`);
      else rk.done = true;
    }
  }

  webSocketClose(ws, code) {
    this.leave(ws);
    try { ws.close(code === 1005 || code === 1006 ? 1000 : code, 'bye'); } catch { /* already closed */ }
  }

  webSocketError(ws) { this.leave(ws); }
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const path = url.pathname;
    const room = path.match(/^\/api\/room\/([A-Z0-9]{4,8})$/);
    if (room) {
      // Online rooms need a signed-in player
      const user = await authenticate(env, url.searchParams.get('token'));
      if (!user) return new Response('Please log in', { status: 401 });
      // the room learns who is connecting (from the login just checked, never from the page) and its own code
      const fwd = new Request(request);
      fwd.headers.set('X-PP-User', user);
      fwd.headers.set('X-PP-Room', room[1]);
      return env.ROOMS.get(env.ROOMS.idFromName(room[1])).fetch(fwd);
    }
    if (path === '/api/ping') return json({ ok: true });
    if (path === '/api/save' || path === '/api/save/backups') return handleSave(request, env, path);
    if (path === '/api/me' || path === '/api/register' || path === '/api/login' || path === '/api/logout') return handleAccount(request, env, path, ctx);
    if (path.startsWith('/api/admin/')) return handleAdmin(request, env, path);
    if (path === '/api/inbox' || path === '/api/inbox/claim') return handleInbox(request, env, path);
    if (path.startsWith('/api/ranked/')) return handleRanked(request, env, path);
    if (path === '/api/friends' || path.startsWith('/api/friends/') || path === '/api/chat') return handleFriends(request, env, path);
    if (path === '/api/drills/start' || path === '/api/drills/score' || path === '/api/drills/board') return handleDrills(request, env, path, url);
    if (path === '/api/announcements' && request.method === 'GET') return json({ items: await adminStub(env).activeAnnouncements() });
    if (path.startsWith('/api/')) return new Response('Not found', { status: 404 });
    return env.ASSETS.fetch(request);
  },
};
