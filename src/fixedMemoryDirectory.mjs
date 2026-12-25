import {applyLargeChatRestore,currentLargeChats,readChatStorage} from './largeChatStore.mjs'
import {yieldToMain} from './perfYield.mjs'
import {purgeStateHeavyFields} from './idbStateStore.mjs'
import { fetchAlbumOriginal,publishAlbumOriginals } from './albumStore.mjs'
import { MEMORY_PARTITION, memoryKey } from './memorySchema.mjs'
import { migrateLegacyToCore } from './memoryCore.mjs'
import { readCoreState, saveCoreState } from './memoryCoreStore.mjs'
import { memoryDirectoryBridge } from './memoryDirectoryBridge.mjs'
import { appVersion } from './nativeSystem.mjs'
import { MEMORY_DATABASE, MEMORY_DB_VERSION, memoryTombstoneOf, warmupLocalMemory } from './memoryDatabase.mjs'
import { DIRECTORY_STATE_KEY, JOURNALED_TABLES, OUTBOX, JOURNAL_META, directoryState, enqueueJournalEvent } from './memoryJournal.mjs'
import { createFixedSnapshot, parseFixedSnapshot, createLogSegment, parseLogSegment, replayFixedLogs, sha256, textEncoder, validateFixedPayload, fixedPayloadScopes, chatJournalRows } from './fixedMemoryFormat.mjs'
import {centralSet,centralRemove,centralAssertNoLeftover,centralWriteError} from './centralWriteGate.mjs'

const CHAT_KEYS={assistants:'ai-home.assistants',conversations:'ai-home.conversations',activeConversationIds:'ai-home.activeConversationIds'}
const STATUS_KEY='ai-home.fixedMemoryStatus'
const CHECKPOINT_KEY='ai-home.fixedMemoryCheckpointPending'
const RESTORE_KEY='pending-chat-restore'
export const FIXED_RESTORE_PENDING='ai-home.fixedRestorePending'
export const FIXED_MEMORY_CHANGED='aihome:fixed-memory-changed'
let running=Promise.resolve()
function serialized(operation) {
  const run=()=>globalThis.navigator?.locks?.request ? navigator.locks.request('qijian-fixed-memory',operation) : operation()
  const work=running.then(run,run)
  running=work.catch(()=>{})
  return work
}
const notify=()=>globalThis.dispatchEvent?.(new Event(FIXED_MEMORY_CHANGED))
let lastSnapshotTime=0
const clock=()=>new Date(lastSnapshotTime=Math.max(Date.now(),lastSnapshotTime+1)).toISOString()
const nameFor=(prefix,time)=>prefix+'-'+time.replace(/[^0-9]/g,'')+'-'+crypto.randomUUID()+'.json'
const names=(entries,prefix)=>entries.filter(name=>name.startsWith(prefix+'-') && name.endsWith('.json')).sort().reverse()

function readChat(storage) {
  return Object.fromEntries(Object.entries(CHAT_KEYS).map(([key,name])=>[key,JSON.parse(readChatStorage(name,storage) ?? (key==='assistants' ? '[]' : '{}'))]))
}

function storageState(storage) {
  try { return JSON.parse(storage.getItem(STATUS_KEY) || 'null') } catch { return null }
}

function saveStatus(storage,binding,patch) {
  const prior=storageState(storage)
  try { centralSet(storage,STATUS_KEY,JSON.stringify({...(prior?.binding === binding ? prior : {}),...patch,binding})) } catch { /* output has already been verified */ }
  notify()
}

export async function capturePrivateMemory(db,storage=globalThis.localStorage) {
  const before=readChat(storage)
  const tables=await new Promise((resolve,reject)=>{
    const present=JOURNALED_TABLES.filter(name=>db.objectStoreNames.contains(name))
    const journal=db.objectStoreNames.contains(JOURNAL_META)
    if (!present.length) { resolve({tables:Object.fromEntries(JOURNALED_TABLES.map(name=>[name,[]])),checkpoint:0}); return }
    const tx=db.transaction(journal ? [...present,JOURNAL_META] : present)
    const data=Object.fromEntries(present.map(name=>[name,tx.objectStore(name).getAll()]))
    const head=journal ? tx.objectStore(JOURNAL_META).get('head') : null
    tx.oncomplete=()=>resolve({tables:Object.fromEntries(JOURNALED_TABLES.map(name=>[name,data[name]?.result || []])),checkpoint:head?.result || 0})
    tx.onabort=()=>reject(tx.error || new Error('不能读取一致的私有库快照'))
  })
  if (JSON.stringify(before) !== JSON.stringify(readChat(storage))) throw new Error('聊天记录正在更新，请稍后重试备份')
  return {...tables,chat:before}
}

async function writeVerified(bridge,binding,path,text,parse) {
  await bridge.write(binding,path,text)
  const actual=await bridge.read(binding,path)
  if (actual !== text) throw new Error('固定目录写入回读校验失败')
  return parse(actual)
}

async function prune(bridge,binding,prefix,keep) {
  const entries=names(await bridge.list(binding,'backups'),prefix)
  for (const name of entries.slice(keep)) await bridge.remove(binding,'backups/'+name)
}
async function pruneSnapshots(bridge,binding,keep=3) {
  const entries=names(await bridge.list(binding,'snapshots'),'snapshot')
  for (const name of entries.slice(keep)) await bridge.remove(binding,'snapshots/'+name)
}
async function pruneLogHeads(bridge,binding,epoch) {
  const heads=(await bridge.list(binding,'logs'))
    .filter(name=>name.startsWith('head-'+epoch+'-') && name.endsWith('.json'))
    .sort((a,b)=>Number(b.slice(('head-'+epoch+'-').length,-5))-Number(a.slice(('head-'+epoch+'-').length,-5)))
  for (const name of heads.slice(1)) await bridge.remove(binding,'logs/'+name)
}

function countData(payload) {
  return JOURNALED_TABLES.reduce((sum,name)=>sum+payload.tables[name].length,0) +
    Object.values(payload.chat.conversations).reduce((sum,list)=>sum+list.reduce((n,session)=>n+session.messages.length,0),0)
}

async function writeSnapshot(bridge,binding,snapshot,{preUpgrade=false}={}) {
  const text=JSON.stringify(snapshot)
  const verify=(path)=>writeVerified(bridge,binding,path,text,parseFixedSnapshot)
  const time=snapshot.createdAt
  if (preUpgrade) {
    await verify('backups/'+nameFor('pre_upgrade',time))
    await prune(bridge,binding,'pre_upgrade',1)
    return
  }
  await verify('snapshots/'+nameFor('snapshot',time))
  await verify('backups/'+nameFor('rolling',time))
  const previous=names(await bridge.list(binding,'backups'),'last_verified')[0]
  // A fresh reinstall must not replace a known-good nonempty anchor with an empty database.
  if (countData(snapshot.payload) || !previous) {
    await verify('backups/'+nameFor('last_verified',time))
    await prune(bridge,binding,'last_verified',1)
  }
  await prune(bridge,binding,'rolling',7)
  await pruneSnapshots(bridge,binding,3)
}

async function boundDirectory(bridge) {
  if (!bridge) throw new Error('当前使用应用私有存储')
  const status=await bridge.status()
  if (!status?.bound || !status.binding) throw new Error('固定目录尚未授权或已不可访问')
  return status
}

function outboxBatch(db) {
  return new Promise((resolve,reject)=>{
    const tx=db.transaction(OUTBOX)
    const read=tx.objectStore(OUTBOX).getAll(null,100)
    tx.oncomplete=()=>resolve(read.result)
    tx.onabort=()=>reject(tx.error || new Error('不能读取待导出日志'))
  })
}
function acknowledge(db,events) {
  return new Promise((resolve,reject)=>{
    const tx=db.transaction(OUTBOX,'readwrite')
    for (const event of events) tx.objectStore(OUTBOX).delete(event.seq)
    tx.oncomplete=()=>resolve()
    tx.onabort=()=>reject(tx.error || new Error('不能确认已导出日志'))
  })
}

async function recordChatJournal(db,epoch,chat,baseline=false) {
  const rows=chatJournalRows(chat)
  const keys={}
  for(const row of rows){keys[JSON.stringify(row.key)]=await sha256(JSON.stringify(row.value));await yieldToMain()}
  return new Promise((resolve,reject)=>{
    const tx=db.transaction([OUTBOX,JOURNAL_META],'readwrite')
    const meta=tx.objectStore(JOURNAL_META)
    const name='chat:'+epoch
    const read=meta.get(name)
    read.onsuccess=()=>{
      const previous=read.result || {}
      if (!baseline) {
        for (const row of rows) {
          const key=JSON.stringify(row.key)
          if (previous[key]!==keys[key]) enqueueJournalEvent(tx,epoch,'chat','put',row.key,row.value)
        }
        for (const key of Object.keys(previous)) if (!Object.hasOwn(keys,key)) enqueueJournalEvent(tx,epoch,'chat','delete',JSON.parse(key))
      }
      meta.put(keys,name)
    }
    tx.oncomplete=()=>resolve()
    tx.onabort=()=>reject(tx.error || new Error('聊天原文增量未写入'))
  })
}

async function compactFixedLogs(bridge,binding,epoch) {
  const entries=await bridge.list(binding,'logs')
  const dirs=entries.filter(name=>/^assistant-[a-f0-9]{32}$/.test(name))
  const byDir=new Map()
  let total=0
  for (const dir of dirs) {
    const files=(await bridge.list(binding,'logs/'+dir))
      .filter(name=>name.startsWith('events-'+epoch+'-') && name.endsWith('.jsonl'))
    byDir.set(dir,files); total+=files.length
  }
  if (total<=200) return 0
  let removed=0
  for (const [dir,files] of byDir) {
    if (files.length<=1) continue
    const events=[]
    for (const name of files) events.push(...await parseLogSegment(await bridge.read(binding,'logs/'+dir+'/'+name),epoch))
    events.sort((a,b)=>a.seq-b.seq)
    const unique=events.filter((event,index)=>index===0 || event.seq!==events[index-1].seq || JSON.stringify(event)!==JSON.stringify(events[index-1]))
    const chunks=[]; let chunk=[],bytes=0
    for (const event of unique) {
      const size=textEncoder.encode(JSON.stringify(event)).length
      if (chunk.length && bytes+size>1024*1024) { chunks.push(chunk); chunk=[]; bytes=0 }
      chunk.push(event); bytes+=size
    }
    if (chunk.length) chunks.push(chunk)
    const keep=new Set()
    for (const part of chunks) {
      const name='events-'+epoch+'-'+part[0].seq+'-'+part.at(-1).seq+'.jsonl'
      keep.add(name)
      if (!files.includes(name)) {
        await writeVerified(bridge,binding,'logs/'+dir+'/'+name,await createLogSegment(part),text=>parseLogSegment(text,epoch))
      }
    }
    for (const name of files) {
      if (!keep.has(name) && await bridge.remove(binding,'logs/'+dir+'/'+name)) removed++
    }
  }
  await pruneLogHeads(bridge,binding,epoch)
  return removed
}

async function flushBound(bridge,binding,db,epoch) {
  let written=0
  for (let pass=0;pass<8;pass++) {
    const batch=await outboxBatch(db)
    if (!batch.length) break
    await publishAlbumOriginals(bridge,binding,batch.filter(row=>row.table==='albums'&&row.operation==='put').map(row=>row.value),db)
    const groups=new Map()
    for (const event of batch) {
      const scope=JSON.stringify([event.epoch,...event.key.slice(0,4)])
      const group=groups.get(scope) || []
      group.push(event)
      groups.set(scope,group)
    }
    for (const group of groups.values()) {
      // Keep single segments small and names deterministic across retries.
      const scopeName='assistant-'+(await sha256(JSON.stringify(group[0].key.slice(0,4)))).slice(0,32)
      const chunks=[]
      let chunk=[], bytes=0
      for (const event of group) {
        const size=textEncoder.encode(JSON.stringify(event)).length
        if (chunk.length && bytes+size>1024*1024) { chunks.push(chunk); chunk=[]; bytes=0 }
        chunk.push(event); bytes+=size
      }
      if (chunk.length) chunks.push(chunk)
      for (const events of chunks) {
        const first=events[0], last=events.at(-1)
        if (first.epoch !== epoch) throw new Error('待导出日志属于另一绑定，请先恢复原目录访问')
        const path='logs/'+scopeName+'/events-'+epoch+'-'+first.seq+'-'+last.seq+'.jsonl'
        await writeVerified(bridge,binding,path,await createLogSegment(events),text=>parseLogSegment(text,epoch))
      }
    }
    const through=batch.at(-1).seq
    const head={epoch,through}
    const manifest=JSON.stringify({...head,checksum:await sha256(JSON.stringify(head))})
    await writeVerified(bridge,binding,'logs/head-'+epoch+'-'+through+'.json',manifest,JSON.parse)
    await pruneLogHeads(bridge,binding,epoch)
    await acknowledge(db,batch)
    written+=batch.length
  }
  return written
}

export async function fixedDirectoryStatus({bridge=memoryDirectoryBridge(),storage=globalThis.localStorage}={}) {
  if (!bridge) return {available:false,bound:false}
  const status=await bridge.status()
  const state=directoryState(storage)
  const saved=storageState(storage)
  const hasBackups=status.bound && state?.binding!==status.binding
    ? (await bridge.list(status.binding,'backups')).some(name=>/^(?:rolling|last_verified|pre_upgrade)-.*\.json$/.test(name)) ||
      (await bridge.list(status.binding,'snapshots')).some(name=>/^snapshot-.*\.json$/.test(name))
    : undefined
  return {available:true,...status,hasBackups,active:status.bound && state?.binding === status.binding, needsBaseline:state?.binding === status.binding && !!state?.needsBaseline,
    ...(saved?.binding === status.binding ? {lastBackup:saved.lastBackup,error:saved.error} : {})}
}

export async function bindFixedDirectory({bridge=memoryDirectoryBridge()}={}) {
  if (!bridge) throw new Error('浏览器使用私有存储')
  const result=await bridge.bind()
  notify()
  return result
}

let lastFlushedChatRef=null,lastFlushedAssistantsRaw=null,lastFlushedActiveRaw=null,lastFlushedEpoch=''
export function flushFixedDirectory({bridge=memoryDirectoryBridge(),storage=globalThis.localStorage,db}={}) {
  return serialized(async()=>{
    if (centralWriteError(storage)) return 0 // 混合状态不导出增量日志拼代
    const state=directoryState(storage)
    if (!bridge || !state || state.needsBaseline) return 0
    const status=await bridge.status()
    if (!status?.bound || state.binding !== status.binding) return 0
    try {
      db ??= await warmupLocalMemory()
      // 225：聊天对象引用+助手小键都没变就跳过全聊天 stringify/parse/
      // 逐会话哈希（旧实现每 20s 全量来一遍）；记忆 outbox 仍照常导出。
      const chatRef=currentLargeChats()?.conversations
      const assistantsRaw=storage.getItem(CHAT_KEYS.assistants)
      const activeRaw=storage.getItem(CHAT_KEYS.activeConversationIds)
      if(!chatRef||chatRef!==lastFlushedChatRef||assistantsRaw!==lastFlushedAssistantsRaw||activeRaw!==lastFlushedActiveRaw||state.epoch!==lastFlushedEpoch){
        await recordChatJournal(db,state.epoch,readChat(storage))
        lastFlushedChatRef=chatRef;lastFlushedAssistantsRaw=assistantsRaw;lastFlushedActiveRaw=activeRaw;lastFlushedEpoch=state.epoch
      }
      const count=await flushBound(bridge,status.binding,db,state.epoch)
      await compactFixedLogs(bridge,status.binding,state.epoch)
      if (count) saveStatus(storage,status.binding,{error:null})
      return count
    } catch(error) {
      saveStatus(storage,status.binding,{error:error.message || '增量日志暂未导出'})
      return 0
    }
  })
}

export function saveFixedDirectory({bridge=memoryDirectoryBridge(),storage=globalThis.localStorage,db,manual=false,preUpgrade=false}={}) {
  return serialized(async()=>{
    // 残留 journal 期间不把可能混合的状态存成已验证快照/基线；
    // 先重做完整恢复或确认放弃，再备份。升级前 checkpoint 同理
    // 拒绝（调用方明示），不拿混合状态当升级保险。
    centralAssertNoLeftover(storage,'固定目录备份')
    if (!bridge) return null
    const existing=directoryState(storage)
    if (!manual && !existing) return null
    const status=await boundDirectory(bridge)
    if (existing?.binding !== status.binding && !manual) return null
    db ??= await warmupLocalMemory()
    if (existing?.binding !== status.binding && existing && (await outboxBatch(db)).length) throw new Error('原目录还有待导出的日志，请先绑定原目录')
    const state=existing?.binding === status.binding ? existing : {binding:status.binding,epoch:crypto.randomUUID(),needsBaseline:true}
    if (!preUpgrade) centralSet(storage,DIRECTORY_STATE_KEY,JSON.stringify(state))
    const pending=storage.getItem(CHECKPOINT_KEY)
    try {
      if (!preUpgrade && !state.needsBaseline) await recordChatJournal(db,state.epoch,readChat(storage))
      const {tables,chat,checkpoint}=await capturePrivateMemory(db,storage)
      if (!preUpgrade && state.needsBaseline && !countData({tables,chat})) {
        const anchor=names(await bridge.list(status.binding,'backups'),'last_verified')[0]
        if (anchor) {
          const prior=await parseFixedSnapshot(await bridge.read(status.binding,'backups/'+anchor)).catch(()=>null)
          if (prior && countData(prior.payload)) throw new Error('当前库为空，固定目录已有数据，请先恢复')
        }
      }
      const snapshot=await createFixedSnapshot({tables,chat},{appVersion:appVersion(),createdAt:clock(),storageVersion:db.version,epoch:state.epoch,checkpoint})
      await publishAlbumOriginals(bridge,status.binding,tables.albums,db)
      await writeSnapshot(bridge,status.binding,snapshot,{preUpgrade})
      saveStatus(storage,status.binding,{lastBackup:snapshot.createdAt,error:null})
      if (!preUpgrade) {
        if (state.needsBaseline) await recordChatJournal(db,state.epoch,chat,true)
        if (state.needsBaseline) centralSet(storage,DIRECTORY_STATE_KEY,JSON.stringify({...state,needsBaseline:false}))
        await flushBound(bridge,status.binding,db,state.epoch)
        if (pending && storage.getItem(CHECKPOINT_KEY)===pending) centralRemove(storage,CHECKPOINT_KEY)
      }
      return snapshot
    } catch(error) {
      saveStatus(storage,status.binding,{error:error.message || '固定目录备份未完成'})
      throw error
    }
  })
}

async function readRestoreLogs(bridge,binding,snapshot) {
  const events=[]
  const epoch=snapshot.epoch
  const prefix='events-'+epoch+'-'
  const entries=await bridge.list(binding,'logs')
  const heads=entries.filter(name=>name.startsWith('head-'+epoch+'-') && name.endsWith('.json'))
    .map(name=>({name,seq:Number(name.slice(('head-'+epoch+'-').length,-5))})).sort((a,b)=>b.seq-a.seq)
  let through=snapshot.checkpoint
  if (heads[0]?.seq>through) {
    const {checksum,...head}=JSON.parse(await bridge.read(binding,'logs/'+heads[0].name))
    if (head.epoch!==epoch || head.through!==heads[0].seq || checksum!==await sha256(JSON.stringify(head))) throw new Error('增量日志提交标记无效')
    through=head.through
  }
  const dirs=entries.filter(name=>/^assistant-[a-f0-9]{32}$/.test(name))
  for (const dir of dirs) {
    for (const name of await bridge.list(binding,'logs/'+dir)) {
      if (!name.startsWith(prefix) || !name.endsWith('.jsonl')) continue
      const [start,end]=name.slice(prefix.length,-6).split('-').map(Number)
      if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start<1 || end<start) throw new Error('增量日志编号无效')
      if (end<=snapshot.checkpoint || start>through) continue
      const records=await parseLogSegment(await bridge.read(binding,'logs/'+dir+'/'+name),epoch)
      if (records[0].seq!==start || records.at(-1).seq!==end) throw new Error('增量日志文件编号和内容不一致')
      for (const record of records) {
        const scopeName='assistant-'+(await sha256(JSON.stringify(record.key.slice(0,4)))).slice(0,32)
        if (scopeName!==dir) throw new Error('增量日志助手目录不匹配')
        if (record.seq<=through) events.push(record)
      }
    }
  }
  if (through>snapshot.checkpoint && !events.some(event=>event.seq===through)) throw new Error('最新已提交日志缺失')
  return replayFixedLogs(snapshot,events)
}

export async function findFixedRestore({bridge=memoryDirectoryBridge()}={}) {
  const {binding,path}=await boundDirectory(bridge)
  const rolling=await bridge.list(binding,'backups')
  const snapshots=await bridge.list(binding,'snapshots')
  const sequence=file=>file.match(/-(\d{17})-/)?.[1] || ''
  const recent=[...names(rolling,'rolling').map(name=>'backups/'+name),...names(snapshots,'snapshot').map(name=>'snapshots/'+name)]
    .sort((a,b)=>sequence(b).localeCompare(sequence(a)))
  const options=[...recent,...names(rolling,'last_verified').map(name=>'backups/'+name),...names(rolling,'pre_upgrade').map(name=>'backups/'+name)]
  if (!options.length) throw new Error('固定目录没有栖间记忆备份')
  let failure
  for (const file of options) {
    try {
      const snapshot=await parseFixedSnapshot(await bridge.read(binding,file))
      if (snapshot.storageVersion > MEMORY_DB_VERSION) throw new Error('备份来自更新版本，请升级栖间再恢复')
      const payload=await readRestoreLogs(bridge,binding,snapshot)
      return {binding,path,file,checksum:snapshot.checksum,createdAt:snapshot.createdAt,payload,preserveAlbums:snapshot.storageVersion<6}
    } catch(error) { failure ??= error }
  }
  throw new Error('没有可恢复的校验通过备份。'+(failure?.message || ''))
}

function installFixedRows(db,payload,directory,scopes,assets,preserveAlbums) {
  return new Promise((resolve,reject)=>{
    const tx=db.transaction([...JOURNALED_TABLES,'albumAssets',OUTBOX,JOURNAL_META],'readwrite')
    let failure
    for (const name of JOURNALED_TABLES) {
      const store=tx.objectStore(name)
      if(name==='albums'&&preserveAlbums){for(const row of payload.tables.albums)store.put(row);continue}
      const cursor=store.openKeyCursor()
      cursor.onsuccess=()=>{
        const current=cursor.result
        if(current){
          if(scopes.has(JSON.stringify(current.primaryKey.slice(0,4)))) store.delete(current.primaryKey)
          current.continue();return
        }
        for(const row of payload.tables[name]||[])store.add(name==='dreamJobs'&&row.status==='running'?{...row,status:'queued',leaseUntil:0,retryAt:0}:row)
      }
    }
    for(const asset of assets)tx.objectStore('albumAssets').put(asset)
    const outbox=tx.objectStore(OUTBOX)
    const pending=outbox.openCursor()
    pending.onsuccess=()=>{
      const event=pending.result
      if(!event)return
      if(!scopes.has(JSON.stringify(event.value.key.slice(0,4)))) {
        failure=new Error('其他分区有尚未导出的变更，请先备份当前目录')
        tx.abort()
        return
      }
      event.delete()
      event.continue()
    }
    tx.objectStore(JOURNAL_META).put({chat:payload.chat,directory,committed:true},RESTORE_KEY)
    tx.oncomplete=()=>resolve()
    tx.onabort=()=>reject(failure || tx.error || new Error('恢复事务已回滚'))
  })
}

// 旧固定目录快照的 items/画像/controls 改道 core（墓碑 honor），
// 不落回旧表；新快照无 legacy 表时无事发生。
function migrateFixedLegacyToCore(payload, storage) {
  const tables = payload.tables || {}
  const items = Array.isArray(tables.items) ? tables.items : []
  const controls = Array.isArray(tables.memoryControls) ? tables.memoryControls : []
  const traitRows = [...(tables.userProfiles||[]), ...(tables.assistantProfiles||[]), ...(tables.procedures||[])]
  const relationRows = Array.isArray(tables.memoryRelations) ? tables.memoryRelations : []
  if (!items.length && !controls.length && !traitRows.length && !relationRows.length) return { migrated: 0, conflicts: [] }
  const perPerson = new Map()
  const bucket = person => {
    if (!perPerson.has(person)) perPerson.set(person, { entries: [], traits: [], relations: [], destroyedIds: [], destroyedPrints: [] })
    return perPerson.get(person)
  }
  for (const row of items) if (row && typeof row === 'object') bucket(row.person || row.assistantId || 'assistant-unknown').entries.push(row)
  for (const row of traitRows) if (row && typeof row === 'object') bucket(row.assistantId || row.person || 'assistant-unknown').traits.push(row)
  for (const row of relationRows) if (row && typeof row === 'object') bucket(row.assistantId || row.person || 'assistant-unknown').relations.push(row)
  for (const row of controls) {
    const marker = memoryTombstoneOf(row)
    if (!marker) continue
    const b = bucket(marker.person || marker.assistantId || row.assistantId || 'assistant-unknown')
    if (marker.id) b.destroyedIds.push(marker.id)
    if (Array.isArray(marker.prints)) b.destroyedPrints.push(...marker.prints)
  }
  let migrated = 0; const conflicts = []
  for (const [person, b] of perPerson) {
    const result = migrateLegacyToCore({ entries: b.entries, traits: b.traits, relations: b.relations, destroyedIds: b.destroyedIds, destroyedPrints: b.destroyedPrints, existing: readCoreState(person, storage) })
    saveCoreState(person, result.state, storage)
    migrated += b.entries.length; conflicts.push(...result.conflicts)
  }
  if (migrated || conflicts.length) console.warn('[fixed] 旧固定目录记忆已迁入 core：' + migrated + ' 条，冲突 ' + conflicts.length)
  return { migrated, conflicts }
}

async function writeRestoredChat(storage,chat) {
  const values=Object.fromEntries(Object.entries(CHAT_KEYS).map(([key,name])=>[name,JSON.stringify(chat[key])]))
  values['ai-home.restorePending']='1'
  values['ai-home.messages']='{}'
  // Old local snapshots cannot reintroduce chats removed by restoration.
  const snapshot=JSON.parse(storage.getItem('ai-home.local.state') || '{}')
  delete snapshot.conversations
  delete snapshot.messages
  delete snapshot.activeConversationIds
  values['ai-home.local.state']=JSON.stringify({...snapshot,assistants:chat.assistants})
  const previous=Object.fromEntries(Object.keys(values).map(key=>[key,storage.getItem(key)]))
  const prepared=await applyLargeChatRestore(storage,values,true)
  async function rollback() {
    await prepared.rollback?.()
    for (const [key,value] of Object.entries(previous)) {
      if(prepared.rollback&&(key===CHAT_KEYS.conversations||key===CHAT_KEYS.activeConversationIds||key==='ai-home.messages'))continue
      if(prepared.rollback&&key==='ai-home.local.state'&&value){const v=JSON.parse(value);delete v.conversations;delete v.messages;delete v.activeConversationIds;centralSet(storage,key,JSON.stringify(v),{bypass:'rollback'});continue}
      if (value==null) centralRemove(storage,key,{bypass:'rollback'})
      else centralSet(storage,key,value,{bypass:'rollback'})
    }
  }
  // 快照大字段在 IndexedDB 时同步清聊天副本，防合并复活被恢复删除的聊天。
  await purgeStateHeavyFields(['conversations','messages','activeConversationIds'])
  try {
    centralSet(storage,'ai-home.local.state',prepared.values['ai-home.local.state'],{bypass:'restore'})
    for (const [key,value] of Object.entries(prepared.values)) if (key!=='ai-home.local.state') centralSet(storage,key,value,{bypass:'restore'})
  }
  catch { await rollback(); throw new Error('私人聊天存储空间不足，原有数据已保留') }
  return rollback
}

async function pendingChat(db,action='read',value) {
  return new Promise((resolve,reject)=>{
    const tx=db.transaction(JOURNAL_META,action !== 'read' ? 'readwrite' : 'readonly')
    const store=tx.objectStore(JOURNAL_META)
    const request=action === 'clear' ? store.delete(RESTORE_KEY) : action === 'write' ? store.put(value,RESTORE_KEY) : store.get(RESTORE_KEY)
    tx.oncomplete=()=>resolve(request.result)
    tx.onabort=()=>reject(tx.error || new Error('恢复聊天索引失败'))
  })
}

export async function resumeFixedRestore(storage=globalThis.localStorage,db) {
  db ??= await warmupLocalMemory()
  const pending=await pendingChat(db)
  if (pending?.committed) {
    // 写失败直接抛、pending 保留，下次启动再补（不拼代、不丢标记）。
    await writeRestoredChat(storage,pending.chat)
    if (pending.directory) centralSet(storage,DIRECTORY_STATE_KEY,JSON.stringify(pending.directory),{bypass:'restore'})
  }
  else if (pending?.previous) {
    for (const [key,value] of Object.entries(pending.previous)) {
      if (value===null) centralRemove(storage,key,{bypass:'rollback'})
      else centralSet(storage,key,value,{bypass:'rollback'})
    }
  }
  if (pending) await pendingChat(db,'clear')
  centralRemove(storage,FIXED_RESTORE_PENDING,{bypass:'restore'})
  return Boolean(pending)
}

function mergeRestoreChat(current,incoming,scopes) {
  const nativeScope=(scope)=>scope[0]===MEMORY_PARTITION.workspaceId && scope[1]===MEMORY_PARTITION.userId && scope[3]===MEMORY_PARTITION.personaVersion
  const people=new Set([...scopes.values()].filter(nativeScope).map(scope=>scope[2]))
  const keep=object=>Object.fromEntries(Object.entries(object).filter(([person])=>!people.has(person)))
  return {assistants:[...current.assistants.filter(row=>!people.has(row.id)),...incoming.assistants],
    conversations:{...keep(current.conversations),...incoming.conversations},
    activeConversationIds:{...keep(current.activeConversationIds),...incoming.activeConversationIds}}
}

export function applyFixedRestore(candidate,{bridge=memoryDirectoryBridge(),storage=globalThis.localStorage,db,verify}={}) {
  return serialized(async()=>{
    // 固定目录恢复只覆盖记忆+聊天（partial scope），不能清备份
    // 恢复的残留 journal；journal 期间叠加恢复只会更拼代。先在
    // 备份中心重做完整恢复或确认放弃，再走固定目录恢复。
    centralAssertNoLeftover(storage,'固定目录恢复')
    const latest=await findFixedRestore({bridge})
    if (latest.binding!==candidate.binding || latest.file!==candidate.file || latest.checksum!==candidate.checksum ||
        JSON.stringify(latest.payload)!==JSON.stringify(candidate.payload)) throw new Error('备份或增量日志已改变，请重新确认恢复')
    validateFixedPayload(latest.payload)
    if (verify && !verify()) throw new Error('聊天仍在写入，请稍后恢复')
    db ??= await warmupLocalMemory()
    if (verify && !verify()) throw new Error('聊天仍在写入，请稍后恢复')
    const scopes=fixedPayloadScopes(latest.payload)
    const payload={...latest.payload,chat:mergeRestoreChat(readChat(storage),latest.payload.chat,scopes)}
    const assets=[]
    for(const row of payload.tables.albums) assets.push({...row,blob:await fetchAlbumOriginal(bridge,latest.binding,row)})
    if (verify && !verify()) throw new Error('聊天仍在写入，请稍后恢复')
    const previous=Object.fromEntries([...Object.values(CHAT_KEYS),'ai-home.restorePending','ai-home.messages','ai-home.local.state'].map(key=>[key,storage.getItem(key)]))
    centralSet(storage,FIXED_RESTORE_PENDING,'1')
    await pendingChat(db,'write',{previous})
    const state={binding:latest.binding,epoch:crypto.randomUUID(),needsBaseline:true}
    // 拼代自愈顺序：先装记忆表（单事务原子，事务内同时把 pending 换成
    // committed+待写聊天），再写聊天。任一时刻被杀都可自愈：
    // - 装表事务未提交：记忆/聊天都是旧代，pending=previous，resume 回滚本地键；
    // - 装表已提交、聊天未写完：pending=committed，resume 补写新聊天。
    // 旧顺序先写聊天再装表，被杀后新聊天+旧记忆拼代且 pending 只存本地
    // 旧值、大聊天 IDB 回不去。
    let installed=false
    try {
      await installFixedRows(db,payload,state,scopes,assets,latest.preserveAlbums)
      installed=true
      migrateFixedLegacyToCore(payload, storage)
      try { await writeRestoredChat(storage,payload.chat) }
      catch { await writeRestoredChat(storage,payload.chat) }
    } catch(error) {
      if (!installed) {
        await pendingChat(db,'clear')
        centralRemove(storage,FIXED_RESTORE_PENDING,{bypass:'restore'})
        throw error
      }
      // 记忆已是新代、聊天没写完：保留 committed pending 与标记，
      // 下次启动 resumeFixedRestore 补写聊天，不清、不装成功。
      throw new Error('记忆已恢复，聊天尚未写完（'+String(error?.message||error)+'）；请重启栖间，启动时会自动补完，不要清除数据', {cause:error})
    }
    centralSet(storage,DIRECTORY_STATE_KEY,JSON.stringify(state))
    await pendingChat(db,'clear')
    centralRemove(storage,FIXED_RESTORE_PENDING,{bypass:'restore'})
    saveStatus(storage,latest.binding,{lastBackup:latest.createdAt,error:null})
    return true
  })
}

function openExistingMemory(indexed) {
  return new Promise((resolve,reject)=>{
    const request=indexed.open(MEMORY_DATABASE)
    let absent=false
    request.onupgradeneeded=event=>{if (event.oldVersion===0) { absent=true; request.transaction.abort() }}
    request.onsuccess=()=>resolve(request.result)
    request.onerror=()=>absent ? resolve(null) : reject(request.error)
    request.onblocked=()=>reject(new Error('另一个窗口正在使用旧记忆库'))
  })
}

export async function checkpointBeforeMemoryUpgrade({bridge=memoryDirectoryBridge(),storage=globalThis.localStorage,indexed=globalThis.indexedDB}={}) {
  if (!bridge || !indexed) return
  const state=directoryState(storage)
  if (!state) return
  const status=await bridge.status()
  if (!status?.bound || status.binding!==state.binding) return
  const db=await openExistingMemory(indexed)
  if (!db) return
  try {
    if (db.version>=MEMORY_DB_VERSION || db.version<2) return
    const {tables,chat,checkpoint}=await capturePrivateMemory(db,storage)
    const snapshot=await createFixedSnapshot({tables,chat},{appVersion:appVersion(),createdAt:clock(),storageVersion:db.version,epoch:state.epoch,checkpoint})
    await writeSnapshot(bridge,status.binding,snapshot,{preUpgrade:true})
  } catch(error) {
    saveStatus(storage,status.binding,{error:'升级前备份失败：'+error.message})
    throw error
  } finally { db.close() }
}

export function scheduleFixedCheckpoint({storage=globalThis.localStorage,...options}={}) {
  const state=directoryState(storage)
  if (!state) return Promise.resolve(null)
  centralAssertNoLeftover(storage,'固定目录备份')
  centralSet(storage,CHECKPOINT_KEY,state.epoch+':'+crypto.randomUUID())
  return saveFixedDirectory({storage,...options})
}

export async function maintainFixedDirectory({storage=globalThis.localStorage,...options}={}) {
  const state=directoryState(storage)
  if (!state) return 0
  if (state.needsBaseline || storage.getItem(CHECKPOINT_KEY)?.startsWith(state.epoch+':')) return saveFixedDirectory({storage,...options})
  const saved=storageState(storage)
  const lastBackup=saved?.binding===state.binding ? Date.parse(saved.lastBackup || '') : NaN
  const attemptKey='ai-home.fixedCheckpointAttempt'
  const lastAttempt=Number(storage.getItem(attemptKey)) || 0
  if ((!Number.isFinite(lastBackup) || Date.now()-lastBackup>=24*60*60*1000) && Date.now()-lastAttempt>=24*60*60*1000) {
    try { centralSet(storage,attemptKey,String(Date.now())) } catch {}
    return saveFixedDirectory({storage,...options})
  }
  return flushFixedDirectory({storage,...options})
}
