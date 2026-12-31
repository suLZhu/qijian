// 群聊排队落盘：忙时发的消息先落进群聊记录，再把「待回复」任务
// 落盘排队。刷新/被杀后恢复：pending 的自动续跑；running 的无法
// 确定上游是否已处理、回复是否已落盘，标 needs_review 等顾惟确认，
// 绝不自动重发（与私聊待发送队列同一口径）。任务只记锚点
// （userMessageId + 目标助手 id），正文以群聊记录为准，不存第二份。
import {centralSet} from './centralWriteGate.mjs'
import {readStoredJsonGuarded} from './corruptBackup.mjs'

export const CIRCLE_QUEUE_KEY='ai-home.companionCircle.queue.v1'

export function circleQueueKey(groupKey){
  return CIRCLE_QUEUE_KEY+'.'+groupKey
}

function normalizeJob(raw){
  if(!raw||typeof raw!=='object')return null
  if(typeof raw.id!=='string'||!raw.id)return null
  if(typeof raw.userMessageId!=='string'||!raw.userMessageId)return null
  if(!Array.isArray(raw.targetIds)||!raw.targetIds.length||
    !raw.targetIds.every(id=>typeof id==='string'&&id))return null
  if(!['pending','running','needs_review'].includes(raw.status))return null
  return {
    id:raw.id,
    userMessageId:raw.userMessageId,
    targetIds:[...new Set(raw.targetIds)],
    ...(typeof raw.fishRoundId==='string'&&raw.fishRoundId?{fishRoundId:raw.fishRoundId}:{}),
    status:raw.status,
    createdAt:Number.isFinite(raw.createdAt)?raw.createdAt:0,
  }
}

export function loadCircleQueue(storage,groupKey){
  // 损坏不当空：原文保留到 .corrupt-backup 并记诊断（与私聊待发送同口径），
  // 不静默丢排队任务还让下一次保存把原文抹掉。
  const raw=readStoredJsonGuarded(storage,circleQueueKey(groupKey),[],Array.isArray).value
  const seen=new Set()
  return (Array.isArray(raw)?raw:[]).map(normalizeJob).filter(job=>{
    if(!job||seen.has(job.id))return false
    seen.add(job.id);return true
  })
}

export function saveCircleQueue(storage,groupKey,jobs){
  const rows=(Array.isArray(jobs)?jobs:[]).map(normalizeJob).filter(Boolean)
  centralSet(storage,circleQueueKey(groupKey),JSON.stringify(rows),
    {validate:value=>Array.isArray(value)})
  return rows
}

export function enqueueCircleJob(jobs,job){
  const row=normalizeJob({...job,status:'pending'})
  if(!row)throw Error('群聊排队任务无效')
  // 同一条用户消息只排一次：重复入队（恢复+手发撞上）不重发。
  if(jobs.some(item=>item.userMessageId===row.userMessageId))return jobs
  return [...jobs,row]
}

export function patchCircleJob(jobs,id,status){
  return jobs.map(job=>job.id===id?{...job,status}:job)
}

export function removeCircleJob(jobs,id){
  return jobs.filter(job=>job.id!==id)
}

// 已回复对账（240 真机，群聊同私聊口径）：用户气泡之后跳过同批
// 排队气泡，紧跟目标助手的真回复（非半截）即算接住，队列状态
// 清掉不留「等待确认」假标签；半截/隔着用户新话不算已答。
export function circleJobAnswered(job, rows, queuedUserIds) {
  const at = (rows || []).findIndex(row => row?.id === job.userMessageId && row.authorId === null)
  if (at < 0) return false
  for (let i = at + 1; i < rows.length; i++) {
    const row = rows[i]
    if (!row) continue
    if (row.authorId === null) {
      if (queuedUserIds?.has(row.id)) continue
      return false
    }
    if (!job.targetIds.includes(row.authorId)) continue
    if (row.incomplete) continue
    return !!((typeof row.text === 'string' && row.text.trim()) || row.attachments?.length)
  }
  return false
}

// 恢复裁决：用户消息已不在记录里（被删）的任务丢弃；已真回复的
// 任务清掉不留假标签；running 转 needs_review 防重发；pending
// 原样续跑。返回 {jobs,run,review}。
export function recoverCircleQueue(jobs,rows){
  const present=new Set((Array.isArray(rows)?rows:[]).map(row=>row?.id))
  const queuedUserIds=new Set((jobs||[]).map(job=>job?.userMessageId))
  const kept=[]
  for(const job of jobs){
    if(!present.has(job.userMessageId))continue
    if(circleJobAnswered(job,rows,queuedUserIds))continue
    kept.push(job.status==='running'?{...job,status:'needs_review'}:job)
  }
  return {
    jobs:kept,
    run:kept.filter(job=>job.status==='pending'),
    review:kept.filter(job=>job.status==='needs_review'),
  }
}

// 连续发送整批取任务：当前全部 pending 合并成一轮，目标取并集
// （某条 @晏、另一条 @言 → 两人各回一轮接整批；@指定只有被@的接，
// 沿用每条入队时算好的 targetIds，不重算语义）。needs_review 在队时
// 整批堵住不跳序：失败批没确认前，后面的连发不抢先被接，免得重试
// 时同一批话被接两遍。返回 {jobs,userMessageIds,targetIds,blockedByReview}。
export function takeCircleBatch(jobs){
  const rows=Array.isArray(jobs)?jobs:[]
  if(rows.some(job=>job.status==='needs_review'))
    return {jobs:[],userMessageIds:[],targetIds:[],blockedByReview:true}
  const batch=rows.filter(job=>job.status==='pending')
  const targetIds=[]
  for(const job of batch)for(const targetId of job.targetIds)
    if(!targetIds.includes(targetId))targetIds.push(targetId)
  return {jobs:batch,userMessageIds:batch.map(job=>job.userMessageId),
    targetIds,blockedByReview:false}
}

export function patchCircleJobs(jobs,ids,status){
  const mark=new Set(ids||[])
  return jobs.map(job=>mark.has(job.id)?{...job,status}:job)
}

export function removeCircleJobs(jobs,ids){
  const drop=new Set(ids||[])
  return jobs.filter(job=>!drop.has(job.id))
}

// ── 持久确认才 dispatch（审计高风险4，群聊同私聊口径）──
// 整批先标 running 并落盘，成功才允许 dispatch；落盘失败返回
// ok:false 且内存批次转 needs_review（可见、可确认重试、本会话
// 不自动重复）。存储里的旧 pending 是原始意图，重启续跑一次
// 不构成已 dispatch 的重复。调用方必须查 ok。
export function persistCircleBatchForDispatch(storage, groupKey, jobs, ids) {
  const running = patchCircleJobs(jobs, ids, 'running')
  try {
    saveCircleQueue(storage, groupKey, running)
    return { ok: true, jobs: running, error: null }
  } catch (error) {
    return { ok: false, jobs: patchCircleJobs(jobs, ids, 'needs_review'), error }
  }
}

// ── 恢复对账（审计高风险3）──
// 群任务只记锚点：用户消息不在恢复后群记录里 = 已回滚/已删，
// 清理孤儿；消息还在的一律转 needs_review 隔离待审，恢复后
// 不自动发送未确认内容。rows 是恢复后真实群行（merge 时为
// 本机∪备份，replace 时为备份行）。
export function reconcileCircleQueueAfterRestore(jobs, rows) {
  const present = new Set((Array.isArray(rows) ? rows : []).map(row => row?.id))
  const kept = []
  let dropped = 0, isolated = 0
  const queuedUserIds = new Set((Array.isArray(jobs) ? jobs : []).map(job => job?.userMessageId))
  for (const job of (Array.isArray(jobs) ? jobs : [])) {
    if (!present.has(job.userMessageId)) { dropped++; continue }
    // 已真回复过的任务恢复后直接清掉，不隔离成等待确认（240）。
    if (circleJobAnswered(job, rows, queuedUserIds)) { dropped++; continue }
    if (job.status !== 'needs_review') isolated++
    kept.push({ ...job, status: 'needs_review' })
  }
  return { jobs: kept, kept: kept.length, dropped, isolated }
}
