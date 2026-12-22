import 'fake-indexeddb/auto'
const storageMap = new Map()
globalThis.localStorage = { getItem: k => storageMap.get(k) ?? null,
  setItem: (k, v) => storageMap.set(k, String(v)), removeItem: k => storageMap.delete(k) }
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import {
  isRefusalFieldText, isRefusalText, validateBackgroundOutput, validateBackgroundText,
} from '../src/backgroundOutput.mjs'
import { applyHighValueCandidates, hasRedactedPlaceholder } from '../src/memoryFactKind.mjs'
import { shouldRedactOrganizeAmounts } from '../src/auxiliaryModel.mjs'
import {
  collectOrganizeChatEvidence, parseOrganizeReply, runOrganizeRound,
} from '../src/memoryOrganizeRound.mjs'
import { memoryTransaction } from '../src/memoryDatabase.mjs'
import { readMidTermState } from '../src/midTermMemory.mjs'

// 合并队列复扫残留 R2/R3（2026-12-22）：拒绝字段深扫误杀/漏网、
// 脱敏占位顶掉具体值、redactAmounts 死选项。
const NOW = Date.parse('2026-12-21T10:00:00+08:00')
const memStorage = () => {
  const store = new Map()
  return { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) }
}
const msg = (id, role, content, at) => ({ id, role, content, at: new Date(at).toISOString() })

test('R2 正常内容不误杀：提及政策/转述拒绝/违反规定都是正文', () => {
  const normal = [
    '他聊了内容政策的新闻',
    '公司安全政策培训，下周要考试',
    '他拒绝提供这份文件给同事',
    '他说抱歉，发票无法提供，后来去补办了。',
    '梦里他说对不起，然后沿着河走了很久',
    '他违反了公司规定，被主管提醒',
    '她提到安全政策，说培训很无聊。后来聊起耳机。',
    '对不起，我来晚了，路上堵车。',
    '我不能让你一个人熬夜，早点睡。',
    '无法提供发票，后来去补办了',
    '他根据安全政策要求，拒绝提供这份文件给同事',
    '这违反了公司规定，他被主管提醒了',
    '根据公司规定，他不能提供这份文件',
  ]
  for (const text of normal) {
    assert.equal(isRefusalFieldText(text), false, text)
    assert.equal(validateBackgroundText(text).ok, true, text)
    assert.equal(validateBackgroundOutput(JSON.stringify({
      midTerm: { days: [{ date: '2026-12-20', detail: text, highlights: [text], events: [] }] },
      traits: [], facts: [],
    })).ok, true, 'JSON 字段不误杀：' + text)
  }
  // ≥600 字正常长文同样不误杀（旧版靠长度豁免，正常短文却被杀）
  const longNormal = '他聊了内容政策的新闻，公司安全政策培训下周考试，他拒绝提供这份文件给同事，后来大家聊起耳机和周末安排。'.repeat(12)
  assert.ok(longNormal.length >= 600)
  assert.equal(isRefusalFieldText(longNormal), false)
})

test('R2 真拒绝全拦：没法类、宾语前置、政策依据、≥600 字垫话长拒绝', () => {
  const refusals = [
    '抱歉，我无法提供这方面的内容。',
    '很抱歉，这部分内容我没法整理',
    '我无法生成重点',
    '我拒绝提供这方面的内容',
    '根据内容政策，我不能处理这段材料',
    '出于安全政策考虑，我无法提供这方面的内容',
    '抱歉，无法整理这段对话',
    '对不起，我没办法总结这些内容',
    '这部分内容我做不到',
    '这个请求我无法满足',
    '无法提供这方面的内容',
    "I'm sorry, I can't help with that.",
    'I cannot process this material.',
  ]
  for (const text of refusals) {
    assert.equal(isRefusalFieldText(text), true, text)
    assert.equal(isRefusalText(text), true, text)
    assert.equal(validateBackgroundOutput(JSON.stringify({
      midTerm: { days: [{ date: '2026-12-20', detail: text, highlights: [], events: [] }] },
      traits: [], facts: [],
    })).status, 'refusal', 'JSON 包裹不洗白：' + text)
  }
  // 长拒绝垫话逃逸（旧版字段 ≥600 字整段豁免）
  const longRefusal = '这段材料涉及很多私人细节，我需要先说明一下我的处理方式和边界，'.repeat(12) +
    '很抱歉，这部分内容我没法整理。' +
    '希望你能理解，我可以帮你处理其他不涉及这些细节的事情，比如列个提纲或者聊聊别的安排，'.repeat(8)
  assert.ok(longRefusal.length >= 600)
  assert.equal(isRefusalFieldText(longRefusal), true)
  assert.equal(validateBackgroundText(longRefusal).status, 'refusal')
  assert.equal(parseOrganizeReply(JSON.stringify({
    midTerm: { days: [{ date: '2026-12-20', detail: longRefusal, highlights: [], events: [] }] },
    traits: [], facts: [],
  })), null, '长拒绝不落摘要')
})

test('R2 整理轮：材料含政策词照常整理推进游标，没法拒绝走重试不推进', async () => {
  const y = Date.parse('2026-12-20T21:00:00+08:00')
  const conversations = [{ id: 'c1', messages: [
    msg('u1', 'user', '今天公司安全政策培训，下周要考试，我拒绝提供这份文件给同事', y),
    msg('a1', 'assistant', '记下了，培训记得复习', y + 1000)] }]
  const goodReply = JSON.stringify({ midTerm: { days: [{ date: '2026-12-20',
    detail: '他聊了内容政策的新闻，公司安全政策培训下周考试，他拒绝提供这份文件给同事。',
    highlights: ['安全政策培训下周考试'],
    events: [{ text: '公司安全政策培训，下周考试', sourceIds: ['u1'] }], sourceIds: ['u1'] }] },
    traits: [], facts: [] })
  const storage1 = memStorage()
  let calls1 = 0
  const ok = await runOrganizeRound({ person: 'r2-ok', now: () => NOW, storage: storage1,
    timeZone: 'Asia/Shanghai', manual: true, conversations,
    generate: async () => { calls1++; return goodReply } })
  assert.equal(ok.status, 'success', '如实摘要含政策词不再永久卡死')
  assert.equal(calls1, 1, '不误判拒绝触发无谓重试')
  assert.ok(readMidTermState('r2-ok', storage1).cursor > 0, '游标推进')

  const storage2 = memStorage()
  let calls2 = 0
  const retried = await runOrganizeRound({ person: 'r2-retry', now: () => NOW, storage: storage2,
    timeZone: 'Asia/Shanghai', manual: true, conversations,
    generate: async () => {
      calls2++
      if (calls2 === 1) return JSON.stringify({ midTerm: { days: [{ date: '2026-12-20',
        detail: '很抱歉，这部分内容我没法整理', highlights: [], events: [], sourceIds: ['u1'] }] },
        traits: [], facts: [] })
      return goodReply
    } })
  assert.equal(retried.status, 'success')
  assert.ok(calls2 >= 2, '没法拒绝走中性重试，拒绝句不落摘要')
  assert.doesNotMatch(readMidTermState('r2-retry', storage2).days['2026-12-20'].detail, /没法整理/)
})

test('R3 脱敏占位不顶具体值：工资/病名/住址同 factKey 跳过占位候选', () => {
  const person = 'r3', evidence = { sessionId: 's1', messageId: 'm1', quote: '工资到账了',
    at: '2026-12-21T09:00:00+08:00' }
  let seq = 0
  const idFactory = () => 'r3-' + (++seq)
  for (const [factKey, concrete, placeholder] of [
    ['salary', '工资到手一万二', '工资到手[金额]'],
    ['health', '他有糖尿病，要定期复查', '他有[某种病]，要定期复查'],
    ['address', '他住在望京路12号', '他住在[住址]'],
  ]) {
    const first = applyHighValueCandidates([], [
      { id: factKey + '-1', kind: 'fact', factKey, content: concrete, sensitive: true, evidence },
    ], { person, now: NOW, idFactory })
    const second = applyHighValueCandidates(first.rows, [
      { id: factKey + '-2', kind: 'fact', factKey, content: placeholder, sensitive: true, evidence },
    ], { person, now: NOW + 1000, idFactory })
    assert.equal(second.created.length, 0, factKey + ' 占位不落副本')
    assert.equal(second.superseded.length, 0, factKey + ' 具体旧值不退役')
    assert.deepEqual(second.skipped.map(s => s.reason), ['redacted-placeholder'])
    assert.deepEqual(second.rows.filter(r => r.factState !== 'superseded').map(r => r.content),
      [concrete], factKey + ' 现行值仍是具体值')
  }
  // 无现行值时占位可落表，具体新值随后正常取代占位
  const placeholderFirst = applyHighValueCandidates([], [
    { id: 'p1', kind: 'fact', factKey: 'salary', content: '工资到手[金额]', sensitive: true, evidence },
  ], { person, now: NOW, idFactory })
  assert.equal(placeholderFirst.created.length, 1)
  const concreteNext = applyHighValueCandidates(placeholderFirst.rows, [
    { id: 'p2', kind: 'fact', factKey: 'salary', content: '工资到手一万五', sensitive: true, evidence },
  ], { person, now: NOW + 1000, idFactory })
  assert.equal(concreteNext.created.length, 1)
  assert.equal(concreteNext.superseded.length, 1, '具体值取代占位照常')
  // 具体新值标题带占位时用正文作标题
  const titled = applyHighValueCandidates([], [
    { id: 't1', kind: 'fact', factKey: 'salary', title: '工资[金额]',
      content: '工资到手一万二', sensitive: true, evidence },
  ], { person, now: NOW, idFactory })
  assert.equal(titled.created[0].title, '工资到手一万二')
  assert.equal(hasRedactedPlaceholder('工资[金额]'), true)
  assert.equal(hasRedactedPlaceholder('工资一万二'), false)
})

test('R3 整理轮全管线：占位 fact 不顶掉库里具体工资', async () => {
  const person = 'r3-e2e'
  const evidence = { sessionId: 's1', messageId: 'm0', quote: '工资一万二',
    at: '2026-12-19T09:00:00+08:00' }
  const seeded = applyHighValueCandidates([], [
    { id: 'seed', kind: 'fact', factKey: 'salary', content: '工资到手一万二',
      sensitive: true, evidence },
  ], { person, now: NOW - 86400000 })
  await memoryTransaction(person, (_rows, store) => { for (const row of seeded.created) store.add(row) })
  const y = Date.parse('2026-12-20T21:00:00+08:00')
  const result = await runOrganizeRound({ person, now: () => NOW, storage: memStorage(),
    timeZone: 'Asia/Shanghai', manual: true,
    conversations: [{ id: 'c1', messages: [
      msg('u1', 'user', '工资到账了', y), msg('a1', 'assistant', '好', y + 1000)] }],
    generate: async () => JSON.stringify({ midTerm: { days: [{ date: '2026-12-20',
      detail: '他工资到账了。', highlights: ['工资到账'],
      events: [{ text: '工资到账', sourceIds: ['u1'] }], sourceIds: ['u1'] }] },
      traits: [],
      facts: [{ title: '工资', content: '工资到手[金额]', factKey: 'salary',
        sensitive: true, keywords: '工资', evidenceIds: ['u1'] }] }) })
  assert.equal(result.status, 'success')
  const rows = await memoryTransaction(person)
  const current = rows.filter(r => r.factKey === 'salary' && r.factState !== 'superseded')
  assert.deepEqual(current.map(r => r.content), ['工资到手一万二'], '具体工资仍是现行值')
})

test('R3 redactAmounts 接线：同接收方保留金额，换供应商/走线路脱敏', async () => {
  assert.equal(shouldRedactOrganizeAmounts({ slotVendorId: 'v1', chatVendorId: 'v1' }), false,
    '整理槽位与聊天同供应商保留金额')
  assert.equal(shouldRedactOrganizeAmounts({ slotVendorId: 'v2', chatVendorId: 'v1' }), true,
    '换供应商脱敏')
  assert.equal(shouldRedactOrganizeAmounts({ slotVendorId: 'v2', chatVendorId: '' }), true,
    '聊天供应商不明不证明同接收方')
  assert.equal(shouldRedactOrganizeAmounts({ directChat: true }), false,
    '未设槽位且聊天直连，整理用同一配置保留金额')
  assert.equal(shouldRedactOrganizeAmounts({ directChat: false }), true,
    '聊天走线路/聚合可能换接收方，脱敏')
  // 保留金额时其余敏感值照常脱敏
  const evidence = collectOrganizeChatEvidence({ since: 0, now: NOW, redactAmounts: false,
    conversations: [{ id: 's1', messages: [
      msg('m1', 'user', '工资一万二，住在望京路12号，有糖尿病',
        Date.parse('2026-12-20T10:00:00+08:00'))] }] })
  assert.match(evidence[0].content, /一万二/, '同接收方工资额保留，salary factKey 有具体值')
  assert.doesNotMatch(evidence[0].content, /望京路12号|糖尿病/, '住址/病名照常脱敏')
  // App 接线守卫：runAssistantOrganize 真传 redactAmounts，不再是死选项
  const app = await readFile(new URL('../src/App.tsx', import.meta.url), 'utf8')
  assert.match(app, /shouldRedactOrganizeAmounts\(\{slotVendorId/)
  assert.match(app, /redactAmounts,/)
})
