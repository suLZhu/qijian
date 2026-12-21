import { OUTBOX, JOURNAL_META, journalStore, journalStores } from './memoryJournal.mjs'
import { MEMORY_PARTITION, MEMORY_SCOPE, memoryKey, memoryScope, normalizeMemory, reviseMemory, mergeRestoredMemory } from './memorySchema.mjs'
import { eligibleForRecall, tierForMemory } from './memoryActivity.mjs'
import { hasUnresolvedMemoryWork } from './memoryWorkState.mjs'
import { memoryPrivacyLevel } from './memoryPrivacy.mjs'
// Independent local memory database. Legacy localStorage remains untouched.
export const MEMORY_DATABASE = 'qijian-memory-v1'
export const MEMORY_DB_VERSION = 6
let startupGate
// 225：记忆数据版本号，写事务成功即 +1。列表分页/账本等读侧按版本缓存，
// 版本没变不重读全库 getAll+sort。
let dataVersion = 0
export const memoryDataVersion = () => dataVersion
export const bumpMemoryDataVersion = () => { dataVersion++ }
export function gateMemoryDatabase(promise) { startupGate=promise }
export const LEGACY_MEMORY_KEY = 'ai-home.local.memoryRecords'
// Destroyed memories leave only this content-free marker in memoryControls.
// Backups carry it and restores honour it, so an older backup that still
// contains the record cannot resurrect what the user destroyed.
export const DESTROYED_CONTROL_PREFIX = 'destroyed:'
export const destroyedControlId = id => DESTROYED_CONTROL_PREFIX + id
export function memoryTombstoneOf(control) {
  if (!control || typeof control.id !== 'string' || !control.id.startsWith(DESTROYED_CONTROL_PREFIX)) return null
  const id = control.memoryId || control.id.slice(DESTROYED_CONTROL_PREFIX.length)
  if (!id || typeof control.assistantId !== 'string' || !control.assistantId) return null
  return {
    id, assistantId: control.assistantId,
    workspaceId: control.workspaceId, userId: control.userId, personaVersion: control.personaVersion,
    destroyedAt: control.destroyedAt || null,
  }
}
const tombstoneKey = t => JSON.stringify([t.workspaceId, t.userId, t.assistantId, t.personaVersion, t.id])
function normalizeTombstone(value) {
  if (!value || typeof value.id !== 'string' || !value.id || typeof value.assistantId !== 'string' || !value.assistantId) throw new Error('记忆销毁标记格式无效')
  const out = {id:value.id, assistantId:value.assistantId, destroyedAt:typeof value.destroyedAt==='string'?value.destroyedAt:null}
  for (const key of Object.keys(MEMORY_PARTITION)) {
    if (value[key] !== undefined && (typeof value[key] !== 'string' || !value[key])) throw new Error('记忆销毁标记格式无效')
    out[key] = value[key] ?? MEMORY_PARTITION[key]
  }
  return out
}
const MARKER = 'legacy-migration-v1'

export function openMemoryDatabase(indexed = globalThis.indexedDB) {
  if (!indexed) return Promise.reject(new Error('记忆数据库不可用'))
  return new Promise((resolve, reject) => {
    const request = indexed.open(MEMORY_DATABASE, MEMORY_DB_VERSION)
    request.onupgradeneeded = event => {
      const db = request.result
      const tx = request.transaction
      if (event.oldVersion < 2) {
        const items = db.createObjectStore('items', {keyPath:[...MEMORY_SCOPE,'id']})
        items.createIndex('scope', MEMORY_SCOPE)
        items.createIndex('asyncWrite', [...MEMORY_SCOPE,'idempotencyKey','writeOrdinal'], {unique:true})
        for (const name of ['emotionStates','userProfiles','assistantProfiles','dreamNotes']) {
          db.createObjectStore(name, {keyPath:[...MEMORY_SCOPE,'id']})
        }
        db.createObjectStore('memoryControls', {keyPath:[...MEMORY_SCOPE,'id']})
        const metadata = db.objectStoreNames.contains('metadata') ? tx.objectStore('metadata') : db.createObjectStore('metadata')
        if (db.objectStoreNames.contains('records')) {
          const perAssistant=Object.create(null)
          const counts=new Map()
          let sourceCount=0
          const copy=tx.objectStore('records').openCursor()
          copy.onsuccess=()=>{
            const cursor=copy.result
            if (cursor) {
              try {
                const row=normalizeMemory(cursor.value)
                items.add(row)
                const scoped=MEMORY_SCOPE.map(field=>row[field])
                const key=JSON.stringify(scoped)
                counts.set(key,(counts.get(key) || 0)+1)
                perAssistant[row.assistantId]=(perAssistant[row.assistantId] || 0)+1
                sourceCount++
                cursor.continue()
              } catch { tx.abort() }
              return
            }
            const verify=items.count()
            verify.onsuccess=()=>{
              if (verify.result!==sourceCount) {tx.abort();return}
              let remaining=counts.size
              const finish=()=>metadata.put({sourceCount,targetCount:verify.result,perAssistant,completedAt:new Date().toISOString()},'items-migration-v1')
              if (!remaining) {finish();return}
              for (const [key,expected] of counts) {
                const count=items.index('scope').count(JSON.parse(key))
                count.onsuccess=()=>{
                  if (count.result!==expected) {tx.abort();return}
                  if (!--remaining) finish()
                }
              }
            }
          }
        }
      }
      if (event.oldVersion < 3) tx.objectStore('emotionStates').createIndex('scopeByTurn', [...MEMORY_SCOPE,'turnOrder'])
      if (event.oldVersion < 4) {
        for (const name of ['dreamJobs','memoryRelations','procedures']) db.createObjectStore(name,{keyPath:[...MEMORY_SCOPE,'id']})
        for (const name of ['dreamJobs','memoryRelations','procedures','dreamNotes','userProfiles','assistantProfiles']) {
          if (!db.objectStoreNames.contains(name)) db.createObjectStore(name,{keyPath:[...MEMORY_SCOPE,'id']})
          tx.objectStore(name).createIndex('scope', MEMORY_SCOPE)
        }
      }
      if (event.oldVersion < 6) {
        db.createObjectStore('albums',{keyPath:[...MEMORY_SCOPE,'id']}).createIndex('scope',MEMORY_SCOPE)
        db.createObjectStore('albumAssets',{keyPath:[...MEMORY_SCOPE,'id']})
      }
      if (event.oldVersion < 5) {
        db.createObjectStore(OUTBOX,{keyPath:'seq',autoIncrement:true})
        db.createObjectStore(JOURNAL_META)
      }
    }
    let blocked = false
    request.onsuccess = () => {
      const db = request.result
      if (blocked) db.close()
      else {
        db.onversionchange = () => { db.close(); opening = undefined }
        resolve(db)
      }
    }
    request.onerror = () => reject(request.error || new Error('记忆数据库打开失败'))
    request.onblocked = () => {
      blocked = true
      reject(new Error('记忆数据库升级被阻止'))
    }
  })
}

function legacyRecords(storage) {
  const raw = storage.getItem(LEGACY_MEMORY_KEY)
  if (raw === null) return []
  let records
  try { records = JSON.parse(raw) } catch { throw new Error('旧记忆格式损坏，迁移已停止') }
  if (!Array.isArray(records)) throw new Error('旧记忆格式无效，迁移已停止')
  const keys = new Set()
  for (const record of records) {
    if (!record || typeof record.person !== 'string' || !record.person || typeof record.id !== 'string' || !record.id) throw new Error('旧记忆缺少助手或编号，迁移已停止')
    const key = JSON.stringify(memoryKey(normalizeMemory(record)))
    if (keys.has(key)) throw new Error('旧记忆编号重复，迁移已停止')
    keys.add(key)
  }
  return records
}

// All records and the completion marker share one read/write transaction.
// A failed validation or write cannot publish a partially migrated database.
export async function migrateLegacyMemories(db, storage = globalThis.localStorage) {
  if (!storage) throw new Error('旧记忆存储不可用')
  return new Promise((resolve, reject) => {
    const tx = db.transaction(['items','metadata'], 'readwrite')
    const records = tx.objectStore('items'), meta = tx.objectStore('metadata')
    let result, failure
    const marker = meta.get(MARKER)
    marker.onsuccess = () => {
      if (marker.result) { result = {...marker.result, alreadyMigrated:true}; return }
      let rows
      try { rows = legacyRecords(storage) } catch (error) { failure = error; tx.abort(); return }
      const count = records.count()
      count.onsuccess = () => {
        if (count.result !== 0) { failure = new Error('新库已有数据，未自动覆盖'); tx.abort(); return }
        const perAssistant = Object.create(null)
        for (const row of rows) {
          try { records.add(normalizeMemory(row)) } catch (error) { failure = error; tx.abort(); return }
          perAssistant[row.person] = (perAssistant[row.person] || 0) + 1
        }
        const verify = records.count()
        verify.onsuccess = () => {
          if (verify.result !== rows.length) { failure = new Error('迁移数量不一致，已回滚'); tx.abort(); return }
          const entries = Object.entries(perAssistant)
          let remaining = entries.length
          const finish = () => {
            result = {sourceCount:rows.length, targetCount:verify.result, perAssistant:{...perAssistant}, completedAt:new Date().toISOString(), alreadyMigrated:false}
            meta.put(result, MARKER)
          }
          if (!remaining) { finish(); return }
          for (const [person,expected] of entries) {
            const perPerson = records.index('scope').count(memoryScope(person))
            perPerson.onsuccess = () => {
              if (perPerson.result !== expected) { failure = new Error('助手记忆数量不一致，已回滚'); tx.abort(); return }
              if (--remaining === 0) finish()
            }
          }
        }
      }
    }
    tx.oncomplete = () => { bumpMemoryDataVersion(); resolve(result) }
    tx.onabort = tx.onerror = () => reject(failure || tx.error || new Error('记忆迁移失败，旧库未更改'))
  })
}

export async function memoryMigrationAudit() {
  const db = await warmupLocalMemory()
  return new Promise((resolve,reject)=>{
    const tx = db.transaction('metadata','readonly')
    const metadata = tx.objectStore('metadata')
    const legacy = metadata.get(MARKER)
    const upgrade = metadata.get('items-migration-v1')
    tx.oncomplete = () => resolve({legacy:legacy.result,upgrade:upgrade.result})
    tx.onabort = () => reject(tx.error || new Error('读取迁移对账失败'))
  })
}

export function listMemoryDatabase(db, person) {
  if (!person) return Promise.reject(new Error('无效助手'))
  return memoryTransaction(person, undefined, db)
}

// Startup and the first API request share the same migration barrier.
let opening
export function warmupLocalMemory() {
  if (!opening) {
    opening = Promise.resolve(startupGate).then(()=>openMemoryDatabase()).then(async db => {
      try {
        await migrateLegacyMemories(db)
        return db
      } catch (error) {
        db.close()
        throw error
      }
    }).catch(error => {
      opening = undefined
      throw error
    })
  }
  return opening
}

export async function memoryTransaction(person, mutate, db, partition, controlIds = [], emotionId) {
  db ??= await warmupLocalMemory()
  return new Promise((resolve, reject) => {
    const names = ['items']
    if (mutate && person !== undefined) names.push('memoryControls')
    if (emotionId) names.push('emotionStates')
    const tx = db.transaction(mutate ? journalStores(names) : names, mutate ? 'readwrite' : 'readonly')
    const store = mutate ? journalStore(tx,'items') : tx.objectStore('items')
    const scope = person === undefined ? null : memoryScope(person, partition)
    const request = scope ? store.index('scope').getAll(scope) : store.getAll()
    let result, failure
    request.onsuccess = () => {
      if (!mutate) { result = request.result; return }
      const found = new Map()
      const controls = scope ? journalStore(tx,'memoryControls') : null
      let emotion
      const apply = () => {
        try {
          result = mutate(request.result, store, found, (id, data) => {
            controls.put({...Object.fromEntries(MEMORY_SCOPE.map((key,index)=>[key,scope[index]])),id,...data})
          },emotion)
        } catch (error) {
          failure = error
          tx.abort()
        }
      }
      let pending = controlIds.length + Number(Boolean(emotionId))
      if (!pending) { apply(); return }
      if (emotionId) {
        const read = tx.objectStore('emotionStates').get([...scope,emotionId])
        read.onsuccess = () => { emotion = read.result?.state; if (--pending === 0) apply() }
      }
      for (const id of controlIds) {
        const control = controls.get([...scope,id])
        control.onsuccess = () => {
          if (control.result) found.set(id,control.result)
          if (--pending === 0) apply()
        }
      }
    }
    tx.oncomplete = () => { if (mutate) bumpMemoryDataVersion(); resolve(result) }
    tx.onabort = () => reject(failure || tx.error || new Error('记忆事务失败'))
  })
}

export async function restoreLocalMemories(raw, db, tombstones = [], { replace = false } = {}) {
  const incoming = legacyRecords({getItem: () => raw})
  if (!Array.isArray(tombstones)) throw new Error('记忆销毁标记格式无效')
  const incomingTombstones = tombstones.map(normalizeTombstone)
  db ??= await warmupLocalMemory()
  const run = apply => new Promise((resolve,reject)=>{
    const tx = db.transaction(journalStores(['items','memoryControls']),'readwrite')
    const items = journalStore(tx,'items'), controls = journalStore(tx,'memoryControls')
    const readItems = tx.objectStore('items').getAll()
    const readControls = tx.objectStore('memoryControls').getAll()
    let result, failure, pending = 2
    const start = () => {
      if (--pending) return
      try { result = apply(readItems.result, readControls.result, items, controls) }
      catch (error) { failure = error; tx.abort() }
    }
    readItems.onsuccess = start
    readControls.onsuccess = start
    tx.oncomplete = () => { bumpMemoryDataVersion(); resolve(result) }
    tx.onabort = () => reject(failure || tx.error || new Error('记忆恢复失败'))
  })
  const touched = await run((rows, controlRows, store, controls) => {
    const prior = new Map(rows.map(row => [JSON.stringify(memoryKey(row)), row]))
    const priorControls = new Map(controlRows.map(row => [JSON.stringify(memoryKey(row)), row]))
    // Destroyed markers already on this device win over any older backup,
    // even when that backup predates tombstones and carries no marker.
    const destroyed = new Map()
    for (const row of controlRows) {
      const marker = memoryTombstoneOf(row)
      if (marker) destroyed.set(tombstoneKey(normalizeTombstone(marker)), normalizeTombstone(marker))
    }
    for (const marker of incomingTombstones) {
      const key = tombstoneKey(marker)
      const known = destroyed.get(key)
      if (!known || String(marker.destroyedAt||'') > String(known.destroyedAt||'')) destroyed.set(key, marker)
    }
        const changes = new Map()
    const note = (table,key,before,after) => {
      const token=table+'\0'+key, previous=changes.get(token)
      changes.set(token,{table,key,before:previous?previous.before:before,after})
    }
    const noteItem=(key,before,after)=>note('items',key,before,after)
    const noteControl=(key,before,after)=>note('memoryControls',key,before,after)
    // Apply incoming markers first: delete any live copy, keep only the marker.
    for (const marker of new Map(incomingTombstones.map(marker=>[tombstoneKey(marker),destroyed.get(tombstoneKey(marker))])).values()) {
      const key = tombstoneKey(marker)
      const before = prior.get(key)
      if (before) { store.delete(memoryKey(before)); noteItem(key, before, undefined); prior.delete(key) }
      const control = {...Object.fromEntries(MEMORY_SCOPE.map(name=>[name,marker[name]])),
        id:destroyedControlId(marker.id), memoryId:marker.id, destroyedAt:marker.destroyedAt}
      const controlKey = JSON.stringify(memoryKey(control))
      const beforeControl = priorControls.get(controlKey)
      if (!beforeControl || String(marker.destroyedAt||'') > String(beforeControl.destroyedAt||'')) {
        controls.put(control); noteControl(controlKey, beforeControl, control); priorControls.set(controlKey, control)
      }
    }
    const incomingKeys = new Set()
    for (const row of incoming) {
      const normalized = normalizeMemory(row)
      incomingKeys.add(JSON.stringify(memoryKey(normalized)))
      const key = JSON.stringify(memoryKey(normalized))
      if (destroyed.has(key)) {
        // Never resurrect: also drop a live copy if one somehow exists.
        const before = prior.get(key)
        if (before) { store.delete(memoryKey(before)); noteItem(key, before, undefined); prior.delete(key) }
        continue
      }
      const before = prior.get(key)
      // An older backup must not un-trash or un-reject a newer local state.
      // replace（回到那一天，用户明选）除外：以备份为准，但销毁标记仍胜。
      if (!replace && before && String(before.updatedAt||'') >= String(normalized.updatedAt||'') &&
          ((before.deletedAt && !normalized.deletedAt) ||
           (before.lifecycle === 'rejected' && normalized.lifecycle !== 'rejected'))) continue
      const after = replace ? normalized : mergeRestoredMemory(before,before ? reviseMemory(before, {
        ...normalized,
        history:[...new Map([...before.history,...normalized.history].map(revision=>[JSON.stringify(revision),revision])).values()],
      }, 'restore', new Date().toISOString()) : normalized)
      if (JSON.stringify(after) !== JSON.stringify(before)) { store.put(after); noteItem(key, before, after) }
    }
    if (replace) {
      // 回到那一天：备份里没有的记忆删掉；销毁标记（controls）永不删，
      // 已销毁的不会因回滚复活。删除进 changes，失败可回滚。
      for (const [key, before] of prior) {
        if (incomingKeys.has(key) || destroyed.has(key)) continue
        store.delete(memoryKey(before)); noteItem(key, before, undefined)
      }
    }
    return [...changes.values()]
  })
  return () => run((rows, controlRows, store, controls) => {
    const current = {
      items:new Map(rows.map(row => [JSON.stringify(memoryKey(row)), row])),
      memoryControls:new Map(controlRows.map(row => [JSON.stringify(memoryKey(row)), row])),
    }
    for (const {table, key, before, after} of touched) {
      if (JSON.stringify(current[table].get(key)) !== JSON.stringify(after)) throw new Error('恢复期间记忆已发生变化')
    }
    for (const {table, key, before} of touched) {
      const target = table === 'items' ? store : controls
      if (before) target.put(before)
      else target.delete(JSON.parse(key))
    }
  })
}

// ── 大库召回候选预筛 ──────────────────────────────────────────────
// One backend pass over this assistant's scope, keeping only bounded
// candidate buckets (lexical hits / pinned / recent / relationship /
// emotion-tagged) as light projections. The whole library is never
// materialised, transferred, or re-read per page; history and (unless
// requested) embeddings stay in the database.
const CANDIDATE_FIELDS = ['id','person','assistantId','workspaceId','userId','personaVersion','title','content','summary',
  'keywords','category','lifecycle','scope','tier','activityTier','deletedAt','nonFactual','factState','supersededBy',
  'manualArchive','privacyLevel','source','sourceConversationId','sourceMessageIds','occurredAt','createdAt','updatedAt',
  'emotion','channel','cooldownUntil','lastWokenAt','lastRecalledAt','wakeCount','embedModel','createdBy','repeatWeight','repeatMentions','repeatWeightAt',
  'factKind','factKey','sensitive','sensitivity','expiresAt','event','eventId','candidateId','confidence']
export function memoryCandidateTerms(query) {
  const text = String(query || '').normalize('NFKC').toLowerCase().slice(0, 500)
  const words = text.match(/[\p{L}\p{N}]+/gu) || []
  return [...new Set(words.flatMap(word => {
    if (word.length < 2) return []
    if (!/[\u3400-\u9fff]/u.test(word) || word.length <= 3) return [word]
    return Array.from({length:Math.min(32, word.length - 1)}, (_, index) => word.slice(index,index+2))
  }))].slice(0,40)
}
function projectCandidate(record, includeEmbedding) {
  const out = {}
  for (const field of CANDIDATE_FIELDS) if (record[field] !== undefined) out[field] = record[field]
  // Keep the privacy verdict before stripping old revisions or currentState.
  const privacyLevel = memoryPrivacyLevel(record)
  if (privacyLevel) out.privacyLevel = privacyLevel
  if (record.life) out.life = true
  const tier = tierForMemory(record)
  out.tier = tier; out.activityTier = tier
  if (includeEmbedding && Array.isArray(record.embedding)) out.embedding = record.embedding
  return out
}
function cosineOf(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || !a.length || a.length !== b.length) return 0
  let dot = 0, na = 0, nb = 0
  for (let i = 0; i < a.length; i++) {
    const x = Number(a[i]) || 0, y = Number(b[i]) || 0
    dot += x * y; na += x * x; nb += y * y
  }
  return na && nb ? dot / Math.sqrt(na * nb) : 0
}
function memoryCandidateCollector({query = '', lifecycle, trash = false, since = '', forRecall = false,
  includeEmbedding = false, limit = 128, vectorScores = null, queryVector = null, vectorModel = ''} = {}) {
  const cap = Math.max(8, Math.min(256, Math.trunc(limit) || 128))
  const text = String(query || '').normalize('NFKC').toLowerCase().slice(0, 500)
  const terms = memoryCandidateTerms(text)
  // 向量桶：语义相似但词面零重叠（「听歌的东西」↔「蓝牙耳机」）的旧
  // 记忆靠向量进池，不再只在词面候选内重排。vectorScores 来自向量库
  // 语义检索（id->相似度）；queryVector 则对记录自带 embedding 现算。
  const scoreOf = vectorScores instanceof Map ? id => vectorScores.get(id)
    : vectorScores && typeof vectorScores === 'object' ? id => vectorScores[id] : null
  const buckets = {lexical:[], vector:[], pinned:[], unfinished:[], recent:[], relationship:[], emotion:[]}
  const caps = {lexical:64, vector:32, pinned:16, unfinished:12, recent:24, relationship:12, emotion:12}
  let eligibleCount = 0
  const keep = (name, score, record) => {
    const bucket = buckets[name]
    if (bucket.length >= caps[name]) {
      let weakest = 0
      for (let i=1;i<bucket.length;i++) if (bucket[i].score < bucket[weakest].score) weakest = i
      if (score <= bucket[weakest].score) return
      bucket[weakest] = {score, record}
      return
    }
    bucket.push({score, record})
  }
  const feed = record => {
    const eligible = (!record.deletedAt || trash) &&
      (!lifecycle || record.lifecycle === lifecycle) &&
      (!forRecall || eligibleForRecall(record)) &&
      (!since || String(record.occurredAt || record.createdAt || '') >= since)
    if (!eligible) return
    eligibleCount++
    const time = Date.parse(record.source?.occurredAt || record.occurredAt || record.updatedAt || record.createdAt) || 0
    let similarity = scoreOf ? Number(scoreOf(record.id)) || 0 : 0
    if (!similarity && queryVector && Array.isArray(record.embedding) &&
      (!vectorModel || record.embedModel === vectorModel || !record.embedModel)) {
      similarity = cosineOf(queryVector, record.embedding)
    }
    if (similarity >= 0.35) keep('vector', similarity * 1e13 + time, record)
    if (terms.length) {
      const haystack = (String(record.title||'')+'\n'+String(record.summary ?? record.content ?? '')+'\n'+String(record.keywords||'')).normalize('NFKC').toLowerCase()
      const keywordHits = String(record.keywords||'').normalize('NFKC').toLowerCase().split(/[,，、\s]+/)
        .filter(word => word.length >= 2 && text.includes(word)).length
      const numbers = new Set(haystack.match(/\d+(?:\.\d+)?/g) || [])
      const termHits = terms.filter(term => /^\d+(?:\.\d+)?$/.test(term) ? numbers.has(term) : haystack.includes(term)).length
      const matched = keywordHits * 2 + termHits
      // repeatWeight 只在最终召回排序加权一处，候选预筛不重复 +0.6。
      const score = matched
      if (score > 0) keep('lexical', score * 1e13 + time, record)
    }
    if ((record.tier ?? record.activityTier) === 'pinned') keep('pinned', time, record)
    if (hasUnresolvedMemoryWork(record)) keep('unfinished', time, record)
    keep('recent', time, record)
    if (record.category === '相处潜规则' || record.channel === 'relationship') keep('relationship', time, record)
    if (record.emotion?.primaryEmotion || record.emotion?.secondaryEmotion) keep('emotion', time, record)
  }
  const finish = () => {
    const seen = new Set(), records = []
    // 装桶顺序即预算优先级：词面/向量强相关先于近期/情绪弱桶，
    // 弱 recent 不挤掉语义命中的旧记忆。
    for (const name of ['lexical','vector','pinned','unfinished','recent','relationship','emotion']) {
      const bucket = buckets[name].sort((a,b)=>b.score-a.score).slice(0,caps[name])
      for (const {record} of bucket) {
        if (seen.has(record.id) || records.length >= cap) continue
        seen.add(record.id); records.push(projectCandidate(record, includeEmbedding))
      }
    }
    // complete 诚实：候选被桶上限/总上限截断就不是 complete，
    // 调用方/调试面板能看到丢了多少，不再恒报 true。
    const dropped = Math.max(0, eligibleCount - records.length)
    return { records, eligible: eligibleCount, dropped, truncated: dropped > 0,
      buckets: Object.fromEntries(Object.entries(buckets).map(([name, rows]) => [name, rows.length])) }
  }
  return {feed,finish}
}

export function selectMemoryCandidates(rows, options) {
  return selectMemoryCandidateSet(rows, options).records
}
export function selectMemoryCandidateSet(rows, options) {
  const collector=memoryCandidateCollector(options)
  for(const row of rows)collector.feed(row)
  return collector.finish()
}

export async function scanMemoryCandidates(person, options = {}, db) {
  if (!person) throw new Error('无效助手')
  db ??= await warmupLocalMemory()
  const signal=options.signal
  if(signal?.aborted)throw signal.reason
  // Read primary-key slices for this assistant. The last key advances
  // monotonically, so this visits the corpus once without cloning all rows or
  // paying the per-row IndexedDB cursor overhead.
  const collect=memoryCandidateCollector(options)
  const scope=memoryScope(person), high=[...scope,[]], batchSize=128
  let scanned=0
  await new Promise((resolve,reject)=>{
    const tx=db.transaction('items','readonly')
    const store=tx.objectStore('items')
    let failure
    const stop=()=>{try{tx.abort()}catch{}}
    const clear=()=>signal?.removeEventListener('abort',stop)
    signal?.addEventListener('abort',stop,{once:true})
    const next=(low,after)=>{
      const request=store.getAll(IDBKeyRange.bound(low,high,after,false),batchSize)
      request.onsuccess=()=>{
        try{
          const rows=request.result
          for(const row of rows){scanned++;collect.feed(row)}
          if(rows.length===batchSize)next(memoryKey(rows.at(-1)),true)
        }catch(error){failure=error;stop()}
      }
    }
    tx.oncomplete=()=>{clear();resolve()}
    tx.onabort=()=>{clear();reject(failure||signal?.reason||tx.error||new Error('记忆候选扫描失败'))}
    next(scope,false)
  })
  const finished = collect.finish()
  return {records:finished.records,scanned,scanComplete:true,
    complete:!finished.truncated,truncated:finished.truncated,
    eligible:finished.eligible,dropped:finished.dropped,buckets:finished.buckets}
}
