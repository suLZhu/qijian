import {isWorldGroupMuted} from './worldbookGroups.mjs'

// 世界书只使用常驻和关键词触发；sticky/cooldown/delay 旧计时字段
// 已删（存量数据里有也不再读、不再写回）。scanDepth 无编辑入口、
// 新条目不再生成，但存量值仍按原深度扫用户历史（兼容不改行为）。
// 关键词只扫用户消息（本轮文本 + 历史里的用户消息）：助手自己提到关键词
// 不再自触发下一轮，免得同一条目被自己的话反复顶起来。
export function worldEntryMatches(entry, text, history) {
  if (!entry?.enabled || isWorldGroupMuted(entry)) return false
  if (entry.always) return true
  const depth = Math.max(1, Number(entry.scanDepth) || 4)
  const rows=Array.isArray(history)?history:[],recent=[]
  for(let i=rows.length-1;i>=0&&recent.length<Math.trunc(depth);i--){
    if(rows[i]?.role==='user')recent.push(String(rows[i]?.content||''))
  }
  const scanText=[String(text||''),...recent].join('\n')
  return String(entry.keywords || '').split(/[,，、\n]/).map(word => word.trim()).filter(Boolean).some(word => {
    if (entry.useRegex) {
      try { return new RegExp(word, entry.caseSensitive ? 'u' : 'iu').test(scanText) } catch { return false }
    }
    return entry.caseSensitive ? scanText.includes(word) : scanText.toLowerCase().includes(word.toLowerCase())
  })
}
