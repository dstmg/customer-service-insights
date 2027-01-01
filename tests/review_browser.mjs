// Pass a synthetic complete report and a synthetic ZIP progress report as paths.
import {chromium} from 'playwright';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';
const browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH||'C:/Program Files/Google/Chrome/Application/chrome.exe'});
const errors=[];
try{
 for(const width of [1366,430]){
  const page=await browser.newPage({viewport:{width,height:900}});
  page.on('pageerror',e=>errors.push(e.message));
  page.on('request',r=>{if(!r.url().startsWith('file:'))errors.push(r.url())});
  for(const [idx,file] of process.argv.slice(2).entries()){
    await page.goto(pathToFileURL(resolve(file)).href);
    await page.locator('#home').waitFor();
    const links=await page.locator('nav a').evaluateAll(rows=>rows.map(r=>r.hash));
    assert.ok(links.includes('#scope'));
    if(!idx){
      assert.ok(links.includes('#cases')&&links.includes('#actions'));
      assert.match(await page.locator('#home').innerText(),/4 \/ 4/);
      assert.match(await page.locator('#home .chart-list').first().innerText(),/2 段/);
      if(process.env.REVIEW_SHOTS)await page.screenshot({path:resolve(process.env.REVIEW_SHOTS,width+'.png')});
    }else{
      assert.equal(links.length,8);
      assert.match(await page.locator('#home').innerText(),/进度版/);
    }
    for(const id of links){
      await page.locator('nav a[href="'+id+'"]').click();
      await page.locator(id).waitFor({state:'visible'});
      assert.equal(await page.locator('#main>section:visible').count(),1);
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true,id);
    }
    if(!idx){
      await page.locator('#report-goal').selectOption('actions');
      await page.locator('#actions').waitFor();
      const form=page.locator('#actions details').first();
      await form.locator('summary').click();
      await form.locator('input[name=owner]').fill('客服主管');
      await form.locator('button').click();
      const dl=page.waitForEvent('download');
      await page.locator('[data-export-changes]').click();
      assert.equal((await dl).suggestedFilename(),'客服改动记录.json');
      await page.reload();
      assert.equal(await page.locator('input[name=owner]').first().inputValue(),'客服主管');
    }
  }
  await page.close();
  console.log('PASS chapters, layout and action export',width);
 }
 assert.deepEqual(errors,[]);
}finally{await browser.close()}
