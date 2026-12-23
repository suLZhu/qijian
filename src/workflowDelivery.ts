// Persist generated outputs before changing chat. A later tick replays only the
// delivery, never the model request or another automatic workflow occurrence.
export type WorkflowDelivery={id:string;assistantId:string;conversationId:string;text:string;at:number;notify:boolean;presentation?:'folded';instruction?:string;restoreIfMissing?:boolean}
import {assertNoLeftoverRestoreJournal} from './restoreWriteGate.mjs'
const OUTBOX='ai-home.workflowOutbox.v1'
const RESULTS='ai-home.workflowBackground.v1'
function read<T>(key:string):Record<string,T>{
  try{
    const raw=JSON.parse(localStorage.getItem(key)||'{}')
    return raw&&typeof raw==='object'&&!Array.isArray(raw)?raw:{}
  }catch{return {}}
}
export function enqueueWorkflowDelivery(row:WorkflowDelivery){
  assertNoLeftoverRestoreJournal(localStorage,'工作流投递入队')
  const all=read<WorkflowDelivery>(OUTBOX)
  if(!Object.hasOwn(all,row.id))localStorage.setItem(OUTBOX,JSON.stringify({...all,[row.id]:row}))
}
export function pendingWorkflowDeliveries(){
  return Object.values(read<WorkflowDelivery>(OUTBOX)).filter(row=>row&&typeof row.id==='string'&&typeof row.assistantId==='string'&&typeof row.conversationId==='string'&&typeof row.text==='string'&&Number.isFinite(row.at))
}
export function acknowledgeWorkflowDelivery(id:string){
  // journal 期间聊天写不进去，确认删除会丢投递；拒绝留待重试。
  assertNoLeftoverRestoreJournal(localStorage,'工作流投递确认')
  const all=read<WorkflowDelivery>(OUTBOX)
  if(Object.hasOwn(all,id)){delete all[id];localStorage.setItem(OUTBOX,JSON.stringify(all))}
}
export function recordWorkflowBackground(row:{workflowId:string;assistantId:string;stepId:string;runId:string;text:string;at:number}){
  assertNoLeftoverRestoreJournal(localStorage,'工作流后台结果保存')
  const key=JSON.stringify([row.assistantId,row.workflowId,row.stepId])
  const all=read<typeof row>(RESULTS)
  const newest=Object.entries({...all,[key]:row}).sort((a,b)=>b[1].at-a[1].at).slice(0,100)
  localStorage.setItem(RESULTS,JSON.stringify(Object.fromEntries(newest)))
}
