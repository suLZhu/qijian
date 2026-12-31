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
const BULLETS = ['-', '•', '*', '·']

test('P1-a bullet 无空格粘连 [私密]：快照/collect/harvest/摘要/画像拆行分级不泄漏', () => {
  for (const b of BULLETS) {
    const value = '普通甲事\n' + b + '[私密] 私密乙事'
    const { restored } = transformLegacyRestore(fakeStorage(), snapshotWith(value), { replace: true })
    assert.deepEqual(coreOf(restored, 'assistant-a').records.map(r => [r.text, r.level]),
      [['普通甲事', 'L1'], ['私密乙事', 'L3']], value)
    assert.doesNotMatch(C.sessionStartContext(coreOf(restored, 'assistant-a')), /私密乙事/, value)
    assert.deepEqual(textsLevels(coll(value).entries.map(e => e.row)),
      [['普通甲事', 'L1'], ['私密乙事', 'L3']], value + ' collect')
    assert.deepEqual(C.parseLatentHarvest([value]).map(r => [r.text, r.level]),
      [['普通甲事', 'L1'], ['私密乙事', 'L3']], value + ' harvest')
    assert.deepEqual(C.summariesFromLegacyMidTerm([value]),
      [{ text: '普通甲事' }, { text: '私密乙事', level: 'L3' }], value + ' summaries')
    assert.deepEqual(C.traitsFromLegacyProfile([value]),
      [{ text: '普通甲事' }, { text: '私密乙事', level: 'L3' }], value + ' traits')
    // 单行粘连 / 标记后无空格 / 冒号 / 缩进
    assert.deepEqual(C.parseLatentHarvest([b + '[私密]私密甲事']).map(r => [r.text, r.level]),
      [['私密甲事', 'L3']], b + ' 单行粘连')
    assert.deepEqual(textsLevels(coll('  ' + b + '[私密]：私密甲事').entries.map(e => e.row)),
      [['私密甲事', 'L3']], b + ' 缩进冒号')
    // 私密续行继承 L3，普通粘连列表项结束私密段不染 L3
    const cont = b + '[私密] 私密甲事\n私密续行\n' + b + '普通乙事'
    assert.deepEqual(C.parseLatentHarvest([cont]).map(r => [r.text, r.level]),
      [['私密甲事', 'L3'], ['私密续行', 'L3'], ['普通乙事', 'L1']], cont + ' harvest 续行')
    assert.deepEqual(textsLevels(coll(cont).entries.map(e => e.row)),
      [['私密甲事\n私密续行', 'L3'], ['普通乙事', 'L1']], cont + ' collect 续行')
    assert.deepEqual(C.summariesFromLegacyMidTerm([cont]),
      [{ text: '私密甲事\n私密续行', level: 'L3' }, { text: '普通乙事' }], cont + ' summaries 续行')
  }
  // 负数续行不是列表项，不把私密续行误切成 L1；无私密普通行首符号不剥
  assert.deepEqual(C.parseLatentHarvest(['-[私密] 私密甲事\n-5度那晚的事']).map(r => [r.text, r.level]),
    [['私密甲事', 'L3'], ['-5度那晚的事', 'L3']])
  assert.deepEqual(textsLevels(coll('-[私密] 私密甲事\n-5度那晚的事').entries.map(e => e.row)),
    [['私密甲事\n-5度那晚的事', 'L3']])
  assert.deepEqual(C.parseLatentHarvest(['-5度那天去了江边', '*笑* 他说']).map(r => r.text),
    ['-5度那天去了江边', '*笑* 他说'])
  assert.deepEqual(coll('-普通甲事').entries.map(e => e.row.text), ['-普通甲事'])
})

test('P1-a summary/currentState/行对象/带 id/normalize/migrate/append 粘连标记升 L3', () => {
  for (const b of BULLETS) {
    assert.equal(C.levelOfLegacy({ text: '普通', summary: b + '[私密] 私密摘要' }), 'L3', b)
    assert.equal(C.levelOfLegacy({ text: '普通', currentState: b + '[私密] 私密当下' }), 'L3', b)
    assert.deepEqual(
      C.parseLatentHarvest([{ records: [{ id: 'r1', text: '普通甲事', summary: b + '[私密] 私密摘要' }] }])
        .map(r => [r.level, r.summary]), [['L3', '私密摘要']], b + ' harvest summary')
    assert.deepEqual(
      C.parseLatentHarvest([{ records: [{ id: 'r1', text: b + '[私密] 私密甲事\n' + b + '普通乙事' }] }])
        .map(r => [r.id, r.level]), [['r1', 'L3']], b + ' harvest 带 id 整条')
  }
  assert.deepEqual(
    textsLevels(coll([{ content: '普通甲事\n-[私密] 私密乙事', summary: '•[私密] 私密摘要' }])
      .entries.map(e => e.row)),
    [['普通甲事', 'L1'], ['私密乙事', 'L3'], ['私密摘要', 'L3']])
  assert.deepEqual(C.summariesFromLegacyMidTerm(['-[私密] {"content":"私密摘要"}']),
    [{ content: '私密摘要', level: 'L3' }])
  assert.deepEqual(C.parseLatentHarvest(['-[私密] {"content":"私密甲事"}']).map(r => [r.text, r.level]),
    [['私密甲事', 'L3']])
  const days = C.summariesFromLegacyMidTerm({ days: { '2026-12-25': {
    detail: '普通\n·[私密] 私密日', events: [{ text: '普通事件\n*[私密] 私密事件' }],
  } } })
  assert.deepEqual(days.map(r => [r.text, r.level || 'L1']),
    [['普通', 'L1'], ['私密日', 'L3'], ['普通事件', 'L1'], ['私密事件', 'L3']])
  const migrated = C.migrateLegacyToCore({
    entries: [{ text: '普通甲事', summary: '-[私密] 私密摘要', currentState: '•[私密] 私密当下' }],
  }).state
  assert.deepEqual(migrated.records.map(r => [r.level, r.summary, r.currentState]),
    [['L3', '私密摘要', '私密当下']])
  assert.doesNotMatch(C.sessionStartContext(migrated), /私密/)
  const normalized = C.normalizeMemoryState({ records: [{
    id: 'r1', text: '普通甲事\n-[私密] 私密乙事', level: 'L1', summary: '*[私密] 私密摘要',
  }], notes: [{ id: 'n1', text: '·[私密] 私密便条', level: 'L1' }] })
  assert.deepEqual([normalized.records[0].level, normalized.notes[0].level], ['L3', 'L3'])
  assert.doesNotMatch(JSON.stringify(normalized), /\[私密\]/)
  assert.doesNotMatch(C.sessionStartContext(normalized), /私密/)
  const appended = C.appendRecord(null,
    { text: '普通甲事', summary: '-[私密] 私密摘要', level: 'L1' }).record
  assert.deepEqual([appended.level, appended.summary], ['L3', '私密摘要'])
})

test('P1-b 未知正文字段抢救走行内归属：有效 assistantId 不归 unknown，冲突警告', () => {
  for (const value of [
    { customBody: '私密未知正文', assistantId: 'assistant-b', level: 'L3' },
    { custom: { text: '嵌套正文甲事' }, assistantId: 'assistant-b' },
    { custom: '未知字段正文', assistantId: 'assistant-b' },
    { custom: '{"text":"结构正文甲事"}', assistantId: 'assistant-b' },
    { custom: ['数组正文甲事'], assistantId: 'assistant-b' },
  ]) {
    const { entries } = coll(value)
    assert.equal(entries.length, 1, JSON.stringify(value))
    assert.equal(entries[0].person, 'assistant-b', JSON.stringify(value))
  }
  assert.equal(coll({ customBody: '私密未知正文', assistantId: 'assistant-b', level: 'L3' })
    .entries[0].row.level, 'L3')
  // 未知字段多行私密拆行同样按行内归属
  assert.deepEqual(
    coll({ custom: '普通字段\n-[私密] 私密字段', assistantId: 'assistant-b' })
      .entries.map(e => [e.person, e.row.text, e.row.level || 'L1']),
    [['assistant-b', '普通字段', 'L1'], ['assistant-b', '私密字段', 'L3']])
  // 未知 person 不遮蔽有效 assistantId；名字映射同权
  const shadowed = coll({ customBody: '未知正文甲事', person: 'foo', assistantId: 'assistant-b' })
  assert.equal(shadowed.entries[0].person, 'assistant-b')
  assert.ok(shadowed.warnings.some(w => w.includes('foo')))
  assert.equal(coll({ customBody: '未知正文甲事', assistant_id: '晏未晞' }).entries[0].person,
    'assistant-yanweixi')
  // 多个有效冲突：首个可确认者 + 冲突警告
  const conflict = coll({ customBody: '未知正文甲事', person: 'assistant-b', assistantId: 'assistant-c' })
  assert.equal(conflict.entries[0].person, 'assistant-b')
  assert.ok(conflict.warnings.some(w => w.includes('归属冲突')
    && w.includes('assistant-b') && w.includes('assistant-c')), conflict.warnings.join('|'))
  // 全未知仍归 unknown + 警告，不 invent；无归属保持 unknown
  const allUnknown = coll({ customBody: '未知正文甲事', person: 'foo', assistantId: 'bar' })
  assert.equal(allUnknown.entries[0].person, 'assistant-unknown')
  assert.ok(allUnknown.warnings.some(w => w.includes('foo') && w.includes('bar')))
  assert.equal(coll({ customBody: '未知正文甲事' }).entries[0].person, 'assistant-unknown')
  // 嵌入段未知正文 + 行内归属同口径
  const embedded = coll('前缀 {"customBody":"私密未知正文","level":"L3","assistantId":"assistant-b"}')
  assert.deepEqual(embedded.entries.map(e => [e.person, e.row.text, e.row.level || 'L1']),
    [['assistant-a', '前缀', 'L1'], ['assistant-b', '私密未知正文', 'L3']])
})

test('P1-b map 上下文未知正文：快照行形对象与顶层单行不 invent 字段名', () => {
  const { restored, report } = transformLegacyRestore(fakeStorage(),
    snapshotWith({ customBody: '私密未知正文', assistantId: 'assistant-b', level: 'L3' }),
    { replace: true })
  assert.deepEqual(coreOf(restored, 'assistant-b').records.map(r => [r.text, r.level]),
    [['私密未知正文', 'L3']])
  assert.ok(!restored['ai-home.memoryCore.customBody'], '不 invent customBody 人')
  assert.ok(!restored['ai-home.memoryCore.assistant-unknown']
    || !coreOf(restored, 'assistant-unknown').records.length)
  assert.ok(report.warnings.some(w => w.includes('assistant-b')))
  // 顶层 map 单行对象（记忆备份形状）冲突警告同口径
  const top = coll({ customBody: '未知正文甲事', person: 'assistant-b', assistantId: 'assistant-c' },
    { map: true, knownPeople: ['assistant-a'] })
  assert.deepEqual(top.entries.map(e => e.person), ['assistant-b'])
  assert.ok(top.warnings.some(w => w.includes('归属冲突')), top.warnings.join('|'))
  // 真 per-person map 不受影响
  const realMap = coll({ 'assistant-a': [{ content: '甲人事' }], 'assistant-b': [{ content: '乙人事' }] },
    { map: true, knownPeople: ['assistant-a'] })
  assert.deepEqual(realMap.entries.map(e => [e.person, e.row.content]),
    [['assistant-a', '甲人事'], ['assistant-b', '乙人事']])
})
