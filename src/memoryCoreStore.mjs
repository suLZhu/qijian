// 记忆 core 存储层：唯一源的读写、损坏守卫、旧管线全量迁移与清理。
// 整包 localStorage 只解析一次（raw 串缓存），写时容量上限+墓碑 scrub。
import { normalizeIdentityCard, normalizeMemoryState, migrateIdentityFromUserSettings,
  mergeIdentityCards, migrateLegacyToCore, enforceCoreCaps, scrubDestroyed } from './memoryCore.mjs'
import { centralSet, centralRemove } from './centralWriteGate.mjs'
import { preserveCorruptRawDetailed } from './corruptBackup.mjs'
import { recordUserNotice } from './safeMode.mjs'

export const IDENTITY_KEY = 'ai-home.identityCard'
export const IDENTITY_MIGRATED_KEY = 'ai-home.identityMigrated'
export const coreKey = person => 'ai-home.memoryCore.' + person
export const CORE_MIGRATED_PREFIX = 'ai-home.memoryCoreMigrated.v2.'
export const CORE_EVENT = 'qijian-memory-core'
const storageOf = storage => storage || globalThis.localStorage

// 形状登记：core/身份卡必须是对象且数组字段为数组，异形当损坏保留原文
export function validCoreShape(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  for (const k of ['records','unresolved','threads','notes','tombstones','rejected'])
    if (value[k] !== undefined && !Array.isArray(value[k])) return false
  if (value.surfaced !== undefined && (!value.surfaced || typeof value.surfaced !== 'object' || Array.isArray(value.surfaced))) return false
  return true
}
export function validIdentityShape(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  if (value.fields !== undefined && (!value.fields || typeof value.fields !== 'object' || Array.isArray(value.fields))) return false
  for (const k of ['bannedCallNames','history','proposals','migrationConflicts'])
    if (value[k] !== undefined && !Array.isArray(value[k])) return false
  return true
}

const cache = new Map() // key -> {raw, value}
const corruptNoted = new Set()
function readGuarded(storage, key, validate, normalize) {
  const store = storageOf(storage)
  let raw = null
  try { raw = store?.getItem(key) } catch { raw = null }
  if (raw === null || raw === undefined || raw === '') return normalize(null)
  const hit = cache.get(key)
  if (hit && hit.raw === raw) return hit.value
  let parsed = null, ok = true
  try { parsed = JSON.parse(raw) } catch { ok = false }
  if (ok && parsed !== null && !validate(parsed)) ok = false
  if (!ok) {
    // 读侧损坏不静默回空丢数：原文保留 + 诊断明示，返回空壳仅供本轮继续，
    // 写侧中央闸会拦空覆盖（corruptBackup 形状表已登记 core 键）。
    const detail = preserveCorruptRawDetailed(store, key, raw)
    if (!corruptNoted.has(key)) {
      corruptNoted.add(key)
      recordUserNotice('记忆数据损坏（' + key + '）' + (detail.preserved ? '，原文已保留待恢复' : '，原文未能保留') + '；本轮按空记忆继续，请从备份恢复或到记忆页查看', '记忆存储')
    }
    const empty = normalize(null)
    cache.set(key, { raw, value: empty })
    return empty
  }
  const value = normalize(parsed)
  cache.set(key, { raw, value })
  return value
}
function writeGuarded(storage, key, value) {
  const store = storageOf(storage)
  const raw = JSON.stringify(value)
  centralSet(store, key, raw)
  cache.set(key, { raw, value })
  try { globalThis.dispatchEvent?.(new CustomEvent(CORE_EVENT, { detail: key })) } catch { /* node 测试无 window */ }
}
export const readIdentityCard = (storage) => readGuarded(storage, IDENTITY_KEY, validIdentityShape, normalizeIdentityCard)
export function saveIdentityCard(card, storage) {
  const value = normalizeIdentityCard(card)
  writeGuarded(storage, IDENTITY_KEY, value)
  return value
}
export const readCoreState = (person, storage) => readGuarded(storage, coreKey(person), validCoreShape, normalizeMemoryState)
export function saveCoreState(person, state, storage) {
  const value = enforceCoreCaps(scrubDestroyed(state))
  writeGuarded(storage, coreKey(person), value)
  return value
}
export function coreCorruptNotice(person, storage) {
  const store = storageOf(storage)
  try {
    const raw = store?.getItem(coreKey(person))
    if (!raw) return ''
    const parsed = JSON.parse(raw)
    return validCoreShape(parsed) ? '' : '记忆数据形状损坏，原文已保留，请从备份恢复'
  } catch { return '记忆数据损坏，原文已保留，请从备份恢复' }
}

// 身份迁移：已有卡不丢弃迁移其他字段，冲突留清单，标记与卡同类备份
export function ensureIdentityMigrated(userSettings, roomName = '', storage) {
  const store = storageOf(storage)
  const existing = readIdentityCard(store)
  let marker = null
  try { marker = store?.getItem(IDENTITY_MIGRATED_KEY) } catch { marker = null }
  if (marker === '2') return existing
  // userSettings 已冻结为头像兼容层：身份字段从旧存量原文读，避免归一化后丢失。
  let source = userSettings || {}
  const hasIdentity = Object.values(source).some(v => v && typeof v === 'object' && (v.callName || v.userName || v.pronoun || v.identity || v.relationship || v.preferences || v.notes))
  if (!hasIdentity) {
    try { source = JSON.parse(store?.getItem('ai-home.userSettings') || 'null') || source } catch { /* 保持原样 */ }
  }
  const migrated = migrateIdentityFromUserSettings(source, roomName)
  const { card } = mergeIdentityCards(existing, migrated.card)
  const saved = saveIdentityCard(card, store)
  try { centralSet(store, IDENTITY_MIGRATED_KEY, '2') } catch { /* 下次再迁，合并幂等 */ }
  return saved
}

// 夜梦排程搬家：memoryAuto 寄生 → 独立键，旧值迁移一次
export const dreamScheduleKey = person => 'ai-home.nightDream.' + encodeURIComponent(person || '')
export function normalizeDreamSchedule(raw) {
  return {
    dreamEnabled: raw?.dreamEnabled !== false,
    dreamTime: typeof raw?.dreamTime === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(raw.dreamTime) ? raw.dreamTime : '03:00',
  }
}
export function readDreamSchedule(person, storage) {
  const store = storageOf(storage)
  try {
    const own = store?.getItem(dreamScheduleKey(person))
    if (own) return normalizeDreamSchedule(JSON.parse(own))
    const legacy = JSON.parse(store?.getItem('ai-home.memoryAuto.' + encodeURIComponent(person || '')) || store?.getItem('ai-home.memoryAuto') || 'null')
    const schedule = normalizeDreamSchedule(legacy)
    if (legacy) { try { centralSet(store, dreamScheduleKey(person), JSON.stringify(schedule)) } catch { /* 读不阻塞 */ } }
    return schedule
  } catch { return normalizeDreamSchedule(null) }
}
export function writeDreamSchedule(person, patch, storage) {
  const next = normalizeDreamSchedule({ ...readDreamSchedule(person, storage), ...patch })
  centralSet(storageOf(storage), dreamScheduleKey(person), JSON.stringify(next))
  return next
}

// ---- 旧管线全量迁移 ----
const parseJson = raw => { try { return JSON.parse(raw || 'null') } catch { return null } }
function legacyLocalHarvest(person, store) {
  const entries = [], summaries = [], traits = []
  const legacyRecords = parseJson(store?.getItem('ai-home.local.memoryRecords'))
  if (Array.isArray(legacyRecords)) entries.push(...legacyRecords.filter(r => !r?.person || r.person === person || r.assistantId === person))
  for (const key of ['ai-home.memoryEntries', 'ai-home.memory']) {
    const map = parseJson(store?.getItem(key))
    const list = Array.isArray(map) ? map : (map && Array.isArray(map[person]) ? map[person] : [])
    for (const row of list) entries.push(typeof row === 'string' ? { text: row } : row)
  }
  const snapshot = parseJson(store?.getItem('ai-home.local.state'))
  if (snapshot && typeof snapshot === 'object') {
    const list = Array.isArray(snapshot.memoryEntries?.[person]) ? snapshot.memoryEntries[person] : []
    entries.push(...list)
    if (typeof snapshot.memory?.[person] === 'string' && snapshot.memory[person].trim())
      entries.push({ text: snapshot.memory[person].trim() })
  }
  const mid = parseJson(store?.getItem('ai-home.midTermMemory.' + encodeURIComponent(person)))
  if (mid?.days && typeof mid.days === 'object') {
    for (const [date, day] of Object.entries(mid.days)) {
      const text = [day?.detail, ...(Array.isArray(day?.highlights) ? day.highlights : [])].filter(Boolean).join('；')
      if (text) summaries.push({ date, text })
      for (const ev of Array.isArray(day?.events) ? day.events : []) summaries.push({ date, text: ev?.text || '' })
    }
  }
  const profile = parseJson(store?.getItem('ai-home.profileTraits.' + person))
  const traitRows = Array.isArray(profile) ? profile : (Array.isArray(profile?.traits) ? profile.traits : [])
  traits.push(...traitRows)
  const prints = parseJson(store?.getItem('ai-home.destroyedIntercept.v1.' + encodeURIComponent(person)))
  return { entries, summaries, traits, destroyedPrints: Array.isArray(prints) ? prints : [] }
}
const LEGACY_IDB_TABLES = ['items', 'userProfiles', 'assistantProfiles', 'procedures', 'memoryRelations', 'memoryControls']
async function readLegacyIdb(db) {
  if (!db) return null
  const names = LEGACY_IDB_TABLES.filter(n => db.objectStoreNames.contains(n))
  if (!names.length) return { entries: [], traits: [], tombstones: [], counts: {} }
  return new Promise((resolve, reject) => {
    const tx = db.transaction(names, 'readonly')
    const out = { entries: [], traits: [], tombstones: [], counts: {} }
    let pending = names.length
    for (const name of names) {
      const req = tx.objectStore(name).getAll()
      req.onsuccess = () => {
        const rows = req.result || []
        out.counts[name] = rows.length
        if (name === 'items') out.entries.push(...rows)
        else if (name === 'memoryControls') out.tombstones.push(...rows.filter(r => String(r?.id || '').startsWith('destroyed:')).map(r => ({ legacyId: r.memoryId || String(r.id).slice(10), destroyedAt: r.destroyedAt })))
        else if (name !== 'memoryRelations') out.traits.push(...rows)
        if (!--pending) resolve(out)
      }
      req.onerror = () => reject(req.error || new Error('旧记忆库读取失败'))
    }
    tx.onerror = () => reject(tx.error || new Error('旧记忆库读取失败'))
  })
}
async function clearLegacyIdb(db) {
  if (!db) return
  const names = LEGACY_IDB_TABLES.filter(n => db.objectStoreNames.contains(n))
  if (!names.length) return
  await new Promise((resolve, reject) => {
    const tx = db.transaction(names, 'readwrite')
    for (const name of names) tx.objectStore(name).clear()
    tx.oncomplete = () => resolve()
    tx.onerror = tx.onabort = () => reject(tx.error || new Error('旧记忆表清理失败'))
  })
}
const LEGACY_LOCAL_PREFIXES = ['ai-home.midTermMemory.', 'ai-home.profileTraits.', 'ai-home.memoryAuto', 'ai-home.memoryModels',
  'ai-home.destroyedIntercept.', 'ai-home.injectionCooldown', 'ai-home.vectorFullSync.', 'ai-home.repeatedMentionScan.',
  'ai-home.memoryDebug.', 'ai-home.latentWindow.']
function clearLegacyLocal(store) {
  const keys = []
  try {
    for (let i = 0; i < (store?.length || 0); i++) {
      const key = store.key(i)
      if (key && (key === 'ai-home.local.memoryRecords' || LEGACY_LOCAL_PREFIXES.some(p => key === p || key.startsWith(p)))) keys.push(key)
    }
  } catch { /* 枚举失败下次再清 */ }
  for (const key of keys) { try { centralRemove(store, key) } catch { /* 下次再清 */ } }
  // 快照/镜像里的旧 memory 字段剥掉，防旧快照盖回
  for (const key of ['ai-home.memory', 'ai-home.memoryEntries']) {
    try { centralRemove(store, key) } catch { /* 同上 */ }
  }
}
// 全量迁移：幂等（legacyId/同文去重），有旧数据就迁；全部落 core 并回读校验后
// 才清旧表/旧键。任一步失败不清理、不设完成标记，诊断明示。
export async function migrateLegacyMemoryOnce(people, { storage, db, openDb } = {}) {
  const store = storageOf(storage)
  const persons = [...new Set((people || []).filter(Boolean))]
  if (!persons.length) return { migrated: false, reports: {} }
  let legacy = null, idbError = ''
  try {
    const handle = db || (openDb ? await openDb() : null)
    legacy = await readLegacyIdb(handle)
    var idbHandle = handle
  } catch (error) { idbError = error instanceof Error ? error.message : String(error) }
  const reports = {}
  let anyLegacy = !!legacy && Object.values(legacy.counts).some(n => n > 0)
  for (const person of persons) {
    const local = legacyLocalHarvest(person, store)
    if (local.entries.length || local.summaries.length || local.traits.length || local.destroyedPrints.length) anyLegacy = true
    const entries = [...(legacy?.entries || []).filter(r => !r?.person || r.person === person || r.assistantId === person), ...local.entries]
    const traits = [...(legacy?.traits || []).filter(r => !r?.assistantId || r.assistantId === person), ...local.traits]
    const tombstones = (legacy?.tombstones || [])
    if (!entries.length && !local.summaries.length && !traits.length && !tombstones.length && !local.destroyedPrints.length) {
      reports[person] = readCoreState(person, store).migrationReport
      continue
    }
    const existing = readCoreState(person, store)
    const { state, report } = migrateLegacyToCore({
      entries, summaries: local.summaries, traits, tombstones,
      destroyedPrints: local.destroyedPrints, existing,
    })
    const saved = saveCoreState(person, state, store)
    // 回读校验：落盘的记录数与迁移结果一致才算成功
    cache.delete(coreKey(person))
    const back = readCoreState(person, store)
    if (back.records.length !== saved.records.length) throw new Error('记忆迁移回读校验失败（' + person + '），旧数据未清理')
    reports[person] = report
    try { centralSet(store, CORE_MIGRATED_PREFIX + person, JSON.stringify(report)) } catch { /* 报告键失败不挡迁移 */ }
  }
  if (idbError) {
    recordUserNotice('旧记忆库读取失败（' + idbError + '），已迁移本机散键部分，旧表未清理，下次打开重试', '记忆迁移')
    return { migrated: anyLegacy, reports, idbError }
  }
  if (anyLegacy) {
    await clearLegacyIdb(idbHandle)
    clearLegacyLocal(store)
  }
  return { migrated: anyLegacy, reports }
}
