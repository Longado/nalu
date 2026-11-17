import { leafGeometry } from './geometry.js';
import { beam, blob, plant } from './island.js';

// Garden pieces shared by the boathouse and the greenhouse. `g` is the height of the ground they stand on.

// Fruit tree with a low branch carrying the swing. Fruit and swing are growth items.
export function fruitTree(b, R, [tx, ty], g) {
  b.limb([[tx, ty, g - .1], [tx + .05, ty, g + .76], [tx - .03, ty + .02, g + 1.66], [tx + .02, ty + .04, g + 2.36]], .2, .08, 'bark', '', '', 30);
  for (let k = 0; k < 5; k++) {
    const a = k / 5 * Math.PI * 2 + .4, len = .38 + R() * .12;
    b.limb([[tx, ty, g + .25], [tx + Math.cos(a) * len * .6, ty + Math.sin(a) * len * .6, g], [tx + Math.cos(a) * len, ty + Math.sin(a) * len, g - .04]], .08, .02, 'bark', '', '', 12);
  }
  const crowns = [[-.45, .05, 2.31, .85, .75, .6], [.45, .1, 2.36, .85, .75, .6], [0, -.25, 2.71, .9, .8, .62], [.05, .25, 2.86, .7, .6, .5]];
  const leaf = leafGeometry(.28, .17, .025);
  for (const [cx, cy, cz, rx, ry, rz] of crowns) {
    for (let i = 0; i < 190; i++) {
      const az = R() * Math.PI * 2, nz = R() * 2 - 1, radius = .4 + Math.pow(R(), .35) * .62, rr = Math.sqrt(1 - nz * nz);
      const mat = nz > .25 && R() > .3 ? 'leafLight' : nz < -.25 ? 'leafDark' : 'leaf', s = .85 + R() * .4;
      b.add(leaf, mat, [tx + cx + Math.cos(az) * rr * rx * radius, ty + cy + Math.sin(az) * rr * ry * radius, g + cz + nz * rz * radius], [(R() - .5) * 1.2, (R() - .5) * .9, az + R() * .8], [s, s, s], '', '', .94 + R() * .1);
    }
  }
  leaf.dispose();
  for (let i = 0; i < 8; i++) {
    const c = crowns[i % 3], a = -1.6 + (i % 4) * .45 + i * .05;
    blob(b, [tx + c[0] + Math.cos(a) * c[3] * .85, ty + c[1] + Math.sin(a) * c[4] * .85, g + c[2] - .3], [.065, .064, .07], 'terracotta', 'grow:fruit', 'fruit');
  }
  const swing = 'swing', [sx, sy] = [tx + .5, ty - .95];
  b.limb([[tx, ty, g + 1.16], [sx, sy + .35, g + 1.66], [sx, sy - .3, g + 1.72]], .075, .035, 'bark', '', '', 16);
  for (const dy of [-.15, .15]) b.limb([[sx, sy + dy, g + 1.7], [sx, sy + dy, g + .41]], .009, .009, 'rope', 'grow:' + swing, swing, 10);
  b.box([.18, .4, .045], [sx, sy, g + .39], 'woodLight', .008, [0, 0, 0], 'grow:' + swing, swing);
  return { swing: [sx, sy, g + .46], fruit: [tx, ty - .7, g + 2.16] };
}

export function birdhousePole(b, [bx, by], g, bz) {
  const bird = 'birdhouse';
  b.box([.05, .05, bz - g], [bx, by, (bz + g) / 2 - .1], 'woodDark', .006, [0, 0, 0], 'grow:' + bird, bird);
  b.box([.22, .19, .22], [bx, by, bz], 'greenPaint', .012, [0, 0, .5], 'grow:' + bird, bird);
  for (const s of [-1, 1]) b.box([.15, .24, .032], [bx + s * .045 * Math.cos(.5), by + s * .045 * Math.sin(.5), bz + .143], 'roof', .006, [0, s * .48, .5], 'grow:' + bird, bird);
}

// The next three are authored on island ground (z=-0.15); put them in a group lifted to the real ground.
export function campfire(b, fx, fy) {
  const fire = 'campfire';
  for (let i = 0; i < 8; i++) { const a = i / 8 * Math.PI * 2; b.rock([fx + Math.cos(a) * .22, fy + Math.sin(a) * .2, -.105], [.07, .06, .065], i + 91, 'stone', fire); }
  for (const a of [-.6, .8]) beam(b, [fx - Math.cos(a) * .15, fy - Math.sin(a) * .15, -.1], [fx + Math.cos(a) * .15, fy + Math.sin(a) * .15, -.02], .06, .055, 'bark', 'grow:' + fire, fire);
  blob(b, [fx, fy, .05], [.06, .06, .12], 'lamp', 'grow:' + fire, fire);
}

export function mushrooms(b, mx, my) {
  for (let i = 0; i < 3; i++) {
    const x = mx + i * .1, y = my + i * .04, z = -.16;
    b.cylinder(.018, .1, [x, y, z], 'creamFabric', 'grow:mushroom', 'mushroom');
    b.revolve([[0, 0], [.055, 0], [.068, .01], [.055, .045], [.02, .063], [0, .065]], [x, y, z + .09], 'terracotta', 24, 'grow:mushroom', 'mushroom');
  }
}

// Terracotta pot 0.35 tall with a plant in it; lift the group by 0.5 above the floor it stands on.
export function pottedPlant(b, x, y, size, R) {
  b.revolve([[0, 0], [.16, 0], [.2, .3], [.22, .32], [.22, .35], [0, .35]], [x, y, -.5], 'terracotta', 28);
  plant(b, x, y, size, R);
}

// The shared task board (300:130 like the island's) hung just in front of a back wall at y≈3.8.
export function corkBoard(b) {
  b.box([1.6, .05, .72], [2.3, 3.785, 1.35], 'woodDark', .012, [0, 0, 0], 'task');
  b.box([1.5, .02, .62], [2.3, 3.76, 1.35], 'linen', .006, [0, 0, 0], 'task');
  for (const [dx, dz, mat] of [[-.45, .08, 'paper'], [-.1, -.1, 'paper'], [.28, .1, 'flowerCream'], [.55, -.12, 'paper']]) {
    b.box([.2, .008, .24], [2.3 + dx, 3.745, 1.35 + dz], mat, .002, [0, .08 * dx, 0], 'task');
    blob(b, [2.3 + dx, 3.738, 1.35 + dz + .1], [.016, .01, .016], 'terracotta', 'task');
  }
}
