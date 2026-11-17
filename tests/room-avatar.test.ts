import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
// @ts-ignore Test the real glTF and the same Three renderer data used in the harbor.
import {GLTFLoader} from '../room/web/harbor/vendor/GLTFLoader.js';
// @ts-expect-error three ships this decoder without type declarations
import {MeshoptDecoder} from '../node_modules/three/examples/jsm/libs/meshopt_decoder.module.js';
// @ts-ignore Browser rendering module, with no DOM or GPU created by these checks.
import * as THREE from '../room/web/harbor/vendor/three.module.js';
// @ts-ignore Actual actor implementation; no duplicate movement equations in this test.
import {createAvatar} from '../room/web/harbor/avatar.js';
const bytes=readFileSync(new URL('../room/web/live/island.glb',import.meta.url));
const loader=new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
// Texture decoding belongs to the browser; retain the real meshes, materials and actor logic here.
// First in line so the built-in WebP texture plugin (which needs a DOM Image) is never consulted.
loader.pluginCallbacks.unshift(()=>({name:'NodeTextureBoundary',loadTexture:()=>Promise.resolve(new THREE.Texture())}));
const gltf=await loader.parseAsync(bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength),'');
const poses=JSON.parse(readFileSync(new URL('../room/web/live/poses.json',import.meta.url),'utf8'));
const visible=(node:any)=>{for(let n=node;n;n=n.parent)if(!n.visible)return false;return true;};
const nodes=(actor:any)=>{const result:any[]=[];actor.traverse((node:any)=>result.push(node));return result;};
const actor=(model:string,headwear='none',neckwear='none')=>createAvatar(gltf,poses,{model,skin:'mint',headwear,neckwear,outfit:'none'},1.1);

test('真实GLB的三款完整球体可显示全部帽子×颈饰组合，副本材质独立',()=>{
 for(const model of ['closed-orb','rabbit-orb','cat-orb'])for(const headwear of ['none','knit','bucket'])for(const neckwear of ['none','scarf','cape']){
  const a=actor(model,headwear,neckwear);a.update(0,{x:0,z:0,facing:0,speed:0,travel:0});
  const shown=nodes(a.actor).filter(visible);
  assert.deepEqual([...new Set(shown.filter(n=>n.userData.room_wear_slot==='headwear').map(n=>n.userData.room_wear_item))],headwear==='none'?[]:[headwear]);
  assert.deepEqual([...new Set(shown.filter(n=>n.userData.room_wear_slot==='neckwear').map(n=>n.userData.room_wear_item))],neckwear==='none'?[]:[neckwear]);
  if(model==='cat-orb')assert.ok(shown.some(n=>n.name.includes('CatOrb-tail')&&n.isMesh));
  a.dispose();
 }
 const a=actor('rabbit-orb'),b=actor('rabbit-orb');const ma=nodes(a.actor).find(n=>n.isMesh&&n.name==='RabbitOrb-body').material,mb=nodes(b.actor).find(n=>n.isMesh&&n.name==='RabbitOrb-body').material;assert.notEqual(ma,mb);a.dispose();b.dispose();
});

test('兔耳球轻跳并动耳，猫耳球摆尾；停步后恢复落地',()=>{
 for(const model of ['rabbit-orb','cat-orb']){
  const a=actor(model),character=poses.characters.find((c:any)=>c.id===model),all=nodes(a.actor),find=(id:string)=>all.find(n=>n.userData.pose_id===id);
  a.update(0,{x:0,z:0,facing:0,speed:0,travel:0});a.actor.updateMatrixWorld(true);
  const ear=find(character.ears[0].node).quaternion.clone(),tail=find(character.tail).quaternion.clone(),base=a.actor.position.y;let peak=base,earMoved=false,tailMoved=false;
  for(let i=1;i<=30;i++){
   a.update(i*.05,{x:i*.095,z:0,facing:0,speed:1.9,travel:i*.095});a.actor.updateMatrixWorld(true);peak=Math.max(peak,a.actor.position.y);earMoved ||= Math.abs(find(character.ears[0].node).quaternion.dot(ear))<.9999;tailMoved ||= Math.abs(find(character.tail).quaternion.dot(tail))<.9999;
  }
  if(model==='rabbit-orb'){assert.ok(peak-base>.07,'兔耳球应有可见轻跳');assert.ok(earMoved,'兔耳需有回弹');}
  else assert.ok(tailMoved,'猫尾需随移动摆动');
  for(let i=31;i<=65;i++)a.update(i*.05,{x:2.85,z:0,facing:0,speed:0,travel:2.85});
  assert.ok(Math.abs(a.actor.position.y-base)<.004,'停步后落回地面');a.dispose();
 }
});

test('不同帧率下转向幅度一致',()=>{
 const heading=(steps:number)=>{const a=actor('closed-orb');a.update(0,{x:0,z:0,facing:0,speed:0,travel:0});for(let i=1;i<=steps;i++)a.update(i/steps,{x:0,z:0,facing:Math.PI/2,speed:0,travel:0});const yaw=a.actor.rotation.y;a.dispose();return yaw;};
 assert.ok(Math.abs(heading(10)-heading(50))<.01);
});
