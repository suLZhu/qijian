// 真机 bug（2026-12-24）：助手消息已完整发完，输入框仍显示停止方块、
// 发不了下一条。根因是多条流的「终止事件」没有被当成终止：
//  1. Responses（GPT 订阅）response.completed 后转换器继续等上游 EOF；
//     上游保活 ping / 不关 socket 时 sink.finish() 与 [DONE] 永不发出。
//  2. Gemini finishReason 后同理继续等 EOF。
//  3. 直连 OpenAI 兼容中转：finish_reason 已到但 [DONE] 丢失、socket
//     被保活 ping 吊住时，每 chunk 重置的 90s idle 超时永不触发。
//  4. send() 在 try 之前就置 busy，try 前任何抛错都让 busy 永不复位。
// 本文件用故障注入复现以上形态：终止事件后流保持打开（只发 ping）。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { convertResponsesStream, convertAnthropicStream } from '../src/server/subscriptionChat.mjs'
import { convertGeminiStream } from '../src/providerProtocols.mjs'
import { readStreamChunkWithIdleTimeout } from '../src/backgroundOutput.mjs'

const enc = new TextEncoder()
const sse = payload => 'data: ' + (typeof payload === 'string' ? payload : JSON.stringify(payload)) + '\n\n'

// 一条「终止事件已发、但 socket 不关、只剩保活 ping」的上游流。
// 转换器若等 EOF 就会挂死；测试用 race 把挂死变成可断言的失败，
// 并在 finally 里关流，避免挂住整个测试进程。
function heldOpenStream(frames) {
  let controller
  let ping
  const stream = new ReadableStream({
    start(c) {
      controller = c
      for (const frame of frames) c.enqueue(enc.encode(frame))
      ping = setInterval(() => { try { c.enqueue(enc.encode(': ping\n\n')) } catch { /* 已关 */ } }, 20)
    },
    cancel() { clearInterval(ping) },
  })
  return { stream, close() { clearInterval(ping); try { controller.close() } catch { /* 已关 */ } } }
}

async function settleWithin(promise, ms = 800) {
  let timer
  try {
    return await Promise.race([
      promise.then(value => ({ settled: true, value }), error => ({ settled: true, error })),
      new Promise(resolve => { timer = setTimeout(() => resolve({ settled: false }), ms) }),
    ])
  } finally { clearTimeout(timer) }
}

function sink() {
  const out = { text: '', tools: null, finish: null, usage: null }
  return {
    out,
    text(delta) { out.text += delta },
    reasoning() {},
    setTools(tools, finish) { out.tools = tools; out.finish = finish },
    setUsage(usage) { out.usage = usage },
  }
}

test('Responses: response.completed 是终止事件，上游不关流也立即收尾', async () => {
  const held = heldOpenStream([
    sse({ type: 'response.output_text.delta', delta: '完整回复' }),
    sse({ type: 'response.completed', response: { usage: { input_tokens: 10, output_tokens: 4, total_tokens: 14 } } }),
  ])
  const s = sink()
  try {
    const result = await settleWithin(convertResponsesStream(held.stream, s))
    assert.equal(result.settled, true, 'response.completed 后转换器仍在等 EOF（busy 永不复位）')
    assert.equal(result.error, undefined)
    assert.equal(s.out.text, '完整回复')
    assert.equal(s.out.finish, 'stop')
    assert.equal(s.out.usage?.completion_tokens, 4)
  } finally { held.close() }
})

test('Responses: response.completed 无 usage 也收尾；工具回合 finish=tool_calls', async () => {
  const held = heldOpenStream([
    sse({ type: 'response.output_item.added', item: { id: 'fc1', type: 'function_call', call_id: 'call_1', name: 'web_search', arguments: '' } }),
    sse({ type: 'response.function_call_arguments.delta', item_id: 'fc1', delta: '{"query":"天气"}' }),
    sse({ type: 'response.completed', response: {} }),
  ])
  const s = sink()
  try {
    const result = await settleWithin(convertResponsesStream(held.stream, s))
    assert.equal(result.settled, true, '无 usage 的 response.completed 后仍等 EOF')
    assert.equal(s.out.finish, 'tool_calls')
    assert.equal(s.out.tools?.[0]?.name, 'web_search')
    assert.equal(s.out.tools?.[0]?.args, '{"query":"天气"}')
  } finally { held.close() }
})

test('Responses: response.incomplete 也是终止事件（截断不冒充正常完成）', async () => {
  const held = heldOpenStream([
    sse({ type: 'response.output_text.delta', delta: '写到一半' }),
    sse({ type: 'response.incomplete', response: { incomplete_details: { reason: 'max_output_tokens' }, usage: { input_tokens: 5, output_tokens: 9, total_tokens: 14 } } }),
  ])
  const s = sink()
  try {
    const result = await settleWithin(convertResponsesStream(held.stream, s))
    assert.equal(result.settled, true, 'response.incomplete 后仍等 EOF')
    assert.equal(s.out.text, '写到一半')
    assert.equal(s.out.finish, 'length')
  } finally { held.close() }
})

test('Gemini: finishReason 是终止事件，上游不关流也立即收尾', async () => {
  const held = heldOpenStream([
    sse({ candidates: [{ content: { parts: [{ text: '完整回复' }] } }] }),
    sse({ candidates: [{ content: { parts: [{ text: '。' }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 8, candidatesTokenCount: 3, totalTokenCount: 11 } }),
  ])
  const s = sink()
  try {
    const result = await settleWithin(convertGeminiStream(held.stream, s))
    assert.equal(result.settled, true, 'finishReason 后转换器仍在等 EOF（busy 永不复位）')
    assert.equal(s.out.text, '完整回复。', 'finish 帧里的尾部文字不能丢')
    assert.equal(s.out.finish, 'stop')
  } finally { held.close() }
})

test('Gemini: MAX_TOKENS 收尾且标 length，不冒充 stop', async () => {
  const held = heldOpenStream([
    sse({ candidates: [{ content: { parts: [{ text: '截断' }] }, finishReason: 'MAX_TOKENS' }] }),
  ])
  const s = sink()
  try {
    const result = await settleWithin(convertGeminiStream(held.stream, s))
    assert.equal(result.settled, true)
    assert.equal(s.out.finish, 'length')
  } finally { held.close() }
})

test('Anthropic: message_stop 本就是终止事件（对照组）', async () => {
  const held = heldOpenStream([
    sse({ type: 'content_block_delta', delta: { type: 'text_delta', text: '完整回复' } }),
    sse({ type: 'message_stop' }),
  ])
  const s = sink()
  try {
    const result = await settleWithin(convertAnthropicStream(held.stream, s))
    assert.equal(result.settled, true)
    assert.equal(s.out.text, '完整回复')
  } finally { held.close() }
})

// ── 直连流：finish_reason 后 [DONE] 丢失 / 保活吊住 ──────────────────
test('chatSendState: finish 后 usage 帧即终止，不等 [DONE]', async () => {
  const { createChatStreamEndTracker } = await import('../src/chatSendState.mjs')
  const tracker = createChatStreamEndTracker({ graceMs: 3000, now: () => 1000 })
  assert.equal(tracker.noteChunk({ choices: [{ delta: { content: '你好' } }] }), false)
  assert.equal(tracker.finished, false)
  assert.equal(tracker.noteChunk({ choices: [{ delta: {}, finish_reason: 'stop' }] }), false, 'finish 后先给 usage 帧留宽限')
  assert.equal(tracker.finished, true)
  assert.equal(tracker.noteChunk({ choices: [], usage: { prompt_tokens: 1, completion_tokens: 2 } }), true, 'usage 是最后一帧，到了就结束')
})

test('chatSendState: finish+usage 同帧即终止', async () => {
  const { createChatStreamEndTracker } = await import('../src/chatSendState.mjs')
  const tracker = createChatStreamEndTracker({ graceMs: 3000, now: () => 1000 })
  assert.equal(tracker.noteChunk({ choices: [{ delta: {}, finish_reason: 'stop' }], usage: { total_tokens: 3 } }), true)
})

test('chatSendState: finish 后只有保活 ping，宽限到期必须结束（ping 不续命）', async () => {
  const { createChatStreamEndTracker } = await import('../src/chatSendState.mjs')
  let now = 1000
  const tracker = createChatStreamEndTracker({ graceMs: 3000, now: () => now })
  tracker.noteChunk({ choices: [{ delta: { content: '完整回复' }, finish_reason: 'stop' }] })
  now = 3999
  assert.equal(tracker.expired(), false)
  assert.equal(tracker.idleBudgetMs(90000), 1, 'idle 预算被 finish 绝对截止时间封顶')
  now = 4000
  assert.equal(tracker.expired(), true, '保活 ping 不能把已完成的回复吊成无限 busy')
  assert.equal(tracker.idleBudgetMs(90000), 0)
})

test('chatSendState: finish 后仍有正文增量时顺延宽限，不截断尾部', async () => {
  const { createChatStreamEndTracker } = await import('../src/chatSendState.mjs')
  let now = 1000
  const tracker = createChatStreamEndTracker({ graceMs: 3000, now: () => now })
  tracker.noteChunk({ choices: [{ delta: {}, finish_reason: 'stop' }] })
  now = 3500
  tracker.noteChunk({ choices: [{ delta: { content: '尾巴' } }] })
  now = 5000
  assert.equal(tracker.expired(), false, '真增量顺延，避免误截')
  now = 6500
  assert.equal(tracker.expired(), true)
})

test('chatSendState: 未 finish 时不干预 90s idle', async () => {
  const { createChatStreamEndTracker } = await import('../src/chatSendState.mjs')
  const tracker = createChatStreamEndTracker({ graceMs: 3000, now: () => 1000 })
  tracker.noteChunk({ choices: [{ delta: { content: '还在写' } }] })
  assert.equal(tracker.expired(), false)
  assert.equal(tracker.idleBudgetMs(90000), 90000)
})

test('模拟 App 读流：finish 后 socket 吊住+ping，宽限内正常结束而非 idle 报错', async () => {
  const { createChatStreamEndTracker } = await import('../src/chatSendState.mjs')
  const held = heldOpenStream([
    sse({ choices: [{ delta: { content: '完整回复' } }] }),
    sse({ choices: [{ delta: {}, finish_reason: 'stop' }] }),
    // 没有 usage、没有 [DONE]，之后只有 : ping
  ])
  const reader = held.stream.getReader()
  const decoder = new TextDecoder()
  const tracker = createChatStreamEndTracker({ graceMs: 120 })
  let buffer = ''
  let answer = ''
  let endedBy = ''
  try {
    streamLines: while (true) {
      if (tracker.expired()) { endedBy = 'finish-grace'; break }
      let item
      try {
        item = await readStreamChunkWithIdleTimeout(reader, Math.max(1, tracker.idleBudgetMs(90000)))
      } catch (error) {
        if (tracker.finished && error?.code === 'stream-idle-timeout') { endedBy = 'finish-grace'; break }
        throw error
      }
      if (item.done) { endedBy = 'eof'; break }
      buffer += decoder.decode(item.value, { stream: true })
      const lines = buffer.split(/\r?\n/)
      buffer = lines.pop() || ''
      for (const line of lines) {
        if (!line.startsWith('data:')) continue
        const data = line.slice(5).trim()
        if (data === '[DONE]') { endedBy = 'done'; break streamLines }
        const chunk = JSON.parse(data)
        answer += chunk.choices?.[0]?.delta?.content || ''
        if (tracker.noteChunk(chunk)) { endedBy = 'usage'; break streamLines }
      }
    }
  } finally {
    try { await reader.cancel() } catch { /* 已关 */ }
    held.close()
  }
  assert.equal(answer, '完整回复')
  assert.equal(endedBy, 'finish-grace')
  // 不用墙钟断言：endedBy=finish-grace 本身证明没等 90s idle。
})

test('模拟 App 读流：流中断（无 finish 直接断）仍按失败抛，不冒充完成', async () => {
  const { createChatStreamEndTracker } = await import('../src/chatSendState.mjs')
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(enc.encode(sse({ choices: [{ delta: { content: '半截' } }] })))
      // 之后什么都不发也不关：真正的慢滴/中断
    },
  })
  const reader = stream.getReader()
  const tracker = createChatStreamEndTracker({ graceMs: 50 })
  const first = await readStreamChunkWithIdleTimeout(reader, 1000)
  const chunk = JSON.parse(new TextDecoder().decode(first.value).trim().slice(5))
  tracker.noteChunk(chunk)
  assert.equal(tracker.finished, false)
  await assert.rejects(
    readStreamChunkWithIdleTimeout(reader, 60),
    error => error?.code === 'stream-idle-timeout',
  )
  try { await reader.cancel() } catch { /* 已关 */ }
})

// ── busy 复位所有权：后台回合抢占 / try 前抛错 ──────────────────────
test('chatSendState: 只有本回合置的 busy 才由本回合兜底复位', async () => {
  const { shouldResetStuckSend } = await import('../src/chatSendState.mjs')
  // 本回合开始时 scope 空闲、抛错时 abort 条目还在（try 前抛错，finally 没跑）→ 兜底复位
  assert.equal(shouldResetStuckSend({ wasBusyAtEntry: false, hasAbortEntry: true }), true)
  // 入口时已有别人在跑（后台自主回合占用）：本回合 noop/抛错都不许清别人的 busy
  assert.equal(shouldResetStuckSend({ wasBusyAtEntry: true, hasAbortEntry: true }), false)
  // finally 已正常复位（abort 条目已删）：不重复清，更不能清掉紧接着开始的下一回合
  assert.equal(shouldResetStuckSend({ wasBusyAtEntry: false, hasAbortEntry: false }), false)
})

test('App 接线：send 有兜底复位包装，读流用 finish 宽限追踪器', async () => {
  const app = await readFile(new URL('../src/App.tsx', import.meta.url), 'utf8')
  // 读流已抽到群私共用的 chatStream：追踪器在那里接，App 走 readChatStream。
  const stream = await readFile(new URL('../src/chatStream.mjs', import.meta.url), 'utf8')
  assert.match(app, /readChatStream/, 'App 读流必须走共用解析器')
  assert.match(stream, /createChatStreamEndTracker/, '共用解析器必须接入 finish 宽限追踪器')
  assert.match(app, /shouldResetStuckSend/, 'App send 必须有 try 前抛错的 busy 兜底复位')
  assert.match(stream, /tracker\.finished|streamEnd\.finished/, 'finish 后 idle 超时应按正常结束处理')
})
