import {chromium} from 'playwright';
import path from 'node:path';
import {mkdir,readFile} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import assert from 'node:assert/strict';
const dir=path.resolve('artifacts/deepseek-0122/layout');
await mkdir(dir,{recursive:true});
const files={};
const lines=[
 ['周五之前能收到吗？','今天发货','我问的是周五能到吗？'],
 ['什么时候发货？','下午发货'],['这款有优惠吗？'],['这个尺寸合适吗？','您平常用哪款？'],
 ['请问什么时候到货？','今天发货','周末预计送到'],['这款有优惠吗？','现在没有优惠'],
 ['多久到？','明天发出'],['可以开票吗？','可以'],['可以开票吗？','可以'],['能退货吗？','可以'],
 ['多久到？','今天发货'],['什么时候发货？','我帮您看一下']
];
// Optional long thread to exercise evidence navigation beyond the first page.
if(process.env.LONG_CHAT)lines[11].push(...Array.from({length:204},(_,i)=>'测试回复 '+i));
if(process.env.CROSS_SHOP){
  lines[1]=['这款支持无线快充吗？','我帮您看一下','具体是哪个型号？','请稍等，我查一下'];
  lines[4]=['请问无线快充吗？','可以'];
  lines[3]=['请问这款会不会掉色？','稍等，我查一下'];
  lines[7]=['无线快充吗？','您好，支持'];
  lines[9]=['会掉色吗？','请问是哪种颜色？'];
}
const day='2026-11-10';
for(const [page,ids] of Object.entries({reception:lines.map((_,i)=>i),product:[0,1,2,3,4,5,6,7,8,9],lost:[0,1,2,3,4,5,6,7,8,9],after_sale:[0,1,2,3,4,5,6,7,8,9],quality:[2,5],transaction:[1,3,4,7]})){
  const rows=[],sessions=[],messages=[];
  for(const i of ids){
    const hour=String([12,9,17,10,9,9,16,17,14,11,9,20][i]).padStart(2,'0');
    const time=day+'T'+hour+':';
    const agent=i<7?'客服一':'客服二';
    const item=[1,1,1,1,2,2,3,4,5,6,7,8][i];
    const product=['','城市通勤双肩包 15.6 英寸独立电脑仓 防泼水面料 轻量大容量旅行背包','无线降噪耳机 长续航版','不锈钢真空保温杯 480ml','免打孔伸缩置物架','便携式充电宝 10000mAh 双接口快充','棉麻休闲衬衫 夏季限定色'][item]||'示例';
    rows.push([page+i,'key'+i,'success',agent,time+'00:00+08:00','buyer'+Math.floor(i/2),10501002000+item,product,i===6?0:15,time+'15:00+08:00','已回复','买家发起',page==='transaction'?time+'12:00+08:00':'',page==='transaction'?'order'+i:'',page==='transaction'?80+i:'',page==='quality'?(i===2?'不满意':'满意'):''].join(','));
    sessions.push('key'+i+','+lines[i].length);
    lines[i].forEach((text,j)=>messages.push(JSON.stringify({chat_key:'key'+i,global_message_id:i+'-'+j,text,
      sender_role:j===0||j===2&&(i===0||i===1)?'buyer':'seller',date:day,timestamp:time+String(j&&i===0?j+2:i===1&&j===3?6:j<2?j:2+Math.floor(j/60)).padStart(2,'0')+':'+String(j<2?0:j%60).padStart(2,'0')+'+08:00'})));
  }
  const prefix=page+'/sycm_'+page+'_';
  files[prefix+'export_manifest_x.json']=JSON.stringify({page_key:page,shop_id:'示例店铺',query_start_date:day,query_end_date:day,
    saved_consultation_count:ids.length,platform_record_count:ids.length,saved_message_count:messages.length,unique_chat_count:ids.length,complete:true});
  files[prefix+'records_x.csv']=['明细记录ID,聊天键,采集状态,客服显示名,开始时间,买家匿名ID,商品ID,商品标题,实际退款金额,结束时间,未回复,客服先回复,付款时间,订单ID,下单金额,评价分数',...rows].join('\n');
  files[prefix+'chat_sessions_x.csv']=['聊天键,消息数',...sessions].join('\n');
  files[prefix+'messages_x.jsonl']=messages.join('\n');
}
const file=path.join(dir,'synthetic.zip');
execFileSync('python',['-X','utf8','-c','import json,zipfile,sys;z=zipfile.ZipFile(sys.argv[1],"w",zipfile.ZIP_DEFLATED);[z.writestr(n,v) for n,v in json.load(sys.stdin).items()];z.close()',file],{input:JSON.stringify(files)});
const ctx=await chromium.launchPersistentContext('',{headless:true,executablePath:process.env.CHROME_PATH||'C:/Program Files/Google/Chrome/Application/chrome.exe',ignoreDefaultArgs:['--disable-extensions'],args:['--enable-unsafe-extension-debugging'],viewport:null});
const errors=[];
ctx.on('page',p=>p.on('pageerror',e=>errors.push(e.message)));
ctx.setDefaultTimeout(8500);
let app;
try{
  const cdp=await ctx.browser().newBrowserCDPSession();
  const {id}=await cdp.send('Extensions.loadUnpacked',{path:path.resolve(process.argv[2]||'workbench')});
  app=await ctx.newPage();
  await app.route('https://api.deepseek.com/**',r=>{errors.push('unexpected request');return r.abort();});
  await app.goto('chrome-extension://'+id+'/index.html');
  const $=s=>app.locator(s);
  const shot=async name=>app.screenshot({path:path.join(dir,name+'.png')});
  const fit=async tag=>assert(await app.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),tag);
  await app.setViewportSize({width:1360,height:880});
  await shot('empty');
  await $('#zip-input').setInputFiles(file);await $('#workspace').waitFor();
  for(const width of [1360,1140,820,390]){
    await app.setViewportSize({width,height:880});
    for(const tab of ['overview','needs','lost','performance','service','product','data','ai']){
      await $('[data-tab="'+tab+'"]').click();
      await app.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
      await fit(width+' '+tab);
      if(tab==='performance'){
        const mode=i=>$('#performance .pf-menu button').nth(i).click();
        const check=async()=>{await fit('performance');assert.equal(await $('#performance .pf-grid tbody tr').count(),2);};
        await check();
        assert.match(await $('#performance .pf-kpis').innerText(),/非静默付款买家/);
        await $('#pf-rank').selectOption('assignedPeople');
        await $('#pf-bars button').first().click();
        assert.equal(await $('#pf-person').count(),1);
        await $('#pf-person').selectOption('0');
        await fit('person');
        if(width===1360)await shot('person');
        await $('#pf-topics button').first().click();
        await $('#review-dialog').waitFor();await app.keyboard.press('Escape');
        await mode(1);await check();
        assert.match(await $('.pf-receipt').innerText(),/335/);
        assert.equal(await $('#performance input[type="file"],#performance textarea').count(),0);
        assert.doesNotMatch(await $('#performance').innerText(),/导入绩效表|粘贴表格|导入或核对/);
        await $('.pf-sort').first().click();
        if(width===1360){
          const [download]=await Promise.all([app.waitForEvent('download'),$('.pf-export').click()]);
          const csv=await readFile(await download.path(),'utf8');
          assert(csv.includes('客服一')&&csv.includes('客服二')&&!csv.includes('buyer0')&&!csv.includes('order1')&&!csv.includes('多久到'));
        }
        await mode(2);await check();
        await mode(3);await check();
        const tile=$('#pf-heat button').filter({hasText:/[1-9]/}).first();
        await tile.click();await $('#review-dialog').waitFor();await app.keyboard.press('Escape');
        await mode(0);
        await $('#staff').selectOption('客服一');
        assert.equal(await $('.pf-grid tbody tr').count(),1);
        await $('#staff').selectOption('');
        await app.evaluate(()=>window.scrollTo(0,0));
      }
      if(tab==='lost'){
        const span=await $('#outcome-summary').evaluate(e=>e.children[1].getBoundingClientRect().right-e.getBoundingClientRect().right);
        assert(Math.abs(span)<2);
      }
      if(width!==820&&width!==1140)await shot(width+'-'+tab);
    }
    if(!await $('#ai-quick-rank').isVisible())await $('[data-rank=lostProducts]').click();
    const board=$('#ai-quick-rank');
    const rows=board.locator('.vz-row');
    assert.equal(await rows.count(),5);
    assert.match(await rows.first().innerText(),/4 段/);
    await board.scrollIntoViewIfNeeded();await fit(width+' rank');await shot(width+'-rank');
    await rows.first().click();assert.equal(await $('#review-items article').count(),4);
    await fit('review');await $('#review-items [data-view]').first().click();
    await $('#chat-messages .highlight').waitFor();await fit('chat');
    await app.keyboard.press('Escape');await app.keyboard.press('Escape');
    await board.getByText('下一页').click();assert.equal(await rows.count(),1);
    assert.equal(await rows.first().locator('.vz-idx').innerText(),'06');
    assert.equal(await rows.locator('b').filter({hasText:'限定色'}).count(),0);
    await board.locator('input').fill('10501002002');assert.equal(await rows.count(),1);assert.equal(await rows.first().locator('.vz-idx').innerText(),'02');
    await board.locator('input').fill('不存在');assert.equal(await rows.count(),0);
    await $('[data-rank=afterSales]').click();assert.equal(await board.locator('.board-head span').innerText(),'6 款商品');
    assert.match(await rows.first().innerText(),/4 条/);
    await $('[data-rank=refunds]').click();assert.equal(await board.locator('.board-head span').innerText(),'5 款商品');
    await board.locator('.board-head button').click();assert(!await board.isVisible());
    await $('#ai-question').fill('流失商品排行');await $('#ai-plan').click();
    assert.equal(await $('#ai-query-rank .vz-row').count(),5);
    await $('#ai-question').fill('');assert(!await $('#ai-query-rank').isVisible());
  }
  assert.deepEqual(errors,[]);console.log('PASS eight pages x four widths, product search, paging, drilldown, chat, after-sales vs refunds, local product query');
} catch(e){console.log(errors);await app?.screenshot({path:path.join(dir,'error.png')}).catch(()=>{});throw e;}
finally{await ctx.close();}
