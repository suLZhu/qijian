import {useEffect,useState} from 'react'
import {isLocalMode} from './apiBase.mjs'
import {fetchAutoOrganize,saveAutoOrganize} from './memoryGovernance'
import {LOCAL_MEMORY_RULES_CHANGED,readLocalAuto,writeLocalAuto} from './memoryLocalOrganize.mjs'
import './MemoryAutoRules.css'

type Rules={autoConfirm:boolean;autoMerge?:boolean;archiveAfterDays?:number}
const defaults={autoConfirm:true,autoMerge:true}

export function MemoryAutoRules({person}:{person:string}){
  const local=isLocalMode()
  const [open,setOpen]=useState(false)
  const [saved,setSaved]=useState<Rules|null>(null)
  const [busy,setBusy]=useState(false)
  const [notice,setNotice]=useState('')
  useEffect(()=>{
    if(!open)return
    let active=true
    setNotice('')
    void (local?Promise.resolve(readLocalAuto(person)):fetchAutoOrganize(person)).then(value=>{
      if(active)setSaved(value)
    }).catch(()=>{if(active)setNotice('暂时无法读取规则状态。')})
    return ()=>{active=false}
  },[open,local,person])
  async function useDefaults(){
    if(busy)return
    setBusy(true);setNotice('')
    try{
      const value=local?writeLocalAuto(defaults,person):await saveAutoOrganize(person,defaults)
      setSaved(value)
      if(local)window.dispatchEvent(new CustomEvent(LOCAL_MEMORY_RULES_CHANGED,{detail:person}))
      setNotice('已恢复默认整理，不需要逐条确认。')
    }catch{setNotice('默认策略未保存，请重试。')}
    finally{setBusy(false)}
  }
  return <details className="memory-auto-rule-disclosure" onToggle={event=>setOpen(event.currentTarget.open)}>
    <summary>AI 自动整理规则</summary>
    <div className="memory-auto-rule-content">
      <ul>
        <li>只记明确偏好、约定、重要经历与项目进度，跳过寒暄和临时问答。</li>
        <li>能对上用户原话的新记忆自动生效；推测留在候选，不参与召回，不必处理。</li>
        <li>重复事实可以合并，保留原文来源；不会自动删除记忆。</li>
      </ul>
      {saved?.archiveAfterDays? <p>保留你之前设定的 {saved.archiveAfterDays} 天未唤醒归档规则。</p>:null}
      {saved&&(saved.autoConfirm===false||saved.autoMerge===false)&&<div className="memory-auto-rule-footer">
        <small>当前助手保留了之前的自定义策略。</small>
        <button type="button" onClick={()=>void useDefaults()} disabled={busy}>使用默认规则</button>
      </div>}
      {notice&&<small role="status">{notice}</small>}
    </div>
  </details>
}
