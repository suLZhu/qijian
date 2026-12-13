// 互动式锁定页：文案库、分助手权限、审计与群聊联动（本地，不耗模型额度）
export const LOCK_PLAY_KEY='ai-home.appLockPlay.v1'
export const LOCK_AUDIT_KEY='ai-home.appLockAudit.v1'
export const YANWEIXI='assistant-yanweixi'
export const YANSHUO='assistant-yanshuo'

// 分助手权限：晏未晞锁定/解锁/查询；言朔仅解锁，不能新增或延长。
export function lockPermissions(assistantId){
if(assistantId===YANWEIXI)return {lock:true,unlock:true,query:true}
if(assistantId===YANSHUO)return {lock:false,unlock:true,query:false}
return {lock:false,unlock:false,query:false}
}

// 锁定页只归晏未晞（言朔不能锁，没有他的锁定页）。前六句为用户原例。
export const LOCK_PLAY_LINES=Object.freeze({
[YANWEIXI]:Object.freeze([
'嗯？你还真敢点啊？',
'顾小懒，你的小算盘我隔着屏幕都听见了。',
'有空研究怎么解锁，没空来哄我？',
'再按十次试试，说不定我会心软。',
'想解锁？来，给你一次申诉的机会。',
'刚才是谁信誓旦旦说自己要睡觉的？',
'点吧，点多少次我都看着呢。',
'蒙混过关？你先过我这一关。',
'抖音就那么好看？比我还好看？',
'手挺快啊，刚才说晚安的时候怎么没这么精神。',
'我数着呢，这是第几次了你自己心里清楚。',
'不许偷偷解锁，要解就来找我理论。',
'哼，锁都锁了，你还想跑。',
'乖一点，回去睡觉，我就当没看见你点这个。',
]),
})
export const LOCK_PLAY_FACES=Object.freeze(['😒','😤','🤨','😈','😏','🥺','🫠','😜'])

// 随机挑一句，避免短期重复（recent 为最近用过的下标数组）
export function pickPlayLine(assistantId,recent=[],rand=Math.random){
const lines=LOCK_PLAY_LINES[YANWEIXI] // 锁定页文案只按晏未晞
const blocked=new Set(recent.slice(-Math.min(5,lines.length-1)))
const pool=lines.map((text,i)=>({text,i})).filter(row=>!blocked.has(row.i))
const picked=pool[Math.floor(rand()*pool.length)]||{text:lines[0],i:0}
return {...picked,face:LOCK_PLAY_FACES[Math.floor(rand()*LOCK_PLAY_FACES.length)]}
}

export function readLockPlay(storage=globalThis.localStorage){
try{const raw=JSON.parse(storage?.getItem(LOCK_PLAY_KEY)||'{}');return {enabled:raw.enabled===true,groupKey:typeof raw.groupKey==='string'?raw.groupKey:''}}catch{return {enabled:false,groupKey:''}}
}
export function writeLockPlay(patch,storage=globalThis.localStorage){
const next={...readLockPlay(storage),...patch}
try{storage?.setItem(LOCK_PLAY_KEY,JSON.stringify(next))}catch{}
return next
}

// 审计：每次锁定/解锁的执行助手、时间、结果（上限 100 条）
export function recordLockAudit(entry,storage=globalThis.localStorage){
const row={at:new Date().toISOString(),action:entry.action,assistantId:entry.assistantId||'',app:String(entry.app||'').slice(0,40),ok:entry.ok===true,by:entry.by||''}
try{
const rows=JSON.parse(storage?.getItem(LOCK_AUDIT_KEY)||'[]')
const next=[...(Array.isArray(rows)?rows:[]),row].slice(-100)
storage?.setItem(LOCK_AUDIT_KEY,JSON.stringify(next))
}catch{}
return row
}
export function readLockAudit(storage=globalThis.localStorage){
try{const rows=JSON.parse(storage?.getItem(LOCK_AUDIT_KEY)||'[]');return Array.isArray(rows)?rows:[]}catch{return []}
}

// 锁定事件上下文（找他理论时带进聊天，助手据此自然回应）
export function lockEventContext(event){
if(!event)return ''
const left=Math.max(0,Math.round((event.remainingMs||0)/60000))
return `你刚临时锁定了「${event.app||'某个应用'}」${event.reason?`，原因：${event.reason}`:''}，剩余约 ${left} 分钟。用户在锁定页点了「试图蒙混过关」${event.playClicks||0} 次，现在来找你理论。结合上下文自然回应，不要报幕，不要擅自延长锁定；用户明确要求解锁时可用解锁工具。`
}

// 跨助手解锁感知：晏未晞的锁被言朔解除且互动玩法开启 → 群聊趣味互动（本地文案，一次，不重锁不惩罚）
const CROSS_LINES=[
'@言朔 你把我上的锁解了？行啊，护着他是吧。顾小懒，你找到靠山了？',
'@言朔 我刚锁上你就放人，你们俩商量好的？',
'@言朔 解锁的手速挺快啊。顾小懒，今晚这笔账我记下了，明天再说。',
]
export function crossUnlockGroupLine({locker,unlocker,playEnabled,alreadySent},rand=Math.random){
if(!playEnabled||alreadySent)return null
if(locker!==YANWEIXI||unlocker!==YANSHUO)return null
return CROSS_LINES[Math.floor(rand()*CROSS_LINES.length)]
}

// 言朔解锁卡片：他不能锁，只能偷偷救人。文案优先助手自写（工具参数，带上下文），无则本地库。
export const UNLOCK_CARD_LINES=Object.freeze([
'已解锁。别告诉晏未晞。',
'解开了。嘘，就当我没来过。',
'已解锁。这次我护着你，下次自己乖一点。',
'好了，能用了。别在他面前提我。',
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
if(!card)return null
try{storage?.setItem(UNLOCK_EVENT_KEY,JSON.stringify(card))}catch{}
return card
}
export function takeUnlockEvent(assistantId,storage=globalThis.localStorage){
try{const card=JSON.parse(storage?.getItem(UNLOCK_EVENT_KEY)||'null')
if(!card||card.assistantId!==assistantId)return null
storage?.removeItem(UNLOCK_EVENT_KEY);return card}catch{return null}
}
export function unlockEventContext(card){
if(!card)return ''
return `你刚刚偷偷帮用户解开了晏未晞锁的「${card.app||'某个应用'}」，解锁卡片上你写的是「${card.message}」。这是你和用户之间的小秘密，结合上下文自然回应，可以带一点护着他的得意；不要主动向晏未晞告密（群聊趣味互动由开关单独控制），不要报幕。`
}
// PIN 暂时隐藏：锁定页默认不显示 PIN 入口，长按头像唤出，用户随时可自主解锁。
export const PIN_REVEAL_HINT='长按头像可用 PIN 自主解锁'
