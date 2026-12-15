// 群聊进记忆：把三人群聊映射成一个合成会话，喂给每个成员的私聊历史索引。
// 群聊是共同经历，私聊可召回；反过来私聊原文永不进群聊（群聊侧只读
// 长期记忆摘要且经 memoryPrivacy 过滤，见 circleMemory.mjs）。
import {CIRCLE_CHAT_KEY} from './circleMemory.mjs'

export function circleGroupKey(assistants){
return JSON.stringify((Array.isArray(assistants)?assistants:[]).slice(0,2).map(a=>a?.id).filter(Boolean).sort())
}
export function circleConversationFor(rows,groupKey){
const messages=(Array.isArray(rows)?rows:[])
.filter(row=>row&&typeof row.id==='string'&&typeof row.text==='string'&&row.text.trim())
.map(row=>({
id:row.id,at:row.at||'',privacyLevel:row.privacyLevel,sensitivity:row.sensitivity,category:row.category,scope:row.scope,
role:row.authorId===null?'user':'assistant',
// 带说话人，私聊召回时能分清是谁在群里说的，不冒充当前助手原话。
content:'【群聊·'+(row.authorName||(row.authorId===null?'用户':'助手'))+'】'+row.text.trim(),
}))
return messages.length?{id:'circle:'+groupKey,title:'三人群聊',messages}:null
}
export function readCircleConversation(assistants,storage=globalThis.localStorage){
try{
const groupKey=circleGroupKey(assistants)
if(!groupKey||groupKey==='[]')return null
const rows=JSON.parse(storage?.getItem(CIRCLE_CHAT_KEY+'.'+groupKey)||'[]')
return circleConversationFor(rows,groupKey)
}catch{return null}
}
// 私聊会话 + 群聊合成会话；调用方仍按隐私规则过滤（私密会话/消息不进索引）。
export function conversationsWithCircle(conversations,assistants,storage){
const circle=readCircleConversation(assistants,storage)
return circle?[...(Array.isArray(conversations)?conversations:[]),circle]:(Array.isArray(conversations)?conversations:[])
}
