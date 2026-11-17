// 海面：起伏的浪、菲涅尔、镜面反射（另渲一遍倒影）、朝阳反光带、岸边泡沫
(function () {
  'use strict';
  const HB = window.HB;

  HB.buildWater = function (scene) {
    // 一圈圈往外放大的网格：脚下密，海平线稀
    const seg = 128, rings = [0];
    for (let r = 0.6; r < 7000; r *= 1.05) rings.push(r);
    rings.push(9000);
    const pos = [], idx = [];
    pos.push(0, 0, 0);
    for (let i = 1; i < rings.length; i++) for (let j = 0; j < seg; j++) {
      const a = j / seg * Math.PI * 2;
      pos.push(Math.cos(a) * rings[i], 0, Math.sin(a) * rings[i]);
    }
    for (let j = 0; j < seg; j++) idx.push(0, 1 + (j + 1) % seg, 1 + j);
    for (let i = 1; i < rings.length - 1; i++) for (let j = 0; j < seg; j++) {
      const a = 1 + (i - 1) * seg + j, b = 1 + (i - 1) * seg + (j + 1) % seg, c = a + seg, d = b + seg;
      idx.push(a, b, c, b, d, c);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setIndex(idx);

    const uni = HB.waterUni = {
      uTime: { value: 0 }, uSunDir: { value: HB.sunDir }, uSunCol: { value: HB.sunCol },
      tMirror: { value: null }, tNormal: { value: HB.tex.water }, tHeight: { value: HB.heightTex },
      uHRect: { value: HB.heightRect }, uMirrorVP: { value: new THREE.Matrix4() }
    };
    HB.tex.water.repeat.set(1, 1);
    const mat = new THREE.ShaderMaterial({
      uniforms: uni,
      vertexShader: `uniform float uTime; varying vec3 vW;
        ${HB.waveGLSL}
        void main(){
          vec4 w = modelMatrix*vec4(position, 1.0);
          w.y += waveH(w.xz, uTime)*(1.0 - smoothstep(150.0, 500.0, length(w.xz)));
          vW = w.xyz;
          gl_Position = projectionMatrix*viewMatrix*w;
        }`,
      fragmentShader: `
        uniform sampler2D tMirror, tNormal, tHeight;
        uniform mat4 uMirrorVP; uniform vec3 uSunDir, uSunCol; uniform float uTime; uniform vec4 uHRect;
        varying vec3 vW;
        ${HB.glslNoise}
        ${HB.waveGLSL}
        void main(){
          vec3 V = cameraPosition - vW; float dist = length(V); V /= dist;
          vec2 p = vW.xz;
          float wf = 1.0 - smoothstep(150.0, 500.0, length(p));
          vec2 g = waveGrad(p, uTime)*wf;
          vec2 n1 = texture2D(tNormal, p*0.110 + uTime*vec2(0.012, 0.020)).xy*2.0 - 1.0;
          vec2 n2 = texture2D(tNormal, p*0.031 + uTime*vec2(-0.010, 0.006) + 0.37).xy*2.0 - 1.0;
          vec2 n3 = texture2D(tNormal, p*0.430 + uTime*vec2(0.030, -0.035)).xy*2.0 - 1.0;
          vec2 dn = n1*0.55 + n2*0.80 + n3*0.30*(1.0 - smoothstep(10.0, 60.0, dist));
          vec3 N = normalize(vec3(-g.x - dn.x*0.24, 1.0, -g.y - dn.y*0.24));

          // 水深（来自地形高度图），范围外当深水
          vec2 huv = (p - uHRect.xy)*uHRect.zw;
          float inH = step(0.0, huv.x)*step(huv.x, 1.0)*step(0.0, huv.y)*step(huv.y, 1.0);
          float th = texture2D(tHeight, huv).r*8.0 - 6.0;
          float depth = mix(6.0, max(-th, 0.0), inH);

          // 水体颜色：深处冷蓝，浅处透出沙色
          float sh = exp(-depth*0.85);
          vec3 body = mix(${HB.g3(HB.P.water[0])}, ${HB.g3(HB.P.water[1])}, sh);
          body += vec3(0.30, 0.24, 0.14)*sh*sh*0.55;

          // 倒影：用镜像相机渲出来的那张图，按水面法线扰动
          vec4 mc = uMirrorVP*vec4(vW.x, 0.0, vW.z, 1.0);
          vec2 muv = mc.xy/mc.w*0.5 + 0.5;
          vec2 dv = (viewMatrix*vec4(N.x, 0.0, N.z, 0.0)).xy;
          muv += dv*vec2(-0.055, 0.09);
          vec3 refl = texture2D(tMirror, clamp(muv, 0.002, 0.998)).rgb;

          float ndv = max(dot(N, V), 0.0);
          float F = 0.02 + 0.98*pow(1.0 - ndv, 5.0);
          vec3 col = mix(body, refl, F);

          // 朝阳在水面上的反光带（按海面坡度分布算，远处自然拉成一长条）
          vec3 Hh = normalize(uSunDir + V);
          float ndh = max(dot(N, Hh), 1e-3);
          float t2 = (1.0 - ndh*ndh)/(ndh*ndh);
          float s2 = mix(0.0032, 0.022, smoothstep(12.0, 380.0, dist));
          float D = exp(-t2/s2)/(3.14159*s2*ndh*ndh*ndh*ndh);
          float Fh = 0.02 + 0.98*pow(1.0 - max(dot(V, Hh), 0.0), 5.0);
          col += min(uSunCol*D*Fh/(4.0*max(ndv, 0.09))*${HB.P.spec.toFixed(3)}, vec3(48.0));

          // 岸边泡沫：一条来回涨落的白边 + 外面一圈碎沫
          float lap = sin(uTime*0.8 + p.x*0.25 + p.y*0.18)*0.5 + 0.5;
          float fn = vnoise(p*3.1 + uTime*0.3);
          float foam = smoothstep(0.34, 0.0, depth - 0.10 - 0.16*lap)*(0.5 + 0.5*fn);
          foam += smoothstep(0.26, 0.0, abs(depth - 0.55 - 0.25*lap))*smoothstep(0.5, 0.78, vnoise(p*2.2 - uTime*0.15))*0.6;
          foam *= inH;
          col = mix(col, ${HB.g3(HB.P.foam)} + uSunCol*0.20, clamp(foam, 0.0, 1.0)*0.9);

          gl_FragColor = vec4(col, 1.0);
        }`
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.frustumCulled = false; mesh.name = 'water';
    scene.add(mesh);
    HB.water = mesh;
    HB.tick.push((t) => { uni.uTime.value = t; });

    // 镜像相机：把主相机关于 y=0 翻下去
    const mc = HB.mirrorCam = new THREE.PerspectiveCamera();
    const fwd = new THREE.Vector3(), up = new THREE.Vector3(), tgt = new THREE.Vector3();
    HB.updateMirror = function (cam) {
      cam.getWorldDirection(fwd);
      up.set(0, 1, 0).applyQuaternion(cam.quaternion);
      mc.position.set(cam.position.x, -cam.position.y, cam.position.z);
      mc.up.set(up.x, -up.y, up.z);
      tgt.set(mc.position.x + fwd.x, mc.position.y - fwd.y, mc.position.z + fwd.z);
      mc.lookAt(tgt);
      mc.projectionMatrix.copy(cam.projectionMatrix);
      mc.projectionMatrixInverse.copy(cam.projectionMatrixInverse);
      mc.updateMatrixWorld(true);
      mc.matrixWorldInverse.copy(mc.matrixWorld).invert();
      uni.uMirrorVP.value.multiplyMatrices(mc.projectionMatrix, mc.matrixWorldInverse);
    };
  };
})();
