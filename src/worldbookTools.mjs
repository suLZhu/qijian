// 世界书自主管理纯逻辑层：权限在客户端实际校验，不靠提示词。
// 数据模型复用现有 worldEntries（boundCharacters 绑定），新增字段：
// version/updatedAt/archivedAt/category/aiManaged/locked/aiAccess/history。
// history 随条目持久化（快照/备份一起走），上限 20 条，含前后内容与差异摘要。
import { worldEntryMatches } from './worldbookMatch.mjs'
import { isWorldGroupMuted } from './worldbookGroups.mjs'

export const WORLDBOOK_AI_PERMISSION_KEY = 'ai-home.worldbookAiPermissions.v1'
export const AI_MANAGED_CATEGORIES = ['自主管理', '表达习惯', '表情包习惯', '相处偏好', '自主生活偏好', '经验', '工具经验', '记忆规则']
const PROTECTED_CATEGORIES = ['系统', '系统规则', '开发者', '安全', '角色核心', '核心设定', 'system', 'core']
export const WORLDBOOK_TOOL_NAMES = [
  'worldbook_list', 'worldbook_read', 'worldbook_create', 'worldbook_update',
  'worldbook_archive', 'worldbook_history', 'worldbook_rollback', 'worldbook_preview',
  // 旧名保留兼容（模型/世界书里可能已引用）
  'worldbook_create_entry', 'worldbook_search_entries', 'worldbook_update_entry',
  'context_diagnose',
]

const isObj = v => v && typeof v === 'object' && !Array.isArray(v)
const clip = (s, n) => { const t = String(s ?? ''); return t.length > n ? t.slice(0, n) : t }

export function worldEntryHash(entry) {
  const text = JSON.stringify([entry?.title || '', entry?.keywords || '', entry?.content || '',
    entry?.enabled !== false, Boolean(entry?.always), entry?.category || '', entry?.archivedAt || ''])
  let hash = 0x811c9dc5
  for (let i = 0; i < text.length; i++) { hash ^= text.charCodeAt(i); hash = Math.imul(hash, 0x01000193) }
  return (hash >>> 0).toString(16).padStart(8, '0')
}
export const worldEntryVersion = entry => Math.max(1, Math.floor(Number(entry?.version) || 1))
export const isArchivedEntry = entry => Boolean(entry?.archivedAt)
export const isBoundTo = (entry, person) =>
  Array.isArray(entry?.boundCharacters) && entry.boundCharacters.includes(person)
const isShared = entry => Array.isArray(entry?.boundCharacters) && entry.boundCharacters.length > 1
const isProtected = entry => Boolean(entry?.locked) || entry?.aiAccess === 'none'
  || PROTECTED_CATEGORIES.includes(String(entry?.category || '').trim())

// 权限配置（用户在世界书页按助手设置，AI 改不了）：
// mode: off 关闭 / read 只读 / confirm 修改需确认 / auto 授权范围自主
// scopes: auto 时允许自主的分类（空=仅 AI 自主管理区）；entryAccess: 分条目覆盖
export function readWorldbookAiPermissions(storage) {
  try {
    const rows = JSON.parse(storage?.getItem(WORLDBOOK_AI_PERMISSION_KEY) || '{}')
    return isObj(rows) ? rows : {}
  } catch { return {} }
}
export function writeWorldbookAiPermission(storage, person, permission) {
  const rows = readWorldbookAiPermissions(storage)
  rows[person] = permission
  try { storage?.setItem(WORLDBOOK_AI_PERMISSION_KEY, JSON.stringify(rows)) } catch { /* 忽略 */ }
  return rows
}
export function worldbookPermissionFor(storage, person) {
  const row = readWorldbookAiPermissions(storage)[person]
  if (!isObj(row)) return { mode: 'auto', scopes: [], entryAccess: {} }
  return {
    mode: ['off', 'read', 'confirm', 'auto'].includes(row.mode) ? row.mode : 'auto',
    scopes: Array.isArray(row.scopes) ? row.scopes.filter(s => typeof s === 'string') : [],
    entryAccess: isObj(row.entryAccess) ? row.entryAccess : {},
  }
}

// 返回 {decision:'allow'|'confirm'|'deny', reason}
export function worldbookAccess(entry, person, action, permission) {
  const perm = permission || { mode: 'auto', scopes: [], entryAccess: {} }
  if (perm.mode === 'off') return { decision: 'deny', reason: '用户已关闭该助手的世界书自主管理' }
  if (action === 'create') {
    if (perm.mode === 'read') return { decision: 'deny', reason: '该助手世界书权限为只读' }
    if (perm.mode === 'confirm') return { decision: 'confirm', reason: '新建世界书条目需用户确认' }
    return { decision: 'allow', reason: '授权范围内新建（仅绑定自己）' }
  }
  if (!entry || !isBoundTo(entry, person))
    return { decision: 'deny', reason: '条目不属于当前助手（助手间隔离，他人私有世界书不可见不可改）' }
  if (action === 'read' || action === 'history' || action === 'preview')
    return { decision: 'allow', reason: '本人绑定条目可读' }
  if (isProtected(entry))
    return { decision: 'deny', reason: '条目已被用户锁定或属于系统/角色核心，AI 不可修改' }
  if (entry.aiAccess === 'read')
    return { decision: 'deny', reason: '条目被用户设为 AI 只读' }
  const entryMode = perm.entryAccess?.[entry.id]
  if (entryMode === 'none' || entryMode === 'read')
    return { decision: 'deny', reason: '用户对该条目的分条目权限不允许修改' }
  if (perm.mode === 'read') return { decision: 'deny', reason: '该助手世界书权限为只读' }
  if (entryMode === 'write') return { decision: 'allow', reason: '分条目授权可写' }
  if (perm.mode === 'confirm') return { decision: 'confirm', reason: '修改世界书需用户确认' }
  // auto：AI 自主管理区与授权分类可自主；共享条目与普通用户条目需确认
  const category = String(entry.category || '').trim()
  if (entry.aiManaged || AI_MANAGED_CATEGORIES.includes(category) || perm.scopes.includes(category)) {
    if (isShared(entry) && !perm.scopes.includes('共享'))
      return { decision: 'confirm', reason: '共享条目修改需用户确认' }
    return { decision: 'allow', reason: 'AI 自主管理区/授权分类内自主修改' }
  }
  return { decision: 'confirm', reason: '非自主管理区的用户条目，修改需用户确认' }
}

function snapshotOf(entry) {
  return {
    title: entry.title || '', keywords: entry.keywords || '', content: clip(entry.content, 12000),
    enabled: entry.enabled !== false, always: Boolean(entry.always),
    category: entry.category || '', archivedAt: entry.archivedAt || '',
    version: worldEntryVersion(entry), hash: worldEntryHash(entry),
  }
}
export function diffSummary(before, after) {
  const parts = []
  for (const key of ['title', 'keywords', 'category'])
    if ((before?.[key] || '') !== (after?.[key] || '')) parts.push(key + '：' + clip(before?.[key] || '（空）', 40) + ' → ' + clip(after?.[key] || '（空）', 40))
  if (Boolean(before?.enabled) !== Boolean(after?.enabled)) parts.push('enabled：' + Boolean(before?.enabled) + ' → ' + Boolean(after?.enabled))
  if (Boolean(before?.always) !== Boolean(after?.always)) parts.push('always：' + Boolean(before?.always) + ' → ' + Boolean(after?.always))
  if (Boolean(before?.archivedAt) !== Boolean(after?.archivedAt)) parts.push(after?.archivedAt ? '已归档' : '已恢复')
  const a = String(before?.content || ''), b = String(after?.content || '')
  if (a !== b) {
    let head = 0
    while (head < Math.min(a.length, b.length) && a[head] === b[head]) head++
    parts.push('content：' + a.length + '→' + b.length + ' 字，首处变化在第 ' + (head + 1) + ' 字附近：'
      + clip(a.slice(Math.max(0, head - 12), head + 28), 44) + ' ⇒ ' + clip(b.slice(Math.max(0, head - 12), head + 28), 44))
  }
  return parts.length ? parts.join('；') : '无变化'
}

function withHistory(entry, next, { actor, reason, action }) {
  const before = snapshotOf(entry)
  const stamped = { ...next, version: worldEntryVersion(entry) + 1, updatedAt: new Date().toISOString() }
  const after = snapshotOf(stamped)
  const history = [...(Array.isArray(entry.history) ? entry.history : []), {
    at: stamped.updatedAt, actor, action, reason: clip(reason, 200),
    fromVersion: before.version, toVersion: after.version,
    before, after, diff: diffSummary(before, after),
  }].slice(-20)
  return { ...stamped, history }
}

const publicEntry = (entry, person, permission, { full = false, sampleText = '', historyRows = [] } = {}) => {
  const access = worldbookAccess(entry, person, 'update', permission)
  const base = {
    id: entry.id, title: entry.title || '', enabled: entry.enabled !== false && !isArchivedEntry(entry),
    archived: isArchivedEntry(entry), always: Boolean(entry.always),
    boundCharacters: entry.boundCharacters || [], category: entry.category || '',
    keywords: entry.keywords || '', version: worldEntryVersion(entry), hash: worldEntryHash(entry),
    updatedAt: entry.updatedAt || '', aiManaged: Boolean(entry.aiManaged),
    locked: Boolean(entry.locked), writeAccess: access.decision, writeReason: access.reason,
    trigger: entry.always ? 'always' : 'keywords',
    injection: { target: entry.target || 'system', position: entry.position || 'tail', depth: entry.depth ?? 4, priority: entry.priority || 0 },
    groupMuted: isWorldGroupMuted(entry),
  }
  if (sampleText)
    base.matched = !isArchivedEntry(entry) && !isWorldGroupMuted(entry)
      && worldEntryMatches(entry, sampleText, historyRows)
  if (full) base.content = entry.content || ''
  else base.contentPreview = clip(entry.content, 160)
  return base
}

function findOwned(entries, person, id) {
  const entry = entries.find(e => e.id === String(id || ''))
  if (!entry) throw Error('找不到世界书条目 ' + clip(id, 60))
  if (!isBoundTo(entry, person)) throw Error('条目不属于当前助手，拒绝访问（助手间隔离）')
  return entry
}
function checkConcurrency(entry, args) {
  if (args.expectedVersion !== undefined && Number(args.expectedVersion) !== worldEntryVersion(entry))
    throw Error('版本冲突：条目已是 v' + worldEntryVersion(entry) + '（你基于 v' + args.expectedVersion + '），请重新读取后再改，未覆盖')
  if (args.expectedHash && String(args.expectedHash) !== worldEntryHash(entry))
    throw Error('内容已变化（哈希不一致），请重新读取后再改，未覆盖')
}

// 主入口：entries 为当前全量，返回 {entries: nextEntries|null, result}
// nextEntries 为 null 表示只读操作。confirm 由调用方在 decision=confirm 时处理：
// 先以 {dryRunConfirm:true} 探权限，确认后带 confirmed:true 再调。
export function runWorldbookTool(name, args = {}, { entries = [], person, permission, actor = 'ai', confirmed = false, mountedToolNames = [] } = {}) {
  const perm = permission || { mode: 'auto', scopes: [], entryAccess: {} }
  const gate = (entry, action) => {
    if (actor === 'user') return null // 用户本人在 UI 操作，不受 AI 权限限制
    const access = worldbookAccess(entry, person, action, perm)
    if (access.decision === 'deny') throw Error('无权限：' + access.reason)
    if (access.decision === 'confirm' && !confirmed)
      return { needsConfirm: true, reason: access.reason }
    return null
  }
  switch (name) {
    case 'worldbook_list': {
      if (perm.mode === 'off') throw Error('无权限：用户已关闭该助手的世界书自主管理')
      const query = String(args.query || '').trim().toLowerCase()
      const offset = Math.max(0, Math.floor(Number(args.offset) || 0))
      const limit = Math.min(50, Math.max(1, Math.floor(Number(args.limit) || 20)))
      const owned = entries.filter(e => isBoundTo(e, person)
        && (args.includeArchived === true || !isArchivedEntry(e))
        && (!query || (e.title + ' ' + e.keywords + ' ' + (e.category || '') + ' ' + e.content).toLowerCase().includes(query)))
      return { entries: null, result: {
        ok: true, person, total: owned.length, offset, limit,
        permission: { mode: perm.mode, scopes: perm.scopes },
        items: owned.slice(offset, offset + limit).map(e => publicEntry(e, person, perm, { sampleText: String(args.sampleText || '') })),
      } }
    }
    case 'worldbook_read':
    case 'worldbook_search_entries': {
      if (perm.mode === 'off') throw Error('无权限：用户已关闭该助手的世界书自主管理')
      if (args.id) {
        const entry = findOwned(entries, person, args.id)
        return { entries: null, result: { ok: true, entry: publicEntry(entry, person, perm, { full: true, sampleText: String(args.sampleText || '') }) } }
      }
      const query = String(args.query || '').trim().toLowerCase()
      const offset = Math.max(0, Math.floor(Number(args.offset) || 0))
      const limit = Math.min(20, Math.max(1, Math.floor(Number(args.limit) || 10)))
      const found = entries.filter(e => isBoundTo(e, person) && !isArchivedEntry(e)
        && (!query || (e.title + ' ' + e.keywords + ' ' + e.content).toLowerCase().includes(query)))
      return { entries: null, result: {
        ok: true, total: found.length, offset, limit,
        entries: found.slice(offset, offset + limit).map(e => publicEntry(e, person, perm, { full: args.full === true, sampleText: String(args.sampleText || '') })),
      } }
    }
    case 'worldbook_create':
    case 'worldbook_create_entry': {
      const need = gate(null, 'create')
      if (need) return { entries: null, result: { ok: false, ...need } }
      const title = clip(String(args.title || args.name || '').trim(), 160)
      const content = clip(String(args.content || '').trim(), 12000)
      if (!title || !content) throw Error('新增世界书条目需要标题和正文')
      const category = clip(String(args.category || '自主管理').trim(), 40) || '自主管理'
      if (PROTECTED_CATEGORIES.includes(category)) throw Error('不能把条目建进系统/角色核心分类')
      const entry = {
        id: globalThis.crypto?.randomUUID ? globalThis.crypto.randomUUID() : 'wb-' + Date.now().toString(36),
        title, keywords: clip(String(args.keywords || ''), 500), content,
        enabled: args.enabled !== false, always: Boolean(args.always),
        boundCharacters: [person], // AI 新建只绑定自己，不能擅自共享/给他人
        useRegex: Boolean(args.useRegex), caseSensitive: Boolean(args.caseSensitive),
        scanDepth: 4, sticky: 0, cooldown: 0, delay: 0,
        target: ['system', 'user', 'assistant'].includes(args.target) ? args.target : 'system',
        position: ['top', 'tail', 'depth'].includes(args.position) ? args.position : 'tail',
        depth: Math.max(0, Number(args.depth) || 4), priority: Number(args.priority) || 0,
        category, aiManaged: true, version: 1, updatedAt: new Date().toISOString(),
        history: [{ at: new Date().toISOString(), actor, action: 'create', reason: clip(args.reason, 200),
          fromVersion: 0, toVersion: 1, before: null, after: null, diff: '新建条目「' + title + '」' }],
      }
      entry.history[0].after = snapshotOf(entry)
      return { entries: [entry, ...entries], result: {
        ok: true, entry: publicEntry(entry, person, perm, { full: true }),
        effective: '已持久化，下一轮对话生效（无需重启）', version: 1 } }
    }
    case 'worldbook_update':
    case 'worldbook_update_entry': {
      const entry = findOwned(entries, person, args.id)
      const need = gate(entry, 'update')
      if (need) return { entries: null, result: { ok: false, ...need, entry: publicEntry(entry, person, perm) } }
      checkConcurrency(entry, args)
      const next = { ...entry }
      // 精确原文替换（局部优先）
      if (typeof args.oldText === 'string' && args.oldText) {
        const content = String(entry.content || '')
        const hits = content.split(args.oldText).length - 1
        if (!hits) throw Error('原文匹配失败：找不到要替换的段落，未覆盖。请先 worldbook_read 读最新内容')
        if (hits > 1 && args.replaceAll !== true)
          throw Error('原文出现 ' + hits + ' 次，无法确定改哪处：请给更长的原文或 replaceAll=true，未覆盖')
        next.content = args.replaceAll === true
          ? content.split(args.oldText).join(String(args.newText ?? ''))
          : content.replace(args.oldText, String(args.newText ?? ''))
      }
      if (typeof args.appendText === 'string' && args.appendText)
        next.content = String(next.content || '') + (next.content ? '\n' : '') + args.appendText
      for (const key of ['title', 'keywords', 'content', 'category'])
        if (typeof args[key] === 'string') next[key] = clip(args[key], key === 'content' ? 12000 : key === 'keywords' ? 500 : 160)
      if (PROTECTED_CATEGORIES.includes(String(next.category || '').trim()) && next.category !== entry.category)
        throw Error('不能把条目移进系统/角色核心分类')
      for (const key of ['always', 'enabled', 'useRegex', 'caseSensitive'])
        if (typeof args[key] === 'boolean') next[key] = args[key]
      if (['system', 'user', 'assistant'].includes(args.target)) next.target = args.target
      if (['top', 'tail', 'depth'].includes(args.position)) next.position = args.position
      if (Number.isFinite(Number(args.priority)) && args.priority !== undefined) next.priority = Number(args.priority)
      if (Number.isFinite(Number(args.depth)) && args.depth !== undefined) next.depth = Math.max(0, Number(args.depth))
      // AI 不能改绑定/锁定/权限字段（自扩权防护）：boundCharacters/locked/aiAccess 一律忽略
      next.boundCharacters = entry.boundCharacters
      next.locked = entry.locked
      next.aiAccess = entry.aiAccess
      const stamped = withHistory(entry, next, { actor, reason: args.reason, action: 'update' })
      return { entries: entries.map(e => e.id === entry.id ? stamped : e), result: {
        ok: true, entry: publicEntry(stamped, person, perm, { full: true }),
        diff: stamped.history.at(-1).diff, version: stamped.version,
        effective: '已持久化，下一轮对话生效（无需重启）' } }
    }
    case 'worldbook_archive': {
      const entry = findOwned(entries, person, args.id)
      const need = gate(entry, 'archive')
      if (need) return { entries: null, result: { ok: false, ...need } }
      checkConcurrency(entry, args)
      const restore = args.restore === true
      if (restore === !isArchivedEntry(entry))
        return { entries: null, result: { ok: true, entry: publicEntry(entry, person, perm), note: restore ? '条目本就未归档' : '条目已归档' } }
      const stamped = withHistory(entry,
        { ...entry, archivedAt: restore ? '' : new Date().toISOString(), enabled: restore ? entry.enabled : false },
        { actor, reason: args.reason, action: restore ? 'unarchive' : 'archive' })
      return { entries: entries.map(e => e.id === entry.id ? stamped : e), result: {
        ok: true, entry: publicEntry(stamped, person, perm), version: stamped.version,
        note: restore ? '已恢复归档条目' : '已软删除（归档），可恢复；永久删除需用户在世界书页单独确认',
        effective: '已持久化，下一轮对话生效' } }
    }
    case 'worldbook_history': {
      const entry = findOwned(entries, person, args.id)
      const limit = Math.min(20, Math.max(1, Math.floor(Number(args.limit) || 10)))
      const history = (Array.isArray(entry.history) ? entry.history : []).slice(-limit).reverse()
      return { entries: null, result: { ok: true, id: entry.id, title: entry.title,
        version: worldEntryVersion(entry), history } }
    }
    case 'worldbook_rollback': {
      const entry = findOwned(entries, person, args.id)
      const need = gate(entry, 'rollback')
      if (need) return { entries: null, result: { ok: false, ...need } }
      checkConcurrency(entry, args)
      const history = Array.isArray(entry.history) ? entry.history : []
      const targetVersion = Number(args.toVersion)
      const record = history.find(h => h.fromVersion === targetVersion && h.before)
        || history.find(h => h.toVersion === targetVersion && h.after)
      const snap = record ? (record.fromVersion === targetVersion ? record.before : record.after) : null
      if (!snap) throw Error('找不到 v' + targetVersion + ' 的历史快照，未回滚。先用 worldbook_history 看可回滚版本')
      const stamped = withHistory(entry, {
        ...entry, title: snap.title, keywords: snap.keywords, content: snap.content,
        enabled: snap.enabled, always: snap.always, category: snap.category,
        archivedAt: snap.archivedAt || '',
      }, { actor, reason: args.reason || ('回滚到 v' + targetVersion), action: 'rollback' })
      return { entries: entries.map(e => e.id === entry.id ? stamped : e), result: {
        ok: true, entry: publicEntry(stamped, person, perm, { full: true }),
        diff: stamped.history.at(-1).diff, version: stamped.version,
        note: '已回滚内容到 v' + targetVersion + '，回滚前状态已保留在历史中，可再恢复',
        effective: '已持久化，下一轮对话生效' } }
    }
    case 'worldbook_preview': {
      // 预览不落盘：对拟新增/拟修改做差异、重复、冲突、失效工具名、长度检查
      const existing = args.id ? findOwned(entries, person, args.id) : null
      const draft = {
        title: String(args.title ?? existing?.title ?? ''), keywords: String(args.keywords ?? existing?.keywords ?? ''),
        content: String(args.content ?? existing?.content ?? ''), always: Boolean(args.always ?? existing?.always),
        enabled: args.enabled !== false, category: String(args.category ?? existing?.category ?? ''),
      }
      if (typeof args.oldText === 'string' && existing)
        draft.content = String(existing.content || '').replace(args.oldText, String(args.newText ?? ''))
      const owned = entries.filter(e => isBoundTo(e, person) && e.id !== existing?.id && !isArchivedEntry(e))
      const keywords = draft.keywords.split(/[,，、\n]/).map(k => k.trim().toLowerCase()).filter(Boolean)
      const duplicates = owned.filter(e => e.title.trim() === draft.title.trim()
        || keywords.some(k => String(e.keywords || '').toLowerCase().split(/[,，、\n]/).map(x => x.trim()).includes(k)))
        .map(e => ({ id: e.id, title: e.title, keywords: e.keywords }))
      const conflicts = duplicates.filter(d => {
        const other = owned.find(e => e.id === d.id)
        return other && Boolean(other.always) !== draft.always
      }).map(d => ({ ...d, note: '触发方式不同（常驻 vs 关键词），同关键词可能重复/冲突注入' }))
      const referencedTools = [...new Set((draft.content.match(/\b[a-z][a-z0-9]*(?:_[a-z0-9]+){1,}\b/g) || []))]
      const known = new Set([...WORLDBOOK_TOOL_NAMES, ...mountedToolNames])
      const staleTools = referencedTools.filter(t => !known.has(t)
        && /^(?:latent|worldbook|life_|followup|web_|search_|read_|conversation_|qijian_|chat_send|memory_|theme_|workspace_|phone_)/.test(t))
      const approxTokens = Math.ceil((draft.title.length + draft.keywords.length + draft.content.length) / 1.6)
      return { entries: null, result: {
        ok: true, previewOnly: true,
        diff: existing ? diffSummary(snapshotOf(existing), { ...snapshotOf(existing), ...draft }) : '新建条目「' + draft.title + '」',
        duplicates, conflicts, staleToolReferences: staleTools,
        length: { chars: draft.content.length, approxTokens, injectionClipChars: 1800,
          note: draft.content.length > 1800 ? '单次注入会截到约 1800 字，建议拆条' : '在单次注入额度内' },
        triggerScope: draft.always ? '常驻：每轮注入' : '关键词触发：' + (keywords.join('、') || '（无关键词，将不会命中）'),
        injection: { target: args.target || existing?.target || 'system', position: args.position || existing?.position || 'tail' },
        writeAccess: existing ? worldbookAccess(existing, person, 'update', perm) : worldbookAccess(null, person, 'create', perm),
      } }
    }
    default:
      throw Error('未知世界书工具 ' + name)
  }
}

export const WORLDBOOK_TOOL_DEFS = [
  { name: 'worldbook_list', description: '列出你自己绑定的世界书条目（ID/名称/启用/分类/版本/读写权限）。按需使用，不是每轮流程。',
    properties: { query: { type: 'string', description: '可选关键词过滤' }, offset: { type: 'number' }, limit: { type: 'number', description: '默认20最多50' }, includeArchived: { type: 'boolean' }, sampleText: { type: 'string', description: '可选：给一句示例话，标注哪些条目会命中注入' } } },
  { name: 'worldbook_read', description: '读你自己的世界书条目：给 id 读完整内容，或给 query 搜索。改之前先读最新版本。',
    properties: { id: { type: 'string' }, query: { type: 'string' }, offset: { type: 'number' }, limit: { type: 'number' }, full: { type: 'boolean', description: '搜索时是否带完整正文' }, sampleText: { type: 'string' } } },
  { name: 'worldbook_create', description: '在你自己的 AI 自主管理区新建世界书条目（表达习惯/表情包习惯/相处偏好/自主生活偏好/经验/工具经验等）。只绑定你自己；系统/角色核心不可建。值得长期保留才建，不把闲聊塞进世界书。',
    properties: { title: { type: 'string' }, content: { type: 'string' }, category: { type: 'string', description: '如 表达习惯/相处偏好/经验' }, keywords: { type: 'string', description: '逗号分隔；常驻则可空' }, always: { type: 'boolean', description: '常驻注入（慎用，费上下文）' }, enabled: { type: 'boolean' }, reason: { type: 'string', description: '修改原因，记入历史' } },
    required: ['title', 'content'] },
  { name: 'worldbook_update', description: '修改你自己的世界书条目，局部优先：oldText 精确原文替换，或 appendText 追加段落，或改标题/关键词/分类/启用。带 expectedVersion 或 expectedHash 防并发覆盖。锁定/系统/他人条目改不了。',
    properties: { id: { type: 'string' }, oldText: { type: 'string' }, newText: { type: 'string' }, replaceAll: { type: 'boolean' }, appendText: { type: 'string' }, title: { type: 'string' }, keywords: { type: 'string' }, content: { type: 'string', description: '整段替换正文（优先用 oldText 局部改）' }, category: { type: 'string' }, always: { type: 'boolean' }, enabled: { type: 'boolean' }, expectedVersion: { type: 'number' }, expectedHash: { type: 'string' }, reason: { type: 'string' } },
    required: ['id'] },
  { name: 'worldbook_archive', description: '归档（软删除）你自己的世界书条目，可恢复；restore=true 恢复。永久删除只有用户能做。',
    properties: { id: { type: 'string' }, restore: { type: 'boolean' }, expectedVersion: { type: 'number' }, reason: { type: 'string' } }, required: ['id'] },
  { name: 'worldbook_history', description: '看你自己条目的修改历史：时间、修改者、原因、差异、版本。',
    properties: { id: { type: 'string' }, limit: { type: 'number' } }, required: ['id'] },
  { name: 'worldbook_rollback', description: '把你自己的条目回滚到某个历史版本（toVersion）；回滚前状态会保留在历史里。',
    properties: { id: { type: 'string' }, toVersion: { type: 'number' }, expectedVersion: { type: 'number' }, reason: { type: 'string' } }, required: ['id', 'toVersion'] },
  { name: 'worldbook_preview', description: '预览拟新建/拟修改的世界书：差异、重复规则、冲突、失效工具名引用、长度与触发范围。不落盘。',
    properties: { id: { type: 'string' }, title: { type: 'string' }, keywords: { type: 'string' }, content: { type: 'string' }, oldText: { type: 'string' }, newText: { type: 'string' }, always: { type: 'boolean' }, category: { type: 'string' } } },
]
export const worldbookToolSchemas = () => WORLDBOOK_TOOL_DEFS.map(def => ({
  type: 'function',
  function: { name: def.name, description: def.description,
    parameters: { type: 'object', properties: def.properties, required: def.required || [], additionalProperties: false } },
}))
