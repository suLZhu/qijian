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

test('P1-1 Unicode编号/HTML/括号标签/量词/日期时间结构前缀后 [私密] 不泄漏', () => {
  const prefixes = ['１. ', '１２、', 'ａ. ', 'Ａ) ', 'Ⅰ. ', 'ⅰ、', '❶ ', '⑴ ', '⒈ ',
    '¹ ', '². ', '① ', '<b>', '<span>', '<p>', '<br>', '<br/>', '<!--x-->',
    '《备注》', '〈备注〉', '<备注>', 'Important note: ', 'Yan Wei: ', '晏 未 晞：',
    'abcdefghijklm: ', '备注 - ', '备注—', '备注/重要：', '| 备注 | ', '#记录 ',
    '@晏未晞 ', '第一回 ', '第1页 ', '第3天 ', '第2次 ', '第1个 ', '第一名 ',
    '第2晚 ', '其一、', '首先、', 'No 1 ', 'Item 1 ', '第 1 条 ', '第 一 条 ',
    '9点 ', '9点半 ', '晚上8点 ', '上午9点 ', '晚上九点 ', '12月25日晚 ',
    '12月25日晚上 ', '周五晚上 ', '星期五晚上 ', '腊月廿五 ', '昨天 ', '今晚 ']
  for (const p of prefixes) {
    const value = '普通甲事\n' + p + '[私密] 私密乙事'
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
    assert.equal(C.levelOfLegacy({ text: '普通', summary: p + '[私密] 私密摘要' }), 'L3', p)
  }
})

test('P1-2 普通结构行结束私密段不染 L3 隐形；续行守卫不误切', () => {
  // 标签/日期/时间/话题是语义上下文：结束私密段但原文保留；
  // 纯结构符号（编号/任务/符号/HTML/强调）剥净。
  const ordinaryLines = [
    ['备注：普通乙事', '备注：普通乙事'], ['12月25日 普通乙事', '12月25日 普通乙事'],
    ['周五 普通乙事', '周五 普通乙事'], ['__普通乙事', '普通乙事'],
    ['~~普通乙事', '普通乙事'], ['`普通乙事', '普通乙事'],
    ['「普通乙事', '「普通乙事'], ['【普通乙事', '【普通乙事'],
    ['（普通乙事', '（普通乙事'], ['[1] 普通乙事', '[1] 普通乙事'],
    ['[备注] 普通乙事', '[备注] 普通乙事'], ['{备注} 普通乙事', '{备注} 普通乙事'],
    ['「备注」普通乙事', '「备注」普通乙事'], ['【备注】普通乙事', '【备注】普通乙事'],
    ['（备注）普通乙事', '（备注）普通乙事'], ['a: 普通乙事', 'a: 普通乙事'],
    ['一: 普通乙事', '一: 普通乙事'], ['甲: 普通乙事', '甲: 普通乙事'],
    ['2026-12-25 普通乙事', '2026-12-25 普通乙事'], ['12/25 普通乙事', '12/25 普通乙事'],
    ['21:30 普通乙事', '21:30 普通乙事'], ['１. 普通乙事', '普通乙事'],
    ['ａ. 普通乙事', '普通乙事'], ['Ⅰ. 普通乙事', '普通乙事'],
    ['❶ 普通乙事', '普通乙事'], ['✔ 普通乙事', '普通乙事'],
    ['✓ 普通乙事', '普通乙事'], ['★ 普通乙事', '普通乙事'],
    ['◆ 普通乙事', '普通乙事'], ['■ 普通乙事', '普通乙事'],
    ['▲ 普通乙事', '普通乙事'], ['-> 普通乙事', '普通乙事'],
    ['=> 普通乙事', '普通乙事'], ['昨天 普通乙事', '昨天 普通乙事'],
    ['今晚 普通乙事', '今晚 普通乙事'], ['@晏未晞 普通乙事', '@晏未晞 普通乙事'],
    ['#记录 普通乙事', '#记录 普通乙事'], ['🔒 普通乙事', '普通乙事'],
    ['📌 普通乙事', '普通乙事'], ['<b>普通乙事</b>', '普通乙事'],
    ['No 1 普通乙事', '普通乙事'], ['其一、普通乙事', '普通乙事'],
    ['第一回 普通乙事', '普通乙事'],
  ]
  for (const [line, expected] of ordinaryLines) {
    const cont = '-[私密] 私密甲事\n私密续行\n' + line
    assert.deepEqual(textsLevels(coll(cont).entries.map(e => e.row)),
      [['私密甲事\n私密续行', 'L3'], [expected, 'L1']], cont + ' collect')
    assert.deepEqual(C.summariesFromLegacyMidTerm([cont]),
      [{ text: '私密甲事\n私密续行', level: 'L3' }, { text: expected }], cont + ' summaries')
    assert.deepEqual(C.parseLatentHarvest([cont]).map(r => [r.text, r.level]),
      [['私密甲事', 'L3'], ['私密续行', 'L3'], [expected, 'L1']], cont + ' harvest')
    const migrated = C.migrateLegacyToCore({ entries: coll(cont).entries.map(e => e.row) }).state
    assert.match(C.sessionStartContext(migrated), /普通乙事/, cont + ' 普通行可见')
    assert.doesNotMatch(C.sessionStartContext(migrated), /私密甲事/, cont + ' 私密行不带出')
  }
  for (const line of ['> >5度那晚的事', '> +5度那晚的事', '+ >5度那晚的事',
    '1.5度那晚的事', '- [5]续行内容', '+5度那晚的事', '>5度那晚的事',
    '++普通续行', '--普通续行', '**普通续行']) {
    const cont = '-[私密] 私密甲事\n' + line
    assert.deepEqual(C.parseLatentHarvest([cont]).map(r => [r.text, r.level]),
      [['私密甲事', 'L3'], [line, 'L3']], cont + ' harvest 守卫')
    assert.deepEqual(textsLevels(coll(cont).entries.map(e => e.row)),
      [['私密甲事\n' + line, 'L3']], cont + ' collect 守卫')
  }
})

test('P1-3 摘要/画像含 [数字] 引用号不整条丢失', () => {
  assert.deepEqual(C.summariesFromLegacyMidTerm(['普通甲事\n[1] 普通乙事']),
    [{ text: '普通甲事\n[1] 普通乙事' }])
  assert.deepEqual(C.summariesFromLegacyMidTerm(['[2026] 普通乙事']),
    [{ text: '[2026] 普通乙事' }])
  assert.deepEqual(C.summariesFromLegacyMidTerm(['普通甲事 [1] 乙事']),
    [{ text: '普通甲事 [1] 乙事' }])
  assert.deepEqual(C.summariesFromLegacyMidTerm(['[1,2] 普通乙事']),
    [{ text: '[1,2] 普通乙事' }])
  assert.deepEqual(C.traitsFromLegacyProfile(['普通甲事\n[1] 普通乙事']),
    [{ text: '普通甲事\n[1] 普通乙事' }])
  assert.deepEqual(C.summariesFromLegacyMidTerm(['-[私密] 私密甲事\n[1] 普通乙事']),
    [{ text: '私密甲事', level: 'L3' }, { text: '[1] 普通乙事' }])
})

test('P1-4 标记变体跨面统一升 L3：[L3]/全角/括号/空格/感叹/记录/仅自己可见', () => {
  for (const m of ['[L3]', '［私密］', '【私密】', '[ 私密 ]', '[私密!]', '(私密)',
    '（私密）', '「私密」', '[私密记录]', '[仅自己可见]']) {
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
