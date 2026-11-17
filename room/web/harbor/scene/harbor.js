// 南面渔港：石砌码头、渔具仓库、渔网晾晒架、木箱浮球堆、防波堤和消波块；东面航道的红绿浮标
(function () {
  'use strict';
  const HB = window.HB, G = HB.geo;
  const V3 = (x, y, z) => new THREE.Vector3(x, y, z);

  // 晾着渔网的木架：两副人字腿 + 横杆，网从横杆两边垂到地上
  function netRack(K, x, y, z, ry, R, hex) {
    const B = HB.B, k = K.sub(x, y, z, ry), w = 3.4, h = 2.05;
    const wc = () => HB.tint(R.range(0.75, 1.0), 0.3);
    for (const s of [-1, 1]) {
      k.beam(B.wood, [s * w / 2, 0, -0.55], [s * w / 2, h, 0], 0.07, 0.07, wc());
      k.beam(B.wood, [s * w / 2, 0, 0.55], [s * w / 2, h, 0], 0.07, 0.07, wc());
      k.beam(B.wood, [s * w / 2, 0.7, -0.36], [s * w / 2, 0.7, 0.36], 0.05, 0.05, wc());
    }
    k.beam(B.wood, [-w / 2 - 0.25, h + 0.02, 0], [w / 2 + 0.25, h + 0.02, 0], 0.08, 0.08, wc());
    const g = new THREE.PlaneGeometry(w - 0.3, 2, 10, 14);
    const P = g.attributes.position, U = g.attributes.uv;
    for (let i = 0; i < P.count; i++) {
      const u = P.getX(i), v = P.getY(i);          // v ∈ [-1,1]：横杆在 0，两头落地
      const a = Math.abs(v), sway = HB.noise2(u * 1.3 + x, v * 2.0 + z) * 0.09;
      const yy = (h + 0.06) - (h + 0.03) * Math.pow(a, 1.25) + Math.sin(u * 2.6 + x) * 0.03 * (1 - a);
      const zz = Math.sign(v) * (Math.pow(a, 0.8) * 0.95 + a * a * 0.25) + sway;
      P.setXYZ(i, u, Math.max(yy, 0.02), zz);
      U.setXY(i, u, v * 2.6);
    }
    g.computeVertexNormals();
    k.geo(B.net, g, 0, 0, 0, HB.col(hex), { uvOff: false });
    for (let i = 0; i < 7; i++)
      k.geo(B.plain, G.sphere(0.055, 8, 6), -w / 2 + 0.3 + i * (w - 0.6) / 6, 0.07, 1.22 + R.range(-0.06, 0.06), HB.col(i % 2 ? '#e0703a' : '#ece8dc'));
  }

  // 四脚消波块
  function tetrapodGeo() {
    const b = new HB.Batch(), leg = G.cyl(0.25, 0.36, 1.0, 8, 0.04);
    const dirs = [[0, 1, 0], [0.943, -0.333, 0], [-0.471, -0.333, 0.816], [-0.471, -0.333, -0.816]];
    const up = new THREE.Vector3(0, 1, 0);
    dirs.forEach((d) => {
      const q = new THREE.Quaternion().setFromUnitVectors(up, new THREE.Vector3(d[0], d[1], d[2]).normalize());
      b.add(leg, new THREE.Matrix4().compose(new THREE.Vector3(), q, new THREE.Vector3(1, 1, 1)), null, { uvOff: false });
    });
    b.add(G.sphere(0.4, 10, 8), null, null, { uvOff: false });
    return b.geometry();
  }

  HB.buildHarbor = function (scene) {
    const B = HB.B, K = HB.kit(), R = HB.rng(202), D = HB.DECK, C = HB.col;

    // ---- 码头：面板 + 临水一面三层条石 + 压顶石 ----
    K.box(B.concrete, 16.4, 0.5, 56.6, -22.2, D - 0.25, 17.0, C('#c9c4b8'), { r: 0.04, grain: 'none', uvOff: false });
    const stone = () => C('#b3aca0').multiplyScalar(R.range(0.78, 1.1));
    for (let row = 0; row < 3; row++) {
      for (let z = -11.3 + (row % 2) * 0.8; z < 45.3;) {
        const len = R.range(1.3, 2.1);
        K.box(B.rock, 0.75, 0.62, len - 0.03, -14.25 + R.range(-0.03, 0.03), D - 0.36 - row * 0.62, z + len / 2, stone(), { r: 0.05, tide: 0.7, grain: 'none' });
        z += len;
      }
    }
    for (let z = -11.3; z < 45.2; z += 1.5)
      K.box(B.concrete, 0.95, 0.16, 1.47, -14.3, D + 0.03, z + 0.75, C('#d6d1c6').multiplyScalar(R.range(0.85, 1.05)), { r: 0.03, grain: 'none' });
    // 北端朝沙滩的端墙和下沙滩的石阶
    for (let row = 0; row < 3; row++) for (let x = -30.2; x < -14.7;) {
      const len = R.range(1.3, 2.0);
      K.box(B.rock, len - 0.03, 0.62, 0.75, x + len / 2, D - 0.36 - row * 0.62, -11.1 + R.range(-0.03, 0.03), stone(), { r: 0.05, tide: 0.7, grain: 'none' });
      x += len;
    }
    for (let i = 0; i < 4; i++)
      K.box(B.concrete, 1.8, 0.2, 0.5, -19.5, D - 0.12 - i * 0.24, -11.7 - i * 0.42, C('#c9c4b8'), { r: 0.03, grain: 'none' });
    for (const z of [-7, 5.5, 11, 20.5, 30, 39.5]) HB.bollard(K, -14.6, D + 0.1, z, 1.15);
    // 栈桥根部落在码头上的一小段搭板
    K.box(B.wood, 1.2, 0.06, 3.1, -14.5, D - 0.01, 0, HB.tint(0.8, 0.3), { r: 0.012, grain: 'z' });

    // ---- 渔具仓库：波纹铁皮墙、半开的大拉门、屋檐下挂浮球 ----
    (function () {
      const k = K.sub(-23.5, D, 27.5, 0), w = 7.2, l = 11, h = 3.5, wall = C('#8fb3ad'), trim = C('#e8e4d8');
      k.box(B.concrete, w + 0.3, 0.3, l + 0.3, 0, 0.05, 0, C('#b9b4a8'), { r: 0.03, grain: 'none' });
      k.box(B.corr, w, h, l, 0, 0.2 + h / 2, 0, wall, { r: 0.03, grain: 'none', uvOff: false });
      const pitch = 0.42, gh = (w / 2) * Math.tan(pitch), sl = (w / 2 + 0.4) / Math.cos(pitch);
      for (const s of [-1, 1]) {
        k.geo(B.corr, G.gable(w, gh), 0, 0.2 + h, s * (l / 2 - 0.02), wall);
        k.geo(B.corr, G.rbox(sl, 0.07, l + 0.8, 0.02, { grain: 'none' }), s * (w / 2 + 0.4) / 2, 0.2 + h + gh - (w / 2 + 0.4) * Math.tan(pitch) / 2 + 0.05, 0,
          C('#9c6a52').multiplyScalar(R.range(0.9, 1.05)), { rz: -s * pitch, uvOff: false });
      }
      k.box(B.metal, 0.2, 0.12, l + 0.86, 0, 0.2 + h + gh + 0.08, 0, C('#7d5646'), { r: 0.03 });
      // 东墙（朝海）：门洞里是黑的，拉门开了一半
      k.box(B.plain, 0.06, 2.7, 3.3, w / 2 + 0.01, 0.2 + 1.35, -1.2, C('#16181a'), { r: 0 });
      k.box(B.wood, 0.07, 2.75, 1.9, w / 2 + 0.07, 0.2 + 1.38, 0.6, HB.tint(0.9, 0.5), { r: 0.015, grain: 'y' });
      k.box(B.wood, 0.07, 2.75, 1.9, w / 2 + 0.07, 0.2 + 1.38, -3.85, HB.tint(0.8, 0.5), { r: 0.015, grain: 'y' });
      k.box(B.metal, 0.06, 0.08, 7.6, w / 2 + 0.1, 0.2 + 2.86, -1.4, C('#4a4d50'), { r: 0.01 });
      k.box(B.paint, 0.05, 0.6, 2.2, w / 2 + 0.05, 0.2 + 3.15, -1.2, trim, { r: 0.01 });
      // 门里隐约的箱子
      HB.crate(k, w / 2 - 0.5, 0.2, -1.9, 0.8, 0.2, R); HB.crate(k, w / 2 - 0.55, 0.2, -0.9, 0.7, -0.1, R);
      // 小窗
      for (const z of [3.2, 4.4]) {
        k.box(B.paint, 0.06, 0.95, 0.85, w / 2 + 0.02, 0.2 + 2.1, z, trim, { r: 0.01 });
        k.box(B.glass, 0.04, 0.8, 0.7, w / 2 + 0.05, 0.2 + 2.1, z, C('#1d2a33'), { r: 0 });
      }
      for (const x of [-1.8, 1.8]) {
        k.box(B.paint, 0.85, 0.95, 0.06, x, 0.2 + 2.1, -l / 2 - 0.02, trim, { r: 0.01 });
        k.box(B.glass, 0.7, 0.8, 0.04, x, 0.2 + 2.1, -l / 2 - 0.05, C('#1d2a33'), { r: 0 });
      }
      // 门上的灯
      k.geo(B.metal, G.revolve([[0.02, 0.1], [0.05, 0.09], [0.17, 0], [0.18, 0], [0.175, 0.02], [0.06, 0.12], [0.02, 0.13]], 12), w / 2 + 0.35, 0.2 + 3.25, -1.2, C('#3f5c55'));
      k.geo(B.lamp, G.sphere(0.055, 8, 6), w / 2 + 0.35, 0.2 + 3.27, -1.2, null);
      k.beam(B.metal, [w / 2, 0.2 + 3.4, -1.2], [w / 2 + 0.35, 0.2 + 3.38, -1.2], 0.03, 0.03, C('#3f5c55'));
      // 墙上挂的浮球和救生圈
      for (let i = 0; i < 6; i++) {
        const z = 1.9 + i * 0.42, y = 0.2 + 1.5 + R.range(-0.25, 0.25);
        HB.floatBall(k, w / 2 + 0.2, y, z, R.range(0.13, 0.18), R);
        k.limb(B.plain, [V3(w / 2 + 0.2, y + 0.15, z), V3(w / 2 + 0.03, 0.2 + 2.6, z)], 0.008, 0.008, 4, C('#b8a077'));
      }
      k.geo(B.plain, G.torus(0.33, 0.09, 8, 18), w / 2 + 0.1, 0.2 + 1.7, -5.0, C('#e2623a'), { ry: Math.PI / 2 });
      // 山墙边堆的东西：油桶、泡沫箱、木箱
      const drum = (x, z, hex) => k.geo(B.metal, G.revolve([[0, 0], [0.28, 0], [0.29, 0.02], [0.29, 0.28], [0.3, 0.3], [0.29, 0.32], [0.29, 0.58], [0.3, 0.6], [0.29, 0.62], [0.29, 0.86], [0.28, 0.88], [0, 0.87]], 14), x, 0.2, z, C(hex), { ry: R() * 6 });
      drum(w / 2 + 0.6, 5.0, '#3d6a8f'); drum(w / 2 + 1.25, 5.25, '#a8483a'); drum(w / 2 + 0.75, 4.3, '#3d6a8f');
      for (let i = 0; i < 4; i++)
        k.box(B.plain, 0.62, 0.3, 0.42, w / 2 + 1.0 + R.range(-0.04, 0.04), 0.2 + 0.15 + i * 0.3, -5.4, C('#eeeae0').multiplyScalar(R.range(0.9, 1.0)), { r: 0.03, ry: R.range(-0.1, 0.1) });
      HB.crate(k, w / 2 + 1.1, 0.2, -4.5, 0.85, 0.35, R); HB.crate(k, w / 2 + 1.9, 0.2, -4.9, 0.7, -0.2, R);
      HB.crate(k, w / 2 + 1.3, 0.2 + 0.62, -4.6, 0.62, 0.9, R);
    })();

    // ---- 渔网晾晒架 ×3 ----
    netRack(K, -20.2, D, 8.0, Math.PI / 2 + 0.08, R, '#4f9690');
    netRack(K, -20.6, D, 12.6, Math.PI / 2 - 0.05, R, '#c98248');
    netRack(K, -20.0, D, 17.2, Math.PI / 2 + 0.03, R, '#7f98a8');

    // ---- 码头边的木箱、鱼筐、浮球堆 ----
    HB.crate(K, -16.4, D, 5.6, 0.85, 0.2, R); HB.crate(K, -16.5, D, 6.6, 0.75, -0.15, R); HB.crate(K, -16.45, D + 0.6, 6.0, 0.7, 0.4, R);
    HB.crate(K, -17.4, D, 6.1, 0.8, 0.7, R); HB.crate(K, -16.2, D, 21.5, 0.9, 0.1, R); HB.crate(K, -16.3, D, 22.6, 0.7, 0.5, R);
    HB.tub(K, -15.9, D, 7.5, R); HB.tub(K, -16.5, D, 7.7, R); HB.tub(K, -16.2, D + 0.2, 7.6, R); HB.tub(K, -17.2, D, 22.2, R);
    [[-15.8, 4.6, 0.2], [-16.2, 4.4, 0.17], [-15.95, 4.9, 0.16], [-17.1, 5.0, 0.19], [-15.9, 20.5, 0.2], [-16.4, 20.3, 0.18], [-15.7, 23.5, 0.17]]
      .forEach((f) => HB.floatBall(K, f[0], D + f[2], f[1], f[2], R));
    HB.ropeCoil(K, -15.6, D, 12.2, 0.32, R); HB.ropeCoil(K, -15.8, D, 31.5, 0.3, R);
    // 一堆收下来的网
    K.geo(B.plain, G.rock(9.1, 2, { amp: 0.28, freq: 2.2, shade: true }), -16.6, D + 0.16, 14.6, C('#4f9690'), { s: [0.75, 0.3, 0.6], ry: 0.4 });
    K.geo(B.plain, G.rock(9.7, 2, { amp: 0.28, freq: 2.2, shade: true }), -16.2, D + 0.14, 25.6, C('#c98248'), { s: [0.6, 0.26, 0.7], ry: 1.4 });

    // ---- 防波堤：从南岸斜着伸向东北，堤头一座小红灯桩，外侧堆消波块 ----
    const p0 = [-8, 55], p1 = [44, 41];
    const bl = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]), bry = Math.atan2(-(p1[1] - p0[1]), p1[0] - p0[0]);
    const ux = (p1[0] - p0[0]) / bl, uz = (p1[1] - p0[1]) / bl, nx = -uz, nz = ux;   // n 指向外海一侧（南）
    const nseg = 9;
    for (let i = 0; i < nseg; i++) {
      const t = (i + 0.5) / nseg, cx = HB.lerp(p0[0], p1[0], t), cz = HB.lerp(p0[1], p1[1], t);
      const c = C('#bdb8ac').multiplyScalar(R.range(0.88, 1.05));
      K.box(B.concrete, bl / nseg - 0.05, 4.6, 3.0, cx, 1.55 - 2.3 + R.range(-0.03, 0.03), cz, c, { r: 0.06, ry: bry, tide: 0.75, grain: 'none' });
      K.box(B.concrete, bl / nseg - 0.05, 0.85, 0.6, cx + nx * 1.2, 1.55 + 0.42, cz + nz * 1.2, c, { r: 0.05, ry: bry, grain: 'none' });
    }
    // 堤头灯桩
    (function () {
      const k = K.sub(p1[0] - ux * 1.2, 1.55, p1[1] - uz * 1.2, 0);
      k.cyl(B.concrete, 0.7, 0.75, 0.4, 0, 0, 0, C('#c9c4b8'), { seg: 14 });
      const pts = [[0, 0.4], [0.42, 0.4], [0.34, 3.4], [0.5, 3.45], [0.5, 3.55], [0, 3.56]];
      const g = G.revolve(pts, 16), P = g.attributes.position, col = new Float32Array(P.count * 3);
      const red = C('#b9382c'), wh = C('#ece8dc');
      for (let i = 0; i < P.count; i++) { const y = P.getY(i), c = (y > 1.4 && y < 2.4) ? wh : red; col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b; }
      g.setAttribute('color', new THREE.BufferAttribute(col, 3));
      k.geo(B.metal, g, 0, 0, 0, null);
      k.cyl(B.glass, 0.2, 0.2, 0.4, 0, 3.56, 0, C('#3a2020'), { seg: 10 });
      k.geo(B.metal, G.revolve([[0, 0], [0.26, 0], [0.05, 0.22], [0, 0.23]], 12), 0, 3.96, 0, red);
      HB.beacons.push({ pos: new THREE.Vector3(p1[0] - ux * 1.2, 1.55 + 3.76, p1[1] - uz * 1.2), color: '#ff3b2a', period: 4.0, phase: 0.0 });
    })();
    // 消波块：外海一侧和堤头
    const tg = tetrapodGeo(), spots = [];
    for (let i = 0; i < 150; i++) {
      const t = R.range(0.02, 1.06), off = R.range(1.9, 5.2), lay = R() < 0.35 ? 1 : 0;
      let x = HB.lerp(p0[0], p1[0], t) + nx * off, z = HB.lerp(p0[1], p1[1], t) + nz * off;
      if (t > 1.0) { const a = R.range(-1.6, 1.6); x = p1[0] + Math.cos(a - bry) * R.range(1.8, 4.2); z = p1[1] + Math.sin(a - bry) * R.range(1.8, 4.2); }
      spots.push([x, 0.15 + lay * 0.9 - (off - 1.9) * 0.22 + R.range(-0.2, 0.2), z]);
    }
    const tm = new THREE.InstancedMesh(tg, HB.mat.concrete, spots.length), m4 = new THREE.Matrix4(), cc = new THREE.Color();
    spots.forEach((s, i) => {
      m4.copy(HB.M(s[0], s[1], s[2], R() * 6.28, R.range(-0.9, 0.9), R.range(-0.9, 0.9), R.range(0.95, 1.25)));
      tm.setMatrixAt(i, m4);
      const wetK = HB.lerp(0.45, 1, HB.smoothstep(-0.2, 0.9, s[1]));
      cc.copy(C('#b7b1a4')).multiplyScalar(R.range(0.85, 1.05) * wetK); tm.setColorAt(i, cc);
    });
    tm.castShadow = true; tm.receiveShadow = true; tm.name = 'tetrapods'; scene.add(tm);
    // 堤内侧的护脚石
    for (let i = 0; i < 26; i++) {
      const t = R.range(0.0, 1.0), off = R.range(1.6, 2.6);
      K.geo(B.rock, G.rock(300 + i, 1, { amp: 0.3 }), HB.lerp(p0[0], p1[0], t) - nx * off, R.range(-0.5, 0.1), HB.lerp(p0[1], p1[1], t) - nz * off,
        C('#8d867c').multiplyScalar(R.range(0.8, 1.05)), { s: [R.range(0.6, 1.1), R.range(0.5, 0.8), R.range(0.6, 1.1)], ry: R() * 6, tide: 0.7 });
    }

    // ---- 航道浮标：红（罐形顶标）、绿（锥形顶标），随浪晃 ----
    function buoy(x, z, red, phase) {
      const b = HB.groupBatches(), k = HB.kit(), col = C(red ? '#b9382c' : '#2f8052');
      k.geo(b.metal, G.revolve([[0, -0.55], [0.6, -0.5], [0.9, -0.1], [0.92, 0.12], [0.75, 0.38], [0.3, 0.46], [0, 0.47]], 16), 0, 0, 0, col, { tide: 0.12 });
      for (let i = 0; i < 4; i++) {
        const a = i * Math.PI / 2 + 0.4;
        k.beam(b.metal, [Math.cos(a) * 0.5, 0.4, Math.sin(a) * 0.5], [Math.cos(a) * 0.14, 2.5, Math.sin(a) * 0.14], 0.05, 0.05, col);
      }
      for (const y of [1.1, 1.8]) k.geo(b.metal, G.torus(0.5 - (y - 0.4) * 0.171, 0.022, 5, 14), 0, y, 0, col, { rx: Math.PI / 2 });
      k.cyl(b.metal, 0.2, 0.2, 0.12, 0, 2.5, 0, col, { seg: 10 });
      if (red) k.cyl(b.metal, 0.24, 0.24, 0.5, 0, 3.0, 0, col, { seg: 12 });
      else k.geo(b.metal, G.revolve([[0, 0], [0.3, 0], [0.02, 0.55], [0, 0.56]], 12), 0, 3.0, 0, col);
      k.cyl(b.glass, 0.09, 0.09, 0.22, 0, 2.66, 0, C(red ? '#3a1a1a' : '#16301f'), { seg: 8 });
      const g = new THREE.Group(); b.into(g); g.position.set(x, 0, z); scene.add(g);
      HB.beacons.push({ parent: g, pos: new THREE.Vector3(0, 2.77, 0), color: red ? '#ff3b2a' : '#3dff8a', period: red ? 3.0 : 5.0, phase: phase });
      HB.tick.push((t) => {
        g.position.y = HB.waveHeight(x, z, t) * 0.9;
        g.rotation.z = Math.sin(t * 0.9 + phase) * 0.07 + (HB.waveHeight(x + 1, z, t) - HB.waveHeight(x - 1, z, t)) * 0.35;
        g.rotation.x = Math.cos(t * 0.75 + phase * 2.0) * 0.06;
      });
    }
    buoy(36, -15, true, 0.3); buoy(43, 9, false, 1.7); buoy(118, -34, true, 2.6); buoy(131, 6, false, 0.9);
  };
})();
