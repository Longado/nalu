// 渲染流程：阴影 → 水面倒影 → 主画面 → AO → 泛光 → 合成（景深、薄雾、调色）→ 抗锯齿 + 颗粒 + 暗角
// 这一版 three 没有非模块的后期组件，这里全部自己写
(function () {
  'use strict';
  const HB = window.HB;

  HB.initPost = function (renderer, scene, camera) {
    const VS = 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }';
    const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), null); quad.frustumCulled = false;
    const qScene = new THREE.Scene(); qScene.add(quad);
    const qCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    const pass = (frag, uniforms) => new THREE.ShaderMaterial({ vertexShader: VS, fragmentShader: frag, uniforms: uniforms, depthTest: false, depthWrite: false });
    const run = (mat, target) => { quad.material = mat; renderer.setRenderTarget(target); renderer.render(qScene, qCam); };
    const rt = (type, depth) => {
      const t = new THREE.WebGLRenderTarget(4, 4, { type: type, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, depthBuffer: !!depth });
      t.texture.generateMipmaps = false; return t;
    };
    const HF = THREE.HalfFloatType, UB = THREE.UnsignedByteType;

    const rtScene = rt(HF, true);
    rtScene.depthTexture = new THREE.DepthTexture(4, 4);
    const rtMirror = rt(HF, true), rtAO = rt(UB), rtAO2 = rt(UB), rtLDR = rt(UB);
    const D = []; for (let i = 0; i < 6; i++) D.push(rt(HF));       // 逐级缩小：1/2 … 1/64
    const U = []; for (let i = 0; i < 3; i++) U.push(rt(HF));       // 逐级放大回 1/8

    const mDown = pass(`uniform sampler2D tMap; uniform vec2 uTexel; uniform float uThr; varying vec2 vUv;
      vec3 s(vec2 o){ return texture2D(tMap, vUv + o*uTexel).rgb; }
      void main(){
        vec3 c = (s(vec2(0.0))*4.0 + s(vec2(-1.0)) + s(vec2(1.0, -1.0)) + s(vec2(-1.0, 1.0)) + s(vec2(1.0)))/8.0;
        c = min(c, vec3(60.0));
        if (uThr > 0.0){ float l = max(c.r, max(c.g, c.b)); c *= max(l - uThr, 0.0)/max(l, 1e-4); }
        gl_FragColor = vec4(c, 1.0); }`, { tMap: { value: null }, uTexel: { value: new THREE.Vector2() }, uThr: { value: 0 } });
    const mUp = pass(`uniform sampler2D tMap, tAdd; uniform vec2 uTexel; varying vec2 vUv;
      vec3 s(vec2 o){ return texture2D(tMap, vUv + o*uTexel).rgb; }
      void main(){
        vec3 c = (s(vec2(-2.0, 0.0)) + s(vec2(2.0, 0.0)) + s(vec2(0.0, -2.0)) + s(vec2(0.0, 2.0))
          + (s(vec2(-1.0)) + s(vec2(1.0, -1.0)) + s(vec2(-1.0, 1.0)) + s(vec2(1.0)))*2.0)/12.0;
        gl_FragColor = vec4(c + texture2D(tAdd, vUv).rgb, 1.0); }`, { tMap: { value: null }, tAdd: { value: null }, uTexel: { value: new THREE.Vector2() } });

    const mAO = pass(`uniform sampler2D tDepth; uniform mat4 uProjInv; uniform vec2 uRes; uniform float uProjScale; varying vec2 vUv;
      vec3 vp(vec2 uv){ float d = texture2D(tDepth, uv).x; vec4 v = uProjInv*vec4(uv*2.0 - 1.0, d*2.0 - 1.0, 1.0); return v.xyz/v.w; }
      void main(){
        float d0 = texture2D(tDepth, vUv).x;
        if (d0 >= 0.99999){ gl_FragColor = vec4(1.0); return; }
        vec2 tx = 1.0/uRes; vec3 P = vp(vUv);
        vec3 pr = vp(vUv + vec2(tx.x, 0.0)) - P, pl = P - vp(vUv - vec2(tx.x, 0.0));
        vec3 pu = vp(vUv + vec2(0.0, tx.y)) - P, pd = P - vp(vUv - vec2(0.0, tx.y));
        vec3 n = normalize(cross(abs(pr.z) < abs(pl.z) ? pr : pl, abs(pu.z) < abs(pd.z) ? pu : pd));
        float R = 0.75, rpx = clamp(R*uProjScale/-P.z, 3.0, 46.0);
        float rot = fract(52.9829189*fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))))*6.2832;
        float occ = 0.0;
        for (int i = 0; i < 10; i++){
          float fi = float(i) + 0.5, a = rot + fi*2.39996, r = rpx*sqrt(fi/10.0);
          vec3 v = vp(vUv + vec2(cos(a), sin(a))*r*tx) - P;
          float d2 = dot(v, v);
          occ += max(dot(n, v)/sqrt(d2 + 1e-5) - 0.12, 0.0)/(1.0 + d2/(R*R));
        }
        gl_FragColor = vec4(vec3(clamp(1.0 - occ/10.0*2.6, 0.0, 1.0)), 1.0); }`,
      { tDepth: { value: null }, uProjInv: { value: null }, uRes: { value: new THREE.Vector2() }, uProjScale: { value: 1 } });
    const mAOBlur = pass(`uniform sampler2D tMap, tDepth; uniform vec2 uTexel; uniform float uNear, uFar; varying vec2 vUv;
      float lin(float d){ return uNear*uFar/(uFar - d*(uFar - uNear)); }
      void main(){
        float z0 = lin(texture2D(tDepth, vUv).x), s = 0.0, w = 0.0;
        for (int y = -1; y <= 2; y++) for (int x = -1; x <= 2; x++){
          vec2 uv = vUv + (vec2(float(x), float(y)) - 0.5)*uTexel;
          float k = 1.0/(1.0 + abs(lin(texture2D(tDepth, uv).x) - z0)*4.0/z0*8.0);
          s += texture2D(tMap, uv).r*k; w += k;
        }
        gl_FragColor = vec4(vec3(s/w), 1.0); }`,
      { tMap: { value: null }, tDepth: { value: null }, uTexel: { value: new THREE.Vector2() }, uNear: { value: 0.1 }, uFar: { value: 1 } });

    const mComp = pass(HB.glslNoise + HB.glslHaze + `
      uniform sampler2D tScene, tDepth, tAO, tD1, tD2, tBloom;
      uniform mat4 uProjInv, uCamWorld; uniform float uTime, uAO, uExposure; varying vec2 vUv;
      vec3 aces(vec3 x){ return clamp((x*(2.51*x + 0.03))/(x*(2.43*x + 0.59) + 0.14), 0.0, 1.0); }
      void main(){
        float d = texture2D(tDepth, vUv).x;
        vec4 v = uProjInv*vec4(vUv*2.0 - 1.0, d*2.0 - 1.0, 1.0); v /= v.w;
        vec3 wp = (uCamWorld*vec4(v.xyz, 1.0)).xyz, cam = uCamWorld[3].xyz;
        vec3 ray = wp - cam; float dist = length(ray); vec3 dir = ray/dist;
        bool sky = d >= 0.99999;
        // 远景景深：越远越糊，近处完全清楚
        float coc = sky ? 0.55 : smoothstep(70.0, 800.0, dist)*0.85;
        vec3 col = texture2D(tScene, vUv).rgb;
        if (!sky) col *= mix(1.0, texture2D(tAO, vUv).r, uAO*(1.0 - smoothstep(60.0, 220.0, dist)));
        vec3 b1 = texture2D(tD1, vUv).rgb, b2 = texture2D(tD2, vUv).rgb;
        col = coc < 0.5 ? mix(col, b1, coc*2.0) : mix(b1, b2, coc*2.0 - 1.0);
        // 贴着海面的薄雾：密度随高度衰减，沿视线积分；雾色跟天边同色
        if (!sky){
          float wisps = 0.65 + 0.7*fbm(wp.xz*0.011 + uTime*0.015);
          float a = ${HB.P.fog[0].toFixed(5)}*wisps, b = 0.11;
          float dy = dir.y; if (abs(dy) < 1e-3) dy = 1e-3;
          float tau = a*exp(-b*max(cam.y, 0.0))*(1.0 - exp(-b*dy*dist))/(b*dy) + ${HB.P.fog[1].toFixed(6)}*dist;
          col = mix(col, hazeColor(dir)*0.9, 1.0 - exp(-tau));
        }
        col += texture2D(tBloom, vUv).rgb*0.07;
        col = aces(col*uExposure);
        // 暗部偏冷、亮部偏暖一点点
        float l = dot(col, vec3(0.299, 0.587, 0.114));
        col *= mix(vec3(0.95, 0.99, 1.06), vec3(1.04, 1.0, 0.95), smoothstep(0.1, 0.75, l));
        col = mix(vec3(l), col, 1.14);
        gl_FragColor = vec4(pow(clamp(col, 0.0, 1.0), vec3(1.0/2.2)), 1.0);
      }`, {
      tScene: { value: null }, tDepth: { value: null }, tAO: { value: null }, tD1: { value: null }, tD2: { value: null }, tBloom: { value: null },
      uProjInv: { value: null }, uCamWorld: { value: null }, uGlowDir: { value: HB.glowDir }, uTime: { value: 0 }, uAO: { value: 0.85 }, uExposure: { value: HB.P.exposure }
    });

    const mFinal = pass(`uniform sampler2D tMap; uniform vec2 uTexel; uniform float uTime; varying vec2 vUv;
      float luma(vec3 c){ return dot(c, vec3(0.299, 0.587, 0.114)); }
      float h(vec2 p){ vec3 p3 = fract(vec3(p.xyx)*.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y)*p3.z); }
      void main(){
        vec3 m = texture2D(tMap, vUv).rgb;
        float lNW = luma(texture2D(tMap, vUv + vec2(-1.0, -1.0)*uTexel).rgb), lNE = luma(texture2D(tMap, vUv + vec2(1.0, -1.0)*uTexel).rgb);
        float lSW = luma(texture2D(tMap, vUv + vec2(-1.0, 1.0)*uTexel).rgb), lSE = luma(texture2D(tMap, vUv + vec2(1.0, 1.0)*uTexel).rgb);
        float lM = luma(m), lMin = min(lM, min(min(lNW, lNE), min(lSW, lSE))), lMax = max(lM, max(max(lNW, lNE), max(lSW, lSE)));
        vec2 dir = vec2(-((lNW + lNE) - (lSW + lSE)), (lNW + lSW) - (lNE + lSE));
        float red = max((lNW + lNE + lSW + lSE)*0.03125, 0.0078125);
        dir = clamp(dir/(min(abs(dir.x), abs(dir.y)) + red), -8.0, 8.0)*uTexel;
        vec3 a = 0.5*(texture2D(tMap, vUv + dir*(1.0/3.0 - 0.5)).rgb + texture2D(tMap, vUv + dir*(2.0/3.0 - 0.5)).rgb);
        vec3 b = a*0.5 + 0.25*(texture2D(tMap, vUv - dir*0.5).rgb + texture2D(tMap, vUv + dir*0.5).rgb);
        float lB = luma(b);
        vec3 col = (lB < lMin || lB > lMax) ? a : b;
        // 胶片颗粒和暗角，都很淡
        float g = h(gl_FragCoord.xy + fract(uTime)*91.7) - 0.5;
        col += g*0.038*(1.0 - luma(col)*0.6);
        vec2 q = vUv - 0.5;
        col *= 1.0 - 0.30*smoothstep(0.25, 0.95, dot(q, q)*2.2);
        gl_FragColor = vec4(col, 1.0);
      }`, { tMap: { value: null }, uTexel: { value: new THREE.Vector2() }, uTime: { value: 0 } });

    // ---- 画质档位：帧率不够时依次降 分辨率 → AO → 阴影刷新 → 倒影分辨率 ----
    const Q = HB.quality = { level: HB.software ? 5 : 0, pr: 1, ao: true, shadowEvery: 1, mirrorDiv: 2 };
    // 起始分辨率按像素总量封顶（约 260 万像素）：实测 2880×1620 时一帧要 16–21 毫秒，压到这个量约 12 毫秒
    const basePR = () => HB.forcePR || Math.min(window.devicePixelRatio || 1, 1.5, Math.sqrt(2.6e6 / (window.innerWidth * window.innerHeight)));
    function applyLevel() {
      const L = Q.level;
      Q.pr = L >= 1 ? Math.min(basePR(), 1.0) : basePR();
      Q.ao = L < 2; Q.shadowEvery = L >= 3 ? 2 : 1; Q.mirrorDiv = L >= 4 ? 4 : 2;
      if (L >= 5) Q.pr = HB.software ? .35 : 0.75;
      resize();
    }
    let W = 4, H = 4;
    function resize() {
      const cw = window.innerWidth, ch = window.innerHeight;
      if (Q.level === 0) Q.pr = basePR();
      renderer.setPixelRatio(Q.pr); renderer.setSize(cw, ch);
      W = Math.max(8, Math.floor(cw * Q.pr)); H = Math.max(8, Math.floor(ch * Q.pr));
      rtScene.setSize(W, H); rtLDR.setSize(W, H);
      rtMirror.setSize(Math.floor(W / Q.mirrorDiv), Math.floor(H / Q.mirrorDiv));
      rtAO.setSize(W >> 1, H >> 1); rtAO2.setSize(W >> 1, H >> 1);
      for (let i = 0; i < D.length; i++) D[i].setSize(Math.max(2, W >> (i + 1)), Math.max(2, H >> (i + 1)));
      for (let i = 0; i < U.length; i++) U[i].setSize(Math.max(2, W >> (i + 3)), Math.max(2, H >> (i + 3)));
      camera.aspect = cw / ch; camera.updateProjectionMatrix();
    }
    window.addEventListener('resize', resize);
    applyLevel();

    const clip = new THREE.Plane(new THREE.Vector3(0, 1, 0), 1e5);
    renderer.clippingPlanes = [clip];
    let frameNo = 0, acc = 0, cnt = 0, warm = 0;

    HB.renderFrame = function (t, dt) {
      frameNo++;
      // 自动降档：开头两秒不算，之后每 90 帧看一次平均帧时间
      warm += dt;
      if (warm > 2.0 && HB.autoQuality !== false) {
        acc += dt; cnt++;
        if (cnt >= 90) { if (acc / cnt > 1 / 52 && Q.level < 5) { Q.level++; applyLevel(); } acc = 0; cnt = 0; }
      }
      camera.updateMatrixWorld();
      HB.updateMirror(camera);
      if (HB.partUni) HB.partUni.uScale.value = H / (2 * Math.tan(camera.fov * Math.PI / 360));
      if (frameNo % Q.shadowEvery === 0 || frameNo < 3) renderer.shadowMap.needsUpdate = true;

      // 倒影：镜像相机，水面以下裁掉
      HB.water.visible = false; HB.skyUni.uDisc.value = 0; clip.constant = 0.04;
      renderer.setRenderTarget(rtMirror); renderer.render(scene, HB.mirrorCam);
      // 主画面
      HB.water.visible = true; HB.skyUni.uDisc.value = 1; clip.constant = 1e5;
      HB.waterUni.tMirror.value = rtMirror.texture;
      renderer.setRenderTarget(rtScene); renderer.render(scene, camera);

      // AO（半分辨率）+ 按深度模糊
      if (Q.ao) {
        mAO.uniforms.tDepth.value = rtScene.depthTexture; mAO.uniforms.uProjInv.value = camera.projectionMatrixInverse;
        mAO.uniforms.uRes.value.set(W >> 1, H >> 1); mAO.uniforms.uProjScale.value = (H >> 1) * 0.5 * camera.projectionMatrix.elements[5];
        run(mAO, rtAO);
        mAOBlur.uniforms.tMap.value = rtAO.texture; mAOBlur.uniforms.tDepth.value = rtScene.depthTexture;
        mAOBlur.uniforms.uTexel.value.set(1 / (W >> 1), 1 / (H >> 1)); mAOBlur.uniforms.uNear.value = camera.near; mAOBlur.uniforms.uFar.value = camera.far;
        run(mAOBlur, rtAO2);
      }
      // 逐级缩小（前两级给景深用，第三级起只留高光做泛光），再逐级放大叠回去
      let src = rtScene;
      for (let i = 0; i < D.length; i++) {
        mDown.uniforms.tMap.value = src.texture; mDown.uniforms.uTexel.value.set(1 / src.width, 1 / src.height);
        mDown.uniforms.uThr.value = i === 2 ? 1.15 : 0;
        run(mDown, D[i]); src = D[i];
      }
      let low = D[5];
      for (let i = 2; i >= 0; i--) {
        mUp.uniforms.tMap.value = low.texture; mUp.uniforms.uTexel.value.set(0.5 / low.width, 0.5 / low.height);
        mUp.uniforms.tAdd.value = D[i + 2].texture;
        run(mUp, U[i]); low = U[i];
      }
      const cu = mComp.uniforms;
      cu.tScene.value = rtScene.texture; cu.tDepth.value = rtScene.depthTexture; cu.tAO.value = rtAO2.texture;
      cu.tD1.value = D[0].texture; cu.tD2.value = D[1].texture; cu.tBloom.value = U[0].texture;
      cu.uProjInv.value = camera.projectionMatrixInverse; cu.uCamWorld.value = camera.matrixWorld; cu.uTime.value = t;
      cu.uAO.value = Q.ao ? 0.85 : 0;
      run(mComp, rtLDR);
      mFinal.uniforms.tMap.value = rtLDR.texture; mFinal.uniforms.uTexel.value.set(1 / W, 1 / H); mFinal.uniforms.uTime.value = t;
      run(mFinal, null);
    };
  };
})();
