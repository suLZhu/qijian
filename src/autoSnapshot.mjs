// 旧自动快照的老格式解析与历史展示：调度器已退役（自动备份走
// backupPlan），这里只保留档位表、文件名识别与旧状态读写，
// 安全模式仍靠它认出存量快照文件、备份计划仍读旧开关。
import { ordinaryRestoreWriteError } from './restoreWriteGate.mjs'

export const AUTO_SNAPSHOT_STATE_KEY = 'qijian.autoSnapshot.v1'
export const SNAPSHOT_TIERS = [
  { id: 'recent', label: '近期', intervalMs: 24 * 60 * 60 * 1000, keep: 3 },
  { id: 'weekly', label: '每周', intervalMs: 7 * 24 * 60 * 60 * 1000, keep: 4 },
  { id: 'monthly', label: '每月', intervalMs: 30 * 24 * 60 * 60 * 1000, keep: 3 },
]

export function snapshotTierFromName(name) {
  const match = /^栖间-自动快照-(recent|weekly|monthly)-/.exec(String(name || ''))
  return match ? match[1] : ''
}

export function readAutoSnapshotState(storage) {
  try {
    const raw = JSON.parse(storage?.getItem(AUTO_SNAPSHOT_STATE_KEY) || '{}')
    return { enabled: raw.enabled !== false, last: raw.last && typeof raw.last === 'object' ? raw.last : {},
      lastError: raw.lastError && typeof raw.lastError === 'object' && raw.lastError.message
        ? { at: Number(raw.lastError.at) || 0, message: String(raw.lastError.message) } : null }
  } catch { return { enabled: true, last: {}, lastError: null } }
}

export function writeAutoSnapshotState(storage, state) {
  // journal 禁写（rescan 82c0 P1-2 同类）：恢复未完成不更新
  // 自动快照状态拼代，返回 false 明示未保存。
  if (ordinaryRestoreWriteError(storage)) return false
  try { storage?.setItem(AUTO_SNAPSHOT_STATE_KEY, JSON.stringify(state)); return true } catch { return false /* 配额满时下次启动会重试 */ }
}
