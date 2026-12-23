// Loads optional custom 3D models and textures listed in /assets/assets.json.
// Everything here is optional: if a file is missing or fails to load, the game
// falls back to its built-in procedural graphics.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import * as SkeletonUtils from 'three/addons/utils/SkeletonUtils.js';
import { buildHair, scalpTint, FALLBACK_STYLE } from './hair.js';

const BASE = 'assets/';
const gltfLoader = new GLTFLoader();
const texLoader = new THREE.TextureLoader();

// Cosmetics from the Power Pass, set by main.js: shoes = [upper, sole] for the user's team, or null
export const cosmetics = { shoes: null };
export const custom = {
  manifest: {},
  ball: null,        // { scene }
  ballTexture: null, // THREE.Texture
  player: null,      // { scene, animations, cfg }
  courtTexture: null,
  courtModel: null,  // { scene, cfg }
  arenaModels: [],   // [{ scene, cfg }]
  credits: [],
  log: [],
};

function note(msg) { custom.log.push(msg); console.info('[assets]', msg); }
const url = (p) => BASE + p.split('/').map(encodeURIComponent).join('/');

async function loadGLTF(path) {
  const g = await gltfLoader.loadAsync(url(path));
  g.scene.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
  return g;
}

async function loadTex(path, repeat) {
  const t = await texLoader.loadAsync(url(path));
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  if (repeat) { t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(repeat[0], repeat[1]); }
  return t;
}

async function attempt(label, fn) {
  try { await fn(); note(`loaded ${label}`); }
  catch (e) { note(`could not load ${label}: ${e.message || e}`); }
}

export async function loadCustomAssets() {
  let m;
  try {
    const res = await fetch(BASE + 'assets.json', { cache: 'no-cache' });
    if (!res.ok) return custom;
    m = await res.json();
  } catch { return custom; }
  custom.manifest = m;
  custom.credits = Array.isArray(m.credits) ? m.credits : [];
  const jobs = [];
  if (m.ball?.model) jobs.push(attempt('ball model', async () => { custom.ball = { scene: (await loadGLTF(m.ball.model)).scene, cfg: m.ball }; }));
  if (m.ball?.texture) jobs.push(attempt('ball texture', async () => { custom.ballTexture = await loadTex(m.ball.texture); }));
  // Face textures with different facial hair (the model's own face has a goatee)
  if (m.player?.faces) jobs.push(attempt('faces', async () => {
    const out = {};
    await Promise.all(Object.entries(m.player.faces).map(async ([k, file]) => {
      const res = await fetch(url(file)); if (!res.ok) throw new Error(`${file}: ${res.status}`);
      out[k] = await createImageBitmap(await res.blob(), { imageOrientation: 'none' });
    }));
    custom.faces = out;
  }));
  if (m.player?.model) jobs.push(attempt('player model', async () => {
    const g = await loadGLTF(m.player.model);
    custom.player = { scene: g.scene, animations: g.animations, cfg: m.player };
  }));
  // Motion-captured upper-body clips (a jump shot and a dribble), layered over the procedural body. Only the motion is
  // stored (public/assets/anims), retargeted onto the player model from the original GLB files
  if (m.player?.overlays) jobs.push(attempt('animations', async () => {
    const out = {}, meta = {};
    await Promise.all(Object.entries(m.player.overlays).map(async ([k, spec]) => {
      // "anims/x.json", or { "file": "anims/x.json", "release": 0.5 } for the action clips (the second the ball leaves the hands)
      const file = typeof spec === 'string' ? spec : spec && spec.file;
      if (!file) return;
      const res = await fetch(url(file));
      if (!res.ok) throw new Error(`${file}: ${res.status}`);
      out[k] = THREE.AnimationClip.parse(await res.json());
      if (spec && typeof spec === 'object' && Number.isFinite(spec.release)) meta[k] = { release: spec.release };
    }));
    custom.overlays = out; custom.overlayMeta = meta;
  }));
  // Modelled hair styles: one mesh per style, plus the measurements of the head they were made on
  if (m.player?.hairStyles) jobs.push(attempt('hair styles', async () => {
    const g = await loadGLTF(m.player.hairStyles);
    const head = g.asset && g.asset.extras && g.asset.extras.head;
    if (!head) throw new Error('no head measurements');
    const styles = [];
    g.scene.updateMatrixWorld(true);
    g.scene.traverse((o) => {
      const k = /^style(\d+)$/.exec(o.name || '');
      if (!k || !o.isMesh) return;
      // Bake the node's transform (the quantized positions are scaled by it) and give the hair smooth normals
      const geo = o.geometry.clone();
      geo.applyMatrix4(o.matrixWorld);
      geo.computeVertexNormals();
      styles[Number(k[1])] = geo;
    });
    custom.hairStyles = { styles, head };
  }));
  if (m.shoes?.left && m.shoes?.right) jobs.push(attempt('shoes', async () => {
    const [l, r] = await Promise.all([loadGLTF(m.shoes.left), loadGLTF(m.shoes.right)]);
    l.scene.traverse((o) => { if (o.isMesh) { o.castShadow = false; o.frustumCulled = false; } });
    r.scene.traverse((o) => { if (o.isMesh) { o.castShadow = false; o.frustumCulled = false; } });
    custom.shoes = { left: l.scene, right: r.scene, cfg: m.shoes };
  }));
  if (m.court?.texture) jobs.push(attempt('court texture', async () => { custom.courtTexture = await loadTex(m.court.texture); }));
  if (m.court?.model) jobs.push(attempt('court model', async () => { custom.courtModel = { scene: (await loadGLTF(m.court.model)).scene, cfg: m.court }; }));
  // `arena` may be a single entry or have a `models` list
  const arenaList = [...(m.arena?.model ? [m.arena] : []), ...((m.arena?.models) || [])];
  arenaList.forEach((cfg, i) => {
    if (!cfg.model) return;
    jobs.push(attempt(`arena model ${i + 1}`, async () => { custom.arenaModels.push({ scene: (await loadGLTF(cfg.model)).scene, cfg }); }));
  });
  await Promise.all(jobs);
  return custom;
}

// Fit a model so its height equals `height` meters and its feet sit at y=0.
function fitToHeight(obj, height) {
  obj.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(obj);
  const size = box.getSize(new THREE.Vector3());
  if (size.y > 0) obj.scale.multiplyScalar(height / size.y);
  obj.updateMatrixWorld(true);
  const box2 = new THREE.Box3().setFromObject(obj);
  obj.position.y -= box2.min.y;
}

// Which player color a material should take: tint map { materialNameContains: 'jersey'|'trim'|'skin'|'hair'|'shoe' }
function tintColor(player, kind) {
  switch (kind) {
    case 'jersey': return player.team.jerseyColor;
    case 'trim': return player.team.trimColor;
    case 'shorts': return player.team.shortsColor || player.team.jerseyColor;
    case 'skin': return player.data.skin;
    case 'hair': return player.data.hairStyle === 0 ? player.data.skin : player.data.hair; // style 0 = bald
    case 'shoe': return player.sport === 'soccer' || player.sport === 'golf' ? (player.data.shoeUpper || '#111111') : player.index % 2 ? '#ffffff' : player.team.data.secondary;
    default: return null;
  }
}

// ---------- Skeleton helpers ----------
// Works with different skeletons. Names are reduced to letters only ("CC_Base_L_Upperarm_050" -> "lupperarm",
// "UpperArm.L" -> "upperarml"), so both the Quaternius-style and Character-Creator-style rigs are recognised.
const BONE_KEYS = {
  upperarml: 'uaL', lowerarml: 'laL', upperarmr: 'uaR', lowerarmr: 'laR', upperlegl: 'ulL', lowerlegl: 'llL', upperlegr: 'ulR', lowerlegr: 'llR',
  lupperarm: 'uaL', lforearm: 'laL', rupperarm: 'uaR', rforearm: 'laR', lthigh: 'ulL', lcalf: 'llL', rthigh: 'ulR', rcalf: 'llR',
  head: 'head', headend: 'headEnd', torso: 'torso',
  lfoot: 'ftL', rfoot: 'ftR', footl: 'ftL', footr: 'ftR', spine: 'chest',
};
// The bone a limb points toward (its "child"), by name. Rigs with twist bones have several children, so the first one is not reliable.
const BONE_CHILD = { lupperarm: 'lforearm', lforearm: 'lhand', rupperarm: 'rforearm', rforearm: 'rhand', lthigh: 'lcalf', lcalf: 'lfoot', rthigh: 'rcalf', rcalf: 'rfoot' };
const boneId = (name) => name.toLowerCase().replace(/^cc_base_/, '').replace(/_\d+$/, '').replace(/[^a-z]/g, '');

function findBones(model) {
  const b = {};
  const byId = {};
  model.traverse((o) => {
    if (!o.isBone) return;
    const id = boneId(o.name);
    if (!byId[id]) byId[id] = o;
    const key = BONE_KEYS[id];
    if (key && (!b[key] || key === 'chest')) b[key] = o; // the chest is the topmost spine bone
  });
  for (const k of Object.keys(b)) {
    const bone = b[k];
    const named = byId[BONE_CHILD[boneId(bone.name)]];
    // The next real joint down the limb. This rig puts a helper node ("...scaleCompensation") between every bone and its child,
    // so the joint is found by name and checked to be somewhere below this bone, instead of assuming it is a direct child.
    let below = false;
    for (let n = named; n && !below; n = n.parent) if (n === bone) below = true;
    const child = below ? named : bone.children.find((c) => c.isBone && c.position.lengthSq() > 1e-8) || bone.children[0];
    bone.userData.rest = child && child.position.lengthSq() > 1e-8 ? child.position.clone().normalize() : new THREE.Vector3(0, 1, 0);
    bone.userData.child = child || null;   // the next joint down the limb: its world position gives the bone's current direction
  }
  return b;
}

// Colour for the model's own scalp hair, depending on the hair style
function scalpColor(data) {
  const kind = scalpTint(data.hairStyle ?? 2);
  if (kind === 'skin') return data.skin;
  if (kind === 'buzz') return '#' + new THREE.Color(data.skin).lerp(new THREE.Color(data.hair), 0.55).getHexString();
  return data.hair;
}

// Put styled hair on the model's head bone so it follows the head
// A modelled hair style, fitted to this model's head: eye height, the top of the skull and the skull's width and depth above
// the eyes are matched to the head the styles were made on
function attachModelHair(holder, model, bones, data, geo) {
  const H = custom.hairStyles.head;
  let headMesh = null; const eyes = [];
  model.traverse((o) => {
    if (!o.isMesh) return;
    const n = ((Array.isArray(o.material) ? o.material[0] : o.material).name || '');
    if (!headMesh && /skin_head/i.test(n)) headMesh = o;
    if (/^Std_Eye_[LR]$/i.test(n)) eyes.push(o);
  });
  if (!headMesh || !eyes.length) return false;
  const eyeY = eyes.reduce((a, e) => a + new THREE.Box3().setFromObject(e).getCenter(new THREE.Vector3()).y, 0) / eyes.length;
  const pos = headMesh.geometry.attributes.position, v = new THREE.Vector3();
  let top = -1e9; const sl = { minX: 1e9, maxX: -1e9, minZ: 1e9, maxZ: -1e9 };
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i).applyMatrix4(headMesh.matrixWorld);
    top = Math.max(top, v.y);
    if (v.y < eyeY) continue;
    sl.minX = Math.min(sl.minX, v.x); sl.maxX = Math.max(sl.maxX, v.x); sl.minZ = Math.min(sl.minZ, v.z); sl.maxZ = Math.max(sl.maxZ, v.z);
  }
  const sy = (top - eyeY) / H.top, sx = (sl.maxX - sl.minX) / 2 / H.halfW, sz = (sl.maxZ - sl.minZ) / 2 / H.halfD;
  if (!(sy > 0 && sx > 0 && sz > 0)) return false;
  // Mostly uniform (a style keeps its shape), a little per axis so it hugs this skull; a touch larger so the scalp never pokes through
  const avg = (sx + sy + sz) / 3, clamp = (s) => Math.min(avg * 1.12, Math.max(avg * 0.9, s)) * 1.035;
  const mesh = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color: data.hair || '#1a1a1a', roughness: 0.72, metalness: 0, side: THREE.DoubleSide }));
  mesh.scale.set(clamp(sx), clamp(sy), clamp(sz));
  mesh.position.set((sl.minX + sl.maxX) / 2, eyeY, (sl.minZ + sl.maxZ) / 2);
  mesh.castShadow = false; mesh.frustumCulled = false;
  const hair = new THREE.Group();
  hair.add(mesh);
  holder.add(hair);
  holder.updateMatrixWorld(true);
  bones.head.attach(hair);
  return true;
}

function attachHair(holder, model, bones, data, cfg = {}) {
  if (!bones.head) return;
  let style = data.hairStyle ?? 2;
  // A model with its own hair mesh uses it for the Short style
  if (cfg.hairMesh && style === 2) return;
  holder.updateMatrixWorld(true);
  if (style >= 3 && custom.hairStyles) {
    const geo = custom.hairStyles.styles[style - 3];
    if (geo && attachModelHair(holder, model, bones, data, geo)) return;
  }
  style = FALLBACK_STYLE(style);   // the built-in styles when the hair models are missing
  // Fit the hair to the real skull, measured from the model's head mesh (the top of the head, not the jaw)
  let dims = null, center = null, headMesh = null;
  model.traverse((o) => {
    if (headMesh || !o.isMesh) return;
    const mat = Array.isArray(o.material) ? o.material[0] : o.material;
    if (/skin_head/i.test((mat && mat.name) || '')) headMesh = o;
  });
  if (headMesh) {
    // Measure the cranium from the vertices of the upper head (the top ~40%: forehead and skull, no nose or jaw)
    const box = new THREE.Box3().setFromObject(headMesh);
    const pos = headMesh.geometry.attributes.position, v = new THREE.Vector3();
    const yCut = box.max.y - (box.max.y - box.min.y) * 0.4;
    const hi = { minX: 1e9, maxX: -1e9, minZ: 1e9, maxZ: -1e9 };
    let foreheadMaxZ = -1e9;
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i).applyMatrix4(headMesh.matrixWorld);
      if (v.y < yCut) continue;
      hi.minX = Math.min(hi.minX, v.x); hi.maxX = Math.max(hi.maxX, v.x);
      hi.minZ = Math.min(hi.minZ, v.z); hi.maxZ = Math.max(hi.maxZ, v.z);
      if (v.y > box.max.y - 0.06) foreheadMaxZ = Math.max(foreheadMaxZ, v.z);
    }
    const ry = (box.max.y - box.min.y) * 0.43;
    const rx = (hi.maxX - hi.minX) / 2;
    const rz = (hi.maxZ - hi.minZ) / 2;
    dims = { rx, ry, rz };
    center = new THREE.Vector3((hi.minX + hi.maxX) / 2, box.max.y - ry, (hi.minZ + hi.maxZ) / 2);
  } else {
    // No head mesh to measure: estimate from the head bone and the top of the model
    const a = bones.head.getWorldPosition(new THREE.Vector3());
    const top = new THREE.Box3().setFromObject(model).max.y;
    const r = (top - a.y) * 0.56;
    if (!(r > 0.01)) return;
    dims = { rx: r, ry: r, rz: r };
    center = new THREE.Vector3(a.x, a.y + r * 0.9, a.z);
  }
  const hair = buildHair(style, data.hair, dims.ry, { cap: !!cfg.hairMesh, skin: data.skin, dims });
  if (!hair.children.length) return;
  hair.position.copy(center);
  hair.rotation.y = model.rotation.y;
  holder.add(hair);
  holder.updateMatrixWorld(true);
  bones.head.attach(hair);
}

// ---------- Player looks: facial hair, socks, wristbands, an arm sleeve, the jersey's cut ----------
// Every player gets a look from their name, so it never changes between games: no beard, the model's goatee, or a short beard;
// crew or low socks in the team's sock colour; wristbands; sometimes a shooting sleeve. They are drawn in the skin and kit
// shaders from the model's T-pose positions (centimetres), so they cost no extra meshes or draw calls.
const hashStr = (s) => { let h = 2166136261; for (const ch of String(s)) { h ^= ch.charCodeAt(0); h = Math.imul(h, 16777619); } return h >>> 0; };
export function lookOf(data, teamData) {
  const h = hashStr(`${data.first || ''}|${data.last || ''}|${data.number ?? ''}|${data.skin || ''}|${data.hair || ''}`);
  const h2 = hashStr(`${h}:look`);
  const r = (x, k) => ((x >>> k) & 255) / 255;
  const t = hashStr((teamData && (teamData.id || teamData.name)) || '');
  const beard = data.beard != null ? data.beard : r(h, 0) < 0.45 ? 0 : r(h, 0) < 0.72 ? 1 : 2;
  return {
    beard,
    socks: r(h, 8) < 0.2 ? 'low' : 'crew',
    sockStyle: ['white', 'black', 'team'][t % 3],
    wrist: r(h, 16) < 0.3 ? 2 : r(h, 16) < 0.45 ? 1 : 0,          // 0 none, 1 one wrist, 2 both
    sleeve: r(h2, 0) < 0.13 ? (r(h2, 8) < 0.5 ? 1 : -1) : 0,       // which arm wears a shooting sleeve
    sleeveColor: r(h2, 16) < 0.55 ? 'black' : 'white',
  };
}
const faceMaps = new Map();
function faceMap(orig, variant) {
  const img = custom.faces && custom.faces[variant];
  if (!orig || !img) return orig;
  const key = `${orig.uuid}|${variant}`;
  if (!faceMaps.has(key)) { const t = orig.clone(); t.image = img; t.source = new THREE.Source(img); t.needsUpdate = true; faceMaps.set(key, t); }
  return faceMaps.get(key);
}
const linColor = (hex) => new THREE.Color(hex);
const KIT_WHITE = '#e4e5e8', KIT_BLACK = '#1b1c20';
// Soccer kits: a shirt with short sleeves (and a pattern), socks pulled up to the knee, the keeper's long sleeves and gloves.
// pattern: 0 plain, 1 stripes, 2 hoops, 3 sash, 4 halves, 5 pinstripes (the clubs' kit lists use the same numbers)
function kitCol(hex) {
  const c = new THREE.Color(hex), hsl = {};
  c.getHSL(hsl, THREE.SRGBColorSpace);
  if (hsl.l > 0.86) c.setHSL(hsl.h, hsl.s, 0.86, THREE.SRGBColorSpace);
  return c;
}
function addSoccerLook(mat, part, player) {
  const team = player.team || {};
  const linColor = kitCol;
  const U = {
    uSock: { value: linColor(team.sockColor || '#ffffff') }, uStripe: { value: linColor(team.trimColor || '#ffffff') },
    uTrim: { value: linColor(team.trimColor || '#ffffff') }, uPat: { value: team.pattern || 0 }, uPat2: { value: linColor(team.patternColor || team.trimColor || '#ffffff') },
    uLong: { value: player.keeper ? 1 : 0 }, uSleeve: { value: linColor(team.jerseyColor || '#888888') }, uGlove: { value: linColor(team.gloveColor || '#f4f4f4') },
  };
  const frag = {
    leg: `
      float lookCloth = 0.0;
      if (vBind.y < 45.5) {
        float side = vBind.x > 0.0 ? 1.0 : -1.0;
        float rib = 0.93 + 0.07 * sin(atan(vBind.z, vBind.x - side * 8.0) * 30.0);
        diffuseColor.rgb = uSock * rib;
        if ((vBind.y > 40.6 && vBind.y < 41.9) || (vBind.y > 43.0 && vBind.y < 44.3)) diffuseColor.rgb = uStripe;
        lookCloth = 1.0;
      }`,
    arm: `
      float lookCloth = 0.0;
      float ax = abs(vBind.x);
      if (uLong < 0.5 && ax > 15.5 && ax < 33.5) discard;                 // under the shirt's sleeve
      if (uLong > 0.5 && ax < 64.0) { diffuseColor.rgb = ax > 62.0 ? uTrim : uSleeve; lookCloth = 1.0; }
      if (uLong > 0.5 && ax >= 64.0) { diffuseColor.rgb = uGlove * (0.9 + 0.1 * sin(vBind.x * 2.5 + vBind.z * 2.0)); lookCloth = 1.0; }`,
    jersey: `
      float lookCloth = 0.0;
      float jx = abs(vBind.x);
      float pat = 0.0;
      if (uPat > 0.5 && uPat < 1.5) pat = step(0.5, fract((vBind.x + 104.0) / 16.0));
      else if (uPat > 1.5 && uPat < 2.5) pat = step(0.5, fract(vBind.y / 19.0));
      else if (uPat > 2.5 && uPat < 3.5) pat = 1.0 - step(6.5, abs(vBind.x * 0.85 + (vBind.y - 124.0) * 0.8));
      else if (uPat > 3.5 && uPat < 4.5) pat = step(0.0, vBind.x);
      else if (uPat > 4.5) pat = step(0.84, fract((vBind.x + 102.5) / 5.0));
      if (jx > 19.0 && (uPat < 3.5 || uPat > 4.5)) pat = 0.0;            // plain sleeves (halves carry on down the arm)
      diffuseColor.rgb = mix(diffuseColor.rgb, uPat2, pat);
      if (jx > 35.6) diffuseColor.rgb = uTrim;                            // the cuffs`,
    shorts: `
      float lookCloth = 0.0;
      if (abs(vBind.x) > 18.3 && vBind.y < 100.0) diffuseColor.rgb = uTrim;`,
  }[part];
  mat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, U);
    sh.vertexShader = sh.vertexShader.replace('void main() {', 'varying vec3 vBind;\nvoid main() {').replace('#include <begin_vertex>', '#include <begin_vertex>\n  vBind = position;');
    sh.fragmentShader = sh.fragmentShader
      .replace('void main() {', 'varying vec3 vBind;\nuniform vec3 uSock, uStripe, uTrim, uPat2, uSleeve, uGlove;\nuniform float uPat, uLong;\nvoid main() {')
      .replace('#include <map_fragment>', `#include <map_fragment>\n${frag}`)
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\n  roughnessFactor = mix(roughnessFactor, 0.95, lookCloth);');
  };
  mat.customProgramCacheKey = () => `soccer-${part}`;
  if (part === 'jersey') mat.side = THREE.DoubleSide;
}

// Golf clothes: a polo shirt (short sleeves, a collar and cuffs in the trim colour, sometimes a chest band or stripes),
// full-length trousers with a belt, and short socks above the shoes.
// pattern: 0 plain, 1 stripes, 2 a chest band, 3 pinstripes, 4 colour-blocked shoulders
function addGolfLook(mat, part, player) {
  const team = player.team || {};
  const U = {
    uShirt: { value: kitCol(team.jerseyColor || '#ffffff') }, uTrim: { value: kitCol(team.trimColor || '#1b1c20') },
    uPants: { value: kitCol(team.shortsColor || '#2b2f38') }, uSock: { value: kitCol(team.sockColor || '#f2f2f2') },
    uBelt: { value: kitCol(team.beltColor || '#17171a') }, uPat: { value: team.pattern || 0 }, uPat2: { value: kitCol(team.patternColor || team.trimColor || '#1b1c20') },
  };
  const frag = {
    leg: `
      float lookCloth = 0.0;
      if (vBind.y > 11.5) {
        // trousers to the ankle, with a soft fold or two where they break over the shoe and behind the knee
        float fold = 0.94 + 0.04 * sin(vBind.y * 0.9 + vBind.z * 0.3) + 0.03 * smoothstep(18.0, 12.0, vBind.y);
        diffuseColor.rgb = uPants * fold;
        lookCloth = 1.0;
      } else if (vBind.y > 6.0) { diffuseColor.rgb = uSock; lookCloth = 1.0; }`,
    arm: `
      float lookCloth = 0.0;
      float ax = abs(vBind.x);
      if (ax > 15.5 && ax < 33.5) discard;                                // under the polo's sleeve`,
    jersey: `
      float lookCloth = 0.0;
      float jx = abs(vBind.x);
      float pat = 0.0;
      if (uPat > 0.5 && uPat < 1.5) pat = step(0.62, fract(vBind.y / 7.5));
      else if (uPat > 1.5 && uPat < 2.5) pat = step(abs(vBind.y - 128.0), 4.5);
      else if (uPat > 2.5 && uPat < 3.5) pat = step(0.86, fract(vBind.y / 3.4));
      else if (uPat > 3.5) pat = step(141.0, vBind.y + jx * 0.35);
      if (jx > 19.0 && uPat < 3.5) pat = 0.0;                             // plain sleeves
      diffuseColor.rgb = mix(uShirt, uPat2, pat);
      if (jx > 31.8) diffuseColor.rgb = uTrim;                            // the cuffs
      if (vBind.y > 151.2 && jx < 9.0) diffuseColor.rgb = uTrim;          // the collar
      if (vBind.z > 0.0 && jx < 1.6 && vBind.y > 138.0 && vBind.y < 151.2) diffuseColor.rgb = uShirt * 0.82;   // the placket
      lookCloth = 1.0;`,
    shorts: `
      float lookCloth = 1.0;
      diffuseColor.rgb = uPants * (0.95 + 0.04 * sin(vBind.y * 0.8 + vBind.x * 0.2));
      if (vBind.y > 102.8) {
        diffuseColor.rgb = uBelt;                                         // the belt, with its buckle at the front
        if (vBind.z > 0.0 && abs(vBind.x) < 2.6) diffuseColor.rgb = vec3(0.72, 0.7, 0.62);
      }`,
  }[part];
  // the model's thighs are its shorts and its lower legs are bare skin: for trousers, the lower leg is pushed out into a
  // straight trouser leg (breaking over the shoe) and the bottom of the shorts drawn in to meet it at the knee
  const shapeHead = `
    vec2 golfAxis(vec3 p, float x) { return vec2(x * (p.x >= 0.0 ? 1.0 : -1.0), -4.0); }
    vec3 golfShape(vec3 p, out vec2 nd, out float k) {
      nd = vec2(0.0, 1.0); k = 0.0;
      ${part === 'leg' ? `
      vec2 ax = golfAxis(p, 8.3), d = p.xz - ax;
      float r0 = length(d);
      if (r0 > 0.01) nd = d / r0;
      float tr = mix(6.4, 7.5, smoothstep(14.0, 56.0, p.y)) + 0.45 * (1.0 - smoothstep(10.5, 15.0, p.y));
      k = smoothstep(9.8, 12.2, p.y);
      p.xz = mix(p.xz, ax + nd * mix(tr, r0, 0.12), k);` : part === 'shorts' ? `
      vec2 ax = golfAxis(p, 9.1), d = p.xz - ax;
      float r0 = length(d);
      if (r0 > 0.01) nd = d / r0;
      float pull = (1.0 - smoothstep(57.0, 78.0, p.y)) * step(0.3, abs(p.x));
      p.xz = mix(p.xz, ax + nd * min(r0, 8.1), pull * 0.85);
      k = pull * 0.5;` : ''}
      return p;
    }`;
  mat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, U);
    const shape = part === 'leg' || part === 'shorts';
    sh.vertexShader = sh.vertexShader.replace('void main() {', `varying vec3 vBind;\n${shape ? shapeHead : ''}\nvoid main() {`);
    if (shape) {
      sh.vertexShader = sh.vertexShader
        .replace('#include <beginnormal_vertex>', '#include <beginnormal_vertex>\n  { vec2 nd; float k; golfShape(position, nd, k); objectNormal = normalize(mix(objectNormal, vec3(nd.x, 0.0, nd.y), k)); }')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\n  vBind = position;\n  { vec2 nd; float k; transformed = golfShape(position, nd, k); }');
    } else sh.vertexShader = sh.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\n  vBind = position;');
    sh.fragmentShader = sh.fragmentShader
      .replace('void main() {', 'varying vec3 vBind;\nuniform vec3 uShirt, uTrim, uPants, uSock, uBelt, uPat2;\nuniform float uPat;\nvoid main() {')
      .replace('#include <map_fragment>', `#include <map_fragment>\n${frag}`)
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\n  roughnessFactor = mix(roughnessFactor, 0.95, lookCloth);');
  };
  mat.customProgramCacheKey = () => `golf-${part}`;
  if (part === 'jersey') mat.side = THREE.DoubleSide;
}

// part: 'leg' | 'arm' | 'jersey' | 'shorts'
function addLook(mat, part, look, player) {
  if (player.sport === 'soccer') { addSoccerLook(mat, part, player); return; }
  if (player.sport === 'golf') { addGolfLook(mat, part, player); return; }
  const team = player.team || {};
  const sock = look.sockStyle === 'white' ? KIT_WHITE : look.sockStyle === 'black' ? KIT_BLACK : (team.jerseyColor || KIT_WHITE);
  const trim = team.trimColor || '#35f0ff';
  const U = {
    uSock: { value: linColor(sock) }, uSockTop: { value: look.socks === 'low' ? 13.5 : 29 }, uStripe: { value: linColor(trim) }, uStripeOn: { value: look.socks === 'crew' && look.sockStyle !== 'team' ? 1 : 0 },
    uWrist: { value: linColor(look.sockStyle === 'black' ? KIT_BLACK : look.sockStyle === 'white' ? KIT_WHITE : trim) }, uWristMask: { value: look.wrist },
    uSleeve: { value: linColor(look.sleeveColor === 'black' ? KIT_BLACK : KIT_WHITE) }, uSleeveSide: { value: look.sleeve },
    uTrim: { value: linColor(trim) },
  };
  const frag = {
    leg: `
      float lookCloth = 0.0;
      if (vBind.y < uSockTop) {
        float side = vBind.x > 0.0 ? 1.0 : -1.0;
        float rib = 0.92 + 0.08 * sin(atan(vBind.z, vBind.x - side * 8.0) * 30.0);
        diffuseColor.rgb = uSock * rib;
        if (uStripeOn > 0.5 && vBind.y > uSockTop - 4.2 && vBind.y < uSockTop - 2.2) diffuseColor.rgb = uStripe;
        lookCloth = 1.0;
      }`,
    arm: `
      float lookCloth = 0.0;
      float ax = abs(vBind.x);
      bool wristL = vBind.x > 0.0 ? uWristMask > 0.5 : uWristMask > 1.5;
      if (wristL && ax > 62.0 && ax < 68.5) { diffuseColor.rgb = uWrist * (0.93 + 0.07 * sin(vBind.x * 6.0)); lookCloth = 1.0; }
      if (uSleeveSide != 0.0 && vBind.x * uSleeveSide > 21.0 && vBind.x * uSleeveSide < 66.5) { diffuseColor.rgb = uSleeve; lookCloth = 1.0; }`,
    jersey: `
      float lookCloth = 0.0;
      float jx = abs(vBind.x);
      // sleeveless: the sleeves are cut off where the arm starts (the model's shoulder skin ends there, so the jersey
      // keeps covering it and no seam shows), with a thin trim round each armhole
      if (jx > 18.2 && vBind.y > 139.5) discard;
      if (jx > 17.35 && vBind.y > 138.5) diffuseColor.rgb = uTrim;
      if (vBind.y > 153.6) diffuseColor.rgb = uTrim;                       // and round the neck`,
    shorts: `
      float lookCloth = 0.0;
      if (abs(vBind.x) > 17.2 && vBind.y < 100.0) diffuseColor.rgb = uTrim;   // a side panel down each leg`,
  }[part];
  mat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, U);
    sh.vertexShader = sh.vertexShader.replace('void main() {', 'varying vec3 vBind;\nvoid main() {').replace('#include <begin_vertex>', '#include <begin_vertex>\n  vBind = position;');
    sh.fragmentShader = sh.fragmentShader
      .replace('void main() {', 'varying vec3 vBind;\nuniform vec3 uSock, uStripe, uWrist, uSleeve, uTrim;\nuniform float uSockTop, uStripeOn, uWristMask, uSleeveSide;\nvoid main() {')
      .replace('#include <map_fragment>', `#include <map_fragment>\n${frag}`)
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\n  roughnessFactor = mix(roughnessFactor, 0.95, lookCloth);');
  };
  mat.customProgramCacheKey = () => `look-${part}`;
  if (part === 'jersey') mat.side = THREE.DoubleSide;
}

function tintModel(model, cfg, fake) {
  const tint = { ...(cfg.tint || {}) };
  if (cfg.jerseyMaterial && !Object.keys(tint).length) tint[cfg.jerseyMaterial] = 'jersey';
  const rules = Object.entries(tint).map(([k, v]) => [k.toLowerCase(), v]);
  const style = fake.data.hairStyle ?? 2;
  const isRef = !!(fake.team && fake.team.data && fake.team.data.id === 'REF');
  const look = fake.look || lookOf(fake.data, fake.team && fake.team.data);
  if (isRef) Object.assign(look, { sockStyle: 'black', socks: 'crew', wrist: 0, sleeve: 0 });   // officials: plain black socks, a shirt with sleeves
  if (fake.sport === 'soccer' || fake.sport === 'golf') Object.assign(look, { wrist: 0, sleeve: 0 });
  fake.look = look;
  model.traverse((o) => {
    if (!o.isMesh) return;
    o.frustumCulled = false; // skinned meshes can be culled wrongly when animated
    // Fewer, cheaper draw calls: the mouth parts, nails and lashes are never visible at game distance, and only the big parts cast shadows
    const mname = ((Array.isArray(o.material) ? o.material[0] : o.material).name || '');
    if (/Tongue|Teeth|Nails|Eyelash|Cornea/i.test(mname)) o.visible = false;
    o.castShadow = /Skin|T_shirt|Shorts/i.test(mname);
    o.userData.casts = o.castShadow;
    const mats = (Array.isArray(o.material) ? o.material : [o.material]).map((mt) => {
      const c = mt.clone();
      const rule = rules.find(([k]) => (mt.name || '').toLowerCase().includes(k));
      if (rule && rule[1] === 'hair' && cfg.hairMesh && style !== 2) o.visible = false; // only the Short style keeps the model's own hair
      const col = rule && (rule[1] === 'hair' ? (cfg.hairMesh ? fake.data.hair : scalpColor(fake.data)) : tintColor(fake, rule[1]));
      if (col && c.color) {
        c.color.set(col);
        if (['jersey', 'trim', 'shorts', 'shoe'].includes(rule[1])) {
          // Fabric, not plastic: pure white under the arena lights blew out and glowed, so very bright kit colours are
          // brought down to a soft fabric white, and kit reflects less of the arena around it
          // (measured on the colour as you see it, sRGB: #f5f5f5 becomes a soft #dcdcdc)
          const hsl = {}; c.color.getHSL(hsl, THREE.SRGBColorSpace);
          if (hsl.l > 0.86) c.color.setHSL(hsl.h, hsl.s, 0.86, THREE.SRGBColorSpace);
          if ('envMapIntensity' in c) c.envMapIntensity = 0.35;
          if ('clearcoat' in c) c.clearcoat = 0;
          if ('sheen' in c) c.sheen = 0;
          if ('specularIntensity' in c) c.specularIntensity = 0.3;
        }
        // Kit made from photo textures (a red shirt, say) would stain the team colour: use a flat colour and keep the fabric's normal map
        if (c.map && ['jersey', 'trim', 'shoe', 'shorts'].includes(rule[1]) && cfg.flatColors !== false) c.map = null;
        if (['jersey', 'trim', 'shorts'].includes(rule[1])) { c.normalMap = null; c.bumpMap = null; c.aoMap = null; c.roughness = 0.9; c.metalness = 0; }   // clean fabric: no baked wrinkles
        // The model's kit is see-through (blended), so it did not hide what is behind it: another player's number showed
        // through a shirt, and white kit looked thin. Kit is solid cloth
        if (['jersey', 'trim', 'shorts'].includes(rule[1])) { c.transparent = false; c.depthWrite = true; c.opacity = 1; c.alphaTest = 0; }
        // Skin: the texture is a light skin, so tinting it by multiplying made darker skin nearly black with no features.
        // Dividing by the texture's own average colour makes the skin come out as the chosen colour on average, with
        // the face's shading and detail kept in proportion
        if (rule[1] === 'skin' && cfg.skinMeans) {
          const mean = Object.entries(cfg.skinMeans).find(([k]) => (mt.name || '').includes(k));
          // lighter skin is brought down a little more, so it does not glow white under the arena lights
          const lum = 0.2126 * c.color.r + 0.7152 * c.color.g + 0.0722 * c.color.b;
          if (mean) { const g = (cfg.skinGain ?? 0.86) - 0.2 * lum; c.color.setRGB(c.color.r / mean[1][0] * g, c.color.g / mean[1][1] * g, c.color.b / mean[1][2] * g); }
        }
      }
      const mn = mt.name || '';
      if (/Std_Skin_Head/.test(mn) && look.beard !== 1) c.map = faceMap(c.map, look.beard === 0 ? 'clean' : 'beard');
      if (/Std_Skin_Leg/.test(mn)) addLook(c, 'leg', look, fake);
      else if (/Std_Skin_Arm/.test(mn)) addLook(c, 'arm', look, fake);
      else if (rule && rule[1] === 'jersey' && (!isRef || fake.sport === 'soccer')) addLook(c, 'jersey', look, fake);
      else if (rule && rule[1] === 'shorts') addLook(c, 'shorts', look, fake);
      return c;
    });
    o.material = mats.length === 1 ? mats[0] : mats;
  });
}

// ---------- Kit customisation: shoe colours and the logo / number on the jersey ----------
const shoeCache = new Map();
// A clean, flat-coloured copy of a shoe merged into a single mesh (vertex colours for the upper, midsole, trim and dark parts) so it is cheap to draw.
// `upper` and `sole` are optional custom colours; the default is the classic black and white.
function shoeVariant(side, upper, sole) {
  const key = `${side}|${upper || ''}|${sole || ''}`;
  if (shoeCache.has(key)) return shoeCache.get(key);
  const base = custom.shoes[side];
  const roleOf = (n) => (n === 'upper' ? 'upper' : n === 'midsole' ? 'midsole' : n === 'trim' ? 'trim' : 'dark');
  const col = {
    upper: new THREE.Color(upper || '#17171c'),
    midsole: new THREE.Color(sole || '#e2e3e6'),
    trim: new THREE.Color('#c9cdd4'),
    dark: sole ? new THREE.Color(sole).multiplyScalar(0.28) : new THREE.Color('#2a2b31'),
  };
  const geos = [];
  base.updateMatrixWorld(true);
  base.traverse((o) => {
    if (!o.isMesh) return;
    const ge = (o.geometry.index ? o.geometry.toNonIndexed() : o.geometry.clone()).applyMatrix4(o.matrixWorld);
    for (const k of Object.keys(ge.attributes)) if (k !== 'position' && k !== 'normal') ge.deleteAttribute(k);
    const c = col[roleOf(o.material.name)], n = ge.attributes.position.count, arr = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
    ge.setAttribute('color', new THREE.BufferAttribute(arr, 3));
    geos.push(ge);
  });
  // One mesh, one draw call: the colours ride on the vertices
  const group = new THREE.Group();
  const geo = mergeGeometries(geos, false);
  if (geo) {
    // Leather and rubber, not glossy plastic: matte enough that the white midsole doesn't shine
    const mesh = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.78, metalness: 0, envMapIntensity: 0.45 }));
    mesh.castShadow = false; mesh.frustumCulled = false;
    group.add(mesh);
  }
  shoeCache.set(key, group);
  return group;
}

const decalCache = new Map();
function decalTexture(team, player, back) {
  const t = team.data, fg = t.numColor || team.trimColor;
  const sym = (t.logo && t.logo.symbol) || '';
  const key = [back ? 'b' : 'f', fg, sym, t.id, player.data.number, back ? player.data.last : '', t.sponsor || '', t.soccer ? 's' : ''].join('|');
  if (decalCache.has(key)) return decalCache.get(key);
  const cv = document.createElement('canvas');
  cv.width = 256; cv.height = 256;
  const g = cv.getContext('2d');
  g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillStyle = fg; g.strokeStyle = 'rgba(0,0,0,0.3)'; g.lineWidth = 6;
  // Text is sized to fit the canvas (and so the shirt): shrink until it is no wider than maxW
  const text = (s, y, size, maxW = 190) => {
    let px = size;
    g.font = `900 ${px}px "Arial Black", Impact, sans-serif`;
    while (px > 14 && g.measureText(s).width > maxW) { px -= 2; g.font = `900 ${px}px "Arial Black", Impact, sans-serif`; }
    g.lineWidth = Math.max(3, px * (t.soccer ? 0.12 : 0.07));
    g.lineJoin = 'round';
    g.strokeText(s, 128, y); g.fillText(s, 128, y);
  };
  if (t.soccer) {
    // football shirts: the crest over the heart and the sponsor across the chest; the name and a big number on the back,
    // outlined in the opposite colour so they read on stripes and hoops
    const dark = new THREE.Color(fg).getHSL({}).l < 0.5;
    g.strokeStyle = dark ? 'rgba(255,255,255,0.9)' : 'rgba(10,10,14,0.85)';
    if (back) {
      text(String(player.data.last || '').toUpperCase(), 40, 30, 190);
      text(String(player.data.number), 148, 132, 150);
    } else {
      if (sym) { g.font = '50px "Segoe UI Emoji","Apple Color Emoji","Noto Color Emoji",sans-serif'; g.fillStyle = '#fff'; g.fillText(sym, 182, 52); g.fillStyle = fg; }
      if (t.sponsor) { g.lineWidth = 3; text(t.sponsor, 140, 40, 200); }
    }
  } else if (back) {
    text(String(player.data.last || '').toUpperCase(), 52, 40, 200);
    text(String(player.data.number), 150, 130, 150);
  } else {
    if (sym) { g.font = '84px "Segoe UI Emoji","Apple Color Emoji","Noto Color Emoji",sans-serif'; g.fillStyle = '#fff'; g.fillText(sym, 128, 62); g.fillStyle = fg; }
    else text(t.id, 60, 62, 170);
    text(String(player.data.number), 160, 92, 120);
  }
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  decalCache.set(key, tex);
  return tex;
}

// Put the team logo and number on the chest and the name and number on the back, riding on the spine bone
function attachDecals(holder, model, bones, player, cfg) {
  if (!bones || !bones.chest || !player.team || !player.team.data || player.team.data.noDecals) return;
  const rules = Object.entries(cfg.tint || {}).filter(([, v]) => v === 'jersey').map(([k]) => k.toLowerCase());
  if (!rules.length) return;
  holder.updateMatrixWorld(true);
  const v = new THREE.Vector3(), pts = [];
  model.traverse((o) => {
    if (!o.isMesh || !(Array.isArray(o.material) ? o.material : [o.material]).some((mt) => rules.some((r) => (mt.name || '').toLowerCase().includes(r)))) return;
    const pos = o.geometry.attributes.position;
    for (let i = 0; i < pos.count; i++) pts.push(v.fromBufferAttribute(pos, i).applyMatrix4(o.matrixWorld).clone());
  });
  if (!pts.length) return;
  let minY = 1e9, maxY = -1e9;
  for (const p of pts) { minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y); }
  const cy = minY + (maxY - minY) * 0.62, size = Math.min(0.3, (maxY - minY) * 0.5);
  let zF = -1e9, zB = 1e9, cx = 0, n = 0;
  for (const p of pts) if (Math.abs(p.y - cy) < size * 0.3) { cx += p.x; n++; }
  cx = n ? cx / n : 0;
  for (const p of pts) if (Math.abs(p.y - cy) < size * 0.3 && Math.abs(p.x - cx) < size * 0.25) { zF = Math.max(zF, p.z); zB = Math.min(zB, p.z); }
  if (zF < -1e8) return;
  const mk = (back) => {
    const mat = new THREE.MeshStandardMaterial({ map: decalTexture(player.team, player, back), transparent: true, roughness: 0.9, envMapIntensity: 0.35, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
    const m = new THREE.Mesh(new THREE.PlaneGeometry(size, size), mat);
    m.position.set(cx, cy, back ? zB - 0.004 : zF + 0.004);
    if (back) m.rotation.y = Math.PI;
    m.renderOrder = 2; m.frustumCulled = false; m.castShadow = false;
    holder.add(m);
    holder.updateMatrixWorld(true);
    bones.chest.attach(m);
  };
  mk(false); mk(true);
}

// Swap the model's boots for the sneaker model: each shoe is sized to the boot it replaces and rides on the foot bone
const SHOE_LEN = 0.362; // length of the shoe model, in its own units
function attachShoes(holder, model, bones, player) {
  const sh = custom.shoes;
  const placed = [];
  if (!sh || !bones || !bones.ftL || !bones.ftR) return placed;
  const boots = [];
  model.traverse((o) => { if (o.isMesh && (Array.isArray(o.material) ? o.material : [o.material]).some((mt) => /boot/i.test(mt.name || ''))) boots.push(o); });
  if (!boots.length) return placed;
  holder.updateMatrixWorld(true);
  const v = new THREE.Vector3(), fp = new THREE.Vector3();
  const box = { l: new THREE.Box3(), r: new THREE.Box3() };
  bones.ftL.getWorldPosition(fp);
  const midX = fp.x * 0; // feet are either side of the model's centre line
  for (const m of boots) {
    const pos = m.geometry.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i).applyMatrix4(m.matrixWorld);
      (v.x > midX ? box.l : box.r).expandByPoint(v);
    }
  }
  const fit = (side, bone, src) => {
    const b = box[side];
    if (b.isEmpty()) return;
    const len = b.max.z - b.min.z, wid = b.max.x - b.min.x;
    const s = Math.min((len * 1.06) / SHOE_LEN, (wid * 1.5) / 0.144);
    const shoe = src.clone(true);
    shoe.userData.isShoe = true;
    shoe.rotation.y = -Math.PI / 2;                       // toe along +z, the way the player faces
    shoe.scale.setScalar(s);
    shoe.position.set((b.min.x + b.max.x) / 2, b.min.y, (b.min.z + b.max.z) / 2 + len * 0.02);
    holder.add(shoe);
    holder.updateMatrixWorld(true);
    bone.attach(shoe);
    placed.push({ obj: shoe, foot: bone, calf: side === 'l' ? bones.llL : bones.llR, rel: shoe.quaternion.clone() });
  };
  // Power Pass shoes go on your team (a sponsored career player keeps the sponsor's shoes)
  const pass = cosmetics.shoes && player.team && player.team.isUser && !(player.data && player.data.shoeUpper) ? cosmetics.shoes : null;
  const upper = (pass && pass[0]) || (player.data && player.data.shoeUpper) || (player.team && player.team.data && player.team.data.shoeUpper) || null;
  const sole = (pass && pass[1]) || (player.data && player.data.shoeSole) || (player.team && player.team.data && player.team.data.shoeSole) || null;
  fit('l', bones.ftL, shoeVariant('left', upper, sole));
  fit('r', bones.ftR, shoeVariant('right', upper, sole));
  for (const m of boots) m.visible = false;
  return placed;
}

// The foot bones can twist as the legs are posed, so each shoe is aimed from the body instead:
// toe along the way the player faces, tilted with the shin (toe down on the trailing leg, up on the leading one)
const _qs = { h: new THREE.Quaternion(), i: new THREE.Quaternion(), p: new THREE.Quaternion(), r: new THREE.Quaternion(), d: new THREE.Quaternion(), pitch: new THREE.Quaternion(), yaw: new THREE.Quaternion() };
const _vs = { a: new THREE.Vector3(), b: new THREE.Vector3() };
const _AX = new THREE.Vector3(1, 0, 0), _AY = new THREE.Vector3(0, 1, 0);
function orientShoes(player, fresh = false) {
  const h = player.customModel;
  // fresh: the body's matrices were just brought up to date (only rotations and differences are read here, so the
  // floor adjustment applied since then does not matter) and they can be read directly
  if (!fresh) h.updateMatrixWorld(true);
  if (fresh) h.matrixWorld.decompose(_vs.a, _qs.h, _vs.b); else h.getWorldQuaternion(_qs.h);
  _qs.i.copy(_qs.h).invert();
  _qs.yaw.setFromAxisAngle(_AY, -Math.PI / 2);
  for (const s of player.shoes) {
    let pitch = 0;
    if (s.calf) {
      if (fresh) { _vs.a.setFromMatrixPosition(s.foot.matrixWorld); _vs.b.setFromMatrixPosition(s.calf.matrixWorld); } else { s.foot.getWorldPosition(_vs.a); s.calf.getWorldPosition(_vs.b); }
      _vs.a.sub(_vs.b).applyQuaternion(_qs.i);          // calf to ankle, in the body's own frame
      const ff = player.footFollow || 0;   // 1: the foot keeps square to the shin (sitting on the floor)
      pitch = Math.max(-0.9, Math.min(0.7 + 0.8 * ff, Math.atan2(_vs.a.z, -_vs.a.y) * (0.55 + 0.45 * ff)));
    }
    _qs.pitch.setFromAxisAngle(_AX, -pitch);
    _qs.d.copy(_qs.h).multiply(_qs.pitch).multiply(_qs.yaw);          // desired world rotation
    // Turn the foot bone itself (the clips leave the feet twisted), so the bare foot and the shoe agree
    _qs.d.multiply(_qs.r.copy(s.rel).invert());                         // the bone's own desired world rotation
    if (fresh) s.foot.parent.matrixWorld.decompose(_vs.a, _qs.p, _vs.b); else s.foot.parent.getWorldQuaternion(_qs.p);
    s.foot.quaternion.copy(_qs.p.invert()).multiply(_qs.d);
    if (!fresh) s.foot.updateMatrixWorld(true);                         // (fresh: the renderer updates it with everything else)
    s.obj.quaternion.copy(s.rel);
  }
}

// Turn a person's shadow on or off (the body parts chosen to cast one when the model was set up)
export function castShadows(player, on) {
  if (!player.customModel || player.shadowOn === on) return;
  player.shadowOn = on;
  player.customModel.traverse((o) => { if (o.isMesh && o.userData.casts) o.castShadow = on; });
}

// Replace a procedural player's look with the custom model (keeps the hidden rig for gameplay).
export function applyCustomPlayer(player) {
  const cp = custom.player;
  if (!cp) return;
  const cfg = cp.cfg;
  const model = SkeletonUtils.clone(cp.scene);
  const holder = new THREE.Group();
  holder.rotation.order = 'YXZ';
  holder.add(model);
  model.rotation.y = THREE.MathUtils.degToRad(cfg.rotationY || 0);
  fitToHeight(model, player.data.height * (cfg.scale || 1));
  tintModel(model, cfg, player);
  player.bones = findBones(model);
  player.bodyRig = player.bones ? bodyRig(model, player.bones) : null;
  attachHair(holder, model, player.bones, player.data, cfg);
  player.shoes = attachShoes(holder, model, player.bones, player);
  if (player.bones && player.bones.ftL && player.bones.ftR) {
    holder.updateMatrixWorld(true);
    const va = new THREE.Vector3(), vb = new THREE.Vector3();
    player.bones.ftL.getWorldPosition(va); player.bones.ftR.getWorldPosition(vb);
    holder.worldToLocal(va); holder.worldToLocal(vb);
    player.ankleH = Math.min(va.y, vb.y);   // ankle height when standing: the reference for keeping feet on the floor
  }
  attachDecals(holder, model, player.bones, player, cfg);
  player.limb = { aL: { w: 0 }, aR: { w: 0 }, lL: { w: 0 }, lR: { w: 0 } };
  player.body.visible = false;
  player.root.add(holder);
  player.customModel = holder;
  if (cp.animations?.length) {
    player.mixer = new THREE.AnimationMixer(model);
    const names = cfg.animations || {};
    player.clips = {};
    for (const [state, clipName] of Object.entries(names)) {
      if (!clipName) continue;
      const clip = THREE.AnimationClip.findByName(cp.animations, clipName);
      if (clip) player.clips[state] = player.mixer.clipAction(clip);
    }
    player.currentClip = null;
    player.mixer.update(Math.random() * 2);
  }
  player.ov = null;
  if (custom.overlays) {
    player.ov = {};
    for (const [k, clip] of Object.entries(custom.overlays)) {
      const ch = [];
      for (const tr of clip.tracks) {
        const bone = model.getObjectByName(tr.name.split('.')[0]);
        if (bone) ch.push({ bone, it: tr.createInterpolant(), arm: /_[LR]_/.test(bone.name) });
      }
      if (ch.length) player.ov[k] = { ch, w: 0, dur: clip.duration, rel: custom.overlayMeta && custom.overlayMeta[k] ? custom.overlayMeta[k].release : null };
    }
    let kr = null, kl = null;
    model.traverse((o) => { if (!kr && /^CC_Base_R_Mid1/.test(o.name)) kr = o; if (!kl && /^CC_Base_L_Mid1/.test(o.name)) kl = o; });
    player.knuckles = kr && kl ? [kr, kl] : null;
  }
}

// ---------- Motion-captured overlays ----------
// Timing inside the clips (seconds): the jump shot's set point and release, and the dribble's hand at the top of a bounce
const SHOT = { set: 1.72, release: 1.75, followRate: 1.4 };
const DRIB = { top: 0.57, bounces: 3 };
const _oq = new THREE.Quaternion(), _ov = new THREE.Vector3(), _ov2 = new THREE.Vector3();
function applyOverlay(o, t, w, armsOnly, bodyW = 1) {
  for (const c of o.ch) {
    const k = c.arm ? w : armsOnly ? 0 : w * bodyW;   // bodyW: how much of the clip's body (not its arms) is used
    if (k <= 0) continue;
    _oq.fromArray(c.it.evaluate(t));
    c.bone.quaternion.slerp(_oq, k);
  }
}
// Plays the overlays that fit what the player is doing; returns true when they own the arms this frame
const ORDER = ['run', 'jump', 'jumpshot', 'dribbleLeft', 'dribbleRight'];   // the run moves the whole body; the others go on top
const RUN = { strides: 2 };
// The jump clip (blocks, rebounds, jump balls): 0.03 s is the take-off, 0.25 s the highest reach and 0.63 s the landing
const JUMP = { takeoff: 0.03, reach: 0.25, land: 0.63 };
// Legs while jumping: nearly straight under the body with the feet pointing down (the captured jump tucks its knees up)
const JUMP_LEGS = { lL: [[0.09, -1, 0.06], [0.02, -1, -0.1]], lR: [[-0.09, -1, 0.06], [-0.02, -1, -0.1]] };   // the running clip holds two full strides (left and right steps each)
function updateOverlays(player, dt, state, speed, ctx) {
  const O = player.ov;
  const res = { arms: false, legs: false };
  if (!O) return res;
  // Running: the captured run, played at the speed the player's feet are actually covering ground (its stride follows the
  // same phase as the procedural stride), so a sprint plays it about twice as fast as the original treadmill jog.
  // Not while sliding on defence or in the air. Used for everyone on the court, the referees included.
  const running = !!O.run && state === 'run' && !ctx.airborne && !(ctx.defending && speed < 4.6) && !ctx.refSignal;
  if (O.run) {
    const o = O.run;
    const want = running ? Math.min(1, Math.max(0, (speed - 2.4) / 1.4)) : 0;
    o.w += (want - o.w) * Math.min(1, dt * 10);
    if (o.w < 0.005) o.w = 0;
    else {
      const cyc = o.dur / RUN.strides;
      const ph = (((player.walkPhase || 0) % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
      applyOverlay(o, (ph / (Math.PI * 2)) * cyc, o.w, false);
      // a ball just caught or rebounded on the run is held in both hands (the pose takes the arms), the legs keep running;
      // a finish or a dunk takes the whole body from its first frame (it gathers the ball straight off the run)
      const holding = ctx.hasBall && ((ctx.chinT || 0) > 0 || (ctx.catchT || 0) > 0);
      const finishing = state === 'layup' || state === 'dunk';
      if (o.w > 0.5 && !finishing) { res.arms = !holding; res.legs = true; }
    }
  }
  // Jumping without the ball in a shot (blocks, rebounds, contests, jump balls): the captured jump's arms and upper body,
  // stretched over however long this jump lasts, so the reach peaks at the top of the jump
  if (O.jump) {
    const o = O.jump;
    const jumping = state === 'jump' && player.jumpT >= 0 && player.jumpDur > 0 && !(ctx.hasBall && (!ctx.move || ctx.move === 'stepback'));   // with the ball in the air his hands stay on it
    // a ball caught in the air (an alley-oop, a rebound) takes the arms from it at once, so the hands go straight to the ball
    o.w += ((jumping ? 1 : 0) - o.w) * Math.min(1, dt * (jumping ? 18 : ctx.hasBall ? 40 : 8));
    if (o.w < 0.005) o.w = 0;
    else {
      // The highest reach (JUMP.reach) lands on the top of the jump. Arms only: the captured jump curls its back at the top
      // to meet its tucked knees, which looks broken with the legs kept down
      const u = jumping ? Math.min(1, player.jumpT / player.jumpDur) : 1;
      const t = u < 0.5 ? JUMP.takeoff + (u / 0.5) * (JUMP.reach - JUMP.takeoff) : JUMP.reach + ((u - 0.5) / 0.5) * (JUMP.land - JUMP.reach);
      applyOverlay(o, t, o.w, true);
      if (o.w > 0.5) { res.arms = true; res.legs = false; res.jumpLegs = true; }
    }
  }
  if (!ctx.overlays) { for (const k of ['jumpshot', 'dribbleLeft', 'dribbleRight']) if (O[k]) O[k].w = 0; return res; }
  const shooting = (state === 'shoot' || state === 'ft') && !!O.jumpshot && !(ctx.pumpT > 0);
  const pumping = !!O.jumpshot && ctx.pumpT > 0 && ctx.hasBall && !shooting;
  const dribbling = !shooting && !pumping && ctx.hasBall && ctx.dribblePhase != null && !ctx.move && !ctx.airborne && !(ctx.postT > 0) && !(ctx.passT > 0) && !ctx.stumble
    && !(ctx.chinT > 0) && !(ctx.catchT > 0)   // a rebound or a catch is held in both hands first
    && (state === 'dribble' || state === 'idle' || state === 'walk' || state === 'run');
  const dk = (ctx.ballSide || 1) > 0 ? 'dribbleLeft' : 'dribbleRight';   // +x is the player's left
  for (const name of ORDER) {
    const o = O[name];
    if (!o || name === 'run' || name === 'jump') continue;   // handled above
    const want = name === 'jumpshot' ? shooting || pumping : dribbling && name === dk;
    o.w += ((want ? 1 : 0) - o.w) * Math.min(1, dt * (want ? 14 : 9));
    // The dribble's crouched body standing still, the procedural upright body on the move: blended, never switched in one
    // frame (that lifted the dribbling hand, and the ball under it, half a metre at once)
    if (name !== 'jumpshot') o.bw = (o.bw ?? 1) + ((speed > 0.6 ? 0 : 1) - (o.bw ?? 1)) * Math.min(1, dt * 7);
    if (o.w < 0.005) { o.w = 0; continue; }
    if (name === 'jumpshot' && pumping) {
      // Pump fake: the real shot motion up toward the set point and straight back down
      const u = Math.max(0, Math.min(1, 1 - ctx.pumpT / 0.45));
      applyOverlay(o, SHOT.set * 0.82 * Math.sin(u * Math.PI), o.w, false);
    } else if (name === 'jumpshot') {
      // Up to the set point while the shot is held (timed to the meter's ideal release), then the release and follow-through
      if (ctx.released) { if (player.relAt == null) player.relAt = player.life; } else player.relAt = null;
      // the shooter's own form: a quick release reaches the set point early and waits there; a slow one glides up to it
      const sig = player.shotSig || SHOT_SIGS[0];
      const u = Math.min(1, (ctx.actionT || 0) / (ctx.meterIdeal || 0.55));
      const t = player.relAt == null ? SHOT.set * (1 - Math.pow(1 - u, sig.tempo))
        : Math.min(o.dur - 0.02, SHOT.release + (player.life - player.relAt) * SHOT.followRate * sig.follow);
      applyOverlay(o, t, o.w, false);
    } else {
      // The hand follows the ball: at the top of every bounce the clip is at a hand-at-the-top frame
      const per = o.dur / DRIB.bounces;
      const ph = (((ctx.dribblePhase || 0) % Math.PI) + Math.PI) % Math.PI;
      applyOverlay(o, (DRIB.top + (ph / Math.PI) * per) % o.dur, o.w, false, o.bw ?? 1);   // moving: arms only, the legs and lean stay procedural
    }
  }
  if (shooting || dribbling || pumping) res.arms = true;
  if (shooting) res.legs = false;    // the jump shot's legs stay procedural (the game does the jump)
  // Optional action clips (assets.json player.overlays: layup, dunk, pass, catch). Each one, when given, plays over the arms
  // and upper body for the whole move, timed so its release frame lands on the game's release; the legs stay the game's.
  for (const name of ACTIONS) {
    const o = O[name];
    if (!o) continue;
    const t = actionClipTime(name, o, state, ctx);
    const want = t != null;
    o.w += ((want ? 1 : 0) - o.w) * Math.min(1, dt * (want ? 30 : 10));
    if (o.w < 0.005) { o.w = 0; continue; }
    if (want) o.t = t;
    applyOverlay(o, Math.max(0, Math.min(o.dur - 0.01, o.t || 0)), o.w, false);
    if (o.w > 0.5) { res.arms = true; res.legs = false; }
  }
  return res;
}
// The action clips, and where in each the game is now (null when the clip has nothing to do this frame).
// Releases in the game: a layup at 0.3 s into it, a dunk at 0.38 s; a pass leaves at once and its pose lasts 0.32 s;
// a catch lasts 0.16 s. A clip's own release (assets.json "release", else 40% of the way through) is lined up with these.
const ACTIONS = ['layup', 'dunk', 'pass', 'catch'];
function actionClipTime(name, o, state, ctx) {
  const rel = o.rel != null ? o.rel : o.dur * 0.4, a = ctx.actionT || 0;
  if (name === 'layup' || name === 'dunk') {
    if (state !== name) return null;
    const at = name === 'dunk' ? 0.38 : 0.3;
    return a <= at ? (a / at) * rel : rel + (a - at);
  }
  if (name === 'pass') return ctx.passT > 0 ? rel + (0.32 - ctx.passT) * ((o.dur - rel) / 0.32) : null;
  if (name === 'catch') return ctx.hasBall && (ctx.catchT || 0) > 0 ? (1 - ctx.catchT / 0.16) * o.dur : null;
  return null;
}
// Where the hands hold the ball this frame (relative to the player's position), for the game to put the ball there
function recordBallHold(player, ctx, state) {
  const O = player.ov, h = player.customModel;
  player.ballHold = null;
  if (!player.knuckles || !ctx.hasBall) return;
  if (state === 'dunk' && !ctx.released) {
    // Dunks: in the slamming hand (between both hands for a two-hander)
    h.updateMatrix(); h.matrixWorld.multiplyMatrices(player.root.matrixWorld, h.matrix);
    const [kr, kl] = player.knuckles, top = h.children[0] || h;
    refreshDown(top, kr); refreshDown(top, kl);
    _ov.setFromMatrixPosition(kr.matrixWorld); _ov2.setFromMatrixPosition(kl.matrixWorld);
    const two = ctx.style === 'twohand' || ctx.style === 'alley';
    if (two) _ov.add(_ov2).multiplyScalar(0.5);
    const r = player.root.position;
    player.ballHold = { kind: 'dunk', x: _ov.x - r.x, y: _ov.y + (two ? 0.06 : 0.1) - r.y, z: _ov.z - r.z };
    return;
  }
  const r0 = player.root.position;
  if (state === 'layup' && !ctx.released) {
    // A finish: in both hands through the gather, then in the finishing hand (a floater keeps the guide hand on longer)
    h.updateMatrix(); h.matrixWorld.multiplyMatrices(player.root.matrixWorld, h.matrix);
    const [kr, kl] = player.knuckles, top = h.children[0] || h;
    refreshDown(top, kr); refreshDown(top, kl);
    _ov.setFromMatrixPosition(kr.matrixWorld); _ov2.setFromMatrixPosition(kl.matrixWorld);
    const both = (ctx.actionT || 0) < (ctx.style === 'floater' ? 0.22 : 0.13);
    const k = both ? _ov.add(_ov2).multiplyScalar(0.5) : player.finishHand === 'left' ? _ov2 : _ov;
    player.ballHold = { kind: 'finish', both, x: k.x - r0.x, y: k.y + (both ? 0.02 : 0.1) - r0.y, z: k.z - r0.z };
    return;
  }
  if (((ctx.chinT || 0) > 0 || (ctx.catchT || 0) > 0 || (ctx.airborne && state === 'jump' && (!ctx.move || ctx.move === 'stepback'))) && state !== 'shoot' && state !== 'ft' && !(ctx.passT > 0)
    && !(O && O.jumpshot && O.jumpshot.w > 0.6)) {
    h.updateMatrix(); h.matrixWorld.multiplyMatrices(player.root.matrixWorld, h.matrix);
    const [kr, kl] = player.knuckles, top = h.children[0] || h;
    refreshDown(top, kr); refreshDown(top, kl);
    _ov.setFromMatrixPosition(kr.matrixWorld).add(_ov2.setFromMatrixPosition(kl.matrixWorld)).multiplyScalar(0.5);
    player.ballHold = { kind: 'hands', x: _ov.x - r0.x, y: _ov.y + 0.05 - r0.y, z: _ov.z - r0.z };
    return;
  }
  if (!O) return;
  const shot = O.jumpshot && O.jumpshot.w > ((state === 'shoot' || state === 'ft') && !ctx.released ? 0.05 : 0.6);   // a shot gathers into both hands from its first frames
  const dk = (ctx.ballSide || 1) > 0 ? 'dribbleLeft' : 'dribbleRight';
  const drib = !shot && O[dk] && O[dk].w > 0.6;
  if (!shot && !drib) return;
  h.updateMatrix(); h.matrixWorld.multiplyMatrices(player.root.matrixWorld, h.matrix);
  const [kr, kl] = player.knuckles, top = h.children[0] || h;
  refreshDown(top, kr); refreshDown(top, kl);
  _ov.setFromMatrixPosition(kr.matrixWorld); _ov2.setFromMatrixPosition(kl.matrixWorld);
  const r = player.root.position;
  if (shot) { _ov.add(_ov2).multiplyScalar(0.5); player.ballHold = { kind: 'shot', x: _ov.x - r.x, y: _ov.y + 0.04 - r.y, z: _ov.z - r.z }; }
  else { const k = dk === 'dribbleLeft' ? _ov2 : _ov; player.ballHold = { kind: 'dribble', x: k.x - r.x, y: k.y - r.y, z: k.z - r.z }; }
}

// The ball changing holds (the dribble picked up into a shot, the captured shot taking over his hands, the finishing hand
// taking it, the dribbling hand letting go): instead of jumping to the new hold it eases in from where it was, carrying on
// the way it was moving. Worked in his own space, so it travels with him. Used by the game and the Move Guide: pos is where
// the hold has put the ball (moved while easing), frame counts the caller's ball updates, R is the ball's radius.
export function settleHold(p, pos, hold, dt, frame, R, prev = null) {
  const c = Math.cos(p.facing), s = Math.sin(p.facing);
  const dx = pos.x - p.pos.x, dz = pos.z - p.pos.z;
  const x = dx * c - dz * s, y = pos.y - p.y, z = dx * s + dz * c;   // where this hold has it
  const last = p.bl && p.bl.f === frame - 1 ? p.bl : null;   // where he had it a frame ago
  const bouncing = (h) => h === 'drib' || h === 'drib0' || h === 'move';
  if (hold === 'move' && last && (last.hold === 'move' || bouncing(last.hold))) {
    // a dribble move carries the ball on its own path, straight on from the dribble (an ease begun out of a two-hand hold,
    // a spin straight from a catch, runs on to its end)
    if (last.hold !== 'move') p.ease = null;
  } else if (last && last.hold !== hold) {
    // The offset keeps its own speed: off the bounce into his hands that is all the ball's; between two holds (or two
    // dribbles) the new one is taken to move as the old one did. Measured against where the new hold was a frame ago,
    // so the ball carries straight on instead of stalling for a frame
    const own = bouncing(last.hold) && !bouncing(hold);
    const ox = last.x - x + (own ? 0 : last.tvx * dt), oy = last.y - y + (own ? 0 : last.tvy * dt), oz = last.z - z + (own ? 0 : last.tvz * dt);
    const d = Math.hypot(ox, oy, oz);
    if (d > 0.02 && d < 1.8) {
      let vx = last.vx - (own ? 0 : last.tvx), vy = last.vy - (own ? 0 : last.tvy), vz = last.vz - (own ? 0 : last.tvz);
      const v = Math.hypot(vx, vy, vz);
      if (v > 6) { vx *= 6 / v; vy *= 6 / v; vz *= 6 / v; }
      p.ease = { ox, oy, oz, vx, vy, vz, t: 0, dur: Math.min(0.15, 0.06 + d * 0.1) };
    } else p.ease = null;
  } else if (!last && prev) {
    // The first frame in his hands (a catch, a rebound, a steal): the ball comes in from where it was instead of jumping there
    const px = prev.x - p.pos.x, pz = prev.z - p.pos.z;
    const ox = px * c - pz * s - x, oy = prev.y - p.y - y, oz = px * s + pz * c - z;
    const d = Math.hypot(ox, oy, oz);
    p.ease = d > 0.02 && d < 1.8 ? { ox, oy, oz, vx: 0, vy: 0, vz: 0, t: 0, dur: Math.min(0.15, 0.06 + d * 0.1) } : null;
  }
  let fx = x, fy = y, fz = z;
  const E = p.ease;
  if (E) {
    E.t += dt;
    const u = E.t / E.dur;
    if (u >= 1) p.ease = null;
    else {
      // Hermite: from the old spot at its old speed, onto the hold at rest relative to it
      const h0 = (1 + 2 * u) * (1 - u) * (1 - u), h1 = u * (1 - u) * (1 - u) * E.dur;
      fx += E.ox * h0 + E.vx * h1; fy += E.oy * h0 + E.vy * h1; fz += E.oz * h0 + E.vz * h1;
      pos.set(p.pos.x + fx * c + fz * s, Math.max(R, p.y + fy), p.pos.z - fx * s + fz * c);
    }
  }
  const tv = last && last.hold === hold;
  p.bl = { hold, f: frame, x: fx, y: fy, z: fz,
    vx: last ? (fx - last.x) / dt : 0, vy: last ? (fy - last.y) / dt : 0, vz: last ? (fz - last.z) / dt : 0,
    tx: x, ty: y, tz: z, tvx: tv ? (x - last.tx) / dt : 0, tvy: tv ? (y - last.ty) / dt : 0, tvz: tv ? (z - last.tz) / dt : 0 };
}

// ---------- The ball in a dribble move ----------
// A crossover pushes the ball low across the front in a V, a behind-the-back goes round the hip and bounces behind the heels,
// a spin carries it in the hand through the turn. u runs 0 → 1 over the move (moveT counts down from 0.5 s); the ball changes
// hands where the path crosses the middle, so the arms swap at the same moment.
const MOVE_SWAP = { crossover: 0.3, behind: 0.34, spin: 0.55 };
const MOVE_END = { crossover: 0.58, behind: 0.64, spin: 0.9 };
export function ballSideOf(p) {
  const s = p.crossSide || 1, mt = p.moveT || 0, at = MOVE_SWAP[p.moveName];
  return mt > 0 && at ? (1 - mt / 0.5 < at ? -s : s) : s;
}
const sm01 = (x) => { const t = Math.max(0, Math.min(1, x)); return t * t * (3 - 2 * t); };
const bez = (a, c, b, t) => (1 - t) * (1 - t) * a + 2 * (1 - t) * t * c + t * t * b;
// Where the ball is during a move, in the player's own space ([x left, y up from his feet, z forward]), or null when no move
// is carrying it. `bounce` is true on the frame it hits the floor.
export function moveBall(p, ballPos, R) {
  const name = p.moveName, at = MOVE_SWAP[name], mt = p.moveT || 0;
  if (!(mt > 0) || !at) { p.mvU = -1; return null; }
  const u = 1 - mt / 0.5, h = p.data.height || 2, hand = h * 0.47, sn = p.crossSide || 1, so = -sn;
  if (p.mvU == null || p.mvU < 0 || u < p.mvU - 0.01) {
    // A new move: it starts from wherever the ball is right now
    const c = Math.cos(p.facing), s = Math.sin(p.facing), wx = ballPos.x - p.pos.x, wz = ballPos.z - p.pos.z;
    p.mvFrom = [wx * c - wz * s, ballPos.y - p.y, wx * s + wz * c]; p.mvBounced = false;
  }
  p.mvU = u;
  if (u >= MOVE_END[name]) return null;
  const F = p.mvFrom;
  let x, y, z, bounce = false;
  if (name === 'spin') {
    // Palmed at the hip through the turn, swapping hands in front of him halfway round, turning with his body
    const e = sm01(u / 0.16), k = sm01((u - 0.3) / 0.4);
    const bx = (so + (sn - so) * k) * 0.36, bz = 0.26 - 0.12 * Math.sin(k * Math.PI);
    const lx = F[0] + (bx - F[0]) * e, lz = F[2] + (bz - F[2]) * e;
    y = F[1] + (hand * 0.92 - F[1]) * e;
    const a = (p.spinDir || 1) * Math.PI * 2 * Math.min(1, u / 0.9), ca = Math.cos(a), sa = Math.sin(a);
    x = lx * ca + lz * sa; z = -lx * sa + lz * ca;
  } else {
    const behind = name === 'behind';
    const B = behind ? [sn * 0.04, R, -0.3] : [0, R, 0.44];                   // where it hits the floor
    const T = behind ? [sn * 0.3, hand, 0.28] : [sn * 0.3, hand, 0.32];       // back up into the other hand
    const end = MOVE_END[name];
    if (u < at) {
      // Pushed down hard (speeding up as it drops); behind the back it goes round the hip, not through him
      const t = u / at;
      if (behind) { x = bez(F[0], so * 0.5, B[0], t); z = bez(F[2], -0.25, B[2], t); } else { x = F[0] + (B[0] - F[0]) * sm01(t); z = F[2] + (B[2] - F[2]) * sm01(t); }
      y = F[1] + (B[1] - F[1]) * t * t;
    } else {
      // Off the floor and up into the new hand (slowing as it rises)
      const t = (u - at) / (end - at);
      if (behind) { x = bez(B[0], sn * 0.5, T[0], t); z = bez(B[2], -0.25, T[2], t); } else { x = B[0] + (T[0] - B[0]) * sm01(t); z = B[2] + (T[2] - B[2]) * sm01(t); }
      y = B[1] + (T[1] - B[1]) * (1 - (1 - t) * (1 - t));
      if (!p.mvBounced) { p.mvBounced = true; bounce = true; }
    }
  }
  return { x, y, z, bounce };
}

// ---------- Procedural poses layered on top of the model's clips ----------
// Directions are in player space: +x = the player's left, +y = up, +z = forward.
const _pq = new THREE.Quaternion(), _q = new THREE.Quaternion(), _v = new THREE.Vector3(), _e = new THREE.Vector3();
function toWorld(d, facing, out) {
  const c = Math.cos(facing), s = Math.sin(facing);
  return out.set(d[0] * c + d[2] * s, d[1], -d[0] * s + d[2] * c);
}
// Swing a bone so it points along `dirWorld`, changing only its direction. The roll (twist) about its own axis stays as the
// animation left it, so thighs and arms never wring themselves out at the hip and shoulder (that tore the shorts and shirt).
const _aimP = new THREE.Vector3(), _aimC = new THREE.Vector3(), _aimD = new THREE.Vector3(), _aimT = new THREE.Vector3(), _aimS = new THREE.Vector3();
const _aimQ = new THREE.Quaternion(), _aimW = new THREE.Quaternion(), _aimPQ = new THREE.Quaternion();
// Recompute world matrices from `top` (whose parent is up to date) down to `node`
const _chain = [];
function refreshDown(top, node) {
  _chain.length = 0;
  for (let n = node; n && n !== top.parent; n = n.parent) _chain.push(n);
  for (let i = _chain.length - 1; i >= 0; i--) { const n = _chain[i]; n.updateMatrix(); n.matrixWorld.multiplyMatrices(n.parent.matrixWorld, n.matrix); }
}
function aim(bone, dirWorld, w) {
  const child = bone.userData.child;
  if (!child) return;
  refreshDown(bone, child);
  bone.matrixWorld.decompose(_aimP, _aimW, _aimS);                    // where the bone is and how it is turned now
  _aimC.setFromMatrixPosition(child.matrixWorld);
  _aimD.subVectors(_aimC, _aimP);
  if (_aimD.lengthSq() < 1e-10) return;
  _aimD.normalize();
  _aimT.copy(dirWorld).normalize();
  _aimQ.setFromUnitVectors(_aimD, _aimT);                              // the smallest turn from where it points to where it should
  _aimQ.multiply(_aimW);                                               // new world rotation
  bone.parent.matrixWorld.decompose(_aimP, _aimPQ, _aimS);
  _aimQ.premultiply(_aimPQ.invert());                                  // back into the parent's space
  bone.quaternion.slerp(_aimQ, w);
  refreshDown(bone, child);                                            // keep the limb fresh down to the next joint (this rig has helper nodes in between)
}

// ---------- Dunks: keyframes of [upper, lower] directions per limb (player space: +x left, +y up, +z forward) ----------
const L_ = (u, l) => [u, l];
const mirX = (k) => k && [[-k[0][0], k[0][1], k[0][2]], [-k[1][0], k[1][1], k[1][2]]];
// legs: driving up, tucked at the top, reaching down for the landing
const LEG = {
  drive: [L_([0.1, -0.95, 0.25], [0.02, -0.98, -0.15]), L_([-0.1, -0.85, -0.45], [-0.02, -0.75, -0.65])],
  tuck: [L_([0.12, -0.55, 0.83], [0.02, -0.85, -0.52]), L_([-0.12, -0.75, 0.66], [-0.02, -0.7, -0.7])],
  land: [L_([0.1, -0.9, 0.42], [0.02, -0.99, 0.05]), L_([-0.1, -0.92, 0.38], [-0.02, -0.99, 0.08])],
};
const legs = (k) => ({ lL: k[0], lR: k[1] });
const both_ = (u, l) => ({ aL: L_(u, l), aR: mirX(L_(u, l)) });
const balance = L_([0.78, 0.2, 0.3], [0.5, 0.55, 0.4]);   // the free arm out for balance
const one = (u, l) => ({ aR: L_(u, l), aL: balance });
const DUNK_KEYS = {
  twohand: [
    [0.0, { ...both_([0.22, -0.35, 0.9], [0.1, 0.35, 0.93]), ...legs(LEG.drive) }],   // ball at the chest
    [0.16, { ...both_([0.18, 0.92, -0.05], [0.06, 0.95, -0.2]), ...legs(LEG.tuck) }], // up over the head
    [0.32, { ...both_([0.16, 0.85, -0.45], [0.05, 0.25, -0.96]), ...legs(LEG.tuck) }], // cocked behind it
    [0.4, { ...both_([0.15, 0.5, 0.86], [0.03, -0.45, 0.9]), ...legs(LEG.tuck) }],    // slam
    [0.46, { ...both_([0.2, 0.88, 0.42], [0.06, 0.97, 0.2]), ...legs(LEG.land) }],    // hanging on the rim
    [0.54, { ...both_([0.55, -0.35, 0.45], [0.35, -0.6, 0.6]), ...legs(LEG.land) }],   // let go, arms out to land
  ],
  onehand: [
    [0.0, { ...one([-0.2, -0.35, 0.9], [-0.1, 0.35, 0.93]), ...legs(LEG.drive) }],
    [0.18, { ...one([-0.14, 0.95, -0.05], [-0.05, 0.97, -0.2]), ...legs(LEG.tuck) }],
    [0.33, { ...one([-0.16, 0.86, -0.42], [-0.05, 0.3, -0.95]), ...legs(LEG.tuck) }],
    [0.4, { ...one([-0.12, 0.5, 0.86], [-0.02, -0.45, 0.9]), ...legs(LEG.tuck) }],
    [0.46, { ...one([-0.18, 0.9, 0.4], [-0.05, 0.98, 0.18]), ...legs(LEG.land) }],
    [0.54, { aR: L_([-0.55, -0.35, 0.45], [-0.35, -0.6, 0.6]), aL: L_([0.55, -0.35, 0.45], [0.35, -0.6, 0.6]), ...legs(LEG.land) }],
  ],
  tomahawk: [
    [0.0, { ...one([-0.2, -0.35, 0.9], [-0.1, 0.35, 0.93]), ...legs(LEG.drive) }],
    [0.14, { ...one([-0.14, 0.95, -0.15], [-0.05, 0.9, -0.42]), ...legs(LEG.tuck) }],
    [0.3, { ...one([-0.16, 0.62, -0.77], [-0.06, -0.05, -1]), ...legs(LEG.tuck) }],   // way back behind the head
    [0.4, { ...one([-0.12, 0.42, 0.9], [-0.02, -0.55, 0.83]), ...legs(LEG.tuck) }],   // chopped down through the rim
    [0.46, { ...one([-0.18, 0.9, 0.4], [-0.05, 0.98, 0.18]), ...legs(LEG.land) }],
    [0.54, { aR: L_([-0.55, -0.35, 0.45], [-0.35, -0.6, 0.6]), aL: L_([0.55, -0.35, 0.45], [0.35, -0.6, 0.6]), ...legs(LEG.land) }],
  ],
  windmill: [
    [0.0, { ...one([-0.2, -0.35, 0.9], [-0.1, 0.35, 0.93]), ...legs(LEG.drive) }],
    [0.2, { ...one([-0.25, -0.9, -0.35], [-0.2, -0.8, -0.55]), ...legs(LEG.tuck) }],
    [0.4, { ...one([-0.12, 0.45, 0.88], [-0.02, -0.5, 0.86]), ...legs(LEG.tuck) }],
    [0.46, { ...one([-0.18, 0.9, 0.4], [-0.05, 0.98, 0.18]), ...legs(LEG.land) }],
    [0.54, { aR: L_([-0.55, -0.35, 0.45], [-0.35, -0.6, 0.6]), aL: L_([0.55, -0.35, 0.45], [0.35, -0.6, 0.6]), ...legs(LEG.land) }],
  ],
};
// The alley-oop starts with both hands up, catching the lob
DUNK_KEYS.alley = [[0.0, { ...both_([0.18, 0.95, 0.3], [0.06, 0.9, 0.42]), ...legs(LEG.drive) }], ...DUNK_KEYS.twohand.slice(1)];
// How the body leans through a dunk (+ forward): into the gather, back for the cock, snapping forward on the slam
const DUNK_LEAN = [[0, 0.12], [0.16, -0.05], [0.32, -0.28], [0.4, 0.3], [0.46, 0.05], [0.54, 0]];
const TOMAHAWK_LEAN = [[0, 0.12], [0.14, -0.1], [0.3, -0.42], [0.4, 0.38], [0.46, 0.05], [0.54, 0]];
function sampleCurve(keys, t) {
  if (t <= keys[0][0]) return keys[0][1];
  for (let i = 1; i < keys.length; i++) if (t < keys[i][0]) { const [t0, a] = keys[i - 1], [t1, b] = keys[i]; const u = (t - t0) / (t1 - t0), s = u * u * (3 - 2 * u); return a + (b - a) * s; }
  return keys[keys.length - 1][1];
}
export function dunkLean(style, t) { return sampleCurve(style === 'tomahawk' ? TOMAHAWK_LEAN : DUNK_LEAN, t); }
// Smoothly blend the two keyframes around time t (directions are blended and re-normalised)
const _nv = (a) => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
function sampleKeys(keys, t) {
  let i = 1;
  while (i < keys.length && t >= keys[i][0]) i++;
  if (i >= keys.length) return keys[keys.length - 1][1];
  const [t0, A] = keys[i - 1], [t1, B] = keys[i];
  const u = Math.max(0, Math.min(1, (t - t0) / (t1 - t0))), s = u * u * (3 - 2 * u);
  const mix = (a, b) => (a && b ? [_nv(a[0].map((v, n) => v + (b[0][n] - v) * s)), _nv(a[1].map((v, n) => v + (b[1][n] - v) * s))] : (s < 0.5 ? a : b));
  return { aL: mix(A.aL, B.aL), aR: mix(A.aR, B.aR), lL: mix(A.lL, B.lL), lR: mix(A.lR, B.lR) };
}

// ---------- Finishes at the rim: keyframes for a right-handed finish (mirrored for the left hand) ----------
// Timed to the game: the player leaves the floor when the move starts, the ball is released at 0.3 s and he lands at
// about 0.74 s. Arms and legs are [upper, lower] directions in player space (+x his left, +y up, +z forward).
const FL = {   // legs
  plantL: [L_([0.07, -0.9, 0.42], [0.02, -0.96, -0.28]), L_([-0.07, -0.97, -0.25], [-0.02, -0.9, -0.44])],    // last step down on the left foot
  driveR: [L_([0.06, -0.99, -0.14], [0.02, -0.9, -0.43]), L_([-0.08, -0.48, 0.88], [-0.02, -0.98, 0.2])],     // left foot pushes off, right knee drives up
  peakR: [L_([0.06, -0.98, -0.08], [0.02, -0.92, -0.38]), L_([-0.08, -0.22, 0.97], [-0.02, -0.98, 0.16])],    // right knee as high as it goes
  float: [L_([0.08, -0.93, 0.2], [0.02, -0.97, -0.24]), L_([-0.08, -0.62, 0.78], [-0.02, -0.99, 0.1])],
  reach: [L_([0.09, -0.92, 0.38], [0.02, -0.99, 0.1]), L_([-0.09, -0.9, 0.42], [-0.02, -0.99, 0.08])],        // both feet reaching down to land
  splitL: [L_([0.42, -0.9, 0.1], [0.15, -0.98, -0.1]), L_([-0.1, -0.97, -0.2], [-0.03, -0.93, -0.36])],       // a long step out to his left (euro)
};
const FA = {   // arms
  gatherR: { aR: L_([-0.32, -0.72, 0.62], [-0.12, 0.25, 0.96]), aL: L_([0.2, -0.68, 0.7], [-0.4, 0.22, 0.89]) },   // ball at the right hip, left hand on it
  chestR: { aR: L_([-0.36, -0.12, 0.92], [-0.12, 0.86, 0.5]), aL: L_([0.18, -0.08, 0.98], [-0.42, 0.72, 0.55]) },  // carried up past the chest
  reachR: { aR: L_([-0.15, 0.9, 0.41], [-0.05, 0.97, 0.24]), aL: L_([0.58, -0.05, 0.81], [0.25, 0.42, 0.87]) },    // full extension, the off arm bent, guarding
  flickR: { aR: L_([-0.13, 0.94, 0.32], [-0.04, 0.72, 0.69]), aL: L_([0.6, -0.12, 0.79], [0.32, 0.32, 0.89]) },     // the wrist rolls over, the ball is gone
  downR: { aR: L_([-0.3, 0.42, 0.86], [-0.12, 0.62, 0.78]), aL: L_([0.5, -0.45, 0.74], [0.32, -0.05, 0.95]) },
  landR: { aR: L_([-0.42, -0.82, 0.4], [-0.22, -0.48, 0.85]), aL: L_([0.42, -0.82, 0.4], [0.22, -0.48, 0.85]) },   // arms come down and out to land
};
const legsOf = (k) => ({ lL: k[0], lR: k[1] });
const FIN_KEYS = {
  layup: [
    [0.0, { ...FA.gatherR, ...legsOf(FL.plantL) }],
    [0.08, { ...FA.gatherR, ...legsOf(FL.driveR) }],
    [0.16, { ...FA.chestR, ...legsOf(FL.peakR) }],
    [0.27, { ...FA.reachR, ...legsOf(FL.peakR) }],
    [0.34, { ...FA.flickR, ...legsOf(FL.peakR) }],
    [0.48, { ...FA.downR, ...legsOf(FL.float) }],
    [0.64, { ...FA.landR, ...legsOf(FL.reach) }],
  ],
  // the euro: a long step out to the side with the ball carried low and away, then up and in
  euro: [
    [0.0, { ...FA.gatherR, ...legsOf(FL.plantL) }],
    [0.1, { aR: L_([-0.5, -0.7, 0.5], [-0.3, 0.1, 0.95]), aL: L_([0.05, -0.65, 0.76], [-0.55, 0.15, 0.82]), ...legsOf(FL.splitL) }],
    [0.2, { ...FA.chestR, ...legsOf(FL.driveR) }],
    [0.29, { ...FA.reachR, ...legsOf(FL.peakR) }],
    [0.36, { ...FA.flickR, ...legsOf(FL.peakR) }],
    [0.5, { ...FA.downR, ...legsOf(FL.float) }],
    [0.64, { ...FA.landR, ...legsOf(FL.reach) }],
  ],
  // the reverse: under the rim with his back to it, the ball goes up over his head and back off the far side
  reverse: [
    [0.0, { ...FA.gatherR, ...legsOf(FL.plantL) }],
    [0.1, { ...FA.chestR, ...legsOf(FL.driveR) }],
    [0.2, { aR: L_([-0.2, 0.86, -0.47], [-0.08, 0.9, -0.42]), aL: L_([0.5, -0.35, 0.79], [-0.1, 0.35, 0.93]), ...legsOf(FL.peakR) }],
    [0.3, { aR: L_([-0.15, 0.84, -0.52], [-0.05, 0.6, -0.8]), aL: L_([0.55, -0.3, 0.78], [0.0, 0.35, 0.94]), ...legsOf(FL.peakR) }],
    [0.48, { aR: L_([-0.45, 0.1, -0.2], [-0.25, -0.1, 0.55]), aL: L_([0.48, -0.55, 0.68], [0.28, -0.15, 0.95]), ...legsOf(FL.float) }],
    [0.64, { ...FA.landR, ...legsOf(FL.reach) }],
  ],
  // the floater: a soft one-hand push from above the forehead, both knees a little bent as he floats
  floater: [
    [0.0, { aR: L_([-0.3, -0.45, 0.84], [-0.1, 0.45, 0.89]), aL: L_([0.22, -0.4, 0.89], [-0.38, 0.4, 0.83]), lL: L_([0.07, -0.93, 0.32], [0.02, -0.97, -0.24]), lR: L_([-0.07, -0.95, -0.2], [-0.02, -0.9, -0.42]) }],
    [0.14, { aR: L_([-0.22, 0.62, 0.75], [-0.06, 0.96, 0.27]), aL: L_([0.18, 0.58, 0.79], [-0.2, 0.9, 0.38]), ...legsOf(FL.float) }],
    [0.28, { aR: L_([-0.16, 0.74, 0.65], [-0.05, 0.72, 0.69]), aL: L_([0.42, 0.42, 0.8], [0.22, 0.66, 0.72]), ...legsOf(FL.float) }],
    [0.42, { aR: L_([-0.16, 0.78, 0.6], [-0.04, 0.5, 0.86]), aL: L_([0.48, -0.3, 0.82], [0.3, 0.12, 0.95]), ...legsOf(FL.float) }],
    [0.6, { ...FA.landR, ...legsOf(FL.reach) }],
  ],
};
// Leaning through a finish (+ forward): into the gather, upright at the top, a little forward to land
const FIN_LEAN = { layup: [[0, 0.2], [0.14, 0.08], [0.3, -0.04], [0.5, 0.02], [0.7, 0.12]], floater: [[0, 0.14], [0.2, -0.02], [0.4, -0.06], [0.65, 0.08]], reverse: [[0, 0.18], [0.2, -0.12], [0.35, -0.16], [0.6, 0.08]] };
FIN_LEAN.euro = FIN_LEAN.layup;
export function finishLean(style, t) { return sampleCurve(FIN_LEAN[style] || FIN_LEAN.layup, t); }
// Mirror a pose left to right (a left-handed finish)
const mx = (k) => (k ? [[-k[0][0], k[0][1], k[0][2]], k[1] === 'ball' ? 'ball' : [-k[1][0], k[1][1], k[1][2]]] : k);
function mirrorPose(k) { return { aL: mx(k.aR), aR: mx(k.aL), lL: mx(k.lR), lR: mx(k.lL) }; }

// ---------- Off balance: broken ankles (a fall to the floor and back up) and smaller stumbles ----------
const FALL = [
  [0.0, { aL: L_([0.75, 0.35, 0.55], [0.4, 0.75, 0.5]), aR: L_([-0.75, 0.35, 0.55], [-0.4, 0.75, 0.5]), lL: L_([0.3, -0.75, 0.6], [0.1, -0.95, -0.3]), lR: L_([-0.3, -0.75, 0.6], [-0.1, -0.95, -0.3]) }],
  [0.16, { aL: L_([0.55, -0.55, -0.62], [0.25, -0.9, -0.35]), aR: L_([-0.55, -0.55, -0.62], [-0.25, -0.9, -0.35]), lL: L_([0.2, -0.04, 0.98], [0.05, -0.2, 0.98]), lR: L_([-0.14, 0.25, 0.96], [-0.04, -0.42, 0.9]) }],
  [0.44, { aL: L_([0.5, -0.65, -0.57], [0.2, -0.95, -0.25]), aR: L_([-0.5, -0.65, -0.57], [-0.2, -0.95, -0.25]), lL: L_([0.2, 0.02, 0.98], [0.05, -0.24, 0.97]), lR: L_([-0.14, 0.45, 0.88], [-0.04, -0.7, 0.71]) }],
  [0.54, { aL: L_([0.45, -0.75, -0.4], [0.25, -0.95, 0.1]), aR: L_([-0.45, -0.75, -0.4], [-0.25, -0.95, 0.1]), lL: L_([0.2, 0.62, 0.76], [0.05, -0.92, 0.38]), lR: L_([-0.2, 0.62, 0.76], [-0.05, -0.92, 0.38]) }],
  [0.66, { aL: L_([0.45, -0.85, 0.27], [0.25, -0.9, 0.35]), aR: L_([-0.45, -0.85, 0.27], [-0.25, -0.9, 0.35]), lL: L_([0.15, -0.35, 0.92], [0.03, -0.95, -0.3]), lR: L_([-0.15, -0.35, 0.92], [-0.03, -0.95, -0.3]) }],
  [0.8, { aL: L_([0.3, -0.9, 0.3], [0.15, -0.7, 0.7]), aR: L_([-0.3, -0.9, 0.3], [-0.15, -0.7, 0.7]), lL: L_([0.1, -0.9, 0.42], [0.02, -0.97, -0.24]), lR: L_([-0.1, -0.9, 0.42], [-0.02, -0.97, -0.24]) }],
];
// (how low the hips go comes from the legs: the body is lowered until the feet are on the floor)
const FALL_LEAN = [[0, -0.2], [0.16, -0.5], [0.44, -0.42], [0.54, 0.1], [0.66, 0.4], [0.8, 0.12], [1, 0]];
// A rebound chinned: elbows out wide, the forearms level, the ball pulled in under the chin against the chest (not over the face)
const CHIN = { aL: L_([0.89, -0.45, 0.03], [-0.75, 0.15, 0.62]), aR: L_([-0.89, -0.45, 0.03], [0.75, 0.15, 0.62]) };
const LURCH = { aL: L_([0.75, -0.3, 0.35], [0.5, 0.05, 0.75]), aR: L_([-0.6, -0.5, 0.45], [-0.3, -0.1, 0.9]) };   // arms out low, catching his balance

// ---------- Celebrations: who does what after a basket ----------
// Each is a short loop of keyframes (seconds). The scorer picks one by the kind of basket; teammates clap or point at him.
const CEL = {
  flex: { len: 1.0, keys: [
    [0, { aL: L_([0.97, -0.12, 0.2], [0.12, 0.96, -0.25]), aR: L_([-0.97, -0.12, 0.2], [-0.12, 0.96, -0.25]) }],
    [0.5, { aL: L_([0.97, -0.02, 0.22], [0.02, 0.99, -0.12]), aR: L_([-0.97, -0.02, 0.22], [-0.02, 0.99, -0.12]) }],
    [1.0, { aL: L_([0.97, -0.12, 0.2], [0.12, 0.96, -0.25]), aR: L_([-0.97, -0.12, 0.2], [-0.12, 0.96, -0.25]) }]], lean: -0.1 },
  roar: { len: 1.2, keys: [
    [0, { aL: L_([0.72, -0.6, 0.35], [0.5, -0.1, 0.86]), aR: L_([-0.72, -0.6, 0.35], [-0.5, -0.1, 0.86]) }],
    [0.6, { aL: L_([0.8, -0.5, 0.33], [0.55, 0.1, 0.83]), aR: L_([-0.8, -0.5, 0.33], [-0.55, 0.1, 0.83]) }],
    [1.2, { aL: L_([0.72, -0.6, 0.35], [0.5, -0.1, 0.86]), aR: L_([-0.72, -0.6, 0.35], [-0.5, -0.1, 0.86]) }]], lean: -0.16 },
  three: { len: 1.4, keys: [   // three fingers held high
    [0, { aR: L_([-0.25, 0.96, 0.1], [-0.08, 0.99, 0.08]), aL: L_([0.4, -0.85, 0.35], [0.2, -0.5, 0.85]) }],
    [0.7, { aR: L_([-0.3, 0.94, 0.15], [-0.12, 0.98, 0.15]), aL: L_([0.42, -0.83, 0.37], [0.22, -0.45, 0.86]) }],
    [1.4, { aR: L_([-0.25, 0.96, 0.1], [-0.08, 0.99, 0.08]), aL: L_([0.4, -0.85, 0.35], [0.2, -0.5, 0.85]) }]], lean: -0.04 },
  point: { len: 1.4, keys: [   // pointing to the sky
    [0, { aR: L_([-0.1, 0.85, 0.52], [-0.04, 0.9, 0.44]), aL: L_([0.3, -0.9, 0.3], [0.1, -0.6, 0.8]) }],
    [0.7, { aR: L_([-0.12, 0.9, 0.42], [-0.05, 0.95, 0.3]), aL: L_([0.32, -0.88, 0.34], [0.12, -0.55, 0.83]) }],
    [1.4, { aR: L_([-0.1, 0.85, 0.52], [-0.04, 0.9, 0.44]), aL: L_([0.3, -0.9, 0.3], [0.1, -0.6, 0.8]) }]], lean: 0 },
  chest: { len: 0.6, keys: [   // a thump on the chest
    [0, { aR: L_([-0.55, -0.45, 0.7], [0.72, 0.42, 0.55]), aL: L_([0.3, -0.92, 0.25], [0.15, -0.7, 0.7]) }],
    [0.3, { aR: L_([-0.6, -0.3, 0.74], [0.78, 0.35, 0.52]), aL: L_([0.3, -0.92, 0.25], [0.15, -0.7, 0.7]) }],
    [0.6, { aR: L_([-0.55, -0.45, 0.7], [0.72, 0.42, 0.55]), aL: L_([0.3, -0.92, 0.25], [0.15, -0.7, 0.7]) }]], lean: -0.06 },
  clap: { len: 0.42, keys: [
    [0, { aL: L_([0.38, -0.55, 0.74], [-0.42, 0.42, 0.8]), aR: L_([-0.38, -0.55, 0.74], [0.42, 0.42, 0.8]) }],
    [0.21, { aL: L_([0.45, -0.52, 0.72], [0.05, 0.4, 0.92]), aR: L_([-0.45, -0.52, 0.72], [-0.05, 0.4, 0.92]) }],
    [0.42, { aL: L_([0.38, -0.55, 0.74], [-0.42, 0.42, 0.8]), aR: L_([-0.38, -0.55, 0.74], [0.42, 0.42, 0.8]) }]], lean: 0.02 },
};
function celebrationFor(ctx) {
  const c = ctx.celeb;
  if (!c) return null;
  const seed = ((ctx.idx || 0) * 7 + Math.floor(c.at || 0)) % 4;
  if (c.scorer) {
    if (c.kind === 'dunk') return ['flex', 'roar', 'flex', 'chest'][seed];
    if (c.kind === 'three') return ['three', 'three', 'point', 'chest'][seed];
    return ['point', 'chest', 'flex', 'point'][seed];
  }
  return seed < 2 ? 'clap' : null;   // half the teammates clap, the rest get back
}

// Which pose each arm/leg should take. Returns { aL, aR, lL, lR } with [upperDir, lowerDir] or null.
// ---------- Body language: the spine bends, the head watches the play, the shoulders turn against the hips ----------
// Basketball players are never stiff planks: they sit into stances by bending at the hips (the back stays long and the
// head stays up), they watch the ball, and their shoulders counter-rotate against their hips as they run. These
// rotations go on top of whatever the clips and the procedural pose did, and step aside while a captured clip
// (a jump shot, a jump, a sprint, a standing dribble) moves the body itself.
const UP = new THREE.Vector3(0, 1, 0);
const _bq = new THREE.Quaternion(), _bq2 = new THREE.Quaternion(), _bq3 = new THREE.Quaternion();
const _bv = new THREE.Vector3(), _bv2 = new THREE.Vector3(), _bv3 = new THREE.Vector3(), _bfw = new THREE.Vector3();
// Turn a bone by a rotation given in world space (its world matrix and its parent's must be up to date)
const _dp = new THREE.Vector3(), _ds = new THREE.Vector3();
const worldQ = (o, q) => { o.matrixWorld.decompose(_dp, q, _ds); return q; };   // matrices must be fresh (refreshDown)
function rotateWorld(bone, dq) {
  worldQ(bone, _bq2);
  worldQ(bone.parent, _bq3);
  bone.quaternion.copy(_bq3.invert().multiply(dq).multiply(_bq2));
  bone.updateMatrix();
  bone.matrixWorld.multiplyMatrices(bone.parent.matrixWorld, bone.matrix);
}
// The spine, neck and head, found once per model; and which way the face points in the head bone's own space
function bodyRig(model, b) {
  const spine = [];
  let neck = null;
  model.traverse((o) => {
    if (!o.isBone) return;
    const id = boneId(o.name);
    if (id === 'waist' || id === 'spine' || id === 'chest' || id === 'torso') spine.push(o);
    if (!neck && /^neck/.test(id)) neck = o;
  });
  const head = b.head || null;
  if (!head) return null;
  model.updateMatrixWorld(true);
  const fwd = new THREE.Vector3(0, 0, 1).applyAxisAngle(UP, model.rotation.y);
  const faceLocal = fwd.applyQuaternion(head.getWorldQuaternion(new THREE.Quaternion()).invert()).normalize();
  const all = [...spine, neck, head].filter(Boolean);
  for (const o of all) o.userData.bindQ = o.quaternion.clone();
  return { spine: spine.slice(0, 3), neck, head, faceLocal, all };
}
// Before the clips play: put the spine and head back to rest, so the rotations below never pile up frame after frame
// on bones a clip does not animate
function resetBody(player) {
  const r = player.bodyRig;
  if (r) for (const o of r.all) o.quaternion.copy(o.userData.bindQ);
}
// How far he bends at the hips (radians) for what he is doing
function bendFor(state, speed, ctx) {
  if (ctx.stumble && ctx.stumble.big) return 0;
  if (['shoot', 'ft', 'dunk', 'layup', 'dive', 'sit', 'celebrate'].includes(state) || ctx.airborne || ctx.refSignal) return 0;
  const sprint = Math.min(1, Math.max(0, (speed - 5) / 3.5));
  if (ctx.restPose === 'knees') return 0.72;
  if (state === 'steal') return 0.3;
  if (ctx.postT > 0) return 0.4;
  if (ctx.defending && speed < 4.6) return 0.6;                      // a real stance: hips back, chest over the knees
  if (ctx.hasBall) return speed < 1.2 ? 0.42 : 0.26 + 0.08 * sprint; // over the ball, protecting it
  if (state === 'run') return 0.06 + 0.1 * sprint;
  if (state === 'walk') return 0.05;
  if (ctx.restPose === 'ready') return 0.22;
  return 0.04;
}
// Where he looks
function lookTarget(player, state, ctx, out) {
  if (ctx.lookAt) return out.copy(ctx.lookAt);            // a cutscene says where he looks
  if (ctx.refSignal || !ctx.ballPos) return ctx.ballPos ? out.copy(ctx.ballPos) : null;
  if (['shoot', 'ft', 'layup', 'dunk'].includes(state) && ctx.hoop) return out.set(ctx.hoop.x, 3.05, ctx.hoop.z || 0);   // eyes on the rim
  if (ctx.hasBall && ctx.hoop) {
    // the ball handler looks up the floor, with a glance down at the ball now and then
    const glance = Math.sin((player.life || 0) * 0.7 + (ctx.idx || 0)) > 0.93;
    return glance ? out.copy(ctx.ballPos) : out.set(ctx.hoop.x, 2.0, (ctx.hoop.z || 0) * 0.5 + player.pos.z * 0.5);
  }
  if (ctx.defending && ctx.holderPos && Math.hypot(ctx.holderPos.x - player.pos.x, ctx.holderPos.z - player.pos.z) < 3) return out.set(ctx.holderPos.x, 1.15, ctx.holderPos.z);   // on the ball: watch his hips, not his eyes
  return out.copy(ctx.ballPos);
}
function bodyLayer(player, dt, state, speed, ctx, yaw, model) {
  const r = player.bodyRig;
  if (!r || state === 'sit') return;
  const O = player.ov || {};
  // Captured clips that move the spine themselves: the bend and twist give way to them
  const clipW = Math.max(O.jumpshot ? O.jumpshot.w : 0, O.jump ? O.jump.w : 0, O.run ? O.run.w * 0.65 : 0,
    speed < 0.6 && ctx.hasBall ? 0.45 * Math.max(O.dribbleLeft ? O.dribbleLeft.w : 0, O.dribbleRight ? O.dribbleRight.w : 0) : 0);
  const k = Math.min(1, dt * 7);
  player.bendS = (player.bendS || 0) + (bendFor(state, speed, ctx) * (1 - clipW) - (player.bendS || 0)) * k;
  // the shoulders turn against the hips on every stride
  const striding = state === 'walk' || state === 'run';
  const stride = striding ? Math.min(1, Math.max(0, (speed - 1.2) / 4.5)) : 0;
  const twist = striding ? -Math.sin(player.walkPhase || 0) * (0.07 + 0.13 * stride) * (1 - clipW) : 0;
  player.twistS = (player.twistS || 0) + (twist - (player.twistS || 0)) * Math.min(1, dt * 16);
  const fw = _bfw.set(Math.sin(yaw), 0, Math.cos(yaw));
  const side = _bv3.crossVectors(UP, fw).normalize();          // bending about this axis tips the chest forward
  const top = model;
  const parts = [0.38, 0.34, 0.28];
  // Contact: the chest is knocked away from the hit and twists a little, then recovers
  let hitBack = 0, hitSide = 0;
  if (ctx.bumpT > 0) {
    const e = Math.sin(Math.min(1, ctx.bumpT / 0.42) * Math.PI) * (ctx.bumpAmt || 0.5);
    hitBack = (ctx.bumpX * fw.x + ctx.bumpZ * fw.z) * 0.42 * e;           // pushed backwards: lean back (a negative bend)
    hitSide = (ctx.bumpX * side.x + ctx.bumpZ * side.z) * 0.34 * e;       // pushed sideways: tip over to that side
  }
  r.spine.forEach((bone, i) => {
    refreshDown(top, bone);
    _bq.setFromAxisAngle(side, (player.bendS + hitBack) * (parts[i] || 0.3));
    if (hitSide) _bq.premultiply(_bq2.setFromAxisAngle(fw, -hitSide * (parts[i] || 0.3)));
    if (i === r.spine.length - 1 && player.twistS) _bq.premultiply(_bq2.setFromAxisAngle(UP, player.twistS));
    rotateWorld(bone, _bq);
  });
  // The head: turn toward what he is watching (a neck can only turn so far), the eyes stay up when the back bends
  const tgt = lookTarget(player, state, ctx, _bv);
  if (!tgt) return;
  refreshDown(top, r.head);
  const hp = _bv2.setFromMatrixPosition(r.head.matrixWorld);
  const d = tgt.sub(hp);
  const horiz = Math.hypot(d.x, d.z) || 1e-6;
  let a = Math.atan2(fw.z * d.x - fw.x * d.z, fw.x * d.x + fw.z * d.z);
  a = Math.max(-1.25, Math.min(1.25, a));
  const pitch = Math.max(-0.55, Math.min(0.45, Math.atan2(d.y, horiz)));
  const want = _bv.set(Math.sin(yaw + a) * Math.cos(pitch), Math.sin(pitch), Math.cos(yaw + a) * Math.cos(pitch));
  // the head turns smoothly, not instantly
  if (!player.lookDir) player.lookDir = want.clone();
  player.lookDir.lerp(want, Math.min(1, dt * 7)).normalize();
  const w = (state === 'dunk' ? 0.5 : 0.85) * (1 - 0.5 * (O.jumpshot ? O.jumpshot.w : 0));
  const turn = (bone, share) => {
    refreshDown(top, r.head);
    const face = _bv2.copy(r.faceLocal).applyQuaternion(worldQ(r.head, _bq3));
    _bq.setFromUnitVectors(face, player.lookDir);
    _bq.slerp(_bq2.identity(), 1 - w * share);
    rotateWorld(bone, _bq);
  };
  if (r.neck) turn(r.neck, 0.4);
  turn(r.head, 1);
}

// ---------- Signature jump shots ----------
// Every shooter has his own form, kept for his whole career: how quickly he gets to his set point, how high he
// releases, how long he holds the follow-through, a leg kick or a little sidearm flick. Only the look changes: the
// timing of the shot meter and the chance of making it are the same for everyone.
export const SHOT_SIGS = [
  { name: 'Classic', tempo: 1, height: 0, follow: 1, kick: 0, side: 0, lean: 0 },
  { name: 'Quick release', tempo: 1.9, height: -0.05, follow: 1.3, kick: 0, side: 0, lean: 0.03 },
  { name: 'High release', tempo: 1, height: 0.26, follow: 0.75, kick: 0, side: 0, lean: -0.03 },
  { name: 'Push shot', tempo: 0.8, height: -0.22, follow: 1.1, kick: 0, side: 0, lean: 0.04 },
  { name: 'Leg kick', tempo: 1.15, height: 0.08, follow: 0.9, kick: 1, side: 0, lean: -0.06 },
  { name: 'Side flick', tempo: 1.3, height: 0.04, follow: 1.15, kick: 0, side: 0.2, lean: 0 },
  { name: 'Slow and smooth', tempo: 0.7, height: 0.12, follow: 0.6, kick: 0, side: 0, lean: -0.02 },
];
const sigHash = (str) => { let h = 2166136261; for (const ch of String(str)) { h ^= ch.charCodeAt(0); h = Math.imul(h, 16777619); } return h >>> 0; };
export function shotSigOf(data) {
  if (data && data.shotSig != null && SHOT_SIGS[data.shotSig]) return SHOT_SIGS[data.shotSig];
  return SHOT_SIGS[sigHash(`${data && data.first}|${data && data.last}|${data && data.number}|shot`) % SHOT_SIGS.length];
}
const _sq = new THREE.Quaternion(), _sv = new THREE.Vector3(), _sf = new THREE.Vector3();
// On top of the captured jump shot: raise or lower the shooting arm and tip it out to the side, by the shooter's form
function signatureArm(player, yaw, model) {
  const o = player.ov && player.ov.jumpshot, sig = player.shotSig, b = player.bones;
  if (!o || !sig || o.w < 0.6 || !b || !b.uaR || (!sig.height && !sig.side)) return;
  const w = o.w;
  _sf.set(Math.sin(yaw), 0, Math.cos(yaw));
  refreshDown(model, b.uaR);
  if (sig.height) { _sv.crossVectors(UP, _sf).normalize(); _sq.setFromAxisAngle(_sv, -sig.height * w); rotateWorld(b.uaR, _sq); }
  if (sig.side) { _sq.setFromAxisAngle(_sf, -sig.side * w); rotateWorld(b.uaR, _sq); }
}

function choosePose(p, state, ctx) {
  if (ctx.cutPose) return { aL: null, aR: null, lL: null, lR: null, ...ctx.cutPose };   // a cutscene poses him itself (handshake, wave)
  const out = { aL: null, aR: null, lL: null, lR: null };
  const mir = (d) => [-d[0], d[1], d[2]];
  const both = (u, f) => { out.aL = [u, f]; out.aR = [mir(u), mir(f)]; };
  const style = ctx.style;
  if (ctx.refSignal) {
    // Referee signals
    const t = ctx.t || 0;
    switch (ctx.refSignal) {
      case 'foul': out.aR = [[-0.15, 1, 0.05], [-0.05, 1, 0.12]]; break;                       // fist raised
      case 'two': out.aR = [[-0.2, 0.98, 0.05], [-0.05, 1, 0.1]]; break;
      case 'three': both([0.25, 0.95, 0.1], [0.1, 1, 0.1]); break;                            // both arms up
      case 'point': { const d = ctx.refPoint || [0, 0.05, 1]; out.aR = [d, d]; break; }        // arm out toward the end
      case 'tee': out.aL = [[0.55, 0.4, 0.45], [0.1, 0.95, 0.1]]; out.aR = [[-0.1, 0.05, 0.9], [0.45, 0.1, 0.9]]; break; // timeout T
      case 'travel': {                                                                          // rolling hands
        const a = t * 9;
        out.aL = [[0.45, -0.15, 0.5], [0.25, Math.sin(a) * 0.7, 0.6 + Math.cos(a) * 0.35]];
        out.aR = [[-0.45, -0.15, 0.5], [-0.25, Math.sin(a + 3) * 0.7, 0.6 + Math.cos(a + 3) * 0.35]];
        break;
      }
      default: break;
    }
  } else if (ctx.stumble && ctx.stumble.big && !ctx.airborne) {
    const k = sampleKeys(FALL, ctx.stumble.u);
    out.aL = k.aL; out.aR = k.aR; out.lL = k.lL; out.lR = k.lR; out.rate = 30;
  } else if (ctx.stumble && !ctx.airborne && (!ctx.hasBall || state === 'idle' || state === 'dribble' || state === 'walk' || state === 'run')) {
    // Rocked back: the arms go out and a foot steps back to catch him, then he recovers.
    // With the ball he looks after it first: held tight in the chest if he has just caught it or picked it up, otherwise
    // he keeps it alive with the dribbling hand while only the other arm flies out for balance
    if (ctx.hasBall && ((ctx.chinT || 0) > 0 || (ctx.catchT || 0) > 0)) {
      out.aL = CHIN.aL; out.aR = CHIN.aR;
    } else if (ctx.hasBall) {
      const s = ctx.ballSide >= 0 ? 1 : -1;
      const drib = [[s * 0.3, -0.75, 0.35], 'ball'];
      if (s > 0) { out.aL = drib; out.aR = mirX(LURCH.aL); } else { out.aR = drib; out.aL = LURCH.aL; }
    } else { out.aL = LURCH.aL; out.aR = LURCH.aR; }
    out.rateA = 24;
    const g = Math.sin(Math.min(1, ctx.stumble.u * 1.4) * Math.PI);
    const f = 0.35 * g, b = -0.4 * g;   // front thigh forward, back thigh behind him
    out.lL = L_([0.22, -Math.cos(f), Math.sin(f)], [0.08, -Math.cos(f - 0.7 * g), Math.sin(f - 0.7 * g)]);
    out.lR = L_([-0.2, -Math.cos(b), Math.sin(b)], [-0.06, -Math.cos(b - 0.35 * g), Math.sin(b - 0.35 * g)]); out.rateL = 30;
  } else if (ctx.passT > 0 && ctx.passLocal) {
    // The ball leaves as the pass starts: the arms snap out toward the target (thumbs down), hold the follow-through,
    // then drop. Chest and bounce passes come from the chest, a lob from over the head; across the body it is one arm.
    const t = 0.32 - ctx.passT, st = ctx.passStyle;
    const [px, pz] = ctx.passLocal;
    const y = st === 'bounce' ? -0.55 : st === 'lob' ? 0.62 : -0.06;
    const tg = _nv([px, y, pz]);
    const reach = (sd) => L_(_nv([tg[0] * 0.85 + sd * 0.24, tg[1] - 0.1, tg[2] * 0.85]), _nv([tg[0] + sd * 0.05, tg[1] + 0.04, tg[2]]));
    const setA = (sd) => (st === 'lob' ? L_([sd * 0.25, 0.86, 0.44], [-sd * 0.1, 0.92, -0.38]) : L_([sd * 0.42, -0.42, 0.8], [-sd * 0.5, 0.2, 0.84]));
    const relax = (sd) => L_([sd * 0.3, -0.86, 0.4], [sd * 0.16, -0.42, 0.89]);
    const one = Math.abs(px) > 0.75 ? Math.sign(px) : 0;
    const arm = (sd) => (one && sd !== one ? [[0, balance], [0.32, relax(sd)]] : [[0, setA(sd)], [0.07, reach(sd)], [0.17, reach(sd)], [0.32, relax(sd)]]);
    const keys = (sd) => arm(sd).map(([tt, a]) => [tt, sd > 0 ? { aL: a } : { aR: a }]);
    out.aL = sampleKeys(keys(1), t).aL; out.aR = sampleKeys(keys(-1), t).aR; out.rateA = 45;
    // step into it when standing (with the leg on the side he passes to; straight ahead, the left)
    if ((ctx.speed || 0) < 2.2 && !ctx.airborne) {
      const s = one || 1;
      const lead = L_([s * 0.1, -0.9, 0.42], [s * 0.02, -0.99, 0.12]), trail = L_([-s * 0.06, -0.97, -0.24], [-s * 0.02, -0.94, -0.33]);
      const neutral = (sd) => L_([sd * 0.08, -0.99, 0.06], [sd * 0.02, -1, -0.02]);
      const st2 = sampleKeys([[0, { lL: neutral(1), lR: neutral(-1) }], [0.09, s > 0 ? { lL: lead, lR: trail } : { lL: trail, lR: lead }], [0.32, { lL: neutral(1), lR: neutral(-1) }]], t);
      out.lL = st2.lL; out.lR = st2.lR; out.rateL = 40;
    }
  } else if (ctx.catching && !ctx.hasBall) {
    // A pass on its way: both hands up as a target, reaching for the ball
    const wx = ctx.catching.x - p.pos.x, wz = ctx.catching.z - p.pos.z, wy = ctx.catching.y - (p.y + p.data.height * 0.72);
    const c = Math.cos(p.facing), sn = Math.sin(p.facing);
    const d = _nv([wx * c - wz * sn, Math.max(-0.5, Math.min(0.8, wy / Math.max(0.6, Math.hypot(wx, wz)))), wx * sn + wz * c]);
    const hand = (sd) => L_(_nv([d[0] * 0.8 + sd * 0.3, d[1] - 0.15, Math.max(0.3, d[2]) * 0.8]), _nv([d[0] - sd * 0.12, d[1] + 0.1, Math.max(0.35, d[2])]));
    out.aL = hand(1); out.aR = hand(-1); out.rateA = 14;
  } else if (ctx.hasBall && ctx.airborne && state === 'jump' && (!ctx.move || ctx.move === 'stepback')) {   // a step-back hop gathers it too
    // The ball taken in the air (a rebound, a lob): held high in both hands until he lands
    out.aL = L_([0.32, 0.72, 0.6], [-0.42, 0.62, 0.66]); out.aR = L_([-0.32, 0.72, 0.6], [0.42, 0.62, 0.66]); out.rateA = 26;
  } else if (ctx.hasBall && (ctx.chinT || 0) > 0 && !ctx.airborne) {
    // A rebound: the ball tucked under the chin, elbows out, a wide base
    out.aL = CHIN.aL; out.aR = CHIN.aR; out.rateA = 22;
  } else if (ctx.hasBall && (ctx.catchT || 0) > 0 && !ctx.airborne) {
    // Just caught it: the ball comes into the chest before he does anything with it
    out.aL = L_([0.42, -0.82, 0.32], [-0.5, 0.25, 0.83]); out.aR = L_([-0.42, -0.82, 0.32], [0.5, 0.25, 0.83]); out.rateA = 26;
  } else if (state === 'shoot' || state === 'ft') {
    if (!ctx.released) both([0.2, 0.5, 0.82], [-0.14, 0.97, 0.12]);          // ball set above the forehead
    else { out.aR = [[-0.14, 0.86, 0.5], [-0.04, 0.72, 0.7]]; out.aL = [[0.3, 0.35, 0.75], [0.1, 0.85, 0.35]]; } // follow-through
    if (style === 'fadeaway') out.lR = [[-0.05, -0.7, 0.72], [0, -0.9, -0.42]]; // lead knee up as he leans away
    else if (p.shotSig && p.shotSig.kick && (ctx.released || ctx.airborne)) out.lR = [[-0.05, -0.6, 0.8], [0, -0.88, 0.47]];   // his leg kicks out on the release
  } else if (state === 'layup') {
    // Keyframed finishes (gather, knee drive, extension, wrist flick, arms out to land), with the outside hand
    let k = sampleKeys(FIN_KEYS[style] || FIN_KEYS.layup, ctx.actionT || 0);
    if (p.finishHand === 'left') k = mirrorPose(k);
    // the limbs come off the run gently, then track the keys tightly (the gather is quick, but not a lurch)
    out.aL = k.aL; out.aR = k.aR; out.lL = k.lL; out.lR = k.lR; out.rate = 16 + 24 * Math.min(1, (ctx.actionT || 0) / 0.12);
  } else if (state === 'dunk') {
    // Keyframed dunks, timed to the game's dunk (the ball is released at 0.38 s, he lands at about 0.55 s): gather, lift, cock, slam, hang, land
    const t = ctx.actionT || 0;
    const k = sampleKeys(DUNK_KEYS[style] || DUNK_KEYS.twohand, t);
    out.aL = k.aL; out.aR = k.aR; out.lL = k.lL; out.lR = k.lR;
    if (style === 'windmill' && t > 0.02 && t < 0.38) {
      // The ball arm travels a full circle: down, back, over the top and through the rim
      const u = (t - 0.02) / 0.36, a = -Math.PI / 2 - u * (Math.PI * 1.5 + 0.55);
      out.aR = [[-0.28, Math.sin(a), Math.cos(a)], [-0.2, Math.sin(a - 0.35), Math.cos(a - 0.35)]];
    }
  } else if (state === 'dive') {
    both([0.3, 0.1, 0.95], [0.1, 0.15, 1]);                                     // arms stretched out at the ball
    out.lL = [[0.12, -0.5, -0.86], [0.05, -0.3, -0.95]]; out.lR = [[-0.12, -0.5, -0.86], [-0.05, -0.3, -0.95]];   // legs trailing behind
  } else if (state === 'steal') {
    const t = ctx.actionT || 0;
    // Direction from the shoulder to the ball, in the player's own space, so the arm really reaches for it
    let dx = 0, dy = -0.2, dz = 1;
    if (ctx.ballPos) {
      const wx = ctx.ballPos.x - p.pos.x, wz = ctx.ballPos.z - p.pos.z, wy = ctx.ballPos.y - (p.y + p.data.height * 0.78);
      const c = Math.cos(p.facing), s = Math.sin(p.facing);
      dx = wx * c - wz * s; dz = wx * s + wz * c; dy = wy;
      const l = Math.hypot(dx, dy, dz) || 1; dx /= l; dy /= l; dz /= l;
    }
    if (t < 0.14) {
      // Wind-up: the hand is pulled back and low, the other arm goes out for balance
      out.aR = [[-0.35, -0.55, -0.35], [-0.15, -0.3, -0.5]];
      out.aL = [[0.75, 0.1, 0.25], [0.5, 0.4, 0.3]];
    } else if (t < 0.44) {
      // Strike: the arm shoots out at the ball (a swipe also sweeps across it), with a lunging step
      const k = (t - 0.14) / 0.3;
      const sweep = ctx.stealStyle === 'swipe' ? (0.5 - k) * 1.5 : (0.5 - k) * 0.25;
      out.aR = [[dx - sweep, dy, dz], [dx - sweep * 0.5, dy, dz]];
      out.aL = [[0.85, 0.15, -0.15], [0.55, 0.3, -0.3]];
      out.lR = [[-0.1, -0.4, 0.9], [0, -0.95, -0.2]];
      out.lL = [[0.1, -0.85, -0.45], [0, -1, -0.1]];
    } // after that no pose is forced, so he settles back into his defensive stance
  } else if (ctx.pumpT > 0) {
    // Pump fake: the ball goes up as if to shoot, then comes back down
    both([0.2, 0.5, 0.82], [-0.14, 0.97, 0.12]);
  } else if (!ctx.hasBall && !ctx.airborne && celebrationFor(ctx)) {
    const C_ = CEL[celebrationFor(ctx)];
    const k = sampleKeys(C_.keys, ((ctx.celeb.t || 0) + (ctx.idx || 0) * 0.13) % C_.len);
    out.aL = k.aL; out.aR = k.aR; out.rateA = 12;
    if (state === 'celebrate' || state === 'idle') { const w = 0.14; out.lL = L_([w, -0.98, 0.08], [0.04, -1, -0.02]); out.lR = L_([-w, -0.98, 0.08], [-0.04, -1, -0.02]); }
  } else if (state === 'celebrate' && ctx.andOneT > 0) {
    const f = Math.sin((ctx.t || 0) * 9) * 0.08;
    both([0.85, 0.15 + f, 0.1], [0.25, 0.9, -0.2]);                           // the and-one flex
  } else if (state === 'celebrate') {
    const w = Math.sin((ctx.t || 0) * 7);
    out.aL = [[0.45, 0.9 + 0.1 * w, 0.1], [0.3, 0.95, 0.1]]; out.aR = [[-0.45, 0.9 - 0.1 * w, 0.1], [-0.3, 0.95, 0.1]];
  } else if (ctx.airborne && ctx.move !== 'stepback') {
    both([0.25, 0.95, 0.2], [0.05, 1, 0.15]);                                  // hands up to contest / rebound
  } else if (ctx.hasBall) {
    const s = ctx.ballSide >= 0 ? 1 : -1;
    const arm = [[s * 0.3, -0.75, ctx.move === 'behind' ? -0.1 : 0.35], 'ball']; // dribbling hand follows the ball
    let off = [[-s * 0.55, -0.52, 0.45], [-s * 0.42, 0.36, 0.83]];              // off arm shields, bent at the elbow
    if (ctx.move === 'spin') off = [[-s * 0.3, -0.7, 0.3], [-s * 0.3, 0.3, 0.5]]; // tucked in while spinning
    if (ctx.move === 'hesi') off = [[-s * 0.6, -0.2, 0.5], [-s * 0.3, 0.6, 0.6]];  // "hold up" hand
    if (s > 0) { out.aL = arm; out.aR = off; } else { out.aR = arm; out.aL = off; }
  } else if (ctx.boxT > 0 && !ctx.hasBall) {
    both([0.9, -0.35, -0.25], [0.7, 0.1, -0.5]);                               // boxing out: arms back and wide, holding position
  } else if (ctx.defending && ctx.speed < 5 && ctx.ballPos) {
    // Where the ball is, in his own space (+x is his left)
    const wx = ctx.ballPos.x - p.pos.x, wz = ctx.ballPos.z - p.pos.z, c = Math.cos(p.facing), sn = Math.sin(p.facing);
    const lx = wx * c - wz * sn, lz = wx * sn + wz * c, ll = Math.hypot(lx, lz) || 1;
    const hs = lx >= 0 ? 1 : -1;                                               // the ball's side
    const wig = Math.sin((ctx.t || 0) * 5.5 + (ctx.idx || 0) * 1.7) * 0.1;      // active hands
    const onBall = ctx.holderPos && Math.hypot(ctx.holderPos.x - p.pos.x, ctx.holderPos.z - p.pos.z) < 2.8;
    const low = [[hs * 0.5, -0.58 + wig, 0.64], [hs * 0.18, -0.32 + wig, 0.93]];          // digging at the ball
    const high = [[-hs * 0.78, 0.08 - wig, 0.62], [-hs * 0.12, 0.96, 0.25 + wig]];        // the other hand straight up, out wide in the passing / shooting lane
    let ballArm = low, other = high;
    if (!onBall) {
      // off the ball: the near arm reaches into the passing lane toward the ball, the other stays loose and ready
      const dx = lx / ll, dz = lz / ll;
      ballArm = [[dx * 0.85, -0.05, Math.max(0.2, dz) * 0.85], [dx * 0.95, 0.05, Math.max(0.15, dz)]];
      other = [[-hs * 0.62, -0.62, 0.3], [-hs * 0.25, -0.25, 0.92]];
    }
    if (hs > 0) { out.aL = ballArm; out.aR = other; } else { out.aR = ballArm; out.aL = other; }
  } else if (ctx.andOneT > 0 && !ctx.hasBall && !ctx.airborne) {
    const f = Math.sin((ctx.t || 0) * 9) * 0.08;
    both([0.85, 0.15 + f, 0.1], [0.25, 0.9, -0.2]);                           // the and-one flex
  } else if (ctx.bumpT > 0.12 && !ctx.hasBall && !ctx.airborne) {
    both([0.7, -0.2, 0.25], [0.45, 0.25, 0.5]);                                // arms out to keep his balance
  } else if (ctx.restPose === 'ready') {
    both([0.32, -0.45, 0.6], [0.08, 0.55, 0.82]);                              // hands up at the chest, ready for the pass
  } else if (ctx.restPose === 'hips') {
    both([0.62, -0.7, -0.28], [-0.72, -0.22, 0.62]);                           // hands on the hips
  } else if (ctx.restPose === 'knees') {
    both([0.14, -0.97, -0.05], [0.06, -0.96, -0.15]);                          // bent over, hands on the knees
  }
  // Athletic stances (set only when nothing above has posed the legs): the legs bend so every state looks like basketball
  if (!out.lL && !out.lR) {
    const bend = (th, kn, spread) => [[spread, -Math.cos(th), Math.sin(th)], [spread * 0.3, -Math.cos(th - kn), Math.sin(th - kn)]];
    const both2 = (th, kn, sp) => { out.lL = bend(th, kn, sp); out.lR = bend(th, kn, -sp).map((v) => v); };
    if (state === 'sit') {
      out.lL = [[0.05, 0.02, 1], [0.02, -1, 0.1]]; out.lR = [[-0.05, 0.02, 1], [-0.02, -1, 0.1]];
      out.aL = [[0.3, -0.7, 0.2], [0.1, -0.1, 0.95]]; out.aR = [[-0.3, -0.7, 0.2], [-0.1, -0.1, 0.95]];   // forearms rest on the knees
    } else if (state === 'shoot' || state === 'ft') {
      // Load the legs before the jump, then extend and tuck slightly in the air
      const g = ctx.gather || 0;
      if (g > 0.02) both2(0.58 * g, 1.08 * g, 0.08);                         // knees bend before he rises
      else if (ctx.released || ctx.airborne) both2(0.14, 0.36, 0.06);
      else { const dip = Math.min(1, (ctx.actionT || 0) / 0.28); both2(0.5 * dip, 0.9 * dip, 0.08); }   // a free throw: a dip, no jump
    } else if (ctx.postT > 0) {
      both2(0.42, 0.8, 0.2);                                                   // wide, low base while backing down
      out.aR = [[-0.8, -0.15, 0.1], [-0.6, 0.35, -0.2]]; out.aL = [[0.55, -0.55, 0.25], [0.2, 0.05, 0.9]];
    } else if (ctx.pumpT > 0) {
      const d = Math.sin(Math.min(1, ctx.pumpT / 0.4) * Math.PI);
      both2(0.5 * d, 0.85 * d, 0.08);
    } else if (ctx.defending && !ctx.hasBall && !ctx.airborne && (ctx.speed || 0) < 4.6) {
      // Defensive stance and slide: wide base, knees bent, feet shuffling when moving
      const slide = (ctx.speed || 0) > 0.7 ? Math.sin(ctx.phase || 0) : 0;
      const wide = (side, s) => [[side * (0.4 + 0.3 * Math.max(0, s)), -0.72, 0.5], [side * 0.12, -0.86, -0.46]];   // hips low, knees well bent
      out.lL = wide(1, slide); out.lR = wide(-1, -slide);
    } else if (ctx.hasBall && (ctx.speed || 0) < 1.2 && !ctx.airborne) {
      both2(0.34, 0.68, 0.08);                                               // ball handler sits into a triple-threat stance
    } else if (ctx.restPose === 'knees') {
      both2(0.32, 0.6, 0.1);                                                   // knees bent under the hands
    } else if (ctx.restPose === 'ready') {
      both2(0.2, 0.4, 0.09);                                                   // a little flex in the knees, ready to move
    } else if ((ctx.landT || 0) > 0) {
      const k = ctx.landT / 0.2; both2(0.5 * k, 0.9 * k, 0.08);               // absorb the landing
    }
  }
  if ((ctx.turning || 0) > 0.05 && !out.lL && !out.lR && !ctx.airborne) {
    const T = ctx.turning, ph = ctx.phase || 0;
    const step = (a, sd) => { const th = Math.sin(a) * 0.2 * T, kn = Math.max(0, Math.cos(a)) * 0.6 * T + 0.06; return L_([sd * 0.1, -Math.cos(th), Math.sin(th)], [sd * 0.03, -Math.cos(th - kn), Math.sin(th - kn)]); };
    out.lL = step(ph, 1); out.lR = step(ph + Math.PI, -1); out.rateL = 60;
  }
  // Walking and running: the model's clips are single poses, so the stride is built here.
  // Legs swing from the hips with the knee folding on the way forward; arms swing against the legs.
  if ((state === 'walk' || state === 'run') && !ctx.airborne) {
    const run = Math.min(1, Math.max(0, ((ctx.speed || 0) - 1.2) / 4.5));        // 0 = easy walk, 1 = full sprint
    const fast = Math.min(1, Math.max(0, ((ctx.speed || 0) - 5) / 3.5));         // 0 = a jog, 1 = a full sprint: longer strides, high knees, hard arm pumping
    const A = 0.38 + 0.42 * run + 0.3 * fast, K = 0.45 + 0.85 * run + 0.55 * fast;   // thigh swing and knee fold
    const leg = (a, side) => {
      const th = Math.sin(a) * A, kn = Math.max(0, Math.cos(a)) * K + 0.08;
      return [[side * 0.06, -Math.cos(th), Math.sin(th)], [0, -Math.cos(th - kn), Math.sin(th - kn)]];
    };
    const ph = ctx.phase || 0;
    if (!out.lL && !out.lR) { out.lL = leg(ph, 1); out.lR = leg(ph + Math.PI, -1); out.rateL = 60; }
    if (!out.aL && !out.aR) {
      const AA = 0.3 + 0.5 * run + 0.45 * fast, el = 0.35 + 0.8 * run + 0.45 * fast;
      const arm = (a, side) => { const th = Math.sin(a) * AA; return [[side * 0.22, -Math.cos(th), Math.sin(th)], [side * 0.1, -Math.cos(th + el), Math.sin(th + el)]]; };
      out.aL = arm(ph + Math.PI, 1); out.aR = arm(ph, -1); out.rateA = 60;
    }
  }
  // Standing with nothing to do: arms hang relaxed. Without this the arms stay wherever the last pose (a follow-through, a pass) left them.
  if (!out.aL && !out.aR && state === 'idle') { out.aL = [[0.2, -0.97, 0.08], [0.12, -0.85, 0.42]]; out.aR = [[-0.2, -0.97, 0.08], [-0.12, -0.85, 0.42]]; }
  return out;
}

const _blend = (a, b, k) => _nv([a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k]);
function applyLimb(p, key, upper, lower, pose, dt, ctx, rate = 18) {
  const L = p.limb[key];
  if (pose) {
    // Taking the limb back from a captured clip: start exactly where the clip left it and ease from there to the new pose
    // (without this the clip fades into the model's bind pose for a few frames, which looked like a hitch)
    if (L.held) { L.held = false; if (L.seen) { L.cur = L.seen; L.w = 1; } }
    // Ease from the pose it is in toward the new one (a fresh pose starts where it is wanted, while its weight fades in)
    if (!L.cur || L.w < 0.05) L.cur = [pose[0].slice(), pose[1] === 'ball' ? 'ball' : pose[1].slice()];
    else {
      const k = 1 - Math.exp(-dt * rate);
      L.cur = [_blend(L.cur[0], pose[0], k), pose[1] === 'ball' ? 'ball' : L.cur[1] === 'ball' ? pose[1].slice() : _blend(L.cur[1], pose[1], k)];
    }
    L.pose = L.cur;
  }
  L.w += ((pose ? 1 : 0) - L.w) * Math.min(1, dt * 13);
  if (L.w >= 0.02 && L.pose && upper && lower) {
    aim(upper, toWorld(L.pose[0], p.facing, _e), L.w);
    if (L.pose[1] === 'ball' && ctx.ballPos) {
      // Point the forearm at the ball (never lower than the knees, so the arm doesn't hyper-extend)
      refreshDown(upper, lower);
      _e.setFromMatrixPosition(lower.matrixWorld);
      _e.set(ctx.ballPos.x - _e.x, Math.max(ctx.ballPos.y, p.data.height * 0.34 + p.y) - _e.y, ctx.ballPos.z - _e.z).normalize();
      aim(lower, _e, L.w);
    } else if (L.pose[1] !== 'ball') aim(lower, toWorld(L.pose[1], p.facing, _e), L.w);
  }
  // A captured clip has the limb: remember where it actually is, for a seamless hand-back
  if (!pose && upper && lower) {
    const u = limbDir(upper, p.facing), l = u && limbDir(lower, p.facing);
    if (u && l) { L.seen = [u, l]; L.held = true; }
  }
}
// The direction a bone points (toward its child joint), in the player's own space (the inverse of toWorld)
const _ldP = new THREE.Vector3(), _ldC = new THREE.Vector3();
function limbDir(bone, facing) {
  const child = bone.userData.child;
  if (!child) return null;
  refreshDown(bone, child);
  _ldP.setFromMatrixPosition(bone.matrixWorld); _ldC.setFromMatrixPosition(child.matrixWorld).sub(_ldP);
  if (_ldC.lengthSq() < 1e-10) return null;
  _ldC.normalize();
  const c = Math.cos(facing), s = Math.sin(facing);
  return [_ldC.x * c - _ldC.z * s, _ldC.y, _ldC.x * s + _ldC.z * c];
}

const LOOPING = new Set(['idle', 'walk', 'run', 'celebrate']);
const FALLBACK = { walk: ['run', 'idle'], run: ['walk', 'idle'], celebrate: ['idle'] };

export function updateCustomPlayer(player, dt, state, speed, ctx = {}) {
  if (!player.customModel) return;
  if (player.offscreen) { player.walkPhase = ((player.walkPhase || 0) + dt * 8) % (Math.PI * 2); return; }
  const h = player.customModel;
  // Whole-body flourishes: spin moves turn a full circle, reverse layups turn the back to the rim
  let yaw = player.facing + (ctx.spin || 0) * Math.PI * 2;
  // A finish starts: he uses the hand away from the rim's middle (the outside hand); straight on, his right
  if (state === 'layup' && player.lastAnim !== 'layup' && ctx.hoop) {
    const wx = ctx.hoop.x - player.pos.x, wz = (ctx.hoop.z || 0) - player.pos.z, c = Math.cos(player.facing), sn = Math.sin(player.facing);
    const lx = wx * c - wz * sn;
    player.finishHand = lx < -0.35 ? 'left' : 'right';
  }
  player.lastAnim = state;
  if (state === 'layup' && ctx.style === 'reverse') yaw += Math.PI * 0.7 * Math.min(1, (ctx.actionT || 0) / 0.2);   // turns his back to the rim
  // Turning on the spot: he steps round instead of spinning on his heels
  {
    const prev = player.prevYaw ?? player.facing;
    const dy = Math.atan2(Math.sin(player.facing - prev), Math.cos(player.facing - prev));
    player.prevYaw = player.facing;
    const rate = dt > 0 ? Math.abs(dy) / dt : 0;
    player.turnS = (player.turnS || 0) + (rate - (player.turnS || 0)) * Math.min(1, dt * 10);
    const still = (state === 'idle' || state === 'dribble') && speed < 0.6 && !ctx.airborne;
    ctx.turning = still ? Math.min(1, Math.max(0, (player.turnS - 1.4) / 3)) : 0;
  }
  // Off balance: a new stumble starts when its timer jumps up; broken ankles (a long one) are a fall to the floor
  {
    const sT = ctx.stumbleT || 0;
    if (sT > (player.stumPrev || 0) + 0.02) player.stumTot = sT;
    player.stumPrev = sT;
    ctx.stumble = sT > 0 && player.stumTot ? { u: Math.max(0, Math.min(1, 1 - sT / player.stumTot)), big: !!ctx.fallen && player.stumTot >= 0.9 } : null;
  }
  // The jump before a shot, a layup or a dunk: the knees load on the floor for a moment, then he rises. Only what you see
  // is delayed (the jump in the game is unchanged), and it lands at the same moment.
  let visY = 0;
  ctx.gather = 0; ctx.grounded = false;
  if ((state === 'shoot' || state === 'layup' || state === 'dunk') && player.jumpT >= 0) {
    const D = state === 'shoot' ? 0.11 : 0.07, t = player.jumpT, dur = player.jumpDur || 0.8;
    const yv = t < D ? 0 : Math.sin(Math.min(1, (t - D) / Math.max(0.1, dur - D)) * Math.PI) * (player.jumpPeak || 0.6);
    visY = yv - (player.y || 0);
    ctx.gather = t < D ? Math.sin((t / D) * Math.PI * 0.5) : Math.max(0, 1 - (t - D) / 0.09);
    ctx.grounded = t < D;
  }
  if (ctx.postT > 0) yaw += Math.PI * 0.82 * Math.min(1, (1.4 - ctx.postT) / 0.22, ctx.postT / 0.2);   // back to the basket
  h.rotation.y = yaw;
  const roll = state === 'layup' && ctx.style === 'euro' ? 0.22 : ctx.move === 'crossover' || ctx.move === 'behind' ? (ctx.ballSide || 1) * 0.12 : (state === 'idle' && speed < 0.5 ? Math.sin((player.life || 0) * 0.9) * 0.014 : 0);
  h.rotation.z += (roll - h.rotation.z) * Math.min(1, dt * 10);
  // Weight: braking hard rocks him back onto his heels, pushing off tips him forward (from his change of speed along his facing)
  {
    const vf = player.vel ? player.vel.x * Math.sin(player.facing) + player.vel.z * Math.cos(player.facing) : 0;
    const aF = dt > 0 ? (vf - (player.prevVf ?? vf)) / dt : 0;
    player.prevVf = vf;
    player.accF = (player.accF || 0) + (aF - (player.accF || 0)) * Math.min(1, dt * 7);
  }
  const weight = !ctx.airborne && !ctx.stumble && (state === 'idle' || state === 'walk' || state === 'run' || state === 'dribble') ? Math.max(-0.2, Math.min(0.09, (player.accF || 0) * 0.005)) : 0;
  // Lean into sprints, sit into a defensive stance
  const sprintK = Math.min(1, Math.max(0, (speed - 5) / 3.5));
  const runW = player.ov && player.ov.run ? player.ov.run.w : 0;   // the captured run has its own lean
  const lean = (Math.min(0.16, speed * 0.022) + (state === 'run' || state === 'dribble' ? sprintK * 0.2 : 0)) * (1 - 0.75 * runW) + (state === 'dunk' ? dunkLean(ctx.style, ctx.actionT || 0) : 0)
    + weight + (state === 'steal' ? 0.3 : 0) + (state === 'dive' ? (ctx.actionT < 0.3 ? 0.6 + ctx.actionT * 2.5 : 1.3) : 0)
    + (ctx.stumble ? (ctx.stumble.big ? sampleCurve(FALL_LEAN, ctx.stumble.u) : -0.22 * Math.sin(ctx.stumble.u * Math.PI)) : 0)
    + (state === 'layup' ? finishLean(ctx.style, ctx.actionT || 0) : 0) + (ctx.celeb && celebrationFor(ctx) ? CEL[celebrationFor(ctx)].lean : 0) + (ctx.passT > 0 ? 0.16 * Math.sin(Math.min(1, (0.32 - ctx.passT) / 0.32) * Math.PI) : 0)
    + (ctx.cutLean || 0) + (state === 'shoot' && ctx.style === 'fadeaway' ? -0.3 : 0) + (state === 'shoot' && player.shotSig ? player.shotSig.lean : 0) + (ctx.move === 'stepback' ? -0.16 : 0) + (ctx.move === 'hesi' ? -0.1 : 0);
  h.rotation.x += (lean - h.rotation.x) * Math.min(1, dt * (state === 'dunk' ? 18 : 8));   // a dunk's lean snaps
  // Life in the body: a bounce on every stride, a shoulder sway, and slow breathing when standing still
  player.life = (player.life || 0) + dt;
  const stride = (state === 'walk' || state === 'run') ? Math.min(1, Math.max(0, (speed - 1.2) / 4.5)) : -1;
  const ph = player.walkPhase || 0;
  const bob = stride >= 0 ? Math.abs(Math.sin(ph)) * (0.018 + 0.04 * stride + 0.03 * sprintK) - 0.012 * stride : Math.sin(player.life * 2.1) * 0.006;
  player.bobY = (player.bobY || 0) + (bob - (player.bobY || 0)) * Math.min(1, dt * 18);
  if (player.wasAir && !ctx.airborne) player.landT = 0.2;
  player.wasAir = !!ctx.airborne;
  player.landT = Math.max(0, (player.landT || 0) - dt);
  const sway = stride >= 0 ? Math.sin(ph) * (0.04 + 0.07 * stride) : 0;
  h.rotation.y += sway;
  if (state !== 'sit') resetBody(player);
  if (player.mixer) {
    // Only body-movement clips come from the model; actions are posed procedurally so they match the gameplay timing
    let want = LOOPING.has(state) ? state : 'idle';
    if (!player.clips[want]) want = (FALLBACK[want] || []).find((s) => player.clips[s]) || (player.clips.idle ? 'idle' : null);
    if (want) {
      const act = player.clips[want];
      act.timeScale = want === 'run' ? Math.max(0.7, speed / 5) : want === 'walk' ? Math.max(0.7, speed / 1.8) : 1;
      if (player.currentClip !== want) {
        const prev = player.currentClip && player.clips[player.currentClip];
        act.reset().setLoop(THREE.LoopRepeat, Infinity).play();
        if (prev && prev !== act) prev.crossFadeTo(act, 0.18, false);
        player.currentClip = want;
      }
    }
    if (!ctx.freezeMixer) player.mixer.update(dt);
  }
  if (!player.shotSig) player.shotSig = shotSigOf(player.data);
  const ovr = updateOverlays(player, dt, state, speed, ctx), ovArms = ovr.arms;
  const b = player.bones;
  if (!b || !player.limb) return;
  // Bring only the chains from the body down to each limb up to date (the renderer refreshes the rest of the body anyway)
  player.root.updateWorldMatrix(true, false);
  h.updateMatrix(); h.matrixWorld.multiplyMatrices(player.root.matrixWorld, h.matrix);
  // What he does with himself when the play is not his: hands ready for a pass, hands on hips in a dead ball,
  // hands on knees when he is tired. Each player has his own habits (by his place on the team), so they are not all the same
  ctx.restPose = null;
  if (state === 'idle' && !ctx.hasBall && !ctx.airborne && !ctx.refSignal && speed < 0.5) {
    const idx = ctx.idx || 0;
    if (ctx.dead) ctx.restPose = (ctx.energy ?? 1) < 0.45 ? 'knees' : idx % 3 === 1 ? 'hips' : null;
    else if (!ctx.defending && ctx.holderMate && ctx.ballPos && Math.hypot(ctx.ballPos.x - player.pos.x, ctx.ballPos.z - player.pos.z) < 8.5 && idx % 2 === 0) ctx.restPose = 'ready';
  }
  bodyLayer(player, dt, state, speed, ctx, yaw, h.children[0] || h);
  if (state === 'shoot' || state === 'ft') signatureArm(player, yaw, h.children[0] || h);
  for (const bone of [b.uaL, b.uaR, b.ulL, b.ulR]) if (bone) refreshDown(h.children[0] || h, bone);
  const sliding = ctx.defending && speed > 0.6 && !ctx.airborne && !ctx.hasBall && speed < 4.6;
  if (state === 'walk' || state === 'run' || sliding) player.walkPhase = ((player.walkPhase || 0) + dt * (sliding ? 5 + speed * 1.6 : Math.min(15, 6 + speed * 1.0))) % (Math.PI * 2);
  else if (ctx.turning > 0.05) player.walkPhase = ((player.walkPhase || 0) + dt * (6 + player.turnS * 1.1)) % (Math.PI * 2);
  const pose = choosePose(player, state, { ...ctx, speed, phase: player.walkPhase || 0, landT: player.landT || 0, t: player.life });
  const realFacing = player.facing;
  player.facing = yaw; // limbs follow the turned body
  const rA = pose.rateA || pose.rate || 16, rL = pose.rateL || pose.rate || 22;
  applyLimb(player, 'aL', b.uaL, b.laL, ovArms ? null : pose.aL, dt, ctx, rA);   // a playing overlay owns the arms
  applyLimb(player, 'aR', b.uaR, b.laR, ovArms ? null : pose.aR, dt, ctx, rA);
  applyLimb(player, 'lL', b.ulL, b.llL, ovr.jumpLegs ? JUMP_LEGS.lL : ovr.legs ? null : pose.lL, dt, ctx, rL);
  applyLimb(player, 'lR', b.ulR, b.llR, ovr.jumpLegs ? JUMP_LEGS.lR : ovr.legs ? null : pose.lR, dt, ctx, rL);
  player.facing = realFacing;
  // Keep the feet on the floor: when the legs bend, lower the whole body by how far the ankles were lifted
  const falling = ctx.stumble && ctx.stumble.big;
  // On the floor: the toes come up with the shins (heels on the floor, not the soles flat through it)
  player.footFollow = (player.footFollow || 0) + ((falling && ctx.stumble.u > 0.08 && ctx.stumble.u < 0.5 ? 1 : 0) - (player.footFollow || 0)) * Math.min(1, dt * 12);
  const fixTarget = falling ? floorFix(player, h, visY) : ctx.grounded ? groundFix(player) : ctx.airborne || state === 'dunk' || state === 'layup' || state === 'dive' ? 0 : groundFix(player);
  player.fixY = (player.fixY || 0) + (fixTarget - (player.fixY || 0)) * Math.min(1, dt * (falling ? 90 : ctx.grounded ? 30 : 16));
  h.position.y = (player.bobY || 0) - player.fixY + visY;
  if (player.shoes && player.shoes.length) orientShoes(player, true);
  // Both hands on the ball: in a two-hand hold the forearms close on it so the palms meet the ball. The keyframed arms
  // alone could leave the hands half a metre apart (more on an alley-oop) with the ball floating between them.
  const grip = !ovArms && player.knuckles && b.laL && b.laR && twoHandHold(state, ctx) ? 1 : 0;
  player.gripW = ovArms ? 0 : (player.gripW || 0) + (grip - (player.gripW || 0)) * Math.min(1, dt * (state === 'dunk' ? 50 : 24));   // a dunk is quick: the hands close at once
  if (player.gripW > 0.01 && player.knuckles) gripBall(player, player.gripW, h.children[0] || h);
  if (player.knuckles) recordBallHold(player, ctx, state);
}

// Is he holding the ball in both hands this frame (a two-hand dunk, the gather of a finish, a rebound, a catch)?
function twoHandHold(state, ctx) {
  if (!ctx.hasBall || ((state === 'dunk' || state === 'layup') && ctx.released)) return false;
  const t = ctx.actionT || 0;
  if (state === 'dunk') return (ctx.style === 'twohand' || ctx.style === 'alley') && t < 0.38;
  if (state === 'layup') return t < (ctx.style === 'floater' ? 0.22 : 0.13);
  if (state === 'shoot' || state === 'ft' || ctx.passT > 0 || (ctx.move && !(ctx.move === 'stepback' && ctx.airborne))) return false;
  if (ctx.stumble && !((ctx.chinT || 0) > 0 || (ctx.catchT || 0) > 0)) return false;
  return (ctx.chinT || 0) > 0 || (ctx.catchT || 0) > 0 || !!ctx.airborne;
}
// Close the hands on the ball: each forearm turns about the elbow so its knuckles sit on its own side of the ball,
// GRIP apart (the ball's width plus the fingers), around the point between where the pose put the two hands
const GRIP = 0.32;
const _gR = new THREE.Vector3(), _gL = new THREE.Vector3(), _gC = new THREE.Vector3(), _gE = new THREE.Vector3(), _gA = new THREE.Vector3(), _gT = new THREE.Vector3();
const _gQ = new THREE.Quaternion(), _gI = new THREE.Quaternion();
function gripBall(player, w, top) {
  const b = player.bones, [kr, kl] = player.knuckles;
  for (let it = 0; it < 2; it++) {
    refreshDown(top, kr); refreshDown(top, kl);
    _gR.setFromMatrixPosition(kr.matrixWorld); _gL.setFromMatrixPosition(kl.matrixWorld);
    const gap = _gR.distanceTo(_gL);
    if (Math.abs(gap - GRIP) < 0.02) return;
    _gC.addVectors(_gR, _gL).multiplyScalar(0.5);
    for (const [lower, K, knuckle] of [[b.laR, _gR, kr], [b.laL, _gL, kl]]) {
      refreshDown(top, lower);
      _gE.setFromMatrixPosition(lower.matrixWorld);                     // the elbow
      _gT.subVectors(K, _gC);
      if (_gT.lengthSq() < 1e-8) _gT.subVectors(_gE, _gC);
      _gT.normalize().multiplyScalar(GRIP / 2).add(_gC);                // where this hand should be
      _gA.subVectors(K, _gE).normalize();
      _gT.sub(_gE).normalize();
      _gQ.setFromUnitVectors(_gA, _gT);
      if (w < 1) _gQ.slerp(_gI.identity(), 1 - w);
      rotateWorld(lower, _gQ);
      refreshDown(lower, knuckle);
    }
  }
}

const _gv = { a: new THREE.Vector3(), b: new THREE.Vector3() };
// On the floor after a fall the whole body is tipped back, so this works in the world: how far to lower the body for the
// lowest ankle to rest where it does when he stands
function floorFix(player, h, visY) {
  const b = player.bones;
  if (!b || !b.ftL || !b.ftR || player.ankleH == null) return player.fixY || 0;
  refreshDown(b.ulL || b.ftL, b.ftL); refreshDown(b.ulR || b.ftR, b.ftR);
  _gv.a.setFromMatrixPosition(b.ftL.matrixWorld); _gv.b.setFromMatrixPosition(b.ftR.matrixWorld);
  const above = Math.min(_gv.a.y, _gv.b.y) - player.root.position.y;            // the lowest ankle, over his floor (body where it was)
  const want = h.position.y + player.ankleH - above;                            // where the body goes for it to be down
  return THREE.MathUtils.clamp((player.bobY || 0) + visY - want, -0.1, 1.2);
}
function groundFix(player, most = 0.62) {
  const b = player.bones, h = player.customModel;
  if (!b || !b.ftL || !b.ftR || player.ankleH == null) return 0;
  refreshDown(b.ulL || b.ftL, b.ftL); refreshDown(b.ulR || b.ftR, b.ftR);   // the legs were just aimed: refresh down to the ankles
  _gv.a.setFromMatrixPosition(b.ftL.matrixWorld); _gv.b.setFromMatrixPosition(b.ftR.matrixWorld);
  h.worldToLocal(_gv.a); h.worldToLocal(_gv.b);
  return THREE.MathUtils.clamp(Math.min(_gv.a.y, _gv.b.y) - player.ankleH, 0, most);
}

export function makeCustomBall(radius) {
  if (!custom.ball) return null;
  const model = custom.ball.scene.clone();
  model.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(model);
  const size = box.getSize(new THREE.Vector3());
  const center = box.getCenter(new THREE.Vector3());
  const s = (radius * 2) / Math.max(size.x, size.y, size.z);
  model.position.sub(center).multiplyScalar(s);
  model.scale.multiplyScalar(s);
  // The ball keeps a faint warm tint so it stays easy to spot, but it is matte, not shiny
  model.traverse((o) => {
    if (!o.isMesh) return;
    o.material = (Array.isArray(o.material) ? o.material : [o.material]).map((mt) => {
      const c = mt.clone();
      if ('emissive' in c) { c.emissive = new THREE.Color(0xff5a10); c.emissiveIntensity = 0.1; }
      // Pebbled leather, not a polished ball: matte, and it reflects little of the arena
      if ('roughness' in c) c.roughness = Math.max(c.roughness ?? 0, 0.82);
      if ('metalness' in c) c.metalness = 0;
      if ('envMapIntensity' in c) c.envMapIntensity = 0.4;
      if ('clearcoat' in c) c.clearcoat = 0;
      return c;
    }).reduce((a, c, _, all) => (all.length === 1 ? c : all), null);
  });
  const g = new THREE.Group();
  g.add(model);
  return g;
}

function placeModel(scene, model, cfg) {
  const s = cfg.scale ?? 1;
  if (Array.isArray(s)) model.scale.fromArray(s); else model.scale.setScalar(s);
  if (cfg.position) model.position.fromArray(cfg.position);
  if (cfg.rotationY) model.rotation.y = THREE.MathUtils.degToRad(cfg.rotationY);
  scene.add(model);
}

// copy: place copies only, leaving the loaded models where they are (a second scene, like the signing cutscene)
export function placeCustomArena(scene, copy = false) {
  for (const { scene: model, cfg } of custom.arenaModels) {
    const copies = cfg.copies && cfg.copies.length ? cfg.copies : [cfg];
    copies.forEach((c, i) => placeModel(scene, i === 0 && !copy ? model : model.clone(), { ...cfg, ...c }));
  }
}

// Returns true when the custom court model was placed (the built-in floor/hoops get hidden)
export function placeCustomCourt(scene, copy = false) {
  if (!custom.courtModel) return false;
  const { scene: model, cfg } = custom.courtModel;
  // Parts of a model that do not belong on a basketball court can be switched off by material or mesh name ("hide" in assets.json)
  const hide = Array.isArray(cfg.hide) ? cfg.hide : [];
  if (hide.length) model.traverse((o) => {
    if (!o.isMesh) return;
    const mats = Array.isArray(o.material) ? o.material : [o.material];
    if (hide.includes(o.name) || mats.some((m) => m && hide.includes(m.name))) o.visible = false;
  });
  placeModel(scene, copy ? model.clone() : model, cfg);
  return true;
}

// ---------- Player portraits (used on cards) ----------
// Renders a head-and-shoulders picture of the 3D player model with the given colors.
let pRenderer = null, pScene = null, pCam = null;
const portraitCache = new Map();
// `yaw` turns the model (degrees) and `zoom` (0 to 1) moves the camera in on the head; both are for previews
export function portrait({ skin, hair, hairStyle = 1, beard = null, jersey = '#e9edf5', trim = '#35f0ff', shorts = null, yaw = 0, zoom = 0, body = false, kit = null }) {
  const cp = custom.player;
  if (!cp) return null;
  const key = [skin, hair, hairStyle, beard, jersey, trim, shorts, yaw, zoom, body, kit ? JSON.stringify(kit) : ''].join('|');
  if (portraitCache.has(key)) return portraitCache.get(key);
  try {
    if (!pRenderer) {
      pRenderer = new THREE.WebGLRenderer({ alpha: true, antialias: true, preserveDrawingBuffer: true });
      pRenderer.setSize(320, 320, false);
      pRenderer.outputColorSpace = THREE.SRGBColorSpace;
      pScene = new THREE.Scene();
      pScene.add(new THREE.HemisphereLight(0xffffff, 0x334466, 1.7));
      const key1 = new THREE.DirectionalLight(0xffffff, 2.4); key1.position.set(1.5, 2.5, 3); pScene.add(key1);
      const rim = new THREE.DirectionalLight(0x88ccff, 1.6); rim.position.set(-2, 2, -2); pScene.add(rim);
      pCam = new THREE.PerspectiveCamera(26, 1, 0.1, 20);
    }
    let model = SkeletonUtils.clone(cp.scene);
    model.rotation.y = THREE.MathUtils.degToRad(cp.cfg.rotationY || 0);
    fitToHeight(model, 2);
    const fake = { team: { jerseyColor: jersey, trimColor: trim, shortsColor: shorts, data: { secondary: trim, ...((kit && kit.team) || {}) } }, data: { skin, hair, hairStyle, beard: beard ?? 0, number: kit ? kit.number : 7, last: kit ? kit.last : 'STAR', shoeUpper: kit ? kit.shoeUpper : null, shoeSole: kit ? kit.shoeSole : null }, index: 1 };
    tintModel(model, cp.cfg, fake);
    const pHolder = new THREE.Group();
    pHolder.add(model);
    // The hair is fitted while the model is still in its T-pose, then rides on the head bone through the pose below
    const pBones = findBones(model);
    attachHair(pHolder, model, pBones, fake.data, cp.cfg);
    const pShoes = body ? attachShoes(pHolder, model, pBones, fake) : [];
    if (body) attachDecals(pHolder, model, pBones, fake, cp.cfg);
    // Models are authored in a T-pose: pose the portrait with the idle clip so he stands naturally
    const idleName = cp.cfg.animations && cp.cfg.animations.idle;
    const idleClip = idleName && THREE.AnimationClip.findByName(cp.animations || [], idleName);
    if (idleClip) { const mx = new THREE.AnimationMixer(model); mx.clipAction(idleClip).play(); mx.update(0.4); }
    pHolder.updateMatrixWorld(true);
    if (pShoes.length) orientShoes({ customModel: pHolder, shoes: pShoes });
    model = pHolder;
    model.rotation.y = THREE.MathUtils.degToRad(yaw);
    pScene.add(model);
    pRenderer.setSize(body ? 360 : 320, body ? 540 : 320, false);
    pCam.aspect = body ? 360 / 540 : 1;
    pCam.updateProjectionMatrix();
    if (body) {
      pCam.position.set(0, 1.02, 4.9);
      pCam.lookAt(0, 0.98, 0);
    } else if (zoom > 0) {
      // Head close-up, looking straight at the face (so yaw shows the side/back)
      pCam.position.set(0.0, 1.8, 1.5 - 0.15 * zoom);
      pCam.lookAt(0, 1.79, 0);
    } else {
      pCam.position.set(0.62, 1.82, 1.72);
      pCam.lookAt(0, 1.72, 0);
    }
    pRenderer.render(pScene, pCam);
    const url = pRenderer.domElement.toDataURL('image/png');
    pScene.remove(model);
    portraitCache.set(key, url);
    return url;
  } catch (e) {
    note(`portrait failed: ${e.message || e}`);
    portraitCache.set(key, null);
    return null;
  }
}

// The building blocks of the animation rig, for the soccer animations (soccer/anim.js)
export const rig = { aim, toWorld, refreshDown, rotateWorld, worldQ, applyOverlay, applyLimb, limbDir, orientShoes, groundFix, floorFix, resetBody, sampleKeys, sampleCurve, findBones, JUMP_LEGS };
