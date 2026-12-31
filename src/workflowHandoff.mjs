// Use the actual occurrence ID. Do not merge unrelated runs just because they
// share a title, assistant, target, or timestamp.
export function workflowTraceKey(message){
  if(message?.role!=='assistant'||!message.id?.startsWith('workflow-output:')||!message.taskRunId?.startsWith('workflow:'))return ''
  const key=message.taskRunId.replace(/:(?:\d+|handoff)$/,'')
  return key===message.taskRunId?'':key
}
export function groupWorkflowTraces(messages){
  const groups=new Map(),byHead=new Map(),hidden=new Set()
  for(const message of messages){
    const key=workflowTraceKey(message)
    if(!key||!(message.workflowFolded||message.taskDetails?.trim()))continue
    const group=groups.get(key)
    if(group){group.push(message);hidden.add(message)}
    else{const items=[message];groups.set(key,items);byHead.set(message,items)}
  }
  return {byHead,hidden}
}

// 历史消息展示兼容：旧花园工作流把指令引用块拼进回复，展示时折掉。
export function splitGardenInstructionEcho(text){
  let instruction=''
  const content=String(text??'').replace(/^[\t ]*>[^\n]*(?:\n[\t ]*>[^\n]*)*/gm,block=>{
    if(instruction)return block
    const plain=block.replace(/^[\t ]*>[\t ]?/gm,'')
    if(!/^现在是你的花园时间[，,]/.test(plain.trim()))return block
    instruction=plain.trim()
    return ''
  }).trim()
  return {instruction,content}
}
