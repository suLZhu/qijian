// P2 召回与发包去重：全部合成夹具，不含真实聊天/记忆/密钥。
// 普通线路在 chatRouteRunner 真正发送前用 fetchImpl 截获完整 JSON 校验。
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync} from 'node:fs'
import { createHistoryIndex, historyPreflight, numericTokens} from '../src/historyIndex.mjs'
import { searchMessageList, searchCurrentConversation} from '../src/contextCompression.mjs'
import { assembleRequestMessages, partitionWorldEntries, triggeredWorldBySlot, insertDepthWorldMessages, excludeRecallHitsById} from '../src/contextAssembly.mjs'
import { runRouteChat} from '../src/chatRouteRunner.mjs'
import { buildAnthropicRequest, buildResponsesRequest, buildGeminiRequest} from '../src/providerProtocols.mjs'

const T = (d, h = 10) => new Date(2026, 11, d, h).toISOString()
function numericIndex() {
const idx = createHistoryIndex()
idx.sync([{ id: 'w', title: '合成窗', messages: [
{ id: 'n123', role: 'user', at: T(10), content: '合成订单编号是 123，备注江边'},
{ id: 'n1234', role: 'user', at: T(11), content: '合成订单编号是 1234，备注江边'},
{ id: 'n5', role: 'assistant', at: T(10), content: '合成数量定为 5 个'},
{ id: 'n15', role: 'assistant', at: T(11), content: '合成数量定为 15 个'},
{ id: 'nfull', role: 'user', at: T(9), content: '合成暗号是 ４５６ 号'},
{ id: 'nmix', role: 'user', at: T(8), content: '合成订单 789 已确认'},
{ id: 'nword', role: 'user', at: T(12), content: '合成订单还在处理中'},
]}])
return idx
}

test('P2-1 纯数字查询不再提前返回空，边界不误命中更长数字串', () => {
const idx = numericIndex()
assert.deepEqual(idx.search('123').map(h => h.id), ['n123'])
assert.deepEqual(idx.search('1234').map(h => h.id), ['n1234'])
assert.deepEqual(numericTokens('编号１２３与3.14'), ['123', '3.14'])
})

test('P2-1 全半角互查与单个数字查询', () => {
const idx = numericIndex()
assert.deepEqual(idx.search('456').map(h => h.id), ['nfull'])
assert.deepEqual(idx.search('１２３').map(h => h.id), ['n123'])
assert.deepEqual(idx.search('5').map(h => h.id), ['n5'])
})

test('P2-1 中数混搜：数字+中文双命中排在只命中中文之前', () => {
const idx = numericIndex()
const hits = idx.search('订单789')
assert.equal(hits[0].id, 'nmix')
assert.ok(hits.findIndex(h => h.id === 'nmix') < hits.findIndex(h => h.id === 'nword'))
})

test('P2-1 详情召回同语义且透传原消息 ID', () => {
const history = [
{ id: 'd1', role: 'user', at: T(10), content: '合成订单编号是 123'},
{ id: 'd2', role: 'user', at: T(11), content: '合成订单编号是 1234'},
{ id: 'd3', role: 'user', at: T(9), content: '合成暗号 ４５６'},
]
assert.deepEqual(searchMessageList(history, '１２３').map(h => h.id), ['d1'])
const detail = searchCurrentConversation({ person: 'p', sessionId: 's', history, query: '456'})
assert.deepEqual(detail.map(h => h.id), ['d3'])
})

const NOW = new Date(2026, 11, 13, 15).getTime() // 12-13；昨天=12-12，今天=12-13
function dayIndex(rows) {
const idx = createHistoryIndex()
idx.sync([{ id: 'w', title: '合成窗', messages: rows}])
return idx
}

test('P2-2 昨天兜底保留日期范围：只召回昨天不串今天', () => {
const idx = dayIndex([
{ id: 'y1', role: 'user', at: T(12, 9), content: '江边日落胶片相机约定，昨天独有标记甲'},
{ id: 't1', role: 'user', at: T(13, 9), content: '江边日落胶片相机约定，今天独有标记乙'},
])
const pre = historyPreflight(idx, '昨天呢', [{ role: 'user', content: '江边日落胶片相机'}], { now: NOW})
assert.match(pre.context, /昨天独有标记甲/)
assert.doesNotMatch(pre.context, /今天独有标记乙/)
assert.equal(pre.diagnostic.outcome, 'injected')
})

test('P2-2 昨天无命中但今天有：没命中，不拿今天兜底', () => {
const idx = dayIndex([
{ id: 't1', role: 'user', at: T(13, 9), content: '江边日落胶片相机约定，今天独有标记乙'},
])
const pre = historyPreflight(idx, '昨天呢', [{ role: 'user', content: '江边日落胶片相机'}], { now: NOW})
assert.equal(pre.context, '')
assert.equal(pre.diagnostic.outcome, 'no-hit')
})

test('P2-2 昨天单强词命中注入（批1 单强词），与没命中区分', () => {
const idx = dayIndex([
{ id: 'y1', role: 'user', at: T(12, 9), content: '随口提了一句胶片'},
{ id: 'n1', role: 'user', at: T(12, 10), content: '无关合成闲聊一'},
{ id: 'n2', role: 'user', at: T(12, 11), content: '无关合成闲聊二'},
])
const pre = historyPreflight(idx, '昨天胶片', [], { now: NOW})
assert.match(pre.context, /胶片/, '单强词胶片明确问昨天可注入')
assert.equal(pre.diagnostic.outcome, 'injected')
assert.ok(pre.diagnostic.searched >= 1)
})

test('P2-3 系统深度条目单点归位，截获 JSON 中恰出现一次', async () => {
const matched = [
{ id: 'stable1', title: '常驻合成', content: '常驻合成内容', always: true, target: 'system', position: 'tail'},
{ id: 'depth1', title: '深度合成', content: '深度合成独有内容', always: false, target: 'system', position: 'depth', depth: 1},
{ id: 'tail1', title: '尾部合成', content: '尾部合成内容', always: false, target: 'system', position: 'tail'},
]
const { stable, triggered} = partitionWorldEntries(matched)
const slots = triggeredWorldBySlot(triggered)
assert.deepEqual(slots.systemTail.map(e => e.id), ['tail1'])
assert.deepEqual(slots.depth.map(e => e.id), ['depth1'])
const messages = assembleRequestMessages({
system: '合成系统\n\n' + stable.map(e => e.content).join('\n'),
history: [{ role: 'user', content: '合成历史一'}, { role: 'assistant', content: '合成历史二'}],
dynamicTail: slots.systemTail.map(e => '\n' + e.content),
user: { role: 'user', content: '合成当前消息'},
})
insertDepthWorldMessages(messages, slots.depth, e => '\n' + e.content, { hasSystem: true})
// depth=1：插在距末尾（含当前 user）1 条处，即动态尾部之前、当前消息之前两格
const depthAt = messages.findIndex(m => String(m.content).includes('深度合成独有内容'))
assert.equal(depthAt, messages.length - 3)
assert.equal(messages[0].role, 'system')
assert.match(messages[0].content, /常驻合成内容/)

let captured = null
const result = await runRouteChat({
routes: [{ routeId: 'synthetic', endpoint: 'https://example.invalid/v1', apiKeys: ['synthetic-key'], model: 'synthetic-model'}],
body: { model: 'synthetic-model', messages},
timeEnabled: false,
fetchImpl: async (url, init) => {
captured = JSON.parse(init.body)
return new Response(JSON.stringify({ choices: [{ message: { role: 'assistant', content: '合成回复'}}]}), { status: 200, headers: { 'content-type': 'application/json'}})
},
})
assert.equal(result.ok, true)
const wire = JSON.stringify(captured)
assert.equal(wire.split('深度合成独有内容').length - 1, 1)
assert.equal(wire.split('尾部合成内容').length - 1, 1)
// 协议转换顺带核对：同一组消息转 Anthropic/Responses/Gemini 仍各一份
for (const converted of [buildAnthropicRequest(captured), buildResponsesRequest(captured), buildGeminiRequest(captured)]) {
assert.equal(JSON.stringify(converted).split('深度合成独有内容').length - 1, 1)
}
})

test('P2-4 详情/预检/旧原文按原消息 ID 去重，同文不同 ID 保留', () => {
const hits = [{ id: 'a', content: '合成同文'}, { id: 'b', content: '合成同文'}, { id: '', content: '合成无ID'}]
assert.deepEqual(excludeRecallHitsById(hits, new Set(['a'])).map(h => h.id), ['b', ''])
const app = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8')
assert.match(app, /for\(const hit of detailHits\)if\(hit\.id\)visibleIds\.add\(hit\.id\)/)
assert.match(app, /excludeRecallHitsById\(localRecallHits,injectedRecallIds\)/)
})

test('P2-4 空回复提示与助手正文隔离，小组件真实回执保留', async () => {
const app = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8')
assert.match(app, /接口已响应，但没有收到文本内容[^']*',usage:finalUsage,nonFactual:true,contextNote:'接口提示'/)
assert.match(app, /const widgetReceipt=!answer\.trim\(\)/)
// 下一轮发包截获：nonFactual 提示被历史过滤排除，真实回执保留
const stored = [
{ id: 'u1', role: 'user', content: '合成问题'},
{ id: 'a-empty', role: 'assistant', content: '（接口已响应，但没有收到文本内容。）', nonFactual: true, contextNote: '接口提示'},
{ id: 'a-widget', role: 'assistant', content: '已把「合成组件」放到小手机桌面。'},
]
const history = stored.filter(m =>!m.nonFactual).map(m => ({ role: m.role, content: m.content}))
let captured = null
const result = await runRouteChat({
routes: [{ routeId: 'synthetic', endpoint: 'https://example.invalid/v1', apiKeys: ['synthetic-key'], model: 'synthetic-model'}],
body: { model: 'synthetic-model', messages: [...history, { role: 'user', content: '合成追问'}]},
timeEnabled: false,
fetchImpl: async (url, init) => {
captured = JSON.parse(init.body)
return new Response(JSON.stringify({ choices: [{ message: { role: 'assistant', content: '合成回复'}}]}), { status: 200, headers: { 'content-type': 'application/json'}})
},
})
assert.equal(result.ok, true)
const wire = JSON.stringify(captured)
assert.doesNotMatch(wire, /接口已响应/)
assert.match(wire, /合成组件/)
})
