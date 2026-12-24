import {MaskedInput} from './MaskedInput'
import './SubscriptionAccounts.css'
import './uiTokens.css'
import { useEffect, useLayoutEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react'
import { ProviderDialog } from './ProviderDialog'
import { confirmDialog } from './uiDialog'
import { channelById, SUBSCRIPTION_CHANNELS, SUBSCRIPTION_STORAGE_KEY, blankSubscription, type SubscriptionAccount } from './subscriptionChannels.mjs'
import { syncVendorProfiles, type Vendor } from './vendors.mjs'
import type { ModelProfile } from './resourceBindings.mjs'
import { makePkce, buildLoginConfig, chatGptAccountIdFromToken } from './subscriptionOAuth.mjs'
import { startOAuthLogin, openDeviceAuthorization, resumeOAuthLogin, reopenOAuthLogin, waitForOAuthLogin, submitOAuthCallback, completeOAuthLogin, cancelOAuthLogin } from './nativeOAuth.mjs'
import { formatLoginError } from './loginError.mjs'
import { apiFetch } from './apiBase.mjs'
import { IconChat, QjChevron, IconPlus, IconRefresh, IconSparkles, IconStar, IconTrash, type IconComponent } from './icons'
import { normalizeModelIds } from './subscriptionModels.mjs'
import { guardCorruptOverwrite } from './corruptBackup.mjs'
import { assertNoLeftoverRestoreJournal, ordinaryRestoreWriteError } from './restoreWriteGate.mjs'
import { accountVendorId, applyMergedAccountCatalog, matchGrokLogin, grokMergeSource, mergeGrokAccounts, reconcileAccountCatalog, removeAccountCatalog, subscriptionToken, PENDING_SUBSCRIPTION_DEVICE_KEY as DEVICE_KEY, readPendingSubscriptionDevice as readPendingDevice, type SubscriptionDevice as Device } from './subscriptionAccountCatalog.mjs'

type Props = {
  // 225 第24条：add=抽屉进来只走添加流程；account=列表栏点开看额度选模型。
  mode?: 'all' | 'add' | 'account'
  channelId?: string
  accountId?: string
  vendors: Vendor[]
  setVendors: Dispatch<SetStateAction<Vendor[]>>
  setModelProfiles: Dispatch<SetStateAction<ModelProfile[]>>
  subscriptions: SubscriptionAccount[]
  setSubscriptions: Dispatch<SetStateAction<SubscriptionAccount[]>>
}
type Credential = {token:string; refreshToken?:string; expiresIn?:number; idToken?:string}
type QuotaWindow = {label:string; remaining:number; reset:string|null}
type SyncState = {loading:boolean; status:string; windows?:QuotaWindow[]; windowsAt?:number; quotaStale?:boolean}
type OAuthJob = NonNullable<ReturnType<typeof resumeOAuthLogin>>
const marks:Record<string,IconComponent>={gpt:IconChat,claude:IconSparkles,grok:IconStar,gemini:IconSparkles}
const catalogRoutes:Record<string,string>={gpt:'codex',claude:'claude',grok:'grok'}
const browserLogin=(id:string)=>id==='gpt'||id==='grok'
function windowTitle(label:string){
  if(/5\s*小时/.test(label))return '5 小时限额'
  if(/每周|7\s*天/.test(label))return '每周限额'
  return label
}
function resetText(reset:string|null,now:number){
  if(!reset)return ''
  const ms=Date.parse(reset)-now
  if(!Number.isFinite(ms))return ''
  if(ms<=0)return '等待额度刷新'
  const minutes=Math.ceil(ms/60000), days=Math.floor(minutes/1440), hours=Math.floor(minutes%1440/60), remaining=minutes%60
  return (days?days+'天':'')+(hours?hours+'小时':'')+(!days&&remaining?remaining+'分钟':'')+'后重置'
}

const expired=(e:unknown)=>/\b(?:401|403)\b|invalid[_ -]?(?:grant|token)|expired|unauth/i.test(String(e))
const stamp=()=>new Date().toISOString()
const tokenExpiry=(seconds:number)=>seconds>0&&seconds<=31536000?new Date(Date.now()+seconds*1000).toISOString():''
const accountLabel=(account:SubscriptionAccount)=>account.identity||account.username||account.label
const shortError=(e:unknown)=>expired(e)?'需重新登录':/超时|timeout|timed out|abort/i.test(String(e))?'连接超时':/代理|proxy/i.test(String(e))?'订阅网络不可用':'同步失败，稍后重试'

function emailFromToken(token?:string) {
  try {
    const part=token?.split('.')[1]
    if(!part||part.length>20000)return ''
    const raw=Uint8Array.from(atob(part.replace(/-/g,'+').replace(/_/g,'/')),c=>c.charCodeAt(0))
    const payload=JSON.parse(new TextDecoder().decode(raw))
    return [payload.email,payload['https://api.openai.com/profile']?.email]
      .find(x=>typeof x==='string'&&x.length<=120&&/^[^@\s]+@[^@\s]+$/.test(x))||''
  }catch{return ''}
}
function clearDevice(){
  // journal 禁删（rescan 82c0 P1-2 removeItem 路）：登录任务
  // 记录恢复未完成期间不删拼代，恢复后下次清理再删。
  if(ordinaryRestoreWriteError(localStorage))return
  localStorage.removeItem(DEVICE_KEY)
}

async function post(path:string,body:object,signal?:AbortSignal){
  const timeout=AbortSignal.timeout(16000)
  const response=await apiFetch(path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal:signal?AbortSignal.any([timeout,signal]):timeout})
  const data=await response.json().catch(()=>({}))
  if(!response.ok)throw Error('HTTP '+response.status+' '+(data.error||''))
  return data
}
const delay=(ms:number,signal:AbortSignal)=>new Promise<void>((resolve,reject)=>{
  signal.throwIfAborted()
  const end=()=>{clearTimeout(timer);reject(signal.reason)}
  const timer=setTimeout(()=>{signal.removeEventListener('abort',end);resolve()},ms)
  signal.addEventListener('abort',end,{once:true})
})

export function SubscriptionAccounts({mode='all',channelId,accountId,vendors,setVendors,setModelProfiles,subscriptions,setSubscriptions}:Props){
  const [sync,setSync]=useState<Record<string,SyncState>>({})
  const [authBusy,setAuthBusy]=useState('')
  const [notice,setNotice]=useState('')
  const [oauth,setOAuth]=useState<OAuthJob|null>(null)
  const [callback,setCallback]=useState('')
  const [device,setDevice]=useState<Device|null>(null)
  const [now,setNow]=useState(Date.now)
  useEffect(()=>{const timer=window.setInterval(()=>setNow(Date.now()),60000);return ()=>window.clearInterval(timer)},[])
  const latest=useRef({vendors,subscriptions})
  const live=useRef(false)
  const requests=useRef(new Map<string,AbortController>())
  const auth=useRef<AbortController|null>(null)
  const removing=useRef(new Set<string>())
  useLayoutEffect(()=>{latest.current={vendors,subscriptions}},[vendors,subscriptions])
  const account=(id:string)=>latest.current.subscriptions.find(a=>a.id===id)
  const setStatus=(id:string,delta:Partial<SyncState>)=>setSync(prev=>({...prev,[id]:{...(prev[id]??{loading:false,status:''}),...delta}}))

  function commit(nextVendors:Vendor[],nextSubs:SubscriptionAccount[],durable=false){
    // 残留 journal 期间凭证类数据绝不落盘拼代；非 durable 只改
    // 界面状态同样拒绝，免得显示已保存、刷新后消失的假成功。
    if(ordinaryRestoreWriteError(localStorage)){
      setNotice('备份恢复未结束，供应商/订阅修改已被拒绝以免拼代；请先在备份中心重新完成恢复或确认放弃。')
      assertNoLeftoverRestoreJournal(localStorage,'供应商/订阅写入')
    }
    if(durable){
      // Native keeps the exchange result until both credential and owner are persisted.
      const oldVendors=localStorage.getItem('ai-home.vendors')
      try {
        const vendorsGuard=guardCorruptOverwrite(localStorage,'ai-home.vendors',nextVendors,Array.isArray)
        const subsGuard=guardCorruptOverwrite(localStorage,SUBSCRIPTION_STORAGE_KEY,nextSubs,Array.isArray)
        if (vendorsGuard.blocked || subsGuard.blocked)
          throw new Error('本地供应商/订阅数据损坏且原文无法保留，已拒绝覆盖')
        if (vendorsGuard.unpreservedOverwrite || subsGuard.unpreservedOverwrite)
          setNotice('本地供应商/订阅数据曾损坏且原文无法保留，已被本次新内容覆盖；请从备份核对配置。')
        localStorage.setItem('ai-home.vendors',JSON.stringify(nextVendors))
        localStorage.setItem(SUBSCRIPTION_STORAGE_KEY,JSON.stringify(nextSubs))
      }catch(e){
        if(oldVendors===null)localStorage.removeItem('ai-home.vendors')
        else localStorage.setItem('ai-home.vendors',oldVendors)
        throw e
      }
    }
    latest.current={vendors:nextVendors,subscriptions:nextSubs}
    setVendors(nextVendors);setSubscriptions(nextSubs)
    setModelProfiles(old=>syncVendorProfiles(nextVendors,old))
  }
  function persist(next:SubscriptionAccount,token?:string,durable=false){
    const current=latest.current
    const subscriptions=current.subscriptions.some(a=>a.id===next.id)
      ?current.subscriptions.map(a=>a.id===next.id?next:a):[...current.subscriptions,next]
    commit(applyMergedAccountCatalog(current.vendors,subscriptions,next,token),subscriptions,durable)
  }
  function selectModel(id:string,model:string,checked:boolean){
    const a=account(id)
    if(!a)return
    const available=normalizeModelIds([...a.availableModels,...a.pickedModels])
    if(!available.includes(model))return
    const pickedModels=checked?normalizeModelIds([...a.pickedModels,model]):a.pickedModels.filter(id=>id!==model)
    try{persist({...a,pickedModels,modelCount:pickedModels.length})}catch{/* commit 已明示原因 */}
  }
  async function refreshAccount(id:string){
    const a=account(id)
    if(!a?.loggedIn||a.mergedInto||requests.current.has(id)||!live.current)return
    if(!catalogRoutes[a.channelId]){setStatus(id,{status:'此渠道未开放订阅同步'});return}
    const controller=new AbortController(),{signal}=controller
    let didRenew=false
    requests.current.set(id,controller)
    const active=()=>!signal.aborted&&live.current&&requests.current.get(id)===controller&&!!account(id)
    setStatus(id,{loading:true,status:''})
    let token=subscriptionToken(a,latest.current.vendors)
    const renew=async()=>{
      didRenew=true
      const current=account(id)
      if(!current?.refreshToken)throw Error('401')
      const response=await post('/api/subscription/oauth/refresh',{channelId:current.channelId,refreshToken:current.refreshToken},signal)
      if(!response.access_token||response.error)throw Error(response.error||'401')
      if(!active())return
      token=String(response.access_token)
      const patch={...account(id)!,refreshToken:String(response.refresh_token||current.refreshToken),
        tokenExpiresAt:tokenExpiry(Number(response.expires_in)||0)}
      if(patch.vendorKeyId)persist(patch,token,true)
      else{
        // Older credential-only records must become a regular dedicated account slot.
        persist({...patch,apiKey:'',vendorId:accountVendorId(patch),vendorKeyId:crypto.randomUUID()},token,true)
      }
    }
    try{
      const currentExpiry=Date.parse(a.tokenExpiresAt||'')
      if(!token||currentExpiry<=Date.now()+60000)await renew()
      const request=()=>Promise.allSettled([
        post('/api/'+catalogRoutes[a.channelId]+'/models',{token,accountId:a.accountId||''},signal),
        post('/api/subscription/quota',{channelId:a.channelId,token,accountId:a.accountId||''},signal),
      ])
      let [models,quota]=await request()
      if(!active())return
      const authFailure=[models,quota].some(x=>x.status==='rejected'&&expired(x.reason))
      if(authFailure&&a.refreshToken&&!didRenew){
        await renew()
        if(active())[models,quota]=await request()
      }
      if(!active())return
      const gotModels=models.status==='fulfilled'?normalizeModelIds(models.value.models):[]
      const gotWindows=quota.status==='fulfilled'&&Array.isArray(quota.value.windows)
        ?quota.value.windows.filter((w:QuotaWindow)=>typeof w?.label==='string'&&Number.isFinite(w.remaining)).slice(0,8) as QuotaWindow[]
        :undefined
      const current=account(id)!
      if(gotModels.length||!current.availableModels.length){
        const catalog=reconcileAccountCatalog(current,gotModels)
        persist({...current,...catalog,lastVerified:gotModels.length?stamp():current.lastVerified})
      }
      const problem=[models,quota].find(x=>x.status==='rejected')
        ||(quota.status==='fulfilled'&&!gotWindows?.length?{reason:Error('额度接口没有返回用量窗口')}:undefined)
      if(gotWindows?.length){
        // 额度小字缓存：供应商列表栏直接显示剩多少，不必点开才知道。
        try{
          if(ordinaryRestoreWriteError(localStorage))throw Error('journal')
          const key='ai-home.subscriptionQuota.v1'
          const cache=JSON.parse(localStorage.getItem(key)||'{}')
          cache[id]={windows:gotWindows,at:Date.now()}
          localStorage.setItem(key,JSON.stringify(cache))
        }catch{/* 缓存失败列表如实写点开看额度 */}
      }
      // 查询失败时旧额度只能标「上次查询」展示，不冒充本次结果。
      setStatus(id,{loading:false,
        ...(gotWindows?.length?{windows:gotWindows,windowsAt:Date.now(),quotaStale:false}:{quotaStale:true}),
        status:problem?shortError(problem.reason):'已自动同步'})
    }catch(e){if(live.current&&!signal.aborted)setStatus(id,{loading:false,quotaStale:true,status:shortError(e)})}
    finally{
      if(requests.current.get(id)===controller){
        requests.current.delete(id)
        if(live.current&&!signal.aborted)setStatus(id,{loading:false})
      }
    }
  }
  function applyLogin(channel:string,target:string,credential:Credential,source:string,attempt:string){
    const info=channelById(channel)
    if(!info||!credential.token)throw Error('未收到可用的授权结果')
    const identity=emailFromToken(credential.idToken)||emailFromToken(credential.token)
    const providerId=channel==='gpt'?(chatGptAccountIdFromToken(credential.idToken||'')||chatGptAccountIdFromToken(credential.token)): ''
    const rows=latest.current.subscriptions
    const existing=target?account(target):channel==='grok'?matchGrokLogin(rows,identity,attempt):rows.find(a=>a.channelId===channel&&((attempt&&a.lastAuthAttempt===attempt)||(providerId&&a.accountId===providerId&&(!identity||!a.identity||identity.toLowerCase()===a.identity.toLowerCase()))))
    if(target&&(existing?.channelId!==channel||existing.mergedInto))throw Error('原账号已移除，请重新添加')
    if((existing?.accountId&&providerId&&existing.accountId!==providerId)||(existing?.identity&&identity&&existing.identity.toLowerCase()!==identity.toLowerCase()))throw Error('浏览器当前登录的是另一个账号，请切回原账号，或选择添加账号')
    const a=existing||blankSubscription(info)
    const index=rows.filter(saved=>saved.channelId===channel&&!saved.mergedInto).length+1
    const next={...a,label:existing?a.label:info.short+' '+index,identity:identity||a.identity||'',
      vendorId:existing?.vendorKeyId?a.vendorId:accountVendorId(a),vendorKeyId:a.vendorKeyId||crypto.randomUUID(),
      apiKey:'',lastAuthAttempt:attempt,loginMode:'web' as const,loggedIn:true,tokenSource:source,refreshToken:credential.refreshToken||'',
      tokenExpiresAt:tokenExpiry(Number(credential.expiresIn)||0),lastVerified:stamp(),accountId:providerId||a.accountId||''}
    requests.current.get(next.id)?.abort();requests.current.delete(next.id)
    persist(next,credential.token,true)
    void refreshAccount(next.id)
  }

  async function trackOAuth(job:OAuthJob,signal:AbortSignal){
    setOAuth(job)
    const result=await waitForOAuthLogin(job.state,signal)
    signal.throwIfAborted()
    applyLogin(job.channelId,job.targetAccountId,result,'系统浏览器授权',job.state)
    completeOAuthLogin(job.state)
    setOAuth(null);setCallback('')
  }

  async function trackDevice(job:Device,signal:AbortSignal){
    setDevice(job)
    let interval=job.interval
    while(Date.now()<job.expiresAt){
      await delay(interval,signal)
      const data=await post('/api/oauth/device/poll',{channel:'grok',deviceCode:job.code},signal).catch(e=>{
        if(signal.aborted)throw e
        const message=String(e)
        if(/authorization_pending/i.test(message))return {error:'authorization_pending'}
        if(/slow_down/i.test(message))return {error:'slow_down'}
        if(/expired_token|access_denied/i.test(message))throw e
        return {error:'network'}
      })
      signal.throwIfAborted()
      if(data.access_token){
        applyLogin('grok',job.target,{token:String(data.access_token),refreshToken:data.refresh_token,
          expiresIn:Number(data.expires_in),idToken:data.id_token},'系统浏览器设备码',job.attempt)
        clearDevice();setDevice(null);return
      }
      if(data.error==='authorization_pending')continue
      if(data.error==='slow_down'||data.error==='network'){interval=Math.min(60000,interval+5000);continue}
      throw Error(data.error||'设备码授权失败')
    }
    throw Error('设备码授权已过期，请重新开始')
  }
  function authError(error:unknown){
    const formatted=formatLoginError(error)
    setNotice([formatted.title,formatted.hint].filter(Boolean).join('。'))
  }
  async function runAuth(scope:string,task:(signal:AbortSignal)=>Promise<void>){
    if(auth.current||!live.current)return
    const controller=new AbortController()
    auth.current=controller;setAuthBusy(scope);setNotice('')
    try{await task(controller.signal)}
    catch(e){
      if(live.current&&!controller.signal.aborted){
        authError(e)
        if(scope==='grok'||readPendingDevice()){clearDevice();setDevice(null)}
        setOAuth(resumeOAuthLogin())
      }
    }finally{
      if(auth.current===controller){auth.current=null;if(live.current)setAuthBusy('')}
    }
  }
  function login(channel:string,target=''){
    void runAuth(target||channel,async signal=>{
      if(channel==='grok'){
        const data=await post('/api/oauth/device/start',{channel},signal)
        const url=String(data.verification_uri_complete||data.verification_uri||'')
        if(!data.device_code||!data.user_code||!url.startsWith('https://'))throw Error('xAI 没有返回可用的设备码')
        const job:Device={code:String(data.device_code),userCode:String(data.user_code),url,target,attempt:crypto.randomUUID(),
          expiresAt:Date.now()+Math.min(1800,Math.max(60,Number(data.expires_in)||600))*1000,
          interval:Math.min(60,Math.max(2,Number(data.interval)||5))*1000}
        assertNoLeftoverRestoreJournal(localStorage,'订阅登录任务保存')
        localStorage.setItem(DEVICE_KEY,JSON.stringify(job))
        setDevice(job)
        await openDeviceAuthorization(url,job.userCode)
        await trackDevice(job,signal)
      }else if(channel==='gpt'){
        const pkce=await makePkce()
        const config=buildLoginConfig(channel,pkce)
        if(!config)throw Error('此渠道未开放浏览器授权')
        signal.throwIfAborted()
        const pending=startOAuthLogin({...config,targetAccountId:target},signal)
        setOAuth(resumeOAuthLogin())
        const result=await pending
        signal.throwIfAborted()
        applyLogin(channel,target,result,'系统浏览器授权',pkce.state)
        completeOAuthLogin(pkce.state)
        setOAuth(null);setCallback('')
      }
    })
  }
  function cancelLogin(){
    const state=resumeOAuthLogin()?.state||oauth?.state
    auth.current?.abort()
    auth.current=null
    if(state)try{cancelOAuthLogin(state)}catch{}
    clearDevice()
    setAuthBusy('');setOAuth(null);setCallback('');setDevice(null)
  }
  function submitCallback(e:React.FormEvent<HTMLFormElement>){
    e.preventDefault()
    if(!oauth||!callback.trim())return
    try{
      submitOAuthCallback(oauth.state,callback.trim())
      setCallback('')
      if(!auth.current)void runAuth(oauth.targetAccountId||oauth.channelId,signal=>trackOAuth(oauth,signal))
    }catch(error){authError(error)}
  }
  function refreshEntered(){
    for(const a of latest.current.subscriptions)if(a.loggedIn)void refreshAccount(a.id)
  }
  // Only page entry starts a bulk refresh; state changes do not cause a loop.
  useEffect(()=>{
    live.current=true
    const pending=resumeOAuthLogin()
    const devicePending=readPendingDevice()
    if(pending)void runAuth(pending.targetAccountId||pending.channelId,signal=>trackOAuth(pending,signal))
    else if(devicePending)void runAuth(devicePending.target||'grok',signal=>trackDevice(devicePending,signal))
    refreshEntered()
    return ()=>{
      live.current=false;auth.current?.abort();auth.current=null
      for(const request of requests.current.values())request.abort()
      requests.current.clear()
    }
    // The functions read latest refs instead of re-triggering on persisted updates.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[])
  async function mergeGrok(owner:SubscriptionAccount,source:SubscriptionAccount){
    if(removing.current.has(owner.id)||removing.current.has(source.id))return
    removing.current.add(owner.id);removing.current.add(source.id)
    try{
      if(!await confirmDialog({title:'合并 Grok 登录记录',message:'仅当两条记录属于同一个 xAI 账号时继续。合并后保留当前登录、已选模型和原聊天绑定。',confirmLabel:'确认合并'}))return
      if(!live.current||auth.current)return
      const state=latest.current
      const next=mergeGrokAccounts(state.vendors,state.subscriptions,owner.id,source.id)
      if(!next){setNotice('暂不能安全合并，请保留两条记录。');return}
      requests.current.get(source.id)?.abort();requests.current.delete(source.id)
      commit(next.vendors,next.subscriptions,true)
      setSync(prev=>Object.fromEntries(Object.entries(prev).filter(([id])=>id!==source.id)))
      setNotice('')
    }catch{setNotice('未能保存合并结果，两条记录均已保留。')}
    finally{removing.current.delete(owner.id);removing.current.delete(source.id)}
  }
  async function remove(a:SubscriptionAccount){
    if(removing.current.has(a.id))return
    removing.current.add(a.id)
    try{
      if(!await confirmDialog({title:'移除订阅账号',message:'从这台设备移除「'+accountLabel(a)+'」及其登录凭据？不会取消你的订阅。',confirmLabel:'移除',danger:true}))return
      if(!live.current||!account(a.id))return
      requests.current.get(a.id)?.abort();requests.current.delete(a.id)
      const removed=latest.current.subscriptions.filter(x=>x.id===a.id||x.mergedInto===a.id)
      const ids=new Set(removed.map(x=>x.id))
      const remaining=latest.current.subscriptions.filter(x=>!ids.has(x.id))
      const vendors=removed.reduce((rows,entry)=>removeAccountCatalog(rows,entry,remaining),latest.current.vendors)
      commit(vendors,remaining,true)
      setSync(prev=>Object.fromEntries(Object.entries(prev).filter(([id])=>!ids.has(id))))
    }catch{setNotice('没能保存移除结果，请重试。')}
    finally{removing.current.delete(a.id)}
  }

  return <section id="subscription-accounts" className="qj-subscriptions" aria-label="订阅账号">
    {mode==='account'&&<h3 className="sub-detail-heading">订阅剩余额度</h3>}
    {mode==='add'&&<p className="sub-state">登录新的订阅账号，添加后会出现在供应商列表里，各占一栏。</p>}
    {notice&&<p className="sub-notice" role="alert">{notice}</p>}
    {oauth&&<div className="sub-auth-card">
      <b>在系统浏览器完成授权</b>
      <span className="sub-state">没有自动返回时，切回栖间粘贴回调链接或授权码。</span>
      <div className="sub-actions">
        {oauth.status==='pending'&&<button type="button" onClick={()=>{try{reopenOAuthLogin(oauth.state)}catch(error){authError(error)}}}>打开授权页</button>}
        <button type="button" onClick={cancelLogin}>取消授权</button>
      </div>
      <details>
        <summary><span className="qj-disclosure-label">粘贴回调链接 / 授权码</span><QjChevron/></summary>
        <form className="sub-input-row" onSubmit={submitCallback}>
          <MaskedInput aria-label="粘贴回调链接或授权码" value={callback} maxLength={4096} onChange={e=>setCallback(e.target.value)}/>
          <button type="submit" disabled={!callback.trim()}>完成登录</button>
        </form>
      </details>
    </div>}
    {SUBSCRIPTION_CHANNELS.filter(channel=>mode==='all'||channel.id===(mode==='add'?channelId:subscriptions.find(a=>a.id===accountId)?.channelId)).map(channel=>{
      const accounts=mode==='add'?[]:subscriptions.filter(a=>a.channelId===channel.id&&!a.mergedInto&&(mode!=='account'||a.id===accountId))
      const canLogin=browserLogin(channel.id)
      const Mark=marks[channel.id]
      return <section className="sub-channel" data-sub-channel={channel.id} key={channel.id}>
        {mode!=='account'&&<header className="sub-channel-head"><Mark size={15}/><h3>{channel.name}</h3>
          <button type="button" className="sub-add" disabled={!canLogin||!!authBusy||!!oauth||!!device}
            onClick={canLogin?()=>login(channel.id):undefined}><IconPlus size={13}/> {canLogin&&authBusy===channel.id?'授权中':canLogin&&accounts.length?'添加账号':'登录'}</button>
        </header>}
        {accounts.map(a=>{
          const state=sync[a.id]
          const cachedQuota=(()=>{try{const c=JSON.parse(localStorage.getItem('ai-home.subscriptionQuota.v1')||'{}');return Array.isArray(c?.[a.id]?.windows)?{windows:c[a.id].windows as QuotaWindow[],at:Number(c[a.id].at)||0}:{windows:[] as QuotaWindow[],at:0}}catch{return {windows:[] as QuotaWindow[],at:0}}})()
          const windows=state?.windows?.length?state.windows:cachedQuota.windows
          const windowsAt=state?.windows?.length?(state.windowsAt||0):cachedQuota.at
          const quotaStale=!!windows.length&&(!state?.windows?.length||state.quotaStale)
          const duplicate=channel.id==='grok'&&(windows.length||state?.status==='已自动同步')?grokMergeSource(subscriptions,a):undefined
          const available=normalizeModelIds(a.modelSource==='candidate'?a.pickedModels:[...a.availableModels,...a.pickedModels])
          return <article className="sub-account-card" data-subscription-id={a.id} key={a.id}>
            <header className="sub-account-head">
              <div className="sub-account-identity">
                <b title={accountLabel(a)}>{accountLabel(a)}</b>
                <span className="sub-state" role="status">{state?.loading?'同步中…':state?.status==='已自动同步'
                  ?(windows.length?'订阅有效':'订阅有效 · 已自动同步')
                  :state?.status||(a.loggedIn?'已登录':'未授权')}</span>
              </div>
              <div className="sub-actions">
                {a.loggedIn&&!!catalogRoutes[a.channelId]&&<button data-icon-action="" type="button" className="sub-icon" aria-label={'刷新 '+accountLabel(a)} disabled={state?.loading||!!authBusy} onClick={()=>void refreshAccount(a.id)}><IconRefresh size={15}/></button>}
                {browserLogin(a.channelId)&&<button type="button" disabled={!!authBusy||!!oauth||!!device} onClick={()=>login(a.channelId,a.id)}>{a.loggedIn?'重新登录':'登录'}</button>}
                <button data-icon-action="" type="button" className="sub-icon" aria-label={'移除 '+accountLabel(a)} disabled={authBusy===a.id||oauth?.targetAccountId===a.id||device?.target===a.id} onClick={()=>void remove(a)}><IconTrash size={14}/></button>
              </div>
            </header>
            {duplicate&&<div className="sub-actions">
              <button type="button" disabled={!!authBusy||!!oauth||!!device} onClick={()=>void mergeGrok(a,duplicate)}>合并重复记录</button>
            </div>}
            {a.loggedIn&&!windows.length&&<p className="sub-state sub-quota-missing">{state?.loading?'正在查询额度…':'额度未查到：接口没有返回用量数据，点下方刷新额度重试。'}</p>}
            {a.loggedIn&&windows.length>0&&quotaStale&&<p className="sub-state">{state?.quotaStale&&state?.status&&state.status!=='已自动同步'?'本次额度查询未成功，以下为上次查询结果':'以下为上次查询的额度'}{windowsAt?'（'+new Date(windowsAt).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'})+'）':''}</p>}
            {a.loggedIn&&windows.length>0&&<div className="sub-quotas" aria-label="订阅用量">
              {windows.map((w,i)=>{
                const remaining=Math.max(0,Math.min(100,w.remaining))
                const title=windowTitle(w.label)
                return <div className="sub-quota" key={w.label+':'+i}>
                  <strong>{title}</strong>
                  <div><small>{resetText(w.reset,now)}</small><small>剩余 <b>{Number(remaining.toFixed(1))}%</b></small></div>
                  <progress aria-label={title+'剩余额度'} max={100} value={remaining}/>
                </div>
              })}
            </div>}
            {a.loggedIn&&<details className="sub-models" open={mode==='account'||undefined}>
              <summary><span className="qj-disclosure-label">可用模型</span><small>已选 {a.pickedModels.length}</small><QjChevron/></summary>
              {a.modelSource==='candidate'&&<p className="sub-state">等待账号同步可用模型。</p>}
              {a.modelSource!=='candidate'&&!available.length&&<p className="sub-state">暂无模型目录</p>}
              <div className="sub-model-list">{available.map(id=><label className="sub-model-option" key={id}>
                <span title={id}>{id}</span>
                <input type="checkbox" aria-label={id} checked={a.pickedModels.includes(id)} onChange={event=>selectModel(a.id,id,event.target.checked)}/>
              </label>)}</div>
            </details>}
            {mode==='account'&&a.loggedIn&&!!catalogRoutes[a.channelId]&&<button type="button" className="sub-refresh-quota"
              disabled={state?.loading||!!authBusy} onClick={()=>void refreshAccount(a.id)}>{state?.loading?'刷新中…':'刷新额度'}</button>}
          </article>
        })}
      </section>
    })}
    {device&&<ProviderDialog title="Grok 登录" className="device-card" onDismiss={cancelLogin}>
      <p className="qj-dialog-body">在系统浏览器的 xAI 页面输入设备码：</p>
      <strong className="device-code">{device.userCode}</strong>
      <p className="device-status" role="status">等待授权，完成后会自动接回。</p>
      <small className="device-status">{device.url}</small>
      <div className="qj-dialog-actions">
        <button type="button" className="provider-dialog-cancel" onClick={cancelLogin}>取消</button>
        <button type="button" className="provider-dialog-proceed qj-dialog-primary" onClick={()=>void openDeviceAuthorization(device.url,device.userCode).catch(authError)}>打开授权页</button>
      </div>
    </ProviderDialog>}
  </section>
}
