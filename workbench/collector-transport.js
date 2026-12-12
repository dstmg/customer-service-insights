// Main-world adapter sends only explicitly exported ZIP bytes; no extension secrets cross this boundary.
window.__journeySendToWorkbench=async(blob,name)=>{
  const channel=document.querySelector('meta[name="journey-collector-channel"]')?.content;
  if(!channel)throw Error('插件传输通道未就绪，请刷新生意参谋页面');
  async function request(action,payload={}){const request=crypto.randomUUID();return new Promise((resolve,reject)=>{const timeout=setTimeout(()=>{window.removeEventListener('message',listener);reject(Error('保存到工作台超时，请重试；采集缓存仍保留'));},45000);function listener(event){const data=event.data;if(event.source!==window||event.origin!==location.origin||data?.direction!=='journey-from-extension'||data.channel!==channel||data.request!==request)return;clearTimeout(timeout);window.removeEventListener('message',listener);data.error?reject(Error(data.error)):resolve(data);}window.addEventListener('message',listener);window.postMessage({channel,direction:'journey-to-extension',request,action,...payload},location.origin);});}
  const begin=await request('begin',{size:blob.size,name});
  for(let offset=0,index=0;offset<blob.size;offset+=131072,index++){const bytes=new Uint8Array(await blob.slice(offset,offset+131072).arrayBuffer());let binary='';for(const byte of bytes)binary+=String.fromCharCode(byte);await request('chunk',{id:begin.id,index,base64:btoa(binary)});}
  await request('finish',{id:begin.id});
};
