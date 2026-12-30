// Unified tool-call event layer for the chat UI.
//
// Every event published here originates from a REAL execution site (the tool
// loop inside App.tsx send()). Model-generated prose never enters this bus.
// The layer owns three things:
//   1. one state machine shared with the server (see src/toolLog.mjs):
//      queued -> awaiting_confirmation -> running -> succeeded|failed|cancelled|timed_out
//   2. idempotent, order-insensitive publishing (eventId dedupe + transition guard)
//   3. two-way persistence: server SQLite rows (source of truth) + a bounded
//      localStorage cache so cards survive a refresh before the server answers.
import { useEffect, useState } from 'react'
import { apiFetch } from './apiBase.mjs'
import {centralSet,centralWriteError} from './centralWriteGate.mjs'

export type ToolCallStatus = 'queued' | 'awaiting_confirmation' | 'running' | 'succeeded' | 'failed' | 'cancelled' | 'timed_out'
export type ToolCallSource = 'mcp' | 'worldbook' | 'ledger' | 'workflow' | 'memory' | 'workspace' | 'widget' | 'web'

export type ToolCallRecord = {
  key: string            // client key: runId + ':' + tool_call id；同一调用的所有事件共用
  id: string | null      // 服务端记录 id（POST 成功后回填）
  eventId: string        // 幂等键：同一事件重复发布/重试 POST 不会产生第二行
  runId: string          // 一次 send() 生成一个；用于把整轮工具调用绑在一起
  conversationId: string // 绑定会话，刷新后按会话恢复卡片
  messageId: string      // 绑定承载这些调用的助手消息
  person: string
  source: ToolCallSource
  toolName: string       // 原始注册名（mcp_xxx_tool / worldbook_create_entry …）
  serverName: string     // MCP 服务名；本地工具为空串
  displayName: string    // 面向用户的名字，见 toolDisplayName()
  status: ToolCallStatus
  arguments: unknown
  resultSummary: unknown
  errorMessage?: string
  errorCode?: string
  startedAt: string
  round?: number
  finishedAt?: string
  durationMs?: number
}

const TERMINAL: ReadonlySet<ToolCallStatus> = new Set(['succeeded', 'failed', 'cancelled', 'timed_out'])
const ALLOWED_TRANSITIONS: Record<ToolCallStatus, ToolCallStatus[]> = {
  queued: ['awaiting_confirmation', 'running', 'cancelled', 'timed_out', 'failed'],
  awaiting_confirmation: ['running', 'cancelled', 'timed_out', 'failed'],
  running: ['succeeded', 'failed', 'cancelled', 'timed_out'],
  succeeded: [], failed: [], cancelled: [], timed_out: [],
}

// 显示名映射：本地工具用固定中文名；MCP 用「服务名 · 工具名」；
// 未配置服务名时回退为「工具名」。
const LOCAL_TOOL_NAMES: Record<string, string> = {
  ledger_add_entry: '共享记账单 · 记一笔',
  worldbook_create_entry: '世界书 · 新增条目',
  worldbook_search_entries: '世界书 · 搜索条目',
  worldbook_update_entry: '世界书 · 更新条目',
  worldbook_list: '世界书 · 列表',
  worldbook_read: '世界书 · 读取',
  worldbook_create: '世界书 · 新增条目',
  worldbook_update: '世界书 · 更新条目',
  worldbook_archive: '世界书 · 归档',
  worldbook_preview: '世界书 · 预览',
  context_diagnose: '上下文诊断',
  conversation_search: '记忆 · 回顾更早的对话',
  search_history: '记忆 · 搜索历史',
  read_context: '记忆 · 查看上下文',
  search_by_time: '记忆 · 按时间查询',
  autonomous_app_lock:'自主生活 · 试锁已选应用',
  autonomous_app_unlock:'自主生活 · 解除临时应用锁',
  phone_files_list:'手机文件 · 列出文件',
  phone_file_read:'手机文件 · 读取',
  phone_file_create:'手机文件 · 新建',
  phone_file_replace:'手机文件 · 修改',
  workspace_list: '工作区 · 列目录',
  workspace_read: '工作区 · 读文件',
  workspace_search: '工作区 · 搜索',
  workspace_write: '工作区 · 写文件',
  workspace_replace: '工作区 · 替换内容',
  workspace_delete: '工作区 · 删除',
  workspace_git: '工作区 · Git 查看',
  workspace_git_commit: '工作区 · Git 提交',
  workspace_exec: '工作区 · 执行命令',
  widget_list: '房间 · 小组件列表',
  widget_create: '房间 · 创建小组件',
  widget_append: '房间 · 更新小组件',
  room_get_layout: '房间 · 读取布局',
  room_set_layout: '房间 · 设计场景',
  theme_pack_list: '美化包 · 列表',
  theme_pack_apply: '美化包 · 应用',
  theme_pack_save: '美化包 · 保存并应用',
  builtin_game_start:'游戏屋 · 开局',builtin_game_status:'游戏屋 · 存档进度',public_calendar:'公共小日历',
  sugar_jar: '糖罐 · 代码收藏',
  incoming_call: '通话 · 来电响铃',
  schedule_incoming_call: '通话 · 定来电',
  phone_widget_mount: '小手机 · 挂载互动组件',
  mini_phone_desktop: '小手机 · 布置自己房间',
  chat_send_image: '聊天 · 生成图片',
  chat_send_voice: '聊天 · 发送语音',
  life_workflow_list: '自主生活 · 看自己的工作流',
  life_workflow_create: '自主生活 · 新建工作流',
  life_workflow_update: '自主生活 · 改工作流',
  life_workflow_delete: '自主生活 · 删工作流',
  set_alarm: '自主生活 · 定闹钟',
  followup_prefs: '自主生活 · 追问设置',
  plan_note: '自主生活 · 计划便签',
  send_group_message: '聊天 · 发群聊',
  web_search: '联网 · 搜索',
  qijian_capabilities: '栖间 · 能力清单',
  open_web_page: '联网 · 打开网页',
  study_room: '书房',
  coread_shelf: '共读小屋 · 书架',
  coread_read: '共读小屋 · 读书',
  coread_progress: '共读小屋 · 进度',
  coread_annotate: '共读小屋 · 批注',
  coread_review: '共读小屋 · 书评笔记',
  candy_cabinet: '糖果柜 · 柜子装修',
  candy_jar: '糖果柜 · 糖罐',
  candy_collect: '糖果柜 · 做一颗糖',
  candy_piece: '糖果柜 · 糖',
  candy_random: '糖果柜 · 摸一颗糖',
  private_album: '相册 · 自己的照片',
}
export function toolDisplayName(source: ToolCallSource, serverName: string, toolName: string): string {
  void source // 本地/MCP 的区分已由 toolName 与 serverName 表达；保留参数便于后续按来源定制。
  if (LOCAL_TOOL_NAMES[toolName]) return LOCAL_TOOL_NAMES[toolName]
  if (serverName) return serverName + ' · ' + toolName
  return toolName
}

export const TOOL_STATUS_LABEL: Record<ToolCallStatus, string> = {
  queued: '排队中',
  awaiting_confirmation: '等待确认',
  running: '执行中',
  succeeded: '已完成',
  failed: '失败',
  cancelled: '已取消',
  timed_out: '已超时',
}

// 把真实抛出的异常归类成简短错误码，方便卡片与看板过滤。
export function classifyToolError(message: string): string {
  if (/没有绑定到当前人物/.test(message)) return 'BOUND_REJECTED'
  if (/不是合法 JSON|必须是 JSON 对象/.test(message)) return 'BAD_ARGUMENTS'
  if (/新增世界书条目需要标题和内容/.test(message)) return 'MISSING_FIELDS'
  if (/找不到属于当前助手的条目/.test(message)) return 'NOT_FOUND'
  if (/HTTP \d{3}/.test(message)) return 'UPSTREAM_HTTP'
  if (/工具调用轮数达到安全上限/.test(message)) return 'ROUND_LIMIT'
  return 'TOOL_EXCEPTION'
}

// ---------------------------------------------------------------- 事件总线

const records = new Map<string, ToolCallRecord>()
const listeners = new Set<() => void>()
const CACHE_KEY = 'ai-home.toolCalls.v1'
const MAX_CACHE_RECORDS = 200
const STALE_RUNNING_MS = 10 * 60 * 1000

function emit() { for (const listener of listeners) listener() }

function snapshot(conversationId?: string): ToolCallRecord[] {
  const list = [...records.values()].filter(r => conversationId === undefined || r.conversationId === conversationId)
  list.sort((a, b) => (a.startedAt < b.startedAt ? -1 : a.startedAt > b.startedAt ? 1 : 0))
  return list
}

// 225：每事件全量 sort+stringify 200 条改为 1s 防抖合并，隐藏时 flush。
let persistTimer: ReturnType<typeof setTimeout> | undefined
function persistCacheNow() {
  // 三窗口写闸（scan77 P1-3）：工具卡缓存进备份，恢复期间落盘会
  // 把恢复前记录拼进恢复结果；记录留内存，闸解除后下次事件再落。
  try { if (centralWriteError(localStorage)) return } catch { return }
  try {
    const list = [...records.values()].sort((a, b) => (a.startedAt < b.startedAt ? 1 : -1)).slice(0, MAX_CACHE_RECORDS)
    centralSet(localStorage,CACHE_KEY, JSON.stringify(list))
  } catch { /* 存储满/隐私模式：缓存失败不影响聊天 */ }
}
function persistCache() {
  if (persistTimer !== undefined) return
  persistTimer = setTimeout(() => { persistTimer = undefined; persistCacheNow() }, 1000)
}
if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && persistTimer !== undefined) {
      clearTimeout(persistTimer); persistTimer = undefined; persistCacheNow()
    }
  })
}

// 刷新恢复：先读本地缓存立即出卡片，再向服务端对齐（服务端为准）。
function hydrateFromCache() {
  try {
    const raw = JSON.parse(localStorage.getItem(CACHE_KEY) || '[]')
    if (!Array.isArray(raw)) return
    const now = Date.now()
    for (const item of raw) {
      if (!item || typeof item.key !== 'string' || records.has(item.key)) continue
      const rawStatus: string = typeof item.status === 'string' ? item.status : ''
      const status: ToolCallStatus = (rawStatus in ALLOWED_TRANSITIONS ? rawStatus : 'timed_out') as ToolCallStatus
      // 页面关闭后没人再补事件：超过 10 分钟的进行中记录直接按超时展示。
      const stuck = !TERMINAL.has(status) && now - Date.parse(item.startedAt || 0) > STALE_RUNNING_MS
      records.set(item.key, { ...item, status: stuck ? 'timed_out' : status })
    }
  } catch { /* 缓存损坏则忽略 */ }
}
hydrateFromCache()

export function subscribeToolCalls(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

// ---------------------------------------------------------------- 上报入口

export type ToolCallStartInput = {
  runId: string
  conversationId: string
  messageId: string
  person: string
  source: ToolCallSource
  toolName: string
  serverName?: string
  arguments: unknown
  eventId?: string
  round?: number
}

// 在真实调用点同步登记一次工具调用（status: running）。返回本地 key，
// 完成时用它收尾。上报失败绝不抛出，聊天流程优先。
export function reportToolCallStart(input: ToolCallStartInput): string {
  // eventId 就是本地 key：同一逻辑调用的所有重试/重复发布共享一行记录。
  const eventId = input.eventId || crypto.randomUUID()
  const key = eventId
  const now = new Date().toISOString()
  const record: ToolCallRecord = {
    key,
    id: null,
    eventId,
    runId: input.runId,
    conversationId: input.conversationId,
    messageId: input.messageId,
    person: input.person,
    source: input.source,
    toolName: input.toolName,
    serverName: input.serverName || '',
    displayName: toolDisplayName(input.source, input.serverName || '', input.toolName),
    status: 'running',
    arguments: input.arguments,
    resultSummary: null,
    round: input.round,
    startedAt: now,
  }
  records.set(key, record)
  emit()
  persistCache()
  void pushCreate(record)
  return key
}

export type ToolCallEndInput = {
  status: 'succeeded' | 'failed' | 'cancelled' | 'timed_out'
  resultSummary?: unknown
  errorMessage?: string
  errorCode?: string
}

// 收尾一次调用。重复调用（重试/竞态）是幂等 no-op：终态不再变化。
export function reportToolCallEnd(key: string, input: ToolCallEndInput): void {
  const record = records.get(key)
  if (!record) return
  if (TERMINAL.has(record.status)) return
  if (!ALLOWED_TRANSITIONS[record.status].includes(input.status)) return
  const finishedAt = new Date().toISOString()
  const next: ToolCallRecord = {
    ...record,
    status: input.status,
    resultSummary: input.resultSummary ?? null,
    errorMessage: input.errorMessage,
    errorCode: input.errorCode,
    finishedAt,
    durationMs: Math.max(0, Date.parse(finishedAt) - Date.parse(record.startedAt)),
  }
  records.set(key, next)
  emit()
  persistCache()
  void pushTransition(next)
}

// ---------------------------------------------------------------- 服务端同步

async function pushCreate(record: ToolCallRecord) {
  try {
    const response = await apiFetch('/api/tool-logs', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        person: record.person,
        source: record.source,
        toolName: record.toolName,
        serverName: record.serverName,
        arguments: record.arguments,
        status: record.status,
        eventId: record.eventId,
        runId: record.runId,
        conversationId: record.conversationId,
        messageId: record.messageId,
      }),
    })
    if (!response.ok) return
    const data = await response.json()
    if (typeof data.id !== 'string') return
    const current = records.get(record.key)
    if (!current || current.id) return
    records.set(record.key, { ...current, id: data.id })
    persistCache()
    // POST 在状态推进之后才返回：补一次当前状态，避免服务端停在 running。
    if (current.status !== 'running') void pushTransition({ ...current, id: data.id })
  } catch { /* 同步失败不影响聊天；看板少一行而已 */ }
}

async function pushTransition(record: ToolCallRecord) {
  if (!record.id) return
  try {
    await apiFetch('/api/tool-logs/' + record.id, {
      method: 'PUT',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        status: record.status,
        resultSummary: record.resultSummary,
        errorMessage: record.errorMessage,
        errorCode: record.errorCode,
      }),
    })
  } catch { /* 同步失败不影响聊天 */ }
}

// 刷新/切会话后从服务端拉取该会话的真实记录，覆盖本地缓存里的旧状态。
export async function restoreToolCalls(conversationId: string): Promise<void> {
  if (!conversationId) return
  try {
    const response = await apiFetch('/api/tool-logs?conversationId=' + encodeURIComponent(conversationId) + '&limit=200', { credentials: 'include' })
    if (!response.ok) return
    const data = await response.json()
    const rows: any[] = Array.isArray(data.logs) ? data.logs : []
    for (const row of rows) {
      const runId = typeof row.runId === 'string' && row.runId ? row.runId : 'server'
      // eventId is also the local key; prefixing it again duplicates a live row.
      const key = row.eventId || row.id
      if (!key || row.conversationId !== conversationId) continue
      const record: ToolCallRecord = {
        key,
        id: row.id,
        eventId: row.eventId || row.id,
        runId,
        conversationId: row.conversationId || conversationId,
        messageId: row.messageId || '',
        person: row.person,
        source: row.source,
        toolName: row.toolName,
        serverName: row.serverName || '',
        displayName: toolDisplayName(row.source, row.serverName || '', row.toolName),
        status: (typeof row.status === 'string' && row.status in ALLOWED_TRANSITIONS ? row.status : 'timed_out') as ToolCallStatus,
        arguments: row.arguments,
        resultSummary: row.resultSummary,
        errorMessage: row.errorMessage || undefined,
        errorCode: row.errorCode || undefined,
        startedAt: row.startedAt,
        finishedAt: row.finishedAt || undefined,
        durationMs: row.durationMs ?? undefined,
      }
      const local = records.get(key)
      // 本地已是终态且服务端还在进行中：信本地（可能刚收尾、PUT 还在路上）。
      if (local && TERMINAL.has(local.status) && !TERMINAL.has(record.status)) continue
      records.set(key, record)
    }
    emit()
    persistCache()
  } catch { /* 离线时继续用本地缓存 */ }
}

// ---------------------------------------------------------------- React 绑定

// 订阅某会话的工具调用记录；挂载时先出缓存卡片，再向服务端对齐。
export function useToolCalls(conversationId: string): ToolCallRecord[] {
  const [list, setList] = useState<ToolCallRecord[]>(() => snapshot(conversationId))
  useEffect(() => {
    const update = () => setList(snapshot(conversationId))
    update()
    const unsubscribe = subscribeToolCalls(update)
    void restoreToolCalls(conversationId)
    return unsubscribe
  }, [conversationId])
  return list
}

// Only attach a real tool record to its exact assistant and reply. A new
// generation may reuse an old message ID, but it owns a different run.
export function callsForReply(list:ToolCallRecord[],conversationId:string,person:string,messageId:string,runId?:string|null):ToolCallRecord[]{
  if(!conversationId||!person||!messageId||runId===null)return []
  const matching=list.filter(row=>row.conversationId===conversationId&&row.person===person&&row.messageId===messageId)
  const expected=runId??matching.at(-1)?.runId
  return matching.filter(row=>row.runId===expected)
}

export function previousReplyToolRun(conversationId:string,person:string,messageId:string){
  return callsForReply(snapshot(conversationId),conversationId,person,messageId).at(-1)?.runId??null
}
