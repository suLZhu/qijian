import { useState } from 'react'
import { useChatDisplay } from './ChatDisplay'
import { saveChatDisplay } from './chatDisplayPrefs.mjs'
import { SoftSelect } from './SoftSelect'
import { AppLockSettings } from './AppLockSettings'
import { appLockStatus } from './appLock.mjs'
import type {ReactNode} from 'react'
import './ToolsSettings.css'
export function SettingsTools(){
 const prefs=useChatDisplay()
 return <div className="qj-autonomy-settings">
   <section aria-label="聊天工具权限" className="qj-autonomy-group">
     <h3>聊天工具</h3>
     <label className="qj-autonomy-row"><span>工具调用</span><input type="checkbox" aria-label="工具调用" checked={prefs.toolsEnabled} onChange={e=>saveChatDisplay({...prefs,toolsEnabled:e.target.checked})}/></label>
     <div className="qj-autonomy-row"><span>最大调用轮数</span><SoftSelect ariaLabel="最大调用轮数" value={String(prefs.toolRoundLimit)} options={[5,10,15,20].map(n=>({value:String(n),label:n+' 轮'}))} onChange={v=>saveChatDisplay({...prefs,toolRoundLimit:v==='5'?5:v==='15'?15:v==='20'?20:10})}/></div>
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
