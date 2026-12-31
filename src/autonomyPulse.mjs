import { validateBackgroundOutput, validateBackgroundText } from './backgroundOutput.mjs'
import { parseStoredJson, preserveCorruptRaw, preserveCorruptRawOk } from './corruptBackup.mjs'
import { wakeDeferredAlarms, postponeRandomWake, randomWakeCard } from './autonomyLife.mjs'
import {centralSet,centralWriteError} from './centralWriteGate.mjs'
// Local affect and scheduling state. No network and no memory writes in this module.
// A persisted claim gates a model decision; only the host can perform a whitelisted action.
export const PULSE_EVENT = 'qijian:autonomy-pulse-changed'
export const PULSE_STORAGE_PREFIX = 'qijian.autonomyPulse.v1.'
export const PULSE_DRIVES = Object.freeze(['missing','sharing','curiosity','moodSwing'])
const ACTION_TYPES = ['status','game','message','call']
const TRACE_KINDS = ['quiet','scored','decision','action','silent','failed','relief']
const MIN = 60_000, HOUR = 60*MIN, DAY = 24*HOUR
export const PULSE_LEASE_MS = 40*MIN // 与工作流认领 45 分钟、原生前台服务同量级对齐，长活动不被系统性 abort
const LEASE = PULSE_LEASE_MS
export const PULSE_CALL_COOLDOWN_MS = DAY
const CALL_DUE_GRACE = 3*MIN
const HIDDEN = Symbol('pulse-page-hidden')
const zeroDrives = () => Object.fromEntries(PULSE_DRIVES.map(d => [d,0]))
const zeroCounts = () => Object.fromEntries(ACTION_TYPES.map(d => [d,0]))
const clamp = (x,max) => Math.max(0,Math.min(max,Number.isFinite(x)?x:0))
const stamp = x => Number.isFinite(x)&&x>0?Math.trunc(x):0
const hhmm = x => typeof x==='string'&&/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(x)
const keyOf = id => typeof id==='string'&&id.trim()&&id.length<=180 ? PULSE_STORAGE_PREFIX+encodeURIComponent(id) : ''
export function pulseOwnerFromStorageKey(key){
  if(typeof key!=='string'||!key.startsWith(PULSE_STORAGE_PREFIX))return ''
  try {
    const owner=decodeURIComponent(key.slice(PULSE_STORAGE_PREFIX.length))
    return keyOf(owner)===key?owner:''
  } catch { return '' }
}
const fallbackStorage = () => { try { return globalThis.localStorage } catch { return undefined } }

function initial(){
  return {enabled:false,allowMessages:false,allowCalls:false,callCooldownUntil:0,quietStart:'23:00',quietEnd:'08:00',quietConfigured:false,
    drives:zeroDrives(),legacyNextAt:0,lastInteractionAt:0,
    day:'',counts:zeroCounts(),dailyMessageCap:30,trace:[],scoredAt:0,emotionAt:0,dreamAt:0,lockAt:0,hourBand:'',unresolvedCount:0,
    relievedIds:[],sequence:0,runId:'',leaseUntil:0}
}

function normalized(raw){
  const p=initial(),a=raw&&typeof raw==='object'?raw:{}
  // 双开关合并成一个总开关（存量迁移）：旧 enabled+allowMessages 都开才算开，
  // 不因合并突然放行主动消息；allowMessages 只作同值镜像兼容旧读侧。
  p.enabled=a.enabled===true&&a.allowMessages!==false
  p.allowMessages=p.enabled
  p.allowCalls=a.allowCalls===true
  // 安静时段默认夜里开（23:00–08:00）：没设过的存量也生效；
  // 明确设过/关过的（quietConfigured=true，起止相同=关）原样保留，
  // 不强开。旧版未配置的真实时段（老用户手设）同样保留。
  p.quietConfigured=a.quietConfigured===true
  if(hhmm(a.quietStart)&&hhmm(a.quietEnd)&&(p.quietConfigured||a.quietStart!==a.quietEnd)){
    p.quietStart=a.quietStart;p.quietEnd=a.quietEnd
  }
  for(const d of PULSE_DRIVES) p.drives[d]=clamp(a.drives?.[d],100)
  for(const t of ACTION_TYPES) p.counts[t]=Math.floor(clamp(a.counts?.[t],Number.MAX_SAFE_INTEGER))
  for(const field of ['callCooldownUntil','lastInteractionAt','scoredAt','emotionAt','dreamAt','lockAt','leaseUntil','sequence'])p[field]=stamp(a[field])
  p.legacyNextAt=stamp(a.legacyNextAt||a.nextAt)
  p.unresolvedCount=Math.floor(clamp(a.unresolvedCount,3))
  p.dailyMessageCap=Number.isFinite(a.dailyMessageCap)?Math.floor(clamp(a.dailyMessageCap,200)):30
  p.hourBand=['dawn','day','dusk','night'].includes(a.hourBand)?a.hourBand:''
  p.runId=typeof a.runId==='string'?a.runId.slice(0,80):''
  p.day=typeof a.day==='string'&&/^\d{4}-\d\d-\d\d$/.test(a.day)?a.day:''
  p.relievedIds=Array.isArray(a.relievedIds)?a.relievedIds.filter(x=>typeof x==='string'&&x.length<=180).slice(-20):[]
  p.trace=Array.isArray(a.trace)?a.trace.slice(0,10).flatMap(x=>{
    if(!x||!stamp(x.at)||!TRACE_KINDS.includes(x.kind))return []
    return [{at:stamp(x.at),kind:x.kind,...(PULSE_DRIVES.includes(x.dominant)?{dominant:x.dominant}:{}),
      ...(Number.isFinite(x.delta)?{delta:Math.max(-100,Math.min(100,Math.round(x.delta)))}:{}),
      ...(ACTION_TYPES.includes(x.action)?{action:x.action}:{})}]
  }):[]
  return p
}

export function readPulse(assistantId,storage=fallbackStorage()){
  const key=keyOf(assistantId)
  if(!key)return initial()
  let raw=null
  try{raw=storage?.getItem(key)}catch{raw=null}
  const parsed=parseStoredJson(raw,v=>v&&typeof v==='object'&&!Array.isArray(v))
  if(parsed.status==='corrupt'){preserveCorruptRaw(storage,key,raw);return {...initial(),corrupt:true}}
  return normalized(parsed.value)
}
// A backup is a record of feelings and preferences, never a runnable job.
export function pulseStateForRestore(raw){
  const value=JSON.parse(raw)
  if(!value||typeof value!=='object'||Array.isArray(value)||
    typeof value.enabled!=='boolean'||typeof value.allowMessages!=='boolean'||
    !PULSE_DRIVES.every(d=>Number.isFinite(value.drives?.[d])&&value.drives[d]>=0&&value.drives[d]<=100))
    throw Error('自主生活脉冲备份格式无效')
  return {...normalized(value),runId:'',leaseUntil:0,scoredAt:0,legacyNextAt:0}
}
export function notifyPulseChanged(assistantId){
  try{globalThis.window?.dispatchEvent(new CustomEvent(PULSE_EVENT,{detail:{assistantId}}))}catch{}
}
function save(assistantId,state,storage){
  const key=keyOf(assistantId)
  if(!key||!storage)return false
  // journal 禁写（P1-4）：恢复进行中/上次恢复未完成
  // 时不落盘，不把恢复前状态写回拼代。
  if(centralWriteError(storage))return false
  try{
    const raw=storage.getItem(key)
    // 裸写守卫（P1-2）：原文损坏且保留失败时拒绝覆盖，不抹原文。
    if(parseStoredJson(raw,v=>v&&typeof v==='object'&&!Array.isArray(v)).status==='corrupt'&&
      !preserveCorruptRawOk(storage,key,raw))return false
    const {corrupt,...rest}=state||{}
    centralSet(storage,key,JSON.stringify(rest));notifyPulseChanged(assistantId);return true
  }catch{return false}
}
const push=(p,row)=>({...p,trace:[row,...p.trace].slice(0,10)})

// 同一份用户开关约束随机来电和显式工作流来电，不另存第二份。
export function incomingCallAllowed(assistantId, storage=fallbackStorage()) {
  const state=readPulse(assistantId,storage)
  return state.enabled && state.allowCalls
}
export function configurePulse(assistantId,patch={},storage=fallbackStorage()){
  const old=readPulse(assistantId,storage)
  const next={...old}
  // 一个总开关：enabled/allowMessages 任一写法都落到同一开关。
  if(typeof patch.enabled==='boolean'){next.enabled=patch.enabled;next.allowMessages=patch.enabled}
  else if(typeof patch.allowMessages==='boolean'){next.enabled=patch.allowMessages;next.allowMessages=patch.allowMessages}
  if(typeof patch.allowCalls==='boolean')next.allowCalls=patch.allowCalls
  if(Number.isFinite(patch.dailyMessageCap))next.dailyMessageCap=Math.floor(clamp(patch.dailyMessageCap,200))
  for(const key of ['quietStart','quietEnd'])if(hhmm(patch[key])){next[key]=patch[key];next.quietConfigured=true}
  if(['enabled','allowMessages','allowCalls','quietStart','quietEnd','quietConfigured','dailyMessageCap'].every(k=>old[k]===next[k]))return old
  // Invalidation is durable even when toggles are changed from another page.
  next.runId='';next.leaseUntil=0
  if(old.enabled!==next.enabled||old.quietStart!==next.quietStart||old.quietEnd!==next.quietEnd){
    next.scoredAt=0
  }
  return save(assistantId,next,storage)?next:old
}

export function relievePulse(assistantId,{id,now=Date.now(),random=Math.random}={},storage=fallbackStorage()){
  const old=readPulse(assistantId,storage)
  if(typeof id!=='string'||!id||id.length>180||old.relievedIds.includes(id)||!stamp(now)||now<old.lastInteractionAt)return old
  // A completed chat turn cancels any pending autonomous output. A disabled assistant
  // remembers only the latest interaction timestamp, not an inactive pulse timeline.
  // 聊完一轮把下一次随机唤醒推迟到至少 now+35~110 分钟随机处，不刚聊完就又来。
  let next={...old,lastInteractionAt:now,runId:'',leaseUntil:0,
    relievedIds:[...old.relievedIds,id].slice(-20)}
  if(old.enabled){
    const missing=Math.max(0,old.drives.missing-50),sharing=Math.max(0,old.drives.sharing-45)
    next=push({...next,drives:{...old.drives,missing,sharing},scoredAt:now},{at:now,kind:'relief',dominant:'missing',delta:missing-old.drives.missing})
  }
  const saved=save(assistantId,next,storage)
  // 聊天结束唤醒退避（P2）：因忙/无会话被暂缓的闹钟/工作流在
  // 这轮聊完后立刻到期，不干等退避或调度上限。
  try{wakeDeferredAlarms(assistantId,now,storage);if(old.enabled)postponeRandomWake(assistantId,now,storage,random)}catch{}
  return saved?next:old
}

const clockFormatters=new Map()
function localClock(now,timeZone){
  let p
  const options={year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}
  try{
    let f=clockFormatters.get(timeZone||'')
    if(!f){f=new Intl.DateTimeFormat('en-CA',{...options,...(timeZone?{timeZone}:{})});clockFormatters.set(timeZone||'',f)}
    p=f.formatToParts(now)
  }catch{p=new Intl.DateTimeFormat('en-CA',options).formatToParts(now)}
  const f=Object.fromEntries(p.map(x=>[x.type,x.value]))
  return {day:f.year+'-'+f.month+'-'+f.day,hour:+f.hour,minute:+f.minute}
}
function hhmmToMinutes(x){return Number(x.slice(0,2))*60+Number(x.slice(3))}
function quietAt(p,c){
  const a=hhmmToMinutes(p.quietStart),b=hhmmToMinutes(p.quietEnd),m=c.hour*60+c.minute
  return a===b?false:a<b?m>=a&&m<b:m>=a||m<b
}
// quiet 时段结束时刻（不在 quiet 内返回 0）；随机醒补跑排程用。
export function pulseQuietUntil(state,now=Date.now(),timeZone){
  const clock=localClock(now,timeZone)
  if(!quietAt(state,clock))return 0
  const end=hhmmToMinutes(state.quietEnd),cur=clock.hour*60+clock.minute
  const diff=end>cur?end-cur:end-cur+24*60
  return now-now%MIN+diff*MIN
}
// 随机聊天硬门：距最后一条用户消息不足 30 分钟不发 message（刚聊过不打扰）。
export const PULSE_MESSAGE_MIN_GAP_MS=30*MIN
export function pulseMessageTooSoon(lastUserAt,now=Date.now()){
  return Number.isFinite(lastUserAt)&&lastUserAt>0&&now-lastUserAt<PULSE_MESSAGE_MIN_GAP_MS
}
export function pulseActivityCounts(state,timeZone,now=Date.now()){
  return state.day===localClock(now,timeZone).day?{...state.counts}:zeroCounts()
}
// 自主生活真闸：总开关关 = 工作流/追问/查岗全停（顾惟 2026-12-22）；
// 安静时段只管随机醒（2026-12-26 拆开：查岗本来就是夜里的事，
// 晚安/工作流/追问夜里照常），每日上限同样只停随机消息。
// allowed 只认总开关；quiet/capReached 单独给随机醒那条线看
// （randomAllowed）。force（到期唤醒）只绕排程，不绕总开关，
// 也不把随机醒带进安静时段。上限 0 就是 0。
export function autonomyGateState(state,{now=Date.now(),timeZone}={}){
  const p=state||initial()
  const clock=localClock(now,timeZone)
  const usedToday=p.day===clock.day?(p.counts?.message||0):0
  const cap=Number.isFinite(p.dailyMessageCap)?p.dailyMessageCap:30
  const messagesAllowed=p.enabled===true // 双开关已合并：总开关即允许主动消息
  const capReached=usedToday>=cap
  const capRetryAt=capReached?now+((24*60-(clock.hour*60+clock.minute))*MIN):0
  const quiet=quietAt(p,clock)
  const quietRetryAt=quiet?pulseQuietUntil(p,now,timeZone):0
  const capFields={capReached,capRetryAt,quiet,quietRetryAt,
    randomAllowed:p.enabled===true&&!quiet&&!capReached}
  if(!p.enabled)return {allowed:false,reason:'disabled',retryAt:0,usedToday,cap,messagesAllowed,...capFields,randomAllowed:false,
    message:'自主生活总开关已关：工作流、追问、查岗全部暂停'}
  const notes=[]
  if(quiet)notes.push('安静时段（'+p.quietStart+'–'+p.quietEnd+'）：随机醒暂停，查岗、晚安、工作流、追问照常')
  if(capReached)notes.push('今日主动消息已达上限（'+usedToday+'/'+cap+'）：随机消息暂停到明天，工作流、追问、查岗照常')
  return {allowed:true,reason:'',retryAt:0,usedToday,cap,messagesAllowed,...capFields,
    message:notes.join('；')}
}
// 安静时段结束补跑错开：按助手+日期确定性抖动 0–24 分钟，两人
// 不在同一分钟一起醒；只推迟排程，闸本身仍在结束时刻打开。
// autonomyGateState 是纯函数被反复调用，不能在里面随机。
export function quietRetryStaggerMs(assistantId,retryAt){
  if(!retryAt)return 0
  const seed=String(assistantId||'')+'|'+new Date(retryAt).toISOString().slice(0,10)
  let h=0;for(let i=0;i<seed.length;i++)h=(h*31+seed.charCodeAt(i))>>>0
  return (h%25)*MIN
}
export function autonomyGate(assistantId,{now=Date.now(),timeZone,storage=fallbackStorage()}={}){
  const gate=autonomyGateState(readPulse(assistantId,storage),{now,timeZone})
  if(gate.quiet&&gate.quietRetryAt)
    return {...gate,quietRetryAt:gate.quietRetryAt+quietRetryStaggerMs(assistantId,gate.quietRetryAt)}
  return gate
}
// 随机动作投递时的上限口径（咪咪 2026-12-26 差一）：runtime 在
// apply 前已把本条 message 预占进每日账，预占后 usedToday 恰等于
// cap 是合法的最后一条，不能再按 capReached（>=）拦——那样上限 2
// 只发得出 1、上限 1 一条发不出。message 只在真超发（>cap，或
// cap=0）时拦；status/game/call 没预占 message 账，仍按 capReached
// 拦（call 轻提示会另记 message，不能借道超发）。群聊发送那道闸
// 在生成中途、没有预占，继续用 capReached，别跟这里一刀切。
export function pulseDeliveryCapBlocked(gate,actionType){
  if(actionType==='message')return gate.cap<=0||gate.usedToday>gate.cap
  return gate.capReached
}
// 投递复查闸（P2）：长回合生成完投递前复查 allowed（只认总开关，
// 安静时段/上限只管随机消息不在这里拦），「允许主动发消息」关了同样不投递——
// 此前 deliver 只查 allowed，messagesAllowed 关着照样投递记账，
// 且投递失败记 failure streak、关几次闸可暂停迁移任务。返回
// gate 全字段 + ok/reason，调用方 ok=false 时撤回残留且不要按
// 模型失败记 streak（这是闸门暂缓，不是产出失败）。
export function autonomyDeliveryGate(assistantId,{now=Date.now(),timeZone,storage=fallbackStorage(),manual=false}={}){
  const gate=autonomyGate(assistantId,{now,timeZone,storage})
  if(manual)return {...gate,ok:true,deliveryReason:''}
  if(!gate.allowed)return {...gate,ok:false,deliveryReason:gate.reason}
  if(!gate.messagesAllowed)return {...gate,ok:false,deliveryReason:'messages-not-allowed',
    message:'自主生活总开关已关：本次投递暂缓，不记失败'}
  return {...gate,ok:true,deliveryReason:''}
}
// 工作流/追问/查岗真投递后记进同一每日账（脉冲消息由 runtime 预留计数，
// 不走这里防双记）。失败返回 null，调用方明示不静默。
export function pulseNextWakeAt(id,{now=Date.now(),timeZone,storage=fallbackStorage()}={}){
  const p=readPulse(id,storage), gate=autonomyGateState(p,{now,timeZone})
  const card=randomWakeCard(id,storage)
  const nextAt=card&&!card.paused?card.nextWakeAt||0:0
  if(!p.enabled || card?.paused)return 0
  if(card?.claimExpiresAt)return card.claimExpiresAt
  if(!nextAt)return 0
  // 每日上限撞顶只停随机消息：随机醒排到明天（上限 0 就是永不随机醒），
  // 工作流/追问/查岗不受影响。
  if(gate.capReached)return gate.cap===0?0:Math.max(nextAt,gate.capRetryAt||0)
  let end=gate.quietRetryAt
  if(!gate.quiet&&p.quietStart!==p.quietEnd){
    const clock=localClock(now,timeZone), cur=clock.hour*60+clock.minute
    const sinceEnd=(cur-hhmmToMinutes(p.quietEnd)+1440)%1440
    const lastEnd=now-now%MIN-sinceEnd*MIN
    if(nextAt<lastEnd&&sinceEnd<25)end=lastEnd
  }
  const retryAt=end?end+quietRetryStaggerMs(id,end):0
  return Math.max(nextAt,retryAt,p.runId?p.leaseUntil:0)
}
export function recordAutonomyMessage(assistantId,{now=Date.now(),timeZone,storage=fallbackStorage()}={}){
  const p=dayState(readPulse(assistantId,storage),now,timeZone)
  const next={...p,counts:{...p.counts,message:(p.counts.message||0)+1}}
  return save(assistantId,next,storage)?next.counts.message:null
}
const recent=(at,now,span)=>at>0&&at<=now&&now-at<=span
function eventAt(at,now){const instant=stamp(at);return instant<=now?instant:0}

// Pulse inputs are scalars from local context; no snippets or user text are retained.
export function scorePulse(previous,environment={},now=Date.now()){
  const last=Math.max(previous.lastInteractionAt,eventAt(environment.lastInteractionAt,now))
  const since=last?Math.max(0,now-last)/HOUR:0
  const hours=previous.scoredAt?clamp((now-previous.scoredAt)/HOUR,4):0
  const clock=localClock(now,environment.timeZone)
  const band=clock.hour<6||clock.hour>=22?'night':clock.hour<10?'dawn':clock.hour<18?'day':'dusk'
  const e=environment.emotion||{}, intensity=clamp(e.intensity,5)
  const emotionAt=eventAt(e.updatedAt,now)
  const newEmotion=emotionAt>previous.emotionAt&&recent(emotionAt,now,DAY)
  const primary=typeof e.primary==='string'?e.primary:''
  const activating=['joy_affection','playful_teasing','touched_grateful','sad_vulnerable','angry_hurt','雀跃','戏谑','委屈','嗔怒','撩拨','偏爱','妒意']
  const intimate=['intimate_aroused','clingy_longing','悸动','渴慕','沉溺','思念']
  const unfinished=Math.floor(clamp(environment.unresolvedCount,3))
  const dreamAt=eventAt(environment.dreamAt,now)
  const lockAt=eventAt(environment.lockAt,now)
  const newDream=dreamAt>previous.dreamAt&&recent(dreamAt,now,2*DAY)
  const newLock=lockAt>previous.lockAt&&recent(lockAt,now,DAY)
  const privateWarmth=recent(emotionAt,now,DAY)&&intimate.includes(primary)?2:0
  const inChat=since<0.5
  const deltas={
    missing:!last||inChat?0:hours*(Math.min(13,4+since*0.85)+privateWarmth+(unfinished?1.5:0)),
    sharing:(newEmotion&&activating.includes(primary)?intensity*8:0)+hours*(inChat?0:1),
    curiosity:(unfinished>previous.unresolvedCount?7*(unfinished-previous.unresolvedCount):0)+(newDream?13:0)+(newLock?8:0)+hours*unfinished*2.1,
    moodSwing:(previous.hourBand&&previous.hourBand!==band?9:0)+(newEmotion?intensity*3:0)+hours*(band==='dusk'||band==='dawn'?3.3:1.8),
  }
  const drives=Object.fromEntries(PULSE_DRIVES.map(d=>[d,Math.min(100,Math.round((previous.drives[d]+deltas[d])*10)/10)]))
  // Only commit each source activation once; old or invalid snapshots have no effect.
  return {...previous,drives,lastInteractionAt:last,scoredAt:now,hourBand:band,
    emotionAt:Math.max(emotionAt,previous.emotionAt),dreamAt:Math.max(dreamAt,previous.dreamAt),lockAt:Math.max(lockAt,previous.lockAt),
    unresolvedCount:unfinished}
}

function cleaned(value,max){
  if(typeof value!=='string')return ''
  const text=value.replace(/[\p{Cc}\p{Cf}]/gu,' ').replace(/\s+/g,' ').trim()
  return Array.from(text).slice(0,max).join('')
}
function decisionArray(raw, options){
  if(typeof raw==='string' || (raw && typeof raw==='object' && !Array.isArray(raw.actions))){
    // 回合正文由模型与请求预算控制，不在投递阶段人为截断。
    // 统一后台校验：空/拒绝/截断/思考泄漏/工具残片一律坏产出（invalid），
    // 绝不当静默消费 checkpoint；闭合残片剥掉后正常解析。
    const checked=validateBackgroundOutput(raw,{finishReason:options?.finishReason,requiredKeys:['actions']})
    if(!checked.ok)return null
    raw=checked.value
  }
  return raw&&Array.isArray(raw.actions)?raw.actions:null
}
// 产出分类：明确静默（actions:[]）/有真动作/坏产出（解析不出或
// 动作全无效）。checkpoint 闹钟只在前两类 ack，坏产出退避重试。
export function classifyPulseDecision(raw,eligible=ACTION_TYPES,options){
  const requested=decisionArray(raw,options)
  if(requested===null)return {kind:'invalid',actions:[]}
  if(requested.length===0)return {kind:'silent',actions:[]}
  const actions=parsePulseDecision({actions:requested},eligible)
  return actions.length?{kind:'actions',actions}:{kind:'invalid',actions:[]}
}
export function parsePulseDecision(raw,eligible=ACTION_TYPES){
  const output=[],seen=new Set()
  for(const a of (decisionArray(raw)||[]).slice(0,ACTION_TYPES.length)){
    if(!a||!eligible.includes(a.type)||seen.has(a.type))continue
    if(a.type==='status'){
      const labelChecked=validateBackgroundText(a.label),thoughtChecked=validateBackgroundText(a.thought)
      const label=labelChecked.ok?cleaned(labelChecked.text,24):'',thought=thoughtChecked.ok?cleaned(thoughtChecked.text,100):''
      if(!label||!thought)continue
      output.push({type:'status',label,thought})
    }else if(a.type==='game'||a.type==='message'){
      const checked=validateBackgroundText(a.text)
      const text=checked.ok?(a.type==='game'?cleaned(checked.text,45):checked.text.trim()):''
      if(!text)continue
      output.push({type:a.type,text})
    }else if(a.type==='call'){
      // The decision cannot set a destination, timeout, text or other carrier options.
      output.push({type:'call'})
    }else continue
    seen.add(a.type)
  }
  // Do not both nudge and ring for a single wake.
  return seen.has('call')?output.filter(action=>action.type!=='message'):output
}

function eligibleActions(p,dominant,now,freshCall=true){
  // Numbers are descriptive, not requirements for ordinary life/chat.
  const types=['status','game']
  if(p.enabled&&p.counts.message<(p.dailyMessageCap??30))types.push('message')
  // Ringing remains separately authorized and interruptive; do not broaden it
  // as a side effect of making ordinary messages easier to send.
  if(freshCall&&p.allowCalls&&p.counts.message<(p.dailyMessageCap??30)&&dominant==='missing'&&p.drives.missing>=95&&
    now>=p.callCooldownUntil&&p.counts.call<1)types.push('call')
  return types
}

function dayState(state,now,zone){
  const {day}=localClock(now,zone)
  return state.day!==day?{...state,day,counts:zeroCounts()}:state
}

export function createPulseRuntime({storage=fallbackStorage(),now=Date.now,random=Math.random,decide,apply,settled}={}){
  const active=new Map()
  let stopped=false
  const listen=e=>{
    for(const [id,c] of active){
      const matches=e.type===PULSE_EVENT?e.detail?.assistantId===id:!e.key||e.key===keyOf(id)
      if(matches&&readPulse(id,storage).runId!==c.claim)c.controller.abort()
    }
  }
  const visibility=()=>{if(globalThis.document?.hidden)for(const run of active.values())if(!run.background)run.controller.abort(HIDDEN)}
  globalThis.document?.addEventListener('visibilitychange',visibility)
  globalThis.window?.addEventListener(PULSE_EVENT,listen)
  globalThis.window?.addEventListener('storage',listen)
  function prepare(id,environment,force=false,background=false,pulseDueOpt){
    const started=now()
    let p=dayState(readPulse(id,storage),started,environment.timeZone)
    if((globalThis.document?.hidden&&!background)||!storage||!keyOf(id))return null
    // 真闸：force 只绕排程，不绕总开关；安静/上限只停随机醒，
    // 工作流/追问到期 force 夜里照常跑。
    const gate=autonomyGateState(p,{now:started,timeZone:environment.timeZone})
    if(!gate.allowed)return null
    if((gate.capReached||gate.quiet)&&!force)return null
    if(p.runId&&p.leaseUntil>started)return null
    // 随机醒只认工作流卡到期（旧脉冲排程已删，不双轨）。
    const card=randomWakeCard(id,storage)
    const pulseDue=pulseDueOpt!==undefined?!!pulseDueOpt
      :!!(card&&!card.paused&&card.nextWakeAt>0&&card.nextWakeAt<=started)
    if(!force&&!pulseDue)return null
    const next=scorePulse(p,environment,started)
    const dominant=PULSE_DRIVES.reduce((a,b)=>next.drives[a]>=next.drives[b]?a:b)
    const dueAt=card?(card.claimedWakeAt||card.nextWakeAt||0):0
    const freshCall=pulseDue&&dueAt>0&&started-dueAt<=CALL_DUE_GRACE
    const eligible=eligibleActions(next,dominant,started,freshCall)
    const delta=Math.round(next.drives[dominant]-p.drives[dominant])
    const canRun=typeof decide==='function'&&typeof apply==='function'
    p={...next,runId:'',leaseUntil:0}
    if(!canRun){
      save(id,push(p,{at:started,kind:'scored',dominant,delta}),storage)
      return null
    }
    const sequence=p.sequence+1,claim=String(started)+'-'+sequence
    const leased={...p,runId:claim,leaseUntil:started+LEASE,sequence}
    if(!save(id,push(leased,{at:started,kind:'decision',dominant,delta}),storage))return null
    return {claim,started,drives:next.drives,dominant,eligible,pulseDue}
  }
  async function tick(id,environment={},options={}){
    const background=!!options.background
    if(stopped||(globalThis.document?.hidden&&!background)||active.has(id)||!keyOf(id))return false
    // Web Locks synchronize the short claim across tabs; do not hold one during network calls.
    const locks=globalThis.navigator?.locks
    const claim=locks?await locks.request('qijian-pulse:'+id,()=>!stopped&&!active.has(id)?prepare(id,environment,options.force,background,options.pulseDue):null):prepare(id,environment,options.force,background,options.pulseDue)
    if(!claim||stopped)return false
    const controller=new AbortController(),signal=controller.signal
    active.set(id,{claim:claim.claim,controller,background})
    const current=()=>{
      const latest=readPulse(id,storage)
      // 安静时段只掐随机回合；force 的工作流/追问回合跨进夜里照常跑完。
      return !stopped&&(!globalThis.document?.hidden||background)&&!signal.aborted&&latest.enabled&&(options.force||!quietAt(latest,localClock(now(),environment.timeZone)))&&latest.runId===claim.claim&&latest.leaseUntil>now()?latest:null
    }
    const timeout=setTimeout(()=>controller.abort(),LEASE);timeout.unref?.()
    const untilAbort=(operation)=>new Promise((resolve,reject)=>{
      if(signal.aborted){reject(signal.reason);return}
      const abort=()=>reject(signal.reason)
      signal.addEventListener('abort',abort,{once:true})
      Promise.resolve().then(()=>{signal.throwIfAborted();return operation()}).then(resolve,reject).finally(()=>signal.removeEventListener('abort',abort))
    })
    const release=(where,{reset=false,kind}={})=>{
      let latest=readPulse(id,storage)
      if(latest.runId!==claim.claim)return
      latest={...latest,runId:'',leaseUntil:0}
      if(reset)latest={...latest,drives:{...latest.drives,[claim.dominant]:15}}
      if(kind)latest=push(latest,{at:where,kind,dominant:claim.dominant})
      save(id,latest,storage)
    }
    let applied=false,errorWhileApplying=false
    // 明确结果枚举（P1-5）：delivered 真投递 / silent 助手明确不发 /
    // deferred 闸关·租约失效·投递被挡（不消费闹钟）/ failed 真失败 /
    // aborted 被中止。settled 按枚举结算，不再 applied/failed/aborted
    // 三个布尔猜——此前闸关没发也落进 ack 把一次性闹钟吞掉。
    let outcome='deferred'
    try{
      if(!current())return false
      const answer=await untilAbort(()=>decide({assistantId:id,dominant:claim.dominant,drives:claim.drives,eligible:claim.eligible,signal,turnId:claim.claim,pulseDue:claim.pulseDue}))
      if(!current()){outcome=signal.aborted?'aborted':'deferred';release(now(),{kind:globalThis.document?.hidden&&!background?'silent':undefined});return false}
      const requested=decisionArray(answer)
      const actions=parsePulseDecision({actions:requested},claim.eligible)
      if(!actions.length){
        outcome=requested?.length===0?'silent':'failed'
        release(now(),{kind:outcome})
        return false
      }
      for(const action of actions){
        let latest=current()
        if(!latest)break
        latest=dayState(latest,now(),environment.timeZone)
        const at=now(), quiet=quietAt(latest,localClock(at,environment.timeZone))
        if(!eligibleActions(latest,claim.dominant,at).includes(action.type)||(quiet&&!options.force))continue
        // Persist the attempt before applying. The claim prevents duplicate delivery;
        // only the simulated call has an independent limit.
        const reserved={...latest,counts:{...latest.counts,[action.type]:latest.counts[action.type]+1},
          ...(action.type==='call'?{callCooldownUntil:at+PULSE_CALL_COOLDOWN_MS}:{})}
        if(!save(id,reserved,storage)||!current())break
        let result=false, nudged=false
        try{
          // 生成可取消，已经开始落盘的投递必须等真实回执：
          // abort 不能抢先把附件清掉或把已落盘消息记作沉默。
          signal.throwIfAborted()
          const outcome=await apply(action,{assistantId:id,dominant:claim.dominant,signal,turnId:claim.claim,
            quiet:quietAt(readPulse(id,storage),localClock(now(),environment.timeZone)),
            canFallback:reserved.enabled})
          result=outcome!==false
          if(result)applied=true
          nudged=action.type==='call'&&outcome==='quiet-message'
        }
        catch{errorWhileApplying=true;if(!current())break}
        const after=current()
        if(!after)break
        if(result){
          const published=nudged?{...after,counts:{...after.counts,message:after.counts.message+1}}:after
          save(id,push(published,{at:now(),kind:'action',dominant:claim.dominant,action:nudged?'message':action.type}),storage)
        }
        else if(action.type!=='call')save(id,{...after,counts:{...after.counts,[action.type]:Math.max(0,after.counts[action.type]-1)}},storage)
      }
      outcome=applied?'delivered':errorWhileApplying?'failed':signal.aborted?'aborted':'deferred'
      release(now(),{reset:applied,kind:applied?undefined:signal.reason===HIDDEN?'silent':errorWhileApplying?'failed':'silent'})
      return applied
    }catch{
      outcome=applied?'delivered':signal.aborted?'aborted':'failed'
      release(now(),{reset:applied,kind:stopped||applied?undefined:signal.reason===HIDDEN?'silent':'failed'})
      return applied
    }finally{
      clearTimeout(timeout)
      try{await settled?.({assistantId:id,turnId:claim.claim,applied,failed:outcome==='failed',aborted:signal.aborted,outcome})}finally{active.delete(id)}
    }
  }
  return {tick,stop(){
    stopped=true
    globalThis.document?.removeEventListener('visibilitychange',visibility)
    globalThis.window?.removeEventListener(PULSE_EVENT,listen)
    globalThis.window?.removeEventListener('storage',listen)
    for(const {controller} of active.values())controller.abort()
  }}
}
