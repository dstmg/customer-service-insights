import {datasetFingerprint} from './local-ai.js';
let database;
function open(){return database??=new Promise((resolve,reject)=>{const r=indexedDB.open('journey-customer-history',1);r.onupgradeneeded=()=>r.result.createObjectStore('snapshots',{keyPath:'id'});r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});}
export async function saveSnapshot(workspace){
  if(!workspace?.data)return;
  const id=await datasetFingerprint(workspace.data),db=await open();
  const value={id,shop:workspace.data.shop,start:workspace.data.start,end:workspace.data.end,at:new Date().toISOString(),workspace};
  await new Promise((resolve,reject)=>{const tx=db.transaction('snapshots','readwrite');const records=tx.objectStore('snapshots'),r=records.get(id);r.onsuccess=()=>{if((r.result?.workspace?.revision||0)>(workspace.revision||0))return;records.put({...value,at:r.result?.at||value.at});};tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error);});return id;
}
export async function listSnapshots(){const db=await open();return new Promise((resolve,reject)=>{const r=db.transaction('snapshots').objectStore('snapshots').getAll();r.onsuccess=()=>resolve(r.result.sort((a,b)=>a.at.localeCompare(b.at)));r.onerror=()=>reject(r.error);});}
