import { useState } from 'react'
import { useChatDisplay } from './ChatDisplay'
import { saveChatDisplay } from './chatDisplayPrefs.mjs'
import { SoftSelect } from './SoftSelect'
import type {ReactNode} from 'react'
import './ToolsSettings.css'
export function SettingsTools(){
 const prefs=useChatDisplay()
 return <div className="qj-autonomy-settings">
   <section aria-label="聊天工具权限" className="qj-autonomy-group">
     <h3>聊天工具</h3>
     <label className="qj-autonomy-row"><span>工具调用</span><input type="checkbox" aria-label="工具调用" checked={prefs.toolsEnabled} onChange={e=>saveChatDisplay({...prefs,toolsEnabled:e.target.checked})}/></label>
     {prefs.toolsEnabled&&<div className="qj-autonomy-row"><span>聊天工具挂载</span><SoftSelect ariaLabel="聊天工具挂载" value={prefs.toolMountMode}
       options={[{value:'adaptive',label:'按需挂载'},{value:'full',label:'完整挂载'}]} onChange={v=>saveChatDisplay({...prefs,toolMountMode:v==='full'?'full':'adaptive'})}/></div>}
     <div className="qj-autonomy-row"><span>最大调用轮数</span><SoftSelect ariaLabel="最大调用轮数" value={String(prefs.toolRoundLimit)} options={[5,10,15,20,30].map(n=>({value:String(n),label:n+' 轮'}))} onChange={v=>saveChatDisplay({...prefs,toolRoundLimit:v==='5'?5:v==='15'?15:v==='20'?20:v==='30'?30:10})}/></div>
   </section>
 </div>
}

export function ReservedAutonomy({renderExisting,defaultOpen=false}:{renderExisting?:()=>ReactNode;defaultOpen?:boolean}){
 const [managing,setManaging]=useState(defaultOpen)
 return <section className="qj-autonomy-reserved" aria-label="自主生活">
   <p>此处预留自主生活入口。进入这里不会开启自动感知或更改已有设置。</p>
   {renderExisting&&<><button type="button" className="qj-autonomy-reserved-action" aria-expanded={managing} onClick={()=>setManaging(v=>!v)}>{managing?'收起已有设置':'查看已有设置'}</button>
     {managing&&<div className="qj-autonomy-existing">{renderExisting()}</div>}</>}
 </section>
}
