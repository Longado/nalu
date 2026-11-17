import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import type {AddressInfo} from 'node:net';
import {Room} from '../room/store.ts';
import {createRoomServer} from '../room/server.ts';

test('模型版本清单、长缓存、过期版本与条件请求',async t=>{
 const room=new Room(':memory:'),server=createRoomServer(room,{name:'cache',publicUrl:'http://localhost',trustProxy:false});
 await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));t.after(()=>new Promise<void>(r=>server.close(()=>{room.db.close();r()})));
 const base=`http://127.0.0.1:${(server.address() as AddressInfo).port}`;
 const response=await fetch(base+'/asset-manifest.json');assert.equal(response.status,200);assert.equal(response.headers.get('cache-control'),'no-store');
 const manifest=await response.json() as any;
 for(const key of ['model','poses']){
  const asset=manifest[key];assert.ok(asset.bytes>0);assert.match(asset.url,/\?v=[a-f0-9]{64}$/);
  const res=await fetch(base+asset.url);assert.equal(res.status,200);assert.match(res.headers.get('cache-control')!,/max-age=31536000.*immutable/);assert.equal((await res.arrayBuffer()).byteLength,asset.bytes);
  const bad=await fetch(base+asset.url.replace(/v=.*/, 'v=old'));assert.equal(bad.status,409);assert.equal(bad.headers.get('cache-control'),'no-store');
 }
 const js=await fetch(base+'/live-island.js'),etag=js.headers.get('etag');assert.ok(etag);const source=await js.text();assert.match(source,/\/vendor\/three.module.js\?v=[a-f0-9]{64}/);
 const again=await fetch(base+'/live-island.js',{headers:{'if-none-match':etag!}});assert.equal(again.status,304);assert.equal(await again.text(),'');
 assert.equal((await fetch(base+'/api/room')).headers.get('cache-control'),'no-store');
});

test('显式模块重试贯穿同一依赖图，保留普通版本与条件请求',async t=>{
 const room=new Room(':memory:'),server=createRoomServer(room,{name:'module retry',publicUrl:'http://localhost',trustProxy:false});
 await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));t.after(()=>new Promise<void>(r=>server.close(()=>{room.db.close();r()})));
 const base=`http://127.0.0.1:${(server.address() as AddressInfo).port}`;
 const modules=new Set(['/live-island.js','/vendor/three.module.js','/vendor/three.core.js','/vendor/addons/controls/OrbitControls.js','/vendor/addons/loaders/GLTFLoader.js','/vendor/addons/utils/BufferGeometryUtils.js','/vendor/addons/utils/SkeletonUtils.js','/vendor/addons/libs/meshopt_decoder.module.js']);
 const retry=randomUUID(),nextRetry=randomUUID(),queue=['/live-island.js?retry='+retry],identities=new Map<string,string>();
 while(queue.length){
  const address=new URL(queue.shift()!,base),known=identities.get(address.pathname);
  if(known){assert.equal(address.href,known,'all imports of the same module share one identity');continue;}
  identities.set(address.pathname,address.href);
  const ordinary=new URL(address);ordinary.searchParams.delete('retry');
  const normal=await fetch(ordinary),normalEtag=normal.headers.get('etag'),normalSource=await normal.text();assert.equal(normal.status,200);
  const response=await fetch(address,{headers:{'if-none-match':normalEtag!}});assert.equal(response.status,200,'ordinary ETag must not suppress retry response');
  const source=await response.text(),etag=response.headers.get('etag');assert.ok(etag);assert.notEqual(etag,normalEtag);assert.equal(response.headers.get('cache-control'),'no-store');assert.equal(Number(response.headers.get('content-length')),Buffer.byteLength(source));
  for(const match of source.matchAll(/(?:from\s+|import\s*)(['"])([^'"]+)\1/g)){
   const dependency=new URL(match[2],address);
   if(!modules.has(dependency.pathname)) {assert.equal(dependency.searchParams.has('retry'),false);continue;}
   assert.equal(dependency.searchParams.get('retry'),retry);assert.match(dependency.searchParams.get('v')!,/^[a-f0-9]{64}$/);queue.push(dependency.href);
  }
  const same=await fetch(address,{headers:{'if-none-match':etag!}});assert.equal(same.status,304);assert.equal(same.headers.get('cache-control'),'no-store');assert.equal(await same.text(),'');
  const next=new URL(address);next.searchParams.set('retry',nextRetry);
  const changed=await fetch(next,{headers:{'if-none-match':etag!}});assert.equal(changed.status,200,'different retries must not share a 304');assert.notEqual(changed.headers.get('etag'),etag);await changed.arrayBuffer();
  const stale=new URL(address);stale.searchParams.set('v','old');const invalidVersion=await fetch(stale);assert.equal(invalidVersion.status,409);assert.equal(invalidVersion.headers.get('cache-control'),'no-store');await invalidVersion.arrayBuffer();
  const unchanged=await fetch(ordinary);assert.equal(unchanged.headers.get('etag'),normalEtag);assert.equal(await unchanged.text(),normalSource);
  if(address.pathname.startsWith('/vendor/'))assert.match(unchanged.headers.get('cache-control')!,/max-age=31536000.*immutable/);
 }
 assert.deepEqual([...identities.keys()].sort(),[...modules].sort());
 for(const path of modules)for(const query of ['retry=','retry=invalid','retry='+retry+'&retry='+nextRetry]){
  const invalid=await fetch(base+path+'?'+query);assert.equal(invalid.status,400);assert.equal(invalid.headers.get('cache-control'),'no-store');await invalid.arrayBuffer();
 }
 const original=await fetch(base+'/room.js'),body=await original.text();
 const unrelated=await fetch(base+'/room.js?retry=invalid');assert.equal(unrelated.status,200);assert.equal(unrelated.headers.get('etag'),original.headers.get('etag'));assert.equal(await unrelated.text(),body);
});
