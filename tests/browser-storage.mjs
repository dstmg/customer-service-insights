// Isolated Chrome profile. No login, real orders or customer messages.
import {chromium} from 'playwright';
import path from 'node:path';
import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
const dir=path.resolve('artifacts/guide-094');
await mkdir(dir,{recursive:true});
const ctx=await chromium.launchPersistentContext('',{
  headless:true,executablePath:process.env.CHROME_PATH||'C:/Program Files/Google/Chrome/Application/chrome.exe',
  ignoreDefaultArgs:['--disable-extensions'],args:['--enable-unsafe-extension-debugging'],
  viewport:{width:1280,height:1000},acceptDownloads:true
});
ctx.setDefaultTimeout(6000);
const errors=[];
ctx.on('page',page=>page.on('pageerror',e=>errors.push(e.message)));
const page=await ctx.newPage();
const action=name=>page.locator('[data-action="'+name+'"]');
const card=page.locator('.sycm-exporter-card');
const shot=async name=>{
  await card.evaluate(el=>el.scrollTop=0);
  await card.screenshot({path:path.join(dir,name+'.png')});
};
const open=async()=>{
  await page.goto('https://sycm.taobao.com/qos/service/frame/performance/detail/new');
  await page.locator('#sycm-product-chat-exporter-launch').click();
  await page.waitForSelector('[data-action=detect]:enabled');
};
const query=async(start,end=start,sale=false,extra='')=>{
  const label=sale?'成交明细':'接待明细';
  const api=sale?'/csp/api/store/sale/detail/list':'/csp/api/ww/consultation/detail/list';
  await page.evaluate(async ([label,url])=>{
    document.querySelector('[role=tab]').textContent=label;
    await fetch(url).then(r=>r.json());
  },[label,api+'?startDate='+start+'&endDate='+end+'&pageNo=1&pageSize=10'+extra]);
  await page.locator('.sycm-exporter-query').filter({hasText:label}).filter({hasText:end}).waitFor();
};
const count=async n=>page.locator('[data-count]').filter({hasText:'已选 '+n+'/6'}).waitFor();
try{
  const cdp=await ctx.browser().newBrowserCDPSession();
  const {id}=await cdp.send('Extensions.loadUnpacked',{path:path.resolve(process.argv[2]||'workbench')});

  const calls=[];
  await ctx.route('https://sycm.taobao.com/**',route=>{
    const url=new URL(route.request().url()),detail=url.searchParams.get('dataId');
    if(!url.pathname.startsWith('/csp/api/'))return route.fulfill({contentType:'text/html',body:'<!doctype html><meta charset="utf-8"><div role="tab" aria-selected="true">接待明细</div>'});
    if(detail)calls.push(detail);
    const n=16,size=Number(url.searchParams.get('pageSize'))||10,start=(Number(url.searchParams.get('pageNo'))-1)*size;
    const dataSource=detail?[{msgId:'m'+detail,msg:'咨询',gmtCreated:'2026-12-27 10:00:00'}]:
      Array.from({length:n},(_,i)=>({sellerId:'s',buyerId:'b'+i,accountId:'a',id:'k'+i,dateId:url.searchParams.get('startDate')})).slice(start,start+size);
    return route.fulfill({json:{code:0,data:{count:detail?1:n,dataSource}}});
  });
  await open();
  const day='2026-12-27';
  await query(day);await action('queue-add').click();await count(1);
  await page.evaluate(()=>{
    navigator.storage.estimate=async()=>({usage:10,quota:100});
  });
  await action('queue-run').click();
  const status=page.locator('.sycm-exporter-status');
  await status.filter({hasText:'空间不足'}).waitFor();assert.equal(calls.length,0);
  await page.evaluate(()=>{
    navigator.storage.estimate=async()=>({usage:0,quota:2**30});
    const put=IDBObjectStore.prototype.put;
    let seen=0;
    IDBObjectStore.prototype.put=function(...args){
      if(this.name==='sessions'&&++seen===13)throw new DOMException('Connection is closing because of IO error FILE_ERROR_NO_SPACE','UnknownError');
      return put.apply(this,args);
    };
  });
  await action('queue-run').click();
  await action('queue-run').filter({hasText:'继续'}).waitFor();
  await status.filter({hasText:'空间不足'}).waitFor();
  const inspect=()=>page.evaluate(async()=>{
    const db=await new Promise(resolve=>{const r=indexedDB.open('sycm-product-chat-exporter');r.onsuccess=()=>resolve(r.result);});
    const sizes={};
    for(const n of ['batches','messages','sessions','chat_cache','consultations','list_pages']){
      sizes[n]=await new Promise(ok=>{const r=db.transaction(n).objectStore(n).count();r.onsuccess=()=>ok(r.result);});
    }db.close();return sizes;
  });
  const checkpoint=await inspect();
  assert(checkpoint.sessions>0&&checkpoint.sessions<16);assert.equal(checkpoint.messages,checkpoint.sessions);
  console.log('PASS quota preflight & IO failure',checkpoint);
  await page.locator('.journey-storage summary').click();
  page.once('dialog',d=>d.accept());
  await action('space-cache').click();
  await page.locator('[data-space-note]').filter({hasText:'已清'}).waitFor();
  assert.equal((await inspect()).chat_cache,0);
  calls.length=0;
  await open();await query(day);await action('queue-run').click();
  await page.locator('.sycm-exporter-coverage-item.complete').waitFor();
  assert.equal(calls.length,16-checkpoint.sessions);
  console.log('PASS resume after reload without shared cache',calls.length);
  await query('2026-12-28');await action('switch-range').click();await count(1);
  await page.locator('.journey-storage summary').click();
  await page.locator('[data-old] option[value="0"]').waitFor({state:'attached'});
  await page.locator('[data-old]').selectOption('0');
  await card.screenshot({path:path.join(dir,'storage.png')});
  const [zip]=await Promise.all([page.waitForEvent('download'),action('old-backup').click()]);
  execFileSync('python',['-c','import sys,zipfile;z=zipfile.ZipFile(sys.argv[1]);assert not z.testzip() and any("2026-12-27" in f for f in z.namelist())',await zip.path()]);
  page.once('dialog',d=>d.dismiss());await action('old-remove').click();assert.equal((await inspect()).sessions,16);
  page.once('dialog',d=>d.accept());await action('old-remove').click();
  await page.locator('[data-space-note]').filter({hasText:'已删除'}).waitFor();
  assert(Object.values(await inspect()).every(x=>x===0));await count(1);
  await page.evaluate(()=>{
    let checks=0;
    navigator.storage.estimate=async()=>({usage:0,quota:++checks>2?100:2**30});
    const now=Date.now;
    let time=0;
    Date.now=()=>now()+(time+=3100);
  });
  calls.length=0;
  await action('queue-run').click();
  await status.filter({hasText:'空间不足'}).waitFor();
  assert.equal(calls.length,0);console.log('PASS quota drop during collection');
  assert.deepEqual(errors,[]);console.log('PASS backup, cancel, cleanup, protected new queue');
} catch(e){console.log((await card.innerText()).slice(-550));throw e;}finally{await ctx.close();}
