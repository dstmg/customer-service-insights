// Main-world adapter sends only explicitly exported ZIP bytes; no extension secrets cross this boundary.
window.__journeySendToWorkbench=async(blob,name,progress)=>{
  const channel=document.querySelector('meta[name="journey-collector-channel"]')?.content;
  if(!channel)throw Error('插件传输通道未就绪，请刷新生意参谋页面');
  async function request(action,payload={}){const request=crypto.randomUUID();return new Promise((resolve,reject)=>{const timeout=setTimeout(()=>{window.removeEventListener('message',listener);reject(Error('保存到工作台超时，请重试；采集缓存仍保留'));},45000);function listener(event){const data=event.data;if(event.source!==window||event.origin!==location.origin||data?.direction!=='journey-from-extension'||data.channel!==channel||data.request!==request)return;clearTimeout(timeout);window.removeEventListener('message',listener);data.error?reject(Error(data.error)):resolve(data);}window.addEventListener('message',listener);window.postMessage({channel,direction:'journey-to-extension',request,action,...payload},location.origin);});}
  const begin=await request('begin',{size:blob.size,name});
  const step=1024*1024;
  for(let offset=0,index=0;offset<blob.size;offset+=step,index++){
    const bytes=new Uint8Array(await blob.slice(offset,offset+step).arrayBuffer());
    let base64;
    if(bytes.toBase64)base64=bytes.toBase64();
    else{
      let binary='';
      for(let i=0;i<bytes.length;i+=16384)binary+=String.fromCharCode(...bytes.subarray(i,i+16384));
      base64=btoa(binary);
    }
    await request('chunk',{id:begin.id,index,base64});
    if(progress && (index%4===0||offset+step>=blob.size))progress(Math.min(blob.size,offset+step),blob.size);
  }
  await request('finish',{id:begin.id});
};
