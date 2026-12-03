export type IncomingAssistantCall={assistantId:string;conversationId?:string;timeoutMs?:number}
const listeners=new Set<(request:IncomingAssistantCall)=>boolean>()

export function subscribeIncomingAssistantCalls(listener:(request:IncomingAssistantCall)=>boolean){
  listeners.add(listener)
  return ()=>{listeners.delete(listener)}
}

/**
 * Request an in-app simulated incoming call, never a telephone call.
 * A true return means a foreground ringer is shown; no microphone or model is
 * used before the user accepts. Busy, hidden and unavailable callers return false.
 */
export function requestIncomingAssistantCall(request:IncomingAssistantCall):boolean{
  if(typeof document==='undefined'||document.hidden||
    typeof request?.assistantId!=='string'||!request.assistantId.trim()||
    (request.conversationId!==undefined&&typeof request.conversationId!=='string'))return false
  for(const listener of listeners)if(listener(request))return true
  return false
}
