import {isPlatformMessage,categoryRecords,rowStaff,chatStaff,localTime,localISO,paidTime,silentOrder} from './core.js';

// Each intent is counted at most once per exported chat key.
const intents=[
  ['什么时候能收到',/到货|送到|收到|多久到|几天到|能到|可以到|哪天到|什么时候到|何时到|能送达|能赶上|几号到|到手时间/,'先确认收货地区和最晚使用时间，再核对预计送达日。'],
  ['什么时候发货',/发货|几时发|何时发|哪天发|多久发|几天发|今天发|能发吗|可以发吗|什么时候发|几号发/,'核对订单状态、仓库和截单时间，说明下一步何时能查到物流。'],
  ['用什么快递，运费多少',/快递|邮费|运费|包邮|物流|配送|自提/,'说清默认快递、能否改寄和是否需补运费。'],
  ['多少钱，有没有优惠',/价格|多少钱|便宜|折扣|优惠|券|最低价|满减|差价|贵了|能少|到手价/,'按买家要的规格和数量说明到手价，写清优惠条件。'],
  ['选哪个规格，能不能用',/尺寸|规格|型号|大小|适用|适合|合适|兼容|多大|重量|容量|区别|怎么选|通用|能用吗|可以用吗/,'先问使用场景和限制条件，再说明哪些选项适用、哪些不适用。'],
  ['有货吗，何时补货',/现货|有货|库存|缺货|补货|还有吗|上架/,'确认具体款式和数量，核实库存再说发货安排。'],
  ['怎么用，怎么安装',/怎么用|用法|如何用|使用|安装|操作|教程|用量|比例|设置|怎么做|清洗|保养/,'按买家当前步骤给下一步操作，必要时补一张示意图。'],
  ['材质、成分和质量怎么样',/材质|成分|质量|正品|检测|认证|保修|质保/,'给对应规格的参数或凭证，别用笼统的保证代替。'],
  ['生产日期或有效期限',/生产日期|生产时间|保质期|到期时间|临期|有效期/,'确认买家关心的是起始时间、有效时长还是到期日，核对后分别说明。'],
  ['退换、退款怎么办',/退款|退货|换货|售后|补发|破损|坏了|少发|漏发|退换/,'说清申请入口、需要的材料和下一次反馈时间。'],
  ['能否开票',/发票|开票|专票|普票|税点/,'区分尚未申请和已经提交，分别告知入口或进度。'],
  ['批量采购怎么订',/起订|采购|批发|拿样|样品|大批量|团购|定制/,'先核对数量、交期和是否需要样品，再确认报价。']
];
const asking=/[?？]|吗|么|呢|会不会|支不支持|是否|好不好|行不行|想知道|想了解|几[点号天时件个]|多久|多少|如何|何时|哪里|哪款|哪个|哪种|哪天|怎样|能否|可否|能不能|有没有|是不是|可不可以|为啥|请问|想问|麻烦问|来得及|多大|多长|什么/;
const skip=/^(?:https?:\/\/\S+|\[(?:图片|视频|表情|语音|链接)\])$/i;
const delivery=/到货|送到|收到|送达|[天号日]到|[天号日]能到|物流|地区|地址|邮编|哪里|时效|预计到|来得及|赶上/;
const shipped=/发货|发出|发走|安排发|发的|今天发|明天发|发件/;
// Extract terms from the buyer's words, without a product dictionary.
// Preserve model numbers, qualifiers and negations. Only collapse common question wrappers.
function questionKey(raw){
  const key=raw.normalize('NFKC').toLowerCase()
    .replace(/[\s,。!?~、，！～]/gu,'')
    .replace(/^(?:您好|你好|请问一下|请问下?|我想问一下|想问下?|我想知道|想知道|麻烦问一下|亲|这个|这款产品|这款|这件|这种|这台|它|到底)+/u,'')
    .replace(/^(?:会不会|支不支持|能不能|可不可以|是否|能否|可以|支持|会(?!员)|能(?!耗|量|源|力))+/u,'')
    .replace(/(?:吗|呢|啊|呀|吧|嘛|哇|的)+$/u,'');
  if(key.length<2||key.length>28||/^[\d.]+$|^(?:在吗|在不在|有人|客服|怎么|什么|多少|如何|知道|有吗|有没有|为什么|哪个|一下|什么时候|怎么样|怎么办|不是|是不是|这个|那款|这样|还有|有的|真的|好的|谢谢|你们|你们家|怎么回事|是的|你好|请问|明白了)$/.test(key))return '';
  return key;
}
// Only suppress exact generic questions. Keep qualifiers, e.g. a specific compatibility or material question.
const generic=/^(?:什么|什么时间|什么时候|几天|几号|哪天|多久|今天|明天|有|怎么|可以|能|想|要|需要)?(?:发货|到货|多久到|能到|收到|快递|物流|运费|包邮|退货|换货|退款|多少钱|价格|便宜|优惠|开票|发票|库存|现货|补货|有货|尺寸|型号|规格|适用|合适|安装|使用|材质|质量|保质期|生产日期|批发|定制)$/;
const filler=/亲|您好|你好|好的|好|嗯|我|这边|您|请|麻烦|先|帮您|给您|帮你|为您|稍等|等我|稍候|稍后|等一下|等下|马上|稍微|一下|一会儿?|去|再|看下?|查下?|问下?|核实下?|核对下?|确认下?|查询|回复您|哦|哈|呢|啊|呀|的|[~～，。,.！!\s]/g;
const checkLater=s=>s.length<=42&&/稍等|稍候|等一下|等下|等我|帮您查|帮你查|核实|我查|我问|核对|确认一下/.test(s)&&!s.replace(filler,'');
const cache=new WeakMap();
const frequencies=new WeakMap();
function recurringTerms(data){
  if(!frequencies.has(data)){
    const frequency=new Map();
    for(const c of data.chats){
      for(const key of inspect(c).custom.keys())frequency.set(key,(frequency.get(key)||0)+1);
    }
    frequencies.set(data,frequency);
  }
  return frequencies.get(data);
}
const time=m=>localTime(m.timestamp||m.timestamp_raw);
function inspect(c){
  if(cache.has(c))return cache.get(c);
  const topics=new Map();
  const phrases=new Map(),unclassified=[];
  let roundSeconds=0,roundCount=0;
  let first=-1,reply=-1,sent=0,buyer=0,repeat,miss,open;
  let awaiting=[],answering=[];
  let pending=-1, later, hold, lastQuestion=-1;
  const custom=new Map();
  function finish(){
    for(const q of answering)if(q.index===0 && q.hasShip && !q.hasArrival && !miss)miss=q;
    answering=[];
  }
  for(let i=0;i<c.messages.length;i++){
    const m=c.messages[i],s=m.text.trim();
    if(isPlatformMessage(m)||(!s&&!m.message_type))continue;
    if(m.sender_role==='seller'){
      sent++;
      if(pending>=0){
        const seconds=(time(m)-time(c.messages[pending]))/1000;
        if(seconds>=0){roundSeconds+=seconds;roundCount++;}
        if(reply>=0 && seconds>=0 && (!later||seconds>later.seconds))later={at:pending,reply:i,seconds,later:true};
        pending=-1;
      }
      hold=lastQuestion>=0&&checkLater(s)?{at:lastQuestion,reply:i}:null;
      if(first>=0&&reply<0)reply=i;
      if(awaiting.length){
        answering=awaiting;awaiting=[];
        for(const q of answering)q.reply=i;
      }
      for(const q of answering)if(q.index===0){
        q.hasShip ||= shipped.test(s);q.hasArrival ||= delivery.test(s);
      }
      continue;
    }
    if(m.sender_role!=='buyer')continue;
    finish();
    buyer++;
    if(pending<0)pending=i;
    if(first<0)first=i;
    if(!s || skip.test(s) || !asking.test(s))continue;
    lastQuestion=i;
    if(s.length<=70 && !/https?:|[0-9]{7}|@|地址|电话|微信|收件人|手机号/i.test(s)){
      const key=s.replace(/[\s，,。？?！!~～]/g,'');
      if(key.length>=2&&!phrases.has(key))phrases.set(key,{name:s,at:i});
    }
    let found=false;
    for(let j=0;j<intents.length;j++){
      const [name,rule,tip]=intents[j];
      if(!rule.test(s))continue;
      found=true;
      const prev=topics.get(j);
      if(prev?.reply>=0){
        prev.again??=i;
        repeat??=prev;
      }
      if(prev && prev.reply<0)continue;
      const q={index:j,name,tip,at:i,reply:-1};
      if(!prev)topics.set(j,q);
      awaiting.push(q);
    }
    const keys=[];
    if(s.length<=100&&!/https?:|\d{7}|@|地址|电话|微信|收件人|手机号/i.test(s)){
      for(const part of s.split(/[？?。！!；;\n]+/)){
        const key=questionKey(part);
        if(!key||generic.test(key))continue;
        const index='shop:'+key;
        keys.push(index);
        const prev=custom.get(index);
        if(prev?.reply>=0){
          prev.again??=i;
          repeat??=prev;
        }
        if(prev && prev.reply<0)continue;
        const q={index,name:key,at:i,reply:-1,tip:'核对买家具体条件，把适用范围、例外和已核实的答复放到相关商品页。'};
        if(!prev)custom.set(index,q);
        awaiting.push(q);
      }
    }
    if(!found){
      const entry={at:i,reply:-1,keys};
      unclassified.push(entry);
      awaiting.push(entry);
    }
  }
  finish();
  if(awaiting.length)open=awaiting[0];
  const wait=reply<0?NaN:(time(c.messages[reply])-time(c.messages[first]))/1000;
  const result={roundSeconds,roundCount,phrases,topics,custom,later,hold,unanswered:new Map(awaiting.map(q=>[q.index,q])),first,reply,sent,buyer,repeat,miss,open,unclassified,wait:wait>=0?wait:null};
  cache.set(c,result);
  return result;
}
const sorted=map=>[...map.values()].sort((a,b)=>b.value-a.value||a.name.localeCompare(b.name,'zh'));
const blank=v=>!v||v==='-'||v==='—';
function add(map,key,name,entry,tip=''){
  if(!map.has(key))map.set(key,{name,value:0,entries:[],tip});
  const row=map.get(key);
  row.value++;row.entries.push(entry);
}

export function summarize(data,staff='',focus=null){
  const questions=new Map(),raw=new Map(),lost=new Map(),products=new Map(),lostProducts=new Map(),afterSales=new Map(),refunds=new Map();
  const hours=Array.from({length:24},(_,i)=>({name:String(i).padStart(2,'0')+' 时',value:0,entries:new Set()}));
  const repeat=[],miss=[],open=[],slow=[],other=[],all=[],delayed=[],waiting=[];
  const byKey=new Map();
  // Establish recurring terms across this shop before narrowing to a staff member or subset.
  const frequency=recurringTerms(data);
  const topicsOf=s=>[...s.topics.values(),...[...s.custom.values()].filter(q=>frequency.get(q.index)>=2)];
  const visible=focus?new Set(focus):null;
  // The sale export may use an account label instead of the reception nickname.
  // A chat key encodes shop, account, buyer and day. Never join by masked nickname.
  const staffName=r=>rowStaff(data,r);
  const agents=new Map(), receptionByKey=new Map(),payments=new Map();
  const sale=data.batches.find(b=>b.manifest.page_key==='transaction');
  const days=sale?.coverageDays ? new Set(sale.coverageDays) : null;
  function covered(day){
    if(!sale||!day||!paymentSchema)return false;
    if(days)return days.has(day);
    const m=sale.manifest;
    return m.complete===true && day>=(m.query_start_date||data.start) && day<=(m.query_end_date||data.end);
  }
  const paymentSchema=!sale?.records.length||sale.records.some(r=>Object.hasOwn(r,'付款时间')&&Object.hasOwn(r,'聊天键'));
  for(const row of sale?.records||[]){
    const key=row['聊天键'],paid=paidTime(row);
    const payDay=localISO(paid).slice(0,10);
    if(blank(key)||!Number.isFinite(paid)||silentOrder(row)||payDay<data.start||payDay>data.end)continue;
    if(!payments.has(key))payments.set(key,[]);
    payments.get(key).push({paid,row});
  }
  for(const row of categoryRecords(data,'reception')){
    const k=row['聊天键'];
    if(blank(k))continue;
    if(!receptionByKey.has(k))receptionByKey.set(k,row);
    else if(staffName(receptionByKey.get(k)||{})!==staffName(row))receptionByKey.set(k,null);
  }
  const reception=categoryRecords(data,'reception',staff);
  for(const row of reception){
    const name=staffName(row);
    if(!agents.has(name))agents.set(name,{name,people:new Set(),loadByHour:Array(24).fill(0),roundCount:0,roundSeconds:0,eligible:[],paid:[],unmatched:[],asked:[],noReply:[],fast:[],missing:0,records:0,chats:[],buyer:0,sent:0,waits:[],slow:[],open:[],later:[],delayed:[],waiting:[],repeat:[]});
    const a=agents.get(name);
    a.records++;
    if(blank(row['买家匿名ID']))a.missing++;else a.people.add(row['买家匿名ID']);
    const h=/T(\d\d):/.exec(localISO(localTime(row['开始时间'])));
    if(h){
      const slot=hours[Number(h[1])];slot.value++;a.loadByHour[Number(h[1])]++;
      if(row['聊天键'])slot.entries.add(row['聊天键']);
    }
  }
  for(const c of data.chats){
    const rec=receptionByKey.get(c.key);
    const owner=rec?staffName(rec):chatStaff(data,c);
    if(staff&&owner!==staff)continue;
    const s=inspect(c);
    if(!c.messages.length)continue;
    const base={chat:c,at:s.first,reply:s.reply,owner,wait:s.wait};
    const topics=topicsOf(s);
    byKey.set(c.key,base);
    if(!visible||visible.has(c)){
      all.push(base);
      if(s.later?.seconds>=180)delayed.push({...base,...s.later});
      if(s.hold)waiting.push({...base,...s.hold});
      if(s.miss)miss.push({...base,...s.miss});
      if(s.open)open.push({...base,...s.open});
      if(s.repeat)repeat.push({...base,...s.repeat});
      if(s.wait>=180)slow.push({...base,seconds:s.wait});
      for(const q of topics){
        const e={...base,...q};
        add(questions,q.index,q.name,e,q.tip);
      }
      if(s.unclassified.length){
        const covered=new Set(topics.map(q=>q.index));
        const unknown=s.unclassified.find(q=>!q.keys.some(k=>covered.has(k)));
        if(unknown)other.push({...base,...unknown});
      }
      for(const [key,phrase] of s.phrases)add(raw,key,phrase.name,{chat:c,at:phrase.at});
    }
    if(c.categories.includes('lost'))for(const q of topics)add(lost,q.index,q.name,{...base,...q},q.tip);
    const a=rec===null?null:agents.get(owner);
    if(a&&c.categories.includes('reception')){
      base.topics=topics;
      base.sent=s.sent;
      a.roundCount+=s.roundCount;a.roundSeconds+=s.roundSeconds;
      if(s.first>=0){
        a.asked.push(base);
        if(s.reply<0)a.noReply.push(base);
        if(s.wait!==null&&s.wait<=30)a.fast.push({...base,seconds:s.wait});
        const start=time(c.messages[s.first]);
        const day=Number.isFinite(start)?new Date(start+28800000).toISOString().slice(0,10):'';
        if(rec&&covered(day)){
          a.eligible.push(base);
          const matches=payments.get(c.key)?.filter(({paid,row})=>paid>=start &&
            ['客服账号ID','买家匿名ID'].every(k=>blank(rec[k])||blank(row[k])||rec[k]===row[k]));
          if(matches?.length)base.orders=matches.map(m=>m.row);
          (base.orders?a.paid:a.unmatched).push(base);
        }
      }
      a.chats.push(base);a.buyer+=s.buyer;a.sent+=s.sent;
      if(s.wait!==null)a.waits.push(s.wait);
      if(s.wait>=180)a.slow.push({...base,seconds:s.wait});
      if(s.later)a.later.push({...base,...s.later});
      if(s.later?.seconds>=180)a.delayed.push({...base,...s.later});
      if(s.hold)a.waiting.push({...base,...s.hold});
      if(s.repeat)a.repeat.push({...base,...s.repeat});
      if(s.open)a.open.push({...base,...s.open});
    }
  }

  const lossKeys=new Set(categoryRecords(data,'lost',staff).map(r=>r['聊天键']).filter(Boolean));
  const linked=new Set(),assignments=new Map();
  const allProductRows=categoryRecords(data,'product');
  const itemKey=r=>!blank(r['商品ID'])?'id:'+r['商品ID']:!blank(r['商品标题'])?'name:'+r['商品标题']:null;
  for(const row of allProductRows){
    const key=row['聊天键'],sku=itemKey(row);
    if(!key)continue;
    if(!assignments.has(key))assignments.set(key,sku);
    else if(assignments.get(key)!==sku)assignments.set(key,null);
  }
  function product(map,r,unique){
    const id=r['商品ID'],title=r['商品标题'];
    if(blank(id)&&blank(title))return;
    const key=itemKey(r);
    if(!map.has(key))map.set(key,{name:blank(title)?'商品 '+id:title,id:blank(id)?'':id,value:0,keys:new Set(),entries:[]});
    const p=map.get(key),k=r['聊天键'];
    if(unique&&p.keys.has(k))return;
    p.value++;
    if(k&&!p.keys.has(k)){
      p.keys.add(k);
      if(byKey.has(k))p.entries.push(byKey.get(k));
    }
    return true;
  }
  for(const r of categoryRecords(data,'product',staff)){
    product(products,r,false);
    const k=r['聊天键'];
    if(lossKeys.has(k)&&product(lostProducts,r,true))linked.add(k);
  }
  const unknownLoss=lossKeys.size-linked.size;
  // Only single-item consultation threads are eligible for specific product suggestions.
  const opportunities=[];
  for(const [key,p] of products){
    const single=p.entries.filter(e=>assignments.get(e.chat.key)===key);
    if(single.length<2)continue;
    const issues=new Map();
    for(const base of single){
      const s=inspect(base.chat);
      for(const q of topicsOf(s))add(issues,q.index,q.name,{...base,...q},q.tip);
    }
    for(const r of sorted(issues)){
      if(r.value<2)break;
      const lost=r.entries.filter(e=>lossKeys.has(e.chat.key));
      const followup=r.entries.filter(e=>e.again!=null||inspect(e.chat).unanswered.has(e.index));
      opportunities.push({product:p.name,id:p.id,total:single.length,...r,lost,followup});
    }
  }
  opportunities.sort((a,b)=>b.value-a.value||b.followup.length-a.followup.length||b.lost.length-a.lost.length);
  for(const row of questions.values()){
    row.repeated=row.entries.filter(e=>e.again!=null);
    row.unanswered=row.entries.flatMap(e=>{const q=inspect(e.chat).unanswered.get(e.index);return q?[{chat:e.chat,...q}]:[];});
  }
  for(const r of categoryRecords(data,'after_sale',staff)){
    product(afterSales,r,false);
    if(Number(String(r['实际退款金额']||'').replace(/[,，￥¥]/g,''))>0)product(refunds,r,false);
  }
  for(const slot of hours)slot.entries=[...slot.entries].map(k=>byKey.get(k)).filter(Boolean);
  const team=[...agents.values()].sort((a,b)=>b.records-a.records);
  for(const a of team){
    const n=a.waits.sort((x,y)=>x-y).length;
    a.meanFirst=n?a.waits.reduce((x,y)=>x+y,0)/n:null;
    a.meanReply=a.roundCount?a.roundSeconds/a.roundCount:null;
    a.conversion=a.eligible.length?a.paid.length/a.eligible.length:null;
    a.p90=n?a.waits[Math.ceil(.9*n)-1]:null;
    a.median=n?(a.waits[(n-1)>>1]+a.waits[n>>1])/2:null;
  }
  delayed.sort((a,b)=>b.seconds-a.seconds);
  return {all,repeat,miss,open,slow,other,delayed,waiting,opportunities,questions:sorted(questions),raw:sorted(raw).filter(r=>r.value>=2),
    lost:sorted(lost),products:sorted(products),lostProducts:sorted(lostProducts),afterSales:sorted(afterSales),refunds:sorted(refunds),
    unknownLoss,lossKeys:lossKeys.size,team,hours,receptions:reception.length};
}
