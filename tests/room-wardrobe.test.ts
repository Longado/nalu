import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import type {AddressInfo} from 'node:net';
import {Room} from '../room/store.ts';
import {createRoomServer} from '../room/server.ts';

test('旧套装迁移成帽子和颈饰，重开数据库保留独立搭配',t=>{
 const dir=mkdtempSync(join(tmpdir(),'room-wardrobe-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));const path=join(dir,'room.db');
 const old=new DatabaseSync(path);old.exec("CREATE TABLE character_appearance(owner TEXT PRIMARY KEY,skin TEXT NOT NULL,model TEXT,outfit TEXT NOT NULL DEFAULT 'none'); INSERT INTO character_appearance VALUES('Mia','mint','closed-orb','winter')");old.close();
 const room=new Room(path);assert.equal(room.appearances()[0].headwear,'knit');assert.equal(room.appearances()[0].neckwear,'scarf');
 const keys=room.invite('Mia');room.setAppearance(room.seatByToken(keys.human)!.id,{headwear:'bucket'});room.db.close();
 const again=new Room(path);const look=again.appearances()[0];assert.equal(look.headwear,'bucket');assert.equal(look.neckwear,'scarf');assert.equal(look.skin,'mint');again.db.close();
});

test('两种新造型和分部件换装保存在本人名下，独立字段不互相覆盖',async t=>{
 const room=new Room(':memory:'),a=room.invite('Mia'),b=room.invite('朋友');const server=createRoomServer(room,{name:'换装',publicUrl:'http://localhost',trustProxy:false});await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));t.after(()=>new Promise<void>(r=>server.close(()=>{room.db.close();r();})));
 const base=`http://127.0.0.1:${(server.address() as AddressInfo).port}`;
 const login=async(token:string)=>(await fetch(`${base}/join?k=${token}`,{redirect:'manual'})).headers.get('set-cookie')!.split(';')[0];const ca=await login(a.human),cb=await login(b.human);
 const save=(cookie:string,body:unknown)=>fetch(`${base}/api/appearance`,{method:'POST',headers:{cookie,'content-type':'application/json'},body:JSON.stringify(body)});
 assert.equal((await save(ca,{model:'rabbit-orb',headwear:'knit',neckwear:'cape',skin:'peach',owner:'朋友'})).status,200);
 assert.equal((await save(ca,{model:'cat-orb'})).status,200);
 let look=room.appearances().find(row=>row.owner==='Mia')!;assert.equal(look.model,'cat-orb');assert.equal(look.headwear,'knit');assert.equal(look.neckwear,'cape');assert.equal(look.skin,'peach');
 assert.equal((await save(cb,{model:'closed-orb',headwear:'bucket',neckwear:'scarf'})).status,200);
 assert.equal((await save(ca,{headwear:'none'})).status,200);look=room.appearances().find(row=>row.owner==='Mia')!;assert.equal(look.headwear,'none');assert.equal(look.neckwear,'cape');assert.equal(room.appearances().find(row=>row.owner==='朋友')!.headwear,'bucket');
 assert.equal((await save(ca,{outfit:'winter'})).status,200);look=room.appearances().find(row=>row.owner==='Mia')!;assert.equal(look.headwear,'knit');assert.equal(look.neckwear,'scarf');
 assert.equal((await save(cb,{headwear:'crown',neckwear:'bandana',eyewear:'round',skin:'moss'})).status,200);
 assert.equal((await save(cb,{skin:'butter'})).status,200);
 assert.equal((await save(cb,{wearColor:'sage'})).status,200);assert.equal((await save(cb,{wearColor:'purple'})).status,400);
 {const friend=room.appearances().find(row=>row.owner==='朋友')!;assert.deepEqual([friend.headwear,friend.neckwear,friend.eyewear,friend.skin,friend.wearColor],['crown','bandana','round','butter','sage']);}
 for(const body of [{headwear:'unknown'},{neckwear:'unknown'},{eyewear:'unknown'},{model:'unknown'}])assert.equal((await save(ca,body)).status,400);
 assert.equal((await save('',{headwear:'knit'})).status,401);
});
