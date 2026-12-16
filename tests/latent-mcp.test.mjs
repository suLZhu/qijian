import test from 'node:test'
import assert from 'node:assert/strict'
import { webcrypto } from 'node:crypto'
import { localHandle } from '../src/localBackend.mjs'
import { prepareBackupMcp } from '../src/backupMcp.mjs'
import { collectBackupLocal, localKeysForRestore, makeBackupEnvelope } from '../src/backups.mjs'
import { isLatentAllowedTool, isLatentReadTool, isLatentToolAllowedInContext, isLatentWriteTool, normalizeLatentUrl, sanitizeLatentArguments } from '../src/latentMcp.mjs'

const YWX = 'assistant-yanweixi', YS = 'assistant-yanshuo'
const TOOLS = ['latent_session_start', 'latent_search', 'latent_passive_recall', 'latent_append',
  'latent_supersede', 'latent_correct', 'latent_cleanup', 'latent_unresolved', 'latent_thread_close',
  'latent_delete_all', 'memory_wipe']

function harness() {
  globalThis.crypto ??= webcrypto
  const store = new Map()
  const calls = []
  let failHttp = false
  const oldFetch = globalThis.fetch
  globalThis.localStorage = {
    getItem: k => store.get(k) ?? null,
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: k => store.delete(k),
    key: i => [...store.keys()][i] ?? null,
    get length() { return store.size },
  }
  globalThis.fetch = async (url, init) => {
    const payload = JSON.parse(init.body)
    const headers = new Headers(init.headers)
    calls.push({ url: String(url), method: payload.method, params: payload.params,
      auth: headers.get('authorization'), assistant: headers.get('x-qijian-assistant'),
      session: headers.get('mcp-session-id') })
    if (failHttp) return new Response('unauthorized', { status: 401 })
    if (payload.method === 'notifications/initialized') return new Response(null, { status: 204 })
    const result = payload.method === 'initialize' ? { protocolVersion: '2025-03-26' }
      : payload.method === 'tools/list' ? { tools: TOOLS.map(name => ({ name, inputSchema: { type: 'object' } })) }
      : { content: [{ type: 'text', text: 'ok:' + payload.params.name + ':' + payload.params.arguments.context }] }
    return Response.json({ jsonrpc: '2.0', id: payload.id, result },
      { headers: { 'mcp-session-id': 'sess-' + headers.get('authorization') } })
  }
  const req = async (path, method = 'GET', body) =>
    localHandle(path, { method, body: body === undefined ? undefined : JSON.stringify(body) })
  return { store, calls, req, setFail: v => { failHttp = v },
    restore() { globalThis.fetch = oldFetch; delete globalThis.localStorage } }
}

test('Latent 工具白名单与读写分类、地址校验', () => {
  for (const name of ['latent_session_start', 'latent_search', 'latent_passive_recall'])
    assert.ok(isLatentReadTool(name) && isLatentAllowedTool(name), name)
  for (const name of ['latent_append', 'latent_supersede', 'latent_correct', 'latent_cleanup', 'latent_unresolved', 'latent_thread_close'])
    assert.ok(isLatentWriteTool(name) && isLatentAllowedTool(name), name)
  for (const name of ['latent_delete_all', 'latent_', 'search', '']) assert.equal(isLatentAllowedTool(name), false, name)
  // 私池隔离：私聊读写本人私池，群聊只读说话人自己的私池
  for (const name of ['latent_session_start', 'latent_search', 'latent_passive_recall']) {
    assert.ok(isLatentToolAllowedInContext(name, 'group'), name)
    assert.ok(isLatentToolAllowedInContext(name, 'private'), name)
  }
  for (const name of ['latent_append', 'latent_supersede', 'latent_correct', 'latent_cleanup', 'latent_unresolved', 'latent_thread_close']) {
    assert.equal(isLatentToolAllowedInContext(name, 'group'), false, name)
    assert.ok(isLatentToolAllowedInContext(name, 'private'), name)
  }
  // 模型不能借参数指定池子/主人/场景
  assert.deepEqual(
    sanitizeLatentArguments({ query: '灯塔', pool: 'shared', scope: 'all', owner: YS, assistantId: YS, shared: true, context: 'private' }, 'group'),
    { query: '灯塔', context: 'group' })
  assert.deepEqual(sanitizeLatentArguments({ content: 'x', visibility: 'shared', context: 'group' }, 'private'),
    { content: 'x', context: 'private' })
  assert.equal(normalizeLatentUrl('https://memory.example.com/mcp'), 'https://memory.example.com/mcp')
  assert.equal(normalizeLatentUrl('http://localhost:8787/mcp'), 'http://localhost:8787/mcp')
  assert.equal(normalizeLatentUrl('http://127.0.0.1:8787/mcp'), 'http://127.0.0.1:8787/mcp')
  assert.throws(() => normalizeLatentUrl('http://memory.example.com/mcp'), /HTTPS/)
  assert.throws(() => normalizeLatentUrl('https://user:pass@memory.example.com/mcp'), /账号密码/)
  assert.throws(() => normalizeLatentUrl('不是地址'), /无效/)
})

test('Latent 连接自动双绑定、按人选 token、context 由栖间注入、白名单与列表不泄 token', async () => {
  const h = harness()
  try {
    assert.equal((await h.req('/api/mcp/latent', 'POST',
      { url: 'http://memory.example.com/mcp', tokens: { yanweixi: 'tok-ywx', yanshuo: 'tok-ys' } })).status, 400)
    assert.equal((await h.req('/api/mcp/latent', 'POST',
      { url: 'https://memory.example.com/mcp', tokens: { yanweixi: 'same', yanshuo: 'same' } })).status, 400)
    assert.equal((await h.req('/api/mcp/latent', 'POST',
      { url: 'https://memory.example.com/mcp', tokens: { yanweixi: 'tok-ywx' } })).status, 400)

    const added = await h.req('/api/mcp/latent', 'POST',
      { url: 'https://memory.example.com/mcp', tokens: { yanweixi: 'tok-ywx', yanshuo: 'tok-ys' } })
    assert.equal(added.status, 200)
    const { connection, boundPeople } = await added.json()
    assert.equal(connection.provider, 'latent')
    assert.equal(connection.name, 'Latent 长期记忆')
    assert.deepEqual(boundPeople, [YWX, YS])
    assert.equal(JSON.stringify(connection).includes('tok-'), false)
    // 连接验证时两位助手各用自己的 token + 身份头真连了一次
    const inits = h.calls.filter(c => c.method === 'initialize')
    assert.deepEqual(inits.map(c => [c.auth, c.assistant]).sort(),
      [['Bearer tok-ys', YS], ['Bearer tok-ywx', YWX]].sort())

    // 自动双绑定
    for (const person of [YWX, YS]) {
      const bindings = await (await h.req('/api/mcp/bindings?person=' + person)).json()
      assert.deepEqual(bindings.connectionIds, [connection.id])
    }
    // 列表不回显 token
    const list = await (await h.req('/api/mcp')).json()
    assert.equal(JSON.stringify(list).includes('tok-'), false)
    assert.equal(Object.hasOwn(list.connections[0], 'assistantTokens'), false)

    const path = '/api/mcp/' + connection.id
    // 工具目录只剩白名单；群聊目录只给只读工具，写工具不挂载
    const tools = await (await h.req(path + '/tools', 'POST', { person: YWX })).json()
    assert.deepEqual(tools.tools.map(t => t.name), TOOLS.slice(0, 9))
    const groupTools = await (await h.req(path + '/tools', 'POST', { person: YS, context: 'group' })).json()
    assert.deepEqual(groupTools.tools.map(t => t.name), TOOLS.slice(0, 3))
    // 未绑定的其他助手拒绝
    assert.equal((await h.req(path + '/tools', 'POST', { person: 'assistant-other' })).status, 404)
    assert.equal((await h.req(path + '/call', 'POST', { person: 'assistant-other', name: 'latent_search' })).status, 404)
    // 白名单外工具拒绝
    assert.equal((await h.req(path + '/call', 'POST', { person: YWX, name: 'latent_delete_all' })).status, 403)

    // 私聊：模型冒充 group、指定池子/主人也被栖间覆盖/剥掉；用晏未晞 token
    const priv = await h.req(path + '/call', 'POST',
      { person: YWX, name: 'latent_search', arguments: { query: '灯塔', context: 'group', pool: 'shared', owner: YS }, context: 'private' })
    assert.equal(priv.status, 200)
    assert.match(JSON.stringify(await priv.json()), /ok:latent_search:private/)
    // 群聊只读说话人自己的私池：言朔发言用言朔 token 读，模型给
    // private/指定池子也被覆盖/剥掉
    const group = await h.req(path + '/call', 'POST',
      { person: YS, name: 'latent_search', arguments: { query: '灯塔', context: 'private', pool: 'shared', assistantId: YWX }, context: 'group' })
    assert.equal(group.status, 200)
    assert.match(JSON.stringify(await group.json()), /ok:latent_search:group/)
    // 群聊写入一律拒绝且不发往服务器（两位说话人都一样）
    const callsBefore = h.calls.length
    for (const person of [YWX, YS])
      for (const name of ['latent_append', 'latent_supersede', 'latent_correct', 'latent_cleanup', 'latent_unresolved', 'latent_thread_close']) {
        const denied = await h.req(path + '/call', 'POST',
          { person, name, arguments: { content: 'x' }, context: 'group' })
        assert.equal(denied.status, 403, person + ' ' + name)
        assert.match((await denied.json()).error, /只读你自己的私池/)
      }
    assert.equal(h.calls.length, callsBefore)
    const toolCalls = h.calls.filter(c => c.method === 'tools/call')
    assert.deepEqual(toolCalls.map(c => [c.auth, c.assistant, c.session]),
      [['Bearer tok-ywx', YWX, 'sess-Bearer tok-ywx'], ['Bearer tok-ys', YS, 'sess-Bearer tok-ys']])
    // 发往服务器的参数里没有池子/主人字段，场景是栖间注入的
    assert.deepEqual(toolCalls.map(c => c.params.arguments),
      [{ query: '灯塔', context: 'private' }, { query: '灯塔', context: 'group' }])

    // 通用 PUT 不能手改 url/token；停用/启用保留双 token
    assert.equal((await h.req(path, 'PUT', { url: 'https://evil.example.com/mcp' })).status, 400)
    assert.equal((await h.req(path, 'PUT', { token: 'x' })).status, 400)
    assert.equal((await h.req(path, 'PUT', { assistantTokens: { [YWX]: 'x' } })).status, 400)
    assert.equal((await h.req(path, 'PUT', { enabled: false })).status, 200)
    assert.equal((await h.req(path + '/call', 'POST', { person: YWX, name: 'latent_search' })).status, 404)
    assert.equal((await h.req(path, 'PUT', { enabled: true })).status, 200)
    assert.equal((await h.req(path + '/call', 'POST', { person: YS, name: 'latent_search', context: 'private' })).status, 200)

    // 重新连接复用同一张卡、换 token 生效
    const reconnected = await h.req('/api/mcp/latent', 'POST',
      { url: 'https://memory.example.com/mcp', tokens: { yanweixi: 'tok-ywx-2', yanshuo: 'tok-ys-2' } })
    assert.equal((await reconnected.json()).connection.id, connection.id)
    assert.equal((await h.req(path + '/call', 'POST', { person: YWX, name: 'latent_search' })).status, 200)
    assert.equal(h.calls.filter(c => c.method === 'tools/call').at(-1).auth, 'Bearer tok-ywx-2')

    // 删除卡清绑定
    assert.equal((await h.req(path, 'DELETE')).status, 200)
    for (const person of [YWX, YS])
      assert.deepEqual((await (await h.req('/api/mcp/bindings?person=' + person)).json()).connectionIds, [])
    assert.deepEqual((await (await h.req('/api/mcp')).json()).connections, [])
  } finally { h.restore() }
})

test('Latent 连接验证失败不保存；备份恢复后无 token fail-closed', async () => {
  const h = harness()
  try {
    h.setFail(true)
    const failed = await h.req('/api/mcp/latent', 'POST',
      { url: 'https://memory.example.com/mcp', tokens: { yanweixi: 'tok-ywx', yanshuo: 'tok-ys' } })
    assert.equal(failed.status, 502)
    assert.deepEqual((await (await h.req('/api/mcp')).json()).connections, [])
    h.setFail(false)

    // 模拟同模式备份恢复：卡片与绑定在、token 被剥掉 → 调用拒绝且不发请求
    const id = 'c9147d62-702b-4e60-ad8b-bf6a4e16359b'
    h.store.set('ai-home.local.mcp', JSON.stringify([{ id, name: 'Latent 长期记忆',
      url: 'https://memory.example.com/mcp', transport: 'httpStream', provider: 'latent', enabled: true }]))
    h.store.set('ai-home.local.mcpBindings', JSON.stringify({ [YWX]: [id], [YS]: [id] }))
    const before = h.calls.length
    assert.equal((await h.req('/api/mcp/' + id + '/tools', 'POST', { person: YWX })).status, 403)
    assert.equal((await h.req('/api/mcp/' + id + '/call', 'POST', { person: YS, name: 'latent_search' })).status, 403)
    assert.equal(h.calls.length, before)
  } finally { h.restore() }
})

test('Latent token 不进任何备份，跨模式不迁移卡片与绑定', () => {
  const id = 'c9147d62-702b-4e60-ad8b-bf6a4e16359b'
  const catalog = JSON.stringify([{ id, name: 'Latent 长期记忆', url: 'https://memory.example.com/mcp',
    transport: 'httpStream', provider: 'latent', enabled: true,
    assistantTokens: { [YWX]: 'tok-ywx', [YS]: 'tok-ys' } }])
  const bindings = JSON.stringify({ [YWX]: [id], [YS]: [id] })
  const store = new Map([['ai-home.local.mcp', catalog], ['ai-home.local.mcpBindings', bindings]])
  const storage = { getItem: k => store.get(k) ?? null, key: i => [...store.keys()][i] ?? null,
    get length() { return store.size } }
  for (const kind of ['full', 'mcp']) {
    const collected = collectBackupLocal(storage, kind)
    assert.equal(JSON.stringify(collected).includes('tok-'), false, kind)
    assert.ok(collected['ai-home.local.mcp'].includes('Latent 长期记忆'), kind)
    // 手改备份把 token 塞回来，恢复侧也剥掉
    const restored = localKeysForRestore(makeBackupEnvelope(kind,
      { 'ai-home.local.mcp': catalog, 'ai-home.local.mcpBindings': bindings }), kind)
    assert.equal(JSON.stringify(restored).includes('tok-'), false, kind)
  }
  const converted = { crossMode: true, local: { 'ai-home.local.mcp': catalog, 'ai-home.local.mcpBindings': bindings }, server: {} }
  assert.deepEqual(prepareBackupMcp(converted, 'full', false).server.mcp, { version: 1, services: [], bindings: [] })
})

test('Latent 写操作默认自动，ask/deny 仍生效；记忆意图挂载 latent 工具', async () => {
  const { authorizeChatTool } = await import('../src/chatToolPolicy.mjs')
  const noPolicies = async () => ({ ok: true, json: async () => ({ policies: [] }) })
  for (const tool of ['latent_append', 'latent_supersede', 'latent_correct', 'latent_cleanup', 'latent_unresolved', 'latent_thread_close', 'latent_search'])
    await authorizeChatTool({ person: YWX, tool, fetchPolicy: noPolicies,
      confirm: async () => { throw new Error('should not ask') } })
  const askFetch = async () => ({ ok: true, json: async () => ({ policies: [{ tool: 'latent_append', mode: 'ask' }] }) })
  let asked = ''
  await authorizeChatTool({ person: YWX, tool: 'latent_append', fetchPolicy: askFetch,
    confirm: async t => { asked = t; return true } })
  assert.equal(asked, 'latent_append')
  const denyFetch = async () => ({ ok: true, json: async () => ({ policies: [{ tool: 'latent_append', mode: 'deny' }] }) })
  await assert.rejects(authorizeChatTool({ person: YWX, tool: 'latent_append', fetchPolicy: denyFetch, confirm: async () => true }), /禁止/)

  const { createChatToolMountPlan } = await import('../src/chatToolMountPlan.mjs')
  const tools = ['latent_search', 'latent_append'].map(name =>
    ({ type: 'function', function: { name, description: '', parameters: { type: 'object' } } }))
  const routes = new Map(tools.map(t => [t.function.name, { name: t.function.name, connectionName: 'Latent 长期记忆' }]))
  for (const text of ['你还记得以前说过的事吗', '上次我们聊的那个', '把这件事记下来', '长期记忆里有没有']) {
    const plan = createChatToolMountPlan(tools, { text, routes })
    const names = plan.schemas().map(t => t.function.name)
    assert.ok(names.includes('latent_search'), text + ' -> ' + names.join(','))
  }
})

test('短寒暄不会被误当成查写；正常请求不被拦；写入事实必须非空',async()=>{
  const {latentAppendProblem,isPlainChatAcknowledgment}=await import('../src/latentMcp.mjs')
  for(const t of ['哈哈哈～','是滴。','嗯嗯！','晚安'])assert.ok(isPlainChatAcknowledgment(t),t)
  for(const t of ['哈哈，我上次说什么','最好记住：喜欢白茶','再继续',''])assert.ok(!isPlainChatAcknowledgment(t),t)
  assert.match(latentAppendProblem({text:'事实',facts:[]}),/facts/)
  assert.match(latentAppendProblem({facts:[{text:'写错字段'}]}),/fact/)
  assert.equal(latentAppendProblem({facts:[{fact:'纸风车展签是雾蓝色',tag:'life',kind:'event'}]}),'')
})
