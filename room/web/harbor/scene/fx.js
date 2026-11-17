// 会动的小东西：盘旋的海鸥、礁石浪花、烟囱的烟、闪烁的航标灯
(function () {
  'use strict';
  const HB = window.HB, G = HB.geo;

  HB.buildFx = function (scene) {
    const R = HB.rng(606), C = HB.col;

    // ---- 海鸥：一个实例化网格，翅膀在顶点着色器里扇 ----
    (function () {
      const b = new HB.Batch(), wh = C('#f4f2ec'), gr = C('#8f99a4'), bk = C('#2a2d33');
      b.add(G.sphere(1, 8, 6), HB.M(0, 0, 0, 0, 0, 0, [0.045, 0.05, 0.2]), wh);
      b.add(G.sphere(0.04, 6, 5), HB.M(0, 0.015, 0.2), wh);
      b.add(G.cyl(0.002, 0.012, 0.05, 5), HB.M(0, 0.01, 0.235, 0, Math.PI / 2), C('#e0a030'));
      b.add(G.sphere(1, 6, 4), HB.M(0, 0, -0.22, 0, 0, 0, [0.045, 0.01, 0.08]), gr);
      for (const s of [-1, 1]) {
        const w = new THREE.PlaneGeometry(0.62, 0.17, 6, 1); w.rotateX(-Math.PI / 2);
        const P = w.attributes.position, col = new Float32Array(P.count * 3);
        for (let i = 0; i < P.count; i++) {
          const t = (P.getX(i) + 0.31) / 0.62;                      // 0 翅根 → 1 翅尖
          P.setXYZ(i, s * (0.04 + t * 0.62), 0.01, P.getZ(i) * (1 - 0.65 * t) - t * t * 0.11 + 0.03);
          const c = t > 0.82 ? bk : gr; col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b;
        }
        w.setAttribute('color', new THREE.BufferAttribute(col, 3));
        b.add(w, null, null);
      }
      const geo = b.geometry(), N = 16, ph = new Float32Array(N);
      for (let i = 0; i < N; i++) ph[i] = R();
      geo.setAttribute('aPhase', new THREE.InstancedBufferAttribute(ph, 1));
      const mat = new THREE.ShaderMaterial({
        vertexColors: true, side: THREE.DoubleSide,
        uniforms: { uTime: { value: 0 }, uSunDir: { value: HB.sunDir }, uSunCol: { value: HB.sunCol } },
        vertexShader: `attribute float aPhase; uniform float uTime; varying vec3 vC; varying vec3 vN;
          void main(){
            vec3 p = position; float w = max(abs(p.x) - 0.05, 0.0);
            float burst = smoothstep(-0.25, 0.35, sin(uTime*0.55 + aPhase*40.0));   // 扇一阵、滑一阵
            float fl = sin(uTime*7.0 + aPhase*6.283)*burst;
            p.y += w*(0.16 + fl*0.62) + w*w*fl*0.55;
            mat4 m = modelMatrix*instanceMatrix;
            vN = normalize(mat3(m)*normal); vC = color;
            gl_Position = projectionMatrix*viewMatrix*m*vec4(p, 1.0);
          }`,
        fragmentShader: `uniform vec3 uSunDir, uSunCol; varying vec3 vC; varying vec3 vN;
          void main(){ vec3 n = normalize(vN); if (!gl_FrontFacing) n = -n;
            vec3 l = ${HB.g3(HB.P.gullAmb)} + 0.10*n.y + uSunCol*max(dot(n, uSunDir), 0.0)*0.8;
            gl_FragColor = vec4(vC*l, 1.0); }`
      });
      const mesh = new THREE.InstancedMesh(geo, mat, N);
      mesh.frustumCulled = false; mesh.name = 'gulls'; scene.add(mesh);
      const centers = [[8, 23, -44], [8, 23, -44], [8, 23, -44], [8, 23, -44], [14, 15, -38], [14, 15, -38], [0, 13, 20], [0, 13, 20], [0, 13, 20], [-8, 11, 14],
        [4, 9, -6], [4, 9, -6], [-16, 12, -20], [22, 10, 6], [30, 14, -20], [-6, 16, 30]];
      const gs = centers.map((c, i) => ({ c: c, r: R.range(7, 20), w: R.sign() * R.range(0.22, 0.4), p: R() * 6.28, e: R.range(0.65, 1), hp: R() * 6.28 }));
      HB.tick.push((t) => {
        mat.uniforms.uTime.value = t;
        gs.forEach((g, i) => {
          const a = g.p + t * g.w, ca = Math.cos(a), sa = Math.sin(a);
          const x = g.c[0] + ca * g.r, z = g.c[2] + sa * g.r * g.e, y = g.c[1] + Math.sin(t * 0.31 + g.hp) * 1.6 + Math.sin(t * 0.13 + g.hp * 2) * 1.2;
          const vx = -sa * g.w, vz = ca * g.e * g.w;
          mesh.setMatrixAt(i, HB.M(x, y, z, Math.atan2(vx, vz), -Math.cos(t * 0.31 + g.hp) * 0.12, g.w > 0 ? 0.32 : -0.32, 1.15));
        });
        mesh.instanceMatrix.needsUpdate = true;
      });
    })();

    // ---- 粒子：浪花、浪后的水雾、烟 ----
    (function () {
      const pos = [], vel = [], par = [];
      HB.splash.forEach((s) => {
        const period = R.range(4.5, 8.0), off = R() * 10;
        for (let i = 0; i < 70; i++) {
          const a = R() * 6.28, sp = R.range(0.2, 1.7) * s.power;
          pos.push(s.x + R.range(-0.7, 0.7), s.y, s.z + R.range(-0.7, 0.7));
          vel.push(Math.cos(a) * sp - 0.5, R.range(2.6, 6.4) * s.power, Math.sin(a) * sp);
          par.push(off + R.range(0, 0.3), period, R.range(0.16, 0.42), 0);
        }
        for (let i = 0; i < 10; i++) {
          pos.push(s.x + R.range(-1, 1), s.y + R.range(0.3, 1.2), s.z + R.range(-1, 1));
          vel.push(R.range(-0.7, -0.2), R.range(0.25, 0.7), R.range(-0.3, 0.3));
          par.push(off + R.range(0.3, 0.9), period, R.range(1.6, 2.8), 2);
        }
      });
      HB.smoke.forEach((s) => {
        for (let i = 0; i < 26; i++) {
          pos.push(s.x + R.range(-0.05, 0.05), s.y, s.z + R.range(-0.05, 0.05));
          vel.push(R.range(-0.5, -0.25), R.range(0.6, 0.95), R.range(-0.12, 0.12));
          par.push(i / 26 * 9 + R.range(0, 0.3), 9, R.range(0.8, 1.25), 1);
        }
      });
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      geo.setAttribute('aVel', new THREE.Float32BufferAttribute(vel, 3));
      geo.setAttribute('aParam', new THREE.Float32BufferAttribute(par, 4));
      const uni = HB.partUni = { uTime: { value: 0 }, uScale: { value: 800 }, uSunCol: { value: HB.sunCol } };
      const mat = new THREE.ShaderMaterial({
        uniforms: uni, transparent: true, depthWrite: false,
        vertexShader: `attribute vec3 aVel; attribute vec4 aParam; uniform float uTime, uScale; varying float vAlpha; varying float vType;
          void main(){
            float t = mod(uTime + aParam.x, aParam.y); vec3 p = position; float alpha; float size;
            if (aParam.w < 0.5){
              float life = t/1.5;
              p += aVel*t + vec3(0.0, -4.9*t*t, 0.0);
              alpha = (1.0 - smoothstep(0.45, 1.0, life))*smoothstep(0.0, 0.05, life)*0.8;
              if (p.y < -0.05) alpha = 0.0;
              size = aParam.z*(0.6 + life*1.7);
            } else if (aParam.w < 1.5){
              float life = t/aParam.y;
              p += aVel*t + vec3(-0.3, 0.0, 0.1)*t*t*0.05 + vec3(sin(t*0.9 + aParam.x*3.0), 0.0, cos(t*0.7 + aParam.x*5.0))*0.04*t;
              alpha = smoothstep(0.0, 0.1, life)*(1.0 - smoothstep(0.3, 1.0, life))*0.5;
              size = aParam.z*(0.5 + life*3.4);
            } else {
              float life = t/3.2;
              p += aVel*t;
              alpha = smoothstep(0.0, 0.2, life)*(1.0 - smoothstep(0.3, 1.0, life))*0.2;
              size = aParam.z*(1.0 + life*2.0);
            }
            vec4 mv = viewMatrix*vec4(p, 1.0);
            gl_PointSize = min(size*uScale/max(-mv.z, 0.1), 220.0);
            gl_Position = projectionMatrix*mv; vAlpha = alpha; vType = aParam.w;
          }`,
        fragmentShader: `uniform vec3 uSunCol; varying float vAlpha; varying float vType;
          void main(){ float d = length(gl_PointCoord - 0.5)*2.0; float a = pow(max(1.0 - d, 0.0), 1.5)*vAlpha;
            vec3 c = (vType > 0.5 && vType < 1.5) ? ${HB.g3(HB.P.smoke)} + uSunCol*0.07 : ${HB.g3(HB.P.spray)} + uSunCol*0.15;
            gl_FragColor = vec4(c, a); }`
      });
      const pts = new THREE.Points(geo, mat); pts.frustumCulled = false; pts.renderOrder = 5; pts.name = 'particles';
      scene.add(pts);
      HB.tick.push((t) => { uni.uTime.value = t; });
    })();

    // ---- 航标灯：亮一下、灭几秒 ----
    HB.beacons.forEach((b) => {
      const base = C(b.color), mat = new THREE.MeshBasicMaterial({ color: 0x000000 });
      const m = new THREE.Mesh(G.sphere(0.085, 8, 6), mat); m.position.copy(b.pos);
      (b.parent || scene).add(m);
      HB.tick.push((t) => { const on = ((t + b.phase) % b.period) < 0.55; mat.color.copy(base).multiplyScalar(on ? 9 : 0.25); });
    });

    HB.lights.forEach((l) => scene.add(l));
  };
})();
