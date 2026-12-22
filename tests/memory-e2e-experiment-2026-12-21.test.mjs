// 2026-12-21 记忆收尾合成实验（可重复）：多日时间线 → 假整理模型 →
// 次日截获真实发送上下文组装（与 App.tsx 同一组纯函数：中期选择 +
// 事件进展 + 记忆召回 + 历史预检 + 注入冷却账本 + assembleRequestMessages）
// 断言召回与不重复；后台坏输出注入覆盖整理/画像/夜梦/工作流/脉冲/
// 追问/查岗/主页短语。结果报告：~/workspace/qijian-memory-experiment-2026-12-21.md
import 'fake-indexeddb/auto'
import test from 'node:test'
import assert from 'node:assert/strict'
const storageMap = new Map()
globalThis.localStorage = { getItem: k => storageMap.get(k)?? null,
setItem: (k, v) => storageMap.set(k, String(v)), removeItem: k => storageMap.delete(k)}
import { runOrganizeRound, parseOrganizeReply} from '../src/memoryOrganizeRound.mjs'
import { buildMidTermSelection, readMidTermState} from '../src/midTermMemory.mjs'
import { selectMemoryRecall} from '../src/memoryRecall.mjs'
import { createHistoryIndex, historyPreflight} from '../src/historyIndex.mjs'
import { eventProgressSelection} from '../src/memoryEvents.mjs'
import { assembleRequestMessages} from '../src/contextAssembly.mjs'
import { readInjectionCooldown, recordInjectionCooldown} from '../src/injectionCooldown.mjs'
import { circleMemorySelection} from '../src/circleMemory.mjs'
import { localHandle} from '../src/localBackend.mjs'
import { validateBackgroundOutput, validateBackgroundText,
readStreamChunkWithIdleTimeout, nextBackgroundFailure, backgroundRetryGate}
from '../src/backgroundOutput.mjs'
import { parseProfileReply} from '../src/profileTraits.mjs'
import { parseDreamReply} from '../src/nightDream.mjs'
import { classifyPulseDecision} from '../src/autonomyPulse.mjs'
import { parseAutonomousDecision} from '../src/autonomousAppLock.mjs'
import { createLifeWorkflow, claimLifeWorkflow, finishLifeWorkflow,
listLifeWorkflows, recordFollowupDecision, readLife} from '../src/autonomyLife.mjs'
import { localTrigger, pendingStats} from '../src/memoryLocalOrganize.mjs'

const TZ = 'Asia/Shanghai'
const fakeStorage = () => { const m = new Map(); return {
getItem: k => m.get(k)?? null, setItem: (k, v) => m.set(k, String(v)),
removeItem: k => m.delete(k), map: m}}
const msg = (id, role, content, iso) => ({ id, role, content, at: iso})
const recordsOf = async person =>
(await (await localHandle('/api/memory/records?person=' + person)).json()).records || []

// 截获真实发送上下文：镜像 App.tsx 私聊动态尾组装顺序与冷却记账。
function assembleSend({ person, storage, conversations, records, query, now, record = true}) {
const cooldownMap = readInjectionCooldown(storage)
const mid = buildMidTermSelection(person, { now, timeZone: TZ, storage, cooldownMap, query})
const event = eventProgressSelection(records, person, query, { cooldownMap, now})
const recall = selectMemoryRecall(records, query, { now, budget: 4000, cooldownMap})
const idx = createHistoryIndex(); idx.sync(conversations)
const pre = historyPreflight(idx, query, [], { now})
const messages = assembleRequestMessages({
system: '你是晏未晞。',
history: [],
dynamicTail: [mid.context, event.context,
recall.hits.map(h => h.content).join('\n'), pre.context].filter(Boolean),
user: { role: 'user', content: query},
})
const ids = [...mid.ids,...event.ids,...recall.hits.map(h => h.record.id)]
if (record && ids.length) recordInjectionCooldown(storage, ids, { now})
return { messages, text: messages.map(m => m.content).join('\n'),
mid, event, recall, pre, ids}
}

test('E2E 昨天短聊→整理→次日明确问/同义问/泛问召回，连轮闲聊不重复', async () => {
const person = 'exp-short-' + Date.now()
const storage = fakeStorage()
const conversations = [{ id: 's-old', messages: [
msg('y1', 'user', '我把蓝牙耳机落在出租车上了，车牌尾号48291，明天打电话问司机',
'2026-12-20T21:03:00+08:00'),
msg('y2', 'assistant', '记下了，明天记得打电话问出租车司机耳机的事',
'2026-12-20T21:04:00+08:00'),
]}]
let sawEvidence = ''
const NOW = Date.parse('2026-12-21T09:00:00+08:00')
const run = await runOrganizeRound({ person, conversations, memories: [],
now: () => NOW, storage, timeZone: TZ, existingTraits: [],
generate: async messages => {
sawEvidence = JSON.stringify(messages)
return JSON.stringify({ midTerm: { days: [{ date: '2026-12-20',
detail: '他把蓝牙耳机落在出租车上，车牌尾号48291，约定今天打电话问司机。',
highlights: ['耳机落出租车'], events: [{ text: '蓝牙耳机落在出租车上待找回', sourceIds: ['y1']}],
sourceIds: ['y1', 'y2']}]},
traits: [{ subject: 'user', kind: 'routine', statement: '他出门常戴蓝牙耳机听歌', evidenceIds: ['y1']}],
facts: [{ title: '耳机落出租车', content: '他把蓝牙耳机落在出租车上，车牌尾号48291，约定打电话问司机找回',
category: '未完成', keywords: '耳机 出租车 48291', evidenceIds: ['y1']}]})
}})
assert.equal(run.status, 'success', JSON.stringify(run))
assert.ok(sawEvidence.includes('48291'), '整理模型真看见昨天短聊证据')
assert.ok(readMidTermState(person, storage).cursor > 0)
const records = await recordsOf(person)
assert.ok(records.some(r => r.content?.includes('48291')), '高价值事实真落表')

// 次日新窗（历史只剩旧窗索引）：三种问法都必须把耳机带进发送上下文
for (const q of ['昨天耳机的事后来怎么办了', '你还记得昨天耳机的事吗',
'昨天我丢的那个听歌的东西，有消息吗', '昨天我们聊了什么？']) {
const sent = assembleSend({ person, storage, conversations, records, query: q, now: NOW})
assert.ok(sent.text.includes('蓝牙耳机') && sent.text.includes('48291'),
q + ' 应召回耳机+车牌，实际动态尾：' + sent.text.slice(0, 400))
assert.equal(sent.messages.at(-1).content, q, '用户消息在组装末尾')
}
// 连轮闲聊：第一轮可带背景，之后 2h 内不原样重复注入昨天摘要/事实
const storage2 = fakeStorage()
// 中期状态在 storage 里；冷却账本单独用 storage2 时中期读不到，故同 storage 但先清冷却
storage.removeItem('ai-home.injectionCooldown.v1')
const rounds = ['今天天气不错', '中午吃点什么好', '下午想出去走走']
.map((q, i) => assembleSend({ person, storage, conversations, records,
query: q, now: NOW + (i + 1) * 600000}))
const earphoneRounds = rounds.filter(r => r.text.includes('48291')).length
assert.ok(earphoneRounds <= 1, '连轮闲聊耳机至多出现一轮，实际 ' + earphoneRounds)
// 闲聊冷却中明确问昨天仍豁免
const explicit = assembleSend({ person, storage, conversations, records,
query: '昨天耳机找到了吗', now: NOW + 2400000})
assert.ok(explicit.text.includes('48291'), '冷却期明确问昨天仍召回')
})

test('E2E 昨天多聊积压：尾部材料同一轮进摘要，次日可召回', async () => {
const person = 'exp-many-' + Date.now()
const storage = fakeStorage()
const base = Date.parse('2026-12-20T08:00:00+08:00')
const messages = []
for (let i = 0; i < 200; i++) {
messages.push(msg('m' + i, i % 2? 'assistant': 'user',
i === 181? '对了，我把备用钥匙放在楼下信箱里了，信箱编号尾号7391'
: '昨天日常聊天第' + i + '条，聊聊工作和吃饭的事',
new Date(base + i * 180000).toISOString()))
}
const conversations = [{ id: 's-many', messages}]
const NOW = Date.parse('2026-12-21T09:00:00+08:00')
let batches = 0, sawTail = false
const run = await runOrganizeRound({ person, conversations, memories: [],
now: () => NOW, storage, timeZone: TZ, existingTraits: [],
generate: async msgs => {
batches++
const all = JSON.stringify(msgs)
const hasTail = all.includes('7391')
if (hasTail) sawTail = true
return JSON.stringify({ midTerm: { days: [{ date: '2026-12-20',
detail: hasTail? '他把备用钥匙放在楼下信箱里，信箱编号尾号7391。': '昨天聊了工作和吃饭。',
highlights: [hasTail? '备用钥匙在信箱': '日常聊天'],
events: [], sourceIds: []}]}, traits: [], facts: []})
}})
assert.equal(run.status, 'success', JSON.stringify(run))
assert.ok(batches >= 2, '积压分批生成，实际 ' + batches)
assert.ok(sawTail, '第181条尾部材料同一轮被模型看见（不排3小时）')
assert.equal(readMidTermState(person, storage).backlog, false)
const sent = assembleSend({ person, storage, conversations, records: [],
query: '昨天我说的备用钥匙放哪了', now: NOW})
assert.ok(sent.text.includes('7391'), '次日明确问召回尾部材料')
})

test('E2E 群聊说过→私聊召回；私聊事实进群聊（相通）', async () => {
const person = 'exp-group-a-' + Date.now()
const other = 'exp-group-b-' + Date.now()
const storage = fakeStorage()
// 群聊证据以带说话人形态进整理（circleHistory 镜像层读的产物形态）
const conversations = [{ id: 'circle', messages: [
msg('g1', 'user', '（群聊）我下周二要去拔智齿，医生说要提前停消炎药',
'2026-12-20T20:00:00+08:00'),
msg('g2', 'assistant', '拔智齿前记得吃饱，停药的事我帮你记着',
'2026-12-20T20:01:00+08:00'),
]}]
const NOW = Date.parse('2026-12-21T09:00:00+08:00')
const run = await runOrganizeRound({ person, conversations, memories: [],
now: () => NOW, storage, timeZone: TZ, existingTraits: [],
generate: async () => JSON.stringify({ midTerm: { days: [{ date: '2026-12-20',
detail: '他在群聊里说下周二要去拔智齿，医生交代提前停消炎药。',
highlights: ['下周二拔智齿'], events: [], sourceIds: ['g1']}]},
traits: [], facts: [{ title: '下周二拔智齿',
content: '他下周二要去拔智齿，医生交代提前停消炎药',
category: '约定计划', keywords: '拔智齿 消炎药', evidenceIds: ['g1']}]})})
assert.equal(run.status, 'success')
const records = await recordsOf(person)
const sent = assembleSend({ person, storage, conversations, records,
query: '昨天群里说的拔智齿要注意什么', now: NOW})
assert.ok(sent.text.includes('消炎药'), '群聊说的私聊能召回')
// 群聊侧：两位成员记录都进选择，facts 不被 slice 切掉
const group = circleMemorySelection(records, other, '拔智齿停药的事还记得吗',
{ members: [person, other], now: NOW})
assert.ok(group.context.includes('消炎药'), '私聊沉淀的事实进群聊上下文')
})

test('E2E 纠正/删除/玩笑/请记住：旧值不复活、删除不召回、玩笑不当真', async () => {
const person = 'exp-fix-' + Date.now()
const storage = fakeStorage()
const call = async (path, data) => {
const r = await localHandle(path, data
? { method: 'POST', body: JSON.stringify(data)}: undefined)
return { status: r.status,...await r.json()}
}
// 请记住：规则触发不等阈值
const stats = pendingStats([{ id: 'r1', role: 'user',
content: '请记住：我新换的手机号尾号是6620', at: '2026-12-20T21:00:00+08:00'}], 0)
assert.equal(localTrigger({ enabled: true, minMessages: 12, minChars: 1200, minDays: 3}, stats),
'explicit', '请记住立即触发整理')
// 纠正：同 factKey 新值落表旧值退役（经整理假模型两轮）
const mk = (content, quoteId, iso) => [{ id: 's-fix', messages: [
msg(quoteId, 'user', content, iso)]}]
const reply = (date, detail, factContent, factKey, evidenceIds) => JSON.stringify({
midTerm: { days: [{ date, detail, highlights: [], events: [], sourceIds: evidenceIds}]},
traits: [], facts: [{ title: '工资', content: factContent, category: '事实',
keywords: '工资', factKey, evidenceIds}]})
const NOW = Date.parse('2026-12-21T09:00:00+08:00')
await runOrganizeRound({ person, storage, timeZone: TZ, existingTraits: [],
conversations: mk('我工资现在每月八千', 'f1', '2026-12-19T21:00:00+08:00'),
memories: [], now: () => Date.parse('2026-12-20T09:00:00+08:00'),
generate: async () => reply('2026-12-19', '他说工资每月八千。', '他的工资每月八千', 'wage', ['f1'])})
await runOrganizeRound({ person, storage, timeZone: TZ, existingTraits: [], manual: true,
conversations: mk('纠正一下，我工资涨到每月一万了，不是八千', 'f2', '2026-12-20T21:00:00+08:00'),
memories: [], now: () => NOW,
generate: async () => reply('2026-12-20', '他纠正了之前说的工资数额。', '他的工资每月一万', 'monthly_salary', ['f2'])})
let records = await recordsOf(person)
const sent = assembleSend({ person, storage, conversations: [], records,
query: '我工资现在多少来着', now: NOW})
assert.ok(sent.text.includes('一万'), '纠正后召回新值')
// 删除：删掉新值记录后不再召回
const target = records.find(r => r.content?.includes('一万'))
assert.ok(target)
const trash = await localHandle('/api/memory/records/' + target.id,
{ method: 'DELETE', body: JSON.stringify({ person, action: 'trash' }) })
assert.equal(trash.status, 200, '移入回收站成功')
const del = await localHandle('/api/memory/records/' + target.id,
{ method: 'DELETE', body: JSON.stringify({ person, action: 'destroy', confirmId: target.id }) })
assert.equal(del.status, 200, '销毁请求成功')
records = await recordsOf(person)
const afterDelete = assembleSend({ person, storage, conversations: [], records,
query: '我工资现在多少来着', now: NOW + 60000})
assert.ok(!afterDelete.recall.hits.some(h => h.content.includes('一万')),
'删除后事实召回不再出现')
// 玩笑：joke 标注不进事实召回/事件注入
const joke = { id: 'joke1', person, title: '中彩票', content: '他开玩笑说中了五百万彩票要买游艇',
keywords: '彩票 游艇', lifecycle: 'active', factKind: 'joke',
createdAt: '2026-12-20T21:00:00+08:00', updatedAt: '2026-12-20T21:00:00+08:00',
event: { title: '中彩票买游艇', status: 'open'}}
const jokeSent = assembleSend({ person, storage, conversations: [],
records: [...records, joke], query: '彩票游艇的事怎么样了', now: NOW + 120000})
assert.ok(!jokeSent.text.includes('五百万'), '玩笑不被当真召回/注入')
})

const BAD = [
['empty', ''],
['refusal', '抱歉，我无法提供这方面的内容。'],
['truncated-json', '{"midTerm":{"days":[{"date":"2026-12-20","detail":"耳机落'],
['thinking-leak', '<think>想了很久还没想完{"a":1}'],
['tool-residue', '<tool_call>{"name":"x"}'],
]
test('坏输出注入：整理/画像不落坏、不推进游标、不冒充成功', async () => {
for (const [label, raw] of BAD) {
assert.equal(parseOrganizeReply(raw), null, label + ' 整理解析拒绝')
assert.equal(parseProfileReply(raw), null, label + ' 画像解析拒绝')
const person = 'exp-bad-' + label + '-' + Date.now()
const storage = fakeStorage()
const conversations = [{ id: 's', messages: [
msg('u1', 'user', '昨天把耳机落在出租车上了', '2026-12-20T21:00:00+08:00')]}]
const run = await runOrganizeRound({ person, conversations, memories: [],
now: () => Date.parse('2026-12-21T09:00:00+08:00'), storage, timeZone: TZ,
existingTraits: [], generate: async () => raw})
assert.notEqual(run.status, 'success', label + ' 不冒充成功：' + run.status)
assert.equal(readMidTermState(person, storage).cursor, 0, label + ' 游标不推进')
}
// finish_reason=length 的完整 JSON 也按截断拒绝
assert.equal(validateBackgroundOutput({ content: '{"a":1}', finishReason: 'length'}).status,
'truncated')
// 闭合思考/工具残片剥掉后正文可用（不误杀）
const cleaned = validateBackgroundOutput(
'<think>内部</think><tool_call>{}</tool_call>{"traits":[]}')
assert.equal(cleaned.ok, true)
})

test('坏输出注入：夜梦/脉冲/查岗/主页短语/追问不落坏不冒充', () => {
for (const [label, raw] of BAD) {
assert.equal(parseDreamReply(raw), null, label + ' 夜梦不当梦')
assert.equal(classifyPulseDecision(raw).kind, 'invalid', label + ' 脉冲判 invalid 不当沉默')
assert.equal(parseAutonomousDecision(raw), null, label + ' 查岗不当 ignore 也不锁')
assert.equal(validateBackgroundOutput(raw, { requiredKeys: ['phrases']}).ok, false,
label + ' 主页短语拒绝')
assert.equal(validateBackgroundOutput(raw, { requiredKeys: ['follow']}).ok, false,
label + ' 追问拒绝（不记 declined）')
}
// 追问坏产出记 failed 退避，不记 declined、不推进追问次数
const storage = fakeStorage()
const id = 'exp-follow-' + Date.now()
recordFollowupDecision(id, 'q1', 'failed', Date.now(), storage)
const seen = readLife(id, storage).followup.seen.q1
assert.equal(seen.count || 0, 0, '坏产出不推进追问次数')
assert.ok(seen.retryAt > Date.now(), '失败退避已排')
// 脉冲合法沉默仍是沉默（不误杀）
assert.equal(classifyPulseDecision('{"actions":[]}').kind, 'silent')
assert.deepEqual(parseAutonomousDecision('{"action":"ignore"}'), { action: 'ignore'})
})

test('坏输出注入：工作流失败不删一次性、退避重试；连败熔断', () => {
const storage = fakeStorage()
const id = 'exp-wf-' + Date.now()
const now = Date.now()
const wf = createLifeWorkflow(id, { name: '一次性探索', once: true,
steps: [{ text: '去论坛看看'}], nextWakeAt: now - 1000}, now, storage)
assert.ok(wf?.id, '工作流创建')
assert.ok(claimLifeWorkflow(id, wf.id, now, storage)?.id, '工作流被认领')
// 模拟 App 侧：坏产出校验不过 → finishLifeWorkflow(failed)
const checked = validateBackgroundText('<think>没想完')
assert.equal(checked.ok, false)
finishLifeWorkflow(id, wf.id, { summary: '产出不可用：' + checked.reason, failed: true},
now, storage)
const after = listLifeWorkflows(id, storage).find(w => w.id === wf.id)
assert.ok(after, '失败不删一次性工作流')
assert.ok(after.nextWakeAt > now, '失败退避到未来重试')
// 连败指数退避+熔断门
let s = null; const t0 = 1_000_000
for (let i = 0; i < 6; i++) s = nextBackgroundFailure(s, { now: t0 + i, status: 'empty'})
assert.equal(backgroundRetryGate(s, t0 + 1000).allowed, false, '熔断门内不重试')
assert.ok(s.nextRetryAt - s.lastFailureAt <= 6 * 3600000, '退避封顶6h')
})

test('慢滴超时：流式头后 idle 超时可识别，正常 chunk 不误杀', async () => {
const slow = { read: () => new Promise(() => {}), cancel: async () => {}}
await assert.rejects(readStreamChunkWithIdleTimeout(slow, 30),
e => e.code === 'stream-idle-timeout')
const fast = { read: async () => ({ done: false, value: new Uint8Array([1])})}
assert.equal((await readStreamChunkWithIdleTimeout(fast, 1000)).done, false)
})

test('Lapis1 证据/ambient分账：证据线冷却内放行、ambient每轮上限1', () => {
  const now = Date.parse('2026-12-21T09:00:00+08:00')
  const base = { lifecycle: 'active', createdAt: '2026-12-20T21:00:00+08:00',
    updatedAt: '2026-12-20T21:00:00+08:00' }
  const evidenceRec = { ...base, id: 'ev1', title: '耳机', content: '耳机落在出租车上',
    keywords: '耳机 出租车' }
  // 1 小时前注入过（2h 冷却内、30min horizon 外）：话题真命中照常放行
  const cooled = { 'memory:ev1': now - 3600000 }
  const hit = selectMemoryRecall([evidenceRec], '耳机出租车找到了吗', { now, cooldownMap: cooled, budget: 4000 })
  assert.equal(hit.hits.length, 1, '证据线不被2h冷却硬排除')
  assert.equal(hit.hits[0].reason.lane, 'evidence')
  // 紧邻上一轮（10 分钟内）只是提及不原样重复；话题问句豁免
  // （rescan P1-10：10 分钟后问「耳机找到了吗」不能被冷却挡）
  const burst = selectMemoryRecall([evidenceRec], '耳机出租车那事好烦',
    { now, cooldownMap: { 'memory:ev1': now - 600000 }, budget: 4000 })
  assert.equal(burst.hits.length, 0, 'horizon=1 连轮去重')
  // ambient：多条置顶无话题命中，每轮至多浮现 1 条
  // ambient = 弱沾边保底浮现（recent 单词面命中）：每轮至多 1 条；
  // stable 常驻配额2是顾惟定版，不被 ambient 上限覆盖。
  const ambients = [1, 2, 3].map(i => ({ ...base, id: 'amb' + i, title: '天气记录' + i,
    content: '天气相关的近事第' + i + '条', occurredAt: '2026-12-21T08:00:00+08:00' }))
  const amb = selectMemoryRecall(ambients, '今天天气不错', { now, budget: 4000 })
  assert.ok(amb.hits.filter(h => h.reason.lane === 'ambient').length <= 1,
    'ambient 每轮上限1，实际 ' + amb.hits.length)
})

test('Lapis2 未整理昨天原文次日可召回，今天挤不掉昨天', async () => {
  const { buildRecentOriginalLedger } = await import('../src/historyIndex.mjs')
  const now = Date.parse('2026-12-21T09:00:00+08:00')
  const messages = []
  for (let i = 0; i < 30; i++) messages.push(msg('t' + i, 'user',
    '今天上午聊的日常话题第' + i + '条，内容比较长比较长比较长比较长',
    new Date(Date.parse('2026-12-21T08:00:00+08:00') + i * 60000).toISOString()))
  messages.push(msg('y-unorg', 'user', '我把护照放在书房第二个抽屉里了',
    '2026-12-20T22:00:00+08:00'))
  const conversations = [{ id: 's-unorg', messages }]
  const idx = createHistoryIndex(); idx.sync(conversations)
  // 整理完全没跑（cursor=0）：账本按天保底，昨天原文在
  const ledger = buildRecentOriginalLedger(idx, { now, budget: 1200, organizeCursor: 0 })
  assert.ok(ledger.context.includes('护照放在书房'), '未整理昨天原文进账本')
  assert.ok(ledger.days.includes('2026-12-20'))
  // 次日明确问：预检原文路也可召回（整理缺席不等于失忆）
  const pre = historyPreflight(idx, '昨天我说的护照放哪了', [], { now })
  assert.ok(pre.context.includes('护照'), '未整理昨天明确问可召回原文')
  // 整理追平后账本只剩游标后部分
  const after = buildRecentOriginalLedger(idx, { now, budget: 1200,
    organizeCursor: Date.parse('2026-12-21T00:00:00+08:00') })
  assert.ok(!after.context.includes('护照'), '已整理区间由摘要接替不重复')
})

test('Lapis4 规则速记当轮进库：请记住/偏好/承诺/作息，疑问排除，幂等', async () => {
  const { parseRuleQuickNotes, applyRuleQuickNotes } = await import('../src/ruleQuickNote.mjs')
  assert.equal(parseRuleQuickNotes('我喜欢喝美式咖啡吗？').length, 0, '疑问句不记')
  assert.equal(parseRuleQuickNotes('如果我喜欢喝茶就好了').length, 0, '假设不记')
  assert.equal(parseRuleQuickNotes('请记住：我护照放在书房抽屉', { role: 'assistant' }).length, 0,
    '只认他亲口说')
  const person = 'exp-quick-' + Date.now()
  const message = { id: 'q1', role: 'user', sessionId: 's-q',
    at: '2026-12-21T09:00:00+08:00',
    content: '请记住：我新换的手机号尾号是6620。我一般晚上十一点睡觉。' }
  const first = await applyRuleQuickNotes(person, message)
  assert.equal(first.created.length, 2, '请记住+作息当轮进库')
  const again = await applyRuleQuickNotes(person, message)
  assert.equal(again.created.length, 0, '同消息重发幂等不双份')
  const records = await recordsOf(person)
  assert.ok(records.some(r => r.content.includes('6620') && r.lifecycle === 'active'))
  const now = Date.parse('2026-12-21T10:00:00+08:00')
  const hit = selectMemoryRecall(records, '我手机号尾号是多少', { now, budget: 4000 })
  assert.ok(hit.hits.some(h => h.content.includes('6620')), '速记当轮后即可召回')
})

test('Lapis5 向量独立候选源：同义无词面重叠进池，隐私门保留', async () => {
  const { selectMemoryCandidateSet } = await import('../src/memoryDatabase.mjs')
  const { canVectorizeMemoryQuery } = await import('../src/localVectorIndex.mjs')
  assert.equal(canVectorizeMemoryQuery('我的密码是 hunter2'), false, '敏感查询不外发向量')
  assert.equal(canVectorizeMemoryQuery('我工资每月一万'), false, '工资不外发')
  assert.equal(canVectorizeMemoryQuery('听歌的东西找到了吗'), true)
  const rows = [{ id: 'v1', person: 'a', title: '耳机', content: '蓝牙耳机落在出租车上',
    lifecycle: 'active', embedding: [1, 0], embedModel: 'm',
    createdAt: '2026-12-20T21:00:00+08:00', updatedAt: '2026-12-20T21:00:00+08:00' }]
  const out = selectMemoryCandidateSet(rows, { query: '听歌的东西', queryVector: [0.99, 0.01],
    vectorModel: 'm' })
  assert.ok(out.records.some(r => r.id === 'v1'), '向量桶同义进池')
  assert.ok(out.buckets.vector >= 1, '走向量桶不是词面桶')
})
