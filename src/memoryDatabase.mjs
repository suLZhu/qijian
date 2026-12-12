import { OUTBOX, JOURNAL_META, journalStore, journalStores } from './memoryJournal.mjs'
import { MEMORY_SCOPE, memoryKey, memoryScope, normalizeMemory, reviseMemory, keepNewerRetiredFact } from './memorySchema.mjs'
// Independent local memory database. Legacy localStorage remains untouched.
export const MEMORY_DATABASE = 'qijian-memory-v1'
export const MEMORY_DB_VERSION = 6
let startupGate
export function gateMemoryDatabase(promise) { startupGate=promise }
export const LEGACY_MEMORY_KEY = 'ai-home.local.memoryRecords'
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
    tx.oncomplete = () => resolve(result)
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
    tx.oncomplete = () => resolve(result)
    tx.onabort = () => reject(failure || tx.error || new Error('记忆事务失败'))
  })
}

export async function restoreLocalMemories(raw, db) {
  const incoming = legacyRecords({getItem: () => raw})
  const touched = await memoryTransaction(undefined, (rows, store) => {
    const prior = new Map(rows.map(row => [JSON.stringify(memoryKey(row)), row]))
    return incoming.map(row => {
      const normalized = normalizeMemory(row)
      const before = prior.get(JSON.stringify(memoryKey(normalized)))
      const after = keepNewerRetiredFact(before,before ? reviseMemory(before, {
        ...normalized,
        history:[...new Map([...before.history,...normalized.history].map(revision=>[JSON.stringify(revision),revision])).values()],
      }, 'restore', new Date().toISOString()) : normalized)
      store.put(after)
      return {before, after}
    })
  }, db)
  return () => memoryTransaction(undefined, (rows, store) => {
    const current = new Map(rows.map(row => [JSON.stringify(memoryKey(row)), row]))
    for (const {before, after} of touched) {
      const key = memoryKey(after)
      if (JSON.stringify(current.get(JSON.stringify(key))) !== JSON.stringify(after)) throw new Error('恢复期间记忆已发生变化')
      if (before) store.put(before)
      else store.delete(key)
    }
  }, db)
}
