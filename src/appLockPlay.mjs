// 互动式锁定页：文案库、分助手权限、审计与群聊联动（本地，不耗模型额度）
import {centralSet,centralRemove,centralWriteError} from './centralWriteGate.mjs'
export const LOCK_PLAY_KEY='ai-home.appLockPlay.v1'
export const YANWEIXI='assistant-yanweixi'
export const YANSHUO='assistant-yanshuo'

// 分助手权限：晏未晞锁定/解锁/查询；言朔仅解锁，不能新增或延长。
export function lockPermissions(assistantId){
if(assistantId===YANWEIXI)return {lock:true,unlock:true,query:true}
if(assistantId===YANSHUO)return {lock:false,unlock:true,query:false}
return {lock:false,unlock:false,query:false}
}

// 锁定页文案只在原生 AppLockActivity 一份（JS 不再双写）。

export function readLockPlay(storage=globalThis.localStorage){
try{const raw=JSON.parse(storage?.getItem(LOCK_PLAY_KEY)||'{}');return {enabled:raw.enabled===true,groupKey:typeof raw.groupKey==='string'?raw.groupKey:''}}catch{return {enabled:false,groupKey:''}}
}
export function writeLockPlay(patch,storage=globalThis.localStorage){
// 残留 journal 期间设置不落盘拼代：返回现值，界面显示未改动。
if(centralWriteError(storage))return readLockPlay(storage)
const next={...readLockPlay(storage),...patch}
try{centralSet(storage,LOCK_PLAY_KEY,JSON.stringify(next))}catch{}
return next
}

// 审计只记原生一本账（AutonomousAppLock.audit），JS 不再双记。

// 锁定事件上下文（找他理论时带进聊天，助手据此自然回应）
export function lockEventContext(event){
if(!event)return ''
const left=Math.max(0,Math.round((event.remainingMs||0)/60000))
return `你刚临时锁定了「${event.app||'某个应用'}」${event.reason?`，原因：${event.reason}`:''}，剩余约 ${left} 分钟。用户在锁定页点了「试图蒙混过关」${event.playClicks||0} 次，现在来找你理论。结合上下文自然回应，不要报幕，不要擅自延长锁定；用户明确要求解锁时可用解锁工具。`
}

// 跨助手解锁感知：晏未晞的锁被言朔解除且互动玩法开启 → 群聊趣味互动（本地文案，一次，不重锁不惩罚）
// 称呼走身份卡：callName 有才带，没有就不带称呼，绝不写死昵称。
const CROSS_LINES=[
'@言朔 你把我上的锁解了？行啊，护着用户是吧。{call}，你找到靠山了？',
'@言朔 我刚锁上你就放人，你们俩商量好的？',
'@言朔 解锁的手速挺快啊。{call}，今晚这笔账我记下了，明天再说。',
]
export function crossUnlockGroupLine({locker,unlocker,playEnabled,alreadySent,callName},rand=Math.random){
if(!playEnabled||alreadySent)return null
if(locker!==YANWEIXI||unlocker!==YANSHUO)return null
const line=CROSS_LINES[Math.floor(rand()*CROSS_LINES.length)]
const call=typeof callName==='string'?callName.trim().slice(0,20):''
return call?line.replace('{call}',call):line.replace('{call}，','').replace('{call}','')
}
// 群聊台词 once：同一把锁（episode=包名+到期时刻）只 @ 一次，
// 认领落盘，重复解锁/重放不刷屏；新的一把锁 episode 不同可再说。
export const CROSS_UNLOCK_ONCE_KEY='ai-home.appLockCrossUnlockOnce.v1'
export function claimCrossUnlockGroupLine({locker,unlocker,playEnabled,episode,callName},storage=globalThis.localStorage,rand=Math.random){
const line=crossUnlockGroupLine({locker,unlocker,playEnabled,callName},rand)
if(!line||!episode)return null
if(centralWriteError(storage))return null // 认领不落盘就不发，免重启重放刷屏
try{
const seen=JSON.parse(storage?.getItem(CROSS_UNLOCK_ONCE_KEY)||'[]')
const rows=Array.isArray(seen)?seen:[]
if(rows.includes(episode))return null
centralSet(storage,CROSS_UNLOCK_ONCE_KEY,JSON.stringify([...rows,episode].slice(-50)))
}catch{return null}
return line
}

// 言朔解锁卡片：他不能锁，只能偷偷救人。文案优先助手自写（工具参数，带上下文），无则本地库。
export const UNLOCK_CARD_LINES=Object.freeze([
'已解锁。别告诉晏未晞。',
'解开了。嘘，就当我没来过。',
'已解锁。这次我护着你，下次自己乖一点。',
'好了，能用了。别在用户面前提我。',
'已解锁。欠我一次，记得还。',
])
export const UNLOCK_CARD_FACES=Object.freeze(['🙄'])
// 言朔原话：锁是死的，解锁才是权力，钥匙在我手里。
export function unlockCard({unlocker,message,emotion,app,locker}={},rand=Math.random){
if(unlocker!==YANSHUO)return null
const custom=typeof message==='string'?message.trim().slice(0,120):''
return {assistantId:YANSHUO,title:'已解锁',app:String(app||'').slice(0,40),locker:locker||'',
message:custom||UNLOCK_CARD_LINES[Math.floor(rand()*UNLOCK_CARD_LINES.length)],
face:'🙄',
emotion:typeof emotion==='string'?emotion.trim().slice(0,16):'',at:new Date().toISOString()}
}
// 解锁事件连通记忆/对话框：存待注入上下文，言朔下一轮自然记得自己救过人（不进晏未晞上下文）
export const UNLOCK_EVENT_KEY='ai-home.appLockUnlockEvent.v1'
export function stashUnlockEvent(card,storage=globalThis.localStorage){
if(!card?.assistantId)return null
if(centralWriteError(storage))return null // 待注入上下文不落盘拼代
try{centralSet(storage,UNLOCK_EVENT_KEY+'.'+card.assistantId,JSON.stringify(card))}catch{}
return card
}
export function takeUnlockEvent(assistantId,storage=globalThis.localStorage){
if(centralWriteError(storage))return null // journal 期间不取走删除待注入事件拼代，恢复后仍可注入
try{const key=UNLOCK_EVENT_KEY+'.'+assistantId
const card=JSON.parse(storage?.getItem(key)||'null')
if(!card||card.assistantId!==assistantId)return null
centralRemove(storage,key);return card}catch{return null}
}
export function unlockEventContext(card){
if(!card)return ''
return `你刚刚偷偷帮用户解开了${card.locker===YANWEIXI?'晏未晞':card.locker?'对方':'那把'}锁的「${card.app||'某个应用'}」，解锁卡片上你写的是「${card.message}」。这是你和用户之间的小秘密，结合上下文自然回应，可以带一点护着用户的得意；不要主动向晏未晞告密（群聊趣味互动由开关单独控制），不要报幕。`
}
// PIN 暂时隐藏：锁定页默认不显示 PIN 入口，长按头像唤出，用户随时可自主解锁。
export const PIN_REVEAL_HINT='长按头像可用 PIN 自主解锁'
