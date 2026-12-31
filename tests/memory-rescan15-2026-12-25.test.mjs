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
const noLeak = (name, v, needle = '私密乙事') => {
  for (const [fn, label] of [[coll, 'coll'], [harv, 'harv'], [summ, 'summ']]) {
    const got = fn(v)
    assert.ok(got.length, name + ' ' + label + ' 不整丢')
    assert.ok(!got.some(r => r[1] === 'L1' && r[0].includes(needle)),
      name + ' ' + label + ' 不泄漏 ' + JSON.stringify(got))
  }
  assert.equal(sessionHas(v, needle), false, name + ' session')
}

test('P1-1 裸标记词表统一：后缀/分隔符/复合/全角前置', () => {
  for (const m of ['私密记录：', '私密事项：', '私密内容：', '私密偏好：',
    '亲密边界：', 'L3_intimate：', 'L3_intimate ', '私密 -', '私密 —',
    '私密|', '私密 /', '私密、', 'L3 -', 'L3|', '私密（重要）：',
    '私密【重要】：', 'L3记录：'])
    noLeak('bare ' + m, '普通甲事\n- ' + m + ' 私密乙事')
  noLeak('备注：私密：', '普通甲事\n备注：私密：私密乙事')
  noLeak('等级：L3', '普通甲事\n等级：L3 私密乙事')
  noLeak('L3 - 裸行', 'L3 - 私密乙事')
})

test('P1-2 相对时间/章节词类双向', () => {
  for (const p of ['最近', '刚才', '刚刚', '上次', '这次', '那天', '那天晚上',
    '这天', '某天', '当天', '次日', '翌日', '前一晚', '前几天', '过几天',
    '半年后', '半个月后', '上周末', '这周末', '本月底', '月底前', '明年初',
    '三天之后', '两天之前', '清晨', '午后', '楔子', '引子', '终章', '结尾',
    '开篇', '正文', '大结局', 'Season 1', 'Book 1', 'Act 1', 'Scene 1',
    'Chapter One', 'Part One', '25 Dec', 'S01E01']) {
    noLeak('prefix ' + p, '普通甲事\n' + p + ' [私密] 私密乙事')
    const got = coll('-[私密] 私密甲事\n私密续行\n' + p + ' 普通乙事')
    assert.ok(got.some(r => r[1] === 'L1' && r[0].includes('普通乙事')),
      p + ' 普通行不染 ' + JSON.stringify(got))
  }
})

test('P1-3 说话人/连接词/纯引号续行不误切', () => {
  for (const line of ['言朔：续行细节', '顾惟：续行细节', '小满：续行细节',
    '妈妈：续行细节', '老师：续行细节', '姐姐：续行细节', '言朔 - 续行细节',
    '妈妈 - 续行细节', '接着：续行细节', '于是：续行细节', '结果：续行细节',
    '其实：续行细节', '比如：续行细节', '例如：续行细节',
    '“续行细节”', '「续行细节」']) {
    const v = '-[私密] 私密甲事\n' + line
    assert.ok(!coll(v).some(r => r[1] === 'L1'), line + ' ' + JSON.stringify(coll(v)))
    assert.equal(sessionHas(v, '续行细节'), false, line + ' session')
  }
})

test('P1-4 画像类别标签结束私密段不染级', () => {
  for (const line of ['饮食偏好：普通乙事', '日常习惯：普通乙事',
    '工作计划：普通乙事', '健康状况：普通乙事', '睡眠质量：普通乙事',
    '家庭成员：普通乙事', '个人喜好：普通乙事', '联系方式：普通乙事',
    '饮食偏好 - 普通乙事', '工作计划 - 普通乙事', 'Preferences: 普通乙事',
    'Health: 普通乙事', 'Family: 普通乙事', 'Work plan: 普通乙事',
    'Daily routine: 普通乙事', 'Favorite food: 普通乙事',
    '饮食：普通乙事', '天气：普通乙事', '备注：普通乙事', 'a: 普通乙事']) {
    const got = coll('-[私密] 私密甲事\n私密续行\n' + line)
    assert.ok(got.some(r => r[1] === 'L1' && r[0].includes('普通乙事')),
      line + ' ' + JSON.stringify(got))
  }
})

test('P1-5 字段提及大小写/全角不染，碎片带普通尾不整丢', () => {
  for (const v of ['普通甲事\nLevel: L3 普通乙事', '普通甲事\nLEVEL: L3 普通乙事',
    '普通甲事\nPrivacyLevel: L3 普通乙事', '普通甲事\nlevel： L3 普通乙事',
    '普通甲事\nprivacyLevel： L3 普通乙事', '普通甲事\nlevel：L3 普通乙事']) {
    const got = coll(v)
    assert.ok(got.length && !got.some(r => r[1] === 'L3'), v + ' ' + JSON.stringify(got))
  }
  const v = '普通甲事\n"level": "L3" 普通乙事'
  for (const [fn, label] of [[coll, 'coll'], [summ, 'summ'], [harv, 'harv']]) {
    const got = fn(v)
    assert.ok(got.some(r => r[0].includes('普通甲事')), label + ' 甲事保留')
    assert.ok(got.some(r => r[0].includes('普通乙事')), label + ' 乙事保留')
  }
})

test('P1-6 内嵌对象等级 normalize/append/宽松形同口径', () => {
  const state = C.normalizeMemoryState({ records: [{ id: 'r1',
    text: '{"level":"L3","text":"私密乙事"} 普通丙事', level: 'L1' }] })
  assert.equal(state.records[0].level, 'L3')
  assert.doesNotMatch(C.sessionStartContext(state), /私密乙事/)
  const app = C.appendRecord(C.blankMemoryState(),
    { text: '{"privacyLevel":"L3","text":"私密乙事"} 普通丙事' })
  assert.equal(app.record.level, 'L3')
  for (const v of ["{'level':'L3','text':'私密乙事'} 普通丙事",
    '{level:"L3",text:"私密乙事"} 普通丙事']) {
    noLeak('loose ' + v, v)
    assert.ok(coll(v).some(r => r[1] === 'L1' && r[0].includes('普通丙事')),
      v + ' 普通尾保留')
  }
})
