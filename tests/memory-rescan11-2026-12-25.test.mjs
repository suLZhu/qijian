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
// 原则式判据：[私密] 前方只有结构性前缀（标点/符号/括号标签/
// 编号 token、无正文词）即显式标记，不再逐字形加白名单。
const PRIVATE_PREFIXES = [
  // markdown 标题（含引用/列表内标题、粘连）
  '# ', '## ', '### ', '> # ', '- # ', '#', '##',
  // 任务列表变体（Obsidian 状态 / Unicode 复选框）
  '- [-] ', '- [/] ', '- [!] ', '- [✓] ', '☐ ', '☑ ', '☐', '[-] ', '[/] ',
  // 字母/中文/多级编号
  'a. ', 'A. ', 'i. ', 'iv. ', 'a) ', '一、', '（一）', '甲、', '1.2 ', '1.2. ',
  '第一、', '第1条 ',
  // 冷门结构符号（原 P2 一并关闭）
  '– ', '— ', '→ ', '» ', '▪ ', '● ', '| ', '[^1]: ', '__', '~~', '`', '「', '【', '（',
  '备注：', '12月25日 ', '周五 ',
]

test('P1 结构前缀后 [私密]：快照/collect/harvest/摘要/画像拆行分级不泄漏不丢', () => {
  for (const p of PRIVATE_PREFIXES) {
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
    assert.deepEqual(C.parseLatentHarvest([p + '[私密]私密甲事']).map(r => [r.text, r.level]),
      [['私密甲事', 'L3']], p + ' 单行粘连')
  }
  // 标题私密行不是噪声，不整行丢弃
  assert.equal(C.isLatentNoiseLine('# [私密] 私密甲事'), false)
  assert.equal(C.isLatentNoiseLine('# 普通标题'), true)
})

test('P1 私密上下文普通结构行结束私密段；续行守卫不误切；正文提及不升', () => {
  const ordinaryLines = ['# 普通乙事', '## 普通乙事', '> # 普通乙事', '- # 普通乙事',
    '- [-] 普通乙事', '- [/] 普通乙事', '- [!] 普通乙事', '- [✓] 普通乙事',
    '☐ 普通乙事', '☑ 普通乙事', 'a. 普通乙事', 'A. 普通乙事', 'i. 普通乙事',
    '一、普通乙事', '（一）普通乙事', '甲、普通乙事', '1.2 普通乙事',
    '– 普通乙事', '— 普通乙事', '→ 普通乙事', '» 普通乙事', '▪ 普通乙事',
    '● 普通乙事', '| 普通乙事', '[^1]: 普通乙事']
  for (const line of ordinaryLines) {
    const cont = '-[私密] 私密甲事\n私密续行\n' + line
    assert.deepEqual(textsLevels(coll(cont).entries.map(e => e.row)),
      [['私密甲事\n私密续行', 'L3'], ['普通乙事', 'L1']], cont + ' collect')
    assert.deepEqual(C.summariesFromLegacyMidTerm([cont]),
      [{ text: '私密甲事\n私密续行', level: 'L3' }, { text: '普通乙事' }], cont + ' summaries')
    // harvest 纯标题行按噪声不落库，但仍结束私密段（下条普通行不染 L3）
    if (/^#{1,6} /.test(line)) {
      assert.deepEqual(C.parseLatentHarvest([cont + '\n普通丙事']).map(r => [r.text, r.level]),
        [['私密甲事', 'L3'], ['私密续行', 'L3'], ['普通丙事', 'L1']], cont + ' harvest 标题边界')
    } else {
      assert.deepEqual(C.parseLatentHarvest([cont]).map(r => [r.text, r.level]),
        [['私密甲事', 'L3'], ['私密续行', 'L3'], ['普通乙事', 'L1']], cont + ' harvest')
    }
  }
  // 比较/小数/数字括号续行不是结构行，私密续行不误切成 L1
  for (const line of ['> >5度那晚的事', '> +5度那晚的事', '+ >5度那晚的事',
    '1.5度那晚的事', '- [5]续行内容', '+5度那晚的事', '>5度那晚的事', '++普通续行']) {
    const cont = '-[私密] 私密甲事\n' + line
    assert.deepEqual(C.parseLatentHarvest([cont]).map(r => [r.text, r.level]),
      [['私密甲事', 'L3'], [line, 'L3']], cont + ' harvest 守卫')
    assert.deepEqual(textsLevels(coll(cont).entries.map(e => e.row)),
      [['私密甲事\n' + line, 'L3']], cont + ' collect 守卫')
  }
  // 正文里提及 [私密]（前方有正文词）不是标记：不升 L3、不剥、不拆
  assert.equal(C.levelOfLegacy({ text: '他提到[私密]这个词' }), 'L1')
  assert.deepEqual(C.parseLatentHarvest(['他提到[私密]这个词']).map(r => [r.text, r.level]),
    [['他提到[私密]这个词', 'L1']])
  assert.deepEqual(textsLevels(coll('普通甲事\n他说 [私密] 是标记').entries.map(e => e.row)),
    [['普通甲事\n他说 [私密] 是标记', 'L1']])
  assert.deepEqual(C.summariesFromLegacyMidTerm(['他提到[私密]这个词']),
    [{ text: '他提到[私密]这个词' }])
})

test('P1 summary/currentState/行对象/normalize/migrate/append 结构前缀标记升 L3', () => {
  for (const p of ['# ', '## ', '- [-] ', '☐ ', 'a. ', '一、', '1.2 ']) {
    assert.equal(C.levelOfLegacy({ text: '普通', summary: p + '[私密] 私密摘要' }), 'L3', p)
    assert.equal(C.levelOfLegacy({ text: '普通', currentState: p + '[私密] 私密当下' }), 'L3', p)
    assert.equal(C.parseLatentHarvest(
      [{ records: [{ id: 'r1', text: '普通甲事', summary: p + '[私密] 私密摘要' }] }])[0].level,
      'L3', p + ' harvest summary')
    assert.deepEqual(
      C.parseLatentHarvest([{ records: [{ id: 'r1', text: p + '[私密] 私密甲事\n# 普通乙事' }] }])
        .map(r => [r.id, r.level]), [['r1', 'L3']], p + ' harvest 带 id 整条')
  }
  // 带空格结构前缀保留行结构，纯符号粘连剥净
  const appended = C.appendRecord(null,
    { text: '普通甲事', summary: '# [私密] 私密摘要', level: 'L1' }).record
  assert.deepEqual([appended.level, appended.summary], ['L3', '# 私密摘要'])
  const migrated = C.migrateLegacyToCore({
    entries: [{ text: '普通甲事', summary: 'a. [私密] 私密摘要', currentState: '☐ [私密] 私密当下' }],
  }).state
  assert.deepEqual(migrated.records.map(r => [r.level, r.summary, r.currentState]),
    [['L3', 'a. 私密摘要', '☐ 私密当下']])
  assert.doesNotMatch(C.sessionStartContext(migrated), /私密/)
  const normalized = C.normalizeMemoryState({ records: [{
    id: 'r1', text: '普通甲事\n## [私密] 私密乙事', level: 'L1', summary: '- [-] [私密] 私密摘要',
  }], notes: [{ id: 'n1', text: '一、[私密] 私密便条', level: 'L1' }] })
  assert.deepEqual([normalized.records[0].level, normalized.notes[0].level], ['L3', 'L3'])
  assert.doesNotMatch(JSON.stringify(normalized), /\[私密\]/)
  assert.doesNotMatch(C.sessionStartContext(normalized), /私密/)
})
