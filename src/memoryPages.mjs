import {canRecallMemory} from './memoryPrivacy.mjs'
import {apiFetch} from './apiBase.mjs'
import {eligibleForRecall,memoryRecallTier} from './memoryActivity.mjs'
import {hasDirectMemoryTopic} from './memoryFade.mjs'
import {decayedRepeatWeight} from './memoryRecall.mjs'

// 两种后端统一分页，失败时保留旧视图并显示错误，不能把前一百条伪装成全部记忆。
export async function fetchAllMemoryRecords(person, lifecycle, fetchApi = apiFetch, options = {}) {
  const records = [], seen = new Set(), pageSize = 500
  for (let offset = 0; offset < 100000; offset += pageSize) {
    const params = new URLSearchParams({person,limit:String(pageSize),offset:String(offset)})
    if (options.trash) params.set('trash','1')
    if (options.recall) params.set('recall','1')
    if (lifecycle) params.set('lifecycle',lifecycle)
    params.set('includeEmbedding',options.includeEmbedding?'1':'0')
    const response = await fetchApi('/api/memory/records?' + params, {credentials:'include'})
    const data = await response.json().catch(()=>({}))
    if (!response.ok) throw new Error(data.error || '读取记忆失败（HTTP ' + response.status + '）')
    if (!Array.isArray(data.records)) throw new Error('记忆列表格式无效')
    let added = 0
    for (const record of data.records) {
      if (!record || typeof record.id !== 'string' || !record.id || record.person !== person) throw new Error('记忆记录格式无效或不属于当前助手')
      if (!seen.has(record.id)) { seen.add(record.id); records.push(record); added++ }
    }
    if (data.records.length < pageSize) return records
    if (!added) throw new Error('记忆分页没有推进，请检查服务器版本')
  }
  throw new Error('记忆数量超过读取上限，请使用备份导出')
}

// 聊天召回整个分页过程共用一个软时限，超时或停止生成后取消后续请求。
export async function fetchMemoryRecordsWithin(person, lifecycle, {signal, timeoutMs = 900, fetchApi = apiFetch, includeEmbedding = false, recall = false} = {}) {
  if (signal?.aborted) throw new Error('记忆检索已取消')
  const controller = new AbortController()
  let timer, onAbort
  const stop = new Promise((_, reject) => {
    onAbort = () => { controller.abort(); reject(new Error('记忆检索已取消')) }
    if (signal?.aborted) { onAbort(); return }
    signal?.addEventListener('abort', onAbort, {once:true})
    timer = setTimeout(() => { controller.abort(); reject(new Error('记忆检索超时')) }, Math.max(1, timeoutMs))
  })
  try {
    return await Promise.race([
      fetchAllMemoryRecords(person, lifecycle, (url,init) => {
        if (controller.signal.aborted) throw new Error('记忆检索已取消')
        return fetchApi(url,{...init,signal:controller.signal})
      }, {includeEmbedding, recall}),
      stop,
    ])
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', onAbort)
  }
}

// 按查询与关键词、标题和正文的关联度排序；向量可用时同样参与排序。
export function rankMemoryRecords(records, query, queryVector, cosine, queryModel = '', {assistantId,privacyContext,conversationId} = {}) {
  const text = String(query || '').normalize('NFKC').trim().toLowerCase().slice(0, 500)
  const words = text.split(/[\s，。！？、,.!?；;：:（）()]+/).filter(x=>x.length >= 2).slice(0, 8)
  const terms = [...new Set(words.flatMap(word => {
    if (!/[\u3400-\u9fff]/u.test(word) || word.length <= 4) return [word]
    const parts=[]
    for (let i=0; i+3<=word.length && parts.length<12; i+=2) parts.push(word.slice(i,i+3))
    return parts
  }))].slice(0,20)
  return (Array.isArray(records) ? records : []).filter(record=>canRecallMemory(record,assistantId,privacyContext,conversationId)&&(!record.lifecycle||eligibleForRecall(record))&&!record.deletedAt&&!record.supersededBy&&record.factState!=='retracted'&&record.factState!=='superseded').map(record => {
    const keywords=String(record.keywords || '').normalize('NFKC').toLowerCase().split(/[,，、\s]+/).filter(Boolean)
    const content=(String(record.title || '')+'\n'+String(record.content || '')+'\n'+String(record.keywords || '')).normalize('NFKC').toLowerCase()
    const keywordScore=keywords.filter(keyword=>text.includes(keyword)).length
    const numbers=new Set(content.match(/\d+(?:\.\d+)?/g)||[])
    const textScore=terms.filter(term=>/^\d+(?:\.\d+)?$/.test(term)?numbers.has(term):content.includes(term)).length * 0.5
    const vectorScore=queryVector && Array.isArray(record.embedding) && (!record.embedModel || record.embedModel === queryModel) && typeof cosine === 'function' ? cosine(queryVector,record.embedding) : 0
    const tier=memoryRecallTier(record)
    const slow=tier==='archived'||tier==='fading'||record.manualArchive
    if(slow&&!hasDirectMemoryTopic(record,text,vectorScore))return {record,score:0}
    const weight=tier==='archived'?0.35:tier==='fading'?0.4:tier==='pinned'?1.15:1
    const matched=vectorScore*2+keywordScore+textScore
    const base=matched>0?matched+decayedRepeatWeight(record):matched
    return {record,score:(slow?Math.max(1,base):base)*weight}
  }).filter(item=>item.score>0.15).sort((a,b)=>b.score-a.score).slice(0,4)
}

// Chat recall candidates: ask the backend to pre-filter by clue and return
// only a bounded candidate set. Timeout/failure is reported as an explicit
// incomplete state — callers must not present "not searched" as "not found".
export async function fetchMemoryCandidatesWithin(person, lifecycle, {query = '', signal, timeoutMs = 2200,
  fetchApi = apiFetch, includeEmbedding = false, recall = false, limit = 128, vectorScores = null} = {}) {
  if (signal?.aborted) return {records:[], complete:false, reason:'cancelled'}
  const params = new URLSearchParams({person, candidates:'1', q:String(query || '').slice(0,500),
    limit:String(limit)})
  // 向量桶：语义命中的记忆 id:相似度随候选请求下发预筛，
  // 同义零词面重叠的旧记忆也能进候选池。
  const vids = vectorScores ? [...(vectorScores instanceof Map ? vectorScores.entries() : Object.entries(vectorScores))]
    .filter(([id, score]) => id && Number(score) >= 0.35).slice(0, 64)
    .map(([id, score]) => encodeURIComponent(id) + ':' + Number(score).toFixed(3)).join(',') : ''
  if (vids) params.set('vids', vids)
  if (recall) params.set('recall','1')
  if (lifecycle) params.set('lifecycle',lifecycle)
  if (includeEmbedding) params.set('includeEmbedding','1')
  const controller = new AbortController()
  let timer, onAbort, timedOut = false
  const stop = new Promise((_, reject) => {
    onAbort = () => { controller.abort(); reject(new Error('记忆检索已取消')) }
    signal?.addEventListener('abort', onAbort, {once:true})
    timer = setTimeout(() => { timedOut = true; controller.abort(); reject(new Error('记忆检索超时')) },
      Math.max(1, timeoutMs))
  })
  try {
    const data = await Promise.race([
      (async () => {
        const response = await fetchApi('/api/memory/records?' + params,
          {credentials:'include', signal:controller.signal})
        const body = await response.json().catch(()=>({}))
        if (!response.ok) throw new Error(body.error || '读取记忆失败（HTTP ' + response.status + '）')
        return body
      })(),
      stop,
    ])
    if (data.candidate === true && Array.isArray(data.records)) {
      for (const record of data.records) {
        if (!record || typeof record.id !== 'string' || record.person !== person) {
          return {records:[], complete:false, reason:'invalid'}
        }
      }
      return {records:data.records, complete:data.complete === true, scanned:data.scanned,
        truncated:data.truncated === true, dropped:data.dropped, eligible:data.eligible,
        buckets:data.buckets, reason:data.reason || ''}
    }
    // Older/server backend without candidate support: fall back to paging,
    // still bounded by the same soft deadline via the abort signal.
    const records = await Promise.race([
      fetchAllMemoryRecords(person, lifecycle,
        (url,init) => fetchApi(url,{...init,signal:controller.signal}), {includeEmbedding, recall}),
      stop,
    ])
    return {records, complete:true, fallback:true}
  } catch (error) {
    if (signal?.aborted) return {records:[], complete:false, reason:'cancelled'}
    return {records:[], complete:false, reason:timedOut ? 'timeout' : 'error',
      error:error instanceof Error ? error.message : String(error)}
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', onAbort)
  }
}

export const MEMORY_SEARCH_INCOMPLETE_NOTICE =
  '【记忆检索状态】本轮记忆检索未完成（超时或失败），没有查完。不得据此断言某事没有发生、不存在或不记得；若与当前话题相关，应说明这次没查完。'
