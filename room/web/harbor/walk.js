import {loadCharacterAssets, assetProgressText} from '../asset-loader.js';
import * as THREE from './vendor/three.module.js';
import {GLTFLoader} from './vendor/GLTFLoader.js';
import {MODELS,wearables} from '../appearance.js';
import {wardrobeOptions,updateWardrobe,wardrobePatch} from '../wardrobe.js';
import {installControls} from './controls.js';
import {createAvatar} from './avatar.js';
window.THREE=THREE;
const status=document.querySelector('.walk-status'),choice=document.querySelector('select'),wardrobe=document.querySelector('[data-wardrobe-panel]'),toggle=document.querySelector('[data-wardrobe-toggle]');
wardrobe.querySelector('[data-wardrobe-options]').innerHTML=wardrobeOptions();
document.querySelector('[data-return]').addEventListener('click',()=>{if(window.opener&&!window.opener.closed){window.opener.focus();window.close();}else location.href='/';});
const request=async(path,init)=>{const response=await fetch(path,init);const data=await response.json();if(!response.ok)throw new Error(data.error||'暂时没有连接到房间');return data;};

try{
  const room=await request('/api/room'),slot=Math.max(0,room.people.indexOf(room.me.owner)),fallback=MODELS[slot]?.id||MODELS[0].id;
  const normalize=look=>({...look,model:look?.model??fallback,skin:look?.skin??'original',...wearables(look)});
  let appearance=normalize(room.appearances.find(a=>a.owner===room.me.owner)),pending=false;
  const downloaded=await loadCharacterAssets(progress=>{status.textContent=assetProgressText(progress)});
  const gltf=await new GLTFLoader().parseAsync(downloaded.model,'/live/'),poses=downloaded.poses;
  status.textContent='正在打开码头…';
  for(const name of ['core','textures','geo','sky','terrain','water','pier','harbor','village','lighthouse','boats','fx','post'])await import(`./scene/${name}.js`);
  const HB=window.HB;installControls(HB);await import('./scene/main.js');
  const select=()=>{
    if(HB.avatar){HB.scene.remove(HB.avatar.actor);HB.avatar.dispose();}
    HB.avatar=createAvatar(gltf,poses,appearance,HB.DECK);HB.scene.add(HB.avatar.actor);HB.avatar.update(0,HB.walk);HB.avatar.actor.rotation.y=HB.walk.facing;
    choice.value=appearance.model;updateWardrobe(wardrobe,appearance,fallback);HB.renderer.shadowMap.needsUpdate=true;
  };
  const setPending=value=>{pending=value;choice.disabled=value;for(const button of wardrobe.querySelectorAll('.skin-option'))button.disabled=value;};
  const message=wardrobe.querySelector('[data-wardrobe-status]');
  for(const model of MODELS){const option=document.createElement('option');option.value=model.id;option.textContent=model.name;choice.append(option);}
  select();setPending(false);toggle.disabled=false;
  const refresh=async()=>{
    if(pending)return;setPending(true);
    try{const latest=await request('/api/room'),next=normalize(latest.appearances.find(a=>a.owner===room.me.owner));if(JSON.stringify(next)!==JSON.stringify(appearance)){appearance=next;select();}message.textContent='房间里也会显示这套搭配。';}
    catch(error){message.textContent=`外观暂未同步：${error.message}`;}
    finally{setPending(false);}
  };
  const save=async(patch,focused)=>{
    if(pending)return;HB.stopWalk();setPending(true);message.textContent='正在保存…';
    try{const result=await request('/api/appearance',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(patch)});appearance=normalize(result.appearances.find(a=>a.owner===room.me.owner));select();message.textContent='已保存，房间里也会显示这套搭配。';}
    catch(error){choice.value=appearance.model;message.textContent=error.message;}
    finally{setPending(false);focused?.focus({preventScroll:true});}
  };
  const frameWardrobe=()=>{HB.previewRaised=!wardrobe.hidden&&matchMedia('(max-width:760px)').matches;};
  window.addEventListener('resize',frameWardrobe);
  const close=()=>{wardrobe.hidden=true;HB.walkPaused=false;frameWardrobe();toggle.setAttribute('aria-expanded','false');toggle.focus({preventScroll:true});};
  toggle.addEventListener('click',()=>{
    if(!wardrobe.hidden)return close();
    HB.stopWalk();HB.walkPaused=true;wardrobe.hidden=false;frameWardrobe();toggle.setAttribute('aria-expanded','true');wardrobe.querySelector('[data-close-wardrobe]').focus({preventScroll:true});void refresh();
  });
  wardrobe.querySelector('[data-close-wardrobe]').addEventListener('click',close);
  wardrobe.addEventListener('click',event=>{const button=event.target.closest('.skin-option');if(button&&!button.disabled)void save(wardrobePatch(button),button);});
  document.addEventListener('keydown',event=>{if(event.key==='Escape'&&!wardrobe.hidden){event.preventDefault();close();}});
  choice.addEventListener('change',()=>void save({model:choice.value},choice));
  window.addEventListener('focus',()=>void refresh());
  window.__harbor=Object.freeze({get state(){const s=HB.walk;return Object.freeze({x:s.x,z:s.z,speed:s.speed,moving:s.route.length>0||s.speed>.01,model:HB.avatar.model,outfit:HB.avatar.outfit,headwear:HB.avatar.headwear,neckwear:HB.avatar.neckwear,skin:HB.avatar.skin,timeOfDay:HB.TOD,quality:HB.info()});}});
  HB.step(.016);document.body.dataset.walkReady='true';status.textContent='';
}catch(error){status.textContent=`码头暂时没有打开：${error.message}。可以先回房间，再试一次。`;document.body.dataset.walkReady='failed';const retry=document.createElement('button');retry.type='button';retry.textContent='重试加载';retry.addEventListener('click',()=>location.reload());status.append(document.createElement('br'),retry);console.error(error);}
