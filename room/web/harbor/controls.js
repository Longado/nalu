import * as THREE from './vendor/three.module.js';
import {moveOnGround, routeTo, obstacles} from './navigation.js';

export function installControls(HB) {
  HB.initControls = (camera, canvas) => {
    const state=HB.walk={x:0,z:0,yaw:Math.PI/2,pitch:.35,distance:4.2,facing:Math.PI/2,route:[],speed:0,travel:0};
    const keys=new Set(),ray=new THREE.Raycaster(),ground=new THREE.Plane(new THREE.Vector3(0,1,0),-HB.DECK),point=new THREE.Vector3();
    const marker=new THREE.Mesh(new THREE.RingGeometry(.20,.27,32),new THREE.MeshBasicMaterial({color:0xe7c094,side:THREE.DoubleSide,transparent:true,opacity:.8}));
    marker.rotation.x=-Math.PI/2;marker.visible=false;HB.scene.add(marker);
    canvas.tabIndex=0;canvas.setAttribute('aria-label','码头，点击地面前往，拖动环视，方向键行走');
    const stop=()=>{state.route=[];keys.clear();marker.visible=false;};
    HB.stopWalk=stop;HB.walkPaused=false;
    document.querySelector('[data-stop]').addEventListener('click',stop);
    const moveKeys=['KeyW','KeyA','KeyS','KeyD','ArrowUp','ArrowLeft','ArrowDown','ArrowRight'];
    window.addEventListener('keydown',event=>{
      if(HB.walkPaused||!moveKeys.includes(event.code)||event.target.closest('input,textarea,select'))return;
      event.preventDefault();keys.add(event.code);state.route=[];marker.visible=false;
    });
    window.addEventListener('keyup',event=>keys.delete(event.code));
    window.addEventListener('blur',stop);
    document.addEventListener('visibilitychange',()=>{if(document.hidden)stop();});
    for(const button of document.querySelectorAll('[data-move]')) {
      button.addEventListener('pointerdown',event=>{event.preventDefault();button.setPointerCapture(event.pointerId);keys.add(button.dataset.move);state.route=[];marker.visible=false;});
      for(const event of ['pointerup','pointercancel','lostpointercapture'])button.addEventListener(event,()=>keys.delete(button.dataset.move));
    }
    let drag;
    canvas.addEventListener('pointerdown',event=>{canvas.focus({preventScroll:true});drag={id:event.pointerId,x:event.clientX,y:event.clientY,startX:event.clientX,startY:event.clientY,moved:false};canvas.setPointerCapture(event.pointerId);});
    canvas.addEventListener('pointermove',event=>{
      if(!drag||event.pointerId!==drag.id)return;
      if(Math.hypot(event.clientX-drag.startX,event.clientY-drag.startY)>6)drag.moved=true;
      if(drag.moved){state.yaw+=(event.clientX-drag.x)*.005;state.pitch=THREE.MathUtils.clamp(state.pitch+(event.clientY-drag.y)*.004,.12,.75);}
      drag.x=event.clientX;drag.y=event.clientY;
    });
    canvas.addEventListener('pointerup',event=>{
      if(!drag||event.pointerId!==drag.id)return;
      const click=!drag.moved;drag=null;if(!click||!HB.avatar||HB.walkPaused)return;
      const rect=canvas.getBoundingClientRect();ray.setFromCamera(new THREE.Vector2((event.clientX-rect.left)/rect.width*2-1,-(event.clientY-rect.top)/rect.height*2+1),camera);
      if(!ray.ray.intersectPlane(ground,point))return;
      const path=routeTo(state,{x:point.x,z:point.z});
      if(path.length){state.route=path;keys.clear();marker.position.set(point.x,HB.DECK+.025,point.z);marker.visible=true;}
    });
    canvas.addEventListener('pointercancel',()=>{drag=null;});
    canvas.addEventListener('wheel',event=>{event.preventDefault();state.distance=THREE.MathUtils.clamp(state.distance+event.deltaY*.006,2.6,7);},{passive:false});
    const cameraRay=new THREE.Ray(),cameraBox=new THREE.Box3(),hit=new THREE.Vector3(),target=new THREE.Vector3(),desired=new THREE.Vector3();
    let elapsed=0;
    HB.updateControls=dt=>{
      elapsed+=dt;let dx=0,dz=0;
      if(HB.walkPaused)stop();
      if(HB.avatar){
        const forward=Number(keys.has('KeyW')||keys.has('ArrowUp'))-Number(keys.has('KeyS')||keys.has('ArrowDown'));
        const right=Number(keys.has('KeyD')||keys.has('ArrowRight'))-Number(keys.has('KeyA')||keys.has('ArrowLeft'));
        if(forward||right){dx=Math.sin(state.yaw)*forward+Math.cos(state.yaw)*right;dz=-Math.cos(state.yaw)*forward+Math.sin(state.yaw)*right;}
        else if(state.route.length){dx=state.route[0].x-state.x;dz=state.route[0].z-state.z;}
        const distance=Math.hypot(dx,dz),step=Math.min(1.9*dt,state.route.length?distance:Infinity);
        if(distance>.001){
          const next=moveOnGround(state,dx/distance*step,dz/distance*step),moved=Math.hypot(next.x-state.x,next.z-state.z);
          state.speed=dt?moved/dt:0;state.travel+=moved;
          if(moved>.0001)state.facing=Math.atan2(next.x-state.x,next.z-state.z);
          state.x=next.x;state.z=next.z;
          if(state.route.length&&Math.hypot(state.x-state.route[0].x,state.z-state.route[0].z)<.06)state.route.shift();
        }else state.speed=0;
        if(!state.route.length)marker.visible=false;
        HB.avatar.update(elapsed,state);
      }
      target.set(state.x,HB.DECK+(HB.previewRaised ? .05 : .62),state.z);
      desired.set(state.x-Math.sin(state.yaw)*state.distance,HB.DECK+.62+state.distance*Math.tan(state.pitch),state.z+Math.cos(state.yaw)*state.distance);
      const length=desired.distanceTo(target);cameraRay.set(target,desired.clone().sub(target).normalize());let distance=length;
      for(const [x1,x2,z1,z2,height] of obstacles){cameraBox.min.set(x1,HB.DECK,z1);cameraBox.max.set(x2,HB.DECK+height,z2);if(cameraRay.intersectBox(cameraBox,hit))distance=Math.min(distance,Math.max(.9,hit.distanceTo(target)-.2));}
      camera.position.copy(target).addScaledVector(cameraRay.direction,distance);
      camera.position.y=Math.max(camera.position.y,HB.terrainH(camera.position.x,camera.position.z)+.35,HB.DECK+1.25);
      camera.lookAt(target);camera.updateMatrixWorld();
    };
    HB.updateControls(0);
  };
}
