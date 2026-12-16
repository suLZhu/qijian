import test from 'node:test'
import assert from 'node:assert/strict'
import { compactToolSchemaPreserving, repairKnownToolSchema, summarizeToolDescription,
  normalizeToolArguments, requiredArgumentProblem, classifyToolFailure, toolFailurePolicy,
  toolCallSignature } from '../src/toolSchema.mjs'
import { loadChatMcpMount, clearChatMcpCatalogCache } from '../src/chatMcpMount.mjs'
import { runWorldbookTool, worldbookAccess } from '../src/worldbookTools.mjs'
import { buildContextDiagnose } from '../src/contextDiagnose.mjs'
import { appendToolDebug, loadToolDebug } from '../src/toolDebug.mjs'

const latentSchema = {
  type: 'object',
  properties: {
    text: { type: 'string', description: 'x'.repeat(4000) },
    facts: { type: 'array', items: { type: 'object', properties: {
      fact: { type: 'string' }, tag: { type: 'string' } }, required: ['fact'] } },
    window: { type: 'number', minimum: 1 }, recordId: { type: 'string' },
    episode_id: { type: 'string' }, episodeId: { type: 'string' },
    context_refs: { type: 'array', items: { type: 'string' } },
    keepEmpty: { type: 'array', description: '传空数组表示清空', items: { type: 'string' } },
    flag: { type: 'boolean' }, count: { type: 'number' },
  },
}

test('schema 压缩保嵌套结构，latent_append 修复为 facts 必填 minItems1', () => {
  const out = compactToolSchemaPreserving(repairKnownToolSchema('latent_append', latentSchema), 5000)
  assert.ok(out.required.includes('facts'))
  assert.equal(out.properties.facts.minItems, 1)
  assert.equal(out.properties.facts.items.properties.fact.type, 'string')
  assert.deepEqual(out.properties.facts.items.required, ['fact'])
  // 即使原始 schema 缺 facts 字段也补齐契约
  const bare = repairKnownToolSchema('latent_append', { type: 'object', properties: { text: { type: 'string' } } })
  assert.ok(bare.required.includes('facts') && bare.properties.facts.items.properties.fact)
})

test('描述去掉引用未挂载工具的句子，保留 facts 契约', () => {
  const desc = '写入记忆。如果有 latent_fact_backfill 就带上 facts，没有就不用传。facts 每项用 fact 字段。'
  const out = summarizeToolDescription(desc, { mountedNames: ['latent_append'], toolName: 'latent_append' })
  assert.ok(!out.includes('latent_fact_backfill'))
  assert.match(out, /facts 必填/)
  const mounted = summarizeToolDescription(desc, { mountedNames: ['latent_append', 'latent_fact_backfill'], toolName: 'latent_append' })
  assert.ok(mounted.includes('latent_fact_backfill'))
})

test('参数规范化去空占位与双填，保留有含义的空数组/false/0', () => {
  const { args, notes } = normalizeToolArguments({
    text: '事实', facts: [{ fact: '喜欢白茶', note: '' }], window: 0, recordId: '',
    episode_id: 'e1', episodeId: 'e1', context_refs: [], keepEmpty: [], flag: false, count: 0,
  }, repairKnownToolSchema('latent_append', latentSchema))
  assert.equal(args.window, undefined)
  assert.equal(args.recordId, undefined)
  assert.equal(args.context_refs, undefined)
  assert.deepEqual(args.keepEmpty, [])
  assert.equal(args.flag, false)
  assert.equal(args.count, 0)
  assert.equal(args.episode_id, 'e1')
  assert.equal(args.episodeId, undefined)
  assert.deepEqual(args.facts, [{ fact: '喜欢白茶' }])
  assert.ok(notes.length >= 4)
  // 必填空数组被拦，不自动补
  assert.match(requiredArgumentProblem({ facts: [] }, repairKnownToolSchema('latent_append', latentSchema), 'latent_append'), /facts/)
  assert.equal(requiredArgumentProblem({ facts: [{ fact: 'x' }] }, repairKnownToolSchema('latent_append', latentSchema)), '')
})

test('失败分类与重试策略', () => {
  assert.equal(classifyToolFailure('未写入：facts 必须是非空数组'), 'validation')
  assert.equal(classifyToolFailure('权限不足'), 'permission')
  assert.equal(classifyToolFailure('工具不存在'), 'not_found')
  assert.equal(classifyToolFailure('请求超时'), 'timeout_unknown')
  assert.equal(classifyToolFailure('Failed to fetch'), 'network')
  assert.equal(classifyToolFailure('HTTP 503'), 'server_transient')
  assert.equal(toolFailurePolicy({ kind: 'validation', toolName: 'latent_append', validationFailures: 1 }).retry, 'corrected_once')
  assert.equal(toolFailurePolicy({ kind: 'validation', toolName: 'latent_append', validationFailures: 2 }).stopTool, true)
  assert.equal(toolFailurePolicy({ kind: 'permission', toolName: 'x' }).retry, 'never')
  assert.equal(toolFailurePolicy({ kind: 'timeout_unknown', toolName: 'latent_append' }).retry, 'check_status_first')
  assert.equal(toolCallSignature('t', { b: 1, a: 2 }), toolCallSignature('t', { a: 2, b: 1 }))
})

test('MCP 挂载：描述与 schema 修复、原始定义留档', async () => {
  clearChatMcpCatalogCache()
  const fetcher = async path => {
    if (path.startsWith('/api/mcp/bindings')) return Response.json({ connectionIds: ['c1'] })
    if (path === '/api/mcp') return Response.json({ connections: [{ id: 'c1', name: 'Latent', enabled: true }] })
    return Response.json({ tools: [{ name: 'latent_append',
      description: '写入。如果有 latent_fact_backfill 就带 facts，没有不用传。' + '长'.repeat(2000),
      inputSchema: latentSchema }] })
  }
  const mount = await loadChatMcpMount(fetcher, 'assistant-yanweixi', undefined)
  assert.equal(mount.tools.length, 1)
  const tool = mount.tools[0]
  assert.ok(!tool.function.description.includes('latent_fact_backfill'))
  assert.ok(tool.function.parameters.required.includes('facts'))
  assert.equal(tool.function.parameters.properties.facts.minItems, 1)
  const route = [...mount.routes.values()][0]
  assert.ok(route.rawSchema && route.modelSchema && route.rawDescription.includes('latent_fact_backfill'))
})

const entry = (over = {}) => ({
  id: 'e1', title: '表达习惯', keywords: '语气', content: '说话简短。', enabled: true, always: false,
  boundCharacters: ['assistant-yanweixi'], useRegex: false, caseSensitive: false, scanDepth: 4,
  sticky: 0, cooldown: 0, delay: 0, target: 'system', position: 'tail', depth: 4, priority: 0,
  category: '表达习惯', aiManaged: true, version: 1, ...over,
})
const perm = { mode: 'auto', scopes: [], entryAccess: {} }

test('世界书自主管理全流程：create/list/read/update/history/rollback/archive/preview', () => {
  let entries = [entry()]
  let out = runWorldbookTool('worldbook_create',
    { title: '表情包习惯', content: '开心时发猫猫头。', category: '表情包习惯', keywords: '表情包', reason: '记习惯' },
    { entries, person: 'assistant-yanweixi', permission: perm, actor: 'assistant-yanweixi' })
  entries = out.entries
  const created = out.result.entry
  assert.deepEqual(created.boundCharacters, ['assistant-yanweixi'])
  assert.equal(out.result.version, 1)

  out = runWorldbookTool('worldbook_list', { sampleText: '语气放软点' },
    { entries, person: 'assistant-yanweixi', permission: perm })
  assert.equal(out.result.total, 2)
  assert.equal(out.result.items.find(i => i.id === 'e1').matched, true)

  out = runWorldbookTool('worldbook_update',
    { id: 'e1', oldText: '简短', newText: '简短温暖', expectedVersion: 1, reason: '调整语气' },
    { entries, person: 'assistant-yanweixi', permission: perm, actor: 'assistant-yanweixi' })
  entries = out.entries
  assert.equal(out.result.version, 2)
  assert.match(out.result.diff, /content/)

  // 并发冲突不覆盖
  assert.throws(() => runWorldbookTool('worldbook_update',
    { id: 'e1', oldText: '温暖', newText: '冷淡', expectedVersion: 1 },
    { entries, person: 'assistant-yanweixi', permission: perm }), /版本冲突/)
  // 原文匹配失败不覆盖
  assert.throws(() => runWorldbookTool('worldbook_update',
    { id: 'e1', oldText: '不存在的原文', newText: 'x' },
    { entries, person: 'assistant-yanweixi', permission: perm }), /原文匹配失败/)

  out = runWorldbookTool('worldbook_history', { id: 'e1' },
    { entries, person: 'assistant-yanweixi', permission: perm })
  assert.equal(out.result.history[0].actor, 'assistant-yanweixi')
  assert.equal(out.result.history[0].reason, '调整语气')

  out = runWorldbookTool('worldbook_rollback', { id: 'e1', toVersion: 1 },
    { entries, person: 'assistant-yanweixi', permission: perm, actor: 'assistant-yanweixi' })
  entries = out.entries
  assert.equal(entries.find(e => e.id === 'e1').content, '说话简短。')
  assert.equal(out.result.version, 3)

  out = runWorldbookTool('worldbook_archive', { id: 'e1' },
    { entries, person: 'assistant-yanweixi', permission: perm, actor: 'assistant-yanweixi' })
  entries = out.entries
  assert.equal(entries.find(e => e.id === 'e1').enabled, false)
  out = runWorldbookTool('worldbook_archive', { id: 'e1', restore: true },
    { entries, person: 'assistant-yanweixi', permission: perm, actor: 'assistant-yanweixi' })
  entries = out.entries
  assert.ok(!entries.find(e => e.id === 'e1').archivedAt)

  out = runWorldbookTool('worldbook_preview',
    { title: '表达习惯', keywords: '语气', content: '用 latent_fact_backfill 补。', always: true },
    { entries, person: 'assistant-yanweixi', permission: perm, mountedToolNames: ['latent_append'] })
  assert.ok(out.result.duplicates.length >= 1)
  assert.ok(out.result.staleToolReferences.includes('latent_fact_backfill'))
  assert.ok(out.result.length.approxTokens > 0)
})

test('世界书权限：隔离/锁定/只读/需确认/AI 不能自扩权', () => {
  const entries = [entry(), entry({ id: 'e2', boundCharacters: ['assistant-yanshuo'], title: '言朔的' }),
    entry({ id: 'e3', locked: true, title: '核心' }), entry({ id: 'e4', category: '设定', aiManaged: false, title: '用户条目' })]
  // 他人条目不可见不可改
  assert.throws(() => runWorldbookTool('worldbook_read', { id: 'e2' },
    { entries, person: 'assistant-yanweixi', permission: perm }), /不属于当前助手/)
  const list = runWorldbookTool('worldbook_list', {}, { entries, person: 'assistant-yanweixi', permission: perm })
  assert.ok(!list.result.items.some(i => i.id === 'e2'))
  // 锁定拒绝
  assert.throws(() => runWorldbookTool('worldbook_update', { id: 'e3', content: '改' },
    { entries, person: 'assistant-yanweixi', permission: perm }), /锁定/)
  // 只读拒绝写
  assert.throws(() => runWorldbookTool('worldbook_update', { id: 'e1', content: '改' },
    { entries, person: 'assistant-yanweixi', permission: { mode: 'read', scopes: [], entryAccess: {} } }), /只读/)
  // 非自主区需确认
  const need = runWorldbookTool('worldbook_update', { id: 'e4', content: '改' },
    { entries, person: 'assistant-yanweixi', permission: perm })
  assert.equal(need.result.needsConfirm, true)
  assert.equal(need.entries, null)
  // AI 改绑定/锁定字段被忽略
  const out = runWorldbookTool('worldbook_update',
    { id: 'e1', appendText: '补充。', boundCharacters: ['assistant-yanshuo'], locked: false },
    { entries, person: 'assistant-yanweixi', permission: perm, actor: 'assistant-yanweixi' })
  assert.deepEqual(out.entries.find(e => e.id === 'e1').boundCharacters, ['assistant-yanweixi'])
  assert.equal(worldbookAccess(entry(), 'assistant-yanweixi', 'update', { mode: 'off', scopes: [], entryAccess: {} }).decision, 'deny')
})

test('context_diagnose 结构完整且不暴露正文/密钥', () => {
  const entries = [entry(), entry({ id: 'e9', title: '表达习惯', content: '说话简短。用 latent_fact_backfill。' })]
  const out = buildContextDiagnose({
    person: 'assistant-yanweixi', entries, matchedIds: ['e1', 'e9'],
    modules: { system: 'x'.repeat(160), world: 'y'.repeat(80) },
    historyCount: 100, carriedMessages: 14, trimmedChars: 500,
    tools: [{ function: { name: 'latent_append', parameters: { properties: { facts: {}, text: {} }, required: ['facts'] } } }],
  })
  assert.equal(out.worldbook.matchedCount, 2)
  assert.ok(out.worldbook.duplicates.length >= 1)
  assert.ok(out.worldbook.staleToolReferences[0].unmountedTools.includes('latent_fact_backfill'))
  assert.deepEqual(out.tools[0].required, ['facts'])
  assert.deepEqual(out.tools[0].optional, ['text'])
  assert.ok(!JSON.stringify(out).includes('说话简短'))
})

test('工具调试记录脱敏限长', () => {
  const store = new Map()
  const storage = { getItem: k => store.get(k) || null, setItem: (k, v) => store.set(k, v) }
  appendToolDebug(storage, { toolName: 'latent_append', apiKey: 'sk-secret', rawArguments: '{"facts":[]}',
    submittedArguments: { facts: [{ fact: 'x' }] }, headers: { Authorization: 'Bearer abc' } })
  const rows = loadToolDebug(storage)
  assert.equal(rows.length, 1)
  assert.ok(!JSON.stringify(rows).includes('sk-secret'))
  assert.ok(!JSON.stringify(rows).includes('Bearer abc'))
})
