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
// markdown 前缀：+ 列表 / > 引用（含嵌套、引用内列表）/ 任务列表，
// 带空格与粘连两种形态，前缀后 [私密] 都是显式标记。
const PRIVATE_PREFIXES = ['+ ', '+', '> ', '>', '>> ', '>>', '> > ', '> - ', '>- ',
  '> + ', '>+ ', '+ > ', '  + ', '  > ',
  '- [ ] ', '- [x] ', '- [X] ', '- [ ]', '-[ ] ', '-[ ]',
  '+ [ ] ', '* [x] ', '> - [ ] ', '1. [ ] ', '[ ] ', '[] ']

test('P1 +/>/任务列表前缀后 [私密]：快照/collect/harvest/摘要/画像拆行分级不泄漏', () => {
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
    // 单行 / 标记后无空格粘连 / 冒号
    assert.deepEqual(C.parseLatentHarvest([p + '[私密]私密甲事']).map(r => [r.text, r.level]),
      [['私密甲事', 'L3']], p + ' 单行粘连')
    assert.deepEqual(textsLevels(coll(p + '[私密]：私密甲事').entries.map(e => e.row)),
      [['私密甲事', 'L3']], p + ' 冒号')
  }
})

test('P1 私密上下文普通 +/>/任务项结束私密段；续行守卫不误切；普通行首不剥不误杀', () => {
  const ordinaryLines = ['+ 普通乙事', '+普通乙事', '> 普通乙事', '>普通乙事',
    '>> 普通乙事', '> - 普通乙事', '- [ ] 普通乙事', '- [x]普通乙事',
    '+ [ ] 普通乙事', '> - [ ] 普通乙事', '1. [ ] 普通乙事']
  for (const line of ordinaryLines) {
    const cont = '-[私密] 私密甲事\n私密续行\n' + line
    assert.deepEqual(C.parseLatentHarvest([cont]).map(r => [r.text, r.level]),
      [['私密甲事', 'L3'], ['私密续行', 'L3'], ['普通乙事', 'L1']], cont + ' harvest')
    assert.deepEqual(textsLevels(coll(cont).entries.map(e => e.row)),
      [['私密甲事\n私密续行', 'L3'], ['普通乙事', 'L1']], cont + ' collect')
    assert.deepEqual(C.summariesFromLegacyMidTerm([cont]),
      [{ text: '私密甲事\n私密续行', level: 'L3' }, { text: '普通乙事' }], cont + ' summaries')
  }
  // +5度/>5 比较行、++ 强调行不是列表项，私密续行不误切成 L1
  for (const line of ['+5度那晚的事', '>5度那晚的事', '++普通续行']) {
    const cont = '-[私密] 私密甲事\n' + line
    assert.deepEqual(C.parseLatentHarvest([cont]).map(r => [r.text, r.level]),
      [['私密甲事', 'L3'], [line, 'L3']], cont + ' harvest 守卫')
    assert.deepEqual(textsLevels(coll(cont).entries.map(e => e.row)),
      [['私密甲事\n' + line, 'L3']], cont + ' collect 守卫')
  }
  // 无私密标记的普通 +/> 行首不剥不误杀（collect/harvest/摘要原样）
  for (const line of ['+ 普通甲事', '> 普通甲事', '+普通甲事', '>普通甲事', '> - 普通甲事']) {
    assert.deepEqual(textsLevels(coll(line).entries.map(e => e.row)), [[line, 'L1']], line + ' collect')
    assert.deepEqual(C.parseLatentHarvest([line]).map(r => [r.text, r.level]), [[line, 'L1']], line + ' harvest')
    assert.deepEqual(C.summariesFromLegacyMidTerm([line]), [{ text: line }], line + ' summaries')
  }
  // 普通任务行 collect 原样保留
  assert.deepEqual(textsLevels(coll('- [ ] 普通甲事').entries.map(e => e.row)),
    [['- [ ] 普通甲事', 'L1']])
})

test('P1 summary/currentState/行对象/带 id/normalize/migrate/append 前缀标记升 L3', () => {
  for (const p of ['+ ', '+', '> ', '>', '- [ ] ', '> - [ ] ']) {
    assert.equal(C.levelOfLegacy({ text: '普通', summary: p + '[私密] 私密摘要' }), 'L3', p)
    assert.equal(C.levelOfLegacy({ text: '普通', currentState: p + '[私密] 私密当下' }), 'L3', p)
    assert.equal(C.parseLatentHarvest(
      [{ records: [{ id: 'r1', text: '普通甲事', summary: p + '[私密] 私密摘要' }] }])[0].level,
      'L3', p + ' harvest summary')
    assert.deepEqual(
      C.parseLatentHarvest([{ records: [{ id: 'r1', text: p + '[私密] 私密甲事\n+ 普通乙事' }] }])
        .map(r => [r.id, r.level]), [['r1', 'L3']], p + ' harvest 带 id 整条')
  }
  // 粘连前缀剥净，带空格前缀保留结构（与 bullet 口径一致）
  assert.deepEqual(
    C.parseLatentHarvest([{ records: [{ id: 'r1', text: '普通甲事', summary: '+[私密] 私密摘要' }] }])
      .map(r => [r.level, r.summary]), [['L3', '私密摘要']])
  assert.deepEqual(
    C.parseLatentHarvest([{ records: [{ id: 'r1', text: '普通甲事', summary: '>[私密] 私密摘要' }] }])
      .map(r => [r.level, r.summary]), [['L3', '私密摘要']])
  assert.deepEqual(
    C.parseLatentHarvest([{ records: [{ id: 'r1', text: '普通甲事', summary: '- [ ] [私密] 私密摘要' }] }])
      .map(r => [r.level, r.summary]), [['L3', '- [ ] 私密摘要']])
  assert.deepEqual(
    textsLevels(coll([{ content: '普通甲事\n> [私密] 私密乙事', summary: '- [ ] [私密] 私密摘要' }])
      .entries.map(e => e.row)),
    [['普通甲事', 'L1'], ['私密乙事', 'L3'], ['私密摘要', 'L3']])
  // 前缀后 JSON 段同样携带 L3
  for (const p of ['+ ', '> ', '- [ ] ']) {
    assert.deepEqual(C.summariesFromLegacyMidTerm([p + '[私密] {"content":"私密摘要"}']),
      [{ content: '私密摘要', level: 'L3' }], p + ' summaries JSON')
    assert.deepEqual(C.parseLatentHarvest([p + '[私密] {"content":"私密甲事"}']).map(r => [r.text, r.level]),
      [['私密甲事', 'L3']], p + ' harvest JSON')
    assert.deepEqual(textsLevels(coll(p + '[私密] {"content":"私密甲事"}').entries.map(e => e.row)),
      [['私密甲事', 'L3']], p + ' collect JSON')
  }
  const days = C.summariesFromLegacyMidTerm({ days: { '2026-12-25': {
    detail: '普通\n+ [私密] 私密日',
    events: [{ text: '普通事件\n> [私密] 私密事件' }, { text: '普通事件二\n- [ ] [私密] 私密事件二' }],
  } } })
  assert.deepEqual(days.map(r => [r.text, r.level || 'L1']),
    [['普通', 'L1'], ['私密日', 'L3'], ['普通事件', 'L1'], ['私密事件', 'L3'],
     ['普通事件二', 'L1'], ['私密事件二', 'L3']])
  const migrated = C.migrateLegacyToCore({
    entries: [{ text: '普通甲事', summary: '+[私密] 私密摘要', currentState: '>[私密] 私密当下' }],
  }).state
  assert.deepEqual(migrated.records.map(r => [r.level, r.summary, r.currentState]),
    [['L3', '私密摘要', '私密当下']])
  assert.doesNotMatch(C.sessionStartContext(migrated), /私密/)
  const normalized = C.normalizeMemoryState({ records: [{
    id: 'r1', text: '普通甲事\n> [私密] 私密乙事', level: 'L1', summary: '- [ ] [私密] 私密摘要',
  }], notes: [{ id: 'n1', text: '+[私密] 私密便条', level: 'L1' }] })
  assert.deepEqual([normalized.records[0].level, normalized.notes[0].level], ['L3', 'L3'])
  assert.doesNotMatch(JSON.stringify(normalized), /\[私密\]/)
  assert.doesNotMatch(C.sessionStartContext(normalized), /私密/)
  const appended = C.appendRecord(null,
    { text: '普通甲事', summary: '> [私密] 私密摘要', level: 'L1' }).record
  assert.deepEqual([appended.level, appended.summary], ['L3', '> 私密摘要'])
})
