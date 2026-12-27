// 旧自动快照的老格式解析与历史展示：调度器与状态读写已退役删除
// （自动备份走 backupPlan，旧开关由 backupPlan 直读旧键），这里只
// 保留档位表与文件名识别，安全模式仍靠它认出存量快照文件。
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
