export const WINDOW_STAMP_KEY='ai-home.home.windowStampMotifs'
export const windowStampMotifs=Object.freeze(['sprig','wildflower','record','airplane','cottage','cats'])
const priorMotifs=new Map(Object.entries({
  flower:'wildflower',moon:'cottage',coffee:'record',music:'record',sun:'sprig',
  book:'airplane',star:'cottage',heart:'cats',sparkles:'airplane',
}))
function stampSeed(key){
  // Conversation IDs already carry entropy. Hashing keeps renders pure and the first
  // choice stable even before persistence, without a runtime random draw per render.
  let hash=2166136261
  for(let i=0;i<key.length;i++)hash=Math.imul(hash^key.charCodeAt(i),16777619)
  return hash>>>0
}
export const stampKey=(assistantId,conversationId)=>JSON.stringify([assistantId,conversationId])

export function stampAssignments(previous,keys){
  const entries=previous&&typeof previous==='object'&&!Array.isArray(previous)?Object.entries(previous):[]
  const result=Object.fromEntries(entries.map(([key,motif])=>[key,priorMotifs.get(motif)??motif])
    .filter(([key,motif])=>key.startsWith('["')&&windowStampMotifs.includes(motif)))
  const hits=new Map(windowStampMotifs.map(motif=>[motif,0]))
  for(const value of Object.values(result))hits.set(value,hits.get(value)+1)
  for(const key of keys){
    if(Object.hasOwn(result,key))continue
    const min=Math.min(...hits.values())
    const choices=windowStampMotifs.filter(motif=>hits.get(motif)===min)
    const motif=choices[stampSeed(key)%choices.length]
    result[key]=motif;hits.set(motif,hits.get(motif)+1)
  }
  return result
}

// 主页每次渲染都会为每个会话算最后聊天时间；全量扫描+逐条 Date.parse
// 在长历史上是周期性长任务。消息数组引用不变结果就不变，按引用缓存。
const lastAtCache=new WeakMap()
export function lastConversationMessageAt(messages){
  if(Array.isArray(messages)&&lastAtCache.has(messages))return lastAtCache.get(messages)
  let latest='',best=-Infinity
  for(const message of messages||[]){
    if((message.role!=='assistant'&&message.role!=='user')||(!message.content?.trim()&&!message.attachments?.length))continue
    const at=[message.at,message.usage?.at].find(value=>typeof value==='string'&&Number.isFinite(Date.parse(value)))||''
    const ms=Date.parse(at)
    if(ms>best){latest=at;best=ms}
  }
  if(Array.isArray(messages))lastAtCache.set(messages,latest)
  return latest
}

export function stampDay(iso){
  const date=new Date(iso)
  if(!Number.isFinite(date.getTime()))return null
  const pad=n=>String(n).padStart(2,'0')
  const month=pad(date.getMonth()+1),day=pad(date.getDate())
  return {label:month+'.'+day,dateTime:date.getFullYear()+'-'+month+'-'+day}
}
