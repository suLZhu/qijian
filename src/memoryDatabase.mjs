import { MEMORY_PARTITION, MEMORY_SCOPE } from './memorySchema.mjs'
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
                const row=cursor.value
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
        // 固定目录已退役（接缝 P1-7）：旧 outbox/journal 表只保留
        // schema 兼容（存量数据不删、降级旧版不砖），不再有新写入。
        db.createObjectStore('memoryOutbox',{keyPath:'seq',autoIncrement:true})
        db.createObjectStore('memoryJournalMeta')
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

let opening
export function warmupLocalMemory() {
  if (!opening) {
    opening = Promise.resolve(startupGate).then(()=>openMemoryDatabase()).catch(error => {
      opening = undefined
      throw error
    })
  }
  return opening
}
