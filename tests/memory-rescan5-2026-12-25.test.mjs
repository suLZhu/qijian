import test from 'node:test'
import assert from 'node:assert/strict'
import 'fake-indexeddb/auto'
import * as C from '../src/memoryCore.mjs'
import { transformLegacyRestore } from '../src/backupRestore.mjs'

const fakeStorage = (init = {}) => {
  const map = new Map(Object.entries(init))
  return { get length() { return map.size }, key: i => [...map.keys()][i] ?? null,
    getItem: k => map.has(k) ? map.get(k) : null, setItem: (k, v) => map.set(k, String(v)),
    removeItem: k => map.delete(k), map }
}

test('P0-1 快照 per-person 字符串化 parseMaybeJson 抢救，L3 不降 L1 泄漏', () => {
  const cases = {
    snapshotMemoryArray: { 'ai-home.local.state': JSON.stringify({ memory: {
      'assistant-a': JSON.stringify([
        { id: 'm1', content: '私密快照事', privacyLevel: 'L3_intimate', lifecycle: 'active' },
        { id: 'm2', content: '普通快照事', scope: ['private'], lifecycle: 'active' }]) } }) },
    snapshotEntriesObject: { 'ai-home.local.state': JSON.stringify({ memoryEntries: {
      'assistant-a': JSON.stringify({ id: 'm1', detail: '私密详情事', level: 'L3' }) } }) },
    legacyKey: { 'ai-home.memory': JSON.stringify({ 'assistant-a':
      JSON.stringify([{ content: '私密快照事', visibility: ['private'] }]) }) },
    doubleStringified: { 'ai-home.local.state': JSON.stringify({ memory: {
      'assistant-a': JSON.stringify(JSON.stringify([{ content: '私密快照事', level: 'L3' }])) } }) },
    rowStringified: { 'ai-home.local.state': JSON.stringify({ memory: {
      'assistant-a': [JSON.stringify({ content: '私密快照事', level: 'L3' })] } }) },
  }
  for (const [name, incoming] of Object.entries(cases)) {
    const { restored, report } = transformLegacyRestore(fakeStorage(), incoming, { replace: true })
    const core = JSON.parse(restored['ai-home.memoryCore.assistant-a'])
    const secret = core.records.find(r => r.text.includes('私密'))
    assert.equal(secret.level, 'L3', name + ' L3 不降级')
    assert.ok(!core.records.some(r => r.text.includes('privacyLevel') || r.text.includes('L3_intimate')),
      name + ' JSON 原文不当 L1 正文')
    assert.doesNotMatch(C.sessionStartContext(core), /私密/, name + ' 不进日常浮现')
    assert.ok(report.warnings.some(w => w.includes('字符串化') && w.includes('已抢救')),
      name + ' 警告如实报抢救: ' + report.warnings.join('|'))
  }
  const normal = transformLegacyRestore(fakeStorage(), cases.snapshotMemoryArray, { replace: true })
  assert.equal(JSON.parse(normal.restored['ai-home.memoryCore.assistant-a'])
    .records.find(r => r.text === '普通快照事').level, 'L1', 'scope 数组 private 普通事不升 L3')
  // JSON 形解析不出：明示未抢救，绝不按 L1 原文迁入
  const bad = transformLegacyRestore(fakeStorage(),
    { 'ai-home.local.state': JSON.stringify({ memory: { 'assistant-a': '[{content:私密损坏事,level:L3}' } }) },
    { replace: true })
  assert.ok(bad.report.warnings.some(w => w.includes('未抢救')))
  assert.ok(!JSON.stringify(bad.restored).includes('私密损坏事'))
  // 纯文本 per-person 值仍是单条记忆，不误报字符串化
  const plain = transformLegacyRestore(fakeStorage(),
    { 'ai-home.local.state': JSON.stringify({ memory: { 'assistant-a': '普通单条事' } }) }, { replace: true })
  assert.deepEqual(JSON.parse(plain.restored['ai-home.memoryCore.assistant-a']).records.map(r => r.text), ['普通单条事'])
  assert.deepEqual(plain.report.warnings, [])
})

test('P0-2 未知嵌套对象 complete 不冒充证明，证明力只限信封/meta/pagination/包装层，反证全域', () => {
  const base = { records: [{ text: '甲事一' }] }
  for (const extra of [
    { extra: { complete: true } }, { settings: { complete: true } },
    { extra: { total_count: 1 } }, { settings: { has_more: false } },
    { extra: { page_total: 1 } }, { extra: { is_complete_export: true } },
    { extra: { data: { complete: true } } }, { extra: [{ complete: true }] },
    { extra: JSON.stringify({ complete: true }) },
    { meta: { extra: { complete: true } } },
    { settings: { pagination: { total_pages: 1 } } },
    { records_extra: { complete: true } },
  ]) assert.equal(C.assessLatentExport({ ...base, ...extra }).complete, false, JSON.stringify(extra))
  // 集合条目里嵌的信封 complete 同样不冒充
  assert.equal(C.assessLatentExport({ records: [{ records: [{ text: '甲事一' }], complete: true }] }).complete, false)
  assert.equal(C.assessLatentExport({ records: ['甲事一', 'complete: true'] }).complete, false)
  // 未知嵌套里的反证全域算数，压过信封自报 complete
  for (const extra of [
    { extra: { has_more: true } }, { settings: { error: 'boom' } },
    { extra: { partial_results: true } }, { settings: { status_code: 500 } },
    { extra: { total_count: 9 } }, { extra: 'has_more: true' },
    { extra: JSON.stringify({ has_more: true }) },
  ]) assert.equal(C.assessLatentExport({ ...base, complete: true, ...extra }).complete, false, JSON.stringify(extra))
  // 信封/meta/pagination/包装层证明力保留
  assert.equal(C.assessLatentExport({ ...base, complete: true }).complete, true)
  assert.equal(C.assessLatentExport({ ...base, meta: { complete: true } }).complete, true)
  assert.equal(C.assessLatentExport({ ...base, pagination: { total_pages: 1 } }).complete, true)
  assert.equal(C.assessLatentExport({ ...base, meta: { pagination: { total_pages: 1 } } }).complete, true)
  assert.equal(C.assessLatentExport({ structuredContent: { ...base, complete: true } }).complete, true)
  assert.equal(C.assessLatentExport({ data: { ...base, meta: { complete: true } } }).complete, true)
  assert.equal(C.assessLatentExport([{ ...base, complete: true }]).complete, true, '数组包装信封')
  assert.equal(C.assessLatentExport({ ...base, total_count: 1 }).complete, true)
  // 记录 meta 仍不冒充（扫4口径不回退）
  assert.equal(C.assessLatentExport({ records: [{ text: '甲事一', meta: { complete: true } }] }).complete, false)
  assert.equal(C.assessLatentExport({ records: [{ text: '甲事一', meta: { has_more: true } }], complete: true }).complete, true)
})

test('P0-3 camel 同义反证语义模式：partialResults 等九字段与同义变体', () => {
  const base = { records: [{ text: '甲事一' }], complete: true }
  for (const [k, v] of Object.entries({
    partialResults: true, truncatedResults: true, incompleteResults: true,
    resultsTruncated: true, hasAdditionalPages: true, pageTotal: 3,
    isCompleteExport: false, statusCode: 500, httpStatus: 206,
    partial_results: 2, truncated_results: ['x'], incomplete_results: 1,
    results_partial: true, export_incomplete: true, data_truncated: true,
    hasFurtherPages: true, additionalPages: 2, totalPageCount: 2,
    completeExport: false, exportIsComplete: false, completionRate: 0.5,
    completion_rate: '50%', httpStatusCode: 404, responseCode: 503,
    remainingPages: 2, hiddenResults: ['x'],
  })) assert.equal(C.assessLatentExport({ ...base, [k]: v }).complete, false, k + '=' + v)
  for (const v of [500, 'partial', '206 Partial Content'])
    assert.equal(C.assessLatentExport({ ...base, status: v }).complete, false, 'status=' + v)
  // 强证据同义形态认，弱证据不单独证明
  assert.equal(C.assessLatentExport({ records: [{ text: '甲事一' }], isCompleteExport: true }).complete, true)
  assert.equal(C.assessLatentExport({ records: [{ text: '甲事一' }], hasAdditionalPages: false }).complete, true)
  assert.equal(C.assessLatentExport({ records: [{ text: '甲事一' }], pageTotal: 1 }).complete, true)
  assert.equal(C.assessLatentExport({ records: [{ text: '甲事一' }], completionRate: 1 }).complete, true)
  for (const extra of [{ statusCode: 200 }, { httpStatus: 200 }, { partialResults: false },
    { truncatedResults: 0 }, { incompleteResults: [] }, { resultsTruncated: false }])
    assert.equal(C.assessLatentExport({ records: [{ text: '甲事一' }], ...extra }).complete, false,
      JSON.stringify(extra) + ' 弱证据不证明')
  assert.equal(C.assessLatentExport({ ...base, statusCode: 200 }).complete, true, '2xx 不误杀')
  assert.equal(C.assessLatentExport({ ...base, code: 0 }).complete, true, 'code:0 成功约定不误杀')
  // 文本键值行同口径，噪声行不导入
  assert.equal(C.assessLatentExport('- 甲事一\npartialResults: true').complete, false)
  assert.equal(C.assessLatentExport('- 甲事一\nstatusCode: 500').complete, false)
  assert.equal(C.assessLatentExport('- 甲事一\nisCompleteExport: true').complete, true)
  assert.deepEqual(C.parseLatentHarvest(['partialResults: true']), [])
  assert.deepEqual(C.parseLatentHarvest(['statusCode: 500']), [])
  assert.deepEqual(C.parseLatentHarvest(['- 甲事一\n{"partialResults":true}']).map(r => r.text), ['甲事一'])
  assert.equal(C.assessLatentExport('- 甲事一\n{"partialResults":true}').complete, false)
})

test('P0-4 文本块自带 error 是反证且不导入', () => {
  for (const block of [
    { type: 'text', text: '- 甲事一', error: 'boom' },
    { type: 'text', text: '- 甲事一', errorMessage: 'boom' },
    { type: 'text', text: '- 甲事一', hasError: true },
    { type: 'text', text: '- 甲事一', meta: { error: 'boom' } },
    { text: '甲事一', error: 'boom' },
  ]) {
    assert.equal(C.assessLatentExport({ content: [block], complete: true }).complete, false, JSON.stringify(block))
    assert.deepEqual(C.parseLatentHarvest([{ content: [block] }]), [], JSON.stringify(block) + ' 不导入')
  }
  assert.deepEqual(C.parseLatentHarvest([{ type: 'text', text: '甲事一', error: 'boom' }]), [])
  // error 为空不误杀；块自带 complete 仍不冒充证明（扫4口径）
  assert.deepEqual(C.parseLatentHarvest([{ content: [{ type: 'text', text: '- 甲事一', error: null }] }])
    .map(r => r.text), ['甲事一'])
  assert.equal(C.assessLatentExport({ content: [{ type: 'text', text: '- 甲事一', complete: true }] }).complete, false)
  // 强正文记录自带 error 字段仍是记录字段，不丢不反证
  assert.deepEqual(C.parseLatentHarvest([{ records: [{ text: '甲事一', error: '记录字段' }] }])
    .map(r => r.text), ['甲事一'])
  assert.equal(C.assessLatentExport({ records: [{ text: '甲事一', error: '记录字段' }], complete: true }).complete, true)
  // 弱正文字段 + error 是错误信封说明，不当记忆导入
  assert.deepEqual(C.parseLatentHarvest([{ error: 'boom', description: '失败说明' }]), [])
})

test('P1-1 scope 数组 private 不升 L3，visibility/category 数组保留 L3', () => {
  for (const extra of [
    { scope: ['private'] }, { scope: ['private', '日常'] }, { scope: [['private']] },
    { scope: '["private"]' }, { scope: { type: 'private' } },
    { storageScope: ['private'] }, { memory_scope: ['private'] },
    { currentState: { scope: ['private'] } }, { foo: ['private'] }, { source: ['private'] },
  ]) assert.equal(C.levelOfLegacy(extra), 'L1', JSON.stringify(extra))
  for (const extra of [
    { visibility: ['private'] }, { category: ['private', '偏好'] },
    { privacy: ['private'] }, { scope: { visibility: 'private' } },
    { scope: { category: 'private' } }, { visibility: { value: 'private' } },
    { category: { name: '私密' } }, { scope: ['L3'] }, { scope: ['私密'] },
    { tags: ['private'] },
  ]) assert.equal(C.levelOfLegacy(extra), 'L3', JSON.stringify(extra))
  // 真实旧行：scope 数组普通事进 core 是 L1 能浮现，visibility 数组私密事不浮现
  const migrated = C.migrateLegacyToCore({ entries: [
    { id: 'old1', content: '喜欢茉莉花茶', scope: ['private'], lifecycle: 'active', category: '偏好习惯' },
    { id: 'old2', content: '私密旧事', visibility: ['private'], lifecycle: 'active' },
  ] }).state
  assert.equal(migrated.records.find(r => r.legacyId === 'old1').level, 'L1')
  assert.equal(migrated.records.find(r => r.legacyId === 'old2').level, 'L3')
  assert.match(C.sessionStartContext(migrated), /茉莉花茶/)
  assert.doesNotMatch(C.sessionStartContext(migrated), /私密旧事/)
})

test('P1-2 detail/description/value/name/quote/excerpt/snippet 正文字段整条保 L3', () => {
  for (const field of ['detail', 'description', 'value', 'name', 'quote', 'excerpt', 'snippet']) {
    const rows = C.parseLatentHarvest(['Memories: ' + JSON.stringify({ [field]: '私密事甲', level: 'L3' })])
    assert.deepEqual(rows.map(r => [r.text, r.level]), [['私密事甲', 'L3']], field)
    const inRecords = C.parseLatentHarvest([JSON.stringify({ records: [{ [field]: '私密事乙', level: 'L3' }, { [field]: '普通事丙' }] })])
    assert.deepEqual(inRecords.map(r => [r.text, r.level]), [['私密事乙', 'L3'], ['普通事丙', 'L1']], field + ' records')
    const migrated = C.migrateLegacyToCore({ entries: [{ id: 'e1', [field]: '私密旧事', level: 'L3' }] }).state
    assert.equal(migrated.records[0].level, 'L3', field + ' 迁移保 L3')
    assert.doesNotMatch(C.sessionStartContext(migrated), /私密旧事/, field)
  }
  // name 是标题、description 是正文时取正文；未知字段 + L3 仍整段丢不泄漏
  assert.deepEqual(C.parseLatentHarvest([{ name: '标题名', description: '正文事', level: 'L3' }])
    .map(r => [r.text, r.level]), [['正文事', 'L3']])
  assert.deepEqual(C.parseLatentHarvest(['Memories: ' + JSON.stringify({ unknownField: '私密事甲', level: 'L3' })]), [])
})

test('P1-3 All done 类噪声不绕 0 条守卫', () => {
  const noise = C.parseLatentHarvest([[
    'All done.', 'All done!', 'All set.', 'All finished.', 'Done!', 'Finished.',
    "That's everything.", 'That is everything.', "That's it.", 'Everything is shown.',
    'All results are shown.', 'End of list.', 'No more data.', 'No additional results.',
    'Successfully completed.', 'Export complete.', '全部完成。', '已完成', '导出完成',
    '到此结束', '就这些', '没有更多数据了', '真正保留的事', '完成了马拉松',
  ].join('\n')])
  assert.deepEqual(noise.map(r => r.text), ['真正保留的事', '完成了马拉松'])
  assert.deepEqual(C.parseLatentHarvest(['All done.']), [])
  assert.equal(C.assessLatentExport('All done.').complete, false)
})
