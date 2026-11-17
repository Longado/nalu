// 西面：沿山坡排开的彩色小屋、松树、电线杆和下垂的电线、自动贩卖机、沙滩上的零碎
(function () {
  'use strict';
  const HB = window.HB, G = HB.geo;
  const V3 = (x, y, z) => new THREE.Vector3(x, y, z);

  // 几种预先做好的团块（树冠、灌木、石头），到处复用
  let BLOBS = null, ROCKS = null;
  HB.blob = (R) => { if (!BLOBS) { BLOBS = []; for (let i = 0; i < 7; i++) BLOBS.push(G.rock(60 + i * 2.7, 2, { amp: 0.34, freq: 1.9, shade: true, uv: 2.2 })); } return R.pick(BLOBS); };
  HB.rockGeo = (R) => { if (!ROCKS) { ROCKS = []; for (let i = 0; i < 10; i++) ROCKS.push(G.rock(120 + i * 3.1, 2, { amp: 0.42, freq: 1.2 + (i % 3) * 0.25, uv: 2.6 })); } return R.pick(ROCKS); };

  // 窗：框、玻璃（亮着或暗着）、窗棂、窗台、百叶、花箱。局部坐标：墙面在 x=0，朝 +x
  function win(k, wd, ht, lit, o, R) {
    const B = HB.B, wh = HB.col('#f2efe6'), r = o.far ? 0 : 0.012;
    k.box(B.paint, 0.07, ht + 0.14, wd + 0.14, 0, 0, 0, wh, { r: r, grain: 'none' });
    k.box(lit ? B.lit : B.glass, 0.04, ht, wd, 0.03, 0, 0, lit ? null : HB.col('#1b2832'), { r: 0 });
    k.box(B.paint, 0.03, ht, 0.035, 0.05, 0, 0, wh, { r: 0 });
    k.box(B.paint, 0.03, 0.035, wd, 0.05, ht * 0.12, 0, wh, { r: 0 });
    k.box(B.paint, 0.15, 0.05, wd + 0.24, 0.05, -ht / 2 - 0.09, 0, wh, { r: r });
    if (o.shutter) for (const s of [-1, 1])
      k.box(B.paint, 0.035, ht + 0.04, wd * 0.42, 0.03, 0, s * (wd / 2 + wd * 0.21 + 0.09), o.shutter, { r: r, grain: 'none' });
    if (o.flowers) {
      k.box(B.wood, 0.2, 0.15, wd + 0.1, 0.15, -ht / 2 - 0.2, 0, HB.tint(0.8, 0.6), { r: 0.012 });
      for (let i = 0; i < 4; i++) {
        const z = (i / 3 - 0.5) * wd * 0.9;
        k.geo(B.foliage, HB.blob(R), 0.16, -ht / 2 - 0.08, z, HB.col('#5d8a45'), { s: [0.1, 0.09, 0.13], ry: R() * 6 });
        k.geo(B.plain, G.sphere(0.035, 6, 5), 0.2 + R.range(-0.03, 0.03), -ht / 2 - 0.01, z + R.range(-0.05, 0.05), HB.col(R.pick(['#e2637a', '#f0c23a', '#f2efe6', '#d9482f'])));
      }
    }
  }

  // 小屋。局部坐标：正面朝 +x，屋脊沿 z
  HB.cottage = function (K, o, R) {
    const B = HB.B, C = HB.col;
    const w = o.w, l = o.l, h = o.h, pitch = o.pitch || 0.6, ov = 0.38;
    const cs = Math.cos(o.ry), sn = Math.sin(o.ry);
    const world = (lx, lz) => [o.x + lx * cs + lz * sn, o.z - lx * sn + lz * cs];
    let hi = -1e9, lo = 1e9;
    for (const c of [[w / 2, l / 2], [w / 2, -l / 2], [-w / 2, l / 2], [-w / 2, -l / 2]]) {
      const p = world(c[0], c[1]), hh = HB.terrainH(p[0], p[1]); hi = Math.max(hi, hh); lo = Math.min(lo, hh);
    }
    const floor = o.y !== undefined ? o.y : hi - 0.2;
    const k = K.sub(o.x, floor, o.z, o.ry);
    const wallB = o.style === 'plaster' ? B.plaster : B.paint;
    const wall = C(o.wall), roofC = C(o.roof), wh = C('#f2efe6'), far = !!o.far;
    const base = 0.15, fd = Math.max(floor - lo, 0) + 0.9;
    // 石基
    k.box(B.concrete, w + 0.3, fd + base, l + 0.3, 0, base - (fd + base) / 2, 0, C('#cdc2ae').multiplyScalar(R.range(0.85, 1.05)), { r: 0.04, grain: 'none' });
    // 墙、山墙
    k.box(wallB, w, h, l, 0, base + h / 2, 0, wall, { r: 0.035, grain: 'none' });
    const gh = (w / 2) * Math.tan(pitch), top = base + h;
    for (const s of [-1, 1]) k.geo(wallB, G.gable(w - 0.02, gh), 0, top - 0.01, s * (l / 2 - 0.035), wall);
    // 屋面两坡、屋脊、封檐板
    const run = w / 2 + ov, sl = run / Math.cos(pitch);
    for (const s of [-1, 1])
      k.geo(B.roof, G.rbox(sl, 0.13, l + ov * 2, 0.03, { grain: 'z' }), s * run / 2, top + gh - run * Math.tan(pitch) / 2 + 0.075, 0,
        roofC.clone().multiplyScalar(R.range(0.92, 1.05)), { rz: -s * pitch });
    k.box(B.roof, 0.24, 0.13, l + ov * 2 + 0.04, 0, top + gh + 0.1, 0, roofC.clone().multiplyScalar(0.8), { r: 0.04, grain: 'z' });
    const ey = top + gh - run * Math.tan(pitch);
    for (const z of [-1, 1]) for (const s of [-1, 1])
      k.beam(B.paint, [s * run, ey - 0.02, z * (l / 2 + ov - 0.02)], [0, top + gh - 0.02, z * (l / 2 + ov - 0.02)], 0.035, 0.17, wh, { r: far ? 0 : 0.01 });
    for (const s of [-1, 1]) k.box(B.paint, 0.035, 0.15, l + ov * 2, s * (run - 0.01), ey - 0.03, 0, wh, { r: far ? 0 : 0.01 });

    // 正面：门和窗
    const dz = (o.doorAt !== undefined ? o.doorAt : R.range(-0.25, 0.25)) * l;
    const doorC = C(o.door || '#3f6f6a');
    k.box(B.paint, 0.08, 2.12, 1.06, w / 2, base + 1.06, dz, wh, { r: far ? 0 : 0.012, grain: 'none' });
    k.box(B.paint, 0.06, 1.96, 0.88, w / 2 + 0.03, base + 1.0, dz, doorC, { r: far ? 0 : 0.012, grain: 'y' });
    k.box(B.glass, 0.02, 0.42, 0.42, w / 2 + 0.065, base + 1.45, dz, C('#1b2832'), { r: 0 });
    k.geo(B.iron, G.sphere(0.035, 6, 5), w / 2 + 0.09, base + 1.0, dz + 0.32, C('#c9a85a'));
    if (!far && R() < 0.7) {   // 门上小雨棚
      k.geo(B.roof, G.rbox(0.9, 0.06, 1.6, 0.02, { grain: 'z' }), w / 2 + 0.4, base + 2.4, dz, roofC, { rz: -0.32 });
      for (const s of [-1, 1]) k.beam(B.wood, [w / 2, base + 2.05, dz + s * 0.7], [w / 2 + 0.7, base + 2.3, dz + s * 0.7], 0.04, 0.05, HB.tint(0.8, 0.5));
    }
    // 门前台阶，一直下到地面
    const dp = world(w / 2 + 0.6, dz), drop = floor + base - HB.terrainH(dp[0], dp[1]);
    const ns = HB.clamp(Math.ceil(drop / 0.19), 1, 9);
    for (let i = 0; i < ns; i++)
      k.box(B.concrete, 0.34, 0.2, 1.5, w / 2 + 0.17 + i * 0.3, base - 0.1 - i * 0.19, dz, C('#c4bfb2').multiplyScalar(R.range(0.9, 1.03)), { r: far ? 0 : 0.02, grain: 'none' });
    // 门口盆栽
    if (!far) for (const s of [-1, 1]) if (R() < 0.75) {
      k.cyl(B.plain, 0.15, 0.11, 0.24, w / 2 + 0.24, base, dz + s * 0.86, C('#b0613f'), { seg: 9 });
      k.geo(B.foliage, HB.blob(R), w / 2 + 0.24, base + 0.4, dz + s * 0.86, C(R.pick(['#5d8a45', '#4f7a4a', '#7f9a4a'])), { s: [0.22, 0.24, 0.22], ry: R() * 6 });
    }
    const wopt = () => ({ far: far, shutter: o.shutter ? C(o.shutter) : null, flowers: !far && R() < 0.4 });
    const rows = o.two ? [1.35, 4.0] : [1.38];
    const lit = (p) => R() < (o.lit === undefined ? 0.35 : o.lit) * p * HB.P.litP;
    rows.forEach((yc, ri) => {
      const n = Math.max(2, Math.round(l / 2.6));
      for (let i = 0; i < n; i++) {
        const z = (i + 0.5) / n * l - l / 2;
        if (ri === 0 && Math.abs(z - dz) < 1.25) continue;
        win(k.sub(w / 2, base + yc, z, 0), 0.9, 1.05, lit(1), wopt(), R);
      }
      // 两侧山墙各一扇
      win(k.sub(R.range(-0.5, 0.5), base + yc, l / 2, -Math.PI / 2), 0.85, 1.0, lit(0.8), wopt(), R);
      win(k.sub(R.range(-0.5, 0.5), base + yc, -l / 2, Math.PI / 2), 0.85, 1.0, lit(0.8), wopt(), R);
    });
    // 阁楼小圆窗
    if (gh > 1.5) for (const s of [-1, 1])
      k.geo(B.glass, G.cyl(0.24, 0.24, 0.05, 12, 0.005), 0, top + gh * 0.42, s * (l / 2 - 0.01), C('#1b2832'), { rx: s * Math.PI / 2 });
    // 烟囱
    if (o.chimney) {
      const cx = -w * 0.14, cz = l * (o.chimAt || 0.24), cy = top + gh - Math.abs(cx) * Math.tan(pitch);
      k.box(B.plaster, 0.56, 1.35, 0.56, cx, cy + 0.35, cz, C('#a8624a'), { r: 0.03, grain: 'none' });
      k.box(B.concrete, 0.68, 0.1, 0.68, cx, cy + 1.07, cz, C('#b9b4a8'), { r: 0.02, grain: 'none' });
      k.cyl(B.plain, 0.1, 0.11, 0.25, cx, cy + 1.1, cz, C('#6a4a3c'), { seg: 8 });
      if (o.smoke) HB.smoke.push(V3(cx, cy + 1.4, cz).applyMatrix4(k.p));
    }
    return { floor: floor + base, ridge: V3(0, top + gh + 0.1, -l / 2 - ov).applyMatrix4(k.p) };
  };

  // 黑松：弯的树干、几根横枝、一朵一朵扁平的针叶团
  HB.pine = function (K, x, z, H, R, lean) {
    const B = HB.B, y = HB.terrainH(x, z) - 0.25, bark = HB.col('#7a5644').multiplyScalar(R.range(0.8, 1.05));
    const la = lean === undefined ? R() * 6.28 : lean, lx = Math.cos(la), lz = Math.sin(la), lk = H * R.range(0.12, 0.28);
    const pts = [V3(x, y, z), V3(x + lx * lk * 0.15, y + H * 0.3, z + lz * lk * 0.15), V3(x + lx * lk * 0.7, y + H * 0.66, z + lz * lk * 0.7), V3(x + lx * lk * 1.1, y + H, z + lz * lk * 1.1)];
    const curve = new THREE.CatmullRomCurve3(pts);
    K.limb(B.wood, pts, 0.11 + H * 0.016, 0.045, 7, bark, { seg: 10 });
    const greens = ['#3c6040', '#4a7446', '#35553a', '#557d48'];
    const pad = (p, s) => K.geo(B.foliage, HB.blob(R), p.x, p.y, p.z, HB.col(R.pick(greens)).multiplyScalar(R.range(0.85, 1.12)),
      { s: [s * R.range(0.9, 1.2), s * R.range(0.42, 0.58), s * R.range(0.9, 1.2)], ry: R() * 6, rz: R.range(-0.12, 0.12) });
    const nb = 5 + Math.floor(H * 0.35);
    for (let i = 0; i < nb; i++) {
      const t = 0.42 + 0.55 * (i / (nb - 1)), s = curve.getPoint(t);
      const a = la + (i * 2.4) + R.range(-0.5, 0.5), len = (1.15 - t) * H * 0.42 + 0.5;
      const e = V3(s.x + Math.cos(a) * len, s.y + len * R.range(0.05, 0.3), s.z + Math.sin(a) * len);
      const m = V3((s.x + e.x) / 2, (s.y + e.y) / 2 - len * 0.06, (s.z + e.z) / 2);
      K.limb(B.wood, [s, m, e], 0.05, 0.022, 5, bark, { seg: 5 });
      pad(V3(e.x, e.y + 0.18, e.z), len * 0.62);
      if (len > 1.5) pad(V3(m.x, m.y + 0.2, m.z), len * 0.42);
    }
    const tp = curve.getPoint(1);
    pad(V3(tp.x, tp.y + 0.15, tp.z), H * 0.2); pad(V3(tp.x + lx * 0.5, tp.y - 0.3, tp.z + lz * 0.5), H * 0.16);
  };

  HB.buildVillage = function (scene) {
    const B = HB.B, K = HB.kit(), R = HB.rng(404), C = HB.col, D = HB.DECK;
    const walls = ['#ecdfc4', '#e9b9a3', '#a9cbc9', '#f0d58c', '#c9d6a6', '#e6a3a0', '#b6c7e2', '#f3f0e6', '#dc9d6e', '#bfd9d0'];
    const roofs = ['#c06047', '#8a5544', '#5f7186', '#9c4340', '#5b6b63', '#4a525c', '#b8674a'];
    const doors = ['#3f6f6a', '#8a3b34', '#2f4f7a', '#e0b23f', '#5a4636', '#f2efe6'];
    const shut = ['#3f6f6a', '#8a3b34', '#2f4f7a', '#f2efe6', '#5d7a4a'];
    const rowsDef = [
      { x: -35.6, zs: [-27.5, -17.5, -8, 2, 11.5, 21, 31, 41], far: false },
      { x: -47.5, zs: [-23, -12, -1, 10, 21.5, 33.5], far: true },
      { x: -60.5, zs: [-15, -2.5, 12, 26.5], far: true }
    ];
    const houses = [];
    let wi = 0;
    rowsDef.forEach((row, ri) => row.zs.forEach((z, zi) => {
      const two = R() < (ri === 0 ? 0.25 : 0.4), gableFront = R() < 0.22;
      const o = {
        x: row.x + R.range(-1.4, 1.4), z: z + R.range(-0.8, 0.8), ry: (gableFront ? Math.PI / 2 : 0) + R.range(-0.14, 0.14),
        w: R.range(5.0, 6.4), l: R.range(6.0, 8.2), h: two ? R.range(4.9, 5.4) : R.range(2.7, 3.2), pitch: R.range(0.5, 0.72),
        wall: walls[(wi++ * 3 + ri) % walls.length], roof: R.pick(roofs), door: R.pick(doors), shutter: R() < 0.55 ? R.pick(shut) : null,
        style: R() < 0.45 ? 'plaster' : 'paint', two: two, far: row.far, chimney: R() < 0.6, lit: 0.33
      };
      o.smoke = o.chimney && (zi % 3 === 1);
      if (gableFront) { const t = o.w; o.w = Math.min(o.l, 6.0); o.l = t + 1.5; o.doorAt = 0.3; }
      houses.push(Object.assign(HB.cottage(K, o, R), o));
    }));
    // 南岸的几户，朝着海湾
    [[-36, 61, 0.9, '#f0d58c'], [-51, 68, 0.6, '#a9cbc9'], [-24, 69, 1.2, '#e9b9a3'], [-66, 62, 0.4, '#f3f0e6']].forEach((d) =>
      HB.cottage(K, { x: d[0], z: d[1], ry: d[2], w: 5.6, l: 7.4, h: 3.0, pitch: 0.62, wall: d[3], roof: R.pick(roofs), door: R.pick(doors), style: 'paint', far: true, chimney: true, lit: 0.4 }, R));

    // ---- 路边石砌挡土墙 ----
    for (let z = -31; z < 47;) {
      const len = R.range(1.4, 2.2), ht = HB.clamp(HB.terrainH(-33.6, z + len / 2) - 0.2, 1.3, 3.2);
      K.box(B.rock, 0.7, ht + 0.6, len - 0.03, -32.2 + R.range(-0.04, 0.04), ht / 2 - 0.1, z + len / 2, C('#a59c8e').multiplyScalar(R.range(0.8, 1.08)), { r: 0.05, grain: 'none' });
      z += len;
    }

    // ---- 电线杆和电线 ----
    const poleZ = [-33, -19.5, -6, 7.5, 21, 34.5, 47], px = -30.9, tops = [];
    const wireC = C('#1c1c1f'), poleC = HB.tint(0.5, 0.3);
    poleZ.forEach((z, i) => {
      const y = HB.terrainH(px, z) - 0.3, H = 8.0 + R.range(-0.3, 0.3), lx = R.range(-0.02, 0.02), lz2 = R.range(-0.02, 0.02);
      K.cyl(B.wood, 0.085, 0.125, H, px, y, z, poleC, { seg: 9, rx: lz2, rz: lx });
      const ty = y + H;
      K.box(B.wood, 1.7, 0.1, 0.1, px, ty - 0.35, z, poleC, { r: 0.015 });
      K.box(B.wood, 1.1, 0.09, 0.09, px, ty - 1.1, z, poleC, { r: 0.015 });
      for (const ox of [-0.72, 0, 0.72]) K.cyl(B.plain, 0.03, 0.045, 0.12, px + ox, ty - 0.3, z, C('#e8e6de'), { seg: 6 });
      for (const ox of [-0.45, 0.45]) K.cyl(B.plain, 0.03, 0.045, 0.12, px + ox, ty - 1.05, z, C('#e8e6de'), { seg: 6 });
      if (i % 3 === 1) {   // 变压器
        K.cyl(B.metal, 0.26, 0.26, 0.72, px + 0.42, ty - 2.3, z, C('#8f989c'), { seg: 12 });
        K.box(B.metal, 0.5, 0.06, 0.06, px + 0.2, ty - 1.75, z, C('#55595c'), { r: 0.01 });
      }
      if (i % 2 === 0) {   // 路灯臂
        K.limb(B.metal, [V3(px, ty - 2.0, z), V3(px + 0.5, ty - 1.75, z), V3(px + 1.3, ty - 1.85, z)], 0.025, 0.02, 5, C('#5a6266'));
        K.geo(B.metal, G.sphere(1, 8, 6), px + 1.35, ty - 1.86, z, C('#5a6266'), { s: [0.22, 0.07, 0.13] });
        K.geo(B.lamp, G.sphere(1, 8, 6), px + 1.35, ty - 1.9, z, null, { s: [0.15, 0.04, 0.09] });
      }
      tops.push([px, ty, z]);
    });
    for (let i = 0; i < tops.length - 1; i++) {
      const a = tops[i], b = tops[i + 1];
      for (const ox of [-0.72, 0, 0.72]) K.limb(B.plain, G.sag(V3(a[0] + ox, a[1] - 0.17, a[2]), V3(b[0] + ox, b[1] - 0.17, b[2]), R.range(0.5, 0.85), 10), 0.02, 0.02, 4, wireC);
      for (const ox of [-0.45, 0.45]) K.limb(B.plain, G.sag(V3(a[0] + ox, a[1] - 0.92, a[2]), V3(b[0] + ox, b[1] - 0.92, b[2]), R.range(0.7, 1.0), 10), 0.022, 0.022, 4, wireC);
    }
    // 入户线：就近拉到第一排房子的山墙尖
    houses.slice(0, 8).forEach((h) => {
      let best = tops[0]; for (const t of tops) if (Math.abs(t[2] - h.z) < Math.abs(best[2] - h.z)) best = t;
      K.limb(B.plain, G.sag(V3(best[0], best[1] - 1.0, best[2]), V3(h.ridge.x, h.ridge.y - 0.5, h.ridge.z), 0.45, 8), 0.016, 0.016, 4, wireC);
    });

    // ---- 自动贩卖机（码头上，栈桥根部北侧，正面朝海）----
    (function () {
      const k = K.sub(-17.6, D, -4.3, 0.18);
      k.box(B.metal, 0.78, 1.84, 1.02, 0, 0.94, 0, C('#e6e3d9'), { r: 0.035, grain: 'none', tide: D + 0.3 });
      k.box(B.metal, 0.82, 0.06, 1.06, 0, 1.88, 0, C('#b9433a'), { r: 0.02, grain: 'none' });
      k.box(B.plain, 0.8, 0.05, 1.04, 0, 0.025, 0, C('#3a3d40'), { r: 0.01 });
      const front = new THREE.Mesh(new THREE.PlaneGeometry(0.98, 1.8), new THREE.MeshStandardMaterial({
        map: HB.tex.vend, emissiveMap: HB.tex.vendGlow, emissive: 0xffffff, emissiveIntensity: 0.85 * Math.max(HB.P.lamp, 0.4), roughness: 0.35
      }));
      front.position.set(0.395, 0.95, 0); front.rotation.y = Math.PI / 2;
      const g = new THREE.Group(); g.applyMatrix4(k.p); g.add(front); scene.add(g);
      // 旁边的回收桶
      k.box(B.plain, 0.4, 0.82, 0.42, 0.05, 0.41, 0.85, C('#7fa6bf'), { r: 0.04 });
      for (const y of [0.6]) for (const z of [0.76, 0.94]) k.geo(B.plain, G.cyl(0.055, 0.055, 0.02, 10, 0.002), 0.25, y, z, C('#1d2226'), { rz: -Math.PI / 2 });
      const pl = new THREE.PointLight(C('#cfe9df'), 1.1 * HB.P.lamp, 7, 2);
      pl.position.copy(V3(1.1, 1.25, 0).applyMatrix4(k.p)); HB.lights.push(pl);
      // 一张长椅
      const b = K.sub(-17.9, D, -7.4, 0.1), wc = () => HB.tint(R.range(0.8, 1.0), 0.5);
      for (let i = 0; i < 4; i++) b.box(B.wood, 0.1, 0.035, 1.6, -0.18 + i * 0.12, 0.45, 0, wc(), { r: 0.01, grain: 'z' });
      for (let i = 0; i < 3; i++) b.box(B.wood, 0.03, 0.1, 1.6, -0.27 - i * 0.02, 0.6 + i * 0.13, 0, wc(), { r: 0.01, grain: 'z' });
      for (const z of [-0.65, 0.65]) {
        b.box(B.metal, 0.5, 0.05, 0.05, -0.05, 0.41, z, C('#3f5c55'), { r: 0.01 });
        b.box(B.metal, 0.05, 0.42, 0.05, 0.15, 0.2, z, C('#3f5c55'), { r: 0.01 });
        b.beam(B.metal, [-0.22, 0, z], [-0.33, 0.95, z], 0.05, 0.05, C('#3f5c55'));
      }
    })();

    // ---- 松树 ----
    [[-25.5, -14.5, 6.5], [-28.0, -22.5, 7.5], [-24.2, -29.0, 5.6], [-33.0, -34.5, 7.0], [-27.6, 48.5, 6.4], [-40.5, -3.5, 6.0], [-41.5, 16.5, 6.6],
      [-53.5, 5.0, 7.2], [-41.0, 37.0, 6.2], [-54.0, -18.0, 6.8], [-66, 4, 7.5], [-34.5, 51.5, 7.0], [-20.5, 54.5, 5.8]]
      .forEach((p) => HB.pine(K, p[0], p[1], p[2], R, R.range(2.5, 3.8)));   // 被海风吹得朝内陆歪
    // 灌木
    for (let i = 0; i < 90; i++) {
      const x = R.range(-68, -24), z = R.range(-34, 54), h = HB.terrainH(x, z);
      if (h < 1.3 || (x > -31.8 && x < -26.5) || (x > -30 && z > -11.5 && z < 46)) continue;
      const s = R.range(0.45, 1.1);
      K.geo(B.foliage, HB.blob(R), x, h + s * 0.3, z, C(R.pick(['#5d8a45', '#4f7a4a', '#7f9a4a', '#6f8f3f'])).multiplyScalar(R.range(0.8, 1.1)), { s: [s, s * 0.7, s], ry: R() * 6 });
    }

    // ---- 沙滩：石头、浮木、一截矮木栏 ----
    for (let i = 0; i < 34; i++) {
      const z = R.range(-33, -11.5), x = R.range(-27, -15), h = HB.terrainH(x, z);
      if (h < -0.4 || h > 1.5) continue;
      const s = R.range(0.15, 0.55) * (R() < 0.15 ? 2.2 : 1);
      K.geo(B.rock, HB.rockGeo(R), x, h + s * 0.2, z, C('#8f887d').multiplyScalar(R.range(0.8, 1.1)), { s: [s, s * 0.7, s * R.range(0.8, 1.3)], ry: R() * 6, tide: 0.3 });
    }
    K.limb(B.wood, [V3(-19.6, HB.terrainH(-19.6, -15) + 0.08, -15), V3(-18.6, HB.terrainH(-18.6, -15.8) + 0.12, -15.8), V3(-17.3, HB.terrainH(-17.3, -16.1) + 0.1, -16.1)], 0.09, 0.05, 7, HB.tint(1.15, -0.4));
    for (let i = 0; i < 9; i++) {
      const z = -13.5 - i * 1.6, x = -25.6 - Math.sin(i * 0.5) * 0.8, y = HB.terrainH(x, z);
      K.cyl(B.wood, 0.045, 0.055, R.range(0.75, 0.95), x, y - 0.1, z, HB.tint(R.range(0.8, 1.05), 0.2), { seg: 7, rz: R.range(-0.08, 0.08), rx: R.range(-0.08, 0.08) });
      if (i < 8) {
        const z2 = z - 1.6, x2 = -25.6 - Math.sin((i + 1) * 0.5) * 0.8, y2 = HB.terrainH(x2, z2);
        K.limb(B.plain, G.sag(V3(x, y + 0.6, z), V3(x2, y2 + 0.6, z2), 0.1, 6), 0.012, 0.012, 4, C('#b8a077'));
      }
    }
  };
})();
