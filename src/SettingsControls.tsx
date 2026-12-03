import { useState } from 'react'
import { useChatDisplay } from './ChatDisplay'
import { saveChatDisplay } from './chatDisplayPrefs.mjs'
import { SoftSelect } from './SoftSelect'
import { AppLockSettings } from './AppLockSettings'
import { appLockStatus } from './appLock.mjs'
import { IconChevronRight,IconClock,IconShield,IconSparkles } from './icons'
import type {ReactNode} from 'react'
import './ToolsSettings.css'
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
export type ToolsSubpage='定时任务'|'自主生活'|'应用锁'
const TASK_ENTRIES=[
 {label:'定时任务',Icon:IconClock},
 {label:'自主生活',Icon:IconSparkles},
 {label:'应用锁',Icon:IconShield},
] as const
export function SettingsTools({onOpen}:{onOpen?:(page:ToolsSubpage)=>void}){
 const prefs=useChatDisplay()
 return <div className="qj-autonomy-settings">
   <section aria-label="聊天工具权限" className="qj-autonomy-group">
     <h3>聊天工具</h3>
     <label className="qj-autonomy-row"><span>工具调用</span><input type="checkbox" aria-label="工具调用" checked={prefs.toolsEnabled} onChange={e=>saveChatDisplay({...prefs,toolsEnabled:e.target.checked})}/></label>
     <div className="qj-autonomy-row"><span>最大调用轮数</span><SoftSelect ariaLabel="最大调用轮数" value={String(prefs.toolRoundLimit)} options={[5,10,15,20].map(n=>({value:String(n),label:n+' 轮'}))} onChange={v=>saveChatDisplay({...prefs,toolRoundLimit:v==='5'?5:v==='15'?15:v==='20'?20:10})}/></div>
   </section>
   <section aria-label="自主与权限入口" className="qj-autonomy-group">
     {TASK_ENTRIES.map(({label,Icon})=><button type="button" className="qj-autonomy-row qj-autonomy-entry" key={label} onClick={()=>onOpen?.(label)}><Icon size={16}/><span>{label}</span><IconChevronRight size={14}/></button>)}
   </section>
 </div>
}

/** New entry is structural only. Existing users can still access and undo
 * their previously configured lock; merely visiting never touches its service. */
export function ReservedAppLock(){
 const [managing,setManaging]=useState(false)
 const [existing]=useState(()=>{const status=appLockStatus();return !!(status?.hasPin||status?.locked)})
 if(managing&&existing)return <AppLockSettings/>
 return <section className="qj-autonomy-reserved" aria-label="应用锁">
   <p>此处预留应用锁入口，暂不新增锁屏或联动。</p>
   {existing&&<button type="button" className="qj-autonomy-reserved-action" onClick={()=>setManaging(true)}>管理已有应用锁</button>}
 </section>
}

export function ReservedAutonomy({renderExisting}:{renderExisting?:()=>ReactNode}){
 const [managing,setManaging]=useState(false)
 return <section className="qj-autonomy-reserved" aria-label="自主生活">
   <p>此处预留自主生活入口。进入这里不会开启自动感知或更改已有设置。</p>
   {renderExisting&&<><button type="button" className="qj-autonomy-reserved-action" aria-expanded={managing} onClick={()=>setManaging(v=>!v)}>{managing?'收起已有设置':'查看已有设置'}</button>
     {managing&&<div className="qj-autonomy-existing">{renderExisting()}</div>}</>}
 </section>
}
