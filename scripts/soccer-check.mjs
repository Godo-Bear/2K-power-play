// Soccer check: plays whole matches with the real engine (no browser needed) and flags the bugs that are easy to bring
// back without noticing:
//   - NaN positions, the ball leaving the world, players under the pitch or standing inside each other
//   - a match that never ends, or play that gets stuck (a set piece nobody takes, a dead ball nobody fetches,
//     a player who keeps the ball forever)
//   - the rules not firing: throw-ins, corners, goal kicks, free kicks, offsides, substitutions and cards
//   - the score not matching the goals, more than five substitutions, a sent-off player still playing
//   - an online match: the browser's copy (public/js/soccer/netmatch.js) drifting from the server's match
//
// usage:  npm run soccer-check                       (6 matches with 4-minute halves, then the online check)
//         npm run soccer-check -- --games 3 --half 120
// Exits with code 1 when something is wrong, so it can gate a deploy.
import { Match } from '../public/js/soccer/sim/match.js';
import { P } from '../public/js/soccer/sim/core.js';
import { CLUBS } from '../public/js/soccer/sim/clubs.js';
import { onlineTeams } from '../public/js/soccer/league.js';
import { SoccerServerMatch } from '../src/sim/soccer-server.js';
import { NetMatch } from '../public/js/soccer/netmatch.js';

const arg = (name, def) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : def; };
const GAMES = Number(arg('games', 6));
const HALF = Number(arg('half', 240));          // real seconds per half

// how long play may stay stuck (seconds of match time)
const MAX_SETPIECE = 8, MAX_STOPPED = 6, MAX_BALL_STILL = 6, MAX_ON_BALL = 25, MAX_STACKED = 0.5;

const problems = [];
const tot = {};
const add = (k, v = 1) => { tot[k] = (tot[k] || 0) + v; };

for (let g = 0; g < GAMES; g++) {
  const home = (g * 3) % CLUBS.length, away = (g * 7 + 1) % CLUBS.length === home ? (home + 1) % CLUBS.length : (g * 7 + 1) % CLUBS.length;
  const [H, A] = onlineTeams({ home, away, seats: [] });
  const m = new Match({ home: H, away: A, halfLen: HALF, seed: 1000 + g, knockout: g % 3 === 2 });
  const bad = (what) => { if (problems.length < 60) problems.push(`game ${g + 1} (${m.clockText()}, ${m.state}): ${what}`); };
  m.begin();
  let steps = 0, last = m.state, since = 0, still = 0, owner = null, ownSince = 0, goals = 0;
  const stacked = new Map();
  const cap = 60 * (HALF * 2 * 2.4 + 900);
  while (m.state !== 'over' && steps < cap) {
    m.step({});
    steps++;
    for (const e of m.drain()) {
      add(e.k);
      if (e.k === 'whistle' && e.kind) add('w_' + e.kind);
      if (e.k === 'goal') goals++;
    }
    if (m.state !== last) { last = m.state; since = m.time; }
    const dur = m.time - since;
    // the breaks: the player's screen moves these on offline
    if ((m.state === 'halftime' || m.state === 'fulltime') && dur > 2) m.resume();
    if (m.state === 'goal' && dur > 4) m.resume();
    if (m.state === 'setpiece' && dur > MAX_SETPIECE) { bad(`set piece not taken for ${dur.toFixed(1)} s`); since = m.time; }
    if (m.state === 'stopped' && dur > MAX_STOPPED) { bad(`play stopped for ${dur.toFixed(1)} s`); since = m.time; }
    const b = m.ball;
    if (![b.pos.x, b.pos.y, b.pos.z, b.vel.x, b.vel.y, b.vel.z].every(Number.isFinite)) { bad('ball position is NaN'); break; }
    if (Math.abs(b.pos.x) > P.HALF_L + 8.5 || Math.abs(b.pos.z) > P.HALF_W + 8 || b.pos.y > 60 || b.pos.y < -0.01) bad(`ball out of the world at ${b.pos.x.toFixed(1)}, ${b.pos.y.toFixed(1)}, ${b.pos.z.toFixed(1)}`);
    for (const p of m.players) {
      if (![p.pos.x, p.pos.z, p.facing, p.vel.x, p.vel.z, p.y].every(Number.isFinite)) { bad(`player ${p.d.last} position is NaN`); break; }
      if (p.y < -0.01) bad(`${p.d.last} under the pitch`);
      if (Math.abs(p.pos.x) > P.HALF_L + 12 || Math.abs(p.pos.z) > P.HALF_W + 12) bad(`${p.d.last} off the world at ${p.pos.x.toFixed(1)}, ${p.pos.z.toFixed(1)}`);
    }
    if (m.state === 'play') {
      // a loose ball nobody goes for, a player who never lets go
      if (!b.owner && !b.held && b.speed < 0.05) still += 1 / 60; else still = 0;
      if (still > MAX_BALL_STILL) { bad(`loose ball left still for ${still.toFixed(1)} s`); still = 0; }
      const o = b.owner || b.held;
      if (o !== owner) { owner = o; ownSince = m.time; }
      if (o && m.time - ownSince > MAX_ON_BALL) { bad(`${o.d.last} kept the ball for ${(m.time - ownSince).toFixed(0)} s`); ownSince = m.time; }
      // two players standing inside each other
      if (steps % 6 === 0) {
        const on = m.players.filter((p) => !p.off);
        for (let i = 0; i < on.length; i++) for (let j = i + 1; j < on.length; j++) {
          const key = on[i].idx * 32 + on[j].idx;
          if (Math.hypot(on[i].pos.x - on[j].pos.x, on[i].pos.z - on[j].pos.z) < 0.3) {
            const t = (stacked.get(key) || 0) + 0.1;
            stacked.set(key, t);
            if (t > MAX_STACKED) { bad(`${on[i].d.last} and ${on[j].d.last} inside each other`); stacked.set(key, -30); }
          } else if (stacked.has(key)) stacked.delete(key);
        }
      }
    } else { still = 0; owner = null; }
  }
  if (m.state !== 'over') bad('the match never finished');
  if (goals !== m.score[0] + m.score[1]) bad(`score ${m.score.join('-')} but ${goals} goals`);
  for (const t of m.teams) {
    if (t.subsDone.length > 5) bad(`${t.club.name} made ${t.subsDone.length} substitutions`);
    for (const p of t.on) if (p.off && m.players.includes(p) && p.offAt != null && m.time - p.offAt > 30 && Math.abs(p.pos.x) < P.HALF_L && Math.abs(p.pos.z) < P.HALF_W) bad(`${p.d.last} was sent off but is still on the pitch`);
  }
  add('goals', m.score[0] + m.score[1]); add('games');
  console.log(`${H.club.name} ${m.score[0]}-${m.score[1]} ${A.club.name}${m.result && m.result.pens ? ` (pens ${m.result.pens.join('-')})` : ''} · subs ${m.teams.map((t) => t.subsDone.length).join('+')} · cards ${m.teams.map((t) => t.stats.yellow + t.stats.red).join('+')}`);
}

// the rules have to come up over a few matches
const per = (k) => (tot[k] || 0);
const need = [['w_throwin', 'throw-ins'], ['w_corner', 'corners'], ['w_goalkick', 'goal kicks'], ['w_freekick', 'free kicks'], ['offside', 'offsides'], ['sub', 'substitutions'], ['save', 'saves'], ['tackle', 'tackles']];
if (GAMES >= 4) for (const [k, name] of need) if (!per(k)) problems.push(`no ${name} in ${GAMES} matches`);
const gpg = per('goals') / Math.max(1, per('games'));
if (GAMES >= 4 && (gpg < 0.6 || gpg > 6)) problems.push(`${gpg.toFixed(1)} goals a game is not a football score`);
console.log(`per match: ${gpg.toFixed(2)} goals · ${(per('shot') / GAMES).toFixed(1)} shots · ${(per('w_throwin') / GAMES).toFixed(1)} throw-ins · ${(per('w_corner') / GAMES).toFixed(1)} corners · ${(per('w_freekick') / GAMES).toFixed(1)} free kicks · ${(per('offside') / GAMES).toFixed(1)} offsides`);

// ---------- Online: the browser's copy must end up exactly where the server's match does ----------
{
  let simT = 0;
  const realNow = performance.now.bind(performance);
  performance.now = () => simT * 1000;
  const seats = [{ slot: 0, side: 'home', name: 'Ann' }, { slot: 1, side: 'away', name: 'Bo' }];
  const setup = { sport: 'soccer', home: 2, away: 5, half: 3, knockout: true, seed: 4242, seats };
  const srv = new SoccerServerMatch(setup);
  const copies = [0, 1].map((slot) => {
    const [H, A] = onlineTeams({ home: setup.home, away: setup.away, seats });
    const room = { send: (msg) => { if (msg.k === 'i') srv.input(slot, msg); else if (msg.k === 'ready') srv.ready(slot); else if (msg.k === 'sub') srv.sub(slot, msg); } };
    return new NetMatch({ home: H, away: A, halfLen: 180, knockout: true, seed: setup.seed }, room);
  });
  copies.forEach((c) => c.begin());
  let after = 0, ticks = 0, starved = 0, subbed = false;
  while (after < 60 && ticks < 30 * 60 * 30) {
    ticks++;
    const msg = JSON.parse(srv.advance(2));
    for (const c of copies) c.receive(msg);
    for (let k = 0; k < 2; k++) {
      simT += 1 / 60;
      copies.forEach((c, i) => {
        c.send({ mx: Math.sin(simT * (0.6 + i)), mz: Math.cos(simT * 0.8), b: 0, t: (ticks % 97 === 0 && k === 0) ? 1 : 0 }, simT);
        if (!c.advance(1 / 60)) starved++;
      });
    }
    if (!subbed && srv.m.half === 2 && srv.m.state === 'play') { subbed = true; copies[0].substitute(0, 9, 0); }
    if (srv.over) after++;
  }
  performance.now = realNow;
  const m = srv.m, c = copies[1];
  const off = [];
  if (!srv.over) off.push('the server match never finished');
  if (c.score.join() !== m.score.join()) off.push(`score ${c.score.join('-')} / ${m.score.join('-')}`);
  if (c.goals.length !== m.goals.length) off.push(`goals ${c.goals.length} / ${m.goals.length}`);
  if (!c.result || c.result.winner !== m.result.winner) off.push('result');
  for (let i = 0; i < 22; i++) {
    if (c.players[i].d.id !== m.players[i].d.id) off.push(`player ${i}`);
    if ((c.players[i].st && c.players[i].st.rating) !== (m.players[i].st && m.players[i].st.rating)) off.push(`rating ${i}`);
  }
  for (let s = 0; s < 2; s++) if (c.teams[s].subsDone.length !== m.teams[s].subsDone.length || c.teams[s].subsLeft !== m.teams[s].subsLeft) off.push(`substitutions side ${s}`);
  if (!m.teams[0].subsDone.length) off.push('a player\'s substitution was not made');
  if (starved > 4) off.push(`${starved} frames with nothing to draw`);
  for (const x of off) problems.push(`online copy: ${x}`);
  console.log(`online: ${m.teams[0].club.name} ${m.score.join('-')} ${m.teams[1].club.name}${m.shootout ? ` (pens ${m.shootout.score.join('-')})` : ''} · the browser's copy ${off.length ? 'DRIFTED' : 'matches the server'}`);
}

if (problems.length) {
  console.log(`\n✖ ${problems.length} problem${problems.length > 1 ? 's' : ''}:\n  ${problems.join('\n  ')}`);
  process.exit(1);
}
console.log('\nSoccer check passed');
