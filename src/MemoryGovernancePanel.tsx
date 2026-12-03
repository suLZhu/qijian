import { confirmDialog } from './uiDialog'
import { MemorySourceDetails } from './MemorySourceDetails'
import type { MemorySourceConversation } from './memorySource.mjs'
import { isLocalMode } from './apiBase.mjs'
// 记忆治理面板：助手提议的记忆先进候选区，用户确认后才生效；拒绝会留墓碑，
// 同样的内容不会再被提议。工具调用看板和「记忆面板」共用这一份实现。
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { SoftSelect } from './SoftSelect'
import {
  useMemoryRecords, transitionMemoryRecord, createMemoryRecord, pinMemoryRecord, changeMemoryTrash,
  LIFECYCLE_LABEL, SCOPE_LABEL, type MemoryLifecycle, type MemoryRecord,
} from './memoryGovernance'
import { MemoryViewSwitcher, MemoryVisualizer, type MemoryView } from './memoryViews'
import { MEMORY_VIEW_KEY, normalizeMemoryView } from './memoryVisuals.mjs'
import { IconChevronRight, IconMore, IconRefresh, IconShare } from './icons'
import { EMOTION_TAGS, type EmotionTag } from './emotionState.mjs'
import { pushBackHandler } from './backStack.mjs'
import './MemoryPanel.css'

const CATEGORIES = ['人物关系', '经历事件', '偏好习惯', '项目进度', '相处潜规则', '其他']

function formatWhen(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return '时间无效'
  return date.toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false })
}

const emotionOptions = [
  { value: '', label: '全部' },
  ...EMOTION_TAGS.map(tag => ({ value: tag, label: tag })),
]
const shortLifecycle: Record<MemoryLifecycle, string> = {
  candidate: '候选', active: '已生效', archived: '已归档', rejected: '已拒绝',
}
type MemoryAction = { label: string; run: () => void; danger?: boolean }

function MemoryActionMenu({ title, actions, busy }: { title: string; actions: MemoryAction[]; busy: boolean }) {
  const [open, setOpen] = useState(false)
  const [up, setUp] = useState(false)
  const host = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const closeAndFocus = () => { setOpen(false); trigger.current?.focus() }
    const unregister = pushBackHandler(() => { closeAndFocus(); return true })
    const onOutside = (event: PointerEvent) => {
      if (!host.current?.contains(event.target as Node)) setOpen(false)
    }
    const onEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      closeAndFocus()
    }
    document.addEventListener('pointerdown', onOutside)
    // Close just this layer rather than also triggering a screen back action.
    host.current?.addEventListener('keydown', onEscape)
    const node = host.current
    menu.current?.querySelector<HTMLButtonElement>('[role=menuitem]:not(:disabled)')?.focus({ preventScroll: true })
    return () => {
      unregister()
      document.removeEventListener('pointerdown', onOutside)
      node?.removeEventListener('keydown', onEscape)
    }
  }, [open])

  return <div className="memory-record-action" ref={host}
    onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false) }}>
    <button ref={trigger} className="memory-record-more" type="button" disabled={busy}
      aria-label={'记忆操作：' + title} aria-haspopup="menu" aria-expanded={open}
      onClick={() => {
        const box = trigger.current?.getBoundingClientRect()
        if (!open && box) {
          const main = trigger.current?.closest('.qj-main')?.getBoundingClientRect()
          const bottom = Math.min(window.innerHeight, main?.bottom ?? window.innerHeight)
          const top = Math.max(0, main?.top ?? 0)
          setUp(bottom - box.bottom < actions.length * 34 + 8 && box.top - top > bottom - box.bottom)
        }
        setOpen(!open)
      }}><IconMore size={17}/></button>
    {open && <div className={'memory-record-menu' + (up ? ' opens-up' : '')}
      ref={menu} role="menu" aria-label={'记忆操作：' + title}
      onKeyDown={event => {
        if (!['ArrowUp','ArrowDown','Home','End'].includes(event.key)) return
        const items = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role=menuitem]:not(:disabled)'))
        if (!items.length) return
        event.preventDefault()
        const i = items.indexOf(document.activeElement as HTMLButtonElement)
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
          : event.key === 'ArrowDown' ? (i + 1) % items.length : i <= 0 ? items.length - 1 : i - 1
        items[next]?.focus()
      }}>
      {actions.map(action => <button key={action.label} type="button" role="menuitem"
        className={action.danger ? 'is-danger' : undefined} disabled={busy}
        onClick={() => { setOpen(false); trigger.current?.focus({ preventScroll: true }); action.run() }}>{action.label}</button>)}
    </div>}
  </div>
}

function MemoryRecordRow({ record, busy, actions, renderDetails }: {
  record: MemoryRecord; busy: boolean; actions: MemoryAction[]; renderDetails: () => ReactNode
}) {
  const [expanded, setExpanded] = useState(false)
  const title = record.title || '未命名记忆'
  const label = record.deletedAt ? '回收站' : shortLifecycle[record.lifecycle]
  const hint = record.summary?.trim() || record.content?.trim() || ''
  return <li className="memory-record-row">
    <details className="memory-record-details" onToggle={event => setExpanded(event.currentTarget.open)}>
      <summary className="memory-record-summary">
        <span className="memory-record-status" title={record.deletedAt ? '回收站' : LIFECYCLE_LABEL[record.lifecycle]}>{label}</span>
        <span className="memory-record-summary-text">
          <b>{title}</b>
          {hint && <small>{hint}</small>}
        </span>
        <IconChevronRight size={14} className="memory-record-caret"/>
      </summary>
      {expanded && <div className="memory-record-expanded">
        <div className="tool-dash-item-meta">{SCOPE_LABEL[record.scope]} · {record.category} · {record.createdBy === 'model' ? '助手提议' : '手动记录'}</div>
        <p className="memory-record-content">{record.content}</p>
        {record.keywords && <small>关键词：{record.keywords}</small>}
        <small>被召回 {record.recallCount} 次 · 更新于 {formatWhen(record.updatedAt)}</small>
        {renderDetails()}
      </div>}
    </details>
    {actions.length > 0 && <MemoryActionMenu title={title} actions={actions} busy={busy}/>}
  </li>
}

export function MemoryGovernancePanel({ person, onJumpToSource, hint, showViews = true, onTidy, sourceConversations, autoRules }: {
  person: string
  onJumpToSource?: (conversationId: string, messageId?: string) => void
  hint?: string
  autoRules?: ReactNode
  showViews?: boolean
  sourceConversations?: MemorySourceConversation[]
  onTidy?: (records: MemoryRecord[]) => Promise<{ created: number; archived: number; scanned: number }>
}) {
  const { records, error, refresh } = useMemoryRecords(person)
  const [filter, setFilter] = useState<'全部' | 'trash' | MemoryLifecycle>('全部')
  const [emotion, setEmotion] = useState<EmotionTag | ''>('')
  const [busy, setBusy] = useState('')
  const [tidying, setTidying] = useState(false)
  const [actionError, setActionError] = useState('')
  const [notice, setNotice] = useState('')
  const [draft, setDraft] = useState({ title: '', content: '', keywords: '', category: '其他' })
  const [creating, setCreating] = useState(false)
  // 首次进入显示折叠列表；已选择的可视化视图仍会保存。
  const [view, setView] = useState<MemoryView>(() => {
    try { return normalizeMemoryView(localStorage.getItem(MEMORY_VIEW_KEY) || 'list') } catch { return 'list' }
  })
  const changeView = (next: MemoryView) => {
    setView(next)
    try { localStorage.setItem(MEMORY_VIEW_KEY, next) } catch { /* 私密模式忽略 */ }
  }

  async function transition(record: MemoryRecord, lifecycle: MemoryLifecycle): Promise<boolean> {
    if (busy) return false
    setBusy(record.id + ':' + lifecycle)
    setActionError('')
    setNotice('')
    try {
      await transitionMemoryRecord(record.id, lifecycle, record.person)
      setNotice(`「${record.title}」${lifecycle === 'active' ? '已生效' : lifecycle === 'rejected' ? '已拒绝（保留墓碑，不会再次提议）' : '已归档'}。`)
      await refresh()
      return true
    } catch (e) { setActionError(e instanceof Error ? e.message : '记忆状态变更失败'); return false }
    finally { setBusy('') }
  }

  async function togglePin(record: MemoryRecord) {
    if (busy) return
    setBusy(record.id + ':pin')
    setActionError('')
    try {
      await pinMemoryRecord(record, record.activityTier !== 'pinned')
      await refresh()
    } catch (e) { setActionError(e instanceof Error ? e.message : '修改置顶失败') }
    finally { setBusy('') }
  }

  async function trash(record: MemoryRecord, action: 'trash' | 'restore' | 'destroy') {
    if (busy) return
    if (action === 'destroy' && !(await confirmDialog({title:'永久销毁记忆',message:'销毁「'+record.title+'」及其历史轨迹？此操作无法撤销。旧库和此前导出的备份仍可能保留副本。',confirmLabel:'永久销毁',danger:true}))) return
    setBusy(record.id)
    setActionError('')
    try { await changeMemoryTrash(record, action); await refresh() }
    catch (e) { setActionError(e instanceof Error ? e.message : '更新回收站失败') }
    finally { setBusy('') }
  }

  function sourceDetails(record: MemoryRecord, includeActions = true) {
    return <>
      {record.activityTier && <small className="tool-dash-note">{record.activityTier === 'pinned' ? '常驻' : record.activityTier === 'hot' ? '活跃' : '归档'} · 唤醒 {record.wakeCount || 0} 次</small>}
      {sourceConversations && <MemorySourceDetails key={record.id} record={record} person={person} conversations={sourceConversations}/>}
      {!!record.history?.length && <details><summary>历史轨迹（{record.history.length}）</summary>
        <ol>{record.history.map((revision,index)=><li key={index}><time>{formatWhen(revision.changedAt)}</time> {revision.state.title} · {revision.state.summary}</li>)}</ol>
      </details>}
      {includeActions && isLocalMode() && !record.deletedAt && <button type="button" className="tool-dash-chip" disabled={!!busy} onClick={()=>void trash(record,'trash')}>移到回收站</button>}
      {includeActions && isLocalMode() && !record.deletedAt && record.lifecycle === 'active' && <button type="button" className="tool-dash-chip" disabled={!!busy} onClick={() => void togglePin(record)}>{record.activityTier === 'pinned' ? '取消常驻' : '设为常驻'}</button>}
    </>
  }

  function recordActions(record: MemoryRecord): MemoryAction[] {
    if (record.deletedAt) return [
      { label: '保留并恢复', run: () => void trash(record, 'restore') },
      { label: '永久销毁', danger: true, run: () => void trash(record, 'destroy') },
    ]
    const actions: MemoryAction[] = []
    if (record.lifecycle === 'candidate') {
      actions.push({ label: '确认生效', run: () => void transition(record, 'active') })
    } else if (record.lifecycle === 'active') {
      if (isLocalMode()) actions.push({ label: record.activityTier === 'pinned' ? '取消常驻' : '设为常驻', run: () => void togglePin(record) })
      actions.push({ label: '归档', run: () => void transition(record, 'archived') })
    } else {
      actions.push({ label: '恢复生效', run: () => void transition(record, 'active') })
    }
    if (record.lifecycle === 'candidate' || record.lifecycle === 'active') {
      actions.push({ label: '拒绝', danger: true, run: () => void transition(record, 'rejected') })
    }
    if (isLocalMode()) actions.push({ label: '移到回收站', danger: true, run: () => void trash(record, 'trash') })
    return actions
  }

  async function tidy() {
    if (!onTidy || tidying) return
    setTidying(true); setActionError(''); setNotice('')
    try {
      const result = await onTidy(records.filter(record=>!record.deletedAt))
      setNotice(result.scanned === 0
        ? '还没有可整理的记忆。'
        : `AI 整理完成：看了 ${result.scanned} 条，合并/改写后新增 ${result.created} 条，归档 ${result.archived} 条。`)
      await refresh()
    } catch (e) { setActionError(e instanceof Error ? e.message : 'AI 整理失败') }
    finally { setTidying(false) }
  }

  async function create(e: React.FormEvent) {
    e.preventDefault()
    if (creating) return
    setActionError('')
    setNotice('')
    setCreating(true)
    try {
      const result = await createMemoryRecord(person, draft)
      setNotice(result.duplicate ? '相同内容的记忆已存在，未重复创建。' : '已保存并直接生效（你亲手记录的不需要审批）。')
      setDraft({ title: '', content: '', keywords: '', category: '其他' })
      await refresh()
    } catch (err) { setActionError(err instanceof Error ? err.message : '保存记忆失败') }
    finally { setCreating(false) }
  }

  const statusOptions: { key: '全部' | 'trash' | MemoryLifecycle; text: string }[] = [
    { key: '全部', text: '全部' }, { key: 'candidate', text: '候选' }, { key: 'active', text: '已生效' },
    { key: 'archived', text: '已归档' }, { key: 'rejected', text: '已拒绝' },
  ]
  if (isLocalMode()) statusOptions.push({key:'trash',text:'回收站'})
  const list = !showViews || view === 'list' || filter === 'trash'
  const emotionEnabled = showViews && list && filter !== 'trash'
  const visible = records.filter(record => {
    if (filter === 'trash') return !!record.deletedAt
    if (record.deletedAt || (filter !== '全部' && record.lifecycle !== filter)) return false
    return !emotionEnabled || !emotion || record.emotion?.primaryEmotion === emotion || record.emotion?.secondaryEmotion === emotion
  })

  return <section className="tool-dash-memory" aria-label="记忆治理">
    <header className="tool-dash-runs-head">
      <div><b>记忆治理</b><small>{hint || '助手提议的记忆默认进入候选区。'}</small></div>
      <div className="tool-dash-runs-actions">
        {onTidy && records.length > 0 && <button type="button" className="tool-dash-refresh" disabled={tidying || !!busy} onClick={() => void tidy()}>{tidying ? '整理中…' : 'AI 整理'}</button>}
        <button type="button" className="tool-dash-refresh" aria-label="刷新记忆治理" onClick={() => void refresh()}><IconRefresh size={14}/></button>
      </div>
    </header>
    {autoRules}
    {showViews && <MemoryViewSwitcher value={view} onChange={changeView}/>}
    {error && <p className="tool-dash-error" role="alert">{error}</p>}
    {actionError && <p className="tool-dash-error" role="alert">{actionError}</p>}
    {notice && <p className="tool-dash-note" role="status">{notice}</p>}
    <div className="tool-dash-chip-row" role="group" aria-label="记忆状态筛选">
      {statusOptions.map(option => <button type="button" key={option.key}
        className={'tool-dash-chip' + (filter === option.key ? ' active' : '')}
        aria-pressed={filter === option.key} onClick={() => setFilter(option.key)}>{option.text}</button>)}
    </div>
    {emotionEnabled && <div className="memory-record-filters">
      <b>记忆长河</b>
      <div className="memory-record-emotion">
        <span>情绪：</span>
        <SoftSelect className="memory-record-emotion-select" ariaLabel="记忆情绪筛选" value={emotion} options={emotionOptions}
          onChange={value => setEmotion(value as EmotionTag | '')}/>
      </div>
    </div>}
    {records.length === 0
      ? <p className="tool-dash-note">还没有记忆记录。</p>
      : visible.length === 0
      ? <p className="memory-view-empty">这个筛选下还没有记忆。</p>
      : !list
      ? <MemoryVisualizer view={view as Exclude<MemoryView, 'list'>} records={visible} onTransition={transition} renderDetails={sourceDetails}/>
      : <ul className="memory-record-list">{visible.map(record =>
        <MemoryRecordRow key={person + ':' + record.id} record={record} busy={!!busy} actions={recordActions(record)} renderDetails={() => <>
          {sourceDetails(record, false)}
          {!record.deletedAt && record.sourceConversationId && onJumpToSource && <button type="button" className="tool-dash-jump"
            onClick={() => onJumpToSource(record.sourceConversationId, record.sourceMessageIds?.[0])}>跳回来源会话 <IconShare className="ui-icon-inline" size={13}/></button>}
        </>}/>)}</ul>}
    <details className="memory-create-fold">
      <summary>手动新增记忆（直接生效）</summary>
    <form className="tool-dash-memory-create" onSubmit={e => void create(e)}>
      <input required maxLength={120} value={draft.title} onChange={e => setDraft(old => ({ ...old, title: e.target.value }))} placeholder="输入记忆标题" aria-label="记忆标题" />
      <textarea required rows={2} maxLength={4000} value={draft.content} onChange={e => setDraft(old => ({ ...old, content: e.target.value }))} placeholder="输入记忆内容" aria-label="记忆内容" />
      <div className="tool-dash-memory-create-row">
        <input value={draft.keywords} onChange={e => setDraft(old => ({ ...old, keywords: e.target.value }))} placeholder="召回关键词，逗号分隔" aria-label="召回关键词" />
        <SoftSelect ariaLabel="分类" value={draft.category} onChange={value => setDraft(old => ({ ...old, category: value }))} options={CATEGORIES.map(category => ({ value: category, label: category }))}/>
        <button type="submit" disabled={creating || !draft.title.trim() || !draft.content.trim()}>{creating ? '保存中…' : '保存记忆'}</button>
      </div>
    </form>
    </details>
  </section>
}
