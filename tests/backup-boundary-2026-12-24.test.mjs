import test from 'node:test'
import assert from 'node:assert/strict'
import 'fake-indexeddb/auto'
import {runBackupPlan,readBackupPlanState,writeBackupPlanState,verifyCompleteBackupFile,verifiedCompleteBackups,parseBundle,gzipText,gunzipText,bytesToBase64,base64ToBytes,decodeBundleCategory} from '../src/backupPlan.mjs'
import {buildBackupPayload} from '../src/backupService.mjs'
import {attachBackupManifest} from '../src/backupManifest.mjs'
import {makeBackupEnvelope} from '../src/backups.mjs'
import {markRestoreCommittedAwaitingReload,clearRestoreCommittedForTests} from '../src/restoreWriteGate.mjs'
import {applyLocalAttachments,localAttachmentsFingerprint} from '../src/localBackend.mjs'
const mem=()=>{const m=new Map();return {get length(){return m.size},key:i=>[...m.keys()][i],getItem:k=>m.get(k)??null,setItem:(k,v)=>m.set(k,String(v)),removeItem:k=>m.delete(k)}}
const t=Date.parse('2026-12-24T09:00:00+08:00'),day=864e5
const payload=(v='A')=>{const p=makeBackupEnvelope('full',{'ai-home.conversations':JSON.stringify({a:[{id:v}]})}, {});p.data.slim=1;p.data.roster={assistants:[]};p.data.albums={rows:[],assets:[]};p.data.dreaming={};p.data.emotionStates={};p.data.indexed={attachments:[]};return p}
function fixture(){
 const storage=mem(),files=new Map(),list=()=>[...files].map(([name,content])=>({name,size:content.length,modifiedAt:t}))
 return {storage,files,deps:{storage,people:['a'],available:()=>true,pool:{list:()=>[],ensureNomedia:()=>({ok:true}),save:()=>({ok:true}),read:()=>({ok:false}),remove:()=>true},list,save:(name,content)=>{files.set(name,content);return {ok:true,name}},read:name=>({ok:files.has(name),content:files.get(name)}),remove:name=>files.delete(name),build:async()=>payload()}}
}
test('恢复未完成的保险文件即使校验和正确也不算干净完整恢复点',async()=>{
 const {files,deps}=fixture(),name='栖间-整体-2026-12-24-恢复未完成保险-test.json'
 files.set(name,JSON.stringify(await attachBackupManifest(payload())))
 assert.notEqual(await verifyCompleteBackupFile(name,deps.read),'verified')
 assert.deepEqual((await verifiedCompleteBackups(deps.list(),deps.read)).verified,[])
})
test('备份中关闭自动备份，完成后不能用旧 state 把开关重新打开',async()=>{
 const {storage,deps}=fixture()
 await runBackupPlan({...deps,now:t,build:async()=>{
  writeBackupPlanState(storage,{...readBackupPlanState(storage),enabled:false})
  return payload()
 }})
 assert.equal(readBackupPlanState(storage).enabled,false)
})
test('收集前指纹不可用：不能在收集完成以后取一份更新数据的指纹冒充已备份状态',async()=>{
 const {storage,deps}=fixture()
 let calls=0,current='A'
 await runBackupPlan({...deps,now:t,fingerprint:async()=>++calls===1?'':current,build:async()=>{current='B';return payload('A')}})
 assert.notEqual(readBackupPlanState(storage).fingerprint,'B')
 const result=await runBackupPlan({...deps,now:t+day,fingerprint:async()=>current,build:async()=>payload('B')})
 assert.equal(result.saved.length,1)
})
test('恢复刚提交、尚未刷新：备份收集必须拒绝页内旧镜像',async()=>{
 markRestoreCommittedAwaitingReload()
 try{
  await assert.rejects(buildBackupPayload('full',['a'],{storage:mem(),localMode:true,collectMemorySnapshot:async()=>({memories:[],emotions:[],dreams:[]}),collectIndexed:async()=>({}),collectAlbum:async()=>({})}),/恢复已完成/)
 }finally{clearRestoreCommittedForTests()}
})
test('同长度附件在原头中尾抽样之外发生改变，备份指纹仍必须变化',async()=>{
 const prior=globalThis.localStorage;globalThis.localStorage=mem()
 try{
  const id='12345678-1234-1234-1234-123456789012',data='a'.repeat(30000)
  await applyLocalAttachments([{id,mime:'image/png',data}])
  const first=await localAttachmentsFingerprint()
  await applyLocalAttachments([{id,mime:'image/png',data:data.slice(0,6000)+'b'+data.slice(6001)}])
  assert.notEqual(await localAttachmentsFingerprint(),first)
 }finally{globalThis.localStorage=prior}
})
test('自动备份与手动整份备份同时启动，只允许一个收集/轮换，结束后正常解除锁',async()=>{
 const {deps}=fixture()
 let release,start
 const entered=new Promise(resolve=>start=resolve),wait=new Promise(resolve=>release=resolve)
 const pending=runBackupPlan({...deps,now:t,build:async()=>{start();await wait;return payload()}})
 await entered
 try{
  const concurrent=await runBackupPlan({...deps,now:t,forceMode:'manual'})
  assert.equal(concurrent.skipped,'busy')
 }finally{release();await pending}
 const next=await runBackupPlan({...deps,now:t,forceMode:'manual'})
 assert.equal(next.saved.length,1)
})
test('束的内容哈希正确但内层头被损坏：不能再被认证为可恢复的全量',async()=>{
 const {files,deps}=fixture(),result=await runBackupPlan({...deps,now:t})
 const name=result.saved[0],bundle=parseBundle(files.get(name)),entry=bundle.categories.chat
 const inner=JSON.parse(await gunzipText(base64ToBytes(entry.data)))
 inner.app='wrong-app'
 entry.data=bytesToBase64(await gzipText(JSON.stringify(inner)))
 files.set(name,JSON.stringify(bundle))
 assert.equal(await verifyCompleteBackupFile(name,deps.read),'corrupt')
 await assert.rejects(decodeBundleCategory(bundle,'chat'),/不是栖间/)
})
test('内层完整性清单损坏不能被外层只验 data 的哈希掩盖',async()=>{
 const {files,deps}=fixture(),result=await runBackupPlan({...deps,now:t})
 const name=result.saved[0],bundle=parseBundle(files.get(name)),entry=bundle.categories.chat
 const inner=JSON.parse(await gunzipText(base64ToBytes(entry.data)))
 inner.manifest.sections.local.sha256='0'.repeat(64)
 entry.data=bytesToBase64(await gzipText(JSON.stringify(inner)))
 files.set(name,JSON.stringify(bundle))
 assert.equal(await verifyCompleteBackupFile(name,deps.read),'corrupt')
 await assert.rejects(decodeBundleCategory(bundle,'chat'),/完整性校验失败/)
})
