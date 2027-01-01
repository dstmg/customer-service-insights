import {summarize} from './insights.js';
import {isPlatformMessage} from './core.js';

const cache=new WeakMap();
export function screening(data){
  if(cache.has(data))return cache.get(data);
  const stats=summarize(data);
  const flagged=new Set([stats.repeat,stats.miss,stats.waiting,stats.other].flatMap(rows=>rows.map(e=>e.chat)));
  const chats=data.chats.filter(c=>{
    if(!flagged.has(c)&&!c.categories.some(k=>k==='lost'||k==='after_sale'))return false;
    const has=role=>c.messages.some(m=>m.sender_role===role&&!isPlatformMessage(m)&&m.text?.trim()&&
      (role!=='buyer'||!/^(?:亲|您好|你好|在吗|谢谢|好的?|嗯|收到|辛苦了|ok)[。？!！~～\s]*$/i.test(m.text.trim())));
    return has('buyer')&&has('seller');
  });
  const result={chats,stats};cache.set(data,result);
  return result;
}
function scoped(data,chats){
  if(chats===data.chats)return screening(data).stats;
  const keys=new Set(chats.map(c=>c.key));
  return summarize({chats,batches:data.batches.map(b=>({...b,records:b.records.filter(r=>keys.has(r['聊天键']))}))});
}
const rank=(rows,unit)=>rows.slice(0,5).map((r,i)=>(i+1)+'. '+r.name+' '+r.value+unit).join('　')||'没有可统计的记录';
const by=(rows,field)=>rows.map(r=>({name:r.name,value:r[field]})).sort((a,b)=>b.value-a.value);
export const productRanks={
  lostProducts:{title:'流失商品排行',unit:'段',note:'按商品关联的流失聊天去重。同一段涉及多件商品时，各计一次。'},
  afterSales:{title:'售后商品排行',unit:'条',note:'按售后明细条数统计，包含没有实际退款的记录。'},
  refunds:{title:'退款商品排行',unit:'条',note:'只统计实际退款金额大于 0 的售后记录，按条数排名。'},
  products:{title:'商品咨询排行',unit:'条',note:'按商品咨询明细条数统计。'}
};
const types=[
  [/几点|时段|高峰|低峰|时间段|什么时候/,'接待时段',s=>{
    const slots=s.hours.filter(h=>h.value);
    if(!slots.length)return '缺少接待开始时间';
    const extreme=fn=>slots.filter(h=>h.value===fn(...slots.map(x=>x.value))).map(h=>h.name+' '+h.value+' 条').join('、');
    return '高峰 '+extreme(Math.max)+'。有记录的时段里最少的是 '+extreme(Math.min);
  }],
  [/问题|常问|问得|问的|问了什么/,'买家问题（本机识别，按聊天去重）',s=>rank(s.questions,' 段')]
];
// Restrict automatic answers to straightforward counts; free-form coaching needs context.
export function localAnswer(question,data,chats,showRank){
  const q=question.replace(/\s/g,'');
  if(!/排行|排名|最多|最少|高峰|低峰|高低峰|常问|多少|几条|人数|top\d*/i.test(q)||
     /为什么|原因|如何|建议|怎么|改进|话术|对比|比较|没答|回复率|时长|今天|昨天|上月|本月|成交|转化|金额|客服\d|应该|风险|背后|顾虑|不满|没回|未回|漏回|没买|没下单|不买|价格|时间多久|[，,；;]/.test(q)||
     data.chats.some(c=>c.staff&&q.includes(c.staff)))return '';
  if(!chats.length&&chats!==data.chats)return '所选范围没有聊天';
  const stats=scoped(data,chats);
  if(/^(?:这批|全部|一共|总共|共有|共|有|一共有)*(?:多少|几)(?:条消息|条聊天记录|段聊天|段会话)[？?。]?$/.test(q)){
    return '共 '+chats.length+' 段聊天，'+chats.reduce((sum,c)=>sum+c.messages.length,0)+' 条导出消息（含通知）';
  }
  if(/客服|接待/.test(q)&&!/商品|产品|流失|退款|问题|时段|时间|几点|什么时候|高峰|低峰|高低峰|买家问/.test(q)){
    const sent=/回复|回了|消息/.test(q);
    const people=/多少人|人数|多少位|几个人|多少个买家/.test(q);
    const rows=by(stats.team,sent?'sent':'records');
    if(!rows.length)return '缺少接待明细';
    if(people){
      const counts=stats.team.map(a=>a.name+' '+(a.missing?'有 '+a.missing+' 条缺少买家标识，仅能确认 '+a.people.size+' 人':a.people.size+' 人')+
        (sent?'，客服消息 '+a.sent+' 条':''));
      return '按客服去重的接待人数 · '+counts.join('　');
    }
    if(/最少/.test(q))rows.reverse();
    return (sent?'接待聊天中的客服消息':'客服接待明细')+' · '+rank(rows,' 条');
  }
  if(/最少/.test(q)&&!/时段|几点|时间|什么时候/.test(q))return '';
  if(/(?:流失|退款|售后)/.test(q)&&!/商品|产品/.test(q))return '';
  if(/商品|产品/.test(q)){
    const key=/退款/.test(q)?'refunds':/售后/.test(q)?'afterSales':/流失/.test(q)?'lostProducts':/咨询|问得最多|问的最多/.test(q)?'products':null;
    if(!key)return '';
    const {title,unit}=productRanks[key];
    if(showRank){showRank(key,stats);return title;}
    return title+' · '+rank(stats[key],' '+unit);
  }
  const type=types.find(([pattern])=>pattern.test(q));
  if(!type)return '';
  const [,title,answer]=type;
  return title+' · '+answer(stats);
}
export {localBrief} from './review-decisions.js';
