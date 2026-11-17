import {test, type TestContext} from 'node:test';
import assert from 'node:assert/strict';
// @ts-ignore Use the same camera and controls as the browser, without creating a renderer or window.
import * as THREE from '../room/web/harbor/vendor/three.module.js';
// @ts-ignore Browser module; only the DOM event boundary is doubled below.
import {installControls} from '../room/web/harbor/controls.js';

class Surface extends EventTarget {
 dataset: Record<string,string> = {};
 hidden = false;
 closest() { return null; }
 focus() {}
 setAttribute() {}
 setPointerCapture() {}
 getBoundingClientRect() { return {left:0,top:0,width:800,height:600}; }
}
const dispatch=(surface:Surface,type:string,fields:Record<string,unknown>)=>surface.dispatchEvent(Object.assign(new Event(type),fields));

function setup(t:TestContext) {
 const previousWindow=Object.getOwnPropertyDescriptor(globalThis,'window'),previousDocument=Object.getOwnPropertyDescriptor(globalThis,'document');
 const windowSurface=new Surface(),canvas=new Surface(),stop=new Surface();
 const directions=['KeyW','KeyA','KeyS','KeyD'].map(code=>Object.assign(new Surface(),{dataset:{move:code}}));
 const documentSurface=Object.assign(new Surface(),{querySelector:()=>stop,querySelectorAll:()=>directions});
 Object.defineProperty(globalThis,'window',{value:windowSurface,configurable:true});Object.defineProperty(globalThis,'document',{value:documentSurface,configurable:true});
 t.after(()=>{if(previousWindow)Object.defineProperty(globalThis,'window',previousWindow);else delete (globalThis as any).window;if(previousDocument)Object.defineProperty(globalThis,'document',previousDocument);else delete (globalThis as any).document;});
 const camera=new THREE.PerspectiveCamera(60,4/3,.1,100),HB:any={DECK:1.1,scene:new THREE.Scene(),terrainH:()=>0,avatar:{update(){}}};
 installControls(HB);HB.initControls(camera,canvas);
 const drag=(dx:number,dy:number)=>{dispatch(canvas,'pointerdown',{pointerId:1,clientX:400,clientY:300});dispatch(canvas,'pointermove',{pointerId:1,clientX:400+dx,clientY:300+dy});dispatch(canvas,'pointerup',{pointerId:1,clientX:400+dx,clientY:300+dy});HB.updateControls(0);};
 return {camera,HB,canvas,windowSurface,directions,drag};
}

test('往右拖向右看，往左拖向左看；往上拖抬头，往下拖低头',t=>{
 const {camera,drag}=setup(t);
 const direction=()=>camera.getWorldDirection(new THREE.Vector3());
 const right=new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld,0),initial=direction();
 drag(30,0);assert.ok(direction().dot(right)>initial.dot(right)+.05,'向右拖应向当前画面右侧转头');
 drag(-30,0);assert.ok(direction().distanceTo(initial)<1e-8);
 const before=direction().y;drag(0,-20);assert.ok(direction().y>before,'向上拖应抬头');drag(0,20);assert.ok(Math.abs(direction().y-before)<1e-8);
});

test('旋转前后 WASD 和手机方向按钮仍按镜头前后左右移动',t=>{
 const {camera,HB,windowSurface,directions,drag}=setup(t);
 for(const rotate of [false,true]) {
  if(rotate)drag(30,0);
  const forward=camera.getWorldDirection(new THREE.Vector3()).setY(0).normalize(),right=new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld,0);
  for(const [code,expected] of [['KeyW',forward],['KeyS',forward.clone().negate()],['KeyD',right],['KeyA',right.clone().negate()]] as const) {
   HB.walk.x=0;HB.walk.z=0;dispatch(windowSurface,'keydown',{code});HB.updateControls(.1);dispatch(windowSurface,'keyup',{code});
   const move=new THREE.Vector3(HB.walk.x,0,HB.walk.z).normalize();assert.ok(move.dot(expected)>.999,code);
   HB.walk.x=0;HB.walk.z=0;const button=directions.find(button=>button.dataset.move===code)!;dispatch(button,'pointerdown',{pointerId:2});HB.updateControls(.1);dispatch(button,'pointerup',{pointerId:2});
   assert.ok(new THREE.Vector3(HB.walk.x,0,HB.walk.z).normalize().dot(expected)>.999,`touch ${code}`);
  }
 }
});
