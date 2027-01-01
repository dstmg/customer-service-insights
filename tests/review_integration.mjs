// Use the actual public collector and workbench with entirely synthetic records.
import {PAGES,readExport} from '../workbench/core.js';
import {createLocalTask} from '../workbench/local-ai.js';
import vm from 'node:vm';
import {readFile,writeFile,mkdtemp,rm} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import assert from 'node:assert/strict';
const env={module:{exports:{}},TextEncoder,Blob,URL,URLSearchParams,CompressionStream,Response,setTimeout,clearTimeout,performance,window:{}};
vm.runInNewContext(await readFile('workbench/collector.js','utf8'),env);
const api=env.module.exports._test;
const files=[];
for(const page of Object.keys(PAGES)){
  const key='synthetic',date='2026-01-01';
  const batch={id:page,page_key:page,shop_id:'mock',shop_verified:true,status:'complete',platform_record_count:1,query_start_date:date,query_end_date:date};
  const consultations=[{id:'r',consultation_id:'r',chat_key:key,capture_status:'success',start_time:date+' 12:00:00',staff_display_name:'客服甲',product_id:'p',product_title:'带夹支架'}];
  const sessions=[{chat_key:key,associated_product_ids:['p'],message_count:2,source_message_count:2,status:'success'}];
  const messages=['我叫测试用户，桌板多厚能装？','需要先量一下安装位置。'].map((text,i)=>({chat_key:key,global_message_id:'g'+i,timestamp:date+' 12:00:0'+i,sender_role:i?'seller':'buyer',text,buyer_raw:'测试用户',staff_display_name:'客服甲',date}));
  const result=api.makeExportFiles({batch,consultations,sessions,messages});
  for(const file of result.files)files.push({...file,name:page+'/'+file.name});
}
const zip=await api.buildZip(files);
const data=await readExport(zip);
const {packet}=await createLocalTask(data,data.chats);
const folder=await mkdtemp(join(tmpdir(),'review-synthetic-'));
try{
  for(const [format,content] of [['zip',Buffer.from(await zip.arrayBuffer())],['json',JSON.stringify(packet)]]){
    const input=join(folder,'source.'+format);
    await writeFile(input,content);
    const cli=(...args)=>JSON.parse(execFileSync(process.env.PYTHON||'python',['-B',process.argv[2]||'客服聊天分析Skill/scripts/review.py','--work',join(folder,format),...args],{encoding:'utf8'}));
    const status=cli('prepare',input);
    assert.equal(status.readable,1);
    assert.equal(status.messages,2);
    assert.equal(format==='zip'?Object.keys(status.pages).length:status.coverage.length,6);
    assert.deepEqual(status.warnings,[]);
    const task=cli('next');
    assert.ok(!JSON.stringify(task).includes('测试用户'));
    assert.ok(JSON.stringify(task).includes('带夹支架'));
    console.log('PASS 0.9.3 → V16',format);
  }
}finally{await rm(folder,{recursive:true,force:true})}
