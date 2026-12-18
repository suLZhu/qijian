import { memo, type CSSProperties } from 'react'
import { AssistantEmotionBadge } from './AssistantEmotionBadge'
import { PaperHeaderPrint } from './PaperHeaderPrint'
import { IconActivity, IconBack, IconShare, IconSmartphone, IconSwitch, IconWorkflow } from './icons'
import recordWindow from './assets/window-record.webp'

// Header content is memoised with flat props and stable delegating
// callbacks: streaming tokens and typing re-render AppLayout, but the
// top bar (identity, switcher, shortcuts) does not repaint. The window
// token bar stays outside this component because it legitimately follows
// the message list. AssistantEmotionBadge subscribes to emotion updates
// itself, so memoising the parent cannot freeze the face.

export type AppTopBarActions = {
  onBack: () => void
  onProfile: () => void
  onOpenPhone: () => void
  onOpenMood: () => void
  onOpenWorkflow: () => void
  onSwitchAssistant: () => void
  onSwitchSettingsAssistant: () => void
  onSharePhoneWidget: () => void
}

export type AppTopBarProps = {
  view: string
  settingsDetail: boolean
  sceneTheme?: string
  radio: boolean
  scrapbook: boolean
  gingerbread: boolean
  title: string
  person: string
  personName: string
  chatAvatarSrc?: string
  chatAvatarFallback: boolean
  showAssistantEmotion?: boolean
  hasWorkflow: boolean
  nextChatAssistant?: string
  nextChatAssistantName?: string
  settingsHeaderSwitch: boolean
  nextSettingsAssistant?: string
  nextSettingsAssistantName?: string
  settingsPersonName: string
  phoneShareVisible: boolean
  vendorActionsVisible: boolean
  headerArtSlot: string
  headerAppearance?: CSSProperties
  actions: AppTopBarActions
}

export const AppTopBar = memo(function AppTopBar(props: AppTopBarProps) {
  const { view, title, actions } = props
  const chatAvatar = props.chatAvatarFallback
    ? <span className="qj-chat-avatar-fallback"><img src={recordWindow} alt=""/></span>
    : props.chatAvatarSrc ? <img src={props.chatAvatarSrc} alt=""/> : props.personName.slice(0, 1)
  return <>
    {view !== 'home' && <button type="button" className="qj-icon" aria-label="返回" onClick={actions.onBack}><IconBack size={18}/></button>}
    {view === 'chat'
      ? <div className="qj-chat-identity"><button type="button" className="qj-avatar qj-profile-avatar" aria-label="查看当前助手资料" onClick={actions.onProfile}>{chatAvatar}</button><span className="qj-top-title qj-chat-title-line"><strong>{title}</strong>{props.showAssistantEmotion && <AssistantEmotionBadge key={props.person} assistantId={props.person} variant="compact"/>}</span></div>
      : view === 'home'
        ? props.sceneTheme ? <span className="qj-scene-wordmark">栖间</span> : props.radio ? <><span className="radio-wordmark">栖间</span><span className="radio-home-masthead" aria-hidden="true">晴空电台 / FM</span></> : (props.scrapbook || props.gingerbread) && <span className="qj-scrapbook-wordmark" role="img" aria-label="栖间"/>
        : props.settingsDetail
          ? props.gingerbread ? <div className="qj-top-title qj-settings-detail-title"><strong>{title}</strong></div> : <span className="qj-settings-header-space" aria-hidden="true"/>
          : <div className="qj-top-title"><strong>{title}</strong></div>}
    {view === 'chat' && <div className="qj-chat-header-actions qj-chat-quick-bar" role="group" aria-label="聊天快捷入口">
      <button type="button" className="qj-icon qj-chat-phone qj-chat-quick-btn" aria-label="打开小手机" title="小手机"
        onClick={actions.onOpenPhone}><IconSmartphone size={17}/><span className="qj-chat-quick-label" aria-hidden="true">手机</span></button>
      <button type="button" className="qj-icon qj-chat-quick-btn" aria-label="情绪看板" title="情绪看板"
        onClick={actions.onOpenMood}><IconActivity size={17}/><span className="qj-chat-quick-label" aria-hidden="true">情绪</span></button>
      {props.hasWorkflow && <button type="button" className="qj-icon qj-chat-quick-btn" aria-label="自主生活" title="自主生活"
        onClick={actions.onOpenWorkflow}><IconWorkflow size={17}/><span className="qj-chat-quick-label" aria-hidden="true">生活</span></button>}
      {props.nextChatAssistant && <button type="button" className="qj-icon qj-switch-assistant qj-chat-quick-btn" aria-label="切换助手" title={'切换到' + props.nextChatAssistantName}
        onClick={actions.onSwitchAssistant}><IconSwitch size={17}/><span className="qj-chat-quick-label" aria-hidden="true">切换</span></button>}
    </div>}
    {props.nextChatAssistant && (view === 'phone-call' || view === 'phone-mood' || view === 'memory-space' || view === 'album') &&
      <button type="button" className="qj-switch-assistant qj-action" aria-label="切换助手" title={'切换到' + props.nextChatAssistantName}
        onClick={actions.onSwitchAssistant}><IconSwitch size={14}/><span>{props.personName}</span></button>}
    {props.settingsHeaderSwitch && <button type="button" className="qj-switch-assistant qj-settings-switch-assistant" aria-label="切换助手"
      disabled={!props.nextSettingsAssistant} title={props.nextSettingsAssistant ? '切换到' + props.nextSettingsAssistantName : props.settingsPersonName}
      onClick={actions.onSwitchSettingsAssistant}><IconSwitch size={14}/><span>{props.settingsPersonName}</span></button>}
    {props.phoneShareVisible && <button type="button" className="qj-phone-top-action qj-action" onClick={actions.onSharePhoneWidget}><IconShare size={15}/>发到对话</button>}
    {props.vendorActionsVisible && <div id="vendor-detail-top-actions" className="qj-vendor-top-actions"/>}
    <PaperHeaderPrint slot={props.headerArtSlot} appearance={props.headerAppearance}/>
  </>
})
