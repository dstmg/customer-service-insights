// Isolated Chrome, no external requests, fake key. Simulate interruptions across window reloads.
import {chromium} from 'playwright';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import assert from 'node:assert/strict';
const dir=path.resolve(process.env.HARD_CLOSE?'artifacts/review-0124/hard-close':'artifacts/review-0124');await mkdir(dir,{recursive:true});
const files={},day='2026-11-10',csv=[],messages=[],sessions=[];
for(let i=0;i<14;i++){
  csv.push(['r'+i,'key'+i,'success',i<8?'小李':'小谢',day+' 10:00:00','客户甲',i<6?'衬衫':'移动电源'].join(','));
  sessions.push('key'+i+',2');
  for(const [j,text] of [i<6?'这件会掉色吗？客户甲 13812345678':'能无线快充吗？','我帮您核对一下'].entries()){
    messages.push(JSON.stringify({chat_key:'key'+i,global_message_id:'m'+i+'-'+j,sender_role:j?'seller':'buyer',text,date:day,timestamp:day+'T10:0'+j+':00+08:00'}));
  }
}
files['sycm_reception_export_manifest_x.json']=JSON.stringify({page_key:'reception',shop_id:'shop-private',query_start_date:day,query_end_date:day,saved_consultation_count:14,platform_record_count:14,saved_message_count:28,unique_chat_count:14,complete:true});
files['sycm_reception_records_x.csv']=['明细记录ID,聊天键,采集状态,客服显示名,开始时间,买家原始昵称,商品标题',...csv].join('\n');
files['sycm_reception_chat_sessions_x.csv']=['聊天键,消息数',...sessions].join('\n');
files['sycm_reception_messages_x.jsonl']=messages.join('\n');
const file=path.join(dir,'fixture.zip');
execFileSync('python',['-X','utf8','-c','import json,zipfile,sys;z=zipfile.ZipFile(sys.argv[1],"w",zipfile.ZIP_DEFLATED);[z.writestr(n,v) for n,v in json.load(sys.stdin).items()];z.close()',file],{input:JSON.stringify(files)});
const ctx=await chromium.launchPersistentContext('',{headless:true,executablePath:process.env.CHROME_PATH||'C:/Program Files/Google/Chrome/Application/chrome.exe',ignoreDefaultArgs:['--disable-extensions'],args:['--enable-unsafe-extension-debugging','--no-proxy-server','--host-resolver-rules=MAP api.deepseek.com ~NOTFOUND']});
ctx.setDefaultTimeout(7000);
const errors=[],calls=[],sent=new Set();
let app,release,stage='save';
ctx.on('page',p=>p.on('pageerror',e=>errors.push(e.message)));
const sel=k=>app.locator('#ai-'+k);
const shot=name=>app.screenshot({path:path.join(dir,name+'.png')});
async function key(){
 await sel('settings').click();await sel('key').fill('dummy-not-a-real-key');await sel('key-save').click();
}
async function run(){await sel('allow').check();await sel('run').click();}
async function ready(){await sel('ready').waitFor();await app.waitForFunction(()=>!document.querySelector('#ai-allow').disabled);}
try{
 const cdp=await ctx.browser().newBrowserCDPSession();
 const {id}=await cdp.send('Extensions.loadUnpacked',{path:path.resolve(process.argv[2]||'workbench')});
 const url='chrome-extension://'+id+'/index.html';
 await ctx.addInitScript(()=>{
  if(location.protocol!=='chrome-extension:')return;
  chrome.permissions.request=async args=>args.origins[0]==='https://api.deepseek.com/*'&&!window.testDeny;
  window.fetch=async(url,opts)=>{
   if(url!=='https://api.deepseek.com/chat/completions')throw Error('unexpected network');
   const reply=await Promise.race([window.simulate(url,opts.body,opts.headers.Authorization),new Promise((_,reject)=>opts.signal.addEventListener('abort',()=>reject(Error('aborted'))))]);
   return Response.json(reply.json||{}, {status:reply.status||200});
  };
 });
 await ctx.exposeFunction('simulate',async (url,raw,auth)=>{
  const body=JSON.parse(raw),input=JSON.parse(body.messages[1].content);
  assert.equal(auth,'Bearer '+(stage==='replaced'?'mock-replacement-key':'dummy-not-a-real-key'));
  assert(!/13812345678|客户甲|小李|小谢|shop-private|dummy-not-a-real-key/.test(JSON.stringify(body)));
  calls.push(input.parts?.length??'brief');
  let reason='stop',data;
  if(stage==='truncate'){reason='length';stage='ok';}
  else if(stage==='network')return {status:503};
  else if(input.parts){
    if(stage==='hold'){stage='await';await new Promise(resolve=>release=resolve);if(process.env.HARD_CLOSE)return {status:503};}
    if(stage==='save')stage='hold';
    data={reviews:input.parts.map(p=>{
      assert(!sent.has(p.part),'resubmitted a verified part');sent.add(p.part);
      const first=p.messages[0],last=p.messages[1],shirt=first.text.includes('掉色');
      return {part:p.part,topics:[shirt?'清洗会不会褪色':'能否无线快充'],answer:'待回传',
        observation:'买家询问'+(shirt?'清洗是否褪色':'是否支持无线快充')+'，客服说去核对，当前聊天未见后续。',reply:'您看的是哪一款？我核对后告诉您。',
        action:'查清对应款式的参数，补到详情页。',owner:'商品运营',check:'检查同款商品下周还有多少人问。',verify:'核对商品资料',
        evidence:[{id:first.id,quote:first.text.slice(0,5)},{id:last.id,quote:last.text}]};
    })};
  }else if(stage==='breakBrief'){return {status:401};}
  else data={summary:'先把已答应核实的两类问题逐一回访。',actions:[{title:'核对洗护说明',reason:'买家关心清洗风险。',owner:'商品运营',action:'核实洗护标签后更新商品页。',check:'下周看同一问题的咨询量。',refs:['E1']}]};
  return {json:{choices:[{finish_reason:reason,message:{content:data?JSON.stringify(data):'{"reviews":['}}],usage:{prompt_tokens:280,completion_tokens:130}}};
 });
 const open=async()=>{
  app=await ctx.newPage();await app.goto(url);
  await app.waitForFunction(()=>!document.querySelector('#zip-input').disabled);
 };
 await open();await app.locator('#zip-input').setInputFiles(file);await app.locator('#workspace').waitFor();
 await sel('open').click();
 assert.equal(await sel('scope').inputValue(),'smart');
 assert(!await sel('synthesis').isChecked());
 await shot('local');
 await sel('shortcuts').getByText('哪个客服回复最多').click();
 assert.match(await sel('pick').innerText(),/小李 8 条/);
 await sel('question').fill('哪个客服接待最多？');await sel('plan').click();
 await sel('notice').filter({hasText:'小李 8 条'}).waitFor();
 assert.equal(calls.length,0);
 await sel('question').fill('');await sel('synthesis').check();await key();
 await sel('scope').selectOption('lost');await sel('plan').click();
 await sel('notice').filter({hasText:'没有聊天'}).waitFor();
 await sel('scope').selectOption('all');
 await sel('plan').click();await ready();assert.equal(calls.length,0);
 await sel('peek').locator('summary').click();await sel('json').filter({hasText:'[手机号]'}).waitFor();
 await sel('peek').locator('summary').click();await app.setViewportSize({width:1140,height:940});await app.evaluate(()=>scrollTo(0,0));await shot('prepare');
 if(process.env.HARD_CLOSE){
   await app.evaluate(()=>window.testDeny=true);await run();
   await sel('notice').filter({hasText:'尚未授权'}).waitFor();await ready();assert.equal(calls.length,0);
   await app.evaluate(()=>window.testDeny=false);
 }
 const main=app;
 await open();await sel('open').click();await key();
 await sel('scope').selectOption('reception');await sel('synthesis').check();
 await sel('plan').click();await ready();const stale=app;app=main;
 await run();
 await app.waitForFunction(()=>document.querySelector('#ai-coverage').textContent.includes('6 / 14')||document.querySelector('#ai-notice').classList.contains('bad'));
 assert.match(await sel('coverage').innerText(),/6 \/ 14/);
 for(let i=0;i<100&&!release;i++)await app.waitForTimeout(25);
 assert(release);
 app=stale;await run();await ready();assert.match(await sel('notice').innerText(),/另一个工作台/);
 assert.equal(calls.length,2);app=main;
 if(process.env.HARD_CLOSE){
   await app.close();release();
 }else{
   await sel('pause').click();release();await ready();
   await shot('pause');await app.close();
 }
 assert.equal(sent.size,process.env.HARD_CLOSE?6:12);
 await open();await sel('open').click();await sel('restore').click();await ready();
 assert.match(await sel('coverage').innerText(),process.env.HARD_CLOSE?/复用 6/:/复用 12/);
 assert.equal(await sel('settings').innerText(),'AI 设置');
 await key();stage='breakBrief';
 if(process.env.HARD_CLOSE){
   assert.equal(calls.length,2);
   app.once('dialog',d=>d.dismiss());await run();await ready();
   assert.equal(calls.length,2);assert.match(await sel('notice').innerText(),/没有重发/);
   app.once('dialog',d=>d.accept());
 }
 await run();
 await sel('notice').filter({hasText:'API Key 无效'}).waitFor();await ready();
 assert.equal(sent.size,14);
 let count=calls.length;
 await app.evaluate(()=>document.querySelector('#ai-notice').scrollIntoView({block:'center'}));await shot('key-error');
 assert.equal(await sel('settings').innerText(),'重新填写 API Key');
 await sel('notice').getByRole('button',{name:'重新填写 API Key'}).click();
 assert(await sel('key').evaluate(n=>n===document.activeElement));
 await sel('key-save').click();assert(await sel('config').isVisible());
 await sel('key').fill('mock-replacement-key');await sel('key-save').click();
 assert.equal(calls.length,count);
 assert.match(await sel('notice').innerText(),/已保存/);
 assert.match(await sel('coverage').innerText(),/14 \/ 14/);
 await app.reload();await app.locator('#workspace').waitFor();await sel('open').click();await sel('restore').click();await ready();
 assert.match(await sel('run').innerText(),/总结/);
 if(process.env.HARD_CLOSE){
   stage='ok';await key();
 }else{
   await key();stage='breakBrief';await run();await ready();
   await sel('notice').locator('button').click();await sel('key').fill('mock-replacement-key');await sel('key-save').click();
   assert.equal(calls.length,count+1);count++;stage='replaced';
 }
 await run();await sel('notice').filter({hasText:'已完成'}).waitFor();
 const finished=app;
 await ready();app=stale;await run();await ready();
 assert.match(await sel('notice').innerText(),/复用其他窗口/);await app.close();app=finished;
 assert.deepEqual(calls.slice(count),['brief']);await sel('report').locator('[data-case]').first().click();
 await sel('report').locator('.proof').first().click();await app.locator('#chat-messages .highlight').waitFor();
 await app.keyboard.press('Escape');
 await sel('change-key').click();await sel('key').fill('dummy-not-a-real-key');await sel('key-save').click();stage='ok';
 await sel('ask-text').fill('哪个客服接待最多');await sel('ask-preview').click();
 assert.match(await sel('ask-local').innerText(),/小李 8 条/);assert.equal(calls.length,count+1);
 await sel('ask-text').fill('请对比小李和小谢的回复');await sel('ask-preview').click();
 assert.equal(calls.length,count+1);
 await sel('ask-send').click();await sel('answers').locator('summary').waitFor();
 assert.deepEqual(calls.slice(count),['brief','brief']);
 await sel('ask-preview').click();assert.equal(calls.length,count+2);
 await sel('answers').locator('button').first().click();await app.locator('#chat-messages .highlight').waitFor();await app.keyboard.press('Escape');
 const [d]=await Promise.all([app.waitForEvent('download'),sel('download').click()]);
 const html=await readFile(await d.path(),'utf8');assert(html.includes('复核 14 段')&&!html.includes('dummy-not-a-real-key')&&!html.includes('客户甲'));
 const reportFile=path.join(dir,'模拟报告.html');await writeFile(reportFile,html,'utf8');
 const offline=await ctx.newPage();await offline.goto(pathToFileURL(reportFile).href);
 await offline.locator('#digest').waitFor();await offline.locator('#digest a').first().click();
 await offline.locator('.ai-example:visible').waitFor();assert.equal(await offline.locator('.ai-example:visible').count(),1);
 await offline.locator('nav a[href="#questions"]').click();assert.match(await offline.locator('#questions').innerText(),/对比客服/);
 await offline.locator('nav a[href="#cases"]').click();await offline.locator('.case-list').waitFor();await offline.close();
 const qualityTab=sel('report').locator('[data-view-tab=quality]');
 await qualityTab.click();assert.match(await sel('report').locator('[data-view-panel=quality]').innerText(),/核实前/);
 await sel('report').locator('[data-view-tab=todo]').click();assert.match(await sel('report').locator('[data-view-panel=todo]').innerText(),/怎么验收/);
 await sel('report').locator('[data-view-tab=main]').click();
 await sel('report').scrollIntoViewIfNeeded();await app.evaluate(()=>document.getElementById('ai-report').scrollIntoView({block:'start'}));await shot('report');
 await sel('plan').click();await sel('notice').filter({hasText:'未发起请求'}).waitFor();
 assert.equal(count+2,calls.length);
 await sel('scope').selectOption('reception');await sel('plan').click();await ready();
 assert(await sel('run').isHidden());assert.equal(calls.length,count+2);
 await sel('synthesis').uncheck();await sel('plan').click();await ready();
 assert.match(await sel('report').innerText(),/本机汇总/);assert.equal(calls.length,count+2);
 await sel('question').fill('哪种问题最多？');await sel('plan').click();
 await sel('notice').filter({hasText:'本机统计'}).waitFor();
 assert.equal(calls.length,count+2);
 await sel('question').fill('哪些话值得改？');await sel('plan').click();await ready();assert.match(await sel('coverage').innerText(),/复用 0/);
 stage='truncate';await run();await ready();
 assert.match(await sel('issues').innerText(),/输出截断 6/);
 assert.match(await sel('coverage').innerText(),/8 \/ 14/);
 assert.match(await sel('report').innerText(),/阶段建议/);
 assert.equal(calls.length,count+5);
 app.once('dialog',d=>d.dismiss());await run();await ready();assert.equal(calls.length,count+5);
 stage='network';app.once('dialog',d=>d.accept());await run();await ready();
 assert.match(await sel('notice').innerText(),/503/);assert.equal(calls.length,count+6);
 app.once('dialog',d=>d.accept());stage='ok';await run();await ready();
 assert.match(await sel('report').innerText(),/本机汇总/);assert.equal(calls.at(-1),1);
 assert.deepEqual(calls.slice(count+2),[6,6,2,1,1,1,1,1,1,1]);
 const total=calls.length;
 stage='breakBrief';await sel('ask-text').fill('怎么改');await sel('ask-preview').click();await sel('ask-send').click();
 await sel('ask-local').locator('button').click();await sel('key').fill('dummy-not-a-real-key');await sel('key-save').click();
 assert.equal(calls.length,total+1);
 stage='network';await sel('ask-text').fill('怎么改');await sel('ask-preview').click();await sel('ask-send').click();
 await sel('ask-local').filter({hasText:'可能已扣费'}).waitFor();assert.equal(calls.length,total+2);
 app.once('dialog',d=>d.dismiss());await sel('ask-send').click();await ready();assert.equal(calls.length,total+2);
 // Simulate a local quota failure between server response and commit.
 await sel('focus').selectOption('客服质检与培训');
 await sel('question').fill('');await sel('plan').click();await ready();
 await app.evaluate(()=>{
   const put=IDBObjectStore.prototype.put;
   IDBObjectStore.prototype.put=function(value,key){
     if(this.name==='reviews'&&value?.answer){
       IDBObjectStore.prototype.put=put;
       throw new DOMException('full','QuotaExceededError');
     }
     return put.apply(this,arguments);
   };
 });
 stage='ok';const pre=calls.length;await run();await ready();
 assert.match(await sel('notice').innerText(),/未能保存/);assert.equal(calls.length,pre+1);
 app.once('dialog',d=>d.dismiss());await run();await ready();assert.equal(calls.length,pre+1);
 await sel('allow').check();await sel('fresh').click();await ready();
 assert.match(await sel('notice').innerText(),/未重发旧请求/);assert.equal(calls.length,pre+3);
 await app.evaluate(()=>scrollTo(0,0));
 await app.setViewportSize({width:390,height:800});await app.evaluate(()=>scrollTo(0,0));await shot('narrow');
 assert(await app.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
 if(process.env.HARD_CLOSE)console.log('PASS permission denial and unplanned close during pending request');
 assert.deepEqual(errors,[]);console.log('PASS popup manifest, consent, redaction, truncated output, manual pause, close/reopen, no resubmission, summary-only recovery, offline report, evidence, custom prompt, multiple windows, local stats, HTTP 503, quota, fresh-only, narrow.',calls);
} catch(e){console.log(errors,stage,calls,await sel('notice').textContent({timeout:200}).catch(()=>''));await shot('error').catch(()=>{});throw e;}
finally{await ctx.close();}
