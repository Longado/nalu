import * as THREE from 'three';
import { Builder, random, V, leafGeometry } from './geometry.js';
import { createMaterials } from './materials.js';
import { beam, blob, furniture, shelf, mailbox, bench, plant, fern, lantern, ellipse } from './island.js';

// Treehouse scene: the island's two desks, tea table and shelf on a deck lifted around a big trunk.
// Deck contents are authored in island coordinates (floor at z=0) and the whole deck group is raised by H,
// so the shared furniture code stays the single source. Ground sits at z=-0.15 like the island.
const H = 1.7, GROUND = -.15;
const TRUNK = [2.3, 3.05];
const MAIL = [-.75, -1.25], MAIL_FROM = [5.1, -.45];
const REST = [6.95, .85];

function deck(b, R) {
  // Plank floor, one plank per row with small tint changes, framed by darker joists underneath.
  for (let i = 0; i < 22; i++) b.box([5.42, .188, .07], [2.3, -.33 + i * .196, -.035], 'wood', .012, [0, 0, 0], '', '', .92 + R() * .1);
  for (const y of [-.36, 1.7, 3.76]) b.box([5.5, .12, .16], [2.3, y, -.15], 'woodDark', .014);
  for (const x of [-.4, 5.0]) b.box([.12, 4.24, .16], [x, 1.7, -.15], 'woodDark', .014);
  // Back wall with two round windows, one behind each desk.
  b.box([5.42, .12, 2.35], [2.3, 3.86, 1.17], 'plaster', .02);
  for (const x of [-.36, 4.96]) b.box([.12, .14, 2.45], [x, 3.84, 1.2], 'woodDark', .014);
  b.box([5.5, .16, .14], [2.3, 3.82, 2.38], 'woodDark', .014);
  for (const x of [1.0, 3.6]) {
    b.add(new THREE.TorusGeometry(.34, .05, 10, 40), 'wood', [x, 3.79, 1.55], [Math.PI / 2, 0, 0]);
    b.add(new THREE.CircleGeometry(.33, 40), 'glass', [x, 3.795, 1.55], [Math.PI / 2, 0, 0]);
    b.box([.035, .03, .66], [x, 3.78, 1.55], 'wood', .006);
    b.box([.66, .03, .035], [x, 3.78, 1.55], 'wood', .006);
  }
  // Left wall behind the shelf, with a lantern bracket.
  b.box([.12, 4.1, 2.35], [-.42, 1.72, 1.17], 'plaster', .02);
  b.box([.14, .12, 2.45], [-.4, -.36, 1.2], 'woodDark', .014);
  b.box([.14, 4.2, .14], [-.4, 1.72, 2.38], 'woodDark', .014);
  // Rail posts with rope rails, open at the ladder (front left) and the bridge (right side).
  const front = [[.85, -.36], [1.75, -.36], [2.65, -.36], [3.55, -.36], [4.45, -.36], [5.0, -.36]];
  const right = [[5.0, .45], [5.0, 1.35], [5.0, 2.25], [5.0, 3.15]];
  const posts = [...front, ...right];
  for (const [x, y] of posts) {
    b.box([.085, .085, .62], [x, y, .3], 'woodDark', .012);
    b.cylinder(.05, .03, [x, y, .61], 'endgrain');
  }
  const rope = list => { for (let i = 1; i < list.length; i++) for (const h of [.33, .57]) {
    const a = [...list[i - 1], h], c = [...list[i], h], mid = V(a).add(V(c)).multiplyScalar(.5); mid.z -= .05;
    b.limb([a, mid.toArray(), c], .013, .013, 'rope', '', '', 14);
  } };
  rope(front); rope([[5.0, -.36], [5.0, .45]]); rope(right.slice(1));
  // Pinboard on the trunk: the room's shared task board (same 300:130 shape as the island board).
  b.box([.98, .05, .47], [TRUNK[0], 2.56, 1.1], 'woodDark', .012, [0, 0, 0], 'task');
  b.box([.90, .02, .39], [TRUNK[0], 2.535, 1.1], 'linen', .006, [0, 0, 0], 'task');
  for (const [dx, dz, mat] of [[-.28, .06, 'paper'], [-.02, -.05, 'paper'], [.26, .05, 'flowerCream']]) {
    b.box([.17, .008, .2], [TRUNK[0] + dx, 2.52, 1.1 + dz], mat, .002, [0, .06 * dx, 0], 'task');
    blob(b, [TRUNK[0] + dx, 2.512, 1.1 + dz + .08], [.014, .01, .014], 'terracotta', 'task');
  }
  // Tall front corner post that carries the string lights and the growth lantern.
  b.box([.1, .1, 2.35], [5.0, -.36, 1.17], 'woodDark', .012);
  b.box([.32, .045, .045], [4.86, -.36, 2.1], 'woodDark', .006, [0, 0, 0], 'grow:lantern', 'lantern');
  lantern(b, [4.72, -.36, 1.86], 'lantern');
}

function stringLights(b, root) {
  const spans = [[[-.36, -.36, 2.32], [TRUNK[0], 2.55, 2.75]], [[TRUNK[0], 2.55, 2.75], [5.0, -.36, 2.3]]];
  const bulbs = [];
  for (const [a, c] of spans) {
    const pts = Array.from({ length: 9 }, (_, i) => {
      const t = i / 8, p = V(a).lerp(V(c), t); p.z -= Math.sin(t * Math.PI) * .32; return p.toArray();
    });
    b.limb(pts, .008, .008, 'rope', '', '', 40);
    pts.slice(1, -1).forEach(p => { blob(b, [p[0], p[1], p[2] - .05], [.035, .035, .045], 'lamp'); bulbs.push([p[0], p[1], p[2] - .05 + H]); });
  }
  bulbs.filter((_, i) => i % 3 === 1).forEach((p, i) => {
    const marker = new THREE.Object3D(); marker.name = 'Treehouse string light ' + i;
    marker.position.fromArray(p); marker.userData.room_night_light = { color: '#FFD49A', power: .45, distance: 2.2 };
    root.add(marker);
  });
}

function bridgeAndRest(b, R) {
  // Sagging plank bridge from the deck's right edge to a small round rest platform.
  const from = [5.05, .9], to = [REST[0] - .76, REST[1]], n = 8;
  const at = t => [from[0] + (to[0] - from[0]) * t, from[1] + (to[1] - from[1]) * t, -.04 - Math.sin(t * Math.PI) * .14];
  for (let i = 0; i < n; i++) {
    const p = at((i + .5) / n);
    b.box([.15, .5, .045], p, 'woodLight', .008, [0, 0, 0], '', '', .92 + R() * .1);
  }
  for (const side of [-.27, .27]) for (const h of [0, .42]) {
    const pts = Array.from({ length: 7 }, (_, i) => { const p = at(i / 6); return [p[0], p[1] + side, p[2] + .02 + h - (h ? Math.sin(i / 6 * Math.PI) * .06 : 0)]; });
    b.limb(pts, .012, .012, 'rope', '', '', 24);
  }
  for (const [x] of [from, to]) for (const side of [-.27, .27]) b.box([.07, .07, .55], [x, from[1] + (to[1] - from[1]) * (x === from[0] ? 0 : 1) + side, .22], 'woodDark', .01);
  // Platform, rail and two cushions to sit on.
  b.slab(ellipse(REST[0], REST[1], .8, .8), -.16, 0, 'wood', .02);
  for (let k = 0; k < 7; k++) {
    const a = -Math.PI * .3 + k / 6 * Math.PI * 1.45, x = REST[0] + Math.cos(a) * .74, y = REST[1] + Math.sin(a) * .74;
    b.box([.07, .07, .5], [x, y, .25], 'woodDark', .01);
    if (k) {
      const p = -Math.PI * .3 + (k - 1) / 6 * Math.PI * 1.45;
      beam(b, [REST[0] + Math.cos(p) * .74, REST[1] + Math.sin(p) * .74, .48], [x, y, .48], .045, .045, 'woodLight');
    }
  }
  b.cylinder(.27, .1, [REST[0] - .22, REST[1] + .2, 0], 'linen');
  b.cylinder(.27, .1, [REST[0] + .2, REST[1] - .22, 0], 'terracotta');
}

function trunkAndCanopy(b, R) {
  const [x, y] = TRUNK;
  b.limb([[x, y, GROUND - .2], [x + .06, y + .02, 1.2], [x - .04, y, H + 1.2], [x + .05, y + .03, H + 2.7], [x, y + .05, H + 3.4]], .6, .3, 'bark', '', '', 48);
  for (let k = 0; k < 7; k++) {
    const a = k / 7 * Math.PI * 2 + .3, len = .75 + R() * .3;
    b.limb([[x, y, .35], [x + Math.cos(a) * len * .55, y + Math.sin(a) * len * .55, GROUND + .02], [x + Math.cos(a) * len, y + Math.sin(a) * len, GROUND - .04]], .17, .03, 'bark', '', '', 14);
  }
  const crowns = [[-1.45, .05, 3.55, 1.25, 1.0, .72], [1.45, .1, 3.6, 1.25, 1.0, .72], [0, -.45, 3.95, 1.45, 1.05, .8], [0, .7, 3.75, 1.3, 1.0, .72], [-.65, .1, 4.5, 1.1, .9, .6], [.7, 0, 4.55, 1.1, .9, .6]];
  crowns.forEach(([cx, cy, cz], i) => {
    const start = [x, y, H + 2.2 + i * .12], end = [x + cx * .85, y + cy * .85, H + cz - .25];
    b.limb([start, [(start[0] + end[0]) / 2, (start[1] + end[1]) / 2, (start[2] + end[2]) / 2 + .2], end], .17 - i * .015, .05, 'bark', '', '', 18);
  });
  const leaf = leafGeometry(.34, .2, .03);
  for (const [cx, cy, cz, rx, ry, rz] of crowns) {
    for (let i = 0; i < 260; i++) {
      const az = R() * Math.PI * 2, nz = R() * 2 - 1, radius = .4 + Math.pow(R(), .35) * .62, rr = Math.sqrt(1 - nz * nz);
      const at = [x + cx + Math.cos(az) * rr * rx * radius, y + cy + Math.sin(az) * rr * ry * radius, H + cz + nz * rz * radius];
      const mat = nz > .25 && R() > .3 ? 'leafLight' : nz < -.25 ? 'leafDark' : 'leaf', s = .85 + R() * .4;
      b.add(leaf, mat, at, [(R() - .5) * 1.2, (R() - .5) * .9, az + R() * .8], [s, s, s], '', '', .94 + R() * .1);
    }
  }
  leaf.dispose();
  // Growth: fruit hanging under the front of the canopy.
  for (let i = 0; i < 9; i++) {
    const c = crowns[[0, 1, 2][i % 3]], a = -1.4 + (i % 3) * .5 + i * .07;
    blob(b, [x + c[0] + Math.cos(a) * c[3] * .85, y + c[1] + Math.sin(a) * c[4] * .85, H + c[2] - .35], [.075, .074, .08], 'terracotta', 'grow:fruit', 'fruit');
  }
}

function ground(b, R) {
  b.slab(ellipse(3.1, 1.2, 5.55, 3.75, 72), -.5, -.2, 'sand', .05);
  b.slab(ellipse(3.1, 1.2, 5.3, 3.5, 72), -.32, GROUND, 'grass', .04, '', '', '#A8B884');
  b.slab(ellipse(3.1, 1.3, 4.6, 3.0, 64), -1.05, -.48, 'soil', .08);
  // Deck posts and braces down to the grass.
  for (const [px, py] of [[-.4, -.36], [5.0, -.36], [-.4, 3.76], [5.0, 3.76], [2.3, -.36]]) {
    b.box([.16, .16, H - GROUND - .16], [px, py, (GROUND + H - .16) / 2], 'woodDark', .016);
    b.box([.24, .24, .06], [px, py, GROUND + .03], 'limestone', .01);
  }
  for (const [px, py] of [[-.4, -.36], [5.0, -.36]]) beam(b, [px, py, H - .9], [px + (px < 2 ? .7 : -.7), py, H - .2], .08, .08, 'woodDark');
  for (const [px, py] of [[REST[0] - .55, REST[1] - .4], [REST[0] + .55, REST[1] - .4], [REST[0], REST[1] + .6]]) {
    b.box([.12, .12, H - GROUND - .16], [px, py, (GROUND + H - .16) / 2], 'woodDark', .014);
  }
  // Rope ladder from the open front-left edge of the deck.
  for (const lx of [.25, .65]) b.limb([[lx, -.4, H], [lx, -.62, H * .5], [lx, -.7, GROUND + .02]], .014, .014, 'rope', '', '', 16);
  for (let k = 1; k < 7; k++) { const t = k / 7, yy = -.4 - .3 * Math.sin(t * Math.PI / 2); b.box([.46, .05, .035], [.45, yy, H - t * (H - GROUND)], 'woodLight', .008); }
  // Planting, rocks and stepping stones.
  for (const [px, py, s] of [[-1.6, .4, 1.2], [-1.2, 2.6, 1.0], [5.9, 3.2, 1.1], [7.8, 2.0, .9], [1.4, -1.9, .9], [6.1, -1.6, 1.0]]) plant(b, px, py, s, R, s > 1);
  for (const [px, py] of [[-1.9, 1.5], [7.3, -.6], [3.6, 3.9]]) fern(b, px, py, 1.1, R);
  for (let i = 0; i < 12; i++) { const a = R() * Math.PI * 2; b.rock([3.1 + Math.cos(a) * 4.6, 1.2 + Math.sin(a) * 3.0, GROUND + .03], [.18, .14, .12], i + 41, 'stone'); }
  for (const [px, py] of [[.5, -1.2], [1.1, -1.75], [1.9, -2.15], [2.8, -2.35]]) b.slab(ellipse(px, py, .26, .2, 20), GROUND - .02, GROUND + .03, 'limestone', .02);
}

function growthGround(b) {
  bench(b, 4.35, -1.75, 'bench');
  const fire = 'campfire', fx = 6.05, fy = -.35;
  for (let i = 0; i < 8; i++) { const a = i / 8 * Math.PI * 2; b.rock([fx + Math.cos(a) * .25, fy + Math.sin(a) * .22, -.105], [.075, .065, .07], i + 91, 'stone', fire); }
  for (const a of [-.6, .8]) beam(b, [fx - Math.cos(a) * .17, fy - Math.sin(a) * .17, -.1], [fx + Math.cos(a) * .17, fy + Math.sin(a) * .17, -.02], .065, .06, 'bark', 'grow:' + fire, fire);
  blob(b, [fx, fy, .06], [.065, .065, .13], 'lamp', 'grow:' + fire, fire);
  for (let i = 0; i < 3; i++) {
    const x = -1.1 + i * .1, y = -.6 + i * .04, z = -.16;
    b.cylinder(.018, .1, [x, y, z], 'creamFabric', 'grow:mushroom', 'mushroom');
    b.revolve([[0, 0], [.055, 0], [.068, .01], [.055, .045], [.02, .063], [0, .065]], [x, y, z + .09], 'terracotta', 24, 'grow:mushroom', 'mushroom');
  }
  // Swing hanging from the front beam under the deck.
  const swing = 'swing', sx = 3.4, sy = -.36;
  for (const dx of [-.16, .16]) b.limb([[sx + dx, sy, H - .23], [sx + dx, sy, .32]], .009, .009, 'rope', 'grow:' + swing, swing, 10);
  b.box([.43, .2, .045], [sx, sy, .3], 'woodLight', .008, [0, 0, 0], 'grow:' + swing, swing);
  // Birdhouse fixed to the trunk above the pinboard.
  const bird = 'birdhouse', [bx, by, bz] = [TRUNK[0] + .3, TRUNK[1] - .3, H + 2.05];
  b.box([.22, .19, .22], [bx, by, bz], 'greenPaint', .012, [0, 0, .7], 'grow:' + bird, bird);
  for (const s of [-1, 1]) b.box([.15, .24, .032], [bx + s * .045, by - s * .045, bz + .143], 'roof', .006, [0, s * .48, .7], 'grow:' + bird, bird);
  blob(b, [bx - .07, by - .06, bz + .03], [.034, .003, .034], 'black', 'grow:' + bird, bird);
}

// Small sitting cat; z is the surface it sits on.
export function cat(b, x, y, surface) {
  const c = 'cat', z = surface - .31;
  blob(b, [x, y, z + .40], [.115, .095, .13], 'mustard', 'grow:' + c, c);
  blob(b, [x, y - .025, z + .565], [.098, .09, .095], 'mustard', 'grow:' + c, c);
  for (const s of [-1, 1]) {
    b.add(new THREE.ConeGeometry(.036, .085, 12), 'mustard', [x + s * .064, y - .023, z + .653], [Math.PI / 2, 0, s * .2], [1, 1, 1], 'grow:' + c, c);
    blob(b, [x + s * .035, y - .108, z + .568], [.01, .006, .014], 'black', 'grow:' + c, c);
  }
  b.limb([[x + .07, y + .06, z + .35], [x + .14, y + .12, z + .38], [x + .16, y + .11, z + .45]], .027, .013, 'mustard', 'grow:' + c, c, 14);
}

export async function createTreehouse({ clay = false } = {}) {
  const materials = await createMaterials(clay), R = random(151115);
  const world = new Builder(materials), raised = new Builder(materials), post = new Builder(materials);
  ground(world, R); trunkAndCanopy(world, R); growthGround(world);
  deck(raised, R); furniture(raised, R); shelf(raised, R); bridgeAndRest(raised, R); cat(raised, REST[0] + .2, REST[1] - .22, .1);
  mailbox(post);
  const root = world.finish(); root.name = 'Nalu treehouse';
  stringLights(raised, root);
  const deckGroup = raised.finish(); deckGroup.name = 'Treehouse deck'; deckGroup.position.z = H;
  root.add(deckGroup);
  const mailGroup = post.finish(); mailGroup.name = 'Treehouse mailbox';
  mailGroup.position.set(MAIL[0] - MAIL_FROM[0], MAIL[1] - MAIL_FROM[1], 0); root.add(mailGroup);
  root.userData.sourceObjects = world.count + raised.count + post.count;
  return { root, materials, growthAnchors: { fruit: [TRUNK[0] - 1.4, TRUNK[1] - .8, H + 3.1] } };
}

// Layout data the live room reads from treehouse-poses.json (world coordinates, z up).
export const TREEHOUSE_LAYOUT = {
  framing: { target: [3.0, 1.0, 2.5], height: 11 },
  seats: [[1.0, 2.5, H], [3.6, 2.5, H]],
  // Night point lights the live room moves into place: tea table, the two desks, the corner lantern.
  lamps: [[2.3, 1.2, 1.5 + H, 2.2], [1, 2.2, 1.4 + H, .4], [3.6, 2.2, 1.4 + H, .4], [4.72, -.36, 2.0 + H, .6]],
  anchors: { doc: [2.3, 1.2, .99 + H], task: [TRUNK[0], 2.5, 1.1 + H], share: [.2, .62, 1.45 + H], whisper: [MAIL[0], MAIL[1], 1.3] },
  board: [[TRUNK[0] - .45, 2.51, 1.295 + H], [TRUNK[0] + .45, 2.51, 1.295 + H], [TRUNK[0] - .45, 2.51, .905 + H]],
  growth: {
    lantern: [4.72, -.36, 1.95 + H], bench: [4.35, -1.75, .13], birdhouse: [TRUNK[0] + .3, TRUNK[1] - .3, H + 2.1],
    swing: [3.4, -.36, .34], cat: [REST[0] + .2, REST[1] - .22, .3 + H], fruit: [TRUNK[0] - 1.2, TRUNK[1] - .9, H + 3.05],
    campfire: [6.05, -.35, .1], mushroom: [-1.0, -.56, 0],
  },
  views: {
    overview: { target: [3.0, 1.0, 2.5], height: 11, az: -26, el: 30 },
    poster: { target: [3.0, 1.0, 2.5], height: 11, az: -26, el: 32 },
    deck: { target: [2.3, 1.9, H + .6], height: 4.2, az: -24, el: 34 },
    board: { target: [TRUNK[0], 2.4, H + 1.1], height: 2.2, az: -10, el: 18 },
    rest: { target: [REST[0], REST[1], H + .2], height: 2.6, az: -32, el: 30 },
  },
};
