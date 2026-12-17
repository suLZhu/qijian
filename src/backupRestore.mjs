import {applyLargeChatRestore,isChatQuota,largeChatEnabled} from './largeChatStore.mjs'
import {applyIdbRestore} from './idbStateStore.mjs'
import { mergeAssistantChatRestore } from './backupAssistant.mjs'
import { restoreDreamData } from './dreamStore.mjs'
import { restoreTurnEmotions } from './emotionStore.mjs'
import { restoreLocalMemories } from './memoryDatabase.mjs'
import { pulseOwnerFromStorageKey, pulseStateForRestore, notifyPulseChanged } from './autonomyPulse.mjs'
import { PULSE_SURFACE_STORAGE_KEY, pulseSurfacesForRestore, notifyPulseSurfaceChanged } from './pulseSurfaces.mjs'
import { WORKFLOW_STORAGE_KEY, workflowsForRestore } from './workflows.mjs'
import { LIFE_EVENT, LIFE_STORAGE_PREFIX, lifeStateForRestore } from './autonomyLife.mjs'

// IndexedDB 和本地设置先写，服务器事务最后提交；任何失败时回滚本地更改。
export async function executeBackupRestore({storage, local, applyIndexed, syncServer, markPending, memoryBackup, memoryTombstones, emotionBackup, dreamBackup, chatAssistant, useIndexedChats}) {
  // Validate the added fields before touching the existing stores. Missing fields
  // in older backups mean 'leave unchanged', not 'turn everything off'.
  const restored = {...local}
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
        restored[key] = JSON.stringify(workflowsForRestore(value, storage.getItem(key)))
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
  const keys = Object.keys(restored)
  if (markPending && !keys.includes('ai-home.restorePending')) keys.push('ai-home.restorePending')
  let previous = chatAssistant ? {} : Object.fromEntries(keys.map(key => [key, storage.getItem(key)]))
  const rollbackIndexed = await applyIndexed()
  let rollbackMemory, rollbackEmotions, rollbackDream, rollbackChats, rollbackIdb
  try {
    if (memoryBackup !== undefined || memoryTombstones !== undefined) rollbackMemory = await restoreLocalMemories(memoryBackup ?? '[]', undefined, memoryTombstones || [])
    if (emotionBackup !== undefined) rollbackEmotions = await restoreTurnEmotions(emotionBackup)
    if (dreamBackup !== undefined) rollbackDream = await restoreDreamData(dreamBackup)
    const writes = chatAssistant ? mergeAssistantChatRestore(storage,restored,chatAssistant) : restored
    if (chatAssistant) previous = Object.fromEntries(keys.map(key => [key, storage.getItem(key)]))
    const persist=values=>{for (const [key,value] of Object.entries(values)) if (typeof value === 'string') storage.setItem(key,value)}
    // 冷热分离：完整快照与大镜像键的大体积部分先落 IndexedDB（带回滚），
    // 同步 persist 只写轻量子集，避免恢复大备份时 localStorage 配额爆掉。
    const idb=await applyIdbRestore(storage,writes)
    rollbackIdb=idb.rollback
    const chat=await applyLargeChatRestore(storage,idb.values,useIndexedChats)
    rollbackChats=chat.rollback
    try{persist(chat.values)}catch(error){
      if(!useIndexedChats||rollbackChats||!isChatQuota(error))throw error
      // Undo partial synchronous writes before handing the complete history to IndexedDB.
      for(const [key,value] of Object.entries(previous)){if(value===null)storage.removeItem(key);else storage.setItem(key,value)}
      const fallback=await applyLargeChatRestore(storage,chat.values,true,true)
      if(!fallback.rollback)throw error
      rollbackChats=fallback.rollback
      persist(fallback.values)
    }
    // 已 spill 进 IndexedDB 的大镜像键清掉 localStorage 旧副本释放配额
    // （缓存/IDB 为准，备份导出会叠回）。
    for (const key of idb.spilledKeys || []) { try { storage.removeItem(key) } catch {} }
    if (markPending) storage.setItem('ai-home.restorePending','1')
    await syncServer()
  } catch (error) {
    let failed = false
    try { await rollbackChats?.() } catch { failed = true }
    try { await rollbackIdb?.() } catch { failed = true }
    for (const [key,value] of Object.entries(previous)) {
      if (rollbackChats && largeChatEnabled(storage) && (key==='ai-home.conversations'||key==='ai-home.messages'||key==='ai-home.activeConversationIds')) continue
      try { if (value === null) storage.removeItem(key); else if(rollbackChats&&key==='ai-home.local.state'){const v=JSON.parse(value);delete v.conversations;delete v.messages;delete v.activeConversationIds;storage.setItem(key,JSON.stringify(v))} else storage.setItem(key,value) } catch { failed = true }
    }
    try { await rollbackDream?.() } catch { failed = true }
    try { await rollbackEmotions?.() } catch { failed = true }
    try { await rollbackMemory?.() } catch { failed = true }
    try { await rollbackIndexed() } catch { failed = true }
    if (failed) throw new Error('恢复失败且本地回滚不完整，请保留备份并停止恢复')
    throw error
  }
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
