import { INTIMATE_MEMORY_LEVEL, memoryPrivacyLevel } from './memoryPrivacy.mjs'

export const MEMORY_PARTITION = Object.freeze({workspaceId:'local', userId:'local', personaVersion:'1'})
export const MEMORY_SCOPE = ['workspaceId','userId','assistantId','personaVersion']
export const memoryScope = (assistantId, partition = MEMORY_PARTITION) =>
  [partition.workspaceId, partition.userId, assistantId, partition.personaVersion]
export function inMemoryPartition(value,partition=MEMORY_PARTITION) {
  return Object.keys(MEMORY_PARTITION).every(key=>(value?.[key] ?? MEMORY_PARTITION[key])===partition[key])
}
export const memoryKey = record => [...MEMORY_SCOPE.map(key => record[key]), record.id]

export function memoryIdempotencyKey(sessionId, assistantMessageId, taskType) {
  if (![sessionId, assistantMessageId, taskType].every(value => typeof value === 'string' && value)) return undefined
  return JSON.stringify([sessionId, assistantMessageId, taskType])
}

const isDate=value=>typeof value==='string'&&Number.isFinite(Date.parse(value))
const validLife=life=>life?.v===1&&typeof life.kind==='string'&&life.kind.length<=65&&isDate(life.startedAt)&&
  (life.endedAt===undefined||isDate(life.endedAt)&&Date.parse(life.endedAt)>=Date.parse(life.startedAt))&&
  (life.when===undefined||typeof life.when==='string'&&life.when.length<=65)&&
  (life.occurrence===undefined||typeof life.occurrence==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(life.occurrence))&&
  Array.isArray(life.hooks)&&life.hooks.length<=8&&life.hooks.every(x=>typeof x==='string'&&x.length<=70)&&
  Array.isArray(life.points)&&life.points.length>0&&life.points.length<=18&&life.points.every(p=>
    p&&typeof p.kind==='string'&&typeof p.text==='string'&&p.text.length<=260&&isDate(p.at)&&
    typeof p.sessionId==='string'&&p.sessionId.length>0&&p.sessionId.length<=300&&
    typeof p.messageId==='string'&&p.messageId.length>0&&p.messageId.length<=300)
export function normalizeMemory(record) {
  if (record.schemaVersion !== undefined && record.schemaVersion !== 1) throw new Error('不支持的记忆版本')
  if(record.life!==undefined&&!validLife(record.life))throw Error('生活线缺少有效的时间或来源')
  const privacyLevel = memoryPrivacyLevel(record)
  const ids = Array.isArray(record.sourceMessageIds) ? record.sourceMessageIds : []
  const tier = record.tier ?? record.activityTier ?? (record.lifecycle === 'archived' ? 'archived' : 'hot')
  const currentState = record.currentState ?? {
    title: record.title, summary: record.summary ?? record.content,
    category: record.category, keywords: record.keywords, lifecycle: record.lifecycle, tier, deletedAt:record.deletedAt ?? null,
  }
  if (record.assistantId !== undefined && record.assistantId !== record.person) throw new Error('记忆助手标识冲突')
  for (const key of Object.keys(MEMORY_PARTITION)) if (record[key] !== undefined && (typeof record[key] !== 'string' || !record[key])) throw new Error('记忆分区标识无效')
  if (record.history !== undefined && !Array.isArray(record.history)) throw new Error('记忆历史轨迹格式无效')
  return {
    ...MEMORY_PARTITION, ...record,
    assistantId: record.assistantId ?? record.person,
    schemaVersion: 1,
    ...(privacyLevel ? {privacyLevel} : {}),
    tier, activityTier:tier,
    summary: currentState.summary,
    currentState,
    history: record.history ?? [],
    source: record.source ?? (record.sourceConversationId ? {
      sessionId:record.sourceConversationId, startMessageId:ids[0],
      endMessageId:ids.at(-1), occurredAt:record.occurredAt ?? record.createdAt,
    } : null),
    manualArchive: record.manualArchive ?? record.lifecycle === 'archived',
    wakeCount: record.wakeCount ?? 0,
    lastWokenAt: record.lastWokenAt ?? null,
    cooldownUntil: record.cooldownUntil ?? null,
  }
}

export function reviseMemory(previous, next, reason, changedAt) {
  // Old partial restores or ordinary edits cannot silently declassify a
  // previously protected record.
  const oldLevel=memoryPrivacyLevel(previous)
  const level=oldLevel===INTIMATE_MEMORY_LEVEL?oldLevel:memoryPrivacyLevel(next)||oldLevel
  if(level)next={...next,privacyLevel:level}
  const currentState = {
    ...previous.currentState, title:next.title, summary:next.content,
    keywords:next.keywords, category:next.category, lifecycle:next.lifecycle,
    deletedAt:next.deletedAt ?? null, tier:next.tier,
    ...(level ? {privacyLevel:level} : {}),
  }
  if (JSON.stringify(currentState) === JSON.stringify(previous.currentState)) return next
  return {
    ...next, summary:currentState.summary, currentState,
    history:[...next.history,{state:previous.currentState, changedAt, reason}],
  }
}

// An older backup with the same ID must not make a known-outdated or false fact
// current again. Explicitly deleting the tombstone remains the user's choice.
export function keepNewerRetiredFact(current,incoming) {
  if(!current||!['superseded','retracted'].includes(current.factState))return incoming
  if(!['superseded','retracted'].includes(incoming.factState))return current
  return String(current.factChangedAt||'')>=String(incoming.factChangedAt||'')?current:incoming
}

// Restore cannot turn an explicitly completed task back into an active one.
// Compare the status-change time, never updatedAt (editing and recall also bump it).
const workTime=row=>Date.parse(row?.ledgerWorkChangedAt||
  row?.history?.findLast(x=>x.reason==='work-'+row.ledgerWorkState)?.changedAt||'')||0
export function mergeRestoredMemory(current,incoming){
  const selected=keepNewerRetiredFact(current,incoming)
  if(!current||selected!==incoming||['retracted','superseded'].includes(incoming.factState))return selected
  const previous=current.ledgerWorkState
  if(!['open','closed'].includes(previous))return selected
  const nextKnown=['open','closed'].includes(incoming.ledgerWorkState)
  if(nextKnown&&workTime(incoming)>workTime(current))return incoming
  // A life thread is atomic: don't keep the 'closed' flag but discard the actual
  // result or the anchored source chain when restoring a stale version.
  if(current.life?.v===1&&(!incoming.life||workTime(current)>workTime(incoming)||
    String(current.life.points.at(-1)?.at||'')>String(incoming.life.points.at(-1)?.at||'')))return current
  return {...incoming,ledgerWorkState:previous,ledgerWorkChangedAt:current.ledgerWorkChangedAt||
    (workTime(current)?new Date(workTime(current)).toISOString():undefined),
    currentState:{...incoming.currentState,ledgerWorkState:previous}}
}

export function mergeFixedMemoryRows(current,incoming){
  const key=row=>JSON.stringify(memoryKey(row))
  const old=new Map(current.map(row=>[key(row),row]))
  const result=new Map(incoming.map(row=>[key(row),mergeRestoredMemory(old.get(key(row)),row)]))
  for(const row of current){
    if(!['retracted','superseded'].includes(row.factState)&&row.life?.v!==1&&row.ledgerWorkState!=='closed')continue
    if(!result.has(key(row)))result.set(key(row),row)
    let cursor=result.get(key(row))
    const visited=new Set()
    while(cursor?.nextFactId&&!visited.has(cursor.id)){
      visited.add(cursor.id)
      const nextKey=JSON.stringify([...memoryKey(cursor).slice(0,4),cursor.nextFactId])
      const next=old.get(nextKey)
      if(!next||next.previousFactId!==cursor.id)break
      const saved=result.get(nextKey)
      cursor=saved?mergeRestoredMemory(next,saved):next
      result.set(nextKey,cursor)
    }
  }
  return [...result.values()]
}
