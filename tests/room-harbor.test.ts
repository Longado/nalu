import {test} from 'node:test';
import assert from 'node:assert/strict';
import type {AddressInfo} from 'node:net';
import {Room} from '../room/store.ts';
import {createRoomServer} from '../room/server.ts';
// @ts-ignore Browser module is also used directly by the navigation checks.
import {canWalk, moveOnGround, routeTo} from '../room/web/harbor/navigation.js';

test('从栈桥能走到岸边，绕开木箱且不会越过水面',()=>{
 const route=routeTo({x:0,z:0},{x:-24,z:12});
 assert.ok(route.length>1);
 let current={x:0,z:0};
 for(const target of route){
  while(Math.hypot(target.x-current.x,target.z-current.z)>.01){
   const distance=Math.hypot(target.x-current.x,target.z-current.z),step=Math.min(.08,distance);
   current=moveOnGround(current,(target.x-current.x)/distance*step,(target.z-current.z)/distance*step);
   assert.ok(canWalk(current.x,current.z));
  }
 }
 assert.ok(Math.hypot(current.x+24,current.z-12)<.6);
 assert.equal(canWalk(0,4),false);
 assert.deepEqual(routeTo({x:0,z:0},{x:0,z:4}),[]);
});
test('已知障碍挡住角色，较大的移动也不能穿过贩卖机和栈桥边缘',()=>{
 assert.equal(canWalk(-17.6,-4.3),false);
 assert.equal(canWalk(-23.5,27.5),false);
 assert.equal(canWalk(8.6,-2.25),false);
 const next=moveOnGround({x:-15.9,z:-4.3},-4,0);
 assert.ok(next.x>-17);
 const edge=moveOnGround({x:0,z:0},0,10);
 assert.ok(edge.z<=1.05);
});

test('码头使用房间登录，所需模块由本站提供',async t=>{
 const room=new Room(':memory:'),keys=room.invite('Mia');
 const server=createRoomServer(room,{name:'码头',publicUrl:'http://localhost',trustProxy:false});
 await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
 t.after(()=>new Promise<void>(resolve=>server.close(()=>{room.db.close();resolve();})));
 const base=`http://127.0.0.1:${(server.address() as AddressInfo).port}`;
 const denied=await fetch(`${base}/harbor`,{redirect:'manual'});assert.equal(denied.status,303);assert.equal(denied.headers.get('location'),'/');
 const login=await fetch(`${base}/join?k=${keys.human}`,{redirect:'manual'}),cookie=login.headers.get('set-cookie')!.split(';')[0];
 const page=await fetch(`${base}/harbor`,{headers:{cookie}});assert.equal(page.status,200);assert.match(await page.text(),/角色造型/);
 for(const path of ['/harbor/walk.js','/harbor/navigation.js','/harbor/vendor/GLTFLoader.js','/harbor/scene/main.js','/appearance.js']){
  const result=await fetch(base+path);assert.equal(result.status,200,path);assert.match(result.headers.get('content-type')!,/javascript/);
 }
 assert.equal((await fetch(`${base}/harbor/scene/private.js`)).status,404);
});
