// Offline, isolated profile. Seed the collector with six synthetic batches, never a real account.
import {chromium} from 'playwright';
import {mkdir,stat,unlink,writeFile} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import path from 'node:path';
import assert from 'node:assert/strict';
const dir=path.resolve(process.env.TEST_OUTPUT||'artifacts/large-zip');
await mkdir(dir,{recursive:true});
const zip=path.join(dir,'synthetic-deflate.zip'),legacy=path.join(dir,'synthetic-store.zip');
const errors=[];
const full=process.env.ZIP_STRESS==='1';
const context=await chromium.launchPersistentContext('',{
  headless:true,executablePath:process.env.CHROME_PATH||'C:/Program Files/Google/Chrome/Application/chrome.exe',
  ignoreDefaultArgs:['--disable-extensions'],args:['--enable-unsafe-extension-debugging'],
  downloadsPath:dir,acceptDownloads:true
});
let source,app;
try{
  const cdp=await context.browser().newBrowserCDPSession();
  const {id}=await cdp.send('Extensions.loadUnpacked',{path:path.resolve(process.argv[2]||'workbench')});
  context.on('page',p=>p.on('pageerror',e=>errors.push(e.message)));
  await context.route('https://sycm.taobao.com/**',r=>
    r.fulfill({contentType:'text/html',body:'<!doctype html><html><head><meta charset="utf-8"></head><body><div role="tab" aria-selected="true">接待明细</div></body></html>'}));
  source=await context.newPage();
  await source.goto('https://sycm.taobao.com/qos/service/frame/performance/detail/new');
  const open=async()=>source.locator('#sycm-product-chat-exporter-launch').click();
  await open();
  await source.waitForFunction(()=>indexedDB.databases().then(rows=>rows.some(r=>r.name==='sycm-product-chat-exporter')));
  const count=await source.evaluate(async full=>{
    const db=await new Promise((resolve,reject)=>{
      const req=indexedDB.open('sycm-product-chat-exporter',3);
      req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);
    });
    function put(name,rows){
      return new Promise((resolve,reject)=>{
        const tx=db.transaction(name,'readwrite');
        for(const row of rows)tx.objectStore(name).put(row);
        tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error);
      });
    }
    const date='2026-10-01', timestamp=date+'T12:00:00+08:00', queries=[];
    let total=0;
    const paths={reception:'ww/consultation/detail/list',transaction:'store/sale/detail/list',lost:'inquiry/loss/list',quality:'evaluation/detail/list',product:'item/detail/cst/list.json',after_sale:'refund/all/detail/list'};
    for(const [page,path] of Object.entries(paths)){
      const n=full?40500:(page==='reception'?36000:4000),key=page+'-chat';
      queries.push({batchId:page,pageKey:page,path:'/csp/api/'+path,shopId:'synthetic',startDate:date,endDate:date,status:'complete',signature:page});
      await put('batches',[{id:page,shop_id:'synthetic',shop_verified:true,page_key:page,status:'complete',platform_record_count:1,query_start_date:date,query_end_date:date}]);
      await put('consultations',[{id:page,batch_id:page,consultation_id:page,chat_key:key,capture_status:'success',start_time:timestamp}]);
      await put('sessions',[{id:page,batch_id:page,chat_key:key,message_count:n,source_message_count:n,status:'success',associated_product_ids:[]}]);
      for(let i=0;i<n;i+=500){
        const rows=Array.from({length:500},(_,j)=>{
          const id=page+'-'+String(i+j).padStart(6,'0');
          const bytes=crypto.getRandomValues(new Uint8Array(3072));
          return {id,batch_id:page,chat_key:key,global_message_id:id,date,timestamp,sender_role:'buyer',text:'测试发货，行\n'+id,extra:bytes.toBase64?bytes.toBase64():btoa(String.fromCharCode(...bytes))};
        });
        await put('messages',rows);
      }
      total+=n;
    }
    await put('settings',[{id:'queue',queries}]);
    db.close();return total;
  },full);
  console.log('seeded',count);
  await source.reload();await open();
  const download=source.waitForEvent('download',{timeout:480000});
  await source.locator('[data-action=queue-package]').click();
  const file=await download;
  await file.saveAs(zip);
  assert.match(file.suggestedFilename(),/_完整\.zip$/);
  await file.delete();
  const sizes=JSON.parse(execFileSync('python',['-c',`import json,sys,zipfile,shutil
with zipfile.ZipFile(sys.argv[1]) as z, zipfile.ZipFile(sys.argv[2],'w',zipfile.ZIP_STORED) as out:
 assert len(z.infolist())==25
 assert sum(f.compress_type==8 for f in z.infolist())>=6
 for f in z.infolist():
  with z.open(f) as src, out.open(f.filename,'w') as dst: shutil.copyfileobj(src,dst)
 print(json.dumps({'largest':max(f.file_size for f in z.infolist()),'expanded':sum(f.file_size for f in z.infolist())}))`,zip,legacy],{encoding:'utf8'}));
  sizes.packed=(await stat(zip)).size;
  assert.ok(sizes.packed>150*1048576 && sizes.expanded>200*1048576 && sizes.largest>100*1048576);
  if(full)assert.ok(sizes.packed>512*1048576 && sizes.expanded>1000*1048576 && sizes.expanded<=1024**3);
  console.log('PASS backup download and independent ZIP verification',sizes);
  app=await context.newPage();
  app.on('crash',()=>console.error('workbench crashed'));
  app.on('console',msg=>console.log('browser',msg.text().slice(0,160)));
  await app.addInitScript(()=>addEventListener('DOMContentLoaded',()=>{
    const status=document.querySelector('#status');
    if(status)new MutationObserver(()=>{if(!status.textContent.startsWith('正在校验'))console.log(status.textContent);}).observe(status,{childList:true});
  }));
  await app.goto('chrome-extension://'+id+'/index.html');
  await app.waitForFunction(()=>document.readyState==='complete'&&!document.querySelector('#zip-input').disabled);
  async function verify(expected){
    await app.waitForFunction(pattern=>new RegExp(pattern+'|失败|未通过').test(document.querySelector('#status').textContent)&&!document.querySelector('#zip-input').disabled,expected,{timeout:480000});
    assert.match(await app.locator('#status').innerText(),new RegExp(expected));
    assert.deepEqual(await app.locator('.metric strong').allTextContents(),Array(6).fill('1'));
    assert.ok((await app.locator('#attention').innerText()).includes(count.toLocaleString('en-US')));
  }
  await app.locator('#zip-input').setInputFiles(legacy);
  await verify('已导入 6');
  console.log('PASS old STORE ZIP import');
  await app.reload();await verify('已恢复');
  await app.locator('#zip-input').setInputFiles(zip);
  await verify('已经导入');
  console.log('PASS persisted data and DEFLATE duplicate');
  await app.reload();await verify('已恢复');
  // Update one message in this synthetic profile so direct save must persist a new snapshot.
  await source.evaluate(async()=>{
    const db=await new Promise((resolve,reject)=>{
      const req=indexedDB.open('sycm-product-chat-exporter',3);
      req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);
    });
    await new Promise((resolve,reject)=>{
      const tx=db.transaction('messages','readwrite'),store=tx.objectStore('messages'),r=store.get('lost-000000');
      r.onsuccess=()=>store.put({...r.result,text:'新批次测试'});
      tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error);
    });
    db.close();
  });
  await source.locator('[data-action=workbench-save]').click();
  await verify('已导入 6');
  await app.waitForFunction(()=>document.querySelector('#receive-collection').hidden);
  await app.waitForFunction(()=>document.querySelectorAll('#history-select option').length===3);
  await app.reload();await verify('已恢复');
  await app.locator('[data-tab=data]').click();
  await app.locator('#history-select option').nth(2).waitFor({state:'attached',timeout:60000});
  await app.locator('#history-select').selectOption({index:1});
  await app.locator('#history-open').click();
  await verify('已打开历史快照');
  await app.reload();await verify('已恢复');
  assert.deepEqual(errors,[]);
  console.log('PASS direct transfer, second distinct snapshot, no duplicate history');
  await writeFile(path.join(dir,'checks.json'),JSON.stringify({sizes,count,chrome:context.browser().version(),errors}));
} catch(e) {
  console.error('page errors',errors,await app?.locator('#status').textContent({timeout:1500}).catch(()=>''),await source?.locator('.sycm-exporter-status').textContent({timeout:1500}).catch(()=>''));
  throw e;
} finally {
  await context.close();
  for(const f of [zip,legacy])await unlink(f).catch(()=>{});
}
