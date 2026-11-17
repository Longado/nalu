import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import { createIsland } from './island.js';
import { createTreehouse, TREEHOUSE_LAYOUT } from './treehouse.js';
import { createBoathouse, BOATHOUSE_LAYOUT } from './boathouse.js';
import { createGreenhouse, GREENHOUSE_LAYOUT } from './greenhouse.js';
import { islandLighting } from '/app/island-lighting.js';

const scene = new THREE.Scene();
const camera = new THREE.OrthographicCamera(-5,5,3,-3,.1,100); camera.up.set(0,0,1);
const renderer = new THREE.WebGLRenderer({alpha:true,antialias:true,preserveDrawingBuffer:true});
renderer.setPixelRatio(1); renderer.setClearColor(0,0);
document.body.append(renderer.domElement);
const rig = islandLighting(renderer,scene,camera,{study:true});
// ?scene=treehouse|boathouse|greenhouse renders and exports that scene instead of the island.
const SCENES = {treehouse:[createTreehouse,TREEHOUSE_LAYOUT],boathouse:[createBoathouse,BOATHOUSE_LAYOUT],greenhouse:[createGreenhouse,GREENHOUSE_LAYOUT]};
const [create,layout] = SCENES[new URLSearchParams(location.search).get('scene')] ?? [createIsland,null];
const {root,materials,growthAnchors} = await create(); scene.add(root);
rig.attachNightLights(root);
const poses = await fetch('/original/poses.json').then(r=>r.json());
const original = await new GLTFLoader().loadAsync('/original/island.glb');
const actors = new Map();
original.scene.traverse(o=>{if(o.userData.room_model)actors.set(o.userData.room_model,o);});
const cast = [];
for (let slot=0;slot<2;slot++) {
  const actor = actors.get('float-orb').clone(true);
  const def = poses.characters.find(c=>c.id==='float-orb');
  const nodes = new Map(); actor.traverse(o=>{if(o.userData.pose_id)nodes.set(o.userData.pose_id,o);});
  def.nodes.forEach((name,i)=>{
    const p=def.clips.idle.frames[0][i],n=nodes.get(name);
    n.position.fromArray(p);n.quaternion.fromArray(p,3);n.scale.fromArray(p,7);n.visible=!!p[10];
  });
  const seat = layout ? layout.seats[slot] : poses.seats[slot];
  actor.position.set(seat[0]+def.offset[0],seat[1]+def.offset[1],def.height+(seat[2]??0));
  actor.traverse(o=>{if(o.isMesh){o.castShadow=true;o.receiveShadow=true;}});
  scene.add(actor);cast.push(actor);
}
const neutral = new THREE.MeshStandardMaterial({color:'#D3D1C8',roughness:1,side:THREE.DoubleSide});
let settings = {stage:'light',view:'overview',night:false,growth:true,actors:true,garden:true};
const views = layout ? layout.views : {
  overview:{target:[3.50,.85,.55],height:7.6,az:-26,el:32},
  table:{target:[2.25,1.22,.44],height:2.30,az:-23,el:38},
  tree:{target:[5.74,2.59,1.15],height:3.24,az:-28,el:26},
  dock:{target:[5.72,-1.90,-.13],height:2.25,az:-28,el:38},
  garden:{target:[7.07,1.05,.25],height:2.65,az:-38,el:32},
  gardenGround:{target:[7.32,.80,.08],height:1.65,az:-52,el:22}
};
function render(next={}) {
  settings={...settings,...next};
  const {stage,view,night,growth,actors:showActors}=settings;
  const width=next.width??innerWidth,height=next.height??innerHeight;
  renderer.setSize(width,height,false);
  let v=views[view]??views.overview;
  const az=v.az*Math.PI/180,el=v.el*Math.PI/180;
  const target=new THREE.Vector3(...v.target);
  camera.position.copy(target).add(new THREE.Vector3(-Math.sin(az)*Math.cos(el),-Math.cos(az)*Math.cos(el),Math.sin(el)).multiplyScalar(20));
  camera.lookAt(target);
  camera.left=-v.height*width/height/2;camera.right=-camera.left;camera.top=v.height/2;camera.bottom=-v.height/2;camera.zoom=1;camera.updateProjectionMatrix();
  if(next.camera){
    camera.position.fromArray(next.camera.position);camera.lookAt(new THREE.Vector3(...next.camera.target));
    camera.left=next.camera.left;camera.right=next.camera.right;camera.top=next.camera.top;camera.bottom=next.camera.bottom;camera.updateProjectionMatrix();
  }
  root.traverse(o=>{
    if(o.userData.room_growth)o.visible=growth===true||growth===o.userData.room_growth;
    if(o.userData.room_collection==='rest-garden')o.visible=settings.garden;
  });
  cast.forEach(a=>{a.visible=showActors;});
  scene.overrideMaterial=stage==='whitebox'?neutral:null;
  materials.lamp.emissiveIntensity=night?1.3:.12;
  rig.resize(width,height);rig.update(night,[],stage);renderer.shadowMap.needsUpdate=true;
  scene.updateMatrixWorld(true);camera.updateMatrixWorld(true);rig.render();
  document.body.style.background=night?'#253E3E':'#DFEAE5';
  return renderer.domElement.toDataURL('image/png');
}
async function exportEnvironment() {
  scene.overrideMaterial=null;
  root.traverse(o=>{o.visible=true;});
  const data=await new GLTFExporter().parseAsync(root,{binary:true,onlyVisible:false});
  const response=await fetch('/export/environment.glb',{method:'POST',body:data});
  if(!response.ok)throw new Error('Export failed: '+response.status);
  return {bytes:data.byteLength,growthAnchors};
}
const invalid=[],counts={meshes:0,triangles:0,sourceObjects:root.userData.sourceObjects};
root.traverse(o=>{if(!o.isMesh)return;counts.meshes++;counts.triangles+=(o.geometry.index?.count??o.geometry.attributes.position.count)/3;
  for(const [key,a]of Object.entries(o.geometry.attributes))for(const x of a.array)if(!Number.isFinite(x)){invalid.push(o.name+':'+key);break;}
});
window.study={render,exportEnvironment,stats:{...counts,invalid,actorModels:[...actors.keys()],authoredNightLights:rig.authoredLights.length},scene,camera,root,renderer,rig};
render();
document.documentElement.dataset.ready='true';
