import test from 'node:test'
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import { friendlyHttpError, routeInfoFromError, upstreamHint, httpProblem, upstreamErrorBody, readHttpErrorDetail } from '../src/chatHttpError.mjs'

test('404 JSON 不把原始报文糊到界面', () => {
  const raw = JSON.stringify({ error: { code: 'model_not_found', message: "The model 'gpt-5-display-name' does not exist", type: 'invalid_request_error' } })
  const msg = friendlyHttpError(404, raw)
  assert.match(msg, /404/)
  assert.doesNotMatch(msg, /invalid_request_error|"error"|\{|\}/)
  assert.match(msg, /does not exist/)
})

test('畸形 JSON / HTML 错误页只给友好兜底', () => {
  assert.equal(upstreamHint('{"error": {"message": "oops"'), '')
  assert.doesNotMatch(friendlyHttpError(502, '<html><body>502 Bad Gateway</body></html>'), /<html>/)
  assert.equal(upstreamHint(''), '')
})

test('常见状态码给出可操作提示', () => {
  assert.match(friendlyHttpError(401, ''), /API Key/)
  assert.match(friendlyHttpError(403, ''), /API Key|订阅/)
  assert.match(friendlyHttpError(429, ''), /频繁|稍后|线路/)
  assert.match(friendlyHttpError(500, ''), /暂时不可用/)
  assert.match(friendlyHttpError(400, ''), /模型 ID/)
  assert.match(friendlyHttpError(504, ''), /超时/)
})

test('上游提示长度受限，线路信息也不含原始 JSON', () => {
  const raw = JSON.stringify({ error: { message: 'x'.repeat(500) } })
  assert.ok(friendlyHttpError(404, raw).length < 200)
  assert.doesNotMatch(routeInfoFromError(404, raw), /"error"/)
  assert.match(routeInfoFromError(404, raw), /^HTTP 404/)
})

test('纯文本错误会保留成一条短提示', () => {
  assert.match(friendlyHttpError(404, 'Not Found'), /Not Found/)
})

test('App.tsx 不再把上游原始报文拼进聊天错误', () => {
  const app = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8')
  assert.doesNotMatch(app, /接口返回 HTTP '\+response\.status/)
  assert.match(app, /friendlyHttpError\(response\.status,detail\)/)
  assert.match(app, /console\.warn\('\[chat\] upstream HTTP error'/)
})

test('区分 401、402、403；不用 402 武断断定欠费',()=>{
  assert.match(friendlyHttpError(401),/鉴权失败.*API Key/)
  assert.match(friendlyHttpError(402),/余额.*实际原因/)
  assert.match(friendlyHttpError(403),/访问被拒绝.*权限/)
  assert.match(friendlyHttpError(413),/减少附件/)
  assert.match(friendlyHttpError(529),/过载/)
  assert.match(friendlyHttpError(599),/HTTP 599.*暂时不可用/)
})

test('403 有明确预扣额度提示时，不冒充鉴权失败',()=>{
  const detail={error:{message:'Not enough quota to pre-consume for this request'}}
  assert.equal(httpProblem(403,detail).kind,'quota')
  assert.match(friendlyHttpError(403,upstreamErrorBody(403,detail)),/HTTP 403.*余额/)
  assert.equal(httpProblem(403,{error:{message:'Permission denied'}}).kind,'http')
})

test('429 区分配额与频控；后端包装后原因仍然正确',()=>{
  const quota={error:{code:'insufficient_quota',message:'Please check account'}}
  const throttle={error:{code:'rate_limit_exceeded',message:'Retry in a minute'}}
  assert.equal(httpProblem(429,quota).kind,'quota')
  assert.equal(httpProblem(429,throttle).kind,'rate-limit')
  assert.match(friendlyHttpError(429,upstreamErrorBody(429,quota)),/消费上限.*重试通常无效/)
  assert.match(friendlyHttpError(429,throttle),/稍后再试/)
  assert.equal(httpProblem(429,{error:{status:'RESOURCE_EXHAUSTED'}}).kind,'rate-limit','Google 通用资源用尽不能直接当成余额耗尽')
})

test('错误响应脱敏，保留旧 error 字符串与流式选项兼容信号',()=>{
  const raw={error:{param:'stream_options',message:'Rejected key opaque-demo and sk-demo-secret, Bearer another-secret; see https://example.test/path?token=xxx'}}
  const safe=upstreamErrorBody(400,raw,{secrets:['opaque-demo']})
  assert.match(safe.error,/HTTP 400/)
  assert.equal(safe.rejectedStreamOption,true)
  assert.doesNotMatch(JSON.stringify(safe),/opaque-demo|sk-demo-secret|another-secret|token=xxx/)
})

test('HTTP 报错读取有大小上限，正常错误仍可读',async()=>{
  assert.equal(await readHttpErrorDetail(new Response('bad key',{status:401})),'bad key')
  assert.equal(await readHttpErrorDetail(new Response('x'.repeat(60000),{status:502})),'')
  assert.equal(await readHttpErrorDetail(new Response(null,{status:502})),'')
})
