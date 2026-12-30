import type {GameReply} from './gameModuleTypes'
import {FishRoundStatus} from './GameHouse'
import type {AvatarFrameTheme} from './ThemeAvatarFrames'
import {localDayKey} from './timeContext.mjs'
import './ThemeAvatarFrames.css'
import LaunchSplash from './LaunchSplash'
import {writeClipboardText} from './nativeSystem.mjs'
import {bootLog} from './bootLog.mjs'
import {recordUserNotice} from './safeMode.mjs'
import {useToolCalls} from './toolCalls'
import {latestRegeneratableMessageId} from './messageOps.mjs'
import {ChatPhotoViewer,type ChatPhotoView} from './ChatPhotoViewer'
import {SETTINGS_THEME_PAPER_SLOTS,SETTINGS_THEME_TAB_PAPER_SLOTS} from './themePack.mjs'
import {ENABLE_THEME_SKINS} from './plainBase'
import {CompanionCircle,type CircleReply} from './CompanionCircle'
import {WindowHome} from './WindowHome'
import {PaperFooterPrint} from './PaperHeaderPrint'
import {AppTopBar,type AppTopBarActions} from './AppTopBar'
import {HomeShade, HomeShadeTrigger, readShadePosition, type ShadePosition, type ShadeDestination} from './HomeShade'
import {Capacitor} from '@capacitor/core'
import {lastConversationMessageAt,stampKey as windowSessionKey} from './windowStamps.mjs'
import {useShellSwipe} from './useShellSwipe'
import {ChatComposer} from './ChatComposer'
import {getChatDraft,setChatDraft} from './chatDrafts.mjs'
import {useChatBottomFollow} from './useChatBottomFollow'
import {ExpandableTextarea} from './ExpandableTextarea'
import {PhotoAlbum} from './PhotoAlbum'
import {addAlbumPhoto,ALBUM_LIMIT} from './albumStore.mjs'
import { MessageEditDialog } from './MessageEditDialog'
import { TokenUsageList } from './TokenUsageHistory'
import { collectTokenUsage,collectRecentTokenUsage } from './tokenUsageHistory'
import { ChatDisplaySettings, messageAvatarStyle, useChatDisplay } from './ChatDisplay'
import {StickerManager} from './StickerManager'
import { Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type CSSProperties, type ComponentType, } from 'react'
import { apiFetch, assetUrl } from './apiBase.mjs'
import {ChatMessageList,type ChatMessageActions,type ChatMessageView,type ChatAttachment} from './ChatMessageList'
import { cleanupMessageText } from './messageCleanup.mjs'
import { persistChatMedia, readChatAttachment } from './chatAttachment'
import { LEGACY_ASSISTANTS, migrateLocalStorage } from './assistantIdentity'
import {centralSet} from './centralWriteGate.mjs'
import './uiTokens.css'
import './AppLayout.css'
import './ChatStationery.css'
import './FlowerNotes.css'
import { defaultFlower, settingsReliefPlacement } from './layout/flowerNotes'
import './ChatQuickPanels.css'
import './Gingerbread.css'
import './NightWhiteSkin.css'
import './SettingsForm.css'
import './SettingsPaper.css'
import { IconBook, IconChevronRight, IconArrowBottom, IconClose, IconTrash, IconShare, IconWorkflow, IconGear, QjChevron, IconChat, IconEmoji, IconChart, IconPlug, IconSparkles, IconShield, IconArchive, IconActivity, IconGrid, IconInfo } from './icons'
import { settingsGridItems, aggregateSettingTabs, assistantSettingTabs, type SettingsSection } from './layout/sections'
import { confirmDialog } from './uiDialog'
import './WorkflowToolbar.css'
import { pushBackHandler, handleBack } from './backStack.mjs'
import { PhoneDesktop, usePhoneWidgetTitle, type OpenPhoneApp, type PhoneBuiltin, type PhoneSwitchInfo } from './PhoneDesktop'
import { IconPalette, IconDatabase,  IconMemory, type IconProps } from './icons'
import type {WidgetBridge} from './phoneWidgetBridge.mjs'
import type {MemorySpaceTab} from './MemorySpace'
import { EmojiPicker } from './EmojiPicker'
import {stickerAttachment,useStickerDisplaySources} from './imageStickers'
import { PhoneCallOverlay, PhoneCallPage } from './PhoneCalls'
import { usePhoneCalls } from './usePhoneCalls'
import { ComposerVoiceRecorder } from './ComposerVoiceRecorder'
import { ChatPoster } from './ChatPoster'
import { ChatDraftAttachment } from './ChatDraftAttachment'
import {isPrivateMemory} from './memoryPrivacy.mjs'
import {readCircleConversation,readCircleRows} from './circleHistory.mjs'
import {GROUP_CHAT_EVENT,frozenChatCount,hasFrozenChatMessage,hasFrozenGroupMessage,readFrozenChatPage} from './largeChatStore.mjs'
import {FrozenChatPage,type FrozenPageData} from './FrozenChatPage'
import {makeQuote,planFavoriteCards,type ChatQuote} from './chatQuote.mjs'
import {saveUserFavorite,readUserFavorites} from './sugarJar.mjs'
import {type ChatSearchHit} from './chatSearch.mjs'
import {HOME_LIFE_KEY,normalizeHomeLifeState,searchHomeLife,settleHomeLife} from './homeLife.mjs'
import {readHeavyLocal} from './idbStateStore.mjs'
import {searchUserHistoryInWorker,releaseUserHistoryIndex} from './historyWorkerClient.mjs'
import {stripTagletCards} from './tagletCards.mjs'

// The two swipe surfaces are Home and the assistant's phone desktop.
const rootPages=[['home','主页'],['phone','小手机']] as const
const settingsIcons:Record<SettingsSection,ComponentType<IconProps>>={
  '全局主题':IconPalette,'聊天展示':IconChat,'表情包':IconEmoji,'Token量':IconChart,
  '模型管理':IconDatabase,'世界书':IconBook,'MCP':IconPlug,'SKILL':IconSparkles,
  '记忆':IconMemory,'生活日常':IconWorkflow,'权限':IconShield,
  '备份':IconArchive,'诊断':IconActivity,'工具看板':IconGrid,'说明':IconInfo,
}
const MAIN_WINDOW_KEY='ai-home.home.mainWindow.v1'
const READ_LETTERS_KEY='ai-home.home.readLetters.v1'
type View = 'circle-chat' | 'home' | 'chat' | 'phone' | 'phone-call' | 'memory-space' | 'album' | 'settings' | 'profile'
type Person = string
type AssistantView = { id: string; name: string; avatar?:string }
type MessageView = ChatMessageView
type ConversationView = { archived?: boolean; id: string; title: string; messages: MessageView[]; updatedAt?:string }
type Attachment = ChatAttachment
type AppLayoutProps = {
  vendorPageTitle?:string
  modelLabel?:string
  showAssistantEmotion?:boolean
  renderModelPicker?:(close:()=>void)=>ReactNode
  homeLayout?:string
  avatarFrameTheme?:AvatarFrameTheme
  homeWindowArt?:Partial<Record<"record"|"flowers",string>>
  clawArt?:{doll?:string;bonus?:string}
  stitchLayout?:string
  radioAssistant?:boolean
  appearanceStyle?:CSSProperties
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
  openDiagnosticsSignal?:number
  openSubscriptionSignal?:number
  onViewChange?:(view:Exclude<View,'circle-chat'>)=>void
  renderSystem?: (person:string) => ReactNode
  renderMemorySpace?: (person:string,tab:MemorySpaceTab)=>ReactNode
  onTranscribeVoice?: (person:string,file:File,signal:AbortSignal)=>Promise<string>
  onSendVoice?: (person:string,conversationId:string,file:File,text:string)=>Promise<boolean>
  onSharePhoneWidget?:(person:string,widgetId:string)=>boolean
  onPhoneWidgetEvent?:WidgetBridge
  onCircleReply?:CircleReply
  onGameReply?:GameReply
  onVoiceTurn?: (person:string,conversationId:string,file:File,signal:AbortSignal,hooks?:any)=>Promise<Blob|null>
  canVoiceCall?: (person:string)=>boolean
  voiceRealtimeAsr?: (person:string)=>any
  onResolveCallConversation?: (assistantId:string,preferredId?:string)=>string|null
  renderSettings?: (section: string, person: string, checkSlot?: Record<string, HTMLElement | null>) => ReactNode
  renderWorkflow?: (scope: string, defaultAssistant: string) => ReactNode
  renderProfile?: (person: string) => ReactNode
  renderBackup?: () => ReactNode
  renderResource?:(kind:'world'|'mcp', worldAssistant?:string)=>ReactNode
  renderBinding?: ()=>ReactNode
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
  onContinueMessage?:(id:string)=>Promise<unknown>
  onSwitchMessageVersion?:(id:string,index:number)=>void
  onConfirmPending?:()=>void
  chatError?: string
  onDismissChatError?:()=>void
  onPersonChange?: (id:string)=>void
  onConversationChange?: (id:string,assistantId?:string)=>void
  onCreateConversation?: (assistantId?:string)=>void
  onArchiveConversation?: (id: string, archived: boolean, assistantId?:string) => void
  onDeleteConversation?: (id:string,assistantId?:string)=>void|Promise<void>
  onDraftChange?: (value:string)=>void
  onSend?: (text:string,attachments:Attachment[],onUserAccepted?:()=>void,preserveDraft?:boolean,quote?:ChatQuote|null)=>void|Promise<unknown>
  onTagletChoose?: (messageId:string,blockKey:string,resolution:{choice:string;outcome?:'confirmed'|'cancelled';at?:string},sendText:string)=>void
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


// journal 禁写（rescan 82c0 P1-2）：置顶/已读/主窗口/快捷位置恢复
// 未完成期间只在会话内生效，不落盘拼代（与配额失败同口径）。
function persistLayoutPref(key:string,value:unknown){
  try{centralSet(localStorage,key,JSON.stringify(value))}catch{/* session-only */}
}
export default function AppLayout(props:AppLayoutProps = {}) {
  const [view, setView] = useState<View>(()=>{try{return sessionStorage.getItem('ai-home.afterRestoreSection')==='data'?'settings':'home'}catch{return 'home'}})
  useEffect(() => { props.onViewChange?.(view==='circle-chat'?'home':view) }, [view, props.onViewChange])
  const [shadeOpen,setShadeOpen]=useState(false)
  const settingsReturn=useRef<View>('home')
  const socialReturn=useRef<View>('home')
  const quickWorkflowReturn=useRef<View>('home')
  const [shadePosition,setShadePosition]=useState(readShadePosition)
  const shadeEdge=shadePosition.x<50?'left':'right'
  const shadeDocked=shadePosition.x<=5||shadePosition.x>=95
  function moveShade(position:ShadePosition){
    setShadePosition(position)
    persistLayoutPref('qijian.quick-actions.position',position)
  }
  useEffect(()=>{
    if(view!=='home'||props.openChatSignal||props.openSettingsSignal||props.openSubscriptionSignal){
      setShadeOpen(false)
    }
  },[view,props.openChatSignal,props.openSettingsSignal,props.openSubscriptionSignal])
  const [storedData] = useState(()=>readAssistantState(!props.conversations))
  const data = { assistants: props.assistants || storedData.assistants, conversations: props.conversations || storedData.conversations, activeIds: props.activeIds || storedData.activeIds }
  // 附件懒加载完成时重渲染，把 /api/attachments/<id> 换成 blob: URL。
  const [attachmentTick,setAttachmentTick]=useState(0)
  useEffect(()=>{
    let queued=false
    const onWarm=()=>{if(queued)return;queued=true;requestAnimationFrame(()=>{queued=false;setAttachmentTick(t=>t+1)})}
    window.addEventListener('aihome:attachments-warm',onWarm)
    return ()=>window.removeEventListener('aihome:attachments-warm',onWarm)
  },[])
  const people = useMemo(()=>data.assistants.map(a=>a.id),[data.assistants])
  const [mainWindow,setMainWindow]=useState(()=>stored<string>(MAIN_WINDOW_KEY,''))
  const mainOwner=people.includes(mainWindow)?mainWindow:people[0]||''
  const [readLetters,setReadLetters]=useState(()=>stored<Record<string,string>|null>(READ_LETTERS_KEY,{})||{})
  function pinWindow(owner:string){
    setMainWindow(owner)
    persistLayoutPref(MAIN_WINDOW_KEY,owner)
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
  const chatAvatarFallback=person===LEGACY_ASSISTANTS[0].id&&!avatarSource(person)
  const memorySpaceReturn=useRef<'home'|'phone'>('phone')
  const phoneReturn=useRef<'home'|'chat'>('home')
  const [phoneApp,setPhoneApp]=useState<OpenPhoneApp|null>(null)
  const livePhoneTitle=usePhoneWidgetTitle(phoneApp?.owner??person,phoneApp?.id)
  const [phoneNotice,setPhoneNotice]=useState('')
  const [phoneSwitchInfo,setPhoneSwitchInfo]=useState<PhoneSwitchInfo|null>(null)
  const [sharedWidget,setSharedWidget]=useState<{person:string;id:string}|null>(null)
  useEffect(()=>{if(view==='chat'&&sharedWidget)setSharedWidget(null)},[view,sharedWidget])
  useEffect(()=>{setPhoneApp(null);setPhoneNotice('');setSharedWidget(null)},[person])
  const [memoryTab,setMemoryTab]=useState<MemorySpaceTab>('memory')

  const [conversationPins,setConversationPins]=useState(readConversationPins)
  useEffect(()=>{
    const onPins=(event:Event)=>{
      const detail=(event as CustomEvent).detail
      if(!detail?.owner||!detail?.id)return
      setConversationPins(old=>({...old,[detail.owner]:(old[detail.owner]||[]).filter(id=>id!==detail.id)}))
    }
    window.addEventListener('qijian:conversation-pins',onPins)
    return ()=>window.removeEventListener('qijian:conversation-pins',onPins)
  },[])
  function toggleConversationPin(assistantId:string,conversationId:string){
    const ids=conversationPins[assistantId]||[]
    const updated={...conversationPins,[assistantId]:ids.includes(conversationId)?ids.filter(id=>id!==conversationId):[...ids,conversationId]}
    setConversationPins(updated)
    persistLayoutPref(CONVERSATION_PINS_KEY,updated)
  }
  const [section, setSection] = useState<string | null>(()=>{try{if(sessionStorage.getItem('ai-home.afterRestoreSection')==='data'){return '备份'}}catch{}return null})
  const [subsection,setSubsection]=useState(()=>{try{if(sessionStorage.getItem('ai-home.afterRestoreSection')==='data'){sessionStorage.removeItem('ai-home.afterRestoreSection');return ''}}catch{}return ''})
  const [cloudReconnect,setCloudReconnect]=useState(0)
  const [quickWorkflow,setQuickWorkflow]=useState(false)
  type ChatPanel='tools'|'voice'|'emoji'|'tokens'|'binding'|'model'|'search'|'notebook'
  const [chatPanel,setChatPanel]=useState<ChatPanel|null>(null)
  const toolsOpen=chatPanel==='tools',emojiOpen=chatPanel==='emoji',tokensOpen=chatPanel==='tokens',modelOpen=chatPanel==='model',searchOpen=chatPanel==='search'
  const bindingPanel=chatPanel==='binding'
  const notebookHost=useRef<HTMLDivElement>(null)
  const openChatPanel=(next:ChatPanel|null)=>{
    // 正在新建便签时保留未保存原文，不让其他快捷入口挤掉它。
    if(chatPanel==='notebook'&&next!=='notebook'&&notebookHost.current?.querySelector('.qj-notebook textarea'))return false
    setChatPanel(next);return true
  }
  const [voiceMode,setVoiceMode]=useState(false)
  const [voiceStopSignal,setVoiceStopSignal]=useState(0)
  const emojiTray=useRef<HTMLDivElement>(null)
  const emojiButton=useRef<HTMLButtonElement>(null)
  useEffect(()=>{
    if(!emojiOpen)return
    const outside=(e:PointerEvent)=>{
      if(e.target instanceof Node&&(emojiTray.current?.contains(e.target)||emojiButton.current?.contains(e.target)))return
      setChatPanel(current=>current==='emoji'?null:current)
    }
    document.addEventListener('pointerdown',outside,true)
    return ()=>document.removeEventListener('pointerdown',outside,true)
  },[emojiOpen])

  const composeRef=useRef<HTMLTextAreaElement>(null)
  const [pendingEdit,setPendingEdit]=useState<{scope:string;text:string}|null>(null)
  const quickPanelRef=useRef<HTMLDivElement>(null)
  const attachmentActionsRef=useRef<HTMLDivElement>(null)
  const toolsButton=useRef<HTMLButtonElement>(null)
  const quickPanelOpen=Boolean(toolsOpen||bindingPanel||tokensOpen)
  useEffect(()=>{
    if(!quickPanelOpen||view!=='chat')return
    const outside=(event:PointerEvent)=>{
      if(event.target instanceof Node&&(quickPanelRef.current?.contains(event.target)||attachmentActionsRef.current?.contains(event.target)||toolsButton.current?.contains(event.target)))return
      setChatPanel(null)
    }
    document.addEventListener('pointerdown',outside,true)
    return ()=>document.removeEventListener('pointerdown',outside,true)
  },[quickPanelOpen,view])

  useEffect(() => {
    if (!props.openChatSignal) return
    setShadeOpen(false)
    setView('chat')
    setSection(null)
    setChatPanel(null)
  }, [props.openChatSignal])
  useEffect(() => {
    if (!props.openSettingsSignal) return
    setShadeOpen(false)
    settingsReturn.current='home'
    setView('settings')
    setSection('备份')
    setSubsection('')
    setCloudReconnect(props.openSettingsSignal)
    setChatPanel(null)
  }, [props.openSettingsSignal])
  useEffect(() => {
    if (!props.openDiagnosticsSignal) return
    setShadeOpen(false)
    settingsReturn.current='home'
    setView('settings')
    setSection('诊断')
    setSubsection('')
    setChatPanel(null)
  }, [props.openDiagnosticsSignal])
  useEffect(()=>{
    if(!props.openSubscriptionSignal)return
    setShadeOpen(false)
    settingsReturn.current='home'
    setView('settings');setSection('模型管理');setSubsection('供应商')
    setChatPanel(null)
  },[props.openSubscriptionSignal])
  const [conversation, setConversation] = useState<{assistantId:string;id:string}|null>(null)
  const availableConversations = data.conversations[person] || []
  const chosenId=conversation?.assistantId===person?conversation.id:''
  const activeConversationId=(props.onConversationChange&&data.activeIds[person])||chosenId||data.activeIds[person]
  const activeConversation=availableConversations.find(c=>!c.archived&&c.id===activeConversationId)||availableConversations.find(c=>!c.archived)
  const scope=JSON.stringify([person,activeConversation?.id||''])
  const voiceScope=chatPanel==='voice'?scope:null
  const toolCalls=useToolCalls(view==='chat'?activeConversation?.id||'':'')
  useLayoutEffect(()=>{setChatPanel(null)},[scope,view])
  const phoneCalls=usePhoneCalls({
    canCall:id=>!!props.onVoiceTurn&&(props.canVoiceCall?.(id)??true),
    hasAssistant:id=>people.includes(id),
    resolveConversation:(id,preferred)=>{
      if(props.onResolveCallConversation)return props.onResolveCallConversation(id,preferred)
      const available=(data.conversations[id]||[]).filter(item=>!item.archived)
      return available.find(item=>item.id===preferred)?.id||available.find(item=>item.id===data.activeIds[id])?.id||available[0]?.id||null
    },
    onOpening:()=>{setShadeOpen(false);setChatPanel(null)},
  })
  const [attachmentDrafts,setAttachmentDrafts]=useState<Record<string,Attachment[]>>({})
  const attachments=attachmentDrafts[scope]||[]
  const [messageAction,setMessageAction]=useState<{scope:string;id:string;photo?:number;selectedText?:string}|null>(null)
  const [pendingQuote,setPendingQuote]=useState<{scope:string;quote:ChatQuote}|null>(null)
  const [searchQuery,setSearchQuery]=useState('')
  const [searchResult,setSearchResult]=useState<{hits:ChatSearchHit[];total:number;truncated:boolean}|null>(null)
  const [searchError,setSearchError]=useState('')
  const [searchGroupTick,setSearchGroupTick]=useState(0)
  useEffect(()=>{if(!searchOpen)return;const changed=()=>setSearchGroupTick(v=>v+1);window.addEventListener(GROUP_CHAT_EVENT,changed);return()=>{window.removeEventListener(GROUP_CHAT_EVENT,changed);releaseUserHistoryIndex()}},[searchOpen])
  const [messageEdit,setMessageEdit]=useState<{scope:string;id:string;text:string;canResend:boolean}|null>(null)
  const [chatPhoto,setChatPhoto]=useState<(ChatPhotoView&{scope:string;attachment:Attachment;message:MessageView;index:number})|null>(null)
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
  const toggleSelected=(id:string)=>setSelection(old=>({scope,ids:old?.scope===scope&&old.ids.includes(id)?old.ids.filter(x=>x!==id):[...(old?.scope===scope?old.ids:[]),id]}))
  const setAttachments=(update:Attachment[]|((old:Attachment[])=>Attachment[]))=>setAttachmentDrafts(old=>({...old,[scope]:typeof update==='function'?update(old[scope]||[]):update}))
  const [attachmentError,setAttachmentError] = useState<{scope:string;message:string}|null>(null)
  useEffect(()=>{
    if(!attachmentError)return
    recordUserNotice(attachmentError.message,'短暂提示 · 附件')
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
    if(visibleChatScope.current===scope){setCopyNotice({scope,failed:!ok});if(!ok)recordUserNotice('没能复制，请重试','短暂提示 · 复制')}
  }
  const [albumNotice,setAlbumNotice]=useState<{scope:string;text:string;failed?:boolean}>()
  useEffect(()=>{
    if(!albumNotice||albumNotice.failed)return
    const timer=window.setTimeout(()=>setAlbumNotice(current=>current===albumNotice?undefined:current),2300)
    return ()=>window.clearTimeout(timer)
  },[albumNotice])
  function openChatPhoto(attachment:Attachment,trigger:HTMLElement,message?:MessageView,index=0){
    // 原始引用交给查看器统一解析（assetUrl），本地附件未就绪时
    // 先占位、就绪广播后自动换真图。
    const sources=Array.from(new Set([
      attachment.assetId?'/api/attachments/'+encodeURIComponent(attachment.assetId):'',
      attachment.dataUrl,attachment.preview,
    ].filter(Boolean) as string[]))
    if(!sources.length)return
    trigger.focus({preventScroll:true})
    setMessageAction(null)
    setChatPhoto({scope,alt:attachment.name||'聊天图片',sources,attachment,
      message:message||{role:'assistant',content:''},index})
  }
  // 点图片本身保存：私人相册（这位助手的）或手机相册（原生图库/下载）。
  async function saveChatPhotoToGallery(attachment:Attachment){
    try{
      const raw=attachment.assetId?'/api/attachments/'+encodeURIComponent(attachment.assetId):attachment.dataUrl||attachment.preview||''
      if(!raw)throw Error('聊天图片原件不可用')
      const response=raw.startsWith('/api/')?await apiFetch(raw,{credentials:'include'}):await fetch(assetUrl(raw))
      if(!response.ok)throw Error('无法读取图片原件')
      const blob=await response.blob()
      const native=(globalThis as any).AiHomeSystem
      if(typeof native?.saveImageToGallery==='function'){
        const dataUrl=await new Promise<string>((resolve,reject)=>{
          const reader=new FileReader();reader.onload=()=>resolve(String(reader.result));reader.onerror=()=>reject(Error('图片读取失败'));reader.readAsDataURL(blob)})
        const result=JSON.parse(native.saveImageToGallery(attachment.name||'qijian.png',dataUrl.slice(dataUrl.indexOf(',')+1)))
        if(!result.ok)throw Error(result.error||'保存失败')
      }else{
        const url=URL.createObjectURL(blob)
        const link=document.createElement('a');link.href=url;link.download=attachment.name||'qijian.png';link.click()
        window.setTimeout(()=>URL.revokeObjectURL(url),4000)
      }
      setAlbumNotice({scope,text:'已保存到手机相册'})
    }catch(error){const text=error instanceof Error?error.message:'无法保存照片';setAlbumNotice({scope,text,failed:true});recordUserNotice(text,'短暂提示 · 相册')}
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
      const date=message.at?localDayKey(message.at):undefined
      await addAlbumPhoto(person,blob,{note:line,...(/^\d{4}-\d{2}-\d{2}$/.test(date||'')?{date}: {})})
      setAlbumNotice({scope,text:'已存入相册'})
    }catch(error){const text=error instanceof Error?error.message:'无法保存照片';setAlbumNotice({scope,text,failed:true});recordUserNotice(text,'短暂提示 · 相册')}
    finally{savingAlbum.current.delete(id)}
  }

  const [readingFiles,setReadingFiles] = useState(false)
  const imagePicker=useRef<HTMLInputElement>(null)
  const filePicker=useRef<HTMLInputElement>(null)
  const cameraPicker=useRef<HTMLInputElement>(null)
  async function addSticker(url:string){
    if(readingFiles||attachments.length>=8)return
    setReadingFiles(true);setAttachmentError(null);setChatPanel(current=>current==='emoji'?null:current)
    try{
      const {base64:_,...sticker}=stickerAttachment(url)
      const saved=await persistChatMedia(sticker)
      if(visibleChatScope.current===scope)setAttachments(old=>[...old,{...saved,sticker:true}].slice(0,8))
    }catch(error){setAttachmentError({scope,message:error instanceof Error?error.message:'表情保存失败'})}
    finally{setReadingFiles(false)}
  }
  async function addFiles(list:FileList|null){
    if(!list)return
    const files=Array.from(list),allowed=files.slice(0,Math.max(0,8-attachments.length))
    const overflow=files.length-allowed.length
    setReadingFiles(true);setAttachmentError(overflow?{scope,message:'每条消息最多 8 个附件，另外 '+overflow+' 个未添加。'}:null)
    const added:Attachment[]=[]
    try {
      for(const file of allowed){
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
    persistLayoutPref(READ_LETTERS_KEY,next)
  },[readLetterKey,openLetterStamp,readLetters])
  // Draft text lives in the chatDrafts store (or a controlled prop in
  // fixtures); reading it here must stay imperative so typing never
  // re-renders this layout. Only ChatComposer subscribes reactively.
  const readDraft=()=>props.draft ?? getChatDraft(scope)
  const writeDraft=(value:string)=>{if(props.draft!==undefined)props.onDraftChange?.(value);else setChatDraft(scope,value)}
  const voiceReady=!!(props.onSendVoice&&activeConversation?.id)
  const currentTokenConversations=data.conversations[person]||[]
  const tokenRows=useMemo(()=>tokensOpen?collectRecentTokenUsage([
    ...currentTokenConversations.map(c=>({assistantId:person,conversationId:c.id,messages:c.id===activeConversation?.id?actualMessages:c.messages})),
    ...(!activeConversation?[{assistantId:person,conversationId:'',messages:actualMessages}]:[]),
  ]):[],[tokensOpen,currentTokenConversations,person,activeConversation?.id,actualMessages])
  const windowTokenRows=useMemo(()=>tokensOpen?collectTokenUsage([{assistantId:person,conversationId:activeConversation?.id||'',messages:actualMessages}]):[],
    [tokensOpen,person,activeConversation?.id,actualMessages])
  const windowTokenTotal=windowTokenRows.reduce((sum,r)=>sum+(r.total??0),0)
  const windowTokenUnknown=windowTokenRows.filter(r=>r.total===undefined).length
  const latestWindowInput=windowTokenRows.find(r=>r.promptTokens!==undefined)?.promptTokens
  const visibleChatScope=useRef('')
  visibleChatScope.current=view==='chat'?scope:''
  const chatRenderScope=useRef('')
  if(view==='chat'&&chatRenderScope.current!==scope){chatRenderScope.current=scope;bootLog('chat-render-start',`messages=${actualMessages.length}`)}
  useEffect(()=>{if(view==='chat')bootLog('chat-first-render')},[view,scope])
  const submitLock=useRef<symbol|null>(null)
  const mainRef = useRef<HTMLElement>(null)
  const chatRef = useRef<HTMLDivElement>(null)
  const [readingHistory,setReadingHistory]=useState<{scope:string;count:number}|null>(null)
  const readingThisHistory=readingHistory?.scope===scope?readingHistory:null
  const [historyWindow, setHistoryWindow] = useState({ scope: '', limit: 40 })
  const [historicalPage,setHistoricalPage]=useState<{scope:string;start:number;end:number}|null>(null)
  const fixedPage=historicalPage?.scope===scope?historicalPage:null
  const [frozenPage,setFrozenPage]=useState<(FrozenPageData&{scope:string})|null>(null)
  const [frozenError,setFrozenError]=useState('')
  const currentFrozen=frozenPage?.scope===scope?frozenPage:null
  const frozenCount=activeConversation?frozenChatCount(person,activeConversation.id):0
  const frozenRequest=useRef(0)
  const clearFrozen=()=>{++frozenRequest.current;setFrozenPage(null);setFrozenError('')}
  useEffect(()=>{clearFrozen()},[scope,view])
  async function openFrozen(owner:string,conversationId:string,start?:number,messageId?:string){
    const request=++frozenRequest.current,requestScope=JSON.stringify([owner,conversationId])
    setFrozenError('')
    try{
      const page=await readFrozenChatPage(owner,conversationId,{start,count:40,messageId})
      if(frozenRequest.current!==request||scopeRef.current!==requestScope)return
      if(!page.rows.length){setFrozenError('没有找到冻结原文');return}
      scrollingRef.current?.pause()
      setFrozenPage({...page,scope:requestScope})
      if(messageId)window.setTimeout(()=>document.querySelector('[data-message-id="'+CSS.escape(messageId)+'"]')?.scrollIntoView({block:'center'}),120)
    }catch(error){
      if(frozenRequest.current===request)setFrozenError('冻结聊天包读取失败：'+String((error as Error).message||error))
    }
  }
  const [circleJump,setCircleJump]=useState<{id:string;nonce:number}|null>(null)
  const baseHistoryLimit = historyWindow.scope === scope ? historyWindow.limit : 40
  // Keep the visible history window stable if a new message arrives while reading older ones.
  const historyLimit = baseHistoryLimit + (readingThisHistory ? Math.max(0,actualMessages.length-readingThisHistory.count) : 0)
  const display = useChatDisplay()
  const stage = props.generationStage
  const generationLabel = stage === 'tools' ? '调用工具' : stage === 'connecting' ? '连接中' : stage === 'buffering' ? '生成中' : '准备中'

  const pinnedReadingStart=readingThisHistory&&historyLimit>120?Math.max(0,readingThisHistory.count-baseHistoryLimit):null
  const historyEnd=fixedPage?Math.min(actualMessages.length,fixedPage.end):pinnedReadingStart!==null?Math.min(actualMessages.length,pinnedReadingStart+120):actualMessages.length
  const historyStart=fixedPage?Math.min(fixedPage.start,Math.max(0,historyEnd-1)):pinnedReadingStart??Math.max(0,actualMessages.length-Math.min(120,historyLimit))

  function loadOlderMessages(){
    scrolling.pause()
    if(fixedPage||baseHistoryLimit>=120){
      const start=Math.max(0,historyStart-40)
      setHistoricalPage({scope,start,end:Math.min(actualMessages.length,start+120)})
    }else setHistoryWindow({scope,limit:Math.min(120,baseHistoryLimit+40)})
  }
  function loadNewerMessages(){
    scrolling.pause()
    const end=Math.min(actualMessages.length,historyEnd+40)
    if(end===actualMessages.length){setHistoricalPage(null);setHistoryWindow({scope,limit:120})}
    else setHistoricalPage({scope,start:Math.max(0,end-120),end})
  }
  // 记忆「跳回来源会话」：先把历史窗口扩到包含目标消息，再滚动定位并短暂描边。
  const actualMessagesRef=useRef(actualMessages);actualMessagesRef.current=actualMessages
  const scopeRef=useRef(scope);scopeRef.current=scope
  const scrollingRef=useRef<{pause:()=>void}|null>(null)
  useEffect(()=>{
    const onJump=(event:Event)=>{
      const detail=(event as CustomEvent).detail||{}
      if(!detail.messageId)return
      if(detail.person&&detail.conversationId&&scopeRef.current!==JSON.stringify([detail.person,detail.conversationId]))return
      const rows=actualMessagesRef.current
      const index=rows.findIndex((m:any)=>m.id===detail.messageId)
      if(index<0){
        if(detail.person&&detail.conversationId&&hasFrozenChatMessage(detail.person,detail.conversationId,detail.messageId))void openFrozen(detail.person,detail.conversationId,undefined,detail.messageId)
        return
      }
      clearFrozen()
      scrollingRef.current?.pause()
      const start=Math.max(0,Math.min(index-20,rows.length-40))
      setHistoricalPage({scope:scopeRef.current,start,end:Math.min(rows.length,start+40)})
      let tries=0
      const locate=()=>{
        const el=document.querySelector('[data-message-id="'+CSS.escape(String(detail.messageId))+'"]') as HTMLElement|null
        if(el){el.scrollIntoView({block:'center',behavior:'smooth'})
          el.style.outline='2px solid var(--hatch-widget-accent,#c46a5a)';el.style.outlineOffset='2px'
          window.setTimeout(()=>{el.style.outline='';el.style.outlineOffset=''},2400);return}
        if(++tries<12)window.setTimeout(locate,150)
      }
      window.setTimeout(locate,120)
    }
    window.addEventListener('qijian:jump-message',onJump)
    // 群聊来源跳回：记忆记录来源是群聊时打开群聊并定位那句原话。
    const onOpenCircle=(event:Event)=>{
      const detail=(event as CustomEvent).detail||{}
      socialReturn.current=detail.returnView==='phone'?'phone':'settings'
      goRef.current('circle-chat')
      if(detail.messageId)setCircleJump({id:String(detail.messageId),nonce:Date.now()})
    }
    window.addEventListener('qijian:open-circle',onOpenCircle)
    return ()=>{window.removeEventListener('qijian:jump-message',onJump);window.removeEventListener('qijian:open-circle',onOpenCircle)}
  },[])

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
  scrollingRef.current=scrolling
  const jumpToLatest=()=>{clearFrozen();if(fixedPage){setHistoricalPage(null);setHistoryWindow({scope,limit:40})}scrolling.jump()}

  function openSection(name: string) {
    if (view === 'settings' && !section) settingsScrollRef.current = mainRef.current?.scrollTop || 0
    setSubsection(aggregateSettingTabs[name]?.[0]||'')
    setCloudReconnect(0)
    if(name==='生活日常')setQuickWorkflow(false)
    setSection(name)
  }
  // 设置格内互跳（如诊断格「去备份格清理」）：只认 15 格名单。
  useEffect(()=>{
    const onJump=(event:Event)=>{
      const name=(event as CustomEvent).detail
      if(typeof name==='string'&&(settingsGridItems as readonly string[]).includes(name))openSection(name)
    }
    window.addEventListener('qijian:open-settings-section',onJump)
    return ()=>window.removeEventListener('qijian:open-settings-section',onJump)
  })

  const profileReturn = useRef<View>('home')
  const goRef = useRef<(route: View) => void>(() => {})
  function go(route: View) {
    const next:View=route
    setShadeOpen(false)
    if(next==='settings'&&view!=='settings')settingsReturn.current='home'
    if(next==='phone'&&view!=='phone-call'&&view!=='album'&&view!=='memory-space')phoneReturn.current=view==='chat'?'chat':'home'
    setPhoneApp(null);setPhoneNotice('')
    if (next === 'profile' && view !== 'profile') profileReturn.current = view
    setChatPanel(null)
    setView(next)
    setSection(null)
  }
  goRef.current = go
  function openShadeDestination(next:ShadeDestination){
    if(next===view&&next!=='settings'){setShadeOpen(false);return}
    if(next==='circle-chat'&&view!=='circle-chat')socialReturn.current=view
    go(next==='workflow'?'settings':next)
    if(next==='workflow'){
      quickWorkflowReturn.current=view
      openSection('生活日常')
      setSubsection('工作流')
      setQuickWorkflow(true)
      setSettingsAssistant(person)
    }
    if((next==='settings'||next==='workflow')&&view!=='settings'){
      settingsReturn.current=view
      setSettingsAssistant(person)
    }
  }
  function openChatShade(){
    if(openChatPanel(null))setShadeOpen(true)
  }
  function openHearingSetup() {
    go('settings')
    openSection('模型管理')
    setSettingsAssistant(person)
    setSubsection('听觉')
  }
  const rootIndex=view==='phone'&&phoneApp?-1:rootPages.findIndex(([route])=>route===view)
  const showMainNav=rootIndex>=0
  // 小手机页底部不放分页小圆点：空间靠右侧索引签切换，回主页靠返回/左右滑。
  const showBottomNav=showMainNav&&view!=='phone'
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
  function openPhoneApp(app:PhoneBuiltin,owner?:string){
    // 私人房间底部五入口按房间主人打开（串门时进的是他的聊天/记忆）。
    const target=owner||person
    if(app==='messages'){
      const live=(data.conversations[target]||[]).filter(c=>!c.archived)
      const current=live.find(c=>c.id===data.activeIds[target])||live[0]
      if(current)openAssistantChat(target,current.id)
      else createAssistantChat(target)
      return
    }
    if(target!==person)setPerson(target)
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
    if(messageEdit){setMessageEdit(null);return true}
    if(messageAction){setMessageAction(null);return true}
    if(selection){setSelection(null);return true}
    if(pendingEdit){setPendingEdit(null);return true}
    if(chatPanel){setChatPanel(null);return true}
    if(section){
      if(section==='生活日常'&&quickWorkflow&&quickWorkflowReturn.current!=='settings'){go(quickWorkflowReturn.current);return true}
      setSection(null);return true
    }
    if(view==='profile'){go(profileReturn.current);return true}
    if(view==='phone'){
      if(phoneApp){setPhoneApp(null);setPhoneNotice('');return true}
      go(phoneReturn.current);return true
    }
    if(view==='phone-call'){go('phone');return true}
    if(view==='album'){go('phone');return true}
    if(view==='memory-space'){go(memorySpaceReturn.current);return true}
    if(view==='circle-chat'){go(socialReturn.current);return true}
    if(view==='settings'){go(settingsReturn.current);return true}
    if(view!=='home'){go('home');return true}
    return false
  } })
  useEffect(()=>pushBackHandler(()=>backState.current()),[])
  const title = view === 'home' ? '栖间' : view === 'chat' ? displayName(person) : view === 'phone' ? (livePhoneTitle||phoneApp?.title||'小手机') : view==='phone-call' ? '电话' : view==='memory-space' ? (memoryTab==='dream'?'夜梦回响':'记忆回廊') : view==='album' ? '相册' :
    view === 'settings' ? (section || '设置') :
    displayName(person) + '的资料'
  const aggregateTabs=section?aggregateSettingTabs[section]:undefined
  const currentSettingsTab=aggregateTabs
    ? (aggregateTabs.includes(subsection)?subsection:aggregateTabs[0])
    : (section||'')
  const settingsDetail=view==='settings'&&!!section
  const settingsAggregate=settingsDetail&&!!aggregateTabs
  // 生活日常：助手切签收进顶栏右侧，只分人（晏未晞/言朔），没有「全部」。
  const settingsHeaderSwitch=settingsDetail&&(section==='生活日常'||assistantSettingTabs.has(currentSettingsTab))
  const workflowAssistant=settingsPerson

  const nextSettingsAssistant=people.length>1?people[(people.indexOf(settingsPerson)+1)%people.length]:undefined
  const settingsSwitchLabel=displayName(settingsPerson)
  const settingsSwitchNextLabel=nextSettingsAssistant?displayName(nextSettingsAssistant):undefined
  const nextChatAssistant=people.length>1?people[(people.indexOf(person)+1)%people.length]:undefined
  const activeChatStyle=props.appearanceStyle
  const defaultAssistantSurface=!props.chatBackgroundUrl&&
    (!props.chatBackground||props.chatBackground==='theme')
  const chatStationery=ENABLE_THEME_SKINS&&view==='chat'&&defaultAssistantSurface
  const paperScreen=ENABLE_THEME_SKINS&&view==='phone'&&!phoneApp&&defaultAssistantSurface?'phone':undefined
  const flower=ENABLE_THEME_SKINS?defaultFlower(view,section,defaultAssistantSurface,!!phoneApp,memoryTab,currentSettingsTab,props.vendorPageTitle):undefined
  const phoneThemeStyle = useMemo(() => ({
    '--assistant-wallpaper': props.chatBackgroundUrl ? `url(${assetUrl(props.chatBackgroundUrl)})` : undefined,
  } as CSSProperties),[props.chatBackgroundUrl])
  const reliefPosition=ENABLE_THEME_SKINS&&settingsDetail?settingsReliefPlacement(section,currentSettingsTab,section==='模型管理'?props.vendorPageTitle:undefined):undefined
  const paperSlot=view==='settings'?(reliefPosition?'settings-'+reliefPosition:'settings'):
    view==='memory-space'?(memoryTab==='dream'?'dream':'memory'):view==='phone'&&phoneApp?'phone-app':view
  // 冻结主题的纸面槽仍按旧分组名登记（皮肤回来时映射，不删主题数据）。
  const legacyArtSection:Record<string,string>={'全局主题':'外观与主题','聊天展示':'外观与主题','表情包':'外观与主题','Token量':'外观与主题','模型管理':'供应商与订阅','世界书':'世界书与 MCP','MCP':'世界书与 MCP','SKILL':'世界书与 MCP','记忆':'记忆管理','生活日常':'工作流','权限':'工具箱','备份':'工具箱','诊断':'工具箱','工具看板':'工具箱','说明':'工具箱'}
  const settingsArt=section?SETTINGS_THEME_PAPER_SLOTS[legacyArtSection[section]||section]:undefined
  const tabArt=SETTINGS_THEME_TAB_PAPER_SLOTS[props.vendorPageTitle&&section==='模型管理'?props.vendorPageTitle:currentSettingsTab==='表情包'?'表情包管理':currentSettingsTab==='工具看板'?'工具':currentSettingsTab]
  const settingsPaper=ENABLE_THEME_SKINS&&settingsArt?(tabArt?`var(--paper-${tabArt},var(--paper-${settingsArt}))`:`var(--paper-${settingsArt})`):undefined
  const pageStyle=settingsDetail&&settingsPaper?{...props.appearanceStyle,'--settings-feature-paper':settingsPaper} as CSSProperties:props.appearanceStyle
  const headerArtSlot=settingsDetail?(tabArt||settingsArt||paperSlot):paperSlot
  const homeLayout=props.homeLayout??(props.appearanceStyle as Record<string,string>|undefined)?.['--home-layout']
  const sceneTheme=homeLayout==='night-white'||homeLayout==='pig-claw'?homeLayout:undefined
  const scrapbook=homeLayout==='scrapbook'
  const radio=homeLayout==='radio'
  const gingerbread=homeLayout==='gingerbread'
  // The shortcut belongs to the shell on every page. The active theme only
  // paints it; call, capture and selection still own their exclusive controls.
  const showShade=!phoneCalls.active&&!(view==='chat'&&(voiceScope===scope||selection?.scope===scope||quickPanelOpen||emojiOpen||modelOpen))
  const tintDefaultFlower=!homeLayout&&!(props.appearanceStyle as Record<string,string>|undefined)?.['--home-quick-art']
  // 小手机页右侧索引签在 top:20% 起、3 签共 196px 高；把手保存位置若与签区
  // 重叠，本页临时把把手移到签下方（不写回保存位置，离开小手机页恢复原位，
  // 他在其他页拖过的位置不受影响）。左侧或已避开签区的位置原样保留。
  const phoneTabsVisible=view==='phone'&&!phoneApp
  const shadeAvoidsTabs=phoneTabsVisible&&typeof window!=='undefined'&&(()=>{
    const w=window.innerWidth,h=window.innerHeight
    if(!w||!h)return false
    const centerX=shadePosition.x/100*w
    const centerY=shadePosition.y===null?0.82*h-24:shadePosition.y/100*h
    const tabsTop=0.2*h,tabsBottom=tabsTop+196
    return centerX+18>w-24&&centerY+24>tabsTop&&centerY-24<tabsBottom
  })()
  // 211 小猪把手：全站默认右侧 bottom:18%（HomeShade.css 默认变量），
  // L2/L3 与聊天浮层永不遮右上/中部。用户拖过的位置保留记忆；若保存位置
  // 落在 L2/L3 右侧上/中部（y<62），本页临时下移（不写回，离开恢复，
  // 与 208 侧签避让同一原则）。
  const shadeDeepPage=settingsDetail||view==='profile'||view==='memory-space'||view==='album'||(view==='phone'&&!!phoneApp)
  const shadeAvoidsTopRight=shadeDeepPage&&shadePosition.x>=50&&shadePosition.y!==null&&shadePosition.y<62
  const railStyle={'--qj-rail-x':shadePosition.x+'%',...(tintDefaultFlower?{'--qj-quick-flower-filter':'grayscale(1) sepia(1) saturate(3.1) hue-rotate(292deg) brightness(.72) contrast(1.25)'}:{}),...(shadeAvoidsTabs?{'--qj-rail-y':'calc(20% + 232px)'}:shadeAvoidsTopRight?{'--qj-rail-y':'calc(82% - 24px)'}:shadePosition.y===null?{}:{'--qj-rail-y':shadePosition.y+'%'})} as CSSProperties
  const shadeChats=useMemo(()=>shadeOpen?people.flatMap(assistantId=>(data.conversations[assistantId]||[]).filter(chat=>!chat.archived)
    .map(chat=>({assistantId,id:chat.id,title:chat.title?.trim()||'未命名对话',at:conversationActivity(chat)})))
    .sort((a,b)=>(Date.parse(b.at)||0)-(Date.parse(a.at)||0)):[],[shadeOpen,people,data.conversations])
  const renderShade=()=><>
    <HomeShadeTrigger sceneTheme={sceneTheme} edge={shadeEdge} onPositionChange={moveShade} open={shadeOpen} onOpen={openChatShade}/>
    {shadeOpen&&<HomeShade sceneTheme={sceneTheme} edge={shadeEdge} onClose={()=>setShadeOpen(false)} showWorkflow={Boolean(props.renderWorkflow)} chats={shadeChats}
      onNavigate={openShadeDestination} onOpenChat={chat=>openAssistantChat(chat.assistantId,chat.id)}/>}
  </>
  const circleKey=JSON.stringify(data.assistants.slice(0,2).map(a=>a.id).sort())
  const assistantIconScope=view==='chat'||view==='phone'||view==='phone-call'||view==='album'||view==='memory-space'||view==='profile'
  // Stable message-row actions: memoised history rows must never hold a
  // stale closure, so every callback delegates to the latest render's
  // state through this ref instead of capturing it directly.
  // 引用/收藏/跳回：锚点 conversationId+messageId 与糖果柜同一契约。
  function quoteMessage(message:MessageView,selectedText?:string){
    const quote=makeQuote({conversationId:activeConversation?.id||'',messageId:message.id||'',
      authorName:message.role==='user'?(props.userName||'我'):displayName(person),
      text:message.role==='assistant'?stripTagletCards(cleanupMessageText(message.content)):message.content,
      selectedText,assistantId:person,
      // L3 来源引用标 private：本回合可用，之后普通回合不带入上下文。
      private:isPrivateMemory(message)||isPrivateMemory(activeConversation)})
    setMessageAction(null)
    if(!quote)return
    setPendingQuote({scope,quote})
    setVoiceMode(false)
    requestAnimationFrame(()=>composeRef.current?.focus({preventScroll:true}))
  }
  function favoriteMessage(message:MessageView,selectedText?:string){
    setMessageAction(null)
    const plain=message.role==='assistant'?stripTagletCards(cleanupMessageText(message.content)):message.content
    const anchor=activeConversation?.id&&message.id
      ?{conversationId:activeConversation.id,messageId:message.id,assistantId:person}:undefined
    const authorName=message.role==='user'?(props.userName||'我'):displayName(person)
    try{
      // 整条收藏统一口径：正文+代码都存并明示；L3 标 private 进
      // 自己的罐、普通搜索不命中（与卡收藏同口径）。
      const plan=planFavoriteCards({plain,selectedText,authorName,anchor,
        private:isPrivateMemory(message)||isPrivateMemory(activeConversation)})
      if(!plan.cards.length)return
      for(const card of plan.cards)saveUserFavorite(localStorage,card)
      setAlbumNotice({scope,text:plan.notice})
    }catch(error){const text=error instanceof Error?error.message:'收藏失败';setAlbumNotice({scope,text,failed:true});recordUserNotice(text,'短暂提示 · 收藏')}
  }
  function jumpToAnchor(target:{assistantId?:string;conversationId:string;messageId:string;source?:string}){
    if(target.source==='group'){
      window.dispatchEvent(new CustomEvent('qijian:open-circle',{detail:{messageId:target.messageId,returnView:view}}))
      return
    }
    const owner=target.assistantId||person
    const exists=(data.conversations[owner]||[]).some(c=>c.id===target.conversationId&&c.messages.some(m=>m.id===target.messageId))
    if(!exists&&!hasFrozenChatMessage(owner,target.conversationId,target.messageId)){setAlbumNotice({scope,text:'原消息已删除，引用快照还留着',failed:true});return}
    if(owner!==person||target.conversationId!==activeConversation?.id)openAssistantChat(owner,target.conversationId)
    window.setTimeout(()=>window.dispatchEvent(new CustomEvent('qijian:jump-message',
      {detail:{person:owner,conversationId:target.conversationId,messageId:target.messageId}})),350)
  }
  function openSearchHit(hit:ChatSearchHit){
    setChatPanel(current=>current==='search'?null:current)
    if(hit.kind==='group'){jumpToAnchor({conversationId:hit.conversationId,messageId:hit.messageId,source:'group'});return}
    if(hit.conversationId&&hit.messageId){
      jumpToAnchor({assistantId:hit.assistantId||undefined,conversationId:hit.conversationId,messageId:hit.messageId,source:hit.source})
      return
    }
    // 无锚点的收藏：去糖罐看它（小手机公共区糖罐入口同一页）。
    go('phone');setPhoneApp({owner:person,id:'sugar-jar',title:'糖罐',builtin:'sugar-jar'})
  }
  useEffect(()=>{
    let cancelled=false
    setSearchResult(null);setSearchError('')
    if(!searchOpen||!searchQuery.trim())return
    const timer=window.setTimeout(()=>{
      const group=readCircleRows(data.assistants)
      void searchUserHistoryInWorker({
        conversationsByAssistant:data.conversations,assistants:data.assistants,
        groupMessages:group.rows,groupConversationId:group.conversationId,
        favorites:(()=>{try{return readUserFavorites(localStorage)}catch{return []}})(),query:searchQuery,
      }).then(result=>{if(!cancelled)setSearchResult(result)},()=>{if(!cancelled)setSearchError('历史检索未完成，请重新搜索')})
    },180)
    return()=>{cancelled=true;window.clearTimeout(timer)}
  },[searchOpen,searchQuery,data.conversations,data.assistants,searchGroupTick])
  const messageLatest=useRef<any>(null)
  messageLatest.current={props,scope,person,copyMessage,openChatPhoto,confirmDeleteMessages,toggleSelected,openHearingSetup,quoteMessage,favoriteMessage,jumpToAnchor}
  const messageActions=useMemo<ChatMessageActions>(()=>({
    openMessageAction:(id,photo,selectedText)=>setMessageAction({scope:messageLatest.current.scope,id,photo,selectedText}),
    closeMessageAction:()=>setMessageAction(null),
    toggleSelected:id=>messageLatest.current.toggleSelected(id),
    openChatPhoto:(attachment,trigger,message,index)=>messageLatest.current.openChatPhoto(attachment,trigger,message,index),
    copyMessage:content=>{void messageLatest.current.copyMessage(content)},
    quoteMessage:(message,selectedText)=>messageLatest.current.quoteMessage(message,selectedText),
    favoriteMessage:(message,selectedText)=>messageLatest.current.favoriteMessage(message,selectedText),
    jumpToQuote:quote=>messageLatest.current.jumpToAnchor(quote),
    continueMessage:id=>{void messageLatest.current.props.onContinueMessage?.(id)},
    confirmDeleteMessage:id=>{void messageLatest.current.confirmDeleteMessages([id])},
    editMessage:message=>{
      setChatPanel(null)
      setMessageEdit({scope:messageLatest.current.scope,id:message.id!,text:message.content,canResend:message.role==='user'});setMessageAction(null)
    },
    selectMessage:id=>{setSelection({scope:messageLatest.current.scope,ids:[id]});setMessageAction(null)},
    regenerateMessage:id=>{
      setChatPanel(null)
      setMessageAction(null);void messageLatest.current.props.onRegenerateMessage?.(id)
    },
    switchVersion:(id,index)=>{messageLatest.current.props.onSwitchMessageVersion?.(id,index)},
    openHearingSetup:()=>messageLatest.current.openHearingSetup(),
    translateReasoning:text=>messageLatest.current.props.onTranslateReasoning(text),
    phoneWidgetEvent:(event,signal)=>messageLatest.current.props.onPhoneWidgetEvent(event,signal),
    chooseTaglet:(messageId,blockKey,resolution,sendText)=>messageLatest.current.props.onTagletChoose?.(messageId,blockKey,resolution,sendText),
  }),[])
  const homeWindows=useMemo(()=>view!=='home'?[]:people.map(owner=>{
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
  }),[view,people,data.conversations,data.activeIds,data.assistants,conversationPins,readLetters])
  // 小手机所有助手切换收进顶栏右侧与标题同行，页内不摆两个名字：
  // 内置应用（糖果柜/书房/糖罐）只改 phoneApp.owner 重挂载，不动
  // person 免得清 phoneApp 的 effect 关页面；主页公共页切换 person
  // （公共页五项按当前助手打开），私人房间切换房间并同步 person；
  // 共享组件切换当前玩家。相册/记忆/通话页已有同款顶栏切换。
  const phoneBuiltinSwitch=phoneApp?.builtin==='candy'||phoneApp?.builtin==='study'||phoneApp?.builtin==='sugar-jar'
  const phoneAssistantSwitchVisible=view==='phone'&&people.length>1&&
    (phoneBuiltinSwitch||!phoneApp||phoneSwitchInfo?.mode==='actor')
  const phoneAssistantOwner=phoneBuiltinSwitch?(phoneApp?.owner||person):(phoneSwitchInfo?.owner||person)
  const nextPhoneAssistant=people.length>1
    ?people[(people.indexOf(phoneAssistantOwner)+1)%people.length]:undefined
  const topLatest=useRef<any>(null)
  topLatest.current={props,go,openShadeDestination,setPerson,setSettingsAssistant,setSubsection,setSharedWidget,setPhoneNotice,nextChatAssistant,nextSettingsAssistant,phoneApp,setPhoneApp,nextPhoneAssistant,phoneSwitchInfo,phoneBuiltinSwitch,people,settingsPerson,section,currentSettingsTab}
  const topBarActions=useMemo<AppTopBarActions>(()=>({
    onBack:()=>handleBack(),
    onProfile:()=>topLatest.current.go('profile'),
    onOpenPhone:()=>topLatest.current.go('phone'),
    onSwitchAssistant:()=>{const next=topLatest.current.nextChatAssistant;if(next)topLatest.current.setPerson(next)},
    onSwitchSettingsAssistant:()=>{const c=topLatest.current
      const next=c.nextSettingsAssistant;if(next)c.setSettingsAssistant(next)},
    onSwitchPhoneAssistant:()=>{const c=topLatest.current,next=c.nextPhoneAssistant
      if(!next)return
      if(c.phoneBuiltinSwitch&&c.phoneApp){c.setPhoneApp({...c.phoneApp,owner:next});return}
      if(c.phoneSwitchInfo?.mode==='actor'){window.dispatchEvent(new CustomEvent('qijian:phone-switch-actor',{detail:next}));return}
      if(c.phoneSwitchInfo?.inRoom)window.dispatchEvent(new CustomEvent('qijian:phone-switch-space',{detail:next}))
      c.setPerson(next)},
    onSharePhoneWidget:()=>{
      const current=topLatest.current,app=current.phoneApp
      if(!app)return
      if(current.props.onSharePhoneWidget?.(app.owner,app.id)){current.setSharedWidget({person:app.owner,id:app.id});current.go('chat')}
      else {current.setPhoneNotice('暂时无法发到对话，请重试。');recordUserNotice('暂时无法发到对话，请重试。','短暂提示 · 小手机')}
    },
  }),[])
  return <div className={'qj-preview qj-quick-surface'+(view==='chat'?' qj-preview-chat':view==='home'?' qj-preview-home':view==='circle-chat'?' qj-preview-circle-chat':'')} data-home-scene-theme={sceneTheme} data-chat-stationery={chatStationery||undefined} data-scrapbook={scrapbook||undefined} data-radio={(assistantIconScope?(props.radioAssistant??radio):radio)||undefined} data-gingerbread={gingerbread||undefined} data-quick-edge={showShade&&view==='chat'&&shadeDocked?shadeEdge:undefined} data-paper-screen={paperScreen} data-phone-widget-page={(view==='phone'&&!!phoneApp)||undefined} data-default-flower={sceneTheme?undefined:flower} data-relief-position={reliefPosition} data-settings-surface={view==='settings'?(settingsDetail?'detail':'index'):undefined} data-theme-paper={paperSlot} data-stitch-layout={view==='circle-chat'?(props.stitchLayout??(props.appearanceStyle as Record<string,string>|undefined)?.['--bubble-stitch-layout']):undefined} data-main-nav={showBottomNav||undefined} style={{...pageStyle,...railStyle,...messageAvatarStyle(display)}}>
    {/* 212 皮肤装饰槽：真实 DOM 挂载，素胚默认隐藏（CSS 路），皮肤层只填槽不改结构 */}
    <div className="qj-deco-header" aria-hidden="true"/>
    <div className="qj-deco-bottom" aria-hidden="true"/>
    <div className="qj-deco-edge-left" aria-hidden="true"/>
    <div className="qj-deco-edge-right" aria-hidden="true"/>
    {view!=='circle-chat'&&<header className={'qj-topbar'+(view==='chat'?' qj-chat-topbar assistant-theme-scope':view==='home'?' qj-home-topbar':settingsAggregate?' qj-settings-aggregate':'')} style={view==='chat'?activeChatStyle:undefined}>
      <AppTopBar view={view} settingsDetail={settingsDetail} sceneTheme={sceneTheme} radio={radio}
        scrapbook={scrapbook} gingerbread={gingerbread} title={title} person={person} personName={displayName(person)}
        chatAvatarSrc={avatarSource(person)?assetUrl(avatarSource(person)!):undefined} chatAvatarFallback={chatAvatarFallback}
        showAssistantEmotion={props.showAssistantEmotion}
        nextChatAssistant={nextChatAssistant} nextChatAssistantName={nextChatAssistant?displayName(nextChatAssistant):undefined}
        settingsHeaderSwitch={settingsHeaderSwitch} nextSettingsAssistant={settingsSwitchNextLabel?nextSettingsAssistant||settingsPerson:undefined}
        nextSettingsAssistantName={settingsSwitchNextLabel}
        settingsPersonName={settingsSwitchLabel}
        phoneShareVisible={Boolean(view==='phone'&&phoneApp&&!phoneApp.builtin&&props.onSharePhoneWidget)}
        phoneAssistantSwitchVisible={phoneAssistantSwitchVisible}
        phoneAssistantName={displayName(phoneAssistantOwner)}
        nextPhoneAssistantName={nextPhoneAssistant?displayName(nextPhoneAssistant):undefined}
        vendorActionsVisible={view==='settings'&&section==='模型管理'&&currentSettingsTab==='供应商'}
        headerArtSlot={headerArtSlot}
        headerAppearance={assistantIconScope?(view==='chat'?activeChatStyle:phoneThemeStyle):undefined}
        actions={topBarActions}/>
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
        assistants={data.assistants} avatarFrameTheme={props.avatarFrameTheme} avatarFrameRound={display.avatarShape!=='square'} userAvatar={props.userAvatar} userName={props.userName} reply={props.onCircleReply} showToolCalls={display.showToolCalls} showReasoning={display.showReasoning} showReasoningDuration={display.showReasoningDuration} autoTranslateReasoning={display.autoTranslateReasoning} onTranslateReasoning={props.onTranslateReasoning} streamOutput={display.streamOutput}
        libraryStickerSources={libraryStickerSources} worldbookStickerSources={props.worldbookStickerSources}
        chatOpen jumpRequest={circleJump} onJumpConsumed={()=>setCircleJump(null)} onBack={handleBack} onOpenSearch={()=>openChatPanel('search')} onCloseSearch={()=>setChatPanel(current=>current==='search'?null:current)}
        transcribe={props.onTranscribeVoice?(file,signal)=>props.onTranscribeVoice!(person,file,signal):undefined}/>}
      {view==='home'&&<WindowHome
        sceneTheme={sceneTheme} scrapbook={scrapbook} radio={radio} gingerbread={gingerbread} windowArt={props.homeWindowArt} clawArt={props.clawArt} main={mainOwner} onPin={pinWindow}
        windows={homeWindows}
        onChat={(owner,id)=>{
          if(!id&&props.onCreateConversation){createAssistantChat(owner);return}
          openAssistantChat(owner,id)
        }}
        onCreate={props.onCreateConversation?createAssistantChat:undefined}
        onPinSession={toggleConversationPin}
        onProfile={owner=>{setPerson(owner);go('profile')}}
        onRename={props.onRenameConversation} onArchive={props.onArchiveConversation} onDelete={props.onDeleteConversation}
      />}
      {view === 'chat' && <div className="qj-chat assistant-theme-scope" ref={chatRef} data-conversation-id={activeConversation?.id} data-background={props.chatBackground} data-stitch-layout={props.stitchLayout??(activeChatStyle as Record<string,string>|undefined)?.['--bubble-stitch-layout']} data-bubble={props.bubbleStyle} style={{ fontSize: display.fontSize, backgroundImage:props.chatBackgroundUrl?`url(${assetUrl(props.chatBackgroundUrl)})`:undefined, ...(props.bubbleImageUrl?{"--qj-bubble-image":`url(${assetUrl(props.bubbleImageUrl)})`}:{}) } as CSSProperties}>
        {frozenError&&<p role="alert">{frozenError}</p>}
        {currentFrozen?<FrozenChatPage page={currentFrozen} assistantName={displayName(person)}
          older={()=>void openFrozen(person,activeConversation!.id,Math.max(0,currentFrozen.start-40))}
          newer={()=>void openFrozen(person,activeConversation!.id,currentFrozen.start+40)}
          latest={jumpToLatest}/>:<>
        {frozenCount>0&&historyStart===0&&<button type="button" className="qj-history-more" onClick={()=>void openFrozen(person,activeConversation!.id,Math.max(0,frozenCount-40))}>加载更早消息（冻结 {frozenCount} 条）</button>}
        <ChatMessageList messages={actualMessages} historyStart={historyStart} historyEnd={historyEnd} onLoadOlder={loadOlderMessages} onLoadNewer={loadNewerMessages}
          scope={scope} person={person} personName={displayName(person)} assistantAvatarSrc={avatarSource(person)}
          userAvatar={props.userAvatar} userName={props.userName} avatarFrameTheme={props.avatarFrameTheme}
          display={display} stickerSources={stickerSources} toolCalls={toolCalls}
          conversationId={activeConversation?.id||''} sending={props.sending} generationLabel={generationLabel}
          generatingMessageId={props.generatingMessageId} selecting={selecting} selectedIds={selected}
          messageAction={messageAction} shownMessageInfoId={shownMessageInfo?.scope===scope?shownMessageInfo.id:null}
          regeneratableMessageId={regeneratableMessageId} privateConversation={isPrivateMemory(activeConversation)}
          sharedWidget={sharedWidget}
          hasEditHandler={Boolean(props.onEditMessage)} hasEditAndResend={Boolean(props.onEditAndResend)}
          hasDelete={Boolean(props.onDeleteMessages)} hasContinue={Boolean(props.onContinueMessage)}
          hasRegenerate={Boolean(props.onRegenerateMessage)} hasTranslate={Boolean(props.onTranslateReasoning)}
          hasPhoneWidgetEvent={Boolean(props.onPhoneWidgetEvent)} hasTagletChoose={Boolean(props.onTagletChoose)} attachmentTick={attachmentTick} actions={messageActions}/></>}
        <FishRoundStatus conversationId={activeConversation?.id||''}/>
      </div>}
      {view === 'phone' && <div className={'assistant-theme-scope phone-theme-scope'+(phoneApp?'':' phone-desktop-theme-scope')} data-background={props.chatBackground} data-bubble={props.bubbleStyle} style={phoneThemeStyle}>
        {phoneNotice&&<p role="alert" className="qj-phone-notice">{phoneNotice}</p>}
        <PaperFooterPrint slot={paperSlot}/>
        <PhoneDesktop userName={props.userName} sugarOwner={person} onSwitchInfo={setPhoneSwitchInfo} detailIcons={Boolean(sceneTheme)} assistants={data.assistants} selected={phoneApp} open={openPhoneApp} onSelect={setPhoneApp} onEvent={props.onPhoneWidgetEvent}
          onGameReply={props.onGameReply} fishConversations={data.conversations} fishActiveIds={data.activeIds}
          fishMessageExists={target=>target.conversationId.startsWith('circle:')?!!readCircleConversation(data.assistants)?.messages.some((m:any)=>m.id===target.messageId)||hasFrozenGroupMessage(target.conversationId,target.messageId||''):!!(data.conversations[target.owner]||[]).find(c=>c.id===target.conversationId)?.messages.some(m=>m.id===target.messageId)||hasFrozenChatMessage(target.owner,target.conversationId,target.messageId||'')}
          onOpenFishChat={target=>{
            if(target.conversationId.startsWith('circle:')){
              socialReturn.current='phone';go('circle-chat')
              if(target.messageId)window.dispatchEvent(new CustomEvent('qijian:open-circle',{detail:{messageId:target.messageId,returnView:'phone'}}))
              return
            }
            openAssistantChat(target.owner,target.conversationId)
            if(target.messageId)window.setTimeout(()=>window.dispatchEvent(new CustomEvent('qijian:jump-message',{detail:{person:target.owner,conversationId:target.conversationId,messageId:target.messageId}})),350)
          }}
          candyMessageExists={target=>{
            // 删会话/删消息不清糖：快照保留，这里只判定原消息还在不在，
            // 不在了糖果柜界面明示已删，不假装能跳回。
            if(target.source==='group'){
              const circle=readCircleConversation(data.assistants)
              return !!circle?.messages.some((m:any)=>m.id===target.messageId)||hasFrozenGroupMessage(target.conversationId,target.messageId)
            }
            const conv=(data.conversations[target.owner]||[]).find(row=>row.id===target.conversationId)
            return !!conv?.messages.some((m:any)=>m.id===target.messageId)||hasFrozenChatMessage(target.owner,target.conversationId,target.messageId)
          }}
          onOpenCandyChat={target=>{
            if(target.source==='group'){
              window.dispatchEvent(new CustomEvent('qijian:open-circle',{detail:{messageId:target.messageId}}))
              return
            }
            openAssistantChat(target.owner,target.conversationId)
            window.setTimeout(()=>window.dispatchEvent(new CustomEvent('qijian:jump-message',
              {detail:{person:target.owner,conversationId:target.conversationId,messageId:target.messageId}})),350)
          }}/>
      </div>}
      {view === 'album' && <div className="assistant-theme-scope phone-theme-scope" data-background={props.chatBackground} style={phoneThemeStyle}><PaperFooterPrint slot={paperSlot}/><PhotoAlbum key={person} person={person}/></div>}
      {view==='phone-call'&&<div className="assistant-theme-scope phone-theme-scope phone-call-theme-scope" data-background={props.chatBackground} data-bubble={props.bubbleStyle} style={phoneThemeStyle}>
        <PaperFooterPrint slot={paperSlot}/>
        <PhoneCallPage assistantId={person} name={displayName(person)} avatar={avatar(person)} canCall={!!props.onVoiceTurn&&(props.canVoiceCall?.(person)??true)}
          busy={!!phoneCalls.active} version={phoneCalls.version} activeId={phoneCalls.active?.id} onDial={()=>{phoneCalls.dial(person)}}/>
      </div>}
      {view === 'memory-space' && <div className="assistant-theme-scope phone-theme-scope memory-scene-theme-scope" data-background={props.chatBackground} data-bubble={props.bubbleStyle} style={phoneThemeStyle}>
        <PaperFooterPrint slot={paperSlot}/>
        <Suspense fallback={<p role="status">正在加载记忆空间…</p>}>
          {props.renderMemorySpace?.(person,memoryTab)}
        </Suspense>
      </div>}
      {view === 'settings' && <div className="qj-page qj-settings-page" data-provider-settings={section==='模型管理'||undefined} data-settings-aggregate={settingsAggregate||undefined} data-settings-home={!section||undefined}>
        <Suspense fallback={<p role="status">正在加载设置…</p>}>{section ? (()=>{ 
          const renderPage=(name:string)=>{
            if(name==='权限') return <div key={settingsPerson}>{props.renderSystem?.(settingsPerson)}</div>
            if(name==='供应商') return props.renderSettings?.('中转',person)
            if(name==='世界书') return props.renderResource?.('world',settingsPerson)
            if(name==='MCP') return props.renderResource?.('mcp')
            if(name==='备份') return <>
              {props.renderBackup?.()}
              <SettingsDisclosure key={cloudReconnect} name="cloud" label="云同步" sub="可选，把数据同步到自己的服务器" initiallyOpen={cloudReconnect>0}>
                {()=>props.renderSettings?.('可选云同步',person)}
              </SettingsDisclosure>
            </>
            // 226：Token 页只剩累计账（助手切换在顶栏），周期汇总已退役。
            if(name==='Token量') return <div key={settingsPerson}>{props.renderSettings?.('Token 金额',settingsPerson)}</div>
            if(name==='聊天展示') return <ChatDisplaySettings compact
              injection={(slots)=><div key={settingsPerson}>{props.renderSettings?.('信息注入',settingsPerson,slots)}</div>}/>
            if(name==='表情包') return <StickerManager/>
            if(name==='工作流') return props.renderWorkflow?.(workflowAssistant,workflowAssistant)
            if(name==='自主生活') return <div key={workflowAssistant}>{props.renderSettings?.('自主生活',workflowAssistant)}</div>
            if(assistantSettingTabs.has(name)) return <div key={name+settingsPerson}>{props.renderSettings?.(name,settingsPerson)}</div>
            return props.renderSettings?.(name,person)
          }
          return aggregateTabs
            ? <SettingsContent key={section} section={section} selected={subsection} onSelect={setSubsection} render={renderPage}/>
            : <div key={section} className="qj-settings-content">{renderPage(section)}</div>
        })() : <>
          <nav className="qj-settings-grid" aria-label="设置目录">{settingsGridItems.map(name=>{
            const Icon=settingsIcons[name]
            return <button type="button" key={name} className="qj-settings-cell" data-settings-entry={name} onClick={()=>openSection(name)}>
              <Icon size={18}/><span>{name}</span><i aria-hidden="true"><IconChevronRight size={14}/></i>
            </button>
          })}</nav>
        </>}</Suspense>
      </div>}
      {view === 'profile' && <div className="qj-page">
        {props.renderProfile?.(person)}
      </div>}
    </main>
    {view==='chat'&&chatPhoto?.scope===scope&&<ChatPhotoViewer photo={chatPhoto} style={activeChatStyle} onClose={()=>setChatPhoto(null)}
      actions={[
        {label:'存入私人相册',onClick:()=>{const target=chatPhoto;setChatPhoto(null);void saveChatPhoto(target.attachment,target.message,target.index)}},
        {label:'保存到手机相册',onClick:()=>{const target=chatPhoto;setChatPhoto(null);void saveChatPhotoToGallery(target.attachment)}},
      ]}/>}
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
    {view === 'chat' && modelOpen && <Suspense fallback={<div className="qj-tool-tray assistant-theme-scope" style={activeChatStyle} role="status">正在加载模型…</div>}><div className="qj-picker-scope assistant-theme-scope" style={activeChatStyle}>{props.renderModelPicker?.(()=>setChatPanel(current=>current==='model'?null:current))}</div></Suspense>}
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
    {(view==='chat'||view==='circle-chat')&&searchOpen&&<div className="qj-chat-search assistant-theme-scope" style={activeChatStyle} role="dialog" aria-label="搜历史">
      <header><strong>搜历史</strong><button type="button" className="qj-icon" aria-label="关闭搜索" onClick={()=>setChatPanel(current=>current==='search'?null:current)}><IconClose size={16}/></button></header>
      <input autoFocus value={searchQuery} onChange={e=>setSearchQuery(e.target.value)}
        placeholder="搜聊天、收藏、便签、信和物品…" aria-label="搜索关键词"/>
      {searchQuery.trim()&&!searchResult&&<small role="status">{searchError||'正在检索历史…'}</small>}
      {searchQuery.trim()&&searchResult&&<>
        <small role="status">{searchResult.total?('找到 '+searchResult.total+' 条'+(searchResult.truncated?'，先显示最近 '+searchResult.hits.length+' 条':'')):'没有找到'}</small>
        <ul>{searchResult.hits.map((hit,index)=><li key={hit.kind+hit.conversationId+hit.messageId+index}>
          <button type="button" onClick={()=>openSearchHit(hit)}>
            <span><b>{hit.authorName}</b><small>{hit.kind==='group'?'三人群聊':hit.kind==='favorite'?'收藏':hit.assistantName+' · '+hit.conversationTitle}{hit.at?' · '+localDayKey(new Date(hit.at)):''}</small></span>
            <i>{hit.snippet}</i>
          </button></li>)}</ul>
      </>}
      {searchQuery.trim()&&(()=>{const {state,broken}=normalizeHomeLifeState(readHeavyLocal(HOME_LIFE_KEY))
        if(broken)return null
        settleHomeLife(state)
        const found=searchHomeLife(state,'user',searchQuery)
        const rows=[
          ...found.notes.map(row=>({key:'note'+row.id,builtin:'fridge' as const,title:'冰箱贴',
            head:row.authorName,sub:row.archivedAt?'已揭下抽屉':'墙上便签',
            snippet:row.text||row.sticker||'（图片便签）'})),
          ...found.letters.map(row=>({key:'letter'+row.id,builtin:'post' as const,title:'栖间邮局',
            head:row.fromName+' → '+row.toName,sub:row.status==='draft'?'未寄出抽屉':'信件',
            snippet:row.title||row.body.slice(0,80)})),
          ...found.items.map(row=>({key:'item'+row.id,builtin:'cabinet' as const,title:'收藏柜',
            head:row.name,sub:row.creatorName+'做的',snippet:row.description||row.note})),
        ]
        if(!rows.length)return null
        return <><small role="status">冰箱贴/邮局/收藏柜里找到 {rows.length} 条</small>
          <ul>{rows.map(row=><li key={row.key}>
            <button type="button" onClick={()=>{setChatPanel(null)
              setPhoneApp({owner:'',id:row.builtin,title:row.title,builtin:row.builtin});go('phone')}}>
              <span><b>{row.head}</b><small>{row.title} · {row.sub}</small></span>
              <i>{row.snippet}</i>
            </button></li>)}</ul></>})()}
    </div>}
    {view==='chat'&&selection?.scope!==scope&&voiceScope===scope&&activeConversation?.id&&props.onSendVoice&&<ComposerVoiceRecorder key={scope} stopSignal={voiceStopSignal}
      onClose={()=>setChatPanel(current=>current==='voice'?null:current)} sending={props.sending}
      onSend={file=>props.onSendVoice!(person,activeConversation.id,file,'')}
      onTranscribe={props.onTranscribeVoice?(file,signal)=>props.onTranscribeVoice!(person,file,signal):undefined}
      onUse={text=>{writeDraft([readDraft(),text].filter(Boolean).join('\n'));setChatPanel(current=>current==='voice'?null:current);setVoiceMode(false);requestAnimationFrame(()=>composeRef.current?.focus({preventScroll:true}))}}/>}
    {view==='chat'&&(readingThisHistory||fixedPage)&&<div className="qj-latest-row assistant-theme-scope" style={activeChatStyle}><button data-icon-action="" type="button" className="qj-action" aria-label="回到最新" title="回到最新" onClick={jumpToLatest}><IconArrowBottom size={16}/></button></div>}
    {view==='chat'&&emojiOpen&&selection?.scope!==scope&&voiceScope!==scope&&<div ref={emojiTray} className="qj-tool-tray qj-emoji-tray assistant-theme-scope" style={activeChatStyle} role="dialog" aria-label="选择表情"><EmojiPicker onClose={()=>setChatPanel(current=>current==='emoji'?null:current)} onEmoji={emoji=>{const field=composeRef.current,current=readDraft(),start=field?.selectionStart??current.length,end=field?.selectionEnd??start;writeDraft(current.slice(0,start)+emoji+current.slice(end));requestAnimationFrame(()=>{field?.setSelectionRange(start+emoji.length,start+emoji.length)})}} onSticker={url=>void addSticker(url)}/></div>}
    {view==='chat'&&(bindingPanel||tokensOpen)&&<div ref={quickPanelRef} className="qj-chat-quick-panels">
    {bindingPanel&&<div className="qj-tool-tray qj-binding-tray assistant-theme-scope" style={activeChatStyle} role="dialog" aria-label="工具">
      <header className="qj-binding-head"><strong className="qj-binding-title">工具</strong><span className="qj-binding-actions"><button type="button" className="qj-icon qj-binding-gear" aria-label="打开世界书和 MCP 管理" title="管理世界书和 MCP" onClick={()=>{setChatPanel(current=>current==='binding'?null:current);go('settings');settingsReturn.current='chat';openSection('世界书');setSettingsAssistant(person)}}><IconGear size={18}/></button><button type="button" className="qj-icon" aria-label="关闭" onClick={()=>setChatPanel(current=>current==='binding'?null:current)}><IconClose size={18}/></button></span></header>
      {!display.toolsEnabled&&<p role="status">工具调用总开关已关闭；已勾选的 MCP 暂不会随对话发送。</p>}
      <div className="qj-binding-body">{props.renderBinding?.()}</div>
    </div>}
    {tokensOpen&&<section className="qj-tool-tray qj-turn-tokens assistant-theme-scope" style={activeChatStyle} role="dialog" aria-label="最近 5 条私聊用量">
      <header><strong>最近 5 条私聊用量</strong><button type="button" className="qj-icon" aria-label="关闭 Token 明细" onClick={()=>setChatPanel(current=>current==='tokens'?null:current)}><IconClose size={16}/></button></header>
      <div className="qj-token-window-total">本窗累计总量：{windowTokenTotal}{windowTokenUnknown?'（另有 '+windowTokenUnknown+' 条未上报）':''}
        <small>只算私聊（不含群聊/媒体/后台）；本窗各轮实际输入+输出之和，不是当前上下文长度；最近一轮实际输入：{latestWindowInput??'未上报'}</small></div>
      <TokenUsageList records={tokenRows}/>
    </section>}
    </div>}
    {view === 'chat' && selection?.scope!==scope && (voiceScope!==scope||voiceMode) && <ChatComposer
      scope={scope} style={activeChatStyle} personName={displayName(person)} composeRef={composeRef}
      controlledDraft={props.draft} onControlledDraftChange={props.onDraftChange}
      sending={props.sending} attachments={attachments} setAttachments={setAttachments} readingFiles={readingFiles}
      voiceMode={voiceMode} voiceReady={voiceReady} voiceScopeActive={voiceScope===scope}
      onVoicePressStart={()=>{openChatPanel('voice')}}
      onVoicePressEnd={()=>setVoiceStopSignal(n=>n+1)}
      onShowKeyboard={()=>{if(!openChatPanel(null))return;setVoiceMode(false);requestAnimationFrame(()=>composeRef.current?.focus({preventScroll:true}))}}
      onShowVoice={()=>{if(openChatPanel(null))setVoiceMode(true)}}
      toolsOpen={toolsOpen} emojiOpen={emojiOpen}
      toolsButtonRef={toolsButton} emojiButtonRef={emojiButton} attachmentActionsRef={attachmentActionsRef}
      onToggleTools={()=>{openChatPanel(toolsOpen?null:'tools')}}
      onToggleEmoji={()=>{openChatPanel(emojiOpen?null:'emoji')}}
      notebook={activeConversation?.id?{
        panelHost:()=>notebookHost.current,
        open:chatPanel==='notebook',onOpenChange:open=>{if(open)openChatPanel('notebook');else setChatPanel(current=>current==='notebook'?null:current)},
        insert:(text,inline)=>{
          writeDraft(inline?readDraft()+text:[readDraft(),text].filter(Boolean).join('\n'))
          setVoiceMode(false)
          requestAnimationFrame(()=>composeRef.current?.focus({preventScroll:true}))
        },
      }:null}
      modelLabel={props.modelLabel} hasModelPicker={Boolean(props.renderModelPicker)} hasBinding={Boolean(props.renderBinding)}
      onPickCamera={()=>{if(openChatPanel(null))cameraPicker.current?.click()}}
      onPickAlbum={()=>{if(openChatPanel(null))imagePicker.current?.click()}}
      onPickFile={()=>{if(openChatPanel(null))filePicker.current?.click()}}
      onOpenBinding={()=>{openChatPanel('binding')}}
      onOpenTokens={()=>{openChatPanel('tokens')}}
      onOpenModel={()=>{openChatPanel('model')}}
      quote={pendingQuote?.scope===scope?pendingQuote.quote:null}
      onClearQuote={()=>setPendingQuote(null)}
      onOpenSearch={()=>{openChatPanel('search')}}
      onSend={(text,attachments,onAccepted,preserveDraft)=>{
        const quote=pendingQuote?.scope===scope?pendingQuote.quote:null
        return props.onSend?.(text,attachments,()=>{setPendingQuote(current=>current?.quote===quote?null:current);onAccepted?.()},preserveDraft,quote)
      }} onStop={props.onStop} submitLockRef={submitLock}
      isVisibleScope={()=>visibleChatScope.current===scope} onJumpLatest={jumpToLatest}
      selectionScope={selection?.scope} voiceScope={voiceScope}
      appearanceStyle={props.appearanceStyle}
      notebookHostRef={notebookHost}/>}
    {showBottomNav&&
      <nav className="qj-bottom" aria-label="主要导航">
        {rootPages.map(([destination,label])=><button key={destination} data-destination={destination} type="button" aria-label={label} title={label}
          aria-current={view===destination?'page':undefined}
          onClick={()=>go(destination)}><span className="qj-nav-dot" aria-hidden="true"/><span className="qj-nav-label">{label}</span></button>)}
      </nav>}
    {showShade&&renderShade()}
    {props.launchIntro&&<LaunchSplash eligible={view==='home'&&!props.openChatSignal&&!props.openSettingsSignal&&!props.openSubscriptionSignal&&!phoneCalls.active}/>}
    {phoneCalls.active&&props.onVoiceTurn&&((call)=><PhoneCallOverlay key={call.id} call={call}
      name={displayName(call.assistantId)} avatar={avatar(call.assistantId)} now={phoneCalls.now}
      onAccept={()=>phoneCalls.accept(call.id)} onClose={()=>{phoneCalls.dismiss()}}
      onMinimize={()=>openAssistantChat(call.assistantId,call.conversationId)}
      onConnected={()=>phoneCalls.change(call.id,'connected')} onStopped={message=>phoneCalls.fail(call.id,message)}
      realtimeAsr={props.voiceRealtimeAsr?.(call.assistantId)} onTurn={(file,signal,hooks)=>props.onVoiceTurn!(call.assistantId,call.conversationId,file,signal,hooks)}/>)(phoneCalls.active)}
    {!phoneCalls.active&&phoneCalls.notice&&<div className="phone-call-notice" role="status">{phoneCalls.notice}<button data-icon-action="" type="button" aria-label="关闭通话提示" onClick={phoneCalls.clearNotice}><IconClose size={14}/></button></div>}
  </div>
}

function SettingsDisclosure({name,label,sub,initiallyOpen=false,children}:{name:string;label:string;sub?:string;initiallyOpen?:boolean;children:()=>ReactNode}){
  const [visited,setVisited]=useState(initiallyOpen)
  return <details className="qj-settings-disclosure" data-settings-disclosure={name} open={initiallyOpen}
    onToggle={event=>{if(event.currentTarget.open)setVisited(true)}}>
    <summary><span className="qj-disclosure-text"><b>{label}</b>{sub&&<small>{sub}</small>}</span><QjChevron/></summary>
    {visited&&<div className="qj-settings-disclosure-content">{children()}</div>}
  </details>
}

function SettingsContent({section,selected,onSelect,render}:{section:string;selected:string;onSelect:(v:string)=>void;render:(v:string)=>ReactNode}){
  const tabs=aggregateSettingTabs[section]||[section]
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
