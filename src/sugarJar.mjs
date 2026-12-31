import {centralSet,centralWriteError} from './centralWriteGate.mjs'
// 糖罐：一套存储两种归属，不另起收藏夹。
// - 助手自己的代码/HTML 卡（ownerKind:'assistant'，按 assistantId 分罐，
//   工具 sugar_jar 只碰自己的）；
// - 顾惟的收藏（ownerKind:'user'，单独一罐 USER_SUGAR_OWNER）：文字句
//   （整段/部分）与代码/交互卡都能收，带原聊天锚点可跳回。
// 与糖果柜（助手情感糖）完全分开：糖果柜不进这里，这里也不预填。
// Local text-only cards; no password, execution, network, or sharing.
const key=owner=>'ai-home.sugarJar.v1.'+encodeURIComponent(owner)
export const SUGAR_JAR_UPDATED='qijian:sugar-jar-updated'
export const USER_SUGAR_OWNER='__user__'
const MAX_CARDS=500
const MAX_ASSISTANT_CARDS=36
const checkWrite=storage=>{const e=centralWriteError(storage,'糖罐写入');if(e)throw e}
const changed=owner=>{if(typeof window!=='undefined')window.dispatchEvent(new CustomEvent(SUGAR_JAR_UPDATED,{detail:owner}))}
function ownerKey(owner){
  if(typeof owner!=='string'||!owner.trim()||owner.length>128)throw Error('找不到这只糖罐')
  return key(owner)
}
const KINDS=['html','code','text']
function tidyAnchor(raw){
  if(!raw||typeof raw!=='object')return undefined
  const conversationId=typeof raw.conversationId==='string'?raw.conversationId.slice(0,400):''
  const messageId=typeof raw.messageId==='string'?raw.messageId.slice(0,200):''
  if(!conversationId||!messageId)return undefined
  return {conversationId,messageId,
    ...(raw.source==='group'?{source:'group'}:{}),
    ...(typeof raw.assistantId==='string'&&raw.assistantId?{assistantId:raw.assistantId.slice(0,200)}:{})}
}
function tidy(raw){
  const source=typeof raw?.source==='string'?raw.source:''
  if(!source.trim())throw Error(raw?.kind==='text'?'先放进一句话':'先放进一段源码')
  if(source.length>40_000)throw Error('每张卡最多 40000 个字符')
  const kind=KINDS.includes(raw?.kind)?raw.kind:'code'
  const title=String(raw?.title||'').trim().slice(0,64)||
    (kind==='html'?'HTML 动画':kind==='text'?source.trim().replace(/\s+/g,' ').slice(0,24):'代码片段')
  const anchor=tidyAnchor(raw?.anchor)
  return {title,source,kind,
    ownerKind:raw?.ownerKind==='user'?'user':'assistant',
    ...(typeof raw?.language==='string'&&raw.language?{language:raw.language.slice(0,32)}:{}),
    ...(typeof raw?.authorName==='string'&&raw.authorName?{authorName:raw.authorName.slice(0,80)}:{}),
    // 作者标记（P1-7）：authorId 谁把这张卡写进罐里（助手 id 或
    // 'user'），lastEditedBy 谁最后改的。存量无标记不补冒充。
    ...(typeof raw?.authorId==='string'&&raw.authorId?{authorId:raw.authorId.slice(0,80)}:{}),
    ...(typeof raw?.lastEditedBy==='string'&&raw.lastEditedBy?{lastEditedBy:raw.lastEditedBy.slice(0,80)}:{}),
    ...(raw?.partial?{partial:true}:{}),
    // L3 来源收藏：只进顾惟自己的罐，普通搜索不命中（chatSearch）。
    ...(raw?.private?{private:true}:{}),
    ...(anchor?{anchor}:{})}
}
export function readSugarJar(storage,owner){
  const path=ownerKey(owner)
  let rows
  try{const raw=storage.getItem(path);rows=raw==null?[]:JSON.parse(raw)}catch{throw Error('糖罐存档无法读取，原数据已保留')}
  if(!Array.isArray(rows)||rows.length>MAX_CARDS)throw Error('糖罐存档格式无效，原数据已保留')
  const ids=new Set()
  return rows.map(row=>{
    if(typeof row?.id!=='string'||!row.id||ids.has(row.id)||!Number.isFinite(row.savedAt)||!KINDS.includes(row.kind))throw Error('糖罐卡片格式无效，原数据已保留')
    ids.add(row.id)
    try{return {...tidy(row),id:row.id,savedAt:row.savedAt}}catch{throw Error('糖罐卡片内容无效，原数据已保留')}
  })
}
export function saveSugarCard(storage,owner,raw){
  checkWrite(storage)
  // 归属闸：顾惟收藏罐只收 user 归属，助手罐不收 user 归属，
  // 两区不串（助手 id 被改成保留名也读不到顾惟收藏）。
  if((owner===USER_SUGAR_OWNER)!==(raw?.ownerKind==='user'))
    throw Error('这张卡的归属与糖罐不一致')
  const path=ownerKey(owner), cards=readSugarJar(storage,owner), card=tidy(raw)
  const id=typeof raw.id==='string'?raw.id:''
  const previous=id?cards.find(row=>row.id===id):undefined
  if(id&&!previous)throw Error('这张卡不在当前助手的糖罐')
  if(!id){
    const duplicate=cards.find(row=>row.source===card.source&&row.kind===card.kind&&
      (row.anchor?.messageId||'')===(card.anchor?.messageId||'')&&
      (row.anchor?.conversationId||'')===(card.anchor?.conversationId||''))
    if(duplicate)return duplicate
    const cap=card.ownerKind==='user'?MAX_CARDS:MAX_ASSISTANT_CARDS
    if(cards.length>=cap)throw Error('糖罐最多 '+cap+' 张，请先腾一个位置')
  }
  // actorId 是这次动手的人（界面='user'，工具=助手 id），不落盘；
  // 作者只在新建时定，编辑只更新 lastEditedBy，不改作者冒充。
  const actorId=typeof raw.actorId==='string'&&raw.actorId?raw.actorId.slice(0,80):''
  const authorId=previous?(previous.authorId||card.authorId||'')
    :(card.authorId||actorId||(card.ownerKind==='user'?'user':owner))
  const saved={...card,
    ...(authorId?{authorId}:{}),
    ...((actorId||previous?.lastEditedBy||card.lastEditedBy)?{lastEditedBy:actorId||previous?.lastEditedBy||card.lastEditedBy}:{}),
    id:previous?.id||(globalThis.crypto?.randomUUID?.()??String(Date.now())+'-'+Math.random().toString(36).slice(2)),savedAt:Date.now()}
  centralSet(storage,path,JSON.stringify([saved,...cards.filter(row=>row.id!==saved.id)]))
  changed(owner)
  return saved
}
export function removeSugarCard(storage,owner,id){
  checkWrite(storage)
  const path=ownerKey(owner), cards=readSugarJar(storage,owner)
  if(!cards.some(row=>row.id===id))return false
  centralSet(storage,path,JSON.stringify(cards.filter(row=>row.id!==id)))
  changed(owner)
  return true
}

// 顾惟收藏：同一套糖罐存储、user 归属一罐。文字/代码/HTML 都收，
// 带锚点可跳回原聊天；助手工具永远读不到这一罐（owner 不同）。
export function readUserFavorites(storage){return readSugarJar(storage,USER_SUGAR_OWNER)}
export function saveUserFavorite(storage,raw){
  return saveSugarCard(storage,USER_SUGAR_OWNER,{...raw,ownerKind:'user',actorId:'user'})
}
export function removeUserFavorite(storage,id){return removeSugarCard(storage,USER_SUGAR_OWNER,id)}

// 代码收藏与聊天糖纸是不同的工具，只有当前助手身份可访问自己的代码。
export function sugarJarToolSchema(){return {type:'function',function:{name:'sugar_jar',description:'糖罐（代码收藏，不是糖果柜聊天糖纸）。保存、查看自己写的代码/HTML 源码，只存文本、不执行。operation=save 需 source 与 kind；list 只返回标题和编号，get 按 id 取源码分段。卡片带 authorId/lastEditedBy 作者标记：你用工具存的标你，用户在界面新建/编辑的标 user，存量无标记不冒充。糖罐没有分享给另一位的入口。无需口令。',parameters:{type:'object',properties:{operation:{type:'string',enum:['save','list','get']},id:{type:'string'},title:{type:'string'},source:{type:'string',maxLength:40000},kind:{type:'string',enum:['code','html']},offset:{type:'integer',minimum:0}},required:['operation'],additionalProperties:false}}}}
export function runSugarJarTool(storage,owner,args){
  if(owner===USER_SUGAR_OWNER)throw Error('这张卡不在自己的糖罐')
  if(args?.operation==='save'){
    if(!['code','html'].includes(args.kind))throw Error('请选择代码或 HTML 类型')
    const card=saveSugarCard(storage,owner,{...args,ownerKind:'assistant',anchor:undefined,
      authorId:undefined,lastEditedBy:undefined,actorId:owner})
    return {ok:true,id:card.id,title:card.title,kind:card.kind,message:'代码已存进自己的糖罐'}
  }
  const cards=readSugarJar(storage,owner)
  if(args?.operation==='list')return {ok:true,cards:cards.map(({id,title,kind,savedAt,authorId,lastEditedBy})=>
    ({id,title,kind,savedAt,...(authorId?{authorId}:{}),...(lastEditedBy?{lastEditedBy}:{})}))}
  if(args?.operation==='get'){
    const card=cards.find(row=>row.id===args.id)
    if(!card)throw Error('这张卡不在自己的糖罐')
    const offset=Number.isSafeInteger(args.offset)&&args.offset>=0?Math.min(args.offset,card.source.length):0
    // 返回结果由聊天工具统一预算裁剪；提前按 JSON 长度分段，不误报完整源码。
    let end=Math.min(card.source.length,offset+2000)
    while(end>offset&&JSON.stringify(card.source.slice(offset,end)).length>4000)end--
    return {ok:true,id:card.id,title:card.title,kind:card.kind,
      ...(card.authorId?{authorId:card.authorId}:{}),...(card.lastEditedBy?{lastEditedBy:card.lastEditedBy}:{}),
      offset,source:card.source.slice(offset,end),nextOffset:end<card.source.length?end:null,total:card.source.length}
  }
  throw Error('糖罐操作无效')
}
