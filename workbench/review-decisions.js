// Local reporting only: no extra model calls, product catalog or shop vocabulary.
const labels=['没答到点','口径不一','待回传','只答了一部分','未见回复'];
export const needsReview=e=>labels.includes(e.r.answer);
function unique(rows){
  const byChat=new Map();
  for(const e of rows)if(!byChat.has(e.chat.key))byChat.set(e.chat.key,e);
  return [...byChat.values()];
}
const words=new Intl.Segmenter('zh',{granularity:'word'});
const stop=/^(?:核对|咨询|可否|还有|明确|商品信息|库存情况|分别|不清|如何|哪里|这个|那个|哪个|怎么|什么|时候|多少|哪里|如何|是不是|有没有|可以|是否|能否|需要|能不|不能|为什么|一下|能不能|可否|有无|多久|确认|核实|询问|咨询|要求|问题|情况|说明|回复|答复|建议|可能|相关|具体|请求|确定|原因|现在|今天|明天|当前|买家|用户|客户|客服|商品|产品|商家|店铺|信息|提供|处理|需求|疑问|疑虑|反馈|查询|时间|方式|知道|了解|问题|订单|流程|链接|推荐|重新|麻烦|结果|希望|已经|收到|购买|下单|以及|关于|正常|进行|支持|还有|不同|一般|这款|自己|其他|存在|使用|担心|对方|指定|申请|解决|不明|实际)$/;
function terms(title){
  const result=new Set();
  let run='';
  const add=w=>{if(w.length>=2&&!stop.test(w)&&!(/^\d+$/.test(w)))result.add(w);};
  function flush(){
    if(run.length<=8)add(run);
    run='';
  }
  for(const {segment:w,isWordLike} of words.segment(title.normalize('NFKC').toLowerCase())){
    if(isWordLike&&w.length===1&&!/[的与和及或是否能有无不对到要为把被了在吗呢]/.test(w)){run+=w;continue;}
    flush();if(isWordLike)add(w);
  }
  flush();
  return result;
}
const loss=e=>e.chat.categories.includes('lost');
const priority=e=>(needsReview(e)?labels.indexOf(e.r.answer):10)+(loss(e)?0:5);
const compare=(a,b)=>priority(a)-priority(b)||a.index-b.index;
const shorten=(s,n)=>s.length>n?s.slice(0,n)+'…':s;
const themeCache=new WeakMap();
export function themes(cases){
  if(themeCache.has(cases))return themeCache.get(cases);
  const map=new Map();
  for(const e of cases){
    for(const topic of e.r.topics){
      const list=terms(topic);
      if(topic.length>=2&&topic.length<=18&&!stop.test(topic)&&!/^\d+$/.test(topic))list.add(topic.toLowerCase());
      for(const key of list){
        if(!map.has(key))map.set(key,new Map());
        const bucket=map.get(key),saved=bucket.get(e.chat.key);
        if(!saved||compare(e,saved)<0)bucket.set(e.chat.key,e);
      }
    }
  }
  // Suppress nearly identical groups. Each distinct chat counts once per term.
  const candidates=[...map].filter(([,m])=>m.size>=2).sort(([a,m],[b,n])=>n.size-m.size||b.length-a.length);
  const groups=[];
  for(const [name,bucket] of candidates){
    const rows=[...bucket.values()].sort(compare);
    if(groups.some(g=>rows.filter(e=>g.keys.has(e.chat.key)).length>=rows.length*.8))continue;
    groups.push({name,rows,count:rows.length,keys:bucket,checks:rows.filter(needsReview),lost:rows.filter(loss)});
    if(groups.length===40)break;
  }
  themeCache.set(cases,groups);
  return groups;
}
export function decisions(cases){
  const checks=unique(cases.filter(needsReview).sort(compare)),keyset=new Set(checks.map(e=>e.chat.key));
  const risk=unique(cases.filter(e=>e.r.risk&&!keyset.has(e.chat.key)));
  const lost=unique(cases.filter(loss).sort(compare)),all=themes(cases);
  const queue=[...all].sort((a,b)=>b.checks.length-a.checks.length||b.lost.length-a.lost.length||b.count-a.count);
  const used=new Set(),titles=new Set(),tasks=[];
  for(const g of queue){
    const eligible=g.checks.filter(e=>e.r.action&&!used.has(e.chat.key)&&!titles.has(e.r.topics[0]||e.r.answer));
    const e=eligible.find(e=>e.r.topics[0]?.toLowerCase().includes(g.name))||eligible.find(e=>e.r.action.toLowerCase().includes(g.name));
    if(!e)continue;
    titles.add(e.r.topics[0]||e.r.answer);used.add(e.chat.key);tasks.push({g,e});
    if(tasks.length===8)break;
  }
  if(tasks.length<3)for(const e of checks){
    if(!e.r.action||used.has(e.chat.key)||titles.has(e.r.topics[0]||e.r.answer)||tasks.some(t=>t.g?.keys.has(e.chat.key)))continue;
    titles.add(e.r.topics[0]||e.r.answer);used.add(e.chat.key);tasks.push({g:null,e});
    if(tasks.length===3)break;
  }
  return {checks,risk,lost,all,tasks};
}
export function localBrief({done,cases}){
  const {checks,risk,tasks}=decisions(cases);
  const summary='完整复核 '+done+' 段。AI 标记 '+checks.length+' 段回复值得复查。另有 '+risk.length+' 段只提示了其他风险，不计入回复问题。';
  const actions=tasks.slice(0,3).map(({g,e})=>({
    title:g?g.name+' · '+e.r.answer:e.r.topics[0]||e.r.answer,
    reason:g?'涉及 '+g.count+' 段，其中 '+g.checks.length+' 段回复值得复查，'+g.lost.length+' 段关联流失。':e.r.observation,
    owner:e.r.owner||'客服主管',action:e.r.action,check:e.r.check,
    refs:[e.id,...(g?.checks||[]).filter(v=>v!==e).slice(0,2).map(v=>v.id)]
  }));
  return {local:true,summary,actions};
}
const escape=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
export function replyDraft(r){
  if(r.coached)return r.coached;
  const question=r.evidence.find(v=>v.role==='buyer')?.quote;
  if(!question)return '';
  const q=shorten(question,45);
  if(!r.verify&&r.reply&&r.answer!=='口径不一'&&!r.risk)return r.reply;


  if(r.answer==='口径不一')return '抱歉，前面两次答复不一致。您问的“'+q+'”，我先核对适用的条件，再把确认后的结果回复您。';
  if(r.answer==='待回传')return '您问的“'+q+'”我记下了。还有信息需要确认，我核实后在这里回复您，您不用重复描述。';
  if(/是.{0,8}吗|是否|是不是|有没有|能否/.test(question))return '您问的“'+q+'”，我先逐项核对，有依据的部分先告诉您，暂时确认不了的我会单独说明。';
  return '您问的是“'+q+'”。我先把这个问题核实清楚，再把具体结果和适用条件一起告诉您。';
}
export function decisionPanels(report,ref){
  const {checks,risk,lost,all,tasks}=decisions(report.cases);
  const list=rows=>'<div class="case-links">'+rows.map(ref).join(' ')+'</div>';
  const cards=(rows,render)=>rows.map(render).join('');
  const quote=(e,role)=>e.r.evidence.filter(m=>m.role===role).map(m=>'“'+escape(m.quote)+'”').join('　');
  const qa=checks.filter(e=>quote(e,'buyer')&&quote(e,'seller')).sort((a,b)=>Number(!!b.r.coached)-Number(!!a.r.coached));
  const sections=[];
  if(checks.length||risk.length){
    const byAnswer=labels.map(name=>[name,checks.filter(e=>e.r.answer===name)]).filter(([,rows])=>rows.length);
    sections.push(['quality','客服质检','<p>先看原话，再判断客服是否漏答。以下为模型初筛，不能直接用于考核。每段按优先复查的一项统计。</p>'+
      byAnswer.map(([name,rows])=>'<details><summary>'+name+' · '+rows.length+' 段</summary>'+list(rows)+'</details>').join('')+
      (risk.length?'<details><summary>另有风险，未标记回复问题 · '+risk.length+' 段</summary>'+list(risk)+'</details>':'')+
      cards(qa.slice(0,6),e=>'<article class="ai-step"><strong>'+escape(e.r.topics[0]||e.r.answer)+'</strong> '+ref(e)+
        '<p>买家　'+quote(e,'buyer')+'</p><p>客服　'+quote(e,'seller')+'</p><p><b>复查点</b>　'+escape(e.r.observation)+'</p>'+
        (e.r.verify?'<p>先核实　'+escape(e.r.verify)+'</p>':'')+'<p><b>核实前可以这样说</b>　'+escape(replyDraft(e.r))+'</p></article>')]);
  }
  if(lost.length){
    const n=lost.filter(needsReview).length;
    sections.push(['loss','流失分析','<p>'+lost.length+' 段关联平台流失，其中 '+n+' 段回复值得复查。买家提问只能说明当时关心什么，不能证明没买的原因。</p>'+
      cards(lost.slice(0,6),e=>'<article class="ai-step">'+ref(e)+' <strong>'+escape(e.r.topics.join(' / ')||'待查原话')+'</strong><p>买家　'+(quote(e,'buyer')||'没有引用买家原话')+'</p><p>待核实　'+escape(e.r.verify||e.r.observation)+'</p><p>下次接待　'+escape(e.r.action||'核对买家原话及后续回复。')+'</p></article>')+
      '<details><summary>全部关联流失聊天</summary>'+list(lost)+'</details>']);
  }
  const page=[],seen=new Set();
  for(const g of all){
    const e=g.rows.find(e=>!seen.has(e.chat.key)&&e.r.opportunity&&quote(e,'buyer')&&e.r.topics.some(t=>t.toLowerCase().includes(g.name)));
    if(e){seen.add(e.chat.key);page.push({e,g});}
    if(page.length>=6)break;
  }
  if(!page.length)for(const e of report.cases){
    if(e.r.opportunity&&quote(e,'buyer')&&!seen.has(e.chat.key)){
      seen.add(e.chat.key);page.push({e,g:{name:e.r.topics[0]||'需求线索',count:1}});
    }
    if(page.length===6)break;
  }
  if(page.length)sections.push(['merch','商品优化','<p>按本批主题选取买家原话和需求线索。单个案例不代表普遍需求。以下是补充资料的方向，发布前核对具体款式、参数和服务规则。</p>'+
    cards(page.slice(0,6),({g,e})=>'<article class="ai-step"><strong>'+escape(g.name)+' · '+g.count+' 段提及</strong> '+ref(e)+'<p>买家　'+quote(e,'buyer')+'</p><p>建议补充　'+escape(e.r.opportunity)+'</p><p>核对依据　'+escape(e.r.verify||'以对应商品资料和实际履约规则为准。')+'</p></article>')]);
  if(tasks.length)sections.push(['todo','执行清单','<p>按主题内待复查聊天数排序。先核实案例，再确定负责人。建议一周后复查同类新咨询。</p>'+
    cards(tasks,({e,g})=>'<article class="ai-step"><strong>'+escape(e.r.owner||'客服主管')+' · '+escape(g?.name||e.r.topics[0]||e.r.answer)+'</strong> '+ref(e)+'<p>要改什么　'+escape(e.r.action)+'</p><p>怎么验收　'+escape(e.r.check||'抽查同类咨询是否正面回答，并留下待办的处理记录。')+'</p></article>')]);
  return sections;
}
