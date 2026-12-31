import { useCallback, useEffect, useState } from 'react'
import {useFailureNotice} from './useFailureNotice'
import { normalizeCapabilities, type Capabilities } from './systemCapabilities.mjs'
import {
  readSystemCapabilities, openSystemSetting, registerSystemHandlers,
  showSystemNotification,
} from './nativeSystem.mjs'
import { notificationPayload, notificationChannelVariant } from './notificationDispatch.mjs'
import { readNotificationPrefs, saveNotificationPrefs } from './notificationPreferences.mjs'
import { IconChevronRight, IconRefresh, QjChevron } from './icons'
import { AppLockSettings } from './AppLockSettings'
import { AutonomyAppLockSelection } from './AutonomyAppLockSettings'
import { phoneFilesAvailable, readPhoneFilesEnabled, setPhoneFilesEnabled } from './phoneFiles.mjs'
import './AndroidSystemSettings.css'

/**
 * 「Android 系统能力」设置页：只有标题 + 真实状态 + 一行点击。
 * 原生层不能改系统策略的项，点进去只申请权限或打开对应系统设置页；
 * 正常项不写任何说明，异常项最多一行短句。
 */
export function AndroidSystemSettings({
  people, displayName, avatarOf, assistantId,
}: {
  people: string[]
  displayName: (person: string) => string
  avatarOf: (person: string) => string
  /** 215：自主锁勾选只在权限页，勾选对象是顶栏 ⇄ 当前助手。 */
  assistantId?: string
}) {
  const [caps, setCaps] = useState<Capabilities>(() => normalizeCapabilities(readSystemCapabilities()))
  const [note, setNote] = useState('')
  const [lockVisited, setLockVisited] = useState(false)
  const [filesEnabled, setFilesEnabled] = useState(readPhoneFilesEnabled)
  const [filesError, setFilesError] = useFailureNotice('助手文件')
  const filesSupported = phoneFilesAvailable()
  const [notificationPrefs, setNotificationPrefs] = useState(() => readNotificationPrefs())
  const updateNotificationPref = (key: string, value: boolean) => setNotificationPrefs(saveNotificationPrefs({ [key]: value }))

  const refresh = useCallback(() => setCaps(normalizeCapabilities(readSystemCapabilities())), [])

  useEffect(() => {
    // 初始值已在 useState 里读好；这里只做一次异步复核，避免在 effect 里同步 setState。
    const initial = window.setTimeout(refresh, 0)
    const unregister = registerSystemHandlers({ onStatusChanged: refresh })
    const onFocus = () => refresh()
    const onVisible = () => { if (!document.hidden) refresh() }
    window.addEventListener('focus', onFocus)
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      window.clearTimeout(initial)
      unregister()
      window.removeEventListener('focus', onFocus)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [refresh])

  function openRow(row: Capabilities['rows'][number]) {
    if (!caps.available) return
    openSystemSetting(row.id, row.ok, caps.sdk)
    // 从系统设置返回时 focus / visibilitychange 会刷新；这里再补一次，覆盖部分 ROM 不派发焦点事件。
    window.setTimeout(refresh, 1200)
  }

  function testNotification() {
    const person = people[0] || ''
    const payload = notificationPayload({
      kind: 'message', person, label: person ? displayName(person) : '',
      text: '这是一条系统能力测试通知。', messageId: 'system-capability-test',
      avatar: person ? avatarOf(person) : '', at: Date.now(),
    })
    // test=true：原生层不写入去重集合，可以反复验证渠道、头像与锁屏显示。
    // 按当前声音/震动开关发，测的就是开关本身（关震动应真不震）。
    const prefs = readNotificationPrefs()
    const sent = showSystemNotification({ ...payload, test: true, sound: prefs.sound, vibration: prefs.vibration, channelVariant: notificationChannelVariant(prefs), silent: !prefs.sound && !prefs.vibration })
    setNote(sent ? '已发送' : '通知未授权或不在 App 内')
    window.setTimeout(() => setNote(''), 2600)
  }

  return <div className="syscap-panel" id="android-system-panel">
    <p className="syscap-hint">本页大半是全局设置（两位共用）；只有应用锁勾选按顶栏当前助手分别配。</p>
    <div className="syscap-head"><b>消息通知偏好</b></div>
    <div className="syscap-list">
      {([
        ['enabled','新消息提醒','助手回复与主动消息通知'],
        ['sound','提示声音','关了真无声（震动不受影响）；在系统通知设置里改过渠道的，以系统为准'],
        ['vibration','震动提醒','关了真不震，包括夜里；在系统通知设置里改过渠道的，以系统为准'],
        ['proactive','工作流与主动消息提醒','工作流结果与主动消息'],
        ['autoClear','查看后清除','进入对应会话时移除该会话的通知'],
      ] as const).map(([key,label,hint]) => <label className="syscap-row settings-form-switch" key={key}>
        <span className="syscap-label">{label}<small>{hint}</small></span>
        <input type="checkbox" checked={notificationPrefs[key]} onChange={e=>updateNotificationPref(key,e.target.checked)}/>
      </label>)}
    </div>
    <div className="syscap-head">
      <b>Android 系统能力</b>
      <button data-icon-action="" className="syscap-refresh" type="button" aria-label="刷新系统能力" onClick={refresh}><IconRefresh size={15}/></button>
    </div>
    <div className="syscap-list">
      {caps.rows.map((row) => <div className="syscap-item" key={row.id}>
        <button type="button" className="syscap-row" onClick={() => openRow(row)} aria-label={row.label + '：' + row.status}>
          <span className="syscap-label">{row.label}</span>
          <span className={'syscap-status ' + (caps.available ? (row.ok ? 'ok' : 'bad') : 'idle')}>{row.status}</span>
          <span className="syscap-chevron" aria-hidden="true"><IconChevronRight size={14}/></span>
        </button>
        {caps.available && !row.ok && row.hint && <p className="syscap-hint">{row.hint}</p>}
      </div>)}
    </div>
    <div className="syscap-foot">
      {!caps.available&&<span>当前为电脑预览</span>}
      <div>

        <button type="button" className="btn btn-secondary" onClick={testNotification}>测试通知</button>
      </div>
    </div>
    {note && <p className="syscap-note" role="status">{note}</p>}
    <section className="syscap-files" aria-label="助手文件">
      <div className="syscap-head"><b>助手文件</b></div>
      {filesSupported ? <>
        <label className="syscap-row settings-form-switch">
          <span className="syscap-label">新建和修改文件<small>仅限 下载/栖间/助手文件各自目录。开启后助手读写直接生效，不逐次请求确认。</small></span>
          <input type="checkbox" aria-label="允许助手新建和修改文件" checked={filesEnabled} onChange={e=>{
            const requested=e.target.checked
            const saved=setPhoneFilesEnabled(requested)
            setFilesEnabled(saved)
            setFilesError(saved===requested?'':'无法保存文件权限，请重试。')
          }}/>
        </label>
        {filesError&&<p className="syscap-hint" role="alert">{filesError}</p>}
      </> : <p className="syscap-hint">新建和修改文件需在 Android 10 及以上的栖间 App 内使用，并更新 Android 系统 WebView。</p>}
    </section>
    <details className="syscap-lock qj-settings-disclosure" onToggle={event=>{if(event.currentTarget.open)setLockVisited(true)}}>
      <summary><span className="qj-disclosure-label">应用锁</span><QjChevron/></summary>
      {lockVisited&&<div className="qj-settings-disclosure-content"><AppLockSettings/>{assistantId&&<AutonomyAppLockSelection key={assistantId} assistantId={assistantId}/>}</div>}
    </details>
  </div>
}
