// 渔船：三条停在港里，一条正出海；沙滩上扣着两条小舢板
(function () {
  'use strict';
  const HB = window.HB, G = HB.geo;
  const ss = HB.smoothstep, V3 = (x, y, z) => new THREE.Vector3(x, y, z);

  // 船壳曲面。船头朝 +x，s: 0 船尾 → 1 船头
  function hullShape(L, Bh, F, Dr) {
    const half = (s) => Bh * (0.78 + 0.22 * ss(0, 0.35, s)) * Math.pow(Math.max(1 - Math.pow(ss(0.38, 1, s), 2.2), 0), 0.9);
    const yg = (s) => F * (1 + 0.5 * Math.pow(s, 2.5) + 0.12 * Math.pow(1 - s, 2));
    const yk = (s) => -Dr * (1 - 0.85 * Math.pow(ss(0.6, 1, s), 1.5));
    const pt = (s, q, out) => {
      const ph = q * Math.PI / 2, yf = 1 - Math.pow(Math.cos(ph), 1.5);
      out.x = (s - 0.5) * L + 0.07 * L * Math.pow(s, 5) * yf;
      out.y = yk(s) + (yg(s) - yk(s)) * yf;
      out.z = half(s) * Math.pow(Math.sin(ph), 0.75);
      return out;
    };
    return { half, yg, yk, pt, L };
  }
  function hullGeo(sh, cols) {
    const NS = 28, NG = 10, pos = [], col = [], uv = [], idx = [], p = { x: 0, y: 0, z: 0 };
    const paint = (s, y) => {
      const g = sh.yg(s);
      if (y < 0.07) return cols.bottom;
      if (y > g - 0.17) return cols.trim;
      return cols.hull;
    };
    for (const side of [1, -1]) {
      const base = pos.length / 3;
      for (let i = 0; i <= NS; i++) for (let j = 0; j <= NG; j++) {
        const s = i / NS; sh.pt(s, j / NG, p);
        pos.push(p.x, p.y, p.z * side);
        const c = paint(s, p.y); col.push(c.r, c.g, c.b);
        uv.push(p.x, p.y + p.z * 0.6);
      }
      for (let i = 0; i < NS; i++) for (let j = 0; j < NG; j++) {
        const a = base + i * (NG + 1) + j, b = a + NG + 1, c = b + 1, d = a + 1;
        if (side > 0) idx.push(a, b, c, a, c, d); else idx.push(a, c, b, a, d, c);
      }
    }
    // 船尾板
    const cb = pos.length / 3;
    pos.push(-sh.L / 2, (sh.yk(0) + sh.yg(0)) / 2, 0); col.push(cols.hull.r, cols.hull.g, cols.hull.b); uv.push(0, 0);
    for (const side of [1, -1]) {
      const base = pos.length / 3;
      for (let j = 0; j <= NG; j++) {
        sh.pt(0, j / NG, p); pos.push(p.x, p.y, p.z * side);
        const c = paint(0, p.y); col.push(c.r, c.g, c.b); uv.push(p.z * side, p.y);
      }
      for (let j = 0; j < NG; j++) { if (side > 0) idx.push(cb, base + j, base + j + 1); else idx.push(cb, base + j + 1, base + j); }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    g.setIndex(idx); g.computeVertexNormals();
    return g;
  }
  // 甲板和舷墙内侧
  function deckGeo(sh, drop, inner) {
    const NS = 28, pos = [], col = [], uv = [], idx = [], p = { x: 0, y: 0, z: 0 };
    for (let i = 0; i <= NS; i++) {
      const s = i / NS * 0.985, yd = sh.yg(s) - drop;
      const yf = HB.sat((yd - sh.yk(s)) / (sh.yg(s) - sh.yk(s)));
      const ph = Math.acos(Math.pow(1 - yf, 1 / 1.5));
      const zd = sh.half(s) * Math.pow(Math.sin(ph), 0.75) * 0.97;
      sh.pt(s, 1, p);
      const zg = Math.max(p.z - 0.05, 0), x = p.x;
      // 每个截面 6 个点：左舷墙顶、左甲板边（墙用）、左甲板边（板用）、右同理
      pos.push(x, p.y, zg, x, yd, zd, x, yd, zd, x, yd, -zd, x, yd, -zd, x, p.y, -zg);
      col.push(inner.r, inner.g, inner.b, inner.r, inner.g, inner.b, 1, 1, 1, 1, 1, 1, inner.r, inner.g, inner.b, inner.r, inner.g, inner.b);
      uv.push(x, 0.3, x, 0, x, zd, x, -zd, x, 0, x, 0.3);
      if (i < NS) {
        const a = i * 6, b = a + 6;
        idx.push(a, b, a + 1, b, b + 1, a + 1);           // 左舷墙内侧（朝 -z）
        idx.push(a + 2, b + 2, a + 3, b + 2, b + 3, a + 3); // 甲板（朝上）
        idx.push(a + 4, b + 4, a + 5, b + 4, b + 5, a + 5); // 右舷墙内侧（朝 +z）
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    g.setIndex(idx); g.computeVertexNormals();
    return g;
  }

  // 组一条渔船，返回 Group（原点在水线、船中）
  function makeBoat(o, R) {
    const C = HB.col, b = HB.groupBatches(), k = HB.kit();
    const L = o.L, Bh = o.beam, F = o.F || 0.78, sh = hullShape(L, Bh, F, o.draft || 0.5);
    const cols = { hull: C(o.hull), trim: C(o.trim), bottom: C(o.bottom) };
    b.paint.add(hullGeo(sh, cols), null, null, { uvOff: false });
    const drop = o.open ? 0.42 : 0.3;
    const dg = deckGeo(sh, drop, C(o.inner || '#d9d4c6'));
    // 甲板几何里：舷墙内侧归漆面，甲板归木头——颜色里白色的那部分是甲板
    b.wood.add(dg, null, HB.tint(0.95, 0.4), { uvOff: false });
    const p = { x: 0, y: 0, z: 0 };
    // 舷边压条（沿舷弧线的木条）和护舷条
    for (const side of [1, -1]) {
      const top = [], rub = [];
      for (let i = 0; i <= 14; i++) {
        const s = i / 14 * 0.995; sh.pt(s, 1, p); top.push(V3(p.x, p.y + 0.015, p.z * side));
        sh.pt(s, 0.86, p); rub.push(V3(p.x, sh.yg(s) - 0.19, (p.z + 0.012) * side));
      }
      k.limb(b.wood, top, 0.05, 0.045, 6, HB.tint(0.8, 0.6), { seg: 28 });
      k.limb(b.wood, rub, 0.032, 0.03, 5, HB.tint(0.6, 0.4), { seg: 28 });
    }
    sh.pt(0, 1, p);
    k.beam(b.wood, [p.x, p.y + 0.015, -p.z], [p.x, p.y + 0.015, p.z], 0.1, 0.09, HB.tint(0.8, 0.6));
    const yd = (s) => sh.yg(s) - drop;
    const xs = (s) => (s - 0.5) * L;
    // 船头系缆柱
    k.cyl(b.wood, 0.05, 0.055, 0.42, xs(0.9), yd(0.9), 0, HB.tint(0.75, 0.5), { seg: 8 });
    k.beam(b.wood, [xs(0.9), yd(0.9) + 0.3, -0.16], [xs(0.9), yd(0.9) + 0.3, 0.16], 0.04, 0.04, HB.tint(0.75, 0.5));

    if (!o.open) {
      // 驾驶室
      const cx = xs(o.cabinAt || 0.3), cy = yd(o.cabinAt || 0.3), cw = Bh * 1.15, cl = L * 0.2, chh = 1.5;
      k.box(b.paint, cl, chh, cw, cx, cy + chh / 2, 0, C(o.cabin || '#ece8dc'), { r: 0.05, grain: 'none' });
      k.box(b.paint, cl + 0.42, 0.08, cw + 0.34, cx + 0.05, cy + chh + 0.04, 0, C(o.trim), { r: 0.035, grain: 'none' });
      const gl = C('#1c2a33');
      k.box(b.glass, 0.04, 0.5, cw * 0.78, cx + cl / 2 + 0.005, cy + chh * 0.68, 0, gl, { r: 0 });
      for (const s of [-1, 1]) {
        k.box(b.glass, cl * 0.55, 0.48, 0.04, cx + cl * 0.1, cy + chh * 0.68, s * (cw / 2 + 0.005), gl, { r: 0 });
        k.box(b.paint, cl * 0.62, 0.05, 0.05, cx + cl * 0.1, cy + chh * 0.68 - 0.28, s * (cw / 2 + 0.01), C(o.trim), { r: 0.01 });
      }
      k.box(b.paint, 0.04, 1.2, 0.55, cx - cl / 2 - 0.005, cy + 0.62, 0.1, C(o.trim), { r: 0.015, grain: 'none' });
      // 桅杆、横杆、桅灯
      const mx = cx - cl * 0.15, my = cy + chh + 0.08;
      k.cyl(b.wood, 0.03, 0.045, 2.3, mx, my, 0, HB.tint(0.7, 0.5), { seg: 8 });
      k.beam(b.wood, [mx, my + 1.55, -0.62], [mx, my + 1.55, 0.62], 0.035, 0.035, HB.tint(0.7, 0.5));
      k.geo(b.lamp, G.sphere(0.045, 8, 6), mx, my + 2.34, 0, null);
      k.limb(b.plain, [V3(mx, my + 2.25, 0), V3(xs(0.9), yd(0.9) + 0.4, 0)], 0.008, 0.008, 4, C('#2a2a2c'));
      k.limb(b.plain, [V3(mx, my + 2.25, 0), V3(xs(0.03), sh.yg(0.03) + 0.05, 0)], 0.008, 0.008, 4, C('#2a2a2c'));
      k.cyl(b.metal, 0.035, 0.04, 0.9, cx - cl * 0.3, my, cw * 0.3, C('#55585c'), { seg: 8 });
      // 前甲板：舱盖、绞盘
      k.box(b.wood, L * 0.14, 0.14, Bh * 0.8, xs(0.62), yd(0.62) + 0.07, 0, HB.tint(0.85, 0.5), { r: 0.025, grain: 'none' });
      k.geo(b.metal, G.cyl(0.14, 0.14, 0.5, 10), xs(0.76), yd(0.76) + 0.22, -0.25, C('#4d6a6a'), { rx: Math.PI / 2 });
      for (const s of [-1, 1]) k.box(b.metal, 0.08, 0.36, 0.05, xs(0.76), yd(0.76) + 0.18, s * 0.27, C('#4d6a6a'), { r: 0.01 });
    } else {
      // 敞口小船：两块坐板、一对桨
      for (const s of [0.35, 0.62]) k.box(b.wood, 0.26, 0.04, sh.half(s) * 1.8, xs(s), sh.yg(s) - 0.16, 0, HB.tint(0.9, 0.5), { r: 0.012, grain: 'z' });
      k.limb(b.wood, [V3(xs(0.2), yd(0.2) + 0.1, 0.2), V3(xs(0.75), yd(0.75) + 0.2, 0.12)], 0.022, 0.02, 6, HB.tint(0.9, 0.6));
    }
    // 后甲板：网堆、鱼筐、浮球
    if (o.gear !== false) {
      const sx = xs(0.12), sy = yd(0.12);
      k.geo(b.plain, G.rock(o.seed + 1.3, 2, { amp: 0.3, freq: 2.2, shade: true }), sx, sy + 0.2, 0.05, C(o.net || '#4f9690'), { s: [L * 0.085, 0.3, Bh * 0.55], ry: 0.3 });
      for (let i = 0; i < 4; i++) k.geo(b.plain, G.sphere(0.09, 8, 6), sx + R.range(-0.4, 0.4), sy + 0.42 + R.range(0, 0.08), R.range(-0.4, 0.4), C(i % 2 ? '#e0703a' : '#ece8dc'));
      if (!o.open) {
        const tx = xs(0.47), ty = yd(0.47);
        const tub = G.revolve([[0, 0], [0.24, 0], [0.28, 0.22], [0.295, 0.24], [0.27, 0.24], [0.235, 0.03], [0, 0.03]], 12);
        k.geo(b.plain, tub, tx, ty, -Bh * 0.42, C('#3f6f9a')); k.geo(b.plain, tub, tx + 0.1, ty + 0.18, -Bh * 0.42, C('#3f6f9a'), { ry: 1 });
        k.geo(b.plain, tub, tx - 0.5, ty, Bh * 0.4, C('#d4783a'));
      }
    }
    // 舷外挂的护舷球
    const fn = o.open ? 1 : 3;
    for (const side of [1, -1]) for (let i = 0; i < fn; i++) {
      const s = 0.25 + i * 0.22; sh.pt(s, 0.9, p);
      const fy = sh.yg(s) - 0.42, fz = (p.z + 0.1) * side;
      k.geo(b.plain, G.sphere(1, 10, 8), p.x, fy, fz, C(i % 2 ? '#ece8dc' : '#e0703a'), { s: [0.11, 0.17, 0.11] });
      k.limb(b.plain, [V3(p.x, fy + 0.16, fz), V3(p.x, sh.yg(s) + 0.03, p.z * side)], 0.008, 0.008, 4, C('#b8a077'));
    }
    const g = new THREE.Group(); b.into(g);
    g.userData = { L: L, beam: Bh };
    return g;
  }

  HB.buildBoats = function (scene) {
    const R = HB.rng(303), D = HB.DECK, K = HB.kit(), B = HB.B, C = HB.col;
    const defs = [
      // 靠栈桥南侧
      { x: -5.6, z: 3.55, ry: 0.02, L: 7.6, beam: 1.25, hull: '#f1ede2', trim: '#2f6f9f', bottom: '#7a2f2a', cabin: '#f1ede2', net: '#4f9690', seed: 11, ph: 0.0 },
      // 靠码头
      { x: -11.9, z: 17.0, ry: -Math.PI / 2 + 0.03, L: 8.6, beam: 1.4, hull: '#e9e3d4', trim: '#c2553a', bottom: '#2f4a5f', cabin: '#e9dcc0', net: '#c98248', seed: 23, ph: 1.9, cabinAt: 0.28 },
      // 泊在湾里
      { x: 9.5, z: 21.0, ry: 0.55, L: 6.6, beam: 1.15, hull: '#3f8a84', trim: '#f1ede2', bottom: '#7a2f2a', cabin: '#f1ede2', net: '#7f98a8', seed: 37, ph: 3.4 },
      // 另一条小的，泊在更南边
      { x: -2.5, z: 33.0, ry: 2.6, L: 4.6, beam: 0.9, F: 0.5, draft: 0.3, open: true, hull: '#e2b23f', trim: '#f1ede2', bottom: '#2f4a5f', seed: 51, ph: 5.0 }
    ];
    defs.forEach((d) => {
      const g = makeBoat(d, R);
      g.position.set(d.x, 0, d.z); g.rotation.order = 'YXZ'; g.rotation.y = d.ry;
      scene.add(g);
      const c = Math.cos(d.ry), s = Math.sin(d.ry), hl = d.L * 0.35;
      HB.tick.push((t) => {
        const hb = HB.waveHeight(d.x + c * hl, d.z - s * hl, t), hs = HB.waveHeight(d.x - c * hl, d.z + s * hl, t);
        const hp = HB.waveHeight(d.x + s * d.beam, d.z + c * d.beam, t), hq = HB.waveHeight(d.x - s * d.beam, d.z - c * d.beam, t);
        g.position.y = (hb + hs) * 0.42 + Math.sin(t * 0.7 + d.ph) * 0.012;
        g.rotation.z = Math.atan2(hb - hs, hl * 2) * 0.9;
        g.rotation.x = -Math.atan2(hp - hq, d.beam * 2) * 0.8 + Math.sin(t * 0.85 + d.ph) * 0.018;
      });
    });
    // 缆绳（静态，留了松弛量）
    const rope = (a, b, sag) => K.limb(B.plain, G.sag(V3(a[0], a[1], a[2]), V3(b[0], b[1], b[2]), sag, 8), 0.016, 0.016, 5, C('#c9b48a'));
    rope([-8.6, 0.72, 2.45], [-9.0, D + 0.45, 1.74], 0.12); rope([-2.4, 0.95, 2.6], [-3.0, D + 0.45, 1.74], 0.12);
    rope([-13.0, 0.75, 13.6], [-14.6, D + 0.4, 11.0], 0.2); rope([-13.0, 0.95, 20.6], [-14.6, D + 0.4, 20.5], 0.1);
    // 湾里的系泊浮筒
    HB.floatBall(K, 12.6, 0.05, 23.0, 0.32, R, '#e0703a'); HB.floatBall(K, -4.9, 0.03, 34.6, 0.26, R, '#ece8dc');

    // 出海的渔船：往东慢慢开，带一道尾迹
    (function () {
      const d = { L: 8.2, beam: 1.35, hull: '#f1ede2', trim: '#3f8a84', bottom: '#7a2f2a', cabin: '#f1ede2', net: '#c98248', seed: 77 };
      const g = makeBoat(d, R); g.rotation.order = 'YXZ'; scene.add(g);
      const wake = new THREE.Mesh(new THREE.PlaneGeometry(1, 1, 1, 12), new THREE.ShaderMaterial({
        transparent: true, depthWrite: false, uniforms: { uTime: { value: 0 } },
        vertexShader: `varying vec2 vUv; void main(){ vUv = uv; vec3 p = position; float t = 0.5 - p.y; p.x *= mix(1.6, 9.0, t); p.y *= 46.0;
          gl_Position = projectionMatrix*modelViewMatrix*vec4(p, 1.0); }`,
        fragmentShader: HB.glslNoise + `uniform float uTime; varying vec2 vUv;
          void main(){ float t = 1.0 - vUv.y; float e = abs(vUv.x - 0.5)*2.0;
            float a = (smoothstep(1.0, 0.55, e)*0.35 + smoothstep(0.35, 0.0, abs(e - 0.8))*0.5)*pow(1.0 - t, 1.6)*smoothstep(0.0, 0.04, t);
            a *= 0.55 + 0.45*vnoise(vec2(vUv.x*9.0, vUv.y*60.0 + uTime*2.0));
            gl_FragColor = vec4(vec3(0.78, 0.80, 0.84), a*0.8); }`
      }));
      wake.rotation.x = -Math.PI / 2; wake.rotation.z = -Math.PI / 2; wake.position.set(-27.0, 0.06, 0); wake.renderOrder = 2;
      const wg = new THREE.Group(); wg.add(wake); scene.add(wg);
      HB.tick.push((t) => {
        const x = 52 + (t * 0.42) % 420, z = -9 + Math.sin(t * 0.05) * 1.5;
        g.position.set(x, HB.waveHeight(x, z, t) * 0.8, z);
        g.rotation.z = Math.sin(t * 0.9) * 0.03 + 0.02; g.rotation.x = Math.sin(t * 0.7 + 1.0) * 0.035;
        wg.position.set(x, 0, z);
        wake.material.uniforms.uTime.value = t;
      });
    })();

    // 沙滩上扣着的两条舢板
    [[-21.5, -19.5, 0.5, '#3f6f9a'], [-23.2, -24.5, 2.1, '#c2553a']].forEach((d, i) => {
      const g = makeBoat({ L: 3.6, beam: 0.72, F: 0.42, draft: 0.2, open: true, gear: false, hull: d[3], trim: '#f1ede2', bottom: d[3], inner: '#d9d4c6', seed: 90 + i }, R);
      const y = HB.terrainH(d[0], d[1]);
      g.rotation.order = 'YXZ'; g.rotation.set(Math.PI + 0.12, d[2], 0.05); g.position.set(d[0], y + 0.5, d[1]);
      scene.add(g);
    });
  };
})();
