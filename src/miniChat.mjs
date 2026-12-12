import {isPrivateMemory} from './memoryPrivacy.mjs'
import {cleanupMessageText} from './messageCleanup.mjs'

// Desktop overlays can be used outside Qijian. Send only a small, deliberately
// projected set of recent ordinary text; never send the raw message objects.
export function miniChatSnapshot(conversation){
  if(!conversation||conversation.archived||isPrivateMemory(conversation))return null
  if(!Array.isArray(conversation.messages))return []
  return conversation.messages.slice(-32).filter(row=>
    (row?.role==='user'||row?.role==='assistant')&&!isPrivateMemory(row)&&!row.nonFactual&&!row.taskRunId
  ).slice(-16).flatMap(row=>{
    const plain=cleanupMessageText(String(row.content||'').slice(0,4000))
      .replace(/!\[[^\]\n]*\]\([^\)\n]*\)/gu,'[图片]')
      .trim()
    const body=plain||(row.attachments?.length?'[附件]':'')
    return body?[{role:row.role,text:body.length>1600?body.slice(0,1599)+'…':body}]:[]
  })
}
