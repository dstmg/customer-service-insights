import {createPerformance} from './performance-view.js';
import {summarize} from './insights.js';
import {PAGES} from './core.js';
const $=id=>document.getElementById(id);
const duration=n=>n==null?'—':n<59.5?Math.round(n)+' 秒':Math.floor(Math.round(n)/60)+' 分 '+Math.round(n)%60+' 秒';
const cut=(s,n=115)=>s.length>n?s.slice(0,n)+'…':s;
const cases=[
  ['miss','问到货，回复只提发货','核对收货地区和最晚收货日。可以先问「您希望哪天前收到，寄到哪个区？我帮您核对运输时间。」'],
  ['waiting','说要核实，未见后续回复','核对是否已转接或隔天回复。还没答复的，先明确由谁跟进、什么时候回。'],
  ['delayed','首回之后又等了 ≥ 3 分钟','每段定位首回后最长的一次等待。核对当时是否在查资料、等确认或交接。'],
  ['repeat','回复后又问同一类问题','对照两次提问，看看漏了哪个条件。也可能是换了商品、数量或地区。'],
  ['open','提问后未见客服回复','先核对聊天末尾、转接和跨天记录，再判断是否需要补回。'],
  ['slow','首次等回复 ≥ 3 分钟','看买家首次发言后的等待时间，核对当时的排班和转接。']
];
export function createInsights({showChat,esc,fmt,table}){
  const dialog=$('review-dialog'),mounts=[],actions=[];
  let items=[],page=0;
  const action=(text,click,cls='')=>'<button class="'+cls+'" data-insight="'+(actions.push(click)-1)+'">'+esc(text)+'</button>';
  $('workspace').addEventListener('click',e=>{
    const b=e.target.closest('[data-insight]');
    if(b)actions[b.dataset.insight]?.();
  });
  function paint(){
    const start=page*8;
    $('review-items').innerHTML=items.slice(start,start+8).map((e,i)=>{
      const {chat:c}=e;
      const at=e.at>=0?e.at:0;
      const line=(index,label)=>'<p><b>'+label+'</b>'+esc(cut(c.messages[index].text||'[非文本消息]'))+'</p>';
      const parts=[c.date,e.owner||c.staff,c.categories.map(p=>PAGES[p]).join(' / '),e.seconds!=null?(e.later?'后续等待 ':'首回 ')+duration(e.seconds):''];
      return '<article><div><span>'+esc(parts.filter(Boolean).join(' · '))+'</span><button data-view="'+i+'">看完整聊天 →</button></div>'+
        line(at,c.messages[at].sender_role==='buyer'?'买家':c.messages[at].sender_role==='seller'?'客服':'消息')+
        (e.reply>at?line(e.reply,'客服'):'')+(e.again!=null?line(e.again,'追问'):'')+'</article>';
    }).join('');
    $('review-page').textContent=(page+1)+' / '+Math.max(1,Math.ceil(items.length/8));
    $('review-prev').disabled=page===0;
    $('review-next').disabled=start+8>=items.length;
    dialog.querySelector('.review-pager').hidden=items.length<=8;
    dialog.scrollTop=0;
  }
  $('review-prev').onclick=()=>{page--;paint();};
  $('review-next').onclick=()=>{page++;paint();};
  $('review-items').onclick=e=>{
    const target=e.target.closest('[data-view]');
    if(!target)return;
    const row=items[page*8+Number(target.dataset.view)];
    showChat(row.chat.id,Math.max(0,row.at??0));
  };
  dialog.onclose=()=>{items=[];$('review-items').replaceChildren();};
  function review(title,entries,tip=''){
    $('review-title').textContent=title;
    $('review-meta').textContent=(entries.length?fmt(entries.length)+' 段关联聊天。':'这组明细没有可读取的关联聊天。')+tip;
    items=entries;page=0;paint();dialog.showModal();
  }
  function rank(host,title,rows,note,limit=8){
    if(!rows.length)return;
    const box=document.createElement('section');
    box.className='insight-block';
    box.innerHTML='<h3>'+esc(title)+'</h3><p>'+esc(note)+'</p><div></div>';
    host.append(box);
    const options={items:rows.map(r=>({...r,full:r.name})),limit,
      onSelect:r=>review(r.full,r.entries,(r.id?'商品 ID '+r.id+'。':'')+(r.tip||note))};
    const chart=YzViz.rank(box.querySelector('div'),options);
    mounts.push(chart);
    if(rows.length>limit){
      const more=document.createElement('button');
      more.className='rank-more';
      let shown=limit;
      const label=()=>more.textContent=shown>=rows.length?'收起排行':'查看更多 · '+shown+' / '+rows.length;
      more.onclick=()=>{shown=shown>=rows.length?limit:Math.min(rows.length,shown+20);chart.update({...options,limit:shown});label();};
      label();box.append(more);
    }
  }
  const board=createPerformance({review,esc,fmt,duration});
  function clear(){
    board.clear();
    if(dialog.open)dialog.close();
    for(const m of mounts.splice(0))m.destroy();
    actions.length=0;
    for(const id of ['priorities','question-rank','service-summary','loss-rank','item-rank','staff-table'])$(id).replaceChildren();
  }
  function update(data,staff,focus,label){
    clear();
    const s=summarize(data,staff,focus);
    board.update(data,staff,s.team);
    const scope=label||staff||'全部客服';
    const root=$('priorities');
    root.className='insight-grid';
    const available=cases.filter(([k])=>s[k].length);
    const note='每段聊天同一问题只算一次。短语和通用主题可重叠，不宜相加。';
    if(s.all.length){
      rank(root,'买家常问 · 按聊天段数',s.questions,'点问题看聊天和改法。'+note,5);
      const box=document.createElement('section');
      box.className='insight-block checks';
      box.innerHTML='<h3>哪些聊天值得回看</h3><p>'+esc(scope)+' · '+fmt(s.all.length)+' 段有消息。以下线索需核对上下文。</p>';
      if(available.length){
        box.innerHTML+=available.map(([k,title,tip])=>action(title+'　'+fmt(s[k].length)+' 段  ›',()=>review(title,s[k],tip),'case-link')).join('');
        const [key,title,tip]=available[0],row=s[key][0];
        const ex=document.createElement('button');
        ex.className='case-example';
        ex.innerHTML='<b>买家</b>'+esc(cut(row.chat.messages[row.at].text,46))+(row.reply>row.at?'<br><b>客服</b>'+esc(cut(row.chat.messages[row.reply].text,46)):'')+'<br><span>'+esc(tip)+'</span>';
        ex.onclick=()=>review(title,s[key],tip);
        box.append(ex);
      }else box.innerHTML+='<p>这批聊天没有命中复查规则。可从买家需求页核对其他问法。</p>';
      if(s.other.length)box.insertAdjacentHTML('beforeend',action('查看未归类的提问 · '+fmt(s.other.length)+' 段',()=>review('其他问法',s.other,'每段显示第一条未归类的疑似提问。'),'rank-more'));
      root.append(box);
    }
    const needs=$('question-rank');
    needs.className='insight-grid';
    rank(needs,'常问问题排行',s.questions,scope+' · '+note,10);
    const local=s.questions.filter(r=>typeof r.entries[0].index==='string');
    if(local.length)rank(needs,'从本店聊天里发现的问法',local,'去掉问候和常见问句开头，合并相同短语。本店至少两段聊天出现，数字随筛选变化。已计入常问排行。');
    if(local.length && s.raw.length){
      const more=document.createElement('details');
      more.className='other-questions';
      more.innerHTML='<summary>查看反复出现的买家原话</summary>';
      rank(more,'重复问句',s.raw,'忽略空格和常见标点，至少两段聊天出现。仅统计 70 字内的短问句。');
      needs.append(more);
    }else if(!local.length)rank(needs,'不同聊天里反复出现的问法',s.raw,'忽略空格和常见标点，至少两段聊天出现。仅统计 70 字内的短问句。');
    if(s.other.length)needs.insertAdjacentHTML('beforeend','<div class="other-questions">'+action('核对还没归类的问题 · '+fmt(s.other.length)+' 段',()=>review('其他问法',s.other,'保留零散和新出现的提问供复核。'),'rank-more')+'</div>');
    if(s.questions.length){
      const matrix=document.createElement('div');
      matrix.className='issue-matrix';
      const cols=[['repeated','回答后又问'],['unanswered','提问后未见回复']];
      for(const page of ['transaction','lost','after_sale']){
        if(data.batches.some(b=>b.manifest.page_key===page))cols.push([page,'关联'+PAGES[page]]);
      }
      matrix.innerHTML='<h3>哪些问题值得先改</h3><p class="insight-note">'+esc(scope)+' · 最多列出 20 项。点数字查看原话和具体改法。各列可能涉及同一段聊天，关联不代表原因。</p>'+
        table(['买家在问','聊天段数',...cols.map(c=>c[1]),'建议先做什么'],s.questions.slice(0,20).map(r=>{
          const count=list=>list.length?action(fmt(list.length),()=>review(r.name,list,r.tip),'number-link'):'0';
          return [esc(r.name),count(r.entries),...cols.map(([key])=>count(r[key]||r.entries.filter(e=>e.chat.categories.includes(key)))),esc(r.tip)];
        }));
      needs.append(matrix);
    }
    if(focus&&!s.all.length)root.innerHTML='<p class="insight-note">当前筛选没有含消息的聊天，可清除筛选后重试。</p>';
    const loss=$('loss-rank');
    loss.className='insight-grid';
    rank(loss,'流失聊天里，买家问了什么',s.lost,'按关联聊天去重。出现过的疑问只作复查线索。');
    rank(loss,'流失涉及哪些商品',s.lostProducts,'按流失聊天键关联商品咨询，每件商品每段计一次。多商品聊天会分别计入。');
    if(s.lossKeys){
      const link=document.createElement('p');
      link.className='insight-note';
      link.textContent=fmt(s.lossKeys)+' 个流失聊天键中，'+fmt(s.lossKeys-s.unknownLoss)+' 个能关联到咨询商品，'+fmt(s.unknownLoss)+' 个无法关联。仅凭聊天不能确定流失原因。';
      loss.append(link);
    }
    const products=$('item-rank');
    products.className='insight-grid';
    if(s.opportunities.length){
      const issue=document.createElement('div');
      issue.className='issue-matrix';
      const hasLoss=data.batches.some(b=>b.manifest.page_key==='lost');
      const heads=['商品','买家反复问什么','涉及聊天 / 可读聊天','追问或未见回复',...(hasLoss?['关联流失']:[])];
      const rows=s.opportunities.slice(0,12).map(r=>{
        const link=(list,text)=>list.length?action(text||fmt(list.length),()=>review(r.product+' · '+r.name,list,r.tip),'number-link'):'0';
        return [esc(cut(r.product,26))+(r.id?'<span class="minor">'+esc(r.id)+'</span>':''),esc(r.name),link(r.entries,fmt(r.value)+' / '+fmt(r.total)),link(r.followup),...(hasLoss?[link(r.lost)]:[])];
      });
      issue.innerHTML='<h3>哪些商品页值得先补一句说明</h3><p class="insight-note">只统计商品咨询明细中能对应单一商品的有消息聊天。同一问题至少出现两段，按涉及聊天数取前 12 项。点数字核对原话，再决定补哪条说明。</p>'+table(heads,rows);
      products.append(issue);
    }
    rank(products,'咨询最多的商品',s.products,'按商品咨询明细条数。点商品查看关联聊天。');
    rank(products,'流失涉及哪些商品',s.lostProducts,'每件商品按关联流失聊天去重，多商品聊天会分别计入。');
    rank(products,'涉及售后的商品',s.afterSales,'按售后明细条数统计，包含没有实际退款的记录。');
    rank(products,'有实际退款的商品',s.refunds,'按实际退款金额大于 0 的售后明细计数，未关联聊天的记录也计入。');
    if(products.querySelector('.issue-matrix'))products.append(products.querySelector('.issue-matrix'));
    const service=$('service-summary');
    if(s.team.length){
      const lead=s.team[0],last=s.team.at(-1),total=s.hours.reduce((n,h)=>n+h.value,0);
      const active=s.hours.filter(h=>h.value>0).sort((a,b)=>b.value-a.value);
      function extrema(rows,field,n){return rows.filter(r=>r[field]===n).map(r=>r.name).join('、')+'（'+fmt(n)+' 条）';}
      const facts=[];
      if(lead.records!==last.records)facts.push('接待最多的是 '+extrema(s.team,'records',lead.records)+'，最少的是 '+extrema(s.team,'records',last.records)+'。');
      if(active.length){
        facts.push('咨询高峰 '+extrema(active,'value',active[0].value)+'。');
        if(active.at(-1).value!==active[0].value)facts.push('低峰（只看有记录的时段） '+extrema(active,'value',active.at(-1).value)+'。');
      }
      if(!facts.length)facts.push('当前范围共 '+fmt(s.receptions)+' 条接待明细。');
      service.innerHTML='<div class="service-lead">'+facts.map(f=>'<div>'+esc(f)+'</div>').join('')+'</div>';
      if(total){
        service.insertAdjacentHTML('beforeend','<h3>几点来咨询的人多</h3><p class="insight-note">按接待开始时间统计 '+fmt(total)+' 条明细，缺失或无效时间 '+fmt(s.receptions-total)+' 条。点时段看关联聊天。</p><div class="time-grid"></div>');
        mounts.push(YzViz.heat(service.querySelector('.time-grid'),{
          corner:'时段',labels:Array.from({length:12},(_,i)=>String(i).padStart(2,'0')+' / '+(i+12)),
          rows:[{name:'00–11 时',values:s.hours.slice(0,12).map(h=>h.value)},{name:'12–23 时',values:s.hours.slice(12).map(h=>h.value)}],
          onSelect:p=>{const slot=s.hours[p.row*12+p.col];review(slot.name+' · '+slot.value+' 条接待',slot.entries,'同一聊天可对应多条接待记录。');}
        }));
        service.querySelectorAll('.vz-matrix td button').forEach((b,i)=>{
          const slot=s.hours[i];
          b.title=slot.name+' · '+slot.value+' 条接待';b.setAttribute('aria-label',b.title);
          b.disabled=!slot.value;
        });
      }
      const link=(list,title)=>list.length?action(fmt(list.length),()=>review(title,list),'number-link'):'0';
      const pct=(v,n)=>n?(100*v/n).toFixed(1)+'%':'—';
      const performance=document.createElement('section');
      performance.className='issue-matrix follow-review';
      const eligible=s.team.reduce((t,a)=>t+a.eligible.length,0),paid=s.team.reduce((t,a)=>t+a.paid.length,0);
      const asked=s.team.reduce((t,a)=>t+a.asked.length,0);
      performance.innerHTML='<h3>同键付款段占比与回复时长</h3><p class="insight-note">'+
        (eligible?'同键且买家发言后有付款的聊天占 '+pct(paid,eligible)+'（'+fmt(paid)+' / '+fmt(eligible)+' 段）。另有 '+fmt(asked-eligible)+' 段买家发言聊天缺时间或成交覆盖，未计入。':'当前没有能同时核对咨询时间和成交覆盖的聊天，占比显示为 —。')+' 点击数量查看原话。</p>'+
        table(['客服','同键付款段占比','关联付款 / 可核对','未关联付款','平均首回','平均每轮回复','有效轮次','30 秒内首回','未见首回 / 有买家发言'],s.team.map(a=>[
          esc(a.name),a.conversion===null?'—':'<strong>'+pct(a.paid.length,a.eligible.length)+'</strong><div style="height:4px;background:#e9edfa;margin-top:4px"><div style="height:100%;background:#4862ef;width:'+(100*a.conversion)+'%"></div></div>',
          a.eligible.length?link(a.paid,a.name+' · 咨询后关联付款')+' / '+fmt(a.eligible.length):'—',
          a.eligible.length?link(a.unmatched,a.name+' · 未关联付款（可能跨日、跨客服或缺少关联信息）'):'—',
          duration(a.meanFirst),duration(a.meanReply),fmt(a.roundCount),
          a.waits.length?link(a.fast,a.name+' · 30 秒内首回')+' / '+fmt(a.waits.length)+'（'+pct(a.fast.length,a.waits.length)+'）':'—',
          a.asked.length?link(a.noReply,a.name+' · 未见首回')+' / '+fmt(a.asked.length):'—'
        ]))+
        '<details><summary>同键付款和回复怎么算？</summary><p class="insight-note">按接待聊天键去重，仅统计有买家发言且成交明细完整覆盖该日的可计时聊天。同一聊天键在首次发言后有付款时间就计一次，含后续退款。静默订单、跨天或转接可能无法关联。受原筛选范围影响，未关联不代表没买，此比例不能替代平台询单转化率。</p><p class="insight-note">连续买家消息算一轮，从第一条算到下一条客服回复。平均首回、30 秒内首回只看首轮可计时的聊天，每轮平均按全部有效轮次计算。未回复单列，夜间等待和自动回复可能影响时长。</p></details>';
      service.prepend(performance);
      const follow=document.createElement('section');
      follow.className='issue-matrix follow-review';
      const delayed=s.team.flatMap(a=>a.delayed).sort((a,b)=>b.seconds-a.seconds);
      const waiting=s.team.flatMap(a=>a.waiting);
      const repeat=s.team.flatMap(a=>a.repeat);
      const count=s.team.reduce((n,a)=>n+a.chats.length,0);
      const timed=s.team.reduce((n,a)=>n+a.later.length,0);
      if(count){
        const ratio=(list,n,title)=>n?action(fmt(list.length)+' / '+fmt(n),()=>review(title,list,'按聊天去重。只显示当前可读取的内容。'),'number-link'):'—';
        const rows=s.team.map(a=>[esc(a.name),a.waits.length?duration(a.p90)+'（'+fmt(a.waits.length)+' 段）':'—',
          a.delayed.length?ratio(a.delayed,a.later.length,a.name+' · 后续等待'):a.later.length?'0 / '+fmt(a.later.length):'—',
          a.chats.length?link(a.waiting,a.name+' · 说要核实后未见答复'):'—',a.chats.length?link(a.repeat,a.name+' · 回复后追问'):'—']);
        follow.innerHTML='<h3>回复之后，买家又等了多久</h3><p class="insight-note">共 '+fmt(count)+' 段有消息的接待聊天。'+(timed?fmt(timed)+' 段能计算后续等待，其中 '+fmt(delayed.length)+' 段至少等了 3 分钟。':'当前没有可计算后续等待的聊天。')+'</p>'+
          (delayed.length?action('最长等待 '+duration(delayed[0].seconds)+' · 看原话',()=>review('首回后等待至少 3 分钟',delayed,'按每段最长等待排序，连续发问从第一条算。'),'case-link'):'')+
          (waiting.length?action('说要核实后未见回复 · '+fmt(waiting.length)+' 段',()=>review('待核实的跟进',waiting,'先确认有没有跨天回复、转接或通过其他渠道处理。'),'case-link'):'')+
          (repeat.length?action('回复后又问 · '+fmt(repeat.length)+' 段',()=>review('买家追问',repeat,'也可能是换了规格或使用条件。'),'case-link'):'')+
          table(['客服','首回 P90（有效样本）','后续等 ≥ 3 分钟 / 可计时','说要核实后未见回复','回复后追问'],rows)+
          '<p class="insight-note">P90 表示约九成有效聊天在这段时间内收到首次回复。后续等待从买家下一轮发言算到客服再回复，未回复的单列。自动回复、转接和非工作时间会影响结果，请结合原话看。</p>';
        service.append(follow);
      }
      $('staff-table').innerHTML='<h3>各客服接待与回复</h3>'+table(['客服','接待明细','买家人数','有消息聊天','买家消息','客服消息','首回中位数','≥ 3 分钟','提问未见回复','每段客服消息','最忙时段（接待条数）'],s.team.map(a=>[
        esc(a.name),fmt(a.records),a.people.size?fmt(a.people.size)+(a.missing?' *':''):'—',link(a.chats,a.name+' · 接待聊天'),
        a.chats.length?fmt(a.buyer):'—',a.chats.length?fmt(a.sent):'—',duration(a.median),
        a.waits.length?link(a.slow,a.name+' · 首回至少 3 分钟'):'—',a.chats.length?link(a.open,a.name+' · 提问后未见回复'):'—',
        a.chats.length?(a.sent/a.chats.length).toFixed(1):'—',
        Math.max(...a.loadByHour)?a.loadByHour.flatMap((n,i)=>n===Math.max(...a.loadByHour)?[i+' 时']:[]).join('、')+'（'+fmt(Math.max(...a.loadByHour))+'）':'—'
      ]))+'<p class="insight-note">人数按每位客服的买家匿名 ID 去重，* 表示部分缺失。消息按接待关联聊天统计，剔除可识别的平台通知，可能含自动回复。首回从买家首次发言算到下一条客服消息，只计时间有效的对话。提问未见回复仅表示当前记录中未找到后续客服消息。</p>';
    }else service.innerHTML='<p class="insight-note">当前范围没有接待明细，无法统计接待量和首回时间。</p>';
  }
  return {update,clear,review,showBoard:board.show};
}
