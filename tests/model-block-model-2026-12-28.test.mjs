import test from 'node:test'
import assert from 'node:assert/strict'
import { readAuxiliarySlot, writeAuxiliarySlot, resolveAuxiliarySlot, isBackgroundAuxTrigger } from '../src/auxiliaryModel.mjs'
import { specRequestExtras, applySpecExtras, sanitizeSpecHeaders, withModelSpec, inferModelSpec } from '../src/modelSpecs.mjs'
import { syncVendorProfiles, vendorAllowsChat, vendorAllowsFunction, validateVendorDraft, allVendorKeys } from '../src/vendors.mjs'
import { buildAggregatePlan, aggregateUnavailableText, routeRequestParams } from '../src/modelRoutes.mjs'
import { migrateLegacyRoutes, normalizeRouteState } from '../src/routeState.mjs'
import { runRouteChat } from '../src/chatRouteRunner.mjs'
import { observeRouteTrace, readRouteHealth } from '../src/routeHealth.mjs'
import { speechModelOptions, speechVendorUsable, hasConfiguredSpeech } from '../src/speechProtocol.mjs'
import { legacyFallbackNotice } from '../src/resourceBindings.mjs'
import { normalizeVectorConfig, resolveVectorTarget } from '../src/vectorRecall.mjs'

const vendor = (patch = {}) => ({
  id: 'v1', name: '甲家', endpoint: 'https://a.example.com/v1', enabled: true, usage: 'chat',
  keys: [
    { id: 'k-main', label: '主号', role: 'primary', value: 'sk-main' },
    { id: 'k-back', label: '备用', role: 'backup', value: 'sk-back' },
  ],
  models: [{ id: 'cheap-1', name: '便宜一号', selected: true }],
  modelOverrides: {}, apiProtocol: 'openai', ...patch,
})
const memStorage = () => {
  const map = new Map()
  return { getItem: k => map.get(k) ?? null, setItem: (k, v) => map.set(k, String(v)), removeItem: k => map.delete(k) }
}

test('辅助便宜槽位：后台触发分类、读写、失效回退、功能专用可用', () => {
  for (const t of ['夜梦', '自主生活 · 主页短语', '自主生活 · 追问', '自主生活 · 临时应用锁', '自主生活 · 晚安'])
    assert.equal(isBackgroundAuxTrigger(t), true, t)
  for (const t of ['三人群聊', '推理翻译', '游戏屋 · 童话旅行', '辅助模型'])
    assert.equal(isBackgroundAuxTrigger(t), false, t)
  const storage = memStorage()
  writeAuxiliarySlot('yan', { vendorId: 'v1', model: 'cheap-1' }, storage)
  assert.deepEqual(readAuxiliarySlot('yan', storage), { vendorId: 'v1', model: 'cheap-1' })
  writeAuxiliarySlot('yan', null, storage)
  assert.equal(readAuxiliarySlot('yan', storage), null)
  const fn = vendor({ usage: 'function' })
  assert.equal(resolveAuxiliarySlot({ vendorId: 'v1', model: 'cheap-1' }, [fn]).vendor?.id, 'v1', '功能专用正是给后台活')
  assert.equal(resolveAuxiliarySlot({ vendorId: 'v1', model: 'cheap-1' }, [vendor({ hidden: true })]).fallback, true, '隐藏不用')
  assert.equal(resolveAuxiliarySlot({ vendorId: 'v1', model: 'cheap-1' },
    [vendor({ models: [{ id: 'cheap-1', selected: false }] })]).fallback, true, '取消勾选不用')
})

test('规格 Headers/Body/内置工具真进请求，鉴权与核心字段拦得住', async () => {
  const v = vendor({ modelOverrides: { 'cheap-1': {
    headers: [{ key: 'x-foo', value: 'bar' }, { key: 'Authorization', value: 'evil' }],
    body: [{ key: 'temperature', value: '0.3' }, { key: 'model', value: 'hacked' }],
    builtinTools: { search: true, urlContext: false, imageGeneration: false },
  } } })
  const extras = specRequestExtras(v, 'cheap-1')
  assert.deepEqual(sanitizeSpecHeaders(extras.headers), { 'x-foo': 'bar' })
  const calls = []
  const fetchImpl = async (url, init) => {
    calls.push({ url, headers: init.headers, body: JSON.parse(init.body) })
    return new Response('{"choices":[{"message":{"content":"好"}}]}', { status: 200, headers: { 'Content-Type': 'application/json' } })
  }
  const r = await runRouteChat({
    routes: [{ routeId: 'r1', label: '甲家', endpoint: v.endpoint, model: 'cheap-1', apiKeys: ['sk-back'], specExtras: extras }],
    body: { model: 'cheap-1', messages: [{ role: 'user', content: '你好' }] },
    timeEnabled: false, fetchImpl,
  })
  assert.equal(r.ok, true)
  assert.equal(calls[0].headers['x-foo'], 'bar', '自定义 Header 真发出')
  assert.equal(calls[0].headers.Authorization, 'Bearer ' + 'sk-' + 'back', '鉴权头没被覆盖')
  assert.equal(calls[0].body.temperature, 0.3, 'Body 数字真进请求')
  assert.equal(calls[0].body.model, 'cheap-1', 'Body 改不了模型')
  assert.ok(calls[0].body.tools?.some(t => t.type === 'web_search'), '内置搜索工具真进请求')
  // 四协议翻译
  const anthropic = applySpecExtras({}, { builtinTools: { search: true, urlContext: true, imageGeneration: true } }, 'anthropic')
  assert.ok(anthropic.tools.some(t => t.type === 'web_search_20250305'))
  assert.ok(anthropic.tools.some(t => t.type === 'web_fetch_20250910'))
  const gemini = applySpecExtras({}, { builtinTools: { search: true, urlContext: true, imageGeneration: true } }, 'gemini')
  assert.ok(gemini.tools.some(t => t.google_search))
  assert.ok(gemini.generationConfig.responseModalities.includes('IMAGE'))
})

test('规格只存与推断不同的字段，恢复默认即删覆盖', () => {
  const inferred = inferModelSpec('gpt-4o')
  const same = withModelSpec(vendor({ models: [{ id: 'gpt-4o', selected: true }] }), 'gpt-4o', inferred)
  assert.equal(same.modelOverrides['gpt-4o'], undefined, '全同推断不存覆盖')
  const changed = withModelSpec(vendor({ models: [{ id: 'gpt-4o', selected: true }] }), 'gpt-4o',
    { ...inferred, displayName: '我的四欧' })
  assert.deepEqual(Object.keys(changed.modelOverrides['gpt-4o']), ['displayName'])
})

test('隐藏全线排除：模型池、聚合、语音、Key 列表', () => {
  const hiddenVendor = vendor({ hidden: true })
  assert.equal(vendorAllowsChat(hiddenVendor), false)
  assert.equal(vendorAllowsFunction(hiddenVendor), false)
  assert.equal(syncVendorProfiles([hiddenVendor], []).length, 0)
  assert.equal(allVendorKeys([hiddenVendor]).length, 0)
  assert.equal(speechVendorUsable(hiddenVendor), false)
  const hiddenModel = vendor({ models: [
    { id: 'cheap-1', selected: true, hidden: true },
    { id: 'tts-1', selected: true },
  ] })
  assert.equal(syncVendorProfiles([hiddenModel], []).some(p => p.model === 'cheap-1'), false)
  assert.deepEqual(speechModelOptions(hiddenModel).map(m => m.value), ['tts-1'])
})

test('功能专用不进聊天/聚合，取消勾选聚合真拦并明说原因', () => {
  const group = { id: 'g1', name: '常用', chain: true, logicalIds: ['__chain__'], cooldownMs: 180000,
    nodes: [{ id: 'n1', vendorId: 'v1', keyId: '', enabled: true, models: { __chain__: 'cheap-1' } }] }
  assert.equal(buildAggregatePlan(group, '__chain__', [vendor({ usage: 'function' })], []).length, 0)
  assert.match(aggregateUnavailableText(group, '__chain__', [vendor({ usage: 'function' })], []), /功能专用/)
  const unchecked = vendor({ models: [{ id: 'cheap-1', selected: false }] })
  assert.equal(buildAggregatePlan(group, '__chain__', [unchecked], []).length, 0, '取消勾选真拦')
  assert.match(aggregateUnavailableText(group, '__chain__', [unchecked], []), /取消勾选/)
  const plan = buildAggregatePlan(group, '__chain__', [vendor()], [])
  assert.deepEqual(plan[0].apiKeys, ['sk-back', 'sk-main'], '备用先用、主号兜底')
  assert.equal(routeRequestParams({ vendorId: 'v1', model: 'cheap-1' }, [vendor({ usage: 'function' })]), null)
})

test('聚合超时：思考帧持续来不误杀，thinking-timeout 记冷却', async () => {
  const group = { id: 'g1', name: '常用', chain: true, logicalIds: ['__chain__'], cooldownMs: 180000,
    nodes: [{ id: 'n1', vendorId: 'v1', keyId: '', enabled: true, models: { __chain__: 'cheap-1' } }] }
  const plan = buildAggregatePlan(group, '__chain__', [vendor()], [])
  const stream = new ReadableStream({
    start(controller) {
      const enc = new TextEncoder()
      controller.enqueue(enc.encode('data: {"choices":[{"delta":{"reasoning_content":"想"}}]}\n\n'))
      setTimeout(() => controller.enqueue(enc.encode('data: {"choices":[{"delta":{"reasoning_content":"还想"}}]}\n\n')), 40)
      setTimeout(() => controller.enqueue(enc.encode('data: {"choices":[{"delta":{"reasoning_content":"再想"}}]}\n\n')), 80)
      setTimeout(() => {
        controller.enqueue(enc.encode('data: {"choices":[{"delta":{"content":"好"}}]}\n\ndata: [DONE]\n\n'))
        controller.close()
      }, 120)
    },
  })
  const fetchImpl = async () => new Response(stream, { status: 200, headers: { 'Content-Type': 'text/event-stream' } })
  const r = await runRouteChat({ routes: plan, body: { model: '__chain__', messages: [{ role: 'user', content: '你好' }], stream: true },
    timeEnabled: false, fetchImpl, aggregateTimeoutMs: 60 })
  assert.equal(r.ok, true, '在思考就不按首字超时误杀')
  const storage = memStorage()
  const header = encodeURIComponent(JSON.stringify([[plan[0].routeId, 0, 'thinking-timeout', true, false]]))
  observeRouteTrace(storage, header, plan)
  assert.ok(readRouteHealth(storage)[plan[0].routeId] > Date.now(), 'thinking-timeout 进冷却（复扫 P1-6）')
})

test('存量线路迁移：内联 Key 不丢、停用不悄悄启用、助手切聚合、无效保留', () => {
  const state = normalizeRouteState({
    routes: [
      { id: 'r1', logicalId: 'gpt-4o', label: '旧一', baseUrl: 'https://old.example.com/v1', model: 'gpt-4o', apiKey: 'sk-inline', primary: true },
      { id: 'r2', logicalId: 'gpt-4o', label: '旧二', vendorId: 'v1', model: 'cheap-1', enabled: false },
      { id: 'r3', logicalId: 'gpt-4o', label: '坏地址', baseUrl: '不是地址', model: 'gpt-4o' },
    ],
    active: { yan: 'gpt-4o' }, fixed: {}, aggregates: [], aggregate: {}, direct: {},
  })
  let seq = 0
  const result = migrateLegacyRoutes(state, [vendor()], () => 'id' + (++seq))
  assert.equal(result.migrated, 2)
  assert.equal(result.state.routes.length, 1, '无效地址保留不假装迁完')
  const created = result.vendors.find(v => v.keys?.some(k => k.value === 'sk-inline'))
  assert.ok(created, '内联 Key 落成供应商不丢')
  const agg = result.state.aggregates[0]
  assert.equal(agg.nodes.find(n => n.vendorId === 'v1').enabled, false, '停用线路迁成停用节点')
  assert.equal(result.state.aggregate.yan, agg.id, '正在用的助手切到新聚合')
})

test('供应商校验：空地址、重复、明文 http、无 Key', () => {
  assert.ok(validateVendorDraft({ name: '甲', endpoint: '', vendors: [] }).errors.length)
  assert.ok(validateVendorDraft({ name: '甲家', endpoint: 'https://a.example.com/v1', vendors: [vendor()] }).errors.length, '同名同址阻止')
  assert.ok(validateVendorDraft({ name: '乙', endpoint: 'http://b.example.com/v1', key: 'sk-x', vendors: [] }).warnings.some(w => /明文/.test(w)))
  assert.ok(validateVendorDraft({ name: '乙', endpoint: 'https://b.example.com/v1', vendors: [] }).warnings.length)
})

test('向量：重排默认关、自定义模型名进 target', () => {
  assert.equal(normalizeVectorConfig({ enabled: true }).rerank, false)
  const silicon = { id: 'siliconflow', name: '硅基流动', endpoint: 'https://api.siliconflow.cn/v1', keys: [{ value: 'sk-t' }], models: [] }
  const target = resolveVectorTarget({ vendors: [silicon], config: { enabled: true, rerank: true, embedModel: 'my-embed', rerankModel: 'my-rerank' } }).target
  assert.equal(target.model, 'my-embed')
  assert.equal(target.rerankModel, 'my-rerank')
})

test('语音没配好不算可用；旧配置回退明示', () => {
  const storage = memStorage()
  assert.equal(hasConfiguredSpeech('yan', [vendor()], storage), false)
  const note = legacyFallbackNotice({ profileId: 'ghost', profiles: [], keyId: '', vendors: [vendor()],
    fallback: { model: 'old-model', endpoint: 'https://old.example.com/v1' }, fallbackKey: '' })
  assert.match(note, /旧/)
})
