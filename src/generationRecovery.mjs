// 「发送 → 切后台 / 锁屏 → 回复继续生成 → 写回原会话」链路的状态兜底。
// WebView 进程若被系统回收后重启，快照里会残留一条 content 为空的助手占位气泡，
// 且 React 的 sending 状态已丢失。用一条持久化标记在启动时 / 回前台时把它标成明确状态。
import {centralSet,centralRemove,centralWriteError} from './centralWriteGate.mjs'
export const ACTIVE_GENERATION_KEY = 'ai-home.generation.active.v1'
export const INTERRUPTED_NOTE = '（上一条回复未完成：App 曾在生成期间切到后台或被关闭。可点「重新生成」再试。）'

function safeParse(raw) {
  try {
    const v = JSON.parse(String(raw || ''))
    return v && typeof v === 'object' ? v : null
  } catch { return null }
}

export function readActiveGenerations(storage) {
  if (!storage) return []
  try {
    const v = safeParse(storage.getItem(ACTIVE_GENERATION_KEY))
    return (Array.isArray(v) ? v : v ? [v] : []).filter(x => x && String(x.messageId || '')).map(x => ({
      person: String(x.person || ''), conversationId: String(x.conversationId || ''),
      messageId: String(x.messageId), at: Number(x.at) || 0,
    }))
  } catch { return [] }
}

export function readActiveGeneration(storage) {
  return readActiveGenerations(storage)[0] || null
}

export function startGeneration(storage, info = {}, now = Date.now()) {
  if (!storage || !String(info.messageId || '')) return false
  // journal 禁写（rescan 82c0 P1-2）：生成标记写/删不落盘拼代，
  // 返回 false 明示未记录（恢复后靠快照占位气泡兜底）。
  if (centralWriteError(storage)) return false
  try {
    const entry = {person:String(info.person || ''), conversationId:String(info.conversationId || ''), messageId:String(info.messageId), at:Number(now)||Date.now()}
    const rows = readActiveGenerations(storage).filter(x => x.messageId !== entry.messageId && !(entry.person && entry.conversationId && x.person === entry.person && x.conversationId === entry.conversationId))
    centralSet(storage,ACTIVE_GENERATION_KEY, JSON.stringify([...rows, entry]))
    return true
  } catch { return false }
}

export function finishGeneration(storage, messageId) {
  if (!storage || !messageId) return false
  if (centralWriteError(storage)) return false
  try {
    const rows = readActiveGenerations(storage)
    const next = rows.filter(x => x.messageId !== String(messageId))
    if (rows.length === next.length) return false
    if (next.length) centralSet(storage,ACTIVE_GENERATION_KEY, JSON.stringify(next))
    else centralRemove(storage,ACTIVE_GENERATION_KEY)
    return true
  } catch { return false }
}

export function needsGenerationRecovery(active, sending) {
  return Boolean(active && active.messageId) && !sending
}

export function recoverInterruptedMessages(messages, messageId, note = INTERRUPTED_NOTE) {
  const list = Array.isArray(messages) ? messages : []
  const id = String(messageId || '')
  let changed = false
  const next = list.map((m) => {
    if (!m || m.role !== 'assistant') return m
    if (id && m.id !== id) return m
    const content = typeof m.content === 'string' ? m.content : ''
    // 已经流式写入过内容：视为「已完成 / 部分完成」，原样保留，不覆盖用户可见的回复。
    if (content.trim()) return m
    changed = true
    return { ...m, content: note }
  })
  return { messages: changed ? next : list, changed }
}
