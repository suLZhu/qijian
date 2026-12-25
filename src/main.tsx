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
  // 31：全局报错统一进诊断日志（时间/页面/堆栈，重启不丢），界面横幅
  // 常驻可复制，不许一闪而过没来得及截图。
  const pageOf = () => { try { return location.pathname + location.hash } catch { return '' } }
  window.addEventListener('error', event => recordCrash(localStorage, event.error || event.message, Date.now(), { source: 'window.onerror', page: pageOf() }))
  window.addEventListener('unhandledrejection', event => recordCrash(localStorage, event.reason, Date.now(), { source: 'unhandledrejection', page: pageOf() }))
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
else if (recovering||largeChatEnabled()) {
  // App 主包（JS+皮肤 CSS 约 1.9MB）与 IndexedDB 预热并行加载/解析，
  // 不等预热完才开始下载解析——假大库 4x 节流实测串行时 render-app
  // 后还要等约 1.0–1.2s 才到 initial-conversations。模块求值不读
  // 聊天数据（initialConversations 在组件渲染时才跑），预热失败走
  // renderFatal 时预加载的主包也只是闲置，不影响数据。
  void import('./App.tsx').catch(()=>{})
  // idbState 预热（大字段+全部镜像键串行读，假大库 4x 节流约
  // 0.6–1.3s）不再挡首屏：主题/助手/会话已同步可读，GET /api/state
  // 内部仍等预热完成才返回，applySnapshot 水合语义不变；镜像键在
  // 预热完成前读到空值的窗口与非大聊天路径一致，镜像写回有首写
  // 跳过保护，不会把空值盖回去。恢复流程仍等全部预热。
  const idbWarmup = warmupIdbState()
  void (recovering ? Promise.allSettled([warmupLargeChats(),idbWarmup]) : Promise.allSettled([warmupLargeChats()])).then(async()=>{
  if(recovering)await resumeFixedRestore()
}).then(renderApp,renderFatal)
}
else {
  // 后台预热 IndexedDB 状态并自动迁移旧 localStorage 大快照
  // （冷热分离），不阻塞首屏（主题等轻配置同步读 localStorage 不闪屏）；
  // GET /api/state 会等迁移完成，迁移失败旧数据只读兜底、错误经
  // stateStorageError 带回界面提示且下次启动重试，绝不白屏丢数据。
  // 云端模式也预热：小手机房间强制存 IndexedDB，与模式无关；不预热
  // 时 PhoneDesktop 按未预热只读处理，房间会一直打不开真状态。
  void warmupIdbState().catch(()=>{})
  // 群聊记录在聊天专库：后台预热装载，打开群聊时缓存已就绪；
  // 失败不挡首屏，群聊读口会明示/走 legacy 兼容读。
  void warmupLargeChats().catch(()=>{})
  void renderApp().catch(renderFatal)
}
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
