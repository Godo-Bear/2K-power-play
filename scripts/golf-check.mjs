// Golf check: plays rounds with the real rules and physics (no browser needed) and flags the bugs that are easy to bring
// back without noticing:
//   - a hole that can't be built, NaN positions, a ball that ends up off the course, inside a tree trunk or in the water
//   - a hole nobody finishes, a scorecard that doesn't add up, scores far from what golfers of that level shoot
//   - the online round: shots out of turn, stale or with made-up clubs being taken, a player who never swings holding
//     everyone up, and the browser's copy of the round (the server's shots replayed) ending with a different card
//   - the tours: duplicate golfer names, event names or sponsors, fields of the wrong size, prize money that doesn't add up
//   - the controls: two actions on one key
//   - Putt Park: a hole that can't be built, a putt that never stops or stops in mid-air or off the course
//
// usage:  npm run golf-check                  (every course, 4 holes on two days, three golfers, then the other checks)
//         npm run golf-check -- --holes 18
// Exits with code 1 when something is wrong, so it can gate a deploy.
import { Round, MAX_OVER } from '../public/js/golf/sim/round.js';
import { COURSES, coursePar, S } from '../public/js/golf/sim/course.js';
import { cpuInput } from '../public/js/golf/sim/cpu.js';
import { rng, hash32 } from '../public/js/golf/sim/rng.js';
import { world, ONLINE_ATTR } from '../public/js/golf/golfers.js';
import { schedule, makeEvent, simField, endRound, results, simRound, TOURS } from '../public/js/golf/tour.js';
import { ACTIONS, defaultBindings, setKey } from '../public/js/golf/controls.js';
import { GolfServerRound, holesOf } from '../src/sim/golf-server.js';
import { buildHole as buildPuttHole, HOLES as PUTT_HOLES } from '../public/js/golf/putt/course.js';
import { newBall, strike as puttStrike, step as puttStep, moving as puttMoving, surfaceBelow, DT as PUTT_DT, R as PUTT_R } from '../public/js/golf/putt/physics.js';

const arg = (name, def) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : def; };
const HOLES = Math.min(18, Math.max(1, Number(arg('holes', 4))));
const problems = [];
const bad = (what) => { if (problems.length < 60) problems.push(what); };
const fin = (v) => Number.isFinite(v);

// ---------- rounds on every course ----------
const PLAYERS = [
  { id: 'a', name: 'Steady pro', attr: { pow: 86, acc: 88, ctl: 86, sht: 87, put: 88, rec: 85, men: 88 } },
  { id: 'b', name: 'Tour average', attr: { pow: 80, acc: 80, ctl: 80, sht: 80, put: 80, rec: 80, men: 80 } },
  { id: 'c', name: 'Weekend golfer', attr: { pow: 64, acc: 62, ctl: 62, sht: 60, put: 62, rec: 60, men: 60 } },
];
const byLevel = PLAYERS.map(() => ({ toPar: 0, holes: 0 }));
let shots = 0, water = 0, oob = 0, holed = 0, putts = 0;
const t0 = Date.now();
for (const course of COURSES) {
  for (const day of [0, 2]) {
    const holes = [...Array(18).keys()].filter((n) => (n * 7 + day) % 18 < HOLES);
    let Rd;
    try {
      Rd = new Round({ course, holes, players: PLAYERS.map((p) => ({ ...p, human: false })), day, seed: hash32('check', course.id, day), stimp: 11.5 });
    } catch (e) { bad(`${course.name}: the round could not start (${e.message})`); continue; }
    const rnd = rng(hash32('check-rnd', course.id, day));
    for (let k = 0; k < holes.length; k++) {
      let H;
      try { H = Rd.startHole(k); } catch (e) { bad(`${course.name} hole ${holes[k] + 1}: could not be built (${e.message})`); break; }
      const where = `${course.name} hole ${holes[k] + 1}`;
      if (!H.pins || H.pins.length < 4 || H.pins.some((p) => H.field(p.x, p.z).surf !== S.green)) bad(`${where}: a pin is off the green`);
      const tee = Rd.teeSpot();
      if (H.field(tee.x, tee.z).oob || H.isWater(tee.x, tee.z)) bad(`${where}: the tee is out of bounds or in water`);
      let guard = 0, p;
      while ((p = Rd.next()) && guard++ < 200) {
        const input = cpuInput(Rd, p, rnd, {});
        let res;
        try { res = Rd.play(p, input, rnd); } catch (e) { bad(`${where}: a shot threw (${e.message})`); break; }
        shots++;
        const b = p.ball;
        if (res.water) water++;
        if (res.oob) oob++;
        if (input.putt) putts++;
        if (!fin(b.x) || !fin(b.y) || !fin(b.z)) { bad(`${where}: ${p.name}'s ball has no position`); break; }
        for (let i = 0; i < res.pts.length; i++) if (!fin(res.pts[i])) { bad(`${where}: a flight has NaN points`); break; }
        if (!b.holed && !b.picked) {
          const f = H.field(b.x, b.z);
          if (f.oob) bad(`${where}: ${p.name}'s ball lies out of bounds after ${res.oob ? 'stroke and distance' : 'a shot'}`);
          if (H.isWater(b.x, b.z) && b.surf !== S.green) bad(`${where}: ${p.name}'s ball lies in the water (${res.water ? 'after the drop' : 'no penalty'})`);
          for (const i of H.treesNear(b.x, b.z)) {
            const t = H.trees[i];
            if (t.tr > 0 && Math.hypot(b.x - t.x, b.z - t.z) < t.tr * 0.9) { bad(`${where}: ${p.name}'s ball is inside a tree trunk`); break; }
          }
        }
      }
      if (guard >= 200) bad(`${where}: the hole never finished`);
      for (const q of Rd.players) {
        const c = q.card[k];
        if (!c) { bad(`${where}: ${q.name} has no score`); continue; }
        if (c.strokes < 1 || c.strokes > c.par + MAX_OVER) bad(`${where}: ${q.name} scored ${c.strokes}`);
        if (q.ball.holed) holed++;
      }
    }
    Rd.players.forEach((q, i) => {
      const sum = q.card.reduce((s, c) => s + (c ? c.strokes : 0), 0);
      if (sum !== q.total) bad(`${course.name}: ${q.name}'s card adds up to ${sum}, the total says ${q.total}`);
      const par = q.card.reduce((s, c) => s + (c ? c.par : 0), 0);
      if (q.toPar !== q.total - par) bad(`${course.name}: ${q.name}'s score to par is wrong`);
      byLevel[i].toPar += q.toPar; byLevel[i].holes += q.card.filter(Boolean).length;
    });
  }
}
const per18 = byLevel.map((x) => (x.toPar / Math.max(1, x.holes)) * 18);
// golfers of these levels: a steady pro around par or better, a weekend golfer well over
if (!(per18[0] < 4)) bad(`a steady pro averages ${per18[0].toFixed(1)} over par for 18 holes (expected under +4)`);
if (!(per18[2] > per18[0] + 2)) bad(`a weekend golfer (${per18[2].toFixed(1)}) scores about the same as a pro (${per18[0].toFixed(1)})`);
if (!(per18[2] < 30)) bad(`a weekend golfer averages ${per18[2].toFixed(1)} over par for 18 holes`);
console.log(`rounds: ${COURSES.length} courses × 2 days × ${HOLES} holes, ${shots} shots (${putts} putts, ${water} in water, ${oob} out of bounds) in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
console.log(`  average for 18 holes: ${PLAYERS.map((p, i) => `${p.name} ${per18[i] >= 0 ? '+' : ''}${per18[i].toFixed(1)}`).join(', ')}`);

// ---------- the online round ----------
{
  const seats = [{ slot: 0, name: 'Host' }, { slot: 1, name: 'Friend' }, { slot: 2, name: 'Sleeper' }];
  const setup = { sport: 'golf', course: 1, holes: holesOf('3', 5), seed: 4242, day: 1, wind: 1, stimp: 11.5, seats };
  const srv = new GolfServerRound(setup, 0);
  // the browser's copy: the same round, fed the server's shots
  const cli = new Round({ course: COURSES[1], holes: setup.holes, players: seats.map((s) => ({ id: `s${s.slot}`, name: s.name, human: true, attr: ONLINE_ATTR })), day: 1, seed: 4242, windScale: 1, stimp: 11.5 });
  cli.startHole(0);
  let now = 0, sent = 0, autos = 0, guard = 0;
  const msgs = [];
  if (srv.shot(1, { n: 0, club: 'D', power: 1, heading: 0 }, now) && srv.cur.slot !== 1) bad('online: a shot out of turn was taken');
  if (srv.shot(srv.cur.slot, { n: 5, club: 'D', power: 1, heading: 0 }, now)) bad('online: a stale shot was taken');
  if (srv.shot(srv.cur.slot, { n: 0, club: 'XL', power: 1, heading: 0 }, now)) bad('online: a made-up club was taken');
  const rnd = rng(7);
  while (!srv.over && guard++ < 400) {
    const p = srv.cur;
    let out;
    if (p.slot === 2) { now = srv.turnAt + 1; const ms = srv.tick(now); out = ms.filter((m) => m.includes('"k":"gs"')).pop(); autos++; }
    else {
      const inp = cpuInput(srv.Rd, p, rnd, {});
      out = srv.shot(p.slot, { n: srv.seq, ...inp, power: inp.putt ? undefined : Math.min(1.1, inp.power) * 3, err: 9, pf: 1 }, now);
      sent++;
    }
    if (!out) { bad(`online: shot ${srv.seq} by seat ${p.slot} was refused`); break; }
    msgs.push(JSON.parse(out));
    now += 1000;
  }
  if (!srv.over) bad('online: the round never finished');
  // replay on the browser's copy, holes in order, the way the screen does it
  for (const m of msgs) {
    if (m.h !== cli.idx) cli.startHole(m.h);
    const p = cli.players[m.i];
    const nx = cli.next();
    if (!nx || nx.i !== m.i) bad(`online: the browser expected ${nx ? nx.name : 'nobody'} to play shot ${m.n}, the server had ${p.name}`);
    cli.play(p, m.in, rng(1), m.r);
    const b = p.ball;
    if (Math.hypot(b.x - m.b.x, b.z - m.b.z) > 0.01 || b.strokes !== m.b.strokes || b.holed !== m.b.holed) bad(`online: shot ${m.n} left ${p.name}'s ball somewhere else in the browser`);
  }
  const sTot = srv.Rd.players.map((p) => p.total).join(','), cTot = cli.players.map((p) => p.total).join(',');
  if (sTot !== cTot) bad(`online: the server's totals ${sTot} differ from the browser's ${cTot}`);
  const away = msgs.length && srv.Rd.players[2].card.length === setup.holes.length;
  if (!away) bad('online: the player who never swung did not finish the round');
  const big = Math.max(...msgs.map((m) => JSON.stringify(m).length));
  console.log(`online: ${msgs.length} shots (${sent} swung, ${autos} played for the sleeper), totals ${sTot}, biggest message ${(big / 1024).toFixed(1)} KB`);
}

// ---------- tours ----------
{
  const W = world();
  const names = new Set();
  for (const g of W) { if (names.has(g.full)) bad(`tours: two golfers called ${g.full}`); names.add(g.full); }
  for (const tour of Object.keys(TOURS)) {
    for (const season of [0, 1, 2]) {
      const sch = schedule(tour, season);
      const evNames = new Set();
      for (const e of sch) { if (evNames.has(e.name)) bad(`tours: ${tour} season ${season} has two events called ${e.name}`); evNames.add(e.name); }
    }
  }
  const me = { id: 'me', name: 'Checker', flag: '', ovr: 75 };
  for (const tour of Object.keys(TOURS)) {
    const ev = schedule(tour, 1)[1];
    const E = makeEvent(ev, me, { team: 'volt' });
    const want = TOURS[tour].field;
    if (Math.abs(E.entries.length - want) > 1) bad(`tours: ${ev.name} has ${E.entries.length} golfers, the ${tour} field is ${want}`);
    let guard = 0;
    while (!E.done && guard++ < 10) {
      simField(E, me);
      const m = E.entries.find((x) => x.me);
      if (!m.cut) m.rounds[E.round] = simRound(75, COURSES.find((c) => c.id === ev.course) || COURSES[0], 3 + E.round, 0);
      endRound(E, me);
    }
    const { rows } = results(E, me);
    const paid = rows.reduce((s, r) => s + r.money, 0);
    if (!(paid > ev.purse * 0.9 && paid <= ev.purse * 1.001)) bad(`tours: ${ev.name} paid out ${paid.toFixed(2)} of a ${ev.purse} purse`);
    const par = coursePar(COURSES.find((c) => c.id === ev.course) || COURSES[0]);
    if (!(rows[0].toPar < 0 && rows[0].toPar > -40)) bad(`tours: ${ev.name} was won at ${rows[0].toPar} (par ${par})`);
  }
  console.log(`tours: ${W.length} golfers, ${Object.keys(TOURS).length} tours checked`);
}

// ---------- controls ----------
{
  const b = defaultBindings();
  const seen = new Map();
  for (const a of ACTIONS) for (const k of b.keys[a]) { if (!k) continue; if (seen.has(k)) bad(`controls: ${k} does both ${seen.get(k)} and ${a}`); seen.set(k, a); }
  setKey(b, 'swing', 0, 'KeyQ');
  const owners = ACTIONS.filter((a) => b.keys[a].includes('KeyQ'));
  if (owners.length !== 1) bad(`controls: after rebinding, Q does ${owners.join(' and ')}`);
}

// ---------- Putt Park ----------
// every hole builds; putts in every direction at every strength from the tee finish (no ball rolling for ever, no NaN)
// and stop somewhere real: resting on the carpet, in the cup, or out of play
{
  let shots = 0, holed = 0;
  PUTT_HOLES.forEach((_, i) => {
    let W;
    try { W = buildPuttHole(i); } catch (e) { bad(`putt park: hole ${i + 1} doesn't build (${e.message})`); return; }
    const n = (v) => Number.isFinite(v);
    if (![W.tee.x, W.tee.y, W.tee.z, W.cup.x, W.cup.y, W.cup.z].every(n)) bad(`putt park: ${W.name} has a tee or cup that isn't a number`);
    const sc = surfaceBelow(W, W.cup.x, W.cup.z, W.cup.y + 0.05);
    if (!sc || Math.abs(sc.h - W.cup.y) > 0.01 || sc.pad.mat === 'oob') bad(`putt park: ${W.name}'s cup isn't on the carpet`);
    for (let a = 0; a < 24; a++) for (const v of [0.6, 1.4, 2.2, 3.0, 4.2, 5.6]) {
      const h = W.tee.heading + ((a / 24) - 0.5) * Math.PI * 1.6;
      const b = newBall(W.tee.x, W.tee.y + PUTT_R, W.tee.z);
      puttStrike(W, b, h, v);
      let t = 1.7 * i + a * 0.13, k = 0;
      while (puttMoving(b) && k < 45 * 600) { puttStep(W, b, t, PUTT_DT); t += PUTT_DT; k++; b.events.length = 0; }
      shots++;
      const where = `${W.name}, ${v} m/s at ${(h * 57.3).toFixed(0)}°`;
      if (![b.x, b.y, b.z].every(n)) { bad(`putt park: NaN ball on ${where}`); continue; }
      if (puttMoving(b)) { bad(`putt park: the ball never stops on ${where} (${b.mode})`); continue; }
      if (b.mode === 'holed') { holed++; continue; }
      if (b.mode === 'out') continue;
      const s = surfaceBelow(W, b.x, b.z, b.y);
      if (!s || s.pad.mat === 'oob' || s.pad.mat === 'water' || Math.abs(b.y - PUTT_R - s.h) > 0.01) bad(`putt park: on ${where} the ball stops in the air or off the course at (${b.x.toFixed(2)}, ${b.y.toFixed(2)}, ${b.z.toFixed(2)})`);
    }
  });
  console.log(`putt park: ${PUTT_HOLES.length} holes, ${shots} putts from the tee (${holed} holed)`);
}

if (problems.length) {
  console.log(`\n${problems.length} problem(s):`);
  for (const p of problems) console.log('  ✗ ' + p);
  process.exit(1);
}
console.log('\ngolf check passed');
