import {claimDreamJob,completeLocalDreamNote,queueDreamJob,readDreamJobs} from './dreamStore.mjs'
import {DREAM_IDLE_MS,DREAM_PERIOD_MS,DREAM_RETRY_MS,dreamScheduledDay} from './dreamRules.mjs'
import {isPrivateMemory} from './memoryPrivacy.mjs'
import {inMemoryPartition} from './memorySchema.mjs'
import {runLocalMemoryMaintenance} from './memoryLocalOrganize.mjs'

const sensitive=/密码|验证码|身份证|银行卡|密钥|api[ _-]?key|token|https?:|私密|病历|用药/iu

export function localDreamEvidence(conversations, now, partition){
  const evidence=[]
  for(const session of conversations||[]){
    if(!session.id||session.archived||isPrivateMemory(session)||!inMemoryPartition(session,partition))continue
    for(const row of (session.messages||[]).slice(-64)){
      if(!row.id||row.role!=='user'||row.taskRunId||row.nonFactual||isPrivateMemory(row)||row.attachments?.length||typeof row.content!=='string')continue
      const at=Date.parse(row.at||row.createdAt||'')
      if(!Number.isFinite(at)||at>now)continue
      const content=row.content.trim().slice(0,280)
      if(!content||sensitive.test(content))continue
      evidence.push({id:String(row.id),sessionId:String(session.id),role:'user',at:new Date(at).toISOString(),content})
    }
  }
  return evidence.sort((a,b)=>a.at.localeCompare(b.at)||a.sessionId.localeCompare(b.sessionId)||a.id.localeCompare(b.id)).slice(-36)
}

const sketches=[
  [/计划|准备|明天|下周|约好|答应|待办/u,'我在梦里把空白的日历翻到下一页。页角夹着一张便签，提醒我还有话可以接着说。'],
  [/喜欢|偏爱|习惯|每天|想要/u,'我梦见一本薄册，打开时落下一片书签。那些常被提起的小事，像折好的纸角，不必急着翻完。'],
  [/画|花|窗|照片|电影|音乐|歌|书/u,'我在梦里看见窗边摊着一本画册。几张没画完的纸被风吹起，又轻轻落回原处。'],
  [/累|开心|难过|想念|生气|困/u,'我梦见路边有一盏罩着薄纸的灯。走近才看见，地上还有一大片地方可以安静地坐一会儿。'],
]
const quiet=[
  '我梦见有人把纸页铺开，却没有急着写字。墨迹干透以后，我把这一页留在了这里。',
  '我在梦里收起一把钥匙，门后是一张只写了几行的小纸条。醒来时只想把它夹进册子，不给它添上没发生的故事。',
  '我梦见窗台上放着一个浅碟，日光照得它像半轮月亮。我坐了一会儿，把空白留给下一次见面。',
]
function draftNote(evidence){
  const text=evidence.map(row=>row.content).join(' ')
  const anchor=evidence.at(-1)
  let seed=0
  for(const char of anchor.sessionId+anchor.id)seed=(Math.imul(seed,31)+char.charCodeAt(0))>>>0
  return {
    monologue:sketches.find(([pattern])=>pattern.test(text))?.[1]||quiet[seed%quiet.length],
    summary:'本机夜记 · 参考 '+evidence.length+' 条对话，仅为虚构小记，不代表发生过这些事。',
  }
}
const cursor=ref=>JSON.stringify([ref.sessionId,ref.id,ref.at])

export async function runLocalDream({person,conversations,schedule,manual=false,readCurrentEvidence,db,partition,now=Date.now}){
  if(!person)return null
  const started=now()
  const day=manual?null:dreamScheduledDay(schedule,started)
  if(!manual&&!day)return null
  const evidence=localDreamEvidence(conversations,started,partition)
  const newest=evidence.at(-1)
  if(!newest||(!manual&&started-Date.parse(newest.at)<DREAM_IDLE_MS))return null
  const sourceCursor=cursor(newest)
  const id=day?JSON.stringify(['dream-daily',day]):JSON.stringify(['local-dream',newest.sessionId,newest.id,Math.floor(started/DREAM_PERIOD_MS)])
  const job=await claimDreamJob(person,{id,owner:crypto.randomUUID(),now:started,scheduleDay:day,sourceCursor,
    skipRepeatedSource:true,isolatePending:true},db,partition)
  if(!job)return null
  try{
    const jobs=await readDreamJobs(person,db,partition)
    const completed=jobs.filter(row=>row.status==='success').map(row=>row.sourceCursor)
    const previous=evidence.findLastIndex(ref=>completed.includes(cursor(ref)))
    const material=evidence.slice(previous+1).slice(-12)
    const maintenance=await runLocalMemoryMaintenance(person,schedule,started,db)
    const current=readCurrentEvidence?localDreamEvidence(readCurrentEvidence(),started,partition):material
    const allowed=new Map(current.map(ref=>[cursor(ref),ref.content]))
    if(!material.length||material.some(ref=>allowed.get(cursor(ref))!==ref.content))throw Error('原文已变化')
    const done=await completeLocalDreamNote(person,job,{dream:draftNote(material),evidence:material,maintenance,now:now()},db,partition)
    if(!done)throw Error('本次任务或原文已变化')
    return {mode:'local',status:'success',reason:'本机夜记已生成'}
  }catch{
    await queueDreamJob(person,job,{reason:'本机夜记未完成，原文保留。',now:now(),retryAt:now()+DREAM_RETRY_MS},db,partition)
    return {mode:'local',status:'queued',reason:'本机夜记未完成'}
  }
}
