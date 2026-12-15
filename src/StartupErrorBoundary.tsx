import { Component, type ErrorInfo, type ReactNode } from 'react'
import { App as NativeApp } from '@capacitor/app'
import './StartupErrorBoundary.css'
import { enterSafeMode, recordCrash } from './safeMode.mjs'

type Props = { children: ReactNode }
type State = { failure: string | null }

export default class StartupErrorBoundary extends Component<Props, State> {
  state: State = { failure: null }

  static getDerivedStateFromError(error: Error): State {
    return { failure: String(error?.message || error || '未知界面错误') }
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('[qijian startup] UI render failed', error, info.componentStack)
    try { recordCrash(localStorage, error) } catch { /* ignore */ }
  }

  render() {
    if (!this.state.failure) return this.props.children
    const text = this.state.failure
    return <main role="alert" className="startup-error">
      <h1>栖间暂时无法打开</h1>
      <p>界面加载出错，请尝试重新打开。</p>
      <pre>{text}</pre>
      <div className="startup-error-actions">
        <button type="button" onClick={() => window.location.reload()}>重新加载</button>
        <button type="button" onClick={() => { enterSafeMode(localStorage, '从错误页进入安全模式。'); window.location.reload() }}>安全模式打开</button>
        <button type="button" onClick={() => {
          const report = '栖间启动错误：' + text
          void navigator.clipboard?.writeText(report).catch(() => {})
        }}>复制错误</button>
        <button type="button" onClick={() => void NativeApp.exitApp()}>退出应用</button>
      </div>
      <small>若反复出现，请截图这个页面给开发者；不要卸载应用或清除数据。</small>
    </main>
  }
}
