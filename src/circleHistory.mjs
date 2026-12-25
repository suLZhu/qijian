// 私聊与群聊记忆相通（顾惟 2026-12-15 明确）：群聊映射成合成会话喂给
// 每个成员的私聊历史索引，私聊可召回群聊；群聊侧同样可召回两位成员
// 的私聊原文（conversationsForCircle，带说话人标记）。仍保留的只有
// 标了私密等级（L3_intimate）的记录/消息——那是亲密召回规则，私聊里
// 也要用户主动邀请才放行，不因相通而在群里翻出来；销毁/删除标记照常生效。
export const CIRCLE_CHAT_KEY='ai-home.companionCircle.chat.v1'
import {readHeavyLocal} from './idbStateStore.mjs'
import {circleRowContextText} from './circleAttachments.mjs'

export function circleGroupKey(assistants){
return JSON.stringify((Array.isArray(assistants)?assistants:[]).slice(0,2).map(a=>a?.id).filter(Boolean).sort())
}
export function circleConversationFor(rows,groupKey){
const messages=(Array.isArray(rows)?rows:[])
.filter(row=>row&&typeof row.id==='string'&&typeof row.text==='string'&&circleRowContextText(row).trim())
.map(row=>({
id:row.id,at:row.at||'',privacyLevel:row.privacyLevel,sensitivity:row.sensitivity,category:row.category,scope:row.scope,
role:row.authorId===null?'user':'assistant',
// 带说话人，私聊召回时能分清是谁在群里说的，不冒充当前助手原话。
// 语音转写/文件正文随附件进索引，纯语音条不再整条消失。
content:'【群聊·'+(row.authorName||(row.authorId===null?'用户':'助手'))+'】'+circleRowContextText(row).trim(),
}))
return messages.length?{id:'circle:'+groupKey,title:'三人群聊',messages}:null
}
// 群聊原文未变时复用同一合成会话对象：避免每轮同步都整包 parse+重建消息，
// 历史索引也能对未变内容走相等短路。原文一变（增删改）立即重建。
let circleCache={key:'',raw:null,value:null}
export function readCircleConversation(assistants,storage){
try{
const groupKey=circleGroupKey(assistants)
if(!groupKey||groupKey==='[]')return null
const key=CIRCLE_CHAT_KEY+'.'+groupKey
// 群聊键是重镜像键：超 256KB spill 到 IndexedDB 后 localStorage 副本被删，
// 整理/索引/向量/反复提及必须走镜像层读（预热后同步缓存），直读
// localStorage 会恒读 []、相通静默失效。显式传入假 storage（测试）时尊重它；
// 传的正是全局 localStorage 时同样走镜像层。
const raw=(storage===undefined||storage===globalThis.localStorage
?readHeavyLocal(key):storage?.getItem(key))||'[]'
if(circleCache.key===key&&circleCache.raw===raw)return circleCache.value
const value=circleConversationFor(JSON.parse(raw),groupKey)
circleCache={key,raw,value}
return value
}catch{return null}
}
// 私聊会话 + 群聊合成会话；调用方仍按隐私规则过滤（私密会话/消息不进索引）。
export function conversationsWithCircle(conversations,assistants,storage){
const circle=readCircleConversation(assistants,storage)
return circle?[...(Array.isArray(conversations)?conversations:[]),circle]:(Array.isArray(conversations)?conversations:[])
}

// 群聊侧共享池：两位成员的私聊（带标记副本）+ 群聊合成会话。
// 副本保留原会话 id 与消息字段，销毁标记校验仍对得上；content 前缀
// 标明出处与说话人，rawContent 留原文供 memoryHistoryAllowed 精确匹配。
// 按会话对象引用缓存标记副本：会话未变（引用不变）时不重拼全库前缀字符串。
const labelledCache=new WeakMap()
export function labelledPrivateConversations(conversations,assistant){
const name=assistant?.name||'助手'
return (Array.isArray(conversations)?conversations:[]).filter(conv=>conv&&typeof conv.id==='string'&&Array.isArray(conv.messages)).map(conv=>{
const cached=labelledCache.get(conv)
if(cached&&cached.name===name&&cached.messages===conv.messages)return cached.value
const value={
...conv,
title:'私聊·'+name+'·'+String(conv.title||'未命名会话'),
messages:conv.messages.map(msg=>{
const raw=typeof msg?.content==='string'?msg.content:''
if(!raw.trim()||!['user','assistant'].includes(msg?.role))return msg
return {...msg,rawContent:raw,content:'【私聊·'+(msg.role==='user'?'用户对'+name:name)+'】'+raw}
}),
}
labelledCache.set(conv,{name,messages:conv.messages,value})
return value
})
}
export function conversationsForCircle(conversationsByAssistant,assistants,storage){
const members=(Array.isArray(assistants)?assistants:[]).slice(0,2)
const pool=members.flatMap(member=>labelledPrivateConversations(conversationsByAssistant?.[member.id]||[],member))
const circle=readCircleConversation(members,storage)
return circle?[...pool,circle]:pool
}
