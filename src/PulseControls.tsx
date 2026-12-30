// 216 情绪看板退役：巡检/自主生活设置控件从看板页抽出，入口只剩
// 设置 → 生活日常 → 自主生活（App.tsx 渲染处，内容直接呈现）。
import {useEffect,useState} from 'react'
import {useFailureNotice} from './useFailureNotice'
import {autonomyGateState,configurePulse,PULSE_EVENT,readPulse} from './autonomyPulse.mjs'
import {configuredTimeZone} from './chatInjectionPrefs.mjs'
import {LIFE_EVENT,readLife,setFollowupPrefs} from './autonomyLife.mjs'
import {configureHomePhraseDeck,PULSE_SURFACE_EVENT,readPulseSurface} from './pulseSurfaces.mjs'
import {HOME_PHRASE_REFRESH_DAYS,normalizeHomePhrases,type HomePhraseDeck} from './homePhrases.mjs'
import {SoftSelect} from './SoftSelect'
import {TimeSelect} from './TimeSelect'
import './PulseControls.css'
import {unlockAutonomousAppLock} from './autonomousAppLock.mjs'
import {anyMasterEnabled,deriveKeepAliveState,openKeepAliveNotificationSettings,openKeepAliveOverlaySettings,setKeepAliveEnabled,setKeepAliveOverlay,syncKeepAliveMaster} from './keepAlive.mjs'
import {recordUserNotice} from './safeMode.mjs'

function usePulse(person:string){
  const [snapshot,setSnapshot]=useState(()=>({person,state:readPulse(person)}))
  useEffect(()=>{
    const refresh=()=>setSnapshot({person,state:readPulse(person)})
    const change=(event:Event)=>{if((event as CustomEvent).detail?.assistantId===person)refresh()}
    refresh()
    window.addEventListener(PULSE_EVENT,change)
    window.addEventListener('storage',refresh)
    return()=>{window.removeEventListener(PULSE_EVENT,change);window.removeEventListener('storage',refresh)}
  },[person])
  return snapshot.person===person?snapshot.state:readPulse(person)
}

export function MoodPulseControls({person}:{person:string}){
  const pulse=usePulse(person)
  const [followupMax,setFollowupMax]=useState(()=>readLife(person).followup.maxTimes)
  useEffect(()=>{
    const refresh=()=>setFollowupMax(readLife(person).followup.maxTimes)
    refresh()
    window.addEventListener(LIFE_EVENT,refresh)
    return()=>window.removeEventListener(LIFE_EVENT,refresh)
  },[person])
  function toggleFollowup(on:boolean){
    // 追问偏好一处记账（life.followup）：他关掉即锁定，助手不能自己打开。
    const life=readLife(person).followup
    const saved=setFollowupPrefs(person,{maxTimes:on?(life.restoreMaxTimes>0?life.restoreMaxTimes:2):0},undefined,{byUser:true})
    if(saved)setFollowupMax(saved.maxTimes);else setError('未能保存追问设置，请重试。')
  }
  const [error,setError]=useFailureNotice('自主生活')
  // 保活（两位共用一份，真相在原生）：进页先把总开关聚合对齐给原生
  // 再读状态；总开关变化同样对齐。状态如实显示，不拿开关冒充在跑。
  const [keepAlive,setKeepAlive]=useState<any>(null)
  useEffect(()=>{
    let alive=true
    const refresh=()=>void syncKeepAliveMaster().then(status=>{if(alive)setKeepAlive(status)})
    refresh()
    // 从通知栏关掉保活/去系统设置改完权限回来，状态跟上不装旧。
    window.addEventListener('focus',refresh)
    return()=>{alive=false;window.removeEventListener('focus',refresh)}
  },[])
  // 初始失败也进诊断（设置→诊断→应用报错）：进页就看到的被杀/没起来/
  // 权限没给/桥没响应不能只闪在这一页。同一会话同一种失败只记一次。
  useEffect(()=>{
    if(!keepAlive)return
    const state=deriveKeepAliveState(keepAlive)
    if(!['killed','start-failed','permission-missing','unavailable','running-no-ui'].includes(state.kind))return
    if(state.kind==='unavailable'&&!keepAlive.android)return
    const signature=state.kind+':'+(keepAlive.lastErrorAt||'')+':'+(keepAlive.overlayPermission===true)
    try{
      if(sessionStorage.getItem('qijian.keepAliveDiag')===signature)return
      sessionStorage.setItem('qijian.keepAliveDiag',signature)
    }catch{/* 记不了去重就照记 */}
    recordUserNotice(state.message,'保活状态')
  },[keepAlive])
  async function toggleKeepAlive(on:boolean){
    // 先标短暂态：原生启停异步，落定前的快照不许误报「被杀了」。
    setKeepAlive((prev:any)=>prev?{...prev,enabled:on,masterOn:anyMasterEnabled(),pending:on?'starting':'stopping'}:prev)
    const status=await setKeepAliveEnabled(on)
    setKeepAlive(status)
    if(status.available===false)setError('保活开关没写进去（原生桥没响应），请重试。')
    else if(on&&status.enabled!==true)setError('保活开关没保存上，请重试。')
    else if(!on&&status.running===true)setError('保活关了但服务还没停，请重试一次。')
    else if(on&&status.masterOn===true&&status.running!==true)setError('保活开关保存上了，但服务这次没起来，状态里写了原因。')
  }
  async function toggleKeepAliveOverlay(on:boolean){
    setKeepAlive((prev:any)=>prev?{...prev,overlayEnabled:on}:prev)
    const status=await setKeepAliveOverlay(on)
    setKeepAlive(status)
    if(status.available===false)setError('悬浮小窗开关没写进去（原生桥没响应），请重试。')
    else if(status.overlayEnabled!==on)setError('悬浮小窗开关没保存上，请重试。')
  }
  async function openKeepAliveSettings(kind:'notification'|'overlay'){
    const status=kind==='overlay'?await openKeepAliveOverlaySettings():await openKeepAliveNotificationSettings()
    setKeepAlive(status)
    if(status.available===false||status.opened!==true)
      setError(kind==='overlay'?'没能打开悬浮窗权限的系统设置页，请到系统设置里找栖间的「显示在其他应用上层」。':'没能打开通知的系统设置页，请到系统设置里找栖间的通知。')
  }
  const keepAliveState=keepAlive?deriveKeepAliveState(keepAlive):null
  const [phraseDeck,setPhraseDeck]=useState(()=>normalizeHomePhrases(readPulseSurface(person).phrases))
  useEffect(()=>{
    const refresh=()=>setPhraseDeck(normalizeHomePhrases(readPulseSurface(person).phrases))
    const change=(event:Event)=>{if((event as CustomEvent).detail===person)refresh()}
    refresh()
    window.addEventListener(PULSE_SURFACE_EVENT,change)
    window.addEventListener('storage',refresh)
    return()=>{window.removeEventListener(PULSE_SURFACE_EVENT,change);window.removeEventListener('storage',refresh)}
  },[person])
  function setPhraseSettings(settings:Partial<Pick<HomePhraseDeck,'enabled'|'refreshDays'>>){
    setError(configureHomePhraseDeck(person,settings)?'':'未能保存主页短语设置，请重试。')
  }
  function configure(patch:{enabled?:boolean;allowCalls?:boolean;quietStart?:string;quietEnd?:string;dailyMessageCap?:number}){
    try{
      const stored=configurePulse(person,patch)
      // 关总开关解除已上的 AI 锁，不把他锁在外面。
      if(patch.enabled===false)void unlockAutonomousAppLock(person).catch(()=>false)
      // 总开关联动保活：两位都关保活真停，任一位开且保活开关开着就恢复。
      if(patch.enabled!==undefined){
        // 总开关恢复的短暂不一致收掉：先按新聚合标 starting/master-off，
        // 原生落定后再换真快照，不闪「被杀了/还停着」。
        const masterOn=anyMasterEnabled()
        setKeepAlive((prev:any)=>prev?{...prev,masterOn,pending:masterOn&&prev.enabled===true&&prev.running!==true?'starting':undefined}:prev)
        void syncKeepAliveMaster().then(setKeepAlive)
      }
      setError(Object.entries(patch).every(([key,value])=>stored[key as keyof typeof patch]===value)?'':'未能保存自主生活设置，请重试。')
    }catch{setError('未能保存自主生活设置，请重试。')}
  }
  return <div className="pulse-controls">
    <label className="qj-switch-row"><span className="qj-switch-row-label">自主生活总开关</span><input type="checkbox" className="ui-switch" checked={pulse.enabled} onChange={e=>configure({enabled:e.target.checked})}/></label>
    {keepAliveState&&(keepAliveState.kind!=='unavailable'||keepAlive?.android)&&<>
      <label className="qj-switch-row"><span className="qj-switch-row-label">保活（两位共用）</span><input type="checkbox" className="ui-switch" checked={keepAlive?.enabled===true} disabled={keepAliveState.kind==='unavailable'} onChange={e=>void toggleKeepAlive(e.target.checked)}/></label>
      {keepAliveState.kind!=='unavailable'&&<label className="qj-switch-row"><span className="qj-switch-row-label">悬浮小窗（关了只留常驻服务）</span><input type="checkbox" className="ui-switch" checked={keepAlive?.overlayEnabled===true} onChange={e=>void toggleKeepAliveOverlay(e.target.checked)}/></label>}
      <p role="status">{keepAliveState.message}</p>
      {keepAliveState.kind==='permission-missing'&&<button type="button" onClick={()=>void openKeepAliveSettings('notification')}>去开通知权限</button>}
      {keepAlive?.enabled===true&&keepAlive?.overlayEnabled===true&&keepAlive?.overlayPermission!==true&&<button type="button" onClick={()=>void openKeepAliveSettings('overlay')}>去开悬浮小窗权限</button>}
    </>}
    <label className="qj-switch-row"><span className="qj-switch-row-label">追问</span><input type="checkbox" className="ui-switch" checked={followupMax>0} onChange={e=>toggleFollowup(e.target.checked)}/></label>
    <label className="qj-switch-row"><span className="qj-switch-row-label">允许应用内模拟来电</span><input type="checkbox" className="ui-switch" checked={pulse.allowCalls} onChange={e=>configure({allowCalls:e.target.checked})}/></label>
    <p>巡检时可能调用当前助手模型，即使最后没有发消息也可能消耗 Token。</p>
    <div className="qj-field-row"><span className="qj-field-row-label">安静时段开始</span><TimeSelect label="安静时段开始" value={pulse.quietStart} onChange={quietStart=>configure({quietStart})}/></div>
    <div className="qj-field-row"><span className="qj-field-row-label">安静时段结束</span><TimeSelect label="安静时段结束" value={pulse.quietEnd} onChange={quietEnd=>configure({quietEnd})}/></div>
    <label className="qj-field-row"><span className="qj-field-row-label">每日主动消息上限</span><input type="number" min={0} max={200} value={pulse.dailyMessageCap??30} onChange={e=>configure({dailyMessageCap:Number(e.target.value)})}/></label>
    <p>边界由你划，闸内他自己定闹钟、自己探索、自己查岗。安静时段起止相同表示关掉安静时段。</p>
    <p>只有一个总开关：关了工作流、追问、查岗、主页短语、夜梦全部暂停，保活跟着停，已上的应用锁会解除，解锁永远不拦。保活开着时通知栏常驻一条（可收起）加一个悬浮小窗（可单独关、权限没给就只有常驻服务），让栖间切后台不容易被系统杀掉、他们到点真醒；开机和更新后按开关自己恢复服务，打开一次栖间才真保活；不想耗电在通知栏或这里关掉，服务和小窗全停。安静时段只管随机醒（默认夜里 23:00–08:00 随机不醒，查岗、晚安、工作流、追问夜里照常；起止设成相同就是关掉安静时段）。今日主动消息达上限只停随机消息，工作流、追问、查岗照常（上限填 0 就是随机消息一条都不发）。{(()=>{const gate=autonomyGateState(pulse,{timeZone:configuredTimeZone(person)});return !gate.allowed?'现在被拦：'+gate.message+'。':gate.message?'现在'+gate.message+'。':'现在三条线可运行，今日已发 '+gate.usedToday+'/'+gate.cap+'。'})()}</p>
    <label className="qj-switch-row"><span className="qj-switch-row-label">自动更新主页短语</span><input type="checkbox" className="ui-switch" checked={phraseDeck.enabled} onChange={e=>setPhraseSettings({enabled:e.target.checked})}/></label>
    {phraseDeck.enabled&&<div className="pulse-phrase-settings">
      <div className="qj-field-row"><span className="qj-field-row-label">换批间隔</span>
      <SoftSelect ariaLabel="主页短语换批间隔" value={String(phraseDeck.refreshDays)}
        options={HOME_PHRASE_REFRESH_DAYS.map(days=>({value:String(days),label:'每 '+days+' 天换一批'}))}
        onChange={days=>setPhraseSettings({refreshDays:Number(days)})}/></div>
      <p>每批 6–12 条，每两小时本地换一句，不消耗 Token。生成新一批时使用当前助手模型。</p>
    </div>}
    {error&&<p role="alert">{error}</p>}
  </div>
}
