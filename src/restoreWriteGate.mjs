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

// 恢复 journal（P1 防拼代）：恢复跨多个存储（附件/记忆/梦记/情绪/
// 相册/镜像/聊天/轻字段）顺序落盘，进程在中途被杀时各存储停在不同
// 代。恢复开始（第一次改动前）先把 journal 落 localStorage，成功
// 提交或回滚完整结束才清除；重启后 journal 还在 = 上次恢复未完成、
// 数据可能拼代——存储层据此明示并拒绝普通写入/备份导出（恢复自身
// bypass 通道除外），直到重新完成一次恢复，不让新旧两代继续拼着写。
// journal 是本机内部键，不进备份（backups EXCLUDED_LOCAL_KEYS 登记）。
export const RESTORE_JOURNAL_KEY = 'ai-home.local.restoreJournal.v1'
// 本进程正在进行的恢复 journal id：预热/写闸不把自己的 journal
// 当上一进程残留拦截；重启后为 null，残留 journal 按未完成处理。
let activeRestoreJournalId = null
export function beginRestoreJournal(storage, info = {}) {
  const id = Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10)
  const entry = { id, at: Date.now(), mode: info.mode || 'merge' }
  // journal 落不下去就不开始恢复：没有 journal 的跨存储恢复中途
  // 被杀无从识别拼代，宁可明示中止、原数据未动。
  try { storage.setItem(RESTORE_JOURNAL_KEY, JSON.stringify(entry)) }
  catch (error) { throw new Error('恢复 journal 无法落盘，已中止恢复且未修改本机数据：' + String(error?.message || error), { cause: error }) }
  activeRestoreJournalId = id
  return id
}
export function clearRestoreJournal(storage, id) {
  if (activeRestoreJournalId === id) activeRestoreJournalId = null
  try {
    const current = readRestoreJournal(storage)
    if (!current || current.id === id) storage?.removeItem(RESTORE_JOURNAL_KEY)
  } catch { /* 清不掉时下次恢复覆盖 journal */ }
}
export function readRestoreJournal(storage) {
  try {
    const raw = storage?.getItem(RESTORE_JOURNAL_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' && typeof parsed.id === 'string' ? parsed : { id: 'corrupt', corrupt: true }
  } catch { return { id: 'corrupt', corrupt: true } }
}
// 上一进程遗留的未完成恢复 journal（本进程自己的不算）。
export function leftoverRestoreJournal(storage) {
  const entry = readRestoreJournal(storage)
  if (!entry || entry.id === activeRestoreJournalId) return null
  return entry
}
export function restoreJournalError(action = '写入') {
  const error = new Error('上次备份恢复未完成（进程在恢复中途被结束），本机数据可能处于新旧混合状态，' + action +
    '已被拒绝以免继续拼代：请重新完成一次备份恢复，恢复完成前不要继续写入')
  error.code = 'RESTORE_JOURNAL_LEFTOVER'
  return error
}

// 恢复失败保留 journal 时同进程即禁写（残留 P1）：清 active id 让
// leftover 口径立即认它，不等重启才禁普通写入/备份导出。
export function orphanRestoreJournal() { activeRestoreJournalId = null }
