export const DIRECTORY_STATE_KEY = 'ai-home.fixedMemoryDirectory'
export const OUTBOX = 'memoryOutbox'
export const JOURNAL_META = 'memoryJournalMeta'
export const JOURNALED_TABLES = ['items','albums','emotionStates','dreamJobs','memoryRelations','procedures','dreamNotes','userProfiles','assistantProfiles','memoryControls']

export function directoryState(storage=globalThis.localStorage) {
  try {
    const state=JSON.parse(storage.getItem(DIRECTORY_STATE_KEY) || 'null')
    return state && typeof state.binding === 'string' && /^[a-f0-9-]{36}$/.test(state.epoch) ? state : null
  } catch { return null }
}

export function journalStores(names,storage=globalThis.localStorage) {
  return directoryState(storage) ? [...new Set([...names,OUTBOX,JOURNAL_META])] : names
}

export function enqueueJournalEvent(tx,epoch,table,operation,key,value) {
  const add=tx.objectStore(OUTBOX).add({epoch,id:crypto.randomUUID(),at:new Date().toISOString(),table,operation,key,value})
  add.onsuccess=()=>tx.objectStore(JOURNAL_META).put(add.result,'head')
}

export function journalStore(tx,name,storage=globalThis.localStorage) {
  const table=tx.objectStore(name)
  if (!tx.objectStoreNames.contains(OUTBOX) || !JOURNALED_TABLES.includes(name)) return table
  const state=directoryState(storage)
  if (!state) return table
  const append=(operation,key,value)=>enqueueJournalEvent(tx,state.epoch,name,operation,key,value)
  return new Proxy(table,{
    get(target,property) {
      if (property === 'add' || property === 'put') return value=>{
        const request=target[property](value)
        request.addEventListener('success',()=>append('put',request.result,value))
        return request
      }
      if (property === 'delete') return key=>{
        const request=target.delete(key)
        request.addEventListener('success',()=>append('delete',key))
        return request
      }
      const value=Reflect.get(target,property,target)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
}
