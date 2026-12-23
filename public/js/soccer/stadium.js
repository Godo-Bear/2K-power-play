// The football stadium. A closed two-tier bowl dressed in the home club's colours: seats in its colour, its name on the
// banners and the LED ribbon round the tiers, home fans everywhere but one corner, where the away fans sit behind a line
// of stewards. The pitch is mown in stripes with its markings, goals with nets that ripple, corner flags, advertising
// boards, dugouts with both benches, floodlights along the roof and two big screens.
// The crowd is one instanced mesh of painted fans (each a card that turns to the camera) animated in the shader: they sit,
// stand, clap, hold up scarves, jump when their team scores, put their hands on their heads at a near miss and now and
// then do a wave round the ground. Everything static is merged into a few meshes, so it is cheap to draw.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { P } from './sim/core.js';
import { BOARD_X, BOARD_Z, BOARD_H } from './sim/ball.js';

// The pitch and the bowl's size: a football pitch, or a rugby pitch with its in-goals (set by buildStadium)
let SPORT = 'soccer';
let L = P.HALF_L, W = P.HALF_W;                 // goal lines (try lines) and touchlines
let BX = BOARD_X, BZ = BOARD_Z;                 // the advertising boards
let X0 = BX + 3, Z0 = BZ + 3;                   // the front of the stands
const LINE = 0.12;                              // line width (the laws allow up to 12 cm)
const RUGBY = { L: 50, DEAD: 60, W: 35, L22: 28, L10: 10, POST_HALF: 2.8, BAR_H: 3.0, POST_H: 15 };
const SEAT = 0.5;                               // seat width

// The bowl's tiers: d0 how far back from the stand front a tier starts, its rows (depth rd, rising rise each) and the
// height of its first row
const TIERS = [
  { d0: 0, rows: 24, rd: 0.85, top0: 1.3, rise: 0.44 },
  { d0: 21.6, rows: 14, rd: 0.92, top0: 15.2, rise: 0.62 },
];
const TIERS_LITE = [{ d0: 0, rows: 20, rd: 0.85, top0: 1.3, rise: 0.46 }];

// Fictional sponsors for the boards and the ribbon
const SPONSORS = [
  { t: 'VOLTA', bg: '#0b1d3a', fg: '#35f0ff' }, { t: 'NIMBUS', bg: '#f4f6fa', fg: '#1b3b8a' }, { t: 'KESTREL', bg: '#141414', fg: '#ff8a1f' },
  { t: 'ORBITEL', bg: '#5b1ec9', fg: '#ffffff' }, { t: 'SOLARA', bg: '#ffcc00', fg: '#1a1a1a' }, { t: 'BRISK', bg: '#d7141e', fg: '#ffffff' },
  { t: 'NORTHWIND', bg: '#0f4c81', fg: '#e8f1ff' }, { t: 'HALCYON', bg: '#0e7c66', fg: '#ffffff' }, { t: 'QUANTA', bg: '#111827', fg: '#7cf29c' },
];

// ---------- Colours ----------
const hexRGB = (c) => [1, 3, 5].map((k) => parseInt(c.slice(k, k + 2), 16));
const near = (a, b, lim = 110) => { const x = hexRGB(a), y = hexRGB(b); return Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]) < lim; };
const lightness = (c) => { const [r, g, b] = hexRGB(c); return (0.299 * r + 0.587 * g + 0.114 * b) / 255; };
// A club's two colours: its shirt and whichever of its other kit colours stands out from it
function clubColours(club) {
  const k = (club && club.home) || ['#c8102e', '#ffffff', '#c8102e', '#ffffff', 0];
  const a = k[0];
  const b = [k[3], k[1], k[2]].find((c) => !near(c, a)) || (lightness(a) > 0.55 ? '#111111' : '#ffffff');
  return [a, b];
}
// Plastic seats in the club's colour (its second colour when the first is too pale to read as a seat)
function seatColour(a, b) {
  let c = lightness(a) > 0.82 ? (lightness(b) > 0.82 ? '#9aa3ad' : b) : a;
  const col = new THREE.Color(c);
  const hsl = {}; col.getHSL(hsl);
  col.setHSL(hsl.h, Math.min(1, hsl.s * 0.95), Math.min(0.5, hsl.l * 0.9));
  return '#' + col.getHexString();
}

// ---------- Small geometry helpers ----------
function lineXZ(x0, z0, x1, z1, w = LINE) {
  const dx = x1 - x0, dz = z1 - z0, l = Math.hypot(dx, dz) || 1, nx = (-dz / l) * w / 2, nz = (dx / l) * w / 2;
  const g = new THREE.BufferGeometry();
  const y = 0.006;
  g.setAttribute('position', new THREE.Float32BufferAttribute([x0 + nx, y, z0 + nz, x1 + nx, y, z1 + nz, x1 - nx, y, z1 - nz, x0 - nx, y, z0 - nz], 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute([0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0], 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 1, 0, 1, 1, 0, 1], 2));
  g.setIndex([0, 1, 2, 0, 2, 3]);              // (with this side offset the triangles always face up)
  return g;
}
function arcXZ(cx, cz, r, a0, a1, w = LINE) {
  const n = Math.max(8, Math.ceil(Math.abs(a1 - a0) * r * 2.5));
  const pos = [], idx = [], nor = [], uv = [];
  for (let i = 0; i <= n; i++) {
    const a = a0 + (a1 - a0) * (i / n), c = Math.cos(a), s = Math.sin(a);
    pos.push(cx + c * (r - w / 2), 0.006, cz + s * (r - w / 2), cx + c * (r + w / 2), 0.006, cz + s * (r + w / 2));
    nor.push(0, 1, 0, 0, 1, 0); uv.push(i / n, 0, i / n, 1);
    if (i < n) { const k = i * 2; idx.push(k, k + 1, k + 2, k + 1, k + 3, k + 2); }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  const a = new THREE.Vector3(pos[0], pos[1], pos[2]), b = new THREE.Vector3(pos[3], pos[4], pos[5]), c = new THREE.Vector3(pos[6], pos[7], pos[8]);
  const up = new THREE.Vector3().subVectors(b, a).cross(new THREE.Vector3().subVectors(c, a)).y > 0;
  if (!up) for (let i = 0; i < idx.length; i += 3) { const t = idx[i + 1]; idx[i + 1] = idx[i + 2]; idx[i + 2] = t; }
  g.setIndex(idx);
  return g;
}
const disc = (cx, cz, r) => arcXZ(cx, cz, r / 2, 0, Math.PI * 2, r);

// The pitch markings, all in one geometry
function markings() {
  const g = [];
  g.push(lineXZ(-L, -W, L, -W), lineXZ(-L, W, L, W), lineXZ(-L, -W - LINE / 2, -L, W + LINE / 2), lineXZ(L, -W - LINE / 2, L, W + LINE / 2));
  g.push(lineXZ(0, -W, 0, W));
  g.push(arcXZ(0, 0, P.CIRCLE, 0, Math.PI * 2), disc(0, 0, 0.3));
  for (const s of [-1, 1]) {
    const gx = s * L, bx = s * (L - P.BOX_L), sx = s * (L - P.SIX_L), spot = s * (L - P.SPOT);
    g.push(lineXZ(bx, -P.BOX_HALF, bx, P.BOX_HALF), lineXZ(gx, -P.BOX_HALF, bx, -P.BOX_HALF), lineXZ(gx, P.BOX_HALF, bx, P.BOX_HALF));
    g.push(lineXZ(sx, -P.SIX_HALF, sx, P.SIX_HALF), lineXZ(gx, -P.SIX_HALF, sx, -P.SIX_HALF), lineXZ(gx, P.SIX_HALF, sx, P.SIX_HALF));
    g.push(disc(spot, 0, 0.3));
    // the arc outside the area: the part of the 9.15 m circle round the spot beyond the area's front line
    const half = Math.acos((P.BOX_L - P.SPOT) / P.CIRCLE);
    const mid = s > 0 ? Math.PI : 0;
    g.push(arcXZ(spot, 0, P.CIRCLE, mid - half, mid + half));
    for (const sz of [-1, 1]) {
      const a0 = Math.atan2(-sz, -s);
      g.push(arcXZ(gx, sz * W, 1, a0 - Math.PI / 4, a0 + Math.PI / 4));
    }
    // the optional 9.15 m marks off the corner arcs, on the goal line and the touchline
    for (const sz of [-1, 1]) {
      g.push(lineXZ(gx, sz * (W - 9.15), gx - s * 0.3, sz * (W - 9.15), 0.1));
      g.push(lineXZ(s * (L - 9.15), sz * W, s * (L - 9.15), sz * (W - 0.3), 0.1));
    }
  }
  return mergeGeometries(g);
}

// A rugby pitch: touch and touch-in-goal lines, dead-ball lines, try lines, the 22s and halfway (solid), the 10 m lines
// (broken), and the broken 5 m and 15 m lines with their dashes
function rugbyMarkings() {
  const g = [], D = RUGBY.DEAD;
  const dashes = (x0, z0, x1, z1, on = 1, off = 1.5) => {
    const len = Math.hypot(x1 - x0, z1 - z0), ux = (x1 - x0) / len, uz = (z1 - z0) / len;
    for (let t = 0; t < len - 0.01; t += on + off) { const t1 = Math.min(len, t + on); g.push(lineXZ(x0 + ux * t, z0 + uz * t, x0 + ux * t1, z0 + uz * t1)); }
  };
  g.push(lineXZ(-D, -W, D, -W), lineXZ(-D, W, D, W));
  for (const s of [-1, 1]) {
    g.push(lineXZ(s * D, -W - LINE / 2, s * D, W + LINE / 2));             // dead-ball line
    g.push(lineXZ(s * L, -W - LINE / 2, s * L, W + LINE / 2));             // try line
    g.push(lineXZ(s * RUGBY.L22, -W, s * RUGBY.L22, W));                   // 22
    dashes(s * RUGBY.L10, -W, s * RUGBY.L10, W, 1.2, 1.3);                 // 10 m line
    dashes(s * (L - 5), -W + 5, s * (L - 5), W - 5, 1, 4);                 // 5 m line
    for (const sz of [-1, 1]) {
      // the 5 m and 15 m lines in from touch: dashes across each line they meet
      for (const zz of [5, 15]) {
        const z = sz * (W - zz);
        for (const x of [s * (L - 5), s * RUGBY.L22, s * RUGBY.L10]) g.push(lineXZ(x - 0.5, z, x + 0.5, z));
        dashes(s * (L - 5), z, s * (RUGBY.L22 + 1), z, 1, 4);
        dashes(s * (RUGBY.L22 - 1), z, s * (RUGBY.L10 + 1), z, 1, 4);
      }
      // the 5 m dash on the try line's side of the 5 m line, and where the 15 m line meets the try line
      g.push(lineXZ(s * L, sz * (W - 15), s * (L - 0.5), sz * (W - 15)));
    }
  }
  g.push(lineXZ(0, -W, 0, W));
  g.push(lineXZ(-0.25, 0, 0.25, 0, 0.12));                                 // the centre mark
  for (const sz of [-1, 1]) for (const zz of [5, 15]) { const z = sz * (W - zz); g.push(lineXZ(-0.5, z, 0.5, z)); }
  return mergeGeometries(g);
}

// ---------- Textures drawn on canvases ----------
function canvasTex(w, h, draw, opts = {}) {
  const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
  const g = cv.getContext('2d');
  draw(g, w, h);
  const t = new THREE.CanvasTexture(cv);
  t.colorSpace = opts.linear ? THREE.NoColorSpace : THREE.SRGBColorSpace;
  if (opts.repeat) { t.wrapS = t.wrapT = THREE.RepeatWrapping; }
  t.anisotropy = opts.aniso || 8;
  t.userData.canvas = cv;
  return t;
}
const rnd = (seed) => { let s = seed >>> 0 || 1; return () => { s = (s * 16807) % 2147483647; return s / 2147483647; }; };
function fitText(g, text, maxW, px, weight = 900, family = '"Arial Black", Impact, sans-serif') {
  g.font = `${weight} ${px}px ${family}`;
  while (px > 10 && g.measureText(text).width > maxW) { px -= 2; g.font = `${weight} ${px}px ${family}`; }
  return px;
}
// Grass grain: a detail map near white (it multiplies the grass colour), fine blades and soft clumps
function grassTexture() {
  return canvasTex(512, 512, (g, w, h) => {
    g.fillStyle = 'rgb(226,226,226)'; g.fillRect(0, 0, w, h);
    const r = rnd(12345);
    for (let i = 0; i < 30000; i++) {
      const v = 188 + Math.floor(r() * 67);
      g.fillStyle = `rgb(${v},${v},${v})`;
      g.fillRect(r() * w, r() * h, 1 + r() * 1.2, 2 + r() * 4);
    }
    for (let i = 0; i < 260; i++) {
      const v = 180 + Math.floor(r() * 70);
      g.fillStyle = `rgba(${v},${v},${v},0.22)`;
      g.beginPath(); g.arc(r() * w, r() * h, 5 + r() * 20, 0, Math.PI * 2); g.fill();
    }
  }, { repeat: true, linear: true });
}
// Goal net: a diamond mesh of white cord on transparent
function netTexture() {
  return canvasTex(128, 128, (g) => {
    g.strokeStyle = 'rgba(255,255,255,0.95)'; g.lineWidth = 5;
    for (let k = -2; k <= 2; k++) {
      g.beginPath(); g.moveTo(k * 64, 0); g.lineTo(k * 64 + 128, 128); g.stroke();
      g.beginPath(); g.moveTo(k * 64 + 128, 0); g.lineTo(k * 64, 128); g.stroke();
    }
  }, { repeat: true });
}
// Seat backs as seen from the pitch (on the risers) and the floor of a row with its seats (on the treads); one seat per repeat
function seatBackTexture(col) {
  return canvasTex(64, 32, (g, w, h) => {
    g.fillStyle = '#2c3036'; g.fillRect(0, 0, w, h);
    g.fillStyle = col; roundRect(g, 4, 3, w - 8, h - 5, 6); g.fill();
    g.fillStyle = 'rgba(255,255,255,0.14)'; roundRect(g, 6, 4, w - 12, 6, 3); g.fill();
    g.fillStyle = 'rgba(0,0,0,0.25)'; g.fillRect(4, h - 7, w - 8, 5);
  }, { repeat: true, aniso: 4 });
}
function seatTreadTexture(col) {
  return canvasTex(64, 64, (g, w, h) => {
    g.fillStyle = '#3a3e45'; g.fillRect(0, 0, w, h);
    g.fillStyle = col; roundRect(g, 5, 26, w - 10, 30, 6); g.fill();
    g.fillStyle = 'rgba(0,0,0,0.3)'; g.fillRect(5, 50, w - 10, 6);
  }, { repeat: true, aniso: 4 });
}
// Concrete steps up the aisles, with the yellow edge on each
function stairTexture() {
  return canvasTex(16, 64, (g, w, h) => {
    g.fillStyle = '#5b6068'; g.fillRect(0, 0, w, h);
    g.fillStyle = '#e8c51c'; g.fillRect(0, h - 5, w, 5);
  }, { repeat: true, aniso: 2 });
}
function roundRect(g, x, y, w, h, r) {
  g.beginPath();
  g.moveTo(x + r, y); g.lineTo(x + w - r, y); g.quadraticCurveTo(x + w, y, x + w, y + r);
  g.lineTo(x + w, y + h - r); g.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  g.lineTo(x + r, y + h); g.quadraticCurveTo(x, y + h, x, y + h - r);
  g.lineTo(x, y + r); g.quadraticCurveTo(x, y, x + r, y); g.closePath();
}

// ---------- The crowd's painted fans ----------
// Eleven poses side by side. Each part is painted in one channel so the shader can colour every fan differently:
// red = shirt, green = skin, blue = the second colour (collar, cuffs, scarf), black = hair and trousers.
// 0 sitting, 1-2 sitting and clapping, 3 standing, 4 a fist in the air, 5 both arms up, 6 a scarf held up,
// 7 hands on head, 8-9 standing and clapping, 10 sitting with hands on head.
export const FAN_FRAMES = 11;
const FW = 128, FH = 384;                       // a fan card is 0.75 m x 2.25 m, the floor at its bottom edge
function crowdAtlas() {
  return canvasTex(FW * FAN_FRAMES, FH, (g) => {
    const SH = (v) => `rgb(${v},0,0)`, SK = (v) => `rgb(0,${v},0)`, AC = (v) => `rgb(0,0,${v})`;
    const sit = { sh: 205, hip: 305, head: 162 }, up = { sh: 137, hip: 215, head: 108 };
    for (let f = 0; f < FAN_FRAMES; f++) {
      const ox = f * FW, cx = ox + 64;
      const standing = f >= 3 && f <= 9;
      const b = standing ? up : sit;
      g.save();
      g.beginPath(); g.rect(ox, 0, FW, FH); g.clip();
      // legs
      g.fillStyle = '#000';
      if (standing) { roundRect(g, cx - 26, b.hip - 8, 23, FH - b.hip + 8, 8); g.fill(); roundRect(g, cx + 3, b.hip - 8, 23, FH - b.hip + 8, 8); g.fill(); }
      else { roundRect(g, cx - 33, b.hip - 12, 66, 36, 12); g.fill(); roundRect(g, cx - 29, b.hip + 16, 22, FH - b.hip - 16, 7); g.fill(); roundRect(g, cx + 7, b.hip + 16, 22, FH - b.hip - 16, 7); g.fill(); }
      // body
      const sw = 36, hw = 29;
      g.fillStyle = SH(236);
      g.beginPath();
      g.moveTo(cx - sw + 7, b.sh); g.quadraticCurveTo(cx - sw - 1, b.sh + 1, cx - sw, b.sh + 15);
      g.lineTo(cx - hw, b.hip + 6); g.lineTo(cx + hw, b.hip + 6); g.lineTo(cx + sw, b.sh + 15);
      g.quadraticCurveTo(cx + sw + 1, b.sh + 1, cx + sw - 7, b.sh); g.closePath(); g.fill();
      // shade down the sides (only over what is already painted)
      g.globalCompositeOperation = 'source-atop';
      const gr = g.createLinearGradient(cx - sw, 0, cx + sw, 0);
      gr.addColorStop(0, 'rgba(0,0,0,0.32)'); gr.addColorStop(0.28, 'rgba(0,0,0,0)'); gr.addColorStop(0.72, 'rgba(0,0,0,0)'); gr.addColorStop(1, 'rgba(0,0,0,0.36)');
      g.fillStyle = gr; g.fillRect(cx - sw - 2, b.sh, 2 * sw + 4, b.hip - b.sh + 8);
      g.globalCompositeOperation = 'source-over';
      // collar
      g.strokeStyle = AC(235); g.lineWidth = 5; g.lineCap = 'round';
      g.beginPath(); g.moveTo(cx - 10, b.sh + 1); g.lineTo(cx, b.sh + 12); g.lineTo(cx + 10, b.sh + 1); g.stroke();
      const arm = (s, ex, ey, hx, hy) => {
        const sx = cx + s * 31, sy = b.sh + 7;
        g.lineCap = 'round';
        g.strokeStyle = SH(206); g.lineWidth = 15; g.beginPath(); g.moveTo(sx, sy); g.lineTo(cx + s * ex, ey); g.stroke();
        g.strokeStyle = SH(222); g.lineWidth = 12.5; g.beginPath(); g.moveTo(cx + s * ex, ey); g.lineTo(cx + s * hx, hy); g.stroke();
        // cuff and hand
        const dx = hx - ex, dy = hy - ey, l = Math.hypot(dx, dy) || 1;
        g.strokeStyle = AC(230); g.lineWidth = 12.5; g.lineCap = 'butt';
        g.beginPath(); g.moveTo(cx + s * (hx - dx / l * 9), hy - dy / l * 9); g.lineTo(cx + s * (hx - dx / l * 5), hy - dy / l * 5); g.stroke();
        g.fillStyle = SK(226); g.beginPath(); g.arc(cx + s * hx, hy, 7.5, 0, Math.PI * 2); g.fill();
      };
      const head = () => {
        g.fillStyle = SK(212); g.fillRect(cx - 7, b.head + 10, 14, b.sh - b.head - 6);
        g.fillStyle = '#000'; g.beginPath(); g.arc(cx, b.head - 3, 18, 0, Math.PI * 2); g.fill();
        g.fillStyle = SK(240); g.beginPath(); g.ellipse(cx, b.head + 3, 14.5, 16, 0, 0, Math.PI * 2); g.fill();
        g.fillStyle = SK(220); g.beginPath(); g.arc(cx - 15, b.head + 4, 4, 0, Math.PI * 2); g.arc(cx + 15, b.head + 4, 4, 0, Math.PI * 2); g.fill();
        g.fillStyle = SK(190); g.fillRect(cx - 8, b.head + 13, 16, 3);         // a mouth's shadow
      };
      const H = b.head, S0 = b.sh;
      switch (f) {
        case 0: head(); arm(1, 40, 258, 14, 290); arm(-1, 40, 258, 14, 290); break;
        case 1: head(); arm(1, 38, 252, 3, 232); arm(-1, 38, 252, 3, 232); break;
        case 2: head(); arm(1, 38, 252, 19, 224); arm(-1, 38, 252, 19, 224); break;
        case 3: head(); arm(1, 40, S0 + 52, 38, S0 + 96); arm(-1, 40, S0 + 52, 38, S0 + 96); break;
        case 4: head(); arm(-1, 40, S0 + 52, 38, S0 + 96); arm(1, 44, S0 - 38, 40, S0 - 86); break;
        case 5: head(); arm(1, 47, S0 - 38, 53, S0 - 86); arm(-1, 47, S0 - 38, 53, S0 - 86); break;
        case 6: {
          head(); arm(1, 43, S0 - 40, 38, S0 - 89); arm(-1, 43, S0 - 40, 38, S0 - 89);
          // the scarf, stretched between the hands, its stripes in both colours, and its ends hanging down
          const y0 = S0 - 98;
          for (let k = 0; k < 8; k++) { g.fillStyle = k % 2 ? SH(236) : AC(240); g.fillRect(cx - 48 + k * 12, y0, 12, 16); }
          g.fillStyle = AC(240); g.fillRect(cx - 52, y0 + 4, 7, 30); g.fillRect(cx + 45, y0 + 4, 7, 30);
          break;
        }
        case 7: head(); arm(1, 47, S0 - 18, 13, H - 14); arm(-1, 47, S0 - 18, 13, H - 14); break;
        case 8: head(); arm(1, 38, S0 + 48, 3, S0 + 28); arm(-1, 38, S0 + 48, 3, S0 + 28); break;
        case 9: head(); arm(1, 38, S0 + 48, 19, S0 + 20); arm(-1, 38, S0 + 48, 19, S0 + 20); break;
        case 10: head(); arm(1, 47, S0 - 16, 13, H - 14); arm(-1, 47, S0 - 16, 13, H - 14); break;
        default: head();
      }
      g.restore();
    }
  }, { linear: true, aniso: 4 });
}

const crowdVS = /* glsl */`
attribute vec4 iPos;      // x, y (floor), z, size
attribute vec3 iC1;       // shirt
attribute vec3 iC2;       // second colour
attribute vec3 iSkin;
attribute vec4 iRnd;      // three randoms and the group
attribute vec2 iMisc;     // light, hair
uniform float uT, uHype, uJump0, uJump1, uOoh, uScarf, uWave, uWaveA, uFrames;
varying vec2 vUv; varying vec3 vC1; varying vec3 vC2; varying vec3 vSkin; varying vec3 vHair; varying float vLight;
float h1(float n) { return fract(sin(n) * 43758.5453); }
void main() {
  float r1 = iRnd.x, r2 = iRnd.y, r3 = iRnd.z, grp = iRnd.w;
  // groups: 0 home fan, 1 away fan, 2 steward / ball kid, 3 home end, 4 home bench, 5 away bench, 6 photographer,
  // 7 home manager, 8 away manager
  bool away = (grp > 0.5 && grp < 1.5) || (grp > 4.5 && grp < 5.5) || grp > 7.5;
  bool still = (grp > 1.5 && grp < 2.5) || (grp > 5.5 && grp < 6.5);
  bool bench = grp > 3.5 && grp < 5.5;
  bool boss = grp > 6.5;
  bool loud = (grp > 2.5 && grp < 3.5) || (grp > 0.5 && grp < 1.5);
  float mine = away ? uJump1 : uJump0;
  float theirs = away ? uJump0 : uJump1;
  float cyc = floor(uT * (0.3 + r2 * 0.35) + r3 * 17.0);
  float hh = h1(cyc * 12.9898 + r1 * 78.233);
  float clapA = step(0.5, fract(uT * (2.2 + r3 * 0.8) + r1));
  float frame = 0.0, lift = 0.0;
  float standP = clamp(uHype * 0.75 - 0.12, 0.0, 1.0) + (loud ? 0.5 : 0.0);
  bool standing = r1 < standP;
  // the wave: a band of fans standing with their arms up, going round the ground
  float ang = atan(iPos.z / ${Z0.toFixed(1)}, iPos.x / ${X0.toFixed(1)});
  float wd = abs(mod(ang - uWaveA + 3.14159, 6.28318) - 3.14159);
  if (still) {
    frame = grp > 5.5 ? 0.0 : 3.0;
  } else if (bench) {
    frame = mine > 0.05 ? (hh < 0.5 ? 5.0 : 4.0) : theirs > 0.05 ? 10.0 : (hh < 0.85 ? 0.0 : 1.0 + clapA);
    lift = mine > 0.05 ? max(0.0, sin(uT * 7.0 + r1 * 20.0)) * 0.18 : 0.0;
  } else if (boss) {
    frame = mine > 0.05 ? 5.0 : theirs > 0.05 ? 7.0 : (hh < 0.6 ? 3.0 : hh < 0.85 ? 4.0 : 8.0 + clapA);
  } else if (mine > 0.03 && r2 < 0.25 + mine) {
    // their side scored: everyone up, arms in the air, jumping
    frame = hh < 0.4 ? 5.0 : hh < 0.62 ? 4.0 : hh < 0.82 ? (loud ? 6.0 : 5.0) : 8.0 + clapA;
    lift = max(0.0, sin(uT * (6.0 + r3 * 2.5) + r1 * 30.0)) * 0.24 * min(1.0, mine);
  } else if (theirs > 0.03 && r2 < theirs * 0.95) {
    frame = hh < 0.5 ? (standing ? 7.0 : 10.0) : 0.0;
  } else if (uOoh > 0.03 && r3 < uOoh) {
    frame = standing ? 7.0 : 10.0;
  } else if (uWave > 0.5 && wd < 0.2) {
    frame = 5.0; lift = (1.0 - wd / 0.2) * 0.25;
  } else if (standing) {
    if (uScarf > 0.5 && loud && r3 < 0.75) frame = 6.0;
    else frame = hh < 0.5 ? 3.0 : hh < 0.7 ? 3.0 + step(0.5, fract(uT * 1.5 + r1)) : hh < 0.92 ? 8.0 + clapA : 5.0;
  } else {
    frame = hh < 0.74 ? 0.0 : 1.0 + clapA;
  }
  float s = iPos.w;
  float bob = (sin(uT * (1.4 + r3) + r1 * 20.0) * 0.5 + 0.5) * (standing ? 0.04 : 0.012) * (1.0 + uHype);
  // the card turns to face the camera (about the vertical only)
  vec2 toCam = cameraPosition.xz - iPos.xz;
  float l = length(toCam);
  vec2 fw = l > 0.001 ? toCam / l : vec2(0.0, 1.0);
  vec3 right = vec3(fw.y, 0.0, -fw.x);
  float sway = sin(uT * (0.7 + r2) + r1 * 40.0) * 0.025 * (1.0 + uHype);
  vec3 wp = iPos.xyz + right * (position.x * 0.75 * s + sway) + vec3(0.0, position.y * 2.25 * s + lift + bob, 0.0);
  gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
  vUv = vec2((frame + uv.x) / uFrames, uv.y);
  vC1 = iC1; vC2 = iC2; vSkin = iSkin; vLight = iMisc.x;
  vHair = mix(vec3(0.012, 0.009, 0.007), vec3(0.22, 0.13, 0.05), iMisc.y);
}`;
const crowdFS = /* glsl */`
uniform sampler2D uAtlas; uniform float uBright; uniform vec2 uTexSize;
varying vec2 vUv; varying vec3 vC1; varying vec3 vC2; varying vec3 vSkin; varying vec3 vHair; varying float vLight;
void main() {
  vec4 m = texture2D(uAtlas, vUv);
  // far away the smaller mip levels thin the fans out; lift their cover with the level of detail
  vec2 ts = vUv * uTexSize;
  float lod = max(0.0, 0.5 * log2(max(dot(dFdx(ts), dFdx(ts)), dot(dFdy(ts), dFdy(ts)))));
  if (m.a * (1.0 + lod * 0.3) < 0.5) discard;
  float ia = 1.0 / max(m.a, 0.02);
  vec3 ch = m.rgb * ia;
  float rest = clamp(1.0 - ch.r - ch.g - ch.b, 0.0, 1.0);
  vec3 c = vC1 * ch.r + vSkin * ch.g + vC2 * ch.b + vHair * rest;
  gl_FragColor = vec4(c * vLight * uBright, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

// ---------- The bowl: a path round the stands at any depth behind their front ----------
// Eight pieces: the four straight sides and the four curved corners. pt() gives a point on a piece at depth d.
let PIECES, SPAN;
function setDims(sport) {
  SPORT = sport === 'rugby' ? 'rugby' : 'soccer';
  if (SPORT === 'rugby') { L = RUGBY.L; W = RUGBY.W; BX = RUGBY.DEAD + 4.5; BZ = RUGBY.W + 5; }
  else { L = P.HALF_L; W = P.HALF_W; BX = BOARD_X; BZ = BOARD_Z; }
  X0 = BX + 3; Z0 = BZ + 3;
  PIECES = [
    { k: 'N', A: X0 }, { k: 'C', cx: X0, cz: Z0, a0: Math.PI / 2, a1: 0 },
    { k: 'E', A: Z0 }, { k: 'C', cx: X0, cz: -Z0, a0: 0, a1: -Math.PI / 2 },
    { k: 'S', A: X0 }, { k: 'C', cx: -X0, cz: -Z0, a0: -Math.PI / 2, a1: -Math.PI },
    { k: 'W', A: Z0 }, { k: 'C', cx: -X0, cz: Z0, a0: Math.PI, a1: Math.PI / 2 },
  ];
  // along-coordinates of a straight at its start and end (x for N/S, z for E/W)
  SPAN = { N: [-X0, X0], E: [Z0, -Z0], S: [X0, -X0], W: [-Z0, Z0] };
}
setDims('soccer');
function pt(pc, d, t) {
  switch (pc.k) {
    case 'N': return [-X0 + 2 * X0 * t, Z0 + d, 0, 1];
    case 'E': return [X0 + d, Z0 - 2 * Z0 * t, 1, 0];
    case 'S': return [X0 - 2 * X0 * t, -(Z0 + d), 0, -1];
    case 'W': return [-(X0 + d), -Z0 + 2 * Z0 * t, -1, 0];
    default: { const a = pc.a0 + (pc.a1 - pc.a0) * t, c = Math.cos(a), s = Math.sin(a); return [pc.cx + d * c, pc.cz + d * s, c, s]; }
  }
}
const pieceLen = (pc, d) => (pc.k === 'C' ? d * Math.PI / 2 : 2 * pc.A);
const ringLen = (d) => PIECES.reduce((a, pc) => a + pieceLen(pc, d), 0);
// Geometry batches, one per material
function batch() { return { pos: [], nor: [], uv: [] }; }
function quad(B, a, b, c, d, n, uv) {
  const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2], vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
  const fx = uy * vz - uz * vy, fy = uz * vx - ux * vz, fz = ux * vy - uy * vx;
  const order = fx * n[0] + fy * n[1] + fz * n[2] < 0 ? [0, 2, 1, 0, 3, 2] : [0, 1, 2, 0, 2, 3];
  const Q = [a, b, c, d];
  for (const k of order) { B.pos.push(Q[k][0], Q[k][1], Q[k][2]); B.nor.push(n[0], n[1], n[2]); B.uv.push(uv[k][0], uv[k][1]); }
}
function batchGeo(B) {
  if (!B.pos.length) return null;
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(B.pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(B.nor, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(B.uv, 2));
  return g;
}
// A vertical band all round the bowl at depth d from height y0 to y1, facing the pitch; u runs along it every uLen metres
function ringWall(B, d, y0, y1, uLen, sub = 10) {
  let s = 0;
  for (const pc of PIECES) {
    const n = pc.k === 'C' ? sub : 1, len = pieceLen(pc, d);
    for (let i = 0; i < n; i++) {
      const t0 = i / n, t1 = (i + 1) / n;
      const p0 = pt(pc, d, t0), p1 = pt(pc, d, t1);
      // (u runs against the path so writing reads left to right from the pitch)
      const u0 = -(s + len * t0) / uLen, u1 = -(s + len * t1) / uLen;
      const nm = pt(pc, d, (t0 + t1) / 2);
      quad(B, [p0[0], y0, p0[1]], [p1[0], y0, p1[1]], [p1[0], y1, p1[1]], [p0[0], y1, p0[1]], [-nm[2], 0, -nm[3]], [[u0, 0], [u1, 0], [u1, 1], [u0, 1]]);
    }
    s += len;
  }
}
// A flat band all round at height y from depth d0 to d1 (normal up, or down when under = true)
function ringFlat(B, y, d0, d1, under = false, sub = 10) {
  for (const pc of PIECES) {
    const n = pc.k === 'C' ? sub : 1;
    for (let i = 0; i < n; i++) {
      const t0 = i / n, t1 = (i + 1) / n;
      const a = pt(pc, d0, t0), b = pt(pc, d0, t1), c = pt(pc, d1, t1), dd = pt(pc, d1, t0);
      quad(B, [a[0], y, a[1]], [b[0], y, b[1]], [c[0], y, c[1]], [dd[0], y, dd[1]], [0, under ? -1 : 1, 0], [[0, 0], [1, 0], [1, 1], [0, 1]]);
    }
  }
}

// ---------- The build ----------
// o: { lite, time: 'night'|'day', home: club, away: club, homeKit, awayKit }
// Rugby posts: two uprights 5.6 m apart with the crossbar at 3 m, and thick pads round their feet in the home colours
function buildPosts(root, postMat, club, cA, cB) {
  const padTex = canvasTex(256, 512, (g, w, h) => {
    g.fillStyle = cA; g.fillRect(0, 0, w, h);
    g.fillStyle = cB; g.fillRect(0, h * 0.78, w, h * 0.06); g.fillRect(0, h * 0.1, w, h * 0.04);
    g.save(); g.translate(w / 2, h * 0.46); g.rotate(-Math.PI / 2);
    g.fillStyle = cB; g.textAlign = 'center'; g.textBaseline = 'middle';
    const name = (club.short || club.name || 'HOME').toUpperCase();
    fitText(g, name, h * 0.62, 96);
    g.fillText(name, 0, 4);
    g.restore();
  });
  const padMat = new THREE.MeshStandardMaterial({ map: padTex, roughness: 0.75 });
  const r = 0.085, H = RUGBY.POST_H;
  for (const s of [-1, 1]) {
    const parts = [];
    for (const zz of [-1, 1]) { const c = new THREE.CylinderGeometry(r * 0.8, r, H, 14); c.translate(0, H / 2, zz * RUGBY.POST_HALF); parts.push(c); }
    const bar = new THREE.CylinderGeometry(r * 0.9, r * 0.9, 2 * RUGBY.POST_HALF, 14); bar.rotateX(Math.PI / 2); bar.translate(0, RUGBY.BAR_H, 0); parts.push(bar);
    const posts = new THREE.Mesh(mergeGeometries(parts), postMat);
    posts.position.x = s * L;
    posts.castShadow = true;
    root.add(posts);
    for (const zz of [-1, 1]) {
      const pad = new THREE.Mesh(new THREE.BoxGeometry(0.62, 2.1, 0.62), padMat);
      pad.position.set(s * L + s * 0.06, 1.05, zz * RUGBY.POST_HALF);
      pad.rotation.y = s > 0 ? Math.PI : 0;
      pad.castShadow = true;
      root.add(pad);
    }
  }
}

export function buildStadium(scene, o = {}) {
  setDims(o.sport);
  const rugby = SPORT === 'rugby';
  const lite = !!o.lite;
  const night = o.time !== 'day';
  const homeClub = o.home || { id: 'HOM', name: 'Home', home: o.homeKit || ['#c8102e', '#ffffff', '#c8102e', '#ffffff', 0], crest: { symbol: '★' }, stadium: 'The Stadium' };
  const awayClub = o.away || { id: 'AWY', name: 'Away', home: o.awayKit || ['#1f5ad1', '#ffffff', '#1f5ad1', '#ffffff', 0], crest: { symbol: '★' } };
  const [homeA, homeB] = clubColours(homeClub);
  const [awayA, awayB] = clubColours(awayClub);
  const seatCol = seatColour(homeA, homeB);
  const seed = [...(homeClub.id || 'X')].reduce((a, c) => a * 31 + c.charCodeAt(0), 7) >>> 0;
  const R = rnd(seed || 99);
  const root = new THREE.Group();
  root.name = 'stadium';
  scene.add(root);
  const S = { root, nets: [], flags: [], crowd: null, boardTex: null, ribbonTex: null, screens: [], wavers: [], t: 0 };
  const tiers = lite ? TIERS_LITE : TIERS;
  const lastT = tiers[tiers.length - 1];
  const topOf = (T, i) => T.top0 + T.rise * i;
  const bowlTop = topOf(lastT, lastT.rows - 1);
  const backD = lastT.d0 + lastT.rows * lastT.rd;
  // the roof stays above every camera (the broadcast gantry is at 18.5 m, the end camera at 21 m)
  const roofH = Math.max(lite ? 25 : 0, bowlTop + 4.6), roofD0 = lite ? 5 : 6, roofD1 = backD + 1.5;
  S.roofH = roofH;

  // Sky
  const skyMat = new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false, fog: false,
    uniforms: { top: { value: new THREE.Color(night ? 0x02040b : 0x3d7cc9) }, mid: { value: new THREE.Color(night ? 0x0a1226 : 0x8fbbe8) }, low: { value: new THREE.Color(night ? 0x1a2036 : 0xd8e6f2) } },
    vertexShader: 'varying vec3 vP; void main() { vP = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: 'uniform vec3 top, mid, low; varying vec3 vP; void main() { float h = vP.y; vec3 c = h > 0.15 ? mix(mid, top, smoothstep(0.15, 0.7, h)) : mix(low, mid, smoothstep(-0.05, 0.15, h)); gl_FragColor = vec4(c, 1.0); }',
  });
  const sky = new THREE.Mesh(new THREE.SphereGeometry(480, 32, 16), skyMat);
  sky.renderOrder = -10;
  root.add(sky);

  // Lights: floodlit (night) or a high sun (day); a hemisphere for the bounce off the grass
  const hemi = new THREE.HemisphereLight(night ? 0xa8bce0 : 0xcfe3ff, 0x2c4a22, night ? 0.8 : 1.0);
  root.add(hemi);
  const key = new THREE.DirectionalLight(night ? 0xfff6e8 : 0xfff1d6, night ? 2.3 : 2.8);
  key.position.set(-30, 70, 38);
  key.castShadow = true;
  key.shadow.mapSize.set(2048, 2048);
  const sc = key.shadow.camera;
  sc.left = -(BX + 3); sc.right = BX + 3; sc.top = BZ + 6; sc.bottom = -(BZ + 6); sc.near = 20; sc.far = 170;
  key.shadow.bias = -0.0004; key.shadow.normalBias = 0.03;
  key.target.position.set(0, 0, 0);
  root.add(key, key.target);
  const fill = new THREE.DirectionalLight(night ? 0xdfe8ff : 0xffffff, night ? 1.0 : 0.6);
  fill.position.set(40, 50, -45);
  root.add(fill);
  S.key = key; S.hemi = hemi;

  // Ground: beyond the stadium, and the dark artificial turf between the boards and the stands
  const outer = new THREE.Mesh(new THREE.PlaneGeometry(700, 700), new THREE.MeshLambertMaterial({ color: night ? 0x07090c : 0x3a3f36 }));
  outer.rotation.x = -Math.PI / 2; outer.position.y = -0.06;
  root.add(outer);
  const apron = new THREE.Mesh(new THREE.PlaneGeometry(2 * X0 + 2, 2 * Z0 + 2), new THREE.MeshLambertMaterial({ color: night ? 0x1d3a22 : 0x2b5a31 }));
  apron.rotation.x = -Math.PI / 2; apron.position.y = -0.02;
  root.add(apron);

  // Grass: mown in stripes (a little lighter or darker as you look along or against the cut), a fine grain, big soft
  // patches of colour and some wear in the goalmouths
  const grassMap = grassTexture();
  const GX = 2 * BX + 1, GZ = 2 * BZ + 1;
  grassMap.repeat.set(GX / 2.6, GZ / 2.6);
  const grassMat = new THREE.MeshStandardMaterial({ color: night ? 0x3d802f : 0x40862f, roughness: 0.93, metalness: 0, map: grassMap });
  grassMat.onBeforeCompile = (sh) => {
    sh.vertexShader = sh.vertexShader.replace('void main() {', 'varying vec3 vW;\nvoid main() {').replace('#include <worldpos_vertex>', '#include <worldpos_vertex>\n vW = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    sh.fragmentShader = sh.fragmentShader.replace('void main() {', `varying vec3 vW;
      float gHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
      float gNoise(vec2 p) { vec2 i = floor(p), f = fract(p); vec2 u = f * f * (3.0 - 2.0 * f);
        return mix(mix(gHash(i), gHash(i + vec2(1.0, 0.0)), u.x), mix(gHash(i + vec2(0.0, 1.0)), gHash(i + vec2(1.0, 1.0)), u.x), u.y); }
      float gSq(float f) { float w = max(fwidth(f), 1e-4); return clamp((abs(fract(f) - 0.5) - 0.25) / w + 0.5, 0.0, 1.0); }
      void main() {`).replace('#include <map_fragment>', `#include <map_fragment>
      vec3 gV = normalize(cameraPosition - vW);
      float inside = step(abs(vW.x), ${((rugby ? RUGBY.DEAD : L) + 2.5).toFixed(2)}) * step(abs(vW.z), ${(W + 2.5).toFixed(2)});
      float band = gSq((vW.x + ${(rugby ? RUGBY.DEAD : L).toFixed(2)}) / ${rugby ? '10.0' : '10.5'});
      float crossB = gSq((vW.z + ${W.toFixed(2)}) / 13.6);
      float k = 0.055 + 0.07 * abs(gV.z);
      float shade = 1.0 - k * band - 0.022 * crossB;
      float nz = gNoise(vW.xz * 0.09) * 0.55 + gNoise(vW.xz * 0.37) * 0.3 + gNoise(vW.xz * 1.9) * 0.15;
      shade *= 0.93 + nz * 0.13;
      diffuseColor.rgb *= mix(0.9 * (0.95 + nz * 0.1), shade, inside);
      ${rugby ? `// wear: the scrum and maul ground in front of the posts, the lineout lanes and the centre spot
      float wear = exp(-pow((abs(vW.x) - ${(L - 6).toFixed(2)}) / 4.0, 2.0) - pow(vW.z / 9.0, 2.0)) * 0.32
        + exp(-pow((abs(vW.z) - ${(W - 8).toFixed(2)}) / 2.4, 2.0)) * exp(-pow(vW.x / 40.0, 2.0)) * 0.18
        + exp(-pow((abs(vW.x) - ${(L - 0.5).toFixed(2)}) / 1.2, 2.0) - pow(vW.z / 6.0, 2.0)) * 0.3
        + exp(-dot(vW.xz, vW.xz) / 2.0) * 0.2;` : `// wear: the goalmouths, the spots and the centre
      float wear = exp(-pow((abs(vW.x) - ${(L - 2.2).toFixed(2)}) / 2.6, 2.0) - pow(vW.z / 3.6, 2.0)) * 0.5
        + exp(-pow((abs(vW.x) - ${(L - P.SPOT).toFixed(2)}) / 0.7, 2.0) - pow(vW.z / 0.7, 2.0)) * 0.35
        + exp(-dot(vW.xz, vW.xz) / 2.5) * 0.22;`}
      wear *= 0.65 + nz * 0.7;
      diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.36, 0.3, 0.16) * (0.85 + nz * 0.3), clamp(wear, 0.0, 0.55));`);
  };
  const grass = new THREE.Mesh(new THREE.PlaneGeometry(GX, GZ), grassMat);
  grass.rotation.x = -Math.PI / 2;
  grass.receiveShadow = true;
  root.add(grass);
  S.grass = grass;

  // Markings
  const lineMat = new THREE.MeshStandardMaterial({ color: 0xeef1ec, roughness: 0.88, emissive: 0x222222, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
  const lines = new THREE.Mesh(rugby ? rugbyMarkings() : markings(), lineMat);
  lines.receiveShadow = true;
  root.add(lines);

  // Goals
  const postMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.35, metalness: 0.1 });
  const frameMat = new THREE.MeshStandardMaterial({ color: 0xbfc4c8, roughness: 0.5, metalness: 0.3 });
  const netTex = rugby ? null : netTexture();
  if (rugby) buildPosts(root, postMat, homeClub, homeA, homeB);
  for (const s of rugby ? [] : [-1, 1]) {
    const g = new THREE.Group();
    g.position.x = s * L;
    const parts = [];
    const r = P.POST_R;
    for (const zz of [-1, 1]) { const c = new THREE.CylinderGeometry(r, r, P.GOAL_H + r, 16); c.translate(0, (P.GOAL_H + r) / 2, zz * (P.GOAL_HALF + r)); parts.push(c); }
    const bar = new THREE.CylinderGeometry(r, r, 2 * (P.GOAL_HALF + 2 * r), 16); bar.rotateX(Math.PI / 2); bar.translate(0, P.GOAL_H + r / 2, 0); parts.push(bar);
    const goalMesh = new THREE.Mesh(mergeGeometries(parts), postMat);
    goalMesh.castShadow = true;
    g.add(goalMesh);
    const D = P.GOAL_D, fr = 0.025, fparts = [];
    const tube = (a, b) => { const v = new THREE.Vector3().subVectors(b, a), c = new THREE.CylinderGeometry(fr, fr, v.length(), 8); c.translate(0, v.length() / 2, 0); c.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), v.clone().normalize())); c.translate(a.x, a.y, a.z); fparts.push(c); };
    for (const zz of [-1, 1]) {
      const z = zz * (P.GOAL_HALF + r);
      tube(new THREE.Vector3(0, P.GOAL_H, z), new THREE.Vector3(s * D * 0.55, P.GOAL_H * 0.92, z));
      tube(new THREE.Vector3(s * D * 0.55, P.GOAL_H * 0.92, z), new THREE.Vector3(s * D, 0, z));
      tube(new THREE.Vector3(0, 0.02, z), new THREE.Vector3(s * D, 0.02, z));
    }
    tube(new THREE.Vector3(s * D, 0.02, -(P.GOAL_HALF + r)), new THREE.Vector3(s * D, 0.02, P.GOAL_HALF + r));
    g.add(new THREE.Mesh(mergeGeometries(fparts), frameMat));
    const netParts = [];
    const net = (pts, nrm, seg = [16, 8]) => {
      const [a, b, c, d] = pts;
      const geo = new THREE.PlaneGeometry(1, 1, seg[0], seg[1]);
      const pos = geo.attributes.position, uv = geo.attributes.uv, nr = geo.attributes.normal;
      const v = new THREE.Vector3();
      for (let i = 0; i < pos.count; i++) {
        const u = uv.getX(i), w = uv.getY(i);
        v.set(0, 0, 0).addScaledVector(a, (1 - u) * (1 - w)).addScaledVector(b, u * (1 - w)).addScaledVector(c, u * w).addScaledVector(d, (1 - u) * w);
        v.addScaledVector(nrm, Math.sin(u * Math.PI) * Math.sin(w * Math.PI) * 0.07);
        pos.setXYZ(i, v.x, v.y, v.z);
        nr.setXYZ(i, nrm.x, nrm.y, nrm.z);
        uv.setXY(i, u * a.distanceTo(b) / 0.5, w * a.distanceTo(d) / 0.5);
      }
      netParts.push(geo);
    };
    const hz = P.GOAL_HALF + r, H = P.GOAL_H;
    const V = (x, y, z) => new THREE.Vector3(x, y, z);
    net([V(s * D, 0, -hz), V(s * D, 0, hz), V(s * D * 0.55, H * 0.92, hz), V(s * D * 0.55, H * 0.92, -hz)], V(s, 0.45, 0).normalize(), [24, 10]);
    net([V(0, H, -hz), V(0, H, hz), V(s * D * 0.55, H * 0.92, hz), V(s * D * 0.55, H * 0.92, -hz)], V(0, 1, 0), [24, 6]);
    for (const zz of [-1, 1]) net([V(0, 0, zz * hz), V(s * D, 0, zz * hz), V(s * D * 0.55, H * 0.92, zz * hz), V(0, H, zz * hz)], V(0, 0, zz), [10, 10]);
    const netMat = new THREE.MeshStandardMaterial({ map: netTex, color: 0xf2f2f2, roughness: 0.9, transparent: true, alphaTest: 0.35, side: THREE.DoubleSide, depthWrite: true });
    const U = { uHit: { value: new THREE.Vector3(999, 0, 0) }, uHitT: { value: 9 }, uHitS: { value: 0 } };
    netMat.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, U);
      sh.vertexShader = sh.vertexShader.replace('void main() {', 'uniform vec3 uHit; uniform float uHitT, uHitS;\nvoid main() {').replace('#include <begin_vertex>', `#include <begin_vertex>
        vec3 wp = (modelMatrix * vec4(transformed, 1.0)).xyz;
        float dd = distance(wp, uHit);
        float wave = sin(uHitT * 16.0 - dd * 5.0) * exp(-uHitT * 3.2) * exp(-dd * dd * 0.9);
        float bulge = exp(-dd * dd * 2.2) * max(0.0, 1.0 - uHitT * 2.2);
        transformed += objectNormal * uHitS * (bulge * 0.55 + wave * 0.22);`);
    };
    const netMesh = new THREE.Mesh(mergeGeometries(netParts), netMat);
    netMesh.renderOrder = 1;
    g.add(netMesh);
    S.nets.push({ side: s, U });
    root.add(g);
  }

  // Corner flags in the home colours
  const poleMat = new THREE.MeshStandardMaterial({ color: 0xf0f0f0, roughness: 0.5 });
  const flagTex = canvasTex(64, 48, (g, w, h) => { g.fillStyle = homeA; g.fillRect(0, 0, w, h); g.fillStyle = homeB; g.beginPath(); g.moveTo(0, h); g.lineTo(w, 0); g.lineTo(w, h); g.closePath(); g.fill(); });
  const flagMat = new THREE.MeshStandardMaterial({ map: flagTex, roughness: 0.8, side: THREE.DoubleSide });
  // rugby: fourteen padded flags, at the ends of the try lines and dead-ball lines and level with the 22s and halfway
  const flagAt = rugby ? [] : [[-1, -1], [-1, 1], [1, -1], [1, 1]].map(([sx, sz]) => [sx * L, sz * W]);
  if (rugby) {
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) flagAt.push([sx * L, sz * W], [sx * RUGBY.DEAD, sz * W], [sx * RUGBY.L22, sz * (W + 2)]);
    for (const sz of [-1, 1]) flagAt.push([0, sz * (W + 2)]);
  }
  for (const [fx, fz] of flagAt) {
    const sx = Math.sign(fx) || 1, sz = Math.sign(fz);
    const pole = new THREE.Mesh(rugby ? new THREE.CylinderGeometry(0.06, 0.07, 1.4, 10) : new THREE.CylinderGeometry(0.018, 0.018, 1.55, 8), rugby ? flagMat : poleMat);
    pole.position.set(fx, rugby ? 0.7 : 0.775, fz);
    pole.castShadow = true;
    const flagG = new THREE.PlaneGeometry(0.42, 0.3, 6, 1); flagG.translate(0.21, 0, 0);
    const flag = new THREE.Mesh(flagG, flagMat);
    flag.position.set(fx, rugby ? 1.25 : 1.4, fz);
    if (rugby) flag.scale.setScalar(0.85);
    flag.castShadow = true;
    root.add(pole, flag);
    S.flags.push(flag);
  }

  // LED advertising boards round the pitch (the ball bounces off them: see BOARD_X/BOARD_Z in the ball physics)
  const segs = [];
  const sp = SPONSORS.slice().sort(() => R() - 0.5);
  segs.push({ t: (homeClub.name || 'HOME').toUpperCase(), bg: homeA, fg: homeB }, sp[0], { t: '2K POWER PLAY', bg: '#05070c', fg: '#35f0ff' }, sp[1], sp[2],
    { t: (homeClub.stadium || 'MATCHDAY').toUpperCase(), bg: homeB, fg: homeA }, sp[3], { t: o.league || 'POWER PLAY LEAGUE', bg: '#1a0b3a', fg: '#ffd21f' }, sp[4], sp[5]);
  const boardTex = canvasTex(2048, 64, (g, w, h) => {
    const seg = w / segs.length;
    segs.forEach((m, i) => {
      g.fillStyle = m.bg; g.fillRect(i * seg, 0, seg, h);
      g.fillStyle = m.fg; g.textAlign = 'center'; g.textBaseline = 'middle';
      fitText(g, m.t, seg - 26, 40);
      g.fillText(m.t, i * seg + seg / 2, h / 2 + 2);
    });
  }, { repeat: true });
  boardTex.wrapT = THREE.ClampToEdgeWrapping;
  const boardMat = new THREE.MeshStandardMaterial({ color: 0x1a1a1a, emissive: 0xffffff, emissiveMap: boardTex, emissiveIntensity: night ? 1.05 : 0.85, roughness: 0.6, map: boardTex });
  const boards = [];
  const board = (x0, z0, x1, z1, nx, nz) => {
    const len = Math.hypot(x1 - x0, z1 - z0);
    const geo = new THREE.BoxGeometry(len, BOARD_H, 0.18);
    const uv = geo.attributes.uv;
    for (let i = 0; i < uv.count; i++) uv.setX(i, uv.getX(i) * len / 34);
    geo.rotateY(Math.atan2(-(z1 - z0), x1 - x0));
    geo.translate((x0 + x1) / 2 + nx * 0.09, BOARD_H / 2, (z0 + z1) / 2 + nz * 0.09);
    boards.push(geo);
  };
  const gap = 6;
  board(-BX + gap, BZ, BX - gap, BZ, 0, 1);
  board(BX - gap, -BZ, -BX + gap, -BZ, 0, -1);
  for (const s of [-1, 1]) {
    board(s * BX, -BZ + gap, s * BX, -6, s, 0);
    board(s * BX, 6, s * BX, BZ - gap, s, 0);
    board(s * BX, -5.5, s * BX, 5.5, s, 0);
  }
  const boardMesh = new THREE.Mesh(mergeGeometries(boards), boardMat);
  boardMesh.castShadow = !lite;
  root.add(boardMesh);
  S.boardTex = boardTex;

  // ---------- The stands ----------
  const dim = night ? 0.78 : 1.0;
  const B = { seatT: batch(), seatB: batch(), stairs: batch(), dark: batch(), wall: batch(), front: batch(), fascia: batch(), ribbon: batch(), roof: batch(), roofEdge: batch(), lights: batch() };
  const fans = [];     // [x, y, z, size, group, light]
  const flagSpots = [];
  // the away fans' corner: the far half of the east end, behind a strip of empty seats with stewards
  const awayZone = (pc, a) => pc.k === 'E' && a < -9.5;
  const bufferZone = (pc, a) => pc.k === 'E' && a >= -9.5 && a < -7.5;
  const AISLES = { N: [-56, -42, -28, -14, 0, 14, 28, 42, 56], S: [-56, -42, -28, -14, 0, 14, 28, 42, 56], E: [-28, -14, 0, 14, 28], W: [-28, -14, 0, 14, 28] };
  const VOMS = { N: [-42, -14, 14, 42], S: [-42, -14, 14, 42], E: [-14, 14], W: [-14, 14] };
  tiers.forEach((T, ti) => {
    for (let i = 0; i < T.rows; i++) {
      const d = T.d0 + i * T.rd, d1 = d + T.rd, y = topOf(T, i);
      const yPrev = i === 0 ? (ti === 0 ? 0 : topOf(tiers[ti - 1], tiers[ti - 1].rows - 1)) : topOf(T, i - 1);
      const ds = d + T.rd * 0.55;            // the line the seats stand on
      const vomRow = ti === 0 && !lite && i >= 9 && i <= 12;
      // light on the fans: the front rows catch the floodlights, the back rows are under the roof
      const rowLight = (ti === 0 ? 1.0 - 0.3 * (i / T.rows) : 0.82 - 0.22 * (i / T.rows)) * (ds > roofD0 + 2 ? 0.92 : 1.0);
      for (const pc of PIECES) {
        if (pc.k === 'C') {
          // a curved corner: seats all along it
          const n = 10;
          for (let k = 0; k < n; k++) {
            const t0 = k / n, t1 = (k + 1) / n;
            const a0 = pt(pc, d, t0), a1 = pt(pc, d, t1), b0 = pt(pc, d1, t0), b1 = pt(pc, d1, t1), m = pt(pc, d, (t0 + t1) / 2);
            const L0 = pieceLen(pc, ds) * t0 / SEAT, L1 = pieceLen(pc, ds) * t1 / SEAT;
            quad(B.seatT, [a0[0], y, a0[1]], [a1[0], y, a1[1]], [b1[0], y, b1[1]], [b0[0], y, b0[1]], [0, 1, 0], [[L0, 0], [L1, 0], [L1, 1], [L0, 1]]);
            quad(i === 0 && ti === 0 ? B.front : (i === 0 ? B.fascia : B.seatB), [a0[0], yPrev, a0[1]], [a1[0], yPrev, a1[1]], [a1[0], y, a1[1]], [a0[0], y, a0[1]], [-m[2], 0, -m[3]], [[L0, 0], [L1, 0], [L1, 1], [L0, 1]]);
          }
          const len = pieceLen(pc, ds), cnt = Math.floor(len / (lite ? 0.7 : SEAT));
          for (let k = 0; k < cnt; k++) {
            const p = pt(pc, ds, (k + 0.5) / cnt);
            if (R() < 0.04) continue;
            fans.push([p[0], y, p[1], 0, 0, rowLight]);
          }
          continue;
        }
        // a straight side: blocks of seats between the aisles (and the vomitories in the lower tier)
        const [st, en] = SPAN[pc.k];
        const lo = Math.min(st, en), hi = Math.max(st, en);
        const cuts = [];
        for (const c of AISLES[pc.k]) {
          if (vomRow && VOMS[pc.k].includes(c)) cuts.push([c - 1.6, c + 1.6, 'dark']);
          else cuts.push([c - 0.6, c + 0.6, 'stairs']);
        }
        cuts.sort((p, q) => p[0] - q[0]);
        const spans = [];
        let a = lo;
        for (const [c0, c1, kind] of cuts) { if (c0 > a) spans.push([a, c0, 'seat']); spans.push([c0, c1, kind]); a = c1; }
        if (a < hi) spans.push([a, hi, 'seat']);
        const tOf = (al) => (al - st) / (en - st);
        for (const [s0, s1, kind] of spans) {
          const t0 = tOf(s0), t1 = tOf(s1);
          const a0 = pt(pc, d, t0), a1 = pt(pc, d, t1), b0 = pt(pc, d1, t0), b1 = pt(pc, d1, t1);
          const nIn = [-a0[2], 0, -a0[3]];
          const len = s1 - s0, n = Math.max(1, Math.floor(len / SEAT)), off = (len - n * SEAT) / 2;
          const u0 = -off / SEAT, u1 = (len - off) / SEAT;
          const tb = kind === 'seat' ? B.seatT : kind === 'stairs' ? B.stairs : B.dark;
          const rb = i === 0 && ti === 0 ? B.front : i === 0 ? B.fascia : kind === 'seat' ? B.seatB : kind === 'stairs' ? B.stairs : B.dark;
          quad(tb, [a0[0], y, a0[1]], [a1[0], y, a1[1]], [b1[0], y, b1[1]], [b0[0], y, b0[1]], [0, 1, 0], [[u0, 0], [u1, 0], [u1, 1], [u0, 1]]);
          const fl = pc.k === 'N' || pc.k === 'W' ? -1 : 1;           // read left to right from the pitch
          const fu0 = rb === B.front ? fl * (s0 + 200) / 32 : u0, fu1 = rb === B.front ? fl * (s1 + 200) / 32 : u1;
          quad(rb, [a0[0], yPrev, a0[1]], [a1[0], yPrev, a1[1]], [a1[0], y, a1[1]], [a0[0], y, a0[1]], nIn, [[fu0, 0], [fu1, 0], [fu1, 1], [fu0, 1]]);
          if (kind !== 'seat') continue;
          // fans on the seats
          const step = lite ? 0.7 : SEAT, cnt = Math.max(1, Math.floor(len / step)), off2 = (len - cnt * step) / 2;
          for (let k = 0; k < cnt; k++) {
            const al = s0 + off2 + (k + 0.5) * step;
            const p = pt(pc, ds, tOf(al));
            if (bufferZone(pc, al)) continue;
            const grp = awayZone(pc, al) ? 1 : (pc.k === 'W' && ti === 0 ? 3 : 0);
            if (R() < (grp === 0 ? 0.04 : 0.02)) continue;
            fans.push([p[0], y, p[1], 0, grp, rowLight]);
            // flags waved in the home end and the away corner (and a few along the sides)
            if (!lite && i % 3 === 1 && i < 16 && ((grp === 3 && R() < 0.012) || (grp === 1 && R() < 0.02) || (grp === 0 && R() < 0.0015))) flagSpots.push([p[0], y, p[1], grp, -p[2], -p[3]]);
          }
        }
      }
    }
  });
  // the walkway between the tiers, the fascia under the upper tier, the back wall and the roof
  if (!lite) {
    const T0 = tiers[0], T1 = tiers[1];
    const y0 = topOf(T0, T0.rows - 1), dEnd = T0.d0 + T0.rows * T0.rd;
    ringFlat(B.stairs, y0, dEnd, T1.d0);
    // LED ribbon round the fascia
    ringWall(B.ribbon, T1.d0 - 0.06, y0 + 0.75, y0 + 1.95, 64);
  }
  ringWall(B.wall, backD, bowlTop, roofH, 20);
  ringFlat(B.roof, roofH, roofD0, roofD1, true);
  ringFlat(B.roof, roofH + 1.2, roofD0, roofD1, false);
  ringWall(B.roofEdge, roofD0, roofH, roofH + 1.2, 20);
  ringWall(B.lights, roofD0 + 0.05, roofH - 0.55, roofH - 0.05, 20);

  // materials for the stands
  const seatBackTex = seatBackTexture(seatCol), seatTreadTex = seatTreadTexture(seatCol), stairTex = stairTexture();
  const frontTex = canvasTex(1024, 64, (g, w, h) => {
    // the wall at the front of the stands: the club's colours and its fans' banners
    g.fillStyle = homeA; g.fillRect(0, 0, w, h);
    g.fillStyle = homeB; g.fillRect(0, 0, w, 6); g.fillRect(0, h - 6, w, 6);
    const msgs = [`${homeClub.crest && homeClub.crest.symbol || ''} ${(homeClub.name || '').toUpperCase()} ${homeClub.crest && homeClub.crest.symbol || ''}`, (homeClub.stadium || '').toUpperCase(), 'TOGETHER WE RISE', `SINCE ${1880 + (seed % 60)}`];
    msgs.forEach((m, i) => {
      const x = (i + 0.5) * w / msgs.length;
      g.fillStyle = i % 2 ? homeB : '#ffffff';
      g.fillStyle = i % 2 ? homeB : (lightness(homeA) > 0.6 ? '#111111' : '#ffffff');
      g.textAlign = 'center'; g.textBaseline = 'middle';
      fitText(g, m, w / msgs.length - 30, 34);
      g.fillText(m, x, h / 2 + 2);
    });
  }, { repeat: true });
  const ribbonSegs = [{ t: (homeClub.short || homeClub.name || '').toUpperCase(), bg: homeA, fg: homeB }, sp[6], { t: `WELCOME TO ${(homeClub.stadium || 'THE STADIUM').toUpperCase()}`, bg: '#06080d', fg: homeA === '#ffffff' ? homeB : homeA }, sp[7], { t: '2K POWER PLAY', bg: '#05070c', fg: '#35f0ff' }, sp[8]];
  const ribbonTex = canvasTex(2048, 48, (g, w, h) => {
    const seg = w / ribbonSegs.length;
    ribbonSegs.forEach((m, i) => {
      g.fillStyle = m.bg; g.fillRect(i * seg, 0, seg, h);
      g.fillStyle = m.fg; g.textAlign = 'center'; g.textBaseline = 'middle';
      fitText(g, m.t, seg - 30, 30);
      g.fillText(m.t, i * seg + seg / 2, h / 2 + 2);
    });
  }, { repeat: true });
  ribbonTex.wrapT = THREE.ClampToEdgeWrapping;
  S.ribbonTex = ribbonTex;
  const M = {
    seatT: new THREE.MeshLambertMaterial({ map: seatTreadTex, color: new THREE.Color(dim * 0.9, dim * 0.9, dim * 0.9) }),
    seatB: new THREE.MeshLambertMaterial({ map: seatBackTex, color: new THREE.Color(dim, dim, dim) }),
    stairs: new THREE.MeshLambertMaterial({ map: stairTex, color: new THREE.Color(dim * 0.85, dim * 0.85, dim * 0.85) }),
    dark: new THREE.MeshBasicMaterial({ color: 0x040507 }),
    wall: new THREE.MeshLambertMaterial({ color: night ? 0x1b1f27 : 0x6b7380 }),
    front: new THREE.MeshLambertMaterial({ map: frontTex, color: new THREE.Color(dim, dim, dim) }),
    fascia: new THREE.MeshLambertMaterial({ color: night ? 0x22262e : 0x7d8590 }),
    ribbon: new THREE.MeshStandardMaterial({ color: 0x111111, map: ribbonTex, emissive: 0xffffff, emissiveMap: ribbonTex, emissiveIntensity: night ? 1.1 : 0.8, roughness: 0.7 }),
    roof: new THREE.MeshLambertMaterial({ color: night ? 0x0c0f15 : 0x9aa3ad, side: THREE.DoubleSide }),
    roofEdge: new THREE.MeshLambertMaterial({ color: night ? 0x3a4150 : 0xd5dae0 }),
    lights: new THREE.MeshBasicMaterial({ color: night ? 0xfff8ea : 0xc8cdd3, toneMapped: !night }),
  };
  for (const k of Object.keys(B)) {
    const geo = batchGeo(B[k]);
    if (!geo) continue;
    const mesh = new THREE.Mesh(geo, M[k]);
    mesh.matrixAutoUpdate = false;
    root.add(mesh);
  }

  // Floodlight glow along the roof edge
  if (night) {
    const glowTex = canvasTex(64, 64, (g, w, h) => {
      const gr = g.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, w / 2);
      gr.addColorStop(0, 'rgba(255,250,235,1)'); gr.addColorStop(0.18, 'rgba(255,246,225,0.55)'); gr.addColorStop(0.5, 'rgba(255,240,210,0.12)'); gr.addColorStop(1, 'rgba(255,240,210,0)');
      g.fillStyle = gr; g.fillRect(0, 0, w, h);
    });
    const gp = [];
    const len = ringLen(roofD0);
    let s = 0;
    for (const pc of PIECES) {
      const pl = pieceLen(pc, roofD0);
      for (let x = (6 - (s % 6)) % 6; x < pl; x += 6) { const p = pt(pc, roofD0 - 0.4, x / pl); gp.push(p[0], roofH - 0.4, p[1]); }
      s += pl;
    }
    void len;
    const gg = new THREE.BufferGeometry();
    gg.setAttribute('position', new THREE.Float32BufferAttribute(gp, 3));
    const glow = new THREE.Points(gg, new THREE.PointsMaterial({ map: glowTex, size: 9, sizeAttenuation: true, transparent: true, opacity: 0.6, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false }));
    glow.renderOrder = 5;
    root.add(glow);
  }

  // Big screens hanging under the roof at both ends (score and clock)
  for (const s of [-1, 1]) {
    const tex = canvasTex(512, 160, (g, w, h) => { g.fillStyle = '#000'; g.fillRect(0, 0, w, h); });
    const scr = new THREE.Mesh(new THREE.PlaneGeometry(16, 5), new THREE.MeshBasicMaterial({ map: tex, toneMapped: false }));
    scr.position.set(s * (X0 + roofD0 + 1.2), roofH - 4.2, 0);
    scr.rotation.y = -s * Math.PI / 2;
    const frameS = new THREE.Mesh(new THREE.BoxGeometry(16.8, 5.8, 0.6), new THREE.MeshLambertMaterial({ color: 0x0b0b0b }));
    frameS.position.copy(scr.position).addScaledVector(new THREE.Vector3(s, 0, 0), 0.35);
    frameS.rotation.y = scr.rotation.y;
    const hang = new THREE.Mesh(new THREE.BoxGeometry(0.15, 1.5, 0.15), M.wall);
    hang.position.set(scr.position.x + s * 0.35, roofH - 0.9, 0);
    root.add(frameS, scr, hang);
    S.screens.push(tex);
  }

  // Dugouts on the near touchline (home on the left), with both benches in them
  const dugMat = new THREE.MeshLambertMaterial({ color: 0x1b1f27 });
  const glassMat = new THREE.MeshStandardMaterial({ color: 0x9fc3dd, roughness: 0.1, metalness: 0.2, transparent: true, opacity: 0.35 });
  const zc = BZ + 1.7;
  const benchSpots = [];
  for (const sx of [-1, 1]) {
    const base = new THREE.Mesh(new THREE.BoxGeometry(11, 0.25, 2.4), dugMat);
    base.position.set(sx * 9, 0.12, zc);
    const roofDg = new THREE.Mesh(new THREE.BoxGeometry(11, 0.08, 2.6), glassMat);
    roofDg.position.set(sx * 9, 2.2, zc);
    const backDg = new THREE.Mesh(new THREE.BoxGeometry(11, 2.2, 0.1), dugMat);
    backDg.position.set(sx * 9, 1.1, zc + 1.25);
    const seats = new THREE.Mesh(new THREE.BoxGeometry(10.4, 0.45, 0.5), new THREE.MeshLambertMaterial({ color: sx < 0 ? seatCol : '#2d3340' }));
    seats.position.set(sx * 9, 0.47, zc + 0.75);
    root.add(base, roofDg, backDg, seats);
    for (let k = 0; k < 9; k++) benchSpots.push([sx * 9 - 4.6 + k * 1.15, 0.25, zc + 0.6, sx < 0 ? 4 : 5]);
    benchSpots.push([sx * 9 + 2, 0, BZ - 1.4, sx < 0 ? 7 : 8]);        // the managers in their technical areas
  }

  // ---------- The crowd ----------
  // stewards along the front of the stands (and a line of them facing the away fans), photographers behind the goals,
  // ball kids at the corners
  const extras = [];
  const frontLen = ringLen(-0.9);
  let sAcc = 0;
  for (const pc of PIECES) {
    const pl = pieceLen(pc, -0.9);
    if (pc.k !== 'C') {
      for (let x = 6; x < pl - 3; x += 13) {
        const p = pt(pc, -0.9, x / pl);
        if (pc.k === 'N' && Math.abs(p[0]) < 16) continue;
        extras.push([p[0], 0, p[1], 2]);
      }
    }
    sAcc += pl;
  }
  void frontLen; void sAcc;
  for (let i = 0; i < 5; i++) extras.push([X0 + 0.6 + i * 2.6, topOf(tiers[0], i * 3) + 0.0, -8.5, 2]);
  for (const s of [-1, 1]) for (let z = 9; z <= 29; z += 2.1) for (const sz of [-1, 1]) extras.push([s * (BX + 1.0), -0.2, sz * z, 6]);
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) extras.push([sx * (BX + 1.2), 0, sz * (BZ + 1.2), 2]);
  for (const b of benchSpots) extras.push(b);

  const nF = fans.length, nE = extras.length, n = nF + nE;
  const iPos = new Float32Array(n * 4), iC1 = new Float32Array(n * 3), iC2 = new Float32Array(n * 3), iSkin = new Float32Array(n * 3), iRnd = new Float32Array(n * 4), iMisc = new Float32Array(n * 2);
  const col = new THREE.Color(), c2 = new THREE.Color();
  const hA = new THREE.Color(homeA), hB = new THREE.Color(homeB), aA = new THREE.Color(awayA), aB = new THREE.Color(awayB);
  const NEUTRAL = ['#15171c', '#1f2430', '#2a2f3a', '#3a3f48', '#55504a', '#2b3a2e', '#4a2a2a', '#5d6470', '#8c929b', '#d9dcdf', '#1d2a44', '#40362c'].map((c) => new THREE.Color(c));
  const SKINS = ['#f3d2b3', '#e8b98f', '#d9a274', '#c68642', '#a0673a', '#8d5524', '#5c3a1e', '#3d2716'].map((c) => new THREE.Color(c));
  const HIVIS = [new THREE.Color('#d6ff1f'), new THREE.Color('#ff7a12')];
  const pickFan = (grp) => {
    const r = R();
    const [A, Bc] = grp === 1 ? [aA, aB] : [hA, hB];
    const share = grp === 3 ? [0.6, 0.8] : grp === 1 ? [0.56, 0.76] : [0.38, 0.52];
    if (r < share[0]) { col.copy(A); c2.copy(Bc); }
    else if (r < share[1]) { col.copy(Bc); c2.copy(A); }
    else { col.copy(NEUTRAL[Math.floor(R() * NEUTRAL.length)]); c2.copy(R() < 0.55 ? A : NEUTRAL[Math.floor(R() * NEUTRAL.length)]); }
    col.offsetHSL(0, 0, (R() - 0.5) * 0.06);
  };
  const put = (i, x, y, z, size, grp, light) => {
    iPos[i * 4] = x; iPos[i * 4 + 1] = y; iPos[i * 4 + 2] = z; iPos[i * 4 + 3] = size;
    iC1[i * 3] = col.r; iC1[i * 3 + 1] = col.g; iC1[i * 3 + 2] = col.b;
    iC2[i * 3] = c2.r; iC2[i * 3 + 1] = c2.g; iC2[i * 3 + 2] = c2.b;
    const sk = SKINS[Math.floor(R() * SKINS.length)];
    iSkin[i * 3] = sk.r; iSkin[i * 3 + 1] = sk.g; iSkin[i * 3 + 2] = sk.b;
    iRnd[i * 4] = R(); iRnd[i * 4 + 1] = R(); iRnd[i * 4 + 2] = R(); iRnd[i * 4 + 3] = grp;
    iMisc[i * 2] = light * (0.86 + R() * 0.22); iMisc[i * 2 + 1] = R() < 0.18 ? 0.6 + R() * 0.4 : R() * 0.35;
  };
  fans.forEach(([x, y, z, , grp, light], i) => { pickFan(grp); put(i, x, y, z, 0.9 + R() * 0.18, grp, light); });
  extras.forEach(([x, y, z, grp], j) => {
    if (grp === 2) { col.copy(HIVIS[j % 2]); c2.set('#c9cdd2'); }
    else if (grp === 6) { col.copy(HIVIS[1]); c2.set('#111111'); }
    else if (grp === 4 || grp === 5) { const k = grp === 4 ? hA : aA; col.copy(k).multiplyScalar(0.55); c2.copy(grp === 4 ? hB : aB); }
    else { col.set('#14161b'); c2.set('#2a2e36'); }
    put(nF + j, x, y, z, grp === 6 ? 0.95 : 1.0, grp, 1.0);
  });
  const quadG = new THREE.PlaneGeometry(1, 1);
  quadG.translate(0, 0.5, 0);
  const geo = new THREE.InstancedBufferGeometry();
  geo.index = quadG.index;
  geo.setAttribute('position', quadG.attributes.position);
  geo.setAttribute('uv', quadG.attributes.uv);
  geo.setAttribute('iPos', new THREE.InstancedBufferAttribute(iPos, 4));
  geo.setAttribute('iC1', new THREE.InstancedBufferAttribute(iC1, 3));
  geo.setAttribute('iC2', new THREE.InstancedBufferAttribute(iC2, 3));
  geo.setAttribute('iSkin', new THREE.InstancedBufferAttribute(iSkin, 3));
  geo.setAttribute('iRnd', new THREE.InstancedBufferAttribute(iRnd, 4));
  geo.setAttribute('iMisc', new THREE.InstancedBufferAttribute(iMisc, 2));
  geo.instanceCount = n;
  const atlas = crowdAtlas();
  atlas.generateMipmaps = true; atlas.minFilter = THREE.LinearMipmapLinearFilter;
  const CU = {
    uAtlas: { value: atlas }, uTexSize: { value: new THREE.Vector2(FW * FAN_FRAMES, FH) }, uFrames: { value: FAN_FRAMES },
    uT: { value: 0 }, uHype: { value: 0.2 }, uJump0: { value: 0 }, uJump1: { value: 0 }, uOoh: { value: 0 }, uScarf: { value: 0 },
    uWave: { value: 0 }, uWaveA: { value: 0 }, uBright: { value: night ? 0.92 : 1.0 },
  };
  const crowdMat = new THREE.ShaderMaterial({ uniforms: CU, vertexShader: crowdVS, fragmentShader: crowdFS });
  const crowd = new THREE.Mesh(geo, crowdMat);
  crowd.frustumCulled = false;
  root.add(crowd);
  S.crowd = { mesh: crowd, U: CU, count: n };

  // Flags waved in the stands
  if (flagSpots.length) {
    const FU = { uT: { value: 0 } };
    const designs = (A, Bc, sym) => [0, 1, 2].map((k) => canvasTex(128, 84, (g, w, h) => {
      g.fillStyle = A; g.fillRect(0, 0, w, h);
      g.fillStyle = Bc;
      if (k === 0) g.fillRect(w / 2, 0, w / 2, h);
      else if (k === 1) { for (let i = 0; i < 5; i += 2) g.fillRect(0, i * h / 5, w, h / 5); }
      else { g.beginPath(); g.moveTo(0, h); g.lineTo(w * 0.35, h); g.lineTo(w, 0); g.lineTo(w * 0.65, 0); g.closePath(); g.fill(); }
      if (sym) { g.font = '44px serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(sym, w / 2, h / 2 + 2); }
    }));
    const mats = (texs) => texs.map((t) => {
      const m = new THREE.MeshLambertMaterial({ map: t, side: THREE.DoubleSide });
      m.onBeforeCompile = (sh) => {
        sh.uniforms.uT = FU.uT;
        sh.vertexShader = sh.vertexShader.replace('void main() {', 'uniform float uT;\nvoid main() {').replace('#include <begin_vertex>', `#include <begin_vertex>
          float fx = clamp(position.x / 2.0, 0.0, 1.0);
          transformed.z += sin(position.x * 3.2 - uT * 7.5 + position.y * 1.3) * 0.16 * fx;
          transformed.y -= fx * fx * 0.18;`);
      };
      return m;
    });
    const homeM = mats(designs(homeA, homeB, homeClub.crest && homeClub.crest.symbol)), awayM = mats(designs(awayA, awayB, awayClub.crest && awayClub.crest.symbol));
    const clothG = new THREE.PlaneGeometry(2, 1.3, 12, 6); clothG.translate(1, 0, 0);
    const poleG = new THREE.CylinderGeometry(0.025, 0.025, 3, 6); poleG.translate(0, 1.5, 0);
    const poleM = new THREE.MeshLambertMaterial({ color: 0x777777 });
    for (const [x, y, z, grp] of flagSpots) {
      const g = new THREE.Group();
      g.position.set(x, y + 1.25, z);
      g.add(new THREE.Mesh(poleG, poleM));
      const cloth = new THREE.Mesh(clothG, (grp === 1 ? awayM : homeM)[Math.floor(R() * 3)]);
      cloth.position.y = 2.3;
      g.add(cloth);
      g.userData = { ph: R() * 6.28, sp: 1.1 + R() * 0.6, base: Math.atan2(-x, -z), away: grp === 1 };
      root.add(g);
      S.wavers.push(g);
    }
    S.flagU = FU;
  }

  // ---------- Per frame ----------
  let hype = 0.2, jump = [0, 0], ooh = 0, chantT = 40 + R() * 40, chant = 0, waveT = 90 + R() * 90, wave = 0, waveA = 0, calm = 0;
  S.update = (dt, t, info = {}) => {
    S.t += dt;
    for (const nt of S.nets) nt.U.uHitT.value += dt;
    S.flags.forEach((f, i) => { f.rotation.y = Math.sin(t * 2.3 + i) * 0.35 + 0.4; f.rotation.z = Math.sin(t * 5.1 + i * 2) * 0.05; });
    if (S.boardTex) S.boardTex.offset.x = (t * 0.03) % 1;
    if (S.ribbonTex) S.ribbonTex.offset.x = (-t * 0.008) % 1;
    const want = info.hype ?? 0.2;
    hype += (want - hype) * Math.min(1, dt * 1.5);
    for (const k of [0, 1]) jump[k] = Math.max(0, jump[k] - dt * 0.1);
    ooh = Math.max(0, ooh - dt * 0.45);
    // songs: every so often the loud ends hold their scarves up
    chantT -= dt;
    if (chantT <= 0) { chant = chant ? 0 : 1; chantT = chant ? 12 + R() * 8 : 50 + R() * 60; }
    // a wave round the ground when the game has been quiet for a while
    calm = want < 0.35 && !jump[0] && !jump[1] ? calm + dt : 0;
    waveT -= dt;
    if (!wave && waveT <= 0 && calm > 15) { wave = 1; waveA = Math.PI; }
    if (wave) { waveA -= dt * 0.75; if (waveA < -Math.PI * 3) { wave = 0; waveT = 150 + R() * 150; } if (!(want < 0.6)) { wave = 0; waveT = 60; } }
    const U = S.crowd.U;
    U.uT.value = t; U.uHype.value = hype; U.uJump0.value = Math.min(1, jump[0]); U.uJump1.value = Math.min(1, jump[1]);
    U.uOoh.value = Math.min(1, ooh); U.uScarf.value = chant; U.uWave.value = wave; U.uWaveA.value = waveA;
    if (S.flagU) {
      S.flagU.uT.value = t;
      for (const g of S.wavers) {
        const u = g.userData, j = Math.min(1, jump[u.away ? 1 : 0]);
        const sp2 = u.sp * (1 + j * 1.2);
        g.rotation.y = u.base + Math.sin(t * sp2 + u.ph) * (0.9 + j * 0.5);
        g.rotation.z = Math.sin(t * sp2 * 2 + u.ph) * 0.22;
        g.rotation.x = Math.cos(t * sp2 + u.ph) * 0.12;
      }
    }
  };
  S.celebrate = (side) => { jump[side] = 1.25; ooh = 0; };
  S.ooh = () => { ooh = 1; };
  S.netHit = (x, y, z, s) => {
    const nt = S.nets.find((q) => Math.sign(x) === q.side);
    if (!nt) return;
    nt.U.uHit.value.set(x, y, z);
    nt.U.uHitT.value = 0;
    nt.U.uHitS.value = Math.min(1, s / 18);
  };
  S.drawScreens = (home, away, score, clock) => {
    for (const tex of S.screens) {
      const cv = tex.userData.canvas, g = cv.getContext('2d');
      g.fillStyle = '#05070c'; g.fillRect(0, 0, cv.width, cv.height);
      g.fillStyle = home.color; g.fillRect(16, 26, 150, 108);
      g.fillStyle = away.color; g.fillRect(cv.width - 166, 26, 150, 108);
      g.textAlign = 'center'; g.textBaseline = 'middle';
      g.font = '900 44px "Arial Black", Impact, sans-serif';
      g.fillStyle = home.text; g.fillText(home.id, 91, 80);
      g.fillStyle = away.text; g.fillText(away.id, cv.width - 91, 80);
      g.fillStyle = '#ffffff'; g.font = '900 72px "Arial Black", Impact, sans-serif';
      g.fillText(`${score[0]} - ${score[1]}`, cv.width / 2, 70);
      g.fillStyle = '#35f0ff'; g.font = '700 30px Arial, sans-serif';
      g.fillText(clock, cv.width / 2, 130);
      tex.needsUpdate = true;
    }
  };
  S.dispose = () => {
    root.traverse((o2) => { if (o2.geometry) o2.geometry.dispose(); if (o2.material) (Array.isArray(o2.material) ? o2.material : [o2.material]).forEach((m) => { if (m.map) m.map.dispose(); if (m.uniforms && m.uniforms.uAtlas) m.uniforms.uAtlas.value.dispose(); m.dispose(); }); });
    scene.remove(root);
  };
  S.colours = { homeA, homeB, awayA, awayB, seat: seatCol };
  return S;
}
