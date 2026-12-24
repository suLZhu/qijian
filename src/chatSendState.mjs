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
//    usage 帧 → [DONE]）；usage 一到立即结束，不等 [DONE]。
//  - 宽限是绝对截止时间：保活 ping / 空帧不续命，到期即结束本轮。
//  - finish 后若仍有正文/思考/工具增量（个别网关顺序异常），顺延
//    宽限，不截断尾部；增量停了之后照样到期收尾。
// 未 finish 时完全不干预原有 idle 超时，流中断仍按失败处理。

export const STREAM_FINISH_GRACE_MS = 3000

function chunkHasDelta(chunk) {
  const choices = Array.isArray(chunk?.choices) ? chunk.choices : []
  return choices.some(choice => {
    const delta = choice?.delta || choice?.message || {}
    return Boolean(
      (typeof delta.content === 'string' && delta.content) ||
      (typeof delta.reasoning_content === 'string' && delta.reasoning_content) ||
      (typeof delta.reasoning === 'string' && delta.reasoning) ||
      (Array.isArray(delta.tool_calls) && delta.tool_calls.length),
    )
  })
}

function chunkFinishReason(chunk) {
  const choices = Array.isArray(chunk?.choices) ? chunk.choices : []
  for (const choice of choices) {
    const finish = choice?.finish_reason ?? choice?.finishReason
    if (typeof finish === 'string' && finish) return finish
  }
  return ''
}

export function createChatStreamEndTracker({ graceMs = STREAM_FINISH_GRACE_MS, now = Date.now } = {}) {
  const grace = Math.max(1, Number(graceMs) || STREAM_FINISH_GRACE_MS)
  let finishReason = ''
  let deadline = 0
  return {
    get finished() { return Boolean(finishReason) },
    get finishReason() { return finishReason },
    // 记录一帧已解析的 chunk；返回 true 表示本轮流应立即结束
    // （finish 已到且 usage 已到，再等只会等 [DONE]）。
    noteChunk(chunk) {
      if (!chunk || typeof chunk !== 'object') return false
      const finish = chunkFinishReason(chunk)
      const hasDelta = chunkHasDelta(chunk)
      if (finish && !finishReason) {
        finishReason = finish
        deadline = now() + grace
      } else if (finishReason && hasDelta) {
        // finish 后还有真增量：顺延宽限吃完尾部，增量停了自然到期。
        deadline = Math.max(deadline, now() + grace)
      }
      if (finishReason && chunk.usage && typeof chunk.usage === 'object') return true
      return false
    },
    // finish 宽限是否已到期（保活 ping 不续命，靠绝对截止时间判断）。
    expired() {
      return Boolean(finishReason) && now() >= deadline
    },
    // 下一次 read 的 idle 预算：未 finish 用原预算；已 finish 被
    // 绝对截止时间封顶，ping 再勤也拖不过截止点。
    idleBudgetMs(defaultMs) {
      const fallback = Math.max(0, Number(defaultMs) || 0)
      if (!finishReason) return fallback
      return Math.min(fallback, Math.max(0, deadline - now()))
    },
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
