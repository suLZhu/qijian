// 四款小游戏共享 localStorage 配额口径（P2-1/P2-2）。
// 单游戏上限之外再设四游戏总预算，避免三款同时接近各自上限时顶爆
// 聊天保存；写入时只淘汰本游戏最旧的已结束记录（保留最近），
// 不动其他游戏与进行中的局，淘汰与裁剪都在游戏页明示。
// 键名与各游戏模块导出的 *_KEY 必须一致（测试断言）。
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
export function otherGameBytes(storage,ownKey){
  let total=0
  for(const key of GAME_STORAGE_KEYS){
    if(key===ownKey)continue
    try{total+=(storage.getItem(key)||'').length}catch{}
  }
  return total
}
// 本游戏本次写入可用的字节预算：单游戏上限与总预算剩余取小。
export function gameWriteBudget(storage,ownKey,ownCap){
  return Math.min(ownCap,TOTAL_GAME_BYTES-otherGameBytes(storage,ownKey))
}
export const jsonSize=value=>JSON.stringify(value).length
// sizesOldestFirst 为可淘汰项（最旧在前）的 JSON 长度；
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
