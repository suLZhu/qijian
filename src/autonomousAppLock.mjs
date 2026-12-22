import {Capacitor,registerPlugin} from '@capacitor/core'
import {lockPermissions,recordLockAudit,unlockCard,stashUnlockEvent} from './appLockPlay.mjs'
import {validateBackgroundOutput,validateBackgroundText} from './backgroundOutput.mjs'

const name='QijianAutonomousLock'
let native
const plugin=()=>native??=registerPlugin(name)
export const AUTONOMOUS_LOCK_OPTIONS=Object.freeze([10,20,30])
export const AUTONOMOUS_LOCK_IDLE_MS=2*60*60*1000
export const AUTONOMOUS_LOCK_MIN_FOREGROUND_MS=60*1000
const attemptsKey='ai-home.autonomousLock.decisions.v1'

export function autonomousAppLockAvailable(){
  return Capacitor.getPlatform()==='android'&&Capacitor.isPluginAvailable(name)
}
export async function setNativeAppLockTheme(palette){
  if(!autonomousAppLockAvailable())return false
  try{return (await plugin().setTheme(palette)).ok===true}catch{return false}
}
export async function readAutonomousAppLock(includeUsage=true){
  if(!autonomousAppLockAvailable())return null
  try{return (await plugin().status({includeUsage}))||null}catch{return null}
}
export async function configureAutonomousAppLock(assistantId,packages,enabled){
  if(!autonomousAppLockAvailable())return false
  try{return (await plugin().configure({assistantId,packages,enabled:!!enabled})).ok===true}catch{return false}
}
export async function openAutonomousUsageSettings(){
  if(!autonomousAppLockAvailable())return false
  try{return (await plugin().openUsageSettings()).ok===true}catch{return false}
}
export async function applyAutonomousAppLock({assistantId,pkg,session,minutes,message,emotion,reason}){
  if(!autonomousAppLockAvailable()||!AUTONOMOUS_LOCK_OPTIONS.includes(minutes)||!lockPermissions(assistantId).lock)return false
  try{const ok=(await plugin().apply({assistantId,pkg,session,minutes,message:cleanLockText(message),emotion:cleanLockText(emotion,16),reason:cleanLockText(reason,60)})).ok===true;recordLockAudit({action:'lock',assistantId,app:pkg,ok,by:'sentinel'});return ok}catch{return false}
}
export function cleanLockText(value,max=120){return typeof value==='string'?value.replace(/[\u0000-\u001f\u007f]/g,' ').trim().slice(0,max):''}
export async function syncLockPlayProfile(profile){
  if(!autonomousAppLockAvailable())return false
  try{return (await plugin().setPlayProfile(profile)).ok===true}catch{return false}
}
export async function consumeLockEvent(){
  if(!autonomousAppLockAvailable())return null
  try{return (await plugin().consumeLockEvent())?.event||null}catch{return null}
}
export function normalizeChatUnlockArgs(args){
  if(!args||typeof args!=='object'||Array.isArray(args)||Object.keys(args).some(key=>!['message','emotion'].includes(key)))return null
  return {message:cleanLockText(args.message),emotion:cleanLockText(args.emotion,16)}
}
// 解锁并生成卡片：言朔解锁弹「已解锁，别告诉晏未晞」卡，文案优先助手自写；事件存入待注入上下文连通记忆/对话框。
export async function releaseAutonomousAppLockWithCard(assistantId,expectedPackage,args={}){
  const status=await readAutonomousAppLock(false)
  if(!status?.enabled||!lockPermissions(assistantId).unlock||!(status.lockedUntil>Date.now())||!status.lockedPkg||status.lockedPkg!==expectedPackage||!status.packages?.includes(status.lockedPkg))return {ok:false,card:null}
  try{const ok=(await plugin().release({assistantId,pkg:status.lockedPkg})).ok===true
    recordLockAudit({action:'unlock',assistantId,app:status.label||status.lockedPkg,ok,by:status.lockOwner&&status.lockOwner!==assistantId?'cross':'self'})
    const card=ok?unlockCard({unlocker:assistantId,message:args.message,emotion:args.emotion,app:status.label||status.lockedPkg,locker:status.lockOwner||''}):null
    if(card)stashUnlockEvent(card)
    return {ok,card}}catch{return {ok:false,card:null}}
}
export async function releaseAutonomousAppLock(assistantId,expectedPackage,args={}){
  return (await releaseAutonomousAppLockWithCard(assistantId,expectedPackage,args)).ok
}

export function canMountChatAppLock(state,assistantId){
  return Boolean(assistantId&&lockPermissions(assistantId).lock&&state?.enabled&&state.hasPin&&
    state.accessibility&&state.usageAccess&&state.packages?.length)
}

export function normalizeChatAppLockArgs(args){
  if(!args||typeof args!=='object'||Array.isArray(args)||Object.keys(args).some(key=>!['app','minutes','message','emotion','reason'].includes(key))||
    typeof args.app!=='string'||!AUTONOMOUS_LOCK_OPTIONS.includes(args.minutes))return null
  const app=args.app.trim()
  if(!app||app.length>40||/[\x00-\x1f\x7f]/.test(app))return null
  return {app,minutes:args.minutes,message:cleanLockText(args.message),emotion:cleanLockText(args.emotion,16),reason:cleanLockText(args.reason,60)}
}

export async function applyChatAppLock(assistantId,request){
  const safe=normalizeChatAppLockArgs(request)
  if(!safe||!autonomousAppLockAvailable()||!lockPermissions(assistantId).lock)return false
  try{const ok=(await plugin().applyFromChat({assistantId,...safe})).ok===true;recordLockAudit({action:'lock',assistantId,app:safe.app,ok,by:'chat'});return ok}catch{return false}
}

export function requestsAutonomousUnlock(text){
  if(typeof text!=='string')return false
  const input=text.trim().slice(0,250)
  if(/(?:不要|不用|别|不许|不想|(?<!能)不能|没让你|是否|如何|怎么|为什么).{0,12}(?:解锁|解开|放行|解除.{0,4}锁)|(?:do not|don't|never|how to)\s+unlock/i.test(input))return false
  if(/(?:解锁|放行).{0,10}(?:是什么|怎么|有什么|原理|教程|设置|多久|记录)/.test(input))return false
  if(/^(?:解锁|解开|放行)[^？?]{0,24}$/.test(input))return true
  return /(?:请|麻烦|帮|给|替|能不能|可以|赶紧).{0,16}(?:解锁|解开|放行|解除.{0,4}锁)|(?:解锁|解开|放行|解除.{0,4}锁)(?:一下|抖音|手机|应用|这个|吧|$)|\b(?:please\s+unlock|unlock (?:my|the|this) app)\b/i.test(input)
}

export function autonomousLockContext(state,lastUserAt,now=Date.now(),sentinelWatching=false){
  if(!state?.enabled||!state.hasPin||!state.accessibility||!state.eligible||
    !state.assistantId||!state.session||!state.pkg||!state.packages?.includes(state.pkg)||state.lockedUntil>now||
    !sentinelWatching&&(!Number.isFinite(lastUserAt)||lastUserAt<=0||now-lastUserAt<AUTONOMOUS_LOCK_IDLE_MS)||
    !Number.isFinite(state.foregroundSince)||state.foregroundSince<=0||now-state.foregroundSince<AUTONOMOUS_LOCK_MIN_FOREGROUND_MS)return null
  return {
    assistantId:state.assistantId,pkg:state.pkg,session:state.session,lastUserAt,
    appLabel:String(state.label||'已勾选的应用').replace(/[\u0000-\u001f\u007f]/g,' ').slice(0,40),
    idleMinutes:Math.floor((now-lastUserAt)/60000),
    foregroundMinutes:Math.floor((now-state.foregroundSince)/60000),
  }
}

export function parseAutonomousDecision(content,options){
  const raw=typeof content==='string'?content:content?.content
  if(typeof raw!=='string'||raw.length>4000)return null
  // 统一后台校验：拒绝/截断/思考泄漏/工具残片不当 ignore 也不锁。
  const checked=validateBackgroundOutput(content,{finishReason:options?.finishReason,requiredKeys:['action']})
  if(!checked.ok)return null
  const obj=checked.value
  if(!obj||typeof obj!=='object'||Array.isArray(obj)||Object.keys(obj).some(key=>!['action','minutes','message'].includes(key)))return null
  const messageChecked=typeof obj.message==='string'&&obj.message.trim()?validateBackgroundText(obj.message):null
  if(messageChecked&&!messageChecked.ok)return null
  const message=messageChecked?messageChecked.text.replace(/[\u0000-\u001f\u007f]/g,' ').trim().slice(0,90):''
  if(obj.action==='ignore'&&obj.minutes===undefined)return {action:'ignore'}
  if(obj.action==='remind'&&obj.minutes===undefined&&message)return {action:'remind',message}
  if(obj.action==='lock'&&AUTONOMOUS_LOCK_OPTIONS.includes(obj.minutes))return {action:'lock',minutes:obj.minutes,message}
  return null
}

export function createAutonomousLockRuntime({
  readState=()=>readAutonomousAppLock(false), lastUserAt, requestDecision, apply=applyAutonomousAppLock, sentinelWatching=()=>false, onForeground=null, autonomyGate=null,
  publish, clock=Date.now, storage=()=>globalThis.localStorage, onTickState=null,
}){
  let busy=false,closed=false,controller=null
  let lastTriedAt=-Infinity
  let failureStreak=0,retryAfter=0,ignoreStreak=0,ignoreKey=''
  const decisions=new Map()
  function didDecide(id,at){
    try{return decisions.get(id)===at||JSON.parse(storage()?.getItem(attemptsKey)||'{}')?.[id]===at}catch{return decisions.get(id)===at}
  }
  function remember(id,at){
    decisions.set(id,at)
    try{
      const store=storage(),old=JSON.parse(store?.getItem(attemptsKey)||'{}')
      store?.setItem(attemptsKey,JSON.stringify({...old,[id]:at}))
    }catch{}
  }
  return {
    async tick(){
      if(closed||busy)return
      busy=true
      try{
        const state=await readState()
        if(closed||!state?.assistantId)return
        try{onTickState?.(state)}catch{}
        const watchingRaw=sentinelWatching(state.assistantId);const watching=!!watchingRaw;const dutyId=typeof watchingRaw==='string'&&watchingRaw?watchingRaw:state.assistantId;
        // 查岗期节流跟连锁间隔走（越查越勤），不再被固定 5 分钟压住；日常仍 5 分钟。
        if(clock()<retryAfter||clock()-lastTriedAt<(watching?45000:5*60000))return
        const context=autonomousLockContext(state,lastUserAt(state.assistantId),clock(),watching)
        if(!context||(!watching&&didDecide(context.assistantId,context.lastUserAt)))return
        // 自主生活真闸：总开关关/免打扰/达每日上限时查岗全停，不打模型、
        // 不记 foreground；闸开后照常（分工语义不变）。
        const gate=autonomyGate?.(dutyId)
        // 总开关关（retryAt=0）不设退避：他一打开总开关，下一 tick 立刻
        // 恢复查岗，不被 5 分钟退避压住；免打扰/达上限才退到闸开时刻。
        if(gate&&!gate.allowed){if(gate.retryAt>clock())retryAfter=Math.max(retryAfter,gate.retryAt);return}
        lastTriedAt=clock()
        const deadline=lastTriedAt+20000
        controller=new AbortController()
        // 老 WebView 没有 AbortSignal.any/timeout：本地定时器 abort 同一
        // controller，stop() 与超时共用一条信号，不让判断在发请求前就抛。
        const signal=controller.signal
        const timer=setTimeout(()=>controller?.abort(),20000)
        try{
        // The model never gets the entire app inventory, histories, package ID, or any screen contents.
        const decision=parseAutonomousDecision(await requestDecision(dutyId,{
          app:context.appLabel, idleMinutes:context.idleMinutes, foregroundMinutes:context.foregroundMinutes,
        },signal))
        if(closed||signal.aborted||clock()>deadline)return
        if(!decision){
          // 空/拒绝/截断/残片：不锁不提醒，连败指数退避熔断（封顶 2h），
          // 不记 didDecide——退避后可重试，不冒充 ignore 已决策。
          failureStreak++
          retryAfter=clock()+Math.min(2*3600000,(watching?45000:5*60000)*Math.pow(2,failureStreak-1))
          return
        }
        failureStreak=0;retryAfter=0
        // One intervention per quiet period; a PIN escape must not cause an immediate re-lock.
        remember(context.assistantId, context.lastUserAt)
        if(decision.action==='ignore'){
          // ignore 是模型明确决定不打扰：显著退避（10m→20m→30m 封顶），
          // 不再 45 秒一轮打模型；换应用/换会话重置退避。ignore 不记
          // onForeground，不污染查岗 checks 计数。
          const key=context.pkg+'|'+context.session
          ignoreStreak=key===ignoreKey?ignoreStreak+1:1;ignoreKey=key
          retryAfter=clock()+Math.min(30*60000,10*60000*Math.pow(2,ignoreStreak-1))
          return
        }
        ignoreStreak=0;ignoreKey=''
        // 真发现（remind/lock）才记 foreground 计数，尝试本身不污染。
        if(watching)onForeground?.(dutyId,{label:context.appLabel,pkg:context.pkg})
        const current=await readState()
        const next=autonomousLockContext(current,lastUserAt(context.assistantId),clock(),watching)
        if(closed||signal.aborted||clock()>deadline||!next||next.assistantId!==context.assistantId||next.pkg!==context.pkg||
          next.session!==context.session||next.lastUserAt!==context.lastUserAt)return
        const gateNow=autonomyGate?.(dutyId)
        if(gateNow&&!gateNow.allowed)return
        if(decision.action==='lock'&&!await apply({...context,assistantId:dutyId,minutes:decision.minutes,message:decision.message}))return
        if(!closed)await publish?.(dutyId,decision)
        }finally{clearTimeout(timer)}
      }catch{ /* no response / no usable model -> no new lock */ }
      finally{busy=false;controller=null}
    },
    stop(){closed=true;controller?.abort()},
  }
}
