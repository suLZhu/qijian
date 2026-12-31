import test from 'node:test'
import assert from 'node:assert/strict'
import * as C from '../src/memoryCore.mjs'
import { transformLegacyRestore } from '../src/backupRestore.mjs'

const fakeStorage = (init = {}) => {
  const map = new Map(Object.entries(init))
  return { get length() { return map.size }, key: i => [...map.keys()][i] ?? null,
    getItem: k => map.has(k) ? map.get(k) : null, setItem: (k, v) => map.set(k, String(v)),
    removeItem: k => map.delete(k), map }
}
const coreOf = (restored, person) => JSON.parse(restored['ai-home.memoryCore.' + person])
const snapshotWith = value => ({ 'ai-home.local.state': JSON.stringify({ memory: { 'assistant-a': value } }) })

const PLAIN = [
  '[重要] 明天交房租',
  '[2026-12-25] 一起看雪',
  '"明天去看海"他说',
  '"明天去看海。"',
  '{备注} 记得带伞',
  '{note} 记得带伞',
]

test('P1-1 快照：[重要]/[日期]/引号/{备注} 开头纯文本不被当结构化丢', () => {
  for (const text of PLAIN) {
    const { restored, report } = transformLegacyRestore(fakeStorage(), snapshotWith(text), { replace: true })
    assert.deepEqual(coreOf(restored, 'assistant-a').records.map(r => [r.text, r.level]),
      [[text, 'L1']], text)
    assert.deepEqual(report.warnings, [], text + ' 不误报结构化')
  }
  // 数组行形态同口径
  const rows = transformLegacyRestore(fakeStorage(), snapshotWith(PLAIN), { replace: true })
  assert.deepEqual(coreOf(rows.restored, 'assistant-a').records.map(r => r.text), PLAIN)
  assert.deepEqual(rows.report.warnings, [])
  // 多行纯文本整段保留
  const multi = transformLegacyRestore(fakeStorage(),
    snapshotWith('[重要] 甲事\n[2026-12-25] 乙事'), { replace: true })
  assert.deepEqual(coreOf(multi.restored, 'assistant-a').records.map(r => r.text),
    ['[重要] 甲事\n[2026-12-25] 乙事'])
  // 标签 + JSON 段：标签不单独成条，JSON 记录照常迁
  const labelled = transformLegacyRestore(fakeStorage(),
    snapshotWith('[重要] [{"content":"标签后甲事"}]'), { replace: true })
  assert.deepEqual(coreOf(labelled.restored, 'assistant-a').records.map(r => r.text), ['标签后甲事'])
  // 未知嵌套字段里的纯文本同样不丢（归 unknown + 警告）
  const nested = transformLegacyRestore(fakeStorage(),
    snapshotWith({ custom: '[重要] 自定义事' }), { replace: true })
  assert.deepEqual(coreOf(nested.restored, 'assistant-unknown').records.map(r => r.text),
    ['[重要] 自定义事'])
})

test('P1-1 快照：[私密] 单独认，升 L3 不丢不降级', () => {
  const one = transformLegacyRestore(fakeStorage(), snapshotWith('[私密] 私密约定事'), { replace: true })
  const core = coreOf(one.restored, 'assistant-a')
  assert.deepEqual(core.records.map(r => [r.text, r.level]), [['私密约定事', 'L3']])
  assert.doesNotMatch(C.sessionStartContext(core), /私密约定/)
  // 数组行 / 行对象 / 标记后 JSON / 未知字段，四路同口径
  const rows = transformLegacyRestore(fakeStorage(),
    snapshotWith(['[私密] 私密行事', '[重要] 普通行事']), { replace: true })
  assert.deepEqual(coreOf(rows.restored, 'assistant-a').records.map(r => [r.text, r.level]),
    [['私密行事', 'L3'], ['[重要] 普通行事', 'L1']])
  const rowObj = transformLegacyRestore(fakeStorage(),
    snapshotWith([{ content: '[私密] 私密行对象事' }]), { replace: true })
  assert.deepEqual(coreOf(rowObj.restored, 'assistant-a').records.map(r => [r.text, r.level]),
    [['私密行对象事', 'L3']])
  const markedJson = transformLegacyRestore(fakeStorage(),
    snapshotWith('[私密] {"content":"私密JSON事"}'), { replace: true })
  assert.deepEqual(coreOf(markedJson.restored, 'assistant-a').records.map(r => [r.text, r.level]),
    [['私密JSON事', 'L3']])
  const nested = transformLegacyRestore(fakeStorage(),
    snapshotWith({ custom: '[私密] 私密自定义事' }), { replace: true })
  assert.deepEqual(coreOf(nested.restored, 'assistant-unknown').records.map(r => [r.text, r.level]),
    [['私密自定义事', 'L3']])
})

test('P1-1 快照：真 JSON 形态解析不出仍整段丢弃+警告，不原文 L1 落库', () => {
  for (const bad of [
    '[{"content":"私密坏事","level":"L3"}',
    '{"content":"私密坏事","level":"L3"',
    'Memories: [{content:私密坏事,level:L3}]',
    '"content": "私密坏事", "level": "L3"',
    '["私密坏事",',
  ]) {
    const { restored, report } = transformLegacyRestore(fakeStorage(), snapshotWith(bad), { replace: true })
    // [{"content":...} 缺 ] 时内嵌对象段可抢救为 L3；其余不得出现 L1 原文
    const cores = Object.entries(restored).filter(([k]) => k.startsWith('ai-home.memoryCore.'))
      .map(([, v]) => JSON.parse(v))
    for (const core of cores) for (const r of core.records)
      assert.equal(r.level, 'L3', bad + ' 不降级: ' + r.text)
    assert.ok(!cores.some(c => c.records.some(r => r.text.includes('"level"') || r.text.includes('"content"'))),
      bad + ' JSON 原文不当正文')
    if (!cores.some(c => c.records.length))
      assert.ok(report.warnings.some(w => w.includes('未抢救')), bad + ' 明示警告: ' + report.warnings.join('|'))
  }
})

test('P1-1 中期摘要/画像字符串行同口径', () => {
  assert.deepEqual(
    C.summariesFromLegacyMidTerm(['[重要] 摘要事', '[私密] 私密摘要', '{备注} 备注摘要', '"引号摘要"他说']),
    [{ text: '[重要] 摘要事' }, { text: '私密摘要', level: 'L3' },
     { text: '{备注} 备注摘要' }, { text: '"引号摘要"他说' }])
  assert.deepEqual(
    C.traitsFromLegacyProfile(['[2026-12-25] 画像事', '[私密] 私密画像']),
    [{ text: '[2026-12-25] 画像事' }, { text: '私密画像', level: 'L3' }])
  // 真 JSON 碎片行仍丢
  assert.deepEqual(C.summariesFromLegacyMidTerm(['{"content":"私密坏事","level":"L3"']), [])
})

test('P1-1 harvest：[重要]/[日期]/引号/{备注} 开头行不被行碎片守卫丢', () => {
  for (const text of PLAIN)
    assert.deepEqual(C.parseLatentHarvest([text]).map(r => [r.text, r.level]), [[text, 'L1']], text)
  assert.deepEqual(C.parseLatentHarvest([PLAIN.join('\n')]).map(r => r.text), PLAIN)
  assert.deepEqual(
    C.parseLatentHarvest(['- [重要] 甲事\n- [2026-12-25] 乙事\n- {备注} 丙事\n- "丁事"他说'])
      .map(r => r.text),
    ['[重要] 甲事', '[2026-12-25] 乙事', '{备注} 丙事', '"丁事"他说'])
  // 无 id 行对象多行正文逐行保留；带 id 整条保留
  assert.deepEqual(
    C.parseLatentHarvest([{ records: [{ text: '[重要] 甲事\n[2026-12-25] 乙事' }] }]).map(r => r.text),
    ['[重要] 甲事', '[2026-12-25] 乙事'])
  assert.deepEqual(
    C.parseLatentHarvest([{ records: [{ id: 'r1', text: '[重要] 甲事\n[2026-12-25] 乙事' }] }]).map(r => r.text),
    ['[重要] 甲事\n[2026-12-25] 乙事'])
  // 标签 + JSON 段：标签不单独成条
  assert.deepEqual(C.parseLatentHarvest(['[重要] [{"content":"标签后甲事"}]']).map(r => r.text),
    ['标签后甲事'])
})

test('P1-1 harvest：[私密] 单独认升 L3，真 JSON 碎片行仍丢', () => {
  assert.deepEqual(C.parseLatentHarvest(['[私密] 私密约定事']).map(r => [r.text, r.level]),
    [['私密约定事', 'L3']])
  assert.deepEqual(
    C.parseLatentHarvest(['- [私密] 私密甲事\n- [重要] 普通乙事']).map(r => [r.text, r.level]),
    [['私密甲事', 'L3'], ['[重要] 普通乙事', 'L1']])
  // 整块标记：后续行同属私密块，不降 L1
  const block = C.parseLatentHarvest(['[私密] 私密整块事\n后续行'])
  assert.ok(block.length && block.every(r => r.level === 'L3'), JSON.stringify(block))
  assert.deepEqual(C.parseLatentHarvest([{ records: [{ text: '[私密] 私密行对象事' }] }])
    .map(r => [r.text, r.level]), [['私密行对象事', 'L3']])
  // bullet 多行行对象逐行判定，普通行不被整批染 L3
  assert.deepEqual(
    C.parseLatentHarvest([{ records: [{ text: '- [私密] 私密甲事\n- [重要] 普通乙事' }] }])
      .map(r => [r.text, r.level]),
    [['私密甲事', 'L3'], ['[重要] 普通乙事', 'L1']])
  assert.deepEqual(C.parseLatentHarvest(['[私密] {"content":"私密JSON事"}']).map(r => [r.text, r.level]),
    [['私密JSON事', 'L3']])
  // 真 JSON 碎片：键值行 / 残段 / 数组字符串元素残段不当 L1 正文
  assert.deepEqual(C.parseLatentHarvest(['{\n"content": "私密碎片事",\n"level": "L3"']), [])
  assert.deepEqual(C.parseLatentHarvest(['"content": "私密碎片事"']), [])
  assert.deepEqual(C.parseLatentHarvest(['[\n"私密碎片事",\n{"level":"L3"}']), [])
  // 缺 ] 的 [{...} 内嵌对象抢救为 L3，不原文落库
  assert.deepEqual(C.parseLatentHarvest(['[{"content":"私密坏事","level":"L3"}'])
    .map(r => [r.text, r.level]), [['私密坏事', 'L3']])
})

test('P1-2 行内 person 只认 knownPeople/assistant-*/名字映射，其余归当前人或 unknown+警告', () => {
  // 当前人上下文：未知 person 不 invent、不改派，归当前人 + 警告
  const inContext = transformLegacyRestore(fakeStorage(),
    snapshotWith([{ content: '甲事', person: 'foo' }]), { replace: true })
  assert.deepEqual(coreOf(inContext.restored, 'assistant-a').records.map(r => r.text), ['甲事'])
  assert.ok(!inContext.restored['ai-home.memoryCore.foo'], '不 invent foo')
  assert.ok(inContext.report.warnings.some(w => w.includes('foo') && w.includes('assistant-a')),
    inContext.report.warnings.join('|'))
  // 无当前人：归 unknown + 警告
  const top = transformLegacyRestore(fakeStorage(), {}, { replace: true,
    memoryBackup: [{ content: '顶层事', person: 'foo' }] })
  assert.deepEqual(coreOf(top.restored, 'assistant-unknown').records.map(r => r.text), ['顶层事'])
  assert.ok(!top.restored['ai-home.memoryCore.foo'])
  assert.ok(top.report.warnings.some(w => w.includes('foo') && w.includes('assistant-unknown')),
    top.report.warnings.join('|'))
  // assistantId/assistant_id 变体同口径，中文名非映射表内不 invent
  for (const row of [{ content: '乙事', assistantId: '张三' }, { content: '丙事', assistant_id: 'bar' }]) {
    const { entries, warnings } = C.collectLegacyMemoryEntries(
      { 'assistant-a': [row] }, { map: true, knownPeople: ['assistant-a'] })
    assert.deepEqual(entries.map(e => e.person), ['assistant-a'], JSON.stringify(row))
    assert.ok(warnings.length, JSON.stringify(row) + ' 警告')
  }
  // __proto__ 不 invent 不污染
  const proto = C.collectLegacyMemoryEntries(
    { 'assistant-a': [{ content: '丁事', person: '__proto__' }] },
    { map: true, knownPeople: ['assistant-a'] })
  assert.deepEqual(proto.entries.map(e => e.person), ['assistant-a'])
  assert.ok(proto.warnings.length)
  assert.equal({}.polluted, undefined)
  // 原型链成员名不冒充名字映射
  for (const name of ['toString', 'constructor', 'hasOwnProperty']) {
    const got = C.collectLegacyMemoryEntries(
      { 'assistant-a': [{ content: '戊事', person: name }] },
      { map: true, knownPeople: ['assistant-a'] })
    assert.deepEqual(got.entries.map(e => e.person), ['assistant-a'], name)
    assert.ok(got.warnings.length, name + ' 警告')
  }
})

test('P1-2 合法行内归属照常改派：assistant-*/名字映射/knownPeople', () => {
  const cases = [
    [{ content: '甲事', person: 'assistant-b' }, 'assistant-b'],
    [{ content: '乙事', person: 'assistant-removed' }, 'assistant-removed'],
    [{ content: '丙事', person: '晏未晞' }, 'assistant-yanweixi'],
    [{ content: '丁事', assistantId: '言朔' }, 'assistant-yanshuo'],
    [{ content: '戊事', person: 'custom-id' }, 'custom-id'],
  ]
  for (const [row, person] of cases) {
    const { entries, warnings } = C.collectLegacyMemoryEntries(
      { 'assistant-a': [row] }, { map: true, knownPeople: ['assistant-a', 'custom-id'] })
    assert.deepEqual(entries.map(e => e.person), [person], JSON.stringify(row))
    assert.deepEqual(warnings, [], JSON.stringify(row) + ' 不误报')
  }
  // 空 person 归当前人不警告
  const empty = C.collectLegacyMemoryEntries(
    { 'assistant-a': [{ content: '己事', person: '' }] }, { map: true, knownPeople: ['assistant-a'] })
  assert.deepEqual(empty.entries.map(e => e.person), ['assistant-a'])
  assert.deepEqual(empty.warnings, [])
})
