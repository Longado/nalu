// 地形：西岸（码头 + 沙滩 + 山坡）、北边岬角、南岸；远山剪影、远处小岛、山上的树
// 坐标：+x 东，-z 北，海平面 y=0，观察者在原点附近的栈桥上
(function () {
  'use strict';
  const HB = window.HB;
  const ss = HB.smoothstep, lerp = HB.lerp, n2 = HB.noise2, sat = HB.sat;

  function smax(a, b, k) { const h = Math.max(k - Math.abs(a - b), 0) / k; return Math.max(a, b) + h * h * k * 0.25; }
  function segDist(x, z, ax, az, bx, bz) {
    const dx = bx - ax, dz = bz - az;
    const t = HB.clamp(((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz), 0, 1);
    return Math.hypot(x - ax - dx * t, z - az - dz * t);
  }
  // 西岸岸线的 x：码头段是直的，往北凹进去一小段沙滩
  function coastX(z) {
    if (z < -10) {
      const t = HB.clamp((-10 - z) / 24, 0, 1);
      return -15.2 - 6.5 * Math.sin(Math.PI * t) - Math.max(0, -34 - z) * 0.25 + (1 - t) * 0.0;
    }
    return -15.2;
  }
  const quayW = (z) => ss(-12.5, -9.5, z) * (1 - ss(42, 46, z));
  function hills(d, x, z) {   // 离岸 d 米处的山坡
    const e = Math.max(0, d - 15);
    return 34 * (1 - Math.exp(-e / 60)) + 55 * ss(90, 330, d)
      + n2(x / 38, z / 38) * 6 * ss(20, 80, d) + n2(x / 110 + 5, z / 110) * 22 * ss(60, 200, d)
      + n2(x / 9, z / 9) * 0.5 * ss(16, 40, d);
  }
  function westH(x, z) {
    const d = coastX(z) - x, q = quayW(z);
    if (d < 0) {
      const o = -d;
      return Math.max(-9, lerp(-0.06 * o - 0.004 * o * o, -2.6 - 0.05 * o, q));
    }
    const beach = Math.min(d * 0.13, 1.25) + ss(9, 15, d) * 0.3;
    return lerp(beach, 1.0, q) + hills(d, x, z) + ss(13, 16, d) * 0.1 * q;
  }
  function capeH(x, z) {
    const d = segDist(x, z, -44, -46, 13, -44);
    const rough = n2(x / 7 + 3, z / 7) * 1.6 + n2(x / 2.3, z / 2.3 + 9) * 0.5;
    const prof = 1 - ss(4.5, 17.5, d + rough * 1.3);
    return -6.5 + 15.1 * prof + rough * 0.35 * ss(5, 9, d);
  }
  const southShore = (x) => 50 + 0.45 * Math.max(0, x + 24) + n2(x / 15, 3.3) * 2.5;
  function southH(x, z) {
    const d = z - southShore(x);
    if (d < 0) return Math.max(-9, d * 0.1);
    return Math.min(d, 6) * 0.3 + hills(d + 9, x, z) * 0.9;
  }
  HB.terrainH = function (x, z) {
    let h = smax(smax(westH(x, z), capeH(x, z), 2.5), southH(x, z), 2.5);
    // 地形网格边缘处让陆地缓缓落回海里，不留断面
    const e = Math.max(ss(250, 325, Math.abs(z)), ss(-360, -425, x));
    if (h > -1) h = lerp(h, -1, e);
    return h;
  };
  HB.isCape = (x, z) => capeH(x, z) > westH(x, z) - 0.5 && capeH(x, z) > southH(x, z);

  HB.buildTerrain = function (scene) {
    // ---- 主地形：一张中间密、四周疏的网格 ----
    const N = 300, V = N + 1;
    const warp = (u) => u * (0.25 + 0.75 * u * u);
    const pos = new Float32Array(V * V * 3), uv = new Float32Array(V * V * 2), col = new Float32Array(V * V * 3);
    const idx = new Uint32Array(N * N * 6);
    for (let j = 0; j < V; j++) for (let i = 0; i < V; i++) {
      const u = i / N * 2 - 1, v = j / N * 2 - 1;
      const x = -12 + (u < 0 ? 418 : 140) * warp(u), z = 330 * warp(v);
      const k = j * V + i;
      pos[k * 3] = x; pos[k * 3 + 1] = HB.terrainH(x, z); pos[k * 3 + 2] = z;
      uv[k * 2] = x; uv[k * 2 + 1] = z;
    }
    let q = 0;
    for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
      const a = j * V + i, b = a + 1, c = a + V, d = c + 1;
      idx[q++] = a; idx[q++] = c; idx[q++] = b; idx[q++] = b; idx[q++] = c; idx[q++] = d;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    geo.setIndex(new THREE.BufferAttribute(idx, 1));
    geo.computeVertexNormals();
    const nor = geo.attributes.normal.array;
    const C = HB.col, sand = C('#dcc79d'), wet = C('#8f7a5e'), g1 = C('#6d8a43'), g2 = C('#8fa055'), dry = C('#a89c62'),
      forest = C('#3d5c36'), rock = C('#8d847a'), rockD = C('#5a544d'), road = C('#7d776e'), tmp = new THREE.Color();
    for (let k = 0; k < V * V; k++) {
      const x = pos[k * 3], h = pos[k * 3 + 1], z = pos[k * 3 + 2], ny = nor[k * 3 + 1];
      const a = n2(x / 6, z / 6), b = n2(x / 23 + 7, z / 23), cape = HB.isCape(x, z);
      const dW = coastX(z) - x;
      tmp.copy(g1).lerp(g2, sat(0.5 + a * 0.9)).lerp(dry, sat(b * 1.3) * 0.55);
      tmp.lerp(forest, ss(45, 120, Math.max(dW, (z - southShore(x)) * 1.6)) * (0.65 + 0.35 * sat(0.5 + b)));
      if (x > -31.6 && x < -27.0 && z > -14 && z < 47) tmp.lerp(road, 0.9);
      if (!cape) {
        const sm = (1 - ss(1.25, 2.0, h)) * (1 - quayW(z) * ss(-16.5, -15.5, x)) * ss(0.55, 0.8, ny);
        tmp.lerp(sand, sm);
        tmp.lerp(wet, sm * (1 - ss(0.05, 0.5, h)) * 0.85);
      }
      let rk = ss(0.80, 0.60, ny);
      if (cape) rk = Math.max(rk, 1 - ss(6.9, 8.1, h) * 0.9);
      tmp.lerp(rockD.clone().lerp(rock, sat(0.5 + a * 1.2)), rk);
      if (h < 0.7 && rk > 0.3) tmp.multiplyScalar(lerp(0.42, 1, ss(0.0, 0.7, h)));
      tmp.multiplyScalar(0.92 + 0.16 * n2(x / 2.1 + 40, z / 2.1));
      col[k * 3] = tmp.r; col[k * 3 + 1] = tmp.g; col[k * 3 + 2] = tmp.b;
    }
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    const T = HB.tex.ground;
    const mat = new THREE.MeshStandardMaterial({
      vertexColors: true, map: T.map, normalMap: T.normalMap, normalScale: new THREE.Vector2(0.9, 0.9), roughness: 0.96, metalness: 0
    });
    // 三向投影贴图：平地用地面纹理，陡坡换成岩石纹理，从侧面投上去，纹理不会被拉成条
    mat.onBeforeCompile = (sh) => {
      sh.uniforms.tRock = { value: HB.tex.rock.map };
      sh.vertexShader = 'varying vec3 vTriP; varying vec3 vTriN;\n' + sh.vertexShader.replace('#include <begin_vertex>',
        '#include <begin_vertex>\n vTriP = position; vTriN = normal;');
      sh.fragmentShader = 'uniform sampler2D tRock; varying vec3 vTriP; varying vec3 vTriN;\n' + sh.fragmentShader
        .replace('#include <map_fragment>', `
          vec3 triW = pow(abs(normalize(vTriN)), vec3(5.0)); triW /= (triW.x + triW.y + triW.z);
          vec3 triG = texture2D(map, vTriP.xz*0.2).rgb;
          vec3 triR = texture2D(tRock, vTriP.zy*0.27).rgb*triW.x + texture2D(tRock, vTriP.xy*0.27).rgb*triW.z;
          diffuseColor.rgb *= triG*triW.y + triR*1.55;`)
        .replace('#include <normal_fragment_maps>', '#include <normal_fragment_maps>\n normal = normalize(mix(geometryNormal, normal, triW.y));');
    };
    const mesh = new THREE.Mesh(geo, mat);
    mesh.castShadow = true; mesh.receiveShadow = true; mesh.name = 'terrain';
    scene.add(mesh);

    // ---- 给水面用的高度图（岸边泡沫、浅水颜色）----
    const HS = 256, hx0 = -84, hz0 = -96, hw = 192;
    const hd = new Uint8Array(HS * HS);
    for (let j = 0; j < HS; j++) for (let i = 0; i < HS; i++) {
      const h = HB.terrainH(hx0 + (i + 0.5) / HS * hw, hz0 + (j + 0.5) / HS * hw);
      hd[j * HS + i] = (HB.clamp(h, -6, 2) + 6) / 8 * 255;
    }
    const ht = new THREE.DataTexture(hd, HS, HS, THREE.RedFormat, THREE.UnsignedByteType);
    ht.magFilter = ht.minFilter = THREE.LinearFilter; ht.needsUpdate = true;
    HB.heightTex = ht; HB.heightRect = new THREE.Vector4(hx0, hz0, 1 / hw, 1 / hw);

    // ---- 远山：两层剪影，从北经西到南围半圈 ----
    function ridge(radius, a0, a1, hMax, seed, color) {
      const n = 110, p = [], c = [], id = [];
      for (let i = 0; i <= n; i++) {
        const t = i / n, ang = (a0 + (a1 - a0) * t) * Math.PI / 180;
        const taper = ss(0, 0.12, t) * ss(1, 0.88, t);
        const h = hMax * taper * (0.42 + 0.58 * Math.abs(HB.fbm2(t * 7 + seed, seed * 1.7, 4)) * 1.9) + 2;
        const r = radius * (1 + 0.06 * n2(t * 5 + seed, 2.2));
        const sx = Math.sin(ang), cz = -Math.cos(ang);
        const rows = [[r, -3, 1.0], [r + h * 0.7, h * 0.55, 0.92], [r + h * 1.5, h, 0.8]];
        for (const w of rows) { p.push(sx * w[0], w[1], cz * w[0]); c.push(color.r * w[2], color.g * w[2], color.b * w[2]); }
        if (i < n) { const a = i * 3; id.push(a, a + 3, a + 1, a + 1, a + 3, a + 4, a + 1, a + 4, a + 2, a + 2, a + 4, a + 5); }
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3));
      g.setAttribute('color', new THREE.Float32BufferAttribute(c, 3));
      g.setIndex(id); g.computeVertexNormals();
      const m = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1, side: THREE.DoubleSide }));
      m.name = 'ridge'; scene.add(m);
    }
    ridge(560, 196, 344, 120, 3.1, C('#4c6650'));
    ridge(1050, 150, 392, 250, 8.4, C('#5b6f7c'));
    ridge(1700, 120, 420, 330, 15.2, C('#6f8296'));

    // ---- 远处小岛（东面海上）----
    const R = HB.rng(4401), ib = new HB.Batch();
    const isl = [[58, 900, 170, 46], [84, 1500, 260, 70], [97, 1150, 120, 34], [118, 780, 150, 40], [139, 1300, 240, 64], [28, 1250, 220, 58], [163, 1000, 180, 50]];
    isl.forEach((d, i) => {
      const a = d[0] * Math.PI / 180;
      const g = HB.geo.rock(40 + i * 3.3, 3, { amp: 0.32, freq: 1.1, uv: 30 });
      ib.add(g, HB.M(Math.sin(a) * d[1], -d[3] * 0.25, -Math.cos(a) * d[1], R() * 6, 0, 0, [d[2], d[3], d[2] * R.range(0.45, 0.7)]), C('#566b52'));
    });
    const im = ib.mesh(HB.mat.rock, { cast: false }); im.name = 'islands'; scene.add(im);

    // ---- 山上的树：远处用一团一团的树冠 ----
    const blob = HB.geo.rock(5.5, 1, { amp: 0.3, freq: 1.6, uv: 4, shade: true });
    const spots = [];
    const R2 = HB.rng(4402);
    for (let i = 0; i < 14000 && spots.length < 2300; i++) {
      const x = R2.range(-400, 125), z = R2.range(-310, 320);
      const h = HB.terrainH(x, z);
      if (h < 2.6) continue;
      const dW = coastX(z) - x, dS = z - southShore(x);
      const dens = Math.max(ss(26, 70, dW), ss(5, 26, dS)) * (0.6 + 0.6 * n2(x / 40 + 9, z / 40));
      if (R2() > dens) continue;
      if (dW < 62 && dW > 12 && z > -34 && z < 50 && R2() < 0.8) continue;   // 村子里留空地
      if (HB.isCape(x, z)) continue;
      spots.push([x, h, z]);
    }
    const inst = new THREE.InstancedMesh(blob, HB.mat.foliage, spots.length);
    const m4 = new THREE.Matrix4(), cc = new THREE.Color(), greens = [C('#3f6238'), C('#4d7341'), C('#35553a'), C('#5c7f45'), C('#70893f')];
    spots.forEach((s, i) => {
      const far = Math.hypot(s[0], s[2]);
      const sz = R2.range(2.0, 3.8) * (1 + ss(120, 380, far) * 1.5);
      m4.copy(HB.M(s[0], s[1] + sz * 0.45, s[2], R2() * 6.28, 0, 0, [sz, sz * R2.range(0.85, 1.35), sz]));
      inst.setMatrixAt(i, m4);
      cc.copy(R2.pick(greens)).multiplyScalar(R2.range(0.8, 1.15));
      inst.setColorAt(i, cc);
    });
    inst.castShadow = false; inst.receiveShadow = true; inst.name = 'forest';
    scene.add(inst);
  };
})();
