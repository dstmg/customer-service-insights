import {inboxGet,inboxPut,inboxChunk,inboxFinish,checkZipSize} from './inbox.js';
const detailUrl='https://sycm.taobao.com/qos/service/frame/performance/detail/new';
const appUrl=chrome.runtime.getURL('index.html');
const isDetail=t=>t?.url?.split(/[?#]/)[0].replace(/\/$/,'')===detailUrl;
async function focusTab(tab){
  const win=await chrome.windows.get(tab.windowId);
  if(win.state==='minimized')await chrome.windows.update(win.id,{state:'normal'});
  await chrome.tabs.update(tab.id,{active:true});
  await chrome.windows.update(tab.windowId,{focused:true});
}
let opening=Promise.resolve();
function launch(source){
  opening=opening.catch(()=>{}).then(()=>openWorkbench(source));
  return opening;
}
chrome.action.onClicked.addListener(launch);
async function openWorkbench(source){
  const tabs=await chrome.tabs.query({});
  const existing=tabs.find(t=>t.url===appUrl);
  const origin=isDetail(source)?source:tabs.find(t=>isDetail(t)&&t.active&&t.windowId===source?.windowId);
  if(origin)await chrome.storage.session.set({sourceTab:origin.id});
  if(existing && (await chrome.windows.get(existing.windowId)).type==='popup'){
    await focusTab(existing);
    return;
  }
  const parent=source?.windowId!=null ? await chrome.windows.get(source.windowId).catch(()=>null) : null;
  const width=Math.min(1160,Math.max(360,(parent?.width||1256)-96));
  const height=Math.min(860,Math.max(420,(parent?.height||900)-74));
  const bounds=parent?{left:parent.left+Math.max(0,Math.round((parent.width-width)/2)),top:parent.top+Math.max(0,Math.round((parent.height-height)/2))}:{};
  const target=existing?{tabId:existing.id}:{url:appUrl};
  try{await chrome.windows.create({...target,type:'popup',width,height,...bounds,focused:true});}
  catch{await chrome.windows.create({...target,type:'popup',focused:true});}
}
chrome.runtime.onMessage.addListener((message,sender,sendResponse)=>{
  if(message?.kind==='journey-return' && sender.url===appUrl){
    (async()=>{
      const {sourceTab}=await chrome.storage.session.get('sourceTab');
      const tabs=(await chrome.tabs.query({})).filter(isDetail);
      const dest=tabs.find(t=>t.id===sourceTab)||tabs.find(t=>t.active)||tabs[0];
      if(dest)await focusTab(dest);
      else await chrome.windows.create({url:detailUrl,type:'normal',focused:true});
      return {ok:true};
    })().then(sendResponse,e=>sendResponse({error:e.message}));
    return true;
  }
  if(message?.kind!=='journey-collector')return;
  (async()=>{
    const url=new URL(sender.url||'https://invalid.local');
    if(url.origin!=='https://sycm.taobao.com'||url.pathname.replace(/\/+$/,'')!=='/qos/service/frame/performance/detail/new'||!sender.tab?.id)throw Error('只接受生意参谋绩效明细页面的采集数据');
    if(message.action==='begin'){
      checkZipSize(message.size);
      const job={id:crypto.randomUUID(),tab:sender.tab.id,size:message.size,name:String(message.name||'绩效采集.zip').replace(/[\\/]/g,'_').slice(0,180),at:Date.now(),status:'receiving',next:0,received:0};await inboxPut(job);return {id:job.id};
    }
    const job=await inboxGet(message.id);if(!job||job.tab!==sender.tab.id)throw Error('采集传输任务不存在或不属于本页');
    if(message.action==='chunk'){
      if(job.status!=='receiving'||message.index!==job.next||typeof message.base64!=='string'||message.base64.length>1398104)throw Error('采集块顺序或大小异常');
      let bytes;
      if(Uint8Array.fromBase64)bytes=Uint8Array.fromBase64(message.base64);
      else{
        const binary=atob(message.base64);
        bytes=new Uint8Array(binary.length);
        for(let i=0;i<binary.length;i++)bytes[i]=binary.charCodeAt(i);
      }
      if(!bytes.length||bytes.length>1048576||job.received+bytes.length>job.size)throw Error('采集块超出任务范围');
      await inboxChunk(job,bytes);return {ok:true};
    }
    if(message.action==='finish'){
      if(job.status==='receiving'){if(job.received!==job.size)throw Error('采集数据未传输完整');await inboxFinish(job);}else if(job.status!=='ready')throw Error('任务状态无效');
      await launch(sender.tab);chrome.runtime.sendMessage({kind:'journey-inbox-ready'}).catch(()=>{});return {ok:true};
    }
    throw Error('未知采集操作');
  })().then(value=>sendResponse(value),error=>sendResponse({error:error.message}));return true;
});

// Remove credentials used by versions with a built-in model connection.
chrome.runtime.onInstalled.addListener(()=>{
  chrome.storage.local.remove(['dsKey','dsModel']).catch(console.error);
});
