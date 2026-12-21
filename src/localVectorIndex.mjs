import {memoryTransaction} from './memoryDatabase.mjs'
import {isPrivateMemory} from './memoryPrivacy.mjs'
import {embedMemoryBatch,validMemoryVector} from './memoryModels.mjs'
import {canExternalizeText,containsSensitiveExternal} from './sensitiveText.mjs'

export const vectorIndexKey=slot=>slot?.vendorId&&slot?.model ? 'qj-vector:'+JSON.stringify([slot.vendorId,slot.model]) : ''
// 与 reranker/消息侧共用同一份外发敏感表（含工资/病情/住址/手机/邮箱）。
export const canVectorizeMemoryQuery=text=>canExternalizeText(text)
const textOf=row=>[row.title,row.content].filter(Boolean).join('\n').slice(0,900)
const allowed=row=>row.lifecycle==='active'&&!row.deletedAt&&!row.supersededBy&&!row.nonFactual&&
  !isPrivateMemory(row)&&row.scope!=='ops'&&!!row.content&&!containsSensitiveExternal(String(row.title)+' '+row.content)

export const hasIndexedMemory=(records,key)=>!!key&&records.some(row=>row.embedModel===key&&validMemoryVector(row.embedding))
const jobs=new Map()

export function indexLocalMemoryVectors({person,target,key,eligible=()=>true,stillCurrent=()=>true,db,fetchImpl}){
  if(!person||!target||!key)return Promise.reject(new Error('请先保存向量模型配置。'))
  if(jobs.has(person))return jobs.get(person)
  const job=(async()=>{
    const candidates=(await memoryTransaction(person,undefined,db)).filter(row=>allowed(row)&&eligible(row)&&
      (row.embedModel!==key||!validMemoryVector(row.embedding)))
      .sort((a,b)=>String(b.updatedAt).localeCompare(String(a.updatedAt)))
    const batch=candidates.slice(0,16)
    if(!batch.length)return {indexed:0,remaining:0}
    if(!stillCurrent())throw Error('向量配置已变化，请重新开始。')
    const result=await embedMemoryBatch(target,batch.map(textOf),fetchImpl)
    const tested=new Map(batch.map((row,i)=>[row.id,{row,vector:result[i]}]))
    const indexed=await memoryTransaction(person,(rows,store)=>{
      if(!stillCurrent())throw Error('向量配置已变化，未保存。')
      let count=0
      for(const row of rows){
        const entry=tested.get(row.id)
        if(!entry||row.title!==entry.row.title||row.content!==entry.row.content||!allowed(row)||!eligible(row))continue
        store.put({...row,embedding:entry.vector,embedModel:key})
        count++
      }
      return count
    },db)
    return {indexed,remaining:candidates.length-indexed}
  })().finally(()=>jobs.delete(person))
  jobs.set(person,job)
  return job
}
