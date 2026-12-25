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

// 恢复裁决：用户消息已不在记录里（被删）的任务丢弃；running 转
// needs_review 防重发；pending 原样续跑。返回 {jobs,run,review}。
export function recoverCircleQueue(jobs,rows){
  const present=new Set((Array.isArray(rows)?rows:[]).map(row=>row?.id))
  const kept=[]
  for(const job of jobs){
    if(!present.has(job.userMessageId))continue
    kept.push(job.status==='running'?{...job,status:'needs_review'}:job)
  }
  return {
    jobs:kept,
    run:kept.filter(job=>job.status==='pending'),
    review:kept.filter(job=>job.status==='needs_review'),
  }
}
