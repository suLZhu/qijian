import {useEffect,useId,useRef,useState} from 'react'
import {createPortal} from 'react-dom'
import {loadChatInjection,saveChatInjection,type ChatInjectionPrefs} from './chatInjectionPrefs.mjs'
import {buildTimeContext} from './timeContext.mjs'
import {cleanLocationText,matchingLocationPlace,MAX_LABEL_ACCURACY,readCurrentLocation,type LocationPoint} from './chatLocation.mjs'
import {SoftSelect} from './SoftSelect'
import './SettingsInjection.css'

const ZONES=['Asia/Shanghai','Asia/Hong_Kong','Asia/Taipei','Asia/Tokyo','Asia/Seoul','Asia/Singapore','Europe/London','Europe/Paris','America/New_York','America/Los_Angeles','UTC']
function isTimeZone(value:string){
  try{new Intl.DateTimeFormat('en-US',{timeZone:value});return true}catch{return false}
}
// 189 顾惟：聊天展示底部不再有信息注入段，行目都在上方分组里，改动自动保存。
export function SettingsInjection({assistantId,legacyZone,drafts,slots}:{
  assistantId:string;legacyZone:string;drafts:Map<string,ChatInjectionPrefs>
  // 聊天展示页按顾惟行目给挂载点：注入时间/聊天间隔时长/定位/城市/时区/注入值
  slots?:Record<string,HTMLElement|null>
}){
  const [saved,setSaved]=useState(()=>loadChatInjection(assistantId,legacyZone))
  const [form,setForm]=useState(()=>drafts.get(assistantId)??saved)
  const [error,setError]=useState('')
  const [now,setNow]=useState(()=>Date.now())
  const zoneId=useId()
  const [fix,setFix]=useState<LocationPoint|null>(null)
  const [locationStatus,setLocationStatus]=useState('')
  const readingRef=useRef(false)
  const alive=useRef(true)
  useEffect(()=>{alive.current=true;return ()=>{alive.current=false}},[])
  const validZone=isTimeZone(form.timeZone.trim())
  const preview=buildTimeContext(now,validZone?form.timeZone.trim():saved.timeZone)
  useEffect(()=>{
    const timer=window.setInterval(()=>setNow(Date.now()),30000)
    return ()=>window.clearInterval(timer)
  },[])
  function persist(next:ChatInjectionPrefs,point:LocationPoint|null){
    if(!isTimeZone(next.timeZone.trim()))return
    const label=cleanLocationText(next.locationLabel,48)
    const address=cleanLocationText(next.locationAddress,160)
    if(next.locationEnabled&&!label)return
    let places=next.locationPlaces
    if(next.locationEnabled&&point&&point.accuracy<=MAX_LABEL_ACCURACY){
      const matched=matchingLocationPlace(point,places)
      places=[{...(matched?.label===label?matched:point),label,address},...places.filter(place=>place.label!==label)].slice(0,16)
    }
    const value=saveChatInjection(assistantId,{...next,locationLabel:label,locationAddress:address,locationPlaces:places})
    setSaved(value)
    drafts.set(assistantId,{...next,locationPlaces:places})
  }
  function patch(value:Partial<ChatInjectionPrefs>,point:LocationPoint|null=fix){
    const next={...(drafts.get(assistantId)??form),...value}
    drafts.set(assistantId,next)
    setForm(next);setError('')
    try{persist(next,point)}catch{setError('未能保存，请检查本机存储后重试。')}
  }
  function update<K extends keyof ChatInjectionPrefs>(key:K,value:ChatInjectionPrefs[K]){
    patch({[key]:value})
  }
  async function locate(){
    if(readingRef.current)return
    readingRef.current=true;setLocationStatus('正在读取当前位置…')
    try{
      const point=await readCurrentLocation()
      if(!alive.current)return
      const current=drafts.get(assistantId)??form
      const matched=matchingLocationPlace(point,current.locationPlaces)
      setFix(point)
      if(matched){
        patch({locationEnabled:true,locationLabel:matched.label,locationAddress:matched.address,locationIncludeAddress:false},point)
        setLocationStatus('定位匹配「'+matched.label+'」')
      }else{
        const hadSavedPlace=current.locationPlaces.some(place=>place.label===current.locationLabel)
        const label=!hadSavedPlace&&current.locationLabel.trim()?current.locationLabel:'当前位置'
        patch({locationEnabled:true,locationLabel:label,locationIncludeAddress:false,...(hadSavedPlace?{locationAddress:''}:{})},point)
        setLocationStatus(point.accuracy>MAX_LABEL_ACCURACY?'已定位（范围较大）':'已定位')
      }
    }catch(error){if(alive.current)setLocationStatus(error instanceof Error?error.message:'无法取得当前位置。')}
    finally{readingRef.current=false}
  }
  const weatherStatus=!form.weatherCity.trim()?'未启用':'已启用'
  const timeCheck=<label className="chat-display-option injection-check">
      <input type="checkbox" aria-label="注入时间" checked={form.timeEnabled} onChange={e=>update('timeEnabled',e.target.checked)}/><span>注入时间</span>
    </label>
  const gapCheck=<label className="chat-display-option injection-check">
      <input type="checkbox" aria-label="聊天间隔时长" checked={form.lastChatEnabled} onChange={e=>update('lastChatEnabled',e.target.checked)}/><span>聊天间隔时长</span>
    </label>
  // 地点改名定位，点击开启即读手机定位（弹系统定位权限）。
  const placeCheck=<label className="chat-display-option injection-check">
      <input type="checkbox" aria-label="定位" checked={form.locationEnabled} onChange={e=>{
        if(e.target.checked){update('locationEnabled',true);void locate()}
        else update('locationEnabled',false)
      }}/><span>定位</span>
    </label>
  const zoneField=<div className="injection-row injection-field chat-display-select">
      <label htmlFor={zoneId}>时区</label>
      <SoftSelect ariaLabel="时区" value={form.timeZone}
        options={[...new Set([form.timeZone,...ZONES])].map(z=>({value:z,label:z}))}
        onChange={value=>update('timeZone',value)}/>
    </div>
  const valueRow=<small className="injection-note injection-value">{validZone?preview.date+' '+preview.time+' ('+preview.utcOffset+')':'请输入有效的 IANA 时区'}</small>
  const cityField=<label className="injection-row injection-field injection-weather chat-display-select">
      <span>城市</span><small>{weatherStatus}</small>
      <input aria-label="城市" value={form.weatherCity} maxLength={80} onChange={e=>update('weatherCity',e.target.value)} placeholder="—" title="留空关闭天气"/>
    </label>
  const portal=(node:React.ReactNode,name:string)=>slots?.[name]?createPortal(node,slots[name]!):node
  return <form className="settings-chat-injection" aria-label="信息注入" onSubmit={e=>e.preventDefault()}>
    {portal(timeCheck,'timeCheck')}
    {portal(zoneField,'zone')}
    {portal(valueRow,'value')}
    {portal(gapCheck,'gapCheck')}
    {portal(cityField,'city')}
    {portal(placeCheck,'placeCheck')}
    {locationStatus&&<small className="injection-note" role="status">{locationStatus}</small>}
    {error&&<small className="injection-note" role="alert">{error}</small>}
  </form>
}
