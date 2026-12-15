// 自动快照三档保留（借 kelivo 思路 clean-room）：近期每日留 3 份、
// 每周留 4 份、每月留 3 份，存手机「下载/栖间/」，与手动备份同目录。
// 只清理自己命名的快照文件，手动备份/恢复前保险永不自动删。
import { parseBackup } from './backups.mjs'
import { verifyBackupManifest } from './backupManifest.mjs'

export const AUTO_SNAPSHOT_STATE_KEY = 'qijian.autoSnapshot.v1'
export const SNAPSHOT_TIERS = [
  { id: 'recent', label: '近期', intervalMs: 24 * 60 * 60 * 1000, keep: 3 },
  { id: 'weekly', label: '每周', intervalMs: 7 * 24 * 60 * 60 * 1000, keep: 4 },
  { id: 'monthly', label: '每月', intervalMs: 30 * 24 * 60 * 60 * 1000, keep: 3 },
]

const tierOf = id => SNAPSHOT_TIERS.find(tier => tier.id === id) || null

export function snapshotFileName(tierId, date = new Date()) {
  if (!tierOf(tierId)) throw new Error('未知快照档位')
  const pad = n => String(n).padStart(2, '0')
  const stamp = date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate())
    + '-' + pad(date.getHours()) + pad(date.getMinutes()) + pad(date.getSeconds())
  return '栖间-自动快照-' + tierId + '-' + stamp + '.json'
}

export function snapshotTierFromName(name) {
  const match = /^栖间-自动快照-(recent|weekly|monthly)-/.exec(String(name || ''))
  return match ? match[1] : ''
}

export function readAutoSnapshotState(storage) {
  try {
    const raw = JSON.parse(storage?.getItem(AUTO_SNAPSHOT_STATE_KEY) || '{}')
    return { enabled: raw.enabled !== false, last: raw.last && typeof raw.last === 'object' ? raw.last : {} }
  } catch { return { enabled: true, last: {} } }
}

export function writeAutoSnapshotState(storage, state) {
  try { storage?.setItem(AUTO_SNAPSHOT_STATE_KEY, JSON.stringify(state)) } catch { /* 配额满时下次启动会重试 */ }
}

export function dueSnapshotTiers(state, now = Date.now()) {
  if (!state?.enabled) return []
  return SNAPSHOT_TIERS.filter(tier => {
    const last = Number(state.last?.[tier.id]) || 0
    return now - last >= tier.intervalMs
  }).map(tier => tier.id)
}

// 超出保留份数的旧快照（按修改时间新→旧，时间缺失时按文件名倒序）。
export function snapshotPrunePlan(files) {
  const plan = []
  for (const tier of SNAPSHOT_TIERS) {
    const mine = (files || []).filter(file => snapshotTierFromName(file?.name) === tier.id)
      .sort((a, b) => (Number(b.modifiedAt) || 0) - (Number(a.modifiedAt) || 0) || String(b.name).localeCompare(String(a.name)))
    plan.push(...mine.slice(tier.keep).map(file => file.name))
  }
  return plan
}

// 到期才跑；一份整体备份内容写进每个到期档位，逐份读回校验
// （内容一致 + 完整性清单），全过才记时间并清理超额旧份。
export async function runAutoSnapshot({ people, storage, now = Date.now(), available, list, save, read, remove, build }) {
  const state = readAutoSnapshotState(storage)
  if (!state.enabled) return { skipped: 'disabled', saved: [], pruned: [] }
  if (!available()) return { skipped: 'unavailable', saved: [], pruned: [] }
  const due = dueSnapshotTiers(state, now)
  if (!due.length) return { skipped: 'not-due', saved: [], pruned: [] }
  const payload = await build('full', people)
  const content = JSON.stringify(payload)
  const saved = []
  const errors = []
  for (const tierId of due) {
    const name = snapshotFileName(tierId, new Date(now))
    try {
      const result = save(name, content)
      if (!result?.ok) throw new Error(result?.error || '快照写入失败')
      const actualName = result.name || name
      const back = read(actualName)
      if (!back?.ok || back.content !== content) throw new Error('快照读回校验失败')
      await verifyBackupManifest(parseBackup(back.content))
      saved.push(actualName)
      state.last[tierId] = now
    } catch (error) {
      errors.push({ tier: tierId, error: error instanceof Error ? error.message : String(error) })
    }
  }
  writeAutoSnapshotState(storage, state)
  const pruned = []
  if (saved.length) {
    for (const name of snapshotPrunePlan(list())) {
      if (remove(name)) pruned.push(name)
    }
  }
  return { saved, pruned, errors }
}
