import { Fragment, memo, useLayoutEffect, useRef, type MutableRefObject } from 'react'
import { avatarFrameProps, type AvatarFrameTheme } from './ThemeAvatarFrames'
import { groupWorkflowTraces } from './workflowHandoff.mjs'
import { hasChatTaskLine, isWorkflowTriggerMessage } from './taskChatLine.mjs'
import { callsForReply, type ToolCallRecord } from './toolCalls'
import { ChatWaitingIndicator } from './ChatWaitingIndicator'
import { ChatTaskLine } from './ChatTaskLine'
import { splitGardenInstructionEcho } from './workflowGarden.mjs'
import { ChatWidget } from './PhoneDesktop'
import { VoiceMessage } from './VoiceMessage'
import type { VoiceRecognitionFailure } from './voiceRecognitionFallback.mjs'
import { MessageActionBar } from './MessageActionBar'
import { MessageReasoning } from './MessageReasoning'
import { MessageToolTrace } from './MessageToolTrace'
import { TokenUsageDetails } from './TokenUsageDetails'
import { RichText } from './RichText'
import { TagletMessageText } from './TagletCards'
import { stripTagletCards, type TagletResolution, type TagletResolutions } from './tagletCards.mjs'
import { cleanupMessageText } from './messageCleanup.mjs'
import { assetUrl } from './apiBase.mjs'
import { chatTimeDivider, messageDate, messageDetailTime, type ChatDisplayPrefs } from './chatDisplayPrefs.mjs'
import { SugarJarScopeContext } from './sugarJarContext'
import { isPrivateMemory } from './memoryPrivacy.mjs'
import type { TokenMessage } from './tokenUsageHistory'
import type { WidgetBridge } from './phoneWidgetBridge.mjs'

// One history row is memoised: during streaming only the generating
// message object changes identity, so every other row skips rendering
// (no markdown re-parse, no bubble rebuild). Callbacks arrive through a
// single stable actions object whose implementations delegate to the
// latest AppLayout state via refs, so a skipped row never holds a stale
// closure. Arrays that are rebuilt per list render (tool calls, workflow
// traces) compare element-wise in the memo comparator below.

export type ChatAttachment = {
  name: string; type: string; size: number; preview?: string; dataUrl?: string
  textContent?: string; assetId?: string; widgetId?: string; sticker?: boolean
  voiceTranscript?: string; voiceRecognitionFailure?: VoiceRecognitionFailure
}
export type ChatMessageView = TokenMessage & {
  content: string; toolRunId?: string | null; toolTraceAlways?: boolean; reasoning?: string
  contextNote?: string; taskDetails?: string; workflowFolded?: boolean
  historyVisionNotice?: string; attachments?: ChatAttachment[]; taskRunId?: string
  // 互动卡片已选状态，按 blockKey 记在消息上，随消息落盘/备份。
  tagletChoices?: TagletResolutions
}

export type ChatMessageActions = {
  openMessageAction: (actionId: string, photo?: number) => void
  closeMessageAction: () => void
  toggleSelected: (id: string) => void
  openChatPhoto: (attachment: ChatAttachment, trigger: HTMLElement) => void
  saveChatPhoto: (attachment: ChatAttachment, message: ChatMessageView, index: number) => void
  copyMessage: (content: string) => void
  speakMessage: (content: string) => void
  confirmDeleteMessage: (id: string) => void
  editMessage: (message: ChatMessageView) => void
  selectMessage: (id: string) => void
  regenerateMessage: (id: string) => void
  openHearingSetup: () => void
  translateReasoning?: (text: string) => Promise<string>
  phoneWidgetEvent?: WidgetBridge
  chooseTaglet?: (messageId: string, blockKey: string, resolution: TagletResolution, sendText: string) => void
}

type PressState = { timer: ReturnType<typeof setTimeout> | null; start: { x: number; y: number }; suppress: boolean }

type RowProps = {
  message: ChatMessageView
  index: number
  scope: string
  person: string
  personName: string
  assistantAvatarSrc?: string
  userAvatar?: string
  userName?: string
  avatarFrameTheme?: AvatarFrameTheme
  display: ChatDisplayPrefs
  stickerSources: ReadonlySet<string>
  calls: ToolCallRecord[]
  workflowTrace?: ChatMessageView[]
  divider: string
  detailTime: string
  dateIso?: string
  waiting: boolean
  generationLabel: string
  selecting: boolean
  selected: boolean
  actionOpen: boolean
  actionPhoto?: number
  showInfo: boolean
  regeneratable: boolean
  sending?: boolean
  generatingMessageId?: string
  privateConversation: boolean
  sharedWidgetId?: string | null
  sharedWidgetPersonMatches: boolean
  hasEditHandler: boolean
  hasEditAndResend: boolean
  hasDelete: boolean
  hasSpeak: boolean
  hasRegenerate: boolean
  hasTranslate: boolean
  hasPhoneWidgetEvent: boolean
  hasTagletChoose: boolean
  // Attachment blob URLs resolve asynchronously; a warm tick must repaint rows.
  attachmentTick: number
  press: MutableRefObject<PressState>
  actions: ChatMessageActions
}

function sameArray(a: unknown, b: unknown) {
  if (a === b) return true
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false
  return a.every((item, i) => item === b[i])
}

function rowPropsEqual(previous: RowProps, next: RowProps) {
  // 225 比较器收窄：generatingMessageId/attachmentTick/sharedWidgetId
  // 只在影响本行时才算变化，流式期间不再全行重渲染。
  const id = next.message.id
  if ((previous.generatingMessageId === id) !== (next.generatingMessageId === id)) return false
  const hasAttachments = (next.message.attachments?.length ?? 0) > 0
  if (hasAttachments && previous.attachmentTick !== next.attachmentTick) return false
  const widgetIds = hasAttachments
    ? next.message.attachments!.filter(a => a.type === 'application/x-qijian-widget').map(a => a.widgetId || a.assetId)
    : []
  if (widgetIds.length && widgetIds.includes(previous.sharedWidgetId ?? '') !== widgetIds.includes(next.sharedWidgetId ?? '')) return false
  const keys = Object.keys(next) as Array<keyof RowProps>
  if (keys.length !== Object.keys(previous).length) return false
  return keys.every(key => key === 'generatingMessageId' || key === 'attachmentTick' || key === 'sharedWidgetId'
    ? true
    : key === 'calls' || key === 'workflowTrace'
      ? sameArray(previous[key], next[key])
      : previous[key] === next[key])
}

const ChatMessageRow = memo(function ChatMessageRow(props: RowProps) {
  const m = props.message
  const { display, scope, person, selecting, actions, press } = props
  const cancelPress = () => {
    if (press.current.timer !== null) { clearTimeout(press.current.timer); press.current.timer = null }
  }
  const isPlayableVoice = (a: ChatAttachment) => a.type?.startsWith('audio/') && Boolean(a.preview || a.dataUrl || a.assetId)
  const voiceBars = m.attachments?.filter(isPlayableVoice).map((a, j) =>
    <VoiceMessage key={a.assetId || j} transcript={a.voiceTranscript}
      recognitionFailure={m.role === 'user' ? a.voiceRecognitionFailure : undefined}
      onConfigureHearing={m.role === 'user' ? actions.openHearingSetup : undefined}
      src={assetUrl(a.preview || a.dataUrl || '/api/attachments/' + encodeURIComponent(a.assetId || ''))}/>
  ) || []
  const hasVoice = voiceBars.length > 0
  const workflowFolded = m.workflowFolded === true && m.id?.startsWith('workflow-output:')
  const cleaned = cleanupMessageText(m.content || '')
  const echo = m.role === 'assistant' && cleaned.includes('现在是你的花园时间') ? splitGardenInstructionEcho(cleaned) : null
  const text = echo?.content ?? cleaned
  const workflowTrace = props.workflowTrace
  const instruction = m.taskDetails || echo?.instruction
  const taskLine = workflowTrace
    ? <ChatTaskLine kiteKey={m.id || m.at || ''} caption="工作流 · 触发" label={workflowTrace.some(step => step.workflowFolded) ? '工作流记录' : '工作流指令'}>
      {workflowTrace.map(step => <Fragment key={step.id}>
        {!!step.taskDetails && <><small>{step.taskRunId?.endsWith(':handoff') ? '助手回执' : '运行指令'}</small><p>{step.taskDetails}</p></>}
        {step.workflowFolded && <><small>结果</small><p>{step.content}</p></>}
      </Fragment>)}
    </ChatTaskLine>
    : echo?.instruction ? <ChatTaskLine kiteKey={m.id || m.at || ''} caption="工作流 · 触发" label="工作流指令"><small>运行指令</small><p>{instruction}</p></ChatTaskLine>
    : hasChatTaskLine(m) ? <ChatTaskLine label={m.contextNote === '定时任务' ? '定时任务记录' : '任务详情'}
        caption={isWorkflowTriggerMessage(m) ? '工作流 · 触发' : m.contextNote === '定时任务' ? '定时任务 · 触发' : '任务 · 触发'}
        kiteKey={isWorkflowTriggerMessage(m) ? m.id || m.at || '' : undefined}><small>{m.contextNote || '定时任务'}</small><p>{instruction || m.contextNote || '定时任务'}</p></ChatTaskLine> : null
  const showReasoning = Boolean(display.showReasoning && m.reasoning)
  const calls = props.calls
  const waiting = props.waiting
  const files = m.attachments?.filter(a => !isPlayableVoice(a)) || []
  const photos = files.flatMap((a, index) => a.type?.startsWith('image/') && (a.preview || a.dataUrl || a.assetId) ? [index] : [])
  const isSticker = (a: ChatAttachment) => a.sticker ?? a.name === '图片表情'
  const photoSet = new Set(photos)
  const stickerIndexes = new Set(photos.filter(index => isSticker(files[index])))
  const voiceOnly = hasVoice && !text && !showReasoning && !calls.length && !m.taskRunId && !stickerIndexes.size
  const actionId = m.id || 'legacy-photo:' + String(props.index)
  const openMessageAction = (target: HTMLElement) => {
    if (selecting || (!m.id && !photos.length)) return
    const index = target.closest<HTMLElement>('[data-chat-photo]')?.dataset.chatPhoto
    const photo = index === undefined ? (photos.length === 1 ? photos[0] : undefined) : Number(index)
    if (m.id || photo !== undefined) actions.openMessageAction(actionId, photo)
  }
  const actionPhoto = props.actionPhoto
  const canPreviewPhoto = (attachment: ChatAttachment) => !selecting && !isSticker(attachment)
  // Keep original attachment indexes for the long-press and photo actions.
  const renderAttachment = (a: ChatAttachment, j: number) => <div key={j} className="qj-message-attachment">{a.type === 'application/x-qijian-widget' ? <ChatWidget person={person} id={a.widgetId || a.assetId || ''} onEvent={props.hasPhoneWidgetEvent ? actions.phoneWidgetEvent : undefined} expanded={props.sharedWidgetPersonMatches && props.sharedWidgetId === (a.widgetId || a.assetId)}/> : photoSet.has(j) ? <img loading="lazy" decoding="async" src={assetUrl(a.preview || a.dataUrl || '/api/attachments/' + encodeURIComponent(a.assetId || ''))} alt={a.name}
  className={isSticker(a) ? 'qj-chat-sticker' : undefined} data-chat-photo={j} draggable={false} tabIndex={!selecting ? 0 : undefined}
  role={canPreviewPhoto(a) ? 'button' : undefined} aria-haspopup={canPreviewPhoto(a) ? 'dialog' : undefined}
  data-chat-photo-open={canPreviewPhoto(a) ? '' : undefined}
  onClick={e => {
    if (canPreviewPhoto(a) && (!press.current.suppress || e.detail === 0)) actions.openChatPhoto(a, e.currentTarget)
  }}
  onKeyDown={e => {
    if (selecting) return
    if (e.key === 'ContextMenu' || e.key === 'F10' && e.shiftKey || e.key === 'Enter' && !canPreviewPhoto(a)) {
      e.preventDefault(); openMessageAction(e.currentTarget)
    } else if (canPreviewPhoto(a) && (e.key === 'Enter' || e.key === ' ')) {
      e.preventDefault(); actions.openChatPhoto(a, e.currentTarget)
    }
  }}
/> : <span>{a.name}</span>}</div>
  const inBubbleStickers = stickerIndexes.size > 0 && <div className="qj-bubble-stickers">
    {[...stickerIndexes].map(index => renderAttachment(files[index], index))}
  </div>
  const externalAttachments = files.map((a, j) => stickerIndexes.has(j) ? null : renderAttachment(a, j))
  // 私聊不显示名字（一对一知道是谁）；群聊在 CompanionCircle 保留名字。
  const detailTime = props.detailTime
  const bubbleUsage = m.role === 'assistant' && display.token ? m.usage : undefined
  const showInfo = props.showInfo
  return <Fragment>
    {props.divider && <time className="qj-chat-time-divider qj-no-chevron" data-no-chevron="" dateTime={props.dateIso}>{props.divider}</time>}
    {taskLine}
    {(!workflowFolded && (!echo?.instruction || text || hasVoice || files.length > 0)) && <div data-message-id={m.id||undefined} className={'qj-message ' + (selecting ? 'selecting ' : '') + (m.role === 'user' ? 'mine' : 'from')}
    onPointerDown={e => {
      const target = e.target as HTMLElement
      if (e.button !== 0 || (!m.id && !photos.length) || selecting || target.closest('button,input,textarea,summary')) return
      cancelPress(); press.current.suppress = false; press.current.start = { x: e.clientX, y: e.clientY }
      press.current.timer = setTimeout(() => { press.current.suppress = true; openMessageAction(target); press.current.timer = null }, 500)
    }}
    onPointerMove={e => { if (press.current.timer !== null && Math.hypot(e.clientX - press.current.start.x, e.clientY - press.current.start.y) > 10) { press.current.suppress = true; cancelPress() } }}
    onPointerUp={cancelPress} onPointerCancel={cancelPress} onPointerLeave={cancelPress}
    onContextMenu={e => { if ((e.target as HTMLElement).closest('[data-chat-info-control], .qj-message-info')) return; if (m.id || photos.length) { e.preventDefault(); cancelPress(); press.current.suppress = true; openMessageAction(e.target as HTMLElement) } }}
    onClickCapture={event => {
      if (!selecting || !m.id || (event.target as HTMLElement).closest('.qj-select-rail')) return
      event.preventDefault(); event.stopPropagation(); actions.toggleSelected(m.id)
    }}
    onClick={event => {
      // 点一下气泡切换操作栏；长按刚触发/拖动滚动后的 click 不算点按。
      if (selecting || press.current.suppress || (!m.id && !photos.length)) return
      const target = event.target as HTMLElement
      if (!target.closest('.qj-message-content')) return
      if (target.closest('button,input,textarea,select,summary,a,[role="button"],[data-chat-photo-open],.qj-message-actions,.qj-message-info,.qj-html-preview,.reasoning,iframe')) return
      if (window.getSelection()?.toString()) return
      if (props.actionOpen) actions.closeMessageAction()
      else openMessageAction(target)
    }}>
    {selecting && m.id && <label className="qj-select-rail"><input type="checkbox" checked={props.selected}
      aria-label={'选择第 ' + (props.index + 1) + ' 条消息'} onChange={() => actions.toggleSelected(m.id!)}/></label>}{m.role !== 'user' && display.assistantAvatar && <span className="qj-avatar" {...avatarFrameProps(props.avatarFrameTheme, props.personName, false, display.avatarShape !== 'square', person)}>{props.assistantAvatarSrc ? <img src={assetUrl(props.assistantAvatarSrc)} alt=""/> : props.personName.slice(0, 1)}</span>}
{waiting ? <ChatWaitingIndicator label={props.generationLabel}/> : <div className="qj-message-content">{m.role === 'assistant' ? ((text || m.reasoning || calls.length || hasVoice || stickerIndexes.size || !m.attachments?.length) ? <div className={'qj-ai-bubble' + (voiceOnly ? ' qj-voice-only' : '')}>{showReasoning && m.reasoning && <MessageReasoning key={scope + m.id} source={m.reasoning}
  onTranslate={m.id && props.hasTranslate ? actions.translateReasoning : undefined}/>}<MessageToolTrace calls={calls}/>{text && <SugarJarScopeContext.Provider value={m.id && m.id !== props.generatingMessageId && !isPrivateMemory(m) && !props.privateConversation ? person : null}><TagletMessageText text={text}
    streaming={Boolean(props.sending && m.id && m.id === props.generatingMessageId)}
    resolutions={m.tagletChoices} disabled={selecting}
    onChoose={props.hasTagletChoose && m.id ? (blockKey, resolution, sendText) => actions.chooseTaglet?.(m.id!, blockKey, resolution, sendText) : undefined}
    renderText={segment => <RichText text={segment} previewHtml stickerSources={props.stickerSources} softWrap/>}/></SugarJarScopeContext.Provider>}
  {hasVoice && <div className="qj-bubble-voices">{voiceBars}</div>}{inBubbleStickers}
</div> : null) : hasVoice ? <div className={'qj-ai-bubble qj-user-voice-bubble' + (voiceOnly ? ' qj-voice-only' : '')}>
  {m.content && <p className="qj-user-voice-text">{m.content}</p>}<div className="qj-bubble-voices">{voiceBars}</div>{inBubbleStickers}
</div> : inBubbleStickers ? <div className="qj-user-sticker-bubble">{m.content && <p>{m.content}</p>}{inBubbleStickers}</div> : m.content ? <p>{m.content}</p> : null}{externalAttachments}
{m.role === 'assistant' && m.historyVisionNotice && <small className="qj-history-vision-notice" role="status">{m.historyVisionNotice}</small>}
{showInfo && <div className="qj-message-info">
  {detailTime && <time dateTime={props.dateIso}>{detailTime}</time>}
  {bubbleUsage && <TokenUsageDetails usage={bubbleUsage}/>}
</div>}
{props.actionOpen && !selecting &&
  <MessageActionBar close={actions.closeMessageAction}
    album={actionPhoto !== undefined && photos.includes(actionPhoto) ? () => { actions.closeMessageAction(); actions.saveChatPhoto(files[actionPhoto], m, actionPhoto) } : undefined}
    edit={m.id && (props.hasEditHandler || (m.role === 'user' && props.hasEditAndResend)) ? () => actions.editMessage(m) : undefined}
    copy={text.trim() ? () => actions.copyMessage(m.role === 'assistant' ? stripTagletCards(text) : m.content) : undefined}
    select={m.id ? () => actions.selectMessage(m.id!) : undefined}
    speak={m.role === 'assistant' && props.hasSpeak && m.content.trim() ? () => { actions.closeMessageAction(); actions.speakMessage(stripTagletCards(cleanupMessageText(m.content))) } : undefined}
    remove={m.id && props.hasDelete ? () => { actions.closeMessageAction(); actions.confirmDeleteMessage(m.id!) } : undefined}
    regenerate={m.id && props.regeneratable && props.hasRegenerate ? () => actions.regenerateMessage(m.id!) : undefined} busy={props.sending}/>}
</div>}{m.role === 'user' && display.userAvatar && <span className="qj-avatar" {...avatarFrameProps(props.avatarFrameTheme, '', true, display.avatarShape !== 'square')}>{props.userAvatar ? <img src={assetUrl(props.userAvatar)} alt=""/> : (props.userName || '我').slice(0, 1)}</span>}</div>}</Fragment>
}, rowPropsEqual)

export type ChatMessageListProps = {
  messages: ChatMessageView[]
  historyStart: number
  onLoadOlder: () => void
  scope: string
  person: string
  personName: string
  assistantAvatarSrc?: string
  userAvatar?: string
  userName?: string
  avatarFrameTheme?: AvatarFrameTheme
  display: ChatDisplayPrefs
  stickerSources: ReadonlySet<string>
  toolCalls: ToolCallRecord[]
  conversationId: string
  sending?: boolean
  generationLabel: string
  generatingMessageId?: string
  selecting: boolean
  selectedIds: string[]
  messageAction: { scope: string; id: string; photo?: number } | null
  shownMessageInfoId?: string | null
  regeneratableMessageId?: string | null
  privateConversation: boolean
  sharedWidget: { person: string; id: string } | null
  hasEditHandler: boolean
  hasEditAndResend: boolean
  hasDelete: boolean
  hasSpeak: boolean
  hasRegenerate: boolean
  hasTranslate: boolean
  hasPhoneWidgetEvent: boolean
  hasTagletChoose: boolean
  attachmentTick: number
  actions: ChatMessageActions
}

const EMPTY_CALLS: ToolCallRecord[] = []
const callsCache = new WeakMap<ChatMessageView, { list: ToolCallRecord[]; conversationId: string; person: string; calls: ToolCallRecord[] }>()

function callsForMessage(props: ChatMessageListProps, m: ChatMessageView): ToolCallRecord[] {
  if (!(props.display.showToolCalls || m.toolTraceAlways) || m.role !== 'assistant' || !m.id) return EMPTY_CALLS
  const cached = callsCache.get(m)
  if (cached && cached.list === props.toolCalls && cached.conversationId === props.conversationId && cached.person === props.person) return cached.calls
  const calls = callsForReply(props.toolCalls, props.conversationId, props.person, m.id, m.toolRunId)
  const stable = calls.length ? calls : EMPTY_CALLS
  callsCache.set(m, { list: props.toolCalls, conversationId: props.conversationId, person: props.person, calls: stable })
  return stable
}

export function ChatMessageList(props: ChatMessageListProps) {
  const press = useRef<PressState>({ timer: null, start: { x: 0, y: 0 }, suppress: false })
  useLayoutEffect(() => () => {
    if (press.current.timer !== null) { clearTimeout(press.current.timer); press.current.timer = null }
  }, [props.scope])
  const visible = props.messages.slice(props.historyStart)
  const workflowTraces = groupWorkflowTraces(visible)
  return <>
    {props.historyStart > 0 && <button type="button" className="qj-history-more" onClick={props.onLoadOlder}>加载更早消息</button>}
    {visible.map((m, i) => {
      const workflowFolded = m.workflowFolded === true && m.id?.startsWith('workflow-output:')
      if (workflowFolded && workflowTraces.hidden.has(m)) return null
      const calls = callsForMessage(props, m)
      const isGenerating = Boolean(props.sending && m.id && m.id === props.generatingMessageId && m.role === 'assistant')
      // This belongs to the exact reply in this conversation, never an older or off-screen request.
      const waiting = isGenerating && !cleanupMessageText(m.content || '') &&
        !(props.display.showReasoning && m.reasoning) && !calls.length && !m.taskRunId && !m.attachments?.length
      const date = messageDate(m)
      const previousDate = i === 0 ? null : messageDate(props.messages[props.historyStart + i - 1])
      const divider = props.display.time && !waiting ? chatTimeDivider(date, previousDate) : ''
      const detailTime = messageDetailTime(date)
      const bubbleUsage = m.role === 'assistant' && props.display.token ? m.usage : undefined
      const actionId = m.id || 'legacy-photo:' + String(props.historyStart + i)
      const canShowInfo = !!(detailTime || bubbleUsage) && !props.selecting
      return <ChatMessageRow key={m.id || props.historyStart + i}
        message={m} index={props.historyStart + i} scope={props.scope} person={props.person}
        personName={props.personName} assistantAvatarSrc={props.assistantAvatarSrc}
        userAvatar={props.userAvatar} userName={props.userName} avatarFrameTheme={props.avatarFrameTheme}
        display={props.display} stickerSources={props.stickerSources} calls={calls}
        workflowTrace={workflowTraces.byHead.get(m)}
        divider={divider} detailTime={detailTime} dateIso={date?.toISOString()}
        waiting={waiting} generationLabel={props.generationLabel}
        selecting={props.selecting} selected={Boolean(m.id && props.selectedIds.includes(m.id))}
        actionOpen={props.messageAction?.scope === props.scope && props.messageAction.id === actionId}
        actionPhoto={props.messageAction?.scope === props.scope && props.messageAction.id === actionId ? props.messageAction.photo : undefined}
        showInfo={canShowInfo && props.shownMessageInfoId === actionId}
        regeneratable={Boolean(m.id && m.id === props.regeneratableMessageId)}
        sending={props.sending} generatingMessageId={props.generatingMessageId}
        privateConversation={props.privateConversation}
        sharedWidgetId={props.sharedWidget?.id ?? null}
        sharedWidgetPersonMatches={props.sharedWidget?.person === props.person}
        hasEditHandler={props.hasEditHandler} hasEditAndResend={props.hasEditAndResend}
        hasDelete={props.hasDelete} hasSpeak={props.hasSpeak} hasRegenerate={props.hasRegenerate}
        hasTranslate={props.hasTranslate} hasPhoneWidgetEvent={props.hasPhoneWidgetEvent} hasTagletChoose={props.hasTagletChoose} attachmentTick={props.attachmentTick}
        press={press} actions={props.actions}/>
    })}
  </>
}
