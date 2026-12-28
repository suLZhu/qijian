// One worker engine per app, scopes isolated. Only message projections cross the bridge;
// the same core-history privacy filter and scoring rules are used for all consumers.
import { createHistoryIndex, historyPreflight, searchMemoryChat, parseRecallTimeRange } from './historyIndex.mjs'
import { createCoreHistoryFilter, coreHistoryEpoch } from './memoryCore.mjs'
import { searchChatHistory } from './chatSearch.mjs'

const scopes=new Map()
function scopeOf(scope){
  if(!scopes.has(scope))scopes.set(scope,{conversations:new Map(),index:createHistoryIndex()})
  return scopes.get(scope)
}
export function historyWorkerCommand({scope,op,...args}){
  const state=scopeOf(scope)
  if(op==='reset'){scopes.delete(scope);return true}
  if(op==='begin'){
    const keep=new Set(args.keys)
    for(const key of state.conversations.keys())if(!keep.has(key))state.conversations.delete(key)
    return true
  }
  if(op==='meta'){
    const prior=state.conversations.get(args.key)
    const messages=prior?.messages||[]
    // Replace array identity on edits: the existing index uses that identity
    // to avoid rescanning unchanged conversations.
    const next=messages.slice(0,args.length)
    next.length=args.length
    state.conversations.set(args.key,{...args.meta,messages:next})
    return true
  }
  if(op==='patch'){
    const rows=state.conversations.get(args.key)?.messages
    if(!rows)throw Error('历史索引会话未初始化')
    for(const [i,message] of args.rows)rows[i]=message
    return true
  }
  const conversations=[...state.conversations.values()]
  if(op==='ui-search'){
    const conversationsByAssistant={}
    let groupMessages=[]
    for(const conv of conversations){
      if(conv.workerGroup){groupMessages=conv.messages;continue}
      ;(conversationsByAssistant[conv.workerOwner]??=[]).push(conv)
    }
    return searchChatHistory({...args.input,conversationsByAssistant,groupMessages})
  }
  if(op==='explicit')return searchMemoryChat(state.index,conversations,args.cores,args.query,args.options)
  if(op!=='prepare'&&op!=='warm')throw Error('未知历史索引操作')
  const filters=args.cores.map(core=>createCoreHistoryFilter(core,{excludeL3Anchors:true}))
  const allow=(conv,msg)=>!conv.workerPrivate&&!msg.workerPrivate&&filters.every(filter=>filter({...msg,content:msg.rawContent??msg.content}))
  state.index.sync(conversations,{allow,allowEpoch:args.cores.map(coreHistoryEpoch).join('|')})
  if(op==='warm')return {size:state.index.size}
  const {text,recent,options,refs}=args
  const range=parseRecallTimeRange(text,options.now,options.timeZone)
  return {
    keyword:historyPreflight(state.index,text,recent,{...options,budget:100000}),
    weak:state.index.search(text,{limit:10,excludeIds:options.excludeIds,...(range?{from:range.from,to:range.to}:{})}),
    current:refs.map(row=>state.index.get(row.sessionId,row.refId,text))
  }
}
if(typeof WorkerGlobalScope!=='undefined'&&globalThis instanceof WorkerGlobalScope){
  globalThis.onmessage=event=>{
    const {id,command}=event.data
    try{globalThis.postMessage({id,result:historyWorkerCommand(command)})}
    catch(error){globalThis.postMessage({id,error:String(error?.message||error)})}
  }
}
