// Shared by the Node server and the Android/Web local backend.
// HTTP semantics: RFC 9110 §§15.5–15.6. Provider codes refine, never change retry policy.
const MAX_HINT = 90
const QUOTA = /\b(?:insufficient[_ -](?:quota|credits?|balance)|(?:quota|credits?|balance)[_ -](?:exceeded|exhausted|depleted)|billing[_ -]hard[_ -]limit[_ -]reached|organization[_ -]usage[_ -]limit[_ -]exceeded|out of (?:credits?|quota)|(?:run out of|not enough) (?:credits?|quota|balance)|exceeded your current quota|credit balance is too low)\b|余额(?:不足|耗尽)|(?:配额|额度)(?:不足|耗尽|已用完)/i

const messages = {
  400: '请求参数或格式不被接受，请核对模型 ID、接口协议和请求设置。',
  401: '鉴权失败，请检查 API Key 是否有效；订阅账号请尝试重新登录。',
  402: '上游返回计费相关状态，请检查账号余额、额度或计费设置；实际原因以上游说明为准。',
  403: '访问被拒绝，请检查账号、API Key 或订阅是否有该模型／接口的权限。',
  404: '未找到接口或模型，请检查 Base URL、接口路径和模型 ID。',
  405: '接口不接受这种请求方式，请检查接口路径和协议是否选对。',
  407: '代理需要鉴权，请检查代理账号和配置。',
  408: '请求超时，请检查网络后重试。',
  409: '请求和服务器当前状态冲突，请刷新状态后再试。',
  410: '接口或模型可能已下线，请查看供应商公告或更换模型。',
  413: '请求内容过大，请缩短输入或减少附件。',
  415: '接口不支持当前内容格式，请检查接口协议或附件类型。',
  422: '接口能读懂格式，但参数不符合要求，请核对模型与功能设置。',
  429: '请求暂时受限，请稍后再试；若反复出现，检查调用频率与配额。',
  451: '服务因法律原因限制访问，请查看供应商的可用范围。',
  499: '请求已取消。如非手动取消，请检查连接后重试。',
  500: '上游服务暂时不可用，请稍后重试。',
  501: '上游接口未实现该功能，请检查协议或改用支持的接口。',
  502: '网关没收到有效的上游响应，请稍后重试或检查中转线路。',
  503: '服务暂时不可用或繁忙，请稍后重试或切换线路。',
  504: '网关等待上游响应超时，请稍后重试或切换线路。',
  529: '上游服务过载，请稍后重试或切换线路。',
}

function parse(detail) {
  if (detail && typeof detail === 'object') return detail
  const raw = String(detail ?? '').trim()
  if (raw.length > 32768) return ''
  try { return JSON.parse(raw) } catch {
    return /^[{[]/.test(raw) || /<[^>]*>/u.test(raw) ? '' : raw
  }
}

function errorText(value) {
  if (typeof value === 'string') return value
  if (!value || typeof value !== 'object') return ''
  // Give the original provider hint priority over our own proxy's formatted error.
  if (value.upstreamHint !== undefined) return typeof value.upstreamHint === 'string' ? value.upstreamHint : ''
  const e = value.error
  if (typeof e === 'string') return e
  const msg = e?.message ?? e?.msg ?? value.message ?? value.msg ?? value.detail
  return typeof msg === 'string' ? msg : ''
}

export function upstreamHint(detail, secrets = []) {
  let msg = errorText(parse(detail))
  // Wrong-key responses sometimes echo the value or a URL containing credentials.
  for (const secret of secrets) if (typeof secret === 'string' && secret.length >= 4) msg = msg.replaceAll(secret,'[已隐藏]')
  msg = msg
    .replace(/<[^>]*>/gu, ' ')
    .replace(/\b(?:Bearer|Basic)\s+[A-Za-z0-9+/_=.~\-]{4,}/gi, '[凭证已隐藏]')
    .replace(/\b(?:sk|rk|sess|xai)-[\w*-]{4,}|\bAIza[\w*-]{8,}/g, '[凭证已隐藏]')
    .replace(/\b(?:api[ _-]?key|access[ _-]?token|refresh[ _-]?token|authorization|cookie|password|secret)\s*[:=]\s*["']?[^\s"'&,;<>]+/gi,'[凭证已隐藏]')
    .replace(/https?:\/\/[^\s<>"']+/gi, url => { try { return new URL(url).origin } catch { return '[地址已隐藏]' } })
    .replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g,' ')
    .replace(/\s+/g,' ').trim()
  return msg.length > MAX_HINT ? msg.slice(0,MAX_HINT)+'…' : msg
}

export function httpProblem(status, detail) {
  const n = Number(status)
  const code = Number.isInteger(n) && n >= 400 && n <= 599 ? n : 0
  const value = parse(detail)
  const quota = [400,402,403,429].includes(code) && (value?.httpReason === 'quota' ||
    QUOTA.test([value?.error?.code,value?.error?.type,value?.code,value?.type,errorText(value)].filter(v=>typeof v==='string').join(' ')))
  return {
    status:code,
    kind:quota ? 'quota' : code === 429 ? 'rate-limit' : 'http',
    action:quota ? '账号额度或计费受限，请检查可用额度、余额和消费上限；反复重试通常无效。'
      : messages[code] ?? (code >= 500 ? '上游服务暂时不可用，请稍后重试。'
      : '接口未能完成请求，请查看问题诊断中的线路和状态。'),
  }
}

export function friendlyHttpError(status, detail, {label='模型接口',includeHint=true}={}) {
  const p=httpProblem(status,detail)
  const hint=includeHint?upstreamHint(detail):''
  return `${label}（HTTP ${p.status||'未知状态'}）：${p.action}`+(hint?`（上游提示：${hint}）`:'')
}

// Keep a string 'error' for old clients. Never ship raw HTML/JSON or required credentials.
export function upstreamErrorBody(status, detail, { label='上游返回', secrets=[] }={}) {
  const p=httpProblem(status,detail)
  const hint=upstreamHint(detail,secrets)
  const value=parse(detail)
  const rejectedStreamOption=p.status===400&&(
    value?.rejectedStreamOption===true||/stream_options|include_usage/i.test([value?.error?.param,value?.param,errorText(value)].join(' ')))
  return {error:`${label} HTTP ${p.status}：${p.action}`, httpStatus:p.status, httpReason:p.kind, upstreamHint:hint,
    ...(rejectedStreamOption?{rejectedStreamOption:true}:{})}

}

export function routeInfoFromError(status, detail, {includeHint=true}={}) {
  const hint=includeHint?upstreamHint(detail):''
  return `HTTP ${status}：${httpProblem(status,detail).action}`+(hint?` · ${hint}`:'')
}
// Bound previews before decoding; avoid pulling a huge proxy error page into memory.
export async function readHttpErrorDetail(response) {
  if (!response?.body?.getReader) return ''
  const reader=response.body.getReader(), decoder=new TextDecoder()
  const limit=32768
  let result='', length=0, done=false
  try {
    while(length<limit){
      const row=await reader.read()
      if(row.done){done=true;return result+decoder.decode()}
      result+=decoder.decode(row.value.subarray(0,limit-length),{stream:true})
      length+=row.value.byteLength
    }
    return '' // Incomplete JSON or pages are not reliable clues.
  } catch { return '' }
  finally {
    if(!done)void reader.cancel().catch(()=>{})
    reader.releaseLock()
  }
}
