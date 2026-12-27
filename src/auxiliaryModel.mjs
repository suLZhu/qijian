import {observeChatStreamUsage} from './chatStream.mjs'
import {routeInfoFromError,readHttpErrorDetail} from './chatHttpError.mjs'
// 为非流式辅助模型请求记录真实回包用量；诊断只保留角色与参数，不保存对话或记忆正文。
import { summarizeRouteReport } from './routeFallback.mjs'
import { recordMediaUsage, readMediaUsage } from './usageLedger.mjs'
import { noteBackgroundBudget } from './backgroundBudget.mjs'
import { appendDiagLog, buildDiagSnapshot, loadDiagLogs, saveDiagLogs } from './requestDiag.mjs'

// 整理模型槽位失效（供应商被删/停用）回退助手自己的模型，不整轮抛错
// 让中期/画像永久停摆；回退事实由调用方记录明示。
export function resolveAuxiliarySlot(preferred, vendors) {
  if (!preferred?.model) return { slot: undefined, vendor: undefined, fallback: false }
  const vendor = (vendors || []).find(v => v.id === preferred.vendorId && v.enabled !== false)
  if (vendor) return { slot: preferred, vendor, fallback: false }
  return { slot: undefined, vendor: undefined, fallback: true }
}

// 整理证据金额脱敏判定（R3）：redactAmounts=false 只在能证明整理请求
// 与聊天去同一接收方时才传——整理槽位供应商与聊天供应商相同（槽位
// 请求直达该供应商、不走线路），或未设槽位且聊天直连（整理用助手
// 自己的聊天配置原样请求）。设了不同供应商槽位、或聊天走线路/聚合
// 可能落到别的供应商时一律脱敏，不把工资额发给新接收方。
export function shouldRedactOrganizeAmounts({ slotVendorId = '', chatVendorId = '', directChat = false } = {}) {
  if (slotVendorId) return !(chatVendorId && slotVendorId === chatVendorId)
  return !directChat
}

export async function observeAuxiliaryRequest({ storage, person, trigger, body, request, identify }) {
  const started = Date.now()
  let response
  try {
    response = await request()
    const actual = identify(response)
    const kind=/整理|画像/.test(trigger||'')?'organize':/夜梦/.test(trigger||'')?'dream':'auxiliary'
    const recordUsage=(usage,ok,status)=>{recordMediaUsage(storage, person, { at:new Date().toISOString(), model:actual.model || '', vendorId:actual.vendorId || '', vendor:actual.vendor || '', site:actual.site || '', subscription:!!actual.subscription, promptTokens:usage?.prompt_tokens ?? usage?.input_tokens, completionTokens:usage?.completion_tokens ?? usage?.output_tokens, kind, trigger:trigger||'', ok, failed:!ok, status:status||undefined, cachedTokens:usage?.prompt_tokens_details?.cached_tokens ?? usage?.input_tokens_details?.cached_tokens ?? usage?.cached_tokens ?? usage?.prompt_cache_hit_tokens ?? usage?.cache_hit_tokens ?? usage?.cached_input_tokens, cacheReadTokens:usage?.cache_read_input_tokens });noteBackgroundBudget(storage,person)}
    if (!response.ok) {
      // HTTP 失败也入账（补27）：已发出的调用看得见，Token 未知不冒充 0。
      if (actual.known !== false) recordUsage({}, false, response.status)
    } else if (actual.known !== false) {
      const record=usage=>recordUsage(usage,true,response.status)
      if(body.stream&&/text\/event-stream/i.test(response.headers?.get?.('Content-Type')||'')){
        // 真流式由既有 readChatStream 在接收实际 usage 帧后统一入账，
        // 不等待另一个 clone 到 EOF，否则未关连接的代理会一直卡住入口。
        observeChatStreamUsage(response,record)
      }else{
        const data=await response.clone().json().catch(()=>null)
        record(data?.usage||{})
      }
    }
    try {
      const log = buildDiagSnapshot({assistantId:person,trigger,provider:actual.vendor,submittedToolCount:Array.isArray(body.tools)?body.tools.length:undefined,requestBody:{model:actual.model || '',stream:!!body.stream,messages:body.messages.map(m=>({role:m.role}))}})
      log.elapsedMs = Date.now() - started
      log.outcome = response.ok ? '成功' : '失败'
      if(actual.routeTrace)log.routeTrace=actual.routeTrace
      if (!response.ok){
        const detail=await readHttpErrorDetail(response.clone())
        log.error=routeInfoFromError(response.status,detail,{includeHint:false})
        // Carry over safe labels/statuses, not model output or raw failure bodies.
        try{
          const report=JSON.parse(detail)?.routeReport
          const attempts=Array.isArray(report?.attempts)?report.attempts.filter(row=>row&&Number.isInteger(row.status)&&row.status>=400&&row.status<=599).slice(0,8).map(row=>({
            label:typeof row.label==='string'?row.label.slice(0,80):'线路',ok:false,
            reason:routeInfoFromError(row.status,'',{includeHint:false}),
          })):[]
          if(attempts.length&&!log.routeTrace)log.routeTrace=summarizeRouteReport({attempts})
        }catch{/* Non-JSON response */}
      }
      saveDiagLogs(storage, appendDiagLog(loadDiagLogs(storage), log))
    } catch { /* 诊断不可用不影响请求 */ }
    return response
  } catch (error) {
    // 网络失败/超时：调用已发出可能已烧，记一条未知失败（补27）。
    try { recordMediaUsage(storage, person, { at:new Date().toISOString(), model:'', kind:/整理|画像/.test(trigger||'')?'organize':/夜梦/.test(trigger||'')?'dream':'auxiliary', trigger:trigger||'', ok:false, failed:true }); noteBackgroundBudget(storage, person) } catch { /* 记账失败已进诊断 */ }
    try {
      const log = buildDiagSnapshot({assistantId:person,trigger,requestBody:{model:'',stream:!!body.stream,messages:body.messages.map(m=>({role:m.role}))}})
      log.elapsedMs = Date.now() - started
      log.outcome = '失败'
      log.error = '网络或响应异常'
      saveDiagLogs(storage, appendDiagLog(loadDiagLogs(storage), log))
    } catch { /* 诊断不可用不影响请求 */ }
    throw error
  }
}

// 整理降本 · 关思考：后台整理只要 JSON，不要推理链烧量。按模型家族给
// 已知安全的关思考参数；不认识的家族不乱塞（选错方言会 400）。
// 调用方在 400 时应去掉这些参数重试一次（见 App 整理生成包装）。
export function noThinkingParams(model) {
  const id = String(model || '').toLowerCase()
  if (/deepseek|glm|doubao|kimi|moonshot|mimo/.test(id)) return { thinking: { type: 'disabled' } }
  if (/qwen|qwq/.test(id)) return { enable_thinking: false }
  if (/gemini/.test(id)) return { reasoning_effort: 'none' }
  return {}
}

// 整理降本 · 日预算提示：按账本里 kind=organize 的真实用量算今日消耗
// （含缓存命中读数，cachedTokens 已含 cache_hit）。超预算只停自动
// 整理，手动仍可跑；面板明示用了多少，不静默停摆。
export const ORGANIZE_DAILY_TOKEN_BUDGET = 300000
export function organizeBudgetState(storage, person, { now = Date.now(), budget = ORGANIZE_DAILY_TOKEN_BUDGET, timeZone } = {}) {
  const dayKey = at => {
    try { return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(at)) }
    catch { return new Date(at).toISOString().slice(0, 10) }
  }
  const today = dayKey(now)
  let used = 0, cached = 0, calls = 0
  for (const row of readMediaUsage(storage, person)) {
    const usage = row?.usage || row
    if (usage?.kind !== 'organize' || !usage.at || dayKey(usage.at) !== today) continue
    used += (Number(usage.promptTokens) || 0) + (Number(usage.completionTokens) || 0)
    cached += Number(usage.cachedTokens) || 0
    calls++
  }
  return { used, cached, calls, budget, remaining: Math.max(0, budget - used), over: used >= budget, day: today }
}
