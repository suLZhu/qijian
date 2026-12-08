export const WINDOW_STAMP_KEY='ai-home.home.windowStampMotifs'
export const windowStampMotifs=['sprig','wildflower','flower','moon','coffee','music','sun','book','star','heart','sparkles']
export const stampKey=(assistantId,conversationId)=>JSON.stringify([assistantId,conversationId])

export function stampAssignments(previous,keys){
  const entries=previous&&typeof previous==='object'&&!Array.isArray(previous)?Object.entries(previous):[]
  const result=Object.fromEntries(entries.filter(([key,motif])=>key.startsWith('["')&&windowStampMotifs.includes(motif)))
  const hits=new Map(windowStampMotifs.map(motif=>[motif,0]))
  for(const value of Object.values(result))hits.set(value,hits.get(value)+1)
  for(const key of keys){
    if(Object.hasOwn(result,key))continue
    const motif=windowStampMotifs.reduce((first,next)=>hits.get(next)<hits.get(first)?next:first)
    result[key]=motif;hits.set(motif,hits.get(motif)+1)
  }
  return result
}

export function lastConversationMessageAt(messages){
  let latest='',best=-Infinity
  for(const message of messages||[]){
    if((message.role!=='assistant'&&message.role!=='user')||(!message.content?.trim()&&!message.attachments?.length))continue
    const at=[message.at,message.usage?.at].find(value=>typeof value==='string'&&Number.isFinite(Date.parse(value)))||''
    const ms=Date.parse(at)
    if(ms>best){latest=at;best=ms}
  }
  return latest
}

export function stampDay(iso){
  const date=new Date(iso)
  if(!Number.isFinite(date.getTime()))return null
  const pad=n=>String(n).padStart(2,'0')
  const month=pad(date.getMonth()+1),day=pad(date.getDate())
  return {label:month+'.'+day,dateTime:date.getFullYear()+'-'+month+'-'+day}
}
