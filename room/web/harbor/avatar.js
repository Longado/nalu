import * as THREE from './vendor/three.module.js';
import {SKINS,MODELS,wearables,wearableVisible} from '../appearance.js';

export function createAvatar(gltf,poses,appearance,deck) {
  const model=appearance.model,character=poses.characters.find(c=>c.id===model);let template;
  gltf.scene.traverse(object=>{if(object.userData.room_model===model)template=object;});
  if(!template||!character)throw new Error('角色模型未找到，请回房间重新选择。');
  const body=template.clone(true),actor=new THREE.Group(),basis=new THREE.Group(),nodes=new Map(),materials=new Map();
  basis.rotation.x=-Math.PI/2;basis.scale.setScalar(1.15);basis.add(body);actor.add(basis);
  const skin=SKINS.find(s=>s.id===appearance.skin)||SKINS[0];
  const clothing=MODELS.find(m=>m.id===model).wearable?wearables(appearance):{headwear:'none',neckwear:'none'};
  const outfit=clothing.headwear==='knit'&&clothing.neckwear==='scarf'?'winter':clothing.headwear==='bucket'&&clothing.neckwear==='cape'?'cape':clothing.headwear==='none'&&clothing.neckwear==='none'?'none':'mixed';
  body.traverse(object=>{
    if(object.userData.pose_id)nodes.set(object.userData.pose_id,object);
    if(!object.isMesh)return;object.castShadow=true;object.receiveShadow=true;
    const clone=material=>{if(!materials.has(material))materials.set(material,material.clone());return materials.get(material);};
    object.material=Array.isArray(object.material)?object.material.map(clone):clone(object.material);
  });
  for(const material of materials.values()){
    const color=/^(Float|Closed|Rabbit|Cat) ceramic/.test(material.name)?skin.light:material.name.startsWith('Gyroscope terracotta')?skin.accent:material.name.startsWith('Shell graphite')?skin.dark:material.name.startsWith('Shell luminous core')?skin.core:null;
    if(color)material.color.set(color).convertSRGBToLinear();
    if(material.name.startsWith('Shell luminous core')){material.emissive.copy(material.color);material.emissiveIntensity=.4;}
  }
  const q1=new THREE.Quaternion(),q2=new THREE.Quaternion();
  const pose=(time,walking,travel)=>{
    const clip=character.clips.idle,position=(time%(clip.ms/1000))/(clip.ms/1000)*(clip.frames.length-1),index=Math.floor(position),next=Math.min(index+1,clip.frames.length-1),mix=position-index;
    character.nodes.forEach((id,i)=>{
      const object=nodes.get(id),a=clip.frames[index][i],b=clip.frames[next][i];if(!object)return;
      object.position.set(a[0]+(b[0]-a[0])*mix,a[1]+(b[1]-a[1])*mix,a[2]+(b[2]-a[2])*mix);
      q1.fromArray(a,3);q2.fromArray(b,3);object.quaternion.copy(q1.slerp(q2,mix));
      object.scale.set(a[7]+(b[7]-a[7])*mix,a[8]+(b[8]-a[8])*mix,a[9]+(b[9]-a[9])*mix);
      object.visible=(!!a[10]||!!object.userData.room_standing_only)&&wearableVisible(object.userData,appearance);
    });
    body.position.set(0,0,0);body.quaternion.identity();body.scale.set(1,1,1);body.visible=true;
    const phase=travel*(model==='rabbit-orb'?7:model==='cat-orb'?12:9);
    for(const hand of character.hands){
      const node=nodes.get(hand.node),wave=Math.sin(phase+(model==='rabbit-orb'?0:hand.side*Math.PI/2));
      node.position.y=-.06+wave*.09*walking;node.position.z=-.05+Math.sin(time*2+hand.side)*.01;
    }
    for(const foot of character.feet){
      const node=nodes.get(foot.node),wave=Math.sin(phase+(model==='rabbit-orb'?0:foot.side*Math.PI/2))*walking;
      node.position.set(foot.side*.13,-.12+wave*(model==='rabbit-orb'?.035:.075),-.36+Math.max(0,wave)*(model==='rabbit-orb'?.02:.055));
    }
    for(const ear of character.ears){
      const node=nodes.get(ear.node);node.rotation.x+=Math.sin(phase-.8+ear.side*.15)*(model==='rabbit-orb'?.14:.035)*walking+Math.sin(time*1.5+ear.side)*.012;
    }
    if(character.tail&&model==='cat-orb')nodes.get(character.tail).rotation.z+=Math.sin(time*2+travel*5)*(.06+.16*walking);
    if(model==='float-orb'){body.rotation.x=-.045*walking;body.rotation.y=Math.sin(phase)*.035*walking;}
    if(model==='shell-orb'){body.rotation.x=-.04*walking;body.rotation.y=Math.sin(phase)*.06*walking;}
  };
  pose(0,0,0);actor.updateMatrixWorld(true);
  const bounds=new THREE.Box3(),meshBounds=new THREE.Box3();
  body.traverse(object=>{if(!object.isMesh)return;for(let parent=object;parent;parent=parent.parent)if(!parent.visible)return;if(!object.geometry.boundingBox)object.geometry.computeBoundingBox();meshBounds.copy(object.geometry.boundingBox).applyMatrix4(object.matrixWorld);bounds.union(meshBounds);});
  const height=-bounds.min.y;let lastTime=null,walking=0;
  return {actor,model,outfit,headwear:clothing.headwear,neckwear:clothing.neckwear,skin:skin.id,update(time,state){
    const dt=lastTime===null?0:Math.max(0,Math.min(.25,time-lastTime));lastTime=time;
    walking+=(Math.min(1,state.speed/1.9)-walking)*(1-Math.exp(-dt*14));pose(time,walking,state.travel);
    const phase=state.travel*(model==='rabbit-orb'?7:model==='cat-orb'?12:9);
    const lift=model==='float-orb'?.055+Math.sin(time*2)*.012:model==='shell-orb'?(.012+Math.abs(Math.sin(phase))*.02)*walking:model==='rabbit-orb'?Math.pow(Math.max(0,Math.sin(phase)),1.2)*.11*walking:Math.abs(Math.sin(phase))*.012*walking;
    actor.position.set(state.x,deck+height+lift,state.z);
    const angle=Math.atan2(Math.sin(state.facing-actor.rotation.y),Math.cos(state.facing-actor.rotation.y));actor.rotation.y+=angle*(1-Math.exp(-dt*12));
  },dispose(){for(const material of materials.values())material.dispose();}};
}
