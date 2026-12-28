import { isPrivateMemory } from './memoryPrivacy.mjs'
import { yieldToMain } from './perfYield.mjs'
let worker,serial=0
const inflight=new Map(),scopes=new Map()
const BATCH=128
function unavailable(error){
  worker?.terminate();worker=undefined
  for(const pending of inflight.values())pending.reject(error)
  inflight.clear()
  for(const s of scopes.values())s.synced.clear()
}
function getWorker(){
  if(worker)return worker
  if(typeof Worker==='undefined')throw Error('后台历史索引不可用')
  worker=new Worker(new URL('./historyWorker.mjs',import.meta.url),{type:'module'})
  worker.onmessage=event=>{
    const {id,result,error}=event.data||{},pending=inflight.get(id)
    if(!pending)return
    inflight.delete(id)
    if(error)pending.reject(Error(error));else pending.resolve(result)
  }
  worker.onerror=()=>unavailable(Error('后台历史索引运行失败'))
  worker.onmessageerror=()=>unavailable(Error('后台历史索引回执读取失败'))
  return worker
}
function rpc(command){
  return new Promise((resolve,reject)=>{
    const id=++serial
    try{const target=getWorker();inflight.set(id,{resolve,reject});target.postMessage({id,command})}
    catch(error){inflight.delete(id);reject(error)}
  })
}
function projection(row){
  // Only fields used by history index/privacy/tool filtering. In particular
  // no base64 image bytes, tool trace, prompt, API key or full rendering state.
  if(!row)return null
  const workerPrivate=isPrivateMemory(row)
  return {id:row.id,role:row.role,at:row.at,content:row.content,rawContent:row.rawContent,
    nonFactual:row.nonFactual,workflowFolded:row.workflowFolded,pending:row.pending,
    streaming:row.streaming,contextNote:row.contextNote,workerPrivate,
    ...(row.quote?{quote:{text:row.quote.text,private:!!row.quote.private}}:{}),
    ...(row.text!==undefined?{text:row.text,authorId:row.authorId,authorName:row.authorName}:{}),
    ...(workerPrivate?{privacyLevel:'L3_intimate'}:{})}
}
function metaOf(conv){
  const workerPrivate=isPrivateMemory(conv)
  return {id:conv.id,title:conv.title,workerOwner:conv.workerOwner,workerGroup:conv.workerGroup,workerPrivate,...(workerPrivate?{privacyLevel:'L3_intimate'}:{})}
}
function stateOf(scope){
  let state=scopes.get(scope)
  if(!state){state={synced:new Map(),tail:Promise.resolve()};scopes.set(scope,state)}
  return state
}
async function sync(scope,state,conversations){
  const next=new Map()
  // Group/private scopes can contain two rows with the same legacy ID;
  // use their ordered occurrence so the existing algorithm's behavior is preserved.
  const occurrences=new Map()
  for(const conv of conversations||[]){
    if(!conv?.id||!Array.isArray(conv.messages))continue
    const logicalId=JSON.stringify([conv.workerOwner||'',conv.workerGroup||false,conv.id])
    const i=occurrences.get(logicalId)||0;occurrences.set(logicalId,i+1)
    next.set(JSON.stringify([logicalId,i]),conv)
  }
  await rpc({scope,op:'begin',keys:[...next.keys()]})
  for(const [key,conv] of next){
    const old=state.synced.get(key)
    if(old===conv)continue
    const meta=metaOf(conv)
    if(old?.messages===conv.messages && old.title===conv.title&&old.workerOwner===conv.workerOwner&&isPrivateMemory(old)===meta.workerPrivate)continue
    await rpc({scope,op:'meta',key,meta,length:conv.messages.length})
    const rows=[]
    for(let i=0;i<conv.messages.length;i++){
      if(old?.messages[i]!==conv.messages[i])rows.push([i,projection(conv.messages[i])])
      if(rows.length>=BATCH){await rpc({scope,op:'patch',key,rows:rows.splice(0)});await yieldToMain()}
      else if(i>0&&i%2048===0)await yieldToMain()
    }
    if(rows.length)await rpc({scope,op:'patch',key,rows})
  }
  state.synced=next
}
function scoped(scope,conversations,command){
  const state=stateOf(scope)
  const job=state.tail.catch(()=>{}).then(async()=>{
    try{await sync(scope,state,conversations);return await rpc({scope,...command})}
    catch(error){state.synced.clear();try{await rpc({scope,op:'reset'})}catch{};throw error}
  })
  state.tail=job
  return job
}
// Adapter supplies the exact keyword result, weak candidates and current
// source checks in one RPC so concurrent turns cannot blend scopes.
export function backgroundHistoryIndex(scope,conversations,cores){
  return { prepare:(text,recent,options,refs)=>scoped(scope,conversations,{op:'prepare',cores,text,recent,options,refs}) }
}
export const warmHistoryIndex=(scope,conversations,cores)=>scoped(scope,conversations,{op:'warm',cores})
export const searchHistoryInWorker=(scope,conversations,cores,query,options)=>scoped(scope,conversations,{op:'explicit',cores,query,options})

// User search keeps its own scope, separate from assistant recall rules (same
// original user-visible search semantics, no whole-library scan on UI thread).
export function searchUserHistoryInWorker(input){
  const {conversationsByAssistant,groupMessages,groupConversationId,...rest}=input
  const conversations=Object.entries(conversationsByAssistant||{}).flatMap(([owner,list])=>
    (list||[]).map(conv=>({...conv,workerOwner:owner})))
  if(groupConversationId)conversations.push({id:groupConversationId,workerGroup:true,messages:groupMessages||[]})
  return scoped('__user_search__',conversations,{op:'ui-search',input:{...rest,groupConversationId}})
}

export function releaseUserHistoryIndex(){
  const scope='__user_search__',state=scopes.get(scope)
  if(!state)return
  const release=state.tail.catch(()=>{}).then(async()=>{
    state.synced.clear()
    if(worker)await rpc({scope,op:'reset'})
  }).catch(()=>{})
  state.tail=release
}
