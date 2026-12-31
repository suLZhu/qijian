import test from 'node:test'
import assert from 'node:assert/strict'
import * as C from '../src/memoryCore.mjs'
import { transformLegacyRestore } from '../src/backupRestore.mjs'
import { importOperitMemories } from '../src/operitImport.mjs'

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

test('P1-1 裸标记修饰/引出语/编号粘连/分隔符', () => {
  for (const m of ['高度私密：', '极度私密：', '非常私密：', '绝对私密：',
    '严格私密：', '高度私密记录：', '以下是私密记录：', '以下为私密内容：',
    '下面是私密记录：', '这是私密记录：', '本条为私密记录：',
    '以下内容为私密：', '私密。', '私密…', '私密~', '私密#'])
    noLeak('bare ' + m, '普通甲事\n- ' + m + ' 私密乙事')
  for (const p of ['1.', '1)', '（1）'])
    noLeak('number ' + p, '普通甲事\n' + p + '私密：私密乙事')
})

test('P1-2 时间/章节组合式双向', () => {
  for (const p of ['这两天', '那几天', '那段时间', '近几天', '近来',
    '最近一段时间', '前阵子', '这阵子', '过段时间', '不久前', '不久后',
    '几天前', '几天后', '数天前', '一个多月前', '上个周末', '下个周末',
    '这个月底', '傍晚时分', '凌晨时分', '深夜时分', '黄昏时分', '午夜时分',
    '正午时分', '黎明时分', '入夜时分', '黄昏', '午夜', '正午', '黎明',
    '清晨时', '傍晚时', '年初时', '年末时', '完结篇', '特别篇', '最终话',
    '尾章', '末章', '首章', '间幕', '幕间', '序', '跋']) {
    noLeak('prefix ' + p, '普通甲事\n' + p + ' [私密] 私密乙事')
    const got = coll('-[私密] 私密甲事\n私密续行\n' + p + ' 普通乙事')
    assert.ok(got.some(r => r[1] === 'L1' && r[0].includes('普通乙事')),
      p + ' 普通行不染 ' + JSON.stringify(got))
  }
})

test('P1-3 强调/引号/括号非整行续行不误切', () => {
  for (const line of ['**续行细节**，他还说了别的',
    '"续行细节"，他还说了别的', '「续行细节」后续', '*续行*后续',
    '`续行`后续', '[续行]后续', '【续行】后续', '（续行）后续',
    '50%续行细节']) {
    const v = '-[私密] 私密甲事\n' + line
    assert.ok(!coll(v).some(r => r[1] === 'L1'), line + ' ' + JSON.stringify(coll(v)))
    assert.equal(sessionHas(v, '续行'), false, line + ' session')
  }
  for (const line of ['**备注** 普通乙事', '[备注] 普通乙事']) {
    const got = coll('-[私密] 私密甲事\n私密续行\n' + line)
    assert.ok(got.some(r => r[1] === 'L1' && r[0].includes('普通乙事')), line)
  }
})

test('P1-4 类别/元标签整组不染级', () => {
  for (const w of ['身高', '体重', '血型', '星座', '生肖', '民族', '婚姻',
    '子女', '父母', '社交', '娱乐', '游戏', '音乐', '电影', '阅读', '穿搭',
    '健身', '通勤', '支出', '存款', '保险', '体检', '用药', '病史', '教育',
    '专业', '学校', '公司', '职位', '薪资', '房租', '车辆', '手机', '邮箱',
    '结论', '要点', '关键', '核心', '主题', '背景', '原因', '进展', '下一步',
    '待办', '提醒', '注意', '补充', '更新', '变化', '现状', '近况', '动态',
    '情况']) {
    const got = coll('-[私密] 私密甲事\n私密续行\n' + w + '：普通乙事')
    assert.ok(got.some(r => r[1] === 'L1' && r[0].includes('普通乙事')),
      w + ' ' + JSON.stringify(got))
  }
  for (const w of ['Name', 'Age', 'Job', 'City', 'Address', 'Phone', 'Email',
    'Birthday', 'Occupation', 'Education', 'Income', 'Hometown', 'Likes',
    'Dislikes', 'Personality', 'Relationship']) {
    const got = coll('-[私密] 私密甲事\n私密续行\n' + w + ': 普通乙事')
    assert.ok(got.some(r => r[1] === 'L1' && r[0].includes('普通乙事')), w)
  }
})

test('P1-5 字段名/值三面统一', () => {
  for (const f of ['scope', 'security', 'audience', 'private', 'secret',
    'confidential', 'sensitive', 'intimate', 'isPrivate', 'protection',
    'sharing', 'permission', 'permissions', 'owner', 'restriction', 'level3']) {
    const got = coll('普通甲事\n' + f + ': L3 普通乙事')
    assert.ok(got.length && !got.some(r => r[1] === 'L3'), f)
  }
  const curly = coll('普通甲事\n“level”：“L3” 普通乙事')
  assert.ok(curly.length && !curly.some(r => r[1] === 'L3'), '弯引号提及不染')
  for (const v of ['"classification":"confidential" 普通乙事',
    '"visibility":"only_me" 普通乙事', '"scope":"L3" 普通乙事',
    '"private":true 普通乙事', '"isPrivate":true 普通乙事']) {
    const got = coll('普通甲事\n' + v)
    assert.ok(got.some(r => r[0].includes('普通甲事')), v + ' 甲事')
    assert.ok(got.some(r => r[1] === 'L1' && r[0].includes('普通乙事')),
      v + ' 乙事 ' + JSON.stringify(got))
  }
  for (const v of ['{"protection":"private","text":"私密乙事"} 普通丙事',
    '{"audience":"private","text":"私密乙事"} 普通丙事',
    '{"sharing":"private","text":"私密乙事"} 普通丙事',
    '{"permission":"private","text":"私密乙事"} 普通丙事',
    '{"restricted":true,"text":"私密乙事"} 普通丙事',
    '{"secret":true,"text":"私密乙事"} 普通丙事',
    '{"hidden":true,"text":"私密乙事"} 普通丙事',
    '{"is_secret":true,"text":"私密乙事"} 普通丙事']) {
    noLeak('embedded ' + v, v)
    const st = C.normalizeMemoryState({ records: [{ id: 'r1', text: v, level: 'L1' }] })
    assert.equal(st.records[0].level, 'L3', v + ' normalize')
  }
})

test('P1-6 YAML 键值行结构化记录', () => {
  for (const v of ['level: L3\ntext: 私密乙事', '- level: L3\n  text: 私密乙事',
    'privacy: private\ntext: 私密乙事', '等级：L3\n正文：私密乙事',
    '隐私等级：L3\n内容：私密乙事', 'text: 私密乙事\nlevel: L3',
    'level: "L3"\ntext: "私密乙事"', '私密等级：L3\n私密乙事'])
    noLeak('yaml ' + v, v)
  const mention = coll('普通甲事\nlevel: L3 普通乙事')
  assert.ok(!mention.some(r => r[1] === 'L3'), '同行提及不染')
})

test('P1-7 harvest 未知正文字段抢救', () => {
  for (const f of ['message', 'entry', 'memo', 'observation', 'info',
    'record', 'log', 'journal', 'diary', 'insight', 'preference', 'trait',
    'headline', 'caption', 'answer', 'prompt', 'event', 'story']) {
    const got = harv('{"level":"L3","' + f + '":"私密乙事"} 普通丙事')
    assert.ok(got.some(r => r[1] === 'L3' && r[0].includes('私密乙事')),
      f + ' ' + JSON.stringify(got))
  }
})

test('P1-8 Operit 批量导入不二次方冻结', () => {
  const storage = fakeStorage()
  const rows = Array.from({ length: 1000 }, (_, i) => ({
    id: 'op' + i, title: '标题' + i, content: '内容' + i,
    createdAt: '2026-12-01T00:00:00Z' }))
  const t0 = Date.now()
  const res = importOperitMemories('a', rows, storage)
  assert.equal(res.added, 1000)
  assert.ok(Date.now() - t0 < 2000, '1000条 ' + (Date.now() - t0) + 'ms')
  assert.deepEqual(importOperitMemories('a', rows.slice(0, 5), storage),
    { added: 0, skipped: 5 })
})
