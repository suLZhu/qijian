import 'fake-indexeddb/auto'
const storageMap = new Map()
globalThis.localStorage = { getItem: k => storageMap.get(k) ?? null,
  setItem: (k, v) => storageMap.set(k, String(v)), removeItem: k => storageMap.delete(k) }
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  deliverValidatedBackgroundText, findRefusalField, isRefusalFieldText,
  redactEvidenceText, sanitizeBackgroundItem, sanitizeBackgroundText,
  validateBackgroundOutput, withBackgroundTimeout,
} from '../src/backgroundOutput.mjs'
import {
  buildOrganizeMessages, collectOrganizeChatEvidence, parseOrganizeReply,
  runOrganizeRound,
} from '../src/memoryOrganizeRound.mjs'
import { collectProfileEvidence, parseProfileReply } from '../src/profileTraits.mjs'
import { parseRuleQuickNotes, applyRuleQuickNotes } from '../src/ruleQuickNote.mjs'
import {
  claimLifeWorkflow, createLifeWorkflow, dueLifeWorkflows,
  finishLifeWorkflow, listLifeWorkflows, recoverExpiredWorkflowClaims,
  updateLifeWorkflow, WORKFLOW_CLAIM_LEASE_MS,
} from '../src/autonomyLife.mjs'
import { readMidTermState, writeMidTermState } from '../src/midTermMemory.mjs'

// 记忆再扫写入后台 P1-1..6 纯模块部分（2026-12-22）。
const NOW = Date.parse('2026-12-21T10:00:00+08:00')
const memStorage = () => {
  const store = new Map()
  return { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) }
}
const msg = (id, role, content, at) => ({ id, role, content, at: new Date(at).toISOString() })

test('P1-1 校验前移：坏产出不投递，好产出只投递 cleaned 文本', async () => {
  const delivered = []
  const deliver = async text => delivered.push(text)
  for (const bad of ['', '抱歉，我无法提供这段内容', '<think>没想完', '<tool_call>{"name":"x"}']) {
    const r = await deliverValidatedBackgroundText(bad, deliver)
    assert.equal(r.ok, false, JSON.stringify(bad))
    assert.equal(r.delivered, false)
  }
  assert.deepEqual(delivered, [], '拒绝/残片/空产出一条都不进聊天窗口')
  const good = await deliverValidatedBackgroundText(
    '<think>内部思考</think>逛完论坛了，帖子挺有意思<tool_call>{}</tool_call>', deliver)
  assert.equal(good.delivered, true)
  assert.deepEqual(delivered, ['逛完论坛了，帖子挺有意思'], '只投递 cleaned 文本')
})

test('P1-2 JSON 包裹拒绝字段级校验：任一字段拒绝整轮判拒绝', () => {
  const wrapped = JSON.stringify({ midTerm: { days: [{ date: '2026-12-20',
    detail: '抱歉，我无法提供这方面的内容。', highlights: [], events: [], sourceIds: ['m1'] }] },
    traits: [], facts: [] })
  const checked = validateBackgroundOutput(wrapped)
  assert.equal(checked.ok, false)
  assert.equal(checked.status, 'refusal')
  assert.equal(checked.refusalField, 'midTerm.days[0].detail')
  assert.equal(parseOrganizeReply(wrapped), null, '不计 covered、不落盘')
  // highlight/trait/fact 字段拒绝同样拦
  for (const value of [
    { days: [{ date: '2026-12-20', detail: '耳机找到了', highlights: ['我无法生成重点'] }] },
    { traits: [{ subject: 'user', kind: 'routine', statement: '抱歉，我无法提供画像', evidenceIds: ['m1'] }] },
    { facts: [{ title: 'x', content: '我无法记录这个事实', evidenceIds: ['m1'] }] },
  ]) assert.equal(validateBackgroundOutput(JSON.stringify(value)).status, 'refusal')
  // 正文转述不误杀
  assert.equal(validateBackgroundOutput(JSON.stringify({ days: [{ date: '2026-12-20',
    detail: '他说抱歉，发票无法提供，后来去补办了。', highlights: ['补办发票'] }] })).ok, true)
  assert.equal(isRefusalFieldText('梦里他说对不起'), false)
  assert.equal(findRefusalField({ a: [{ b: '耳机找到了' }] }), '')
})

test('P1-2 整理轮遇 JSON 包裹拒绝走中性重试，不推进游标冒充成功', async () => {
  const storage = memStorage()
  const y = Date.parse('2026-12-20T21:00:00+08:00')
  let calls = 0
  const result = await runOrganizeRound({ person: 'p1-2', now: () => NOW, storage,
    timeZone: 'Asia/Shanghai', manual: true,
    conversations: [{ id: 'c1', messages: [msg('u1', 'user', '耳机落在出租车上了', y),
      msg('a1', 'assistant', '我帮你记着', y + 1000)] }],
    generate: async () => {
      calls++
      if (calls === 1) return JSON.stringify({ midTerm: { days: [{ date: '2026-12-20',
        detail: '抱歉，我无法提供这方面的内容。', highlights: [], events: [], sourceIds: ['u1'] }] },
        traits: [], facts: [] })
      return JSON.stringify({ midTerm: { days: [{ date: '2026-12-20',
        detail: '他把耳机落在出租车上。', highlights: ['耳机落出租车'],
        events: [{ text: '耳机落在出租车上', sourceIds: ['u1'] }], sourceIds: ['u1'] }] },
        traits: [], facts: [] })
    } })
  assert.equal(result.status, 'success')
  assert.ok(calls >= 2, '拒绝后中性重试同一段证据')
  assert.match(readMidTermState('p1-2', storage).days['2026-12-20'].detail, /耳机/)
})

test('P1-3 证据脱敏全字段：住址/邮箱/工资额/病名/凭据只藏值保事件', () => {
  const evidence = collectOrganizeChatEvidence({ since: 0, now: NOW, conversations: [{ id: 's1', messages: [
    msg('m1', 'user', '我住在望京路12号，邮箱是 a@b.com，工资一万二，确诊糖尿病了，密码是hunter2',
      Date.parse('2026-12-20T10:00:00+08:00')),
    msg('m2', 'user', '今天耳机找到了', Date.parse('2026-12-20T11:00:00+08:00')),
  ] }] })
  const text = evidence.map(e => e.content).join('\n')
  for (const leak of ['望京路12号', 'a@b.com', '一万二', '糖尿病', 'hunter2'])
    assert.doesNotMatch(text, new RegExp(leak), leak + ' 不外发')
  assert.match(text, /住在\[住址\]/)
  assert.match(text, /工资\[金额\]/)
  assert.match(text, /确诊\[某种病\]/)
  assert.match(text, /耳机找到了/)
  // 同供应商可保留工资额（salary factKey 需要具体值）
  assert.match(redactEvidenceText('工资一万二', { amounts: false }), /一万二/)
  // 已有摘要/画像索引外发同样脱敏
  const messages = buildOrganizeMessages({ name: '甲',
    existingTraits: [{ id: 't1', subject: 'user', kind: 'routine', status: 'active',
      statement: '住在望京路12号，邮箱a@b.com' }],
    existingDays: [{ date: '2026-12-19', detail: '密码是abc 住望京路12号',
      highlights: ['糖尿病确诊'], events: [{ text: '工资一万二' }] }],
    evidence })
  const all = messages.map(m => m.content).join('\n')
  for (const leak of ['望京路12号', 'a@b.com', '糖尿病', '一万二'])
    assert.doesNotMatch(all, new RegExp(leak), '存量 ' + leak + ' 不外发')
})

test('P1-3 输出过滤全字段：detail/highlight/event/keywords/nodeText/trigger', () => {
  assert.equal(sanitizeBackgroundText('他住在望京路12号。他有糖尿病。邮箱是a@b.com。下周去医院复查。').text,
    '下周去医院复查。')
  assert.equal(sanitizeBackgroundItem('望京路12号见'), '')
  assert.equal(sanitizeBackgroundItem('他有糖尿病'), '')
  const parsed = parseOrganizeReply(JSON.stringify({
    midTerm: { days: [{ date: '2026-12-20', detail: '他去望京路12号办事。后来耳机找到了。',
      highlights: ['邮箱 a@b.com 联系', '耳机找到了'],
      events: [{ text: '在望京路12号见面', sourceIds: ['m1'] },
        { text: '耳机找到了', sourceIds: ['m1'] }], sourceIds: ['m1'] }] },
    traits: [{ subject: 'relationship', kind: 'procedure', statement: '他说困了再催睡',
      trigger: '密码是abc123', evidenceIds: ['m1'] }],
    facts: [{ title: '搬家', content: '他搬到望京路12号了，邮箱a@b.com', sensitive: true,
      keywords: '搬家 密码 abc123 望京路12号 a@b.com', evidenceIds: ['m1'],
      event: { title: '搬家', status: 'open', nodeText: '密码是hunter2，去望京路12号签约' } }],
  }))
  assert.doesNotMatch(JSON.stringify(parsed), /望京路12号|a@b\.com|hunter2|abc123/)
  assert.match(parsed.days[0].detail, /耳机找到了/)
  assert.deepEqual(parsed.days[0].highlights, ['耳机找到了'])
  assert.equal(parsed.traits.length, 0, '敏感 trigger 的 procedure 整条剔除')
  assert.equal(parsed.facts[0].keywords, '搬家')
  // 画像 trigger 单独验
  assert.equal(parseProfileReply(JSON.stringify({ traits: [{ subject: 'relationship',
    kind: 'procedure', statement: '他说困了再催睡', trigger: '困了', evidenceIds: ['m1'] }] })).length, 1)
})

test('P1-3 画像证据与速记敏感标记', async () => {
  const evidence = collectProfileEvidence({ now: NOW, bootstrap: true,
    conversations: [{ id: 's1', messages: [
      msg('m1', 'user', '我工资一万二，有糖尿病，下班晚', Date.parse('2026-12-20T10:00:00+08:00')),
      msg('m2', 'user', '我住在望京路12号', Date.parse('2026-12-20T11:00:00+08:00')),
    ] }],
    memories: [{ id: 'r1', title: '近况', content: '工资一万二，糖尿病复查', lifecycle: 'active',
      updatedAt: '2026-12-20T10:00:00+08:00' }] })
  const text = evidence.map(e => e.content).join('\n')
  assert.doesNotMatch(text, /一万二|糖尿病|望京路12号/)
  assert.ok(!evidence.some(e => e.id === 'm2'), '具体住址行整行不进画像证据')
  const notes = parseRuleQuickNotes('请记住：我住在望京路12号，有糖尿病')
  assert.equal(notes[0].sensitive, true)
  const { created } = await applyRuleQuickNotes('p1-3', {
    id: 'q1', role: 'user', sessionId: 's1', at: new Date(NOW).toISOString(),
    content: '请记住：我住在望京路12号，有糖尿病' }, { now: NOW })
  assert.equal(created[0].sensitive, true)
  assert.equal(created[0].privacyLevel, 'L2_personal')
})

test('P1-4 stillCurrent：生成期间失效/手动纠正，产出整轮不落盘', async () => {
  const y = Date.parse('2026-12-20T21:00:00+08:00')
  const conversations = [{ id: 'c1', messages: [msg('u1', 'user', '耳机落在出租车上了', y),
    msg('a1', 'assistant', '记着了', y + 1000)] }]
  const reply = JSON.stringify({ midTerm: { days: [{ date: '2026-12-20',
    detail: '耳机落在出租车上。', highlights: [], events: [], sourceIds: ['u1'] }] },
    traits: [], facts: [] })
  // 谓词失效（删会话/关开关）
  let current = true
  const storage1 = memStorage()
  const stale1 = await runOrganizeRound({ person: 'p1-4a', now: () => NOW, storage: storage1,
    timeZone: 'Asia/Shanghai', manual: true, conversations,
    stillCurrent: () => current,
    generate: async () => { current = false; return reply } })
  assert.equal(stale1.status, 'stale')
  assert.equal(readMidTermState('p1-4a', storage1).cursor, 0, '游标不推进')
  assert.deepEqual(readMidTermState('p1-4a', storage1).days, {}, '摘要不落盘')
  // 手动纠正摘要被整理轮整包覆盖的防线：指纹变化判 stale
  const storage2 = memStorage()
  const stale2 = await runOrganizeRound({ person: 'p1-4b', now: () => NOW, storage: storage2,
    timeZone: 'Asia/Shanghai', manual: true, conversations,
    generate: async () => {
      const state = readMidTermState('p1-4b', storage2)
      writeMidTermState('p1-4b', { ...state, days: { '2026-12-20': {
        date: '2026-12-20', detail: '手动纠正：耳机在书房', highlights: [], events: [],
        sourceRefs: [], updatedAt: NOW } } }, storage2)
      return reply
    } })
  assert.equal(stale2.status, 'stale')
  assert.match(readMidTermState('p1-4b', storage2).days['2026-12-20'].detail, /手动纠正/,
    '手动纠正不被整理产出覆盖')
})

test('P1-5 非流式超时：挂起按时抛 timeout 解堵，外部中止原样传播', async () => {
  await assert.rejects(
    withBackgroundTimeout(() => new Promise(() => {}), { timeoutMs: 30 }),
    error => error.code === 'timeout')
  // run 理 signal 时收到 abort
  let aborted = false
  await assert.rejects(withBackgroundTimeout(signal => new Promise((_, reject) => {
    signal.addEventListener('abort', () => { aborted = true; reject(signal.reason) })
  }), { timeoutMs: 30 }), error => error.code === 'timeout')
  assert.equal(aborted, true)
  // 正常完成不受影响
  assert.equal(await withBackgroundTimeout(async () => 'ok', { timeoutMs: 1000 }), 'ok')
  // 外部中止不冒充超时
  const controller = new AbortController()
  const pending = withBackgroundTimeout(() => new Promise(() => {}),
    { timeoutMs: 60000, signal: controller.signal })
  controller.abort(new Error('用户取消'))
  await assert.rejects(pending, /用户取消/)
})

test('P1-6 工作流认领租约：被杀后过期恢复重试，一次性不丢不删', () => {
  const storage = memStorage()
  const w = createLifeWorkflow('a', { name: '一次任务', trigger: { type: 'once' },
    nextWakeInMinutes: 5, deleteAfterRun: true }, NOW, storage)
  const claimed = claimLifeWorkflow('a', w.id, NOW + 6 * 60000, storage)
  assert.ok(claimed.claimExpiresAt > NOW, '认领落租约')
  assert.equal(claimLifeWorkflow('a', w.id, NOW + 7 * 60000, storage), null, '租约内不双跑')
  // 模拟运行中被杀：不 finish，租约过期后 due 检查自动恢复
  const afterLease = NOW + 6 * 60000 + WORKFLOW_CLAIM_LEASE_MS + 1000
  assert.equal(dueLifeWorkflows('a', afterLease, storage).length, 0, '刚恢复先退避，不立即重跑')
  const stored = listLifeWorkflows('a', storage)[0]
  assert.ok(stored.nextWakeAt > afterLease, '已排重试时间')
  assert.equal(stored.claimExpiresAt, 0)
  assert.equal(stored.runs.at(-1).failed, true, '中断留失败记录，面板看得见')
  assert.equal(dueLifeWorkflows('a', stored.nextWakeAt + 1, storage).length, 1, '退避后重新 due')
  // 隔夜重开：退避已过，恢复即 due
  claimLifeWorkflow('a', w.id, stored.nextWakeAt + 1, storage)
  const nextDay = stored.nextWakeAt + 86400000
  assert.equal(dueLifeWorkflows('a', nextDay, storage).length, 1)
  // 正常 finish 清租约，一次性成功自删照旧
  claimLifeWorkflow('a', w.id, nextDay + 1, storage)
  const done = finishLifeWorkflow('a', w.id, { summary: '做完了' }, nextDay + 2, storage)
  assert.equal(done.deleted, true)
})

test('P1-6 租约恢复不覆盖助手已定的下一次唤醒，update 不清租约', () => {
  const storage = memStorage()
  const w = createLifeWorkflow('a', { name: '每日逛逛', trigger: { type: 'daily', time: '10:00' } },
    NOW, storage)
  const dueAt = listLifeWorkflows('a', storage)[0].nextWakeAt
  claimLifeWorkflow('a', w.id, dueAt, storage)
  // 运行中助手定下一次唤醒（update 不清租约）
  updateLifeWorkflow('a', w.id, { nextWakeInMinutes: 120, nextWakeReason: '两小时后再看' },
    dueAt + 60000, storage)
  assert.ok(listLifeWorkflows('a', storage)[0].claimExpiresAt > 0, 'update 后租约仍在')
  const recovered = recoverExpiredWorkflowClaims('a', dueAt + WORKFLOW_CLAIM_LEASE_MS + 1000, storage)
  assert.equal(recovered[0].rescheduled, true)
  const stored = listLifeWorkflows('a', storage)[0]
  assert.equal(stored.nextWakeAt, dueAt + 60000 + 120 * 60000, '助手定的唤醒保留')
  assert.equal(stored.claimExpiresAt, 0)
  assert.equal(stored.runs.length, 0, '已续排的不记失败')
})
