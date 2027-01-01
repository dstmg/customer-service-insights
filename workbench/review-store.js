// Local ledgers contain verified reviews + cursors, never a credential or a raw request.
let opened;
function database(){
  return opened??=new Promise((resolve,reject)=>{
    const req=indexedDB.open('journey-review-v16',1);
    req.onupgradeneeded=()=>{
      req.result.createObjectStore('reviews');
      req.result.createObjectStore('jobs',{keyPath:'id'}).createIndex('workspace','workspace');
    };
    req.onerror=()=>{opened=null;reject(req.error);};
    req.onsuccess=()=>resolve(req.result);
  });
}
async function transaction(mode,run){
  const db=await database();
  return new Promise((resolve,reject)=>{
    const tx=db.transaction(['jobs','reviews'],mode,mode==='readwrite'?{durability:'strict'}:{});
    let value;
    tx.oncomplete=()=>resolve(value);
    tx.onabort=()=>reject(tx.error||Error('分析进度没有保存，请检查本机可用空间。'));
    try{value=run(tx.objectStore('jobs'),tx.objectStore('reviews'));}
    catch(e){tx.abort();reject(e);}
  });
}
export async function listJobs(workspace){
  const req=await transaction('readonly',jobs=>jobs.index('workspace').getAll(workspace));
  return req.result.sort((a,b)=>b.updated-a.updated);
}
export async function loadReviews(units){
  const result=new Map();
  for(let i=0;i<units.length;i+=400){
    const block=units.slice(i,i+400);
    const requests=await transaction('readonly',(_,reviews)=>block.map(u=>reviews.get(u.key)));
    requests.forEach((req,n)=>{if(req.result)result.set(block[n].key,req.result);});
  }
  return result;
}
export function commit(job,updates,remove=[]){
  return transaction('readwrite',(jobs,reviews)=>{
    for(const key of remove)reviews.delete(key);
    for(const [key,row] of updates)reviews.put(row,key);
    jobs.put({...job,updated:Date.now()});
  });
}
export function clearReviews(){
  return transaction('readwrite',(jobs,reviews)=>{jobs.clear();reviews.clear();});
}

// A Web Lock serializes all callers. Commit this marker BEFORE fetch, and
// remove it in the same transaction as the validated result, never earlier.
const marker=key=>'pending:'+key;
export async function pending(keys){
  const rows=await loadReviews(keys.map(k=>({key:marker(k)})));
  return new Map(keys.filter(k=>rows.has(marker(k))).map(k=>[k,rows.get(marker(k))]));
}
export async function dispatch(job,keys,signal,send,approved=new Set()){
  const old=await pending(keys);
  if([...old.keys()].some(k=>!approved.has(k)))throw Error('上次请求可能已扣费，请重新预览');
  if(signal.aborted)throw Error('已暂停');
  const flags=new Map(keys.map(k=>[marker(k),{...old.get(k),time:Date.now()}]));
  await commit(job,flags);
  try{
    if(signal.aborted)throw Object.assign(Error('已暂停'),{kind:'rejected'});
    // Do not abort in-flight work on a soft pause. The request has its own timeout.
    return await send(new AbortController().signal);
  }catch(e){
    if(['rejected','split'].includes(e.kind)){
      await commit(job,[...old].map(([k,v])=>[marker(k),v]),keys.filter(k=>!old.has(k)).map(marker));
      throw e;
    }
    throw Error(e.message+'。请求结果未知，可能已扣费，未自动重发');
  }
}
export async function settle(job,rows,usage,patch={},unverified=[]){
  const next={...job,...patch};
  if(usage){
    next.input+=usage.input;next.output+=usage.output;
    if(usage.unknown)next.uncertain=true;
  }
  const updates=new Map(rows);
  for(const item of unverified){
    const {key,cause,attempts}=typeof item==='string'?{key:item}:item;
    updates.set(marker(key),{time:Date.now(),invalid:true,cause,attempts});
  }
  try{await commit(next,updates,[...rows.keys()].map(marker));}
  catch{throw Error('本批结果未能保存，可能已扣费。请检查本机剩余空间，勿反复点击');}
  Object.assign(job,next);
}
