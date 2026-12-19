import { reviseMemory } from './memorySchema.mjs'
import { isFadingMemory, memoryFadeProtected } from './memoryFade.mjs'
import { factKindRecallable } from './memoryFactKind.mjs'
const DAY = 86400000
const HOT_PERIOD = 180 * DAY // 放松：半年无召回才降为归档层（仍可搜）
const WAKE_COOLDOWN = DAY

export function tierForMemory(record, now = Date.now()) {
  if ((record.tier ?? record.activityTier) === 'pinned') return 'pinned'
  if (record.lifecycle === 'archived' || (record.tier ?? record.activityTier) === 'archived') return 'archived'
  if (memoryFadeProtected(record)) return 'hot'
  const last = Math.max(...[record.lastRecalledAt, record.updatedAt, record.createdAt].map(value => Date.parse(value) || 0))
  return record.lifecycle === 'active' && last > 0 && now - last >= HOT_PERIOD ? 'archived' : 'hot'
}

export function memoryRecallTier(record, now = Date.now()) {
  const tier=tierForMemory(record,now)
  return tier==='hot'&&isFadingMemory(record,now)?'fading':tier
}

export function eligibleForRecall(record, now = Date.now()) {
  // 221 G3：玩笑/假设/已变更不进事实召回，临时情绪过期失效。
  return !record.deletedAt && !record.nonFactual && record.scope!=='ops' && !record.source?.redacted && record.factState!=='retracted' && record.factState!=='superseded' && !record.supersededBy && factKindRecallable(record, now) && ['active', 'archived'].includes(record.lifecycle)
}

export function softArchiveMemory(record, now = Date.now()) {
  if (record.deletedAt || record.tier !== 'hot' || tierForMemory(record,now) !== 'archived') return record
  return reviseMemory(record,{...record,tier:'archived',activityTier:'archived'},'idle-archive',new Date(now).toISOString())
}

export function recordMemoryRecall(record, now = Date.now()) {
  if (!eligibleForRecall(record)) return null
  const waking = tierForMemory(record, now) === 'archived'
  const timestamp = new Date(now).toISOString()
  const recalled = {
    ...record,
    activityTier: (record.tier ?? record.activityTier) === 'pinned' ? 'pinned' : 'hot',
    tier: (record.tier ?? record.activityTier) === 'pinned' ? 'pinned' : 'hot',
    lifecycle: 'active',
    manualArchive:false,
    recallCount: (Number(record.recallCount) || 0) + 1,
    lastRecalledAt: timestamp,
    ...(waking ? { lastWokenAt: timestamp, cooldownUntil:new Date(now + WAKE_COOLDOWN).toISOString(), wakeCount: (Number(record.wakeCount) || 0) + 1 } : {}),
  }
  return waking && record.currentState ? reviseMemory(record,recalled,'wake',timestamp) : recalled
}
