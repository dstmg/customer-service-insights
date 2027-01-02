// Isolated Chrome, no external requests, fake key. Simulate interruptions across window reloads.
import {chromium} from 'playwright';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import assert from 'node:assert/strict';

const dir=path.resolve('artifacts/storage-0130');await mkdir(dir,{recursive:true});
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
files['sales/sycm_transaction_export_manifest_x.json']=JSON.stringify({page_key:'transaction',shop_id:'shop-private',query_start_date:day,query_end_date:'2026-12-31',saved_consultation_count:1,platform_record_count:1,saved_message_count:2,unique_chat_count:1,complete:true});
files['sales/sycm_transaction_records_x.csv']='明细记录ID,聊天键,采集状态,客服显示名,开始时间,付款时间\nt1,key0,success,店员账号,2026-12-01 10:01:00,2026-12-01 11:00:00';
files['sales/sycm_transaction_chat_sessions_x.csv']='聊天键,消息数\nkey0,2';
files['sales/sycm_transaction_messages_x.jsonl']=messages.slice(0,2).join('\n');
const file=path.join(dir,'fixture.zip');
execFileSync('python',['-X','utf8','-c','import json,zipfile,sys;z=zipfile.ZipFile(sys.argv[1],"w",zipfile.ZIP_DEFLATED);[z.writestr(n,v) for n,v in json.load(sys.stdin).items()];z.close()',file],{input:JSON.stringify(files)});
const second=path.join(dir,'second.zip');
execFileSync('python',['-X','utf8','-c','import json,zipfile,sys;z=zipfile.ZipFile(sys.argv[1],"w",zipfile.ZIP_DEFLATED);[z.writestr(n,v) for n,v in json.load(sys.stdin).items()];z.close()',second],{input:JSON.stringify(files).replaceAll('shop-private','shop-other')});
const ctx=await chromium.launchPersistentContext('',{headless:true,executablePath:process.env.CHROME_PATH||'C:/Program Files/Google/Chrome/Application/chrome.exe',ignoreDefaultArgs:['--disable-extensions'],args:['--enable-unsafe-extension-debugging','--no-proxy-server','--host-resolver-rules=MAP api.deepseek.com ~NOTFOUND']});
ctx.setDefaultTimeout(7000);
try{
 const cdp=await ctx.browser().newBrowserCDPSession();
 const {id}=await cdp.send('Extensions.loadUnpacked',{path:path.resolve(process.argv[2]||'workbench')});
 const app=await ctx.newPage(), errors=[];app.on('pageerror',e=>errors.push(e.message));
 await app.goto('chrome-extension://'+id+'/index.html');
 const tab=t=>app.locator('[data-tab="'+t+'"]').click();
 const load=async(file,shop)=>{
   await app.waitForFunction(()=>!document.querySelector("#zip-input").disabled);
   await app.locator('#zip-input').setInputFiles(file);
   await app.locator('#subtitle').filter({hasText:shop}).waitFor();
 };
 await load(file,'shop-private');
 await tab('service');
 const first=app.locator('#service-summary .follow-review').first();
 await first.screenshot({path:path.join(dir,'staff.png')});
 assert.match(await first.innerText(),/12.5%/);
 await first.locator('.number-link').first().click();await app.locator('#review-dialog').waitFor();await app.keyboard.press('Escape');
 await load(second,'shop-other');
 await tab('data');
 const old=app.locator('#disk-old');
 await old.locator('option').filter({hasText:'shop-private'}).waitFor({state:'attached'});
 assert.equal(await old.locator('option').count(),2);
 await old.selectOption({index:1});
 for(const yes of [false,true]){
   app.once('dialog',d=>yes?d.accept():d.dismiss());
   await app.locator('#disk-delete').click();
   if(yes)await app.locator('#disk-note').filter({hasText:'已删除'}).waitFor();
   else assert.equal(await old.locator('option').count(),2);
 }
 await app.reload();await app.locator('#subtitle').filter({hasText:'shop-other'}).waitFor();await tab('data');
 await old.locator('option').filter({hasText:'暂无'}).waitFor({state:'attached'});
 assert.equal(await app.locator('#history-select option').count(),2);
 assert.deepEqual(errors,[]);console.log('PASS conversion and drilldown, protected current snapshot, cancel, delete and reload');
}finally{await ctx.close();}
