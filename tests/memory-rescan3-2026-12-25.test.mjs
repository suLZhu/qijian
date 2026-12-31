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

test('P0 弱证据不证明全量：truncated/partial false、next_cursor null、count、success', () => {
  for (const extra of [{ truncated: false }, { partial: false }, { truncated: 'false', partial: 0 },
    { next_cursor: null }, { count: 1 }, { success: true }, { ok: true, truncated: false, next_cursor: null }])
    assert.equal(C.assessLatentExport({ records: [{ text: '甲事一' }], ...extra }).complete, false, JSON.stringify(extra))
  // count 不是总数、不遮蔽 total_count
  const masked = C.assessLatentExport({ count: 1, total_count: 9, records: [{ text: '甲事一' }] })
  assert.equal(masked.complete, false); assert.equal(masked.total, 9)
  assert.ok(masked.reasons.some(r => r.includes('总数 9')))
  assert.equal(C.assessLatentExport({ count: 1, total_count: 1, records: [{ text: '甲事一' }] }).complete, true)
  assert.equal(C.assessLatentExport({ count: 2, total_count: 1, records: [{ text: '甲事一' }] }).complete, false, 'count与解析对不上判不准')
  // 强证据才 complete
  assert.equal(C.assessLatentExport({ records: [{ text: '甲事一' }], has_more: false }).complete, true)
  assert.equal(C.assessLatentExport({ records: [{ text: '甲事一' }], total_count: '1' }).complete, true)
})

test('P0 字符串/数值反证与原生同权，omitted/remaining/error/warnings 不忽略', () => {
  const base = { records: [{ text: '甲事一' }], complete: true }
  for (const extra of [{ has_more: 'true' }, { has_more: 1 }, { has_more: 'yes' },
    { truncated: 'true' }, { partial: 1 }, { complete: 'false' }, { complete: 0 },
    { omitted: 2 }, { omitted: '2' }, { remaining: 3 }, { remaining_count: '1' },
    { skipped: [1] }, { error: 'boom' }, { errors: ['x'] }, { warning: 'partial' },
    { warnings: ['x'] }, { total_pages: '3' }, { page: '2' }, { next_cursor: '0' },
    { next_cursor: 0 }, { status: 'partial' }, { success: false }, { has_more: 'unknown' }])
    assert.equal(C.assessLatentExport({ ...base, ...extra }).complete, false, JSON.stringify(extra))
  // 空反证字段不误杀强证据
  assert.equal(C.assessLatentExport({ ...base, omitted: 0, remaining: '0', error: null, warnings: [], truncated: false }).complete, true)
  // 元数据字符串化信封也扫
  assert.equal(C.assessLatentExport({ records: [{ text: '甲事一' }], pagination: '{"has_more":true}' }).complete, false)
  assert.equal(C.assessLatentExport({ content: [{ type: 'image', text: '图' }, { type: 'text', text: '- 甲事一' }], complete: true }).complete, false, '非文本块判不准')
})

test('P0 记录级 completed/error 不冒充信封', () => {
  assert.equal(C.assessLatentExport([{ text: '甲事一', completed: true }]).complete, false)
  assert.equal(C.assessLatentExport({ text: '甲事一', completed: true }).complete, false)
  assert.equal(C.assessLatentExport({ records: [{ text: '甲事一', completed: true, error: '记录字段' }] }).complete, false)
  assert.equal(C.assessLatentExport({ data: { text: '甲事一', completed: true } }).complete, false)
  // 信封层 completed 算数，记录级 error 不误杀
  assert.equal(C.assessLatentExport({ records: [{ text: '甲事一', error: '记录字段' }], completed: true }).complete, true)
  assert.equal(C.assessLatentExport({ structuredContent: { records: [{ text: '甲事一' }], completed: true } }).complete, true)
})

test('P1-1a 前缀+pretty JSON/NDJSON 不拆 L1 碎片', () => {
  const pretty = C.parseLatentHarvest([{ content: [{ type: 'text',
    text: 'Memories:\n' + JSON.stringify({ records: [{ text: '私密事甲', level: 'L3' }, { text: '普通事乙' }] }, null, 2) }] }])
  assert.deepEqual(pretty.map(r => [r.text, r.level]), [['私密事甲', 'L3'], ['普通事乙', 'L1']])
  const ndjson = C.parseLatentHarvest(['结果如下：\n{"text":"私密事丙","level":"L3"}\n{"text":"普通事丁"}'])
  assert.deepEqual(ndjson.map(r => [r.text, r.level]), [['私密事丙', 'L3'], ['普通事丁', 'L1']])
  const prettyNdjson = C.parseLatentHarvest(['Here:\n'
    + JSON.stringify({ text: '私密事戊', level: 'L3' }, null, 2) + '\n'
    + JSON.stringify({ text: '普通事己' }, null, 2) + '\n以上。'])
  assert.deepEqual(prettyNdjson.map(r => [r.text, r.level]), [['私密事戊', 'L3'], ['普通事己', 'L1']])
  const prefixedArray = C.parseLatentHarvest(['# 记忆\n' + JSON.stringify([{ text: '私密事庚', privacy: 'L3_intimate' }], null, 2)])
  assert.deepEqual(prefixedArray.map(r => [r.text, r.level]), [['私密事庚', 'L3']])
  const fencedPrefix = C.parseLatentHarvest(['结果：\n```json\n{"records":[{"text":"私密事辛","level":"L3"}]}\n```'])
  assert.deepEqual(fencedPrefix.map(r => [r.text, r.level]), [['私密事辛', 'L3']])
  for (const rows of [pretty, ndjson, prettyNdjson, prefixedArray, fencedPrefix])
    assert.ok(!rows.some(r => r.text.includes('"') || r.text.includes('{')), 'JSON碎片不当正文')
  const core = C.migrateLegacyToCore({ latentRecords: [...pretty, ...ndjson] }).state
  assert.doesNotMatch(C.sessionStartContext(core), /私密事/)
})

test('P1-1a 非文本块/错误块/噪声变体不当记忆', () => {
  const rows = C.parseLatentHarvest([{ content: [
    { type: 'image', text: '图片说明事' },
    { type: 'resource', resource: { text: '资源事' } },
    { type: 'error', text: 'Error: boom' },
    { type: 'tool_result', text: '工具结果事' },
    { type: 'text', text: '真正的事' },
  ] }, { isError: 'true', content: [{ type: 'text', text: '错误信封事' }] }])
  assert.deepEqual(rows.map(r => r.text), ['真正的事'])
  const noise = C.parseLatentHarvest([[
    'No memories were found.', 'No matching memories were found.', 'No results returned.',
    'Found 0 results', '0 memories', 'Memory search: no results', '暂无相关内容', '没有相关记忆。',
    '未检索到任何记录', '暂无数据', 'Error: failed to load', '工具调用失败', '---', '***',
    'End of results', '以上是全部记忆', 'Total: 2 memories', '共 2 条', 'Page 1 of 1',
    '真正保留的事',
  ].join('\n')])
  assert.deepEqual(noise.map(r => r.text), ['真正保留的事'])
  assert.deepEqual(C.parseLatentHarvest(['No memories were found.']), [], '噪声不绕0条守卫')
})

test('P1-1b 等级形态：中文分号/scope private不算L3/category私密/数值3/布尔私密', () => {
  assert.equal(C.levelOfLegacy({ tags: '日常；L3' }), 'L3')
  assert.equal(C.levelOfLegacy({ tags: '私密；日常' }), 'L3')
  assert.equal(C.levelOfLegacy({ scope: 'private' }), 'L1', '扫4改口径：scope private是旧存储范围，单独不算L3')
  assert.equal(C.levelOfLegacy({ category: '私密' }), 'L3')
  assert.equal(C.levelOfLegacy({ visibility: 'private' }), 'L3')
  assert.equal(C.levelOfLegacy({ level: 3 }), 'L3')
  assert.equal(C.levelOfLegacy({ privacyLevel: '3' }), 'L3')
  assert.equal(C.levelOfLegacy({ level: 2 }), 'L2')
  assert.equal(C.levelOfLegacy({ current_state: '{"level":3}' }), 'L3')
  for (const extra of [{ private: true }, { is_private: true }, { isPrivate: 1 },
    { sensitive: true }, { is_sensitive: 'true' }, { confidential: true }])
    assert.equal(C.levelOfLegacy(extra), 'L3', JSON.stringify(extra))
  assert.equal(C.levelOfLegacy({ private: false, tags: '日常；工作' }), 'L1')
  assert.equal(C.levelOfLegacy({ tags: '日常；3' }), 'L1', 'tag数字不是等级')
  const migrated = C.migrateLegacyToCore({ entries: [
    { id: 'a', text: '数值等级私密事', level: 3 },
    { id: 'b', text: '布尔私密事', is_private: true },
    { id: 'c', text: '分号标签私密事', tags: '日常；私密' },
  ] }).state
  assert.deepEqual(migrated.records.map(r => r.level), ['L3', 'L3', 'L3'])
  assert.doesNotMatch(C.sessionStartContext(migrated), /私密事/)
})

test('P1-5/7 损坏抢救：双重编码/顶层数组/墓碑映射与字符串化/banned字符串化', () => {
  const incoming = {
    'ai-home.memoryCore.assistant-a': coreJson([
      rec('x1', '已销毁备份事', { legacyId: 'dead1' }),
      rec('x2', '备份保留事'),
      rec('x3', '含已销毁独有事的转述')]),
    'ai-home.identityCard': JSON.stringify({ fields: { callName: '先生' }, bannedCallNames: [], history: [], proposals: [] }),
  }
  const cases = {
    double: JSON.stringify(JSON.stringify({ tombstones: [{ legacyId: 'dead1' }], rejected: [] })),
    topArray: JSON.stringify([{ legacyId: 'dead1' }, { norm: '已销毁独有事' }]),
    map: JSON.stringify({ records: '坏形状', tombstones: { dead1: true, dead2: { norm: '已销毁独有事' } } }),
    mapNormValue: JSON.stringify({ records: '坏形状', tombstones: { dead1: '已销毁独有事' } }),
    stringified: JSON.stringify({ records: '坏形状',
      tombstones: JSON.stringify([{ legacyId: 'dead1' }, { norm: '已销毁独有事' }]),
      rejected: JSON.stringify(['fpX']) }),
  }
  for (const [name, raw] of Object.entries(cases)) {
    const storage = fakeStorage({
      'ai-home.memoryCore.assistant-a': raw,
      'ai-home.identityCard': JSON.stringify({ fields: {}, bannedCallNames: JSON.stringify(['先生']), history: '坏形状' }),
    })
    const { restored, report } = transformLegacyRestore(storage, { ...incoming }, { replace: true })
    const texts = JSON.parse(restored['ai-home.memoryCore.assistant-a']).records.map(r => r.text)
    assert.ok(!texts.includes('已销毁备份事'), name + ' 墓碑scrub')
    if (name !== 'double') assert.ok(!texts.some(t => t.includes('已销毁独有事')), name + ' norm scrub')
    assert.ok(texts.includes('备份保留事'), name + ' 保留事不误杀')
    assert.equal(JSON.parse(restored['ai-home.identityCard']).fields.callName, '', name + ' banned字符串化scrub')
    assert.ok(report.warnings.some(w => w.includes('已抢救') && w.includes('墓碑')), name + ' 警告如实报抢救')
    assert.equal(storage.getItem('ai-home.memoryCore.assistant-a.corrupt-backup'), raw, name + ' 原文保留')
  }
  // 身份卡顶层数组/双重编码
  for (const raw of [JSON.stringify(['先生']), JSON.stringify(JSON.stringify({ bannedCallNames: ['先生'] }))]) {
    const storage = fakeStorage({ 'ai-home.identityCard': raw })
    const { restored, report } = transformLegacyRestore(storage,
      { 'ai-home.identityCard': incoming['ai-home.identityCard'] }, { replace: true })
    assert.equal(JSON.parse(restored['ai-home.identityCard']).fields.callName, '')
    assert.ok(report.warnings.some(w => w.includes('已抢救 1 个禁用称呼')))
  }
  // 警告不过报：可解析但没有标记时明说未抢救到
  const storage = fakeStorage({ 'ai-home.memoryCore.assistant-a': JSON.stringify({ records: '坏形状', tombstones: [] }) })
  const { report } = transformLegacyRestore(storage, { ...incoming }, { replace: true })
  assert.ok(report.warnings.some(w => w.includes('未抢救到墓碑/rejected')))
  assert.ok(!report.warnings.some(w => w.includes('已抢救')), '没抢救到不假装scrub过')
})

test('P1-5b norm-only 墓碑口径统一：normalize/merge/migrate 都不丢', () => {
  assert.deepEqual(C.normalizeMemoryState({ tombstones: [{ norm: '已销毁事' }] }).tombstones,
    [{ norm: '已销毁事' }])
  assert.equal(C.mergeTombstones([{ norm: '甲销毁事' }, { norm: '乙销毁事' }]).length, 2, '多条norm不塌')
  const merged = C.mergeCoreStates(
    { records: [], tombstones: [{ norm: '已销毁独有事' }], rejected: [] },
    { records: [rec('y1', '含已销毁独有事的转述'), rec('y2', '保留事')], tombstones: [], rejected: [] })
  assert.deepEqual(merged.records.map(r => r.text), ['保留事'])
  assert.ok(merged.tombstones.some(t => t.norm === '已销毁独有事'))
  const migrated = C.migrateLegacyToCore({
    entries: [{ id: 'e1', text: '含已销毁独有事的旧条目' }, { id: 'e2', text: '旧保留条目' }],
    tombstones: { dead1: { norm: '已销毁独有事' } },
  }).state
  assert.deepEqual(migrated.records.map(r => r.text), ['旧保留条目'])
})
