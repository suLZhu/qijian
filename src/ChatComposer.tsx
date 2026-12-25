import { useLayoutEffect, useSyncExternalStore, type CSSProperties, type RefObject } from 'react'
import { getChatDraft, setChatDraft, subscribeChatDraft } from './chatDrafts.mjs'
import { useChatComposerIme } from './useChatComposerIme'
import { observeComposerSize } from './composerSizing'
import { ExpandableTextarea } from './ExpandableTextarea'
import { ChatNotebookButton, type InsertChatNote } from './ChatNotebook'
import { ChatQuickToolTile } from './ChatQuickToolTile'
import { PaperFooterPrint } from './PaperHeaderPrint'
import { IconCamera, IconChart, IconClose, IconEdit, IconEmoji, IconFile, IconGrid, IconMic, IconPhoto, IconPlug, IconPlus, IconSearch, IconSend, IconStop } from './icons'
import type { VoiceRecognitionFailure } from './voiceRecognitionFallback.mjs'
import type { ChatQuote } from './chatQuote.mjs'

// The composer owns the draft subscription: typing re-renders only this
// component, never the message list, sidebar or top bar. In the real app
// the draft lives in the chatDrafts store (persisted per scope); browser
// fixtures may still drive it as a controlled prop, which takes precedence
// when provided. Panel open/close state stays in AppLayout because the
// back-button stack and outside-tap dismissal coordinate across panels.

export type ComposerAttachment = {
  name: string; type: string; size: number; preview?: string; dataUrl?: string
  textContent?: string; assetId?: string; widgetId?: string; sticker?: boolean
  voiceTranscript?: string; voiceRecognitionFailure?: VoiceRecognitionFailure
}

export type ChatComposerProps = {
  scope: string
  style?: CSSProperties
  personName: string
  composeRef: RefObject<HTMLTextAreaElement | null>
  controlledDraft?: string
  onControlledDraftChange?: (value: string) => void
  sending?: boolean
  attachments: ComposerAttachment[]
  setAttachments: (update: ComposerAttachment[] | ((old: ComposerAttachment[]) => ComposerAttachment[])) => void
  readingFiles: boolean
  voiceMode: boolean
  voiceReady: boolean
  voiceScopeActive: boolean
  onVoicePressStart: () => void
  onVoicePressEnd: () => void
  onShowKeyboard: () => void
  onShowVoice: () => void
  toolsOpen: boolean
  emojiOpen: boolean
  toolsButtonRef: RefObject<HTMLButtonElement | null>
  emojiButtonRef: RefObject<HTMLButtonElement | null>
  attachmentActionsRef: RefObject<HTMLDivElement | null>
  onToggleTools: () => void
  onToggleEmoji: () => void
  notebook?: {
    panelHost: () => HTMLElement | null
    beforeOpen: () => void
    insert: InsertChatNote
  } | null
  modelLabel?: string
  hasModelPicker: boolean
  hasBinding: boolean
  onPickCamera: () => void
  onPickAlbum: () => void
  onPickFile: () => void
  onOpenBinding: () => void
  onOpenTokens: () => void
  onOpenModel: () => void
  onOpenSearch?: () => void
  quote?: ChatQuote | null
  onClearQuote?: () => void
  onSend?: (text: string, attachments: ComposerAttachment[], onUserAccepted?: () => void, preserveDraft?: boolean) => void | Promise<unknown>
  onStop?: () => void
  submitLockRef: RefObject<symbol | null>
  isVisibleScope: () => boolean
  onJumpLatest: () => void
  // Inputs that used to retrigger the composer sizing effect from AppLayout.
  selectionScope?: string
  voiceScope?: string | null
  appearanceStyle?: CSSProperties
  assistantAppearanceStyle?: CSSProperties
  notebookHostRef: RefObject<HTMLDivElement | null>
}

export function ChatComposer(props: ChatComposerProps) {
  const { scope, composeRef } = props
  const storeDraft = useSyncExternalStore(
    listener => subscribeChatDraft(scope, listener),
    () => getChatDraft(scope),
    () => getChatDraft(scope),
  )
  const draft = props.controlledDraft ?? storeDraft
  const setDraftValue = (value: string) => {
    if (props.controlledDraft !== undefined) props.onControlledDraftChange?.(value)
    else setChatDraft(scope, value)
  }
  const ime = useChatComposerIme(composeRef, setDraftValue, 'chat' + scope)
  useLayoutEffect(
    () => observeComposerSize(composeRef.current),
    [draft, scope, props.selectionScope, props.voiceScope, props.appearanceStyle, props.assistantAppearanceStyle],
  )
  const { attachments, setAttachments, readingFiles } = props
  const submit = async () => {
    const field = composeRef.current
    if (props.submitLockRef.current || readingFiles || !props.onSend) return
    const lock = Symbol()
    props.submitLockRef.current = lock
    const unlock = () => { if (props.submitLockRef.current === lock) props.submitLockRef.current = null }
    try {
      const current = ime.readText(draft)
      const text = (typeof current === 'string' ? current : await current).trim()
      if (!props.isVisibleScope() || composeRef.current !== field) return
      if (!text && !attachments.length) return
      let accepted = false
      const onAccepted = () => {
        if (accepted) return
        accepted = true
        unlock() // allow one new draft to be queued while the reply streams
        if (attachments.length) setAttachments(old => old.filter(attachment => !attachments.includes(attachment)))
        if (props.isVisibleScope()) props.onJumpLatest()
      }
      const result = await props.onSend(text, attachments, onAccepted)
      if (result === 'ok') onAccepted()
    } finally { unlock() }
  }
  return <div className="qj-composer assistant-theme-scope" style={props.style}><PaperFooterPrint slot="chat"/>
      {props.quote && <div className="qj-quote-bar" role="note" aria-label="正在引用">
        <span><b>{props.quote.authorName}</b><i>{props.quote.text}</i></span>
        <button type="button" className="qj-icon" aria-label="取消引用" onClick={props.onClearQuote}><IconClose size={15}/></button>
      </div>}
      <div className="qj-compose-box qj-compact-compose-box">
      {props.voiceMode && props.voiceReady
        ? <button type="button" className="qj-hold-talk" aria-label="按住说话" aria-pressed={props.voiceScopeActive}
          onPointerDown={e => { e.preventDefault(); props.onVoicePressStart() }}
          onPointerUp={() => props.onVoicePressEnd()} onPointerLeave={() => { if (props.voiceScopeActive) props.onVoicePressEnd() }}
          onPointerCancel={() => props.onVoicePressEnd()}
          onContextMenu={e => e.preventDefault()}>{props.voiceScopeActive ? '松开 结束' : '按住 说话'}</button>
        : <ExpandableTextarea key={scope} textareaRef={composeRef} className="qj-compose-input" value={draft} onChange={e => setDraftValue(e.target.value)} {...ime.fieldEvents} placeholder={'给' + props.personName + '发消息…'} rows={1} aria-label="输入消息"/>}
      <div className="qj-compose-actions">
        <button ref={props.toolsButtonRef} type="button" className="qj-icon qj-compose-plus" aria-label="聊天工具" aria-expanded={props.toolsOpen}
        onClick={() => { composeRef.current?.blur(); props.onToggleTools() }}>
        {props.toolsOpen ? <IconClose size={18}/> : <IconPlus size={18}/>}
      </button>
        <span className="qj-compose-spacer" aria-hidden="true"/>
        {props.onOpenSearch && <button type="button" className="qj-icon" aria-label="搜历史" title="搜历史" onClick={props.onOpenSearch}><IconSearch size={18}/></button>}
        {props.notebook && <ChatNotebookButton key={scope} panelHost={props.notebook.panelHost}
          beforeOpen={props.notebook.beforeOpen}
          insert={props.notebook.insert}/>}
        <button ref={props.emojiButtonRef} type="button" className="qj-icon" aria-label="表情" aria-expanded={props.emojiOpen} onClick={props.onToggleEmoji}><IconEmoji size={19}/></button>
        {props.voiceMode && props.voiceReady ? <button type="button" className="qj-icon" aria-label="切换键盘" onClick={props.onShowKeyboard}><IconEdit size={19}/></button>
        : props.voiceReady && <button type="button" className="qj-icon" aria-label="语音输入" onClick={props.onShowVoice}><IconMic size={19}/></button>}
        {props.sending && <button type="button" className="qj-send qj-stop" aria-label="停止生成" onClick={props.onStop}><IconStop size={16}/></button>}
        {(!!draft.trim() || attachments.length > 0 || ime.active || !props.voiceReady) && <button type="button" className="qj-send" aria-label="发送" disabled={(!draft.trim() && !attachments.length && !ime.active) || readingFiles} onPointerDown={ime.preserveFocus} onClick={() => void submit()}><IconSend size={17}/></button>}
      </div></div>
      {props.toolsOpen && <div ref={props.attachmentActionsRef} className="qj-tool-tray qj-tools-panel assistant-theme-scope" style={props.style} role="dialog" aria-label="聊天工具">
        <div className="qj-attachment-actions">
          <ChatQuickToolTile kind="camera" label="拍照" onClick={props.onPickCamera}><IconCamera size={21}/></ChatQuickToolTile>
          <ChatQuickToolTile kind="album" label="相册" onClick={props.onPickAlbum}><IconPhoto size={21}/></ChatQuickToolTile>
          <ChatQuickToolTile kind="file" label="文件" onClick={props.onPickFile}><IconFile size={21}/></ChatQuickToolTile>
          {props.hasBinding && <ChatQuickToolTile kind="tools" label="工具" onClick={props.onOpenBinding}><IconPlug size={21}/></ChatQuickToolTile>}
          <ChatQuickToolTile kind="token" label="用量" accessibleLabel="Token 明细" onClick={props.onOpenTokens}><IconChart size={21}/></ChatQuickToolTile>
          {props.onOpenSearch && <ChatQuickToolTile kind="search" label="搜历史" onClick={props.onOpenSearch}><IconSearch size={21}/></ChatQuickToolTile>}
        </div>
        {props.hasModelPicker && <div className="qj-compose-secondary">
          <button type="button" className="qj-compose-model qj-compose-model-in-tools" aria-label={'选择模型' + (props.modelLabel ? '：' + props.modelLabel : '')} title={props.modelLabel || '选择模型'} onClick={props.onOpenModel}><IconGrid size={17}/><span>{props.modelLabel || '选择模型'}</span></button>
        </div>}
      </div>}
      <div ref={props.notebookHostRef}/></div>
}
