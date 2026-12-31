// 旧工作流只作迁移源与历史展示：执行器/handler/写入口已整删，
// 这里只保留读与恢复清洗；新工作流走 autonomyLife life.workflows。
import {HEAVY_LOCAL_MERGED_EVENT,readHeavyLocal} from './idbStateStore.mjs'
export const WORKFLOW_EVENT='qijian:workflows-updated'
export const WORKFLOW_STORAGE_KEY='ai-home.workflows.v1'
const text=(value,max)=>typeof value==='string'?value.trim().slice(0,max):''
const idOf=value=>text(value,120)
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
function changed(storage,id){
  if(typeof window!=='undefined')window.dispatchEvent(new CustomEvent(WORKFLOW_EVENT,{detail:{id}}))
}
// R1：冷启动新建的工作流与 IDB 旧工作流合并落盘后，再广播一次，
// 列表重读到合并结果（旧工作流+新工作流都在），不必等重启。
if(typeof window!=='undefined')window.addEventListener(HEAVY_LOCAL_MERGED_EVENT,event=>{
  if(event.detail?.key===WORKFLOW_STORAGE_KEY)changed(globalThis.localStorage,undefined)
})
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
