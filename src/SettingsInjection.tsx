import {useEffect,useId,useState} from 'react'
import {loadChatInjection,saveChatInjection,type ChatInjectionPrefs} from './chatInjectionPrefs.mjs'
import {buildTimeContext} from './timeContext.mjs'
import './SettingsInjection.css'

const ZONES=['Asia/Shanghai','Asia/Hong_Kong','Asia/Taipei','Asia/Tokyo','Asia/Seoul','Asia/Singapore','Europe/London','Europe/Paris','America/New_York','America/Los_Angeles','UTC']
function isTimeZone(value:string){
  try{new Intl.DateTimeFormat('en-US',{timeZone:value});return true}catch{return false}
}
export function SettingsInjection({assistantId,legacyZone,drafts}:{
  assistantId:string;legacyZone:string;drafts:Map<string,ChatInjectionPrefs>
}){
  const [saved,setSaved]=useState(()=>loadChatInjection(assistantId,legacyZone))
  const [form,setForm]=useState(()=>drafts.get(assistantId)??saved)
  const [notice,setNotice]=useState('')
  const [error,setError]=useState('')
  const [now,setNow]=useState(()=>Date.now())
  const zoneId=useId()
  const validZone=isTimeZone(form.timeZone.trim())
  const dirty=(Object.keys(form) as (keyof ChatInjectionPrefs)[]).some(k=>form[k]!==saved[k])
  const preview=buildTimeContext(now,validZone?form.timeZone.trim():saved.timeZone)
  useEffect(()=>{
    const timer=window.setInterval(()=>setNow(Date.now()),30000)
    return ()=>window.clearInterval(timer)
  },[])
  function update<K extends keyof ChatInjectionPrefs>(key:K,value:ChatInjectionPrefs[K]){
    // Read the latest draft so rapid changes never discard another field.
    const next={...(drafts.get(assistantId)??form),[key]:value}
    drafts.set(assistantId,next)
    setForm(next);setNotice('');setError('')
  }
  function save(event:React.FormEvent<HTMLFormElement>){
    event.preventDefault()
    if(!validZone){setError('请输入有效的 IANA 时区，例如 Asia/Shanghai。');return}
    try{
      const value=saveChatInjection(assistantId,form)
      drafts.delete(assistantId);setSaved(value);setForm(value);setNotice('已保存');setError('')
    }catch{setError('未能保存，请检查本机存储后重试。');setNotice('')}
  }
  const weatherStatus=!form.weatherCity.trim()?'未启用':form.weatherCity.trim()===saved.weatherCity?'已启用':'待保存'
  return <form className="settings-chat-injection" aria-label="信息注入" onSubmit={save}>
    <label className="injection-row injection-check">
      <span>注入当前时间</span><input type="checkbox" checked={form.timeEnabled} onChange={e=>update('timeEnabled',e.target.checked)}/>
    </label>
    <label className="injection-row injection-field">
      <span>时区</span><input list={zoneId} value={form.timeZone} placeholder="如 Asia/Shanghai" aria-label="IANA 时区" aria-invalid={!validZone} onChange={e=>update('timeZone',e.target.value)}/>
      <datalist id={zoneId}>{ZONES.map(z=><option key={z} value={z}/>)}</datalist>
    </label>
    <small className="injection-note">{validZone?preview.date+' · '+preview.time+'（'+preview.utcOffset+'）':'请输入有效的 IANA 时区'}</small>
    <label className="injection-row injection-check">
      <span>注入距上次聊天的时长</span><input type="checkbox" checked={form.lastChatEnabled} onChange={e=>update('lastChatEnabled',e.target.checked)}/>
    </label>
    <label className="injection-row injection-field injection-weather">
      <span>天气城市</span><input aria-label="天气城市" value={form.weatherCity} maxLength={80} onChange={e=>update('weatherCity',e.target.value)} placeholder="留空关闭天气"/>
      <small>{weatherStatus}</small>
    </label>
    <div className={'injection-row injection-location'+(form.locationEnabled?' has-label':'')}>
      <label className="injection-location-toggle"><input type="checkbox" aria-label="注入手填地点标签" checked={form.locationEnabled} onChange={e=>update('locationEnabled',e.target.checked)}/><span>手填地点标签</span></label>
      {form.locationEnabled&&<input aria-label="地点标签" value={form.locationLabel} maxLength={48} onChange={e=>update('locationLabel',e.target.value)} placeholder="例如：家里、公司"/>}
      <button className="settings-injection-save" type="submit" disabled={!dirty}>保存</button>
    </div>
    {form.locationEnabled&&<small className="injection-note">仅发送已保存的手填标签，不读取设备位置。</small>}
    {error?<small className="injection-note" role="alert">{error}</small>:notice?<small className="injection-note" role="status">{notice}</small>:dirty?<small className="injection-note">有未保存的修改</small>:null}
  </form>
}
