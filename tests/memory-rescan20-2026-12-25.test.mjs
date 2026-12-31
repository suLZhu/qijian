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

test('P1-1 migrate raw 变体 + prints 性能', () => {
  let t0 = Date.now()
  const mig = C.migrateLegacyToCore({
    entries: Array.from({ length: 1000 }, (_, i) => ({ id: 'e' + i, text: '条目内容' + i + '号' })),
    summaries: Array.from({ length: 100 }, (_, i) => ({ text: '摘要内容' + i + '号' })),
    traits: Array.from({ length: 100 }, (_, i) => ({ text: '画像内容' + i + '号' })),
    events: Array.from({ length: 100 }, (_, i) => ({ text: '事件内容' + i + '号' })),
  })
  assert.equal(mig.report.records, 1000)
  assert.ok(Date.now() - t0 < 3000, 'migrate ' + (Date.now() - t0) + 'ms')
  const prints = C.destroyedPrintsForTexts(['被销毁的私密原文内容在这里不要复活啊'])
  const pst = C.normalizeMemoryState({ tombstones: [{ legacyId: 'dead', prints }] })
  const rows = Array.from({ length: 1000 },
    (_, i) => ({ text: '新导入内容' + i + '号' + ('长' + i + '短').repeat(60), legacyId: 'op' + i }))
  t0 = Date.now()
  const batch = C.appendRecordsBatch(pst, rows)
  assert.equal(batch.added, 1000)
  assert.ok(Date.now() - t0 < 2000, 'prints batch ' + (Date.now() - t0) + 'ms')
})

test('P1-2 字段统一表：受众/蛇形布尔/值族', () => {
  for (const f of ['visibleUsers', 'sharedUsers', 'accessUsers',
    'permittedUsers', 'authorizedUsers', 'readers', 'viewerList', 'shareList',
    'allowedList', 'visibleList'])
    noLeak('audience ' + f, '{"' + f + '":[],"text":"私密乙事"} 普通丙事')
  for (const f of ['owner_only', 'is_owner_only', 'self_only', 'only_owner',
    'me_only', 'private_only', 'is_restricted'])
    noLeak('snake ' + f, '{"' + f + '":true,"text":"私密乙事"} 普通丙事')
  for (const f of ['is_visible', 'is_public', 'is_shared', 'isPublic', 'isShared'])
    noLeak('neg ' + f, '{"' + f + '":false,"text":"私密乙事"} 普通丙事')
  for (const f of ['isL3', 'l3', 'l3_intimate'])
    noLeak('l3 ' + f, '{"' + f + '":true,"text":"私密乙事"} 普通丙事')
  for (const v of ['{"visibility":"self","text":"私密乙事"} 普通丙事',
    '{"visibility":"owner-only","text":"私密乙事"} 普通丙事',
    '{"visibility":"仅自己","text":"私密乙事"} 普通丙事',
    '{"visibility":"只有我","text":"私密乙事"} 普通丙事',
    '{"visibility":"不公开","text":"私密乙事"} 普通丙事',
    '{"visibility":"保密","text":"私密乙事"} 普通丙事',
    '{"scope":"self","text":"私密乙事"} 普通丙事',
    '{"audience":"self","text":"私密乙事"} 普通丙事',
    '{"sharing":"off","text":"私密乙事"} 普通丙事',
    '{"sharing":"none","text":"私密乙事"} 普通丙事',
    '{"classification":"top_secret","text":"私密乙事"} 普通丙事',
    '{"classification":"highly_sensitive","text":"私密乙事"} 普通丙事',
    '{"classification":"strictly_confidential","text":"私密乙事"} 普通丙事',
    '{"privacy":"very_private","text":"私密乙事"} 普通丙事'])
    noLeak('value ' + v, v)
})

test('P1-3 YAML 键表派生/布尔真值/块标量', () => {
  for (const v of ['memory_level: L3\ntext: 私密乙事',
    'securityLevel: L3\ntext: 私密乙事', 'access_level: L3\ntext: 私密乙事',
    'visibility_level: L3\ntext: 私密乙事', 'sharingLevel: L3\ntext: 私密乙事',
    'protectionLevel: L3\ntext: 私密乙事',
    'confidentialityLevel: L3\ntext: 私密乙事', '记忆等级：L3\ntext: 私密乙事',
    '隐私程度：L3\ntext: 私密乙事', '保密程度：L3\ntext: 私密乙事',
    '私密程度：L3\ntext: 私密乙事', '可见对象：仅自己可见\ntext: 私密乙事',
    '共享对象：仅自己可见\ntext: 私密乙事', '访问范围：私密\ntext: 私密乙事',
    '权限级别：L3\ntext: 私密乙事', '安全级别：L3\ntext: 私密乙事',
    '敏感级别：L3\ntext: 私密乙事', 'private: yes\ntext: 私密乙事',
    'visible: no\ntext: 私密乙事', 'hidden: on\ntext: 私密乙事',
    'public: off\ntext: 私密乙事', 'isSensitive: true\ntext: 私密乙事',
    'isConfidential: true\ntext: 私密乙事', 'isRestricted: true\ntext: 私密乙事',
    'isOwnerOnly: true\ntext: 私密乙事', 'onlyOwner: true\ntext: 私密乙事',
    'owner_only: true\ntext: 私密乙事', 'is_secret: true\ntext: 私密乙事',
    'is_sensitive: true\ntext: 私密乙事', 'isPublic: false\ntext: 私密乙事',
    'isShared: false\ntext: 私密乙事', 'shareWith: []\ntext: 私密乙事',
    'viewers: []\ntext: 私密乙事', 'visibleUsers: []\ntext: 私密乙事',
    'readers: []\ntext: 私密乙事', 'allowedUsers: [me]\ntext: 私密乙事',
    '"level": L3\ntext: 私密乙事', "'level': L3\ntext: 私密乙事",
    'level: L3\ntext: |\n 私密乙事', 'level: L3\ntext: >\n 私密乙事',
    'level: L3\n事件：私密乙事', 'level: L3\n故事：私密乙事',
    'level: L3\n日记：私密乙事', 'level: L3\n感受：私密乙事',
    'level: L3\ndata: 私密乙事', 'level: L3\nresponse: 私密乙事',
    'level: 仅本人\ntext: 私密乙事', 'level: 只有自己\ntext: 私密乙事',
    'level: 不公开\ntext: 私密乙事', 'level: 保密\ntext: 私密乙事',
    'level: 绝密\ntext: 私密乙事', 'level: 机密\ntext: 私密乙事'])
    noLeak('yaml ' + v, v)
})

test('P1-4 裸标记引出语/副词相邻族', () => {
  for (const m of ['这一条私密：', '本则私密：', '此则私密：', '该则私密：',
    '这篇私密：', '下面一条私密：', '接下来一条私密：', '一条私密记录：',
    '有一条私密记录：', '记一条私密：', '颇为私密：', '较为私密：',
    '更为私密：', '何其私密：', '多么私密：', '如此私密：', '真的私密：',
    '确实私密：', '实在私密：', '私密＝'])
    noLeak('bare ' + m, '普通甲事\n- ' + m + ' 私密乙事')
  noLeak('条目一', '普通甲事\n条目一私密：私密乙事')
})

test('P1-5 时间叙事/章节前缀双向', () => {
  for (const p of ['后来', '当时', '那时', '此时', '事后', '事前', '之后',
    '之前', '随后', '紧接着', '有一天', '有一回', '那次', '上回', '下回',
    '头一回', '早些时候', '晚些时候', '好久以前', '很久以前', '上旬',
    '中旬', '下旬', '前半夜', '后半夜', '大半夜', '话一', '幕一', '场一',
    '插话', '闲话', '新章']) {
    noLeak('prefix ' + p, '普通甲事\n' + p + ' [私密] 私密乙事')
    ordinaryEnds('ordinary ' + p, p + ' 普通乙事')
  }
})

test('P1-6 包裹元标签冒号/复合/编号', () => {
  for (const line of ['**备注：** 普通乙事', '**重要：** 普通乙事',
    '**姓名：** 普通乙事', '**重要事项** 普通乙事', '**注意事项** 普通乙事',
    '**补充说明** 普通乙事', '**背景信息** 普通乙事', '(a)普通乙事',
    '【1】普通乙事'])
    ordinaryEnds('wrapped ' + line, line)
})

test('P1-7 类别组 + 话语守卫整词化', () => {
  for (const w of ['伴侣', '恋人', '对象', '父亲', '母亲', '儿子', '女儿',
    '丈夫', '妻子', '老公', '老婆', '护照号', '车牌号', '门牌号', '房间号',
    '工号', '学号', '居住地', '现居地', '母校', '学位', '职称', '职务',
    '岗位', '月薪', '年薪', '负债', '贷款', '房贷', '心理问题', '经济问题',
    '婚姻问题', '味道', '频道', '提问习惯', '说话方式', '回答方式'])
    ordinaryEnds('category ' + w, w + '：普通乙事')
  for (const w of ['Mobile', 'MBTI', 'Values', 'Beliefs', 'PoliticalViews'])
    ordinaryEnds('category en ' + w, w + ': 普通乙事')
})

test('P1-8 harvest 后缀/信封/集合/text数组', () => {
  for (const f of ['memoryValue', 'customMessage', 'memoryRecord',
    'customField', 'textString', 'customInfo', 'customData', 'record_value',
    'record_message', 'record_data', 'record_info', '记忆内容', '正文内容',
    '记录内容']) {
    const got = harv('{"level":"L3","' + f + '":"私密乙事"} 普通丙事')
    assert.ok(got.some(r => r[1] === 'L3' && r[0].includes('私密乙事')), f)
  }
  for (const k of ['message', 'info', 'data_record', 'memory_data', 'record_data']) {
    const got = harv('{"level":"L3","' + k + '":{"message":"私密乙事"}}')
    assert.ok(got.some(r => r[1] === 'L3' && r[0].includes('私密乙事')), k)
  }
  for (const k of ['memoryRecords', 'recentMemories', 'searchResults',
    'allMemories', 'memoryList', 'recordList', 'memory_items',
    'memory_entries', 'all_records', 'recent_records', 'latent_records',
    'export_records']) {
    const got = harv('{"level":"L3","' + k + '":[{"message":"私密乙事"}]}')
    assert.ok(got.some(r => r[1] === 'L3' && r[0].includes('私密乙事')), k)
  }
  const arr = harv('{"level":"L3","text":["私密乙事"]}')
  assert.ok(arr.some(r => r[1] === 'L3' && r[0].includes('私密乙事')), 'text array')
})
