import {checkZipSize} from './zip.js';
import {inboxList,inboxRemove} from './inbox.js';
import {saveSnapshot,listSnapshots,getSnapshot,hasSnapshot,listMetadata,archiveId,expandArchive} from './history-store.js';
import {datasetFingerprint} from './local-ai.js';
import {PAGES,TOPICS,categoryRecords,dailyCounts} from './core.js';
const $=id=>document.getElementById(id),fmt=n=>Number(n).toLocaleString('zh-CN');
const state={data:null,metric:'reception',staff:'',search:'',category:'',topic:'',page:0,selected:new Set(),line:false,values:true,reports:[],busy:false,localJobs:[],pendingLocal:null};
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
let dbPromise,workspaceRevision=0;
const searchIndex=new WeakMap();
function searchText(chat){if(!searchIndex.has(chat))searchIndex.set(chat,chat.messages.map(m=>m.text).join('\n').toLowerCase());return searchIndex.get(chat);}
function importInWorker(buffer){return new Promise((resolve,reject)=>{
  const worker=new Worker(new URL('./import-worker.js',import.meta.url),{type:'module'});
  worker.onmessage=({data})=>{if(data.stage){status(data.stage);return;}if(data.progress){const {done,total,bytes,size}=data.progress;status('正在校验 '+done+'/'+total+' 个文件 · '+Math.ceil(bytes/1048576)+' / '+Math.ceil(size/1048576)+' MiB');return;}worker.terminate();data.error?reject(Error(data.error)):resolve(data.data);};
  worker.onerror=()=>{worker.terminate();reject(Error('本地解析进程异常，请重新导入'));};
  worker.postMessage(buffer,buffer instanceof ArrayBuffer?[buffer]:[]);
});}

function openDb(){return dbPromise??=new Promise((resolve,reject)=>{const req=indexedDB.open('journey-customer-insights',1);req.onupgradeneeded=()=>req.result.createObjectStore('local');req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);});}
async function store(key,value){
  const snapshotId=archiveId(value?.data);
  if(snapshotId)value={...value,data:null,snapshotId};
  const db=await openDb();
  return new Promise((resolve,reject)=>{
    const tx=db.transaction('local','readwrite'),objects=tx.objectStore('local');let failure,nextRevision=workspaceRevision;
    const current=objects.get(key);
    current.onsuccess=()=>{
      const revision=current.result?.revision||0;
      if(key==='workspace'&&revision!==workspaceRevision){failure=Error('另一个工作台窗口已更新数据，已阻止覆盖。请刷新本页后重试；未保存的分析可先导出。');tx.abort();return;}
      nextRevision=revision+1;
      objects.put(value===undefined?{revision:nextRevision,data:null,reports:[],localJobs:[]}:{...value,revision:nextRevision},key);
    };
    tx.oncomplete=()=>{if(key==='workspace')workspaceRevision=nextRevision;resolve();};
    tx.onerror=()=>reject(failure||tx.error);tx.onabort=()=>reject(failure||tx.error||Error('本地保存失败'));
  });
}
async function read(key){const db=await openDb();return new Promise((resolve,reject)=>{const r=db.transaction('local').objectStore('local').get(key);r.onsuccess=()=>{if(key==='workspace')workspaceRevision=r.result?.revision||0;resolve(r.result);};r.onerror=()=>reject(r.error);});}
function status(message,error=false){$('status').hidden=!message;$('status').textContent=message;$('status').classList.toggle('error',error);}
function busy(value){
  state.busy=value;
  for(const id of ['import-button','empty-import','zip-input','clear-data','staff','search','search-go','reset-filter','all-categories','select-page','chat-page-size','clear-selection','local-ai-open','local-scope','receive-collection','history-open','history-merge','history-range','history-select','history-start','history-end'])$(id).disabled=value;
  $('local-task-download').disabled=value||!state.pendingLocal;
  $('local-ai-open').disabled=value||!state.data;
  $('local-ai-open').title=state.data?'导出选中或筛选后的聊天':'请先采集或导入 ZIP';
}

function table(headers,rows){return `<div class="table-wrap"><table><thead><tr>${headers.map(h=>`<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>${rows.length?rows.map(r=>`<tr>${r.map(v=>`<td>${v}</td>`).join('')}</tr>`).join(''):`<tr><td colspan="${headers.length}" class="muted">暂无对应数据</td></tr>`}</tbody></table></div>`;}
function switchTab(tab){for(const b of $('tabs').querySelectorAll('button')){b.classList.toggle('active',b.dataset.tab===tab);b.setAttribute('aria-current',b.dataset.tab===tab?'page':'false');}for(const p of document.querySelectorAll('.tab-panel'))p.hidden=p.id!==tab;}
function analysisScopeLabel(){return [state.category?PAGES[state.category]+'类':'全部类别',state.staff&&'客服：'+state.staff,state.topic&&'主题：'+state.topic,state.search&&'搜索：'+state.search].filter(Boolean).join(' / ');}
function filterChats(){return state.data.chats.filter(c=>(!state.staff||c.staff===state.staff)&&(!state.category||c.categories.includes(state.category))&&(!state.topic||c.topics.includes(state.topic))&&(!state.search||searchText(c).includes(state.search.toLowerCase())));}
function renderChart(){
  if(!state.data.batches.some(b=>b.manifest.page_key===state.metric)){$('chart').innerHTML='<div class="empty"><p>未导入此类明细，无法展示趋势。</p></div>';$('chart-caption').textContent=PAGES[state.metric]+'明细 · 数据未提供';$('daily-table').innerHTML='未导入此类数据';return;}
  const values=dailyCounts(state.data,state.metric,state.staff),max=Math.max(1,...values.map(v=>v.value)),w=1400,h=360,left=38,right=38,top=48,bottom=48,pw=w-left-right,ph=h-top-bottom,step=pw/values.length,width=Math.min(27,step*.65),y=v=>top+ph*(1-v/max),x=i=>left+step*(i+.5);
  let svg=`<svg viewBox="0 0 ${w} ${h}" role="img" aria-label="${PAGES[state.metric]}明细每日记录数"><defs><linearGradient id="bars" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#518df7"/><stop offset="100%" stop-color="#3f6ff4"/></linearGradient></defs>`;
  for(let i=0;i<=4;i++){const yy=top+ph*i/4;svg+=`<line x1="${left}" x2="${w-right}" y1="${yy}" y2="${yy}" stroke="#e4ebf8" stroke-dasharray="5 6"/><text class="axis" x="${w-right+7}" y="${yy+4}">${Math.round(max*(1-i/4))}</text>`;}
  if(state.line&&!values.some(v=>v.value===null)){svg+=`<polyline fill="none" stroke="#4b77f7" stroke-width="3" points="${values.filter(v=>v.value!==null).map(v=>x(values.indexOf(v))+','+y(v.value)).join(' ')}"/>`;}
  for(let i=0;i<values.length;i++){const d=values[i],xx=x(i),yy=y(d.value);if(d.value===null)continue;svg+=state.line?`<circle cx="${xx}" cy="${yy}" r="4" fill="#4b77f7"><title>${d.date}：${d.value} 条</title></circle>`:`<rect x="${xx-width/2}" y="${yy}" width="${width}" height="${top+ph-yy}" rx="5" fill="url(#bars)"><title>${d.date}：${d.value} 条</title></rect>`;
    if(state.values&&(values.length<=35||i%Math.ceil(values.length/30)===0))svg+=`<text class="value" x="${xx}" y="${yy-11}" text-anchor="middle">${d.value}</text>`;
    if(i%Math.max(1,Math.ceil(values.length/7))===0||i===values.length-1)svg+=`<text class="axis" x="${xx}" y="${h-12}" text-anchor="middle">${d.date.slice(5)}</text>`;}
  $('chart').innerHTML=svg+'</svg>';
  const total=categoryRecords(state.data,state.metric,state.staff).length,plotted=values.reduce((s,d)=>s+d.value,0);
  $('chart-caption').textContent=`${PAGES[state.metric]}明细 · 每日记录数${total!==plotted?` · ${total-plotted} 条缺日期或超出范围，未画入趋势`:''}`;
  $('daily-table').innerHTML=table(['日期','记录数'],values.map(v=>[esc(v.date),v.value===null?'— 未覆盖':fmt(v.value)]));
}
function bars(target,chats){const counts=TOPICS.map(([name])=>({name,value:chats.filter(c=>c.topics.includes(name)).length})),max=Math.max(1,...counts.map(c=>c.value));$(target).innerHTML=counts.map(c=>`<button class="bar-row" data-topic="${esc(c.name)}"><span class="name">${esc(c.name)}</span><span class="bar-track"><span class="bar-fill" style="display:block;width:${c.value/max*100}%"></span></span><strong>${fmt(c.value)}</strong></button>`).join('');}
function renderData(){
  const d=state.data;if(!d)return;$('empty').hidden=true;$('workspace').hidden=false;$('subtitle').textContent=`店铺 ${d.shop} · ${d.start} 至 ${d.end} · 本机数据`;$('period').textContent=`${d.start} ～ ${d.end}`;$('scope-label').textContent=state.staff?`客服：${state.staff}`:'全部客服 · 按明细记录计数';
  const icons=['▤','⇄','↗','☆','◇','↶'];$('metrics').innerHTML=Object.entries(PAGES).map(([key,label],i)=>{const b=d.batches.find(b=>b.manifest.page_key===key),count=categoryRecords(d,key,state.staff).length;return `<button class="metric ${state.metric===key?'active':''}" data-metric="${key}" aria-pressed="${state.metric===key}"><span class="metric-label"><span class="metric-icon">${icons[i]}</span>${label}${key==='product'?'咨询':'记录'}</span><strong>${b?fmt(count):'—'}</strong><small>${b?'明细记录，不等于独立买家':'未导入此类数据'}</small></button>`;}).join('');
  renderChart();const chats=d.chats.filter(c=>!state.staff||c.staff===state.staff);bars('topic-bars',chats);bars('needs-topics',chats);
  const missing=d.batches.reduce((n,b)=>n+b.records.filter(r=>r['采集状态']==='no_chat_key').length,0),allMessages=d.messageCount??d.chats.reduce((sum,c)=>sum+c.messages.length,0);
  $('attention').innerHTML=`<div class="attention-item"><div><strong>${fmt(chats.filter(c=>c.messages.length).length)} 段含消息聊天</strong><p>全部数据去重后 ${fmt(allMessages)} 条消息；筛选影响聊天列表</p></div><button data-goto="evidence">查看聊天</button></div><div class="attention-item"><div><strong>${fmt(missing)} 条明细缺聊天关联字段</strong><p>不直接算作采集失败，也不能分析其对话</p></div><button data-goto="data">核对覆盖</button></div><div class="attention-item"><div><strong>从具体聊天生成经营建议</strong><p>选择会话或当前筛选，导出给本机 AI</p></div><button data-goto="analysis-export">导出分析包</button></div>`;
  $('outcome-summary').innerHTML=['transaction','lost'].map(p=>{const rows=categoryRecords(d,p,state.staff),keys=new Set(rows.map(r=>r['聊天键']).filter(Boolean));return `<p><strong>${PAGES[p]}明细 ${fmt(rows.length)} 条</strong> · ${fmt(keys.size)} 个聊天键；${fmt(rows.filter(r=>r['采集状态']==='silent_no_chat').length)} 条静默下单，${fmt(rows.filter(r=>r['采集状态']==='no_chat_key').length)} 条缺关联字段。</p>`;}).join('')+'<p>不能用成交记录数 ÷ 接待记录数计算咨询转化率；记录粒度不同，且存在无聊天交易。</p>';
  const staffNames=[...new Set(categoryRecords(d,'reception').map(r=>r['客服显示名']||r['客服账号']||'未标明'))];$('staff-table').innerHTML=table(['客服','接待明细','含消息聊天键','消息条数'],staffNames.map(name=>{const cs=d.chats.filter(c=>c.staff===name&&c.categories.includes('reception'));return [esc(name),fmt(categoryRecords(d,'reception',name).length),fmt(cs.filter(c=>c.messages.length).length),fmt(cs.reduce((n,c)=>n+c.messages.length,0))];}));
  const products=new Map();for(const r of categoryRecords(d,'product',state.staff)){const id=r['商品ID']||'未标明',item=products.get(id)||{name:r['商品标题']||'未提供标题',count:0,chats:new Set()};item.count++;if(r['聊天键'])item.chats.add(r['聊天键']);products.set(id,item);} $('product-table').innerHTML=table(['商品','咨询明细','聊天键'],[...products].sort((a,b)=>b[1].count-a[1].count).map(([id,p])=>[`${esc(p.name)}<span class="minor">${esc(id)}</span>`,fmt(p.count),fmt(p.chats.size)]));
  const reasons=new Map();for(const r of categoryRecords(d,'after_sale',state.staff)){const reason=r['一级原因']||'原因未提供';reasons.set(reason,(reasons.get(reason)||0)+1);} $('refund-table').innerHTML=table(['平台一级原因','明细条数'],[...reasons].sort((a,b)=>b[1]-a[1]).map(([reason,count])=>[esc(reason),fmt(count)]));
  $('coverage-table').innerHTML=table(['类别','明细记录','含消息聊天键','静默记录','缺关联字段','空聊天键','清单状态'],Object.entries(PAGES).map(([key,label])=>{const b=d.batches.find(b=>b.manifest.page_key===key);if(!b)return [label,'—','—','—','—','—','未导入'];const cs=d.chats.filter(c=>c.categories.includes(key));return [label,fmt(b.records.length),fmt(cs.filter(c=>c.messages.length).length),fmt(b.records.filter(r=>r['采集状态']==='silent_no_chat').length),fmt(b.records.filter(r=>r['采集状态']==='no_chat_key').length),fmt(cs.filter(c=>!c.messages.length).length),b.manifest.complete?'导出完成':'不完整'];}));
  renderMonthlyHistory();renderChats();refreshHistory().catch(e=>status('历史目录读取失败：'+e.message,true));
}
function chatPageSize(){return Number($('chat-page-size').value);}
function currentChatPage(chats){const size=chatPageSize();return chats.slice(state.page*size,(state.page+1)*size);}
function renderChats(){if(!state.data)return;$('analysis-category').textContent='分析范围：'+analysisScopeLabel();$('all-categories').classList.toggle('selected',!state.category);const chats=filterChats(),pages=Math.max(1,Math.ceil(chats.length/chatPageSize()));state.page=Math.min(state.page,pages-1);const page=currentChatPage(chats);$('chat-count').textContent=`${fmt(chats.length)} 段 · 含空聊天`;$('filter-name').textContent=[state.topic,state.category&&PAGES[state.category],state.search&&`搜索：${state.search}`].filter(Boolean).join(' / ');
  $('chat-table').innerHTML=table(['选择','日期 / 客服','关联类别','买家首句 / 消息数','操作'],page.map(c=>[`<input type="checkbox" aria-label="选择 ${c.id}" data-select="${c.id}" ${state.selected.has(c.id)?'checked':''} ${!c.messages.length||state.busy?'disabled':''}>`,`${esc(c.date||'日期未知')}<span class="minor">${esc(c.staff)} · ${c.id}</span>`,c.categories.map(p=>`<span class="tag">${PAGES[p]}</span>`).join(''),`<span class="preview">${esc(c.preview.slice(0,100))}</span><span class="minor">${fmt(c.messages.length)} 条消息</span>`,`<button class="link" data-chat="${c.id}">查看聊天</button>`]));
  $('page-label').textContent=`${state.page+1} / ${pages}`;$('prev').disabled=state.page===0;$('next').disabled=state.page>=pages-1;
  const eligible=page.filter(chat=>chat.messages.length);
  const selectedHere=eligible.filter(chat=>state.selected.has(chat.id)).length;
  const selectedInScope=chats.filter(chat=>state.selected.has(chat.id)).length;
  $('selection-count').textContent='已选 '+fmt(selectedInScope)+' 段'+(selectedInScope!==state.selected.size?'（当前筛选外另选 '+fmt(state.selected.size-selectedInScope)+' 段）':'');
  $('select-page').checked=eligible.length>0&&selectedHere===eligible.length;
  $('select-page').indeterminate=selectedHere>0&&selectedHere<eligible.length;
  $('select-page').disabled=state.busy||!eligible.length;
}
function showChat(id,index){const c=state.data.chats.find(c=>c.id===id);if(!c)return;$('chat-title').textContent=`${id} · ${c.categories.map(p=>PAGES[p]).join(' / ')}`;$('chat-meta').textContent=`${c.date} · ${c.staff} · ${c.messages.length} 条消息`;$('chat-messages').innerHTML=c.messages.length?c.messages.map((m,i)=>`<div class="message ${m.sender_role==='seller'?'seller':''} ${i===index?'highlight':''}" id="message-${i}"><div class="meta">${m.sender_role==='buyer'?'买家':m.sender_role==='seller'?'客服':'身份未确定'} · ${esc(m.timestamp||m.timestamp_raw||'时间未提供')} · M${String(i+1).padStart(3,'0')}</div><div class="text">${esc(m.text||`[${m.message_type||'非文本消息'}]`)}</div></div>`).join(''):'<p class="muted">平台返回空聊天，暂无消息可分析。</p>';if(!$('chat-dialog').open)$('chat-dialog').showModal();if(index!==undefined)setTimeout(()=>$('message-'+index)?.scrollIntoView({block:'center'}),0);}
async function importFile(file){
  if(!file||state.busy)return;
  busy(true);
  status('正在本机读取与校验数据包…');
  try{
    checkZipSize(file.size);
    const result=await importInWorker(file);
    const {packed,id}=result;
    if(await hasSnapshot(id)){
      status('这份数据已经导入，当前视图保留。可在历史批次中打开。');
      await refreshHistory();
      return 'duplicate';
    }
    status('文件校验通过，正在保存到本机…');
    await saveSnapshot({data:state.data,reports:state.reports,localJobs:state.localJobs,revision:workspaceRevision});
    const data=packed?await expandArchive(packed,id):result.data;
    const workspace={data,reports:[],localJobs:[]};
    await saveSnapshot(workspace,id,packed);
    await store('workspace',workspace);
    state.data=data;state.localJobs=[];state.pendingLocal=null;
    if(!data.batches.some(b=>b.manifest.page_key===state.metric))state.metric=data.batches[0].manifest.page_key;
    state.reports=[];state.selected.clear();state.staff='';state.search='';state.category='';state.topic='';state.page=0;
    $('search').value='';populateStaff();renderData();switchTab('overview');
    status(`已导入 ${data.batches.length} 类明细，${fmt(data.chats.filter(c=>c.messages.length).length)} 段含消息聊天。${data.warnings.length?data.warnings.join('；'):'文件校验通过；未进行平台在线对账。'}`,data.warnings.length>0);
    return true;
  }catch(e){
    const message=e.name==='QuotaExceededError'?'本机空间不足，请保留 ZIP，腾出空间后重试':e.message;
    status('导入失败：'+message+'。原有数据未替换。',true);
    return false;
  }finally{busy(false);$('zip-input').value='';renderChats();}
}
function populateStaff(){const names=[...new Set(state.data.chats.map(c=>c.staff))].sort();$('staff').innerHTML='<option value="">全部客服</option>'+names.map(s=>`<option>${esc(s)}</option>`).join('');}
$('tabs').onclick=e=>{const b=e.target.closest('[data-tab]');if(b)switchTab(b.dataset.tab);};
for(const id of ['import-button','empty-import'])$(id).onclick=()=>$('zip-input').click();$('zip-input').onchange=async e=>{const files=[...e.target.files];let failed=0;for(const file of files){const result=await importFile(file);if(result===false)failed++;}if(files.length>1)status(`已处理 ${files.length} 个数据包，失败 ${failed} 个。历史批次已保存，可合并本店历史。`,failed>0);};
$('staff').onchange=e=>{state.staff=e.target.value;state.page=0;renderData();};
function search(){state.search=$('search').value.trim();state.page=0;renderChats();} $('search-go').onclick=search;$('search').onkeydown=e=>{if(e.key==='Enter')search();};
document.addEventListener('click',e=>{const metric=e.target.closest('[data-metric]');if(metric){if(state.busy)return;state.metric=metric.dataset.metric;state.category=metric.dataset.metric;state.selected.clear();state.page=0;renderChats();for(const b of $('metrics').querySelectorAll('[data-metric]')){const active=b===metric;b.classList.toggle('active',active);b.setAttribute('aria-pressed',active);}renderChart();}const chat=e.target.closest('[data-chat]');if(chat)showChat(chat.dataset.chat,chat.dataset.index===undefined?undefined:Number(chat.dataset.index));const topic=e.target.closest('[data-topic]');if(topic){state.topic=topic.dataset.topic;state.page=0;renderChats();$('chat-table').scrollIntoView({behavior:'smooth',block:'start'});}const filter=e.target.closest('[data-filter]');if(filter){if(state.busy)return;state.selected.clear();state.category=filter.dataset.filter;state.page=0;renderChats();}const close=e.target.closest('[data-close]');if(close)$(close.dataset.close).close();const go=e.target.closest('[data-goto]');if(go){if(go.dataset.goto==='evidence')$('chat-table').scrollIntoView({behavior:'smooth'});else if(go.dataset.goto==='analysis-export')openLocalAI();else switchTab(go.dataset.goto);}});
$('chat-table').onchange=event=>{
  const id=event.target.dataset.select;
  if(!id||state.busy)return;
  if(event.target.checked)state.selected.add(id);
  else state.selected.delete(id);
  renderChats();
};
$('select-page').onchange=event=>{
  if(state.busy||!state.data)return;
  for(const chat of currentChatPage(filterChats())){
    if(!chat.messages.length)continue;
    if(event.target.checked)state.selected.add(chat.id);
    else state.selected.delete(chat.id);
  }
  renderChats();
};
$('chat-page-size').onchange=()=>{state.page=0;renderChats();};
$('all-categories').onclick=()=>{if(state.busy)return;state.category='';state.selected.clear();state.page=0;renderChats();};
$('clear-selection').onclick=()=>{state.selected.clear();renderChats();};$('reset-filter').onclick=()=>{state.category='';state.topic='';state.search='';state.staff='';state.page=0;$('search').value='';$('staff').value='';renderData();};$('prev').onclick=()=>{state.page--;renderChats();};$('next').onclick=()=>{state.page++;renderChats();};
$('chart-mode').onclick=()=>{state.line=!state.line;$('chart-mode').textContent=state.line?'▥ 柱状趋势':'⌁ 折线趋势';renderChart();};$('chart-values').onclick=()=>{state.values=!state.values;$('chart-values').classList.toggle('selected',state.values);$('chart-values').setAttribute('aria-pressed',state.values);renderChart();};

$('clear-data').onclick=async()=>{if(state.busy||!confirm('清除当前工作区数据、报告与任务？历史批次和原 ZIP 保留。'))return;busy(true);try{await store('workspace',undefined);state.data=null;state.reports=[];state.localJobs=[];state.pendingLocal=null;state.selected.clear();$('empty').hidden=false;$('workspace').hidden=true;$('period').textContent='尚未导入数据';$('subtitle').textContent='从真实聊天出发，找到值得改进的经营问题';$('staff').innerHTML='<option value="">全部客服</option>';status('当前工作区已清除，历史批次保留。');}catch(e){status('清除失败：'+e.message,true);}finally{busy(false);}};
let localPreviewGeneration=0;
function renderLocalPreview(){
  if(!$('local-preview-details').open||!state.pendingLocal)return;
  const {packet}=state.pendingLocal;
  const batch=packet.batches.find(item=>item.batch_id===$('local-preview-batch').value);
  const text=JSON.stringify(batch,null,2);
  const limit=12000;
  $('local-preview').textContent=text.length>limit?text.slice(0,limit)+'\n… 本批预览仅显示前 12,000 字符，导出保留整批。':text;
}
$('local-preview-details').ontoggle=renderLocalPreview;
$('local-preview-batch').onchange=renderLocalPreview;
async function prepareLocalTask(){
  $('local-export-status').hidden=true;
  const generation=++localPreviewGeneration;state.pendingLocal=null;$('local-task-download').disabled=true;$('local-preview').textContent='正在本机整理脱敏文本与关联字段…';
  try{const chats=($('local-scope').value==='selected'?filterChats().filter(c=>state.selected.has(c.id)):filterChats()).filter(c=>c.messages.length);const result=await importInWorker({localTask:{data:state.data,chats}});result.receipt.analysisFocus=analysisScopeLabel();const focus=state.category?PAGES[state.category]+'类':'全部类别';result.receipt.categoryFocus=focus;result.packet.analysis_focus=focus;for(const b of result.receipt.batches)b.input.analysis_focus=focus;if(generation!==localPreviewGeneration)return;state.pendingLocal=result;$('local-preview-batch').replaceChildren(...result.packet.batches.map(batch=>new Option(batch.batch_id,batch.batch_id)));renderLocalPreview();$('local-scope-info').textContent=`分析范围：${analysisScopeLabel()}。${chats.length} 段聊天 / 全包 ${result.packet.coverage.total_with_messages} 段含消息聊天；分为 ${result.receipt.batches.length} 批，每批最多5段。${result.receipt.truncated} 段有截取，省略 ${result.receipt.omitted} 条规则识别的平台通知。`;$('local-task-download').disabled=false;}catch(error){if(generation!==localPreviewGeneration)return;$('local-scope-info').textContent=error.message;$('local-preview').textContent='请调整分析范围后重试。';}
}
$('local-ai-dialog').addEventListener('close',()=>{localPreviewGeneration++;state.pendingLocal=null;});
$('show-guide').onclick=()=>$('quick-guide').showModal();
globalThis.YzAuthor?.mount($('author'),{
  name:'客服洞察',
  story:[
    '买家问了好几次，客服到底有没有答到点上？只看接待量和成交数，很难说清楚。',
    '我把六类绩效明细和聊天放到了一起。看到一款商品咨询多、流失也多，就能回头翻翻买家怎么问、客服怎么答，再决定要改详情页，还是把回复说得更明白。'
  ]
});
function openLocalAI(){if(state.busy)return;if(!state.data)return status('请先导入数据包',true);$('local-scope').value=filterChats().some(chat=>state.selected.has(chat.id))?'selected':'filtered';$('local-ai-dialog').showModal();prepareLocalTask();}
function localInstructions(){return '请用聊天记录分析 Skill 阅读附件，直接生成经营报告。先给最值得处理的 3–5 项，再给分类发现、回复建议和证据编号。标明已分析与未分析会话数，只引用真实原句。';}
function downloadJson(name,value){const url=URL.createObjectURL(new Blob([JSON.stringify(value,null,2)],{type:'application/json;charset=utf-8'})),a=document.createElement('a');a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
$('local-ai-open').onclick=openLocalAI;$('local-scope').onchange=prepareLocalTask;
$('local-task-download').onclick=async()=>{
  const pending=state.pendingLocal;
  if(!pending||state.busy||!$('local-ai-dialog').open)return;
  const name=`客服分析任务_${state.data.start}_${pending.receipt.task_id.slice(0,8)}.json`;
  const prompt='请读取随消息附上的文件《'+name+'》。'+localInstructions(pending.receipt.task_id);
  // Start clipboard access during the click, before waiting for local storage.
  const feedback=$('local-export-status');
  const showFeedback=(message,tone)=>{
    feedback.textContent=message;
    feedback.dataset.tone=tone;
    feedback.hidden=false;
  };
  showFeedback('正在准备下载并复制提示词…','pending');
  let copied;
  try{copied=navigator.clipboard.writeText(prompt).then(()=>true,()=>false);}
  catch{copied=Promise.resolve(false);}
  busy(true);
  try{
    downloadJson(name,pending.packet);
    state.pendingLocal=null;
    
    
    const didCopy=await copied;
    const message=didCopy
      ? '✓ 提示词已复制，任务 JSON 已开始下载。粘贴提示词后，附上下载的文件。'
      : '任务 JSON 已开始下载，提示词未能复制。可打开文件使用内附的任务说明。';
    showFeedback(message,didCopy?'success':'warning');
    status(message,!didCopy);
  }catch(error){showFeedback('任务保存或下载失败：'+error.message,'warning');}
  finally{busy(false);}
};
function renderMonthlyHistory(){
  const d=state.data;if(!d?.isMergedHistory){$('history-months').innerHTML='<p class="muted">合并本店历史后显示；不同月份请同时核对覆盖天数，不直接比较缺数据的月份。</p>';return;}
  const counts=new Map(),coverage=new Map();
  for(const b of d.batches){const p=b.manifest.page_key;for(const r of b.records){const date=b.recordDates?.[r['明细记录ID']]||'';if(date){const key=date.slice(0,7)+'|'+p;counts.set(key,(counts.get(key)||0)+1);}}for(const date of b.coverageDays||[]){const key=date.slice(0,7)+'|'+p;coverage.set(key,(coverage.get(key)||0)+1);}}
  const months=[];let cursor=d.start.slice(0,7);while(cursor<=d.end.slice(0,7)){months.push(cursor);const [y,m]=cursor.split('-').map(Number);cursor=m===12?`${y+1}-01`:`${y}-${String(m+1).padStart(2,'0')}`;}
  $('history-months').innerHTML=table(['月份',...Object.values(PAGES)],months.map(month=>[month,...Object.keys(PAGES).map(p=>{const key=month+'|'+p,c=count=>fmt(count);return !coverage.has(key)&&!counts.has(key)?'— 未覆盖':`${c(counts.get(key)||0)} 条<span class="minor">完整覆盖 ${c(coverage.get(key)||0)} 天</span>`;})]));
}
async function refreshHistory(){const rows=await listMetadata();const select=$('history-select'),previous=select.value;select.innerHTML='<option value="">选择已保存批次</option>'+rows.map(r=>`<option value="${esc(r.id)}">${esc(r.start)} ～ ${esc(r.end)} · ${esc(r.shop)}</option>`).join('');if(rows.some(r=>r.id===previous))select.value=previous;}
$('history-open').onclick=async()=>{if(state.busy||!$('history-select').value)return;busy(true);try{await saveSnapshot({data:state.data,reports:state.reports,localJobs:state.localJobs,revision:workspaceRevision});const row=await getSnapshot($('history-select').value);if(!row)throw Error('批次不存在');await store('workspace',row.workspace);state.data=row.workspace.data;state.reports=row.workspace.reports||[];state.localJobs=row.workspace.localJobs||[];state.selected.clear();state.staff='';state.search='';state.topic='';state.category='';state.page=0;$('search').value='';populateStaff();renderData();status('已打开历史快照，可查看当时的聊天和明细。');}catch(e){status(e.message,true);}finally{busy(false);}};
async function activateHistory(data){
  await saveSnapshot({data:state.data,reports:state.reports,localJobs:state.localJobs,revision:workspaceRevision});
  const id=await datasetFingerprint(data),existing=await getSnapshot(id);
  const workspace=existing?.workspace||{data,reports:[],localJobs:[]};await store('workspace',workspace);
  state.data=workspace.data;state.reports=workspace.reports||[];state.localJobs=workspace.localJobs||[];state.selected.clear();state.staff='';state.search='';state.topic='';state.category='';state.page=0;$('search').value='';populateStaff();renderData();
  $('history-start').value=data.start;$('history-end').value=data.end;status(`已按唯一标识合并历史。当前范围 ${data.start} 至 ${data.end}。`);
}
$('history-merge').onclick=async()=>{if(state.busy||!state.data)return;busy(true);try{await saveSnapshot({data:state.data,reports:state.reports,localJobs:state.localJobs,revision:workspaceRevision});const rows=(await listSnapshots(state.data.shop)).filter(r=>r.shop===state.data.shop&&!r.workspace.data.isMergedHistory);await activateHistory(await importInWorker({history:{datasets:rows.map(r=>r.workspace.data)}}));}catch(e){status('历史合并失败：'+e.message,true);}finally{busy(false);}};
$('history-range').onclick=async()=>{if(state.busy||!state.data)return;busy(true);try{const rows=(await listSnapshots(state.data.shop)).filter(r=>r.shop===state.data.shop&&!r.workspace.data.isMergedHistory);await activateHistory(await importInWorker({history:{datasets:rows.map(r=>r.workspace.data),start:$('history-start').value,end:$('history-end').value}}));}catch(e){status('日期视图未切换：'+e.message,true);}finally{busy(false);}};
let receivingInbox=false;
async function receiveCollection(){
  const jobs=await inboxList();$('receive-collection').hidden=!jobs.length;
  if(!jobs.length||state.busy||receivingInbox||$('local-ai-dialog').open)return;
  receivingInbox=true;
  try{for(const job of jobs){const result=await importFile(new File([job.blob],job.name,{type:'application/zip'}));if(result===true||result==='duplicate')await inboxRemove(job);else{status($('status').textContent+' 传输包已保留，可再次接收。',true);break;}}}finally{receivingInbox=false;$('receive-collection').hidden=!(await inboxList()).length;}
}
$('receive-collection').onclick=()=>receiveCollection().catch(e=>status('接收采集数据失败：'+e.message,true));
if(globalThis.chrome?.runtime?.onMessage)chrome.runtime.onMessage.addListener(message=>{if(message?.kind==='journey-inbox-ready')receiveCollection().catch(e=>status(e.message,true));});
async function init(){busy(true);try{const saved=await read('workspace');
    if(saved?.snapshotId){
      status('正在打开本机大包…');
      const row=await getSnapshot(saved.snapshotId);
      if(!row)throw Error('历史批次不存在，请重新导入 ZIP');
      saved.data=row.workspace.data;
    }
    if(saved?.data){state.data=saved.data;state.reports=saved.reports||[];state.localJobs=saved.localJobs||[];populateStaff();renderData();status('已恢复本机数据；不会自动发送 AI 请求。');}}catch(e){status('本机数据读取失败：'+e.message,true);}finally{busy(false);receiveCollection().catch(e=>status('接收采集数据失败：'+e.message,true));}}init();
