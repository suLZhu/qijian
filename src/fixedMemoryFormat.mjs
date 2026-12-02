import { validAlbumRow } from './albumStore.mjs'
import { JOURNALED_TABLES } from './memoryJournal.mjs'
import { MEMORY_SCOPE, MEMORY_PARTITION, inMemoryPartition, memoryScope, normalizeMemory } from './memorySchema.mjs'
import { normalizeEmotionState } from './emotionState.mjs'

export const FIXED_MEMORY_SCHEMA = 1
const object = value=>value && typeof value === 'object' && !Array.isArray(value)
const identifier = value=>typeof value === 'string' && value.length > 0 && value.length <= 300
const safeKey = value=>identifier(value) && !['__proto__','constructor','prototype'].includes(value)
export const textEncoder = new TextEncoder()

export async function sha256(text) {
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',textEncoder.encode(text))),byte=>byte.toString(16).padStart(2,'0')).join('')
}

export function scopedKey(row) {
  return [...MEMORY_SCOPE,'id'].map(name=>row?.[name])
}

export function validateJournalRow(table,row) {
  if (!object(row) || !scopedKey(row).every(safeKey)) throw new Error('备份记录分区无效')
  if (table === 'items') {
    if (row.person !== row.assistantId || row.schemaVersion !== 1 || !Array.isArray(row.history) || !object(row.currentState) ||
        typeof row.content !== 'string' || typeof row.title !== 'string' || !['pinned','hot','archived'].includes(row.tier) ||
        !['active','candidate','archived','rejected'].includes(row.lifecycle)) throw new Error('独立记忆记录结构无效')
    normalizeMemory(row)
  } else if (table === 'albums') {
    if (!validAlbumRow(row)) throw Error('相册索引无效')
  } else if (table === 'emotionStates') {
    if (!normalizeEmotionState(row.state) || !identifier(row.sessionId) || !identifier(row.assistantMessageId) || !Number.isSafeInteger(row.turnOrder)) throw new Error('回合情绪结构无效')
  } else if (table === 'dreamNotes') {
    if (row.nonFactual !== true || typeof row.monologue !== 'string' || typeof row.summary !== 'string' || !Number.isFinite(row.createdAt)) throw new Error('私密梦境缺少虚构标记或内容')
  } else if (['userProfiles','assistantProfiles','procedures'].includes(table)) {
    const required = {userProfiles:'user',assistantProfiles:'assistant',procedures:'relationship'}
    if (row.subject !== required[table] || !['candidate','confirmed','superseded'].includes(row.status) || typeof row.statement !== 'string' ||
        !Array.isArray(row.evidence) || !row.evidence.length || !Array.isArray(row.evidenceMessageIds) ||
        row.evidence.some(ref=>!identifier(ref?.id) || !identifier(ref?.sessionId) || !['user','assistant'].includes(ref.role) || !row.evidenceMessageIds.includes(ref.id))) throw new Error('画像缺少可核对的证据')
  } else if (table === 'dreamJobs') {
    if (!['running','queued','success'].includes(row.status) || !Number.isFinite(row.updatedAt)) throw new Error('做梦任务状态无效')
  } else if (table === 'memoryRelations') {
    if (!['merge','observe','link'].includes(row.decision) || !identifier(row.targetId) || !identifier(row.sourceId) ||
        !Array.isArray(row.evidenceMessageIds) || !row.evidenceMessageIds.length || row.evidenceMessageIds.some(id=>!identifier(id))) throw new Error('记忆关联缺少原文证据')
  }
  return row
}

export function fixedPayloadScopes(payload) {
  const scopes=new Map()
  const add=scope=>scopes.set(JSON.stringify(scope),scope)
  for (const scope of payload.scopes || []) add(scope)
  for (const row of Object.values(payload.tables).flat()) add(scopedKey(row).slice(0,4))
  for (const person of [...payload.chat.assistants.map(row=>row.id),...Object.keys(payload.chat.conversations),...Object.keys(payload.chat.activeConversationIds)]) add(memoryScope(person))
  return scopes
}

export function chatJournalRows(chat) {
  const byId=new Map(chat.assistants.map(row=>[row.id,row]))
  const people=new Set([...byId.keys(),...Object.keys(chat.conversations),...Object.keys(chat.activeConversationIds)])
  return [...people].flatMap(person=>{
    const scope=memoryScope(person)
    const key=id=>[...scope,id]
    return [
      ...(byId.has(person) ? [{key:key('assistant'),value:byId.get(person)}] : []),
      ...(chat.activeConversationIds[person] ? [{key:key('active'),value:chat.activeConversationIds[person]}] : []),
      ...(chat.conversations[person] || []).map(session=>({key:key('session:'+session.id),value:session})),
    ]
  })
}

function validateChatEvent(event) {
  const [workspace,user,person,persona,id]=event.key
  if (workspace!==MEMORY_PARTITION.workspaceId || user!==MEMORY_PARTITION.userId || persona!==MEMORY_PARTITION.personaVersion) throw new Error('原文增量分区无效')
  if (!(id==='assistant' || id==='active' || id.startsWith('session:') && id.length>8)) throw new Error('原文增量标识无效')
  if (event.operation==='delete') return
  const value=event.value
  if (id==='assistant' && value?.id!==person || id==='active' && !identifier(value) || id.startsWith('session:') && value?.id!==id.slice(8)) throw new Error('原文增量记录无效')
}

export function validateFixedPayload(payload) {
  if (!object(payload?.tables) || !object(payload.chat) || !object(payload.chat.conversations) ||
      !object(payload.chat.activeConversationIds) || !Array.isArray(payload.chat.assistants)) throw new Error('备份缺少聊天原文或记忆表')
  if (payload.scopes !== undefined && (!Array.isArray(payload.scopes) || payload.scopes.some(scope=>!Array.isArray(scope) || scope.length!==4 || !scope.every(safeKey)))) throw new Error('备份分区清单无效')
  for (const table of JOURNALED_TABLES) {
    const rows=payload.tables[table]
    if (!Array.isArray(rows)) throw new Error('备份缺少记忆表 '+table)
    const keys = new Set()
    const writes = new Set()
    for (const row of rows) {
      validateJournalRow(table,row)
      const key=JSON.stringify(scopedKey(row))
      if (keys.has(key)) throw new Error('备份含重复记忆编号')
      keys.add(key)
      if (table === 'items' && row.idempotencyKey !== undefined) {
        if (!identifier(row.idempotencyKey) || !Number.isSafeInteger(row.writeOrdinal) || row.writeOrdinal < 0) throw new Error('备份的幂等写入标识无效')
        const write=JSON.stringify([...scopedKey(row).slice(0,4),row.idempotencyKey,row.writeOrdinal])
        if (writes.has(write)) throw new Error('备份含重复幂等写入')
        writes.add(write)
      }
    }
  }
  const assistantIds=new Set()
  for (const row of payload.chat.assistants) {
    if (!safeKey(row?.id) || assistantIds.has(row.id) || typeof row.name !== 'string' || typeof row.createdAt !== 'string') throw new Error('助手资料结构无效')
    assistantIds.add(row.id)
  }
  for (const [person,conversations] of Object.entries(payload.chat.conversations)) {
    if (!safeKey(person) || !Array.isArray(conversations)) throw new Error('聊天助手标识无效')
    const sessions=new Set()
    for (const session of conversations) {
      if (!inMemoryPartition(session) || !identifier(session?.id) || sessions.has(session.id) || !Array.isArray(session.messages) || typeof session.title !== 'string') throw new Error('会话结构无效')
      sessions.add(session.id)
      const messages=new Set()
      for (const message of session.messages) {
        if (!['user','assistant'].includes(message?.role) || typeof message.content !== 'string' ||
            (message.id !== undefined && (!identifier(message.id) || messages.has(message.id)))) throw new Error('原文消息结构无效')
        if (message.id) messages.add(message.id)
      }
    }
  }
  for (const [person,id] of Object.entries(payload.chat.activeConversationIds)) {
    if (!safeKey(person) || !identifier(id)) throw new Error('当前会话标识无效')
  }
  return payload
}

export async function createFixedSnapshot(payload,{appVersion,createdAt,storageVersion,epoch,checkpoint}) {
  validateFixedPayload(payload)
  const body={type:'qijian-memory',schemaVersion:FIXED_MEMORY_SCHEMA,appVersion,createdAt,storageVersion,epoch,checkpoint,payload}
  return {...body,checksum:await sha256(JSON.stringify(body))}
}

export async function parseFixedSnapshot(text) {
  let snapshot
  try { snapshot=JSON.parse(text) } catch { throw new Error('备份文件无法解析') }
  if (snapshot?.type !== 'qijian-memory' || snapshot.schemaVersion !== FIXED_MEMORY_SCHEMA) throw new Error('备份版本无法恢复')
  const {checksum,...body}=snapshot
  if (!/^[a-f0-9]{64}$/.test(checksum) || await sha256(JSON.stringify(body)) !== checksum) throw new Error('备份 SHA-256 校验失败')
  if (!identifier(body.appVersion) || !Number.isFinite(Date.parse(body.createdAt)) || !Number.isInteger(body.storageVersion) ||
      body.storageVersion < 2 || !/^[a-f0-9-]{36}$/.test(body.epoch) || !Number.isSafeInteger(body.checkpoint) || body.checkpoint < 0) throw new Error('备份元数据无效')
  if (body.storageVersion < 6 && body.payload?.tables && !Object.hasOwn(body.payload.tables,'albums')) body.payload.tables.albums=[]
  validateFixedPayload(body.payload)
  return snapshot
}

export async function createLogSegment(events) {
  const lines=events.map(event=>JSON.stringify(event)).join('\n')
  const header={schemaVersion:FIXED_MEMORY_SCHEMA,epoch:events[0].epoch,checksum:await sha256(lines)}
  return JSON.stringify(header)+'\n'+lines+'\n'
}

export async function parseLogSegment(text,epoch) {
  const [raw,...entries]=text.trimEnd().split('\n')
  const header=JSON.parse(raw)
  if (header.schemaVersion !== FIXED_MEMORY_SCHEMA || header.epoch !== epoch || !entries.length ||
      await sha256(entries.join('\n')) !== header.checksum) throw new Error('增量日志校验失败')
  return entries.map(line=>{
    const event=JSON.parse(line)
    if (event.epoch !== epoch || !identifier(event.id) || !Number.isSafeInteger(event.seq) || event.seq < 1 ||
        !(event.table==='chat' || JOURNALED_TABLES.includes(event.table)) || !['put','delete'].includes(event.operation) ||
        !Array.isArray(event.key) || event.key.length !== 5 || !event.key.every(safeKey)) throw new Error('增量日志结构无效')
    if (event.table==='chat') validateChatEvent(event)
    else if (event.operation === 'put' && JSON.stringify(scopedKey(validateJournalRow(event.table,event.value))) !== JSON.stringify(event.key)) throw new Error('增量记录分区不一致')
    return event
  })
}

export function replayFixedLogs(snapshot,events) {
  const maps=Object.fromEntries(JOURNALED_TABLES.map(name=>[name,new Map(snapshot.payload.tables[name].map(row=>[JSON.stringify(scopedKey(row)),row]))]))
  const scopes=fixedPayloadScopes(snapshot.payload)
  maps.chat=new Map(chatJournalRows(snapshot.payload.chat).map(row=>[JSON.stringify(row.key),row.value]))
  let last=snapshot.checkpoint
  let prior
  for (const event of events.filter(event=>event.seq>snapshot.checkpoint).sort((a,b)=>a.seq-b.seq)) {
    if (event.seq === last && prior && JSON.stringify(event) === JSON.stringify(prior)) continue
    if (event.seq !== last+1) throw new Error('增量日志缺失或重复冲突，已停止恢复')
    if (event.table!=='chat') scopes.set(JSON.stringify(event.key.slice(0,4)),event.key.slice(0,4))
    const map=maps[event.table]
    const key=JSON.stringify(event.key)
    if (event.operation === 'delete') map.delete(key)
    else map.set(key,event.value)
    prior=event
    last=event.seq
  }
  const chat={assistants:[],conversations:Object.create(null),activeConversationIds:Object.create(null)}
  for (const [key,value] of maps.chat) {
    const [,,person,,id]=JSON.parse(key)
    if (id==='assistant') chat.assistants.push(value)
    else if (id==='active') chat.activeConversationIds[person]=value
    else (chat.conversations[person] ||= []).push(value)
  }
  for (const row of snapshot.payload.chat.assistants) if (!chat.assistants.some(item=>item.id===row.id)) scopes.set(JSON.stringify(memoryScope(row.id)),memoryScope(row.id))
  delete maps.chat
  return validateFixedPayload({chat,scopes:[...scopes.values()],tables:Object.fromEntries(Object.entries(maps).map(([name,map])=>[name,[...map.values()]]))})
}
