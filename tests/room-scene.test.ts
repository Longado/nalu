import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdirSync,mkdtempSync,readdirSync,rmSync,symlinkSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import type {AddressInfo} from 'node:net';
import {InputError,Room,ROOM_SCENES} from '../room/store.ts';
import {createRoomServer} from '../room/server.ts';

const REPO=fileURLToPath(new URL('..',import.meta.url));

/** 一份只含静态文件链接的临时根目录；其他场景的真实美术都不放进来，withTreehouse 决定树屋文件在不在。 */
function webRoot(t:{after:(fn:()=>void)=>void},withTreehouse:boolean){
 const dir=mkdtempSync(join(tmpdir(),'room-scene-root-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
 for(const name of ['node_modules','web'])symlinkSync(join(REPO,name),join(dir,name));
 const web=join(dir,'room','web'),live=join(web,'live');mkdirSync(live,{recursive:true});
 for(const name of readdirSync(join(REPO,'room/web')))if(name!=='live')symlinkSync(join(REPO,'room/web',name),join(web,name));
 for(const name of readdirSync(join(REPO,'room/web/live')))if(!/^(treehouse|boathouse|greenhouse)/.test(name))symlinkSync(join(REPO,'room/web/live',name),join(live,name));
 if(withTreehouse){symlinkSync(join(REPO,'room/web/live/island.glb'),join(live,'treehouse.glb'));symlinkSync(join(REPO,'room/web/live/poses.json'),join(live,'treehouse-poses.json'));}
 return dir;
}

async function start(t:{after:(fn:()=>Promise<void>)=>void},room:Room,root?:string){
 const server=createRoomServer(room,{name:'场景',publicUrl:'http://localhost',trustProxy:false},root);
 await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));t.after(()=>new Promise<void>(r=>server.close(()=>r())));
 const base=`http://127.0.0.1:${(server.address() as AddressInfo).port}`;
 const login=async(token:string)=>(await fetch(`${base}/join?k=${token}`,{redirect:'manual'})).headers.get('set-cookie')!.split(';')[0];
 const call=(cookie:string,path:string,body?:unknown)=>fetch(base+path,{method:body?'POST':'GET',headers:{cookie,'content-type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});
 const snapshot=async(cookie:string)=>await (await call(cookie,'/api/room')).json() as {scene:string;scenes:{id:string;name:string}[];version:string};
 return {base,login,call,snapshot};
}

test('场景设置：默认小岛，拒绝未知场景，换了的值重开数据库仍在',t=>{
 const dir=mkdtempSync(join(tmpdir(),'room-scene-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));const path=join(dir,'room.db');
 const room=new Room(path);assert.equal(room.scene(),'island');assert.equal(ROOM_SCENES[0].id,'island');
 const before=room.version();
 assert.throws(()=>room.setScene('moon','Mia'),InputError);assert.equal(room.scene(),'island');assert.equal(room.version(),before);
 room.setScene('treehouse','Mia');assert.equal(room.scene(),'treehouse');assert.notEqual(room.version(),before);
 const row=room.db.prepare("SELECT value, updated_by FROM room_settings WHERE key='scene'").get() as {value:string;updated_by:string};assert.deepEqual({...row},{value:'treehouse',updated_by:'Mia'});
 room.db.close();
 const again=new Room(path);assert.equal(again.scene(),'treehouse');again.setScene('island','朋友');assert.equal(again.scene(),'island');again.db.close();
});

test('换场景的网页接口：要登录，两人下一次快照都是新场景，未知场景被拒',async t=>{
 const room=new Room(':memory:'),a=room.invite('Mia'),b=room.invite('朋友');t.after(()=>room.db.close());
 const {login,call,snapshot}=await start(t,room,webRoot(t,true));
 const ca=await login(a.human),cb=await login(b.human);
 assert.equal((await call('','/api/scene',{scene:'treehouse'})).status,401);
 const first=await snapshot(cb);assert.equal(first.scene,'island');assert.deepEqual(first.scenes,[{id:'island',name:'小岛'},{id:'treehouse',name:'树屋'}]);
 const saved=await call(ca,'/api/scene',{scene:'treehouse'});assert.equal(saved.status,200);assert.deepEqual(await saved.json(),{scene:'treehouse'});
 const peer=await snapshot(cb);assert.equal(peer.scene,'treehouse');assert.notEqual(peer.version,first.version);
 assert.equal((await snapshot(ca)).scene,'treehouse');
 assert.equal((await call(ca,'/api/scene',{scene:'moon'})).status,400);assert.equal((await call(ca,'/api/scene',{})).status,400);
 assert.equal((await snapshot(cb)).scene,'treehouse');
 assert.equal((await call(cb,'/api/scene',{scene:'island'})).status,200);assert.equal((await snapshot(ca)).scene,'island');
});

test('资源清单带 scenes，顶层仍是小岛；树屋文件在就能下载',async t=>{
 const room=new Room(':memory:');t.after(()=>room.db.close());
 const {base}=await start(t,room,webRoot(t,true));
 const manifest=await (await fetch(base+'/asset-manifest.json')).json() as any;
 assert.deepEqual(Object.keys(manifest.scenes).sort(),['island','treehouse']);
 assert.deepEqual(manifest.model,manifest.scenes.island.model);assert.deepEqual(manifest.poses,manifest.scenes.island.poses);
 assert.match(manifest.scenes.island.model.url,/^\/live\/island\.glb\?v=[a-f0-9]{64}$/);assert.match(manifest.scenes.island.poses.url,/^\/live\/poses\.json\?v=[a-f0-9]{64}$/);
 for(const key of ['model','poses']){
  const asset=manifest.scenes.treehouse[key];assert.ok(asset.bytes>0);assert.match(asset.url,new RegExp(`^/live/treehouse${key==='poses'?'-poses\\.json':'\\.glb'}\\?v=[a-f0-9]{64}$`));
  const res=await fetch(base+asset.url);assert.equal(res.status,200);assert.equal((await res.arrayBuffer()).byteLength,asset.bytes);
 }
});

test('树屋文件缺失：服务照常启动，清单、可选场景和换场景都不含树屋',async t=>{
 const room=new Room(':memory:'),a=room.invite('Mia');t.after(()=>room.db.close());
 const {base,login,call,snapshot}=await start(t,room,webRoot(t,false));
 const manifest=await (await fetch(base+'/asset-manifest.json')).json() as any;
 assert.deepEqual(Object.keys(manifest.scenes),['island']);assert.ok(manifest.model.bytes>0);
 for(const path of ['/live/treehouse.glb','/live/treehouse-poses.json','/live/treehouse-day.webp','/live/treehouse-night.webp'])assert.notEqual((await fetch(base+path)).status,200);
 const ca=await login(a.human);
 assert.deepEqual((await snapshot(ca)).scenes,[{id:'island',name:'小岛'}]);
 assert.equal((await call(ca,'/api/scene',{scene:'treehouse'})).status,400);
 room.setScene('treehouse','Mia');assert.equal((await snapshot(ca)).scene,'island');
});
