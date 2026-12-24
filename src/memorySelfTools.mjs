// 记忆自主维护工具：助手维护自己名下的原生长期记忆。
//
// 复用现有层，不另建库：
// - 长期/事实/事件记录在 IndexedDB items（memoryDatabase.memoryTransaction，
//   按 assistantId 分区，单事务原子写，抛错整批回滚）；
// - 滚动跨窗摘要在 midTermMemory（7 天，manual 字段整理轮不覆盖）；
// - 召回走 memoryRecall.selectMemoryRecall（与聊天注入同一口径）；
// - 向量索引是记录上的 embedding + vectorRecall 独立库，reindex 只做
//   本机可验证的同步检查与状态登记，向量补齐走既有同步通道；
// - Latent 是外部 MCP 私池，本工具不碰（无删除工具的边界不变）。
//
// 边界：assistantId 只认调用方绑定的会话身份，参数里带别的助手 id
// 直接拒绝；原始聊天只读（只回来源引用，不改消息）；永久删除不提供
// ——destroy/purge/delete 一律明确拒绝，删要顾惟在界面确认；群聊
// 上下文不读 L3 私密记忆。每次修改带原因、进 history 版本链，可回滚
// 到任一旧版本；批量先预览 diff 拿 token，状态变了 token 失效整批
// 拒绝，不半落盘。
import { memoryTransaction } from './memoryDatabase.mjs'
import { ordinaryRestoreWriteError } from './restoreWriteGate.mjs'
import { normalizeMemory, reviseMemory } from './memorySchema.mjs'
import { eligibleForRecall, tierForMemory } from './memoryActivity.mjs'
import { isPrivateMemory } from './memoryPrivacy.mjs'
import { normalizeFactKey, recordFactKind } from './memoryFactKind.mjs'
import { selectMemoryRecall } from './memoryRecall.mjs'
import { recallQueryTerms, expandRecallTerms, isGenericRecallTerm } from './explicitRecall.mjs'
import { correctMidTermDay, listMidTermDays, readMidTermState, searchMidTermIndex } from './midTermMemory.mjs'

export const MEMORY_SELF_TOOL_NAMES = [
  'memory_list', 'memory_search', 'memory_read', 'memory_correct',
  'memory_supersede', 'memory_merge', 'memory_archive', 'memory_restore',
  'memory_summary_edit', 'memory_conflict_scan', 'memory_reindex',
  'memory_batch_edit', 'memory_recall_debug',
]
export const isMemorySelfTool = name => MEMORY_SELF_TOOL_NAMES.includes(name)

const def = (name, description, properties, required = []) => ({
  type: 'function',
  function: { name, description, parameters: { type: 'object', properties, required, additionalProperties: false } },
})
const reasonProp = { type: 'string', description: '为什么改（一句话，进版本历史）' }
const idProp = { type: 'string', description: '记忆 id（memory_list/memory_search 结果里的 id）' }

export function memorySelfToolSchemas() {
  return [
    def('memory_list', '列你自己名下的长期记忆（分页简报：id/标题/摘要/类别/状态/版本）。只看自己的，改不了另一位的。lifecycle 可筛 active/archived/candidate/rejected，trash=true 看回收站。',
      { lifecycle: { type: 'string', enum: ['active', 'archived', 'candidate', 'rejected'] }, trash: { type: 'boolean' }, offset: { type: 'number' }, limit: { type: 'number', description: '每页默认 20，最多 50' } }),
    def('memory_search', '在你自己的长期记忆里按关键词搜（标题/正文/摘要/关键词），带状态与版本；也带近 7 天滚动摘要的事件命中。原始聊天原文用 search_history，这里只搜已沉淀的记忆。',
      { query: { type: 'string' }, limit: { type: 'number', description: '默认 10，最多 30' }, includeArchived: { type: 'boolean', description: '默认 true，归档也搜' } }, ['query']),
    def('memory_read', '读一条自己的记忆全文：正文、摘要、来源引用、事实类型、版本历史（每版原因与时间）。原始聊天只读，这里只给来源锚点。',
      { id: idProp }, ['id']),
    def('memory_correct', '纠正自己的一条记忆（标题/正文/关键词/类别/事实类型），必须给原因；纠正标记后后台整理不会用旧证据把它覆盖回去。expectedVersion 与当前版本不一致会拒绝（防并发改错）。不全局替换，只改这一条。',
      { id: idProp, title: { type: 'string' }, content: { type: 'string' }, keywords: { type: 'string' }, category: { type: 'string' }, factKind: { type: 'string', enum: ['fact', 'joke', 'hypothesis', 'mood', 'changed'], description: '事实/玩笑/假设/临时情绪/已变更' }, expectedVersion: { type: 'number' }, reason: reasonProp }, ['id', 'reason']),
    def('memory_supersede', '新值取代旧值：给旧 id 和新正文（或已有新记录 id），旧条退役为历史事实不再当现状召回，新条链回旧条。值变了（工资/城市/作息等）用这个，不要直接改掉旧值丢历史。',
      { id: idProp, content: { type: 'string', description: '新值正文（与 newId 二选一）' }, title: { type: 'string' }, keywords: { type: 'string' }, category: { type: 'string' }, factKey: { type: 'string', description: '稳定英文键如 salary/city/job' }, newId: { type: 'string', description: '已有的新记录 id' }, reason: reasonProp }, ['id', 'reason']),
    def('memory_merge', '把几条重复/同题记忆合并成一条：ids 至少两条，survivorId 指定保留哪条（默认第一条），正文/关键词/来源合并，其余退役指向保留条。必须给原因。',
      { ids: { type: 'array', items: { type: 'string' } }, survivorId: { type: 'string' }, content: { type: 'string', description: '合并后的正文（不给则拼接各条）' }, title: { type: 'string' }, reason: reasonProp }, ['ids', 'reason']),
    def('memory_archive', '归档自己的一条记忆：不再主动浮现，明确问到仍可召回，memory_restore 可恢复。不是删除。',
      { id: idProp, reason: reasonProp }, ['id', 'reason']),
    def('memory_restore', '恢复自己的一条记忆：从归档/回收站恢复为生效；给 toVersion 则回滚正文到那个版本（回滚本身也进版本历史，不抹掉后来的版本）。',
      { id: idProp, toVersion: { type: 'number', description: '回滚到的版本号（memory_read 历史里看）' }, reason: reasonProp }, ['id', 'reason']),
    def('memory_summary_edit', '改摘要：给 id 改该条记忆的摘要；给 date（YYYY-MM-DD）改近 7 天滚动摘要那天的 detail/highlights。改过的字段标 manual，后台整理重生成不会覆盖。必须给原因。',
      { id: idProp, date: { type: 'string' }, summary: { type: 'string' }, detail: { type: 'string' }, highlights: { type: 'array', items: { type: 'string' } }, reason: reasonProp }, ['reason']),
    def('memory_conflict_scan', '扫描自己记忆里的冲突：同 factKey 多个现行值、重复正文、取代链断裂、归档却置顶、带性别代词但无确认资料等。只报告不自动改，按可信度（手动纠正/用户亲口 > 新证据）给建议。',
      { limit: { type: 'number', description: '最多报几组，默认 20' } }),
    def('memory_reindex', '重建/校验自己的记忆索引：operation=start 启动异步校验（摘要与正文同步、缺向量计数、失效向量清理），status 查进度与结果。词面召回是实时扫描不依赖预建索引；向量补齐走既有同步通道，这里如实报缺口。',
      { operation: { type: 'string', enum: ['start', 'status'] } }, ['operation']),
    def('memory_batch_edit', '批量改自己的记忆：operations 每项 {id, action:correct/archive/restore, title/content/keywords/category}。先 mode=preview 看 diff 拿 previewToken，确认后 mode=apply 带 token 执行；预览后状态变了 token 失效整批拒绝。整批一个事务，要么全成要么全不改。',
      { mode: { type: 'string', enum: ['preview', 'apply'] }, previewToken: { type: 'string' }, reason: reasonProp,
        operations: { type: 'array', items: { type: 'object', properties: {
          id: { type: 'string' }, action: { type: 'string', enum: ['correct', 'archive', 'restore'] },
          title: { type: 'string' }, content: { type: 'string' }, keywords: { type: 'string' }, category: { type: 'string' },
          expectedVersion: { type: 'number' },
        }, required: ['id', 'action'], additionalProperties: false } } }, ['mode', 'operations', 'reason']),
    def('memory_recall_debug', '召回调试：给一句问话，看这句会召回你哪些记忆（通道/分数/理由）、哪些被挡下及原因（归档/已替代/玩笑/敏感/冷却等），与聊天注入同一口径。只读，不改冷却账。',
      { query: { type: 'string' } }, ['query']),
  ]
}

const clip = (v, n) => typeof v === 'string' ? v.trim().slice(0, n) : ''
export const memoryVersionOf = row => (Array.isArray(row?.history) ? row.history.length : 0) + 1

function brief(row) {
  return {
    id: row.id, title: clip(row.title, 120), summary: clip(row.summary ?? row.content, 200),
    category: row.category || '', lifecycle: row.lifecycle, tier: tierForMemory(row),
    factKind: recordFactKind(row), ...(row.factState ? { factState: row.factState } : {}),
    ...(row.factKey ? { factKey: row.factKey } : {}),
    version: memoryVersionOf(row), updatedAt: row.updatedAt || null,
    ...(row.deletedAt ? { trashedAt: row.deletedAt } : {}),
    ...(row.manualCorrection ? { manualCorrection: true } : {}),
    recallable: eligibleForRecall(row),
  }
}
function full(row) {
  return {
    ...brief(row), content: clip(row.content, 4000), keywords: clip(row.keywords, 500),
    createdBy: row.createdBy || '', createdAt: row.createdAt || null, occurredAt: row.occurredAt || null,
    source: row.source ? { sessionId: row.source.sessionId || '', startMessageId: row.source.startMessageId || '', endMessageId: row.source.endMessageId || '', occurredAt: row.source.occurredAt || null } : null,
    sourceMessageIds: Array.isArray(row.sourceMessageIds) ? row.sourceMessageIds.slice(0, 20) : [],
    ...(row.supersededBy ? { supersededBy: row.supersededBy } : {}),
    ...(row.previousFactId ? { previousFactId: row.previousFactId } : {}),
    ...(row.mergedFrom ? { mergedFrom: row.mergedFrom } : {}),
    hasEmbedding: Array.isArray(row.embedding) && row.embedding.length > 0,
    history: (Array.isArray(row.history) ? row.history : []).map((h, i) => ({
      version: i + 1, changedAt: h.changedAt || null, reason: clip(h.reason, 120),
      title: clip(h.state?.title, 120), summary: clip(h.state?.summary, 200), lifecycle: h.state?.lifecycle || '',
    })),
    note: '原始聊天只读：来源锚点可用 read_context 回看原文，记忆工具不改聊天记录。',
  }
}
const diffOf = (before, after) => {
  const fields = ['title', 'content', 'summary', 'keywords', 'category', 'lifecycle', 'factKind', 'factState', 'deletedAt']
  const diff = {}
  for (const f of fields) {
    const a = before?.[f] ?? null, b = after?.[f] ?? null
    if (JSON.stringify(a) !== JSON.stringify(b)) diff[f] = { from: typeof a === 'string' ? clip(a, 200) : a, to: typeof b === 'string' ? clip(b, 200) : b }
  }
  return diff
}
// 修改后正文变了，旧向量即失效：清掉等既有同步通道补齐，不拿旧向量冒充新正文。
const dropStaleVector = (before, after) =>
  (before.title !== after.title || before.content !== after.content || before.keywords !== after.keywords)
    ? { ...after, embedding: undefined, embedModel: '' } : after

function requireReason(args) {
  const reason = clip(args.reason, 200)
  if (!reason) throw Error('修改记忆必须给 reason（为什么改，进版本历史）')
  return reason
}
function findOwn(rows, id, { allowTrash = false } = {}) {
  const row = rows.find(r => r.id === clip(id, 200))
  if (!row) throw Error('自己的记忆里找不到这条 id（另一位的记忆不可见也不可改）')
  if (row.deletedAt && !allowTrash) throw Error('这条在回收站，先 memory_restore 恢复再改')
  return row
}
function checkVersion(row, expected) {
  if (expected !== undefined && Number(expected) !== memoryVersionOf(row))
    throw Error('版本冲突：这条已是 v' + memoryVersionOf(row) + '，你按 v' + expected + ' 改的。先 memory_read 看最新再改，未做任何修改')
}

// 纯冲突扫描（可单测）：只报告，不改数据。
export function scanMemoryConflicts(rows, { pronounConfirmed = false, limit = 20 } = {}) {
  const live = (rows || []).filter(r => !r.deletedAt)
  const conflicts = []
  const byKey = new Map()
  for (const row of live) {
    const key = normalizeFactKey(row.factKey)
    if (!key || recordFactKind(row) !== 'fact' || row.factState === 'superseded' || row.factState === 'retracted') continue
    if (!['active', 'archived'].includes(row.lifecycle)) continue
    byKey.set(key, [...(byKey.get(key) || []), row])
  }
  const trust = row => (row.manualCorrection ? 3 : 0) + (row.createdBy === 'user' ? 2 : 0) +
    Math.min(1, (Date.parse(row.source?.occurredAt || row.occurredAt || row.updatedAt || '') || 0) / 1e13)
  for (const [key, group] of byKey) {
    const contents = new Set(group.map(r => clip(r.content, 400)))
    if (group.length > 1 && contents.size > 1) {
      const ranked = [...group].sort((a, b) => trust(b) - trust(a))
      conflicts.push({ type: 'fact-key', factKey: key, ids: group.map(r => r.id),
        detail: '同一 factKey「' + key + '」有 ' + group.length + ' 个现行值',
        suggestion: '可信度最高的是 ' + ranked[0].id + '（' + (ranked[0].manualCorrection ? '手动纠正' : ranked[0].createdBy === 'user' ? '用户亲口' : '证据最新') + '）；其余用 memory_supersede 退役或 memory_merge 合并，不要直接删' })
    }
  }
  const byContent = new Map()
  for (const row of live) {
    if (!['active', 'archived'].includes(row.lifecycle) || row.factState === 'superseded') continue
    const key = clip(row.content, 400)
    if (key) byContent.set(key, [...(byContent.get(key) || []), row])
  }
  for (const group of byContent.values())
    if (group.length > 1) conflicts.push({ type: 'duplicate', ids: group.map(r => r.id),
      detail: '正文完全相同的 ' + group.length + ' 条', suggestion: 'memory_merge 合并成一条' })
  const ids = new Set(live.map(r => r.id))
  for (const row of live) {
    if (row.supersededBy && !ids.has(row.supersededBy))
      conflicts.push({ type: 'broken-chain', ids: [row.id], detail: '已被替代但新条 ' + row.supersededBy + ' 不存在', suggestion: 'memory_read 核对；确认新值后 memory_supersede 重新链，或 memory_restore 恢复本条' })
    if (row.lifecycle === 'archived' && (row.tier === 'pinned' || row.activityTier === 'pinned'))
      conflicts.push({ type: 'archived-pinned', ids: [row.id], detail: '已归档却仍置顶', suggestion: '恢复或取消置顶，二选一' })
    if (!pronounConfirmed && /[他她](?:说|的|是|想|去|来|会|要|在)/u.test(String(row.content || '')))
      conflicts.push({ type: 'pronoun-unconfirmed', ids: [row.id], detail: '正文带性别代词，但结构化资料未确认代词',
        suggestion: '核对原话后用 memory_correct 把这一条改成人名/「用户」；不要全局替换，引用原话的保留原样' })
  }
  return conflicts.slice(0, Math.max(1, Math.min(50, Math.trunc(limit) || 20)))
}

const hashText = text => { let h = 0x811c9dc5; for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 0x01000193) } return (h >>> 0).toString(36) }

// 默认存储适配：真实 IndexedDB 事务。测试可注入同形 store。
export function defaultMemorySelfStore(assistantId, db) {
  return {
    read: () => memoryTransaction(assistantId, undefined, db),
    write: mutate => memoryTransaction(assistantId, (rows, store) => mutate(rows, {
      put: row => store.put(row), add: row => store.add(row),
    }), db),
  }
}

const REINDEX_KEY = person => 'ai-home.memoryReindex.' + encodeURIComponent(person)
// 状态落盘失败（写闸/配额）时的会话内备忘：status 如实报本会话
// 任务与 persisted:false，不假装已落盘、也不报无任务（scan77 P2
// 假成功：旧实现 start 返回 ok、job 从未落盘，status 查无此任务）。
const reindexJobMemo = new Map()
function readReindexJob(person, storage) {
  try {
    const stored = JSON.parse(storage?.getItem(REINDEX_KEY(person)) || 'null')
    if (stored) return stored
  } catch { /* 落盘状态读坏走备忘 */ }
  return reindexJobMemo.get(String(person)) || null
}
function writeReindexJob(person, job, storage) {
  // 三窗口写闸：重索引任务状态恢复未结束不落盘拼代。
  if (!ordinaryRestoreWriteError(storage)) {
    try {
      storage?.setItem(REINDEX_KEY(person), JSON.stringify(job))
      if (storage?.getItem(REINDEX_KEY(person)) === JSON.stringify(job)) {
        reindexJobMemo.delete(String(person))
        return true
      }
    } catch { /* 落盘失败走备忘并如实报 persisted:false */ }
  }
  reindexJobMemo.set(String(person), { ...job, persisted: false })
  return false
}

// assistantId 只认调用方绑定；context: private|group|workflow。
export async function runMemorySelfTool(name, args = {}, options = {}) {
  const { assistantId, context = 'private', store, storage, now = Date.now, pronounConfirmed = false, idFactory } = options
  if (!assistantId) throw Error('记忆工具需要当前助手身份')
  if (!isMemorySelfTool(name)) throw Error('未知记忆工具')
  const input = args && typeof args === 'object' ? args : {}
  // 身份绑定：参数里带别的助手直接拒绝，不静默忽略装没事。
  for (const key of ['assistantId', 'person', 'ownerId', 'targetAssistantId'])
    if (input[key] !== undefined && String(input[key]) !== String(assistantId))
      throw Error('拒绝：记忆按助手隔离，只能维护自己名下的，不能改另一位的（' + key + ' 与当前助手不一致）')
  if (['delete', 'destroy', 'purge', 'remove'].includes(String(input.operation || input.action || '')))
    throw Error('拒绝：永久删除不由助手执行。归档用 memory_archive；彻底删需用户在界面回收站确认销毁')
  const db = store || defaultMemorySelfStore(assistantId, options.db)
  const visible = row => context !== 'group' || !isPrivateMemory(row)
  const guardVisible = row => { if (!visible(row)) throw Error('群聊上下文不读私密（L3）记忆，回私聊再看'); return row }
  const stamp = () => new Date(now()).toISOString()
  const nextId = idFactory || (() => crypto.randomUUID())

  if (name === 'memory_list') {
    const rows = (await db.read()).filter(visible)
      .filter(r => (input.trash === true ? !!r.deletedAt : !r.deletedAt))
      .filter(r => !input.lifecycle || r.lifecycle === input.lifecycle)
      .sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')))
    const offset = Math.max(0, Math.trunc(Number(input.offset) || 0))
    const limit = Math.min(50, Math.max(1, Math.trunc(Number(input.limit) || 20)))
    return { ok: true, total: rows.length, offset, nextOffset: offset + limit < rows.length ? offset + limit : null,
      records: rows.slice(offset, offset + limit).map(brief) }
  }
  if (name === 'memory_search') {
    const query = clip(input.query, 200)
    if (!query) throw Error('memory_search 需要 query')
    const terms = expandRecallTerms(recallQueryTerms(query), query).filter(t => !isGenericRecallTerm(t))
    const rows = (await db.read()).filter(visible).filter(r => !r.deletedAt)
      .filter(r => input.includeArchived === false ? r.lifecycle === 'active' : ['active', 'archived'].includes(r.lifecycle))
      .map(row => {
        const hay = (row.title + '\n' + (row.summary || '') + '\n' + (row.content || '') + '\n' + (row.keywords || '')).toLowerCase()
        const score = terms.reduce((s, t) => s + (hay.includes(t) ? t.length : 0), 0) +
          (hay.includes(query.toLowerCase()) ? query.length : 0)
        return { row, score }
      }).filter(x => x.score > 0).sort((a, b) => b.score - a.score)
    const limit = Math.min(30, Math.max(1, Math.trunc(Number(input.limit) || 10)))
    return { ok: true, query, total: rows.length, records: rows.slice(0, limit).map(x => brief(x.row)),
      midTermEvents: searchMidTermIndex(assistantId, query, { limit: 6, storage }),
      note: rows.length ? '这是已沉淀的记忆；要核对原话用 search_history。' : '记忆里没命中，不等于没发生过，可换说法或用 search_history 翻原话。' }
  }
  if (name === 'memory_read') {
    const row = guardVisible(findOwn(await db.read(), input.id, { allowTrash: true }))
    return { ok: true, record: full(row) }
  }
  if (name === 'memory_conflict_scan') {
    const rows = (await db.read()).filter(visible)
    const conflicts = scanMemoryConflicts(rows, { pronounConfirmed, limit: input.limit })
    return { ok: true, scanned: rows.length, conflicts,
      note: conflicts.length ? '只报告未自动修改；处理时逐条给原因，不要批量全局替换。' : '没扫到冲突。' }
  }
  if (name === 'memory_recall_debug') {
    const query = clip(input.query, 500)
    if (!query) throw Error('memory_recall_debug 需要 query')
    const rows = (await db.read()).filter(visible)
    const result = selectMemoryRecall(rows, query, { now: now(), assistantId, ignoreCooldown: false })
    return { ok: true, query, terms: result.terms,
      selected: result.hits.map(h => ({ id: h.record.id, title: clip(h.record.title, 120), channel: h.channel, reason: h.reason })),
      filtered: result.filtered.slice(0, 30),
      midTermEvents: searchMidTermIndex(assistantId, query, { limit: 6, storage }),
      note: '与聊天注入同一口径；调试不记冷却账、不改召回计数。' }
  }
  if (name === 'memory_reindex') {
    const jobStorage = storage ?? (() => { try { return globalThis.localStorage } catch { return null } })()
    if (input.operation === 'status') {
      const job = readReindexJob(assistantId, jobStorage)
      return { ok: true, job: job || { status: 'none', note: '还没跑过 reindex，operation=start 启动' } }
    }
    if (input.operation !== 'start') throw Error('memory_reindex operation 只能 start/status')
    const existing = readReindexJob(assistantId, jobStorage)
    if (existing?.status === 'running' && now() - (existing.startedAt || 0) < 10 * 60000)
      return { ok: true, job: existing, note: '已有 reindex 在跑，operation=status 查进度' }
    // 写闸期间不启动：任务状态落不了盘、校验修复写也会被记忆库
    // 写闸拒，启动只会假成功。明示未启动，恢复结束后再跑。
    const gateError = ordinaryRestoreWriteError(jobStorage)
    if (gateError) return { ok: false, job: { status: 'not-started', persisted: false },
      note: '备份恢复未结束，reindex 未启动（未假装已启动）；恢复完成后再启动' }
    const job = { id: 'reindex-' + now().toString(36), status: 'running', startedAt: now(), scanned: 0 }
    const jobPersisted = writeReindexJob(assistantId, job, jobStorage)
    // 异步跑：分片校验，状态落 localStorage 可查；失败如实标 failed。
    const run = (async () => {
      try {
        const rows = await db.read()
        let summaryFixed = 0, missingEmbedding = 0, eligible = 0
        const fixes = []
        for (const row of rows) {
          if (eligibleForRecall(row)) eligible++
          if (row.lifecycle === 'active' && !row.deletedAt && !(Array.isArray(row.embedding) && row.embedding.length)) missingEmbedding++
          // 摘要/当前态与正文漂移（旧版写入/恢复合并）：以正文为准同步。
          if (!row.deletedAt && row.currentState && row.currentState.summary !== row.content && !row.manualSummary) {
            fixes.push({ ...row, summary: row.content, currentState: { ...row.currentState, summary: row.content, title: row.title, lifecycle: row.lifecycle } })
            summaryFixed++
          }
        }
        if (fixes.length) await db.write((current, tx) => {
          const byId = new Map(current.map(r => [r.id, r]))
          for (const fix of fixes) {
            const cur = byId.get(fix.id)
            // 校验期间被改过的不覆盖，只同步仍与扫描时一致的。
            if (cur && cur.updatedAt === fix.updatedAt && cur.content === fix.content) tx.put(fix)
          }
        })
        writeReindexJob(assistantId, { ...job, status: 'done', finishedAt: now(), scanned: rows.length,
          eligible, summaryFixed, missingEmbedding,
          note: '词面召回实时扫描已校验；缺向量的 ' + missingEmbedding + ' 条由既有向量同步通道补齐（未配置向量模型时走词面召回）。' }, jobStorage)
      } catch (error) {
        writeReindexJob(assistantId, { ...job, status: 'failed', finishedAt: now(), error: String(error?.message || error).slice(0, 200) }, jobStorage)
      }
    })()
    if (options.awaitReindex) await run
    const currentJob = readReindexJob(assistantId, jobStorage) || job
    return { ok: true, job: currentJob,
      note: jobPersisted || currentJob.persisted !== false
        ? '已启动，operation=status 查进度'
        : '已启动，但任务状态未能落盘（存储空间不足？）；本会话内 operation=status 可查，重启后查不到' }
  }
  if (name === 'memory_summary_edit' && input.date && !input.id) {
    const reason = requireReason(input)
    const date = clip(input.date, 10)
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw Error('date 要 YYYY-MM-DD')
    const before = listMidTermDays(assistantId, { storage }).find(d => d.date === date) || null
    const patch = {}
    if (typeof input.detail === 'string') patch.detail = input.detail
    if (Array.isArray(input.highlights)) patch.highlights = input.highlights
    if (!Object.keys(patch).length) throw Error('summary_edit 改滚动摘要至少给 detail 或 highlights')
    const after = correctMidTermDay(assistantId, date, patch, { now: now(), storage })
    if (!after) throw Error('滚动摘要保存失败')
    return { ok: true, date, reason, manual: after.manual,
      diff: { detail: { from: clip(before?.detail, 200), to: clip(after.detail, 200) },
        highlights: { from: before?.highlights || [], to: after.highlights } },
      note: '已标 manual，后台整理重生成不会覆盖这一天改过的字段。' }
  }

  // ── 写操作：单事务，校验全过才落盘 ──
  const reason = requireReason(input)
  return db.write((rows, tx) => {
    const at = stamp()
    const commit = (before, after, extra = {}) => {
      let revised = dropStaleVector(before, reviseMemory(before, { ...after, updatedAt: at }, reason, at))
      // 手动摘要不被正文纠正顺手冲掉（纠正不被重生成覆盖同理）。
      if (before.manualSummary && before.summary)
        revised = { ...revised, summary: before.summary, manualSummary: true,
          currentState: { ...revised.currentState, summary: before.summary } }
      tx.put(revised)
      return { ok: true, id: revised.id, version: memoryVersionOf(revised), reason,
        diff: diffOf(before, revised), record: brief(revised),
        sync: { summary: revised.summary === revised.content || revised.manualSummary ? 'ok' : 'summary-kept-manual',
          index: Array.isArray(revised.embedding) && revised.embedding.length ? 'vector-kept' : 'vector-pending-sync' },
        ...extra }
    }
    if (name === 'memory_correct' || (name === 'memory_summary_edit' && input.id)) {
      const row = guardVisible(findOwn(rows, input.id))
      if (row.factState === 'superseded' || row.factState === 'retracted')
        throw Error('这条已退役为历史事实，不覆盖原件；改现行值请找取代它的那条，或 memory_restore 先恢复')
      checkVersion(row, input.expectedVersion)
      const after = { ...row }
      if (name === 'memory_summary_edit') {
        if (typeof input.summary !== 'string' || !input.summary.trim()) throw Error('summary_edit 改记录摘要需要 summary')
        after.summary = clip(input.summary, 1000); after.manualSummary = true
        // reviseMemory 以 content 重写 summary，手动摘要单独保住。
        const revised = { ...reviseMemory(row, { ...after, content: row.content }, reason, at), summary: after.summary, manualSummary: true, updatedAt: at }
        revised.currentState = { ...revised.currentState, summary: after.summary }
        tx.put(revised)
        return { ok: true, id: row.id, version: memoryVersionOf(revised), reason,
          diff: { summary: { from: clip(row.summary, 200), to: clip(after.summary, 200) } }, record: brief(revised),
          sync: { summary: 'manual', index: 'unchanged' }, note: '手动摘要已标记，整理重生成不覆盖。' }
      }
      if (typeof input.title === 'string' && input.title.trim()) after.title = clip(input.title, 160)
      if (typeof input.content === 'string' && input.content.trim()) after.content = clip(input.content, 4000)
      if (typeof input.keywords === 'string') after.keywords = clip(input.keywords, 500)
      if (typeof input.category === 'string' && input.category.trim()) after.category = clip(input.category, 40)
      if (input.factKind !== undefined) {
        if (!['fact', 'joke', 'hypothesis', 'mood', 'changed'].includes(input.factKind)) throw Error('factKind 无效')
        after.factKind = input.factKind
        after.nonFactual = ['joke', 'hypothesis'].includes(input.factKind) ? true : row.nonFactual
      }
      if (JSON.stringify([after.title, after.content, after.keywords, after.category, after.factKind]) ===
          JSON.stringify([row.title, row.content, row.keywords, row.category, row.factKind]))
        throw Error('没有实际改动：至少改一项且与现值不同')
      after.manualCorrection = true; after.correctedAt = at
      return commit(row, after, { note: '已标手动纠正，后台整理不会用旧证据覆盖回去。' })
    }
    if (name === 'memory_archive') {
      const row = guardVisible(findOwn(rows, input.id))
      if (row.lifecycle === 'archived') return { ok: true, id: row.id, already: true, version: memoryVersionOf(row), note: '已经是归档状态' }
      return commit(row, { ...row, lifecycle: 'archived', tier: 'archived', activityTier: 'archived', manualArchive: true })
    }
    if (name === 'memory_restore') {
      const row = guardVisible(findOwn(rows, input.id, { allowTrash: true }))
      if (input.toVersion !== undefined) {
        const target = Math.trunc(Number(input.toVersion))
        const history = Array.isArray(row.history) ? row.history : []
        if (!(target >= 1 && target <= history.length))
          throw Error('toVersion 无效：可回滚版本 1..' + history.length + '（当前 v' + memoryVersionOf(row) + '）')
        const state = history[target - 1].state || {}
        return commit(row, { ...row, title: state.title ?? row.title, content: state.summary ?? row.content,
          keywords: state.keywords ?? row.keywords, category: state.category ?? row.category,
          lifecycle: state.lifecycle && state.lifecycle !== 'archived' ? 'active' : row.lifecycle,
          deletedAt: null, manualCorrection: true, correctedAt: at },
          { rolledBackTo: target, note: '已回滚到 v' + target + ' 的正文；回滚本身是新版本，后来的版本仍在历史里。' })
      }
      if (!row.deletedAt && row.lifecycle === 'active' && row.factState !== 'superseded' && row.factState !== 'retracted')
        return { ok: true, id: row.id, already: true, version: memoryVersionOf(row), note: '已经是生效状态' }
      return commit(row, { ...row, deletedAt: null, lifecycle: 'active', manualArchive: false,
        factState: 'current', supersededBy: undefined,
        tier: row.tier === 'archived' ? 'hot' : row.tier, activityTier: row.activityTier === 'archived' ? 'hot' : row.activityTier })
    }
    if (name === 'memory_supersede') {
      const old = guardVisible(findOwn(rows, input.id))
      if (old.factState === 'superseded') throw Error('这条已经退役，取代它的新条是 ' + (old.supersededBy || '未知'))
      let fresh
      if (input.newId) {
        fresh = guardVisible(findOwn(rows, input.newId))
        if (fresh.id === old.id) throw Error('newId 不能是自己')
        if (fresh.factState === 'superseded' || fresh.factState === 'retracted') throw Error('新条本身已退役，不能拿它取代')
      } else {
        const content = clip(input.content, 4000)
        if (!content) throw Error('memory_supersede 需要新正文 content 或已有 newId')
        if (content === clip(old.content, 4000)) throw Error('新值与旧值相同，不需要取代')
        fresh = normalizeMemory({
          id: nextId(), person: assistantId, assistantId, scope: old.scope || 'private',
          lifecycle: 'active', title: clip(input.title, 160) || old.title, content,
          keywords: clip(input.keywords, 500) || old.keywords || '',
          category: clip(input.category, 40) || old.category || '其他',
          factKind: 'fact', factKey: normalizeFactKey(input.factKey) || old.factKey,
          previousFactId: old.id, createdBy: 'assistant', recallCount: 0,
          sourceConversationId: old.sourceConversationId || '', sourceMessageIds: old.sourceMessageIds || [],
          source: old.source || null, occurredAt: at, createdAt: at, updatedAt: at,
          manualCorrection: true, correctedAt: at,
          ...(old.privacyLevel ? { privacyLevel: old.privacyLevel } : {}),
          ...(old.sensitive ? { sensitive: true } : {}),
        })
        tx.add(fresh)
      }
      const retired = reviseMemory(old, { ...old, factState: 'superseded', factKind: 'changed',
        supersededBy: fresh.id, nextFactId: fresh.id, factChangedAt: at, updatedAt: at }, reason, at)
      tx.put(retired)
      if (input.newId && !fresh.previousFactId) tx.put({ ...fresh, previousFactId: old.id, updatedAt: at })
      return { ok: true, id: fresh.id, supersededId: old.id, version: memoryVersionOf(fresh), reason,
        diff: { content: { from: clip(old.content, 200), to: clip(fresh.content, 200) },
          factState: { from: old.factState || 'current', to: 'superseded' } },
        record: brief(fresh), sync: { summary: 'ok', index: 'vector-pending-sync' },
        note: '旧值退役为历史事实，不再当现状召回；新条已生效。' }
    }
    if (name === 'memory_merge') {
      const ids = [...new Set((Array.isArray(input.ids) ? input.ids : []).map(id => clip(id, 200)).filter(Boolean))]
      if (ids.length < 2) throw Error('memory_merge 至少给两条 ids')
      const group = ids.map(id => guardVisible(findOwn(rows, id)))
      const survivor = input.survivorId ? group.find(r => r.id === clip(input.survivorId, 200)) : group[0]
      if (!survivor) throw Error('survivorId 不在 ids 里')
      const others = group.filter(r => r.id !== survivor.id)
      const content = clip(input.content, 4000) ||
        [...new Set(group.map(r => clip(r.content, 2000)).filter(Boolean))].join('\n')
      const keywords = [...new Set(group.flatMap(r => String(r.keywords || '').split(/[,，、\s]+/u)).filter(Boolean))].join(' ')
      const sourceMessageIds = [...new Set(group.flatMap(r => r.sourceMessageIds || []))].slice(0, 60)
      const merged = { ...survivor, content, keywords, sourceMessageIds,
        title: clip(input.title, 160) || survivor.title,
        mergedFrom: [...new Set([...(survivor.mergedFrom || []), ...others.map(r => r.id)])],
        lifecycle: 'active', deletedAt: null, manualCorrection: true, correctedAt: at }
      const result = commit(survivor, merged, { mergedIds: others.map(r => r.id) })
      for (const other of others)
        tx.put(reviseMemory(other, { ...other, factState: 'superseded', supersededBy: survivor.id,
          lifecycle: 'archived', tier: 'archived', activityTier: 'archived', manualArchive: true, updatedAt: at }, reason, at))
      return { ...result, note: '已合并 ' + group.length + ' 条，其余退役指向保留条，来源引用并齐。' }
    }
    if (name === 'memory_batch_edit') {
      const operations = Array.isArray(input.operations) ? input.operations : []
      if (!operations.length || operations.length > 30) throw Error('operations 需 1..30 项')
      // 先全量校验+算 diff，任一失败整批抛错（事务回滚，一条不改）。
      const planned = operations.map(op => {
        const row = guardVisible(findOwn(rows, op?.id, { allowTrash: op?.action === 'restore' }))
        checkVersion(row, op?.expectedVersion)
        let after
        if (op.action === 'archive') after = { ...row, lifecycle: 'archived', tier: 'archived', activityTier: 'archived', manualArchive: true }
        else if (op.action === 'restore') after = { ...row, deletedAt: null, lifecycle: 'active', manualArchive: false }
        else if (op.action === 'correct') {
          if (row.factState === 'superseded' || row.factState === 'retracted') throw Error(row.id + ' 已退役，不能批量纠正')
          after = { ...row, manualCorrection: true, correctedAt: at }
          if (typeof op.title === 'string' && op.title.trim()) after.title = clip(op.title, 160)
          if (typeof op.content === 'string' && op.content.trim()) after.content = clip(op.content, 4000)
          if (typeof op.keywords === 'string') after.keywords = clip(op.keywords, 500)
          if (typeof op.category === 'string' && op.category.trim()) after.category = clip(op.category, 40)
        } else throw Error('action 只能 correct/archive/restore（永久删除不提供）')
        return { row, after, diff: diffOf(row, after) }
      })
      const token = hashText(JSON.stringify(planned.map(p => [p.row.id, memoryVersionOf(p.row), p.row.updatedAt, p.diff])) + reason)
      if (input.mode === 'preview')
        return { ok: true, preview: true, previewToken: token, reason,
          changes: planned.map(p => ({ id: p.row.id, version: memoryVersionOf(p.row), diff: p.diff })),
          note: '预览未落盘。确认后 mode=apply 带 previewToken 执行；期间任一条被改过 token 即失效。' }
      if (input.mode !== 'apply') throw Error('mode 只能 preview/apply')
      if (clip(input.previewToken, 80) !== token)
        throw Error('previewToken 与当前状态不匹配（预览后记忆已变化或参数不同），整批未执行。重新 preview 再 apply')
      const changes = planned.map(p => {
        const revised = dropStaleVector(p.row, reviseMemory(p.row, { ...p.after, updatedAt: at }, reason, at))
        tx.put(revised)
        return { id: revised.id, version: memoryVersionOf(revised), diff: p.diff }
      })
      return { ok: true, applied: changes.length, reason, changes, sync: { summary: 'ok', index: 'vector-pending-sync' },
        note: '整批一个事务已落盘。' }
    }
    throw Error('未知记忆工具')
  })
}
