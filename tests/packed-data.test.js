import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {packData,unpackData} from '../workbench/packed-data.js';
import {datasetFingerprint} from '../workbench/local-ai.js';
import {checkZipSize,ZIP_LIMIT} from '../workbench/zip.js';

function fixture(){
  const messages=Array.from({length:2000},(_,i)=>({
    global_message_id:'m'+i, text:'多行\n"买家"🙂'.repeat(30)+i,
    timestamp:i%2?undefined:'2026-01-02', sender_role:i%2?'buyer':'seller'
  }));
  return JSON.parse(JSON.stringify({
    version:1,shop:'测试',start:'2026-01-01',end:'2026-01-31',messageCount:messages.length,
    warnings:['无'],importedAt:'2026-02-01',
    batches:[{manifest:{page_key:'reception'},records:[{id:'订单一',商品:'衣服'}]},
      {manifest:{page_key:'lost'},records:[]}],
    chats:[{id:'C0001',key:'k',categories:['reception'],messages},
      {id:'C0002',key:'k2',categories:[],messages:[]}]
  }));
}

test('1 GiB boundary and invalid sizes',()=>{
  assert.equal(ZIP_LIMIT,1024**3);
  for(const size of [1,512*1024*1024+1,ZIP_LIMIT])checkZipSize(size);
  for(const size of [0,NaN,Infinity,-1,1.1,ZIP_LIMIT+1])assert.throws(()=>checkZipSize(size));
});
test('large snapshot round trip preserves Chinese, emoji, quotes, empty chats and all metadata',async()=>{
  const data=fixture();
  const packed=await packData(data);
  assert.deepEqual(await unpackData(packed),data);
  await assert.rejects(unpackData(packed.slice(0,-8)));
  await assert.rejects(unpackData(await packData({...data,messageCount:1})),/不完整/);
});
test('0.9.2 IDs stay stable across formats and detect changed text',async()=>{
  const data=fixture();
  const old=[data.shop,data.start,data.end,data.batches.map(b=>[b.manifest.page_key,b.records]),
    data.chats.map(c=>[c.key,c.id,c.categories,c.messages.map(m=>[m.global_message_id,m.timestamp,m.sender_role,m.text])])];
  const expected=createHash('sha256').update(JSON.stringify(old)).digest('hex');
  assert.equal(await datasetFingerprint(data),expected);
  const restored=await unpackData(await packData(data));
  assert.equal(await datasetFingerprint(restored),expected);
  restored.chats[0].messages.at(-1).text+='新';
  assert.notEqual(await datasetFingerprint(restored),expected);
});

