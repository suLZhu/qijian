// 中央写闸（地基阶段1）：所有本机散键写入的唯一入口。
//
// 背景：恢复三窗口（恢复进行中/已提交待刷新/重启残留 journal）与
// 损坏保护（读坏不当空覆盖）以前靠每个文件手动接线，两百多处，
// 漏一处就是新拼代/抹原文口。阶段1只收口、不换存储：数据位置与
// 格式不变，所有 localStorage 散键写改走这里，三窗口与损坏保护
// 只接这一处；各文件手动接线随之删除（不能一直加不清理）。
//
// bypass 只给五类、必须显式写理由，普通写入传 bypass 即抛错防误用：
//   restore —— 备份恢复自身落盘/回滚（闸就是它立的）
//   journal —— 恢复 journal 本身的立/清（闸的标记）
//   safety  —— 启动安全模式/崩溃守卫（恢复期间也必须能记，否则
//              启动循环无从自救）
//   diagnostic —— 应用报错/诊断日志（被拒的写入要能进诊断明示）
//   rollback —— 同一操作内撤销自己刚写的值（双写第二笔失败回滚
//              第一笔；闸若拦回滚会留半套新数据拼代）
// 损坏原文抄存（.corrupt-backup）是保护动作本身，由 corruptBackup
// 内部直写，不经普通口（否则守卫递归）。
import { ordinaryRestoreWriteError, assertNoLeftoverRestoreJournal } from './restoreWriteGate.mjs'
import { guardCorruptOverwrite, storedShapeValidator } from './corruptBackup.mjs'

export const CENTRAL_BYPASS_REASONS = new Set(['restore', 'journal', 'safety', 'diagnostic', 'rollback'])

function resolveBypass(options) {
  const bypass = options?.bypass
  if (bypass == null) return null
  if (!CENTRAL_BYPASS_REASONS.has(bypass))
    throw new Error('中央写闸 bypass 理由不合法（' + String(bypass) +
      '）：只许 restore/journal/safety/diagnostic/rollback，普通写入不得 bypass')
  return bypass
}

// 损坏守卫触发条件与旧 safeLocalSet 同口径：JSON 形态/'null'/空串
// 过守卫，普通文本/数字串是真实内容不误判；skipCorruptGuard 只跳
// 大包全量 parse，小写回（空读派生空壳必是小包）照常守。
function corruptGuardApplies(value, options) {
  if (options?.skipCorruptGuard && value.length > 8192) return false
  return /^[[{"]/.test(value.trimStart()) || value.trim() === 'null' || value === ''
}

// 普通写入：三窗口拒绝抛 coded error（RESTORE_WRITE_GATE /
// RESTORE_COMMITTED_AWAITING_RELOAD / RESTORE_JOURNAL_LEFTOVER），
// UI 状态拒绝查询：只改界面不落盘的路径（如供应商非 durable 提交、
 // 角色卡保存）也要在三窗口期拒绝，免得显示已保存、刷新消失。
 // 查询也走中央闸，调用方不再直连 restoreWriteGate。
export function centralWriteError(storage, action) {
  // storage 为 null 也报闸状态（与旧 ordinaryRestoreWriteError 同口径）：
  // UI 状态拒绝不能因无 storage 就放行假成功。
  return ordinaryRestoreWriteError(storage, action)
}

// IDB 域写入（相册/素材/记忆库/附件等，阶段2/3 换唯一源）历史上
// 只查残留 journal 一窗；查询路由到中央闸、语义不变，调用方不再
// 直连 restoreWriteGate。restoreBypass 透传（恢复自身写 IDB）。
export function centralAssertNoLeftover(storage, action, options) {
  return assertNoLeftoverRestoreJournal(storage, action, options)
}

// 普通写入：三窗口拒绝抛 coded error，损坏守卫 blocked 抛
// CORRUPT_OVERWRITE_BLOCKED，unpreservedOverwrite 经 onNotice 明示；
// 配额等落盘错误原样抛，调用方决定明示方式。
export function centralSet(storage, key, value, options = {}) {
  if (!storage) return false // 原 storage?.setItem 语义：无存储静默不写
  const text = String(value)
  if (!resolveBypass(options)) {
    const gateError = ordinaryRestoreWriteError(storage, '写入（' + key + '）')
    if (gateError) throw gateError
    if (corruptGuardApplies(text, options)) {
      let incoming = text
      try { incoming = JSON.parse(text) } catch { /* 解析不出按原字符串判空 */ }
      // 调用方有更严的形状校验/守卫样本（如主题包显式删除）经
      // validate/guardValue 传入，守卫仍只在中央闸执行一处。
      const guard = guardCorruptOverwrite(storage, key,
        options.guardValue !== undefined ? options.guardValue : incoming,
        options.validate || storedShapeValidator(key, incoming))
      if (guard.blocked) {
        const error = new Error('数据损坏（' + key + '）原文无法保留，空保存已拒绝覆盖唯一原文')
        error.code = 'CORRUPT_OVERWRITE_BLOCKED'
        throw error
      }
      if (guard.unpreservedOverwrite)
        options.onNotice?.(guard.diagnostic || ('数据损坏（' + key + '）原文无法保留，已被新内容覆盖'))
    }
  }
  storage.setItem(key, text)
  return true
}

export function centralRemove(storage, key, options = {}) {
  if (!storage) return false
  if (!resolveBypass(options)) {
    const gateError = ordinaryRestoreWriteError(storage, '删除（' + key + '）')
    if (gateError) throw gateError
  }
  storage.removeItem(key)
  return true
}

// 不抛版：界面 effect/偏好类写入用，失败返回 false 并经 onError
// 明示（调用方进诊断），绝不假成功。
export function tryCentralSet(storage, key, value, options = {}) {
  try { centralSet(storage, key, value, options); return true }
  catch (error) { options.onError?.(error); return false }
}

