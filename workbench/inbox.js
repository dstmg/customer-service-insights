export {checkZipSize} from './zip.js';
let database;
function open(){return database??=new Promise((resolve,reject)=>{const r=indexedDB.open('journey-collector-inbox',1);r.onupgradeneeded=()=>{r.result.createObjectStore('jobs',{keyPath:'id'});r.result.createObjectStore('chunks');};r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});}
export async function inboxGet(id){const db=await open();return new Promise((resolve,reject)=>{const r=db.transaction('jobs').objectStore('jobs').get(id);r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});}
export async function inboxPut(job){const db=await open();return new Promise((resolve,reject)=>{const tx=db.transaction('jobs','readwrite');tx.objectStore('jobs').put(job);tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error);});}
export async function inboxList(){const db=await open();return new Promise((resolve,reject)=>{const r=db.transaction('jobs').objectStore('jobs').getAll();r.onsuccess=()=>resolve(r.result.filter(j=>j.status==='ready').sort((a,b)=>a.at-b.at));r.onerror=()=>reject(r.error);});}
export async function inboxChunk(job,bytes){
  const db=await open();
  return new Promise((resolve,reject)=>{
    const tx=db.transaction(['chunks','jobs'],'readwrite');
    const current=tx.objectStore('jobs').get(job.id);
    current.onsuccess=()=>{
      if(current.result?.next!==job.next||current.result.status!=='receiving'){tx.abort();return;}
      tx.objectStore('chunks').put(new Blob([bytes]),job.id+':'+job.next);
      tx.objectStore('jobs').put({...job,next:job.next+1,received:job.received+bytes.length});
    };
    tx.oncomplete=resolve;
    tx.onabort=()=>reject(tx.error||Error('采集块顺序异常'));
  });
}
export async function inboxFinish(job){const db=await open(),parts=[];for(let i=0;i<job.next;i++){const value=await new Promise((resolve,reject)=>{const r=db.transaction('chunks').objectStore('chunks').get(`${job.id}:${i}`);r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});if(!value)throw Error('采集传输缺块，请重新保存到工作台');parts.push(value);}const blob=new Blob(parts,{type:'application/zip'});if(blob.size!==job.size)throw Error('采集数据大小不一致');await inboxPut({...job,status:'ready',blob});await removeChunks(job);}
async function removeChunks(job){const db=await open();return new Promise((resolve,reject)=>{const tx=db.transaction('chunks','readwrite');for(let i=0;i<job.next;i++)tx.objectStore('chunks').delete(`${job.id}:${i}`);tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error);});}
export async function inboxRemove(job){await removeChunks(job);const db=await open();return new Promise((resolve,reject)=>{const tx=db.transaction('jobs','readwrite');tx.objectStore('jobs').delete(job.id);tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error);});}
