import { useChatDisplay } from './ChatDisplay'
import { saveChatDisplay } from './chatDisplayPrefs.mjs'
import { SoftSelect } from './SoftSelect'
import './ToolsSettings.css'
export function SettingsTools(){
 const prefs=useChatDisplay()
 return <div className="qj-autonomy-settings">
   <section aria-label="聊天工具权限" className="qj-autonomy-group">
     <h3>聊天工具</h3>
     {prefs.toolsEnabled&&<div className="qj-autonomy-row"><span>聊天工具挂载</span><SoftSelect ariaLabel="聊天工具挂载" value={prefs.toolMountMode}
       options={[{value:'adaptive',label:'按需挂载'},{value:'full',label:'完整挂载'}]} onChange={v=>saveChatDisplay({...prefs,toolMountMode:v==='full'?'full':'adaptive'})}/></div>}
     <div className="qj-autonomy-row"><span>最大调用轮数</span><SoftSelect ariaLabel="最大调用轮数" value={String(prefs.toolRoundLimit)} options={[5,10,15,20,30].map(n=>({value:String(n),label:n+' 轮'}))} onChange={v=>saveChatDisplay({...prefs,toolRoundLimit:v==='5'?5:v==='15'?15:v==='20'?20:v==='30'?30:10})}/></div>
   </section>
 </div>
}

