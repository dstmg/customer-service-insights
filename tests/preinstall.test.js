import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import {dayRange,validateFindings} from '../workbench/core.js';
test('invalid calendar dates and reversed ranges reject',()=>{for(const [a,b] of [['2026-02-30','2026-03-01'],['2026-11-12','2026-11-10'],['2026-01-01','2026-02-29']])assert.throws(()=>dayRange(a,b));assert.equal(dayRange('2024-02-29','2024-02-29').length,1);});
test('a mixed valid/fabricated evidence list rejects the entire finding',()=>{const e={'C0001-M001':{chat:'C0001',index:0,text:'买家询问发货时间'}},base={title:'发货',kind:'客服',observation:'询问发货',action:'核实时间',evidence:[{id:'C0001-M001',quote:'发货时间'},{id:'C0001-M002',quote:'根本不存在'}]};const r=validateFindings(JSON.stringify({findings:[base]}),e);assert.equal(r.findings.length,0);assert.equal(r.rejected,1);for(const id of ['__proto__','toString','constructor']){const r=validateFindings(JSON.stringify({findings:[{...base,evidence:[{id,quote:'假'}]}]}),e);assert.equal(r.rejected,1);}assert.throws(()=>validateFindings('null',e),/格式/);});
test('extension action opens a popup and focuses it on subsequent clicks', async()=>{
  const src=(await readFile('workbench/background.js','utf8')).split('chrome.runtime.onMessage')[0].replace(/^import[^\r\n]*;\r?\n/,'');
  let handler,tabs=[];
  const calls=[],url='chrome-extension://test/index.html';
  const chrome={runtime:{getURL:()=>url},action:{onClicked:{addListener:f=>handler=f}},
    tabs:{query:async()=>tabs,update:async id=>calls.push(['tab',id])},
    windows:{get:async id=>({id,type:'popup'}),update:async id=>calls.push(['focus',id]),
      create:async o=>{assert.equal(o.type,'popup');assert.equal(o.url,url);calls.push(['popup']);tabs=[{id:8,windowId:3,url}];}}};
  vm.runInNewContext(src,{chrome});
  await Promise.all([handler(),handler()]);
  assert.deepEqual(calls,[['popup'],['tab',8],['focus',3]]);
});
