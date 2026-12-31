// 2026-12-30 全量扫描 P1-8/9/10 回归：
// 8 生图旧内嵌 Key 漏采（按能力槽位整类枚举 + 假令牌真导出）
// 9 合并恢复旧包整份覆盖 SKILL/通话记录/语音开关（逐条并集）
// 10 无引用旧线路删供应商后照发（同 Key/同地址认归属）
import test from 'node:test'
import assert from 'node:assert/strict'
import { collectSecretValues, collectSecretValuesFromLocal, mergeBackupSkillValues, mergeBackupPhoneCallValues, mergeBackupVoiceReplyValues } from '../src/backupSlim.mjs'
import { buildBackupPayload } from '../src/backupService.mjs'
import { executeBackupRestore } from '../src/backupRestore.mjs'
import { scopeAssistantBackup } from '../src/backupAssistant.mjs'
import { makeBackupEnvelope } from '../src/backups.mjs'
import { clearRestoreCommittedForTests } from '../src/restoreWriteGate.mjs'
import { vendorReferenceList, pruneVendorFromAggregates } from '../src/vendorCleanup.mjs'
import { buildRoutePlan, routeRequestParams, routeVendorMatch } from '../src/modelRoutes.mjs'
import { normalizeRouteState, migrateLegacyRoutes } from '../src/routeState.mjs'
import { legacyFallbackNotice } from '../src/resourceBindings.mjs'

test.afterEach(() => clearRestoreCommittedForTests())

const A = 'assistant-yanweixi'
const storage = entries => {
  const m = new Map(Object.entries(entries))
  return {
    get length() { return m.size },
    key: i => [...m.keys()][i] ?? null,
    getItem: k => m.get(k) ?? null,
    setItem: (k, v) => m.set(k, String(v)),
    removeItem: k => m.delete(k),
  }
}
const json = value => JSON.stringify(value)

// ── P1-8 ──────────────────────────────────────────────────────────
// 每种能力槽位（聊天/语音/生图/向量/听觉/后台/MCP/抖音/账本）
// 的每种存储形状各植一把假令牌，聊天+SKILL 正文引用全部，真导出
// 瘦包全文搜零命中；剥除只去密钥不毁记录。
test('P1-8 各槽位密钥形状全采，聊天/SKILL 引用真导出瘦包零明文', async () => {
  const tokens = {}
  const put = (name, key, value) => { tokens[name] = 'FAKE-' + name + '-1234567890'; return [key, value(tokens[name])] }
  const entries = Object.fromEntries([
    put('vendor-key', 'ai-home.vendors', t => json([{ id: 'v1', endpoint: 'https://a.example.com/v1', keys: [{ id: 'k1', value: t }], models: [] }])),
    put('sub-access', 'ai-home.subscriptions', t => json([{ id: 's1', accessToken: t, refreshToken: 'FAKE-sub-refresh-1234567890' }])),
    put('local-keys', 'ai-home.local.keys', t => json({ [A]: t })),
    put('api-key-map', 'ai-home.apiKey', t => json({ [A]: t })),
    put('route-inline', 'ai-home.routeState', t => json({ routes: [{ id: 'r1', logicalId: 'm1', apiKey: t, baseUrl: 'https://a.example.com/v1', model: 'm1' }] })),
    // 生图：旧内嵌（全局+分助手）与独立 local-key（全局+分助手）
    put('image-legacy-global', 'ai-home.media.image', t => json({ apiSource: 'custom', baseUrl: 'https://img.example.com/v1', model: 'img', apiKey: t })),
    put('image-legacy-scoped', 'ai-home.media.image.' + A, t => json({ apiSource: 'custom', baseUrl: 'https://img.example.com/v1', model: 'img', apiKey: t })),
    put('image-local-global', 'ai-home.image.local-key', t => json({ endpoint: 'https://img.example.com/v1', value: t })),
    put('image-local-scoped', 'ai-home.image.local-key.' + A, t => json({ endpoint: 'https://img.example.com/v1', value: t })),
    // 语音：内嵌（全局+分助手）、独立 local-key、ElevenLabs 裸存
    put('audio-legacy-global', 'ai-home.media.audio', t => json({ source: 'independent', endpoint: 'https://tts.example.com/v1', model: 'tts', elevenLabsApiKey: t })),
    put('audio-legacy-scoped', 'ai-home.media.audio.' + A, t => json({ source: 'independent', endpoint: 'https://tts.example.com/v1', model: 'tts', apiKey: t })),
    put('speech-local-scoped', 'ai-home.speech.local-key.' + A, t => json({ binding: 'compatible https://tts.example.com/v1', value: t })),
    put('elevenlabs-bare', 'ai-home.speech.elevenlabs-key', t => t),
    // 向量/听觉/后台/旧模型槽位边槽
    put('vector', 'ai-home.vectorRecall.' + A, t => json({ enabled: true, endpoint: 'https://vec.example.com/v1', apiKey: t })),
    put('memory-models', 'ai-home.memoryModels.' + A, t => json({ embed: { model: 'bge-m3', apiKey: t } })),
    put('hearing', 'ai-home.hearing.' + A, t => json({ vendor: 'v1', model: 'whisper-1', apiKey: t })),
    put('auxiliary', 'ai-home.auxiliaryModel.' + A, t => json({ vendorId: 'v1', model: 'cheap', apiKey: t })),
    put('model-config', 'ai-home.modelConfig', t => json({ [A]: { endpoint: 'https://a.example.com/v1', model: 'm1', apiKey: t } })),
    // MCP/抖音/账本/会话/工作流结构化嵌套
    put('mcp-token', 'ai-home.local.mcp', t => json([{ id: 'mcp1', token: t, headers: { Authorization: 'Bearer FAKE-mcp-header-1234567890' }, assistantTokens: { [A]: 'FAKE-mcp-assistant-1234567890' } }])),
    put('mcp-connections', 'ai-home.mcpConnections', t => json({ [A]: [{ id: 'c1', token: t }] })),
    put('douyin', 'ai-home.douyin.auth', t => json({ secret: t })),
    put('relay-panel', 'ai-home.relayLedger.v1', t => json({ sites: { site1: { panelToken: t } } })),
    put('session', 'ai-home.sessionToken', t => t),
    put('workflow', 'ai-home.workflows.v1', t => json([{ id: 'w1', config: { apiKey: t } }])),
  ])
  tokens['sub-refresh'] = 'FAKE-sub-refresh-1234567890'
  tokens['mcp-header'] = 'FAKE-mcp-header-1234567890'
  tokens['mcp-assistant'] = 'FAKE-mcp-assistant-1234567890'
  const allTokens = Object.values(tokens)
  const reference = allTokens.join(' ')
  const store = storage({
    ...entries,
    'ai-home.conversations': json({ [A]: [{ id: 'c1', messages: [{ role: 'user', content: '这些是我的钥匙 ' + reference + ' 普通词 hello-world-value' }] }] }),
    ['ai-home.skills.' + A]: json([{ id: 'sk1', name: '查钥匙', instructions: '引用 ' + reference }]),
    // 普通配置的 value 字段不是密钥，不误采剥正文
    'ai-home.someConfig': json({ value: 'hello-world-value' }),
  })
  const collected = collectSecretValues(store)
  for (const token of allTokens) assert.ok(collected.includes(token), '采集到 ' + token)
  assert.ok(!collected.includes('hello-world-value'), '普通 value 不误采')

  for (const kind of ['chat', 'full']) {
    const payload = await buildBackupPayload(kind, [A], {
      storage: store, localMode: true,
      collectIndexed: async () => ({}),
      collectMemorySnapshot: async () => ({ memories: [], emotions: [], dreams: [], tombstones: [] }),
      collectAlbum: async () => ({ rows: [], assets: [] }),
    })
    const text = JSON.stringify(payload)
    for (const token of allTokens) assert.ok(!text.includes(token), kind + ' 瘦包无明文 ' + token)
    assert.ok(text.includes('[密钥已剥除]'), kind + ' 剥除留痕')
    assert.ok(text.includes('hello-world-value'), kind + ' 普通正文不误剥')
    assert.ok(text.includes('查钥匙'), kind + ' SKILL 记录不毁')
    assert.ok(text.includes('这些是我的钥匙'), kind + ' 聊天记录不毁')
  }
})

test('P1-8 进包内容自身扫描：重键 spill 后结构化密钥字段仍采', () => {
  const found = collectSecretValuesFromLocal({
    'ai-home.workflows.v1': json([{ id: 'w1', steps: [{ config: { apiKey: 'FAKE-heavy-workflow-1234' } }] }]),
    'ai-home.conversations': json({ [A]: [{ id: 'c1', messages: [{ content: '正文', token: 'FAKE-chat-field-123456' }] }] }),
  })
  assert.ok(found.includes('FAKE-heavy-workflow-1234'))
  assert.ok(!found.includes('FAKE-chat-field-123456'), '聊天正文键不反扫')
})

// ── P1-9 ──────────────────────────────────────────────────────────
const skill = (id, name, updatedAt) => ({ id, name, instructions: name + '步骤', ...(updatedAt ? { updatedAt } : {}) })
const call = (id, createdAt, updatedAt = createdAt) => ({
  id, assistantId: A, conversationId: '', direction: 'outgoing', state: 'completed', createdAt, updatedAt,
})

test('P1-9 合并助手：并集、本地较新胜、包内严格更新才赢、无 id 不增殖', () => {
  const merged = JSON.parse(mergeBackupSkillValues(
    json([skill('sk-new', '新技能', '2026-12-30T00:00:00Z'), skill('sk-same', '本地版', '2026-12-30T00:00:00Z')]),
    json([skill('sk-old', '旧技能', '2026-12-01T00:00:00Z'), skill('sk-same', '旧包版', '2026-12-01T00:00:00Z')]),
  ))
  assert.deepEqual(merged.map(s => s.id).sort(), ['sk-new', 'sk-old', 'sk-same'])
  assert.equal(merged.find(s => s.id === 'sk-same').name, '本地版', '本地较新胜')
  const newerIncoming = JSON.parse(mergeBackupSkillValues(
    json([skill('sk-same', '本地版', '2026-12-01T00:00:00Z')]),
    json([skill('sk-same', '新包版', '2026-12-30T00:00:00Z')]),
  ))
  assert.equal(newerIncoming[0].name, '新包版', '包内严格更新才赢')
  const legacy = json([{ name: '无id技能', instructions: '步骤' }])
  const once = mergeBackupSkillValues(legacy, legacy)
  assert.equal(mergeBackupSkillValues(once, legacy), once, '同包恢复两次不增殖')
  assert.throws(() => mergeBackupSkillValues('[]', '{"bad":true}'), /格式无效/)

  const calls = JSON.parse(mergeBackupPhoneCallValues(
    json([call('call-new', 2000)]), json([call('call-old', 1000), call('call-new', 2000, 1500)])))
  assert.deepEqual(calls.map(c => c.id), ['call-new', 'call-old'])
  assert.equal(calls[0].updatedAt, 2000, '通话记录本地较新胜')

  assert.equal(mergeBackupVoiceReplyValues('false', 'true'), 'false', '关掉不被旧包冲回开')
  assert.equal(mergeBackupVoiceReplyValues('true', 'false'), 'true', '本地已设为准')
  assert.equal(mergeBackupVoiceReplyValues(null, 'false'), 'false', '本地没设用包里的')
})

function boundaryStorage() {
  return storage({
    'ai-home.conversations': json({ [A]: [{ id: 'c1', messages: [] }] }),
    ['ai-home.skills.' + A]: json([skill('sk-new', '新技能', '2026-12-30T00:00:00Z')]),
    ['ai-home.phoneCalls.v1.' + A]: json([call('call-new', 2000)]),
    ['ai-home.chat.voiceReplies.' + A]: 'false',
  })
}
const oldBoundaryLocal = () => ({
  'ai-home.conversations': json({ [A]: [{ id: 'c1', messages: [] }] }),
  ['ai-home.skills.' + A]: json([skill('sk-old', '旧技能', '2026-12-01T00:00:00Z')]),
  ['ai-home.phoneCalls.v1.' + A]: json([call('call-old', 1000)]),
  ['ai-home.chat.voiceReplies.' + A]: 'true',
})
const restoreArgs = (store, local, extra = {}) => ({
  storage: store, local, applyIndexed: async () => async () => {}, syncServer: async () => {}, ...extra,
})

test('P1-9 合并恢复旧包不丢新建、不复活语音开关，恢复两次不增殖', async () => {
  const store = boundaryStorage()
  await executeBackupRestore(restoreArgs(store, oldBoundaryLocal()))
  clearRestoreCommittedForTests()
  await executeBackupRestore(restoreArgs(store, oldBoundaryLocal()))
  assert.deepEqual(JSON.parse(store.getItem('ai-home.skills.' + A)).map(s => s.id).sort(), ['sk-new', 'sk-old'])
  assert.deepEqual(JSON.parse(store.getItem('ai-home.phoneCalls.v1.' + A)).map(c => c.id), ['call-new', 'call-old'])
  assert.equal(store.getItem('ai-home.chat.voiceReplies.' + A), 'false')
})

test('P1-9 按助手合并恢复同口径；replace 仍整份覆盖', async () => {
  const store = boundaryStorage()
  const incoming = scopeAssistantBackup(makeBackupEnvelope('full', oldBoundaryLocal()), 'chat', A)
  await executeBackupRestore(restoreArgs(store, incoming.data.local, { chatAssistant: A }))
  clearRestoreCommittedForTests()
  assert.deepEqual(JSON.parse(store.getItem('ai-home.skills.' + A)).map(s => s.id).sort(), ['sk-new', 'sk-old'])
  assert.deepEqual(JSON.parse(store.getItem('ai-home.phoneCalls.v1.' + A)).map(c => c.id), ['call-new', 'call-old'])
  assert.equal(store.getItem('ai-home.chat.voiceReplies.' + A), 'false')

  const replaced = boundaryStorage()
  await executeBackupRestore(restoreArgs(replaced, oldBoundaryLocal(),
    { mode: 'replace', restoreScope: 'full', slim: true }))
  assert.deepEqual(JSON.parse(replaced.getItem('ai-home.skills.' + A)).map(s => s.id), ['sk-old'], 'replace 整份')
  assert.deepEqual(JSON.parse(replaced.getItem('ai-home.phoneCalls.v1.' + A)).map(c => c.id), ['call-old'])
  assert.equal(replaced.getItem('ai-home.chat.voiceReplies.' + A), 'true')
})

test('P1-9 失败保旧：形状坏与同步失败都不动本地小件', async () => {
  const store = boundaryStorage()
  const before = store.getItem('ai-home.skills.' + A)
  await assert.rejects(executeBackupRestore(restoreArgs(store,
    { ...oldBoundaryLocal(), ['ai-home.skills.' + A]: '{"bad":true}' })), /格式无效/)
  assert.equal(store.getItem('ai-home.skills.' + A), before)
  assert.equal(store.getItem('ai-home.chat.voiceReplies.' + A), 'false')

  clearRestoreCommittedForTests()
  await assert.rejects(executeBackupRestore(restoreArgs(store, oldBoundaryLocal(),
    { syncServer: async () => { throw Error('offline') } })), /offline/)
  assert.equal(store.getItem('ai-home.skills.' + A), before, '回滚保旧')
  assert.equal(store.getItem('ai-home.chat.voiceReplies.' + A), 'false')
})

// ── P1-10 ─────────────────────────────────────────────────────────
const vendor = (patch = {}) => ({
  id: 'v1', name: '甲家', endpoint: 'https://a.example.com/v1', enabled: true,
  keys: [{ id: 'k1', value: 'FAKE-KEY-11111111' }],
  models: [{ id: 'm1', selected: true, hidden: false }],
  ...patch,
})
const orphanState = () => normalizeRouteState({
  routes: [
    { id: 'ref', logicalId: 'm1', vendorId: 'v1', apiKey: 'FAKE-KEY-11111111', baseUrl: 'https://a.example.com/v1', model: 'm1', label: '引用线' },
    { id: 'orphan-key', logicalId: 'm1', apiKey: 'FAKE-KEY-11111111', baseUrl: 'https://a.example.com/v1', model: 'm1', label: '孤儿同Key线' },
    { id: 'orphan-addr', logicalId: 'm1', apiKey: 'FAKE-KEY-99999999', baseUrl: 'https://a.example.com', model: 'm1', label: '孤儿同址线' },
    { id: 'indep', logicalId: 'm2', apiKey: 'FAKE-KEY-22222222', baseUrl: 'https://b.example.com/v1', model: 'm2', label: '独立线' },
  ],
  active: { yan: 'm1', other: 'm2' }, fixed: { yan: 'orphan-key' },
})

test('P1-10 删供应商弹窗列明孤儿计数，清理一并带走，独立线路不受影响', () => {
  const state = orphanState()
  assert.equal(routeVendorMatch(state.routes[1], vendor()), 'key')
  assert.equal(routeVendorMatch(state.routes[2], vendor()), 'endpoint')
  assert.equal(routeVendorMatch(state.routes[3], vendor()), '')
  const refs = vendorReferenceList({ vendor: vendor(), routes: state.routes }).join('；')
  assert.match(refs, /待迁移旧线路 1 条：引用线/)
  assert.match(refs, /无引用旧线路 2 条（与这家同 Key\/同地址）：孤儿同Key线、孤儿同址线/)
  assert.doesNotMatch(refs, /独立线/)

  const pruned = pruneVendorFromAggregates(state, 'v1', ['k1'], vendor())
  assert.deepEqual(pruned.state.routes.map(r => r.id), ['indep'])
  assert.deepEqual(pruned.removedRoutes.sort(), ['orphan-addr', 'orphan-key', 'ref'])
  assert.deepEqual(pruned.state.fixed, {}, '固定选择解除')
  assert.deepEqual(pruned.state.active, { other: 'm2' }, '选中模型解除、独立的不动')
  // 删后各发送路径（私聊固定/群聊辅助自动）都无计划，独立线照常
  assert.equal(buildRoutePlan({ routes: pruned.state.routes, logicalId: 'm1', vendors: [], binding: { fixedRouteId: 'orphan-key' } }).length, 0)
  assert.equal(buildRoutePlan({ routes: pruned.state.routes, logicalId: 'm1', vendors: [] }).length, 0)
  assert.equal(buildRoutePlan({ routes: pruned.state.routes, logicalId: 'm2', vendors: [] }).length, 1, '合法独立线路不受影响')
})

test('P1-10 发送侧真拦：同 Key 孤儿按归属家隐藏/功能专用/停用/模型选择判定', () => {
  const orphan = orphanState().routes[1]
  assert.equal(routeRequestParams(orphan, [vendor({ hidden: true })]), null, '隐藏家不借孤儿照发')
  assert.equal(routeRequestParams(orphan, [vendor({ usage: 'function' })]), null, '功能专用不借孤儿照发')
  assert.equal(routeRequestParams(orphan, [vendor({ enabled: false })]), null, '停用家不借孤儿照发')
  assert.equal(routeRequestParams(orphan, [vendor({ models: [{ id: 'm1', selected: false }] })]), null, '取消勾选模型不照发')
  assert.ok(routeRequestParams(orphan, [vendor()]), '归属家正常时照常发')
  assert.ok(routeRequestParams(orphan, []), '无归属的独立旧线路保留期间照常发')
  // 同址不同 Key 是同网关的独立账号，发送侧不凭同址误拦
  const sameAddr = orphanState().routes[2]
  assert.ok(routeRequestParams(sameAddr, [vendor({ hidden: true })]), '同址独立账号不误拦')
})

test('P1-10 迁移保留内联凭据、不偷改隐藏选择；旧回退明示', () => {
  let seq = 0
  const makeId = () => 'id' + (++seq)
  const hidden = vendor({ hidden: true })
  const state = normalizeRouteState({
    routes: [{ id: 'orphan', logicalId: 'm1', apiKey: 'FAKE-KEY-11111111', baseUrl: 'https://a.example.com/v1', model: 'm1', label: '孤儿线' }],
    active: { yan: 'm1' },
  })
  const migrated = migrateLegacyRoutes(state, [hidden], makeId)
  assert.equal(migrated.vendors.length, 1, '不另建可见供应商偷改隐藏')
  assert.equal(migrated.vendors[0].hidden, true)
  assert.equal(migrated.state.routes.length, 0)
  assert.equal(migrated.state.aggregates[0].nodes[0].vendorId, 'v1', '节点归到原家')
  assert.match(migrated.issues[0].reasons.join('；'), /隐藏/, '迁完用不了明说原因')

  const moved = migrateLegacyRoutes(normalizeRouteState({
    routes: [{ id: 'orphan2', logicalId: 'm1', apiKey: 'FAKE-KEY-11111111', baseUrl: 'https://other.example.com/v1', model: 'm1', label: '异址孤儿线' }],
  }), [hidden], makeId)
  const carrier = moved.vendors.find(v => v.id !== 'v1')
  assert.ok(carrier, '异址另建承接家')
  assert.equal(carrier.hidden, true, '隐藏选择照抄不偷改')
  assert.equal(carrier.keys[0].value, 'FAKE-KEY-11111111', '内联凭据保留')

  const note = legacyFallbackNotice({
    profileId: 'ghost', profiles: [], vendors: [vendor()],
    fallback: { endpoint: 'https://old.example.com/v1', model: 'old-m' }, fallbackKey: 'FAKE-OLD-KEY-1234',
  })
  assert.match(note, /旧配置/, '旧回退明示不静默烧旧 Key')
})
