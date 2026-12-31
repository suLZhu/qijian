import {localDayKey} from './timeContext.mjs'
import {useFailureNotice} from './useFailureNotice'
import {ExpandableTextarea} from './ExpandableTextarea'
import { SoftSelect } from './SoftSelect'
import { useCallback, useEffect, useRef, useState } from 'react'
import './ToolDashboard.css'
import { apiFetch, isLocalMode } from './apiBase.mjs'
import {
  useAgentRuns, useAgentRunDetail, startRun, cancelRun, subscribeAgentEvents,
  RUN_STATUS_LABEL, RUN_SOURCE_LABEL, isRunActive, type AgentRun,
} from './agentRuns'
import {qualifiedToolKey} from './chatToolPolicy.mjs'
import { IconActivity, QjChevron } from './icons'
// P1-8：权限页面显示中文化；内部 mode / 工具 ID 不变。
import { POLICY_MODES, policyLabel, toolPurpose } from './toolPolicyLabels.mjs'
import { confirmDialog } from './uiDialog'

type ToolLogStatus = 'queued' | 'awaiting_confirmation' | 'running' | 'succeeded' | 'failed' | 'cancelled' | 'timed_out'
type ToolLog = {
  id: string; person: string; source: string; toolName: string
  serverName?: string; runId?: string | null; conversationId?: string | null; messageId?: string | null
  errorCode?: string | null
  arguments: unknown; resultSummary: unknown; status: ToolLogStatus
  errorMessage?: string | null; durationMs?: number | null
  startedAt: string; finishedAt?: string | null
}

const SOURCE_LABEL: Record<string, string> = { mcp: 'MCP', worldbook: '世界书', ledger: '记账', workflow: '定时任务', memory: '记忆', workspace: '工作区', widget: '小组件', web: '联网' }
const STATUS_LABEL: Record<ToolLogStatus, string> = {
  queued: '排队中', awaiting_confirmation: '等待确认', running: '执行中',
  succeeded: '成功', failed: '失败', cancelled: '已取消', timed_out: '已超时',
}
const ACTIVE_STATUSES: ToolLogStatus[] = ['queued', 'awaiting_confirmation', 'running']
// 状态筛选值同时接受旧写法（success/error），由后端归一化。
const STATUS_FILTERS = [
  { key: '全部', text: '全部状态' },
  { key: 'running', text: '执行中' },
  { key: 'succeeded', text: '成功' },
  { key: 'failed', text: '失败' },
  { key: 'timed_out', text: '超时' },
]

function formatTime(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return '时间无效'
  return date.toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })
}
function formatDuration(ms?: number | null, status?: string): string {
  if (status && ACTIVE_STATUSES.includes(status as ToolLogStatus)) return '进行中'
  if (ms == null || !Number.isFinite(ms)) return '—'
  return ms < 1000 ? Math.round(ms) + ' ms' : (ms / 1000).toFixed(1) + ' s'
}
function brief(value: unknown, max = 90): string {
  let text = ''
  try { text = typeof value === 'string' ? value : JSON.stringify(value ?? '') } catch { text = String(value) }
  if (!text) text = '（空）'
  return text.length > max ? text.slice(0, max) + '…' : text
}

// 工作区看板：按助手隔离——只看这位助手的调用记录，人物筛选不开放。
export function ToolDashboard({ person, personLabel }: { person: string; personLabel?: string }) {
  const [logs, setLogs] = useState<ToolLog[]>([])
  const [source, setSource] = useState('全部')
  const [status, setStatus] = useState('全部')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useFailureNotice('工具看板')
  const [expanded, setExpanded] = useState<string[]>([])
  const [showAllLogs, setShowAllLogs] = useState(false)
  const logsSignature = useRef('')
  const [auto, setAuto] = useState(true)
  const [today, setToday] = useState(() => new Date().toLocaleDateString('en-CA'))
  const localRuns=isLocalMode()
  const { runs, error: runsError, refresh: refreshRuns } = useAgentRuns(person,localRuns)
  const [runPrompt, setRunPrompt] = useState('')
  const [starting, setStarting] = useState(false)
  const [startError, setStartError] = useState('')
  const [openRun, setOpenRun] = useState<string | null>(null)
  // 工具权限策略：auto 立即执行 / deny 永久拒绝（ask 假模式已删）。
  const [policies, setPolicies] = useState<Record<string, string>>({})
  const [mcpPolicyTools, setMcpPolicyTools] = useState<{key:string;label:string}[]>([])
  const [mcpPolicyError, setMcpPolicyError] = useState('')
  // MCP 工具可预先禁止：拉已绑定服务的工具目录（没跑过也列），策略键
  // 带服务身份，同名工具不同服务互不误伤。
  useEffect(() => {
    let alive = true
    queueMicrotask(() => { void (async () => {
      try {
        const [bindRes, catRes] = await Promise.all([
          apiFetch('/api/mcp/bindings?person=' + encodeURIComponent(person), { credentials: 'include' }),
          apiFetch('/api/mcp', { credentials: 'include' }),
        ])
        const bind = await bindRes.json().catch(() => ({}))
        const cat = await catRes.json().catch(() => ({}))
        if (!bindRes.ok || !catRes.ok || !Array.isArray(bind.connectionIds) || !Array.isArray(cat.connections))
          throw Error('读取 MCP 绑定/目录失败，MCP 工具预禁列表未加载')
        const bound = cat.connections.filter((c: any) => bind.connectionIds.includes(c.id) && c.provider !== 'latent')
        const rows = await Promise.all(bound.map(async (c: any) => {
          const r = await apiFetch('/api/mcp/' + encodeURIComponent(c.id) + '/tools', {
            method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ person }),
          })
          const d = await r.json().catch(() => ({}))
          if (!r.ok || !Array.isArray(d.tools)) return [{ key: '', label: (c.name || 'MCP') + '（目录拉取失败，工具未列出）' }]
          return d.tools.map((t: any) => ({ key: qualifiedToolKey(c.id, t.name), label: (c.name || 'MCP') + ' / ' + t.name }))
        }))
        if (alive) { setMcpPolicyTools(rows.flat().filter(r => r.key)); setMcpPolicyError(rows.flat().some(r => !r.key) ? '有服务的工具目录拉取失败，未列出的工具暂时不能预禁，稍后重开本页重试。' : '') }
      } catch (e) { if (alive) setMcpPolicyError(e instanceof Error ? e.message : 'MCP 工具预禁列表加载失败') }
    })() })
    return () => { alive = false }
  }, [person])
  const [policyError, setPolicyError] = useState('')
  const [policyCorrupt, setPolicyCorrupt] = useState(false)

  const refresh = useCallback(async (isAlive: () => boolean = () => true) => {
    // 仅首屏显示骨架（loading 初值 true）；筛选与自动刷新时保留旧列表，
    // 避免每 5 秒整表闪烁，也避免在 effect 中同步 setState。
    const params = new URLSearchParams({ limit: '200', person })
    if (source !== '全部') params.set('source', source)
    if (status !== '全部') params.set('status', status)
    try {
      const response = await apiFetch('/api/tool-logs?' + params.toString(), { credentials: 'include' })
      const data = await response.json()
      if (!response.ok) throw new Error(data.error || '读取调用记录失败')
      // 过期响应守卫：快速切换筛选时，慢的旧请求不得覆盖新结果。
      if (!isAlive()) return
      const nextLogs = Array.isArray(data.logs) ? data.logs : []
      // 5 秒轮询无变化时不重渲染整表（工具箱卡顿来源之一）
      const signature = nextLogs.length + ':' + (nextLogs[0]?.id || '') + ':' + (nextLogs[0]?.status || '')
        + ':' + (nextLogs.at(-1)?.id || '')
      if (signature !== logsSignature.current) { logsSignature.current = signature; setLogs(nextLogs) }
      setToday(new Date().toLocaleDateString('en-CA'))
      setError('')
    } catch (e) {
      if (!isAlive()) return
      setError(e instanceof Error ? e.message : '读取调用记录失败')
    } finally { if (isAlive()) setLoading(false) }
  }, [person, source, status])

  useEffect(() => {
    let alive = true
    // 首次拉取推迟到微任务：effect 内不同步触发任何状态更新。
    queueMicrotask(() => { if (alive) void refresh(() => alive) })
    return () => { alive = false }
  }, [refresh])
  useEffect(() => {
    if (!auto) return
    const timer = window.setInterval(() => {
      // Android 后台标签页暂停轮询，回到前台后下一次 tick 自动恢复。
      if (!document.hidden) void refresh()
    }, 5000)
    return () => window.clearInterval(timer)
  }, [auto, refresh])

  // 本机事件统一由此节流刷新调用记录和 Agent 列表，云端仅保留日志轮询。
  useEffect(() => {
    if(!localRuns||!auto)return
    let timer = 0
    let disposed = false
    try {
      const unsubscribe = subscribeAgentEvents(event => {
        if (disposed || (event.assistantId||event.person)&&(event.assistantId||event.person)!==person || !event.type.startsWith('tool_') && !event.type.startsWith('run_')) return
        if (timer) return
        timer = window.setTimeout(() => {
          timer = 0
          if (disposed || document.hidden) return
          void refresh()
          refreshRuns()
        }, 600)
      })
      return () => { disposed = true; if (timer) window.clearTimeout(timer); unsubscribe() }
    } catch { return () => { disposed = true; if (timer) window.clearTimeout(timer) } }
  }, [refresh, refreshRuns, localRuns, auto, person])

  async function handleStartRun() {
    const prompt = runPrompt.trim()
    if (!prompt || starting) return
    setStarting(true)
    setStartError('')
    try {
      await startRun(person, prompt)
      setRunPrompt('')
      refreshRuns()
    } catch (e) { setStartError(e instanceof Error ? e.message : '创建任务失败') }
    finally { setStarting(false) }
  }
  async function handleCancelRun(runId: string) {
    try { await cancelRun(runId); refreshRuns() } catch { /* 已结束则无效果 */ }
  }

  // 策略表：只加载当前助手已显式设置的条目；未设置的工具默认 auto。
  useEffect(() => {
    let alive = true
    queueMicrotask(() => {
      if (!alive) return
      apiFetch('/api/agent/policies?person=' + encodeURIComponent(person), { credentials: 'include' })
        .then(async r => ({ ok: r.ok, data: await r.json().catch(() => ({})) }))
        .then(({ ok, data }) => {
          if (!alive) return
          if (ok && Array.isArray(data.policies)) { setPolicies(Object.fromEntries(data.policies.map((p: { tool: string; mode: string }) => [p.tool, p.mode]))); setPolicyCorrupt(false) }
          // 策略损坏明示 + 给修复入口（scan77 P2），不再静默装没事、
          // 也不把损坏当默认自动授权展示。
          else if (data.code === 'policy-corrupt') { setPolicyCorrupt(true); setPolicyError(data.error || '工具权限损坏') }
        })
        .catch(() => { /* 策略加载失败不打断看板 */ })
    })
    return () => { alive = false }
  }, [person])


  async function handlePolicyChange(tool: string, mode: string) {
    setPolicyError('')
    try {
      const response = await apiFetch('/api/agent/policies', {
        method: 'PUT', credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ person, tool, mode }),
      })
      const data = await response.json()
      if (!response.ok) {
        if (data.code === 'policy-corrupt') setPolicyCorrupt(true)
        throw new Error(data.error || '保存策略失败')
      }
      setPolicies(old => ({ ...old, [tool]: mode }))
    } catch (e) { setPolicyError(e instanceof Error ? e.message : '保存策略失败') }
  }

  async function handlePolicyRepair() {
    const ok = await confirmDialog({
      title: '修复工具权限？',
      message: '工具权限数据已损坏，工具调用正被停止。修复会把损坏原文保留到本机备份键，再把全部工具权限重置为默认（自动执行）；之后可在这里逐项改回禁止。也可以取消，改从备份恢复。',
      confirmLabel: '确认修复重置', danger: true,
    })
    if (!ok) return
    setPolicyError('')
    try {
      const response = await apiFetch('/api/agent/policies/repair', {
        method: 'POST', credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ acknowledged: true }),
      })
      const data = await response.json()
      if (!response.ok) throw new Error(data.error || '修复失败')
      setPolicies({}); setPolicyCorrupt(false)
      setPolicyError(data.repaired ? '工具权限已修复重置为默认，损坏原文已保留。' : (data.note || ''))
    } catch (e) { setPolicyError(e instanceof Error ? e.message : '修复失败') }
  }

  // 已知工具的策略编辑器（MCP 工具名按运行记录动态补充）。
  // 可预先禁止的面补全：内置工具全量列出（含自主生活/联网/论坛类
  // MCP 从日志补），不截断——没跑过也能先设禁止。
  const knownTools = ['life_workflow_list','life_workflow_create','life_workflow_update','life_workflow_delete','set_alarm','followup_prefs','plan_note','send_group_message',
    'web_search','web_read','open_web_page','get_weather','qijian_capabilities','qijian_tool_lookup','qijian_tool_describe','qijian_tool_execute',
    'autonomous_app_lock','autonomous_app_lock_status','autonomous_app_unlock',
    'chat_send_voice','chat_send_image','schedule_incoming_call','incoming_call','builtin_game_start','builtin_game_status','public_calendar','phone_widget_mount','mini_phone_desktop',
    'memory_session_start','memory_search','memory_append','memory_supersede','memory_correct','memory_cleanup','memory_unresolved','memory_thread_close',
    'worldbook_list','worldbook_read','worldbook_create','worldbook_update','worldbook_archive','worldbook_preview','context_diagnose',
    'study_room','coread_shelf','coread_read','coread_progress','coread_annotate','coread_review',
    'sugar_jar','candy_cabinet','candy_jar','candy_collect','candy_piece','candy_random','private_album',
    'phone_files_list','phone_file_read','phone_file_create','phone_file_replace',
    'workspace_list','workspace_read','workspace_search','workspace_write','workspace_replace','workspace_delete','workspace_git','workspace_git_commit','workspace_exec',
    'theme_pack_list','theme_pack_apply','theme_pack_save']
  for (const log of logs) if (log.toolName && !knownTools.includes(log.toolName)) knownTools.push(log.toolName)
  const policyTools = [...new Set([...knownTools, ...mcpPolicyTools.map(r => r.key), ...Object.keys(policies)])]
  const policyLabelOf = (tool: string) => mcpPolicyTools.find(r => r.key === tool)?.label || tool

  const counts = { active: 0, succeeded: 0, failed: 0, timedOut: 0 }
  for (const log of logs) {
    if (ACTIVE_STATUSES.includes(log.status)) counts.active++
    else if (log.status === 'succeeded') counts.succeeded++
    else if (log.status === 'failed' || log.status === 'cancelled') counts.failed++
    else if (log.status === 'timed_out') counts.timedOut++
  }
  const todayCount = logs.filter(l => localDayKey(l.startedAt) === today).length

  const chipRow = (label: string, value: string, setValue: (v: string) => void, options: { key: string; text: string }[]) =>
    <SoftSelect ariaLabel={label} value={value} onChange={setValue} options={options.map(o=>({value:o.key,label:o.text}))}/>

  return <section className="tool-dashboard">
    <header className="tool-dash-heading">
      <div><h3>工具调用看板{personLabel ? ' · ' + personLabel : ''}</h3></div>
      <label className="tool-dash-auto settings-form-switch"><input type="checkbox" checked={auto} onChange={e => setAuto(e.target.checked)}/> 自动刷新</label>
    </header>
    <div className="tool-dash-stats">
      <div><small>当前筛选</small><b>{logs.length}</b></div>
      <div className="stat-running"><small>进行中</small><b>{counts.active}</b></div>
      <div className="stat-success"><small>成功</small><b>{counts.succeeded}</b></div>
      <div className="stat-error"><small>失败/取消</small><b>{counts.failed}</b></div>
      <div className="stat-error"><small>超时</small><b>{counts.timedOut}</b></div>
      <div><small>今日调用</small><b>{todayCount}</b></div>
    </div>


    {/* ── 工具权限策略 ── */}
    <details className="tool-dash-policies" aria-label="工具权限策略"><summary><span className="qj-disclosure-label">工具权限</span><QjChevron/></summary>
      {policyError && <p className="tool-dash-error" role="alert">{policyError}</p>}
      {mcpPolicyError && <p className="tool-dash-error" role="alert">{mcpPolicyError}</p>}
      {policyCorrupt && <button type="button" className="tool-dash-chip" onClick={() => void handlePolicyRepair()}>修复工具权限（保留原文后重置）</button>}
      <ul className="tool-dash-policy-list">{policyTools.map(tool => {
        const mode = policies[tool] || 'auto'
        return <li className="tool-dash-policy" key={tool}>
          <div className="tool-dash-policy-name"><code>{policyLabelOf(tool)}</code><small>{tool.startsWith('mcp:')?'MCP 工具，可预先禁止；只禁这个服务的这个工具。':toolPurpose(tool)||'扩展工具，按当前权限策略执行。'}</small></div>
          <div className="tool-dash-chip-row" role="group" aria-label={tool + ' 的权限设置'}>
            {POLICY_MODES.map(m =>
              <button type="button" key={m} className={'tool-dash-chip' + (mode === m ? ' active' : '')}
                aria-pressed={mode === m} onClick={() => void handlePolicyChange(tool, m)}>{policyLabel(m)}</button>)}
          </div>
        </li>
      })}</ul>
    </details>
    <details className="settings-form-details"><summary><span className="qj-disclosure-label">调用日志</span><QjChevron/></summary>
    <div className="tool-dash-filters">
      {chipRow('工具类型筛选', source, setSource, [{ key: '全部', text: '全部类型' }, { key: 'mcp', text: 'MCP' }, { key: 'worldbook', text: '世界书' }, { key: 'ledger', text: '记账' }, { key: 'workflow', text: '定时任务' }, { key: 'memory', text: '记忆' }, { key: 'workspace', text: '工作区' }, { key: 'widget', text: '小组件' }, { key: 'web', text: '联网' }])}
      {chipRow('状态筛选', status, setStatus, STATUS_FILTERS)}
    </div>
    {error && <p className="tool-dash-error" role="alert" aria-live="polite">{error}</p>}
    {loading ? <div className="tool-dash-skeletons" aria-label="正在读取调用记录"><div className="tool-dash-skeleton"><i/><i/><i/></div><div className="tool-dash-skeleton"><i/><i/><i/></div><div className="tool-dash-skeleton"><i/><i/><i/></div></div>
      : logs.length === 0 ? <div className="tool-dash-empty"><IconActivity size={24}/><b>还没有符合条件的调用记录</b><small>工具调用后显示在这里。</small></div>
      : <><ul className="tool-dash-list">{(showAllLogs ? logs : logs.slice(0, 50)).map(log => {
        const open = expanded.includes(log.id)
        // CSS 只有 running/success/error 三组配色，新状态归并到最近的一组。
        const cssStatus = ACTIVE_STATUSES.includes(log.status) ? 'running' : log.status === 'succeeded' ? 'success' : 'error'
        const isActive = ACTIVE_STATUSES.includes(log.status)
        return <li className={'tool-dash-item status-' + cssStatus} key={log.id}>
          <div className="tool-dash-item-top">
            <span className={'tool-dash-badge ' + cssStatus}>{STATUS_LABEL[log.status] || log.status}</span>
            <b className="tool-dash-person">{personLabel || log.person}</b>
            <span className="tool-dash-source">{SOURCE_LABEL[log.source] || log.source}</span>
            <code className="tool-dash-name" title={log.serverName ? log.serverName + ' / ' + log.toolName : log.toolName}>{log.serverName ? log.serverName + ' / ' + log.toolName : log.toolName}</code>
          </div>
          <div className="tool-dash-item-meta">
            <span>{formatTime(log.startedAt)}</span>
            <span>{formatDuration(log.durationMs, log.status)}</span>
            {log.errorCode && <span className="tool-dash-error-code">{log.errorCode}</span>}
          </div>
          <p className="tool-dash-args">参数：{brief(log.arguments)}</p>
          {!isActive && <p className={'tool-dash-result' + (log.status === 'failed' || log.status === 'timed_out' ? ' is-error' : '')}>结果：{log.errorMessage ? log.errorMessage : brief(log.resultSummary)}</p>}
          <button type="button" className="tool-dash-expand" aria-expanded={open} onClick={() => setExpanded(old => open ? old.filter(x => x !== log.id) : [...old, log.id])}><>{open?'收起详情':'展开详情'}<QjChevron open={open}/></></button>
          {open && <pre className="tool-dash-detail">{JSON.stringify({ 参数: log.arguments, 结果: log.resultSummary, ...(log.errorMessage ? { 错误: log.errorMessage } : {}), ...(log.errorCode ? { 错误码: log.errorCode } : {}), 服务: log.serverName || '—', 会话: log.conversationId || '—', 开始时间: log.startedAt, 结束时间: log.finishedAt || '—' }, null, 2)}</pre>}
        </li>
      })}</ul>{logs.length > 50 && <button type="button" className="tool-dash-expand"
        onClick={() => setShowAllLogs(v => !v)}>{showAllLogs ? '收起' : '显示全部 ' + logs.length + ' 条'}<QjChevron open={showAllLogs}/></button>}</>}
    <p className="tool-dash-note">记录已脱敏；超过 10 分钟未完成会标记为失败。</p></details>

    {/* 本机 Agent 执行器仍真实存在，云端已无该入口。 */}
    {localRuns&&<details className="tool-dash-runs" aria-label="Agent 运行任务"><summary><span className="qj-disclosure-label">Agent 运行</span><small>高级</small><QjChevron/></summary>
      <div className="tool-dash-run-panel">
        <form className="tool-dash-run-input" onSubmit={event => { event.preventDefault(); void handleStartRun() }}>
          <ExpandableTextarea
            value={runPrompt}
            onChange={e => setRunPrompt(e.target.value)}
            placeholder="输入任务内容"
            rows={2}
            maxLength={20000}
            aria-label="任务内容"
          />
          <button type="submit" className="tool-dash-run-start" disabled={starting || !runPrompt.trim()}>
            {starting ? '提交中…' : '开始运行'}
          </button>
        </form>
        {startError && <p className="tool-dash-error" role="alert">{startError}</p>}
        {runsError && <p className="tool-dash-error" role="alert">{runsError}</p>}
        {runs.length === 0
          ? <p className="tool-dash-note">还没有运行记录。</p>
          : <ul className="tool-dash-run-list">{runs.map(run => <RunCard key={run.id} run={run} personLabel={personLabel} open={openRun === run.id}
              onToggle={() => setOpenRun(old => old === run.id ? null : run.id)}
              onCancel={() => void handleCancelRun(run.id)} />)}</ul>}
      </div>
    </details>}
  </section>
}

// 单个 Agent 运行卡片：状态、轮次、工具数、答案；展开后显示工具时间线。
function RunCard({ run, personLabel, open, onToggle, onCancel }: {
  run: AgentRun; personLabel?: string; open: boolean; onToggle: () => void; onCancel: () => void
}) {
  const { logs, loading } = useAgentRunDetail(open ? run.id : null)
  const active = isRunActive(run.status)
  const cssStatus = active ? 'running' : run.status === 'succeeded' ? 'success' : 'error'
  const usage = (run.usage || {}) as typeof run.usage & { rounds?: unknown[] }
  const roundCount = typeof run.rounds === 'number' ? run.rounds
    : Array.isArray(usage.rounds) ? usage.rounds.length : 0
  return <li className={'tool-dash-item status-' + cssStatus + ' tool-run-card'}>
    <div className="tool-dash-item-top">
      <span className={'tool-dash-badge ' + cssStatus}>{RUN_STATUS_LABEL[run.status] || run.status}</span>
      <b className="tool-dash-person">{personLabel || run.assistantId}</b>
      <span className="tool-dash-source">{RUN_SOURCE_LABEL[run.source] || run.source}</span>
      <span className="tool-dash-run-rounds">第 {run.rounds} 轮 · {run.toolCalls} 次工具</span>
      {active && <button type="button" className="tool-dash-run-cancel" onClick={onCancel}>取消</button>}
    </div>
    <p className="tool-dash-args">任务：{run.prompt}</p>
    {run.status === 'failed' && run.errorMessage && <p className="tool-dash-result is-error">{run.errorCode ? `[${run.errorCode}] ` : ''}{run.errorMessage}</p>}
    {run.status === 'succeeded' && run.answer && <p className="tool-dash-result">回答：{run.answer}</p>}
    <div className="tool-dash-item-meta">
      <span>{formatTime(run.createdAt)}</span>
      {run.model && <span>{run.model}</span>}
      {roundCount ? <span>{roundCount} 轮 · {usage.promptTokens !== undefined || usage.completionTokens !== undefined
        ? (usage.promptTokens ?? '未上报') + '+' + (usage.completionTokens ?? '未上报') + ' tokens'
        : 'Token 未上报'}</span> : null}
      {run.finishedAt && <span>耗时 {formatDuration(Date.parse(run.finishedAt) - Date.parse(run.createdAt))}</span>}
    </div>
    <button type="button" className="tool-dash-expand" aria-expanded={open} onClick={onToggle}><>{open?'收起详情':'展开详情'}<QjChevron open={open}/></></button>
    {open && <div className="tool-dash-run-detail">
      {loading && <p className="tool-dash-note">正在读取工具时间线…</p>}
      {!loading && logs.length === 0 && <p className="tool-dash-note">这次运行没有调用工具（模型直接回答）。</p>}
      {logs.length > 0 && <ol className="tool-dash-run-timeline">{logs.slice().reverse().map(log =>
        <li key={log.id} className={'is-' + (ACTIVE_STATUSES.includes(log.status) ? 'running' : log.status === 'succeeded' ? 'success' : 'error')}>
          <span className="tool-dash-badge running" data-status={log.status}>{STATUS_LABEL[log.status as ToolLogStatus] || log.status}</span>
          <code>{log.serverName ? log.serverName + ' / ' + log.toolName : log.toolName}</code>
          <span className="tool-dash-run-timeline-meta">{formatDuration(log.durationMs, log.status)}</span>
          <p className="tool-dash-args">参数：{brief(log.arguments)}</p>
          {!ACTIVE_STATUSES.includes(log.status) && <p className={'tool-dash-result' + (log.status === 'failed' || log.status === 'timed_out' ? ' is-error' : '')}>{log.errorMessage || brief(log.resultSummary)}</p>}
        </li>)}</ol>}
    </div>}
  </li>
}
