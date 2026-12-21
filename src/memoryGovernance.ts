import type {MemoryPrivacyLevel} from './memoryPrivacy.mjs'
import type {LifeThread} from './lifeMemory.mjs'
import type { EmotionState } from './emotionState.mjs'
export type { EmotionState, EmotionTag } from './emotionState.mjs'
// Client for the server-side memory governance store (lifecycle records +
// Recall Ledger). Candidate memories wait here for a human decision; the
// chat prompt never sees them until they are confirmed active.
import { useCallback, useEffect, useRef, useState } from 'react'

export type MemoryLifecycle = 'candidate' | 'active' | 'archived' | 'rejected'
export type MemoryScope = 'world' | 'private' | 'ops'

export type StateRevision = { state:{title?:string;summary?:string;lifecycle?:MemoryLifecycle;tier?:string;privacyLevel?:MemoryPrivacyLevel}; changedAt:string; reason:string }
export type MemoryRecord = {
  schemaVersion?: 1
  privacyLevel?: MemoryPrivacyLevel
  workspaceId?: string
  userId?: string
  assistantId?: string
  personaVersion?: string
  idempotencyKey?: string
  emotion?: EmotionState
  emotionTurnId?: string
  tier?: 'pinned' | 'hot' | 'archived'
  summary?: string
  currentState?: StateRevision['state']
  history?: StateRevision[]
  source?: {sessionId?:string;startMessageId?:string;endMessageId?:string;occurredAt?:string;coreQuote?:string;redacted?:boolean} | null
  lastWokenAt?: string | null
  cooldownUntil?: string | null
  deletedAt?: string | null
  id: string
  person: string
  scope: MemoryScope
  lifecycle: MemoryLifecycle
  title: string
  content: string
  keywords: string
  category: string
  factState?: 'current' | 'superseded' | 'retracted'
  previousFactId?: string
  nextFactId?: string
  factChangedAt?: string
  // 221 G3 高价值沉淀：事实类型/替代键/敏感标记/事件挂载。
  factKind?: 'fact' | 'joke' | 'hypothesis' | 'mood' | 'changed'
  factKey?: string
  sensitive?: boolean
  sensitivity?: string
  expiresAt?: string
  candidateId?: string
  confidence?: number
  event?: { id: string; title: string; status: 'open' | 'done'; node: { at: string; text: string; kind: string } }
  eventId?: string
  ledgerWorkState?: 'open' | 'closed'
  ledgerWorkChangedAt?:string
  life?:LifeThread
  sourceConversationId: string
  sourceMessageIds: string[]
  createdBy: 'model' | 'user' | 'system'
  activityTier?: 'pinned' | 'hot' | 'archived'
  occurredAt?: string
  wakeCount?: number
  embedding?: number[]
  embedModel?: string
  recallCount: number
  createdAt: string
  updatedAt: string
}

export type MemoryItem = MemoryRecord & Required<Pick<MemoryRecord,
  'schemaVersion' | 'workspaceId' | 'userId' | 'assistantId' | 'personaVersion' |
  'tier' | 'summary' | 'currentState' | 'history' | 'source' | 'wakeCount' | 'lastWokenAt' | 'cooldownUntil'>>
type MemoryTableRow = Pick<MemoryItem,'workspaceId' | 'userId' | 'assistantId' | 'personaVersion'> & {id:string;occurredAt:string}
export type EmotionStateRow = MemoryTableRow & EmotionState
export type ProfileRow = MemoryTableRow & {subject:'user' | 'assistant';summary:string;sourceMemoryIds:string[]}
export type DreamNoteRow = MemoryTableRow & {summary:string;sourceMemoryIds:string[]}

export const LIFECYCLE_LABEL: Record<MemoryLifecycle, string> = {
  candidate: '候选 · 待确认', active: '已生效', archived: '已归档', rejected: '已拒绝（墓碑）',
}
export const SCOPE_LABEL: Record<MemoryScope, string> = {
  world: '世界观', private: '私密', ops: '事务',
}

import { apiFetch, isLocalMode } from './apiBase.mjs'
import { fetchAllMemoryRecords } from './memoryPages.mjs'

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await apiFetch(url, { credentials: 'include', ...init })
  const data = await response.json().catch(() => ({}))
  if (!response.ok) throw new Error(data.error || '请求失败（HTTP ' + response.status + '）')
  return data as T
}

const inFlightRecords = new Map<string, Promise<MemoryRecord[]>>()
export function fetchMemoryRecords(person: string, lifecycle?: MemoryLifecycle) {
  // 多个面板同开只发一份请求，不各自拉全库。
  const key = person + '|' + (lifecycle || '')
  let pending = inFlightRecords.get(key)
  if (!pending) {
    pending = fetchAllMemoryRecords(person, lifecycle, apiFetch, {trash:isLocalMode()})
      .finally(() => { if (inFlightRecords.get(key) === pending) inFlightRecords.delete(key) })
    inFlightRecords.set(key, pending)
  }
  return pending
}
const sameRecords = (a: MemoryRecord[], b: MemoryRecord[]) =>
  a.length === b.length && a.every((r, i) => r.id === b[i].id && r.updatedAt === b[i].updatedAt
    && r.lifecycle === b[i].lifecycle && r.deletedAt === b[i].deletedAt && r.title === b[i].title
    && r.recallCount === b[i].recallCount && r.activityTier === b[i].activityTier)

export function transitionMemoryRecord(id: string, lifecycle: MemoryLifecycle, person: string) {
  return request<{ record: MemoryRecord }>('/api/memory/records/' + encodeURIComponent(id) + '/transition', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ lifecycle, person }),
  }).then(d => d.record)
}

export function changeMemoryTrash(record: MemoryRecord, action: 'trash' | 'restore' | 'destroy') {
  return request<{ok:boolean;destroyed?:boolean;notice?:string;propagation?:unknown;latentLiveCopy?:boolean}>('/api/memory/records/' + encodeURIComponent(record.id), {
    method:'DELETE', headers:{'Content-Type':'application/json'},
    body:JSON.stringify({person:record.person,action,confirmId:action === 'destroy' ? record.id : undefined}),
  })
}

export function pinMemoryRecord(record: MemoryRecord, pinned: boolean) {
  return request<{ record: MemoryRecord }>('/api/memory/records/' + encodeURIComponent(record.id), {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ person: record.person, activityTier: pinned ? 'pinned' : 'hot' }),
  })
}

export function updateMemoryRecord(record: MemoryRecord, input: { title: string; content: string; keywords: string; category: string; privacyLevel?:MemoryPrivacyLevel }) {
  return request<{ record: MemoryRecord }>('/api/memory/records/' + encodeURIComponent(record.id), {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ person: record.person, ...input }),
  }).then(d => d.record)
}

export function createMemoryRecord(person: string, input: { title: string; content: string; keywords?: string; category?: string; scope?: MemoryScope; privacyLevel?:MemoryPrivacyLevel }) {
  return request<{ record: MemoryRecord; duplicate: boolean; recovered?: boolean; previousLifecycle?: string }>('/api/memory/records', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ person, ...input }),
  })
}

// Polling hook (8s). SSE tool events don't cover memory transitions yet, so a
// light interval keeps the panel honest without hammering the API.
export function useMemoryRecords(person: string, enabled = true) {
  const [records, setRecords] = useState<MemoryRecord[]>([])
  const [recordsPerson, setRecordsPerson] = useState(person)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const aliveRef = useRef(true)
  const requestSequence = useRef(0)

  const refresh = useCallback(async () => {
    if (!enabled) { setLoading(false); return }
    const sequence = ++requestSequence.current
    try {
      const list = await fetchMemoryRecords(person)
      if (!aliveRef.current || sequence !== requestSequence.current) return
      // 8s 轮询等值守卫：没变化不换引用，整表不重渲染。
      setRecords(old => sameRecords(old, list) ? old : list)
      setRecordsPerson(person)
      setError('')
    } catch (e) {
      if (!aliveRef.current || sequence !== requestSequence.current) return
      setRecords(old => old.every(record => record.person === person) ? old : [])
      setRecordsPerson(person)
      setError(e instanceof Error ? e.message : '读取记忆记录失败')
    } finally { if (aliveRef.current && sequence === requestSequence.current) setLoading(false) }
  }, [person, enabled])

  useEffect(() => {
    let cancelled = false
    aliveRef.current = true
    queueMicrotask(() => { if (!cancelled) void refresh() })
    return () => { cancelled = true; aliveRef.current = false; requestSequence.current++ }
  }, [refresh])

  useEffect(() => {
    const timer = window.setInterval(() => { if (!document.hidden) void refresh() }, 8000)
    return () => window.clearInterval(timer)
  }, [refresh])

  return { records: recordsPerson === person ? records : [], error: recordsPerson === person ? error : '', loading, refresh }
}

// ── 自动整理 ────────────────────────────────────────────────
// 服务端每 5 分钟按「轮数 / 字数 / 天数」任一满足触发一次整理；整理结果同样
// 只进候选区。这里只负责读状态、存策略、手动触发，规则全在服务端。
export type AutoTriggerReason = 'disabled' | 'no_new_messages' | 'messages' | 'chars' | 'days' | 'below_threshold'

export type AutoOrganizeStatus = {
  person: string
  enabled: boolean
  minMessages: number
  minChars: number
  minDays: number
  // 整理完是否把这一轮候选直接转正；rules 是用户写的整理规则，原样进提示词。
  autoConfirm: boolean
  autoMerge?: boolean
  archiveAfterDays?: number
  rules: string
  lastRunAt: string | null
  pendingMessages: number
  pendingChars: number
  daysSinceLast: number
  triggerReason: AutoTriggerReason
  runningRunId: string | null
  lastRun: { id: string; status: string; finishedAt: string | null; error: string } | null
}

export function fetchAutoOrganize(person: string) {
  return request<AutoOrganizeStatus>('/api/memory/auto-config?person=' + encodeURIComponent(person))
}

export function saveAutoOrganize(person: string, patch: { enabled?: boolean; minMessages?: number; minChars?: number; minDays?: number; autoConfirm?: boolean; autoMerge?: boolean; archiveAfterDays?: number; rules?: string }) {
  // PUT 只回显策略字段（不重新统计待整理量），保存后用 apply() 合并回状态。
  return request<Pick<AutoOrganizeStatus, 'enabled' | 'minMessages' | 'minChars' | 'minDays' | 'autoConfirm' | 'autoMerge' | 'archiveAfterDays' | 'rules' | 'lastRunAt'>>('/api/memory/auto-config', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ person, ...patch }),
  })
}

export function runServerMemoryMaintenance(person: string) {
  return request<{ok: boolean; maintenance:{merged:number;archived:number}}>('/api/memory/maintenance', {
    method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({person}),
  })
}

export function runAutoOrganize(person: string) {
  return request<{ ok: boolean; runId?: string; messages?: number; chars?: number; maintenance?: { merged:number; archived:number } }>('/api/memory/auto-config/run', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ person }),
  })
}

export function useAutoOrganize(person: string) {
  const [status, setStatus] = useState<AutoOrganizeStatus | null>(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const aliveRef = useRef(true)
  const requestSequence = useRef(0)

  const refresh = useCallback(async () => {
    const sequence = ++requestSequence.current
    try {
      const next = await fetchAutoOrganize(person)
      if (!aliveRef.current || sequence !== requestSequence.current) return
      setStatus(next)
      setError('')
    } catch (e) {
      if (!aliveRef.current || sequence !== requestSequence.current) return
      setError(e instanceof Error ? e.message : '读取自动整理状态失败')
    } finally { if (aliveRef.current && sequence === requestSequence.current) setLoading(false) }
  }, [person])

  useEffect(() => {
    let cancelled = false
    aliveRef.current = true
    queueMicrotask(() => { if (!cancelled) void refresh() })
    return () => { cancelled = true; aliveRef.current = false; requestSequence.current++ }
  }, [refresh])

  useEffect(() => {
    const timer = window.setInterval(() => { if (!document.hidden) void refresh() }, 8000)
    return () => window.clearInterval(timer)
  }, [refresh])

  // 保存成功后把服务端归一化的值合并进状态，界面立即一致，不必等下一次轮询。
  const apply = useCallback((patch: Partial<AutoOrganizeStatus>) => {
    setStatus(old => old ? { ...old, ...patch } : old)
  }, [])

  return { status: status?.person === person ? status : null, error, loading, refresh, apply }
}
