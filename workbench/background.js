import {inboxGet,inboxPut,inboxChunk,inboxFinish,checkZipSize} from './inbox.js';
chrome.action.onClicked.addListener(async()=>{
  const url=chrome.runtime.getURL('index.html');
  const existing=(await chrome.tabs.query({})).find(tab=>tab.url===url);
  if(existing){await chrome.tabs.update(existing.id,{active:true});if(existing.windowId!==undefined)await chrome.windows.update(existing.windowId,{focused:true});}
  else await chrome.tabs.create({url});
});

async function openWorkbench(){const url=chrome.runtime.getURL('index.html'),tab=(await chrome.tabs.query({})).find(t=>t.url===url);if(tab){await chrome.tabs.update(tab.id,{active:true});await chrome.windows.update(tab.windowId,{focused:true});}else await chrome.tabs.create({url});}
chrome.runtime.onMessage.addListener((message,sender,sendResponse)=>{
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
      await openWorkbench();chrome.runtime.sendMessage({kind:'journey-inbox-ready'}).catch(()=>{});return {ok:true};
    }
    throw Error('未知采集操作');
  })().then(value=>sendResponse(value),error=>sendResponse({error:error.message}));return true;
});

// Remove credentials used by versions with a built-in model connection.
chrome.runtime.onInstalled.addListener(()=>{
  chrome.storage.local.remove(['dsKey','dsModel']).catch(console.error);
});
