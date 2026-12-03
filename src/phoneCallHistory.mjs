// Local call bookkeeping. No recording or transcript bytes belong in this log.
export const PHONE_CALL_HISTORY_PREFIX='ai-home.phoneCalls.v1.'
export const PHONE_CALL_RING_MS=30000
export const PHONE_CALL_HISTORY_LIMIT=100
const directions=new Set(['incoming','outgoing'])
const states=new Set(['ringing','connecting','connected','completed','missed','declined','cancelled','failed'])
const openStates=new Set(['ringing','connecting','connected'])
const clock=value=>typeof value==='number'&&Number.isFinite(value)&&value>=0
const keyFor=id=>PHONE_CALL_HISTORY_PREFIX+encodeURIComponent(id)
export const activePhoneCall=call=>!!call&&openStates.has(call.state)

export function makePhoneCall({assistantId,conversationId='',direction,timeoutMs=PHONE_CALL_RING_MS,id},now=Date.now()){
  if(typeof assistantId!=='string'||!assistantId.trim()||!directions.has(direction))throw Error('无效的通话对象')
  const call={
    id:id||crypto.randomUUID(),assistantId,conversationId,direction,
    state:direction==='incoming'?'ringing':'connecting',createdAt:now,updatedAt:now,
  }
  if(direction==='incoming'){
    const timeout=Number.isFinite(timeoutMs)?Math.max(100,Math.min(60000,Math.round(timeoutMs))):PHONE_CALL_RING_MS
    call.deadlineAt=now+timeout
  }
  return call
}

export function transitionPhoneCall(call,action,now=Date.now(),conversationId=''){
  if(!activePhoneCall(call))return call
  const at=Math.max(call.updatedAt,now)
  if(call.state==='ringing'){
    if(at>=(call.deadlineAt??Infinity))return {...call,state:'missed',endedAt:call.deadlineAt,updatedAt:at}
    if(action==='accept'&&conversationId)return {...call,state:'connecting',conversationId,updatedAt:at}
    if(action==='dismiss')return {...call,state:'declined',endedAt:at,updatedAt:at}
    if(action==='interrupt')return {...call,state:'missed',endedAt:at,updatedAt:at}
    if(action==='error')return {...call,state:'failed',endedAt:at,updatedAt:at}
    return call
  }
  if(action==='connected'&&call.state==='connecting')return {...call,state:'connected',connectedAt:at,updatedAt:at}
  if(action==='checkpoint'&&call.state==='connected'&&at>call.updatedAt)return {...call,updatedAt:at}
  if(action==='dismiss'||action==='error'||action==='interrupt'){
    const state=call.state==='connected'?(action==='error'?'failed':'completed'):action==='dismiss'?'cancelled':'failed'
    return {...call,state,endedAt:at,updatedAt:at}
  }
  return call
}

export function phoneCallDuration(call,now=Date.now()){
  if(!clock(call?.connectedAt))return 0
  return Math.floor(Math.max(0,(call.endedAt??now)-call.connectedAt)/1000)
}

function validCall(raw,id){
  return raw&&typeof raw.id==='string'&&raw.id.length>0&&raw.assistantId===id&&
    typeof raw.conversationId==='string'&&directions.has(raw.direction)&&states.has(raw.state)&&
    clock(raw.createdAt)&&clock(raw.updatedAt)&&
    [raw.connectedAt,raw.endedAt,raw.deadlineAt].every(value=>value===undefined||clock(value))
}

function readStoredCalls(assistantId,storage){
  const raw=JSON.parse(storage.getItem(keyFor(assistantId))||'[]')
  return Array.isArray(raw)?raw.filter(call=>validCall(call,assistantId)).slice(0,PHONE_CALL_HISTORY_LIMIT):[]
}

export function savePhoneCall(call,storage=globalThis.localStorage){
  if(!validCall(call,call?.assistantId))return false
  try{
    const rows=readStoredCalls(call.assistantId,storage).filter(row=>row.id!==call.id)
    rows.push(call)
    rows.sort((a,b)=>b.createdAt-a.createdAt)
    storage.setItem(keyFor(call.assistantId),JSON.stringify(rows.slice(0,PHONE_CALL_HISTORY_LIMIT)))
    return true
  }catch{ return false }
}

/** Incomplete logs survive process death; render them at the last known time.
 *  Never resume listening or treat time with the app closed as connected. */
export function readPhoneCallHistory(assistantId,{storage=globalThis.localStorage,activeId='',now=Date.now()}={}){
  try{
    return readStoredCalls(assistantId,storage)
      .map(call=>activePhoneCall(call)&&call.id!==activeId
        ? transitionPhoneCall(call,'interrupt',call.state==='ringing'?Math.min(now,call.deadlineAt??now):call.updatedAt)
        : call)
      .sort((a,b)=>b.createdAt-a.createdAt)
  }catch{ return [] }
}
