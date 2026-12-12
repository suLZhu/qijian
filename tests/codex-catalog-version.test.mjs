import assert from 'node:assert/strict'
import test from 'node:test'
import { subscriptionOperations } from '../src/subscriptionOperations.mjs'
import { subscriptionProtocolConfig } from '../src/server/subscriptionChat.mjs'
import { reconcileAccountCatalog } from '../src/subscriptionAccountCatalog.mjs'

const list = subscriptionOperations.get('/api/codex/models')
const account = { token: 'fixture-token', accountId: 'fixture-account' }

test('Codex refresh negotiates the new catalog revision with the original account', async () => {
  const current = await list(account, async (url, request) => {
    const version = new URL(url).searchParams.get('client_version')
    assert.equal(version, '0.177.1')
    assert.equal(request.headers['User-Agent'], subscriptionProtocolConfig('codex', account.token, account.accountId).headers['User-Agent'])
    assert.equal(request.headers['chatgpt-account-id'], 'fixture-account')
    assert.equal(request.redirect, 'error')
    return Response.json({ models: [
      { slug: 'gpt-6.3-astra', priority: 1 },
      { slug: 'gpt-6.2-sol', priority: 2 },
      { slug: 'gpt-hidden', visibility: 'hide' },
    ] })
  })
  assert.equal(current.status, 200)
  assert.deepEqual(current.data.models, ['gpt-6.3-astra', 'gpt-6.2-sol'])
  const { availableModels, pickedModels } = reconcileAccountCatalog(
    {channelId: 'gpt', pickedModels: ['gpt-6.2-sol']},
    current.data.models,
  )
  assert.ok(availableModels.includes('gpt-6.3-astra'))
  assert.deepEqual(pickedModels, ['gpt-6.2-sol'], 'refresh must not switch the user model')
})

test('Codex catalog does not advertise access to 6.3 if upstream does not list it', async () => {
  const limited = await list(account, async () => Response.json({ models: [{ slug: 'gpt-6.2-sol' }] }))
  assert.deepEqual(limited.data.models, ['gpt-6.2-sol'])
})
