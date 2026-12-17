// App 内置浏览器（无原生桥时的兜底）：助手调用 open_web_page、聊天里点链接时弹出。
// 真机上优先走原生 WebViewActivity（双指缩放、登录态 cookie、地址栏齐全）；
// 这里用 iframe 内嵌，补齐地址栏 / 后退前进 / 刷新 / 缩放按钮 / 外部打开。
// 部分站点禁止被 iframe 嵌入（X-Frame-Options），留白时如实提示并给外部兜底，
// 不假装打开了。看网页不阻塞聊天与后台工作流，关闭即返回。
import { useEffect, useRef, useState } from 'react'
import { pushBackHandler } from './backStack.mjs'
import './WebBrowser.css'
import { openNativeWebView, openExternalUrl } from './nativeSystem.mjs'
import { IconBack, IconChevronRight, IconClose, IconMinus, IconPlus, IconRefresh } from './icons'

export type WebPage = { url: string; title?: string }

const ZOOM_STEPS = [0.6, 0.8, 1, 1.25, 1.5, 2]

export function WebBrowser({ page, onClose }: { page: WebPage | null; onClose: () => void }) {
  const [stack, setStack] = useState<string[]>([])
  const [index, setIndex] = useState(0)
  const [address, setAddress] = useState('')
  const [zoom, setZoom] = useState(1)
  const [reloadKey, setReloadKey] = useState(0)
  const [loaded, setLoaded] = useState(false)
  const [slow, setSlow] = useState(false)
  const timer = useRef<number | undefined>(undefined)

  useEffect(() => page ? pushBackHandler(() => { onClose(); return true }) : undefined, [page, onClose])
  useEffect(() => {
    if (!page) return
    setStack([page.url]); setIndex(0); setAddress(page.url); setZoom(1)
  }, [page])
  const url = stack[index] || page?.url || ''
  useEffect(() => {
    if (!page || !url) return
    setLoaded(false); setSlow(false)
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => setSlow(true), 8000)
    return () => window.clearTimeout(timer.current)
  }, [page, url, reloadKey])

  if (!page) return null
  let host = ''
  try { host = new URL(url).hostname } catch { host = url }
  const go = (next: string) => {
    const target = /^https?:\/\//i.test(next.trim()) ? next.trim() : 'https://' + next.trim()
    try { new URL(target) } catch { return }
    setStack(old => [...old.slice(0, index + 1), target])
    setIndex(index + 1)
    setAddress(target)
  }
  const stepZoom = (dir: 1 | -1) => {
    const at = ZOOM_STEPS.indexOf(zoom)
    setZoom(ZOOM_STEPS[Math.min(ZOOM_STEPS.length - 1, Math.max(0, (at < 0 ? 2 : at) + dir))])
  }
  return <div className="web-browser-scrim" role="presentation" onClick={onClose}>
    <div className="web-browser" role="dialog" aria-modal="true" aria-label={page.title || host} onClick={event => event.stopPropagation()}>
      <header className="web-browser-head">
        <button data-icon-action="" type="button" className="web-browser-close" onClick={onClose} aria-label="关闭内置浏览器"><IconClose size={15}/></button>
        <form className="web-browser-address" onSubmit={event => { event.preventDefault(); go(address) }}>
          <input aria-label="网址" value={address} onChange={event => setAddress(event.target.value)}
            autoCapitalize="off" autoCorrect="off" spellCheck={false} inputMode="url"/>
        </form>
        <button type="button" onClick={() => { if (!openExternalUrl(url)) window.open(url, '_blank', 'noopener') }}>外部</button>
      </header>
      <div className="web-browser-nav">
        <button data-icon-action="" type="button" aria-label="后退" disabled={index <= 0}
          onClick={() => { setIndex(index - 1); setAddress(stack[index - 1]) }}><IconBack size={15}/></button>
        <button data-icon-action="" type="button" aria-label="前进" disabled={index >= stack.length - 1}
          onClick={() => { setIndex(index + 1); setAddress(stack[index + 1]) }}><IconChevronRight size={15}/></button>
        <button data-icon-action="" type="button" aria-label="刷新" onClick={() => setReloadKey(k => k + 1)}><IconRefresh size={15}/></button>
        <span className="web-browser-title"><b>{page.title || host}</b></span>
        <button data-icon-action="" type="button" aria-label="缩小" onClick={() => stepZoom(-1)}><IconMinus size={15}/></button>
        <span className="web-browser-zoom">{Math.round(zoom * 100)}%</span>
        <button data-icon-action="" type="button" aria-label="放大" onClick={() => stepZoom(1)}><IconPlus size={15}/></button>
        <button type="button" onClick={() => { if (openNativeWebView(url, page.title || '')) onClose() }}>内置</button>
      </div>
      <div className="web-browser-frame-wrap">
        <iframe key={url + '#' + reloadKey} className="web-browser-frame" src={url} title={page.title || host}
          style={zoom === 1 ? undefined : {
            transform: 'scale(' + zoom + ')', transformOrigin: '0 0',
            inlineSize: (100 / zoom) + '%', blockSize: (100 / zoom) + '%',
          }}
          onLoad={() => { setLoaded(true); setSlow(false); window.clearTimeout(timer.current) }}
          sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox"
          referrerPolicy="no-referrer"/>
      </div>
      <footer className="web-browser-foot">
        {slow && !loaded
          ? '页面还没加载出来：可能被站点禁止内嵌，或网络慢。可点「外部」用浏览器打开，或点「内置」走原生浏览器。'
          : '在栖间内打开，不影响聊天与后台；若网页留白，可点「外部」或「内置」。'}
      </footer>
    </div>
  </div>
}
