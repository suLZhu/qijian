import test from 'node:test'
import assert from 'node:assert/strict'
import { nativeOAuthAvailable, startOAuthLogin, resumeOAuthLogin, waitForOAuthLogin, reopenOAuthLogin, submitOAuthCallback, completeOAuthLogin, cancelOAuthLogin, openDeviceAuthorization } from '../src/nativeOAuth.mjs'
import { buildLoginConfig, makePkce } from '../src/subscriptionOAuth.mjs'

async function config(){return {...buildLoginConfig('gpt',await makePkce()),targetAccountId:'a-target'}}
const snapshot=(cfg,status='pending')=>({channelId:cfg.channelId,state:cfg.state,url:cfg.url,targetAccountId:cfg.targetAccountId,expiresAt:Date.now()+5*60*1000,status,callbackAvailable:false})
test.afterEach(()=>{delete globalThis.AiHomeOAuth;delete globalThis.open})

test('Android 桥能在 JS 停止等待后重接；只在保存确认后销毁原生结果', async () => {
  const cfg=await config()
  const abort=new AbortController()
  let record, result, reopened, submitted, ack
  globalThis.AiHomeOAuth={
    systemOAuthAvailable:()=>true,
    login(raw){const provided=JSON.parse(raw);assert.equal(provided.tokenBody.code_verifier,cfg.tokenBody.code_verifier);record=snapshot(provided);return ''},
    pending:()=>record?JSON.stringify(record):'',
    result:state=>record?.state===state?JSON.stringify(result):'',
    reopen(state){reopened=state},
    submit(state,raw){submitted=[state,raw]},
    complete(state){ack=state;record=null},
  }
  assert.equal(nativeOAuthAvailable(),true)
  const first=startOAuthLogin(cfg,abort.signal)
  abort.abort()
  await assert.rejects(first,{name:'AbortError'})
  const metadata=resumeOAuthLogin()
  assert.equal(metadata.state,cfg.state)
  assert.equal(metadata.targetAccountId,'a-target')
  assert.equal(metadata.verifier,undefined)
  reopenOAuthLogin(cfg.state)
  assert.equal(reopened,cfg.state)
  const raw='http://localhost:1455/auth/callback?code=fixtureCode1234&state='+cfg.state
  submitOAuthCallback(cfg.state,' '+raw+' ')
  assert.deepEqual(submitted,[cfg.state,raw])
  record.status='success'
  result={ok:true,token:'test-token',refreshToken:'test-refresh',expiresIn:3600,idToken:'test-identity'}
  const tokens=await waitForOAuthLogin(cfg.state)
  assert.deepEqual(tokens,{token:'test-token',refreshToken:'test-refresh',expiresIn:3600,idToken:'test-identity'})
  assert.equal(resumeOAuthLogin().status,'success','读取不应清掉未落盘的成功令牌')
  completeOAuthLogin(cfg.state)
  assert.equal(ack,cfg.state)
  assert.equal(resumeOAuthLogin(),null)
})

test('结果不能跨尝试；取消、手动输入校验、授权失败均明确返回',async()=>{
  const cfg=await config()
  let record=snapshot(cfg,'error'),cancelled
  globalThis.AiHomeOAuth={
    systemOAuthAvailable:()=>true,login(){return '已有尝试'},
    pending:()=>JSON.stringify(record),
    result:()=>JSON.stringify({ok:false,error:'官方授权被拒绝'}),
    submit:()=> 'state 校验失败',
    cancel(state){cancelled=state;record=null},
  }
  await assert.rejects(startOAuthLogin(cfg),/已有尝试/)
  await assert.rejects(waitForOAuthLogin('wrong'),/已取消或过期/)
  await assert.rejects(waitForOAuthLogin(cfg.state),/官方授权被拒绝/)
  assert.throws(()=>submitOAuthCallback(cfg.state,' '),/粘贴/)
  assert.throws(()=>submitOAuthCallback(cfg.state,'fake callback'),/state 校验失败/)
  cancelOAuthLogin(cfg.state)
  assert.equal(cancelled,cfg.state)
  await assert.rejects(waitForOAuthLogin(cfg.state),/已取消或过期/)
})

test('网页和旧 APK 不会打开原生回调流程',async()=>{
  const cfg=await config()
  globalThis.open=()=>assert.fail('无本地监听时不应该擅自打开 localhost 回调流程')
  await assert.rejects(startOAuthLogin(cfg),/最新版 Android App/)
  globalThis.AiHomeOAuth={proxyLoginAvailable:()=>true,login(){assert.fail('不能使用旧内嵌 WebView')}}
  assert.equal(nativeOAuthAvailable(),false)
  await assert.rejects(startOAuthLogin(cfg),/系统浏览器/)
  await assert.rejects(startOAuthLogin(null),/登录地址为空/)
})

test('Grok 设备码只打开 xAI 官方站点，启动浏览器后立即继续轮询',async()=>{
  let opened
  globalThis.AiHomeOAuth={systemOAuthAvailable:()=>true,login(){},openDevice(url){opened=url}}
  await openDeviceAuthorization('https://auth.x.ai/device?user_code=TEST','TEST')
  assert.equal(opened,'https://auth.x.ai/device?user_code=TEST')
  for(const bad of ['file:///etc','https://auth.x.ai.attacker.invalid/', 'https://auth.x.ai@evil.invalid','https://grok.com:1234']) {
    await assert.rejects(openDeviceAuthorization(bad,'TEST'),/验证地址无效/)
  }
  delete globalThis.AiHomeOAuth
  globalThis.open=(url,target,features)=>{opened=[url,target,features]}
  await openDeviceAuthorization('https://grok.com/device','TEST')
  assert.deepEqual(opened,['https://grok.com/device','_blank','noopener,noreferrer'])
})
