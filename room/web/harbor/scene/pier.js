// 木栈桥（观察者脚下）：桥面板、纵梁横梁、木桩、系船桩、木箱、浮球、绳圈、路灯、爬梯、轮胎护舷
(function () {
  'use strict';
  const HB = window.HB, G = HB.geo;
  const V3 = (x, y, z) => new THREE.Vector3(x, y, z);

  // 木箱：深色箱体 + 四面横板条
  HB.crate = function (K, x, y, z, s, ry, R) {
    const B = HB.B, k = K.sub(x, y, z, ry), h = s * 0.72, d = s * 0.78;
    k.box(B.wood, s - 0.03, h - 0.03, d - 0.03, 0, h / 2, 0, HB.tint(R.range(0.42, 0.55), 0.3), { r: 0.01 });
    for (let i = 0; i < 3; i++) {
      const yy = h * (0.17 + i * 0.33), c = HB.tint(R.range(0.8, 1.12), R.range(-0.5, 0.8));
      k.box(B.wood, s, h * 0.26, 0.018, 0, yy, d / 2, c, { r: 0.006 });
      k.box(B.wood, s, h * 0.26, 0.018, 0, yy, -d / 2, c, { r: 0.006 });
      k.box(B.wood, 0.018, h * 0.26, d, s / 2, yy, 0, c, { r: 0.006 });
      k.box(B.wood, 0.018, h * 0.26, d, -s / 2, yy, 0, c, { r: 0.006 });
    }
    for (const sx of [-1, 1]) for (const sz of [-1, 1])
      k.box(B.wood, 0.035, h, 0.035, sx * (s / 2 - 0.005), h / 2, sz * (d / 2 - 0.005), HB.tint(0.7, 0.4), { r: 0.008, grain: 'y' });
    k.box(B.wood, s, 0.02, d, 0, h, 0, HB.tint(R.range(0.75, 1.0), 0.3), { r: 0.008 });
  };
  // 浮球：带一圈箍和绳环
  const floatCols = ['#e0703a', '#e8b23a', '#c9453a', '#ece8dc', '#e2843a', '#d9d2c0'];
  HB.floatBall = function (K, x, y, z, r, R, hex) {
    const B = HB.B, c = HB.col(hex || R.pick(floatCols)).multiplyScalar(R.range(0.8, 1.05));
    K.geo(B.plain, G.sphere(r, 14, 10), x, y, z, c, { ry: R() * 6, rx: R.range(-0.5, 0.5) });
    K.geo(B.plain, G.torus(r * 0.98, r * 0.07, 5, 14), x, y, z, HB.col('#3a4a55'), { rx: Math.PI / 2 + R.range(-0.4, 0.4), ry: R() * 6 });
    K.geo(B.plain, G.torus(r * 0.22, r * 0.07, 5, 10), x, y + r * 0.98, z, HB.col('#c9b48a'), { ry: R() * 6 });
  };
  // 一盘绳子
  HB.ropeCoil = function (K, x, y, z, r, R) {
    const c = HB.col(R.pick(['#c9b48a', '#b8a077', '#8fa7a0']));
    for (let i = 0; i < 4; i++)
      K.geo(HB.B.plain, G.torus(r - i * 0.012, 0.03, 6, 20), x + R.range(-0.01, 0.01), y + 0.03 + i * 0.052, z + R.range(-0.01, 0.01), c, { rx: Math.PI / 2, ry: R() * 6 });
    K.geo(HB.B.plain, G.torus(r * 0.55, 0.03, 6, 16), x, y + 0.04, z, c, { rx: Math.PI / 2 });
  };
  // 铸铁系船桩
  HB.bollard = function (K, x, y, z, s) {
    const g = G.revolve([[0, 0], [0.19, 0], [0.2, 0.02], [0.15, 0.07], [0.115, 0.13], [0.115, 0.27], [0.19, 0.31], [0.215, 0.35], [0.19, 0.4], [0.1, 0.43], [0, 0.435]], 14);
    K.geo(HB.B.metal, g, x, y, z, HB.col('#3a3d44'), { s: s || 1 });
  };
  // 鱼筐
  HB.tub = function (K, x, y, z, R, hex) {
    const g = G.revolve([[0, 0], [0.26, 0], [0.31, 0.25], [0.325, 0.27], [0.30, 0.27], [0.255, 0.035], [0, 0.03]], 14);
    K.geo(HB.B.plain, g, x, y, z, HB.col(hex || R.pick(['#3f6f9a', '#d4783a', '#5d9a7a', '#c9c2ae'])), { ry: R() * 6 });
  };
  // 站着的海鸥
  HB.perchedGull = function (K, x, y, z, ry) {
    const B = HB.B, k = K.sub(x, y, z, ry), w = HB.col('#f3f1ea'), gr = HB.col('#9aa3ad');
    k.geo(B.plain, G.sphere(1, 10, 8), 0, 0.17, 0, w, { s: [0.075, 0.07, 0.15], rx: -0.25 });
    k.geo(B.plain, G.sphere(1, 10, 8), 0, 0.185, -0.02, gr, { s: [0.08, 0.05, 0.14], rx: -0.2 });
    k.geo(B.plain, G.sphere(0.045, 8, 6), 0, 0.255, 0.12, w);
    k.geo(B.plain, G.cyl(0.002, 0.014, 0.05, 6), 0, 0.25, 0.155, HB.col('#e0a030'), { rx: Math.PI / 2 });
    k.geo(B.plain, G.sphere(1, 6, 5), 0, 0.2, -0.16, HB.col('#2a2d33'), { s: [0.04, 0.02, 0.07] });
    for (const s of [-1, 1]) k.cyl(B.plain, 0.006, 0.006, 0.11, s * 0.03, 0, 0.02, HB.col('#d9903a'), { seg: 5 });
  };

  HB.buildPier = function () {
    const B = HB.B, K = HB.kit(), R = HB.rng(101), D = HB.DECK;
    const dark = () => HB.tint(R.range(0.5, 0.66), 0.3);

    // 桥面板：一块一块横铺，宽窄、新旧、高低都略有不同
    for (let x = -14.05; x < 10.45;) {
      const w = R.range(0.16, 0.23), head = x > 6.5;
      const len = (head ? 6.5 : 3.1) + R.range(-0.07, 0.07);
      let v = R.range(0.74, 1.06); const fresh = R() < 0.07; if (fresh) v = 1.25;
      K.box(B.wood, w, 0.05, len, x + w / 2, D - 0.025 + R.range(-0.004, 0.004), R.range(-0.025, 0.025),
        HB.tint(v, fresh ? 1.2 : R.range(-0.8, 0.8)), { r: 0.012, grain: 'z', ry: R.range(-0.006, 0.006), rz: R.range(-0.012, 0.012) });
      x += w + R.range(0.008, 0.02);
    }
    // 纵梁
    for (const z of [-1.2, 0, 1.2]) K.box(B.wood, 24.4, 0.2, 0.15, -1.85, D - 0.15, z, dark(), { r: 0.015 });
    for (const z of [-2.95, 2.95]) K.box(B.wood, 3.9, 0.2, 0.15, 8.45, D - 0.15, z, dark(), { r: 0.015 });
    // 排架：横梁 + 桩 + 斜撑
    const bents = [-12.5, -9.5, -6.5, -3.5, -0.5, 2.5, 5.5];
    const pile = (x, z, top, r) => K.cyl(B.wood, r * 0.92, r, top + 4.0, x, -4.0, z, HB.tint(R.range(0.6, 0.85), 0.2),
      { seg: 10, tide: 0.62, rx: R.range(-0.02, 0.02), rz: R.range(-0.02, 0.02), bevel: 0.025 });
    bents.forEach((x, i) => {
      K.box(B.wood, 0.22, 0.22, 3.5, x, D - 0.36, 0, dark(), { r: 0.02 });
      pile(x, -1.3, D - 0.47, 0.15); pile(x, 1.3, D - 0.47, 0.15);
      K.beam(B.wood, [x + 0.14, -0.15, -1.3], [x + 0.14, D - 0.5, 1.3], 0.05, 0.15, dark(), { tide: 0.62 });
      K.beam(B.wood, [x - 0.14, -0.15, 1.3], [x - 0.14, D - 0.5, -1.3], 0.05, 0.15, dark(), { tide: 0.62 });
      // 桥边露出桥面的高桩（系船用），绕几圈缆绳
      for (const s of [-1, 1]) if ((i + (s > 0 ? 1 : 0)) % 2 === 0) {
        const top = D + R.range(0.6, 0.95);
        pile(x + 0.5, s * 1.74, top, 0.14);
        for (let k = 0; k < 3; k++) K.geo(B.plain, G.torus(0.155, 0.022, 5, 14), x + 0.5, D + 0.3 + k * 0.045, s * 1.74, HB.col('#c9b48a'), { rx: Math.PI / 2, ry: k });
      }
    });
    // 桥头平台的桩
    for (const x of [6.9, 10.1]) {
      K.box(B.wood, 0.22, 0.22, 6.6, x, D - 0.36, 0, dark(), { r: 0.02 });
      for (const z of [-3.0, 0, 3.0]) pile(x, z, D - 0.47, 0.16);
    }
    for (const z of [-3.42, 3.42]) { pile(10.5, z, D + 0.9, 0.15); pile(6.6, z, D + 0.75, 0.15); }
    K.beam(B.wood, [10.38, -0.1, -3.0], [10.38, D - 0.5, 3.0], 0.05, 0.15, dark(), { tide: 0.62 });
    K.beam(B.wood, [10.38, D - 0.5, -3.0], [10.38, -0.1, 3.0], 0.05, 0.15, dark(), { tide: 0.62 });

    // 桥边的护木（垫块架起一根方木）
    const rail = (a, b) => {
      K.beam(B.wood, [a[0], D + 0.12, a[1]], [b[0], D + 0.12, b[1]], 0.12, 0.12, HB.tint(R.range(0.8, 1.0), 0.2), { r: 0.02 });
      const n = Math.max(2, Math.round(Math.hypot(b[0] - a[0], b[1] - a[1]) / 1.7));
      for (let i = 0; i <= n; i++) {
        const t = i / n;
        K.box(B.wood, 0.14, 0.07, 0.14, HB.lerp(a[0], b[0], t), D + 0.03, HB.lerp(a[1], b[1], t), dark(), { r: 0.01 });
      }
    };
    rail([-13.9, -1.47], [6.45, -1.47]); rail([-13.9, 1.47], [-3.35, 1.47]); rail([-1.55, 1.47], [6.45, 1.47]);
    rail([6.6, -3.17], [10.35, -3.17]); rail([6.6, 3.17], [10.35, 3.17]); rail([10.35, -3.1], [10.35, 3.1]);
    rail([6.6, -3.1], [6.6, -1.6]); rail([6.6, 1.6], [6.6, 3.1]);

    // 爬梯（南侧缺口处）
    for (const x of [-2.72, -2.18]) K.beam(B.wood, [x, -1.3, 1.66], [x, D + 0.95, 1.66], 0.06, 0.06, dark(), { tide: 0.62 });
    for (let y = -1.0; y < D + 0.8; y += 0.3) K.beam(B.wood, [-2.72, y, 1.66], [-2.18, y, 1.66], 0.04, 0.04, dark(), { tide: 0.62 });

    // 系船桩
    HB.bollard(K, 9.7, D, 2.55); HB.bollard(K, 9.7, D, -2.55); HB.bollard(K, 2.9, D, 1.1); HB.bollard(K, -7.2, D, 1.1);

    // 木箱、鱼筐、浮球、绳圈
    HB.crate(K, 8.6, D, -2.25, 0.82, 0.12, R); HB.crate(K, 9.42, D, -2.3, 0.7, -0.2, R);
    HB.crate(K, 8.75, D + 0.6, -2.3, 0.66, 0.5, R); HB.crate(K, 7.55, D, -2.55, 0.6, 0.05, R);
    HB.crate(K, -10.6, D, -0.95, 0.75, 0.3, R); HB.crate(K, 3.6, D, -1.02, 0.62, -0.1, R);
    HB.tub(K, 7.6, D, 2.4, R, '#3f6f9a'); HB.tub(K, 8.25, D, 2.6, R, '#d4783a'); HB.tub(K, 7.85, D + 0.2, 2.5, R, '#3f6f9a');
    HB.tub(K, -9.7, D, -1.05, R);
    [[9.9, -1.2, 0.2], [9.55, -0.85, 0.17], [10.0, -0.7, 0.16], [9.72, -1.02, 0.15], [4.45, -1.08, 0.19], [4.85, -0.95, 0.15], [-11.4, -1.0, 0.18]]
      .forEach((f, i) => HB.floatBall(K, f[0], D + f[2] + (i === 3 ? 0.27 : 0), f[1], f[2], R));
    HB.ropeCoil(K, 5.6, D, 0.85, 0.3, R); HB.ropeCoil(K, 8.9, D, 0.4, 0.26, R); HB.ropeCoil(K, -5.2, D, -1.0, 0.28, R);
    // 一根横在桥面上的缆绳
    K.limb(B.plain, [V3(2.9, D + 0.16, 1.1), V3(3.3, D + 0.04, 0.6), V3(4.6, D + 0.03, 0.75), V3(5.4, D + 0.04, 0.9)], 0.02, 0.02, 5, HB.col('#c9b48a'));

    // 轮胎护舷和吊着的浮球（南侧，靠船那边）
    [-9.2, -6.0, -4.4, 0.4].forEach((x) => {
      K.geo(B.plain, G.torus(0.27, 0.105, 8, 16), x, 0.52, 1.62, HB.col('#222224'), { ry: Math.PI / 2 * 0 });
      K.limb(B.plain, [V3(x, 0.78, 1.6), V3(x, D + 0.1, 1.5)], 0.012, 0.012, 4, HB.col('#b8a077'));
    });
    [[-11.2, -1.62, '#e0703a'], [3.9, -1.62, '#ece8dc'], [5.2, 1.62, '#e8b23a']].forEach((f) => {
      HB.floatBall(K, f[0], 0.5, f[1], 0.17, R, f[2]);
      K.limb(B.plain, [V3(f[0], 0.68, f[1]), V3(f[0], D + 0.1, f[1] * 0.92)], 0.01, 0.01, 4, HB.col('#b8a077'));
    });

    // 路灯：桥头一盏，天刚亮还没灭
    const lx = 10.05, lz = -2.9;
    K.cyl(B.metal, 0.045, 0.06, 3.5, lx, D, lz, HB.col('#3f5c55'), { seg: 8 });
    K.limb(B.metal, [V3(lx, D + 3.45, lz), V3(lx - 0.15, D + 3.75, lz + 0.1), V3(lx - 0.55, D + 3.7, lz + 0.35)], 0.022, 0.02, 6, HB.col('#3f5c55'));
    K.geo(B.metal, G.revolve([[0.02, 0.13], [0.06, 0.12], [0.235, 0], [0.25, 0], [0.24, 0.02], [0.07, 0.15], [0.02, 0.16]], 14), lx - 0.55, D + 3.52, lz + 0.35, HB.col('#3f5c55'));
    K.geo(B.lamp, G.sphere(0.07, 10, 8), lx - 0.55, D + 3.55, lz + 0.35, null);
    const pl = new THREE.PointLight(HB.col('#ffc98a'), 1.3 * HB.P.lamp, 11, 2);
    pl.position.set(lx - 0.55, D + 3.45, lz + 0.35);
    HB.lights.push(pl);

    // 桩顶和护木上歇着的海鸥
    HB.perchedGull(K, 10.5, D + 0.9, 3.42, 2.3);
    HB.perchedGull(K, 6.6, D + 0.75, -3.42, -0.6);
    HB.perchedGull(K, -5.9, D + 0.18, -1.47, 1.2);
  };
})();
