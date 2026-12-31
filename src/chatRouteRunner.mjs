// 线路模式下的真实请求执行器。server.mjs（Node http）与 localBackend.mjs（浏览器降级）
// 各自只负责把上游 Response 转成本方响应，选路 / 换 Key / fallback 全部共用这里。
//
// 聚合线路每个节点只发一次；非聚合线路保留多 Key 行为。
// 只对可归因于线路的故障换线，避免把同一个无效请求传给多个站点。
// 一旦某个上游返回 ok，立即把 Response 交回调用方并停止尝试——调用方随即开始流式透传，
// 正文已经写出后不会再回头换线路，避免聊天窗口出现两遍答案。

import { subscriptionChatResponse } from './subscriptionChatResponse.mjs'
import { providerChatResponse } from './providerProtocols.mjs'
import { isSubscriptionProtocol } from './server/subscriptionChat.mjs'
import { chatRequestUrl, isRetryableKeyStatus } from './vendors.mjs'
import { injectTimeContext } from './timeContext.mjs'
import {
  shouldFallbackRoute, classifyRouteFailure, isRetryableRouteError,
  createRouteReport, recordRouteAttempt, finishRouteReport, summarizeRouteReport, classifyAggregateFailure,
} from './routeFallback.mjs'
import { MAX_ROUTE_ATTEMPTS } from './modelRoutes.mjs'
import { upstreamErrorBody,readHttpErrorDetail } from './chatHttpError.mjs'
import { linkAbortSignals } from './requestAbort.mjs'
import { readStreamChunkWithIdleTimeout, BACKGROUND_STREAM_IDLE_MS } from './backgroundOutput.mjs'
import { applySpecExtras, normalizeSpecExtras } from './modelSpecs.mjs'

const str = (v) => String(v ?? '').trim()

export function normalizeChatRoutes(raw) {
  return (Array.isArray(raw) ? raw : [])
    .filter((r) => r && typeof r === 'object')
    .map((r) => ({
      routeId: str(r.routeId).slice(0,150) || 'route',
      aggregate: r.aggregate===true,
      cooldownUntil: Math.max(0,Math.min(Date.now()+1800000,Number(r.cooldownUntil)||0)),
      source: r.source === 'subscription' ? 'subscription' : 'api',
      protocol: str(r.subscriptionProtocol), providerProtocol: str(r.providerProtocol), accountId: str(r.subscriptionAccountId),
      label: str(r.label) || str(r.routeId) || '线路',
      endpoint: str(r.endpoint),
      chatUrl: str(r.chatUrl),
      apiPath: str(r.apiPath),
      model: str(r.model),
      apiKeys: (Array.isArray(r.apiKeys) ? r.apiKeys : []).map(str).filter(Boolean).slice(0, 6),
      specExtras: normalizeSpecExtras(r.specExtras),
    }))
    .filter((r) => (r.endpoint || r.chatUrl) && r.apiKeys.length)
    .slice(0, Array.isArray(raw)&&raw.some(row=>row?.aggregate===true)?8:MAX_ROUTE_ATTEMPTS)
}

// 与旧 /api/chat 完全相同的地址推导；线路额外允许 apiPath / 完整 chatUrl 覆盖。
export function routeChatTarget(r) {
  const raw = str(r.endpoint).replace(/\/+$/, '')
  if (/^https?:\/\//i.test(str(r.chatUrl))) return str(r.chatUrl)
  if (str(r.apiPath)) return chatRequestUrl({ endpoint: raw, apiPath: str(r.apiPath) })
  if (!raw) return ''
  return /\/chat\/completions$/.test(raw) ? raw : raw.endsWith('/v1') ? raw + '/chat/completions' : raw + '/v1/chat/completions'
}

// 返回值：{ ok, upstream, routeId, routeLabel, report, error, status }
export async function runRouteChat({
  routes = [], body = {}, timeZone = '', timeEnabled = true, signal = null,
  fetchImpl = fetch, subscriptionFetchImpl, maxAttempts = MAX_ROUTE_ATTEMPTS, now = new Date(), aggregateTimeoutMs,
  aggregateNonStreamTimeoutMs,
} = {}) {
  const list = normalizeChatRoutes(routes)
  if(list.some(row=>row.aggregate))return runAggregateChat({list,body,timeZone,timeEnabled,signal,fetchImpl,subscriptionFetchImpl,now,timeoutMs:aggregateTimeoutMs,nonStreamTimeoutMs:aggregateNonStreamTimeoutMs})
  if (!list.length) return { ok: false, error: '没有可用线路：请检查线路地址与 API Key', report: createRouteReport(), status: 400 }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { ok: false, error: '缺少请求体', report: createRouteReport(), status: 400 }

  const chatBody = { ...body, messages: timeEnabled === false ? body.messages : injectTimeContext(body.messages, now, timeZone) }
  let report = createRouteReport(str(body.model))
  const limit = Math.max(1, Math.min(MAX_ROUTE_ATTEMPTS, Math.floor(Number(maxAttempts) || MAX_ROUTE_ATTEMPTS)))

  for (let ri = 0; ri < list.length && ri < limit; ri++) {
    const r = list[ri]
    const subscribed = r.source === 'subscription'
    if (subscribed && (!isSubscriptionProtocol(r.protocol) || !subscriptionFetchImpl)) {
      const error = '订阅线路缺少可用的授权账号或代理协议，请重新选择账号'
      report = finishRouteReport(report, { failureReason: error })
      return { ok: false, error, report, routeId: r.routeId, routeLabel: r.label, status: 400 }
    }
    const target = routeChatTarget(r)
    if (!subscribed && (!target || !/^https?:\/\//i.test(target))) {
      report = recordRouteAttempt(report, { routeId: r.routeId, label: r.label, status: 0, responseText: '线路地址无效' })
      continue
    }
    const payload = { ...chatBody, ...(r.model ? { model: r.model } : {}) }
    const specPayload = (!subscribed && !r.providerProtocol) ? applySpecExtras(payload, r.specExtras, 'openai') : payload
    const keys = r.apiKeys
    let networkFailure = null

    for (let ki = 0; ki < keys.length; ki++) {
      const attemptStartedAt = Date.now()
      let upstream
      try {
        upstream = subscribed
          ? await subscriptionChatResponse({
              subscriptionProtocol: r.protocol, subscriptionAccountId: r.accountId, apiKey: keys[ki], body: payload, specExtras: r.specExtras,
            }, { signal, propagateNetworkFailure: true }, subscriptionFetchImpl)
          : r.providerProtocol ? await providerChatResponse({protocol:r.providerProtocol,endpoint:r.endpoint||r.chatUrl,apiKey:keys[ki],body:payload,specExtras:r.specExtras},{signal,propagateNetworkFailure:true},fetchImpl) : await fetchImpl(target, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + keys[ki], ...(r.specExtras?.headers || {}) },
          body: JSON.stringify(specPayload),
          redirect: 'error',
          ...(signal ? { signal } : {}),
        })
      } catch (error) {
        const aborted = !!(signal && signal.aborted) || (error && (error.name === 'AbortError'))
        if (aborted) {
          report = finishRouteReport(report, { failureReason: '请求已被取消' })
          return { ok: false, error: '请求已被取消', report, routeId: r.routeId, routeLabel: r.label, status: 499 }
        }
        if (subscribed) {
          const reason = error.message || '订阅代理连接失败'
          report = recordRouteAttempt(report, { routeId: r.routeId, label: r.label, error, latencyMs: Date.now() - attemptStartedAt })
          return { ok: false, error: reason, report: finishRouteReport(report, { failureReason: reason }), status: 502 }
        }
        networkFailure = error
        report = recordRouteAttempt(report, { routeId: r.routeId, label: r.label, error, aborted: false, latencyMs: Date.now() - attemptStartedAt })
        // 同一条线路还有别的 Key：先换 Key，不急着换线路。
        if (ki + 1 < keys.length) continue
        break
      }

      if (upstream.ok) {
        report = recordRouteAttempt(report, { routeId: r.routeId, label: r.label, status: upstream.status, ok: true, latencyMs: Date.now() - attemptStartedAt })
        report = finishRouteReport(report, { usedRouteId: r.routeId, usedRouteLabel: r.label })
        // 成功即锁定线路：调用方接下来会流式透传，此后不再尝试任何线路。
        return { ok: true, upstream, routeId: r.routeId, routeLabel: r.label, report }
      }

      const text = await readHttpErrorDetail(upstream)
      const aborted = !!(signal && signal.aborted)
      const safeError=upstreamErrorBody(upstream.status,text,{secrets:keys})
      report = recordRouteAttempt(report, {
        routeId: r.routeId, label: r.label, status: upstream.status,
        aborted, responseText: JSON.stringify(safeError), latencyMs: Date.now() - attemptStartedAt,
      })
      if (ki + 1 < keys.length && isRetryableKeyStatus(upstream.status)) continue
      // 配置/鉴权错误直接结束，不对整条线路再换线重试。
      if (!shouldFallbackRoute({
        status: upstream.status, aborted, responseText: text,
        attempt: ri + 1, maxAttempts: limit, remainingRoutes: list.length - ri - 1,
      })) {
        // 可重试的故障只是「没有下一条线路 / 次数用尽」→ 交给最后的汇总，
        // 带上全部线路的失败原因；鉴权或配置错误则立即按上游状态返回，不做无谓尝试。
        if (classifyRouteFailure({ status: upstream.status, aborted, responseText: text }).retryable) break
        const reason = safeError.error
        report = finishRouteReport(report, { failureReason: reason })
        return { ok: false, error: reason, report, routeId: r.routeId, routeLabel: r.label, status: upstream.status, responseText: JSON.stringify(safeError) }
      }
      break
    }

    if (networkFailure) {
      const aborted = !!(signal && signal.aborted)
      if (!shouldFallbackRoute({
        error: networkFailure, aborted,
        attempt: ri + 1, maxAttempts: limit, remainingRoutes: list.length - ri - 1,
      })) {
        if (isRetryableRouteError(networkFailure, aborted)) break
        const detail = String((networkFailure.cause && networkFailure.cause.code) || networkFailure.message || '请求失败')
        const reason = '无法连接该接口：' + detail
        report = finishRouteReport(report, { failureReason: reason })
        return { ok: false, error: reason, report, routeId: r.routeId, routeLabel: r.label, status: 502 }
      }
    }
  }

  const reason = '所有线路均未能完成请求 · ' + summarizeRouteReport(report)
  report = finishRouteReport(report, { failureReason: reason })
  return { ok: false, error: reason, report, status: 502 }
}

async function readAggregateResponse(response,wantsStream,hooks={}){
  const stream=response?.body
  if(!stream)return {response}
  const type=response.headers.get('content-type')||''
  const sse=wantsStream&&(!type||/text\/(event-stream|plain)/i.test(type))
  const jsonType=!wantsStream||/json/i.test(response.headers.get('content-type')||'')
  if(response.ok&&!sse&&!jsonType)return {response}
  const reader=stream.getReader(),decoder=new TextDecoder()
  // 外层计时 abort 时取消窥探读取，不让 peek 在后台挂到流空闲
  // 超时（90 秒）才收尾。
  if(hooks.signal){
    const cancelPeek=()=>{void reader.cancel().catch(()=>{})}
    if(hooks.signal.aborted)cancelPeek()
    else hooks.signal.addEventListener('abort',cancelPeek,{once:true})
  }
  const pending=[]
  let text='',bytes=0,done=false
  const decodeError=value=>{
    if(!value||Array.isArray(value)||typeof value!=='object')return null
    const explicitCode=Number(value.status||value.code)
    const error=value.error||(value.success===false||(!value.choices&&explicitCode>=400&&value.message)?value:null)
    if(!error)return null
    const text=typeof error==='string'?error:[error.message,error.code,error.status,error.type].filter(v=>typeof v==='string').join(' ')
    return {text,status:Number(error.status||error.code)||200}
  }
  let envelope=null
  // 思考帧不锁死这家（复扫 P1-6）：只收到思考就判成功的话，后面
  // 卡住只能把流空闲错误抛给聊天、换不了下一家也不记冷却。
  // 现在思考帧只重置空闲计时（onThinking），继续窥探到正文/
  // 工具/finish 才锁定；思考后一直没动静由外层计时判
  // thinking-timeout 换下一家。窥探上限放宽到 1MB 容长思考。
  let scanned=0
  try{
    while(bytes<(sse?1048576:8192)){
      const item=await readStreamChunkWithIdleTimeout(reader,BACKGROUND_STREAM_IDLE_MS);done=item.done
      if(done)break
      pending.push(item.value);bytes+=item.value.byteLength
      text+=decoder.decode(item.value,{stream:true})
      if(response.ok&&sse){
        let locked=false
        const lines=text.slice(scanned).split(/\r?\n/)
        scanned=text.length-(lines[lines.length-1]?.length||0)
        for(const line of lines.slice(0,-1)){
          const data=/^data:\s*(.+)$/.exec(line)?.[1]
          if(!data)continue
          if(data==='[DONE]'){locked=true;break}
          try{
            const value=JSON.parse(data)
            envelope=decodeError(value)
            const thinking=Array.isArray(value?.choices)&&value.choices.some(choice=>choice?.delta?.reasoning_content||choice?.delta?.reasoning)
            if(thinking)hooks.onThinking?.()
            const firstOutput=Array.isArray(value?.choices)&&value.choices.some(choice=>choice?.finish_reason||choice?.text||
              choice?.delta?.content||choice?.delta?.tool_calls?.length)
            if(envelope||firstOutput){locked=true;break}
          }catch{/* A partial frame is either completed next or transparently replayed. */}
        }
        if(locked)break
      }
    }
    if(!response.ok||envelope){
      if(!done)void reader.cancel().catch(()=>{})
      return {status:envelope?.status||response.status,text:envelope?.text??text}
    }
    if(response.ok&&done&&!sse){
      try{envelope=decodeError(JSON.parse(text+decoder.decode()))}catch{}
      if(envelope)return {status:envelope.status,text:envelope.text}
    }
    // Replay everything peeked at, then transfer the same stream. Never try
    // another node after yielding the first actual model content.
    const replay=new ReadableStream({
      async pull(controller){
        if(pending.length){controller.enqueue(pending.shift());return}
        if(done){controller.close();return}
        const item=await readStreamChunkWithIdleTimeout(reader,BACKGROUND_STREAM_IDLE_MS)
        if(item.done){done=true;controller.close()}else controller.enqueue(item.value)
      },
      cancel(reason){return reader.cancel(reason)},
    })
    return {response:new Response(replay,{status:response.status,statusText:response.statusText,headers:response.headers})}
  }catch(error){void reader.cancel().catch(()=>{});throw error}
}
function aggregateAttempt(report,r,failure,status=0,ok=false,latencyMs=0){
  return {...report,attempts:[...report.attempts,{
    routeId:r.routeId,label:r.label,status,ok,
    kind:ok?'ok':failure.kind,retryable:ok?false:failure.retryable,reason:ok?'成功':failure.reason,
    latencyMs:Math.max(0,Math.round(Number(latencyMs)||0)),
  }]}
}
async function runAggregateChat({list,body,timeZone,timeEnabled,signal,fetchImpl,subscriptionFetchImpl,now,timeoutMs,nonStreamTimeoutMs}){
  let report=createRouteReport(str(body?.model))
  const finish=(error,status)=>({ok:false,error,status,report:finishRouteReport(report,{failureReason:error})})
  if(!body||typeof body!=='object'||Array.isArray(body))return finish('缺少请求体',400)
  const chatBody={...body,messages:timeEnabled===false?body.messages:injectTimeContext(body.messages,now,timeZone)}
  // 首字预算（拍板7 + 复扫 P1-6）：流式默认 90 秒等首帧；思考帧
  // 重置空闲计时，思考后卡住判 thinking-timeout 换下一家并记
  // 冷却。非流式没有首帧信号、慢生成是常态，预算放宽到 5 分钟，
  // 不把正在生成的请求误判超时再去下一家重烧一遍。
  const firstFrameMs=Math.max(1,Math.min(300000,Number(timeoutMs)||90000))
  // 显式传了 aggregateTimeoutMs 就两边都认它；生产默认时非流式
  // 放宽到 5 分钟（或 aggregateNonStreamTimeoutMs 指定）。
  const waitMs=body.stream===true?firstFrameMs
    :Math.max(1,Math.min(600000,Number(nonStreamTimeoutMs)||(timeoutMs?firstFrameMs:300000)))
  for(const r of list){
    if(signal?.aborted)return finish('请求已被取消',499)
    if(r.cooldownUntil>Date.now()){
      report=aggregateAttempt(report,r,{kind:'cooldown',retryable:false,reason:'冷却中，剩余 '+Math.ceil((r.cooldownUntil-Date.now())/1000)+' 秒'})
      continue
    }
    const subscribed=r.source==='subscription'
    const target=routeChatTarget(r)
    if(subscribed&&(!isSubscriptionProtocol(r.protocol)||!subscriptionFetchImpl)||!subscribed&&!/^https?:\/\//i.test(target)){
      report=aggregateAttempt(report,r,{kind:'unavailable',retryable:false,reason:'线路配置或授权不可用'})
      continue
    }
    const attemptStartedAt=Date.now()
    const payload={...chatBody,model:r.model||body.model}
    const specPayload=(!subscribed&&!r.providerProtocol)?applySpecExtras(payload,r.specExtras,'openai'):payload
    let status=0,failure=null
    // 同一家多把 Key 先换 Key（并12 + 复扫 P1-6）：只限额度/鉴权/
    // 限流这类快速失败（401/402/403/429 或额度信封）才换下一把；
    // 没动静超时、网络、上游 5xx 直接换下一家，不逐把 Key 等满
    // 90 秒。备用→主号顺序不变。
    for(let ki=0;ki<r.apiKeys.length;ki++){
      const key=r.apiKeys[ki],controller=new AbortController()
      const linked=signal?linkAbortSignals([signal,controller.signal]):null
      const requestSignal=linked?.signal||controller.signal
      let sawThinking=false,timer=null
      const armTimer=()=>{clearTimeout(timer);timer=setTimeout(()=>controller.abort(new DOMException(sawThinking?'模型思考中等待超时':'等待上游首字超时','TimeoutError')),waitMs)}
      armTimer()
      let stop,keepLinked=false
      try{
        const cancelled=new Promise((_,reject)=>{
          stop=()=>reject(requestSignal.reason)
          requestSignal.addEventListener('abort',stop,{once:true})
          if(requestSignal.aborted)stop()
        })
        const send=async()=>{
          const upstream=subscribed
            ?await subscriptionChatResponse({subscriptionProtocol:r.protocol,subscriptionAccountId:r.accountId,apiKey:key,body:payload,specExtras:r.specExtras},{signal:requestSignal,propagateNetworkFailure:true},subscriptionFetchImpl)
            :r.providerProtocol?await providerChatResponse({protocol:r.providerProtocol,endpoint:r.endpoint||r.chatUrl,apiKey:key,body:payload,specExtras:r.specExtras},{signal:requestSignal,propagateNetworkFailure:true},fetchImpl)
            :await fetchImpl(target,{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+key,...(r.specExtras?.headers||{})},body:JSON.stringify(specPayload),redirect:'error',signal:requestSignal})
          return readAggregateResponse(upstream,payload.stream===true,{signal:requestSignal,onThinking:()=>{sawThinking=true;armTimer()}})
        }
        const result=await Promise.race([cancelled,send()])
        if(signal?.aborted)return finish('请求已被取消',499)
        if(result.response?.ok){
          keepLinked=true
          report=aggregateAttempt(report,r,null,result.response.status,true,Date.now()-attemptStartedAt)
          report=finishRouteReport(report,{usedRouteId:r.routeId,usedRouteLabel:r.label})
          return {ok:true,upstream:result.response,routeId:r.routeId,routeLabel:r.label,report}
        }
        status=result.status||0
        failure=classifyAggregateFailure({status,responseText:result.text})
      }catch(error){
        if(signal?.aborted)return finish('请求已被取消',499)
        const timedOut=controller.signal.aborted&&controller.signal.reason?.name==='TimeoutError'
        failure=timedOut&&sawThinking
          ?{kind:'thinking-timeout',retryable:true,reason:'模型思考后卡住没动静，已换下一家'}
          :classifyAggregateFailure({error:controller.signal.aborted?controller.signal.reason:error})
        if(timedOut&&!sawThinking)failure={...failure,reason:body.stream===true?'等待上游首字超时':'等待上游响应超时'}
        status=0
      }finally{
        clearTimeout(timer)
        if(stop)requestSignal.removeEventListener('abort',stop)
        if(!keepLinked)linked?.dispose()
      }
      const keyRetryable=failure.retryable&&(failure.kind==='quota'||[401,402,403,429].includes(status))
      if(ki+1<r.apiKeys.length&&keyRetryable)continue
      break
    }
    report=aggregateAttempt(report,r,failure,status,false,Date.now()-attemptStartedAt)
    if(!failure.retryable)return finish('聚合线路请求未完成 · '+summarizeRouteReport(report),status>=400?status:502)
  }
  return finish('聚合线路暂无可用节点 · '+summarizeRouteReport(report),503)
}
