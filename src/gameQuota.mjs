// 四款小游戏共享 localStorage 配额口径（P2-1/P2-2，P1-2/P2-4 修订）。
// 单游戏上限之外再设四游戏总预算，避免三款同时接近各自上限时顶爆
// 聊天保存；写入时只淘汰本游戏最旧的已结束记录（保留最近），
// 不动其他游戏与进行中的局，淘汰与裁剪都在游戏页明示。
// 键名与各游戏模块导出的 *_KEY 必须一致（测试断言）。
//
// 计量一律 UTF-8 字节（中文 1 字 3 字节），不再拿 UTF-16 字符数
// 冒充字节——否则 3M 字符中文实际约 9MB，先撞 WebView 配额。
// 淘汰/裁剪顺序一律插入序：各游戏写入都把新记录放在数组头，
// 数组尾即最旧，不看时间戳，时钟回拨不会把刚写的当最旧淘汰。
export const GAME_STORAGE_KEYS=[
  'ai-home.fishpond.v1',
  'ai-home.fishpond.pending.v1',
  'ai-home.gameTravel.v1',
  'ai-home.gameQuestions.v1',
  'ai-home.gameSnacks.v1',
]
export const TOTAL_GAME_BYTES=3*1024*1024
// 存量超上限读侧裁剪的接受上限：超过现行上限 10 倍仍判损坏，
// 防把整份异常数据当“只是超限”吞掉（10000 条回忆/100000 条鱼册仍拒）。
export const OVER_LIMIT_ACCEPT_FACTOR=10
// 删除/清空/取消/结束类写豁免总预算（P1-2）：其他游戏合计超
// 3MB 时预算为负，连空状态都写不进、四游戏互为“其他游戏”
// 无一能先整理。豁免条件只看本次写本身：不比写前大，或是
// 终局转换（取消/结束/结算把进行中挪进记录，元数据略增）
// 且增量在容差内；空状态另有下限预算，任何时候可写。
const SHRINK_WRITE_SLACK_BYTES=512
const EMPTY_STATE_FLOOR_BYTES=1024
const encoder=typeof TextEncoder!=='undefined'?new TextEncoder():null
export function utf8ByteLength(text){
  const s=String(text??'')
  if(encoder)return encoder.encode(s).length
  // 无 TextEncoder 的保守等效计量：逐码元计 UTF-8 字节，代理对 4。
  let bytes=0
  for(let i=0;i<s.length;i++){
    const c=s.charCodeAt(i)
    if(c<0x80)bytes+=1
    else if(c<0x800)bytes+=2
    else if(c>=0xd800&&c<=0xdbff&&i+1<s.length&&s.charCodeAt(i+1)>=0xdc00&&s.charCodeAt(i+1)<=0xdfff){bytes+=4;i++}
    else bytes+=3
  }
  return bytes
}
export const jsonSize=value=>utf8ByteLength(JSON.stringify(value))
function storedBytes(storage,key){
  try{return utf8ByteLength(storage.getItem(key)||'')}catch{return 0}
}
export function otherGameBytes(storage,ownKey){
  let total=0
  for(const key of GAME_STORAGE_KEYS){
    if(key===ownKey)continue
    total+=storedBytes(storage,key)
  }
  return total
}
// 本游戏本次写入可用的字节预算：单游戏上限与总预算剩余取小，
// 但不低于空状态下限；不增大（或终局转换容差内）的写返回
// Infinity——整理出口永远可用，且不触发淘汰（删一条不许
// 顺带把其余旧记录全淘汰掉）。shrink 由调用方按操作语义传：
// 删除/清空/取消/结束/结算为 true，开局/追加/导入为 false。
export function gameWriteBudget(storage,ownKey,ownCap,rawBytes=0,shrink=false){
  if(rawBytes>0){
    const current=storedBytes(storage,ownKey)
    if(rawBytes<=current||(shrink&&rawBytes<=current+SHRINK_WRITE_SLACK_BYTES))return Infinity
  }
  return Math.min(ownCap,Math.max(TOTAL_GAME_BYTES-otherGameBytes(storage,ownKey),EMPTY_STATE_FLOOR_BYTES))
}
// sizesOldestFirst 为可淘汰项（最旧在前）的 JSON 字节数；
// 返回为降到 budget 内需淘汰的项数（逗号分隔近似，调用方复核实际长度）。
export function dropCountToFit(size,budget,sizesOldestFirst){
  let drop=0
  while(size>budget&&drop<sizesOldestFirst.length){size-=sizesOldestFirst[drop]+1;drop++}
  return drop
}
export const trimNotice=(game,parts)=>parts.length
  ?game+'存量超过上限，已按保留最近整理：'+parts.join('、')+'（下次保存时落盘）'
  :''
export const evictNotice=(game,parts)=>parts.length
  ?game+'存档空间不足，已自动整理最旧记录（保留最近）：'+parts.join('、')
  :''
// 裁剪/淘汰明示的生命周期（P2-4）：notice 是模块级状态，旧实现
// 下一次无淘汰 write 就清掉（用户还没看见），恢复换数据后又
// 可能残留过期文案。跟踪器把 notice 绑在“本模块已知存档”上：
// 自己的写不清除（无淘汰 write 后仍可见，直到被新 notice 换掉）；
// 读到与已知不同的原文（恢复/其他窗口改写）即判定外部换数据，
// 旧 notice 作废，不残留过期明示。
export function createStorageNotice(){
  let notice='',knownRaw=undefined
  return {
    get:()=>notice,
    // 读侧调用：外部换数据清旧 notice；本次读出裁剪则换新 notice。
    observe(raw,trimText=''){
      if(knownRaw!==undefined&&raw!==knownRaw)notice=''
      knownRaw=raw
      if(trimText)notice=trimText
      return notice
    },
    // 写侧调用（落盘成功后）：记下新原文；有淘汰换新 notice，
    // 无淘汰保留旧 notice，不许被下一次普通写冲掉。
    written(raw,evictText=''){
      knownRaw=raw
      if(evictText)notice=evictText
      return notice
    },
  }
}
