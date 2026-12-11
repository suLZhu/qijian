import {largeChatEnabled,warmupLargeChats} from './largeChatStore.mjs'
import {bootLog} from './bootLog.mjs'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import StartupErrorBoundary from './StartupErrorBoundary'
import { API_BASE_STORAGE_KEY, resolveApiBase, setApiBase, isLocalMode } from './apiBase.mjs'
import { checkpointBeforeMemoryUpgrade, FIXED_RESTORE_PENDING, resumeFixedRestore } from './fixedMemoryDirectory.mjs'
import { warmupLocalAttachments } from './localBackend.mjs'
import { gateMemoryDatabase, warmupLocalMemory } from './memoryDatabase.mjs'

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

if (isLocalMode()) {
  gateMemoryDatabase(warmupLargeChats().then(()=>checkpointBeforeMemoryUpgrade()).then(()=>bootLog('memory-checkpoint-done')))
  void warmupLocalMemory().then(()=>bootLog('memory-warmup-done')).catch(error => console.warn('[startup] memory migration failed',error))
}

function renderApp() {
  bootLog('render-app')
  createRoot(document.getElementById('root')!).render(
    <StrictMode><StartupErrorBoundary><App /></StartupErrorBoundary></StrictMode>,
  )
}
let recovering=false
try { recovering=!!localStorage.getItem(FIXED_RESTORE_PENDING) } catch { /* private mode */ }
if (recovering||largeChatEnabled()) void warmupLargeChats().then(async()=>{
  if(recovering)await resumeFixedRestore()
}).then(renderApp,error=>{
  const root = document.getElementById('root')
  if (root) root.textContent='本机数据暂时无法打开，未覆盖原记录。请保留备份并重新打开栖间。'+(error?.message || '')
})
else renderApp()
bootLog('main-eval-done',`large=${largeChatEnabled()} recovering=${recovering}`)
// Rehydrate attachment preview object URLs asynchronously. A delayed/failed
// attachment database must never block navigation or the Android back button.
void warmupLocalAttachments().then(() => {
  window.dispatchEvent(new Event('aihome:attachments-warm'))
}).catch(error => {
  console.warn('[startup] attachment previews unavailable', error)
})
