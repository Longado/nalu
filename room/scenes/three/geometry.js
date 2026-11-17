import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { mergeGeometries, mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';

export function random(seed = 29) {
  return () => {
    seed |= 0; seed = seed + 0x6D2B79F5 | 0;
    let t = Math.imul(seed ^ seed >>> 15, 1 | seed);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}

const hash = (x, y, seed = 0) => {
  const v = Math.sin(x * 127.1 + y * 311.7 + seed * 53.17) * 43758.5453;
  return v - Math.floor(v);
};
export function noise(x, y, seed = 0) {
  const ix = Math.floor(x), iy = Math.floor(y);
  let u = x - ix, v = y - iy;
  u = u * u * (3 - 2 * u); v = v * v * (3 - 2 * v);
  return THREE.MathUtils.lerp(
    THREE.MathUtils.lerp(hash(ix, iy, seed), hash(ix + 1, iy, seed), u),
    THREE.MathUtils.lerp(hash(ix, iy + 1, seed), hash(ix + 1, iy + 1, seed), u), v);
}
export function fbm(x, y, seed = 0) {
  return noise(x, y, seed) * .55 + noise(x * 2.03, y * 2.03, seed + 4) * .28
    + noise(x * 4.17, y * 4.17, seed + 9) * .12 + noise(x * 8.19, y * 8.19, seed + 13) * .05;
}
export const V = p => new THREE.Vector3(...p);

export function smoothNormals(geometry) {
  geometry.computeVertexNormals();
  const p = geometry.attributes.position, n = geometry.attributes.normal, totals = new Map();
  const key = i => [p.getX(i), p.getY(i), p.getZ(i)].map(v => Math.round(v * 1e5)).join(',');
  for (let i = 0; i < p.count; i++) {
    const k = key(i), v = totals.get(k) ?? new THREE.Vector3();
    v.add(new THREE.Vector3().fromBufferAttribute(n, i)); totals.set(k, v);
  }
  for (let i = 0; i < p.count; i++) {
    const v = totals.get(key(i)).normalize(); n.setXYZ(i, v.x, v.y, v.z);
  }
  return geometry;
}

export function limbGeometry(points, base, tip, segments = 20, radial = 10) {
  const curve = new THREE.CatmullRomCurve3(points.map(V));
  const frames = curve.computeFrenetFrames(segments, false), length = curve.getLength();
  const positions = [], normals = [], uv = [], indices = [];
  for (let i = 0; i <= segments; i++) {
    const t = i / segments, center = curve.getPoint(t);
    const radius = THREE.MathUtils.lerp(base, tip, t);
    for (let j = 0; j <= radial; j++) {
      const a = j / radial * Math.PI * 2;
      const normal = frames.normals[i].clone().multiplyScalar(Math.cos(a)).addScaledVector(frames.binormals[i], Math.sin(a));
      const ridged = radius * (1 + .045 * Math.sin(a * 5 + t * 9));
      positions.push(...center.clone().addScaledVector(normal, ridged)); normals.push(...normal);
      uv.push(j / radial * Math.PI * 2 * base * .65, t * length * .45);
      if (i < segments && j < radial) {
        const k = i * (radial + 1) + j, l = k + radial + 1;
        indices.push(k, k + 1, l, k + 1, l + 1, l);
      }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); g.setIndex(indices);
  return g;
}

export function leafGeometry(length = .22, width = .10, curl = .025) {
  const pos = [], uv = [], indices = [], rows = 6, cols = 4;
  for (let i = 0; i <= rows; i++) {
    const t = i / rows, breadth = Math.pow(Math.sin(Math.PI * t), .72) * width * .5;
    for (let j = 0; j <= cols; j++) {
      const s = j / cols * 2 - 1;
      pos.push((t - .5) * length, s * breadth, curl * (1 - s * s) * Math.sin(Math.PI * t) + t * t * curl * .7);
      uv.push(t, j / cols);
      if (i < rows && j < cols) {
        const k = i * (cols + 1) + j;
        indices.push(k, k + 1, k + cols + 1, k + 1, k + cols + 2, k + cols + 1);
      }
    }
  }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); g.setIndex(indices); g.computeVertexNormals();
  return g;
}

// Materials and semantic actions are batch boundaries, so detailed joinery stays cheap to draw.
export class Builder {
  constructor(materials) { this.materials = materials; this.clay = materials.wood === materials.plaster; this.batches = new Map(); this.count = 0; }
  add(geometry, material, position = [0, 0, 0], rotation = [0, 0, 0], scale = [1, 1, 1], action = '', growth = '', tint = 1) {
    const g = geometry.index ? geometry.toNonIndexed() : geometry.clone();
    if (!g.attributes.normal) g.computeVertexNormals();
    if (!g.attributes.uv) g.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(g.attributes.position.count * 2), 2));
    const color = new THREE.Color(typeof tint === 'number' ? '#ffffff' : tint);
    if (typeof tint === 'number') color.multiplyScalar(tint);
    const colors = new Float32Array(g.attributes.position.count * 3), old = this.clay ? null : g.attributes.color;
    for (let i = 0; i < g.attributes.position.count; i++) {
      colors[i * 3] = color.r * (old ? old.getX(i) : 1);
      colors[i * 3 + 1] = color.g * (old ? old.getY(i) : 1);
      colors[i * 3 + 2] = color.b * (old ? old.getZ(i) : 1);
    }
    g.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    for (const name of Object.keys(g.attributes)) if (!['position', 'normal', 'uv', 'color'].includes(name)) g.deleteAttribute(name);
    const matrix = new THREE.Matrix4().compose(V(position), new THREE.Quaternion().setFromEuler(new THREE.Euler(...rotation)), V(scale));
    g.applyMatrix4(matrix);
    const mat = typeof material === 'string' ? this.materials[material] : material;
    const key = mat.uuid + ':' + action + ':' + growth;
    const batch = this.batches.get(key) ?? { geometries: [], material: mat, action, growth };
    batch.geometries.push(g); this.batches.set(key, batch); this.count++;
  }
  box(size, at, mat = 'wood', bevel = .02, rotation = [0, 0, 0], action = '', growth = '', tint = 1) {
    const g = new RoundedBoxGeometry(...size, 2, Math.min(bevel, Math.min(...size) * .40));
    const p = g.attributes.position, n = g.attributes.normal, uv = g.attributes.uv;
    const grain = size.indexOf(Math.max(...size));
    for (let i = 0; i < p.count; i++) {
      const face = [Math.abs(n.getX(i)), Math.abs(n.getY(i)), Math.abs(n.getZ(i))].indexOf(Math.max(Math.abs(n.getX(i)), Math.abs(n.getY(i)), Math.abs(n.getZ(i))));
      const axes = [0, 1, 2].filter(a => a !== face);
      if (axes[1] === grain) axes.reverse();
      uv.setXY(i, p.getComponent(i, axes[0]) * 1.2, p.getComponent(i, axes[1]) * 1.2);
    }
    this.add(g, mat, at, rotation, [1, 1, 1], action, growth, tint); g.dispose();
  }
  slab(points, bottom, top, mat = 'stone', bevel = .02, action = '', growth = '', tint = 1) {
    const shape = new THREE.Shape(points.map(p => new THREE.Vector2(...p)));
    const b = Math.min(bevel, (top - bottom) * .3);
    const g = new THREE.ExtrudeGeometry(shape, {depth: top - bottom - b * 2, bevelEnabled: b > 0, bevelSize: b, bevelThickness: b, bevelSegments: 3, steps: 1, curveSegments: 24});
    this.add(g, mat, [0, 0, bottom + b], [0, 0, 0], [1, 1, 1], action, growth, tint); g.dispose();
  }
  revolve(profile, at, mat = 'wood', segments = 40, action = '', growth = '', tint = 1) {
    const g = new THREE.LatheGeometry(profile.map(p => new THREE.Vector2(...p)), segments);
    const p=g.attributes.position,n=g.attributes.normal,uv=g.attributes.uv;
    for(let i=0;i<p.count;i++)if(Math.abs(n.getY(i))>.85)uv.setXY(i,p.getX(i)*1.2,p.getZ(i)*1.2);
    this.add(g, mat, at, [Math.PI / 2, 0, 0], [1, 1, 1], action, growth, tint); g.dispose();
  }
  cylinder(r, h, at, mat = 'wood', action = '', growth = '', tint = 1) {
    const b = Math.min(.016, r * .12, h * .2);
    this.revolve([[0, 0], [r - b, 0], [r, b], [r, h - b], [r - b, h], [0, h]], at, mat, 40, action, growth, tint);
  }
  limb(points, r0, r1, mat = 'bark', action = '', growth = '', segments = 20) {
    const g = limbGeometry(points, r0, r1, segments);
    this.add(g, mat, [0, 0, 0], [0, 0, 0], [1, 1, 1], action, growth); g.dispose();
  }
  rock(at, size, seed, mat = 'stone', growth = '') {
    const g = new THREE.IcosahedronGeometry(1, 2), p = g.attributes.position;
    for (let i = 0; i < p.count; i++) {
      const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
      const d = .82 + fbm(x * 2.8 + seed, y * 2.8 + z * 1.7, seed) * .34;
      p.setXYZ(i, x * d, y * d, z * d);
    }
    smoothNormals(g);
    this.add(g, mat, at, [seed * .17, .1, seed * .73], size, growth ? 'grow:' + growth : '', growth, .88 + hash(seed, 4) * .2); g.dispose();
  }
  finish() {
    const root = new THREE.Group(); root.name = 'Nalu hand-built island';
    for (const batch of this.batches.values()) {
      const merged = mergeGeometries(batch.geometries, false), indexed=mergeVertices(merged,1e-5);
      const old=indexed.attributes.color,colors=new Uint8Array(old.count*3);
      for(let i=0;i<old.count;i++)for(let j=0;j<3;j++)colors[i*3+j]=Math.round(THREE.MathUtils.clamp(old.getComponent(i,j),0,1)*255);
      indexed.setAttribute('color',new THREE.BufferAttribute(colors,3,true));merged.dispose();
      const mesh = new THREE.Mesh(indexed, batch.material);
      mesh.name = 'island-' + (batch.action || batch.material.name);
      mesh.castShadow = true; mesh.receiveShadow = true;
      if (batch.action) mesh.userData.room_action = batch.action;
      if (batch.growth) mesh.userData.room_growth = batch.growth;
      root.add(mesh); batch.geometries.forEach(g => g.dispose());
    }
    root.userData.authoring = 'Three.js modeled, textured and lit';
    return root;
  }
}
