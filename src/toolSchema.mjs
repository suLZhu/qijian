// 工具 Schema 规范化层（纯函数，夹具可测）。
//
// 根因（6.46 审查）：
// 1. compactToolSchema 超预算时把嵌套结构压没：facts.items 只剩 {type:'object'}，
//    fact 字段、required、minItems 全丢，模型只能猜参数形状。
// 2. 工具描述在挂载时按 600 字硬截断，latent_append 描述里讲 latent_fact_backfill
//    的部分靠前、讲 facts 必填的部分可能被截掉；且描述引用了本轮根本没挂载的
//    工具，模型据此传 facts:[]。
// 3. 客户端从不规范化模型参数：可选字段的空字符串/空数组/0 原样发给 MCP，
//    新旧兼容字段双填，服务端校验失败后模型同参重发。
// 本层负责：保结构压缩、描述去未挂载引用、参数按 Schema 语义规范化、
// 失败分类与重试决策、规范化签名去重。不生成假数据，不粗暴删有业务含义的空值。

const isObj = v => v && typeof v === 'object' && !Array.isArray(v)
const clip = (s, n) => { const t = String(s ?? ''); return t.length > n ? t.slice(0, n - 1) + '…' : t }

// ── Schema 保结构压缩 ──────────────────────────────────────────────
// 保留 type/required/properties/items/enum/数值与长度约束/组合子；
// 描述按层级裁剪（必填字段给更长额度）；超预算时先砍可选字段描述、
// 再砍可选字段本身，绝不砍必填字段的结构。
function compactNode(node, depth, requiredHere) {
  if (!isObj(node)) return {}
  const out = {}
  if (typeof node.type === 'string') out.type = node.type
  else if (Array.isArray(node.type)) out.type = node.type.filter(t => typeof t === 'string').slice(0, 4)
  if (typeof node.description === 'string' && node.description.trim())
    out.description = clip(node.description.trim(), requiredHere ? 220 : depth === 0 ? 160 : 110)
  if (Array.isArray(node.enum)) out.enum = node.enum.slice(0, 32)
  if (node.const !== undefined) out.const = node.const
  for (const key of ['minItems', 'maxItems', 'minLength', 'maxLength', 'minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum', 'minProperties', 'format', 'pattern', 'default'])
    if (node[key] !== undefined && (typeof node[key] !== 'string' || node[key].length <= 120)) out[key] = node[key]
  const required = Array.isArray(node.required) ? node.required.filter(r => typeof r === 'string') : []
  if (isObj(node.properties)) {
    out.properties = {}
    for (const [name, sub] of Object.entries(node.properties).slice(0, 48))
      out.properties[name] = compactNode(sub, depth + 1, required.includes(name))
    const kept = required.filter(r => r in out.properties)
    if (kept.length) out.required = kept
    if (node.additionalProperties === false) out.additionalProperties = false
    else if (isObj(node.additionalProperties)) out.additionalProperties = compactNode(node.additionalProperties, depth + 1, false)
  } else if (required.length) out.required = required.slice(0, 48)
  if (isObj(node.items)) out.items = compactNode(node.items, depth + 1, requiredHere)
  else if (Array.isArray(node.items)) out.items = node.items.slice(0, 8).map(i => compactNode(i, depth + 1, false))
  for (const key of ['anyOf', 'oneOf', 'allOf'])
    if (Array.isArray(node[key]) && node[key].length)
      out[key] = node[key].slice(0, 6).map(i => compactNode(i, depth + 1, requiredHere))
  if (isObj(node.not)) out.not = compactNode(node.not, depth + 1, false)
  return out
}

export function compactToolSchemaPreserving(schema, maxChars = 6000) {
  const src = isObj(schema) && schema.type === 'object'
    ? schema : { type: 'object', properties: {}, additionalProperties: true }
  let out = compactNode(src, 0, true)
  if (!out.type) out = { type: 'object', ...out }
  if (!isObj(out.properties)) out.properties = {}
  const size = () => JSON.stringify(out).length
  if (size() <= maxChars) return out
  // 第一轮：砍可选字段描述
  const required = new Set(out.required || [])
  for (const [name, sub] of Object.entries(out.properties))
    if (!required.has(name) && isObj(sub)) delete sub.description
  if (size() <= maxChars) return out
  // 第二轮：砍必填字段描述到 80 字（结构不动）
  for (const sub of Object.values(out.properties)) {
    if (isObj(sub) && typeof sub.description === 'string') sub.description = clip(sub.description, 80)
    if (isObj(sub?.items) && isObj(sub.items.properties))
      for (const inner of Object.values(sub.items.properties))
        if (isObj(inner) && typeof inner.description === 'string') inner.description = clip(inner.description, 80)
  }
  if (size() <= maxChars) return out
  // 第三轮：从尾部砍可选字段（必填永不砍）
  const names = Object.keys(out.properties).filter(n => !required.has(n)).reverse()
  for (const name of names) {
    if (size() <= maxChars) break
    delete out.properties[name]
  }
  return out
}

// latent_append 的事实契约写死在栖间侧校验（latentAppendProblem）里，
// 发给模型的 Schema 必须与校验一致，不依赖服务端描述是否被截断、
// 也不依据 latent_fact_backfill 是否挂载来判断 facts 传不传。
export function repairKnownToolSchema(name, schema) {
  const out = isObj(schema) ? JSON.parse(JSON.stringify(schema)) : { type: 'object', properties: {} }
  if (name !== 'latent_append') return out
  out.type = 'object'
  out.properties = isObj(out.properties) ? out.properties : {}
  const facts = isObj(out.properties.facts) ? out.properties.facts : {}
  const items = isObj(facts.items) ? facts.items : {}
  items.type = 'object'
  items.properties = isObj(items.properties) ? items.properties : {}
  if (!isObj(items.properties.fact))
    items.properties.fact = { type: 'string', minLength: 1, description: '一条明确事实（必填）。事实写在这里，不要只填 text。' }
  items.required = [...new Set([...(Array.isArray(items.required) ? items.required : []), 'fact'])]
    .filter(r => r in items.properties)
  facts.type = 'array'
  facts.minItems = Math.max(1, Number(facts.minItems) || 1)
  facts.items = items
  facts.description = '必填，非空数组：每项用 fact 字段写一条明确事实。没有要记的事实就不要调用本工具，不要传空数组。'
    + (typeof facts.description === 'string' && facts.description.trim() ? ' ' + clip(facts.description.trim(), 160) : '')
  out.properties.facts = facts
  out.required = [...new Set([...(Array.isArray(out.required) ? out.required : []), 'facts'])]
  return out
}

// ── 描述整理：去掉引用未挂载工具的句子，必填契约句优先保留 ──────────
const TOOL_NAME_RE = /\b[a-z][a-z0-9]*(?:_[a-z0-9]+){1,}\b/g
export function summarizeToolDescription(description, { mountedNames = [], toolName = '', maxChars = 900 } = {}) {
  const mounted = new Set(mountedNames)
  const raw = String(description || '').trim()
  const sentences = raw.split(/(?<=[。；;\n])\s*/).map(s => s.trim()).filter(Boolean)
  const kept = sentences.filter(sentence => {
    const refs = sentence.match(TOOL_NAME_RE) || []
    // 引用了本轮没挂载的工具（且不是自己）的句子会误导模型按不存在的
    // 工具组织参数（latent_fact_backfill 事件），整句去掉。
    return !refs.some(ref => ref !== toolName && !mounted.has(ref))
  })
  let text = kept.join('')
  if (text.length > maxChars) {
    const priority = kept.filter(s => /必须|必填|required|facts|不要|禁止|只能|至少/.test(s))
    const head = kept.slice(0, 2)
    const picked = []
    for (const s of [...head, ...priority, ...kept]) {
      if (picked.includes(s)) continue
      if (picked.join('').length + s.length > maxChars) continue
      picked.push(s)
    }
    text = picked.join('') || clip(text, maxChars)
  }
  if (toolName === 'latent_append')
    text = '写入长期记忆。facts 必填且非空，每项用 fact 字段写明确事实；没有值得长期记的事就不要调用，不要传 facts:[]。' + text
  return clip(text, maxChars + 120)
}

// ── 参数规范化 ────────────────────────────────────────────────────
// 已知新旧兼容字段对：只保留一个（Schema 声明顺序靠前者优先），
// 不强制双填；两边都有值且冲突时保留 Schema 靠前者并记 note。
const ALIAS_PAIRS = [
  ['episode_id', 'episodeId'], ['record_id', 'recordId'], ['context_refs', 'contextRefs'],
  ['session_id', 'sessionId'], ['message_id', 'messageId'], ['window', 'windowSize'],
]
const CLEAR_RE = /清空|清除|clear|empty (?:array|list) to/i

function isEmptyPlaceholder(value, prop) {
  if (value === null || value === undefined) return true
  if (typeof value === 'string' && value.trim() === '') return true
  if (Array.isArray(value) && value.length === 0) return !CLEAR_RE.test(String(prop?.description || ''))
  if (isObj(value) && Object.keys(value).length === 0) return true
  if (value === 0 && isObj(prop)) {
    // 0 只在明显是占位时去掉：Schema 要求 >0、枚举不含 0、或有非零默认值
    if (typeof prop.minimum === 'number' && prop.minimum > 0) return true
    if (typeof prop.exclusiveMinimum === 'number' && prop.exclusiveMinimum >= 0) return true
    if (Array.isArray(prop.enum) && !prop.enum.includes(0)) return true
  }
  if (typeof value === 'string' && Array.isArray(prop?.enum) && value !== '' && !prop.enum.includes(value)) return false
  return false
}

function normalizeValue(value, prop, path, notes) {
  if (Array.isArray(value)) {
    const itemProp = isObj(prop?.items) ? prop.items : null
    return value.map((row, i) => normalizeValue(row, itemProp, path + '[' + i + ']', notes))
  }
  if (isObj(value)) {
    const props = isObj(prop?.properties) ? prop.properties : {}
    const required = new Set(Array.isArray(prop?.required) ? prop.required : [])
    const out = {}
    for (const [key, row] of Object.entries(value)) {
      const sub = props[key]
      if (!required.has(key) && isEmptyPlaceholder(row, sub)) {
        notes.push({ path: path ? path + '.' + key : key, action: 'drop-empty-optional' })
        continue
      }
      out[key] = normalizeValue(row, sub, path ? path + '.' + key : key, notes)
    }
    return out
  }
  return value
}

export function normalizeToolArguments(args, schema) {
  const notes = []
  const input = isObj(args) ? args : {}
  const props = isObj(schema?.properties) ? schema.properties : {}
  const required = new Set(Array.isArray(schema?.required) ? schema.required : [])
  const out = {}
  for (const [key, value] of Object.entries(input)) {
    if (!required.has(key) && isEmptyPlaceholder(value, props[key])) {
      notes.push({ path: key, action: 'drop-empty-optional' })
      continue
    }
    out[key] = normalizeValue(value, props[key], key, notes)
  }
  // 新旧兼容字段去重：不双填
  for (const [a, b] of ALIAS_PAIRS) {
    if (!(a in out) || !(b in out)) continue
    const order = Object.keys(props)
    const keep = order.includes(a) && order.includes(b)
      ? (order.indexOf(a) <= order.indexOf(b) ? a : b)
      : order.includes(a) ? a : order.includes(b) ? b : a
    const drop = keep === a ? b : a
    const conflict = JSON.stringify(out[a]) !== JSON.stringify(out[b])
    delete out[drop]
    notes.push({ path: drop, action: conflict ? 'drop-alias-conflict' : 'drop-alias-duplicate', kept: keep })
  }
  return { args: out, notes }
}

// 必填校验（客户端先拦，错误信息明确到字段；不自动补空值蒙混）
export function requiredArgumentProblem(args, schema, toolName = '') {
  const required = Array.isArray(schema?.required) ? schema.required : []
  const missing = []
  for (const key of required) {
    const value = args?.[key]
    const prop = schema?.properties?.[key]
    if (value === undefined || value === null
      || (typeof value === 'string' && !value.trim())
      || (Array.isArray(value) && value.length < Math.max(1, Number(prop?.minItems) || 1)))
      missing.push(key)
  }
  if (!missing.length) return ''
  return '未执行：' + (toolName ? toolName + ' ' : '') + '缺少必填参数 ' + missing.join('、')
    + '。有明确依据时修正后只重试一次，不要重复提交同一错误参数，也不要用空字符串/空数组/0 占位。'
}

// ── 失败分类与重试决策 ────────────────────────────────────────────
export function classifyToolFailure(message, status) {
  const text = String(message || '')
  const code = Number(status) || Number(text.match(/\bHTTP (\d{3})\b/)?.[1]) || 0
  if (/未写入|缺少必填|必须是非空|参数无效|不是合法 JSON|必须是 JSON 对象|校验失败|invalid (?:argument|parameter)|validation|required (?:field|parameter)/i.test(text) || code === 400 || code === 422)
    return 'validation'
  if (/未开放|没有绑定|不属于当前|权限|禁止|拒绝调用|unauthorized|forbidden|permission/i.test(text) || code === 401 || code === 403)
    return 'permission'
  if (/工具不存在|未启用这个工具|not found|unknown tool|no such tool/i.test(text) || code === 404)
    return 'not_found'
  if (/超时|timed?\s?out|timeout|deadline/i.test(text) || code === 408 || code === 504)
    return 'timeout_unknown'
  if (/Failed to fetch|network|网络|连接失败|ECONN|socket/i.test(text))
    return 'network'
  if (code >= 500 || /暂时|稍后重试|unavailable|overloaded|rate limit|429/i.test(text) || code === 429)
    return 'server_transient'
  return 'unknown'
}

const WRITE_NAME_RE = /(?:^|_)(?:append|create|update|delete|remove|write|send|save|set|add|archive|rollback|supersede|correct|cleanup|close|publish|post|reply|exec|apply|mount|lock|unlock)(?:_|$)/i
export const isWriteToolName = name => WRITE_NAME_RE.test(String(name || ''))

// 返回 {retry:'corrected_once'|'same_once'|'never'|'check_status_first', stopTool:boolean, note}
export function toolFailurePolicy({ kind, toolName = '', validationFailures = 0, transientFailures = 0 }) {
  const write = isWriteToolName(toolName)
  switch (kind) {
    case 'validation':
      return validationFailures >= 2
        ? { retry: 'never', stopTool: true, note: '参数校验已失败两次，本轮停用该工具，不要再调用；如实告诉用户没做成。' }
        : { retry: 'corrected_once', stopTool: false, note: '参数校验失败：只有能明确修正时才改参数重试一次，禁止原样重发。' }
    case 'permission':
    case 'not_found':
      return { retry: 'never', stopTool: true, note: '权限不足或工具不存在，本轮不要再调用该工具，也不要声称已完成。' }
    case 'timeout_unknown':
      return write
        ? { retry: 'check_status_first', stopTool: true, note: '写入结果未知：可能已经写入。先用只读方式确认状态，不要直接重发写入，避免重复。' }
        : { retry: 'same_once', stopTool: false, note: '读取超时，可稍后重试一次；仍失败就用已有信息回答。' }
    case 'network':
    case 'server_transient':
      if (write) return { retry: 'check_status_first', stopTool: transientFailures >= 1, note: '写入遇到网络/服务端问题，结果可能未知：先确认状态再决定，不要盲目重发。' }
      return transientFailures >= 1
        ? { retry: 'never', stopTool: true, note: '服务暂时不可用且已重试过，本轮停用该工具，用已有信息回答。' }
        : { retry: 'same_once', stopTool: false, note: '服务暂时不可用，可重试一次。' }
    default:
      return { retry: 'never', stopTool: false, note: '工具失败，不要原样重复调用；用已有信息继续回答，如实说明没做成。' }
  }
}

// 规范化签名：键序无关，供同轮去重
export function toolCallSignature(name, args) {
  const stable = value => {
    if (Array.isArray(value)) return value.map(stable)
    if (isObj(value)) return Object.fromEntries(Object.keys(value).sort().map(k => [k, stable(value[k])]))
    return value
  }
  return String(name || '') + '\0' + JSON.stringify(stable(args ?? {}))
}

// 工具按需使用总则：治过度触发，不取消主动记忆/自主生活。
export const TOOL_USE_GUIDANCE = '工具按需使用，不是每轮流程：普通闲聊可以直接回复，不必调任何工具；上下文里已有的信息不重复检索，确实缺与回复有关的旧信息才查。长期记忆值得写才写（明确要求记住、长期重要的事件/约定/承诺、稳定的偏好、关系边界与身份、实质变化），闲聊、临时情绪、语气玩笑、称呼和未定设想不写，同话题合并成一条。提到人名、日期、称呼本身不触发查写。世界书工具只在要管理设定/习惯时用，不是每轮必经。工具失败不代表成功，不要伪装完成，也不要原样重复失败调用。'
