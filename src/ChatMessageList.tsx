import { Fragment, memo, useLayoutEffect, useRef, type MutableRefObject } from 'react'
import { avatarFrameProps, type AvatarFrameTheme } from './ThemeAvatarFrames'
import { groupWorkflowTraces } from './workflowHandoff.mjs'
import { hasChatTaskLine, isWorkflowTriggerMessage, workflowTriggerCaption } from './taskChatLine.mjs'
import { callsForReply, type ToolCallRecord } from './toolCalls'
import { ChatWaitingIndicator } from './ChatWaitingIndicator'
import { ChatTaskLine } from './ChatTaskLine'
import { splitGardenInstructionEcho } from './workflowHandoff.mjs'
import { ChatWidget } from './PhoneDesktop'
import { VoiceMessage } from './VoiceMessage'
import type { VoiceRecognitionFailure } from './voiceRecognitionFallback.mjs'
import { MessageBubbleMenu, type BubbleMenuItem } from './MessageBubbleMenu'
import { MergedImageStack } from './MergedImages'
import { IconCopy, IconEdit, IconList, IconPhoto, IconQuote, IconRefresh, IconStar, IconTrash } from './icons'
import type { ChatQuote } from './chatQuote.mjs'
import { MessageReasoning } from './MessageReasoning'
import { reasoningDurationLabel } from './messagePresentation.mjs'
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
  voiceTranscript?: string; voiceRecognitionFailure?: VoiceRecognitionFailure; audioObservation?:string; audioAnalysisFailure?:true
}
export type ChatMessageView = TokenMessage & {
  content: string; toolRunId?: string | null; toolTraceAlways?: boolean; reasoning?: string
  contextNote?: string; taskDetails?: string; workflowFolded?: boolean
  quote?: ChatQuote; incomplete?: boolean
  historyVisionNotice?: string; attachments?: ChatAttachment[]; taskRunId?: string
  // 互动卡片已选状态，按 blockKey 记在消息上，随消息落盘/备份。
  tagletChoices?: TagletResolutions
  imageBatchId?: string
}

export type ChatMessageActions = {
  openMessageAction: (actionId: string, photo?: number, selectedText?: string) => void
  closeMessageAction: () => void
  toggleSelected: (id: string) => void
  openChatPhoto: (attachment: ChatAttachment, trigger: HTMLElement, message: ChatMessageView, index: number) => void
  savePhotoToAlbum: (attachment: ChatAttachment, message: ChatMessageView, index: number) => void
  copyMessage: (content: string) => void
  quoteMessage: (message: ChatMessageView, selectedText?: string) => void
  favoriteMessage: (message: ChatMessageView, selectedText?: string) => void
  jumpToQuote: (quote: ChatQuote) => void
  continueMessage: (id: string) => void
  confirmDeleteMessage: (id: string) => void
  editMessage: (message: ChatMessageView) => void
  selectMessage: (id: string) => void
  regenerateMessage: (id: string) => void
  openHearingSetup: () => void
  translateReasoning?: (text: string) => Promise<string>
  phoneWidgetEvent?: WidgetBridge
  chooseTaglet?: (messageId: string, blockKey: string, resolution: TagletResolution, sendText: string) => void
  cancelQueuedMessage?: (messageId: string) => void
  confirmQueuedBatch?: () => void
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
  queuedStatus?: string
  generatingMessageId?: string
  privateConversation: boolean
  sharedWidgetId?: string | null
  sharedWidgetPersonMatches: boolean
  hasEditHandler: boolean
  hasEditAndResend: boolean
  hasDelete: boolean
  hasRegenerate: boolean
  hasContinue: boolean
  continuable: boolean
  conversationId: string
  actionSelectedText?: string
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
    <VoiceMessage key={a.assetId || j} transcript={a.voiceTranscript} observation={a.audioObservation} analysisFailure={a.audioAnalysisFailure} transcriptAfter={m.role==='assistant'}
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
    ? <ChatTaskLine kiteKey={m.id || m.at || ''} caption={workflowTriggerCaption(...workflowTrace.map(step=>step.taskDetails))} label={workflowTrace.some(step => step.workflowFolded) ? '工作流记录' : '工作流指令'}>
      {workflowTrace.map(step => <Fragment key={step.id}>
        {!!step.taskDetails && <><small>{step.taskRunId?.endsWith(':handoff') ? '助手回执' : '运行指令'}</small><p>{step.taskDetails}</p></>}
        {step.workflowFolded && <><small>结果</small><p>{step.content}</p></>}
      </Fragment>)}
    </ChatTaskLine>
    : echo?.instruction ? <ChatTaskLine kiteKey={m.id || m.at || ''} caption={workflowTriggerCaption(instruction)} label="工作流指令"><small>运行指令</small><p>{instruction}</p></ChatTaskLine>
    : hasChatTaskLine(m) ? <ChatTaskLine label={m.contextNote === '定时任务' ? '定时任务记录' : '任务详情'}
        caption={m.contextNote?.startsWith('游戏屋 · ')?m.contextNote:isWorkflowTriggerMessage(m) ? workflowTriggerCaption(m.taskDetails) : m.contextNote === '定时任务' ? '定时任务 · 触发' : '任务 · 触发'}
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
    // 选中了气泡里的部分文字再轻点/长按：引用/收藏只带选中那句。
    const selection = window.getSelection()
    const selectedText = selection && !selection.isCollapsed &&
      target.closest('.qj-message')?.contains(selection.anchorNode)
      ? selection.toString().trim() : undefined
    if (m.id || photo !== undefined) actions.openMessageAction(actionId, photo, selectedText || undefined)
  }
  const canPreviewPhoto = (attachment: ChatAttachment) => !selecting && !isSticker(attachment)
  // Keep original attachment indexes for the long-press and photo actions.
  const renderAttachment = (a: ChatAttachment, j: number, stackCover=false) => <div key={j} className="qj-message-attachment">{a.type === 'application/x-qijian-widget' ? <ChatWidget person={person} id={a.widgetId || a.assetId || ''} onEvent={props.hasPhoneWidgetEvent ? actions.phoneWidgetEvent : undefined} expanded={props.sharedWidgetPersonMatches && props.sharedWidgetId === (a.widgetId || a.assetId)}/> : photoSet.has(j) ? <img loading="lazy" decoding="async" src={assetUrl(a.preview || a.dataUrl || '/api/attachments/' + encodeURIComponent(a.assetId || ''))} alt={a.name}
  className={isSticker(a) ? 'qj-chat-sticker' : undefined} data-chat-photo={j} draggable={false} tabIndex={!selecting&&!stackCover ? 0 : undefined}
  role={!stackCover&&canPreviewPhoto(a) ? 'button' : undefined} aria-haspopup={!stackCover&&canPreviewPhoto(a) ? 'dialog' : undefined}
  data-chat-photo-open={!stackCover&&canPreviewPhoto(a) ? '' : undefined}
  onClick={e => {
    if (!stackCover && canPreviewPhoto(a) && (!press.current.suppress || e.detail === 0)) actions.openChatPhoto(a, e.currentTarget, m, j)
  }}
  onKeyDown={e => {
    if (selecting||stackCover) return
    if (e.key === 'ContextMenu' || e.key === 'F10' && e.shiftKey || e.key === 'Enter' && !canPreviewPhoto(a)) {
      e.preventDefault(); openMessageAction(e.currentTarget)
    } else if (canPreviewPhoto(a) && (e.key === 'Enter' || e.key === ' ')) {
      e.preventDefault(); actions.openChatPhoto(a, e.currentTarget, m, j)
    }
  }}
/> : <span>{a.name}</span>}</div>
  const inBubbleStickers = stickerIndexes.size > 0 && <div className="qj-bubble-stickers">
    {[...stickerIndexes].map(index => renderAttachment(files[index], index))}
  </div>
  const mergedPhotos = display.mergeSentImages && m.imageBatchId
    ? photos.filter(index => !stickerIndexes.has(index)) : []
  const externalAttachments = mergedPhotos.length > 3
    ? <>{files.map((a, j) => stickerIndexes.has(j) || mergedPhotos.includes(j) ? null : renderAttachment(a, j))}
      <MergedImageStack count={mergedPhotos.length} cover={renderAttachment(files[mergedPhotos[0]],mergedPhotos[0],true)} disabled={selecting} isClickSuppressed={()=>press.current.suppress}>
        {mergedPhotos.map(index => renderAttachment(files[index], index))}
      </MergedImageStack></>
    : files.map((a, j) => stickerIndexes.has(j) ? null : renderAttachment(a, j))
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
      if (target.closest('button,input,textarea,select,summary,a,[role="button"],[data-chat-photo-open],.qj-bubble-menu,.qj-message-info,.qj-html-preview,.reasoning,iframe')) return
      if (props.actionOpen) actions.closeMessageAction()
      else openMessageAction(target)
    }}>
    {selecting && m.id && <label className="qj-select-rail"><input type="checkbox" checked={props.selected}
      aria-label={'选择第 ' + (props.index + 1) + ' 条消息'} onChange={() => actions.toggleSelected(m.id!)}/></label>}{m.role !== 'user' && display.assistantAvatar && <span className="qj-avatar" {...avatarFrameProps(props.avatarFrameTheme, props.personName, false, display.avatarShape !== 'square', person)}>{props.assistantAvatarSrc ? <img src={assetUrl(props.assistantAvatarSrc)} alt=""/> : props.personName.slice(0, 1)}</span>}
{waiting ? <ChatWaitingIndicator label={props.generationLabel}/> : <div className="qj-message-content">{m.quote && <button type="button" className="qj-quote-block" aria-label={'引用：'+m.quote.text.slice(0,40)+'，点按跳回原处'} onClick={event=>{event.stopPropagation();actions.jumpToQuote(m.quote!)}}><b>{m.quote.authorName}</b><i>{m.quote.text}</i></button>}{m.role === 'assistant' ? ((text || m.reasoning || calls.length || hasVoice || stickerIndexes.size || !m.attachments?.length) ? <div className={'qj-ai-bubble' + (voiceOnly ? ' qj-voice-only' : '')}>{showReasoning && m.reasoning && <MessageReasoning key={scope + m.id} source={m.reasoning}
  durationLabel={reasoningDurationLabel(m.usage, display.showReasoningDuration) || undefined}
  autoTranslate={Boolean(display.autoTranslateReasoning && m.id && m.id !== props.generatingMessageId)}
  onTranslate={m.id && props.hasTranslate ? actions.translateReasoning : undefined}/>}<MessageToolTrace calls={calls}/>{text && <SugarJarScopeContext.Provider value={{assistantId:person,conversationId:props.conversationId,messageId:m.id,authorName:props.personName,canFavorite:!!m.id&&m.id!==props.generatingMessageId,private:isPrivateMemory(m)||props.privateConversation}}><TagletMessageText text={text}
    streaming={Boolean(props.sending && m.id && m.id === props.generatingMessageId)}
    resolutions={m.tagletChoices} disabled={selecting}
    onChoose={props.hasTagletChoose && m.id ? (blockKey, resolution, sendText) => actions.chooseTaglet?.(m.id!, blockKey, resolution, sendText) : undefined}
    renderText={segment => <RichText text={segment} previewHtml stickerSources={props.stickerSources} softWrap/>}/></SugarJarScopeContext.Provider>}
  {hasVoice && <div className="qj-bubble-voices">{voiceBars}</div>}{inBubbleStickers}
</div> : null) : hasVoice ? <div className={'qj-ai-bubble qj-user-voice-bubble' + (voiceOnly ? ' qj-voice-only' : '')}>
  {m.content && <p className="qj-user-voice-text">{m.content}</p>}<div className="qj-bubble-voices">{voiceBars}</div>{inBubbleStickers}
</div> : inBubbleStickers ? <div className="qj-user-sticker-bubble">{m.content && <p>{m.content}</p>}{inBubbleStickers}</div> : m.content ? <p>{m.content}</p> : null}{externalAttachments}
{(props.queuedStatus==='pending'||props.queuedStatus==='needs_review') && <small className="qj-queued-mark" role="status">{props.queuedStatus==='needs_review'?'等待确认':'已排队'}</small>}
{m.role === 'assistant' && m.historyVisionNotice && <small className="qj-history-vision-notice" role="status">{m.historyVisionNotice}</small>}
{showInfo && <div className="qj-message-info">
  {detailTime && <time dateTime={props.dateIso}>{detailTime}</time>}
  {bubbleUsage && <TokenUsageDetails usage={bubbleUsage}/>}
</div>}
{props.continuable && props.hasContinue && !props.sending && <div className="qj-continue-row"><button type="button" className="qj-continue-button" onClick={event=>{event.stopPropagation();if(m.id)actions.continueMessage(m.id)}}>继续生成</button></div>}
{props.actionOpen && !selecting && (() => {
  const plain = m.role === 'assistant' ? stripTagletCards(text) : m.content
  const items: BubbleMenuItem[] = []
  if (m.id && plain.trim()) items.push({id:'quote',label:'引用',icon:<IconQuote size={16}/>,onClick:()=>actions.quoteMessage(m,props.actionSelectedText)})
  if (m.id && plain.trim()) items.push({id:'favorite',label:'收藏',icon:<IconStar size={16}/>,onClick:()=>actions.favoriteMessage(m,props.actionSelectedText)})
  if (plain.trim()) items.push({id:'copy',label:'复制',icon:<IconCopy size={16}/>,onClick:()=>actions.copyMessage(props.actionSelectedText||plain)})
  // 长按图片/贴纸存私人相册：贴纸打不开大图查看器，这是它唯一的存相册入口，
  // 菜单统一时曾漏掉（actionPhoto 只传不用）。
  if (props.actionPhoto!==undefined&&files[props.actionPhoto]) items.push({id:'album',label:'存入相册',icon:<IconPhoto size={16}/>,onClick:()=>actions.savePhotoToAlbum(files[props.actionPhoto!],m,props.actionPhoto!)})
  if (m.id && props.queuedStatus!=='running' && (props.hasEditHandler || (m.role === 'user' && props.hasEditAndResend))) items.push({id:'edit',label:'编辑',icon:<IconEdit size={16}/>,onClick:()=>actions.editMessage(m)})
  if (m.id) items.push({id:'select',label:'多选',icon:<IconList size={16}/>,onClick:()=>actions.selectMessage(m.id!)})
  if (m.id && props.regeneratable && props.hasRegenerate) items.push({id:'regenerate',label:'重生成',icon:<IconRefresh size={16}/>,disabled:props.sending,onClick:()=>actions.regenerateMessage(m.id!)})
  // 排队气泡接住前可撤回；等待确认批次可整批发送（不回输入框上方条）。
  if (m.id && (props.queuedStatus==='pending'||props.queuedStatus==='needs_review')) items.push({id:'cancel-queued',label:'撤回排队',icon:<IconTrash size={16}/>,danger:true,onClick:()=>{actions.closeMessageAction();actions.cancelQueuedMessage?.(m.id!)}})
  if (m.id && props.queuedStatus==='needs_review') items.push({id:'confirm-batch',label:'整批发送',icon:<IconRefresh size={16}/>,disabled:props.sending,onClick:()=>{actions.closeMessageAction();actions.confirmQueuedBatch?.()}})
  if (m.id && props.hasDelete && !props.queuedStatus) items.push({id:'delete',label:'删除',icon:<IconTrash size={16}/>,danger:true,onClick:()=>{actions.closeMessageAction();actions.confirmDeleteMessage(m.id!)}})
  return <MessageBubbleMenu items={items} mine={m.role==='user'}/>
})()}
</div>}{m.role === 'user' && display.userAvatar && <span className="qj-avatar" {...avatarFrameProps(props.avatarFrameTheme, '', true, display.avatarShape !== 'square')}>{props.userAvatar ? <img src={assetUrl(props.userAvatar)} alt=""/> : (props.userName || '我').slice(0, 1)}</span>}</div>}</Fragment>
}, rowPropsEqual)

export type ChatMessageListProps = {
  messages: ChatMessageView[]
  historyStart: number
  historyEnd?: number
  onLoadOlder: () => void
  onLoadNewer?: () => void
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
  queuedStatuses?: Record<string,string>
  generationLabel: string
  generatingMessageId?: string
  selecting: boolean
  selectedIds: string[]
  messageAction: { scope: string; id: string; photo?: number; selectedText?: string } | null
  shownMessageInfoId?: string | null
  regeneratableMessageIds?: ReadonlySet<string>
  privateConversation: boolean
  sharedWidget: { person: string; id: string } | null
  hasEditHandler: boolean
  hasEditAndResend: boolean
  hasDelete: boolean
  hasRegenerate: boolean
  hasContinue: boolean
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
  const visible = props.messages.slice(props.historyStart,props.historyEnd)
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
        regeneratable={Boolean(m.id && props.regeneratableMessageIds?.has(m.id) && m.id !== props.generatingMessageId)}
        sending={props.sending} queuedStatus={m.id?props.queuedStatuses?.[m.id]:undefined} generatingMessageId={props.generatingMessageId}
        privateConversation={props.privateConversation}
        sharedWidgetId={props.sharedWidget?.id ?? null}
        sharedWidgetPersonMatches={props.sharedWidget?.person === props.person}
        hasEditHandler={props.hasEditHandler} hasEditAndResend={props.hasEditAndResend}
        hasDelete={props.hasDelete} hasRegenerate={props.hasRegenerate} hasContinue={props.hasContinue}
        continuable={Boolean(m.id && m.incomplete && props.messages.at(-1)?.id === m.id)}
        conversationId={props.conversationId}
        actionSelectedText={props.messageAction?.scope === props.scope && props.messageAction.id === actionId ? props.messageAction.selectedText : undefined}
        hasTranslate={props.hasTranslate} hasPhoneWidgetEvent={props.hasPhoneWidgetEvent} hasTagletChoose={props.hasTagletChoose} attachmentTick={props.attachmentTick}
        press={press} actions={props.actions}/>
    })}
    {props.historyEnd!==undefined&&props.historyEnd<props.messages.length&&<button type="button" className="qj-history-more" onClick={props.onLoadNewer}>加载更新消息</button>}
  </>
}
