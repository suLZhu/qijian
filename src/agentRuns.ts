// 本机 Agent 运行的前端接线；云端 Runner 已退役，保留本机真实执行器。
import { useCallback, useEffect, useState } from 'react'
import { apiFetch, isLocalMode } from './apiBase.mjs'
import { subscribeLocalAgentEvents } from './localAgentRuns.mjs'

export type AgentRunStatus = 'running' | 'succeeded' | 'failed' | 'cancelled' | 'timed_out'

export type AgentRun = {
  id: string
  assistantId: string
  source: string
  conversationId: string
  prompt: string
  answer: string
  rounds: number
  toolCalls: number
  status: AgentRunStatus
  errorCode?: string | null
  errorMessage?: string | null
  usage: { promptTokens?: number; completionTokens?: number; cachedTokens?: number; calls?: number }
  model: string
  createdAt: string
  updatedAt: string
  finishedAt?: string | null
}

export type AgentEvent = {
  type: string
  at: string
  runId?: string
  assistantId?: string
  person?: string
  status?: string
  round?: number
  tool?: string
  logId?: string
}

const ACTIVE: ReadonlySet<AgentRunStatus> = new Set(['running'])
export const isRunActive = (status: AgentRunStatus) => ACTIVE.has(status)

export const RUN_STATUS_LABEL: Record<AgentRunStatus, string> = {
  running: '执行中', succeeded: '已完成', failed: '失败', cancelled: '已取消', timed_out: '已超时',
}
export const RUN_SOURCE_LABEL: Record<string, string> = {
  manual: '手动', scheduled: '定时', proactive: '主动', chat: '聊天', memory: '记忆整理',
}

export function subscribeAgentEvents(listener: (event: AgentEvent) => void): () => void {
  return isLocalMode()?subscribeLocalAgentEvents(listener):()=>{}
}

// ------------------------------------------------------------------ REST 拉取

async function getJson(url: string, init?: RequestInit) {
  const response = await apiFetch(url, { credentials: 'include', ...init })
  const data = await response.json().catch(() => ({}))
  if (!response.ok) throw new Error((data as { error?: string }).error || '请求失败')
  return data as Record<string, any>
}

export async function fetchRuns(person: string, limit = 30): Promise<AgentRun[]> {
  const data = await getJson(`/api/agent/runs?person=${encodeURIComponent(person)}&limit=${limit}`)
  return Array.isArray(data.runs) ? data.runs : []
}

export async function fetchRunDetail(runId: string): Promise<{ run: AgentRun; logs: any[] }> {
  const data = await getJson('/api/agent/runs/' + encodeURIComponent(runId))
  return { run: data.run, logs: Array.isArray(data.logs) ? data.logs : [] }
}

export async function startRun(person: string, prompt: string, source = 'manual'): Promise<AgentRun> {
  const data = await getJson('/api/agent/runs', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ person, prompt, source }),
  })
  return data.run as AgentRun
}

export async function cancelRun(runId: string): Promise<void> {
  await getJson('/api/agent/runs/' + encodeURIComponent(runId) + '/cancel', { method: 'POST' })
}

// ------------------------------------------------------------------ 本机运行列表

export function useAgentRuns(person: string, enabled: boolean): { runs: AgentRun[]; error: string; refresh: () => void } {
  const [runs, setRuns] = useState<AgentRun[]>([])
  const [error, setError] = useState('')
  const [tick, setTick] = useState(0)

  useEffect(() => {
    if(!enabled)return
    let alive = true
    queueMicrotask(() => {
      if (!alive) return
      fetchRuns(person)
        .then(list => { if (alive) { setRuns(list); setError('') } })
        .catch(e => { if (alive) setError(e instanceof Error ? e.message : '读取运行记录失败') })
    })
    return () => { alive = false }
  }, [person, tick, enabled])

  const refresh=useCallback(()=>{if(enabled)setTick(n=>n+1)},[enabled])
  return { runs:enabled?runs:[], error:enabled?error:'', refresh }
}

// 展开单个运行时拉详情（工具时间线 + 答案）。
export function useAgentRunDetail(runId: string | null): { logs: any[]; loading: boolean } {
  const [logs, setLogs] = useState<any[]>([])
  const [loading, setLoading] = useState(false)

  useEffect(() => {
    if (!runId) { queueMicrotask(() => setLogs([])); return }
    let alive = true
    queueMicrotask(() => { if (alive) setLoading(true) })
    fetchRunDetail(runId)
      .then(detail => { if (alive) setLogs(detail.logs) })
      .catch(() => { /* 详情失败不打断列表 */ })
      .finally(() => { if (alive) setLoading(false) })
    return () => { alive = false }
  }, [runId])

  // 运行期间详情也要跟着 SSE 走：runId 变化（新事件触发的重拉）由调用方控制，
  // 这里只负责拉取与清理。
  return { logs, loading }
}
