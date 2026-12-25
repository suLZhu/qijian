import {centralSet} from './centralWriteGate.mjs'
// A window marker is not a transcript or a cached MCP result.
export const LATENT_OPENINGS_KEY='ai-home.latentWindowRecall.v1'
const START='latent_session_start'
const MAX_MARKERS=2048
const RAM=new Set()

function readMarkers(storage){
  try{
    const rows=JSON.parse(storage?.getItem(LATENT_OPENINGS_KEY)||'[]')
    return Array.isArray(rows)?rows.filter(key=>typeof key==='string').slice(-MAX_MARKERS):[]
  }catch{return []}
}

export function successfulLatentOpening(result){
  if(!result||typeof result!=='object'||result.isError===true||result.ok===false||result.error)return false
  const structured=result.structuredContent
  if(structured&&(structured.isError===true||structured.ok===false||structured.error))return false
  return Array.isArray(result.content)&&result.content.some(part=>part?.type==='text'&&typeof part.text==='string'&&part.text.trim())
}

export function createLatentWindowRecall(storage, assistantId, conversationId){
  const keyFor=route=>assistantId&&conversationId&&route?.person===assistantId&&route.name===START&&route.id
    ?JSON.stringify([assistantId,conversationId,route.id]):''
  const previous=new Set(readMarkers(storage))
  const tried=new Set()
  return {
    completed(route){
      const key=keyFor(route)
      return !!key&&(previous.has(key)||RAM.has(key))
    },
    begin(route){
      const key=keyFor(route)
      if(!key)return null
      if(tried.has(key)||previous.has(key)||RAM.has(key))return false
      tried.add(key)
      return true
    },
    finish(route,result){
      const key=keyFor(route)
      if(!key||!tried.has(key)||!successfulLatentOpening(result))return
      RAM.add(key)
      if(RAM.size>MAX_MARKERS)RAM.delete(RAM.values().next().value)
      previous.add(key)
      try{
        const rows=[...new Set([...readMarkers(storage),key])].slice(-MAX_MARKERS)
        centralSet(storage,LATENT_OPENINGS_KEY,JSON.stringify(rows))
      }catch{/* Keep this window deduplicated in memory if the device cannot persist it. */}
    },
  }
}
