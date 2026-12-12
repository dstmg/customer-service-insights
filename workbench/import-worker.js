import {createLocalTask} from './local-ai.js';
import {mergeDatasets,sliceDataset} from './history-core.js';
import {readZip,parseExport} from './core.js';
self.onmessage=async ({data:buffer})=>{
  try{
    if(buffer.localTask){const {data,chats}=buffer.localTask;self.postMessage({data:await createLocalTask(data,chats)});return;}
    if(buffer.history){const h=buffer.history,merged=mergeDatasets(h.datasets);self.postMessage({data:h.start?sliceDataset(merged,h.start,h.end):merged});return;}
    const files=await readZip(buffer,(done,total)=>self.postMessage({progress:{done,total}}));
    self.postMessage({data:parseExport(files)});
  }catch(error){self.postMessage({error:error.message||'数据包解析失败'});}
};
