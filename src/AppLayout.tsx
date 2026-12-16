import {avatarFrameProps,type AvatarFrameTheme} from './ThemeAvatarFrames'
import './ThemeAvatarFrames.css'
import {PigFace} from './HomeThemeScenes'
import {groupWorkflowTraces} from './workflowHandoff.mjs'
import {hasChatTaskLine} from './taskChatLine.mjs'
import LaunchSplash from './LaunchSplash'
import {writeClipboardText} from './nativeSystem.mjs'
import {bootLog} from './bootLog.mjs'
import {MessageToolTrace} from './MessageToolTrace'
import {callsForReply,useToolCalls} from './toolCalls'
import {latestRegeneratableMessageId} from './messageOps.mjs'
import {ChatPhotoViewer,type ChatPhotoView} from './ChatPhotoViewer'
import {ChatNotebookButton} from './ChatNotebook'
import {ChatWaitingIndicator} from './ChatWaitingIndicator'
import {ChatTaskLine} from './ChatTaskLine'
import {WindowTokenBar} from './WindowTokenBar'
import {splitGardenInstructionEcho} from './workflowGarden.mjs'
import {pulseMessageMood,type PulseMessageMood} from './autonomyPulse.mjs'
import {SETTINGS_THEME_PAPER_SLOTS,SETTINGS_THEME_TAB_PAPER_SLOTS} from './themePack.mjs'
import {CompanionCircle,PhoneCalendar,type CircleReply} from './CompanionCircle'
import {WindowHome} from './WindowHome'
import {PaperFooterPrint,PaperHeaderPrint} from './PaperHeaderPrint'
import {HomeShade, HomeShadeTrigger, readShadePosition, type ShadePosition, type ShadeDestination} from './HomeShade'
import {Capacitor} from '@capacitor/core'
import {lastConversationMessageAt,stampKey as windowSessionKey} from './windowStamps.mjs'
import recordWindow from './assets/window-record.webp'
import {useShellSwipe} from './useShellSwipe'
import {observeComposerSize} from './composerSizing'
import {useChatComposerIme} from './useChatComposerIme'
import {useChatBottomFollow} from './useChatBottomFollow'
import {ExpandableTextarea} from './ExpandableTextarea'
import {ReservedAutonomy} from './SettingsControls'
import {PhotoAlbum} from './PhotoAlbum'
import {addAlbumPhoto,ALBUM_LIMIT} from './albumStore.mjs'
import { AssistantEmotionBadge } from './AssistantEmotionBadge'
import { TokenUsageDetails } from './TokenUsageDetails'
import { MessageEditDialog } from './MessageEditDialog'
import { MessageReasoning } from './MessageReasoning'
import { TokenUsageSummary,TokenUsageList } from './TokenUsageHistory'
import { collectTokenUsage,RECENT_TOKEN_LIMIT,type TokenMessage } from './tokenUsageHistory'
import { ChatDisplaySettings, messageAvatarStyle, useChatDisplay } from './ChatDisplay'
import {StickerManager} from './StickerManager'
import { chatTimeDivider, messageDate, messageDetailTime } from './chatDisplayPrefs.mjs'
import { Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type CSSProperties, type ComponentType, Fragment } from 'react'
import { apiFetch, assetUrl } from './apiBase.mjs'
import { RichText } from './RichText'
import { cleanupMessageText } from './messageCleanup.mjs'
import { persistChatMedia, readChatAttachment } from './chatAttachment'
import { LEGACY_ASSISTANTS, migrateLocalStorage } from './assistantIdentity'
import './uiTokens.css'
import './AppLayout.css'
import './ChatStationery.css'
import './FlowerNotes.css'
import { defaultFlower, settingsReliefPlacement } from './layout/flowerNotes'
import './ChatQuickPanels.css'
import './RainRadio.css'
import './Gingerbread.css'
import './PigClawSkin.css'
import './NightWhiteSkin.css'
import {ChatQuickToolTile} from './ChatQuickToolTile'
import './SettingsForm.css'
import './SettingsPaper.css'
import { AssistantIconsContext, IconBook, IconPlug, IconBack, IconChevronRight, IconArrowBottom, IconClose, IconPlus, IconSend, IconStop, IconPhoto, IconFile, IconCamera, IconChart, IconMic, IconGrid, IconEmoji, IconEdit, IconTrash, IconShare, IconSwitch, IconWorkflow, IconGear } from './icons'
import { settingItems, settingTabs, assistantSettingTabs, settingsDirectoryLabels, maintenanceSettingsSection, type SettingsSection } from './layout/sections'
import { confirmDialog } from './uiDialog'
import './WorkflowToolbar.css'
import { pushBackHandler, handleBack } from './backStack.mjs'
import { PhoneDesktop, ChatWidget, usePhoneWidgetTitle, type OpenPhoneApp, type PhoneBuiltin } from './PhoneDesktop'
import { PhoneMoodDashboard } from './PhoneMoodDashboard'
import { IconActivity, IconSmartphone, IconPalette, IconDatabase,  IconMemory, IconFolder, type IconProps } from './icons'
import type {WidgetBridge} from './phoneWidgetBridge.mjs'
import type {MemorySpaceTab} from './MemorySpace'
import { EmojiPicker } from './EmojiPicker'
import {stickerAttachment,useStickerDisplaySources} from './imageStickers'
import { PhoneCallOverlay, PhoneCallPage } from './PhoneCalls'
import { usePhoneCalls } from './usePhoneCalls'
import { VoiceMessage } from './VoiceMessage'
import type {VoiceRecognitionFailure} from './voiceRecognitionFallback.mjs'
import { ComposerVoiceRecorder } from './ComposerVoiceRecorder'
import { ChatPoster } from './ChatPoster'
import { ChatDraftAttachment } from './ChatDraftAttachment'
import {MessageActionBar} from './MessageActionBar'
import {SugarJarScopeContext} from './sugarJarContext'
import {isPrivateMemory} from './memoryPrivacy.mjs'

// The two swipe surfaces are Home and the assistant's phone desktop.
const rootPages=[['home','主页'],['phone','小手机']] as const
const settingsIcons:Record<SettingsSection,ComponentType<IconProps>>={
  '外观与主题':IconPalette,'供应商与订阅':IconDatabase,
  '世界书与 MCP':IconBook,'记忆管理':IconMemory,'工作流':IconWorkflow,
  [maintenanceSettingsSection]:IconFolder,
}
const MAIN_WINDOW_KEY='ai-home.home.mainWindow.v1'
const READ_LETTERS_KEY='ai-home.home.readLetters.v1'
type View = 'circle-chat' | 'home' | 'chat' | 'phone' | 'phone-call' | 'phone-mood' | 'memory-space' | 'album' | 'settings' | 'theme' | 'profile'
type Person = string
type AssistantView = { id: string; name: string; avatar?:string }
type MessageView = TokenMessage&{ content:string; toolRunId?:string|null; toolTraceAlways?:boolean; reasoning?:string; contextNote?:string; taskDetails?:string; workflowFolded?:boolean; pulseMood?:PulseMessageMood; historyVisionNotice?:string; attachments?:Attachment[] }
type ConversationView = { archived?: boolean; id: string; title: string; messages: MessageView[]; updatedAt?:string }
type Attachment = { name:string; type:string; size:number; preview?:string; dataUrl?:string; textContent?:string; assetId?:string; widgetId?:string; sticker?:boolean; voiceTranscript?:string; voiceRecognitionFailure?:VoiceRecognitionFailure }
type AppLayoutProps = {
  vendorPageTitle?:string
  modelLabel?:string
  showAssistantEmotion?:boolean
  renderModelPicker?:(close:()=>void)=>ReactNode
  homeLayout?:string
  avatarFrameTheme?:AvatarFrameTheme
  homeWindowArt?:Partial<Record<"record"|"flowers",string>>
  stitchLayout?:string
  radioAssistant?:boolean
  assistantStitchLayout?:string
  appearanceStyle?:CSSProperties
  assistantAppearanceStyle?:CSSProperties
  assistantIcons?:Record<string,string>
  chatBackground?:string
  bubbleStyle?:string
  chatBackgroundUrl?:string
  bubbleImageUrl?:string
  userAvatar?:string
  userName?:string
  onRenameConversation?:(id:string,title:string,assistantId?:string)=>void
  onTranslateReasoning?:(text:string)=>Promise<string>
  launchIntro?:boolean
  openChatSignal?:number
  openSettingsSignal?:number
  openSubscriptionSignal?:number
  onViewChange?:(view:Exclude<View,'circle-chat'>)=>void
  renderSystem?: () => ReactNode
  renderMemorySpace?: (person:string,tab:MemorySpaceTab)=>ReactNode
  onTranscribeVoice?: (person:string,file:File,signal:AbortSignal)=>Promise<string>
  onSendVoice?: (person:string,conversationId:string,file:File,text:string)=>Promise<boolean>
  onSharePhoneWidget?:(person:string,widgetId:string)=>boolean
  onPhoneWidgetEvent?:WidgetBridge
  onCircleReply?:CircleReply
  onSpeak?: (person:string,text:string,signal:AbortSignal)=>Promise<Blob>
  onVoiceTurn?: (person:string,conversationId:string,file:File,signal:AbortSignal,hooks?:any)=>Promise<Blob|null>
  voiceRealtimeAsr?: (person:string)=>any
  onResolveCallConversation?: (assistantId:string,preferredId?:string)=>string|null
  renderSettings?: (section: string, person: string, checkSlot?: Record<string, HTMLElement | null>) => ReactNode
  renderWorkflow?: (scope: string, defaultAssistant: string, requestNew: number) => ReactNode
  renderProfile?: (person: string) => ReactNode
  renderBackup?: () => ReactNode
  renderResource?:(kind:'world'|'mcp', worldAssistant?:string)=>ReactNode
  renderBinding?: (onManage:()=>void)=>ReactNode
  assistants?: AssistantView[]
  conversations?: Record<string,ConversationView[]>
  activeIds?: Record<string,string>
  person?: string
  messages?: MessageView[]
  worldbookStickerSources?: ReadonlyMap<string,ReadonlySet<string>>
  draft?: string
  sending?: boolean
  generationStage?: string
  generatingMessageId?: string
  pending?: {text:string;status:string;attachments?:{name?:string}[]}
  onCancelPending?:()=>void
  onEditPending?:(text:string)=>boolean
  onStop?:()=>void
  onEditMessage?:(id:string,text:string)=>boolean
  onEditAndResend?:(id:string,text:string)=>Promise<unknown>
  onDeleteMessages?:(ids:string[])=>void
  onRegenerateMessage?:(id:string)=>Promise<unknown>
  onConfirmPending?:()=>void
  chatError?: string
  onDismissChatError?:()=>void
  onPersonChange?: (id:string)=>void
  onConversationChange?: (id:string,assistantId?:string)=>void
  onCreateConversation?: (assistantId?:string)=>void
  onArchiveConversation?: (id: string, archived: boolean, assistantId?:string) => void
  onArchiveAndStartNew?: (id:string,assistantId?:string)=>void
  onDeleteConversation?: (id:string,assistantId?:string)=>void|Promise<void>
  onDraftChange?: (value:string)=>void
  onSend?: (text:string,attachments:Attachment[],onUserAccepted?:()=>void,preserveDraft?:boolean)=>void|Promise<unknown>
}
function stored<T>(key:string, fallback:T):T { try { return JSON.parse(localStorage.getItem(key) || '') as T } catch { return fallback } }
function readAssistantState(includeConversations=true) {
  migrateLocalStorage()
  const assistants = stored<AssistantView[]>('ai-home.assistants', LEGACY_ASSISTANTS.map(a => ({...a})))
  // App 已通过 props 传入会话时不要再把整包历史从 localStorage 解析一份
  // 常驻内存（启动峰值之一）；只有独立预览（无 props）才读本地副本。
  const conversations = includeConversations ? stored<Record<string,ConversationView[]>>('ai-home.conversations', {}) : {}
  const activeIds = stored<Record<string,string>>('ai-home.activeConversationIds', {})
  return { assistants: assistants.length ? assistants : LEGACY_ASSISTANTS.map(a=>({...a})), conversations, activeIds }
}


// Keep the same persisted key so pins from the old sidebar follow their sessions.
const CONVERSATION_PINS_KEY='ai-home.drawer.conversationPins'
function readConversationPins(){
  const saved=stored<unknown>(CONVERSATION_PINS_KEY,{})
  const entries=saved&&typeof saved==='object'&&!Array.isArray(saved)?Object.entries(saved):[]
  return Object.fromEntries(entries.filter(([,pins])=>Array.isArray(pins)).map(([owner,pins])=>[owner,pins.filter((id:unknown)=>typeof id==='string') as string[]]))
}
function conversationActivity(conversation:ConversationView){
  return lastConversationMessageAt(conversation.messages)||(Number.isFinite(Date.parse(conversation.updatedAt||''))?conversation.updatedAt!:'')
}
function liveConversations(conversations:ConversationView[],pins:string[]=[]){
  const pinned=new Set(pins)
  return conversations.filter(item=>!item.archived).map(item=>({item,at:conversationActivity(item)}))
    .sort((a,b)=>(Number(pinned.has(b.item.id))-Number(pinned.has(a.item.id)))
      || ((b.at?Date.parse(b.at):-Infinity)-(a.at?Date.parse(a.at):-Infinity)) || 0)
}
function recentInteraction(conversation:ConversationView|undefined){
  const messages=conversation?.messages||[]
  for(let i=messages.length-1;i>=0;i--){
    const message=messages[i]
    if(message.role!=='assistant'&&message.role!=='user')continue
    const text=cleanupMessageText(message.content).replace(/\s+/g,' ').trim()
    if(text){
      const characters=Array.from(text)
      return characters.length>96?characters.slice(0,96).join('')+'…':text
    }
    const media=message.attachments?.[0]
    if(media) return media.type.startsWith('audio/')?'语音消息':media.type.startsWith('image/')?'图片消息':media.widgetId?'互动游戏':'附件消息'
  }
  return ''
}
const incomingStampCache=new WeakMap<object,string>()
function incomingStamp(messages:MessageView[]|undefined){
  if(!messages?.length)return ''
  const cached=incomingStampCache.get(messages)
  if(cached!==undefined)return cached
  let stamp=''
  for(let i=messages.length-1;i>=0;i--){
    const message=messages[i]
    if(message.role==='assistant'&&(message.content?.trim()||message.attachments?.length)){
      stamp=message.id||message.at||message.usage?.at||''
      break
    }
  }
  incomingStampCache.set(messages,stamp)
  return stamp
}


export default function AppLayout(props:AppLayoutProps = {}) {
  const [view, setView] = useState<View>(()=>{try{return sessionStorage.getItem('ai-home.afterRestoreSection')==='data'?'settings':'home'}catch{return 'home'}})
  useEffect(() => { props.onViewChange?.(view==='circle-chat'?'home':view) }, [view, props.onViewChange])
  const [shadeOpen,setShadeOpen]=useState(false)
  const settingsReturn=useRef<View>('home')
  const socialReturn=useRef<View>('home')
  const circleDrafts=useRef(new Map<string,string>())
  const quickWorkflowReturn=useRef<View>('home')
  const [shadePosition,setShadePosition]=useState(readShadePosition)
  const shadeEdge=shadePosition.x<50?'left':'right'
  const shadeDocked=shadePosition.x<=5||shadePosition.x>=95
  function moveShade(position:ShadePosition){
    setShadePosition(position)
    try{localStorage.setItem('qijian.quick-actions.position',JSON.stringify(position))}catch{}
  }
  useEffect(()=>{
    if(view!=='home'||props.openChatSignal||props.openSettingsSignal||props.openSubscriptionSignal){
      setShadeOpen(false)
    }
  },[view,props.openChatSignal,props.openSettingsSignal,props.openSubscriptionSignal])
  const [storedData] = useState(()=>readAssistantState(!props.conversations))
  const data = { assistants: props.assistants || storedData.assistants, conversations: props.conversations || storedData.conversations, activeIds: props.activeIds || storedData.activeIds }
  // 附件懒加载完成时重渲染，把 /api/attachments/<id> 换成 blob: URL。
  const [,setAttachmentTick]=useState(0)
  useEffect(()=>{
    let queued=false
    const onWarm=()=>{if(queued)return;queued=true;requestAnimationFrame(()=>{queued=false;setAttachmentTick(t=>t+1)})}
    window.addEventListener('aihome:attachments-warm',onWarm)
    return ()=>window.removeEventListener('aihome:attachments-warm',onWarm)
  },[])
  const people = data.assistants.map(a=>a.id)
  const [mainWindow,setMainWindow]=useState(()=>stored<string>(MAIN_WINDOW_KEY,''))
  const mainOwner=people.includes(mainWindow)?mainWindow:people[0]||''
  const [readLetters,setReadLetters]=useState(()=>stored<Record<string,string>|null>(READ_LETTERS_KEY,{})||{})
  function pinWindow(owner:string){
    setMainWindow(owner)
    try{localStorage.setItem(MAIN_WINDOW_KEY,JSON.stringify(owner))}catch{/* current session stays pinned */}
  }
  const [localPerson, setLocalPerson] = useState<Person>(()=>(props.assistants||storedData.assistants)[0]?.id || LEGACY_ASSISTANTS[0].id)
  const person = props.person || localPerson
  const libraryStickerSources=useStickerDisplaySources()
  const stickerSources=useMemo(()=>new Set([...libraryStickerSources,...(props.worldbookStickerSources?.get(person)||[])]),
    [libraryStickerSources,props.worldbookStickerSources,person])
  const [settingsAssistant,setSettingsAssistant]=useState('')
  const settingsPerson=people.includes(settingsAssistant)?settingsAssistant:people.includes(person)?person:people[0]||person
  const setPerson = (id:string) => { if(props.onPersonChange) props.onPersonChange(id); else setLocalPerson(id) }
  const displayName = (id:string)=>data.assistants.find(a=>a.id===id)?.name || id
  const avatarSource=(id:string)=>(data.assistants.find(a=>a.id===id) as AssistantView|undefined)?.avatar
  const avatar=(id:string)=>{const src=avatarSource(id);return src?<img src={assetUrl(src)} alt=""/>:displayName(id).slice(0,1)}
  // A view-only placeholder. Never write the illustration to the assistant profile.
  const chatAvatar=person===LEGACY_ASSISTANTS[0].id&&!avatarSource(person)
    ? <span className="qj-chat-avatar-fallback"><img src={recordWindow} alt=""/></span>
    : avatar(person)
  const memorySpaceReturn=useRef<'home'|'phone'>('phone')
  const phoneReturn=useRef<'home'|'chat'>('home')
  const [phoneApp,setPhoneApp]=useState<OpenPhoneApp|null>(null)
  const livePhoneTitle=usePhoneWidgetTitle(phoneApp?.owner??person,phoneApp?.id)
  const [phoneNotice,setPhoneNotice]=useState('')
  const [sharedWidget,setSharedWidget]=useState<{person:string;id:string}|null>(null)
  useEffect(()=>{if(view==='chat'&&sharedWidget)setSharedWidget(null)},[view,sharedWidget])
  useEffect(()=>{setPhoneApp(null);setPhoneNotice('');setSharedWidget(null)},[person])
  const [memoryTab,setMemoryTab]=useState<MemorySpaceTab>('memory')
  const [modelOpen,setModelOpen]=useState(false)
  const [clock,setClock]=useState(()=>new Date())
  useEffect(()=>{
    const syncClock=()=>setClock(new Date())
    const timer=window.setInterval(syncClock,15000)
    // Android can suspend the interval in the background. Refresh phase as soon
    // as the app resumes, rather than briefly showing yesterday's window light.
    const onVisible=()=>{if(document.visibilityState==='visible')syncClock()}
    document.addEventListener('visibilitychange',onVisible)
    window.addEventListener('focus',syncClock)
    return ()=>{
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange',onVisible)
      window.removeEventListener('focus',syncClock)
    }
  },[])
  const [conversationPins,setConversationPins]=useState(readConversationPins)
  function toggleConversationPin(assistantId:string,conversationId:string){
    const ids=conversationPins[assistantId]||[]
    const updated={...conversationPins,[assistantId]:ids.includes(conversationId)?ids.filter(id=>id!==conversationId):[...ids,conversationId]}
    setConversationPins(updated)
    try{localStorage.setItem(CONVERSATION_PINS_KEY,JSON.stringify(updated))}catch{/* pin order is still available for the current session */}
  }
  const [section, setSection] = useState<string | null>(()=>{try{if(sessionStorage.getItem('ai-home.afterRestoreSection')==='data'){return maintenanceSettingsSection}}catch{}return null})
  const [subsection,setSubsection]=useState(()=>{try{if(sessionStorage.getItem('ai-home.afterRestoreSection')==='data'){sessionStorage.removeItem('ai-home.afterRestoreSection');return '备份'}}catch{}return ''})
  const [cloudReconnect,setCloudReconnect]=useState(0)
  const [workflowScope,setWorkflowScope]=useState('')
  const [quickWorkflow,setQuickWorkflow]=useState(false)
  const [workflowNew,setWorkflowNew]=useState(0)
  const [toolsOpen, setToolsOpen] = useState(false)
  const [voiceScope,setVoiceScope]=useState<string|null>(null)
  const [voiceMode,setVoiceMode]=useState(false)
  const [voiceStopSignal,setVoiceStopSignal]=useState(0)
  const [emojiOpen,setEmojiOpen]=useState(false)
  const [tokensOpen,setTokensOpen]=useState(false)
  const emojiTray=useRef<HTMLDivElement>(null)
  const emojiButton=useRef<HTMLButtonElement>(null)
  useEffect(()=>{
    if(!emojiOpen)return
    const outside=(e:PointerEvent)=>{
      if(e.target instanceof Node&&(emojiTray.current?.contains(e.target)||emojiButton.current?.contains(e.target)))return
      setEmojiOpen(false)
    }
    document.addEventListener('pointerdown',outside,true)
    return ()=>document.removeEventListener('pointerdown',outside,true)
  },[emojiOpen])

  const composeRef=useRef<HTMLTextAreaElement>(null)
  const [pendingEdit,setPendingEdit]=useState<{scope:string;text:string}|null>(null)
  const [bindingPanel,setBindingPanel]=useState<'tools'|null>(null)
  const quickPanelRef=useRef<HTMLDivElement>(null)
  const attachmentActionsRef=useRef<HTMLDivElement>(null)
  const toolsButton=useRef<HTMLButtonElement>(null)
  const quickPanelOpen=Boolean(toolsOpen||bindingPanel||tokensOpen)
  useEffect(()=>{
    if(!quickPanelOpen||view!=='chat')return
    const outside=(event:PointerEvent)=>{
      if(event.target instanceof Node&&(quickPanelRef.current?.contains(event.target)||attachmentActionsRef.current?.contains(event.target)||toolsButton.current?.contains(event.target)))return
      setToolsOpen(false);setBindingPanel(null);setTokensOpen(false)
    }
    document.addEventListener('pointerdown',outside,true)
    return ()=>document.removeEventListener('pointerdown',outside,true)
  },[quickPanelOpen,view])

  useEffect(() => {
    if (!props.openChatSignal) return
    setShadeOpen(false)
    setView('chat')
    setSection(null)
    setToolsOpen(false)
    setBindingPanel(null)
  }, [props.openChatSignal])
  useEffect(() => {
    if (!props.openSettingsSignal) return
    setShadeOpen(false)
    settingsReturn.current='home'
    setView('settings')
    setSection(maintenanceSettingsSection)
    setSubsection('备份')
    setCloudReconnect(props.openSettingsSignal)
    setToolsOpen(false)
    setBindingPanel(null)
  }, [props.openSettingsSignal])
  useEffect(()=>{
    if(!props.openSubscriptionSignal)return
    setShadeOpen(false)
    settingsReturn.current='home'
    setView('settings');setSection('供应商与订阅');setSubsection('')
    setToolsOpen(false);setModelOpen(false);setBindingPanel(null)
  },[props.openSubscriptionSignal])
  const [conversation, setConversation] = useState<{assistantId:string;id:string}|null>(null)
  const availableConversations = data.conversations[person] || []
  const chosenId=conversation?.assistantId===person?conversation.id:''
  const activeConversationId=(props.onConversationChange&&data.activeIds[person])||chosenId||data.activeIds[person]
  const activeConversation=availableConversations.find(c=>!c.archived&&c.id===activeConversationId)||availableConversations.find(c=>!c.archived)
  const scope=JSON.stringify([person,activeConversation?.id||''])
  const toolCalls=useToolCalls(view==='chat'?activeConversation?.id||'':'')
  useEffect(()=>{setVoiceScope(null);setEmojiOpen(false);setToolsOpen(false);setBindingPanel(null);setTokensOpen(false)},[scope,view])
  const speechAbort=useRef<AbortController|null>(null)
  const speechPlayer=useRef<HTMLAudioElement|null>(null)
  const speechUrl=useRef('')
  const [speechStatus,setSpeechStatus]=useState('')
  const stopSpeech=()=>{speechAbort.current?.abort();speechAbort.current=null;speechPlayer.current?.pause();speechPlayer.current=null;if(speechUrl.current)URL.revokeObjectURL(speechUrl.current);speechUrl.current=''}
  useEffect(()=>{setSpeechStatus('');return stopSpeech},[person,view,data.activeIds[person]])
  const phoneCalls=usePhoneCalls({
    canCall:!!props.onVoiceTurn,
    hasAssistant:id=>people.includes(id),
    resolveConversation:(id,preferred)=>{
      if(props.onResolveCallConversation)return props.onResolveCallConversation(id,preferred)
      const available=(data.conversations[id]||[]).filter(item=>!item.archived)
      return available.find(item=>item.id===preferred)?.id||available.find(item=>item.id===data.activeIds[id])?.id||available[0]?.id||null
    },
    onOpening:()=>{setShadeOpen(false);setToolsOpen(false);setVoiceScope(null);setEmojiOpen(false);setModelOpen(false);stopSpeech();setSpeechStatus('')},
  })
  async function speak(text:string){
    if(!props.onSpeak||!text.trim())return
    stopSpeech();const controller=new AbortController();speechAbort.current=controller;setSpeechStatus('正在生成语音…')
    try{const blob=await props.onSpeak(person,text,controller.signal);if(controller.signal.aborted)return;const url=URL.createObjectURL(blob);speechUrl.current=url;const player=new Audio(url);speechPlayer.current=player;player.onended=()=>{if(speechPlayer.current===player){stopSpeech();setSpeechStatus('')}};await player.play();if(!controller.signal.aborted)setSpeechStatus('正在播放语音')}
    catch(error){if(!controller.signal.aborted){stopSpeech();setSpeechStatus(error instanceof Error?error.message:'语音播放失败')}}
  }
  const [attachmentDrafts,setAttachmentDrafts]=useState<Record<string,Attachment[]>>({})
  const attachments=attachmentDrafts[scope]||[]
  const [messageAction,setMessageAction]=useState<{scope:string;id:string;photo?:number}|null>(null)
  const [messageEdit,setMessageEdit]=useState<{scope:string;id:string;text:string;canResend:boolean}|null>(null)
  const [chatPhoto,setChatPhoto]=useState<(ChatPhotoView&{scope:string})|null>(null)
  const [shownMessageInfo,setShownMessageInfo]=useState<{scope:string;id:string}|null>(null)
  useEffect(()=>{setMessageEdit(null);setMessageAction(null);setChatPhoto(null);setShownMessageInfo(null)},[scope,view])
  useEffect(()=>{
    if(!shownMessageInfo)return
    const outside=(event:PointerEvent)=>{
      if(event.target instanceof Element&&!event.target.closest('[data-chat-info-control], .qj-message-info')){
        setShownMessageInfo(null)
      }
    }
    const escape=(event:KeyboardEvent)=>{if(event.key==='Escape')setShownMessageInfo(null)}
    document.addEventListener('pointerdown',outside,true)
    document.addEventListener('keydown',escape)
    return ()=>{document.removeEventListener('pointerdown',outside,true);document.removeEventListener('keydown',escape)}
  },[shownMessageInfo])
  useEffect(()=>{
    if(!messageAction)return
    const outside=(event:PointerEvent)=>{
      if(event.target instanceof Element&&!event.target.closest('.qj-message'))setMessageAction(null)
    }
    document.addEventListener('pointerdown',outside,true)
    return ()=>document.removeEventListener('pointerdown',outside,true)
  },[messageAction])
  const [selection,setSelection]=useState<{scope:string;ids:string[]}|null>(null)
  const [posterOpen,setPosterOpen]=useState(false)
  const selecting=selection?.scope===scope
  const selected=selecting?selection.ids:[]
  const deleteConfirmation=useRef(false)
  const deleteScopeVersion=useRef(0)
  useLayoutEffect(()=>()=>{deleteScopeVersion.current++},[scope,view])
  async function confirmDeleteMessages(ids:string[],multiple=false){
    if(!ids.length||!props.onDeleteMessages||deleteConfirmation.current)return
    deleteConfirmation.current=true
    const version=deleteScopeVersion.current
    try{
      const accepted=await confirmDialog({title:'删除消息',message:multiple?'删除选中的 '+ids.length+' 条消息？':'删除这条消息？',danger:true,confirmLabel:'删除'})
      if(!accepted||deleteScopeVersion.current!==version)return
      props.onDeleteMessages(ids)
      if(multiple)setSelection(current=>current?.scope===scope?null:current)
    }finally{deleteConfirmation.current=false}
  }
  const pressTimer=useRef<ReturnType<typeof setTimeout>|null>(null)
  const pressStart=useRef({x:0,y:0})
  const suppressPhotoTap=useRef(false)
  const cancelPress=()=>{if(pressTimer.current!==null){clearTimeout(pressTimer.current);pressTimer.current=null}}
  useLayoutEffect(()=>()=>cancelPress(),[scope,view])
  const toggleSelected=(id:string)=>setSelection(old=>({scope,ids:old?.scope===scope&&old.ids.includes(id)?old.ids.filter(x=>x!==id):[...(old?.scope===scope?old.ids:[]),id]}))
  const setAttachments=(update:Attachment[]|((old:Attachment[])=>Attachment[]))=>setAttachmentDrafts(old=>({...old,[scope]:typeof update==='function'?update(old[scope]||[]):update}))
  const [attachmentError,setAttachmentError] = useState<{scope:string;message:string}|null>(null)
  useEffect(()=>{
    if(!attachmentError)return
    const timer=window.setTimeout(()=>setAttachmentError(current=>current===attachmentError?null:current),5000)
    return ()=>window.clearTimeout(timer)
  },[attachmentError])
  const errorNotice=props.chatError||(attachmentError?.scope===scope?attachmentError.message:'')
  const [copyNotice,setCopyNotice]=useState<{scope:string;failed:boolean}>()
  useEffect(()=>{
    if(!copyNotice)return
    const timer=window.setTimeout(()=>setCopyNotice(current=>current===copyNotice?undefined:current),2200)
    return ()=>window.clearTimeout(timer)
  },[copyNotice])
  async function copyMessage(content:string){
    setMessageAction(null)
    const ok=await writeClipboardText(content)
    if(visibleChatScope.current===scope)setCopyNotice({scope,failed:!ok})
  }
  const [albumNotice,setAlbumNotice]=useState<{scope:string;text:string;failed?:boolean}>()
  useEffect(()=>{
    if(!albumNotice||albumNotice.failed)return
    const timer=window.setTimeout(()=>setAlbumNotice(current=>current===albumNotice?undefined:current),2300)
    return ()=>window.clearTimeout(timer)
  },[albumNotice])
  function openChatPhoto(attachment:Attachment,trigger:HTMLElement){
    const sources=Array.from(new Set([
      attachment.assetId?'/api/attachments/'+encodeURIComponent(attachment.assetId):'',
      attachment.dataUrl,attachment.preview,
    ].filter(Boolean).map(url=>assetUrl(url))))
    if(!sources.length)return
    trigger.focus({preventScroll:true})
    setMessageAction(null)
    setChatPhoto({scope,alt:attachment.name||'聊天图片',sources})
  }
  const savingAlbum=useRef(new Set<string>())
  async function saveChatPhoto(attachment:Attachment,message:MessageView,index:number){
    const id=JSON.stringify([scope,message.id||index,attachment.assetId||attachment.name,index])
    if(savingAlbum.current.has(id))return
    savingAlbum.current.add(id)
    try{
      const raw=attachment.assetId?'/api/attachments/'+encodeURIComponent(attachment.assetId):attachment.dataUrl||attachment.preview||''
      if(!raw)throw Error('聊天图片原件不可用')
      const response=raw.startsWith('/api/')?await apiFetch(raw,{credentials:'include'}):await fetch(assetUrl(raw))
      if(!response.ok || Number(response.headers.get('content-length'))>ALBUM_LIMIT)throw Error('无法读取 12 MB 以内的图片原件')
      const blob=await response.blob()
      const nearby=actualMessages.slice(0,actualMessages.indexOf(message)+1).reverse().find(row=>row.content?.trim())
      const line=nearby?.content.trim().split(/[。！？\n]/)[0].slice(0,160)||'来自聊天图片'
      const date=message.at?.slice(0,10)
      await addAlbumPhoto(person,blob,{note:line,...(/^\d{4}-\d{2}-\d{2}$/.test(date||'')?{date}: {})})
      setAlbumNotice({scope,text:'已存入私人相册'})
    }catch(error){setAlbumNotice({scope,text:error instanceof Error?error.message:'无法保存照片',failed:true})}
    finally{savingAlbum.current.delete(id)}
  }

  const [readingFiles,setReadingFiles] = useState(false)
  const imagePicker=useRef<HTMLInputElement>(null)
  const filePicker=useRef<HTMLInputElement>(null)
  const cameraPicker=useRef<HTMLInputElement>(null)
  async function addSticker(url:string){
    if(readingFiles||attachments.length>=8)return
    setReadingFiles(true);setAttachmentError(null);setEmojiOpen(false)
    try{
      const {base64:_,...sticker}=stickerAttachment(url)
      const saved=await persistChatMedia(sticker)
      if(visibleChatScope.current===scope)setAttachments(old=>[...old,{...saved,sticker:true}].slice(0,8))
    }catch(error){setAttachmentError({scope,message:error instanceof Error?error.message:'表情保存失败'})}
    finally{setReadingFiles(false)}
  }
  async function addFiles(list:FileList|null){
    if(!list)return
    setReadingFiles(true);setAttachmentError(null)
    const added:Attachment[]=[]
    try {
      for(const file of Array.from(list).slice(0,8-attachments.length)){
        try { added.push({...await readChatAttachment(file),sticker:false}) }
        catch (error) { setAttachmentError({scope,message:file.name+' · '+(error instanceof Error?error.message:'附件读取失败')}) }
      }
      setAttachments(old=>[...old,...added].slice(0,8))
    }catch(error){setAttachmentError({scope,message:error instanceof Error?error.message:'附件读取失败'})}
    finally{setReadingFiles(false);if(imagePicker.current)imagePicker.current.value='';if(filePicker.current)filePicker.current.value='';if(cameraPicker.current)cameraPicker.current.value=''}
  }
  const actualMessages = props.messages || activeConversation?.messages || []
  const regeneratableMessageId=useMemo(()=>latestRegeneratableMessageId(actualMessages),[actualMessages])
  const readLetterKey=activeConversation?.id?windowSessionKey(person,activeConversation.id):''
  const openLetterStamp=view==='chat'?incomingStamp(actualMessages):''
  useEffect(()=>{
    if(!readLetterKey||!openLetterStamp||readLetters[readLetterKey]===openLetterStamp)return
    const next={...readLetters,[readLetterKey]:openLetterStamp}
    setReadLetters(next)
    try{localStorage.setItem(READ_LETTERS_KEY,JSON.stringify(next))}catch{/* read marker stays for this session */}
  },[readLetterKey,openLetterStamp,readLetters])
  const draft = props.draft ?? ''
  const voiceReady=!!(props.onSendVoice&&activeConversation?.id)
  useLayoutEffect(()=>observeComposerSize(composeRef.current),[draft,scope,view,selection?.scope,voiceScope,props.appearanceStyle,props.assistantAppearanceStyle])
  const currentTokenConversations=data.conversations[person]||[]
  const tokenRows=tokensOpen?collectTokenUsage([
    ...currentTokenConversations.map(c=>({assistantId:person,conversationId:c.id,messages:c.id===activeConversation?.id?actualMessages:c.messages})),
    ...(!activeConversation?[{assistantId:person,conversationId:'',messages:actualMessages}]:[]),
  ]):[]
  const windowTokenTotal=tokensOpen?collectTokenUsage([{assistantId:person,conversationId:activeConversation?.id||'',messages:actualMessages}]).reduce((sum,r)=>sum+(r.total??0),0):0
  const visibleChatScope=useRef('')
  visibleChatScope.current=view==='chat'?scope:''
  const chatRenderScope=useRef('')
  if(view==='chat'&&chatRenderScope.current!==scope){chatRenderScope.current=scope;bootLog('chat-render-start',`messages=${actualMessages.length}`)}
  useEffect(()=>{if(view==='chat')bootLog('chat-first-render')},[view,scope])
  const ime=useChatComposerIme(composeRef,props.onDraftChange,view+scope)
  const notebookHost=useRef<HTMLDivElement>(null)
  const submitLock=useRef<symbol|null>(null)
  const submit = async () => {
    const field=composeRef.current
    if(submitLock.current||readingFiles||!props.onSend)return
    const lock=Symbol()
    submitLock.current=lock
    const unlock=()=>{if(submitLock.current===lock)submitLock.current=null}
    try{
      const current=ime.readText(draft)
      const text=(typeof current==='string'?current:await current).trim()
      if(visibleChatScope.current!==scope||composeRef.current!==field)return
      if(!text&&!attachments.length)return
      let accepted=false
      const onAccepted=()=>{
        if(accepted)return
        accepted=true
        unlock() // allow one new draft to be queued while the reply streams
        if(attachments.length)setAttachments(old=>old.filter(attachment=>!attachments.includes(attachment)))
        if(visibleChatScope.current===scope)jumpToLatest()
      }
      const result=await props.onSend(text,attachments,onAccepted)
      if(result==='ok')onAccepted()
    }finally{unlock()}
  }
  const mainRef = useRef<HTMLElement>(null)
  const chatRef = useRef<HTMLDivElement>(null)
  const [readingHistory,setReadingHistory]=useState<{scope:string;count:number}|null>(null)
  const readingThisHistory=readingHistory?.scope===scope?readingHistory:null
  const [historyWindow, setHistoryWindow] = useState({ scope: '', limit: 40 })
  const baseHistoryLimit = historyWindow.scope === scope ? historyWindow.limit : 40
  // Keep the visible history window stable if a new message arrives while reading older ones.
  const historyLimit = baseHistoryLimit + (readingThisHistory ? Math.max(0,actualMessages.length-readingThisHistory.count) : 0)
  const display = useChatDisplay()
  const stage = props.generationStage
  const generationLabel = stage === 'tools' ? '调用工具' : stage === 'connecting' ? '连接中' : stage === 'buffering' ? '生成中' : '准备中'

  const historyStart = Math.max(0, actualMessages.length - historyLimit)
  const workflowTraces = groupWorkflowTraces(actualMessages.slice(historyStart))

  function loadOlderMessages(){
    scrolling.pause()
    setHistoryWindow({scope,limit:baseHistoryLimit+40})
  }

  const settingsScrollRef = useRef(0)
  const previousNav = useRef({view: 'home' as View, section: null as string | null})
  useLayoutEffect(() => {
    const before = previousNav.current
    if (mainRef.current) {
      if (view === 'settings' && !section && before.view === 'settings' && before.section) {
        mainRef.current.scrollTop = settingsScrollRef.current
      } else if (view !== before.view || section !== before.section) {
        mainRef.current.scrollTop = 0
      }
    }
    previousNav.current = {view, section}
  }, [view, section])
  const scrolling=useChatBottomFollow({
    viewport:mainRef,content:chatRef,active:view==='chat',scope,rows:'.qj-message',
    onFollowChange:following=>setReadingHistory(current=>following?null:current?.scope===scope?current:{scope,count:actualMessages.length}),
  })
  const jumpToLatest=scrolling.jump

  function openSection(name: string) {
    if (view === 'settings' && !section) settingsScrollRef.current = mainRef.current?.scrollTop || 0
    setSubsection('')
    setCloudReconnect(0)
    if(name==='工作流'){setWorkflowScope('');setWorkflowNew(0);setQuickWorkflow(false)}
    setSection(name)
  }

  const profileReturn = useRef<View>('home')
  function go(route: View | 'room') {
    const next:View=route==='room'?'phone':route
    setShadeOpen(false)
    if(next==='settings'&&view!=='theme'&&view!=='settings')settingsReturn.current='home'
    if(next==='phone'&&view!=='phone-call'&&view!=='phone-mood'&&view!=='album'&&view!=='memory-space')phoneReturn.current=view==='chat'?'chat':'home'
    setPhoneApp(null);setPhoneNotice('')
    if (next === 'profile' && view !== 'profile') profileReturn.current = view
    setModelOpen(false)
    setView(next)
    setSection(null)
    setToolsOpen(false)
    setEmojiOpen(false)
    setBindingPanel(null)
  }
  function openShadeDestination(next:ShadeDestination){
    if(next===view&&next!=='settings'){setShadeOpen(false);return}
    if(next==='circle-chat'&&view!=='circle-chat')socialReturn.current=view
    go(next==='workflow'?'settings':next)
    if(next==='workflow'){
      quickWorkflowReturn.current=view
      openSection('工作流')
      setQuickWorkflow(true)
      setWorkflowScope(view==='chat'?person:'all')
    }
    if((next==='settings'||next==='workflow')&&view!=='settings'){
      settingsReturn.current=view
      setSettingsAssistant(person)
    }
  }
  function openChatShade(){
    setToolsOpen(false);setBindingPanel(null);setEmojiOpen(false);setTokensOpen(false)
    setShadeOpen(true)
  }
  function openHearingSetup() {
    go('settings')
    openSection('供应商与订阅')
    setSettingsAssistant(person)
    setSubsection('听觉')
  }
  const rootIndex=view==='phone'&&phoneApp?-1:rootPages.findIndex(([route])=>route===view)
  const showMainNav=rootIndex>=0
  const rootSwipe=showMainNav&&!section&&!phoneApp&&!phoneCalls.active&&!shadeOpen
  // Keep touch paging on Android but avoid translating the entire WebView pane.
  const animateRootSwipe=Capacitor.getPlatform()!=='android'
  const entryDirection=useRef<0|-1|1>(0)
  useShellSwipe(mainRef,rootSwipe,delta=>{
    const destination=rootPages[rootIndex+delta]
    if(!destination||document.querySelector('[aria-modal="true"]'))return
    entryDirection.current=delta
    go(destination[0])
  },animateRootSwipe)
  useLayoutEffect(()=>{
    const direction=entryDirection.current
    entryDirection.current=0
    const main=mainRef.current
    if(!animateRootSwipe||!direction||!main||window.matchMedia('(prefers-reduced-motion: reduce)').matches)return
    const animation=main.animate?.([{transform:'translateX('+(22*direction)+'%)',opacity:.55},{transform:'none',opacity:1}],{duration:230,easing:'ease-out'})
    return ()=>animation?.cancel()
  },[view,animateRootSwipe])
  function openPhoneApp(app:PhoneBuiltin){
    if(app==='messages'){
      if(!activeConversation) {if(props.onCreateConversation)props.onCreateConversation();else setPerson(person)}
      go('chat');return
    }
    if(app==='album'||app==='phone-call'){go(app);return}
    memorySpaceReturn.current='phone';setMemoryTab(app);go('memory-space')
  }
  function openAssistantChat(assistantId:string,conversationId?:string){
    bootLog('open-chat-tap')
    if(conversationId){
      setConversation({assistantId,id:conversationId})
      if(props.onConversationChange)props.onConversationChange(conversationId,assistantId)
      else setPerson(assistantId)
    }else{
      setConversation(null)
      setPerson(assistantId)
    }
    go('chat')
  }
  function createAssistantChat(assistantId:string){
    setConversation(null)
    if(props.onCreateConversation)props.onCreateConversation(assistantId)
    else setPerson(assistantId)
    go('chat')
  }
  const backState = useRef<()=>boolean>(()=>false)
  useLayoutEffect(()=>{ backState.current=()=>{
    if(phoneCalls.dismiss())return true
    if(modelOpen){setModelOpen(false);return true}
    if(messageEdit){setMessageEdit(null);return true}
    if(messageAction){setMessageAction(null);return true}
    if(selection){setSelection(null);return true}
    if(pendingEdit){setPendingEdit(null);return true}
    if(bindingPanel){setBindingPanel(null);return true}
    if(voiceScope===scope){setVoiceScope(null);return true}
    if(emojiOpen){setEmojiOpen(false);return true}
    if(tokensOpen){setTokensOpen(false);return true}
    if(toolsOpen){setToolsOpen(false);return true}
    if(section){
      if(section==='工作流'&&quickWorkflow&&quickWorkflowReturn.current!=='settings'){go(quickWorkflowReturn.current);return true}
      setSection(null);return true
    }
    if(view==='profile'){go(profileReturn.current);return true}
    if(view==='phone'){
      if(phoneApp){setPhoneApp(null);setPhoneNotice('');return true}
      go(phoneReturn.current);return true
    }
    if(view==='phone-call'){go('phone');return true}
    if(view==='phone-mood'){go('chat');return true}
    if(view==='album'){go('phone');return true}
    if(view==='memory-space'){go(memorySpaceReturn.current);return true}
    if(view==='circle-chat'){go(socialReturn.current);return true}
    if(view==='theme'){go('settings');return true}
    if(view==='settings'){go(settingsReturn.current);return true}
    if(view!=='home'){go('home');return true}
    return false
  } })
  useEffect(()=>pushBackHandler(()=>backState.current()),[])
  const title = view === 'home' ? '栖间' : view === 'chat' ? displayName(person) : view === 'phone' ? (livePhoneTitle||phoneApp?.title||'小手机') : view==='phone-call' ? '电话' : view==='phone-mood' ? '情绪看板' : view==='memory-space' ? (memoryTab==='dream'?'夜梦回响':'记忆回廊') : view==='album' ? '私人相册' :
    view === 'settings' ? (section==='供应商与订阅'&&props.vendorPageTitle?props.vendorPageTitle:section==='外观与主题'?'外观与聊天':section || '设置') :
    view === 'theme' ? '主题中心' : displayName(person) + '的资料'
  const currentSettingsTab=section&&settingTabs[section]
    ? (settingTabs[section].includes(subsection)?subsection:settingTabs[section][0])
    : (subsection||section||'')
  const settingsDetail=view==='settings'&&!!section
  const settingsHeaderSwitch=settingsDetail&&section!=='工作流'&&(currentSettingsTab==='世界书'||assistantSettingTabs.has(currentSettingsTab))
  const workflowPage=view==='settings'&&section==='工作流'
  const workflowAssistant=people.includes(workflowScope)?workflowScope:people.includes(person)?person:people[0]||''

  const nextSettingsAssistant=people.length>1?people[(people.indexOf(settingsPerson)+1)%people.length]:undefined
  const nextChatAssistant=people.length>1?people[(people.indexOf(person)+1)%people.length]:undefined
  const activeChatStyle=props.assistantAppearanceStyle??props.appearanceStyle
  const defaultAssistantSurface=!props.chatBackgroundUrl&&
    (!props.chatBackground||props.chatBackground==='theme')&&!Object.keys(props.assistantAppearanceStyle||{}).length
  const chatStationery=view==='chat'&&defaultAssistantSurface
  const paperScreen=view==='phone'&&!phoneApp&&defaultAssistantSurface?'phone':undefined
  const flower=defaultFlower(view,section,defaultAssistantSurface,!!phoneApp,memoryTab,currentSettingsTab,props.vendorPageTitle)
  const phoneThemeStyle = {
    ...props.assistantAppearanceStyle,
    '--assistant-wallpaper': props.chatBackgroundUrl ? `url(${assetUrl(props.chatBackgroundUrl)})` : undefined,
  } as CSSProperties
  const reliefPosition=settingsDetail?settingsReliefPlacement(section,currentSettingsTab,section==='供应商与订阅'?props.vendorPageTitle:undefined):undefined
  const paperSlot=view==='settings'?(reliefPosition?'settings-'+reliefPosition:'settings'):
    view==='memory-space'?(memoryTab==='dream'?'dream':'memory'):view==='phone'&&phoneApp?'phone-app':view
  const settingsArt=section?SETTINGS_THEME_PAPER_SLOTS[section]:undefined
  const tabArt=SETTINGS_THEME_TAB_PAPER_SLOTS[props.vendorPageTitle&&section==='供应商与订阅'?props.vendorPageTitle:currentSettingsTab]
  const settingsPaper=settingsArt?(tabArt?`var(--paper-${tabArt},var(--paper-${settingsArt}))`:`var(--paper-${settingsArt})`):undefined
  const pageStyle=settingsDetail&&settingsPaper?{...props.appearanceStyle,'--settings-feature-paper':settingsPaper} as CSSProperties:props.appearanceStyle
  const headerArtSlot=view==='theme'?'appearance-global':settingsDetail?(tabArt||settingsArt||paperSlot):paperSlot
  const homeLayout=props.homeLayout??(props.appearanceStyle as Record<string,string>|undefined)?.['--home-layout']
  const sceneTheme=homeLayout==='night-white'||homeLayout==='pig-claw'?homeLayout:undefined
  const scrapbook=homeLayout==='scrapbook'
  const radio=homeLayout==='radio'
  const gingerbread=homeLayout==='gingerbread'
  // The shortcut belongs to the shell on every page. The active theme only
  // paints it; call, capture and selection still own their exclusive controls.
  const showShade=!phoneCalls.active&&!(view==='chat'&&(voiceScope===scope||selection?.scope===scope))
  const tintDefaultFlower=!homeLayout&&!(props.appearanceStyle as Record<string,string>|undefined)?.['--home-quick-art']
  const railStyle={'--qj-rail-x':shadePosition.x+'%',...(tintDefaultFlower?{'--qj-quick-flower-filter':'grayscale(1) sepia(1) saturate(3.1) hue-rotate(292deg) brightness(.72) contrast(1.25)'}:{}),...(shadePosition.y===null?{}:{'--qj-rail-y':shadePosition.y+'%'})} as CSSProperties
  const shadeChats=shadeOpen?people.flatMap(assistantId=>(data.conversations[assistantId]||[]).filter(chat=>!chat.archived)
    .map(chat=>({assistantId,id:chat.id,title:chat.title?.trim()||'未命名对话',at:conversationActivity(chat)})))
    .sort((a,b)=>(Date.parse(b.at)||0)-(Date.parse(a.at)||0)):[]
  const renderShade=()=><>
    <HomeShadeTrigger sceneTheme={sceneTheme} edge={shadeEdge} onPositionChange={moveShade} open={shadeOpen} onOpen={openChatShade}/>
    {shadeOpen&&<HomeShade sceneTheme={sceneTheme} edge={shadeEdge} onClose={()=>setShadeOpen(false)} showWorkflow={Boolean(props.renderWorkflow)} chats={shadeChats}
      onNavigate={openShadeDestination} onOpenChat={chat=>openAssistantChat(chat.assistantId,chat.id)}/>}
  </>
  const circleKey=JSON.stringify(data.assistants.slice(0,2).map(a=>a.id).sort())
  const assistantIconScope=view==='chat'||view==='phone'||view==='phone-call'||view==='phone-mood'||view==='album'||view==='memory-space'||view==='profile'
  return <AssistantIconsContext.Provider value={assistantIconScope?props.assistantIcons:undefined}><div className={'qj-preview qj-quick-surface'+(view==='chat'?' qj-preview-chat':view==='home'?' qj-preview-home':view==='circle-chat'?' qj-preview-circle-chat':'')} data-home-scene-theme={sceneTheme} data-chat-stationery={chatStationery||undefined} data-scrapbook={scrapbook||undefined} data-radio={(assistantIconScope?(props.radioAssistant??radio):radio)||undefined} data-gingerbread={gingerbread||undefined} data-quick-edge={showShade&&view==='chat'&&shadeDocked?shadeEdge:undefined} data-paper-screen={paperScreen} data-phone-widget-page={((view==='phone'&&!!phoneApp)||view==='phone-mood')||undefined} data-default-flower={sceneTheme?undefined:flower} data-relief-position={reliefPosition} data-settings-surface={view==='settings'?(settingsDetail?'detail':'index'):undefined} data-theme-paper={paperSlot} data-stitch-layout={view==='circle-chat'?(props.stitchLayout??(props.appearanceStyle as Record<string,string>|undefined)?.['--bubble-stitch-layout']):undefined} data-main-nav={rootIndex>=0||undefined} style={{...pageStyle,...railStyle,...messageAvatarStyle(display)}}>
    {view!=='circle-chat'&&<header className={'qj-topbar'+(view==='chat'?' qj-chat-topbar assistant-theme-scope':view==='home'?' qj-home-topbar':view==='settings'&&!settingsDetail?' qj-settings-banner':'')} style={view==='chat'?activeChatStyle:undefined}>
      {view!=='home'&&<button type="button" className="qj-icon" aria-label="返回" onClick={handleBack}><IconBack size={18}/></button>}
      {view==='chat'
        ? <div className="qj-chat-identity"><button type="button" className="qj-avatar qj-profile-avatar" aria-label="查看当前助手资料" onClick={() => go('profile')}>{chatAvatar}</button><span className="qj-top-title qj-chat-title-line"><strong>{title}</strong>{props.showAssistantEmotion&&<AssistantEmotionBadge key={person} assistantId={person} variant="compact"/>}</span></div>
        : view==='home'
          ? sceneTheme?<span className="qj-scene-wordmark">栖间</span>:radio?<><span className="radio-wordmark">栖间</span><span className="radio-home-masthead" aria-hidden="true">晴空电台 / FM</span></>:(scrapbook||gingerbread)&&<span className="qj-scrapbook-wordmark" role="img" aria-label="栖间"/>
          : settingsDetail
            ? gingerbread ? <div className="qj-top-title qj-settings-detail-title"><strong>{title}</strong></div> : <span className="qj-settings-header-space" aria-hidden="true"/>
            : <div className="qj-top-title"><strong>{title}</strong></div>}
      {view==='chat'&&<div className="qj-chat-header-actions" role="group" aria-label="聊天快捷入口">
        <button type="button" className="qj-icon qj-chat-phone" aria-label="打开小手机" title="小手机"
          onClick={()=>go('phone')}><IconSmartphone size={17}/></button>
        <button type="button" className="qj-icon" aria-label="情绪看板" title="情绪看板"
          onClick={()=>go('phone-mood')}><IconActivity size={17}/></button>
        {props.renderWorkflow&&<button type="button" className="qj-icon" aria-label="自主生活" title="自主生活"
          onClick={()=>{openShadeDestination('workflow');setSubsection('自主生活')}}><IconWorkflow size={17}/></button>}
        {nextChatAssistant&&<button type="button" className="qj-icon qj-switch-assistant" aria-label="切换助手" title={'切换到'+displayName(nextChatAssistant)}
          onClick={()=>setPerson(nextChatAssistant)}><IconSwitch size={17}/></button>}
      </div>}
      {nextChatAssistant&&(view==='phone-call'||view==='phone-mood'||view==='memory-space'||view==='album')&&
        <button type="button" className="qj-switch-assistant qj-action" aria-label="切换助手" title={'切换到'+displayName(nextChatAssistant)}
          onClick={()=>setPerson(nextChatAssistant)}><IconSwitch size={14}/><span>{displayName(person)}</span></button>}
      {settingsHeaderSwitch&&<button type="button" className="qj-switch-assistant qj-settings-switch-assistant" aria-label="切换助手"
        disabled={!nextSettingsAssistant} title={nextSettingsAssistant?'切换到'+displayName(nextSettingsAssistant):displayName(settingsPerson)}
        onClick={()=>{if(nextSettingsAssistant)setSettingsAssistant(nextSettingsAssistant)}}><IconSwitch size={14}/><span>{displayName(settingsPerson)}</span></button>}
      {view==='phone'&&phoneApp&&!phoneApp.builtin&&props.onSharePhoneWidget&&<button type="button" className="qj-phone-top-action qj-action" onClick={()=>{
        if(props.onSharePhoneWidget?.(phoneApp.owner,phoneApp.id)){setSharedWidget({person:phoneApp.owner,id:phoneApp.id});go('chat')}
        else setPhoneNotice('暂时无法发到对话，请重试。')
      }}><IconShare size={15}/>发到对话</button>}
      {view==='settings'&&section==='供应商与订阅'&&<div id="vendor-detail-top-actions" className="qj-vendor-top-actions"/>}
      <PaperHeaderPrint slot={headerArtSlot}
        appearance={assistantIconScope?(view==='chat'?activeChatStyle:phoneThemeStyle):undefined}/>
      {view==='chat'&&activeConversation?.id&&<WindowTokenBar key={person+':'+activeConversation.id} conversationId={activeConversation.id} messages={actualMessages} radio={Boolean(props.radioAssistant??radio)}
      onArchiveAndStartNew={props.onArchiveAndStartNew?()=>props.onArchiveAndStartNew!(activeConversation.id,person):undefined}/>}
    </header>}

    {view==='chat'&&errorNotice&&<div className="qj-chat-error assistant-theme-scope" style={activeChatStyle} role="alert">
      <div className="qj-chat-error-copy">
        <strong>{errorNotice.startsWith('重新生成')?'重新生成失败':'聊天提示'}</strong>
        <span>{errorNotice.replace(/^重新生成失败[：:] */u,'')}</span>
      </div>
      <button type="button" className="qj-icon" aria-label="关闭聊天提示" onClick={()=>{
        if(props.chatError)props.onDismissChatError?.()
        else setAttachmentError(null)
      }}><IconClose size={16}/></button>
    </div>}
    {!assistantIconScope&&view!=='circle-chat'&&<PaperFooterPrint slot={headerArtSlot}/>}
    {view==='profile'&&<PaperFooterPrint slot={headerArtSlot} appearance={phoneThemeStyle}/>}
    <div className="theme-decoration-top" aria-hidden="true"/>
    <main data-dream-reader={view==='memory-space'&&memoryTab==='dream'||undefined} aria-label={settingsDetail?title:undefined} className={'qj-main'+(view==='chat'?' qj-chat-scroll assistant-theme-scope':'')+(rootSwipe?' qj-root-swipe':'')} style={view==='chat'?activeChatStyle:undefined} ref={mainRef} {...scrolling.events}>
      {view==='circle-chat'&&<CompanionCircle key={view+circleKey}
        assistants={data.assistants} avatarFrameTheme={props.avatarFrameTheme} avatarFrameRound={display.avatarShape!=='square'} userAvatar={props.userAvatar} userName={props.userName} reply={props.onCircleReply} showToolCalls={display.showToolCalls}
        libraryStickerSources={libraryStickerSources} worldbookStickerSources={props.worldbookStickerSources} speak={props.onSpeak}
        initialDraft={circleDrafts.current.get(circleKey)} onDraftChange={text=>circleDrafts.current.set(circleKey,text)}
        chatOpen onBack={handleBack}
        transcribe={props.onTranscribeVoice?(file,signal)=>props.onTranscribeVoice!(person,file,signal):undefined}/>}
      {view==='home'&&<WindowHome
        sceneTheme={sceneTheme} scrapbook={scrapbook} radio={radio} gingerbread={gingerbread} windowArt={props.homeWindowArt} main={mainOwner} date={clock} onPin={pinWindow}
        windows={people.map(owner=>{
          const conversations=data.conversations[owner]||[]
          const recent=liveConversations(conversations)[0]
          const pins=conversationPins[owner]||[]
          const summarize=({item,at}:{item:ConversationView;at:string})=>{
            const incoming=incomingStamp(item.messages)
            return {id:item.id,title:item.title,at,lastChatAt:lastConversationMessageAt(item.messages),pinned:pins.includes(item.id),
              unread:Boolean(incoming&&readLetters[windowSessionKey(owner,item.id)]!==incoming)}
          }
          return {
            id:owner,name:displayName(owner),currentId:data.activeIds[owner],
            recent:recent&&summarize(recent),
            sessions:liveConversations(conversations,pins).map(summarize),
            archived:conversations.filter(item=>item.archived).map(item=>({...summarize({item,at:conversationActivity(item)}),excerpt:recentInteraction(item)})),
          }
        })}
        onChat={(owner,id)=>{
          if(!id&&props.onCreateConversation){createAssistantChat(owner);return}
          openAssistantChat(owner,id)
        }}
        onCreate={props.onCreateConversation?createAssistantChat:undefined}
        onPinSession={toggleConversationPin}
        onProfile={owner=>{setPerson(owner);go('profile')}}
        onRename={props.onRenameConversation} onArchive={props.onArchiveConversation} onDelete={props.onDeleteConversation}
      />}
      {view === 'chat' && <div className="qj-chat assistant-theme-scope" ref={chatRef} data-conversation-id={activeConversation?.id} data-background={props.chatBackground} data-stitch-layout={props.assistantStitchLayout??props.stitchLayout??(activeChatStyle as Record<string,string>|undefined)?.['--bubble-stitch-layout']} data-bubble={props.bubbleStyle} style={{ fontSize: display.fontSize, backgroundImage:props.chatBackgroundUrl?`url(${assetUrl(props.chatBackgroundUrl)})`:undefined, ...(props.bubbleImageUrl?{"--qj-bubble-image":`url(${assetUrl(props.bubbleImageUrl)})`}:{}) } as CSSProperties}>
        {historyStart > 0 && <button type="button" className="qj-history-more" onClick={loadOlderMessages}>加载更早消息</button>}
        {actualMessages.slice(historyStart).map((m,i)=>{
          const isPlayableVoice=(a:Attachment)=>a.type?.startsWith('audio/')&&Boolean(a.preview||a.dataUrl||a.assetId)
          const voiceBars=m.attachments?.filter(isPlayableVoice).map((a,j)=>
            <VoiceMessage key={a.assetId||j} transcript={a.voiceTranscript}
              recognitionFailure={m.role==='user'?a.voiceRecognitionFailure:undefined}
              onConfigureHearing={m.role==='user'?openHearingSetup:undefined}
              src={assetUrl(a.preview||a.dataUrl||'/api/attachments/'+encodeURIComponent(a.assetId||''))}/>
          )||[]
          const hasVoice=voiceBars.length>0
          const workflowFolded=m.workflowFolded===true&&m.id?.startsWith('workflow-output:')
          const autonomousNote=m.taskRunId?.startsWith('pulse-')||m.contextNote==='自主生活'
          const mood=autonomousNote?pulseMessageMood(m.pulseMood):undefined
          const cleaned=cleanupMessageText(m.content||'')
          const echo=m.role==='assistant'&&cleaned.includes('现在是你的花园时间')?splitGardenInstructionEcho(cleaned):null
          const text=echo?.content??cleaned
          const workflowTrace=workflowTraces.byHead.get(m)
          const instruction=m.taskDetails||echo?.instruction
          if(workflowFolded&&workflowTraces.hidden.has(m))return null
          const taskLine=workflowTrace
            ?<ChatTaskLine label={workflowTrace.some(step=>step.workflowFolded)?'工作流记录':'工作流指令'}>
              {workflowTrace.map(step=><Fragment key={step.id}>
                {!!step.taskDetails&&<><small>{step.taskRunId?.endsWith(':handoff')?'助手回执':'运行指令'}</small><p>{step.taskDetails}</p></>}
                {step.workflowFolded&&<><small>结果</small><p>{step.content}</p></>}
              </Fragment>)}
            </ChatTaskLine>
            :echo?.instruction?<ChatTaskLine label="工作流指令"><small>运行指令</small><p>{instruction}</p></ChatTaskLine>
            :hasChatTaskLine(m)?<ChatTaskLine label={m.contextNote==='定时任务'?'定时任务记录':'任务详情'}><small>{m.contextNote||'定时任务'}</small><p>{instruction||m.contextNote||'定时任务'}</p></ChatTaskLine>:null
          const showReasoning=Boolean(display.showReasoning&&m.reasoning)
          const calls=(display.showToolCalls||m.toolTraceAlways)&&m.role==='assistant'&&m.id
            ?callsForReply(toolCalls,activeConversation?.id||'',person,m.id,m.toolRunId):[]
          // This belongs to the exact reply in this conversation, never an older or off-screen request.
          const waiting=Boolean(props.sending&&m.id&&m.id===props.generatingMessageId&&
            m.role==='assistant'&&!text&&!showReasoning&&!calls.length&&!m.taskRunId&&!m.attachments?.length)
          const files=m.attachments?.filter(a=>!isPlayableVoice(a))||[]
          const photos=files.flatMap((a,index)=>a.type?.startsWith('image/')&&(a.preview||a.dataUrl||a.assetId)?[index]:[])
          const isSticker=(a:Attachment)=>a.sticker??a.name==='图片表情'
          const photoSet=new Set(photos)
          const stickerIndexes=new Set(photos.filter(index=>isSticker(files[index])))
          const voiceOnly=hasVoice&&!text&&!showReasoning&&!calls.length&&!m.taskRunId&&!stickerIndexes.size
          const actionId=m.id||'legacy-photo:'+String(historyStart+i)
          const openMessageAction=(target:HTMLElement)=>{
            if(selecting||(!m.id&&!photos.length))return
            const index=target.closest<HTMLElement>('[data-chat-photo]')?.dataset.chatPhoto
            const photo=index===undefined?(photos.length===1?photos[0]:undefined):Number(index)
            if(m.id||photo!==undefined)setMessageAction({scope,id:actionId,photo})
          }
          const actionPhoto=messageAction?.photo
          const canPreviewPhoto=(attachment:Attachment)=>!selecting&&!isSticker(attachment)
          // Keep original attachment indexes for the long-press and photo actions.
          const renderAttachment=(a:Attachment,j:number)=><div key={j} className="qj-message-attachment">{a.type==='application/x-qijian-widget'?<ChatWidget person={person} id={a.widgetId||a.assetId||''} onEvent={props.onPhoneWidgetEvent} expanded={sharedWidget?.person===person&&sharedWidget.id===(a.widgetId||a.assetId)}/>:photoSet.has(j)?<img loading="lazy" decoding="async" src={assetUrl(a.preview||a.dataUrl||'/api/attachments/'+encodeURIComponent(a.assetId||''))} alt={a.name}
          className={isSticker(a)?'qj-chat-sticker':undefined} data-chat-photo={j} draggable={false} tabIndex={!selecting?0:undefined}
          role={canPreviewPhoto(a)?'button':undefined} aria-haspopup={canPreviewPhoto(a)?'dialog':undefined}
          data-chat-photo-open={canPreviewPhoto(a)?'':undefined}
          onClick={e=>{
            if(canPreviewPhoto(a)&&(!suppressPhotoTap.current||e.detail===0))openChatPhoto(a,e.currentTarget)
          }}
          onKeyDown={e=>{
            if(selecting)return
            if(e.key==='ContextMenu'||e.key==='F10'&&e.shiftKey||e.key==='Enter'&&!canPreviewPhoto(a)){
              e.preventDefault();openMessageAction(e.currentTarget)
            }else if(canPreviewPhoto(a)&&(e.key==='Enter'||e.key===' ')){
              e.preventDefault();openChatPhoto(a,e.currentTarget)
            }
          }}
/>:<span>{a.name}</span>}</div>
          const inBubbleStickers=stickerIndexes.size>0&&<div className="qj-bubble-stickers">
            {[...stickerIndexes].map(index=>renderAttachment(files[index],index))}
          </div>
          const externalAttachments=files.map((a,j)=>stickerIndexes.has(j)?null:renderAttachment(a,j))
          const date=messageDate(m)
          const previousDate=i===0?null:messageDate(actualMessages[historyStart+i-1])
          const divider=display.time&&!waiting?chatTimeDivider(date,previousDate):''
          // 私聊不显示名字（一对一知道是谁）；群聊在 CompanionCircle 保留名字。
          const detailTime=messageDetailTime(date)
          const bubbleUsage=m.role==='assistant'&&display.token?m.usage:undefined
          const canShowInfo=!!(detailTime||bubbleUsage)&&!selecting
          const showInfo=canShowInfo&&shownMessageInfo?.scope===scope&&shownMessageInfo.id===actionId
          return <Fragment key={m.id||historyStart+i}>
            {divider&&<time className="qj-chat-time-divider" dateTime={date?.toISOString()}>{divider}</time>}
            {taskLine}
            {(!workflowFolded&&(!echo?.instruction||text||hasVoice||files.length>0))&&<div className={'qj-message '+(selecting?'selecting ':'')+(m.role==='user'?'mine':'from')}
            onPointerDown={e=>{
              const target=e.target as HTMLElement
              if(e.button!==0||(!m.id&&!photos.length)||selecting||target.closest('button,input,textarea,summary'))return
              cancelPress();suppressPhotoTap.current=false;pressStart.current={x:e.clientX,y:e.clientY}
              pressTimer.current=setTimeout(()=>{suppressPhotoTap.current=true;openMessageAction(target);pressTimer.current=null},500)
            }}
            onPointerMove={e=>{if(pressTimer.current!==null&&Math.hypot(e.clientX-pressStart.current.x,e.clientY-pressStart.current.y)>10){suppressPhotoTap.current=true;cancelPress()}}}
            onPointerUp={cancelPress} onPointerCancel={cancelPress} onPointerLeave={cancelPress}
            onContextMenu={e=>{if((e.target as HTMLElement).closest('[data-chat-info-control], .qj-message-info'))return;if(m.id||photos.length){e.preventDefault();cancelPress();suppressPhotoTap.current=true;openMessageAction(e.target as HTMLElement)}}}
            onClickCapture={event=>{
              if(!selecting||!m.id||(event.target as HTMLElement).closest('.qj-select-rail'))return
              event.preventDefault();event.stopPropagation();toggleSelected(m.id)
            }}
            onClick={event=>{
              // 点一下气泡切换操作栏；长按刚触发/拖动滚动后的 click 不算点按。
              if(selecting||suppressPhotoTap.current||(!m.id&&!photos.length))return
              const target=event.target as HTMLElement
              if(!target.closest('.qj-message-content'))return
              if(target.closest('button,input,textarea,select,summary,a,[role="button"],[data-chat-photo-open],.qj-message-actions,.qj-message-info,.qj-html-preview,.reasoning,iframe'))return
              if(window.getSelection()?.toString())return
              if(messageAction?.scope===scope&&messageAction.id===actionId)setMessageAction(null)
              else openMessageAction(target)
            }}>
            {selecting&&m.id&&<label className="qj-select-rail"><input type="checkbox" checked={selected.includes(m.id)}
              aria-label={'选择第 '+(historyStart+i+1)+' 条消息'} onChange={()=>toggleSelected(m.id!)}/></label>}{m.role!=='user'&&display.assistantAvatar&&<span className="qj-avatar" {...avatarFrameProps(props.avatarFrameTheme,displayName(person),false,display.avatarShape!=='square',person)}>{avatar(person)}</span>}
        {waiting?<ChatWaitingIndicator label={generationLabel}/>:<div className="qj-message-content">{m.role==='assistant'?((text||m.reasoning||calls.length||hasVoice||stickerIndexes.size||!m.attachments?.length)?<div className={'qj-ai-bubble'+(voiceOnly?' qj-voice-only':'')}>{showReasoning&&m.reasoning&&<MessageReasoning key={scope+m.id} source={m.reasoning}
          onTranslate={m.id?props.onTranslateReasoning:undefined}/>}<MessageToolTrace calls={calls}/>{text&&<SugarJarScopeContext.Provider value={m.id&&m.id!==props.generatingMessageId&&!isPrivateMemory(m)&&!isPrivateMemory(activeConversation)?person:null}><RichText text={text} previewHtml stickerSources={stickerSources} softWrap/></SugarJarScopeContext.Provider>}
          {hasVoice&&<div className="qj-bubble-voices">{voiceBars}</div>}{inBubbleStickers}{mood&&<small className="qj-pulse-mood">{mood}</small>}
        </div>:null):hasVoice?<div className={'qj-ai-bubble qj-user-voice-bubble'+(voiceOnly?' qj-voice-only':'')}>
          {m.content&&<p className="qj-user-voice-text">{m.content}</p>}<div className="qj-bubble-voices">{voiceBars}</div>{inBubbleStickers}
        </div>:inBubbleStickers?<div className="qj-user-sticker-bubble">{m.content&&<p>{m.content}</p>}{inBubbleStickers}</div>:m.content?<p>{m.content}</p>:null}{externalAttachments}
        {m.role==='assistant'&&m.historyVisionNotice&&<small className="qj-history-vision-notice" role="status">{m.historyVisionNotice}</small>}
        {showInfo&&<div className="qj-message-info">
          {detailTime&&<time dateTime={date?.toISOString()}>{detailTime}</time>}
          {bubbleUsage&&<TokenUsageDetails usage={bubbleUsage}/>}
        </div>}
        {messageAction?.scope===scope&&messageAction.id===actionId&&!selecting&&
          <MessageActionBar close={()=>setMessageAction(null)}
            album={actionPhoto!==undefined&&photos.includes(actionPhoto)?()=>{setMessageAction(null);void saveChatPhoto(files[actionPhoto],m,actionPhoto)}:undefined}
            edit={m.id&&(props.onEditMessage||(m.role==='user'&&props.onEditAndResend))?()=>{
              setEmojiOpen(false);setToolsOpen(false);setBindingPanel(null);setTokensOpen(false)
              setMessageEdit({scope,id:m.id!,text:m.content,canResend:m.role==='user'});setMessageAction(null)
            }:undefined}
            copy={text.trim()?()=>void copyMessage(m.role==='assistant'?text:m.content):undefined}
            select={m.id?()=>{setSelection({scope,ids:[m.id!]});setMessageAction(null)}:undefined}
            speak={m.role==='assistant'&&props.onSpeak&&m.content.trim()?()=>{setMessageAction(null);void speak(cleanupMessageText(m.content))}:undefined}
            remove={m.id&&props.onDeleteMessages?()=>{setMessageAction(null);void confirmDeleteMessages([m.id!])}:undefined}
            regenerate={m.id&&m.id===regeneratableMessageId&&props.onRegenerateMessage?()=>{
              setEmojiOpen(false);setToolsOpen(false);setBindingPanel(null);setTokensOpen(false)
              setMessageAction(null);void props.onRegenerateMessage?.(m.id!)
            }:undefined} busy={props.sending}/>}
        </div>}{m.role==='user'&&display.userAvatar&&<span className="qj-avatar" {...avatarFrameProps(props.avatarFrameTheme,'',true,display.avatarShape!=='square')}>{props.userAvatar?<img src={assetUrl(props.userAvatar)} alt=""/>:(props.userName||'我').slice(0,1)}</span>}</div>}</Fragment>})}
      </div>}
      {view === 'phone' && <div className={'assistant-theme-scope phone-theme-scope'+(phoneApp?'':' phone-desktop-theme-scope')} data-background={props.chatBackground} data-bubble={props.bubbleStyle} style={phoneThemeStyle}>
        {phoneNotice&&<p role="alert" className="qj-phone-notice">{phoneNotice}</p>}
        <PaperFooterPrint slot={paperSlot}/>
        <PhoneDesktop sugarOwner={person} detailIcons={Boolean(sceneTheme)} desktopTop={<PhoneCalendar assistants={data.assistants}/>} assistants={data.assistants} selected={phoneApp} open={openPhoneApp} onSelect={setPhoneApp} onEvent={props.onPhoneWidgetEvent}/>
      </div>}
      {view === 'phone-mood' && <div className="assistant-theme-scope phone-theme-scope" data-background={props.chatBackground} style={phoneThemeStyle}>
        <PaperFooterPrint slot={paperSlot}/>
        <PhoneMoodDashboard key={person} person={person} name={displayName(person)}/>
      </div>}
      {view === 'album' && <div className="assistant-theme-scope phone-theme-scope" data-background={props.chatBackground} style={phoneThemeStyle}><PaperFooterPrint slot={paperSlot}/><PhotoAlbum key={person} person={person}/></div>}
      {view==='phone-call'&&<div className="assistant-theme-scope phone-theme-scope phone-call-theme-scope" data-background={props.chatBackground} data-bubble={props.bubbleStyle} style={phoneThemeStyle}>
        <PaperFooterPrint slot={paperSlot}/>
        <PhoneCallPage assistantId={person} name={displayName(person)} avatar={avatar(person)} canCall={!!props.onVoiceTurn}
          busy={!!phoneCalls.active} version={phoneCalls.version} activeId={phoneCalls.active?.id} onDial={()=>{phoneCalls.dial(person)}}/>
      </div>}
      {view === 'memory-space' && <div className="assistant-theme-scope phone-theme-scope memory-scene-theme-scope" data-background={props.chatBackground} data-bubble={props.bubbleStyle} style={phoneThemeStyle}>
        <PaperFooterPrint slot={paperSlot}/>
        <Suspense fallback={<p role="status">正在加载记忆空间…</p>}>
          {props.renderMemorySpace?.(person,memoryTab)}
        </Suspense>
      </div>}
      {view === 'settings' && <div className="qj-page qj-settings-page" data-provider-settings={section==='供应商与订阅'||undefined}>
        <Suspense fallback={<p role="status">正在加载设置…</p>}>{section ? <>
          {
            section === '工作流' ? <>
              {workflowPage&&workflowAssistant&&<div className="qj-workflow-actions" role="group" aria-label="自主生活助手范围">
                <div className="workflow-assistant-strip">
                  {quickWorkflow&&currentSettingsTab==='定时与闹钟'&&<button type="button" aria-pressed={workflowScope==='all'} onClick={()=>setWorkflowScope('all')}><span>全部</span></button>}
                  {people.map(id=><button type="button" key={id} aria-pressed={workflowAssistant===id&&!(quickWorkflow&&currentSettingsTab==='定时与闹钟'&&workflowScope==='all')}
                  title={displayName(id)} onClick={()=>setWorkflowScope(id)}><span>{displayName(id)}</span></button>)}</div>
                {/* 自主生活：定时/闹钟/哨兵在面板里新建编辑取消 */}
              </div>}
              <SettingsContent section={section} selected={subsection} onSelect={setSubsection} render={tab=>tab==='自主生活'
                ? <ReservedAutonomy key={workflowAssistant} defaultOpen={quickWorkflow} renderExisting={workflowAssistant&&props.renderSettings
                    ? ()=>props.renderSettings?.('自主生活',workflowAssistant):undefined}/>
                : props.renderWorkflow?.(quickWorkflow&&workflowScope==='all'?'all':workflowAssistant,workflowAssistant,workflowNew)}/>
            </> :
            <SettingsContent key={section} section={section} selected={subsection} onSelect={tab=>{setSubsection(tab);if(tab!=='备份')setCloudReconnect(0)}} render={tab=>{
              if(tab==='权限') return props.renderSystem?.()
              if(tab==='供应商') return props.renderSettings?.('中转',person)
              if(tab==='世界书') return props.renderResource?.('world',settingsPerson)
              if(tab==='MCP') return props.renderResource?.('mcp')
              if(tab==='备份') return <>
                {props.renderBackup?.()}
                <SettingsDisclosure key={cloudReconnect} name="cloud" label="云同步" sub="可选，把数据同步到自己的服务器" initiallyOpen={cloudReconnect>0}>
                  {()=>props.renderSettings?.('可选云同步',person)}
                </SettingsDisclosure>
              </>
              if(tab==='Token 汇总'||tab==='Token量') return <TokenUsageSummary
                records={collectTokenUsage(people.flatMap(id=>(data.conversations[id]||[]).map(c=>({
                  assistantId:id,conversationId:c.id,messages:c.messages
                }))))} assistantName={displayName}/>
              if(tab==='聊天展示') return <ChatDisplaySettings compact
                injection={(slots)=><div key={settingsPerson}>{props.renderSettings?.('信息注入',settingsPerson,slots)}</div>}/>
              if(assistantSettingTabs.has(tab)) return <div key={tab+settingsPerson}>{props.renderSettings?.(tab,settingsPerson)}</div>
              if(tab==='表情包管理') return <StickerManager/>
              return props.renderSettings?.(tab,person)
            }}/>}

        </> : <>

          {sceneTheme==='pig-claw'&&<div className="qj-pig-settings-hero" aria-hidden="true"><span className="qj-pig-settings-mascot"><PigFace hooves/></span><strong>噗叽抓娃娃</strong></div>}
          <nav className="qj-row-group" aria-label="设置目录">{sceneTheme==='pig-claw'&&<span className="qj-pig-settings-tag" aria-hidden="true">设置工具</span>}{settingItems.map(([name])=>{
            const Icon=settingsIcons[name]
            return <button type="button" key={name} className="qj-row" data-settings-entry={name} onClick={()=>openSection(name)}>
              <Icon size={17} className="qj-settings-row-icon"/><span>{settingsDirectoryLabels[name]??name}</span><i aria-hidden="true"><IconChevronRight size={14}/></i>
            </button>
          })}</nav>
        </>}</Suspense>
      </div>}
      {view === 'profile' && <div className="qj-page">
        {props.renderProfile?.(person)}
      </div>}
    </main>
    {view==='chat'&&chatPhoto?.scope===scope&&<ChatPhotoViewer photo={chatPhoto} style={activeChatStyle} onClose={()=>setChatPhoto(null)}/>}
    {view==='chat'&&messageEdit?.scope===scope&&actualMessages.some(message=>message.id===messageEdit.id)&&
      <MessageEditDialog key={messageEdit.id} initialText={messageEdit.text} style={activeChatStyle} busy={props.sending}
        onCancel={()=>setMessageEdit(null)}
        onSave={props.onEditMessage?text=>props.onEditMessage!(messageEdit.id,text):undefined}
        onResend={messageEdit.canResend&&props.onEditAndResend?text=>{void props.onEditAndResend!(messageEdit.id,text)}:undefined}/>}
    {view==='chat'&&selecting&&<div className="qj-select-bar assistant-theme-scope" style={activeChatStyle} aria-label="多选操作"><button type="button" disabled={!selected.length} onClick={()=>setPosterOpen(true)}><IconShare size={15}/>合并转发</button><button type="button" disabled={!selected.length} onClick={()=>void confirmDeleteMessages(selected,true)}><IconTrash size={15}/>删除</button><button type="button" onClick={()=>setSelection(null)}><IconClose size={15}/>关闭</button></div>}
    {view==='chat'&&posterOpen&&<ChatPoster theme={activeChatStyle} messages={actualMessages.filter(m=>m.id&&selected.includes(m.id)).map(m=>({
      ...m,attachments:m.attachments?.map(a=>{
        const sticker=a.sticker||a.name==='图片表情',image=sticker||a.type?.startsWith('image/')
        const preview=assetUrl(a.dataUrl||a.preview||'')
        const stable=a.assetId?assetUrl('/api/attachments/'+encodeURIComponent(a.assetId)):''
        return {name:a.name,sticker,src:image?(stable||preview):undefined,fallbackSrc:stable&&preview!==stable?preview:undefined}
      })
    }))} assistantName={displayName(person)} userName={props.userName||'我'} assistantAvatar={assetUrl(avatarSource(person)||'')} userAvatar={assetUrl(props.userAvatar||'')} stickerSources={stickerSources} onClose={()=>setPosterOpen(false)}/>}
    {view === 'chat' && modelOpen && <Suspense fallback={<div className="qj-tool-tray assistant-theme-scope" style={activeChatStyle} role="status">正在加载模型…</div>}><div className="qj-picker-scope assistant-theme-scope" style={activeChatStyle}>{props.renderModelPicker?.(()=>setModelOpen(false))}</div></Suspense>}
    {view === 'chat' && props.pending && <div className="qj-attachment-list assistant-theme-scope" style={activeChatStyle} aria-label="待发送消息"><span>{props.pending.status==='needs_review'?'等待确认':'待发送'}：{props.pending.text||'附件'}{props.pending.attachments?.map(a=>' · '+(a.name||'附件')).join('')}<button onClick={()=>setPendingEdit({scope,text:props.pending?.text||''})}>编辑</button><button onClick={()=>{setPendingEdit(null);props.onCancelPending?.()}}>撤回</button>{props.pending.status==='needs_review'&&<button disabled={props.sending} onClick={props.onConfirmPending}>发送</button>}</span></div>}
    {view === 'chat' && props.pending && pendingEdit?.scope===scope && <div className="qj-pending-edit assistant-theme-scope" style={activeChatStyle}><ExpandableTextarea aria-label="编辑待发送消息" value={pendingEdit.text} onChange={e=>setPendingEdit({scope,text:e.target.value})}/><button onClick={()=>{if(props.onEditPending?.(pendingEdit.text))setPendingEdit(null)}} disabled={!pendingEdit.text.trim()&&!props.pending.attachments?.length}>保存</button><button onClick={()=>setPendingEdit(null)}>取消</button></div>}
    {view === 'chat' && attachments.length>0 && <div className="qj-attachment-list assistant-theme-scope" style={activeChatStyle} aria-label="待发送附件">{attachments.map((a,i)=><ChatDraftAttachment key={a.assetId||i} name={a.name} src={a.type?.startsWith('image/')?assetUrl(a.dataUrl||a.preview||(a.assetId?'/api/attachments/'+encodeURIComponent(a.assetId):'')):undefined} onRemove={()=>setAttachments(old=>old.filter((_,j)=>i!==j))}/>)}</div>}
    {view==='chat'&&copyNotice?.scope===scope&&<p className="qj-chat-copy-toast assistant-theme-scope" style={activeChatStyle}
      role={copyNotice.failed?'alert':'status'}>{copyNotice.failed?'没能复制，请再试一次':'已复制'}</p>}
    {view === 'chat' && albumNotice?.scope===scope && <p className="qj-chat-album-toast assistant-theme-scope" data-failed={albumNotice.failed?'true':undefined} style={activeChatStyle}
      role={albumNotice.failed?'alert':'status'}>{albumNotice.text}{albumNotice.failed&&<button data-icon-action="" type="button" aria-label="关闭提示" onClick={()=>setAlbumNotice(undefined)}><IconClose size={13}/></button>}</p>}
    <input ref={imagePicker} hidden type="file" accept="image/*" multiple onChange={e=>void addFiles(e.target.files)}/>
    <input ref={filePicker} hidden type="file" multiple onChange={e=>void addFiles(e.target.files)}/>
    <input ref={cameraPicker} hidden type="file" accept="image/*" capture="environment" onChange={e=>void addFiles(e.target.files)}/>
    {view==='chat'&&selection?.scope!==scope&&voiceScope===scope&&activeConversation?.id&&props.onSendVoice&&<ComposerVoiceRecorder key={scope} stopSignal={voiceStopSignal}
      onClose={()=>setVoiceScope(null)} sending={props.sending}
      onSend={file=>props.onSendVoice!(person,activeConversation.id,file,'')}
      onTranscribe={props.onTranscribeVoice?(file,signal)=>props.onTranscribeVoice!(person,file,signal):undefined}
      onUse={text=>{props.onDraftChange?.([draft,text].filter(Boolean).join('\n'));setVoiceScope(null);setVoiceMode(false);requestAnimationFrame(()=>composeRef.current?.focus({preventScroll:true}))}}/>}
    {view==='chat'&&readingThisHistory&&<div className="qj-latest-row assistant-theme-scope" style={activeChatStyle}><button data-icon-action="" type="button" className="qj-action" aria-label="回到最新" title="回到最新" onClick={jumpToLatest}><IconArrowBottom size={16}/></button></div>}
    {view==='chat'&&emojiOpen&&selection?.scope!==scope&&voiceScope!==scope&&<div ref={emojiTray} className="qj-tool-tray qj-emoji-tray assistant-theme-scope" style={activeChatStyle} role="dialog" aria-label="选择表情"><EmojiPicker onClose={()=>setEmojiOpen(false)} onEmoji={emoji=>{const field=composeRef.current,start=field?.selectionStart??draft.length,end=field?.selectionEnd??start;props.onDraftChange?.(draft.slice(0,start)+emoji+draft.slice(end));requestAnimationFrame(()=>{field?.setSelectionRange(start+emoji.length,start+emoji.length)})}} onSticker={url=>void addSticker(url)}/></div>}
    {view==='chat'&&(bindingPanel||tokensOpen)&&<div ref={quickPanelRef} className="qj-chat-quick-panels">
    {bindingPanel&&<div className="qj-tool-tray qj-binding-tray assistant-theme-scope" style={activeChatStyle} role="dialog" aria-label="工具">
      <header><div className="qj-binding-title"><strong>工具</strong><button data-icon-action="" type="button" className="qj-binding-gear" aria-label="打开世界书和 MCP 管理" title="管理世界书和 MCP" onClick={()=>{setBindingPanel(null);go('settings');settingsReturn.current='chat';openSection('世界书与 MCP');setSettingsAssistant(person);setSubsection('世界书')}}><IconGear size={12}/></button><small title={displayName(person)}>{displayName(person)}</small></div><span className="qj-binding-actions"><button type="button" className="qj-icon" aria-label="关闭" onClick={()=>setBindingPanel(null)}><IconClose size={18}/></button></span></header>
      {!display.toolsEnabled&&<p role="status">工具调用总开关已关闭；已勾选的 MCP 暂不会随对话发送。</p>}
      <div className="qj-binding-body">{props.renderBinding?.(()=>{setBindingPanel(null);go('settings');settingsReturn.current='chat';openSection('世界书与 MCP');setSettingsAssistant(person);setSubsection('世界书')})}</div>
    </div>}
    {tokensOpen&&<section className="qj-tool-tray qj-turn-tokens assistant-theme-scope" style={activeChatStyle} role="dialog" aria-label="最近 5 条 Token 用量">
      <header><strong>最近 5 条 Token 用量</strong><button type="button" className="qj-icon" aria-label="关闭 Token 明细" onClick={()=>setTokensOpen(false)}><IconClose size={16}/></button></header>
      <div className="qj-token-window-total">窗口总量：{windowTokenTotal}</div>
      <TokenUsageList records={tokenRows.slice(0,RECENT_TOKEN_LIMIT)} currentModel={props.modelLabel}/>
    </section>}
    </div>}
    {view === 'chat' && selection?.scope!==scope && (voiceScope!==scope||voiceMode) && <div className="qj-composer assistant-theme-scope" style={activeChatStyle}><PaperFooterPrint slot="chat"/><div className="qj-compose-box qj-compact-compose-box">
      {voiceMode&&props.onSendVoice&&activeConversation?.id
        ?<button type="button" className="qj-hold-talk" aria-label="按住说话" aria-pressed={voiceScope===scope}
          onPointerDown={e=>{e.preventDefault();setToolsOpen(false);setBindingPanel(null);setEmojiOpen(false);setVoiceScope(scope)}}
          onPointerUp={()=>setVoiceStopSignal(n=>n+1)} onPointerLeave={()=>{if(voiceScope===scope)setVoiceStopSignal(n=>n+1)}}
          onPointerCancel={()=>setVoiceStopSignal(n=>n+1)}
          onContextMenu={e=>e.preventDefault()}>{voiceScope===scope?'松开 结束':'按住 说话'}</button>
        :<ExpandableTextarea key={scope} textareaRef={composeRef} className="qj-compose-input" value={draft} onChange={e=>props.onDraftChange?.(e.target.value)} {...ime.fieldEvents} placeholder={'给'+displayName(person)+'发消息…'} rows={1} aria-label="输入消息"/>}
      <div className="qj-compose-actions">
        <button ref={toolsButton} type="button" className="qj-icon qj-compose-plus" aria-label="聊天工具" aria-expanded={quickPanelOpen}
        onPointerDown={ime.preserveFocus} onClick={()=>{setBindingPanel(null);setVoiceScope(null);setEmojiOpen(false);setTokensOpen(false);setToolsOpen(!quickPanelOpen)}}>
        {quickPanelOpen?<IconClose size={18}/>:<IconPlus size={18}/>}
      </button>
        <span className="qj-compose-spacer" aria-hidden="true"/>
        {props.onSend&&activeConversation?.id&&<ChatNotebookButton key={scope} destination={displayName(person)} panelHost={()=>notebookHost.current}
          canSend={!props.sending&&!!activeConversation?.id} beforeOpen={()=>{setToolsOpen(false);setBindingPanel(null);setEmojiOpen(false);setTokensOpen(false)}}
          send={async(text,accepted)=>{
            if(visibleChatScope.current!==scope||submitLock.current||!props.onSend)return
            const lock=Symbol()
            submitLock.current=lock
            const release=()=>{if(submitLock.current===lock)submitLock.current=null}
            try{await props.onSend(text,[],()=>{release();accepted();if(visibleChatScope.current===scope)jumpToLatest()},true)}
            finally{release()}
          }}/>}
        <button ref={emojiButton} type="button" className="qj-icon" aria-label="表情" aria-expanded={emojiOpen} onClick={()=>{setToolsOpen(false);setBindingPanel(null);setVoiceScope(null);setTokensOpen(false);setEmojiOpen(v=>!v)}}><IconEmoji size={19}/></button>
        {voiceMode&&voiceReady?<button type="button" className="qj-icon" aria-label="切换键盘" onClick={()=>{
          setToolsOpen(false);setBindingPanel(null);setEmojiOpen(false);setVoiceMode(false);requestAnimationFrame(()=>composeRef.current?.focus({preventScroll:true}))
        }}><IconEdit size={19}/></button>
        :voiceReady&&<button type="button" className="qj-icon" aria-label="语音输入" onClick={()=>{setToolsOpen(false);setBindingPanel(null);setEmojiOpen(false);setVoiceMode(true)}}><IconMic size={19}/></button>}
        {props.sending&&!draft.trim()&&!attachments.length&&!ime.active?<button type="button" className="qj-send" aria-label="停止生成" onClick={props.onStop}><IconStop size={16}/></button>
        :(!!draft.trim()||attachments.length>0||ime.active||!voiceReady)&&<button type="button" className="qj-send" aria-label="发送" disabled={(!draft.trim()&&!attachments.length&&!ime.active)||readingFiles} onPointerDown={ime.preserveFocus} onClick={()=>void submit()}><IconSend size={17}/></button>}
      </div></div>
      {toolsOpen&&<div ref={attachmentActionsRef} className="qj-tool-tray qj-tools-panel assistant-theme-scope" style={activeChatStyle} role="dialog" aria-label="聊天工具">
        <div className="qj-attachment-actions">
          <ChatQuickToolTile kind="camera" label="拍照" onClick={()=>{setToolsOpen(false);cameraPicker.current?.click()}}><IconCamera size={21}/></ChatQuickToolTile>
          <ChatQuickToolTile kind="album" label="相册" onClick={()=>{setToolsOpen(false);imagePicker.current?.click()}}><IconPhoto size={21}/></ChatQuickToolTile>
          <ChatQuickToolTile kind="file" label="文件" onClick={()=>{setToolsOpen(false);filePicker.current?.click()}}><IconFile size={21}/></ChatQuickToolTile>
          {props.renderBinding&&<ChatQuickToolTile kind="tools" label="工具" onClick={()=>{setToolsOpen(false);setBindingPanel('tools')}}><IconPlug size={21}/></ChatQuickToolTile>}
          <ChatQuickToolTile kind="token" label="用量" accessibleLabel="Token 明细" onClick={()=>{setToolsOpen(false);setTokensOpen(true)}}><IconChart size={21}/></ChatQuickToolTile>
        </div>
        {props.renderModelPicker&&<div className="qj-compose-secondary">
          <button type="button" className="qj-compose-model qj-compose-model-in-tools" aria-label={'选择模型'+(props.modelLabel?'：'+props.modelLabel:'')} title={props.modelLabel||'选择模型'} onClick={()=>{setToolsOpen(false);setBindingPanel(null);setEmojiOpen(false);setTokensOpen(false);setModelOpen(true)}}><IconGrid size={17}/><span>{props.modelLabel||'选择模型'}</span></button>
        </div>}
      </div>}
      <div ref={notebookHost}/></div>}
    {view === 'chat' && speechStatus && <div className="qj-chat-speech-status assistant-theme-scope" style={activeChatStyle} role="status">{speechStatus}{speechPlayer.current&&<button type="button" onClick={()=>{stopSpeech();setSpeechStatus('')}}>停止播放</button>}</div>}
    {showMainNav&&
      <nav className="qj-bottom" aria-label="主要导航">
        {rootPages.map(([destination,label])=><button key={destination} data-destination={destination} type="button" aria-label={label} title={label}
          aria-current={view===destination?'page':undefined}
          onClick={()=>go(destination)}><span className="qj-nav-dot" aria-hidden="true"/><span className="qj-nav-label">{label}</span></button>)}
      </nav>}
    {showShade&&renderShade()}
    {props.launchIntro&&<LaunchSplash eligible={view==='home'&&!props.openChatSignal&&!props.openSettingsSignal&&!props.openSubscriptionSignal&&!phoneCalls.active}/>}
    {phoneCalls.active&&props.onVoiceTurn&&((call)=><PhoneCallOverlay key={call.id} call={call}
      name={displayName(call.assistantId)} avatar={avatar(call.assistantId)} now={phoneCalls.now}
      theme={call.assistantId===person?props.assistantAppearanceStyle:undefined}
      onAccept={()=>phoneCalls.accept(call.id)} onClose={()=>{phoneCalls.dismiss()}}
      onMinimize={()=>openAssistantChat(call.assistantId,call.conversationId)}
      onConnected={()=>phoneCalls.change(call.id,'connected')} onStopped={message=>phoneCalls.fail(call.id,message)}
      realtimeAsr={props.voiceRealtimeAsr?.(call.assistantId)} onTurn={(file,signal,hooks)=>props.onVoiceTurn!(call.assistantId,call.conversationId,file,signal,hooks)}/>)(phoneCalls.active)}
    {!phoneCalls.active&&phoneCalls.notice&&<div className="phone-call-notice" role="status">{phoneCalls.notice}<button data-icon-action="" type="button" aria-label="关闭通话提示" onClick={phoneCalls.clearNotice}><IconClose size={14}/></button></div>}
  </div></AssistantIconsContext.Provider>
}

function SettingsDisclosure({name,label,sub,initiallyOpen=false,children}:{name:string;label:string;sub?:string;initiallyOpen?:boolean;children:()=>ReactNode}){
  const [visited,setVisited]=useState(initiallyOpen)
  return <details className="qj-settings-disclosure" data-settings-disclosure={name} open={initiallyOpen}
    onToggle={event=>{if(event.currentTarget.open)setVisited(true)}}>
    <summary><span className="qj-disclosure-text"><b>{label}</b>{sub&&<small>{sub}</small>}</span><IconChevronRight size={14}/></summary>
    {visited&&<div className="qj-settings-disclosure-content">{children()}</div>}
  </details>
}

function SettingsContent({section,selected,onSelect,render}:{section:string;selected:string;onSelect:(v:string)=>void;render:(v:string)=>ReactNode}){
  const tabs=settingTabs[section]||[section]
  const current=tabs.includes(selected)?selected:tabs[0]
  const tabsRef=useRef<HTMLElement>(null)
  useLayoutEffect(()=>{
    const list=tabsRef.current
    const active=list?.querySelector<HTMLElement>('[aria-selected="true"]')
    if(!list||!active)return
    const left=active.offsetLeft-list.offsetLeft
    if(left<list.scrollLeft)list.scrollLeft=left
    else if(left+active.offsetWidth>list.scrollLeft+list.clientWidth)list.scrollLeft=left+active.offsetWidth-list.clientWidth
  },[current])
  const move=(event:React.KeyboardEvent<HTMLButtonElement>,index:number)=>{
    let next=index
    if(event.key==='ArrowRight')next=(index+1)%tabs.length
    else if(event.key==='ArrowLeft')next=(index+tabs.length-1)%tabs.length
    else if(event.key==='Home')next=0
    else if(event.key==='End')next=tabs.length-1
    else return
    event.preventDefault();onSelect(tabs[next]);tabsRef.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus()
  }
  return <>{tabs.length>1&&<nav ref={tabsRef} className="qj-settings-tabs" data-settings-section={section} role="tablist" aria-label={section+'分类'}>{tabs.map((tab,index)=><button key={tab} type="button" role="tab" aria-selected={tab===current} tabIndex={tab===current?0:-1} className={tab===current?'active':''} onKeyDown={event=>move(event,index)} onClick={()=>onSelect(tab)}>{tab}</button>)}</nav>}<div key={current} className="qj-settings-content"><Suspense fallback={<p role="status">正在加载设置…</p>}>{render(current)}</Suspense></div></>
}
