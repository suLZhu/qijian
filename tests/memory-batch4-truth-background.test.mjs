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

test('调试记录说真话：截断标记、token 真口径、私密轮不写、可清除', async () => {
  const { buildRecallDebugRecord, appendRecallDebug, clearRecallDebug, estimateTokens } =
    await import('../src/vectorRecall.mjs')
  assert.equal(estimateTokens('abcd'), 1, 'UTF-8 字节/4 不是字节冒充 token')
  const long = '记'.repeat(5000)
  const rec = buildRecallDebugRecord({ person: 'a', query: 'q',
    layers: [{ name: '中期摘要', text: long }, { name: '画像', text: '短' }],
    hits: [{ id: 'h1' }, { id: 'h2' }], selected: [{ id: 'h1' }] })
  assert.equal(rec.layers[0].truncated, true)
  assert.equal(rec.layers[0].originalChars, 5000)
  assert.ok(rec.layers[0].text.length < 5000)
  assert.equal(rec.layers[0].tokens, estimateTokens(long), 'token 按原文算不是截断后')
  assert.equal(rec.layers[1].truncated, false)
  assert.equal(rec.hits.length, 2); assert.equal(rec.selected.length, 1)
  const store = memStorage()
  assert.equal(appendRecallDebug(store, 'a', { ...rec, privateTurn: true }), false, '私密轮不写')
  assert.equal(store.map.size, 0)
  assert.equal(appendRecallDebug(store, 'a', rec), true)
  assert.equal(clearRecallDebug(store, 'a'), true)
  assert.equal(store.map.size, 0)
  const { normalizeMemoryDebugRecord } = await import('../src/memoryDebug.mjs')
  const norm = normalizeMemoryDebugRecord(rec)
  assert.equal(norm.layers[0].truncated, true)
  assert.equal(norm.layers[0].originalChars, 5000)
})

test('factKey 别名归一 + 同 key 多条全部退役 + 存量 mood 过期', async () => {
  const { applyHighValueCandidates, normalizeFactKey, factKindRecallable } =
    await import('../src/memoryFactKind.mjs')
  assert.equal(normalizeFactKey('wage'), 'salary')
  assert.equal(normalizeFactKey(' Salary '), 'salary')
  assert.equal(normalizeFactKey('工资'), 'salary')
  const rows = [
    { id: 'old1', person: 'a', factKey: 'wage', factKind: 'fact', content: '工资八千', lifecycle: 'active' },
    { id: 'old2', person: 'a', factKey: 'salary', factKind: 'fact', content: '工资九千', lifecycle: 'active' },
  ]
  const out = applyHighValueCandidates(rows,
    [{ kind: 'fact', factKey: 'monthly_salary', content: '工资一万', evidence: { quote: '工资一万了' } }],
    { person: 'a', now: Date.now() })
  assert.equal(out.created[0].factKey, 'salary')
  assert.deepEqual(out.superseded.map(r => r.id).sort(), ['old1', 'old2'], '同 key 多条全退役')
  const now = Date.now()
  assert.equal(factKindRecallable({ factKind: 'mood', createdAt: new Date(now - 10 * 86400000).toISOString() }, now), false,
    '存量 mood 无 expiresAt 按创建时间+72h 过期')
  assert.equal(factKindRecallable({ factKind: 'mood', createdAt: new Date(now - 3600000).toISOString() }, now), true)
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

test('状态损坏保护：中期/画像/自主生活/脉冲原文保留不被空覆盖', async () => {
  const store = memStorage()
  const { readMidTermState, writeMidTermState, MID_TERM_KEY } = await import('../src/midTermMemory.mjs')
  const midKey = MID_TERM_KEY + 'a'
  store.setItem(midKey, '{坏了')
  const state = readMidTermState('a', store)
  assert.equal(state.corrupt, true)
  assert.equal(store.getItem(midKey + '.corrupt-backup'), '{坏了')
  writeMidTermState('a', { ...state, cursor: 5 }, store)
  assert.equal(store.getItem(midKey + '.corrupt-backup'), '{坏了', '覆盖前原文仍在隔离键')
  const { readProfileState } = await import('../src/profileTraits.mjs')
  store.setItem('ai-home.profileTraits.a', 'not-json')
  assert.equal(readProfileState('a', store)?.corrupt, true)
  assert.equal(store.getItem('ai-home.profileTraits.a.corrupt-backup'), 'not-json')
  const { readLife } = await import('../src/autonomyLife.mjs')
  const lifeKey = [...store.map.keys()]
  store.setItem('qijian.autonomyLife.v1.a', '{x')
  readLife('a', store)
  assert.equal(store.getItem('qijian.autonomyLife.v1.a.corrupt-backup'), '{x')
  const { readPulse, PULSE_STORAGE_PREFIX } = await import('../src/autonomyPulse.mjs')
  store.setItem(PULSE_STORAGE_PREFIX + 'a', '{y')
  readPulse('a', store)
  assert.equal(store.getItem(PULSE_STORAGE_PREFIX + 'a.corrupt-backup'), '{y')
})

test('七天索引接通：三天外事件话题命中才注入，无关不塞', async () => {
  const store = memStorage()
  const { writeMidTermState, buildMidTermSelection, midTermDayKey, shiftDayKey } =
    await import('../src/midTermMemory.mjs')
  const now = Date.parse('2026-12-21T09:00:00+08:00')
  const today = midTermDayKey(now, 'Asia/Shanghai')
  const old = shiftDayKey(today, -5)
  writeMidTermState('a', { days: { [old]: { date: old, detail: '', highlights: [],
    events: [{ text: '蓝牙耳机落在出租车上还没找回', sourceRefs: [] }], sourceRefs: [] } } }, store)
  const hit = buildMidTermSelection('a', { now, timeZone: 'Asia/Shanghai', storage: store, query: '耳机找到了吗' })
  assert.match(hit.context, /蓝牙耳机/)
  assert.match(hit.context, /七天事件索引/)
  const miss = buildMidTermSelection('a', { now, timeZone: 'Asia/Shanghai', storage: store, query: '今晚吃什么' })
  assert.equal(miss.context, '')
})

test('展示接线：调试层/群聊来源/记录状态/画像明示/中期时区刷新（源码断言）', () => {
  const app = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8')
  for (const layer of ['中期摘要', '画像与相处', '梦痕', '跨窗钩子']) assert.match(app, new RegExp(layer))
  assert.match(app, /privateTurn\)return|!privateTurn/, '私密轮不写调试')
  assert.match(app, /conversationsWithCircle\(conversations\[target\]/, '来源含群聊合成会话')
  assert.match(app, /qijian:open-circle/, '群聊来源跳回群聊')
  const gov = readFileSync(new URL('../src/MemoryGovernancePanel.tsx', import.meta.url), 'utf8')
  for (const s of ['factKind', '敏感', '过期', '系统整理', '仅本助手私聊可见']) assert.match(gov, new RegExp(s))
  const dream = readFileSync(new URL('../src/DreamPanel.tsx', import.meta.url), 'utf8')
  assert.match(dream, /轮换/)
  assert.match(dream, /证据已滚出|证据失效|原文不可用.*不注入|不参与注入/)
  const panel = readFileSync(new URL('../src/MemoryPanel.tsx', import.meta.url), 'utf8')
  assert.match(panel, /loadChatInjection/, '中期面板用配置时区')
  assert.match(panel, /注入.*今|今天.*昨天.*三天|实际注入/, '面板明示实际注入范围')
  const insight = readFileSync(new URL('../src/MemoryInsightPanels.tsx', import.meta.url), 'utf8')
  assert.match(insight, /清除.*调试|清空记录/)
  assert.match(insight, /截断/)
  assert.match(insight, /估算/)
})
