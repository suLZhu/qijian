import {observeChatStreamUsage} from './chatStream.mjs'
import {routeInfoFromError,readHttpErrorDetail} from './chatHttpError.mjs'
// 为非流式辅助模型请求记录真实回包用量；诊断只保留角色与参数，不保存对话或记忆正文。
import { summarizeRouteReport } from './routeFallback.mjs'
import { recordMediaUsage } from './usageLedger.mjs'
import { centralSet, centralRemove } from './centralWriteGate.mjs'
import { noteBackgroundBudget } from './backgroundBudget.mjs'
import { appendDiagLog, buildDiagSnapshot, loadDiagLogs, saveDiagLogs } from './requestDiag.mjs'

// 整理模型槽位失效（供应商被删/停用）回退助手自己的模型，不整轮抛错
// 让中期/画像永久停摆；回退事实由调用方明示（reason 给人话原因）。
// 复扫 P1-5：没 Key 没地址的槽位此前可选、选了发送才报错不回退；
// 现在解析时就查 Key+地址，选择器也用同一口径标不可用。
export function auxiliaryVendorBlockReason(vendor) {
  if (!vendor) return '供应商已被删除'
  if (vendor.hidden === true) return '供应商已隐藏'
  if (vendor.enabled === false) return '供应商已停用'
  if (!/^https?:\/\//i.test(String(vendor.endpoint || '').trim())) return '没填有效的 API 地址'
  const hasKey = (vendor.keys || []).some(k => String(k?.value || '').trim())
  const subscription = !!(vendor.subscription || vendor.subscriptionChannel || vendor.subscriptionAccountId)
  if (!hasKey && !subscription) return '没填 API Key'
  return ''
}
export function resolveAuxiliarySlot(preferred, vendors) {
  if (!preferred?.model) return { slot: undefined, vendor: undefined, fallback: false, reason: '' }
  // 便宜槽位全线口径：停用/隐藏的供应商不用，模型被取消勾选或隐藏
  // 也不用；功能专用供应商可以（这正是给后台活准备的）。
  const vendor = (vendors || []).find(v => v.id === preferred.vendorId)
  const vendorReason = auxiliaryVendorBlockReason(vendor)
  if (vendorReason) return { slot: undefined, vendor: undefined, fallback: true, reason: vendorReason }
  const model = vendor.models?.find(m => m?.id === preferred.model)
  if (!model) return { slot: undefined, vendor: undefined, fallback: true, reason: '模型「' + preferred.model + '」已被删除' }
  if (model.hidden === true) return { slot: undefined, vendor: undefined, fallback: true, reason: '模型「' + preferred.model + '」已隐藏' }
  if (model.selected !== true) return { slot: undefined, vendor: undefined, fallback: true, reason: '模型「' + preferred.model + '」已取消勾选' }
  return { slot: preferred, vendor, fallback: false, reason: '' }
}

// 后台便宜槽位（拍板1）：按助手存 {vendorId, model}，只存本机。
// 夜梦/主页短语/追问判断/查岗晚安走它，聊天模型不动；没配就跟
// 聊天模型。假的整理日预算已删，后台软上限与可见账在账侧
// backgroundBudget（别重复造）。
export const auxiliarySlotKey = person => 'ai-home.auxiliaryModel.' + encodeURIComponent(person || '')
export function readAuxiliarySlot(person, storage = globalThis.localStorage) {
  try {
    const raw = JSON.parse(storage?.getItem(auxiliarySlotKey(person)) || 'null')
    if (raw && typeof raw.vendorId === 'string' && raw.vendorId && typeof raw.model === 'string' && raw.model)
      return { vendorId: raw.vendorId, model: raw.model }
  } catch { /* 坏数据当没配 */ }
  return null
}
export function writeAuxiliarySlot(person, slot, storage = globalThis.localStorage) {
  if (!slot?.vendorId || !slot?.model) { centralRemove(storage, auxiliarySlotKey(person)); return null }
  const clean = { vendorId: String(slot.vendorId), model: String(slot.model) }
  centralSet(storage, auxiliarySlotKey(person), JSON.stringify(clean))
  return clean
}
const BACKGROUND_AUX_TRIGGER = /夜梦|主页短语|追问|临时应用锁|查岗|晚安/
export function isBackgroundAuxTrigger(trigger) {
  return BACKGROUND_AUX_TRIGGER.test(String(trigger || ''))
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
      // 流中途断记失败（P1-4）：已收到的 usage 帧照记 Token，
      // 没收到就是未知，不冒充 0 也不冒充成功。
      const record=(usage,meta)=>recordUsage(usage,meta?.ok!==false,response.status)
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
