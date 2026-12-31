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
  const st = C.normalizeMemoryState({ records: [{ id: 'r1', text: v, level: 'L1' }] })
  assert.equal(st.records[0].level, 'L3', name + ' normalize')
  assert.equal(C.appendRecord(C.blankMemoryState(), { text: v }).record.level,
    'L3', name + ' append')
}

test('P1-1 裸标记修饰/引出语/分隔符/编号粘连相邻族', () => {
  for (const m of ['特别私密：', '十分私密：', '极其私密：', '相当私密：',
    '格外私密：', '尤其私密：', '最私密：', '更私密：', '接下来是私密记录：',
    '如下是私密记录：', '此为私密记录：', '这条是私密记录：', '该条为私密：',
    '以下皆为私密：', '下面这条私密：', '私密，', '私密！', '私密？',
    '私密·', '私密～', '私密＃', '私密...'])
    noLeak('bare ' + m, '普通甲事\n- ' + m + ' 私密乙事')
  for (const p of ['①', '[1]', '【1】'])
    noLeak('number ' + p, '普通甲事\n' + p + '私密：私密乙事')
})

test('P1-2 时间/章节构词相邻族双向', () => {
  for (const p of ['那阵子', '那会儿', '这会儿', '那时候', '这时候',
    '前些日子', '近些天', '近些日子', '过些天', '过些日子', '没多久前',
    '前不久', '不久之前', '不久之后', '两个多月前', '一个星期前',
    '两个星期前', '这个月末', '本月末', '夜深时分', '月中', '年中', '季末',
    '这两天里', '那段时间里', '前阵子时', '序篇', '序卷', '终卷', '首卷',
    '末卷', '尾卷', '最终回', '尾回', '首回', '末回', '前篇', '后篇',
    '前传', '后传', '章节', '篇章', '卷首', '卷末', '章末', '开场',
    '收场', '尾声篇', '序文', '跋文']) {
    noLeak('prefix ' + p, '普通甲事\n' + p + ' [私密] 私密乙事')
    const got = coll('-[私密] 私密甲事\n私密续行\n' + p + ' 普通乙事')
    assert.ok(got.some(r => r[1] === 'L1' && r[0].includes('普通乙事')),
      p + ' 普通行不染 ' + JSON.stringify(got))
  }
})

test('P1-3 包裹带空格续行 + == 高亮', () => {
  for (const line of ['**续行细节** 后续', '「续行细节」 后续',
    '[续行] 后续', '==续行细节==后续', '==续行细节==']) {
    const v = '-[私密] 私密甲事\n' + line
    assert.ok(!coll(v).some(r => r[1] === 'L1'), line)
    assert.equal(sessionHas(v, '续行'), false, line + ' session')
  }
  for (const line of ['**备注** 普通乙事', '==备注== 普通乙事',
    '["引用"] 普通乙事']) {
    const got = coll('-[私密] 私密甲事\n私密续行\n' + line)
    assert.ok(got.some(r => r[1] === 'L1' && r[0].includes('普通乙事')), line)
  }
})

test('P1-4 类别/元标签相邻组不染级', () => {
  for (const w of ['昵称', '称呼', '性别', '年龄', '身份', '角色', '情感',
    '恋爱', '地址', '电话', '微信', '账号', '概述', '简介', '详情', '细节',
    '解释', '分析', '判断', '评价', '感受', '想法', '意见', '建议', '决定',
    '选择', '过程', '经过', '经历', '回忆', '印象', '特点', '特征', '优点',
    '缺点', '需求', '愿望', '梦想', '来源', '方法', '价格', '数量', '程度',
    '范围', '问题', '答案', '方案', '位置', '方向']) {
    const got = coll('-[私密] 私密甲事\n私密续行\n' + w + '：普通乙事')
    assert.ok(got.some(r => r[1] === 'L1' && r[0].includes('普通乙事')), w)
  }
  for (const w of ['Gender', 'Sex', 'Height', 'Weight', 'School', 'Company',
    'Salary', 'Location', 'Birthplace', 'Nationality', 'Religion', 'Children',
    'Parents', 'Siblings', 'Friends', 'Pets', 'Car', 'House', 'Apartment',
    'Bank', 'Insurance']) {
    const got = coll('-[私密] 私密甲事\n私密续行\n' + w + ': 普通乙事')
    assert.ok(got.some(r => r[1] === 'L1' && r[0].includes('普通乙事')), w)
  }
})

test('P1-5 字段名/值相邻族三面统一', () => {
  for (const f of ['viewers', 'viewer', 'shareWith', 'sharedWith',
    'allowedUsers', 'visibleTo', 'ownerOnly', 'isHidden', 'is_hidden',
    'isRestricted', 'visible', 'public', 'shared']) {
    const got = coll('普通甲事\n' + f + ': L3 普通乙事')
    assert.ok(got.length && !got.some(r => r[1] === 'L3'), f)
  }
  for (const v of ['"hidden":true 普通乙事', '"secret":true 普通乙事',
    '"restricted":true 普通乙事', '"is_secret":true 普通乙事',
    '"level3":true 普通乙事', '"visibilityLevel":"private" 普通乙事',
    '"accessLevel":"private" 普通乙事', '"shareWith":"only_me" 普通乙事',
    '"visibleTo":"only_me" 普通乙事']) {
    const got = coll('普通甲事\n' + v)
    assert.ok(got.some(r => r[0].includes('普通甲事')), v + ' 甲事')
    assert.ok(got.some(r => r[1] === 'L1' && r[0].includes('普通乙事')),
      v + ' 乙事 ' + JSON.stringify(got))
  }
  for (const v of ['{"level3":true,"text":"私密乙事"} 普通丙事',
    '{"isHidden":true,"text":"私密乙事"} 普通丙事',
    '{"is_hidden":true,"text":"私密乙事"} 普通丙事',
    '{"isRestricted":true,"text":"私密乙事"} 普通丙事',
    '{"isConfidential":true,"text":"私密乙事"} 普通丙事',
    '{"visible":false,"text":"私密乙事"} 普通丙事',
    '{"isVisible":false,"text":"私密乙事"} 普通丙事',
    '{"public":false,"text":"私密乙事"} 普通丙事',
    '{"shared":false,"text":"私密乙事"} 普通丙事',
    '{"visibility":"hidden","text":"私密乙事"} 普通丙事',
    '{"visibility":"secret","text":"私密乙事"} 普通丙事',
    '{"classification":"secret","text":"私密乙事"} 普通丙事',
    '{"shareWith":"only_me","text":"私密乙事"} 普通丙事',
    '{"visibleTo":"only_me","text":"私密乙事"} 普通丙事',
    '{"scope":"only_me","text":"私密乙事"} 普通丙事'])
    noLeak('embedded ' + v, v)
})

test('P1-6 YAML core面/相邻键/多记录', () => {
  for (const v of ['level: L3\ntext: 私密乙事',
    'privacy: private\ntext: 私密乙事', '等级：L3\n正文：私密乙事',
    '私密等级：L3\n私密乙事', '级别：L3\ntext: 私密乙事',
    '密级：L3\ntext: 私密乙事', '保密等级：L3\ntext: 私密乙事',
    'visibilityLevel: private\ntext: 私密乙事',
    'level: L3 # 私密\ntext: 私密乙事', 'level: L3,\ntext: 私密乙事'])
    noLeak('yaml ' + v, v)
  const multi = coll('- level: L3\n  text: 私密甲事\n- level: L3\n  text: 私密乙事')
  assert.ok(multi.some(r => r[0].includes('私密甲事')), '多记录甲事')
  assert.ok(multi.some(r => r[0].includes('私密乙事')), '多记录乙事')
})

test('P1-7 harvest 复合正文字段/弱正文/信封嵌套', () => {
  for (const f of ['textContent', 'memoryContent', 'noteContent', 'recordText',
    'entryText', 'messageText', 'summaryText', 'detailContent', 'infoText',
    'fullText', 'rawText', 'originalText', 'factText', 'statementText',
    'mainText', 'userText', 'contentBody', 'bodyContent', 'textBody',
    'memoryBody', 'noteBody', 'eventText', 'storyText', 'diaryText',
    'journalText', 'logText', 'insightText', 'preferenceText', 'traitText',
    'headlineText', 'captionText', 'answerText', 'promptText',
    'observationText', 'memoText']) {
    const got = harv('{"level":"L3","' + f + '":"私密乙事"} 普通丙事')
    assert.ok(got.some(r => r[1] === 'L3' && r[0].includes('私密乙事')), f)
  }
  assert.ok(harv('{"level":"L3","title":"标题甲","message":"私密乙事"}')
    .some(r => r[0].includes('私密乙事')), 'title 不堵正文')
  for (const v of ['{"level":"L3","data":{"message":"私密乙事"}}',
    '{"level":"L3","items":[{"message":"私密乙事"}]}'])
    assert.ok(harv(v).some(r => r[1] === 'L3' && r[0].includes('私密乙事')), v)
})

test('P1-8 批量导入墓碑预计算 + 裸标记剥离不吃正文', () => {
  let st = C.blankMemoryState()
  for (let i = 0; i < 1000; i++) {
    const r = C.appendRecord(st, { text: '待销毁记录' + i + '号内容', legacyId: 'dead' + i })
    st = C.cleanupRecord(r.state, r.record.id, { destroy: true }).state
  }
  const rows = Array.from({ length: 1000 },
    (_, i) => ({ text: '新导入内容' + i + '号', legacyId: 'op' + i }))
  const t0 = Date.now()
  const batch = C.appendRecordsBatch(st, rows)
  assert.equal(batch.added, 1000)
  assert.ok(Date.now() - t0 < 2000, '1000墓碑+1000导入 ' + (Date.now() - t0) + 'ms')
  const norm = C.normalizeMemoryState(
    { records: [{ id: 'r1', text: '私密乙事：x', level: 'L3' }] })
  assert.equal(norm.records[0].text, '私密乙事：x')
})
