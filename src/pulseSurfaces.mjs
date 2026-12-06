// The assistant's authored life stays separate from companionship memory.
export const PULSE_SURFACE_EVENT='qijian:pulse-surface'
export const PULSE_POSTS='ai-home.companionCircle.v1'
export const PULSE_SURFACE_STORAGE_KEY='qijian.pulse.surfaces.v1'
const SURFACES=PULSE_SURFACE_STORAGE_KEY
const TODOS='ai-home.companionCircle.todos.v1'

function decoded(storage,key,fallback){
  try{return JSON.parse(storage?.getItem(key)||'null')??fallback}catch{return fallback}
}
const clean=(value,max)=>typeof value==='string'?value.replace(/[\r\n\t\u0000-\u001f]+/g,' ').trim().slice(0,max):''
const empty=()=>({status:null,game:null,lastLockAt:0})
const compatible=value=>value&&typeof value==='object'&&!Array.isArray(value)
// Preserve the rendered rows exactly; an invalid imported slot must not replace a real one.
export function pulseSurfacesForRestore(raw){
  const rows=JSON.parse(raw)
  if(!compatible(rows))throw Error('自主生活主页状态备份格式无效')
  const text=(value,max)=>typeof value==='string'&&!!value.trim()&&value.length<=max
  const action=row=>compatible(row)&&text(row.id,180)&&text(row.at,40)&&Number.isFinite(Date.parse(row.at))
  return Object.fromEntries(Object.entries(rows).map(([owner,row])=>{
    if(!text(owner,180)||!compatible(row))throw Error('自主生活主页状态备份格式无效')
    const {status=null,game=null,lastLockAt=0}=row
    if(status!==null&&(!action(status)||!text(status.label,26)||!text(status.thought,70))||
      game!==null&&(!action(game)||!text(game.text,160))||!Number.isFinite(lastLockAt)||lastLockAt<0)
      throw Error('自主生活主页状态备份格式无效')
    return [owner,{status:status&&{id:status.id,at:status.at,label:status.label,thought:status.thought},
      game:game&&{id:game.id,at:game.at,text:game.text},lastLockAt}]
  }))
}
export function notifyPulseSurfaceChanged(assistantId){
  try{globalThis.dispatchEvent(new CustomEvent(PULSE_SURFACE_EVENT,{detail:assistantId}))}catch{}
}
export function readPulseSurface(assistantId,storage=globalThis.localStorage){
  const row=decoded(storage,SURFACES,{})
  return compatible(row)&&Object.hasOwn(row,assistantId)&&compatible(row[assistantId])?{...empty(),...row[assistantId]}:empty()
}
export function readPulseThreads(assistantId,storage=globalThis.localStorage,taggedRecords=[]) {
  const list=decoded(storage,TODOS,[])
  const tasks=(Array.isArray(list)?list:[]).filter(row=>row?.done===false&&typeof row.id==='string'&&(!row.assistantId||row.assistantId===assistantId))
    .map(row=>({id:row.id,text:clean(row.text,120)}))
  const notes=(Array.isArray(taggedRecords)?taggedRecords:[]).filter(row=>row?.person===assistantId&&
    row.scope==='ops'&&row.lifecycle==='active'&&!row.deletedAt&&!row.nonFactual&&
    ['unfinished_thread','待办','未完线头'].includes(row.category)&&typeof row.id==='string')
    .map(row=>({id:'memory-'+row.id,text:clean(row.title||row.summary,120)}))
  const seen=new Set()
  return [...notes,...tasks].filter(row=>row.text&&!seen.has(row.text)&&seen.add(row.text)).slice(0,3)
}
function write(storage,key,value,assistantId){
  if(!storage)return false
  try{storage.setItem(key,JSON.stringify(value))}catch{return false}
  notifyPulseSurfaceChanged(assistantId)
  return true
}
export function recordPulseLock(assistantId,now=Date.now(),storage=globalThis.localStorage){
  const rows=decoded(storage,SURFACES,{})
  return write(storage,SURFACES,{...(compatible(rows)?rows:{}),[assistantId]:{...readPulseSurface(assistantId,storage),lastLockAt:now}},assistantId)
}
export function publishPulseSurface(assistantId,action,turnId,now=Date.now(),storage=globalThis.localStorage){
  if(typeof assistantId!=='string'||!assistantId||!turnId||!action)return false
  const at=new Date(now).toISOString()
  if(action.type==='moment'){
    const list=decoded(storage,PULSE_POSTS,[])
    const text=clean(action.text,240)
    if(!Array.isArray(list)||!text||!['public','private'].includes(action.visibility))return false
    const id='pulse-'+encodeURIComponent(assistantId)+'-'+turnId+'-moment'
    if(list.some(row=>row?.id===id))return false
    return write(storage,PULSE_POSTS,[{id,assistantId,visibility:action.visibility,nonFactual:true,at,text,audience:null},...list],assistantId)
  }
  if(action.type!=='status'&&action.type!=='game')return false
  const key=action.type
  const current=readPulseSurface(assistantId,storage)
  if(current[key]?.id===turnId)return false
  const value=key==='status'?{id:turnId,at,label:clean(action.label,26),thought:clean(action.thought,70)}:{id:turnId,at,text:clean(action.text,160)}
  if(key==='status'?(!value.label||!value.thought):!value.text)return false
  const rows=decoded(storage,SURFACES,{})
  return write(storage,SURFACES,{...(compatible(rows)?rows:{}),[assistantId]:{...current,[key]:value}},assistantId)
}
