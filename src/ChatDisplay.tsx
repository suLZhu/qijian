import {UiRange} from './UiRange'
import { useEffect, useRef, useState, type CSSProperties } from 'react'
import { SoftSelect } from './SoftSelect'
import { CHAT_DISPLAY_EVENT, loadChatDisplay, saveChatDisplay, type ChatDisplayPrefs } from './chatDisplayPrefs.mjs'

export function useChatDisplay() {
  const [prefs, setPrefs] = useState<ChatDisplayPrefs>(() => loadChatDisplay())
  useEffect(() => {
    const onChange = (e: Event) => {
      const detail = (e as CustomEvent).detail
      setPrefs(detail ? { ...loadChatDisplay(), ...detail } : loadChatDisplay())
    }
    window.addEventListener(CHAT_DISPLAY_EVENT, onChange)
    window.addEventListener('storage', onChange)
    return () => {
      window.removeEventListener(CHAT_DISPLAY_EVENT, onChange)
      window.removeEventListener('storage', onChange)
    }
  }, [])
  return prefs
}

export function messageAvatarStyle(prefs: Pick<ChatDisplayPrefs,'avatarSize'|'avatarShape'>): CSSProperties {
  return {
    '--qj-message-avatar': `${prefs.avatarSize}px`,
    '--qj-message-avatar-radius': prefs.avatarShape==='square'?'var(--space-1)':'var(--radius-pill)',
  } as CSSProperties
}

function Option({ checked, label, onChange }: { checked: boolean; label: string; onChange: (v: boolean) => void }) {
  return <label className="chat-display-option">
    <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)}/>
    <span>{label}</span>
  </label>
}

export function ChatDisplaySettings({ compact = false }: { compact?: boolean } = {}) {
  const [prefs, setPrefs] = useState<ChatDisplayPrefs>(() => loadChatDisplay())
  const latestPrefs=useRef(prefs)
  const [previewDetails,setPreviewDetails] = useState<'assistant'|'user'|null>(null)
  const patch = (key: keyof ChatDisplayPrefs, value: boolean | string | number) => {
    const next = saveChatDisplay({ ...latestPrefs.current, [key]: value })
    latestPrefs.current=next
    setPrefs(next)
  }
  return <div className="setting-card settings-inner-card chat-display-settings">
    <b>{compact?'文字显示':'聊天展示设置'}</b>
    <div className="chat-display-grid">
      <Option checked={prefs.assistantAvatar} label="助手头像" onChange={(v) => patch('assistantAvatar', v)}/>
      {<Option checked={prefs.userAvatar} label="用户头像" onChange={(v) => patch('userAvatar', v)}/>}
      <Option checked={prefs.assistantName} label="助手名称" onChange={(v) => patch('assistantName', v)}/>
      {<Option checked={prefs.userName} label="用户名称" onChange={(v) => patch('userName', v)}/>}
      <Option checked={prefs.time} label="聊天间隔时间" onChange={(v) => patch('time', v)}/>
      <Option checked={prefs.streamOutput} label="流式显示回复" onChange={(v) => patch('streamOutput', v)}/>
      <Option checked={prefs.token} label="详情里显示 Token" onChange={(v) => patch('token', v)}/>
    </div>
    <p className="muted">点消息上的名字，在气泡下查看该条时间；助手用量只在详情里显示。</p>
    <UiRange className="chat-display-font" label="聊天字号" min={12} max={16} step={1}
      value={prefs.fontSize} onChange={size=>patch('fontSize',size)} unit=" 号"/>
    <UiRange className="chat-display-font" label="头像大小" min={24} max={38} step={2}
      value={prefs.avatarSize} onChange={size=>patch('avatarSize',size)} unit=" px"/>
    <div className="chat-avatar-shape">
      <span>头像形状</span>
      <div className="chat-avatar-shape-options" role="group" aria-label="头像形状">
        {(['circle','square'] as const).map(shape=><button key={shape} type="button" aria-pressed={prefs.avatarShape===shape}
          onClick={()=>patch('avatarShape',shape)}><span data-avatar-shape={shape} aria-hidden="true"/>{shape==='circle'?'圆形':'方形'}</button>)}
      </div>
    </div>
    <div className="chat-display-preview" aria-label="聊天展示实时预览" style={{...messageAvatarStyle(prefs),fontSize:prefs.fontSize}}>
      <span className="chat-display-preview-label">实时预览</span>
      {prefs.time && <span className="qj-chat-time-divider">14:35</span>}
      <div className="cdp-row assistant">
        {prefs.assistantAvatar && <span className="cdp-avatar" aria-hidden="true">A</span>}
        <div className="cdp-stack start">
          {prefs.assistantName && <button type="button" className="cdp-name qj-message-name"
            aria-expanded={previewDetails==='assistant'} onClick={()=>setPreviewDetails(previewDetails==='assistant'?null:'assistant')}>助手</button>}
          <span className="cdp-bubble">今天风很轻。</span>
          {prefs.assistantName&&previewDetails==='assistant'&&<span className="cdp-time">11月14日 14:35{prefs.token?' · Token 128':''}</span>}
        </div>
      </div>
      <div className="cdp-row user">
        {prefs.userAvatar && <span className="cdp-avatar me" aria-hidden="true">我</span>}
        <div className="cdp-stack end">
          {prefs.userName && <button type="button" className="cdp-name qj-message-name"
            aria-expanded={previewDetails==='user'} onClick={()=>setPreviewDetails(previewDetails==='user'?null:'user')}>我</button>}
          <span className="cdp-bubble me">那就慢慢走。</span>
          {prefs.userName&&previewDetails==='user'&&<span className="cdp-time">11月14日 14:36</span>}
        </div>
      </div>
    </div>

    <div className="chat-tool-limit"><span>发送给模型的聊天历史</span>
      <SoftSelect ariaLabel="发送给模型的聊天历史" value={prefs.historyMode}
        options={[{value:'lean',label:'轻量'},{value:'standard',label:'标准'}]} onChange={value=>patch('historyMode',value)}/>
    </div>
    <p className="muted">轻量模式只发近期聊天和相关记忆，旧聊天原文保留。</p>

    <section className="chat-thinking-settings" aria-label="思考模式">
      <h3>思考模式</h3>

      <Option checked={prefs.showReasoning} label="显示思考过程（折叠卡片）" onChange={v=>patch('showReasoning',v)}/>
      <Option checked={prefs.showToolCalls} label="在回复内显示工具调用" onChange={v=>patch('showToolCalls',v)}/>
      {!compact && <>
      <Option checked={prefs.autoTranslateReasoning} label="自动翻译英文思考内容（需额外请求）" onChange={v=>patch('autoTranslateReasoning',v)}/>
      <Option checked={prefs.showReasoningDuration} label="显示思考耗时" onChange={v=>patch('showReasoningDuration',v)}/>
      </>}
      {!compact&&<><div className="chat-tool-limit"><span>连续工具调用最大轮数</span>
        <SoftSelect ariaLabel="连续工具调用最大轮数" value={String(prefs.toolRoundLimit)} options={[5, 10, 15, 20, 30].map(n => ({ value: String(n), label: `${n} 轮` }))} onChange={value => patch('toolRoundLimit', Number(value))}/>
      </div>
      <p className="muted">轮数是连续请求上限；单轮可能调用多个工具。提高上限可能增加用量。</p></>}
    </section>

  </div>
}
