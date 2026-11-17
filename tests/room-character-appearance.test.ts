import {test} from 'node:test';
import assert from 'node:assert/strict';
// @ts-ignore Shared browser metadata is intentionally independent of the renderer version.
import * as appearance from '../room/web/appearance.js';

test('新模型有独立定义，独立部件组合不再受旧套装绑定',()=>{
 const api:any=appearance;
 assert.ok(api.MODELS.find((model:any)=>model.id==='rabbit-orb'));
 assert.ok(api.MODELS.find((model:any)=>model.id==='cat-orb'));
 assert.equal(typeof api.wearables,'function');
 assert.deepEqual(api.wearables({outfit:'winter'}),{headwear:'knit',neckwear:'scarf',eyewear:'none'});
 assert.deepEqual(api.wearables({outfit:'winter',headwear:'bucket',neckwear:'cape',eyewear:'shades'}),{headwear:'bucket',neckwear:'cape',eyewear:'shades'});
 assert.equal(api.wearableVisible({room_wear_slot:'headwear',room_wear_item:'bucket'},{headwear:'bucket',neckwear:'scarf'}),true);
 assert.equal(api.wearableVisible({room_wear_slot:'neckwear',room_wear_item:'cape'},{headwear:'bucket',neckwear:'scarf'}),false);
});
