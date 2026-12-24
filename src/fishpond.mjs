import {isRestoreWriteGateActive,isRestoreCommittedAwaitingReload,leftoverRestoreJournal} from './restoreWriteGate.mjs'
import {cleanupMessageText} from './messageCleanup.mjs'
import {stripTagletCards} from './tagletCards.mjs'

// Local-only game. Never serialize its state into model history, tool metadata or recall.
export const FISH_KEY='ai-home.fishpond.v1'
export const FISH_EVENT='qijian:fishpond-updated'
export const PONDS=['浪漫','幻想','奇趣','未来']
// 鱼册上限：只保留最近的记录，避免与聊天抢 localStorage 配额。
export const MAX_FISH_RECORDS=300
const empty=()=>({version:1,round:null,records:[],pack:{}})
const validPack=p=>!!p&&typeof p==='object'&&!Array.isArray(p)&&Object.entries(p).every(([k,v])=>PONDS.includes(k)&&Array.isArray(v)&&v.length<=100&&v.every(w=>typeof w==='string'&&!!w.trim()&&w.length<=80))
const string=v=>typeof v==='string'&&!!v.trim()
const validRound=r=>r&&string(r.id)&&PONDS.includes(r.pond)&&string(r.target)&&r.target.length<=80&&string(r.conversationId)&&Array.isArray(r.players)&&r.players.length>=1&&r.players.length<=2&&r.players.every(string)&&new Set(r.players).size===r.players.length&&Number.isFinite(r.startedAt)
const validRecord=r=>validRound(r)&&['caught','escaped','cancelled'].includes(r.result)&&Number.isFinite(r.finishedAt)&&(r.result==='cancelled'||string(r.messageId))&&(r.result!=='caught'||r.players.includes(r.winner))
export function validFishState(s){return !!s&&s.version===1&&(s.round===null||validRound(s.round))&&Array.isArray(s.records)&&s.records.length<=MAX_FISH_RECORDS&&s.records.every(validRecord)&&(s.pack===undefined||validPack(s.pack))}
export function readFishState(storage=globalThis.localStorage){
  const raw=storage.getItem(FISH_KEY)
  if(raw===null)return empty()
  let s;try{s=JSON.parse(raw)}catch{throw Error('鱼塘存档损坏，原文保留，请从备份恢复')}
  if(!validFishState(s))throw Error('鱼塘存档格式异常，原文保留，请从备份恢复')
  return s
}
function checkWrite(storage){if(isRestoreWriteGateActive()||isRestoreCommittedAwaitingReload()||leftoverRestoreJournal(storage))throw Error('恢复尚未结束，鱼塘暂不能保存')}
function emit(detail){if(typeof window!=='undefined')window.dispatchEvent(new CustomEvent(FISH_EVENT,{detail}))}
function write(storage,state,event){checkWrite(storage);const next=state.records.length>MAX_FISH_RECORDS?{...state,records:state.records.slice(0,MAX_FISH_RECORDS)}:state;storage.setItem(FISH_KEY,JSON.stringify(next));fishError='';pendingSettlement=null;emit(event);return next}
const id=()=>globalThis.crypto?.randomUUID?.()||`${Date.now()}-${Math.random().toString(36).slice(2)}`
export function startFishRound({pond,target,conversationId,players},storage=globalThis.localStorage,now=Date.now()){
  const state=readFishState(storage);if(state.round)throw Error('先结束正在进行的一轮')
  const round={id:id(),pond,target:String(target??'').trim(),conversationId,players:[...players],startedAt:now}
  if(!validRound(round)||round.target.replace(/\s/g,'').length===0)throw Error('请选择鱼塘、玩家、秘密词和已有会话')
  return write(storage,{...state,round},{type:'start'})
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
  return write(storage,{...s,round:null,records:[{...s.round,result:'cancelled',finishedAt:now},...s.records]},{type:'cancelled'})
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
// 一次保存失败（恢复期/配额满）只记下待结算事件，不毒化本轮：
// 条件恢复后可 retryFishSettlement 重试，之后的真消息也能正常结算。
let pendingSettlement=null
let fishError=''
export const fishSaveError=()=>fishError
export const fishPendingSettlement=()=>pendingSettlement?{...pendingSettlement}:null
export function retryFishSettlement(storage=globalThis.localStorage,now=Date.now()){
  if(!pendingSettlement)return null
  const event=pendingSettlement
  const record=recordFishMessage(event,storage,now)
  if(record)return record
  // 本轮已结束/取消时待结算作废，清掉错误提示，不再挂着。
  try{if(readFishState(storage).round?.id!==event.roundId){pendingSettlement=null;fishError='';emit({type:'error-cleared'})}}catch{}
  return null
}
export function recordFishMessage(event,storage=globalThis.localStorage,now=Date.now()){
  // The only callers are accepted user posts and successful committed natural replies.
  if(!event.roundId||!event.messageId||!['user','assistant'].includes(event.role)||event.eligible===false)return null
  try{
    const s=readFishState(storage),r=s.round
    // 用户与助手同一判定口径：只认可见普通文字，代码块/引用/链接里贴词不算说出。
    if(!r||r.id!==event.roundId||r.conversationId!==event.conversationId||now<r.startedAt||!r.players.includes(event.assistantId)||!matchFishWord(event.text,r.target))return null
    if(s.records.some(row=>row.messageId===event.messageId&&row.conversationId===r.conversationId))return null
    // No private chat quote copied into the shared book. Keep the actual message ID, timestamp and winner.
    const record={...r,result:event.role==='user'?'escaped':'caught',winner:event.role==='assistant'?event.assistantId:null,messageId:event.messageId,finishedAt:now}
    write(storage,{...s,round:null,records:[record,...s.records]},{type:record.result,conversationId:r.conversationId,roundId:r.id})
    return record
  }catch(error){pendingSettlement={...event};fishError=String(error?.message||error);emit({type:'error',error:fishError});return null}
}
