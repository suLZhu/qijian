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

test('P1-1 裸标记短标签原则式+分隔符+前置标点', () => {
  for (const m of ['私密信息：', '私密详情：', '私密笔记：', '私密备忘：',
    '私密档案：', '私密日记：', '私密话题：', '私密对话：', 'L3偏好：',
    'L3信息：', '私密记录内容：', '私密；', '私密=', '私密→', '私密（重要）'])
    noLeak('bare ' + m, '普通甲事\n- ' + m + ' 私密乙事')
  for (const v of ['普通甲事\n备注。私密：私密乙事',
    '普通甲事\n记录、[私密] 私密乙事', '普通甲事\n重要。[私密] 私密乙事',
    '普通甲事\n记录/私密：私密乙事']) noLeak('preceding ' + v, v)
  assert.ok(!coll('私密记录这个词很好').some(r => r[1] === 'L3'), '提及不误升')
})

test('P1-2 时间/章节组合式双向', () => {
  for (const p of ['最近几天', '这几天', '前些天', '这段时间', '前段时间',
    '三天以后', '两天以前', '一周以后', '半年以前', '月底之前', '前一周',
    '前一个月', '上一年', '上个月底', '清晨时分', '午后时分', '序幕',
    '间章', '终幕', '最终章', '番外一', 'Episode One', 'Act One',
    'Scene One', 'Volume One', '25th Dec']) {
    noLeak('prefix ' + p, '普通甲事\n' + p + ' [私密] 私密乙事')
    const got = coll('-[私密] 私密甲事\n私密续行\n' + p + ' 普通乙事')
    assert.ok(got.some(r => r[1] === 'L1' && r[0].includes('普通乙事')),
      p + ' 普通行不染 ' + JSON.stringify(got))
  }
})

test('P1-3 1字说话人/类别子串/ASCII引号/强调整行续行', () => {
  for (const line of ['妈：续行细节', '爸：续行细节', '姐：续行细节',
    '晏：续行细节', '朋友：续行细节', '家人：续行细节', '工作人员：续行细节',
    '家庭医生：续行细节', '生活助理：续行细节', '"续行细节"', "'续行细节'",
    '- "续行细节"', '**续行细节**', '__续行细节__', '*续行细节*',
    '`续行细节`', '~~续行细节~~']) {
    const v = '-[私密] 私密甲事\n' + line
    assert.ok(!coll(v).some(r => r[1] === 'L1'), line + ' ' + JSON.stringify(coll(v)))
    assert.equal(sessionHas(v, '续行细节'), false, line + ' session')
  }
})

test('P1-4 画像类别标签补全不染级', () => {
  for (const line of ['兴趣：普通乙事', '特长：普通乙事', '口味：普通乙事',
    '作息：普通乙事', '起居：普通乙事', '收入：普通乙事', '住所：普通乙事',
    '籍贯：普通乙事', '学历：普通乙事', 'Hobbies: 普通乙事',
    'Interests: 普通乙事', '兴趣 - 普通乙事', '口味 - 普通乙事']) {
    const got = coll('-[私密] 私密甲事\n私密续行\n' + line)
    assert.ok(got.some(r => r[1] === 'L1' && r[0].includes('普通乙事')),
      line + ' ' + JSON.stringify(got))
  }
})

test('P1-5 字段名/值词表统一：提及不染、碎片不整丢', () => {
  for (const f of ['privacy', 'visibility', 'category', 'sensitivity',
    'tier', 'classification']) {
    const got = coll('普通甲事\n' + f + ': L3 普通乙事')
    assert.ok(got.length && !got.some(r => r[1] === 'L3'), f)
  }
  for (const v of ['普通甲事\n"level" : L3 普通乙事',
    "普通甲事\n'level': L3 普通乙事"]) {
    const got = coll(v)
    assert.ok(got.length && !got.some(r => r[1] === 'L3'), v)
  }
  for (const v of ['"privacy": "private" 普通乙事',
    '"visibility": "private" 普通乙事', '"category": "私密" 普通乙事',
    '"sensitivity": "L3" 普通乙事', '"level": 3 普通乙事',
    '"level": "3" 普通乙事', '"tier": 3 普通乙事', '"level"："L3" 普通乙事']) {
    const got = coll('普通甲事\n' + v)
    assert.ok(got.some(r => r[0].includes('普通甲事')), v + ' 甲事')
    assert.ok(got.some(r => r[1] === 'L1' && r[0].includes('普通乙事')),
      v + ' 乙事 ' + JSON.stringify(got))
    assert.ok(harv('普通甲事\n' + v).some(r => r[0].includes('普通乙事')),
      v + ' harvest')
  }
})

test('P1-6 内嵌/宽松对象字段词表统一全口径', () => {
  for (const v of ['{"sensitivity":"L3","text":"私密乙事"} 普通丙事',
    '{"tier":3,"text":"私密乙事"} 普通丙事',
    '{"access":"private","text":"私密乙事"} 普通丙事',
    '{"confidentiality":"private","text":"私密乙事"} 普通丙事',
    '{"scope":"L3","text":"私密乙事"} 普通丙事',
    '{"private":true,"text":"私密乙事"} 普通丙事',
    '{"isPrivate":true,"text":"私密乙事"} 普通丙事',
    "{'sensitivity':'L3','text':'私密乙事'} 普通丙事",
    "{'private':true,'text':'私密乙事'} 普通丙事",
    "{'tier':3,'text':'私密乙事'} 普通丙事",
    '{scope:"L3",text:"私密乙事"} 普通丙事',
    '{\\"level\\":\\"L3\\",\\"text\\":\\"私密乙事\\"} 普通丙事',
    '{"level"："L3","text"："私密乙事"} 普通丙事',
    "{'level':'L3','detail':'私密乙事'} 普通丙事",
    "{'level':'L3','description':'私密乙事'} 普通丙事",
    "{'level':'L3','fact':'私密乙事'} 普通丙事",
    "{'level':'L3','value':'私密乙事'} 普通丙事"]) {
    noLeak('embedded ' + v, v)
    const st = C.normalizeMemoryState({ records: [{ id: 'r1', text: v, level: 'L1' }] })
    assert.equal(st.records[0].level, 'L3', v + ' normalize')
    assert.equal(C.appendRecord(C.blankMemoryState(), { text: v }).record.level,
      'L3', v + ' append')
  }
  noLeak('无引号正文', '{content:私密坏事,level:L3} 普通丙事', '私密坏事')
})
