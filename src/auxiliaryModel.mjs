import {routeInfoFromError,readHttpErrorDetail} from './chatHttpError.mjs'
// 为非流式辅助模型请求记录真实回包用量；诊断只保留角色与参数，不保存对话或记忆正文。
import { summarizeRouteReport } from './routeFallback.mjs'
import { recordMediaUsage } from './usageLedger.mjs'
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
    if (response.ok && actual.known !== false) {
      const data = await response.clone().json().catch(() => null)
      const usage = data?.usage || {}
      recordMediaUsage(storage, person, { at:new Date().toISOString(), model:actual.model || '', vendorId:actual.vendorId || '', vendor:actual.vendor || '', site:actual.site || '', subscription:!!actual.subscription, promptTokens:usage.prompt_tokens ?? usage.input_tokens, completionTokens:usage.completion_tokens ?? usage.output_tokens, cachedTokens:usage.prompt_tokens_details?.cached_tokens ?? usage.cached_tokens, cacheReadTokens:usage.cache_read_input_tokens })
    }
    try {
      const log = buildDiagSnapshot({assistantId:person,trigger,provider:actual.vendor,submittedToolCount:Array.isArray(body.tools)?body.tools.length:undefined,requestBody:{model:actual.model || '',stream:false,messages:body.messages.map(m=>({role:m.role}))}})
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
    try {
      const log = buildDiagSnapshot({assistantId:person,trigger,requestBody:{model:'',stream:false,messages:body.messages.map(m=>({role:m.role}))}})
      log.elapsedMs = Date.now() - started
      log.outcome = '失败'
      log.error = '网络或响应异常'
      saveDiagLogs(storage, appendDiagLog(loadDiagLogs(storage), log))
    } catch { /* 诊断不可用不影响请求 */ }
    throw error
  }
}
