import {historicalTimestamp} from './chatInjectionContext.mjs'
import {cleanupMessageText} from './messageCleanup.mjs'

export const NATURAL_WORKFLOW_REQUEST='现在直接对我说一句话，只发你要说的内容。'
const CADENCE=/^(?:触发后[，、：:\s]*)?(?:每(?:隔)?\s*[一二两三四五六七八九十\d]+\s*(?:个)?\s*(?:小时|分钟|天)|(?:当|如果)\s*(?:用户|对方)[^。！？\n]{0,28}(?:没|未|没有)[^。！？\n]{0,16}(?:互动|聊天|回复))/
const TASK_WORDING=/提醒|找(?:用户|对方|他|她|TA)聊天|(?:主动|去|就|需要|要|给|向).{0,14}(?:找|发|联系|聊天|问候)|语气s*[：:]|语气(?:要|保持|自然|亲昵|轻松)|不要(?:报幕|提到|透露)/
const TASK_LABEL=/^(?:[\s#>*-]*)(?:(?:当前)?工作流(?:设定|配置|名称|指令|规则)|任务(?:设定|配置|指令|规则)|触发(?:条件|频率)|执行步骤)\s*[：:]/u

export function looksLikeWorkflowInstructions(value){
  const line=String(value??'').trim()
  return TASK_LABEL.test(line)||(CADENCE.test(line)&&TASK_WORDING.test(line))
}

export function workflowStepForReply(workflow,step){
  if(workflow.createdBy==='assistant'&&step.type==='fixed'&&looksLikeWorkflowInstructions(step.text)){
    return {id:step.id,type:'ai',prompt:step.text,recent:true,context:true,notify:step.notify===true}
  }
  return step
}

/** Follow the owner's latest real conversation, not the drawer's last view,
 * a newly created blank chat, or a thread touched only by automation. */
export function workflowConversation(conversations,activeId,now=Date.now()){
  const available=conversations.filter(row=>!row.archived)
  let picked, latest=-1
  for(const row of available){
    const messages=row.messages||[]
    for(let i=messages.length-1;i>=0;i--){
      const m=messages[i]
      if(m.role!=='user'||m.pending||m.streaming||m.taskRunId||m.nonFactual||m.id?.startsWith('pending-'))continue
      const at=historicalTimestamp(m.at,now)
      if(at===undefined)continue
      if(at>latest||at===latest&&row.id===activeId){picked=row;latest=at}
      break
    }
  }
  return picked??available.find(row=>row.id===activeId)??available[0]
}

/** Build one bounded transcript for this conversation, treating old dialogue as data. */
export function workflowChatHistory(history,now=Date.now()){
  const rows=history.filter(m=>['user','assistant'].includes(m?.role)&&!m.streaming&&!m.pending&&!m.nonFactual&&!m.taskRunId&&
    m.privacyLevel!=='L3_intimate'&&typeof m.content==='string'&&m.content.trim())
  let lastUserAt
  for(const row of rows)if(row.role==='user'){
    const at=historicalTimestamp(row.at,now)
    if(at!==undefined&&(lastUserAt===undefined||at>lastUserAt))lastUserAt=at
  }
  let timing=''
  if(lastUserAt!==undefined){
    const minutes=Math.floor((now-lastUserAt)/60000)
    const hours=Math.floor(minutes/60),rest=minutes%60
    const phrase=minutes<1?'不到 1 分钟':hours?hours+' 小时'+(rest?' '+rest+' 分钟':''):minutes+' 分钟'
    timing='这段会话距用户上次亲自发消息约 '+phrase+'。只在自然时提起，不要把旧话题说成刚发生。'
  }
  return {timing,transcript:rows.slice(-12).flatMap(m=>{
    const content=cleanupMessageText(m.content).trim().slice(0,500)
    return content?[{说话人:m.role==='user'?'用户':'你',内容:content}]:[]
  })}
}

/** Only real dialogue goes into the outbox. Do not execute markup, post a task
 * prompt, or claim a tool ran based on model-generated syntax. */
export function workflowReplyText(raw,prompt){
  if(typeof raw!=='string'||/<\s*(?:tool_call|tool_calls|function_call|function_calls|invoke)\b/i.test(raw))return ''
  const text=cleanupMessageText(raw)
    .replace(/<(?:think(?:ing)?|reasoning)\b[^>]*>[\s\S]*?(?:<\/(?:think(?:ing)?|reasoning)\s*>|$)/gi,'')
    .trim().slice(0,3600)
  const compact=value=>String(value||'').normalize('NFKC').replace(/[\s\p{P}\p{S}]/gu,'')
  const rule=compact(prompt),reply=compact(text)
  if(!reply||looksLikeWorkflowInstructions(text)||text.split(/\r?\n/).some(line=>TASK_LABEL.test(line)))return ''
  const canEchoRule=rule.length>=8||looksLikeWorkflowInstructions(prompt)||/^(?:请|帮我|发个|告诉|用.{1,4}语气)/.test(String(prompt||'').trim())
  return canEchoRule&&rule&&(rule===reply||rule.length>=10&&reply.includes(rule))?'':text
}
