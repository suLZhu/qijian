import { useEffect, useMemo, useRef, useState } from 'react'
import { appLockApps, appLockOpenSettings, type AppLockApp } from './appLock.mjs'
import { autonomousAppLockAvailable, configureAutonomousAppLock, openAutonomousUsageSettings, readAutonomousAppLock, syncLockPlayProfile } from './autonomousAppLock.mjs'
import { readLockPlay, writeLockPlay, readLockAudit, lockPermissions } from './appLockPlay.mjs'
import './AutonomyAppLockSettings.css'
import { QjChevron } from './icons'

type Status = NonNullable<Awaited<ReturnType<typeof readAutonomousAppLock>>> & { allowedPackages?: string[]; owners?: string[] }

function time(ms: number, withSeconds = false) {
  const seconds = Math.max(0, Math.ceil(ms / 1000))
  if (withSeconds) return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
  if (seconds < 60) return seconds ? '不到 1 分钟' : '0 分钟'
  const minutes = Math.floor(seconds / 60)
  const hours = Math.floor(minutes / 60)
  return hours ? `${hours} 小时 ${minutes % 60} 分钟` : `${minutes} 分钟`
}

export function AutonomyAppLockSettings({ assistantId }: { assistantId: string }) {
  const available = autonomousAppLockAvailable()
  const [status, setStatus] = useState<Status | null>(null)
  const [apps, setApps] = useState<AppLockApp[]>([])
  const [selection, setSelection] = useState<string[] | null>(null)
  const [query, setQuery] = useState('')
  const [message, setMessage] = useState('')
  const [pending, setPending] = useState(false)
  const [play, setPlay] = useState(() => readLockPlay().enabled)
  const [now, setNow] = useState(Date.now)
  const saveInFlight = useRef(false)

  useEffect(() => {
    setSelection(null)
    setQuery('')
    setMessage('')
  }, [assistantId])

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

  const ownsRule = status?.assistantId === assistantId || (status?.owners ?? []).includes(assistantId)
  const enabled = ownsRule && !!status?.enabled
  const taken = false // 双助手共同授权：晏未晞能锁能解，言朔只能解，不再互斥
  const stored = ownsRule ? status?.packages ?? [] : []
  const selected = selection ?? stored
  const allowedPackages = status?.allowedPackages
  const selectable = useMemo(() => {
    const allowed = new Set(allowedPackages)
    return apps.filter((app) => !app.excluded && allowed.has(app.pkg))
  }, [allowedPackages, apps])
  const availableSelection = selected.filter((pkg) => selectable.some((a) => a.pkg === pkg))
  const allUsage = useMemo(() => [...(status?.usage ?? [])].sort((a, b) => b.usedMs - a.usedMs || a.label.localeCompare(b.label, 'zh-CN')), [status?.usage])
  const usage = allUsage.filter((item) => stored.includes(item.pkg))
  const remaining = enabled ? Math.max(0, (status?.lockedUntil ?? 0) - now) : 0
  const hasCountdown = enabled && (status?.lockedUntil ?? 0) > 0
  useEffect(() => {
    setNow(Date.now())
    if (!hasCountdown) return
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [hasCountdown])

  const visible = useMemo(() => {
    const term = query.trim().toLocaleLowerCase()
    return term ? selectable.filter((app) => app.label.toLocaleLowerCase().includes(term) || app.pkg.toLocaleLowerCase().includes(term)) : selectable
  }, [selectable, query])

  const changed = stored.length !== availableSelection.length || stored.some((pkg) => !availableSelection.includes(pkg))
  const ready = !!status?.hasPin && !!status?.accessibility && !!status?.usageAccess
  const save = async (nextEnabled: boolean) => {
    if (saveInFlight.current || taken || (nextEnabled && (!ready || !availableSelection.length))) return
    saveInFlight.current = true
    setPending(true)
    setMessage('')
    try {
      const ok = await configureAutonomousAppLock(assistantId, nextEnabled ? availableSelection : stored, nextEnabled)
      if (!ok) { setMessage('未保存，请检查 Android 权限和应用选择。'); return }
      setStatus(await readAutonomousAppLock(true))
      setSelection(null)
      setMessage(nextEnabled ? (enabled ? '应用范围已更新' : '自主锁应用已开启') : '已停用，并解除 AI 临时锁；手动锁不变。')
    } catch {
      setMessage('无法读取最新应用锁状态，请返回此页重试。')
    } finally {
      saveInFlight.current = false
      setPending(false)
    }
  }

  return <section className="autonomy-app-lock" aria-label="自主锁应用">
    <strong>自主锁应用</strong>
    {!available ? <p>仅在 Android 版栖间可用。</p> : <>
      <details className="autonomy-app-lock__all-usage"><summary><span className="qj-disclosure-label">规则与隐私说明</span><QjChevron/></summary>
      <p>默认关闭。你超过 2 小时没给当前助手发消息，且正在使用所选应用时，它可锁定当前应用 10、20 或 30 分钟，最多 30 分钟。到点自动解锁，也可在手机上输入 PIN，或请触发锁定的助手提前解锁。</p>
      <p>仅向当前助手所用的模型发送所选前台应用名称、使用时长与未聊天时长，不发送屏幕内容或 PIN。不选的应用不参与判断。使用时长不等于电量消耗。</p>
      <p>开启后，授权助手在私聊中也能自主暂停你勾选的应用，无需固定指令。到点自动解锁，也可请同一个助手提前解除。</p>
      </details>
      {!status ? <p role="status">暂未读取到 Android 应用锁状态。切回此页后会重试。</p> : taken ? <p role="status">另一位助手已开启此规则。请切回对方停用后，再为当前助手开启。</p> : <>
        <div className="autonomy-app-lock__requirements">
          <span>{status.hasPin ? '已设置 PIN' : '请先在「设置 → 工具箱 → 权限 → 应用锁」设置 PIN'}</span>
          <span>{status.accessibility ? '无障碍已开启' : <button type="button" className="qj-btn qj-btn-secondary" onClick={appLockOpenSettings}>去开启无障碍</button>}</span>
          <span>{status.usageAccess ? '使用情况访问已开启' : <button type="button" onClick={() => { void openAutonomousUsageSettings().then((ok) => { if (!ok) setMessage('未能打开系统设置，请手动开启栖间的使用情况访问权限。') }).catch(() => setMessage('未能打开系统设置，请稍后重试。')) }} className="qj-btn qj-btn-secondary">去开启使用情况访问</button>}</span>
        </div>
        <details className="autonomy-app-lock__all-usage"><summary><span className="qj-disclosure-label">可授权应用 · 已选 {availableSelection.length} 项</span><QjChevron/></summary>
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
          {(!enabled || changed) && <button type="button" className="qj-btn qj-btn-secondary" disabled={pending || !ready || !availableSelection.length} onClick={() => { void save(true) }}>{enabled ? '保存应用范围' : '同意并开启'}</button>}
          {enabled && <button type="button" className="qj-btn qj-btn-secondary" disabled={pending} onClick={() => { void save(false) }}>停用规则</button>}
        </div>
        <p>{enabled ? (remaining ? `${apps.find((app) => app.pkg === status.lockedPkg)?.label ?? '应用'}临时锁定中，剩余 ${time(remaining, true)}` : (ready ? '规则已开启，当前没有 AI 临时锁。' : '规则已暂停，请恢复所需权限。')) : '规则未开启。'}</p>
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
      <label className="autonomy-app-lock__row qj-switch-row">
        <span className="qj-switch-row-label">互动式锁定玩法（找他理论 / 蒙混过关；晏未晞可锁定，言朔仅解锁。随时可关，不影响 PIN 解锁）</span>
        <input type="checkbox" className="ui-switch" checked={play} onChange={(e) => { const on = e.target.checked; setPlay(on); writeLockPlay({ enabled: on }); void syncLockPlayProfile({ assistantId, playEnabled: on }) }} />
      </label>
      <p>分助手权限：{lockPermissions(assistantId).lock ? '当前助手可锁定、解锁、查询。' : lockPermissions(assistantId).unlock ? '当前助手仅可解锁，不能新增或延长锁定。' : '当前助手无应用锁权限。'}</p>
      {!!readLockAudit().length && <details><summary><span className="qj-disclosure-label">锁定 / 解锁记录</span><QjChevron/></summary>{readLockAudit().slice(-10).reverse().map((row: any, i: number) => <p key={i}>{row.at?.slice(0, 16).replace('T', ' ')} · {row.action === 'lock' ? '锁定' : '解锁'} · {row.app} · {row.ok ? '成功' : '未成功'}</p>)}</details>}
      {message && <p role="status">{message}</p>}
    </>}
  </section>
}
