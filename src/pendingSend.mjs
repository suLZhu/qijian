import { readStoredJsonGuarded } from './corruptBackup.mjs'
import {centralSet} from './centralWriteGate.mjs'
import {normalizeQuote} from './chatQuote.mjs'
import {isPrivateMemory} from './memoryPrivacy.mjs'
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
// 私密保护标记（审计高风险2）：随队列落盘，退后台/切窗也不
// 降级为外部工具可用的普通回合。该标记不是召回授权；实际召回
// 由 memoryPrivacy 当下门控，恢复及非直接来源不可扩大。
export const PENDING_PRIVACY_INTENT = 'L3_intimate'
export const PENDING_INTENT_SOURCES = ['direct', 'quick-reply', 'mini-chat', 'voice', 'restore-review']
export const validPrivacyIntent = value => value === PENDING_PRIVACY_INTENT ? value : undefined
export const validIntentSource = value =>
  PENDING_INTENT_SOURCES.includes(value) ? value : undefined
// 整批任一绑定私密意图 → 整批私密（最严口径，不拆批扩大权限）。
export function pendingBatchPrivacyIntent(batch) {
  return (batch || []).some(item => validPrivacyIntent(item?.privacyIntent))
    ? PENDING_PRIVACY_INTENT : undefined
}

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
 * @property {'L3_intimate'} [privacyIntent] 入队时绑定的私密意图（审计2）
 * @property {string} [intentSource] 意图来源 direct/quick-reply/mini-chat/voice/restore-review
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
    bubbleId = null, bubbleShown = false, privacyIntent = null, intentSource = null } = opts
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
    ...(validPrivacyIntent(privacyIntent) ? { privacyIntent: PENDING_PRIVACY_INTENT } : {}),
    ...(validIntentSource(intentSource) ? { intentSource } : {}),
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
export function patchPendingText(store, assistantId, conversationId, text, id = null, intent = null) {
  const key = pendingScopeKey(assistantId, conversationId)
  const queue = pendingQueue(store, assistantId, conversationId)
  const at = id ? queue.findIndex(item => item.id === id) : (queue.length ? 0 : -1)
  if (at < 0) return store || {}
  return { ...(store || {}), [key]: queue.map((item, i) => {
    if (i !== at) return item
    const next = { ...item, text: String(text), updatedAt: Date.now() }
    // 编辑排队气泡时按编辑那一刻重新绑定意图：改成私密话题升私密，
    // 改回日常降回普通；不传 intent（旧调用）保持原绑定不动。
    if (intent && typeof intent === 'object') {
      if (validPrivacyIntent(intent.privacyIntent)) next.privacyIntent = PENDING_PRIVACY_INTENT
      else delete next.privacyIntent
      if (validIntentSource(intent.intentSource)) next.intentSource = intent.intentSource
    }
    return next
  }) }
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
  const rows = (items || []).map((item, index) => String(formatItem(item, index) ?? ''))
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
    ...(validPrivacyIntent(raw.privacyIntent) ? { privacyIntent: PENDING_PRIVACY_INTENT } : {}),
    ...(validIntentSource(raw.intentSource) ? { intentSource: raw.intentSource } : {}),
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

// 已回复对账（240 真机）：批次真被接住并回复过就清掉队列状态，
// 不留「等待确认」假标签、不重发、不堵队头。旧实现只清
// bubbleShown=false 的旧存量，连续发送新气泡（bubbleShown=true）
// 回复已落屏、状态却没清时永远挂着标签，他只能整批重发。
// 判据收紧防误清真失败：气泡之后跳过同批排队气泡与工作流细线条，
// 紧跟的必须是真回复（非 incomplete、非 nonFactual、非失败占位）；
// 中间隔着用户新话的回复不算接住这批，失败占位/半截不算已答。
export function pendingItemAnswered(item, messages, queuedBubbleIds) {
  const bubbleId = pendingBubbleId(item)
  const at = (messages || []).findIndex(m => m?.role === 'user' && m.id === bubbleId &&
    (item.bubbleShown || m.content === item.text.trim()))
  if (at < 0) return false
  // A slow voice transcription can be enqueued after a later text turn is
  // dispatched. Only the reply's actual input IDs prove that voice was answered.
  // Explicit receipts also allow an intervening unrelated user bubble.
  const exact=(messages||[]).slice(at+1).findLast(m=>m?.role==='assistant'&&
    Array.isArray(m.replyToUserIds)&&m.replyToUserIds.includes(bubbleId))
  if(exact){
    const text=typeof exact.content==='string'?exact.content.trim():''
    return !exact.incomplete&&!exact.taskRunId&&!exact.nonFactual&&!text.includes('（回复未完成')&&!!(text||exact.attachments?.length)
  }
  // Legacy messages without a receipt retain the old conservative heuristic;
  // a new reply to another input must never be taken as proof.
  for (let i = at + 1; i < messages.length; i++) {
    const m = messages[i]
    if (!m) continue
    if (m.role === 'user') {
      if (queuedBubbleIds?.has(m.id)) continue
      return false
    }
    if (m.role !== 'assistant') continue
    if (m.taskRunId || m.nonFactual) continue
    if (Array.isArray(m.replyToUserIds)) return false
    if (m.incomplete) return false
    const text = typeof m.content === 'string' ? m.content.trim() : ''
    if (text.includes('（回复未完成')) return false
    return !!(text || m.attachments?.length)
  }
  return false
}

export function clearAcceptedPending(store, conversations) {
  let next = store || {}
  for (const queue of Object.values(store || {})) {
    const rows = Array.isArray(queue) ? queue : [queue]
    const queuedBubbleIds = new Set(rows.filter(Boolean).map(item => pendingBubbleId(item)))
    for (const item of rows) {
      // pending 同样对账：回复已紧跟气泡落屏还留 pending，
      // 回前台续跑会整批重发一遍（240 重复生成）。
      if (!item) continue
      const conversation = (conversations?.[item.assistantId] || []).find(c => c.id === item.conversationId)
      if (!conversation) continue
      if (pendingItemAnswered(item, conversation.messages || [], queuedBubbleIds))
        next = clearPending(next, item.assistantId, item.conversationId, [item.id])
    }
  }
  return next
}

// ── 持久确认才 dispatch（审计高风险4）──
// 整批先标 needs_review 并落盘，落盘成功才允许向上游 dispatch：
// 进程在途被杀重启后批次是等待确认，绝不自动重发。落盘失败返回
// ok:false 且内存批次同样转 needs_review（本会话不自动重复、气泡
// 可见可确认重试）；存储里的旧 pending 只代表原始意图未被接住，
// 重启续跑一次不构成已 dispatch 的重复。调用方必须查 ok。
export function persistPendingBatchForDispatch(storage, store, assistantId, conversationId, ids) {
  const next = markNeedsReview(store, assistantId, conversationId, ids)
  try {
    savePendingSends(storage, next)
    return { ok: true, store: next, error: null }
  } catch (error) {
    return { ok: false, store: next, error }
  }
}

// ── 恢复对账（审计高风险3）──
// 恢复范围内队列与恢复后的真实会话对账：
// - 范围外助手（assistants 给定时不在名单内）原样不动，不无条件全清；
// - 会话在恢复后不存在 → 孤儿清理（气泡无处上屏确认，留着只会堵队）；
// - strict（replace 回到那一天/按助手替换）：气泡不在恢复后会话里
//   = 备份之后的内容已被回滚，清理，绝不补气泡复活进历史上下文；
// - 非 strict（merge 并集）：本机气泡可能还没落进会话存储，保留
//   隔离待审，恢复后补气泡可见、由用户确认或撤回；
// - 保留的一律转 needs_review：恢复后不自动发送未确认内容；
// - 气泡存在时，以恢复后的真实用户气泡为唯一权威：正文、附件、
//   引用不能从更新的旧队列回填，哪怕 ID 相同。旧纯语音条正文可
//   为空，附件 voiceTranscript 仍由原有发送路径恢复。
// - 保留的 L3 标记只用于保护；恢复队列来源统一 restore-review，
//   绝不能凭旧 direct 标签或恢复的旧邀请打开私密召回。
// conversations: Record<assistantId, [{id, messages:[{id,role,content,privacyLevel,attachments}]}]>
// 返回 {store, kept, dropped, isolated}。
export function reconcilePendingAfterRestore(store, { conversations = {}, strict = false, assistants = null } = {}) {
  const scope = assistants ? new Set(assistants) : null
  let next = store || {}
  let kept = 0, dropped = 0, isolated = 0
  for (const queue of Object.values(store || {})) {
    for (const item of (Array.isArray(queue) ? queue : [queue])) {
      if (!item) continue
      if (scope && !scope.has(item.assistantId)) continue
      const conversation = (conversations?.[item.assistantId] || [])
        .find(c => c && c.id === item.conversationId)
      const bubble = conversation?.messages?.find(m => m && m.id === pendingBubbleId(item))
      // 已真回复过的批次恢复后直接清掉，不隔离成等待确认假标签（240）。
      const queueRows = Array.isArray(queue) ? queue : [queue]
      if (conversation && bubble?.role === 'user' && pendingItemAnswered(
        item, conversation.messages || [],
        new Set(queueRows.filter(Boolean).map(row => pendingBubbleId(row))))) {
        next = clearPending(next, item.assistantId, item.conversationId, [item.id])
        dropped++
        continue
      }
      if (!conversation || (strict && !bubble) || (bubble && bubble.role !== 'user')) {
        next = clearPending(next, item.assistantId, item.conversationId, [item.id])
        dropped++
        continue
      }
      // 同一个 ID 在备份后可能已编辑，不能只用 ID 对账。气泡存在
      // 就重建待审负载；merge 中尚未落盘的本机气泡才可保留原意图。
      const text = bubble ? String(bubble.content ?? '') : item.text
      const attachments = bubble
        ? (Array.isArray(bubble.attachments) ? bubble.attachments : []).map(normalizePendingAttachment)
        : (item.attachments || [])
      const quote = normalizeQuote(bubble ? bubble.quote : item.quote)
      const privacyIntent = bubble
        ? (isPrivateMemory(bubble)||isPrivateMemory(conversation)||quote?.private
          ||(text===item.text&&validPrivacyIntent(item.privacyIntent))
          ? PENDING_PRIVACY_INTENT : undefined)
        : validPrivacyIntent(item.privacyIntent)
      const patched = {
        ...item, status: 'needs_review', text, attachments,
        bubbleShown: !!bubble || item.bubbleShown,
        ...(privacyIntent ? { privacyIntent } : {}),
        intentSource: 'restore-review',
        updatedAt: Date.now(),
      }
      if (quote) patched.quote=quote
      else delete patched.quote
      if (!privacyIntent) delete patched.privacyIntent
      next = setPending(next, patched)
      kept++
      if (item.status !== 'needs_review') isolated++
    }
  }
  return { store: next, kept, dropped, isolated }
}
