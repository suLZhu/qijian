import test from 'node:test'
import assert from 'node:assert/strict'
import 'fake-indexeddb/auto'
import { memoryTransaction } from '../src/memoryDatabase.mjs'
import { normalizeMemory } from '../src/memorySchema.mjs'
import { MEMORY_SELF_TOOL_NAMES, memorySelfToolSchemas, runMemorySelfTool, scanMemoryConflicts } from '../src/memorySelfTools.mjs'
import { applyHighValueCandidates } from '../src/memoryFactKind.mjs'
import { createChatToolMountPlan } from '../src/chatToolMountPlan.mjs'
import { buildCapabilities } from '../src/capabilities.mjs'

const storageMap = new Map()
globalThis.localStorage = { getItem: k => storageMap.get(k) ?? null, setItem: (k, v) => storageMap.set(k, String(v)), removeItem: k => storageMap.delete(k) }
const A = 'assistant-yanweixi', B = 'assistant-yanshuo'
let seq = 0
async function seed(person, rows) {
  await memoryTransaction(person, (all, store) => {
    for (const r of rows) store.put(normalizeMemory({
      id: r.id, person, assistantId: person, scope: 'private', lifecycle: r.lifecycle || 'active',
      title: r.title, content: r.content, keywords: r.keywords || '', category: r.category || '其他',
      createdBy: r.createdBy || 'model', recallCount: 0,
      createdAt: r.at || '2026-12-20T00:00:00.000Z', updatedAt: r.at || '2026-12-20T00:00:00.000Z',
      occurredAt: r.at || '2026-12-20T00:00:00.000Z',
      ...(r.factKey ? { factKey: r.factKey } : {}), ...(r.factKind ? { factKind: r.factKind } : {}),
      ...(r.privacyLevel ? { privacyLevel: r.privacyLevel } : {}),
      sourceMessageIds: ['m-' + r.id], source: { sessionId: 's1', startMessageId: 'm-' + r.id, endMessageId: 'm-' + r.id, occurredAt: r.at || '2026-12-20T00:00:00.000Z' },
    }))
  })
}
const run = (name, args, opts = {}) => runMemorySelfTool(name, args, { assistantId: A, ...opts })
const memStorage = () => { const m = new Map(); return { getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)) } }

test('12 能力独立名齐全，lookup 按需加载不常驻，能力清单可见', () => {
  assert.equal(memorySelfToolSchemas().length, MEMORY_SELF_TOOL_NAMES.length)
  for (const n of ['memory_list','memory_search','memory_read','memory_correct','memory_supersede','memory_merge','memory_archive','memory_restore','memory_summary_edit','memory_conflict_scan','memory_reindex','memory_batch_edit','memory_recall_debug'])
    assert.ok(MEMORY_SELF_TOOL_NAMES.includes(n), n)
  const tools = [...memorySelfToolSchemas(),
    { type: 'function', function: { name: 'qijian_capabilities', description: '', parameters: { type: 'object', properties: {} } } }]
  const plan = createChatToolMountPlan(tools, { text: '今天天气不错' })
  assert.deepEqual(plan.selectedIds(), ['qijian_capabilities'], '纯闲聊不常驻记忆工具定义')
  const loaded = plan.lookup('memory_correct 纠正记忆')
  assert.ok(loaded.loaded.some(r => r.name === 'memory_correct'))
  const caps = buildCapabilities({ toolNames: MEMORY_SELF_TOOL_NAMES, category: 'memory' })
  assert.ok(caps.categories[0].tools.some(t => t.name === 'memory_correct' && t.available))
})

test('读写纠错归档恢复回滚：版本/原因/diff，跨助手拒绝，永久删除拒绝', async () => {
  const p = A + '-t' + (++seq)
  await seed(p, [
    { id: 'r1', title: '耳机', content: '顾惟的蓝牙耳机是黑色的', keywords: '耳机 蓝牙' },
    { id: 'r2', title: '工资', content: '工资 8000', factKey: 'salary' },
  ])
  const as = (name, args, opts) => runMemorySelfTool(name, args, { assistantId: p, ...opts })
  const list = await as('memory_list', {})
  assert.equal(list.total, 2)
  const search = await as('memory_search', { query: '蓝牙耳机' })
  assert.equal(search.records[0].id, 'r1')
  const read = await as('memory_read', { id: 'r1' })
  assert.equal(read.record.version, 1)
  assert.equal(read.record.source.sessionId, 's1')
  await assert.rejects(as('memory_correct', { id: 'r1', content: 'x' }), /reason/)
  await assert.rejects(as('memory_correct', { id: 'r1', content: '白色', reason: 'r', expectedVersion: 9 }), /版本冲突/)
  const fixed = await as('memory_correct', { id: 'r1', content: '顾惟的蓝牙耳机是白色的', reason: '原话核对是白色', expectedVersion: 1 })
  assert.equal(fixed.version, 2)
  assert.match(fixed.diff.content.from, /黑色/)
  assert.match(fixed.diff.content.to, /白色/)
  assert.equal(fixed.sync.index, 'vector-pending-sync')
  // 回滚到 v1
  const back = await as('memory_restore', { id: 'r1', toVersion: 1, reason: '回滚验证' })
  assert.equal(back.rolledBackTo, 1)
  assert.match((await as('memory_read', { id: 'r1' })).record.content, /黑色/)
  // 归档/恢复
  await as('memory_archive', { id: 'r2', reason: '暂时不用' })
  assert.equal((await as('memory_list', { lifecycle: 'archived' })).total, 1)
  await as('memory_restore', { id: 'r2', reason: '恢复' })
  assert.equal((await as('memory_list', { lifecycle: 'active' })).total, 2)
  // 跨助手：参数带别人拒绝；读别人 id 找不到
  await assert.rejects(as('memory_correct', { id: 'r1', content: 'x', reason: 'r', assistantId: B }), /拒绝/)
  await assert.rejects(runMemorySelfTool('memory_read', { id: 'r1' }, { assistantId: B }), /找不到/)
  await assert.rejects(as('memory_archive', { id: 'r1', reason: 'r', operation: 'destroy' }), /永久删除不由助手执行/)
})

test('supersede/merge/摘要编辑/冲突扫描/召回调试/索引状态', async () => {
  const p = A + '-t' + (++seq)
  const storage = memStorage()
  await seed(p, [
    { id: 's1', title: '工资', content: '工资 8000', factKey: 'salary' },
    { id: 's2', title: '工资新', content: '工资 9000', factKey: 'salary' },
    { id: 'd1', title: '胶片', content: '周六去江边拍胶片', keywords: '胶片 江边' },
    { id: 'd2', title: '胶片2', content: '周六去江边拍胶片', keywords: '胶片' },
    { id: 'j1', title: '玩笑', content: '他说要把月亮买下来', factKind: 'joke' },
  ])
  const as = (name, args, opts = {}) => runMemorySelfTool(name, args, { assistantId: p, storage, ...opts })
  const scan = await as('memory_conflict_scan', {})
  assert.ok(scan.conflicts.some(c => c.type === 'fact-key'))
  assert.ok(scan.conflicts.some(c => c.type === 'duplicate'))
  assert.ok(scan.conflicts.some(c => c.type === 'pronoun-unconfirmed'))
  const sup = await as('memory_supersede', { id: 's1', content: '工资 9500', reason: '涨薪确认' })
  assert.equal(sup.supersededId, 's1')
  const old = await as('memory_read', { id: 's1' })
  assert.equal(old.record.factState, 'superseded')
  assert.equal(old.record.recallable, false)
  const merged = await as('memory_merge', { ids: ['d1', 'd2'], reason: '重复合并' })
  assert.deepEqual(merged.mergedIds, ['d2'])
  assert.equal((await as('memory_read', { id: 'd2' })).record.supersededBy, 'd1')
  const sum = await as('memory_summary_edit', { id: 'd1', summary: '江边胶片之约', reason: '摘要太长' })
  assert.equal(sum.diff.summary.to, '江边胶片之约')
  // 正文纠正不冲手动摘要
  await as('memory_correct', { id: 'd1', content: '周六去江边拍胶片，带热可可', reason: '补充' })
  assert.equal((await as('memory_read', { id: 'd1' })).record.summary, '江边胶片之约')
  // 滚动摘要编辑标 manual
  const day = await as('memory_summary_edit', { date: '2026-12-23', detail: '顾惟确认了涨薪', highlights: ['涨薪'], reason: '纠正代词与事实' })
  assert.equal(day.manual.detail, true)
  const dbg = await as('memory_recall_debug', { query: '江边胶片' })
  assert.ok(dbg.selected.some(h => h.id === 'd1'))
  assert.ok(dbg.filtered.some(f => f.id === 'j1' && /玩笑/.test(f.reason)))
  const started = await as('memory_reindex', { operation: 'start' }, { awaitReindex: true })
  assert.equal(started.job.status, 'done')
  assert.ok(started.job.scanned >= 5)
  assert.equal((await as('memory_reindex', { operation: 'status' })).job.status, 'done')
})

test('批量预览 diff 事务：token 失效整批拒绝，坏项整批回滚', async () => {
  const p = A + '-t' + (++seq)
  await seed(p, [
    { id: 'b1', title: '一', content: '内容一' },
    { id: 'b2', title: '二', content: '内容二' },
  ])
  const as = (name, args) => runMemorySelfTool(name, args, { assistantId: p })
  const ops = [{ id: 'b1', action: 'correct', content: '内容一改' }, { id: 'b2', action: 'archive' }]
  const preview = await as('memory_batch_edit', { mode: 'preview', operations: ops, reason: '批量整理' })
  assert.equal(preview.changes.length, 2)
  assert.equal((await as('memory_read', { id: 'b1' })).record.content, '内容一', '预览不落盘')
  await assert.rejects(as('memory_batch_edit', { mode: 'apply', operations: ops, reason: '批量整理', previewToken: 'wrong' }), /整批未执行/)
  const applied = await as('memory_batch_edit', { mode: 'apply', operations: ops, reason: '批量整理', previewToken: preview.previewToken })
  assert.equal(applied.applied, 2)
  assert.equal((await as('memory_read', { id: 'b1' })).record.content, '内容一改')
  // 坏项整批回滚：第一项也不改
  await assert.rejects(as('memory_batch_edit', { mode: 'preview', reason: 'x',
    operations: [{ id: 'b1', action: 'correct', content: '不该落盘' }, { id: 'nope', action: 'archive' }] }), /找不到/)
  assert.equal((await as('memory_read', { id: 'b1' })).record.content, '内容一改')
})

test('手动纠正不被整理重生成覆盖；群聊不读 L3', async () => {
  const p = A + '-t' + (++seq)
  await seed(p, [
    { id: 'c1', title: '城市', content: '住在哈尔滨', factKey: 'city', at: '2026-12-01T00:00:00.000Z' },
    { id: 'l3', title: '私密', content: '私密内容', privacyLevel: 'L3_intimate' },
  ])
  const as = (name, args, opts = {}) => runMemorySelfTool(name, args, { assistantId: p, ...opts })
  await as('memory_correct', { id: 'c1', content: '住在大连', reason: '顾惟亲口纠正' })
  const rows = await memoryTransaction(p)
  // 整理轮拿旧证据（纠正之前）产出同 factKey 旧值：不得退役手动纠正
  const { created, superseded, skipped } = applyHighValueCandidates(rows, [{
    kind: 'fact', title: '城市', content: '住在哈尔滨', factKey: 'city',
    evidence: { sessionId: 's1', messageId: 'm-old', quote: '住在哈尔滨', at: '2026-12-02T00:00:00.000Z' },
  }], { person: p, now: Date.now() })
  assert.equal(created.length, 0)
  assert.equal(superseded.length, 0)
  assert.ok(skipped.length >= 1)
  await assert.rejects(as('memory_read', { id: 'l3' }, { context: 'group' }), /L3/)
  assert.equal((await as('memory_list', {}, { context: 'group' })).records.some(r => r.id === 'l3'), false)
  assert.ok((await as('memory_read', { id: 'l3' })).record.id)
})

test('冲突扫描纯函数：取代链断裂与归档置顶', () => {
  const rows = [
    { id: 'x1', content: 'a', lifecycle: 'active', supersededBy: 'gone', factState: 'superseded' },
    { id: 'x2', content: 'b', lifecycle: 'archived', tier: 'pinned' },
  ]
  const types = scanMemoryConflicts(rows).map(c => c.type)
  assert.ok(types.includes('broken-chain'))
  assert.ok(types.includes('archived-pinned'))
})
