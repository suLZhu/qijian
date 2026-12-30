import { useEffect, useMemo, useRef, useState } from 'react'
import {recordFailure} from './useFailureNotice'
import { appLockApps, appLockOpenSettings, type AppLockApp } from './appLock.mjs'
import { autonomousAppLockAvailable, configureAutonomousAppLock, openAutonomousUsageSettings, readAutonomousAppLock, syncLockPlayProfile } from './autonomousAppLock.mjs'
import { readLockPlay, writeLockPlay, lockPermissions } from './appLockPlay.mjs'
import './AutonomyAppLockSettings.css'
import { QjChevron } from './icons'

type Status = NonNullable<Awaited<ReturnType<typeof readAutonomousAppLock>>> & { allowedPackages?: string[]; owners?: string[]; packagesByOwner?: Record<string,string[]>; audit?: string; lockOwner?: string }

function time(ms: number, withSeconds = false) {
  const seconds = Math.max(0, Math.ceil(ms / 1000))
  if (withSeconds) return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
  if (seconds < 60) return seconds ? '不到 1 分钟' : '0 分钟'
  const minutes = Math.floor(seconds / 60)
  const hours = Math.floor(minutes / 60)
  return hours ? `${hours} 小时 ${minutes % 60} 分钟` : `${minutes} 分钟`
}

/**
 * 215 应用锁去重：勾选 APP 只在「设置 → 权限」里做
 * （AutonomyAppLockSelection），自主生活里只留轻量开关
 * （AutonomyAppLockSettings）。两处读同一份原生状态，开关与勾选同步；
 * 查岗分工、锁逻辑与数据不动。
 */
function useAutonomyLock(assistantId: string) {
  const available = autonomousAppLockAvailable()
  const [status, setStatus] = useState<Status | null>(null)
  const [apps, setApps] = useState<AppLockApp[]>([])
  const saveInFlight = useRef(false)
  useEffect(() => {
    if (!available) return
    let active = true
    let revision = 0
    let lastFullRefreshAt = 0
    const refresh = async (includeUsage: boolean) => {
      if (includeUsage) lastFullRefreshAt = Date.now()
      const request = ++revision
      try {
        const next = await readAutonomousAppLock(includeUsage)
        if (active && request === revision) {
          setStatus((previous) => next && !includeUsage && previous?.assistantId === next.assistantId
            ? { ...previous, ...next } : next)
        }
      } catch {
        if (active && request === revision) setStatus(null)
      }
    }
    const resume = () => {
      if (document.hidden) return
      setApps(appLockApps())
      void refresh(true)
    }
    resume()
    window.addEventListener('focus', resume)
    document.addEventListener('visibilitychange', resume)
    const poll = window.setInterval(() => { if (!document.hidden && !saveInFlight.current) void refresh(Date.now() - lastFullRefreshAt >= 30_000) }, 5000)
    return () => {
      active = false
      window.clearInterval(poll)
      window.removeEventListener('focus', resume)
      document.removeEventListener('visibilitychange', resume)
    }
  }, [available])
  // 双人分开：开关看本人是否在开启名单，勾选看本人名单，不共用覆盖。
  const ownsRule = (status?.owners ?? []).includes(assistantId)
  const enabled = ownsRule && !!status?.enabled
  const stored = status?.packagesByOwner?.[assistantId] ?? (status?.assistantId === assistantId ? status?.packages ?? [] : [])
  const ready = !!status?.hasPin && !!status?.accessibility && !!status?.usageAccess
  const configure = async (packages: string[], nextEnabled: boolean) => {
    if (saveInFlight.current) return false
    saveInFlight.current = true
    try {
      const ok = await configureAutonomousAppLock(assistantId, packages, nextEnabled)
      if (ok) setStatus(await readAutonomousAppLock(true))
      return ok
    } finally {
      saveInFlight.current = false
    }
  }
  return { available, status, apps, ownsRule, enabled, stored, ready, configure }
}

/** 自主生活里的轻量开关：只开/关，不再重复勾选与整套配置。 */
export function AutonomyAppLockSettings({ assistantId, lockerName = '晏未晞', unlockerName = '言朔' }: { assistantId: string; lockerName?: string; unlockerName?: string }) {
  const { available, status, apps, enabled, stored, ready, configure } = useAutonomyLock(assistantId)
  const [message, setMessage] = useState('')
  const [pending, setPending] = useState(false)
  const [play, setPlay] = useState(() => readLockPlay().enabled)
  const [now, setNow] = useState(Date.now)
  // 状态面板口径（P2）：原生 status 是全局的，面板只认本人的
  // 锁与审计——对方的锁不显示成本人的倒计时，对方的记录不混进
  // 本人面板。lockOwner 缺席的旧状态退回 assistantId 口径。
  const ownLock = !!status && (status.lockOwner ? status.lockOwner === assistantId : status.assistantId === assistantId)
  const auditRows = (() => { try { const rows = JSON.parse(status?.audit || '[]'); return Array.isArray(rows) ? rows.filter((row: any) => row?.assistantId === assistantId) : [] } catch { return [] } })()
  const remaining = enabled && ownLock ? Math.max(0, (status?.lockedUntil ?? 0) - now) : 0
  const hasCountdown = enabled && ownLock && (status?.lockedUntil ?? 0) > 0
  useEffect(() => {
    setNow(Date.now())
    if (!hasCountdown) return
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [hasCountdown])
  const toggle = async (nextEnabled: boolean) => {
    if (pending || (nextEnabled && (!ready || !stored.length))) return
    setPending(true)
    setMessage('')
    try {
      const ok = await configure(stored, nextEnabled)
      setMessage(ok
        ? (nextEnabled ? '自主锁应用已开启' : '已停用，并解除 AI 临时锁；手动锁不变。')
        : recordFailure('未保存，请检查 Android 权限和应用选择。','自主锁应用'))
    } catch {
      setMessage(recordFailure('无法读取最新应用锁状态，请返回此页重试。','自主锁应用'))
    } finally {
      setPending(false)
    }
  }
  return <section className="autonomy-app-lock" aria-label="自主锁应用">
    <strong>自主锁应用</strong>
    {!available ? <p>仅在 Android 版栖间可用。勾选要锁的应用在「设置 → 权限 → 应用锁」。</p> : <>
      <label className="autonomy-app-lock__row qj-switch-row">
        <span className="qj-switch-row-label">自主锁应用{stored.length ? `（已勾选 ${stored.length} 项）` : ''}</span>
        <input type="checkbox" className="ui-switch" checked={enabled} disabled={pending || !status || (!enabled && (!ready || !stored.length))}
          onChange={(e) => { void toggle(e.target.checked) }} />
      </label>
      <p>{!status ? '暂未读取到 Android 应用锁状态。切回此页后会重试。'
        : enabled ? (remaining ? `${apps.find((app) => app.pkg === status.lockedPkg)?.label ?? '应用'}临时锁定中，剩余 ${time(remaining, true)}` : (ready ? '规则已开启，当前没有 AI 临时锁。' : '规则已暂停，请恢复所需权限。'))
        : !stored.length ? '还没勾选应用，去「设置 → 权限 → 应用锁」勾选。'
        : !ready ? '权限还没就绪，去「设置 → 权限 → 应用锁」补齐 PIN 与系统权限。'
        : '规则未开启。'}</p>
      <label className="autonomy-app-lock__row qj-switch-row">
        <span className="qj-switch-row-label">互动式锁定玩法（两位共用；找他理论 / 蒙混过关；{lockerName}可锁定，{unlockerName}仅解锁。随时可关，不影响 PIN 解锁）</span>
        <input type="checkbox" className="ui-switch" checked={play} onChange={async (e) => { const on = e.target.checked; const saved = writeLockPlay({ enabled: on }); setPlay(saved.enabled); if (saved.enabled !== on) { setMessage(recordFailure('互动开关未能保存（恢复未完成期间暂停写入），请先在备份中心处理恢复。','自主锁应用')); return } if (!await syncLockPlayProfile({ assistantId, playEnabled: on })) { setPlay(!on); writeLockPlay({ enabled: !on }); setMessage(recordFailure('互动开关没同步到锁定页，已恢复原状态，请重试。','自主锁应用')) } }} />
      </label>
      <p>分助手权限：{lockPermissions(assistantId).lock ? '当前助手可锁定、解锁、查询。' : lockPermissions(assistantId).unlock ? '当前助手仅可解锁，不能新增或延长锁定。' : '当前助手无应用锁权限。'}</p>
      {auditRows.length > 0 && <details><summary><span className="qj-disclosure-label">锁定 / 解锁记录</span><QjChevron/></summary>{auditRows.slice(-10).reverse().map((row: any, i: number) => <p key={i}>{new Date(row.at).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })} · {row.action === 'lock' ? '锁定' : '解锁'} · {row.app} · {row.ok ? '成功' : '未成功'}</p>)}</details>}
      {message && <p role="status">{message}</p>}
    </>}
  </section>
}

/** 设置 → 权限 → 应用锁里的勾选区：唯一勾选入口。 */
export function AutonomyAppLockSelection({ assistantId }: { assistantId: string }) {
  const { available, status, apps, enabled, stored, ready, configure } = useAutonomyLock(assistantId)
  const [selection, setSelection] = useState<string[] | null>(null)
  const [query, setQuery] = useState('')
  const [message, setMessage] = useState('')
  const [pending, setPending] = useState(false)
  useEffect(() => {
    setSelection(null)
    setQuery('')
    setMessage('')
  }, [assistantId])
  const selected = selection ?? stored
  const allowedPackages = status?.allowedPackages
  const selectable = useMemo(() => {
    const allowed = new Set(allowedPackages)
    return apps.filter((app) => !app.excluded && allowed.has(app.pkg))
  }, [allowedPackages, apps])
  const availableSelection = selected.filter((pkg) => selectable.some((a) => a.pkg === pkg))
  const allUsage = useMemo(() => [...(status?.usage ?? [])].sort((a, b) => b.usedMs - a.usedMs || a.label.localeCompare(b.label, 'zh-CN')), [status?.usage])
  const usage = allUsage.filter((item) => stored.includes(item.pkg))
  const visible = useMemo(() => {
    const term = query.trim().toLocaleLowerCase()
    return term ? selectable.filter((app) => app.label.toLocaleLowerCase().includes(term) || app.pkg.toLocaleLowerCase().includes(term)) : selectable
  }, [selectable, query])
  const changed = stored.length !== availableSelection.length || stored.some((pkg) => !availableSelection.includes(pkg))
  const save = async () => {
    if (pending || (enabled && !availableSelection.length)) return
    setPending(true)
    setMessage('')
    try {
      const ok = await configure(availableSelection, enabled)
      if (!ok) { setMessage(recordFailure('未保存，请检查 Android 权限和应用选择。','自主锁应用')); return }
      setSelection(null)
      setMessage(enabled ? '应用范围已更新' : '勾选已保存，去「生活日常 → 自主生活」打开开关。')
    } catch {
      setMessage(recordFailure('无法读取最新应用锁状态，请返回此页重试。','自主锁应用'))
    } finally {
      setPending(false)
    }
  }
  if (!available) return null
  return <section className="autonomy-app-lock" aria-label="自主锁授权应用">
    <strong>自主锁授权应用</strong>
    <details className="autonomy-app-lock__all-usage"><summary><span className="qj-disclosure-label">规则与隐私说明</span><QjChevron/></summary>
    <p>默认关闭。你超过 2 小时没给当前助手发消息，且正在使用所选应用时，它可锁定当前应用 10、20 或 30 分钟，最多 30 分钟。到点自动解锁，也可在手机上输入 PIN，或请触发锁定的助手提前解锁。</p>
    <p>仅向当前助手所用的模型发送所选前台应用名称、使用时长与未聊天时长，不发送屏幕内容或 PIN。不选的应用不参与判断。使用时长不等于电量消耗。</p>
    <p>开启后，授权助手在私聊中也能自主暂停你勾选的应用，无需固定指令。到点自动解锁，也可请同一个助手提前解除。开关在「生活日常 → 自主生活」。</p>
    </details>
    {!status ? <p role="status">暂未读取到 Android 应用锁状态。切回此页后会重试。</p> : <>
      <div className="autonomy-app-lock__requirements">
        <span>{status.hasPin ? '已设置 PIN' : '请先在上方应用锁设置 PIN'}</span>
        <span>{status.accessibility ? '无障碍已开启' : <button type="button" className="qj-btn qj-btn-secondary" onClick={appLockOpenSettings}>去开启无障碍</button>}</span>
        <span>{status.usageAccess ? '使用情况访问已开启' : <button type="button" onClick={() => { void openAutonomousUsageSettings().then((ok) => { if (!ok) setMessage(recordFailure('未能打开系统设置，请手动开启栖间的使用情况访问权限。','自主锁应用')) }).catch(() => setMessage(recordFailure('未能打开系统设置，请稍后重试。','自主锁应用'))) }} className="qj-btn qj-btn-secondary">去开启使用情况访问</button>}</span>
      </div>
      <details className="autonomy-app-lock__all-usage" open><summary><span className="qj-disclosure-label">可授权应用 · 已选 {availableSelection.length} 项</span><QjChevron/></summary>
      <label className="autonomy-app-lock__field">搜索可选应用
        <input type="search" placeholder="应用名称或包名" value={query} onChange={(e) => setQuery(e.target.value)} />
      </label>
      <div className="autonomy-app-lock__apps">
        {visible.map((app) => <label key={app.pkg} className="autonomy-app-lock__row">
          <input type="checkbox" checked={selected.includes(app.pkg)} disabled={pending} onChange={(e) => {
            const checked = e.target.checked
            setSelection((current) => checked ? Array.from(new Set([...(current ?? stored), app.pkg])) : (current ?? stored).filter((pkg) => pkg !== app.pkg))
          }} />
          <span>{app.label || app.pkg}</span>
        </label>)}
        {!visible.length && <p>{query.trim() ? '没有匹配的应用。' : '没有可选应用。'}</p>}
      </div>
      </details>
      <div className="autonomy-app-lock__actions">
        {changed && <button type="button" className="qj-btn qj-btn-secondary" disabled={pending || (enabled && !availableSelection.length)} onClick={() => { void save() }}>保存勾选</button>}
      </div>
      <p>{enabled ? (ready ? '规则已开启，开关在「生活日常 → 自主生活」。' : '规则已暂停，请恢复所需权限。') : '规则未开启，开关在「生活日常 → 自主生活」。'}</p>
      {status.usageAccess && usage.length > 0 && <details className="autonomy-app-lock__usage autonomy-app-lock__all-usage">
        <summary><span className="qj-disclosure-label">已授权应用 · 今日前台时长</span><QjChevron/></summary>
        {usage.map((item) => <div key={item.pkg} className="autonomy-app-lock__usage-row">
          <span>{item.label || item.pkg}</span><span>{time(item.usedMs)}</span>
        </div>)}
      </details>}
    </>}
    {status?.usageAccess && <details className="autonomy-app-lock__all-usage">
      <summary><span className="qj-disclosure-label">今日应用使用时长</span><QjChevron/></summary>
      <p>仅在本机查看，不会把这份列表发给助手。</p>
      <div className="autonomy-app-lock__apps">
        {allUsage.map((item) => <div key={item.pkg} className="autonomy-app-lock__usage-row">
          <span>{item.label || item.pkg}</span><span>{time(item.usedMs)}</span>
        </div>)}
        {!allUsage.length && <p>今天暂无可显示的前台使用记录。</p>}
      </div>
    </details>}
    {message && <p role="status">{message}</p>}
  </section>
}
