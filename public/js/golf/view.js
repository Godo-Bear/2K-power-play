// The golf course in 3D: terrain built from the hole's own height and surface grids (mown stripes on the fairway, a
// checkered green, raked sand, rough that thickens away from the fairway, rock on steep banks), water with moving
// ripples, instanced trees of the course's style swaying in the wind, the flag streaming downwind, tee markers, a gallery
// round the green, the sky, distant hills or mountains or sea, the ball, its tracer and the aiming marks.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { S, THEMES } from './sim/course.js';
import { R as BALL_R, CUP } from './sim/ball.js';
import { makeNoise, rng, hash32 } from './sim/rng.js';

const col = (h) => new THREE.Color(h);
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

// ---------- Shader helpers ----------
const NOISE_GLSL = `
  float gHash(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
  float gNoise(vec2 p) {
    vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
    float a = gHash(i), b = gHash(i + vec2(1.0, 0.0)), c = gHash(i + vec2(0.0, 1.0)), d = gHash(i + vec2(1.0, 1.0));
    return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
  }`;

// ---------- Terrain ----------
// a grid of x (or z) positions: fine through the green, medium across the hole, coarser and coarser out to the horizon
function axis(min, max, step, fine0, fine1, fineStep, outer) {
  const inner = [];
  let v = min;
  while (v < max - 1e-6) {
    inner.push(v);
    const st = v >= fine0 - 1e-6 && v < fine1 - 1e-6 ? fineStep : step;
    let nv = v + st;
    if (v < fine0 && nv > fine0) nv = fine0;
    v = nv;
  }
  inner.push(max);
  const lo = [], hi = [];
  let d = 0, st = step;
  while (d < outer) { st = Math.min(st * 1.32, 90); d += st; lo.unshift(min - d); hi.push(max + d); }
  return [...lo, ...inner, ...hi];
}

// how steeply the land climbs away from the hole, by course style
const RISE = { parkland: 0.07, heath: 0.06, links: 0.035, desert: 0.11, coastal: 0.05, tropical: 0.05, mountain: 0.32 };
// the land beyond the hole levels off (the far ring of hills carries on from there), so the edge of the ground is never
// a cliff standing against the sky
const OUT_RUN = 520;
const outRise = (dOut) => OUT_RUN * (1 - Math.exp(-dOut / OUT_RUN));
// the height of the ground anywhere: the hole itself, and outside it the land the view draws (the trees out there
// stand on the same ground)
const farBase = (H) => H.height(0, 0) - 10 + OUT_RUN * (RISE[H.theme] || 0.06) * 0.92;
function groundFn(H) {
  if (H._ground) return H._ground;
  const B = H.bounds;
  const rise = RISE[H.theme] || 0.06;
  const tiltCap = H.theme === 'mountain' ? 80 : 40;
  const noise = makeNoise(hash32('outer', H.course.seed, H.n));
  const ringBase = farBase(H);
  // only the sea carries on past the hole (it's drawn out to the horizon); creeks and ponds end at the boundary
  const sea = H.water.find((w) => w.type === 'ocean');
  H._ground = (x, z) => {
    if (x >= B.minX && x <= B.maxX && z >= B.minZ && z <= B.maxZ) return H.height(x, z);
    const f = H.field(x, z);
    const dx = Math.max(B.minX - x, 0, x - B.maxX), dz = Math.max(B.minZ - z, 0, z - B.maxZ);
    const dOut = Math.hypot(dx, dz);
    // the hole's side slope carries on outside it, but only so far: past that the land levels off
    const edge = H.height(clamp(x, B.minX, B.maxX), clamp(z, B.minZ, B.maxZ));
    const tilt = f.h - edge;
    let h = edge + Math.sign(tilt) * tiltCap * (1 - Math.exp(-Math.abs(tilt) / tiltCap));
    // the land beyond rises into a frame of hills (not into the sea)
    if (f.surf !== S.water) {
      const k = Math.min(1, dOut / 60);
      h += outRise(dOut) * rise * k + noise.fbm(x / 260, z / 260, 3) * 26 * rise * 8 * k * Math.exp(-dOut / 900);
      // far out it settles to where the ring of distant hills starts, so the edge of the ground hides behind them
      const fade = clamp((dOut - 750) / 500, 0, 1);
      h += (ringBase - h) * fade * fade * (3 - 2 * fade);
    } else if (sea && sea.side * f.d > 0) h = Math.min(h, sea.level - 2);
    // blend into the edge of the hole so there's no step at the boundary
    if (dOut < 6) h = edge * (1 - dOut / 6) + h * (dOut / 6);
    return h;
  };
  return H._ground;
}
function buildTerrain(H, T, o) {
  const B = H.bounds, G = H.green, gr = Math.max(H.greenR.rx, H.greenR.rz) * 1.25 + 9;
  const step = o.lite ? 2.5 : 1.6;
  const xs = axis(B.minX, B.maxX, step, G.x - gr, G.x + gr, 0.5, 1300);
  const zs = axis(B.minZ, B.maxZ, step, G.z - gr, G.z + gr, 0.5, 1300);
  const nx = xs.length, nz = zs.length;
  const pos = new Float32Array(nx * nz * 3);
  const ground = groundFn(H);
  for (let j = 0; j < nz; j++) {
    const z = zs[j];
    for (let i = 0; i < nx; i++) {
      const x = xs[i];
      const k = (j * nx + i) * 3;
      pos[k] = x; pos[k + 1] = ground(x, z); pos[k + 2] = z;
    }
  }
  const idx = new Uint32Array((nx - 1) * (nz - 1) * 6);
  let q = 0;
  for (let j = 0; j < nz - 1; j++) for (let i = 0; i < nx - 1; i++) {
    const a = j * nx + i, b = a + 1, c = a + nx, d = c + 1;
    idx[q++] = a; idx[q++] = c; idx[q++] = b; idx[q++] = b; idx[q++] = c; idx[q++] = d;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setIndex(new THREE.BufferAttribute(idx, 1));
  geo.computeVertexNormals();
  geo.computeBoundingSphere();
  return geo;
}

// surface grid -> two weight textures (fairway, green, fringe, sand | rough, deep, waste, water), softened a little
function splatTextures(grid, blur) {
  const { nx, nz, s } = grid;
  const W = new Float32Array(nx * nz * 8);
  for (let k = 0; k < nx * nz; k++) {
    const v = s[k] & 15, o = k * 8;
    switch (v) {
      case S.fairway: case S.tee: W[o] = 1; break;
      case S.green: W[o + 1] = 1; break;
      case S.fringe: W[o + 2] = 1; break;
      case S.firstcut: W[o + 2] = 0.45; W[o + 4] = 0.55; break;
      case S.sand: W[o + 3] = 1; break;
      case S.rough: W[o + 4] = 1; break;
      case S.deep: W[o + 5] = 1; break;
      case S.waste: W[o + 6] = 1; break;
      case S.water: W[o + 7] = 1; W[o + 5] = 1; break;
      default: W[o + 4] = 1;
    }
  }
  let src = W;
  for (let pass = 0; pass < blur; pass++) {
    const dst = new Float32Array(src.length);
    for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
      const o = (j * nx + i) * 8;
      for (let c = 0; c < 8; c++) {
        let acc = 0, n = 0;
        for (let dj = -1; dj <= 1; dj++) { const jj = j + dj; if (jj < 0 || jj >= nz) continue; for (let di = -1; di <= 1; di++) { const ii = i + di; if (ii < 0 || ii >= nx) continue; acc += src[(jj * nx + ii) * 8 + c] * (di === 0 && dj === 0 ? 2 : 1); n += di === 0 && dj === 0 ? 2 : 1; } }
        dst[o + c] = acc / n;
      }
    }
    src = dst;
  }
  const a = new Uint8Array(nx * nz * 4), b = new Uint8Array(nx * nz * 4);
  for (let k = 0; k < nx * nz; k++) {
    for (let c = 0; c < 4; c++) { a[k * 4 + c] = Math.round(src[k * 8 + c] * 255); b[k * 4 + c] = Math.round(src[k * 8 + 4 + c] * 255); }
  }
  const mk = (data) => {
    const t = new THREE.DataTexture(data, nx, nz, THREE.RGBAFormat);
    t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter; t.generateMipmaps = true;
    t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
    t.needsUpdate = true;
    return t;
  };
  return [mk(a), mk(b)];
}

function terrainMaterial(H, T, tex, gtex) {
  const C = T.colors;
  const B = H.bounds, gg = H.ggrid, g = H.grid;
  const G = H.green;
  const dirX = Math.sin(H.teeHeading), dirZ = -Math.cos(H.teeHeading);
  const U = {
    tA: { value: tex[0] }, tB: { value: tex[1] }, gA: { value: gtex[0] }, gB: { value: gtex[1] },
    bMain: { value: new THREE.Vector4(g.x0 - 0.5 * g.step, g.z0 - 0.5 * g.step, 1 / (g.nx * g.step), 1 / (g.nz * g.step)) },
    bGreen: { value: new THREE.Vector4(gg.x0 - 0.5 * gg.step, gg.z0 - 0.5 * gg.step, 1 / (gg.nx * gg.step), 1 / (gg.nz * gg.step)) },
    cFair: { value: col(C.fairway) }, cFair2: { value: col(C.fairway2) }, cGreen: { value: col(C.green) }, cGreen2: { value: col(C.green2) },
    cFringe: { value: col(C.fringe) }, cRough: { value: col(C.rough) }, cDeep: { value: col(C.deep) }, cSand: { value: col(C.sand) },
    cWaste: { value: col(C.waste) }, cOut: { value: col(T.outer || C.deep) }, cRock: { value: col(T.rock || '#8a8378') }, cSnow: { value: col('#f2f5f8') },
    stripeDir: { value: new THREE.Vector2(dirX, dirZ) }, greenDir: { value: new THREE.Vector2(Math.sin(G.heading), -Math.cos(G.heading)) }, greenC: { value: new THREE.Vector2(G.x, G.z) },
    snowLine: { value: T.snowLine ?? (H.theme === 'mountain' ? 180 : 9999) }, heather: { value: T.heather ? 1 : 0 },
    // the heather's bloom (a course can have it in full flower), and patches of old snow off the fairways
    cHeather: { value: T.heatherCol ? col(T.heatherCol) : new THREE.Color(0.15, 0.075, 0.13) }, snowy: { value: T.snowy || 0 },
  };
  void B;
  const m = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.92, metalness: 0, envMapIntensity: 0.25 });
  m.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, U);
    sh.vertexShader = sh.vertexShader
      .replace('void main() {', 'varying vec3 vWPos; varying vec3 vWNorm;\nvoid main() {')
      .replace('#include <worldpos_vertex>', '#include <worldpos_vertex>\n  vWPos = (modelMatrix * vec4(transformed, 1.0)).xyz;\n  vWNorm = normalize(mat3(modelMatrix) * objectNormal);');
    sh.fragmentShader = sh.fragmentShader
      .replace('void main() {', `varying vec3 vWPos; varying vec3 vWNorm;
        uniform sampler2D tA, tB, gA, gB; uniform vec4 bMain, bGreen;
        uniform vec3 cFair, cFair2, cGreen, cGreen2, cFringe, cRough, cDeep, cSand, cWaste, cOut, cRock, cSnow, cHeather;
        uniform vec2 stripeDir, greenDir, greenC; uniform float snowLine, heather, snowy;
        float gRough = 0.92;
        ${NOISE_GLSL}
        void main() {`)
      .replace('#include <map_fragment>', `#include <map_fragment>
        {
          vec2 p = vWPos.xz;
          vec2 uv = (p - bMain.xy) * bMain.zw;
          vec4 a = texture2D(tA, uv), b = texture2D(tB, uv);
          vec2 guv = (p - bGreen.xy) * bGreen.zw;
          if (guv.x > 0.01 && guv.y > 0.01 && guv.x < 0.99 && guv.y < 0.99) { a = texture2D(gA, guv); b = texture2D(gB, guv); }
          float inside = step(0.0, uv.x) * step(uv.x, 1.0) * step(0.0, uv.y) * step(uv.y, 1.0);
          float n1 = gNoise(p * 0.11), n2 = gNoise(p * 0.9), n3 = gNoise(p * 5.3), n4 = gNoise(p * 0.035);
          float stripe = step(0.5, fract(dot(p, stripeDir) / 10.0 + 0.25));
          vec3 fair = mix(cFair, cFair2, stripe) * (0.93 + 0.08 * n1 + 0.04 * n2);
          vec2 gl = vec2(dot(p - greenC, greenDir), dot(p - greenC, vec2(-greenDir.y, greenDir.x)));
          float chk = mod(floor(gl.x / 3.0) + floor(gl.y / 3.0), 2.0);
          vec3 grn = mix(cGreen, cGreen2, chk) * (0.97 + 0.04 * n2);
          vec3 frg = cFringe * (0.94 + 0.07 * n2);
          vec3 snd = cSand * (0.9 + 0.07 * n3 + 0.05 * n1);
          vec3 rgh = cRough * (0.8 + 0.22 * n1 + 0.12 * n3);
          vec3 dp = cDeep * (0.74 + 0.3 * n1 + 0.16 * n3);
          // heather: dark olive-brown scrub with patches of muted purple bloom
          if (heather > 0.5) dp = mix(dp, cHeather * (0.85 + 0.3 * n3), 0.6 * smoothstep(0.4, 0.75, n2));
          vec3 wst = cWaste * (0.82 + 0.16 * n3 + 0.1 * n1);
          float ws = a.r + a.g + a.b + a.a + b.r + b.g + b.b + 1e-4;
          vec3 c = (fair * a.r + grn * a.g + frg * a.b + snd * a.a + rgh * b.r + dp * b.g + wst * b.b) / ws;
          gRough = (0.86 * a.r + 0.7 * a.g + 0.8 * a.b + 0.98 * a.a + 0.95 * b.r + 0.97 * b.g + 0.95 * b.b) / ws;
          c *= 1.0 - 0.3 * b.a;                                         // dark wet bank by the water
          vec3 outer = mix(cDeep, cOut, 0.35 + 0.5 * n4) * (0.78 + 0.22 * n1 + 0.1 * n3);
          if (heather > 0.5) outer = mix(outer, cHeather * (0.85 + 0.3 * n2), 0.5 * smoothstep(0.45, 0.8, n1));
          c = mix(outer, c, inside);
          // old snow lying in the deep rough and the land beyond, never on the fairways, greens or bunkers
          if (snowy > 0.0) {
            float lie = (b.g / ws) * inside + (1.0 - inside);
            float sp = smoothstep(0.52, 0.6, n4 * 0.55 + n1 * 0.4 + n2 * 0.05) * snowy * lie * smoothstep(0.5, 0.78, vWNorm.y);
            c = mix(c, cSnow * (0.93 + 0.07 * n2), sp);
          }
          float steep = smoothstep(0.84, 0.6, vWNorm.y) * (1.0 - a.g) * (1.0 - a.a) * (1.0 - a.r);
          c = mix(c, cRock * (0.75 + 0.35 * n2), steep);
          c = mix(c, cSnow, smoothstep(snowLine, snowLine + 60.0, vWPos.y + 30.0 * n1) * smoothstep(0.45, 0.7, vWNorm.y));
          diffuseColor.rgb = c;
        }`)
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\n  roughnessFactor = gRough;');
  };
  m.customProgramCacheKey = () => 'golf-terrain';
  return m;
}

// ---------- Water ----------
function waterMaterial(T, ocean) {
  const U = { uTime: { value: 0 } };
  const m = new THREE.MeshStandardMaterial({ color: col(T.colors.water).multiplyScalar(ocean ? 0.7 : 0.62), roughness: 0.06, metalness: 0.1, transparent: true, opacity: 0.93, envMapIntensity: 1.1 });
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uTime = U.uTime;
    sh.vertexShader = sh.vertexShader.replace('void main() {', 'varying vec3 vWP;\nvoid main() {').replace('#include <worldpos_vertex>', '#include <worldpos_vertex>\n  vWP = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    sh.fragmentShader = sh.fragmentShader
      .replace('void main() {', `varying vec3 vWP; uniform float uTime;\n${NOISE_GLSL}\nvoid main() {`)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
        {
          vec2 p = vWP.xz;
          float e = 0.35;
          float h0 = gNoise(p * 0.5 + uTime * vec2(0.18, 0.07)) + 0.5 * gNoise(p * 1.7 - uTime * vec2(0.1, 0.24));
          float hx = gNoise((p + vec2(e, 0.0)) * 0.5 + uTime * vec2(0.18, 0.07)) + 0.5 * gNoise((p + vec2(e, 0.0)) * 1.7 - uTime * vec2(0.1, 0.24));
          float hz = gNoise((p + vec2(0.0, e)) * 0.5 + uTime * vec2(0.18, 0.07)) + 0.5 * gNoise((p + vec2(0.0, e)) * 1.7 - uTime * vec2(0.1, 0.24));
          vec3 wn = normalize(vec3((h0 - hx) * 0.55, 1.0, (h0 - hz) * 0.55));
          normal = normalize((viewMatrix * vec4(wn, 0.0)).xyz);
        }`);
  };
  m.customProgramCacheKey = () => 'golf-water';
  m.userData.U = U;
  return m;
}
function buildWater(H, T) {
  const g = H.grid;
  const step = 2, pts = [], idx = [];
  const map = new Map();
  const vert = (x, z, y) => {
    const key = x * 100003 + z;
    if (map.has(key)) return map.get(key);
    const k = pts.length / 3;
    pts.push(x, y, z);
    map.set(key, k);
    return k;
  };
  // every 2 m cell that holds (or touches) a pond, lake or creek
  const isW = (x, z) => (H.surfFast(x, z) & 15) === S.water;
  for (let z = g.z0; z < g.z0 + (g.nz - 1) * g.step - step; z += step) {
    for (let x = g.x0; x < g.x0 + (g.nx - 1) * g.step - step; x += step) {
      let any = false;
      for (let dz = -2; dz <= step + 2 && !any; dz += 2) for (let dx = -2; dx <= step + 2 && !any; dx += 2) if (isW(x + dx, z + dz)) any = true;
      if (!any) continue;
      // each corner at the water's own level there (a creek falls along its length)
      const lv = (px, pz) => vert(px, pz, H.waterLevel(px, pz));
      const a = lv(x, z), b = lv(x + step, z), c = lv(x, z + step), d = lv(x + step, z + step);
      idx.push(a, c, b, b, c, d);
    }
  }
  if (!idx.length) return null;
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  const m = new THREE.Mesh(geo, waterMaterial(T, false));
  m.receiveShadow = true;
  m.renderOrder = 1;
  return m;
}

// ---------- Trees ----------
function paint(geo, c) {
  const n = geo.attributes.position.count, a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return geo;
}
function prep(geo) { const g = geo.index ? geo.toNonIndexed() : geo; for (const k of Object.keys(g.attributes)) if (k !== 'position' && k !== 'normal') g.deleteAttribute(k); return g; }
const TREE_BUILT = new Map();
// each tree type: one merged geometry, 1 m tall foliage colours as vertex colours (tinted per tree), trunk in bark colour
// season 'autumn': the leafy trees turn orange, red and gold; 'spring': they flower pink and white among fresh green
// (the pines and firs stay green either way)
const SEASON = {
  autumn: ['#c8541e', '#e07a1f', '#e9a227', '#b8321f', '#d9b23a', '#a8461c', '#e8c23c'],
  spring: ['#f2a7c3', '#fbe9f0', '#e889ad', '#7fb04a', '#f6c4d6', '#8cbf55', '#ffffff'],
};
function treeGeometry(type, season = null) {
  const key = season ? `${type}:${season}` : type;
  if (TREE_BUILT.has(key)) return TREE_BUILT.get(key);
  const parts = [];
  const bark = col('#5b4636'), barkLight = col('#e8e4dc');
  const pal = SEASON[season] && (type === 'oak' || type === 'broadleaf' || type === 'birch') ? SEASON[season] : null;
  const ar = rng(hash32(season || 'leaf', type));
  const leaf = (h) => (pal ? col(pal[Math.floor(ar() * pal.length)]) : col(h));
  const add = (g, c, x = 0, y = 0, z = 0, sx = 1, sy = 1, sz = 1, ry = 0) => { g.scale(sx, sy, sz); g.rotateY(ry); g.translate(x, y, z); parts.push(paint(prep(g), c)); };
  const rr = rng(hash32('tree', type));
  switch (type) {
    case 'oak': case 'broadleaf': {
      add(new THREE.CylinderGeometry(0.28, 0.42, 6.5, 7), bark, 0, 3.25, 0);
      for (let i = 0; i < 7; i++) {
        const a = i / 7 * Math.PI * 2, r = i === 0 ? 0 : 2.2 + rr() * 0.8;
        add(new THREE.IcosahedronGeometry(2.6 + rr() * 0.9, 1), leaf(i % 2 ? '#3e6b2a' : '#4a7a31'), Math.cos(a) * r, 8 + rr() * 2.2 - (i ? 0.6 : -0.8), Math.sin(a) * r, 1, 0.85, 1);
      }
      break;
    }
    case 'pine': {
      add(new THREE.CylinderGeometry(0.18, 0.32, 13, 6), bark, 0, 6.5, 0);
      for (let i = 0; i < 4; i++) add(new THREE.ConeGeometry(3.2 - i * 0.6, 3.6, 8), leaf(i % 2 ? '#2f5530' : '#365f35'), 0, 8 + i * 2.2, 0);
      add(new THREE.IcosahedronGeometry(1.6, 0), leaf('#2f5530'), 0, 15.6, 0, 1, 1.2, 1);
      break;
    }
    case 'fir': {
      add(new THREE.CylinderGeometry(0.2, 0.34, 4, 6), bark, 0, 2, 0);
      for (let i = 0; i < 6; i++) add(new THREE.ConeGeometry(3.4 - i * 0.5, 3.6, 9), leaf(i % 2 ? '#24472c' : '#2b5233'), 0, 3.4 + i * 2.35, 0);
      break;
    }
    case 'birch': {
      add(new THREE.CylinderGeometry(0.14, 0.22, 9, 6), barkLight, 0, 4.5, 0);
      for (let i = 0; i < 4; i++) add(new THREE.IcosahedronGeometry(1.6 + rr() * 0.6, 1), leaf(i % 2 ? '#6c9a3c' : '#7aa846'), (rr() - 0.5) * 2, 7.6 + i * 0.9, (rr() - 0.5) * 2, 1, 1.15, 1);
      break;
    }
    case 'cypress': {
      add(new THREE.CylinderGeometry(0.3, 0.5, 6, 7), bark, 0.4, 3, 0, 1, 1, 1);
      for (let i = 0; i < 5; i++) { const a = i / 5 * Math.PI * 2; add(new THREE.IcosahedronGeometry(2.4, 1), leaf(i % 2 ? '#2e4f2d' : '#345a32'), Math.cos(a) * 2.6, 8 + rr() * 1.2, Math.sin(a) * 2.6, 1.2, 0.5, 1.2); }
      add(new THREE.IcosahedronGeometry(2.8, 1), leaf('#345a32'), 0, 9, 0, 1.3, 0.45, 1.3);
      break;
    }
    case 'palm': {
      // a curving trunk and a crown of drooping fronds
      for (let i = 0; i < 6; i++) add(new THREE.CylinderGeometry(0.2, 0.24, 2, 6), col(i % 2 ? '#8a7356' : '#7b6549'), Math.sin(i / 6) * 0.9, 1 + i * 1.9, 0, 1, 1, 1);
      for (let i = 0; i < 9; i++) {
        const a = i / 9 * Math.PI * 2;
        const f = new THREE.ConeGeometry(0.45, 4.2, 4, 1);
        f.rotateZ(Math.PI / 2 + 0.5); f.translate(2, -0.5, 0); f.scale(1, 1, 0.35);
        add(f, leaf(i % 2 ? '#3f7a2e' : '#4b8a34'), Math.sin(1) * 0.9, 11.4, 0, 1, 1, 1, a);
      }
      break;
    }
    case 'cactus': {
      const g = '#4f7a3c';
      add(new THREE.CapsuleGeometry(0.3, 3.4, 4, 8), col(g), 0, 2, 0);
      add(new THREE.CapsuleGeometry(0.2, 0.9, 4, 6), col(g), 0.55, 2.0, 0, 1, 1, 1);
      add(new THREE.CapsuleGeometry(0.2, 1.3, 4, 6), col(g), 0.75, 2.8, 0);
      add(new THREE.CapsuleGeometry(0.18, 0.8, 4, 6), col(g), -0.5, 2.5, 0);
      add(new THREE.CapsuleGeometry(0.18, 1.1, 4, 6), col(g), -0.68, 3.1, 0);
      break;
    }
    case 'gorse': default: {
      for (let i = 0; i < 4; i++) add(new THREE.IcosahedronGeometry(0.9 + rr() * 0.4, 1), col(i === 3 ? '#a8902a' : i % 2 ? '#4f5a26' : '#5a6630'), (rr() - 0.5) * 1.2, 0.7 + rr() * 0.3, (rr() - 0.5) * 1.2, 1, 0.75, 1);
      break;
    }
  }
  const geo = mergeGeometries(parts, false);
  geo.computeBoundingBox();
  const bb = geo.boundingBox;
  const out = { geo, h: bb.max.y, r: Math.max(bb.max.x - bb.min.x, bb.max.z - bb.min.z) / 2 };
  TREE_BUILT.set(type, out);
  return out;
}
let treeMat = null;
function treeMaterial() {
  if (treeMat) return treeMat;
  const U = { uTime: { value: 0 }, uWind: { value: new THREE.Vector2(1, 0) } };
  treeMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.88, metalness: 0, envMapIntensity: 0.3 });
  treeMat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, U);
    sh.vertexShader = sh.vertexShader
      .replace('void main() {', 'uniform float uTime; uniform vec2 uWind;\nvoid main() {')
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        {
          float hk = max(0.0, position.y - 3.0) / 12.0;
          float ph = instanceMatrix[3].x * 0.21 + instanceMatrix[3].z * 0.17;
          float sway = (sin(uTime * 1.3 + ph) * 0.6 + sin(uTime * 2.7 + ph * 1.7) * 0.25) * hk * hk;
          transformed.xz += uWind * sway * 0.35;
        }`);
  };
  treeMat.customProgramCacheKey = () => 'golf-trees';
  treeMat.userData.U = U;
  return treeMat;
}
const FOLIAGE = {
  parkland: ['#ffffff', '#e8f2d0', '#d0e0b8', '#f4f0c8'], links: ['#ffffff', '#e2e6c4'], desert: ['#ffffff', '#e6ecd0', '#f2f0d2'],
  coastal: ['#ffffff', '#dfe8cc', '#cbd8b8'], mountain: ['#ffffff', '#dce8d4', '#c8d8c0'], tropical: ['#ffffff', '#e8f6d0', '#d6ecc0'], heath: ['#ffffff', '#e8ecc8', '#f2e6c0'],
};
function buildTrees(H, T, lite) {
  const byType = new Map();
  for (const t of H.trees) { if (!byType.has(t.type)) byType.set(t.type, []); byType.get(t.type).push(t); }
  // a wood beyond the out-of-bounds line, for depth
  const extra = [];
  if (T.trees.length && T.treeDensity > 0.2) {
    const r = rng(hash32('farwood', H.course.seed, H.n));
    const B = H.bounds;
    const n = lite ? 160 : 340;
    for (let i = 0; i < n; i++) {
      const s = r.range(-40, H.length + 80), side = r.sign();
      const lat = side * r.range(H.oobHalf(s) + 30, H.oobHalf(s) + 260);
      const p = H.pointAt(s, lat);
      if (p.x < B.minX - 200 || p.x > B.maxX + 200 || p.z < B.minZ - 200 || p.z > B.maxZ + 200) continue;
      const f = H.field(p.x, p.z);
      if (f.surf === S.water) continue;
      const type = r.pick(T.trees);
      extra.push({ type, x: p.x, z: p.z, y: groundFn(H)(p.x, p.z), h: 0, r: 0, rot: r() * 6.28, tint: r(), far: true });
    }
    for (const t of extra) { if (!byType.has(t.type)) byType.set(t.type, []); byType.get(t.type).push(t); }
  }
  const group = new THREE.Group();
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), sc = new THREE.Vector3(), p = new THREE.Vector3(), c = new THREE.Color();
  const tints = (T.foliage || FOLIAGE[H.theme] || FOLIAGE.parkland).map(col);
  for (const [type, list] of byType) {
    const tg = treeGeometry(type, T.season);
    const mesh = new THREE.InstancedMesh(tg.geo, treeMaterial(), list.length);
    list.forEach((t, i) => {
      const hs = t.h ? t.h / tg.h : 0.85 + t.tint * 0.4;
      const rs = t.r ? t.r / Math.max(0.5, tg.r) : hs;
      q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), t.rot);
      // trees beyond the boundary sit on the outer land: ask the height there
      p.set(t.x, t.far ? t.y : t.y, t.z);
      sc.set(rs * 0.9 + hs * 0.1, hs, rs * 0.9 + hs * 0.1);
      m.compose(p, q, sc);
      mesh.setMatrixAt(i, m);
      c.copy(tints[Math.floor(t.tint * tints.length) % tints.length]);
      mesh.setColorAt(i, c);
    });
    mesh.castShadow = true;
    mesh.receiveShadow = false;
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    group.add(mesh);
  }
  return group;
}

// ---------- Sky and the land far away ----------
function skyDome(T) {
  const U = { cTop: { value: col(T.sky[0]) }, cHor: { value: col(T.sky[1]) }, sunDir: { value: new THREE.Vector3(0.4, 0.55, -0.6).normalize() }, uTime: { value: 0 }, uCloud: { value: T.clouds || 0 }, uSun: { value: col(T.sunColor || '#fff0d0') } };
  const m = new THREE.ShaderMaterial({
    uniforms: U, side: THREE.BackSide, depthWrite: false, fog: false,
    vertexShader: 'varying vec3 vD; void main() { vD = normalize(position); vec4 p = modelViewMatrix * vec4(position, 1.0); gl_Position = projectionMatrix * p; gl_Position.z = gl_Position.w * 0.99999; }',
    fragmentShader: `varying vec3 vD; uniform vec3 cTop, cHor, sunDir, uSun; uniform float uTime, uCloud;
      ${NOISE_GLSL}
      void main() {
        float y = max(vD.y, 0.0);
        vec3 c = mix(cHor, cTop, pow(y, 0.55));
        float s = max(dot(normalize(vD), sunDir), 0.0);
        c += uSun * (pow(s, 600.0) * 2.0 + pow(s, 12.0) * 0.18) * (1.0 - uCloud * 0.85);
        // soft clouds drifting overhead
        vec2 cp = vD.xz / (vD.y + 0.12) * 1.6 + vec2(uTime * 0.004, uTime * 0.0015);
        float cl = gNoise(cp) * 0.6 + gNoise(cp * 2.3) * 0.3 + gNoise(cp * 5.1) * 0.1;
        // more cloud, and greyer, on a stormy or misty day
        cl = smoothstep(0.52 - uCloud * 0.42, 0.85 - uCloud * 0.2, cl) * smoothstep(0.02, 0.25, vD.y);
        vec3 cc = mix(vec3(1.0) * (0.92 + 0.08 * s), vec3(0.6, 0.63, 0.67), uCloud);
        c = mix(c, cc, cl * (0.85 + 0.12 * uCloud));
        if (vD.y < 0.0) c = cHor;
        gl_FragColor = vec4(c, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(5000, 32, 16), m);
  mesh.frustumCulled = false;
  mesh.renderOrder = -10;
  mesh.userData.U = U;
  return mesh;
}
// a ring of hills (or mountains, or mesas) far out, fading into the haze
function farLand(H, T) {
  const r = makeNoise(hash32('far', H.course.seed));
  const kind = H.theme;
  const amp = T.farAmp || { mountain: 520, desert: 160, parkland: 90, heath: 70, links: 40, coastal: 120, tropical: 140 }[kind] || 90;
  const segA = 160, segR = 7;
  const pos = [], cols = [], idx = [];
  const cx = (H.bounds.minX + H.bounds.maxX) / 2, cz = (H.bounds.minZ + H.bounds.maxZ) / 2;
  // the ring starts as high as the land around the hole has climbed by then
  const base = farBase(H);
  const low = col(T.hillsFar), high = col(kind === 'mountain' ? '#e8edf2' : kind === 'desert' ? '#c98d5e' : T.hillsFar).lerp(col('#ffffff'), kind === 'mountain' ? 0 : 0.15);
  for (let j = 0; j < segR; j++) {
    const rad = 1700 + j * 420;
    for (let i = 0; i <= segA; i++) {
      const a = i / segA * Math.PI * 2;
      const x = cx + Math.cos(a) * rad, z = cz + Math.sin(a) * rad;
      let hgt = (r.fbm(Math.cos(a) * 3 + j * 0.2, Math.sin(a) * 3, 4) * 0.5 + 0.5) * amp * (0.35 + j / segR);
      if (kind === 'desert') hgt = Math.round(hgt / 60) * 60 * 0.8 + hgt * 0.2;                   // flat-topped mesas
      if (j === 0) hgt *= 0.25;
      pos.push(x, base + hgt, z);
      const k = clamp(hgt / (amp * 0.9), 0, 1);
      const c = low.clone().lerp(high, kind === 'mountain' ? (k > 0.55 ? 1 : k * 0.6) : k * 0.5);
      cols.push(c.r, c.g, c.b);
    }
  }
  for (let j = 0; j < segR - 1; j++) for (let i = 0; i < segA; i++) {
    const a = j * (segA + 1) + i, b = a + 1, c = a + segA + 1, d = c + 1;
    idx.push(a, b, c, b, d, c);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(cols, 3));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  const mesh = new THREE.Mesh(geo, new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide }));
  return mesh;
}

// ---------- Flag, cup, tee markers ----------
function makeFlag(color) {
  const g = new THREE.Group();
  const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.0125, 0.0125, 2.13, 8), new THREE.MeshStandardMaterial({ color: 0xf4f4f4, roughness: 0.4 }));
  pole.position.y = 2.13 / 2 - 0.05;
  pole.castShadow = true;
  const U = { uTime: { value: 0 }, uWind: { value: 4 } };
  const fm = new THREE.MeshStandardMaterial({ color: col(color), roughness: 0.8, side: THREE.DoubleSide });
  fm.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, U);
    sh.vertexShader = sh.vertexShader.replace('void main() {', 'uniform float uTime, uWind;\nvoid main() {').replace('#include <begin_vertex>', `#include <begin_vertex>
      float k = position.x / 0.55;
      transformed.z += sin(position.x * 9.0 - uTime * (4.0 + uWind)) * 0.06 * k * (0.4 + uWind * 0.08);
      transformed.y -= k * k * 0.12 * max(0.0, 1.0 - uWind * 0.12);`);
  };
  const flagGeo = new THREE.PlaneGeometry(0.55, 0.38, 12, 4).translate(0.275, 0, 0);
  const flag = new THREE.Mesh(flagGeo, fm);
  flag.position.y = 2.13 - 0.05 - 0.2;
  flag.castShadow = true;
  const cloth = new THREE.Group();
  cloth.add(flag);
  g.add(pole, cloth);
  // the cup: a dark hole with its white liner
  const cup = new THREE.Mesh(new THREE.CircleGeometry(CUP, 24).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0x0b0d0a, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 }));
  cup.position.y = 0.004;
  const liner = new THREE.Mesh(new THREE.RingGeometry(CUP - 0.006, CUP, 24).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0xe8e8e8, polygonOffset: true, polygonOffsetFactor: -5, polygonOffsetUnits: -5 }));
  liner.position.y = 0.005;
  g.add(cup, liner);
  g.userData = { cloth, U, pole };
  return g;
}

// ---------- The gallery ----------
function buildGallery(H, T, count, pin) {
  if (!count) return null;
  const r = rng(hash32('gallery', H.course.seed, H.n));
  // a simple person: shirt (torso and arms), skin (head, neck, hands), trousers (two legs) and shoes
  const torso = new THREE.CapsuleGeometry(0.17, 0.42, 3, 10).scale(1, 1, 0.68).translate(0, 1.2, 0);
  const armL = new THREE.CapsuleGeometry(0.052, 0.5, 2, 6).rotateZ(0.08).translate(0.23, 1.15, 0.01);
  const armR = new THREE.CapsuleGeometry(0.052, 0.5, 2, 6).rotateZ(-0.08).translate(-0.23, 1.15, 0.01);
  const head = new THREE.SphereGeometry(0.105, 12, 8).scale(0.92, 1.08, 1).translate(0, 1.66, 0.01);
  const neck = new THREE.CylinderGeometry(0.05, 0.055, 0.1, 6).translate(0, 1.53, 0);
  const handL = new THREE.SphereGeometry(0.045, 6, 4).translate(0.255, 0.86, 0.02);
  const handR = new THREE.SphereGeometry(0.045, 6, 4).translate(-0.255, 0.86, 0.02);
  const legL = new THREE.CylinderGeometry(0.075, 0.06, 0.84, 7).translate(0.09, 0.47, 0);
  const legR = new THREE.CylinderGeometry(0.075, 0.06, 0.84, 7).translate(-0.09, 0.47, 0);
  const shoeL = new THREE.BoxGeometry(0.09, 0.06, 0.24).translate(0.09, 0.03, 0.04);
  const shoeR = new THREE.BoxGeometry(0.09, 0.06, 0.24).translate(-0.09, 0.03, 0.04);
  const g1 = mergeGeometries([prep(torso), prep(armL), prep(armR)], false);
  const g2 = mergeGeometries([prep(head), prep(neck), prep(handL), prep(handR)], false);
  const g3 = mergeGeometries([prep(legL), prep(legR), prep(shoeL), prep(shoeR)], false);
  const spots = [];
  const G = H.green;
  // nobody inside a tree, in a bunker's lip, on a steep bank, or standing in someone else
  const nn = {};
  const clearSpot = (x, z) => {
    for (const i of H.treesNear(x, z)) { const t = H.trees[i]; if (Math.hypot(t.x - x, t.z - z) < Math.max(1.2, t.tr + 0.9) + (t.type === 'gorse' ? t.r : 0)) return false; }
    H.normal(x, z, nn);
    if (nn.y < 0.9) return false;
    for (const s of spots) if ((s.x - x) ** 2 + (s.z - z) ** 2 < 0.55 * 0.55) return false;
    if (H.isWater && H.isWater(x, z)) return false;
    return true;
  };
  // round the back and sides of the green, behind the ropes; and either side of the tee
  for (let i = 0; i < count; i++) {
    const a = r.range(-1.95, 1.95) + Math.PI;          // round the sides and back (0 = toward the tee): none on the approach
    const ux = Math.sin(a), vz = -Math.cos(a);
    const edge = 1 / Math.hypot(ux / H.greenR.rx, vz / H.greenR.rz);
    const dist = edge + r.range(10, 17);
    const gc = Math.cos(G.heading), gs = Math.sin(G.heading);
    const uu = ux * dist, vv = vz * dist;
    const x = G.x + uu * gc + vv * gs + r.range(-1, 1), z = G.z + uu * gs - vv * gc + r.range(-1, 1);
    const f = H.field(x, z);
    if (f.surf === S.water || f.surf === S.sand || f.surf === S.green || f.surf === S.fringe || f.surf === S.fairway || f.oob) continue;
    if (!clearSpot(x, z)) continue;
    spots.push({ x, z, y: groundFn(H)(x, z), face: Math.atan2(pin.x - x, pin.z - z) });
  }
  for (let i = 0; i < count * 0.3; i++) {
    const side = r.sign(), s = r.range(-12, 6), lat = side * r.range(9, 14);
    const p = H.pointAt(s, lat), f = H.field(p.x, p.z);
    if (f.surf === S.water || f.surf === S.sand || f.surf === S.tee || f.surf === S.fairway || f.oob || !clearSpot(p.x, p.z)) continue;
    spots.push({ x: p.x, z: p.z, y: groundFn(H)(p.x, p.z), face: Math.atan2(-p.x, -p.z) });
  }
  const shirts = ['#e94b3c', '#2d6fd6', '#f4f4f4', '#f2c230', '#3aa864', '#1d2a44', '#e87ab0', '#7a4bd0', '#f08a24', '#9bc4e8', '#c8c8c8', '#2c2c2c'].map(col);
  const skins = ['#f1c9a5', '#d9a77e', '#b07650', '#7c4a2e', '#4a2c1d'].map(col);
  const pants = ['#2b2f38', '#d8cfb8', '#3a4a66', '#1c1c1c', '#7a6a55'].map(col);
  const mat = new THREE.MeshStandardMaterial({ roughness: 0.9 });
  const mk = (geo, list) => { const m = new THREE.InstancedMesh(geo, mat, spots.length); m.castShadow = false; return m; };
  const mb = mk(g1), mh = mk(g2), ml = mk(g3);
  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), sc = new THREE.Vector3(), p = new THREE.Vector3();
  spots.forEach((s, i) => {
    const k = r.range(0.92, 1.08);
    q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), s.face + r.range(-0.4, 0.4));
    p.set(s.x, s.y, s.z); sc.set(k, k * r.range(0.95, 1.06), k);
    m4.compose(p, q, sc);
    mb.setMatrixAt(i, m4); mh.setMatrixAt(i, m4); ml.setMatrixAt(i, m4);
    mb.setColorAt(i, r.pick(shirts)); mh.setColorAt(i, r.pick(skins)); ml.setColorAt(i, r.pick(pants));
  });
  const g = new THREE.Group();
  g.add(mb, mh, ml);
  return g;
}

// a tube along a curve whose radius grows with the distance from where it starts: from behind the golfer it reads as a
// line of even width all the way out, not a fat pole in front of the lens
// a tube with u running along it (for a dashed look), getting wider away from the start so it reads from far off:
// width [near, far] in metres, reached by the end of the curve
function ribbonTube(curve, segs, radial, start, width, L) {
  const frames = curve.computeFrenetFrames(segs, false);
  const pos = [], uv = [], idx = [];
  const p = new THREE.Vector3(), n = new THREE.Vector3();
  for (let i = 0; i <= segs; i++) {
    curve.getPointAt(i / segs, p);
    const rad = width[0] + (width[1] - width[0]) * Math.min(1, p.distanceTo(start) / Math.max(1, L * 0.8));
    for (let j = 0; j < radial; j++) {
      const a = j / radial * Math.PI * 2;
      n.copy(frames.normals[i]).multiplyScalar(Math.cos(a)).addScaledVector(frames.binormals[i], Math.sin(a));
      pos.push(p.x + n.x * rad, p.y + n.y * rad, p.z + n.z * rad);
      uv.push(i / segs, j / radial);
    }
  }
  for (let i = 0; i < segs; i++) for (let j = 0; j < radial; j++) {
    const a = i * radial + j, b = i * radial + (j + 1) % radial, c = a + radial, d = b + radial;
    idx.push(a, c, b, b, c, d);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  return g;
}
function taperedTube(curve, segs, radial, start) {
  const frames = curve.computeFrenetFrames(segs, false);
  const pos = [], idx = [];
  const p = new THREE.Vector3(), n = new THREE.Vector3();
  for (let i = 0; i <= segs; i++) {
    curve.getPointAt(i / segs, p);
    const rad = clamp(p.distanceTo(start) * 0.0028, 0.006, 0.16);
    for (let j = 0; j < radial; j++) {
      const a = j / radial * Math.PI * 2;
      n.copy(frames.normals[i]).multiplyScalar(Math.cos(a)).addScaledVector(frames.binormals[i], Math.sin(a));
      pos.push(p.x + n.x * rad, p.y + n.y * rad, p.z + n.z * rad);
    }
  }
  for (let i = 0; i < segs; i++) for (let j = 0; j < radial; j++) {
    const a = i * radial + j, b = i * radial + (j + 1) % radial, c = a + radial, d = b + radial;
    idx.push(a, c, b, b, c, d);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  return g;
}

// ---------- The view ----------
export class GolfView {
  // o: { renderer, envTex, lite, shadows }
  constructor(o) {
    this.o = o;
    this.renderer = o.renderer;
    this.scene = new THREE.Scene();
    this.scene.environment = o.envTex || null;
    this.scene.environmentIntensity = 0.5;
    this.camera = new THREE.PerspectiveCamera(50, 1, 0.08, 9000);
    this.time = 0;
    // light: a sun with shadows that follow the action, and the sky's fill
    this.hemi = new THREE.HemisphereLight(0xcfe3ff, 0x4a5a2a, 0.75);
    this.sun = new THREE.DirectionalLight(0xfff1dc, 2.6);
    this.sun.castShadow = o.shadows !== false;
    const ss = o.lite ? 1024 : 2048;
    this.sun.shadow.mapSize.set(ss, ss);
    const sc = this.sun.shadow.camera;
    sc.left = -45; sc.right = 45; sc.top = 45; sc.bottom = -45; sc.near = 10; sc.far = 600;
    this.sun.shadow.bias = -0.0004;
    this.sun.shadow.normalBias = 0.04;
    this.sunDir = new THREE.Vector3(0.45, 0.62, -0.55).normalize();
    this.scene.add(this.hemi, this.sun, this.sun.target);
    // the ball
    this.ball = new THREE.Mesh(new THREE.SphereGeometry(BALL_R, 20, 14), new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.35, emissive: 0x222222 }));
    this.ball.castShadow = true;
    this.scene.add(this.ball);
    // a soft glow round the ball in flight, so it can be followed against the sky and the trees (it keeps about the same
    // size on screen however far away the ball is)
    const gcv = document.createElement('canvas'); gcv.width = gcv.height = 64;
    const gg = gcv.getContext('2d'), grd = gg.createRadialGradient(32, 32, 0, 32, 32, 32);
    grd.addColorStop(0, 'rgba(255,255,255,0.95)'); grd.addColorStop(0.22, 'rgba(255,255,255,0.75)'); grd.addColorStop(0.5, 'rgba(255,246,200,0.22)'); grd.addColorStop(1, 'rgba(255,246,200,0)');
    gg.fillStyle = grd; gg.fillRect(0, 0, 64, 64);
    const gtex = new THREE.CanvasTexture(gcv);
    this.ballGlow = new THREE.Sprite(new THREE.SpriteMaterial({ map: gtex, transparent: true, depthWrite: false, depthTest: true, toneMapped: false }));
    this.ballGlow.renderOrder = 5;
    this.ballGlow.visible = false;
    this.glowOn = false;
    this.scene.add(this.ballGlow);
    // and a little marker over the ball when it is a long way off, so it can always be found
    const mcv = document.createElement('canvas'); mcv.width = mcv.height = 64;
    const mg = mcv.getContext('2d');
    mg.beginPath(); mg.moveTo(10, 14); mg.lineTo(54, 14); mg.lineTo(32, 50); mg.closePath();
    mg.lineJoin = 'round'; mg.lineWidth = 7; mg.strokeStyle = 'rgba(5,10,8,0.85)'; mg.stroke();
    mg.fillStyle = '#ffd84a'; mg.fill();
    this.ballMark = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(mcv), transparent: true, depthWrite: false, depthTest: false, toneMapped: false }));
    this.ballMark.renderOrder = 9;
    this.ballMark.visible = false;
    this.scene.add(this.ballMark);
    // a ring on the ground round the ball once it has stopped, so you see straight away where it finished
    this.ballRing = new THREE.Mesh(new THREE.RingGeometry(0.82, 1, 40).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0xffd84a, transparent: true, opacity: 0.9, depthWrite: false, depthTest: false, toneMapped: false }));
    this.ballRing.renderOrder = 8;
    this.ballRing.visible = false;
    this.ringOn = false;
    this.scene.add(this.ballRing);
    // a wooden tee for the tee shot, and the other players' balls (a coin marks one on the green)
    this.teePeg = new THREE.Mesh(new THREE.CylinderGeometry(0.009, 0.0025, 0.05, 8).translate(0, -0.025, 0), new THREE.MeshStandardMaterial({ color: 0xf4efe2, roughness: 0.6 }));
    const cup = new THREE.Mesh(new THREE.CylinderGeometry(0.014, 0.0095, 0.006, 10).translate(0, 0.003, 0), this.teePeg.material);
    this.teePeg.add(cup);
    this.teePeg.visible = false;
    this.scene.add(this.teePeg);
    this.others = [];
    this.ballShadow = new THREE.Mesh(new THREE.CircleGeometry(BALL_R * 1.4, 12).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0, transparent: true, opacity: 0.35, depthWrite: false }));
    this.scene.add(this.ballShadow);
    // the tracer: a bright line drawn behind the ball in flight
    this.tracer = null;
    this.tracerMat = new THREE.MeshBasicMaterial({ color: 0xff3b30, transparent: true, opacity: 0.9, depthWrite: false, toneMapped: false });
    // aiming: a ring where the shot is meant to land, the predicted flight, the putting line
    // the landing target: a bold bullseye laid on the ground where the shot will come down (drawn over everything, so a
    // hill or a tree never hides it), gently pulsing; the predicted flight is a dashed ribbon that stays thick far away
    this.aimRing = new THREE.Group();
    const tm = (color, opacity) => new THREE.MeshBasicMaterial({ color, transparent: true, opacity, depthWrite: false, depthTest: false, toneMapped: false, side: THREE.DoubleSide });
    const disc = (r0, r1, m, n = 48) => { const o = new THREE.Mesh(new THREE.RingGeometry(r0, r1, n).rotateX(-Math.PI / 2), m); o.renderOrder = 7; return o; };
    this.aimRing.add(
      disc(0, 1, tm(0xffffff, 0.16)),                 // a light wash over the whole target
      disc(0.88, 1, tm(0xffffff, 0.95)),              // the white rim
      disc(0.62, 0.78, tm(0x35c8ff, 0.9)),            // sky blue
      disc(0.36, 0.52, tm(0xffc531, 0.95)),           // gold
      disc(0, 0.2, tm(0xff4d2e, 0.95), 24),           // the red bullseye
    );
    // four small arrows on the rim pointing in
    const arrowG = new THREE.BufferGeometry();
    arrowG.setAttribute('position', new THREE.Float32BufferAttribute([-0.09, 0, -1.08, 0.09, 0, -1.08, 0, 0, -0.9], 3));
    const arrowM = tm(0xffffff, 0.95);
    for (let i = 0; i < 4; i++) { const a = new THREE.Mesh(arrowG, arrowM); a.rotation.y = i * Math.PI / 2 + Math.PI / 4; a.renderOrder = 7; this.aimRing.add(a); }
    this.aimRing.visible = false;
    this.aimBase = 1;
    this.scene.add(this.aimRing);
    const dcv = document.createElement('canvas'); dcv.width = 64; dcv.height = 4;
    const dg = dcv.getContext('2d'); dg.fillStyle = '#fff'; dg.fillRect(0, 0, 40, 4);
    const dtex = new THREE.CanvasTexture(dcv); dtex.wrapS = THREE.RepeatWrapping;
    this.arcMat = new THREE.MeshBasicMaterial({ color: 0xffffff, map: dtex, alphaMap: dtex, transparent: true, opacity: 0.9, depthWrite: false, toneMapped: false });
    this.arcMat.userData.tex = dtex;
    this.arc = null;
    this.puttLineMat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.8, depthWrite: false, toneMapped: false });
    this.puttLine = null;
    this.greenGrid = null;
    this.hole = null;
    this.frustum = new THREE.Frustum();
  }

  resize(w, h) { this.camera.aspect = w / Math.max(1, h); this.camera.updateProjectionMatrix(); }

  // Build everything for a hole: o = { pin, wind, gallery (number of spectators), flagColor }
  loadHole(H, o = {}) {
    this.unloadHole();
    const T = H.T || THEMES[H.theme];
    this.H = H; this.T = T;
    const g = new THREE.Group();
    this.holeGroup = g;
    this.scene.add(g);
    // the sky, its light and haze
    this.sky = skyDome(T);
    this.scene.add(this.sky);
    this.scene.fog = new THREE.Fog(col(T.fog), T.fogNear || 420, T.fogFar || 3400);
    this.scene.background = col(T.sky[1]);
    this.hemi.color.set(T.sky[0]).lerp(col('#ffffff'), 0.45);
    this.hemi.groundColor.set(T.colors.rough).multiplyScalar(0.6);
    this.sun.intensity = 2.5 * (T.sun || 1);
    this.sun.color.set(T.sunColor || '#fff1dc');
    // the sun's height and bearing: low and long-shadowed at sunset, high on a clear mountain day
    const se = T.sunElev ?? 0.717, sa = T.sunAz ?? 0.686;
    this.sunDir.set(Math.sin(sa) * Math.cos(se), Math.sin(se), -Math.cos(sa) * Math.cos(se));
    this.sky.material.uniforms.sunDir.value.copy(this.sunDir);
    // the ground
    const tex = splatTextures(H.grid, 1), gtex = splatTextures(H.ggrid, 1);
    this.textures = [...tex, ...gtex];
    const terrain = new THREE.Mesh(buildTerrain(H, T, this.o), terrainMaterial(H, T, tex, gtex));
    terrain.receiveShadow = true;
    g.add(terrain);
    this.terrain = terrain;
    // water
    this.waters = [];
    const w = buildWater(H, T);
    if (w) { g.add(w); this.waters.push(w); }
    const ocean = H.water.find((x) => x.type === 'ocean');
    if (ocean || H.theme === 'coastal' || H.theme === 'tropical' || H.theme === 'links') {
      const lvl = ocean ? ocean.level : Math.min(H.height(0, 0), H.height(H.green.x, H.green.z)) - 14;
      const sea = new THREE.Mesh(new THREE.PlaneGeometry(9000, 9000).rotateX(-Math.PI / 2), waterMaterial(T, true));
      sea.position.set((H.bounds.minX + H.bounds.maxX) / 2, lvl, (H.bounds.minZ + H.bounds.maxZ) / 2);
      sea.renderOrder = 0;
      g.add(sea); this.waters.push(sea);
    }
    // trees, the land far off
    this.trees = buildTrees(H, T, this.o.lite);
    g.add(this.trees);
    g.add(farLand(H, T));
    // the flag in the cup
    this.flag = makeFlag(o.flagColor || '#ffd21f');
    g.add(this.flag);
    this.setPin(o.pin || H.pins[0]);
    // tee markers
    const tm = new THREE.MeshStandardMaterial({ color: col(o.teeColor || '#1e5fd8'), roughness: 0.45 });
    const markGeo = mergeGeometries([prep(new THREE.CylinderGeometry(0.05, 0.06, 0.05, 14).translate(0, 0.025, 0)), prep(new THREE.SphereGeometry(0.05, 14, 8, 0, Math.PI * 2, 0, Math.PI / 2).translate(0, 0.05, 0))], false);
    for (const sd of [-1, 1]) {
      const m = new THREE.Mesh(markGeo, tm);
      const dx = Math.cos(H.teeHeading) * 2.6 * sd, dz = Math.sin(H.teeHeading) * 2.6 * sd;
      const tz = (o.teeZ ?? -2) + 0.6, tx = o.teeX ?? 0;
      m.position.set(tx + dx, H.height(tx + dx, tz + dz) - 0.005, tz + dz);
      m.castShadow = true;
      g.add(m);
    }
    // spectators
    const gal = buildGallery(H, T, o.gallery || 0, this.pin);
    if (gal) g.add(gal);
    this.setWind(o.wind || { x: 0, z: 0, speed: 0 });
  }
  unloadHole() {
    if (!this.holeGroup) return;
    this.scene.remove(this.holeGroup);
    this.holeGroup.traverse((o) => {
      if (o.geometry && !o.isInstancedMesh) o.geometry.dispose();
      if (o.isInstancedMesh) o.dispose();
      if (o.material && o.material !== treeMat) (Array.isArray(o.material) ? o.material : [o.material]).forEach((m) => m.dispose());
    });
    if (this.sky) { this.scene.remove(this.sky); this.sky.geometry.dispose(); this.sky.material.dispose(); this.sky = null; }
    for (const t of this.textures || []) t.dispose();
    this.clearTracer(); this.showArc(null); this.showPuttLine(null); this.showGreenGrid(false); this.setTee(null); this.setOthers([]);
    this.holeGroup = null;
  }
  setPin(pin) {
    this.pin = pin;
    const y = this.H.height(pin.x, pin.z);
    this.flag.position.set(pin.x, y, pin.z);
  }
  setWind(w) {
    this.wind = w;
    const U = this.flag.userData.U;
    U.uWind.value = w.speed || 0;
    // the flag streams downwind
    this.flag.userData.cloth.rotation.y = Math.atan2(-w.z, w.x) + (w.speed ? 0 : 0.6);
    const tm = treeMaterial();
    const s = w.speed || 0;
    tm.userData.U.uWind.value.set((w.x / Math.max(0.1, s)) * Math.min(1.5, 0.3 + s * 0.12), (w.z / Math.max(0.1, s)) * Math.min(1.5, 0.3 + s * 0.12));
  }
  flagVisible(on) { if (this.flag) this.flag.userData.pole.visible = on, this.flag.userData.cloth.visible = on; }

  // ---------- the ball and its tracer ----------
  setBall(x, y, z, show = true) {
    this.ball.position.set(x, y, z);
    this.ball.visible = show;
    const g = this.H ? this.H.height(x, z) : 0;
    this.ballShadow.position.set(x, g + 0.006, z);
    this.ballShadow.visible = show && y - g < 6;
    const s = 1 - Math.min(0.8, (y - g) * 0.15);
    this.ballShadow.scale.setScalar(Math.max(0.2, s));
    this.ballShadow.material.opacity = 0.35 * Math.max(0, s);
  }
  // the tee peg: its top at y (the ball sits on it), or hidden
  setTee(x, y, z) {
    if (x == null) { this.teePeg.visible = false; return; }
    this.teePeg.position.set(x, y, z);
    this.teePeg.visible = true;
  }
  // balls of the other players in the group: [{ x, z, green }] (on the green a marker sits in its place)
  setOthers(list) {
    while (this.others.length < list.length) {
      const b = new THREE.Mesh(this.ball.geometry, this.ball.material);
      b.castShadow = true;
      const mk = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, 0.002, 14), new THREE.MeshStandardMaterial({ color: 0xd8b24a, metalness: 0.8, roughness: 0.3 }));
      this.scene.add(b, mk);
      this.others.push({ b, mk });
    }
    this.others.forEach((o, i) => {
      const q = list[i];
      o.b.visible = !!q && !q.green; o.mk.visible = !!q && !!q.green;
      if (!q || !this.H) return;
      const y = this.H.height(q.x, q.z);
      o.b.position.set(q.x, y + BALL_R, q.z);
      o.mk.position.set(q.x, y + 0.002, q.z);
    });
  }
  // a camera height at (x, z) that is not inside a tree's leaves or trunk: y itself, or just over the treetop
  treeClear(x, z, y) {
    const H = this.H;
    if (!H) return y;
    let out = y;
    for (const dx of [-8, 0, 8]) for (const dz of [-8, 0, 8]) for (const i of H.treesNear(x + dx, z + dz)) {
      const t = H.trees[i];
      const d = Math.hypot(t.x - x, t.z - z);
      const low = t.y + Math.max(0.4, t.cy - t.r * 0.9), top = t.y + t.h + 1;
      if ((d < t.r + 0.8 && y > low - 0.5 && y < top) || d < t.tr + 0.6) out = Math.max(out, top);
    }
    return out;
  }
  // the glow round the ball (on while it flies), and the ring round it where it stops
  setBallGlow(on) { this.glowOn = !!on; }
  setBallRing(on) { this.ringOn = !!on; this.ringT = 0; }
  // is the view from a to b clear of tree trunks and leaves? (a and b are { x, y, z })
  lineClear(a, b) {
    const H = this.H;
    if (!H) return true;
    const dx = b.x - a.x, dz = b.z - a.z, L2 = dx * dx + dz * dz || 1e-6;
    const seen = new Set();
    const n = Math.max(1, Math.ceil(Math.sqrt(L2) / 6));
    for (let k = 0; k <= n; k++) {
      const px = a.x + dx * (k / n), pz = a.z + dz * (k / n);
      for (const ox of [-6, 0, 6]) for (const oz of [-6, 0, 6]) for (const i of H.treesNear(px + ox, pz + oz)) {
        if (seen.has(i)) continue;
        seen.add(i);
        const t = H.trees[i];
        const u = clamp(((t.x - a.x) * dx + (t.z - a.z) * dz) / L2, 0, 1);
        if (u > 0.97) continue;                                  // a tree right by the ball itself doesn't block it
        const cx = a.x + dx * u, cz = a.z + dz * u, cy = a.y + (b.y - a.y) * u;
        const d = Math.hypot(t.x - cx, t.z - cz);
        if (d < (t.tr || 0.25) + 0.35 && cy < t.y + t.h) return false;   // the trunk
        const low = t.y + Math.max(0.4, t.cy - t.r * 0.9), top = t.y + t.h;
        if (d < t.r * 0.85 && cy > low && cy < top) return false;          // the leaves
      }
    }
    return true;
  }
  // how open the ground is around (x, z): the distance to the nearest tree (up to 30 m)
  treeGap(x, z) {
    const H = this.H;
    if (!H) return 30;
    let best = 30;
    for (const dx of [-12, 0, 12]) for (const dz of [-12, 0, 12]) for (const i of H.treesNear(x + dx, z + dz)) {
      const t = H.trees[i];
      best = Math.min(best, Math.max(0, Math.hypot(t.x - x, t.z - z) - t.r));
    }
    return best;
  }
  // a tube along the whole flight, revealed as the ball goes: pts = [t, x, y, z, ...]
  makeTracer(pts) {
    this.clearTracer();
    const P = [];
    for (let i = 0; i < pts.length; i += 4) P.push(new THREE.Vector3(pts[i + 1], pts[i + 2], pts[i + 3]));
    if (P.length < 3) return;
    const curve = new THREE.CatmullRomCurve3(P);
    const segs = Math.min(400, P.length * 2);
    const geo = taperedTube(curve, segs, 5, P[0]);
    this.tracer = new THREE.Mesh(geo, this.tracerMat);
    this.tracer.frustumCulled = false;
    this.tracer.renderOrder = 4;
    this.tracerTimes = pts;
    this.tracerSegs = segs;
    geo.setDrawRange(0, 0);
    this.scene.add(this.tracer);
  }
  revealTracer(frac) {
    if (!this.tracer) return;
    const n = Math.floor(clamp(frac, 0, 1) * this.tracerSegs);
    this.tracer.geometry.setDrawRange(0, n * 30);
  }
  clearTracer() {
    if (!this.tracer) return;
    this.scene.remove(this.tracer); this.tracer.geometry.dispose(); this.tracer = null;
  }

  // ---------- aiming marks ----------
  showAim(x, z, radius = 1) {
    if (x == null) { this.aimRing.visible = false; return; }
    const y = this.H.height(x, z);
    this.aimRing.position.set(x, y + 0.08, z);
    // lying on the slope
    const n = this.H.normal(x, z, {});
    this.aimRing.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), new THREE.Vector3(n.x, n.y, n.z));
    this.aimQ = this.aimRing.quaternion.clone();
    this.aimBase = radius;
    this.aimRing.scale.setScalar(radius);
    this.aimRing.visible = true;
  }
  // the predicted flight as a dashed line: pts = [t, x, y, z, ...]
  // ground: a putt's roll (thin, just over the grass) rather than a flight
  showArc(pts, ground = false) {
    if (this.arc) { this.scene.remove(this.arc); this.arc.geometry.dispose(); this.arc = null; }
    if (!pts) return;
    const P = [];
    for (let i = 0; i < pts.length; i += 4) P.push(new THREE.Vector3(pts[i + 1], pts[i + 2] + (ground ? 0.02 : 0.05), pts[i + 3]));
    if (P.length < 2) return;
    const curve = new THREE.CatmullRomCurve3(P);
    const L = curve.getLength();
    const segs = Math.min(320, Math.max(12, Math.round(L * (ground ? 6 : 1.2))));
    const geo = ribbonTube(curve, segs, 5, P[0], ground ? [0.012, 0.012] : [0.025, 0.11], L);
    this.arcMat.userData.tex.repeat.x = L / (ground ? 0.45 : 3.2);
    this.arc = new THREE.Mesh(geo, this.arcMat);
    this.arc.frustumCulled = false;
    this.arc.renderOrder = 6;
    this.scene.add(this.arc);
  }
  // the putt's starting line: a short strip along the ground
  showPuttLine(from, heading, len = 3) {
    if (this.puttLine) { this.scene.remove(this.puttLine); this.puttLine.geometry.dispose(); this.puttLine = null; }
    if (!from) return;
    const H = this.H, pts = [], idx = [];
    const dx = Math.sin(heading), dz = -Math.cos(heading), px = -dz, pz = dx;
    const n = Math.max(2, Math.ceil(len / 0.15));
    for (let i = 0; i <= n; i++) {
      const s = 0.1 + (len - 0.1) * i / n, w = 0.018 * (1 - i / n * 0.6);
      const x = from.x + dx * s, z = from.z + dz * s, y = H.height(x, z) + 0.01;
      pts.push(x + px * w, y, z + pz * w, x - px * w, y, z - pz * w);
      if (i) { const k = (i - 1) * 2; idx.push(k, k + 1, k + 2, k + 1, k + 3, k + 2); }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
    geo.setIndex(idx);
    this.puttLine = new THREE.Mesh(geo, this.puttLineMat);
    this.puttLine.renderOrder = 6;
    this.scene.add(this.puttLine);
  }
  // reading the green: dots that drift downhill across the putting surface, faster where it's steeper
  showGreenGrid(on) {
    if (this.greenGrid) { this.scene.remove(this.greenGrid); this.greenGrid.geometry.dispose(); this.greenGrid.material.dispose(); this.greenGrid = null; }
    if (!on || !this.H) return;
    const H = this.H, G = H.green, R = Math.max(H.greenR.rx, H.greenR.rz) + 3;
    const base = [], slope = [];
    const n = {};
    for (let z = G.z - R; z <= G.z + R; z += 0.6) for (let x = G.x - R; x <= G.x + R; x += 0.6) {
      const sf = H.surfFast(x, z) & 15;
      if (sf !== S.green) continue;
      H.normal(x, z, n);
      base.push(x, H.height(x, z) + 0.02, z);
      slope.push(n.x, n.z);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(base, 3));
    geo.setAttribute('slope', new THREE.Float32BufferAttribute(slope, 2));
    // the dots move together in waves down the slope (faster where it's steeper), so the break reads at a glance
    const mat = new THREE.ShaderMaterial({
      uniforms: { uTime: { value: 0 }, uSize: { value: 5 * Math.min(2, this.renderer.getPixelRatio()) } },
      transparent: true, depthWrite: false,
      vertexShader: `attribute vec2 slope; uniform float uTime, uSize; varying float vA; varying float vS;
        void main() {
          float s = length(slope);
          vec2 dir = slope / max(s, 1e-4);
          float ph = fract(uTime * (0.35 + s * 6.0) - dot(position.xz, dir) * 0.55);
          vec3 p = position + vec3(dir.x, 0.0, dir.y) * ph * 0.5 * step(0.002, s);
          vA = sin(ph * 3.14159);
          vS = clamp(s / 0.05, 0.0, 1.0);
          vec4 mv = modelViewMatrix * vec4(p, 1.0);
          gl_PointSize = uSize * clamp(8.0 / -mv.z, 0.3, 1.4);
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: `varying float vA; varying float vS;
        void main() { vec2 c = gl_PointCoord - 0.5; if (dot(c, c) > 0.25) discard;
          vec3 col = mix(vec3(1.0, 1.0, 1.0), vec3(1.0, 0.72, 0.22), vS);
          gl_FragColor = vec4(col, vA * (0.45 + 0.3 * vS)); }`,
    });
    this.greenGrid = new THREE.Points(geo, mat);
    this.greenGrid.renderOrder = 6;
    this.scene.add(this.greenGrid);
  }

  // ---------- each frame ----------
  update(dt, focus) {
    this.time += dt;
    if (this.flag) this.flag.userData.U.uTime.value = this.time;
    for (const w of this.waters || []) w.material.userData.U.uTime.value = this.time;
    if (treeMat) treeMat.userData.U.uTime.value = this.time;
    if (this.sky) { this.sky.material.uniforms.uTime.value = this.time; this.sky.position.copy(this.camera.position); }
    if (this.greenGrid) this.greenGrid.material.uniforms.uTime.value = this.time;
    // the sun's shadows follow whatever we're looking at
    if (focus) {
      this.sun.target.position.copy(focus);
      this.sun.position.copy(focus).addScaledVector(this.sunDir, 300);
    }
    // the ball stays a visible dot from far away
    const d = this.camera.position.distanceTo(this.ball.position);
    this.ball.scale.setScalar(Math.max(1, d / (this.glowOn ? 11 : 13)));
    // the glow: bright in the air, softer on the ground, and gone right up close (where it would only be a haze)
    const near = clamp((d - 1.5) / 5, 0, 1);
    this.ballGlow.visible = this.ball.visible && (this.glowOn || near > 0);
    if (this.ballGlow.visible) {
      this.ballGlow.position.copy(this.ball.position);
      this.ballGlow.scale.setScalar(Math.max(0.12, d * (this.glowOn ? 0.032 : 0.022)));
      this.ballGlow.material.opacity = this.glowOn ? 1 : 0.85 * near;
    }
    // the ring round it where it stopped: it opens out, then breathes
    this.ballRing.visible = this.ringOn && this.ball.visible;
    if (this.ballRing.visible) {
      this.ringT = (this.ringT || 0) + dt;
      const grow = Math.min(1, this.ringT / 0.35);
      const g = this.H ? this.H.height(this.ball.position.x, this.ball.position.z) : this.ball.position.y;
      this.ballRing.position.set(this.ball.position.x, g + 0.03, this.ball.position.z);
      this.ballRing.scale.setScalar(Math.max(0.3, d * 0.03) * (0.4 + 0.6 * grow) * (1 + Math.sin(this.time * 4) * 0.06));
    }
    // the marker over it, from far away (about the same size on screen whatever the distance)
    const far = clamp((d - 28) / 20, 0, 1);
    this.ballMark.visible = this.ball.visible && far > 0;
    if (this.ballMark.visible) {
      this.ballMark.position.copy(this.ball.position).y += d * 0.03 + 0.4 + Math.sin(this.time * 4) * d * 0.004;
      this.ballMark.scale.setScalar(d * 0.03);
      this.ballMark.material.opacity = far;
    }
    // the landing target keeps a size you can see from the tee, and pulses. Seen from low down (behind the golfer, a
    // long way back) a target lying flat would be a sliver, so it tips up towards the camera to about 30 degrees.
    if (this.aimRing.visible) {
      const cam = this.camera.position, rp = this.aimRing.position;
      const dt = cam.distanceTo(rp);
      this.aimRing.scale.setScalar(Math.max(this.aimBase, dt * 0.026) * (1 + Math.sin(this.time * 3.2) * 0.035));
      const elev = Math.asin(clamp((cam.y - rp.y) / Math.max(1e-3, dt), -1, 1));
      const tilt = clamp(0.52 - elev, 0, 0.52);
      if (tilt > 0.01 && this.aimQ) {
        const vx = cam.x - rp.x, vz = cam.z - rp.z, l = Math.hypot(vx, vz) || 1;
        const n = new THREE.Vector3(vx / l * Math.sin(tilt), Math.cos(tilt), vz / l * Math.sin(tilt));
        this.aimRing.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), n);
      } else if (this.aimQ) this.aimRing.quaternion.copy(this.aimQ);
    }
  }
  render() { this.renderer.render(this.scene, this.camera); }
  dispose() { this.unloadHole(); }
}
