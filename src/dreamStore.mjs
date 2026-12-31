import { warmupLocalMemory } from './memoryDatabase.mjs'
import { MEMORY_SCOPE, memoryScope } from './memorySchema.mjs'
import { literaryNote, DREAM_MAX_DAILY_ATTEMPTS } from './dreamRules.mjs'
import { centralAssertNoLeftover } from './centralWriteGate.mjs'

// 夜梦存储：只剩 dreamJobs/dreamNotes。画像/关系/旧记忆表已退役，
// 旧表数据由 memoryCoreStore 一次性迁移进 core 后清理，停写停读。
export const DREAM_TABLES = ['dreamJobs','dreamNotes']
const partitionFields = scope => Object.fromEntries(MEMORY_SCOPE.map((name,index)=>[name,scope[index]]))

export async function dreamTransaction(person, names, operation, db, partition) {
  // 写闸（接缝 P1-5）：夜梦写入口（claim/queue/complete/销毁擦除）
  // 与相册等 IDB 域一致，恢复三窗口期间明示拒绝不拼代；只读
  // operation 为空不拦，恢复自身走 restoreDreamData 不受此拦。
  if (operation) centralAssertNoLeftover(typeof localStorage !== 'undefined' ? localStorage : null, '夜梦写入')
  db ??= await warmupLocalMemory()
  const scope = memoryScope(person,partition)
  return new Promise((resolve,reject)=>{
    const tx=db.transaction(names,operation ? 'readwrite' : 'readonly')
    const tables=Object.fromEntries(names.map(name=>[name,tx.objectStore(name)]))
    const data={}
    let waiting=names.length, result, failed
    for (const [name,table] of Object.entries(tables)) {
      const read=name === 'emotionStates'
        ? table.index('scopeByTurn').getAll(IDBKeyRange.bound([...scope,0],[...scope,Number.MAX_SAFE_INTEGER]))
        : name === 'memoryControls'
        ? table.getAll(IDBKeyRange.bound([...scope,'source:'],[...scope,'source:\uffff']))
        : table.index('scope').getAll(scope)
      read.onsuccess=()=>{
        data[name]=read.result
        if (--waiting) return
        try { result=operation ? operation(data,tables,partitionFields(scope)) : data }
        catch(error) { failed=error; tx.abort() }
      }
    }
    tx.oncomplete=()=>resolve(result)
    tx.onabort=()=>reject(failed || tx.error || new Error('记忆整理事务失败'))
  })
}

export async function readDreamDashboard(person, db, partition, full=false) {
  const rows=await dreamTransaction(person,DREAM_TABLES,undefined,db,partition)
  return {
    jobs:rows.dreamJobs.sort((a,b)=>b.updatedAt-a.updatedAt).slice(0,12),
    notes:rows.dreamNotes.filter(note=>note.nonFactual === true).sort((a,b)=>b.createdAt-a.createdAt).slice(0,full ? undefined : 20),
  }
}

/** The mood board needs a single literary note, not the private profile tables. */
export async function readLatestDreamNote(person,db,partition) {
  if(!person)return null
  const {dreamNotes}=await dreamTransaction(person,['dreamNotes'],undefined,db,partition)
  return dreamNotes.reduce((latest,note)=>note.nonFactual===true&&Number.isFinite(note.createdAt)&&
    (!latest||note.createdAt>latest.createdAt)?note:latest,null)
}

export async function readDreamJobs(person,db,partition) {
  const {dreamJobs}=await dreamTransaction(person,['dreamJobs'],undefined,db,partition)
  return dreamJobs
}

export async function claimDreamJob(person, {id,owner,now,scheduleDay,sourceCursor,skipRepeatedSource=false,isolatePending=false}, db, partition) {
  return dreamTransaction(person,['dreamJobs'],(rows,tables,scope)=>{
    if (rows.dreamJobs.some(row=>row.status === 'running' && row.leaseUntil > now)) return null
    const pending=scheduleDay||isolatePending?null:rows.dreamJobs.filter(row=>!row.scheduleDay&&row.status!=='success').sort((a,b)=>a.createdAt-b.createdAt)[0]
    if(skipRepeatedSource&&sourceCursor&&rows.dreamJobs.some(row=>row.status==='success'&&row.sourceCursor===sourceCursor))return null
    const existing=pending || rows.dreamJobs.find(row=>row.id===id)
    if (existing?.status==='success') return null
    if(scheduleDay&&((existing?.attempts||0)>=DREAM_MAX_DAILY_ATTEMPTS||
      (existing?.status==='queued'&&existing.retryAt>now)||
      (sourceCursor&&rows.dreamJobs.some(row=>row.status==='success'&&row.sourceCursor===sourceCursor))))return null
    const job={...scope,id:existing?.id ?? id,owner,createdAt:existing?.createdAt ?? now,updatedAt:now,status:'running',
      attempts:(existing?.attempts || 0)+1,leaseUntil:now+120000,...(scheduleDay?{scheduleDay}:{}),...(sourceCursor?{sourceCursor}:{})}
    tables.dreamJobs.put(job)
    return job
  },db,partition)
}

export async function queueDreamJob(person,job,{reason,now,retryAt},db,partition) {
  return dreamTransaction(person,['dreamJobs'],(rows,tables)=>{
    const stored=rows.dreamJobs.find(row=>row.id === job.id)
    if (stored?.owner !== job.owner || stored.status !== 'running') return false
    tables.dreamJobs.put({...stored,status:'queued',mode:'offline',reason,updatedAt:now,retryAt})
    return true
  },db,partition)
}

export async function completeNightDreamNote(person,job,{dream,materialRefs,day,now},db,partition){
  return dreamTransaction(person,['dreamJobs','dreamNotes'],(rows,tables,scope)=>{
    const stored=rows.dreamJobs.find(row=>row.id===job.id)
    if(stored?.owner!==job.owner||stored.status!=='running')return false
    const note=literaryNote(dream)
    if(!note)return false
    // 梦与记忆隔离：只写 dreamNotes（nonFactual），不写 items/画像，不提炼。
    // 素材关联只留引用（不存原文副本）；来源会话已销毁的引用剔除。
    const refs=(Array.isArray(materialRefs)?materialRefs:[])
      .filter(ref=>ref&&typeof ref.id==='string')
      .slice(0,24)
    tables.dreamNotes.put({...scope,id:job.id,...note,kind:'night-dream',createdAt:now,
      ...(day?{dreamDay:day}:{}),materialRefs:refs,relations:[]})
    tables.dreamJobs.put({...stored,status:'success',mode:'night-dream',
      reason:'昨夜的梦已记下；梦境为虚构，不进记忆检索、不提炼成事实。',
      updatedAt:now,counts:{merged:0,observed:0,linked:0},summaryCount:0,traitCount:0,dreamSaved:true})
    return true
  },db,partition)
}

export async function restoreDreamData(data, db, { replace = false } = {}) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('做梦备份格式无效')
  const entries=[]
  const seen=new Set()
  for (const name of DREAM_TABLES) {
    if (!Object.hasOwn(data,name)) continue
    if (!Array.isArray(data[name])) throw new Error('做梦备份条目无效')
    for (const row of data[name]) {
      const key=[...MEMORY_SCOPE,'id'].map(field=>row?.[field])
      if (!key.every(value=>typeof value === 'string' && value)) throw new Error('做梦备份分区无效')
      const fingerprint=JSON.stringify([name,key])
      if (seen.has(fingerprint)) throw new Error('做梦备份编号重复')
      seen.add(fingerprint)
      if (name === 'dreamNotes' && (row.nonFactual !== true || !literaryNote(row))) throw new Error('梦境备份必须明确标记为虚构')
      entries.push({name,key,row:name === 'dreamJobs' && row.status === 'running' ? {...row,status:'queued',retryAt:0,owner:null,leaseUntil:0} : row})
    }
  }
  db ??= await warmupLocalMemory()
  function change(rows,rollback) {
    return new Promise((resolve,reject)=>{
      const tx=db.transaction(DREAM_TABLES,'readwrite')
      const changed=[]
      let failure
      for (const entry of rows) {
        const table=tx.objectStore(entry.name)
        const read=table.get(entry.key)
        read.onsuccess=()=>{
          const current=read.result
          if (rollback) {
            if (JSON.stringify(current) !== JSON.stringify(entry.row)) { failure=new Error('做梦数据恢复期间发生变化'); tx.abort(); return }
            if (entry.previous) table.put(entry.previous)
            else table.delete(entry.key)
          } else if (!current || replace || (current.updatedAt || current.createdAt || 0) < (entry.row.updatedAt || entry.row.createdAt || 0)) {
            table.put(entry.row)
            changed.push({...entry,previous:current})
          }
        }
      }
      tx.oncomplete=()=>resolve(changed)
      tx.onabort=()=>reject(failure || tx.error || new Error('做梦数据恢复失败'))
    })
  }
  let changes=await change(entries,false)
  if (replace) {
    // 回到那一天：备份里没有的梦记/画像/关系行删掉（带回滚捕获）。
    // 只删备份里出现过的表，缺段的表不动（旧备份不冒充完整）。
    const presentTables = new Set(entries.map(entry => entry.name))
    for (const name of DREAM_TABLES) if (Object.hasOwn(data, name)) presentTables.add(name)
    const deletions = await new Promise((resolve,reject)=>{
      const tx=db.transaction(DREAM_TABLES,'readwrite')
      const changed=[]; let failure
      const incomingKeys=new Set(entries.map(entry=>entry.name+'\0'+JSON.stringify(entry.key)))
      for (const name of presentTables) {
        const read=tx.objectStore(name).getAll()
        read.onsuccess=()=>{
          for (const row of read.result||[]) {
            const key=[...MEMORY_SCOPE,'id'].map(field=>row[field])
            if (incomingKeys.has(name+'\0'+JSON.stringify(key))) continue
            changed.push({name,key,row:undefined,previous:row})
            tx.objectStore(name).delete(key)
          }
        }
      }
      tx.oncomplete=()=>resolve(changed)
      tx.onabort=()=>reject(failure||tx.error||new Error('做梦数据回滚式恢复失败'))
    })
    changes=[...changes,...deletions]
  }
  return ()=>change(changes,true)
}
