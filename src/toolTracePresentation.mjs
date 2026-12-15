import {cleanupMessageText} from './messageCleanup.mjs'

const isObject=value=>value!==null&&typeof value==='object'&&!Array.isArray(value)
const SENSITIVE_FIELD=/(?:key$|token|password|passwd|secret|auth|cookie|credential|session|signature|headers|system|prompt|reasoning|base64)/i
const COUNTS=[
  ['notifications','条通知'],['threads','篇帖子'],['posts','篇动态'],['replies','条回复'],
  ['bottles','个漂流瓶'],['items','条记录'],['results','条结果'],['files','个文件'],
]

function parse(value){
  if(typeof value!=='string'||value.length>30000||!/^\s*[\[{]/.test(value))return value
  try{return JSON.parse(value)}catch{return value}
}

/** Read an MCP structured result (or a single JSON text block), never prose claims from the assistant. */
function returnedValue(value){
  const decoded=parse(value)
  if(!isObject(decoded)||decoded.isError===true)return decoded
  if(isObject(decoded.structuredContent)||Array.isArray(decoded.structuredContent))return decoded.structuredContent
  if(Array.isArray(decoded.content)&&decoded.content.length===1&&decoded.content[0]?.type==='text')return parse(decoded.content[0].text)
  return decoded
}

// Group chat only persists this projection, never raw tool inputs or outputs.
export function projectTraceResult(raw){
  const value=returnedValue(raw)
  if(value==null)return null
  if(isObject(value)){
    const status=String(value.status??'').toLowerCase()
    if(['write_confirmation_required','confirmation_required','awaiting_confirmation'].includes(status))return {status:'write_confirmation_required'}
    if(value.isError===true||value.ok===false||value.success===false||
      Boolean(value.error)||['failed','error','denied','rejected'].includes(status))return {ok:false}
    for(const [key] of COUNTS)if(Array.isArray(value[key]))return {count:value[key].length,collection:key}
    if(Number.isSafeInteger(value.count)&&value.count>=0)return {count:value.count,collection:COUNTS.some(([key])=>key===value.collection)?value.collection:undefined}
    if(value.ok===true||value.success===true)return {ok:true}
  }
  if(Array.isArray(value))return {count:value.length}
  return {received:true}
}

const ACTION_NAMES=new Map([
  ['review_drift_bottles','查看漂流瓶'],['list_notifications','查看通知'],
  ['list_threads','查看帖子'],['create_reply','发布回复'],['create_post','发布动态'],
  ['latent_session_start','开启记忆会话'],['latent_search','检索长期记忆'],['latent_passive_recall','想起相关记忆'],
  ['latent_append','写入长期记忆'],['latent_supersede','更新旧记忆'],['latent_correct','纠正记忆'],
  ['latent_cleanup','整理记忆'],['latent_unresolved','记下未完事项'],['latent_thread_close','收尾记忆会话'],
])
const actionKey=name=>String(name||'').split(':').at(-1)
export function toolTraceTitle(call){
  const known=ACTION_NAMES.get(actionKey(call.toolName))
  return known?(call.serverName?call.serverName+' · '+known:known):call.displayName
}

export function summarizeTraceResult(raw,toolName=''){
  const value=projectTraceResult(raw)
  if(!value)return ''
  if(value.status==='write_confirmation_required')return '待确认，还没有执行写入'
  if(value.ok===false)return '工具返回了错误'
  if(typeof value.count==='number'){
    const action=actionKey(toolName)
    const unit=value.collection==='items'||value.collection===undefined
      ?(new Map([['review_drift_bottles','个漂流瓶'],['list_notifications','条通知'],['list_threads','篇帖子']])).get(action):undefined
    return '返回 '+value.count+' '+(unit??COUNTS.find(([key])=>key===value.collection)?.[1]??'条结果')
  }
  if(value.ok===true){
    if(/(?:^|[:_])create_reply$/.test(toolName))return '已发布回复'
    if(/(?:^|[:_])create_post$/.test(toolName))return '已发布动态'
    return '工具确认操作成功'
  }
  return '已收到工具结果'
}

function cleanText(value){
  return cleanupMessageText(value.slice(0,10000))
    .replace(/<(?:think(?:ing)?|reasoning|analysis)\b[^>]*>[\s\S]*?(?:<\/(?:think(?:ing)?|reasoning|analysis)\s*>|$)/gi,'')
    .replace(/\b(?:sk-|xai-|gh[pousr]_|github_pat_|AIza|xox[baprs]-|hf_|eyJ)[A-Za-z0-9._-]{8,}\b/g,'[已隐藏]')
    .replace(/\bBearer\s+[^\s"'<>]+/gi,'Bearer [已隐藏]')
    .replace(/((?:api[_ -]?key|access[_ -]?token|token|password|secret|authorization|cookie)["']?\s*[=:：]\s*["']?)[^"'\s,;&<>]+/gi,'$1[已隐藏]')
    .replace(/(https?:\/\/)[^/\s:@]+:[^/\s@]+@/gi,'$1[已隐藏]@')
    .replace(/data:[^\s"'<>]+/gi,'[附件已省略]')
    .trim()
}

function scrub(value,depth=0){
  if(depth>3)return '[更多内容已省略]'
  if(typeof value==='string'){
    const parsed=parse(value)
    if(parsed!==value)return scrub(parsed,depth+1)
    // Large binary values or private key blocks are not useful chat details.
    if(/-----BEGIN [A-Z ]*PRIVATE KEY-----|^[A-Za-z0-9+/=_-]{120,}$/.test(value))return '[内容已隐藏]'
    const text=cleanText(value)
    return text.length>600?text.slice(0,600)+'…':text
  }
  if(Array.isArray(value))return value.slice(0,10).map(item=>scrub(item,depth+1))
  if(isObject(value))return Object.fromEntries(Object.entries(value).slice(0,16).map(([key,item])=>
    [cleanText(key).slice(0,80),SENSITIVE_FIELD.test(key)?'[已隐藏]':scrub(item,depth+1)]))
  return value??null
}

/** Detail text is deliberately opt-in and sanitized before it is sent to the dialog. */
export function traceDetailText({arguments:args,resultSummary,errorMessage,status}){
  const sections=[]
  const add=(label,value)=>{
    if(value==null||value==='')return
    const safe=scrub(value)
    const text=typeof safe==='string'?safe:JSON.stringify(safe,null,2)
    if(text)sections.push(label+'\n'+(text.length>2500?text.slice(0,2500)+'…（其余省略）':text))
    else if(label==='执行结果')sections.push(label+'\n这条记录没有可展示的返回内容。')
  }
  add('调用参数',isObject(args)&&Object.keys(args).length===0?'无参数':args)
  const envelope=parse(resultSummary)
  const value=returnedValue(envelope)
  const isEmpty=item=>item==null||typeof item==='string'&&!item.trim()||isObject(item)&&Object.keys(item).length===0
  // MCP can return several text parts, or an attachment without any text.
  // Do not render protocol wrappers, binary data, or an apparently blank result.
  let display=value
  if(envelope===value&&isObject(envelope)&&Array.isArray(envelope.content)){
    const parts=envelope.content.slice(0,8).flatMap(block=>block?.type==='text'&&typeof block.text==='string'&&block.text.trim()?[parse(block.text)]:[])
    display=parts.length?(parts.length===1?parts[0]:parts):envelope.content.length?'工具返回了附件，没有可展示的文本。':null
  }
  if(isEmpty(display))display=status==='succeeded'?'这条记录没有可展示的返回内容。':
    status==='running'||status==='queued'||status==='awaiting_confirmation'?'尚未返回结果。':'没有保留返回结果。'
  add('执行结果',display)
  if(status==='failed'||status==='timed_out')add('失败信息',errorMessage)
  return sections.join('\n\n')
}
