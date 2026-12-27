import test from 'node:test'
import assert from 'node:assert/strict'
import 'fake-indexeddb/auto'
import {runBackupPlan,parseBundle,verifyCompleteBackupFile,backupTextUnconfirmed,readBackupPlanState,saveVerifiedBackupFile} from '../src/backupPlan.mjs'
import {buildBackupPayload,cheapBackupFingerprint,memoryRowFingerprintText} from '../src/backupService.mjs'
import {makeBackupEnvelope} from '../src/backups.mjs'
import {readFileSync} from 'node:fs'
const mem=(seed={})=>{const m=new Map(Object.entries(seed));return {get length(){return m.size},key:i=>[...m.keys()][i],getItem:k=>m.get(k)??null,setItem:(k,v)=>m.set(k,String(v)),removeItem:k=>m.delete(k)}}
const t0=Date.parse('2026-12-23T09:00:00+08:00'),DAY=86400000
const payload=()=>makeBackupEnvelope('full',{'ai-home.theme':'"paper"','ai-home.conversations':'{}'}, {})
function fixture(){
 const storage=mem(),files=new Map()
 const list=()=>[...files].map(([name,content])=>({name,size:content.length,modifiedAt:t0}))
 return {storage,files,deps:{storage,people:['a'],available:()=>true,list,save:(name,content)=>{files.set(name,content);return {ok:true,name}},read:name=>({ok:files.has(name),content:files.get(name)}),remove:name=>files.delete(name),build:async()=>payload()}}
}
test('只有每日状态、目录已无全量时，不能再报不需要备份；自动重建完整恢复点',async()=>{
 const {storage,files,deps}=fixture()
 const first=await runBackupPlan({...deps,now:t0})
 files.delete(first.saved[0])
 const result=await runBackupPlan({...deps,now:t0+1000})
 assert.equal(result.mode,'weekly')
 assert.equal(result.saved.length,1)
 assert.equal(await verifyCompleteBackupFile(result.saved[0],deps.read),'verified')
})
test('仅有坏的每周文件，次日指纹不变也必须先修复完整恢复点',async()=>{
 const {files,deps}=fixture()
 const first=await runBackupPlan({...deps,now:t0,fingerprint:async()=> 'same'})
 files.set(first.saved[0],'损坏')
 const result=await runBackupPlan({...deps,now:t0+DAY,fingerprint:async()=> 'same'})
 assert.equal(result.mode,'weekly');assert.equal(result.saved.length,1)
 assert.equal(await verifyCompleteBackupFile(result.saved[0],deps.read),'verified')
})
test('每类无哈希的束可以手动查看但不能标成已验证完整恢复点',async()=>{
 const {files,deps}=fixture(),result=await runBackupPlan({...deps,now:t0})
 const name=result.saved[0],bundle=parseBundle(files.get(name))
 delete bundle.categories.memory.hash;files.set(name,JSON.stringify(bundle))
 assert.equal(await verifyCompleteBackupFile(name,deps.read),'unconfirmed')
 assert.equal(backupTextUnconfirmed(files.get(name)),true)
})
test('原生碰撞返回时，JS绝不误删另一个写者刚创建的文件',async()=>{
 const {files,deps}=fixture(),removeCalls=[]
 const save=(name,content)=>{files.set(name,'另一个写者的完整原文');return {ok:false,collision:true,error:'同名'}}
 const remove=name=>{removeCalls.push(name);return files.delete(name)}
 await assert.rejects(runBackupPlan({...deps,now:t0,save,remove}),/同名/)
 assert.deepEqual(removeCalls,[]);assert.equal([...files.values()][0],'另一个写者的完整原文')
 files.clear()
 await assert.rejects(saveVerifiedBackupFile({...deps,name:'栖间-整体-测试.json',content:'新数据',save,remove}),/同名/)
 assert.deepEqual(removeCalls,[]);assert.equal([...files.values()][0],'另一个写者的完整原文')
})
test('新备份已回读验证后，即使轮换或界面回调报错，也永不反手删除新份',async()=>{
 const {files,deps}=fixture()
 const saved=await runBackupPlan({...deps,now:t0,onProgress:info=>{if(info.stage==='done')throw Error('界面关闭')}})
 assert.equal(saved.saved.length,1);assert.ok(saved.warning)
 assert.equal(await verifyCompleteBackupFile(saved.saved[0],deps.read),'verified')
})
test('备份收集期间仅诊断日志频繁变化：不属于备份内容，不应误报本机数据混代',async()=>{
 const storage=mem({'ai-home.theme':'"paper"','qijian.errorLog.v1':'[]'})
 let reads=0
 const result=await buildBackupPayload('full',['a'],{storage,localMode:true,collectMemorySnapshot:async()=>{
  storage.setItem('qijian.errorLog.v1',JSON.stringify([{at:++reads,m:'诊断'}]))
  storage.setItem('ai-home.genDebug.v1',String(reads))
  return {memories:[],emotions:[],dreams:[]}
 },collectIndexed:async()=>({}),collectAlbum:async()=>({rows:[],assets:[]})})
 assert.equal(reads,1);assert.equal(result.data.local['ai-home.theme'],undefined,'主题不进瘦包');assert.equal(result.data.local['qijian.errorLog.v1'],undefined)
})
test('同长度、原抽样区外的聊天修改和等维度向量修改不能跳过备份（设置修改不触发瘦备份）',async()=>{
 const storage=mem({'ai-home.conversations': 'x'.repeat(30000)}),prior=globalThis.localStorage
 globalThis.localStorage=storage
 try{
  const first=await cheapBackupFingerprint(storage);assert.ok(first)
  storage.setItem('ai-home.conversations','x'.repeat(7000)+'y'+'x'.repeat(22999))
  assert.notEqual(await cheapBackupFingerprint(storage),first)
  assert.notEqual(memoryRowFingerprintText('items',{id:'a',embedding:[1,2]}),memoryRowFingerprintText('items',{id:'a',embedding:[1,3]}))
 }finally{globalThis.localStorage=prior}
})
test('安卓桥不再删除同名先写，查询不明报错，旧系统独占新建',()=>{
 const s=readFileSync(new URL('../android/app/src/main/java/com/sulzhu/aihome/SystemBridge.java',import.meta.url),'utf8')
 const save=s.slice(s.indexOf('public String saveBackupBegin('),s.indexOf('public String listBackups('))
 assert.match(save,/if \(findBackup\(name\) != null\) return backupCollision\(name\)/)
 assert.match(save,/if \(!file.createNewFile\(\)\) return backupCollision\(name\)/)
 assert.doesNotMatch(save,/deleteBackupUriByName/)
 // 分块流式新形状：会话四件套 + catch Throwable + 结构化 errorCode，
 // 整串 getBytes 双份拷贝不再出现。
 for(const m of ['saveBackupBegin','saveBackupChunk','saveBackupCommit','saveBackupAbort','readBackupBegin','readBackupChunk','readBackupEnd'])
  assert.match(s,new RegExp('public String '+m+'\\('))
 assert.match(save,/catch \(Throwable/)
 assert.match(s,/put\("errorCode", code\)/)
 assert.doesNotMatch(s,/\(content == null \? "" : content\)\.getBytes/)
 assert.match(s,/if \(cursor == null\) throw new Exception\("备份目录查询无结果/)
 assert.match(s,/put\("collision", true\)/)
})
