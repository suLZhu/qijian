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

// 恢复已提交、等刷新窗口（P1）：executeBackupRestore 成功落盘后、
// 页面 reload 前（正常 800ms，reload 卡顿时更久），本页内存里仍是
// 恢复前状态。闸在恢复结束时释放，排队的镜像 flush/快照保存/token
// 账本 flush 若此时落盘会把恢复前状态写回拼代。故成功提交即立
// committed 标记（内存态，reload 后新页模块重建自动清零、新页状态
// 已是恢复数据照常写）；恢复失败不立标记，回滚后的当前状态照常
// 落盘，不误丢 pending。标记立起后本页一切非 bypass 写入拒绝并
// 明示，直到刷新。
let committedAwaitingReload = false
export function markRestoreCommittedAwaitingReload() { committedAwaitingReload = true }
export function isRestoreCommittedAwaitingReload() { return committedAwaitingReload }
export function clearRestoreCommittedForTests() { committedAwaitingReload = false }
export function restoreCommittedError(action = '写入') {
  const error = new Error('备份恢复已完成、正在刷新，' + action +
    '已被拒绝（恢复前状态不写回覆盖恢复结果）：刷新后以恢复数据为准，如未自动刷新请手动刷新')
  error.code = 'RESTORE_COMMITTED_AWAITING_RELOAD'
  return error
}
