import {staffAliases,privateQuestion,plan,pendingGroups,hash,requestBody,forecast,estimate,ask,runReview,ORIGIN,MODELS} from './review-engine.js';
import {screening,localAnswer,localBrief,productRanks} from './review-local.js';
import {listJobs,loadReviews,clearReviews,dispatch,pending,settle} from './review-store.js';
import {aggregate,briefPayload,checkBrief,renderReport,offlineReport,verifyCache} from './review-report.js';
import {datasetFingerprint} from './local-ai.js';
import {archiveId} from './history-store.js';
import {PAGES} from './core.js';

const $=id=>document.getElementById('ai-'+id);
const fmt=n=>Number(n).toLocaleString('zh-CN');
const money=n=>'¥'+n.toFixed(4);
const session=()=>globalThis.chrome?.storage?.session;
const fields=['scope','model','focus','question'];
const guard='journey-v16-run';
const snapshots=new WeakMap();
async function snapshotId(data){
  if(!snapshots.has(data))snapshots.set(data,archiveId(data)||datasetFingerprint(data));
  try{return await snapshots.get(data);}catch(e){snapshots.delete(data);throw e;}
}
const origins=[ORIGIN+'/*'];
const lock=fn=>navigator.locks.request(guard,{ifAvailable:true},l=>{
  if(!l)throw Error('另一个工作台正在复核，请等它结束再继续。');
  return fn();
});
export function createReview({state,filterChats,analysisScopeLabel,showChat,switchTab,review}){
  let data=null,workspace='',jobs=[],current=null,controller=null,preparing=false,epoch=0,apiKey='';
  const boards=new Map();
  function hideBoard(id){
    boards.get(id)?.();boards.delete(id);
    if(id==='quick-rank')for(const b of $('shortcuts').querySelectorAll('button'))b.removeAttribute('aria-pressed');
  }
  function showBoard(id,scope){
    hideBoard(id);
    return (key,stats)=>{
      boards.set(id,productChart($(id),key,stats,review,scope));
      $(id).querySelector('.board-head button').onclick=()=>hideBoard(id);
    };
  }
  let rejected=false;
  const running=()=>preparing||!!controller;
  const notice=(s='',error=false)=>{$('notice').textContent=s;$('notice').classList.toggle('bad',error);};
  for(const [k,v] of Object.entries(PAGES))$('scope').add(new Option('仅'+v+'关联聊天',k));
  const label=()=>$('scope').value==='smart'?'疑难聊天':PAGES[$('scope').value]?'仅'+PAGES[$('scope').value]+'关联聊天':$('scope').value==='all'?'当前数据全部聊天':($('scope').value==='selected'?'已勾选 · ':'筛选 · ')+analysisScopeLabel();
  const chosen=()=>$('scope').value==='smart'?screening(data).chats:PAGES[$('scope').value]?data.chats.filter(c=>c.categories.includes($('scope').value)):$('scope').value==='all'?data.chats:filterChats().filter(c=>$('scope').value!=='selected'||state.selected.has(c.id));
  let pauseFromHistory=false;
  function historyLock(){
    const busy=running(),pause=document.getElementById('history-pause');
    const box=document.getElementById('history-lock'),reason=document.getElementById('history-reason');
    box.hidden=!busy&&!pauseFromHistory;
    pause.hidden=!controller||controller.signal.aborted;
    if(busy){
      reason.textContent=preparing?'正在准备 AI 分析，完成后就能切换数据。':
        controller.signal.aborted?'正在等待本次请求结束，请保持窗口打开。结束后即可切换数据。':
        'AI 正在使用当前数据，暂时不能切换日期或批次。可先选日期，等分析结束或暂停后再查看。';
    }else if(pauseFromHistory){
      reason.textContent='现在可以切换日期或批次了。回到原始数据后，可从 AI 分析记录继续。';
    }
  }
  document.getElementById('history-pause').onclick=()=>{
    if(controller&&!controller.signal.aborted){pauseFromHistory=true;$('pause').click();}
  };
  document.getElementById('history-review').onclick=()=>$('open').click();
  function refresh(){
    const busy=running();
    historyLock();
    for(const id of ['import-button','empty-import','zip-input','disk-old','disk-delete','history-open','history-merge','history-range','clear-data','receive-collection']){
      const el=document.getElementById(id);
      if(!state.busy&&el)el.disabled=busy;
    }
    for(const name of [...fields,'synthesis','settings','change-key','restore','jobs'])$(name).disabled=busy;
    for(const name of ['ask-text','ask-preview','ask-send'])$(name).disabled=busy;
    $('plan').disabled=busy||!data||state.busy;
    $('restore').disabled=busy||state.busy;
    $('pause').hidden=!controller;
    $('pause').disabled=!controller||controller.signal.aborted;
    $('run').disabled=busy||!current||!!current.job.brief||!$('allow').checked;
    $('fresh').disabled=$('run').disabled;
    $('download').disabled=busy||!current?.report?.cases.length;
    $('allow').disabled=busy;
    $('scope-count').textContent=current?'本次已锁定 '+fmt(current.plan.target)+' 段 · '+current.job.label:
      data&&!document.getElementById('ai').hidden?fmt(chosen().length)+' 段 · '+label():'请先采集聊天或导入 ZIP';
    $('settings').textContent=rejected?'重新填写 API Key':apiKey?'AI 设置 · 已填密钥':'AI 设置';
    $('change-key').hidden=rejected&&!!$('notice').querySelector('.ai-fix-key');
    $('change-key').textContent=rejected?'重新填写 API Key':apiKey?'更换 API Key':'填写 API Key';
    for(const button of document.querySelectorAll('.ai-fix-key'))button.disabled=busy;
    $('history').hidden=!jobs.length;
  }
  function reset(){
    hideBoard("query-rank");hideBoard("follow-rank");
    current=null;
    $('follow').hidden=true;$('ask-local').textContent='';
    $('ask-text').value='';$('ask-check').hidden=true;$('ask-payload').textContent='';
    $('answers').replaceChildren();
    $('ready').hidden=true;
    $('allow').checked=false;
    $('issues').open=false;$('issues').querySelector('div').replaceChildren();$('more-issues').onclick=null;
    $('peek').open=false;
    $('json').textContent='';
    $('report').onclick=null;
    $('report').replaceChildren();
    notice();
  }
  async function history(){
    if(!data||!workspace)return;
    const stamp=epoch;
    const pick=$('jobs').value;
    const list=await listJobs(workspace);
    if(stamp!==epoch)return;
    jobs=list;
    $('jobs').replaceChildren(...jobs.map(j=>new Option(
      new Date(j.updated).toLocaleString('zh-CN')+' · '+j.options.focus+' · '+(j.options.question||j.label).slice(0,28)+' · '+(j.brief?'已完成':j.saved+'/'+j.total+' 片段'),j.id)));
    if(list.some(j=>j.id===(current?.job.id||pick)))$('jobs').value=current?.job.id||pick;
    refresh();
  }
  async function activate(){
    if(data!==state.data){onData();return;}
    refresh();
    if(!data){notice('先在上方导入 ZIP 或去生意参谋采集，拿到聊天后再开始。');return;}
    const {stats:s,chats}=screening(data);
    const top=(id,r,unit)=>{
      const el=$(id);
      el.title=el.textContent=r?r.name+' · '+fmt(r.value)+unit:'暂无明细';
    };
    top('top',s.questions[0],' 段');
    top('hour',s.hours.filter(r=>r.value).sort((a,b)=>b.value-a.value)[0],' 条');
    top('item',s.products[0],' 条');
    $('loss').textContent=data.batches.some(b=>b.manifest.page_key==='lost')?fmt(s.lossKeys)+' 段聊天':'暂无明细';
    $('pick').dataset.hint=$('pick').textContent='从 '+fmt(data.chats.length)+' 段中筛出 '+fmt(chats.length)+' 段疑难聊天。包括追问、疑似漏答、待核实、未归类的问题和流失或售后关联。初筛可能遗漏，可手动换范围。';
    $('local').hidden=false;
    if(!current&&!running()&&data&&$('scope').value==='smart'){
      if(state.selected.size)$('scope').value='selected';
      else if(state.staff||state.category||state.topic||state.search)$('scope').value='filter';
      refresh();
    }
    if(running())return;
    if(workspace){await history();return;}
    const stamp=epoch;
    const id=await snapshotId(data);
    if(epoch!==stamp)return;
    workspace=id;
    await history();
  }
  function onData(){
    if(data===state.data)return;
    pauseFromHistory=false;hideBoard("quick-rank");
    epoch++;controller?.abort();data=state.data;workspace='';jobs=[];reset();
    $('question').value='';$('scope').value='smart';$('local').hidden=true;$('synthesis').checked=false;
    $('jobs').replaceChildren();refresh();
    if(!document.getElementById('ai').hidden&&data)activate().catch(e=>notice(e.message,true));
  }
  // Scopes are frozen at preview. Revisiting the tab cannot silently change the approved input.
  function peek(){
    if(!current||!$('peek').open||current.job.brief)return;
    const x=current,group=x.groups[x.page];
    $('index').textContent=group?'待处理 '+(x.page+1)+' / '+x.groups.length:'仅剩汇总';
    $('before').disabled=x.page<=0;
    $('after').disabled=x.page+1>=x.groups.length;
    const value=group?JSON.stringify(requestBody(group,x.job.options,x.risks.get(group[0].key)?.invalid)):
      JSON.stringify(requestBody(briefPayload(x.report,x.job.options),x.job.options,false,true));
    $('json').textContent=JSON.stringify(JSON.parse(value),null,2);
  }
  function describe(x,offline=false){
    const p=x.plan,j=x.job;
    return data.start+' 至 '+data.end+' · '+(offline?'选定范围':j.label)+' · '+j.options.focus+' · '+j.options.model+
      ' · '+(j.brief?'已完成':'进度版')+' · 选中 '+fmt(p.target)+' 段，可读 '+fmt(p.readable)+' 段，完整复核 '+fmt(x.report?.done||0)+' 段，长聊天拆分 '+p.split+' 段，跳过通知或空文本 '+fmt(p.omitted)+' 条。'+
      '已导入 '+data.batches.map(b=>PAGES[b.manifest.page_key]+(b.manifest.complete?'':'（不完整）')).join('、')+'。'+
      (j.options.question?'提问：'+j.options.question:'');
  }
  function showIssues(x){
    const el=$('issues'),list=el.querySelector('div');
    el.hidden=!x.risks.size;list.replaceChildren();el.open=false;
    $('more-issues').onclick=null;
    if(!x.risks.size)return;
    const items=x.plan.units.filter(u=>x.risks.has(u.key));
    const reason=u=>{
      const flag=x.risks.get(u.key);
      return flag.cause||(flag.invalid?'旧版未记录具体原因':'上次请求结果未知');
    };
    const counts=new Map();
    for(const u of items)counts.set(reason(u),(counts.get(reason(u))||0)+1);
    el.querySelector('summary').textContent='待核对 '+fmt(items.length)+' 个片段 · '+[...counts].map(([k,n])=>k+' '+fmt(n)).join('，');
    let offset=0;
    const more=()=>{
      for(const u of items.slice(offset,offset+20)){
        const b=document.createElement('button');
        b.textContent=u.chat.id+(u.payload.total>1?' 第 '+u.payload.segment+' 段':'')+' · '+reason(u);
        b.onclick=()=>showChat(u.chat.id,Number(u.payload.messages[0].id.split('.')[0].slice(1))-1);
        list.append(b);
      }
      offset+=20;$('more-issues').hidden=offset>=items.length;
    };
    $('more-issues').onclick=more;more();
  }
  function meter(x){
    const j=x.job,p=x.plan;
    $('coverage').textContent=j.label+' · '+j.options.focus+' · '+fmt(p.target)+' 段目标 / '+fmt(p.readable)+' 段可读 · '+fmt(x.results.size)+' / '+fmt(p.units.length)+' 片段通过核验 · 复用 '+fmt(x.reused)+' 片段'+
      (p.split?' · '+fmt(p.split)+' 段长聊天已拆分':'')+(p.omitted?' · 省略 '+fmt(p.omitted)+' 条通知或空文本':'');
    $('progress').max=p.units.length+1;
    $('progress').value=x.results.size+(j.brief?1:0);
    $('bill').textContent='本任务已返回 '+fmt(j.input)+' 输入 / '+fmt(j.output)+' 输出 tokens，按高峰未命中价估算 '+money(estimate(j.options.model,j.input,j.output))+'。'+
      (j.uncertain?'部分请求用量未知。':'')+(!j.brief?'待处理 '+x.groups.length+' 批'+(j.synthesis?' + 1 次 AI 总结':'，本机汇总免费')+'，预计 '+money(x.price)+'。':'')+
      (x.risks.size?'其中 '+x.risks.size+' 个片段上次可能已计费。':'')+
      '估算按输入 / 输出每百万 tokens '+MODELS[j.options.model].join(' / ')+' 元，未含重试，实际以 DeepSeek 账单为准。';
    $('run').textContent=x.results.size===p.units.length?'继续生成总结':x.results.size?'继续未完成部分':'确认并开始分析';
    $('run').hidden=!!j.brief;
    const fresh=p.units.length-x.results.size-x.risks.size;
    $('fresh').hidden=!!j.brief||!x.risks.size||fresh<=0;
    const onlyNew=!$('fresh').hidden;
    $('fresh').classList.toggle('primary',onlyNew);
    $('run').classList.toggle('primary',!x.risks.size);
    if(x.risks.size)$('run').textContent=onlyNew?'继续并重发待核对片段':'重发待核对的 '+fmt(x.risks.size)+' 个片段';
    $('fresh').textContent='只跑未发送的 '+fmt(fresh)+' 个片段';
    if(onlyNew){
      const newBatches=x.groups.filter(g=>!x.risks.has(g[0].key));
      $('bill').textContent+=' 只跑新片段预计 '+money(forecast(newBatches,j.options))+'。';
    }
    $('download').textContent=j.brief?'下载 HTML 报告':'下载进度报告';
    showIssues(x);
    $('consent').hidden=!!j.brief;
    $('peek').hidden=!!j.brief;
  }
  function redraw(x){
    x.groups=pendingGroups(x.plan.units.filter(u=>!x.results.has(u.key)),x.risks);
    x.price=forecast(x.groups,x.job.options,x.job.synthesis);
    x.page=0;
    x.report=aggregate(x.plan,x.results);
    // A temporary digest never marks the job complete or consumes another request.
    if(x.job.brief?.local)x.job.brief=localBrief(x.report);
    x.partial=null;
    if(!x.job.brief&&x.report.done){
      const incomplete=new Set(x.plan.units.filter(u=>!x.results.has(u.key)).map(u=>u.chat.key));
      const included=e=>!incomplete.has(e.chat.key);
      x.partial={...localBrief({done:x.report.done,cases:incomplete.size?x.report.cases.filter(included):x.report.cases}),partial:true};
    }
    $('ready').hidden=false;
    $('report').replaceChildren();
    if(x.report.cases.length){
      renderReport($('report'),x.report,x.job.brief||x.partial,showChat);
      const summary=document.createElement('p');summary.textContent=describe(x);$('report').prepend(summary);
    }
    $('follow').hidden=!x.job.brief;
    answers(x);
    meter(x);peek();refresh();
  }
  async function prepare(job=null){
    if(running()||state.busy||!data)return;
    const stamp=epoch;
    reset();
    if(!job&&$('question').value.trim()){
      const whole=['smart','all'].includes($('scope').value);
      const scope=whole?'整批数据':label()+'关联明细';
      const answer=localAnswer($('question').value,data,whole?data.chats:chosen(),showBoard('query-rank',scope));
      if(answer){
        refresh();
        notice('本机统计 · '+scope+' · 未发起请求。'+answer);
        return;
      }
    }
    const chosenNow=job?null:chosen();
    const requestedLabel=label();
    preparing=true;refresh();
    try{
      const snapshot=workspace||await snapshotId(data);
      if(stamp!==epoch)return;
      workspace=snapshot;
      const set=job?.ids?new Set(job.ids):null;
      const chats=job?data.chats.filter(c=>!set||set.has(c.key)):chosenNow;
      if(!chats.length)throw Error($('scope').value==='smart'?'没有筛出疑难聊天。可切换为全部聊天或指定类别。':'所选范围没有聊天，请修改筛选或勾选聊天。');
      const options=job?.options||{model:$('model').value,focus:$('focus').value,question:privateQuestion($('question').value,staffAliases(data.chats),data.shop)};
      const p=await plan(chats,{...options,data,shop:data.shop},(n,total)=>notice('本机检查脱敏内容 '+fmt(n)+' / '+fmt(total)+'…'));
      if(!p.units.length)throw Error('只有空消息或平台通知，没有可发送的聊天。');
      if(stamp!==epoch)return;
      const results=verifyCache(p.units,await loadReviews(p.units));
      if(stamp!==epoch)return;
      const synthesis=job?job.synthesis!==false:$('synthesis').checked;
      const match=await hash([p.options,p.units.map(u=>u.key),synthesis]);
      const list=await listJobs(workspace);
      const same=list.find(j=>j.match===match||(!j.match&&synthesis&&JSON.stringify(j.options)===JSON.stringify(p.options)&&
        (j.ids?j.ids.length===chats.length&&chats.every((c,i)=>j.ids[i]===c.key):chats.length===data.chats.length)));
      if(stamp!==epoch)return;
      job=job||same||{workspace,id:crypto.randomUUID(),options:p.options,scope:$('scope').value,
        ids:$('scope').value==='all'?null:chats.map(c=>c.key),label:requestedLabel,input:0,output:0,total:p.units.length,saved:0};
      job={...job,synthesis,match};
      if(job.total!==p.units.length||results.size!==p.units.length)delete job.brief;
      if(job.brief&&synthesis&&!checkBrief(job.brief,briefPayload(aggregate(p,results),job.options)))delete job.brief;
      const risks=await pending(p.units.filter(u=>!results.has(u.key)).map(u=>u.key));
      if(stamp!==epoch)return;
      current={job,plan:p,results,reused:results.size,risks};
      if(!synthesis&&p.units.length===results.size&&!job.brief){
        const x=current;
        await lock(async()=>{
          const prior=(await listJobs(workspace)).find(j=>j.match===match);
          if(prior?.brief){Object.assign(job,prior);return;}
          if(prior)Object.assign(job,prior);
          await settle(job,new Map(),null,{saved:results.size,brief:localBrief(aggregate(p,results))});
        });
        if(current!==x)return;
        await history();
      }
      $('question').value=p.options.question;
      redraw(current);
      notice(job.brief?'已打开本机报告，本次未发起请求。':risks.size?'有 '+risks.size+' 个片段可能已计费。继续前会请你确认是否重发。':
        '请核对脱敏内容和费用。'+(synthesis?'AI 总结会再发送统计和最多 32 条脱敏代表片段。':'本机汇总不另收费。')+(p.options.question?'更换问题会重新复核，已有报告建议用下方追问。':''),!!risks.size);
    }finally{preparing=false;refresh();}
  }
  function approveRetry(n,kind){
    if(n&&!confirm('有 '+n+' 个'+kind+'上次未拿到可用结果，可能已经扣费。重发可能再次扣费。确认重发吗？取消将保留进度。'))throw Error('已保留进度，没有重发');
  }
  // Summaries and follow-ups share a content cache and the same durable send guard.
  async function synthesis(job,input,signal,patch){
    const body=requestBody(input,job.options,false,true);
    const id='digest:'+await hash([data.shop,body]);
    const cached=checkBrief((await loadReviews([{key:id}])).get(id),input);
    if(cached){
      await settle(job,new Map(),null,patch(cached));
      return;
    }
    const old=await pending([id]);
    approveRetry(old.size,'总结或追问请求');
    if(old.size)job.uncertain=true;
    const {value,spend}=await dispatch(job,[id],signal,s=>ask(body,apiKey,s),old);
    const brief=checkBrief(value,input);
    await settle(job,brief?new Map([[id,brief]]):new Map(),spend,brief?patch(brief):{},brief?[]:[id]);
    if(!brief)throw Error('回答不完整或引用错误。已保留原进度，没有自动重发');
  }
  async function start(freshOnly=false){
    if(!current||running()||state.busy||!$('allow').checked||current.job.brief)return;
    if(!apiKey){settings();notice('应用密钥后，再点开始分析。');return;}
    const x=current;
    notice('等待浏览器授权 DeepSeek 接口…');
    pauseFromHistory=false;controller=new AbortController();
    const {signal}=controller;
    const key=apiKey;
    refresh();
    try{
      const allowed=await chrome.permissions.request({origins});
      if(!allowed)throw Error('尚未授权访问 DeepSeek。已保留本机进度。');
      await lock(async()=>{
        if(current!==x||signal.aborted)return;
        const {job,plan:p,results}=x;
        const list=await listJobs(workspace);
        const existing=list.find(j=>j.match===job.match&&j.brief)||list.find(j=>j.id===job.id||j.match===job.match);
        if(existing)Object.assign(job,existing);
        const fresh=verifyCache(p.units,await loadReviews(p.units));
        for(const [k,r] of fresh)results.set(k,r);
        x.reused=results.size;
        if(existing?.brief&&results.size===p.units.length){notice('已复用其他窗口完成的报告，未发起请求。');return;}
        if(results.size!==p.units.length)delete job.brief;
        let units=p.units.filter(u=>!results.has(u.key));
        const risks=await pending(units.map(u=>u.key));
        if(freshOnly){
          units=units.filter(u=>!risks.has(u.key)&&!x.risks.has(u.key));
          if(!units.length)throw Error('没有剩余的新片段');
        }else{
          if([...risks.keys()].some(k=>!x.risks.has(k)))throw Error('其他窗口新增了待核对的请求，请检查更新后的费用再继续');
          approveRetry(risks.size,'聊天片段');
          if(risks.size)job.uncertain=true;
        }
        x.risks=risks;
        const send=(body,group)=>dispatch(job,group.map(u=>u.key),signal,s=>ask(body,key,s),risks);
        const save=async(rows,spend,group,issues)=>{
          const bad=group.filter(u=>!rows.has(u.key)).map(({key})=>({key,cause:issues.get(key),attempts:(risks.get(key)?.attempts||0)+1}));
          await settle(job,rows,spend,{saved:results.size+rows.size},bad);
          for(const [k,r] of rows)results.set(k,r);
          $('progress').value=results.size;
          $('coverage').textContent='已核验并保存 '+fmt(results.size)+' / '+fmt(p.units.length)+' 片段';
        };
        const failed=await runReview({units,options:job.options,send,save,signal,notify:notice,risks});
        if(freshOnly){notice('未重发旧请求，剩余 '+(p.units.length-results.size)+' 个片段待核对。');return;}
        if(failed.length||results.size!==p.units.length){
          notice('本轮已跑完，已核验 '+fmt(results.size)+' 个片段，待核对 '+fmt(p.units.length-results.size)+' 个。未自动重发。'+(results.size?'可先查看或下载进度报告。':'请展开待核对原因。'));
          return;
        }
        x.report=aggregate(p,results);
        if(job.synthesis){
          if(signal.aborted)throw Error('已暂停');
          notice('聊天已保存，正在生成经营建议。');
          await synthesis(job,briefPayload(x.report,job.options),signal,brief=>({brief}));
        }else await settle(job,new Map(),null,{brief:localBrief(x.report)});
        notice('已完成并保存到本机。点击案例编号查看原话。');
      });
    }catch(e){
      if(x===current)await requestError(e);
    }finally{
      try{
        if(current===x){
          $('allow').checked=false;
          x.risks=await pending(x.plan.units.filter(u=>!x.results.has(u.key)).map(u=>u.key));
          redraw(x);await history();
        }
      }finally{controller=null;refresh();}
    }
  }
  function answers(x){
    $('answers').replaceChildren();
    for(const {question,brief} of x.job.questions||[]){
      const details=document.createElement('details');
      details.open=!$('answers').childElementCount;
      const title=document.createElement('summary');
      title.textContent=question;
      const p=document.createElement('p');p.textContent=brief.summary;
      details.append(title,p);
      for(const a of brief.actions){
        const line=document.createElement('p');
        line.textContent=[a.title,a.reason,a.action,a.check].filter(Boolean).join('　');
        for(const ref of a.refs){
          const button=document.createElement('button');
          button.className='number-link';button.textContent=ref;
          button.onclick=()=>{
            const e=x.report.cases[Number(ref.slice(1))-1];
            if(e)showChat(e.chat.id,e.r.evidence[0].index);
          };
          line.append(button);
        }
        details.append(line);
      }
      $('answers').append(details);
    }
  }
  $('ask-text').oninput=()=>{hideBoard('follow-rank');$('ask-local').textContent='';$('ask-check').hidden=true;};
  $('ask-preview').onclick=()=>{
    const x=current;
    if(!x?.job.brief||running())return;
    let question=$('ask-text').value.trim();
    if(!question){$('ask-text').focus();return;}
    const answer=localAnswer(question,data,[...new Set(x.plan.units.map(u=>u.chat))],showBoard('follow-rank','报告可读聊天关联明细'));
    if(answer){
      $('ask-check').hidden=true;
      $('ask-local').textContent='本机统计 · 按报告可读聊天关联明细 · 未发起请求。'+answer;
      return;
    }
    question=privateQuestion(question,staffAliases(data.chats),data.shop);
    $('ask-text').value=question;
    const saved=x.job.questions?.find(q=>q.question===question);
    if(saved){
      $('ask-check').hidden=true;
      answers({...x,job:{questions:[saved,...x.job.questions.filter(q=>q!==saved)]}});
      notice('已找到相同问题的答案，未发起请求。');
      return;
    }
    x.follow=briefPayload(x.report,{...x.job.options,question});
    const body=requestBody(x.follow,x.job.options,false,true);
    $('ask-check').hidden=false;
    $('ask-payload').textContent=JSON.stringify(x.follow,null,2);
    $('ask-cost').textContent='本次约 '+money(estimate(x.job.options.model,JSON.stringify(body).length*.8,1400))+'，按实际用量计费。请确认脱敏内容可发送至 DeepSeek。';
  };
  $('ask-send').onclick=async()=>{
    const x=current;
    if(!x?.follow||running()||state.busy||$('ask-check').hidden)return;
    if(!apiKey){settings();return;}
    pauseFromHistory=false;controller=new AbortController();
    refresh();
    const {signal}=controller;
    try{
      if(!await chrome.permissions.request({origins}))throw Error('未授权 DeepSeek 接口');
      await lock(async()=>{
        const latest=(await listJobs(workspace)).find(j=>j.id===x.job.id);
        if(!latest?.brief)throw Error('原报告已变化，请重新打开');
        if(!latest.questions?.some(q=>q.question===x.follow.question)){
          notice('正在根据复核记录回答…');
          await synthesis(latest,x.follow,signal,brief=>({questions:[{question:x.follow.question,brief},...(latest.questions||[])]}));
        }
        x.job=latest;if(x.job.brief?.local)x.job.brief=localBrief(x.report);meter(x);
        $('ask-check').hidden=true;answers(x);notice('追问已保存到当前报告。');
      });
      await history();
    }catch(e){await requestError(e,true);}
    finally{controller=null;refresh();}
  };
  async function requestError(e,follow=false){
    if(e.status!==401){
      notice(e.message+'。已保存的片段可继续使用。',true);
      if(follow)$('ask-local').textContent=e.message;
      return;
    }
    const invalid=apiKey;
    rejected=true;apiKey='';
    const msg='API Key 无效。已保留进度，请更换密钥后再继续。';
    notice(msg,true);
    const hosts=[$('notice')];
    if(follow){$('ask-local').textContent=msg;hosts.push($('ask-local'));}
    for(const host of hosts){
      const button=document.createElement('button');
      button.textContent='重新填写 API Key';button.className='ai-fix-key';button.disabled=true;
      button.onclick=settings;host.append(button);
    }
    if(!document.getElementById('ai').hidden)hosts.at(-1).scrollIntoView({block:'nearest'});
    try{
      const store=session();
      if(store&&(await store.get('journeyReviewKey')).journeyReviewKey===invalid)await store.remove('journeyReviewKey');
    }catch{$('notice').append(' 浏览器未能清除会话密钥，请在设置里替换。');}
  }
  function settings(){
    $('key').value='';$('key-status').textContent=apiKey?'已设置密钥，输入新密钥可替换。':'未填写。仅在确认分析时发送请求。';
    if(rejected)$('key-status').textContent='上次密钥验证失败，请粘贴新的 API Key。保存后不会自动发送请求。';
    $('config').showModal();$('key').focus();
  }
  const handle=fn=>async()=>{try{await fn();}catch(e){notice(e.message,true);}};
  $('settings').onclick=$('change-key').onclick=settings;
  $('config').onclose=()=>{$('key').value='';};
  $('key-save').onclick=async()=>{
    const key=$('key').value.trim()||apiKey;
    if(!key||/[^\x21-\x7e]/.test(key)){$('key-status').textContent='请填写有效的 API Key。';return;}
    try{
      if($('remember').checked)await session().set({journeyReviewKey:key});
      else await session()?.remove('journeyReviewKey');
      const follow=!!$('ask-local').querySelector('.ai-fix-key');
      apiKey=key;rejected=false;$('config').close();refresh();
      const message='API Key 已保存，尚未验证。'+(follow?'请核对后重新确认追问。':current&&!current.job.brief?'进度已保留，确认后继续。':'');
      notice(message);
      if(follow)$('ask-local').textContent=message;
    }catch{$('key-status').textContent='无法保存会话，请取消记住密钥后重试。';}
  };
  $('forget').onclick=async()=>{
    apiKey='';rejected=false;$('key').value='';$('remember').checked=false;
    try{await session()?.remove('journeyReviewKey');$('key-status').textContent='已清除此窗口和浏览器会话中的密钥。';}
    catch{$('key-status').textContent='已清除当前窗口的密钥，但浏览器会话清除失败。';}
    refresh();
  };
  $('remove').onclick=async()=>{
    if(!confirm('清除所有店铺的本机 AI 分析记录、缓存和重发提醒？再次分析可能重复扣费，此操作无法撤销。'))return;
    try{await lock(clearReviews);reset();await history();$('key-status').textContent='AI 记录已清除。';}
    catch(e){$('key-status').textContent=e.message;}
  };
  session()?.get('journeyReviewKey').then(row=>{
    if(!apiKey&&!rejected&&row.journeyReviewKey){apiKey=row.journeyReviewKey;$('remember').checked=true;refresh();}
  }).catch(()=>{});
  $('open').onclick=()=>{switchTab('ai');window.scrollTo(0,0);};
  $('shortcuts').onclick=e=>{
    if(e.target.tagName!=='BUTTON'||running()||!data)return;
    $('pick').textContent=$('pick').dataset.hint;
    const key=e.target.dataset.rank,open=e.target.getAttribute('aria-pressed')==='true';
    hideBoard('quick-rank');
    if(key){
      if(!open){
        showBoard('quick-rank','整批数据')(key,screening(data).stats);
        e.target.setAttribute('aria-pressed','true');
      }
      return;
    }
    const answer=localAnswer(e.target.textContent,data,data.chats);
    $('pick').textContent='整批数据 · '+(answer||'当前数据不足');
  };
  $('plan').onclick=handle(()=>prepare());
  $('restore').onclick=handle(async()=>{
    const job=jobs.find(j=>j.id===$('jobs').value);
    if(!job)return;
    $('scope').value=job.scope;$('synthesis').checked=job.synthesis!==false;for(const k of fields.slice(1))$(k).value=job.options[k];
    await prepare(job);
  });
  $('allow').onchange=refresh;
  $('run').onclick=handle(start);
  $('fresh').onclick=handle(()=>start(true));
  $('pause').onclick=()=>{controller?.abort();notice('正在暂停，请等当前请求保存后再关窗。');refresh();};
  for(const name of [...fields,'synthesis'])$(name).oninput=()=>{reset();refresh();};
  $('before').onclick=()=>{current.page--;peek();};
  $('after').onclick=()=>{current.page++;peek();};
  $('peek').ontoggle=peek;
  $('download').onclick=()=>{
    const {report,job}=current;
    const url=URL.createObjectURL(offlineReport(report,job.brief||current.partial,describe(current,true),job.questions));
    const a=document.createElement('a');a.download='运营之旅_客服聊天记录分析_'+data.start+'_'+data.end+(job.brief?'':'_进度版')+'.html';a.href=url;a.click();
    setTimeout(()=>URL.revokeObjectURL(url),30000);
  };
  return {onData,activate:handle(activate),running,refresh,stop:()=>controller?.abort()};
}

// One local chart per surface. Keep bar lengths and rank numbers comparable across pages.
function productChart(host,key,stats,review,scope){
  const {title,unit,note}=productRanks[key],all=stats[key];
  host.hidden=false;
  host.className='product-board';
  host.innerHTML='<div class="board-head"><h3></h3><span></span><input type="search" aria-label="搜索排行商品" placeholder="搜索商品名或 ID"><button aria-label="收起商品排行">×</button></div><p></p><div class="board-rows"></div><div class="board-nav"><button>上一页</button><span></span><button>下一页</button></div>';
  const get=s=>host.querySelector(s),field=get('input'),body=get('.board-rows'),nav=get('.board-nav');
  get('h3').textContent=title;
  get('p').textContent=scope+' · '+note;
  let chart,rows=all,page=0;
  const close=()=>{chart?.destroy();host.replaceChildren();host.hidden=true;};
  field.hidden=all.length<6;
  function render(){
    const start=page*5,items=rows.slice(start,start+5);
    get('.board-head span').textContent=fmt(rows.length)+' 款商品';
    nav.hidden=rows.length<=5;
    nav.firstChild.disabled=page===0;
    nav.lastChild.disabled=start+5>=rows.length;
    get('.board-nav span').textContent=(page+1)+' / '+Math.ceil(rows.length/5);
    chart?.destroy();body.replaceChildren();
    if(!items.length){
      body.textContent=all.length?'没有匹配的商品，试试商品 ID。':key==='lostProducts'?'未找到能通过聊天关联的流失商品。':key==='refunds'?'没有能识别商品的实际退款记录。':'当前范围没有可统计的商品明细。';
      return;
    }
    chart=YzViz.rank(body,{items,onSelect:r=>review(r.name,r.entries,(r.id?'商品 ID '+r.id+'。':'')+note)});
    body.querySelectorAll('.vz-row').forEach((button,i)=>{
      const item=items[i],label=button.querySelector('.vz-label'),index=label.querySelector('b');
      const position=rows===all?start+i:all.indexOf(item);
      index.textContent=String(position+1).padStart(2,'0');
      index.classList.toggle('top-rank',position<3);
      const info=document.createElement('span'),name=document.createElement('span');
      name.textContent=item.name;info.append(name);
      if(item.id){const id=document.createElement('small');id.textContent='ID '+item.id;info.append(id);}
      label.replaceChildren(index,info);button.title=item.name;
      button.querySelector('.vz-track span').style.width=100*item.value/all[0].value+'%';
      button.lastChild.textContent=fmt(item.value)+' '+unit;
      const link=document.createElement('span');
      link.className='board-open';
      link.textContent=item.entries.length?'看聊天 ›':'无聊天';
      button.append(link);
      if(!item.entries.length)button.disabled=true;
    });
  }
  nav.firstChild.onclick=()=>{page--;render();};
  nav.lastChild.onclick=()=>{page++;render();};
  field.oninput=()=>{
    const q=field.value.trim().toLowerCase();
    rows=q?all.filter(r=>r.name.toLowerCase().includes(q)||String(r.id).toLowerCase().includes(q)):all;page=0;render();
  };
  render();return close;
}
