// 自动快照三档保留（借 kelivo 思路 clean-room）：近期每日留 3 份、
// 每周留 4 份、每月留 3 份，存手机「下载/栖间/」，与手动备份同目录。
// 只清理自己命名的快照文件，手动备份/恢复前保险永不自动删。
import { parseBackup } from './backups.mjs'
import { verifyBackupManifest } from './backupManifest.mjs'
import { requireBackupList } from './backupPlan.mjs'
import { ordinaryRestoreWriteError } from './restoreWriteGate.mjs'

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

export function snapshotTimeFromName(name) {
  const match = /^栖间-自动快照-(?:recent|weekly|monthly)-(\d{4})-(\d{2})-(\d{2})-(\d{2})(\d{2})(\d{2})\.json$/.exec(String(name || ''))
  if (!match) return 0
  const [, year, month, day, hour, minute, second] = match
  const time = new Date(Number(year), Number(month) - 1, Number(day), Number(hour), Number(minute), Number(second)).getTime()
  return Number.isFinite(time) ? time : 0
}

// 状态记录可能因 localStorage 配额、恢复旧数据等原因丢失；已有文件本身
// 也是到期证据，不能只认 state.last，否则每次打开都会三档重存。
export function latestSnapshotTimes(files) {
  const latest = {}
  for (const file of files || []) {
    const tier = snapshotTierFromName(file?.name)
    if (!tier) continue
    const time = Math.max(snapshotTimeFromName(file.name), Number(file.modifiedAt) || 0)
    if (time > (latest[tier] || 0)) latest[tier] = time
  }
  return latest
}

export function dueSnapshotTiers(state, now = Date.now(), files = []) {
  if (!state?.enabled) return []
  const latest = latestSnapshotTimes(files)
  return SNAPSHOT_TIERS.filter(tier => {
    const last = Math.max(Number(state.last?.[tier.id]) || 0, latest[tier.id] || 0)
    return now - last >= tier.intervalMs
  }).map(tier => tier.id)
}

// 超出保留份数的旧快照（按修改时间新→旧，时间缺失时按文件名倒序）。
// tiers/protect 限定轮换范围：只轮换本次已校验通过的档位，且刚存的
// 新份永不进清理名单。
export function snapshotPrunePlan(files, { tiers = null, protect = [] } = {}) {
  const protectedNames = new Set(protect || [])
  const plan = []
  for (const tier of SNAPSHOT_TIERS) {
    if (tiers && !tiers.includes(tier.id)) continue
    const mine = (files || []).filter(file => snapshotTierFromName(file?.name) === tier.id && !protectedNames.has(file.name))
      .sort((a, b) => (Number(b.modifiedAt) || 0) - (Number(a.modifiedAt) || 0) || String(b.name).localeCompare(String(a.name)))
    // protect 的新份也占一个保留名额，避免多留一份挤掉轮换。
    const protectedInTier = (files || []).filter(file => snapshotTierFromName(file?.name) === tier.id && protectedNames.has(file.name)).length
    plan.push(...mine.slice(Math.max(0, tier.keep - protectedInTier)).map(file => file.name))
  }
  return plan
}

const uniqueSnapshotName = (name, taken) => {
  if (!taken.has(name)) return name
  const stem = name.replace(/\.json$/, '')
  for (let n = 2; ; n++) { const candidate = stem + '-' + n + '.json'; if (!taken.has(candidate)) return candidate }
}

// 到期才跑；一份整体备份内容写进每个到期档位，逐份读回校验
// （内容一致 + 完整性清单）。顺序铁律：新份校验通过前不删任何旧快照
// （旧实现先清理超额）；某档写入/回读失败时清本次残文件、该档旧份
// 原样保留、原因进 errors 与状态，只轮换已校验通过的档位。
export async function runAutoSnapshot({ people, storage, now = Date.now(), available, list, save, read, remove, build, force = false }) {
  const state = readAutoSnapshotState(storage)
  if (!state.enabled) return { skipped: 'disabled', saved: [], pruned: [] }
  if (!available()) return { skipped: 'unavailable', saved: [], pruned: [] }
  let existing
  try { existing = requireBackupList(list) } catch (error) {
    // 目录状态不明就不覆盖：不写、不删，原因记状态。
    state.lastError = { at: now, message: error.message }
    writeAutoSnapshotState(storage, state)
    return { saved: [], pruned: [], errors: SNAPSHOT_TIERS.map(tier => ({ tier: tier.id, error: error.message })) }
  }
  const due = force ? SNAPSHOT_TIERS.map(tier => tier.id) : dueSnapshotTiers(state, now, existing)
  if (!due.length) return { skipped: 'not-due', saved: [], pruned: [] }
  let content
  try {
    content = JSON.stringify(await build('full', people))
  } catch (error) {
    const message = (error instanceof Error ? error.message : String(error)) + '；旧恢复点已保留，未清理任何旧快照'
    state.lastError = { at: now, message }
    writeAutoSnapshotState(storage, state)
    return { saved: [], pruned: [], errors: due.map(tier => ({ tier, error: message })) }
  }
  const existingNames = new Set(existing.map(file => file.name))
  const taken = new Set(existingNames)
  const saved = []
  const savedTiers = []
  const errors = []
  for (const tierId of due) {
    // 同名原生桥会先删旧再写，必须避开已有文件名。
    const name = uniqueSnapshotName(snapshotFileName(tierId, new Date(now)), taken)
    taken.add(name)
    let attemptedName = name
    try {
      const result = save(name, content)
      if (!result?.ok) {if(result?.collision||result?.cleanupHandled)attemptedName='';throw new Error(result?.error || '快照写入失败')}
      const actualName = result.name || name
      attemptedName = actualName
      const back = read(actualName)
      if (!back?.ok || back.content !== content) throw new Error('快照读回校验失败' + (back?.error ? '：' + back.error : ''))
      await verifyBackupManifest(parseBackup(back.content))
      saved.push(actualName)
      savedTiers.push(tierId)
      state.last[tierId] = now
    } catch (error) {
      let cleanupNote = ''
      if (attemptedName && !existingNames.has(attemptedName)) {
        try { if (!remove(attemptedName) && requireBackupList(list).some(file => file.name === attemptedName)) cleanupNote = '；本次未校验通过的文件未能删除：' + attemptedName }
        catch { cleanupNote = '；本次未校验通过的文件未能删除：' + attemptedName }
      }
      errors.push({ tier: tierId, error: (error instanceof Error ? error.message : String(error)) + '；该档旧快照已保留' + cleanupNote })
    }
  }
  state.lastError = errors.length ? { at: now, message: errors.map(item => item.tier + '：' + item.error).join('；') } : null
  writeAutoSnapshotState(storage, state)
  const pruned = []
  if (savedTiers.length) {
    let after = null
    try { after = requireBackupList(list) } catch { after = null }
    for (const name of after ? snapshotPrunePlan(after, { tiers: savedTiers, protect: saved }) : []) {
      if (remove(name)) pruned.push(name)
    }
  }
  return { saved, pruned, errors }
}
