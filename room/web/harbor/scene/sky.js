// 天空穹顶、朝阳、环境光
(function () {
  'use strict';
  const HB = window.HB;

  const P = HB.P, g3 = HB.g3;

  HB.glslSky = HB.glslNoise + HB.glslHaze + `
uniform float uTime; uniform vec3 uSunDir;
vec3 skyColor(vec3 d, float disc){
  float h = max(d.y, 0.0);
  vec3 hz = hazeColor(d);
  vec3 c = mix(hz, ${g3(P.skyLow)}, smoothstep(0.0, 0.26, h));     // 天边 → 低空
  c = mix(c, ${g3(P.skyTop)}, smoothstep(0.18, 0.95, h));         // → 天顶
  float sd = max(dot(d, uGlowDir), 0.0);
  c += ${g3(P.glowA)}*pow(sd, 7.0)*${P.glowA[3].toFixed(3)};
  c += ${g3(P.glowB)}*pow(sd, 80.0)*${P.glowB[3].toFixed(3)};
  // 薄云：贴近地平线拉成长条，朝太阳一侧被染成桃色
  vec2 cu = d.xz/(h + 0.16);
  float n = fbm(cu*vec2(0.55, 1.5) + uTime*vec2(0.004, 0.0015) + 3.7);
  float n2 = fbm(cu*vec2(1.6, 3.6) - uTime*vec2(0.003, 0.001) + 11.0);
  float cov = smoothstep(${P.cloudCov[0].toFixed(3)}, ${P.cloudCov[1].toFixed(3)}, n*0.75 + n2*0.35);
  // 星星：只在高处、云缝里，轻轻闪
  vec3 sp = d*260.0, ci = floor(sp);
  float sh = fract(sin(dot(ci, vec3(12.9898, 78.233, 37.719)))*43758.5453);
  float star = step(0.9965, sh)*smoothstep(0.32, 0.05, length(fract(sp) - 0.5))*(0.6 + 0.4*sin(uTime*2.3 + sh*400.0));
  c += ${P.stars.toFixed(2)}*star*(0.5 + 1.6*fract(sh*913.0))*smoothstep(0.06, 0.45, h)*(1.0 - cov)*vec3(0.85, 0.9, 1.0);
  float lit = smoothstep(-0.3, 0.95, dot(normalize(d.xz + vec2(1e-5)), normalize(uGlowDir.xz)));
  vec3 cc = mix(${g3(P.cloud[0])}, ${g3(P.cloud[1])}, lit*(0.55 + 0.45*n2));
  cc = mix(cc, ${g3(P.cloud[2])}, smoothstep(0.35, 0.9, h)*0.5);
  c = mix(c, cc, cov*${P.cloudA.toFixed(3)}*smoothstep(0.015, 0.11, d.y));
  float dd = max(dot(d, uSunDir), 0.0);
  c += disc*${g3(P.disc)}*${P.disc[3].toFixed(1)}*smoothstep(${P.disc[4].toFixed(5)}, ${P.disc[5].toFixed(5)}, dd)*step(0.0, uSunDir.y);
  // 地平线以下（只在环境贴图里用到）
  c = mix(c, ${g3(P.below)}, smoothstep(0.0, -0.25, d.y));
  return c;
}
`;

  HB.buildSky = function (scene, renderer) {
    const uni = () => ({ uSunDir: { value: HB.sunDir }, uGlowDir: { value: HB.glowDir }, uTime: { value: 0 }, uDisc: { value: 1 } });
    const mk = (u) => new THREE.ShaderMaterial({
      uniforms: u, side: THREE.BackSide, depthWrite: false,
      vertexShader: `varying vec3 vDir;
        void main(){ vDir = position; vec4 p = projectionMatrix*vec4(mat3(viewMatrix)*position, 1.0); gl_Position = p.xyww; }`,
      fragmentShader: HB.glslSky + `uniform float uDisc; varying vec3 vDir;
        void main(){ gl_FragColor = vec4(skyColor(normalize(vDir), uDisc), 1.0); }`
    });
    const geo = new THREE.SphereGeometry(1, 48, 24);
    HB.skyUni = uni();
    const sky = new THREE.Mesh(geo, mk(HB.skyUni));
    sky.frustumCulled = false; sky.renderOrder = -10;
    scene.add(sky);
    HB.tick.push((t) => { HB.skyUni.uTime.value = t; });

    // 环境贴图：同一片天空（去掉太阳圆盘，免得高光里出噪点）
    const envScene = new THREE.Scene(), eu = uni(); eu.uDisc.value = 0;
    const envSky = new THREE.Mesh(geo, mk(eu)); envSky.frustumCulled = false; envScene.add(envSky);
    const pm = new THREE.PMREMGenerator(renderer);
    scene.environment = pm.fromScene(envScene, 0, 0.1, 100).texture;
    pm.dispose();

    // 朝阳：阴影范围罩住栈桥、码头、岬角和前两排房子
    const sun = new THREE.DirectionalLight(0xffffff, 1);
    sun.color.copy(HB.sunCol);
    sun.target.position.set(-14, 6, -2);
    sun.position.copy(sun.target.position).addScaledVector(HB.sunDir, 400);
    sun.castShadow = true;
    const sp = HB.P.shadow;
    sun.shadow.mapSize.set(sp[4], sp[5]);
    const sc = sun.shadow.camera;
    sc.left = sp[0]; sc.right = sp[1]; sc.top = sp[2]; sc.bottom = sp[3]; sc.near = 20; sc.far = 800;
    sun.shadow.bias = -0.0002; sun.shadow.normalBias = 0.06; sun.shadow.radius = 2.2;
    scene.add(sun, sun.target);
    HB.sun = sun;
    scene.add(new THREE.HemisphereLight(HB.col(HB.P.hemi[0]), HB.col(HB.P.hemi[1]), HB.P.hemi[2]));
  };
})();
