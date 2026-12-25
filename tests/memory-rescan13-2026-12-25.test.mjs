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
const coll = v => C.collectLegacyMemoryEntries(v,
  { person: 'assistant-a', knownPeople: ['assistant-a'] })
const textsLevels = rows => rows.map(r => [r.text ?? r.content, r.level || 'L1'])

test('P1-1 标记变体全族统一升 L3 不丢不泄漏', () => {
  for (const m of ['〔私密〕', '〖私密〗', '«私密»', '‹私密›', '<私密>', '"私密"',
    '“私密”', '【仅自己可见】', '【私密记录】', '(私密记录)', '[高度私密]',
    '[l3]', '[l3_intimate]', '【L3】', '(L3)', '（L3）', '「L3」', '［L3］',
    '{L3}', '[L3记录]', '[L3：]', '[L3-私密]']) {
    const value = '普通甲事\n- ' + m + ' 私密乙事'
    assert.deepEqual(textsLevels(coll(value).entries.map(e => e.row)),
      [['普通甲事', 'L1'], ['私密乙事', 'L3']], m + ' collect')
    assert.deepEqual(C.parseLatentHarvest([value]).map(r => [r.text, r.level]),
      [['普通甲事', 'L1'], ['私密乙事', 'L3']], m + ' harvest')
    assert.deepEqual(C.summariesFromLegacyMidTerm([value]),
      [{ text: '普通甲事' }, { text: '私密乙事', level: 'L3' }], m + ' summaries')
    const { restored } = transformLegacyRestore(fakeStorage(), snapshotWith(value), { replace: true })
    assert.deepEqual(coreOf(restored, 'assistant-a').records.map(r => [r.text, r.level]),
      [['普通甲事', 'L1'], ['私密乙事', 'L3']], m + ' snapshot')
    assert.doesNotMatch(C.sessionStartContext(coreOf(restored, 'assistant-a')), /私密乙事/, m)
    assert.equal(C.levelOfLegacy({ text: '普通', summary: m + ' 私密摘要' }), 'L3', m)
  }
})

test('P1-2/3 日期时间/强调引号标签/章节结构前缀后 [私密] 不泄漏', () => {
  const prefixes = ['12月25号 ', '25号 ', '12月25 ', '2026年12月 ',
    '2026年12月25号晚上 ', '下周五 ', '上周五 ', '本周五 ', '下个月25日 ',
    '晚上8时30分 ', '8时30分 ', '21:30分 ', '初五 ',
    '**备注** ', '*备注* ', '__备注__ ', '~~备注~~ ', '`备注` ', '"备注" ',
    '“备注” ', "'备注' ", '备注（重要）：', '备注/重要 - ',
    '卷一 ', '篇一 ', '章一 ', '上篇 ', '附录A ', '附录一 ', '第1.5章 ']
  for (const p of prefixes) {
    const value = '普通甲事\n' + p + '[私密] 私密乙事'
    assert.deepEqual(textsLevels(coll(value).entries.map(e => e.row)),
      [['普通甲事', 'L1'], ['私密乙事', 'L3']], value + ' collect')
    assert.deepEqual(C.parseLatentHarvest([value]).map(r => [r.text, r.level]),
      [['普通甲事', 'L1'], ['私密乙事', 'L3']], value + ' harvest')
    assert.deepEqual(C.summariesFromLegacyMidTerm([value]),
      [{ text: '普通甲事' }, { text: '私密乙事', level: 'L3' }], value + ' summaries')
    assert.equal(C.levelOfLegacy({ text: '普通', summary: p + '[私密] 私密摘要' }), 'L3', p)
  }
})

test('P1-4 普通行结束判据与私密侧对称，不染 L3 隐形', () => {
  const ordinaryLines = ['备注 - 普通乙事', '备注—普通乙事', '备注|普通乙事',
    'Important note - 普通乙事', '昨天下午3点 普通乙事', '周五晚上8点 普通乙事',
    '壹、普通乙事', '§1 普通乙事', '1-1 普通乙事', 'A-1 普通乙事',
    '#普通乙事', '##普通乙事', '〔普通乙事', '〖普通乙事', '«普通乙事',
    '‹普通乙事', '{普通乙事', '(普通乙事',
    // 纯引号整行（"普通乙事"/“普通乙事”）复扫15 改判私密续行
    // fail-safe，不再作普通行结束（防“续行细节”泄漏）
    '**备注** 普通乙事', '备注（重要）：普通乙事', '1️⃣ 普通乙事']
  for (const line of ordinaryLines) {
    const cont = '-[私密] 私密甲事\n私密续行\n' + line
    const collected = textsLevels(coll(cont).entries.map(e => e.row))
    assert.equal(collected.length, 2, cont + ' collect 条数')
    assert.deepEqual(collected[0], ['私密甲事\n私密续行', 'L3'], cont + ' collect 私密段')
    assert.equal(collected[1][1], 'L1', cont + ' collect 普通行等级')
    assert.match(collected[1][0], /普通乙事/, cont + ' collect 普通行正文')
    const harvested = C.parseLatentHarvest([cont]).map(r => [r.text, r.level])
    assert.equal(harvested.at(-1)[1], 'L1', cont + ' harvest 普通行等级')
    assert.match(harvested.at(-1)[0], /普通乙事/, cont + ' harvest 普通行正文')
    const summaries = C.summariesFromLegacyMidTerm([cont])
    assert.notEqual(summaries.at(-1).level, 'L3', cont + ' summaries 普通行等级')
    const migrated = C.migrateLegacyToCore({ entries: coll(cont).entries.map(e => e.row) }).state
    assert.match(C.sessionStartContext(migrated), /普通乙事/, cont + ' 普通行可见')
    assert.doesNotMatch(C.sessionStartContext(migrated), /私密甲事/, cont + ' 私密行不带出')
  }
})

test('P1-5 正文提及 L3/字段名/标量字符串数组不整条丢失；内嵌对象段外正文保留', () => {
  for (const value of ['普通甲事\n他说[L3]是等级', '普通甲事\n他说 L3 是等级',
    '普通甲事\nprivacyLevel 是字段名', '普通甲事\n["引用"] 普通乙事']) {
    assert.deepEqual(textsLevels(coll(value).entries.map(e => e.row)),
      [[value, 'L1']], value + ' collect')
    assert.deepEqual(C.summariesFromLegacyMidTerm([value]), [{ text: value }], value + ' summaries')
    assert.deepEqual(C.traitsFromLegacyProfile([value]), [{ text: value }], value + ' traits')
    assert.ok(C.parseLatentHarvest([value]).every(r => r.level === 'L1'), value + ' harvest')
  }
  const embedded = C.summariesFromLegacyMidTerm(['普通甲事\n[{"x":1}] 普通乙事'])
  assert.deepEqual(embedded.filter(r => r.text).map(r => r.text), ['普通甲事', '普通乙事'])
  const migrated = C.migrateLegacyToCore({
    entries: C.summariesFromLegacyMidTerm(['普通甲事\n[{"x":1}] 普通乙事']),
  }).state
  assert.deepEqual(migrated.records.map(r => r.text), ['普通甲事', '普通乙事'])
  assert.deepEqual(C.summariesFromLegacyMidTerm(['-[私密] 私密甲事\n["引用"] 普通乙事']),
    [{ text: '私密甲事', level: 'L3' }, { text: '["引用"] 普通乙事' }])
})

test('P1-6 结构前缀扫描确定性无回溯：面包屑标签提及不拖死', () => {
  for (const value of [
    '备注 - '.repeat(30) + '普通[私密] 私密乙事',
    'note - '.repeat(30) + '普通[私密] 私密乙事',
    '备注：'.repeat(30) + '普通[私密] 私密乙事',
    '1. '.repeat(20) + '普通[私密] 私密乙事',
  ]) {
    const started = Date.now()
    const collected = coll(value)
    assert.ok(Date.now() - started < 1000, value.slice(0, 24) + ' collect 耗时')
    assert.ok(collected.entries.length >= 1, value.slice(0, 24) + ' 不丢')
  }
})
