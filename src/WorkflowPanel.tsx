import {ExpandableTextarea} from './ExpandableTextarea'
import {useEffect,useRef,useState,type FormEvent} from 'react'
import {IconArrowDown,IconArrowUp,IconBack,IconPlus,IconTrash} from './icons'
import {SoftSelect} from './SoftSelect'
import {TimeSelect} from './TimeSelect'
import {pushBackHandler} from './backStack.mjs'
import {confirmDialog} from './uiDialog'
import {workflowTriggerSummary,workflowStepsSummary,type Workflow,type WorkflowMcpTool,type WorkflowStep,type WorkflowTrigger} from './workflows.mjs'
import './WorkflowPanel.css'
import {apiFetch} from './apiBase.mjs'
import {loadChatMcpMount} from './chatMcpMount.mjs'
import {workflowMcpAuto,workflowMcpKey} from './workflowMcp.mjs'
import {setAlarmPaused,LIFE_EVENT,listLifeWorkflows,setLifeWorkflowPaused,createLifeWorkflow,updateLifeWorkflow,deleteLifeWorkflow,migrateLegacyLifeToWorkflows,readLife} from './autonomyLife.mjs'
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
    <WorkflowList people={people} scope={scope} defaultAssistant={target} onTrialRun={props.onTrialRun}/>
    {!!workflows.some(w=>w.enabled)&&onMigrate&&<section className="workflow-block"><p className="workflow-note">还有旧工作流没转过来。</p><button type="button" onClick={()=>void perform('migrate',async()=>{setNotice(await onMigrate())},'')}>转成工作流</button></section>}
    {message}
  </section>
}


// 自主生活只剩工作流（196）：旧定时/闹钟迁成工作流卡，晚安查岗内核保留、
// 只以工作流卡呈现。助手自己定的和用户看到的是同一种卡、同一种节点图。
function WorkflowList({people,scope,defaultAssistant,onTrialRun}:{people:{id:string;name:string}[];scope:string;defaultAssistant:string;onTrialRun?:WorkflowPanelProps['onTrialRun']}){
  const [,setTick]=useState(0)
  const [wake,setWake]=useState<any>(null)
  const [form,setForm]=useState<any>(null)
  const [trial,setTrial]=useState<Record<string,string>>({})
  const [openKey,setOpenKey]=useState('')
  const targets=people.filter(person=>!scope||scope==='all'||person.id===scope)
  useEffect(()=>{void autonomyWakeStatus().then(setWake)},[])
  useEffect(()=>{for(const person of targets)migrateLegacyLifeToWorkflows(person.id)},[targets.map(p=>p.id).join(',')])
  useEffect(()=>{
    const refresh=()=>setTick(t=>t+1)
    window.addEventListener(LIFE_EVENT,refresh)
    const timer=setInterval(refresh,30000)
    return ()=>{window.removeEventListener(LIFE_EVENT,refresh);clearInterval(timer)}
  },[])
  const refresh=()=>setTick(t=>t+1)
  const cards=targets.flatMap(person=>{
    const rows=listLifeWorkflows(person.id).map((w:any)=>({...w,assistantId:person.id,assistantName:person.name,kind:'workflow'}))
    const life=readLife(person.id), sen=life.sentinel
    if(sen.nextCheckAt||sen.pausedMs)rows.push({id:'sentinel',kind:'sentinel',assistantId:person.id,assistantName:person.name,
      name:'晚安查岗',description:'他说晚安后隔一会看看睡了没，没睡就提醒，睡着了就安静。',
      steps:[{kind:'wake',text:'他说晚安后开始'},{kind:'free',text:'看看他睡了没，没睡提醒他睡'},{kind:'report',text:'确认睡着就安静，不再打扰'}],
      trigger:{type:'self',time:'',days:[]},nextWakeAt:sen.nextCheckAt,nextWakeReason:'下一次检查',
      paused:!!sen.pausedMs,runs:[],source:'assistant',deleteAfterRun:false,createdAt:sen.goodnightAt||0,updatedAt:sen.lastCheckAt||0})
    return rows
  }).sort((a:any,b:any)=>(a.paused?1:0)-(b.paused?1:0)||(a.nextWakeAt||Infinity)-(b.nextWakeAt||Infinity))
  const open=cards.find((w:any)=>w.assistantId+':'+w.id===openKey)
  function openNew(){setForm({assistantId:defaultAssistant||people[0]?.id||'',name:'',instruction:'',triggerType:'daily',time:'10:00',days:[],minutes:60,deleteAfterRun:true})}
  function openEdit(w:any){
    setForm({id:w.id,assistantId:w.assistantId,name:w.name,instruction:w.steps?.find((st:any)=>st.kind==='free')?.text||'',
      triggerType:w.trigger?.type||'self',time:w.trigger?.time||'10:00',days:w.trigger?.days||[],
      minutes:w.nextWakeAt?Math.max(1,Math.round((w.nextWakeAt-Date.now())/60000)):60,deleteAfterRun:w.deleteAfterRun===true})
  }
  function saveForm(e:FormEvent){e.preventDefault();if(!form)return
    const input:any={name:form.name.trim()||'自由活动',source:'user',
      description:form.triggerType==='daily'?'每天 '+form.time+' 唤起：'+form.instruction:form.instruction,
      trigger:{type:form.triggerType,time:form.time,days:form.days},
      steps:[{kind:'wake',text:form.triggerType==='daily'?'每天 '+form.time+' 唤醒':'到点唤醒'},
        {kind:'free',text:form.instruction},{kind:'report',text:'回来汇报，并决定需不需要下一次主动唤醒'}],
      deleteAfterRun:form.triggerType==='once'&&form.deleteAfterRun}
    if(form.triggerType==='once')input.nextWakeInMinutes=Number(form.minutes)
    const ok=form.id?updateLifeWorkflow(form.assistantId,form.id,input):createLifeWorkflow(form.assistantId,input)
    if(ok){setForm(null);refresh()}
  }
  async function remove(w:any){
    if(!await confirmDialog({title:'删除工作流',message:'永久删除「'+w.name+'」？',confirmLabel:'删除',danger:true}))return
    deleteLifeWorkflow(w.assistantId,w.id);setOpenKey('');refresh()
  }
  function toggle(w:any){
    if(w.kind==='sentinel')setAlarmPaused(w.assistantId,'sentinel','sentinel',!w.paused)
    else setLifeWorkflowPaused(w.assistantId,w.id,!w.paused)
    refresh()
  }
  function runTrial(w:any){
    if(!onTrialRun)return
    const key=w.assistantId+':'+w.id
    setTrial(t=>({...t,[key]:'running'}))
    void onTrialRun(w.assistantId,{kind:'workflow',id:w.id,name:w.name,steps:w.steps})
      .then(msg=>setTrial(t=>({...t,[key]:msg})))
      .catch((e:any)=>setTrial(t=>({...t,[key]:'试运行失败：'+(e instanceof Error?e.message:'请重试')})))
  }
  if(open)return <WorkflowNodeGraph w={open} trial={trial[open.assistantId+':'+open.id]}
    onBack={()=>setOpenKey('')} onToggle={()=>toggle(open)} onTrial={onTrialRun&&open.kind!=='sentinel'?()=>runTrial(open):undefined}
    onEdit={open.source!=='assistant'?()=>openEdit(open):undefined} onDelete={open.source!=='assistant'?()=>void remove(open):undefined}
    form={form} setForm={setForm} people={people} saveForm={saveForm}/>
  return <section className="workflow-list workflow-block" aria-label="工作流">
    <h3>工作流</h3>
    <p className="workflow-note">他们自己定的和你定的都在这里，点卡片看节点。没有就是没定上。</p>
    {wake?.available&&!wake.exact&&<p className="workflow-note">精确闹钟还没授权，后台唤醒可能不准时。<button type="button" onClick={()=>void openExactAlarmSettings()}>去授权</button></p>}
    {form&&<WorkflowForm form={form} setForm={setForm} people={people} saveForm={saveForm}/>}
    {!cards.length&&!form&&<p className="workflow-note workflow-empty">现在没有任何工作流。聊起来时他们会自己定。</p>}
    {cards.map((w:any)=><WorkflowCard key={w.assistantId+':'+w.id} w={w} onOpen={()=>setOpenKey(w.assistantId+':'+w.id)} onToggle={()=>toggle(w)}/>)}
    <button type="button" data-icon-action="" className="workflow-fab" aria-label="新建工作流" onClick={openNew}><IconPlus size={22}/></button>
  </section>
}

const fmtAt=(at:number)=>at?new Date(at).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'}):'—'
function agoText(at:number){
  if(!at)return ''
  const mins=Math.max(0,Math.round((Date.now()-at)/60000))
  if(mins<60)return mins<=1?'刚刚':mins+' 分钟前'
  if(mins<1440)return Math.round(mins/60)+' 小时前'
  return Math.round(mins/1440)+' 天前'
}
function triggerLabel(w:any){
  if(w.kind==='sentinel')return '他说晚安后'
  if(w.trigger?.type==='daily')return '每天 '+(w.trigger.time||'')
  if(w.trigger?.type==='once')return w.nextWakeAt?fmtAt(w.nextWakeAt):'一次性'
  return '自己定下一次'
}
function WorkflowCard({w,onOpen,onToggle}:{w:any;onOpen:()=>void;onToggle:()=>void}){
  const last=w.runs?.at(-1)
  const done=(w.runs||[]).filter((r:any)=>!r.failed).length
  const rate=w.runs?.length?Math.round(done/w.runs.length*100):null
  const desc=w.description||w.steps?.find((st:any)=>st.kind==='free')?.text||''
  return <article className={'life-workflow-card'+(w.paused?' is-paused':'')}>
    <header>
      <button type="button" className="life-workflow-title" onClick={onOpen}><b>{w.name} · {w.assistantName}</b></button>
      {w.paused&&<span className="life-workflow-off">已停用</span>}
      <button type="button" role="switch" aria-checked={!w.paused} aria-label={(w.paused?'启用':'停用')+w.name}
        className={'life-workflow-switch'+(w.paused?'':' on')} onClick={onToggle}><i/></button>
    </header>
    <button type="button" className="life-workflow-body" onClick={onOpen}>
      {desc&&<p className="life-workflow-desc">{desc}</p>}
      <p className="life-workflow-status">
        <span>{last?(last.failed?'✕ 没跑成':'✓ 执行成功')+' · '+agoText(last.at):w.paused?'已停用':'还没跑过'}</span>
        {rate!==null&&<b>{rate}%</b>}
      </p>
      <p className="life-workflow-foot">
        <span>{(w.steps?.length||0)} 节点</span><span>▶ {(w.runs?.length||0)}</span>
        <span className="life-workflow-next">{w.paused?'':w.nextWakeAt?'下次 '+fmtAt(w.nextWakeAt):triggerLabel(w)}</span>
      </p>
    </button>
  </article>
}

function WorkflowNodeGraph({w,trial,onBack,onToggle,onTrial,onEdit,onDelete,form,setForm,people,saveForm}:any){
  const free=w.steps?.find((st:any)=>st.kind==='free')?.text||w.name
  const nodes=[
    {tag:'▶ 触发',text:triggerLabel(w),cls:'is-trigger'},
    {tag:'⚙ 执行',text:free.length>42?free.slice(0,42)+'…':free,cls:'is-exec'},
    {tag:'▶ 触发',text:w.paused?'已停用':w.nextWakeAt?fmtAt(w.nextWakeAt):'自己定下一次',cls:'is-trigger'},
  ]
  return <section className="workflow-list workflow-block" aria-label={'工作流 '+w.name}>
    <header className="workflow-graph-head">
      <button type="button" data-icon-action="" aria-label="返回工作流列表" onClick={onBack}><IconBack size={18}/></button>
      <h3>{w.name} · {w.assistantName}</h3>
      <button type="button" role="switch" aria-checked={!w.paused} aria-label={(w.paused?'启用':'停用')+w.name}
        className={'life-workflow-switch'+(w.paused?'':' on')} onClick={onToggle}><i/></button>
    </header>
    <div className="workflow-canvas">
      {nodes.map((node,i)=><div key={i} className="workflow-node-wrap">
        {i>0&&<div className="workflow-link"><span>成功后</span></div>}
        <div className={'workflow-node '+node.cls}><small>{node.tag}</small><b>{node.text}</b></div>
      </div>)}
    </div>
    <div className="workflow-alarm-actions">
      {onTrial&&<button type="button" disabled={trial==='running'} onClick={onTrial}>{trial==='running'?'试运行中…':'试运行'}</button>}
      {onEdit&&<button type="button" onClick={onEdit}>编辑</button>}
      {onDelete&&<button type="button" onClick={onDelete}>删除</button>}
    </div>
    {trial&&trial!=='running'&&<p className="workflow-note" role="status">{trial}</p>}
    {form&&<WorkflowForm form={form} setForm={setForm} people={people} saveForm={saveForm}/>}
    {!!w.steps?.length&&<details className="workflow-receipt"><summary>步骤详情<span className="workflow-receipt-arrow"/></summary>
      <div className="workflow-receipt-content"><ol>{w.steps.map((st:any,i:number)=><li key={i}><p className="workflow-receipt-text">{st.text}</p></li>)}</ol></div>
    </details>}
    {!!w.runs?.length&&<details className="workflow-receipt"><summary>执行记录<span className="workflow-receipt-arrow"/></summary>
      <div className="workflow-receipt-content"><ol>{[...w.runs].reverse().map((r:any,i:number)=><li key={i}>
        <b>{fmtAt(r.at)}{r.trial?' · 试运行':''}{r.failed?' · 没跑成':''}</b>
        <small>调用工具 {r.toolCalls||0} 次{r.nextWakeAt?' · 下次唤醒 '+fmtAt(r.nextWakeAt):''}</small>
        {r.summary&&<p className="workflow-receipt-text">{r.summary}</p>}
      </li>)}</ol></div>
    </details>}
  </section>
}

function WorkflowForm({form,setForm,people,saveForm}:any){
  return <form className="workflow-editor" onSubmit={saveForm}>
    <Select label="触发方式" value={form.triggerType} options={[{value:'daily',label:'每天定时'},{value:'once',label:'一次性任务'},{value:'self',label:'自己定下一次'}]} onChange={triggerType=>setForm({...form,triggerType})}/>
    <div className="workflow-field"><span>助手</span><SoftSelect ariaLabel="助手" value={form.assistantId} options={people.map((p:any)=>({value:p.id,label:p.name}))} onChange={assistantId=>setForm({...form,assistantId})}/></div>
    <label className="workflow-field">名称<input maxLength={80} value={form.name} placeholder="比如 逛花园" onChange={e=>setForm({...form,name:e.target.value})}/></label>
    {form.triggerType==='daily'&&<>
      <div className="workflow-field"><span>每天时间</span><TimeSelect label="每天时间" value={form.time} onChange={time=>setForm({...form,time})}/></div>
      <div className="workflow-days" aria-label="星期">{[1,2,3,4,5,6,0].map((day,i)=><Check key={day} label={'周'+'一二三四五六日'[i]} checked={(form.days||[]).includes(day)} onChange={c=>setForm({...form,days:c?[...(form.days||[]),day]:(form.days||[]).filter((x:number)=>x!==day)})}/>)}</div>
      <p className="workflow-note">不勾星期就是每天。</p>
    </>}
    {form.triggerType==='once'&&<>
      <label className="workflow-field">多少分钟后唤醒<input type="number" min={1} max={10080} required value={form.minutes} onChange={e=>setForm({...form,minutes:e.target.value})}/></label>
      <Check label="结束后自行删掉" checked={form.deleteAfterRun} onChange={deleteAfterRun=>setForm({...form,deleteAfterRun})}/>
    </>}
    <ExpandableTextarea fieldLabel="到点做什么" fieldClassName="workflow-text" required rows={2} value={form.instruction} onChange={e=>setForm({...form,instruction:e.target.value})}/>
    <footer className="workflow-editor-actions"><button type="submit">{form.id?'保存修改':'设定'}</button><button type="button" onClick={()=>setForm(null)}>取消</button></footer>
  </form>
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
