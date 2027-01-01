import test from 'node:test';
import assert from 'node:assert/strict';
import {plan,ask,Problem,requestBody,checkReview,runReview,validateGroup,batches} from '../workbench/review-engine.js';
import {aggregate,briefPayload,checkBrief,offlineReport} from '../workbench/review-report.js';
const options={shop:'shop-A',model:'deepseek-flash'};
function chats(n){
 return Array.from({length:n},(_,i)=>({id:'C'+i,key:'private-'+i,date:'2026-11-03',categories:['reception',i%2?'lost':'transaction'],staff:'王小黄',messages:[
  {sender_role:'buyer',buyer_raw:'张小蓝',text:'张小蓝 这件会起球吗？13812345678'},
  {sender_role:'seller',text:'王小黄 请看商品说明'}]}));
}
const row=p=>({part:p.part,answer:'只答了一部分',topics:['会起球吗'],observation:'只让买家看说明',evidence:[{id:'M1.1',quote:'会起球吗'},{id:'M2.1',quote:'商品说明'}]});
const ok=group=>({value:{reviews:group.map(row)}});
const parts=b=>JSON.parse(b.messages[1].content).parts;
function runner(units,send,signal=new AbortController().signal){
 const stored=new Map();
 const run=()=>runReview({units,options,send,signal,delay:async()=>{},save:async m=>{for(const [k,v]of m){assert(!stored.has(k));stored.set(k,v);}}});
 return {stored,run};
}
test('no local export cap; stable reuse per shop and unchanged input, no identity leak',async()=>{
 const input=chats(3001),p=await plan(input,options);
 assert.equal(p.readable,3001);
 assert(!/张小蓝|王小黄|13812345678|private-|shop-A/.test(JSON.stringify(requestBody(p.units.slice(0,6),p.options))));
 const [a,b]=p.units;
 assert.equal((await plan([input[1]],options)).units[0].key,b.key);
 for(const extra of [{shop:'B'},{question:'问新问题'},{model:'deepseek-v4-pro'}])assert.notEqual((await plan([input[0]],{...options,...extra})).units[0].key,a.key);
 input[0].messages[0].text+='变更';
 assert.notEqual((await plan([input[0]],options)).units[0].key,a.key);
});
test('long dialogue has no omitted tail, preserves positions and gets context from merged records',async()=>{
 const data=chats(1);const c=data[0];c.messages[0].text='听😀'.repeat(9000)+'最后一句';
 const p=await plan(data,{...options,data:{batches:[{records:[{'聊天键':c.key,'商品标题':'陶瓷花瓶','买家原始昵称':'张小蓝'}]}]}});
 assert(p.units.length>2);
 assert.equal(p.units.flatMap(u=>u.payload.messages.filter(m=>m.role==='buyer')).map(m=>m.text).join(''),c.messages[0].text);
 assert.equal(p.units[0].payload.facts.商品标题[0],'陶瓷花瓶');
 assert.equal(p.split,1);assert(batches(p.units).length>=2);
});
test('partial valid responses commit without automatic retry; invalid, missing and duplicate refs rejected',async()=>{
 const {units}=await plan(chats(6),options);const sizes=[];
 const job=runner(units,async body=>{
  const g=parts(body);sizes.push(g.length);
  return ok(g.slice(0,2));
 });
 assert.deepEqual(await job.run(),units.slice(2).map(u=>u.part));assert.equal(job.stored.size,2);assert.deepEqual(sizes,[6]);
 const u=units[0],r=row(u);
 assert.equal(checkReview({...r,evidence:[{id:'M1.1',quote:'伪造'}]},u),null);
 assert.equal(checkReview({...r,evidence:r.evidence.slice(0,1)},u),null);
 assert.equal(validateGroup([r,r],[u]).size,0);
});
test('empty response is held for review after saving verified units',async()=>{
 const {units}=await plan(chats(7),options);
 const calls=[];const job=runner(units,async body=>{
   const g=parts(body);calls.push(body.max_tokens);return g.length===1&&g[0].part===units[6].part?{value:null}:ok(g);
 });
 assert.deepEqual(await job.run(),[units[6].part]);assert.equal(job.stored.size,6);assert.deepEqual(calls,[8192,4096]);
});
test('network errors never trigger automatic retries, pause preserves committed units, auth failures stop immediately',async()=>{
 const {units}=await plan(chats(8),options);let tries=0;
 const a=runner(units,async body=>{if(++tries>1)throw new Problem('offline','network');return ok(parts(body));});
 await assert.rejects(a.run,/offline/);assert.equal(tries,2);assert.equal(a.stored.size,6);
 const remaining=units.filter(u=>!a.stored.has(u.key));const b=runner(remaining,async body=>ok(parts(body)));
 await b.run();assert.equal(b.stored.size,2);
 let auth=0;const c=runner(units,async()=>{auth++;throw new Problem('401');});
 await assert.rejects(c.run,/401/);assert.equal(auth,1);
 const ctrl=new AbortController();const d=runner(units,async body=>{ctrl.abort();return ok(parts(body));},ctrl.signal);
 await assert.rejects(d.run,/暂停/);assert.equal(d.stored.size,6);
});
test('finish_reason length never counts even syntactically valid JSON; no redirects and tokens tracked',async()=>{
 const fake=async(url,o)=>{assert.equal(url,'https://api.deepseek.com/chat/completions');assert.equal(o.redirect,'error');assert.equal(o.credentials,'omit');
  return Response.json({choices:[{finish_reason:'length',message:{content:'{}'}}],usage:{prompt_tokens:10,completion_tokens:2}});};
 const answer=await ask({},'test',new AbortController().signal,fake);
 assert.equal(answer.value,null);assert.equal(answer.spend.input,10);
});
test('summary validates case IDs and escapes HTML, counts distinct chats',async()=>{
 const p=await plan(chats(2),options);const report=aggregate(p,validateGroup(p.units.map(row),p.units));const input=briefPayload(report,p.options);
 assert.equal(report.done,2);assert.equal(report.topics[0].count,2);
 assert(!JSON.stringify(input).includes('王小黄'));
 const result={summary:'<img src=x>',actions:[{refs:['E1000'],title:'商品页',action:'补充说明'}]};
 assert.equal(checkBrief(result,input),null);result.actions[0].refs=['E1'];
 const html=await offlineReport(report,checkBrief(result,input),'复盘').text();
 assert(!html.includes('<img src=x>'));assert(!html.includes('王小黄'));assert(html.includes('会起球吗'));
});

import {localAnswer,screening,localBrief} from '../workbench/review-local.js';
import {pendingGroups,forecast} from '../workbench/review-engine.js';
test('local screening skips simple complete answers, greetings, buyer-only and duplicate flags',()=>{
 const input=chats(5);
 for(const c of input)c.categories=['reception'];
 const dialogue=(i,q,a)=>{
   input[i].messages=[{text:q,sender_role:'buyer'}];
   if(a)input[i].messages.push({text:a,sender_role:'seller'});
 };
 dialogue(0,'什么时候发货？','明天发货');
 dialogue(1,'能兼容吗？','我帮您核对一下');
 dialogue(2,'您好','亲你好');input[2].categories.push('lost');
 dialogue(3,'这个传感器有货吗？');input[3].categories.push('lost');
 dialogue(4,'什么时候到货？','今天发货');input[4].categories.push('lost','after_sale');
 const data={chats:input,batches:[]};
 assert.deepEqual(screening(data).chats.map(c=>c.id),['C1','C4']);
 assert.match(localAnswer('多少条消息',data,input),/9 条/);
 assert.equal(localAnswer('哪些话术最值得学，为什么？',data,input),'');
});
test('local counts respect selected chat keys and real refunds, do not conflate people and records',()=>{
 const input=chats(3);
 input[2].staff='小白';
 const records=input.map((c,i)=>({'聊天键':c.key,'客服显示名':c.staff,'买家匿名ID':i<2?'anon':'','开始时间':'2026-01-01 '+(i<2?'10':'13')+':20:00','商品标题':i<2?'背包':'手表','实际退款金额':i===2?'5':'0'}));
 const data={chats:input,batches:['reception','product','after_sale'].map(page_key=>({manifest:{page_key},records}))};
 const ask=q=>localAnswer(q,data,input);
 assert.match(ask('哪个客服接待最多'),/王小黄 2 条/);
 assert.match(ask('哪个客服接待最少'),/1. 小白 1 条/);
 assert.match(ask('各客服接待多少人'),/王小黄 1 人.*缺少买家标识/);
 assert.match(ask('哪个客服回复最多'),/王小黄 2 条/);
 assert.match(ask('咨询高低峰'),/10 时 2 条.*13 时 1 条/);
 assert.match(ask('退款商品排行'),/手表 1 条/);assert(!ask('退款商品排行').includes('背包'));
 assert.match(ask('咨询商品排行'),/背包 2 条/);
 assert(!localAnswer('咨询商品排行',data,[input[2]]).includes('背包'));
 assert.equal(ask('为什么这个商品咨询最多？'),'');
});
test('transport uncertainty stays batched, invalid units are isolated and local summary costs zero',async()=>{
 const p=await plan(chats(5),options);
 const u=p.units;
 const risk=new Map([[u[0].key,{}],[u[1].key,{}],[u[2].key,{invalid:true}]]);
 assert.deepEqual(pendingGroups(u,risk).map(g=>g.length),[2,2,1]);
 assert.equal(forecast([],options),0);assert(forecast([],options,true)>0);
 const report=aggregate(p,validateGroup(u.map(v=>({...row(v),action:'先回答，再解释'})),u));
 const b=localBrief(report);assert.equal(b.actions.length,1);
 const html=await offlineReport(report,b,'本机复盘').text();
 assert(html.includes('未另发总结请求')&&!html.includes('undefined 条'));
});
test('non-JSON, HTTP 429, server failures and lost response never cause implicit resends',async()=>{
 for(const error of [new Response('{'),new Response('',{status:429}),new Response('',{status:502}),null]){
  let calls=0;
  const fake=async()=>{calls++;if(!error)throw Error('disconnected');return error;};
  await assert.rejects(ask({},'test',new AbortController().signal,fake));
  assert.equal(calls,1);
 }
});

test('timeout aborts one request, never retries a possibly billed call',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});
 let calls=0;
 const fake=async(url,{signal})=>new Promise((_,reject)=>{
   calls++;signal.addEventListener('abort',()=>reject(Error('timeout')));
 });
 const result=assert.rejects(ask({},'test',new AbortController().signal,fake),/请求超时/);
 t.mock.timers.tick(120001);
 await result;
 assert.equal(calls,1);
});
test('same shop and same chat in different scopes reuse identical units and split only the unverified remainder',async()=>{
 const input=chats(7),p=await plan(input,options),subset=await plan(input.slice(0,5),options);
 assert.deepEqual(p.units.slice(0,5).map(u=>u.key),subset.units.map(u=>u.key));
 const seen=[],remaining=p.units.slice(5);
 await runReview({units:remaining,options,risks:new Map([[remaining[0].key,{invalid:true}]]),signal:new AbortController().signal,
   send:async body=>{seen.push(body.max_tokens);return ok(parts(body));},save:async()=>{}});
 assert.deepEqual(seen,[4096,8192]);
});

test('isolated invalid responses never stall later batches or replay paid parts',async()=>{
 const {units}=await plan(chats(26),options),seen=[];
 const job=runner(units,async body=>{
   const g=parts(body);seen.push(...g.map(p=>p.part));
   if(seen.length===6)return {value:null,issue:'空回复'};
   if(seen.length===18)return {reason:'length',value:ok(g).value};
   return ok(g);
 });
 const failed=await job.run();
 assert.equal(failed.length,12);assert.equal(job.stored.size,14);
 assert.deepEqual(seen,units.map(u=>u.part));
});
test('stop after three wholly invalid batches; do not send further billable requests',async()=>{
 const {units}=await plan(chats(25),options);let n=0;
 const job=runner(units,async()=>{n++;return {value:null};});
 await assert.rejects(job.run,/连续 3 批/);assert.equal(n,3);
});
test('exact evidence from correct message only; harmless wrappers accepted, invented words refused',async()=>{
 const data=chats(1);data[0].messages[0].text='亲     您好  请问\r\n会起球吗？';
 const {units:[u]}=await plan(data,options);
 const a=row(u);a.evidence[0].quote='“您好 请问 会起球吗”';
 assert.equal(checkReview(a,u).evidence[0].quote,'您好  请问\r\n会起球吗');
 const issues=new Map();
 for(const [id,quote,why] of [['M1.1','不可能起球','引用与原话不符'],['M5.1','会起球吗','消息编号不匹配'],['M2.1','会起球吗','引用与原话不符']]){
   a.evidence[0]={id,quote};
   assert.equal(validateGroup([a],[u],issues).size,0);
   assert.equal(issues.get(u.key),why);
 }
});
test('JSON fences, empty response, bad JSON and duplicate part diagnostics',async()=>{
 for(const [content,issue] of [['','空回复'],['broken','返回格式不符'],['\x60\x60\x60json\n{"reviews":[]}\n\x60\x60\x60','']]){
   const r=await ask({},'test',new AbortController().signal,async()=>Response.json({choices:[{finish_reason:'stop',message:{content}}]}));
   assert.equal(r.issue,issue);if(!issue)assert.deepEqual(r.value,{reviews:[]});
 }
 const {units}=await plan(chats(2),options),issues=new Map();
 validateGroup([row(units[0]),row(units[0])],units,issues);
 assert.deepEqual([...issues.values()],['片段编号重复','缺少对应片段']);
});

import {themes,decisions,replyDraft} from '../workbench/review-decisions.js';
test('group labels are derived separately for clothing, electronics and services; overlaps count once',()=>{
 for(const topic of ['衣长','无线充电','预约改期','宠物寄养','语音转写']){
   const entries=['A','B','A'].map((key,index)=>({chat:{key,categories:[]},index,id:'E'+(index+1),r:{answer:'待回传',topics:[topic,topic+'确认'],action:'检查'+topic}}));
   const buckets=themes(entries);
   assert(buckets.some(t=>t.name.includes(topic)&&t.count===2),topic);
   assert.equal(decisions(entries).checks.length,2);
   assert(!JSON.stringify(buckets).includes('面粉'));
 }
});
test('unverified claims stay out of the suggested answer and risks alone do not count as failed replies',()=>{
 const r={answer:'答到点',evidence:[{role:'buyer',quote:'能否加急？'}],verify:'待查',reply:'一定能加急',risk:'时间未确定',topics:['加急']};
 const cases=[{chat:{key:'A',categories:['lost']},r},{chat:{key:'B',categories:[]},r:{...r,answer:'口径不一'}}];
 const d=decisions(cases);
 assert.equal(d.risk.length,1);assert.equal(d.checks.length,1);assert.equal(d.lost.length,1);
 assert(!replyDraft(r).includes('一定能加急'));
 assert.match(localBrief({cases,done:2}).summary,/另有 1 段/);
});
test('all five decision areas render offline with escaped user data and safe references',async()=>{
 const p=await plan(chats(3),options);
 const rows=p.units.map(u=>({...row(u),action:'查明具体需求',owner:'售前',opportunity:'<script>unsafe</script>',verify:'资料待核对'}));
 const r=aggregate(p,validateGroup(rows,p.units));
 const html=await offlineReport(r,localBrief(r),'店铺复盘').text();
 for(const name of ['经营复盘','客服质检','流失分析','商品优化','执行清单'])assert(html.includes(name));
 assert(!html.includes('<script>'));assert(html.includes('&lt;script&gt;'));
 const ids=new Set([...html.matchAll(/ id="([^"]+)"/g)].map(a=>a[1]));
 for(const m of html.matchAll(/href="#([^"]+)"/g))assert(ids.has(m[1]),m[1]);
});
