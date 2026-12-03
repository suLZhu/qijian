// Only reversible housekeeping. Never infer that two different facts are the
// same from an embedding score. The original source row is always retained.
export const DEFAULT_ARCHIVE_DAYS = 90
export const MIN_ARCHIVE_DAYS = 7
export const MAX_ARCHIVE_DAYS = 3650

export function normalizeMemoryAutoRules(input = {}) {
  const days = Number(input?.archiveAfterDays)
  return {
    autoMerge: input?.autoMerge === true,
    archiveAfterDays: Number.isInteger(days) && days >= MIN_ARCHIVE_DAYS && days <= MAX_ARCHIVE_DAYS ? days : 0,
  }
}

const DAY_MS = 86400000
const durableCategory = category => ['人物关系','偏好习惯','相处潜规则'].includes(category)
const factText = value => String(value ?? '').normalize('NFC').trim().replace(/[。]$/u,'').replace(/(?<=\p{L})\.$/u,'').trimEnd()
const evidenceKey = row => {
  const conversation = row.source?.sessionId || row.sourceConversationId
  const ids = [...new Set((row.sourceMessageIds || []).filter(id=>typeof id==='string' && id))].sort()
  return conversation && ids.length ? JSON.stringify([conversation,ids]) : ''
}
const timeOf = value => typeof value === 'string' ? Date.parse(value) || 0 : 0
const dateOf = row => {
  const ts = timeOf(row.source?.occurredAt || row.occurredAt)
  return ts ? new Date(ts).toISOString().slice(0,10) : ''
}
const lastUsed = row => Math.max(...[row.createdAt,row.updatedAt,row.occurredAt,row.source?.occurredAt,row.lastRecalledAt,row.lastWokenAt].map(timeOf))

export function planMemoryMaintenance(rows, person, config, now = Date.now()) {
  const {autoMerge,archiveAfterDays} = normalizeMemoryAutoRules(config)
  const merge = [], archive = []
  if (!autoMerge && !archiveAfterDays) return {merge,archive}
  const eligible = rows.filter(row=>row.person===person && row.lifecycle==='active'
    && row.tier!=='pinned' && row.activityTier!=='pinned' && !row.deletedAt && !row.nonFactual && !row.supersededBy)
  const duplicates = new Set(), changed = new Set()
  if (autoMerge) {
    const known = new Map(), corroborated = new Map()
    // Prefer a user-authored canonical entry; otherwise keep the oldest stable id.
    const ordered = eligible.slice().sort((a,b)=>Number(b.createdBy==='user')-Number(a.createdBy==='user')
      || timeOf(a.createdAt)-timeOf(b.createdAt) || a.id.localeCompare(b.id))
    for (const row of ordered) {
      const text = factText(row.content)
      if (!text || text.length < 4) continue
      const durable = durableCategory(row.category)
      const evidence = evidenceKey(row)
      const when = durable ? '' : dateOf(row) || evidence
      if (!durable && !when) continue
      const prefix = [row.scope,row.category,when]
      const key = JSON.stringify([...prefix,text])
      // With identical evidence in a stable category, drop a reporting wrapper
      // only. Leave dates, names, negation, and all content words untouched.
      const core = text.replace(/^用户(?:表示|说)[：:,，]?\s*/u,'用户')
      const anchored = durable && evidence ? JSON.stringify([...prefix,evidence,core]) : ''
      const target = known.get(key) || (anchored && corroborated.get(anchored))
      if (target) {
        merge.push({targetId:target.id,sourceId:row.id})
        duplicates.add(row.id)
        changed.add(target.id)
      } else {
        known.set(key,row)
        if (anchored) corroborated.set(anchored,row)
      }
    }
  }
  if (archiveAfterDays) for (const row of eligible) {
    const last = lastUsed(row)
    if ((!row.recallCount || row.lastRecalledAt || row.lastWokenAt) && last > 0 && last <= now - archiveAfterDays * DAY_MS && !duplicates.has(row.id) && !changed.has(row.id)) archive.push(row.id)
  }
  return {merge,archive}
}
