// 备份恢复全局写闸：恢复全程（读当前→合并/替换→落盘→回滚）期间，
// 脉冲/工作流/追问/查岗/流式落盘/镜像 flush/快照保存等其他写者一律
// 被拦——排队重试（App 层 pending 保留）或明示拒绝（存储层抛错进
// 诊断），绝不静默丢、绝不把恢复前状态写回覆盖恢复结果拼代。
// 恢复自身写入走 restoreBypass 显式通道；闸在 finally 必释放，
// 失败/中断/抛错都不留死闸。
let depth = 0
let startedAt = 0
let gateReason = ''

export function acquireRestoreWriteGate(reason = '备份恢复') {
  depth += 1
  if (depth === 1) { startedAt = Date.now(); gateReason = String(reason || '备份恢复') }
  let released = false
  return function releaseRestoreWriteGate() {
    if (released) return
    released = true
    depth = Math.max(0, depth - 1)
    if (!depth) { startedAt = 0; gateReason = '' }
  }
}

export function isRestoreWriteGateActive() { return depth > 0 }

export function restoreWriteGateInfo() {
  return { active: depth > 0, depth, startedAt, reason: gateReason }
}

export function restoreWriteGateError(action = '写入') {
  const error = new Error(gateReason + '进行中，' + action + '已被写闸拒绝（未静默丢弃）：恢复完成并刷新后请重试，恢复前状态不会写回覆盖恢复结果')
  error.code = 'RESTORE_WRITE_GATE'
  return error
}

export function assertNoRestoreWriteGate(action = '写入') {
  if (depth > 0) throw restoreWriteGateError(action)
}
