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
const coll = (v, opts) => C.collectLegacyMemoryEntries(v,
  opts || { person: 'assistant-a', knownPeople: ['assistant-a'] })
const textsLevels = rows => rows.map(r => [r.text ?? r.content, r.level || 'L1'])

test('P1-1 快照/collect：多行第二行/编号/bullet [私密] 拆行分级，普通行不染不漏', () => {
  for (const value of [
    '普通甲事\n[私密] 私密乙事',
    '- 普通甲事\n- [私密] 私密乙事',
    '1. 普通甲事\n2. [私密] 私密乙事',
    '普通甲事\n（2）[私密] 私密乙事',
  ]) {
    const { restored } = transformLegacyRestore(fakeStorage(), snapshotWith(value), { replace: true })
    assert.deepEqual(coreOf(restored, 'assistant-a').records.map(r => [r.text, r.level]),
      [['普通甲事', 'L1'], ['私密乙事', 'L3']], value)
    assert.doesNotMatch(C.sessionStartContext(coreOf(restored, 'assistant-a')), /私密乙事/)
  }
  // 编号单行 / 行对象多行 / 私密续行
  assert.deepEqual(textsLevels(coll('1. [私密] 私密甲事').entries.map(e => e.row)),
    [['私密甲事', 'L3']])
  assert.deepEqual(textsLevels(coll([{ content: '普通甲事\n[私密] 私密乙事' }]).entries.map(e => e.row)),
    [['普通甲事', 'L1'], ['私密乙事', 'L3']])
  assert.deepEqual(textsLevels(coll('- [私密] 私密甲事\n私密续行\n- 普通乙事').entries.map(e => e.row)),
    [['私密甲事\n私密续行', 'L3'], ['普通乙事', 'L1']])
  // 行对象正文拆行 + summary 私密段单独成条
  assert.deepEqual(
    textsLevels(coll([{ content: '普通甲事\n[私密] 私密乙事', summary: '[私密] 私密摘要' }])
      .entries.map(e => e.row)),
    [['普通甲事', 'L1'], ['私密乙事', 'L3'], ['私密摘要', 'L3']])
})

test('P1-1 summary/currentState 带 [私密] 行整条升 L3：level/collect/migrate/normalize/append', () => {
  assert.equal(C.levelOfLegacy({ text: '普通', summary: '[私密] 私密摘要' }), 'L3')
  assert.equal(C.levelOfLegacy({ text: '普通', currentState: '[私密] 私密当下' }), 'L3')
  assert.equal(C.levelOfLegacy({ text: '普通', current_state: '普通当下\n2. [私密] 私密当下' }), 'L3')
  assert.equal(C.levelOfLegacy({ text: '普通\n[私密] 私密' }), 'L3')
  assert.equal(C.levelOfLegacy({ text: '1. [私密] 私密' }), 'L3')
  for (const row of [
    { content: '普通甲事', summary: '[私密] 私密摘要' },
    { content: '普通甲事', currentState: '[私密] 私密当下' },
  ]) {
    const { entries } = coll([row])
    assert.equal(entries[0].row.level, 'L3', JSON.stringify(row))
    assert.doesNotMatch(JSON.stringify(entries[0].row), /\[私密\]/)
  }
  const migrated = C.migrateLegacyToCore({
    entries: [{ text: '普通甲事', summary: '[私密] 私密摘要', currentState: '[私密] 私密当下' }],
  }).state
  assert.deepEqual(migrated.records.map(r => [r.level, r.summary, r.currentState]),
    [['L3', '私密摘要', '私密当下']])
  assert.doesNotMatch(C.sessionStartContext(migrated), /私密/)
  const normalized = C.normalizeMemoryState({ records: [{
    id: 'r1', text: '普通甲事\n[私密] 私密乙事', level: 'L1',
    summary: '[私密] 私密摘要', currentState: '1. [私密] 私密当下',
  }], notes: [{ id: 'n1', text: '普通便条\n[私密] 私密便条', level: 'L1' }],
  threads: [{ id: 't1', text: '1. [私密] 私密线索', level: 'L1' }],
  unresolved: [{ id: 'u1', text: '普通未决\n- [私密] 私密未决', level: 'L1' }] })
  assert.equal(normalized.records[0].level, 'L3')
  assert.doesNotMatch(JSON.stringify(normalized), /\[私密\]/)
  assert.deepEqual([normalized.notes[0].level, normalized.threads[0].level,
    normalized.unresolved[0].level], ['L3', 'L3', 'L3'])
  assert.doesNotMatch(C.sessionStartContext(normalized), /私密/)
  const appended = C.appendRecord(null,
    { text: '普通甲事', summary: '[私密] 私密摘要', level: 'L1' }).record
  assert.deepEqual([appended.level, appended.summary], ['L3', '私密摘要'])
})

test('P1-1 摘要/画像：多行/编号/summary/currentState/days 拆行分级', () => {
  assert.deepEqual(C.summariesFromLegacyMidTerm(['普通摘要\n[私密] 私密摘要']),
    [{ text: '普通摘要' }, { text: '私密摘要', level: 'L3' }])
  assert.deepEqual(C.summariesFromLegacyMidTerm(['1. [私密] 私密摘要', '2、[私密] 私密二']),
    [{ text: '私密摘要', level: 'L3' }, { text: '私密二', level: 'L3' }])
  assert.deepEqual(C.summariesFromLegacyMidTerm([{ text: '普通', summary: '[私密] 私密摘要' }]),
    [{ text: '普通' }, { text: '私密摘要', level: 'L3' }])
  assert.deepEqual(C.summariesFromLegacyMidTerm('[私密] {"content":"私密摘要"}'),
    [{ content: '私密摘要', level: 'L3' }])
  assert.deepEqual(C.summariesFromLegacyMidTerm('普通摘要\n[私密] {"content":"私密摘要"}'),
    [{ text: '普通摘要' }, { content: '私密摘要', level: 'L3' }])
  const days = C.summariesFromLegacyMidTerm({ days: { '2026-12-25': {
    detail: '普通\n[私密] 私密日', highlights: ['普通亮点'],
    events: [{ text: '普通事件\n[私密] 私密事件' }],
  } } })
  assert.deepEqual(days.map(r => [r.text, r.level || 'L1']),
    [['普通', 'L1'], ['私密日', 'L3'], ['普通亮点', 'L1'],
     ['普通事件', 'L1'], ['私密事件', 'L3']])
  assert.deepEqual(C.traitsFromLegacyProfile(['普通画像\n[私密] 私密画像']),
    [{ text: '普通画像' }, { text: '私密画像', level: 'L3' }])
  assert.deepEqual(C.traitsFromLegacyProfile(['（1）[私密] 私密画像']),
    [{ text: '私密画像', level: 'L3' }])
  assert.deepEqual(C.traitsFromLegacyProfile([{ text: '普通画像', currentState: '[私密] 私密当下' }]),
    [{ text: '普通画像' }, { text: '私密当下', level: 'L3' }])
  // 迁移落库：私密摘要/画像进 L3 线索/便条，不进会话上下文
  const migrated = C.migrateLegacyToCore({
    summaries: C.summariesFromLegacyMidTerm(['普通摘要\n[私密] 私密摘要']),
    traits: C.traitsFromLegacyProfile(['普通画像\n[私密] 私密画像']),
  }).state
  assert.deepEqual(migrated.threads.map(t => t.level), ['L1', 'L3'])
  assert.deepEqual(migrated.notes.map(n => n.level), ['L1', 'L3'])
  assert.doesNotMatch(C.sessionStartContext(migrated), /私密/)
})

test('P1-1 harvest：带 id 多行整条升 L3，无 id/编号/续行拆行，summary 标记升 L3', () => {
  assert.deepEqual(
    C.parseLatentHarvest([{ records: [{ id: 'r1', text: '- [私密] 私密甲事\n- 普通乙事' }] }])
      .map(r => [r.id, r.level]), [['r1', 'L3']])
  assert.deepEqual(
    C.parseLatentHarvest([{ records: [{ id: 'r1', text: '普通甲事\n[私密] 私密乙事' }] }])
      .map(r => [r.text, r.level]), [['普通甲事\n私密乙事', 'L3']])
  assert.deepEqual(C.parseLatentHarvest([{ records: [{ text: '1. [私密] 私密甲事' }] }])
    .map(r => [r.text, r.level]), [['私密甲事', 'L3']])
  assert.deepEqual(C.parseLatentHarvest(['- [私密] 私密甲事\n私密续行\n- 普通乙事'])
    .map(r => [r.text, r.level]),
    [['私密甲事', 'L3'], ['私密续行', 'L3'], ['普通乙事', 'L1']])
  assert.deepEqual(
    C.parseLatentHarvest([{ records: [{ id: 'r1', text: '普通甲事', summary: '[私密] 私密摘要' }] }])
      .map(r => [r.level, r.summary]), [['L3', '私密摘要']])
})

test('P1-2 collect 纯文本非记录 JSON 不拆碎，与 harvest 同口径', () => {
  for (const text of [
    '他说 {"foo":"barbaz"} 然后笑了',
    '备注 {"a":1} 普通事在这里',
    '他说 ["甲事","乙事"] 然后笑了',
  ]) {
    const { entries, warnings, unresolved } = coll(text)
    assert.deepEqual(entries.map(e => [e.person, e.row.text]), [['assistant-a', text]], text)
    assert.deepEqual(warnings, [], text)
    assert.equal(unresolved, false, text)
    assert.deepEqual(C.parseLatentHarvest([text]).map(r => r.text), [text], text + ' harvest 同口径')
  }
  // 混合段：非记录 JSON 留在边缘纯文本里，记录段照常抢救
  const mixed = coll('他说 {"foo":"bar"} 然后 {"content":"真事"} 尾巴 {"x":1} 结束')
  assert.deepEqual(mixed.entries.map(e => e.row.text ?? e.row.content),
    ['他说 {"foo":"bar"} 然后', '真事', '尾巴 {"x":1} 结束'])
})

test('P1-2 未知正文字段带 L3 抢救携带等级，不成 L1 unknown', () => {
  for (const value of [
    { customBody: '私密未知正文', level: 'L3' },
    { customBody: '私密未知正文', tags: ['L3'] },
    { level: 'L3', custom: { text: '私密嵌套正文' } },
    { level: 'L3', custom: '私密字段正文' },
    { level: 'L3', custom: '{"text":"私密结构正文"}' },
  ]) {
    const { entries, unresolved } = coll(value)
    assert.equal(entries.length, 1, JSON.stringify(value))
    assert.equal(entries[0].person, 'assistant-unknown', JSON.stringify(value))
    assert.equal(entries[0].row.level, 'L3', JSON.stringify(value))
    assert.equal(unresolved, false, JSON.stringify(value) + ' level 元字段不误报未抢救')
  }
  // 嵌入段未知正文 + L3 同口径
  const embedded = coll('前缀 {"customBody":"私密未知正文","level":"L3"}')
  assert.deepEqual(embedded.entries.map(e => [e.person, e.row.text, e.row.level || 'L1']),
    [['assistant-a', '前缀', 'L1'], ['assistant-unknown', '私密未知正文', 'L3']])
  // 信封 L3 集合条目携带等级；未知字段多行私密拆行
  assert.deepEqual(coll({ level: 'L3', records: [{ text: '私密信封正文' }] })
    .entries.map(e => [e.person, e.row.level]), [['assistant-a', 'L3']])
  assert.deepEqual(textsLevels(coll({ custom: '普通字段\n[私密] 私密字段' }).entries.map(e => e.row)),
    [['普通字段', 'L1'], ['私密字段', 'L3']])
})

test('P1-3 行内归属全字段扫描：有效者不被未知遮蔽，多有效冲突警告', () => {
  const inMap = row => coll({ 'assistant-a': [row] }, { map: true, knownPeople: ['assistant-a'] })
  // 未知 person + 有效 assistantId/assistant_id/personId/ownerId
  for (const row of [
    { content: '甲事', person: 'foo', assistantId: 'assistant-b' },
    { content: '甲事', person: 'foo', assistant_id: '晏未晞' },
    { content: '甲事', person: 'foo', personId: 'bar', ownerId: 'assistant-b' },
  ]) {
    const { entries, warnings } = inMap(row)
    assert.notEqual(entries[0].person, 'assistant-a', JSON.stringify(row))
    assert.notEqual(entries[0].person, 'foo', JSON.stringify(row))
    assert.ok(warnings.some(w => w.includes('foo')), JSON.stringify(row) + ' 未知字段明示')
  }
  assert.equal(inMap({ content: '甲事', person: 'foo', assistantId: 'assistant-b' })
    .entries[0].person, 'assistant-b')
  assert.equal(inMap({ content: '甲事', person: 'foo', assistant_id: '晏未晞' })
    .entries[0].person, 'assistant-yanweixi')
  // 有效 person + 未知 assistantId：用有效者，未知明示
  const validFirst = inMap({ content: '甲事', person: 'assistant-b', assistantId: 'foo' })
  assert.equal(validFirst.entries[0].person, 'assistant-b')
  assert.ok(validFirst.warnings.some(w => w.includes('assistantId=foo')))
  // 多个有效冲突：首个可确认者 + 冲突警告
  const conflict = inMap({ content: '甲事', person: 'assistant-b', assistantId: 'assistant-c' })
  assert.equal(conflict.entries[0].person, 'assistant-b')
  assert.ok(conflict.warnings.some(w => w.includes('归属冲突')
    && w.includes('assistant-b') && w.includes('assistant-c')), conflict.warnings.join('|'))
  // 同一有效归属两种写法不误报冲突；空字段不遮蔽
  const same = inMap({ content: '甲事', person: '晏未晞', assistantId: 'assistant-yanweixi' })
  assert.deepEqual([same.entries[0].person, same.warnings], ['assistant-yanweixi', []])
  assert.equal(inMap({ content: '甲事', person: '', assistantId: 'assistant-b' })
    .entries[0].person, 'assistant-b')
  // 全未知仍归当前人 + 警告，不 invent
  const allUnknown = inMap({ content: '甲事', person: 'foo', assistantId: 'bar' })
  assert.equal(allUnknown.entries[0].person, 'assistant-a')
  assert.ok(allUnknown.warnings.some(w => w.includes('foo') && w.includes('bar')))
  // 信封归属同口径决定集合归属
  const envelope = coll({ person: 'foo', assistantId: 'assistant-b', level: 'L3',
    records: [{ text: '私密信封事' }] })
  assert.deepEqual(envelope.entries.map(e => [e.person, e.row.level]), [['assistant-b', 'L3']])
  assert.ok(envelope.warnings.some(w => w.includes('foo')))
})
