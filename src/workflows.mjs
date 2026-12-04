// Workflow definitions and occurrence claims are one local record per workflow.
// A claim is saved before executing anything; a crash never replays that slot.
export const WORKFLOW_EVENT='qijian:workflows-updated'
export const WORKFLOW_STORAGE_KEY='ai-home.workflows.v1'
const live=new Map()
const DAY=86_400_000
const STALE=20*60_000
const MAX_WORKFLOWS=120
const minuteUnits={minutes:60_000,hours:3_600_000,days:DAY}
const text=(value,max)=>typeof value==='string'?value.trim().slice(0,max):''
const clock=value=>typeof value==='string'&&/^([01]\d|2[0-3]):[0-5]\d$/.test(value)
const millis=(value,fallback)=>typeof value==='number'&&Number.isFinite(value)&&value>=0?value:fallback
const amount=(value,max)=>Number.isInteger(value)&&value>0&&value<=max
const idOf=value=>text(value,120)
const makeId=()=>globalThis.crypto.randomUUID()
function invalid(message){throw Error(message)}
function readRaw(storage){
  const raw=storage.getItem(WORKFLOW_STORAGE_KEY)
  if(!raw)return []
  const rows=JSON.parse(raw)
  if(!Array.isArray(rows))invalid('工作流存储格式无效')
  return rows
}
function show(row){
  if(!row||typeof row!=='object'||!idOf(row.id)||!idOf(row.assistantId)||!row.trigger||!Array.isArray(row.steps))return null
  const {id,assistantId,name,enabled,trigger,steps,createdAt,updatedAt,lastRun}=row
  return {id,assistantId,name,enabled:enabled===true,trigger,steps,createdAt,updatedAt,...(row.createdBy==='assistant'?{createdBy:'assistant'}:{}),...(lastRun?{lastRun}:{})}
}
export function readWorkflows(storage=globalThis.localStorage){
  try{return readRaw(storage).map(show).filter(Boolean)}catch{return []}
}
function activeFor(storage,id){
  const set=live.get(storage)
  return set?.get(id)
}
function changed(storage,id){
  if(typeof window!=='undefined')window.dispatchEvent(new CustomEvent(WORKFLOW_EVENT,{detail:{id}}))
}
function write(storage,rows,id){
  storage.setItem(WORKFLOW_STORAGE_KEY,JSON.stringify(rows))
  changed(storage,id)
}
function normalizeTrigger(raw){
  if(raw?.type==='manual')return {type:'manual'}
  if(raw?.type==='daily'){
    if(!clock(raw.time)||!Array.isArray(raw.days)||raw.days.some(day=>!Number.isInteger(day)||day<0||day>6))invalid('请选择有效的时间和星期')
    return {type:'daily',time:raw.time,days:[...new Set(raw.days)].sort()}
  }
  if(raw?.type==='interval'){
    if(!Object.hasOwn(minuteUnits,raw.unit)||!amount(raw.amount,365*DAY/minuteUnits[raw.unit]))invalid('间隔须大于 0，且最长为 365 天')
    return {type:'interval',amount:raw.amount,unit:raw.unit}
  }
  if(raw?.type==='silence'){
    const quietStart=raw.quietStart||'',quietEnd=raw.quietEnd||''
    if(!amount(raw.hours,24*365)||!!quietStart!==!!quietEnd||(quietStart&&(!clock(quietStart)||!clock(quietEnd))))invalid('请填写有效的沉默时长和免打扰时间')
    return {type:'silence',hours:raw.hours,quietStart,quietEnd}
  }
  invalid('请选择工作流触发方式')
}
function normalizeSteps(raw){
  if(!Array.isArray(raw)||raw.length<1||raw.length>16)invalid('一个工作流须有 1 至 16 个步骤')
  const ids=new Set()
  return raw.map((step,index)=>{
    const id=idOf(step?.id)||makeId()
    if(ids.has(id))invalid('步骤编号重复')
    ids.add(id)
    if(step?.type==='memory')return {id,type:'memory'}
    if(step?.type==='fixed'){
      const content=text(step.text,12_000)
      if(!content)invalid('第 '+(index+1)+' 步缺少消息')
      return {id,type:'fixed',text:content,notify:step.notify===true}
    }
    const prompt=text(step?.prompt,12_000)
    if(!prompt)invalid('第 '+(index+1)+' 步缺少指令')
    if(step.type==='prompt'&&['background','chat'].includes(step.output)){
      const widgetId=step.widgetId
      if(widgetId!==undefined&&(typeof widgetId!=='string'||!/^[\w-]{1,80}$/.test(widgetId)))invalid('第 '+(index+1)+' 步的微件无效')
      return {id,type:'prompt',prompt,output:step.output,...(widgetId?{widgetId}:{})}
    }
    if(step.type==='ai'){
      const model=text(step.model?.model,512),vendorId=idOf(step.model?.vendorId)
      if(!!model!==!!vendorId)invalid('请选择完整的供应商和模型')
      return {id,type:'ai',prompt,recent:step.recent===true,context:step.context===true,notify:step.notify===true,...(model?{model:{vendorId,model}}:{})}
    }
    invalid('第 '+(index+1)+' 步类型无效')
  })
}
export function saveWorkflow(draft,storage=globalThis.localStorage,now=Date.now(),createdBy){
  const rows=readRaw(storage),id=idOf(draft?.id)||makeId()
  const previous=rows.find(row=>row?.id===id)
  const assistantId=idOf(draft?.assistantId),name=text(draft?.name,160)
  if(!assistantId||!name)invalid('请填写工作流名称并选择助手')
  if(previous&&previous.assistantId!==assistantId)invalid('不可更换已有工作流的助手')
  if(!previous&&rows.length>=MAX_WORKFLOWS)invalid('工作流数量已达上限')
  const trigger=normalizeTrigger(draft.trigger),steps=normalizeSteps(draft.steps)
  const row={...previous,id,assistantId,name,enabled:draft.enabled!==false,trigger,steps,createdAt:millis(previous?.createdAt,millis(draft.createdAt,now)),updatedAt:now}
  if(!previous&&createdBy==='assistant')row.createdBy='assistant'
  // Never accept lastRun/claim from the editor. A trigger change starts a new
  // interval cadence; it does not reopen a slot already consumed that day.
  if(previous&&(JSON.stringify(previous.trigger)!==JSON.stringify(trigger)||!previous.enabled&&row.enabled))row._triggerSince=now
  write(storage,previous?rows.map(old=>old?.id===id?row:old):[...rows,row],id)
  if(!row.enabled)activeFor(storage,id)?.abort()
  return show(row)
}
export function deleteWorkflow(id,storage=globalThis.localStorage){
  const rows=readRaw(storage),next=rows.filter(row=>row?.id!==id)
  if(next.length===rows.length)return false
  write(storage,next,id)
  activeFor(storage,id)?.abort()
  return true
}
function wallParts(at,timeZone){
  // Local timezone if no assistant-specific timezone is available. An invalid
  // configured zone must not schedule against some other assistant's timezone.
  const f=new Intl.DateTimeFormat('en-CA',{...(timeZone?{timeZone}:{}),year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'})
  return Object.fromEntries(f.formatToParts(at).map(part=>[part.type,part.value]))
}
function slotOf(row,now,timeZone,lastUserAt){
  const {trigger}=row
  if(trigger.type==='manual')return ''
  const since=millis(row._triggerSince,millis(row.createdAt,now))
  if(now<since)return ''
  if(trigger.type==='interval'){
    const period=trigger.amount*minuteUnits[trigger.unit]
    const n=Math.floor((now-since)/period)
    return n>=1?'interval:'+since+':'+(since+n*period):''
  }
  const {year,month,day,hour,minute}=wallParts(now,timeZone)
  const hhmm=hour+':'+minute
  if(trigger.type==='daily'){
    if(hhmm<trigger.time)return ''
    const date=year+'-'+month+'-'+day
    const dayOfWeek=new Date(date+'T00:00:00Z').getUTCDay()
    if(trigger.days.length&&!trigger.days.includes(dayOfWeek))return ''
    // No replay of missed prior days; on a DST fold the same date is one slot.
    const oldest=wallParts(since,timeZone)
    if(date===oldest.year+'-'+oldest.month+'-'+oldest.day&&trigger.time<oldest.hour+':'+oldest.minute)return ''
    return 'daily:'+date
  }
  if(trigger.type==='silence'){
    const last=millis(lastUserAt,0)
    if(!last||last>now||now-Math.max(last,since)<trigger.hours*minuteUnits.hours)return ''
    const a=trigger.quietStart,b=trigger.quietEnd
    if(a&&b&&a!==b&&(a<b?(hhmm>=a&&hhmm<b):(hhmm>=a||hhmm<b)))return ''
    return 'silence:'+last
  }
  return ''
}
function alreadyClaimed(previous,slot){
  if(typeof previous!=='string')return false
  if(previous===slot)return true
  // Do not reopen an older occurrence if the device clock is adjusted or the
  // latest user message is deleted and the silence baseline moves backwards.
  if(slot.startsWith('daily:')&&previous.startsWith('daily:'))return previous>slot
  if(slot.startsWith('silence:')&&previous.startsWith('silence:'))return Number(previous.slice(8))>=Number(slot.slice(8))
  if(slot.startsWith('interval:')&&previous.startsWith('interval:')){
    const [,oldSince,oldAt]=previous.split(':'),[,since,at]=slot.split(':')
    return oldSince===since&&Number(oldAt)>=Number(at)
  }
  return false
}
const skip=reason=>({status:'skipped',reason})
function detailOf(error){return text(error instanceof Error?error.message:String(error||'运行失败'),500)||'运行失败'}

async function runClaim({id,execute,manual=false,now=Date.now(),timeZone,lastUserAt,storage}){
  let controller,runId
  const listeners=[]
  try{
    let rows=readRaw(storage),row=rows.find(item=>item?.id===id)
    const workflow=show(row)
    if(!workflow)return skip('not-found')
    if(!workflow.enabled&&!manual)return skip('disabled')
    if(activeFor(storage,id))return skip('running')
    if(row.lastRun?.status==='running'){
      if(now-row.lastRun.at<STALE)return skip('running')
      row={...row,_claim:undefined,lastRun:{at:row.lastRun.at,status:'failed',detail:'上次运行中断，未自动重试'}}
      rows=rows.map(item=>item?.id===id?row:item)
      write(storage,rows,id)
    }
    // Fail closed on malformed stored metadata, without deleting it.
    workflow.steps=normalizeSteps(workflow.steps)
    workflow.trigger=normalizeTrigger(workflow.trigger)
    const slot=manual?'manual:'+makeId():slotOf({...row,trigger:workflow.trigger},now,timeZone,lastUserAt)
    if(!slot)return skip('not-due')
    if(!manual&&alreadyClaimed(row._automaticSlots?.[row.trigger.type],slot))return skip('already-claimed')
    runId='workflow:'+row.id+':'+slot
    const claimed={...row,lastRun:{at:now,status:'running'},_claim:runId,
      ...(!manual?{_automaticSlots:{...row._automaticSlots,[row.trigger.type]:slot}}:{})}
    controller=new AbortController()
    if(!live.has(storage))live.set(storage,new Map())
    live.get(storage).set(id,controller)
    write(storage,rows.map(item=>item?.id===id?claimed:item),id)
    const check=()=>{
      const latest=readRaw(storage).find(item=>item?.id===id)
      if(!latest||(!latest.enabled&&workflow.enabled)||latest._claim!==runId)controller.abort()
      controller.signal.throwIfAborted()
    }
    if(typeof window!=='undefined'){
      const observe=event=>{
        if(event.type==='storage'&&event.key!==null&&event.key!==WORKFLOW_STORAGE_KEY)return
        try{check()}catch{controller.abort()}
      }
      for(const event of ['storage',WORKFLOW_EVENT]){
        window.addEventListener(event,observe)
        listeners.push(()=>window.removeEventListener(event,observe))
      }
    }
    let status='success',detail
    try{
      for(let i=0;i<workflow.steps.length;i++){
        check()
        const result=await execute(workflow,workflow.steps[i],runId,i,controller.signal)
        if(typeof result==='string'&&result.trim())detail=text(result,500)
      }
      check()
    }catch(error){status='failed';detail=controller.signal.aborted?'工作流已停用或删除':detailOf(error)}
    const latest=readRaw(storage)
    if(latest.some(item=>item?.id===id&&item._claim===runId)){
      write(storage,latest.map(item=>item?.id===id&&item._claim===runId?{
        ...item,lastRun:{at:now,status,...(detail?{detail}:{})},
      }:item),id)
    }
    return {status,runId,...(detail?{detail}:{})}
  }catch(error){return {status:'failed',...(runId?{runId}:{}),detail:detailOf(error)}}
  finally{
    listeners.forEach(remove=>remove())
    if(controller&&activeFor(storage,id)===controller){
      const set=live.get(storage)
      set.delete(id)
      if(!set.size)live.delete(storage)
    }
  }
}
export async function runWorkflow(options){
  const storage=options.storage??globalThis.localStorage
  const run=()=>runClaim({...options,storage})
  const locks=globalThis.navigator?.locks
  if(locks?.request){
    try{return await locks.request('qijian-workflow:'+options.id,{ifAvailable:true},lock=>lock?run():skip('running'))}
    catch(error){return {status:'failed',detail:detailOf(error)}}
  }
  return run()
}
export async function tickWorkflows({execute,environment,storage=globalThis.localStorage,now=Date.now()}){
  const results=[]
  // Serial execution avoids starting another workflow against the same chat
  // while the previous workflow is still writing. All due checks share now.
  for(const row of readWorkflows(storage).filter(row=>row.enabled&&row.trigger.type!=='manual')){
    try{
      const env=environment(row.assistantId)
      if(!env)continue
      results.push({id:row.id,...await runWorkflow({id:row.id,execute,storage,now,timeZone:env.timeZone,lastUserAt:env.lastUserAt})})
    }catch(error){results.push({id:row.id,status:'failed',detail:detailOf(error)})}
  }
  return results
}
export function workflowTriggerSummary(trigger){
  if(trigger.type==='daily')return (trigger.days.length?'周'+trigger.days.map(d=>'日一二三四五六'[d]).join('、'):'每天')+' '+trigger.time
  if(trigger.type==='interval')return '每 '+trigger.amount+' '+({minutes:'分钟',hours:'小时',days:'天'})[trigger.unit]
  if(trigger.type==='silence')return '用户沉默 '+trigger.hours+' 小时后'+(trigger.quietStart?'（免打扰 '+trigger.quietStart+'–'+trigger.quietEnd+'）':'')
  return '仅手动'
}
export function workflowStepsSummary(steps){
  const labels={ai:'AI 互动',fixed:'发送固定消息',memory:'整理记忆',prompt:'执行提示词'}
  return steps.map(step=>labels[step.type]).filter(Boolean).join(' → ')
}
export function projectScheduledTask(row,timeZone){
  const id=idOf(row?.id),assistantId=idOf(row?.person),prompt=text(row?.prompt,12_000),runAt=Date.parse(row?.run_at||'')
  if(!id||!assistantId||!prompt||!Number.isFinite(runAt))return null
  const recurrence=row.recurrence||'once'
  const every=Number(row.interval_minutes)||0
  let trigger={type:'manual'}
  if(every>0)trigger={type:'interval',amount:every,unit:'minutes'}
  else if(recurrence==='daily'||recurrence==='weekly'){
    const {year,month,day,hour,minute}=wallParts(runAt,timeZone)
    trigger={type:'daily',time:hour+':'+minute,days:recurrence==='weekly'?[new Date(year+'-'+month+'-'+day+'T00:00:00Z').getUTCDay()]:[]}
  }
  const lastAt=Date.parse(row.last_run_at||''),createdAt=Date.parse(row.created_at||'')
  return {id,assistantId,name:text(row.title,160)||'旧定时任务',enabled:row.status==='scheduled'||row.status==='running'||row.status==='ready',trigger,
    steps:[row.execution_mode==='agent'?{id:id+':step',type:'ai',prompt,recent:true,context:true,notify:true}:{id:id+':step',type:'fixed',text:prompt,notify:true}],
    createdAt:Number.isFinite(createdAt)?createdAt:runAt,updatedAt:Number.isFinite(Date.parse(row.updated_at))?Date.parse(row.updated_at):runAt,
    ...(Number.isFinite(lastAt)?{lastRun:{at:lastAt,status:row.status==='running'||row.status==='ready'?'running':row.last_error?'failed':'success',...(row.last_error?{detail:text(row.last_error,500)}:{})}}:{}),
    legacy:{kind:'scheduled-task',runAt:row.run_at,recurrence,intervalMinutes:every,status:row.status,conversationId:row.conversation_id||'',...(row.last_error?{error:row.last_error}:{})},
  }
}

// 统一查询：合并新版工作流（ai-home.workflows.v1）与旧定时任务（/api/tasks 返回的 scheduled_tasks）。
// 两套存储不改、不迁移；查询时合并展示，每条标注 source 便于追溯到实际存储与执行器。
// projectScheduledTask 的 legacy 字段缺少 createdBy/temporary/executionMode，这里补全，保证统一记录可追溯到完整调度信息。
export function unifiedScheduledTasks(workflows,legacyTasks,timeZone,assistantId){
  const flows=(Array.isArray(workflows)?workflows:[]).filter(row=>!assistantId||row.assistantId===assistantId).map(row=>({...row,source:'workflow'}))
  const legacy=(Array.isArray(legacyTasks)?legacyTasks:[]).filter(raw=>{
    if(!raw)return false
    const person=String(raw?.person??'').trim()
    return !assistantId||person===assistantId
  }).map(raw=>{
    const projected=projectScheduledTask(raw,timeZone)
    if(!projected)return null
    return {...projected,source:'legacy',legacy:{
      ...projected.legacy,
      createdBy:String(raw?.created_by??raw?.createdBy??'').trim(),
      temporary:!(!raw?.temporary&&!raw?.is_temporary),
      executionMode:['reminder','agent'].includes(raw?.execution_mode??raw?.executionMode)?(raw?.execution_mode??raw?.executionMode):'reminder',
    }}
  }).filter(Boolean)
  // 去重：同 ID 只留一份。新版工作流优先（原生格式，调度器直接消费）。
  const seen=new Set(flows.map(r=>r.id))
  return [...flows,...legacy.filter(r=>!seen.has(r.id))]
}

// 统一展示：生成 trigger 摘要与状态文本。
// 修复 once 旧任务的"仅手动"缺陷：一次性定时任务显示"定时一次 · 时间"，不丢失调度信息。
// 其他类型（daily/interval/silence/manual）走 workflowTriggerSummary。
export function scheduledTaskDisplay(row){
  if(!row)return{trigger:'',status:''}
  if(row.source==='legacy'&&row.legacy&&!row.legacy.intervalMinutes&&row.legacy.recurrence==='once'){
    const at=Date.parse(row.legacy.runAt)
    if(Number.isFinite(at)){
      const time=new Date(at).toLocaleString('zh-CN',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'})
      return{trigger:'定时一次 · '+time,status:row.legacy.status}
    }
  }
  return{trigger:workflowTriggerSummary(row.trigger),status:row.source==='legacy'?(row.legacy?.status||''):(row.enabled?'scheduled':'paused')}
}
