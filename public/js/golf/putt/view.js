// Putt Park in 3D: the carpet lanes and round greens, the walls, bumpers, the windmill, sliding blocks and the turnstile,
// the loop, the glowing tubes, boost arrows, the river, the cup, and each garden's scenery (the Garden by day, the
// Canyon at sunset, Neon Nights after dark). Built from the same data the physics rolls the ball over.
import * as THREE from 'three';
import { THEMES } from './course.js';
import { moverState, R, CUP_R, WT } from './physics.js';

const V = (x, y, z) => new THREE.Vector3(x, y, z);
const col = (c) => new THREE.Color(c);
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
// a seeded random for scenery, so a hole looks the same each time
function rnd(seed) { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

// ---------- textures (drawn once) ----------
const TEX = {};
function canvasTex(key, w, h, draw, repeat = true) {
  if (TEX[key]) return TEX[key];
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  draw(c.getContext('2d'), w, h);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  if (repeat) { t.wrapS = t.wrapT = THREE.RepeatWrapping; }
  t.anisotropy = 4;
  TEX[key] = t;
  return t;
}
// carpet: fine fibres in light and dark
const feltTex = () => canvasTex('felt', 128, 128, (g, w, h) => {
  g.fillStyle = '#ffffff'; g.fillRect(0, 0, w, h);
  const r = rnd(5);
  for (let i = 0; i < 2600; i++) { const v = 200 + Math.floor(r() * 55); g.fillStyle = `rgb(${v},${v},${v})`; g.fillRect(r() * w, r() * h, 1 + r() * 1.5, 1 + r()); }
});
const noiseTex = (key, base, spread, n = 3000) => canvasTex(key, 256, 256, (g, w, h) => {
  g.fillStyle = base; g.fillRect(0, 0, w, h);
  const r = rnd(key.length * 77);
  for (let i = 0; i < n; i++) { const v = Math.floor(r() * spread); g.fillStyle = `rgba(${v > spread / 2 ? 255 : 0},${v > spread / 2 ? 255 : 0},${v > spread / 2 ? 255 : 0},${0.05 + r() * 0.07})`; g.fillRect(r() * w, r() * h, 1 + r() * 3, 1 + r() * 3); }
});
const gridTex = () => canvasTex('grid', 256, 256, (g, w, h) => {
  g.fillStyle = '#0b0a1c'; g.fillRect(0, 0, w, h);
  g.strokeStyle = 'rgba(120,80,255,0.55)'; g.lineWidth = 3; g.strokeRect(0, 0, w, h);
  g.strokeStyle = 'rgba(53,240,255,0.18)'; g.lineWidth = 1; g.strokeRect(w / 2, 0, 0.1, h); g.strokeRect(0, h / 2, w, 0.1);
});
const arrowTex = () => canvasTex('arrows', 64, 128, (g, w, h) => {
  g.clearRect(0, 0, w, h);
  g.fillStyle = '#ffffff';
  for (const y of [8, 72]) { g.beginPath(); g.moveTo(8, y + 46); g.lineTo(32, y + 14); g.lineTo(56, y + 46); g.lineTo(46, y + 46); g.lineTo(32, y + 28); g.lineTo(18, y + 46); g.closePath(); g.fill(); }
});
const windowTex = () => canvasTex('windows', 64, 128, (g, w, h) => {
  g.fillStyle = '#0d0c1c'; g.fillRect(0, 0, w, h);
  const r = rnd(9);
  for (let y = 6; y < h - 6; y += 10) for (let x = 5; x < w - 5; x += 10) if (r() < 0.55) { g.fillStyle = r() < 0.5 ? '#ffd76a' : r() < 0.5 ? '#35f0ff' : '#ff6ad5'; g.globalAlpha = 0.5 + r() * 0.5; g.fillRect(x, y, 5, 6); }
  g.globalAlpha = 1;
});
const dotTex = () => canvasTex('dot', 64, 64, (g, w, h) => {
  const gr = g.createRadialGradient(32, 32, 0, 32, 32, 30);
  gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(0.55, 'rgba(255,255,255,0.95)'); gr.addColorStop(0.75, 'rgba(255,255,255,0.35)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = gr; g.fillRect(0, 0, w, h);
}, false);
const beamTex = () => canvasTex('beam', 8, 128, (g, w, h) => {
  const gr = g.createLinearGradient(0, h, 0, 0);
  gr.addColorStop(0, 'rgba(255,255,255,0.9)'); gr.addColorStop(0.3, 'rgba(255,255,255,0.35)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = gr; g.fillRect(0, 0, w, h);
}, false);
function ballTex(color) {
  return canvasTex(`ball${color}`, 128, 64, (g, w, h) => {
    g.fillStyle = color; g.fillRect(0, 0, w, h);
    const c = col(color); const dark = `rgb(${Math.round(c.r * 120)},${Math.round(c.g * 120)},${Math.round(c.b * 120)})`;
    g.fillStyle = color === '#ffffff' ? '#e8304a' : dark; g.fillRect(0, h / 2 - 4, w, 8);
    g.fillStyle = 'rgba(0,0,0,0.06)';
    for (let i = 0; i < 160; i++) { g.beginPath(); g.arc((i * 37) % w, ((i * 53) % h), 1.6, 0, 7); g.fill(); }
  }, false);
}

// ---------- building geometry by hand ----------
class Geo {
  constructor() { this.p = []; this.n = []; this.uv = []; this.i = []; }
  get count() { return this.p.length / 3; }
  v(x, y, z, nx, ny, nz, u = 0, w = 0) { this.p.push(x, y, z); this.n.push(nx, ny, nz); this.uv.push(u, w); return this.count - 1; }
  tri(a, b, c) { this.i.push(a, b, c); }
  quad(a, b, c, d) { this.i.push(a, b, c, a, c, d); }
  // a flat quad from four corners (counter-clockwise seen from the side it faces)
  face(P, uvs) {
    const [a, b, c] = P, e1 = V(b[0] - a[0], b[1] - a[1], b[2] - a[2]), e2 = V(c[0] - a[0], c[1] - a[1], c[2] - a[2]), n = e1.cross(e2).normalize();
    const k = P.map((p, j) => this.v(p[0], p[1], p[2], n.x, n.y, n.z, uvs ? uvs[j][0] : 0, uvs ? uvs[j][1] : 0));
    if (k.length === 4) this.quad(k[0], k[1], k[2], k[3]); else this.tri(k[0], k[1], k[2]);
  }
  build() {
    if (!this.i.length) return null;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.p, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.n, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    g.setIndex(this.i);
    return g;
  }
}

// group consecutive wall segments that share ends into chains (so a lane's side is one smooth rail)
function chains(walls) {
  const key = (x, z) => `${Math.round(x * 2000)},${Math.round(z * 2000)}`;
  const vis = walls.map((w, i) => ({ ...w, i })).filter((w) => w.vis);
  const used = new Set(), out = [];
  const starts = new Map(), ends = new Map();
  for (const w of vis) { starts.set(key(w.ax, w.az) + w.ht, (starts.get(key(w.ax, w.az) + w.ht) || []).concat(w)); ends.set(key(w.bx, w.bz) + w.ht, (ends.get(key(w.bx, w.bz) + w.ht) || []).concat(w)); }
  for (const w of vis) {
    if (used.has(w.i)) continue;
    used.add(w.i);
    const pts = [[w.ax, w.az, w.ya], [w.bx, w.bz, w.yb]];
    // forwards
    for (;;) {
      const [x, z] = pts[pts.length - 1];
      const nx = (starts.get(key(x, z) + w.ht) || []).find((q) => !used.has(q.i));
      if (!nx) break;
      used.add(nx.i); pts.push([nx.bx, nx.bz, nx.yb]);
    }
    for (;;) {
      const [x, z] = pts[0];
      const pv = (ends.get(key(x, z) + w.ht) || []).find((q) => !used.has(q.i));
      if (!pv) break;
      used.add(pv.i); pts.unshift([pv.ax, pv.az, pv.ya]);
    }
    const closed = pts.length > 3 && Math.hypot(pts[0][0] - pts[pts.length - 1][0], pts[0][1] - pts[pts.length - 1][1]) < 1e-3;
    if (closed) pts.pop();
    out.push({ pts, ht: w.ht, closed, kind: w.kind });
  }
  return out;
}
// a rail along a chain: sides, a top and end caps, with mitred corners
function railGeo(ch, side, top, thick = WT) {
  const P = ch.pts, n = P.length, closed = ch.closed;
  const off = [];
  for (let i = 0; i < n; i++) {
    const a = P[(i - 1 + n) % n], b = P[i], c = P[(i + 1) % n];
    const hasA = closed || i > 0, hasC = closed || i < n - 1;
    let d0 = hasA ? [b[0] - a[0], b[1] - a[1]] : null, d1 = hasC ? [c[0] - b[0], c[1] - b[1]] : null;
    const nr = (d) => { const l = Math.hypot(d[0], d[1]) || 1; return [-d[1] / l, d[0] / l]; };
    let m;
    if (d0 && d1) { const n0 = nr(d0), n1 = nr(d1); let mx = n0[0] + n1[0], mz = n0[1] + n1[1]; const l = Math.hypot(mx, mz) || 1; mx /= l; mz /= l; const k = 1 / Math.max(0.35, mx * n0[0] + mz * n0[1]); m = [mx * k, mz * k]; }
    else m = nr(d0 || d1);
    off.push(m);
  }
  let u = 0;
  const seg = closed ? n : n - 1;
  for (let i = 0; i < seg; i++) {
    const j = (i + 1) % n, a = P[i], b = P[j], ma = off[i], mb = off[j];
    const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const h = ch.ht, y0a = a[2] - 0.006, y0b = b[2] - 0.006, y1a = a[2] + h, y1b = b[2] + h;
    const la = [a[0] + ma[0] * thick, a[1] + ma[1] * thick], lb = [b[0] + mb[0] * thick, b[1] + mb[1] * thick];
    const ra = [a[0] - ma[0] * thick, a[1] - ma[1] * thick], rb = [b[0] - mb[0] * thick, b[1] - mb[1] * thick];
    side.face([[la[0], y0a, la[1]], [lb[0], y0b, lb[1]], [lb[0], y1b, lb[1]], [la[0], y1a, la[1]]], [[u, 0], [u + L, 0], [u + L, h], [u, h]]);
    side.face([[rb[0], y0b, rb[1]], [ra[0], y0a, ra[1]], [ra[0], y1a, ra[1]], [rb[0], y1b, rb[1]]], [[u + L, 0], [u, 0], [u, h], [u + L, h]]);
    top.face([[la[0], y1a, la[1]], [lb[0], y1b, lb[1]], [rb[0], y1b, rb[1]], [ra[0], y1a, ra[1]]], [[u, 0], [u + L, 0], [u + L, 1], [u, 1]]);
    u += L;
  }
  if (!closed) {
    for (const [i, s] of [[0, -1], [n - 1, 1]]) {
      const p = P[i], m = off[i], q = [p[0] + m[0] * thick, p[1] + m[1] * thick], r = [p[0] - m[0] * thick, p[1] - m[1] * thick];
      const y0 = p[2] - 0.006, y1 = p[2] + ch.ht;
      if (s < 0) side.face([[r[0], y0, r[1]], [q[0], y0, q[1]], [q[0], y1, q[1]], [r[0], y1, r[1]]]);
      else side.face([[q[0], y0, q[1]], [r[0], y0, r[1]], [r[0], y1, r[1]], [q[0], y1, q[1]]]);
    }
  }
}

// the ball's colours for up to four players
export const BALL_COLORS = ['#ffffff', '#ffd23f', '#ff5fa2', '#4ce0ff'];

export class PuttView {
  // o: { renderer, lite, shadows }
  constructor(o) {
    this.o = o;
    this.renderer = o.renderer;
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(52, 1, 0.02, 400);
    this.time = 0;
    this.hemi = new THREE.HemisphereLight(0xffffff, 0x445533, 0.9);
    this.sun = new THREE.DirectionalLight(0xffffff, 2.4);
    this.sun.castShadow = o.shadows !== false;
    const ss = o.lite ? 1024 : 2048;
    this.sun.shadow.mapSize.set(ss, ss);
    this.sun.shadow.bias = -0.0004;
    this.sun.shadow.normalBias = 0.01;
    this.scene.add(this.hemi, this.sun, this.sun.target);
    // the ball, its shadow and (at night) its glow
    this.ballMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.32, metalness: 0, map: ballTex('#ffffff') });
    this.ball = new THREE.Mesh(new THREE.SphereGeometry(R, 24, 16), this.ballMat);
    this.ball.castShadow = true;
    this.scene.add(this.ball);
    this.ballShadow = new THREE.Mesh(new THREE.CircleGeometry(R * 1.3, 16).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0, transparent: true, opacity: 0.32, depthWrite: false }));
    this.ballShadow.renderOrder = 2;
    this.scene.add(this.ballShadow);
    this.glow = new THREE.Sprite(new THREE.SpriteMaterial({ map: dotTex(), color: 0xffffff, transparent: true, opacity: 0.5, depthWrite: false, blending: THREE.AdditiveBlending }));
    this.glow.scale.setScalar(0.12);
    this.scene.add(this.glow);
    // the aiming dots, and a ring where the putt would stop
    const dotG = new THREE.CircleGeometry(0.009, 10).rotateX(-Math.PI / 2);
    this.dots = new THREE.InstancedMesh(dotG, new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.92, depthWrite: false, toneMapped: false }), 200);
    this.dots.count = 0;
    this.dots.renderOrder = 4;
    this.dots.frustumCulled = false;
    this.scene.add(this.dots);
    this.stopRing = new THREE.Mesh(new THREE.RingGeometry(0.03, 0.042, 28).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.85, depthWrite: false, toneMapped: false }));
    this.stopRing.visible = false;
    this.stopRing.renderOrder = 4;
    this.scene.add(this.stopRing);
    this.spin = new THREE.Quaternion();
    this.group = null;
  }
  resize(w, h) { this.camera.aspect = w / Math.max(1, h); this.camera.updateProjectionMatrix(); }
  setBallColor(c) { this.ballMat.map = ballTex(c); this.ballMat.needsUpdate = true; this.glow.material.color.set(c); }

  // ---------- a hole ----------
  loadHole(W) {
    this.unload();
    // the theme, with this hole's own carpet, rails and light on top, so no two holes look alike
    const T = { ...THEMES[W.theme], ...(W.look || {}) };
    this.W = W; this.T = T;
    const g = new THREE.Group();
    this.group = g;
    this.scene.add(g);
    this.mats = [];
    const M = (m) => { this.mats.push(m); return m; };
    this.anim = { movers: [], boosts: [], bumpers: [], water: [], beam: null };
    const night = T.night;
    // light and sky
    this.scene.background = col(T.sky[1]);
    this.scene.fog = new THREE.Fog(col(T.fog), night ? 18 : 26, night ? 70 : 120);
    this.hemi.color.set(T.sky[0]).lerp(col('#ffffff'), night ? 0.2 : 0.55);
    this.hemi.groundColor.set(T.ground).multiplyScalar(night ? 0.4 : 0.7);
    this.hemi.intensity = T.hemi;
    this.sun.color.set(T.sunColor || (W.theme === 'canyon' ? '#ffc890' : night ? '#9aa8ff' : '#fff3e0'));
    this.sun.intensity = T.sun;
    const B = W.bounds, cx = (B.minX + B.maxX) / 2, cz = (B.minZ + B.maxZ) / 2, span = Math.max(B.maxX - B.minX, B.maxZ - B.minZ) / 2 + 2.5;
    const sunDir = T.sunDir ? V(...T.sunDir).normalize() : W.theme === 'canyon' ? V(-0.75, 0.42, 0.5) : V(-0.45, 0.85, 0.35);
    this.sun.position.set(cx + sunDir.x * 20, sunDir.y * 20, cz + sunDir.z * 20);
    this.sun.target.position.set(cx, 0, cz);
    const sc = this.sun.shadow.camera;
    sc.left = -span; sc.right = span; sc.top = span; sc.bottom = -span; sc.near = 1; sc.far = 60;
    sc.updateProjectionMatrix();
    g.add(this.sky(T));
    // the ground round the course (with the river cut out)
    const gs = new THREE.Shape([[-120, -120], [120, -120], [120, 120], [-120, 120]].map(([x, z]) => new THREE.Vector2(cx + x, -(cz + z))));
    for (const pit of W.pits) gs.holes.push(new THREE.Path(pit.map(([x, z]) => new THREE.Vector2(x, -z)).reverse()));
    const gg = new THREE.ShapeGeometry(gs, 1).rotateX(-Math.PI / 2);
    const gtex = night ? gridTex() : noiseTex(`ground${T.ground}`, T.ground, 60, 5000);
    gtex.repeat.set(night ? 1 : 0.5, night ? 1 : 0.5);
    const groundM = M(new THREE.MeshStandardMaterial({ color: night ? 0xffffff : 0xffffff, map: gtex, roughness: 0.95, emissive: night ? 0x3b2a9a : 0, emissiveMap: night ? gtex : null, emissiveIntensity: night ? 0.45 : 0 }));
    const gpos = gg.attributes.position, guv = gg.attributes.uv;
    for (let i = 0; i < gpos.count; i++) guv.setXY(i, gpos.getX(i) / (night ? 1.2 : 2), gpos.getZ(i) / (night ? 1.2 : 2));
    const ground = new THREE.Mesh(gg, groundM);
    ground.position.y = -0.004;
    ground.receiveShadow = true;
    g.add(ground);
    // the river in the canyon: rock sides and water
    for (const pit of W.pits) {
      const wall = new Geo(), wp = W.pads.find((p) => p.mat === 'water' && p.poly === pit), lvl = wp ? wp.c : -0.3;
      for (let i = 0; i < pit.length; i++) {
        const a = pit[i], b = pit[(i + 1) % pit.length];
        wall.face([[a[0], -0.004, a[1]], [a[0], lvl - 0.1, a[1]], [b[0], lvl - 0.1, b[1]], [b[0], -0.004, b[1]]], [[0, 0], [0, 1], [1, 1], [1, 0]]);
      }
      const rock = new THREE.Mesh(wall.build(), M(new THREE.MeshStandardMaterial({ color: T.skirt, roughness: 1, side: THREE.DoubleSide })));
      g.add(rock);
      const ws = new THREE.Shape(pit.map(([x, z]) => new THREE.Vector2(x, -z)));
      const wm = M(new THREE.MeshStandardMaterial({ color: 0x2b8fb8, roughness: 0.15, metalness: 0.1, transparent: true, opacity: 0.88, map: noiseTex('water', '#9fd8ec', 60, 2600) }));
      wm.map.repeat.set(1.5, 1.5);
      const water = new THREE.Mesh(new THREE.ShapeGeometry(ws).rotateX(-Math.PI / 2), wm);
      water.position.y = lvl;
      const wuv = water.geometry.attributes.uv, wpos = water.geometry.attributes.position;
      for (let i = 0; i < wpos.count; i++) wuv.setXY(i, wpos.getX(i), wpos.getZ(i));
      g.add(water);
      this.anim.water.push(wm);
    }
    // carpet
    // at night the carpet glows a little (lit from below the rails), so the lanes read against the dark ground
    const felt = M(new THREE.MeshStandardMaterial({ color: T.felt, map: feltTex(), roughness: 0.92, emissive: night ? T.felt : 0, emissiveMap: night ? feltTex() : null, emissiveIntensity: night ? 0.9 : 0 }));
    felt.map.repeat.set(1, 1);
    const sand = M(new THREE.MeshStandardMaterial({ color: '#e8cf94', map: noiseTex('sand', '#e8cf94', 80, 4000), roughness: 1 }));
    const fg = new Geo(), sg = new Geo(), skirt = new Geo();
    const FT = 3.2;   // carpet texture repeats per metre
    for (const p of W.pads) {
      if (p.kind === 'ground' || p.mat === 'water') continue;
      const G = p.mat === 'sand' ? sg : fg;
      const lift = p.mat === 'sand' ? 0.0015 : 0.0005;
      if (p.kind === 'poly') {
        const nn = V(-p.bx, 1, -p.bz).normalize();
        const k = p.poly.map(([x, z]) => G.v(x, p.height(x, z) + lift, z, nn.x, nn.y, nn.z, x * FT, z * FT));
        for (let i = 1; i < k.length - 1; i++) G.tri(k[0], k[i], k[i + 1]);
      } else {
        const rings = Math.max(8, Math.ceil(p.r / 0.035)), segs = 72, base = G.count, gr = { x: 0, z: 0 };
        for (let ri = 0; ri <= rings; ri++) {
          const rr = (p.r * ri) / rings;
          for (let s = 0; s < segs; s++) {
            const a = (s / segs) * Math.PI * 2, x = p.cx + Math.cos(a) * rr, z = p.cz + Math.sin(a) * rr;
            p.grad(x, z, gr);
            const nn = V(-gr.x, 1, -gr.z).normalize();
            G.v(x, p.height(x, z) + lift, z, nn.x, nn.y, nn.z, x * FT, z * FT);
          }
        }
        for (let ri = 0; ri < rings; ri++) for (let s = 0; s < segs; s++) {
          const a = base + ri * segs + s, b = base + ri * segs + ((s + 1) % segs), c = a + segs, d = b + segs;
          G.tri(a, b, c); G.tri(b, d, c);
        }
        // a raised green stands on a base
        if (p.h > 0.01) for (let s = 0; s < segs; s++) {
          const a0 = (s / segs) * Math.PI * 2, a1 = ((s + 1) / segs) * Math.PI * 2, r0 = p.r + WT;
          const P0 = [p.cx + Math.cos(a0) * r0, p.cz + Math.sin(a0) * r0], P1 = [p.cx + Math.cos(a1) * r0, p.cz + Math.sin(a1) * r0];
          skirt.face([[P1[0], 0, P1[1]], [P0[0], 0, P0[1]], [P0[0], p.h, P0[1]], [P1[0], p.h, P1[1]]], [[0, 0], [1, 0], [1, p.h], [0, p.h]]);
        }
      }
    }
    // ramps and raised lanes stand on a base too: the outside edges of each stretch
    for (const L of W.lanes) {
      const n = L.P.length;
      for (let i = 0; i < n - 1; i++) {
        const pad = L.pads[i];
        for (const [a, b] of [[L.A[i], L.A[i + 1]], [L.B[i + 1], L.B[i]]]) {
          const ha = pad.height(a[0], a[1]), hb = pad.height(b[0], b[1]);
          if (ha < 0.01 && hb < 0.01) continue;
          const dx = b[0] - a[0], dz = b[1] - a[1], l = Math.hypot(dx, dz), ox = (-dz / l) * WT, oz = (dx / l) * WT;
          const s = a === L.A[i] ? 1 : -1;
          skirt.face([[a[0] + ox * s, 0, a[1] + oz * s], [b[0] + ox * s, 0, b[1] + oz * s], [b[0] + ox * s, hb, b[1] + oz * s], [a[0] + ox * s, ha, a[1] + oz * s]].reverse(), [[0, 0], [l, 0], [l, hb], [0, ha]]);
        }
        // the open end of a ramp: its lip
        if (i === n - 2 && L.o.openEnd) {
          const a = L.A[n - 1], b = L.B[n - 1], h = pad.height(a[0], a[1]);
          if (h > 0.01) skirt.face([[a[0], 0, a[1]], [b[0], 0, b[1]], [b[0], h, b[1]], [a[0], h, a[1]]].reverse(), [[0, 0], [1, 0], [1, h], [0, h]]);
        }
      }
    }
    const addMesh = (geo, mat, o = {}) => { const gm = geo && geo.build ? geo.build() : geo; if (!gm) return null; const m = new THREE.Mesh(gm, mat); m.receiveShadow = o.receive !== false; m.castShadow = !!o.cast; g.add(m); return m; };
    addMesh(fg, felt);
    addMesh(sg, sand);
    addMesh(skirt, M(new THREE.MeshStandardMaterial({ color: T.skirt, roughness: 0.9, map: noiseTex(`skirt${W.theme}`, '#ffffff', 60, 2500) })), { cast: true });
    // walls: rails with a coloured top (a neon strip at night)
    const side = new Geo(), top = new Geo();
    for (const ch of chains(W.walls)) railGeo(ch, side, top);
    const sideM = M(new THREE.MeshStandardMaterial({ color: T.rail, roughness: night ? 0.5 : 0.8, map: night ? null : noiseTex(`rail${W.theme}`, '#ffffff', 50, 2000) }));
    const topM = M(night ? new THREE.MeshBasicMaterial({ color: T.railTop, toneMapped: false }) : new THREE.MeshStandardMaterial({ color: T.railTop, roughness: 0.6 }));
    addMesh(side, sideM, { cast: true });
    addMesh(top, topM, { cast: true });
    // bumpers and posts
    W.bumpers.forEach((b, i) => {
      const grp = new THREE.Group();
      grp.position.set(b.x, b.y, b.z);
      if (b.post) {
        const m = new THREE.Mesh(new THREE.CylinderGeometry(b.r, b.r, b.ht, 16), M(new THREE.MeshStandardMaterial({ color: night ? '#2a2850' : '#8a6a4a', roughness: 0.5, metalness: 0.3 })));
        m.position.y = b.ht / 2; m.castShadow = true; grp.add(m);
      } else {
        const c = col(b.color || '#ff5d8f');
        const mat = M(new THREE.MeshStandardMaterial({ color: c, roughness: 0.35, emissive: c, emissiveIntensity: night ? 0.6 : 0.08 }));
        const body = new THREE.Mesh(new THREE.CylinderGeometry(b.r, b.r * 1.04, b.ht, 28), mat);
        body.position.y = b.ht / 2; body.castShadow = true; grp.add(body);
        const ring = new THREE.Mesh(new THREE.TorusGeometry(b.r * 0.98, 0.012, 8, 32).rotateX(Math.PI / 2), M(new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.3 })));
        ring.position.y = b.ht; grp.add(ring);
        const cap = new THREE.Mesh(new THREE.CylinderGeometry(b.r * 0.55, b.r * 0.6, 0.02, 20), M(new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.4, emissive: 0xffffff, emissiveIntensity: night ? 0.5 : 0 })));
        cap.position.y = b.ht + 0.008; grp.add(cap);
        this.anim.bumpers[i] = { mat, base: mat.emissiveIntensity, t: 0, grp };
      }
      g.add(grp);
    });
    // moving things
    for (const m of W.movers) this.anim.movers.push({ m, obj: this.buildMover(m, T, M, g) });
    // the loop and the tubes
    for (const r of W.rails) this.buildRail(r, T, M, g);
    // boost arrows
    for (const bo of W.boosts) {
      const tex = arrowTex().clone(); tex.needsUpdate = true; tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
      const xs = bo.poly.map((p) => p[0]), zs = bo.poly.map((p) => p[1]);
      const w = Math.max(...xs) - Math.min(...xs), d = Math.max(...zs) - Math.min(...zs);
      const along = Math.abs(bo.dz) > Math.abs(bo.dx) ? d : w, across = Math.abs(bo.dz) > Math.abs(bo.dx) ? w : d;
      tex.repeat.set(across / 0.28, along / 0.28);
      const mat = M(new THREE.MeshBasicMaterial({ map: tex, color: night ? '#35f0ff' : '#ffb020', transparent: true, opacity: 0.9, depthWrite: false, toneMapped: false }));
      const pl = new THREE.Mesh(new THREE.PlaneGeometry(across, along).rotateX(-Math.PI / 2), mat);
      pl.position.set((Math.max(...xs) + Math.min(...xs)) / 2, 0.003, (Math.max(...zs) + Math.min(...zs)) / 2);
      pl.rotation.y = Math.atan2(-bo.dx, -bo.dz);
      pl.renderOrder = 3;
      g.add(pl);
      this.anim.boosts.push({ tex, dir: 1 });
    }
    // the cup: a dark hole with a white rim, and a soft column of light so it can be seen from anywhere
    const cup = W.cup;
    const hole = new THREE.Mesh(new THREE.CircleGeometry(CUP_R, 32).rotateX(-Math.PI / 2), M(new THREE.MeshBasicMaterial({ color: 0x050505, polygonOffset: true, polygonOffsetFactor: -2 })));
    hole.position.set(cup.x, cup.y + 0.0015, cup.z);
    hole.renderOrder = 1;
    g.add(hole);
    const rim = new THREE.Mesh(new THREE.RingGeometry(CUP_R, CUP_R + 0.009, 40).rotateX(-Math.PI / 2), M(new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false, polygonOffset: true, polygonOffsetFactor: -2 })));
    rim.position.copy(hole.position);
    rim.renderOrder = 1;
    g.add(rim);
    const beamM = M(new THREE.MeshBasicMaterial({ map: beamTex(), color: night ? '#35f0ff' : '#ffffff', transparent: true, opacity: night ? 0.55 : 0.4, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, toneMapped: false }));
    const beam = new THREE.Mesh(new THREE.CylinderGeometry(CUP_R * 0.9, CUP_R * 0.9, 0.7, 20, 1, true), beamM);
    beam.position.set(cup.x, cup.y + 0.35, cup.z);
    beam.renderOrder = 5;
    g.add(beam);
    this.anim.beam = beam;
    // the tee mat and the hole's sign
    const mat = new THREE.Mesh(new THREE.PlaneGeometry(0.34, 0.34).rotateX(-Math.PI / 2), M(new THREE.MeshStandardMaterial({ color: night ? '#151233' : '#1d5e2a', roughness: 1 })));
    mat.position.set(W.tee.x, W.tee.y + 0.002, W.tee.z);
    mat.rotation.y = -W.tee.heading;
    mat.receiveShadow = true;
    g.add(mat);
    g.add(this.sign(W, T, M));
    // scenery
    this.scenery(W, T, M, g);
    this.ball.castShadow = this.sun.castShadow;
    this.glow.visible = night;
  }

  sky(T) {
    const geo = new THREE.SphereGeometry(200, 24, 12);
    const c0 = col(T.sky[0]), c1 = col(T.sky[1]), cols = [];
    const pos = geo.attributes.position;
    for (let i = 0; i < pos.count; i++) { const k = clamp(pos.getY(i) / 200, 0, 1); const c = c1.clone().lerp(c0, Math.pow(k, 0.55)); cols.push(c.r, c.g, c.b); }
    geo.setAttribute('color', new THREE.Float32BufferAttribute(cols, 3));
    const sky = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.BackSide, fog: false, depthWrite: false, toneMapped: false }));
    sky.renderOrder = -10;
    this.mats.push(sky.material);
    const grp = new THREE.Group();
    grp.add(sky);
    if (T.night) {
      const r = rnd(3), sp = [];
      for (let i = 0; i < 500; i++) { const a = r() * Math.PI * 2, e = 0.08 + r() * 1.3, d = 180; sp.push(Math.cos(a) * Math.cos(e) * d, Math.sin(e) * d, Math.sin(a) * Math.cos(e) * d); }
      const sg = new THREE.BufferGeometry(); sg.setAttribute('position', new THREE.Float32BufferAttribute(sp, 3));
      const stars = new THREE.Points(sg, new THREE.PointsMaterial({ color: 0xffffff, size: 1.6, sizeAttenuation: false, fog: false, transparent: true, opacity: 0.85 }));
      this.mats.push(stars.material);
      grp.add(stars);
    }
    this.skyGroup = grp;
    return grp;
  }

  // the little sign at the tee: hole number, name and par
  sign(W, T, M) {
    const tex = (() => {
      const c = document.createElement('canvas'); c.width = 256; c.height = 128;
      const g = c.getContext('2d');
      g.fillStyle = T.night ? '#120f2a' : W.theme === 'canyon' ? '#7a4026' : '#2d5a32'; g.fillRect(0, 0, 256, 128);
      g.strokeStyle = T.night ? '#ff2e88' : '#f3e7c9'; g.lineWidth = 8; g.strokeRect(6, 6, 244, 116);
      g.fillStyle = T.night ? '#35f0ff' : '#ffffff'; g.font = '900 56px system-ui, sans-serif'; g.textAlign = 'center'; g.fillText(String(W.index + 1), 128, 66);
      g.font = '800 22px system-ui, sans-serif'; g.fillStyle = T.night ? '#ffffff' : '#f3e7c9'; g.fillText(`${W.name.toUpperCase()} · PAR ${W.par}`, 128, 104);
      const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
    })();
    const grp = new THREE.Group();
    const board = new THREE.Mesh(new THREE.PlaneGeometry(0.5, 0.25), M(new THREE.MeshBasicMaterial({ map: tex, toneMapped: !T.night, side: THREE.DoubleSide })));
    board.position.y = 0.55;
    const post = new THREE.Mesh(new THREE.CylinderGeometry(0.015, 0.015, 0.45, 8), M(new THREE.MeshStandardMaterial({ color: T.night ? '#2a2850' : '#6b4a2b' })));
    post.position.y = 0.22; post.castShadow = true;
    grp.add(board, post);
    const t = W.tee, hd = t.heading, rx = Math.cos(hd), rz = Math.sin(hd), dx = Math.sin(hd), dz = -Math.cos(hd);
    grp.position.set(t.x - rx * 1.1 - dx * 0.45, 0, t.z - rz * 1.1 - dz * 0.45);
    grp.rotation.y = -hd + 0.35;
    return grp;
  }

  buildMover(m, T, M, g) {
    const night = T.night;
    if (m.type === 'windmill') {
      const grp = new THREE.Group();
      grp.position.set(m.x, m.y, m.z);
      grp.rotation.y = -m.heading;
      const hw = m.laneW / 2 + 0.06, t = m.tw / 2, d = m.depth, H = 0.78;
      const wallM = M(new THREE.MeshStandardMaterial({ color: '#c8402f', roughness: 0.8 })), trimM = M(new THREE.MeshStandardMaterial({ color: '#f4efe6', roughness: 0.7 }));
      const box = (w, h, dd, x, y, z, mat) => { const b = new THREE.Mesh(new THREE.BoxGeometry(w, h, dd), mat); b.position.set(x, y, z); b.castShadow = true; b.receiveShadow = true; grp.add(b); return b; };
      // the house's local frame: forward (the way the ball goes) is -z
      box(hw - t, H, d, -(hw + t) / 2, H / 2, -d / 2, wallM);
      box(hw - t, H, d, (hw + t) / 2, H / 2, -d / 2, wallM);
      box(m.tw + 0.002, H - 0.17, d, 0, 0.17 + (H - 0.17) / 2, -d / 2, wallM);
      box(m.tw + 0.06, 0.03, 0.03, 0, 0.17, 0.005, trimM);
      box(0.03, 0.17, 0.03, -t - 0.015, 0.085, 0.005, trimM); box(0.03, 0.17, 0.03, t + 0.015, 0.085, 0.005, trimM);
      // a window and the roof
      box(0.16, 0.16, 0.01, 0, 0.5, 0.006, M(new THREE.MeshStandardMaterial({ color: '#2b3a55', roughness: 0.2, metalness: 0.3, emissive: '#ffcf6a', emissiveIntensity: 0.15 })));
      const roof = new THREE.Mesh(new THREE.ConeGeometry(hw * 1.32, 0.42, 4), M(new THREE.MeshStandardMaterial({ color: '#4a2c1e', roughness: 0.9 })));
      roof.rotation.y = Math.PI / 4; roof.scale.z = (d * 1.2) / (hw * 2); roof.position.set(0, H + 0.21, -d / 2); roof.castShadow = true; grp.add(roof);
      // the sails
      const hub = new THREE.Group();
      hub.position.set(0, m.blade + 0.05, 0.05);
      const sailM = M(new THREE.MeshStandardMaterial({ color: '#f4efe6', roughness: 0.75, side: THREE.DoubleSide })), sparM = M(new THREE.MeshStandardMaterial({ color: '#5b3a24', roughness: 0.8 }));
      for (let k = 0; k < m.blades; k++) {
        const arm = new THREE.Group();
        arm.rotation.z = (k * Math.PI * 2) / m.blades;
        const spar = new THREE.Mesh(new THREE.BoxGeometry(0.03, m.blade, 0.025), sparM); spar.position.y = -m.blade / 2; spar.castShadow = true;
        const sail = new THREE.Mesh(new THREE.BoxGeometry(0.2, m.blade * 0.72, 0.008), sailM); sail.position.set(0.11, -m.blade * 0.58, 0); sail.castShadow = true;
        arm.add(spar, sail);
        hub.add(arm);
      }
      const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 0.06, 16).rotateX(Math.PI / 2), sparM); hub.add(cap);
      grp.add(hub);
      g.add(grp);
      return { grp, hub };
    }
    if (m.type === 'slider') {
      const c = night ? '#ff2e88' : '#e8a33d';
      const mat = M(new THREE.MeshStandardMaterial({ color: c, roughness: 0.4, emissive: c, emissiveIntensity: night ? 0.55 : 0.05 }));
      const b = new THREE.Mesh(new THREE.BoxGeometry(m.hw * 2 + WT * 2, m.ht, m.hd * 2 + WT * 2), mat);
      b.castShadow = true;
      const edge = new THREE.Mesh(new THREE.BoxGeometry(m.hw * 2 + WT * 2 + 0.004, 0.012, m.hd * 2 + WT * 2 + 0.004), M(new THREE.MeshBasicMaterial({ color: night ? '#ffffff' : '#fff2c8', toneMapped: false })));
      edge.position.y = m.ht / 2;
      const grp = new THREE.Group(); grp.add(b, edge);
      grp.rotation.y = -Math.atan2(m.uz, m.ux);
      g.add(grp);
      return { grp, y: m.y + m.ht / 2 };
    }
    if (m.type === 'sweeper') {
      const c = night ? '#35f0ff' : '#e04a3a';
      const bar = new THREE.Mesh(new THREE.BoxGeometry(m.len * 2 + WT, m.ht, WT * 2), M(new THREE.MeshStandardMaterial({ color: c, roughness: 0.35, emissive: c, emissiveIntensity: night ? 0.6 : 0.05 })));
      bar.castShadow = true;
      const grp = new THREE.Group(); grp.add(bar);
      grp.position.set(m.x, m.y + m.ht / 2 + 0.004, m.z);
      g.add(grp);
      return { grp };
    }
    return null;
  }

  buildRail(r, T, M, g) {
    const night = T.night;
    if (r.kind === 'loop') {
      const v = r.vis, N = 220, surf = [], left = [], right = [];
      const geo = new Geo(), w = 0.07;
      for (let i = 0; i <= N; i++) {
        const th = (i / N) * Math.PI * 2, s = Math.sin(th), c = Math.cos(th), lat = (v.wOff * th) / (Math.PI * 2);
        const P = V(v.x + v.dx * v.Rl * s + v.sx * lat, v.y + v.Rl * (1 - c) + 0.001, v.z + v.dz * v.Rl * s + v.sz * lat);
        const Nn = V(-s * v.dx, c, -s * v.dz);
        const Bv = V(v.sx, 0, v.sz);
        surf.push([P, Nn]);
        const a = P.clone().addScaledVector(Bv, -w), b = P.clone().addScaledVector(Bv, w);
        geo.v(a.x, a.y, a.z, Nn.x, Nn.y, Nn.z, 0, th); geo.v(b.x, b.y, b.z, Nn.x, Nn.y, Nn.z, 1, th);
        left.push(a.clone().addScaledVector(Nn, 0.022)); right.push(b.clone().addScaledVector(Nn, 0.022));
      }
      for (let i = 0; i < N; i++) { const a = i * 2; geo.quad(a, a + 2, a + 3, a + 1); }
      const track = new THREE.Mesh(geo.build(), M(new THREE.MeshStandardMaterial({ color: night ? '#3a2f9a' : '#d06a2c', roughness: 0.5, metalness: 0.2, side: THREE.DoubleSide })));
      track.castShadow = true; track.receiveShadow = true;
      g.add(track);
      const railM = M(new THREE.MeshStandardMaterial({ color: '#e8e8ee', roughness: 0.25, metalness: 0.8 }));
      for (const line of [left, right]) {
        const tube = new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(line), 220, 0.007, 6, false), railM);
        tube.castShadow = true; g.add(tube);
      }
      // two legs holding the top up
      const top = V(v.x + v.sx * v.wOff * 0.5, v.y + v.Rl * 2, v.z + v.sz * v.wOff * 0.5);
      for (const k of [-1, 1]) {
        const foot = V(top.x + v.sx * k * 0.35 - v.dx * 0.05, 0, top.z + v.sz * k * 0.35 - v.dz * 0.05);
        const len = foot.distanceTo(top);
        const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.016, len, 8), railM);
        leg.position.copy(foot).lerp(top, 0.5); leg.lookAt(top); leg.rotateX(Math.PI / 2); leg.castShadow = true;
        g.add(leg);
      }
      return;
    }
    // a tube: clear with a glowing tint, rings at each end
    const pts = [];
    for (let i = 0; i < r.n; i += 3) pts.push(V(r.C[i * 3], r.C[i * 3 + 1], r.C[i * 3 + 2]));
    pts.push(V(r.C[(r.n - 1) * 3], r.C[(r.n - 1) * 3 + 1], r.C[(r.n - 1) * 3 + 2]));
    const c = r.color || '#35f0ff';
    const tube = new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), Math.max(40, pts.length * 2), 0.036, 14, false), M(new THREE.MeshStandardMaterial({ color: c, emissive: c, emissiveIntensity: night ? 0.5 : 0.2, transparent: true, opacity: 0.32, roughness: 0.1, depthWrite: false, side: THREE.DoubleSide })));
    tube.renderOrder = 6;
    g.add(tube);
    const ringM = M(new THREE.MeshBasicMaterial({ color: c, toneMapped: false }));
    const m = r.mouth;
    const mouth = new THREE.Mesh(new THREE.CircleGeometry(m.r, 28).rotateX(-Math.PI / 2), M(new THREE.MeshBasicMaterial({ color: 0x020204, polygonOffset: true, polygonOffsetFactor: -2 })));
    mouth.position.set(m.x, 0.0015, m.z); mouth.renderOrder = 1; g.add(mouth);
    const ring = new THREE.Mesh(new THREE.TorusGeometry(m.r + 0.006, 0.006, 8, 32).rotateX(Math.PI / 2), ringM);
    ring.position.set(m.x, 0.004, m.z); g.add(ring);
    const e = pts[pts.length - 1], e0 = pts[pts.length - 3] || pts[0];
    const outRing = new THREE.Mesh(new THREE.TorusGeometry(0.04, 0.007, 8, 28), ringM);
    outRing.position.copy(e); outRing.lookAt(e.clone().multiplyScalar(2).sub(e0)); g.add(outRing);
  }

  scenery(W, T, M, g) {
    const r = rnd(W.index * 131 + 7), B = W.bounds;
    const night = T.night;
    const trunkM = M(new THREE.MeshStandardMaterial({ color: '#6b4a2b', roughness: 1 }));
    const leafMs = ['#3f8f3a', '#4fa64a', '#2f7a34'].map((c) => M(new THREE.MeshStandardMaterial({ color: c, roughness: 0.9, flatShading: true })));
    const rockM = M(new THREE.MeshStandardMaterial({ color: '#b5603a', roughness: 1, flatShading: true }));
    const rock2M = M(new THREE.MeshStandardMaterial({ color: '#c97a4a', roughness: 1, flatShading: true }));
    const cactusM = M(new THREE.MeshStandardMaterial({ color: '#4f8a3c', roughness: 0.9 }));
    const towerM = M(new THREE.MeshStandardMaterial({ color: '#ffffff', map: windowTex(), emissive: '#ffffff', emissiveMap: windowTex(), emissiveIntensity: 0.9, roughness: 0.6 }));
    const neonMs = ['#ff2e88', '#35f0ff', '#ffd23f', '#9d6bff'].map((c) => M(new THREE.MeshBasicMaterial({ color: c, toneMapped: false })));
    const add = (o) => { g.add(o); return o; };
    const tree = (x, z, s = 1) => {
      const t = new THREE.Group(); t.position.set(x, 0, z); t.scale.setScalar(s);
      const tr = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.1, 1.2, 7), trunkM); tr.position.y = 0.6; tr.castShadow = true; t.add(tr);
      for (let k = 0; k < 3; k++) { const l = new THREE.Mesh(new THREE.IcosahedronGeometry(0.55 - k * 0.1, 0), leafMs[k % 3]); l.position.set((r() - 0.5) * 0.4, 1.35 + k * 0.32, (r() - 0.5) * 0.4); l.castShadow = true; t.add(l); }
      return add(t);
    };
    const bed = (x, z, len, rot) => {
      const t = new THREE.Group(); t.position.set(x, 0, z); t.rotation.y = rot || 0;
      const soil = new THREE.Mesh(new THREE.BoxGeometry(len, 0.08, 0.34), M(new THREE.MeshStandardMaterial({ color: '#5a3d26', roughness: 1 }))); soil.position.y = 0.04; soil.receiveShadow = true; t.add(soil);
      const edge = new THREE.Mesh(new THREE.BoxGeometry(len + 0.04, 0.06, 0.38), M(new THREE.MeshStandardMaterial({ color: '#d8d0c0', roughness: 0.9 }))); edge.position.y = 0.03; t.add(edge);
      const n = Math.round(len * 14), fg = new THREE.SphereGeometry(0.035, 6, 4);
      const cols = ['#ff5d8f', '#ffd23f', '#ffffff', '#9d6bff', '#ff8a3d'];
      const fm = cols.map((c) => M(new THREE.MeshStandardMaterial({ color: c, roughness: 0.7 })));
      const stemM = leafMs[1];
      for (let i = 0; i < n; i++) {
        const fx = (r() - 0.5) * (len - 0.1), fz = (r() - 0.5) * 0.24, h = 0.1 + r() * 0.08;
        const st = new THREE.Mesh(new THREE.CylinderGeometry(0.006, 0.006, h, 4), stemM); st.position.set(fx, 0.08 + h / 2, fz); t.add(st);
        const f = new THREE.Mesh(fg, fm[Math.floor(r() * fm.length)]); f.position.set(fx, 0.08 + h, fz); t.add(f);
      }
      return add(t);
    };
    const mesa = (x, z, s = 1) => {
      const t = new THREE.Group(); t.position.set(x, 0, z); t.scale.setScalar(s);
      let y = 0;
      for (let k = 0; k < 3; k++) { const h = 0.5 + r() * 0.5, rr = 0.9 - k * 0.18; const m = new THREE.Mesh(new THREE.CylinderGeometry(rr * (0.92 + r() * 0.1), rr, h, 7), k % 2 ? rock2M : rockM); m.position.y = y + h / 2; m.rotation.y = r() * 3; m.castShadow = true; m.receiveShadow = true; t.add(m); y += h; }
      return add(t);
    };
    const cactus = (x, z) => {
      const t = new THREE.Group(); t.position.set(x, 0, z);
      const h = 0.6 + r() * 0.4, body = new THREE.Mesh(new THREE.CapsuleGeometry(0.07, h, 4, 8), cactusM); body.position.y = h / 2 + 0.07; body.castShadow = true; t.add(body);
      for (const s of [-1, 1]) { const a = new THREE.Mesh(new THREE.CapsuleGeometry(0.045, 0.22, 4, 6), cactusM); a.position.set(s * 0.13, h * (0.45 + r() * 0.2), 0); a.castShadow = true; t.add(a); const j = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, 0.1, 6).rotateZ(Math.PI / 2), cactusM); j.position.set(s * 0.08, h * 0.4, 0); t.add(j); }
      return add(t);
    };
    const rock = (x, z, s = 0.3) => { const m = new THREE.Mesh(new THREE.DodecahedronGeometry(s, 0), rockM); m.position.set(x, s * 0.4, z); m.rotation.set(r(), r() * 3, r()); m.castShadow = true; return add(m); };
    const tower = (x, z, s = 1) => {
      const h = (2 + r() * 2) * s, w = 0.8 * s;
      const tex = towerM.map; tex.repeat.set(1, 1);
      const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, w), towerM); m.position.set(x, h / 2, z); add(m);
      const strip = new THREE.Mesh(new THREE.BoxGeometry(w + 0.02, 0.04, w + 0.02), neonMs[Math.floor(r() * 4)]); strip.position.set(x, h, z); add(strip);
      return m;
    };
    const lamp = (x, z) => {
      const t = new THREE.Group(); t.position.set(x, 0, z);
      const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.025, 1.1, 8), M(new THREE.MeshStandardMaterial({ color: '#22203a', metalness: 0.6, roughness: 0.4 }))); pole.position.y = 0.55; t.add(pole);
      const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.07, 14, 10), neonMs[Math.floor(r() * 4)]); bulb.position.y = 1.15; t.add(bulb);
      const halo = new THREE.Sprite(new THREE.SpriteMaterial({ map: dotTex(), color: bulb.material.color, transparent: true, opacity: 0.5, depthWrite: false, blending: THREE.AdditiveBlending })); halo.scale.setScalar(0.5); halo.position.y = 1.15; t.add(halo); this.mats.push(halo.material);
      return add(t);
    };
    const arch = (x, z) => {
      const m = new THREE.Mesh(new THREE.TorusGeometry(0.9, 0.03, 8, 40, Math.PI), neonMs[Math.floor(r() * 4)]);
      m.position.set(x, 0, z); return add(m);
    };
    const bench = (x, z, rot) => {
      const t = new THREE.Group(); t.position.set(x, 0, z); t.rotation.y = rot || 0;
      const wood = M(new THREE.MeshStandardMaterial({ color: '#9b6b3e', roughness: 0.9 }));
      const seat = new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.04, 0.3), wood); seat.position.y = 0.42; seat.castShadow = true; t.add(seat);
      const back = new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.25, 0.04), wood); back.position.set(0, 0.6, -0.14); back.castShadow = true; t.add(back);
      for (const s of [-0.4, 0.4]) { const l = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.42, 0.28), M(new THREE.MeshStandardMaterial({ color: '#2b2b2b' }))); l.position.set(s, 0.21, 0); t.add(l); }
      return add(t);
    };
    for (const d of W.deco) {
      if (d.kind === 'tree') tree(d.x, d.z, 0.9 + r() * 0.3);
      else if (d.kind === 'bed') bed(d.x, d.z, d.len, d.rot);
      else if (d.kind === 'mesa') mesa(d.x, d.z, d.s);
      else if (d.kind === 'cactus') cactus(d.x, d.z);
      else if (d.kind === 'rock') rock(d.x, d.z);
      else if (d.kind === 'tower') tower(d.x, d.z, d.s);
      else if (d.kind === 'lamp') lamp(d.x, d.z);
      else if (d.kind === 'arch') arch(d.x, d.z);
      else if (d.kind === 'bench') bench(d.x, d.z, d.rot);
    }
    // a far horizon all round: woods, mesas or a city
    const cx = (B.minX + B.maxX) / 2, cz = (B.minZ + B.maxZ) / 2;
    for (let i = 0; i < 46; i++) {
      const a = (i / 46) * Math.PI * 2 + r() * 0.1, d = 16 + r() * 14, x = cx + Math.cos(a) * d, z = cz + Math.sin(a) * d;
      if (W.theme === 'garden') tree(x, z, 1.6 + r() * 1.4);
      else if (W.theme === 'canyon') mesa(x, z, 1.8 + r() * 2.6);
      else tower(x, z, 1.4 + r() * 2.2);
    }
    // a low hedge, rocks or a neon fence round the hole
    const pad = 1.3, x0 = B.minX - pad, x1 = B.maxX + pad, z0 = B.minZ - pad, z1 = B.maxZ + pad;
    if (W.theme === 'garden') {
      const hm = leafMs[2];
      for (const [a, b] of [[[x0, z0], [x1, z0]], [[x1, z0], [x1, z1 + 1]], [[x0, z0], [x0, z1 + 1]]]) {
        const l = Math.hypot(b[0] - a[0], b[1] - a[1]);
        const h = new THREE.Mesh(new THREE.BoxGeometry(l, 0.45, 0.35), hm);
        h.position.set((a[0] + b[0]) / 2, 0.22, (a[1] + b[1]) / 2); h.rotation.y = -Math.atan2(b[1] - a[1], b[0] - a[0]); h.castShadow = true; h.receiveShadow = true; add(h);
      }
    } else if (W.theme === 'canyon') {
      for (let i = 0; i < 26; i++) { const t = i / 26, a = t * Math.PI * 2; rock(cx + Math.cos(a) * ((x1 - x0) / 2 + 0.6), cz + Math.sin(a) * ((z1 - z0) / 2 + 0.6), 0.18 + r() * 0.25); }
    } else {
      const fm = neonMs[0];
      for (const [a, b] of [[[x0, z0], [x1, z0]], [[x1, z0], [x1, z1 + 1]], [[x0, z0], [x0, z1 + 1]]]) {
        const l = Math.hypot(b[0] - a[0], b[1] - a[1]);
        const h = new THREE.Mesh(new THREE.BoxGeometry(l, 0.02, 0.02), fm);
        h.position.set((a[0] + b[0]) / 2, 0.3, (a[1] + b[1]) / 2); h.rotation.y = -Math.atan2(b[1] - a[1], b[0] - a[0]); add(h);
      }
    }
  }

  // ---------- each frame ----------
  update(dt, t) {
    this.time += dt;
    if (!this.W) return;
    for (const a of this.anim.movers) {
      if (!a.obj) continue;
      const st = moverState(a.m, t);
      if (a.m.type === 'windmill') a.obj.hub.rotation.z = -st.angle;
      else if (a.m.type === 'slider') a.obj.grp.position.set(st.x, a.obj.y, st.z);
      else if (a.m.type === 'sweeper') a.obj.grp.rotation.y = -st.angle;
    }
    for (const b of this.anim.boosts) b.tex.offset.y = (b.tex.offset.y + dt * 1.6) % 1;
    for (const w of this.anim.water) if (w.map) { w.map.offset.x = (w.map.offset.x + dt * 0.05) % 1; w.map.offset.y = (w.map.offset.y + dt * 0.12) % 1; }
    for (const b of this.anim.bumpers) {
      if (!b) continue;
      b.t = Math.max(0, b.t - dt * 3);
      b.mat.emissiveIntensity = b.base + b.t * 1.4;
      b.grp.scale.setScalar(1 + b.t * 0.08);
    }
    if (this.anim.beam) this.anim.beam.material.opacity = (this.T.night ? 0.5 : 0.34) + Math.sin(this.time * 3) * 0.08;
  }
  flashBumper(i) { const b = this.anim.bumpers[i]; if (b) b.t = 1; }
  // the ball, rolling: it turns as it moves so its stripe shows it spinning
  setBall(x, y, z, on = true, dx = 0, dz = 0, dy = 0) {
    this.ball.visible = on;
    const d = Math.hypot(dx, dz);
    if (d > 1e-6) {
      const ax = V(dz, 0, -dx).normalize();
      this.spin.setFromAxisAngle(ax, d / R);
      this.ball.quaternion.premultiply(this.spin);
    }
    this.ball.position.set(x, y, z);
    this.glow.position.set(x, y, z);
    this.glow.visible = on && this.T && this.T.night;
    const below = this.belowY == null ? y - R : this.belowY;
    this.ballShadow.visible = on && y - R - below < 0.6;
    this.ballShadow.position.set(x, below + 0.002, z);
    this.ballShadow.material.opacity = 0.32 * clamp(1 - (y - R - below) * 2, 0.2, 1);
  }
  // the aiming dots along the predicted roll (pts = [x, y, z, ...]); stop: a ring where it would come to rest
  showAim(pts, stop) {
    if (!pts) { this.dots.count = 0; this.stopRing.visible = false; return; }
    const m = new THREE.Matrix4(), n = Math.min(200, Math.floor(pts.length / 3));
    let k = 0, acc = 0.035;
    for (let i = 1; i < n && k < 200; i++) {
      const ax = pts[(i - 1) * 3], ay = pts[(i - 1) * 3 + 1], az = pts[(i - 1) * 3 + 2], bx = pts[i * 3], by = pts[i * 3 + 1], bz = pts[i * 3 + 2];
      const L = Math.hypot(bx - ax, bz - az);
      let s = acc;
      while (s < L && k < 200) {
        const u = s / L, fade = 1 - (k / 200) * 0.5;
        m.makeScale(fade, 1, fade).setPosition(ax + (bx - ax) * u, ay + (by - ay) * u - R + 0.004, az + (bz - az) * u);
        this.dots.setMatrixAt(k++, m);
        s += 0.05;
      }
      acc = s - L;
    }
    this.dots.count = k;
    this.dots.instanceMatrix.needsUpdate = true;
    if (stop && pts.length >= 3) { const j = pts.length - 3; this.stopRing.position.set(pts[j], pts[j + 1] - R + 0.004, pts[j + 2]); this.stopRing.visible = true; } else this.stopRing.visible = false;
  }
  render() { this.renderer.render(this.scene, this.camera); }
  unload() {
    if (!this.group) return;
    this.scene.remove(this.group);
    this.group.traverse((o) => { if (o.geometry) o.geometry.dispose(); });
    for (const m of this.mats || []) { if (m.map && !Object.values(TEX).includes(m.map)) m.map.dispose(); m.dispose(); }
    this.group = null; this.W = null;
  }
  dispose() { this.unload(); this.ball.geometry.dispose(); this.dots.geometry.dispose(); }
}
