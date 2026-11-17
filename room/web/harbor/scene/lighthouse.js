// 北面岬角：红白条纹灯塔（灯室、围栏阳台、旋转光束）、守塔人小屋、礁石群
(function () {
  'use strict';
  const HB = window.HB, G = HB.geo;
  const V3 = (x, y, z) => new THREE.Vector3(x, y, z);

  HB.buildLighthouse = function (scene) {
    const B = HB.B, K = HB.kit(), R = HB.rng(505), C = HB.col;
    const LX = 8, LZ = -44, hT = HB.terrainH(LX, LZ);
    const k = K.sub(LX, hT - 0.25, LZ, 0);
    const TH = 13, rad = (y) => 1.6 + 0.78 * Math.pow(1 - y / TH, 1.6);

    // 塔基
    k.geo(B.rock, G.revolve([[0, -1.8], [3.0, -1.8], [3.0, 0.3], [2.85, 0.45], [2.3, 0.45]], 24), 0, 0, 0, C('#a59c8e'));
    // 塔身：六段红白相间，顶点色上色；接缝处放一对很近的点让分界干净
    const bands = 6, bh = TH / bands, pts = [];
    for (let i = 0; i <= bands; i++) {
      const y = i * bh;
      if (i > 0) pts.push([rad(y - 0.012), y - 0.012 + 0.45]);
      if (i < bands) { pts.push([rad(y + 0.012), y + 0.012 + 0.45]); pts.push([rad(y + bh * 0.33), y + bh * 0.33 + 0.45]); pts.push([rad(y + bh * 0.66), y + bh * 0.66 + 0.45]); }
    }
    const tg = G.revolve(pts, 36), P = tg.attributes.position, tc = new Float32Array(P.count * 3);
    const red = C('#b9402f'), wh = C('#f0ebde');
    for (let i = 0; i < P.count; i++) {
      const y = P.getY(i) - 0.45, bi = HB.clamp(Math.floor(y / bh), 0, bands - 1), c = (bi % 2 === 0) ? red : wh;
      const a = Math.atan2(P.getX(i), P.getZ(i));
      const grime = 0.86 + 0.14 * HB.noise2(a * 2.2, y * 0.45) - 0.22 * HB.smoothstep(1.6, 0, y);
      tc[i * 3] = c.r * grime; tc[i * 3 + 1] = c.g * grime; tc[i * 3 + 2] = c.b * grime;
    }
    tg.setAttribute('color', new THREE.BufferAttribute(tc, 3));
    k.geo(B.plaster, tg, 0, 0, 0, null, { uvOff: false });
    const top = TH + 0.45;

    // 围栏阳台
    k.geo(B.plaster, G.revolve([[1.6, top - 0.55], [1.78, top - 0.28], [2.55, top - 0.06], [2.62, top], [2.62, top + 0.12], [1.25, top + 0.12]], 32), 0, 0, 0, wh);
    const iron = C('#2b3338');
    for (let i = 0; i < 20; i++) {
      const a = i / 20 * Math.PI * 2;
      k.cyl(B.iron, 0.022, 0.022, 1.05, Math.sin(a) * 2.5, top + 0.12, Math.cos(a) * 2.5, iron, { seg: 6 });
    }
    for (const y of [0.42, 0.75, 1.08]) k.geo(B.iron, G.torus(2.5, y > 1 ? 0.032 : 0.02, 6, 48), 0, top + 0.12 + y, 0, iron, { rx: Math.PI / 2 });

    // 灯室：矮墙、玻璃、竖棂、红色穹顶、避雷针
    const ly = top + 0.12;
    k.geo(B.plaster, G.revolve([[1.3, ly], [1.3, ly + 0.7], [1.36, ly + 0.74], [1.2, ly + 0.78]], 28), 0, 0, 0, wh);
    for (let i = 0; i < 12; i++) {
      const a = i / 12 * Math.PI * 2;
      k.beam(B.iron, [Math.sin(a) * 1.24, ly + 0.76, Math.cos(a) * 1.24], [Math.sin(a) * 1.24, ly + 2.5, Math.cos(a) * 1.24], 0.05, 0.05, iron);
    }
    for (const y of [0.78, 2.48]) k.geo(B.iron, G.torus(1.24, 0.035, 6, 36), 0, ly + y, 0, iron, { rx: Math.PI / 2 });
    k.geo(B.metal, G.revolve([[1.3, ly + 2.5], [1.5, ly + 2.52], [1.52, ly + 2.6], [1.2, ly + 3.05], [0.55, ly + 3.5], [0.14, ly + 3.66], [0.14, ly + 3.8], [0.22, ly + 3.92], [0.12, ly + 4.04], [0, ly + 4.08]], 28), 0, 0, 0, C('#a83a2c'));
    k.cyl(B.iron, 0.012, 0.018, 1.0, 0, ly + 4.05, 0, iron, { seg: 5 });
    const glass = new THREE.Mesh(G.revolve([[1.2, ly + 0.78], [1.2, ly + 2.5]], 28), new THREE.MeshStandardMaterial({
      color: C('#bcd9e2'), transparent: true, opacity: 0.2, roughness: 0.05, depthWrite: false, envMapIntensity: 2.0, side: THREE.DoubleSide
    }));
    glass.applyMatrix4(k.p); glass.renderOrder = 3; scene.add(glass);
    // 灯：光束转到正对观察者时会闪一下
    const lensMat = new THREE.MeshStandardMaterial({ color: 0x222018, emissive: C('#ffe6b0'), emissiveIntensity: 6, roughness: 0.3 });
    const lens = new THREE.Mesh(G.revolve([[0, ly + 1.0], [0.3, ly + 1.02], [0.46, ly + 1.3], [0.5, ly + 1.62], [0.46, ly + 1.95], [0.3, ly + 2.22], [0, ly + 2.25]], 18), lensMat);
    lens.applyMatrix4(k.p); scene.add(lens);

    // 塔门、台阶、几扇小窗
    const gr = C('#2f5a52');
    k.box(B.paint, 1.2, 2.3, 0.3, 0, 0.45 + 1.15, rad(1) + 0.02, wh, { r: 0.04, grain: 'none' });
    k.box(B.paint, 0.9, 2.0, 0.12, 0, 0.45 + 1.02, rad(1) + 0.15, gr, { r: 0.02, grain: 'y' });
    k.geo(B.iron, G.sphere(0.04, 6, 5), 0.3, 0.45 + 1.0, rad(1) + 0.23, C('#c9a85a'));
    for (let i = 0; i < 3; i++) k.box(B.concrete, 1.6, 0.2, 0.36, 0, 0.36 - i * 0.2, rad(0) + 0.3 + i * 0.34, C('#c4bfb2'), { r: 0.02, grain: 'none' });
    [[4.6, 0.0], [7.6, 1.0], [10.4, -0.7]].forEach((w) => {
      const s = k.sub(0, 0.45 + w[0], 0, w[1]), r = rad(w[0]);
      s.box(B.paint, 0.62, 0.95, 0.3, 0, 0, r - 0.06, wh, { r: 0.03, grain: 'none' });
      s.box(B.glass, 0.42, 0.72, 0.04, 0, 0, r + 0.09, C('#1b2832'), { r: 0 });
    });

    // 旋转光束：两道相对的锥形光
    const beamMat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
      vertexShader: `varying float vA; varying vec3 vN; varying vec3 vV;
        void main(){ vA = 1.0 - uv.y; vec4 mv = modelViewMatrix*vec4(position, 1.0); vN = normalize(normalMatrix*normal); vV = normalize(-mv.xyz); gl_Position = projectionMatrix*mv; }`,
      fragmentShader: `varying float vA; varying vec3 vN; varying vec3 vV;
        void main(){ float f = pow(abs(dot(normalize(vN), normalize(vV))), 1.6);
          float a = f*pow(1.0 - vA, 1.7)*(0.3 + 0.7*smoothstep(0.0, 0.04, vA));
          gl_FragColor = vec4(vec3(1.0, 0.88, 0.66)*a*${(0.30 * HB.P.beam).toFixed(3)}, 1.0); }`
    });
    const beams = new THREE.Group();
    for (const s of [1, -1]) {
      const cg = new THREE.CylinderGeometry(0.4, 8.5, 150, 28, 1, true);
      cg.translate(0, -75, 0); cg.rotateZ(s * Math.PI / 2);
      const m = new THREE.Mesh(cg, beamMat); m.frustumCulled = false; m.renderOrder = 4; beams.add(m);
    }
    const lensPos = V3(0, ly + 1.62, 0).applyMatrix4(k.p);
    beams.position.copy(lensPos); scene.add(beams);
    const toCam = new THREE.Vector3();
    HB.tick.push((t) => {
      const a = t * 0.5 + 0.9; beams.rotation.y = a;
      toCam.copy(HB.camera.position).sub(lensPos); toCam.y = 0; toCam.normalize();
      const d = Math.abs(toCam.x * Math.cos(a) - toCam.z * Math.sin(a));
      lensMat.emissiveIntensity = 6 + 60 * Math.pow(d, 400);
    });

    // ---- 守塔人小屋：白墙红瓦，窗亮着，烟囱冒烟 ----
    const hx = -3.6, hz = -45.4;
    HB.cottage(K, { x: hx, z: hz, ry: -Math.PI / 2 + 0.2, w: 5.2, l: 7.0, h: 2.9, pitch: 0.66, wall: '#f3efe4', roof: '#b9503c', door: '#2f5a52',
      shutter: '#2f5a52', style: 'plaster', chimney: true, smoke: true, lit: 0.95, chimAt: -0.22, doorAt: 0.18 }, R);
    // 连到塔的矮廊
    K.box(B.plaster, 5.6, 2.1, 1.7, 2.6, hT + 0.9, -45.0, C('#f3efe4'), { r: 0.04, grain: 'none', ry: 0.07 });
    K.geo(B.roof, G.rbox(5.8, 0.1, 2.2, 0.03, { grain: 'x' }), 2.6, hT + 2.05, -44.9, C('#b9503c'), { rx: 0.2, ry: 0.07 });
    // 屋前一道干垒石墙
    for (let i = 0; i < 15; i++) {
      const x = -9.5 + i * 1.02, z = -40.3 + Math.sin(i * 0.5) * 0.4, y = HB.terrainH(x, z);
      K.geo(B.rock, HB.rockGeo(R), x, y + 0.22, z, C('#a39a8c').multiplyScalar(R.range(0.85, 1.1)), { s: [0.56, 0.42, 0.44], ry: R() * 6 });
    }
    // 岬角上的几棵松
    HB.pine(K, -11.5, -46.5, 6.2, R, 2.9); HB.pine(K, -15.5, -43.5, 5.4, R, 3.3); HB.pine(K, -19.5, -47.5, 6.8, R, 3.0);
    HB.pine(K, 14.2, -46.8, 4.2, R, 3.4);

    // ---- 礁石群 ----
    const rc = () => C('#8a8279').multiplyScalar(R.range(0.75, 1.1));
    let n = 0;
    for (let i = 0; i < 3000 && n < 85; i++) {
      const x = R.range(-34, 30), z = R.range(-63, -27), h = HB.terrainH(x, z);
      if (h < -1.7 || h > 1.6 || !HB.isCape(x, z)) continue;
      const s = R.range(0.6, 1.7) * (x > 12 ? 1.5 : 1) * (R() < 0.12 ? 1.8 : 1);
      K.geo(B.rock, HB.rockGeo(R), x, h + s * 0.12, z, rc(), { s: [s * R.range(0.8, 1.3), s * R.range(0.55, 0.95), s * R.range(0.8, 1.3)], ry: R() * 6, rx: R.range(-0.3, 0.3), tide: 0.7 });
      n++;
    }
    // 崖壁上嵌着的大石头：让岬角的轮廓有起伏，不是一面光坡
    n = 0;
    for (let i = 0; i < 4000 && n < 90; i++) {
      const x = R.range(-40, 26), z = R.range(-62, -28), h = HB.terrainH(x, z);
      if (h < 1.2 || h > 7.6 || !HB.isCape(x, z)) continue;
      const slope = Math.hypot(HB.terrainH(x + 0.6, z) - HB.terrainH(x - 0.6, z), HB.terrainH(x, z + 0.6) - HB.terrainH(x, z - 0.6)) / 1.2;
      if (slope < 0.55) continue;
      const s = R.range(1.1, 2.6);
      K.geo(B.rock, HB.rockGeo(R), x, h - s * 0.25, z, rc(), { s: [s * R.range(0.9, 1.4), s * R.range(0.7, 1.1), s * R.range(0.9, 1.4)], ry: R() * 6, rx: R.range(-0.4, 0.4), rz: R.range(-0.4, 0.4) });
      n++;
    }
    // 岬角尖外面的几块大礁石
    [[27, -41, 3.4, 3.0], [31.5, -47, 3.0, 4.4], [24.5, -52.5, 3.2, 2.4], [34, -37.5, 2.2, 1.8], [19.5, -32.0, 2.4, 1.5], [29.5, -56, 2.6, 1.9], [37.5, -44, 1.8, 1.3], [14, -30.2, 1.9, 1.1]]
      .forEach((d) => K.geo(B.rock, HB.rockGeo(R), d[0], d[3] * 0.25 - 0.3, d[1], rc(), { s: [d[2], d[3], d[2] * R.range(0.8, 1.2)], ry: R() * 6, tide: 0.8 }));
    // 浪花打在哪几块礁石上（朝外海的一面）
    [[28.6, -40.2], [33.2, -46.2], [26.0, -53.4], [35.2, -37.0], [20.8, -31.0], [31.0, -56.6], [15.2, -29.2], [38.6, -43.6]].forEach((p, i) =>
      HB.splash.push({ x: p[0], y: 0.15, z: p[1], power: i < 3 ? 1.25 : 0.85 }));
  };
})();
