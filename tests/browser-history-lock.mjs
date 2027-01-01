// Isolated Chrome, no external requests, fake key. Simulate interruptions across window reloads.
import {chromium} from 'playwright';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import assert from 'node:assert/strict';
const prior=(process.argv[2]||'workbench').includes('0.12.2');
const dir=path.resolve('artifacts/history-0123');await mkdir(dir,{recursive:true});
const files={},day='2026-12-01',csv=[],messages=[],sessions=[];
for(let i=0;i<14;i++){
  const day="2026-12-"+String(i*2+1).padStart(2,"0");
  csv.push(['r'+i,'key'+i,'success',i<8?'小李':'小谢',day+' 10:00:00','客户甲',i<6?'衬衫':'移动电源'].join(','));
  sessions.push('key'+i+',2');
  for(const [j,text] of [i<6?'这件会掉色吗？客户甲 13812345678':'能无线快充吗？','我帮您核对一下'].entries()){
    messages.push(JSON.stringify({chat_key:'key'+i,global_message_id:'m'+i+'-'+j,sender_role:j?'seller':'buyer',text,date:day,timestamp:day+'T10:0'+j+':00+08:00'}));
  }
}
files['sycm_reception_export_manifest_x.json']=JSON.stringify({page_key:'reception',shop_id:'shop-private',query_start_date:day,query_end_date:'2026-12-31',saved_consultation_count:14,platform_record_count:14,saved_message_count:28,unique_chat_count:14,complete:true});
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
  if(stage==='truncate'){reason='length';stage='save';}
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
 await key();await sel('scope').selectOption('all');await sel('plan').click();await ready();
 await run();
 for(let i=0;i<100&&!release;i++)await app.waitForTimeout(25);
 assert(release);
 const $=id=>app.locator('#history-'+id);
 await app.locator('[data-tab=data]').click();await app.setViewportSize({width:1152,height:920});
 await $('select').selectOption({index:1});
 await $('start').fill('2026-12-01');await $('end').fill('2026-12-24');
 for(const name of ['open','merge','range'])assert(await $(name).isDisabled());
 await shot(prior?'before':'locked');
 console.log('reproduced date and batch editable but three buttons disabled during pending request');
 if(prior){
   await app.locator('[data-tab=ai]').click();await sel('pause').click();
   await app.locator('[data-tab=data]').click();
 }else{
   await $('pause').click();assert(await $('range').isDisabled());
 }
 release();await app.waitForFunction(()=>!document.querySelector('#history-range').disabled);
 assert.equal(sent.size,12);assert.equal(calls.length,2);
 assert.equal(await $('end').inputValue(),'2026-12-24');
 const view=async (end,n)=>{
   await $('end').fill('2026-12-'+end);await $('range').click();
   await app.waitForFunction(()=>!document.querySelector('#history-range').disabled);
   assert.match(await app.locator('#period').innerText(),new RegExp('12-'+end));
   assert.equal(await app.locator('[data-metric=reception] strong').innerText(),String(n));
   console.log('PASS 12/01 to 12/'+end,n,'records');
 };
 await view(24,12);await view(18,9);await shot(prior?'prior-active':'active');
 if(!prior){
   const same=async()=>assert.match(await app.locator('#period').innerText(),/12-18/);
   assert(await $('lock').isHidden());
   await $('start').fill('');await $('range').click();await same();assert.match(await $('feedback').innerText(),/填写/);
   await $('start').fill('2026-12-24');await $('range').click();await same();assert.match(await $('feedback').innerText(),/不能晚于/);
   await $('start').fill('2026-11-01');await $('end').fill('2026-11-30');await $('range').click();
   await $('feedback').filter({hasText:'没有导入记录'}).waitFor();await same();
   await $('merge').click();await app.waitForFunction(()=>!document.querySelector('#history-range').disabled);
   assert.equal(await $('end').inputValue(),'2026-12-31');
   await view(18,9);
   await $('open').click();await app.locator('#status').filter({hasText:'已打开历史快照'}).waitFor();
   assert.equal(await $('start').inputValue(),'2026-12-01');assert.equal(await $('end').inputValue(),'2026-12-31');
   assert.equal(await $('select').locator('option').count(),2);
   await app.setViewportSize({width:390,height:900});await shot('narrow');
   assert(await app.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
   await app.locator('[data-tab=ai]').click();await sel('restore').click();await ready();
   assert.match(await sel('coverage').innerText(),/复用 12/);assert.equal(calls.length,2);
   console.log('PASS missing/reversed/uncovered dates, original snapshot, narrow, AI checkpoint');
 }
 assert.deepEqual(errors,[]);
 console.log('PASS two requests only, pause saved batch');
}finally{await ctx.close();}
