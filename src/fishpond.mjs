import {isRestoreWriteGateActive,isRestoreCommittedAwaitingReload,leftoverRestoreJournal} from './restoreWriteGate.mjs'
import {cleanupMessageText} from './messageCleanup.mjs'
import {stripTagletCards} from './tagletCards.mjs'
import {OVER_LIMIT_ACCEPT_FACTOR,gameWriteBudget,jsonSize,dropCountToFit,trimNotice,evictNotice} from './gameQuota.mjs'

// Local-only game. Never serialize its state into model history, tool metadata or recall.
export const FISH_KEY='ai-home.fishpond.v1'
export const FISH_PENDING_KEY='ai-home.fishpond.pending.v1'
export const FISH_EVENT='qijian:fishpond-updated'
export const PONDS=['浪漫','幻想','奇趣','未来']
// 鱼册上限：只保留最近的记录，避免与聊天抢 localStorage 配额。
export const MAX_FISH_RECORDS=300
const MAX_FISH_BYTES=256*1024
const MAX_PENDING_SETTLEMENTS=50
const empty=()=>({version:1,round:null,records:[],pack:{}})
const validPack=(p,maxWords=100)=>!!p&&typeof p==='object'&&!Array.isArray(p)&&Object.entries(p).every(([k,v])=>PONDS.includes(k)&&Array.isArray(v)&&v.length<=maxWords&&v.every(w=>typeof w==='string'&&!!w.trim()&&w.length<=80))
const string=v=>typeof v==='string'&&!!v.trim()
const validRound=r=>r&&string(r.id)&&PONDS.includes(r.pond)&&string(r.target)&&r.target.length<=80&&string(r.conversationId)&&Array.isArray(r.players)&&r.players.length>=1&&r.players.length<=2&&r.players.every(string)&&new Set(r.players).size===r.players.length&&Number.isFinite(r.startedAt)
const validRecord=r=>validRound(r)&&['caught','escaped','cancelled'].includes(r.result)&&Number.isFinite(r.finishedAt)&&(r.result==='cancelled'||string(r.messageId))&&(r.result!=='caught'||r.players.includes(r.winner))
// 存量超上限不判损坏（P2-1）：形状成立但条数超限时读侧裁剪到上限、
// 保留最近，备份校验/恢复/自动备份走同一 valid 口径；超过 10 倍仍判损坏。
function normalizeFishState(s){
  if(!s||s.version!==1||!(s.round===null||validRound(s.round))||!Array.isArray(s.records)
    ||s.records.length>MAX_FISH_RECORDS*OVER_LIMIT_ACCEPT_FACTOR||!s.records.every(validRecord)
    ||!(s.pack===undefined||validPack(s.pack,100*OVER_LIMIT_ACCEPT_FACTOR)))return null
  const parts=[]
  let records=s.records,pack=s.pack
  if(records.length>MAX_FISH_RECORDS){
    parts.push('鱼册 '+records.length+'→'+MAX_FISH_RECORDS+' 条')
    records=[...records].sort((a,b)=>b.finishedAt-a.finishedAt).slice(0,MAX_FISH_RECORDS)
  }
  if(pack&&Object.values(pack).some(words=>words.length>100)){
    parts.push('鱼词包每塘保留最近 100 个词')
    pack=Object.fromEntries(Object.entries(pack).map(([k,words])=>[k,words.slice(0,100)]))
  }
  return {state:parts.length?{...s,records,pack}:s,parts}
}
export function validFishState(s){return normalizeFishState(s)!==null}
let storageNotice=''
export const fishStorageNotice=()=>storageNotice
export function readFishState(storage=globalThis.localStorage){
  const raw=storage.getItem(FISH_KEY)
  if(raw===null)return empty()
  let s;try{s=JSON.parse(raw)}catch{throw Error('鱼塘存档损坏，原文保留，请从备份恢复')}
  const normalized=normalizeFishState(s)
  if(!normalized)throw Error('鱼塘存档格式异常，原文保留，请从备份恢复')
  if(normalized.parts.length)storageNotice=trimNotice('鱼塘',normalized.parts)
  return normalized.state
}
function checkWrite(storage){if(isRestoreWriteGateActive()||isRestoreCommittedAwaitingReload()||leftoverRestoreJournal(storage))throw Error('恢复尚未结束，鱼塘暂不能保存')}
function emit(detail){if(typeof window!=='undefined')window.dispatchEvent(new CustomEvent(FISH_EVENT,{detail}))}
function write(storage,state,event){
  checkWrite(storage)
  const normalized=normalizeFishState(state)
  if(!normalized)throw Error('鱼塘数据校验失败，原存档保留')
  let next=normalized.state,raw=JSON.stringify(next)
  const budget=gameWriteBudget(storage,FISH_KEY,MAX_FISH_BYTES)
  let evicted=0
  while(raw.length>budget&&next.records.length){
    const sorted=[...next.records].sort((a,b)=>b.finishedAt-a.finishedAt)
    const drop=Math.max(1,dropCountToFit(raw.length,budget,sorted.slice().reverse().map(jsonSize)))
    evicted+=drop
    next={...next,records:sorted.slice(0,sorted.length-drop)}
    raw=JSON.stringify(next)
  }
  if(raw.length>budget)throw Error('鱼塘存档已达上限（四游戏总预算已满），请先整理其他游戏的旧记录，原存档保留')
  storage.setItem(FISH_KEY,raw)
  // 主存档能写了，顺带把内存里的待结算槽落盘，防恢复后又重启丢失。
  const pending=readPendingSettlements(storage)
  if(pending.length)persistPendingSettlements(storage,pending)
  fishError=''
  storageNotice=evicted?evictNotice('鱼塘',['鱼册最旧 '+evicted+' 条']):''
  emit(event)
  return next
}
const id=()=>globalThis.crypto?.randomUUID?.()||`${Date.now()}-${Math.random().toString(36).slice(2)}`
export function startFishRound({pond,target,conversationId,players},storage=globalThis.localStorage,now=Date.now()){
  const state=readFishState(storage);if(state.round)throw Error('先结束正在进行的一轮')
  const round={id:id(),pond,target:String(target??'').trim(),conversationId,players:[...players],startedAt:now}
  if(!validRound(round)||round.target.replace(/\s/g,'').length===0)throw Error('请选择鱼塘、玩家、秘密词和已有会话')
  const next=write(storage,{...state,round},{type:'start'})
  clearPendingSettlements(storage,()=>true)
  return next
}
export function importFishPack(raw,storage=globalThis.localStorage,mode='replace'){
  let pack=raw
  if(typeof raw==='string'){try{pack=JSON.parse(raw)}catch{throw Error('词包不是有效的 JSON，请检查括号和引号后再导入')}}
  if(!validPack(pack)||Object.keys(pack).length===0)throw Error('词包格式应为鱼塘名对应秘密词数组，最多每塘 100 个词')
  const state=readFishState(storage)
  const incoming=Object.fromEntries(Object.entries(pack).map(([k,words])=>[k,[...new Set(words.map(w=>w.trim()))]]))
  let next=incoming
  if(mode==='merge'){
    next={...(state.pack||{})}
    for(const [pond,words] of Object.entries(incoming)){
      const merged=[...new Set([...(next[pond]||[]),...words])]
      if(merged.length>100)throw Error('合并后「'+pond+'」超过 100 个词，请先清空词包或改用替换导入')
      next[pond]=merged
    }
  }
  return write(storage,{...state,pack:next},{type:'pack'})
}
export function clearFishPack(storage=globalThis.localStorage){
  const state=readFishState(storage);return write(storage,{...state,pack:{}},{type:'pack'})
}
export function cancelFishRound(storage=globalThis.localStorage,now=Date.now()){
  const s=readFishState(storage);if(!s.round)return s
  const next=write(storage,{...s,round:null,records:[{...s.round,result:'cancelled',finishedAt:now},...s.records]},{type:'cancelled'})
  clearPendingSettlements(storage,slot=>slot.roundId===s.round.id)
  return next
}
// Capture at the actual accepted user turn, then use that exact token for its successful reply.
// A later game must never be won by a reply already in flight when the game began.
export function fishRoundToken(conversationId,assistantId,storage=globalThis.localStorage,now=Date.now()){
  try{const r=readFishState(storage).round;return r&&r.conversationId===conversationId&&r.startedAt<=now&&(!assistantId||r.players.includes(assistantId))?r.id:null}catch{return null}
}
export function fishDialogueText(text){
  // Only visible ordinary prose, not hidden tags, code, embeds or markdown destinations.
  return cleanupMessageText(stripTagletCards(String(text||'')))
    .replace(/```[\s\S]*?(?:```|$)/g,' ').replace(/`[^`]*`/g,' ')
    .replace(/<think\b[^>]*>[\s\S]*?(?:<\/think>|$)/gi,' ')
    .replace(/<[^>]*>/g,' ').replace(/!\[[^\]]*\]\([^)]*\)/g,' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g,'$1').replace(/(?:https?:\/\/|www\.)[^\s]+/gi,' ')
    .replace(/^\s*>.*$/gm,' ').replace(/[*_~#]/g,'')
}
const normalize=s=>String(s).normalize('NFKC').toLocaleLowerCase()
export function matchFishWord(text,target){return !!target&&normalize(fishDialogueText(text)).includes(normalize(target))}
// 一次保存失败（恢复期/配额满）只记下待结算事件，不毒化本轮（P2-3）：
// 待结算多槽落盘、重启可恢复，两次失败互不覆盖；只存判定所需的
// 轮次/消息标识，不复制聊天原文（说词在捕获时已判定命中）。
let fishError=''
export const fishSaveError=()=>fishError
const validSlot=v=>!!v&&typeof v==='object'&&string(v.roundId)&&string(v.conversationId)
  &&string(v.assistantId)&&string(v.messageId)&&['user','assistant'].includes(v.role)&&Number.isFinite(v.at)
const slotKey=slot=>slot.roundId+'\n'+slot.messageId
const memoryPending=new WeakMap()
let lastPending=[]
function readPendingSettlements(storage){
  let stored=[]
  if(storage){
    try{const parsed=JSON.parse(storage.getItem(FISH_PENDING_KEY)||'[]');if(Array.isArray(parsed))stored=parsed.filter(validSlot)}catch{}
  }
  const seen=new Set(),slots=[]
  for(const slot of [...stored,...(storage?memoryPending.get(storage)||[]:lastPending)]){
    if(seen.has(slotKey(slot)))continue
    seen.add(slotKey(slot));slots.push(slot)
  }
  return slots.sort((a,b)=>a.at-b.at)
}
function persistPendingSettlements(storage,slots){
  if(storage)memoryPending.set(storage,slots)
  lastPending=slots
  if(!storage)return
  try{
    checkWrite(storage)
    if(slots.length)storage.setItem(FISH_PENDING_KEY,JSON.stringify(slots))
    else storage.removeItem(FISH_PENDING_KEY)
  }catch{/* 落盘失败保留内存槽，条件恢复后重试时再落盘/结算 */}
}
function clearPendingSettlements(storage,match){
  const slots=readPendingSettlements(storage)
  const kept=slots.filter(slot=>!match(slot))
  if(kept.length!==slots.length)persistPendingSettlements(storage,kept)
}
export const fishPendingSettlements=(storage=globalThis.localStorage)=>readPendingSettlements(storage).map(slot=>({...slot}))
export const fishPendingSettlement=(storage=globalThis.localStorage)=>fishPendingSettlements(storage)[0]||null
function settleSlot(slot,storage){
  const s=readFishState(storage),r=s.round
  if(!r||r.id!==slot.roundId||r.conversationId!==slot.conversationId||!r.players.includes(slot.assistantId))return 'stale'
  if(s.records.some(row=>row.messageId===slot.messageId&&row.conversationId===r.conversationId))return 'stale'
  // No private chat quote copied into the shared book. Keep the actual message ID, timestamp and winner.
  const record={...r,result:slot.role==='user'?'escaped':'caught',winner:slot.role==='assistant'?slot.assistantId:null,messageId:slot.messageId,finishedAt:slot.at}
  write(storage,{...s,round:null,records:[record,...s.records]},{type:record.result,conversationId:r.conversationId,roundId:r.id})
  return record
}
export function retryFishSettlement(storage=globalThis.localStorage,now=Date.now()){
  let slots=readPendingSettlements(storage)
  if(!slots.length)return null
  for(const slot of [...slots]){
    let result
    try{result=settleSlot(slot,storage)}
    catch(error){
      // 仍保存不了（配额/恢复期）：全部槽原样保留，不覆盖、不丢弃。
      persistPendingSettlements(storage,slots)
      fishError=String(error?.message||error);emit({type:'error',error:fishError})
      return null
    }
    if(result==='stale'){slots=slots.filter(v=>slotKey(v)!==slotKey(slot));continue}
    // 先到者结算，本轮其余待结算作废。
    persistPendingSettlements(storage,slots.filter(v=>v.roundId!==slot.roundId))
    fishError=''
    return result
  }
  persistPendingSettlements(storage,slots)
  if(!slots.length&&fishError){fishError='';emit({type:'error-cleared'})}
  return null
}
export function recordFishMessage(event,storage=globalThis.localStorage,now=Date.now()){
  // The only callers are accepted user posts and successful committed natural replies.
  if(!event.roundId||!event.messageId||!['user','assistant'].includes(event.role)||event.eligible===false)return null
  const slot={roundId:event.roundId,conversationId:event.conversationId,assistantId:event.assistantId,role:event.role,messageId:event.messageId,at:now}
  let matched=false
  try{
    const s=readFishState(storage),r=s.round
    // 用户与助手同一判定口径：只认可见普通文字，代码块/引用/链接里贴词不算说出。
    if(!r||r.id!==event.roundId||r.conversationId!==event.conversationId||now<r.startedAt||!r.players.includes(event.assistantId)||!matchFishWord(event.text,r.target))return null
    if(s.records.some(row=>row.messageId===event.messageId&&row.conversationId===r.conversationId))return null
    matched=true
    const record=settleSlot(slot,storage)
    if(record!=='stale')clearPendingSettlements(storage,v=>v.roundId===slot.roundId)
    return record==='stale'?null:record
  }catch(error){
    // 未完成说词判定就失败（如存档损坏读不出）不记待结算，防误结算。
    if(!matched){fishError=String(error?.message||error);emit({type:'error',error:fishError});return null}
    const slots=readPendingSettlements(storage)
    if(!slots.some(v=>slotKey(v)===slotKey(slot)))slots.push(slot)
    const kept=slots.slice(-MAX_PENDING_SETTLEMENTS)
    persistPendingSettlements(storage,kept)
    fishError=String(error?.message||error)
      +(slots.length>kept.length?'（待结算已达上限，最早的待结算已整理掉）':'')
    emit({type:'error',error:fishError})
    return null
  }
}
