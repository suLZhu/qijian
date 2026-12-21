// 后台模型输出统一校验（批1/批4 核心）：整理/画像等后台轮次只接受
// 结构完整的 JSON。空产出、拒绝、截断 JSON、思考泄漏、工具残片一律
// 在落盘前判明类别，调用方按类别重试/分批/退避，坏数据不落表、
// 不推进游标、不冒充成功。思考/工具块若完整闭合且其后有完整 JSON，
// 剥掉残片后接受并标记 cleaned；未闭合的思考块视为截断，整轮拒绝。
const REFUSAL = /无法(?:提供|处理|完成|生成|协助)|不能(?:提供|处理|生成|协助)|抱歉|对不起|我拒绝|拒绝(?:提供|处理|生成)|不予(?:提供|处理)|违反.{0,8}(?:政策|规定)|内容政策|安全政策|policy|refuse|cannot (?:help|comply|provide|assist)|i'?m sorry/iu
const THINK_OPEN = /<(think|thinking|reasoning|thought)\b[^>]*>/iu
const TOOL_BLOCK = /<tool_call\b[^>]*>[\s\S]*?<\/tool_call\s*>|<function_calls\b[^>]*>[\s\S]*?<\/function_calls\s*>|<invoke\b[^>]*>[\s\S]*?<\/invoke\s*>|```(?:tool|tool_call|function)[^\n]*\n[\s\S]*?```/giu
const TOOL_RESIDUE = /<tool_call\b|<function_calls\b|<invoke\b|<\/?(?:tool_result|function_result)\b/iu

// 从文本里找第一个配平的 JSON 对象（尊重字符串与转义）。
// 返回 {json, end} 或 {truncated:true}（括号/字符串未闭合）或 null（无 {）。
function extractJsonObject(text) {
  const start = text.indexOf('{')
  if (start < 0) return null
  let depth = 0, inString = false, escaped = false
  for (let i = start; i < text.length; i++) {
    const ch = text[i]
    if (inString) {
      if (escaped) escaped = false
      else if (ch === '\\') escaped = true
      else if (ch === '"') inString = false
      continue
    }
    if (ch === '"') inString = true
    else if (ch === '{' || ch === '[') depth++
    else if (ch === '}' || ch === ']') {
      depth--
      if (depth === 0) return { json: text.slice(start, i + 1), end: i + 1 }
      if (depth < 0) return { invalid: true }
    }
  }
  return { truncated: true }
}

const REASONS = {
  empty: '后台模型返回空产出',
  refusal: '后台模型拒绝了这一段',
  truncated: '后台模型产出被截断（JSON 未完整）',
  'thinking-leak': '后台模型产出混入未闭合的思考内容',
  'tool-residue': '后台模型产出混入工具调用残片',
  'invalid-json': '后台模型产出不是可解析的 JSON',
  'missing-keys': '后台模型产出缺必填字段',
  'stream-idle-timeout': '后台模型流式输出长时间无新内容（慢滴超时）',
  timeout: '后台模型请求超时',
}

// 剥完整闭合的思考/工具块；未闭合返回 status 整轮拒绝（不猜后半截）。
export function stripBackgroundResidue(text) {
  let value = String(text || '')
  const cleaned = []
  for (;;) {
    const open = THINK_OPEN.exec(value)
    if (!open) break
    const closeTag = '</' + open[1].toLowerCase() + '>'
    const closeAt = value.toLowerCase().indexOf(closeTag, open.index + open[0].length)
    if (closeAt < 0) return { ok: false, status: 'thinking-leak', reason: REASONS['thinking-leak'], cleaned, text: value }
    value = value.slice(0, open.index) + value.slice(closeAt + closeTag.length)
    cleaned.push('thinking')
  }
  if (TOOL_BLOCK.test(value)) { value = value.replace(TOOL_BLOCK, ' '); cleaned.push('tool') }
  TOOL_BLOCK.lastIndex = 0
  if (TOOL_RESIDUE.test(value)) return { ok: false, status: 'tool-residue', reason: REASONS['tool-residue'], cleaned, text: value }
  return { ok: true, status: 'ok', reason: '', cleaned, text: value }
}
const finishOf = (raw, finishReason) => finishReason ??
  (raw && typeof raw === 'object' ? raw.finishReason ?? raw.finish_reason : undefined)
const rawTextOf = raw => typeof raw === 'string' ? raw : String(raw?.content ?? raw?.text ?? '')
const isTruncatedFinish = finish => finish === 'length' || finish === 'max_tokens'
// 拒绝判定：开头即拒绝（前 60 字命中）或整段很短且命中；
// 正文中间偶然一句「对不起」不是拒绝，不误杀梦记/汇报。
const STRONG_REFUSAL = /无法(?:提供|处理|完成|生成|协助)|不能(?:提供|处理|生成|协助)|我拒绝|拒绝(?:提供|处理|生成)|不予(?:提供|处理)|违反.{0,8}(?:政策|规定)|内容政策|安全政策|cannot (?:help|comply|provide|assist)|refuse/iu
export function isRefusalText(text) {
  const value = String(text || '').trim()
  if (!value || value.length >= 400) return false
  if (STRONG_REFUSAL.test(value.slice(0, 80))) return true
  // 道歉式拒绝只认句首：「梦里他说对不起…」是正文不是拒绝。
  if (/^(?:抱歉|对不起|很抱歉|不好意思|sorry|i'?m sorry)/iu.test(value) && value.length < 200) return true
  return value.length < 60 && REFUSAL.test(value)
}

// 散文产出（梦记/脉冲文案/追问/工作流汇报/查岗话术）：与 JSON 同一套
// 空/拒绝/截断/思考泄漏/工具残片判定。拒绝只认短文本整段拒绝，
// 长正文里偶然一句「对不起」不误杀。
export function validateBackgroundText(raw, { finishReason, minLength = 1 } = {}) {
  const finish = finishOf(raw, finishReason)
  const initial = rawTextOf(raw)
  if (!initial.trim()) return { ok: false, status: 'empty', reason: REASONS.empty, cleaned: [], text: '' }
  const stripped = stripBackgroundResidue(initial)
  if (!stripped.ok) return { ...stripped, text: '' }
  const text = stripped.text.trim()
  if (!text || text.length < minLength)
    return { ok: false, status: 'empty', reason: REASONS.empty, cleaned: stripped.cleaned, text: '' }
  if (isTruncatedFinish(finish))
    return { ok: false, status: 'truncated', reason: REASONS.truncated, cleaned: stripped.cleaned, text }
  if (isRefusalText(text))
    return { ok: false, status: 'refusal', reason: REASONS.refusal, cleaned: stripped.cleaned, text: '' }
  return { ok: true, status: 'ok', reason: '', cleaned: stripped.cleaned, text }
}

// ── 重试退避 + 熔断（纯状态，调用方持久化）──
// 连败指数退避 5m→10m→…封顶 6h；≥4 连败标记 circuitOpen，
// 门内一律不重试（不烧量、不冒充成功）；成功 reset 清零。
export const BACKGROUND_BACKOFF_BASE_MS = 5 * 60000
export const BACKGROUND_BACKOFF_MAX_MS = 6 * 3600000
export function resetBackgroundFailure() {
  return { failures: 0, nextRetryAt: 0, lastFailureAt: 0, lastStatus: '', circuitOpen: false }
}
export function nextBackgroundFailure(prev, { now = Date.now(), status = 'failed' } = {}) {
  const failures = Math.max(0, Math.trunc(Number(prev?.failures) || 0)) + 1
  const backoff = Math.min(BACKGROUND_BACKOFF_MAX_MS,
    BACKGROUND_BACKOFF_BASE_MS * Math.pow(2, failures - 1))
  return { failures, nextRetryAt: now + backoff, lastFailureAt: now,
    lastStatus: String(status || 'failed').slice(0, 40), circuitOpen: failures >= 4 }
}
export function backgroundRetryGate(state, now = Date.now()) {
  const nextRetryAt = Number(state?.nextRetryAt) || 0
  return { allowed: !nextRetryAt || now >= nextRetryAt, nextRetryAt,
    failures: Math.max(0, Math.trunc(Number(state?.failures) || 0)),
    circuitOpen: state?.circuitOpen === true }
}

// ── 流式头后超时（慢滴）──
// 头到了不等于活着：每个 chunk 等待有 idle 上限，超时取消 reader
// 并抛 code='stream-idle-timeout'，调用方按失败退避、不落半截成功。
export async function readStreamChunkWithIdleTimeout(reader, idleMs = 90000) {
  let timer
  try {
    return await Promise.race([
      reader.read(),
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          try { reader.cancel?.(new Error(REASONS['stream-idle-timeout']))?.catch?.(() => {}) } catch { /* 已断 */ }
          const error = new Error(REASONS['stream-idle-timeout'])
          error.code = 'stream-idle-timeout'
          reject(error)
        }, Math.max(1, idleMs))
      }),
    ])
  } finally { clearTimeout(timer) }
}
export const BACKGROUND_STREAM_IDLE_MS = 90000

// raw 可为字符串，或 {content, finishReason}（App 侧透传 finish_reason）。
export function validateBackgroundOutput(raw, { finishReason, requiredKeys } = {}) {
  const finish = finishOf(raw, finishReason)
  let text = typeof raw === 'string' ? raw : String(raw?.content ?? raw?.text ?? '')
  const cleaned = []
  if (!text.trim()) return { ok: false, status: 'empty', reason: REASONS.empty, cleaned }
  // 完整闭合的思考块剥掉；未闭合 = 思考泄漏/截断，整轮拒绝不猜后半截。
  for (;;) {
    const open = THINK_OPEN.exec(text)
    if (!open) break
    const closeTag = '</' + open[1].toLowerCase() + '>'
    const closeAt = text.toLowerCase().indexOf(closeTag, open.index + open[0].length)
    if (closeAt < 0) return { ok: false, status: 'thinking-leak', reason: REASONS['thinking-leak'], cleaned }
    text = text.slice(0, open.index) + text.slice(closeAt + closeTag.length)
    cleaned.push('thinking')
  }
  if (TOOL_BLOCK.test(text)) { text = text.replace(TOOL_BLOCK, ' '); cleaned.push('tool') }
  TOOL_BLOCK.lastIndex = 0
  const extracted = extractJsonObject(text)
  if (!extracted) {
    if (TOOL_RESIDUE.test(text)) return { ok: false, status: 'tool-residue', reason: REASONS['tool-residue'], cleaned }
    if (REFUSAL.test(text)) return { ok: false, status: 'refusal', reason: REASONS.refusal, cleaned }
    return { ok: false, status: 'invalid-json', reason: REASONS['invalid-json'], cleaned }
  }
  if (extracted.truncated) {
    if (TOOL_RESIDUE.test(text)) return { ok: false, status: 'tool-residue', reason: REASONS['tool-residue'], cleaned }
    return { ok: false, status: 'truncated', reason: REASONS.truncated, cleaned }
  }
  if (extracted.invalid) return { ok: false, status: 'invalid-json', reason: REASONS['invalid-json'], cleaned }
  // JSON 前后残留工具标记（未被完整块剥掉的）视为残片污染，拒绝。
  const outside = text.slice(0, text.indexOf('{')) + text.slice(extracted.end)
  if (TOOL_RESIDUE.test(outside)) return { ok: false, status: 'tool-residue', reason: REASONS['tool-residue'], cleaned }
  let value
  try { value = JSON.parse(extracted.json) } catch {
    try { value = JSON.parse(extracted.json.replace(/,\s*([}\]])/gu, '$1')) } catch {
      return { ok: false, status: 'invalid-json', reason: REASONS['invalid-json'], cleaned }
    }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return { ok: false, status: 'invalid-json', reason: REASONS['invalid-json'], cleaned }
  }
  // finish_reason=length 说明产出被 token 上限切掉：哪怕 JSON 恰好配平，
  // 后面的 traits/facts 也可能整段没了，按截断处理走分批/压缩重试。
  if (isTruncatedFinish(finish)) {
    return { ok: false, status: 'truncated', reason: REASONS.truncated, cleaned, value }
  }
  if (Array.isArray(requiredKeys)) {
    const missing = requiredKeys.filter(key => !(key in value))
    if (missing.length) return { ok: false, status: 'missing-keys',
      reason: REASONS['missing-keys'] + '：' + missing.join('、'), cleaned, value, missing }
  }
  return { ok: true, status: 'ok', reason: '', cleaned, value, text: extracted.json }
}

export const isBackgroundRefusal = raw => validateBackgroundOutput(raw).status === 'refusal'

// ── 敏感产出后过滤 ──
// 整理/画像产出落盘前按句过滤：凭据、证件、具体住址、病历诊断、
// 具体收入金额等句子整句剔除；链接/长数字/手机号脱敏后保留事件本身。
// 「下周三去医院复查」「工资到账了」这类事件本身不剔。
const SENSITIVE_SENTENCE = /密码|验证码|身份证|银行卡|密钥|api[ _-]?key|access[_ -]?token|bearer\s|住址|家住|地址是|病历|诊断(?:为|是|结果)|确诊|用药|服药|剂量|手机号|电话号码/iu
const SENSITIVE_AMOUNT = /(?:工资|收入|存款|余额|年薪|月薪)[^。！？；\n]{0,12}(?:\d|一万|两万|三万|四万|五万|六万|七万|八万|九万|十万|千元|万元)/u
const ADDRESS_LIKE = /住在[^。！？；\n]{0,24}(?:路|街|小区|号楼|单元|弄|巷)/u

export function isSensitiveSentence(sentence) {
  const text = String(sentence || '')
  return SENSITIVE_SENTENCE.test(text) || SENSITIVE_AMOUNT.test(text) || ADDRESS_LIKE.test(text) ||
    /1[3-9]\d{9}/.test(text.replace(/[\s-]/gu, '')) || /\d{12,}/.test(text.replace(/[\s-]/gu, ''))
}

export function redactSensitiveText(text) {
  return String(text || '')
    .replace(/https?:\/\/\S+/giu, '[链接]')
    .replace(/(密码|验证码|密钥|api[ _-]?key|token)\s*(?:是|为|[:：=])?\s*\S+/giu, '$1[已隐藏]')
    .replace(/1[3-9]\d[\d\s-]{8,}\d/gu, '[手机号]')
    .replace(/\d[\d\s-]{10,}\d/gu, '[数字]')
}

// 按句清洗一段产出文本；返回清洗后文本与被剔句数。
export function sanitizeBackgroundText(text) {
  const raw = String(text || '').trim()
  if (!raw) return { text: '', removed: 0 }
  const sentences = raw.match(/[^。！？；;\n]+[。！？；;]?/gu) || [raw]
  let removed = 0
  const kept = []
  for (const sentence of sentences) {
    if (isSensitiveSentence(sentence)) { removed++; continue }
    kept.push(redactSensitiveText(sentence.trim()))
  }
  return { text: kept.join('').trim(), removed }
}

// 条目级（highlight/event/trait）：整条敏感就整条丢，不留半句。
export function sanitizeBackgroundItem(text) {
  const raw = String(text || '').trim()
  if (!raw || isSensitiveSentence(raw)) return ''
  return redactSensitiveText(raw)
}
