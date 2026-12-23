import test from 'node:test'
import assert from 'node:assert/strict'
import { isCheapOrganizeModel, pickOrganizeSlot } from '../src/memoryModels.mjs'
import { noThinkingParams, organizeBudgetState, observeAuxiliaryRequest, ORGANIZE_DAILY_TOKEN_BUDGET } from '../src/auxiliaryModel.mjs'
import { organizeRoundPrecheck, ORGANIZE_BACKLOG_INTERVAL_MS, buildOrganizeMessages } from '../src/memoryOrganizeRound.mjs'
import { writeMidTermState } from '../src/midTermMemory.mjs'
import { recordMediaUsage, readMediaUsage } from '../src/usageLedger.mjs'

const memStorage = () => { const m = new Map(); return { getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)) } }
const vendor = (id, models) => ({ id, name: id, enabled: true, models: models.map(m => ({ id: m, name: m, selected: true })) })

test('确认 flash：槽位未设自动挑便宜档，推理档排除，已设尊重选择', () => {
  assert.ok(isCheapOrganizeModel('gemini-2.5-flash'))
  assert.ok(isCheapOrganizeModel('deepseek-chat'))
  assert.equal(isCheapOrganizeModel('deepseek-reasoner'), false)
  assert.equal(isCheapOrganizeModel('gpt-5'), false)
  const vendors = [vendor('v1', ['gpt-5', 'gemini-2.5-flash']), vendor('v2', ['deepseek-chat'])]
  const auto = pickOrganizeSlot(vendors, { slot: { vendorId: '', model: '' }, chatVendorId: 'v2' })
  assert.equal(auto.source, 'auto-flash')
  assert.equal(auto.slot.model, 'deepseek-chat', '优先聊天同供应商')
  const configured = pickOrganizeSlot(vendors, { slot: { vendorId: 'v1', model: 'gpt-5' } })
  assert.deepEqual([configured.source, configured.cheap], ['configured', false])
  assert.equal(pickOrganizeSlot([vendor('v3', ['gpt-5'])], { slot: null }).source, 'assistant-model')
})

test('关思考参数按家族给，不认识的不乱塞', () => {
  assert.deepEqual(noThinkingParams('deepseek-chat'), { thinking: { type: 'disabled' } })
  assert.deepEqual(noThinkingParams('qwen3-32b'), { enable_thinking: false })
  assert.deepEqual(noThinkingParams('gemini-2.5-flash'), { reasoning_effort: 'none' })
  assert.deepEqual(noThinkingParams('gpt-5'), {})
})

test('账本读 cache_hit：DeepSeek prompt_cache_hit_tokens 进 cachedTokens 并标 organize', async () => {
  const storage = memStorage()
  const response = new Response(JSON.stringify({ usage: { prompt_tokens: 10000, completion_tokens: 500, prompt_cache_hit_tokens: 8000 } }),
    { status: 200, headers: { 'Content-Type': 'application/json' } })
  await observeAuxiliaryRequest({ storage, person: 'p1', trigger: '记忆维护 · 中期与画像整理',
    body: { messages: [{ role: 'system', content: 'x' }] }, request: async () => response,
    identify: () => ({ model: 'deepseek-chat', vendorId: 'v2', vendor: 'DeepSeek', site: 'api.deepseek.com' }) })
  const rows = readMediaUsage(storage, 'p1')
  assert.equal(rows[0].usage.cachedTokens, 8000)
  assert.equal(rows[0].usage.kind, 'organize')
  const budget = organizeBudgetState(storage, 'p1')
  assert.equal(budget.used, 10500)
  assert.equal(budget.cached, 8000)
  assert.equal(budget.over, false)
})

test('日预算：超限 over=true，只算今天的 organize', () => {
  const storage = memStorage()
  const now = Date.now()
  recordMediaUsage(storage, 'p2', { at: new Date(now).toISOString(), kind: 'organize', model: 'm', promptTokens: ORGANIZE_DAILY_TOKEN_BUDGET, completionTokens: 1 })
  recordMediaUsage(storage, 'p2', { at: new Date(now - 86400000).toISOString(), kind: 'organize', model: 'm', promptTokens: 999999, completionTokens: 0 })
  recordMediaUsage(storage, 'p2', { at: new Date(now).toISOString(), kind: 'dream', model: 'm', promptTokens: 999999, completionTokens: 0 })
  const state = organizeBudgetState(storage, 'p2', { now })
  assert.equal(state.over, true)
  assert.equal(state.calls, 1)
})

test('积压限速：backlog 距上轮不足 15 分钟不续跑，手动不受限', () => {
  const storage = memStorage()
  const now = Date.now()
  writeMidTermState('p3', { bootstrapped: true, backlog: true, lastRunAt: now - 60000, cursor: 1, days: {} }, storage)
  assert.equal(organizeRoundPrecheck('p3', { now, storage }), false)
  assert.equal(organizeRoundPrecheck('p3', { now: now + ORGANIZE_BACKLOG_INTERVAL_MS, storage }), true)
  assert.equal(organizeRoundPrecheck('p3', { now, storage, manual: true }), true)
})

test('瘦身前缀 + 身份规则：已有摘要截断、证据标签去性别化', () => {
  const messages = buildOrganizeMessages({ name: '晏未晞',
    existingDays: [{ date: '2026-12-22', detail: '长'.repeat(1600), highlights: ['重点'.repeat(100)], events: [{ text: '事件'.repeat(100), sourceRefs: [] }], sourceRefs: [], manual: {} }],
    evidence: [{ id: 'u1', role: 'user', date: '2026-12-23', at: Date.now(), content: '我涨薪了' }] })
  assert.ok(!messages[0].content.includes('长'.repeat(500)), '已有 detail 截断进前缀')
  assert.match(messages[0].content, /不默认任何人的性别/)
  assert.match(messages[0].content, /代词未确认/)
  assert.match(messages[1].content, /用户说/)
  assert.ok(!messages[1].content.includes('他说'))
})
