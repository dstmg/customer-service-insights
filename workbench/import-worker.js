import {packData} from './packed-data.js';
import {createLocalTask,datasetFingerprint} from './local-ai.js';
import {mergeDatasets,sliceDataset} from './history-core.js';
import {readExport} from './core.js';
self.onmessage=async ({data:buffer})=>{
  try{
    if(buffer.localTask){const {data,chats}=buffer.localTask;self.postMessage({data:await createLocalTask(data,chats)});return;}
    if(buffer.history){
      const h=buffer.history,range='start' in h||'end' in h;
      if(range&&(!h.start||!h.end))throw Error('请填写开始日期和结束日期');
      const merged=mergeDatasets(h.datasets);
      const data=range?sliceDataset(merged,h.start,h.end):merged;
      if(range&&!data.observedDays.length)throw Error('这段日期没有导入记录，请换个日期或先导入对应数据');
      self.postMessage({data});return;
    }
    let expanded=0;
    const data=await readExport(buffer,(done,total,bytes,size)=>{
      expanded=size;
      self.postMessage({progress:{done,total,bytes,size}});
    });
    const id=await datasetFingerprint(data);
    if(expanded>=128*1024*1024){
      self.postMessage({stage:'正在整理大包，请保持工作台打开…'});
      self.postMessage({data:{packed:await packData(data),id}});
    }else self.postMessage({data:{data,id}});
  }catch(error){self.postMessage({error:error.message||'数据包解析失败'});}
};
