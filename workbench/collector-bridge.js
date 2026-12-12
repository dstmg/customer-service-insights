// Isolated-world transport. Marketplace pages never receive the model key or workspace contents.
const channel=crypto.randomUUID();
const marker=document.createElement('meta');marker.name='journey-collector-channel';marker.content=channel;(document.head||document.documentElement).appendChild(marker);
window.addEventListener('message',async event=>{
  const value=event.data;
  if(event.source!==window||event.origin!==location.origin||value?.channel!==channel||value?.direction!=='journey-to-extension')return;
  if(!['begin','chunk','finish','open'].includes(value.action))return;
  try{const response=await chrome.runtime.sendMessage({...value,kind:'journey-collector'});window.postMessage({channel,direction:'journey-from-extension',request:value.request,...response},location.origin);}catch(error){window.postMessage({channel,direction:'journey-from-extension',request:value.request,error:error.message},location.origin);}
});
