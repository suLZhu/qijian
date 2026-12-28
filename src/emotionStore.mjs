import { DREAM_TABLES } from './dreamStore.mjs'
import { warmupLocalMemory, memoryTombstoneOf } from './memoryDatabase.mjs'
import { MEMORY_SCOPE, memoryScope, memoryIdempotencyKey } from './memorySchema.mjs'
import { normalizeEmotionState, decayedEmotion, nextEmotionForReply } from './emotionState.mjs'
import { centralAssertNoLeftover, centralSet } from './centralWriteGate.mjs'
import { currentGroupChat } from './largeChatStore.mjs'
import { circleAttachments } from './circleAttachments.mjs'

// 写闸（接缝 P1-5）：与相册等 IDB 域一致，恢复三窗口期间迟到
// 写入明示拒绝不拼代；恢复自身走 restoreTurnEmotions 不受此拦。
const assertEmotionWritable = action =>
  centralAssertNoLeftover(typeof localStorage !== 'undefined' ? localStorage : null, action)

export const EMOTION_UPDATED = 'aihome:emotion-updated'

export function emotionTurnId(sessionId, assistantMessageId) {
  return memoryIdempotencyKey(sessionId,assistantMessageId,'emotion')
}

export async function saveTurnEmotion(input, db) {
  assertEmotionWritable('回合情绪保存')
  const {assistantId, sessionId, assistantMessageId, turnOrder, partition} = input
  const id = emotionTurnId(sessionId,assistantMessageId)
  const state = normalizeEmotionState(input.state)
  if (!assistantId || !id || !Number.isSafeInteger(turnOrder) || turnOrder <= 0 || !state) return false
  db ??= await warmupLocalMemory()
  assertEmotionWritable('回合情绪保存')
  if (input.isCurrent && !input.isCurrent()) return false
  const scope = memoryScope(assistantId,partition)
  const key = [...scope,id]
  return new Promise((resolve,reject)=>{
    const tx = db.transaction(['emotionStates','items','memoryControls'],'readwrite')
    const store = tx.objectStore('emotionStates')
    const items = tx.objectStore('items')
    let saved = false
    const policy = tx.objectStore('memoryControls').get([...scope,'source:'+sessionId])
    policy.onsuccess = () => {
      if (policy.result || (input.isCurrent && !input.isCurrent())) return
      const read = store.get(key)
      read.onsuccess = () => {
        if (read.result?.turnOrder >= turnOrder || (input.isCurrent && !input.isCurrent())) return
        store.put({...Object.fromEntries(MEMORY_SCOPE.map((name,index)=>[name,scope[index]])),id,sessionId,assistantMessageId,turnOrder,state})
        const related = items.index('scope').getAll(scope)
        related.onsuccess = () => {
          for (const item of related.result) {
            if (item.emotionTurnId === id && !item.deletedAt) items.put({...item,emotion:state})
          }
        }
        saved = true
      }
    }
    tx.oncomplete=()=>resolve(saved)
    tx.onabort=()=>reject(tx.error || new Error('保存回合情绪失败'))
  })
}

// 统一衰减入口：带 turnOrder 在读取侧衰减，召回/脉冲/widget/查岗
// 共用同一口径，不再各自拿未衰减的旧情绪。now 可注入供测试。
export async function readLatestEmotion(assistantId, db, partition, now = Date.now()) {
  if (!assistantId) return null
  db ??= await warmupLocalMemory()
  const scope = memoryScope(assistantId,partition)
  return new Promise((resolve,reject)=>{
    const tx = db.transaction('emotionStates')
    const range = IDBKeyRange.bound([...scope,0],[...scope,Number.MAX_SAFE_INTEGER])
    const cursor = tx.objectStore('emotionStates').index('scopeByTurn').openCursor(range,'prev')
    cursor.onsuccess=()=>{
      const row=cursor.result?.value
      resolve(row?.state ? decayedEmotion(normalizeEmotionState(row.state), row.turnOrder, now) : null)
    }
    tx.onabort=()=>reject(tx.error || new Error('读取回合情绪失败'))
  })
}

/** UI history stays in the same assistant scope and reads a bounded time window. */
export async function readLatestEmotionEntry(assistantId, db, partition) {
  if (!assistantId) return null
  db ??= await warmupLocalMemory()
  const scope = memoryScope(assistantId,partition)
  return new Promise((resolve,reject)=>{
    const tx = db.transaction('emotionStates')
    const range = IDBKeyRange.bound([...scope,0],[...scope,Number.MAX_SAFE_INTEGER])
    const cursor = tx.objectStore('emotionStates').index('scopeByTurn').openCursor(range,'prev')
    cursor.onsuccess=()=>resolve(cursor.result?.value?{state:cursor.result.value.state,turnOrder:cursor.result.value.turnOrder}:null)
    tx.onabort=()=>reject(tx.error || new Error('读取回合情绪失败'))
  })
}
export async function readRecentTurnEmotions(assistantId, since, db, partition, limit = 2048) {
  if (!assistantId || !Number.isSafeInteger(since) || since < 0) return []
  db ??= await warmupLocalMemory()
  const scope = memoryScope(assistantId,partition)
  const max = Math.max(1,Math.min(2048,Number.isSafeInteger(limit)?limit:2048))
  return new Promise((resolve,reject)=>{
    const tx = db.transaction('emotionStates')
    const range = IDBKeyRange.bound([...scope,since],[...scope,Number.MAX_SAFE_INTEGER])
    const read = tx.objectStore('emotionStates').index('scopeByTurn').openCursor(range,'prev')
    const rows=[]
    read.onsuccess=()=>{
      const cursor=read.result
      if (!cursor) return
      const { turnOrder, state } = cursor.value
      const normalized=normalizeEmotionState(state)
      if (normalized) rows.push({at:turnOrder,state:normalized})
      if (rows.length < max) cursor.continue()
    }
    tx.oncomplete=()=>resolve(rows)
    tx.onabort=()=>reject(tx.error || new Error('读取近期情绪失败'))
  })
}

export async function exportEmotionMemorySnapshot(db) {
  db ??= await warmupLocalMemory()
  return new Promise((resolve,reject)=>{
    const tx = db.transaction(['emotionStates','memoryControls',...DREAM_TABLES])
    const controls = tx.objectStore('memoryControls').getAll()
    const emotions = tx.objectStore('emotionStates').getAll()
    const dreams = Object.fromEntries(DREAM_TABLES.map(name=>[name,tx.objectStore(name).getAll()]))
    tx.oncomplete=()=>resolve({memories:[],
      // Content-free destroyed markers travel with the backup so a restore
      // on another device cannot resurrect destroyed memories either.
      tombstones:controls.result.map(memoryTombstoneOf).filter(Boolean),
      emotions:emotions.result,
      dreams:Object.fromEntries(Object.entries(dreams).map(([name,read])=>[name,read.result]))})
    tx.onabort=()=>reject(tx.error || new Error('读取情绪备份失败'))
  })
}

export async function restoreTurnEmotions(rows, db, { replace = false } = {}) {
  if (!Array.isArray(rows)) throw new Error('回合情绪备份格式无效')
  const seen = new Set()
  const incoming = rows.map(row=>{
    const scope = MEMORY_SCOPE.map(name=>row?.[name])
    const id = emotionTurnId(row?.sessionId,row?.assistantMessageId)
    const state = normalizeEmotionState(row?.state)
    if (!scope.every(value=>typeof value === 'string' && value) || !id || row.id !== id ||
        !Number.isSafeInteger(row.turnOrder) || row.turnOrder <= 0 || !state) throw new Error('回合情绪备份条目无效')
    const key = [...scope,id]
    const encoded = JSON.stringify(key)
    if (seen.has(encoded)) throw new Error('回合情绪备份包含重复编号')
    seen.add(encoded)
    return {key,row:{...row,state}}
  })
  db ??= await warmupLocalMemory()
  const transaction = (entries,apply) => new Promise((resolve,reject)=>{
    const tx = db.transaction(['emotionStates'],'readwrite')
    const store = tx.objectStore('emotionStates')
    const changes = []
    let failure
    for (const entry of entries) {
      const read = store.get(entry.key)
      read.onsuccess=()=>{
        try { apply(store,entry,read.result,changes) }
        catch (error) { failure=error; tx.abort() }
      }
    }
    tx.oncomplete=()=>resolve(changes)
    tx.onabort=()=>reject(failure || tx.error || new Error('回合情绪恢复事务失败'))
  })
  const changes = await transaction(incoming,(store,{key,row},before,changed)=>{
    if (!replace && before?.turnOrder >= row.turnOrder) return
    if (JSON.stringify(before) === JSON.stringify(row)) return
    changed.push({key,row,before})
    store.put(row)
  })
  if (replace) {
    const incomingKeys = new Set(incoming.map(entry => JSON.stringify(entry.key)))
    const deletions = await new Promise((resolve,reject)=>{
      const tx = db.transaction(['emotionStates'],'readwrite')
      const store = tx.objectStore('emotionStates')
      const read = store.getAll(); const changed = []
      read.onsuccess=()=>{
        for (const row of read.result||[]) {
          const key=[...MEMORY_SCOPE.map(name=>row[name]),row.id]
          if (incomingKeys.has(JSON.stringify(key))) continue
          changed.push({key,row:undefined,before:row})
          store.delete(key)
        }
      }
      tx.oncomplete=()=>resolve(changed)
      tx.onabort=()=>reject(tx.error||new Error('回合情绪回滚式恢复失败'))
    })
    changes.push(...deletions)
  }
  return () => transaction(changes,(store,{key,row,before},current)=>{
    if (JSON.stringify(current) !== JSON.stringify(row)) throw new Error('恢复期间回合情绪已改变')
    if (before) store.put(before)
    else store.delete(key)
  })
}

// Same offline cue classifier for successfully delivered private/group/task
// replies. A voice-only reply uses its actual transcript, not a tool receipt.
export function emotionReplyText(content, attachments = []) {
  return [typeof content === 'string' ? content.trim() : '',
    ...attachments.filter(a => typeof a?.type === 'string' && a.type.startsWith('audio/'))
      .map(a => typeof a.voiceTranscript === 'string' ? a.voiceTranscript.trim() : '')]
    .filter(Boolean).join('\n')
}
let lastEmotionOrder = 0
export async function recordReplyEmotion({assistantId,sessionId,assistantMessageId,text,isCurrent=()=>true,
  storage=globalThis.localStorage}, db) {
  if(!assistantId||!sessionId||!assistantMessageId||!text?.trim()||!storage||!isCurrent())return false
  assertEmotionWritable('回合情绪保存')
  const key='ai-home.emotion-streak.'+assistantId
  const decided=nextEmotionForReply(text,Number(storage.getItem(key))||0)
  centralSet(storage,key,String(decided.streak))
  if(!decided.state)return false
  const turnOrder=lastEmotionOrder=Math.max(Date.now(), lastEmotionOrder+1)
  const saved=await saveTurnEmotion({assistantId,sessionId,assistantMessageId,turnOrder,state:decided.state,isCurrent},db)
  if(saved&&typeof window!=='undefined')window.dispatchEvent(new CustomEvent(EMOTION_UPDATED,{detail:assistantId}))
  return saved
}
// Group UI and assistant-authored group delivery share the same durable
// source check, not the generated result before it is saved.
export async function recordCircleReplyEmotion(assistantId,sessionId,assistantMessageId){
  const getRow=()=>{const group=currentGroupChat();return group?.id===sessionId?group.messages.find(row=>row.id===assistantMessageId&&row.authorId===assistantId):null}
  const row=getRow()
  if(!row)return false
  const text=emotionReplyText(row.text,circleAttachments(row))
  return recordReplyEmotion({assistantId,sessionId,assistantMessageId,text,isCurrent:()=>{
    const current=getRow();return !!current&&emotionReplyText(current.text,circleAttachments(current))===text
  }})
}
export function isCurrentEmotionReply(conversations, sessionId, messageId, answer) {
  const reply=conversations.find(conversation=>conversation.id === sessionId)?.messages.find(message=>message.id === messageId)
  return reply?.role === 'assistant' && !reply.nonFactual && emotionReplyText(reply.content,reply.attachments) === answer
}

export async function readScopedTurnEmotions(assistantId, db, partition) {
  db ??= await warmupLocalMemory()
  const scope=memoryScope(assistantId,partition)
  return new Promise((resolve,reject)=>{
    const tx=db.transaction('emotionStates')
    const read=tx.objectStore('emotionStates').index('scopeByTurn').getAll(IDBKeyRange.bound([...scope,0],[...scope,Number.MAX_SAFE_INTEGER]))
    tx.oncomplete=()=>resolve(read.result)
    tx.onabort=()=>reject(tx.error || new Error('读取情绪证据失败'))
  })
}
