import {changeLocalMemoryFact} from './memoryContinuity.mjs'
import {hasUnresolvedMemoryWork} from './memoryWorkState.mjs'
import {hasPrivateMemorySource} from './memoryPrivacy.mjs'
import {ExpandableTextarea} from './ExpandableTextarea'
import { confirmDialog } from './uiDialog'
import { MemorySourceDetails } from './MemorySourceDetails'
import type { MemorySourceConversation } from './memorySource.mjs'
import { isLocalMode } from './apiBase.mjs'
// 记忆治理面板：助手提议的记忆先进候选区，用户确认后才生效；拒绝会留墓碑，
// 同样的内容不会再被提议。设置里的记忆管理是唯一治理入口。
import { useEffect, useId, useMemo, useRef, useState, type ComponentType, type ReactNode } from 'react'
import { SoftSelect } from './SoftSelect'
import {
  useMemoryRecords, transitionMemoryRecord, createMemoryRecord, pinMemoryRecord, changeMemoryTrash, updateMemoryRecord,
  type MemoryLifecycle, type MemoryRecord,
} from './memoryGovernance'
import { IconArchive, IconCheck, QjChevron, IconClose, IconEdit, IconMore, IconPin, IconPinOff, IconRefresh, IconShare, IconTrash, IconClock, IconWarning } from './icons'
import { EMOTION_TAGS, type EmotionTag } from './emotionState.mjs'
import { memoryRecallTier } from './memoryActivity.mjs'
import {groupMemoryRecordsByMonth,memoryDisplayDate} from './memoryCalendarView.mjs'
import {FACT_KIND_LABEL,recordFactKind,isSensitiveMemory} from './memoryFactKind.mjs'
import { pushBackHandler } from './backStack.mjs'
import './MemoryPanel.css'

const CATEGORIES = ['人物关系', '经历事件', '偏好习惯', '项目进度', '相处潜规则', '情绪记录', '日常琐事', '其他']

function formatWhen(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return '时间无效'
  return date.toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false })
}

const foldSearch = (text: string) => text.normalize('NFKC').toLocaleLowerCase()
// 225：搜索文本按记录对象缓存，输入每键不再给 6000 条拼全文 fold。
const searchTextCache = new WeakMap<object, string>()
function recordSearchText(record: MemoryRecord) {
  let text = searchTextCache.get(record)
  if (text === undefined) {
    text = foldSearch([record.title, record.summary, record.content, record.keywords, record.category].join(' '))
    searchTextCache.set(record, text)
  }
  return text
}

const emotionOptions = [
  { value: '', label: '全部' },
  ...EMOTION_TAGS.map(tag => ({ value: tag, label: tag })),
]
const shortLifecycle: Record<MemoryLifecycle, string> = {
  candidate: '候选', active: '已生效', archived: '已归档', rejected: '已拒绝',
}
type MemoryAction = { label: string; short: string; icon: ComponentType<{size?:number}>; run: () => void; danger?: boolean }

function MemoryActionMenu({ title, actions, busy }: { title: string; actions: MemoryAction[]; busy: boolean }) {
  const [open, setOpen] = useState(false)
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
    menu.current?.scrollIntoView({block:'nearest'})
    menu.current?.querySelector<HTMLButtonElement>('[role=menuitem]:not(:disabled)')?.focus({ preventScroll: true })
    return () => {
      unregister()
      document.removeEventListener('pointerdown', onOutside)
      node?.removeEventListener('keydown', onEscape)
    }
  }, [open])

  return <div className="memory-record-action" ref={host}
    onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false) }}>
    <button data-icon-action="" ref={trigger} className="memory-record-more" type="button" disabled={busy}
      aria-label={'记忆操作：' + title} aria-haspopup="menu" aria-expanded={open}
      onClick={() => setOpen(!open)}><IconMore size={17}/></button>
    {open && <div className="memory-record-menu qj-memory-action-grid"
      ref={menu} role="menu" aria-orientation="horizontal" aria-label={'记忆操作：' + title}
      onKeyDown={event => {
        if (!['ArrowUp','ArrowDown','ArrowLeft','ArrowRight','Home','End'].includes(event.key)) return
        const items = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role=menuitem]:not(:disabled)'))
        if (!items.length) return
        event.preventDefault()
        const i = items.indexOf(document.activeElement as HTMLButtonElement)
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
          : (event.key === 'ArrowDown'||event.key === 'ArrowRight') ? (i + 1) % items.length : i <= 0 ? items.length - 1 : i - 1
        items[next]?.focus()
      }}>
      {actions.map(({icon:Icon,...action}) => <button key={action.label} type="button" role="menuitem" aria-label={action.label} title={action.label}
        className={'qj-memory-action-tile'+(action.danger ? ' is-danger' : '')} disabled={busy}
        onClick={() => { setOpen(false); trigger.current?.focus({ preventScroll: true }); action.run() }}><span className="qj-memory-action-icon" aria-hidden="true"><Icon size={17}/></span><span className="qj-memory-action-label" aria-hidden="true">{action.short}</span></button>)}
    </div>}
  </div>
}

type MemoryDraft = Pick<MemoryRecord, 'title' | 'content' | 'keywords' | 'category'>

function MemoryRecordForm({ draft, onChange, onSubmit, onCancel, busy, error, mode }: {
  mode?: 'edit'|'supersede'
  draft: MemoryDraft; onChange: (draft: MemoryDraft) => void;
  onSubmit: (event: React.FormEvent) => void; onCancel?: () => void; busy: boolean; error?: string
}) {
  const titleInput = useRef<HTMLInputElement>(null)
  const editing = !!onCancel
  useEffect(() => { if (editing) titleInput.current?.focus() }, [editing])
  const categories = CATEGORIES.includes(draft.category) ? CATEGORIES : [...CATEGORIES, draft.category]
  return <form className="memory-record-form" aria-label={mode==='supersede'?'保存新状态':editing ? '编辑记忆' : '新增记忆'} onSubmit={onSubmit}>
    {mode==='supersede'&&<p className="tool-dash-note">写下现在的情况；原记忆保留在历史里，日常不再引用。</p>}
    {mode!=='supersede'&&<input ref={titleInput} required maxLength={160} value={draft.title} disabled={busy} onChange={e => onChange({ ...draft, title: e.target.value })} placeholder="记忆标题" aria-label="记忆标题" />}
    <ExpandableTextarea required rows={2} maxLength={4000} value={draft.content} disabled={busy} onChange={e => onChange({ ...draft, content: e.target.value })} placeholder="记忆内容" aria-label="记忆内容" />
    {mode!=='supersede'&&<input maxLength={500} value={draft.keywords} disabled={busy} onChange={e => onChange({ ...draft, keywords: e.target.value })} placeholder="召回关键词，逗号分隔" aria-label="召回关键词" />}
    {error && <p className="tool-dash-error" role="alert">{error}</p>}
    <div className="memory-record-form-actions">
      {mode!=='supersede'&&<SoftSelect ariaLabel="分类" value={draft.category} disabled={busy} onChange={value => onChange({ ...draft, category: value })} options={categories.map(category => ({ value: category, label: category }))}/>}
      {onCancel && <button type="button" disabled={busy} onClick={onCancel}>取消</button>}
      <button type="submit" disabled={busy || !draft.title.trim() || !draft.content.trim()}>{busy ? '保存中…' : mode==='supersede'?'保存新状态':'保存记忆'}</button>
    </div>
  </form>
}

function MemoryRecordRow({ record, busy, actions, renderDetails, editor, jumpToLifeSource }: {
  record: MemoryRecord; busy: boolean; actions: MemoryAction[]; renderDetails: () => ReactNode; editor?: ReactNode
  jumpToLifeSource?: (sessionId:string,messageId:string)=>void
}) {
  const [expanded, setExpanded] = useState(false)
  const title = record.title || '未命名记忆'
  const kind = recordFactKind(record)
  const expired = kind==='mood' && record.expiresAt && Date.parse(record.expiresAt) <= Date.now()
  // 说真话：玩笑/假设/过期情绪/敏感/ops 不与真事实同显「已生效」。
  const status = record.deletedAt ? '回收站' : record.factState==='retracted'?'已撤回 · 不参与召回'
    : record.factState==='superseded'?'历史事实 · 已替代'
    : kind==='joke'?'玩笑 · 不当事实召回'
    : kind==='hypothesis'?'假设 · 不当事实召回'
    : expired?'临时情绪 · 已过期不召回'
    : kind==='mood'?'临时情绪 · 过期前可召回'
    : record.scope==='ops'?'事务记录 · 不进聊天召回'
    : shortLifecycle[record.lifecycle]
  const scopeLabel = record.scope==='private'?'仅本助手私聊可见（非 L3 私密等级）'
    : record.scope==='ops'?'事务（ops）':'相通可见（私聊+群聊）'
  const createdLabel = record.life ? '本机生活线'
    : record.createdBy==='model' ? '助手提议'
    : record.createdBy==='system' ? '系统整理'
    : '手动记录'
  const date = memoryDisplayDate(record)
  const fading = memoryRecallTier(record)==='fading'
  return <li className="memory-record-row">
    <details className="memory-record-details" onToggle={event => setExpanded(event.currentTarget.open)}>
      <summary className="memory-record-summary">
        <span className="memory-record-date">{date && <time dateTime={date.day} title={(date.kind==='occurred'?'发生于 ':'记录于 ')+date.day}>{Number(date.day.slice(5,7))}月{Number(date.day.slice(8))}日</time>}</span>
        <span className="memory-record-summary-heading"><b className="memory-record-summary-text" title={title}>{title}</b>{record.lifecycle==='active'&&hasUnresolvedMemoryWork(record)&&<small className="memory-record-fade">待跟进</small>}{fading&&<small className="memory-record-fade" title="只在明确聊到相关旧事时浮现，原文保留">开始淡忘</small>}</span>
        <QjChevron className="memory-record-caret"/>
      </summary>
      {expanded && <div className="memory-record-expanded">
        <div className="tool-dash-item-meta">{status} · {scopeLabel} · {record.category} · {createdLabel}
          {' · 类型：' + FACT_KIND_LABEL[kind] + '（factKind=' + kind + '）'}
          {isSensitiveMemory(record) ? ' · 敏感（话题明确命中才召回）' : ''}
          {record.privacyLevel ? ' · 隐私等级 ' + record.privacyLevel : ''}
          {record.expiresAt ? ' · 过期：' + formatWhen(record.expiresAt) + (expired ? '（已过期）' : '') : ''}
          {record.factKey ? ' · factKey：' + record.factKey : ''}
        </div>
        {record.life ? <div aria-label="生活线出处">
          {record.life.when&&<small>计划时间：{record.life.when}</small>}
          {record.life.endedAt&&<p>确认收尾 · {formatWhen(record.life.endedAt)}</p>}
          <ol>{record.life.points.map(point=><li key={point.sessionId+':'+point.messageId}>
            <small>{formatWhen(point.at)} · {point.kind}</small>
            <p className="memory-record-content">{point.text}</p>
            {jumpToLifeSource&&!record.deletedAt&&<button type="button" className="memory-governance-source-link" onClick={()=>jumpToLifeSource(point.sessionId,point.messageId)}>看这句原话 <IconShare className="ui-icon-inline" size={13}/></button>}
          </li>)}</ol>
        </div>:<p className="memory-record-content">{record.content}</p>}
        {record.keywords && <small>关键词：{record.keywords}</small>}
        <small>被召回 {record.recallCount} 次 · 更新于 {formatWhen(record.updatedAt)}</small>
        {renderDetails()}
      </div>}
    </details>
    {actions.length > 0 && <MemoryActionMenu title={title} actions={actions} busy={busy}/>}
    {editor}
  </li>
}

// 225：每月列表分页 60 条，当月几千条不一次全进 DOM。
function MemoryMonthList({rows,children}:{rows:MemoryRecord[];children:(record:MemoryRecord)=>ReactNode}){
  const [limit,setLimit]=useState(60)
  return <><ul className="memory-record-list">{rows.slice(0,limit).map(children)}</ul>
    {rows.length>limit&&<button type="button" className="qj-action" onClick={()=>setLimit(n=>n+60)}>查看更多（还有 {rows.length-limit} 条）</button>}</>
}
function MemoryRecordTimeline({records,searching,children}:{
  records:MemoryRecord[];searching:boolean;children:(record:MemoryRecord)=>ReactNode
}) {
  const id=useId()
  const buckets=useMemo(()=>groupMemoryRecordsByMonth(records),[records])
  const [overrides,setOverrides]=useState<Record<string,boolean>>({})
  const showYears=buckets.years.length>1||(!!buckets.years.length&&Number(buckets.years[0].year)!==new Date().getFullYear())
  const showSearchMatches=searching&&records.length<=100
  function fold(key:string,label:string,count:number,initial:boolean,kind:'year'|'month',render:()=>ReactNode){
    const open=overrides[key]??initial
    return <section key={key} className={'memory-time-group memory-time-'+kind}>
      <button type="button" className="memory-time-toggle" aria-expanded={open} aria-controls={id+'-'+key}
        onClick={()=>setOverrides(old=>({...old,[key]:!open}))}>
        <span className="qj-disclosure-label">{label}</span><small>{count} 条</small><QjChevron open={open}/>
      </button>
      <div id={id+'-'+key} hidden={!open}>{open&&render()}</div>
    </section>
  }
  function list(rows:MemoryRecord[]){return <MemoryMonthList rows={rows}>{children}</MemoryMonthList>}
  return <div className="memory-time-list" aria-label="按年月浏览记忆">
    {buckets.years.map(({year,months,count},i)=>{
      const render=()=>months.map(({month,records:rows},j)=>
        fold(month,Number(month.slice(5))+'月',rows.length,showSearchMatches||(i===0&&j===0),'month',()=>list(rows)))
      return showYears?fold(year,year+'年',count,showSearchMatches||i===0,'year',render):<div key={year}>{render()}</div>
    })}
    {!!buckets.undated.length&&fold('undated','时间未标注',buckets.undated.length,
      showSearchMatches||!buckets.years.length,'month',()=>list(buckets.undated))}
  </div>
}

export function MemoryGovernancePanel({ person, onJumpToSource, onTidy, sourceConversations, view = 'records', maintenance }: {
  person: string
  onJumpToSource?: (conversationId: string, messageId?: string) => void
  view?: 'records' | 'config'
  maintenance?: ReactNode
  sourceConversations?: MemorySourceConversation[]
  onTidy?: (records: MemoryRecord[]) => Promise<{ merged: number; archived: number; scanned: number }>
}) {
  const { records, error, loading, refresh } = useMemoryRecords(person, view === 'records')
  const [query, setQuery] = useState('')
  // 默认只看已生效：候选/已拒绝不混进日常列表（219 清单 12）。
  const [filter, setFilter] = useState<'全部' | 'trash' | 'fading' | 'open' | MemoryLifecycle>('active')
  const [emotion, setEmotion] = useState<EmotionTag | ''>('')
  const [busy, setBusy] = useState('')
  const destroying = useRef(false)
  const [tidying, setTidying] = useState(false)
  const [actionError, setActionError] = useState('')
  const [notice, setNotice] = useState('')
  const [draft, setDraft] = useState({ title: '', content: '', keywords: '', category: '其他' })
  const [creating, setCreating] = useState(false)
  const [editing, setEditing] = useState<{ record: MemoryRecord; draft: MemoryDraft; mode?: 'supersede' } | null>(null)
  const [editError, setEditError] = useState('')
  const closeEditor = () => { setEditing(null); setEditError('') }
  useEffect(() => {
    if (!editing || busy || view!=='records') return
    return pushBackHandler(() => { setEditing(null); setEditError(''); return true })
  }, [editing?.record.id, busy, view])
  async function saveEdit(event: React.FormEvent) {
    event.preventDefault()
    if (!editing || busy || !editing.draft.title.trim() || !editing.draft.content.trim()) return
    setBusy(editing.record.id)
    setEditError('')
    setNotice('')
    try {
      if(editing.mode==='supersede'){
        const result=await changeLocalMemoryFact(person,{id:editing.record.id,kind:'supersede',expectedUpdatedAt:editing.record.updatedAt,newContent:editing.draft.content},{
          privateSource:row=>hasPrivateMemorySource(row,sourceConversations||[]),
        })
        if(result.status!=='saved')throw Error(result.status==='unchanged'?'新状态与原记录一样。':'这条记忆已经变化，请刷新后重试。')
      }else await updateMemoryRecord(editing.record, editing.draft)
      await refresh()
      closeEditor()
      setNotice(editing.mode==='supersede'?'新状态已生效，原记录留在历史。':'记忆已更新。')
    } catch (error) { setEditError(error instanceof Error ? error.message : '更新记忆失败') }
    finally { setBusy('') }
  }
  async function transition(record: MemoryRecord, lifecycle: MemoryLifecycle): Promise<boolean> {
    if (busy) return false
    setBusy(record.id + ':' + lifecycle)
    setActionError('')
    setNotice('')
    try {
      await transitionMemoryRecord(record.id, lifecycle, record.person)
      setNotice(`「${record.title}」${lifecycle === 'active' ? '已生效' : lifecycle === 'rejected' ? '已拒绝（相同内容不会再次提议）' : '已归档'}。`)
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
    if (busy || destroying.current) return
    if (action === 'destroy') destroying.current = true
    try {
      if (action === 'destroy' && !(await confirmDialog({title:'永久销毁记忆',message:'销毁「'+record.title+'」及其历史轨迹？此操作无法撤销。\n本机副本会一并清理：向量、中期摘要、画像、梦记、旧记忆状态。\nLatent 服务器上若有同一事实的活副本，栖间没有删除工具——销毁后本机会登记拦截、不会再召回带回，但服务器上那份还在，要彻底删需在 Latent 服务端处理。\n此前导出的备份与固定目录旧快照仍可能保留副本。',confirmLabel:'永久销毁',danger:true}))) return
      setBusy(record.id)
      setActionError('')
      try {
        const result: any = await changeMemoryTrash(record, action)
        await refresh()
        if (action === 'destroy' && result?.notice) setNotice(result.notice)
      }
      catch (e) { setActionError(e instanceof Error ? e.message : '更新回收站失败') }
      finally { setBusy('') }
    } finally { if (action === 'destroy') destroying.current = false }
  }

  function sourceDetails(record: MemoryRecord) {
    return <>
      {record.activityTier && <small className="tool-dash-note">{record.activityTier === 'pinned' ? '常驻' : record.activityTier === 'hot' ? memoryRecallTier(record)==='fading'?'开始淡忘 · 按话题找':'活跃' : '归档'} · 唤醒 {record.wakeCount || 0} 次</small>}
      {sourceConversations && <MemorySourceDetails key={record.id} record={record} person={person} conversations={sourceConversations}/>}
      {!!record.history?.length && <details><summary><span className="qj-disclosure-label">历史轨迹</span><small>{record.history.length} 条</small><QjChevron/></summary>
        <ol>{record.history.map((revision,index)=><li key={index}><time>{formatWhen(revision.changedAt)}</time> {revision.state.title} · {revision.state.summary}</li>)}</ol>
      </details>}
    </>
  }

  async function reviseFact(record:MemoryRecord,kind:'retract'|'work',workState?:'open'|'closed'){
    if(busy)return
    setBusy(record.id);setNotice('');setActionError('')
    try{
      if(kind==='retract'&&!await confirmDialog({title:'撤回这条不实记忆？',message:'如果只是情况变了，请选「情况变了」。撤回后原件仍可检查，但不会再作为事实被召回。',confirmLabel:'确认撤回',danger:true}))return
      const result=await changeLocalMemoryFact(person,{id:record.id,kind,expectedUpdatedAt:record.updatedAt,workState})
      if(result.status!=='saved'&&result.status!=='unchanged')throw Error('这条记忆已经变化，请刷新后重试。')
      await refresh()
      setNotice(kind==='retract'?'已撤回，不再作为事实召回。':workState==='open'?'已放入待跟进。':'已完成，不再进入换窗接力。')
    }catch(cause){setActionError(cause instanceof Error?cause.message:'保存失败')}
    finally{setBusy('')}
  }

  function recordActions(record: MemoryRecord): MemoryAction[] {
    if (record.deletedAt) return [
      { label: '保留并恢复', short:'恢复', icon:IconRefresh, run: () => void trash(record, 'restore') },
      { label: '永久销毁', short:'销毁', icon:IconTrash, danger: true, run: () => void trash(record, 'destroy') },
    ]
    const actions: MemoryAction[] = []
    if(record.factState==='retracted'||record.factState==='superseded'){
      return isLocalMode()?[{label:'移到回收站',short:'回收',icon:IconTrash,danger:true,run:()=>void trash(record,'trash')}]:[]
    }
    if (record.lifecycle === 'candidate') {
      actions.push({ label: '确认生效', short:'生效', icon:IconCheck, run: () => void transition(record, 'active') })
    } else if (record.lifecycle === 'active') {
      if (isLocalMode()) actions.push({ label: record.activityTier === 'pinned' ? '取消常驻' : '设为常驻', short: record.activityTier === 'pinned' ? '取消' : '常驻', icon:record.activityTier === 'pinned' ? IconPinOff : IconPin, run: () => void togglePin(record) })
      actions.push({ label: '归档', short:'归档', icon:IconArchive, run: () => void transition(record, 'archived') })
    } else {
      actions.push({ label: '恢复生效', short:'恢复', icon:IconCheck, run: () => void transition(record, 'active') })
    }
    if (record.lifecycle === 'candidate' || record.lifecycle === 'active') {
      actions.push({ label: '拒绝', short:'拒绝', icon:IconClose, danger: true, run: () => void transition(record, 'rejected') })
    }
    actions.push({ label: '编辑', short:'编辑', icon:IconEdit, run: () => {
      const {title,content,keywords,category} = record
      setEditing({record,draft:{title,content,keywords,category:category || '其他'}})
      setEditError('')
    } })
    if(isLocalMode()&&['active','archived'].includes(record.lifecycle)){
      actions.push({label:'情况变了',short:'变更',icon:IconRefresh,run:()=>{
        setEditing({record,draft:{title:record.title,content:'',keywords:'',category:record.category},mode:'supersede'})
        setEditError('')
      }},{label:'这条记错了',short:'记错',icon:IconWarning,danger:true,run:()=>void reviseFact(record,'retract')})
      if(record.lifecycle==='active'){
        const open=hasUnresolvedMemoryWork(record)
        actions.push({label:open?'标为已完成':'标为待跟进',short:open?'完成':'跟进',icon:open?IconCheck:IconClock,run:()=>void reviseFact(record,'work',open?'closed':'open')})
      }
    }
    if (isLocalMode()) actions.push({ label: '移到回收站', short:'回收', icon:IconTrash, danger: true, run: () => void trash(record, 'trash') })
    return actions
  }

  async function tidy() {
    if (!onTidy || tidying) return
    setTidying(true); setActionError(''); setNotice('')
    try {
      const result = await onTidy(records.filter(record=>!record.deletedAt))
      setNotice(result.scanned === 0
        ? '还没有可整理的记忆。'
        : `本机整理完成：检查 ${result.scanned} 条，合并 ${result.merged} 条，归档 ${result.archived} 条。`)
      await refresh()
    } catch (e) { setActionError(e instanceof Error ? e.message : '本机整理失败') }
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
      setNotice(result.recovered ? '相同内容之前在' + ({candidate:'待确认',rejected:'已拒绝',archived:'已归档',trash:'回收站'} as Record<string,string>)[result.previousLifecycle||''] + '里，已恢复并直接生效。'
        : result.duplicate ? '相同内容的记忆已存在且已生效，未重复创建。' : '已保存并直接生效（你亲手记录的不需要审批）。')
      setDraft({ title: '', content: '', keywords: '', category: '其他' })
      await refresh()
    } catch (err) { setActionError(err instanceof Error ? err.message : '保存记忆失败') }
    finally { setCreating(false) }
  }

  const statusOptions: { key: '全部' | 'trash' | 'fading' | 'open' | MemoryLifecycle; text: string }[] = [
    { key: '全部', text: '全部' }, { key: 'candidate', text: '候选' }, { key: 'active', text: '已生效' },
    { key: 'open', text: '待跟进' }, { key: 'fading', text: '开始淡忘' }, { key: 'archived', text: '已归档' }, { key: 'rejected', text: '已拒绝' },
  ]
  if (isLocalMode()) statusOptions.push({key:'trash',text:'回收站'})
  const candidateCount = records.filter(record => !record.deletedAt && record.lifecycle === 'candidate').length
  const emotionEnabled = filter !== 'trash'
  const terms = useMemo(()=>foldSearch(query.trim()).split(/\s+/).filter(Boolean),[query])
  const filtering = filter !== 'active' || !!emotion || terms.length > 0
  const visible = useMemo(()=>records.filter(record => {
    if (filter === 'trash' ? !record.deletedAt : record.deletedAt || (filter === 'open' ? record.lifecycle!=='active'||!hasUnresolvedMemoryWork(record) : filter === 'fading' ? memoryRecallTier(record)!=='fading' : filter !== '全部' && record.lifecycle !== filter)) return false
    if (emotionEnabled && emotion && record.emotion?.primaryEmotion !== emotion && record.emotion?.secondaryEmotion !== emotion) return false
    if (!terms.length) return true
    const text = recordSearchText(record)
    return terms.every(term => text.includes(term))
  }),[records,filter,emotion,emotionEnabled,terms])
  const resetFilters = () => {
    closeEditor(); setQuery(''); setFilter('active'); setEmotion('')
  }
  if(view==='config')return <section className="memory-advanced-content" aria-label="配置与维护">
    <section className="memory-config-group" aria-label="记忆录入">
      <h3>记忆录入</h3>
      <details className="memory-config-fold memory-create-fold">
        <summary><span className="qj-disclosure-label">手动新增记忆</span><small>保存后直接生效</small><QjChevron/></summary>
        <MemoryRecordForm draft={draft} onChange={setDraft} onSubmit={create} busy={creating}/>
        {actionError && <p className="tool-dash-error" role="alert">{actionError}</p>}
        {notice && <p className="tool-dash-note" role="status">{notice}</p>}
      </details>
    </section>
    {maintenance}
  </section>

  return <section className="memory-governance" aria-label="记忆治理">
    <header className="memory-record-toolbar">
      <div className="memory-record-tools">
        {onTidy && records.some(record => !record.deletedAt) && <button type="button" className="memory-record-tidy" disabled={tidying || !!busy} onClick={() => void tidy()}>{tidying ? '整理中…' : '整理现有记忆'}</button>}
        <button data-icon-action="" type="button" className="memory-record-refresh" aria-label="刷新记忆记录" onClick={() => void refresh()}><IconRefresh size={14}/></button>
      </div>
    </header>
    {error && <p className="tool-dash-error" role="alert">{error}</p>}
    {actionError && <p className="tool-dash-error" role="alert">{actionError}</p>}
    {notice && <p className="tool-dash-note" role="status">{notice}</p>}
    <div className="memory-record-filter-area" role="group" aria-label="记忆筛选">
      <div className="memory-record-search">
        <input type="search" aria-label="搜索记忆" placeholder="搜索标题、内容或关键词" value={query}
          onChange={event => { closeEditor(); setQuery(event.target.value) }}/>
        <button type="button" aria-label="清空记忆筛选" disabled={!filtering && !query} onClick={resetFilters}>清空筛选</button>
      </div>
      <div className="memory-record-filters">
        <div className="memory-record-filter">
          <span>状态</span>
          <SoftSelect ariaLabel="记忆状态筛选" value={filter} options={statusOptions.map(option => ({
            value: option.key,
            label: option.key === 'candidate' && candidateCount ? `候选 (${candidateCount > 99 ? '99+' : candidateCount})` : option.text,
          }))} onChange={value => {
            closeEditor(); setFilter(value as typeof filter)
            // 回收站保留单独的状态视图，不带上一个列表的情绪条件。
            if (value === 'trash')setEmotion('')
          }}/>
        </div>
        {emotionEnabled && <div className="memory-record-filter">
          <span>情绪</span>
          <SoftSelect ariaLabel="记忆情绪筛选" value={emotion} options={emotionOptions}
            onChange={value => { closeEditor(); setEmotion(value as EmotionTag | '') }}/>
        </div>}
      </div>
    </div>
    {loading && !records.length ? <p className="tool-dash-note" role="status">正在读取记忆…</p>
      : records.length === 0
      ? <p className="tool-dash-note">还没有记忆记录。</p>
      : visible.length === 0
      ? <p className="tool-dash-note memory-view-empty" role="status">{terms.length ? '没有符合条件的记忆。' : '这个筛选下还没有记忆。'}</p>
      : <MemoryRecordTimeline key={JSON.stringify([person,filter,emotion,!!terms.length])} records={visible} searching={!!terms.length}>{record =>
        <MemoryRecordRow key={person + ':' + record.id} record={record} busy={!!busy} actions={recordActions(record)} jumpToLifeSource={onJumpToSource}
          editor={editing?.record.id === record.id && <MemoryRecordForm draft={editing.draft} mode={editing.mode}
            onChange={draft => setEditing({ ...editing, draft })} onSubmit={saveEdit} onCancel={closeEditor} busy={!!busy} error={editError}/>}
          renderDetails={() => <>
          {!record.life&&sourceDetails(record)}
          {(record.nextFactId||record.previousFactId)&&<small className="tool-dash-note">{record.nextFactId?'后续记录：'+(records.find(row=>row.id===record.nextFactId)?.title||'未在当前库找到'):'之前的记录：'+(records.find(row=>row.id===record.previousFactId)?.title||'未在当前库找到')}</small>}
          {!record.life && !record.deletedAt && record.sourceConversationId && onJumpToSource && <button type="button" className="memory-governance-source-link"
            onClick={() => onJumpToSource(record.sourceConversationId, record.sourceMessageIds?.[0])}>跳回来源会话 <IconShare className="ui-icon-inline" size={13}/></button>}
        </>}/>}</MemoryRecordTimeline>}
  </section>
}
