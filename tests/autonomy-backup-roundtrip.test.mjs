import { afterEach as afterTestPage } from 'node:test'
import { clearRestoreCommittedForTests as simulatePageReload } from '../src/restoreWriteGate.mjs'
afterTestPage(simulatePageReload)
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {collectBackupLocal,localKeysForRestore,makeBackupEnvelope,parseBackup} from '../src/backups.mjs'
import {buildBackupPayload} from '../src/backupService.mjs'
import {prepareBackupStorage} from '../src/backupStorage.mjs'
import {executeBackupRestore} from '../src/backupRestore.mjs'
import {configurePulse,createPulseRuntime,PULSE_EVENT,PULSE_STORAGE_PREFIX,readPulse} from '../src/autonomyPulse.mjs'
import {publishPulseSurface,PULSE_SURFACE_EVENT,PULSE_SURFACE_STORAGE_KEY,readPulseSurface,recordPulseLock} from '../src/pulseSurfaces.mjs'

const A='assistant-yanweixi', B='assistant-yanshuo', ownerKey=owner=>PULSE_STORAGE_PREFIX+encodeURIComponent(owner)
const at=Date.parse('2026-12-05T14:00:00+08:00')
function memoryStorage(entries={}){
  const data=new Map(Object.entries(entries))
  return {
    get length(){return data.size}, key:i=>[...data.keys()][i]??null,
    getItem:key=>data.get(key)??null, setItem:(key,value)=>data.set(key,String(value)),
    removeItem:key=>data.delete(key), clear:()=>data.clear(),
  }
}
function seedKeys(storage){
  configurePulse(A,{enabled:true,allowMessages:true,quietStart:'22:45',quietEnd:'07:00'},storage)
  configurePulse(B,{enabled:false,allowMessages:true,quietStart:'00:30'},storage)
  const pulse=readPulse(A,storage)
  storage.setItem(ownerKey(A),JSON.stringify({...pulse,drives:{missing:93.2,sharing:44,curiosity:68,moodSwing:15},
    nextAt:at+1000,windowStart:at,windowEnd:at+2000,scoredAt:at,day:'2026-12-05',hourBand:'dawn',
    counts:{status:1,moment:2,game:0,message:1},trace:[{at,kind:'action',action:'message'}],
    cooldownUntil:at+3000,lastInteractionAt:at-2000,runId:'abandoned',leaseUntil:at+40000,sequence:8}))
  assert(publishPulseSurface(A,{type:'status',label:'靠窗听雨',thought:'檐上还落着细细的雨。'},'one',at,storage))
  assert(publishPulseSurface(A,{type:'game',text:'来下一局'},'two',at,storage))
  assert(publishPulseSurface(B,{type:'status',label:'正在看书',thought:'书签夹好了。'},'three',at,storage))
  assert(recordPulseLock(A,at-10000,storage))
}
const applyIndexed=async()=>async()=>{}
const syncServer=async()=>{}
async function restore(storage,envelope,kind='full',sync=syncServer){
  const local=localKeysForRestore(envelope,kind)
  const converted=prepareBackupStorage(envelope,kind,local,true)
  await executeBackupRestore({storage,local:converted.local,applyIndexed,syncServer:sync,markPending:false})
}

test('full JSON backup restores both assistant switches, exact pulse values and both windows into empty storage',async()=>{
  const original=memoryStorage();seedKeys(original)
  const exported=await buildBackupPayload('full',[A,B],{
    storage:original,localMode:true,collectMemorySnapshot:async()=>({memories:[],emotions:[],dreams:[]}),
    collectIndexed:async()=>({}),fetchApi:()=>{throw Error('local backup must not depend on a server')},
  })
  const before={a:readPulse(A,original),b:readPulse(B,original),aSurface:readPulseSurface(A,original),bSurface:readPulseSurface(B,original)}
  original.clear()
  assert.equal(readPulse(A,original).enabled,false)
  assert.equal(readPulseSurface(A,original).status,null)
  await restore(original,parseBackup(JSON.stringify(exported)))
  assert.deepEqual(readPulse(A,original),{...before.a,runId:'',leaseUntil:0,scoredAt:0,legacyNextAt:0})
  assert.deepEqual(readPulse(B,original),before.b)
  assert.deepEqual(readPulseSurface(A,original),before.aSurface)
  assert.deepEqual(readPulseSurface(B,original),before.bSurface)

  // A new page/runtime starts only after the restored page has reloaded.
  simulatePageReload()
  let calls=0
  const now=at+48*60*60*1000
  const runtime=createPulseRuntime({storage:original,now:()=>now,random:()=>0,decide:()=>{calls++},apply:()=>{throw Error('must not replay')}})
  try{
    assert.equal(await runtime.tick(A,{timeZone:'Asia/Shanghai'}),false)
    assert.equal(calls,0)
    assert.deepEqual(readPulse(A,original).drives,before.a.drives)
    assert.equal(readPulse(A,original).legacyNextAt,0,'恢复不带可运行排程，随机卡另行迁移')
  }finally{runtime.stop()}
})

test('partial and old full backups do not overwrite autonomy; unrelated qijian settings and noncanonical keys are not imported',async()=>{
  const excluded={'qijian.random': 'never','qijian.autonomyPulse.v1.%61':'{}','qijian.autonomyPulse.v1.%':'{}',
    'qijian.autonomyPulse.v1.':'{}','qijian.pulse.surfaces.v1.fake':'{}','ai-home.sessionToken':'protected'}
  const source=memoryStorage(excluded);seedKeys(source)
  const full=collectBackupLocal(source,'full')
  assert.deepEqual(Object.keys(full).sort(),[ownerKey(A),ownerKey(B),PULSE_SURFACE_STORAGE_KEY].sort())
  assert.deepEqual(localKeysForRestore(makeBackupEnvelope('full',{...full,...excluded}),'full'),full)
  assert.deepEqual(collectBackupLocal(source,'memory'),{})
  assert.deepEqual(localKeysForRestore(makeBackupEnvelope('full',full),'chat'),{})
  const old=makeBackupEnvelope('full',{'ai-home.vendors':'[]'})
  await restore(source,old)
  assert.equal(source.getItem('ai-home.vendors'),'[]','旧整体包恢复照常落本机')
  assert.deepEqual({...collectBackupLocal(source,'full')}, {...full},'新瘦收集不再带模型/Key')
})

test('malformed autonomy payload leaves stores untouched; rejected sync restores all prior pulse and window values',async()=>{
  const source=memoryStorage(); seedKeys(source)
  const raw=collectBackupLocal(source,'full')
  const target=memoryStorage({'ai-home.vendors':'old'})
  configurePulse(A,{enabled:true,quietStart:'21:00'},target)
  publishPulseSurface(A,{type:'status',label:'原状',thought:'不应消失。'},'before',at,target)
  const before=collectBackupLocal(target,'full')
  for(const patch of [{[ownerKey(A)]:'[]'},{[ownerKey(A)]:'{}'},{[PULSE_SURFACE_STORAGE_KEY]:'{"assistant-test":{"lastLockAt":"oops"}}'}]){
    await assert.rejects(restore(target,makeBackupEnvelope('full',{...raw,...patch,'ai-home.vendors':'changed'})),/自主生活备份格式无效/)
    assert.deepEqual(collectBackupLocal(target,'full'),before)
  }
  await assert.rejects(restore(target,makeBackupEnvelope('full',{...raw,'ai-home.vendors':'changed'}),'full',async()=>{throw Error('sync failed')}),/sync failed/)
  assert.deepEqual(collectBackupLocal(target,'full'),before)
})

test('committed restore refreshes the current tab, including a surface removed by the new snapshot',async()=>{
  const source=memoryStorage(); seedKeys(source)
  const target=memoryStorage()
  publishPulseSurface('assistant-extra',{type:'status',label:'旧窗台',thought:'暂且归于空白。'},'before',at,target)
  const events=[]
  const previousWindow=globalThis.window,previousDispatch=globalThis.dispatchEvent
  globalThis.window={dispatchEvent:event=>events.push([event.type,event.detail.assistantId])}
  globalThis.dispatchEvent=event=>events.push([event.type,event.detail])
  try{
    const envelope=makeBackupEnvelope('full',collectBackupLocal(source,'full'))
    await assert.rejects(restore(target,envelope,'full',async()=>{throw Error('sync failed')}),/sync failed/)
    assert.deepEqual(events,[])
    await restore(target,envelope)
    assert.deepEqual(events,[[PULSE_EVENT,A],[PULSE_EVENT,B],[PULSE_SURFACE_EVENT,A],[PULSE_SURFACE_EVENT,B],[PULSE_SURFACE_EVENT,'assistant-extra']])
    assert.equal(readPulseSurface('assistant-extra',target).status,null)
  }finally{
    if(previousWindow===undefined)delete globalThis.window;else globalThis.window=previousWindow
    if(previousDispatch===undefined)delete globalThis.dispatchEvent;else globalThis.dispatchEvent=previousDispatch
  }
})

test('restoring during an actual in-flight pulse cannot apply a stale model result',{timeout:3000},async()=>{
  const current=memoryStorage();seedKeys(current)
  const baseline=readPulse(A,current)
  current.setItem(ownerKey(A),JSON.stringify({...baseline,allowMessages:true,runId:'',leaseUntil:0,counts:{}}))
  const {ensureRandomWakeCard}=await import('../src/autonomyLife.mjs')
  ensureRandomWakeCard(A,{now:at-60000,storage:current,legacyNextAt:at-1,legacyEnabled:true,random:()=>0})
  let start,reply,applied=0
  const started=new Promise(resolve=>{start=resolve}), answer=new Promise(resolve=>{reply=resolve})
  const runtime=createPulseRuntime({storage:current,now:()=>at,random:()=>0,
    decide:()=>{start();return answer},apply:()=>{applied++;return true}})
  try{
    const pending=runtime.tick(A,{timeZone:'Asia/Shanghai'})
    await started
    assert.ok(readPulse(A,current).runId)
    const backup=memoryStorage();seedKeys(backup)
    await restore(current,makeBackupEnvelope('full',collectBackupLocal(backup,'full')))
    reply({actions:[{type:'status',label:'不该发布',thought:'这条旧结果已经失效。'}]})
    assert.equal(await pending,false)
    assert.equal(applied,0)
    assert.equal(readPulse(A,current).runId,'')
    assert.equal(readPulseSurface(A,current).status.label,'靠窗听雨')
  }finally{runtime.stop()}
})

test('恢复提交待刷新窗口：脉冲/生活面写入被拒，刷新后恢复', async () => {
  const { markRestoreCommittedAwaitingReload } = await import('../src/restoreWriteGate.mjs')
  const storage = memoryStorage(); seedKeys(storage)
  markRestoreCommittedAwaitingReload()
  try {
    assert.equal(publishPulseSurface(A, { type: 'status', label: '旧页状态', thought: '不应落盘。' }, 'committed-window', at, storage), false)
    assert.notEqual(readPulseSurface(A, storage).status?.label, '旧页状态')
    configurePulse(A, { enabled: false }, storage)
    assert.equal(readPulse(A, storage).enabled, true, '待刷新窗口不得把恢复前开关写回')
  } finally { simulatePageReload() }
  assert.equal(publishPulseSurface(A, { type: 'status', label: '新页状态', thought: '刷新后可写。' }, 'after-reload', at, storage), true)
})
