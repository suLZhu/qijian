import {ExpandableTextarea} from './ExpandableTextarea'
import {recordFailure} from './useFailureNotice'
import {useEffect,useState,type FormEvent} from 'react'
import {IconBack,IconCheck,IconClock,IconMoon,IconRefresh,IconWorkflow,QjChevron,QjPlusIcon} from './icons'
import {SoftSelect} from './SoftSelect'
import {TimeSelect} from './TimeSelect'
import {confirmDialog} from './uiDialog'
import './WorkflowPanel.css'
import {setAlarmPaused,LIFE_EVENT,listLifeWorkflows,setLifeWorkflowPaused,createLifeWorkflow,updateLifeWorkflow,deleteLifeWorkflow,migrateLegacyLifeToWorkflows,readLife,listLifeExecutions,proactiveGate,ensureRandomWakeCard,isRandomWakeCard,workflowInputProblem} from './autonomyLife.mjs'
import {lockPermissions} from './appLockPlay.mjs'
import {readPulse,PULSE_EVENT,autonomyGate,pulseNextWakeAt} from './autonomyPulse.mjs'
import {autonomyWakeStatus,openExactAlarmSettings} from './autonomyWake.mjs'
import {configuredTimeZone} from './chatInjectionPrefs.mjs'

// 自主生活只剩工作流：本质是规定时间执行，触发方式不同而已（每天/一次性/
// 自己定下一次/晚安查岗）。助手自己定的和用户看到的是同一种卡、同一种节点图。
export type WorkflowPanelProps={
  scope:string
  people:{id:string;name:string}[]
  defaultAssistant:string
  workflows:{enabled:boolean}[]
  onMigrate?:()=>Promise<string>
  onTrialRun?:(assistantId:string,row:any)=>Promise<string>
}
export function WorkflowPanel(props:WorkflowPanelProps){
  const {scope,people,defaultAssistant,workflows,onMigrate}=props
  const [notice,setNotice]=useState('')
  const target=people.some(p=>p.id===scope)?scope:(people.some(p=>p.id===defaultAssistant)?defaultAssistant:people[0]?.id||'')
  return <section className="workflow-panel" aria-label="自主生活">
    <WorkflowList people={people} scope={target} defaultAssistant={target} onTrialRun={props.onTrialRun}/>
    {!!workflows.some(w=>w.enabled)&&onMigrate&&<section className="workflow-block"><p className="workflow-note">还有旧工作流没转过来。</p><button type="button" onClick={()=>void onMigrate().then(setNotice).catch(()=>setNotice(recordFailure('转换失败，请重试','工作流')))}>转成工作流</button></section>}
    {notice&&<p role="status" className="workflow-note">{notice}</p>}
  </section>
}

function WorkflowList({people,scope,defaultAssistant,onTrialRun}:{people:{id:string;name:string}[];scope:string;defaultAssistant:string;onTrialRun?:WorkflowPanelProps['onTrialRun']}){
  const [,setTick]=useState(0)
  const [wake,setWake]=useState<any>(null)
  const [form,setForm]=useState<any>(null)
  const [trial,setTrial]=useState<Record<string,string>>({})
  const [openKey,setOpenKey]=useState('')
  const targets=people.filter(person=>person.id===scope)
  useEffect(()=>{
    let alive=true
    const refreshWake=()=>void autonomyWakeStatus().then(value=>{if(alive)setWake(value)})
    const visible=()=>{if(!document.hidden)refreshWake()}
    refreshWake()
    window.addEventListener('focus',refreshWake);document.addEventListener('visibilitychange',visible)
    return ()=>{alive=false;window.removeEventListener('focus',refreshWake);document.removeEventListener('visibilitychange',visible)}
  },[])
  const [unmigrated,setUnmigrated]=useState(0)
  const [formError,setFormError]=useState('')
  useEffect(()=>{let count=0;for(const person of targets){count+=migrateLegacyLifeToWorkflows(person.id).unmigrated.length;const pulse=readPulse(person.id);ensureRandomWakeCard(person.id,{legacyNextAt:pulse.legacyNextAt,legacyEnabled:pulse.enabled})}setUnmigrated(count)},[targets.map(p=>p.id).join(',')])
  useEffect(()=>{
    const refresh=()=>setTick(t=>t+1)
    window.addEventListener(LIFE_EVENT,refresh)
    window.addEventListener(PULSE_EVENT,refresh)
    window.addEventListener('focus',refresh)
    const timer=setInterval(()=>{if(!document.hidden)refresh()},30000)
    return ()=>{window.removeEventListener(LIFE_EVENT,refresh);window.removeEventListener(PULSE_EVENT,refresh);window.removeEventListener('focus',refresh);clearInterval(timer)}
  },[])
  const refresh=()=>setTick(t=>t+1)
  const cards=targets.flatMap(person=>{
    const rows=listLifeWorkflows(person.id).map((w:any)=>({...w,assistantId:person.id,assistantName:person.name,kind:'workflow'}))
    const life=readLife(person.id), sen=life.sentinel
    if(lockPermissions(person.id).lock&&(sen.nextCheckAt||sen.pausedMs))rows.push({id:'sentinel',kind:'sentinel',assistantId:person.id,assistantName:person.name,
      name:'晚安查岗',description:'用户说晚安后隔一会看看睡了没，没睡就提醒，睡着了就安静。',
      steps:[{kind:'wake',text:'用户说晚安后开始'},{kind:'free',text:'看看用户睡了没，没睡提醒用户睡'},{kind:'report',text:'确认睡着就安静，不再打扰'}],
      trigger:{type:'sentinel',time:'',days:[]},nextWakeAt:sen.nextCheckAt,nextWakeReason:'下一次检查',
      paused:!!sen.pausedMs,runs:[],checks:sen.checks||0,source:'assistant',deleteAfterRun:false,createdAt:sen.goodnightAt||0,updatedAt:sen.lastCheckAt||0})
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
      trigger:{type:form.triggerType,time:form.time,days:form.days,
        intervalMinutes:form.triggerType==='interval'?Number(form.minutes):undefined,
        silenceMinutes:form.triggerType==='silence'?Number(form.minutes):undefined},
      steps:[{kind:'wake',text:form.triggerType==='daily'?'每天 '+form.time+' 唤醒':'到点唤醒'},
        {kind:'free',text:form.instruction},{kind:'report',text:'回来汇报，并决定需不需要下一次主动唤醒'}],
      deleteAfterRun:form.triggerType==='once'&&form.deleteAfterRun}
    if(form.triggerType==='once'||form.triggerType==='self')input.nextWakeInMinutes=Number(form.minutes)
    const problem=workflowInputProblem(input)
    if(problem){setFormError(problem);return}
    const ok=form.id?updateLifeWorkflow(form.assistantId,form.id,input,Date.now(),undefined,{byUser:true}):createLifeWorkflow(form.assistantId,input,Date.now(),undefined,{byUser:true})
    if(ok){setForm(null);setFormError('');refresh()}
    else setFormError('保存失败：工作流最多 20 条，或落盘失败，请重试')
  }
  async function remove(w:any){
    if(!await confirmDialog({title:'删除工作流',message:'永久删除「'+w.name+'」？',confirmLabel:'删除',danger:true}))return
    deleteLifeWorkflow(w.assistantId,w.id,undefined,{byUser:true});setOpenKey('');refresh()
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
    onEdit={open.source!=='assistant'&&!isRandomWakeCard(open)?()=>openEdit(open):undefined} onDelete={open.source!=='assistant'&&!isRandomWakeCard(open)?()=>void remove(open):undefined}
    form={form} setForm={setForm} people={people} saveForm={saveForm}/>
  return <section className="workflow-list workflow-block" aria-label="工作流">
    {targets.map(person=><LifeStatus key={person.id} person={person} wake={wake}/>)}
    <h3>工作流</h3>
    <p className="workflow-note workflow-note-single">他们自己定的和你定的都在这里，点卡片看节点。</p>
    {unmigrated>0&&<p className="workflow-note" role="status">还有 {unmigrated} 条旧定时没迁过来（工作流满了或落盘失败），旧条目保留照常跑，删掉一条工作流后会自动再迁。</p>}
    {wake?.available&&!wake.exact&&<p className="workflow-note">精确闹钟还没授权，后台唤醒可能不准时。<button type="button" onClick={()=>void openExactAlarmSettings()}>去授权</button></p>}
    {form&&<><WorkflowForm form={form} setForm={setForm} people={people} saveForm={saveForm}/>{formError&&<p className="workflow-note" role="alert">{formError}</p>}</>}
    {!cards.length&&!form&&<p className="workflow-note workflow-empty">现在没有任何工作流。聊起来时他们会自己定。</p>}
    {!form&&cards.map((w:any)=><WorkflowCard key={w.assistantId+':'+w.id} w={w} onOpen={()=>setOpenKey(w.assistantId+':'+w.id)} onToggle={()=>toggle(w)}/>)}
    {!form&&<button type="button" className="qj-btn-primary workflow-create" aria-label="新建工作流" onClick={openNew}><span className="workflow-create-plus" aria-hidden="true"><QjPlusIcon size={16}/></span><span className="workflow-create-label">新建工作流</span></button>}
  </section>
}

const fmtAt=(at:number)=>at?new Date(at).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'}):'—'
const SOURCE_LABELS={workflow:'工作流',checkpoint:'闹钟',routine:'日常定时',sentinel:'哨兵',followup:'追问',pulse:'随机自主唤醒'}
const STATUS_LABELS={created:'已创建',triggered:'已触发',delivered:'已投递',silent:'保持安静',failed:'失败',cancelled:'已取消'}
function LifeStatus({person,wake}:{person:{id:string;name:string};wake:any}){
  const p=readPulse(person.id), life=readLife(person.id), sen=life.sentinel
  const gate=autonomyGate(person.id,{timeZone:configuredTimeZone(person.id)}), proactive=proactiveGate(person.id)
  const watching=['watching','chaining'].includes(sen.state)&&!sen.pausedMs&&!sen.stoppedByUser
  const reason=!gate.allowed?gate.message:sen.stoppedByUser?'你已要求停止查岗':sen.pausedMs?'查岗已暂停':watching?'晚安后的检查计划仍有效':'当前没有待检查的晚安计划'
  const ledger=[...listLifeExecutions(person.id)].reverse()
  return <section className="life-status-card" aria-label={person.name+'自主生活状态'}>
    <h3>{person.name} · 自主生活状态</h3>
    <dl className="life-status-grid">
      <dt>哨兵</dt><dd>{watching&&gate.allowed?'正在等待检查':'未在盯'}</dd>
      <dt>原因</dt><dd>{reason}</dd>
      <dt>下次检查</dt><dd>{watching&&gate.allowed?fmtAt(sen.nextCheckAt):'—'}</dd>
      <dt>下次随机醒</dt><dd>{fmtAt(pulseNextWakeAt(person.id,{timeZone:configuredTimeZone(person.id)}))}</dd>
      <dt>上次主动</dt><dd>{fmtAt(life.proactive.lastSentAt)}</dd>
      <dt>主动消息</dt><dd>{gate.usedToday}/{gate.cap} · {!p.enabled?'总开关已关':!gate.allowed?'暂停':gate.quiet?'安静时段随机暂停':gate.capReached?'随机消息已达上限':!proactive.allowed?'未回复暂缓':'可发送'}</dd>
      <dt>精确闹钟</dt><dd>{wake==null?'检查中':!wake.available?'此环境不支持':wake.exact?'已授权':'未授权'}</dd>
    </dl>
    <details className="workflow-receipt life-execution-ledger">
      <summary><span className="qj-disclosure-label">执行账本（{ledger.length}/100）</span><QjChevron/></summary>
      {!ledger.length?<p className="workflow-note">还没有新的执行记录。</p>:<ol>{ledger.map((row,index)=><li key={row.at+':'+row.id+':'+row.status+':'+index}>
        <strong>{row.name||SOURCE_LABELS[row.source]} · {STATUS_LABELS[row.status]}{row.trial?'（试运行）':''}</strong>
        <small>{fmtAt(row.at)}{row.toolCalls?' · 工具 '+row.toolCalls+' 次':''}{row.nextWakeAt?' · 下次 '+fmtAt(row.nextWakeAt):''}</small>
        {row.summary&&<p>{row.summary}</p>}
      </li>)}</ol>}
    </details>
  </section>
}
function agoText(at:number){
  if(!at)return ''
  const mins=Math.max(0,Math.round((Date.now()-at)/60000))
  if(mins<60)return mins<=1?'刚刚':mins+' 分钟前'
  if(mins<1440)return Math.round(mins/60)+' 小时前'
  return Math.round(mins/1440)+' 天前'
}
const DAY_LABELS=['日','一','二','三','四','五','六']
function triggerLabel(w:any){
  if(w.trigger?.type==='sentinel')return '晚安后查岗'
  if(w.trigger?.type==='pulse')return '隔 '+(w.trigger.minMinutes||35)+'–'+(w.trigger.maxMinutes||110)+' 分钟里随机醒'
  if(w.trigger?.type==='interval')return '每隔 '+(w.trigger.intervalMinutes||0)+' 分钟'
  if(w.trigger?.type==='silence')return '用户 '+(w.trigger.silenceMinutes||0)+' 分钟没说话后'
  if(w.trigger?.type==='daily'){
    const days=(w.trigger.days||[]).filter((d:number)=>d>=0&&d<=6)
    return (days.length?'周'+days.map((d:number)=>DAY_LABELS[d]).join('、'):'每天')+' '+(w.trigger.time||'')
  }
  if(w.trigger?.type==='once')return w.nextWakeAt?fmtAt(w.nextWakeAt):'一次性'
  return '自己定下一次'
}
function freqBadge(w:any){
  if(w.trigger?.type==='sentinel')return '晚安查岗'
  if(w.trigger?.type==='pulse')return '随机醒'
  if(w.trigger?.type==='interval')return '间隔执行'
  if(w.trigger?.type==='silence')return '沉默后醒'
  if(w.trigger?.type==='daily')return (w.trigger.days||[]).length?'每周执行':'每日执行'
  if(w.trigger?.type==='once')return '一次性'
  return '自己定下一次'
}
function categoryLabel(w:any){
  if(w.kind==='sentinel')return '查岗'
  if(w.source==='assistant')return '他自己定的'
  if(w.source==='migrated')return '迁过来的'
  return '你定的'
}
const STEP_LABELS:Record<string,string>={wake:'唤醒',free:'活动',report:'汇报'}
function WorkflowCard({w,onOpen,onToggle}:{w:any;onOpen:()=>void;onToggle:()=>void}){
  const last=w.runs?.at(-1)
  const counted=(w.runs||[]).filter((r:any)=>!r.trial)
  const done=counted.filter((r:any)=>!r.failed).length
  const rate=counted.length?Math.round(done/counted.length*100):null
  const random=isRandomWakeCard(w)
  const quiet=random?readPulse(w.assistantId):null
  const quietText=quiet?(quiet.quietStart===quiet.quietEnd?'安静时段：已关，夜里照常醒':'安静时段 '+quiet.quietStart+'–'+quiet.quietEnd+'：不醒'):''
  const desc=random
    ?'隔多久：'+(w.trigger.minMinutes||35)+'–'+(w.trigger.maxMinutes||110)+' 分钟里随机 · '+quietText+' · 你正聊天时：不冒出来 · 几次没回：先停一停。醒了不必说话：想找你就发消息，不想就继续睡，等下一次随机醒。频率他自己改，你只掌握开关/暂停。'
    :w.description||w.steps?.find((st:any)=>st.kind==='free')?.text||''
  const CategoryIcon=w.kind==='sentinel'?IconMoon:w.trigger?.type==='daily'?IconClock:IconWorkflow
  // 回执正文已反馈到聊天窗口，卡片只写结果：成功只写执行成功，失败写原因。
  const resultText=w.pendingToolConfirmation?'工具已执行待确认，恢复不会整条重跑'+(w.pendingToolConfirmation.summary?'：'+w.pendingToolConfirmation.summary:'')
    :last?(last.failed?'执行失败'+(last.summary?'：'+last.summary:''):'执行成功')+' · '+agoText(last.at)
    :w.kind==='sentinel'?(w.updatedAt?'已检查 '+(w.checks||0)+' 次 · '+agoText(w.updatedAt):'还没开始查岗')
    :w.paused?'已停用':'还没跑过'
  return <article className={'life-workflow-card ui-broken-box ui-broken-box--card'+(w.paused?' is-paused':'')}>
    <header>
      <span className="life-workflow-cat" aria-hidden="true"><CategoryIcon size={18}/></span>
      <button type="button" className="life-workflow-title" onClick={onOpen}>
        <b>{w.name} · {w.assistantName}</b>
        <small>{categoryLabel(w)}</small>
      </button>
      <span className="life-workflow-side">
        <span className="life-workflow-freq">{freqBadge(w)}</span>
        <button type="button" role="switch" aria-checked={!w.paused} aria-label={(w.paused?'启用':'停用')+w.name}
          className={'life-workflow-switch'+(w.paused?'':' on')} onClick={onToggle}><i/></button>
      </span>
    </header>
    <button type="button" className="life-workflow-body" onClick={onOpen}>
      {desc&&<p className="life-workflow-desc">{desc}</p>}
      {!!w.steps?.length&&<p className="life-workflow-chain" aria-label={'节点链，共 '+w.steps.length+' 个节点'}>
        {w.steps.map((st:any,i:number)=><span key={i} className="life-workflow-chain-item">
          {i>0&&<i className="life-workflow-chain-link" aria-hidden="true"/>}
          <span className="ui-tag life-workflow-node-tag">{String(i+1).padStart(2,'0')} {STEP_LABELS[st.kind]||st.kind}
            {last&&!last.failed?<IconCheck size={12}/>:w.paused?null:<IconRefresh size={12}/>}</span>
        </span>)}
      </p>}
      <p className="life-workflow-foot">
        <span className="life-workflow-result">{resultText}</span>
        <span className="life-workflow-next">成功率 {rate===null?'—':rate+'%'} · 下次 {w.paused?'已暂停':random?'不知道，随机':w.nextWakeAt?fmtAt(w.nextWakeAt):'—'}</span>
      </p>
    </button>
  </article>
}

function WorkflowNodeGraph({w,trial,onBack,onToggle,onTrial,onEdit,onDelete,form,setForm,people,saveForm}:any){
  const free=w.steps?.find((st:any)=>st.kind==='free')?.text||w.name
  const nodes=[
    {tag:'触发',text:triggerLabel(w),cls:'is-trigger'},
    {tag:'执行',text:free.length>42?free.slice(0,42)+'…':free,cls:'is-exec'},
    {tag:'触发',text:w.paused?'已停用':w.nextWakeAt?fmtAt(w.nextWakeAt):'自己定下一次',cls:'is-trigger'},
  ]
  return <section className="workflow-list workflow-block" aria-label={'工作流 '+w.name}>
    <header className="workflow-graph-head">
      <button type="button" data-icon-action="" aria-label="返回工作流列表" onClick={onBack}><IconBack size={18}/></button>
      <h3>{w.name} · {w.assistantName}</h3>
      <button type="button" role="switch" aria-checked={!w.paused} aria-label={(w.paused?'启用':'停用')+w.name}
        className={'life-workflow-switch'+(w.paused?'':' on')} onClick={onToggle}><i/></button>
    </header>
    {!form&&<div className="workflow-canvas">
      {nodes.map((node,i)=><div key={i} className="workflow-node-wrap">
        {i>0&&<div className="workflow-link"><span>成功后</span></div>}
        <div className={'workflow-node ui-broken-box ui-broken-box--card '+node.cls}><small>{node.tag}</small><b>{node.text}</b></div>
      </div>)}
    </div>}
    {!form&&<div className="workflow-alarm-actions">
      {onTrial&&<button type="button" className="ui-btn" disabled={trial==='running'} onClick={onTrial}>{trial==='running'?'试运行中…':'试运行'}</button>}
      {onEdit&&<button type="button" className="ui-btn" onClick={onEdit}>编辑</button>}
      {onDelete&&<button type="button" className="ui-btn-danger" onClick={onDelete}>删除</button>}
    </div>}
    {!form&&trial&&trial!=='running'&&<p className="workflow-note" role="status">{trial}</p>}
    {form&&<WorkflowForm form={form} setForm={setForm} people={people} saveForm={saveForm}/>}
    {!form&&!!w.steps?.length&&<details className="workflow-receipt"><summary><span className="qj-disclosure-label">步骤详情</span><QjChevron/></summary>
      <div className="workflow-receipt-content"><ol>{w.steps.map((st:any,i:number)=><li key={i}><p className="workflow-receipt-text">{st.text}</p></li>)}</ol></div>
    </details>}
    {!form&&!!w.runs?.length&&<details className="workflow-receipt"><summary><span className="qj-disclosure-label">执行记录</span><QjChevron/></summary>
      <div className="workflow-receipt-content"><ol>{[...w.runs].reverse().map((r:any,i:number)=><li key={i}>
        <b>{fmtAt(r.at)}{r.trial?' · 试运行':''}{r.failed?' · 执行失败':' · 执行成功'}</b>
        <small>调用工具 {r.toolCalls||0} 次{r.nextWakeAt?' · 下次唤醒 '+fmtAt(r.nextWakeAt):''}</small>
        {(r.failed||w.pendingToolConfirmation)&&r.summary&&<p className="workflow-receipt-text">{r.summary}</p>}
      </li>)}</ol></div>
    </details>}
  </section>
}

function WorkflowForm({form,setForm,people,saveForm}:any){
  return <form className="workflow-editor" onSubmit={saveForm}>
    <Select label="触发方式" value={form.triggerType} options={[{value:'daily',label:'每天定时'},{value:'once',label:'一次性任务'},{value:'self',label:'自己定下一次'},{value:'interval',label:'每隔多少分钟'},{value:'silence',label:'用户多久没说话后'}]} onChange={triggerType=>setForm({...form,triggerType})}/>
    <div className="workflow-field"><span>助手</span><span>{people.find((p:any)=>p.id===form.assistantId)?.name||form.assistantId}</span></div>
    <label className="workflow-field">名称<input maxLength={80} value={form.name} placeholder="比如 逛花园" onChange={e=>setForm({...form,name:e.target.value})}/></label>
    {form.triggerType==='daily'&&<>
      <div className="workflow-field"><span>每天时间</span><TimeSelect label="每天时间" value={form.time} onChange={time=>setForm({...form,time})}/></div>
      <div className="workflow-days" role="group" aria-label="星期">{[1,2,3,4,5,6,0].map((day,i)=>{const on=(form.days||[]).includes(day);return <button key={day} type="button" className={'qj-chip workflow-day-chip'+(on?' is-active qj-broken-box':'')} aria-pressed={on} aria-label={'周'+'一二三四五六日'[i]} onClick={()=>setForm({...form,days:on?(form.days||[]).filter((x:number)=>x!==day):[...(form.days||[]),day]})}>{'一二三四五六日'[i]}</button>})}</div>
      <p className="workflow-note">不选星期就是每天。</p>
    </>}
    {(form.triggerType==='once'||form.triggerType==='self'||form.triggerType==='interval'||form.triggerType==='silence')&&<>
      <label className="workflow-field">{form.triggerType==='interval'?'每隔多少分钟':form.triggerType==='silence'?'用户多少分钟没说话后':'多少分钟后唤醒'}<input type="number" min={1} max={43200} required value={form.minutes} onChange={e=>setForm({...form,minutes:e.target.value})}/></label>
      {form.triggerType==='once'&&<Check label="结束后自行删掉" checked={form.deleteAfterRun} onChange={deleteAfterRun=>setForm({...form,deleteAfterRun})}/>}
    </>}
    {<ExpandableTextarea fieldLabel="到点做什么" fieldClassName="workflow-text" required rows={2} value={form.instruction} onChange={e=>setForm({...form,instruction:e.target.value})}/>}
    <footer className="workflow-editor-actions"><button type="submit" className="qj-btn-primary">{form.id?'保存修改':'设定'}</button><button type="button" className="qj-btn-secondary qj-broken-box" onClick={()=>setForm(null)}>取消</button></footer>
  </form>
}

function Check({label,ariaLabel,checked,onChange,disabled}:{label:string;ariaLabel?:string;checked:boolean;onChange:(value:boolean)=>void;disabled?:boolean}){
  return <label className="workflow-check"><span>{label}</span><input type="checkbox" aria-label={ariaLabel} checked={checked} disabled={disabled} onChange={e=>onChange(e.target.checked)}/></label>
}
function Select({label,value,options,onChange}:{label:string;value:string;options:{value:string;label:string}[];onChange:(value:string)=>void}){
  return <div className="workflow-field"><span>{label}</span><SoftSelect ariaLabel={label} value={value} options={options} onChange={onChange}/></div>
}
