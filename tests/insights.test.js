import test from 'node:test';
import assert from 'node:assert/strict';
import {summarize} from '../workbench/insights.js';
function chat(id,texts,categories=['reception']){
  return {id,key:id,staff:'小甲',categories,messages:texts.map(([text,role='buyer',timestamp])=>({text,sender_role:role,timestamp}))};
}
const data=(chats,rows={})=>({chats,batches:Object.entries(rows).map(([page_key,records])=>({manifest:{page_key},records}))});
test('same issue is counted once and only flagged after a reply; follow-up can remain open',()=>{
  const c=chat('k',[['周五之前能收到吗？'],['什么时候到货？'],['今天发货','seller'],['到底几号能收到？']]);
  const r=summarize(data([c]));
  assert.equal(r.questions[0].value,1);assert.equal(r.miss.length,1);
  assert.equal(r.repeat[0].again,3);assert.equal(r.questions[0].unanswered[0].at,3);
  assert.equal(r.questions[0].repeated.length,1);
});
test('two-part replies and platform reminders are handled together',()=>{
  const c=chat('k',[['系统提醒：多久到？'],['周五之前能收到吗？'],['今天发货','seller'],['预计明天送到','seller']]);
  const r=summarize(data([c]));
  assert.equal(r.miss.length+r.repeat.length+r.open.length,0);
  assert.equal(r.questions[0].entries[0].at,1);
});
test('anonymous identity, message roles, median and exactly 3 minutes',()=>{
  const c=chat('k',[['多少钱？','buyer','2026-01-01T23:58:00+08:00'],['系统提醒：折扣','seller'],['十元','seller','2026-01-02T00:01:00+08:00']]);
  const row={'聊天键':'k','买家匿名ID':'abc','开始时间':'2026-01-01 23:58:00','客服显示名':'小甲'};
  const r=summarize(data([c],{reception:[row,row,{...row,'买家匿名ID':'','开始时间':''}]}));
  assert.equal(r.hours[23].value,2);assert.equal(r.hours[23].entries.length,1);
  const a=r.team[0];assert.deepEqual([a.records,a.people.size,a.missing,a.sent,a.buyer,a.median,a.slow.length],[3,1,1,1,1,180,1]);
});
test('one chat with multiple products, duplicate consultation, missing key, claims versus real refunds',()=>{
  const c=chat('abc',[['请问有货吗？']],['product','lost']);
  const r={'聊天键':'abc','商品ID':'1','商品标题':'杯子','申请退款金额':'30'};
  const d=data([c],{lost:[r,{'聊天键':'xyz'},{}],product:[r,r,{...r,'商品ID':'2'}],after_sale:[r,{...r,'实际退款金额':'0'},{...r,'实际退款金额':'20'}]});
  const s=summarize(d);
  assert.equal(s.afterSales[0].value,3);
  assert.equal(s.refunds[0].value,1);assert.equal(s.unknownLoss,1);
  assert.deepEqual(s.lostProducts.map(r=>r.value),[1,1]);assert.equal(s.products[0].value,2);
  assert.equal(s.lost[0].entries.length,1);
});
test('chat filters change question evidence while preserving the underlying service totals',()=>{
  const a=chat('a',[['多少钱？']]),b=chat('b',[['多少钱？'],['多少钱？']]);
  const d=data([a,b],{reception:[{'客服显示名':'小甲','聊天键':'a'}]});
  assert.equal(summarize(d).raw[0].value,2);
  const s=summarize(d,'',[b]);assert.equal(s.all.length,1);assert.equal(s.team[0].records,1);assert.equal(s.questions[0].value,1);
  assert.equal(s.team[0].median,null);
});

test('recurring buyer phrases are derived from each shop, independent of the category',()=>{
  for(const term of ['起球','掉色','无线快充','离线翻译','榫卯结构','分屏协作','多端同步','低温发酵','AB-42']){
    const a=chat('a',[[('请问这款会不会'+term+'？')],['稍等，我查一下','seller'],['到底会'+term+'吗']]);
    const b=chat('b',[[term+'吗？']]);
    const d=data([a,b]);
    const r=summarize(d);
    const q=r.questions.find(q=>q.name===term.toLowerCase());
    assert.equal(q?.value,2,term);
    assert.equal(q.repeated.length,1);assert.equal(q.unanswered.length,2);
    assert.equal(summarize(d,'',[a]).questions.find(q=>q.name===term.toLowerCase()).value,1);
    const single=summarize(data([a]));
    assert.equal(single.questions.length,0);
    assert.equal(single.other.length,1);
  }
});
test('only buyer words count and message repetition does not create store trends',()=>{
  const a=chat('a',[['请问会起球吗？'],['会起球吗？'],['能不能起球？']]);
  const b=chat('b',[['会起球吗？','seller'],['系统提醒：会起球吗？']]);
  const r=summarize(data([a,b]));
  assert.equal(r.questions.length,0);
  assert.equal(r.repeat.length,0);
});
test('follow-up separates the initial response, combines consecutive buyer messages and excludes missing times',()=>{
  const m=(v,role,minute)=>[v,role,'2026-12-01T10:0'+minute+':00+08:00'];
  const a=chat('a',[m('发货了吗','buyer',0),m('我看看','seller',1),m('到货呢？','buyer',2),m('你好？','buyer',4),m('稍等，我查一下','seller',5)]);
  const b=chat('b',[['多少钱？'],['我查一下','seller'],['明细已发','seller']]);
  const rows=[a,b].map(c=>({'聊天键':c.key,'客服显示名':c.staff}));
  const r=summarize(data([a,b],{reception:rows}));
  assert.equal(r.waiting.length,1);
  assert.equal(r.delayed.length,1);
  assert.equal(r.delayed[0].at,2);
  assert.equal(r.delayed[0].seconds,180);
  assert.equal(r.team[0].later.length,1);assert.equal(r.team[0].p90,60);
  assert.equal(r.slow.length,0);
});
test('product opportunities require repeated issues and a single product per thread',()=>{
  const chats=['a','b','c','d'].map(id=>chat(id,[['请问这款会起球吗？']],['product']));
  const rows=chats.map(c=>({'商品ID':'A','商品标题':'样品','聊天键':c.key,'客服显示名':c.staff}));
  const q=summarize(data(chats,{product:[...rows,rows[0],{...rows[2],'商品ID':'B'},{...rows[3],'商品ID':'','商品标题':''}],lost:[rows[0],rows[2]]}));
  assert.equal(q.opportunities.length,1);
  const issue=q.opportunities[0];assert.deepEqual([issue.name,issue.value,issue.total,issue.lost.length,issue.followup.length],['起球',2,2,1,2]);
});

test('a shop phrase with a common intent remains visible; filters keep the unclassified question',()=>{
  const a=chat('a',[['这款兼容ZX80吗'],['您好','seller'],['会不会褪色'],['有没有加厚款？']]);
  const b=chat('b',[['请问兼容ZX80吗？'],['褪色吗']]);
  const s=summarize(data([a,b]));
  assert.ok(s.questions.some(r=>r.name==='兼容zx80'&&r.value===2));
  assert.ok(s.questions.some(r=>r.name==='褪色'&&r.value===2));
  assert.equal(s.other.length,1);assert.equal(s.other[0].at,3);
});

test('payment after first buyer only, one per key despite label changes, timing by turn',()=>{
  const t='2026-10-01T10:00:', stamp=n=>t+n+'+08:00';
  const c=chat('q',[['问题','buyer',stamp('00')],['补充','buyer',stamp('03')],['答','seller',stamp('12')],['好','buyer',stamp('20')],['收到','seller',stamp('40')]]),b=chat('b',[['请问','buyer',stamp('21')]]),u=chat('u',[['在吗']]);
  const reception=[c,b,u].map(v=>({'聊天键':v.key,'客服显示名':v.staff,'客服账号ID':'a'}));
  const pay={'聊天键':'q','客服账号ID':'a','客服显示名':'别名','付款时间':stamp('30')};
  const d=data([c,b,u],{reception,transaction:[pay,pay,{...pay,聊天键:'b',付款时间:stamp('01')},{...pay,聊天键:'b',客服账号ID:'z'}]});
  assert.equal(summarize(d).team[0].conversion,null);
  const sale=d.batches[1];sale.coverageDays=['2026-10-01'];
  const a=summarize(d,'小甲').team[0];
  assert.equal(a.conversion,0.5);assert.equal(a.eligible.length,2);assert.equal(a.noReply.length,2);
  assert.equal(a.meanReply,16);assert.equal(a.meanFirst,12);assert.equal(a.fast.length,1);
  sale.coverageDays=[];assert.equal(summarize(d).team[0].conversion,null);
});
