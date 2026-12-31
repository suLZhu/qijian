import test from 'node:test'
import assert from 'node:assert/strict'
import { migrateLegacyRoutes, normalizeRouteState, AGGREGATE_CHAIN_TARGET, MAX_AGGREGATE_GROUPS } from '../src/routeState.mjs'
import { buildAggregatePlan, aggregateUnavailableText, routeRequestParams } from '../src/modelRoutes.mjs'
import { chatModelBlockReason, reconcileVendorProfiles, vendorModelUsable } from '../src/vendors.mjs'
import { legacyFallbackNotice, resolveModelConfig } from '../src/resourceBindings.mjs'
import { resolveAuxiliarySlot, auxiliaryVendorBlockReason } from '../src/auxiliaryModel.mjs'
import { runRouteChat } from '../src/chatRouteRunner.mjs'
import { observeRouteTrace, readRouteHealth } from '../src/routeHealth.mjs'
import { speechModelBlockReason, hasConfiguredSpeech, synthesizeConfiguredSpeech, saveAssistantSpeechSettings } from '../src/speechProtocol.mjs'
import { vendorReferenceList, modelReferenceList, pruneVendorFromAggregates, clearVendorLocalReferences, readLocalModelReferences } from '../src/vendorCleanup.mjs'

const vendor = (patch = {}) => ({
  id: 'v1', name: '甲家', endpoint: 'https://a.example.com/v1', enabled: true, usage: 'chat',
  keys: [{ id: 'k1', label: '主号', role: 'primary', value: 'sk-a' }],
  models: [{ id: 'm1', name: '模型一', selected: true }],
  modelOverrides: {}, apiProtocol: 'openai', ...patch,
})
const memStorage = () => {
  const map = new Map()
  return {
    getItem: k => map.get(k) ?? null,
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: k => map.delete(k),
    get length() { return map.size },
    key: i => [...map.keys()][i] ?? null,
  }
}
let seq = 0
const makeId = () => 'id' + (++seq)
const aggGroup = (i) => ({
  id: 'g' + i, name: '聚合' + i, chain: true, logicalIds: [AGGREGATE_CHAIN_TARGET],
  nodes: [{ id: 'n' + i, vendorId: 'v1', keyId: '', enabled: true, models: { [AGGREGATE_CHAIN_TARGET]: 'm1' } }],
  cooldownMs: 180000,
})

test('P1-1 聚合已满12个：旧线路保留、明说未迁、助手绑定不被清', () => {
  const state = normalizeRouteState({
    aggregates: Array.from({ length: MAX_AGGREGATE_GROUPS }, (_, i) => aggGroup(i)),
    routes: [{ id: 'r1', logicalId: 'gpt-4o', label: '旧一', vendorId: 'v1', model: 'm1', primary: true }],
    active: { yan: 'gpt-4o' }, fixed: { yan: 'r1' }, aggregate: {}, direct: {},
  })
  const result = migrateLegacyRoutes(state, [vendor()], makeId)
  assert.equal(result.migrated, 0, '没迁就不报迁了')
  assert.equal(result.state.routes.length, 1, '旧线路原样保留')
  assert.equal(result.state.aggregates.length, MAX_AGGREGATE_GROUPS, '不塞第13个被截')
  assert.equal(result.state.active.yan, 'gpt-4o', '助手绑定不被清成空')
  assert.equal(result.state.fixed.yan, 'r1', '固定线路保留')
  assert.match(result.unmigrated[0].reason, /已满 12 个/)
  assert.equal(result.vendors[0], result.vendors[0])
})

test('P1-2 内联Key+独立地址不丢；隐藏/功能专用/未勾选不偷改且明说', () => {
  // vendorId 指向甲家、内联 Key、地址是另一家：另建供应商承接
  const state = normalizeRouteState({
    routes: [{ id: 'r1', logicalId: 'gpt-4o', label: '旧线路甲', vendorId: 'v1',
      baseUrl: 'https://other.example.com/v1', model: 'm1', apiKey: 'sk-inline', primary: true }],
    active: { yan: 'gpt-4o' }, aggregates: [], aggregate: {}, fixed: {}, direct: {},
  })
  const result = migrateLegacyRoutes(state, [vendor({ keys: [] })], makeId)
  assert.equal(result.migrated, 1)
  const created = result.vendors.find(v => v.endpoint === 'https://other.example.com/v1')
  assert.ok(created, '线路地址落成供应商不丢')
  assert.equal(created.keys[0].value, 'sk-inline', '内联 Key 不丢')
  assert.equal(buildAggregatePlan(result.state.aggregates[0], AGGREGATE_CHAIN_TARGET, result.vendors, []).length, 1, '迁完能用')

  // 同地址内联 Key 落进原供应商
  const same = migrateLegacyRoutes(normalizeRouteState({
    routes: [{ id: 'r2', logicalId: 'gpt-4o', label: '旧二', vendorId: 'v1', model: 'm1', apiKey: 'sk-inline2' }],
    active: {}, aggregates: [], aggregate: {}, fixed: {}, direct: {},
  }), [vendor({ keys: [] })], makeId)
  assert.ok(same.vendors[0].keys.some(k => k.value === 'sk-inline2'), '内联 Key 落供应商')

  // 功能专用+隐藏供应商+隐藏未勾选模型：全不偷改，issues 明说
  const hiddenFn = vendor({ usage: 'function', hidden: true,
    models: [{ id: 'm1', selected: false, hidden: true }] })
  const blocked = migrateLegacyRoutes(normalizeRouteState({
    routes: [{ id: 'r3', logicalId: 'gpt-4o', label: '旧三', vendorId: 'v1', model: 'm1' }],
    active: { yan: 'gpt-4o' }, aggregates: [], aggregate: {}, fixed: {}, direct: {},
  }), [hiddenFn], makeId)
  const after = blocked.vendors.find(v => v.id === 'v1')
  assert.equal(after.hidden, true, '隐藏不偷改')
  assert.equal(after.usage, 'function', '用途不偷改')
  assert.deepEqual(after.models[0], { id: 'm1', selected: false, hidden: true }, '勾选/模型隐藏不偷改')
  assert.equal(blocked.issues.length, 1, '迁完不能用明说')
  assert.match(blocked.issues[0].reasons.join('；'), /隐藏/)
  assert.equal(buildAggregatePlan(blocked.state.aggregates[0], AGGREGATE_CHAIN_TARGET, blocked.vendors, []).length, 0)
})

test('P1-3 存量profile发送侧全查、开机校正移出池、旧配置回退明示', () => {
  assert.match(chatModelBlockReason(vendor({ usage: 'function' }), 'm1'), /功能专用/)
  assert.match(chatModelBlockReason(vendor({ hidden: true }), 'm1'), /已隐藏/)
  assert.match(chatModelBlockReason(vendor({ enabled: false }), 'm1'), /已停用/)
  assert.match(chatModelBlockReason(vendor({ models: [{ id: 'm1', selected: true, hidden: true }] }), 'm1'), /模型.*已隐藏/)
  assert.match(chatModelBlockReason(vendor({ models: [] }), 'm1'), /已从.*删除/)
  assert.equal(chatModelBlockReason(vendor(), 'm1'), '')
  assert.equal(chatModelBlockReason(vendor({ models: [{ id: 'm1', selected: false, pausedSelection: true }] }), 'm1'), '', 'pausedSelection 已绑继续用')
  const profiles = [
    { id: 'vendor:v1:m1', vendorId: 'v1', model: 'm1' },
    { id: 'vendor:gone:m9', vendorId: 'gone', model: 'm9' },
    { id: 'manual-1', vendorId: '', model: 'x' },
  ]
  const kept = reconcileVendorProfiles([vendor({ usage: 'function' })], profiles)
  assert.deepEqual(kept.map(p => p.id), ['vendor:gone:m9', 'manual-1'],
    '功能专用 profile 移出池；供应商不在本机保留不丢配置；手动保留')
  // profile 被删后回退旧配置必须明示
  const note = legacyFallbackNotice({ profileId: 'vendor:v1:m1', profiles: kept, vendors: [vendor()],
    fallback: { model: 'old-m', endpoint: 'https://old.example.com/v1' }, fallbackKey: '', vendorId: 'v1' })
  assert.match(note, /绑定的模型已不存在.*旧配置/)
  const unbound = legacyFallbackNotice({ profileId: '', profiles: [], vendors: [vendor()],
    fallback: { model: 'old-m', endpoint: '' }, fallbackKey: 'sk-old', vendorId: '' })
  assert.match(unbound, /还没绑定聊天模型.*旧配置/)
  // 没绑定 Key 时旧 Key 排候选最后也要明示
  const keyNote = legacyFallbackNotice({ profileId: 'vendor:v1:m1',
    profiles: [{ id: 'vendor:v1:m1', vendorId: 'v1', model: 'm1', endpoint: 'https://a.example.com/v1' }],
    keyId: '', vendors: [vendor()], fallback: null, fallbackKey: 'sk-old', vendorId: 'v1' })
  assert.match(keyNote, /旧的按助手 Key 也在候选里排最后/)
  const sameKey = legacyFallbackNotice({ profileId: 'vendor:v1:m1',
    profiles: [{ id: 'vendor:v1:m1', vendorId: 'v1', model: 'm1', endpoint: 'https://a.example.com/v1' }],
    keyId: '', vendors: [vendor()], fallback: null, fallbackKey: 'sk-a', vendorId: 'v1' })
  assert.equal(sameKey, '', '与供应商 Key 同值不误报')
  assert.equal(resolveModelConfig('vendor:v1:m1', [], { model: 'old-m', endpoint: 'e' }, [vendor()]).model, 'old-m')
})

test('P1-4 聚合模型被删与取消勾选同口径真拦；语音查隐藏/删除', async () => {
  const group = aggGroup(1)
  const deleted = vendor({ models: [{ id: 'other', selected: true }] })
  assert.equal(vendorModelUsable(deleted, 'm1'), false, '目录查不到不再当可用')
  assert.equal(buildAggregatePlan(group, AGGREGATE_CHAIN_TARGET, [deleted], []).length, 0)
  assert.match(aggregateUnavailableText(group, AGGREGATE_CHAIN_TARGET, [deleted], []), /已被删除/)
  const unchecked = vendor({ models: [{ id: 'm1', selected: false }] })
  assert.match(aggregateUnavailableText(group, AGGREGATE_CHAIN_TARGET, [unchecked], []), /取消勾选/)
  // 旧线路保留期间隐藏/取消勾选也拦
  assert.equal(routeRequestParams({ id: 'r', vendorId: 'v1', model: 'm1', baseUrl: 'https://a.example.com/v1' },
    [vendor({ models: [{ id: 'm1', selected: true, hidden: true }] })]), null)
  // 语音
  assert.match(speechModelBlockReason(vendor({ models: [{ id: 'tts', selected: true, hidden: true }] }), 'tts'), /已隐藏/)
  assert.match(speechModelBlockReason(vendor({ models: [{ id: 'x', selected: true }] }), 'tts'), /已被删除/)
  assert.equal(speechModelBlockReason(vendor({ models: [] }), 'tts'), '', '目录为空老手填保留')
  const storage = memStorage()
  saveAssistantSpeechSettings('yan', { provider: 'compatible', source: 'vendor', vendor: 'v1', model: 'tts-1', voice: 'alloy' }, { storage })
  const speechVendor = vendor({ models: [{ id: 'tts-1', selected: true, hidden: true }] })
  assert.equal(hasConfiguredSpeech('yan', [speechVendor], storage), false, '隐藏语音模型不算配好')
  await assert.rejects(
    synthesizeConfiguredSpeech({ vendors: [speechVendor], text: '你好', assistantId: 'yan', storage,
      fetchImpl: async () => { throw new Error('不该发出') } }),
    /已隐藏/)
})

test('P1-5 辅助槽位没Key没地址解析即回退并给原因', () => {
  const noKey = vendor({ keys: [] })
  assert.match(auxiliaryVendorBlockReason(noKey), /没填 API Key/)
  const check = resolveAuxiliarySlot({ vendorId: 'v1', model: 'm1' }, [noKey])
  assert.equal(check.fallback, true)
  assert.match(check.reason, /没填 API Key/)
  const noAddr = vendor({ endpoint: '' })
  assert.match(resolveAuxiliarySlot({ vendorId: 'v1', model: 'm1' }, [noAddr]).reason, /API 地址/)
  assert.equal(resolveAuxiliarySlot({ vendorId: 'v1', model: 'm1' }, [vendor({ usage: 'function' })]).fallback, false,
    '功能专用有 Key 有地址可用')
  assert.match(resolveAuxiliarySlot({ vendorId: 'v1', model: 'gone' }, [vendor()]).reason, /已被删除/)
})

const sseResponse = (chunks) => new Response(new ReadableStream({
  start(controller) {
    const enc = new TextEncoder()
    for (const [delay, text] of chunks)
      setTimeout(() => { try { controller.enqueue(enc.encode(text)) } catch {} }, delay)
    const last = chunks[chunks.length - 1][0]
    setTimeout(() => { try { controller.close() } catch {} }, last + 10)
  },
}), { status: 200, headers: { 'Content-Type': 'text/event-stream' } })
const okJson = () => new Response('{"choices":[{"message":{"content":"好"}}]}',
  { status: 200, headers: { 'Content-Type': 'application/json' } })
const aggRoute = (id, keys) => ({
  routeId: 'aggregate:g:' + id, label: id, aggregate: true, endpoint: 'https://' + id + '.example.com/v1',
  model: 'm1', apiKeys: keys, cooldownMs: 60000,
})

test('P1-6 超时只换家不逐Key等满；额度失败才换Key', async () => {
  const calls = []
  const fetchImpl = async (url, init) => {
    calls.push(init.headers.Authorization)
    if (url.includes('slow')) return new Promise(() => {})
    return okJson()
  }
  const r = await runRouteChat({
    routes: [aggRoute('slow', ['sk-1', 'sk-2', 'sk-3']), aggRoute('fast', ['sk-9'])],
    body: { model: 'm1', messages: [{ role: 'user', content: '你好' }], stream: true },
    timeEnabled: false, fetchImpl, aggregateTimeoutMs: 40,
  })
  assert.equal(r.ok, true)
  assert.deepEqual(calls, ['Bearer sk-1', 'Bearer sk-9'], '超时不逐把 Key 等满，直接换家')
  assert.equal(r.report.attempts[0].kind, 'timeout')

  const keyCalls = []
  const quotaFetch = async (url, init) => {
    keyCalls.push(init.headers.Authorization)
    if (init.headers.Authorization === 'Bearer sk-1')
      return new Response('{"error":{"message":"insufficient quota"}}', { status: 402, headers: { 'Content-Type': 'application/json' } })
    return okJson()
  }
  const r2 = await runRouteChat({
    routes: [aggRoute('quota', ['sk-1', 'sk-2'])],
    body: { model: 'm1', messages: [{ role: 'user', content: '你好' }], stream: true },
    timeEnabled: false, fetchImpl: quotaFetch, aggregateTimeoutMs: 1000,
  })
  assert.equal(r2.ok, true)
  assert.deepEqual(keyCalls, ['Bearer sk-1', 'Bearer sk-2'], '额度失败换同家下一把')
})

test('P1-6 思考帧后卡住换下一家记冷却；思考帧持续来不误杀；非流式慢生成不重烧', async () => {
  const thinking = 'data: {"choices":[{"delta":{"reasoning_content":"想"}}]}\n\n'
  const content = 'data: {"choices":[{"delta":{"content":"好"}}]}\n\ndata: [DONE]\n\n'
  // 思考后卡住 -> thinking-timeout 换下一家 + trace 记冷却
  const stuckFetch = async (url) => url.includes('stuck')
    ? new Response(new ReadableStream({
        start(controller) { controller.enqueue(new TextEncoder().encode(thinking)) },
      }), { status: 200, headers: { 'Content-Type': 'text/event-stream' } })
    : sseResponse([[0, content]])
  const r = await runRouteChat({
    routes: [aggRoute('stuck', ['sk-1']), aggRoute('good', ['sk-2'])],
    body: { model: 'm1', messages: [{ role: 'user', content: '你好' }], stream: true },
    timeEnabled: false, fetchImpl: stuckFetch, aggregateTimeoutMs: 50,
  })
  assert.equal(r.ok, true, '换到下一家')
  assert.equal(r.report.attempts[0].kind, 'thinking-timeout', 'trace 记失败')
  const storage = memStorage()
  const header = encodeURIComponent(JSON.stringify([['aggregate:g:stuck', 0, 'thinking-timeout', true, false]]))
  observeRouteTrace(storage, header, [aggRoute('stuck', ['sk-1'])])
  assert.ok(readRouteHealth(storage)['aggregate:g:stuck'] > Date.now(), 'thinking-timeout 进冷却')
  // 思考帧持续来、总时长超首字预算不误杀
  const slowThink = async () => sseResponse([[0, thinking], [40, thinking], [80, thinking], [120, content]])
  const r2 = await runRouteChat({
    routes: [aggRoute('thinker', ['sk-1'])],
    body: { model: 'm1', messages: [{ role: 'user', content: '你好' }], stream: true },
    timeEnabled: false, fetchImpl: slowThink, aggregateTimeoutMs: 60,
  })
  assert.equal(r2.ok, true, '在思考就不误杀')
  assert.match(await r2.upstream.text(), /好/)
  // 非流式慢生成：首字预算小也不误判换家重烧
  let calls = 0
  const slowJson = async () => { calls++; await new Promise(res => setTimeout(res, 90)); return okJson() }
  const r3 = await runRouteChat({
    routes: [aggRoute('slowjson', ['sk-1']), aggRoute('other', ['sk-2'])],
    body: { model: 'm1', messages: [{ role: 'user', content: '你好' }], stream: false },
    timeEnabled: false, fetchImpl: slowJson, aggregateTimeoutMs: 40, aggregateNonStreamTimeoutMs: 500,
  })
  assert.equal(r3.ok, true)
  assert.equal(calls, 1, '非流式慢生成不换家重烧')
})

test('P1-7 引用数全、删空聚合不悬空、本地引用清理保留其余设置', () => {
  const storage = memStorage()
  storage.setItem('ai-home.media.audio.yan', JSON.stringify({ source: 'vendor', vendor: 'v1', model: 'tts-1', voice: 'nova' }))
  storage.setItem('ai-home.media.image.yan', JSON.stringify({ apiSource: 'aggregate', aggregateId: 'g1', vendor: '', model: 'img-1' }))
  storage.setItem('ai-home.hearing.yan', JSON.stringify({ vendor: 'v1', model: 'whisper-1', language: 'zh' }))
  storage.setItem('ai-home.auxiliaryModel.yan', JSON.stringify({ vendorId: 'v1', model: 'm1' }))
  const input = {
    vendor: vendor(),
    assistants: [{ id: 'yan', name: '晏未晞' }],
    bindings: { yan: { modelProfileId: 'vendor:v1:m1', keyId: 'k1' } },
    profiles: [{ id: 'vendor:v1:m1', vendorId: 'v1', model: 'm1' }],
    defaultModelId: 'vendor:v1:m1',
    aggregates: [aggGroup(1)],
    local: readLocalModelReferences(storage, ['yan']),
  }
  const deleteRefs = vendorReferenceList(input, 'delete').join('；')
  for (const word of ['聊天绑定', '默认模型', '聚合线路节点', '后台便宜模型', '听觉', '语音', '生图'])
    assert.match(deleteRefs, new RegExp(word), '删供应商数到 ' + word)
  const fnRefs = vendorReferenceList(input, 'function').join('；')
  assert.match(fnRefs, /聊天绑定/)
  assert.match(fnRefs, /默认模型/)
  assert.match(fnRefs, /聚合线路节点/)
  assert.doesNotMatch(fnRefs, /语音|听觉|后台便宜/, '切功能专用不误列功能侧')
  const modelRefs = modelReferenceList(input, 'v1', 'm1').join('；')
  assert.match(modelRefs, /正在用这个模型聊天/)
  assert.match(modelRefs, /默认模型就是它/)
  assert.match(modelRefs, /后台便宜模型/)
  // 聚合删空：整组移除、选中助手解除
  const state = normalizeRouteState({
    aggregates: [aggGroup(1)], aggregate: { yan: 'g1' },
    active: { yan: AGGREGATE_CHAIN_TARGET }, routes: [], fixed: {}, direct: {},
  })
  const pruned = pruneVendorFromAggregates(state, 'v1')
  assert.equal(pruned.state.aggregates.length, 0, '删空整组移除')
  assert.deepEqual(pruned.affected, ['yan'])
  assert.equal(pruned.state.aggregate.yan, undefined, '助手不悬空指着')
  assert.equal(pruned.state.active.yan, undefined)
  // 本地清理
  const cleared = clearVendorLocalReferences(storage, 'v1', ['yan'], pruned.removedGroups)
  assert.ok(cleared.includes('语音') && cleared.includes('生图') && cleared.includes('听觉'))
  const speech = JSON.parse(storage.getItem('ai-home.media.audio.yan'))
  assert.equal(speech.vendor, '')
  assert.equal(speech.voice, 'nova', '音色保留不整份删')
  const hearing = JSON.parse(storage.getItem('ai-home.hearing.yan'))
  assert.equal(hearing.language, 'zh', '听觉其余设置保留')
  assert.equal(storage.getItem('ai-home.auxiliaryModel.yan'), null, '后台槽位清掉')
  const image = JSON.parse(storage.getItem('ai-home.media.image.yan'))
  assert.equal(image.aggregateId, '', '生图聚合引用清掉')
})

test('删除供应商清除未迁移旧线路及固定选择，旧引用不能借内联 Key 发送或复活', () => {
  const state = normalizeRouteState({
    routes: [
      {id:'old', logicalId:'m1', vendorId:'v1', apiKey:'fake-inline', baseUrl:'https://a.example.com/v1', model:'m1'},
      {id:'key-only', logicalId:'m2', keyId:'k1', apiKey:'fake-inline', baseUrl:'https://a.example.com/v1',model:'m2'},
      {id:'independent',logicalId:'m3', apiKey:'fake-independent',baseUrl:'https://b.example.com/v1',model:'m3'}
    ], active:{yan:'m1',shuo:'m2',other:'m3'}, fixed:{yan:'old',shuo:'key-only'}
  })
  assert.match(vendorReferenceList({vendor:vendor(),routes:state.routes}).join(' '),/待迁移旧线路/)
  const next = pruneVendorFromAggregates(state,'v1',['k1'])
  assert.deepEqual(next.state.routes.map(r=>r.id),['independent'])
  assert.deepEqual(next.state.active,{other:'m3'})
  assert.deepEqual(next.state.fixed,{})
  assert.equal(routeRequestParams(state.routes[0],[],['fake-fallback']),null)
  assert.equal(routeRequestParams(state.routes[1],[],['fake-fallback']),null)
  assert.ok(routeRequestParams(state.routes[2],[]))
  const migrated = migrateLegacyRoutes(state,[],makeId)
  assert.equal(migrated.migrated,1,'仅真正独立的旧线路可迁入新供应商')
  assert.equal(migrated.vendors.length,1)
  assert.deepEqual(migrated.state.routes.map(r=>r.id),['old','key-only'])
})
