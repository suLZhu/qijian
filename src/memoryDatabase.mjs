// Independent local memory database. Legacy localStorage remains untouched.
export const MEMORY_DATABASE = 'qijian-memory-v1'
export const LEGACY_MEMORY_KEY = 'ai-home.local.memoryRecords'
const MARKER = 'legacy-migration-v1'

export function openMemoryDatabase(indexed = globalThis.indexedDB) {
  if (!indexed) return Promise.reject(new Error('记忆数据库不可用'))
  return new Promise((resolve, reject) => {
    const request = indexed.open(MEMORY_DATABASE, 1)
    request.onupgradeneeded = () => {
      const db = request.result
      if (!db.objectStoreNames.contains('records')) {
        const records = db.createObjectStore('records', {keyPath:['person','id']})
        records.createIndex('person', 'person', {unique:false})
      }
      if (!db.objectStoreNames.contains('metadata')) db.createObjectStore('metadata')
    }
    let blocked = false
    request.onsuccess = () => {
      const db = request.result
      if (blocked) db.close()
      else resolve(db)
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
    const key = JSON.stringify([record.person,record.id])
    if (keys.has(key)) throw new Error('旧记忆编号重复，迁移已停止')
    keys.add(key)
  }
  return records
}

function normalizeMemory(record) {
  return {
    ...record,
    schemaVersion: record.schemaVersion ?? 1,
    activityTier: record.activityTier ?? (record.lifecycle === 'archived' ? 'archived' : 'hot'),
    manualArchive: record.manualArchive ?? record.lifecycle === 'archived',
  }
}

// All records and the completion marker share one read/write transaction.
// A failed validation or write cannot publish a partially migrated database.
export async function migrateLegacyMemories(db, storage = globalThis.localStorage) {
  if (!storage) throw new Error('旧记忆存储不可用')
  return new Promise((resolve, reject) => {
    const tx = db.transaction(['records','metadata'], 'readwrite')
    const records = tx.objectStore('records'), meta = tx.objectStore('metadata')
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
          records.add(normalizeMemory(row))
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
            const perPerson = records.index('person').count(person)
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

export function listMemoryDatabase(db, person, keyRange = globalThis.IDBKeyRange) {
  if (!person || !keyRange) return Promise.reject(new Error('无效助手或数据库不可用'))
  return new Promise((resolve, reject) => {
    const tx = db.transaction('records', 'readonly')
    const request = tx.objectStore('records').index('person').getAll(keyRange.only(person))
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error || new Error('记忆读取失败'))
  })
}

// Startup and the first API request share the same migration barrier.
let opening
export function warmupLocalMemory() {
  if (!opening) {
    opening = openMemoryDatabase().then(async db => {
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

export async function memoryTransaction(person, mutate, db) {
  db ??= await warmupLocalMemory()
  return new Promise((resolve, reject) => {
    const tx = db.transaction('records', mutate ? 'readwrite' : 'readonly')
    const store = tx.objectStore('records')
    const request = person === undefined ? store.getAll() : store.index('person').getAll(person)
    let result, failure
    request.onsuccess = () => {
      const rows = request.result
      if (!mutate) { result = rows; return }
      try {
        result = mutate(rows, store)
      } catch (error) {
        failure = error
        tx.abort()
      }
    }
    tx.oncomplete = () => resolve(result)
    tx.onabort = () => reject(failure || tx.error || new Error('记忆事务失败'))
  })
}

export async function restoreLocalMemories(raw, db) {
  const incoming = legacyRecords({getItem: () => raw})
  const touched = await memoryTransaction(undefined, (rows, store) => {
    const prior = new Map(rows.map(row => [JSON.stringify([row.person, row.id]), row]))
    return incoming.map(row => {
      const before = prior.get(JSON.stringify([row.person, row.id]))
      const after = normalizeMemory(row)
      store.put(after)
      return {before, after}
    })
  }, db)
  return () => memoryTransaction(undefined, (rows, store) => {
    const current = new Map(rows.map(row => [JSON.stringify([row.person, row.id]), row]))
    for (const {before, after} of touched) {
      const key = [after.person, after.id]
      if (JSON.stringify(current.get(JSON.stringify(key))) !== JSON.stringify(after)) throw new Error('恢复期间记忆已发生变化')
      if (before) store.put(before)
      else store.delete(key)
    }
  }, db)
}
