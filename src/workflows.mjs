// Workflow definitions and occurrence claims are one local record per workflow.
// A claim is saved before executing anything; a crash never replays that slot.
import {HEAVY_LOCAL_MERGED_EVENT,readHeavyLocal,writeHeavyLocal} from './idbStateStore.mjs'
import {isRestoreWriteGateActive,leftoverRestoreJournal,restoreJournalError} from './restoreWriteGate.mjs'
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
  // 工作流历史超阈值时 spill 进 IndexedDB，预热缓存同步可读。
  const raw=storage===globalThis.localStorage?readHeavyLocal(WORKFLOW_STORAGE_KEY,storage):storage.getItem(WORKFLOW_STORAGE_KEY)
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
// R1：冷启动新建的工作流与 IDB 旧工作流合并落盘后，再广播一次，
// 列表重读到合并结果（旧工作流+新工作流都在），不必等重启。
if(typeof window!=='undefined')window.addEventListener(HEAVY_LOCAL_MERGED_EVENT,event=>{
  if(event.detail?.key===WORKFLOW_STORAGE_KEY)changed(globalThis.localStorage,undefined)
})
let lastWriteError=null
let writeSeq=0
let lastWriteSettled=Promise.resolve('local')
export function lastWorkflowWriteError(){return lastWriteError}
// 带序号的失败账：监听晚挂时补读、按 seq 去重不重复弹。
export function lastWorkflowWriteErrorInfo(){
  return lastWriteError?{error:lastWriteError,seq:writeSeq}:null
}
// 等最近一次落盘真正 settle（替代固定 sleep 猜时序，flaky 根源）。
export function whenWorkflowWriteSettled(){return lastWriteSettled}
function write(storage,rows,id){
  const text=JSON.stringify(rows)
  const seq=++writeSeq
  if(storage===globalThis.localStorage){
    const pending=writeHeavyLocal(WORKFLOW_STORAGE_KEY,text,storage)
    lastWriteSettled=pending.then(()=> 'ok',()=> 'failed')
    // 落盘失败不吞、也不乐观假成功（P1-16）：changed 广播等落盘
    // 真完成才发（UI 不再先显示已保存、重启才丢）；失败记账 +
    // 广播错误并 changed 让 UI 重读回滚后的真值。lastWriteError
    // 只记账明示，不再全局锁死后续保存——下一次 save 照常尝试，
    // 成功即清账（此前 assert 在写之前，重试 save 自清不了）。
    // 写序守卫（flaky 定位）：旧写晚 settle 不许清掉/覆盖新写的
    // 失败账，只有最新一次写的结果算数。
    pending.then(()=>{if(seq===writeSeq)lastWriteError=null;changed(storage,id)},error=>{
      if(seq===writeSeq){
        lastWriteError=error
        if(typeof window!=='undefined')window.dispatchEvent(new CustomEvent(WORKFLOW_EVENT,{detail:{id,error:String(error?.message||error),seq}}))
      }
      changed(storage,id)
    })
    return pending
  }
  // journal 禁写（P1-4）：非重键路径（自定义 storage）同样不拼代。
  if(isRestoreWriteGateActive()||leftoverRestoreJournal(storage))
    throw restoreJournalError('工作流写入')
  storage.setItem(WORKFLOW_STORAGE_KEY,text)
  if(seq===writeSeq)lastWriteError=null
  lastWriteSettled=Promise.resolve('local')
  changed(storage,id)
  return lastWriteSettled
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
    if(step?.type==='report'){
      if(raw[index-1]?.type!=='tools')invalid('生活化回话必须接在调用工具之后')
      return {id,type:'report'}
    }
    if(step?.type==='task'&&(raw[index+1]?.type!=='tools'||raw[index+2]?.type!=='report'))invalid('三步任务依次是：任务说明、调用工具、生活化回话')
    if(step?.type==='tools'&&(raw[index-1]?.type!=='task'||raw[index+1]?.type!=='report'))invalid('调用工具必须接在任务说明后，并接上生活化回话')

    if(step?.type==='fixed'){
      const content=text(step.text,12_000)
      if(!content)invalid('第 '+(index+1)+' 步缺少消息')
      return {id,type:'fixed',text:content,notify:step.notify===true}
    }
    const prompt=text(step?.prompt,12_000)
    if(step.type==='task'){if(!prompt)invalid('请填写第一步的任务说明');return {id,type:'task',prompt}}
    if(!prompt&&step.type!=='tools')invalid('第 '+(index+1)+' 步缺少指令')
    if(step.type==='mcp'||step.type==='tools'){
      const toolRows=step.tools??[]
      if(!Array.isArray(toolRows)||toolRows.length>12)invalid('手动范围最多可选 12 个 MCP 工具')
      const toolMode=step.toolMode==='auto'||(step.toolMode!=='manual'&&!toolRows.length)?'auto':'manual'
      if(toolMode==='manual'&&!toolRows.length)invalid('手动范围需要至少一个 MCP 工具')
      const refs=new Map()
      for(const tool of toolRows){
        const connectionId=typeof tool?.connectionId==='string'?tool.connectionId:''
        const name=typeof tool?.name==='string'?tool.name:''
        if(!connectionId||connectionId!==connectionId.trim()||connectionId.length>120||!name||name!==name.trim()||name.length>256||/[\u0000-\u001f]/.test(connectionId+name))invalid('MCP 工具选项无效')
        refs.set(JSON.stringify([connectionId,name]),{connectionId,name})
      }
      return {id,type:step.type,...(step.type==='mcp'?{prompt}:{}),toolMode,tools:[...refs.values()]}
    }
    if(step.type==='prompt'&&['background','chat','folded'].includes(step.output)){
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
  // 上次落盘失败不锁死本次保存（P1-16）：照常尝试写，成功清账、
  // 失败经 WORKFLOW_EVENT 明示，不再 assert 在写之前自清不了。
  const rows=readRaw(storage),id=idOf(draft?.id)||makeId()
  const previous=rows.find(row=>row?.id===id)
  const assistantId=idOf(draft?.assistantId),name=text(draft?.name,160)
  if(!assistantId||!name)invalid('请填写工作流名称并选择助手')
  if(previous&&previous.assistantId!==assistantId)invalid('不可更换已有工作流的助手')
  if(!previous&&rows.length>=MAX_WORKFLOWS)invalid('工作流数量已达上限')
  const trigger=normalizeTrigger(draft.trigger),steps=normalizeSteps(draft.steps)
  const row={...previous,id,assistantId,name,enabled:draft.enabled!==false,trigger,steps,createdAt:millis(previous?.createdAt,millis(draft.createdAt,now)),updatedAt:now}
  if(!previous&&createdBy==='assistant')row.createdBy='assistant'
  if(createdBy==='assistant'&&steps.some(step=>step.type==='mcp'||step.type==='tools'))invalid('助手不能为自己授予定时工具权限')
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
const wallFormatters=new Map()
function wallParts(at,timeZone){
  let f=wallFormatters.get(timeZone||'')
  if(!f){f=new Intl.DateTimeFormat('en-CA',{...(timeZone?{timeZone}:{}),year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});wallFormatters.set(timeZone||'',f)}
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

async function runClaim({id,execute,finalize,manual=false,now=Date.now(),timeZone,lastUserAt,storage}){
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
    if(workflow.createdBy==='assistant'&&workflow.steps.some(step=>step.type==='tools'))invalid('助手不能为自己授予定时工具权限')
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
    // claim 查落盘返回值（P1-16）：skipped-unwarmed/superseded =
    // 认领没真落盘，崩溃后时隙会重放——不执行，明示跳过。
    const claimStatus=await write(storage,rows.map(item=>item?.id===id?claimed:item),id)
    if(claimStatus==='skipped-unwarmed'||claimStatus==='superseded')
      return skip('claim-not-persisted')
    if(readRaw(storage).find(item=>item?.id===id)?._claim!==runId)
      return skip('claim-not-persisted')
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
    let status='success',detail,index=0
    const stepResults=[]
    try{
      for(;index<workflow.steps.length;index++){
        check()
        const step=workflow.steps[index]
        const result=await execute(workflow,step,runId,index,controller.signal,[...stepResults])
        const receipt=stepReceipt(step,index,'success',result)
        stepResults.push(receipt)
        if(receipt.detail)detail=receipt.detail
      }
      check()
    }catch(error){
      status='failed';detail=controller.signal.aborted?'工作流已停用或删除':detailOf(error)
      if(workflow.steps[index])stepResults.push(stepReceipt(workflow.steps[index],index,'failed',detail))
      for(let i=index+1;i<workflow.steps.length;i++)stepResults.push(stepReceipt(workflow.steps[i],i,'skipped'))
    }
    // The response handoff is not a tool step. A failed reply must never reopen
    // the occurrence or retry something that may already have been published.
    if(status==='success'&&finalize&&!controller.signal.aborted){
      try{
        const note=await finalize(workflow,runId,stepResults,controller.signal)
        if(typeof note==='string'&&note)detail=text(note,500)
      }catch{
        if(!controller.signal.aborted)detail='工具步骤已记录；助手没有回话，未重跑工具。'
      }
    }
    const latest=readRaw(storage)
    if(latest.some(item=>item?.id===id&&item._claim===runId)){
      const finish=(rows,logs)=>rows.map(item=>item?.id===id&&item._claim===runId?{
        ...item,lastRun:{at:now,status,...(detail?{detail}:{}),...(logs&&stepResults.length?{stepResults}:{})},
      }:item)
      try{
        const finishStatus=await write(storage,boundedRunDetails(finish(latest,true),id),id)
        if(finishStatus==='skipped-unwarmed'||finishStatus==='superseded')
          detail=(detail?detail+'；':'')+'运行记录未落盘（'+finishStatus+'），时隙认领仍在不重放'
      }catch{try{await write(storage,finish(latest,false),id)}catch{}}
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
// Keep only the latest detailed receipt per workflow and bound aggregate
// log bytes. The chat outbox and successful occurrence claim stay separate.
function boundedRunDetails(rows, newestId) {
  let remaining=350_000
  const sorted=[...rows].sort((a,b)=>Number(b?.id===newestId)-Number(a?.id===newestId)||(b?.lastRun?.at||0)-(a?.lastRun?.at||0))
  const keep=new Set()
  for(const row of sorted){
    if(!Array.isArray(row?.lastRun?.stepResults))continue
    const size=JSON.stringify(row.lastRun.stepResults).length
    if(size<=remaining){keep.add(row.id);remaining-=size}
  }
  return rows.map(row=>{
    if(!row?.lastRun?.stepResults||keep.has(row.id))return row
    const {stepResults,...lastRun}=row.lastRun
    return {...row,lastRun}
  })
}
function stepReceipt(step,index,state,result){
  const raw=step.type==='fixed'?step.text:'prompt' in step?step.prompt:''
  const instruction=text(raw,12_000)
  const kind=['chat','background','memory'].includes(result?.kind)?result.kind:'none'
  const detail=text(typeof result==='string'?result:result?.detail,500)
  const output=text(result?.output,3600)
  const conversationId=text(result?.conversationId,300),deliveryId=text(result?.deliveryId,400)
  const conversationTitle=text(result?.conversationTitle,160)
  return {index,id:step.id,type:step.type,status:state,kind,
    ...(result?.toolEvidence===true?{toolEvidence:true}:{}),...(result?.assistantAcknowledged===true?{assistantAcknowledged:true}:{}),
    ...(instruction?{instruction,instructionClipped:raw.trim().length>instruction.length}:{}),
    ...(detail?{detail}:{}),...(output?{output,outputClipped:result.output.trim().length>output.length}:{}),
    ...(kind==='chat'&&conversationId&&deliveryId?{conversationId,deliveryId,conversationTitle}:{}),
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
export async function tickWorkflows({execute,finalize,environment,storage=globalThis.localStorage,now=Date.now()}){
  const results=[]
  // Serial execution avoids starting another workflow against the same chat
  // while the previous workflow is still writing. All due checks share now.
  for(const row of readWorkflows(storage).filter(row=>row.enabled&&row.trigger.type!=='manual')){
    try{
      const env=environment(row.assistantId)
      if(!env)continue
      results.push({id:row.id,...await runWorkflow({id:row.id,execute,finalize,storage,now,timeZone:env.timeZone,lastUserAt:env.lastUserAt})})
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
  const labels={task:'任务说明',tools:'调用工具',report:'生活化回话',mcp:'调用 MCP 工具',ai:'AI 互动',fixed:'发送固定消息',memory:'整理记忆',prompt:'执行提示词'}
  return steps.map(step=>labels[step.type]).filter(Boolean).join(' → ')
}

// 恢复旧备份时清洗运行认领：不重跑已执行时隙、不卡 running。
// _automaticSlots 与本机现值逐触发取较新（alreadyClaimed 语义），_claim 一律去掉，
// running 的 lastRun 标为中断失败。
export function workflowsForRestore(raw,currentRaw){
  let rows;try{rows=JSON.parse(raw)}catch{throw Error('工作流备份格式无效')}
  if(!Array.isArray(rows))throw Error('工作流备份格式无效')
  let current=[];try{current=JSON.parse(currentRaw||'[]')}catch{}
  const cur=new Map((Array.isArray(current)?current:[]).filter(r=>r?.id).map(r=>[r.id,r]))
  return rows.map(row=>{
    if(!row||typeof row!=='object')return row
    const {_claim,...rest}=row
    const slots={...(rest._automaticSlots||{})}
    for(const [type,slot] of Object.entries(cur.get(row.id)?._automaticSlots||{})){
      if(typeof slot==='string'&&(!slots[type]||alreadyClaimed(slot,slots[type])))slots[type]=slot
    }
    const lastRun=rest.lastRun?.status==='running'
      ?{at:rest.lastRun.at,status:'failed',detail:'恢复备份时上次运行中断，未自动重试'}:rest.lastRun
    return {...rest,...(Object.keys(slots).length?{_automaticSlots:slots}:{}),...(lastRun?{lastRun}:{})}
  })
}
