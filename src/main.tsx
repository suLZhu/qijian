import {largeChatEnabled,warmupLargeChats} from './largeChatStore.mjs'
import {warmupIdbState} from './idbStateStore.mjs'
import {bootLog} from './bootLog.mjs'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import StartupErrorBoundary from './StartupErrorBoundary'
import { API_BASE_STORAGE_KEY, resolveApiBase, setApiBase, isLocalMode } from './apiBase.mjs'
import { checkpointBeforeMemoryUpgrade, FIXED_RESTORE_PENDING, resumeFixedRestore } from './fixedMemoryDirectory.mjs'
import { warmupLocalAttachments } from './localBackend.mjs'
import { gateMemoryDatabase, warmupLocalMemory } from './memoryDatabase.mjs'
import { enterSafeMode, recordBootAttempt, recordCrash, safeModeState } from './safeMode.mjs'

// 统一 API Base URL 启动初始化。
// 优先级：开发者设置里的运行时覆盖（localStorage）> 构建期 VITE_API_BASE_URL > 空。
// base 为空 = 本地模式（LocalBackend 应答 /api/*，开箱即用）；填了地址 = 云端代理模式。
// 这里必须在渲染任何组件前调用，确保首次 fetch/EventSource 就用上正确的 base。
try {
  const override = typeof localStorage !== 'undefined' ? localStorage.getItem(API_BASE_STORAGE_KEY) : ''
  const buildBase = (import.meta as any).env?.VITE_API_BASE_URL ?? ''
  setApiBase(resolveApiBase({ override, buildBase }))
} catch {
  // localStorage 不可用（隐私模式等）时退回同源，不阻塞启动。
  setApiBase('')
}

// 崩溃自救：记启动尝试与最近错误；10 分钟连崩 3 次自动进安全模式。
// 安全模式不预热大聊天/记忆，只渲染自救页（导出备份/恢复快照/正常打开）。
let safeMode = false
try {
  window.addEventListener('error', event => recordCrash(localStorage, event.error || event.message))
  window.addEventListener('unhandledrejection', event => recordCrash(localStorage, event.reason))
  safeMode = safeModeState(localStorage).active
  if (!safeMode && recordBootAttempt(localStorage).crashLoop) {
    enterSafeMode(localStorage, '主界面连续打开失败，已自动进入安全模式。')
    safeMode = true
  }
} catch { /* 存储不可用时正常启动 */ }

if (!safeMode && isLocalMode()) {
  gateMemoryDatabase(warmupLargeChats().then(()=>checkpointBeforeMemoryUpgrade()).then(()=>bootLog('memory-checkpoint-done')))
  void warmupLocalMemory().then(()=>bootLog('memory-warmup-done')).catch(error => console.warn('[startup] memory migration failed',error))
}

async function renderApp() {
  bootLog('render-app')
  // App 动态加载：主界面模块本身出错时也能落到错误页/安全模式，不白屏。
  const { default: App } = await import('./App.tsx')
  createRoot(document.getElementById('root')!).render(
    <StrictMode><StartupErrorBoundary><App /></StartupErrorBoundary></StrictMode>,
  )
}

async function renderSafeMode() {
  bootLog('render-safe-mode')
  const { default: SafeModePage } = await import('./SafeModePage')
  createRoot(document.getElementById('root')!).render(
    <StrictMode><SafeModePage /></StrictMode>,
  )
}

function renderFatal(error: any) {
  try { recordCrash(localStorage, error) } catch { /* ignore */ }
  const root = document.getElementById('root')
  if (root) root.textContent='本机数据暂时无法打开，未覆盖原记录。请保留备份并重新打开栖间。'+(error?.message || '')
}

let recovering=false
try { recovering=!!localStorage.getItem(FIXED_RESTORE_PENDING) } catch { /* private mode */ }
if (safeMode) void renderSafeMode().catch(renderFatal)
else if (isLocalMode()||recovering||largeChatEnabled()) {
  // 本地模式启动先预热 IndexedDB 状态并自动迁移旧 localStorage 大快照
  // （冷热分离）；迁移失败不白屏——旧数据只读兜底、错误经 /api/state
  // 带回界面提示且下次启动重试。预热超时也先渲染，GET 会再等迁移。
  const warm = Promise.allSettled([warmupLargeChats(), warmupIdbState()]).then(async()=>{
    if(recovering)await resumeFixedRestore()
  })
  const timeout = new Promise(resolve=>setTimeout(resolve,8000))
  void Promise.race([warm,timeout]).then(renderApp,renderFatal)
}
else void renderApp().catch(renderFatal)
bootLog('main-eval-done',`large=${largeChatEnabled()} recovering=${recovering} safeMode=${safeMode}`)
if (!safeMode) {
  // Rehydrate attachment preview object URLs asynchronously. A delayed/failed
  // attachment database must never block navigation or the Android back button.
  void warmupLocalAttachments().then(() => {
    window.dispatchEvent(new Event('aihome:attachments-warm'))
  }).catch(error => {
    console.warn('[startup] attachment previews unavailable', error)
  })
}
