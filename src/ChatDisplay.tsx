import {UiStepper} from './UiControls'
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

export type ChatDisplaySlots = Record<string, HTMLElement | null>
export function ChatDisplaySettings({ compact = false, injection }: {
  compact?: boolean
  // 信息注入各行目通过 portal 挂进顾惟行目的对应位置（注入时间/聊天间隔时长/定位/城市/时区/注入值）。
  injection?: ReactNode | ((slots: ChatDisplaySlots) => ReactNode)
} = {}) {
  const [slots, setSlots] = useState<ChatDisplaySlots>({})
  const slotCallbacks = useRef(new Map<string, (el: HTMLElement | null) => void>())
  const slot = (name: string) => {
    let cb = slotCallbacks.current.get(name)
    if (!cb) {
      cb = (el: HTMLElement | null) =>
        setSlots(prev => prev[name] === el ? prev : { ...prev, [name]: el })
      slotCallbacks.current.set(name, cb)
    }
    return cb
  }
  const [prefs, setPrefs] = useState<ChatDisplayPrefs>(() => loadChatDisplay())
  const latestPrefs=useRef(prefs)
  const patch = (key: keyof ChatDisplayPrefs, value: boolean | string | number) => {
    const next = saveChatDisplay({ ...latestPrefs.current, [key]: value })
    latestPrefs.current=next
    setPrefs(next)
  }
  return <div className="setting-card settings-inner-card chat-display-settings">
    {!compact&&<b>聊天展示设置</b>}
    <p className="settings-inline-note">本页大半是全局设置（两位共用）；只有下方信息注入按助手分别配。</p>
    {/* 189 顾惟定稿：打钩的在一起两列，下拉的在一起两个一条，时区一行时间跟后 */}
    <div className="chat-display-checks" role="group" aria-label="聊天展示打钩项">
      <Option checked={prefs.assistantAvatar} label="助手头像" onChange={(v) => patch('assistantAvatar', v)}/>
      <Option checked={prefs.userAvatar} label="用户头像" onChange={(v) => patch('userAvatar', v)}/>
      <Option checked={prefs.streamOutput} label="流式输出" onChange={(v) => patch('streamOutput', v)}/>
      <div className="chat-display-slot" ref={slot('timeCheck')}/>
      <div className="chat-display-slot" ref={slot('gapCheck')}/>
      <div className="chat-display-slot" ref={slot('placeCheck')}/>
      <Option checked={prefs.toolsEnabled} label="工具" onChange={v=>patch('toolsEnabled',v)}/>
      <Option checked={prefs.showReasoning} label="显示思考过程" onChange={v=>patch('showReasoning',v)}/>
      <Option checked={prefs.showReasoningDuration} label="显示思考耗时" onChange={v=>patch('showReasoningDuration',v)}/>
      <Option checked={prefs.autoTranslateReasoning} label="自动翻译英文思考" onChange={v=>patch('autoTranslateReasoning',v)}/>
      <Option checked={prefs.mergeSentImages} label="发送后合并展示" onChange={v=>patch('mergeSentImages',v)}/>
    </div>
    <div className="chat-display-divider" aria-hidden="true"/>
    <div className="chat-display-selects" role="group" aria-label="聊天展示下拉项">
      <div className="chat-display-slot" ref={slot('city')}/>
      <label className="chat-display-select"><span>工具挂载</span>
        <SoftSelect ariaLabel="工具挂载" value={prefs.toolMountMode}
          options={[{value:'adaptive',label:'按需挂载'},{value:'full',label:'完整挂载'}]}
          onChange={value=>patch('toolMountMode',value)}/></label>
      <label className="chat-display-select"><span>最大轮数</span>
        <SoftSelect ariaLabel="最大轮数" value={String(prefs.toolRoundLimit)}
          options={[5,10,15,20,30].map(n=>({value:String(n),label:`${n} 轮`}))}
          onChange={value=>patch('toolRoundLimit',Number(value))}/></label>
      <label className="chat-display-select"><span>聊天历史</span>
        <SoftSelect ariaLabel="聊天历史" value={prefs.historyMode}
          options={[{value:'lean',label:'轻量'},{value:'standard',label:'标准'}]}
          onChange={value=>patch('historyMode',value)}/></label>
      <div className="chat-display-slot chat-display-zone" ref={slot('zone')}/>
    </div>
    <div className="chat-display-stepper-row"><span>聊天字号<small> · 只管聊天正文，全 app 字号在「全局主题」调</small></span>
      <UiStepper ariaLabel="聊天字号" min={12} max={16} step={1} unit=" 号"
        value={prefs.fontSize} onChange={size=>patch('fontSize',size)}/></div>
    <div className="chat-display-stepper-row"><span>头像大小</span>
      <UiStepper ariaLabel="头像大小" min={24} max={38} step={2} unit=" px"
        value={prefs.avatarSize} onChange={size=>patch('avatarSize',size)}/></div>
    <div className="chat-avatar-shape">
      <span>头像形状</span>
      <div className="chat-avatar-shape-options" role="group" aria-label="头像形状">
        {(['circle','square'] as const).map(shape=><button key={shape} type="button" aria-pressed={prefs.avatarShape===shape}
          onClick={()=>patch('avatarShape',shape)}><span data-avatar-shape={shape} aria-hidden="true"/>{shape==='circle'?'圆形':'方形'}</button>)}
      </div>
    </div>
    <div className="chat-display-preview" aria-label="聊天展示实时预览" style={{...messageAvatarStyle(prefs),fontSize:prefs.fontSize}}>
      <span className="chat-display-preview-label">实时预览</span>
      <span className="qj-chat-time-divider">14:35</span>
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

    {/* 189 顾惟：底部不再有信息注入段/Token总计卡，注入行目已在上方分组里，Token量走独立页签。 */}
    {injection&&(typeof injection==='function' ? injection(slots) : injection)}
  </div>
}
