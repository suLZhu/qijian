import {ExpandableTextarea} from './ExpandableTextarea'
import {useEffect,useRef,useState,type FormEvent} from 'react'
import {IconArrowDown,IconArrowUp,IconPlus,IconTrash} from './icons'
import {SoftSelect} from './SoftSelect'
import {TimeSelect} from './TimeSelect'
import {pushBackHandler} from './backStack.mjs'
import {confirmDialog} from './uiDialog'
import {workflowTriggerSummary,workflowStepsSummary,type Workflow,type WorkflowMcpTool,type WorkflowStep,type WorkflowTrigger} from './workflows.mjs'
import './WorkflowPanel.css'
import {apiFetch} from './apiBase.mjs'
import {loadChatMcpMount} from './chatMcpMount.mjs'
import {workflowMcpAuto,workflowMcpKey} from './workflowMcp.mjs'
import {listAlarms,cancelAlarm,setAlarmPaused,addRoutine,updateRoutine,setCheckpoint,setSentinelCheck,LIFE_EVENT,listLifeWorkflows,setLifeWorkflowPaused} from './autonomyLife.mjs'
import {autonomyWakeStatus,openExactAlarmSettings} from './autonomyWake.mjs'

export type WorkflowPanelProps={
  scope:string
  widgets?:{assistantId:string;id:string;label:string}[]
  people:{id:string;name:string}[]
  defaultAssistant:string
  models:{vendorId:string;model:string;label:string}[]
  workflows:Workflow[]
  requestNew:number
  onSave:(draft:Workflow)=>Promise<Workflow>
  onRun:(id:string)=>Promise<void>
  onDelete:(id:string)=>Promise<void>
  onMigrate?:()=>Promise<string>
  onTrialRun?:(assistantId:string,row:any)=>Promise<string>
  chatReceipt?:(assistantId:string,conversationId:string,deliveryId:string)=>{state:'written'|'pending'|'unknown'|'missing';title?:string;archived?:boolean}
  onOpenReceiptChat?:(assistantId:string,conversationId:string)=>void
}
const triggerOptions=[
  {value:'daily',label:'每天定时'},{value:'interval',label:'固定间隔'},
  {value:'silence',label:'一段时间没有聊天'},{value:'manual',label:'仅手动运行'},
]
const stepOptions=[
  {value:'task',label:'任务说明'},{value:'tools',label:'按上一步调用工具'},{value:'report',label:'生活化回话'},
  {value:'ai',label:'AI 主动消息'},{value:'fixed',label:'固定消息'},
  {value:'memory',label:'整理记忆'},{value:'prompt',label:'执行提示词'},{value:'mcp',label:'调用 MCP 工具'},
]
const modelKey=(v:{vendorId:string;model:string})=>JSON.stringify([v.vendorId,v.model])
const uid=()=>crypto.randomUUID()
function createTrigger(type:string):WorkflowTrigger{
  if(type==='daily')return {type,time:'09:00',days:[]}
  if(type==='interval')return {type,amount:2,unit:'hours'}
  if(type==='silence')return {type,hours:24,quietStart:'22:00',quietEnd:'08:00'}
  return {type:'manual'}
}
function createStep(type:string):WorkflowStep{
  const id=uid()
  if(type==='fixed')return {id,type,text:'',notify:false}
  if(type==='memory'||type==='report')return {id,type}
  if(type==='task')return {id,type,prompt:''}
  if(type==='tools')return {id,type,tools:[],toolMode:'auto'}
  if(type==='mcp')return {id,type,prompt:'',tools:[],toolMode:'auto'}
  if(type==='prompt')return {id,type,prompt:'',output:'folded'}
  return {id,type:'ai',prompt:'',recent:true,context:true,notify:true}
}

function taskSteps(prompt:string,tools:WorkflowMcpTool[]=[],toolMode:'auto'|'manual'='auto'):WorkflowStep[]{
  return [{id:uid(),type:'task',prompt},{id:uid(),type:'tools',tools,toolMode},{id:uid(),type:'report'}]
}
function getTemplate(template:string):Pick<Workflow,'name'|'trigger'|'steps'>{
  if(template==='tool-task')return {name:'',trigger:{type:'manual'},steps:taskSteps('去花园论坛逛逛')}
  if(template==='memory')return {name:'睡前自动整理记忆',trigger:{type:'daily',time:'22:30',days:[]},steps:[createStep('memory')]}
  const silence=template==='silence'
  return {name:silence?'久未对话主动关心':'每日定时问候',trigger:createTrigger(template),steps:[{
    id:uid(),type:'ai',prompt:silence?'自然地问候近况，不催促回复。':'用你的语气自然地问候，不说明这是定时消息。',
    recent:true,context:true,notify:true,
  }]}
}

export function WorkflowPanel(props:WorkflowPanelProps){
  const {scope,people,defaultAssistant,models,workflows,requestNew,widgets=[],onSave,onRun,onMigrate}=props
  const [draft,setDraft]=useState<Workflow|null>(null)
  const [notice,setNotice]=useState('')
  const [editing,setEditing]=useState(false)
  const [busy,setBusy]=useState<Record<string,boolean>>({})
  const active=useRef(true)
  const revision=useRef(0)
  const lastRequest=useRef(requestNew)
  const previousScope=useRef(scope)
  const busyRef=useRef(new Set<string>())
  const editorBusy=useRef(false)
  const all=!scope||scope==='all'
  const target=all?(people.some(p=>p.id===defaultAssistant)?defaultAssistant:people[0]?.id||''):scope
  const exists=people.some(p=>p.id===target)

  useEffect(()=>{active.current=true;return()=>{active.current=false;revision.current++}},[])
  function close(){
    ++revision.current
    setDraft(null);setEditing(false);setNotice('')
  }
  function newDraft(template?:string){
    if(!target||!exists||editorBusy.current)return
    const now=Date.now();++revision.current
    setNotice('');setEditing(false)
    setDraft({id:uid(),assistantId:target,enabled:true,
      ...(template?getTemplate(template):{name:'',trigger:{type:'manual'},steps:[createStep('ai')]}),
      createdAt:now,updatedAt:now})
  }
  useEffect(()=>{
    previousScope.current=scope
    if(lastRequest.current!==requestNew){lastRequest.current=requestNew;newDraft()}
  },[requestNew,scope,target,exists])
  useEffect(()=>draft?pushBackHandler(()=>{if(!editorBusy.current)close();return true}):undefined,[!!draft])
  function patch(value:Partial<Workflow>){setDraft(current=>current?{...current,...value}:current);setNotice('')}
  function stepPatch(index:number,step:WorkflowStep){
    setDraft(current=>current?{...current,steps:current.steps.map((old,i)=>i===index?step:old)}:current)
  }
  function move(index:number,offset:number){
    setDraft(current=>{
      if(!current||!current.steps[index+offset])return current
      const steps=[...current.steps];[steps[index],steps[index+offset]]=[steps[index+offset],steps[index]]
      return {...current,steps}
    })
  }
  async function perform(id:string,action:()=>Promise<unknown>,success:string){
    if(busyRef.current.has(id))return
    busyRef.current.add(id)
    setBusy(current=>({...current,[id]:true}));setNotice('')
    const startingScope=previousScope.current, startingRevision=revision.current
    const relevant=()=>active.current&&startingScope===previousScope.current&&startingRevision===revision.current
    try{await action();if(relevant()&&success)setNotice(success)}
    catch(error){if(relevant())setNotice(error instanceof Error?error.message:'操作失败，请重试')}
    finally{busyRef.current.delete(id);if(active.current)setBusy(current=>{const next={...current};delete next[id];return next})}
  }
  async function save(event:FormEvent<HTMLFormElement>){
    event.preventDefault()
    if(!draft||editorBusy.current)return
    if(!people.some(p=>p.id===draft.assistantId)||!draft.steps.length){setNotice('请选择助手并添加至少一个步骤');return}
    if(draft.steps.some(s=>('prompt' in s&&!s.prompt.trim())||(s.type==='fixed'&&!s.text.trim()))){setNotice('请填写每个步骤的消息或提示词');return}
    if(draft.steps.some(step=>(step.type==='mcp'||step.type==='tools')&&!workflowMcpAuto(step)&&!step.tools.length)){setNotice('请勾选此工作流允许调用的工具');return}
    if(draft.trigger.type==='silence'&&!!draft.trigger.quietStart!==!!draft.trigger.quietEnd){setNotice('请同时填写勿扰时段的开始和结束，或全部留空');return}
    if(draft.steps.some(step=>step.type==='prompt'&&step.widgetId&&!widgets.some(w=>w.assistantId===draft.assistantId&&w.id===step.widgetId))){setNotice('请选择当前助手可用的小组件，或清空小组件目标');return}
    editorBusy.current=true
    const currentRevision=revision.current
    const tryRun=(event.nativeEvent as SubmitEvent).submitter?.getAttribute('value')==='test'
    const generatedName=workflowTriggerSummary(draft.trigger)+' · '+workflowStepsSummary(draft.steps)
    try{
      await perform(draft.id,async()=>{
        const saved=await onSave({...draft,name:draft.name.trim()||generatedName.slice(0,80),updatedAt:Date.now()})
        let result='工作流已保存'
        if(tryRun){
          try{await onRun(saved.id);result='工作流已保存，试运行已完成'}
          catch(error){result='工作流已保存，试运行失败：'+(error instanceof Error?error.message:'请重试')}
        }
        if(active.current&&revision.current===currentRevision){close();setNotice(result)}
      },'')
    }finally{editorBusy.current=false}
  }
  const message=notice&&<p role="status" className="workflow-note">{notice}</p>
  if(draft)return <section className="workflow-panel" aria-label="工作流编辑">
    <form onSubmit={save} className="workflow-editor">
      <header><h2>{editing?'编辑工作流':'新建工作流'}</h2></header>
      <fieldset disabled={!!busy[draft.id]}>
        <label className="workflow-field">名称<input maxLength={80} value={draft.name} placeholder="留空自动命名" onChange={e=>patch({name:e.target.value})}/></label>
        <div className="workflow-field"><span>运行助手</span><SoftSelect ariaLabel="运行助手" disabled={editing||!!busy[draft.id]} value={draft.assistantId}
          options={people.map(p=>({value:p.id,label:p.name}))} onChange={assistantId=>patch({assistantId,steps:draft.steps.map(step=>step.type==='prompt'?{...step,widgetId:undefined}:(step.type==='mcp'||step.type==='tools')?{...step,tools:[],toolMode:'auto'}:step)})}/></div>
        <Check label="启用工作流" checked={draft.enabled} onChange={enabled=>patch({enabled})}/>
        <section className="workflow-block" aria-label="触发条件"><h3>触发条件</h3>
          <Select label="触发方式" value={draft.trigger.type} options={triggerOptions} onChange={value=>patch({trigger:createTrigger(value)})}/>
          <TriggerEditor trigger={draft.trigger} onChange={trigger=>patch({trigger})}/>
        </section>
        <section className="workflow-block" aria-label="执行步骤"><h3>执行步骤</h3>
          {draft.steps.map((step,index)=><div className="workflow-step" key={step.id}>
            <div className="workflow-step-header">
              <b>步骤 {index+1}</b>
              <button data-icon-action="" type="button" disabled={index===0} aria-label={'上移步骤 '+(index+1)} onClick={()=>move(index,-1)}><IconArrowUp size={15}/></button>
              <button data-icon-action="" type="button" disabled={index===draft.steps.length-1} aria-label={'下移步骤 '+(index+1)} onClick={()=>move(index,1)}><IconArrowDown size={15}/></button>
              <button data-icon-action="" type="button" aria-label={'删除步骤 '+(index+1)} onClick={()=>patch({steps:draft.steps.filter(row=>row.id!==step.id)})}><IconTrash size={15}/></button>
            </div>
            <Select label={'步骤 '+(index+1)+' 类型'} value={step.type} options={stepOptions} onChange={type=>{
              const next=createStep(type)
              stepPatch(index,{...next,id:step.id,...('prompt' in next&&'prompt' in step?{prompt:step.prompt}:{})})
            }}/>
            <StepEditor step={step} assistantId={draft.assistantId} models={models} widgets={widgets.filter(w=>w.assistantId===draft.assistantId)} onChange={value=>stepPatch(index,value)}/>
          </div>)}
          {draft.steps.length===1&&draft.steps[0].type==='mcp'&&<button type="button" className="workflow-add-step" onClick={()=>{
            const step=draft.steps[0];if(step.type==='mcp')patch({steps:taskSteps(step.prompt,step.tools,workflowMcpAuto(step)?'auto':'manual')})
          }}>拆成三步，只写一次任务</button>}
          <button type="button" className="workflow-add-step" onClick={()=>patch({steps:[...draft.steps,createStep('ai')]})}><IconPlus size={15}/> 添加步骤</button>
        </section>
      </fieldset>
      {message}
      <footer className="workflow-editor-actions"><button disabled={!!busy[draft.id]} type="submit" value="save">{busy[draft.id]?'正在保存…':'保存工作流'}</button><button type="submit" value="test" disabled={!!busy[draft.id]}>保存并试运行一次</button><button disabled={!!busy[draft.id]} type="button" onClick={close}>取消</button></footer>
    </form>
  </section>

  return <section className="workflow-panel" aria-label="自主生活">
    <AlarmList people={people} scope={scope} defaultAssistant={target} onTrialRun={props.onTrialRun}/>
    {!!workflows.some(w=>w.enabled)&&onMigrate&&<section className="workflow-block"><p className="workflow-note">还有旧定时没转过来。</p><button type="button" onClick={()=>void perform('migrate',async()=>{setNotice(await onMigrate())},'')}>转成定时任务</button></section>}
    {message}
  </section>
}

const alarmKind={checkpoint:'自定闹钟',routine:'每日定时',sentinel:'哨兵查岗'} as const
function AlarmList({people,scope,defaultAssistant,onTrialRun}:{people:{id:string;name:string}[];scope:string;defaultAssistant:string;onTrialRun?:WorkflowPanelProps['onTrialRun']}){
  const [,setTick]=useState(0)
  const [wake,setWake]=useState<any>(null)
  useEffect(()=>{void autonomyWakeStatus().then(setWake)},[])
  const [form,setForm]=useState<any>(null)
  const [trial,setTrial]=useState<Record<string,string>>({})
  useEffect(()=>{
    const refresh=()=>setTick(t=>t+1)
    window.addEventListener(LIFE_EVENT,refresh)
    const timer=setInterval(refresh,30000)
    return ()=>{window.removeEventListener(LIFE_EVENT,refresh);clearInterval(timer)}
  },[])
  const targets=people.filter(person=>!scope||scope==='all'||person.id===scope)
  const rows=targets.flatMap(person=>listAlarms(person.id).map((alarm:any)=>({...alarm,assistantId:person.id,assistantName:person.name})))
    .sort((a:any,b:any)=>(a.wakeAt||Infinity)-(b.wakeAt||Infinity))
  async function remove(row:any){
    if(!await confirmDialog({title:'删除定时任务',message:'永久删除'+row.assistantName+'的'+alarmKind[row.kind as keyof typeof alarmKind]+'？',confirmLabel:'删除',danger:true}))return
    cancelAlarm(row.assistantId,row.kind,row.id);setTick(t=>t+1)
  }
  function openNew(){setForm({kind:'routine',assistantId:defaultAssistant||people[0]?.id||'',name:'',instruction:'',time:'10:00',days:[],minutes:60,at:''})}
  function openEdit(row:any){
    if(row.kind==='routine')setForm({kind:'routine',id:row.id,assistantId:row.assistantId,name:row.name||'',instruction:row.reason||'',time:row.time,days:row.days||[]})
    else if(row.kind==='checkpoint')setForm({kind:'checkpoint',assistantId:row.assistantId,name:'',instruction:row.reason||'',minutes:Math.max(1,Math.round((row.paused?row.remainingMs:row.wakeAt-Date.now())/60000))})
    else setForm({kind:'sentinel',assistantId:row.assistantId,name:'',instruction:'',minutes:Math.max(1,Math.round((row.paused?row.remainingMs:row.wakeAt-Date.now())/60000))})
  }
  function saveForm(e:FormEvent){e.preventDefault();if(!form)return
    let ok:any=null
    if(form.kind==='routine')ok=form.id?updateRoutine(form.assistantId,form.id,form):addRoutine(form.assistantId,{...form,id:'routine-user-'+Date.now()})
    else if(form.kind==='checkpoint')ok=setCheckpoint(form.assistantId,{goal:form.instruction,reason:form.instruction,wakeInMinutes:Number(form.minutes)})
    else ok=setSentinelCheck(form.assistantId,Number(form.minutes))
    if(ok){setForm(null);setTick(t=>t+1)}
  }
  return <section className="workflow-list workflow-block" aria-label="定时任务、闹钟与哨兵">
    <h3>定时任务、闹钟与哨兵</h3>
    <p className="workflow-note">他定的和你定的都在这里，能新建、编辑、取消。没有就是没定上。</p>
    {wake?.available&&!wake.exact&&<p className="workflow-note">精确闹钟还没授权，后台唤醒可能不准时。<button type="button" onClick={()=>void openExactAlarmSettings()}>去授权</button></p>}
    {wake?.available&&wake.exact&&<p className="workflow-note">后台精确闹钟已授权。</p>}
    <button type="button" className="workflow-add-step" onClick={openNew}><IconPlus size={15}/> 新建定时 / 闹钟 / 哨兵</button>
    {form&&<form className="workflow-editor" onSubmit={saveForm}>
      <Select label="类型" value={form.kind} options={[{value:'routine',label:'每日定时'},{value:'checkpoint',label:'一次性闹钟'},{value:'sentinel',label:'哨兵查岗'}]} onChange={kind=>setForm({...form,kind,id:undefined})}/>
      <div className="workflow-field"><span>助手</span><SoftSelect ariaLabel="助手" value={form.assistantId} options={people.map(p=>({value:p.id,label:p.name}))} onChange={assistantId=>setForm({...form,assistantId})}/></div>
      {form.kind==='routine'&&<>
        <label className="workflow-field">名称<input maxLength={80} value={form.name} placeholder="比如 论坛探索" onChange={e=>setForm({...form,name:e.target.value})}/></label>
        <div className="workflow-field"><span>每天时间</span><TimeSelect label="每天时间" value={form.time} onChange={time=>setForm({...form,time})}/></div>
        <div className="workflow-days" aria-label="星期">{[1,2,3,4,5,6,0].map((day,i)=><Check key={day} label={'周'+'一二三四五六日'[i]} checked={(form.days||[]).includes(day)} onChange={c=>setForm({...form,days:c?[...(form.days||[]),day]:(form.days||[]).filter((x:number)=>x!==day)})}/>)}</div>
        <p className="workflow-note">不勾星期就是每天。</p>
      </>}
      {form.kind!=='routine'&&<label className="workflow-field">{form.kind==='sentinel'?'多少分钟后查岗':'多少分钟后唤醒'}<input type="number" min={1} max={10080} required value={form.minutes} onChange={e=>setForm({...form,minutes:e.target.value})}/></label>}
      {form.kind!=='sentinel'&&<ExpandableTextarea fieldLabel={form.kind==='routine'?'到点做什么':'唤醒理由 / 要做什么'} fieldClassName="workflow-text" required rows={2} value={form.instruction} onChange={e=>setForm({...form,instruction:e.target.value})}/>}
      <footer className="workflow-editor-actions"><button type="submit">{form.id?'保存修改':'设定'}</button><button type="button" onClick={()=>setForm(null)}>取消</button></footer>
    </form>}
    <LifeWorkflowCards people={targets} onTrialRun={onTrialRun} trial={trial} setTrial={setTrial} refresh={()=>setTick(t=>t+1)}/>
    {!rows.length&&!form&&<p className="workflow-note workflow-empty">现在没有任何定时任务、闹钟或哨兵。</p>}
    {rows.map((row:any)=>{
      const key=row.assistantId+':'+row.kind+':'+row.id
      return <details className="workflow-alarm" key={key}>
        <summary><b>{row.assistantName} · {alarmKind[row.kind as keyof typeof alarmKind]}{row.name?' · '+row.name:''}</b><span>{row.paused?'已取消':row.kind==='routine'?row.time:row.wakeAt?new Date(row.wakeAt).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit'}):'—'}</span></summary>
        <div className="workflow-alarm-actions">
          {row.kind!=='sentinel'&&onTrialRun&&<button type="button" disabled={trial[key]==='running'} onClick={()=>{setTrial(t=>({...t,[key]:'running'}));void onTrialRun(row.assistantId,row).then(msg=>setTrial(t=>({...t,[key]:msg}))).catch((e:any)=>setTrial(t=>({...t,[key]:'试运行失败：'+(e instanceof Error?e.message:'请重试')})))}}>{trial[key]==='running'?'试运行中…':'试运行'}</button>}
          <button type="button" onClick={()=>openEdit(row)}>编辑</button>
          <details className="workflow-alarm-more"><summary>更多</summary><div>
            <button type="button" onClick={()=>{setAlarmPaused(row.assistantId,row.kind,row.id,!row.paused);setTick(t=>t+1)}}>{row.paused?'恢复':'取消'}</button>
            <button type="button" onClick={()=>void remove(row)}>删除</button>
          </div></details>
        </div>
        <p>下次唤醒：{!row.paused&&row.wakeAt?<time dateTime={new Date(row.wakeAt).toISOString()}>{new Date(row.wakeAt).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',weekday:'short'})}</time>:'—'}
          {row.kind==='routine'&&<> · {row.days?.length?'周'+row.days.map((d:number)=>'日一二三四五六'[d]).join('、'):'每天'} {row.time}</>} · {row.status}</p>
        {row.reason&&<p className="workflow-note">{row.kind==='routine'?'做什么':'理由'}：{row.reason}</p>}
        {row.lastFiredDay&&<p className="workflow-note">上次执行：{row.lastFiredDay}</p>}
        {trial[key]&&trial[key]!=='running'&&<p className="workflow-note" role="status">{trial[key]}</p>}
      </details>
    })}
  </section>
}

function LifeWorkflowCards({people,onTrialRun,trial,setTrial,refresh}:{people:{id:string;name:string}[];onTrialRun?:WorkflowPanelProps['onTrialRun'];trial:Record<string,string>;setTrial:any;refresh:()=>void}){
  const cards=people.flatMap(person=>listLifeWorkflows(person.id).map((w:any)=>({...w,assistantId:person.id,assistantName:person.name})))
  const fmt=(at:number)=>at?new Date(at).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'}):'—'
  return <section aria-label="他们自己的工作流">
    <h3>他们自己的工作流</h3>
    <p className="workflow-note">工作流是给他们自己定的，你能看、能暂停、能试运行，不替他们排。</p>
    {!cards.length&&<p className="workflow-note">他们还没给自己定工作流。聊起来时他们会自己定。</p>}
    {cards.map((w:any)=>{
      const key=w.assistantId+':workflow:'+w.id
      const last=w.runs?.at(-1)
      return <article className="life-workflow-card" key={key}>
        <header><b>{w.name}</b><span>{w.assistantName}</span></header>
        <ol className="life-workflow-steps">
          {w.steps.map((st:any,i:number)=><li key={i}><i/>{st.text}</li>)}
        </ol>
        <p className="life-workflow-meta">{last?<>上次跑：{fmt(last.at)}{last.trial?'（试运行）':''}{last.failed?' · 没跑成':''} ✓</>:'还没跑过'}
          {' · '}下次唤醒：{w.paused?'已暂停':w.nextWakeAt?fmt(w.nextWakeAt):'未定'}{w.nextWakeReason?'（'+w.nextWakeReason+'）':''}</p>
        <div className="workflow-alarm-actions">
          {onTrialRun&&<button type="button" disabled={trial[key]==='running'} onClick={()=>{setTrial((t:any)=>({...t,[key]:'running'}));void onTrialRun(w.assistantId,{kind:'workflow',id:w.id,name:w.name,steps:w.steps}).then(msg=>setTrial((t:any)=>({...t,[key]:msg}))).catch((e:any)=>setTrial((t:any)=>({...t,[key]:'试运行失败：'+(e instanceof Error?e.message:'请重试')})))}}>{trial[key]==='running'?'试运行中…':'试运行 ›'}</button>}
          <button type="button" onClick={()=>{setLifeWorkflowPaused(w.assistantId,w.id,!w.paused);refresh()}}>{w.paused?'恢复':'暂停'}</button>
        </div>
        {!!w.runs?.length&&<details className="workflow-receipt"><summary>执行记录<span className="workflow-receipt-arrow"/></summary>
          <div className="workflow-receipt-content"><ol>{[...w.runs].reverse().map((r:any,i:number)=><li key={i}>
            <b>{fmt(r.at)}{r.trial?' · 试运行':''}{r.failed?' · 没跑成':''}</b>
            <small>调用工具 {r.toolCalls||0} 次{r.nextWakeAt?' · 下次唤醒 '+fmt(r.nextWakeAt):' · 没定下一次唤醒'}</small>
            {r.summary&&<p className="workflow-receipt-text">{r.summary}</p>}
          </li>)}</ol></div>
        </details>}
        {trial[key]&&trial[key]!=='running'&&<p className="workflow-note" role="status">{trial[key]}</p>}
      </article>
    })}
  </section>
}

function Check({label,ariaLabel,checked,onChange,disabled}:{label:string;ariaLabel?:string;checked:boolean;onChange:(value:boolean)=>void;disabled?:boolean}){
  return <label className="workflow-check"><span>{label}</span><input type="checkbox" aria-label={ariaLabel} checked={checked} disabled={disabled} onChange={e=>onChange(e.target.checked)}/></label>
}
function Select({label,value,options,onChange}:{label:string;value:string;options:{value:string;label:string}[];onChange:(value:string)=>void}){
  return <div className="workflow-field"><span>{label}</span><SoftSelect ariaLabel={label} value={value} options={options} onChange={onChange}/></div>
}
function TriggerEditor({trigger,onChange}:{trigger:WorkflowTrigger;onChange:(trigger:WorkflowTrigger)=>void}){
  if(trigger.type==='manual')return <p className="workflow-note">只在你点击「立即运行」后执行。</p>
  if(trigger.type==='daily')return <>
    <div className="workflow-field"><span>执行时间</span><TimeSelect label="执行时间" value={trigger.time} onChange={time=>onChange({...trigger,time})}/></div>
    <div className="workflow-days workflow-days-presets" role="group" aria-label="重复周期">
      {([{label:'每天',days:[]},{label:'工作日',days:[1,2,3,4,5]},{label:'周末',days:[0,6]}]).map(preset=><button
        type="button" key={preset.label} aria-pressed={trigger.days.length===preset.days.length&&preset.days.every(day=>trigger.days.includes(day))}
        onClick={()=>onChange({...trigger,days:preset.days})}>{preset.label}</button>)}
    </div>
    <div className="workflow-days" aria-label="自定义星期">{[1,2,3,4,5,6,0].map((day,index)=><Check key={day} label={'周'+'一二三四五六日'[index]} checked={trigger.days.includes(day)}
      onChange={checked=>onChange({...trigger,days:checked?[...trigger.days,day]:trigger.days.filter(x=>x!==day)})}/>)}</div>
    <p className="workflow-note">未勾选时每天执行。</p>
  </>
  if(trigger.type==='interval')return <>
    <label className="workflow-field">间隔<input aria-label="间隔" type="number" required step={1} min={1} max={trigger.unit==='minutes'?525600:trigger.unit==='hours'?8760:365} value={trigger.amount||''} onChange={e=>onChange({...trigger,amount:Number(e.target.value)})}/></label>
    <Select label="间隔单位" options={[{value:'minutes',label:'分钟'},{value:'hours',label:'小时'},{value:'days',label:'天'}]} value={trigger.unit} onChange={value=>onChange({...trigger,unit:value as typeof trigger.unit})}/>
  </>
  return <>
    <label className="workflow-field">未聊天小时数<input type="number" required step={1} min={1} max={8760} value={trigger.hours||''} onChange={e=>onChange({...trigger,hours:Number(e.target.value)})}/></label>
    <div className="workflow-field"><span>勿扰时段开始</span><TimeSelect label="勿扰时段开始" value={trigger.quietStart} onChange={quietStart=>onChange({...trigger,quietStart})}/></div>
    <div className="workflow-field"><span>勿扰时段结束</span><TimeSelect label="勿扰时段结束" value={trigger.quietEnd} onChange={quietEnd=>onChange({...trigger,quietEnd})}/></div>
    <p className="workflow-note">每段静默只触发一次，用户再发消息后重新计时。</p>
  </>
}
function StepEditor({step,assistantId,models,widgets,onChange}:{step:WorkflowStep;assistantId:string;models:WorkflowPanelProps['models'];widgets:NonNullable<WorkflowPanelProps['widgets']>;onChange:(step:WorkflowStep)=>void}){
  if(step.type==='task')return <ExpandableTextarea fieldLabel="要执行的任务" fieldClassName="workflow-text" required rows={2} value={step.prompt} onChange={e=>onChange({...step,prompt:e.target.value})}/>
  if(step.type==='report')return <p className="workflow-note">用平时聊天的语气，在原助手的聊天窗说实际做了什么。这里不用填提示词。</p>
  if(step.type==='mcp'||step.type==='tools')return <>
    {step.type==='mcp'?<ExpandableTextarea fieldLabel="要执行的任务" fieldClassName="workflow-text" required rows={2} value={step.prompt} onChange={e=>onChange({...step,prompt:e.target.value})}/>:<p className="workflow-note">按第一步的任务调用工具，不用再填提示词。</p>}
    <Select label="工具选择" value={workflowMcpAuto(step)?'auto':'manual'} options={[
      {value:'auto',label:'助手按任务挑（推荐）'},{value:'manual',label:'只用我勾选的工具'},
    ]} onChange={mode=>onChange({...step,toolMode:mode==='manual'?'manual':'auto'})}/>
    {workflowMcpAuto(step)?<p className="workflow-note">只从已绑定、允许的 MCP 里选。花园删帖要在任务里写清目标或范围；付款等不进自动范围。</p>:
      <WorkflowMcpPicker assistantId={assistantId} tools={step.tools} onChange={tools=>onChange({...step,tools})}/>}
  </>
  if(step.type==='memory')return <p className="workflow-note">只执行不联网的记忆整理，不调用模型。</p>
  if(step.type==='fixed')return <>
    <ExpandableTextarea fieldLabel="消息正文" fieldClassName="workflow-text" required rows={2} value={step.text} onChange={e=>onChange({...step,text:e.target.value})}/>
    <Check label="发送通知" checked={step.notify} onChange={notify=>onChange({...step,notify})}/>
  </>
  if(step.type==='prompt'){
    const options=[{value:'',label:'不写入小组件'},...widgets.map(w=>({value:w.id,label:w.label}))]
    if(step.widgetId&&!options.some(o=>o.value===step.widgetId))options.push({value:step.widgetId,label:'原小组件已不可用'})
    return <>
    <ExpandableTextarea fieldLabel="提示词" fieldClassName="workflow-text" required rows={2} value={step.prompt} onChange={e=>onChange({...step,prompt:e.target.value})}/>
    <Select label="结果展示" value={step.output==='background'&&!step.widgetId?'folded':step.output} options={[
      {value:'folded',label:'常聊窗口 · 折叠细线'},{value:'chat',label:'常聊窗口 · 普通消息'},
      ...(step.widgetId?[{value:'background',label:'只更新小组件'}]:[]),
    ]} onChange={value=>onChange({...step,output:value==='chat'?'chat':value==='background'&&step.widgetId?'background':'folded'})}/>
    {options.length>1&&<Select label="写入小组件" value={step.widgetId||''} options={options} onChange={value=>onChange({...step,widgetId:value||undefined})}/>}
  </>}
  const selected=step.model?modelKey(step.model):''
  const options=[{value:'',label:'跟随助手当前模型'},...models.map(m=>({value:modelKey(m),label:m.label}))]
  if(step.model&&!options.some(o=>o.value===selected))options.push({value:selected,label:step.model.model+'（不可用）'})
  return <>
    <ExpandableTextarea fieldLabel="消息提示词" fieldClassName="workflow-text" required rows={2} value={step.prompt} onChange={e=>onChange({...step,prompt:e.target.value})}/>
    <details className="workflow-model"><summary>高级 · 模型</summary><Select label="模型" value={selected} options={options} onChange={value=>{const found=models.find(m=>modelKey(m)===value);onChange({...step,model:found?{vendorId:found.vendorId,model:found.model}:undefined})}}/></details>
    <Check label="附带近期聊天" checked={step.recent} onChange={recent=>onChange({...step,recent})}/>
    <Check label="参考记忆和已开启的信息注入" checked={step.context} onChange={context=>onChange({...step,context})}/>
    <Check label="发送通知" checked={step.notify} onChange={notify=>onChange({...step,notify})}/>
  </>
}


function WorkflowMcpPicker({assistantId,tools,onChange}:{assistantId:string;tools:WorkflowMcpTool[];onChange:(tools:WorkflowMcpTool[])=>void}){
  const [open,setOpen]=useState(false),[refresh,setRefresh]=useState(0),[filter,setFilter]=useState('')
  const [catalog,setCatalog]=useState<{owner:string;refresh:number;rows:(WorkflowMcpTool&{service:string})[];error:string}|null>(null)
  useEffect(()=>{
    if(!open||!assistantId)return
    const controller=new AbortController()
    void loadChatMcpMount(apiFetch,assistantId,controller.signal).then(mount=>{
      if(controller.signal.aborted)return
      const rows=[...mount.routes.values()].map(route=>({connectionId:route.id,name:route.name,service:route.connectionName}))
      setCatalog({owner:assistantId,refresh,rows,error:mount.stats.status!=='loaded'?'读取工具目录失败，点刷新再试。':rows.length?'':'这个助手还没有可用的 MCP 工具。'})
    }).catch(()=>{if(!controller.signal.aborted)setCatalog({owner:assistantId,refresh,rows:[],error:'读取工具目录失败，点刷新再试。'})})
    return ()=>controller.abort()
  },[open,assistantId,refresh])
  const current=catalog?.owner===assistantId&&catalog.refresh===refresh?catalog:null
  const selected=new Set(tools.map(t=>workflowMcpKey(t.connectionId,t.name)))
  const available=new Set(current?.rows.map(t=>workflowMcpKey(t.connectionId,t.name)))
  const remove=(tool:WorkflowMcpTool)=>onChange(tools.filter(t=>workflowMcpKey(t.connectionId,t.name)!==workflowMcpKey(tool.connectionId,tool.name)))
  return <details className="workflow-mcp-picker" onToggle={e=>setOpen(e.currentTarget.open)}>
    <summary>允许调用的工具 · 已选 {tools.length}</summary>
    {open&&<>
      <p className="workflow-note">助手只从你勾选的工具里按任务选择。会改动外部服务的工具，只在你愿意让它定时执行时勾选。</p>
      <div className="workflow-mcp-search"><input aria-label="搜索 MCP 工具" placeholder="搜索服务或工具" value={filter} onChange={e=>setFilter(e.target.value)}/><button type="button" onClick={()=>setRefresh(x=>x+1)}>刷新</button></div>
      {!current?<p className="workflow-note" role="status">正在读取当前助手的 MCP 工具…</p>:current.error&&<p className="workflow-note" role="status">{current.error}</p>}
      <div className="workflow-mcp-choices">
        {current?.rows.filter(t=>!filter.trim()||[t.service,t.name].some(value=>value.toLowerCase().includes(filter.trim().toLowerCase()))).map(tool=>{
          const key=workflowMcpKey(tool.connectionId,tool.name),checked=selected.has(key)
          return <label key={key}><input type="checkbox" checked={checked} disabled={!checked&&tools.length>=12}
            onChange={e=>e.target.checked?onChange([...tools,{connectionId:tool.connectionId,name:tool.name}]):remove(tool)}/><span>{tool.service} · {tool.name}</span></label>
        })}
        {current&&tools.filter(tool=>!available.has(workflowMcpKey(tool.connectionId,tool.name))).map(tool=><label key={workflowMcpKey(tool.connectionId,tool.name)}>
          <input type="checkbox" checked onChange={()=>remove(tool)}/><span>{tool.name}（暂不可用，取消勾选可移除）</span>
        </label>)}
      </div>
    </>}
  </details>
}
