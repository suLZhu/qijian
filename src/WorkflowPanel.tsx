import {useEffect,useRef,useState,type FormEvent,type ReactNode} from 'react'
import {IconArrowDown,IconArrowUp,IconEdit,IconPlus,IconSend,IconTrash} from './icons'
import {SoftSelect} from './SoftSelect'
import {pushBackHandler} from './backStack.mjs'
import {confirmDialog} from './uiDialog'
import {workflowTriggerSummary,workflowStepsSummary,type Workflow,type WorkflowStep,type WorkflowTrigger} from './workflows.mjs'
import './WorkflowPanel.css'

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
  renderLegacy?:()=>ReactNode
}
const triggerOptions=[
  {value:'daily',label:'每天定时'},{value:'interval',label:'固定间隔'},
  {value:'silence',label:'一段时间没有聊天'},{value:'manual',label:'仅手动运行'},
]
const stepOptions=[
  {value:'ai',label:'AI 主动消息'},{value:'fixed',label:'固定消息'},
  {value:'memory',label:'整理记忆'},{value:'prompt',label:'执行提示词'},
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
  if(type==='memory')return {id,type}
  if(type==='prompt')return {id,type,prompt:'',output:'background'}
  return {id,type:'ai',prompt:'',recent:true,context:true,notify:true}
}

const templates=[
  {id:'daily',name:'每日定时问候',description:'按指定时间发一条问候'},
  {id:'memory',name:'睡前自动整理记忆',description:'在指定睡前时间整理助手记忆'},
  {id:'silence',name:'久未对话主动关心',description:'超过设定时间没有聊天时问候'},
]
function getTemplate(template:string):Pick<Workflow,'name'|'trigger'|'steps'>{
  if(template==='memory')return {name:'睡前自动整理记忆',trigger:{type:'daily',time:'22:30',days:[]},steps:[createStep('memory')]}
  const silence=template==='silence'
  return {name:silence?'久未对话主动关心':'每日定时问候',trigger:createTrigger(template),steps:[{
    id:uid(),type:'ai',prompt:silence?'自然地问候近况，不催促回复。':'用你的语气自然地问候，不说明这是定时消息。',
    recent:true,context:true,notify:true,
  }]}
}

export function WorkflowPanel(props:WorkflowPanelProps){
  const {scope,people,defaultAssistant,models,workflows,requestNew,widgets=[],onSave,onRun,onDelete,renderLegacy}=props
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
  const filtered=workflows.filter(w=>all||w.assistantId===scope)
  const label=(id:string)=>people.find(p=>p.id===id)?.name||'已移除的助手'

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
    if(draft.steps.some(s=>((s.type==='ai'||s.type==='prompt')&&!s.prompt.trim())||(s.type==='fixed'&&!s.text.trim()))){setNotice('请填写每个步骤的消息或提示词');return}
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
  async function remove(workflow:Workflow){
    const currentRevision=revision.current
    if(busyRef.current.has(workflow.id))return
    await perform(workflow.id,async()=>{
      if(!await confirmDialog({title:'删除工作流',message:'删除「'+workflow.name+'」？',confirmLabel:'删除',danger:true}))return
      if(active.current&&currentRevision===revision.current){await onDelete(workflow.id);if(active.current&&currentRevision===revision.current)setNotice('工作流已删除')}
    },'')
  }
  const message=notice&&<p role="status" className="workflow-note">{notice}</p>
  if(draft)return <section className="workflow-panel" aria-label="工作流编辑">
    <form onSubmit={save} className="workflow-editor">
      <header><h2>{editing?'编辑工作流':'新建工作流'}</h2></header>
      <fieldset disabled={!!busy[draft.id]}>
        <label className="workflow-field">名称<input maxLength={80} value={draft.name} placeholder="留空自动命名" onChange={e=>patch({name:e.target.value})}/></label>
        <div className="workflow-field"><span>运行助手</span><SoftSelect ariaLabel="运行助手" disabled={editing||!!busy[draft.id]} value={draft.assistantId}
          options={people.map(p=>({value:p.id,label:p.name}))} onChange={assistantId=>patch({assistantId,steps:draft.steps.map(step=>step.type==='prompt'?{...step,widgetId:undefined}:step)})}/></div>
        <Check label="启用工作流" checked={draft.enabled} onChange={enabled=>patch({enabled})}/>
        <section className="workflow-block" aria-label="触发条件"><h3>触发条件</h3>
          <Select label="触发方式" value={draft.trigger.type} options={triggerOptions} onChange={value=>patch({trigger:createTrigger(value)})}/>
          <TriggerEditor trigger={draft.trigger} onChange={trigger=>patch({trigger})}/>
        </section>
        <section className="workflow-block" aria-label="执行步骤"><h3>执行步骤</h3>
          {draft.steps.map((step,index)=><div className="workflow-step" key={step.id}>
            <div className="workflow-step-header">
              <b>步骤 {index+1}</b>
              <button type="button" disabled={index===0} aria-label={'上移步骤 '+(index+1)} onClick={()=>move(index,-1)}><IconArrowUp size={15}/></button>
              <button type="button" disabled={index===draft.steps.length-1} aria-label={'下移步骤 '+(index+1)} onClick={()=>move(index,1)}><IconArrowDown size={15}/></button>
              <button type="button" aria-label={'删除步骤 '+(index+1)} onClick={()=>patch({steps:draft.steps.filter(row=>row.id!==step.id)})}><IconTrash size={15}/></button>
            </div>
            <Select label={'步骤 '+(index+1)+' 类型'} value={step.type} options={stepOptions} onChange={type=>stepPatch(index,{...createStep(type),id:step.id})}/>
            <StepEditor step={step} models={models} widgets={widgets.filter(w=>w.assistantId===draft.assistantId)} onChange={value=>stepPatch(index,value)}/>
          </div>)}
          <button type="button" className="workflow-add-step" onClick={()=>patch({steps:[...draft.steps,createStep('ai')]})}><IconPlus size={15}/> 添加步骤</button>
        </section>
      </fieldset>
      {message}
      <footer className="workflow-editor-actions"><button disabled={!!busy[draft.id]} type="submit" value="save">{busy[draft.id]?'正在保存…':'保存工作流'}</button><button type="submit" value="test" disabled={!!busy[draft.id]}>保存并试运行一次</button><button disabled={!!busy[draft.id]} type="button" onClick={close}>取消</button></footer>
    </form>
  </section>

  return <section className="workflow-panel" aria-label="工作流">
    <p className="workflow-note">自动工作流在应用运行时触发。停用只关闭自动触发，仍可手动试运行。</p>
    <section className="workflow-block workflow-templates" aria-label="工作流模板"><h3>模板</h3>
      <div>{templates.map(template=><button type="button" disabled={!exists} key={template.id} onClick={()=>newDraft(template.id)} title={template.description}>{template.name}</button>)}</div>
    </section>
    <section className="workflow-list workflow-block" aria-label="工作流列表"><h3>工作流</h3>
      {!filtered.length&&<p className="workflow-note">暂无工作流，可点右上角新建，也可选一个模板。</p>}
      {filtered.map(w=>{
        const run=w.lastRun
        const running=run?.status==='running'
        return <article className="workflow-record" key={w.id}>
          <header>
            <Check label="" ariaLabel={'启用 '+w.name} checked={w.enabled} disabled={!!busy[w.id]} onChange={enabled=>void perform(w.id,()=>onSave({...w,enabled,updatedAt:Date.now()}),enabled?'已启用':'已停用')}/>
            <b title={w.name}>{w.name}</b><span className="workflow-owner" title={label(w.assistantId)}>{label(w.assistantId)}</span>
            <div className="workflow-record-actions">
              <button type="button" aria-label="立即运行" title="立即运行" disabled={!!busy[w.id]||running} onClick={()=>void perform(w.id,()=>onRun(w.id),'运行请求已完成')}><IconSend size={15}/></button>
              <button type="button" aria-label="编辑" title="编辑" disabled={!!busy[w.id]||running} onClick={()=>{++revision.current;setNotice('');setEditing(true);setDraft(w)}}><IconEdit size={15}/></button>
              <button type="button" aria-label="删除" title="删除" disabled={!!busy[w.id]} onClick={()=>void remove(w)}><IconTrash size={15}/></button>
            </div>
          </header>
          <p title={workflowTriggerSummary(w.trigger)}>{workflowTriggerSummary(w.trigger)}</p>
          <p className="workflow-state" title={run?.detail}>{workflowStepsSummary(w.steps)} · {run?<>最近运行：<time dateTime={new Date(run.at).toISOString()}>{new Date(run.at).toLocaleString('zh-CN')}</time> · <b>{run.status==='success'?'成功':run.status==='failed'?'失败':'运行中'}</b>{run.detail&&<> · {run.detail}</>}</>:'尚未运行'}</p>
        </article>
      })}
    </section>
    {message}
    {renderLegacy&&<details className="workflow-legacy"><summary>旧版定时任务</summary>{renderLegacy()}</details>}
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
    <label className="workflow-field">执行时间<input aria-label="执行时间" type="time" required value={trigger.time} onChange={e=>onChange({...trigger,time:e.target.value})}/></label>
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
    <label className="workflow-field">勿扰时段开始<input type="time" value={trigger.quietStart} onChange={e=>onChange({...trigger,quietStart:e.target.value})}/></label>
    <label className="workflow-field">勿扰时段结束<input type="time" value={trigger.quietEnd} onChange={e=>onChange({...trigger,quietEnd:e.target.value})}/></label>
    <p className="workflow-note">每段静默只触发一次，用户再发消息后重新计时。</p>
  </>
}
function StepEditor({step,models,widgets,onChange}:{step:WorkflowStep;models:WorkflowPanelProps['models'];widgets:NonNullable<WorkflowPanelProps['widgets']>;onChange:(step:WorkflowStep)=>void}){
  if(step.type==='memory')return <p className="workflow-note">使用当前助手的记忆整理配置。</p>
  if(step.type==='fixed')return <>
    <label className="workflow-text">消息正文<textarea required rows={2} value={step.text} onChange={e=>onChange({...step,text:e.target.value})}/></label>
    <Check label="发送通知" checked={step.notify} onChange={notify=>onChange({...step,notify})}/>
  </>
  if(step.type==='prompt'){
    const options=[{value:'',label:'不写入小组件'},...widgets.map(w=>({value:w.id,label:w.label}))]
    if(step.widgetId&&!options.some(o=>o.value===step.widgetId))options.push({value:step.widgetId,label:'原小组件已不可用'})
    return <>
    <label className="workflow-text">提示词<textarea required rows={2} value={step.prompt} onChange={e=>onChange({...step,prompt:e.target.value})}/></label>
    <Select label="结果去向" value={step.output} options={[{value:'background',label:'仅后台'},{value:'chat',label:'发到聊天'}]} onChange={value=>onChange({...step,output:value==='chat'?'chat':'background'})}/>
    {options.length>1&&<Select label="写入小组件" value={step.widgetId||''} options={options} onChange={value=>onChange({...step,widgetId:value||undefined})}/>}
  </>}
  const selected=step.model?modelKey(step.model):''
  const options=[{value:'',label:'跟随助手当前模型'},...models.map(m=>({value:modelKey(m),label:m.label}))]
  if(step.model&&!options.some(o=>o.value===selected))options.push({value:selected,label:step.model.model+'（不可用）'})
  return <>
    <label className="workflow-text">消息提示词<textarea required rows={2} value={step.prompt} onChange={e=>onChange({...step,prompt:e.target.value})}/></label>
    <details className="workflow-model"><summary>高级 · 模型</summary><Select label="模型" value={selected} options={options} onChange={value=>{const found=models.find(m=>modelKey(m)===value);onChange({...step,model:found?{vendorId:found.vendorId,model:found.model}:undefined})}}/></details>
    <Check label="附带近期聊天" checked={step.recent} onChange={recent=>onChange({...step,recent})}/>
    <Check label="参考记忆和已开启的信息注入" checked={step.context} onChange={context=>onChange({...step,context})}/>
    <Check label="发送通知" checked={step.notify} onChange={notify=>onChange({...step,notify})}/>
  </>
}
