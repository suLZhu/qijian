// 216 情绪看板退役：巡检/自主生活设置控件从看板页抽出，入口只剩
// 设置 → 生活日常 → 自主生活（App.tsx 渲染处，内容直接呈现）。
import {useEffect,useState} from 'react'
import {autonomyGateState,configurePulse,PULSE_EVENT,readPulse} from './autonomyPulse.mjs'
import {configuredTimeZone} from './chatInjectionPrefs.mjs'
import {LIFE_EVENT,readLife,setFollowupPrefs} from './autonomyLife.mjs'
import {configureHomePhraseDeck,PULSE_SURFACE_EVENT,readPulseSurface} from './pulseSurfaces.mjs'
import {HOME_PHRASE_REFRESH_DAYS,normalizeHomePhrases,type HomePhraseDeck} from './homePhrases.mjs'
import {SoftSelect} from './SoftSelect'
import {TimeSelect} from './TimeSelect'
import './PulseControls.css'
import {ordinaryRestoreWriteError} from './restoreWriteGate.mjs'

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
    const key='qijian.followup.maxTimes.'+person
    if(on){
      let restore=2
      try{const saved=Number(localStorage.getItem(key));if(saved>0)restore=Math.min(10,saved)}catch{}
      const saved=setFollowupPrefs(person,{maxTimes:restore})
      if(saved)setFollowupMax(saved.maxTimes);else setError('未能保存追问设置，请重试。')
    }else{
      try{if(followupMax>0&&!ordinaryRestoreWriteError(localStorage))localStorage.setItem(key,String(followupMax))}catch{}
      const saved=setFollowupPrefs(person,{maxTimes:0})
      if(saved)setFollowupMax(saved.maxTimes);else setError('未能保存追问设置，请重试。')
    }
  }
  const [error,setError]=useState('')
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
  function configure(patch:{enabled?:boolean;allowMessages?:boolean;allowCalls?:boolean;quietStart?:string;quietEnd?:string;dailyMessageCap?:number}){
    try{
      const stored=configurePulse(person,patch)
      setError(Object.entries(patch).every(([key,value])=>stored[key as keyof typeof patch]===value)?'':'未能保存自主生活设置，请重试。')
    }catch{setError('未能保存自主生活设置，请重试。')}
  }
  return <div className="pulse-controls">
    <label className="qj-switch-row"><span className="qj-switch-row-label">自主生活</span><input type="checkbox" className="ui-switch" checked={pulse.enabled} onChange={e=>configure({enabled:e.target.checked})}/></label>
    <label className="qj-switch-row"><span className="qj-switch-row-label">允许主动发消息</span><input type="checkbox" className="ui-switch" checked={pulse.allowMessages} onChange={e=>configure({allowMessages:e.target.checked})}/></label>
    <label className="qj-switch-row"><span className="qj-switch-row-label">追问</span><input type="checkbox" className="ui-switch" checked={followupMax>0} onChange={e=>toggleFollowup(e.target.checked)}/></label>
    <label className="qj-switch-row"><span className="qj-switch-row-label">允许应用内模拟来电</span><input type="checkbox" className="ui-switch" checked={pulse.allowCalls} onChange={e=>configure({allowCalls:e.target.checked})}/></label>
    <p>情绪分数仅供参考。巡检时可能调用当前助手模型，即使最后没有发消息也可能消耗 Token。</p>
    <div className="qj-field-row"><span className="qj-field-row-label">免打扰开始</span><TimeSelect label="免打扰开始" value={pulse.quietStart} onChange={quietStart=>configure({quietStart})}/></div>
    <div className="qj-field-row"><span className="qj-field-row-label">免打扰结束</span><TimeSelect label="免打扰结束" value={pulse.quietEnd} onChange={quietEnd=>configure({quietEnd})}/></div>
    <label className="qj-field-row"><span className="qj-field-row-label">每日主动消息上限</span><input type="number" min={0} max={200} value={pulse.dailyMessageCap??30} onChange={e=>configure({dailyMessageCap:Number(e.target.value)})}/></label>
    <p>边界由你划，闸内他自己定闹钟、自己探索、自己查岗。免打扰起止相同表示不免打扰。</p>
    <p>总开关关、免打扰时段内、或今日主动消息达上限时，工作流、追问、查岗全部暂停（上限填 0 就是一条都不发）；「允许主动发消息」关时工作流、追问、每日闹钟同样暂缓，不只拦随机主动消息。{(()=>{const gate=autonomyGateState(pulse,{timeZone:configuredTimeZone(person)});return gate.allowed?'现在三条线可运行，今日已发 '+gate.usedToday+'/'+gate.cap+'。':'现在被拦：'+gate.message+'。'})()}</p>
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
