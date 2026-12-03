import {useCallback,useEffect,useRef,useState,type FormEvent,type ReactNode} from 'react'
import {apiFetch,isLocalMode} from './apiBase.mjs'
import {pushBackHandler} from './backStack.mjs'
import {IconEdit,IconTrash} from './icons'
import {confirmDialog} from './uiDialog'
import './LegacyWorkflowPanel.css'

export type LegacyTask = {
  id:string; person:string; title:string; prompt:string; run_at:string; conversation_id?:string|null
  recurrence:string; interval_minutes?:number; execution_mode?:'reminder'|'agent'
  status:string; last_run_at?:string|null; last_error?:string
}
type Person={id:string;name:string}
type OldAutonomy={enabled?:number|boolean;mode?:string;quiet_start?:number;quiet_end?:number;interval_hours?:number
  daily_wake_limit?:number;daily_token_limit?:number;allow_chat?:number;allow_memory_search?:number;plan_note?:string;plan_updated_at?:string}
type Slice={tasks:LegacyTask[];policy?:OldAutonomy;partial:boolean;textEditing:boolean}
type Edit={task:LegacyTask;title:string;prompt:string;runAt:string}
const formatTime=(iso:string)=>!Number.isFinite(Date.parse(iso))?'时间无效':new Date(iso).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false})
const defaultStatus=(task:LegacyTask)=>({scheduled:'等待执行',ready:'执行中',running:'执行中',completed:'已完成',paused:'已暂停'}[task.status]||task.status)
const taskKey=(task:LegacyTask)=>JSON.stringify([task.person,task.id])
const taskBusy=(task:LegacyTask)=>['ready','running'].includes(task.status)
const displayWhen=(task:LegacyTask)=>{
  const interval=Number(task.interval_minutes)
  const repetition=interval===20160?'每双周':interval>0?'每 '+interval+' 分钟':task.recurrence==='daily'?'每天':task.recurrence==='weekly'?'每周':'仅一次'
  return repetition+' · '+formatTime(task.run_at)
}
const toInput=(iso:string)=>{
  const d=new Date(iso)
  if(!Number.isFinite(d.getTime()))return ''
  const f=(n:number)=>String(n).padStart(2,'0')
  return d.getFullYear()+'-'+f(d.getMonth()+1)+'-'+f(d.getDate())+'T'+f(d.getHours())+':'+f(d.getMinutes())
}
const localPolicyConfigured=(id:string)=>{
  try{return Object.hasOwn(JSON.parse(localStorage.getItem('ai-home.local.proactive')||'{}'),id)}catch{return false}
}
const nonDefault=(row:OldAutonomy)=>Boolean(row.enabled||row.plan_updated_at||row.plan_note||
  (row.mode!==undefined&&row.mode!=='natural')||
  (row.quiet_start!==undefined&&row.quiet_start!==23)||(row.quiet_end!==undefined&&row.quiet_end!==8)||
  (row.interval_hours!==undefined&&row.interval_hours!==12)||
  (row.daily_wake_limit!==undefined&&row.daily_wake_limit!==6)||
  (row.daily_token_limit!==undefined&&row.daily_token_limit!==12000)||
  row.allow_chat===0||row.allow_memory_search===0)
async function readJson(url:string,init?:RequestInit){
  const response=await apiFetch(url,{credentials:'include',...init})
  const body=await response.json()
  if(!response.ok)throw Error(body?.error||'请求失败')
  return body
}
function readPayload(person:string,patch:Record<string,unknown>,method:string){
  return {method,headers:{'Content-Type':'application/json'},body:JSON.stringify({...patch,person})}
}

export function LegacyWorkflowPanel({scope,people,revision=0,renderAutonomy,onTrialTask}:{
  scope:string;people:Person[];revision?:number;renderAutonomy?:(id:string)=>ReactNode
  onTrialTask?:(task:LegacyTask)=>Promise<void>
}){
  const [rows,setRows]=useState<Record<string,Slice>>({})
  const [busy,setBusy]=useState('')
  const lock=useRef(false)
  const [note,setNote]=useState('')
  const [error,setError]=useState('')
  const [edit,setEdit]=useState<Edit|null>(null)
  const [policyOpen,setPolicyOpen]=useState('')
  const [reload,setReload]=useState(0)
  const peopleKey=JSON.stringify(people.map(row=>row.id))
  const chosen=people.filter(person=>!scope||scope==='all'||scope===person.id)
  const currentScope=scope==='all'?'':scope
  useEffect(()=>{
    setEdit(null);setPolicyOpen('');setNote('');setError('')
  },[currentScope])
  useEffect(()=>{
    let active=true,request:AbortController|undefined
    const ids=(JSON.parse(peopleKey) as string[]).filter(id=>!currentScope||currentScope===id)
    async function refresh(){
      if(request)return
      request=new AbortController()
      try{
        const slices=await Promise.all(ids.map(async id=>{
          const encoded=encodeURIComponent(id)
          const [tasks,data]=await Promise.allSettled([
            readJson('/api/tasks?person='+encoded,{signal:request?.signal}),
            readJson('/api/proactive?person='+encoded,{signal:request?.signal}),
          ])
          return [id,tasks,data] as const
        }))
        if(!active)return
        setRows(old=>{
          const next={...old}
          for(const [id,tasks,data] of slices){
            const t=tasks.status==='fulfilled'&&Array.isArray(tasks.value.tasks)
              ? tasks.value.tasks.filter((row:LegacyTask)=>row&&row.person===id&&typeof row.id==='string')
              : old[id]?.tasks||[]
            const settings=data.status==='fulfilled'?data.value.settings as OldAutonomy|undefined:undefined
            const activity=data.status==='fulfilled'&&Array.isArray(data.value.events)&&data.value.events.length>0
            const policy=data.status==='rejected' ? old[id]?.policy
              : settings&&(activity||nonDefault(settings)||(isLocalMode()&&localPolicyConfigured(id))) ? settings : undefined
            next[id]={tasks:t,policy,partial:tasks.status==='rejected'||data.status==='rejected',
              textEditing:tasks.status==='fulfilled'?tasks.value.textEditing===true:!!old[id]?.textEditing}
          }
          return next
        })
      }finally{request=undefined}
    }
    void refresh()
    const timer=window.setInterval(()=>{if(!document.hidden)void refresh()},10000)
    const onRefresh=()=>void refresh()
    window.addEventListener('aihome:alarms-changed',onRefresh)
    return ()=>{active=false;request?.abort();window.clearInterval(timer);window.removeEventListener('aihome:alarms-changed',onRefresh)}
  },[peopleKey,currentScope,reload,revision])
  useEffect(()=>edit&&!busy?pushBackHandler(()=>{setEdit(null);return true}):undefined,[edit?.task.id,busy])

  const changed=useCallback(()=>{
    setReload(value=>value+1)
    window.dispatchEvent(new Event('aihome:alarms-changed'))
  },[])
  async function doTask(task:LegacyTask,operation:()=>Promise<unknown>,notice:string,change=true){
    if(lock.current)return
    lock.current=true;setBusy(taskKey(task));setNote('');setError('')
    try{await operation();setNote(notice);if(change)changed()}
    catch(e){setError(e instanceof Error?e.message:'操作失败')}
    finally{lock.current=false;setBusy('')}
  }
  async function submit(event:FormEvent){
    event.preventDefault()
    if(!edit)return
    const title=edit.title.trim(),prompt=edit.prompt.trim()
    const textEditing=!!rows[edit.task.person]?.textEditing
    const adjust=edit.runAt!==toInput(edit.task.run_at)
    const runAt=new Date(edit.runAt)
    if((textEditing&&(!title||!prompt))||(adjust&&!Number.isFinite(runAt.getTime()))){
      setError('请填写名称、执行内容和有效时间。')
      return
    }
    await doTask(edit.task,async()=>{
      const result=await readJson('/api/tasks/'+encodeURIComponent(edit.task.id),readPayload(edit.task.person,
        {...(textEditing?{title,prompt}:{}),...(adjust?{runAt:runAt.toISOString()}:{})},'PUT'))
      if(textEditing&&(result.task?.title!==title||result.task?.prompt!==prompt))throw Error('旧任务名称或执行内容没有保存，请刷新后重试。')
      preserveSaved(edit.task,result.task)
      setEdit(null)
    },'旧任务已保存，原有重复方式与绑定未改动。')
  }
  function preserveSaved(previous:LegacyTask,task:LegacyTask){
    if(task?.id!==previous.id||task.person!==previous.person)return
    setRows(old=>({...old,[task.person]:{...old[task.person],tasks:(old[task.person]?.tasks||[]).map(t=>t.id===task.id?task:t)}}))
  }
  function toggle(task:LegacyTask,checked:boolean){
    return doTask(task,async()=>{
      const saved=await readJson('/api/tasks/'+encodeURIComponent(task.id),readPayload(task.person,{status:checked?'scheduled':'paused'},'PUT'))
      preserveSaved(task,saved.task)
    },checked?'旧任务已启用。':'旧任务已暂停。')
  }
  const removing = useRef(false)
  async function remove(task:LegacyTask){
    if(lock.current||removing.current)return
    removing.current=true
    try{
      if(!(await confirmDialog({title:'删除旧任务',message:'删除「'+task.title+'」？已发出的消息不会被删除。',confirmLabel:'删除',danger:true})))return
      await doTask(task,async()=>{
        await readJson('/api/tasks/'+encodeURIComponent(task.id),readPayload(task.person,{},'DELETE'))
        setRows(old=>({...old,[task.person]:{...old[task.person],tasks:(old[task.person]?.tasks||[]).filter(t=>t.id!==task.id)}}))
        setEdit(old=>old&&taskKey(old.task)!==taskKey(task)?old:null)
      },'旧任务已删除。')
    }finally{removing.current=false}
  }


  const tasks=chosen.flatMap(person=>(rows[person.id]?.tasks||[]).map(task=>({task,owner:person})))
  const policies=chosen.filter(person=>rows[person.id]?.policy)
  const loading=chosen.some(person=>!Object.hasOwn(rows,person.id))
  const loadError=chosen.some(person=>rows[person.id]?.partial)
  if(!tasks.length&&!policies.length&&!loadError&&!loading)return null
  return <section className="legacy-workflows" aria-label="已迁移的旧工作流">
    <h3>已迁移的旧工作流</h3>
    <p className="legacy-workflow-note">设置已合并显示，旧任务仍由原调度器执行，不会另外创建一份。</p>
    {loading&&<p className="legacy-workflow-note" role="status">正在读取旧工作流…</p>}
    {loadError&&<div className="legacy-workflow-note" role="status">部分旧工作流暂未读到，不会改写原设置。 <button type="button" onClick={()=>setReload(v=>v+1)}>重试</button></div>}
    {error&&<p className="legacy-workflow-error" role="alert">{error}</p>}
    {note&&<p className="legacy-workflow-note" role="status">{note}</p>}
    {tasks.map(({task,owner})=>{
      const key=taskKey(task)
      const active=task.status==='scheduled'||taskBusy(task)
      const editing=edit&&taskKey(edit.task)===key?edit:null
      const disabled=!!busy||taskBusy(task)
      const textEditing=!!rows[owner.id]?.textEditing
      return <article className="legacy-workflow-card" key={key}>
        <input type="checkbox" aria-label={'启用 '+task.title} checked={active} disabled={disabled||task.status==='completed'} onChange={e=>void toggle(task,e.target.checked)}/>
        <div className="legacy-workflow-info">
          <div><strong title={task.title}>{task.title}</strong><small title={owner.name}>{owner.name}</small></div>
          <span title={displayWhen(task)}>{displayWhen(task)}</span>
          <span title={task.last_error||task.prompt}>{task.execution_mode==='reminder'?'普通提醒':'原任务执行'} · {task.last_error?'失败':defaultStatus(task)}{task.last_run_at?' · 上次触发：'+formatTime(task.last_run_at):' · 未执行'}</span>
        </div>
        <div className="legacy-workflow-actions">
          {onTrialTask&&<button type="button" aria-label={'立即运行 '+task.title} title="立即运行" disabled={disabled} onClick={()=>void doTask(task,()=>onTrialTask(task),'试运行已完成。',false)}>运行</button>}
          <button type="button" aria-label={'编辑 '+task.title} title="编辑" disabled={disabled} onClick={()=>setEdit({task,title:task.title,prompt:task.prompt,runAt:toInput(task.run_at)})}><IconEdit size={15}/></button>
          <button type="button" aria-label={'删除 '+task.title} title="删除" disabled={disabled} onClick={()=>void remove(task)}><IconTrash size={15}/></button>
        </div>
        {editing&&<form className="legacy-workflow-edit" onSubmit={submit}>
          <label>名称<input required maxLength={160} disabled={!textEditing} value={editing.title} onChange={e=>setEdit({...editing,title:e.target.value})}/></label>
          <label>执行内容<textarea required rows={3} maxLength={12000} disabled={!textEditing} value={editing.prompt} onChange={e=>setEdit({...editing,prompt:e.target.value})}/></label>
          {!textEditing&&<p className="legacy-workflow-note">此服务器仅支持修改旧任务的下次执行时间。</p>}
          <label>原调度的下次执行时间<input type="datetime-local" required value={editing.runAt} onChange={e=>setEdit({...editing,runAt:e.target.value})}/></label>
          <div className="legacy-workflow-actions"><button type="submit" disabled={!!busy}>保存</button><button type="button" disabled={!!busy} onClick={()=>setEdit(null)}>取消</button></div>
        </form>}
      </article>
    })}
    {policies.map(owner=>{
      const cfg=rows[owner.id].policy!
      const open=policyOpen===owner.id
      return <div className="legacy-workflow-policy" key={owner.id}>
        <button type="button" aria-expanded={open} disabled={!renderAutonomy} onClick={()=>setPolicyOpen(open?'':owner.id)}>
          <strong>旧自主生活 · {owner.name}</strong><span>{cfg.enabled?'已启用':'已停用'}</span>
        </button>
        {open&&renderAutonomy?.(owner.id)}
      </div>
    })}
  </section>
}
