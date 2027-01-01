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
  await ctx.route('https://sycm.taobao.com/**',r=>{
    const url=new URL(r.request().url());
    if(url.pathname.startsWith('/csp/api/'))return r.fulfill({json:{code:0,data:{count:1,dataSource:[
      url.pathname==='/csp/api/detail/list'?{msgId:'one',msg:'模拟咨询',gmtCreated:'2026-12-27 10:00:00'}:{sellerId:'demo',buyerId:'buyer',accountId:'shop',id:'demo',dateId:url.searchParams.get('startDate')}
    ]}}});
    return r.fulfill({contentType:'text/html',body:'<!doctype html><meta charset="utf-8"><div role="tab" aria-selected="true">接待明细</div>'});
  });
  await open();
  assert(await action('queue-add').isDisabled());
  await action('help').click();
  await page.locator('#journey-how').waitFor();
  await shot('使用方法');
  await page.keyboard.press('Escape');
  assert(await page.locator('#journey-how').isHidden());
  const old='2026-12-27',nov=['2026-11-01','2026-11-30'];
  // Original screenshot: the previous date was added but never collected.
  await query(old);
  await action('queue-add').click();
  await count(1);
  await query(...nov);
  assert(await action('old-zip').isHidden());
  assert(await action('queue-package').isDisabled());
  assert.match(await page.locator('[data-range-info]').textContent(),/0\/1/);
  await shot('切换未采集日期');
  await action('switch-range').click();
  await count(1);
  await query(old);
  await action('switch-range').click();
  await count(1);
  await action('detect').click();
  await page.locator('.sycm-exporter-queue-details summary').click();
  await page.getByRole('button',{name:'移除接待明细'}).click();
  await count(0);
  await page.locator('.sycm-exporter-queue-details summary').click();
  await action('detect').click();
  await shot('首次使用');
  await action('queue-add').click();
  await count(1);
  await action('queue-run').click();
  await page.locator('.sycm-exporter-coverage-item.complete').waitFor();
  await action('queue-add').click();
  assert.equal(await page.locator('.sycm-exporter-coverage-item.complete').count(),1);
  await query(...nov);
  assert(await action('queue-add').isHidden());
  assert(await action('queue-run').isDisabled());
  assert.equal(await page.locator('[data-range-notice]:visible').count(),1);
  assert.equal(await page.locator('[data-feedback]:visible').count(),0);
  await shot('切换日期');
  const [download]=await Promise.all([page.waitForEvent('download'),action('old-zip').click()]);
  execFileSync('python',['-c','import sys,zipfile; z=zipfile.ZipFile(sys.argv[1]); assert not z.testzip(); data=b"".join(z.read(f) for f in z.namelist());assert b"2026-12-27" in data and b"2026-11-01" not in data',await download.path()]);
  await action('switch-range').click();
  await count(1);
  assert.equal(await page.locator('.sycm-exporter-coverage-item.complete').count(),0);
  await query(...nov,true);
  await action('queue-add').click();
  await count(2);
  await page.locator('.sycm-exporter-queue-details summary').click();
  await page.getByRole('button',{name:'移除成交明细'}).click();
  await count(1);
  await query(...nov,false,'&accountId=demo');
  await action('detect').click();
  for(const yes of [false,true]){
    const dialog=page.waitForEvent('dialog').then(d=>yes?d.accept():d.dismiss());
    await Promise.all([dialog,action('queue-add').click()]);
    await page.waitForSelector('[data-action=detect]:enabled');
    assert.equal((await page.locator('.sycm-exporter-queue-items').innerText()).includes('有客服筛选'),yes);
    await count(1);
  }
  await open();
  await query(old);
  assert.match(await action('switch-range').textContent(),/恢复/);
  await action('switch-range').click();
  await page.locator('.sycm-exporter-coverage-item.complete').waitFor();
  await page.setViewportSize({width:360,height:740});
  await query(...nov);
  assert(await card.evaluate(e=>e.scrollWidth<=e.clientWidth));
  await action('switch-range').click();
  await count(1);
  assert(await card.evaluate(e=>e.scrollWidth<=e.clientWidth));
  // Same period, changed filter in another tab must never overwrite this tab's queue.
  const peer=await ctx.newPage();
  await peer.goto(page.url());
  await peer.locator('#sycm-product-chat-exporter-launch').click();
  await peer.waitForSelector('[data-action=detect]:enabled');
  await query(...nov,true);
  await action('queue-add').click();
  await count(2);
  await peer.locator('[role=tab]').evaluate(el=>el.textContent='成交明细');
  await peer.evaluate(()=>fetch('/csp/api/store/sale/detail/list?startDate=2026-11-01&endDate=2026-11-30').then(r=>r.json()));
  await peer.locator('[data-action=detect]').click();
  await peer.locator('[data-action=queue-add]').click();
  await peer.locator('[data-feedback=queue-add]').filter({hasText:'其他标签页'}).waitFor();
  await peer.close();
  await page.locator('[data-step="4"]').click();
  await action('close').click();
  await card.waitFor({state:'hidden'});
  const app=await ctx.newPage();
  await app.goto('chrome-extension://'+id+'/index.html');
  for(const width of [1280,390]){
    await app.setViewportSize({width,height:850});
    await app.locator('#show-guide').click();
    const guide=app.locator('#quick-guide');
    await guide.waitFor();
    await app.screenshot({path:path.join(dir,'guide-'+width+'.png')});
    assert(await guide.evaluate(e=>e.scrollWidth<=e.clientWidth));
    if(width===390)await app.keyboard.press('Escape');
    else await app.getByText('知道了',{exact:true}).click();
    await guide.waitFor({state:'hidden'});
    const contact=app.getByRole('button',{name:'联系作者'});
    await contact.click();
    const images=app.locator('#author .qr img');
    await images.first().waitFor();
    assert.equal(await images.count(),2);
    await app.waitForFunction(()=>Array.from(document.querySelector('#author [data-yz-author]').shadowRoot.querySelectorAll('.qr img')).every(img=>img.naturalWidth>0));
    await images.first().click();
    await app.getByRole('button',{name:'返回作者寄语'}).waitFor();
    await app.keyboard.press('Escape');
    await app.getByRole('button',{name:'关闭作者寄语'}).waitFor();
    await app.keyboard.press('Escape');
    await app.waitForFunction(()=>document.querySelector('#author [data-yz-author]').shadowRoot.activeElement?.classList.contains('entry'));
  }
  assert.deepEqual(errors,[]);
  console.log('Passed: first run, queue, backup, filter changes, date recovery, narrow panel, guides, contact & offline QR.');
}catch(e){
  console.error(await card.textContent({timeout:500}).catch(()=>''),errors);
  throw e;
}finally{await ctx.close()}
