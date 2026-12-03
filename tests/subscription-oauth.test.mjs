// ChatGPT 订阅：从 id_token 里取 chatgpt-account-id，Codex 模型目录需要它。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { decodeJwtPayload, chatGptAccountIdFromToken } from '../src/subscriptionOAuth.mjs'

function jwt(payload) {
  const enc = obj => Buffer.from(JSON.stringify(obj)).toString('base64url')
  return enc({ alg: 'none' }) + '.' + enc(payload) + '.sig'
}

test('从 id_token 的 OpenAI auth 声明里取账号 ID', () => {
  const token = jwt({ 'https://api.openai.com/auth': { chatgpt_account_id: 'acc-123', chatgpt_plan_type: 'plus' } })
  assert.equal(chatGptAccountIdFromToken(token), 'acc-123')
  assert.equal(decodeJwtPayload(token)?.['https://api.openai.com/auth']?.chatgpt_plan_type, 'plus')
})

test('兼容顶层 chatgpt_account_id，坏 token 安静返回空', () => {
  assert.equal(chatGptAccountIdFromToken(jwt({ chatgpt_account_id: 'acc-456' })), 'acc-456')
  assert.equal(chatGptAccountIdFromToken(''), '')
  assert.equal(chatGptAccountIdFromToken('not-a-jwt'), '')
  assert.equal(decodeJwtPayload('a.b'), null)
})

test('续期使用渠道自己的令牌地址、客户端 ID 和编码', async () => {
  const { refreshTokenRequest, oauthProfile } = await import('../src/subscriptionOAuth.mjs')
  for (const id of ['gpt', 'claude', 'grok']) {
    const request = refreshTokenRequest(id, 'token/+ =')
    const params = id === 'claude' ? JSON.parse(request.body) : Object.fromEntries(new URLSearchParams(request.body))
    assert.deepEqual(params, { grant_type: 'refresh_token', client_id: oauthProfile(id).clientId, refresh_token: 'token/+ =' })
    assert.equal(request.url, oauthProfile(id).tokenUrl)
    assert.ok(!request.url.includes('token/+'))
  }
  assert.throws(() => refreshTokenRequest('custom', 'token'), /不支持/)
  assert.throws(() => refreshTokenRequest('gpt', ''), /缺少/)
})

test('仅有公开 Codex PKCE 浏览器授权；Grok 用设备码且不伪造 Claude 或 Google 登录', async () => {
  const { buildLoginConfig, makePkce, parseOAuthCallback } = await import('../src/subscriptionOAuth.mjs')
  const pkce=await makePkce()
  const input=buildLoginConfig('gpt',pkce)
  const url=new URL(input.url)
  assert.equal(url.searchParams.get('redirect_uri'),'http://localhost:1455/auth/callback')
  assert.equal(url.searchParams.get('code_challenge'),pkce.challenge)
  assert.equal(url.searchParams.get('state'),pkce.state)
  assert.equal(input.tokenBody.code_verifier,pkce.verifier)
  for(const id of ['claude','grok','gemini','antigravity'])assert.equal(buildLoginConfig(id,pkce),null)
  const callback='http://localhost:1455/auth/callback?code=test-code-1234'
  assert.ok(parseOAuthCallback(callback+'&state='+pkce.state,pkce.state).ok)
  assert.ok(parseOAuthCallback('test-bare-code-1234',pkce.state).ok)
  for (const bad of [
    callback, callback+'&state=other', callback+'&state='+pkce.state+'&state='+pkce.state,
    callback+'&code=duplicate&state='+pkce.state, callback.replace('localhost','external.invalid')+'&state='+pkce.state,
    callback+'&state='+pkce.state+'#access_token=bad', 'sk-bad-access-token',
  ]) assert.equal(parseOAuthCallback(bad,pkce.state).ok,false,bad)
})

test('授权码换取采用正式 form 编码，禁止跳转和未支持端点且保留身份令牌', async () => {
 const { exchangeOAuthCode } = await import('../src/subscriptionOAuth.mjs')
 const verifier='x'.repeat(43)
 const code='valid-code-fixture'
 let requests=0
 const result=await exchangeOAuthCode({channelId:'gpt',code,codeVerifier:verifier,fetchImpl:async(url, options)=>{
  requests++
  assert.equal(url,'https://auth.openai.com/oauth/token')
  assert.equal(options.redirect,'error')
  assert.equal(options.headers['Content-Type'],'application/x-www-form-urlencoded')
  const form=new URLSearchParams(options.body)
  assert.equal(form.get('code'),code)
  assert.equal(form.get('code_verifier'),verifier)
  assert.equal(form.get('grant_type'),'authorization_code')
  assert.equal(form.get('redirect_uri'),'http://localhost:1455/auth/callback')
  assert.equal(form.has('state'),false)
  return Response.json({access_token:'fixture',refresh_token:'refresh',expires_in:60,id_token:'id'})
 }})
 assert.deepEqual(result,{token:'fixture',refreshToken:'refresh',expiresIn:60,idToken:'id'})
 assert.equal(requests,1)
 await assert.rejects(exchangeOAuthCode({channelId:'claude',code,codeVerifier:verifier,fetchImpl:()=>assert.fail('不得发出不存在的登录')}),/不支持/)
})
