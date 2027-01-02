import {useEffect,useRef,useState,type ReactNode} from 'react'
import {apiFetch,isLocalMode} from './apiBase.mjs'
import {getGenDebugLog} from './generationDebug.mjs'
import {IconRefresh,QjChevron} from './icons'
import {loadDiagLogs,formatDiagSummary,type DiagSnapshot} from './requestDiag.mjs'
import {loadToolDebug} from './toolDebug.mjs'
import {clearErrorLog,formatErrorEntry,loadErrorLog,type ErrorLogEntry} from './safeMode.mjs'
import './RequestDiagnostics.css'

const groups=[
  ['chat','聊天请求'],
  ['dream','夜梦任务'],
  ['memory','记忆'],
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
    const group=entry.stage==='dream_job'?'dream':['memory_procedure','memory_organize_round'].includes(entry.stage)?'memory':['memory_recall','history_preflight','memory_recall_incomplete','context_budget_guard','recall_debug'].includes(entry.stage)?'recall':null
    if(!group)continue
    rows[group].push({
      id:entry.iso+'-'+index,at:entry.iso,stage:entry.stage,
      label:group==='dream'?'任务结果':entry.stage==='memory_organize_round'?'整理轮':group==='memory'?'记忆':entry.stage==='history_preflight'?'历史预检':entry.stage==='memory_recall_incomplete'?'召回未完成':entry.stage==='context_budget_guard'?'预算守卫':entry.stage==='recall_debug'?'召回调试':'记忆召回',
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
      <QjChevron className="request-diagnostic-chevron"/>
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
      <QjChevron className="request-diagnostic-chevron"/>
    </summary>
    {expanded&&<div className="request-diagnostic-content">{children}</div>}
  </details>
}

function ToolDebugSection(){
  const [open,setOpen]=useState(false)
  const [rows,setRows]=useState<any[]>([])
  return <details className="request-diagnostic-group" data-category="tool-debug"
    onToggle={e=>{const next=e.currentTarget.open;setOpen(next);if(next)setRows(loadToolDebug(localStorage))}}>
    <summary><span className="request-diagnostic-title">工具调用调试</span>
      <small>MCP 原始/转换/发送定义 · 参数 · 返回 · 来源</small>
      <QjChevron className="request-diagnostic-chevron"/></summary>
    {open&&<div className="request-diagnostic-content">
      {!rows.length&&<p className="request-diagnostic-note">暂无工具调试记录（调用一次工具后这里会出现，已脱敏）</p>}
      {rows.slice(0,20).map(row=><details key={row.id} className="request-diagnostic-row">
        <summary><span className="request-diagnostic-title">{row.toolName||row.modelToolName}</span>
          <span className="request-diagnostic-meta"><time>{compactDiagnosticTime(row.at)}</time>
          <span>{row.source} · 第{row.round}轮</span></span>
          <small className={row.status==='failed'?'request-diagnostic-danger':undefined}>{row.deduped?'已去重':row.status}</small>
          <QjChevron className="request-diagnostic-chevron"/></summary>
        <pre>{JSON.stringify(row,null,2)}</pre>
      </details>)}
    </div>}
  </details>
}

// Native renderer events are already recorded by App; expose them alongside the
// Android OS exit history, without reading trace files or requesting extra permissions.
type ExitRow={at:number;reason:number;status:number;importance:number;pssKb:number;rssKb:number}
type ExitSnapshot={status:'ok'|'unsupported'|'unavailable'|'loading';rows:ExitRow[]}
const rendererLabels:Record<string,string>={watchdog_timeout:'页面长时间无响应',renderer_crash:'WebView 渲染进程崩溃',renderer_reclaimed:'WebView 渲染进程被系统回收'}
const exitLabels:Record<number,string>={0:'系统未说明',1:'主动退出',2:'收到终止信号',3:'系统内存不足',4:'Java 崩溃',5:'原生崩溃',6:'应用无响应（ANR）',7:'启动初始化失败',8:'权限变化',9:'资源使用过多',10:'用户或系统请求结束',11:'用户停止',12:'依赖进程退出',13:'其他原因',14:'进程冻结',15:'软件包状态变化',16:'应用更新'}
function RecoveryDiagnosticsSection(){
  const [open,setOpen]=useState(false)
  const [snapshot,setSnapshot]=useState<ExitSnapshot>({status:'loading',rows:[]})
  const [copied,setCopied]=useState(false)
  const [renderers,setRenderers]=useState<{at:number;label:string}[]>([])
  const requestRef=useRef('')
  const timerRef=useRef<ReturnType<typeof setTimeout>|undefined>(undefined)
  const refresh=()=>{
    setCopied(false)
    setRenderers(getGenDebugLog().flatMap(entry=>{
      const detail=entry.detail as {reason?:string;at?:number}|null
      const label=detail?.reason&&rendererLabels[detail.reason]
      return entry.stage==='native_renderer_recovery'&&label&&Number.isFinite(detail?.at)&&Number(detail?.at)>0&&Number(detail?.at)<=8640000000000000?[{at:Number(detail!.at),label}]:[]
    }).reverse().slice(0,12))
    if(timerRef.current!==undefined)clearTimeout(timerRef.current)
    const bridge=(window as Window&{AiHomeBars?:{requestRecoveryDiagnostics?:(requestId:string)=>void}}).AiHomeBars
    if(!bridge?.requestRecoveryDiagnostics){setSnapshot({status:'unsupported',rows:[]});return}
    const id=crypto.randomUUID()
    requestRef.current=id
    setSnapshot({status:'loading',rows:[]})
    timerRef.current=setTimeout(()=>{if(requestRef.current===id){requestRef.current='';setSnapshot({status:'unavailable',rows:[]})}},5000)
    try{bridge.requestRecoveryDiagnostics(id)}catch{clearTimeout(timerRef.current);requestRef.current='';setSnapshot({status:'unavailable',rows:[]})}
  }
  useEffect(()=>{
    const receive=(event:Event)=>{
      const detail=(event as CustomEvent).detail
      if(!detail||detail.requestId!==requestRef.current)return
      requestRef.current=''
      if(timerRef.current!==undefined)clearTimeout(timerRef.current)
      const status=detail.status==='ok'?'ok':detail.status==='unsupported'?'unsupported':'unavailable'
      const rows=status==='ok'&&Array.isArray(detail.rows)?detail.rows.slice(0,12).flatMap((row:ExitRow)=>{
        if(!row||![row.at,row.reason,row.status,row.importance,row.pssKb,row.rssKb].every(Number.isFinite)||row.at<=0||row.at>8640000000000000)return []
        return [{at:row.at,reason:row.reason,status:row.status,importance:row.importance,pssKb:row.pssKb,rssKb:row.rssKb}]
      }):[]
      setSnapshot({status,rows})
    }
    window.addEventListener('qijian:recovery-diagnostics',receive)
    return()=>{window.removeEventListener('qijian:recovery-diagnostics',receive);if(timerRef.current!==undefined)clearTimeout(timerRef.current);requestRef.current=''}
  },[])
  const time=(at:number)=>compactDiagnosticTime(new Date(at).toISOString())
  const label=(row:ExitRow)=>exitLabels[row.reason]||'系统原因 '+row.reason
  const lines=[...renderers.map(row=>time(row.at)+' '+row.label),...snapshot.rows.map(row=>time(row.at)+' '+label(row)+'（原因码 '+row.reason+'，状态 '+row.status+'，重要性 '+row.importance+'，PSS '+row.pssKb+' KB，RSS '+row.rssKb+' KB）')]
  return <details className="request-diagnostic-group" data-category="native-recovery" onToggle={e=>{const next=e.currentTarget.open;setOpen(next);if(next)refresh()}}>
    <summary><span className="request-diagnostic-title">页面与进程恢复</span><QjChevron className="request-diagnostic-chevron"/></summary>
    {open&&<div className="request-diagnostic-content">
      <p className="request-diagnostic-note">{snapshot.status==='loading'?'读取系统退出原因…':snapshot.status==='unsupported'?'此版本不支持系统退出查询':snapshot.status==='unavailable'?'系统退出记录读取失败':snapshot.rows.length?'系统退出记录（最近 '+snapshot.rows.length+' 条）':'系统未记录进程退出'}</p>
      {renderers.length===0&&<p className="request-diagnostic-note">暂无页面恢复记录</p>}
      {renderers.map((row,index)=><div key={row.at+'-renderer-'+index} className="request-diagnostic-row">{time(row.at)}　{row.label}</div>)}
      {snapshot.rows.map((row,index)=><details key={row.at+'-exit-'+index} className="request-diagnostic-row"><summary><span className="request-diagnostic-title">{label(row)}</span><time>{time(row.at)}</time><QjChevron className="request-diagnostic-chevron"/></summary><pre>{lines[renderers.length+index]}</pre></details>)}
      <button type="button" onClick={refresh}>刷新</button>
      {!!lines.length&&<button type="button" onClick={()=>{void navigator.clipboard?.writeText(lines.join('\n')).then(()=>setCopied(true)).catch(()=>{})}}>{copied?'已复制':'复制恢复记录'}</button>}
    </div>}
  </details>
}

// 31 应用报错：全局 error/unhandledrejection 统一记录，重启不丢，
// 最近 30 条，展开看堆栈，可复制发给小满，可清空。
function ErrorLogSection(){
  const [open,setOpen]=useState(false)
  const [rows,setRows]=useState<ErrorLogEntry[]>([])
  const [copied,setCopied]=useState('')
  const load=()=>{try{setRows(loadErrorLog(localStorage))}catch{setRows([])}}
  return <details className="request-diagnostic-group" data-category="app-errors"
    onToggle={e=>{const next=e.currentTarget.open;setOpen(next);if(next)load()}}>
    <summary><span className="request-diagnostic-title">应用报错</span>
      <small>闪过没看清的报错都在这 · 可复制</small>
      <QjChevron className="request-diagnostic-chevron"/></summary>
    {open&&<div className="request-diagnostic-content">
      {!rows.length&&<p className="request-diagnostic-note">暂无报错记录</p>}
      {rows.map((row,index)=><details key={row.at+'-'+index} className="request-diagnostic-row">
        <summary><span className="request-diagnostic-title">{row.message}</span>
          <span className="request-diagnostic-meta"><time>{compactDiagnosticTime(new Date(row.at).toISOString())}</time>
          {row.count>1&&<span>重复 {row.count} 次</span>}</span>
          <QjChevron className="request-diagnostic-chevron"/></summary>
        <pre>{formatErrorEntry(row)}</pre>
        <button type="button" onClick={()=>{try{void navigator.clipboard?.writeText(formatErrorEntry(row));setCopied(row.at+'-'+index)}catch{/* ignore */}}}>{copied===row.at+'-'+index?'已复制':'复制这条报错'}</button>
      </details>)}
      {rows.length>0&&<button type="button" onClick={()=>{clearErrorLog(localStorage);setRows([])}}>清空报错记录</button>}
    </div>}
  </details>
}

// 本机占用一行估算：浏览器存储估算（含 IndexedDB）+ localStorage
// 字符体积；只是估算，清理去备份格，不在这里新建清理逻辑。
function StorageEstimateLine(){
  const [text,setText]=useState('本机占用估算中…')
  useEffect(()=>{
    let alive=true
    const fmt=(bytes:number)=>bytes>=1024*1024?(bytes/1024/1024).toFixed(1)+' MB':Math.max(1,Math.round(bytes/1024))+' KB'
    void (async()=>{
      let localChars=0
      try{for(let i=0;i<localStorage.length;i++){const k=localStorage.key(i)||'';localChars+=k.length+(localStorage.getItem(k)||'').length}}catch{/* ignore */}
      let usage:number|undefined
      try{usage=(await navigator.storage?.estimate())?.usage}catch{/* ignore */}
      if(!alive)return
      setText(usage!==undefined
        ?'本机占用约 '+fmt(usage)+'（含聊天库与附件缓存，估算）'
        :'本机设置数据约 '+fmt(localChars*2)+'（估算，聊天库未计）')
    })()
    return ()=>{alive=false}
  },[])
  return <p className="request-diagnostic-note" role="status">{text}
    <button type="button" onClick={()=>window.dispatchEvent(new CustomEvent('qijian:open-settings-section',{detail:'备份'}))}>去备份格清理</button>
  </p>
}

export function RequestDiagnostics({lastRouteInfo}:{lastRouteInfo?:string}){
  // 诊断记录可能很大：挂载后空闲再读，不阻塞点进工具箱的第一帧。
  const [{rows,recurring},setDiagnostics]=useState<{rows:Record<GroupId,Row[]>;recurring:Set<GroupId>}>(
    ()=>({rows:{chat:[],dream:[],memory:[],recall:[],workflow:[],aux:[]},recurring:new Set()}))
  useEffect(()=>{
    let alive=true
    const idle=(window as any).requestIdleCallback
      ? (window as any).requestIdleCallback(()=>{if(alive)setDiagnostics(readDiagnostics())},{timeout:800})
      : window.setTimeout(()=>{if(alive)setDiagnostics(readDiagnostics())},0)
    return ()=>{alive=false;if((window as any).cancelIdleCallback)(window as any).cancelIdleCallback(idle);else window.clearTimeout(idle)}
  },[])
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
    <StorageEstimateLine/>
    {lastRouteInfo&&<p className="request-diagnostic-note" role="status">{lastRouteInfo}</p>}
    {recurring.size>0&&<p className="request-diagnostic-note request-diagnostic-danger" role="status">
      {groups.filter(([id])=>recurring.has(id)).map(([,label])=>label).join('、')}出现连续失败，请展开对应分类查看原因。
    </p>}
    {!groups.some(([id])=>rows[id].length)&&<p className="request-diagnostic-note">暂无请求记录</p>}
    {groups.map(([id,title])=>rows[id].length>0&&
      <DiagnosticGroup key={id} id={id} title={title} count={rows[id].length} failures={rows[id].filter(row=>row.failed).length}>
        {rows[id].map(row=><DiagnosticEntry key={row.id} row={row}/>)}
      </DiagnosticGroup>)}
    <RecoveryDiagnosticsSection/>
    <ErrorLogSection/>
    <ToolDebugSection/>
    {local&&<DiagnosticGroup id="maintenance" title="本机记忆">
      {audit&&<details className="request-diagnostic-row"><summary>
        <span className="request-diagnostic-title">记忆迁移对账</span>
        <QjChevron className="request-diagnostic-chevron"/>
      </summary><pre>{audit}</pre></details>}
    </DiagnosticGroup>}
  </section>
}
