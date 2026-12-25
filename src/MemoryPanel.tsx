import {confirmDialog} from './uiDialog'
import {ExpandableTextarea} from './ExpandableTextarea'
import { DreamPanel } from './DreamPanel'
import { MemoryCorePanel } from './MemoryCorePanel'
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
import { QjChevron } from './icons'
import { saveAutoOrganize, runAutoOrganize, useAutoOrganize, type AutoOrganizeStatus } from './memoryGovernance'
import { LOCAL_MEMORY_RULES_CHANGED, localRuleSince, localTrigger, pendingStats, readLocalAuto, writeLocalAuto, type LocalAuto, type LocalOrganizeResult } from './memoryLocalOrganize.mjs'
import { readMemoryModels, writeMemoryModels, isCheapOrganizeModel } from './memoryModels.mjs'
import { readVectorConfig, writeVectorConfig } from './vectorRecall.mjs'
import { MaskedInput } from './MaskedInput'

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
  if (!status.enabled) return '服务器自动维护已关闭，仍可手动整理。'
  if (status.runningRunId) return '手动整理正在运行。'
  return '服务器后台不自动提炼对话，只维护已有记录。'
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
      if(!await confirmDialog({title:'用云模型整理？',message:'这是手动整理，将使用服务器配置的模型，可能产生费用。',confirmLabel:'使用云模型'}))return
      const result = await runAutoOrganize(person)
      setNotice(result.runId ? `已开始整理：${result.messages ?? '—'} 条对话、${result.chars ?? '—'} 字。`
        : `已完成维护：合并 ${result.maintenance?.merged ?? '—'} 条、归档 ${result.maintenance?.archived ?? '—'} 条。`)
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
        <small>服务器后台只去重和归档，不调用模型（需更新服务器）。</small>
      </div>
      <label className="memory-auto-switch">
        <span className="memory-auto-state">{status.enabled ? '已开启' : '已关闭'}</span>
        <input type="checkbox" checked={status.enabled} disabled={!!busy} onChange={() => void toggle()} aria-label="自动整理开关" />

      </label>
    </div>

    {error && <p className="tool-dash-error" role="alert">{error}</p>}
    {actionError && <p className="tool-dash-error" role="alert">{actionError}</p>}
    {notice && <p className="tool-dash-note" role="status">{notice}</p>}

    <details className="memory-auto-custom"><summary><span className="qj-disclosure-label">调整触发条件</span><QjChevron/></summary>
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

type IndexVectors = () => Promise<{indexed:number;remaining:number}>
function MemoryModelCard({person, options, onIndex, vectorKeySource}:{person:string;options:{vendorId:string;model:string;label:string}[];onIndex?:IndexVectors;vectorKeySource?:string}){
  const [models,setModels]=useState(()=>readMemoryModels(person))
  const [vectorCfg,setVectorCfg]=useState(()=>readVectorConfig(person))
  const [saved,setSaved]=useState(()=>readMemoryModels(person).embed)
  const [busy,setBusy]=useState(false)
  const [notice,setNotice]=useState('')
  const [error,setError]=useState('')
  const valueOf=(slot:typeof saved)=>slot.model?JSON.stringify([slot.vendorId,slot.model]):''
  const picks=options.map(option=>({value:valueOf(option),label:option.label}))
  const changed=valueOf(saved)!==valueOf(models.embed)
  const index=async()=>{
    if(!onIndex||busy||changed)return
    setBusy(true);setError('');setNotice('')
    try{
      if(!await confirmDialog({title:'建立向量索引？',message:'每次最多把 16 条符合条件的已生效记忆发给你选的向量服务。私密记忆、待确认和回收站不发送。',confirmLabel:'建立索引'}))return
      const result=await onIndex()
      setNotice(result.indexed?'已建立 '+result.indexed+' 条索引；本次扫描还有 '+result.remaining+' 条待建立。':'没有需要建立向量的已生效记忆。')
    }catch(cause){setError(cause instanceof Error?cause.message:'向量索引失败。')}
    finally{setBusy(false)}
  }
  return <section className="memory-auto memory-models" aria-label="整理与向量模型">
    <p className="tool-dash-note">整理模型负责蒸馏记录、线索与未解决；留空会自动挑已勾选的便宜档（flash/DeepSeek 等），挑不到才跟随助手模型。整理请求默认关思考。向量是可选项，留空时在本机用关键词召回。</p>
    {notice&&<p className="tool-dash-note" role="status">{notice}</p>}
    {error&&<p className="tool-dash-error" role="alert">{error}</p>}
    <div className="memory-auto-fields memory-model-fields">
      <label className="memory-auto-field">整理模型
        <SoftSelect ariaLabel="整理模型" placeholder={models.organize.model?models.organize.model+'（原配置）':undefined} value={valueOf(models.organize)} onChange={value=>{
          const [vendorId='',model='']=value?JSON.parse(value):[]
          setModels(old=>({...old,organize:{vendorId,model}}))
        }} disabled={busy} options={[{value:'',label:'跟随助手模型'},...picks]}/>
        <span>整理吃缓存增量：固定指令与已有摘要在前，只追加新聊天。{models.organize.model&&!isCheapOrganizeModel(models.organize.model)?'当前选的不是便宜档，后台整理会按这个模型计费；换 flash/DeepSeek 等便宜档更省。':'留空自动挑便宜档。'}</span>
      </label>
      <label className="memory-auto-field">向量模型
        <SoftSelect ariaLabel="向量模型" placeholder={models.embed.model?models.embed.model+'（原配置）':undefined} value={valueOf(models.embed)} onChange={value=>{
          const [vendorId='',model='']=value?JSON.parse(value):[]
          setModels(old=>({...old,embed:{vendorId,model}}))
        }} disabled={busy} options={[{value:'',label:'不使用向量'},...picks]}/>
        <span>这是下面语义向量预检索的 Key/型号来源之一（单独 Key &gt; 硅基流动供应商 &gt; 此槽位）。只选型号不开下面开关，不会启用语义召回、也不会外发文本。</span>
      </label>
    </div>
    <div className="memory-auto-fields memory-model-fields memory-vector-fields">
      <label className="memory-auto-switch"><input type="checkbox" checked={vectorCfg.enabled} onChange={event=>setVectorCfg(old=>({...old,enabled:event.target.checked}))}/>语义向量预检索（硅基流动 BAAI/bge-m3，默认关）</label>
      <label className="memory-auto-switch"><input type="checkbox" checked={vectorCfg.rerank} disabled={!vectorCfg.enabled} onChange={event=>setVectorCfg(old=>({...old,rerank:event.target.checked}))}/>reranker 重排（BAAI/bge-reranker-v2-m3，失败自动跳过）</label>
      <label className="memory-auto-field">单独 Key（可选）
        <MaskedInput aria-label="向量单独 Key" value={vectorCfg.apiKey} placeholder="留空复用硅基流动供应商 Key" onChange={event=>setVectorCfg(old=>({...old,apiKey:event.target.value}))}/>
        <span>{!vectorCfg.enabled?'默认关：只用本机关键词召回，不外发文本。想用语义检索，勾选上面开关并保存。':vectorCfg.apiKey?'使用单独填的 Key。':vectorKeySource==='siliconflow-vendor'?'已复用供应商里硅基流动的 Key。':vectorKeySource==='embed-slot'?'已复用上面向量模型供应商的 Key。':'还没找到可用 Key：自动关，只用关键词；填单独 Key 或在供应商里配硅基流动即可开启。'}开启并保存后，消息与记忆文本会分批发送到硅基流动生成向量、向量存本机；私密（L3）、已删和含密钥文本不发送，断网自动降级关键词。关掉开关即停发。</span>
      </label>
      <label className="memory-auto-field">端点（可选）
        <input aria-label="向量端点" value={vectorCfg.endpoint} placeholder="https://api.siliconflow.cn/v1" onChange={event=>setVectorCfg(old=>({...old,endpoint:event.target.value}))}/>
      </label>
    </div>
    <div className="memory-auto-actions">
      <button type="button" disabled={busy} onClick={()=>{writeMemoryModels(models,person);writeVectorConfig(person,vectorCfg);setSaved(models.embed);setError('');setNotice('模型设置已保存。')}}>保存模型设置</button>
      {onIndex&&<button type="button" disabled={busy||changed||!saved.model||!vectorCfg.enabled} title={!vectorCfg.enabled?'先开启上面的语义向量预检索并保存，旧索引才会被读取':undefined} onClick={()=>void index()}>{busy?'正在建立索引…':'补齐向量索引（旧路）'}</button>}
      {onIndex&&!vectorCfg.enabled&&<small className="tool-dash-note">语义开关关着：补齐的旧索引没人读，已禁用，避免花钱外发建不生效的索引。开启并保存后新路会自动增量建索引。</small>}
    </div>
  </section>
}


// 中期滚动摘要查看/纠正（221 G1）：按天 detail+重点，带来源原文；
// 手动改过的字段标「已纠正」，整理轮不再覆盖，可恢复自动。

function LocalAutoCard({ person, personMessages, onRun }: {
  person: string
  personMessages: unknown[]
  onRun?: (cfg: LocalAuto) => Promise<LocalOrganizeResult>
}) {
  const [cfg, setCfg] = useState<LocalAuto>(() => readLocalAuto(person))
  const [busy, setBusy] = useState('')
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const stats = pendingStats(personMessages, localRuleSince(cfg))
  const trigger = localTrigger(cfg, stats)
  const patch = (next: Partial<LocalAuto>) => setCfg(old => ({ ...old, ...next }))

  const run = useCallback(async()=>{
    if(!onRun||busy)return
    setBusy('run');setError('');setNotice('')
    try{
      const result=await onRun(readLocalAuto(person))
      setCfg(readLocalAuto(person))
      const summary=result.scanned?`扫描 ${result.scanned} 条，新增 ${result.created} 条；跳过重复 ${result.duplicate} 条。`:'没有新对话需要整理。'
      const maintained=[result.merged&&`合并 ${result.merged} 条`,result.archived&&`归档 ${result.archived} 条`].filter(Boolean).join('，')
      setNotice(maintained?summary+' '+maintained+'。':summary)
    }catch(cause){setError(cause instanceof Error?cause.message:'整理失败')}
    finally{setBusy('')}
  },[onRun,busy,person])

  useEffect(()=>{
    let latest=readLocalAuto(person).lastRuleRun?.finishedAt
    const timer=window.setInterval(()=>{
      if(document.hidden)return
      const next=readLocalAuto(person)
      if(next.lastRuleRun?.finishedAt!==latest){
        latest=next.lastRuleRun?.finishedAt
        setCfg(old=>({...old,lastRuleRunAt:next.lastRuleRunAt,lastRuleRun:next.lastRuleRun}))
      }
    },2000)
    return ()=>window.clearInterval(timer)
  },[person])

  const pending = trigger === 'disabled' ? '自动整理已关闭（模型整理轮也不自动跑），仍可手动整理。'
    : busy === 'run' ? '正在整理，稍等…'
    : trigger === 'no_new_messages' ? '上次整理之后还没有新对话。'
    : trigger === 'explicit' ? '有「请记住」待整理，下次检查立即运行，不等阈值。'
    : trigger === 'messages' || trigger === 'chars' || trigger === 'days' ? '已达到整理条件，下次自动检查时运行。'
    : `再攒够任意一项就会整理：${Math.max(0, cfg.minMessages - stats.pendingMessages)} 条对话 / ${Math.max(0, cfg.minChars - stats.pendingChars)} 字 / ${Math.max(0, cfg.minDays - stats.daysSinceLast).toFixed(1)} 天`

  return <section className="memory-auto" aria-label="自动整理">
    <div className="memory-auto-head">
      <div>
        <small>自动整理只在本机运行，开关同时管住模型整理轮（关掉不自动跑，手动仍可）。明确偏好或「请记住：…」不等阈值，下一轮检查就直接进入记忆池。</small>
      </div>
      <label className="memory-auto-switch">
        <span className="memory-auto-state">{cfg.enabled ? '已开启' : '已关闭'}</span>
        <input type="checkbox" checked={cfg.enabled} onChange={event => { writeLocalAuto({enabled:event.target.checked},person); patch({enabled:event.target.checked}) }} aria-label="自动整理开关" />

      </label>
    </div>

    {error && <p className="tool-dash-error" role="alert">{error}</p>}
    {notice && <p className="tool-dash-note" role="status">{notice}</p>}

    <details className="memory-auto-custom"><summary><span className="qj-disclosure-label">调整触发条件</span><QjChevron/></summary>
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

    <div className="memory-auto-fields memory-thresholds">
      <label className="memory-auto-switch"><input type="checkbox" checked={cfg.autoConfirm} onChange={event=>patch({autoConfirm:event.target.checked})}/>明确记忆直接生效</label>
      <label className="memory-auto-switch"><input type="checkbox" checked={cfg.autoMerge} onChange={event=>patch({autoMerge:event.target.checked})}/>合并完全重复的记忆</label>
      <label className="memory-auto-field">淡忘后归档（0 为不自动归档）
        <input type="number" min={0} max={3650} value={cfg.archiveAfterDays} onChange={event=>patch({archiveAfterDays:Number(event.target.value)||0})}/>
      </label>
    </div>
    <div className="memory-auto-actions">
      <button type="button" onClick={() => { writeLocalAuto({enabled:cfg.enabled,minMessages:cfg.minMessages,minChars:cfg.minChars,minDays:cfg.minDays,autoConfirm:cfg.autoConfirm,autoMerge:cfg.autoMerge,archiveAfterDays:cfg.archiveAfterDays},person); window.dispatchEvent(new CustomEvent(LOCAL_MEMORY_RULES_CHANGED,{detail:person})); setCfg(readLocalAuto(person)); setNotice('策略已保存。') }}>{busy === 'save' ? '保存中…' : '保存策略'}</button>
    </div>
    </details>

    <div className="memory-auto-status">
      <b>待整理 {stats.pendingMessages} 条 · {stats.pendingChars} 字</b>
      <small>{pending}</small>
      {cfg.lastRuleRun?.finishedAt
        ? <small>上次本机整理：{formatWhen(cfg.lastRuleRun.finishedAt)} · 新增 {cfg.lastRuleRun.created??'—'} 条</small>
        : <small>还没有整理过。</small>}
    </div>

    <div className="memory-auto-actions">
      <button type="button" className="memory-auto-run" onClick={() => void run()} disabled={!!busy || !onRun}>
        {busy === 'run' ? '整理中…' : '立即整理'}
      </button>
    </div>
  </section>
}

const memoryTabs = [
  ['records','记忆记录'], ['config','配置与维护'],
] as const

function MemoryConfigFold({label,hint,children}:{label:string;hint?:string;children:React.ReactNode}){
  // 225：首次展开才挂载子面板（旧实现全部常驻，各自拉记忆/全扫），展开后保留。
  const [opened,setOpened]=useState(false)
  const [open,setOpen]=useState(false)
  return <details className="memory-config-fold" open={open}>
    <summary onClick={e=>{e.preventDefault();const section=e.currentTarget.parentElement as HTMLDetailsElement|null;const next=!(section?.open??open);if(section)section.open=next;setOpen(next);setOpened(true)}}><span className="qj-disclosure-label">{label}</span>{hint&&<small>{hint}</small>}<QjChevron/></summary>
    {opened&&children}
  </details>
}

export function MemoryPanel({ person, view: fixedView, onJumpToSource, personMessages, sourceConversations, modelOptions, onIndexVectors, vectorKeySource, onRunOrganize, onTidyMemories, onDream }: {
  person: string
  /** 215：记忆记录/记忆维护是设置 16 格的两个独立入口，直达各自内容、无内部页签。 */
  view?: 'records'|'config'
  onJumpToSource?: (conversationId: string, messageId?: string) => void
  personMessages?: unknown[]
  sourceConversations?: MemorySourceConversation[]
  modelOptions?: { vendorId: string; model: string; label: string }[]
  onRunOrganize?: (cfg: LocalAuto) => Promise<LocalOrganizeResult>
  onIndexVectors?: IndexVectors
  vectorKeySource?: string
  canRestoreFixed?: () => boolean
  onDream?: () => Promise<unknown>
  onProfile?: () => Promise<{status:string;traits?:number;reason?:string;slotFallback?:boolean}|null>
  onTidyMemories?: (records: unknown[]) => Promise<{ merged: number; archived: number; scanned: number }>
}) {
  const [localView,setView]=useState<(typeof memoryTabs)[number][0]>('records')
  const view=fixedView??localView
  const id=useId()
  const tabsRef=useRef<HTMLElement>(null)
  const local=isLocalMode()
  function select(next:typeof view){
    setView(next)
    tabsRef.current?.closest('.qj-main')?.scrollTo({top:0})
  }
  return <div className="memory-panel">
    {!fixedView&&<nav ref={tabsRef} className="qj-settings-tabs memory-tabs" role="tablist" aria-label="记忆管理分类">
      {memoryTabs.map(([key,label],index)=><button key={key} type="button" id={id+'-'+key}
        role="tab" aria-selected={view===key} aria-controls={id+'-panel'} tabIndex={view===key?0:-1}
        className={view===key?'active':''} onClick={()=>select(key)} onKeyDown={event=>{
          const delta=event.key==='ArrowRight'?1:event.key==='ArrowLeft'?-1:0
          const next=event.key==='Home'?0:event.key==='End'?memoryTabs.length-1:delta?(index+delta+memoryTabs.length)%memoryTabs.length:-1
          if(next<0)return
          event.preventDefault();select(memoryTabs[next][0]);tabsRef.current?.querySelectorAll('button')[next]?.focus()
        }}>{label}</button>)}
    </nav>}
    <div id={id+'-panel'} role="tabpanel" aria-labelledby={id+'-'+view} className="memory-tab-panel">
      <MemoryGovernancePanel key={person} person={person} view={view} onJumpToSource={onJumpToSource}
        onTidy={onTidyMemories} sourceConversations={sourceConversations} maintenance={<><MemoryCorePanel person={person}/>
          <section className="memory-config-group" aria-label="整理">
            <h3>整理</h3>
            <MemoryConfigFold label="自动整理" hint="开关与条件">
              {local?<LocalAutoCard key={person} person={person} personMessages={personMessages || []} onRun={onRunOrganize}/>:<AutoOrganizeCard person={person}/>}
            </MemoryConfigFold>
            {local&&<MemoryConfigFold label="整理与向量模型"><MemoryModelCard person={person} options={modelOptions??[]} onIndex={onIndexVectors} vectorKeySource={vectorKeySource}/></MemoryConfigFold>}
            {local&&<MemoryConfigFold label="夜梦回响" hint="每晚做梦"><DreamPanel key={person} person={person} conversations={sourceConversations} onRun={onDream} section="dream"/></MemoryConfigFold>}
          </section>
        </>}/>
    </div>
  </div>
}
