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

export function normalizeMemory(record) {
  if (record.schemaVersion !== undefined && record.schemaVersion !== 1) throw new Error('不支持的记忆版本')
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
