import { isPrivateMemory } from './memoryPrivacy.mjs'
import { yieldToMain } from './perfYield.mjs'
import { readFrozenRecall,currentLargeChats,currentGroupChat,frozenRecallVersion,historyGenerationChanged } from './largeChatStore.mjs'
import { circleConversationFor, labelledPrivateConversations,releaseCircleHistoryCache } from './circleHistory.mjs'
import { historyQueryTokens, parseRecallTimeRange, numericTokens } from './historyIndex.mjs'
import { asksForOlderChat } from './contextCompression.mjs'
import { isGenericTimeAsk } from './explicitRecall.mjs'

let worker,serial=0
const inflight=new Map(),scopes=new Map()
const BATCH=128
function unavailable(error){
  worker?.terminate();worker=undefined
  for(const pending of inflight.values())pending.reject(error)
  inflight.clear()
  for(const s of scopes.values())s.synced.clear()
}
export function invalidateHistoryIndexes(){
  releaseUserHistoryIndex()
  unavailable(Error('聊天包已更新，请重试历史检索'))
  scopes.clear()
  releaseCircleHistoryCache()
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
    streaming:row.streaming,incomplete:row.incomplete,taskRunId:row.taskRunId,contextNote:row.contextNote,workerPrivate,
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
async function sync(scope,state,conversations,batch=BATCH){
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
    let chars=0
    for(let i=0;i<conv.messages.length;i++){
      if(old?.messages[i]!==conv.messages[i]){
        const row=projection(conv.messages[i])
        rows.push([i,row])
        chars+=(row?.content?.length||0)+(row?.rawContent?.length||0)+(row?.text?.length||0)+(row?.quote?.text?.length||0)
      }
      // Each worker reply is a separate main-thread task. Retain small
      // patches for hot input, batch cold reads more efficiently, and bound
      // the actual string payload for long messages.
      if(rows.length>=batch||chars>=512000){await rpc({scope,op:'patch',key,rows:rows.splice(0)});chars=0}
      else if(i>0&&i%2048===0)await yieldToMain()
    }
    if(rows.length)await rpc({scope,op:'patch',key,rows})
  }
  state.synced=next
}
function scoped(scope,conversations,command,batch=BATCH){
  const state=stateOf(scope)
  const job=state.tail.catch(()=>{}).then(async()=>{
    try{await sync(scope,state,conversations,batch);return await rpc({scope,...command})}
    catch(error){state.synced.clear();try{await rpc({scope,op:'reset'})}catch{};throw error}
  })
  state.tail=job
  return job
}
// The hot worker scope stays warm. A cold lookup opens a short-lived scope
// and releases its source rows and index after the result. Ordinary chat and
// hot hits never read the on-disk cold package.
const DAY=86400000
function archiveOwners(scope,members){
  return scope==='__circle_shared__'?(members||[]).map(m=>m.id):[scope]
}
function archiveConversations(scope,archive,members){
  const group=archive.group?circleConversationFor(archive.group.messages,archive.group.id):null
  if(scope==='__circle_shared__'){
    const privateRows=(members||[]).flatMap(m=>labelledPrivateConversations(archive.conversations[m.id]||[],m))
    return group?[...privateRows,group]:privateRows
  }
  const list=archive.conversations[scope]||[]
  return group?[...list,group]:list
}
function joinConversations(cold,hot){
  const result=[...hot]
  for(const c of cold){
    const at=result.findIndex(x=>x.id===c.id&&(x.workerOwner||'')===(c.workerOwner||''))
    if(at<0)result.push(c)
    else{
      const h=result[at],seen=new Set((h.messages||[]).map(m=>m.id))
      result[at]={...h,messages:[...(c.messages||[]).filter(m=>!seen.has(m.id)),...(h.messages||[])]}
    }
  }
  return result
}
function transientScope(){
  const scope='__frozen_history__:'+ ++serial
  return {
    async run(conversations,command){
      const privateRow=currentLargeChats(),groupRow=currentGroupChat()
      const result=await scoped(scope,conversations,command,512)
      if(privateRow!==currentLargeChats()||groupRow!==currentGroupChat())throw historyGenerationChanged()
      return result
    },
    async close(){
      const state=scopes.get(scope)
      if(!state)return
      state.synced.clear()
      try{if(worker)await rpc({scope,op:'reset'})}catch{}
      scopes.delete(scope)
    },
  }
}
async function transient(conversations,command){
  const scope=transientScope()
  try{return await scope.run(conversations,command)}finally{await scope.close()}
}
function coldIntent(text,range,now){
  return !!range&&range.from<now-7*DAY||asksForOlderChat(text)||/^\d{2,}(?:\.\d+)?$/.test(String(text).normalize('NFKC').trim())||
    /(?:来着|以前|之前|那次|上回|上个|原话|聊过|说过|约定|暗号|编号|口令).*(?:什么|多少|哪|吗|呢|？|\?)/u.test(text)
}
function coldTerms(text){
  const pure=String(text||'').normalize('NFKC').trim()
  // A pure number must not expand to a neighboring digit substring.
  return /^\d+(?:\.\d+)?$/.test(pure)?numericTokens(pure):historyQueryTokens(text)
}
async function coldRows(scope,members,text,options={},refs=[],rangeOnly=false){
  const range=parseRecallTimeRange(text,options.now??Date.now(),options.timeZone)
  const archive=await readFrozenRecall(archiveOwners(scope,members),{terms:coldTerms(text),range:range||undefined,rangeOnly:rangeOnly||isGenericTimeAsk(text),refs})
  return archiveConversations(scope,archive,members)
}
// Adapter supplies precise recent result then fallback, weak candidates and
// source checks. Explicit old dates bypass the hot-only shortcut. Weak cold
// matches remain searchable; no lowering the automatic injection threshold.
export function backgroundHistoryIndex(scope,conversations,cores,members=[]){
  const prepare=async(text,recent,options,refs,conversations,cold,runFrozen)=>{
    const args={op:'prepare',cores,text,recent,options,refs}
    const now=options.now??Date.now(),range=parseRecallTimeRange(text,now,options.timeZone)
    const direct=!!range&&range.from<now-7*DAY
    if(direct){
      const frozen=await cold(refs)
      if(frozen.length){
        const result=await runFrozen(joinConversations(frozen,conversations),args)
        if(result.keyword?.hits?.length)return result
      }
      const dateSample=await cold(refs,true)
      if(dateSample.length)return runFrozen(joinConversations(dateSample,conversations),args)
    }
    const hot=await scoped(scope,conversations,args)
    const missing=(refs||[]).filter((_,i)=>!hot.current[i])
    if(!coldIntent(text,range,now)||hot.keyword?.hits?.length&&!missing.length||range&&range.from>=now-7*DAY)return hot
    const frozen=await cold(missing)
    if(!frozen.length)return hot
    const found=await runFrozen(joinConversations(frozen,conversations),args)
    // A semantic old anchor may be relevant only when explicitly requested;
    // all results still use the current core filter.
    return found
  }
  // A regular append may commit while the worker is indexing the cold
  // query. Retry with fresh hot rows and rescore, but do not read or index
  // the same verified frozen segments again if the cold directory is still
  // identical. Cache and transient worker scope live ONLY in this call.
  return {prepare:async(text,recent,options,refs)=>{
    const deadline=Date.now()+28000,transient=transientScope(),perQuery=new Map()
    options={...options,now:options.now??Date.now()}
    let usedCold=false
    const owners=archiveOwners(scope,members)
    const cold=async(anchors,rangeOnly=false)=>{
      usedCold=true
      const key=JSON.stringify([anchors,rangeOnly]),version=frozenRecallVersion(owners)
      const stored=perQuery.get(key)
      if(stored?.version===version)return stored.rows
      const rows=await coldRows(scope,members,text,options,anchors,rangeOnly)
      if(version!==frozenRecallVersion(owners))throw historyGenerationChanged()
      perQuery.set(key,{version,rows})
      return rows
    }
    try{
      for(let attempt=0;;attempt++){
        usedCold=false
        const snapshot=currentLargeChats(),groupSnapshot=currentGroupChat()
        const rows=attempt&&snapshot?archiveConversations(scope,{conversations:snapshot.conversations,group:groupSnapshot},members):conversations
        try{
          const result=await prepare(text,recent,options,refs,rows,cold,transient.run)
          if(usedCold&&(snapshot!==currentLargeChats()||groupSnapshot!==currentGroupChat()))throw historyGenerationChanged()
          return result
        }catch(error){
          // Re-run only an actual generation race, never a checksum or
          // permission failure. Changed cold identity discards old evidence.
          if(error?.code!=='CHAT_HISTORY_GENERATION_CHANGED'||attempt>=2||Date.now()>=deadline)throw error
          await new Promise(resolve=>setTimeout(resolve,80))
        }
      }
    }finally{perQuery.clear();await transient.close()}
  }}
}
export const warmHistoryIndex=(scope,conversations,cores)=>scoped(scope,conversations,{op:'warm',cores})
export async function searchHistoryInWorker(scope,conversations,cores,query,options={},members=[]){
  if(query?.conversationId?.startsWith('circle:')&&currentGroupChat()?.id)query={...query,conversationId:currentGroupChat().id}
  const command={op:'explicit',cores,query,options}
  const text=String(query?.query||''),range=parseRecallTimeRange(text,options.now??Date.now(),options.timeZone)
  const anchors=query?.conversationId&&query?.messageId?[{sessionId:query.conversationId,refId:query.messageId}]:[]
  if(!range||range.from>=(options.now??Date.now())-7*DAY){
    const hot=await scoped(scope,conversations,command)
    if(hot.rows?.length||hot.hits?.some(h=>h.visibility==='inject')||range)return hot
  }
  const cold=await coldRows(scope,members,text,options,anchors)
  // Preserve normal explicit tool failure semantics on no match.
  return cold.length?transient(joinConversations(cold,conversations),command):scoped(scope,conversations,command)
}

// User search is explicitly global, so it scans all matching scope's cold rows
// only during a search, never during startup or normal turns. UI substring
// matching cannot safely use the history tokenizer as an exclusion rule.
let userSearchController,userSearchGeneration=0
const USER_SEARCH_SCOPE='__user_search__'
export async function searchUserHistoryInWorker(input){
  userSearchController?.abort();const controller=new AbortController();userSearchController=controller;userSearchGeneration++
  const {conversationsByAssistant,groupMessages,groupConversationId,...rest}=input
  const frozen=await readFrozenRecall(Object.keys(conversationsByAssistant||{}),{substringQuery:input.query,signal:controller.signal})
  controller.signal.throwIfAborted()
  const conversations=Object.entries(conversationsByAssistant||{}).flatMap(([owner,list])=>
    joinConversations(frozen.conversations[owner]||[],list||[]).map(conv=>({...conv,workerOwner:owner})))
  if(groupConversationId){
    const hotIds=new Set((groupMessages||[]).map(m=>m.id))
    conversations.push({id:groupConversationId,workerGroup:true,messages:[...(frozen.group?.messages||[]).filter(m=>!hotIds.has(m.id)),...(groupMessages||[])]})
  }
  // 常驻 scope 增量同步（240 搜索卡死）：旧实现每查一次把热库+冷
  // 候选整份克隆进 worker 再释放，大库下重复克隆占满主线程/内存。
  // 现在未变会话跳过、只 patch 变化行；关搜索页 release 释放。
  return scoped(USER_SEARCH_SCOPE,conversations,{op:'ui-search',input:{...rest,groupConversationId}},512)
}
export function releaseUserHistoryIndex(){
  userSearchController?.abort();userSearchController=undefined
  const state=scopes.get(USER_SEARCH_SCOPE)
  if(!state)return
  const generation=++userSearchGeneration
  state.synced.clear();scopes.delete(USER_SEARCH_SCOPE)
  // 等在途同步落定再 reset，且期间重开搜索（新一代）不被旧 reset 误清。
  void state.tail.catch(()=>{}).then(()=>{
    if(worker&&generation===userSearchGeneration&&!scopes.has(USER_SEARCH_SCOPE))
      return rpc({scope:USER_SEARCH_SCOPE,op:'reset'})
  }).catch(()=>{})
}
