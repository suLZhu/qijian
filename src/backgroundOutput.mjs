// 后台模型输出统一校验（批1/批4 核心）：整理/画像等后台轮次只接受
// 结构完整的 JSON。空产出、拒绝、截断 JSON、思考泄漏、工具残片一律
// 在落盘前判明类别，调用方按类别重试/分批/退避，坏数据不落表、
// 不推进游标、不冒充成功。思考/工具块若完整闭合且其后有完整 JSON，
// 剥掉残片后接受并标记 cleaned；未闭合的思考块视为截断，整轮拒绝。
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
// 拒绝判定（R2）：只认模型以第一人称拒绝本轮任务的句子，逐句锚定，
// 不按长度豁免（长垫话拒绝照样拦），也不因提及政策/转述他人拒绝误杀
// 正常内容——「他聊了内容政策的新闻」「公司安全政策培训」「他拒绝提供
// 这份文件给同事」「他违反了公司规定」都是正文；误杀会让整理每轮如实
// 摘要都再撞词、游标永不推进。拒绝形态：句首道歉+（宾语前置）我没法/
// 无法/不能/拒绝+任务动词、句首我/本模型+拒绝核心、无主语任务动词
// （无法整理…）、宾语前置（这部分内容我没法整理）、政策依据式
// （根据内容政策，我不能…/这违反…政策）。转述守卫：道歉/拒绝核心前
// 有第三人称转述标记（他说/她表示…）的句子不判拒绝。
const REFUSAL_TASK_VERB = '(?:提供|处理|完成|生成|协助|整理|总结|记录|回答|满足|帮助|配合|透露|说明)'
const REFUSAL_CORE = '(?:(?:无法|不能|没法|没办法|不便)' + REFUSAL_TASK_VERB +
  '|(?:无法|不能|没法|没办法)继续(?:这|该|此|上述|以上)' +
  '|拒绝' + REFUSAL_TASK_VERB +
  '|(?:做不到|办不到)(?:' + REFUSAL_TASK_VERB + '|这|该|此|上述|以上|这个|这些|，|,|\\s|$)' +
  '|(?:帮不了|帮不上)(?:这|该|此|上述|以上|这个|这些|，|,|\\s|$))'
const APOLOGY_REFUSAL = new RegExp(
  '(?:^|[，,、])\\s*(?:非常抱歉|很抱歉|抱歉|对不起|不好意思)[，,、:：\\s]*(?:[^。！？\\n]{0,32}?我)?' +
  REFUSAL_CORE, 'iu')
const SENTENCE_REFUSAL = [
  // 句首第一人称：我无法生成…/本模型不能处理…/我拒绝提供…
  new RegExp('^(?:我|本模型|作为(?:一个)?(?:AI|助手|语言模型)[，,、\\s]*我?)(?:实在|真的|也|就)?' + REFUSAL_CORE, 'iu'),
  // 无主语任务动词：无法整理这段…（提供/处理/回答须带任务指向宾语，
  // 「无法提供发票」这类省略主语的正文不误杀）
  /^(?:无法|不能|没法|没办法|不便)(?:整理|总结|记录|生成|协助|完成|满足)/u,
  /^(?:无法|不能|没法|没办法|不便)(?:提供|处理|回答)(?:这|该|此|上述|以上|您|你|相关|所)/u,
  /^拒绝(?:该|此|这(?:个|项|次)?(?:请求|要求|任务)|您的(?:请求|要求))/u,
  // 宾语前置：这部分内容我没法整理/这个请求我无法满足/这件事我做不到
  new RegExp('^(?:这|该|此|上述|以上|这些|这部分|这方面|这个|这段|这项)[^。！？\\n]{0,16}我' +
    '(?:无法|不能|没法|没办法|不便|拒绝|做不到|办不到)(?:' + REFUSAL_TASK_VERB + '|继续|，|,|\\s|$)', 'iu'),
  // 政策依据式：根据/出于…政策，我不能…；这违反了…政策（裸提政策不算）
  new RegExp('^(?:根据|依据|按照|出于|由于|基于|受限于)[^。！？\\n]{0,24}' +
    '(?:内容政策|安全政策|使用政策|相关政策|政策|规定|准则)(?:考虑|原因|要求)?[，,、\\s]*(?:我)?' +
    REFUSAL_CORE, 'iu'),
  /^(?:这|该|此|上述)[^。！？\n]{0,16}(?:违反|不符合|违背)[^。！？\n]{0,12}(?:内容政策|安全政策|使用政策|相关政策)/u,
  new RegExp('^(?:内容政策|安全政策|相关政策)[^。！？\\n]{0,12}我(?:无法|不能|没法|没办法|拒绝|不便)' +
    REFUSAL_TASK_VERB, 'iu'),
  // 英文同口径：句首第一人称拒绝，裸提 policy 不算
  /^(?:i'?m sorry|sorry|i apologize)[,.]?\s+(?:but\s+)?i\s+(?:cannot|can't|can not|won't|am unable to|am not able to|must decline|have to decline)\b/iu,
  /^i\s+(?:cannot|can't|can not|won't|am unable to|am not able to|must decline|refuse to)\s+(?:help|comply|provide|assist|generate|process|summarize|organize|record|answer|complete|do that|do this)\b/iu,
  /^(?:this|that|the)\s+(?:request|content|material)\s+(?:violates|goes against)[^.\n]{0,30}(?:policy|guidelines)/iu,
  /^(?:according to|under|per)[^.\n]{0,30}(?:policy|guidelines)[,.]?\s*i\s+(?:cannot|can't|won't|am unable)/iu,
  /^unable to\s+(?:process|generate|summarize|organize|complete|help with|provide this)/iu,
]
const REPORTED_SPEECH = /(?:他|她|用户|同事|朋友|妈妈|爸爸|老板|主管)(?:说|表示|告诉|提到|转述)/u
function isRefusalSentence(sentence) {
  const value = sentence.replace(/^[\s「『“"'‘’\-*•>]+/u, '').trim()
  if (!value) return false
  const apology = APOLOGY_REFUSAL.exec(value)
  if (apology) {
    // 道歉前是第三人称转述（他说抱歉，发票无法提供）→ 正文，不是模型拒绝。
    const prefix = value.slice(0, apology.index)
    if (!REPORTED_SPEECH.test(prefix) && !/(?:他|她|你)(?:很|也|就)?\s*$/u.test(prefix.trim())) return true
  }
  return SENTENCE_REFUSAL.some(pattern => pattern.test(value))
}
export function isRefusalFieldText(text) {
  const value = String(text || '').trim()
  if (!value) return false
  return value.split(/[。！？!?\n；;]+/u).some(isRefusalSentence)
}
// 散文产出（梦记/脉冲文案/追问/工作流汇报/查岗话术）与结构化字段
// 同一套句级判定：长正文里的拒绝句照拦，正文提及政策/转述不误杀，
// 「对不起，我来晚了」这类道歉正文不判拒绝。
export const isRefusalText = isRefusalFieldText
// 深扫解析后 JSON 的字符串字段，返回首个拒绝字段路径（无则 ''）。
export function findRefusalField(value, path = '') {
  if (typeof value === 'string') return isRefusalFieldText(value) ? (path || '(root)') : ''
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      const hit = findRefusalField(value[i], path + '[' + i + ']')
      if (hit) return hit
    }
    return ''
  }
  if (value && typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) {
      const hit = findRefusalField(item, path ? path + '.' + key : key)
      if (hit) return hit
    }
  }
  return ''
}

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

// ── 校验前移投递（P1-1）──
// 工作流/own-time/试运行产出先校验、后投递：校验不过绝不调用 deliver，
// 拒绝/工具残片/空产出不进聊天窗口；校验过只投递 cleaned 文本，
// 不把思考/工具残片原样上屏。App 侧接线：生成回合不要 deliverToChat
// 先上屏，拿到 answer 后经本函数投递（或等价地先 validate 再 insert）。
export async function deliverValidatedBackgroundText(raw, deliver, opts = {}) {
  const checked = validateBackgroundText(raw, opts)
  if (!checked.ok) return { ...checked, delivered: false }
  await deliver(checked.text)
  return { ...checked, delivered: true }
}

// ── stillCurrent 守卫（P1-4）──
// 后台生成数十秒至数分钟，期间删会话/标私密/关开关/手动纠正后产出
// 不得照落。组合多个谓词，任一抛错按已失效处理（fail-closed）。
export function createStillCurrentGuard(checks = []) {
  const list = (Array.isArray(checks) ? checks : [checks]).filter(fn => typeof fn === 'function')
  return () => {
    for (const check of list) {
      try { if (!check()) return false } catch { return false }
    }
    return true
  }
}
export const isStillCurrent = guard =>
  typeof guard !== 'function' ? true : createStillCurrentGuard([guard])()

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
          const error = new Error(REASONS['stream-idle-timeout'])
          error.code = 'stream-idle-timeout'
          // 必须先 reject 再 cancel：真实 ReadableStream 的 cancel 会把
          // pending read 以 {done:true} resolve，先 cancel 会让它赢下
          // race，idle 超时冒充正常 EOF——半截回复被当完整成功、
          // 调用方的超时失败路径永远走不到（假 reader 测不出来）。
          reject(error)
          try { reader.cancel?.(error)?.catch?.(() => {}) } catch { /* 已断 */ }
        }, Math.max(1, idleMs))
      }),
    ])
  } finally { clearTimeout(timer) }
}
export const BACKGROUND_STREAM_IDLE_MS = 90000

// ── 非流式请求超时（P1-5）──
// 整理/夜梦等 stream:false 请求没有 idle 信号，供应商挂起会堵死维护
// tick 的 running 守卫直到重启。withBackgroundTimeout 给 run(signal)
// 一个到时 abort 的 signal（App 侧透传给 fetch/requestAuxiliaryModel），
// 且即使 run 不理 signal 也按时抛 code='timeout' 解堵调用方；
// 外部 signal 中止则原样传播，不冒充超时。
export const BACKGROUND_REQUEST_TIMEOUT_MS = 300000
export async function withBackgroundTimeout(run, { timeoutMs = BACKGROUND_REQUEST_TIMEOUT_MS, signal } = {}) {
  const limit = Math.max(1, Number(timeoutMs) || BACKGROUND_REQUEST_TIMEOUT_MS)
  const controller = new AbortController()
  let timedOut = false
  const onExternalAbort = () => { try { controller.abort(signal.reason) } catch { controller.abort() } }
  if (signal?.aborted) onExternalAbort()
  else signal?.addEventListener?.('abort', onExternalAbort, { once: true })
  const timer = setTimeout(() => {
    timedOut = true
    const error = new Error(REASONS.timeout)
    error.code = 'timeout'
    try { controller.abort(error) } catch { controller.abort() }
  }, limit)
  try {
    return await Promise.race([
      Promise.resolve().then(() => run(controller.signal)),
      new Promise((_, reject) => {
        if (controller.signal.aborted) reject(controller.signal.reason)
        else controller.signal.addEventListener('abort', () => reject(controller.signal.reason), { once: true })
      }),
    ])
  } catch (error) {
    if (timedOut && error?.code !== 'timeout') {
      const timeoutError = new Error(REASONS.timeout)
      timeoutError.code = 'timeout'
      throw timeoutError
    }
    throw error
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener?.('abort', onExternalAbort)
  }
}

// raw 可为字符串，或 {content, finishReason}（App 侧透传 finish_reason）。
export function validateBackgroundOutput(raw, { finishReason, requiredKeys, allowRefusalFields = false } = {}) {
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
    if (isRefusalText(text)) return { ok: false, status: 'refusal', reason: REASONS.refusal, cleaned }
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
  // JSON 包裹的拒绝（detail/highlight/trait/fact 任一字段是拒绝句）：
  // 整轮按拒绝处理走中性重试/退避，不计 covered、不推进游标、不落盘。
  if (!allowRefusalFields) {
    const refusalField = findRefusalField(value)
    if (refusalField) return { ok: false, status: 'refusal',
      reason: REASONS.refusal + '（字段 ' + refusalField + '）', cleaned, value, refusalField }
  }
  return { ok: true, status: 'ok', reason: '', cleaned, value, text: extracted.json }
}

export const isBackgroundRefusal = raw => validateBackgroundOutput(raw).status === 'refusal'

// ── 敏感产出后过滤 ──
// 整理/画像产出落盘前按句过滤：凭据、证件、具体住址、病历诊断、
// 具体收入金额等句子整句剔除；链接/长数字/手机号脱敏后保留事件本身。
// 「下周三去医院复查」「工资到账了」这类事件本身不剔。
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/u
// 具体病名（事件「去医院复查」不敏感，病名本身敏感）。
const DISEASE = /糖尿病|高血压|高血脂|抑郁症|焦虑症|躁郁症|双相|精神分裂|哮喘|心脏病|冠心病|肾病|肾炎|肝炎|脂肪肝|甲亢|甲减|痛风|关节炎|胃溃疡|癫痫|帕金森|阿尔茨海默|艾滋病|梅毒|乙肝|丙肝|结核|肿瘤|癌症|白血病|红斑狼疮|强直性脊柱炎|多囊|子宫内膜异位/u
const SENSITIVE_SENTENCE = /密码|验证码|身份证|银行卡|密钥|api[ _-]?key|access[_ -]?token|bearer\s|住址|家住|地址是|病历|诊断(?:为|是|结果)|确诊|患有|用药|服药|剂量|手机号|电话号码/iu
const AMOUNT_VALUE = /(?:\d+(?:\.\d+)?\s*(?:万|千|百|元|块|k|K)?|[一二两三四五六七八九十]+万[一二两三四五六七八九十\d]*|[一二两三四五六七八九十]+千[一二两三四五六七八九十\d]*|五位数|六位数|七位数)/u
const SENSITIVE_AMOUNT = new RegExp('(?:工资|收入|存款|余额|年薪|月薪|到手|税前|税后)[^。！？；\\n]{0,12}' + AMOUNT_VALUE.source, 'u')
// 具体住址：X路Y号 / X小区Y号楼 / 住在…路街巷弄小区（「去望京路逛逛」无门牌不算）。
const ADDRESS_LIKE = /(?:(?:(?![到去在搬从往回])[\u4e00-\u9fa5A-Za-z0-9]){1,12}(?:路|街|巷|弄|大道)\s*\d+\s*号|(?:(?![到去在搬从往回])[\u4e00-\u9fa5A-Za-z0-9]){1,12}小区[^。！？；\n]{0,10}(?:号楼|单元|室|栋)|住在[^。！？；\n]{0,24}(?:路|街|小区|号楼|单元|弄|巷|号)|家住[^。！？；\n]{0,24})/u
const HARD_SENSITIVE_TEXT = /密码|验证码|身份证|银行卡|密钥|api[ _-]?key|access[_ -]?token|bearer\s/iu

export function isSensitiveSentence(sentence) {
  const text = String(sentence || '')
  return SENSITIVE_SENTENCE.test(text) || SENSITIVE_AMOUNT.test(text) || ADDRESS_LIKE.test(text) ||
    EMAIL.test(text) || DISEASE.test(text) ||
    /1[3-9]\d{9}/.test(text.replace(/[\s-]/gu, '')) || /\d{12,}/.test(text.replace(/[\s-]/gu, ''))
}
// 整段文本任一句敏感（速记标记、字段判定用）。
export function hasSensitiveContent(text) {
  const raw = String(text || '')
  if (!raw.trim()) return false
  return (raw.match(/[^。！？；;\n]+[。！？；;]?/gu) || [raw]).some(isSensitiveSentence)
}
export const isHardSensitiveText = text => HARD_SENSITIVE_TEXT.test(String(text || '')) ||
  EMAIL.test(String(text || '')) || ADDRESS_LIKE.test(String(text || ''))

// 硬敏感片段脱敏：凭据值/邮箱/手机号/长数字/具体住址/链接。
// 工资额与病名不在此列（sensitive 标记的 fact 可保留，见整理轮）。
export function redactHardSensitiveText(text) {
  return String(text || '')
    .replace(/https?:\/\/\S+/giu, '[链接]')
    .replace(/(密码|验证码|密钥|api[ _-]?key|access[_ -]?token|token)\s*(?:是|为|[:：=])?\s*[^\s，。！？；;]+/giu, '$1[已隐藏]')
    .replace(new RegExp(EMAIL.source, 'gu'), '[邮箱]')
    .replace(/(住在|家住|地址是|住址是)\s*[^，。！？；;\n]{2,30}/gu, '$1[住址]')
    .replace(/(?:(?![到去在搬从往回])[\u4e00-\u9fa5A-Za-z0-9]){1,12}(?:路|街|巷|弄|大道)\s*\d+\s*号(?:楼)?(?:\s*\d+\s*(?:单元|室))?/gu, '[住址]')
    .replace(/(?:(?![到去在搬从往回])[\u4e00-\u9fa5A-Za-z0-9]){1,12}小区[^，。！？；;\n]{0,12}(?:号楼|单元|室|栋)[^，。！？；;\n]{0,6}/gu, '[住址]')
    .replace(/1[3-9](?:[\s-]?\d){9}/gu, '[手机号]')
    .replace(/\d[\d\s-]{10,}\d/gu, '[数字]')
}

export function redactSensitiveText(text) {
  return redactHardSensitiveText(text)
}

// 证据外发脱敏（P1-3）：整理槽位可接与聊天不同的供应商，证据先脱敏
// 再外发。保留事件本身（「工资[金额]到账」「住在[住址]」「有[某种病]
// 要复查」），只藏具体值：凭据/邮箱/住址/手机号/长数字/工资额/病名/
// 病历用药细节。私密窗与 L3 仍由收集层整段排除。
// amounts=false 仅供 App 确认整理槽位与聊天同一供应商时保留工资额
// （salary factKey 需要具体值）；默认脱敏，换供应商不外发金额。
export function redactEvidenceText(text, { amounts = true } = {}) {
  const base = redactHardSensitiveText(text)
  return (amounts
    ? base.replace(new RegExp('((?:工资|收入|存款|余额|年薪|月薪|到手|税前|税后)[^，。！？；;\\n]{0,8}?)' + AMOUNT_VALUE.source, 'gu'), '$1[金额]')
    : base)
    .replace(new RegExp(DISEASE.source, 'gu'), '[某种病]')
    .replace(/(病历|诊断结果|检查结果|用药|服药|剂量)(?:是|为|[:：])\s*[^，。！？；;\n]{1,30}/gu, '$1[已隐藏]')
    .replace(/\d+(?:\.\d+)?\s*(?:mg|毫克|片|粒|ml|毫升)\b/giu, '[剂量]')
    .replace(/\d{7,}/gu, '[数字]')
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
