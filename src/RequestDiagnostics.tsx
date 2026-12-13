import {useEffect,useState,type ReactNode} from 'react'
import {apiFetch,isLocalMode} from './apiBase.mjs'
import {DreamPanel} from './DreamPanel'
import {getGenDebugLog} from './generationDebug.mjs'
import {IconChevronRight,IconRefresh} from './icons'
import {loadDiagLogs,formatDiagSummary,type DiagSnapshot} from './requestDiag.mjs'
import './RequestDiagnostics.css'

const groups=[
  ['chat','聊天请求'],
  ['dream','夜梦任务'],
  ['memory','记忆整理与潜规则'],
  ['recall','自动记忆召回'],
  ['workflow','工作流'],
  ['aux','辅助请求'],
] as const
type GroupId=(typeof groups)[number][0]
type Row={
  id:string; at:string; label:string; stage:string
  purpose?:string; failed?:boolean; status?:string; detail:()=>string
}

function modelGroup(log:DiagSnapshot):GroupId {
  const trigger=log.trigger?.trim()
  if(!trigger||trigger==='normal')return 'chat'
  if(trigger.startsWith('做梦整理'))return 'dream'
  if(trigger==='记忆整理')return 'memory'
  if(trigger==='工作流'||trigger.startsWith('工作流 ·'))return 'workflow'
  return 'aux'
}

function logFailed(log:DiagSnapshot){
  return log.outcome==='失败'||(!log.outcome&&Boolean(log.error))
}

function readDiagnostics(){
  const logs=loadDiagLogs(localStorage).filter(log=>log&&typeof log==='object')
  const rows:Record<GroupId,Row[]>={chat:[],dream:[],memory:[],recall:[],workflow:[],aux:[]}
  const repeats=new Map<string,{group:GroupId;count:number;resolved:boolean}>()
  const chronological=logs.slice().sort((a,b)=>(Date.parse(b.at)||0)-(Date.parse(a.at)||0))
  for(const log of chronological){
    const group=modelGroup(log)
    const failed=logFailed(log)
    rows[group].push({
      id:log.id,at:log.at,stage:'model_request',label:log.model||'未记录模型',
      purpose:group==='chat'?(log.round>1?'工具续轮':undefined):log.trigger,
      failed,status:failed?'失败':log.outcome,
      detail:()=>[log.outcome,log.elapsedMs===undefined?'':'总耗时 '+log.elapsedMs+' ms',log.firstTokenMs===undefined?'':'首字 '+log.firstTokenMs+' ms',log.error,log.routeTrace?('线路尝试：'+log.routeTrace):'',formatDiagSummary(log)].filter(Boolean).join('\n'),
    })
    // Count an ongoing streak, not old failures that were followed by success.
    // Do not combine different assistants, routes/models or task purposes.
    const key=JSON.stringify([log.assistantId,log.provider,log.endpoint,log.model,log.trigger||'normal'])
    const run=repeats.get(key)||{group,count:0,resolved:false}
    if(!run.resolved&&failed)run.count++
    if(log.outcome==='成功')run.resolved=true
    repeats.set(key,run)
  }
  for(const [index,entry] of getGenDebugLog().slice().reverse().entries()){
    const group=entry.stage==='dream_job'?'dream':entry.stage==='memory_procedure'?'memory':['memory_recall','history_preflight','memory_recall_incomplete','context_budget_guard'].includes(entry.stage)?'recall':null
    if(!group)continue
    rows[group].push({
      id:entry.iso+'-'+index,at:entry.iso,stage:entry.stage,
      label:group==='dream'?'任务结果':group==='memory'?'记忆潜规则':entry.stage==='history_preflight'?'历史预检':entry.stage==='memory_recall_incomplete'?'召回未完成':entry.stage==='context_budget_guard'?'预算守卫':'记忆召回',
      detail:()=>JSON.stringify(entry.detail,null,2),
    })
  }
  for(const category of Object.values(rows))category.sort((a,b)=>(Date.parse(b.at)||0)-(Date.parse(a.at)||0))
  const recurring=new Set([...repeats.values()].filter(run=>run.count>=2).map(run=>run.group))
  return {rows,recurring}
}

function compactDiagnosticTime(value:string){
  const d=new Date(value)
  if(!Number.isFinite(d.getTime()))return value||'时间未知'
  const pad=(n:number)=>String(n).padStart(2,'0')
  return pad(d.getMonth()+1)+'-'+pad(d.getDate())+' '+pad(d.getHours())+':'+pad(d.getMinutes())+':'+pad(d.getSeconds())
}

function DiagnosticEntry({row}:{row:Row}){
  const [expanded,setExpanded]=useState(false)
  return <details className="request-diagnostic-row" data-stage={row.stage} onToggle={e=>setExpanded(e.currentTarget.open)}>
    <summary>
      <span className="request-diagnostic-title" title={row.label}>{row.label}</span>
      <span className="request-diagnostic-meta">
        <time dateTime={row.at}>{compactDiagnosticTime(row.at)}</time>
        {row.purpose&&<span title={row.purpose}>{row.purpose}</span>}
      </span>
      {row.status&&<small className={row.failed?'request-diagnostic-danger':undefined}>{row.status}</small>}
      <IconChevronRight className="request-diagnostic-chevron" size={14}/>
    </summary>
    {expanded&&<pre>{row.detail()}</pre>}
  </details>
}

function DiagnosticGroup({id,title,count,failures,children}:{id:string;title:string;count?:number;failures?:number;children:ReactNode}){
  const [expanded,setExpanded]=useState(false)
  return <details className="request-diagnostic-group" data-category={id} onToggle={e=>setExpanded(e.currentTarget.open)}>
    <summary>
      <span className="request-diagnostic-title">{title}</span>
      {Boolean(failures)&&<small className="request-diagnostic-danger">{failures} 条失败</small>}
      {count!==undefined&&<small>{count} 条</small>}
      <IconChevronRight className="request-diagnostic-chevron" size={16}/>
    </summary>
    {expanded&&<div className="request-diagnostic-content">{children}</div>}
  </details>
}

export function RequestDiagnostics({person,lastRouteInfo}:{person:string;lastRouteInfo?:string}){
  const [{rows,recurring},setDiagnostics]=useState(readDiagnostics)
  const [audit,setAudit]=useState('')
  const local=isLocalMode()
  useEffect(()=>{
    if (!local) return
    let alive=true
    void apiFetch('/api/memory/migration').then(async response=>{
      const data=await response.json()
      if(!response.ok)throw new Error(data.error || '读取对账失败')
      if(alive)setAudit(JSON.stringify(data,null,2))
    }).catch(error=>{if(alive)setAudit(error instanceof Error ? error.message : '读取对账失败')})
    return ()=>{alive=false}
  },[local])
  return <section className="maintenance-panel request-diagnostics">
    <div className="compact-section-head"><h3>模型请求记录</h3>
      <button data-icon-action="" type="button" aria-label="刷新请求记录" onClick={()=>setDiagnostics(readDiagnostics())}><IconRefresh size={15}/></button>
    </div>
    {lastRouteInfo&&<p className="request-diagnostic-note" role="status">{lastRouteInfo}</p>}
    {recurring.size>0&&<p className="request-diagnostic-note request-diagnostic-danger" role="status">
      {groups.filter(([id])=>recurring.has(id)).map(([,label])=>label).join('、')}出现连续失败，请展开对应分类查看原因。
    </p>}
    {!groups.some(([id])=>rows[id].length)&&<p className="request-diagnostic-note">暂无请求记录</p>}
    {groups.map(([id,title])=>rows[id].length>0&&
      <DiagnosticGroup key={id} id={id} title={title} count={rows[id].length} failures={rows[id].filter(row=>row.failed).length}>
        {rows[id].map(row=><DiagnosticEntry key={row.id} row={row}/>)}
      </DiagnosticGroup>)}
    {local&&<DiagnosticGroup id="maintenance" title="本机记忆维护">
      <DreamPanel key={person} person={person} diagnostic/>
      {audit&&<details className="request-diagnostic-row"><summary>
        <span className="request-diagnostic-title">记忆迁移对账</span>
        <IconChevronRight className="request-diagnostic-chevron" size={14}/>
      </summary><pre>{audit}</pre></details>}
    </DiagnosticGroup>}
  </section>
}
