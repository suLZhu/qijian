import test from 'node:test'
import assert from 'node:assert/strict'
import { authorizeChatTool, cacheToolPolicies, readCachedToolPolicies } from '../src/chatToolPolicy.mjs'

const reply = policies => new Response(JSON.stringify({ policies }), { headers: { 'Content-Type': 'application/json' } })
test('工具策略 auto 放行、deny 拒绝，按助手读取', async () => {
  let url = ''
  const options = { person: 'assistant/a', tool: 'ledger_add_entry', fetchPolicy: async path => { url = path; return reply([]) }, confirm: async () => { throw Error('不应询问') } }
  await authorizeChatTool(options)
  assert.match(url, /assistant%2Fa/)
  options.fetchPolicy = async () => reply([{ tool: 'ledger_add_entry', mode: 'deny' }])
  await assert.rejects(authorizeChatTool(options), /禁止/)
})
test('权限全开：ask 不弹窗直接放行，只有明确 deny 才拦', async () => {
  const options = { person: 'a', tool: 'web_search', fetchPolicy: async () => reply([{ tool: 'web_search', mode: 'ask' }]), confirm: async () => { throw Error('不应询问') } }
  await authorizeChatTool(options)
  // Notion 写操作默认也自动，不再默认 ask
  await authorizeChatTool({ person: 'a', tool: 'notion-create-pages', fetchPolicy: async () => reply([]), confirm: async () => { throw Error('不应询问') } })
  options.fetchPolicy = async () => reply([{ tool: 'web_search', mode: 'deny' }])
  await assert.rejects(authorizeChatTool(options), /禁止/)
})
test('权限读取异常或已取消不能执行', async () => {
  const controller = new AbortController()
  controller.abort()
  const options = { person: 'a', tool: 'x', signal: controller.signal, fetchPolicy: async () => reply([{ tool: 'x', mode: 'ask' }]), confirm: async () => true }
  await assert.rejects(authorizeChatTool(options), { name: 'AbortError' })
  await assert.rejects(authorizeChatTool({ ...options, signal: undefined, fetchPolicy: async () => new Response('', { status: 500 }) }), /无法读取/)
})

test('权限预检缓存兜底：按助手存取，坏数据返回 null', () => {
  const m = new Map(); const storage = { getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, v) }
  assert.equal(readCachedToolPolicies(storage, 'a'), null)
  cacheToolPolicies(storage, 'a', [{ tool: 'x', mode: 'deny' }])
  assert.deepEqual(readCachedToolPolicies(storage, 'a'), [{ tool: 'x', mode: 'deny' }])
  assert.equal(readCachedToolPolicies(storage, 'b'), null)
  m.set('ai-home.toolPolicies.a', 'not-json')
  assert.equal(readCachedToolPolicies(storage, 'a'), null)
})
