// context_diagnose 纯逻辑：只报告可公开的上下文结构，不暴露系统指令原文、
// 内部推理或密钥。世界书只给标题/版本/哈希与长度，不给正文。
import { worldEntryHash, worldEntryVersion, isArchivedEntry, isBoundTo, WORLDBOOK_TOOL_NAMES } from './worldbookTools.mjs'
import { isWorldGroupMuted } from './worldbookGroups.mjs'

const approxTokens = text => Math.ceil(String(text || '').length / 1.6)
const TOOL_REF_RE = /\b[a-z][a-z0-9]*(?:_[a-z0-9]+){1,}\b/g
const TOOLISH_RE = /^(?:worldbook|skill_|life_|followup|web_|search_|read_|conversation_|qijian_|chat_send|memory_|theme_|workspace_|phone_|open_web|set_alarm|user_choose|autonomous_)/

export function buildContextDiagnose({
  person, entries = [], matchedIds = [], modules = {}, historyCount = 0,
  carriedMessages = 0, trimmedChars = 0, tools = [], mountedToolNames = [],
} = {}) {
  const enabled = entries.filter(e => isBoundTo(e, person) && e.enabled !== false
    && !isArchivedEntry(e) && !isWorldGroupMuted(e))
  const matchedSet = new Set(matchedIds)
  const matched = enabled.filter(e => matchedSet.has(e.id))
  const brief = e => ({
    id: e.id, title: e.title || '', version: worldEntryVersion(e), hash: worldEntryHash(e),
    category: e.category || '', always: Boolean(e.always),
    injection: { target: e.target || 'system', position: e.position || 'tail', priority: e.priority || 0 },
    chars: String(e.content || '').length, approxTokens: approxTokens(e.content),
    source: e.aiManaged ? 'ai-managed' : 'user',
  })
  // 重复注入：同标题/同内容哈希/同关键词多条同时命中
  const duplicates = []
  const seenHash = new Map(), seenTitle = new Map()
  for (const e of matched) {
    const hash = worldEntryHash(e)
    if (seenHash.has(hash)) duplicates.push({ kind: 'same-content', ids: [seenHash.get(hash), e.id], title: e.title })
    else seenHash.set(hash, e.id)
    const title = String(e.title || '').trim()
    if (title && seenTitle.has(title) && seenTitle.get(title) !== e.id)
      duplicates.push({ kind: 'same-title', ids: [seenTitle.get(title), e.id], title })
    else if (title) seenTitle.set(title, e.id)
  }
  const mounted = new Set([...mountedToolNames, ...tools.map(t => t?.function?.name || t?.name).filter(Boolean)])
  const staleReferences = []
  for (const e of enabled) {
    const refs = [...new Set(String(e.content || '').match(TOOL_REF_RE) || [])]
      .filter(ref => TOOLISH_RE.test(ref) && !mounted.has(ref) && !WORLDBOOK_TOOL_NAMES.includes(ref))
    if (refs.length) staleReferences.push({ entryId: e.id, title: e.title, unmountedTools: refs })
  }
  // 用户可编辑规则潜在冲突：同关键词、触发方式不同；常驻条目过多
  const conflicts = []
  const byKeyword = new Map()
  for (const e of enabled) {
    for (const kw of String(e.keywords || '').split(/[,，、\n]/).map(k => k.trim().toLowerCase()).filter(Boolean)) {
      const rows = byKeyword.get(kw) || []
      rows.push(e); byKeyword.set(kw, rows)
    }
  }
  for (const [keyword, rows] of byKeyword)
    if (rows.length > 1 && new Set(rows.map(r => Boolean(r.always))).size > 1)
      conflicts.push({ kind: 'keyword-trigger-mismatch', keyword, ids: rows.map(r => r.id),
        note: '同关键词有常驻与关键词触发两种，可能重复注入' })
  const alwaysCount = enabled.filter(e => e.always).length
  if (alwaysCount > 8) conflicts.push({ kind: 'many-always', count: alwaysCount, note: '常驻条目较多，每轮都占上下文' })

  const moduleRows = Object.entries(modules).map(([name, text]) => ({
    name, chars: String(text || '').length, approxTokens: approxTokens(text),
  })).filter(row => row.chars > 0)
  return {
    ok: true, person,
    worldbook: {
      enabledCount: enabled.length, matchedCount: matched.length,
      matched: matched.map(brief),
      enabledNotMatched: enabled.filter(e => !matchedSet.has(e.id)).slice(0, 30).map(brief),
      duplicates, staleToolReferences: staleReferences, potentialConflicts: conflicts,
    },
    modules: moduleRows,
    modulesApproxTokens: moduleRows.reduce((n, r) => n + r.approxTokens, 0),
    history: { availableMessages: historyCount, carriedMessages, trimmedChars },
    tools: tools.map(t => {
      const fn = t?.function || t || {}
      const params = fn.parameters || {}
      return { name: fn.name || '', required: params.required || [],
        optional: Object.keys(params.properties || {}).filter(k => !(params.required || []).includes(k)) }
    }).filter(t => t.name),
    note: '仅结构诊断：不含系统指令原文、内部推理、密钥与世界书正文。',
  }
}

export const CONTEXT_DIAGNOSE_DEF = {
  type: 'function',
  function: {
    name: 'context_diagnose',
    description: '诊断当前上下文结构：启用/命中的世界书条目与版本、重复注入、各模块 token 估算、携带消息数与裁剪、挂载工具及公开参数、世界书引用的未挂载工具、规则潜在冲突。只在排查上下文/世界书问题时用。',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
  },
}
