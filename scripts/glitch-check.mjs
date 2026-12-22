// Glitch check: plays real games in a headless browser and flags, frame by frame, the visual bugs that are easy to
// bring back without noticing:
//   - the ball held but not in the hands (dunks, finishes, shots, two-hand holds)
//   - the ball dribbled while its holder is in the air, or jumping across the screen in one frame
//   - the hands apart from the ball in the Move Guide's dunks (the "arms coming off" look)
//   - NaN positions, the ball or a player under the floor, players stuck inside each other, page errors
// Each game is checked twice: the CPU playing both sides, and random button mashing on your team.
//
// usage:  npm run glitch                      (starts a local server with wrangler, then checks)
//         npm run glitch -- --url http://127.0.0.1:8787   (check a server that is already running)
//         npm run glitch -- --steps 12000 --modes auto     (shorter run)
// Needs Playwright with Chromium once:  npx playwright install chromium
// Exits with code 1 when something is over its limit, so it can gate a deploy.
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const arg = (name, def) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : def; };
const STEPS = Number(arg('steps', 24000));
const MODES = String(arg('modes', 'auto,human')).split(',');
let URL_BASE = arg('url', null);
const PORT = Number(arg('port', 8795));

// Limits per 10,000 frames (a frame is 1/60 s of game time). Brief one-frame hand-offs between holds are allowed for;
// anything over these is a real bug.
const LIMITS = {
  pageError: 0, ballNaN: 0, playerNaN: 0, ballUnderFloor: 0, playerBelowFloor: 0,
  ballOffHands: 4,      // held in a hand-hold but further than 30 cm from both hands
  dribbleInAir: 4,      // bouncing the ball with both feet off the floor
  heldBallJump: 4,      // a held ball moving more than 45 cm in one frame
  stacked: 2,           // two players inside each other for 3/4 of a second
};
const GAP_LIMIT = 0.45;   // Move Guide dunks: most the two hands may be apart while both hold the ball (m)

let chromium;
try { ({ chromium } = await import('playwright')); } catch { try { ({ chromium } = createRequire(import.meta.url)('playwright')); } catch { /* below */ } }
if (!chromium) {
  console.error('Playwright is not installed. Run:  npm i -D playwright && npx playwright install chromium');
  process.exit(2);
}

// ----- a local server, unless one was given -----
let server = null, persist = null;
async function up(base) { try { const r = await fetch(base + '/'); return r.ok; } catch { return false; } }
if (!URL_BASE) {
  URL_BASE = `http://127.0.0.1:${PORT}`;
  persist = mkdtempSync(join(tmpdir(), 'pph-glitch-'));
  server = spawn('npx', ['wrangler', 'dev', '--port', String(PORT), '--persist-to', persist], { stdio: ['ignore', 'pipe', 'pipe'], detached: true });
  server.stdout.on('data', () => {}); server.stderr.on('data', () => {});
  const t0 = Date.now();
  while (!(await up(URL_BASE))) {
    if (Date.now() - t0 > 120000) { console.error('The local server did not start (npx wrangler dev).'); stop(); process.exit(2); }
    await new Promise((r) => setTimeout(r, 1000));
  }
}
function stop() {
  if (server) { try { process.kill(-server.pid); } catch { /* already gone */ } server = null; }
  if (persist) { try { rmSync(persist, { recursive: true, force: true }); } catch { /* fine */ } persist = null; }
}
process.on('SIGINT', () => { stop(); process.exit(130); });

// ----- a test account -----
const user = `glitch_${Date.now().toString(36).slice(-6)}`;
const reg = await (await fetch(URL_BASE + '/api/register', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: user, password: 'glitch-check-pass' }) })).json().catch(() => ({}));
if (!reg.token) { console.error('Could not make a test account:', JSON.stringify(reg)); stop(); process.exit(2); }

const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
async function openPage() {
  const pg = await browser.newPage({ viewport: { width: 320, height: 240 } });
  pg.setDefaultTimeout(900000);
  const errors = [];
  pg.on('pageerror', (e) => errors.push(e.message));
  await pg.addInitScript(([u, t]) => {
    localStorage.setItem('pph-settings', JSON.stringify({ gfx: 'low', voice: false, music: false, mouseLock: false, adaptive: false }));
    localStorage.setItem('pph-auth', JSON.stringify({ user: u, token: t }));
  }, [user, reg.token]);
  await pg.goto(URL_BASE + '/', { waitUntil: 'commit' });
  await pg.waitForSelector('#sports.show');
  await pg.click('#spBasketball');   // the sport picker comes first
  await pg.waitForSelector('#menu.show');
  return { pg, errors };
}

// ----- whole games -----
async function playGame(mode) {
  const { pg, errors } = await openPage();
  await pg.evaluate(() => { window.pph.manual = true; document.getElementById('heroTip').click(); });
  await pg.waitForFunction(() => window.pph.game && !window.pph.game.opts.attract && window.pph.intro);
  await pg.evaluate(() => { const P = window.pph; P.endIntro && P.endIntro(); P.step(10, {}); });
  await pg.evaluate((mode) => {
    const g = window.pph.game; g.quarterLen = 40; g.gameClock = 40; if (mode === 'auto') g.autoplay = true;
    const V = g.ball.pos.constructor, A = new V(), B = new V();
    const G = window.__G = { n: 0, kinds: {}, ex: {} };
    window.__check = () => {
      const bl = g.ball;
      const flag = (k, info) => { G.kinds[k] = (G.kinds[k] || 0) + 1; const L = G.ex[k] || (G.ex[k] = []); if (L.length < 4 && (!L.length || g.time - L[L.length - 1].t > 0.6)) L.push({ t: +g.time.toFixed(2), ...info }); };
      G.n++;
      if (!Number.isFinite(bl.pos.x + bl.pos.y + bl.pos.z)) flag('ballNaN', {});
      if (bl.pos.y < 0.05) flag('ballUnderFloor', { y: +bl.pos.y.toFixed(3), st: bl.state });
      if (g.replay || g.replayActors) { G.pb = null; return; }
      const h = bl.state === 'held' && g.state === 'live' && bl.holder && bl.holder.bl && bl.holder.bl.f === g.ballFrame ? bl.holder : null;
      if (h && h.customModel && h.knuckles) {
        const hold = h.bl.hold;
        h.knuckles[0].getWorldPosition(A); h.knuckles[1].getWorldPosition(B);
        const d = Math.min(A.distanceTo(bl.pos), B.distanceTo(bl.pos)), mid = A.clone().add(B).multiplyScalar(0.5).distanceTo(bl.pos);
        const who = { who: h.data.last, state: h.state, hold, style: h.shotStyle, move: h.moveT > 0 ? h.moveName : null, d: +d.toFixed(2) };
        if (['shot', 'finish', 'finish2', 'hands', 'pump', 'dunk'].includes(hold) && !h.ease && d > 0.3 && mid > 0.2) flag('ballOffHands', who);
        if ((hold === 'drib' || hold === 'drib0') && h.airborne) flag('dribbleInAir', who);
      }
      if (G.pb && g.state === 'live' && G.pgs === 'live' && bl.state === 'held' && G.pst === 'held' && bl.holder === G.ph) {
        const j = Math.hypot(bl.pos.x - G.pb[0], bl.pos.y - G.pb[1], bl.pos.z - G.pb[2]);
        if (j > 0.45) flag('heldBallJump', { j: +j.toFixed(2), who: bl.holder.data.last, hold: bl.holder.bl && bl.holder.bl.hold, from: G.phold });
      }
      G.pb = [bl.pos.x, bl.pos.y, bl.pos.z]; G.pst = bl.state; G.pgs = g.state; G.ph = bl.holder; G.phold = bl.holder && bl.holder.bl && bl.holder.bl.hold;
      if (g.state === 'live') {
        const ps = g.allPlayers.filter((p) => p.root.visible !== false && !p.seated);
        for (let i = 0; i < ps.length; i++) {
          const p = ps[i];
          if (!Number.isFinite(p.pos.x + p.pos.z + p.y)) flag('playerNaN', { who: p.data.last });
          if (p.y < -0.01) flag('playerBelowFloor', { who: p.data.last, y: p.y });
          let near = false;
          for (let j = i + 1; j < ps.length; j++) {
            const q = ps[j];
            if (Math.hypot(p.pos.x - q.pos.x, p.pos.z - q.pos.z) < 0.32) { near = true; p.__ov = (p.__ov || 0) + 1; if (p.__ov > 45) { flag('stacked', { a: p.data.last, b: q.data.last }); p.__ov = 0; } }
          }
          if (!near && !ps.some((q) => q !== p && Math.hypot(p.pos.x - q.pos.x, p.pos.z - q.pos.z) < 0.32)) p.__ov = 0;
        }
      }
    };
  }, mode);
  let steps = 0;
  while (steps < STEPS) {
    const r = await pg.evaluate((mode) => {
      const P = window.pph, g = P.game;
      for (let i = 0; i < 120; i++) {
        let inp = {};
        if (mode === 'human') {
          const t = Math.floor(g.time * 2);
          const rnd = (k) => { const x = Math.sin(t * 12.9898 + k * 78.233) * 43758.5453; return x - Math.floor(x); };
          inp = { x: rnd(1) * 2 - 1, y: rnd(2) * 2 - 1, sprint: rnd(3) < 0.4, shoot: rnd(4) < 0.12, pass: rnd(5) < 0.08, move: rnd(6) < 0.12, flair: rnd(7) < 0.05, switch: rnd(8) < 0.03 };
        }
        P.step(1, inp);
        window.__check();
        if (g.state === 'final' || g.over || g.state === 'over') return true;
      }
      return false;
    }, mode);
    steps += 120;
    if (r) break;
  }
  const G = await pg.evaluate(() => window.__G);
  await pg.close();
  if (errors.length) { G.kinds.pageError = errors.length; G.ex.pageError = errors.slice(0, 4).map((m) => ({ m })); }
  return G;
}

// ----- the Move Guide's dunks: both hands stay on the ball -----
async function handGaps() {
  const { pg, errors } = await openPage();
  await pg.evaluate(async () => {
    const { MoveLab } = await import('/js/movelab.js');
    const cv = document.createElement('canvas'); document.body.appendChild(cv);
    window.__lab = new MoveLab(cv, {});
  });
  const out = {};
  for (const id of ['twohand', 'alleydunk']) {
    out[id] = await pg.evaluate((id) => {
      const L = window.__lab; L.play(id);
      const p = L.hero, V = p.pos.constructor, A = new V(), B = new V();
      const busy = (q) => q.state !== 'idle' || (q.passT || 0) > 0 || (q.moveT || 0) > 0 || q.airborne;
      for (let i = 0; i < 900 && !busy(p); i++) L.tick(1 / 60);
      let worst = 0, frames = 0;
      for (let f = 0; f < 90; f++) {
        L.tick(1 / 60);
        if (L.ball.holder !== p || p.state !== 'dunk' || p.released || !p.knuckles || !p.bl || p.bl.hold !== 'dunk2' && p.bl.hold !== 'dunk') continue;
        if ((p.actionT || 0) >= 0.37) continue;   // the release
        p.knuckles[0].getWorldPosition(A); p.knuckles[1].getWorldPosition(B);
        worst = Math.max(worst, A.distanceTo(B)); frames++;
      }
      return { worst: +worst.toFixed(2), frames };
    }, id);
  }
  await pg.close();
  return { gaps: out, errors };
}

let failed = false;
const report = (k, n, frames, ex) => {
  const per = (n / Math.max(1, frames)) * 10000, lim = LIMITS[k];
  const bad = lim != null && per > lim;
  if (bad) failed = true;
  console.log(`  ${bad ? '✖' : '✔'} ${k.padEnd(18)} ${String(n).padStart(5)}  (${per.toFixed(1)} per 10k frames${lim != null ? `, limit ${lim}` : ''})`);
  if (bad) for (const e of ex || []) console.log('      ', JSON.stringify(e));
};
try {
  for (const mode of MODES) {
    console.log(`\nGame: ${mode === 'auto' ? 'CPU vs CPU' : 'button mashing'} (${STEPS} frames)`);
    const G = await playGame(mode);
    const kinds = { ...Object.fromEntries(Object.keys(LIMITS).map((k) => [k, 0])), ...G.kinds };
    for (const [k, n] of Object.entries(kinds)) report(k, n, G.n, G.ex[k]);
  }
  console.log('\nMove Guide dunks: hands on the ball');
  const hg = await handGaps();
  for (const [id, r] of Object.entries(hg.gaps)) {
    const bad = !r.frames || r.worst > GAP_LIMIT;
    if (bad) failed = true;
    console.log(`  ${bad ? '✖' : '✔'} ${id.padEnd(18)} widest gap ${r.worst} m over ${r.frames} held frames (limit ${GAP_LIMIT} m)`);
  }
  if (hg.errors.length) { failed = true; console.log('  ✖ page errors:', hg.errors.slice(0, 3).join(' | ')); }
} finally {
  await browser.close();
  stop();
}
console.log(failed ? '\nGlitch check FAILED' : '\nGlitch check passed');
process.exit(failed ? 1 : 0);
