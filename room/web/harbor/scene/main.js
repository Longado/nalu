// 入口：搭场景、开渲染循环
(function () {
  'use strict';
  const HB = window.HB;
  HB.lights = []; HB.beacons = [];

  const renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: 'high-performance', stencil: false });
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.shadowMap.autoUpdate = false;
  renderer.setClearColor(0x000000, 1);
  document.body.appendChild(renderer.domElement);
  HB.renderer = renderer;
  const gl = renderer.getContext(), debug = gl.getExtension('WEBGL_debug_renderer_info');
  HB.software = !!debug && /SwiftShader|llvmpipe/i.test(gl.getParameter(debug.UNMASKED_RENDERER_WEBGL));
  if (HB.software) { renderer.shadowMap.enabled = false; HB.forcePR = .35; }
  HB.maxAniso = Math.min(8, renderer.capabilities.getMaxAnisotropy());

  const scene = HB.scene = new THREE.Scene();
  const camera = HB.camera = new THREE.PerspectiveCamera(60, window.innerWidth / window.innerHeight, 0.12, 12000);

  // 各步耗时记在 HB.timing 里，方便查哪一步拖慢了打开速度
  HB.timing = {};
  const steps = [
    ['textures', () => HB.initTextures()], ['materials', () => HB.initMaterials()], ['sky', () => HB.buildSky(scene, renderer)],
    ['terrain', () => HB.buildTerrain(scene)], ['water', () => HB.buildWater(scene)], ['pier', () => HB.buildPier()],
    ['harbor', () => HB.buildHarbor(scene)], ['village', () => HB.buildVillage(scene)], ['lighthouse', () => HB.buildLighthouse(scene)],
    ['boats', () => HB.buildBoats(scene)], ['flush', () => HB.flushBatches(scene)], ['fx', () => HB.buildFx(scene)],
    ['controls', () => HB.initControls(camera, renderer.domElement)], ['post', () => HB.initPost(renderer, scene, camera)]
  ];
  steps.forEach((s) => { const t0 = performance.now(); s[1](); HB.timing[s[0]] = Math.round(performance.now() - t0); });

  let last = performance.now(), time = 0;
  HB.step = function (dt) {       // 也供外部按固定步长推进（截图核对用）
    time += dt;
    HB.updateControls(dt);
    for (let i = 0; i < HB.tick.length; i++) HB.tick[i](time, dt);
    HB.renderFrame(time, dt);
  };
  function frame(now) {
    requestAnimationFrame(frame);
    // Keep walking responsive on low-frame-rate devices; ground movement is subdivided before collision checks.
    const dt = Math.min(0.25, Math.max(0.001, (now - last) / 1000)); last = now;
    if (!HB.paused) HB.step(dt);
  }
  HB.info = () => ({ quality: HB.quality.level, pixelRatio: HB.quality.pr, calls: renderer.info.render.calls, triangles: renderer.info.render.triangles });
  requestAnimationFrame(frame);
})();
