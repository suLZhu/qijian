// Local text-only cards. A caller must supply the owning assistant; no password,
// execution, network, sharing, or implicit access to another assistant's cards.
const key=owner=>'ai-home.sugarJar.v1.'+encodeURIComponent(owner)
const MAX_CARDS=36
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
  try{rows=JSON.parse(storage.getItem(path)||'[]')}catch{return []}
  if(!Array.isArray(rows))return []
  return rows.slice(0,MAX_CARDS).flatMap(row=>{
    if(typeof row?.id!=='string'||!row.id||!Number.isFinite(row.savedAt))return []
    try{return [{...tidy(row),id:row.id,savedAt:row.savedAt}]}catch{return []}
  })
}
export function saveSugarCard(storage,owner,raw){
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
  return saved
}
export function removeSugarCard(storage,owner,id){
  const path=ownerKey(owner), cards=readSugarJar(storage,owner)
  if(!cards.some(row=>row.id===id))return false
  storage.setItem(path,JSON.stringify(cards.filter(row=>row.id!==id)))
  return true
}
