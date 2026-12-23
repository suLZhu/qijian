import {assertNoLeftoverRestoreJournal,assertNoRestoreWriteGate,isRestoreCommittedAwaitingReload,restoreCommittedError} from './restoreWriteGate.mjs'
// Local text-only cards. A caller must supply the owning assistant; no password,
// execution, network, sharing, or implicit access to another assistant's cards.
const key=owner=>'ai-home.sugarJar.v1.'+encodeURIComponent(owner)
export const SUGAR_JAR_UPDATED='qijian:sugar-jar-updated'
const MAX_CARDS=36
const checkWrite=storage=>{assertNoRestoreWriteGate('糖罐写入');assertNoLeftoverRestoreJournal(storage,'糖罐写入');if(isRestoreCommittedAwaitingReload())throw restoreCommittedError('糖罐写入')}
const changed=owner=>{if(typeof window!=='undefined')window.dispatchEvent(new CustomEvent(SUGAR_JAR_UPDATED,{detail:owner}))}
function ownerKey(owner){
  if(typeof owner!=='string'||!owner.trim()||owner.length>128)throw Error('找不到这只糖罐')
  return key(owner)
}
function tidy(raw){
  const source=typeof raw?.source==='string'?raw.source:''
  if(!source.trim())throw Error('先放进一段源码')
  if(source.length>40_000)throw Error('每张卡最多 40000 个字符')
  const title=String(raw?.title||'').trim().slice(0,64)||(raw?.kind==='html'?'HTML 动画':'代码片段')
  return {title,source,kind:raw?.kind==='html'?'html':'code'}
}
export function readSugarJar(storage,owner){
  const path=ownerKey(owner)
  let rows
  try{const raw=storage.getItem(path);rows=raw==null?[]:JSON.parse(raw)}catch{throw Error('糖罐存档无法读取，原数据已保留')}
  if(!Array.isArray(rows)||rows.length>MAX_CARDS)throw Error('糖罐存档格式无效，原数据已保留')
  const ids=new Set()
  return rows.map(row=>{
    if(typeof row?.id!=='string'||!row.id||ids.has(row.id)||!Number.isFinite(row.savedAt)||!['html','code'].includes(row.kind))throw Error('糖罐卡片格式无效，原数据已保留')
    ids.add(row.id)
    try{return {...tidy(row),id:row.id,savedAt:row.savedAt}}catch{throw Error('糖罐卡片内容无效，原数据已保留')}
  })
}
export function saveSugarCard(storage,owner,raw){
  checkWrite(storage)
  const path=ownerKey(owner), cards=readSugarJar(storage,owner), card=tidy(raw)
  const id=typeof raw.id==='string'?raw.id:''
  const previous=id?cards.find(row=>row.id===id):undefined
  if(id&&!previous)throw Error('这张卡不在当前助手的糖罐')
  if(!id){
    const duplicate=cards.find(row=>row.source===card.source&&row.kind===card.kind)
    if(duplicate)return duplicate
    if(cards.length>=MAX_CARDS)throw Error('糖罐最多 36 张，请先腾一个位置')
  }
  const saved={...card,id:previous?.id||(globalThis.crypto?.randomUUID?.()??String(Date.now())+'-'+Math.random().toString(36).slice(2)),savedAt:Date.now()}
  storage.setItem(path,JSON.stringify([saved,...cards.filter(row=>row.id!==saved.id)]))
  changed(owner)
  return saved
}
export function removeSugarCard(storage,owner,id){
  checkWrite(storage)
  const path=ownerKey(owner), cards=readSugarJar(storage,owner)
  if(!cards.some(row=>row.id===id))return false
  storage.setItem(path,JSON.stringify(cards.filter(row=>row.id!==id)))
  changed(owner)
  return true
}

// 代码收藏与聊天糖纸是不同的工具，只有当前助手身份可访问自己的代码。
export function sugarJarToolSchema(){return {type:'function',function:{name:'sugar_jar',description:'糖罐（代码收藏，不是糖果柜聊天糖纸）。保存、查看自己写的代码/HTML 源码，只存文本、不执行。operation=save 需 source 与 kind；list 只返回标题和编号，get 按 id 取源码分段。无需口令。',parameters:{type:'object',properties:{operation:{type:'string',enum:['save','list','get']},id:{type:'string'},title:{type:'string'},source:{type:'string',maxLength:40000},kind:{type:'string',enum:['code','html']},offset:{type:'integer',minimum:0}},required:['operation'],additionalProperties:false}}}}
export function runSugarJarTool(storage,owner,args){
  if(args?.operation==='save'){
    if(!['code','html'].includes(args.kind))throw Error('请选择代码或 HTML 类型')
    const card=saveSugarCard(storage,owner,args)
    return {ok:true,id:card.id,title:card.title,kind:card.kind,message:'代码已存进自己的糖罐'}
  }
  const cards=readSugarJar(storage,owner)
  if(args?.operation==='list')return {ok:true,cards:cards.map(({id,title,kind,savedAt})=>({id,title,kind,savedAt}))}
  if(args?.operation==='get'){
    const card=cards.find(row=>row.id===args.id)
    if(!card)throw Error('这张卡不在自己的糖罐')
    const offset=Number.isSafeInteger(args.offset)&&args.offset>=0?Math.min(args.offset,card.source.length):0
    // 返回结果由聊天工具统一预算裁剪；提前按 JSON 长度分段，不误报完整源码。
    let end=Math.min(card.source.length,offset+2000)
    while(end>offset&&JSON.stringify(card.source.slice(offset,end)).length>4000)end--
    return {ok:true,id:card.id,title:card.title,kind:card.kind,offset,source:card.source.slice(offset,end),nextOffset:end<card.source.length?end:null,total:card.source.length}
  }
  throw Error('糖罐操作无效')
}
