/**
 * 单次用户消息的工具执行预算。
 * roundLimit 是模型请求轮次；maxCalls 是实际工具调用次数，两者不是同一个量。
 * 工具调用计数在执行前完成，同一轮返回多项调用也不能绕过上限。
 */
export function createToolExecutionBudget({ roundLimit = 10, maxCalls = 64 } = {}) {
  const rounds = Number(roundLimit)
  const calls = Number(maxCalls)
  if (!Number.isInteger(rounds) || rounds < 1 || rounds > 40) throw new RangeError('工具轮数必须为 1～40')
  if (!Number.isInteger(calls) || calls < 1 || calls > 64) throw new RangeError('工具调用次数必须为 1～64')
  let executedCalls = 0
  let discoveryRounds = 0
  return {
    roundLimit: rounds,
    maxCalls: calls,
    get executedCalls() { return executedCalls },
    get turnRoundLimit() { return rounds + discoveryRounds },
    // Refund only a request containing exclusively successful discovery progress.
    // Actual dispatch count and actual-tool rounds are unchanged; a malicious model
    // cannot use discovery as an unlimited extra-request oracle.
    extendForMetadataRound(progress) {
      // 与发现入口元数据预算对齐（P1-6）：上限内大定义约 46 页，
      // 发现轮次上限须够读完，否则查得到读不完执行不了。
      if (!progress || discoveryRounds >= 72) return false
      discoveryRounds++
      return true
    },
    tryStartTool() {
      if (executedCalls >= calls) return false
      executedCalls++
      return true
    },
    isLastRound(roundIndex) { return roundIndex + 1 >= rounds + discoveryRounds },
  }
}

// own-time 探索（逛论坛发帖回帖）一轮要读帖、判断、再操作，普通聊天的
// 轮数不够逛完；定时任务回合至少 30 轮，用户设置更高则跟随设置。
export function ownTimeRoundLimit(pref) {
  const n = Number(pref)
  return Math.min(40, Math.max(30, Number.isInteger(n) ? n : 0))
}
