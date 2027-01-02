import {buildPerformance,speedGroups} from './performance.js';

const pct=n=>n==null?'—':(100*n).toFixed(1)+'%';
const money=n=>n==null?'—':'¥'+n.toLocaleString('zh-CN',{minimumFractionDigits:2,maximumFractionDigits:2});
const count=n=>n==null?'—':n.toLocaleString('zh-CN',{maximumFractionDigits:1});
const modes=['团队对比','转化与订单','响应与质检','接待压力','个人复盘'];
const unique=list=>[...new Map(list.map(e=>[e.chat.key,e])).values()];
const bySize=map=>[...map].map(([name,list])=>{const entries=unique(list);return {name,entries,value:entries.length};}).sort((a,b)=>b.value-a.value);
const totals=(team,key)=>team.flatMap(a=>a[key]);
const rates=new Set(['conversion','fastRate','replyRate']);
const timed=new Set(['meanFirst','meanReply','p90','median']);
const prices=new Set(['assignedValue','assignedRefund','createdAmount','paidAmount','perBuyer']);
const fields={records:'咨询记录',people:'去重买家',chats:'有消息聊天',sent:'客服消息',buyer:'买家消息',days:'有接待天数',perDay:'日均接待',peak:'同时接待峰值',returning:'跨日再访人数',
  proactive:'主动跟进',assignedDays:'非静默付款人日',assignedPeople:'非静默付款买家',assignedLines:'非静默付款子单',assignedOrders:'非静默付款父单',assignedValue:'非静默下单金额',assignedRefund:'同单实际退款',conversion:'同键付款段占比',paid:'同键付款聊天',eligible:'可核对聊天',orders:'同键付款父单',createdAmount:'同键下单金额',paidAmount:'同键实付金额',perBuyer:'同键实付客单价',
  refunded:'付款后关联退款',lost:'关联流失',pendingLoss:'流失且待复查',meanFirst:'平均首回',meanReply:'平均每轮',fastRate:'30 秒内首回',replyRate:'平台回复率',platformMiss:'平台未回复',slow:'首回 ≥ 3 分钟',
  repeat:'回复后追问',waiting:'待回传',delayed:'后续慢回',bad:'关联不满意',rated:'有评价聊天',check:'待复查',median:'首回中位数',p90:'首回 P90',noReply:'未见首回'};
function metric(a,k){
  if(k==='people')return a.people.size||null;
  if(k==='returning'&&(!a.people.size||!a.days)||k==='platformMiss'&&!a.platform)return null;
  if(['paid','orders'].includes(k)&&!a.eligible.length)return null;
  if(k==='refunded'&&!a.refundBase.length)return null;
  if(k==='slow'&&!a.waits.length)return null;
  if(!a.chats.length&&['buyer','sent','check','noReply','open','repeat','waiting','delayed','lost','bad','rated','pendingLoss'].includes(k))return null;
  return Array.isArray(a[k])?a[k].length:a[k];
}
function exportRows(data,team,keys,display){
  const csvCell=s=>{const v=String(s);return '"'+(/^\s*[=+\-@\t\r]/.test(v)?"'":'')+v.replaceAll('"','""')+'"';};
  const lines=[['开始','结束','客服',...keys.map(k=>fields[k])],...team.map(a=>[data.start,data.end,a.name,...keys.map(k=>display(a,k))])];
  const blob=new Blob(['\ufeff',lines.map(r=>r.map(csvCell).join(',')).join('\r\n')],{type:'text/csv;charset=utf-8'});
  const url=URL.createObjectURL(blob),a=document.createElement('a');
  a.href=url;a.download='客服绩效_'+data.start+'_'+data.end+'.csv';a.click();setTimeout(()=>URL.revokeObjectURL(url),30000);
}

export function createPerformance({review,esc,duration}){
  const root=document.getElementById('performance');
  let data,staff,team,model,mode=0,sort='records',descending=true,selected='',chartKey='records';
  const actions=[],charts=[];
  const bind=(fn)=>'data-pf="'+(actions.push(fn)-1)+'"';
  const btn=(text,fn,cls='pf-link')=>`<button type="button" class="${cls}" ${bind(fn)}>${esc(text)}</button>`;
  const link=(entries,text,title)=>entries?.length?btn(text,()=>review(title,entries)):esc(text);
  const small=text=>'<small>'+esc(text)+'</small>';
  const block=(title,sub,body)=>`<section class="pf-block"><h3>${esc(title)}</h3>${small(sub)}${body}</section>`;
  function reset(){for(const chart of charts.splice(0))chart.destroy();actions.length=0;root.replaceChildren();}
  root.onclick=e=>{const b=e.target.closest('[data-pf]');if(b)actions[b.dataset.pf]?.();};
  function clear(){reset();data=team=model=null;}
  function update(d,filter,rows){
    if(staff!==filter||!rows.some(a=>a.name===selected))selected=rows[0]?.name||'';
    data=d;staff=filter;team=rows;model=null;
    if(!root.hidden)show();
  }
  const display=(a,k)=>{
    const v=metric(a,k);
    if(v==null)return '—';
    if(timed.has(k))return duration(v);
    if(rates.has(k))return pct(v);
    if(prices.has(k))return money(v);
    return count(v)+(k==='people'&&a.missing?' *':'');
  };
  const evidence={platformMiss:'missCases',peak:'peakCases',returning:'traces',conversion:'paid',orders:'paid',fastRate:'fast'};
  function cell(a,k){
    const entries=a[evidence[k]||k];
    const value=display(a,k);
    let html=Array.isArray(entries)&&entries.length&&value!=='—'?link(entries,value,a.name+' · '+fields[k]):esc(value);
    if(k==='conversion'&&a.eligible.length)html+=small(a.paid.length+' / '+a.eligible.length+(a.eligible.length<10?' · 样本少':''));
    if(k==='refunded'&&a.refundBase.length)html+=small('可核对 '+a.refundBase.length+' 段');
    if(k==='fastRate'&&a.waits.length)html+=small(a.fast.length+' / '+a.waits.length);
    if(k==='replyRate'&&a.platform)html+=small((a.platform-a.platformMiss)+' / '+a.platform);
    if(k==='peak'&&a.peakAt!=null)html+=small(new Date(a.peakAt+28800000).toISOString().slice(5,16).replace('T',' '));
    return html;
  }
  function navigate(m,person){
    mode=m;
    if(person)selected=person.name;
    sort=['records','paid','slow','peak','records'][mode];descending=true;
    show();
    root.querySelector('.pf-menu [aria-pressed=true]')?.focus({preventScroll:true});
  }
  function compact(headers,rows){
    return '<div class="table-wrap"><table><thead><tr>'+headers.map(h=>'<th>'+esc(h)+'</th>').join('')+'</tr></thead><tbody>'+rows.map(row=>'<tr>'+row.map(c=>'<td>'+c+'</td>').join('')+'</tr>').join('')+'</tbody></table></div>';
  }
  function renderTable(columns,rows){
    const head=columns.map(k=>`<th aria-sort="${sort!==k?'none':descending?'descending':'ascending'}">${btn(fields[k]+(sort===k?(descending?' ↓':' ↑'):' ↕'),()=>{
      descending=sort===k?!descending:!timed.has(k);sort=k;show();
    },'pf-sort')}</th>`).join('');
    return `<div class="table-wrap pf-grid"><table><thead><tr><th>客服 · 点姓名</th>${head}</tr></thead><tbody>${rows.map(a=>'<tr><td>'+btn(a.name,()=>navigate(4,a))+'</td>'+columns.map(k=>'<td>'+cell(a,k)+'</td>').join('')+'</tr>').join('')}</tbody></table></div>`;
  }
  function kpis(a){
    const people=a?a.people.size:model.people;
    const items=[
      ['咨询记录',count((a||model).records),'按匿名 ID 去重 '+count(people||null)+' 人'+((a||model).missing?' · 部分缺失':'')],
      ['非静默付款买家',count((a||model).ledger?.available?(a||model).ledger.group.buyers:null),(a||model).ledger?.available?'成交明细 · '+count((a||model).ledger.childOrders)+' 子单':'未取得付款数据'],
      ['平均首次回复',duration(a?a.meanFirst:model.first),count(a?a.waits.length:model.timed)+' 段可计时'],
      ['30 秒内首回',pct(a?a.fastRate:model.fast),'按可计时的首次回复'],
      ['平均每轮回复',duration(a?a.meanReply:model.reply),count(a?a.roundCount:model.byStaff.reduce((n,x)=>n+x.roundCount,0))+' 个有效轮次']
    ];
    return '<div class="pf-kpis">'+items.map(([key,value,note])=>`<div><span>${key}</span><strong>${value}</strong>${small(note)}</div>`).join('')+'</div>';
  }
  function tasks(rows){
    const tasks=[
      ['pendingLoss','流失且待复查','先看买家最后问了什么，核对未回复或等待的位置。'],
      ['refunded','付款后有实际退款','对照售前的约定和售后原因，退款不代表客服有责任。'],
      ['bad','不满意评价','核对买家诉求、处理结果和后续跟进。'],
      ['waiting','说要核实，未见回传','查承诺时间和后续记录，需要跟进的交给当班客服。'],
      ['open','提问后未见回复','先排除跨日或转接，再确认是否漏答。'],
      ['delayed','后续回复等了 3 分钟以上','查看买家卡在哪一轮，能否提前告知进度。'],
      ['slow','首次回复等了 3 分钟以上','对照高峰时段，检查是否需要增援。'],
      ['repeat','客服回复后买家又问','对照两次提问，找出没说清的条件。']
    ].map(([k,title,tip])=>({title,tip,list:totals(rows,k)})).filter(t=>t.list.length);
    return block('优先复查','同一段聊天可命中多项。点开看原话，再判断是否需要处理。',tasks.length?'<div class="pf-check">'+tasks.map(({title,tip,list})=>`<button ${bind(()=>review(title,list,tip))}><span>${title}${small(tip)}</span><b>${list.length} 段 ›</b></button>`).join('')+'</div>':'<p>当前记录没有命中这些复查条件。</p>');
  }
  function speed(rows){
    const groups=speedGroups(rows),has=groups.some(g=>g.n);
    if(!groups.length)return '';
    return block('回复快慢与付款','按首次回复时间分组。客群与咨询内容不同，不能据此判断因果。',compact(['首回区间','买家发言聊天',...(has?['付款 / 可核对','同键付款段占比']:[])],groups.map(g=>[
      g.name,link(g.list,count(g.list.length),g.name),...(has?[link(g.paid,count(g.paid.length),g.name+' · 关联付款')+' / '+g.n,pct(g.n?g.paid.length/g.n:null)]:[])
    ])));
  }
  function pressure(rows){
    const times=Array.from({length:24},(_,hour)=>{
      const slots=rows.map(a=>a.busy[hour]),timed=unique(slots.flatMap(s=>s.timed)),slow=unique(slots.flatMap(s=>s.slow));
      return {hour,starts:slots.reduce((sum,s)=>sum+s.starts,0),timed,slow};
    }).filter(t=>t.starts).sort((a,b)=>b.starts-a.starts);
    if(!times.length)return '<p>没有有效的接待开始时间。</p>';
    const top=times.slice(0,6),bottleneck=times.filter(t=>t.slow.length).sort((a,b)=>b.slow.length-a.slow.length)[0];
    if(bottleneck&&!top.includes(bottleneck))top.push(bottleneck);
    const explain=bottleneck?'首回超过 30 秒的聊天最多出现在 '+bottleneck.hour+' 时（'+bottleneck.slow.length+' 段）。先看原话和当时排班。':'按接待开始时间分组。未回复和无效时间不计入首回。';
    return block('最忙的时段，回复跟得上吗？',explain,
      compact(['接待开始','接待明细','可计时聊天','首回超过 30 秒','30 秒内首回率'],top.map(t=>[
        t.hour+' 时',count(t.starts),link(t.timed,count(t.timed.length),t.hour+' 时 · 可计时聊天'),
        t.timed.length?link(t.slow,count(t.slow.length),t.hour+' 时 · 首回超过 30 秒'):'—',
        pct(t.timed.length?1-t.slow.length/t.timed.length:null)])));
  }
  function drawRank(id,items,click,format){
    const host=root.querySelector('#'+id);
    if(!host)return;
    if(!items.length){host.textContent='当前没有可核对的记录。';return;}
    charts.push(YzViz.rank(host,{items,onSelect:click,format,limit:items.length}));
  }
  function ledgerView(l,filter){
    let html='';
    if(!l?.available)return html+'<p>没有可用的成交明细或付款时间。</p>';
    const g=l.group;
    const info=[['非静默付款买家',count(g.buyers)+' 人'],['按天去重累计',count(l.payerDays)+' 人日'],['付款子单',count(l.childOrders)+' 单'],['合并父单',count(g.orders)+' 单']];
    if(g.createdAmount!=null)info.push(['下单金额',money(g.createdAmount)]);
    if(g.paidAmount!=null)info.push(['实付金额',money(g.paidAmount)]);
    if(g.perBuyer!=null)info.push(['实付客单价',money(g.perBuyer)]);
    if(l.refundAmount!=null)info.push(['同单实际退款',money(l.refundAmount)]);
    html+=block('成交明细 · 非静默付款','按已导出的成交明细核对，不要求聊天中有买家发言。'+(l.complete?'':'该范围的成交数据不完整。'),
      '<div class="pf-receipt">'+info.map(([k,v])=>'<span>'+k+' <b>'+v+'</b></span>').join('')+'</div>'+
      small('共 '+count(l.source)+' 条明细，付款 '+count(l.shop.lines)+' 条。其中静默 '+count(l.silent.lines)+' 条，非静默 '+count(g.lines)+' 条，无法分配 '+count(l.unassigned.lines)+' 条。含跨期补入 '+count(l.carry)+' 条。另有 '+count(l.excluded)+' 条没有可核实的付款，'+count(l.paidOutside)+' 条在其他日期付款。')+
      (g.orders==null?'':small('非静默父单按匹配优先级拆分：同一聊天中买家发言后付款 '+l.parts[0]+' 单，付款早于首条买家发言 '+l.parts[1]+' 单，未匹配到接待聊天 '+l.parts[2]+' 单，其他未核实 '+l.parts[3]+' 单。'))+
      (!filter&&l.received&&!l.missingBuyer?small('接待过的 '+l.received+' 位买家里，'+l.paidReception+' 位在所选期内付过款，'+l.after+' 位在首次接待开始后有付款。包含静默和复购，不代表客服促成。'):''));
    if(!filter)html+=small('按付款日期统计，含静默订单共 '+count(l.shopOrders)+' 个付款子单，按天去重累计 '+count(l.shopPayerDays)+' 人日。');
    return html;
  }
  function show(){
    if(!data||root.hidden)return;
    reset();
    model??=buildPerformance(data,team,staff);
    const all=model.byStaff;
    if(!all.length){root.innerHTML='<h2>客服绩效</h2><p>当前范围没有接待明细。请检查上方客服筛选或导入含接待明细的 ZIP。</p>';return;}
    const person=mode===4?(all.find(a=>a.name===selected)||all[0]):null;
    const rows=person?[person]:[...all];
    const available=k=>{
      if(k==='refunded')return model.pages.has('after_sale')&&rows.some(a=>a.refundBase.length);
      if(['rated','bad'].includes(k))return model.pages.has('quality')&&rows.some(a=>a.rated.length);
      if(['lost','pendingLoss'].includes(k))return model.pages.has('lost');
      if(['orders','conversion','paid','eligible'].includes(k))return rows.some(a=>a.eligible.length);
      return rows.some(a=>metric(a,k)!=null);
    };
    const cols=[
      ['records','people','chats','sent','assignedPeople','fastRate','lost','check'],
      ['assignedPeople','assignedDays','assignedLines','assignedOrders','assignedValue','assignedRefund','orders','refunded','pendingLoss'],
      ['replyRate','platformMiss','meanFirst','median','p90','meanReply','slow','delayed','rated','bad'],
      ['days','records','perDay','peak','returning','proactive','sent','buyer'],
      ['records','people','sent','assignedPeople','refunded','lost','waiting','repeat','rated','bad']
    ][mode].filter(available);
    if(!cols.includes(sort))sort=cols[0]||'records';
    rows.sort((a,b)=>{
      const x=metric(a,sort),y=metric(b,sort);
      return x==null||y==null?Number(x==null)-Number(y==null):(descending?y-x:x-y);
    });
    const scope=person?person.name:staff||'全部客服';
    const tabs=modes.map((name,i)=>`<button aria-pressed="${i===mode}" ${bind(()=>navigate(i))}>${name}</button>`).join('');
    const personSelect=person?'<select id="pf-person" aria-label="查看个人复盘">'+all.map((a,i)=>`<option value="${i}" ${person===a?'selected':''}>${esc(a.name)}</option>`).join('')+'</select>':'';
    const notes=[
      '点表头排序，点客服姓名看个人复盘。带 * 的人数缺少部分匿名 ID。',
      '付款人日按买家每天去重再累加，跨日可重复。子单按订单 ID 去重，父单优先合并同一父单。非静默下单金额只统计非静默已付款子单的下单金额，含后续退款，不能当作实收。金额缺失或有冲突时不估算。退款按同订单 ID、实际退款金额大于零的付款聊天去重。跨期退款可能未覆盖。',
      '平台回复率按标记已回复或未回复的接待条数算。首回 P90 表示约九成可计时聊天不超过该时长。评价只数实际有结果的聊天。',
      '日均按有接待记录的天数算。峰值取接待起止时间同时重叠的不同聊天数，不代表同时打字或在线人数。再访按同一客服、同一匿名买家跨日接待统计。',
      '点击表中数字或下方问题查看聊天。重复问、未见回传均为本机筛选的线索。'
    ];
    const exportKeys=Object.keys(fields).filter(available);
    let html=`<div class="pf-head"><h2>客服绩效看板</h2>${btn('导出本机统计 CSV',()=>exportRows(data,rows,exportKeys,display),'pf-export')}</div>
      <p class="pf-scope">${esc(data.start)} 至 ${esc(data.end)}　·　${esc(scope)}　·　仅按日期与客服筛选，不受聊天搜索影响</p>
      <div class="pf-tools"><div class="pf-menu">${tabs}</div>${personSelect}</div>${kpis(person)}`;
    const eligible=totals(rows,'eligible').length;
    if(mode===1)html+=ledgerView(model.ledger,staff);
    if(mode===1&&!eligible)html+='<p>缺少完整成交覆盖或可核对的接待聊天，暂时无法核对同键付款聊天。</p>';
    if(cols.length)html+=renderTable(cols,rows)+small(notes[mode]);
    if(mode===0){
      const choices=['records','sent','assignedPeople','fastRate','slow','lost','returning'].filter(available);
      if(!choices.includes(chartKey))chartKey='records';
      const opts=choices.map(k=>`<option value="${k}" ${k===chartKey?'selected':''}>${fields[k]}</option>`).join('');
      html+=`<div class="pf-pair"><section class="pf-block"><div class="pf-head"><h3>客服对比</h3><select id="pf-rank" aria-label="对比指标">${opts}</select></div>${small('按数值从高到低排列，点条形看个人复盘。')}<div id="pf-bars"></div></section>${tasks(rows)}</div>`;
    }else if(mode===3){
      if(rows.some(a=>a.days))html+=block('各时段接待量','按开始时间，每两小时一格。颜色越深接待越多，点数字查看有消息的聊天。','<div id="pf-heat"></div>');
      html+=pressure(rows);
    }else if(person){
      html+='<div class="pf-pair">'+block('买家常问什么','前 8 项，每段聊天同一问题计一次。点问题看原话。','<div id="pf-topics"></div>')+tasks(rows)+'</div>';
      if(person.items.size)html+=block('咨询商品','按能关联商品的接待聊天数排序，显示前 8 项。','<div id="pf-items"></div>');
    }else html+='<div class="pf-pair">'+speed(rows)+tasks(rows)+'</div>';
    html+='<details class="pf-help"><summary>统计口径与限制</summary><p>人数按买家匿名 ID 去重，团队人数不累加个人数。优先按客服账号 ID 对齐，缺少 ID 时按账号或显示名识别。跨日再访不代表问题没解决。平台标记流失与未关联付款分开统计。</p><p>同键付款段占比 = 咨询后关联付款的聊天段数 ÷ 有买家发言、可计时且成交明细完整覆盖当日的接待聊天段数。只认相同聊天键，账号或买家冲突的不关联。多笔付款算一段，跨天、转接和原筛选都可能影响结果。未关联不等于没买。不同岗位请分开看，不建议用来直接算工资。</p><p>连续买家发言合为一轮，只对有效时间求平均。30 秒内首回以可计时首回为分母。自动回复、夜间等待和转接会影响结果。表格的 — 代表没有有效数据，点击数量查看有消息的关联聊天。CSV 只含汇总与客服名，分享前请核对。</p></details>';
    root.innerHTML=html;
    if(person){
      root.querySelector('#pf-person').onchange=e=>navigate(4,all[Number(e.target.value)]);
      for(const [id,map] of [['pf-topics',person.topics],['pf-items',person.items]])drawRank(id,bySize(map).slice(0,8),r=>review(r.name,r.entries));
    }else if(mode===0){
      const plot=()=>drawRank('pf-bars',rows.map(a=>({name:a.name,value:metric(a,chartKey),person:a})).filter(r=>r.value!=null),r=>navigate(4,r.person),rates.has(chartKey)?'rate':'number');
      root.querySelector('#pf-rank').onchange=e=>{chartKey=e.target.value;charts.pop()?.destroy();plot();};plot();
    }else if(mode===3&&root.querySelector('#pf-heat')){
      const labels=Array.from({length:12},(_,i)=>String(i*2).padStart(2,'0')+'时');
      charts.push(YzViz.heat(root.querySelector('#pf-heat'),{corner:'客服',labels,
        rows:rows.map(a=>({name:a.name,values:labels.map((_,i)=>a.loadByHour[i*2]+a.loadByHour[i*2+1])})),
        onSelect:({row,col,value})=>{
          const a=rows[row],entries=unique(a.hours.slice(2*col,2*col+2).flat());
          review(a.name+' · '+(col*2)+' 至 '+(col*2+2)+' 时',entries,'按开始时间共 '+value+' 条接待。');
        }}));
    }
  }
  return {clear,update,show};
}
