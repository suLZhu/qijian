import {ExpandableTextarea} from './ExpandableTextarea'
import { FixedMemoryPanel } from './FixedMemoryPanel'
import { DreamPanel } from './DreamPanel'
import type { MemorySourceConversation } from './memorySource.mjs'
// 记忆面板：自动整理策略 + 待整理进度 + 候选/生效记忆的确认。
//
// 把原先埋在「工具调用看板」里的记忆治理搬到助手自己的长期记忆入口，
// 并接上服务端每 5 分钟一次的自动整理：这里只负责展示和手动触发，
// 「要不要整理」由服务端规则决定，避免模型自己决定何时记忆。
import { useCallback, useEffect, useId, useRef, useState } from 'react'
import './ToolDashboard.css'
import './MemoryPanel.css'
import { isLocalMode } from './apiBase.mjs'
import { SoftSelect } from './SoftSelect'
import { MemoryGovernancePanel } from './MemoryGovernancePanel'
import { RichText } from './RichText'
import { IconChevronRight } from './icons'
import longTermMemoryGuide from './longTermMemoryGuide.md?raw'
import { saveAutoOrganize, runAutoOrganize, useAutoOrganize, type AutoOrganizeStatus } from './memoryGovernance'
import { localTrigger, pendingStats, readLocalAuto, writeLocalAuto, type LocalAuto, type LocalOrganizeResult } from './memoryLocalOrganize.mjs'
import { readMemoryModels, writeMemoryModels } from './memoryModels.mjs'

const RUN_STATUS_TEXT: Record<string, string> = {
  running: '进行中', succeeded: '已完成', failed: '失败', cancelled: '已取消', timed_out: '超时',
}

function formatWhen(iso: string | null | undefined): string {
  if (!iso) return '还没整理过'
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return '时间无效'
  return date.toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false })
}

// 三个阈值是「或」关系：说清楚还差什么，而不是假装要同时满足。
function pendingText(status: AutoOrganizeStatus): string {
  if (!status.enabled) return '自动整理已关闭，仍可手动整理。'
  if (status.runningRunId) return '正在整理，完成后会更新记忆列表。'
  if (status.triggerReason === 'messages' || status.triggerReason === 'chars' || status.triggerReason === 'days') {
    return '已经攒够，等下一次扫描（最多 5 分钟）就会自动整理。'
  }
  if (status.triggerReason === 'no_new_messages') return '还没有新的对话。'
  const parts: string[] = []
  if (status.pendingMessages < status.minMessages) parts.push(`${status.minMessages - status.pendingMessages} 条对话`)
  if (status.pendingChars < status.minChars) parts.push(`${status.minChars - status.pendingChars} 字`)
  if (status.daysSinceLast < status.minDays) parts.push(`${(status.minDays - status.daysSinceLast).toFixed(1)} 天`)
  return parts.length ? `再攒够任意一项就会整理：${parts.join(' / ')}` : '已经攒够，等下一次扫描。'
}

function AutoOrganizeCard({ person }: { person: string }) {
  const { status, error, loading, refresh, apply } = useAutoOrganize(person)
  // edited 为 null 时直接跟随服务端值；用户一动手就切到本地草稿，轮询不会覆盖。
  type AutoDraft = { minMessages: string; minChars: string; minDays: string; rules: string }
  const [edited, setEdited] = useState<AutoDraft | null>(null)
  const [busy, setBusy] = useState('')
  const [notice, setNotice] = useState('')
  const [actionError, setActionError] = useState('')
  const shown: AutoDraft = edited ?? (status
    ? { minMessages: String(status.minMessages), minChars: String(status.minChars), minDays: String(status.minDays), rules: status.rules }
    : { minMessages: '', minChars: '', minDays: '', rules: '' })
  const draftValid = [shown.minMessages, shown.minChars, shown.minDays].every(value => Number(value) >= 1)

  async function toggle() {
    if (!status || busy) return
    const next = !status.enabled
    setBusy('toggle')
    setActionError('')
    setNotice('')
    apply({ enabled: next })
    try {
      const saved = await saveAutoOrganize(person, { enabled: next })
      apply({ enabled: saved.enabled })
      setNotice(next ? '已开启自动整理。' : '已关闭自动整理。')
      await refresh()
    } catch (e) {
      apply({ enabled: status.enabled })
      setActionError(e instanceof Error ? e.message : '开关保存失败')
    } finally { setBusy('') }
  }

  async function save() {
    if (!draftValid || busy) return
    setBusy('save')
    setActionError('')
    setNotice('')
    try {
      const saved = await saveAutoOrganize(person, {
        minMessages: Math.round(Number(shown.minMessages)),
        minChars: Math.round(Number(shown.minChars)),
        minDays: Math.round(Number(shown.minDays)),
        rules: shown.rules,
      })
      apply({ minMessages: saved.minMessages, minChars: saved.minChars, minDays: saved.minDays, rules: saved.rules, lastRunAt: saved.lastRunAt })
      setEdited(null)
      setNotice('策略已保存，下一次扫描按新阈值判断。')
      await refresh()
    } catch (e) { setActionError(e instanceof Error ? e.message : '策略保存失败') }
    finally { setBusy('') }
  }

  async function run() {
    if (busy) return
    setBusy('run')
    setActionError('')
    setNotice('')
    try {
      const result = await runAutoOrganize(person)
      setNotice(result.runId ? `已开始整理：${result.messages ?? 0} 条对话、${result.chars ?? 0} 字。`
        : `已完成维护：合并 ${result.maintenance?.merged ?? 0} 条、归档 ${result.maintenance?.archived ?? 0} 条。`)
      await refresh()
    } catch (e) { setActionError(e instanceof Error ? e.message : '整理启动失败') }
    finally { setBusy('') }
  }

  if (loading && !status) return <section className="memory-auto" aria-label="自动整理"><p className="tool-dash-note">正在读取自动整理状态…</p></section>
  if (!status) return <section className="memory-auto" aria-label="自动整理">
    <p className="tool-dash-error" role="alert">{error || '自动整理状态不可用'}</p>
  </section>

  const last = status.lastRun
  return <section className="memory-auto" aria-label="自动整理">
    <div className="memory-auto-head">
      <div>
        <b>自动整理</b>
        <small>每 5 分钟检查一次，满足任一条件时整理。</small>
      </div>
      <label className="memory-auto-switch">
        <span className="memory-auto-state">{status.enabled ? '已开启' : '已关闭'}</span>
        <input type="checkbox" checked={status.enabled} disabled={!!busy} onChange={() => void toggle()} aria-label="自动整理开关" />

      </label>
    </div>

    {error && <p className="tool-dash-error" role="alert">{error}</p>}
    {actionError && <p className="tool-dash-error" role="alert">{actionError}</p>}
    {notice && <p className="tool-dash-note" role="status">{notice}</p>}

    <details className="memory-auto-custom"><summary>调整触发条件</summary>
    <div className="memory-auto-fields memory-thresholds">
      <label className="memory-auto-field">轮数
        <input type="number" inputMode="numeric" min={2} max={500} value={shown.minMessages} disabled={!!busy}
          onChange={e => setEdited({ ...shown, minMessages: e.target.value })} aria-label="最少对话轮数" />
      </label>
      <label className="memory-auto-field">字数
        <input type="number" inputMode="numeric" min={200} max={200000} value={shown.minChars} disabled={!!busy}
          onChange={e => setEdited({ ...shown, minChars: e.target.value })} aria-label="最少字数" />
      </label>
      <label className="memory-auto-field">天数
        <input type="number" inputMode="numeric" min={1} max={365} value={shown.minDays} disabled={!!busy}
          onChange={e => setEdited({ ...shown, minDays: e.target.value })} aria-label="最少天数" />
      </label>
    </div>

    <div className="memory-auto-rules"><ExpandableTextarea fieldLabel="整理规则（可选）" rows={2} maxLength={500} value={shown.rules} disabled={!!busy}
        onChange={e => setEdited({ ...shown, rules: e.target.value })}
        placeholder="例如：优先记录约定和偏好" />
      <span>{shown.rules.length}/500</span>
    </div>

    <div className="memory-auto-actions">
      <button type="button" onClick={() => void save()} disabled={!edited || !draftValid || !!busy}>{busy === 'save' ? '保存中…' : '保存策略'}</button>
    </div>
    </details>

    <div className="memory-auto-status">
      <b>待整理 {status.pendingMessages} 条 · {status.pendingChars} 字</b>
      <small>{pendingText(status)}</small>
      {last && <small>上次整理：{formatWhen(last.finishedAt || status.lastRunAt)} · {RUN_STATUS_TEXT[last.status] || last.status}{last.error ? '（' + last.error + '）' : ''}</small>}
      {!last && <small>还没有自动整理过。</small>}
    </div>

    <div className="memory-auto-actions">
      <button type="button" className="memory-auto-run" onClick={() => void run()} disabled={!!busy || !!status.runningRunId}>
        {busy === 'run' ? '启动中…' : status.runningRunId ? '整理中…' : '立即整理'}
      </button>
    </div>
  </section>
}

// 记忆专用模型：整理模型 / 向量模型各一个槽位，和聊天模型解耦。
// 留空分别表示「跟随聊天模型」和「不做向量检索（退回关键词）」。
function MemoryModelCard({ person, options }: { person: string; options: { vendorId: string; model: string; label: string }[] }) {
  const [models, setModels] = useState(() => readMemoryModels(person))
  const [notice, setNotice] = useState('')
  const encode = (slot: { vendorId: string; model: string }) => (slot.model ? slot.vendorId + '::' + slot.model : '')
  const decode = (value: string) => {
    const [vendorId, model] = String(value || '').split('::')
    return { vendorId: vendorId || '', model: model || '' }
  }
  const picks = options.map(option => ({ value: option.vendorId + '::' + option.model, label: option.label }))
  return <section className="memory-auto memory-models" aria-label="记忆模型">
    <div className="memory-auto-head">
      <div>
        <b>记忆模型</b>
        <small>整理默认跟随聊天模型；未选向量模型时使用关键词检索。</small>
      </div>
    </div>
    {notice && <p className="tool-dash-note" role="status">{notice}</p>}
    <div className="memory-auto-fields memory-model-fields">
      <label className="memory-auto-field">整理模型
        <SoftSelect ariaLabel="整理模型" value={encode(models.organize)} onChange={value => setModels(old => ({ ...old, organize: decode(value) }))} options={[{ value: '', label: '跟随聊天模型' }, ...picks]} />
        <span>整理对话、生成记忆条目用</span>
      </label>
    </div>
    <div className="memory-auto-fields memory-model-fields">
      <label className="memory-auto-field">向量模型
        <SoftSelect ariaLabel="向量模型" value={encode(models.embed)} onChange={value => setModels(old => ({ ...old, embed: decode(value) }))} options={[{ value: '', label: '不使用向量' }, ...picks]} />
        <span>用于按语义检索记忆</span>
      </label>
    </div>
    <div className="memory-auto-actions">
      <button type="button" onClick={() => { writeMemoryModels(models,person); setNotice('记忆模型已保存。') }}>保存模型设置</button>
    </div>
    <p className="tool-dash-note">需添加支持 <code>/v1/embeddings</code> 的模型；不支持时使用关键词匹配。</p>
  </section>
}

// 本地模式的自动整理：没有服务器，就在这台设备上用当前模型跑一次。
// 调度在应用活动时由 App 统一执行，面板只读进度并提供手动入口。
function LocalAutoCard({ person, personMessages, onRun }: {
  person: string
  personMessages: unknown[]
  onRun?: (cfg: LocalAuto) => Promise<LocalOrganizeResult>
}) {
  const [cfg, setCfg] = useState<LocalAuto>(() => readLocalAuto(person))
  const [busy, setBusy] = useState('')
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const stats = pendingStats(personMessages, cfg.lastRunAt)
  const trigger = localTrigger(cfg, stats)
  const patch = (next: Partial<LocalAuto>) => setCfg(old => ({ ...old, ...next }))

  const run = useCallback(async (current: LocalAuto) => {
    if (!onRun || busy) return
    setBusy('run'); setError(''); setNotice('')
    try {
      const {autoConfirm,autoMerge,archiveAfterDays}=readLocalAuto(person)
      const result = await onRun({...current,autoConfirm,autoMerge,archiveAfterDays})
      setCfg(readLocalAuto(person))
      const summary=result.scanned === 0 ? '上次整理之后没有新的对话。'
        : `看了 ${result.scanned} 条对话，新增 ${result.created} 条记忆${result.duplicate ? `（${result.duplicate} 条重复已跳过）` : ''}。`
      const maintained=[result.merged&&`合并 ${result.merged} 条`,result.archived&&`归档 ${result.archived} 条`].filter(Boolean).join('，')
      setNotice(maintained ? summary+maintained+'。' : summary)
    } catch (e) { setError(e instanceof Error ? e.message : '整理失败') }
    finally { setBusy('') }
  }, [onRun, busy, person])

  useEffect(()=>{
    let latest=readLocalAuto(person).lastRun?.finishedAt
    const timer=window.setInterval(()=>{
      const next=readLocalAuto(person)
      if(next.lastRun?.finishedAt!==latest){
        latest=next.lastRun?.finishedAt
        setCfg(old=>({...old,lastRunAt:next.lastRunAt,lastRun:next.lastRun}))
      }
    },2000)
    return ()=>window.clearInterval(timer)
  },[person])

  const pending = trigger === 'disabled' ? '自动整理已关闭，仍可手动整理。'
    : busy === 'run' ? '正在整理，稍等…'
    : trigger === 'no_new_messages' ? '上次整理之后还没有新对话。'
    : trigger === 'messages' || trigger === 'chars' || trigger === 'days' ? '已达到整理条件，下次自动检查时运行。'
    : `再攒够任意一项就会整理：${Math.max(0, cfg.minMessages - stats.pendingMessages)} 条对话 / ${Math.max(0, cfg.minChars - stats.pendingChars)} 字 / ${Math.max(0, cfg.minDays - stats.daysSinceLast).toFixed(1)} 天`

  return <section className="memory-auto" aria-label="自动整理">
    <div className="memory-auto-head">
      <div>
        <b>自动整理</b>
        <small>应用运行时自动检查，不用打开本页；整理片段会发给已配置的模型。</small>
      </div>
      <label className="memory-auto-switch">
        <span className="memory-auto-state">{cfg.enabled ? '已开启' : '已关闭'}</span>
        <input type="checkbox" checked={cfg.enabled} onChange={event => { writeLocalAuto({enabled:event.target.checked},person); patch({enabled:event.target.checked}) }} aria-label="自动整理开关" />

      </label>
    </div>

    {error && <p className="tool-dash-error" role="alert">{error}</p>}
    {notice && <p className="tool-dash-note" role="status">{notice}</p>}

    <details className="memory-auto-custom"><summary>调整触发条件</summary>
    <div className="memory-auto-fields memory-thresholds">
      <label className="memory-auto-field">轮数
        <input type="number" inputMode="numeric" min={2} max={500} value={cfg.minMessages}
          onChange={e => patch({ minMessages: Math.round(Number(e.target.value)) || 0 })} aria-label="最少对话轮数" />
      </label>
      <label className="memory-auto-field">字数
        <input type="number" inputMode="numeric" min={100} max={200000} value={cfg.minChars}
          onChange={e => patch({ minChars: Math.round(Number(e.target.value)) || 0 })} aria-label="最少字数" />
      </label>
      <label className="memory-auto-field">天数
        <input type="number" inputMode="numeric" min={1} max={365} value={cfg.minDays}
          onChange={e => patch({ minDays: Math.round(Number(e.target.value)) || 0 })} aria-label="最少天数" />
      </label>
    </div>

    <div className="memory-auto-rules"><ExpandableTextarea fieldLabel="整理规则（可选）" rows={2} maxLength={500} value={cfg.rules} onChange={e => patch({ rules: e.target.value })}
        placeholder="例如：优先记录约定和偏好" />
      <span>{cfg.rules.length}/500</span>
    </div>

    <div className="memory-auto-actions">
      <button type="button" onClick={() => { writeLocalAuto({enabled:cfg.enabled,minMessages:cfg.minMessages,minChars:cfg.minChars,minDays:cfg.minDays,rules:cfg.rules},person); setCfg(readLocalAuto(person)); setNotice('策略已保存。') }}>{busy === 'save' ? '保存中…' : '保存策略'}</button>
    </div>
    </details>

    <div className="memory-auto-status">
      <b>待整理 {stats.pendingMessages} 条 · {stats.pendingChars} 字</b>
      <small>{pending}</small>
      {cfg.lastRun?.finishedAt
        ? <small>上次整理：{formatWhen(cfg.lastRun.finishedAt)}{cfg.lastRun.error ? '（' + cfg.lastRun.error + '）' : cfg.lastRun.created != null ? ` · 新增 ${cfg.lastRun.created} 条` : ''}</small>
        : <small>还没有整理过。</small>}
    </div>

    <div className="memory-auto-actions">
      <button type="button" className="memory-auto-run" onClick={() => void run(cfg)} disabled={!!busy || !onRun}>
        {busy === 'run' ? '整理中…' : '立即整理'}
      </button>
    </div>
  </section>
}

const memoryTabs = [
  ['records','记忆记录'], ['config','配置与维护'],
] as const

function MemoryConfigFold({label,children}:{label:string;children:React.ReactNode}){
  return <details className="memory-config-fold">
    <summary>{label}<IconChevronRight size={14}/></summary>
    {children}
  </details>
}

export function MemoryPanel({ person, onJumpToSource, personMessages, sourceConversations, modelOptions, onRunOrganize, onTidyMemories, onDream, canRestoreFixed }: {
  person: string
  onJumpToSource?: (conversationId: string, messageId?: string) => void
  personMessages?: unknown[]
  sourceConversations?: MemorySourceConversation[]
  modelOptions?: { vendorId: string; model: string; label: string }[]
  onRunOrganize?: (cfg: LocalAuto) => Promise<LocalOrganizeResult>
  canRestoreFixed?: () => boolean
  onDream?: () => Promise<unknown>
  onTidyMemories?: (records: unknown[]) => Promise<{ created: number; archived: number; scanned: number }>
}) {
  const [view,setView]=useState<(typeof memoryTabs)[number][0]>('records')
  const id=useId()
  const tabsRef=useRef<HTMLElement>(null)
  const local=isLocalMode()
  function select(next:typeof view){
    setView(next)
    tabsRef.current?.closest('.qj-main')?.scrollTo({top:0})
  }
  return <div className="memory-panel">
    <nav ref={tabsRef} className="qj-settings-tabs memory-tabs" role="tablist" aria-label="记忆管理分类">
      {memoryTabs.map(([key,label],index)=><button key={key} type="button" id={id+'-'+key}
        role="tab" aria-selected={view===key} aria-controls={id+'-panel'} tabIndex={view===key?0:-1}
        className={view===key?'active':''} onClick={()=>select(key)} onKeyDown={event=>{
          const delta=event.key==='ArrowRight'?1:event.key==='ArrowLeft'?-1:0
          const next=event.key==='Home'?0:event.key==='End'?memoryTabs.length-1:delta?(index+delta+memoryTabs.length)%memoryTabs.length:-1
          if(next<0)return
          event.preventDefault();select(memoryTabs[next][0]);tabsRef.current?.querySelectorAll('button')[next]?.focus()
        }}>{label}</button>)}
    </nav>
    <div id={id+'-panel'} role="tabpanel" aria-labelledby={id+'-'+view} className="memory-tab-panel">
      <MemoryGovernancePanel key={person} person={person} view={view} onJumpToSource={onJumpToSource}
        onTidy={onTidyMemories} sourceConversations={sourceConversations} maintenance={<>
          <section className="memory-config-group" aria-label="整理">
            <h3>整理</h3>
            <MemoryConfigFold label="自动整理">
              {local?<LocalAutoCard key={person} person={person} personMessages={personMessages || []} onRun={onRunOrganize}/>:<AutoOrganizeCard person={person}/>}
            </MemoryConfigFold>
            {local&&!!modelOptions?.length&&<MemoryConfigFold label="记忆模型"><MemoryModelCard person={person} options={modelOptions}/></MemoryConfigFold>}
            {local&&<MemoryConfigFold label="做梦整理"><DreamPanel key={person} person={person} conversations={sourceConversations} onRun={onDream}/></MemoryConfigFold>}
            <MemoryConfigFold label="记忆规则"><article className="memory-guide"><RichText text={longTermMemoryGuide}/></article></MemoryConfigFold>
          </section>
          {local&&canRestoreFixed&&<section className="memory-config-group" aria-label="维护">
            <h3>维护</h3>
            <MemoryConfigFold label="固定存储目录"><FixedMemoryPanel canRestore={canRestoreFixed}/></MemoryConfigFold>
          </section>}
        </>}/>
    </div>
  </div>
}
