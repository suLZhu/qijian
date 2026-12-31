// 批4边界说真话 + 后台输出全管线：合成坏形态实验（先行）→ 回归。
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const memStorage = (init = {}) => {
  const map = new Map(Object.entries(init))
  return { getItem: k => map.has(k) ? map.get(k) : null,
    setItem: (k, v) => map.set(k, String(v)), removeItem: k => map.delete(k), map }
}

test('后台散文校验：空/拒绝/思考泄漏/工具残片/截断不冒充成功，闭合残片剥掉', async () => {
  const { validateBackgroundText } = await import('../src/backgroundOutput.mjs')
  assert.equal(validateBackgroundText('').status, 'empty')
  assert.equal(validateBackgroundText('抱歉，我无法提供这段内容').status, 'refusal')
  assert.equal(validateBackgroundText('<think>先想想').status, 'thinking-leak')
  assert.equal(validateBackgroundText('<tool_call>{"name":"x"}').status, 'tool-residue')
  assert.equal(validateBackgroundText('写了一半的梦', { finishReason: 'length' }).status, 'truncated')
  const cleaned = validateBackgroundText('<think>内部</think>真正的正文<tool_call>{}</tool_call>')
  assert.equal(cleaned.ok, true); assert.equal(cleaned.text, '真正的正文')
  assert.deepEqual(cleaned.cleaned.sort(), ['thinking', 'tool'])
  // 长正文里偶然一句抱歉不是拒绝
  assert.equal(validateBackgroundText('梦里他说对不起，然后我们沿着河走了很久很久，聊起小时候的事。'.repeat(6)).ok, true)
})

test('后台 JSON 校验：必填键缺失/截断 finish 不落坏数据', async () => {
  const { validateBackgroundOutput } = await import('../src/backgroundOutput.mjs')
  assert.equal(validateBackgroundOutput('{"follow":true}', { requiredKeys: ['follow', 'text'] }).status, 'missing-keys')
  assert.equal(validateBackgroundOutput('{"actions":[]}', { finishReason: 'max_tokens' }).status, 'truncated')
  assert.equal(validateBackgroundOutput('<think>x</think>{"actions":[]}').ok, true)
})

test('后台失败退避熔断：连败拉长、封顶、成功清零、门内不重试', async () => {
  const { nextBackgroundFailure, backgroundRetryGate, resetBackgroundFailure } =
    await import('../src/backgroundOutput.mjs')
  let s = null; const t0 = 1_000_000
  s = nextBackgroundFailure(s, { now: t0, status: 'refusal' })
  assert.equal(backgroundRetryGate(s, t0 + 1000).allowed, false)
  const first = s.nextRetryAt - t0
  s = nextBackgroundFailure(s, { now: s.nextRetryAt, status: 'refusal' })
  assert.ok(s.nextRetryAt - (t0 + first) > first, '退避拉长')
  for (let i = 0; i < 10; i++) s = nextBackgroundFailure(s, { now: s.nextRetryAt, status: 'empty' })
  assert.ok(s.nextRetryAt - s.lastFailureAt <= 6 * 3600000, '封顶 6h')
  assert.equal(s.circuitOpen, true)
  assert.equal(resetBackgroundFailure().failures, 0)
  assert.equal(backgroundRetryGate(null, t0).allowed, true)
})

test('流式头后慢滴：idle 超时抛可识别错误，正常 chunk 不误杀', async () => {
  const { readStreamChunkWithIdleTimeout } = await import('../src/backgroundOutput.mjs')
  const slow = { read: () => new Promise(() => {}), cancel: async () => {} }
  await assert.rejects(readStreamChunkWithIdleTimeout(slow, 30),
    e => e.code === 'stream-idle-timeout')
  const fast = { read: async () => ({ done: false, value: new Uint8Array([1]) }) }
  assert.equal((await readStreamChunkWithIdleTimeout(fast, 1000)).done, false)
})



test('脉冲/查岗/夜梦坏产出分类：拒绝思考工具残片不当静默/ignore/梦', async () => {
  const { classifyPulseDecision } = await import('../src/autonomyPulse.mjs')
  assert.equal(classifyPulseDecision('抱歉，我无法提供').kind, 'invalid')
  assert.equal(classifyPulseDecision('<think>想</think>{"actions":[]}').kind, 'silent')
  assert.equal(classifyPulseDecision('<tool_call>{}</tool_call>{"actions":[]}').kind, 'silent')
  assert.equal(classifyPulseDecision('{"actions":[]}', undefined, { finishReason: 'length' }).kind, 'invalid')
  assert.equal(classifyPulseDecision('{"actions":[{"type":"message","text":"<think>x</think>在吗"}]}').actions[0].text, '在吗')
  const { parseAutonomousDecision } = await import('../src/autonomousAppLock.mjs')
  assert.equal(parseAutonomousDecision('抱歉，我无法处理'), null)
  assert.deepEqual(parseAutonomousDecision('<think>x</think>{"action":"ignore"}'), { action: 'ignore' })
  assert.equal(parseAutonomousDecision('{"action":"lock","minutes":10,"message":"抱歉，我无法提供"}'), null)
  const { parseDreamReply } = await import('../src/nightDream.mjs')
  assert.equal(parseDreamReply({ content: '{"title":"t","monologue":"' + '梦'.repeat(30) + '","summary":"s"}', finishReason: 'length' }), null)
  assert.ok(parseDreamReply('<think>x</think>{"title":"t","monologue":"' + '梦'.repeat(30) + '","summary":"s"}'))
})



