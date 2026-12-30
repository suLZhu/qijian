import { useState } from 'react'
import {recordFailure} from './useFailureNotice'
import { confirmDialog } from './uiDialog'
import { requestWebCacheClear } from './nativeSystem.mjs'
import { API_BASE_STORAGE_KEY, LOCAL_CHOICE, resolveApiBase, normalizeApiBase, setApiBase, isLocalMode } from './apiBase.mjs'
import {centralSet,centralWriteError} from './centralWriteGate.mjs'

export function WebCacheSettings() {
  const [notice,setNotice]=useState('')
  return <section className="maintenance-panel">
    <button type="button" onClick={async()=>{
      const confirmed=await confirmDialog({
        title:'清理网页缓存',
        message:'清理 Android WebView 的网页资源缓存，保留聊天、设置和备份。',
        confirmLabel:'清理',
      })
      if(confirmed) setNotice(requestWebCacheClear()?'已提交清理请求':recordFailure('当前环境无法清理 Android 网页缓存','诊断'))
    }}>清理网页缓存</button>
    {notice&&<p role="status">{notice}</p>}
  </section>
}

// 聊天窗口的配置抽屉：只决定「当前助手」用哪套模型、哪几条世界书、哪几个 MCP。
export function ApiBaseSettings({ onApplied }: { onApplied?: () => void } = {}) {
  const buildBase = (import.meta as any).env?.VITE_API_BASE_URL ?? ''
  const [draft, setDraft] = useState(() => { try { const v = localStorage.getItem(API_BASE_STORAGE_KEY); return v === LOCAL_CHOICE ? '' : (v || '') } catch { return '' } })
  const [note, setNote] = useState('')
  const apply = () => {
    try {
      const normalized = normalizeApiBase(draft)
      // 保存云地址是普通配置写，三窗口写闸内拒绝（scan77 P1-3）；
      // 切回本地（空地址/reset）是模式逃生口，不拦，免得困在失效云端。
      if (normalized && centralWriteError(localStorage)) {
        setNote('备份恢复未结束，服务器地址未保存；请先完成恢复再切换。')
        return
      }
      // 空地址 = 显式切回本机：写 LOCAL_CHOICE 哨兵，让本机选择跨重启保留并压过 buildBase。
      if (!normalized) centralSet(localStorage,API_BASE_STORAGE_KEY, LOCAL_CHOICE,{bypass:'safety'})
      else centralSet(localStorage,API_BASE_STORAGE_KEY, normalized)
      setDraft(normalized)
      setApiBase(resolveApiBase({ override: normalized || LOCAL_CHOICE, buildBase }))
      setNote(normalized ? '已生效：已切换到云同步模式，后续请求将发往 ' + normalized : '已切回本地模式：数据只保存在本机')
    } catch { setNote('保存失败：浏览器存储不可用') }
    // 通知宿主重查登录态（Android 跨源换地址即时生效，无需重启 App）。
    onApplied?.()
  }
  const reset = () => {
    try { centralSet(localStorage,API_BASE_STORAGE_KEY, LOCAL_CHOICE,{bypass:'safety'}) } catch { /* 忽略 */ }
    setDraft(''); setApiBase(resolveApiBase({ override: LOCAL_CHOICE, buildBase })); setNote('已切回本地模式：数据只保存在本机')
  }
  return <div className="setting-card settings-inner-card"><b>云同步服务器地址（可选）</b><small className="settings-inline-note">默认仅保存在本机；保存地址后开启云同步。</small><input className="memory-search" value={draft} onChange={e=>{setDraft(e.target.value);setNote('')}} placeholder="https://example.com" inputMode="url" autoCapitalize="off" autoCorrect="off" spellCheck={false}/><div className="settings-shortcuts"><button type="button" className="settings-primary-action" onClick={apply}>保存地址</button><button type="button" disabled={isLocalMode()} onClick={reset}>切回本地模式</button></div>{note&&<p className="muted" role="status">{note}</p>}</div>
}
