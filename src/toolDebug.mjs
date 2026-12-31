import {centralSet} from './centralWriteGate.mjs'
// 开发者工具调试记录：MCP 原始/转换/实际发送定义、模型原始 tool_calls、
// 实际提交参数、MCP 原始返回、调用来源与重试原因。默认脱敏、限长、环形保留，
// 只存本机 localStorage，诊断页展开才渲染。绝不记录密钥/token/headers。
export const TOOL_DEBUG_KEY = 'ai-home.toolDebug.v1'
export const MAX_TOOL_DEBUG = 30
const SENSITIVE_RE = /api[-_]?key|authorization|cookie|access[-_]?token|refresh[-_]?token|bearer|secret|password|credential|headers/i

export function redactToolDebugValue(value, depth = 0) {
  if (depth > 6) return '[depth limit]'
  if (typeof value === 'string') {
    if (value.startsWith('data:')) return '[data omitted]'
    return value.length > 2400 ? value.slice(0, 2400) + '…[截断，共 ' + value.length + ' 字符]' : value
  }
  if (Array.isArray(value)) return value.slice(0, 40).map(v => redactToolDebugValue(v, depth + 1))
  if (value && typeof value === 'object') {
    const out = {}
    for (const [key, row] of Object.entries(value).slice(0, 60))
      out[key] = SENSITIVE_RE.test(key) ? '[REDACTED]' : redactToolDebugValue(row, depth + 1)
    return out
  }
  return value
}

export function loadToolDebug(storage) {
  try {
    const rows = JSON.parse(storage?.getItem(TOOL_DEBUG_KEY) || '[]')
    return Array.isArray(rows) ? rows.slice(0, MAX_TOOL_DEBUG) : []
  } catch { return [] }
}

export function appendToolDebug(storage, entry) {
  try {
    const rows = loadToolDebug(storage)
    rows.unshift(redactToolDebugValue({
      id: 'td-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 7),
      at: new Date().toISOString(),
      ...entry,
    }))
    centralSet(storage,TOOL_DEBUG_KEY, JSON.stringify(rows.slice(0, MAX_TOOL_DEBUG)),{bypass:'diagnostic'})
  } catch { /* 调试记录失败不影响聊天 */ }
}
