const DAY = 86400000
const HOT_PERIOD = 30 * DAY
const WAKE_COOLDOWN = DAY

export function tierForMemory(record, now = Date.now()) {
  if (record.activityTier === 'pinned') return 'pinned'
  if (record.lifecycle === 'archived' || record.activityTier === 'archived') return 'archived'
  const last = Math.max(...[record.lastRecalledAt, record.updatedAt, record.createdAt].map(value => Date.parse(value) || 0))
  return record.lifecycle === 'active' && last > 0 && now - last >= HOT_PERIOD ? 'archived' : 'hot'
}

export function eligibleForRecall(record, now = Date.now()) {
  if (record.manualArchive || !['active', 'archived'].includes(record.lifecycle)) return false
  const lastWake = Date.parse(record.lastWokenAt)
  return tierForMemory(record, now) !== 'archived' || !Number.isFinite(lastWake) || now - lastWake >= WAKE_COOLDOWN
}

export function recordMemoryRecall(record, now = Date.now()) {
  if (!eligibleForRecall(record, now)) return null
  const waking = tierForMemory(record, now) === 'archived'
  const timestamp = new Date(now).toISOString()
  return {
    ...record,
    activityTier: record.activityTier === 'pinned' ? 'pinned' : 'hot',
    lifecycle: 'active',
    recallCount: (Number(record.recallCount) || 0) + 1,
    lastRecalledAt: timestamp,
    ...(waking ? { lastWokenAt: timestamp, wakeCount: (Number(record.wakeCount) || 0) + 1 } : {}),
  }
}
