import test from 'node:test';
import assert from 'node:assert/strict';
import {createLocalTask} from '../workbench/local-ai.js';
function sample(n=6){const chats=Array.from({length:n},(_,i)=>({id:`C${String(i+1).padStart(4,'0')}`,key:'key'+i,categories:['reception','lost'],messages:[{global_message_id:'m'+i,sender_role:'buyer',text:'请问多久发货，电话13812345678',timestamp:'2026-12-01',buyer_raw:'测试买家'},{global_message_id:'s'+i,sender_role:'seller',text:'请稍等，我先核对实际库存',timestamp:'2026-12-01'}]}));return {shop:'test',start:'2026-12-01',end:'2026-12-01',chats,batches:[{manifest:{page_key:'reception'},records:chats.map(c=>({'聊天键':c.key,'商品标题':'烘焙面粉','评价分数':'','采集状态':'success'}))}]};}
test('report input keeps scope, batches and redacted evidence IDs without a result schema',async()=>{
  const data=sample();
  const {packet}=await createLocalTask(data,data.chats);
  assert.equal(packet.version,2);
  assert.equal(packet.coverage.chats,6);
  assert.equal(packet.batches.length,2);
  assert.ok(packet.batches[0].input.conversations[0].messages[0].id);
  assert.ok(!JSON.stringify(packet).includes('13812345678'));
  assert.equal(Object.hasOwn(packet,'result_schema'),false);
});
