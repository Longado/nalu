import * as THREE from 'three';
import { Builder, random, V, leafGeometry } from './geometry.js';
import { createMaterials } from './materials.js';
import { beam, blob, furniture, shelf, mailbox, bench, plant, fern, lantern, ellipse } from './island.js';
import { cat } from './treehouse.js';
import { fruitTree, birdhousePole, campfire, mushrooms, pottedPlant, corkBoard } from './garden.js';

// Greenhouse scene: the island's desks, tea table and shelf on a stone-tiled floor inside a white-framed
// glasshouse, in a garden with a fruit tree. Floor at z=0 and ground at z=-0.15, the island's own levels,
// so the shared furniture needs no lift. The front roof slope is glass only, with no rafters across the room.
const X0 = -.2, X1 = 5.0, Y0 = -.36, Y1 = 3.86, SILL = .3, EAVE = 2.15, RY = 1.75, RIDGE = 3.15, GROUND = -.15;
const MAIL = [-.95, -.3], MAIL_FROM = [5.1, -.45];
const TREE = [7.0, 2.3];
const LANTERN = [1.25, -1.45];

function floor(b, R) {
  b.slab([[X0 - .14, Y0 - .14], [X1 + .14, Y0 - .14], [X1 + .14, Y1 + .14], [X0 - .14, Y1 + .14]], GROUND - .06, -.03, 'stone', .03);
  for (let i = 0; i < 10; i++) for (let j = 0; j < 8; j++) {
    b.box([.5, .51, .05], [X0 + .26 + i * .52, Y0 + .265 + j * .5275, -.025], 'limestone', .012, [0, 0, 0], '', '', .9 + R() * .14);
  }
}

// White frame member between two points.
const bar = (b, a, c, w = .06) => beam(b, a, c, w, w, 'plaster');

function walls(b, R) {
  // Low stone base under the glass, open in the middle of the front for the doors.
  const stones = (from, to, n) => { for (let k = 0; k < n; k++) {
    const t0 = k / n, t1 = (k + 1) / n, a = V(from).lerp(V(to), t0), c = V(from).lerp(V(to), t1), mid = a.clone().add(c).multiplyScalar(.5);
    const len = a.distanceTo(c) - .02, along = Math.abs(to[0] - from[0]) > Math.abs(to[1] - from[1]);
    b.box(along ? [len, .2, SILL] : [.2, len, SILL], [mid.x, mid.y, SILL / 2], 'stone', .025, [0, 0, 0], '', '', .9 + R() * .15);
  } };
  stones([X0, Y1, 0], [X1, Y1, 0], 10); stones([X0, Y0, 0], [X0, Y1, 0], 8); stones([X1, Y0, 0], [X1, Y1, 0], 8);
  stones([X0 + .1, Y0, 0], [X0 + .75, Y0, 0], 1); stones([X1 - .75, Y0, 0], [X1 - .1, Y0, 0], 1);
  // Glass: back, both sides, both gable triangles and the back roof slope. The front corner frames and the
  // front slope stay open: glass there would fog the desks from this viewing angle.
  b.box([X1 - X0, .015, EAVE - SILL], [(X0 + X1) / 2, Y1, (SILL + EAVE) / 2], 'pane', .002);
  for (const x of [X0, X1]) b.box([.015, Y1 - Y0, EAVE - SILL], [x, (Y0 + Y1) / 2, (SILL + EAVE) / 2], 'pane', .002);
  const gable = new THREE.Shape([[Y0, EAVE], [Y1, EAVE], [RY, RIDGE]].map(p => new THREE.Vector2(...p)));
  for (const x of [X0, X1]) b.add(new THREE.ExtrudeGeometry(gable, { depth: .015, bevelEnabled: false }), 'pane', [x - .0075, 0, 0], [Math.PI / 2, Math.PI / 2, 0]);
  const run = Y1 - RY, slope = Math.hypot(run, RIDGE - EAVE);
  b.box([X1 - X0, slope, .015], [(X0 + X1) / 2, (Y1 + RY) / 2, (EAVE + RIDGE) / 2], 'pane', .002, [-Math.atan2(RIDGE - EAVE, run), 0, 0]);
  // Frame: posts and mullions, sill and eave plates, a transom, gable rafters, back-slope rafters, the ridge.
  const backX = Array.from({ length: 9 }, (_, k) => X0 + k * (X1 - X0) / 8), sideY = Array.from({ length: 7 }, (_, k) => Y0 + k * (Y1 - Y0) / 6);
  for (const x of backX) bar(b, [x, Y1, SILL], [x, Y1, EAVE], x === X0 || x === X1 ? .1 : .06);
  for (const x of [X0, X1]) for (const y of sideY.slice(0, -1)) bar(b, [x, y, SILL], [x, y, EAVE], y === Y0 ? .1 : .06);
  for (const x of [X0 + .75, X1 - .75]) bar(b, [x, Y0, 0], [x, Y0, EAVE], .08);
  for (const z of [SILL, 1.3, EAVE]) {
    bar(b, [X0, Y1, z], [X1, Y1, z], z === EAVE ? .1 : .06);
    for (const x of [X0, X1]) bar(b, [x, Y0, z], [x, Y1, z], z === EAVE ? .1 : .06);
    for (const [a, c] of [[X0, X0 + .75], [X1 - .75, X1]]) bar(b, [a, Y0, z], [c, Y0, z], z === EAVE ? .1 : .06);
  }
  for (const x of [X0, X1]) {
    for (const ye of [Y0, Y1]) bar(b, [x, ye, EAVE], [x, RY, RIDGE], .09);
    bar(b, [x, RY, EAVE], [x, RY, RIDGE]);
  }
  for (const x of backX) bar(b, [x, Y1, EAVE], [x, RY, RIDGE], .07);
  bar(b, [X0, (RY + Y1) / 2, (EAVE + RIDGE) / 2], [X1, (RY + Y1) / 2, (EAVE + RIDGE) / 2], .05);
  bar(b, [X0, RY, RIDGE], [X1, RY, RIDGE], .11);
  // Two glass doors standing open outward from the front opening.
  for (const [hx, dir] of [[X0 + .75, -1], [X1 - .75, 1]]) {
    const a = dir < 0 ? -Math.PI / 3 : Math.PI + Math.PI / 3, w = .62, cx = hx + Math.cos(a) * w / 2, cy = Y0 + Math.sin(a) * w / 2;
    const at = (u, z) => [hx + Math.cos(a) * u, Y0 + Math.sin(a) * u, z];
    b.box([w, .012, 1.72], [cx, cy, 1.0], 'pane', .002, [0, 0, a]);
    for (const z of [.12, 1.0, 1.86]) bar(b, at(0, z), at(w, z), .055);
    for (const u of [.02, w - .02]) bar(b, at(u, .1), at(u, 1.88), .055);
    b.box([.035, .06, .2], at(w - .1, 1.0), 'wood', .008, [0, 0, a]);
  }
  // Wall lantern inside the back right corner.
  b.box([.05, .22, .04], [X1 - .08, Y1 - .16, 1.86], 'iron', .005);
  lantern(b, [X1 - .1, Y1 - .26, 1.58]);
}

// Hanging baskets from the ridge; the group is lifted by `lift`, which puts the pot rim (authored at -0.15) at lift - 0.15.
function baskets(b, R, lift) {
  const leaf = leafGeometry(.12, .07, .015);
  for (const x of [.45, 4.15]) {
    const y = RY, rim = -.15;
    b.revolve([[0, 0], [.1, 0], [.16, .1], [.17, .16], [0, .16]], [x, y, rim - .16], 'terracotta', 24);
    plant(b, x, y, .75, R);
    for (let k = 0; k < 3; k++) {
      const a = k / 3 * Math.PI * 2 + .3;
      b.limb([[x + Math.cos(a) * .16, y + Math.sin(a) * .16, rim], [x, y, RIDGE - lift - .03]], .006, .006, 'rope', '', '', 6);
    }
    for (let k = 0; k < 7; k++) {
      const a = k / 7 * Math.PI * 2 + R(), len = .35 + R() * .3, start = [x + Math.cos(a) * .17, y + Math.sin(a) * .17, rim - .02];
      const end = [start[0] + Math.cos(a) * .08, start[1] + Math.sin(a) * .08, rim - len];
      b.limb([start, [start[0] + Math.cos(a) * .1, start[1] + Math.sin(a) * .1, rim - len * .4], end], .006, .004, 'leafDark', '', '', 8);
      for (let j = 1; j < 6; j++) {
        const t = j / 6, p = V(start).lerp(V(end), t);
        b.add(leaf, j % 2 ? 'leaf' : 'leafLight', [p.x + Math.cos(a) * .05 * Math.sin(t * 3), p.y + Math.sin(a) * .05 * Math.sin(t * 3), p.z], [R() - .5, R() * .6, a + R()], [1, 1, 1]);
      }
    }
  }
  leaf.dispose();
}

function wateringCan(b) {
  const [x, y] = [3.0, .2];
  b.revolve([[0, 0], [.1, 0], [.11, .02], [.1, .2], [.085, .22], [0, .22]], [x, y, 0], 'greenPaint', 28);
  beam(b, [x + .08, y, .05], [x + .3, y, .27], .025, .025, 'greenPaint');
  b.cylinder(.035, .02, [x + .31, y, .27], 'greenPaint');
  b.add(new THREE.TorusGeometry(.09, .014, 8, 24, Math.PI), 'greenPaint', [x - .02, y, .21], [Math.PI / 2, 0, 0]);
}

function garden(b, R) {
  b.slab(ellipse(3.1, 1.2, 5.55, 3.75, 72), -.5, -.2, 'sand', .05);
  b.slab(ellipse(3.1, 1.2, 5.3, 3.5, 72), -.32, GROUND, 'grass', .04, '', '', '#A8B884');
  b.slab(ellipse(3.1, 1.3, 4.6, 3.0, 64), -1.05, -.48, 'soil', .08);
  for (const [px, py] of [[2.3, -.95], [2.0, -1.55], [2.55, -2.1]]) b.slab(ellipse(px, py, .28, .21, 20), GROUND - .02, GROUND + .03, 'limestone', .02);
  for (const [px, py, s, f] of [[-1.5, .5, 1.1, true], [-1.0, 3.2, 1.0, false], [5.8, 3.4, 1.0, true], [7.9, 1.0, .9, true], [.6, -2.0, .9, true], [4.6, -2.2, 1.0, false], [5.6, -.4, .8, true]]) plant(b, px, py, s, R, f);
  for (const [px, py] of [[-2.0, 1.6], [6.4, -1.9], [3.7, 4.2], [8.2, 2.2]]) fern(b, px, py, 1.1, R);
  for (let i = 0; i < 12; i++) { const a = R() * Math.PI * 2; b.rock([3.1 + Math.cos(a) * 4.6, 1.2 + Math.sin(a) * 3.0, GROUND + .03], [.18, .14, .12], i + 141, 'stone'); }
  // Growth items around the garden.
  fruitTree(b, R, TREE, GROUND);
  birdhousePole(b, [-1.6, 2.35], GROUND, 1.25);
  bench(b, 6.0, -1.35, 'bench');
  campfire(b, 7.6, .45);
  mushrooms(b, 7.5, 3.05);
  const lamp = 'lantern';
  b.box([.09, .09, .95], [LANTERN[0], LANTERN[1], GROUND + .475], 'woodDark', .01, [0, 0, 0], 'grow:' + lamp, lamp);
  lantern(b, [LANTERN[0], LANTERN[1], GROUND + .97], lamp);
  cat(b, 2.55, -2.1, GROUND + .03);
}

export async function createGreenhouse({ clay = false } = {}) {
  const materials = await createMaterials(clay), R = random(151117);
  const world = new Builder(materials), post = new Builder(materials), potsIn = new Builder(materials), potsOut = new Builder(materials), hanging = new Builder(materials);
  garden(world, R); floor(world, R); walls(world, R); furniture(world, R); shelf(world, R); corkBoard(world); wateringCan(world);
  mailbox(post);
  for (const [x, y, s] of [[.2, 3.42, 1.5], [4.72, 3.42, 1.5]]) pottedPlant(potsIn, x, y, s, R);
  for (const [x, y, s] of [[-.55, -1.05, 1.6], [5.4, -.85, 1.6]]) pottedPlant(potsOut, x, y, s, R);
  const HANG = 2.6; baskets(hanging, R, HANG);
  const root = world.finish(); root.name = 'Nalu greenhouse';
  const lift = (builder, name, position) => { const g = builder.finish(); g.name = name; g.position.set(...position); root.add(g); };
  lift(post, 'Greenhouse mailbox', [MAIL[0] - MAIL_FROM[0], MAIL[1] - MAIL_FROM[1], 0]);
  lift(potsIn, 'Greenhouse pots', [0, 0, .5]);
  lift(potsOut, 'Greenhouse garden pots', [0, 0, .5 + GROUND]);
  lift(hanging, 'Greenhouse baskets', [0, 0, HANG]);
  const marker = new THREE.Object3D(); marker.name = 'Greenhouse wall lantern';
  marker.position.set(X1 - .1, Y1 - .26, 1.68); marker.userData.room_night_light = { color: '#FFD49A', power: .6, distance: 2.4 };
  root.add(marker);
  root.userData.sourceObjects = world.count + post.count + potsIn.count + potsOut.count + hanging.count;
  return { root, materials, growthAnchors: { fruit: [TREE[0], TREE[1] - .7, 2.0] } };
}

// Layout data the live room reads from greenhouse-poses.json (world coordinates, z up).
export const GREENHOUSE_LAYOUT = {
  framing: { target: [3.2, 1.0, 1.0], height: 9.6 },
  seats: [[1.0, 2.5], [3.6, 2.5]],
  lamps: [[2.3, 1.2, 1.5, 2.2], [1, 2.2, 1.4, .4], [3.6, 2.2, 1.4, .4], [LANTERN[0], LANTERN[1], 1.2, .6]],
  anchors: { doc: [2.3, 1.2, .99], task: [2.3, 3.74, 1.35], share: [.2, .62, 1.45], whisper: [MAIL[0], MAIL[1], 1.3] },
  board: [[1.55, 3.75, 1.66], [3.05, 3.75, 1.66], [1.55, 3.75, 1.04]],
  growth: {
    lantern: [LANTERN[0], LANTERN[1], 1.0], bench: [6.0, -1.35, .13], birdhouse: [-1.6, 2.35, 1.3],
    swing: [TREE[0] + .5, TREE[1] - .95, .31], cat: [2.55, -2.1, .15], fruit: [TREE[0], TREE[1] - .7, 2.0],
    campfire: [7.6, .45, .1], mushroom: [7.6, 3.09, 0],
  },
  views: {
    overview: { target: [3.2, 1.0, 1.0], height: 9.6, az: -26, el: 30 },
    poster: { target: [3.2, 1.0, 1.0], height: 9.6, az: -26, el: 32 },
    room: { target: [2.3, 1.7, .7], height: 4.4, az: -24, el: 34 },
    board: { target: [2.3, 3.7, 1.3], height: 2.0, az: -10, el: 16 },
    garden: { target: [6.6, 1.0, .8], height: 4.0, az: -30, el: 30 },
  },
};
