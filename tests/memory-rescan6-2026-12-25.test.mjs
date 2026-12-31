import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import 'fake-indexeddb/auto'
import * as C from '../src/memoryCore.mjs'
import { transformLegacyRestore } from '../src/backupRestore.mjs'
import { migrateLegacyMemoryOnce } from '../src/memoryCoreStore.mjs'

const fakeStorage = (init = {}) => {
  const map = new Map(Object.entries(init))
  return { get length() { return map.size }, key: i => [...map.keys()][i] ?? null,
    getItem: k => map.has(k) ? map.get(k) : null, setItem: (k, v) => map.set(k, String(v)),
    removeItem: k => map.delete(k), map }
}
const coreOf = (restored, person) => JSON.parse(restored['ai-home.memoryCore.' + person])
const snapshotWith = value => ({ 'ai-home.local.state': JSON.stringify({ memory: { 'assistant-a': value } }) })

test('P0 假全量整类：Latent 导入永不自动删连接，complete 只作提示一律二次确认', () => {
  const panel = readFileSync(new URL('../src/MemoryPanel.tsx', import.meta.url), 'utf8')
  // 确认对话框在删连接之前且不在 if(!complete) 分支里
  const confirmAt = panel.indexOf('const confirmed=await confirmDialog')
  const deleteAt = panel.indexOf("apiFetch('/api/mcp/'", confirmAt)
  assert.ok(confirmAt > 0 && deleteAt > confirmAt, '先确认后删连接')
  assert.doesNotMatch(panel, /if\(!complete\)\{\s*const confirmed/, 'complete 时也必须确认')
  assert.match(panel, /拼凑检索，可能不全，完整性判据只作提示/)
  assert.match(panel, /确认前不会删除连接/)
  assert.doesNotMatch(panel, /一次性完整导入并退役/)
  const backend = readFileSync(new URL('../src/localBackend.mjs', import.meta.url), 'utf8')
  assert.match(backend, /只作提示/)
  assert.match(backend, /永不据此自动删连接/)
})

test('P0-1 快照 per-person 前缀/围栏/NDJSON JSON 串提取保 L3，解析不出整段丢弃+警告', () => {
  const cases = {
    prefix: 'Memories: [{"content":"私密前缀事","level":"L3"},{"content":"普通前缀事"}]',
    prefixObject: '结果如下：{"content":"私密前缀事","level":"L3"}',
    fence: '结果：\n```json\n[{"content":"私密围栏事","level":"L3"}]\n```',
    fenceBare: '```\n{"content":"私密围栏事","level":"L3"}\n```',
    ndjson: '{"content":"私密ND事","level":"L3"}\n{"content":"普通ND事"}',
    rowPrefix: ['Memories: {"content":"私密行事","level":"L3"}'],
  }
  for (const [name, value] of Object.entries(cases)) {
    const { restored, report } = transformLegacyRestore(fakeStorage(), snapshotWith(value), { replace: true })
    const core = coreOf(restored, 'assistant-a')
    const secret = core.records.find(r => r.text.includes('私密'))
    assert.equal(secret.level, 'L3', name + ' L3 不降级')
    assert.ok(!core.records.some(r => r.text.includes('Memories:') || r.text.includes('```') || r.text.includes('"level"')),
      name + ' JSON 原文不当 L1 正文')
    assert.doesNotMatch(C.sessionStartContext(core), /私密/, name + ' 不进日常浮现')
    assert.ok(report.warnings.some(w => w.includes('已抢救')), name + ' 警告报抢救')
  }
  for (const bad of [
    'Memories: [{content:私密坏事,level:L3}]',
    '```json\n[{content:私密坏事,level:L3}]\n```',
    '前缀 {"content":"私密坏事","level":"L3"',
  ]) {
    const { restored, report } = transformLegacyRestore(fakeStorage(), snapshotWith(bad), { replace: true })
    assert.ok(!JSON.stringify(restored).includes('私密'), '解析不出整段丢弃: ' + bad)
    assert.ok(report.warnings.some(w => w.includes('未抢救') && w.includes('未按原文迁入')),
      '明示警告: ' + bad + ' / ' + report.warnings.join('|'))
  }
  // 裸标记 L3 私密标记事：升 L3 保留，不进日常浮现（复扫14 P1-1）
  const bare = transformLegacyRestore(fakeStorage(), snapshotWith('L3 私密标记事'), { replace: true })
  const bareCore = coreOf(bare.restored, 'assistant-a')
  assert.deepEqual(bareCore.records.map(r => [r.text, r.level]), [['私密标记事', 'L3']])
  assert.doesNotMatch(C.sessionStartContext(bareCore), /私密/)
  // 纯文本仍单条不误报
  const plain = transformLegacyRestore(fakeStorage(), snapshotWith('普通单条事'), { replace: true })
  assert.deepEqual(coreOf(plain.restored, 'assistant-a').records.map(r => r.text), ['普通单条事'])
  assert.deepEqual(plain.report.warnings, [])
})

test('P0-4 集合单对象归当前人，嵌套启发式收紧未知归 unknown+警告不 invent person', () => {
  const single = transformLegacyRestore(fakeStorage(),
    snapshotWith({ records: { content: '单对象事', level: 'L3' } }), { replace: true })
  assert.equal(coreOf(single.restored, 'assistant-a').records[0].level, 'L3')
  assert.ok(!single.restored['ai-home.memoryCore.records'], '不误派 records 人')
  const singleStr = transformLegacyRestore(fakeStorage(),
    snapshotWith({ entries: '{"content":"单对象串事","level":"L3"}' }), { replace: true })
  assert.equal(coreOf(singleStr.restored, 'assistant-a').records[0].text, '单对象串事')

  const nested = transformLegacyRestore(fakeStorage(),
    snapshotWith({ foo: [{ content: '嵌套甲事' }], bar: [{ content: '嵌套乙事' }] }), { replace: true })
  assert.ok(!nested.restored['ai-home.memoryCore.foo'] && !nested.restored['ai-home.memoryCore.bar'],
    '不 invent foo/bar 人')
  assert.deepEqual(coreOf(nested.restored, 'assistant-unknown').records.map(r => r.text).sort(),
    ['嵌套乙事', '嵌套甲事'])
  assert.ok(nested.report.warnings.some(w => w.includes('assistant-unknown') && w.includes('未把字段名当作人物')))
  // 明确 assistant-* 嵌套键仍按人分拣
  const explicit = transformLegacyRestore(fakeStorage(),
    snapshotWith({ 'assistant-b': [{ content: '乙人事' }] }), { replace: true })
  assert.deepEqual(coreOf(explicit.restored, 'assistant-b').records.map(r => r.text), ['乙人事'])
})

test('P1-1 嵌套 map 混合/顶层嵌套数组/NDJSON 能迁全迁，不能迁明示警告', () => {
  const mixed = transformLegacyRestore(fakeStorage(), {}, { replace: true,
    memoryBackup: { records: [{ content: '集合事' }], 'assistant-a': [{ content: '甲人事' }], meta: { complete: true } } })
  assert.deepEqual(coreOf(mixed.restored, 'assistant-a').records.map(r => r.text), ['甲人事'], '混合 map 不丢 per-person')
  assert.deepEqual(coreOf(mixed.restored, 'assistant-unknown').records.map(r => r.text), ['集合事'])

  const mixedColl = transformLegacyRestore(fakeStorage(),
    snapshotWith({ records: [{ content: '记录事' }], entries: [{ content: '条目事' }], custom: [{ content: '自定义事' }] }),
    { replace: true })
  assert.deepEqual(coreOf(mixedColl.restored, 'assistant-a').records.map(r => r.text).sort(), ['条目事', '记录事'],
    '多集合键全迁不只取第一个')
  assert.deepEqual(coreOf(mixedColl.restored, 'assistant-unknown').records.map(r => r.text), ['自定义事'])
  assert.ok(mixedColl.report.warnings.length, '未知字段明示')

  const topNested = transformLegacyRestore(fakeStorage(), {}, { replace: true,
    memoryBackup: [[{ content: '顶层嵌套事' }], [{ content: '顶层二事', person: 'assistant-a' }]] })
  assert.deepEqual(coreOf(topNested.restored, 'assistant-unknown').records.map(r => r.text), ['顶层嵌套事'])
  assert.deepEqual(coreOf(topNested.restored, 'assistant-a').records.map(r => r.text), ['顶层二事'])

  const topNd = transformLegacyRestore(fakeStorage(), {}, { replace: true,
    memoryBackup: '{"content":"顶层ND私密","level":"L3"}\n{"content":"顶层ND普通"}' })
  assert.equal(coreOf(topNd.restored, 'assistant-unknown').records.find(r => r.text.includes('私密')).level, 'L3')
  const legacyNd = transformLegacyRestore(fakeStorage(),
    { 'ai-home.memory': '{"assistant-a":[{"content":"旧键ND事"}]}\n{"assistant-b":[{"content":"旧键ND乙事"}]}' },
    { replace: true })
  assert.deepEqual(coreOf(legacyNd.restored, 'assistant-a').records.map(r => r.text), ['旧键ND事'])
  assert.deepEqual(coreOf(legacyNd.restored, 'assistant-b').records.map(r => r.text), ['旧键ND乙事'])

  // 无法识别的非空形态明示警告不静默丢
  const unknownShape = transformLegacyRestore(fakeStorage(),
    snapshotWith({ weird: 42 }), { replace: true })
  assert.ok(unknownShape.report.warnings.some(w => w.includes('未迁入')), unknownShape.report.warnings.join('|'))
})

test('P1-1 手动迁移同口径：快照前缀串保 L3，未抢救保留旧键', async () => {
  const storage = fakeStorage({
    'ai-home.local.state': JSON.stringify({ memory: {
      'assistant-a': 'Memories: [{"content":"私密迁移事","level":"L3"}]' } }),
  })
  const result = await migrateLegacyMemoryOnce(['assistant-a'], { storage })
  assert.equal(result.migrated, true)
  const core = JSON.parse(storage.getItem('ai-home.memoryCore.assistant-a'))
  assert.equal(core.records.find(r => r.text.includes('私密')).level, 'L3')
  assert.doesNotMatch(C.sessionStartContext(core), /私密/)

  const badStorage = fakeStorage({
    'ai-home.memory': JSON.stringify({ 'assistant-a': 'Memories: [{content:私密坏事,level:L3}]' }),
  })
  const bad = await migrateLegacyMemoryOnce(['assistant-a'], { storage: badStorage })
  assert.ok(bad.problems?.length, '未抢救记 problems')
  assert.ok(badStorage.getItem('ai-home.memory'), '未抢救旧键保留不清')
  assert.ok(!JSON.stringify(badStorage.map).includes('私密坏事') ||
    badStorage.getItem('ai-home.memory').includes('私密坏事'), '原文只留在旧键，不进 core')
  assert.ok(!badStorage.getItem('ai-home.memoryCore.assistant-a')?.includes('私密坏事'))
})

test('P1-2 文本块 error 字符串化 meta/annotations assess 与 harvest 一致', () => {
  for (const extra of [
    { meta: '{"error":"boom"}' }, { metadata: '{"error":"boom"}' },
    { annotations: { error: 'boom' } }, { annotations: '{"error":"boom"}' },
    { annotations: [{ error: 'boom' }] }, { annotations: [{ type: 'error', message: 'boom' }] },
    { meta: 'error: boom' }, { meta: { nested: { error: 'boom' } } },
  ]) {
    const block = { type: 'text', text: '- 甲事一', ...extra }
    assert.deepEqual(C.parseLatentHarvest([{ content: [block] }]), [], JSON.stringify(extra) + ' harvest 不导入')
    assert.equal(C.assessLatentExport({ content: [block], complete: true }).complete, false,
      JSON.stringify(extra) + ' assess 不完整')
  }
  // 空 meta/annotations 不误杀
  assert.deepEqual(C.parseLatentHarvest([{ content: [{ type: 'text', text: '- 甲事一', meta: '{"error":null}', annotations: [] }] }])
    .map(r => r.text), ['甲事一'])
  assert.equal(C.assessLatentExport({ records: [{ text: '甲事一' }], complete: true, annotations: [] }).complete, true)
})

test('P1-3 空正文字段跳空取下一正文字段，两路一致', () => {
  const rows = [
    { text: '', content: '真正文事', level: 'L3' },
    { text: '  ', detail: '详情真事' },
    { content: '', memory: '', note: '便条真事' },
  ]
  assert.deepEqual(C.parseLatentHarvest([{ records: rows }]).map(r => [r.text, r.level]),
    [['真正文事', 'L3'], ['详情真事', 'L1'], ['便条真事', 'L1']])
  const migrated = C.migrateLegacyToCore({ entries: rows }).state
  assert.deepEqual(migrated.records.map(r => [r.text, r.level]),
    [['真正文事', 'L3'], ['详情真事', 'L1'], ['便条真事', 'L1']])
  const normalized = C.normalizeMemoryState({ records: [{ id: 'r1', text: '', content: '真事', level: 'L3' }] })
  assert.equal(normalized.records[0].text, '真事')
})

test('P1-4 All done 噪声变体扩', () => {
  const noise = C.parseLatentHarvest([[
    'All done here.', 'All done for now.', 'Done here.', 'Everything is done.',
    "We're done.", 'Export finished.', 'Retrieval finished.', 'Done loading.',
    'End of export.', "That's all for now.", '全部搞定。', '检索完毕。',
    '导出结束。', '就到这里吧。', '以上就是全部。', '完成了哦。', '没了。',
    '真正保留的事', '完成了马拉松', '全部完成作业后去散步',
  ].join('\n')])
  assert.deepEqual(noise.map(r => r.text), ['真正保留的事', '完成了马拉松', '全部完成作业后去散步'])
  assert.deepEqual(C.parseLatentHarvest(['All done here.']), [])
})

test('P1-5 反证文本面 description/title 键值与 markdown 粗体键值', () => {
  for (const line of [
    '**has_more:** true', '**has_more**: true', '__partialResults__: true',
    '`has_more`: **true**', '- **statusCode:** 500',
    'description: has_more=true', 'title: statusCode: 500',
    '**description:** partial results', 'description: **has_more:** true',
    '摘要：has_more=true',
  ]) {
    const text = '- 甲事一\n' + line
    assert.equal(C.assessLatentExport(text + '\ncomplete: true').complete, false, line + ' assess 反证')
    assert.deepEqual(C.parseLatentHarvest([text]).map(r => r.text), ['甲事一'], line + ' harvest 不导入噪声')
  }
  // 对象字段 description/title 里的反证键值同样算（信封层）
  assert.equal(C.assessLatentExport({ records: [{ text: '甲事一' }], complete: true, description: 'has_more: true' }).complete, false)
  assert.equal(C.assessLatentExport({ records: [{ text: '甲事一' }], complete: true, title: 'statusCode: 500' }).complete, false)
  assert.equal(C.assessLatentExport({ records: [{ text: '甲事一' }], complete: true, description: '**partialResults:** true' }).complete, false)
  // description 里的证明形态不冒充完整证明
  assert.equal(C.assessLatentExport('- 甲事一\ndescription: complete=true').complete, false)
  // 记录自身 description 是正文，不作反证
  assert.equal(C.assessLatentExport({ records: [{ text: '甲事一', description: 'has_more: true' }], complete: true }).complete, true)
})

test('assess 反证同义补扫：语义模式覆盖同义命名（只作提示准确性）', () => {
  const base = { records: [{ text: '甲事一' }], complete: true }
  for (const extra of [
    { partiallyComplete: true }, { moreResultsExist: true }, { nextPageAvailable: true },
    { unseenCount: 2 }, { pendingCount: 2 }, { totalAvailable: 9 },
    { unprocessedCount: 1 }, { notLoadedCount: 1 }, { redactedCount: 1 },
    { status: 'unfinished' }, { status: 'partial_success' }, { status: 'in_progress' },
    { lastPage: 3 }, { pageCursor: 'abc' },
  ]) assert.equal(C.assessLatentExport({ ...base, ...extra }).complete, false, JSON.stringify(extra))
  // 证明同义认（提示准确），但前端仍一律确认删连接（见 P0 测试）
  for (const extra of [{ allExported: true }, { fullyRetrieved: true }, { exhaustive: true }, { lastPage: 1 }])
    assert.equal(C.assessLatentExport({ records: [{ text: '甲事一' }], ...extra }).complete, true, JSON.stringify(extra))
})
