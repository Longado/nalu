import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { Room, type CharacterAppearance } from '../room/store.ts';
import { createRoomServer } from '../room/server.ts';

test('旧配色记录迁移后保留，造型为空，装扮为原样', t => {
  const dir = mkdtempSync(join(tmpdir(), 'room-looks-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'room.db'), old = new DatabaseSync(file);
  old.exec("CREATE TABLE character_appearance(owner TEXT PRIMARY KEY, skin TEXT NOT NULL); INSERT INTO character_appearance VALUES('Mia','mint')"); old.close();
  const room = new Room(file);
  assert.deepEqual(room.appearances().map(row=>({...row})), [{ owner: 'Mia', skin: 'mint', model: null, outfit: 'none', headwear: 'none', neckwear: 'none', eyewear: 'none', wearColor: 'default' }]); room.db.close();
  const again = new Room(file);
  assert.deepEqual(again.appearances().map(row=>({...row})), [{ owner: 'Mia', skin: 'mint', model: null, outfit: 'none', headwear: 'none', neckwear: 'none', eyewear: 'none', wearColor: 'default' }]); again.db.close();
});

test('造型、装扮和配色分别保存，只改自己，双方与重新登录均可见', async t => {
  const room = new Room(':memory:'), a = room.invite('Mia'), b = room.invite('朋友');
  const server = createRoomServer(room, { name: '外观试用', publicUrl: 'http://localhost', trustProxy: false });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  t.after(() => new Promise<void>(r => server.close(() => { room.db.close(); r(); })));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const login = async (token: string) => (await fetch(`${base}/join?k=${token}`, {redirect:'manual'})).headers.get('set-cookie')!.split(';')[0];
  const ca=await login(a.human), cb=await login(b.human);
  const save = (cookie: string, patch: unknown) => fetch(`${base}/api/appearance`, {method:'POST',headers:{cookie,'content-type':'application/json'},body:JSON.stringify(patch)});
  const look = async (cookie: string) => {
    const data=await (await fetch(`${base}/api/room`,{headers:{cookie}})).json() as {appearances:CharacterAppearance[]};
    return data.appearances;
  };
  assert.equal((await save(ca,{model:'closed-orb',outfit:'winter',owner:'朋友'})).status,200);
  assert.deepEqual(await look(cb),[{owner:'Mia',skin:'original',model:'closed-orb',outfit:'winter',headwear:'knit',neckwear:'scarf',eyewear:'none',wearColor:'default'}]);
  assert.equal((await save(ca,{skin:'mint'})).status,200);
  assert.deepEqual(await look(cb),[{owner:'Mia',skin:'mint',model:'closed-orb',outfit:'winter',headwear:'knit',neckwear:'scarf',eyewear:'none',wearColor:'default'}]);
  assert.equal((await save(ca,{outfit:'cape'})).status,200);
  assert.equal((await save(ca,{model:'shell-orb'})).status,200);
  assert.deepEqual(await look(cb),[{owner:'Mia',skin:'mint',model:'shell-orb',outfit:'cape',headwear:'bucket',neckwear:'cape',eyewear:'none',wearColor:'default'}]);
  assert.equal((await save(ca,{model:'closed-orb'})).status,200);
  assert.deepEqual(await look(await login(a.human)),[{owner:'Mia',skin:'mint',model:'closed-orb',outfit:'cape',headwear:'bucket',neckwear:'cape',eyewear:'none',wearColor:'default'}]);
  assert.equal((await save(cb,{model:'float-orb',skin:'peach'})).status,200);
  assert.deepEqual((await look(ca)).find((x:{owner:string})=>x.owner==='朋友'),{owner:'朋友',skin:'peach',model:'float-orb',outfit:'none',headwear:'none',neckwear:'none',eyewear:'none',wearColor:'default'});
  for(const patch of [{},{model:'unknown'},{outfit:'unknown'},{skin:'unknown'}]) assert.equal((await save(ca,patch)).status,400);
  assert.equal((await save('',{model:'closed-orb'})).status,401);
});
