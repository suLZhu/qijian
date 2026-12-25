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
const coreJson = (records, extra = {}) => JSON.stringify({ records, unresolved: [], threads: [], notes: [],
  tombstones: [], surfaced: {}, rejected: [], ...extra })
const rec = (id, text, extra = {}) => ({ id, text, state: 'current', level: 'L1', chain: [], ...extra })

test('P0 camelCase反证与蛇形同权，驼峰强证据也认、弱证据不证明', () => {
  const base = { records: [{ text: '甲事一' }], complete: true }
  for (const [k, v] of Object.entries({
    isTruncated: true, isPartial: true, incomplete: true, hasNextPage: true,
    nextPageToken: 'tok', continuation: 'tok', continuationToken: 'tok',
    remainingCount: 3, omittedCount: 2, pageCount: 3, totalPages: 3,
    hasMore: true, nextCursor: 'x', moreAvailable: true, truncatedCount: 1,
    skippedCount: 1, hiddenCount: 1, filteredCount: 1, missingCount: 1,
    excludedCount: 1, currentPage: 2, pageNumber: 2, pageIndex: 1,
    errorMessage: 'boom', warningMessage: 'partial', hasError: true,
  }))
    assert.equal(C.assessLatentExport({ ...base, [k]: v }).complete, false, k)
  for (const [k, v] of [['isTruncated', 'true'], ['remainingCount', '2'], ['pageCount', '3']])
    assert.equal(C.assessLatentExport({ ...base, [k]: v }).complete, false, k + ' string')
  // 驼峰强证据
  assert.equal(C.assessLatentExport({ records: [{ text: '甲事一' }], isComplete: true }).complete, true)
  assert.equal(C.assessLatentExport({ records: [{ text: '甲事一' }], hasNextPage: false }).complete, true)
  assert.equal(C.assessLatentExport({ records: [{ text: '甲事一' }], pageCount: 1 }).complete, true)
  assert.equal(C.assessLatentExport({ records: [{ text: '甲事一' }], totalCount: 1 }).complete, true)
  assert.equal(C.assessLatentExport({ structuredContent: { records: [{ text: '甲事一' }], isComplete: true } }).complete, true)
  // 驼峰弱证据单独不证明全量
  for (const extra of [{ isTruncated: false }, { isPartial: false }, { incomplete: false },
    { nextPageToken: null }, { continuation: null }, { returnedCount: 1 }])
    assert.equal(C.assessLatentExport({ records: [{ text: '甲事一' }], ...extra }).complete, false, JSON.stringify(extra))
  // 文本键值行驼峰同口径
  assert.equal(C.assessLatentExport('- 甲事一\nhasNextPage: true').complete, false)
  assert.equal(C.assessLatentExport('- 甲事一\nremainingCount: 2').complete, false)
  assert.equal(C.assessLatentExport('- 甲事一\nisComplete: true').complete, true)
  assert.equal(C.assessLatentExport('- 甲事一\nisTruncated: true').complete, false)
})

test('P0 非文本块白名单：image_url/embedded_resource/refusal/未知块不导入不证明', () => {
  const rows = C.parseLatentHarvest([{ content: [
    { type: 'image_url', text: '图片块事' },
    { type: 'embedded_resource', text: '资源块事' },
    { type: 'refusal', text: '拒绝块事' },
    { type: 'output_text', text: '输出块事' },
    { type: 'future_block', text: '未来块事' },
    { type: 'text', text: '真正的事' },
    { text: '无type的事' },
  ] }])
  assert.deepEqual(rows.map(r => r.text), ['真正的事', '无type的事'])
  for (const type of ['image_url', 'embedded_resource', 'refusal', 'future_block'])
    assert.equal(C.assessLatentExport({ content: [{ type, text: '块内事' },
      { type: 'text', text: '- 甲事一' }], complete: true }).complete, false, type)
  // 记录/信封位置的 type 是元数据，不误杀
  assert.deepEqual(C.parseLatentHarvest([{ type: 'memory', text: '记录事', level: 'L2' }])
    .map(r => [r.text, r.level]), [['记录事', 'L2']])
  assert.equal(C.assessLatentExport({ type: 'export', records: [{ text: '甲事一' }], complete: true }).complete, true)
  // 文本块自带 complete/meta 不冒充信封
  assert.equal(C.assessLatentExport({ content: [{ type: 'text', text: '- 甲事一', complete: true }] }).complete, false)
  assert.equal(C.assessLatentExport({ content: [{ type: 'text', text: '- 甲事一', meta: { complete: true } }] }).complete, false)
})

test('P0 记录带meta不冒充信封，信封meta才算数，文本嵌入error JSON是反证', () => {
  assert.equal(C.assessLatentExport({ records: [{ text: '甲事一', meta: { complete: true } }] }).complete, false)
  assert.equal(C.assessLatentExport({ text: '甲事一', meta: { has_more: false } }).complete, false)
  assert.equal(C.assessLatentExport([{ text: '甲事一', metadata: { total_count: 1 } }]).complete, false)
  assert.equal(C.assessLatentExport({ text: '甲事一', pagination: { total_pages: 1 } }).complete, false)
  assert.equal(C.assessLatentExport({ data: { text: '甲事一', meta: { complete: true } } }).complete, false)
  // 记录 meta 里的反证同样是记录字段，不误杀信封强证据
  assert.equal(C.assessLatentExport({ records: [{ text: '甲事一', meta: { has_more: true } }], complete: true }).complete, true)
  // 带集合的信封 meta 算数
  assert.equal(C.assessLatentExport({ records: [{ text: '甲事一' }], meta: { complete: true } }).complete, true)
  assert.equal(C.assessLatentExport({ records: [{ text: '甲事一' }], pagination: { totalPages: 1 } }).complete, true)
  assert.equal(C.assessLatentExport({ records: [{ text: '甲事一' }], meta: { hasNextPage: true }, complete: true }).complete, false)
  // 文本里嵌的 error/warning JSON 整段扫，不因不是记录形漏掉
  const err = C.assessLatentExport({ content: [{ type: 'text', text: '- 甲事一\n{"error":"boom"}' }], complete: true })
  assert.equal(err.complete, false); assert.ok(err.reasons.some(r => r.includes('error')))
  assert.equal(C.assessLatentExport('- 甲事一\n{"warning":"partial results"}').complete, false)
  assert.equal(C.assessLatentExport('- 甲事一\n{"isTruncated":true}').complete, false)
  // 解析侧 error JSON 段不落库、不绕计数
  assert.deepEqual(C.parseLatentHarvest(['- 甲事一\n{"error":"boom"}']).map(r => r.text), ['甲事一'])
  assert.deepEqual(C.parseLatentHarvest([{ error: 'boom', records: [{ text: '错误信封事' }] }]), [])
})

test('P1-1 scope private单独不算L3，泛字段短串只认等级类，visibility/category保留', () => {
  assert.equal(C.levelOfLegacy({ scope: 'private' }), 'L1')
  assert.equal(C.levelOfLegacy({ scope: 'private', category: '偏好习惯' }), 'L1', '旧普通记录不全升L3')
  for (const extra of [{ source: 'private' }, { context: 'private' }, { policy: 'private' },
    { state: 'private' }, { foo: 'private' }, { storageScope: 'private' },
    { currentState: { scope: 'private' } }, { foo: '私密事甲' }])
    assert.equal(C.levelOfLegacy(extra), 'L1', JSON.stringify(extra))
  assert.equal(C.levelOfLegacy({ visibility: 'private' }), 'L3')
  assert.equal(C.levelOfLegacy({ category: 'private' }), 'L3')
  assert.equal(C.levelOfLegacy({ category: '私密' }), 'L3')
  assert.equal(C.levelOfLegacy({ privacy: 'private' }), 'L3')
  assert.equal(C.levelOfLegacy({ scope: 'L3' }), 'L3', 'scope明确标记仍算')
  assert.equal(C.levelOfLegacy({ scope: '私密' }), 'L3')
  assert.equal(C.levelOfLegacy({ foo: 'L3' }), 'L3', '泛字段整串明确等级名仍认')
  assert.equal(C.levelOfLegacy({ foo: 'L3_intimate' }), 'L3')
  assert.equal(C.levelOfLegacy({ memoryLevel: 3 }), 'L3', '等级类变体字段同权')
  assert.equal(C.levelOfLegacy({ security_level: 'private' }), 'L3')
  // 真实旧行迁移：scope private 普通事进 core 是 L1、能浮现，不失忆
  const migrated = C.migrateLegacyToCore({ entries: [
    { id: 'old1', person: 'assistant-a', title: '偏好', content: '喜欢茉莉花茶', scope: 'private', lifecycle: 'active', category: '偏好习惯' },
    { id: 'old2', content: '私密旧事', scope: 'private', privacyLevel: 'L3_intimate', lifecycle: 'active' },
  ] }).state
  assert.equal(migrated.records.find(r => r.legacyId === 'old1').level, 'L1')
  assert.equal(migrated.records.find(r => r.legacyId === 'old2').level, 'L3')
  assert.match(C.sessionStartContext(migrated), /茉莉花茶/)
  assert.doesNotMatch(C.sessionStartContext(migrated), /私密旧事/)
})

test('P1-2 norm墓碑标点空格大小写canonical归一，merge保全部指纹/norm', () => {
  for (const norm of ['已销毁事。', ' 已销毁事 ', '已销毁 事', '已销毁事！', '已销毁事：细节',
    '已销毁事（细节）', '已销毁事、细节', '已销毁事；细节'])
    assert.equal(C.scrubDestroyed({ records: [rec('r', '转述已销毁事细节')],
      tombstones: [{ norm }] }).records.length, 0, norm)
  assert.equal(C.scrubDestroyed({ records: [rec('r', 'abc销毁事细节')],
    tombstones: [{ norm: 'ABC销毁事' }] }).records.length, 0, '大小写归一')
  assert.equal(C.scrubDestroyed({ records: [rec('r', 'hello world 销毁事')],
    tombstones: [{ norm: 'Hello, World!' }] }).records.length, 0)
  // 纯标点 norm 不是有效墓碑，不计数不误 scrub
  const punct = C.scrubDestroyed({ records: [rec('r', '保留事')], tombstones: [{ norm: '。' }] })
  assert.deepEqual(punct.records.map(r => r.text), ['保留事']); assert.deepEqual(punct.tombstones, [])
  // 同 legacyId 合并保全部 fingerprint/norm，任一都能 scrub
  const merged = C.mergeTombstones([
    { legacyId: 'gone', fingerprint: 'fpa_1', norm: '甲销毁事' },
    { legacyId: 'gone', fingerprint: 'fpb_2', norm: '乙销毁更长事', prints: ['s8.x'] },
  ])
  assert.equal(merged.length, 1)
  assert.deepEqual(merged[0].fingerprints, ['fpa_1', 'fpb_2'])
  assert.deepEqual(merged[0].norms, ['乙销毁更长事', '甲销毁事'])
  assert.equal(merged[0].norm, '乙销毁更长事', '单数norm保留最长兼容')
  const core = C.mergeCoreStates(
    { records: [], tombstones: merged, rejected: [] },
    { records: [rec('r1', '转述甲销毁事'), rec('r2', '转述乙销毁更长事'), rec('r3', '保留事')],
      tombstones: [], rejected: [] })
  assert.deepEqual(core.records.map(r => r.text), ['保留事'], '两个norm都scrub')
  assert.deepEqual(core.tombstones[0].norms, ['乙销毁更长事', '甲销毁事'], '合并后复数不丢')
  // 迁移路径同样保复数
  const migrated = C.migrateLegacyToCore({
    entries: [{ id: 'e1', text: '转述甲销毁事' }, { id: 'e2', text: '旧保留条目' }],
    tombstones: [{ legacyId: 'gone', fingerprints: ['fpa_1', 'fpb_2'], norms: ['甲销毁事', '乙销毁事'] }],
  }).state
  assert.deepEqual(migrated.records.map(r => r.text), ['旧保留条目'])
  assert.deepEqual(migrated.tombstones.find(t => t.legacyId === 'gone').fingerprints, ['fpa_1', 'fpb_2'])
  // 警告不假报：带标点 norm 真 scrub 掉才报已抢救
  const incoming = { 'ai-home.memoryCore.assistant-a': coreJson([rec('x1', '转述已销毁事细节'), rec('x2', '备份保留事')]) }
  const storage = fakeStorage({ 'ai-home.memoryCore.assistant-a':
    JSON.stringify({ records: '坏形状', tombstones: [{ norm: '已销毁事。' }] }) })
  const { restored, report } = transformLegacyRestore(storage, { ...incoming }, { replace: true })
  assert.deepEqual(JSON.parse(restored['ai-home.memoryCore.assistant-a']).records.map(r => r.text), ['备份保留事'])
  assert.ok(report.warnings.some(w => w.includes('已抢救') && w.includes('墓碑')))
})

test('P1-3 前缀JSON未知正文字段保L3不整段L1泄漏，噪声变体不绕0条', () => {
  for (const field of ['memory', 'note', 'body']) {
    const rows = C.parseLatentHarvest(['Memories: ' + JSON.stringify({ [field]: '私密事甲', level: 'L3' })])
    assert.deepEqual(rows.map(r => [r.text, r.level]), [['私密事甲', 'L3']], field)
    const pretty = C.parseLatentHarvest(['结果：' + JSON.stringify({ [field]: '私密事乙', level: 'L3' }, null, 2)])
    assert.deepEqual(pretty.map(r => [r.text, r.level]), [['私密事乙', 'L3']], field + ' pretty')
    const inRecords = C.parseLatentHarvest([JSON.stringify({ records: [{ [field]: '私密事丙', level: 'L3' }, { [field]: '普通事丁' }] })])
    assert.deepEqual(inRecords.map(r => [r.text, r.level]), [['私密事丙', 'L3'], ['普通事丁', 'L1']], field + ' records')
  }
  // 未知字段+ L3 标记：整段提取丢弃，绝不按 L1 原文落库
  assert.deepEqual(C.parseLatentHarvest(['Memories: ' + JSON.stringify({ unknownField: '私密事甲', level: 'L3' })]), [])
  const core = C.migrateLegacyToCore({ latentRecords:
    C.parseLatentHarvest(['Memories: ' + JSON.stringify({ memory: '私密事甲', level: 'L3' })]) }).state
  assert.doesNotMatch(C.sessionStartContext(core), /私密事/)
  // 噪声变体全认，0 条守卫不被绕
  const noise = C.parseLatentHarvest([[
    'No memories found for this query.', 'No data found.', 'Nothing to show.', 'Empty.',
    'Memory is empty.', 'Zero memories found.', 'Found nothing.', 'Query returned 0 results.',
    'Total memories: 0', 'Results: 0', '— No memories —', '当前没有记忆', '还没有任何记忆',
    '检索结果为空', '搜索无结果', 'Failed to retrieve memories.', 'Memory retrieval failed.',
    '获取记忆失败', '请求失败', '服务暂时不可用', 'Service unavailable.', 'Request timed out.',
    'OK', 'Success.', '以上就是全部', '没有更多了', 'No further results.', 'All memories shown.',
    'Memories (0)', '记忆（0条）', '第 1 页，共 1 页', '注意：结果不完整', '部分结果如下',
    'Only showing first 10 results.', '仅显示前10条', 'isTruncated: true', 'hasNextPage: true',
    'remainingCount: 3', '真正保留的事',
  ].join('\n')])
  assert.deepEqual(noise.map(r => r.text), ['真正保留的事'])
  assert.deepEqual(C.parseLatentHarvest(['No memories found for this query.']), [])
  assert.deepEqual(C.parseLatentHarvest(['暂无任何记忆']), [])
})

test('P1-4 快照core字符串化抢救墓碑+警告，banned嵌套数组不丢', () => {
  const incoming = {
    'ai-home.memoryCore.assistant-a': coreJson([
      rec('x1', '已销毁备份事', { legacyId: 'dead1' }), rec('x2', '备份保留事')]),
    'ai-home.identityCard': JSON.stringify({ fields: { callName: '先生' }, bannedCallNames: [], history: [], proposals: [] }),
  }
  const cases = {
    coreStringified: { memoryCore: { 'assistant-a': JSON.stringify({ records: [], tombstones: [{ legacyId: 'dead1' }] }) } },
    containerStringified: { memoryCore: JSON.stringify({ 'assistant-a': { records: [], tombstones: [{ legacyId: 'dead1' }] } }) },
    coreDoubleStringified: { memoryCore: { 'assistant-a': JSON.stringify(JSON.stringify({ tombstones: [{ legacyId: 'dead1' }] })) } },
    coreArrayStringified: { memoryCore: { 'assistant-a': JSON.stringify([{ legacyId: 'dead1' }]) } },
  }
  for (const [name, snap] of Object.entries(cases)) {
    const { restored, report } = transformLegacyRestore(fakeStorage(),
      { ...incoming, 'ai-home.local.state': JSON.stringify(snap) }, { replace: true })
    assert.deepEqual(JSON.parse(restored['ai-home.memoryCore.assistant-a']).records.map(r => r.text),
      ['备份保留事'], name + ' 墓碑scrub')
    assert.ok(report.warnings.some(w => w.includes('字符串化') && w.includes('已抢救') && w.includes('墓碑')),
      name + ' 警告如实报抢救: ' + report.warnings.join('|'))
  }
  // 抢救不到明说，不假装 scrub 过
  const bad = transformLegacyRestore(fakeStorage(),
    { ...incoming, 'ai-home.local.state': JSON.stringify({ memoryCore: { 'assistant-a': '{损坏json' } }) },
    { replace: true })
  assert.ok(bad.report.warnings.some(w => w.includes('未抢救到墓碑')))
  assert.ok(!bad.report.warnings.some(w => w.includes('已抢救')))
  // banned 嵌套数组/字符串化嵌套/对象条目全抢救
  for (const banned of [[['先生']], [[['先生']]], '[["先生"]]', [{ name: '先生' }], ['先生', ['小顺']]]) {
    assert.ok(C.canonicalStringList(banned).includes('先生'), JSON.stringify(banned))
    assert.ok(C.normalizeIdentityCard({ bannedCallNames: banned }).bannedCallNames.includes('先生'))
  }
  // 快照 identity 字符串化/嵌套 banned 并入 scrub（独立键存在也不丢）
  for (const snap of [
    { identityCard: JSON.stringify({ fields: {}, bannedCallNames: ['先生'] }) },
    { identityCard: { fields: {}, bannedCallNames: [['先生']] } },
  ]) {
    const { restored, report } = transformLegacyRestore(fakeStorage(),
      { ...incoming, 'ai-home.local.state': JSON.stringify(snap) }, { replace: true })
    assert.equal(JSON.parse(restored['ai-home.identityCard']).fields.callName, '')
    assert.ok(report.warnings.some(w => w.includes('已抢救 1 个禁用称呼')), report.warnings.join('|'))
  }
  // 当前卡 banned 嵌套：保留原文+警告+scrub
  const storage = fakeStorage({ 'ai-home.identityCard':
    JSON.stringify({ fields: {}, bannedCallNames: [['先生']], history: [] }) })
  const current = transformLegacyRestore(storage, { ...incoming }, { replace: true })
  assert.equal(JSON.parse(current.restored['ai-home.identityCard']).fields.callName, '')
  assert.ok(current.report.warnings.some(w => w.includes('已抢救 1 个禁用称呼')))
  assert.ok(storage.getItem('ai-home.identityCard.corrupt-backup'))
  // 快照 memory 字符串化迁入不静默丢
  const mem = transformLegacyRestore(fakeStorage(),
    { ...incoming, 'ai-home.local.state': JSON.stringify({
      memory: JSON.stringify({ 'assistant-a': [{ id: 'm1', content: '快照旧事', lifecycle: 'active', scope: 'private' }] }) }) },
    { replace: true })
  assert.ok(JSON.parse(mem.restored['ai-home.memoryCore.assistant-a']).records
    .some(r => r.text.includes('快照旧事') && r.level === 'L1'))
  assert.ok(mem.report.warnings.some(w => w.includes('memory 字符串化') && w.includes('已抢救')))
})
