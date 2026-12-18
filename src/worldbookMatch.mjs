import {isWorldGroupMuted} from './worldbookGroups.mjs'

// 世界书只使用常驻和关键词触发；旧计时字段保留在数据中，不再影响触发。
// 关键词只扫用户消息（本轮文本 + 历史里的用户消息）：助手自己提到关键词
// 不再自触发下一轮，免得同一条目被自己的话反复顶起来。
export function worldEntryMatches(entry, text, history) {
  if (!entry?.enabled || isWorldGroupMuted(entry)) return false
  if (entry.always) return true
  const depth = Math.max(1, Number(entry.scanDepth) || 4)
  const userHistory = (Array.isArray(history) ? history : []).filter(message => message?.role === 'user')
  const scanText = [String(text || ''), ...userHistory.slice(-depth).reverse().map(message => String(message?.content || ''))].join('\n')
  return String(entry.keywords || '').split(/[,，、\n]/).map(word => word.trim()).filter(Boolean).some(word => {
    if (entry.useRegex) {
      try { return new RegExp(word, entry.caseSensitive ? 'u' : 'iu').test(scanText) } catch { return false }
    }
    return entry.caseSensitive ? scanText.includes(word) : scanText.toLowerCase().includes(word.toLowerCase())
  })
}
