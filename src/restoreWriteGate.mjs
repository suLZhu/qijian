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
// 本进程 begin 时的上下文：scope（full/partial）与被接管的残留
// journal 原文。clear 据此决定删 journal、恢复残留还是保留残留，
// 小恢复成功绝不洗白当初拼代的 journal（rescan P1-5）。
const journalContexts = new Map()
export function beginRestoreJournal(storage, info = {}) {
  // 并发恢复互踩（rescan P2）：本进程已有恢复在跑时第二次 begin
  // 明示拒绝，不覆盖对方 journal。
  if (activeRestoreJournalId)
    throw new Error('已有备份恢复正在进行，已拒绝并发恢复以免 journal 互踩；请等当前恢复完成')
  const scope = info.scope === 'partial' ? 'partial' : 'full'
  const leftoverRaw = (() => { try { return storage?.getItem(RESTORE_JOURNAL_KEY) ?? null } catch { return null } })()
  const leftover = leftoverRaw ? readRestoreJournal(storage) : null
  if (leftover && scope === 'partial') {
    // 小恢复（分类/按助手）不覆盖残留 journal：原条目原样保留，
    // 只在 partialAttempts 里记一笔本次尝试；成功/失败后 clear
    // 都不清 journal——它没恢复当初拼代的存储。
    const attemptId = Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10)
    const entry = { ...leftover, partialAttempts: [...(Array.isArray(leftover.partialAttempts) ? leftover.partialAttempts : []),
      { id: attemptId, at: Date.now(), mode: info.mode || 'merge' }].slice(-5) }
    try { storage.setItem(RESTORE_JOURNAL_KEY, JSON.stringify(entry)) }
    catch (error) { throw new Error('恢复 journal 无法落盘，已中止恢复且未修改本机数据：' + String(error?.message || error), { cause: error }) }
    journalContexts.set(attemptId, { scope, leftoverRaw })
    activeRestoreJournalId = attemptId
    return attemptId
  }
  const id = Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10)
  const entry = { id, at: Date.now(), mode: info.mode || 'merge', scope,
    // 全量重做接管残留：链上记明被接管的残留（不静默覆盖）；本次
    // 没完整成功时 clear 把残留原文写回，拼代标记不丢。
    ...(leftover ? { replaces: { id: leftover.id, at: leftover.at || 0, mode: leftover.mode || '' } } : {}) }
  // journal 落不下去就不开始恢复：没有 journal 的跨存储恢复中途
  // 被杀无从识别拼代，宁可明示中止、原数据未动。
  try { storage.setItem(RESTORE_JOURNAL_KEY, JSON.stringify(entry)) }
  catch (error) { throw new Error('恢复 journal 无法落盘，已中止恢复且未修改本机数据：' + String(error?.message || error), { cause: error }) }
  journalContexts.set(id, { scope, leftoverRaw: leftover ? leftoverRaw : null })
  activeRestoreJournalId = id
  return id
}
// 清 journal。返回 true = 已按口径处理完（删除/恢复残留/保留残留），
// false = 清理动作本身失败（调用方必须明示，重启仍禁写，rescan P2
// 清失败曾被吞）。opts.completed=true 表示全量恢复完整成功（或
// 回滚完整且无残留接管）；completed=false 且接管过残留时把残留
// 原文写回。partial scope 永远保留残留 journal。
export function clearRestoreJournal(storage, id, opts = {}) {
  const context = journalContexts.get(id)
  const scope = opts.scope || context?.scope || 'full'
  if (activeRestoreJournalId === id) activeRestoreJournalId = null
  journalContexts.delete(id)
  try {
    const current = readRestoreJournal(storage)
    if (scope === 'partial') {
      // 恢复残留原文（去掉本次 partialAttempts 记录）；原文不在了
      // 说明已被全量恢复/人工出口处理，不复活。
      if (current && context?.leftoverRaw) storage?.setItem(RESTORE_JOURNAL_KEY, context.leftoverRaw)
      else if (current?.id === id) {
        // 本次小恢复自己立的 journal（无残留接管）：完整结束照常清。
        storage?.removeItem(RESTORE_JOURNAL_KEY)
        return storage?.getItem(RESTORE_JOURNAL_KEY) == null
      }
      return true
    }
    if (!opts.completed && context?.leftoverRaw) {
      storage?.setItem(RESTORE_JOURNAL_KEY, context.leftoverRaw)
      return storage?.getItem(RESTORE_JOURNAL_KEY) === context.leftoverRaw
    }
    if (!current || current.id === id) {
      storage?.removeItem(RESTORE_JOURNAL_KEY)
      return storage?.getItem(RESTORE_JOURNAL_KEY) == null
    }
    return true // 已被更新的 journal 接管，不动它
  } catch { return false }
}
export function readRestoreJournal(storage) {
  try {
    const raw = storage?.getItem(RESTORE_JOURNAL_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' && typeof parsed.id === 'string' ? parsed : { id: 'corrupt', corrupt: true }
  } catch { return { id: 'corrupt', corrupt: true } }
}
// 上一进程遗留的未完成恢复 journal（本进程自己的不算；小恢复
// 进行中残留条目 id 不是 active attempt id，照常报残留——恢复
// 自身写路径走 restoreBypass，不靠这里放行）。
export function leftoverRestoreJournal(storage) {
  const entry = readRestoreJournal(storage)
  if (!entry || entry.id === activeRestoreJournalId) return null
  return entry
}
export function restoreJournalError(action = '写入') {
  const error = new Error('上次备份恢复未完成（进程在恢复中途被结束），本机数据可能处于新旧混合状态，' + action +
    '已被拒绝以免继续拼代：请重新完成一次备份恢复（或在备份中心确认放弃后清除 journal），恢复完成前不要继续写入')
  error.code = 'RESTORE_JOURNAL_LEFTOVER'
  return error
}
// 存储层统一禁写检查（rescan P1-4）：各写路径入口调用，残留
// journal 期间明示抛错；恢复自身写入传 restoreBypass:true。
export function assertNoLeftoverRestoreJournal(storage, action = '写入', options = {}) {
  if (options?.restoreBypass) return
  const error = ordinaryRestoreWriteError(storage, action)
  if (error) throw error
}
// 普通写入三个窗口必须同一口径：当前恢复、提交待刷新、重启残留。
// 保留 leftoverRestoreJournal 专用于检查是否需要重做恢复，不能拿它
// 当普通写闸（它刻意排除本进程自己的 journal）。
export function ordinaryRestoreWriteError(storage, action = '写入') {
  if (isRestoreWriteGateActive()) return restoreWriteGateError(action)
  if (isRestoreCommittedAwaitingReload()) return restoreCommittedError(action)
  if (storage && leftoverRestoreJournal(storage)) return restoreJournalError(action)
  return null
}
// 人工出口（rescan P1-5）：确认放弃重做恢复、接受当前可能拼代的
// 状态时清 journal 解禁。必须显式 acknowledged，避免误触/程序
// 顺手清掉拼代标记。返回被清掉的条目（无残留返回 null）。
export function abandonRestoreJournal(storage, { acknowledged = false } = {}) {
  if (!acknowledged)
    throw new Error('清除恢复 journal 需要确认放弃重做恢复并接受当前数据状态（acknowledged），未清除')
  const entry = readRestoreJournal(storage)
  if (!entry) return null
  // 本进程有恢复在跑就绝不清：小恢复进行中 journal 条目 id 是
  // 残留 id、不是 attempt id，只比 id 会放行 abandon，恢复还在
  // 写、普通写入却已解禁并发拼代。
  if (activeRestoreJournalId)
    throw new Error('备份恢复正在进行，不能清除 journal')
  storage?.removeItem(RESTORE_JOURNAL_KEY)
  if (storage?.getItem(RESTORE_JOURNAL_KEY) != null)
    throw new Error('恢复 journal 清除失败，仍保持禁写；请清理存储空间后重试')
  // 小恢复 attempt 上下文一并作废，避免其 clear 把残留写回。
  for (const [attemptId, context] of journalContexts)
    if (context.scope === 'partial') journalContexts.delete(attemptId)
  return entry
}
export function restoreJournalStatus(storage) {
  const entry = readRestoreJournal(storage)
  return { present: !!entry, leftover: !!leftoverRestoreJournal(storage),
    active: !!activeRestoreJournalId, entry }
}

// 恢复失败保留 journal 时同进程即禁写（残留 P1）：清 active id 让
// leftover 口径立即认它，不等重启才禁普通写入/备份导出。
export function orphanRestoreJournal() { activeRestoreJournalId = null }
