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
//    异常）：本轮出现过工具调用或 finish_reason=tool_calls 时，
//    usage 不立即结束，留一个短工具尾巴宽限吃完尾部增量，
//    仍受总截止封顶；[DONE] 正常到达时照常立即结束，不白等。
// 未 finish 时不干预原有 idle 超时（字符上限除外），流中断仍
// 按失败处理。

export const STREAM_FINISH_GRACE_MS = 3000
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

function deltaCharsOf(chunk) {
  const choices = Array.isArray(chunk?.choices) ? chunk.choices : []
  let chars = 0
  let hasDelta = false
  let hasToolDelta = false
  for (const choice of choices) {
    const delta = choice?.delta || choice?.message || {}
    for (const field of ['content', 'reasoning_content', 'reasoning']) {
      if (typeof delta[field] === 'string' && delta[field]) {
        chars += delta[field].length
        hasDelta = true
      }
    }
    if (Array.isArray(delta.tool_calls)) {
      for (const call of delta.tool_calls) {
        hasDelta = true
        hasToolDelta = true
        if (typeof call?.id === 'string') chars += call.id.length
        if (typeof call?.function?.name === 'string') chars += call.function.name.length
        if (typeof call?.function?.arguments === 'string') chars += call.function.arguments.length
      }
    }
  }
  return { chars, hasDelta, hasToolDelta }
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
      const { chars, hasDelta, hasToolDelta } = deltaCharsOf(chunk)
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
        // usage 后可能还有工具尾巴：只留短宽限等尾巴（不必等满
        // finish 宽限），尾巴增量到达会按真增量规则顺延（总
        // 截止封顶）；无尾巴则宽限到期收尾，不截工具参数。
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
export async function runWithPipelineTimeout(run, { timeoutMs, signal, label = '操作' } = {}) {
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
        timer = setTimeout(() => {
          const error = new Error(label + '超时（' + Math.round(budget / 1000) + ' 秒），已停止等待')
          error.code = 'pipeline-timeout'
          controller.abort(error)
          reject(error)
        }, budget)
      }),
    ])
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener?.('abort', forwardAbort)
    if (rejectOnCallerAbort) signal?.removeEventListener?.('abort', rejectOnCallerAbort)
  }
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
