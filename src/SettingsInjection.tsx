import {useEffect,useId,useRef,useState} from 'react'
import {createPortal} from 'react-dom'
import {loadChatInjection,saveChatInjection,type ChatInjectionPrefs} from './chatInjectionPrefs.mjs'
import {buildTimeContext} from './timeContext.mjs'
import {canReadLocationAddress,cleanLocationText,matchingLocationPlace,MAX_LABEL_ACCURACY,readCurrentLocation,readCurrentLocationAddress,type LocationPoint,type SavedPlace} from './chatLocation.mjs'
import {SoftSelect} from './SoftSelect'
import './SettingsInjection.css'

const ZONES=['Asia/Shanghai','Asia/Hong_Kong','Asia/Taipei','Asia/Tokyo','Asia/Seoul','Asia/Singapore','Europe/London','Europe/Paris','America/New_York','America/Los_Angeles','UTC']
function isTimeZone(value:string){
  try{new Intl.DateTimeFormat('en-US',{timeZone:value});return true}catch{return false}
}
export function SettingsInjection({assistantId,legacyZone,drafts,slots}:{
  assistantId:string;legacyZone:string;drafts:Map<string,ChatInjectionPrefs>
  // 聊天展示页按顾惟行目给挂载点：注入时间/时区/注入值/聊天间隔时长/城市/地点
  // 各 portal 到对应行（仍属本表单草稿/保存流程），没给则就地渲染。
  slots?:Record<string,HTMLElement|null>
}){
  const [saved,setSaved]=useState(()=>loadChatInjection(assistantId,legacyZone))
  const [form,setForm]=useState(()=>drafts.get(assistantId)??saved)
  const [notice,setNotice]=useState('')
  const [error,setError]=useState('')
  const [now,setNow]=useState(()=>Date.now())
  const zoneId=useId(), labelId=useId()
  const [fix,setFix]=useState<LocationPoint|null>(null)
  const [locationStatus,setLocationStatus]=useState('')
  const [reading,setReading]=useState(false)
  const readingRef=useRef(false)
  const alive=useRef(true)
  useEffect(()=>{alive.current=true;return ()=>{alive.current=false}},[])
  const validZone=isTimeZone(form.timeZone.trim())
  const dirty=Boolean(fix&&form.locationEnabled)||JSON.stringify(form)!==JSON.stringify(saved)
  const preview=buildTimeContext(now,validZone?form.timeZone.trim():saved.timeZone)
  useEffect(()=>{
    const timer=window.setInterval(()=>setNow(Date.now()),30000)
    return ()=>window.clearInterval(timer)
  },[])
  function patch(value:Partial<ChatInjectionPrefs>){
    const next={...(drafts.get(assistantId)??form),...value}
    drafts.set(assistantId,next)
    setForm(next);setNotice('');setError('')
  }
  function update<K extends keyof ChatInjectionPrefs>(key:K,value:ChatInjectionPrefs[K]){
    patch({[key]:value})
  }
  function selectPlace(place:SavedPlace){
    setFix(null)
    patch({locationLabel:place.label,locationAddress:place.address,locationIncludeAddress:false})
    setLocationStatus('已选择「'+place.label+'」，保存后用于聊天。')
  }
  async function locate(){
    if(readingRef.current)return
    readingRef.current=true;setReading(true);setLocationStatus('正在读取当前位置…')
    try{
      const point=await readCurrentLocation()
      if(!alive.current)return
      const current=drafts.get(assistantId)??form
      const matched=matchingLocationPlace(point,current.locationPlaces)
      if(matched){
        setFix(point)
        patch({locationEnabled:true,locationLabel:matched.label,locationAddress:matched.address,locationIncludeAddress:false})
        setLocationStatus('定位匹配「'+matched.label+'」，保存后用于聊天。')
      }else{
        setFix(point)
        const hadSavedPlace=current.locationPlaces.some(place=>place.label===current.locationLabel)
        patch({locationEnabled:true,locationIncludeAddress:false,...(hadSavedPlace?{locationLabel:'',locationAddress:''}:{})})
        setLocationStatus(point.accuracy>MAX_LABEL_ACCURACY?'定位范围较大，不能自动匹配；请手填标签和地址。':'已定位，可将此处保存为「家中」「公司」等地点。')
      }
    }catch(error){if(alive.current)setLocationStatus(error instanceof Error?error.message:'无法取得当前位置。')}
    finally{readingRef.current=false;if(alive.current)setReading(false)}
  }
  async function readAddress(){
    if(readingRef.current||!fix)return
    readingRef.current=true;setReading(true);setLocationStatus('正在向系统查询地址…')
    try{
      const address=await readCurrentLocationAddress(fix)
      if(!alive.current)return
      if(address){
        patch({locationAddress:address,locationIncludeAddress:false})
        setLocationStatus('已填入系统估算的地址，请核对后保存。')
      }else setLocationStatus('系统未返回地址，可手填地址。')
    }catch(error){if(alive.current)setLocationStatus(error instanceof Error?error.message:'地址读取失败，可手填。')}
    finally{readingRef.current=false;if(alive.current)setReading(false)}
  }
  function save(event:React.FormEvent<HTMLFormElement>){
    event.preventDefault()
    if(!validZone){setError('请输入有效的 IANA 时区，例如 Asia/Shanghai。');return}
    const label=cleanLocationText(form.locationLabel,48)
    const address=cleanLocationText(form.locationAddress,160)
    if(form.locationEnabled&&!label){setError('请填写地点标签，或先关闭地点注入。');return}
    let places=form.locationPlaces
    if(form.locationEnabled&&fix&&fix.accuracy<=MAX_LABEL_ACCURACY){
      const matched=matchingLocationPlace(fix,places)
      places=[{...(matched?.label===label?matched:fix),label,address},...places.filter(place=>place.label!==label)].slice(0,16)
    }else if(form.locationEnabled&&label){
      places=places.map(place=>place.label===label?{...place,address}:place)
    }
    try{
      const value=saveChatInjection(assistantId,{...form,locationLabel:label,locationAddress:address,locationPlaces:places})
      drafts.delete(assistantId);setFix(null);setSaved(value);setForm(value);setNotice('已保存');setError('');setLocationStatus('')
    }catch{setError('未能保存，请检查本机存储后重试。');setNotice('')}
  }
  const weatherStatus=!form.weatherCity.trim()?'未启用':form.weatherCity.trim()===saved.weatherCity?'已启用':'待保存'
  const timeCheck=<label className="chat-display-option injection-check">
      <input type="checkbox" aria-label="注入时间" checked={form.timeEnabled} onChange={e=>update('timeEnabled',e.target.checked)}/><span>注入时间</span>
    </label>
  const gapCheck=<label className="chat-display-option injection-check">
      <input type="checkbox" aria-label="聊天间隔时长" checked={form.lastChatEnabled} onChange={e=>update('lastChatEnabled',e.target.checked)}/><span>聊天间隔时长</span>
    </label>
  const placeCheck=<label className="chat-display-option injection-check">
      <input type="checkbox" aria-label="地点" checked={form.locationEnabled} onChange={e=>update('locationEnabled',e.target.checked)}/><span>地点</span>
    </label>
  const zoneField=<div className="injection-row injection-field chat-display-select">
      <label htmlFor={zoneId}>时区</label>
      <SoftSelect ariaLabel="时区" value={form.timeZone}
        options={[...new Set([form.timeZone,...ZONES])].map(z=>({value:z,label:z}))}
        onChange={value=>update('timeZone',value)}/>
    </div>
  const valueRow=<small className="injection-note injection-value">{validZone?preview.date+' '+preview.time+' ('+preview.utcOffset+')':'请输入有效的 IANA 时区'}</small>
  const cityField=<label className="injection-row injection-field injection-weather chat-display-select">
      <span>城市</span><input aria-label="城市" value={form.weatherCity} maxLength={80} onChange={e=>update('weatherCity',e.target.value)} placeholder="留空关闭天气"/>
      <small>{weatherStatus}</small>
    </label>
  const portal=(node:React.ReactNode,name:string)=>slots?.[name]?createPortal(node,slots[name]!):node
  return <form className="settings-chat-injection" aria-label="信息注入" onSubmit={save}>
    {portal(timeCheck,'timeCheck')}
    {portal(zoneField,'zone')}
    {portal(valueRow,'value')}
    {portal(gapCheck,'gapCheck')}
    {portal(cityField,'city')}
    {portal(placeCheck,'placeCheck')}
    <div className="injection-location-layout">
      <div className="injection-row injection-location">
        <span>地点详情</span>
        <button className="qj-action" type="button" disabled={reading} onClick={()=>void locate()}>读取当前位置</button>
        <button className="settings-injection-save" type="submit" disabled={!dirty||reading}>保存</button>
      </div>
    </div>
    {form.locationEnabled&&<>
      {form.locationPlaces.length>0&&<div className="injection-row injection-field">
        <span>已保存地点</span><SoftSelect ariaLabel="已保存地点" value={form.locationLabel} options={form.locationPlaces.map(place=>({value:place.label,label:place.label}))}
          onChange={label=>{const place=form.locationPlaces.find(item=>item.label===label);if(place)selectPlace(place)}}/>
      </div>}
      <div className="injection-row injection-field">
        <label htmlFor={labelId}>地点标签</label>
        <div className="settings-preset-field" data-soft-select-anchor="">
          <input id={labelId} aria-label="地点标签" value={form.locationLabel} maxLength={48}
            onChange={e=>patch({locationLabel:e.target.value,locationIncludeAddress:false})} placeholder="例如：家中、公司"/>
          <SoftSelect iconOnly ariaLabel="选择常用地点标签" value={form.locationLabel}
            options={['家中','公司'].map(label=>({value:label,label}))}
            onChange={value=>patch({locationLabel:value,locationIncludeAddress:false})}/>
        </div>
      </div>
      <div className="injection-location-layout">
        <div className="injection-row injection-field injection-address">
          <label htmlFor={labelId+'-address'}>地址</label><input id={labelId+'-address'} aria-label="地点地址" maxLength={160} value={form.locationAddress}
            onChange={e=>update('locationAddress',e.target.value)} placeholder="选填，可只填大致区域"/>
          {fix&&canReadLocationAddress()&&<button type="button" className="qj-action" disabled={reading} onClick={()=>void readAddress()}>读取系统地址</button>}
        </div>
      </div>
      <label className="chat-display-option injection-check">
        <input type="checkbox" aria-label="同时注入地址" checked={form.locationIncludeAddress} disabled={!form.locationEnabled||!form.locationAddress.trim()}
          onChange={e=>update('locationIncludeAddress',e.target.checked)}/><span>同时注入地址</span>
      </label>
      <small className="injection-note">点击才定位。只将保存的标签发送给助手；开启「同时注入地址」才会发送地址，不发送坐标。</small>
    </>}
    {locationStatus&&<small className="injection-note" role="status">{locationStatus}</small>}
    {error?<small className="injection-note" role="alert">{error}</small>:notice?<small className="injection-note" role="status">{notice}</small>:dirty?<small className="injection-note">有未保存的修改</small>:null}
  </form>
}
