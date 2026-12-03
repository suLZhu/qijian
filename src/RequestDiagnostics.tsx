import {useEffect,useState} from 'react'
import {apiFetch,isLocalMode} from './apiBase.mjs'
import {DreamPanel} from './DreamPanel'
import {getGenDebugLog,type GenDebugEntry} from './generationDebug.mjs'
import {IconChevronDown,IconRefresh} from './icons'
import {loadDiagLogs,formatDiagSummary} from './requestDiag.mjs'
import './RequestDiagnostics.css'

function compactDiagnosticTime(value:string){
  const d=new Date(value)
  if(Number.isNaN(d.getTime()))return value
  const pad=(n:number)=>String(n).padStart(2,'0')
  return pad(d.getMonth()+1)+'-'+pad(d.getDate())+' '+pad(d.getHours())+':'+pad(d.getMinutes())+':'+pad(d.getSeconds())
}

function readMemoryDiagnostics(){
  const recalls:GenDebugEntry[]=[], other:GenDebugEntry[]=[]
  for(const entry of getGenDebugLog().slice().reverse()){
    if(entry?.stage==='memory_recall')recalls.push(entry)
    else if(entry?.stage==='memory_procedure'||entry?.stage==='dream_job')other.push(entry)
  }
  return {recalls,other}
}

function DiagnosticEntry({entry,label}:{entry:GenDebugEntry;label:string}){
  return <details data-stage={entry.stage}>
    <summary>{compactDiagnosticTime(entry.iso)} · {label}</summary>
    <pre>{JSON.stringify(entry.detail,null,2)}</pre>
  </details>
}

function AutomaticRecalls({entries}:{entries:GenDebugEntry[]}){
  const [expanded,setExpanded]=useState(false)
  return <details className="request-diagnostic-recalls" onToggle={e=>setExpanded(e.currentTarget.open)}>
    <summary><span>自动记忆召回</span><small>{entries.length} 条</small><IconChevronDown className="request-diagnostic-recall-arrow" size={14}/></summary>
    {expanded&&<div className="request-diagnostic-recall-list">
      {entries.map((entry,index)=><DiagnosticEntry key={entry.iso+'-'+index} entry={entry} label="记忆召回"/>)}
    </div>}
  </details>
}

export function RequestDiagnostics({person,lastRouteInfo}:{person:string;lastRouteInfo?:string}){
  const [logs,setLogs]=useState(()=>loadDiagLogs(localStorage))
  const [{recalls,other},setMemoryDiagnostics]=useState(readMemoryDiagnostics)
  const [audit,setAudit]=useState('')
  useEffect(()=>{
    if (!isLocalMode()) return
    let alive=true
    void apiFetch('/api/memory/migration').then(async response=>{
      const data=await response.json()
      if(!response.ok)throw new Error(data.error || '读取对账失败')
      if(alive)setAudit(JSON.stringify(data,null,2))
    }).catch(error=>{if(alive)setAudit(error instanceof Error ? error.message : '读取对账失败')})
    return ()=>{alive=false}
  },[])
  return <section className="maintenance-panel request-diagnostics">
    <div className="compact-section-head"><h3>模型请求记录</h3>
      <button type="button" aria-label="刷新请求记录" onClick={()=>{setLogs(loadDiagLogs(localStorage));setMemoryDiagnostics(readMemoryDiagnostics())}}><IconRefresh size={15}/></button>
    </div>
    {lastRouteInfo&&<p role="status">{lastRouteInfo}</p>}
    {recalls.length>0&&<AutomaticRecalls entries={recalls}/>}
    {!logs.length&&<p>暂无请求记录</p>}
    {logs.map(log=><details key={log.id} data-stage="model_request">
      <summary>{compactDiagnosticTime(log.at)} · {log.model}</summary>
      <pre>{[log.outcome,log.elapsedMs===undefined?'':'总耗时 '+log.elapsedMs+' ms',log.firstTokenMs===undefined?'':'首字 '+log.firstTokenMs+' ms',log.error,log.routeTrace?('线路尝试：'+log.routeTrace):'',formatDiagSummary(log)].filter(Boolean).join('\n')}</pre>
    </details>)}
    {other.map((entry,index)=><DiagnosticEntry key={entry.iso+'-'+index} entry={entry} label={entry.stage==='memory_procedure'?'记忆潜规则':'夜梦任务'}/>)}
    {isLocalMode()&&<DreamPanel key={person} person={person} diagnostic/>}
    {audit&&<details><summary>本机记忆迁移对账</summary><pre>{audit}</pre></details>}
  </section>
}
