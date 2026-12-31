import {mergeConversationMaps,restoreConversationLists,pickActiveConversationIds,pickActiveMessagesFromSnapshot} from './cloudRecovery.mjs'
import {applyLargeChatRestore,isChatQuota,largeChatEnabled,readChatStorage,readCompleteLargeChats,readCompleteGroupChat,CHAT_CONVERSATIONS,CHAT_MESSAGES,CHAT_ACTIVE} from './largeChatStore.mjs'
import {applyIdbRestore,heavyLocalEntries,idbStateWarmed,isHeavyLocalKey,purgeStateHeavyFields,readHeavyLocal,readLocalStateSync,removeHeavyLocal,warmupIdbState,writeHeavyLocal} from './idbStateStore.mjs'
import { mergeAssistantChatRestore } from './backupAssistant.mjs'
import { restoreDreamData } from './dreamStore.mjs'
import { restoreTurnEmotions } from './emotionStore.mjs'
import { canonicalStringList, canonicalTombstones, collectLegacyMemoryEntries, migrateLegacyToCore, mergeCoreStates, mergeIdentityCards, migrateIdentityFromUserSettings, normalizeIdentityCard, normalizeMemoryState, parseMaybeJson, parseStructuredJsonText, summariesFromLegacyMidTerm, traitsFromLegacyProfile } from './memoryCore.mjs'
import { stripLatentFromLocalMap } from './backups.mjs'
import { restoreAlbumSnapshot } from './albumStore.mjs'
import { isWholeBackupKey, validateRestoreCoreKeys } from './backups.mjs'
import { pulseOwnerFromStorageKey, pulseStateForRestore, notifyPulseChanged } from './autonomyPulse.mjs'
import { PULSE_SURFACE_STORAGE_KEY, pulseSurfacesForRestore, notifyPulseSurfaceChanged } from './pulseSurfaces.mjs'
import { WORKFLOW_STORAGE_KEY, workflowsForRestore } from './workflows.mjs'
import { LIFE_EVENT, LIFE_STORAGE_PREFIX, lifeStateForRestore } from './autonomyLife.mjs'
import { acquireRestoreWriteGate, beginRestoreJournal, clearRestoreJournal, markRestoreCommittedAwaitingReload, orphanRestoreJournal } from './restoreWriteGate.mjs'
import { isCorruptBackupKey, preserveCorruptRawDetailed } from './corruptBackup.mjs'
import { recordUserNotice } from './safeMode.mjs'
import { slimCategoryOfKey, SLIM_SNAPSHOT_FIELDS, mergeBackupPolicyValues, isBackupBoundaryMergeKey, mergeBackupBoundaryValue, isSettingsSmallKey, mergeSettingsSmallValue } from './backupSlim.mjs'
import { mergeTokenLedgerValues } from './tokenLedger.mjs'
import { PENDING_STORAGE_KEY, loadPendingSends, setPending, reconcilePendingAfterRestore } from './pendingSend.mjs'
import { CIRCLE_QUEUE_KEY, loadCircleQueue, reconcileCircleQueueAfterRestore } from './circleQueue.mjs'
import { mergeMediaUsageRows } from './usageLedger.mjs'

const SNAPSHOT_KEY = 'ai-home.local.state'
// 销毁拦截指纹（Latent 活副本拦截）与销毁标记同级：恢复永不删、
// 永不被旧备份覆盖回退，只做并集。旧实现它归设置类，回到那一天
// 的 replace 会删掉销毁后登记的指纹、旧设置恢复会拿旧指纹盖新
// 指纹，已销毁事实经 Latent 复活带回。
export const DESTROYED_INTERCEPT_PREFIX = 'ai-home.destroyedIntercept.v1.'
const parsePrints = raw => {
  // 双重编码/对象映射/前缀/围栏/NDJSON 形态也抢救：值是 prints
  // 数组或键即指纹；NDJSON 多段合并，不静默丢销毁指纹。
  const rows = typeof raw === 'string' ? parseStructuredJsonText(raw) : parseMaybeJson(raw)
  if (Array.isArray(rows) && rows.some(r => Array.isArray(r) || (r && typeof r === 'object')))
    return rows.flatMap(r => parsePrints(r))
  if (Array.isArray(rows)) return rows.filter(row => typeof row === 'string')
  if (rows && typeof rows === 'object')
    return Object.entries(rows).flatMap(([k, v]) => Array.isArray(v) ? v.filter(x => typeof x === 'string') : [k])
  return []
}


const LEGACY_LOCAL_KEYS = ['ai-home.local.memoryRecords', 'ai-home.memoryEntries', 'ai-home.memory']
const LEGACY_PREFIXES = ['ai-home.midTermMemory.', 'ai-home.profileTraits.', 'ai-home.memoryAuto', 'ai-home.memoryModels', 'ai-home.destroyedIntercept.', 'ai-home.injectionCooldown', 'ai-home.vectorFullSync.', 'ai-home.repeatedMentionScan.', 'ai-home.memoryDebug.', 'ai-home.latentWindow.']
// 双重编码（JSON 串里再包 JSON 串）逐层解，抢救面不因多一层编码丢
const parseJson = raw => {
  if (typeof raw !== 'string') return raw
  try {
    let value = JSON.parse(raw)
    for (let i = 0; i < 3 && typeof value === 'string'; i++) {
      const next = parseMaybeJson(value)
      if (next === value) break
      value = next
    }
    return value
  } catch {
    // 前缀/围栏/NDJSON 字符串同样提取解析，不整份当损坏丢弃
    const structured = parseStructuredJsonText(raw)
    return structured === undefined ? null : structured
  }
}
// 外层 JSON 编码先解（恢复集里键值本就是 JSON 串，不误报
// 字符串化）；解不出（NDJSON/前缀/围栏/纯文本）原样交收集器。
const decodeOuter = raw => {
  if (typeof raw !== 'string') return raw
  try { return JSON.parse(raw) } catch { return raw }
}
const isPlain = v => !!v && typeof v === 'object' && !Array.isArray(v)
// 当前 core/身份卡形状（与 memoryCoreStore 同口径，本地判定免环）：
// 缺 records/fields 不算损坏——墓碑/rejected/禁用称呼仍要抢救 scrub；
// 数组字段异形/解析失败才算损坏。
const validCurrentCore = v => isPlain(v)
  && ['records','unresolved','threads','notes','tombstones','rejected'].every(k => v[k] === undefined || Array.isArray(v[k]))
  // 墓碑/rejected 条目异形（嵌套数组/字符串条目）也算损坏走抢救+警告，
  // 不静默丢销毁标记；抢救归一化在 normalizeMemoryState 里做。
  && (v.tombstones === undefined || v.tombstones.every(isPlain))
  && (v.rejected === undefined || v.rejected.every(x => typeof x === 'string'))
  && (v.surfaced === undefined || isPlain(v.surfaced))
const validCurrentIdentity = v => isPlain(v)
  && (v.fields === undefined || isPlain(v.fields))
  && ['bannedCallNames','history','proposals','migrationConflicts'].every(k => v[k] === undefined || Array.isArray(v[k]))
  // banned 嵌套数组/对象条目算损坏走抢救+警告，不整份丢禁用称呼
  && (v.bannedCallNames === undefined || v.bannedCallNames.every(x => typeof x === 'string'))

// 旧备份改道：legacy 条目/中期{days}/画像{traits}/快照 memory map/
// server.memory/销毁指纹/墓碑全部迁入 core，旧键从恢复集剔除不落回
// 旧管线。merge 并集当前+恢复包；replace 回到那一天只用恢复包
// （当前记录/身份不并入），但当前墓碑/rejected/销毁指纹/禁用称呼
// 仍 scrub 恢复包，已销毁/已拒绝/禁用永不因 replace 复活。
// 当前 core/身份卡损坏时恢复是修复手段，但不许静默覆盖：原文先
// 保留到 .corrupt-backup + 诊断明示，可解析部分（墓碑/rejected/
// 禁用）抢救出来 scrub 恢复包；解析不出的部分明示无法 scrub。
// replace 时当前独有人（恢复包没有）core 同样保墓碑/rejected
// 壳，不随删键整份丢掉。
export function transformLegacyRestore(storage, restoredIn, { memoryBackup, memoryTombstones, serverMemory, replace = false } = {}) {
  const restored = stripLatentFromLocalMap({ ...restoredIn })
  const report = { migrated: 0, conflicts: [], people: [], warnings: [] }
  const warn = message => { report.warnings.push(message); recordUserNotice(message, '备份恢复') }
  // 读当前值：损坏保留原文+明示，返回抢救归一化后的对象（或 null）。
  // 抢救面：双重编码、顶层数组、tombstones 对象映射/字符串化、
  // bannedCallNames 字符串化、norm-only 墓碑都先归一化再 scrub；
  // 警告按实际抢救到的条数说话，抢救不到不假装 scrub 过。
  const readCurrent = (key, validate, label, kind) => {
    let raw = null
    try { raw = storage?.getItem(key) } catch { raw = null }
    if (raw === null || raw === undefined || raw === '') return null
    let parsed = null, parseOk = true, doubleEncoded = false
    try {
      parsed = JSON.parse(raw)
      for (let i = 0; i < 3 && typeof parsed === 'string'; i++) {
        const next = parseMaybeJson(parsed)
        if (next === parsed) break
        parsed = next; doubleEncoded = true
      }
    } catch {
      const structured = parseStructuredJsonText(raw)
      if (structured && typeof structured === 'object') { parsed = structured; doubleEncoded = true }
      else parseOk = false
    }
    if (parseOk && parsed === null) return null
    const salvaged = !parseOk || !parsed || typeof parsed !== 'object' ? null
      : kind === 'core' ? normalizeMemoryState(parsed,{preserveLegacyCandidates:true})
      : kind === 'identity' ? normalizeIdentityCard(parsed)
      : isPlain(parsed) ? parsed : null
    const ok = parseOk && !doubleEncoded && validate(parsed)
    if (!ok) {
      const detail = preserveCorruptRawDetailed(storage, key, raw)
      let salvageNote
      if (!parseOk || salvaged === null) {
        salvageNote = '；原文无法解析，其中墓碑/禁用无法抢救 scrub，请留意已销毁内容可能需重新销毁'
      } else if (kind === 'core') {
        const marks = (salvaged.tombstones?.length || 0) + (salvaged.rejected?.length || 0)
        salvageNote = marks
          ? '；已抢救 ' + marks + ' 条墓碑/rejected 标记并 scrub 恢复内容'
          : '；未抢救到墓碑/rejected 标记（原文中没有可识别的销毁标记），请留意已销毁内容可能需重新销毁'
        if (!replace && salvaged.records?.length)
          salvageNote += '，可解析的 ' + salvaged.records.length + ' 条记录已并入'
      } else if (kind === 'identity') {
        const banned = salvaged.bannedCallNames?.length || 0
        salvageNote = banned
          ? '；已抢救 ' + banned + ' 个禁用称呼并 scrub 恢复内容'
          : '；未抢救到禁用称呼（原文中没有可识别的禁用标记）'
      } else {
        salvageNote = '；可解析部分已抢救'
      }
      warn(label + '当前数据损坏（' + key + '）' + (detail.preserved
        ? '，原文已保留到 ' + detail.backupKey
        : '，原文未能保留，恢复覆盖当前键后无法找回') + salvageNote)
    }
    return salvaged
  }
  const perPerson = new Map()
  const bucket = person => {
    if (!perPerson.has(person)) perPerson.set(person, { entries: [], summaries: [], traits: [], destroyedPrints: [], destroyedIds: [], tombstones: [] })
    return perPerson.get(person)
  }
  const decodeSuffix = suffix => { try { return decodeURIComponent(suffix) } catch { return suffix } }
  // 旧记忆形态收集走 memoryCore 单源（collectLegacyMemoryEntries）：
  // per-person 字符串化/前缀/围栏/NDJSON 提取保 L3，解析不出整段
  // 丢弃+警告绝不 L1 原文落库；集合单对象归当前人，嵌套未知
  // 归 assistant-unknown+警告不 invent person，混合/顶层嵌套
  // 数组能迁全迁、不能迁明示警告不静默丢。
  const knownPeople = []
  const noteKnownPerson = key => {
    if (key?.startsWith('ai-home.memoryCore.')) {
      const person = key.slice('ai-home.memoryCore.'.length)
      if (person && !knownPeople.includes(person)) knownPeople.push(person)
    }
  }
  for (const key of Object.keys(restored)) noteKnownPerson(key)
  try { for (let i = 0; i < (storage?.length || 0); i++) noteKnownPerson(storage.key(i)) } catch { /* 枚举失败按形态判定 */ }
  const addMap = (value, label = '旧记忆') => {
    if (value === null || value === undefined || value === '') return
    const { entries, warnings } = collectLegacyMemoryEntries(value, { label, map: true, knownPeople })
    for (const warning of warnings) warn(warning)
    for (const entry of entries) bucket(entry.person).entries.push(entry.row)
  }
  addMap(decodeOuter(memoryBackup), '记忆备份')
  if (serverMemory) addMap(decodeOuter(serverMemory), '服务器记忆')
  addMap(decodeOuter(restored['ai-home.local.memoryRecords']), '旧记忆键 ai-home.local.memoryRecords')
  addMap(decodeOuter(restored['ai-home.memoryEntries']), '旧记忆键 ai-home.memoryEntries')
  addMap(decodeOuter(restored['ai-home.memory']), '旧记忆键 ai-home.memory')
  // 快照内旧字段（memory/memoryEntries 是 per-person map 真实形状）。
  // 快照 core/identityCard/memory 各层字符串化同抢救口径：旧实现
  // snapshot.memoryCore[person] 是字符串就整份跳过、墓碑静默丢，
  // 已销毁内容经恢复复活且无任何警告。抢救按实际条数警告，
  // 抢救不到明说未抢救，不假装 scrub 过。
  let snapshotBanned = []
  const snapshot = parseJson(restored[SNAPSHOT_KEY])
  if (snapshot && typeof snapshot === 'object' && !Array.isArray(snapshot)) {
    for (const field of ['memoryEntries', 'memory']) {
      const rawMap = snapshot[field]
      if (rawMap === undefined) continue
      addMap(rawMap, '快照 ' + field)
    }
    if (snapshot.memoryCore !== undefined) {
      const containerStringified = typeof snapshot.memoryCore === 'string'
      const containerRaw = parseStructuredJsonText(snapshot.memoryCore)
      const container = Array.isArray(containerRaw)
        ? Object.assign({}, ...containerRaw.filter(c => c && typeof c === 'object' && !Array.isArray(c)))
        : containerRaw
      if (!container || typeof container !== 'object' || Array.isArray(container)) {
        if (containerStringified || snapshot.memoryCore)
          warn('快照 memoryCore 形态无法解析，未抢救到墓碑/rejected 标记，请留意已销毁内容可能需重新销毁')
      } else {
        let containerMarks = 0
        for (const [person, core] of Object.entries(container)) {
          const parsedCore = typeof core === 'string' ? parseStructuredJsonText(core) : parseMaybeJson(core)
          const salvagedCore = parsedCore && typeof parsedCore === 'object'
            ? normalizeMemoryState(parsedCore,{preserveLegacyCandidates:true}) : null
          const marks = salvagedCore ? salvagedCore.tombstones.length + salvagedCore.rejected.length : 0
          containerMarks += marks
          const abnormalFields = isPlain(parsedCore) && ['records', 'tombstones', 'rejected']
            .some(k => parsedCore[k] !== undefined && (!Array.isArray(parsedCore[k])
              || parsedCore[k].some(x => Array.isArray(x))))
          if (typeof core === 'string' || abnormalFields)
            warn('快照记忆（' + person + '）' + (typeof core === 'string' ? '字符串化' : '字段异形') + '，'
              + (marks ? '已抢救 ' + marks + ' 条墓碑/rejected 标记并 scrub 恢复内容'
                : salvagedCore?.records.length ? '已抢救 ' + salvagedCore.records.length + ' 条记录，未抢救到墓碑/rejected 标记'
                : '未抢救到墓碑/rejected 标记，请留意已销毁内容可能需重新销毁'))
          if (!salvagedCore) continue
          // 快照 core 同抢救口径：顶层数组/墓碑映射/字符串化也搬，
          // 不以 records 数组为门槛丢销毁标记；纯空壳不搬。恢复集
          // 已有该人 core 时至少把快照墓碑/rejected 并入 scrub。
          if (!salvagedCore.records.length && !salvagedCore.tombstones.length && !salvagedCore.rejected.length) continue
          const existingRaw = parseJson(restored['ai-home.memoryCore.' + person])
          if (existingRaw && typeof existingRaw === 'object') {
            restored['ai-home.memoryCore.' + person] = JSON.stringify(mergeCoreStates(
              normalizeMemoryState(existingRaw,{preserveLegacyCandidates:true}),
              { records: [], unresolved: [], threads: [], notes: [],
                tombstones: salvagedCore.tombstones, rejected: salvagedCore.rejected, surfaced: {} }))
          } else {
            restored['ai-home.memoryCore.' + person] = JSON.stringify(salvagedCore)
          }
        }
        if (containerStringified)
          warn('快照 memoryCore 字符串化，' + (containerMarks
            ? '已抢救 ' + containerMarks + ' 条墓碑/rejected 标记并 scrub 恢复内容'
            : '未抢救到墓碑/rejected 标记，请留意已销毁内容可能需重新销毁'))
      }
    }
    if (snapshot.identityCard !== undefined) {
      const parsedCardRaw = typeof snapshot.identityCard === 'string' ? parseStructuredJsonText(snapshot.identityCard) : parseMaybeJson(snapshot.identityCard)
      const parsedCard = Array.isArray(parsedCardRaw) ? parsedCardRaw.find(c => c && typeof c === 'object') : parsedCardRaw
      const salvagedCard = parsedCard && typeof parsedCard === 'object'
        ? normalizeIdentityCard(parsedCard) : null
      snapshotBanned = salvagedCard?.bannedCallNames || []
      const bannedAbnormal = isPlain(parsedCard) && parsedCard.bannedCallNames !== undefined
        && (!Array.isArray(parsedCard.bannedCallNames)
          || parsedCard.bannedCallNames.some(x => typeof x !== 'string'))
      if (typeof snapshot.identityCard === 'string' || bannedAbnormal)
        warn('快照身份卡' + (typeof snapshot.identityCard === 'string' ? '字符串化' : '禁用称呼异形') + '，'
          + (snapshotBanned.length ? '已抢救 ' + snapshotBanned.length + ' 个禁用称呼并 scrub 恢复内容'
            : '未抢救到禁用称呼'))
      // 独立身份键优先字段；快照禁用称呼无论如何并入 scrub，
      // 不因独立键存在就把快照里的禁用丢掉。
      if (salvagedCard && !restored['ai-home.identityCard'])
        restored['ai-home.identityCard'] = JSON.stringify(salvagedCard)
    }
    delete snapshot.memory; delete snapshot.memoryEntries; delete snapshot.memoryCore; delete snapshot.identityCard
    restored[SNAPSHOT_KEY] = JSON.stringify(snapshot)
  }
  for (const key of Object.keys(restored)) {
    if (key.startsWith('ai-home.midTermMemory.')) {
      const person = decodeSuffix(key.slice('ai-home.midTermMemory.'.length))
      const summaries = summariesFromLegacyMidTerm(decodeOuter(restored[key]))
      if (!summaries.length && restored[key] && !['{}', '[]', 'null'].includes(String(restored[key]).trim()))
        warn('中期记忆（' + person + '）形状无法解析，未抢救到其中摘要')
      bucket(person).summaries.push(...summaries)
    }
    if (key.startsWith('ai-home.profileTraits.')) {
      const person = decodeSuffix(key.slice('ai-home.profileTraits.'.length))
      const traits = traitsFromLegacyProfile(decodeOuter(restored[key]))
      if (!traits.length && restored[key] && !['{}', '[]', 'null'].includes(String(restored[key]).trim()))
        warn('画像（' + person + '）形状无法解析，未抢救到其中画像')
      bucket(person).traits.push(...traits)
    }
    if (key.startsWith(DESTROYED_INTERCEPT_PREFIX)) {
      const person = decodeSuffix(key.slice(DESTROYED_INTERCEPT_PREFIX.length))
      const prints = parsePrints(restored[key])
      if (!prints.length && restored[key] && !['{}', '[]', 'null'].includes(String(restored[key]).trim()))
        warn('销毁指纹（' + person + '）形状无法解析，未抢救到销毁标记，请留意已销毁内容可能需重新销毁')
      bucket(person).destroyedPrints.push(...prints)
    }
  }
  // 当前本机销毁指纹也并入（恢复永不删销毁标记，replace 同样 scrub）
  try {
    for (let i = 0; i < (storage?.length || 0); i++) {
      const key = storage.key(i)
      if (key?.startsWith(DESTROYED_INTERCEPT_PREFIX))
        bucket(decodeSuffix(key.slice(DESTROYED_INTERCEPT_PREFIX.length))).destroyedPrints.push(...parsePrints(storage.getItem(key)))
    }
  } catch { /* 枚举失败至少保恢复包内指纹 */ }
  // memoryTombstones 同抢救口径：数组/字符串化/对象映射/norm-only/
  // legacyId-only 都认，不因形态丢销毁标记。
  for (const t of canonicalTombstones(typeof memoryTombstones === 'string' ? parseStructuredJsonText(memoryTombstones) : memoryTombstones)) {
    const person = t.person || t.assistantId || 'assistant-unknown'
    if (t.legacyId) bucket(person).destroyedIds.push(t.legacyId)
    if (Array.isArray(t.prints)) bucket(person).destroyedPrints.push(...t.prints)
    bucket(person).tombstones.push(t)
  }
  // core 合并：merge=当前+恢复包+legacy；replace=恢复包+legacy，
  // 当前只贡献墓碑/rejected scrub，不贡献记录。当前归属一律全枚举
  // （含 replace 时恢复包没有的独有人/unknown/已移除）：独有人
  // 记录随 replace 删，但墓碑/rejected 壳保留，不整份丢销毁标记。
  const corePersons = new Set([...perPerson.keys()])
  const addCoreKey = key => {
    if (!key?.startsWith('ai-home.memoryCore.')) return
    const person = key.slice('ai-home.memoryCore.'.length)
    if (person && !isCorruptBackupKey(key)) corePersons.add(person)
  }
  for (const key of Object.keys(restored)) addCoreKey(key)
  try {
    for (let i = 0; i < (storage?.length || 0); i++) addCoreKey(storage.key(i))
  } catch { /* 枚举失败至少保恢复包与指纹归属 */ }
  for (const person of corePersons) {
    const current = readCurrent('ai-home.memoryCore.' + person, validCurrentCore, '记忆', 'core')
    const incomingRaw = parseJson(restored['ai-home.memoryCore.' + person])
    const incoming = incomingRaw && typeof incomingRaw === 'object' ? normalizeMemoryState(incomingRaw,{preserveLegacyCandidates:true}) : null
    let merged
    if (replace) {
      const pending=incoming?.records?.filter(row=>row.state==='candidate'||row.state==='pending')||[]
      const ids=new Set(pending.flatMap(row=>[row.id,row.legacyId].filter(Boolean)))
      const decisions=(current?.records||[]).filter(row=>row.state!=='candidate'&&row.state!=='pending'&&[row.id,row.legacyId].some(id=>ids.has(id)))
      merged = mergeCoreStates(incoming, {records:decisions})
      if (current) {
        merged = mergeCoreStates(merged, { records: [], unresolved: [], threads: [], notes: [],
          tombstones: Array.isArray(current.tombstones) ? current.tombstones : [],
          rejected: Array.isArray(current.rejected) ? current.rejected : [], surfaced: {} })
      }
    } else {
      // 不以 records 字段为门槛：只有墓碑/rejected 的当前 core
      // 同样并入 scrub，缺字段不等于没销毁标记。
      merged = mergeCoreStates(current, incoming)
    }
    const b = perPerson.get(person)
    if (b && (b.entries.length || b.summaries.length || b.traits.length || b.destroyedPrints.length || b.destroyedIds.length || b.tombstones.length)) {
      const migrated = migrateLegacyToCore({ entries: b.entries, summaries: b.summaries, traits: b.traits,
        tombstones: b.tombstones, destroyedPrints: b.destroyedPrints, destroyedIds: b.destroyedIds, existing: merged })
      merged = migrated.state
      report.migrated += b.entries.length
      report.conflicts.push(...migrated.conflicts)
    }
    if (merged && (merged.records?.length || merged.tombstones?.length || merged.rejected?.length || incoming || (!replace && current))) {
      restored['ai-home.memoryCore.' + person] = JSON.stringify(merged)
      report.people.push(person)
    } else if (replace) {
      delete restored['ai-home.memoryCore.' + person]
    }
  }
  // 身份卡：merge=当前+恢复包；replace=恢复包（当前禁用称呼仍并入
  // 防复活）。当前卡损坏保留原文+明示，可解析的禁用抢救 scrub；
  // 不以 fields 为门槛，只有禁用称呼的卡同样算数。
  const currentCard = readCurrent('ai-home.identityCard', validCurrentIdentity, '身份卡', 'identity')
  const incomingCardRaw = parseJson(restored['ai-home.identityCard'])
  const incomingCard = incomingCardRaw && typeof incomingCardRaw === 'object' ? normalizeIdentityCard(incomingCardRaw) : null
  if (isPlain(incomingCardRaw) && incomingCardRaw.bannedCallNames !== undefined
    && (!Array.isArray(incomingCardRaw.bannedCallNames)
      || incomingCardRaw.bannedCallNames.some(x => typeof x !== 'string')))
    warn('恢复包身份卡禁用称呼异形（嵌套/字符串化），'
      + (incomingCard?.bannedCallNames.length
        ? '已抢救 ' + incomingCard.bannedCallNames.length + ' 个禁用称呼并 scrub 恢复内容'
        : '未抢救到禁用称呼'))
  const currentBanned = canonicalStringList(currentCard?.bannedCallNames)
  let card = replace
    ? mergeIdentityCards(incomingCard,
        currentBanned.length ? { fields: {}, bannedCallNames: currentBanned, history: [], proposals: [] } : null).card
    : mergeIdentityCards(currentCard, incomingCard).card
  const restoredUserSettings = parseJson(restored['ai-home.userSettings'])
  const userSettings = restoredUserSettings || (replace ? null : parseJson(storage?.getItem('ai-home.userSettings')))
  if (userSettings && typeof userSettings === 'object') {
    const migratedCard = migrateIdentityFromUserSettings(userSettings).card
    if (migratedCard) card = mergeIdentityCards(card, migratedCard).card
    if (replace && currentBanned.length) {
      card.bannedCallNames = [...new Set([...card.bannedCallNames, ...currentBanned])]
      if (card.bannedCallNames.includes(card.fields.callName)) card.fields.callName = ''
    }
    // userSettings 冻结头像-only
    const avatarOnly = {}
    for (const [person, v] of Object.entries(userSettings)) if (v && typeof v === 'object' && v.avatar) avatarOnly[person] = { avatar: v.avatar }
    if (restored['ai-home.userSettings']) restored['ai-home.userSettings'] = JSON.stringify(avatarOnly)
  }
  if (snapshotBanned.length) {
    card.bannedCallNames = [...new Set([...card.bannedCallNames, ...snapshotBanned])]
    if (card.bannedCallNames.includes(card.fields.callName)) card.fields.callName = ''
  }
  const cardHasContent = card && (Object.values(card.fields || {}).some(v => typeof v === 'string' && v.trim())
    || (card.bannedCallNames || []).length || incomingCard || (!replace && currentCard))
  if (cardHasContent) {
    restored['ai-home.identityCard'] = JSON.stringify(card)
    restored['ai-home.identityMigrated'] = '2'
  } else if (replace) {
    delete restored['ai-home.identityCard']
    delete restored['ai-home.identityMigrated']
  }
  // 旧键剔除，不落回旧管线
  for (const key of Object.keys(restored))
    if (LEGACY_LOCAL_KEYS.includes(key) || LEGACY_PREFIXES.some(prefix => key.startsWith(prefix))) delete restored[key]
  return { restored, report }
}

const PER_ASSISTANT_MAP_FIELDS = ['conversations', 'messages', 'activeConversationIds', 'memory', 'memoryEntries']
const MIRROR_MAP_KEYS = ['ai-home.memory', 'ai-home.memoryEntries']
const parseObject = raw => {
  if (typeof raw !== 'string') return null
  try { const v = JSON.parse(raw); return v && typeof v === 'object' && !Array.isArray(v) ? v : null } catch { return null }
}

// 分类/按助手恢复的快照是字段分片：合并进当前快照（per-assistant map
// 只覆盖分片里有的助手），绝不整包替换盖掉其他分类/另一位助手。
// 当前快照走镜像层读（冷热合并），分片里的大字段不会把 IDB 里其他
// 大字段挤掉。镜像 map 键同理合并。
export function mergeSnapshotRestore(storage, restored) {
  const out = { ...restored }
  const incoming = parseObject(out[SNAPSHOT_KEY])
  if (incoming) {
    const current = readLocalStateSync(storage) || parseObject(storage?.getItem(SNAPSHOT_KEY)) || {}
    const merged = { ...current }
    for (const [field, value] of Object.entries(incoming)) {
      if (PER_ASSISTANT_MAP_FIELDS.includes(field)
        && value && typeof value === 'object' && !Array.isArray(value)
        && current[field] && typeof current[field] === 'object' && !Array.isArray(current[field]))
        merged[field] = { ...current[field], ...value }
      else merged[field] = value
    }
    out[SNAPSHOT_KEY] = JSON.stringify(merged)
  }
  for (const key of MIRROR_MAP_KEYS) {
    const incomingMap = parseObject(out[key])
    if (!incomingMap) continue
    const currentMap = parseObject(readHeavyLocal(key, storage)) || {}
    out[key] = JSON.stringify({ ...currentMap, ...incomingMap })
  }
  return out
}

// IndexedDB 和本地设置先写，服务器事务最后提交；任何失败时回滚本地更改。
// mode: 'merge' 并集（默认，备份后新建内容保留）| 'replace' 回到那一天
// （整份完整恢复且用户明选时：备份里没有的本地键/记忆/梦记/画像/情绪/
// 相册/附件删掉；销毁标记永不删、已销毁不复活；向量索引清空重建；
// Latent 活副本不在作用域，调用方必须明示）。
// snapshotMerge: 分类/按助手恢复时快照字段级合并。
export async function executeBackupRestore(args) {
  // 全局写闸（P1-19）：从读当前状态到落盘/回滚全程立闸，脉冲/工作流/
  // 追问/查岗/流式落盘/镜像与快照 flush 被排队或明示拒绝，不写回
  // 覆盖恢复结果；finally 必释放，失败/中断不留死闸。
  const release = acquireRestoreWriteGate('备份恢复')
  try {
    const result = await executeBackupRestoreInner(args)
    // 成功提交即立 committed 标记（释放闸之前）：闸释放到 reload 的
    // 窗口里本页内存仍是恢复前状态，排队 flush 不得写回拼代（P1）。
    // 失败走 catch 不立标记，回滚后当前状态照常落盘。
    markRestoreCommittedAwaitingReload()
    return result
  } finally { release() }
}
async function executeBackupRestoreInner({storage, local, applyIndexed, syncServer, markPending, memoryBackup, memoryTombstones, serverMemory, emotionBackup, dreamBackup, albumBackup, chatAssistant, useIndexedChats, mode = 'merge', snapshotMerge = false, clearVectors, restoreScope, slim = false, keepAlbumKeys = []}) {
  // full/categorised 区分（rescan P1-5/C）：调用方必须显式传
  // restoreScope:'full'|'partial'，且只有段落齐全的整份恢复才配
  // full（分类/按助手/分项/增量束/段落不齐的旧备份=partial）。
  // 未显式声明一律 partial：靠 snapshotMerge 推断曾让每日增量束
  // （kind=full、无 category）洗白残留 journal。小恢复成功不清
  // 残留 journal（没恢复当初拼代的存储，不洗白）；无残留时
  // partial 自立的 journal 完整结束照常清除，不无谓禁写。
  const scope = restoreScope === 'full' ? 'full' : 'partial'
  const replace = mode === 'replace'
  if (replace && chatAssistant) throw new Error('按助手恢复不能整份回滚')
  // replace 会删掉备份里没有的整体键：只有段落齐全的 full scope
  // 才允许，partial/未声明 scope 配 replace 会把没恢复的分类
  // 当「备份后新建」删掉，底层直接拒绝、数据未动。
  if (replace && scope !== 'full') throw new Error('回到那一天（replace）只允许段落齐全的完整恢复，已拒绝以免误删未恢复分类的数据')
  // 恢复校验核心键（P1）：任何改动前先验核心键可解析/形状正确，
  // replace 还要求有效核心快照，坏备份绝不落盘覆盖本机好数据。
  validateRestoreCoreKeys(local, { replace, slim })
  // R1：恢复是权威读-改-写（合并/替换/删键/回滚捕获都读当前重键），
  // 先等预热把 IDB 真值装进缓存再动手；预热不安全时拒绝恢复并明示，
  // 不拿冷读空值当当前状态合并或删键。安全模式恢复同走此门。
  if (storage && storage === globalThis.localStorage && !idbStateWarmed(storage)) {
    const status = await warmupIdbState(storage)
    if (status && status.backupSafe === false && !status.recoverableByRestore) {
      throw new Error('大体积数据预热失败（' + (status.error || '原因不明') + '），已拒绝恢复以免覆盖未读到的本机数据；请重启应用后重试')
    }
    // 快照损坏/上次恢复未完成时恢复本身就是修复手段，放行（核心键
    // 已校验，journal 重新登记覆盖残留）。
  }
  // Validate the added fields before touching the existing stores. Missing fields
  // in older backups mean 'leave unchanged', not 'turn everything off'.
  // corrupt-backup 原文永不被恢复覆盖/删除（rescan P2）：旧备份
  // 里混进来的保留键直接剔除，本机保留原文原样留着。
  let restored = Object.fromEntries(Object.entries(local).filter(([key]) => !isCorruptBackupKey(key)))
  const pulseOwners = new Set()
  const lifeOwners = new Set()
  let surfaceOwners
  try {
    for (const [key,value] of Object.entries(local)) {
      const owner = pulseOwnerFromStorageKey(key)
      if (owner) {
        restored[key] = JSON.stringify(pulseStateForRestore(value))
        pulseOwners.add(owner)
      }
      if (key===WORKFLOW_STORAGE_KEY) {
        restored[key] = JSON.stringify(workflowsForRestore(value,
          storage === globalThis.localStorage ? readHeavyLocal(key, storage) : storage.getItem(key)))
      }
      if (key.startsWith(LIFE_STORAGE_PREFIX)) {
        restored[key] = JSON.stringify(lifeStateForRestore(value))
        lifeOwners.add(decodeURIComponent(key.slice(LIFE_STORAGE_PREFIX.length)))
      }
      if (key===PULSE_SURFACE_STORAGE_KEY) {
        const map=pulseSurfacesForRestore(value)
        restored[key] = JSON.stringify(map)
        surfaceOwners = Object.keys(map)
        // Also refresh assistants whose surface has just been removed by a full restore.
        try { surfaceOwners.push(...Object.keys(JSON.parse(storage.getItem(key)||'{}')||{})) } catch {}
      }
    }
  } catch (error) {
    throw new Error('自主生活备份格式无效，未修改本机数据',{cause:error})
  }
  // 账恢复合并（补29）：累计账只增不减与本机合并；media 用量并集；
  // 价格并集（包内为准）；中转账本配置包内为准但面板令牌不进包，
  // 恢复不抹掉本机已填令牌。按助手恢复在 mergeAssistantChatRestore
  // 里同口径处理，这里只管整包/分类。
  if (!chatAssistant) {
    const currentRaw = key => storage === globalThis.localStorage ? readHeavyLocal(key, storage) : storage?.getItem(key)
    if (typeof restored['ai-home.local.policies'] === 'string')
      restored['ai-home.local.policies'] = mergeBackupPolicyValues(currentRaw('ai-home.local.policies'), restored['ai-home.local.policies'])
    // 边界小件合并恢复逐条并集（P1-9）：SKILL/通话记录按 id 并集、
    // 语音回复开关本地已设不被旧包冲回；replace 回到那一天才整份
    // 覆盖（不在这里合并，包里没有的键由 preserveAbsentBoundary
    // 保住本地）。形状坏在此抛错，写盘前中止、本地原样。
    if (!replace)
      for (const key of Object.keys(restored))
        if (isBackupBoundaryMergeKey(key) && typeof restored[key] === 'string')
          restored[key] = mergeBackupBoundaryValue(key, currentRaw(key), restored[key])
    // 设置小件合并恢复（2026-12-30 P1）：本机显式设过优先，关掉
    // 的工具/通知/定位不被旧包冲回开；本机没设过才用包里的，
    // 换机不因默认值变松。replace 整份覆盖（包里有才动，缺失
    // 由 preserveAbsentBoundary 保住本机）。形状坏抛错写盘前中止。
    if (!replace)
      for (const key of Object.keys(restored))
        if (isSettingsSmallKey(key) && typeof restored[key] === 'string')
          restored[key] = mergeSettingsSmallValue(key, currentRaw(key), restored[key])
    if (typeof restored['ai-home.tokenLedger.v1'] === 'string')
      restored['ai-home.tokenLedger.v1'] = mergeTokenLedgerValues(currentRaw('ai-home.tokenLedger.v1'), restored['ai-home.tokenLedger.v1'])
    for (const key of Object.keys(restored)) {
      if (!key.startsWith('ai-home.mediaUsage.')) continue
      try {
        const incomingRows = JSON.parse(restored[key])
        const currentRows = JSON.parse(currentRaw(key) || '[]')
        if (Array.isArray(incomingRows) && Array.isArray(currentRows))
          // 无 id 行按内容键多重集去重并盖稳定 id（账侧复扫 P1-3）：
          // 此前无 id 直接追加，恢复同一包几次涨几份。
          restored[key] = JSON.stringify(mergeMediaUsageRows(currentRows, incomingRows))
      } catch { /* 形状坏的用量表不合并，原样走恢复校验 */ }
    }
    if (typeof restored['ai-home.usagePricing'] === 'string') {
      try {
        const incomingPricing = JSON.parse(restored['ai-home.usagePricing'])
        const currentPricing = JSON.parse(currentRaw('ai-home.usagePricing') || '{}')
        if (incomingPricing && typeof incomingPricing === 'object' && currentPricing && typeof currentPricing === 'object')
          restored['ai-home.usagePricing'] = JSON.stringify({ ...currentPricing, ...incomingPricing })
      } catch { /* 价格形状坏不合并 */ }
    }
    if (typeof restored['ai-home.relayLedger.v1'] === 'string') {
      try {
        const incomingLedger = JSON.parse(restored['ai-home.relayLedger.v1'])
        const currentLedger = JSON.parse(currentRaw('ai-home.relayLedger.v1') || 'null')
        if (incomingLedger?.sites && currentLedger?.sites) {
          for (const [siteId, config] of Object.entries(incomingLedger.sites)) {
            const currentToken = currentLedger.sites[siteId]?.panelToken
            if (config && typeof config === 'object' && !config.panelToken && currentToken)
              config.panelToken = currentToken
            if (config && typeof config === 'object') delete config.hasPanelToken
          }
          restored['ai-home.relayLedger.v1'] = JSON.stringify(incomingLedger)
        }
      } catch { /* 账本配置形状坏不合并令牌 */ }
    }
  }
  if(replace){
    const snapshot=parseObject(restored[SNAPSHOT_KEY])||{}
    // 完整回到那一天：缺聊天镜像时，旧整份快照是来源；若确实无聊天
    // 则清空专库，不能只删 LS 旧镜像却把后来的会话留在 IDB。
    if(!Object.hasOwn(restored,CHAT_CONVERSATIONS)&&!Object.hasOwn(restored,CHAT_MESSAGES)){
      restored[CHAT_CONVERSATIONS]=JSON.stringify(snapshot.conversations||{})
      restored[CHAT_MESSAGES]=JSON.stringify(snapshot.messages||{})
      restored[CHAT_ACTIVE]=JSON.stringify(snapshot.activeConversationIds||{})
    }
  }
  if(!replace&&!chatAssistant){
    const incomingSnapshot=parseObject(restored[SNAPSHOT_KEY])||{}
    const incomingConvs=parseObject(restored[CHAT_CONVERSATIONS])??incomingSnapshot.conversations
    const incomingMessages=parseObject(restored[CHAT_MESSAGES])??incomingSnapshot.messages
    if(incomingConvs!==undefined||incomingMessages!==undefined){
      const completeChat=storage===globalThis.localStorage&&largeChatEnabled(storage)?await readCompleteLargeChats():undefined
      if(storage===globalThis.localStorage&&largeChatEnabled(storage)&&!completeChat)throw Error("聊天专库未完整读取，合并恢复已中止")
      const currentSnapshot=readLocalStateSync(storage)||parseObject(storage.getItem(SNAPSHOT_KEY))||{}
      const currentConvs=completeChat?.conversations??parseObject(readChatStorage(CHAT_CONVERSATIONS,storage))??currentSnapshot.conversations
      const currentMessages=completeChat?pickActiveMessagesFromSnapshot(completeChat.conversations,completeChat.activeConversationIds):parseObject(readChatStorage(CHAT_MESSAGES,storage))??currentSnapshot.messages
      const current=restoreConversationLists({conversations:currentConvs,messages:currentMessages})
      const incoming=restoreConversationLists({conversations:incomingConvs,messages:incomingMessages})
      // 备份独有消息补入，冲突保留本机当前条目，绝不拿旧版盖新编辑。
      const merged=mergeConversationMaps({},incoming,current,true)
      const active=pickActiveConversationIds(merged,{...(parseObject(restored[CHAT_ACTIVE])??incomingSnapshot.activeConversationIds),...(completeChat?.activeConversationIds??parseObject(readChatStorage(CHAT_ACTIVE,storage))??currentSnapshot.activeConversationIds)})
      restored[CHAT_CONVERSATIONS]=JSON.stringify(merged)
      restored[CHAT_ACTIVE]=JSON.stringify(active)
      restored[CHAT_MESSAGES]=JSON.stringify(pickActiveMessagesFromSnapshot(merged,active))
      if(restored[SNAPSHOT_KEY])restored[SNAPSHOT_KEY]=JSON.stringify({...incomingSnapshot,conversations:merged,messages:JSON.parse(restored[CHAT_MESSAGES]),activeConversationIds:active})
    }
  }
  if (slim && !restored[SNAPSHOT_KEY]) {
    // 瘦包无快照重复份：当前快照只动聊天/记忆字段（replace 删掉
    // 备份后新建的聊天/记忆字段，merge 用瘦包镜像值覆盖），
    // 主题/模型/世界书/人物卡字段原样保留（修1）。
    const current = readLocalStateSync(storage) || parseObject(storage?.getItem(SNAPSHOT_KEY)) || {}
    const next = { ...current }
    const mirrorOf = { conversations: 'ai-home.conversations', messages: 'ai-home.messages',
      activeConversationIds: 'ai-home.activeConversationIds', memory: 'ai-home.memory',
      memoryEntries: 'ai-home.memoryEntries', identityCard: 'ai-home.identityCard' }
    for (const field of Object.keys(SLIM_SNAPSHOT_FIELDS)) {
      if (field === 'memoryCore') {
        if (replace) delete next.memoryCore
        continue
      }
      const raw = restored[mirrorOf[field]]
      if (typeof raw === 'string') { try { next[field] = JSON.parse(raw) } catch { /* 核心校验已拦 */ } }
      else if (replace) delete next[field]
    }
    restored[SNAPSHOT_KEY] = JSON.stringify(next)
  } else if ((snapshotMerge || scope === 'partial') && !replace) restored = mergeSnapshotRestore(storage, restored)
  // 旧记忆段改道 core（replace 删键清单计算之前：core/身份键补进
  // restored 不被当备份后新键删掉，旧键剔除不落回）。
  const transformed = transformLegacyRestore(storage, restored, { memoryBackup, memoryTombstones, serverMemory, replace })
  restored = transformed.restored
  if (transformed.report.migrated || transformed.report.conflicts.length)
    console.warn('[backup] 旧记忆已迁入 core：' + transformed.report.migrated + ' 条，冲突 ' + transformed.report.conflicts.length)
  // 当前 core/身份卡损坏等警告已进诊断（recordUserNotice），
  // 这里再明示一遍不静默覆盖。
  for (const warning of transformed.report.warnings || []) console.warn('[backup] ' + warning)

  // ── 待发送队列与恢复同步（审计高风险3）──
  // 瘦包不带队列键，此前恢复后旧私/群 pending 原样残留，重启即
  // 自动发送已回滚内容。现在恢复范围内事务化对账：对账结果写进
  // restored 同走 journal/previous 回滚捕获，失败回滚队列原样；
  // 范围外（只恢复记忆/另一位助手）队列原样不动，不无条件全清。
  // 保留的一律隔离 needs_review，恢复后不自动发送未确认内容；
  // replace/按助手替换下气泡不在恢复后会话里的孤儿清理。
  {
    const GROUP_CHAT_PREFIX = 'ai-home.companionCircle.chat.v1.'
    const incomingSnapshot = parseObject(local[SNAPSHOT_KEY]) || {}
    const privateInScope = !!chatAssistant || replace
      || Object.hasOwn(local, CHAT_CONVERSATIONS) || Object.hasOwn(local, CHAT_MESSAGES)
      || incomingSnapshot.conversations !== undefined || incomingSnapshot.messages !== undefined
      || Object.hasOwn(local, PENDING_STORAGE_KEY)
    const storageKeys = []
    try { for (let i = 0; i < (storage?.length || 0); i++) storageKeys.push(storage.key(i)) } catch { /* 枚举失败只认恢复集内键 */ }
    const groupQueueKeys = [...new Set([...storageKeys, ...Object.keys(local), ...Object.keys(restored)]
      .filter(key => typeof key === 'string' && key.startsWith(CIRCLE_QUEUE_KEY + '.')))]
    const groupInScope = key => {
      const suffix = key.slice(CIRCLE_QUEUE_KEY.length + 1)
      if (replace) return true
      if (Object.hasOwn(local, key)) return true
      if (!Object.hasOwn(local, GROUP_CHAT_PREFIX + suffix)) return false
      if (!chatAssistant) return true
      try { const members = JSON.parse(suffix); return Array.isArray(members) && members.includes(chatAssistant) }
      catch { return false }
    }
    let isolatedCount = 0, droppedCount = 0
    if (privateInScope) {
      // 本机队列 ∪ 备份内队列（旧整包可能带），同 id 本机较新胜。
      const incomingQueue = typeof local[PENDING_STORAGE_KEY] === 'string'
        ? loadPendingSends({ getItem: () => local[PENDING_STORAGE_KEY] }) : {}
      let union = incomingQueue
      for (const queue of Object.values(loadPendingSends(storage)))
        for (const item of queue) union = setPending(union, item)
      const finalConversations = parseObject(restored[CHAT_CONVERSATIONS])
        || parseObject(restored[SNAPSHOT_KEY])?.conversations || {}
      const reconciled = reconcilePendingAfterRestore(union, {
        conversations: finalConversations,
        strict: replace || !!chatAssistant,
        assistants: chatAssistant ? [chatAssistant] : null,
      })
      restored[PENDING_STORAGE_KEY] = JSON.stringify(reconciled.store)
      isolatedCount += reconciled.isolated; droppedCount += reconciled.dropped
    }
    for (const key of groupQueueKeys) {
      if (!groupInScope(key)) continue
      const suffix = key.slice(CIRCLE_QUEUE_KEY.length + 1)
      const parseRows = raw => { try { const rows = JSON.parse(raw || '[]'); return Array.isArray(rows) ? rows : [] } catch { return [] } }
      const incomingRows = parseRows(restored[GROUP_CHAT_PREFIX + suffix])
      let currentRows = parseRows(storage?.getItem(GROUP_CHAT_PREFIX + suffix))
      if (!currentRows.length && storage === globalThis.localStorage) {
        // 群记录在聊天专库时 legacy 键已清：读专库完整行作本机侧，
        // 读不到不拿空当真空裁决 merge 孤儿（replace 只认备份行）。
        try {
          const group = await readCompleteGroupChat()
          if (group && (group.legacyGroupKey === suffix || !group.legacyGroupKey))
            currentRows = group.messages || []
        } catch { /* 专库损坏由恢复主链明示，这里不误删队列 */ }
      }
      const finalRows = replace ? incomingRows
        : [...new Map([...incomingRows, ...currentRows].map(row => [row?.id, row])).values()]
      const incomingJobs = typeof local[key] === 'string'
        ? loadCircleQueue({ getItem: () => local[key] }, suffix) : []
      const byId = new Map(incomingJobs.map(job => [job.id, job]))
      for (const job of loadCircleQueue(storage, suffix)) byId.set(job.id, job)
      const reconciled = reconcileCircleQueueAfterRestore([...byId.values()], finalRows)
      restored[key] = JSON.stringify(reconciled.jobs)
      isolatedCount += reconciled.isolated; droppedCount += reconciled.dropped
    }
    if (isolatedCount || droppedCount)
      recordUserNotice('备份恢复后待发送队列已对账：' + isolatedCount
        + ' 条隔离为等待确认（不会自动发送，请在聊天里确认或撤回）'
        + (droppedCount ? '，' + droppedCount + ' 条已随恢复回滚清理' : ''), '备份恢复')
  }
  // replace：当前有、备份里没有的整体备份键要删（凭证/诊断/备份计划
  // 状态不在 wholeBackupKey 内，不动）。重镜像键连 IDB 缓存一起删，
  // 旧值捕获供回滚。
  const deleteKeys = []
  if (replace) {
    // 瘦包只删包内范围（聊天/记忆白名单键，修1）：设置/模型/世界书/
    // 主题一律不动。旧整体包 replace 语义不变（删备份里没有的整体键）。
    // 账键不随 replace 删除（补29）：旧包没有账时本机账保留，
    // 累计账只增不减不因回到那一天清零。
    const isLedgerKey = key => key === 'ai-home.tokenLedger.v1' || key === 'ai-home.usagePricing'
      || key === 'ai-home.modelPricing' || key === 'ai-home.relayLedger.v1'
      || key === 'ai-home.relayMonitor.v1' || key === 'ai-home.backgroundBudget.v1'
      || key.startsWith('ai-home.mediaUsage.')
    // Older slim v1 files did not contain these keys. A missing field
    // cannot prove a user deleted the current skills/logs or lifted a deny.
    // 设置小件同理：旧瘦包没带，replace 缺失不证明他删了设置，
    // 保住本机（否则回到那一天顺手把关掉的开关变回默认开）。
    const preserveAbsentBoundary = key => key === 'ai-home.local.policies' || key.startsWith('ai-home.skills.')
      || key.startsWith('ai-home.phoneCalls.v1.') || key.startsWith('ai-home.chat.voiceReplies.')
      || isSettingsSmallKey(key)
    const inScope = key => !isLedgerKey(key) && (slim ? !!slimCategoryOfKey(key) && !preserveAbsentBoundary(key) : isWholeBackupKey(key))
    for (let i = 0; i < storage.length; i++) {
      const key = storage.key(i)
      if (key && inScope(key) && !isCorruptBackupKey(key) && !Object.hasOwn(restored, key)) deleteKeys.push(key)
    }
    if (storage === globalThis.localStorage)
      for (const [key] of heavyLocalEntries())
        if (inScope(key) && !isCorruptBackupKey(key) && !Object.hasOwn(restored, key) && !deleteKeys.includes(key))
          deleteKeys.push(key)
  }
  const keys = [...Object.keys(restored), ...deleteKeys]
  if (markPending && !keys.includes('ai-home.restorePending')) keys.push('ai-home.restorePending')
  let previous = chatAssistant ? {} : Object.fromEntries(keys.map(key => [key,
    isHeavyLocalKey(key) && storage === globalThis.localStorage ? readHeavyLocal(key, storage) : storage.getItem(key)]))
  // 恢复 journal（P1 防拼代）：第一次改动前落 journal，成功提交
  // 或回滚完整结束才清除；中途被杀重启后存储层明示并禁普通写入，
  // 直到重新完成一次恢复。
  const journalId = beginRestoreJournal(storage, { mode, scope })
  let rollbackIndexed
  try { rollbackIndexed = await applyIndexed() }
  catch (error) {
    if (error?.restoreCleanFailure) {
      // 干净失败（内部回滚完整、本阶段未留拼代，rescan P2）：清
      // 本次 journal（接管过残留则残留原文写回），不无谓禁写。
      clearRestoreJournal(storage, journalId, { scope, completed: false })
      throw new Error('恢复在附件/素材阶段失败，本机数据未改动：' + String(error?.message || error), { cause: error })
    }
    // applyIndexed 可能已部分落盘（附件/素材）且其内部回滚也可能
    // 失败：无条件清 journal 会让重启后拼代状态被当正常（残留 P1）。
    // 保留 journal，重启禁普通写入明示，重新完成一次恢复才清。
    orphanRestoreJournal()
    throw new Error('恢复在附件/素材阶段失败，恢复 journal 已保留以防拼代；请重新完成一次恢复：' + String(error?.message || error), { cause: error })
  }
  let rollbackEmotions, rollbackDream, rollbackAlbum, rollbackChats, rollbackIdb, journalClearFailed = false, chatPrivateRestored=false, chatGroupRestored=false
  try {
    if (emotionBackup !== undefined) rollbackEmotions = await restoreTurnEmotions(emotionBackup, undefined, { replace })
    if (dreamBackup !== undefined) rollbackDream = await restoreDreamData(dreamBackup, undefined, { replace })
    if (albumBackup !== undefined) rollbackAlbum = await restoreAlbumSnapshot(albumBackup, { replace, keepKeys: keepAlbumKeys })
    const completeChat=chatAssistant&&storage===globalThis.localStorage&&largeChatEnabled(storage)?await readCompleteLargeChats():undefined
    if(chatAssistant&&storage===globalThis.localStorage&&largeChatEnabled(storage)&&!completeChat)throw Error("聊天专库未完整读取，按助手恢复已中止")
    const writes = chatAssistant ? mergeAssistantChatRestore(storage,restored,chatAssistant,completeChat) : restored
    if (chatAssistant) previous = Object.fromEntries(keys.map(key => [key,
      isHeavyLocalKey(key) && storage === globalThis.localStorage ? readHeavyLocal(key, storage) : storage.getItem(key)]))
    const persist=values=>{for (const [key,value] of Object.entries(values)) if (typeof value === 'string') storage.setItem(key,value)}
    // 冷热分离：完整快照与大镜像键的大体积部分先落 IndexedDB（带回滚），
    // 同步 persist 只写轻量子集，避免恢复大备份时 localStorage 配额爆掉。
    // 群聊键不走重镜像暂存：阶段2群聊在聊天专库，绕过 applyIdbRestore
    // 直交 applyLargeChatRestore 收进专库（大群聊 spill 时也不会被
    // 暂存吞掉、被旧专库记录遮蔽）。
    const groupWrites={}
    const idbWrites={...writes}
    for(const key of Object.keys(idbWrites))
      if(key.startsWith('ai-home.companionCircle.chat.v1.')||key.startsWith('ai-home.companionCircle.reply.v1.')){
        groupWrites[key]=idbWrites[key];delete idbWrites[key]
      }
    const idb=await applyIdbRestore(storage,idbWrites)
    rollbackIdb=idb.rollback
    const chat=await applyLargeChatRestore(storage,{...idb.values,...groupWrites},useIndexedChats,false,{mergeGroup:!replace,clearMissingGroup:replace})
    rollbackChats=chat.rollback
    chatPrivateRestored=!!chat.privateRestored;chatGroupRestored=!!chat.groupRestored
    try{persist(chat.values)}catch(error){
      if(!useIndexedChats||rollbackChats||!isChatQuota(error))throw error
      // Undo partial synchronous writes before handing the complete history to IndexedDB.
      for(const [key,value] of Object.entries(previous)){if(value===null)storage.removeItem(key);else storage.setItem(key,value)}
      const fallback=await applyLargeChatRestore(storage,chat.values,true,true,{mergeGroup:!replace,clearMissingGroup:replace})
      if(!fallback.rollback)throw error
      rollbackChats=fallback.rollback
      chatPrivateRestored=!!fallback.privateRestored;chatGroupRestored=!!fallback.groupRestored
      persist(fallback.values)
    }
    // persist 完成（提交标记已最后落）才晋升暂存镜像为活镜像（P1）：
    // persist 前被杀重启丢弃暂存回旧代，persist 后提交前被杀重启
    // 按标记晋升，轻重镜像同恢复代。提交失败走回滚全回旧代。
    await idb.commit?.()
    // 恢复快照里的聊天字段是旧副本：聊天已进专库，清快照重字段残余。
    if(chatPrivateRestored)await purgeStateHeavyFields(['conversations','messages','activeConversationIds'])
    // 已 spill 进 IndexedDB 的大镜像键清掉 localStorage 旧副本释放配额
    // （缓存/IDB 为准，备份导出会叠回；提交晋升已清，这里兜底）。
    for (const key of idb.spilledKeys || []) { try { storage.removeItem(key) } catch {} }
    if (replace) {
      for (const key of deleteKeys) {
        if (isHeavyLocalKey(key) && storage === globalThis.localStorage) await removeHeavyLocal(key, storage, { restoreBypass: true })
        try { storage.removeItem(key) } catch {}
      }
      // 向量索引不在备份里：回滚式恢复后旧向量 snippet 可能含备份后
      // 内容，清空重建（并集恢复保留，靠同步 stale 清理）。
      if (clearVectors) await clearVectors()
    }
    if (markPending) storage.setItem('ai-home.restorePending','1')
    await syncServer()
    // 全量完整成功才清 journal（completed）；小恢复保留残留。
    // 清失败明示（rescan P2）：数据已恢复但 journal 还在会禁写，
    // 不假装一切正常——重做全量恢复或确认放弃清 journal 解禁。
    if (!clearRestoreJournal(storage, journalId, { scope, completed: scope === 'full' })) {
      // 不在此抛错：抛错会进 catch 把已成功的恢复回滚掉。标记后
      // 在 try 外明示（数据已恢复、journal 还在禁写）。
      orphanRestoreJournal()
      journalClearFailed = true
    }
  } catch (error) {
    let failed = !!error?.restoreRollbackIncomplete
    try { await rollbackChats?.() } catch { failed = true }
    try { await rollbackIdb?.() } catch { failed = true }
    for (const [key,value] of Object.entries(previous)) {
      if ((chatPrivateRestored || error?.chatPrivateRolledBack) && (key==='ai-home.conversations'||key==='ai-home.messages'||key==='ai-home.activeConversationIds')) continue
      if (chatGroupRestored && (key.startsWith('ai-home.companionCircle.chat.v1.')||key.startsWith('ai-home.companionCircle.reply.v1.'))) continue
      try {
        if (value === null) {
          if (isHeavyLocalKey(key) && storage === globalThis.localStorage) await removeHeavyLocal(key, storage, { restoreBypass: true })
          storage.removeItem(key)
        } else if (isHeavyLocalKey(key) && storage === globalThis.localStorage) await writeHeavyLocal(key, value, storage, { restoreBypass: true })
        else if(chatPrivateRestored&&key==='ai-home.local.state'){const v=JSON.parse(value);delete v.conversations;delete v.messages;delete v.activeConversationIds;storage.setItem(key,JSON.stringify(v))}
        else storage.setItem(key,value)
      } catch { failed = true }
    }
    try { await rollbackAlbum?.() } catch { failed = true }
    try { await rollbackDream?.() } catch { failed = true }
    try { await rollbackEmotions?.() } catch { failed = true }
    try { await rollbackIndexed() } catch { failed = true }
    // 回滚完整才清本次 journal（接管过残留则残留写回、小恢复保留
    // 残留）；回滚不完整保留 journal，重启后禁写明示。清失败同样
    // 按不完整处理，不吞。
    if (!failed && !clearRestoreJournal(storage, journalId, { scope, completed: false })) failed = true
    if (failed) { orphanRestoreJournal(); throw new Error('恢复失败且本地回滚不完整，请保留备份并停止恢复') }
    throw error
  }
  if (journalClearFailed)
    throw new Error('恢复已完成，但恢复 journal 清除失败，普通写入暂被拒绝以防拼代；请清理存储空间后重新完成一次全量恢复，或在备份中心确认放弃后清除 journal')
  // Storage events do not fire in the writing tab. Refresh only after commit.
  for (const owner of pulseOwners) notifyPulseChanged(owner)
  for (const owner of lifeOwners) { try { globalThis.window?.dispatchEvent(new CustomEvent(LIFE_EVENT,{detail:{assistantId:owner}})) } catch {} }
  for (const owner of new Set(surfaceOwners)) notifyPulseSurfaceChanged(owner)
}

// 部分恢复及跨模式恢复要先把恢复后的状态写入目标后端，避免旧快照重新盖回。
export function needsRestoredSnapshotSync(local, kind, localMode, crossMode) {
  if (!Object.keys(local).length) return false
  return !localMode || kind !== 'full' || crossMode || Object.hasOwn(local, 'ai-home.conversations')
}
