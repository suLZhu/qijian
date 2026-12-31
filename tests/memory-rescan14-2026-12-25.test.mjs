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
const coll = v => C.collectLegacyMemoryEntries(v,
  { person: 'assistant-a', knownPeople: ['assistant-a'] })
  .entries.map(e => [e.row.text ?? e.row.content, e.row.level || 'L1'])
const harv = v => C.parseLatentHarvest([v]).map(r => [r.text, r.level])
const summ = v => C.summariesFromLegacyMidTerm([v]).map(r => [r.text, r.level || 'L1'])
const sessionHas = (value, needle) => {
  const snap = { 'ai-home.local.state': JSON.stringify({ memory: { 'assistant-a': value } }) }
  const { restored } = transformLegacyRestore(fakeStorage(), snap, { replace: true })
  const core = JSON.parse(restored['ai-home.memoryCore.assistant-a'])
  return C.sessionStartContext(core, 'assistant-a').includes(needle)
}

test('P1-1 强调/裸标签标记统一升 L3 不丢不泄漏', () => {
  for (const m of ['**私密**', '__私密__', '`私密`', '*私密*', '_私密_',
    '**私密**：', '私密：', 'L3：', 'L3']) {
    const v = '普通甲事\n- ' + m + ' 私密乙事'
    assert.deepEqual(coll(v), [['普通甲事', 'L1'], ['私密乙事', 'L3']], m)
    assert.deepEqual(harv(v), [['普通甲事', 'L1'], ['私密乙事', 'L3']], m + ' harvest')
    assert.equal(sessionHas(v, '私密乙事'), false, m + ' session')
  }
  assert.deepEqual(coll('普通甲事\n私密：私密乙事'),
    [['普通甲事', 'L1'], ['私密乙事', 'L3']])
  assert.deepEqual(coll('普通甲事\nL3 私密乙事'),
    [['普通甲事', 'L1'], ['私密乙事', 'L3']])
})

test('P1-2/3/4 相对日期/章节裸词/标签字符集双向', () => {
  const prefixes = ['下周', '上周', '本周', '下星期', '周末', '礼拜五', '礼拜天',
    '三天后', '两天前', '一周后', '月底', '月初', '年底', '明年12月25日',
    '农历正月初五', '3:30pm', '3:30 PM', 'Dec 25', 'December 25',
    '序章', '番外', '番外篇', '前言', '后记', '尾声', '外传',
    'Volume 1', 'Episode 1',
    '备注【重要】：', '备注《重要》：', '备注[重要]：', '备注，重要：',
    '备注、重要：', '备注+重要：', '备注#1：', '备注（重要） - ',
    '_备注_ ', '~备注~ ', '==备注== ', '``备注`` ']
  for (const p of prefixes) {
    const v = '普通甲事\n' + p + '[私密] 私密乙事'
    assert.deepEqual(coll(v), [['普通甲事', 'L1'], ['私密乙事', 'L3']], p + ' 前缀')
    const got = coll('-[私密] 私密甲事\n私密续行\n' + p +
      (/[\s：]$/.test(p) ? '' : ' ') + '普通乙事')
    assert.ok(got.some(r => r[1] === 'L1' && r[0].includes('普通乙事')),
      p + ' 普通行不染 ' + JSON.stringify(got))
  }
  assert.deepEqual(coll('-[私密] 私密甲事\n私密续行\nQ1 普通乙事'),
    [['私密甲事\n私密续行', 'L3'], ['普通乙事', 'L1']])
})

test('P1-5 对话续行不误切，普通标签仍结束', () => {
  for (const line of ['他说：续行细节', '他问：续行细节', '晏未晞说：续行细节',
    '他昨天晚上跟我说了一件事：续行细节', '他 - 续行细节', '他说 - 续行细节',
    '[5]续行细节']) {
    const v = '-[私密] 私密甲事\n' + line
    assert.ok(!coll(v).some(r => r[1] === 'L1'), line + ' ' + JSON.stringify(coll(v)))
    assert.equal(sessionHas(v, '续行细节'), false, line + ' session')
  }
  for (const line of ['备注：普通乙事', 'Important note: 普通乙事', '记录 - 普通乙事']) {
    const got = coll('-[私密] 私密甲事\n私密续行\n' + line)
    assert.ok(got.some(r => r[1] === 'L1' && r[0].includes('普通乙事')), line)
  }
})

test('P1-6 字段提及不丢，内嵌 JSON 等级不误读', () => {
  for (const v of ['普通甲事\nlevel: L3 普通乙事',
    '普通甲事\nprivacyLevel: L3 普通乙事', '普通甲事\nlevel=L3 普通乙事',
    '普通甲事\n他说 level: L3 是等级']) {
    const got = coll(v)
    assert.ok(got.length && !got.some(r => r[1] === 'L3'), v + ' ' + JSON.stringify(got))
    assert.ok(summ(v).length, v + ' summaries 不整丢')
  }
  for (const v of ['{"level":"L3","text":"私密乙事"} 普通丙事',
    '[{"level":"L3","text":"私密乙事"}] 普通丙事']) {
    const got = coll(v)
    assert.ok(got.some(r => r[1] === 'L1' && r[0].includes('普通丙事')), v)
    assert.ok(got.some(r => r[1] === 'L3' && r[0].includes('私密乙事')), v)
    assert.ok(summ(v).some(r => r[1] === 'L1' && r[0].includes('普通丙事')), v + ' summ')
    assert.equal(sessionHas(v, '私密乙事'), false, v + ' session')
  }
  assert.deepEqual(coll('["L3"] 普通乙事'), [['["L3"] 普通乙事', 'L1']])
  assert.deepEqual(coll('他提到[私密]这个词很好'), [['他提到[私密]这个词很好', 'L1']])
})

test('P1-7 未闭合括号不假死', () => {
  for (const v of ['['.repeat(64000) + '私密', '{'.repeat(16000) + '私密',
    '['.repeat(16000) + ']', '备注 - '.repeat(30) + '他提到[私密]这个词']) {
    const t0 = Date.now(); coll(v)
    assert.ok(Date.now() - t0 < 1000, v.slice(0, 8) + ' ' + (Date.now() - t0) + 'ms')
  }
})
