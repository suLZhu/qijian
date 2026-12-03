import { useEffect } from 'react'
import { pushBackHandler } from './backStack.mjs'
import { useState } from 'react'
import { useChatDisplay } from './ChatDisplay'
import { saveChatDisplay } from './chatDisplayPrefs.mjs'
import { SoftSelect } from './SoftSelect'
import { AppLockSettings } from './AppLockSettings'
export function SettingsInjection(){
 const prefs=useChatDisplay()
 const [city,setCity]=useState(prefs.weatherCity)
 const [location,setLocation]=useState(prefs.locationLabel)
 const [notice,setNotice]=useState('')
 return <div className="settings-form settings-chat-injection">
  <label className="settings-form-switch"><input type="checkbox" checked={prefs.timeEnabled} onChange={e=>saveChatDisplay({...prefs,timeEnabled:e.target.checked})}/>注入当前时间</label>
  <label className="settings-form-switch"><input type="checkbox" checked={prefs.lastChatEnabled} onChange={e=>saveChatDisplay({...prefs,lastChatEnabled:e.target.checked})}/>注入距上次聊天的时长</label>
  <form onSubmit={e=>{e.preventDefault();saveChatDisplay({...prefs,weatherCity:city,locationLabel:location});setNotice('已保存')}}>
   <label>天气城市<input value={city} maxLength={80} onChange={e=>{setCity(e.target.value);setNotice('')}} placeholder="留空关闭天气"/></label>
   <label className="settings-form-switch"><input type="checkbox" checked={prefs.locationEnabled} onChange={e=>saveChatDisplay({...prefs,locationEnabled:e.target.checked})}/>注入手填地点标签</label>
   {prefs.locationEnabled&&<><label>地点标签<input value={location} maxLength={48} onChange={e=>{setLocation(e.target.value);setNotice('')}} placeholder="例如：家里、公司"/></label>
    <small className="settings-inline-note">开启后，你保存的标签会随聊天请求发给模型。不读取设备位置，也不需要定位权限。</small></>}
   <button className="settings-injection-save" type="submit">保存</button>
   {notice&&<small role="status">{notice}</small>}
  </form>
 </div>
}
export function SettingsTools(){
 const prefs=useChatDisplay()
 const [lockOpen,setLockOpen]=useState(false)
 useEffect(()=>lockOpen?pushBackHandler(()=>{setLockOpen(false);return true}):undefined,[lockOpen])
 if(lockOpen)return <AppLockSettings/>
 return <div className="settings-form"><label className="settings-form-switch"><input type="checkbox" checked={prefs.toolsEnabled} onChange={e=>saveChatDisplay({...prefs,toolsEnabled:e.target.checked})}/> 聊天工具</label><div className="settings-form-row"><span className="settings-nowrap">连续工具调用最大轮数</span><SoftSelect value={String(prefs.toolRoundLimit)} options={[5,10,15,20].map(n=>({value:String(n),label:n+' 轮'}))} onChange={v=>saveChatDisplay({...prefs,toolRoundLimit:v==='5'?5:v==='15'?15:v==='20'?20:10})}/></div><button type="button" className="qj-row" onClick={()=>setLockOpen(true)}><span>应用锁</span><i>›</i></button></div>
}
