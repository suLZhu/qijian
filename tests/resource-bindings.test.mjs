import test from 'node:test'
import assert from 'node:assert/strict'
import {
  restoreModelConfigs, emptyBinding, normalizeProfiles, normalizeBindings, resolveModelConfig,
  resolveMcpConnections, isWorldEntryBound, toggleWorldEntryBinding, toggleMcpId,
  normalizePool, isInPool, togglePool, poolLabel,
} from '../src/resourceBindings.mjs'
import {
  BUILTIN_VENDORS, normalizeVendors, vendorModelProfileId, syncVendorProfiles,
  allVendorKeys, resolveVendorKey, resolveKeyCandidates, readKeyCandidates,
  isRetryableKeyStatus, orderedKeys, keyRoleLabel,
  DEFAULT_API_PATH, normalizeApiPath, chatRequestUrl, modelListUrl, groupModels,
} from '../src/vendors.mjs'

const A = 'assistant-yanweixi'
const B = 'assistant-yanshuo'
const PEOPLE = [A, B]

test('normalizeProfiles 过滤坏数据并保留供应商分组字段', () => {
  const out = normalizeProfiles([
    { id: 'p1', name: '  便宜档  ', endpoint: ' https://x/v1 ', model: ' m1 ', usdToCny: '7.1', vendor: '硅基流动', vendorId: 'siliconflow' },
    { id: '', name: '缺 id', endpoint: 'x', model: 'y' },
    null,
    'bad',
  ])
  assert.equal(out.length, 1)
  assert.equal(out[0].name, '便宜档')
  assert.equal(out[0].endpoint, 'https://x/v1')
  assert.equal(out[0].model, 'm1')
  assert.equal(out[0].usdToCny, '7.1')
  assert.equal(out[0].inputPrice, '')
  assert.equal(out[0].vendor, '硅基流动')
  assert.equal(out[0].vendorId, 'siliconflow')
  assert.deepEqual(normalizeProfiles(null), [])
  assert.equal(normalizeProfiles([{ id: 'old', name: '旧预设' }])[0].vendor, '')
})

test('normalizeBindings 对旧快照（完全缺省）生成兼容绑定', () => {
  const out = normalizeBindings(null, PEOPLE)
  assert.deepEqual(out[A], { modelProfileId: '', mcpIds: null, keyId: '' })
  assert.deepEqual(out[B], emptyBinding())
  const partial = normalizeBindings({ [A]: { modelProfileId: 'p1', mcpIds: ['x', 3, 'y'], keyId: 'k2' } }, PEOPLE)
  assert.equal(partial[A].modelProfileId, 'p1')
  assert.deepEqual(partial[A].mcpIds, ['x', 'y'])
  assert.equal(partial[A].keyId, 'k2')
  assert.deepEqual(partial[B], emptyBinding())
})

test('resolveModelConfig 优先预设，未绑定或预设缺失时回退旧配置', () => {
  const profiles = normalizeProfiles([{ id: 'p1', name: '新模型', endpoint: 'https://new/v1', model: 'new-m' }])
  const fallback = { endpoint: 'https://old/v1', model: 'old-m' }
  assert.deepEqual(resolveModelConfig('p1', profiles, fallback), {
    endpoint: 'https://new/v1', model: 'new-m', vendor: '', vendorId: '',
    inputPrice: '', outputPrice: '', cachedInputPrice: '', usdToCny: '7.2',
  })
  assert.equal(resolveModelConfig('', profiles, fallback), fallback)
  assert.equal(resolveModelConfig('deleted', profiles, fallback), fallback)
})

test('resolveMcpConnections：null = 全部启用（老数据），空数组 = 全部停用', () => {
  const list = [
    { id: 'a', name: 'A', enabled: true },
    { id: 'b', name: 'B', enabled: false },
    { id: 'c', name: 'C', enabled: true },
  ]
  assert.deepEqual(resolveMcpConnections(list, null).map(c => c.id), ['a', 'c'])
  assert.deepEqual(resolveMcpConnections(list, { ...emptyBinding() }).map(c => c.id), ['a', 'c'])
  assert.deepEqual(resolveMcpConnections(list, { ...emptyBinding(), mcpIds: [] }), [])
  assert.deepEqual(resolveMcpConnections(list, { ...emptyBinding(), mcpIds: ['c', 'ghost'] }).map(c => c.id), ['c'])
  assert.deepEqual(resolveMcpConnections(null, null), [])
})

test('世界书绑定只影响当前助手，不影响同条目的其他绑定', () => {
  const entries = [
    { id: 'w1', title: '设定一', enabled: true, boundCharacters: [A, B] },
    { id: 'w2', title: '设定二', enabled: true, boundCharacters: [B] },
  ]
  assert.equal(isWorldEntryBound(entries[0], A), true)
  assert.equal(isWorldEntryBound(entries[1], A), false)
  const unbound = toggleWorldEntryBinding(entries, A, 'w1', false)
  assert.deepEqual(unbound[0].boundCharacters, [B])
  assert.equal(entries[0].boundCharacters.includes(A), true, '原数组不可被就地修改')
  const rebound = toggleWorldEntryBinding(unbound, A, 'w1', true)
  assert.deepEqual(rebound[0].boundCharacters, [B, A])
  assert.deepEqual(rebound[1].boundCharacters, [B])
  assert.deepEqual(toggleWorldEntryBinding(rebound, A, 'w1', true)[0].boundCharacters, [B, A], '重复勾选不产生重复项')
})

test('toggleMcpId 首次取消时固化完整列表，避免误变成只启用一项', () => {
  const allIds = ['a', 'b', 'c']
  const unset = emptyBinding()
  const afterUncheck = toggleMcpId(unset, 'b', false, allIds)
  assert.deepEqual(afterUncheck.mcpIds, ['a', 'c'])
  assert.deepEqual(toggleMcpId(afterUncheck, 'b', true, allIds).mcpIds, ['a', 'c', 'b'])
  assert.deepEqual(toggleMcpId(unset, 'b', true, allIds).mcpIds, ['a', 'b', 'c'], '已启用项重复勾选不改变顺序也不重复')
  assert.equal(toggleMcpId(unset, 'x', true, []).mcpIds.length, 1)
})

// ── 设置页勾选池：只有勾进池里的 001 / 002 条目才出现在聊天窗口 ──
test('勾选池：未配置时全部可见，第一次勾选会固化完整清单', () => {
  const all = ['w1', 'w2', 'w3']
  const pool = normalizePool(null)
  assert.deepEqual(pool, { worldIds: null, mcpIds: null })
  assert.equal(isInPool(pool, 'worldIds', 'w2', all), true)
  const after = togglePool(pool, 'worldIds', 'w2', false, all)
  assert.deepEqual(after, { worldIds: ['w1', 'w3'], mcpIds: null })
  assert.equal(isInPool(after, 'worldIds', 'w2', all), false)
  assert.equal(isInPool(after, 'worldIds', 'w1', all), true)
  assert.deepEqual(togglePool(after, 'worldIds', 'w2', true, all).worldIds, ['w1', 'w3', 'w2'])
  assert.equal(poolLabel(0), '001')
  assert.equal(poolLabel(12), '013')
})

test('勾选池：显式清单为空就是一项都不放出来，坏数据会被过滤', () => {
  const empty = normalizePool({ worldIds: [], mcpIds: ['m1', 7] })
  assert.deepEqual(empty, { worldIds: [], mcpIds: ['m1'] })
  assert.equal(isInPool(empty, 'worldIds', 'w1', ['w1']), false)
  assert.deepEqual(togglePool(empty, 'mcpIds', 'm1', false, ['m1']).mcpIds, [])
})

// ── 供应商中心：预置、多选模型、多 KEY ──
test('normalizeVendors 预置服务商不带任何写死模型，旧预置未勾选模型升级时被清掉', () => {
  const list = normalizeVendors(null)
  assert.ok(list.some(v => v.name === 'DeepSeek'))
  assert.ok(list.some(v => v.name === '硅基流动'))
  assert.ok(list.every(v => v.models.length === 0))
  assert.ok(list.every(v => v.keys.length === 0))
  assert.equal(list[0].endpoint, BUILTIN_VENDORS[0].endpoint)
  assert.ok(BUILTIN_VENDORS.every(v => v.models.length === 0))
  const old = normalizeVendors([{
    id: 'deepseek', name: 'DeepSeek', endpoint: 'https://api.deepseek.com/v1', builtin: true,
    keys: [], models: [{ id: 'deepseek-chat', selected: false }, { id: 'my-model', selected: true }],
  }])
  assert.deepEqual(old[0].models.map(m => m.id), ['my-model'])
})

test('供应商勾选状态、多 KEY、自定义模型与自定义供应商都能往返', () => {
  const saved = [{
    id: 'deepseek', name: 'DeepSeek', endpoint: 'https://custom/v1', builtin: true,
    keys: [{ id: 'k1', label: '主号', value: 'sk-a' }, { id: 'k2', label: '备用', value: 'sk-b' }],
    models: [{ id: 'deepseek-chat', selected: true }, { id: 'my-model', name: '自建模型', selected: true }],
  }, { id: 'custom-1', name: '我的中转', endpoint: 'https://mine/v1', builtin: false, keys: [], models: [{ id: 'foo', selected: true }] }]
  const list = normalizeVendors(saved)
  assert.equal(list[0].endpoint, 'https://custom/v1')
  assert.equal(list[0].keys.length, 2)
  assert.equal(list[0].models.find(m => m.id === 'deepseek-chat').selected, true)
  assert.equal(list[0].models.find(m => m.id === 'my-model').name, '自建模型')
  assert.equal(list.find(v => v.id === 'custom-1').name, '我的中转')
})

test('syncVendorProfiles 把勾选模型变成带分组名的预设，并保留手动预设', () => {
  const vendors = normalizeVendors([{
    id: 'deepseek', name: 'DeepSeek', endpoint: 'https://api.deepseek.com/v1', builtin: true,
    keys: [], models: [{ id: 'deepseek-chat', selected: true }, { id: 'deepseek-reasoner', selected: false }],
  }])
  const manual = { id: 'p1', name: '手动预设', endpoint: 'x', model: 'y' }
  const out = syncVendorProfiles(vendors, [manual])
  assert.equal(out.length, 2)
  assert.equal(out[0].id, vendorModelProfileId('deepseek', 'deepseek-chat'))
  assert.equal(out[0].vendor, 'DeepSeek')
  assert.equal(out[0].endpoint, 'https://api.deepseek.com/v1')
  assert.equal(out[1].id, 'p1')
  const again = syncVendorProfiles(normalizeVendors(null), out)
  assert.equal(again.length, 1, '取消全部勾选后 vendor 预设被清掉，手动预设仍在')
  assert.equal(again[0].id, 'p1')
})

test('多 KEY：按 id 取到对应 Key，未选或失效时回退空串', () => {
  const vendors = normalizeVendors([{
    id: 'deepseek', name: 'DeepSeek', endpoint: 'https://api.deepseek.com/v1', builtin: true,
    keys: [{ id: 'k1', label: '主号', value: 'sk-a' }, { id: 'k2', label: '备用', value: 'sk-b' }], models: [],
  }])
  assert.equal(allVendorKeys(vendors).length, 2)
  assert.equal(allVendorKeys(vendors)[0].vendorName, 'DeepSeek')
  assert.equal(resolveVendorKey(vendors, 'k2'), 'sk-b')
  assert.equal(resolveVendorKey(vendors, ''), '')
  assert.equal(resolveVendorKey(vendors, 'ghost'), '')
})

// ── 多 KEY：备用优先、主号兜底、失败自动换 ──
test('旧数据按备注名推断主号/备用，排序时备用在前', () => {
  const vendors = normalizeVendors([{
    id: 'deepseek', name: 'DeepSeek', endpoint: 'https://x/v1', builtin: true,
    keys: [
      { id: 'k1', label: '主号', value: 'sk-main' },
      { id: 'k2', label: '备用', value: 'sk-back' },
      { id: 'k3', label: '临时', value: 'sk-tmp' },
    ], models: [],
  }])
  assert.deepEqual(vendors[0].keys.map(k => k.role), ['primary', 'backup', 'backup'])
  assert.deepEqual(orderedKeys(vendors[0].keys).map(k => k.id), ['k2', 'k3', 'k1'])
  assert.equal(keyRoleLabel('primary'), '主号')
  assert.equal(keyRoleLabel('backup'), '备用')
  // 下拉里看到的顺序同样备用优先
  assert.deepEqual(allVendorKeys(vendors).map(k => k.id), ['k2', 'k3', 'k1'])
})

test('候选队列：默认备用 → 主号 → 旧的按助手 Key，显式选中的提到最前', () => {
  const vendors = normalizeVendors([{
    id: 'deepseek', name: 'DeepSeek', endpoint: 'https://x/v1', builtin: true,
    keys: [
      { id: 'k1', label: '主号', value: 'sk-main', role: 'primary' },
      { id: 'k2', label: '备用', value: 'sk-back', role: 'backup' },
    ], models: [],
  }])
  assert.deepEqual(resolveKeyCandidates(vendors, '', 'sk-old', 'deepseek'), ['sk-back', 'sk-main', 'sk-old'])
  assert.deepEqual(resolveKeyCandidates(vendors, 'k1', 'sk-old', 'deepseek'), ['sk-main', 'sk-back', 'sk-old'])
  assert.deepEqual(resolveKeyCandidates(vendors, 'ghost', 'sk-old', 'deepseek'), ['sk-back', 'sk-main', 'sk-old'])
  // 不同供应商的 Key 不混用；没配 Key 时仍回退旧 Key
  assert.deepEqual(resolveKeyCandidates(vendors, '', 'sk-old', 'siliconflow'), ['sk-old'])
  assert.deepEqual(resolveKeyCandidates(vendors, '', '', 'deepseek'), ['sk-back', 'sk-main'])
})

test('按 Base URL 推导聊天 / 模型列表地址，自定义 API 路径真实生效', () => {
  assert.equal(DEFAULT_API_PATH, '/chat/completions')
  assert.equal(normalizeApiPath('v1/responses/'), '/v1/responses')
  assert.equal(normalizeApiPath(''), '/chat/completions')
  assert.equal(chatRequestUrl({ endpoint: 'https://api.openai.com/v1' }), 'https://api.openai.com/v1/chat/completions')
  assert.equal(chatRequestUrl({ endpoint: 'https://api.openai.com/v1/chat/completions' }), 'https://api.openai.com/v1/chat/completions')
  assert.equal(chatRequestUrl({ endpoint: 'https://my.example/v1', apiPath: '/v1/responses' }), 'https://my.example/v1/v1/responses')
  assert.equal(modelListUrl({ endpoint: 'https://api.openai.com/v1' }), 'https://api.openai.com/v1/models')
  assert.equal(modelListUrl({ endpoint: 'https://open.bigmodel.cn/api/paas/v4' }), 'https://open.bigmodel.cn/api/paas/v4/models')
  assert.equal(modelListUrl({ endpoint: 'https://my.example' }), 'https://my.example/v1/models')
  assert.equal(modelListUrl({ endpoint: 'https://my.example/v1/chat/completions' }), 'https://my.example/v1/models')
  assert.equal(modelListUrl({ endpoint: 'https://my.example/v1', modelsPath: 'v1/models/mine' }), 'https://my.example/v1/v1/models/mine')
  assert.equal(chatRequestUrl({ endpoint: '' }), '')
  assert.equal(modelListUrl(null), '')
})

test('从网址拉到的模型按大系列折叠（GPT / Claude / DeepSeek…），组内保持上游顺序', () => {
  const groups = groupModels([
    'claude-opus-4.6', 'claude-haiku-5.5', 'claude-opus-5', 'Qwen/Qwen3-8B', 'gpt-4o-mini',
    'deepseek-r1', 'deepseek-v3.2', 'deepseek-v4', 'o3-mini', 'mystery-model-1', '', null,
    '反重力Claude-3.5', '按次gpt-4o', 'GeminiPro', '深度求索R1',
    'Aeon 3.0', 'Aeon Rplora',
  ])
  // 同一个系列的 sonnet / opus / R1 / V3.2 / V4 全部并进一组，不再一条一个类。
  assert.deepEqual(groups.map(g => g.id), ['gpt', 'claude', 'deepseek', 'gemini', 'qwen', 'name:mystery', 'name:aeon'])
  assert.deepEqual(groups.find(g => g.id === 'gpt').models, ['gpt-4o-mini', 'o3-mini', '按次gpt-4o'])
  assert.deepEqual(groups.find(g => g.id === 'claude').models,
    ['claude-opus-4.6', 'claude-haiku-5.5', 'claude-opus-5', '反重力Claude-3.5'])
  assert.deepEqual(groups.find(g => g.id === 'deepseek').models,
    ['deepseek-r1', 'deepseek-v3.2', 'deepseek-v4', '深度求索R1'])
  assert.deepEqual(groups.find(g => g.id === 'gemini').models, ['GeminiPro'])
  assert.deepEqual(groups.find(g => g.id === 'qwen').models, ['Qwen/Qwen3-8B'])
  assert.equal(groups.find(g => g.id === 'claude').label, 'Claude')
  assert.equal(groups.find(g => g.id === 'name:aeon').label, 'Aeon')
  assert.deepEqual(groups.find(g => g.id === 'name:aeon').models, ['Aeon 3.0', 'Aeon Rplora'])
  assert.deepEqual(groupModels(null), [])
})

test('服务端读候选队列兼容旧客户端，并限制最多 6 把', () => {
  assert.deepEqual(readKeyCandidates({ apiKey: 'sk-one' }), ['sk-one'])
  assert.deepEqual(readKeyCandidates({ apiKey: 'sk-one', apiKeys: ['sk-a', '', ' sk-b '] }), ['sk-a', 'sk-b'])
  assert.deepEqual(readKeyCandidates({ apiKeys: ['1', '2', '3', '4', '5', '6', '7'] }).length, 6)
  assert.deepEqual(readKeyCandidates({}), [])
  assert.equal(isRetryableKeyStatus(401), true)
  assert.equal(isRetryableKeyStatus(429), true)
  assert.equal(isRetryableKeyStatus(400), false)
})

test('模型配置兼容旧共享配置和部分助手快照，保留其他助手原配置', () => {
  const shared = { endpoint: 'https://example.org/v1', model: 'initial' }
  const previous = restoreModelConfigs(shared, ['A', 'B'])
  const restored = restoreModelConfigs({ A: { ...shared, model: 'replacement' } }, ['A', 'B'], previous)
  assert.equal(restored.A.model, 'replacement')
  assert.equal(restored.B.model, 'initial')
  assert.equal(previous.A.model, 'initial')
})

test('换供应商后旧绑定和旧助手凭据不能跨站重试', () => {
  const vendors = [
    { id: 's', subscription: true, keys: [{ id: 's1', value: 'token' }] },
    { id: 'r', keys: [{ id: 'r1', value: 'relay' }] },
  ]
  assert.deepEqual(resolveKeyCandidates(vendors, 's1', 'token', 'r'), ['relay'])
  assert.deepEqual(resolveKeyCandidates(vendors, 'r1', 'legacy', 's'), ['token'])
  assert.deepEqual(resolveKeyCandidates(vendors, '', 'legacy'), ['legacy'])
  assert.deepEqual(resolveKeyCandidates(vendors, 's1', 'token'), [])
})

test('同一供应商的订阅与普通凭据按账号关联隔离', async () => {
  const { resolveChatAccess } = await import('../src/vendors.mjs')
  const vendors = [{ id: 'openai', subscription: true, keys: [
    { id: 'api', value: 'normal', role: 'backup' }, { id: 'auth', value: 'oauth' },
  ] }]
  const account = { vendorId: 'openai', vendorKeyId: 'auth', loggedIn: true, channelId: 'gpt', accountId: 'acct' }
  const access = (keyId, accounts = [account]) => resolveChatAccess(vendors, accounts, 'openai', keyId, 'oauth')
  assert.deepEqual(access('api'), { apiKeys: ['normal'], protocol: '', accountId: '' })
  assert.deepEqual(access('auth'), { apiKeys: ['oauth'], protocol: 'codex', accountId: 'acct' })
  assert.deepEqual(access(''), access('auth'))
  assert.deepEqual(access('auth', []).apiKeys, [])
  assert.deepEqual(access('auth', [{ ...account, loggedIn: false }]).apiKeys, [])
})

test('供应商改名、清空地址及模型自定义费率在同步和重启后保留',()=>{
  const vendors=normalizeVendors([{id:'deepseek',name:'我的中转',endpoint:'',keys:[],models:[{id:'my-model',name:'模型',selected:true}]}])
  const vendor=vendors.find(v=>v.id==='deepseek')
  assert.equal(vendor.name,'我的中转');assert.equal(vendor.endpoint,'')
  const id=vendorModelProfileId('deepseek','my-model')
  const old={id,name:'旧名',model:'my-model',endpoint:'旧地址',vendorId:'deepseek',inputPrice:'0.5',outputPrice:'1.2',cachedInputPrice:'0.1',usdToCny:'7.1',customField:'keep'}
  const result=syncVendorProfiles(vendors,[old]).find(p=>p.id===id)
  assert.equal(result.name,'模型');assert.equal(result.endpoint,'');assert.equal(result.vendor,'我的中转')
  assert.equal(result.inputPrice,'0.5');assert.equal(result.outputPrice,'1.2');assert.equal(result.cachedInputPrice,'0.1');assert.equal(result.usdToCny,'7.1');assert.equal(result.customField,'keep')
})

test('删除和排序供应商在重新加载后保持，订阅配置不受影响',()=>{
  const saved=[{id:'custom-2',name:'第二家',endpoint:'https://two.example',keys:[],models:[]},{id:'deepseek',name:'第一家',endpoint:'https://first.example',keys:[],models:[]},{id:'sub-gpt',name:'订阅账号',endpoint:'https://sub.example',subscription:true,subscriptionChannel:'gpt',subscriptionAccountId:'account',keys:[{id:'token',label:'订阅',value:'secret',role:'primary'}],models:[{id:'gpt-test',name:'gpt-test',selected:true,source:'subscription'}]}]
  const first=normalizeVendors(saved),second=normalizeVendors(JSON.parse(JSON.stringify(first)))
  assert.deepEqual(second.map(v=>v.id),['custom-2','deepseek','sub-gpt'])
  assert.equal(second[2].subscriptionChannel,'gpt');assert.equal(second[2].keys[0].value,'secret');assert.equal(second[2].models[0].source,'subscription')
  assert.deepEqual(normalizeVendors([]),[])
})
