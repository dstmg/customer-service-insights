import {decisionPanels,replyDraft,themes,needsReview} from './review-decisions.js';
import {clean,checkReview} from './review-engine.js';
import {PAGES} from './core.js';
const escape=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const group=(map,key,e)=>{
  if(!map.has(key))map.set(key,new Map());
  map.get(key).set(e.chat.key,e);
};
const ranks=map=>[...map].map(([name,rows])=>({name,count:rows.size,rows:[...rows.values()]})).sort((a,b)=>b.count-a.count);
export function aggregate(plan,results){
  const topics=new Map(),months=new Map(),agents=new Map(),cases=[],counts=new Map(),done=new Set();
  for(const u of plan.units){
    const r=results.get(u.key);
    if(!r)continue;
    const c=u.chat;
    const row={chat:c,alias:u.alias,r,id:'E'+(cases.length+1),index:cases.length};
    cases.push(row);
    const n=(counts.get(c.key)||0)+1;
    counts.set(c.key,n);
    if(n===u.payload.total)done.add(c.key);
    for(const title of r.topics)group(topics,title,row);
    group(agents,c.staff||'未标明',row);
    if(/^\d{4}-\d\d/.test(c.date))group(months,c.date.slice(0,7),row);
  }
  const profiles=ranks(agents),periods=ranks(months).sort((a,b)=>a.name.localeCompare(b.name));
  for(const groups of [profiles,periods]){
    const index=new Map();
    for(const g of groups){
      g.examples=[];for(const e of g.rows)index.set(e.chat.key,g);
    }
    for(const e of cases)index.get(e.chat.key)?.examples.push(e);
  }
  return {cases,done:done.size,topics:ranks(topics),agents:profiles,months:periods};
}
const pick=(rows,k)=>rows.filter(e=>e.chat.categories.includes(k));
function balance(rows){
  return {涉及聊天:rows.length,关联成交:pick(rows,'transaction').length,关联流失:pick(rows,'lost').length,关联售后:pick(rows,'after_sale').length};
}
export function briefPayload(report,options){
  const {cases,topics,agents,months}=report;
  const examples=new Set();
  const add=e=>{if(e&&examples.size<32)examples.add(e);};
  if(options.question){
    const terms=[...new Set(options.question.match(/[a-z0-9]{2,}|[一-龥]{2,}/gi)||[])];
    const words=terms.flatMap(s=>s.length>2?Array.from({length:s.length-1},(_,i)=>s.slice(i,i+2)):[s]);
    const preferred=agents.filter(a=>options.question.includes(a.rows[0].alias));
    for(const a of preferred)add(a.rows[0]);
    const matches=topics.map(t=>({t,score:words.filter(w=>t.name.includes(w)).length})).filter(v=>v.score>0).sort((a,b)=>b.score-a.score);
    for(const {t} of matches.slice(0,4))for(const row of t.rows.slice(0,2))add(row);
  }
  for(const row of topics.slice(0,6)){
    add(pick(row.rows,'lost')[0]);add(pick(row.rows,'transaction')[0]);add(row.rows[0]);
  }
  for(const field of ['risk','opportunity','reply'])add(cases.find(e=>e.r[field]));
  for(const a of agents)add(a.rows[0]);
  for(const e of cases){if(examples.size>=32)break;add(e);}
  const staff=new Map(agents.map(a=>[a.name,a.rows[0].alias]));
  return {focus:options.focus,question:options.question,复核完整聊天数:report.done,
    口径:'按会话去重，主题和类别可重叠。以下为代表性案例，月份按所选数据，不能当作完整自然月或计算转化率。',
    高频问题:topics.slice(0,35).map(t=>({主题:t.name,...balance(t.rows)})),
    各月:months.slice(-24).map(m=>({月份:m.name,...balance(m.rows)})),
    客服:agents.slice(0,40).map(a=>({代号:staff.get(a.name),...balance(a.rows),
      答到点:tally(a.examples.filter(predicates.good)),值得复查:tally(a.examples.filter(predicates.service))})),
    案例:[...examples].map(({id,r,chat})=>({id,客服:staff.get(chat.staff||'未标明'),月份:chat.date?.slice(0,7),
      类别:chat.categories.map(k=>PAGES[k]),主题:r.topics,判断:r.answer,观察:r.observation.slice(0,210),
      证据:r.evidence.slice(0,2).map(e=>e.quote),建议:r.action.slice(0,130),机会:r.opportunity.slice(0,100),风险:r.risk.slice(0,100)}))};
}
export function checkBrief(data,input){
  const allowed=new Set(input.案例.map(e=>e.id));
  if(typeof data?.summary!=='string'||!data.summary.trim()||!Array.isArray(data.actions)||!data.actions.length)return null;
  const actions=[];
  for(const row of data.actions.slice(0,5)){
    if(!Array.isArray(row?.refs)||!row.refs.length||!row.refs.every(ref=>allowed.has(ref))||
       !['title','action'].every(k=>typeof row[k]==='string'&&row[k].trim()))return null;
    const a={refs:row.refs.slice(0,6)};
    for(const k of ['title','action','reason','check','owner'])a[k]=clean(row[k]).slice(0,400);
    actions.push(a);
  }
  return {summary:clean(data.summary).slice(0,1200),actions,examples:allowed.size};
}
export function verifyCache(units,cache){
  for(const u of units)if(cache.has(u.key)&&!checkReview(cache.get(u.key),u))cache.delete(u.key);
  return cache;
}
const names={all:'全部案例',service:'客服复查',good:'优秀回复',growth:'潜在需求',risk:'沟通风险',after:'售后案例'};
const predicates={all:()=>true,service:needsReview,
  good:e=>e.r.answer==='答到点',growth:e=>!!e.r.opportunity,risk:e=>!!e.r.risk,after:e=>e.chat.categories.includes('after_sale')};
function table(head,rows){
  return '<div class="table-wrap"><table><thead><tr>'+head.map(h=>'<th>'+escape(h)+'</th>').join('')+'</tr></thead><tbody>'+
    rows.map(row=>'<tr>'+row.map(c=>'<td>'+c+'</td>').join('')+'</tr>').join('')+'</tbody></table></div>';
}
const tally=rows=>new Set(rows.map(e=>e.chat.key)).size;
function example(e,offline=false){
  const {chat,r,id}=e;
  const title=escape(r.topics.join(' · ')||r.stage||'对话复核');
  const proof=r.evidence.map(ev=>{
    const quote=escape(({buyer:'买家',seller:'客服'})[ev.role]||'未知')+' · '+escape(ev.id)+'　“'+escape(ev.quote)+'”';
    return offline?'<p>'+quote+'</p>':'<button class="proof" data-proof="'+e.index+'" data-pos="'+ev.index+'">'+quote+' ↗</button>';
  }).join('');
  const details=[['先核实',r.verify],['改进建议（需核对）',r.action],['核实前参考',r.verify||r.coached?replyDraft(r):''],['负责岗位',r.owner],['下次检查',r.check],['需求机会',r.opportunity],['风险',r.risk]];
  return '<article class="ai-example" id="case-'+id+'"><small>'+id+' · '+escape(chat.date)+' · '+escape((offline?e.alias:chat.staff)+' · ')+
    escape(chat.categories.map(k=>PAGES[k]).join(' / '))+'</small><h3>'+title+' <span>'+escape(r.answer)+'</span></h3><p>'+escape(r.observation)+'</p>'+
    (r.audit?'<p><b>人工复查提醒</b>　'+escape(r.audit)+'</p>':'')+'<blockquote>'+proof+'</blockquote>'+details.filter(([,s])=>s).map(([label,s])=>'<p><b>'+label+'</b>　'+escape(s)+'</p>').join('')+
    (r.reply&&!r.coached?'<details><summary>查看 AI 回复草稿 · 先核实事实和承诺，勿直接发送</summary><p>'+escape(r.reply)+'</p></details>':'')+'</article>';
}
function overview(r,brief,offline=false){
  const ref=e=>offline?'<a href="#case-'+e.id+'">'+e.id+'</a>':'<button class="number-link" data-case="'+e.index+'">'+e.id+'</button>';
  let html=brief?'<h3>'+(brief.partial?'阶段建议 · 仅基于已完整复核的聊天':brief.local&&brief.actions.length===3?'店长先看这三件事':'经营建议')+'</h3><p>'+escape(brief.summary)+'</p><small>'+(brief.local?'本机汇总已核验的复核结果，未另发总结请求。':'汇总使用已复核统计和 '+brief.examples+' 条代表片段，建议请结合原话核实。')+'</small>'+
    brief.actions.map(a=>'<article class="ai-step"><strong>'+escape(a.title)+'</strong> '+a.refs.map(id=>ref(r.cases[Number(id.slice(1))-1])).join(' ')+
    '<p>'+escape(a.reason)+'</p><p><b>'+escape(a.owner||'建议')+'</b>　'+escape(a.action)+'</p>'+(a.check?'<p>复查　'+escape(a.check)+'</p>':'')+'</article>').join(''):'';
  if(r.topics.length){
    const clustered=themes(r.cases);
    const top=(clustered.length?clustered:r.topics).slice(0,15);
    const cols=['transaction','lost','after_sale'].filter(k=>r.cases.some(e=>e.chat.categories.includes(k)));
    html+='<h3>买家常问 · 按聊天去重</h3><p>'+(clustered.length?'按本批主题里反复出现的词归组，近似组可能合并，单次问题见案例。':'')+'每组每段计一次，组间可重叠。关联不代表因果。</p>'+
      table(['主题','涉及聊天','回复待复查',...cols.map(k=>'关联'+PAGES[k]),'示例'],top.map(t=>{
        const b=balance(t.rows);
        return [escape(t.name),'<span class="ai-bar" style="--w:'+100*t.count/top[0].count+'%">'+t.count+'</span>',tally(t.rows.filter(needsReview)),
          ...cols.map(k=>b['关联'+PAGES[k]]+' '+(b['关联'+PAGES[k]]?ref(pick(t.rows,k)[0]):'')),ref(t.rows[0])];
      }));
    if(clustered.length)html+='<details><summary>展开原始主题排行</summary>'+table(['原始主题','聊天段数','示例'],r.topics.slice(0,30).map(t=>[escape(t.name),t.count,ref(t.rows[0])]))+'</details>';
  }
  if(r.agents.length||r.months.length>1){
    const groups=r.agents.map((g,i)=>({...g,name:g.rows[0].alias+(offline?'':' · '+g.name)})).concat(r.months.length>1?r.months:[]);
    html+='<details class="ai-groups"><summary>客服表现与月份对照</summary><p>按复核片段涉及的聊天去重，各项可重叠。月份取聊天日期，留意所选范围是否整月。自动回复可能计入。</p>'+
      table(['客服 / 月份','涉及聊天','答到点','值得复查','看案例'],groups.map(g=>{
        const rows=g.examples;
        const checks=rows.filter(predicates.service);
        return [escape(g.name),g.count,tally(rows.filter(predicates.good)),tally(checks),ref(checks[0]||rows[0])];
      }))+'</details>';
  }
  return html;
}
export function renderReport(host,r,brief,showChat){
  const sections=[['main','经营复盘',overview(r,brief)],...decisionPanels(r,e=>'<button class="number-link" data-case="'+e.index+'">'+e.id+'</button>')];
  host.innerHTML='<div class="ai-view-tabs">'+sections.map(([key,name],i)=>'<button data-view-tab="'+key+'" aria-pressed="'+(i===0)+'">'+name+'</button>').join('')+'</div>'+
    sections.map(([key,,html],i)=>'<div class="ai-view" data-view-panel="'+key+'" '+(i?'hidden':'')+'>'+html+'</div>').join('')+'<h3>聊天复核 · 看依据</h3><div class="ai-filters"></div><div class="ai-cases"></div><div class="ai-pages"></div>';
  const filters=host.querySelector('.ai-filters');
  let group='all',page=0;
  const lists=Object.fromEntries(Object.keys(names).map(k=>[k,r.cases.filter(predicates[k])]));
  function paint(){
    const rows=lists[group],pages=Math.max(1,Math.ceil(rows.length/6));
    filters.innerHTML=Object.keys(names).filter(k=>lists[k].length).map(k=>'<button aria-pressed="'+(k===group)+'" data-list="'+k+'">'+names[k]+' '+lists[k].length+'</button>').join('');
    host.querySelector('.ai-cases').innerHTML=rows.slice(page*6,page*6+6).map(e=>example(e)).join('');
    host.querySelector('.ai-pages').innerHTML=pages<2?'':'<button data-next="-1" '+(!page?'disabled':'')+'>上一页</button> '+(page+1)+' / '+pages+' <button data-next="1" '+(page+1===pages?'disabled':'')+'>下一页</button>';
  }
  paint();
  host.onclick=e=>{
    const b=e.target.closest('button');
    if(!b)return;
    if(b.dataset.viewTab){
      for(const tab of host.querySelectorAll('[data-view-tab]'))tab.setAttribute('aria-pressed',tab===b?'true':'false');
      for(const panel of host.querySelectorAll('[data-view-panel]'))panel.hidden=panel.dataset.viewPanel!==b.dataset.viewTab;
      return;
    }
    if(b.hasAttribute('data-proof'))return showChat(r.cases[b.dataset.proof].chat.id,Number(b.dataset.pos));
    if(b.dataset.list){group=b.dataset.list;page=0;}
    else if(b.dataset.next)page+=Number(b.dataset.next);
    else if(b.hasAttribute('data-case')){group='all';page=Math.floor(Number(b.dataset.case)/6);}
    else return;
    paint();
    const target=b.hasAttribute('data-case')?host.querySelector('#case-E'+(Number(b.dataset.case)+1)):filters;
    target.scrollIntoView({block:'center'});
  };
}
export function offlineReport(r,brief,label,questions=[]){
  const nav=['<a href="#digest">经营复盘</a>','<a href="#cases">聊天依据</a>'];
  const sections=decisionPanels(r,e=>'<a href="#case-'+e.id+'">'+e.id+'</a>');
  nav.splice(1,0,...sections.map(([id,name])=>'<a href="#'+id+'">'+name+'</a>'));
  if(questions.length)nav.push('<a href="#questions">报告追问</a>');
  const start='<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src '+ "'none';style-src 'unsafe-inline'"+'"><title>运营之旅 · 客服聊天记录分析</title><style>'+
    'body{max-width:1000px;margin:auto;padding:20px;font:15px/1.8 system-ui;color:#162840;overflow-wrap:anywhere}nav{position:sticky;top:0;padding:14px;background:#f1f5ff;z-index:1}a{color:#324eca;margin:0 6px}table{width:100%;text-align:left;border-collapse:collapse}.table-wrap{overflow:auto}td,th{padding:9px;border-bottom:1px solid #dfe5ef}article{padding:14px 0;border-bottom:1px solid #dde4f5}blockquote{background:#f3f6ff;padding:12px;margin:0}small{color:#52647c}section,article{scroll-margin-top:80px}.ai-bar{display:block;min-width:70px;background:linear-gradient(to right,#dce6ff var(--w),transparent var(--w))}'+
    'html{background:#f5f7fb}body{max-width:1160px;font:14px/1.75 Arial,Microsoft YaHei,sans-serif;font-variant-numeric:tabular-nums}h1{font-size:25px;margin:8px 0 18px}nav{display:flex;gap:22px;overflow:auto;padding:0 16px;border:1px solid #e4eaf4;background:white;border-radius:12px}a{text-decoration:none;color:#304dd4}a:hover{text-decoration:underline}nav a{white-space:nowrap;margin:0;padding:13px 0;color:#405570;border-bottom:3px solid transparent}body:not(:has(:target)) a[href=\"#digest\"],body:has(#digest:target) a[href=\"#digest\"],body:has(#cases:target,.ai-example:target) a[href=\"#cases\"],body:has(#questions:target) a[href=\"#questions\"]{color:#3956e6;border-color:currentColor;font-weight:600}section{margin-top:15px;padding:20px 24px;background:white;border-radius:12px;border:1px solid #e4eaf4}th{background:#f5f7fc;white-space:nowrap}.ai-step{background:#f6f8ff;border:0;padding:12px 16px;border-radius:9px;margin:10px 0}.ai-step p{margin:4px 0}blockquote{border-left:3px solid #607aff}details a{padding:7px;border-bottom:1px solid #eef1f8}@media(max-width:600px){body{padding:10px}h1{font-size:19px}section{padding:12px}nav{gap:16px;padding:0 10px}}'+
    sections.map(([id])=>'body:has(#'+id+':target) a[href="#'+id+'"]{color:#3956e6;border-color:currentColor;font-weight:600}').join('')+
    'nav{flex-wrap:wrap;gap:0 18px}nav a{padding:9px 0}.case-links{display:flex;flex-wrap:wrap;gap:5px}.case-links a{padding:2px 6px}section,article{scroll-margin-top:125px}section{display:none}#digest{display:block}body:has(:target:not(#digest)) #digest{display:none}section:target,section:has(:target){display:block}.ai-example{display:none}.ai-example:target{display:block}body:has(.ai-example:target) #cases .case-list{display:none}summary{cursor:pointer;padding:9px 0;color:#3553ba}details a{display:block}</style>'+
    '<h1>运营之旅 · 客服聊天记录分析</h1><nav>'+nav.join('　')+'</nav>';
  const chunks=[start,'<section id="digest"><p>'+escape(label)+'</p>',overview(r,brief,true),'</section>',...sections.map(([id,name,html])=>'<section id="'+id+'"><h2>'+name+'</h2>'+html+'</section>'),
    '<section id="questions"><h2>报告追问</h2>',...questions.map(q=>'<h3>'+escape(q.question)+'</h3>'+overview({topics:[],agents:[],months:[],cases:r.cases},q.brief,true)),
    '</section><section id="cases"><div class="case-list"><h2>聊天依据</h2>'];
  for(let i=0;i<r.cases.length;i+=25){
    const group=r.cases.slice(i,i+25);
    chunks.push('<details'+(i===0?' open':'')+'><summary>第 '+(i+1)+' 至 '+(i+group.length)+' 个片段</summary>'+
      group.map(e=>'<a href="#case-'+e.id+'">'+e.id+'　'+escape(e.r.topics.join(' / ')||e.r.answer)+' · '+escape(e.chat.date)+'</a>').join('')+'</details>');
  }
  chunks.push('</div>');
  for(const e of r.cases)chunks.push(example(e,true));
  chunks.push('</section></html>');
  return new Blob(chunks,{type:'text/html;charset=utf-8'});
}
