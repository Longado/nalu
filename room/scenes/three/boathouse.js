import * as THREE from 'three';
import { Builder, random, V } from './geometry.js';
import { createMaterials } from './materials.js';
import { beam, blob, furniture, shelf, mailbox, bench, plant, fern, lantern, ellipse, tileGeometry } from './island.js';
import { cat } from './treehouse.js';
import { fruitTree, birdhousePole, campfire, mushrooms, pottedPlant, corkBoard } from './garden.js';

// Boathouse scene: the island's desks, tea table and shelf in a timber room on stilts over a pond,
// with a jetty and a rowing boat in front and a small grassy islet to the right.
// Deck contents use island coordinates (floor at z=0); the deck group is raised by H above the water (z=0).
// Things authored for island ground (z=-0.15) sit in groups lifted to their real surface.
const H = .5, ISLE = .14;
const MAIL = [3.78, -2.0], MAIL_FROM = [5.1, -.45];
const JETTY = [3.55, 4.55, -2.3];
const BOAT = [2.0, -1.45];
const ISLET = [7.05, 2.35];
const TREE = [7.45, 2.85];

function room(b, R) {
  for (let i = 0; i < 22; i++) b.box([5.1, .188, .07], [2.45, -.33 + i * .196, -.035], 'wood', .012, [0, 0, 0], '', '', .92 + R() * .1);
  for (const y of [-.36, 1.75, 3.76]) b.box([5.2, .12, .16], [2.45, y, -.15], 'woodDark', .014);
  // Back wall: two six-pane windows behind the desks and the cork task board between them.
  b.box([5.22, .12, 2.35], [2.45, 3.86, 1.17], 'plaster', .02);
  for (const x of [1.0, 3.6]) {
    b.box([.98, .03, .96], [x, 3.795, 1.45], 'glass', .004);
    for (const [w, h, dx, dz] of [[1.02, .07, 0, .48], [1.02, .07, 0, -.48], [.07, 1.02, -.48, 0], [.07, 1.02, .48, 0]]) b.box([w, .06, h], [x + dx, 3.78, 1.45 + dz], 'woodLight', .008);
    for (const dx of [-.16, .16]) b.box([.035, .04, .9], [x + dx, 3.78, 1.45], 'woodLight', .004);
    b.box([.9, .04, .035], [x, 3.78, 1.45], 'woodLight', .004);
    b.box([1.1, .14, .05], [x, 3.73, .93], 'wood', .01);
  }
  corkBoard(b);
  // Left wall with a green sliding barn door, and a plaster gable above it.
  b.box([.12, 4.34, 2.35], [-.16, 1.75, 1.17], 'plaster', .02);
  const door = [-.08, 2.75];
  for (let i = 0; i < 6; i++) b.box([.04, .17, 1.9], [door[0], door[1] - .425 + i * .17, .96], 'grass', .01, [0, 0, 0], '', '', '#94AD84');
  for (const z of [.18, 1.74]) b.box([.06, 1.02, .1], [door[0] + .03, door[1], z], 'grass', .01, [0, 0, 0], '', '', '#86A077');
  b.box([.06, .1, 1.95], [door[0] + .04, door[1], .96], 'grass', .01, [Math.atan2(.9, 1.5), 0, 0], '', '', '#86A077');
  b.box([.03, 1.9, .05], [-.06, door[1] - .3, 2.0], 'iron', .006);
  for (const dy of [-.35, .35]) b.add(new THREE.TorusGeometry(.05, .012, 6, 20), 'iron', [-.03, door[1] + dy, 1.96], [0, Math.PI / 2, 0]);
  const gable = new THREE.Shape([[-.42, 2.34], [3.92, 2.34], [1.75, 3.25]].map(p => new THREE.Vector2(...p)));
  b.add(new THREE.ExtrudeGeometry(gable, { depth: .12, bevelEnabled: false }), 'plaster', [-.22, 0, 0], [Math.PI / 2, Math.PI / 2, 0]);
  // Timber frame on the two walls only, so nothing crosses in front of the desks: corner posts,
  // wall plates and the left gable's rafters.
  for (const [x, y] of [[-.16, -.36], [-.16, 3.86], [5.0, 3.86]]) b.box([.14, .14, 2.42], [x, y, 1.2], 'woodDark', .012);
  b.box([5.3, .16, .14], [2.42, 3.84, 2.38], 'woodDark', .014);
  b.box([.16, 4.34, .14], [-.16, 1.75, 2.38], 'woodDark', .014);
  for (const y of [-.42, 3.92]) beam(b, [-.16, y, 2.36], [-.16, 1.75, 3.27], .12, .1, 'woodDark');
  b.box([.1, .1, .9], [-.16, 1.75, 2.8], 'woodDark', .01);
  // Clay tiles along the back wall top, like the island's back wall.
  const tile = tileGeometry();
  for (let row = 0; row < 3; row++) for (let i = 0; i < 17; i++) b.add(tile, i % 5 === 1 ? 'roofLight' : 'roof', [-.12 + i * .315, 3.72 + row * .18, 2.47 + row * .05], [0, 0, (R() - .5) * .018], [1, 1, 1], '', '', .94 + R() * .12);
  tile.dispose();
  // Rope rail along the open front and right side, with gaps to the jetty and the islet walkway.
  const front = [[-.16, -.36], [.75, -.36], [1.65, -.36], [2.55, -.36], [3.45, -.36]];
  const right = [[5.0, -.36], [5.0, .55], [5.0, 1.45]], back = [[5.0, 2.6], [5.0, 3.86]];
  for (const [x, y] of [...front, [4.65, -.36], ...right, ...back]) {
    if ((x === -.16 || x === 5.0) && (y === -.36 || y === 3.86)) continue;
    b.box([.085, .085, .62], [x, y, .3], 'woodDark', .012);
    b.cylinder(.05, .03, [x, y, .61], 'endgrain');
  }
  const rope = list => { for (let i = 1; i < list.length; i++) for (const h of [.33, .57]) {
    const a = [...list[i - 1], h], c = [...list[i], h], mid = V(a).add(V(c)).multiplyScalar(.5); mid.z -= .05;
    b.limb([a, mid.toArray(), c], .013, .013, 'rope', '', '', 14);
  } };
  rope(front); rope([[4.65, -.36], [5.0, -.36]]); rope(right); rope(back);
  // Wall lantern on the back right post.
  b.box([.05, .26, .04], [4.92, 3.7, 1.86], 'iron', .005);
  lantern(b, [4.92, 3.58, 1.58]);
}

function jetty(b, R) {
  const [x0, x1, yEnd] = JETTY, n = Math.round((-.36 - yEnd) / .2);
  for (let i = 0; i < n; i++) b.box([x1 - x0, .185, .07], [(x0 + x1) / 2, -.46 - i * .2, -.035], 'wood', .012, [0, 0, 0], '', '', .9 + R() * .12);
  for (const x of [x0 + .05, x1 - .05]) b.box([.1, -.36 - yEnd, .12], [x, (yEnd - .36) / 2, -.13], 'woodDark', .012);
  const posts = [[x1, -1.3], [x1, yEnd + .05], [x0, yEnd + .05], [x0, -1.3]];
  for (const [x, y] of posts) {
    b.box([.12, .12, H + 1.2], [x, y, .6 - (H + .55) / 2 + .05], 'woodDark', .012);
    b.cylinder(.07, .03, [x, y, .62], 'endgrain');
  }
  b.limb([[x1, -.36, .5], [x1, -.84, .42], [x1, -1.3, .5], [x1, -1.75, .42], [x1, yEnd + .05, .5]], .016, .016, 'rope', '', '', 28);
  lantern(b, [x1, yEnd + .05, .64], 'lantern');
}

function boat(b) {
  const [x, y] = BOAT;
  const hull = new THREE.SphereGeometry(1, 32, 12, 0, Math.PI * 2, Math.PI / 2, Math.PI / 2);
  b.add(hull, 'greenPaint', [x, y, .14], [Math.PI / 2, 0, 0], [.66, .3, .3]); hull.dispose();
  b.add(new THREE.TorusGeometry(1, .07, 10, 48), 'plaster', [x, y, .15], [0, 0, 0], [.66, .3, .5]);
  b.slab(ellipse(x, y, .6, .25, 32), -.02, .04, 'woodLight', .01);
  for (const dx of [-.25, .22]) b.box([.11, .5, .035], [x + dx, y, .11], 'woodLight', .006);
  for (const s of [-1, 1]) {
    beam(b, [x - .5, y + s * .1, .14], [x + .35, y + s * .34, .2], .028, .028, 'woodLight');
    b.box([.22, .07, .012], [x - .52, y + s * .09, .14], 'woodLight', .004, [0, 0, s * .27]);
  }
  b.limb([[x + .66, y, .18], [x + 1.1, y + .2, .05], [JETTY[0] - .02, y + .15, H + .3]], .012, .012, 'rope', '', '', 18);
  for (const [bx, by, mat] of [[.55, -1.75, 'plaster'], [5.75, -1.55, 'terracotta'], [6.2, .2, 'plaster']]) {
    blob(b, [bx, by, .03], [.15, .15, .14], mat);
    b.cylinder(.152, .04, [bx, by, .03], mat === 'plaster' ? 'terracotta' : 'plaster');
    b.add(new THREE.TorusGeometry(.04, .01, 6, 16), 'iron', [bx, by, .19], [Math.PI / 2, 0, 0]);
  }
}

function pond(b, R) {
  // One sandy bank around the pond (a ring with a hole), a greenish bed, and the water on top.
  const bank = new THREE.Shape(ellipse(3.1, 1.2, 5.6, 3.8, 96).map(p => new THREE.Vector2(...p)));
  bank.holes.push(new THREE.Path(ellipse(3.1, 1.2, 5.3, 3.5, 96).map(p => new THREE.Vector2(...p))));
  b.add(new THREE.ExtrudeGeometry(bank, { depth: .6, bevelEnabled: true, bevelThickness: .06, bevelSize: .06, bevelSegments: 4, curveSegments: 96 }), 'sand', [0, 0, -.62]);
  b.slab(ellipse(3.1, 1.2, 5.32, 3.52, 96), -.62, -.42, 'sand', .02, '', '', '#B7C29C');
  b.slab(ellipse(3.1, 1.2, 5.31, 3.51, 96), -.42, -.03, 'water', .01, '', '', '#D6E8C8');
  for (let i = 0; i < 9; i++) { const a = R() * Math.PI * 2; b.rock([3.1 + Math.cos(a) * 4.6, 1.2 + Math.sin(a) * 3.05, -.4], [.2, .16, .14], i + 61, 'stone'); }
  // Stilts under the room and its cross braces.
  for (const x of [-.16, 1.6, 3.3, 5.0]) for (const y of [-.36, 1.75, 3.86]) {
    b.box([.16, .16, H + .42], [x, y, (H - .42) / 2], 'woodDark', .016);
    b.cylinder(.11, .04, [x, y, .02], 'woodDark');
  }
  for (const y of [-.36, 3.86]) for (const [a, c] of [[-.16, 1.6], [3.3, 5.0]]) beam(b, [a, y, -.3], [c, y, H - .1], .06, .06, 'woodDark');
  // Walkway from the room's right side down to the islet: two stringers, planks across, two posts.
  const from = [5.05, H - .02], to = [6.1, ISLE + .02], slope = Math.atan2(from[1] - to[1], to[0] - from[0]);
  for (const y of [1.8, 2.3]) {
    beam(b, [from[0], y, from[1] - .06], [to[0], y, to[1] - .06], .07, .09, 'woodDark');
    b.box([.1, .1, H + .42], [5.6, y, (H - .42) / 2 - .1], 'woodDark', .012);
  }
  for (let i = 0; i < 7; i++) {
    const t = (i + .5) / 7;
    b.box([.13, .56, .045], [from[0] + t * (to[0] - from[0]), 2.05, from[1] + t * (to[1] - from[1])], 'woodLight', .008, [0, slope, 0], '', '', .92 + R() * .1);
  }
}

function islet(b, R) {
  const [x, y] = ISLET;
  b.slab(ellipse(x, y, 1.4, 1.08, 48), -.42, ISLE - .04, 'sand', .05);
  b.slab(ellipse(x + .02, y + .04, 1.25, .94, 48), ISLE - .05, ISLE, 'grass', .03, '', '', '#A8B884');
  for (let i = 0; i < 5; i++) { const a = R() * Math.PI * 2; b.rock([x + Math.cos(a) * 1.3, y + Math.sin(a) * 1.0, ISLE - .08], [.14, .11, .09], i + 71, 'stone'); }
  fruitTree(b, R, TREE, ISLE);
  birdhousePole(b, [6.25, 3.0], ISLE, 1.35);
}

// Island-ground items (authored at z=-0.15) on the islet; the group is lifted to the islet top.
function isletGround(b, R) {
  bench(b, 6.75, 1.65, 'bench');
  campfire(b, 7.65, 1.85);
  mushrooms(b, 7.0, 3.1);
  plant(b, 6.3, 2.35, .8, R, true);
  fern(b, 8.0, 2.6, .9, R);
}

// Potted plants on the deck: pot authored below island ground so the group lift puts its base on the floor.
function pots(b, R) {
  for (const [x, y, s] of [[4.6, 3.4, 1.3], [4.4, .3, 1.1]]) pottedPlant(b, x, y, s, R);
}

export async function createBoathouse({ clay = false } = {}) {
  const materials = await createMaterials(clay), R = random(151116);
  const world = new Builder(materials), raised = new Builder(materials), post = new Builder(materials);
  const isle = new Builder(materials), potted = new Builder(materials);
  pond(world, R); boat(world); islet(world, R); cat(world, BOAT[0] - .25, BOAT[1], .13);
  room(raised, R); furniture(raised, R); shelf(raised, R); jetty(raised, R);
  mailbox(post); isletGround(isle, R); pots(potted, R);
  const root = world.finish(); root.name = 'Nalu boathouse';
  const lift = (builder, name, position) => { const g = builder.finish(); g.name = name; g.position.set(...position); root.add(g); };
  lift(raised, 'Boathouse room', [0, 0, H]);
  lift(post, 'Boathouse mailbox', [MAIL[0] - MAIL_FROM[0], MAIL[1] - MAIL_FROM[1], H + .15]);
  lift(isle, 'Boathouse islet', [0, 0, ISLE + .15]);
  lift(potted, 'Boathouse pots', [0, 0, H + .5]);
  const marker = new THREE.Object3D(); marker.name = 'Boathouse wall lantern';
  marker.position.set(4.92, 3.58, 1.68 + H); marker.userData.room_night_light = { color: '#FFD49A', power: .6, distance: 2.4 };
  root.add(marker);
  root.userData.sourceObjects = world.count + raised.count + post.count + isle.count + potted.count;
  return { root, materials, growthAnchors: { fruit: [TREE[0], TREE[1] - .6, 2.4] } };
}

// Layout data the live room reads from boathouse-poses.json (world coordinates, z up).
export const BOATHOUSE_LAYOUT = {
  framing: { target: [3.2, .9, 1.2], height: 9.6 },
  seats: [[1.0, 2.5, H], [3.6, 2.5, H]],
  lamps: [[2.3, 1.2, 1.5 + H, 2.2], [1, 2.2, 1.4 + H, .4], [3.6, 2.2, 1.4 + H, .4], [JETTY[1], JETTY[2] + .05, .9 + H, .6]],
  anchors: { doc: [2.3, 1.2, .99 + H], task: [2.3, 3.74, 1.35 + H], share: [.2, .62, 1.45 + H], whisper: [MAIL[0], MAIL[1], 1.3 + H] },
  board: [[1.55, 3.75, 1.66 + H], [3.05, 3.75, 1.66 + H], [1.55, 3.75, 1.04 + H]],
  growth: {
    lantern: [JETTY[1], JETTY[2] + .05, .85 + H], bench: [6.75, 1.65, .3 + ISLE], birdhouse: [6.25, 3.0, 1.4],
    swing: [TREE[0] + .5, TREE[1] - .95, .6], cat: [BOAT[0] - .25, BOAT[1], .35], fruit: [TREE[0], TREE[1] - .7, 2.3],
    campfire: [7.65, 1.85, .2 + ISLE], mushroom: [7.1, 3.14, .15 + ISLE],
  },
  views: {
    overview: { target: [3.2, .9, 1.2], height: 9.6, az: -26, el: 30 },
    poster: { target: [3.2, .9, 1.2], height: 9.6, az: -26, el: 32 },
    room: { target: [2.3, 1.9, H + .6], height: 4.2, az: -24, el: 34 },
    board: { target: [2.3, 3.7, H + 1.3], height: 2.0, az: -10, el: 16 },
    jetty: { target: [3.2, -1.6, .4], height: 2.8, az: -30, el: 30 },
    islet: { target: [ISLET[0], ISLET[1], 1.0], height: 3.4, az: -30, el: 28 },
  },
};
