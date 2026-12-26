import {isWorldGroupMuted} from '../../worldbookGroups.mjs'
// Tool registry: built-in tools (memory / worldbook / ledger) plus every
// enabled MCP connection bound to the calling assistant.
//
// Two safety rules live here:
//  1. Tools that act "as the assistant" get their identity injected server-side;
//     whatever the model put in `person` is overwritten before execution.
//  2. MCP tool names are namespaced per connection so two servers exposing the
//     same tool name can never shadow each other.
import { searchRecords } from '../../memoryCore.mjs'

const sanitize = (text, max = 40) => String(text || '').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, max)

function def(name, description, properties, required) {
  return { type: 'function', function: { name, description, parameters: { type: 'object', properties, required: required || [] } } }
}

// Built-in tool table. `run` receives (db, person, args) — person is always
// the server-verified assistant id, never a model-supplied value.
const BUILTINS = [
  {
    name: 'proactive_plan_update', source: 'proactive', readOnly: false, proactiveOnly: true,
    definition: def('proactive_plan_update', '更新你自己在自主生活里的简短行动计划和待办。不能创建定时任务、修改权限、预算或免打扰。', {
      note: { type: 'string', description: '下一步想检查的事或待办，最多 600 字；可留空表示无待办' },
    }, ['note']),
    run(db, person, args) {
      const note = String(args.note ?? '').trim()
      if (note.length > 600) throw Object.assign(new Error('计划内容超过 600 字'), { status: 400 })
      const row = db.prepare('UPDATE proactive_settings SET plan_note=?,plan_updated_at=? WHERE person=? AND enabled=1 AND allow_chat=1')
        .run(note,new Date().toISOString(),person)
      if (!row.changes) throw Object.assign(new Error('自主生活未授权'), { status: 403 })
      return { ok: true, note }
    },
  },
  {
    // 与本地 memory_search 同口径（P1-14）：只查 core 唯一源、命中带
    // 原话锚点、history 语义一致；不再拼历史原文摘录（那条路绕销毁
    // 抑制与 L3 门）。server 无私密回合概念，allowL3 恒 false，
    // L3 只在本地私聊合法打开时召回。
    name: 'memory_search',
    source: 'memory',
    readOnly: true,
    definition: def('memory_search', '检索自己的记忆，命中带原话锚点 anchor（conversationId+messageId，可翻原话；anchor 为 null 表示这条没挂上原话，如实说）。问现在只返当前，问以前带 history=true。', {
      query: { type: 'string', description: '搜索关键词' },
      history: { type: 'boolean', description: '问以前/变迁时 true' },
    }, ['query']),
    run(db, person, args) {
      const query = String(args.query || '').trim()
      if (!query) throw Object.assign(new Error('缺少搜索关键词'), { status: 400 })
      let core = null
      try {
        const row = db.prepare('SELECT payload FROM app_state WHERE id=1').get()
        core = JSON.parse(row?.payload || '{}').memoryCore?.[person] || null
      } catch { core = null }
      return core ? searchRecords(core, { query, includeHistory: !!args.history, allowL3: false }) : []
    },
  },
  {
    name: 'worldbook_search',
    source: 'worldbook',
    readOnly: true,
    definition: def('worldbook_search', '搜索当前助手已启用且绑定到自己的世界书条目。', {
      query: { type: 'string', description: '关键词，匹配标题或正文' },
    }, ['query']),
    run(db, person, args) {
      const query = String(args.query || '').trim().toLowerCase()
      if (!query) throw Object.assign(new Error('缺少关键词'), { status: 400 })
      const row = db.prepare('SELECT payload FROM app_state WHERE id=1').get()
      let entries = []
      try { entries = JSON.parse(row?.payload || '{}').worldEntries || [] } catch { entries = [] }
      const hits = entries
        .filter(e => e && e.enabled !== false && !isWorldGroupMuted(e) && Array.isArray(e.boundCharacters) && e.boundCharacters.includes(person))
        .filter(e => [e.title, e.content, e.keywords].some(v => String(v || '').toLowerCase().includes(query)))
        .slice(0, 5)
        .map(e => ({ id: e.id, title: e.title, content: String(e.content || '').slice(0, 800) }))
      return { results: hits }
    },
  },
]

// Registry for one run. `mcpList(row)` and `mcpCall(row, tool, args)` are
// injected by server.mjs so the MCP transport stays in one place.
export async function createToolRegistry({ db, person, mcpList, mcpCall, allowedTools = null }) {
  const allowed = allowedTools == null ? null : new Set(allowedTools)
  const definitions = BUILTINS.filter(b => allowed ? allowed.has(b.name) : !b.proactiveOnly).map(b => b.definition)
  const mcpMap = new Map()
  const connections = allowed ? [] : db.prepare(`
    SELECT c.* FROM mcp_connections c
    INNER JOIN mcp_bindings b ON b.connection_id=c.id
    WHERE b.person=? AND c.enabled=1
    ORDER BY c.updated_at DESC
  `).all(person)

  for (const row of connections) {
    let listed
    try { listed = await mcpList(row) } catch { continue } // one dead server never blocks a run
    for (const tool of listed || []) {
      if (!tool || !tool.name) continue
      const name = sanitize(`mcp_${String(row.id).slice(0, 8)}_${tool.name}`, 64)
      if (mcpMap.has(name) || BUILTINS.some(b => b.name === name)) continue
      mcpMap.set(name, { row, originalName: String(tool.name), serverName: row.name })
      definitions.push({
        type: 'function',
        function: {
          name,
          description: `[MCP:${row.name}] ${String(tool.description || '')}`.slice(0, 500),
          parameters: tool.inputSchema && typeof tool.inputSchema === 'object' ? tool.inputSchema : { type: 'object', properties: {} },
        },
      })
    }
  }

  const describe = (name) => {
    if (allowed && !allowed.has(name)) return null
    const builtin = BUILTINS.find(b => b.name === name)
    if (builtin?.proactiveOnly && !allowed) return null
    if (builtin) return { source: builtin.source, serverName: '', readOnly: builtin.readOnly }
    const mapped = mcpMap.get(name)
    if (!mapped) return null
    return { source: 'mcp', serverName: mapped.serverName, readOnly: false }
  }

  return {
    person,
    definitions,
    mcpTools: [...mcpMap.keys()],
    // Metadata without executing; null means unknown tool.
    describe,
    // Returns { source, serverName, readOnly, data }; throws on failure.
    // `context` (runId / conversationId) lets read tools feed the Recall
    // Ledger without trusting any model-supplied identity.
    async invoke(name, args, context) {
      const meta = describe(name)
      if (!meta) throw Object.assign(new Error('未知工具：' + name), { status: 400 })
      const builtin = BUILTINS.find(b => b.name === name)
      if (builtin) return { ...meta, data: builtin.run(db, person, args, context) }
      const mapped = mcpMap.get(name)
      const data = await mcpCall(mapped.row, mapped.originalName, args)
      return { ...meta, data }
    },
  }
}
