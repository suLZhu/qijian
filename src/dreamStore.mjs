import { journalStore, journalStores } from './memoryJournal.mjs'
import { warmupLocalMemory } from './memoryDatabase.mjs'
import { MEMORY_SCOPE, memoryScope, normalizeMemory, reviseMemory, memoryIdempotencyKey } from './memorySchema.mjs'
import { consolidationDecision, traitEvidence, validateEvidence, literaryNote, EXPLICIT_BOUNDARY, DREAM_MAX_DAILY_ATTEMPTS } from './dreamRules.mjs'
import { hasUnresolvedMemoryWork } from './memoryWorkState.mjs'
import { isPrivateMemory } from './memoryPrivacy.mjs'

const stores = {user:'userProfiles',assistant:'assistantProfiles',relationship:'procedures'}
export const DREAM_TABLES = ['dreamJobs','memoryRelations','dreamNotes',...Object.values(stores)]
const traits = rows => Object.values(stores).flatMap(name=>rows[name] || [])
const partitionFields = scope => Object.fromEntries(MEMORY_SCOPE.map((name,index)=>[name,scope[index]]))

export async function dreamTransaction(person, names, operation, db, partition) {
  db ??= await warmupLocalMemory()
  const scope = memoryScope(person,partition)
  return new Promise((resolve,reject)=>{
    const tx=db.transaction(operation ? journalStores(names) : names,operation ? 'readwrite' : 'readonly')
    const tables=Object.fromEntries(names.map(name=>[name,operation ? journalStore(tx,name) : tx.objectStore(name)]))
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
    traits:traits(rows).filter(row=>full || !row.deletedAt),
    relations:rows.memoryRelations.sort((a,b)=>b.updatedAt-a.updatedAt).slice(0,full ? undefined : 50),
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

function itemEvidence(item) {
  const sessionId=item.source?.sessionId || item.sourceConversationId
  const refs=sessionId ? [item.source?.startMessageId,item.source?.endMessageId,...(item.sourceMessageIds || [])].filter(Boolean).map(id=>({sessionId,id})) : []
  return [...new Map([...refs,...(item.evidenceRefs || [])].map(ref=>[JSON.stringify([ref.sessionId,ref.id]),ref])).values()]
}

function applyConsolidation(proposals,items,table,relations,scope,evidence,similarity,now,links) {
  const used=new Set()
  const byId=new Map(items.filter(item=>!item.deletedAt && item.lifecycle === 'active' && !item.nonFactual && !item.supersededBy && !isPrivateMemory(item)).map(item=>[item.id,item]))
  const counts={merged:0,observed:0,linked:0}
  for (const proposal of proposals.slice(0,20)) {
    const left=byId.get(proposal?.targetId), right=byId.get(proposal?.sourceId)
    if (!left || !right || left.id === right.id || used.has(left.id) || used.has(right.id)) continue
    const refs=validateEvidence(proposal.evidenceMessageIds,evidence)
    if (!refs || ![left,right].every(item=>itemEvidence(item).some(anchor=>refs.some(ref=>ref.id===anchor.id && ref.sessionId===anchor.sessionId)))) continue
    const confidence=proposal.confidence
    if (typeof confidence !== 'number' || !Number.isFinite(confidence) || confidence < 0 || confidence > 1) continue
    const score=similarity(left,right)
    const proposedDecision=consolidationDecision(score,confidence)
    // Keep both revisions active while either is linked to unfinished work.
    const decision=proposedDecision==='merge' && [left,right].some(hasUnresolvedMemoryWork) ? 'observe' : proposedDecision
    const evidenceMessageIds=refs.map(ref=>ref.id)
    const relation={id:JSON.stringify([left.id,right.id].sort()),targetId:left.id,sourceId:right.id,decision,confidence,similarity:score,evidenceMessageIds,evidence:refs.map(({id,sessionId,role})=>({id,sessionId,role})),updatedAt:now}
    links.push(relation)
    relations.put({...scope,...relation})
    used.add(left.id); used.add(right.id)
    if (decision !== 'merge') { counts[decision === 'observe' ? 'observed' : 'linked']++; continue }
    const at=new Date(now).toISOString()
    const leftTime=Date.parse(left.source?.occurredAt || left.occurredAt) || 0
    const rightTime=Date.parse(right.source?.occurredAt || right.occurredAt) || 0
    const supported=leftTime === rightTime ? (proposal.keep === 'target' ? left : right) : leftTime > rightTime ? left : right
    const state=reviseMemory(left,{...left,content:supported.content,updatedAt:at,
      evidenceRefs:[...itemEvidence(left),...itemEvidence(right)],
      evidenceMessageIds:[...new Set([...itemEvidence(left),...itemEvidence(right)].map(ref=>ref.id))],
    },'dream-merge',at)
    const revision={state:left.currentState,reason:'dream-merge',changedAt:at,evidenceMessageIds}
    const history=state.history.length === left.history.length ? [...state.history,revision] : [...state.history.slice(0,-1),revision]
    table.put({...state,history})
    table.put({...reviseMemory(right,{...right,tier:'archived',activityTier:'archived',lifecycle:'archived',manualArchive:true,
      updatedAt:at},'dream-merged-into',at),supersededBy:left.id})
    counts.merged++
  }
  return counts
}

function applyTraits(proposals, rows, tables, scope, evidence, now) {
  let count=0
  for (const proposal of proposals.slice(0,24)) {
    const {subject,kind}=proposal || {}
    if ((subject === 'relationship') !== (kind === 'procedure')) continue
    const statement=typeof proposal?.statement === 'string' ? proposal.statement.trim().slice(0,220) : ''
    const trigger=typeof proposal?.trigger === 'string' ? proposal.trigger.trim().slice(0,30) : ''
    const refs=traitEvidence(subject,kind,proposal?.evidenceMessageIds,evidence)
    if (!statement || !refs || (kind === 'procedure' && (!trigger || EXPLICIT_BOUNDARY.test(statement)))) continue
    const name=stores[subject]
    const existing=rows[name].find(row=>row.kind===kind && row.statement===statement && row.trigger===trigger && !row.supersededAt)
    if (existing?.deletedAt) continue
    const combined=[...new Map([...(existing?.evidence || []),...refs].map(ref=>[(ref.kind||'chat')+':'+ref.id,ref])).values()]
    const repeated=combined.filter(ref=>ref.role === (subject === 'assistant' ? 'assistant' : 'user')).length >= 2
    // supersede 全类：user/assistant/relationship、含 indirect/procedure
    // 都可被显式 replacesTraitId 替代（旧版只认 user 非 indirect，
    // 其余旧新并存注入矛盾）。门槛保留：同表、已确认、statement 不同、
    // 至少一条旧条目没有的新证据（防无新证据乱替）。
    const old=proposal.replacesTraitId ? rows[name].find(row=>
      row.id === proposal.replacesTraitId && row.status === 'confirmed' && row.statement !== statement && !row.deletedAt &&
      refs.some(ref=>!row.evidenceMessageIds.includes(ref.id))) : null
    const status=old || existing?.status === 'confirmed' || (repeated && kind !== 'indirect') ? 'confirmed' : 'candidate'
    const next={...scope,id:existing?.id || crypto.randomUUID(),subject,kind,statement,trigger,status,evidence:combined,
      evidenceMessageIds:combined.map(ref=>ref.id),updatedAt:now}
    if (old) {
      next.replaces=old.id
      Object.assign(old,{status:'superseded',supersededAt:now,supersededBy:next.id,updatedAt:now})
      tables[name].put(old)
    }
    tables[name].put(next)
    if (existing) Object.assign(existing,next)
    else rows[name].push(next)
    count++
  }
  return count
}

function applySummaries(proposals, rows, table, scope, evidence, now, jobId, emotions) {
  let count=0
  for (const [ordinal,proposal] of proposals.slice(0,8).entries()) {
    const refs=validateEvidence(proposal?.evidenceMessageIds,evidence)
    const title=typeof proposal?.title === 'string' ? proposal.title.trim().slice(0,120) : ''
    const content=typeof proposal?.summary === 'string' ? proposal.summary.trim().slice(0,500) : ''
    if (!title || !content || !refs?.some(ref=>ref.role === 'user') || rows.some(row=>row.content === content)) continue
    const at=new Date(now).toISOString()
    const source=refs.filter(ref=>ref.sessionId === refs[0].sessionId)
    const assistantEvidence=source.filter(ref=>ref.role === 'assistant')
    const linked=assistantEvidence.length === 1 ? memoryIdempotencyKey(source[0].sessionId,assistantEvidence[0].id,'emotion') : undefined
    const emotion=linked ? emotions.find(entry=>entry.id === linked)?.state : undefined
    const row=normalizeMemory({...scope,person:scope.assistantId,id:crypto.randomUUID(),title,content,lifecycle:'candidate',
      scope:'private',category:'其他',createdBy:'model',createdAt:at,updatedAt:at,recallCount:0,
      idempotencyKey:jobId,writeOrdinal:ordinal,
      sourceConversationId:source[0].sessionId,sourceMessageIds:source.map(ref=>ref.id),evidenceMessageIds:refs.map(ref=>ref.id),evidenceRefs:refs.map(({sessionId,id})=>({sessionId,id})),
      occurredAt:source.at(-1).at,
      ...(linked ? {emotionTurnId:linked} : {}),...(emotion ? {emotion} : {}),
    })
    table.add(row)
    rows.push(row)
    count++
  }
  return count
}

export async function completeDreamJob(person,job,{facts,dream,mode,reason,evidence,similarity,snapshot,now},db,partition) {
  return dreamTransaction(person,['items','memoryControls','emotionStates',...DREAM_TABLES],(rows,tables,scope)=>{
    const stored=rows.dreamJobs.find(row=>row.id === job.id)
    if (stored?.owner !== job.owner || stored.status !== 'running') return false
    const deleted=new Set(rows.memoryControls.map(row=>row.id.slice(7)))
    const verified=new Map()
    const ambiguous=new Set()
    for (const ref of evidence) {
      if (deleted.has(ref.sessionId) || ambiguous.has(ref.id)) continue
      if (verified.has(ref.id)) { verified.delete(ref.id); ambiguous.add(ref.id) }
      else verified.set(ref.id,ref)
    }
    const sourceRows=snapshot ? rows.items.filter(row=>snapshot.some(previous=>previous.id===row.id && previous.updatedAt===row.updatedAt && previous.content===row.content)) : rows.items
    const links=[]
    const counts=applyConsolidation(Array.isArray(facts?.consolidations) ? facts.consolidations : [],sourceRows,tables.items,tables.memoryRelations,scope,verified,similarity,now,links)
    const traitCount=applyTraits(Array.isArray(facts?.traits) ? facts.traits : [],rows,tables,scope,verified,now)
    const summaryCount=applySummaries(Array.isArray(facts?.summaries) ? facts.summaries : [],rows.items,tables.items,scope,verified,now,job.id,rows.emotionStates)
    const note=verified.size === evidence.length ? literaryNote(dream) : null
    if (note) tables.dreamNotes.put({...scope,id:job.id,...note,createdAt:now,relations:links,
      summary:'合并 '+counts.merged+' 条，待观察 '+counts.observed+' 组，关联 '+counts.linked+' 组，摘要 '+summaryCount+' 条，画像与规则 '+traitCount+' 项。',
    })
    tables.dreamJobs.put({...stored,status:'success',mode,reason,updatedAt:now,counts,traitCount,summaryCount,dreamSaved:!!note})
    return true
  },db,partition)
}

export async function completeNightDreamNote(person,job,{dream,materialRefs,day,now},db,partition){
  return dreamTransaction(person,['dreamJobs','dreamNotes','memoryControls'],(rows,tables,scope)=>{
    const stored=rows.dreamJobs.find(row=>row.id===job.id)
    if(stored?.owner!==job.owner||stored.status!=='running')return false
    const note=literaryNote(dream)
    if(!note)return false
    // 梦与记忆隔离：只写 dreamNotes（nonFactual），不写 items/画像，不提炼。
    // 素材关联只留引用（不存原文副本）；来源会话已销毁的引用剔除。
    const deleted=new Set(rows.memoryControls.map(row=>row.id.slice(7)))
    const refs=(Array.isArray(materialRefs)?materialRefs:[])
      .filter(ref=>ref&&typeof ref.id==='string'&&!(ref.sessionId&&deleted.has(ref.sessionId)))
      .slice(0,24)
    tables.dreamNotes.put({...scope,id:job.id,...note,kind:'night-dream',createdAt:now,
      ...(day?{dreamDay:day}:{}),materialRefs:refs,relations:[]})
    tables.dreamJobs.put({...stored,status:'success',mode:'night-dream',
      reason:'昨夜的梦已记下；梦境为虚构，不进记忆检索、不提炼成事实。',
      updatedAt:now,counts:{merged:0,observed:0,linked:0},summaryCount:0,traitCount:0,dreamSaved:true})
    return true
  },db,partition)
}

// 画像生成独立于夜梦（219 清单 13）：模型提议 traits 经 applyTraits
// 证据校验后写入 userProfiles/assistantProfiles/procedures，候选/确认
// 规则与展示确认 UI 不变。evidence 为已核对存在的证据条目（聊天消息或
// 已导入/已生效记忆），id 重复（歧义）的一律剔除，校验不过不写入。
export async function applyProfileTraits(person,{traits:proposals,evidence,now=Date.now()}={},db,partition){
  const verified=new Map(),ambiguous=new Set()
  for(const ref of Array.isArray(evidence)?evidence:[]){
    if(!ref?.id||ambiguous.has(ref.id))continue
    if(verified.has(ref.id)){verified.delete(ref.id);ambiguous.add(ref.id)}
    else verified.set(ref.id,ref)
  }
  if(!verified.size)return 0
  return dreamTransaction(person,Object.values(stores),(rows,tables,scope)=>
    applyTraits(Array.isArray(proposals)?proposals:[],rows,tables,scope,verified,now),db,partition)
}

export async function editDreamTrait(person, {id,subject,action,statement}, db, partition) {
  if (!Object.hasOwn(stores,subject) || !['confirm','correct','delete','restore'].includes(action)) return false
  const name=stores[subject]
  return dreamTransaction(person,[name],(rows,tables)=>{
    const row=rows[name].find(item=>item.id === id && (action==='restore' ? !!item.deletedAt : !item.deletedAt))
    if (!row || !row.evidenceMessageIds?.length) return false
    const now=Date.now()
    const table=tables[name]
    if (action === 'restore') table.put({...row,deletedAt:null,updatedAt:now})
    if (action === 'delete') table.put({...row,deletedAt:now,updatedAt:now})
    if (action === 'confirm' && row.status !== 'superseded') table.put({...row,status:'confirmed',confirmedBy:'user',updatedAt:now})
    if (action === 'correct') {
      const value=typeof statement === 'string' ? statement.trim().slice(0,220) : ''
      if (!value || row.status === 'superseded' || (row.kind === 'procedure' && EXPLICIT_BOUNDARY.test(value))) return false
      const replacement={...row,id:crypto.randomUUID(),statement:value,status:'confirmed',confirmedBy:'user',replaces:row.id,updatedAt:now}
      table.put({...row,status:'superseded',supersededAt:now,supersededBy:replacement.id,updatedAt:now})
      table.add(replacement)
    }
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
      if (Object.values(stores).includes(name) && (stores[row.subject] !== name || !['candidate','confirmed','superseded'].includes(row.status) ||
        typeof row.statement !== 'string' || !Array.isArray(row.evidence) || !row.evidence.length || !Array.isArray(row.evidenceMessageIds) ||
        row.evidence.some(ref=>typeof ref?.id !== 'string' || typeof ref?.sessionId !== 'string' || !['user','assistant'].includes(ref.role)))) throw new Error('画像备份缺少有效证据')
      entries.push({name,key,row:name === 'dreamJobs' && row.status === 'running' ? {...row,status:'queued',retryAt:0,owner:null,leaseUntil:0} : row})
    }
  }
  db ??= await warmupLocalMemory()
  function change(rows,rollback) {
    return new Promise((resolve,reject)=>{
      // 恢复写入走 journal（P1），目录副本不拼代（同 emotionStore）。
      const tx=db.transaction(journalStores(DREAM_TABLES),'readwrite')
      const changed=[]
      let failure
      for (const entry of rows) {
        const table=journalStore(tx,entry.name)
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
      const tx=db.transaction(journalStores(DREAM_TABLES),'readwrite')
      const changed=[]; let failure
      const incomingKeys=new Set(entries.map(entry=>entry.name+'\0'+JSON.stringify(entry.key)))
      for (const name of presentTables) {
        const read=tx.objectStore(name).getAll()
        read.onsuccess=()=>{
          for (const row of read.result||[]) {
            const key=[...MEMORY_SCOPE,'id'].map(field=>row[field])
            if (incomingKeys.has(name+'\0'+JSON.stringify(key))) continue
            changed.push({name,key,row:undefined,previous:row})
            journalStore(tx,name).delete(key)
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
