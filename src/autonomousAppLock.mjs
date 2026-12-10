import {Capacitor,registerPlugin} from '@capacitor/core'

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
export async function applyAutonomousAppLock({assistantId,pkg,session,minutes}){
  if(!autonomousAppLockAvailable()||!AUTONOMOUS_LOCK_OPTIONS.includes(minutes))return false
  try{return (await plugin().apply({assistantId,pkg,session,minutes})).ok===true}catch{return false}
}
export async function releaseAutonomousAppLock(assistantId,expectedPackage){
  const status=await readAutonomousAppLock(false)
  if(!status?.enabled||status.assistantId!==assistantId||!(status.lockedUntil>Date.now())||!status.lockedPkg||status.lockedPkg!==expectedPackage||!status.packages?.includes(status.lockedPkg))return false
  try{return (await plugin().release({assistantId,pkg:status.lockedPkg})).ok===true}catch{return false}
}

// Only a fresh, explicit instruction can select the app and duration. The
// model receives no writable parameters and cannot choose another target.
export function parseChatAppLockRequest(text){
  if(typeof text!=='string'||text.length>100)return null
  const match=text.trim().match(/^(?:请(?:你)?|麻烦(?:你)?|帮我|给我|试试|试一下|就)?\s*(?:先\s*)?(?:临时)?(?:锁定|锁住|锁一下|锁)\s*[「“"]?([^「」“”"\n。！!?？；;，,]{1,40}?)[」”"]?\s*(10|20|30|十|二十|三十)\s*分钟(?:\s*(?:吧|试试|试一下|看看))?[。！!]?$/u)
  if(!match)return null
  const app=match[1].trim()
  if(!app||/[0-9十]$/.test(app)||/^(?:手机|所有|全部|任意|这个|那个|应用|App)$/i.test(app)||/[\x00-\x1f\x7f]/.test(app))return null
  return {app,minutes:({'十':10,'二十':20,'三十':30})[match[2]]||Number(match[2])}
}

export async function applyChatAppLock(assistantId,{app,minutes}){
  if(!autonomousAppLockAvailable()||!AUTONOMOUS_LOCK_OPTIONS.includes(minutes))return false
  try{return (await plugin().applyFromChat({assistantId,app,minutes})).ok===true}catch{return false}
}

export function requestsAutonomousUnlock(text){
  if(typeof text!=='string')return false
  const input=text.trim().slice(0,250)
  if(/(?:不要|不用|别|不许|不想|(?<!能)不能|没让你|是否|如何|怎么|为什么).{0,12}(?:解锁|解开|放行|解除.{0,4}锁)|(?:do not|don't|never|how to)\s+unlock/i.test(input))return false
  if(/(?:解锁|放行).{0,10}(?:是什么|怎么|有什么|原理|教程|设置|多久|记录)/.test(input))return false
  if(/^(?:解锁|解开|放行)[^？?]{0,24}$/.test(input))return true
  return /(?:请|麻烦|帮|给|替|能不能|可以|赶紧).{0,16}(?:解锁|解开|放行|解除.{0,4}锁)|(?:解锁|解开|放行|解除.{0,4}锁)(?:一下|抖音|手机|应用|这个|吧|$)|\b(?:please\s+unlock|unlock (?:my|the|this) app)\b/i.test(input)
}

export function autonomousLockContext(state,lastUserAt,now=Date.now()){
  if(!state?.enabled||!state.hasPin||!state.accessibility||!state.eligible||
    !state.assistantId||!state.session||!state.pkg||!state.packages?.includes(state.pkg)||state.lockedUntil>now||
    !Number.isFinite(lastUserAt)||lastUserAt<=0||now-lastUserAt<AUTONOMOUS_LOCK_IDLE_MS||
    !Number.isFinite(state.foregroundSince)||state.foregroundSince<=0||now-state.foregroundSince<AUTONOMOUS_LOCK_MIN_FOREGROUND_MS)return null
  return {
    assistantId:state.assistantId,pkg:state.pkg,session:state.session,lastUserAt,
    appLabel:String(state.label||'已勾选的应用').replace(/[\u0000-\u001f\u007f]/g,' ').slice(0,40),
    idleMinutes:Math.floor((now-lastUserAt)/60000),
    foregroundMinutes:Math.floor((now-state.foregroundSince)/60000),
  }
}

export function parseAutonomousDecision(content){
  if(typeof content!=='string'||content.length>900)return null
  let obj
  try{obj=JSON.parse(content.trim().replace(/^\x60\x60\x60(?:json)?\s*|\s*\x60\x60\x60$/gi,''))}catch{return null}
  if(!obj||typeof obj!=='object'||Array.isArray(obj)||Object.keys(obj).some(key=>!['action','minutes','message'].includes(key)))return null
  const message=typeof obj.message==='string'?obj.message.replace(/[\u0000-\u001f\u007f]/g,' ').trim().slice(0,90):''
  if(obj.action==='ignore'&&obj.minutes===undefined)return {action:'ignore'}
  if(obj.action==='remind'&&obj.minutes===undefined&&message)return {action:'remind',message}
  if(obj.action==='lock'&&AUTONOMOUS_LOCK_OPTIONS.includes(obj.minutes))return {action:'lock',minutes:obj.minutes,message}
  return null
}

export function createAutonomousLockRuntime({
  readState=()=>readAutonomousAppLock(false), lastUserAt, requestDecision, apply=applyAutonomousAppLock,
  publish, clock=Date.now, storage=()=>globalThis.localStorage,
}){
  let busy=false,closed=false,controller=null
  let lastTriedAt=-Infinity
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
        if(closed||!state?.assistantId||clock()-lastTriedAt<5*60000)return
        const context=autonomousLockContext(state,lastUserAt(state.assistantId),clock())
        if(!context||didDecide(context.assistantId,context.lastUserAt))return
        lastTriedAt=clock()
        const deadline=lastTriedAt+20000
        controller=new AbortController()
        const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(20000)])
        // The model never gets the entire app inventory, histories, package ID, or any screen contents.
        const decision=parseAutonomousDecision(await requestDecision(context.assistantId,{
          app:context.appLabel, idleMinutes:context.idleMinutes, foregroundMinutes:context.foregroundMinutes,
        },signal))
        if(closed||signal.aborted||clock()>deadline||!decision)return
        // One intervention per quiet period; a PIN escape must not cause an immediate re-lock.
        remember(context.assistantId, context.lastUserAt)
        if(decision.action==='ignore')return
        const current=await readState()
        const next=autonomousLockContext(current,lastUserAt(context.assistantId),clock())
        if(closed||signal.aborted||clock()>deadline||!next||next.assistantId!==context.assistantId||next.pkg!==context.pkg||
          next.session!==context.session||next.lastUserAt!==context.lastUserAt)return
        if(decision.action==='lock'&&!await apply({...context,minutes:decision.minutes}))return
        if(!closed)await publish?.(context.assistantId,decision)
      }catch{ /* no response / no usable model -> no new lock */ }
      finally{busy=false;controller=null}
    },
    stop(){closed=true;controller?.abort()},
  }
}
