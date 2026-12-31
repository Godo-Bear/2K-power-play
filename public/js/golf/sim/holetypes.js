// Hole types: every hole after the first is built to a type, so a course's holes each ask a different question off the
// tee. A type is a recipe of the same kind as a course's opening hole (see `open` in course.js): a length, a shape, a
// height change, a ravine, a band to carry, set water, the width of the fairway, the bunkers, the trees. Each course
// deals its holes types that suit its style (no mountain plunges on a flat links, no sea capes inland), never the
// same type twice on a course while others are left. Pure data and maths: the server builds the same holes.
import { rng, hash32 } from './rng.js';

// how far the land can rise and fall, by style (a links is nearly flat; a mountain course is not)
const DROP = { mountain: 1.3, coastal: 1, desert: 1, parkland: 0.7, tropical: 0.6, heath: 0.55, links: 0.4 };
const SEA = new Set(['coastal', 'tropical', 'links']);
const TREES = new Set(['parkland', 'mountain', 'tropical', 'heath']);
// what a dry carry is made of: a desert wash, a strip of heather or long fescue
const DRY = { desert: 'waste', heath: 'deep', links: 'deep' };
const DRY_NAME = { desert: 'desert wash', heath: 'heather', links: 'long grass' };
const ft = (m) => Math.round(Math.abs(m) * 3.28);
const side = (s) => (s > 0 ? 'right' : 'left');

const rg = (q, a, b) => a + q() * (b - a);
const sgn = (q) => (q() < 0.5 ? -1 : 1);
// water down one side of the hole (or round the inside of a bend): the sea where there is one, else a lake
const sideWater = (q, th, s, f0, f1) => (SEA.has(th) && q() < 0.6
  ? { type: 'ocean', side: s }
  : { type: 'band', f0, f1, d0: s > 0 ? 24 : -66, d1: s > 0 ? 66 : -24 });

// w: how well a type suits each style (1 if not listed, 0 never). make(q, th) returns the recipe; tip(yards) is the
// line shown as the hole starts
export const TYPES = {
  3: {
    carry: { w: { desert: 0.5, links: 0.5, heath: 0.6 }, names: ['Over the Water', 'Wet Feet', 'Lakeview', 'Splash', 'The Crossing'],
      make: (q) => ({ len: [140, 185], water: [{ type: 'band', f0: 0.1, toGreen: rg(q, 16, 24), d0: -rg(q, 40, 55), d1: rg(q, 40, 55) }],
        tip: (y) => `All carry over the water to the green, ${y} yards away. Take enough club.` }) },
    island: { w: { tropical: 1.4, parkland: 1.1, coastal: 0.8, mountain: 0.6, desert: 0.6, heath: 0.3, links: 0.2 }, names: ['Island Green', 'The Island', 'Castaway', 'Lonely Isle'],
      make: (q) => ({ len: [118, 145], gb: 1, water: [{ type: 'moat', land: 4.6, w: rg(q, 14, 20) }],
        tip: (y) => `An island green, ${y} yards away. Find the green or find the water.` }) },
    plunge: { w: { mountain: 1.6, coastal: 1.2, parkland: 0.8, tropical: 0.7, heath: 0.5, links: 0.25 }, names: ['The Drop', 'High Tee', 'Lookout', 'Eagle\'s Perch', 'Downhill'],
      make: (q, th) => { const drop = -rg(q, 14, 24) * DROP[th]; return { len: [150, 190], drop, dropAt: 0.75,
        tip: (y) => `From a high tee, ${ft(drop)} feet above the green: it plays shorter than ${y} yards.` }; } },
    uphill: { w: { mountain: 1.3, links: 0.3, tropical: 0.7 }, names: ['The Climb', 'Summit', 'Skyline', 'Uphill'],
      make: (q, th) => { const drop = rg(q, 9, 15) * DROP[th]; return { len: [140, 178], drop, dropAt: 0.85,
        tip: () => `Uphill to the green, ${ft(drop)} feet above you: take one more club.` }; } },
    long: { w: {}, names: ['The Long One', 'Brute', 'Long Iron', 'Marathon'],
      make: () => ({ len: [200, 226], gb: 2, water: [], tip: (y) => `A long par 3 at ${y} yards: a wood or hybrid for most.` }) },
    short: { w: {}, names: ['The Thimble', 'Wee Pitch', 'Short and Sharp', 'Pitch and Pray'],
      make: () => ({ len: [108, 130], gb: 5, greenScale: 0.74, tip: (y) => `Only ${y} yards, but the green is small and ringed with bunkers.` }) },
    ravine: { w: { mountain: 1.4, desert: 1.2, coastal: 1, parkland: 0.8, tropical: 0.8, heath: 0.6, links: 0.25 }, names: ['The Ravine', 'Gully', 'Over the Gorge', 'Chasm'],
      make: (q, th) => { const dry = th === 'desert'; return { len: [165, 205], drop: rg(q, -2, 5), dip: [0.16, 0.84, rg(q, 12, 19) * Math.max(0.7, DROP[th])],
        water: dry ? [] : [{ type: 'band', f0: 0.43, f1: 0.55, d0: -90, d1: 90 }],
        tip: () => `Over a ravine${dry ? '' : ' and its stream'}. Anything short is gone.` }; } },
    pond: { w: { links: 0.4, desert: 0.7 }, names: ['Pond Side', 'Reflections', 'Mirror Lake', 'Lily Pad'],
      make: (q) => { const s = sgn(q); return { len: [148, 186], water: [{ type: 'pond', side: s }],
        tip: () => `Water guards the ${side(s)} of the green: favour the ${side(-s)}.` }; } },
  },
  4: {
    cape: { w: { parkland: 1.3, mountain: 1.2, tropical: 1, links: 0.6 }, names: ['The Corner', 'Dogleg', 'Elbow', 'Hard Turn', 'Round the Bend'],
      make: (q) => { const s = sgn(q); return { len: [330, 380], bends: [[rg(q, 0.48, 0.56), s * rg(q, 0.6, 0.74)]], trees: 1.3, fw: 0.95,
        tip: () => `Bends hard ${side(s)}. Lay up to the corner, or cut it if you dare.` }; } },
    drivable: { w: {}, names: ['Temptation', 'Short Fuse', 'The Gamble', 'Go for It'],
      make: (q) => { const s = sgn(q), pond = q() < 0.5; return { len: [255, 290], bends: [[0.55, s * rg(q, 0.1, 0.3)]], gb: 5, water: pond ? [{ type: 'pond', side: -s }] : undefined,
        tip: (y) => `Short enough to drive at ${y} yards, if you dare the bunkers${pond ? ' and the pond' : ''}.` }; } },
    long: { w: {}, names: ['The Long Haul', 'Two Big Hits', 'Monster', 'Long Road'],
      make: (q) => ({ len: [420, 448], bends: [[0.6, sgn(q) * rg(q, 0.08, 0.2)]], fw: 1.15, tip: (y) => `A long par 4 at ${y} yards: driver, then a long iron or wood.` }) },
    teeCarry: { w: { tropical: 1.4, parkland: 1, coastal: 1, mountain: 0.8 }, names: ['Leap of Faith', 'Forced Carry', 'Off the Tee', 'Over and Out'],
      make: (q, th) => { const f1 = rg(q, 0.34, 0.42), dry = DRY[th] && q() < 0.7;
        return { len: [350, 395], bends: [], fwStart: f1 + 0.04, cross: dry ? [0.06, f1, DRY[th]] : undefined,
          water: dry ? undefined : [{ type: 'band', f0: 0.07, f1, d0: -rg(q, 38, 48), d1: rg(q, 38, 48) }],
          tip: (y) => `Carry the ${dry ? DRY_NAME[th] : 'water'} off the tee: about ${Math.round(f1 * y)} yards.` }; } },
    cliff: { w: { mountain: 1.5, coastal: 1.4, desert: 1.3, parkland: 0.7, tropical: 0.7, heath: 0.5, links: 0.2 }, names: ['Cliff Top', 'The Perch', 'High Ground', 'Big Drop'],
      make: (q, th) => { const drop = -rg(q, 16, 26) * DROP[th], dry = DRY[th] || (th === 'mountain' || th === 'coastal' ? 'deep' : null);
        return { len: [340, 382], bends: [], drop, dropAt: 0.42, fwStart: dry ? 0.44 : undefined, cross: dry ? [0.06, 0.4, dry] : undefined,
          tip: () => `From a high tee, ${ft(drop)} feet above the fairway. The ball hangs in the air.` }; } },
    uphill: { w: { mountain: 1.3, parkland: 1.2, links: 0.3 }, names: ['The Climb', 'Uphill Battle', 'Heartbreak', 'Hillside'],
      make: (q, th) => { const drop = rg(q, 10, 16) * DROP[th], chute = TREES.has(th);
        return { len: [325, 365], bends: [], drop, fw: 0.8, chute, trees: chute ? 1.4 : 1,
          tip: (y) => `Uphill all the way${chute ? ' through a tight avenue of trees' : ''}: it plays longer than ${y} yards.` }; } },
    waterCape: { w: { tropical: 1.4, coastal: 1.4, parkland: 1, links: 0.8, desert: 0.6, heath: 0.6, mountain: 0.6 }, names: ['Shoreline', 'Lakeside Bend', 'Waterside', 'Cape Corner'],
      make: (q, th) => { const s = sgn(q); return { len: [350, 395], bends: [[rg(q, 0.5, 0.58), s * rg(q, 0.45, 0.6)]], water: [sideWater(q, th, s, 0.28, 0.72)],
        tip: () => `Water runs down the inside of the ${side(s)} turn. The more you cut off, the shorter it plays.` }; } },
    crossLayup: { w: { links: 1.3, heath: 1.3, desert: 1.1 }, names: ['Lay Up', 'The Brook', 'Crossing', 'Burnside'],
      make: (q, th) => { const f = rg(q, 0.6, 0.66), dry = DRY[th] && q() < 0.6;
        return { len: [360, 400], cross: dry ? [f - 0.035, f + 0.035, DRY[th]] : undefined, water: dry ? undefined : [{ type: 'creek', f, w: rg(q, 5.5, 7.5) }],
          tip: (y) => `A ${dry ? `strip of ${DRY_NAME[th]}` : 'creek'} crosses about ${Math.round(f * y)} yards out. Lay up short of it, or carry it.` }; } },
    sShape: { w: { parkland: 1.2, mountain: 1.1 }, names: ['Snake', 'Zigzag', 'S-Bend', 'Switchback'],
      make: (q) => { const s = sgn(q); return { len: [340, 378], bends: [[0.34, s * rg(q, 0.3, 0.4)], [0.66, -s * rg(q, 0.35, 0.45)]],
        tip: () => `Bends ${side(s)}, then ${side(-s)}. Place the tee shot.` }; } },
    ravine: { w: { mountain: 1.4, desert: 1.2, coastal: 1, links: 0.3 }, names: ['The Gully', 'Valley View', 'The Gorge', 'Over the Edge'],
      make: (q, th) => { const dry = th === 'desert'; return { len: [350, 390], dip: [0.66, 0.9, rg(q, 10, 16) * Math.max(0.7, DROP[th])],
        water: dry ? undefined : [{ type: 'band', f0: 0.75, f1: 0.81, d0: -90, d1: 90 }],
        tip: () => 'A ravine cuts in front of the green: stay short of it off the tee, then fly it.' }; } },
    frontWater: { w: { tropical: 1.3, parkland: 1.2, desert: 0.7, links: 0.4 }, names: ['Splash Down', 'The Moat', 'Front Pond', 'Water\'s Edge'],
      make: (q) => ({ len: [340, 385], water: [{ type: 'band', fromGreen: rg(q, 12, 20), gap: 11, d0: -rg(q, 14, 20), d1: rg(q, 14, 20) }],
        tip: () => 'Water in front of the green: take enough club for the approach.' }) },
    narrow: { w: {}, names: ['The Chute', 'Needle', 'Tight Squeeze', 'Straight and Narrow'],
      make: (q, th) => ({ len: [320, 360], bends: [], fw: 0.68, trees: TREES.has(th) ? 1.4 : 1, fb: TREES.has(th) ? undefined : 4,
        tip: () => 'A narrow fairway: a 3 wood or hybrid off the tee may be wiser.' }) },
    bunkers: { w: { links: 1.3, heath: 1.2, desert: 1.1 }, names: ['Bunker Alley', 'The Sands', 'Sandy Shoes', 'Sand Traps'],
      make: (q) => ({ len: [350, 392], bends: [[0.6, sgn(q) * rg(q, 0.1, 0.25)]], fb: 5, tip: () => 'Bunkers dot the landing area. Pick your line off the tee.' }) },
    downhill: { w: { mountain: 1.4, coastal: 1.1, links: 0.3 }, names: ['Falling Away', 'Runaway', 'Downhill Dogleg', 'The Slide'],
      make: (q, th) => { const s = sgn(q), drop = -rg(q, 10, 18) * DROP[th]; return { len: [365, 405], drop, dropAt: 0.55, bends: [[0.46, s * rg(q, 0.3, 0.42)]],
        tip: () => `Downhill and bending ${side(s)}: the ball will run.` }; } },
  },
  5: {
    threeShot: { w: { heath: 1.4, links: 1.3, desert: 1.1 }, names: ['Three Shotter', 'Patience', 'The Long Way', 'Grand Tour'],
      make: (q, th) => { const s = sgn(q), c = DRY[th] || 'deep';
        return { len: [520, 555], bends: [[0.4, s * rg(q, 0.2, 0.3)], [0.72, -s * rg(q, 0.25, 0.35)]], cross: [0.47, 0.56, c],
          tip: (y) => `A band of ${DRY_NAME[th] || 'long grass'} crosses about ${Math.round(0.47 * y)} yards out: stop short or carry it.` }; } },
    reachable: { w: {}, names: ['Reachable', 'Eagle Hunt', 'All or Nothing', 'Second Chance'],
      make: (q) => ({ len: [450, 480], bends: [[0.55, sgn(q) * rg(q, 0.08, 0.2)]], water: [{ type: 'band', fromGreen: rg(q, 14, 20), gap: 9, d0: -rg(q, 18, 24), d1: rg(q, 18, 24) }],
        tip: () => 'Reachable in two for big hitters, but water guards the front of the green.' }) },
    waterSide: { w: { coastal: 1.4, tropical: 1.3, links: 1.1, desert: 0.6, mountain: 0.7 }, names: ['Waterfront', 'Lakeshore', 'Long Shore', 'Along the Water'],
      make: (q, th) => { const s = sgn(q); return { len: [500, 540], bends: [[0.5, -s * rg(q, 0.08, 0.18)]], water: [sideWater(q, th, s, 0.18, 0.84)],
        tip: () => `Water all down the ${side(s)} side: favour the ${side(-s)}.` }; } },
    plunge: { w: { mountain: 1.6, coastal: 1.2, desert: 1, links: 0.2, heath: 0.5 }, names: ['The Plunge', 'Long Drop', 'Freefall', 'Cascade'],
      make: (q, th) => { const s = sgn(q), drop = -rg(q, 22, 36) * DROP[th]; return { len: [520, 560], drop, dropAt: 0.55, bends: [[0.42, s * 0.3], [0.74, -s * 0.3]],
        tip: () => `It falls ${ft(drop)} feet from tee to green. The ball flies a long way.` }; } },
    uphill: { w: { mountain: 1.3, parkland: 1.1, links: 0.3 }, names: ['The Ascent', 'Long Climb', 'Mountain Road', 'Uphill Slog'],
      make: (q, th) => { const s = sgn(q), drop = rg(q, 12, 20) * DROP[th]; return { len: [475, 515], drop, bends: [[0.55, s * rg(q, 0.3, 0.45)]],
        tip: () => `Uphill and bending ${side(s)}: three good shots to get there.` }; } },
    creeks: { w: { parkland: 1.2, links: 1.1, heath: 1, mountain: 1 }, names: ['Two Streams', 'Crossings', 'Double Trouble', 'Brook and Burn'],
      make: (q, th) => { const dry = th === 'desert';
        return { len: [500, 540], water: dry ? undefined : [{ type: 'creek', f: 0.38, w: 6 }, { type: 'creek', f: 0.75, w: 6 }],
          cross: dry ? [0.35, 0.41, 'waste'] : undefined,
          tip: (y) => (dry ? `A desert wash crosses about ${Math.round(0.35 * y)} yards out.` : `Crossed twice by water: about ${Math.round(0.38 * y)} and ${Math.round(0.75 * y)} yards out.`) }; } },
    cape: { w: { coastal: 1.3, tropical: 1.3, parkland: 1, links: 0.8 }, names: ['Cape Point', 'Headland', 'Point of No Return', 'The Bend'],
      make: (q, th) => { const s = sgn(q); return { len: [490, 525], bends: [[0.55, s * rg(q, 0.5, 0.62)]], water: [sideWater(q, th, s, 0.3, 0.75)],
        tip: () => `Turns ${side(s)} round the water. Cut off as much as you dare.` }; } },
    ravine: { w: { mountain: 1.4, desert: 1.2, coastal: 1, links: 0.25, heath: 0.6 }, names: ['Ravine Run', 'The Divide', 'Gorge Crossing', 'Canyon Jump'],
      make: (q, th) => { const dry = th === 'desert'; return { len: [500, 540], dip: [0.54, 0.74, rg(q, 12, 19) * Math.max(0.7, DROP[th])],
        water: dry ? undefined : [{ type: 'band', f0: 0.61, f1: 0.67, d0: -90, d1: 90 }],
        tip: (y) => `A ravine crosses about ${Math.round(0.56 * y)} yards out: carry it with your second, or lay up.` }; } },
  },
};

// the types a course deals its holes (cached: the same every time, on every device)
const DEALT = new Map();
export function holeSpec(course, n) {
  if (n === 0 && course.open) return course.open;
  if (!DEALT.has(course.id)) DEALT.set(course.id, deal(course));
  return DEALT.get(course.id)[n] || null;
}
function deal(course) {
  const th = course.theme, q = rng(hash32('types', course.seed));
  const used = { 3: new Set(), 4: new Set(), 5: new Set() }, names = new Set(course.open ? [course.open.name] : []);
  const want = { ...(course.want || {}) };
  const out = [];
  for (let n = course.open ? 1 : 0; n < course.par.length; n++) {
    const par = course.par[n], pool = TYPES[par];
    let id = want[par];
    if (id) delete want[par];
    else {
      let ids = Object.keys(pool).filter((k) => !used[par].has(k) && (pool[k].w[th] ?? 1) > 0);
      if (!ids.length) { used[par].clear(); ids = Object.keys(pool).filter((k) => (pool[k].w[th] ?? 1) > 0); }
      const tot = ids.reduce((s, k) => s + (pool[k].w[th] ?? 1), 0);
      let x = q() * tot;
      id = ids[ids.length - 1];
      for (const k of ids) { x -= pool[k].w[th] ?? 1; if (x <= 0) { id = k; break; } }
    }
    used[par].add(id);
    const T = pool[id];
    const spec = T.make(rng(hash32('type', course.seed, n)), th);
    let name = T.names.find((k) => !names.has(k)) || `${T.names[0]} ${n + 1}`;
    // start somewhere different in the list on each course, so the same type is not always the same name
    const off = Math.floor(q() * T.names.length);
    for (let i = 0; i < T.names.length; i++) { const k = T.names[(off + i) % T.names.length]; if (!names.has(k)) { name = k; break; } }
    names.add(name);
    out[n] = { ...spec, type: id, name };
  }
  return out;
}
