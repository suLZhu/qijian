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

test('P1-1 裸标记副词/引出语/编号粘连相邻族', () => {
  for (const m of ['尤为私密：', '无比私密：', '万分私密：', '超级私密：',
    '顶级私密：', '极私密：', '甚为私密：', '分外私密：', '无比地私密：',
    '这是一条私密记录：', '以下这条是私密：', '下面这条是私密的：',
    '下一条私密：', '接下来这条私密：', '此条私密：', '本条私密：',
    '这条私密：', '以下记录为私密：', '私密记录如下：', '私密事项如下：',
    '私密内容如下：', '私密※', '私密★', '私密●'])
    noLeak('bare ' + m, '普通甲事\n- ' + m + ' 私密乙事')
  for (const p of ['01', 'No.1', '第1条', '条目1', '⑴', '⒈', '#1'])
    noLeak('number ' + p, '普通甲事\n' + p + '私密：私密乙事')
})

test('P1-2 时间/章节构词相邻族双向', () => {
  for (const p of ['近段时间', '前些时候', '岁末', '年终', '月终', '昨夜',
    '前夜', '今晨', '明晨', '半夜', '深更半夜', '大清早', '一大早', '午间',
    '晚间', '夜间', '周末时分', '那一年', '这一年', '那些年', '这些年',
    '那段日子', '这段日子', '前些年', '近几年', '这几年', '那几年',
    '好些天前', '好几天前', '十来天前', '大半个月前', '隔天', '头天晚上',
    '当晚', '序曲', '终曲', '番外章', '番外话', '插曲', '片头', '片尾',
    '卷尾', '章首', '篇首', '篇末', '节首', '尾记', '序章一', '终章一',
    '大结局一', '外传一', '前传一', '后传一']) {
    noLeak('prefix ' + p, '普通甲事\n' + p + ' [私密] 私密乙事')
    ordinaryEnds('ordinary ' + p, p + ' 普通乙事')
  }
})

test('P1-3 包裹续行单下划线/波浪/类别词包裹', () => {
  for (const line of ['_续行细节_ 后续', '~续行细节~ 后续',
    '**重要细节** 后续', '**备注细节** 后续', '==重要内容== 后续',
    '**细节** 后续内容', '**记录** 后续内容', '**内容** 后续内容',
    '**说明** 后续内容']) {
    const v = '-[私密] 私密甲事\n' + line
    assert.ok(!coll(v).some(r => r[1] === 'L1'), line)
    assert.equal(sessionHas(v, '续行'), false, line + ' session')
  }
  ordinaryEnds('wrapped meta', '**备注** 普通乙事')
  ordinaryEnds('wrapped important', '**重要** 普通乙事')
})

test('P1-4 类别/元标签相邻组不染级', () => {
  for (const w of ['姓名', '小名', '大名', '网名', '英文名', '常用名',
    '配偶', '兄弟姐妹', '座机', 'QQ号', '抖音号', '微博', '价值观', '目的',
    '结果', '影响', '风险', '优势', '劣势', '长处', '短处', '强项', '弱项',
    '厌恶', '雷区', '底线', '原则', '规律', '频率', '出生地', '毕业院校',
    '证件', '银行卡', '自我介绍', '座右铭', '口头禅', '纪念日', '未来规划',
    '消费水平', '沟通方式', '表达方式', '思维方式', '健康问题', '睡眠问题',
    '饮食问题', '工作问题', '生活问题', '感情问题', '家庭问题'])
    ordinaryEnds('category ' + w, w + '：普通乙事')
  for (const w of ['Account', 'Password', 'Website', 'Blog', 'WeChat', 'QQ',
    'BloodType', 'Zodiac', 'Constellation', 'Employer', 'Spouse', 'Partner',
    'CoreValues', 'LifePhilosophy', 'Motto', 'Catchphrase', 'Anniversary',
    'CommunicationStyle', 'ThinkingStyle', 'Appearance'])
    ordinaryEnds('category en ' + w, w + ': 普通乙事')
})

test('P1-5 字段三面相邻族统一', () => {
  for (const f of ['hidden', 'restricted', 'visibleUsers', 'sharedUsers',
    'accessUsers', 'permittedUsers', 'authorizedUsers', 'readers', 'ownerId',
    'selfOnly', 'meOnly', 'privateOnly', 'viewerList', 'shareList',
    'allowedList', 'visibleList']) {
    const got = coll('普通甲事\n' + f + ': L3 普通乙事')
    assert.ok(got.length && !got.some(r => r[1] === 'L3'), f)
  }
  for (const v of ['"is_private":true 普通乙事', '"sensitive":true 普通乙事',
    '"confidential":true 普通乙事', '"intimate":true 普通乙事',
    '"isSensitive":true 普通乙事', '"isIntimate":true 普通乙事',
    '"ownerOnly":true 普通乙事', '"visible":false 普通乙事',
    '"public":false 普通乙事', '"shared":false 普通乙事',
    '"isHidden":"true" 普通乙事']) {
    const got = coll('普通甲事\n' + v)
    assert.ok(got.some(r => r[0].includes('普通甲事')), v + ' 甲事')
    assert.ok(got.some(r => r[1] === 'L1' && r[0].includes('普通乙事')),
      v + ' 乙事 ' + JSON.stringify(got))
  }
  for (const v of ['{"isIntimate":true,"text":"私密乙事"} 普通丙事',
    '{"ownerOnly":true,"text":"私密乙事"} 普通丙事',
    '{"isOwnerOnly":true,"text":"私密乙事"} 普通丙事',
    '{"selfOnly":true,"text":"私密乙事"} 普通丙事',
    '{"onlyOwner":true,"text":"私密乙事"} 普通丙事',
    '{"meOnly":true,"text":"私密乙事"} 普通丙事',
    '{"privateOnly":true,"text":"私密乙事"} 普通丙事',
    '{"shareWith":[],"text":"私密乙事"} 普通丙事',
    '{"viewers":[],"text":"私密乙事"} 普通丙事',
    '{"allowedUsers":[],"text":"私密乙事"} 普通丙事',
    '{"visibleTo":[],"text":"私密乙事"} 普通丙事',
    '{"visible":0,"text":"私密乙事"} 普通丙事',
    '{"public":0,"text":"私密乙事"} 普通丙事',
    '{"shared":0,"text":"私密乙事"} 普通丙事',
    '{"isVisible":0,"text":"私密乙事"} 普通丙事',
    '{"visible":"false","text":"私密乙事"} 普通丙事',
    '{"isHidden":"true","text":"私密乙事"} 普通丙事',
    '{"hidden":1,"text":"私密乙事"} 普通丙事',
    '{"level3":1,"text":"私密乙事"} 普通丙事',
    '{"shareWith":"me","text":"私密乙事"} 普通丙事',
    '{"visibleTo":"me","text":"私密乙事"} 普通丙事',
    '{"scope":"me","text":"私密乙事"} 普通丙事',
    '{"audience":"me","text":"私密乙事"} 普通丙事',
    '{"allowedUsers":["only_me"],"text":"私密乙事"} 普通丙事',
    '{"viewers":["me"],"text":"私密乙事"} 普通丙事'])
    noLeak('embedded ' + v, v)
})

test('P1-6 YAML 记录式解析：键/值/顺序/元键', () => {
  for (const v of ['memoryLevel: L3\ntext: 私密乙事',
    'security_level: L3\ntext: 私密乙事',
    'classification: secret\ntext: 私密乙事',
    'ownerOnly: true\ntext: 私密乙事', 'isPrivate: true\ntext: 私密乙事',
    'private: true\ntext: 私密乙事', 'secret: true\ntext: 私密乙事',
    'hidden: true\ntext: 私密乙事', 'isHidden: true\ntext: 私密乙事',
    'visible: false\ntext: 私密乙事', 'public: false\ntext: 私密乙事',
    'shared: false\ntext: 私密乙事', '隐私级别：L3\ntext: 私密乙事',
    '保密级别：L3\ntext: 私密乙事', '私密级别：L3\ntext: 私密乙事',
    '安全等级：L3\ntext: 私密乙事', '可见范围：仅自己可见\ntext: 私密乙事',
    '共享范围：仅自己可见\ntext: 私密乙事', '可见性：私密\ntext: 私密乙事',
    '访问权限：私密\ntext: 私密乙事', '保密性：私密\ntext: 私密乙事',
    '敏感度：私密\ntext: 私密乙事', 'level: secret\ntext: 私密乙事',
    'level: hidden\ntext: 私密乙事', 'level: 仅自己可见\ntext: 私密乙事',
    'level: 高度私密\ntext: 私密乙事', 'level: 亲密\ntext: 私密乙事',
    'level: L3;\ntext: 私密乙事', 'level: L3.\ntext: 私密乙事',
    'level: [L3]\ntext: 私密乙事', 'level=L3\ntext: 私密乙事'])
    noLeak('yaml ' + v, v)
  const order = coll('- text: 普通甲事\n- level: L3\n  text: 私密乙事')
  assert.ok(order.some(r => r[1] === 'L1' && r[0].includes('普通甲事')), '顺序甲事')
  assert.ok(order.some(r => r[1] === 'L3' && r[0].includes('私密乙事')), '顺序乙事')
  const two = coll('level: L3\ntext: 私密甲事\ntext: 私密乙事')
  assert.ok(two.some(r => r[1] === 'L3' && r[0].includes('私密甲事')), '双正文甲')
  assert.ok(two.some(r => r[1] === 'L3' && r[0].includes('私密乙事')), '双正文乙')
  const meta = coll('level: L3\nid: x1\nheadline: 私密乙事')
  assert.ok(!meta.some(r => r[0].includes('x1')), '元键不吃正文')
  assert.ok(meta.some(r => r[1] === 'L3' && r[0].includes('私密乙事')), '元键乙事')
})

test('P1-7 harvest 生成式正文/信封/弱正文', () => {
  for (const f of ['annotation', 'remark', 'commentText', 'descriptionContent',
    'excerptContent', 'snippetContent', 'quoteContent', 'annotationContent',
    'remarkContent', 'commentContent', 'valueContent', 'nameContent',
    'titleContent', 'summaryContent', 'messageContent', 'detailBody',
    'descriptionBody', 'summaryBody', 'messageBody', 'titleBody',
    'record_text', 'entry_text', 'message_text', 'comment_text',
    'memory_content', 'main_content', 'text_body', 'info_body', 'textDetail',
    'memorySummary', 'recordNote', 'customText', 'myText', 'fieldText',
    'dataText', 'itemText', 'resultText', 'outputText', 'responseText',
    'inputText', 'sourceText', 'targetText', 'displayText', 'visibleText',
    'plainText', 'richText', 'formattedText', 'parsedText', 'extractedText',
    'generatedText', 'finalText', 'completeText', 'wholeText', 'entireText',
    'primaryText', 'coreText', 'essentialText', 'keyText', 'importantText']) {
    const got = harv('{"level":"L3","' + f + '":"私密乙事"} 普通丙事')
    assert.ok(got.some(r => r[1] === 'L3' && r[0].includes('私密乙事')), f)
  }
  for (const k of ['record', 'item', 'memory', 'value', 'document', 'doc',
    'entry', 'note', 'body', 'detail']) {
    const got = harv('{"level":"L3","' + k + '":{"message":"私密乙事"}}')
    assert.ok(got.some(r => r[1] === 'L3' && r[0].includes('私密乙事')), k)
  }
  for (const k of ['memory_records', 'recent_memories', 'search_results',
    'all_memories', 'memory_list', 'record_list']) {
    const got = harv('{"level":"L3","' + k + '":[{"message":"私密乙事"}]}')
    assert.ok(got.some(r => r[1] === 'L3' && r[0].includes('私密乙事')), k)
  }
  for (const w of ['summary', 'name', 'value', 'desc', 'detail']) {
    const got = harv('{"level":"L3","' + w + '":"弱字段甲","message":"私密乙事"}')
    assert.ok(got.some(r => r[0].includes('私密乙事')), 'weak ' + w)
  }
})

test('P1-8 批量/migrate 墓碑 norm 预计算长正文', () => {
  const st = C.normalizeMemoryState({ tombstones: Array.from({ length: 1000 },
    (_, i) => ({ legacyId: 'dead' + i, fingerprint: 'fp' + i,
      norm: '待销毁记录' + i + '号内容' + ('长' + i + '短').repeat(90) })) })
  const rows = Array.from({ length: 1000 },
    (_, i) => ({ text: '新导入内容' + i + '号' + ('长' + i + '短').repeat(90),
      legacyId: 'op' + i }))
  let t0 = Date.now()
  const batch = C.appendRecordsBatch(st, rows)
  assert.equal(batch.added, 1000)
  assert.ok(Date.now() - t0 < 2000, 'batch ' + (Date.now() - t0) + 'ms')
  t0 = Date.now()
  const mig = C.migrateLegacyToCore({ existing: st,
    entries: rows.map((r, i) => ({ id: 'mig' + i, text: r.text })) })
  assert.equal(mig.report.records, 1000)
  assert.ok(Date.now() - t0 < 3000, 'migrate ' + (Date.now() - t0) + 'ms')
})
