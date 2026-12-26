// 记忆 core 存储层：唯一源的读写、损坏守卫、旧管线全量迁移与清理。
// 整包 localStorage 只解析一次（raw 串缓存），写时容量上限+墓碑 scrub。
import { normalizeIdentityCard, normalizeMemoryState, migrateIdentityFromUserSettings,
  mergeIdentityCards, migrateLegacyToCore, enforceCoreCaps, scrubDestroyed,
  collectLegacyMemoryEntries, parseStructuredJsonText,
  summariesFromLegacyMidTerm, traitsFromLegacyProfile } from './memoryCore.mjs'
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
  if (ok && !validate(parsed)) ok = false
  if (!ok) {
    // 读侧损坏不静默回空丢数：原文保留 + 诊断明示，返回空壳仅供本轮继续；
    // 写侧 writeGuarded 拒绝覆盖损坏原文（首写不抹唯一原文）。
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
export function storedValueCorrupt(storage, key, validate) {
  const store = storageOf(storage)
  let raw = null
  try { raw = store?.getItem(key) } catch { return false }
  if (raw === null || raw === undefined || raw === '') return false
  try { return !validate(JSON.parse(raw)) } catch { return true }
}
function writeGuarded(storage, key, value, validate) {
  const store = storageOf(storage)
  // 损坏不覆盖：已有原文损坏时普通写入一律拒绝并明示，原文保留
  // 待备份恢复或用户在记忆页明确确认放弃后重建；绝不读空首写抹掉。
  if (validate && storedValueCorrupt(store, key, validate)) {
    let raw = null
    try { raw = store?.getItem(key) } catch { /* ignore */ }
    const detail = raw ? preserveCorruptRawDetailed(store, key, raw) : { preserved: false }
    const error = new Error('记忆数据损坏（' + key + '）' + (detail.preserved ? '，原文已保留' : '，原文未能保留') +
      '，已拒绝覆盖写入；请从备份恢复，或到记忆页明确确认放弃损坏原文后重建')
    error.code = 'CORRUPT_CORE_BLOCKED'
    if (!corruptNoted.has(key + ':write')) {
      corruptNoted.add(key + ':write')
      recordUserNotice(error.message, '记忆存储')
    }
    throw error
  }
  const raw = JSON.stringify(value)
  centralSet(store, key, raw)
  cache.set(key, { raw, value })
  // 回读校验：落盘原文与写入一致才算成功
  try {
    if (store?.getItem(key) !== raw) throw new Error('记忆落盘回读校验失败（' + key + '）')
  } catch (error) {
    if (error?.message?.includes('回读校验')) throw error
  }
  try { globalThis.dispatchEvent?.(new CustomEvent(CORE_EVENT, { detail: key })) } catch { /* node 测试无 window */ }
}
export const readIdentityCard = (storage) => readGuarded(storage, IDENTITY_KEY, validIdentityShape, normalizeIdentityCard)
export function saveIdentityCard(card, storage) {
  const value = normalizeIdentityCard(card)
  writeGuarded(storage, IDENTITY_KEY, value, validIdentityShape)
  return value
}
export const readCoreState = (person, storage) => readGuarded(storage, coreKey(person), validCoreShape, normalizeMemoryState)
export function saveCoreState(person, state, storage) {
  const value = enforceCoreCaps(scrubDestroyed(state))
  writeGuarded(storage, coreKey(person), value, validCoreShape)
  return value
}
export const isCoreCorrupt = (person, storage) => storedValueCorrupt(storage, coreKey(person), validCoreShape)
export const isIdentityCorrupt = (storage) => storedValueCorrupt(storage, IDENTITY_KEY, validIdentityShape)
// 用户明确确认放弃损坏原文后重建：原文先保留到 .corrupt-backup，
// 再清键写空壳。普通路径永不调用。
export function resetCorruptCore(person, storage) {
  const store = storageOf(storage)
  const key = coreKey(person)
  let raw = null
  try { raw = store?.getItem(key) } catch { /* ignore */ }
  if (raw) preserveCorruptRawDetailed(store, key, raw)
  cache.delete(key); corruptNoted.delete(key); corruptNoted.delete(key + ':write')
  centralRemove(store, key)
  return saveCoreState(person, normalizeMemoryState(null), store)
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
const IDENTITY_SOURCE_FIELDS = ['callName', 'userName', 'pronoun', 'identity', 'relationship', 'preferences', 'notes']
function mergeIdentitySources(...sources) {
  // 按助手逐字段合并多个旧存量源（传入值/镜像键原文/快照字段），
  // 先到源的非空值优先，后到源只补缺——任一源独有的旧身份字段不丢。
  const out = {}
  for (const source of sources) {
    if (!source || typeof source !== 'object' || Array.isArray(source)) continue
    for (const [person, value] of Object.entries(source)) {
      if (!value || typeof value !== 'object' || Array.isArray(value)) continue
      const row = out[person] ||= {}
      for (const field of IDENTITY_SOURCE_FIELDS)
        if (!row[field] && typeof value[field] === 'string' && value[field]) row[field] = value[field]
    }
  }
  return out
}
export function ensureIdentityMigrated(userSettings, roomName = '', storage) {
  const store = storageOf(storage)
  const existing = readIdentityCard(store)
  let marker = null
  try { marker = store?.getItem(IDENTITY_MIGRATED_KEY) } catch { marker = null }
  if (marker === '2') return existing
  // userSettings 已冻结为头像兼容层：身份字段从旧存量原文读，避免归一化后丢失。
  // 三源合并：传入值（云快照等未归一化原文）、镜像键原文、本地快照
  // userSettings 字段——只有其中一份存量时也不丢（接缝 P1-3）。
  let mirrorRaw = null, snapshotRaw = null
  try { mirrorRaw = JSON.parse(store?.getItem('ai-home.userSettings') || 'null') } catch { /* 损坏原文保留，迁移不覆盖 */ }
  try { snapshotRaw = JSON.parse(store?.getItem('ai-home.local.state') || 'null')?.userSettings } catch { /* 同上 */ }
  const source = mergeIdentitySources(userSettings, mirrorRaw, snapshotRaw)
  const migrated = migrateIdentityFromUserSettings(source, roomName)
  const { card } = mergeIdentityCards(existing, migrated.card)
  let saved
  try { saved = saveIdentityCard(card, store) }
  catch (error) {
    // 身份卡损坏：不覆盖、不设迁移标记，本轮用空壳继续，诊断已明示
    if (error?.code === 'CORRUPT_CORE_BLOCKED') return existing
    throw error
  }
  try { centralSet(store, IDENTITY_MIGRATED_KEY, '2') } catch { /* 下次再迁，合并幂等 */ }
  return saved
}

// 镜像写回守卫（接缝 P1-3）：avatar-only 兼容层写回旧键之前先迁移；
// 迁移未完成（身份卡损坏/写闸拒绝，标记未立）且旧键原文仍带身份
// 字段时返回 false，调用方不得写回抹掉唯一存量。迁移完成或旧键
// 本无身份字段时返回 true 照常写。
export function identityMigratedBeforeMirrorWrite(userSettings, roomName = '', storage) {
  const store = storageOf(storage)
  try { ensureIdentityMigrated(userSettings, roomName, store) } catch { /* 下面按标记判定 */ }
  let marker = null
  try { marker = store?.getItem(IDENTITY_MIGRATED_KEY) } catch { marker = null }
  if (marker === '2') return true
  let raw = null
  try { raw = JSON.parse(store?.getItem('ai-home.userSettings') || 'null') } catch { return false }
  const hasIdentity = raw && typeof raw === 'object' && Object.values(raw).some(v =>
    v && typeof v === 'object' && IDENTITY_SOURCE_FIELDS.some(field => typeof v[field] === 'string' && v[field]))
  return !hasIdentity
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
// 清表范围不得大于迁移范围：归属发现覆盖已移除助手与未知归属
// （未知归属迁入 assistant-unknown core 保留并明示），relations 映射
// 线索，memoryControls 非销毁行保留不删，解析失败/损坏 core 不清
// 任何旧数据。全部落 core 并回读校验后才选择性清理已迁行/键。
export const UNKNOWN_PERSON = 'assistant-unknown'
const parseJson = raw => { try { return JSON.parse(raw || 'null') } catch { return null } }
const ownerOf = row => {
  const owner = row?.person || row?.assistantId || row?.assistant_id
  return typeof owner === 'string' && owner.trim() && !['__proto__','constructor','prototype'].includes(owner) ? owner : UNKNOWN_PERSON
}
const decodeSuffix = suffix => { try { return decodeURIComponent(suffix) } catch { return suffix } }
function emptyBucket() {
  return { entries: [], summaries: [], traits: [], relations: [], tombstones: [], destroyedPrints: [] }
}
function legacyLocalHarvest(store, knownPeople = []) {
  const buckets = new Map()
  const bucket = person => {
    if (!buckets.has(person)) buckets.set(person, emptyBucket())
    return buckets.get(person)
  }
  const problems = [] // {key, reason} 解析失败的键保留不清
  const readKey = key => {
    let raw = null
    try { raw = store?.getItem(key) } catch { raw = null }
    if (raw === null || raw === undefined || raw === '') return { present: false, value: null }
    try { return { present: true, value: JSON.parse(raw) } }
    catch { problems.push({ key, reason: 'JSON 解析失败' }); return { present: true, value: null, corrupt: true } }
  }
  // 旧形态收集与备份恢复共用 memoryCore 单源：字符串化/前缀/
  // 围栏/NDJSON 保 L3、集合单对象归当前人、嵌套未知归 unknown
  // 不 invent person、混合/嵌套数组能迁全迁。未抢救部分记
  // problems，旧键保留不清，不静默丢。
  const addCollected = (value, keyForProblem) => {
    if (value === null || value === undefined || value === '') return
    const { entries, warnings, unresolved } = collectLegacyMemoryEntries(value,
      { label: '旧记忆 ' + keyForProblem, map: true, knownPeople })
    for (const entry of entries) bucket(entry.person).entries.push(entry.row)
    if (unresolved) problems.push({ key: keyForProblem, reason: warnings.join('；') || '部分内容未抢救' })
    else if (warnings.length) recordUserNotice(warnings.join('；'), '记忆迁移')
  }
  const records = readKey('ai-home.local.memoryRecords')
  if (records.present && !records.corrupt) addCollected(records.value, 'ai-home.local.memoryRecords')
  for (const key of ['ai-home.memoryEntries', 'ai-home.memory']) {
    const { present, value, corrupt } = readKey(key)
    if (present && !corrupt) addCollected(value, key)
  }
  const snapshot = readKey('ai-home.local.state')
  const snapshotValue = snapshot.present && !snapshot.corrupt
    ? (typeof snapshot.value === 'string' ? parseStructuredJsonText(snapshot.value) : snapshot.value) : null
  if (snapshotValue && typeof snapshotValue === 'object') {
    addCollected(snapshotValue.memoryEntries, 'ai-home.local.state#memoryEntries')
    addCollected(snapshotValue.memory, 'ai-home.local.state#memory')
  }
  // 按人散键：枚举发现全部归属（含已移除助手）
  const keys = []
  try { for (let i = 0; i < (store?.length || 0); i++) { const k = store.key(i); if (k) keys.push(k) } } catch { /* 枚举失败下面按已知人兜底 */ }
  for (const key of keys) {
    if (key.startsWith('ai-home.midTermMemory.')) {
      const person = decodeSuffix(key.slice('ai-home.midTermMemory.'.length))
      const { present, value, corrupt } = readKey(key)
      if (!present || corrupt) continue
      const summaries = summariesFromLegacyMidTerm(value)
      if (summaries.length || Array.isArray(value) || value?.days) bucket(person).summaries.push(...summaries)
      else if (value && (typeof value !== 'object' || Object.keys(value).length))
        problems.push({ key, reason: '中期记忆形状无法解析，未抢救' })
    }
    if (key.startsWith('ai-home.profileTraits.')) {
      const person = decodeSuffix(key.slice('ai-home.profileTraits.'.length))
      const { present, value, corrupt } = readKey(key)
      if (!present || corrupt) continue
      const rows = traitsFromLegacyProfile(value)
      if (rows.length || Array.isArray(value) || Array.isArray(value?.traits)) bucket(person).traits.push(...rows)
      else if (value && (typeof value !== 'object' || Object.keys(value).length))
        problems.push({ key, reason: '画像形状无法解析，未抢救' })
    }
    if (key.startsWith('ai-home.destroyedIntercept.v1.')) {
      const person = decodeSuffix(key.slice('ai-home.destroyedIntercept.v1.'.length))
      const { present, value, corrupt } = readKey(key)
      if (!present || corrupt) continue
      const printsValue = typeof value === 'string' ? parseStructuredJsonText(value) : value
      const prints = (Array.isArray(printsValue) ? printsValue.flat(Infinity) : [])
        .filter(x => typeof x === 'string')
      if (prints.length || Array.isArray(printsValue)) bucket(person).destroyedPrints.push(...prints)
      else if (value) problems.push({ key, reason: '销毁指纹形状无法解析，未抢救' })
    }
  }
  return { buckets, problems }
}
const LEGACY_IDB_TABLES = ['items', 'userProfiles', 'assistantProfiles', 'procedures', 'memoryRelations', 'memoryControls']
async function readLegacyIdb(db) {
  if (!db) return null
  const names = LEGACY_IDB_TABLES.filter(n => db.objectStoreNames.contains(n))
  const out = { buckets: new Map(), counts: {}, rowsByTable: {}, retainedControls: 0 }
  if (!names.length) return out
  const bucket = person => {
    if (!out.buckets.has(person)) out.buckets.set(person, emptyBucket())
    return out.buckets.get(person)
  }
  return new Promise((resolve, reject) => {
    const tx = db.transaction(names, 'readonly')
    let pending = names.length
    for (const name of names) {
      const req = tx.objectStore(name).getAll()
      req.onsuccess = () => {
        const rows = req.result || []
        out.counts[name] = rows.length
        out.rowsByTable[name] = rows
        for (const row of rows) {
          if (!row || typeof row !== 'object') continue
          const owner = ownerOf(row)
          if (name === 'items') bucket(owner).entries.push(row)
          else if (name === 'memoryRelations') bucket(owner).relations.push(row)
          else if (name === 'memoryControls') {
            if (String(row.id || '').startsWith('destroyed:'))
              bucket(owner).tombstones.push({ legacyId: row.memoryId || String(row.id).slice(10), destroyedAt: row.destroyedAt,
                ...(row.prints !== undefined ? { prints: row.prints } : {}), ...(row.norm ? { norm: row.norm } : {}),
                ...(row.norms !== undefined ? { norms: row.norms } : {}),
                ...(row.fingerprint ? { fingerprint: row.fingerprint } : {}),
                ...(row.fingerprints !== undefined ? { fingerprints: row.fingerprints } : {}) })
            else out.retainedControls++ // 非销毁控制行保留不删（策略等活数据）
          }
          else bucket(owner).traits.push(row)
        }
        if (!--pending) resolve(out)
      }
      req.onerror = () => reject(req.error || new Error('旧记忆库读取失败'))
    }
    tx.onerror = () => reject(tx.error || new Error('旧记忆库读取失败'))
  })
}
// 选择性删已迁行：memoryControls 只删 destroyed: 行，其余表删已读行；
// 构造不出主键的行保留并报告，不整表 clear。
async function clearLegacyIdb(db, legacy) {
  if (!db || !legacy) return { retained: 0 }
  const names = LEGACY_IDB_TABLES.filter(n => db.objectStoreNames.contains(n) && (legacy.rowsByTable[n] || []).length)
  if (!names.length) return { retained: 0 }
  let retained = 0
  await new Promise((resolve, reject) => {
    const tx = db.transaction(names, 'readwrite')
    for (const name of names) {
      const store = tx.objectStore(name)
      for (const row of legacy.rowsByTable[name] || []) {
        if (name === 'memoryControls' && !String(row?.id || '').startsWith('destroyed:')) { retained++; continue }
        const keyPath = store.keyPath
        const key = Array.isArray(keyPath) ? keyPath.map(field => row?.[field]) : row?.[keyPath]
        if ((Array.isArray(key) && key.some(v => v === undefined || v === null)) || key === undefined || key === null) { retained++; continue }
        store.delete(key)
      }
    }
    tx.oncomplete = () => resolve()
    tx.onerror = tx.onabort = () => reject(tx.error || new Error('旧记忆表清理失败'))
  })
  return { retained }
}
const LEGACY_LOCAL_PREFIXES = ['ai-home.midTermMemory.', 'ai-home.profileTraits.', 'ai-home.memoryAuto', 'ai-home.memoryModels',
  'ai-home.destroyedIntercept.', 'ai-home.injectionCooldown', 'ai-home.vectorFullSync.', 'ai-home.repeatedMentionScan.',
  'ai-home.memoryDebug.', 'ai-home.latentWindow.']
function clearLegacyLocal(store, migratedPeople, problemKeys) {
  const keys = []
  try {
    for (let i = 0; i < (store?.length || 0); i++) {
      const key = store.key(i)
      if (key) keys.push(key)
    }
  } catch { return }
  for (const key of keys) {
    if (problemKeys.has(key)) continue // 解析失败保留原文不清
    let clear = false
    if (['ai-home.local.memoryRecords', 'ai-home.memoryEntries', 'ai-home.memory'].includes(key)) clear = true
    else {
      const prefix = LEGACY_LOCAL_PREFIXES.find(p => key === p || key.startsWith(p))
      if (prefix) {
        const suffix = key.slice(prefix.length).replace(/^\./, '').replace(/^v1\./, '')
        // 无后缀全局键或归属已迁的人才清；未知归属散键保留
        clear = !suffix || migratedPeople.has(decodeSuffix(suffix)) || migratedPeople.has(suffix)
      }
    }
    if (clear) { try { centralRemove(store, key) } catch { /* 下次再清 */ } }
  }
}
const bucketHasData = b => !!(b && (b.entries.length || b.summaries.length || b.traits.length ||
  b.relations.length || b.tombstones.length || b.destroyedPrints.length))
// 全量迁移：幂等（legacyId/同文去重）。全部落 core 并回读校验后才
// 选择性清已迁行/键；损坏 core/解析失败/IDB 读取失败不清理对应旧数据。
export async function migrateLegacyMemoryOnce(people, { storage, db, openDb } = {}) {
  const store = storageOf(storage)
  const knownPeople = [...new Set((people || []).filter(Boolean))]
  if (!knownPeople.length) return { migrated: false, reports: {} }
  let legacy = null, idbError = '', idbHandle = null
  try {
    idbHandle = db || (openDb ? await openDb() : null)
    legacy = await readLegacyIdb(idbHandle)
  } catch (error) { idbError = error instanceof Error ? error.message : String(error) }
  const local = legacyLocalHarvest(store, knownPeople)
  const buckets = new Map()
  const mergeBucket = (person, b) => {
    if (!buckets.has(person)) buckets.set(person, emptyBucket())
    const target = buckets.get(person)
    for (const field of Object.keys(target)) target[field].push(...(b[field] || []))
  }
  for (const [person, b] of local.buckets) mergeBucket(person, b)
  if (legacy) for (const [person, b] of legacy.buckets) mergeBucket(person, b)
  const persons = [...new Set([...knownPeople, ...[...buckets.keys()].filter(p => bucketHasData(buckets.get(p)))])]
  const anyLegacy = persons.some(p => bucketHasData(buckets.get(p)))
  if (!anyLegacy) {
    if (local.problems.length)
      recordUserNotice('旧记忆散键解析失败已保留未清理：' + local.problems.map(p => p.key).join('、'), '记忆迁移')
    return { migrated: false, reports: {}, problems: local.problems }
  }
  // 损坏 core 预检：任一目标损坏整批不迁不清，诊断明示
  const corruptPeople = persons.filter(p => bucketHasData(buckets.get(p)) && isCoreCorrupt(p, store))
  if (corruptPeople.length) {
    const message = '记忆 core 损坏（' + corruptPeople.join('、') + '），旧记忆未迁移、旧表/旧键未清理；请先从备份恢复或在记忆页确认放弃损坏原文'
    recordUserNotice(message, '记忆迁移')
    throw new Error(message)
  }
  const reports = {}
  const migratedPeople = new Set()
  for (const person of persons) {
    const b = buckets.get(person)
    if (!bucketHasData(b)) { reports[person] = readCoreState(person, store).migrationReport; continue }
    // 夜梦排程先搬家再清 memoryAuto 散键
    try { readDreamSchedule(person, store) } catch { /* 排程读失败不挡记忆迁移 */ }
    const { state, report } = migrateLegacyToCore({
      entries: b.entries, summaries: b.summaries, traits: b.traits, relations: b.relations,
      tombstones: b.tombstones, destroyedPrints: b.destroyedPrints,
      existing: readCoreState(person, store),
    })
    const saved = saveCoreState(person, state, store)
    // 回读校验：绕缓存读落盘原文，记录/墓碑数一致才算成功
    cache.delete(coreKey(person))
    let back = null
    try { back = JSON.parse(store?.getItem(coreKey(person)) || 'null') } catch { back = null }
    if (!back || !Array.isArray(back.records) || back.records.length !== saved.records.length ||
        (back.tombstones || []).length !== saved.tombstones.length)
      throw new Error('记忆迁移回读校验失败（' + person + '），旧数据未清理')
    reports[person] = report
    migratedPeople.add(person)
    try { centralSet(store, CORE_MIGRATED_PREFIX + person, JSON.stringify(report)) } catch { /* 报告键失败不挡迁移 */ }
  }
  if (buckets.has(UNKNOWN_PERSON) && bucketHasData(buckets.get(UNKNOWN_PERSON)))
    recordUserNotice('旧记忆里有未知归属条目，已迁入保留库（' + UNKNOWN_PERSON + '）未丢弃，可在备份中查看', '记忆迁移')
  if (local.problems.length)
    recordUserNotice('旧记忆部分散键解析失败已保留未清理：' + local.problems.map(p => p.key).join('、'), '记忆迁移')
  if (idbError) {
    recordUserNotice('旧记忆库读取失败（' + idbError + '），已迁移本机散键部分，旧表未清理，下次打开重试', '记忆迁移')
    return { migrated: anyLegacy, reports, idbError, problems: local.problems }
  }
  let retained = legacy?.retainedControls || 0
  if (anyLegacy) {
    const cleared = await clearLegacyIdb(idbHandle, legacy)
    retained += cleared.retained
    clearLegacyLocal(store, migratedPeople, new Set(local.problems.map(p => p.key)))
  }
  return { migrated: anyLegacy, reports, retained, problems: local.problems }
}
