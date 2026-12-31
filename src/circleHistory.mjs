// 私聊与群聊记忆相通（顾惟 2026-12-15 明确）：群聊映射成合成会话喂给
// 每个成员的私聊历史索引，私聊可召回群聊；群聊侧同样可召回两位成员
// 的私聊原文（conversationsForCircle，带说话人标记）。仍保留的只有
// 标了私密等级（L3_intimate）的记录/消息——那是亲密召回规则，私聊里
// 也要用户主动邀请才放行，不因相通而在群里翻出来；销毁/删除标记照常生效。
//
// 阶段2：群聊记录已并入聊天专库（largeChatStore 群聊记录，id 与
// 成员解耦）。这里是群聊唯一读口：专库缓存优先；专库尚无记录时
// 才读 legacy 重键（迁移前兼容读，首次群聊写入即收进专库并清旧键）。
export const CIRCLE_CHAT_KEY='ai-home.companionCircle.chat.v1'
import {readHeavyLocal} from './idbStateStore.mjs'
import {currentGroupChat,isGroupConversationId,mutateGroupChat} from './largeChatStore.mjs'
import {circleRowContextText} from './circleAttachments.mjs'
import {collapseRowVersions} from './messageVersions.mjs'

export function circleGroupKey(assistants){
return JSON.stringify((Array.isArray(assistants)?assistants:[]).slice(0,2).map(a=>a?.id).filter(Boolean).sort())
}
// 群聊会话 id：专库记录 id 原样（首次迁移捕获的合成 id，换成员
// 不变）；尚无记录时按当前成员合成（与存量锚点同形）。
export function circleConversationId(assistants){
return currentGroupChat()?.id||'circle:'+circleGroupKey(assistants)
}
export {isGroupConversationId}
export function circleConversationFor(rows,groupKey){
const messages=(Array.isArray(rows)?rows:[]).flatMap(row=>{
if(!row||typeof row.id!=='string'||typeof row.text!=='string')return []
const rawContent=circleRowContextText(row).trim()
if(!rawContent)return []
return [{
id:row.id,at:row.at||'',privacyLevel:row.privacyLevel,sensitivity:row.sensitivity,category:row.category,scope:row.scope,
role:row.authorId===null?'user':'assistant',
nonFactual:row.nonFactual,pending:row.pending,streaming:row.streaming,workflowFolded:row.workflowFolded,contextNote:row.contextNote,rawContent,
// 带说话人，私聊召回时能分清是谁在群里说的，不冒充当前助手原话。
// 语音转写/文件正文随附件进索引，纯语音条不再整条消失。
content:'【群聊·'+(row.authorName||(row.authorId===null?'用户':'助手'))+'】'+rawContent,
}]
})
return messages.length?{id:groupKey.startsWith('circle:')?groupKey:'circle:'+groupKey,title:'三人群聊',messages}:null
}
// 群聊原文行（唯一读口）：专库记录优先，legacy 重键只作迁移前兼容。
// 显式传入假 storage（测试）时尊重它，只读该 storage 的 legacy 键。
export function readCircleRows(assistants,storage){
const group=currentGroupChat()
if(group&&(storage===undefined||storage===globalThis.localStorage))
return {rows:group.messages,conversationId:group.id,legacyGroupKey:group.legacyGroupKey||'',fromStore:true}
try{
const groupKey=circleGroupKey(assistants)
if(!groupKey||groupKey==='[]')return {rows:[],conversationId:'circle:'+groupKey,legacyGroupKey:groupKey,fromStore:false}
const key=CIRCLE_CHAT_KEY+'.'+groupKey
const raw=(storage===undefined||storage===globalThis.localStorage
?readHeavyLocal(key):storage?.getItem(key))||'[]'
const rows=JSON.parse(raw)
if(Array.isArray(rows))collapseRowVersions(rows)
return {rows:Array.isArray(rows)?rows:[],raw,conversationId:'circle:'+groupKey,legacyGroupKey:groupKey,fromStore:false}
}catch{return {rows:[],conversationId:circleConversationId(assistants),legacyGroupKey:circleGroupKey(assistants),fromStore:false}}
}
// 群聊原文未变时复用同一合成会话对象：避免每轮同步都重建消息，
// 历史索引也能对未变内容走相等短路。原文一变立即重建。
let circleCache={key:'',rows:null,raw:null,value:null}
export function releaseCircleHistoryCache(){circleCache={key:'',rows:null,raw:null,value:null}}
export function readCircleConversation(assistants,storage){
try{
const {rows,raw,conversationId}=readCircleRows(assistants,storage)
if(circleCache.key===conversationId&&(circleCache.rows===rows||(raw!=null&&circleCache.raw===raw)))return circleCache.value
const value=circleConversationFor(rows,conversationId)
circleCache={key:conversationId,rows,raw,value}
return value
}catch{return null}
}
// 群聊追加（查岗趣味行等旁路写入统一走这里）：串行队列内执行时
// 读最新专库记录追加（接缝 P1-2），不拿调用时的旧快照整行覆盖
// 并发保存；legacy 记录在此一并收进专库（id 原样捕获）。同 id
// 重试幂等不重复追加。专库损坏时 mutate 明示拒绝，不覆盖原文。
export async function appendCircleRow(assistants,row){
const memberIds=(Array.isArray(assistants)?assistants:[]).slice(0,2).map(a=>a?.id).filter(Boolean)
const saved=await mutateGroupChat(group=>{
if(group){
if(group.messages.some(existing=>existing.id===row.id))return null
return {...group,memberIds,messages:[...group.messages,row]}
}
const {rows,conversationId,legacyGroupKey}=readCircleRows(assistants)
return {
id:conversationId,
legacyGroupKey,
memberIds,
messages:rows.some(existing=>existing.id===row.id)?rows:[...rows,row],
}
})
return saved?.id||circleConversationId(assistants)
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
...conv,workerOwner:assistant?.id||'',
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
