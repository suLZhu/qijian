import { readStoredJsonGuarded } from './corruptBackup.mjs'
import {centralSet} from './centralWriteGate.mjs'
import {normalizeQuote} from './chatQuote.mjs'
// Pure, serializable "pending send" queue — continuous sending, NOT a timed
// defer of a single message. While the assistant is generating (or during the
// short idle batching window) every user message is queued in order, its
// bubble is already on screen, and the whole queued batch is taken as ONE
// turn when the current generation finishes successfully.
//
//   - one queue (array) per (assistant, conversation) scope, order preserved;
//   - strongly bound to scope: never cross-talks;
//   - survives refresh / backgrounding via localStorage (old single-item
//     storage migrates to a one-item queue on load);
//   - on generation error / user stop the batch becomes `needs_review` and is
//     NOT auto-sent (user confirms the whole batch), so a failing model
//     never loops and queued words are never silently dropped;
//   - a batch is marked needs_review BEFORE it is sent, so a process kill
//     mid-flight can never auto-resend it (no duplicate reply/ledger/tools).
// No network or storage side effects live here; persistence is injected.

export const PENDING_STORAGE_KEY = 'ai-home.pendingSends.v1'
export const PENDING_VERSION = 1
// 空闲攒批间隔：助手还没开始回时，连发停手这么久后整批触发一轮。
// 500ms 足够把快速连发攒成一批，单发也只是气泡先上屏、半秒后开始回，
// 不拖沓；生成中连发不走这个计时，说完立刻整批接住。
export const CONTINUOUS_BATCH_MS = 500

/**
 * @typedef {Object} PendingItem
 * @property {number} version
 * @property {string} id
 * @property {string} assistantId
 * @property {string} conversationId
 * @property {string} text
 * @property {Array} attachments
 * @property {'pending'|'needs_review'} status
 * @property {string} bubbleId  聊天记录里这条气泡的 id
 * @property {boolean} bubbleShown  气泡是否已上屏落盘（旧存量为 false）
 * @property {number} createdAt
 * @property {number} updatedAt
 */

function randomId(now = Date.now()) {
  const c = (typeof globalThis !== 'undefined' && globalThis.crypto)
  if (c && typeof c.randomUUID === 'function') return c.randomUUID()
  return 'p_' + now + '_' + Math.random().toString(36).slice(2, 10)
}

export function pendingScopeKey(assistantId, conversationId) {
  if (!assistantId || !conversationId) throw new Error('Pending requires assistantId + conversationId')
  return JSON.stringify([assistantId, conversationId])
}

export function pendingBubbleId(item) {
  return item?.bubbleId || ('pending-user-' + item?.id)
}

// 附件字节已落附件库（assetId 在）时队列只存引用：整份 dataUrl 进
// localStorage 会让连发几张图就爆配额、落盘失败、重启整批丢失；
// flush 时凭 assetId 取字节（visionPartForAttachment 同口径）。
// 没 assetId 时 dataUrl 是唯一字节来源，必须保留。
function normalizePendingAttachment(a) {
  const stored = !!(a && a.assetId)
  return {
    name: a && a.name,
    type: a && a.type,
    size: a && a.size,
    dataUrl: stored ? undefined : (a && a.dataUrl),
    textContent: a && a.textContent,
    preview: stored && typeof a.preview === 'string' && a.preview.startsWith('data:')
      ? undefined : (a && a.preview),
    assetId: a && a.assetId,
    sticker: a && a.sticker,
    voiceTranscript: a && a.voiceTranscript,
    voiceRecognitionFailure: a && a.voiceRecognitionFailure,
    audioObservation: a && a.audioObservation,
    audioAnalysisFailure: a && a.audioAnalysisFailure,
  }
}

export function makePending(text, attachments = [], opts = {}) {
  const { assistantId, conversationId, id = null, now = Date.now(), quote = null,
    bubbleId = null, bubbleShown = false } = opts
  if (!assistantId || !conversationId) throw new Error('Pending requires assistantId + conversationId')
  const itemId = id || randomId(now)
  return {
    version: PENDING_VERSION,
    id: itemId,
    assistantId,
    conversationId,
    text: String(text),
    attachments: (attachments || []).map(normalizePendingAttachment),
    ...(normalizeQuote(quote) ? { quote: normalizeQuote(quote) } : {}),
    status: 'pending',
    bubbleId: bubbleId || ('pending-user-' + itemId),
    bubbleShown: !!bubbleShown,
    createdAt: now,
    updatedAt: now,
  }
}

// Normalize any stored/in-memory shape to Record<scope, PendingItem[]>.
// Old shape (one item object per scope) migrates to a one-item queue.
function normalizeStore(store) {
  const out = {}
  for (const [key, value] of Object.entries(store || {})) {
    const rows = Array.isArray(value) ? value : (value ? [value] : [])
    const items = []
    const seen = new Set()
    for (const raw of rows) {
      const item = recoverPending(raw)
      if (!item || seen.has(item.id)) continue
      if (pendingScopeKey(item.assistantId, item.conversationId) !== key) continue
      seen.add(item.id)
      items.push(item)
    }
    if (items.length) out[key] = items
  }
  return out
}

export function pendingQueue(store, assistantId, conversationId) {
  const key = pendingScopeKey(assistantId, conversationId)
  const value = store?.[key]
  if (Array.isArray(value)) return value
  return value ? [value] : []
}

// Append to the scope queue (continuous sending: never overwrite, never
// refuse a second message). Same id re-enqueued replaces in place (idempotent).
export function setPending(store, item) {
  if (!item || !item.assistantId || !item.conversationId) throw new Error('Pending item missing scope')
  const key = pendingScopeKey(item.assistantId, item.conversationId)
  const queue = pendingQueue(store, item.assistantId, item.conversationId)
  const at = queue.findIndex(row => row.id === item.id)
  const nextQueue = at >= 0
    ? queue.map((row, i) => i === at ? item : row)
    : [...queue, item]
  return { ...(store || {}), [key]: nextQueue }
}
export const enqueuePendingItem = setPending

// Drop queue items: ids given = only those; omitted = whole scope queue.
export function clearPending(store, assistantId, conversationId, ids = null) {
  const key = pendingScopeKey(assistantId, conversationId)
  const queue = pendingQueue(store, assistantId, conversationId)
  if (!queue.length) return store || {}
  const drop = ids ? new Set(ids) : null
  const nextQueue = drop ? queue.filter(item => !drop.has(item.id)) : []
  const next = { ...(store || {}) }
  if (nextQueue.length) next[key] = nextQueue
  else delete next[key]
  return next
}

// Patch one queued item's text (id given) or the first item (legacy callers).
// Status is preserved: editing a needs_review batch still needs confirmation.
export function patchPendingText(store, assistantId, conversationId, text, id = null) {
  const key = pendingScopeKey(assistantId, conversationId)
  const queue = pendingQueue(store, assistantId, conversationId)
  const at = id ? queue.findIndex(item => item.id === id) : (queue.length ? 0 : -1)
  if (at < 0) return store || {}
  return { ...(store || {}), [key]: queue.map((item, i) =>
    i === at ? { ...item, text: String(text), updatedAt: Date.now() } : item) }
}

// Mark queued items needs_review: ids given = only those; omitted = all
// currently queued (current turn failed/stopped, whole batch waits).
export function markNeedsReview(store, assistantId, conversationId, ids = null) {
  const key = pendingScopeKey(assistantId, conversationId)
  const queue = pendingQueue(store, assistantId, conversationId)
  if (!queue.length) return store || {}
  const mark = ids ? new Set(ids) : null
  return { ...(store || {}), [key]: queue.map(item =>
    (!mark || mark.has(item.id)) && item.status !== 'needs_review'
      ? { ...item, status: 'needs_review', updatedAt: Date.now() } : item) }
}

// Decide the next batch for a scope. Auto path: only a pending head, taking
// the contiguous pending run (a needs_review head blocks everything behind
// it, order is never jumped). Manual confirm: the whole queue as one batch.
export function takePendingBatch(store, assistantId, conversationId, confirmReview = false) {
  const queue = pendingQueue(store, assistantId, conversationId)
  if (!queue.length) return []
  if (confirmReview) return [...queue]
  if (queue[0].status !== 'pending') return []
  const batch = []
  for (const item of queue) {
    if (item.status !== 'pending') break
    batch.push(item)
  }
  return batch
}

// Settle a sent batch: success removes exactly those ids (messages queued
// during the turn stay for the next batch); failure keeps them needs_review.
export function settlePendingBatch(store, assistantId, conversationId, ids, ok) {
  return ok
    ? clearPending(store, assistantId, conversationId, ids)
    : markNeedsReview(store, assistantId, conversationId, ids)
}

// Compose the model-facing text for a batch. Single item stays verbatim.
// Multiple items keep order and per-item formatting (quote context etc. is
// applied by the caller via formatItem), with an explicit one-reply header.
export function composePendingBatchText(items, formatItem = item => item.text) {
  const rows = (items || []).map(item => String(formatItem(item) ?? ''))
  if (rows.length <= 1) return rows[0] || ''
  const parts = rows.map((text, i) => '【连发 ' + (i + 1) + '/' + rows.length + '】\n' + text)
  return '（我连发了 ' + rows.length + ' 条，请把这几条一起接住，只回一轮，不要逐条重复回复，也不要只回最后一条。）\n\n'
    + parts.join('\n\n')
}

export function recoverPending(raw) {
  if (!raw || typeof raw !== 'object') return null
  if (raw.version !== PENDING_VERSION) return null
  if (typeof raw.id !== 'string' || !raw.id) return null
  if (typeof raw.assistantId !== 'string' || !raw.assistantId) return null
  if (typeof raw.conversationId !== 'string' || !raw.conversationId) return null
  if (typeof raw.text !== 'string') return null
  if (!Array.isArray(raw.attachments)) return null
  if (raw.status !== 'pending' && raw.status !== 'needs_review') return null
  if (!Number.isFinite(raw.createdAt) || !Number.isFinite(raw.updatedAt)) return null
  return {
    version: PENDING_VERSION,
    id: raw.id,
    assistantId: raw.assistantId,
    conversationId: raw.conversationId,
    text: raw.text,
    attachments: raw.attachments.map(normalizePendingAttachment),
    ...(normalizeQuote(raw.quote) ? { quote: normalizeQuote(raw.quote) } : {}),
    status: raw.status,
    bubbleId: typeof raw.bubbleId === 'string' && raw.bubbleId ? raw.bubbleId : 'pending-user-' + raw.id,
    bubbleShown: raw.bubbleShown === true,
    createdAt: raw.createdAt,
    updatedAt: raw.updatedAt,
  }
}

// 形状校验（rescan P1-1）：存成数组/标量算损坏保留原文；条目级
// 无效仍逐条丢弃（单条坏不连坐整包）。
export const validPendingShape = value =>
  !!value && typeof value === 'object' && !Array.isArray(value)

export function loadPendingSends(storage) {
  const raw = readStoredJsonGuarded(storage, PENDING_STORAGE_KEY, {}, validPendingShape).value
  return normalizeStore(raw)
}

export function savePendingSends(storage, store) {
  const sanitized = normalizeStore(store)
  // 假成功改抛错（rescan P1-3/4）：journal 禁写/损坏空写回被拦/
  // 配额失败明示，内存 map 由调用方保留重试。
  if (!storage) throw new Error('本地存储不可用，排队消息未保存')
  centralSet(storage, PENDING_STORAGE_KEY, JSON.stringify(sanitized), { validate: validPendingShape })
  return sanitized
}

// Legacy cleanup only: an old-shape item (bubbleShown=false) whose bubble
// is durably in the conversation AND already has a real assistant reply
// after it was accepted and answered by the old flush; drop it so it is
// never resent and never wedges the queue head. Bubble presence alone is
// NOT acceptance any more: migration resume inserts the bubble for a
// not-yet-sent legacy item, and a failed/stopped legacy flush leaves a
// failure placeholder after the bubble — both must stay needs_review for
// the user to confirm or withdraw, never silently dropped. New continuous
// items (bubbleShown=true) are authoritative until the batch settles.
export function clearAcceptedPending(store, conversations) {
  let next = store || {}
  for (const queue of Object.values(store || {})) {
    for (const item of (Array.isArray(queue) ? queue : [queue])) {
      if (!item || item.status !== 'needs_review' || item.bubbleShown) continue
      const conversation = (conversations?.[item.assistantId] || []).find(c => c.id === item.conversationId)
      const messages = conversation?.messages || []
      const at = messages.findIndex(m => m.role === 'user'
        && m.id === pendingBubbleId(item) && m.content === item.text.trim())
      if (at < 0) continue
      const answered = messages.slice(at + 1).some(m => m.role === 'assistant'
        && !m.incomplete && !m.nonFactual
        && ((typeof m.content === 'string' && m.content.trim()
          && !m.content.includes('（回复未完成')) || m.attachments?.length))
      if (answered) next = clearPending(next, item.assistantId, item.conversationId, [item.id])
    }
  }
  return next
}
