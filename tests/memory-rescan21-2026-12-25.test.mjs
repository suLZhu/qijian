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
const ordinaryEnds = (name, line) => {
  const got = coll('-[私密] 私密甲事\n私密续行\n' + line)
  assert.ok(got.some(r => r[1] === 'L1' && r[0].includes('普通乙事')),
    name + ' ' + JSON.stringify(got))
}

test('P1-1 布尔字符串/受众值统一表', () => {
  for (const v of ['{"private":"on","text":"私密乙事"} 普通丙事',
    '{"isPrivate":"on","text":"私密乙事"} 普通丙事',
    '{"sensitive":"on","text":"私密乙事"} 普通丙事',
    '{"is_hidden":"on","text":"私密乙事"} 普通丙事',
    '{"visible":"no","text":"私密乙事"} 普通丙事',
    '{"isPublic":"no","text":"私密乙事"} 普通丙事',
    '{"shared":"no","text":"私密乙事"} 普通丙事',
    '{"public":"no","text":"私密乙事"} 普通丙事',
    '{"isShared":"off","text":"私密乙事"} 普通丙事',
    '{"private":"yes","text":"私密乙事"} 普通丙事',
    '{"is_sensitive":"yes","text":"私密乙事"} 普通丙事',
    '{"hidden":"yes","text":"私密乙事"} 普通丙事',
    '{"visibility":"nobody","text":"私密乙事"} 普通丙事',
    '{"audience":"no_one","text":"私密乙事"} 普通丙事',
    '{"visibility":"myself","text":"私密乙事"} 普通丙事',
    '{"sharedWith":"nobody","text":"私密乙事"} 普通丙事',
    '{"visibleUsers":["onlyMe"],"text":"私密乙事"} 普通丙事',
    '{"visibleUsers":["myself"],"text":"私密乙事"} 普通丙事',
    '{"visibleUsers":["owner-only"],"text":"私密乙事"} 普通丙事',
    '{"visibility":"private_only","text":"私密乙事"} 普通丙事',
    '{"visibility":"owner_only","text":"私密乙事"} 普通丙事',
    '{"visibility":"只有自己可见","text":"私密乙事"} 普通丙事',
    '{"visibility":"不对外公开","text":"私密乙事"} 普通丙事',
    '{"audience":"owner","text":"私密乙事"} 普通丙事'])
    noLeak('bool/audience ' + v, v)
})

test('P1-2 YAML 蛇形/引号布尔/中文正文/未知键/tags块', () => {
  for (const v of ['share_with: []\ntext: 私密乙事',
    'shared_with: []\ntext: 私密乙事', 'visible_to: []\ntext: 私密乙事',
    'allowed_users: [me]\ntext: 私密乙事', 'is_public: no\ntext: 私密乙事',
    'private: "yes"\ntext: 私密乙事', 'visible: "no"\ntext: 私密乙事',
    'visibility: 仅自己\ntext: 私密乙事', '可见范围: 仅自己\ntext: 私密乙事',
    '共享范围: 不共享\ntext: 私密乙事', 'level: L3\n记忆: 私密乙事',
    'level: L3\n想法: 私密乙事', 'level: L3\n心情: 私密乙事',
    'level: L3\n梦境: 私密乙事', 'level: L3\n对话: 私密乙事',
    'level: L3\nunknownField: 私密乙事', 'tags:\n - 私密\ntext: 私密乙事'])
    noLeak('yaml ' + v, v)
})

test('P1-3 裸标记单字副词/亲密族', () => {
  for (const m of ['很私密：', '挺私密：', '超私密：', '蛮私密：', '好私密：',
    '这条很私密：', '记下这条私密：', '请记住这条私密：', '注意这条私密：',
    '亲密：', '亲密记录：', '亲密事项：', '亲密偏好：', '成人向：'])
    noLeak('bare ' + m, '普通甲事\n- ' + m + ' 私密乙事')
})

test('P1-4 时间语气尾/叙事/话语引出私密侧', () => {
  for (const p of ['后来呢', '当时啊', '过了一会儿', '隔日', '转天', '回头',
    '事后想想']) {
    noLeak('prefix ' + p, '普通甲事\n' + p + ' [私密] 私密乙事')
    ordinaryEnds('ordinary ' + p, p + ' 普通乙事')
  }
  for (const p of ['话说', '且说', '却说', '再说', '对了', '另外', '还有',
    '补充一句', '顺便一提'])
    noLeak('discourse ' + p, '普通甲事\n' + p + ' [私密] 私密乙事')
})

test('P1-5 中文正文/集合/信封/text对象数组/days', () => {
  for (const f of ['记忆', '内容', '正文', '记录', '摘要', '详情', '描述',
    '备注', '笔记', '备忘', '日记', '故事', '事件', '感受', '想法', '心情',
    '梦境', '对话']) {
    const got = harv('{"level":"L3","' + f + '":"私密乙事"} 普通丙事')
    assert.ok(got.some(r => r[1] === 'L3' && r[0].includes('私密乙事')), f)
    const mig = C.migrateLegacyToCore({ entries: [{ id: 'e1', [f]: '私密乙事', level: 'L3' }] })
    assert.ok(mig.state.records.some(r => r.level === 'L3' && r.text.includes('私密乙事')),
      'migrate ' + f)
  }
  for (const k of ['memoryItems', 'memoryEntries', 'allRecords',
    'recentRecords', 'latentRecords', 'exportRecords', 'found', 'matched',
    'relevant', 'related', 'storedMemories', 'memory_results',
    'memoryResults', 'search_memories', 'searchMemories', 'hits', 'hitList']) {
    const got = harv('{"level":"L3","' + k + '":[{"message":"私密乙事"}]}')
    assert.ok(got.some(r => r[1] === 'L3' && r[0].includes('私密乙事')), k)
  }
  assert.ok(harv('{"level":"L3","structured_content":{"message":"私密乙事"}}')
    .some(r => r[1] === 'L3' && r[0].includes('私密乙事')), 'structured_content')
  assert.ok(harv('{"level":"L3","text":[{"text":"私密乙事"}]}')
    .some(r => r[1] === 'L3' && r[0].includes('私密乙事')), 'text object array')
  const days = C.summariesFromLegacyMidTerm(
    { days: { '2026-12-25': { detail: '私密乙事', visibility: 'self' } } })
  assert.ok(days.some(r => r.level === 'L3' && (r.text || '').includes('私密乙事')),
    'days ' + JSON.stringify(days))
})

test('P1-6 注/提示族类别不染级', () => {
  for (const w of ['温馨提示', '小提示', '附注', '脚注', '旁注', '批注',
    '注释', '前情'])
    ordinaryEnds('category ' + w, w + '：普通乙事')
})

test('P1-7 normalize core行快路', () => {
  const big = C.normalizeMemoryState({ records: Array.from({ length: 6000 },
    (_, i) => ({ id: 'r' + i, text: '记录内容' + i + '号', level: 'L1', state: 'current' })) })
  const t0 = Date.now()
  C.normalizeMemoryState(big)
  assert.ok(Date.now() - t0 < 400, 'normalize 6000 ' + (Date.now() - t0) + 'ms')
})
