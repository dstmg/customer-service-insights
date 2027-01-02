import test from 'node:test';
import assert from 'node:assert/strict';
import {summarize} from '../workbench/insights.js';
import {buildPerformance,speedGroups} from '../workbench/performance.js';
const start='2026-12-01',end='2026-12-02';
const stamp=(t,day=start)=>day+'T'+t+':00+08:00';
const rec=(聊天键,客服显示名,买家匿名ID,from,to,day=start)=>({聊天键,客服显示名,买家匿名ID,开始时间:stamp(from,day),结束时间:stamp(to,day),未回复:'已回复'});
const order={聊天键:'a',订单ID:'1',父订单ID:'A',付款时间:stamp('09:33'),下单金额:'88.20',实付金额:'80.10',买家匿名ID:'x'};
function sample(orders=[order]){
  const reception=[rec('a','甲','x','09:00','09:30'),rec('b','甲','y','09:10','09:20'),rec('c','甲','z','09:20','09:35'),rec('d','甲','x','11:00','11:30',end),rec('e','乙','x','12:00','12:15')];
  const rows={reception,lost:[{聊天键:'a'},{聊天键:'a'}],transaction:orders,
    product:[{聊天键:'a',商品标题:'插头'},{聊天键:'a',商品标题:'插头'}],quality:[{聊天键:'a',评价分数:'很不满意'},{聊天键:'b',评价分数:''}]};
  const batches=Object.entries(rows).map(([page_key,records])=>({manifest:{page_key,complete:true},records}));
  const chats=reception.map((r,i)=>({key:r.聊天键,staff:r.客服显示名,categories:['reception'],messages:[
    {text:'多久发货？',sender_role:'buyer',timestamp:r.开始时间},
    ...(i===3?[]:[{text:'马上查',sender_role:'seller',timestamp:new Date(Date.parse(r.开始时间)+[190,10,20,0,30][i]*1000).toISOString()}])]}));
  return {start,end,batches,chats};
}
function run(d,staff){return buildPerformance(d,summarize(d,staff).team);}
test('overlap excludes touching intervals, team ID dedup, distinct day visits, weighted averages and case links',()=>{
  const m=run(sample()),a=m.byStaff[0];
  assert.equal(m.people,3);assert.equal(a.peak,2);assert.equal(a.peakCases.length,2);assert.equal(a.returning,1);
  assert.equal(a.traces.length,2);assert.equal(a.rated.length,1);assert.equal(a.bad.length,1);
  assert.equal(a.lost.length,1);assert.equal(a.pendingLoss.length,1);assert.equal(a.paid.length,1);assert.equal(a.perBuyer,80.1);
  assert.equal(m.first,62.5);assert.equal(m.reply,62.5);assert.equal(m.fast,.75);
  const bins=speedGroups(m.byStaff);assert.deepEqual(bins.map(b=>[b.n,b.paid.length]),[[3,0],[1,1],[1,0]]);
  assert.equal(run(sample(),'乙').first,30);assert.equal(run(sample(),'乙').paid.length,0);
});
test('one conversion can contain multiple lines in a parent order; duplicates, missing money and unlinked orders',()=>{
  const m=run(sample([order,order,{...order,订单ID:'2',下单金额:'1.80',实付金额:''},{...order,聊天键:'',订单ID:'3'}]));
  assert.equal(m.orders,1);assert.equal(m.createdAmount,90);assert.equal(m.paidAmount,null);assert.equal(m.perBuyer,null);
  assert.equal(m.conversion,.2);
  assert.equal(run(sample([{...order,订单ID:''}])).orders,null);
  assert.equal(run(sample([order,{...order,下单金额:'400'}])).createdAmount,null);
});
test('missing schema or coverage is distinct from known zero; invalid or absent times',()=>{
  const d=sample([{聊天键:'a'}]);assert.equal(run(d).conversion,null);
  const e=sample([]);assert.equal(run(e).conversion,0);
  e.batches[2].manifest.complete=false;assert.equal(run(e).conversion,null);
  for(const row of e.batches[0].records)row.开始时间='';
  const a=run(e).byStaff[0];assert.equal(a.peak,null);assert.equal(a.perDay,null);
});


test('refund traces require exact paid suborder, no contradictory buyer or product, positive amount and sane event time',()=>{
 const d=sample([{...order,商品ID:'usb'}]);
 const refund={订单ID:'1',实际退款金额:'30',开始时间:stamp('10:00')};
 const records=[{...refund,订单ID:'A'},{...refund,买家匿名ID:'other'},{...refund,实际退款金额:'0'},{...refund,商品ID:'other'},{...refund,开始时间:stamp('09:00')}];
 d.batches.push({manifest:{page_key:'after_sale'},records});
 assert.equal(run(d).byStaff[0].refunded.length,0);
 records.push(refund,refund);
 const fresh={...d};
 assert.equal(run(fresh).byStaff[0].refunded.length,1);
});

import {categoryRecords,localTime} from '../workbench/core.js';
test('scope uses staff ID not aliases, separate non-silent suborders, parent orders, same-chat evidence and payer-days',()=>{
  const d=sample([{...order},{...order,订单ID:'2',付款时间:stamp('08:00')},{...order,订单ID:'3',父订单ID:'B',聊天键:'other',付款时间:stamp('10:00',end)}]);
  const tx=d.batches.find(b=>b.manifest.page_key==='transaction').records;
  for(const r of tx){r.客服账号ID='1';r.客服账号='shop:alias';}
  tx.push({...order,订单ID:'4',父订单ID:'C',采集状态:'silent_no_chat',聊天键:'',客服账号:"静默"});
  for(const r of d.batches[0].records){r.客服账号ID=r.客服显示名==='甲'?'1':'2';r.客服显示名='同名';}
  const a=run(d);
  assert.equal(a.byStaff.length,2);
  const first=a.byStaff[0];assert.equal(categoryRecords(d,'transaction',first.name).length,3);
  assert.equal(first.assignedPeople,1);assert.equal(first.assignedDays,2);
  assert.equal(first.assignedOrders,2);assert.equal(first.assignedLines,3);
  assert.equal(first.orders,1);assert.equal(a.ledger.shopOrders,4);assert.equal(a.ledger.silent.lines,1);
  assert.equal(a.ledger.group.orders,2);
  assert.equal(a.ledger.parts.reduce((x,y)=>x+y,0),2);
  assert(Number.isNaN(localTime('2026-02-30 01:00:00')));
});
test('payments use the selected period including carry-in and exclude later payments',()=>{
  const d=sample([{...order,付款时间:stamp('09:33','2026-12-03')}]);
  d.paymentCarryIn=[{...order,订单ID:'2',父订单ID:'B',下单时间:stamp('23:45','2026-11-30')}];
  const {ledger}=run(d);
  assert.equal(ledger.paidOutside,1);
  assert.equal(ledger.carry,1);
  assert.equal(ledger.shopOrders,1);
  assert.equal(ledger.shopPayerDays,1);
  assert.equal(ledger.group.orders,1);
});
