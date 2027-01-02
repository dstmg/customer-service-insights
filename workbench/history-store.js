import {unpackData} from './packed-data.js';
import {datasetFingerprint} from './local-ai.js';
let database;
function open(){return database??=new Promise((resolve,reject)=>{const r=indexedDB.open('journey-customer-history',1);r.onupgradeneeded=()=>r.result.createObjectStore('snapshots',{keyPath:'id'});r.onsuccess=()=>{r.result.onclose=r.result.onversionchange=()=>{database=null;r.result.close();};resolve(r.result);};r.onerror=()=>{database=null;reject(r.error);};});}
const metadata=new Map(), fingerprints=new WeakMap(),archiveIds=new WeakMap();
export const archiveId=data=>archiveIds.get(data);
export async function identity(data){
  if(!data)return null;
  const id=fingerprints.get(data)||await datasetFingerprint(data);
  fingerprints.set(data,id);return id;
}
export async function deleteSnapshot(id,at,revision){
  const db=await open();
  await new Promise((resolve,reject)=>{
    const tx=db.transaction('snapshots','readwrite'),store=tx.objectStore('snapshots');
    const request=store.get(id);
    tx.onabort=()=>reject(tx.error||Error('批次已更新，请刷新后重试。'));
    tx.oncomplete=resolve;
    request.onsuccess=()=>{
      const row=request.result;
      if(!row||row.at!==at||(row.workspace?.revision||0)!==revision)return tx.abort();
      store.delete(id);
    };
  });
  metadata.delete(id);
}
export async function expandArchive(packed,id){
  const data=await unpackData(packed);
  fingerprints.set(data,id);
  archiveIds.set(data,id);
  return data;
}
function remember({id,shop,start,end,at,workspace}){
  metadata.set(id,{id,shop,start,end,at,revision:workspace?.revision||0,derived:!!workspace?.data?.isMergedHistory});
}
async function lookup(id,keyOnly){
  const db=await open();
  return new Promise((resolve,reject)=>{
    const store=db.transaction('snapshots').objectStore('snapshots');
    const r=keyOnly?store.getKey(id):store.get(id);
    r.onsuccess=()=>resolve(r.result);
    r.onerror=()=>reject(r.error);
  });
}
export const hasSnapshot=id=>lookup(id,true);
export async function getSnapshot(id){
  const row=await lookup(id,false);
  if(row?.packed)row.workspace.data=await expandArchive(row.packed,id);
  return row;
}
// Retain only the directory. Older snapshots are read one at a time on first use.
export async function listMetadata(){
  const db=await open();
  const keys=await new Promise((resolve,reject)=>{
    const r=db.transaction('snapshots').objectStore('snapshots').getAllKeys();
    r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);
  });
  for(const id of keys)if(!metadata.has(id)){
    const row=await lookup(id,false);
    if(row)remember(row);
  }
  return keys.map(id=>metadata.get(id)).filter(Boolean).sort((a,b)=>a.at.localeCompare(b.at));
}
export async function saveSnapshot(workspace,knownId,packed){
  if(!workspace?.data)return;
  if(!packed&&archiveId(workspace.data))return archiveId(workspace.data);
  const id=knownId||fingerprints.get(workspace.data)||await datasetFingerprint(workspace.data),db=await open();
  fingerprints.set(workspace.data,id);
  const value={id,shop:workspace.data.shop,start:workspace.data.start,end:workspace.data.end,at:new Date().toISOString(),workspace};
  if(packed){value.packed=packed;value.workspace={...workspace,data:null};}
  await new Promise((resolve,reject)=>{const tx=db.transaction('snapshots','readwrite');const records=tx.objectStore('snapshots'),r=records.get(id);r.onsuccess=()=>{value.at=r.result?.at||value.at;if((r.result?.workspace?.revision||0)>(workspace.revision||0))return;records.put(value);};tx.oncomplete=resolve;tx.onabort=tx.onerror=()=>reject(tx.error);});remember(value);return id;
}
export async function listSnapshots(shop){
  const result=[];
  for(const meta of await listMetadata()){
    if(meta.derived||shop!==undefined&&meta.shop!==shop)continue;
    const row=await getSnapshot(meta.id);
    if(row)result.push(row);
  }
  return result;
}
