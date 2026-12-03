import test from 'node:test'
import assert from 'node:assert/strict'
import {subscriptionOperations} from '../src/subscriptionOperations.mjs'
const check=subscriptionOperations.get('/api/subscription/proxy-check')
test('订阅代理检查沿原代理请求固定站点，不发送 Token；401 也证明有上游响应',async()=>{
  let called=0
  const out=await check({channelId:'gpt',token:'must-not-send',url:'https://evil.example'},async(url,init)=>{
    called++
    assert.equal(url,'https://chatgpt.com/backend-api/wham/usage')
    assert.equal(init.method,'HEAD')
    assert.equal(init.redirect,'error')
    assert.equal(init.headers,undefined)
    assert.ok(init.signal)
    return new Response(null,{status:401})
  })
  assert.equal(called,1)
  assert.deepEqual(out,{status:200,data:{reachable:true,status:401}})
})
test('订阅代理检查不回显地址或凭据，并校验未知渠道及 407',async()=>{
  const invalid=await check({channelId:'constructor'},()=>{throw Error('should not call')})
  assert.equal(invalid.status,400)
  const auth=await check({channelId:'claude'},async()=>new Response(null,{status:407}))
  assert.match(auth.data.error,/代理要求认证/)
  const unavailable=await check({channelId:'grok'},async()=>{throw Error('Android 未为此订阅接口配置 HTTP 代理; secret:tok')})
  assert.match(unavailable.data.error,/没有配置订阅代理/)
  assert.doesNotMatch(unavailable.data.error,/secret/)
})
