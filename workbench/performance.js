import {categoryRecords,rowStaff,localTime as dateTime,localISO,silentOrder,paidTime} from './core.js';

const known=x=>x!=null&&!['','-','—'].includes(String(x).trim());
const average=values=>values.length?values.reduce((a,b)=>a+b,0)/values.length:null;
const ratio=(a,b)=>b?a/b:null;
const number=v=>{
  const s=String(v??'').trim().replace(/^[￥¥]/,'');
  if(!/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2})?$/.test(s))return null;
  const cents=Math.round(Number(s.replaceAll(',',''))*100);
  return Number.isSafeInteger(cents)?cents:null;
};
function orderStats(cases){
  const byId=new Map();let unknown=false;
  for(const e of cases)for(const r of e.orders||[]){
    const id=r['订单ID'];
    if(!known(id)){unknown=true;continue;}
    const old=byId.get(id);
    if(old&&['实付金额','下单金额','父订单ID','买家匿名ID','付款时间','客服账号ID','商品ID'].some(k=>old[k]!==r[k]))unknown=true;
    byId.set(id,r);
  }
  const rows=[...byId.values()];
  const owners=new Map();
  for(const r of rows){
    const key=unit(r),buyer=r['买家匿名ID'];
    if(!known(buyer))continue;
    if(owners.has(key)&&owners.get(key)!==buyer)unknown=true;
    owners.set(key,buyer);
  }
  const sum=key=>{
    const values=rows.map(r=>number(r[key]));
    return !unknown&&values.length&&values.every(Number.isFinite)?values.reduce((a,b)=>a+b,0)/100:null;
  };
  const paidAmount=sum('实付金额'),createdAmount=sum('下单金额');
  const units=new Set(rows.map(r=>known(r['父订单ID'])?r['父订单ID']:r['订单ID']));
  const buyers=new Set(rows.map(r=>r['买家匿名ID']));
  return {orders:unknown?null:units.size,paidAmount,createdAmount,
    perBuyer:paidAmount!=null&&[...buyers].every(known)?ratio(paidAmount,buyers.size):null};
}
const unit=r=>known(r['父订单ID'])?r['父订单ID']:r['订单ID'];
function saleGroup(list){
  const stats=orderStats([{orders:list}]);
  const ids=new Set(list.map(r=>r['买家匿名ID']).filter(known));
  return {...stats,ids,buyers:list.some(r=>!known(r['买家匿名ID']))?null:ids.size,lines:list.length};
}
// The sale table survives missing chat text. Only the evidence subset needs a visible buyer message.
export function reconcileSales(data,staff,entries,eligible,rows,sales){
  const batch=data.batches.find(b=>b.manifest.page_key==='transaction');
  if(!batch)return null;
  const base=sales??categoryRecords(data,'transaction',staff);
  const carry=(data.paymentCarryIn||[]).filter(r=>!staff||rowStaff(data,r)===staff);
  const source=carry.length?[...base,...carry]:base;
  let paidOutside=0;
  const all=[],attributed=[],silent=[],unassigned=[];
  const evidenced=new Set(entries.flatMap(e=>e.orders||[]));
  const seenKeys=new Map(eligible.map(e=>[e.chat.key,e]));
  const receptionKeys=new Set(rows.map(r=>r['聊天键']).filter(known));
  const byParent=new Map();
  const receipted=new Map();
  for(const r of rows){
    const id=r['买家匿名ID'],start=dateTime(r['开始时间']);
    if(known(id))receipted.set(id,Math.min(receipted.get(id)??Infinity,Number.isFinite(start)?start:Infinity));
  }
  const after=new Set();
  for(const r of source){
    const t=paidTime(r);
    if(!Number.isFinite(t))continue;
    const day=localISO(t).slice(0,10);
    if(day<data.start||day>data.end){paidOutside++;continue;}
    all.push(r);
    const buyer=r['买家匿名ID'];
    if(receipted.has(buyer)&&t>=receipted.get(buyer))after.add(buyer);
    if(silentOrder(r)){silent.push(r);continue;}
    if(!known(r['聊天键'])&&!known(r['客服账号ID'])&&!known(r['客服账号'])){unassigned.push(r);continue;}
    attributed.push(r);
    const key=unit(r);
    if(!known(key))continue;
    const entry=seenKeys.get(r['聊天键']);
    const when=entry?dateTime(entry.chat.messages[entry.at]?.timestamp||entry.chat.messages[entry.at]?.timestamp_raw):NaN;
    const reason=evidenced.has(r)?0:t<when?1:!receptionKeys.has(r['聊天键'])?2:3;
    byParent.set(key,Math.min(byParent.get(key)??3,reason));
  }
  const group=saleGroup(attributed),shop=saleGroup(all);
  const lineMap=new Map(attributed.filter(r=>known(r['订单ID'])).map(r=>[r['订单ID'],r]));
  const refundRows=new Map();
  for(const r of categoryRecords(data,'after_sale')){
    const sale=lineMap.get(r['订单ID']),caseId=r['售后单ID'];
    if(!sale||!known(caseId)||!(number(r['实际退款金额'])>0))continue;
    if(['商品ID','买家匿名ID'].some(k=>known(sale[k])&&known(r[k])&&sale[k]!==r[k]))continue;
    if(dateTime(r['开始时间'])<paidTime(sale))continue;
    refundRows.set(caseId,number(r['实际退款金额']));
  }
  const refundAmount=data.batches.some(b=>b.manifest.page_key==='after_sale')?[...refundRows.values()].reduce((n,v)=>n+v,0)/100:null;
  const shopPayerDays=new Set(all.filter(r=>known(r['买家匿名ID'])).map(r=>JSON.stringify([localISO(paidTime(r)).slice(0,10),r['买家匿名ID']])));
  const shopOrders=new Set(all.map(r=>r['订单ID']).filter(known));
  const unitBuyers=new Set(attributed.filter(r=>known(r['买家匿名ID'])).map(r=>JSON.stringify([localISO(paidTime(r)).slice(0,10),r['买家匿名ID']])));
  const parts=[0,0,0,0];
  for(const index of byParent.values())parts[index]++;
  const paidReception=[...shop.ids].filter(id=>receipted.has(id)).length;
  const coverage=batch.coverageDays?new Set(batch.coverageDays):null;
  const complete=coverage?coverage.size===1+Math.round((Date.parse(data.end)-Date.parse(data.start))/86400000):
    batch.manifest.complete===true&&(!batch.manifest.query_start_date||batch.manifest.query_start_date<=data.start)&&(!batch.manifest.query_end_date||batch.manifest.query_end_date>=data.end);
  const available=!batch.records.length||batch.records.some(r=>known(r['付款时间'])||/未付款|未支付|等待买家付款|交易关闭/.test(r['支付状态']||''));
  return {complete,available,paidOutside,carry:carry.length,source:source.length,shop,group,refundAmount,payerDays:group.buyers==null?null:unitBuyers.size,shopPayerDays:shop.buyers==null?null:shopPayerDays.size,shopOrders:shop.orders==null?null:shopOrders.size,childOrders:group.orders==null?null:lineMap.size,silent:saleGroup(silent),unassigned:saleGroup(unassigned),
    parts,paidReception,after:after.size,missingBuyer:rows.some(r=>!known(r['买家匿名ID']))||shop.buyers==null,
    received:receipted.size,overlap:[...group.ids].filter(id=>receipted.has(id)).length,
    excluded:source.length-all.length-paidOutside};
}
// Count the maximum number of distinct overlapping chat windows. Endpoints are exclusive.
function overlap(rows){
  const events=[];
  for(const r of rows){
    const start=dateTime(r['开始时间']),end=dateTime(r['结束时间']),key=r['聊天键'];
    if(known(key)&&end>start)events.push([start,1,key],[end,-1,key]);
  }
  const active=new Map();let max=0,at;
  for(const [t,d,k] of events.sort((a,b)=>a[0]-b[0]||a[1]-b[1])){
    const n=(active.get(k)||0)+d;
    if(n)active.set(k,n);else active.delete(k);
    if(active.size>max){max=active.size;at=t;}
  }
  return {max:max||null,at};
}
function uniqueCases(list){return [...new Map(list.map(e=>[e.chat.key,e])).values()];}
export function buildPerformance(data,team,scope=''){
  const pages=new Set(data.batches.map(b=>b.manifest.page_key));
  const staffRows=new Map(),quality=new Map(),products=new Map(),loss=new Set(),refunds=new Map();
  function group(map,k,v){if(!map.has(k))map.set(k,[]);map.get(k).push(v);}
  for(const r of categoryRecords(data,'reception'))group(staffRows,rowStaff(data,r),r);
  for(const r of categoryRecords(data,'quality'))if(known(r['聊天键']))group(quality,r['聊天键'],r['评价分数']);
  for(const r of categoryRecords(data,'lost'))if(known(r['聊天键']))loss.add(r['聊天键']);
  for(const r of categoryRecords(data,'product'))if(known(r['聊天键'])&&known(r['商品标题']))group(products,r['聊天键'],r['商品标题']);
  for(const r of categoryRecords(data,'after_sale')){
    if(known(r['订单ID'])&&number(r['实际退款金额'])>0)group(refunds,r['订单ID'],r);
  }
  const salesByStaff=new Map();
  for(const row of categoryRecords(data,'transaction'))group(salesByStaff,rowStaff(data,row),row);
  const byStaff=team.map(agent=>{
    const rows=staffRows.get(agent.name)||[],chats=agent.chats;
    const intervals=overlap(rows),hours=Array.from({length:24},()=>[]),days=new Set(),visits=new Map();
    const lookup=new Map(chats.map(e=>[e.chat.key,e])),peak=new Set();
    for(const r of rows){
      const key=r['聊天键'],buyer=r['买家匿名ID'],stamp=dateTime(r['开始时间']),day=localISO(stamp).slice(0,10);
      if(!Number.isFinite(stamp))continue;
      days.add(day);
      if(known(buyer)){
        if(!visits.has(buyer))visits.set(buyer,new Set());
        visits.get(buyer).add(day);
      }
      if(stamp<=intervals.at&&dateTime(r['结束时间'])>intervals.at)peak.add(key);
      const hour=Number(localISO(stamp).slice(11,13));
      if(hours[hour]&&lookup.has(key))hours[hour].push(lookup.get(key));
    }
    const lost=[],rated=[],bad=[],topics=new Map(),items=new Map();
    for(const e of chats){
      const k=e.chat.key,ratings=quality.get(k)||[];
      if(loss.has(k))lost.push(e);
      if(ratings.some(known))rated.push(e);
      if(ratings.some(v=>/不满意|未解决|差评/.test(v)))bad.push(e);
      for(const q of e.topics||[])group(topics,q.name,{...e,...q});
      for(const title of new Set(products.get(k)))group(items,title,e);
    }
    const linked=(filter)=>uniqueCases(rows.filter(filter).map(r=>lookup.get(r['聊天键'])).filter(Boolean));
    const busy=Array.from({length:24},()=>({starts:0,slow:[],timed:[]}));
    for(const [hour,list] of hours.entries()){
      const slot=busy[hour];slot.starts=agent.loadByHour[hour];
      slot.timed=uniqueCases(list.filter(e=>e.wait!=null));
      slot.slow=slot.timed.filter(e=>e.wait>30);
    }
    const proactive=rows.filter(r=>r['客服先回复']==='客服主动跟进').length;
    const platform=rows.filter(r=>['已回复','未回复'].includes(r['未回复']));
    const missed=platform.filter(r=>r['未回复']==='未回复');
    const returning=new Set([...visits].filter(([,v])=>v.size>1).map(([id])=>id));
    const traces=linked(r=>returning.has(r['买家匿名ID']));
    // Attribute only to an exact paid order, never to a whole parent basket or a masked name.
    const refundBase=agent.paid.filter(e=>e.orders?.some(r=>known(r['订单ID'])));
    const refunded=refundBase.filter(e=>e.orders.some(order=>refunds.get(order['订单ID'])?.some(row=>{
      for(const key of ['买家匿名ID','商品ID']){
        if(known(order[key])&&known(row[key])&&order[key]!==row[key])return false;
      }
      const filed=dateTime(row['开始时间']);
      return !Number.isFinite(filed)||filed>=dateTime(order['付款时间']);
    })));
    const lostKeys=new Set(lost.map(e=>e.chat.key));
    const check=uniqueCases([...bad,...agent.waiting,...agent.open,...agent.slow,...agent.delayed,...agent.noReply]);
    const pendingLoss=check.filter(e=>lostKeys.has(e.chat.key));
    const ledger=reconcileSales(data,agent.name,agent.paid,agent.eligible,rows,salesByStaff.get(agent.name)||[]);
    return {...agent,ledger,assignedPeople:ledger?.available?ledger.group.buyers:null,
      assignedDays:ledger?.available?ledger.payerDays:null,assignedLines:ledger?.available?ledger.childOrders:null,assignedOrders:ledger?.available?ledger.group.orders:null,assignedRefund:ledger?.available?ledger.refundAmount:null,assignedValue:ledger?.available?ledger.group.createdAmount:null,rows,hours,busy,days:days.size,peak:intervals.max,peakAt:intervals.at,
      peakCases:[...peak].map(k=>lookup.get(k)).filter(Boolean),
      perDay:ratio(agent.loadByHour.reduce((n,v)=>n+v,0),days.size),returning:returning.size,traces,topics,items,check,pendingLoss,
      rated,bad,lost,refunded,refundBase,proactive:rows.some(r=>known(r['客服先回复']))?proactive:null,
      platform:platform.length,platformMiss:missed.length,missCases:linked(r=>r['未回复']==='未回复'),
      replyRate:ratio(platform.length-missed.length,platform.length),fastRate:ratio(agent.fast.length,agent.waits.length),
      ...orderStats(agent.paid)};
  });
  const sum=key=>byStaff.reduce((n,a)=>n+a[key],0),all=key=>byStaff.flatMap(a=>a[key]);
  const buyers=new Set(all('rows').map(r=>r['买家匿名ID']).filter(known));
  const waits=all('waits'),paid=all('paid'),eligible=all('eligible'),asked=all('asked');
  const ledger=reconcileSales(data,scope,paid,eligible,all('rows'));
  const result={ledger,byStaff,pages,records:sum('records'),people:buyers.size,missing:sum('missing'),chats:all('chats'),
    paid,eligible,conversion:ratio(paid.length,eligible.length),sent:sum('sent'),first:average(waits),timed:waits.length,
    reply:ratio(sum('roundSeconds'),sum('roundCount')),fast:ratio(all('fast').length,waits.length),asked,
    ...orderStats(paid)};
  return result;
}
export function speedGroups(staff){
  const sessions=staff.flatMap(a=>a.asked);
  const eligible=new Set(staff.flatMap(a=>a.eligible).map(e=>e.chat.key)),paid=new Set(staff.flatMap(a=>a.paid).map(e=>e.chat.key));
  const bins=['≤ 30 秒','超过 30 至 60 秒','超过 1 分钟且不足 3 分钟','≥ 3 分钟','未见首回','时间缺失'].map(name=>({name,list:[],paid:[],n:0}));
  for(const e of sessions){
    const w=e.wait,b=bins[e.reply<0?4:w==null?5:w<=30?0:w<=60?1:w<180?2:3];
    b.list.push(e);
    if(eligible.has(e.chat.key))b.n++;
    if(paid.has(e.chat.key))b.paid.push(e);
  }
  return bins.filter(b=>b.list.length);
}
