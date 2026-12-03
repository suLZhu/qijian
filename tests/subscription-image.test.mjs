import test from 'node:test'
import assert from 'node:assert/strict'
import {subscriptionOperations} from '../src/subscriptionOperations.mjs'
const op=subscriptionOperations.get('/api/subscription/codex-image')
test('订阅生图固定走 Codex、带账户身份并返回图片',async()=>{let request;const out=await op({token:'secret',accountId:'acc',model:'gpt-image-2',prompt:'小猫'},async(url,init)=>{request={url,init};return Response.json({data:[{b64_json:'aGVsbG8='}]})});assert.equal(out.status,200);assert.equal(request.url,'https://chatgpt.com/backend-api/codex/images/generations');assert.equal(request.init.headers['chatgpt-account-id'],'acc');assert.equal(request.init.redirect,'error');assert.equal(request.init.timeoutMs,300000);assert.deepEqual(JSON.parse(request.init.body),{model:'gpt-image-2',prompt:'小猫'});assert.equal(out.data.data[0].b64_json,'aGVsbG8=')})
test('拒绝非法模型与空描述，不调用网络',async()=>{let calls=0;const fetch=async()=>{calls++};assert.equal((await op({token:'x',model:'bad',prompt:'x'},fetch)).status,400);assert.equal((await op({token:'x',model:'gpt-image-2',prompt:''},fetch)).status,400);assert.equal(calls,0)})
test('接口失败不泄露响应正文或令牌',async()=>{const out=await op({token:'secret',model:'gpt-image-2',prompt:'x'},async()=>new Response('secret',{status:403}));assert.equal(out.status,403);assert.ok(!JSON.stringify(out).includes('secret'))})

test('订阅生图携带比例、画质到固定请求，非白名单参数不发网',async()=>{
  let calls=0
  const request={token:'test',accountId:'test-account',model:'gpt-image-2',prompt:'preview'}
  const fetch=async(url,init)=>{
    calls++
    assert.deepEqual(JSON.parse(init.body),{model:'gpt-image-2',prompt:'preview',size:'864x1536',quality:'high'})
    return Response.json({data:[{b64_json:'aGVsbG8='}]})
  }
  assert.equal((await op({...request,size:'864x1536',quality:'high'},fetch)).status,200)
  assert.equal((await op({...request,size:'90000x90000'},fetch)).status,400)
  assert.equal((await op({...request,quality:'hd'},fetch)).status,400)
  assert.equal(calls,1)
})
