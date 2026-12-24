// P2-6/P2-7（53c3 再扫）发送/订阅转换/管线超时残留 + 跨形态组合测。
// 覆盖：工具参数累积上限（Anthropic/Responses/Gemini/真 sink 接线）、
// 附件保存 json 进超时 race、finish+usage 完整工具不等尾巴、
// MCP 长工具超时可配置、数组 content/audio delta 计入上限、
// 管线超时确定性（假调度器，无墙钟断言）。
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  createChatStreamEndTracker, runWithPipelineTimeout,
  resolveMcpToolTimeoutMs, MCP_TOOL_TIMEOUT_DEFAULT_MS,
} from '../src/chatSendState.mjs'
import {
  convertAnthropicStream, convertResponsesStream, sseEvents,
} from '../src/server/subscriptionChat.mjs'
import { convertGeminiStream } from '../src/providerProtocols.mjs'
import { subscriptionChatResponse } from '../src/subscriptionChatResponse.mjs'
import { loadChatMcpMount, clearChatMcpCatalogCache } from '../src/chatMcpMount.mjs'

const streamOf = text => new ReadableStream({
  start(controller) { controller.enqueue(new TextEncoder().encode(text)); controller.close() },
})
const sink = () => {
  const out = { text: '', tools: null, finish: '', usage: null }
  return {
    out,
    text(delta) { out.text += delta },
    reasoning() {},
    setTools(tools, finish) { out.tools = tools; out.finish = finish },
    setUsage(usage) { out.usage = usage },
  }
}
const sse = payload => 'data: ' + JSON.stringify(payload) + '\n\n'

// ── 工具参数累积上限：三种协议形态 ─────────────────────────────
test('P2-6 Anthropic partial_json 累积越限明示报错，不交付截断参数', async () => {
  const s = sink()
  const frames = [
    sse({ type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 't1', name: 'weather', input: {} } }),
    sse({ type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '{"city":"' + 'x'.repeat(60) } }),
    sse({ type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: 'y'.repeat(60) + '"}' } }),
  ].join('')
  await assert.rejects(
    convertAnthropicStream(streamOf(frames), s, { maxToolArgsChars: 100 }),
    /工具参数超过单轮上限（100 字）.*未执行/,
  )
  assert.equal(s.out.tools, null, '越限不得把截断参数交付 sink 执行')
})

test('P2-6 Responses 初始参数+delta 累积越限；done 整份替换不重复计数', async () => {
  const over = sink()
  const overFrames = [
    sse({ type: 'response.output_item.added', item: { id: 'i1', type: 'function_call', call_id: 'c1', name: 'weather', arguments: '{"a":"' + 'x'.repeat(50) } }),
    sse({ type: 'response.function_call_arguments.delta', item_id: 'i1', delta: 'y'.repeat(60) + '"}' }),
  ].join('')
  await assert.rejects(
    convertResponsesStream(streamOf(overFrames), over, { maxToolArgsChars: 100 }),
    /工具参数超过单轮上限/,
  )
  assert.equal(over.out.tools, null)

  // done 帧整份参数与已累积相同：按差额计，不因重复计数误杀。
  const ok = sink()
  const args = '{"city":"' + '上'.repeat(40) + '"}'
  const okFrames = [
    sse({ type: 'response.output_item.added', item: { id: 'i1', type: 'function_call', call_id: 'c1', name: 'weather', arguments: '' } }),
    sse({ type: 'response.function_call_arguments.delta', item_id: 'i1', delta: args }),
    sse({ type: 'response.output_item.done', item: { id: 'i1', type: 'function_call', call_id: 'c1', name: 'weather', arguments: args } }),
    sse({ type: 'response.completed', response: { usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } } }),
  ].join('')
  await convertResponsesStream(streamOf(okFrames), ok, { maxToolArgsChars: 100 })
  assert.equal(ok.out.tools[0].args, args)

  // done 整份替换成更长且越限：同样明示报错。
  const replaced = sink()
  const replacedFrames = [
    sse({ type: 'response.output_item.added', item: { id: 'i1', type: 'function_call', call_id: 'c1', name: 'weather', arguments: '{}' } }),
    sse({ type: 'response.output_item.done', item: { id: 'i1', type: 'function_call', call_id: 'c1', name: 'weather', arguments: '{"a":"' + 'z'.repeat(200) + '"}' } }),
  ].join('')
  await assert.rejects(
    convertResponsesStream(streamOf(replacedFrames), replaced, { maxToolArgsChars: 100 }),
    /工具参数超过单轮上限/,
  )
})

test('P2-6 Gemini 整份 functionCall 参数累积越限明示报错', async () => {
  const s = sink()
  const frames = [
    sse({ candidates: [{ content: { parts: [{ functionCall: { name: 'a', args: { x: 'x'.repeat(60) } } }] } }] }),
    sse({ candidates: [{ content: { parts: [{ functionCall: { name: 'b', args: { y: 'y'.repeat(60) } } }] }, finishReason: 'STOP' }] }),
  ].join('')
  await assert.rejects(
    convertGeminiStream(streamOf(frames), s, { maxToolArgsChars: 100 }),
    /工具参数超过单轮上限.*未执行/,
  )
  assert.equal(s.out.tools, null)
})

test('P2-6/7 跨形态接线：订阅转换越限经真 sink 输出明示 error，不发 tool_calls', async () => {
  const chunk = 'x'.repeat(600000)
  const frames = [
    sse({ type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 't1', name: 'weather', input: {} } }),
    ...[0, 1, 2, 3].map(() => sse({
      type: 'content_block_delta', index: 0,
      delta: { type: 'input_json_delta', partial_json: chunk },
    })),
  ].join('')
  const response = await subscriptionChatResponse(
    { subscriptionProtocol: 'anthropic', apiKey: 'fixture', body: { model: 'm', messages: [{ role: 'user', content: 'hi' }], stream: true } },
    {},
    async () => new Response(streamOf(frames), { status: 200, headers: { 'Content-Type': 'text/event-stream' } }),
  )
  const text = await response.text()
  assert.match(text, /工具参数超过单轮上限/, '越限必须明示到客户端')
  assert.doesNotMatch(text, /tool_calls/, '越限不得发出可执行的截断工具调用')
  assert.match(text, /\[DONE\]/, '错误收尾仍发 [DONE]，不吊住读流')
})

test('P2-6 sseEvents 单帧无分隔符无限涨封顶', async () => {
  const stream = streamOf('data: ' + 'x'.repeat(5000))
  await assert.rejects(async () => {
    for await (const _event of sseEvents(stream, { maxBufferChars: 1000 })) { /* 不应产出 */ }
  }, /模型输出超过单轮上限/)
})

// ── finish+usage 工具尾巴：完整不等、不完整才等 ─────────────────
test('P2-6 finish+usage 工具已完整立即结束，不多等 1s 尾巴宽限', () => {
  let now = 1000
  const tracker = createChatStreamEndTracker({ graceMs: 3000, toolTailGraceMs: 1000, now: () => now })
  tracker.noteChunk({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', function: { name: 'weather', arguments: '{"city":"上海"}' } }] } }] })
  tracker.noteChunk({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] })
  now = 1100
  assert.equal(tracker.noteChunk({ choices: [], usage: { total_tokens: 9 } }), true,
    '参数已闭合的工具轮 usage 一到立即结束')
})

test('P2-6 finish+usage 工具不完整才等尾巴，尾巴补完整立即结束', () => {
  let now = 1000
  const tracker = createChatStreamEndTracker({ graceMs: 3000, toolTailGraceMs: 1000, now: () => now })
  tracker.noteChunk({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', function: { name: 'weather', arguments: '{"city":' } }] } }] })
  tracker.noteChunk({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] })
  now = 1100
  assert.equal(tracker.noteChunk({ choices: [], usage: { total_tokens: 9 } }), false,
    '参数未闭合可证明需等尾巴')
  now = 1500
  assert.equal(tracker.noteChunk({
    choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '"上海"}' } }] } }],
  }), true, '尾巴把参数补完整的那一帧立即结束，不再等宽限到期')
})

test('P2-6 finish=tool_calls 但调用未到/多调用一残缺：等尾巴；无参工具不等', () => {
  let now = 1000
  const missing = createChatStreamEndTracker({ toolTailGraceMs: 1000, now: () => now })
  missing.noteChunk({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] })
  now = 1100
  assert.equal(missing.noteChunk({ choices: [], usage: { total_tokens: 1 } }), false,
    '调用本身还没到，必须等尾巴')
  now = 2099
  assert.equal(missing.expired(), false)
  now = 2100
  assert.equal(missing.expired(), true, '尾巴始终不来则宽限到期收尾')

  let now2 = 1000
  const multi = createChatStreamEndTracker({ toolTailGraceMs: 1000, now: () => now2 })
  multi.noteChunk({ choices: [{ delta: { tool_calls: [
    { index: 0, id: 'c1', function: { name: 'a', arguments: '{}' } },
    { index: 1, id: 'c2', function: { name: 'b', arguments: '{"x":' } },
  ] } }] })
  multi.noteChunk({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] })
  now2 = 1100
  assert.equal(multi.noteChunk({ choices: [], usage: { total_tokens: 1 } }), false,
    '多调用任一残缺都要等尾巴')

  const noArgs = createChatStreamEndTracker({ now: () => 1000 })
  noArgs.noteChunk({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', function: { name: 'ping', arguments: '' } }] } }] })
  noArgs.noteChunk({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] })
  assert.equal(noArgs.noteChunk({ choices: [], usage: { total_tokens: 1 } }), true,
    '无参工具参数为空即完整，不等尾巴')
})

// ── 数组 content / audio delta 计入上限 ──────────────────────────
test('P2-6 数组形态 content 与 audio delta 计入字符上限并 capped 明示', () => {
  const arrayTracker = createChatStreamEndTracker({ maxDeltaChars: 100, now: () => 1000 })
  assert.equal(arrayTracker.noteChunk({
    choices: [{ delta: { content: [{ type: 'text', text: 'x'.repeat(60) }] } }],
  }), false)
  assert.equal(arrayTracker.noteChunk({
    choices: [{ delta: { content: [{ type: 'input_audio', input_audio: { data: 'y'.repeat(60), format: 'wav' } }] } }],
  }), true, '数组 content 累积越限应 capped 结束')
  assert.equal(arrayTracker.capped, true)

  const audioTracker = createChatStreamEndTracker({ maxDeltaChars: 100, now: () => 1000 })
  assert.equal(audioTracker.noteChunk({
    choices: [{ delta: { audio: { id: 'a1', data: 'z'.repeat(120), transcript: '' } } }],
  }), true, 'audio delta data 计入上限')
  assert.equal(audioTracker.capped, true)

  // 对象形态工具参数同样计数。
  const objectArgs = createChatStreamEndTracker({ maxDeltaChars: 50, now: () => 1000 })
  assert.equal(objectArgs.noteChunk({
    choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', function: { name: 'a', arguments: { x: 'x'.repeat(60) } } }] } }],
  }), true)
  assert.equal(objectArgs.capped, true)
})

test('P2-7 发送跨形态组合：数组正文+audio+工具碎片+finish+usage 一轮收尾', () => {
  let now = 1000
  const tracker = createChatStreamEndTracker({ graceMs: 3000, toolTailGraceMs: 1000, now: () => now })
  tracker.noteChunk({ choices: [{ delta: { content: [{ type: 'text', text: '我看看' }] } }] })
  tracker.noteChunk({ choices: [{ delta: { audio: { data: 'QUJD', transcript: '我看看' } } }] })
  tracker.noteChunk({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', function: { name: 'weather', arguments: '{"city":' } }] } }] })
  tracker.noteChunk({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] })
  now = 1100
  assert.equal(tracker.noteChunk({ choices: [], usage: { total_tokens: 5 } }), false,
    '混合形态下参数残缺仍等尾巴')
  now = 1300
  assert.equal(tracker.noteChunk({
    choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '"上海"}' } }] } }],
  }), true, '尾巴补完整立即结束')
  assert.equal(tracker.capped, false)
  assert.ok(tracker.deltaChars > 0)
})

// ── 管线超时确定性 + 附件 json 挂死形态 ─────────────────────────
function fakeScheduler() {
  const state = { fire: null, cleared: false, budget: null }
  return {
    state,
    setTimeoutImpl: (fn, ms) => { state.fire = fn; state.budget = ms; return 7 },
    clearTimeoutImpl: () => { state.cleared = true },
  }
}

test('P2-7 管线超时确定性：成功/调用方停止都清定时器，不靠墙钟', async () => {
  const okScheduler = fakeScheduler()
  assert.equal(await runWithPipelineTimeout(async () => 'ok', {
    timeoutMs: 12345, label: '操作', ...okScheduler,
  }), 'ok')
  assert.equal(okScheduler.state.budget, 12345)
  assert.equal(okScheduler.state.cleared, true, '正常完成清超时定时器')

  const abortScheduler = fakeScheduler()
  const controller = new AbortController()
  const pending = runWithPipelineTimeout(
    () => new Promise(() => {}),
    { timeoutMs: 60000, signal: controller.signal, label: '操作', ...abortScheduler },
  )
  controller.abort(new Error('用户停止'))
  await assert.rejects(pending, /用户停止/)
  assert.equal(abortScheduler.state.cleared, true, '调用方停止清超时定时器')
})

test('P2-6 附件保存形态：响应头到、正文 json 挂死，超时 race 复位', async () => {
  const scheduler = fakeScheduler()
  let pipelineSignal
  // 与 persistChatMedia/saveGeneratedImage 同构：fetch 与
  // response.json() 都在 race 回调内。
  const pending = runWithPipelineTimeout(async signal => {
    pipelineSignal = signal
    const response = { ok: true, json: () => new Promise(() => {}) }
    return response.ok ? await response.json() : null
  }, { timeoutMs: 30000, label: '附件保存', ...scheduler })
  let settled = false
  pending.then(() => { settled = true }, () => { settled = true })
  await Promise.resolve(); await Promise.resolve()
  assert.equal(settled, false, 'json 挂死时未到超时不得误报成功')
  scheduler.state.fire()
  await assert.rejects(pending, /附件保存超时（30 秒）/)
  assert.equal(pipelineSignal.aborted, true)

  // 接线：两处附件保存的 json() 都在超时回调内，不在 race 外。
  const attachment = readFileSync(new URL('../src/chatAttachment.ts', import.meta.url), 'utf8')
  assert.match(attachment, /runWithPipelineTimeout\(async pipelineSignal=>\{[\s\S]*?await response\.json\(\)/,
    'persistChatMedia 的 response.json() 必须在超时 race 内')
  const image = readFileSync(new URL('../src/chatImage.ts', import.meta.url), 'utf8')
  assert.match(image, /runWithPipelineTimeout\(async pipelineSignal=>\{[\s\S]*?await response\.json\(\)/,
    'saveGeneratedImage 的 response.json() 必须在超时 race 内')
})

// ── MCP 长工具超时可配置/明示 ───────────────────────────────────
test('P2-6 MCP 超时解析：工具/服务/本机覆盖优先级与钳制', () => {
  assert.equal(resolveMcpToolTimeoutMs(), MCP_TOOL_TIMEOUT_DEFAULT_MS)
  assert.equal(resolveMcpToolTimeoutMs({ timeoutMs: 600000 }), 600000)
  assert.equal(resolveMcpToolTimeoutMs({ timeoutSeconds: 600 }), 600000)
  assert.equal(resolveMcpToolTimeoutMs(null, { timeout_ms: 300000 }, { timeoutMs: 600000 }), 300000,
    '先到候选优先（工具 > 服务）')
  assert.equal(resolveMcpToolTimeoutMs('900000'), 900000, '本机覆盖字符串毫秒数')
  assert.equal(resolveMcpToolTimeoutMs({ timeoutMs: 1 }), 5000, '下限钳制防秒杀')
  assert.equal(resolveMcpToolTimeoutMs({ timeoutMs: 999999999 }), 1800000, '上限钳制防吊死')
  assert.equal(resolveMcpToolTimeoutMs({ timeout: 600 }), MCP_TOOL_TIMEOUT_DEFAULT_MS,
    '裸 timeout 单位不明不猜，回落默认')
  assert.equal(resolveMcpToolTimeoutMs('abc', { timeoutMs: -5 }), MCP_TOOL_TIMEOUT_DEFAULT_MS)
})

test('P2-6/7 MCP 目录元数据透传 route 超时，App 本机覆盖接线', async () => {
  clearChatMcpCatalogCache()
  const fetcher = async path => {
    if (path.startsWith('/api/mcp/bindings')) return Response.json({ connectionIds: ['conn-1'] })
    if (path === '/api/mcp') return Response.json({ connections: [
      { id: 'conn-1', name: '长工具服务', enabled: true, timeoutSeconds: 600 },
    ] })
    if (path.endsWith('/tools')) return Response.json({ tools: [
      { name: 'slow_tool', description: '慢', inputSchema: { type: 'object', properties: {} }, timeoutMs: 900000 },
      { name: 'plain_tool', description: '普通', inputSchema: { type: 'object', properties: {} } },
    ] })
    throw new Error('unexpected ' + path)
  }
  const mount = await loadChatMcpMount(fetcher, 'person-1', undefined)
  const byName = new Map([...mount.routes.values()].map(route => [route.name, route]))
  assert.equal(byName.get('slow_tool').timeoutMs, 900000, '工具元数据 timeoutMs 优先')
  assert.equal(byName.get('plain_tool').timeoutMs, 600000, '服务元数据 timeoutSeconds 兜底')

  const app = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8')
  assert.match(app, /ai-home\.mcpToolTimeoutMs\.'\+route!\.id/, '本机按连接覆盖')
  assert.match(app, /resolveMcpToolTimeoutMs\(/, 'App 必须走统一解析钳制')
  assert.doesNotMatch(app, /timeoutMs:180000,signal:abortController\.signal,label:'工具调用'/,
    '不得再硬编码 180s 工具超时')
})
