import {isRestoreWriteGateActive,isRestoreCommittedAwaitingReload,leftoverRestoreJournal} from './restoreWriteGate.mjs'
import {cleanupMessageText} from './messageCleanup.mjs'
import {stripTagletCards} from './tagletCards.mjs'

// Local-only game. Never serialize its state into model history, tool metadata or recall.
export const FISH_KEY='ai-home.fishpond.v1'
export const FISH_EVENT='qijian:fishpond-updated'
export const PONDS=['浪漫','幻想','奇趣','未来']
const empty=()=>({version:1,round:null,records:[],pack:{}})
const validPack=p=>!!p&&typeof p==='object'&&!Array.isArray(p)&&Object.entries(p).every(([k,v])=>PONDS.includes(k)&&Array.isArray(v)&&v.length<=100&&v.every(w=>typeof w==='string'&&!!w.trim()&&w.length<=80))
const string=v=>typeof v==='string'&&!!v.trim()
const validRound=r=>r&&string(r.id)&&PONDS.includes(r.pond)&&string(r.target)&&r.target.length<=80&&string(r.conversationId)&&Array.isArray(r.players)&&r.players.length>=1&&r.players.length<=2&&r.players.every(string)&&new Set(r.players).size===r.players.length&&Number.isFinite(r.startedAt)
const validRecord=r=>validRound(r)&&['caught','escaped','cancelled'].includes(r.result)&&Number.isFinite(r.finishedAt)&&(r.result==='cancelled'||string(r.messageId))&&(r.result!=='caught'||r.players.includes(r.winner))
export function validFishState(s){return !!s&&s.version===1&&(s.round===null||validRound(s.round))&&Array.isArray(s.records)&&s.records.every(validRecord)&&(s.pack===undefined||validPack(s.pack))}
export function readFishState(storage=globalThis.localStorage){
  const raw=storage.getItem(FISH_KEY)
  if(raw===null)return empty()
  let s;try{s=JSON.parse(raw)}catch{throw Error('鱼塘存档损坏，原文保留，请从备份恢复')}
  if(!validFishState(s))throw Error('鱼塘存档格式异常，原文保留，请从备份恢复')
  return s
}
function checkWrite(storage){if(isRestoreWriteGateActive()||isRestoreCommittedAwaitingReload()||leftoverRestoreJournal(storage))throw Error('恢复尚未结束，鱼塘暂不能保存')}
function emit(detail){if(typeof window!=='undefined')window.dispatchEvent(new CustomEvent(FISH_EVENT,{detail}))}
function write(storage,state,event){checkWrite(storage);storage.setItem(FISH_KEY,JSON.stringify(state));fishError='';emit(event);return state}
const id=()=>globalThis.crypto?.randomUUID?.()||`${Date.now()}-${Math.random().toString(36).slice(2)}`
export function startFishRound({pond,target,conversationId,players},storage=globalThis.localStorage,now=Date.now()){
  const state=readFishState(storage);if(state.round)throw Error('先结束正在进行的一轮')
  const round={id:id(),pond,target:String(target??'').trim(),conversationId,players:[...players],startedAt:now}
  if(!validRound(round)||round.target.replace(/\s/g,'').length===0)throw Error('请选择鱼塘、玩家、秘密词和已有会话')
  return write(storage,{...state,round},{type:'start'})
}
export function importFishPack(raw,storage=globalThis.localStorage){
  const pack=typeof raw==='string'?JSON.parse(raw):raw
  if(!validPack(pack)||Object.keys(pack).length===0)throw Error('词包格式应为鱼塘名对应秘密词数组，最多每塘 100 个词')
  const state=readFishState(storage);return write(storage,{...state,pack:Object.fromEntries(Object.entries(pack).map(([k,words])=>[k,[...new Set(words.map(w=>w.trim()))]]))},{type:'pack'})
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
const failedRounds=new Set()
let fishError=''
export const fishSaveError=()=>fishError
export function recordFishMessage(event,storage=globalThis.localStorage,now=Date.now()){
  // The only callers are accepted user posts and successful committed natural replies.
  if(!event.roundId||failedRounds.has(event.roundId)||!event.messageId||!['user','assistant'].includes(event.role)||event.eligible===false)return null
  try{
    const s=readFishState(storage),r=s.round
    if(!r||r.id!==event.roundId||r.conversationId!==event.conversationId||now<r.startedAt||!r.players.includes(event.assistantId)||!(event.role==='user'?normalize(event.text).includes(normalize(r.target)):matchFishWord(event.text,r.target)))return null
    if(s.records.some(row=>row.messageId===event.messageId&&row.conversationId===r.conversationId))return null
    // No private chat quote copied into the shared book. Keep the actual message ID, timestamp and winner.
    const record={...r,result:event.role==='user'?'escaped':'caught',winner:event.role==='assistant'?event.assistantId:null,messageId:event.messageId,finishedAt:now}
    write(storage,{...s,round:null,records:[record,...s.records]},{type:record.result,conversationId:r.conversationId,roundId:r.id})
    return record
  }catch(error){failedRounds.add(event.roundId);fishError=String(error?.message||error);emit({type:'error',error:fishError});return null}
}
