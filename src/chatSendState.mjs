// 发送状态机收尾（2026-12-24 真机 bug：回复已完整发完，输入框仍是
// 停止方块、发不了下一条）。
//
// 根因形态：模型正文与 finish_reason 都已到达，但 [DONE] / 关流迟迟
// 不来——中转站保活 ping、代理不关 socket、原生桥 done 事件丢失。
// 原读流只认 [DONE]/EOF，且 90s idle 超时每收到一个 chunk（含 ping）
// 就重置，于是 busy 可以被无限吊住。
//
// 本追踪器把 finish_reason 当终止信号：
//  - finish 后给 usage 帧留一个短宽限（OpenAI 顺序：finish 帧 →
//    usage 帧 → [DONE]）；无工具参与时 usage 一到立即结束。
//  - 宽限是绝对截止时间：保活 ping / 空帧不续命，到期即结束本轮。
//  - finish 后若仍有正文/思考/工具增量（个别网关顺序异常），顺延
//    宽限，不截断尾部；增量停了之后照样到期收尾。
// P2-6 残留收口：
//  - (a) finish 后真增量顺延有总截止（finish 起算 maxTailMs），
//    网关每 <3s 发一帧真增量也吊不过总截止；全轮增量字符有
//    上限（正文+思考+工具参数），无 finish 的无限流同样被截
//    并明示（capped），answer 不再无界涨内存/busy 无限。
//  - (b) finish+usage 已到但工具尾巴在 usage 之后到（网关顺序
//    异常）：只在工具调用可证明不完整时（参数 JSON 未闭合、
//    缺 id/名字，或 finish=tool_calls 却还没收到任何调用）才留
//    短工具尾巴宽限吃完尾部增量，仍受总截止封顶；已收到的
//    工具调用全部完整（id/名字齐、参数可解析）时 usage 一到
//    立即结束，不再每轮工具轮无谓多等 1s。尾巴增量把参数
//    补完整的那一帧同样立即结束。
// 未 finish 时不干预原有 idle 超时（字符上限除外），流中断仍
// 按失败处理。

export const STREAM_FINISH_GRACE_MS = 3000

export function assertToolArgsWithinCap(tools, maxChars = STREAM_MAX_DELTA_CHARS) {
  const cap = Math.max(1, Number(maxChars) || STREAM_MAX_DELTA_CHARS)
  if (toolArgsChars(tools) > cap) {
    throw new Error('工具参数超过单轮上限（' + cap + ' 字），已停止接收；本轮工具调用未执行，可缩小任务后重试。')
  }
}

// finish 后真增量尾巴的总截止：正常尾巴是几帧的事，30s 足够
// 吃完顺序异常的尾部，又保证 busy 最迟半分钟复位。
export const STREAM_FINISH_MAX_TAIL_MS = 30000
// usage 后等工具尾巴的宽限：尾巴帧应紧随 usage，1s 足够；
// [DONE] 先到则不等满。
export const STREAM_TOOL_TAIL_GRACE_MS = 1000
// 单轮增量字符上限（正文+思考+工具名/参数/id）：正常长回复与
// 大组件 HTML 远低于此；超限说明上游在无限吐字，截断并明示
// 未完成，不让 answer 无界增长把页面拖死。
export const STREAM_MAX_DELTA_CHARS = 2000000

// 工具参数累积上限（P2-6 残留）：转换层（订阅 Anthropic/
// Responses、Gemini）与 sink 侧共用同一口径——全部工具调用的
// id+名字+参数字符总和不得越单轮上限，越限明示报错停止接收，
// 不静默截断参数（截断的参数执行起来比报错更危险）。
export function toolArgsChars(tools) {
  let chars = 0
  for (const tool of Array.isArray(tools) ? tools : []) {
    if (typeof tool?.id === 'string') chars += tool.id.length
    if (typeof tool?.name === 'string') chars += tool.name.length
    if (typeof tool?.args === 'string') chars += tool.args.length
  }
  return chars
}

// 递归计数字符串载荷：数组形态 content（[{type:'text',text}]、
// [{type:'input_audio',input_audio:{data}}]）、audio delta
// （{data,transcript}）、refusal 等都计入单轮上限。此前只数
// 字符串形态，数组/audio 无限吐时上限形同虚设，只剩单行
// buffer 封顶兜底。depth 封顶防畸形嵌套把计数本身拖死；
// 超深部分按「有增量」处理并计一个哨兵量，不静默放行。
function payloadChars(value, depth = 0) {
  if (typeof value === 'string') return value.length
  if (!value || typeof value !== 'object') return 0
  if (depth > 6) return 1
  let chars = 0
  if (Array.isArray(value)) {
    for (const item of value) chars += payloadChars(item, depth + 1)
    return chars
  }
  for (const [key, item] of Object.entries(value)) {
    // type/role/format 等枚举字段不是载荷，不计数也不算增量。
    if (key === 'type' || key === 'role' || key === 'format') continue
    chars += payloadChars(item, depth + 1)
  }
  return chars
}

function deltaCharsOf(chunk, toolFragments) {
  const choices = Array.isArray(chunk?.choices) ? chunk.choices : []
  let chars = 0
  let hasDelta = false
  let hasToolDelta = false
  choices.forEach((choice, choiceIndex) => {
    const delta = choice?.delta || choice?.message || {}
    for (const field of ['content', 'reasoning_content', 'reasoning', 'refusal', 'audio']) {
      const fieldChars = payloadChars(delta[field])
      if (fieldChars) { chars += fieldChars; hasDelta = true }
    }
    const calls = []
    if (Array.isArray(delta.tool_calls)) calls.push(...delta.tool_calls)
    // 旧形态 function_call 单调用增量同口径计数与完整性判定。
    if (delta.function_call && typeof delta.function_call === 'object') {
      calls.push({ index: 0, id: delta.function_call.id, function: delta.function_call })
    }
    for (const call of calls) {
      hasDelta = true
      hasToolDelta = true
      const key = choiceIndex + ':' + (Number.isInteger(call?.index) ? call.index : 0)
      const fragment = toolFragments.get(key) || { id: '', name: '', args: '' }
      if (typeof call?.id === 'string' && call.id) { chars += call.id.length; fragment.id += call.id }
      const fn = call?.function || {}
      if (typeof fn.name === 'string' && fn.name) { chars += fn.name.length; fragment.name += fn.name }
      if (typeof fn.arguments === 'string' && fn.arguments) {
        chars += fn.arguments.length
        // 完整性判定只需存到上限为止，超限本轮反正 capped 收尾。
        if (fragment.args.length <= STREAM_MAX_DELTA_CHARS) fragment.args = (fragment.args + fn.arguments).slice(0, STREAM_MAX_DELTA_CHARS + 1)
      } else if (fn.arguments && typeof fn.arguments === 'object') {
        // 个别网关直接给对象形态参数：按序列化长度计数，整份替换。
        let serialized = ''
        try { serialized = JSON.stringify(fn.arguments) || '' } catch { serialized = '' }
        chars += serialized.length
        if (serialized) fragment.args = serialized
      }
      toolFragments.set(key, fragment)
    }
  })
  return { chars, hasDelta, hasToolDelta }
}

// 已收到的工具调用是否可证明完整：id/名字齐（App 派发前提），
// 参数为空（无参工具按 {}）或可解析 JSON。任一不完整都可能
// 还有尾巴在 usage 之后，值得等短宽限；全部完整则尾巴只能
// 是新调用/破坏已闭合参数，不为它每轮多等。
function toolFragmentsComplete(toolFragments) {
  if (!toolFragments.size) return false
  for (const fragment of toolFragments.values()) {
    if (!fragment.id || !fragment.name) return false
    const args = fragment.args.trim()
    if (!args) continue
    try { JSON.parse(args) } catch { return false }
  }
  return true
}

function chunkFinishReason(chunk) {
  const choices = Array.isArray(chunk?.choices) ? chunk.choices : []
  for (const choice of choices) {
    const finish = choice?.finish_reason ?? choice?.finishReason
    if (typeof finish === 'string' && finish) return finish
  }
  return ''
}

export function createChatStreamEndTracker({
  graceMs = STREAM_FINISH_GRACE_MS,
  maxTailMs = STREAM_FINISH_MAX_TAIL_MS,
  toolTailGraceMs = STREAM_TOOL_TAIL_GRACE_MS,
  maxDeltaChars = STREAM_MAX_DELTA_CHARS,
  now = Date.now,
} = {}) {
  const grace = Math.max(1, Number(graceMs) || STREAM_FINISH_GRACE_MS)
  const maxTail = Math.max(grace, Number(maxTailMs) || STREAM_FINISH_MAX_TAIL_MS)
  const toolTailGrace = Math.max(1, Number(toolTailGraceMs) || STREAM_TOOL_TAIL_GRACE_MS)
  const charCap = Math.max(1, Number(maxDeltaChars) || STREAM_MAX_DELTA_CHARS)
  let finishReason = ''
  let finishAt = 0
  let deadline = 0
  let usageSeen = false
  let sawToolDelta = false
  let deltaChars = 0
  let capped = false
  let toolTailWaitArmed = false
  const toolFragments = new Map()
  const tailDeadline = () => finishAt + maxTail
  return {
    get finished() { return Boolean(finishReason) },
    get finishReason() { return finishReason },
    // 超字符上限被截：调用方必须明示未完成，不冒充完整回复。
    get capped() { return capped },
    get deltaChars() { return deltaChars },
    // 记录一帧已解析的 chunk；返回 true 表示本轮流应立即结束。
    noteChunk(chunk) {
      if (!chunk || typeof chunk !== 'object') return false
      const at = now()
      const { chars, hasDelta, hasToolDelta } = deltaCharsOf(chunk, toolFragments)
      deltaChars += chars
      if (hasToolDelta) sawToolDelta = true
      if (deltaChars > charCap) { capped = true; return true }
      const finish = chunkFinishReason(chunk)
      const hasUsage = Boolean(chunk.usage && typeof chunk.usage === 'object')
      if (hasUsage) usageSeen = true
      if (finish && !finishReason) {
        finishReason = finish
        finishAt = at
        deadline = Math.min(at + grace, tailDeadline())
      } else if (finishReason && hasDelta) {
        // finish 后还有真增量：顺延宽限吃完尾部，但不越总截止。
        deadline = Math.min(Math.max(deadline, at + grace), tailDeadline())
      }
      if (finishReason && usageSeen) {
        const toolInvolved = sawToolDelta || finishReason === 'tool_calls'
        if (!toolInvolved) return true
        // 工具调用已全部完整：不等尾巴，立即结束（省每轮 1s）。
        if (toolFragmentsComplete(toolFragments)) return true
        // 可证明不完整（参数未闭合/缺 id/名字/调用还没到）才
        // 留短宽限等尾巴；尾巴增量按真增量规则顺延（总截止
        // 封顶），补完整的那一帧走上面立即结束。
        if (!hasDelta && !toolTailWaitArmed) {
          toolTailWaitArmed = true
          deadline = Math.min(at + toolTailGrace, tailDeadline())
        }
      }
      return false
    },
    // finish 宽限/总截止是否已到期（ping 不续命，绝对截止判断）。
    expired() {
      return Boolean(finishReason) && now() >= deadline
    },
    // 下一次 read 的 idle 预算：未 finish 用原预算；已 finish 被
    // 绝对截止时间（含总截止）封顶，ping/真增量都拖不过去。
    idleBudgetMs(defaultMs) {
      const fallback = Math.max(0, Number(defaultMs) || 0)
      if (!finishReason) return fallback
      return Math.min(fallback, Math.max(0, deadline - now()))
    },
  }
}

// 流后管线超时（P2-6c）：语音合成/生图/工具执行挂死时 busy 停在
// 输出中。给管线一个总超时：到期 abort 传给管线的 signal（fetch
// 真取消），且 race 拒绝调用方——管线若无视 abort 信号继续挂，
// 调用方也按时拿到超时错误走既有失败收尾复位 busy；迟到结果
// 被丢弃，不再写回已收尾的回合。用户主动停止（signal abort）
// 原样透传，不冒充超时。
export async function runWithPipelineTimeout(run, { timeoutMs, signal, label = '操作', setTimeoutImpl = setTimeout, clearTimeoutImpl = clearTimeout } = {}) {
  const budget = Math.max(1, Number(timeoutMs) || 0)
  signal?.throwIfAborted()
  const controller = new AbortController()
  const forwardAbort = () => controller.abort(signal?.reason)
  signal?.addEventListener?.('abort', forwardAbort, { once: true })
  let timer
  let rejectOnCallerAbort
  try {
    return await Promise.race([
      Promise.resolve().then(() => run(controller.signal)),
      // 调用方停止也 race：管线若在 abort 后才挂监听/无视信号，
      // 调用方仍立即拿到停止原因，不等超时。
      new Promise((_, reject) => {
        rejectOnCallerAbort = () => reject(signal?.reason)
        signal?.addEventListener?.('abort', rejectOnCallerAbort, { once: true })
      }),
      new Promise((_, reject) => {
        timer = setTimeoutImpl(() => {
          const error = new Error(label + '超时（' + Math.round(budget / 1000) + ' 秒），已停止等待')
          error.code = 'pipeline-timeout'
          controller.abort(error)
          reject(error)
        }, budget)
      }),
    ])
  } finally {
    clearTimeoutImpl(timer)
    signal?.removeEventListener?.('abort', forwardAbort)
    if (rejectOnCallerAbort) signal?.removeEventListener?.('abort', rejectOnCallerAbort)
  }
}

// MCP 长工具超时（P2-6 残留）：默认 180s 硬顶会截断合法长工具，
// 改为可配置 + 明示。配置来源按优先级：工具自身元数据 →
// MCP 服务（连接）元数据 → 本机覆盖（App 读 localStorage
// ai-home.mcpToolTimeoutMs / ai-home.mcpToolTimeoutMs.<连接id>）
// → 默认 180s。只认显式字段名 timeoutMs / timeout_ms（毫秒）
// 与 timeoutSeconds / timeout_seconds（秒），不猜裸 timeout
// 的单位。钳制 [5s, 30min]：配错不至于秒杀工具，也不至于
// 把 busy 吊到不可收拾；超时仍走 race 复位，不卡死。
export const MCP_TOOL_TIMEOUT_DEFAULT_MS = 180000
export const MCP_TOOL_TIMEOUT_MIN_MS = 5000
export const MCP_TOOL_TIMEOUT_MAX_MS = 1800000
export function resolveMcpToolTimeoutMs(...candidates) {
  for (const candidate of candidates) {
    let value = NaN
    if (typeof candidate === 'number' || typeof candidate === 'string') {
      value = Number(candidate)
    } else if (candidate && typeof candidate === 'object') {
      if (candidate.timeoutMs != null) value = Number(candidate.timeoutMs)
      else if (candidate.timeout_ms != null) value = Number(candidate.timeout_ms)
      else if (candidate.timeoutSeconds != null) value = Number(candidate.timeoutSeconds) * 1000
      else if (candidate.timeout_seconds != null) value = Number(candidate.timeout_seconds) * 1000
    }
    if (Number.isFinite(value) && value > 0) {
      return Math.min(MCP_TOOL_TIMEOUT_MAX_MS, Math.max(MCP_TOOL_TIMEOUT_MIN_MS, Math.round(value)))
    }
  }
  return MCP_TOOL_TIMEOUT_DEFAULT_MS
}

// busy 兜底复位的所有权判定：send() 在 try 之前就置 busy（气泡上屏、
// 记忆召回等前置阶段），try 前抛错时 finally 不跑，busy 永不复位。
// 包装层只在本回合确实置过 busy 时兜底：
//  - 入口时 scope 已 busy（后台自主回合/上一回合占用）→ 不是本回合的，
//    本回合 noop 或抛错都不许清别人的 busy；
//  - 抛错时 abort 条目已不在 → finally 已正常复位，不重复清，更不能
//    清掉紧接着自动补发开始的下一回合。
export function shouldResetStuckSend({ wasBusyAtEntry, hasAbortEntry } = {}) {
  return !wasBusyAtEntry && Boolean(hasAbortEntry)
}
