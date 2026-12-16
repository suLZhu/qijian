import {UiRange} from './UiRange'
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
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
    <input type="checkbox" aria-label={label} checked={checked} onChange={(e) => onChange(e.target.checked)}/>
    <span>{label}</span>
  </label>
}

export function ChatDisplaySettings({ compact = false, injection, tools, usageCard }: {
  compact?: boolean
  // 信息注入的勾选框通过 portal 挂进下方统一的勾选组，不再散在各段；
  // 注入表单本体（时区/天气/地点/保存）仍在信息注入段。
  injection?: ReactNode | ((checkSlot: HTMLElement | null) => ReactNode)
  tools?: ReactNode; usageCard?: ReactNode
} = {}) {
  const [checkSlot, setCheckSlot] = useState<HTMLElement | null>(null)
  const [prefs, setPrefs] = useState<ChatDisplayPrefs>(() => loadChatDisplay())
  const latestPrefs=useRef(prefs)
  const patch = (key: keyof ChatDisplayPrefs, value: boolean | string | number) => {
    const next = saveChatDisplay({ ...latestPrefs.current, [key]: value })
    latestPrefs.current=next
    setPrefs(next)
  }
  return <div className="setting-card settings-inner-card chat-display-settings">
    <b>{compact?'文字显示':'聊天展示设置'}</b>
    {/* 本页所有打勾选框集中成一组两列：展示 / 思考 / 工具 / 信息注入（portal 挂入）。 */}
    <div className="chat-display-grid" role="group" aria-label="聊天展示勾选项" ref={setCheckSlot}>
      <Option checked={prefs.assistantAvatar} label="助手头像" onChange={(v) => patch('assistantAvatar', v)}/>
      <Option checked={prefs.userAvatar} label="用户头像" onChange={(v) => patch('userAvatar', v)}/>
      <Option checked={prefs.time} label="聊天间隔时间" onChange={(v) => patch('time', v)}/>
      <Option checked={prefs.streamOutput} label="流式显示回复" onChange={(v) => patch('streamOutput', v)}/>
      <Option checked={prefs.showReasoning} label="显示思考过程" onChange={v=>patch('showReasoning',v)}/>
      <Option checked={prefs.showReasoningDuration} label="显示思考耗时" onChange={v=>patch('showReasoningDuration',v)}/>
      <Option checked={prefs.autoTranslateReasoning} label="自动翻译英文思考" onChange={v=>patch('autoTranslateReasoning',v)}/>
      <Option checked={prefs.toolsEnabled} label="工具调用" onChange={v=>patch('toolsEnabled',v)}/>
    </div>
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
          <span className="cdp-bubble">今天风很轻。</span>
        </div>
      </div>
      <div className="cdp-row user">
        {prefs.userAvatar && <span className="cdp-avatar me" aria-hidden="true">我</span>}
        <div className="cdp-stack end">
          <span className="cdp-bubble me">那就慢慢走。</span>
        </div>
      </div>
    </div>

    <div className="chat-tool-limit"><span>发送给模型的聊天历史</span>
      <SoftSelect ariaLabel="发送给模型的聊天历史" value={prefs.historyMode}
        options={[{value:'lean',label:'轻量'},{value:'standard',label:'标准'}]} onChange={value=>patch('historyMode',value)}/>
    </div>

    {!compact&&<section className="chat-thinking-settings" aria-label="思考模式">
      <h3>思考模式</h3>
      <div className="chat-tool-limit"><span>连续工具调用最大轮数</span>
        <SoftSelect ariaLabel="连续工具调用最大轮数" value={String(prefs.toolRoundLimit)} options={[5, 10, 15, 20, 30].map(n => ({ value: String(n), label: `${n} 轮` }))} onChange={value => patch('toolRoundLimit', Number(value))}/>
      </div>
    </section>}
    {injection&&<section className="chat-injection-settings" aria-label="信息注入"><h3>信息注入</h3>
      {typeof injection==='function' ? injection(checkSlot) : injection}</section>}
    {tools}
    {usageCard}
  </div>
}
