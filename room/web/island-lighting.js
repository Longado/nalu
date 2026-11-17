import * as THREE from '/vendor/three.module.js';
import { EffectComposer } from '/vendor/addons/postprocessing/EffectComposer.js';
import { RenderPass } from '/vendor/addons/postprocessing/RenderPass.js';
import { SSAOPass } from '/vendor/addons/postprocessing/SSAOPass.js';
import { OutputPass } from '/vendor/addons/postprocessing/OutputPass.js';

// The authoring study and the room use the same light rig and contact shading.
export function islandLighting(renderer, scene, camera, {software = false, study = false} = {}) {
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.10;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.shadowMap.autoUpdate = !software;
  const hemi = new THREE.HemisphereLight('#E5EEE9', '#797B61', 1.6);
  hemi.position.set(0, 0, 10);
  const key = new THREE.DirectionalLight('#FFF1DC', 2.4);
  key.position.set(-3.5, -4.0, 8); key.target.position.set(3.0, 1.1, 0);
  key.castShadow = true;
  key.shadow.mapSize.set(study ? 2048 : software ? 1024 : 2048, study ? 2048 : software ? 1024 : 2048);
  Object.assign(key.shadow.camera, {left: -6.8, right: 6.8, top: 5.8, bottom: -5.8, near: .5, far: 24});
  key.shadow.bias = -.0004; key.shadow.normalBias = .025; key.shadow.radius = 2;
  const fill = new THREE.DirectionalLight('#C1DDDE', .55);
  fill.position.set(7, 2, 5); fill.target = key.target;
  scene.add(hemi, key, fill, key.target);
  const lamps = [[2.3,1.2,1.5,2.2],[1,2.2,1.4,.40],[3.6,2.2,1.4,.40],[6.44,-2.25,.62,.60]].map(([x,y,z,power]) => {
    const lamp = new THREE.PointLight('#FFCE8A', 0, 4, 2);
    lamp.position.set(x,y,z); lamp.userData.power = power; scene.add(lamp); return lamp;
  });
  const composer = new EffectComposer(renderer);
  composer.renderTarget1.samples = software ? 2 : 4;
  composer.renderTarget2.samples = software ? 2 : 4;
  composer.addPass(new RenderPass(scene, camera));
  const ao = new SSAOPass(scene, camera, 384, 256, software && !study ? 12 : 24);
  ao.ssaoMaterial.defines.PERSPECTIVE_CAMERA = 0;
  ao.depthRenderMaterial.defines.PERSPECTIVE_CAMERA = 0;
  ao.kernelRadius = .32; ao.minDistance = .00015; ao.maxDistance = .0045;
  composer.addPass(ao);
  composer.addPass(new OutputPass());
  const authoredLights=[];
  let lastNight;
  return {
    hemi, key, fill, lamps, composer, ao,authoredLights,
    attachNightLights(model) {
      model.updateMatrixWorld(true);
      const markers=[];model.traverse(node=>{if(node.userData.room_night_light)markers.push(node);});
      for(const marker of markers){
        const {color,power,distance}=marker.userData.room_night_light;
        const lamp=new THREE.PointLight(color,0,distance,2);
        marker.getWorldPosition(lamp.position);scene.add(lamp);authoredLights.push({lamp,marker,power});
      }
    },
    resize(width, height) {
      composer.setSize(width, height);
      const limit = study ? 1000 : software ? 384 : 800;
      const factor = Math.min(renderer.getPixelRatio(), limit / Math.max(width, height));
      ao.setSize(Math.max(1, Math.round(width * factor)), Math.max(1, Math.round(height * factor)));
    },
    update(night, instances = [], stage = 'light') {
      const flat = stage === 'materials';
      hemi.intensity = flat ? 1.9 : night ? .75 : 1.6;
      hemi.color.set(night ? '#96B7C0' : '#E5EEE9');
      hemi.groundColor.set(night ? '#465A5B' : '#797B61');
      key.intensity = flat ? 1.3 : night ? 1.55 : 2.4;
      key.color.set(night ? '#BCCDE5' : '#FFF1DC');
      fill.intensity = flat ? .55 : night ? .24 : .55;
      renderer.toneMappingExposure = night ? 1.05 : 1.10;
      key.castShadow = !flat;
      ao.enabled = !flat;
      lamps.forEach((lamp, i) => {
        const insideClosedFace = i > 0 && instances[i - 1]?.model === 'closed-orb';
        lamp.intensity = night && !insideClosedFace ? lamp.userData.power : 0;
      });
      for(const {lamp,marker,power} of authoredLights){
        lamp.intensity=night?power:0;lamp.visible=true;
        for(let node=marker;node;node=node.parent)if(!node.visible){lamp.visible=false;break;}
      }
      if (night !== lastNight) { renderer.shadowMap.needsUpdate = true; lastNight = night; }
    },
    render() {
      // The projection changes when orbiting or zooming; SSAO reconstructs it each frame.
      ao.ssaoMaterial.uniforms.cameraProjectionMatrix.value.copy(camera.projectionMatrix);
      ao.ssaoMaterial.uniforms.cameraInverseProjectionMatrix.value.copy(camera.projectionMatrixInverse);
      composer.render();
    }
  };
}
